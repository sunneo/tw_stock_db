// notify_batch.test.js — 批次共用轉接的單元測試（node renderer/src/notify/notify_batch.test.js）。
// 用真的通知中心核心（notify_core）當後端，驗證卡片上的狀態：成功、失敗附原因、跳過、取消、並行、全部失敗。
'use strict';
const assert = require('assert');
const C = require('./notify_core.js');
const B = require('./notify_batch.js');

function setup() {
  const core = C.create({ now: () => 1000 });
  return core;
}
const ok = (x) => Promise.resolve('結果:' + x);
const bad = (x) => Promise.reject(new Error('壞掉:' + x));

(async function main() {
  let passed = 0;
  const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

  await t('成功、失敗（附原因）、跳過 各自落在卡片的子項上，統計正確', async () => {
    const core = setup();
    const r = await B.run({
      notify: core, id: 'b1', source: '測試', title: '測試批次',
      items: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }, { key: 'd', label: 'D' }],
      run: (item) => (item.key === 'b' ? bad(item.key) : ok(item.key)),
      skip: (item) => (item.key === 'c' ? '已完成' : null)
    });
    assert.deepStrictEqual(r.ok.map((x) => x.key), ['a', 'd']);
    assert.deepStrictEqual(r.failed.map((x) => x.key), ['b']);
    assert.strictEqual(r.failed[0].error, '壞掉:b');
    assert.deepStrictEqual(r.skipped.map((x) => x.reason), ['已完成']);
    const card = core.get('b1');
    assert.strictEqual(card.status, 'done');
    const st = Object.fromEntries(card.items.map((s) => [s.key, s.status]));
    assert.deepStrictEqual(st, { a: 'ok', b: 'failed', c: 'skipped', d: 'ok' });
    assert.strictEqual(card.items.find((s) => s.key === 'b').detail, '壞掉:b');
    assert.deepStrictEqual(core.summary('b1'), { total: 4, ok: 2, failed: 1, skipped: 1, running: 0, queued: 0 });
    assert.ok(/成功 2、失敗 1、跳過 1/.test(card.message));
  });

  await t('失敗不影響其他項（全部照跑）', async () => {
    const core = setup();
    const r = await B.run({ notify: core, id: 'b2', items: ['x', 'y', 'z'], run: (i) => (i === 'x' ? bad(i) : ok(i)) });
    assert.strictEqual(r.ok.length, 2);
    assert.strictEqual(r.failed.length, 1);
    assert.strictEqual(core.get('b2').status, 'done');
  });

  await t('全部失敗 → 卡片失敗，原因附第一個錯誤', async () => {
    const core = setup();
    await B.run({ notify: core, id: 'b3', items: ['p', 'q'], run: (i) => bad(i) });
    const card = core.get('b3');
    assert.strictEqual(card.status, 'failed');
    assert.ok(card.message.indexOf('全部失敗') === 0 && card.message.indexOf('壞掉:p') >= 0, card.message);
  });

  await t('取消：卡片的取消按鈕停止認領新項目；未跑的標為跳過（已取消），卡片狀態 canceled', async () => {
    const core = setup();
    let release;
    const gate = new Promise((res) => { release = res; });
    let runs = 0;
    const p = B.run({
      notify: core, id: 'b4', items: ['1', '2', '3', '4', '5'], concurrency: 1,
      run: async (i) => { runs++; if (i === '1') { await gate; } return i; }
    });
    // 第一項還卡在 gate 時按取消
    await new Promise((res) => setImmediate(res));
    assert.ok(core.invokeAction('b4', 'cancel').ok);
    release();
    const r = await p;
    assert.strictEqual(r.cancelled, true);
    assert.strictEqual(runs, 1, '取消後不應再開始新項目');
    assert.strictEqual(r.ok.length, 1);
    assert.strictEqual(r.skipped.length, 4);
    assert.strictEqual(core.get('b4').status, 'canceled');
    assert.ok(core.get('b4').items.filter((s) => s.status === 'skipped').every((s) => /已取消/.test(s.detail)));
  });

  await t('外部 isStopped（例如使用者按停止）也會停止認領', async () => {
    const core = setup();
    let stop = false;
    const r = await B.run({
      notify: core, id: 'b5', items: ['a', 'b', 'c'], concurrency: 1,
      isStopped: () => stop,
      run: async (i) => { stop = true; return i; }
    });
    assert.strictEqual(r.ok.length, 1);
    assert.strictEqual(r.skipped.length, 2);
    assert.strictEqual(r.cancelled, true);
    assert.strictEqual(core.get('b5').status, 'canceled');
  });

  await t('並行度：同時在跑的項目不超過 concurrency，且全部跑完', async () => {
    const core = setup();
    let inflight = 0, peak = 0;
    const items = Array.from({ length: 9 }, (_, i) => 'i' + i);
    const r = await B.run({
      notify: core, id: 'b6', items: items, concurrency: 3,
      run: async (i) => { inflight++; peak = Math.max(peak, inflight); await new Promise((res) => setTimeout(res, 2)); inflight--; return i; }
    });
    assert.strictEqual(r.ok.length, 9);
    assert.ok(peak <= 3 && peak >= 2, 'peak=' + peak);
  });

  await t('沒有 notify 或缺方法就丟錯（不退回狀態列）', async () => {
    assert.throws(() => B.run({ notify: null, items: ['a'], run: ok }), /通知中心未掛載/);
    assert.throws(() => B.run({ notify: { start() {} }, items: ['a'], run: ok }), /缺少 update/);
  });

  await t('項目可以是物件（key／label）；卡片子項用 label 顯示', async () => {
    const core = setup();
    await B.run({ notify: core, id: 'b7', items: [{ key: 'k1', label: '第一支.mp4' }], run: async () => 'x' });
    assert.strictEqual(core.get('b7').items[0].label, '第一支.mp4');
    assert.strictEqual(core.get('b7').items[0].status, 'ok');
  });

  console.log('notify_batch 測試通過 ' + passed + ' 項');
})().catch((e) => { console.error(e); process.exit(1); });
