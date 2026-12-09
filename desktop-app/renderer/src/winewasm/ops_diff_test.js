// 指令差分測試：隨機產生單一指令（含 ModRM／SIB／位移、8 位元運算元、移位、乘除、條件等），
// 同一組初始狀態分別用直譯器與 wasm 翻譯執行，比對暫存器、旗標與記憶體的最後狀態必須相同。
// 這是「直譯＝翻譯」的一致性測試，不是與真實 CPU 比對（真實比對見 samples_test.js，用的是 WSL 原生結果）。
// 不支援的指令（8 位元 mul、hlt）兩邊都要丟出相同的錯誤；8 位元移位與旋轉由 ops_shift8_test.js 窮舉。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, MEMBASE = 0x2010, SCRATCH = 0x2000, SCRATCH_LEN = 0x80;
const ITER = 4000;

let seed = 20261209;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const REGS = [0, 1, 2, 3, 5, 6, 7];   // 不寫 ESP（ret 要靠它）

// ModRM（＋位移）：reg 欄為 reg；r/m 欄是暫存器（size 8 時可為任一低／高位元組）或以 EBX／ESI／EDI 為 base 的記憶體
function rmBytes(reg, size) {
  if (rnd() < 0.5) return [0xc0 | (reg << 3) | (size === 8 ? ri(8) : pick(REGS))];
  const rm = pick([3, 6, 7]);
  const mod = ri(3);
  if (mod === 0) return [(reg << 3) | rm];
  if (mod === 1) return [0x40 | (reg << 3) | rm, (ri(64) - 32) & 0xff];
  return [0x80 | (reg << 3) | rm, ...le32(ri(64) - 32)];
}
const reg8 = () => ri(8), reg32 = () => pick(REGS);

// 產生一條指令的位元組（一律只有一條指令，後面接 ret）
function genInstr() {
  switch (ri(16)) {
    case 0: {   // ALU：00..3D 的 Eb/Ev/Gb/Gv 形式
      const k = ri(8), f = ri(4), size = (f & 1) ? 32 : 8;
      return [0x00 + 8 * k + f, ...rmBytes(size === 8 ? reg8() : reg32(), size)];
    }
    case 1: {   // ALU：80／81／83 群組 1
      const k = ri(8), sel = ri(3);
      if (sel === 0) return [0x80, ...rmBytes(k, 8), ri(256)];
      if (sel === 1) return [0x81, ...rmBytes(k, 32), ...le32(r32i())];
      return [0x83, ...rmBytes(k, 32), (ri(256)) & 0xff];
    }
    case 2: {   // ALU：AL／EAX 與立即數
      const k = ri(8);
      return ri(2) ? [0x04 + 8 * k, ri(256)] : [0x05 + 8 * k, ...le32(r32i())];
    }
    case 3: {   // test
      const sel = ri(4);
      if (sel === 0) return [0x84, ...rmBytes(reg8(), 8)];
      if (sel === 1) return [0x85, ...rmBytes(reg32(), 32)];
      if (sel === 2) return [0xa9, ...le32(r32i())];
      return [0xf7, ...rmBytes(0, 32), ...le32(r32i())];
    }
    case 4: {   // 移位與旋轉
      const kind = pick([0, 1, 4, 5, 7]);
      const sel = ri(4);
      if (sel === 0) return [0xc1, ...rmBytes(kind, 32), ri(32)];   // 次數 0..31
      if (sel === 1) return [0xd1, ...rmBytes(kind, 32)];          // 次數 1
      if (sel === 2) return [0xd3, ...rmBytes(kind, 32)];          // cl
      const o = pick([0xc0, 0xd0, 0xd2]);   // 8 位元：兩邊都丟錯（不支援）；只有 C0 帶 imm8
      return o === 0xc0 ? [o, ...rmBytes(kind, 8), ri(8)] : [o, ...rmBytes(kind, 8)];
    }
    case 5: {   // 一運算元：not neg mul imul div idiv（div 可能除以 0：兩邊都要丟同樣的錯）
      const sub = pick([2, 3, 4, 5, 6, 7]);
      return [0xf7, ...rmBytes(sub, 32)];
    }
    case 6: {   // imul 2／3 運算元
      const sel = ri(3);
      if (sel === 0) return [0x0f, 0xaf, ...rmBytes(reg32(), 32)];
      if (sel === 1) return [0x69, ...rmBytes(reg32(), 32), ...le32(r32i())];
      return [0x6b, ...rmBytes(reg32(), 32), ri(256)];
    }
    case 7: {   // cmovcc／setcc
      const cc = pick([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15]);
      if (ri(2)) return [0x0f, 0x40 + cc, ...rmBytes(reg32(), 32)];
      return [0x0f, 0x90 + cc, ...rmBytes(0, 8)];
    }
    case 8: {   // movzx／movsx（8 位元來源）
      return [0x0f, pick([0xb6, 0xbe]), ...rmBytes(reg32(), 8)];
    }
    case 9: {   // xchg
      const sel = ri(3);
      if (sel === 0) return [0x87, ...rmBytes(reg32(), 32)];
      if (sel === 1) return [0x86, ...rmBytes(reg8(), 8)];
      return [0x90 + pick([1, 2, 3, 5, 6, 7])];   // xchg eax, r（不用 0x94：那是 xchg eax, esp）
    }
    case 10: {  // mov（各種形式）
      const sel = ri(6);
      if (sel === 0) return [0x88, ...rmBytes(reg8(), 8)];
      if (sel === 1) return [0x89, ...rmBytes(reg32(), 32)];
      if (sel === 2) return [0x8a, ...rmBytes(reg8(), 8)];
      if (sel === 3) return [0x8b, ...rmBytes(reg32(), 32)];
      if (sel === 4) return [0xc7, ...rmBytes(0, 32), ...le32(r32i())];
      return ri(2) ? [0xb0 + reg8(), ri(256)] : [pick([0xa1, 0xa3]), ...le32(SCRATCH + ri(SCRATCH_LEN - 4))];
    }
    case 11: {  // lea（SIB，base 不是 EBP）
      const base = pick([0, 1, 2, 3, 6, 7]), idx = pick([0, 1, 2, 3, 5, 6, 7]);
      const sib = (ri(4) << 6) | (idx << 3) | base;
      if (ri(2)) return [0x8d, 0x04 | (reg32() << 3), sib];
      return [0x8d, 0x44 | (reg32() << 3), sib, ri(256)];   // mod=01：disp8
    }
    case 12: {  // inc／dec（8 位元與 32 位元，暫存器與記憶體）
      if (ri(2)) return [0xfe, ...rmBytes(ri(2), 8)];
      return [0xff, ...rmBytes(pick([0, 1]), 32)];
    }
    case 13: return [pick([0x98, 0x99, 0x90])];   // cwde cdq nop
    case 14: return [0x50 + reg32(), 0x58 + reg32()];   // push r; pop r（配平堆疊，後面的 ret 才會回到 HALT）
    default: return [0x99];
  }
}
function r32i() { return ri(0x100000000) | 0; }

function mkCpu(jit) {
  const opts = { memBytes: 1 << 20, jit: jit, threshold: 1, chain: jit };
  if (jit) opts.jitFactory = J.makeFactory();
  return new X.X86Cpu(opts);
}

// 同一組初始狀態跑一條指令，回傳結束狀態（或錯誤訊息）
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
let compiledOk = 0, interpOnly = 0, errors = 0;
for (let it = 0; it < ITER; it++) {
  const code = genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 4 ? 0 : r32i())),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  if (ri(10) < 7) init.regs[2] = 0;   // EDX 多半是 0，讓 div／idiv 較少因為商溢位而丟錯
  init.regs[3] = MEMBASE; init.regs[6] = MEMBASE; init.regs[7] = MEMBASE;   // [ebx]／[esi]／[edi] 的 base
  const failedBefore = cpuJ.stats.failed.length;
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  // 記憶體越界的文字不同（直譯器自己檢查位址，翻譯後的程式靠 wasm 的邊界檢查）：兩邊都是越界就算相同
  const memErr = (e) => e && /outside guest RAM|out of bounds/.test(e);
  assert.ok(b.err === a.err || (memErr(a.err) && memErr(b.err)), label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  if (a.err) { errors++; continue; }
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  if (cpuJ.stats.failed.length > failedBefore) interpOnly++; else compiledOk++;
}
console.log('ops_diff: ' + ITER + ' random instructions, interp == jit (registers, flags, scratch memory; errors compared); ' +
  compiledOk + ' translated by the jit, ' + interpOnly + ' left to the interpreter (untranslatable), ' + errors + ' with the same error on both sides');
