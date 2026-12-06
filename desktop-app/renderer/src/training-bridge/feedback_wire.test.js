// node renderer/src/training-bridge/feedback_wire.test.js
// 接線測試：從真的 renderer/src/floating-assistant.js 取出 TRAINFB 區塊，在假的 window／假的 FA 實例上執行。
// 驗證：隱藏回合（不產生使用者氣泡）、忙碌只排隊且不取消、回合結束才送、畫面只畫一行折疊的訓練回報、
// 訓練迴圈的包裝（開始／每 N 步／完成／失敗）、工具中途資料不外洩。
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');

var file = path.join(__dirname, '..', 'floating-assistant.js');
var src = fs.readFileSync(file, 'utf8');
var a = src.indexOf('/* TRAINFB-BEGIN */');
var b = src.indexOf('/* TRAINFB-WIRE-END */');
var END = '/* TRAINFB-WIRE-END */';
var results = [];
var names = [];
var pending = [];   // 非同步測試（回傳 Promise 的）依序執行
function t(name, fn) {
  names.push(name);
  pending.push({ name: name, fn: fn });
}

// 假計時器：全域 setTimeout 換成記錄用的版本，測試自己 flush。
function load() {
  var win = {};
  var block = src.slice(a, b + END.length);
  block = block.replace('/* TRAINFB-BEGIN */', '').replace('/* TRAINFB-END */', '');
  var timers = [];
  var st = function (f) { timers.push(f); return timers.length; };
  global.setTimeout = st;
  new Function('window', 'setTimeout', block + '\nreturn window;')(win, st);
  return {
    win: win,
    flush: function () { var guard = 0; while (timers.length && guard++ < 1000) { timers.shift()(); } },
    timers: timers
  };
}

// 假的 FA 實例：messages 與 executeChat 的行為貼近真的（executeChat 會把 system 訊息交給模型，不推使用者氣泡）。
function fakeInst(opts) {
  var o = opts || {};
  var inst = {
    isResponding: !!o.busy, messages: [], turns: [], renders: 0, logs: [], cancelCalls: 0,
    _renderMessageHistory: function () { inst.renders++; },
    _log: function (x) { inst.logs.push(x); },
    _setRespondingState: function (on) { inst.isResponding = !!on; return 'orig'; },
    abort: function () { inst.cancelCalls++; },
    cancel: function () { inst.cancelCalls++; },
    executeChat: function (text, eo) {
      if (o.rejectTurn) return Promise.reject(new Error('turn broke\n    at x (y.js:1)'));
      inst.turns.push({ text: text, opts: eo });
      if (inst.isResponding) return false;                   // 與真的 executeChat 一致：忙碌時不開新回合
      return true;
    }
  };
  return inst;
}

function userBubbles(inst) { return inst.messages.filter(function (m) { return m.role === 'user'; }); }
function feedbackMsgs(inst) { return inst.messages.filter(function (m) { return m._trainFeedback === true; }); }

// 假的 DOM：只實作 renderNode 用到的部分。visibleText 會略過「收合的 details」的內文。
function fakeDoc() {
  function el(tag) {
    var node = { tag: tag, children: [], textContent: '', className: '', style: {}, open: false };
    node.appendChild = function (c) { node.children.push(c); return c; };
    node.setAttribute = function (k, v) { node.attrs = node.attrs || {}; node.attrs[k] = String(v); };
    node.visibleText = function () {
      var out = node.tag === 'details' && !node.open ? '' : node.textContent || '';
      // 收合的 details：只有 summary 可見
      node.children.forEach(function (c) {
        if (node.tag === 'details' && !node.open && c.tag !== 'summary') return;
        out += c.visibleText();
      });
      return out;
    };
    node.allText = function () { return (node.textContent || '') + node.children.map(function (c) { return c.allText(); }).join(''); };
    return node;
  }
  return { createElement: el };
}

console.log('feedback 接線測試（真 floating-assistant.js 的 TRAINFB 區塊）');

t('W1 API：push／attach／renderNode／stats 都在', function () {
  var L = load();
  ['push', 'attach', 'renderNode', 'stats'].forEach(function (k) { assert.strictEqual(typeof L.win.FaTrainingFeedback[k], 'function', k); });
});

t('W2 閒置：事件合併成一則隱藏的 system 訊息，開一回合，不產生使用者氣泡', function () {
  var L = load(), inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  for (var i = 0; i < 20; i++) L.win.FaTrainingFeedback.push({ kind: 'step', step: i, total: 50 });
  L.flush();
  assert.strictEqual(inst.turns.length, 1, '回合數 ' + inst.turns.length);
  assert.deepStrictEqual(inst.turns[0].opts, { trainFeedback: true });
  assert.strictEqual(userBubbles(inst).length, 0, '不得產生使用者訊息');
  var fm = feedbackMsgs(inst);
  assert.strictEqual(fm.length, 1);
  assert.strictEqual(fm[0].role, 'system');
  assert.ok(fm[0].content.indexOf('[系統訊息·訓練回饋]') === 0);
  assert.ok(fm[0].content.length <= 1500);
});

t('W3 忙碌：訓練完成事件到達時回合不被取消、不開新回合、不改訊息', function () {
  var L = load(), inst = fakeInst({ busy: true });
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  L.win.FaTrainingFeedback.push({ kind: 'done', step: 80 });
  L.flush();
  assert.strictEqual(inst.turns.length, 0, '忙碌時不得開回合');
  assert.strictEqual(inst.messages.length, 0, '忙碌時不得寫入訊息');
  assert.strictEqual(inst.cancelCalls, 0, '不得取消回合');
  assert.strictEqual(inst.isResponding, true, '回合狀態被改了');
});

t('W4 回合結束後才送：_setRespondingState(false) 之後排隊的事件才送出', function () {
  var L = load(), inst = fakeInst({ busy: true });
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  L.win.FaTrainingFeedback.push({ kind: 'done', step: 80 });
  L.flush();
  assert.strictEqual(inst.turns.length, 0);
  inst._setRespondingState(false);   // 回合結束
  L.flush();
  assert.strictEqual(inst.turns.length, 1);
  assert.ok(feedbackMsgs(inst)[0].content.indexOf('訓練完成') >= 0);
  assert.strictEqual(inst.cancelCalls, 0);
});

t('W5 畫面：聊天區只一行「訓練回報：N 則新訊息」，點了開訊息中心；摘要與中途工具資料不在聊天區', function () {
  var L = load(), inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  var opened = 0;
  L.win.FaTrainingFeedback.openMessageCenter = function () { opened++; };
  L.win.FaTrainingFeedback.push({ kind: 'eval', evalName: 'A組', score: 0.912, passed: true });
  L.win.FaTrainingFeedback.push({ kind: 'anomaly', message: '損失跳到 1e9' });
  L.win.FaTrainingFeedback.push({ kind: 'error', message: 'TOOLMID_SECRET_123', partial: true });
  L.flush();
  var fm = feedbackMsgs(inst)[0];
  assert.ok(fm, '沒有回報訊息');
  var doc = fakeDoc();
  var node = L.win.FaTrainingFeedback.renderNode(doc, fm);
  assert.ok(node, 'renderNode 沒有回傳節點');
  assert.strictEqual(node.tag, 'button', '應為一行按鈕');
  assert.strictEqual(node.textContent, '訓練回報：1 則新訊息');
  assert.ok(node.allText().indexOf('A組') < 0 && node.allText().indexOf('損失跳到') < 0, '摘要內文進了聊天區');
  assert.ok(node.allText().indexOf('TOOLMID_SECRET_123') < 0, '工具中途資料進了聊天區');
  node.onclick();
  assert.strictEqual(opened, 1, '點了沒有開訊息中心');
  assert.strictEqual(userBubbles(inst).length, 0);
});

t('W6 executeChat 拒絕：被攔下寫一行日誌，不拋出', function () {
  var L = load(), inst = fakeInst({ rejectTurn: true });
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  assert.doesNotThrow(function () { L.win.FaTrainingFeedback.push({ kind: 'done', step: 1 }); L.flush(); });
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    assert.ok(inst.logs.length >= 1 && inst.logs[0].indexOf('開啟回合失敗') >= 0, JSON.stringify(inst.logs));
    assert.ok(inst.logs.every(function (x) { return x.indexOf('at x') < 0; }), '堆疊外洩');
  });
});

t('W7 未 attach 就 push：不拋出，事件留到 attach 後才送（不遺失）', function () {
  var L = load();
  assert.doesNotThrow(function () { L.win.FaTrainingFeedback.push({ kind: 'done', step: 1 }); L.flush(); });
  var inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  assert.strictEqual(inst.turns.length, 1, 'attach 後應送出排隊的事件');
});

t('W8 訓練迴圈包裝：開始、每 N 步、完成都回報；使用者的 onStep 與回傳值不變', function () {
  var L = load(), inst = fakeInst();
  var userSteps = 0, seen = [];
  L.win.FaLlmFullRun = {
    runCudaweb: function (o) {
      for (var k = 1; k <= 250; k++) { o.onStep({ step: k, loss: 2 - k / 1000, ms: 1 }); }
      return Promise.resolve({ records: [], step: 250, marker: 'orig-result' });
    }
  };
  L.win.FaTrainingFeedback.everySteps = 100;
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  return L.win.FaLlmFullRun.runCudaweb({
    job: { steps: 250, lr: 0.001 }, saveCheckpoint: true, rows: [],
    onStep: function (rec) { userSteps++; seen.push(rec.step); }
  }).then(function (res) {
    L.flush();
    assert.strictEqual(userSteps, 250, '使用者 onStep 次數變了');
    assert.strictEqual(res.marker, 'orig-result', '回傳值被改了');
    assert.strictEqual(inst.turns.length, 1, '應合併成一則');
    var body = feedbackMsgs(inst)[0].content;
    assert.ok(body.indexOf('開始訓練：共 250 步') >= 0, body);
    assert.ok(body.indexOf('第 1 步') >= 0 && body.indexOf('第 200 步') >= 0, '缺第一筆或最後一筆損失');
    assert.ok(body.indexOf('損失紀錄共 3 筆') >= 0, '每 100 步應有 1、100、200 三筆（250 步）：' + body);
    assert.ok(body.indexOf('訓練完成（250 步）') >= 0, '缺完成');
    assert.ok(body.length <= 1500);
  });
});

t('W9 校準試跑（saveCheckpoint:false）不回報', function () {
  var L = load(), inst = fakeInst();
  L.win.FaLlmFullRun = { runCudaweb: function (o) { for (var k = 1; k <= 5; k++) o.onStep({ step: k, loss: 1, ms: 1 }); return Promise.resolve({ step: 5 }); } };
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  var before = L.win.FaTrainingFeedback.stats().pushed;
  return L.win.FaLlmFullRun.runCudaweb({ job: { steps: 5 }, saveCheckpoint: false, onStep: function () {} }).then(function () {
    L.flush();
    assert.strictEqual(L.win.FaTrainingFeedback.stats().pushed, before, '校準試跑被回報了');
    assert.strictEqual(inst.turns.length, 0);
  });
});

t('W10 訓練失敗：回報失敗事件，原本的錯誤照常丟出', function () {
  var L = load(), inst = fakeInst();
  L.win.FaLlmFullRun = { runCudaweb: function () { return Promise.reject(new Error('GPU 逾時')); } };
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  return L.win.FaLlmFullRun.runCudaweb({ job: { steps: 3 }, saveCheckpoint: true }).then(function () {
    throw new Error('應該失敗');
  }, function (e) {
    assert.strictEqual(e.message, 'GPU 逾時');
    L.flush();
    assert.ok(feedbackMsgs(inst)[0].content.indexOf('失敗：GPU 逾時') >= 0);
  });
});

t('W11 損失非有限數值：回報異常，不當成正常損失', function () {
  var L = load(), inst = fakeInst();
  L.win.FaLlmFullRun = { runCudaweb: function (o) { o.onStep({ step: 1, loss: NaN, ms: 1 }); return Promise.resolve({ step: 1 }); } };
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  return L.win.FaLlmFullRun.runCudaweb({ job: { steps: 1 }, saveCheckpoint: true, onStep: function () {} }).then(function () {
    L.flush();
    var body = feedbackMsgs(inst)[0].content;
    assert.ok(body.indexOf('異常：第 1 步損失不是有限數值') >= 0, body);
    assert.ok(body.indexOf('NaN') < 0);
  });
});

t('R1 訓練回報：隱藏訊息帶完整內容代號與「還有 N 頁未讀」，訊息庫有一則', function () {
  var L = load(), inst = fakeInst();
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  var ev = [];
  for (var i = 0; i < 400; i++) ev.push({ kind: 'eval', evalName: '樣本' + i, score: i / 400, passed: true });
  ev.forEach(function (e) { L.win.FaTrainingFeedback.push(e); });
  L.flush();
  var fm = feedbackMsgs(inst);
  assert.strictEqual(fm.length, 1, '應合併成一則，實際 ' + fm.length);
  var m = fm[0];
  assert.ok(/^rpt_/.test(m._trainReportId), '缺完整內容代號');
  assert.ok(m.content.indexOf('完整內容代號：' + m._trainReportId) >= 0, '模型看不到代號');
  var N = L.win.FaTrainingFeedback.readPage(m._trainReportId, 1).pages;
  assert.ok(m.content.indexOf('還有 ' + N + ' 頁未讀') >= 0, '摘要沒有明講未讀頁數');
  assert.ok(m.content.length <= 1500);
  assert.strictEqual(L.win.FaTrainingFeedback.store().listMessages().length, 1);
});

t('R2 工具：read_training_page 註冊一次，回傳 JSON，內容與訊息中心讀到的相同', function () {
  var L = load(), regs = [];
  var inst = fakeInst();
  inst.register_openai_tool = function (name, desc, cb, schema) { regs.push({ name: name, cb: cb, schema: schema }); };
  L.win.FaTrainingFeedback.attach(inst);
  L.win.FaTrainingFeedback.attach(inst);   // 重複 attach 不重複註冊
  assert.strictEqual(regs.length, 1);
  assert.strictEqual(regs[0].name, 'read_training_page');
  assert.deepStrictEqual(regs[0].schema.required, ['id', 'page']);
  L.flush();
  for (var i = 0; i < 300; i++) L.win.FaTrainingFeedback.push({ kind: 'eval', evalName: 'g' + i, score: i, passed: true });
  L.flush();
  var id = feedbackMsgs(inst)[0]._trainReportId;
  return regs[0].cb(JSON.stringify({ id: id, page: 1 })).then(function (out) {
    var r = JSON.parse(out);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.page, 1);
    assert.strictEqual(r.text, L.win.FaTrainingFeedback.readPage(id, 1).text, 'AI 與訊息中心內容不同');
    assert.ok(r.text.length <= 1500);
  });
});

t('R3 工具：頁碼越界、代號錯、JSON 壞掉 → 結構化錯誤字串，不拋出', function () {
  var L = load(), regs = [];
  var inst = fakeInst();
  inst.register_openai_tool = function (name, desc, cb) { regs.push(cb); };
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  L.win.FaTrainingFeedback.push({ kind: 'done', step: 1 });
  L.flush();
  var id = feedbackMsgs(inst)[0]._trainReportId;
  var cb = regs[0];
  return Promise.all([
    cb(JSON.stringify({ id: id, page: 99 })),
    cb(JSON.stringify({ id: 'rpt_nope', page: 1 })),
    cb('{not json'),
    cb(JSON.stringify({ id: id, page: '1' }))
  ]).then(function (outs) {
    var codes = outs.map(function (o) { return JSON.parse(o).error.code; });
    assert.deepStrictEqual(codes, ['PAGE_OUT_OF_RANGE', 'UNKNOWN_REPORT', 'BAD_ARGS', 'BAD_PAGE']);
  });
});

t('R4 沒有 document（node）時掛載 UI 不拋出，且 window.readPage 仍可用', function () {
  var L = load(), inst = fakeInst();
  assert.doesNotThrow(function () { L.win.FaTrainingFeedback.attach(inst); });
  assert.strictEqual(typeof L.win.FaTrainingFeedback.openMessageCenter, 'function');
  assert.strictEqual(L.win.FaTrainingFeedback.readPage('rpt_x', 1).error.code, 'UNKNOWN_REPORT');
});

t('R5 AI 的下一步：記成 source=ai 的訊息，replyTo 指向回報；工具的原始回應不進訊息', function () {
  var L = load(), inst = fakeInst();
  inst.executeChat = function (text, eo) {
    inst.turns.push({ text: text, opts: eo });
    inst.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'read_training_page', arguments: '{}' } }] });
    inst.messages.push({ role: 'tool', tool_call_id: 't1', content: '{"ok":true,"text":"RAW_TOOL_SECRET_77 整頁原文"}' });
    inst.messages.push({ role: 'assistant', content: '決定：B 調參後重訓（學習率減半）' });
    return Promise.resolve(true);
  };
  L.win.FaTrainingFeedback.attach(inst);
  L.flush();
  L.win.FaTrainingFeedback.push({ kind: 'start', job: 'jobW', total: 20, lr: 0.0001 });
  L.win.FaTrainingFeedback.push({ kind: 'done', job: 'jobW', step: 20 });
  L.flush();
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    var store = L.win.FaTrainingFeedback.store();
    var list = store.listMessages();
    assert.strictEqual(list.length, 2, '應有回報與 AI 回應兩則，實際 ' + list.length);
    var ai = list.filter(function (m) { return m.source.kind === 'ai'; })[0];
    var tr = list.filter(function (m) { return m.source.kind === 'training-service'; })[0];
    assert.ok(ai && tr, '來源不對');
    assert.strictEqual(tr.source.jobId, 'jobW');
    assert.strictEqual(ai.replyTo, tr.id, 'replyTo 沒有指向回報');
    assert.ok(ai.summary.indexOf('決定：B 調參後重訓') >= 0, 'AI 的決定沒有記下');
    var all = list.map(function (m) { return m.summary; }).join(NL());
    assert.ok(all.indexOf('RAW_TOOL_SECRET_77') < 0, '工具原始回應外洩到訊息');
    assert.ok(store.readPage(ai.reportId, 1).text.indexOf('RAW_TOOL_SECRET_77') < 0, '工具原始回應外洩到分頁');
    assert.ok(ai.summary.length <= 1500);
  });
});

function NL() { return String.fromCharCode(10); }

t('R6 小鈴鐺緊接在「檢查更新」右邊（標題列內）；找不到標題列時才退回浮動位置', function () {
  function mkParent() {
    var kids = [];
    var parent = {
      children: kids,
      insertBefore: function (node, ref) { var i = ref ? kids.indexOf(ref) : kids.length; if (i < 0) i = kids.length; kids.splice(i, 0, node); node.parentNode = parent; return node; },
      appendChild: function (n) { kids.push(n); n.parentNode = parent; return n; }
    };
    return parent;
  }
  var bar = mkParent();
  var upd = { id: 'topbar-update-btn', parentNode: bar };
  var proxy = { id: 'topbar-proxy-status', parentNode: bar };
  upd.nextSibling = proxy;
  bar.children.push(upd, proxy);
  var bodyKids = [];
  var fd = fakeDoc();
  global.document = {
    createElement: fd.createElement,
    getElementById: function (id) { return id === 'topbar-update-btn' ? upd : null; },
    body: { appendChild: function (n) { bodyKids.push(n); return n; } }
  };
  var L = load(), inst = fakeInst();
  try { L.win.FaTrainingFeedback.attach(inst); } finally { delete global.document; }
  // 訊息中心已併入通知中心：標題列只剩原本的兩個節點，不再有第二顆鈴鐺
  assert.strictEqual(bar.children.length, 2, '標題列不應再多一顆訊息中心鈴鐺');
  assert.strictEqual(bar.children[0], upd);
  assert.strictEqual(bar.children[1], proxy);
  assert.strictEqual(bodyKids.length, 1, 'body 只剩「全部訊息」對話框（面板已併入通知中心）');

  var kids2 = [];
  global.document = {
    createElement: fakeDoc().createElement,
    getElementById: function () { return null; },
    body: { appendChild: function (n) { kids2.push(n); return n; } }
  };
  var L2 = load(), inst2 = fakeInst();
  try { L2.win.FaTrainingFeedback.attach(inst2); } finally { delete global.document; }
  assert.ok(!kids2.some(function (n) { return n.className === 'fa-msg-bell'; }), '找不到標題列時也不應再浮出第二顆鈴鐺');
});

// ── N 系列：訊息中心併入通知中心（訓練回報與背景工作寫成 fa.notify 卡片）──
function ticks(n) { var p = Promise.resolve(); for (var i = 0; i < n; i++) p = p.then(function () {}); return p; }
function fakeNotify() {
  var N = { cards: {}, subs: [] };
  N.start = function (s) {
    if (!N.cards[s.id]) N.cards[s.id] = { id: s.id, source: s.source, title: s.title, status: s.queued ? 'queued' : 'running', read: false, message: s.message || '', actions: s.actions || [], progress: s.progress || null };
    else { N.cards[s.id].message = s.message || N.cards[s.id].message; if (s.actions) N.cards[s.id].actions = s.actions; if (s.progress) N.cards[s.id].progress = s.progress; }
    return s.id;
  };
  N.finish = function (id, p) { var c = N.cards[id]; if (c && (c.status === 'running' || c.status === 'queued')) { c.status = 'done'; if (p && p.message) c.message = p.message; } };
  N.fail = function (id, r) { var c = N.cards[id]; if (c && c.status === 'running') { c.status = 'failed'; c.message = r; } };
  N.cancel = function (id, m) { var c = N.cards[id]; if (c && c.status === 'running') { c.status = 'canceled'; c.message = m; } };
  N.remove = function (id) { delete N.cards[id]; };
  N.get = function (id) { return N.cards[id] ? JSON.parse(JSON.stringify(N.cards[id])) : null; };
  N.subscribe = function (fn) { N.subs.push(fn); return function () {}; };
  return N;
}
function pump(L, rounds) {
  var p = Promise.resolve();
  for (var i = 0; i < (rounds || 3); i++) { L.flush(); p = p.then(function () { return ticks(5); }); }
  return p;
}
t('N1 訓練回報變成通知卡片；通知卡片已讀 → 訓練回報也已讀；舊名稱開的是通知面板', function () {
  var L = load(), N = fakeNotify(), ui = { opened: 0, flag: false };
  ui.open = function () { ui.opened++; ui.flag = true; };
  ui.close = function () { ui.flag = false; };
  ui.isOpen = function () { return ui.flag; };
  L.win.faNotify = N; L.win.faNotifyUi = ui;
  L.win.FaTrainingFeedback.attach(fakeInst());
  L.win.FaTrainingFeedback.push({ kind: 'eval', evalName: 'A組', score: 0.912, passed: true });
  return pump(L).then(function () {
    var ids = Object.keys(N.cards).filter(function (k) { return k.indexOf('train-msg-') === 0; });
    assert.strictEqual(ids.length, 1, '訓練回報應有一張通知卡片，實際 ' + ids.length);
    var c = N.cards[ids[0]];
    assert.strictEqual(c.source, '訓練回報');
    assert.strictEqual(c.status, 'done', '卡片應為完成狀態');
    assert.ok(c.actions.some(function (a) { return a.id === 'open'; }), '卡片沒有「查看完整內容」');
    assert.strictEqual(L.win.FaTrainingFeedback.store().unreadCount(), 1, '訓練回報應為未讀');
    c.read = true; N.subs.forEach(function (f) { f(); });   // 通知面板標已讀
    assert.strictEqual(L.win.FaTrainingFeedback.store().unreadCount(), 0, '通知卡片已讀，訓練回報未讀數沒降');
    L.win.FaTrainingFeedback.openMessageCenter();
    assert.strictEqual(ui.opened, 1, '舊的 openMessageCenter 沒有開通知面板');
    assert.strictEqual(L.win.FaTrainingFeedback.messageCenter().isOpen(), true);
    c.actions[0].run();   // 「查看完整內容」→ 全部訊息對話框，不應丟錯
  });
});

t('N2 背景工作：進行中卡片可取消；完成後變完成卡片；上次中斷的卡片遇到仍在跑的工作會重建', function () {
  var L = load(), N = fakeNotify(), cancelled = [], jobs = [{ id: 'job9', state: 'running', step: 5, totalSteps: 10, reason: '' }];
  L.win.faNotify = N;
  L.win.FaTrainingFeedback.__setService({
    list: function () { return Promise.resolve({ ok: true, jobs: JSON.parse(JSON.stringify(jobs)) }); },
    status: function () { return Promise.resolve({ ok: false }); },
    cancel: function (id) { cancelled.push(id); return Promise.resolve({ ok: true, state: 'cancelled' }); }
  });
  L.win.FaTrainingFeedback.attach(fakeInst());
  return pump(L, 2).then(function () {
    var c = N.cards['train-task-job9'];
    assert.ok(c, '沒有背景工作卡片');
    assert.strictEqual(c.status, 'running');
    assert.strictEqual(c.progress.current, 5);
    assert.ok(c.actions.some(function (a) { return a.id === 'cancel'; }), '進行中的工作沒有取消按鈕');
    return c.actions.filter(function (a) { return a.id === 'cancel'; })[0].run();
  }).then(function () {
    assert.deepStrictEqual(cancelled, ['job9'], '取消沒有送到服務');
    jobs[0] = { id: 'job9', state: 'done', step: 10, totalSteps: 10, reason: '' };
    return pump(L, 2);
  }).then(function () {
    assert.strictEqual(N.cards['train-task-job9'].status, 'done', '完成後卡片沒有變完成');
    // 重新載入後：卡片是「已中斷」，工作還在跑 → 重建成進行中
    N.cards['train-task-job2'] = { id: 'train-task-job2', source: '背景工作', title: 'x', status: 'interrupted', read: false, message: '', actions: [], progress: null };
    jobs.push({ id: 'job2', state: 'running', step: 1, totalSteps: 4, reason: '' });
    return pump(L, 2);
  }).then(function () {
    assert.strictEqual(N.cards['train-task-job2'].status, 'running', '中斷的卡片沒有在工作仍在跑時重建');
  });
});

t('N3 全部訊息入口：openAllMessages 存在；沒有 DOM（node）時呼叫不丟錯', function () {
  var L = load();
  assert.strictEqual(typeof L.win.FaTrainingFeedback.openAllMessages, 'function');
  L.win.FaTrainingFeedback.openAllMessages();   // 不丟錯即可
});

// 依序執行（非同步測試需要等）
var chain = Promise.resolve();
pending.forEach(function (p) {
  chain = chain.then(function () {
    return Promise.resolve().then(p.fn).then(function () {
      results.push(true); console.log('  ok   ' + p.name);
    }, function (e) {
      results.push(false); console.log('  FAIL ' + p.name + ' :: ' + (e && e.message));
    });
  });
});
chain.then(function () {
  global.setTimeout = global.setTimeout;
  var pass = results.filter(Boolean).length;
  console.log('\n通過 ' + pass + ' / ' + results.length);
  if (pass !== results.length) process.exit(1);
});
