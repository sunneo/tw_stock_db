// 把 wine-native 的宿主程式打包成單一 Worker 腳本（網頁與桌面共用）：
//   node tools/build_web_runtime.js [輸出檔，預設 $TMPDIR/wine_web_worker.js]
// 做法：從 web/worker_entry.js 出發，沿 require('./…') 收集 CommonJS 模組，包成極小的模組登錄表；
// fs／path／os／crypto／child_process／url 與 Buffer／process 由 web/shims.js 提供（宿主程式本身不改）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const ENTRY = path.resolve(__dirname, '../web/worker_entry.js');
const SHIMS = path.resolve(__dirname, '../web/shims.js');
const BUILTIN = new Set(['fs', 'path', 'os', 'crypto', 'child_process', 'url', 'zlib']);

function build() {
const mods = new Map();   // 絕對路徑 → 原始碼
function add(file) {
  if (mods.has(file)) return;
  let src = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.json')) src = 'module.exports = ' + src.trim() + ';';
  mods.set(file, src);
  const re = /require\(\s*(['"])([^'"]+)\1\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[2];
    if (BUILTIN.has(name)) continue;
    if (!name.startsWith('.')) throw new Error(file + '：未處理的外部相依 ' + name);
    let t = path.resolve(path.dirname(file), name);
    if (!fs.existsSync(t) && fs.existsSync(t + '.js')) t += '.js';
    if (!fs.existsSync(t)) {
      // 條件式相依（例如 x86_subset 的 typeof require 判斷）找不到時，在執行期才會丟錯；這裡只警告
      console.warn('警告：' + file + ' 的 require(' + name + ') 找不到檔案');
      continue;
    }
    add(t);
  }
}
add(ENTRY);
const DEV = process.env.WSNAP_DEV === '1' && path.resolve(__dirname, 'wsnap_dev.js'); if (DEV) add(DEV);   // 開發工具才有；沒設時產物不變

const root = path.resolve(__dirname, '../..');   // renderer/src/winewasm
const key = (f) => path.relative(root, f).replace(/\\/g, '/').replace(/^(\.\.\/)+/, '');   // 上層目錄的模組（terminal/fapfs_*.js）去掉開頭的 ../，和 norm() 的結果一致
let out = '// 由 wine-native/tools/build_web_runtime.js 產生，勿手改。\n\'use strict\';\n(function () {\n';
out += 'const SH = (function () { const module = { exports: {} };\n' + fs.readFileSync(SHIMS, 'utf8') + '\nreturn module.exports; })();\n';
out += 'const Buffer = SH.Buffer, process = SH.process; self.Buffer = Buffer;\n';
out += 'const defs = {};\n';
for (const [f, src] of mods) {
  out += 'defs[' + JSON.stringify(key(f)) + '] = function (module, exports, require, __dirname, __filename) {\n' + src + '\n};\n';
}
out += `const cache = {};
function dirOf(k) { const i = k.lastIndexOf('/'); return i < 0 ? '' : k.slice(0, i); }
function norm(p) { const o = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') o.pop(); else o.push(s); } return o.join('/'); }
function load(k) {
  if (cache[k]) return cache[k].exports;
  if (!defs[k]) throw new Error('模組不存在：' + k);
  const module = cache[k] = { exports: {} };
  const req = (name) => {
    if (SH.MODULES[name]) return SH.MODULES[name];
    let t = norm(dirOf(k) + '/' + name);
    if (!defs[t] && defs[t + '.js']) t += '.js';
    return load(t);
  };
  defs[k].call(module.exports, module, module.exports, req, '/' + dirOf(k), '/' + k);
  return module.exports;
}
const entry = load(${JSON.stringify(key(ENTRY))});
self.WineConsole = entry;${DEV ? '\nload(' + JSON.stringify(key(DEV)) + ');' : ''}
self.onmessage = async (e) => {
  const m = e.data;
  // 即時輸入（§2.25）：主執行緒在執行中送 {type:'input', ev}；模擬器在切片之間讓出事件迴圈才收得到（見 m0_run.js 的 live 分支）
  if (m && m.type === 'input') { entry.pushLiveInput(m.ev); return; }
  // §2.727 host returns a used gui_frame buffer for reuse (transfer back); pool in worker_entry
  if (m && m.type === 'gui_frame_return') { entry.pushGuiFrameReturn(m.buffer); return; }
  if (m && m.type === 'flow_ack') { entry.pushFlowAck(m); return; }   // 沒有共享記憶體時頁面回覆已處理的畫面與聲音
  if (m && m.type === 'record') { entry.pushRecord(m); return; }   // 執行紀錄（run_log.js）
  if (m && m.type === 'state') { entry.pushState(m); return; }   // 狀態存檔與讀檔（state_slots.js）
  if (m && m.type === 'aux_run') {   // aux worker 本體（guest 音訊緒；宿主頁面用同一份腳本開的第二個 Worker）
    self.postMessage({ type: 'aux_started' });   // 頁面靠它分 spawn 失敗（可降回 coop）與跑起來後死亡
    try { entry.runAux(m, (x, t) => self.postMessage(x, t)); }
    catch (err) { self.postMessage({ type: 'aux_end', reason: 'error', error: String(err && err.stack || err) }); }
    return;
  }
  if (m && m.type === 'aux_spawn_failed') { entry.pushAuxSpawnFailed(m); return; }   // 宿主 spawn 失敗：緒降回 coop
  if (m && m.type === 'aux_died') { entry.pushAuxDied(m); return; }   // aux 跑起來後死亡
  if (!m || m.type !== 'run') return;
  Object.assign(process.env, m.env || {});
  process.onStderr = (b) => self.postMessage({ type: 'stderr', bytes: Uint8Array.from(b) });
  const t = (b) => b;
  try {
    const exitCode = await entry.runConsole(m, (x, t) => self.postMessage(x, t));   // transfer list passthrough (gui_frame rgba zero-copy)
    self.postMessage({ type: 'end', exitCode });
  } catch (err) {
    self.postMessage({ type: 'end', exitCode: null, error: String(err && err.stack || err) });
  }
};
})();
`;
return { out, mods, key };
}

module.exports = { build };
if (require.main === module) {
const { out, mods, key } = build();
const dest = process.argv[2] || path.join(os.tmpdir(), 'wine_web_worker.js');
fs.writeFileSync(dest, out);
console.log('已寫出 ' + dest + '（' + out.length + ' 位元組，' + mods.size + ' 個模組）');
for (const f of mods.keys()) console.log('  ' + key(f));
}
