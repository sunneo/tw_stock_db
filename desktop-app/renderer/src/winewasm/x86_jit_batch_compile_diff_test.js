// §2.560 batch compile 差分測試：opt-in cpu.batchCompile 湊批合併 Module（§2.558），
// 預設關零行為差；batch 開全狀態＋記憶體＝直譯，佇列 defer 續直譯、批滿/尾批 flush、
// SMC 佇列期間改碼丟棄後單獨編譯。
// node renderer/src/winewasm/x86_jit_batch_compile_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
// main: mov ecx,200; L: call F0..F7; dec ecx; jne L; ret
// Fi: add eax,i+1; xor edx,edx; add edx,eax; mov [0x3000+i*4],edx; ret
function program() {
  const b = [], fixups = [];
  const at = () => PROG + b.length;
  b.push(0xb9, 200, 0, 0, 0);                       // mov ecx,200
  const L = at();
  for (let i = 0; i < 8; i++) { b.push(0xe8, 0, 0, 0, 0); fixups.push(b.length - 4); }
  b.push(0x49);                                     // dec ecx
  b.push(0x75, (L - (at() + 2)) & 0xff);            // jne L
  b.push(0xc3);                                     // ret
  for (let i = 0; i < 8; i++) {
    const F = at(), rel = F - (PROG + fixups[i] + 4);
    b[fixups[i]] = rel & 0xff; b[fixups[i] + 1] = (rel >> 8) & 0xff;
    b[fixups[i] + 2] = (rel >> 16) & 0xff; b[fixups[i] + 3] = (rel >> 24) & 0xff;
    b.push(0x83, 0xc0, i + 1);                      // add eax,i+1
    b.push(0x31, 0xd2);                             // xor edx,edx
    b.push(0x01, 0xc2);                             // add edx,eax
    const addr = 0x3000 + i * 4;
    b.push(0x89, 0x15, addr & 0xff, (addr >> 8) & 0xff, 0, 0);  // mov [addr],edx
    b.push(0xc3);                                   // ret
  }
  return new Uint8Array(b);
}
const bytes = program();
function run(mode, eax0, tweak) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: mode === 'batchChain', jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode.startsWith('batch')) { cpu.batchCompile = 1; cpu.batchSize = 4; cpu.batchDeferDelta = 2; }
  if (tweak) tweak(cpu);
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[0] = eax0; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
for (const eax0 of [0, 7, -1000]) {
  const ai = run('interp', eax0);
  for (const mode of ['off', 'batch', 'batchChain']) {
    const cpu = run(mode, eax0);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), mode + ' eax0=' + eax0 + ' 狀態＝直譯');
    assert.strictEqual(cpu.S[18], ai.S[18], mode + ' PF 一致');
    for (let i = 0; i < 8; i++)
      assert.strictEqual(cpu.dv.getUint32(0x3000 + i * 4, true), ai.dv.getUint32(0x3000 + i * 4, true), mode + ' 記憶體[' + i + ']一致');
    if (mode === 'off') {
      assert.ok(!cpu._batchQ && !cpu.stats.batchQueued, '預設關不得建佇列');
    } else {
      assert.ok(cpu.stats.batchQueued >= 4, mode + ' 有入佇列 ' + cpu.stats.batchQueued);
      assert.ok(cpu.stats.batchMerged >= 4, mode + ' 有合併發佈 ' + cpu.stats.batchMerged);
      assert.ok(!cpu.stats.batchFallback, mode + ' 不應 fallback');
      if (eax0 === 0) console.log(mode, 'queued', cpu.stats.batchQueued, 'flushes', cpu.stats.batchFlushes,
        'merged', cpu.stats.batchMerged, 'dropped', cpu.stats.batchDropped || 0,
        'pending', cpu._batchQ.size, 'compiled', cpu.stats.compiled, 'jitCalls', cpu.stats.jitCalls);
    }
  }
}
// 尾批防餓死：batchSize 很大、佇列只有少數 entry，靠重試次數 flush
{
  const ai = run('interp', 3);
  const cpu = run('batch', 3, (c) => { c.batchSize = 1000; c.batchMinFlush = 1000; c.batchMaxRetries = 3; });
  assert.strictEqual(cpu.S[0], ai.S[0], '尾批 flush 結果＝直譯');
  assert.ok(cpu.stats.batchMerged >= 1, '尾批靠重試 flush 發佈 ' + cpu.stats.batchMerged);
  console.log('tail flush merged', cpu.stats.batchMerged, 'pending', cpu._batchQ.size);
}
// SMC：佇列期間改碼，flush 丟棄舊 entry 並單獨編譯新 bytes
{
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 100000, jitFactory: J.makeFactory() });
  cpu.batchCompile = 1; cpu.batchSize = 1000; cpu.batchMinFlush = 1;
  const mem = new Uint8Array(cpu.buf);
  mem.set([0xb8, 1, 0, 0, 0, 0xc3], PROG);          // mov eax,1; ret
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  const factory = J.makeFactory();
  assert.throws(() => factory(cpu, PROG), (e) => !!e.jitDefer, '首呼入佇列 defer');
  assert.strictEqual(cpu._batchQ.size, 1, '佇列 1 entry');
  mem[PROG + 1] = 42;                                // patch imm：mov eax,42
  const fn = factory(cpu, PROG);                     // 重試 flush：hash 不符丟棄→單獨編譯
  assert.ok(fn && typeof fn === 'function', '丟棄後單獨編譯回 fn');
  assert.strictEqual(cpu.stats.batchDropped, 1, 'batchDropped=1');
  cpu.blocks.set(PROG, fn);
  cpu.S[0] = 0; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  assert.strictEqual(cpu.S[0], 42, '執行新 bytes（eax=42）');
  console.log('smc drop ok, dropped', cpu.stats.batchDropped);
}
console.log('batch compile diff test OK');
