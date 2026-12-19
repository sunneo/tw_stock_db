// §2.240 byte-copy idiom 差分測試：直譯原迴圈 vs JIT bulk recompile。
// 形狀：mov r8,[SRC]; inc SRC; mov [DST],r8; inc DST; dec dword [CB+disp]; jne head; ret
// 比對 eax..edi、ZF/SF/CF/OF、PF（slot 18）、資料區與 count cell。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x20000;
let seed = 20261219;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };

const LOOPS = {
  storm: [0x8a, 0x01, 0x41, 0x88, 0x02, 0x42, 0xff, 0x4c, 0x24, 0x10, 0x75, 0xf4, 0xc3], // al,[ecx]/[edx],al/dec [esp+0x10]
  ah: [0x8a, 0x21, 0x41, 0x88, 0x22, 0x42, 0xff, 0x4c, 0x24, 0x10, 0x75, 0xf4, 0xc3],    // ah 變體
  esiEdi: [0x8a, 0x06, 0x46, 0x88, 0x07, 0x47, 0xff, 0x4d, 0xfc, 0x75, 0xf5, 0xc3],       // al,[esi]/[edi],al/dec [ebp-4]
};
function runOne(jit, loopName, c) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  const u8 = new Uint8Array(cpu.buf);
  u8.set(LOOPS[loopName], PROG);
  u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0] = 0x12345678; cpu.S[3] = 0x0badf00d; cpu.S[4] = ESP0; cpu.S[5] = ESP0 + 0x100;
  if (loopName === 'esiEdi') { cpu.S[6] = c.src; cpu.S[7] = c.dst; } else { cpu.S[1] = c.src; cpu.S[2] = c.dst; }
  cpu.S[8] = 0; cpu.S[9] = 1; cpu.S[10] = 1; cpu.S[11] = 1; cpu.S[18] = 0;   // ZF SF CF OF PF 預置（CF 應保留）
  cpu.dv.setUint32(ESP0, X.HALT, true);
  const countAddr = loopName === 'esiEdi' ? ESP0 + 0x100 - 4 : ESP0 + 0x10;
  cpu.dv.setUint32(c.countAt || countAddr, c.n >>> 0, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, S: Array.from(cpu.S.slice(0, 12)), pf: cpu.S[18], mem: u8.slice(DATA, DATA + DLEN), count: cpu.dv.getUint32(c.countAt || countAddr, true) };
}
let cases = 0, fails = 0;
function check(loopName, c, label) {
  cases++;
  const a = runOne(false, loopName, c), b = runOne(true, loopName, c);
  const bad = [];
  if (a.err !== b.err) bad.push('err ' + a.err + ' vs ' + b.err);
  for (let i = 0; i < 12; i++) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + a.S[i] + ' vs ' + b.S[i]);
  if (a.pf !== b.pf) bad.push('PF ' + a.pf + ' vs ' + b.pf);
  if (a.count !== b.count) bad.push('count ' + a.count + ' vs ' + b.count);
  for (let i = 0; i < DLEN; i++) if (a.mem[i] !== b.mem[i]) { bad.push('mem@' + i.toString(16) + ' ' + a.mem[i] + ' vs ' + b.mem[i]); break; }
  if (bad.length) { fails++; console.log('FAIL', loopName, label, bad.join('; ')); }
}
function mkData() { const d = new Uint8Array(DLEN); for (let i = 0; i < DLEN; i++) d[i] = (rnd() * 256) | 0; return d; }
for (const loopName of Object.keys(LOOPS)) {
  for (const n of [1, 2, 15, 16, 17, 63, 64, 255, 1000, 8192]) {
    for (const dist of [1, 2, 3, 5, 7, 16, 17, 100, 4096]) {
      const src = DATA + 0x8000, dst = src + dist;
      check(loopName, { data: mkData(), src, dst, n }, 'n=' + n + ' dist=' + dist);
    }
    // dst < src（前向重疊）與不重疊
    check(loopName, { data: mkData(), src: DATA + 0x8000, dst: DATA + 0x8000 - 13, n }, 'n=' + n + ' dst<src');
    check(loopName, { data: mkData(), src: DATA + 0x4000, dst: DATA + 0x10000, n }, 'n=' + n + ' disjoint');
    check(loopName, { data: mkData(), src: DATA + 0x8000, dst: DATA + 0x8000, n }, 'n=' + n + ' same');
  }
}
// count cell 落在 dst 區間：bulk 應拒絕、走原迴圈（countAt 只對 storm 形狀的 esp+0x10 有意義，改用 dst 覆蓋 esp+0x10 不便；
// 這裡驗證 src/dst 跨頁與未對齊）
for (const [src, dst, n] of [[DATA + 0xfff, DATA + 0x2ffc, 5000], [DATA + 1, DATA + 3, 4097], [DATA + 0x8001, DATA + 0x8002, 3333]]) {
  check('storm', { data: mkData(), src, dst, n }, 'unaligned/crosspage src=' + src.toString(16));
}
console.log('copy idiom diff:', cases, 'cases,', fails, 'fails');
assert.strictEqual(fails, 0);
console.log('copy idiom diff ok');
