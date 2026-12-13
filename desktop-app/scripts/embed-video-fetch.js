// 把通用影片下載核心（renderer/src/media/video_fetch_core.js）嵌進 renderer/src/floating-assistant.js 的 VFETCH 標記之間。
// 只改這一段，可以單獨執行、重複執行結果相同（做法同 embed-notify.js）。
// 用法：node scripts/embed-video-fetch.js [輸入檔] [輸出檔]（預設就地改 renderer/src/floating-assistant.js）
// 改了 video_fetch_core.js 之後要重跑這支，再跑 build-assistant.js 重新產生 renderer/floating-assistant.js。
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'renderer/src/floating-assistant.js');
const outFile = process.argv[3] ? path.resolve(process.argv[3]) : file;
const core = fs.readFileSync(path.join(root, 'renderer/src/media/video_fetch_core.js'), 'utf8').replace(/\r\n/g, '\n');
let src = fs.readFileSync(file, 'utf8');
const BEGIN = '/* VFETCH-BEGIN */', END = '/* VFETCH-END */';
const a = src.indexOf(BEGIN), b = src.indexOf(END);
if (a < 0 || b < 0 || b < a) { throw new Error('找不到 VFETCH 標記（請先在 floating-assistant.js 加上 VFETCH-BEGIN／VFETCH-END）'); }
const block = BEGIN + '\n' +
  '// 通用影片下載（設計：desktop-app/docs/REPORT.video-fetch.md；來源在 renderer/src/media/video_fetch_core.js，由 scripts/embed-video-fetch.js 嵌入，改來源後重跑）\n' +
  'const FaVideoFetch = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaVideoFetch;\n})();\n' +
  END;
src = src.slice(0, a) + block + src.slice(b + END.length);
fs.writeFileSync(outFile, src);
console.log('已更新 通用影片下載（core ' + core.length + ' 字元）');
