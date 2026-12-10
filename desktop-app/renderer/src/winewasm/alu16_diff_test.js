// 16 位元運算元（66 前綴）的差分測試：ALU（add／or／adc／sbb／and／sub／xor／cmp／test）、mov，
// 運算元為暫存器、記憶體（EBX／ESI／EDI 基底）與立即數。JIT 與直譯器的暫存器、旗標與記憶體必須相同。
// 不支援的形式（decode 丟錯）兩邊都要丟出相同錯誤；統計時分開計數。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000;
const SCRATCH = 0x2000, SCRATCH_LEN = 0x100, MEMBASE = 0x2040;
const ITER = Number(process.env.ITER || 1500);

let seed = 4242;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const REGS = [0, 1, 2, 5, 6, 7];

function rmBytes(reg) {
  if (rnd() < 0.5) return [0xc0 | (reg << 3) | pick(REGS)];
  const rm = pick([3, 6, 7]);
  if (ri(2)) return [0x40 | (reg << 3) | rm, (ri(64) - 32) & 0xff];
  return [(reg << 3) | rm];
}

function genInstr() {
  const kind = ri(8);
  if (kind < 4) {   // ALU r/m16, r16 或 r16, r/m16：00+8k+1（Ev,Gv）與 +3（Gv,Ev）
    const k = ri(8), form = pick([1, 3]);
    return [0x66, 0x00 + 8 * k + form, ...rmBytes(pick(REGS))];
  }
  if (kind === 4) {   // ALU r/m16, imm16（81 群組）與 r/m16, imm8 符號延伸（83 群組）
    const sel = ri(8);
    if (ri(2)) { const v = ri(65536); return [0x66, 0x81, ...rmBytes(sel), v & 0xff, v >>> 8]; }
    return [0x66, 0x83, ...rmBytes(sel), ri(256)];
  }
  if (kind === 5) return [0x66, 0x85, ...rmBytes(pick(REGS))];   // test r/m16, r16
  if (kind === 6) return [0x66, pick([0x89, 0x8b]), ...rmBytes(pick(REGS))];   // mov
  if (ri(2)) return [0x66, 0xb8 + pick(REGS), ri(256), ri(256)];   // mov r16, imm16
  return [0x66, 0xc1, ...rmBytes(pick([4, 5, 7])), ri(40)];   // shl／shr／sar r/m16, imm8（計數 0..39：含 ≥16 的逃脫）
}

function mkCpu(jit) {
  const opts = { memBytes: 1 << 20, jit: jit, threshold: 1, chain: jit };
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
  return {
    err,
    regs: Array.from(cpu.S.slice(0, 8)),
    flags: Array.from(cpu.S.slice(8, 12)),
    mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)),
  };
}

const cpuI = mkCpu(false), cpuJ = mkCpu(true);
let n = 0, decodeErr = 0;
for (let it = 0; it < ITER; it++) {
  const code = genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 4 ? 0 : ri(0x100000000) | 0)),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  // 有時讓 16 位元運算元的值特別接近（進位、符號位元邊界）
  if (ri(3) === 0) { init.regs[0] = 0x7fff; init.regs[1] = 0x8000; init.regs[2] = 0xffff; }
  init.regs[3] = MEMBASE; init.regs[6] = MEMBASE; init.regs[7] = MEMBASE;
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  if (process.env.TRACE) console.error(label);
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  // 記憶體越界的文字不同（直譯器自己檢查，翻譯後靠 wasm 邊界）：兩邊都是越界就算相同
  const memErr = (e) => e && /outside guest RAM|out of bounds/.test(e);
  assert.ok(b.err === a.err || (memErr(a.err) && memErr(b.err)), label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  if (a.err) { decodeErr++; continue; }
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  n++;
}
console.log('alu16_diff: ' + n + ' 16-bit ALU/mov cases interp == jit (registers, flags, memory); ' + decodeErr + ' with the same error on both sides');
