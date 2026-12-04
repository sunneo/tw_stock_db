// 聲音擬合 L1 實跑：頁面端（由 voicefit-l1.js 的本機伺服器提供）。
// 做的事：Kokoro（中文語音，本機 ONNX）＋ ECAPA（本機 ONNX）在指定處理器上跑；用一個「留出」的語音（預設 zf_001）合成目標音，
// 不放進混合池，然後以 voice_fit_core 的演化策略，只用池中的其他語音去逼近目標的聲紋（ECAPA 餘弦相似度）。
// 退路鏈：webnn-<dev> → webgpu → wasm（train_processor_core.createSessionWithFallback）。
// 結果：POST /result（JSON）；進度：POST /log（純文字）。
(async () => {
  const post = (u, body) => fetch(u, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }).catch(() => {});
  const log = (m) => post('/log', String(m));
  const T0 = performance.now(); const sec = () => Math.round((performance.now() - T0) / 1000);
  const res = { ok: false };
  try {
    const cfg = await (await fetch('/cfg')).json();
    res.cfg = cfg;

    // ---- 1. 載入模組（UMD：先放一個 window.module 再載入）
    const loadCJS = (name) => new Promise((resolve, reject) => {
      window.module = { exports: {} };
      const s = document.createElement('script'); s.src = '/m/' + name;
      s.onload = () => { const ex = window.module.exports; delete window.module; resolve(ex); };
      s.onerror = () => reject(new Error('載入失敗：' + name));
      document.head.appendChild(s);
    });
    const FIT = await loadCJS('voice_fit_core.js');
    const TP = await loadCJS('train_processor_core.js');
    const ZH = await loadCJS('zh_g2p.js');
    const ECAPA = await loadCJS('ecapa_embed.js');
    const FB = await loadCJS('fbank.js');

    // ---- 2. ORT（應用程式既有的 CDN；wasm 用 wasm 版，其餘用 webgpu 版，與 webtrain_worker_core 的規則相同）
    const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
    const ort = await import(ORT_BASE + (cfg.proc === 'wasm' ? 'ort.wasm.min.mjs' : 'ort.webgpu.min.mjs'));
    ort.env.wasm.wasmPaths = ORT_BASE;
    res.ortVersion = '1.22.0';

    // ---- 3. 探測（與 webtrain_worker_core.probeWebnnDevices 同一規則）
    const env = { webnn: navigator.ml, webgpu: false, devices: { npu: false, gpu: false, cpu: false } };
    if (navigator.ml) for (const d of ['npu', 'gpu', 'cpu']) { try { await navigator.ml.createContext({ deviceType: d }); env.devices[d] = true; } catch (e) { env.devices[d] = false; } }
    try { env.webgpu = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { env.webgpu = false; }
    const plan = TP.resolveTrainProcessor(cfg.proc, env);
    res.probe = { webnnPresent: !!navigator.ml, devices: env.devices, webgpu: env.webgpu };
    res.plan = { processor: plan.processor, chain: plan.chain.map((c) => c.step), reasons: plan.reasons };
    log('plan ' + plan.chain.map((c) => c.step).join('>') + ' ' + (plan.reason || '(no fallback needed)'));

    // ---- 4. 中文 G2P（拼音與繁簡轉換從應用程式的 CDN 載入，與 floating-assistant 的 _zhLoadLibs 相同）
    const py = await import('https://cdn.jsdelivr.net/npm/pinyin-pro@3.26.0/+esm');
    const cc = await import('https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/esm/t2cn.js');
    const pinyinFn = py.pinyin || (py.default && py.default.pinyin);
    const Conv = cc.Converter || (cc.default && cc.default.Converter);
    const conv = Conv({ from: 'tw', to: 'cn' });
    let seg = null; try { seg = new Intl.Segmenter('zh-CN', { granularity: 'word' }); } catch (e) { seg = null; }
    const deps = { toSimplified: (s) => conv(s), pinyin: (s) => pinyinFn(s, { toneType: 'num', type: 'array' }), segment: seg ? (s) => Array.from(seg.segment(s)).map((x) => x.segment) : null };

    // ---- 5. 本機模型與語音
    const tok = await (await fetch('/tokenizer.json')).json();
    const vocab = tok.model.vocab;
    const toIds = (ph) => { const ids = []; for (const ch of Array.from(ph)) { const v = vocab[ch]; if (v !== undefined) ids.push(v); } return ids; };
    const tK = performance.now();
    const kBytes = new Uint8Array(await (await fetch('/kokoro.onnx')).arrayBuffer());
    const kr = cfg.kOpt ? { session: await ort.InferenceSession.create(kBytes, { executionProviders: ['wasm'], graphOptimizationLevel: cfg.kOpt, logSeverityLevel: 3 }), step: 'wasm-opt-' + cfg.kOpt, ep: 'wasm', reasons: [] } : await TP.createSessionWithFallback(ort, kBytes, {}, plan);
    const kokoro = kr.session;
    const tE = performance.now();
    const er = await TP.createSessionWithFallback(ort, new Uint8Array(await (await fetch('/ecapa.onnx')).arrayBuffer()), {}, plan);
    const ecapaSess = er.session;
    res.landed = { kokoro: { step: kr.step, ep: kr.ep, reasons: kr.reasons, createMs: Math.round(tE - tK) }, ecapa: { step: er.step, ep: er.ep, reasons: er.reasons, createMs: Math.round(performance.now() - tE) } };
    res.kokoroInputs = kokoro.inputNames; res.ecapaInputs = ecapaSess.inputNames;
    log('landed kokoro=' + kr.step + ' ecapa=' + er.step + ' inputs ' + JSON.stringify(kokoro.inputNames));
    const embedder = ECAPA.createEmbedder({ ort, session: ecapaSess, fbank: FB });
    const embed = (w) => { let mx = 0; for (let i = 0; i < w.length; i++) { const a = Math.abs(w[i]); if (a > mx) mx = a; } if (!res.wavStats) res.wavStats = []; if (res.wavStats.length < 6) res.wavStats.push({ n: w.length, maxAbs: mx }); if (!(mx > 0)) throw new Error('合成音訊全為 0（kokoro 輸出名稱：' + kokoro.outputNames.join(',') + '）'); return embedder.embed(w); };

    const voiceCache = new Map();
    const loadVoice = async (id) => { if (!voiceCache.has(id)) voiceCache.set(id, new Float32Array(await (await fetch('/voice/' + id + '.bin')).arrayBuffer())); return voiceCache.get(id); };

    function resample(x, from, to) {
      const n = Math.floor(x.length * to / from); const out = new Float32Array(n); const r = from / to;
      for (let i = 0; i < n; i++) { const p = i * r; const j = Math.floor(p); const f = p - j; const a = x[j] || 0; const b = j + 1 < x.length ? x[j + 1] : a; out[i] = a + (b - a) * f; }
      return out;
    }
    function concat(parts) { let n = 0; for (const p of parts) n += p.length; const out = new Float32Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }

    // 語音包的一列 = 風格向量（256 維），列號依 token 數（與 Kokoro 的慣例相同）
    async function synthText(text, matrix) {
      const chunks = ZH.textToChunks(text, deps, 440); const parts = [];
      for (const ph of chunks) {
        const ids = toIds(ph).slice(0, 510); const n = ids.length; const padded = [0, ...ids, 0];
        if (!res.dbgPh) res.dbgPh = { text: text.slice(0, 20), ph: ph.slice(0, 120), phLen: Array.from(ph).length, nIds: n, first: ids.slice(0, 12) };
        const row = Math.min(509, n); const style = matrix.slice(row * 256, row * 256 + 256);
        const out = await kokoro.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(padded.map(BigInt)), [1, padded.length]),
          style: new ort.Tensor('float32', style, [1, 256]),
          speed: new ort.Tensor('float32', Float32Array.of(1), [1]),
        });
        if (!res.kokoroOutputs) { res.kokoroOutputs = {}; for (const nm of kokoro.outputNames) { const t = out[nm]; res.kokoroOutputs[nm] = { dims: t.dims, n: t.data.length, maxAbs: (() => { let m = 0; const L = Math.min(t.data.length, 200000); for (let i = 0; i < L; i++) { const a = Math.abs(Number(t.data[i])); if (a > m) m = a; } return m; })(), nan: (() => { let c = 0; for (let i = 0; i < t.data.length; i++) if (Number.isNaN(Number(t.data[i]))) c++; return c; })(), nonzero: (() => { let c = 0; for (let i = 0; i < t.data.length; i++) if (Number(t.data[i]) !== 0) c++; return c; })() }; } log('kokoro outputs ' + JSON.stringify(res.kokoroOutputs)); }
        const wfName = kokoro.outputNames.includes('waveform') ? 'waveform' : kokoro.outputNames[0];
        parts.push(Float32Array.from(out[wfName].data));
      }
      return resample(concat(parts), 24000, 16000);
    }

    // 使用者錄音（WAV，PCM16 或 float32；多聲道取平均；重新取樣到 16 kHz）
    function parseWav(buf) {
      const dv = new DataView(buf); const ascii = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
      if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') throw new Error('不是 WAV 檔');
      let p = 12, fmt = null, data = null;
      while (p + 8 <= buf.byteLength) {
        const id = ascii(p, 4), size = dv.getUint32(p + 4, true);
        if (id === 'fmt ') fmt = { format: dv.getUint16(p + 8, true), ch: dv.getUint16(p + 10, true), sr: dv.getUint32(p + 12, true), bits: dv.getUint16(p + 22, true) };
        if (id === 'data') data = { off: p + 8, size: Math.min(size, buf.byteLength - p - 8) };
        p += 8 + size + (size & 1);
      }
      if (!fmt || !data) throw new Error('WAV 缺 fmt 或 data');
      const bps = fmt.bits / 8, frames = Math.floor(data.size / (bps * fmt.ch)); const mono = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
          const o = data.off + (i * fmt.ch + c) * bps;
          if (fmt.format === 3 && fmt.bits === 32) s += dv.getFloat32(o, true);
          else if (fmt.bits === 16) s += dv.getInt16(o, true) / 32768;
          else throw new Error('只支援 PCM16 或 float32');
        }
        mono[i] = s / fmt.ch;
      }
      return resample(mono, fmt.sr, 16000);
    }

    // ---- 6. 目標與池
    const target = cfg.wav ? null : cfg.target;
    const poolIds = cfg.pool;
    const voices = []; for (const id of poolIds) voices.push(await loadVoice(id));
    let userEmbs = [];
    if (cfg.wav) {
      const w = parseWav(await (await fetch('/user.wav')).arrayBuffer());
      res.target = { kind: 'user-wav', seconds: Math.round(w.length / 1600) / 10 };
      userEmbs = [await embed(w)];
    } else {
      const tv = await loadVoice(target); res.target = { kind: 'held-out-voice', voice: target };
      const wavs = []; for (const t of cfg.targetTexts) wavs.push(await synthText(t, tv));
      userEmbs = []; for (const w of wavs) userEmbs.push(await embed(w));
    }
    log('target ready, pool ' + poolIds.join(','));

    // ---- 7. 基線：池中每一個語音單獨（不混、不偏移）的平均餘弦
    const meanCos = async (mat) => { let s = 0, n = 0; for (const t of cfg.texts) { const e = await embed(await synthText(t, mat)); for (const ue of userEmbs) { let d = 0, na = 0, nb = 0; for (let i = 0; i < e.length; i++) { d += e[i] * ue[i]; na += e[i] * e[i]; nb += ue[i] * ue[i]; } s += d / (Math.sqrt(na) * Math.sqrt(nb)); n++; } } return s / n; };
    res.baseline = []; for (let k = 0; k < poolIds.length; k++) { const c = await meanCos(voices[k]); res.baseline.push({ id: poolIds[k], meanCos: Math.round(c * 1e4) / 1e4 }); log('base ' + poolIds[k] + ' ' + c.toFixed(4)); }
    res.bestSingle = res.baseline.reduce((a, b) => (b.meanCos > a.meanCos ? b : a));

    // ---- 8. 擬合
    const tF = performance.now(); const hist = [];
    const r = await FIT.fit({
      voices, names: poolIds, texts: cfg.texts, userEmbs, synth: synthText, embed,
      gens: cfg.gens, lambda: cfg.lambda, seed: cfg.seed, sigma0: cfg.sigma0,
      onProgress: (rec) => { hist.push({ gen: rec.gen, cos: Math.round((1 - rec.best) * 1e4) / 1e4, t: sec() }); log('gen ' + rec.gen + ' meanCos ' + (1 - rec.best).toFixed(4) + ' t=' + sec() + 's'); },
      isStopped: () => false,
    });
    res.fit = { ok: r.ok, error: r.error || null, secs: Math.round((performance.now() - tF) / 1000) };
    if (!r.ok) throw new Error('擬合失敗：' + r.error);
    res.history = hist;
    res.finalCos = Math.round((1 - r.best.loss) * 1e4) / 1e4;
    res.finalRecipe = r.recipe;
    res.checks = {
      curveRises: hist.length >= 2 && hist[hist.length - 1].cos > hist[0].cos,
      endsAboveBestSingle: res.finalCos > res.bestSingle.meanCos,
    };
    res.pass = res.checks.curveRises && res.checks.endsAboveBestSingle;
    res.ok = true; res.totalSec = sec();
  } catch (e) {
    res.error = String((e && e.stack) || e);
  }
  await post('/result', res);
})();
