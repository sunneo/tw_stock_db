// 超越函數與堆疊指令的翻譯內嵌：直譯器 vs. wasm 翻譯，倒出狀態字與堆疊兩格逐位元比對（音訊解碼器的內層迴圈常用）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0x40000, D = 0x2000, OUT = 0x2100;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), MODE = process.argv[2] || '';
const jit = (() => { const o = { memBytes: 1 << 20, jitThreshold: 1, jitFactory: J.makeFactory() }; if (MODE) o.jitEnable = MODE; return new X.X86Cpu(o); })();
const at = (a) => [a & 0xff, (a >> 8) & 0xff, 0, 0];
const m = (b, reg, a) => [b, (reg << 3) | 5].concat(at(a));
// fldcw; fld a; fld b; 指令; fnstsw ax; 倒出堆疊三格
const OPS = { fptan: [0xd9, 0xf2], f2xm1: [0xd9, 0xf0], fyl2x: [0xd9, 0xf1], fyl2xp1: [0xd9, 0xf9], fpatan: [0xd9, 0xf3], fsincos: [0xd9, 0xfb],
  fincstp: [0xd9, 0xf7], fdecstp: [0xd9, 0xf6], 'ffree st1': [0xdd, 0xc1], 'ffreep st1': [0xdf, 0xc1], fnclex: [0xdb, 0xe2],
  '連續：fyl2x;fsincos;fpatan;f2xm1': [0xd9, 0xf1, 0xd9, 0xfb, 0xd9, 0xf3, 0xd9, 0xf0], '連續：fsincos;fxch;fdecstp;fincstp;ffreep': [0xd9, 0xfb, 0xd9, 0xc9, 0xd9, 0xf6, 0xd9, 0xf7, 0xdf, 0xc1] };
let code, fa = 2.5;
const program = (op) => [].concat(m(0xd9, 5, D), m(0xd9, 0, D + 4), m(0xd9, 0, D + 8), op, [0xdf, 0xe0, 0xa3], at(OUT), m(0xdb, 7, OUT + 16), m(0xdb, 7, OUT + 32), m(0xdb, 7, OUT + 48), [0xc3]);
const f32 = (v) => new Uint32Array(Float32Array.of(v).buffer)[0];
let seed = 99; const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const vals = [0, -0, 1, -1, 0.5, 0.7853981, 1.5707964, 3.1415927, 100, -1000.5, 1e-3, 1e-30, 8191, 8193, 1e30].map(f32).concat([0x7f800000, 0xff800000, 0x7fc00000]);
for (let i = 0; i < 250; i++) vals.push(f32((rnd() / 2 ** 32 - 0.5) * (i % 3 === 0 ? 4 : i % 3 === 1 ? 100 : 6000)));
function runOnce(cpu, a, cw) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, code.length).set(code); new Uint8Array(cpu.buf, OUT, 64).fill(0xcc);
  cpu.S.fill(0); cpu.fpu = null; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint16(D, cw, true); cpu.dv.setUint32(D + 4, f32(fa), true); cpu.dv.setUint32(D + 8, a, true);
  if (cpu === jit) cpu.tryCompile(PROG);
  cpu.run(PROG);
  return Array.from(new Uint8Array(cpu.buf, OUT, 64));
}
let n = 0;
for (const [name, op] of Object.entries(OPS)) {
  code = program(op);
  for (const cw of [0x027f, 0x007f, 0x037f, 0x0e7f, 0x067f, 0x0a3f]) for (let k = 0; k < vals.length; k++) {
    const a = vals[k]; fa = [2.5, -3.25, 0.125, 7.75, 1][k % 5];
    assert.deepStrictEqual(runOnce(jit, a, cw), runOnce(interp, a, cw), name + ' a=' + fa + ' b=' + a.toString(16) + ' cw=' + cw.toString(16)); n++;
  }
  assert.strictEqual(jit.stats.failed.length, 0, name + ' 區塊翻譯失敗');
}
// 一般值必須真的走內嵌翻譯
const escaped = [];
for (const [name, op] of Object.entries(OPS)) {
  code = program(op); if (jit.escInfo) jit.escInfo.clear(); fa = name === 'fyl2x' ? 3.3 : 1.7; runOnce(jit, f32(name === 'fyl2xp1' ? 0.1 : name === 'f2xm1' ? 0.3 : 0.7), 0x027f);
  const hit = [...(jit.escInfo || new Map()).values()].filter((r) => r.hits && !/b=d9 reg=5 .*mem/.test(r.desc) && !/b=db reg=7 .*mem/.test(r.desc));   // 倒出空格的 fstp 本來就走直譯
  if (hit.length) escaped.push(name + '（' + hit.map((r) => r.desc).join('／') + '）');
}
console.log('x87_math_diff' + (MODE ? '(' + MODE + ')' : '') + ': ' + n + ' cases, interp == jit' + (escaped.length ? '；一般值仍退回直譯：' + escaped.join('、') : '；一般值全部內嵌'));
