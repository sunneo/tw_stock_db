// fucompp（DA E9）的差分測試：直譯器 vs. wasm 翻譯，比對 fnstsw 結果與 x87 堆疊深度；
// 翻譯版對一般有限值不應逃脫給直譯器。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, A = 0x2000, B = 0x2004, OUT = 0x2008, CW = 0x200c;
const mk = (jit) => {
  const opts = { memBytes: 1 << 20, jitThreshold: 1 };
  if (jit) opts.jitFactory = J.makeFactory();
  return new X.X86Cpu(opts);
};
const code = [
  0xd9, 0x2d, 0x0c, 0x20, 0, 0,   // fldcw [CW]
  0xd9, 0x05, 0x00, 0x20, 0, 0,   // fld dword [A]
  0xd9, 0x05, 0x04, 0x20, 0, 0,   // fld dword [B]
  0xda, 0xe9,                     // fucompp
  0xdf, 0xe0,                     // fnstsw ax
  0xa3, 0x08, 0x20, 0, 0,         // mov [OUT], eax
  0xc3,
];
function runOnce(cpu, a, b, cw) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear();
  new Uint8Array(cpu.buf, PROG, code.length).set(code);
  cpu.S.fill(0); cpu.fpu = null; cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint32(A, a, true); cpu.dv.setUint32(B, b, true); cpu.dv.setUint16(CW, cw, true);
  if (cpu === jit) { cpu.badEips && cpu.badEips.clear(); cpu.tryCompile(PROG); }
  cpu.run(PROG);
  return { sw: cpu.dv.getUint16(OUT, true), top: (cpu.fpu.sw >> 11) & 7 };
}
const interp = mk(false), jit = mk(true);
const f32 = (v) => new Uint32Array(Float32Array.of(v).buffer)[0];
const vals = [0, -0, 1, -1, 1.5, 2.25, 1e-3, 1e30, -1e30].map(f32)
  .concat([0x7f800000, 0xff800000, 0x7fc00000, 0x00000001]);   // ±Inf、靜默非數值、次常態
let n = 0;
for (const cw of [0x027f, 0x023f, 0x007f, 0x037f, 0x0e3f]) for (const a of vals) for (const b of vals) {
  const x = runOnce(interp, a, b, cw), y = runOnce(jit, a, b, cw);
  assert.deepStrictEqual(y, x, 'a=' + a.toString(16) + ' b=' + b.toString(16) + ' cw=' + cw.toString(16));
  n++;
}
const esc = [...(jit.escInfo || new Map()).values()].filter((r) => /unknown op/.test(r.reason) && /b=da/.test(r.desc));
assert.strictEqual(esc.length, 0, 'fucompp 仍以未知指令逃脫');
console.log('x87_fucompp_diff: ' + n + ' cases, interp == jit; compiled ' + jit.stats.compiled);
