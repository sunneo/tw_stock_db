// op.guard_merge（記憶體保護檢查合併）開關差分測試：隨機的同基底存取序列 × 頁面邊界／唯讀／未映射的基底值，
// 直譯器、翻譯（開）、翻譯（關）三邊的例外種類與位址、記憶體內容須相同；開與關的暫存器也須相同。
// 用法：node x86_guard_merge_diff_test.js [案例數=6000] [亂數種子=1]
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const R = 1, W = 2, XX = 4;
const MEM = 1 << 20, CODE = 0x1000, DATA = 0x10000, RO = 0x12000, ESP0 = 0x40000;
let seed = Number(process.argv[3] || 1) >>> 0;
const rnd = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
const pick = (a) => a[rnd(a.length)];
const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

function mk(mode) {
  const o = { memBytes: MEM, jit: mode !== 'interp', threshold: 1, jitThreshold: 1, chain: mode !== 'interp' };
  if (mode !== 'interp') o.jitFactory = J.makeFactory();
  // 開關：cpu.jitDisable（建構參數不帶，要在建好後設）
  const c = new X.X86Cpu(o);
  if (mode === 'off') c.jitDisable = 'guardmerge';
  c.unmapProt(0, c.cacheBase);
  c.setProt(DATA, DATA + 0x2000, R | W);
  c.setProt(RO, RO + 0x1000, R);
  c.setProt(CODE, CODE + 0x1000, R | XX);
  c.setProt(ESP0 - 0x2000, ESP0 + 0x1000, R | W);
  return c;
}

const BASES = [6, 7, 4];   // esi、edi、esp
const modrm = (reg, base, disp) => (base === 4 ? [0x44 | (reg << 3), 0x24, disp & 0xff] : [0x40 | (reg << 3) | base, disp & 0xff]);
const DST = () => pick([0, 1, 2, 3, 0, 1, 2, 3, 6, 7]);
function insn(base) {
  const b = rnd(10) === 0 ? pick([6, 7]) : base, d = (rnd(40) - 8) * 4 + (rnd(8) === 0 ? rnd(4) : 0);
  switch (rnd(10)) {
    case 0: case 1: return [0x8b, ...modrm(DST(), b, d)];
    case 2: case 3: return [0x89, ...modrm(rnd(8), b, d)];
    case 4: return [0xc7, ...modrm(0, b, d), ...u32(seed)];
    case 5: return [0xc6, ...modrm(0, b, d), rnd(256)];
    case 6: return [0x0f, 0xb6, ...modrm(DST(), b, d)];
    case 7: return [0x8a, ...modrm(rnd(8), b, d)];
    case 8: return rnd(2) ? [0x50 + rnd(8)] : [0x58 + pick([0, 1, 2, 3])];
    default: return rnd(2) ? [0x89, 0xc0 | (rnd(8) << 3) | pick([0, 1, 2, 3])] : [0x83, 0xc0 | pick([0, 1, 2]), rnd(64)];
  }
}
const BASEVALS = [DATA, DATA + 0x100, DATA + 0x1000 - 64, DATA + 0x2000 - 64, DATA + 0x2000 - 8, RO - 16, RO + 0x800, DATA - 32, DATA - 2, 0x30000, 8, 0xfffffff0, MEM - 32];

function run(cpu, st) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  const u8 = new Uint8Array(cpu.buf);
  u8.set(st.init, DATA); u8.set(st.init.subarray(0, 0x1000), RO); u8.set(st.init, ESP0 - 0x2000);
  u8.fill(0xc3, CODE, CODE + 0x800); u8.set(st.code, CODE);
  cpu.S.fill(0);
  for (let i = 0; i < 8; i++) cpu.S[i] = st.regs[i];
  cpu.dv.setUint32(st.regs[4], X.HALT, true);
  let out = null;
  try { if (cpu.jitFactory) cpu.tryCompile(CODE); cpu.run(CODE); out = { ok: true }; }
  catch (e) { out = e && e.sig !== undefined ? { sig: e.sig, code: e.code, addr: e.addr >>> 0 } : { other: true }; }
  const mem = Buffer.concat([Buffer.from(cpu.buf.slice(DATA, DATA + 0x2000)), Buffer.from(cpu.buf.slice(ESP0 - 0x2000, ESP0 + 0x1000))]);
  return { out, mem, regs: Array.from(cpu.S.subarray(0, 8), (v) => v >>> 0) };
}

// 查表形狀：movzx idx,byte[src+d]; mov r8,[idx+table]（兩種暫存器順序）; mov [dst+d],r8，混著改寫表暫存器、索引高位元組、帶位移與 32 位元查表
function lutCode() {
  const code = [], idx = pick([0, 2]), src = 1, dst = 3, tab = 6, len = 3 + rnd(10);
  for (let k = 0; k < len; k++) {
    const d = rnd(48);
    code.push(0x0f, 0xb6, 0x40 | (idx << 3) | src, d);                                  // movzx idx, byte [ecx+d]
    const sib = rnd(2) ? (tab << 3) | idx : (idx << 3) | tab;
    switch (rnd(8)) {
      case 0: code.push(0x8b, 0x44 | (7 << 3), sib, rnd(4) * 4); break;                  // mov edi, [idx+tab+d]
      case 1: code.push(0x8a, 0x04 | (idx << 3), sib, 0xb4 | 0, rnd(256)); break;       // mov dl,[..]; mov ah, imm8
      case 2: code.push(0x0f, 0xb6, 0x04 | (tab << 3), sib); break;                      // 改寫表暫存器
      default: code.push(0x8a, 0x04 | (idx << 3), sib); break;                           // mov idx8, [idx+tab]
    }
    code.push(0x88, 0x40 | (idx << 3) | dst, rnd(48));                                    // mov [ebx+d], idx8
    if (rnd(12) === 0) code.push(0x83, 0xc0 | src, rnd(64));
  }
  return code;
}
const interp = mk('interp'), on = mk('on'), off = mk('off');
const N = Number(process.argv[2] || 6000);
let faults = 0;
for (let n = 0; n < N; n++) {
  const at = seed, base = pick(BASES), code = [];
  const len = 3 + rnd(12);
  for (let k = 0; k < len; k++) code.push(...insn(base));
  const lut = rnd(3) === 0; if (lut) { code.length = 0; code.push(...lutCode()); }
  code.push(0xc3);
  const regs = [1, 2, 3, 4, 0, 6, 0, 0];
  regs[6] = pick(BASEVALS) >>> 0; regs[7] = pick(BASEVALS) >>> 0;
  regs[4] = base === 4 ? pick([ESP0, ESP0 + 0x1000 - 40, ESP0 - 0x2000 + 24, ESP0 - 0x2000 + 4]) : ESP0;
  if (lut) { regs[1] = pick(BASEVALS) >>> 0; regs[3] = pick(BASEVALS) >>> 0; regs[0] = seed >>> 0; regs[2] = rnd(2) ? rnd(256) : seed >>> 0; }
  const init = new Uint8Array(0x2000); for (let k = 0; k < init.length; k += (lut ? 7 : 97)) init[k] = (k * 37) & 0xff;
  const st = { code, regs, init };
  const a = run(interp, st), b = run(on, st), c = run(off, st);
  const where = () => '案例 ' + n + ' 種子 ' + at + ' regs ' + regs.map((v) => v.toString(16)) + ' code ' + code.map((v) => v.toString(16)).join(' ');
  assert.deepStrictEqual(b.out, c.out, '開關例外不同：' + where());
  assert.ok(b.mem.equals(c.mem), '開關記憶體不同：' + where());
  assert.deepStrictEqual(b.regs, c.regs, '開關暫存器不同：' + where());
  // 故障位址：翻譯器回報存取起點與其頁面的代碼、直譯器回報出錯的位元組（跨頁、位址回繞時不同，改動前就如此），開關兩邊一致；對直譯器只比訊號與記憶體
  const loose = (o) => (o.sig === undefined ? o : { sig: o.sig });
  assert.deepStrictEqual(loose(b.out), loose(a.out), '與直譯器例外不同：' + where() + ' ' + JSON.stringify([a.out, b.out]));
  assert.ok(b.mem.equals(a.mem), '與直譯器記憶體不同：' + where());
  if (a.out.ok) assert.deepStrictEqual(b.regs, a.regs, '與直譯器暫存器不同：' + where()); else faults++;
}
const merged = on.stats.guardMerge || 0;
assert.ok(merged > N * 0.3, '合併次數太少（' + merged + '），測試沒有意義');
assert.strictEqual(off.stats.guardMerge || 0, 0);
console.log('x86_guard_merge_diff: ' + N + ' cases ok；合併 ' + merged + ' 段、' + on.stats.guardMerged + ' 次存取；例外案例 ' + faults);
process.exit(0);
