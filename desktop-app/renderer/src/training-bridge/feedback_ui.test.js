// node renderer/src/training-bridge/feedback_ui.test.js
// 主題（CSS 自訂屬性、樣式不寫死顏色）、內部代號不外洩、監聽不重複註冊、重繪不重建節點、標題列固定版面。
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var F = require('./feedback_core.js');

var results = [];
var pending = [];
function t(name, fn) { pending.push({ name: name, fn: fn }); }

function fakeDoc() {
  function el(tag) {
    var node = { tag: tag, children: [], style: {}, attrs: {}, textContent: '', className: '' };
    node.appendChild = function (c) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); node.children.push(c); return c; };
    node.insertBefore = function (c, ref) { var i0 = node.children.indexOf(c); if (i0 >= 0) node.children.splice(i0, 1); var i = ref ? node.children.indexOf(ref) : node.children.length; if (i < 0) i = node.children.length; node.children.splice(i, 0, c); return c; };
    node.removeChild = function (c) { var i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); return c; };
    node.setAttribute = function (k, v) { node.attrs[k] = String(v); };
    node.allText = function () { return (node.textContent || '') + node.children.map(function (c) { return c.allText(); }).join(''); };
    return node;
  }
  return { createElement: el };
}
function findNodes(node, pred, out) {
  out = out || [];
  if (pred(node)) out.push(node);
  (node.children || []).forEach(function (c) { findNodes(c, pred, out); });
  return out;
}

function panelFixture(max) {
  var clock = { t: 1000 };
  var doc = fakeDoc();
  var st = F.createStore({ now: function () { return clock.t; }, max: max || 200 });
  var pc = F.createMessageCenter(doc, {
    store: st, taskSource: null, now: function () { return clock.t; }, rowH: 44, viewportH: 320,
    setInterval: function () { return 1; }, clearInterval: function () {}
  });
  return { doc: doc, st: st, pc: pc, clock: clock };
}

// 載入 FA 的 TRAINFB 區塊（與 feedback_wire.test.js 相同的做法）
var src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');
var WIRE_A = src.indexOf('/* TRAINFB-WIRE-BEGIN */');
var WIRE_B = src.indexOf('/* TRAINFB-WIRE-END */');
function loadWire(win) {
  var block = src.slice(src.indexOf('/* TRAINFB-BEGIN */'), WIRE_B + '/* TRAINFB-WIRE-END */'.length);
  block = block.replace('/* TRAINFB-BEGIN */', '').replace('/* TRAINFB-END */', '');
  var timers = [];
  var st = function (f) { timers.push(f); return timers.length; };
  global.setTimeout = st;
  new Function('window', 'setTimeout', block + '\nreturn window;')(win, st);
  return win;
}

// ── 主題 ──
t('U1 主題變數：調色盤映射完整；淺色主題改用淺色的警示紅與強調色', function () {
  var pal = { windowBg: '#101010', windowBorder: '#202020', chatText: '#eeeeee', headerBg: '#111111', headerText: '#fafafa',
    detailBg: '#131313', detailText: '#cccccc', inputBg: '#141414', inputText: '#dddddd', inputBorder: '#303030', statusBg: '#222222' };
  var dark = F.themeVars(pal, false);
  var light = F.themeVars(pal, true);
  assert.strictEqual(dark['--fa-msg-bg'], '#101010');
  assert.strictEqual(dark['--fa-msg-chip-border'], '#303030', '按鈕邊框應沿用晶片的邊框色');
  assert.strictEqual(dark['--fa-msg-detail-fg'], '#cccccc');
  assert.notStrictEqual(dark['--fa-msg-danger'], light['--fa-msg-danger'], '深淺色的警示紅應不同');
  assert.notStrictEqual(dark['--fa-msg-acc'], light['--fa-msg-acc']);
  ['--fa-msg-bg', '--fa-msg-border', '--fa-msg-fg', '--fa-msg-head-bg', '--fa-msg-head-fg', '--fa-msg-detail-bg', '--fa-msg-detail-fg',
    '--fa-msg-input-bg', '--fa-msg-input-fg', '--fa-msg-input-border', '--fa-msg-status-bg', '--fa-msg-chip-bg', '--fa-msg-chip-fg',
    '--fa-msg-chip-border', '--fa-msg-danger', '--fa-msg-on-danger', '--fa-msg-acc', '--fa-msg-shadow'].forEach(function (k) {
    assert.ok(typeof dark[k] === 'string' && dark[k].length > 0, '缺少變數 ' + k);
  });
  var fallback = F.themeVars(null, false);
  assert.ok(fallback['--fa-msg-bg'], '沒有調色盤時仍要有預設值');
});

t('U2 樣式表：沒有寫死的顏色（#hex、rgb()）；紅圈用警示色變數；焦點框只在 :focus-visible', function () {
  var css = F.MSG_CSS;
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), '樣式表有寫死的 #hex：' + (css.match(/#[0-9a-fA-F]{3,8}\b/) || [''])[0]);
  assert.ok(!/rgba?\(/.test(css), '樣式表有寫死的 rgb()');
  assert.ok(/\.fa-msg-badge\{[^}]*background:var\(--fa-msg-danger\)/.test(css), '紅圈沒有用警示色變數');
  assert.ok(/\.fa-msg-badge\{[^}]*color:var\(--fa-msg-on-danger\)/.test(css));
  assert.ok(/\.fa-msg-bell:focus-visible[^}]*outline:2px solid var\(--fa-msg-acc\)/.test(css), '焦點框沒有用主題色');
  assert.ok(/\.fa-msg-bell:focus,\.fa-train-feedback:focus\{outline:none;\}/.test(css), '一般焦點沒有關掉預設框');
  assert.ok(/\.fa-train-feedback\{[^}]*border-radius:999px/.test(css), '折疊鈕沒有沿用晶片樣式');
  assert.ok(/\.fa-train-feedback\{[^}]*background:var\(--fa-msg-chip-bg\)/.test(css), '折疊鈕沒有用晶片的底色變數');
});

t('U3 FA 原始碼的接線區塊：元件的 cssText 沒有寫死顏色', function () {
  var region = src.slice(WIRE_A, WIRE_B);
  var cssTexts = region.match(/style\.cssText\s*=\s*'[^']*'/g) || [];
  assert.ok(cssTexts.length >= 3, '找不到 cssText：' + cssTexts.length);
  cssTexts.forEach(function (c) {
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(c) && !/rgba?\(/.test(c) && !/background\s*:/.test(c) && !/color\s*:/.test(c), '內嵌了顏色：' + c.slice(0, 80));
  });
});

// ── 內部代號不外洩 ──
t('U4 使用者看得到的文字不含內部代號（rpt_*）；給模型的提示保留代號並要求不要提', function () {
  var st = F.createStore({ now: function () { return 5; } });
  var rep = st.addReport([{ kind: 'done', job: 'jobA', step: 20 }, { kind: 'loss', job: 'jobA', step: 20, total: 20, loss: 1, baseline: 1 }]);
  assert.ok(/rpt_[0-9a-z_]+/.test(rep.summaryText), '給模型的文字應保留代號（讀取工具要用）');
  assert.ok(!/rpt_[0-9a-z_]+/i.test(rep.viewText), '給使用者的文字含內部代號：' + rep.viewText);
  st.listMessages().forEach(function (m) { assert.ok(!/rpt_[0-9a-z_]+/i.test(m.summary), '訊息列表含內部代號'); });
  var page = st.readPage(rep.reportId, 1);
  assert.ok(!/rpt_[0-9a-z_]+/i.test(page.text), '分頁內容含內部代號');
  var msg = F.buildMessage(rep.summaryText);
  assert.ok(msg.indexOf('不要提內部 id') >= 0, '提示沒有要求不要提內部 id');
});

t('U5 AI 的決定：內部代號被遮掉後才記成訊息（使用者看得到的部分）', function () {
  var st = F.createStore({ now: function () { return 6; } });
  st.addNote({ source: { kind: 'ai', name: 'AI' }, text: '第四次訓練（rpt_9 → rpt_b）跑完，結果一樣。' });
  var m = st.listMessages()[0];
  assert.ok(!/rpt_[0-9a-z_]+/i.test(m.summary), 'AI 的決定含內部代號：' + m.summary);
  assert.ok(m.summary.indexOf('第四次訓練') >= 0, '決定的內容被誤刪');
});

// ── 監聽、重繪、計時器 ──
t('U6 事件 1000 次後監聽數不增加：beforeunload 只註冊一次；_setRespondingState 只包一層', function () {
  var listeners = [];
  var win = { addEventListener: function (type, fn) { listeners.push(type); } };
  loadWire(win);
  var inst = { isResponding: false, messages: [], _setRespondingState: function () { return 'orig'; }, _log: function () {} };
  var wrapperRef = null;
  for (var i = 0; i < 1000; i++) {
    win.FaTrainingFeedback.attach(inst);
    if (i === 0) wrapperRef = inst._setRespondingState;
  }
  assert.strictEqual(inst._setRespondingState, wrapperRef, '_setRespondingState 被重複包裝');
  assert.strictEqual(listeners.filter(function (x) { return x === 'beforeunload'; }).length, 1, 'beforeunload 重複註冊');
});

t('U7 重繪只更新變動的節點：同一則訊息的列節點不重建；捲動位置與面板展開狀態不變', function () {
  var f = panelFixture();
  for (var i = 0; i < 30; i++) { f.clock.t += 1000; f.st.addReport([{ kind: 'done', job: 'j' + i, step: i }]); }
  f.pc.open();
  var list = findNodes(f.pc.el, function (n) { return n.className === 'fa-msgc-list'; })[0];
  list.scrollTop = 88;
  f.pc.refreshMessages();
  var before = findNodes(f.pc.el, function (n) { return n.className && n.className.indexOf('fa-msgc-row') === 0; });
  f.pc.refreshMessages();
  var after = findNodes(f.pc.el, function (n) { return n.className && n.className.indexOf('fa-msgc-row') === 0; });
  assert.strictEqual(after.length, before.length);
  before.forEach(function (node, k) { assert.strictEqual(after[k], node, '第 ' + k + ' 列節點被重建了'); });
  assert.strictEqual(list.scrollTop, 88, '捲動位置被重繪改掉');
  assert.strictEqual(f.pc.isOpen(), true, '面板展開狀態被重繪改掉');
});

t('U8 背景工作列：刷新時順序沒變就不搬動節點（不閃爍、不掉點擊）', function () {
  var jobs = [{ id: 'a', state: 'running', step: 1, totalSteps: 9 }, { id: 'b', state: 'queued', step: 0, totalSteps: 9 }];
  var doc = fakeDoc();
  var st = F.createStore({ now: function () { return 1; } });
  var tasks = F.createTaskSource({ list: function () { return { ok: true, jobs: jobs }; }, status: function () {}, cancel: function () {} });
  var pc = F.createMessageCenter(doc, { store: st, taskSource: tasks, now: function () { return 1; }, rowH: 44, viewportH: 320, setInterval: function () { return 1; }, clearInterval: function () {} });
  pc.open();
  var box = findNodes(pc.el, function (n) { return n.className === 'fa-msgc-tasks'; })[0];
  var moves = 0;
  var orig = box.insertBefore;
  box.insertBefore = function () { moves++; return orig.apply(this, arguments); };
  return new Promise(function (r) { setImmediate(r); }).then(function () {
    var first = moves;
    pc.refreshTasks();
    return new Promise(function (r) { setImmediate(r); }).then(function () {
      assert.strictEqual(moves - first, 0, '順序沒變卻搬動了 ' + (moves - first) + ' 次');
    });
  });
});

// ── 標題列固定版面 ──
t('L1 標題列固定版面：更新按鈕有最小寬度、代理標籤固定寬度並省略超出的文字、右側元件不收縮', function () {
  var html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(/#topbar > \* \{ flex-shrink: 0; \}/.test(html), '標題列子元件沒有 flex-shrink:0');
  assert.ok(/#topbar-update-btn \{ min-width: 112px;/.test(html), '更新按鈕沒有最小寬度');
  assert.ok(/#topbar-proxy-status \{[^}]*width: 186px;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/.test(html), '代理標籤沒有固定寬度與省略');
  assert.ok(/#topbar \{ width: 100%;/.test(html), '標題列沒有滿版寬度');
});

t('L2 小鈴鐺：固定寬度、焦點框只在鍵盤焦點時顯示（index.html 與樣式表一致）', function () {
  var html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(/#topbar \.fa-msg-bell:focus-visible \{ outline: 2px solid var\(--fa-msg-acc, #2f81f7\);/.test(html));
  assert.ok(/#topbar \.fa-msg-bell:focus \{ outline: none; \}/.test(html), '滑鼠點了仍有黃色焦點框');
  assert.ok(/width:38px; box-sizing:border-box;/.test(src.slice(WIRE_A, WIRE_B)), '鈴鐺沒有固定寬度');
});

var pass0 = 0;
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
