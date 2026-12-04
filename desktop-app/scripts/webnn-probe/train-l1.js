// WebNN 訓練處理器 L1 實跑（獨立 Electron 小程式，不進安裝包）。
// 用法（desktop-app 目錄；L1_PROC=wasm|webnn-cpu|webnn-gpu|webnn-npu，L1_MODEL=模型 ONNX 路徑，L1_PORT=埠，L1_OUT=輸出 JSON）：
//   node_modules\electron\dist\electron.exe scripts\webnn-probe\train-l1.js --no-sandbox --user-data-dir=<暫存資料夾>
// 做的事：用 studio-lib 的網頁訓練 Worker 原始碼（與嵌入版同一組模組，由本檔即時組出）在 Worker 內跑 10 步；
// 模型由本機 HTTP 提供（testHooks.modelUrl），ORT-web 走應用程式既有的 CDN（onnxruntime-web@1.22.0）。
// 輸出行以 `L1 ` 開頭，同時寫入 L1_OUT。判定標準見 docs/INVESTIGATE.webnn.md §10.1。
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.resolve(__dirname, '..', '..');
const SL = path.join(ROOT, 'renderer', 'src', 'studio-lib');
const PROC = process.env.L1_PROC || 'wasm';
const MODEL = process.env.L1_MODEL || path.join(ROOT, '..', 'ai-temp', 'qwen3-onnx', 'model_quantized.onnx');
const PORT = Number(process.env.L1_PORT || 18790);
const OUT = process.env.L1_OUT || '';
const STEPS = Number(process.env.L1_STEPS || 10);

// 與 scripts/embed-code-ui.js 的 WT_MODS 相同順序與同一組模組；檔案位置對應 studio-lib
const MOD_FILES = { asset_core: 'core/asset_core.js', fatrain_core: 'core/fatrain_core.js', onnx_patch_core: 'core/onnx_patch_core.js', onnx_grad_core: 'core/onnx_grad_core.js', qwen3_graph: 'core/qwen3_graph.js', qwen3_layered_engine: 'core/qwen3_layered_engine.js', swap_store: 'core/swap_store.js', checkpoint_core: 'core/checkpoint_core.js', backend_core: 'core/backend_core.js', bench_core: 'core/bench_core.js', backend_wasm_web: 'host/backend_wasm_web.js', web_train_core: 'web/web_train_core.js', webtrain_worker_core: 'web/webtrain_worker_core.js', train_processor_core: 'core/train_processor_core.js' };
function buildWorkerSrc() {
  let t = 'const MODS = {};\n';
  for (const n of Object.keys(MOD_FILES)) t += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + fs.readFileSync(path.join(SL, MOD_FILES[n]), 'utf8').replace(/\r\n/g, '\n') + '\n};\n';
  t += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('Worker 內沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
  t += "const WH = req('webtrain_worker_core').createWorkerHost({ importModule: (u) => import(u), caches: self.caches, indexedDB: self.indexedDB, fetch: self.fetch.bind(self), navigator: self.navigator });\n";
  t += "self.onmessage = async (ev) => { const d = ev.data || {}; try { const r = await WH.handle(d.op, d.p); const tr = []; if (r && r.bytes && r.bytes.buffer) tr.push(r.bytes.buffer); self.postMessage({ id: d.id, r }, tr); } catch (e) { self.postMessage({ id: d.id, err: String((e && e.message) || e) }); } };\n";
  return t;
}

// 固定的合成資料（同一個 seed 每次相同）；列為已分詞的 ids／tgt，不需要分詞器
function rows() {
  let s = 12345; const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s; };
  const out = []; for (let r = 0; r < 8; r++) { const ids = [], tgt = []; for (let i = 0; i < 24; i++) { ids.push(rnd() % 50000); tgt.push(rnd() % 50000); } out.push({ ids, tgt }); }
  return out;
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body>L1</body></html>';
const RUN = `(async () => {
  const log = (m) => console.log('L1log ' + m);
  const src = await (await fetch('/worker.js')).text();
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  let seq = 0; const pend = new Map();
  w.onmessage = (e) => { const d = e.data || {}; const p = pend.get(d.id); if (!p) return; pend.delete(d.id); if (d.err) p.rej(new Error(d.err)); else p.res(d.r); };
  const call = (op, p) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); w.postMessage({ id, op, p }); });
  const out = { proc: ${JSON.stringify(PROC)}, machine: { ua: navigator.userAgent, webnnPage: typeof navigator.ml }, steps: ${STEPS} };
  out.probe = await call('probe', {});
  const st = await call('start', { name: 'l1-' + ${JSON.stringify(PROC)} + '-' + Date.now(), cfg: { steps: ${STEPS}, seqLen: 64, rank: 8, lr: 0.001, seed: 7, processor: ${JSON.stringify(PROC)} }, rows: ${JSON.stringify(rows())}, testHooks: { modelUrl: 'http://127.0.0.1:${PORT}/model_quantized.onnx' } });
  out.start = { ok: st.ok, processor: st.processor || null, processorReason: st.processorReason || null, error: st.error || null };
  if (!st.ok) return out;
  const t0 = Date.now(); let s;
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    s = await call('status', { jobId: st.jobId });
    if (s.step !== undefined && s.step !== out.lastStep) { out.lastStep = s.step; log('step ' + s.step + ' loss ' + s.loss + ' t=' + Math.round((Date.now() - t0) / 1000) + 's'); }
    if (!s.ok || (s.state !== 'running' && s.state !== 'pausing')) break;
  }
  out.final = { state: s.state, error: s.error || null, step: s.step, lossTail: s.lossTail || [], engStats: s.engStats || null, secs: Math.round((Date.now() - t0) / 1000) };
  return out;
})()`;

app.commandLine.appendSwitch('enable-features', 'WebMachineLearningNeuralNetwork');
app.whenReady().then(async () => {
  const worker = buildWorkerSrc();
  const srv = http.createServer((q, r) => {
    if (q.url === '/model_quantized.onnx') { const st = fs.statSync(MODEL); r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': st.size, 'access-control-allow-origin': '*' }); return fs.createReadStream(MODEL).pipe(r); }
    if (q.url === '/worker.js') { r.writeHead(200, { 'content-type': 'text/plain' }); return r.end(worker); }
    r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE);
  });
  await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL('http://127.0.0.1:' + PORT + '/');
  let res;
  try { res = await w.webContents.executeJavaScript(RUN, true); } catch (e) { res = { proc: PROC, error: String(e && e.stack || e) }; }
  const line = 'L1 ' + JSON.stringify(res);
  console.log(line);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  srv.close(); app.quit();
});
