// 把通知中心（renderer/src/notify/：notify_core.js、notify_ui.js、notify_demo.js、notify_host.js）嵌進 renderer/src/floating-assistant.js 的 NOTIFY 標記之間。
// 只改這一段，所以可以單獨執行、重複執行結果相同（做法同 embed-news-digest.js，不用字串常數，原樣嵌入）。
// 用法：node scripts/embed-notify.js [輸入檔] [輸出檔]（預設就地改 renderer/src/floating-assistant.js）
// 改了 notify_*.js 之後一定要重跑這支，再跑 build-assistant.js 重新產生 renderer/floating-assistant.js（見 DESIGN-liveupdate.md）。
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'renderer/src/floating-assistant.js');
const outFile = process.argv[3] ? path.resolve(process.argv[3]) : file;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
let src = fs.readFileSync(file, 'utf8');
const BEGIN = '/* NOTIFY-BEGIN */', END = '/* NOTIFY-END */';
const a = src.indexOf(BEGIN), b = src.indexOf(END);
if (a < 0 || b < 0 || b < a) { throw new Error('找不到 NOTIFY 標記（請先在 floating-assistant.js 加上 NOTIFY-BEGIN／NOTIFY-END）'); }
const dir = 'renderer/src/notify/';
const core = read(dir + 'notify_core.js');
const ui = read(dir + 'notify_ui.js');
const demo = read(dir + 'notify_demo.js');
const batch = read(dir + 'notify_batch.js');
const host = read(dir + 'notify_host.js');
const wrap = (name, code) => 'const ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + code + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n';
const block = BEGIN + '\n' +
  '// 通知中心（設計：desktop-app/docs/REPORT.notify-center.md；來源在 renderer/src/notify/，由 scripts/embed-notify.js 嵌入，改來源後重跑）\n' +
  wrap('FaNotifyCore', core) +
  wrap('FaNotifyUi', ui) +
  wrap('FaNotifyDemo', demo) +
  wrap('FaNotifyBatch', batch) +
  host + '\n' + END;
src = src.slice(0, a) + block + src.slice(b + END.length);
fs.writeFileSync(outFile, src);
console.log('已更新 通知中心（core ' + core.length + ' + ui ' + ui.length + ' + demo ' + demo.length + ' + batch ' + batch.length + ' + host ' + host.length + ' 字元）');
