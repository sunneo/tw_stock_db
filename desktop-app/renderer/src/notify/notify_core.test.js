// notify_core.test.js — 通知中心核心的單元測試（純函式，node 直接跑：node renderer/src/notify/notify_core.test.js）。
'use strict';
const assert = require('assert');
const N = require('./notify_core.js');

let clock = 1000;
const tick = (ms) => { clock += ms; return clock; };
const memStore = (initial) => {
  let data = initial || null;
  return { load: () => (data ? JSON.parse(JSON.stringify(data)) : null), save: (a) => { data = JSON.parse(JSON.stringify(a)); }, peek: () => data };
};
const tests = [];
const check = (name, fn) => tests.push([name, fn]);

check('同一個工作用同一個 id 更新同一筆，不會新增', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'vr-1', source: '影片報告', title: '批次', progress: { current: 0, total: 3 } });
  n.start({ id: 'vr-1', source: '影片報告', title: '批次', progress: { current: 1, total: 3 } });
  n.update('vr-1', { progress: { current: 2 } });
  assert.strictEqual(n.list().length, 1);
  assert.strictEqual(n.get('vr-1').progress.current, 2);
  assert.strictEqual(n.percent('vr-1'), 67);
});

check('狀態轉移：queued→running→done；已結束後不能再更新', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'a', title: 'A', queued: true });
  assert.strictEqual(n.get('a').status, 'queued');
  n.update('a', { progress: { current: 0, total: 2 } });
  assert.strictEqual(n.get('a').status, 'running');
  assert.strictEqual(n.finish('a', { message: '好了' }), true);
  assert.strictEqual(n.get('a').status, 'done');
  assert.strictEqual(n.update('a', { message: 'again' }), false);
  assert.strictEqual(n.get('a').message, '好了');
});

check('fail 與 cancel 記原因；進行中的子項在結束時標為略過', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'b', title: 'B', items: [{ key: 'x', label: 'x.mp4' }, { key: 'y', label: 'y.mp4' }] });
  n.setItem('b', 'x', { status: 'running' });
  n.fail('b', '磁碟滿了');
  const g = n.get('b');
  assert.strictEqual(g.status, 'failed');
  assert.strictEqual(g.message, '磁碟滿了');
  assert.strictEqual(g.items.find((s) => s.key === 'x').status, 'skipped');
  assert.strictEqual(g.items.find((s) => s.key === 'y').status, 'skipped');
  n.start({ id: 'c', title: 'C' });
  n.cancel('c');
  assert.strictEqual(n.get('c').status, 'canceled');
});

check('子項統計：成功、失敗、略過、進行中、排隊', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'd', title: 'D', items: ['a', 'b', 'c', 'e', 'f'].map((k) => ({ key: k, label: k })) });
  n.setItem('d', 'a', { status: 'ok' });
  n.setItem('d', 'b', { status: 'failed', detail: '沒有音軌' });
  n.setItem('d', 'c', { status: 'skipped', detail: '已有輸出' });
  n.setItem('d', 'e', { status: 'running' });
  assert.deepStrictEqual(n.summary('d'), { total: 5, ok: 1, failed: 1, skipped: 1, running: 1, queued: 1 });
});

check('保留上限：超過時丟最舊的已結束項目，進行中的不丟', () => {
  const n = N.create({ now: () => clock, max: 3 });
  n.start({ id: 'run', title: '進行中' });
  for (let i = 0; i < 4; i++) { n.start({ id: 'f' + i, title: 'f' + i }); n.finish('f' + i); }
  const ids = n.list().map((x) => x.id);
  assert.strictEqual(ids.length, 3);
  assert.ok(ids.includes('run'), '進行中的要留著');
  assert.ok(!ids.includes('f0'), '最舊的已結束要丟');
  assert.ok(ids.includes('f3'));
});

check('存到本機儲存；重新載入後仍在，進行中的變成中斷（不續跑）', () => {
  const st = memStore();
  const a = N.create({ now: () => clock, store: st });
  a.start({ id: 'p', title: '還在跑', progress: { current: 1, total: 5 } });
  a.start({ id: 'q', title: '已完成' });
  a.finish('q');
  const b = N.create({ now: () => clock, store: memStore(st.peek()) });
  assert.strictEqual(b.get('p').status, 'interrupted');
  assert.ok(/中斷/.test(b.get('p').message));
  assert.strictEqual(b.get('q').status, 'done');
  assert.strictEqual(b.get('p').progress.current, 1);
});

check('未讀數：完成或失敗才算未讀；markRead 清掉', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'r1', title: '1' }); n.start({ id: 'r2', title: '2' });
  assert.strictEqual(n.unreadCount(), 0);
  n.finish('r1'); n.fail('r2', 'x');
  assert.strictEqual(n.unreadCount(), 2);
  n.markRead('r1');
  assert.strictEqual(n.unreadCount(), 1);
  n.markRead();
  assert.strictEqual(n.unreadCount(), 0);
});

check('預估剩餘時間：樣本不足不顯示；樣本足夠時用實際平均耗時', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'e', title: 'E', progress: { current: 0, total: 10 }, items: [] });
  // 只有兩個已結束樣本：不顯示
  n.start({ id: 'old', title: 'old', items: [{ key: 'a', label: 'a', status: 'running' }] });
  tick(1000); n.setItem('old', 'a', { status: 'ok' });
  n.start({ id: 'old2', title: 'old2', items: [{ key: 'b', label: 'b', status: 'running' }] });
  tick(3000); n.setItem('old2', 'b', { status: 'ok' });
  assert.strictEqual(n.estimateRemainingMs('e'), null, '樣本 2 筆不夠');
  // 再一筆（耗時 2000）→ 平均 2000ms；剩 10 筆 → 20000ms
  n.start({ id: 'old3', title: 'old3', items: [{ key: 'c', label: 'c', status: 'running' }] });
  tick(2000); n.setItem('old3', 'c', { status: 'ok' });
  assert.strictEqual(n.estimateRemainingMs('e'), 20000);
  n.update('e', { progress: { current: 5 } });
  assert.strictEqual(n.estimateRemainingMs('e'), 10000);
});

check('動作：來源提供的回呼可呼叫；重新載入後不可用並回報原因', () => {
  const st = memStore();
  let opened = 0;
  const n = N.create({ now: () => clock, store: st });
  n.start({ id: 'z', title: 'Z', actions: [{ id: 'open', label: '開啟輸出資料夾', run: () => { opened++; return 'ok'; } }] });
  n.finish('z');
  assert.deepStrictEqual(n.get('z').actions, [{ id: 'open', label: '開啟輸出資料夾' }]);
  assert.strictEqual(n.invokeAction('z', 'open').ok, true);
  assert.strictEqual(opened, 1);
  const m = N.create({ now: () => clock, store: memStore(st.peek()) });
  const r = m.invokeAction('z', 'open');
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.length > 0);
});

check('訂閱：每次變動通知，取消訂閱後不再通知', () => {
  const n = N.create({ now: () => clock });
  let hits = 0;
  const off = n.subscribe(() => { hits++; });
  n.start({ id: 's', title: 'S' });
  n.update('s', { message: 'x' });
  off();
  n.finish('s');
  assert.strictEqual(hits, 2);
});

check('清除已完成不動進行中；list 最新在前', () => {
  const n = N.create({ now: () => clock });
  n.start({ id: 'old', title: 'old' }); n.finish('old');
  n.start({ id: 'live', title: 'live' });
  n.start({ id: 'newest', title: 'newest' }); n.finish('newest');
  assert.deepStrictEqual(n.list().map((x) => x.id), ['newest', 'live', 'old']);
  n.clear({ finishedOnly: true });
  assert.deepStrictEqual(n.list().map((x) => x.id), ['live']);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}
console.log(failed ? failed + ' 項失敗' : '全部 ' + tests.length + ' 項通過');
process.exitCode = failed ? 1 : 0;
