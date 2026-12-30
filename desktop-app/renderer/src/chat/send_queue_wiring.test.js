// node renderer/src/chat/send_queue_wiring.test.js
// 接線測試：直接從 renderer/src/floating-assistant.js 抽出佇列方法來跑（假宿主，不起瀏覽器）。
// 純邏輯（順序／判斷）本身的測試在 send_queue.test.js。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Q = require('./send_queue.js');
const src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');

const a = src.indexOf('    _queueOf(ctx) {');
const b = src.indexOf('    // 一則送出的實際處理', a);
assert.ok(a > 0 && b > a, '找不到佇列方法區塊');
const methods = src.slice(a, b);

let n = 0;
const it = async (name, fn) => { await fn(); n++; console.log('ok - ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHost() {
  const executed = [];
  const host = {
    executed,
    stopped: 0,
    _pendingAttachments: [],
    _armedSkill: null,
    _rgTarget: null,
    _activeCtx: null,
    _sendQueueMod: () => Q,
    _mentionPrepare: () => ({ blocked: false, hint: '' }),
    _log: () => {},
    _renderPendingAttachments: () => {},
    _chatIsVisible: () => false,
    _cardWaitersMap: () => new Map(),
    _cardResult: () => ({}),
    _chatRunner(ctx) {
      return {
        _submitCore: async (item) => { executed.push(item.text); await sleep(5); },
        _requestStopResponse: () => { host.stopped++; ctx.isResponding = false; },
        _pushAssistantMessage: () => {},
      };
    },
  };
  Object.defineProperty(host, '_ctx', { get() { return host._activeCtx; } });
  const cls = eval('(class { constructor(h) { Object.assign(this, h); }\n' + methods + '\n})');
  const inst = new cls(host);
  // Object.assign 複製了欄位；_ctx getter 與 executed 等參照要指回同一個 host 狀態
  Object.defineProperty(inst, '_ctx', { get() { return inst._activeCtx; } });
  inst._chatRunner = (ctx) => ({
    _submitCore: async (item) => { inst.executed.push(item.text); await sleep(5); },
    _requestStopResponse: () => { inst.stopped++; ctx.isResponding = false; },
    _pushAssistantMessage: () => {},
  });
  return inst;
}
function makeCtx(host, busy) {
  const ctx = { id: 'c1', messages: [], isResponding: !!busy, _submitActive: false, _sendQueue: null, _queueDraining: false, pendingForm: null, waitingForUser: false, stopRequested: false, currentAbortController: null };
  host._activeCtx = ctx;
  return ctx;
}
const input = (v) => ({ value: v });

(async () => {
  await it('忙碌時送出排隊、輸入框清空，完成後依序執行', async () => {
    const host = makeHost(); const ctx = makeCtx(host, true);
    const i1 = input('第一則'); await host._submitChatInput(i1, null);
    const i2 = input('第二則'); await host._submitChatInput(i2, null);
    assert.strictEqual(i1.value, ''); assert.strictEqual(i2.value, '');
    assert.strictEqual(ctx._sendQueue.size(), 2);
    assert.deepStrictEqual(host.executed, []);
    ctx.isResponding = false;
    await host._drainSendQueue(ctx);
    assert.deepStrictEqual(host.executed, ['第一則', '第二則']);
    assert.strictEqual(ctx._sendQueue.size(), 0);
  });

  await it('閒置時送出直接執行，不進佇列', async () => {
    const host = makeHost(); const ctx = makeCtx(host, false);
    await host._submitChatInput(input('直接跑'), null);
    assert.deepStrictEqual(host.executed, ['直接跑']);
    assert.ok(!ctx._sendQueue || ctx._sendQueue.size() === 0);
  });

  await it('Send Now：停目前的、插到最前面，排隊中的保留在後面', async () => {
    const host = makeHost(); const ctx = makeCtx(host, true);
    await host._submitChatInput(input('排隊的'), null);
    await host._submitChatInput(input('立刻的'), null, { mode: 'now' });
    assert.strictEqual(host.stopped, 1);
    assert.deepStrictEqual(ctx._sendQueue.list().map((i) => i.text), ['立刻的', '排隊的']);
    await sleep(150); // _scheduleQueueDrain 的 setTimeout
    assert.deepStrictEqual(host.executed, ['立刻的', '排隊的']);
  });

  await it('等回答時打字是回答，不排隊（不死鎖）', async () => {
    const host = makeHost(); const ctx = makeCtx(host, true);
    ctx.pendingForm = { options: { allowSupplement: true, choices: ['A', 'B'] }, resolve: () => {}, container: { remove() {} } };
    await host._submitChatInput(input('我的補充'), null);
    assert.deepStrictEqual(host.executed, ['我的補充']);
    assert.ok(!ctx._sendQueue || ctx._sendQueue.size() === 0);
  });

  await it('Send Now 會取消等回答的表單，讓目前這一輪收尾', async () => {
    const host = makeHost(); const ctx = makeCtx(host, true);
    let resolved = null;
    ctx.pendingForm = { options: { allowSupplement: false }, resolve: (r) => { resolved = r; }, container: { remove() {} } };
    await host._submitChatInput(input('換這個'), null, { mode: 'now' });
    assert.ok(resolved && resolved.cancelled === true);
    assert.strictEqual(ctx.pendingForm, null);
    await sleep(150);
    assert.deepStrictEqual(host.executed, ['換這個']);
  });

  await it('附件在入列當下固定：下一則的附件不會被上一則偷走', async () => {
    const host = makeHost(); const ctx = makeCtx(host, true);
    host._pendingAttachments = [{ filename: 'a.png', id: '1', status: 'done' }];
    await host._submitChatInput(input('看 a'), null);
    assert.deepStrictEqual(host._pendingAttachments, []);
    host._pendingAttachments = [{ filename: 'b.png', id: '2', status: 'done' }];
    await host._submitChatInput(input('看 b'), null);
    const items = ctx._sendQueue.list();
    assert.deepStrictEqual(items[0].attachments.map((x) => x.filename), ['a.png']);
    assert.deepStrictEqual(items[1].attachments.map((x) => x.filename), ['b.png']);
  });

  await it('空白且沒附件不送出；@歧義不送出且保留原文', async () => {
    const host = makeHost(); const ctx = makeCtx(host, false);
    assert.strictEqual(await host._submitChatInput(input('   '), null), null);
    host._mentionPrepare = () => ({ blocked: true, message: '歧義', hint: '' });
    const i = input('@同名 做事');
    assert.strictEqual(await host._submitChatInput(i, null), null);
    assert.strictEqual(i.value, '@同名 做事');
    assert.deepStrictEqual(host.executed, []);
  });

  console.log('ALL ' + n + ' PASS');
})().catch((e) => { console.error(e); process.exit(1); });
