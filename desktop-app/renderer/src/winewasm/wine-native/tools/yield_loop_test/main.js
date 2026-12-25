'use strict';
// 主迴圈讓出的正確性測試（electron 隱藏視窗＋真的 Web Worker）：
//   electron desktop-app/renderer/src/winewasm/wine-native/tools/yield_loop_test <結果.json>
// 工作執行緒仿 m0_run 的即時迴圈（忙 sliceMs 毫秒→讓出），期間檢查：頁面送來的輸入、間隔計時器、延時計時器、
// 資料庫（翻譯快取／掛載讀檔用）回呼、子執行緒訊息、往頁面送的訊息（畫面／聲音）都有在走。兩種讓出方式各跑一次。
const { app, BrowserWindow, protocol } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os');
const src = fs.readFileSync(path.join(__dirname, '../../m0_run.js'), 'utf8').replace(/\r\n/g, '\n');
const i = src.indexOf('function makeYielder');
const makeYielderSrc = src.slice(i, src.indexOf('\n}\n', i) + 3);

const workerMain = `
onmessage = async (ev) => {
  if (ev.data.t === 'input') { inputs.push(Date.now() - ev.data.at); return; }
  const { useMc, hops, sliceMs, ms } = ev.data;
  const y = makeYielder(useMc, hops, sliceMs);
  let ticks = 0, subN = 0, idbN = 0, idbMax = 0, toMax = 0, yields = 0;
  let ivAt = Date.now(), ivGap = 0;
  const iv = setInterval(() => { ticks++; ivGap = Math.max(ivGap, Date.now() - ivAt); ivAt = Date.now(); }, 10);
  let stop = false;
  const to = () => { const t = Date.now(); setTimeout(() => { toMax = Math.max(toMax, Date.now() - t - 50); if (!stop) to(); }, 50); }; to();
  const sub = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(1), 20)'])));
  sub.onmessage = () => subN++;
  const db = await new Promise((res, rej) => { const q = indexedDB.open('yt', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const get = () => { const t = Date.now(); const q = db.transaction('s').objectStore('s').get(1); q.onsuccess = () => { idbN++; idbMax = Math.max(idbMax, Date.now() - t); if (!stop) get(); }; }; get();
  await new Promise((r) => setTimeout(r, 200));
  postMessage({ t: 'go' });
  const end = Date.now() + ms;
  let spent = 0;
  while (Date.now() < end) {
    const s = Date.now(); while (Date.now() - s < y.sliceMs) {}
    postMessage({ t: 'frame' });
    const a = performance.now(); await y.yield(); spent += performance.now() - a; yields++;
  }
  stop = true; clearInterval(iv); sub.terminate(); y.close();
  postMessage({ t: 'done', r: { useMc, yields, yieldMsAvg: spent / yields, ticks, ivGap, subN, idbN, idbMax, toMax, inputs: inputs.length, inputMax: Math.max(0, ...inputs) } });
};
const inputs = [];
`;
const page = `
window.run = (useMc, hops, sliceMs) => new Promise((res) => {
  const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(makeYielderSrc + workerMain)}])));
  let sent = 0, frames = 0, timer = null;
  w.onerror = (e) => res({ error: e.message });
  w.onmessage = (ev) => {
    const d = ev.data;
    if (d.t === 'go') timer = setInterval(() => { sent++; w.postMessage({ t: 'input', at: Date.now() }); }, 15);
    else if (d.t === 'frame') frames++;
    else { clearInterval(timer); setTimeout(() => { w.terminate(); res(Object.assign(d.r, { sent, frames })); }, 100); }
  };
  w.postMessage({ useMc, hops, sliceMs, ms: 3000 });
});
`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const html = path.join(os.tmpdir(), 'yield_loop_test.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><script>' + page + '</script>');
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(html);
  const out = { results: [], fails: [] };
  // 第三個參數「跳數:間隔,…」可一次比較多種；不給就比舊法與產品預設
  const hopList = (process.argv[3] || '').split(',').filter(Boolean).map((v) => v.split(':').map(Number));
  for (const [useMc, hops, sliceMs] of hopList.length ? [[false, 1], ...hopList.map((h) => [true, ...h])] : [[false, 1], [true]]) {
    const r = await win.webContents.executeJavaScript(`run(${useMc}, ${hops}, ${sliceMs})`);
    r.hops = hops; out.results.push(r);
    const need = (c, m) => { if (!c) out.fails.push((useMc ? 'mc: ' : 'timeout: ') + m); };
    need(!r.error, r.error);
    need(r.frames === r.yields, '往頁面送的訊息漏了');
    need(r.inputs >= r.sent - 3, '輸入漏收 ' + r.inputs + '/' + r.sent);
    need(r.inputMax <= 100, '輸入延遲 ' + r.inputMax);
    // 挨餓＝被無限期往後推：看最長間隔（一片 30 毫秒，容許慢機器跨兩三片）；次數只記錄
    need(r.ivGap <= 150, '間隔計時器最長間隔 ' + r.ivGap);
    if (useMc && !out.results[0].useMc) need(r.ticks >= out.results[0].ticks * 0.9, '間隔計時器次數 ' + r.ticks + ' 低於舊法 ' + out.results[0].ticks + ' 的九成');
    need(r.toMax <= 100, '延時計時器晚 ' + r.toMax);
    need(r.idbN >= r.yields * 0.5 && r.idbMax <= 150, '資料庫回呼挨餓 ' + r.idbN + ' 最久 ' + r.idbMax);
    need(r.subN >= 100, '子執行緒訊息挨餓 ' + r.subN);
  }
  out.ok = out.fails.length === 0;
  const txt = JSON.stringify(out, null, 1);
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), txt);
  console.log(txt);
  app.exit(out.ok ? 0 : 1);
});
