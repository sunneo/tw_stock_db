// x87 差異測試的執行器：把 x87_diff（WSL 原生編出的 i386 靜態 ELF）放進我們的 runElf 執行（直譯與 JIT），
// 輸出必須與 x87_native.out（WSL 原生）逐行相同。不一致時列出前幾行差異。
// 用法：node x87_run.js [--modes interp,jit] [--elf x87_diff]
'use strict';
const fs = require('fs');
const path = require('path');
const { runElf } = require('../../linux_abi.js');

const DIR = __dirname;
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : d);
const MODES = opt('--modes', 'interp,jit').split(',');
const ELF = path.join(DIR, opt('--elf', 'x87_diff'));
const expected = fs.readFileSync(path.join(DIR, opt('--expected', 'x87_native.out')), 'latin1').split('\n');
const MODE_OPTS = {
  interp: { jit: false, pageProt: true },
  jit: { jit: true, pageProt: true, threshold: 2 },
  'jit-nopp': { jit: true, pageProt: false, threshold: 2 },
};
const emptyFs = { files: new Map(), read: () => null, write: () => {}, exists: () => false };

let allOk = true;
for (const m of MODES) {
  const t0 = Date.now();
  const r = runElf(fs.readFileSync(ELF), Object.assign({
    args: [], argv0: 'x87_diff', fs: emptyFs, cwd: '/', env: [], maxInstructions: Number(process.env.MAXI || 1e12),
    memBytes: 256 * 1024 * 1024, stdin: new Uint8Array(0),
  }, MODE_OPTS[m]));
  const got = Buffer.from(r.stdout).toString('latin1').split('\n');
  const ms = Date.now() - t0;
  let bad = -1;
  if (r.error !== null || r.exitCode !== 0) allOk = false;
  for (let i = 0; i < Math.max(got.length, expected.length); i++) {
    if (got[i] !== expected[i]) { bad = i; break; }
  }
  const same = bad < 0;
  if (!same) allOk = false;
  console.log(`${m}: lines=${got.length - 1}/${expected.length - 1} error=${r.error} exit=${r.exitCode} ${same ? 'IDENTICAL' : 'DIFF at line ' + (bad + 1)} (${ms} ms)`);
  if (!same) {
    for (let k = Math.max(0, bad - 2); k < bad + 4; k++) {
      console.log('  exp: ' + (expected[k] ?? '<end>'));
      console.log('  got: ' + (got[k] ?? '<end>'));
    }
  }
}
process.exitCode = allOk ? 0 : 1;
