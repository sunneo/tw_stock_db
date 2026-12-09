// 8 位元移位／旋轉的窮舉差分測試：shl／shr／sar／rol／ror 各種計數 0..31（立即數與 CL 兩種形式）、
// 暫存器（AL、BH）與記憶體（[EBX]）目的地、邊界值，直譯器與 wasm 翻譯的結束狀態必須完全相同。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, SCRATCH = 0x2000, SCRATCH_LEN = 0x20;
// /reg 欄：rol=0 ror=1 shl=4 shr=5 sar=7
const OPS = [[0, 'rol'], [1, 'ror'], [4, 'shl'], [5, 'shr'], [7, 'sar']];
const EDGE = [0x00, 0x01, 0x02, 0x7f, 0x80, 0x81, 0xfe, 0xff, 0x55, 0xaa, 0x0f, 0xf0, 0x3c, 0xc3];

function mkCpu(jit) {
  const opts = { memBytes: 1 << 20, jit, threshold: 1, chain: jit };
  if (jit) opts.jitFactory = J.makeFactory();
  return new X.X86Cpu(opts);
}
function runOnce(cpu, code, init) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear();
  const bytes = code.concat([0xc3]);
  new Uint8Array(cpu.buf, PROG, bytes.length).set(bytes);
  cpu.S.fill(0);
  for (let i = 0; i < 8; i++) cpu.S[i] = init.regs[i];
  for (let i = 0; i < 4; i++) cpu.S[8 + i] = init.flags[i];
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e); }
  return { err, regs: Array.from(cpu.S.slice(0, 8)), flags: Array.from(cpu.S.slice(8, 12)),
    mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)) };
}

const cpuI = mkCpu(false), cpuJ = mkCpu(true);
let n = 0;
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
for (const [reg, name] of OPS) {
  for (const form of ['imm', 'cl', 'mem']) {
    for (let count = 0; count < 32; count++) {
      for (const byteVal of EDGE) {
        const flags = [rnd() < 0.5 ? 1 : 0, rnd() < 0.5 ? 1 : 0, rnd() < 0.5 ? 1 : 0, rnd() < 0.5 ? 1 : 0];
        const regsBase = [0x11223344, 0x55667788, 0x99aabbcc, SCRATCH, 0, 0, 0x01020304, 0x05060708].map((v) => v | 0);
        // 目的地：form=mem 用 [EBX]（mod=00 rm=011），否則用 AL 或 BH（reg 欄 r=0 或 7）
        const r8 = form === 'mem' ? null : (count & 1 ? 0 : 7);
        const modrm = form === 'mem' ? (reg << 3) | 3 : 0xc0 | (reg << 3) | r8;
        const code = form === 'cl' ? [0xd2, modrm] : [0xc0, modrm, count];
        const init = { regs: regsBase.slice(), flags, mem: Array.from({ length: SCRATCH_LEN }, () => 0) };
        init.regs[0] = (init.regs[0] & ~0xff) | byteVal;
        init.regs[7] = (init.regs[7] & ~0xff00) | (byteVal << 8);
        init.mem[0] = byteVal;
        if (form === 'cl') { init.regs[1] = (init.regs[1] & ~0xff) | count; }
        // 立即數形式：c0 的計數在 code 中（最後一位元組）；cl 形式：計數在 CL
        const failedBefore = cpuJ.stats.failed.length;
        const ri = runOnce(cpuI, code, init), rj = runOnce(cpuJ, code, init);
        assert.strictEqual(cpuJ.stats.failed.length, failedBefore, `${name} ${form} count=${count}: jit fell back to the interpreter (untranslated)`);
        assert.deepStrictEqual(rj, ri, `${name} ${form} count=${count} byte=0x${byteVal.toString(16)} (interp vs jit)`);
        n++;
      }
    }
  }
}
console.log(`ops_shift8: ${n} exhaustive cases (5 ops × imm/cl/mem × count 0..31 × ${EDGE.length} byte values), interp == jit (regs, flags, memory, errors)`);
