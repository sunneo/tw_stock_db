// heuristic palette16 查表差分：直譯 vs JIT heuristic。
// 形狀：lodsw; mov ax,[BASE+eax*2]; stosw; loop head（generic，不認遊戲）
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x40000;
let seed = 20261230;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const VARIANTS = {
  baseEbx: [0x66,0xad, 0x66,0x8b,0x04,0x43, 0x66,0xab, 0xe2,0xf6, 0xc3],
  baseEdx: [0x66,0xad, 0x66,0x8b,0x04,0x42, 0x66,0xab, 0xe2,0xf6, 0xc3],
  declineScale1: [0x66,0xad, 0x66,0x8b,0x04,0x03, 0x66,0xab, 0xe2,0xf6, 0xc3],
};
function runOne(mode, bytes, c) {
  const jit = mode !== 'interp';
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  if (mode === 'heur') cpu.jitEnable = 'heuristic';
  const u8 = new Uint8Array(cpu.buf);
  u8.set(bytes, PROG); u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = c.eax || 0; cpu.S[1] = c.cnt; cpu.S[2] = c.table; cpu.S[3] = c.table;
  cpu.S[4] = ESP0; cpu.S[6] = c.src; cpu.S[7] = c.dst;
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
  if (bad.length) { fails++; console.log('FAIL', name, JSON.stringify(c), bad.join('; ')); }
}
function mkData() { const d = new Uint8Array(DLEN); for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0; return d; }
const SRC = DATA, TABLE = DATA + 0x10000, DST = DATA + 0x30000;
for (const name of Object.keys(VARIANTS)) {
  for (const cnt of [1, 2, 15, 16, 17, 100, 1000, 8192]) {
    check(name, { data: mkData(), cnt, src: SRC, table: TABLE, dst: DST });
  }
  check(name, { data: mkData(), cnt: 100, src: SRC + 1, table: TABLE, dst: DST + 1 });       // 未對齊
  check(name, { data: mkData(), cnt: 100, src: SRC, table: TABLE, dst: SRC + 2 });          // dst 重疊 src：guard 擋、落回原迴圈
  check(name, { data: mkData(), cnt: 100, src: SRC, table: TABLE, dst: TABLE + 4 });        // dst 重疊 table
  check(name, { data: mkData(), cnt: 16, src: SRC, table: TABLE, dst: DST, eax: 0x00010000 }); // EAX 高位非零：guard 擋
  check(name, { data: mkData(), cnt: 8, src: SRC + 0x8000, table: TABLE, dst: DST + 0x8000, df: 1 }); // DF=1 向後
}
console.log('heuristic palette16 diff:', cases, 'cases,', fails, 'fails, bulkHits', bulkHits);
assert.strictEqual(fails, 0);
assert.ok(bulkHits > 10, 'bulk path must actually hit');
console.log('heuristic palette16 diff ok');
