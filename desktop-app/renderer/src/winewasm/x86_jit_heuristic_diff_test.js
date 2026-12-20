// §2.290 heuristic 形狀評分 fill 差分：直譯 vs JIT 關 vs JIT heuristic。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x40000;
let seed = 20261220;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const mk = (body) => [...body, 0x75, (-(body.length + 2)) & 0xff, 0xc3];
const VARIANTS = {
  byteAl: mk([0x88,0x07,0x47,0x49]),
  byteAh: mk([0x88,0x27,0x47,0x49]),
  byteImm: mk([0xc6,0x07,0x5a,0x47,0x49]),
  byteAdvFirst: mk([0x47,0x88,0x47,0xff,0x49]),
  dwordEax: mk([0x89,0x07,0x83,0xc7,0x04,0x49]),
  dwordAdvFirst: mk([0x83,0xc7,0x04,0x89,0x47,0xfc,0x49]),
  wordAx: mk([0x66,0x89,0x07,0x83,0xc7,0x02,0x49]),
  declineStride: mk([0x89,0x07,0x83,0xc7,0x08,0x49]),
  declineSrcPtr: mk([0x89,0x3f,0x83,0xc7,0x04,0x49]),
};
function runOne(mode, bytes, c) {
  const jit = mode !== 'interp';
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  if (mode === 'heur') cpu.jitEnable = 'heuristic';
  const u8 = new Uint8Array(cpu.buf);
  u8.set(bytes, PROG); u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = c.val; cpu.S[1] = c.cnt; cpu.S[4] = ESP0; cpu.S[7] = c.dst;
  cpu.S[8] = 0; cpu.S[9] = 1; cpu.S[10] = 1; cpu.S[11] = 1; cpu.S[18] = 0;   // CF=1 入口
  cpu.dv.setUint32(ESP0, X.HALT, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, S: Array.from(cpu.S.slice(0, 19)), mem: u8.slice(DATA, DATA + DLEN), hits: cpu.S[27], bfs: cpu.stats.jitBfs };
}
let cases = 0, fails = 0, bulkHits = 0;
function check(name, c) {
  cases++;
  const a = runOne('interp', VARIANTS[name], c), b = runOne('heur', VARIANTS[name], c);
  if (b.hits) bulkHits++;
  const bad = [];
  if (a.err !== b.err) bad.push('err ' + a.err + ' vs ' + b.err);
  for (const i of [0,1,2,3,4,5,6,7,8,9,10,11,18]) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + (a.S[i] >>> 0).toString(16) + ' vs ' + (b.S[i] >>> 0).toString(16));
  for (let i = 0; i < DLEN; i++) if (a.mem[i] !== b.mem[i]) { bad.push('mem@' + i.toString(16)); break; }
  if (bad.length) { fails++; console.log('FAIL', name, JSON.stringify({cnt:c.cnt,val:c.val,dst:c.dst}), bad.join('; ')); }
}
function mkData() { const d = new Uint8Array(DLEN); for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0; return d; }
for (const name of Object.keys(VARIANTS)) {
  for (const cnt of [1, 2, 7, 8, 9, 16, 100, 1000, 8192]) {
    for (const val of [0, 0x5a5a5a5a, 0x12345678, 0xabababab, 0xffff0000]) {
      check(name, { data: mkData(), cnt, val, dst: DATA + 0x8000 });
    }
  }
  check(name, { data: mkData(), cnt: 100, val: 0x5a5a5a5a, dst: DATA + 0x8001 });
  check(name, { data: mkData(), cnt: 100000, val: 0x5a5a5a5a, dst: DATA + 0x8000 });
}
console.log('heuristic fill diff:', cases, 'cases,', fails, 'fails, bulkHits', bulkHits);
assert.strictEqual(fails, 0);
assert.ok(bulkHits > 100, 'bulk path must actually hit');
console.log('heuristic fill diff ok');
