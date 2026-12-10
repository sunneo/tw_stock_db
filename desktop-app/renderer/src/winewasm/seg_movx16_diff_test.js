// GS／FS 段覆寫與 movzx／movsx 16 位元的差分測試：同一組初始狀態分別用直譯器與 wasm 翻譯執行，
// 比對暫存器、旗標與記憶體的最後狀態必須相同。段基底由狀態區 slot 15（GS）與 20（FS）提供（與直譯器相同）。
// 與 ops_diff_test.js 的差別：這裡的指令一定帶 GS／FS 前綴或 0F B7／0F BF，並且段基底不是 0。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000;
const SCRATCH = 0x2000, SCRATCH_LEN = 0x100;
const SEG_BASE = 0x40;                 // 段基底（非 0，確認基底確實被加上去）
const MEMBASE = SCRATCH + 0x80 - SEG_BASE;   // 有效位址＝MEMBASE + SEG_BASE + disp，落在 scratch 內
const ITER = Number(process.env.ITER || 2000);

let seed = 7141;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const REGS = [0, 1, 2, 3, 5, 6, 7];   // 不寫 ESP

// ModRM：暫存器或以 EBX／ESI／EDI 為 base 的記憶體（位移 -32..31，確保落在 scratch 範圍）
function rmBytes(reg) {
  if (rnd() < 0.4) return [0xc0 | (reg << 3) | pick(REGS)];
  const rm = pick([3, 6, 7]);
  if (ri(2)) return [0x40 | (reg << 3) | rm, (ri(64) - 32) & 0xff];
  return [(reg << 3) | rm];
}

function genInstr() {
  switch (ri(6)) {
    case 0: return [0x0f, 0xb7, ...rmBytes(ri(8))];                     // movzx r32, r/m16
    case 1: return [0x0f, 0xbf, ...rmBytes(ri(8))];                     // movsx r32, r/m16
    case 2: return [0x65, 0x8b, ...rmBytes(ri(8))];                     // mov r32, gs:r/m32
    case 3: return [0x64, 0x8b, ...rmBytes(ri(8))];                     // mov r32, fs:r/m32
    case 4: return [0x65, pick([0x01, 0x03, 0x29]), ...rmBytes(ri(8))];  // add／sub 用 gs 記憶體
    default: return [0x64, 0x89, ...rmBytes(ri(8))];                    // mov fs:r/m32, r32
  }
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
  cpu.S[15] = SEG_BASE;   // GS 基底
  cpu.S[20] = SEG_BASE;   // FS 基底
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  // 有上限的執行：隨機的 ESP 可能讓 ret 跳進迴圈（HEAD 也會卡住）；達上限兩邊同樣記為錯誤
  try {
    const r = cpu.runSlice(PROG, 200000);
    if (r.reason === 'budget') err = 'instruction budget exceeded';
    else if (r.reason !== 'halt') err = 'stopped: ' + r.reason;
  } catch (e) { err = String(e && e.message || e); }
  return {
    err,
    regs: Array.from(cpu.S.slice(0, 8)),
    flags: Array.from(cpu.S.slice(8, 12)),
    mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)),
  };
}

const cpuI = mkCpu(false), cpuJ = mkCpu(true);
let compiledOk = 0, interpOnly = 0, errors = 0;
for (let it = 0; it < ITER; it++) {
  const code = genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 4 ? 0 : ri(0x100000000) | 0)),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  init.regs[3] = MEMBASE; init.regs[6] = MEMBASE; init.regs[7] = MEMBASE;
  const failedBefore = cpuJ.stats.failed.length;
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  const memErr = (e) => e && /outside guest RAM|out of bounds/.test(e);
  assert.ok(b.err === a.err || (memErr(a.err) && memErr(b.err)), label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  if (a.err) { errors++; continue; }
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  if (cpuJ.stats.failed.length > failedBefore) interpOnly++; else compiledOk++;
}
console.log('seg_movx16_diff: ' + ITER + ' random GS/FS and movzx/movsx16 instructions, interp == jit; ' +
  compiledOk + ' translated by the jit, ' + interpOnly + ' left to the interpreter, ' + errors + ' with the same error on both sides');
