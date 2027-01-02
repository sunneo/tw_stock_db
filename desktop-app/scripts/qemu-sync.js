#!/usr/bin/env node
// 把 redmine_ai_chat 外掛的瀏覽器 QEMU 逐字抄進 renderer/src/qemu/ported/（不改邏輯；外掛修好的東西再跑一次就拿得到）。
// 用法：node scripts/qemu-sync.js [外掛資料夾] [--work]　（省略＝隔壁的 WebServices）；之後 node scripts/build-qemu-program.js。
//   抄的是外掛 git 裡最後一次 commit 的內容（別人可能正在改那個資料夾）；--work 改抄工作目錄。
//   唯一的改動在 EDITS：找不到要改的那一行就停，不會默默少改。公司與個人字樣用 docs-editors-clean 的規則換掉，再掃描一次，有就停。
//   計算用的模組（外掛 ai_chat_qemu_gpu_worker.js 的 SCRIPTS）：js-gpgpu 子模組有的（KIR、OpenCL）不抄，用本 repo 的 renderer/src/gpgpu＋gpgpu-patches；
//   子模組沒有的（clc_wgsl、wgsl_drv、ptx*、cuda_*）是外掛寫的，換回這裡的檔名與 require 後放 renderer/src/gpu/（那幾個檔不要在這裡手改）。
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process'), C = require('./docs-editors-clean.js');
const APP = path.join(__dirname, '..'), OUT = path.join(APP, 'renderer', 'src', 'qemu', 'ported');
const WORK = process.argv.includes('--work'), SRC = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(APP, '..', '..', 'WebServices', 'redmine', 'plugins', 'redmine_ai_chat'));
const git = (...a) => cp.execFileSync('git', ['-C', SRC, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
const read = (p) => (WORK ? fs.readFileSync(path.join(SRC, p), 'utf8') : git('show', 'HEAD:./' + p));

// 頁面依序載入的程式（build-qemu-program.js 用同一份順序）
const CUDA = ['async_queue', 'gpu_pool', 'kernel_gen', 'core', 'nn', 'preload', '', 'py', 'bench', 'bench_run', 'select', 'route', 'op_run'].map((n) => 'ai_chat_gpu' + (n && '_' + n));
const PAGE = ['ai_chat_dialog', 'ai_chat_persistent_storage', 'ai_chat_file_sink', 'ai_chat_fap_store', 'ai_chat_window', 'ai_chat_gui_host'].concat(CUDA,
  ['ai_chat_qemu_desktop', 'ai_chat_qemu_swap', 'ai_chat_qemu_gpu_bin', 'ai_chat_qemu_gpu', 'ai_chat_qemu_mount_bin', 'ai_chat_qemu_mount', 'ai_chat_qemu_conf', 'ai_chat_terminal']);
const WORKERS = ['ai_chat_qemu_gpu_worker', 'ai_chat_qemu_mount_worker'];
const VENDOR = ['xterm.js', 'xterm-addon-fit.js', 'xterm-pty.js', 'qemu-net/stack.js', 'qemu-net/stack-worker.js', 'qemu-net/QEMU_NET_LICENSE.txt'];

const EDITS = {
  // 系統檔就在這台電腦上（本機伺服器），瀏覽器裡不用再存一份
  'javascripts/ai_chat_terminal.js': [['        return qemuAssetPut(stored).catch(function (e) {', '        return (window.FaQemuLocal ? Promise.resolve() : qemuAssetPut(stored)).catch(function (e) {']]
};

// __req('ai_chat_gpu_x.js', 'FaX') → require('./x.js') 或子模組裡的位置
function gpuModule(stem, layout) {
  const t = read('assets/javascripts/ai_chat_gpu_' + stem + '.js').replace(/^var __req = function.*\n/m, '').replace(/__req\('ai_chat_gpu_(\w+)\.js', '\w+'\)/g, (m, n) => "require('" + (layout[n] ? '../gpgpu/' + layout[n] : '.') + '/' + n + ".js')").replace(/\bai_chat_gpu_(\w+)\.js/g, '$1.js');
  if (/\b__req\b|\b__T\(/.test(t)) throw new Error(stem + '：有換不掉的寫法'); return t;
}
const stems = (worker) => [...(/var SCRIPTS = (\[\[[^]*?\]\]);/.exec(worker) || [])[1].matchAll(/\['(\w+)', 'Fa\w+'\]/g)].map((m) => m[1]);

function collect() {
  const out = {}, js = (n) => { out['javascripts/' + n] = read('assets/javascripts/' + n); };
  PAGE.concat(WORKERS).forEach((n) => js(n + '.js')); VENDOR.forEach((n) => js('vendor/' + n));
  out['stylesheets/ai_chat.css'] = read('assets/stylesheets/ai_chat.css'); out['stylesheets/xterm.css'] = read('assets/stylesheets/vendor/xterm.css');
  const files = /var FILES = \[([^\]]+)\]/.exec(out['javascripts/ai_chat_gpu_py.js'])[1].match(/'[^']+'/g).map((x) => x.slice(1, -1));
  files.forEach((f) => { out['pybridge/gpu/' + f] = read('assets/pybridge/gpu/' + f); });
  out['pybridge/pyopencl_backend/_cl.py'] = read('assets/pybridge/pyopencl_backend/_cl.py');
  // Redmine 附的 jQuery 檔前面是 jQuery 2.2.4，後面是 UI 與 ujs；只要前面
  const jq = read('../../public/javascripts/jquery-2.2.4-ui-1.11.0-ujs-5.2.4.5.js'), cut = jq.indexOf('/*! jQuery UI');
  if (!jq.startsWith('/*! jQuery v2.2.4') || cut < 50000) throw new Error('jQuery 檔的樣子變了'); out['javascripts/vendor/jquery-2.2.4.js'] = jq.slice(0, cut);
  // 介面文字：外掛頁面上的 window.AiChatTerminalLabels
  const erb = read('app/views/ai_chat/index.html.erb'), at = erb.indexOf('window.AiChatTerminalLabels'), yml = read('config/locales/zh-TW.yml'), labels = {};
  for (const m of erb.slice(at, erb.indexOf('};', at)).matchAll(/%w\[([^\]]+)\][^]*?l\("(\w+?)#\{key\}"/g)) for (const k of m[1].trim().split(/\s+/)) {
    const v = new RegExp('^  ' + m[2] + k + ':\\s*(.+)$', 'm').exec(yml); if (v) labels[k] = /^"/.test(v[1]) ? JSON.parse(v[1]) : v[1].replace(/^'([^]*)'$/, '$1').replace(/''/g, "'");
  }
  if (Object.keys(labels).length < 40) throw new Error('介面文字抓不到'); out['labels.json'] = JSON.stringify(labels, null, 1) + '\n';
  return out;
}

function main() {
  if (!C.hasWords()) { console.error('沒有 scripts/docs-editors-clean.private.json，不能抄（抄過來的檔案會公開）'); process.exit(2); }
  const files = collect(), layout = JSON.parse(fs.readFileSync(path.join(APP, 'renderer/src/gpgpu/layout.json'), 'utf8')).modules, gpu = {};
  for (const n of stems(files['javascripts/ai_chat_qemu_gpu_worker.js'])) if (!layout[n]) gpu[n + '.js'] = C.words(gpuModule(n, layout));
  for (const [f, list] of Object.entries(EDITS)) for (const [a, b] of list) { if (files[f].split(a).length !== 2) throw new Error(f + ' 要改的那一行變了：' + a.trim()); files[f] = files[f].replace(a, () => b); }
  for (const f in files) files[f] = C.words(files[f]);
  const bad = C.scan(Object.entries(files).concat(Object.entries(gpu)).map(([p, t]) => ({ path: p, data: Buffer.from(t) }))); if (bad.length) { console.error('有不能公開的字樣：\n' + bad.join('\n')); process.exit(1); }
  fs.rmSync(OUT, { recursive: true, force: true }); const sums = {};
  for (const f of Object.keys(files).sort()) { const to = path.join(OUT, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, files[f]); sums[f] = crypto.createHash('sha256').update(files[f]).digest('hex').slice(0, 16); }
  for (const n of ['cuda', 'zstd']) { // 外掛的測試：路徑換成這裡的
    const at = (x) => (layout[x] ? '../gpgpu/' + layout[x] : '.') + '/' + x + '.js';
    const t = read('test/ai_chat_gpu_' + n + '.test.js').replace("J = '../assets/javascripts/ai_chat_gpu_', ", '').replace(/require\(J \+ '(\w+)\.js'\)/g, (m, x) => "require('" + at(x) + "')").replace(/'\.\.\/assets\/javascripts\/ai_chat_gpu_(\w+)\.js'/g, (m, x) => "'" + at(x) + "'")
      .replace("path.join(__dirname, '../assets/javascripts')", '__dirname').replace("J + '/ai_chat.js'", "J + '/../qemu/ported/javascripts/ai_chat_terminal.js'").replace(/test\/ai_chat_gpu_(\w+)\.test\.js/g, 'renderer/src/gpu/$1_ported.test.js').replace(/\bai_chat_gpu_(\w+)\.js/g, '$1.js').replace(/\{ input: /g, '{ windowsHide: true, input: ').replace("['--version'])", "['--version'], { windowsHide: true })");
    if (/assets\/javascripts|ai_chat_gpu_|ai_chat\.js|require\(J/.test(t)) throw new Error(n + ' 的測試：有換不掉的寫法'); gpu[n + '_ported.test.js'] = C.words(t);
  }
  for (const f in gpu) fs.writeFileSync(path.join(APP, 'renderer/src/gpu', f), gpu[f]);
  let commit = ''; try { commit = git('rev-parse', '--short', 'HEAD').trim() + (WORK ? '＋未 commit 的修改' : ''); } catch (_) { /* 不在 git 裡 */ }
  fs.writeFileSync(path.join(OUT, 'SOURCE.json'), JSON.stringify({ from: 'redmine_ai_chat', commit, files: sums }, null, 1) + '\n');
  console.log('已抄 ' + Object.keys(files).length + ' 個檔與 renderer/src/gpu 的 ' + Object.keys(gpu).join('、') + '（外掛 ' + (commit || '?') + '）。接著執行 node scripts/build-qemu-program.js');
}
module.exports = { PAGE, WORKERS, VENDOR, stems };
if (require.main === module) main();
