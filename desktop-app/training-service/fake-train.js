'use strict';
// 測試用假訓練腳本：行為由「資料路徑的檔名」決定（mode-<名稱>），輸出完全可控，不啟動真訓練。
// 用法：node fake-train.js <資料路徑>
const fs = require('fs');
const path = require('path');

const dataArg = process.argv[2] || '';
const mode = (path.basename(dataArg).match(/^mode-(.+)$/) || [])[1] || 'ok';
const out = 1; // stdout 已導向檔案

function w(s) { fs.writeSync(out, s); }
function ev(o) { w(JSON.stringify(o) + '\n'); }

switch (mode) {
  case 'ok':
    ev({ event: 'resume', step: 0 });
    for (let s = 1; s <= 5; s++) ev({ event: 'step', step: s, loss: 1 / s });
    ev({ event: 'eval', evalName: '整句', score: 0.5, passed: false });
    ev({ event: 'done' });
    process.exit(0);
    break;
  case 'crash':
    ev({ event: 'step', step: 1, loss: 0.9 });
    ev({ event: 'step', step: 2, loss: 0.8 });
    process.exit(3);
    break;
  case 'hang':
    ev({ event: 'step', step: 1, loss: 0.9 });
    setInterval(() => {}, 1000);
    break;
  case 'garbage': {
    // 100 MB 垃圾：有換行、沒換行的長行都有
    const chunk = Buffer.alloc(1024 * 1024, 'g');
    chunk[1000] = 10; // 換行
    for (let i = 0; i < 100; i++) fs.writeSync(out, chunk);
    fs.writeSync(out, '\n');
    process.exit(0);
    break;
  }
  case 'flood': {
    // 50000 筆合法 step 事件（測事件數上限）
    let buf = '';
    for (let s = 1; s <= 50000; s++) {
      buf += JSON.stringify({ event: 'step', step: s, loss: 0.5 }) + '\n';
      if (buf.length > 60000) { fs.writeSync(out, buf); buf = ''; }
    }
    fs.writeSync(out, buf);
    process.exit(0);
    break;
  }
  case 'longline':
    fs.writeSync(out, 'x'.repeat(200 * 1024) + '\n');
    ev({ event: 'step', step: 1, loss: 0.3 });
    process.exit(0);
    break;
  case 'secret':
    ev({ event: 'error', message: 'token=abc123secret sk-AAAAAAAAAAAAAAAA C:\\Users\\alice\\x mail a.b@example.com ' + 'y'.repeat(5000) });
    process.exit(1);
    break;
  default:
    process.exit(9);
}
