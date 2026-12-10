// shld／shrd 的差分測試（JIT 對直譯器）：立即數計數與 CL 計數（含 0，計數為 0 時目的地與旗標都不變）、
// 暫存器與記憶體目的地。比對暫存器、旗標與記憶體的最後狀態。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000;
const SCRATCH = 0x2000, SCRATCH_LEN = 0x100, MEMBASE = 0x2040;
const ITER = Number(process.env.ITER || 1500);

let seed = 9137;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];

// 0F A4/A5（shld）、0F AC/AD（shrd）；A4/AC 是 ib 立即數，A5/AD 是 CL
function genInstr() {
  const left = ri(2) === 0;
  const imm = ri(3) === 0;
  const op2 = left ? (imm ? 0xa4 : 0xa5) : (imm ? 0xac : 0xad);
  const srcReg = pick([0, 1, 2, 5, 6, 7]);
  let rm;
  if (ri(2)) rm = [0xc0 | (srcReg << 3) | pick([0, 2, 5, 6, 7])];   // 暫存器目的地（reg 欄放來源）
  else {
    const base = pick([3, 6, 7]);
    rm = ri(2) ? [0x40 | (srcReg << 3) | base, (ri(64) - 32) & 0xff] : [(srcReg << 3) | base];
  }
  const out = [0x0f, op2, ...rm];
  if (imm) out.push(ri(40));   // 0..39：含超過 31 的（由指令自己取 &31）與 0
  return out;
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
let zeroCount = 0, n = 0;
for (let it = 0; it < ITER; it++) {
  const code = genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 4 ? 0 : ri(0x100000000) | 0)),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  // ECX 有時是 0 或 32 的倍數（CL&31＝0：什麼都不做）
  if (ri(4) === 0) init.regs[1] = pick([0, 32, 64, 96]);
  init.regs[3] = MEMBASE; init.regs[6] = MEMBASE; init.regs[7] = MEMBASE;
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ') + ' ecx=' + init.regs[1].toString(16);
  assert.strictEqual(b.err, a.err, label + ': error differs');
  if (a.err) continue;
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  n++;
  if ((init.regs[1] & 31) === 0) zeroCount++;
}
console.log('shd_diff: ' + n + ' shld/shrd cases interp == jit (registers, flags, memory); ' + zeroCount + ' with a zero count');
