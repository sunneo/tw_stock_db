// §2.271 byte-xor80 idiom 差分測試：直譯原迴圈 vs JIT word recompile。
// 形狀（WinQuake 0x4105b6）：mov al,[ecx+esi]; inc ecx; sub al,0x80; cmp ebp,ecx;
//   mov [ecx+ebx+0x13],al; jg head; ret
// 比對 eax..edi、ZF/SF/CF/OF、PF（slot 18）與資料區。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x20000;
let seed = 20261220;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const LOOP = [0x8a, 0x04, 0x31, 0x41, 0x2c, 0x80, 0x3b, 0xe9, 0x88, 0x44, 0x19, 0x13, 0x7f, 0xf2, 0xc3];
function runOne(jit, c) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  const u8 = new Uint8Array(cpu.buf);
  u8.set(LOOP, PROG);
  u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = 0x12345678; cpu.S[1] = c.idx; cpu.S[2] = 0x0badf00d; cpu.S[3] = c.dstBase;
  cpu.S[4] = ESP0; cpu.S[5] = c.lim; cpu.S[6] = c.srcBase; cpu.S[7] = 0x0defaced;
  cpu.S[8] = 0; cpu.S[9] = 1; cpu.S[10] = 1; cpu.S[11] = 1; cpu.S[18] = 0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, S: Array.from(cpu.S.slice(0, 12)), pf: cpu.S[18], mem: u8.slice(DATA, DATA + DLEN), hits: cpu.S[27], bytes: cpu.S[28] };
}
let cases = 0, fails = 0, bulkHits = 0;
function check(c, label) {
  cases++;
  const a = runOne(false, c), b = runOne(true, c);
  if (b.hits) bulkHits++;
  const bad = [];
  if (a.err !== b.err) bad.push('err ' + a.err + ' vs ' + b.err);
  for (let i = 0; i < 12; i++) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + a.S[i] + ' vs ' + b.S[i]);
  if (a.pf !== b.pf) bad.push('PF ' + a.pf + ' vs ' + b.pf);
  for (let i = 0; i < DLEN; i++) if (a.mem[i] !== b.mem[i]) { bad.push('mem@' + i.toString(16) + ' ' + a.mem[i] + ' vs ' + b.mem[i]); break; }
  if (bad.length) { fails++; console.log('FAIL', label, bad.join('; ')); }
}
function mkData() { const d = new Uint8Array(DLEN); for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0; return d; }
// src = srcBase+idx, dst = dstBase+idx+0x14；idx=0 起，lim=n
for (const n of [1, 2, 15, 16, 17, 31, 32, 63, 64, 255, 1000, 8192, 65536]) {
  for (const dist of [-8192, -100, -17, -16, -4, -1, 0, 1, 2, 3, 5, 16, 17, 100, 4096, 8192]) {
    const src = DATA + 0x8000, dst = src + dist;
    check({ data: mkData(), idx: 0, lim: n, srcBase: src, dstBase: dst - 0x14 }, 'n=' + n + ' dist=' + dist);
  }
}
// idx 非 0、lim<idx（只跑一圈）、未對齊/跨頁
for (const [idx, lim, srcOff, dstOff] of [[100, 5000, 0x8001, 0x10003], [5000, 100, 0x8000, 0x10000], [0, 5000, 0x8fff, 0x12ffc], [-100, 5000, 0x8100, 0x10100], [7, 7, 0x8000, 0x10000]]) {
  check({ data: mkData(), idx, lim, srcBase: DATA + srcOff - idx, dstBase: DATA + dstOff - idx - 0x14 }, 'idx=' + idx + ' lim=' + lim);
}
console.log('xor idiom diff:', cases, 'cases,', fails, 'fails, bulkHits', bulkHits);
assert.strictEqual(fails, 0);
assert.ok(bulkHits > 50, 'bulk path must actually hit');
console.log('xor idiom diff ok');
