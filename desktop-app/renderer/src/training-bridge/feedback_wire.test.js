// node renderer/src/training-bridge/feedback_wire.test.js
// 接線測試：從真的 renderer/src/floating-assistant.js 取出 TRAINFB 區塊，在假的 window 與假的 FA 實例上執行。
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');

var file = path.join(__dirname, '..', 'floating-assistant.js');
var src = fs.readFileSync(file, 'utf8');
var a = src.indexOf('/* TRAINFB-BEGIN */');
var b = src.indexOf('/* TRAINFB-WIRE-END */');
var results = [];
var realSetTimeout = global.setTimeout;
function t(name, fn) {
  try { fn(); results.push(true); console.log('  ok   ' + name); }
  catch (e) { results.push(false); console.log('  FAIL ' + name + ' :: ' + (e && e.message)); }
}

function load() {
  var win = {};
  // 只執行 TRAINFB 區塊（不跑整個 FA）；區塊裡的 const 用 Function 包起來取得。
  var block = src.slice(a, b + '/* TRAINFB-WIRE-END */'.length);
  block = block.replace('/* TRAINFB-BEGIN */', '').replace('/* TRAINFB-END */', '');
  var fn = new Function('window', 'setTimeout', block + '\nreturn window;');
  var timers = [];
  var st = function (f) { timers.push(f); return timers.length; };
  // 核心的預設排程用的是全域 setTimeout，所以把全域換成假的（測試內同步觸發）。
  global.setTimeout = st;   // 程式結束前不還原（核心在 push 時才排程）
  fn(win, st);
  return { win: win, timers: timers, flush: function () { var q = timers.splice(0); q.forEach(function (f) { f(); }); } };
}

function fakeInst(opts) {
  var o = opts || {};
  var inst = {
    isResponding: !!o.busy, sent: [], logs: [],
    _submitChatInput: function (input) {
      if (o.throwSubmit) throw new Error('submit broke\n    at x (y.js:1)');
      inst.sent.push(input.value); return Promise.resolve();
    },
    _log: function (t) { inst.logs.push(t); },
    _setRespondingState: function (on) { inst.isResponding = !!on; return 'orig'; }
  };
  return inst;
}

console.log('feedback 接線測試（真 floating-assistant.js 的 TRAINFB 區塊）');

t('區塊存在且 window.FaTrainingFeedback 有 push／attach／stats', function () {
  assert.ok(a > 0 && b > a, '找不到 TRAINFB 區塊');
  var L = load();
  assert.strictEqual(typeof L.win.FaTrainingFeedback.push, 'function');
  assert.strictEqual(typeof L.win.FaTrainingFeedback.attach, 'function');
  assert.strictEqual(typeof L.win.FaTrainingFeedback.stats, 'function');
});

t('閒置：事件經 _submitChatInput 送進對話，且只有一則（合併）', function () {
  var L = load(), inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  for (var i = 0; i < 20; i++) L.win.FaTrainingFeedback.push({ kind: 'step', step: i, total: 50 });
  L.flush();
  assert.strictEqual(inst.sent.length, 1, '實際 ' + inst.sent.length);
  assert.ok(inst.sent[0].indexOf('[系統訊息·訓練回饋]') === 0);
  assert.ok(inst.sent[0].length <= 1500);
});

t('忙碌：只排隊，不送、不改 isResponding（不取消回合）', function () {
  var L = load(), inst = fakeInst({ busy: true });
  L.win.FaTrainingFeedback.attach(inst);
  L.win.FaTrainingFeedback.push({ kind: 'done', step: 3 });
  L.flush();
  assert.strictEqual(inst.sent.length, 0);
  assert.strictEqual(inst.isResponding, true, '回合被改了狀態');
});

t('回合結束（_setRespondingState(false)）後排隊的事件才送出', function () {
  var L = load(), inst = fakeInst({ busy: true });
  L.win.FaTrainingFeedback.attach(inst);
  L.win.FaTrainingFeedback.push({ kind: 'error', message: '磁碟滿了' });
  L.flush();
  assert.strictEqual(inst.sent.length, 0);
  inst._setRespondingState(false);
  L.flush();
  assert.strictEqual(inst.sent.length, 1);
  assert.ok(inst.sent[0].indexOf('失敗：磁碟滿了') >= 0);
});

t('_submitChatInput 丟例外：被攔下，轉成一行日誌，不拋到訓練端', function () {
  var L = load(), inst = fakeInst({ throwSubmit: true });
  L.win.FaTrainingFeedback.attach(inst);
  assert.doesNotThrow(function () { L.win.FaTrainingFeedback.push({ kind: 'done', step: 1 }); L.flush(); });
  assert.ok(inst.logs.length >= 1 && inst.logs[0].indexOf('內部錯誤（已攔下）') >= 0, JSON.stringify(inst.logs));
  assert.ok(inst.logs.every(function (l) { return l.indexOf('at x') < 0; }), '堆疊外洩');
});

t('未 attach 就 push：不拋出、回傳 false 或 true 皆可，但不送', function () {
  var L = load();
  assert.doesNotThrow(function () { L.win.FaTrainingFeedback.push({ kind: 'done', step: 1 }); L.flush(); });
});

t('同一事件重複 push：只送一次（去重經由接線）', function () {
  var L = load(), inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  var ev = { kind: 'eval', evalName: 'A組', score: 0.5, passed: false };
  L.win.FaTrainingFeedback.push(ev); L.win.FaTrainingFeedback.push(ev); L.flush();
  assert.strictEqual(inst.sent.length, 1);
});

global.setTimeout = realSetTimeout;
var pass = results.filter(Boolean).length;
console.log('\n通過 ' + pass + ' / ' + results.length);
if (pass !== results.length) process.exit(1);
