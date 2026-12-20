// schedule_core.test.js — 排程核心的單元測試（純函式，node 直接跑：node renderer/src/schedule/schedule_core.test.js）。
// 時間用本機時區的 Date 建構子產生，所以不論機器在哪個時區都成立。
'use strict';
const assert = require('assert');
const S = require('./schedule_core.js');

const L = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
const memStore = (initial) => {
  let data = initial == null ? null : JSON.parse(JSON.stringify(initial));
  return { load: () => (data ? JSON.parse(JSON.stringify(data)) : null), save: (a) => { data = JSON.parse(JSON.stringify(a)); }, peek: () => data };
};
const clockOf = (start) => { const c = { t: start }; c.now = () => c.t; c.set = (t) => { c.t = t; }; return c; };
let seq = 0;
const newIdFn = () => 'j' + (++seq);

const tests = [];
const check = (name, fn) => tests.push([name, fn]);

check('每天 HH:MM：今天還沒到就今天，已過就明天', () => {
  const spec = { kind: 'daily', time: '09:30' };
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 8, 0)), L(2026, 12, 20, 9, 30));
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 9, 30)), L(2026, 12, 21, 9, 30), '剛好等於觸發時間 → 嚴格大於，算下一天');
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 10, 0)), L(2026, 12, 21, 9, 30));
});

check('每週：只在選到的星期觸發（2026-12-20 是星期日）', () => {
  const spec = { kind: 'weekly', days: [1, 3], time: '18:00' }; // 一、三
  // 週日 → 下一個是週一 12-21
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 12, 0)), L(2026, 12, 21, 18, 0));
  // 週一 18:00 之後 → 週三 12-23
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 21, 18, 0)), L(2026, 12, 23, 18, 0));
});

check('每週：days 會去重、排序；空陣列或越界星期被拒絕', () => {
  const v = S.validate({ kind: 'weekly', days: [5, 1, 5, 0], time: '07:00' });
  assert.deepStrictEqual(v.spec.days, [0, 1, 5]);
  assert.strictEqual(S.validate({ kind: 'weekly', days: [], time: '07:00' }).ok, false);
  assert.strictEqual(S.validate({ kind: 'weekly', days: [7], time: '07:00' }).ok, false);
});

check('時間格式錯誤被拒絕（25:00、9:5、非字串）', () => {
  assert.strictEqual(S.validate({ kind: 'daily', time: '25:00' }).ok, false);
  assert.strictEqual(S.validate({ kind: 'daily', time: '9:5' }).ok, false);
  assert.strictEqual(S.validate({ kind: 'daily' }).ok, false);
  assert.strictEqual(S.validate({ kind: 'daily', time: '7:05' }).ok, true, '一位數小時可以');
});

check('間隔：從 startAt 起每 n 分鐘，不會往回算', () => {
  const spec = { kind: 'interval', everyMinutes: 15, startAt: L(2026, 12, 20, 8, 0) };
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 7, 0)), L(2026, 12, 20, 8, 0), '起算點還沒到');
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 8, 0)), L(2026, 12, 20, 8, 15));
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 8, 44)), L(2026, 12, 20, 8, 45));
  assert.strictEqual(S.nextRunAfter(spec, L(2026, 12, 20, 8, 45)), L(2026, 12, 20, 9, 0));
});

check('間隔必須是 1 以上整數分鐘', () => {
  assert.strictEqual(S.validate({ kind: 'interval', everyMinutes: 0, startAt: 1 }).ok, false);
  assert.strictEqual(S.validate({ kind: 'interval', everyMinutes: 1.5, startAt: 1 }).ok, false);
  assert.strictEqual(S.validate({ kind: 'interval', everyMinutes: 1, startAt: 1 }).ok, true);
});

check('單次：過了就沒有下一次', () => {
  const at = L(2026, 12, 25, 10, 0);
  assert.strictEqual(S.nextRunAfter({ kind: 'once', at }, at - 1), at);
  assert.strictEqual(S.nextRunAfter({ kind: 'once', at }, at), null);
});

check('endAt：下一次超過結束時間就回傳 null（無限制＝不設 endAt）', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const endAt = L(2026, 12, 21, 0, 0);
  const r = S1.add({ title: 'a', prompt: 'p', spec: { kind: 'daily', time: '09:00' }, endAt });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.job.nextRunAt, L(2026, 12, 20, 9, 0));
  c.set(L(2026, 12, 20, 9, 0)); S1.due(); S1.finish(r.job.id, { ok: true });
  assert.strictEqual(S1.get(r.job.id).nextRunAt, null, '隔天 09:00 超過 endAt');
  assert.strictEqual(S1.get(r.job.id).status, 'ended');

  const forever = S1.add({ title: 'b', prompt: 'p', spec: { kind: 'daily', time: '09:00' } });
  assert.ok(forever.job.nextRunAt != null);
  assert.strictEqual(forever.job.endAt, null, '沒有結束時間 = 無限重複');
});

check('maxRuns：觸發滿次數後結束', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'x', prompt: 'p', spec: { kind: 'interval', everyMinutes: 10, startAt: L(2026, 12, 20, 8, 10) }, maxRuns: 2 });
  c.set(L(2026, 12, 20, 8, 10)); assert.strictEqual(S1.due()[0].action, 'run'); S1.finish(r.job.id, { ok: true });
  c.set(L(2026, 12, 20, 8, 20)); assert.strictEqual(S1.due()[0].action, 'run'); S1.finish(r.job.id, { ok: true });
  assert.strictEqual(S1.get(r.job.id).status, 'ended');
  c.set(L(2026, 12, 20, 9, 0)); assert.deepStrictEqual(S1.due(), [], '第三次不再觸發');
});

check('到點執行；前一次還在跑時 overlap=skip 會跳過並留紀錄', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: '盯盤', prompt: '看看', spec: { kind: 'interval', everyMinutes: 5, startAt: L(2026, 12, 20, 8, 5) } });
  const id = r.job.id;
  c.set(L(2026, 12, 20, 8, 5));
  let d = S1.due();
  assert.deepStrictEqual(d.map((x) => x.action), ['run']);
  assert.strictEqual(S1.get(id).running, true);
  // 還沒 finish 就到下一個點
  c.set(L(2026, 12, 20, 8, 10));
  d = S1.due();
  assert.deepStrictEqual(d.map((x) => x.action), ['skip']);
  assert.strictEqual(S1.get(id).nextRunAt, L(2026, 12, 20, 8, 15), '跳過後照樣往下推');
  const skipLog = S1.log({ jobId: id }).find((e) => e.type === 'skipped');
  assert.ok(skipLog, '跳過要留下 log');
  assert.strictEqual(skipLog.scheduledFor, L(2026, 12, 20, 8, 10));
  // 前一次結束後，下一個點照跑
  S1.finish(id, { ok: true, summary: '好了', at: L(2026, 12, 20, 8, 12) });
  c.set(L(2026, 12, 20, 8, 15));
  assert.deepStrictEqual(S1.due().map((x) => x.action), ['run']);
});

check('overlap=parallel：前一次還在跑也照跑', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'p', prompt: 'x', overlap: 'parallel', spec: { kind: 'interval', everyMinutes: 5, startAt: L(2026, 12, 20, 8, 5) } });
  c.set(L(2026, 12, 20, 8, 5)); S1.due();
  c.set(L(2026, 12, 20, 8, 10));
  assert.deepStrictEqual(S1.due().map((x) => x.action), ['run']);
});

check('錯過的時間不補跑：一次只觸發一次，下一次從現在往後算', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'm', prompt: 'x', spec: { kind: 'interval', everyMinutes: 10, startAt: L(2026, 12, 20, 8, 10) } });
  c.set(L(2026, 12, 20, 9, 0)); // 睡了一小時，錯過 8:10 … 8:50 共五次
  const d = S1.due();
  assert.strictEqual(d.length, 1);
  S1.finish(r.job.id, { ok: true });
  assert.strictEqual(S1.get(r.job.id).nextRunAt, L(2026, 12, 20, 9, 10));
});

check('暫停與恢復：暫停時 nextRunAt 為 null，恢復後重新計算', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'z', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  S1.setEnabled(r.job.id, false);
  assert.strictEqual(S1.get(r.job.id).nextRunAt, null);
  assert.strictEqual(S1.get(r.job.id).status, 'paused');
  c.set(L(2026, 12, 20, 10, 0));
  S1.setEnabled(r.job.id, true);
  assert.strictEqual(S1.get(r.job.id).nextRunAt, L(2026, 12, 21, 9, 0));
});

check('修改時間規則：立即重算下一次；修改內容被拒絕時不改', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'u', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  const up = S1.update(r.job.id, { spec: { kind: 'daily', time: '20:15' } });
  assert.strictEqual(up.ok, true);
  assert.strictEqual(up.job.nextRunAt, L(2026, 12, 20, 20, 15));
  const bad = S1.update(r.job.id, { spec: { kind: 'daily', time: '99:00' } });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(S1.get(r.job.id).spec.time, '20:15');
  assert.strictEqual(S1.update(r.job.id, { title: '  ' }).ok, false);
});

check('取消：不再觸發、不出現在預設列表，但紀錄保留', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'c', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  assert.strictEqual(S1.cancel(r.job.id).ok, true);
  assert.deepStrictEqual(S1.list().map((j) => j.id), []);
  assert.strictEqual(S1.list({ includeCancelled: true })[0].status, 'cancelled');
  c.set(L(2026, 12, 20, 9, 0));
  assert.deepStrictEqual(S1.due(), []);
  assert.ok(S1.log({ jobId: r.job.id }).some((e) => e.type === 'cancelled'));
  assert.strictEqual(S1.update(r.job.id, { title: 'x2' }).ok, false, '取消後不能改');
});

check('存檔：重新載入後任務、下一次時間、紀錄都還在；執行中的會標成中斷', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const st = memStore();
  const S1 = S.create({ now: c.now, store: st, newId: newIdFn });
  const r = S1.add({ title: 'keep', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  c.set(L(2026, 12, 20, 9, 0)); S1.due(); // 開始執行，尚未 finish
  const S2 = S.create({ now: c.now, store: st, newId: newIdFn });
  const j = S2.get(r.job.id);
  assert.strictEqual(j.title, 'keep');
  assert.strictEqual(j.running, false, '重新載入後不再視為執行中');
  assert.strictEqual(j.lastStatus, 'interrupted');
  assert.strictEqual(j.runs, 1);
  assert.strictEqual(j.nextRunAt, L(2026, 12, 21, 9, 0));
  assert.ok(S2.log({ jobId: r.job.id }).some((e) => e.type === 'interrupted'));
});

check('存檔損壞或缺欄位時不會炸掉，當作空的', () => {
  const st = { load: () => ({ jobs: 'bad', order: 'bad', log: 5 }), save: () => {} };
  const S1 = S.create({ now: () => 0, store: st, newId: newIdFn });
  assert.deepStrictEqual(S1.list(), []);
});

check('輸入驗證：名稱、內容、重疊策略、結束條件', () => {
  const S1 = S.create({ now: () => L(2026, 12, 20, 8, 0), newId: newIdFn });
  const spec = { kind: 'daily', time: '09:00' };
  assert.strictEqual(S1.add({ title: '', prompt: 'x', spec }).ok, false);
  assert.strictEqual(S1.add({ title: 't', prompt: '', spec }).ok, false);
  assert.strictEqual(S1.add({ title: 't', prompt: 'x', spec, overlap: 'queue' }).ok, false);
  assert.strictEqual(S1.add({ title: 't', prompt: 'x', spec, maxRuns: 0 }).ok, false);
  assert.strictEqual(S1.add({ title: 't', prompt: 'x', spec, endAt: 'abc' }).ok, false);
  const ok = S1.add({ title: 't', prompt: 'x', spec });
  assert.strictEqual(ok.job.overlap, 'skip', '預設是 skip');
});

check('finish 失敗會記下 failed，並保留摘要', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn });
  const r = S1.add({ title: 'f', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  c.set(L(2026, 12, 20, 9, 0)); S1.due();
  S1.finish(r.job.id, { ok: false, summary: '逾時' });
  const j = S1.get(r.job.id);
  assert.strictEqual(j.lastStatus, 'failed');
  assert.strictEqual(j.lastRunAt, L(2026, 12, 20, 9, 0));
  assert.strictEqual(j.lastSummary, '逾時');
});

check('紀錄上限：超過 maxLog 只留最新的', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const S1 = S.create({ now: c.now, newId: newIdFn, maxLog: 3 });
  for (let i = 0; i < 5; i++) S1.add({ title: 't' + i, prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  assert.strictEqual(S1.log().length, 3);
  assert.strictEqual(S1.log()[0].reason, 't4');
});

check('本機建立的排程：origin 為 null，執行對話不分享', () => {
  const S1 = S.create({ now: () => L(2026, 12, 20, 8, 0), newId: newIdFn });
  const r = S1.add({ title: 'local', prompt: 'x', spec: { kind: 'daily', time: '09:00' } });
  assert.strictEqual(r.job.origin, null);
  assert.strictEqual(S.shouldShareRun(r.job), false);
  assert.strictEqual(S.shouldShareRun(null), false);
});

check('遠端來源：add 記下 origin（fromId 必填，fromName 缺就用 fromId），之後存檔重新載入還在', () => {
  const c = clockOf(L(2026, 12, 20, 8, 0));
  const st = memStore();
  const S1 = S.create({ now: c.now, store: st, newId: newIdFn });
  const r = S1.add({ title: 'remote', prompt: 'x', spec: { kind: 'daily', time: '09:00' }, origin: { fromId: 'node-7', fromName: '筆電' } });
  assert.deepStrictEqual(r.job.origin, { fromId: 'node-7', fromName: '筆電' });
  assert.strictEqual(S.shouldShareRun(r.job), true);
  const r2 = S1.add({ title: 'remote2', prompt: 'x', spec: { kind: 'daily', time: '09:00' }, origin: { fromId: 'node-8' } });
  assert.deepStrictEqual(r2.job.origin, { fromId: 'node-8', fromName: 'node-8' });
  const r3 = S1.add({ title: 'bad', prompt: 'x', spec: { kind: 'daily', time: '09:00' }, origin: { fromName: '沒有 id' } });
  assert.strictEqual(r3.job.origin, null, '沒有 fromId 不算遠端');
  const S2 = S.create({ now: c.now, store: st, newId: newIdFn });
  assert.deepStrictEqual(S2.get(r.job.id).origin, { fromId: 'node-7', fromName: '筆電' });
});

check('originFromEntry：遠端對話 → 來源；排程執行對話 → 沿用排程的來源；本機對話 → null', () => {
  const S1 = S.create({ now: () => L(2026, 12, 20, 8, 0), newId: newIdFn });
  const remoteJob = S1.add({ title: 'ro', prompt: 'x', spec: { kind: 'daily', time: '09:00' }, origin: { fromId: 'n1', fromName: '甲機' } }).job;
  const localJob = S1.add({ title: 'lo', prompt: 'x', spec: { kind: 'daily', time: '09:00' } }).job;
  const getJob = (id) => S1.get(id);
  assert.deepStrictEqual(S.originFromEntry({ id: 'c1', remote: { fromId: 'n2', fromName: '乙機', taskId: 't' } }, getJob), { fromId: 'n2', fromName: '乙機' });
  assert.deepStrictEqual(S.originFromEntry({ id: 'c2', scheduled: { jobId: remoteJob.id } }, getJob), { fromId: 'n1', fromName: '甲機' });
  assert.strictEqual(S.originFromEntry({ id: 'c3', scheduled: { jobId: localJob.id } }, getJob), null);
  assert.strictEqual(S.originFromEntry({ id: 'c4', scheduled: { jobId: 'missing' } }, getJob), null);
  assert.strictEqual(S.originFromEntry({ id: 'c5' }, getJob), null);
  assert.strictEqual(S.originFromEntry(null, getJob), null);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}
console.log(failed ? failed + ' 項失敗' : '全部 ' + tests.length + ' 項通過');
process.exitCode = failed ? 1 : 0;
