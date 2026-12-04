// 真 Electron（Chromium 152）：用本機 ai-temp 的模型，比較 wasm 與 WebNN（cpu／gpu／npu）的 ORT session。
// 不下載模型；onnxruntime-web 從 app 原本使用的 CDN 網址載入（與 floating-assistant 的 ORT_URL 同版本 1.22.0）。
// 用法（在 desktop-app 目錄，先取得量測鎖，見 docs/HARNESS.md 守則 2）：
//   $env:PROBE_SW="enable-features=WebMachineLearningNeuralNetwork"
//   node_modules\electron\dist\electron.exe scripts\webnn-probe\infer-local-probe.js --no-sandbox --user-data-dir=<暫存> <模型代號>
//   模型代號：qwen3（LLM ONNX 一步前向）、slimsam（影像編碼器）、smolvlm-embed（SmolVLM embed_tokens）
// 輸出行以 PROBE_L1 開頭。
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const http = require("http");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
const AI = path.join(__dirname, "..", "..", "..", "ai-temp");
const which = process.argv[process.argv.length - 1];
const MODELS = {
  "qwen3": "qwen3-onnx/model_quantized.onnx",
  "qwen3-int4": "qwen3-onnx/model_int4_sym_g128_qdq.onnx",
  "qwen3-fp16": "qwen3-onnx/model_fp16.onnx",
  "slimsam": "slimsam/onnx/vision_encoder_quantized.onnx",
  "smolvlm-embed": "vlm-weights/smolvlm/embed_tokens_quantized.onnx",
};
const rel = MODELS[which];
if (!rel) { console.log("PROBE_L1_ERR unknown model " + which); app.quit(); return; }

app.whenReady().then(async () => {
  const srv = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split("?")[0]);
    if (p === "/") { r.setHeader("content-type", "text/html"); r.end("<html><body>l1</body></html>"); return; }
    const fp = path.join(AI, p.replace(/^\/+/, ""));
    if (!fp.startsWith(AI) || !fs.existsSync(fp)) { r.statusCode = 404; r.end("nf"); return; }
    const st = fs.statSync(fp); r.setHeader("content-type", "application/octet-stream"); r.setHeader("content-length", st.size);
    fs.createReadStream(fp).pipe(r);
  });
  await new Promise((res) => srv.listen(18791, "127.0.0.1", res));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL("http://127.0.0.1:18791/");
  const js = `(async () => {
    const out = { model: ${JSON.stringify(which)}, file: ${JSON.stringify(rel)}, ml: typeof navigator.ml };
    const log = (x) => console.log('PROBE_L1 ' + JSON.stringify(x));
    const ort = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/'; ort.env.wasm.numThreads = 4; ort.env.wasm.proxy = false;
    const bytes = new Uint8Array(await (await fetch('/${rel}')).arrayBuffer());
    out.bytes = bytes.length;
    const meta = (s) => s.inputNames.map((n) => (s.inputMetadata ? s.inputMetadata.find((m) => m.name === n) : null) || { name: n });
    function feeds(s) {
      const f = {}; const T = 4;
      for (const m of meta(s)) {
        const n = m.name, dims = (m.dims || []).map((d) => (typeof d === 'number' ? d : null));
        const isI64 = m.type === 'int64' || /input_ids|attention_mask|position_ids/.test(n);
        if (/^past_key_values/.test(n)) { const h16 = m.type === 'float16'; f[n] = new ort.Tensor(h16 ? 'float16' : 'float32', h16 ? (typeof Float16Array !== 'undefined' ? new Float16Array(0) : new Uint16Array(0)) : new Float32Array(0), [1, 8, 0, 128]); continue; }
        if (n === 'input_ids') { f[n] = new ort.Tensor('int64', BigInt64Array.from([9707n, 11n, 3838n, 13n]), [1, T]); continue; }
        if (n === 'attention_mask') { f[n] = new ort.Tensor('int64', BigInt64Array.from([1n, 1n, 1n, 1n]), [1, T]); continue; }
        if (n === 'position_ids') { f[n] = new ort.Tensor('int64', BigInt64Array.from([0n, 1n, 2n, 3n]), [1, T]); continue; }
        if (/pixel_values/.test(n)) { const sh = (dims.length === 4 ? dims : [1, 3, 1024, 1024]).map((d, i) => d || (i === 0 ? 1 : (i === 1 ? 3 : 1024))); const len = sh.reduce((a, b) => a * b, 1); f[n] = new ort.Tensor('float32', new Float32Array(len).map((_, i) => ((i * 9301 + 49297) % 233280) / 233280 - 0.5), sh); continue; }
        if (isI64) { f[n] = new ort.Tensor('int64', BigInt64Array.from([1n, 2n, 3n, 4n]), [1, T]); continue; }
        throw new Error('no feed rule for input ' + n + ' dims ' + JSON.stringify(dims));
      }
      return f;
    }
    function summarize(res) {
      const k = Object.keys(res)[0]; const d = res[k].data; const arr = Array.from(d.slice(0, 2048)).map(Number);
      let s = 0; for (const v of arr) s += v * v;
      return { output: k, dims: res[k].dims, first: arr.slice(0, 6), l2_first2048: Math.sqrt(s), _arr: arr };
    }
    const runs = [];
    const EPS_ALL = ${JSON.stringify((process.env.PROBE_EPS || 'wasm,webgpu,webnn-cpu,webnn-gpu,webnn-npu').split(','))}; // 由 Node 端帶入（頁面內無 process）
    for (const ep of EPS_ALL) {
      const eps = ep === 'wasm' ? ['wasm'] : ep === 'webgpu' ? ['webgpu'] : [{ name: 'webnn', deviceType: ep.slice(6) }];
      const row = { ep };
      try {
        const t0 = performance.now();
        const s = await ort.InferenceSession.create(bytes.slice(0), { executionProviders: eps, graphOptimizationLevel: 'all' });
        row.loadMs = Math.round(performance.now() - t0);
        const t1 = performance.now(); const res = await s.run(feeds(s)); row.runMs = Math.round(performance.now() - t1);
        const sm = summarize(res); row.sum = { output: sm.output, dims: sm.dims, first: sm.first, l2: sm.l2_first2048 }; row._arr = sm._arr;
        row.ok = true;
        try { await s.release(); } catch (_) {}
      } catch (e) { row.ok = false; row.error = String((e && e.message) || e).replace(/\\s+/g, ' ').slice(0, 300); row.errorKind = /backend not found/.test(row.error) ? 'bundle: 此組建沒有該執行提供者' : 'model/op/device: 實際的算子或裝置失敗'; }
      runs.push(row); log({ rowDone: row.ep, ok: row.ok, loadMs: row.loadMs, runMs: row.runMs, error: row.error });
    }
    // 退回鏈（與 app 相同）：webnn-X（嚴格，只這一個 EP）→ webgpu → wasm；每個模型各自落在哪一步
    const okOf = (ep) => { const r = runs.find((x) => x.ep === ep); return !!(r && r.ok); };
    out.chainLanding = {};
    for (const dv of ['cpu', 'gpu', 'npu']) out.chainLanding[dv] = okOf('webnn-' + dv) ? 'webnn-' + dv : okOf('webgpu') ? 'webgpu' : okOf('wasm') ? 'wasm' : 'none';
    const base = runs[0]._arr;
    for (const r of runs) { if (r._arr && base) { let mx = 0; for (let i = 0; i < Math.min(base.length, r._arr.length); i++) mx = Math.max(mx, Math.abs(base[i] - r._arr[i])); r.maxAbsDiffVsWasm = mx; } delete r._arr; }
    out.runs = runs;
    return out;
  })()`;
  try {
    const r = await w.webContents.executeJavaScript(js, true);
    console.log("PROBE_L1 " + JSON.stringify(r));
  } catch (e) { console.log("PROBE_L1_ERR " + String(e && e.message || e).slice(0, 600)); }
  console.log("PROBE_L1_VER " + JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome }));
  srv.close(); app.quit();
});
