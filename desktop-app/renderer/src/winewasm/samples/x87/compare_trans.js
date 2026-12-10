// 超越函數比對：逐行統計每個運算的「數值不同」與「只有狀態字不同」的筆數。
'use strict';
const fs = require('fs');
const path = require('path');
const { runElf } = require('../../linux_abi.js');
const exp = fs.readFileSync(path.join(__dirname, 'trans_native.out'), 'latin1').split('\n');
const emptyFs = { files: new Map(), read: () => null, write: () => {}, exists: () => false };
const r = runElf(fs.readFileSync(path.join(__dirname, 'trans_diff')), {
  args: [], argv0: 'trans_diff', fs: emptyFs, cwd: '/', env: [], maxInstructions: 1e12,
  memBytes: 256 * 1024 * 1024, stdin: new Uint8Array(0), jit: false, pageProt: true,
});
const got = Buffer.from(r.stdout).toString('latin1').split('\n');
const stat = {};
let total = 0;
for (let i = 0; i < exp.length; i++) {
  const e = exp[i], g = got[i];
  if (e.startsWith('  ') || e === '') continue;
  const op = e.split(' ')[0];
  stat[op] = stat[op] || { n: 0, valueDiff: 0, swOnlyDiff: 0, same: 0 };
  stat[op].n++; total++;
  const ev = e.split(' sw=')[0], gv = (g || '').split(' sw=')[0];
  const es = (e.match(/sw=([0-9a-f]+)/) || [])[1], gs = ((g || '').match(/sw=([0-9a-f]+)/) || [])[1];
  if (ev !== gv) stat[op].valueDiff++;
  else if (es !== gs) stat[op].swOnlyDiff++;
  else stat[op].same++;
}
console.log('error=' + r.error + ' exit=' + r.exitCode + ' lines=' + (got.length - 1) + '/' + (exp.length - 1));
for (const k of Object.keys(stat)) console.log(k.padEnd(10), JSON.stringify(stat[k]));
