'use strict';
// 防止不知不覺弄壞使用者的舊存檔：記住「存讀程式」與「轉接 DLL」的雜湊，任何一個變了就失敗，由改的人判斷（規則寫在 savestate.js 的 SHIM_ABI 上方）。
// 判斷完執行 node wine-native/state_compat.test.js --accept 更新 state_compat.json，一起提交。
const fs = require('fs'), path = require('path'), crypto = require('crypto'), SS = require('./savestate.js'), { SHIMS } = require('./host_shims.js');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16), root = path.join(__dirname, '..'), FILE = path.join(__dirname, 'state_compat.json');
// 從開頭那一行取到同縮排的結尾；單行的只取那一行。註解與空白不算
function block(file, start) {
  const ls = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/), i = ls.findIndex((l) => l.includes(start)); if (i < 0) throw new Error(file + ' 找不到 ' + start + '：存讀程式搬家了，請更新這支測試');
  const pad = /^\s*/.exec(ls[i])[0]; let j = i; if (/[{(\[]\s*(\/\/.*|\/\*.*)?$/.test(ls[i])) for (j = i + 1; j < ls.length && !(ls[j].startsWith(pad) && /^[})\]]/.test(ls[j].slice(pad.length))); j++);
  return ls.slice(i, j + 1).map((l) => l.replace(/\s\/\/ .*$|(\/\*.*?\*\/)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
const FORMATS = [['wine-native/savestate.js', 'const WSRV = ['], ['wine-native/savestate.js', 'const UNIX = ['], ['wine-native/savestate.js', '  const root = {'], ['wine-native/m0_run.js', 'cpu.runState = {'], ['wine-native/m0_run.js', 'coopState = { get:'],
  ['wine-native/unix_host.js', 'self.guiState = { get:'], ['wine-native/unix_host.js', 'this.winClass.set('], ['wine-native/wsrv_host.js', 'w.libcState = {'], ['wine-native/wsrv_host.js', 'const hostState = {'], ['wine-native/web/shims.js', 'api.__state = { get:'], ['wine-native/slice_cut.js', 'getState: ()'],
  ['gfx-idiom/gl_forward.js', 'function saveState('], ['gfx-idiom/gl_forward.js', 'function loadState('], ['gfx-idiom/d3d_forward.js', 'saveState(g) {'], ['gfx-idiom/d3d_forward.js', 'loadState(d) {'], ['gfx-idiom/glide_forward.js', 'function saveState('], ['gfx-idiom/glide_forward.js', 'function loadState('],
  ['wine-native/raster_webgl.js', 'function saveState('], ['wine-native/raster_webgl.js', 'function loadState('], ['wine-native/pcm_streams.js', 'saveState: ()'], ['wine-native/pcm_streams.js', 'loadState('], ['wine-native/indeo_host.js', 'const saveState ='], ['wine-native/indeo_host.js', 'function loadState('], ['wine-native/indeo_host.js', 'save: () => ({ fcc']];
const now = { version: SS.VERSION, abi: SS.SHIM_ABI, late: Object.keys(SS.LATE).sort(), formats: Object.fromEntries(FORMATS.map(([f, s]) => [f + '　' + s, sha(block(f, s))])), shims: Object.fromEntries(Object.keys(SHIMS).sort().map((k) => [k, sha(SHIMS[k].b64)])) };
if (process.argv.includes('--accept')) { fs.writeFileSync(FILE, JSON.stringify(now, null, 1) + '\n'); console.log('已更新 state_compat.json（格式 ' + now.version + '、協定 ' + now.abi + '）'); process.exit(0); }
const was = JSON.parse(fs.readFileSync(FILE, 'utf8')), diff = (k) => [...new Set([...Object.keys(was[k]), ...Object.keys(now[k])])].filter((x) => was[k][x] !== now[k][x]), f = diff('formats'), d = diff('shims'), msg = [];
if (f.length) msg.push('存讀程式改了：\n  ' + f.join('\n  ') + '\n  新增欄位 → savestate.js 的 LATE 登記預設值；改名、改意義 → VERSION 加一；各模組自己的內容（顯示卡、聲音、影片）要能讀舊的，不能就 VERSION 加一。');
if (d.length) msg.push('轉接 DLL 改了：\n  ' + d.join('、') + '\n  與宿主的指令協定（代號、參數、記憶體位址）沒變 → 不必改版本；變了 → savestate.js 的 SHIM_ABI 加一。');
if (was.version !== now.version || was.abi !== now.abi || String(was.late) !== String(now.late)) msg.push('版本或預設值登記和紀錄不同。');
if (msg.length) { console.error(msg.join('\n') + '\n判斷完執行 node wine-native/state_compat.test.js --accept，並一起提交 state_compat.json。'); process.exit(1); }
console.log('state_compat ok');
