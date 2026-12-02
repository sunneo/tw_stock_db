// node renderer/src/training-bridge/feedback_service.test.js
// 背景服務的呼叫包裝與畫面：服務丟 'No handler registered' 等原始錯誤時，使用者可見文字不得含原始字串；
// 不顯示假資料；輪詢指數退避（上限）；服務恢復後自動回到正常；重試鈕；診斷訊息去重與計數。
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var F = require('./feedback_core.js');

var results = [];
var pending = [];
function t(name, fn) { pending.push({ name: name, fn: fn }); }
var FORBIDDEN = /Error invoking|No handler|fa:trainsvc|remote method/;
var RAW = "Error invoking remote method 'fa:trainsvc:list': Error: No handler registered for 'fa:trainsvc:list'";

function fakeDoc() {
  function el(tag) {
    var node = { tag: tag, children: [], style: {}, attrs: {}, className: '', value: undefined };
    var txt = '';
    Object.defineProperty(node, 'textContent', {
      get: function () { return txt; },
      set: function (v) { txt = String(v); if (txt === '') node.children.length = 0; },
      enumerable: true, configurable: true
    });
    node.appendChild = function (c) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); node.children.push(c); return c; };
    node.insertBefore = function (c, ref) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); var i = ref ? node.children.indexOf(ref) : node.children.length; if (i < 0) i = node.children.length; node.children.splice(i, 0, c); return c; };
    node.removeChild = function (c) { var i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); return c; };
    node.setAttribute = function (k, v) { node.attrs[k] = String(v); };
    node.allText = function () { return txt + node.children.map(function (c) { return c.allText(); }).join(' '); };
    return node;
  }
  return { createElement: el };
}
function nodes(root, pred, out) {
  out = out || [];
  if (pred(root)) out.push(root);
  (root.children || []).forEach(function (c) { nodes(c, pred, out); });
  return out;
}
function flush() { return new Promise(function (r) { setImmediate(r); }).then(function () { return new Promise(function (r) { setImmediate(r); }); }); }

// 假計時器：setTimeout 只記下來，由測試決定何時執行
function timers() {
  var q = [], cleared = 0;
  return {
    setTimeout: function (f, ms) { q.push({ f: f, ms: ms, id: q.length + 1 }); return q[q.length - 1].id; },
    clearTimeout: function () { cleared++; },
    pending: q, cleared: function () { return cleared; },
    fire: function () { var x = q.shift(); if (!x) return null; x.f(); return x.ms; }
  };
}

function panel(svc, pollMs) {
  var clock = { t: 1000 };
  var doc = fakeDoc();
  var st = F.createStore({ now: function () { return clock.t; }, max: 200 });
  var diag = [];
  var src = F.createTaskSource(svc, { diag: function (raw, human) { diag.push({ raw: raw, human: human }); } });
  var tm = timers();
  var pc = F.createMessageCenter(doc, {
    store: st, taskSource: src, now: function () { return clock.t; }, rowH: 44, viewportH: 220,
    pollMs: pollMs || 1000, maxBackoffMs: 60000,
    setTimeout: tm.setTimeout, clearTimeout: tm.clearTimeout
  });
  return { pc: pc, st: st, doc: doc, src: src, tm: tm, diag: diag };
}
function unavail(p) { return nodes(p.pc.el, function (n) { return n.className === 'fa-msgc-unavail'; })[0]; }
function retry(p) { return nodes(p.pc.el, function (n) { return n.className === 'fa-msgc-retry'; })[0]; }
function taskRows(p) { return nodes(p.pc.el, function (n) { return n.className === 'fa-msgc-task'; }); }

t('V1 服務丟 No handler 例外：使用者可見文字不含原始錯誤；顯示「背景服務未載入」一行與重試鈕', function () {
  var calls = 0;
  var p = panel({ list: function () { calls++; throw new Error(RAW); }, status: function () {}, cancel: function () {} });
  p.pc.open();
  return flush().then(function () {
    var visible = p.pc.el.allText();
    assert.ok(!FORBIDDEN.test(visible), '使用者可見文字含原始錯誤：' + visible.slice(0, 200));
    assert.ok(visible.indexOf('背景服務未載入') >= 0, '缺少狀態行');
    assert.strictEqual(unavail(p).style.display, '', '狀態行沒有顯示');
    assert.ok(retry(p), '缺少重試鈕');
    assert.strictEqual(taskRows(p).filter(function (r) { return r.style.display !== 'none'; }).length, 0, '服務不可用時仍顯示任務列（假資料）');
    assert.strictEqual(p.diag.length, 1, '診斷應記一次');
    assert.strictEqual(p.diag[0].raw.indexOf('No handler') >= 0, true, '原始錯誤應交給診斷');
    assert.ok(!FORBIDDEN.test(p.diag[0].human), '人話版本不應含原始字串');
  });
});

t('V2 status／start／cancel 丟原始錯誤：回傳的都是人話，原始字串只進診斷', function () {
  var src = F.createTaskSource({
    list: function () { throw new Error(RAW); },
    status: function () { throw new Error(RAW); },
    cancel: function () { throw new Error(RAW); },
    start: function () { throw new Error(RAW); },
    readEvents: function () { throw new Error(RAW); }
  }, { diag: function () {} });
  return Promise.all([src.status('x'), src.cancel('x'), src.start({}), src.readEvents('x', 0, 10), src.list()]).then(function (r) {
    var texts = [r[0].reason, r[1].message, r[2].message, r[3].message].concat(r[4].length ? [] : []);
    texts.forEach(function (x) { assert.ok(x && !FORBIDDEN.test(x), '含原始錯誤：' + x); });
    assert.strictEqual(r[2].ok, false);
    assert.strictEqual(r[4].length, 0, '失敗時不應產生假任務');
  });
});

t('V3 服務回 {ok:false} 的各種代號都轉成人話（不顯示代號本身）', function () {
  var src = F.createTaskSource({
    list: function () { return { ok: false, code: 'NO_PYTHON', message: 'python not found at C:\\x' }; },
    status: function () { return { ok: false, code: 'NOT_FOUND', message: 'no job' }; },
    cancel: function () { return { ok: false, code: 'NOT_FOUND', message: 'no job' }; },
    start: function () { return { ok: false, code: 'SCRIPT_MISSING', message: 'missing' }; }
  }, { diag: function () {} });
  return src.list().then(function (l) {
    assert.strictEqual(l.length, 0);
    assert.ok(src.health().message.indexOf('背景服務尚未設定執行環境') >= 0, src.health().message);
    return Promise.all([src.status('a'), src.cancel('a'), src.start({})]);
  }).then(function (r) {
    assert.ok(r[0].reason.indexOf('找不到這個背景工作') >= 0 && r[0].reason.indexOf('NOT_FOUND') < 0, r[0].reason);
    assert.strictEqual(r[1].code, 'NOT_FOUND', '代號留在 code 欄位給程式判斷');
    assert.ok(r[2].message.indexOf('背景服務元件不完整') >= 0, r[2].message);
  });
});

t('V4 輪詢退避：失敗時延遲倍增，上限 maxBackoffMs；不會每秒打一次錯誤', function () {
  var calls = 0;
  var p = panel({ list: function () { calls++; throw new Error(RAW); }, status: function () {}, cancel: function () {} }, 1000);
  p.pc.open();
  return flush().then(function () {
    // 逐次執行：每次 fire 之後等待 promise 完成，再取下一個排程的延遲
    return (function loop(n, acc) {
      if (n === 0) return Promise.resolve(acc);
      var ms = p.tm.fire();
      if (ms == null) return Promise.resolve(acc);
      return flush().then(function () { return loop(n - 1, acc.concat([ms])); });
    })(8, []).then(function (seq) {
      assert.ok(seq.length >= 6, '排程次數太少：' + seq.length);
      for (var k = 1; k < seq.length; k++) assert.ok(seq[k] >= seq[k - 1], '延遲沒有遞增：' + seq.join(','));
      assert.ok(seq.every(function (x) { return x <= 60000; }), '超過上限：' + seq.join(','));
      assert.strictEqual(seq[seq.length - 1], 60000, '沒有到達上限：' + seq.join(','));
      assert.ok(calls <= 12, '打了太多次服務：' + calls);
    });
  });
});

t('V5 服務恢復後自動回到正常顯示：列出任務、狀態行隱藏、輪詢回到固定間隔', function () {
  var healthy = false;
  var jobs = [{ id: 'j1', state: 'running', step: 5, totalSteps: 20, lastLoss: 1.5, startedAt: 1, updatedAt: 2 }];
  var p = panel({
    list: function () { if (!healthy) throw new Error(RAW); return { ok: true, jobs: jobs, total: 1, truncated: false }; },
    status: function () {}, cancel: function () {}
  }, 1000);
  p.pc.open();
  return flush().then(function () {
    assert.ok(!!p.pc.el.allText().match(/背景服務未載入/), '一開始應顯示未載入');
    healthy = true;
    var ms = p.tm.fire();
    assert.ok(ms > 1000, '失敗後的延遲應大於固定間隔');
    return flush().then(function () {
      assert.strictEqual(unavail(p).style.display, 'none', '恢復後狀態行沒有隱藏');
      var shown = taskRows(p).filter(function (r) { return r.style.display !== 'none'; });
      assert.strictEqual(shown.length, 1, '恢復後任務列沒有顯示');
      assert.ok(shown[0].allText().indexOf('進行中') >= 0);
      var next = p.tm.fire();
      assert.strictEqual(next, 1000, '恢復後輪詢沒有回到固定間隔：' + next);
    });
  });
});

t('V6 重試鈕：立即重新讀取、重設退避；仍失敗時延遲從第一級重新開始', function () {
  var calls = 0;
  var p = panel({ list: function () { calls++; throw new Error(RAW); }, status: function () {}, cancel: function () {} }, 1000);
  p.pc.open();
  return flush().then(function () {
    p.tm.fire(); return flush().then(function () {
      p.tm.fire(); return flush().then(function () {
        var before = calls;
        retry(p).onclick();
        return flush().then(function () {
          assert.strictEqual(calls, before + 1, '重試沒有立即讀取');
          assert.ok(p.tm.cleared() >= 1, '重試沒有取消原本的排程');
          var first = p.tm.pending[p.tm.pending.length - 1];
          assert.strictEqual(first.ms, 2000, '重試後退避沒有重設（第一級應為 2 倍間隔）：' + first.ms);
        });
      });
    });
  });
});

t('V7 診斷去重：同一錯誤重複 100 次只記一則系統診斷，並計數（wire 層）', function () {
  var win = { addEventListener: function () {} };
  var src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');
  var block = src.slice(src.indexOf('/* TRAINFB-BEGIN */'), src.indexOf('/* TRAINFB-WIRE-END */') + '/* TRAINFB-WIRE-END */'.length);
  block = block.replace('/* TRAINFB-BEGIN */', '').replace('/* TRAINFB-END */', '');
  var tm = timers();
  var realST = global.setTimeout;
  global.setTimeout = tm.setTimeout;
  new Function('window', 'setTimeout', block + '\nreturn window;')(win, tm.setTimeout);
  var fb = win.FaTrainingFeedback;
  for (var i = 0; i < 100; i++) fb.serviceDiag(RAW, '背景服務尚未就緒，重新啟動 app 後再試');
  global.setTimeout = realST;
  var msgs = fb.store().listMessages().filter(function (m) { return m.source.kind === 'system' && m.source.name === '診斷'; });
  assert.strictEqual(msgs.length, 1, '同一錯誤應只記一則，實際 ' + msgs.length);
  assert.strictEqual(fb.diagnostics()[RAW.slice(0, 200)], 100, '應計數 100 次');
  assert.strictEqual(msgs[0].type, 'error');
  assert.strictEqual(msgs[0].status, 'failed', '診斷應標為失敗，不是完成');
  assert.ok(msgs[0].summary.split('\n')[0].indexOf('背景服務尚未就緒') >= 0, '診斷的第一行應是人話');
});

pending.reduce(function (chain, p) {
  return chain.then(function () {
    return Promise.resolve().then(p.fn).then(function () {
      results.push(true); console.log('  ok   ' + p.name);
    }, function (e) {
      results.push(false); console.log('  FAIL ' + p.name + ' :: ' + (e && e.message));
    });
  });
}, Promise.resolve()).then(function () {
  var pass = results.filter(Boolean).length;
  console.log('\n通過 ' + pass + ' / ' + results.length);
  if (pass !== results.length) process.exit(1);
});
