// mov sreg 的差分測試（8C／8E）：直譯器與 JIT 的暫存器、旗標與記憶體必須相同。
// 8C /r（mov r/m16, sreg）：暫存器與記憶體目的地都翻譯（gs／fs 讀選擇子，ES／CS／SS／DS 讀 0）。
// 8E /r（mov sreg, r/m16）：寫 ES／DS／SS（扁平段）暫存器來源省略；寫 FS／GS（查 TLS 表）與記憶體來源留給直譯器（逃脫）。
// 兩種模式都要相同；另外確認 8C 的兩種形式在 JIT 中不逃脫。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000;
const SCRATCH = 0x2000, SCRATCH_LEN = 0x100, MEMBASE = 0x2040;
const ITER = Number(process.env.ITER || 800);
const GS_SLOT = 16, FS_SLOT = 21, TLS0 = 22;

let seed = 777;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const DST = [0, 1, 2, 5, 6, 7];   // 不用 esp（4）與 ebx（3，記憶體基底）

// 8C／8E 的 r/m 位元組：暫存器 C0|reg<<3|rm；記憶體 [ebx]、[ebx+disp8]、[esi]
function rmFor(reg, memOk) {
  if (!memOk || ri(2)) return [0xc0 | (reg << 3) | pick(DST)];
  if (ri(2)) return [0x43 | (reg << 3), (ri(64) - 32) & 0xff];   // [ebx+disp8]（mod 01 rm 011）
  return [0x03 | (reg << 3)];                                        // [ebx]（mod 00 rm 011）
}

function genInstr() {
  const kind = ri(10);
  if (kind < 6) {                       // 8C：mov r/m16, sreg（讀）
    const seg = pick([0, 1, 2, 3, 4, 5, 4, 5]);
    return [ri(2) ? 0x66 : 0x90, 0x8c].filter((b) => b !== 0x90).concat(rmFor(seg, true));
  }
  if (kind < 8) {                       // 8E：mov sreg, r/m16（寫）：ES／DS／SS 與 FS／GS
    const seg = pick([0, 2, 3, 4, 5]);
    return [0x8e, ...rmFor(seg, false)];
  }
  // 8E 的記憶體來源（FS／GS 寫入需要查 TLS；ES／SS／DS 寫入也會讀記憶體，應保留讀取的錯誤）
  return [0x8e, ...rmFor(pick([0, 2, 3, 4, 5]), true)];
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
  cpu.S[GS_SLOT] = init.gs; cpu.S[FS_SLOT] = init.fs;
  for (let i = 0; i < 3; i++) cpu.S[TLS0 + i] = init.tls[i];
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e); }
  return {
    err,
    regs: Array.from(cpu.S.slice(0, 8)),
    flags: Array.from(cpu.S.slice(8, 12)),
    sel: [cpu.S[GS_SLOT], cpu.S[FS_SLOT]],
    base: [cpu.S[15], cpu.S[20]],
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
    gs: pick([0x33, 0x3b, 0x63, 0x0, 0xffff, ri(0x10000)]),
    fs: pick([0x33, 0x3b, 0x63, 0x0, 0xfff8, ri(0x10000)]),
    tls: [ri(0x100000), ri(0x100000), ri(0x100000)],
  };
  init.regs[3] = MEMBASE; init.regs[6] = MEMBASE; init.regs[7] = MEMBASE;
  const label = 'iteration ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  const a = runOnce(cpuI, code, init);
  const b = runOnce(cpuJ, code, init);
  const memErr = (e) => e && /outside guest RAM|out of bounds/.test(e);
  assert.ok(b.err === a.err || (memErr(a.err) && memErr(b.err)), label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  if (a.err) { decodeErr++; continue; }
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.sel, a.sel, label + ': segment selectors differ');
  assert.deepStrictEqual(b.base, a.base, label + ': segment bases differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  n++;
}

// 8C 的兩種形式在 JIT 中都應翻譯（不逃脫）：單獨執行、檢查逃脫報告沒有 movseg
for (const code of [[0x8c, 0xe8], [0x8c, 0x2b], [0x66, 0x8c, 0x2b], [0x8e, 0xe8], [0x8e, 0xe0], [0x8e, 0x2b]]) {   // 8E：gs／fs 寫入（暫存器與記憶體來源）也不逃脫   // mov %gs,%eax；mov %gs,(%ebx)；66 mov %gs,(%ebx)
  const cpu = mkCpu(true);
  const init = { regs: [0, 1, 2, MEMBASE, 0, 5, 6, 7], flags: [0, 0, 0, 0], mem: new Array(SCRATCH_LEN).fill(0), gs: 0x33, fs: 0x3b, tls: [0, 0, 0] };
  for (let k = 0; k < 3; k++) runOnce(cpu, code, init);
  const esc = J.report(cpu).escapes.filter((e) => /movseg/.test(e.desc || '') && e.hits > 0);
  assert.strictEqual(esc.length, 0, 'mov sreg read form escaped in JIT: ' + code.map((x) => x.toString(16)).join(' '));
}
console.log('movseg_diff: ' + n + ' mov sreg cases interp == jit (registers, flags, selectors, bases, memory); ' + decodeErr + ' with the same error on both sides; 8C reads and 8E fs/gs writes do not escape');
