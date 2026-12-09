// 在 WSL（Ubuntu-22.04）原生執行每個案例，把 stdout 與結束碼存進 expected/。這是樣本測試的基準。
// 用法：node record_wsl.js   （需要先跑 build.sh 編出 *.elf）
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const WSL_DIR = '/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/desktop-app/renderer/src/winewasm/samples';
const cases = JSON.parse(fs.readFileSync(path.join(DIR, 'cases.json'), 'utf8'));

for (const c of cases) {
  const stdin = c.stdin || '/dev/null';
  const r = spawnSync('wsl', ['-d', 'Ubuntu-22.04', '--', 'sh', WSL_DIR + '/run_case.sh', c.prog, stdin].concat(c.args || []), { maxBuffer: 1 << 24 });
  if (r.error) throw r.error;
  const m = /EXIT=(\d+)/.exec(r.stderr.toString('latin1'));
  if (!m) throw new Error('no exit code for ' + c.name + ': ' + r.stderr.toString('latin1'));
  fs.writeFileSync(path.join(DIR, 'expected', c.name + '.out'), r.stdout);
  fs.writeFileSync(path.join(DIR, 'expected', c.name + '.code'), m[1] + '\n');
  console.log(c.name, 'exit', m[1], 'bytes', r.stdout.length);
}
