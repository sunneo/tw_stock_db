// video_report_inapp_core.test.js — 內建後端純函式的單元測試（node 直接跑）。
'use strict';
const assert = require('assert');
const C = require('./video_report_inapp_core.js');
const Core = require('../../video-report/video_report_core.js');

let n = 0;
function check(name, fn) { fn(); n++; console.log('ok - ' + name); }

check('預設後端是 inapp；只有明確指定或設定為 python 才走 python', function () {
  assert.strictEqual(C.resolveBackend(), 'inapp');
  assert.strictEqual(C.resolveBackend(undefined, undefined), 'inapp');
  assert.strictEqual(C.resolveBackend('python', undefined), 'python');
  assert.strictEqual(C.resolveBackend(undefined, 'python'), 'python');
  assert.strictEqual(C.resolveBackend('inapp', 'python'), 'inapp', '明確指定的參數優先於設定');
  assert.strictEqual(C.resolveBackend('PYTHON ', null), 'python');
  assert.strictEqual(C.resolveBackend('whatever', null), 'inapp', '無法辨識的值退回 inapp');
});

check('textUnits：CJK 一字 1.0、拉丁與數字 0.55、空白不算', function () {
  assert.strictEqual(C.textUnits('中 文'), 2);
  assert.ok(Math.abs(C.textUnits('ab1') - 1.65) < 1e-9);
  assert.strictEqual(C.textUnits(''), 0);
});

check('fitSize：字級從大到小，放得下就回傳；放不下回 null', function () {
  assert.strictEqual(C.fitSize(['短文字'], 18, 12, 1000), 18);
  assert.strictEqual(C.fitSize(['一'], 18, 12, 1), null);
});

check('splitPages：長文字切成多頁，每頁字級不超過 MAX、不低於 MIN，內容不遺失', function () {
  const para = '這是一段很長的逐字稿內容。'.repeat(120);
  const pages = C.splitPages(para);
  assert.ok(pages.length > 1, '應該要續頁');
  pages.forEach(function (p) {
    assert.ok(p.size <= C.MAX_SIZE && p.size >= C.MIN_SIZE, '字級超出範圍：' + p.size);
  });
  assert.strictEqual(pages.map(function (p) { return p.text; }).join('').replace(/\n/g, ''), para);
});

check('splitPages：單段超長也會逐字切（不丟字）', function () {
  const s = '字'.repeat(3000);
  const pages = C.splitPages(s);
  assert.strictEqual(pages.map(function (p) { return p.text; }).join(''), s);
});

check('expandSlides：有文字的投影片依切頁展開，cont 標示續頁；沒文字的保留一張', function () {
  const slides = [
    { index: 1, start: 0, end: 30, text: '' },
    { index: 2, start: 30, end: 60, text: '短。' },
    { index: 3, start: 60, end: 120, text: '很長的字。'.repeat(400) }
  ];
  const out = C.expandSlides(slides);
  assert.strictEqual(out[0].cont, null);
  assert.strictEqual(out[1].cont, null);
  assert.ok(out.length > 3, '長文字應該續頁');
  const third = out.filter(function (s) { return s.index === 3; });
  assert.ok(third.length > 1 && third[0].cont[0] === 1 && third[0].cont[1] === third.length);
});

check('pptx 與 pdf 共用同一份展開資料：投影片數＝頁數（同一陣列）', function () {
  const slides = Core.assignSegments(Core.chooseKeyframes([10, 40, 80], 100), [{ start: 1, end: 3, text: 'a' }, { start: 45, end: 50, text: 'b' }], 100);
  const deck = C.expandSlides(slides);
  // 每張原投影片至少一頁；續頁只會增加頁數，不會丟掉任何投影片
  assert.deepStrictEqual(Array.from(new Set(deck.map(function (s) { return s.index; }))), slides.map(function (s) { return s.index; }));
  assert.strictEqual(deck.length, slides.length + deck.filter(function (s) { return s.cont && s.cont[0] > 1; }).length);
});

check('summarizeBatch：總數、成功、失敗附原因、跳過、檔案與大小', function () {
  const r = C.summarizeBatch([
    { name: 'a.mp4', status: 'ok', files: [{ name: 'a.pptx', bytes: 100 }, { name: 'a.pdf', bytes: 50 }] },
    { name: 'b.mp4', status: 'failed', reason: '解碼失敗' },
    { name: 'c.mp4', status: 'skipped', reason: '已存在' }
  ], 'E:/out');
  assert.strictEqual(r.total, 3);
  assert.strictEqual(r.ok, 1);
  assert.deepStrictEqual(r.failed, [{ name: 'b.mp4', reason: '解碼失敗' }]);
  assert.deepStrictEqual(r.skipped, [{ name: 'c.mp4', reason: '已存在' }]);
  assert.strictEqual(r.totalBytes, 150);
  assert.strictEqual(r.outDir, 'E:/out');
});

check('progressMessage：第幾支／總數／階段', function () {
  assert.strictEqual(C.progressMessage(2, 5, 'frames'), '第 2/5 支 · 取影格');
  assert.strictEqual(C.progressMessage(1, 1, 'pdf'), '第 1/1 支 · 產 pdf');
});

check('checkDurationLimit：超過上限明確報錯；沒給上限不判斷', function () {
  assert.strictEqual(C.checkDurationLimit(600, null).ok, true);
  assert.strictEqual(C.checkDurationLimit(600, 1200).ok, true);
  const bad = C.checkDurationLimit(3000, 1200);
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.reason.indexOf('--backend python') >= 0, '要建議命令列版或遠端');
});

check('makeNotifier：沒有 fa.notify 時退回 log；有就用 start／update／finish', function () {
  const logs = [];
  const plain = C.makeNotifier(null, function (m) { logs.push(m); });
  const id = plain.start('開始');
  plain.update(id, '進度');
  plain.finish(id, '完成');
  assert.strictEqual(logs.length, 3);

  const calls = [];
  const fa = { notify: { start: function (o) { calls.push(['start', o.title]); return 'N1'; }, update: function () { calls.push(['update']); }, finish: function () { calls.push(['finish']); } } };
  const wired = C.makeNotifier(fa, function () {});
  const id2 = wired.start('標題');
  wired.update(id2, 'x', 0.5);
  wired.finish(id2, 'y');
  assert.deepStrictEqual(calls.map(function (c) { return c[0]; }), ['start', 'update', 'finish']);
});

console.log('全部 ' + n + ' 項通過');
