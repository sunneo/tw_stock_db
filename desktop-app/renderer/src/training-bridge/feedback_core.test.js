// node renderer/src/training-bridge/feedback_core.test.js
// 訓練回饋核心的測試（含對抗案例）。每個案例印出名稱與結果，最後印通過數；有失敗就結束碼 1。
'use strict';
var assert = require('assert');
var F = require('./feedback_core.js');

var results = [];
function t(name, fn) {
  try { fn(); results.push({ name: name, ok: true }); console.log('  ok   ' + name); }
  catch (e) { results.push({ name: name, ok: false, err: e }); console.log('  FAIL ' + name + ' :: ' + (e && e.message)); }
}

// 假時鐘＋假計時器：schedule 只記下來，測試自己決定何時觸發。
function fakeClock(start) {
  var clock = { t: start || 1000000, timers: [] };
  clock.now = function () { return clock.t; };
  clock.schedule = function (fn, ms) { var id = { fn: fn, at: clock.t + ms, dead: false }; clock.timers.push(id); return id; };
  clock.fireDue = function () {
    var ran = 0, pending = clock.timers.filter(function (x) { return !x.dead && x.at <= clock.t; });
    clock.timers = clock.timers.filter(function (x) { return !pending.includes(x); });
    pending.forEach(function (x) { x.fn(); ran++; });
    return ran;
  };
  clock.advance = function (ms) { clock.t += ms; return clock.fireDue(); };
  return clock;
}

console.log('feedback_core 測試');

t('大日誌 10MB：摘要仍 ≤1500 且不含日誌內容', function () {
  var big = 'LOGLINE 0123456789 '.repeat(Math.ceil(10 * 1024 * 1024 / 19));
  var out = F.summarize([{ kind: 'step', step: 5, total: 100, logPath: 'C:\\Users\\hungfu.lee\\run\\train.log', log: big }]);
  assert.ok(out.text.length <= 1500, 'len=' + out.text.length);
  assert.ok(out.text.indexOf('LOGLINE') < 0, '日誌內容外洩');
  assert.ok(out.text.indexOf('完整日誌（不進對話）') >= 0, '缺日誌路徑');
  assert.ok(out.text.indexOf('hungfu.lee') < 0, '家目錄未遮罩');
});

t('大量事件（5000 筆評量）：摘要 ≤1500 並寫「還有 N 項」', function () {
  var ev = [];
  for (var i = 0; i < 5000; i++) ev.push({ kind: 'eval', evalName: '組' + i, score: i / 5000, passed: i % 2 === 0 });
  var out = F.summarize(ev);
  assert.ok(out.text.length <= 1500, 'len=' + out.text.length);
  assert.ok(/還有 \d+ 項/.test(out.text), '沒有「還有 N 項」');
});

t('單行超長的失敗訊息：截短並遮罩', function () {
  var msg = 'boom ' + 'x'.repeat(100000) + ' token=abc123SECRET';
  var out = F.summarize([{ kind: 'error', message: msg }]);
  assert.ok(out.text.length <= 1500);
  assert.ok(out.text.indexOf('abc123SECRET') < 0, 'token 外洩');
});

t('100 個事件 1 秒內湧入：合併成一則', function () {
  var clock = fakeClock(), sent = [];
  var fb = F.createFeedback({ send: function (m) { sent.push(m); }, now: clock.now, schedule: clock.schedule });
  for (var i = 0; i < 100; i++) { fb.push({ kind: 'step', step: i, total: 1000 }); clock.t += 10; }
  assert.strictEqual(sent.length, 0, '不應在湧入中途就送');
  clock.advance(1000);
  assert.strictEqual(sent.length, 1, '應合併為一則，實際 ' + sent.length);
  assert.ok(sent[0].length <= 1500);
});

t('節流：每分鐘最多 N 則（N=3），超過的等到窗口滑過才送', function () {
  var clock = fakeClock(), sent = [];
  var fb = F.createFeedback({ send: function (m) { sent.push(m); }, now: clock.now, schedule: clock.schedule, maxPerMinute: 3, coalesceMs: 1000 });
  for (var k = 0; k < 6; k++) { fb.push({ kind: 'step', step: k, total: 100 }); clock.advance(2000); }
  assert.strictEqual(sent.length, 3, '窗口內應只送 3 則，實際 ' + sent.length);
  clock.advance(60000);
  assert.ok(sent.length >= 4, '窗口滑過後應送出剩下的，實際 ' + sent.length);
  assert.ok(sent.length <= 6);
});

t('AI 忙碌：事件只入佇列，不送、不呼叫任何取消', function () {
  var clock = fakeClock(), sent = [], cancelCalls = 0;
  var busy = true;
  var fb = F.createFeedback({
    send: function (m) { sent.push(m); }, isBusy: function () { return busy; },
    now: clock.now, schedule: clock.schedule,
    cancel: function () { cancelCalls++; }, abort: function () { cancelCalls++; }
  });
  for (var i = 0; i < 5; i++) fb.push({ kind: 'loss', step: i, loss: 1 / (i + 1), baseline: 1 });
  clock.advance(5000);
  assert.strictEqual(sent.length, 0, '忙碌時不應送');
  assert.strictEqual(fb.pending(), 5, '應全部留在佇列');
  assert.strictEqual(cancelCalls, 0, '不得取消目前回合');
  busy = false;
  fb.onIdle();
  assert.strictEqual(sent.length, 1, '閒置後應合併送一則');
  assert.strictEqual(fb.pending(), 0);
});

t('送出訊息含封閉的下一步選項 A／B／C', function () {
  var sent = [];
  var fb = F.createFeedback({ send: function (m) { sent.push(m); }, isBusy: function () { return false; }, now: function () { return 0; }, schedule: function (fn) { fn(); return 1; } });
  fb.push({ kind: 'done', step: 80 });
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].indexOf('A 繼續訓練') >= 0 && sent[0].indexOf('B 調參') >= 0 && sent[0].indexOf('C 停止並評量') >= 0);
});

t('處理中的工具回應（partial）不進對話', function () {
  var sent = [];
  var fb = F.createFeedback({ send: function (m) { sent.push(m); }, isBusy: function () { return false; }, now: function () { return 0; }, schedule: function (fn) { fn(); return 1; } });
  var accepted = fb.push({ kind: 'anomaly', message: '半成品 PARTIAL_TOOL_DATA', partial: true });
  assert.strictEqual(accepted, false);
  assert.strictEqual(sent.length, 0, 'partial 被送出了');
  assert.strictEqual(fb.stats().partialDropped, 1);
});

t('摘要只讀白名單欄位：toolOutput／raw／stdout 不外洩', function () {
  var out = F.summarize([{ kind: 'step', step: 3, total: 9, toolOutput: 'TOOL_MIDRESULT_XYZ', raw: 'RAW_XYZ', stdout: 'STDOUT_XYZ' }]);
  assert.ok(out.text.indexOf('TOOL_MIDRESULT') < 0 && out.text.indexOf('RAW_XYZ') < 0 && out.text.indexOf('STDOUT_XYZ') < 0);
});

t('遮罩：金鑰、Bearer、密碼、信箱、家目錄', function () {
  var r = F.redact('key sk-ABCDEFGH12345678 bearer abc.def password=hunter2 mail a.b@c.com C:\\Users\\hungfu.lee\\x');
  assert.ok(r.indexOf('ABCDEFGH') < 0 && r.indexOf('abc.def') < 0 && r.indexOf('hunter2') < 0 && r.indexOf('a.b@c.com') < 0 && r.indexOf('hungfu.lee') < 0, r);
});

t('send 丟例外：被攔下、轉成一行錯誤、不拋出、不中斷', function () {
  var errs = [];
  var fb = F.createFeedback({
    send: function () { throw new Error('網路斷了\n    at Object.<anonymous> (x.js:1)'); },
    isBusy: function () { return false; }, now: function () { return 0; }, schedule: function (fn) { fn(); return 1; },
    onError: function (s) { errs.push(s); }
  });
  assert.doesNotThrow(function () { fb.push({ kind: 'done', step: 1 }); });
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].indexOf('內部錯誤（已攔下）') >= 0);
  assert.ok(errs[0].indexOf('\n') < 0 && errs[0].indexOf('at Object') < 0, '堆疊外洩');
});

t('事件物件的 getter 丟例外：push 不拋出', function () {
  var errs = [];
  var fb = F.createFeedback({ send: function () {}, isBusy: function () { return false; }, onError: function (s) { errs.push(s); }, now: function () { return 0; }, schedule: function (fn) { fn(); return 1; } });
  var evil = { get kind() { throw new Error('boom getter'); } };
  assert.doesNotThrow(function () { assert.strictEqual(fb.push(evil), false); });
  assert.strictEqual(errs.length, 1);
});

t('isBusy 丟例外：被攔下', function () {
  var errs = [];
  var fb = F.createFeedback({ send: function () {}, isBusy: function () { throw new Error('busy check failed'); }, onError: function (s) { errs.push(s); } });
  assert.doesNotThrow(function () { fb.push({ kind: 'done', step: 1 }); });
  assert.ok(errs.length >= 1);
});

t('同一事件重送：去重只送一次', function () {
  var clock = fakeClock(), sent = [];
  var fb = F.createFeedback({ send: function (m) { sent.push(m); }, now: clock.now, schedule: clock.schedule });
  var ev = { kind: 'eval', evalName: 'A組', score: 0.91, passed: true };
  fb.push(ev); fb.push(ev); fb.push(Object.assign({}, ev));
  clock.advance(5000);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(fb.stats().deduped, 2);
  assert.ok(sent[0].indexOf('A組') >= 0);
});

t('缺欄位與 NaN：寫「未量」而不是 NaN', function () {
  var out = F.summarize([{ kind: 'loss', step: NaN, loss: 'oops', baseline: undefined }]);
  assert.ok(out.text.indexOf('NaN') < 0 && out.text.indexOf('未量') >= 0, out.text);
});

t('未知 kind 與非物件：丟棄計數、不拋出', function () {
  var out = F.summarize([null, 42, { kind: 'hack' }, { kind: 'done', step: 2 }]);
  assert.strictEqual(out.dropped, 3);
  assert.ok(out.text.indexOf('訓練完成') >= 0);
});

t('buildMessage：整體 ≤1500（即使摘要超長）', function () {
  var huge = 'y'.repeat(5000);
  var msg = F.buildMessage(huge);
  assert.ok(msg.length <= F.MAX_CHARS, 'len=' + msg.length);
  assert.ok(msg.indexOf('A 繼續訓練') >= 0, '封閉選項被截掉');
});

t('佇列上限：事件爆量時丟最舊的並計數', function () {
  var clock = fakeClock();
  var fb = F.createFeedback({ send: function () {}, isBusy: function () { return true; }, now: clock.now, schedule: clock.schedule, maxQueue: 10 });
  for (var i = 0; i < 50; i++) fb.push({ kind: 'step', step: i, total: 99 });
  assert.strictEqual(fb.pending(), 10);
  assert.strictEqual(fb.stats().queueDropped, 40);
});

var pass = results.filter(function (r) { return r.ok; }).length;
console.log('\n通過 ' + pass + ' / ' + results.length);
if (pass !== results.length) process.exit(1);
