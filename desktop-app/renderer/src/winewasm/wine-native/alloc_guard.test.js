'use strict';
const assert = require('assert');
const { allocGuard } = require('./alloc_guard.js');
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
console.log('alloc_guard.test.js OK 9');
