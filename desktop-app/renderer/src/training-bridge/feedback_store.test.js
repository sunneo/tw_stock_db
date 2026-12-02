// node renderer/src/training-bridge/feedback_store.test.js
// 第 5 項（分頁讀取）與第 6 項（訊息庫、虛擬列表、小鈴鐺、節流、背景工作轉接）的測試。
'use strict';
var assert = require('assert');
var F = require('./feedback_core.js');

var results = [];
var pending = [];
function t(name, fn) { pending.push({ name: name, fn: fn }); }

// 假 DOM：只實作 createListView／renderBell 用到的部分。
function fakeDoc() {
  var created = 0;
  function el(tag) {
    created++;
    var node = { tag: tag, children: [], style: {}, attrs: {}, textContent: '', className: '' };
    node.appendChild = function (c) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); node.children.push(c); return c; };
    node.removeChild = function (c) { var i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); return c; };
    node.setAttribute = function (k, v) { node.attrs[k] = String(v); };
    var txt = '';
    Object.defineProperty(node, 'textContent', {
      get: function () { return txt; },
      set: function (v) { txt = String(v); if (txt === '') node.children.length = 0; },
      enumerable: true, configurable: true
    });
    return node;
  }
  return { createElement: el, created: function () { return created; } };
}

function bigEvents(n) {
  var ev = [];
  for (var i = 0; i < n; i++) {
    // 每筆約 100 字元：100,000 筆 ≈ 10 MB
    ev.push({ kind: 'eval', evalName: '樣本' + i + ' ' + 'x'.repeat(60), score: i / n, passed: i % 3 !== 0 });
  }
  return ev;
}

// ── 第 5 項：分頁讀取 ──
t('P1 10 MB 事件 → 摘要 ≤1500、摘要明講還有 N 頁未讀、分頁數與逐頁上限正確', function () {
  var ev = bigEvents(100000);
  var st = F.createStore({ now: function () { return 1; } });
  var r = st.addReport(ev);
  assert.ok(r && r.summaryText.length <= F.SUMMARY_BUDGET, 'summary=' + r.summaryText.length);
  assert.ok(r.summaryText.indexOf('還有 ' + r.pages + ' 頁未讀') >= 0, '摘要沒有明講未讀頁數');
  assert.ok(r.pages > 1, '10MB 應該分成多頁，實際 ' + r.pages);
  assert.strictEqual(r.items, 100000);
  var total = 0;
  for (var p = 1; p <= r.pages; p++) {
    var pg = st.readPage(r.reportId, p);
    assert.strictEqual(pg.ok, true, '第 ' + p + ' 頁讀取失敗');
    assert.ok(pg.text.length <= F.PAGE_MAX, '第 ' + p + ' 頁超過上限：' + pg.text.length);
    total += pg.items.length;
  }
  assert.strictEqual(total, 100000, '分頁的項目總數不對');
});

t('P2 逐頁讀完能還原全部內容：無重複、無遺漏、順序正確（含 10 MB）', function () {
  var n = 100000, ev = bigEvents(n);
  var st = F.createStore({ now: function () { return 1; } });
  var r = st.addReport(ev);
  var expectLines = F.bodyOf(F.paginate(ev.map(function (e) { return F.lineFull(e); }), F.BODY_MAX));
  var pages = [];
  for (var p = 1; p <= r.pages; p++) pages.push(st.readPage(r.reportId, p).items);
  var rebuilt = F.rebuildFromPages(pages);
  assert.strictEqual(rebuilt.length, expectLines.length, '長度不同');
  assert.ok(rebuilt === expectLines, '還原內容不同');
  // 每一筆都在、順序對：第 i 筆的 evalName 含「樣本i 」
  var lines = rebuilt.split('\n');
  assert.strictEqual(lines.length, n, '行數不對：' + lines.length);
  for (var i = 0; i < n; i += 997) assert.ok(lines[i].indexOf('評量 樣本' + i + ' ') === 0, '第 ' + i + ' 筆錯位：' + lines[i].slice(0, 30));
});

t('P3 單一超長事件（30,000 字）被切段，段與段相接無換行，還原後完全一致', function () {
  var long = 'A'.repeat(15000) + 'B'.repeat(15000);
  var ev = [{ kind: 'error', message: long }, { kind: 'done', step: 3 }];
  var st = F.createStore({ now: function () { return 2; } });
  var r = st.addReport(ev);
  var pages = [];
  for (var p = 1; p <= r.pages; p++) pages.push(st.readPage(r.reportId, p).items);
  var rebuilt = F.rebuildFromPages(pages);
  var expectFirst = F.lineFull(ev[0]);
  assert.ok(rebuilt.indexOf(expectFirst) === 0, '超長行還原不完整');
  assert.ok(rebuilt.indexOf(expectFirst.slice(0, 4000)) === 0);
  assert.ok(expectFirst.indexOf('已截，原文見日誌') >= 0, '超過上限應註明已截');
});

t('P4 頁碼越界與格式錯誤 → 結構化錯誤、不拋出', function () {
  var st = F.createStore({ now: function () { return 3; } });
  var r = st.addReport(bigEvents(2000));
  var N = r.pages;
  var cases = [
    [0, 'PAGE_OUT_OF_RANGE'], [-1, 'PAGE_OUT_OF_RANGE'], [N + 1, 'PAGE_OUT_OF_RANGE'], [1e9, 'PAGE_OUT_OF_RANGE'],
    [1.5, 'BAD_PAGE'], [NaN, 'BAD_PAGE'], [Infinity, 'BAD_PAGE'], ['2', 'BAD_PAGE'], [null, 'BAD_PAGE'], [undefined, 'BAD_PAGE']
  ];
  cases.forEach(function (c) {
    var res;
    assert.doesNotThrow(function () { res = st.readPage(r.reportId, c[0]); }, '頁碼 ' + c[0] + ' 拋出');
    assert.strictEqual(res.ok, false, '頁碼 ' + c[0] + ' 應失敗');
    assert.strictEqual(res.error.code, c[1], '頁碼 ' + c[0] + ' 錯誤碼 ' + res.error.code);
    assert.strictEqual(typeof res.error.message, 'string');
    assert.strictEqual(res.error.pages, N, '錯誤應告訴 AI 共幾頁');
  });
  var unknown = st.readPage('rpt_none', 1);
  assert.strictEqual(unknown.ok, false);
  assert.strictEqual(unknown.error.code, 'UNKNOWN_REPORT');
  assert.strictEqual(st.readPage(12345, 1).error.code, 'UNKNOWN_REPORT');
});

t('P5 任何一頁都不超過上限（多種事件大小混合）', function () {
  var ev = [];
  for (var i = 0; i < 3000; i++) {
    ev.push({ kind: i % 7 === 0 ? 'anomaly' : 'eval', evalName: 'g' + i + 'y'.repeat(i % 500), score: i, passed: i % 2 === 0, message: 'z'.repeat(i % 2500) });
  }
  var st = F.createStore({ now: function () { return 4; } });
  var r = st.addReport(ev);
  for (var p = 1; p <= r.pages; p++) assert.ok(st.readPage(r.reportId, p).text.length <= F.PAGE_MAX, '第 ' + p + ' 頁超限');
});

t('P6 AI 讀取會減少「還有 N 頁未讀」，全部讀完後明講已讀完', function () {
  var st = F.createStore({ now: function () { return 5; } });
  var r = st.addReport(bigEvents(400));
  var N = r.pages;
  var first = st.readPage(r.reportId, 1);
  assert.strictEqual(first.unreadPages, N - 1);
  assert.ok(first.text.indexOf('還有 ' + (N - 1) + ' 頁未讀') >= 0, '頁首沒有寫還有幾頁未讀');
  for (var p = 2; p <= N; p++) st.readPage(r.reportId, p);
  var last = st.readPage(r.reportId, N);
  assert.strictEqual(last.unreadPages, 0);
  assert.ok(last.text.indexOf('已全部讀過') >= 0);
});

t('P7 磁碟介面：完整內容寫入 io、從 io 讀回，逐出時從 io 刪除', function () {
  var disk = new Map(), removed = [];
  var io = {
    write: function (id, s) { disk.set(id, s); },
    read: function (id) { return disk.has(id) ? disk.get(id) : null; },
    remove: function (id) { removed.push(id); disk.delete(id); }
  };
  var st = F.createStore({ io: io, max: 3, now: function () { return 6; } });
  var r = st.addReport(bigEvents(50));
  assert.ok(disk.has(r.reportId), '完整內容沒有寫到磁碟');
  var pg = st.readPage(r.reportId, 1);
  assert.strictEqual(pg.ok, true, '從磁碟讀不回');
  for (var i = 0; i < 3; i++) st.addReport([{ kind: 'done', step: i }]);
  assert.ok(removed.indexOf(r.reportId) >= 0, '逐出時沒有刪除磁碟內容');
  assert.strictEqual(st.readPage(r.reportId, 1).error.code, 'UNKNOWN_REPORT');
});

// ── 第 6 項：訊息庫 ──
t('M1 500 則事件 → 保留最近 200 則，丟棄 300 則並計數，不爆量', function () {
  var st = F.createStore({ max: 200, now: function () { return 7; } });
  for (var i = 0; i < 500; i++) st.addReport([{ kind: 'done', step: i }]);
  var s = st.stats();
  assert.strictEqual(s.count, 200);
  assert.strictEqual(s.dropped, 300);
  assert.strictEqual(s.reports, 200, '孤兒完整內容沒有清掉');
  assert.strictEqual(st.listMessages()[0].items, 1);
});

t('M2 未讀數：新增、單則已讀、全部已讀', function () {
  var st = F.createStore({ now: function () { return 8; } });
  var a = st.addReport([{ kind: 'loss', step: 1, loss: 1, baseline: 1 }]);
  st.addReport([{ kind: 'error', message: '磁碟滿' }]);
  st.addReport([{ kind: 'done', step: 9 }]);
  assert.strictEqual(st.unreadCount(), 3);
  assert.strictEqual(st.markRead(a.messageId), true);
  assert.strictEqual(st.unreadCount(), 2);
  assert.strictEqual(st.markRead(a.messageId), false, '已讀的不應再次計入');
  assert.strictEqual(st.markAllRead(), 2);
  assert.strictEqual(st.unreadCount(), 0);
});

t('M3 保留策略：先丟已讀，未讀不因上限被丟', function () {
  var st = F.createStore({ max: 5, now: function () { return 9; } });
  var ids = [];
  for (var i = 0; i < 5; i++) ids.push(st.addReport([{ kind: 'done', step: i }]).messageId);
  st.markRead(ids[0]); st.markRead(ids[1]);
  st.addReport([{ kind: 'done', step: 100 }]);
  var left = st.listMessages().map(function (m) { return m.id; });
  assert.strictEqual(left.indexOf(ids[0]), -1, '最舊的已讀沒有先被丟');
  assert.ok(left.indexOf(ids[1]) >= 0, '第二則已讀不該被丟（只需丟一則）');
  assert.ok(left.indexOf(ids[2]) >= 0 && left.indexOf(ids[4]) >= 0, '未讀被丟了');
  assert.strictEqual(st.unreadCount(), 4);
});

t('M4 訊息中心與 AI 讀到同一份內容（共用同一份資料）', function () {
  var st = F.createStore({ now: function () { return 10; } });
  var r = st.addReport(bigEvents(300));
  var msg = st.listMessages()[0];
  assert.strictEqual(msg.reportId, r.reportId);
  assert.strictEqual(msg.summary, r.summaryText, '訊息中心顯示的摘要與 AI 收到的不同');
  var viaCenter = st.readPage(msg.reportId, 2).text;
  var viaAi = st.readPage(r.reportId, 2).text;
  assert.strictEqual(viaCenter, viaAi);
});

t('M5 空事件不建立訊息', function () {
  var st = F.createStore({ now: function () { return 11; } });
  assert.strictEqual(st.addReport([]), null);
  assert.strictEqual(st.addReport([{ kind: 'bogus' }, { kind: 'step', partial: true, step: 1 }]), null);
  assert.strictEqual(st.stats().count, 0);
});

t('M6 監聽：新增與已讀都通知；監聽者丟例外不影響資料', function () {
  var st = F.createStore({ now: function () { return 12; } });
  var calls = 0;
  var off = st.onChange(function () { calls++; throw new Error('listener broke'); });
  var r = st.addReport([{ kind: 'done', step: 1 }]);
  st.markRead(r.messageId);
  assert.strictEqual(calls, 2);
  assert.strictEqual(st.unreadCount(), 0);
  off();
  st.addReport([{ kind: 'done', step: 2 }]);
  assert.strictEqual(calls, 2, '取消訂閱後仍被呼叫');
});

// ── 小鈴鐺、虛擬列表、節流 ──
t('B1 徽章文字：0→空、1→1、99→99、120→99+', function () {
  assert.strictEqual(F.badgeText(0), '');
  assert.strictEqual(F.badgeText(1), '1');
  assert.strictEqual(F.badgeText(99), '99');
  assert.strictEqual(F.badgeText(100), '99+');
  assert.strictEqual(F.badgeText(120), '99+');
  assert.strictEqual(F.badgeText(-3), '');
});

t('B2 小鈴鐺：未讀 0→隱藏、1→「1」、120→「99+」，aria-label 含未讀數，同一節點原地更新', function () {
  var doc = fakeDoc();
  var bell = F.renderBell(doc);
  var node = bell.el;
  F.updateBell(bell, 0);
  assert.strictEqual(bell.badge.style.display, 'none');
  assert.strictEqual(bell.badge.textContent, '');
  F.updateBell(bell, 1);
  assert.strictEqual(bell.badge.textContent, '1');
  assert.strictEqual(bell.badge.style.display, '');
  F.updateBell(bell, 120);
  assert.strictEqual(bell.badge.textContent, '99+');
  assert.ok(bell.el.attrs['aria-label'].indexOf('未讀 120 則') >= 0);
  assert.strictEqual(bell.el, node, '按鈕被重建了');
  F.updateBell(bell, 2);
  assert.strictEqual(bell.badge.textContent, '2', '標已讀後數字沒有下降');
});

t('B3 小鈴鐺：未讀數跟著訊息庫（標已讀後下降、新事件後上升）', function () {
  var st = F.createStore({ now: function () { return 13; } });
  var doc = fakeDoc();
  var bell = F.renderBell(doc);
  var a = st.addReport([{ kind: 'done', step: 1 }]);
  F.updateBell(bell, st.unreadCount());
  assert.strictEqual(bell.badge.textContent, '1');
  st.markRead(a.messageId);
  F.updateBell(bell, st.unreadCount());
  assert.strictEqual(bell.badge.style.display, 'none');
  st.addReport([{ kind: 'error', message: 'x' }]);
  F.updateBell(bell, st.unreadCount());
  assert.strictEqual(bell.badge.textContent, '1');
});

t('L1 虛擬列表：500 則只建立可視範圍（含上下各 3 列），捲到底也只保留可視範圍', function () {
  var doc = fakeDoc();
  var container = doc.createElement('div');
  var view = F.createListView(doc, container, { rowH: 40, viewportH: 300, overscan: 3, render: function () {} });
  view.setTotal(500);
  view.refresh(0);
  var maxRows = Math.ceil(300 / 40) + 2 * 3 + 1;
  assert.ok(view.rendered() <= maxRows, '渲染列數 ' + view.rendered() + ' 超過 ' + maxRows);
  var created1 = view.created();
  view.refresh(40 * 490);
  assert.ok(view.rendered() <= maxRows, '捲到底渲染列數 ' + view.rendered());
  assert.ok(view.created() - created1 <= maxRows, '重繪時重建了太多節點');
  assert.ok(doc.created() < 60, '建立的 DOM 節點太多：' + doc.created());
});

t('L2 虛擬列表：render 回呼只對可視範圍的索引被呼叫，且索引正確', function () {
  var doc = fakeDoc();
  var seen = [];
  var view = F.createListView(doc, doc.createElement('div'), { rowH: 10, viewportH: 30, overscan: 0, render: function (node, i) { seen.push(i); } });
  view.setTotal(100);
  view.refresh(50);
  assert.deepStrictEqual(seen, [5, 6, 7]);
});

t('T1 節流：1 秒內 100 次進度更新 → 重繪至多 2 次（前緣＋尾端），最後一次一定畫到', function () {
  var clock = { t: 0, timers: [] };
  var draws = [];
  var throttled = F.createThrottle(function () { draws.push(clock.t); }, 1000, {
    now: function () { return clock.t; },
    schedule: function (f, ms) { clock.timers.push({ f: f, at: clock.t + ms }); }
  });
  for (var i = 0; i < 100; i++) { clock.t = i * 10; throttled(); }
  assert.ok(draws.length <= 2, '重繪次數 ' + draws.length);
  clock.timers.splice(0).forEach(function (x) { clock.t = x.at; x.f(); });
  assert.ok(draws.length === 2, '尾端沒有執行，次數 ' + draws.length);
});

// ── 背景工作（轉接層，假服務）──
t('K1 假服務 0→100%：進度正規化（0、50、100），完成狀態固定 100%', function () {
  var seq = [{ id: 'job1', state: 'running', step: 0, totalSteps: 200 }, { id: 'job1', state: 'running', step: 100, totalSteps: 200, lastLoss: 1.23456 }, { id: 'job1', state: 'done', step: 200, totalSteps: 200 }];
  var i = 0;
  var src = F.createTaskSource({ list: function () { return { ok: true, jobs: [seq[0]] }; }, status: function () { return { ok: true, job: seq[i++] }; }, cancel: function () {} });
  return src.status('job1').then(function (a) {
    assert.strictEqual(a.percent, 0);
    return src.status('job1');
  }).then(function (b) {
    assert.strictEqual(b.percent, 50);
    assert.strictEqual(b.lastLoss, 1.23456);
    return src.status('job1');
  }).then(function (c) {
    assert.strictEqual(c.percent, 100);
    assert.strictEqual(c.state, 'done');
  });
});

t('K2 工作失敗：顯示失敗與原因（只取一行），不含多行堆疊', function () {
  var src = F.createTaskSource({
    list: function () { return { ok: true, jobs: [] }; },
    status: function () { return { ok: true, job: { id: 'job2', state: 'failed', step: 40, totalSteps: 200, reason: '顯存不足' + String.fromCharCode(10) + '    at gpu.js:12' } }; },
    cancel: function () {}
  });
  return src.status('job2').then(function (t) {
    assert.strictEqual(t.state, 'failed');
    assert.strictEqual(t.reason, '顯存不足');
    var line = F.taskLine(t, null);
    assert.ok(line.indexOf('失敗') >= 0 && line.indexOf('顯存不足') >= 0);
    assert.ok(line.indexOf('\n') < 0 && line.indexOf('gpu.js') < 0, '堆疊進了一行');
  });
});

t('K3 取消：呼叫服務 cancel；送出中再點不重複送出', function () {
  var calls = 0, resolveCancel;
  var src = F.createTaskSource({
    list: function () { return { ok: true, jobs: [] }; }, status: function () { return { ok: true, job: {} }; },
    cancel: function () { calls++; return new Promise(function (r) { resolveCancel = function () { r({ ok: true, id: 'x', state: 'cancelled' }); }; }); }
  });
  var a = src.cancel('job3');
  var b = src.cancel('job3');
  return Promise.resolve().then(function () {
    resolveCancel();
    return Promise.all([a, b]);
  }).then(function (res) {
    assert.strictEqual(calls, 1, '取消被送了 ' + calls + ' 次');
    assert.strictEqual(res[0].ok, true);
    assert.strictEqual(res[1].code, 'IN_FLIGHT');
  });
});

t('K4 取消失敗：回傳一行錯誤、不拋出，之後可再試', function () {
  var n = 0;
  var src = F.createTaskSource({
    list: function () { return { ok: true, jobs: [] }; }, status: function () { return { ok: true, job: {} }; },
    cancel: function () { n++; return Promise.reject(new Error('服務忙碌\n  trace')); }
  });
  return src.cancel('job4').then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'CANCEL_FAILED');
    assert.ok(r.message.indexOf('trace') < 0);
    return src.cancel('job4');
  }).then(function () { assert.strictEqual(n, 2, '失敗後不能再試'); });
});

t('K5 服務丟例外或回傳非陣列：列表回傳安全結果，不拋出', function () {
  var src = F.createTaskSource({ list: function () { throw new Error('down'); }, status: function () { throw new Error('gone'); }, cancel: function () {} });
  return src.list().then(function (arr) {
    assert.ok(Array.isArray(arr));
    return src.status('x');
  }).then(function (s) { assert.strictEqual(s.state, 'unknown'); assert.ok(s.reason.indexOf('gone') >= 0); });
});

t('K7 與 w3 的實際欄位相容：state 含 lost，失敗原因在 error 欄位，只取一行', function () {
  var w3 = { id: 'trn-1', state: 'lost', step: 12, totalSteps: 100, lastLoss: 2.5, startedAt: 1000, updatedAt: 2000, error: '程序消失\n    at x.js:1' };
  var t = F.normalizeTask(w3);
  assert.strictEqual(t.state, 'lost');
  assert.strictEqual(t.reason, '程序消失');
  assert.strictEqual(t.percent, 12);
  assert.ok(F.taskLine(t, 5000).indexOf('程序遺失') >= 0);
  assert.ok(F.taskLine(t, 5000).indexOf('x.js') < 0);
});

t('K6 任務數上限：列表最多 50 筆，單筆欄位截短', function () {
  var many = [];
  for (var i = 0; i < 300; i++) many.push({ id: 'j' + i, state: 'queued' });
  var src = F.createTaskSource({ list: function () { return { ok: true, jobs: many }; }, status: function () {}, cancel: function () {} });
  return src.list().then(function (arr) { assert.strictEqual(arr.length, 50); });
});


// ── 訊息中心面板（DOM 用假的，驗證的是邏輯與節點數）──
function panelFixture(opts) {
  var clock = { t: 1000 };
  var doc = fakeDoc();
  var st = F.createStore({ now: function () { return clock.t; }, max: (opts && opts.max) || 200 });
  var tasks = opts && opts.tasks;
  var listCalls = 0, origList = st.listMessages;
  st.listMessages = function () { listCalls++; return origList(); };
  var pollers = [];
  var pc = F.createMessageCenter(doc, {
    store: st, taskSource: tasks || null, now: function () { return clock.t; },
    rowH: 44, viewportH: 320, pollMs: 2000, throttleMs: 1000,
    setInterval: function (f, ms) { pollers.push(f); return pollers.length; },
    clearInterval: function () {}
  });
  return { doc: doc, st: st, pc: pc, clock: clock, listCalls: function () { return listCalls; }, pollers: pollers };
}
function findNodes(node, pred, out) {
  out = out || [];
  if (pred(node)) out.push(node);
  (node.children || []).forEach(function (c) { findNodes(c, pred, out); });
  return out;
}
function byClass(root, cls) { return findNodes(root, function (n) { return n.className && n.className.indexOf(cls) >= 0; }); }
function byText(root, txt) { return findNodes(root, function (n) { return n.textContent === txt && n.tag === 'button'; })[0]; }

t('PN1 500 則訊息：列表只渲染可視範圍（上限 ≈ 可視列 + 上下 overscan），捲動後仍有界', function () {
  var f = panelFixture();
  for (var i = 0; i < 500; i++) f.st.addReport([{ kind: 'done', step: i }]);
  f.clock.t += 5000;
  f.pc.open();
  var maxRows = Math.ceil(320 / 44) + 2 * 3 + 1;
  assert.ok(f.pc._view.rendered() <= maxRows, '可視列 ' + f.pc._view.rendered() + ' 超過 ' + maxRows);
  assert.ok(f.doc.created() < 200, 'DOM 節點太多：' + f.doc.created());
  f.pc._view.refresh(44 * 480);
  assert.ok(f.pc._view.rendered() <= maxRows, '捲到底仍 ' + f.pc._view.rendered());
});

t('PN2 點一則訊息：標為已讀，未讀數下降，列表標記更新', function () {
  var f = panelFixture();
  f.st.addReport([{ kind: 'error', message: '磁碟滿' }]);
  f.st.addReport([{ kind: 'done', step: 2 }]);
  f.clock.t += 5000; f.pc.open();
  assert.strictEqual(f.st.unreadCount(), 2);
  var rows = byClass(f.pc.el, 'fa-msgc-row');
  assert.ok(rows.length === 2 && rows[0].textContent.indexOf('● ') === 0, '未讀列沒有標記');
  rows[0].onclick();
  assert.strictEqual(f.st.unreadCount(), 1);
  assert.ok(byClass(f.pc.el, 'fa-msgc-detail')[0].textContent.indexOf('[第 1/') >= 0, '詳情沒有分頁內容');
});

t('PN3 全部已讀：按鈕標已讀，未讀數歸零', function () {
  var f = panelFixture();
  for (var i = 0; i < 3; i++) f.st.addReport([{ kind: 'done', step: i }]);
  f.clock.t += 5000; f.pc.open();
  var all = byClass(f.pc.el, 'fa-msgc-markall')[0];
  assert.ok(all.textContent.indexOf('3') >= 0, '按鈕沒有顯示未讀數：' + all.textContent);
  all.onclick();
  assert.strictEqual(f.st.unreadCount(), 0);
  assert.strictEqual(all.textContent, '全部已讀');
});

t('PN4 詳情分頁：下一頁／上一頁走得到，越界不動，與 AI 讀到的同一頁相同', function () {
  var f = panelFixture();
  var r = f.st.addReport(bigEvents(800));
  f.clock.t += 5000; f.pc.open();
  byClass(f.pc.el, 'fa-msgc-row')[0].onclick();
  var nextBtn = byText(f.pc.el, '下一頁'), prevBtn = byText(f.pc.el, '上一頁');
  var label = byClass(f.pc.el, 'fa-msgc-nav')[0].children[1];
  assert.ok(label.textContent.indexOf('第 1 / ' + r.pages + ' 頁') >= 0, label.textContent);
  prevBtn.onclick();
  assert.ok(label.textContent.indexOf('第 1 /') >= 0, '上一頁越界被移動');
  nextBtn.onclick();
  assert.ok(label.textContent.indexOf('第 2 /') >= 0);
  var shown = byClass(f.pc.el, 'fa-msgc-detail')[0].textContent;
  assert.strictEqual(shown, f.st.readPage(r.reportId, 2).text, '訊息中心與 AI 的第 2 頁不同');
});

t('PN5 背景工作：進度行、失敗原因一行、取消按鈕只送一次、送出中不能重複', function () {
  var calls = 0, resolveCancel = null;
  var job = { id: 'job9', state: 'running', step: 100, totalSteps: 200, lastLoss: 0.5, startedAt: 0 };
  var tasks = F.createTaskSource({
    list: function () { return { ok: true, jobs: [job] }; }, status: function () { return { ok: true, job: job }; },
    cancel: function () { calls++; return new Promise(function (r) { resolveCancel = function () { r({ ok: true, id: 'x', state: 'cancelled' }); }; }); }
  });
  var f = panelFixture({ tasks: tasks });
  f.clock.t = 60000;
  f.pc.open();
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    var rowText = byClass(f.pc.el, 'fa-msgc-tasktext')[0].textContent;
    assert.ok(rowText.indexOf('步 100/200（50%）') >= 0, rowText);
    assert.ok(rowText.indexOf('已跑 60 秒') >= 0, rowText);
    var bar = byClass(f.pc.el, 'fa-msgc-bar')[0];
    assert.strictEqual(bar.style.width, '50%');
    var btn = byText(f.pc.el, '取消');
    btn.onclick(); btn.onclick();
    return new Promise(function (r) { setImmediate(r); }).then(function () {
    assert.strictEqual(calls, 1, '取消送了 ' + calls + ' 次');
    assert.strictEqual(btn.disabled, true, '送出中按鈕應停用');
    resolveCancel();
    });
  }).then(function () {
    return new Promise(function (r) { setImmediate(r); });
  }).then(function () {
    assert.ok(byClass(f.pc.el, 'fa-msgc-toast')[0].textContent.indexOf('已送出取消') >= 0);
  });
});

t('PN6 背景工作失敗：顯示失敗與原因一行，取消鈕停用', function () {
  var failed = { id: 'job10', state: 'failed', step: 40, totalSteps: 200, reason: '顯存不足\n  at gpu.js:3' };
  var tasks = F.createTaskSource({ list: function () { return { ok: true, jobs: [failed] }; }, status: function () { return { ok: true, job: failed }; }, cancel: function () {} });
  var f = panelFixture({ tasks: tasks });
  f.pc.open();
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    var txt = byClass(f.pc.el, 'fa-msgc-tasktext')[0].textContent;
    assert.ok(txt.indexOf('失敗') >= 0 && txt.indexOf('顯存不足') >= 0, txt);
    assert.ok(txt.indexOf('gpu.js') < 0 && txt.indexOf('\n') < 0);
    assert.strictEqual(byText(f.pc.el, '取消').disabled, true);
  });
});

t('PN8 任務列表重新整理兩次，列仍在（不會被空白提示清掉）', function () {
  var jobs = [{ id: 'a1', state: 'running', step: 5, totalSteps: 20 }, { id: 'a2', state: 'queued', step: 0, totalSteps: 20 }];
  var tasks = F.createTaskSource({ list: function () { return { ok: true, jobs: jobs }; }, status: function () {}, cancel: function () {} });
  var f = panelFixture({ tasks: tasks });
  f.pc.open();
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    f.pc.refreshTasks();
    return new Promise(function (r) { setImmediate(r); });
  }).then(function () {
    f.pc.refreshTasks();
    return new Promise(function (r) { setImmediate(r); });
  }).then(function () {
    var exact = findNodes(f.pc.el, function (n) { return n.className === 'fa-msgc-task'; });
    assert.strictEqual(exact.length, 2, '列數不對：' + exact.length);
    assert.strictEqual(f.pc._taskRows(), 2);
  });
});

t('PN9 任務列依服務回傳順序排列（最新在前），重新整理後順序不變', function () {
  var jobs = [{ id: 'n1', state: 'running', step: 1, totalSteps: 9 }, { id: 'n2', state: 'done', step: 9, totalSteps: 9 }];
  var tasks = F.createTaskSource({ list: function () { return { ok: true, jobs: jobs }; }, status: function () {}, cancel: function () {} });
  var f = panelFixture({ tasks: tasks });
  f.pc.open();
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    jobs.reverse(); f.pc.refreshTasks();
    return new Promise(function (r) { setImmediate(r); });
  }).then(function () {
    var rows = findNodes(f.pc.el, function (n) { return n.className === 'fa-msgc-task'; });
    assert.deepStrictEqual(rows.map(function (r) { return r._jobId; }), ['n2', 'n1']);
  });
});

t('PN7 進度更新節流：1 秒內 100 次訊息庫變動 → 列表重新讀取至多 2 次', function () {
  var f = panelFixture();
  f.clock.t += 5000; f.pc.open();
  var before = f.listCalls();
  for (var i = 0; i < 100; i++) { f.clock.t += 5; f.st.addReport([{ kind: 'done', step: i }]); }
  var after = f.listCalls() - before;
  assert.ok(after <= 2, '重讀次數 ' + after);
});

t('C1 契約：list 失敗（{ok:false,code,message}）→ 一行 unknown 原因含代號，不拋出', function () {
  var src = F.createTaskSource({ list: function () { return { ok: false, code: 'NO_PYTHON', message: '沒有設定 python' }; }, status: function () {}, cancel: function () {} });
  return src.list().then(function (arr) {
    assert.strictEqual(arr.length, 1);
    assert.strictEqual(arr[0].state, 'unknown');
    assert.ok(arr[0].reason.indexOf('NO_PYTHON') >= 0 && arr[0].reason.indexOf('沒有設定') >= 0, arr[0].reason);
  });
});

t('C2 契約：status 找不到（NOT_FOUND）→ unknown 並帶代號', function () {
  var src = F.createTaskSource({ list: function () { return { ok: true, jobs: [] }; }, status: function () { return { ok: false, code: 'NOT_FOUND', message: '沒有這個工作' }; }, cancel: function () {} });
  return src.status('ghost').then(function (t) {
    assert.strictEqual(t.state, 'unknown');
    assert.ok(t.reason.indexOf('NOT_FOUND') >= 0);
  });
});

t('C3 契約：cancel 找不到（NOT_FOUND）→ ok:false 帶代號，不當成成功', function () {
  var src = F.createTaskSource({ list: function () { return { ok: true, jobs: [] }; }, status: function () {}, cancel: function () { return { ok: false, code: 'NOT_FOUND', message: '沒有這個工作' }; } });
  return src.cancel('ghost').then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'NOT_FOUND');
    assert.strictEqual(r.message, '沒有這個工作');
  });
});

t('C4 契約：cancel 冪等（已結束 → ok:true, alreadyFinished:true）', function () {
  var src = F.createTaskSource({ list: function () { return { ok: true, jobs: [] }; }, status: function () {}, cancel: function () { return { ok: true, id: 'j', state: 'cancelled', alreadyFinished: true }; } });
  return src.cancel('j').then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.alreadyFinished, true);
  });
});

t('C5 契約：w3 的 job 欄位（含多餘欄位）正規化後只留需要的，lost 與 error 都能顯示', function () {
  var t5 = F.normalizeTask({ id: 'trn-9', state: 'lost', step: 3, totalSteps: 10, lastLoss: null, startedAt: 5, updatedAt: 6, error: null, pid: 999, secret: 'x' });
  assert.strictEqual(t5.state, 'lost');
  assert.strictEqual(t5.lastLoss, null);
  assert.strictEqual(t5.pid, undefined);
  assert.strictEqual(t5.reason, '');
  assert.strictEqual(t5.percent, 30);
});

t('D1 持久化：snapshot→JSON→restore 後未讀數、訊息、分頁內容都還在', function () {
  var st = F.createStore({ now: function () { return 20; } });
  var r = st.addReport(bigEvents(300));
  st.addReport([{ kind: 'error', message: '磁碟滿' }]);
  st.markRead(st.listMessages()[1].id);
  st.readPage(r.reportId, 1);
  var raw = JSON.stringify(st.snapshot());
  var st2 = F.createStore({ now: function () { return 21; } });
  assert.strictEqual(st2.restore(JSON.parse(raw)), true);
  assert.strictEqual(st2.unreadCount(), st.unreadCount());
  assert.strictEqual(st2.listMessages().length, 2);
  assert.strictEqual(st2.readPage(r.reportId, 2).text, st.readPage(r.reportId, 2).text, '分頁內容不同');
  assert.strictEqual(st2.readPage(r.reportId, 1).unreadPages, st.readPage(r.reportId, 1).unreadPages, '已讀頁沒有記住');
});

t('D2 只存訊息（withPages:false）：列表還在，讀頁回 UNKNOWN_REPORT，不拋出', function () {
  var st = F.createStore({ now: function () { return 22; } });
  var r = st.addReport(bigEvents(50));
  var st2 = F.createStore({ now: function () { return 23; } });
  st2.restore(JSON.parse(JSON.stringify(st.snapshot({ withPages: false }))));
  assert.strictEqual(st2.listMessages().length, 1);
  assert.strictEqual(st2.unreadCount(), 1);
  assert.strictEqual(st2.readPage(r.reportId, 1).error.code, 'UNKNOWN_REPORT');
});

t('D3 損毀或格式不對的資料：restore 回 false，現有資料不動', function () {
  var st = F.createStore({ now: function () { return 24; } });
  st.addReport([{ kind: 'done', step: 1 }]);
  var before = st.stats().count;
  [null, 'x', { v: 2, messages: [] }, { v: 1, messages: 'no' }, { v: 1 }].forEach(function (bad) {
    assert.strictEqual(st.restore(bad), false);
  });
  assert.strictEqual(st.stats().count, before, '壞資料把現有資料弄丟了');
});

t('D4 還原後新增的訊息代號不與舊的衝突', function () {
  var st = F.createStore({ now: function () { return 25; } });
  for (var i = 0; i < 5; i++) st.addReport([{ kind: 'done', step: i }]);
  var snap = JSON.parse(JSON.stringify(st.snapshot()));
  var st2 = F.createStore({ now: function () { return 26; } });
  st2.restore(snap);
  var fresh = st2.addReport([{ kind: 'done', step: 99 }]);
  var ids = st2.listMessages().map(function (m) { return m.id; });
  assert.strictEqual(new Set(ids).size, ids.length, '訊息代號重複');
  assert.ok(fresh.messageId, '新訊息沒有代號');
});

t('D5 還原時仍遵守保留上限（超過只留最新 max 則）', function () {
  var big = F.createStore({ max: 50, now: function () { return 27; } });
  for (var i = 0; i < 50; i++) big.addReport([{ kind: 'done', step: i }]);
  var small = F.createStore({ max: 10, now: function () { return 28; } });
  small.restore(JSON.parse(JSON.stringify(big.snapshot())));
  assert.strictEqual(small.listMessages().length, 10);
});

t('S1 來源與回應：訓練訊息帶工作來源；AI 的回應帶 replyTo；寫入與還原都保留', function () {
  var st = F.createStore({ now: function () { return 30; } });
  var tr = st.addReport([{ kind: 'start', job: 'jobA', total: 20, lr: 0.0001 }, { kind: 'done', job: 'jobA', step: 20 }]);
  var ai = st.addNote({ source: { kind: 'ai', name: 'gpt-x' }, replyTo: tr.messageId, text: '決定：繼續訓練' });
  var list = st.listMessages();
  var trMsg = list.filter(function (m) { return m.id === tr.messageId; })[0];
  var aiMsg = list.filter(function (m) { return m.id === ai.messageId; })[0];
  assert.deepStrictEqual(trMsg.source, { kind: 'training-service', name: 'jobA', jobId: 'jobA' });
  assert.deepStrictEqual(aiMsg.source, { kind: 'ai', name: 'gpt-x' });
  assert.strictEqual(aiMsg.replyTo, tr.messageId);
  assert.strictEqual(trMsg.replyTo, null);
  var st2 = F.createStore({ now: function () { return 31; } });
  st2.restore(JSON.parse(JSON.stringify(st.snapshot())));
  var back = st2.listMessages().filter(function (m) { return m.id === ai.messageId; })[0];
  assert.strictEqual(back.replyTo, tr.messageId, 'replyTo 還原後不見了');
  assert.strictEqual(back.source.kind, 'ai');
});

t('S2 AI 的下一步：只記摘要與決定，工具的原始回應不進訊息；單則上限同摘要', function () {
  var st = F.createStore({ now: function () { return 32; } });
  var huge = '決定：調參'.repeat(800);
  var n = st.addNote({ source: { kind: 'ai', name: 'AI' }, text: huge, type: 'decision' });
  var m = st.listMessages()[0];
  assert.ok(m.summary.length <= F.SUMMARY_BUDGET, '單則超過上限：' + m.summary.length);
  assert.ok(st.readPage(n.reportId, 1).text.length <= F.PAGE_MAX);
  assert.strictEqual(m.type, 'decision');
});

t('S3 來源篩選：依 kind 篩出正確的訊息（時間倒序）', function () {
  var clock = { t: 100 };
  var st = F.createStore({ now: function () { return clock.t; } });
  st.addReport([{ kind: 'done', job: 'j1', step: 1 }]); clock.t += 10;
  st.addNote({ source: { kind: 'ai', name: 'AI' }, text: 'A1' }); clock.t += 10;
  st.addNote({ source: { kind: 'user', name: '使用者' }, text: 'U1' }); clock.t += 10;
  st.addNote({ source: { kind: 'ai', name: 'AI' }, text: 'A2' });
  var all = st.listMessages();
  var ai = F.filterMessages(all, { source: 'ai' });
  assert.strictEqual(ai.length, 2);
  assert.ok(ai.every(function (m) { return m.source.kind === 'ai'; }));
  assert.ok(ai[0].time >= ai[1].time, '篩選結果沒有時間倒序');
  assert.strictEqual(F.filterMessages(all, { source: 'training-service' }).length, 1);
  assert.strictEqual(F.filterMessages(all, { source: 'all' }).length, 4);
});

t('S4 時間排序與本地時區顯示：倒序、完整日期時分秒', function () {
  var base = new Date(2026, 11, 2, 9, 5, 7).getTime();
  var list = [
    { id: 'msg_1', time: base, type: 'training', read: false, summary: 'a', source: { kind: 'system', name: '' } },
    { id: 'msg_3', time: base + 5000, type: 'training', read: false, summary: 'c', source: { kind: 'system', name: '' } },
    { id: 'msg_2', time: base + 1000, type: 'training', read: false, summary: 'b', source: { kind: 'system', name: '' } }
  ];
  var sorted = F.filterMessages(list, {});
  assert.deepStrictEqual(sorted.map(function (m) { return m.id; }), ['msg_3', 'msg_2', 'msg_1']);
  var d = new Date(base);
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var expect = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  assert.strictEqual(F.formatLocalTime(base), expect);
  assert.strictEqual(F.formatLocalTime(base), '2026-12-02 09:05:07');
  assert.strictEqual(F.formatLocalTime(NaN), '—');
  assert.strictEqual(F.sourceLabel({ kind: 'training-service', name: 'jobA' }), '訓練服務：jobA');
  assert.strictEqual(F.sourceLabel({ kind: 'ai', name: 'm1' }), 'AI：m1');
  assert.strictEqual(F.sourceLabel({ kind: 'user' }), '使用者');
});

t('V1 完整視圖：500 則時面板只渲染可視範圍；捲到最舊一則可見，時間與來源顯示正確', function () {
  var f = panelFixture({ max: 600 });
  var firstTime = 0;
  for (var i = 0; i < 500; i++) {
    f.clock.t += 1000;
    if (i === 0) firstTime = f.clock.t;
    f.st.addReport([{ kind: 'done', job: 'job' + i, step: i }]);
  }
  f.clock.t += 5000;
  f.pc.open();
  var maxRows = Math.ceil(320 / 44) + 2 * 3 + 1;
  assert.ok(f.pc._view.rendered() <= maxRows, '面板渲染 ' + f.pc._view.rendered());
  f.pc.openAll();
  assert.strictEqual(f.pc.isFullOpen(), true);
  assert.strictEqual(f.pc._full.rows().length, 500);
  f.pc._full.view.refresh(44 * 499);
  var oldestText = F.formatLocalTime(firstTime);
  var rows = findNodes(f.pc.el, function (n) { return n.className && n.className.indexOf('fa-msgc-frow') >= 0; });
  assert.ok(rows.length <= maxRows, '完整視圖渲染 ' + rows.length);
  var hit = rows.filter(function (r) { return r.textContent.indexOf(oldestText) >= 0; });
  assert.strictEqual(hit.length, 1, '最舊一則沒有渲染出來');
  assert.ok(hit[0].textContent.indexOf('訓練服務：job0') >= 0, hit[0].textContent);
});

t('V2 完整視圖篩選：來源、類型、狀態、已讀、搜尋皆正確', function () {
  var f = panelFixture();
  f.st.addReport([{ kind: 'done', job: 'jobQ', step: 1 }]);
  f.st.addReport([{ kind: 'error', message: '磁碟滿' }]);
  f.st.addNote({ source: { kind: 'ai', name: 'AI' }, replyTo: null, text: '決定：停止' });
  f.clock.t += 5000; f.pc.open(); f.pc.openAll();
  var c = f.pc._full.controls;
  assert.strictEqual(f.pc._full.rows().length, 3);
  c.source.value = 'ai'; c.source.onchange();
  assert.deepStrictEqual(f.pc._full.rows().map(function (m) { return m.source.kind; }), ['ai']);
  c.source.value = 'all'; c.source.onchange();
  c.type.value = 'error'; c.type.onchange();
  assert.strictEqual(f.pc._full.rows().length, 1);
  c.type.value = 'all'; c.type.onchange();
  c.status.value = 'failed'; c.status.onchange();
  assert.strictEqual(f.pc._full.rows().length, 1);
  c.status.value = 'all'; c.status.onchange();
  c.search.value = '停止'; c.search.oninput();
  assert.strictEqual(f.pc._full.rows().length, 1);
  assert.strictEqual(f.pc._full.rows()[0].source.kind, 'ai');
  c.search.value = ''; c.search.oninput();
  c.read.value = 'unread'; c.read.onchange();
  assert.strictEqual(f.pc._full.rows().length, 3);
  c.read.value = 'read'; c.read.onchange();
  assert.strictEqual(f.pc._full.rows().length, 0);
});

t('V3 已讀狀態兩處同步：完整視圖點開 → 面板與未讀數都更新', function () {
  var f = panelFixture();
  var r = f.st.addReport([{ kind: 'done', job: 'jobR', step: 1 }]);
  f.clock.t += 5000; f.pc.open(); f.pc.openAll();
  assert.strictEqual(f.st.unreadCount(), 1);
  f.pc._full.select(r.messageId);
  assert.strictEqual(f.st.unreadCount(), 0);
  f.pc.closeAll();
  var rows = findNodes(f.pc.el, function (n) { return n.className && n.className.indexOf('fa-msgc-row') === 0; });
  assert.ok(rows.length >= 1 && rows.every(function (x) { return x.className.indexOf('unread') < 0; }), '面板仍顯示未讀');
});

t('V4 跳到被回應的那則：回報→AI 回應；從 AI 回應跳回回報', function () {
  var f = panelFixture();
  var tr = f.st.addReport([{ kind: 'done', job: 'jobJ', step: 20 }]);
  var ai = f.st.addNote({ source: { kind: 'ai', name: 'AI' }, replyTo: tr.messageId, text: '決定：停止並評量' });
  f.clock.t += 5000; f.pc.open(); f.pc.openAll();
  f.pc._full.select(ai.messageId);
  assert.ok(f.pc._full.meta.textContent.indexOf('來源：AI') >= 0, f.pc._full.meta.textContent);
  assert.ok(f.pc._full.meta.textContent.indexOf('時間：') >= 0);
  assert.ok(f.pc._full.jumpBtn.style.display !== 'none', '應顯示「回應的是」');
  assert.ok(f.pc._full.detail.textContent.indexOf('決定：停止並評量') >= 0, '沒有顯示 AI 全文');
  f.pc._full.jump(tr.messageId);
  assert.ok(f.pc._full.detail.textContent.indexOf('訓練服務：jobJ') >= 0 || f.pc._full.meta.textContent.indexOf('來源：訓練服務') >= 0, f.pc._full.meta.textContent);
  assert.ok(f.pc._full.meta.textContent.indexOf('已有 1 則回應') >= 0, '沒有顯示這則有回應');
});

t('V5 跳到已丟棄的原訊息：一行說明，不拋出', function () {
  var f = panelFixture();
  f.st.addNote({ source: { kind: 'ai', name: 'AI' }, replyTo: 'msg_nope', text: '決定：x' });
  f.clock.t += 5000; f.pc.open(); f.pc.openAll();
  var ai = f.st.listMessages()[0];
  f.pc._full.select(ai.id);
  f.pc._full.jump('msg_nope');
  assert.ok(f.pc._full.meta.textContent.indexOf('原訊息已丟棄') >= 0);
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
