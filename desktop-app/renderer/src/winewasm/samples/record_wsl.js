// 在 WSL（Ubuntu-22.04）原生執行每個案例，把 stdout 與結束碼存進 expected/。這是樣本測試的基準。
// 檔案案例（cases_fs.json）另外記錄：寫出的檔案（大小與 sha256），或「absent」（沒有建立）。
// 用法：node record_wsl.js   （需要先跑 build.sh 編出 *.elf）
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { FIXTURES } = require('./fixtures.js');

const DIR = __dirname;
const WSL_DIR = '/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/desktop-app/renderer/src/winewasm/samples';
const EXPECTED = path.join(DIR, 'expected');
const cases = JSON.parse(fs.readFileSync(path.join(DIR, 'cases.json'), 'utf8'))
  .concat(JSON.parse(fs.readFileSync(path.join(DIR, 'cases_fs.json'), 'utf8')))
  .concat(JSON.parse(fs.readFileSync(path.join(DIR, 'cases_glibc.json'), 'utf8')))
  .concat(JSON.parse(fs.readFileSync(path.join(DIR, 'cases_glibc_dyn.json'), 'utf8')));

// 把 fixtures.js 的檔案寫到 files/，WSL 原生執行才讀得到
fs.mkdirSync(path.join(DIR, 'files'), { recursive: true });
for (const [name, bytes] of Object.entries(FIXTURES)) fs.writeFileSync(path.join(DIR, 'files', name), bytes);

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

for (const c of cases) {
  const outPath = c.out ? path.join(DIR, c.out) : null;
  if (outPath) fs.rmSync(outPath, { force: true });   // 確認輸出檔是這次執行建立的
  const stdin = c.stdin || '/dev/null';
  const r = spawnSync('wsl', ['-d', 'Ubuntu-22.04', '--', 'sh', WSL_DIR + '/run_case.sh', c.prog, stdin].concat(c.args || []), { maxBuffer: 1 << 24 });
  if (r.error) throw r.error;
  const m = /EXIT=(\d+)/.exec(r.stderr.toString('latin1'));
  if (!m) throw new Error('no exit code for ' + c.name + ': ' + r.stderr.toString('latin1'));
  fs.writeFileSync(path.join(EXPECTED, c.name + '.out'), r.stdout);
  fs.writeFileSync(path.join(EXPECTED, c.name + '.code'), m[1] + '\n');
  if (outPath) {
    const desc = fs.existsSync(outPath)
      ? (() => { const b = fs.readFileSync(outPath); return b.length + ' ' + sha256(b); })()
      : 'absent';
    fs.writeFileSync(path.join(EXPECTED, c.name + '.file'), desc + '\n');
    console.log(c.name, 'exit', m[1], 'bytes', r.stdout.length, 'file', desc.split(' ')[0]);
  } else {
    console.log(c.name, 'exit', m[1], 'bytes', r.stdout.length);
  }
}
