// §2.286 tiered 功能本體差分測試：大複合區塊 baseline（entry-only 小模組）先離開
// 直譯器、hits 到 deferThreshold 換 optimizing 全複合；預設關＝§2.275 defer 原行為。
// 直譯 vs JIT 預設關 vs JIT jitEnable=tiered 全狀態一致。
// node renderer/src/winewasm/x86_jit_tiered_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20, NCALL = 60, NADD = 16;
// main: mov ecx,NCALL; L: call [0x2000]（indirect，F 不併入 main 複合、
// 每次經分派器進 F）; dec ecx; jne L; ret
// F: (add eax,1; cmp eax,0; je +0) x NADD; ret   -- 多 block 大複合（>=deferInstr）
function program() {
  const main = [0xb9, NCALL, 0, 0, 0];                 // mov ecx,NCALL
  main.push(0xff, 0x15, 0x00, 0x20, 0x00, 0x00);       // L: call dword [0x2000]
  main.push(0x49);                                     // dec ecx
  main.push(0x75, 0xf7);                               // jne L
  main.push(0xc3);                                     // ret
  const fBody = [];
  for (let i = 0; i < NADD; i++) fBody.push(0x83, 0xc0, 0x01, 0x83, 0xf8, 0x00, 0x74, 0x00);
  fBody.push(0xc3);                                    // ret
  const fAddr = PROG + main.length;
  return { bytes: new Uint8Array([...main, ...fBody]), fAddr };
}
const { bytes, fAddr } = program();
function run(mode) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 2, deferInstr: 20, deferThreshold: 10, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'tiered') cpu.jitEnable = 'tiered';
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.dv.setUint32(0x2000, fAddr, true);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
const ai = run('interp');
assert.strictEqual(ai.S[0], NCALL * NADD, '直譯 eax');
for (const mode of ['off', 'tiered']) {
  const cpu = run(mode);
  assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), mode + ' 狀態＝直譯');
  assert.strictEqual(cpu.S[18], ai.S[18], mode + ' PF 一致');
  const fn = cpu.blocks.get(fAddr);
  assert.ok(fn && fn.ninstr >= 40, mode + ' 最終 F 為全複合 ninstr=' + (fn && fn.ninstr));
  assert.ok(!fn.tierBaseline, mode + ' 最終非 baseline');
  if (mode === 'off') {
    assert.ok(!cpu.stats.jitBfs, '預設關不得建立 jitBfs');
    assert.ok((cpu.stats.deferred || 0) >= 1, '預設關走 §2.275 defer');
    assert.ok(!cpu.stats.tierUpgrades, '預設關無 tier 升級');
  } else {
    const c = cpu.stats.jitBfs && cpu.stats.jitBfs.tiered;
    assert.ok(c && c.baseline >= 1 && c.optimizing >= 1, 'tiered baseline/optimizing counters ' + JSON.stringify(c));
    assert.ok(c.baselineBytes / c.baseline < c.optimizingBytes / c.optimizing, '平均 baseline bytes < optimizing bytes');
    assert.ok((cpu.stats.tierUpgrades || 0) >= 1, '分派器升級次數');
    console.log('tiered counters', JSON.stringify(c), 'upgrades', cpu.stats.tierUpgrades,
      'compiled', cpu.stats.compiled, 'interp', cpu.stats.interp);
  }
}
console.log('x86_jit_tiered_diff_test: ok');
