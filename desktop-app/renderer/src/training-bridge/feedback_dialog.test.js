// node renderer/src/training-bridge/feedback_dialog.test.js
// 查看所有訊息的對話框：開關與焦點、虛擬渲染、鍵盤、篩選與搜尋、分頁邊界、10 MB 內容、replyTo 跳轉、
// 事件湧入時保留選取／捲動／搜尋、監聽不重複、分隔線寬度記憶與拖曳。
'use strict';
var assert = require('assert');
var F = require('./feedback_core.js');

var results = [];
var pending = [];
function t(name, fn) { pending.push({ name: name, fn: fn }); }

function fakeDoc() {
  function el(tag) {
    var node = { tag: tag, children: [], style: {}, attrs: {}, textContent: '', className: '', value: undefined };
    node.appendChild = function (c) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); node.children.push(c); return c; };
    node.insertBefore = function (c, ref) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); var i = ref ? node.children.indexOf(ref) : node.children.length; if (i < 0) i = node.children.length; node.children.splice(i, 0, c); return c; };
    node.removeChild = function (c) { var i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); return c; };
    node.setAttribute = function (k, v) { node.attrs[k] = String(v); };
    node.focus = function () { node.focused = (node.focused || 0) + 1; };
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
function byClass(root, cls) { return nodes(root, function (n) { return n.className === cls; }); }
function byClassStart(root, cls) { return nodes(root, function (n) { return typeof n.className === 'string' && n.className.indexOf(cls) === 0; }); }

// 假的存放：記錄 onChange 訂閱次數，驗證監聽不重複
function fixture(max, extraOpts) {
  var clock = { t: 1000000 };
  var storage = {};
  var st = F.createStore({ now: function () { return clock.t; }, max: max || 1000 });
  var subs = { count: 0 };
  var origOnChange = st.onChange;
  st.onChange = function (fn) { subs.count++; return origOnChange(fn); };
  var pending = [];
  var doc = fakeDoc();
  var closed = { n: 0 };
  var dlg = F.createMessageDialog(doc, Object.assign({
    store: st, now: function () { return clock.t; }, rowH: 30, detailLineH: 18,
    storage: { getItem: function (k) { return storage[k] === undefined ? null : storage[k]; }, setItem: function (k, v) { storage[k] = String(v); } },
    onClose: function () { closed.n++; }, throttleMs: 300,
    setTimeout: function (f) { pending.push(f); return pending.length; }
  }, extraOpts || {}));
  function flush() { var q = pending.splice(0); q.forEach(function (f) { f(); }); }
  return { st: st, clock: clock, dlg: dlg, doc: doc, storage: storage, subs: subs, closed: closed, flush: flush, pending: pending };
}
function add(f, n, prefix) {
  for (var i = 0; i < n; i++) { f.clock.t += 1000; f.st.addReport([{ kind: 'done', job: (prefix || 'job') + i, step: i }]); }
}

t('D-空庫：訊息庫是空的，對話框開啟後顯示「目前沒有訊息」（不是空白）', function () {
  var f = fixture();
  f.dlg.open();
  assert.strictEqual(f.dlg._ctl.meta.textContent, '目前沒有訊息');
  assert.ok(String(f.dlg._ctl.status.textContent).indexOf('目前沒有訊息') >= 0, '狀態列沒有空狀態文字');
});

t('D-指定訊息：openAt(id) 開啟並選到那一則；找不到的 id 只開啟並回傳 false', function () {
  var f = fixture();
  add(f, 3);
  var msgs = f.st.listMessages();
  var target = msgs[msgs.length - 1].id;   // 最舊的一則，不會是預設選取
  assert.strictEqual(f.dlg.openAt(target), true);
  assert.strictEqual(f.dlg.isOpen(), true);
  assert.strictEqual(f.dlg.state().sel, target, '沒有選到指定的那一則');
  f.dlg.close();
  assert.strictEqual(f.dlg.openAt('msg_不存在'), false);
  assert.strictEqual(f.dlg.isOpen(), true, '找不到訊息時仍應開啟對話框');
});

t('D1 開關：開啟聚焦對話框；Esc 與遮罩點擊關閉；關閉時通知（還原焦點到鈴鐺）', function () {
  var f = fixture();
  add(f, 3);
  assert.strictEqual(f.dlg.isOpen(), false);
  f.dlg.open();
  assert.strictEqual(f.dlg.isOpen(), true);
  assert.ok(f.dlg._ctl.dialog.focused >= 1, '開啟時焦點沒有進入對話框');
  assert.strictEqual(f.dlg.handleKey({ key: 'Escape', target: f.dlg._ctl.listBox }), 'close');
  assert.strictEqual(f.dlg.isOpen(), false);
  assert.strictEqual(f.closed.n, 1, '關閉時沒有通知還原焦點');
  f.dlg.open();
  f.dlg._ctl.overlay.onclick({ target: f.dlg._ctl.overlay });
  assert.strictEqual(f.dlg.isOpen(), false, '點遮罩沒有關閉');
  f.dlg.open();
  f.dlg._ctl.overlay.onclick({ target: f.dlg._ctl.dialog });
  assert.strictEqual(f.dlg.isOpen(), true, '點對話框內部不該關閉');
});

t('D2 虛擬渲染：500 則只建立可視範圍的列；捲到最舊一則也只保留可視範圍', function () {
  var f = fixture();
  add(f, 500);
  f.dlg.open();
  var bound = Math.ceil(420 / 30) + 2 * 4 + 2;
  assert.ok(f.dlg._views.list.rendered() <= bound, '渲染列數 ' + f.dlg._views.list.rendered() + ' 超過 ' + bound);
  f.dlg._ctl.listBox.scrollTop = 30 * 490;
  f.dlg._ctl.listBox.onscroll();
  assert.ok(f.dlg._views.list.rendered() <= bound, '捲到底仍渲染 ' + f.dlg._views.list.rendered());
  var rows = byClassStart(f.dlg._ctl.listBox, 'fa-msgd-row');
  var oldestTime = F.formatLocalTime(f.st.listMessages()[f.st.listMessages().length - 1].time);
  assert.ok(rows.some(function (r) { return r.textContent.indexOf(oldestTime) >= 0; }), '最舊一則沒有渲染出來');
  assert.ok(rows.every(function (r) { return r.textContent.indexOf('｜') > 0; }), '列的欄位格式不對');
});

t('D3 鍵盤 ↑↓ 切換（並把選取捲進可視範圍）、Home／End 首尾', function () {
  var f = fixture();
  add(f, 60);
  f.dlg.open();
  var first = f.dlg.state().sel;
  assert.ok(first, '開啟時應選取第一則');
  f.dlg.handleKey({ key: 'ArrowDown', target: f.dlg._ctl.listBox });
  assert.notStrictEqual(f.dlg.state().sel, first, '↓ 沒有切換');
  f.dlg.handleKey({ key: 'End', target: f.dlg._ctl.listBox });
  var last = f.dlg.state().sel;
  assert.strictEqual(last, f.dlg._ctl.listBox && f.st.listMessages()[f.st.listMessages().length - 1].id, 'End 不是最舊一則');
  assert.ok(f.dlg._ctl.listBox.scrollTop > 0, 'End 沒有把選取捲進可視範圍');
  f.dlg.handleKey({ key: 'Home', target: f.dlg._ctl.listBox });
  assert.strictEqual(f.dlg.state().sel, f.st.listMessages()[0].id, 'Home 不是最新一則');
  assert.strictEqual(f.dlg.handleKey({ key: 'ArrowUp', target: f.dlg._ctl.listBox }), null, '最頂端再 ↑ 應不動');
});

t('D4 Enter 開啟：選取並標已讀；未讀數跟著下降', function () {
  var f = fixture();
  add(f, 3);
  f.dlg.open();
  var before = f.st.unreadCount();
  f.dlg.handleKey({ key: 'ArrowDown', target: f.dlg._ctl.listBox });
  var sel = f.dlg.state().sel;
  f.dlg.handleKey({ key: 'Enter', target: f.dlg._ctl.listBox });
  assert.strictEqual(f.dlg.state().sel, sel);
  assert.ok(f.st.listMessages().filter(function (m) { return m.id === sel; })[0].read === true, 'Enter 沒有標已讀');
  assert.ok(f.st.unreadCount() < before, '未讀數沒有下降');
});

t('D5 Ctrl+F 聚焦搜尋；在搜尋框裡 ↑↓ 不移動列表選取', function () {
  var f = fixture();
  add(f, 5);
  f.dlg.open();
  var sel = f.dlg.state().sel;
  assert.strictEqual(f.dlg.handleKey({ key: 'f', ctrlKey: true, target: f.dlg._ctl.listBox }), 'search');
  assert.ok(f.dlg._ctl.search.focused >= 1, 'Ctrl+F 沒有聚焦搜尋框');
  assert.strictEqual(f.dlg.handleKey({ key: 'ArrowLeft', target: f.dlg._ctl.search }), null, '搜尋框裡的 ← 不該處理');
  assert.strictEqual(f.dlg.handleKey({ key: 'a', target: f.dlg._ctl.search }), null, '打字不該被當成快捷鍵');
  assert.strictEqual(f.dlg.state().sel, sel, '搜尋框裡打字／← 移動了列表');
  assert.strictEqual(f.dlg.handleKey({ key: 'ArrowDown', target: f.dlg._ctl.search }), 'move', '搜尋框的 ↓ 應該把選取移到列表（方便接著用鍵盤）');
});

t('D6 篩選與搜尋：來源、類型、狀態、已讀與摘要搜尋都正確（組合條件）', function () {
  var f = fixture();
  add(f, 4, 'j');
  f.st.addNote({ source: { kind: 'ai', name: 'AI' }, text: '決定：停止並評量' });
  f.st.addReport([{ kind: 'error', message: '磁碟滿' }]);
  f.dlg.open();
  assert.strictEqual(f.dlg.state().rows, 6);
  f.dlg.setFilter('source', 'ai');
  assert.strictEqual(f.dlg.state().rows, 1);
  f.dlg.setFilter('source', 'all');
  f.dlg.setFilter('type', 'error');
  assert.strictEqual(f.dlg.state().rows, 1);
  f.dlg.setFilter('type', 'all');
  f.dlg.setQuery('停止');
  assert.strictEqual(f.dlg.state().rows, 1);
  f.dlg.setQuery('');
  // 開啟時會自動選取第一則（並標已讀），所以未讀數以 store 為準來比對
  var unreadNow = f.st.listMessages().filter(function (m) { return !m.read; }).length;
  f.dlg.setFilter('read', 'unread');
  assert.strictEqual(f.dlg.state().rows, unreadNow, '未讀篩選的數量與 store 不一致');
  f.dlg.markAllRead();
  assert.strictEqual(f.dlg.state().rows, 0, '全部標已讀後未讀篩選應為 0');
  f.dlg.setFilter('read', 'read');
  assert.strictEqual(f.dlg.state().rows, 6, '已讀篩選應列出全部已讀的');
  f.dlg.setFilter('read', 'all');
  f.dlg.setFilter('status', 'failed');
  assert.strictEqual(f.dlg.state().rows, 1);
});

t('D7 分頁：上一頁／下一頁走得到、越界不動、跳到第 N 頁；內容用虛擬渲染（行數有上限）', function () {
  var f = fixture();
  var big = '';
  for (var i = 0; i < 400; i++) big += '評量 樣本' + i + ' 分數 ' + (i / 400) + '（通過）' + '\n';
  f.st.addNote({ source: { kind: 'user', name: '使用者' }, text: big });
  f.dlg.open();
  var pages = f.dlg.state().pages;
  assert.ok(pages >= 1);
  assert.strictEqual(f.dlg.goPage(0), false, '第 0 頁應拒絕');
  assert.strictEqual(f.dlg.goPage(pages + 1), false, '越界應拒絕');
  assert.strictEqual(f.dlg.goPage(1.5), false, '非整數應拒絕');
  assert.strictEqual(f.dlg.state().page, 1);
  assert.strictEqual(f.dlg.handleKey({ key: 'ArrowRight', altKey: true, target: f.dlg._ctl.content }), null);
  if (pages > 1) {
    assert.strictEqual(f.dlg.goPage(2), true);
    assert.strictEqual(f.dlg.state().page, 2);
    assert.strictEqual(f.dlg.handleKey({ key: 'PageUp', target: f.dlg._ctl.content }), 'page');
    assert.strictEqual(f.dlg.state().page, 1);
  }
  var lineBound = Math.ceil(420 / 18) + 2 * 8 + 2;
  assert.ok(f.dlg._views.line.rendered() <= lineBound, '內容行渲染 ' + f.dlg._views.line.rendered() + ' 超過 ' + lineBound);
  var lines = byClassStart(f.dlg._ctl.content, 'fa-msgd-line');
  assert.ok(lines.length > 0 && lines[0].children[0].textContent === '1', '沒有行號');
});

t('D8 單則 10 MB 內容：只讀頁，換頁與渲染有界；最後一頁可到達', function () {
  var f = fixture();
  var line = '資料列 0123456789 ' + 'x'.repeat(60) + '\n';
  var text = line.repeat(Math.ceil(10 * 1024 * 1024 / line.length));
  var rep = f.st.addText(text, { source: { kind: 'user', name: '使用者' } });
  assert.ok(rep, '10 MB 應該能寫入一則');
  f.dlg.open();
  var target = f.st.listMessages().filter(function (m) { return m.reportId === rep.reportId; })[0];
  f.dlg.select(target.id);
  var pagesTotal = f.st.readPage(rep.reportId, 1).pages;
  assert.ok(pagesTotal > 1000, '10 MB 應分成很多頁：' + pagesTotal);
  assert.strictEqual(f.dlg.state().pages, pagesTotal);
  assert.strictEqual(f.dlg.goPage(pagesTotal), true, '最後一頁到不了');
  assert.strictEqual(f.dlg.goPage(pagesTotal + 1), false);
  var lineBound = Math.ceil(420 / 18) + 2 * 8 + 2;
  assert.ok(f.dlg._views.line.rendered() <= lineBound, '10 MB 的一頁渲染行數超過上限');
  f.dlg._ctl.content.scrollTop = 1e9;
  f.dlg._ctl.content.onscroll();
  assert.ok(f.dlg._views.line.rendered() <= lineBound);
});

t('D9 replyTo：詳情顯示「跳到被回應的那則」；點了清掉篩選並選取那則', function () {
  var f = fixture();
  var tr = f.st.addReport([{ kind: 'done', job: 'jobJ', step: 20 }]);
  var ai = f.st.addNote({ source: { kind: 'ai', name: 'AI' }, replyTo: tr.messageId, text: '決定：停止並評量' });
  f.dlg.open();
  f.dlg.setFilter('source', 'ai');
  f.dlg.select(ai.messageId);
  assert.notStrictEqual(f.dlg._ctl.jump.style.display, 'none', '應顯示跳轉鈕');
  f.dlg._ctl.jump.onclick();
  assert.strictEqual(f.dlg.state().sel, tr.messageId, '沒有跳到被回應的那則');
  assert.strictEqual(f.dlg._ctl.source.value, 'all', '跳轉時沒有清掉篩選');
  assert.ok(f.dlg._ctl.meta.textContent.indexOf('已有 1 則回應') >= 0, f.dlg._ctl.meta.textContent);
  assert.strictEqual(f.dlg.jump('msg_gone'), false);
  assert.ok(f.dlg._ctl.meta.textContent.indexOf('原訊息已丟棄') >= 0);
});

t('D10 事件湧入時保留選取、捲動、搜尋與內容頁（對話框開著）', function () {
  var f = fixture();
  add(f, 80);
  f.dlg.open();
  f.dlg.setQuery('完成');
  f.dlg.select(f.st.listMessages()[10].id);
  f.dlg.goPage(1);
  f.dlg._ctl.listBox.scrollTop = 300;
  f.dlg._ctl.listBox.onscroll();
  var sel = f.dlg.state().sel;
  var rowNodes = byClassStart(f.dlg._ctl.listBox, 'fa-msgd-row');
  for (var k = 0; k < 40; k++) { f.clock.t += 500; f.st.addReport([{ kind: 'done', job: 'late' + k, step: k }]); }
  f.flush();
  assert.strictEqual(f.dlg.state().sel, sel, '新事件後選取跳了');
  assert.strictEqual(f._ctl, undefined);
  assert.strictEqual(f.dlg._ctl.search.value, '完成', '搜尋框被重設');
  assert.strictEqual(f.dlg._ctl.listBox.scrollTop, 300, '新事件後列表捲動被重設');
  var after = byClassStart(f.dlg._ctl.listBox, 'fa-msgd-row');
  var same = rowNodes.filter(function (n) { return after.indexOf(n) >= 0; }).length;
  assert.ok(same > 0, '列節點全部被重建了');
});

t('D11 監聽不重複：反覆開關 1000 次，訊息庫的訂閱數不增加（對話框只訂閱一次）', function () {
  var f = fixture();
  add(f, 5);
  var base = f.subs.count;
  for (var i = 0; i < 1000; i++) { f.dlg.open(); f.dlg.close(); }
  assert.strictEqual(f.subs.count, base, '重複開關增加了訂閱：' + (f.subs.count - base));
  for (var j = 0; j < 1000; j++) { f.clock.t += 1; f.st.addReport([{ kind: 'done', job: 'z' + j, step: j }]); }
  f.flush();
  assert.strictEqual(f.subs.count, base);
});

t('D12 分隔線寬度記憶：拖曳後存進 storage，重開對話框沿用；寬度夾在合理範圍', function () {
  var f = fixture();
  add(f, 3);
  f.dlg.open();
  var w = f.dlg.setListWidth(520, true);
  assert.strictEqual(w, 520);
  assert.strictEqual(f.storage['fa.msgDialog.listW'], '520');
  assert.strictEqual(f.dlg.setListWidth(5, false), 220, '列表寬度下限沒有夾住');
  f.dlg.setListWidth(520, true);
  f.dlg.close();
  var f2 = fixture();
  f2.storage['fa.msgDialog.listW'] = f.storage['fa.msgDialog.listW'];
  add(f2, 2);
  f2.dlg.open();
  assert.strictEqual(f2.dlg.state().listW, 520 > 0 ? f2.dlg.state().listW : 0);
  assert.strictEqual(f2.dlg.state().listW, 520, '重開沒有沿用寬度');
});

t('D13 標題列拖曳移動：位移累加並寫進 transform', function () {
  var f = fixture();
  add(f, 2);
  f.dlg.open();
  f.dlg.dragBy(30, 10);
  var s1 = f.dlg.dragBy(-5, 5);
  assert.deepStrictEqual([s1.dx, s1.dy], [25, 15]);
  assert.ok(f.dlg._ctl.dialog.style.cssText.indexOf('translate(25px, 15px)') >= 0, f.dlg._ctl.dialog.style.cssText);
});

t('D14 狀態列：總數、未讀、選取與頁碼都在', function () {
  var f = fixture();
  add(f, 4);
  f.dlg.open();
  var txt = f._ctl || f.dlg._ctl.status.textContent;
  assert.ok(txt.indexOf('共 4 則') >= 0 && txt.indexOf('未讀') >= 0 && txt.indexOf('選取') >= 0 && txt.indexOf('頁') >= 0, txt);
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
