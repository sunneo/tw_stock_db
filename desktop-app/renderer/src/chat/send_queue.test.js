// node renderer/src/chat/send_queue.test.js
'use strict';
const assert = require('assert');
const Q = require('./send_queue.js');
let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };
const item = (id, text, extra) => Q.snapshotItem(Object.assign({ id, text }, extra || {}));

it('FIFO：依入列順序取出', () => {
  const q = Q.createQueue();
  q.enqueue(item('a', '第一')); q.enqueue(item('b', '第二')); q.enqueue(item('c', '第三'));
  assert.strictEqual(q.size(), 3);
  assert.strictEqual(q.peek().id, 'a');
  assert.deepStrictEqual([q.dequeue().id, q.dequeue().id, q.dequeue().id], ['a', 'b', 'c']);
  assert.strictEqual(q.dequeue(), null);
  assert.strictEqual(q.peek(), null);
});

it('Send Now 插到最前面，後面排隊的保留不清空', () => {
  const q = Q.createQueue();
  q.enqueue(item('a', '排隊1')); q.enqueue(item('b', '排隊2'));
  q.enqueueFront(item('x', '立刻', { mode: 'now' }));
  assert.deepStrictEqual(q.list().map((i) => i.id), ['x', 'a', 'b']);
  assert.strictEqual(q.dequeue().id, 'x');
  assert.deepStrictEqual(q.list().map((i) => i.id), ['a', 'b']);
});

it('連按兩次 Send Now：最後按的先跑，先前那則還在', () => {
  const q = Q.createQueue();
  q.enqueue(item('a', '排隊'));
  q.enqueueFront(item('x', 'now1', { mode: 'now' }));
  q.enqueueFront(item('y', 'now2', { mode: 'now' }));
  assert.deepStrictEqual(q.list().map((i) => i.id), ['y', 'x', 'a']);
});

it('逐則取消：只取消指定的那則，其他不受影響', () => {
  const q = Q.createQueue();
  q.enqueue(item('a', '1')); q.enqueue(item('b', '2')); q.enqueue(item('c', '3'));
  assert.strictEqual(q.cancel('b'), true);
  assert.deepStrictEqual(q.list().map((i) => i.id), ['a', 'c']);
  assert.strictEqual(q.cancel('不存在'), false);
  assert.strictEqual(q.size(), 2);
});

it('clear 清空並回傳清掉的數量', () => {
  const q = Q.createQueue();
  q.enqueue(item('a', '1')); q.enqueue(item('b', '2'));
  assert.strictEqual(q.clear(), 2);
  assert.strictEqual(q.size(), 0);
  assert.strictEqual(q.clear(), 0);
});

it('入列當下固定：之後改原附件清單不影響已入列的項目', () => {
  const atts = [{ filename: 'a.png', id: '1', status: 'done' }];
  const it1 = item('a', '看圖', { attachments: atts });
  atts.push({ filename: 'b.png', id: '2', status: 'done' });
  assert.strictEqual(it1.attachments.length, 1);
  assert.strictEqual(it1.attachments[0].filename, 'a.png');
});

it('附件物件保留參照：上傳完成後 status 更新讀得到', () => {
  const att = { filename: 'a.png', id: '1', status: 'uploading' };
  const it1 = item('a', '', { attachments: [att] });
  att.status = 'done';
  assert.strictEqual(it1.attachments[0].status, 'done');
});

it('snapshot 預設值與 armedSkill 複製', () => {
  const armed = { name: 'image-to-3d', at: 123 };
  const it1 = item('a', 'hi', { armedSkill: armed, rgTarget: 'node1' });
  armed.name = '改掉了';
  assert.strictEqual(it1.armedSkill.name, 'image-to-3d');
  assert.strictEqual(it1.rgTarget, 'node1');
  assert.strictEqual(it1.mode, 'queue');
  assert.strictEqual(item('b', 'hi', { mode: 'now' }).mode, 'now');
  assert.deepStrictEqual(item('c', null).attachments, []);
  assert.strictEqual(item('c', null).text, '');
});

it('decide：閒置直接跑、忙碌排隊、等回答時打字是回答、Send Now 忙碌時插隊', () => {
  assert.strictEqual(Q.decide({ busy: false }), 'run');
  assert.strictEqual(Q.decide({ busy: true }), 'queue');
  assert.strictEqual(Q.decide({ busy: true, waitingAnswer: true }), 'answer');
  assert.strictEqual(Q.decide({ busy: false, waitingAnswer: true }), 'answer');
  assert.strictEqual(Q.decide({ busy: true, mode: 'now' }), 'now');
  assert.strictEqual(Q.decide({ busy: false, mode: 'now' }), 'run');
  assert.strictEqual(Q.decide({ busy: true, waitingAnswer: true, mode: 'now' }), 'now');
  assert.strictEqual(Q.decide(), 'run');
});

it('preview：一行摘要、附件數、Send Now 標記、截斷', () => {
  assert.strictEqual(Q.preview(item('a', '  幫我\n查  股價 ')), '幫我 查 股價');
  assert.strictEqual(Q.preview(item('a', '', { attachments: [{}, {}] })), '（只有附件） 📎×2');
  assert.strictEqual(Q.preview(item('a', '立刻', { mode: 'now' })), '⏩ 立刻');
  assert.ok(Q.preview(item('a', 'x'.repeat(100)), 10).endsWith('…'));
  assert.strictEqual(Q.preview(null), '（空白）');
});

it('兩個佇列互不影響（每個對話各一份）', () => {
  const q1 = Q.createQueue(); const q2 = Q.createQueue();
  q1.enqueue(item('a', '對話1'));
  assert.strictEqual(q2.size(), 0);
  q2.enqueue(item('b', '對話2'));
  assert.deepStrictEqual(q1.list().map((i) => i.id), ['a']);
  assert.deepStrictEqual(q2.list().map((i) => i.id), ['b']);
});

console.log('ALL ' + n + ' PASS');
