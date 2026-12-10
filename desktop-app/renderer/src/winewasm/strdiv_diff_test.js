// 無號除法（F7 /6，32 位元）、字串指令 movs／stos（8 與 32 位元，含 rep）、旗標指令（clc／stc／cmc／cld／std）的差分測試。
// JIT 與直譯器的暫存器、旗標、DF 與記憶體必須相同；兩邊都丟錯時（除以 0、商溢位、越界）錯誤文字要一致（越界的文字允許不同）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000;
const SCRATCH = 0x2000, SCRATCH_LEN = 0x100, MEMBASE = 0x2040;
const ITER = Number(process.env.ITER || 1500);

let seed = 777;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];

// ModRM：reg 欄位固定為 sel，r/m 為暫存器或 [EBX]／[ESI]／[EDI] 加 disp8
function rmBytes(sel) {
  if (rnd() < 0.5) return [0xc0 | (sel << 3) | pick([1, 2, 3, 5, 6, 7])];
  const rm = pick([3, 6, 7]);
  if (ri(2)) return [0x40 | (sel << 3) | rm, (ri(64) - 32) & 0xff];
  return [(sel << 3) | rm];
}

function genInstr() {
  const kind = ri(10);
  if (kind < 3) return [0xf7, ...rmBytes(6)];                     // div r/m32
  if (kind < 6) {                                                  // movs／stos，可能帶 rep／repne
    const op = pick([0xa4, 0xa5, 0xaa, 0xab]);
    const pre = ri(3) === 0 ? [] : [pick([0xf3, 0xf3, 0xf2])];
    return [...pre, op];
  }
  if (kind < 8) return [pick([0xf8, 0xf9, 0xf5, 0xfc, 0xfd])];   // clc stc cmc cld std
  // 後續指令讀取 CF／DF：adc eax, ebx；movsb（觀察 DF）
  return pick([[0x11, 0xd8], [0xa4], [0xa5]]);
}

// 旗標進出堆疊：pushf／popf（前面接 ALU，讓 PF 等旗標必須是最新的；popf 前先 push imm32，避免彈出 HALT 哨兵）
function genStackFlags() {
  const alu = pick([[0x01, 0xd8], [0x29, 0xd8], [0x21, 0xd8], [0x31, 0xd8], [0x39, 0xd8], [0x11, 0xd8], [0x19, 0xd8], [0x83, 0xc0, ri(256)], [0x3c, ri(256)]]);
  const pre = ri(2) ? alu : [];
  const v = ri(0x100000000) >>> 0;
  if (ri(2)) return [...pre, 0x9c, 0x58];                         // pushf; pop eax
  return [...pre, 0x68, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24, 0x9d];   // push imm32; popf
}

// 新增：xadd、cmpxchg（32 位元，暫存器或記憶體）、bt／bts／btr／btc（暫存器目的；暫存器或立即數位元號）、16 位元 movs／stos
function genExtra() {
  const R = [0, 1, 2, 3, 5, 6, 7];
  const k = ri(8);
  if (ri(12) === 0) return [0x0f, 0xc8 + pick(R)];                      // bswap r32
  if (ri(12) === 0) return [0x0f, 0x31];                                  // rdtsc
  if (ri(10) === 0) { const m = pick([3, 6, 7]); return ri(2) ? [0x0f, 0xc7, 0x40 | (1 << 3) | m, (ri(64) - 32) & 0xff] : [0x0f, 0xc7, (1 << 3) | m]; }   // cmpxchg8b m64（記憶體形式）
  if (k === 0) return [0x0f, 0xc1, ...rmBytes(pick(R))];                 // xadd r/m32, r32
  if (k === 1) return [0x0f, 0xb1, ...rmBytes(pick(R))];                 // cmpxchg r/m32, r32
  if (k === 2) return [0x0f, pick([0xa3, 0xab, 0xb3, 0xbb]), 0xc0 | (pick(R) << 3) | pick(R)];   // bt／bts／btr／btc r32, r32
  if (k === 3) return [0x0f, 0xba, 0xc0 | (pick([4, 5, 6, 7]) << 3) | pick(R), ri(64)];           // bt* r32, imm8
  if (k === 4) return [0xf3, 0x66, 0xa5];                                 // rep movsw
  if (k === 5) return [0x66, 0xab];                                       // stosw
  if (k === 6) return [0x66, 0xa5];                                       // movsw
  return [0x66, 0xf3, 0xab];                                              // rep stosw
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
  cpu.S[17] = init.df;
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e); }
  return {
    err,
    regs: Array.from(cpu.S.slice(0, 8)),
    flags: Array.from(cpu.S.slice(8, 12)),
    df: cpu.S[17],
    mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)),
  };
}

const cpuI = mkCpu(false), cpuJ = mkCpu(true);
const memErr = (e) => e && /outside guest RAM|out of bounds|outside|guest address/.test(e);
const stats = { ok: 0, bothErr: 0, div: 0, divErr: 0, str: 0, flag: 0 };
for (let it = 0; it < ITER; it++) {
  const code = ri(4) === 0 ? genStackFlags() : ri(3) === 0 ? genExtra() : genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 4 ? 0 : ri(0x100000000) | 0)),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    df: ri(2),
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  // 除法：除數為 0、被除數高位為 0（不溢位）、被除數高位非 0（可能溢位）都要出現
  const r = ri(4);
  if (r === 0) init.regs[2] = 0;                                  // EDX＝0：商不溢位
  if (r === 1) init.regs[2] = ri(4);                              // 小的高位（常不溢位）
  // 有時除數為 0
  if (ri(6) === 0) init.regs[3] = 0;
  // 字串指令：計數小，多數落在快速路徑；偶爾很大（逃脫給直譯器）；偶爾位址在 null 頁
  const roll = ri(10);
  init.regs[1] = roll < 8 ? ri(24) : roll < 9 ? 0 : 0x20000;
  init.regs[6] = roll === 9 ? 0x100 : MEMBASE + ri(64);
  init.regs[7] = roll === 9 ? 0x100 : MEMBASE + ri(64);
  // 記憶體運算元的基底（EBX／ESI／EDI）固定在 scratch 區，避免隨機位址落在快取區（直譯器與 JIT 的越界界線不同，見文件）
  init.regs[3] = MEMBASE + ri(64);
  if (ri(16) === 0) init.regs[7] = 0x0ffff0;                      // 接近 RAM 的分界
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  if (process.env.TRACE) console.error(label);
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  assert.ok(b.err === a.err || (memErr(a.err) && memErr(b.err)), label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  if (code[0] === 0xf7) { stats.div++; if (a.err) stats.divErr++; }
  if (code[0] === 0xf8 || code[0] === 0xf9 || code[0] === 0xf5 || code[0] === 0xfc || code[0] === 0xfd) stats.flag++;
  if (code.includes(0xa4) || code.includes(0xa5) || code.includes(0xaa) || code.includes(0xab)) stats.str++;
  if (a.err) { stats.bothErr++; continue; }
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.strictEqual(b.df, a.df, label + ': DF differs');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  stats.ok++;
}
console.log('strdiv_diff: ' + stats.ok + ' cases interp == jit (registers, flags, DF, scratch memory); ' + stats.bothErr + ' with the same error on both sides; ' +
  'div ' + stats.div + ' (' + stats.divErr + ' erroring), string ' + stats.str + ', flag-op ' + stats.flag + ' instructions in the generated set');
