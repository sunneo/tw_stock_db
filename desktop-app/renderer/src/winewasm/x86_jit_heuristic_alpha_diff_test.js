// heuristic alpha50 雙表相加+飽和差分：直譯 vs JIT heuristic。
// A: lodsw; mov ax,[TA+eax*2]; mov [ebp-12],eax; mov ax,[edi]; mov ax,[TB+eax*2]; add eax,[ebp-12]; clamp; stosw; loop
// B: mov ax,[edi]; mov ax,[TB+eax*2]; add eax,ebx; clamp; stosw; loop
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x80000;
let seed = 20261230;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const clamp = [0xa9,0x20,0,0,0,0x74,3,0x83,0xc8,0x1f,0xa9,0,4,0,0,0x74,5,0x0d,0xe0,3,0,0,0xa9,0,0x80,0,0,0x74,10,0x25,0xff,0x7f,0,0,0x0d,0,0x7c,0,0];
const VARIANTS = {
  A: [0x66,0xad, 0x66,0x8b,0x04,0x43, 0x89,0x45,0xf4, 0x66,0x8b,0x07, 0x66,0x8b,0x04,0x42, 0x03,0x45,0xf4, ...clamp, 0x66,0xab, 0xe2,0xc2, 0xc3],
  B: [0x66,0x8b,0x07, 0x66,0x8b,0x04,0x42, 0x03,0xc3, ...clamp, 0x66,0xab, 0xe2,0xcc, 0xc3],
};
function runOne(mode, bytes, c) {
  const jit = mode !== 'interp';
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  if (mode === 'heur') cpu.jitEnable = 'heuristic';
  const u8 = new Uint8Array(cpu.buf);
  u8.set(bytes, PROG); u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = c.eax || 0; cpu.S[1] = c.cnt; cpu.S[2] = c.tb; cpu.S[3] = c.taOrAdd; cpu.S[4] = ESP0; cpu.S[5] = c.ebp;
  cpu.S[6] = c.src; cpu.S[7] = c.dst;
  cpu.S[8] = 1; cpu.S[9] = 0; cpu.S[10] = 1; cpu.S[11] = 0; cpu.S[17] = c.df || 0; cpu.S[18] = 0;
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
  for (const i of [0,1,2,3,4,5,6,7,8,9,10,11,17,18]) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + (a.S[i] >>> 0).toString(16) + ' vs ' + (b.S[i] >>> 0).toString(16));
  for (let i = 0; i < DLEN; i++) if (a.mem[i] !== b.mem[i]) { bad.push('mem@' + i.toString(16)); break; }
  if (bad.length) { fails++; console.log('FAIL', name, JSON.stringify({cnt:c.cnt,src:c.src,dst:c.dst,eax:c.eax,df:c.df}), bad.join('; ')); }
}
function mkData(saturate) {
  const d = new Uint8Array(DLEN);
  for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0;
  // 表值為預先減半的 5-5-5（<=0x7bde 量級）：真實 alpha 表形狀，sum 不溢出 16 位
  for (let i = 0x10000; i < 0x50000; i += 2) { d[i] &= 0xde; d[i + 1] &= 0x7b; }
  if (saturate) { // 表值推高，逼飽和路徑（and/or）與 test 路徑都走到
    for (let i = 0x10000; i < 0x50000; i += 2) { d[i] = 0xde; d[i + 1] = 0x70 | ((rnd() * 12) | 0); }
  }
  return d;
}
const SRC = DATA, TA = DATA + 0x10000, TB = DATA + 0x30000, DST = DATA + 0x60000, EBP = DATA + 0x5f000;
for (const name of Object.keys(VARIANTS)) {
  const base = name === 'A' ? { taOrAdd: TA, ebp: EBP } : { taOrAdd: 0x3def, ebp: EBP };
  for (const cnt of [1, 2, 15, 16, 17, 100, 1000, 8192]) {
    check(name, { ...base, data: mkData(cnt % 2 === 0), cnt, src: SRC, tb: TB, dst: DST });
  }
  check(name, { ...base, data: mkData(true), cnt: 500, src: SRC + 1, tb: TB, dst: DST + 1 });       // 未對齊
  check(name, { ...base, data: mkData(false), cnt: 100, src: SRC, tb: TB, dst: SRC + 2 });          // dst 重疊 src：guard 擋
  check(name, { ...base, data: mkData(false), cnt: 100, src: SRC, tb: TB, dst: TB + 4 });           // dst 重疊表
  check(name, { ...base, data: mkData(false), cnt: 16, src: SRC, tb: TB, dst: DST, eax: 0x00001234 }); // EAX 初值非零
  check(name, { ...base, data: mkData(false), cnt: 8, src: SRC + 0x8000, tb: TB, dst: DST + 0x8000, df: 1 }); // DF=1
}
console.log('heuristic alpha50 diff:', cases, 'cases,', fails, 'fails, bulkHits', bulkHits);
assert.strictEqual(fails, 0);
assert.ok(bulkHits > 10, 'bulk path must actually hit');
console.log('heuristic alpha50 diff ok');
