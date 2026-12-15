// bsf／bsr／tzcnt／lzcnt（0F BC／0F BD，F3 前綴）與 16 位元 rol（66 C1 /0 ib）的差分測試：
// 直譯器 vs. wasm 翻譯，同一組初始狀態，比對暫存器、旗標（ZF SF CF OF PF）、掃描區記憶體與錯誤。
// 另外檢查：翻譯版不能把這些指令逃脫給直譯器（cpu.escInfo 裡不能有 bitscan／shift size16 rol）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, SCRATCH = 0x2000, SCRATCH_LEN = 0x80;
const ITER = 4000;
let seed = 20261216;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const le16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
const REGS = [0, 1, 2, 3, 5, 6, 7];   // 不含 ESP（ESP 要留給返回）

// 一個隨機的位元掃描指令（暫存器來源或記憶體來源）
function genBitscan() {
  const pre = pick([[0x0f, 0xbc], [0x0f, 0xbd], [0xf3, 0x0f, 0xbc], [0xf3, 0x0f, 0xbd]]);   // bsf、bsr、tzcnt、lzcnt
  const dst = pick(REGS);
  if (ri(2)) return [...pre, 0xc0 | (dst << 3) | pick(REGS)];           // mod=11：暫存器來源
  return [...pre, (dst << 3) | 0x05, ...le32(SCRATCH + 4 * ri(16))];  // mod=00 rm=101：絕對位址（掃描區內）
}
// 一個隨機的 16 位元 rol（imm8 0..31；0 是不動；16 以上 k＝c&15，k＝0 時不旋轉）
function genRol16() {
  const c = pick([0, 1, 2, 3, 7, 8, 15, 16, 17, 31, 1 + ri(15), ri(32)]);
  if (ri(2)) return [0x66, 0xc1, 0xc0 | pick(REGS), c];                  // mod=11 /0（rol）
  return [0x66, 0xc1, 0x05, ...le32(SCRATCH + 2 * ri(16)), c];            // mod=00 /0，絕對位址
}

function genCode() {
  const n = 1 + ri(2);
  const code = [];
  for (let i = 0; i < n; i++) code.push(...(ri(2) ? genBitscan() : genRol16()));
  return code;
}

function mk(jit) {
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
  cpu.S[18] = init.pf;
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e); }
  return { err, regs: Array.from(cpu.S.slice(0, 8)), flags: Array.from(cpu.S.slice(8, 12)), pf: cpu.S[18] | 0, mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)) };
}

const interp = mk(false), jit = mk(true);
const val = () => {   // 32 位元值：常有 0、單一位元、以及隨機值（bsf／bsr 的 0 路徑要被覆蓋到）
  const k = ri(4);
  if (k === 0) return 0;
  if (k === 1) return (1 << ri(32)) >>> 0;
  return (ri(2 ** 32)) >>> 0;
};
let errs = 0;
for (let it = 0; it < ITER; it++) {
  const code = genCode();
  const mem = Array.from({ length: SCRATCH_LEN }, () => ri(256));
  for (let w = 0; w < SCRATCH_LEN; w += 4) if (ri(4) === 0) mem.splice(w, 4, 0, 0, 0, 0);   // 偶爾讓 4 位元組是 0
  const init = {
    regs: Array.from({ length: 8 }, val),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem,
    pf: ri(2),
  };
  init.regs[4] = ESP0;
  const a = runOnce(interp, code, init);
  const b = runOnce(jit, code, init);
  const label = 'iter ' + it + ' code ' + code.map((x) => x.toString(16)).join(' ');
  assert.strictEqual(b.err, a.err, label + ': error differs (interp ' + a.err + ' / jit ' + b.err + ')');
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ (ZF SF CF OF)');
  assert.strictEqual(b.pf, a.pf, label + ': PF differs');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  if (a.err) errs++;
}
// 逃脫檢查：翻譯版不應該把這兩種指令逃脫給直譯器
let escaped = 0;
for (const r of jit.escInfo ? jit.escInfo.values() : []) if (/bitscan|shift size16 rol|gx\.bitscan/.test(String(r.desc) + ' ' + String(r.reason))) escaped += r.hits || 1;
assert.strictEqual(escaped, 0, 'bitscan／16 位元 rol 逃脫給直譯器（翻譯版應該不逃脫）');
assert.ok(jit.stats.compiled > 0, '翻譯器沒有編譯任何區塊');
console.log('bitscan_rol16_diff: ' + ITER + ' random programs (bsf/bsr/tzcnt/lzcnt, 16-bit rol, reg and mem forms); ' +
  'interp == jit (registers, ZF SF CF OF PF, scratch memory, errors); escapes in jit build: ' + escaped +
  '; blocks compiled: ' + jit.stats.compiled + '; runs with a guest fault: ' + errs);
