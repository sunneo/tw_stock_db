'use strict';
/* 不開瀏覽器跑主控台程式，看請求與畫面文字：node run.js <程式.exe> [參數…]
 *   LOG=1 列出每個主控台請求；TEXTMODE=1 不開視窗（照舊走終端機文字）；CP=950 預設字碼頁；CWD_FILES 不支援
 *   KEYS='[[毫秒,"文字或 {鍵名}"],…]'  例：[[1500,"abc{Backspace}{Enter}"]]；GUI=1 視窗程式
 * 沒有 OffscreenCanvas，所以只驗文字格；畫面在真介面驗（tools/app-run）。 */
const fs = require('fs'), path = require('path'), { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.resolve(__dirname, '../..'), ASSETS = process.env.WINE_ASSETS || 'D:/Downloads/muse-wine-worker/.wine-work/assets/wine';
if (isMainThread) {
  const [, , exe, ...args] = process.argv, sab = new SharedArrayBuffer(4 * (4 + 256 * 8)), ctl = new Int32Array(sab);
  const w = new Worker(__filename, { workerData: { exe, args, sab } });
  const con = (kind, vk, up, ch, st = 0) => { const n = Atomics.load(ctl, 0), b = 4 + (n % 256) * 8; ctl[b] = 9; ctl[b + 1] = kind; ctl[b + 2] = st; ctl[b + 3] = vk; ctl[b + 4] = up ? 1 : 0; ctl[b + 5] = ch; Atomics.store(ctl, 0, n + 1); Atomics.notify(ctl, 0); };
  const VK = { Enter: [13, 13], Backspace: [8, 8], Tab: [9, 9], Escape: [27, 27], Left: [37, 0], Up: [38, 0], Right: [39, 0], Down: [40, 0], Home: [36, 0], End: [35, 0], Delete: [46, 0], Insert: [45, 0], F1: [112, 0], 'Ctrl+C': [67, 3, 8], 'Ctrl+Z': [90, 26, 8] };
  const type = (t) => { for (const m of t.matchAll(/\{([^}]+)\}|([\s\S])/g)) { if (m[1] === 'Close') { con(2, 0, false, 0); continue; } if (m[1]) { const [vk, ch, st] = VK[m[1]]; con(0, vk, false, ch, st); con(0, vk, true, ch, st); } else con(3, 0, false, m[2].charCodeAt(0)); } };
  w.on('message', (m) => {
    if (m.type === 'stdout') process.stdout.write('[stdout] ' + Buffer.from(m.bytes)); else if (m.type === 'stderr') process.stdout.write(m.text || Buffer.from(m.bytes).toString());
    else if (m.type === 'started') for (const [ms, t] of JSON.parse(process.env.KEYS || '[]')) setTimeout(() => type(t), ms);
    else if (m.type === 'gui_window' || m.type === 'con_end' || m.type === 'state') console.log('[' + m.type + ']', JSON.stringify(m));
    else if (m.type === 'end') { console.log('[end] 結束碼 ' + m.exitCode + (m.error ? ' ' + m.error : '')); if (m.screen !== undefined) console.log('--- 畫面 ---\n' + m.screen + '\n---'); process.exit(0); }
  });
  setTimeout(() => { console.log('逾時'); process.exit(3); }, (+process.env.SECS || 60) * 1000);
} else {
  const vm = require('vm'), { exe, args, sab } = workerData, src = require('../build_web_runtime.js').build().out, bytes = (f) => new Uint8Array(fs.readFileSync(f));
  const self_ = { postMessage: (m) => { if (m.type === 'end') { const c = ctx.__wineCpu, u = c && c.wineHost && c.wineHost(); if (u && u.con) m.screen = u.con.core.text(!!process.env.FULL); } if (m.type === 'state' && m.op === 'ready') parentPort.postMessage({ type: 'started' }); if (m.type !== 'gui_frame' && m.type !== 'progress' && m.type !== 'mount') parentPort.postMessage(m); } };
  const ctx = vm.createContext({ self: self_, WebAssembly, TextEncoder, TextDecoder, console, performance, Intl, setTimeout, clearTimeout, setInterval, clearInterval, MessageChannel, SharedArrayBuffer, Atomics, URL, crypto: require('crypto').webcrypto, atob: (x) => Buffer.from(x, 'base64').toString('latin1'), btoa: (x) => Buffer.from(x, 'latin1').toString('base64') });
  vm.runInContext(src, ctx);
  const live = !process.env.TEXTMODE;
  require('../../web/assets_loader.js').loadWineAssets((rel) => Promise.resolve(bytes(path.join(ASSETS, rel)))).then((assets) => self_.onmessage({ data: { type: 'run', assets, exe: bytes(exe), exeName: path.basename(exe), args, files: {}, extraDlls: {}, cwd: '/work', live, inputSab: live ? sab : undefined, screen: process.env.GUI ? [1024, 768] : undefined, jit: true, console: live ? { window: !process.env.GUI, log: !!process.env.LOG, cp: +process.env.CP || 437 } : undefined, env: JSON.parse(process.env.XENV || '{}') } }));
}
