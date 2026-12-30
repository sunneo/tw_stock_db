'use strict';
const assert = require('assert');
const { allocGuard, commitJsRange, freeJsReserved } = require('./alloc_guard.js');
const base = { memBytes: 0x40000000, nextAlloc: 0x1400000, jsReserved: [] };
// 遊戲 bug 形狀：MEM_RESERVE-only 0x2000 / PAGE_READWRITE 0x4 -> JS 承接不進 create_view
let r = allocGuard({ ...base, base: 0, size: 0x2000, type: 0x2000, protect: 0x4 });
assert.strictEqual(r.action, 'js'); assert.strictEqual(r.base, 0x1400000);
// 指定位址 reserve
r = allocGuard({ ...base, base: 0x20000000, size: 0x1000, type: 0x2000, protect: 0x4 });
assert.strictEqual(r.action, 'js');
// 異常參數回錯誤碼不 trap
assert.strictEqual(allocGuard({ ...base, base: 0, size: 0, type: 0x2000, protect: 4 }).status, 0xC000000D);
assert.strictEqual(allocGuard({ ...base, base: 0, size: 0x1000, type: 0, protect: 4 }).action, 'error');
assert.strictEqual(allocGuard({ ...base, base: 0x1234, size: 0x1000, type: 0x2000, protect: 4 }).action, 'error');
// commit 已 JS reserve 區
r = allocGuard({ ...base, base: 0x20001000, size: 0x1000, type: 0x1000, protect: 4, jsReserved: [{ base: 0x20000000, size: 0x10000 }] });
assert.strictEqual(r.action, 'js');
// 一般 commit+reserve 走 unix
assert.strictEqual(allocGuard({ ...base, base: 0, size: 0x1000, type: 0x3000, protect: 4 }).action, 'unix');
r = allocGuard({ ...base, memBytes: 0x80400000, base: 0x7ffe0000, size: 0x1000, type: 0x3000, protect: 4 });
assert.strictEqual(r.action, 'js');
r = allocGuard({ ...base, base: 0, size: 0x1000, type: 0x2000 | 0x100000, protect: 4 });
assert.strictEqual(r.action, 'js');
// --- v913 崩潰回歸：重複 commit 已 commit 頁不得清零（zeroRanges 只含新頁） ---
{
  const jsReserved = [];
  // reserve 64KiB @0x60000000（JS 承接區）
  let g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved, base: 0, size: 0x10000, type: 0x2000, protect: 4 });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60000000); assert.deepStrictEqual(g.zeroRanges, []);
  jsReserved.push({ base: g.base, size: g.size, committed: g.committed });
  // 首次 commit 前 16KiB：全段新頁要清零
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.strictEqual(g.action, 'js'); assert.deepStrictEqual(g.zeroRanges, [[0x60000000, 0x4000]]);
  // 重複 commit 同段（heap segment 擴張/mss32 形狀）：zeroRanges 必須為空，活資料不被抹
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, []);
  // commit 擴到 32KiB：只清零新尾段
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, base: 0x60000000, size: 0x8000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, [[0x60004000, 0x4000]]);
  // DECOMMIT 後再 commit：視為新頁重新清零
  assert.strictEqual(freeJsReserved(jsReserved, 0x60000000, 0x4000, 0x4000), true);
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, [[0x60000000, 0x4000]]);
  // RELEASE 後追蹤移除：同址 commit 不再被 JS 誤攔截（unix 重用安全）
  assert.strictEqual(freeJsReserved(jsReserved, 0x60000000, 0, 0x8000), true);
  assert.strictEqual(jsReserved.length, 0);
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.strictEqual(g.action, 'unix');
  // 指定位址 reserve 與已映射模組重疊：CONFLICTING，不假裝成功
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: [], base: 0x21000000, size: 0x10000, type: 0x2000, protect: 4, mappedRanges: [{ base: 0x21000000, size: 0x56000 }] });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);
  // 高位址 commit+reserve 與 kernel32 偏好基址重疊：CONFLICTING，絕不清零 DLL
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: [], base: 0x7b800000, size: 0x1000, type: 0x3000, protect: 4, mappedRanges: [{ base: 0x7b800000, size: 0x100000 }] });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);
  // 高位址新 commit 後重複 commit：第二次 zeroRanges 空
  const hi = [];
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: hi, base: 0x7ffe0000, size: 0x1000, type: 0x3000, protect: 4, mappedRanges: [] });
  assert.deepStrictEqual(g.zeroRanges, [[0x7ffe0000, 0x1000]]);
  hi.push({ base: g.base, size: g.size, committed: g.committed });
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: hi, base: 0x7ffe0000, size: 0x1000, type: 0x3000, protect: 4, mappedRanges: [] });
  assert.deepStrictEqual(g.zeroRanges, []);
  // trap 降級路徑 commitJsRange：同語意
  const trap = [];
  assert.deepStrictEqual(commitJsRange(trap, 0x60000000, 0x2000, true), [[0x60000000, 0x2000]]);
  assert.deepStrictEqual(commitJsRange(trap, 0x60000000, 0x2000, true), []);
  // JS 承接區起點被模組佔用時 reserve 跳過重疊段
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: [], base: 0, size: 0x1000, type: 0x2000, protect: 4, mappedRanges: [{ base: 0x60000000, size: 0x56000 }] });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60060000);
}
console.log('alloc_guard.test.js OK 9+regression');
