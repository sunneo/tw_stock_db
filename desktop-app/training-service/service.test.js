'use strict';
// 訓練背景服務測試（node:test）。假訓練腳本 fake-train.js；不啟動真長訓練。
// 執行：node --test training-service/service.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTrainingService, normalizeJob } = require('../training-service.js');
const { EventLog } = require('../training-event-log.js');

const FAKE = path.join(__dirname, 'fake-train.js');
const tmpRoots = [];

function tmp(name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tsvc-' + name + '-'));
  tmpRoots.push(d);
  return d;
}

function svcOpts(base, extra) {
  return Object.assign({
    baseDir: base,
    pythonPath: process.execPath,
    scriptPath: FAKE,
    buildCommand: (job) => ({ file: process.execPath, args: [FAKE, job.data], cwd: __dirname }),
    pollMs: 30,
    heartbeatMs: 50,
    staleMs: 100000,
    recover: true,
    autoPoll: true,
    onError: () => {}
  }, extra || {});
}

function jobSpec(base, mode, extra) {
  const runDir = path.join(base, 'run-' + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(runDir, { recursive: true });
  return Object.assign({ runDir: runDir, data: path.join(base, 'mode-' + mode), steps: 5 }, extra || {});
}

async function until(fn, ms) {
  const end = Date.now() + (ms || 15000);
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function allEvents(svc, id) {
  const out = [];
  let from = 0;
  for (;;) {
    const r = svc.readEvents(id, from, 200);
    assert.equal(r.ok, true, JSON.stringify(r));
    out.push(...r.events);
    if (!r.more) break;
    from = r.nextSeq;
  }
  return out;
}

function statusOf(svc, id) { return svc.status(id).job.state; }

test.after(() => { for (const d of tmpRoots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* 忽略 */ } } });

test('正常完成：事件有序號、有 start/step/loss/eval/done，狀態為 done', async () => {
  const base = tmp('ok'); const svc = createTrainingService(svcOpts(base));
  try {
    const r = svc.start(jobSpec(base, 'ok', { id: 'ok1' }));
    assert.equal(r.ok, true); assert.equal(r.id, 'ok1');
    await until(() => statusOf(svc, 'ok1') === 'done');
    const evs = allEvents(svc, 'ok1');
    const kinds = evs.map((e) => e.kind);
    for (const k of ['start', 'step', 'loss', 'eval', 'done']) assert.ok(kinds.includes(k), 'missing ' + k);
    evs.forEach((e, i) => assert.equal(e.seq, i + 1));
    assert.equal(evs.find((e) => e.kind === 'eval').evalName, '整句');
  } finally { svc.dispose(); }
});

test('行程崩潰：狀態 failed，事件含退出碼', async () => {
  const base = tmp('crash'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'crash', { id: 'c1' }));
    await until(() => statusOf(svc, 'c1') === 'failed');
    const errs = allEvents(svc, 'c1').filter((e) => e.kind === 'error');
    assert.equal(errs.length, 1);
    assert.match(errs[0].message, /退出碼 3/);
  } finally { svc.dispose(); }
});

test('取消正在跑的工作：行程被殺且無殘留', async () => {
  const base = tmp('cancel'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'hang', { id: 'h1' }));
    await until(() => svc.pidOf('h1'));
    const pid = svc.pidOf('h1');
    assert.equal(pidAlive(pid), true);
    const r = svc.cancel('h1');
    assert.equal(r.ok, true); assert.equal(r.state, 'cancelled'); assert.equal(r.processLeft, false);
    await until(() => !pidAlive(pid));
    assert.equal(statusOf(svc, 'h1'), 'cancelled');
    assert.equal(svc.cancel('h1').alreadyFinished, true);
  } finally { svc.dispose(); }
});

test('排隊中的工作可取消；一次只跑一個', async () => {
  const base = tmp('queue'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'hang', { id: 'q1' }));
    await until(() => svc.pidOf('q1'));
    const r2 = svc.start(jobSpec(base, 'ok', { id: 'q2' }));
    assert.equal(r2.state, 'queued');
    assert.equal(svc.status('q2').job.state, 'queued');
    assert.equal(svc.cancel('q2').state, 'cancelled');
    svc.cancel('q1');
  } finally { svc.dispose(); }
});

test('重啟後找回：行程還活著就重新接上；行程已不在就收尾', async () => {
  const base = tmp('recover');
  const a = createTrainingService(svcOpts(base));
  const spec = jobSpec(base, 'hang', { id: 'r1' });
  a.start(spec);
  const pid = await until(() => a.pidOf('r1'));
  a.dispose(); // 模擬應用程式關閉（不殺行程）
  const b = createTrainingService(svcOpts(base));
  try {
    const st = b.status('r1');
    assert.equal(st.ok, true);
    assert.equal(st.job.state, 'running');
    assert.equal(b.pidOf('r1'), pid);
    assert.equal(pidAlive(pid), true);
    assert.equal(b.cancel('r1').state, 'cancelled');
    await until(() => !pidAlive(pid));
  } finally { b.dispose(); }

  // 行程已不在、狀態檔仍寫 running → 收尾為 failed
  const c = tmp('recover-dead');
  fs.mkdirSync(path.join(c, 'jobs', 'dead1'), { recursive: true });
  const runDir = path.join(c, 'rd'); fs.mkdirSync(runDir);
  const norm = normalizeJob({ runDir: runDir, data: path.join(c, 'mode-ok'), steps: 5 }).job;
  fs.writeFileSync(path.join(c, 'jobs', 'dead1', 'state.json'), JSON.stringify({ id: 'dead1', status: 'running', pid: 2147483000, step: 2, total: 5, spec: norm, runDir: runDir, startedAt: 1 }));
  const d = createTrainingService(svcOpts(c));
  try {
    assert.equal(d.status('dead1').job.state, 'lost');
    assert.match(d.status('dead1').job.error, /重啟/);
  } finally { d.dispose(); }
});

test('輸出 100 MB 垃圾：超過上限就停止行程，事件檔仍有界', async () => {
  const base = tmp('garbage');
  const svc = createTrainingService(svcOpts(base, { rawMaxBytes: 4 * 1024 * 1024 }));
  try {
    svc.start(jobSpec(base, 'garbage', { id: 'g1' }));
    await until(() => ['failed', 'done'].includes(statusOf(svc, 'g1')), 60000);
    assert.equal(statusOf(svc, 'g1'), 'failed');
    const evs = allEvents(svc, 'g1');
    assert.ok(evs.length < 20, 'events bounded: ' + evs.length);
    assert.ok(evs.some((e) => /輸出超過上限/.test(e.message || '')));
    const dir = path.join(base, 'jobs', 'g1', 'events');
    for (const f of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, f)).size <= 1024 * 1024 + 4096);
    // 注意：假行程很快就寫完 100 MB 並結束，所以這裡驗的是「服務端讀取有上限、事件有上限、狀態正確」，
    // 不是「行程在寫到一半時被殺」（後者另由 killTree 路徑的逾時測試覆蓋）。
  } finally { svc.dispose(); }
});

test('事件洪水：事件數有上限，超過後只留一筆說明', async () => {
  const base = tmp('flood');
  const svc = createTrainingService(svcOpts(base, { eventOpts: { maxEvents: 300 } }));
  try {
    svc.start(jobSpec(base, 'flood', { id: 'f1', steps: 50000 }));
    await until(() => statusOf(svc, 'f1') === 'done', 60000);
    const evs = allEvents(svc, 'f1');
    assert.ok(evs.length <= 301, 'capped: ' + evs.length);
    assert.ok(evs.some((e) => e.kind === 'anomaly' && /事件數已達上限/.test(e.message)));
  } finally { svc.dispose(); }
});

test('超長單行（200 KB 無換行）被丟棄，後面的合法事件仍被讀到', async () => {
  const base = tmp('longline'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'longline', { id: 'l1' }));
    await until(() => statusOf(svc, 'l1') === 'done');
    const evs = allEvents(svc, 'l1');
    assert.ok(evs.some((e) => e.kind === 'step' && e.step === 1));
    for (const e of evs) assert.ok(JSON.stringify(e).length < 2048);
  } finally { svc.dispose(); }
});

test('錯誤訊息遮罩與截斷：金鑰、家目錄、信箱遮掉，長度有上限', async () => {
  const base = tmp('secret'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'secret', { id: 's1' }));
    await until(() => statusOf(svc, 's1') === 'failed');
    const e = allEvents(svc, 's1').find((x) => x.kind === 'error');
    assert.doesNotMatch(e.message, /abc123secret|AAAAAAAAAAAA|alice|example\.com/);
    assert.ok(e.message.length <= 300);
  } finally { svc.dispose(); }
});

test('同一工作重複 start 去重；同一 runDir 不能同時跑兩個', async () => {
  const base = tmp('dup'); const svc = createTrainingService(svcOpts(base));
  try {
    const spec = jobSpec(base, 'hang', { id: 'd1' });
    assert.equal(svc.start(spec).ok, true);
    const again = svc.start(spec);
    assert.equal(again.duplicate, true);
    const other = svc.start(Object.assign({}, spec, { id: 'd2' }));
    assert.equal(other.ok, false); assert.equal(other.code, 'RUNDIR_BUSY');
    svc.cancel('d1');
  } finally { svc.dispose(); }
});

test('檢查點：有檢查點卻沒要求續訓就拒絕；設定不符拒絕續訓', async () => {
  const base = tmp('ckpt'); const svc = createTrainingService(svcOpts(base));
  try {
    const spec = jobSpec(base, 'ok', { id: 'k1' });
    fs.mkdirSync(path.join(spec.runDir, 'step00000100'));
    const r1 = svc.start(spec);
    assert.equal(r1.code, 'CHECKPOINT_EXISTS');
    fs.writeFileSync(path.join(spec.runDir, 'service-config.json'), JSON.stringify({ hash: 'deadbeef' }));
    const r2 = svc.start(Object.assign({}, spec, { id: 'k2', resume: true }));
    assert.equal(r2.code, 'CONFIG_MISMATCH');
  } finally { svc.dispose(); }
});

test('續訓設定相同就接受（只改步數）', async () => {
  const base = tmp('resume-ok'); const svc = createTrainingService(svcOpts(base));
  try {
    const spec = jobSpec(base, 'ok', { id: 'ro1' });
    const { configHash, normalizeJob: nj } = require('../training-service.js');
    fs.mkdirSync(path.join(spec.runDir, 'step00000100'));
    fs.writeFileSync(path.join(spec.runDir, 'service-config.json'), JSON.stringify({ hash: configHash(nj(spec).job) }));
    const r = svc.start(Object.assign({}, spec, { resume: true, steps: 9 }));
    assert.equal(r.ok, true, JSON.stringify(r));
    await until(() => statusOf(svc, 'ro1') === 'done');
  } finally { svc.dispose(); }
});

test('逾時：超過 timeoutMs 就殺行程並標記失敗', async () => {
  const base = tmp('timeout'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'hang', { id: 't1', timeoutMs: 1000 }));
    await until(() => statusOf(svc, 't1') === 'failed', 15000);
    assert.match(svc.status('t1').job.error, /逾時/);
  } finally { svc.dispose(); }
});

test('心跳遺失：長時間無輸出時記一次 anomaly（行程仍保留）', async () => {
  const base = tmp('stale'); const svc = createTrainingService(svcOpts(base, { staleMs: 200 }));
  try {
    svc.start(jobSpec(base, 'hang', { id: 'hb1' }));
    await until(() => allEvents(svc, 'hb1').some((e) => /心跳遺失/.test(e.message || '')), 15000);
    const n = allEvents(svc, 'hb1').filter((e) => /心跳遺失/.test(e.message || '')).length;
    assert.equal(n, 1);
    svc.cancel('hb1');
  } finally { svc.dispose(); }
});

test('事件檔輪替：舊事件被刪，readEvents 回報 truncatedFrom', () => {
  const base = tmp('rotate');
  const lg = new EventLog(path.join(base, 'ev'), { maxFileBytes: 400, maxFiles: 3 });
  for (let i = 0; i < 60; i++) lg.append({ job: 'x', kind: 'step', step: i, total: 60 });
  const files = fs.readdirSync(path.join(base, 'ev')).filter((f) => f.endsWith('.jsonl'));
  assert.ok(files.length <= 3, files.join(','));
  const r = lg.read(1, 50);
  assert.ok(r.truncatedFrom > 1);
  assert.equal(r.events[0].seq, r.truncatedFrom);
  const r2 = lg.read(r.lastSeq - 2, 5);
  assert.equal(r2.events[0].seq, r.lastSeq - 2);
  assert.equal(r2.more, false);
});

test('讀事件分頁：nextSeq 接續、limit 有上限、序號連續', () => {
  const base = tmp('page');
  const lg = new EventLog(path.join(base, 'ev'), {});
  for (let i = 0; i < 25; i++) lg.append({ job: 'x', kind: 'step', step: i, total: 25 });
  const a = lg.read(0, 10);
  const b = lg.read(a.nextSeq, 10);
  const c = lg.read(b.nextSeq, 10);
  assert.equal(a.events.length, 10); assert.equal(b.events.length, 10); assert.equal(c.events.length, 5);
  assert.equal(c.more, false);
  assert.deepEqual([...a.events, ...b.events, ...c.events].map((e) => e.seq), Array.from({ length: 25 }, (_, i) => i + 1));
});

test('磁碟寫失敗：降級、只記錄一次、之後不循環', () => {
  const base = tmp('disk');
  const notes = [];
  const lg = new EventLog(path.join(base, 'ev'), { onError: (m) => notes.push(m) });
  lg.append({ job: 'x', kind: 'step', step: 1, total: 2 });
  // 把 active 檔換成目錄，之後的寫入會失敗
  fs.unlinkSync(path.join(base, 'ev', 'events.jsonl'));
  fs.mkdirSync(path.join(base, 'ev', 'events.jsonl'));
  const r1 = lg.append({ job: 'x', kind: 'step', step: 2, total: 2 });
  const r2 = lg.append({ job: 'x', kind: 'step', step: 3, total: 2 });
  assert.equal(r1.ok, false); assert.equal(r2.code, 'LOG_DEGRADED');
  assert.equal(notes.length, 1);
  assert.equal(lg.degraded, true);
});

test('非法輸入一律回結構化錯誤，不拋例外', () => {
  const base = tmp('bad'); const svc = createTrainingService(svcOpts(base));
  try {
    assert.equal(svc.start(undefined).code, 'BAD_SPEC');
    assert.equal(svc.start(null).code, 'BAD_SPEC');
    assert.equal(svc.start({ runDir: 'relative', data: 'x', steps: 1 }).code, 'BAD_PATH');
    assert.equal(svc.start({ runDir: path.join(base, 'a'), data: path.join(base, 'b'), steps: -1 }).code, 'BAD_STEPS');
    assert.equal(svc.start({ runDir: path.join(base, 'a'), data: path.join(base, 'b'), steps: 5, pred: 'rm -rf' }).code, 'BAD_PRED');
    assert.equal(svc.start({ runDir: path.join(base, 'a'), data: path.join(base, 'b'), steps: 5, id: '../x' }).code, 'BAD_ID');
    assert.equal(svc.cancel('../x').code, 'BAD_ID');
    assert.equal(svc.cancel('nope').code, 'NOT_FOUND');
    assert.equal(svc.status('nope').code, 'NOT_FOUND');
    assert.equal(svc.readEvents('nope', 0, 5).code, 'NOT_FOUND');
    assert.equal(svc.list().ok, true);
  } finally { svc.dispose(); }
});

test('readEvents 的 limit 與 fromSeq 有上限檢查', () => {
  const base = tmp('lim'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'ok', { id: 'lm1' }));
    assert.equal(svc.readEvents('lm1', 0, 1000).code, 'BAD_LIMIT');
    assert.equal(svc.readEvents('lm1', -1, 5).code, 'BAD_SEQ');
  } finally { svc.dispose(); }
});

const VIEW_KEYS = ['error', 'id', 'lastLoss', 'startedAt', 'state', 'step', 'totalSteps', 'updatedAt'];

test('對外欄位固定：status 與 list 只有七個欄位，error ≤200 字元', async () => {
  const base = tmp('view'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'ok', { id: 'v1' }));
    await until(() => statusOf(svc, 'v1') === 'done');
    const s = svc.status('v1').job;
    assert.deepEqual(Object.keys(s).sort(), VIEW_KEYS);
    assert.equal(s.state, 'done'); assert.equal(s.totalSteps, 5); assert.equal(s.step, 5);
    assert.equal(s.lastLoss, 0.2); assert.equal(s.error, null);
    const l = svc.list();
    assert.equal(l.ok, true);
    assert.deepEqual(Object.keys(l.jobs[0]).sort(), VIEW_KEYS);
  } finally { svc.dispose(); }

  const base2 = tmp('view-err'); const svc2 = createTrainingService(svcOpts(base2));
  try {
    svc2.start(jobSpec(base2, 'secret', { id: 'v2' }));
    await until(() => statusOf(svc2, 'v2') === 'failed');
    const e = svc2.status('v2').job.error;
    assert.equal(typeof e, 'string'); assert.ok(e.length <= 200, 'error length ' + e.length);
  } finally { svc2.dispose(); }
});

test('cancel 冪等：重複取消不出錯，已完成的工作取消也回 ok', async () => {
  const base = tmp('idem'); const svc = createTrainingService(svcOpts(base));
  try {
    svc.start(jobSpec(base, 'hang', { id: 'i1' }));
    await until(() => svc.pidOf('i1'));
    const first = svc.cancel('i1');
    assert.equal(first.ok, true); assert.equal(first.state, 'cancelled');
    const second = svc.cancel('i1');
    assert.equal(second.ok, true); assert.equal(second.alreadyFinished, true); assert.equal(second.state, 'cancelled');
    svc.start(jobSpec(base, 'ok', { id: 'i2' }));
    await until(() => statusOf(svc, 'i2') === 'done');
    assert.equal(svc.cancel('i2').ok, true);
    assert.equal(svc.status('i2').job.state, 'done');
  } finally { svc.dispose(); }
});
