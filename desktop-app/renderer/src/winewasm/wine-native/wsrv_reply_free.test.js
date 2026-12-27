// 帶變長資料的回覆用完要釋放（原生 send_reply 的工作）：連打很多次，伺服端堆積不能長。node wsrv_reply_free.test.js
'use strict';
const assert = require('assert');
const { Wsrv } = require('./wsrv_host.js');
const w = new Wsrv();
w.mem = new WebAssembly.Memory({ initial: 4 });
w.heapTop = 196608;
const THREAD = 1000, FIELD = 120, field = () => w.dv().getUint32(THREAD + FIELD, true);
w.wr32(127648, THREAD);
let size = 0, ptr = 0;
w.exp = {
  wsrv_request_size: () => 64, wsrv_reply_size: () => 64,
  wsrv_call: (code) => { size = code ? 4000 + (code % 3) * 64 : 0; if (size) { ptr = w.malloc(size); w.wr32(THREAD + FIELD, ptr); w.u8().fill(code & 255, ptr, ptr + size); } return 0; },
  wsrv_reply_data_ptr: () => ptr, wsrv_reply_data_size: () => size,
};
const req = new Uint8Array(64);
for (let i = 1; i <= 30; i++) w.call(i, req);
const top = w.heapTop, live = w.blocks.size;
for (let i = 1; i <= 20000; i++) {
  const r = w.call(i, req);
  assert.strictEqual(r.replyVar.length, 4000 + (i % 3) * 64);
  assert.strictEqual(r.replyVar[r.replyVar.length - 1], i & 255);   // 釋放前已經複製出來
  if (i % 7 === 0) assert.strictEqual(w.call(0, req).replyVar.length, 0);   // 沒有資料的回覆不能再釋放舊指標
}
assert.strictEqual(field(), 0, '欄位要清掉，執行緒結束時才不會再釋放一次');
assert.strictEqual(w.heapTop, top, '堆積長了 ' + (w.heapTop - top) + ' 位元組');
assert.strictEqual(w.blocks.size, live);
console.log('wsrv_reply_free ok');
