// node renderer/src/winewasm/safety_test.js
// 安全測試（父行程）：每個案例在子行程裡跑，逾時（卡死）就算失敗，並回報原因。
// 案例內容見 safety_child.js：無限迴圈、無限遞迴、跳到自己、互跳、無效指令、越界跳躍、
// 外部停止（Worker 寫入共享旗標）、快取清空、翻譯次數上限、超大區塊。
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');

const CHILD = path.join(__dirname, 'safety_child.js');
const TIMEOUT_MS = 20000;
const CASES = [
  'loop-self', 'cond-self', 'mutual-jump', 'infinite-recursion',
  'bad-instr-in-middle', 'bad-instr-at-entry', 'wild-jump',
  'stop-from-worker', 'cache-flush', 'bounded-retranslation', 'huge-block',
];

let ok = 0;
const failures = [];
for (const name of CASES) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CHILD, name], { encoding: 'utf8', timeout: TIMEOUT_MS });
  const dt = Date.now() - t0;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    failures.push(name + '：超過 ' + TIMEOUT_MS + ' ms 仍未停下（卡死）');
    console.log('FAIL ' + name + '（逾時，' + dt + ' ms）');
  } else if (r.status !== 0) {
    const why = (r.stderr || '').trim().split('\n').slice(-1)[0] || ('exit ' + r.status + ' signal ' + r.signal);
    failures.push(name + '：' + why);
    console.log('FAIL ' + name + '：' + why);
  } else {
    ok++;
    console.log((r.stdout || '').trim() + '  [' + dt + ' ms]');
  }
}

if (failures.length) {
  console.error('safety: ' + failures.length + ' failed');
  process.exit(1);
}
console.log('safety: ' + ok + ' cases passed (each must stop within ' + TIMEOUT_MS + ' ms)');
