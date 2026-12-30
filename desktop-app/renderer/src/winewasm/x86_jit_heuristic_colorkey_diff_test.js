// heuristic colorkey skip 差分：直譯 vs JIT heuristic。
// lodsw; cmp ax,K; je skip; mov [edi],ax; skip: add edi,2; loop
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x40000;
let seed = 20261230;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const VARIANTS = {
  k0: [0x66,0xad, 0x66,0x3d,0x00,0x00, 0x74,0x03, 0x66,0x89,0x07, 0x83,0xc7,0x02, 0xe2,0xf0, 0xc3],
  kF81F: [0x66,0xad, 0x66,0x3d,0x1f,0xf8, 0x74,0x03, 0x66,0x89,0x07, 0x83,0xc7,0x02, 0xe2,0xf0, 0xc3],
};
function runOne(mode, bytes, c) {
  const jit = mode !== 'interp';
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  if (mode === 'heur') cpu.jitEnable = 'heuristic';
  const u8 = new Uint8Array(cpu.buf);
  u8.set(bytes, PROG); u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = c.eax || 0; cpu.S[1] = c.cnt; cpu.S[4] = ESP0; cpu.S[6] = c.src; cpu.S[7] = c.dst;
  cpu.S[8] = 1; cpu.S[9] = 0; cpu.S[10] = 1; cpu.S[11] = 0; cpu.S[17] = c.df || 0; cpu.S[18] = 0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, S: Array.from(cpu.S.slice(0, 19)), mem: u8.slice(DATA, DATA + DLEN), hits: cpu.S[27] };
}
let cases = 0, fails = 0, bulkHits = 0;
function check(name, c) {
  cases++;
  const a = runOne('interp', VARIANTS[name], c), b = runOne('heur', VARIANTS[name], c);
  if (b.hits) bulkHits++;
  const bad = [];
  if (a.err !== b.err) bad.push('err ' + a.err + ' vs ' + b.err);
  for (const i of [0,1,4,6,7,8,9,10,11,17,18]) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + (a.S[i] >>> 0).toString(16) + ' vs ' + (b.S[i] >>> 0).toString(16));
  for (let i = 0; i < DLEN; i++) if (a.mem[i] !== b.mem[i]) { bad.push('mem@' + i.toString(16)); break; }
  if (bad.length) { fails++; console.log('FAIL', name, JSON.stringify({cnt:c.cnt}), bad.join('; ')); }
}
function mkData(key) {
  const d = new Uint8Array(DLEN);
  for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0;
  for (let i = 0; i < 0x10000; i += 2) if (rnd() < 0.4) { d[i] = key & 255; d[i + 1] = key >> 8; }
  return d;
}
const SRC = DATA, DST = DATA + 0x20000;
for (const [name, key] of [['k0', 0], ['kF81F', 0xf81f]]) {
  for (const cnt of [1, 15, 16, 17, 100, 1000, 8192]) check(name, { data: mkData(key), cnt, src: SRC, dst: DST });
  check(name, { data: mkData(key), cnt: 100, src: SRC + 1, dst: DST + 1 });
  check(name, { data: mkData(key), cnt: 100, src: SRC, dst: SRC + 2 });   // 重疊 guard 擋
  check(name, { data: mkData(key), cnt: 8, src: SRC + 0x8000, dst: DST + 0x8000, df: 1 });
}
console.log('heuristic colorkey diff:', cases, 'cases,', fails, 'fails, bulkHits', bulkHits);
assert.strictEqual(fails, 0);
assert.ok(bulkHits > 8, 'bulk path must actually hit');
console.log('heuristic colorkey diff ok');
