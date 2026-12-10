// VMA 區間表的單元測試：NOREPLACE 重疊／不重疊、FIXED 覆蓋與切割、munmap 切割、
// top-down 選址、超出上限（找不到空洞）、mprotect 範圍檢查。
// 用法：node vma_test.js
'use strict';
const assert = require('assert');
const { VmaTable } = require('./vma.js');

const PAGE = 4096;
let n = 0;
const ok = () => { n++; };

{ // overlaps：相接不算重疊；真的交疊才算
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  assert.strictEqual(t.overlaps(0x10000, 0x20000), false); ok();   // 剛好相接（前）
  assert.strictEqual(t.overlaps(0x30000, 0x40000), false); ok();   // 剛好相接（後）
  assert.strictEqual(t.overlaps(0x1f000, 0x21000), true); ok();    // 左側交疊
  assert.strictEqual(t.overlaps(0x25000, 0x26000), true); ok();    // 完全包含
  assert.strictEqual(t.overlaps(0x2f000, 0x31000), true); ok();    // 右側交疊
  assert.strictEqual(t.overlaps(0x28000, 0x28001), true); ok();
}
{ // MAP_FIXED_NOREPLACE 語意：只有真的重疊才拒絕
  const t = new VmaTable(0x10000, 0x200000);
  t.insert(0x40000, 0x80000);
  assert.strictEqual(t.overlaps(0x80000, 0x90000), false); ok();   // 相接可放
  assert.strictEqual(t.overlaps(0x70000, 0x90000), true); ok();    // 重疊應拒絕（EEXIST）
}
{ // insert 排序與 findTopDown 由高往低
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x80000, 0x90000);
  t.insert(0x20000, 0x30000);
  t.insert(0x50000, 0x60000);
  assert.deepStrictEqual(t.iv.map((v) => v.s), [0x20000, 0x50000, 0x80000]); ok();
  assert.strictEqual(t.findTopDown(PAGE), 0xff000); ok();   // 最高空洞是 [0x90000, 0x100000)，頂一頁 → 0xff000
}
{ // findTopDown：空洞不夠大就跳過；最高的足夠空洞
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.insert(0x40000, 0x100000 - PAGE);   // 只剩頂端一頁
  assert.strictEqual(t.findTopDown(PAGE), 0xff000); ok();   // 頂端剩一頁，放得下一頁
}
{ // findTopDown 的確定值：兩個空洞，取較高的
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.insert(0x60000, 0x70000);
  // 高空洞：[0x70000, 0x100000)，夠放 0x20000 → 起點 0xe0000
  assert.strictEqual(t.findTopDown(0x20000), 0xe0000); ok();
  assert.strictEqual(t.findTopDown(0x90000), 0x70000); ok();   // [0x70000,0x100000) 恰好放得下 0x90000
  assert.strictEqual(t.findTopDown(0x30000), 0xd0000); ok();    // 高空洞放得下 0x30000，起點 0xd0000
}
{ // findTopDown：完全沒有佔用時從上限往下
  const t = new VmaTable(0x10000, 0x100000);
  assert.strictEqual(t.findTopDown(0x10000), 0xf0000); ok();
  assert.strictEqual(t.findTopDown(0xf0000), 0x10000); ok();   // 整個範圍恰好放得下
}
{ // unmap：切割中間，左右殘段保留
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x60000);
  t.unmap(0x30000, 0x40000);
  assert.deepStrictEqual(t.iv, [{ s: 0x20000, e: 0x30000 }, { s: 0x40000, e: 0x60000 }]); ok();
  assert.strictEqual(t.overlaps(0x30000, 0x40000), false); ok();
}
{ // unmap：跨越多個區間、含部分覆蓋
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.insert(0x40000, 0x50000);
  t.insert(0x60000, 0x70000);
  t.unmap(0x28000, 0x64000);
  assert.deepStrictEqual(t.iv, [{ s: 0x20000, e: 0x28000 }, { s: 0x64000, e: 0x70000 }]); ok();
}
{ // unmap：整段覆蓋就移除；不相交則不變
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.unmap(0x10000, 0x90000);
  assert.deepStrictEqual(t.iv, []); ok();
  t.insert(0x20000, 0x30000);
  t.unmap(0x40000, 0x50000);
  assert.deepStrictEqual(t.iv, [{ s: 0x20000, e: 0x30000 }]); ok();
}
{ // MAP_FIXED 覆蓋：先 unmap 再 insert，舊區間被切割
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x60000);
  t.unmap(0x30000, 0x40000);
  t.insert(0x30000, 0x40000);
  assert.deepStrictEqual(t.iv, [{ s: 0x20000, e: 0x30000 }, { s: 0x30000, e: 0x40000 }, { s: 0x40000, e: 0x60000 }]); ok();
}
{ // mprotect 範圍檢查：整段都要有映射
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.insert(0x30000, 0x40000);                       // 相接的兩段
  assert.strictEqual(t.coveredFully(0x20000, 0x40000), true); ok();
  assert.strictEqual(t.coveredFully(0x20000, 0x50000), false); ok();   // 尾端有洞
  assert.strictEqual(t.coveredFully(0x10000, 0x20000), false); ok();   // 前面沒映射
}
{ // clone 互相獨立
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  const c = t.clone();
  c.unmap(0x20000, 0x30000);
  assert.strictEqual(t.overlaps(0x20000, 0x21000), true); ok();    // 原表不受影響
  assert.strictEqual(c.overlaps(0x20000, 0x21000), false); ok();
}
{ // 超出上限：長度大於整個範圍回 -1
  const t = new VmaTable(0x10000, 0x20000);
  assert.strictEqual(t.findTopDown(0x20000), -1); ok();
  assert.strictEqual(t.findTopDown(0x10000), 0x10000); ok();
}
{ // usedBytes
  const t = new VmaTable(0x10000, 0x100000);
  t.insert(0x20000, 0x30000);
  t.insert(0x40000, 0x42000);
  assert.strictEqual(t.usedBytes(), 0x10000 + 0x2000); ok();
}
console.log('vma: ' + n + ' assertions passed (overlaps, NOREPLACE, insert/sort, findTopDown, unmap split, MAP_FIXED cover, mprotect range, clone, ENOMEM case)');
