// notify_ui.test.js — 通知中心畫面的接線測試（用極簡假 DOM，node 直接跑：node renderer/src/notify/notify_ui.test.js）。
// 驗證：鈴鐺角標、面板內容、預估剩餘時間樣本不足不顯示、細項分頁、系統通知只在不在前景時送、節流。
'use strict';
const assert = require('assert');
const N = require('./notify_core.js');
const U = require('./notify_ui.js');
const D = require('./notify_demo.js');

// ── 假 DOM ──
function fakeEl(tag) {
  const e = {
    tagName: String(tag).toUpperCase(), childNodes: [], style: { cssText: '', set position(v) { this._p = v; }, get position() { return this._p; } },
    attrs: {}, onclick: null, onchange: null, _text: '', className: '', type: '', checked: false, title: '', parentNode: null,
    get textContent() { return this._text + this.childNodes.map((c) => c.textContent).join(''); },
    set textContent(v) { this._text = String(v); this.childNodes = []; },
    appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; },
    append(...cs) { cs.forEach((c) => this.appendChild(typeof c === 'string' ? fakeText(c) : c)); },
    insertBefore(c, ref) { c.parentNode = this; const i = this.childNodes.indexOf(ref); if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; },
    replaceChildren() { this.childNodes = []; },
    remove() { if (this.parentNode) { this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this); } },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getBoundingClientRect() { return { bottom: 40, right: 900 }; },
    querySelectorAll() { return []; },
    click() { if (this.onclick) this.onclick(); }
  };
  e.style.cssText = '';
  return e;
}
function fakeText(s) { return { textContent: String(s), childNodes: [], parentNode: null, remove() {} }; }
function allNodes(root, out) { out = out || []; out.push(root); (root.childNodes || []).forEach((c) => allNodes(c, out)); return out; }
function findButton(root, label) { return allNodes(root).find((n) => n.tagName === 'BUTTON' && n.textContent.indexOf(label) >= 0); }
function textOf(root) { return root.textContent; }
function makeDoc(focused) {
  const body = fakeEl('body');
  return { body, hasFocus: () => !!focused.v, visibilityState: 'visible', defaultView: { innerWidth: 1000 },
    createElement: (t) => fakeEl(t), createTextNode: (s) => fakeText(s), getElementById: () => null };
}

// 讓 setTimeout 可手動推進（節流測試用）
let queue = [];
const realSetTimeout = global.setTimeout, realClearTimeout = global.clearTimeout;
global.setTimeout = (fn) => { queue.push(fn); return queue.length; };
global.clearTimeout = () => {};
const flush = () => { const q = queue; queue = []; q.forEach((f) => f()); };

let clock = 0;
const now = () => clock;
const tests = [];
const check = (name, fn) => tests.push([name, fn]);

check('全部訊息：通知面板標頭固定有按鈕（空通知也有），點了呼叫 onAll', () => {
  const core = N.create({ now });
  const doc = makeDoc({ v: true });
  let n = 0;
  const ui = U.mount({ core, doc, desktop: null, storage: null, onAll: () => { n++; } });
  ui.open();
  flush();
  const b = findButton(ui.panel, '全部訊息');
  assert.ok(b, '面板沒有「全部訊息」按鈕');
  b.onclick();
  assert.strictEqual(n, 1, '點了沒有呼叫 onAll');
  ui.destroy();
});

check('鈴鐺：進行中顯示進度角標；完成後顯示未讀數', () => {
  const core = N.create({ now });
  const focused = { v: true };
  const doc = makeDoc(focused);
  const ui = U.mount({ core, doc, desktop: null, storage: null });
  core.start({ id: 'j', title: '影片報告', progress: { current: 1, total: 4 } });
  flush();
  assert.strictEqual(textOf(ui.bell).indexOf('25%') >= 0 || allNodes(ui.bell).some((n) => n.textContent === '25%'), true, '角標顯示 25%');
  core.finish('j');
  flush();
  assert.ok(allNodes(ui.bell).some((n) => n.textContent === '1'), '完成後未讀角標為 1');
  ui.destroy();
});

check('面板：顯示標題、進度、樣本不足時預估剩餘不顯示數字', () => {
  const core = N.create({ now });
  const doc = makeDoc({ v: true });
  const ui = U.mount({ core, doc, desktop: null, storage: null });
  core.start({ id: 'k', title: '批次A', progress: { current: 2, total: 8 } });
  ui.open(); flush();
  const txt = textOf(ui.panel);
  assert.ok(txt.indexOf('批次A') >= 0, '有標題');
  assert.ok(txt.indexOf('第 2 / 8 個') >= 0 || txt.indexOf('第 3 / 8 個') >= 0, '有第幾個');
  assert.ok(txt.indexOf('樣本不足') >= 0, '樣本不足時不給數字預估');
  ui.destroy();
});

check('細項分頁：850 項一次只建 50 筆，按載入更多才增加', () => {
  const core = N.create({ now });
  const doc = makeDoc({ v: true });
  const ui = U.mount({ core, doc, desktop: null, storage: null });
  const subs = []; for (let i = 0; i < 850; i++) subs.push({ key: 'v' + i, label: 'v' + i + '.mp4' });
  core.start({ id: 'big', title: '大批次', progress: { current: 0, total: 850 }, items: subs });
  ui.open(); flush();
  const toggle = findButton(ui.panel, '展開細項');
  toggle.click(); flush();
  const countLabels = () => allNodes(ui.panel).filter((n) => /(^|\s)v\d+\.mp4/.test(n.textContent || '') && n.childNodes.length === 0).length;
  assert.strictEqual(countLabels(), 50);
  const more = findButton(ui.panel, '載入更多');
  assert.ok(more, '有載入更多按鈕');
  more.click(); flush();
  assert.strictEqual(countLabels(), 100);
  ui.destroy();
});

check('系統通知：視窗不在前景才送；前景不送；設定關掉不送', () => {
  const sent = [];
  const desktop = { notify: (o) => sent.push(o), onNotifyClick: () => () => {} };
  // 在前景：不送
  let focused = { v: true };
  let core = N.create({ now });
  let ui = U.mount({ core, doc: makeDoc(focused), desktop, storage: null });
  core.start({ id: 'a', title: 'A' }); core.finish('a'); flush();
  assert.strictEqual(sent.length, 0, '前景不送');
  ui.destroy();
  // 不在前景：送一次（完成）
  focused = { v: false };
  core = N.create({ now });
  ui = U.mount({ core, doc: makeDoc(focused), desktop, storage: null });
  core.start({ id: 'b', title: 'B', items: [{ key: 'x', label: 'x', status: 'ok' }] });
  core.finish('b'); flush();
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].title.indexOf('完成') === 0 && sent[0].title.indexOf('B') >= 0);
  assert.strictEqual(sent[0].tag, 'b');
  ui.destroy();
  // 設定關閉：不送
  const storage = { getItem: (k) => (k === U.KEY_SYS ? '0' : null), setItem: () => {} };
  core = N.create({ now });
  ui = U.mount({ core, doc: makeDoc({ v: false }), desktop, storage });
  core.start({ id: 'c', title: 'C' }); core.fail('c', '壞了'); flush();
  assert.strictEqual(sent.length, 1, '關閉後不再送');
  ui.destroy();
});

check('節流：同一個瞬間的大量更新只排一次重畫', () => {
  const core = N.create({ now });
  const doc = makeDoc({ v: true });
  const ui = U.mount({ core, doc, desktop: null, storage: null });
  ui.open(); flush();
  core.start({ id: 't', title: 'T', progress: { current: 0, total: 1000 } });
  queue = [];
  for (let i = 1; i <= 200; i++) core.update('t', { progress: { current: i } });
  assert.ok(queue.length <= 1, '排隊的重畫不超過 1 次，實際 ' + queue.length);
  flush();
  ui.destroy();
});

check('示範來源：10 項，含成功、失敗（附原因）、略過；跑完結束並計數', () => {
  const core = N.create({ now });
  const pending = [];
  D.run(core, { step: 1, schedule: (fn) => pending.push(fn) });
  let guard = 0;
  while (pending.length && guard++ < 1000) { pending.shift()(); }
  const it = core.get(D.ID);
  assert.strictEqual(it.status, 'done');
  assert.deepStrictEqual(core.summary(D.ID), { total: 10, ok: 7, failed: 2, skipped: 1, running: 0, queued: 0 });
  assert.ok(it.items.some((s) => s.status === 'failed' && /沒有音軌/.test(s.detail)));
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}
global.setTimeout = realSetTimeout; global.clearTimeout = realClearTimeout;
console.log(failed ? failed + ' 項失敗' : '全部 ' + tests.length + ' 項通過');
process.exitCode = failed ? 1 : 0;
