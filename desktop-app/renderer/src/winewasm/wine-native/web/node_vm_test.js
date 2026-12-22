// 在「沒有 Node 全域」的 vm 沙箱裡執行打包後的 Worker 腳本，模擬網頁 Worker 環境，跑 hello.exe 並檢查輸出與結束碼。
//   node web/node_vm_test.js <wine_web_worker.js> <assets 目錄（含 wine/）> <exe> [預期輸出（latin1）] [預期結束碼]
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { loadWineAssets } = require('./assets_loader.js');
(async () => {
  const [, , workerJs, assetDir, exePath, wantOut, wantCode] = process.argv;
  const assets = await loadWineAssets((rel) => Promise.resolve(new Uint8Array(fs.readFileSync(path.join(assetDir, 'wine', rel)))));
  const exe = new Uint8Array(fs.readFileSync(exePath));
  const out = []; let end = null, resolveEnd; const ended = new Promise((r) => { resolveEnd = r; });
  // GUI：把每個 gui_frame（RGBA 髒矩形）貼回整個表面（BGRA），印摘要；GUIPNG=<檔> 存成 PNG（與 m0_run.js 的 GUIPNG 相同格式）
  let surf = null, sw = 0, sh = 0; const guiRects = [];
  const gui = (m) => {
    guiRects.push([m.x, m.y, m.w, m.h]); sw = m.sw; sh = m.sh;
    if (process.env.HWNDDBG && !gui.seen) { gui.seen = 1; console.log('HWND ' + m.hwnd); }
    if (!surf) surf = Buffer.alloc(m.sw * m.sh * 4);
    for (let yy = 0; yy < m.h; yy++) for (let xx = 0; xx < m.w; xx++) {
      const si = (yy * m.w + xx) * 4, di = ((m.y + yy) * m.sw + (m.x + xx)) * 4;
      surf[di] = m.rgba[si + 2]; surf[di + 1] = m.rgba[si + 1]; surf[di + 2] = m.rgba[si]; surf[di + 3] = 255;
    }
  };
  const self_ = {
    postMessage: (m) => { if (m.type === 'gui_window') console.log('HOSTWIN hwnd=' + m.hwnd + ' x=' + m.x + ' y=' + m.y + ' w=' + m.w + ' h=' + m.h + (m.gone ? ' gone' : '')); if (m.type === 'stdout') out.push(Buffer.from(m.bytes || m.text || "")); else if (m.type === 'end') { end = m; resolveEnd(); } else if (m.type === 'file') console.log('FILE ' + m.path + ' = ' + JSON.stringify(Buffer.from(m.bytes || m.text || "").toString())); else if (m.type === 'stderr') process.stderr.write(Buffer.from(m.bytes || m.text || "")); else if (m.type === 'gui_frame') gui(m); },
  };
  // 刻意不給 require／process／Buffer／module／fs：任何殘留的 Node 相依都會在這裡 ReferenceError
  const ctx = vm.createContext({ self: self_, atob: (s) => Buffer.from(s, "base64").toString("latin1"), btoa: (s) => Buffer.from(s, "latin1").toString("base64"), WebAssembly, TextEncoder, TextDecoder, console, performance, Intl, Date, Math, Uint8Array, Uint16Array, Uint32Array, Int32Array, Int16Array, Int8Array, Float64Array, Float32Array, BigInt, BigInt64Array, BigUint64Array, DataView, ArrayBuffer, SharedArrayBuffer, Map, Set, Object, Array, String, Number, JSON, Error, Promise, Symbol, setTimeout, clearTimeout, parseInt, parseFloat, isNaN, RegExp, Reflect, Proxy, WeakMap, SharedArrayBuffer: process.env.NOSAB ? undefined : SharedArrayBuffer });
  vm.runInContext(fs.readFileSync(workerJs, 'utf8'), ctx);
  // LIVE='[{"at":ms,"ev":{...}}]'：執行中（非同步）送入輸入事件，模擬主執行緒 postMessage({type:'input'})
  if (process.env.LIVE) for (const { at, ev } of JSON.parse(process.env.LIVE)) setTimeout(() => self_.onmessage({ data: { type: 'input', ev } }), at);
  await self_.onmessage({ data: { type: 'run', assets, exe, exeName: path.basename(exePath), args: [], files: process.env.VMFILES ? Object.fromEntries(Object.entries(JSON.parse(process.env.VMFILES)).map(([k, v]) => [k, new Uint8Array(Buffer.from(v))])) : undefined, cwd: process.env.VMCWD, env: process.env.WENV ? JSON.parse(process.env.WENV) : {}, input: process.env.INPUT ? JSON.parse(process.env.INPUT) : undefined, inputDebug: !!process.env.INPUTDBG, live: !!process.env.LIVE,
    // HOSTFONTS=1：讀 %WINDIR%\Fonts 的本機字型；HOSTFONTS=<目錄>：讀指定目錄（測試用）。未設定＝不給本機字型
    hostFonts: process.env.HOSTFONTS ? require('./host_fonts_node.js').readHostFonts(process.env.HOSTFONTS === '1' ? undefined : process.env.HOSTFONTS).files : undefined } });
  await ended;
  const text = Buffer.concat(out).toString('latin1');
  if (guiRects.length) {
    console.log('GUIFLUSH n=' + guiRects.length + ' rects=' + JSON.stringify(guiRects) + ' surface=' + sw + 'x' + sh);
    if (process.env.GUIPNG) require('../tools/gui_png.js').save(process.env.GUIPNG, { sw, sh, bits: surf });
    // GUIPIX='x,y;x,y'：印出表面上這些點的 RGB（驗收用，不靠肉眼看圖）
    // GUIREGION='x,y,w,h'：印出表面這個矩形的 FNV-1a 雜湊（比較兩次執行的畫面是否不同，不靠肉眼）
    if (process.env.GUIREGION) { const [rx, ry, rw, rh] = process.env.GUIREGION.split(',').map(Number); let hh = 0x811c9dc5; for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) { const i = (y * sw + x) * 4; hh = Math.imul(hh ^ surf[i] ^ (surf[i + 1] << 8) ^ (surf[i + 2] << 16), 16777619); } console.log('REGION hash=' + (hh >>> 0).toString(16)); }
    if (process.env.GUIPIX) for (const pt of process.env.GUIPIX.split(';')) { const [x, y] = pt.split(',').map(Number); const i = (y * sw + x) * 4; console.log('PIX ' + x + ',' + y + ' rgb=' + surf[i + 2] + ',' + surf[i + 1] + ',' + surf[i]); }
  }
  console.log('stdout=' + JSON.stringify(text) + ' exit=' + end.exitCode + (end.error ? '\n' + end.error : ''));
  if (end.error) process.exit(1);
  if (wantOut !== undefined && text !== JSON.parse('"' + wantOut + '"')) { console.error('輸出不符'); process.exit(1); }
  if (wantCode !== undefined && end.exitCode !== Number(wantCode)) { console.error('結束碼不符'); process.exit(1); }
  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
