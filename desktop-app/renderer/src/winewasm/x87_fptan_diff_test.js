// fptan 翻譯內嵌：直譯器 vs. wasm 翻譯，倒出狀態字與堆疊兩格逐位元比對（音訊解碼器的內層迴圈常用）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0x40000, D = 0x2000, OUT = 0x2100;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), jit = mk(true);
const at = (a) => [a & 0xff, (a >> 8) & 0xff, 0, 0];
const m = (b, reg, a) => [b, (reg << 3) | 5].concat(at(a));
// fldcw; fld a; fld b; fptan; fnstsw ax; 倒出 1.0 與 tan
const code = [].concat(m(0xd9, 5, D), m(0xd9, 0, D + 4), m(0xd9, 0, D + 8), [0xd9, 0xf2], [0xdf, 0xe0, 0xa3], at(OUT), m(0xdb, 7, OUT + 16), m(0xdb, 7, OUT + 32), [0xc3]);
const f32 = (v) => new Uint32Array(Float32Array.of(v).buffer)[0];
let seed = 99; const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const vals = [0, -0, 1, -1, 0.5, 0.7853981, 1.5707964, 3.1415927, 100, -1000.5, 1e-3, 1e-30, 8191, 8193, 1e30].map(f32).concat([0x7f800000, 0xff800000, 0x7fc00000]);
for (let i = 0; i < 1500; i++) vals.push(f32((rnd() / 2 ** 32 - 0.5) * (i % 3 === 0 ? 4 : i % 3 === 1 ? 100 : 6000)));
function runOnce(cpu, a, cw) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, code.length).set(code); new Uint8Array(cpu.buf, OUT, 64).fill(0xcc);
  cpu.S.fill(0); cpu.fpu = null; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint16(D, cw, true); cpu.dv.setUint32(D + 4, f32(2.5), true); cpu.dv.setUint32(D + 8, a, true);
  if (cpu === jit) cpu.tryCompile(PROG);
  cpu.run(PROG);
  return Array.from(new Uint8Array(cpu.buf, OUT, 64));
}
let n = 0;
for (const cw of [0x027f, 0x007f, 0x037f, 0x0e7f, 0x067f, 0x0a3f]) for (const a of vals) {
  assert.deepStrictEqual(runOnce(jit, a, cw), runOnce(interp, a, cw), 'a=' + a.toString(16) + ' cw=' + cw.toString(16)); n++;
}
assert.strictEqual(jit.stats.failed.length, 0, '區塊翻譯失敗');
if (jit.escInfo) jit.escInfo.clear();
for (const v of [0.3, 1.2, -2.5, 77.7]) runOnce(jit, f32(v), 0x027f);
const hit = [...(jit.escInfo || new Map()).values()].filter((r) => r.hits && !/b=d9 reg=5 .*mem/.test(r.desc));
assert.deepStrictEqual(hit.map((r) => r.desc), [], '一般值的 fptan 仍退回直譯');
console.log('x87_fptan_diff: ' + n + ' cases, interp == jit');
