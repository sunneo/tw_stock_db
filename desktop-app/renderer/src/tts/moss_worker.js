// MOSS-TTS-Nano 的推論 worker（module worker；執行時會在最前面接上 moss_core.js 的內容，所以這裡直接用全域的 FaMossTts）。
// 訊息：
//   { type:'init', jobId, ortUrl, wasmBase, threads, files:{ 檔名: blob 網址 }, manifestText, tokenizerBytes, gpu?:{ src, coreSrc } }（gpu：選用 WebGPU 管線，設定 mossGpu；失敗退回 ORT wasm，結果的 gpu 欄位寫診斷）
//   { type:'generate', jobId, text, codes|null, seed, maxFrames }   → progress {frames}… → result { audio: Float32Array（單聲道 48kHz）, frames, stopped }
//   { type:'encode', jobId, mono, rate }                             → result { codes: Int32Array(T*16), frames }
//   { type:'cancel', jobId }、{ type:'dispose', jobId }
// 回：{ jobId, type:'progress', message } 多次，最後 { jobId, type:'result', ok, ... } 或 { ok:false, error }。
let webnnChoice = 'off', webnnReason = '';
let ort = null, M = self.FaMossTts, manifest = null, tokModel = null, files = null, ttsMeta = null, codecMeta = null;
const sessions = {}; let cancelled = new Set(); const timing = { prefill: 0, decode: 0, sample: 0, codec: 0 }; const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const post = (jobId, type, extra) => self.postMessage(Object.assign({ jobId, type }, extra || {}));

// 逐幀的小運算（decode_step、取樣）用多執行緒反而更慢（量過：92 幀 21 秒 → 27 秒，執行緒同步的成本比運算還大）；預填與解碼器是大運算，多執行緒快 1.4～2.4 倍。所以執行緒池開 N 個，小模型的 session 只用 1 個
const SMALL = { decode: 1, sample: 1 };
async function getSession(key, graph, externals) {
  if (sessions[key]) return sessions[key];
  const url = files[graph]; if (!url) throw new Error('缺少模型檔 ' + graph);
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }; if (SMALL[key]) opts.intraOpNumThreads = SMALL[key];
  if (externals && externals.length) opts.externalData = externals.map((p) => ({ path: p, data: files[p] }));
  // WebNN（init 時使用者選的 npu/gpu/cpu）：先試 [webnn, wasm]；失敗就用原本的 wasm 重建，原因記在 webnnReason
  if (/^(npu|gpu|cpu)$/.test(webnnChoice)) { for (const nm of ['webnn', 'webgpu']) { if (nm === 'webgpu' && !(self.navigator && self.navigator.gpu)) { webnnReason = 'webgpu 不可用（' + key + '）：沒有 navigator.gpu'; continue; } try { const epx = nm === 'webnn' ? [{ name: 'webnn', deviceType: webnnChoice }] : ['webgpu']; const ws = await ort.InferenceSession.create(url, Object.assign({}, opts, { executionProviders: epx })); sessions[key] = ws; return ws; } catch (e) { webnnReason = nm + '：' + key + '：' + String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 160); } } }
  sessions[key] = await ort.InferenceSession.create(url, opts);
  return sessions[key];
}
const ttsExt = (g) => (ttsMeta.external_data_files && ttsMeta.external_data_files[g]) || [];
const codecExt = (g) => (codecMeta.external_data_files && codecMeta.external_data_files[g]) || [];
const T = (type, data, dims) => new ort.Tensor(type, data, dims);

async function loadMeta(d) {
  manifest = JSON.parse(d.manifestText); tokModel = M.parseModel(new Uint8Array(d.tokenizerBytes));
  ttsMeta = JSON.parse(d.ttsMetaText); codecMeta = JSON.parse(d.codecMetaText);
}
// ── 選用 WebGPU 管線（mossGpu，預設關；細節見 moss_gpu_runners.js）。載入或生成失敗都退回 ORT wasm，診斷寫在 result.gpu ──
let gpuCfg = null, gpuMod = null, gpuState = null;
async function gpuPrepare() {
  if (gpuState) return gpuState;
  if (!gpuMod) { if (!self.FaGpuCore) (new Function(gpuCfg.coreSrc))(); gpuMod = (new Function(gpuCfg.src))(); }
  const fetchBytes = async (name) => { const u = files[name]; if (!u) throw new Error('缺少模型檔 ' + name); return new Uint8Array(await (await fetch(u)).arrayBuffer()); };
  const f = ttsMeta.files;
  gpuState = await gpuMod.load({ navigator: self.navigator, fetchBytes, tts: { global: f.decode_step, globalData: ttsExt(f.decode_step)[0], local: 'moss_tts_local_decoder.onnx', localData: 'moss_tts_local_shared.data' } });
  return gpuState;
}
async function codecDecode(frames, count, jobId) {
  const s = await getSession('codecDecode', codecMeta.files.decode_full || 'moss_audio_tokenizer_decode_full.onnx', codecExt(codecMeta.files.decode_full || 'moss_audio_tokenizer_decode_full.onnx'));
  const tc = now(); const out = await s.run({ audio_codes: T('int32', frames, [1, count, M.NQ]), audio_code_lengths: T('int32', new Int32Array([count]), [1]) }); timing.codec += now() - tc;
  const a = out.audio, dims = a.dims, L = Number(out.audio_lengths.data[0]) || dims[2], ch = dims[1], data = a.data;
  const mono = new Float32Array(L); // [1, ch, Ltotal]：多聲道平均成單聲道
  for (let i = 0; i < L; i++) { let sum = 0; for (let c = 0; c < ch; c++) sum += data[c * dims[2] + i]; mono[i] = sum / ch; }
  return mono;
}
async function codecEncode(mono, rate) {
  const s = await getSession('codecEncode', codecMeta.files.encode || 'moss_audio_tokenizer_encode.onnx', codecExt(codecMeta.files.encode || 'moss_audio_tokenizer_encode.onnx'));
  const w = M.toCodecInput(mono, rate), out = await s.run({ waveform: T('float32', w.data, [1, 2, w.length]), input_lengths: T('int32', new Int32Array([w.length]), [1]) });
  const n = Number(out.audio_code_lengths.data[0]) || out.audio_codes.dims[1], all = out.audio_codes.data, codes = new Int32Array(n * M.NQ); codes.set(all.subarray(0, n * M.NQ));
  return { codes, frames: n };
}
function makeRunners(prefillS, decodeS, sampleS) {
  const pn = ttsMeta.onnx.prefill_output_names, dn = ttsMeta.onnx.decode_output_names;
  const lastHidden = (t) => { const d = t.data, rows = t.dims[1], h = t.dims[2]; return Float32Array.from(d.subarray((rows - 1) * h, rows * h)); };
  return {
    prefill: async (ids, rows) => {
      const t0 = now(); const o = await prefillS.run({ input_ids: T('int32', ids, [1, rows, M.ROW]), attention_mask: T('int32', new Int32Array(rows).fill(1), [1, rows]) }); timing.prefill += now() - t0;
      const past = []; for (let i = 0; i < M.LAYERS; i++) { past.push(o['present_key_' + i], o['present_value_' + i]); }
      return { hidden: lastHidden(o[pn[0]]), past };
    },
    decode: async (row, len, past) => {
      const feeds = { input_ids: T('int32', row, [1, 1, M.ROW]), past_valid_lengths: T('int32', new Int32Array([len]), [1]) };
      for (let i = 0; i < M.LAYERS; i++) { feeds['past_key_' + i] = past[2 * i]; feeds['past_value_' + i] = past[2 * i + 1]; }
      const t0 = now(); const o = await decodeS.run(feeds), next = []; timing.decode += now() - t0; for (let i = 0; i < M.LAYERS; i++) { next.push(o['present_key_' + i], o['present_value_' + i]); }
      return { hidden: lastHidden(o[dn[0]]), past: next };
    },
    sample: async (hidden, seen, u1, u2) => {
      const t0 = now(); const o = await sampleS.run({ global_hidden: T('float32', hidden, [1, M.HIDDEN]), repetition_seen_mask: T('int32', seen, [1, M.NQ, M.CODEBOOK]), assistant_random_u: T('float32', u1, [1]), audio_random_u: T('float32', u2, [1, M.NQ]) }); timing.sample += now() - t0;
      return { cont: Number(o.should_continue.data[0]) !== 0, frame: Int32Array.from(o.frame_token_ids.data) };
    },
  };
}

self.onmessage = async (e) => {
  const d = e.data || {}, jobId = d.jobId;
  try {
    if (d.type === 'cancel') { cancelled.add(jobId); return; }
    if (d.type === 'dispose') { for (const k of Object.keys(sessions)) { try { await sessions[k].release(); } catch (_) { /* */ } delete sessions[k]; } post(jobId, 'result', { ok: true }); return; }
    if (d.type === 'init') {
      if (!ort) ort = await import(d.ortUrl);
      webnnChoice = /^(npu|gpu|cpu)$/.test(d.webnn) ? d.webnn : 'off';
      ort.env.wasm.wasmPaths = d.wasmBase; ort.env.wasm.numThreads = d.threads || 1; ort.env.wasm.proxy = false;
      files = d.files; gpuCfg = d.gpu && d.gpu.src && d.gpu.coreSrc ? d.gpu : null; await loadMeta(d); post(jobId, 'result', { ok: true }); return;
    }
    if (d.type === 'encode') { post(jobId, 'progress', { message: '分析參考聲音…' }); const r = await codecEncode(d.mono, d.rate); post(jobId, 'result', { ok: true, codes: r.codes, frames: r.frames }, undefined); return; }
    if (d.type === 'generate') {
      const cfg = manifest.tts_config, tpl = manifest.prompt_templates, ids = M.encode(tokModel, d.text);
      if (!ids.length) { post(jobId, 'result', { ok: false, error: '這段文字切不出可以念的內容' }); return; }
      const codes = d.codes && d.codes.length ? M.trimPromptCodes(d.codes, d.maxPromptFrames || 250) : null, prompt = M.buildPrompt(cfg, tpl, codes, ids);
      post(jobId, 'progress', { message: '載入語言模型（第一次較慢）…' });
      const onFrame = (n) => { if (n % 2 === 0) post(jobId, 'progress', { phase: 'frames', frames: n, seconds: n / M.FRAME_RATE, message: '合成中… 已生成 ' + (n / M.FRAME_RATE).toFixed(1) + ' 秒' }); };
      let g = null, gpuDiag = null; timing.prefill = timing.decode = timing.sample = timing.codec = 0;
      if (gpuCfg) { // 選用 WebGPU：任何失敗（沒有 GPU、載入、運算退層、中途丟錯）都記下原因，改用 ORT 從頭生成
        const tg = now(); gpuDiag = { requested: true, used: false };
        try {
          post(jobId, 'progress', { message: '載入 WebGPU 語言模型（第一次較慢）…' });
          const st = await gpuPrepare(), gr = gpuMod.makeRunners(st, M, (done, total) => post(jobId, 'progress', { phase: 'read', done, total, message: '顯示卡讀入提示 ' + done + '／' + total }));
          gpuDiag.loadMs = st.loadMs;
          const gg = await M.generate(gr.runners, cfg, prompt, { maxFrames: d.maxFrames || 375, seed: d.seed, isCancelled: () => cancelled.has(jobId), onFrame });
          gpuDiag.used = true; gpuDiag.ms = Object.fromEntries(Object.entries(gr.info.ms).map(([k, v]) => [k, Math.round(v)])); timing.prefill = gr.info.ms.prefill; timing.decode = gr.info.ms.decode; timing.sample = gr.info.ms.sample; gpuDiag.tiers = gr.info.tiers; gpuDiag.totalMs = Math.round(now() - tg); g = gg;
        } catch (err) { gpuDiag.reason = String((err && err.message) || err); gpuDiag.totalMs = Math.round(now() - tg); g = null; }
      }
      if (!g) {
        const prefillS = await getSession('prefill', ttsMeta.files.prefill, ttsExt(ttsMeta.files.prefill));
        const decodeS = await getSession('decode', ttsMeta.files.decode_step, ttsExt(ttsMeta.files.decode_step));
        const sampleS = await getSession('sample', ttsMeta.files.local_fixed_sampled_frame, ttsExt(ttsMeta.files.local_fixed_sampled_frame));
        post(jobId, 'progress', { message: '合成中…' });
        timing.prefill = timing.decode = timing.sample = timing.codec = 0;
        g = await M.generate(makeRunners(prefillS, decodeS, sampleS), cfg, prompt, { maxFrames: d.maxFrames || 375, seed: d.seed, isCancelled: () => cancelled.has(jobId), onFrame });
      }
      cancelled.delete(jobId);
      if (g.stopped === 'cancel') { post(jobId, 'result', { ok: false, error: '已取消' }); return; }
      if (!g.count) { post(jobId, 'result', { ok: false, error: '模型沒有產生任何聲音（文字可能太短或無法念出）' }); return; }
      post(jobId, 'progress', { message: '轉成聲音…' });
      const mono = await codecDecode(g.frames, g.count, jobId);
      self.postMessage({ jobId, type: 'result', ok: true, audio: mono, frames: g.count, stopped: g.stopped, timing: { prefill: Math.round(timing.prefill), decode: Math.round(timing.decode), sample: Math.round(timing.sample), codec: Math.round(timing.codec) }, gpu: gpuDiag }, [mono.buffer]);
      return;
    }
    post(jobId, 'result', { ok: false, error: '未知的 job 類型：' + d.type });
  } catch (err) { post(jobId, 'result', { ok: false, error: String((err && err.message) || err) }); }
};
