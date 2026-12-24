// lstrcmpiA／lstrcmpA 快速路徑單元測試：判定規則、stdcall 堆疊清理、拒絕時照常執行原函式。
// 與真 Wine 的逐筆對照另用 wine-native/tools/strcmp-diff（客體程式在開／關快速路徑各跑一次）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const ENTRY = 0x10000, A = 0x20000, B = 0x21000, ESP = 0x80000, TEB = 0x30000;
function call(a, b, lcid) {
  const cpu = new X.X86Cpu({ memBytes: 1 << 20 });
  const u8 = new Uint8Array(cpu.buf);
  u8.set([0xb8, 0x77, 0, 0, 0, 0xc2, 8, 0], ENTRY);   // 原函式替身：mov eax,0x77; ret 8
  u8.set(Buffer.from(a + '\0', 'latin1'), A); u8.set(Buffer.from(b + '\0', 'latin1'), B);
  cpu.S[20] = TEB; cpu.dv.setUint32(TEB + 0xc4, lcid === undefined ? 0x404 : lcid, true);
  const acc = X.installStringCompare(cpu, ENTRY);
  cpu.S[4] = ESP; cpu.dv.setUint32(ESP, X.HALT, true); cpu.dv.setUint32(ESP + 4, A, true); cpu.dv.setUint32(ESP + 8, B, true);
  cpu.run(ENTRY);
  return { r: cpu.S[0] | 0, esp: cpu.S[4] >>> 0, hit: acc.stats.hits.lstrcmpiA };
}
const cases = [
  ['', '', 0], ['abc', 'ABC', 0], ['Magic_01.x', 'magic_01.X', 0], ['a-b', 'A-B', 0],
  ['abc', 'abd', -1], ['abd', 'ABC', 1], ['a1', 'a2', -1], ['a9', 'aa', -1], ['Z', 'a', 1],
  ['abc', 'abcd', -1], ['abcd', 'abc', 1], ['', 'a', -1], ['x-ab', 'x-ac', -1], ['File.abc', 'file.abd', -1],
  // 不能確定：交回原函式
  ['ab-c', 'abc', null], ["ab'c", 'abd', null], ['a_b', 'a.b', null], ['ab', 'ab-', null], ['a.', 'a', null],
  ['\xa4\xa4', '\xa4\xa4', null], ['a\x81', 'a\x81', null],
];
let n = 0;
for (const [a, b, want] of cases) {
  const g = call(a, b); n++;
  assert.strictEqual(g.esp, ESP + 12, a + '|' + b + ' esp');
  if (want === null) { assert.strictEqual(g.r, 0x77, a + '|' + b + ' should decline'); assert.strictEqual(g.hit, 0); }
  else { assert.strictEqual(g.r, want, JSON.stringify([a, b, g.r, want])); assert.strictEqual(g.hit, 1); }
}
assert.strictEqual(call('a', 'b', 0x41f).r, 0x77, 'tr-TR declines');
assert.strictEqual(call('a', 'b', 0x409).r, -1);
// lstrcmpA：分大小寫，只差大小寫時小寫較小；主要權重（字母序）優先於大小寫。
for (const [a, b, want] of [['abc', 'abc', 0], ['abc', 'ABC', -1], ['ABC', 'abc', 1], ['aB', 'Ab', -1], ['Abc', 'abd', -1], ['a-b', 'A-b', -1], ['ab-c', 'abc', null]]) {
  const cpu = new X.X86Cpu({ memBytes: 1 << 20 }), u8 = new Uint8Array(cpu.buf);
  u8.set([0xb8, 0x77, 0, 0, 0, 0xc2, 8, 0], ENTRY);
  u8.set(Buffer.from(a + '\0', 'latin1'), A); u8.set(Buffer.from(b + '\0', 'latin1'), B);
  cpu.S[20] = TEB; cpu.dv.setUint32(TEB + 0xc4, 0x404, true);
  X.installStringCompare(cpu, ENTRY, 'lstrcmpA');
  cpu.S[4] = ESP; cpu.dv.setUint32(ESP, X.HALT, true); cpu.dv.setUint32(ESP + 4, A, true); cpu.dv.setUint32(ESP + 8, B, true);
  cpu.run(ENTRY);
  assert.strictEqual(cpu.S[0] | 0, want === null ? 0x77 : want, JSON.stringify(['lstrcmpA', a, b, cpu.S[0] | 0, want]));
  n++;
}
console.log('strcmp accel ok:', n + 2, 'cases');
