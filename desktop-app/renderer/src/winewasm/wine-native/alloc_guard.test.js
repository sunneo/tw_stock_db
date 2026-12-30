'use strict';
const assert = require('assert');
const { allocGuard, commitJsRange, freeJsReserved, pickJsBase, addLiveRange, removeLiveRange } = require('./alloc_guard.js');
const base = { memBytes: 0x40000000, nextAlloc: 0x1400000, jsReserved: [], mappedRanges: [] };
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
  let g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved, mappedRanges: [], base: 0, size: 0x10000, type: 0x2000, protect: 4 });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60000000); assert.deepStrictEqual(g.zeroRanges, []);
  jsReserved.push({ base: g.base, size: g.size, committed: g.committed });
  // 首次 commit 前 16KiB：全段新頁要清零
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, mappedRanges: [], base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.strictEqual(g.action, 'js'); assert.deepStrictEqual(g.zeroRanges, [[0x60000000, 0x4000]]);
  // 重複 commit 同段（heap segment 擴張/mss32 形狀）：zeroRanges 必須為空，活資料不被抹
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, mappedRanges: [], base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, []);
  // commit 擴到 32KiB：只清零新尾段
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, mappedRanges: [], base: 0x60000000, size: 0x8000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, [[0x60004000, 0x4000]]);
  // DECOMMIT 後再 commit：視為新頁重新清零
  assert.strictEqual(freeJsReserved(jsReserved, 0x60000000, 0x4000, 0x4000), true);
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, mappedRanges: [], base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
  assert.deepStrictEqual(g.zeroRanges, [[0x60000000, 0x4000]]);
  // RELEASE 後追蹤移除：同址 commit 不再被 JS 誤攔截（unix 重用安全）
  assert.strictEqual(freeJsReserved(jsReserved, 0x60000000, 0, 0x8000), true);
  assert.strictEqual(jsReserved.length, 0);
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60010000, jsReserved, mappedRanges: [], base: 0x60000000, size: 0x4000, type: 0x1000, protect: 4 });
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
  assert.deepStrictEqual(commitJsRange(trap, 0x60000000, 0x2000, true, { mappedRanges: [], reserve: true }), [[0x60000000, 0x2000]]);
  assert.deepStrictEqual(commitJsRange(trap, 0x60000000, 0x2000, true, { mappedRanges: [], reserve: false }), []);
  // JS 承接區起點被模組佔用時 reserve 跳過重疊段
  g = allocGuard({ memBytes: 0x80400000, nextAlloc: 0x60000000, jsReserved: [], base: 0, size: 0x1000, type: 0x2000, protect: 4, mappedRanges: [{ base: 0x60000000, size: 0x56000 }] });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60060000);
}

// --- 三洞回歸：trap 首次 commit / 高位址非模組活區 / base=0 reserve mapped 未傳與 bump ---
{
  const M = 0x80400000;
  // 洞 1：trap commit+reserve 撞活映射（模組或非模組）-> null（CONFLICTING），不新建 entry、不清零
  const live = [{ base: 0x21000000, size: 0x56000 }, { base: 0x7a800000, size: 0x40000 }];
  let trap = [];
  assert.strictEqual(commitJsRange(trap, 0x21000000, 0x1000, true, { mappedRanges: live, reserve: true }), null);
  assert.strictEqual(trap.length, 0);
  assert.strictEqual(commitJsRange(trap, 0x7a804000, 0x1000, true, { mappedRanges: live, reserve: true }), null);
  assert.strictEqual(trap.length, 0);
  // 洞 1：trap commit-only 撞活區 -> 成功不清零、不收編（所有權仍在 unix）
  assert.deepStrictEqual(commitJsRange(trap, 0x21001000, 0x1000, true, { mappedRanges: live, reserve: false }), []);
  assert.strictEqual(trap.length, 0);
  // 洞 1：trap commit-only 無 entry 未撞已知活區 -> 不清零（所有權不確定），收編防之後誤清
  assert.deepStrictEqual(commitJsRange(trap, 0x61000000, 0x2000, true, { mappedRanges: live, reserve: false }), []);
  assert.deepStrictEqual(commitJsRange(trap, 0x61000000, 0x2000, true, { mappedRanges: live, reserve: true }), []);
  // 洞 1：trap mappedRanges 未傳 -> null，不盲目全段清零
  trap = [];
  assert.strictEqual(commitJsRange(trap, 0x62000000, 0x2000, true, { reserve: true }), null);
  assert.strictEqual(trap.length, 0);
  // 洞 1：trap reserve-only 撞活區 -> null；確定新區 reserve+commit 才全段清零
  assert.strictEqual(commitJsRange(trap, 0x21000000, 0x1000, false, { mappedRanges: live, reserve: true }), null);
  assert.deepStrictEqual(commitJsRange(trap, 0x63000000, 0x2000, true, { mappedRanges: live, reserve: true }), [[0x63000000, 0x2000]]);
  // 洞 1：commit 範圍與既有 JS entry 部分重疊但 base 在 entry 外 -> null，不建重疊 entry
  assert.strictEqual(commitJsRange(trap, 0x62ff0000, 0x20000, true, { mappedRanges: live, reserve: true }), null);
  // entry 內 commit 的 zeroRanges 扣掉 mapped 活區段
  const ent = [{ base: 0x64000000, size: 0x10000, committed: [] }];
  assert.deepStrictEqual(
    commitJsRange(ent, 0x64000000, 0x4000, true, { mappedRanges: [{ base: 0x64001000, size: 0x1000 }], reserve: false }),
    [[0x64000000, 0x1000], [0x64002000, 0x2000]]);

  // 洞 2：高位址 commit+reserve 撞非模組活映射（heap/section/KUSER 形狀）-> CONFLICTING 不清零
  let g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: [], base: 0x7a804000, size: 0x1000, type: 0x3000, protect: 4, mappedRanges: live });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: [], base: 0x7ffe0000, size: 0x1000, type: 0x3000, protect: 4, mappedRanges: [{ base: 0x7ffe0000, size: 0x1000 }] });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);
  // 洞 2：高位址 commit-only 無 entry（unix heap segment 形狀）-> 成功不清零、不收編
  const hiJs = [];
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: hiJs, base: 0x7a804000, size: 0x1000, type: 0x1000, protect: 4, mappedRanges: live });
  assert.strictEqual(g.action, 'js'); assert.deepStrictEqual(g.zeroRanges, []); assert.strictEqual(g.reserve, false);
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: hiJs, base: 0x7a804000, size: 0x1000, type: 0x1000, protect: 4, mappedRanges: [] });
  assert.deepStrictEqual(g.zeroRanges, []);
  // 洞 2：高位址 commit+reserve mapped 未傳 -> CONFLICTING，不全段清零
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: [], base: 0x7ffe0000, size: 0x1000, type: 0x3000, protect: 4 });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);

  // 洞 3：base=0 reserve mapped 未傳 -> CONFLICTING，不從 0x60000000 盲配
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: [], base: 0, size: 0x10000, type: 0x2000, protect: 4 });
  assert.strictEqual(g.action, 'error'); assert.strictEqual(g.status, 0xC0000018);
  // 洞 3：base=0 reserve 跳過非模組活區且 64KiB 對齊
  g = allocGuard({ memBytes: M, nextAlloc: 0x60001000, jsReserved: [], base: 0, size: 0x1000, type: 0x2000, protect: 4, mappedRanges: [{ base: 0x60000000, size: 0x12345 }] });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60020000);
  // 洞 3：nextAlloc 已 bump 到 0x7a804000（逼近 win32u）-> wrap 回 0x60000000 空洞，不配 system 區
  g = allocGuard({ memBytes: M, nextAlloc: 0x7a804000, jsReserved: [{ base: 0x60010000, size: 0x10000, committed: [] }], base: 0, size: 0x10000, type: 0x2000, protect: 4, mappedRanges: live, jsFloor: 0x60000000 });
  assert.strictEqual(g.action, 'js'); assert.strictEqual(g.base, 0x60000000); assert.ok(g.base + g.size <= 0x70000000);
  assert.strictEqual(pickJsBase(0x7a804000, 0x1000, [], live, M, 0x60000000), 0x60000000);
  // JS 區放不下的超大 reserve 交回 unix，不硬配越過 0x70000000
  g = allocGuard({ memBytes: M, nextAlloc: 0x60000000, jsReserved: [], base: 0, size: 0x20000000, type: 0x2000, protect: 4, mappedRanges: [], jsFloor: 0x60000000 });
  assert.strictEqual(g.action, 'unix');

  // 非模組活區追蹤：add 合併、remove 整筆/扣段
  const lr = [];
  addLiveRange(lr, 0x7a800000, 0x40000); addLiveRange(lr, 0x7a840000, 0x1000); addLiveRange(lr, 0x21000000, 0x1000);
  assert.deepStrictEqual(lr, [{ base: 0x21000000, size: 0x1000 }, { base: 0x7a800000, size: 0x41000 }]);
  removeLiveRange(lr, 0x7a810000, 0x1000);
  assert.deepStrictEqual(lr, [{ base: 0x21000000, size: 0x1000 }, { base: 0x7a800000, size: 0x10000 }, { base: 0x7a811000, size: 0x30000 }]);
  removeLiveRange(lr, 0x21000000, 0);
  assert.strictEqual(lr.length, 2);
}

console.log('alloc_guard.test.js OK 9+regression+three-holes');
