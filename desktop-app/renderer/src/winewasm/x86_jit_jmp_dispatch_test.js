'use strict';
// node x86_jit_jmp_dispatch_test.js：區塊多（二元樹分派）的迴圈以無條件 jmp 回頭時，必須留在模組內。
// 漏掉跳回分派的那一道時結果仍然正確，但每圈離開模組一次；所以同時比結果與進模組的次數。
const assert = require('assert'), X = require('./x86_subset.js'), J = require('./x86_jit.js'), W = require('./workloads.js');
const PROG = 0x1000, ESP0 = 0xf000, N = 5000;
const a = new W.Asm(PROG);
a.movi('eax', 0); a.movi('ecx', N);
a.label('TOP'); a.cmpri8('ecx', 0); a.jcc8(4, 'END');
for (let i = 0; i < 12; i++) { a.cmpri8('ecx', 7 * i + 3); a.jcc8(4, 'S' + i); a.addrr('eax', 'ecx'); a.label('S' + i); }
a.dec('ecx'); a.jcc8(-1, 'TOP'); a.label('END'); a.ret();
const bytes = a.finish().bytes;
const run = (jit) => {
  const cpu = new X.X86Cpu(Object.assign({ memBytes: 1 << 20 }, jit ? { jit: true, threshold: 1, jitFactory: J.makeFactory() } : {}));
  new Uint8Array(cpu.buf).set(bytes, PROG); cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true); cpu.run(PROG);
  return { eax: cpu.S[0] >>> 0, ecx: cpu.S[1] >>> 0, calls: cpu.stats.jitCalls | 0 };
};
const ref = run(false), got = run(true);
assert.strictEqual(got.eax, ref.eax); assert.strictEqual(got.ecx, ref.ecx); assert(got.calls > 0, '應有進模組');
assert(got.calls <= 5, '迴圈每圈都離開模組：進模組 ' + got.calls + ' 次（修正前 26 次、修正後 1 次）');
console.log('jmp_dispatch ok', got);
