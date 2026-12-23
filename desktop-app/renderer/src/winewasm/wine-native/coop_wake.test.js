'use strict';
// 協作執行緒結束時的合成喚醒：只有正在等該 thread handle 的主執行緒會收到。
const assert = require('assert');
const { UnixHost } = require('./unix_host.js');

const codes = { select: 29, new_thread: 2, close_handle: 21 };
const make = () => Object.assign(Object.create(UnixHost.prototype), { codes, mainWaitQ: { buf: [] } });
const header = (set) => { const b = Buffer.alloc(64); set(b); return b; };
const select = (u, handles, status = 0x103, cookie = 0x7edb8) => {
  const op = Buffer.alloc(4 + 4 * handles.length); op.writeUInt32LE(1, 0);
  handles.forEach((h, i) => op.writeUInt32LE(h, 4 + 4 * i));
  u.noteMainRequest(codes.select, header((b) => { b.writeInt32LE(cookie, 16); b.writeUInt32LE(op.length, 32); }), Buffer.concat([Buffer.alloc(40), op]), { status });
};
const newThread = (u, tid, handle) => {
  const reply = Buffer.alloc(64); reply.writeUInt32LE(tid, 8); reply.writeUInt32LE(handle, 12);
  u.noteMainRequest(codes.new_thread, header(() => {}), Buffer.alloc(0), { status: 0, reply });
};
let n = 0;
const test = (name, f) => { f(); n++; };

test('等事件時，別的執行緒結束不送假回覆', () => {
  const u = make(); newThread(u, 0x24, 0x40); select(u, [0x4a8]); u.threadExited(0x24);
  assert.strictEqual(u.mainWaitQ.buf.length, 0);
});
test('主執行緒沒在等時結束，下一個無關的等待不受影響', () => {
  const u = make(); newThread(u, 0x24, 0x40); u.threadExited(0x24); select(u, [0x4a8]);
  assert.strictEqual(u.mainWaitQ.buf.length, 0);
});
test('正在等該執行緒：回覆帶 cookie 與索引', () => {
  const u = make(); newThread(u, 0x24, 0x40); select(u, [0x4a8, 0x40]); u.threadExited(0x24);
  const wb = Buffer.from(u.mainWaitQ.buf);
  assert.deepStrictEqual([wb.length, wb.readInt32LE(0), wb.readInt32LE(8)], [16, 0x7edb8, 1]);
});
test('先結束、後等待：立刻喚醒', () => {
  const u = make(); newThread(u, 0x24, 0x40); u.threadExited(0x24); select(u, [0x40]);
  assert.strictEqual(u.mainWaitQ.buf.length, 16);
});
test('伺服端已直接回覆（非 PENDING）不合成', () => {
  const u = make(); newThread(u, 0x24, 0x40); u.threadExited(0x24); select(u, [0x40], 0);
  assert.strictEqual(u.mainWaitQ.buf.length, 0);
});
test('handle 關閉後重用，不算在等舊執行緒', () => {
  const u = make(); newThread(u, 0x24, 0x40); u.threadExited(0x24);
  u.noteMainRequest(codes.close_handle, header((b) => b.writeUInt32LE(0x40, 12)), Buffer.alloc(0), { status: 0 });
  select(u, [0x40]);
  assert.strictEqual(u.mainWaitQ.buf.length, 0);
});
console.log('coop_wake.test.js OK', n);
