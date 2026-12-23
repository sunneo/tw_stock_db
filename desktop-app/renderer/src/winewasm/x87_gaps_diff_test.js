// 翻譯器補齊的 x87 指令差分測試：直譯器 vs. wasm 翻譯。每個案例最後用 fnstsw 與 fstp tbyte 把
// 狀態字與堆疊內容倒進記憶體，兩邊須逐位元相同；翻譯版不得以「未知指令」逃脫。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, D = 0x2000, OUT = 0x2100;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), jit = mk(true);
const at = (a) => [a & 0xff, (a >> 8) & 0xff, 0, 0];
const m = (b, reg, a) => [b, (reg << 3) | 5].concat(at(a));
const PRE = [].concat(m(0xd9, 5, D), m(0xd9, 0, D + 4), m(0xd9, 0, D + 8));   // fldcw; fld a; fld b
const dump = [].concat([0xdf, 0xe0, 0xa3], at(OUT), m(0xdb, 7, OUT + 16), m(0xdb, 7, OUT + 32));   // fnstsw ax; 倒出兩格

// 名稱、指令、倒出前堆疊上要有幾格
const OPS = [
  ['fild m16', m(0xdf, 0, D + 16)], ['fist m16', m(0xdf, 2, OUT + 4)], ['fistp m16', m(0xdf, 3, OUT + 4).concat([0xd9, 0xe8])],
  ['fisttp m16', m(0xdf, 1, OUT + 4).concat([0xd9, 0xe8])],
  ['fldl2t', [0xd9, 0xe9]], ['fldl2e', [0xd9, 0xea]], ['fldpi', [0xd9, 0xeb]], ['fldlg2', [0xd9, 0xec]], ['fldln2', [0xd9, 0xed]],
  ['fldpi;fmul', [0xd9, 0xeb, 0xd8, 0xc9]], ['fldln2;faddp', [0xd9, 0xed, 0xde, 0xc1, 0xd9, 0xe8]],
  ['fucompp', [0xda, 0xe9, 0xd9, 0xe8, 0xd9, 0xe8]],
];
const f32 = (v) => new Uint32Array(Float32Array.of(v).buffer)[0];
const vals = [0, -0, 1, -1.5, 2.5, 100.49, -32767.6, 32767.4, 32767.9, 40000, -70000, 1e-3, 1e30].map(f32)
  .concat([0x7f800000, 0xff800000, 0x7fc00000]);
const cws = [0x027f, 0x023f, 0x007f, 0x037f, 0x0e7f, 0x067f, 0x0a3f];
const ints = [0, 1, -1, 32767, -32768, 1234];

function runOnce(cpu, code, a, b, cw, k) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, code.length).set(code);
  new Uint8Array(cpu.buf, OUT, 64).fill(0xcc);
  cpu.S.fill(0); cpu.fpu = null; cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint16(D, cw, true); cpu.dv.setUint32(D + 4, a, true); cpu.dv.setUint32(D + 8, b, true); cpu.dv.setInt16(D + 16, k, true);
  if (cpu === jit) cpu.tryCompile(PROG);
  cpu.run(PROG);
  return Array.from(new Uint8Array(cpu.buf, OUT, 64));
}
let n = 0;
for (const [name, op] of OPS) {
  const code = PRE.concat(op, dump, [0xc3]);
  for (const cw of cws) for (let ia = 0; ia < vals.length; ia++) for (const ib of [0, 3, 7, (ia + 5) % vals.length]) {
    const a = vals[ia], b = vals[ib], k = ints[(ia + ib) % ints.length];
    const x = runOnce(interp, code, a, b, cw, k), y = runOnce(jit, code, a, b, cw, k);
    assert.deepStrictEqual(y, x, name + ' a=' + a.toString(16) + ' b=' + b.toString(16) + ' cw=' + cw.toString(16) + ' k=' + k);
    n++;
  }
  const unk = [...(jit.escInfo || new Map()).values()].filter((r) => /unknown op/.test(r.reason));
  assert.strictEqual(unk.length, 0, name + ' 仍以未知指令逃脫：' + JSON.stringify(unk.map((r) => r.desc)));
  assert.strictEqual(jit.stats.failed.length, 0, name + ' 區塊翻譯失敗：' + JSON.stringify(jit.stats.failed.slice(0, 2)));
}
console.log('x87_gaps_diff: ' + n + ' cases, interp == jit; compiled ' + jit.stats.compiled);
