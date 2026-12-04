// Qwen3 解碼效率與正確性（2026-12-05，worker webnn-npu-root-cause）。真 Electron（Chromium 152）。
// 同一提示詞、貪婪解碼 64 個 token；每個 EP 各自建立 session 兩次（第一次／第二次建立時間），
// 第一次生成為暖機，之後 3 次量測的中位數：首 token 延遲（預填＋第一個 token）、解碼 tokens/s（第 2–64 個 token）。
// 正確性：與 wasm 對拍，預填最後位置 logits 的最大絕對差，以及 64 token 序列是否與 wasm 相同。
// 用法（在 desktop-app 目錄，先取得量測鎖）：
//   $env:PROBE_SW="enable-features=WebMachineLearningNeuralNetwork"
//   $env:BENCH_MODEL="qwen3-onnx/model_fp16.onnx"
//   $env:BENCH_EPS="wasm,webgpu,webnn-npu,webnn-gpu,webnn-cpu"
//   $env:BENCH_PROMPT="qwen3-bench/prompt-0.6b.json"
//   node_modules\electron\dist\electron.exe scripts\webnn-probe\qwen-decode-bench.js --no-sandbox --user-data-dir=<暫存>
// 輸出一行 `QBENCH {...}`（每個 EP 一行）。解碼時間窗（ISO）另列，供 NPU／iGPU 取樣器對齊。
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const http = require("http");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
const AI = path.join(__dirname, "..", "..", "..", "ai-temp");
const MODEL = process.env.BENCH_MODEL || "qwen3-onnx/model_fp16.onnx";
const EPS = (process.env.BENCH_EPS || "wasm").split(",");
const PROMPT = process.env.BENCH_PROMPT || "qwen3-bench/prompt-0.6b.json";
const N_NEW = 64;

app.whenReady().then(async () => {
  const srv = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split("?")[0]);
    if (p === "/") { r.setHeader("content-type", "text/html"); r.end("<html><body>qwen-bench</body></html>"); return; }
    const fp = path.join(AI, p.replace(/^\/+/, ""));
    if (!fp.startsWith(AI) || !fs.existsSync(fp)) { r.statusCode = 404; r.end("nf"); return; }
    const st = fs.statSync(fp); r.setHeader("content-type", "application/octet-stream"); r.setHeader("content-length", st.size);
    fs.createReadStream(fp).pipe(r);
  });
  await new Promise((res) => srv.listen(18792, "127.0.0.1", res));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL("http://127.0.0.1:18792/");
  const cfg = { model: MODEL, eps: EPS, prompt: PROMPT, nNew: N_NEW };
  const js = `(async () => {
    const cfg = ${JSON.stringify(cfg)};
    const out = (x) => console.log('QBENCH ' + JSON.stringify(x));
    const ort = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/'; ort.env.wasm.numThreads = 4; ort.env.wasm.proxy = false;
    const bytes = new Uint8Array(await (await fetch('/' + cfg.model)).arrayBuffer());
    const P = await (await fetch('/' + cfg.prompt)).json();
    const f16 = new Float32Array(1), u32f = new Uint32Array(f16.buffer);
    const fromHalf = (h) => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff; if (e === 0) return s * m * Math.pow(2, -24); if (e === 31) return m ? NaN : s * Infinity; return s * (1 + m / 1024) * Math.pow(2, e - 15); };
    const toF32 = (t) => t.type === 'float16' ? Float32Array.from(new Uint16Array(t.data.buffer, t.data.byteOffset, t.data.length), fromHalf) : Float32Array.from(t.data);
    const argmax = (a) => { let b = 0, bv = -Infinity; for (let i = 0; i < a.length; i++) if (a[i] > bv) { bv = a[i]; b = i; } return b; };
    const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
    const heap = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);
    let refLogits = null, refIds = null;
    for (const ep of cfg.eps) {
      const row = { ep, model: cfg.model, prompt: P.prompt, nNew: cfg.nNew };
      const eps = ep === 'wasm' ? ['wasm'] : ep === 'webgpu' ? ['webgpu'] : [{ name: 'webnn', deviceType: ep.slice(6) }];
      try {
        const mk = async () => { const t0 = performance.now(); const s = await ort.InferenceSession.create(bytes.slice(0), { executionProviders: eps, graphOptimizationLevel: 'all' }); return { s, ms: performance.now() - t0 }; };
        const a = await mk(); row.createMs1 = Math.round(a.ms); await a.s.release();
        const b = await mk(); row.createMs2 = Math.round(b.ms); const sess = b.s;
        const inN = sess.inputNames, outN = sess.outputNames;
        const pastNames = inN.filter((n) => /^past_key_values/.test(n));
        const kvMeta = pastNames.map((n) => sess.inputMetadata ? sess.inputMetadata.find((m) => m.name === n) : null);
        const kvType = (kvMeta[0] && kvMeta[0].type) || 'float32';
        const H = kvMeta[0] && typeof kvMeta[0].dims[1] === 'number' ? kvMeta[0].dims[1] : 8;
        const D = kvMeta[0] && typeof kvMeta[0].dims[3] === 'number' ? kvMeta[0].dims[3] : 128;
        const emptyKv = () => pastNames.map(() => new ort.Tensor(kvType, kvType === 'float16' ? new Uint16Array(0) : new Float32Array(0), [1, H, 0, D]));
        const presentOf = (n) => n.replace(/^past_key_values/, 'present');
        // 一次前向：ids 為新 token，past 為既有 KV；回傳 logits（最後位置）與新 KV
        async function step(ids, past, pastLen) {
          const T = ids.length; const feeds = {};
          feeds.input_ids = new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, T]);
          feeds.attention_mask = new ort.Tensor('int64', BigInt64Array.from({ length: pastLen + T }, () => 1n), [1, pastLen + T]);
          feeds.position_ids = new ort.Tensor('int64', BigInt64Array.from({ length: T }, (_, i) => BigInt(pastLen + i)), [1, T]);
          pastNames.forEach((n, i) => { feeds[n] = past[i]; });
          const res = await sess.run(feeds);
          const lg = res.logits; const V = lg.dims[2]; const all = toF32(lg);
          const last = all.subarray((T - 1) * V, T * V);
          const kv = pastNames.map((n) => res[presentOf(n)]);
          return { last: Float32Array.from(last), kv };
        }
        async function gen(record) {
          let past = emptyKv(); let pastLen = 0;
          const t0 = performance.now();
          const pre = await step(P.ids, past, 0);
          const tFirst = performance.now() - t0;
          let tok = argmax(pre.last); const toks = [tok];
          past = pre.kv; pastLen = P.ids.length;
          if (record) record.lastPrefill = pre.last;
          const tDec0 = performance.now();
          for (let i = 1; i < cfg.nNew; i++) {
            const st = await step([tok], past, pastLen);
            tok = argmax(st.last); toks.push(tok); past = st.kv; pastLen += 1;
          }
          const tDec = performance.now() - tDec0;
          return { toks, tFirst, tDec, decodeSteps: cfg.nNew - 1 };
        }
        await gen(null); // 暖機（不計入）
        const runs = []; let win = null;
        const h0 = heap();
        for (let r = 0; r < 3; r++) {
          const st0 = new Date().toISOString();
          const g = await gen(r === 0 ? (row._tmp = {}) : null);
          const st1 = new Date().toISOString();
          runs.push({ tFirst: g.tFirst, tDec: g.tDec, decodeSteps: g.decodeSteps, toks: g.toks, t0: st0, t1: st1 });
          if (r === 0) row._pre = row._tmp.lastPrefill;
        }
        row.heapMB = [h0, heap()];
        row.firstTokenMs = Math.round(med(runs.map((x) => x.tFirst)));
        row.decodeTokPerSec = +med(runs.map((x) => x.decodeSteps / (x.tDec / 1000))).toFixed(2);
        row.decodeWindows = runs.map((x) => [x.t0, x.t1]);
        row.tokens = runs[0].toks;
        row.tokensStableAcrossRuns = runs.every((x) => x.toks.join(',') === runs[0].toks.join(','));
        if (ep === 'wasm') { refLogits = row._pre; refIds = runs[0].toks; row.isReference = true; }
        else if (refLogits && row._pre) {
          let mx = 0; for (let i = 0; i < refLogits.length; i++) mx = Math.max(mx, Math.abs(refLogits[i] - row._pre[i]));
          row.maxAbsLogitDiffVsWasm = +mx.toFixed(5);
          row.tokenMatchVsWasm = refIds.every((t, i) => runs[0].toks[i] === t) ? 'same' : 'differs(' + runs[0].toks.findIndex((t, i) => t !== refIds[i]) + ')';
        }
        row.ok = true;
        try { await sess.release(); } catch (_) {}
      } catch (e) { row.ok = false; row.error = String((e && e.message) || e).replace(/\\s+/g, ' ').slice(0, 300); }
      delete row._tmp; delete row._pre;
      out(row);
    }
    return 'done';
  })()`;
  try {
    const r = await w.webContents.executeJavaScript(js, true);
    console.log("QBENCH_END " + r);
  } catch (e) { console.log("QBENCH_ERR " + String(e && e.message || e).slice(0, 600)); }
  srv.close(); app.quit();
});
