'use strict';
// 讓出方式對「工作執行緒靠回呼完成的事」的影響：翻譯快取（tcache_store，IndexedDB）啟動預載與背景預編。
//   electron tcache_bench.js <結果.json>
// 工作執行緒仿即時迴圈（忙 sliceMs→讓出），量 預載完成、預編全部完成 各花多久；舊／新交錯各三次。
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os');
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8').replace(/\r\n/g, '\n');
const m0 = read('../../m0_run.js'), i = m0.indexOf('function makeYielder');
const lib = m0.slice(i, m0.indexOf('\n}\n', i) + 3) + '\nconst module = { exports: {} };\n' + read('../../tcache_store.js') + '\n';

const workerMain = `
const COUNT = 3000;
function wasm(seed, n) {   // 一個函式：n 組 i32.const／drop，大小約 4n 位元組
  const u = (v) => { const a = []; do { let b = v & 127; v >>>= 7; a.push(v ? b | 128 : b); } while (v); return a; };
  const body = [0];
  for (let k = 0; k < n; k++) body.push(0x41, (seed + k) & 63, 0x1a, 0x01);
  body.push(0x0b);
  const code = [1, ...u(body.length), ...body];
  return Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, ...u(code.length), ...code]);
}
onmessage = async (ev) => {
  const { useMc, fill, conc } = ev.data;
  if (fill) {
    const be = createIndexedDbBackend({ dbName: 'bench' });
    const ps = [];
    for (let k = 0; k < COUNT; k++) ps.push(be.put({ key: 'tc1-' + k, bytes: wasm(k, 2000 + (k % 7) * 500), escRecs: [], reexec: false, lastUsed: k, app: 'x' }));
    await Promise.all(ps); postMessage({ filled: COUNT }); return;
  }
  const y = makeYielder(useMc);
  const tc = createTcache({ version: 1, appId: 'x', backend: createIndexedDbBackend({ dbName: 'bench' }), modPrecompile: true, modPrecompileMaxBytes: 512 * 1024 * 1024, modPrecompileConcurrency: conc });
  const t0 = performance.now();
  let preMs = 0;
  tc.preload().then(() => { preMs = performance.now() - t0; });
  for (;;) {
    const s = performance.now(); while (performance.now() - s < y.sliceMs) {}
    await y.yield();
    const st = tc.stats();
    if ((preMs && st.modPrecompiled + st.modPrecompileErrors >= st.modPrecompileQueued) || performance.now() - t0 > 120000) {
      y.close(); postMessage({ useMc, conc, preMs: Math.round(preMs), allMs: Math.round(performance.now() - t0), preloaded: st.preloaded, compiled: st.modPrecompiled, mb: +(st.bytes / 1048576).toFixed(1) }); return;
    }
  }
};
`;
const page = `window.run = (msg) => new Promise((res) => {
  const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(lib + workerMain)}])));
  w.onerror = (e) => res({ error: e.message });
  w.onmessage = (ev) => { w.terminate(); res(ev.data); };
  w.postMessage(msg);
});`;

app.disableHardwareAcceleration();
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'yield_tc_')));
app.whenReady().then(async () => {
  const html = path.join(os.tmpdir(), 'yield_tcache_bench.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><script>' + page + '</script>');
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(html);
  const run = (m) => win.webContents.executeJavaScript(`run(${JSON.stringify(m)})`);
  const out = { fill: await run({ fill: true }), results: [] };
  // 第三個參數：新法要試的預編併發數（逗號分隔）；不給就比舊法與產品預設
  const concs = (process.argv[3] || '').split(',').filter(Boolean).map(Number);
  const plan = concs.length ? [[false], ...concs.map((c) => [true, c])] : [[false], [true], [true], [false], [false], [true]];
  for (const [useMc, conc] of plan) {
    const r = await run({ useMc, conc }); out.results.push(r); console.log(JSON.stringify(r));
  }
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(out, null, 1));
  app.exit(0);
});
