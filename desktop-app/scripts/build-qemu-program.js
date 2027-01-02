#!/usr/bin/env node
// 把 QEMU 視窗的網頁程式收成一個主行程模組 qemu-program.js（{ version, files: { 網址路徑: 內容 } }），由 qemu-guest.js 的本機伺服器送出。
// 做成 .js 模組：打包清單與熱更新清單本來就會收主行程 require 到的檔案，不用另外處理。來源：
//   renderer/src/qemu/ported/（scripts/qemu-sync.js 抄來的）、renderer/src/qemu/host.js 與 page.html（這裡寫的）、gpgpu 子模組＋補丁＋renderer/src/gpu（OpenCL／KIR）。
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), S = require('./qemu-sync.js'), { resolvePatched } = require('./gpgpu-patch.js');
const APP = path.join(__dirname, '..'), Q = path.join(APP, 'renderer/src/qemu'), P = path.join(Q, 'ported'), G = path.join(APP, 'renderer/src/gpgpu');
const rd = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

function build() {
  const files = {}, labels = rd(path.join(P, 'labels.json')).trim();
  (function walk(rel) {
    for (const e of fs.readdirSync(path.join(P, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(r); else if (!/^(SOURCE|labels)\.json$/.test(r)) files['/' + r.replace(/^javascripts\//, 'j/')] = rd(path.join(P, r));
    }
  })('');
  const layout = JSON.parse(rd(path.join(G, 'layout.json'))).modules;
  for (const n of S.stems(files['/j/ai_chat_qemu_gpu_worker.js'])) {
    const f = (layout[n] && resolvePatched(G, path.join(APP, 'renderer/src/gpgpu-patches'), layout[n], n + '.js')) || path.join(APP, 'renderer/src/gpu', n + '.js');
    if (!fs.existsSync(f)) throw new Error('外掛的 OpenCL 程式多用了 ' + n + '：先跑 node scripts/qemu-sync.js');
    files['/j/ai_chat_gpu_' + n + '.js'] = rd(f);
  }
  files['/j/host.js'] = rd(path.join(Q, 'host.js'));
  const order = ['vendor/jquery-2.2.4'].concat(S.PAGE.slice(0, -1), ['host'], S.PAGE.slice(-1));
  const html = rd(path.join(Q, 'page.html')).replace('/*LABELS*/null', () => labels.replace(/</g, '\\u003c')).replace('<!--SCRIPTS-->', () => order.map((n) => '<script src="/j/' + n + '.js"></script>').join('\n'));
  const version = crypto.createHash('sha256').update(JSON.stringify([files, html])).digest('hex').slice(0, 12); files['/'] = html.split('__VERSION__').join(version);
  return '// 由 scripts/build-qemu-program.js 產生，不要手改：QEMU 視窗的網頁程式。\n"use strict";\nmodule.exports = { version: ' + JSON.stringify(version) + ', files: {\n' +
    Object.keys(files).sort().map((k) => JSON.stringify(k) + ': ' + JSON.stringify(files[k]).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')).join(',\n') + '\n} };\n';
}
const OUT = path.join(APP, 'qemu-program.js');
if (require.main === module) {
  const t = build(), same = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === t;
  if (process.argv.includes('--check')) { if (!same) { console.error('qemu-program.js 不是最新的：執行 node scripts/build-qemu-program.js'); process.exit(1); } console.log('qemu-program.js 是最新的'); } else { if (!same) fs.writeFileSync(OUT, t); console.log('qemu-program.js ' + (t.length / 1048576).toFixed(1) + ' MB' + (same ? '（沒有變）' : '')); }
}
module.exports = { build };
