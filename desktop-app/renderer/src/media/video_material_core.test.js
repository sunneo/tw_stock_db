// video_material_core.test.js — 影片教材純邏輯測試（假資料，不呼叫任何模型）。
// 執行：node renderer/src/media/video_material_core.test.js
'use strict';
var assert = require('assert');
var C = require('./video_material_core.js');
var PDF = require('./video_material_pdf.js');

var fails = 0, passes = 0;
function t(name, fn) {
  try { fn(); passes++; console.log('ok   ' + name); }
  catch (e) { fails++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

// 合成影格：w×h 灰階，background=v；hand 區塊會移動（只遮住一部分）
function frame(v, w, h, handX) {
  var a = new Array(w * h);
  for (var i = 0; i < a.length; i++) a[i] = v;
  if (handX != null) for (var y = 0; y < h; y++) for (var x = handX; x < handX + 10 && x < w; x++) a[y * w + x] = 255 - v;
  return a;
}

t('分頁：同一頁只有手移動 → 不切頁', function () {
  var fr = [frame(100, 40, 40, 0), frame(100, 40, 40, 10), frame(100, 40, 40, 20), frame(100, 40, 40, 30)];
  var segs = C.segmentPages(fr, { thr: 6 });
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0], { startIdx: 0, endIdx: 3 });
});

t('分頁：整頁換掉 → 切成兩頁', function () {
  var fr = [frame(100, 40, 40, 0), frame(100, 40, 40, 5), frame(200, 40, 40, 5), frame(200, 40, 40, 15)];
  var segs = C.segmentPages(fr, { thr: 6 });
  assert.deepEqual(segs, [{ startIdx: 0, endIdx: 1 }, { startIdx: 2, endIdx: 3 }]);
});

t('分頁：只出現一格的頁不會被漏掉（minRun=1）', function () {
  var fr = [frame(100, 40, 40), frame(100, 40, 40), frame(180, 40, 40), frame(100, 40, 40), frame(100, 40, 40)];
  var segs = C.segmentPages(fr, { thr: 6, minRun: 1 });
  assert.equal(segs.length, 3);
  assert.deepEqual(segs[1], { startIdx: 2, endIdx: 2 });
});

t('分頁：空輸入回傳空陣列', function () {
  assert.deepEqual(C.segmentPages([]), []);
});

t('頁面描述：合格的描述通過並計數推斷元素', function () {
  var d = { index: 1, elements: [
    { type: 'text', src: 'seen', text: 'CVC', x: 500, y: 100, size: 40, bold: true, align: 'center' },
    { type: 'box', src: 'seen', x: 100, y: 300, w: 300, h: 80, r: 12, fill: [255, 220, 0] },
    { type: 'text', src: 'inferred', note: '被手擋住，依前後頁規律推', text: 'fed', x: 200, y: 600, size: 20 }
  ] };
  var r = C.validatePageDesc(d);
  assert.equal(r.ok, true, r.errors.join('；'));
  assert.equal(r.inferredCount, 1);
});

t('頁面描述：缺 src、推斷沒寫 note、座標越界都要被擋下', function () {
  var d = { index: 2, elements: [
    { type: 'text', text: 'a', x: 10, y: 10 },
    { type: 'text', src: 'inferred', text: 'b', x: 10, y: 10 },
    { type: 'circle', src: 'seen', cx: 1200, cy: 10, r: 5 }
  ] };
  var r = C.validatePageDesc(d);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(function (e) { return /缺少 src/.test(e); }));
  assert.ok(r.errors.some(function (e) { return /必須附 note/.test(e); }));
  assert.ok(r.errors.some(function (e) { return /cx/.test(e); }));
});

t('頁面描述：非 Latin-1 文字不合格（不假裝能重畫）', function () {
  var d = { index: 3, elements: [{ type: 'text', src: 'seen', text: '注音', x: 1, y: 1 }] };
  assert.equal(C.validatePageDesc(d).ok, false);
});

t('版面檢查：文字超出頁面與重疊都會回報', function () {
  var d = { index: 1, elements: [
    { type: 'text', src: 'seen', text: 'HELLO', x: 990, y: 500, size: 30 },
    { type: 'text', src: 'seen', text: 'AAA', x: 300, y: 300, size: 20 },
    { type: 'text', src: 'seen', text: 'BBB', x: 302, y: 302, size: 20 }
  ] };
  var issues = C.layoutIssues(d, 595, 842, 36);
  assert.ok(issues.some(function (s) { return /超出頁面/.test(s); }), issues.join(' | '));
  assert.ok(issues.some(function (s) { return /重疊/.test(s); }), issues.join(' | '));
});

t('PDF：measure 依 Helvetica 寬度（大寫 A=667，小寫 i=222）', function () {
  assert.equal(PDF.measure('A', 1000, false), 667);
  assert.equal(PDF.measure('i', 1000, false), 222);
  assert.equal(PDF.measure('A', 1000, true), 722);
});

t('PDF：非 Latin-1 文字直接丟錯', function () {
  var pg = new PDF.Page(595, 842);
  assert.throws(function () { pg.text('注', 10, 10, {}); }, /Latin-1/);
});

t('PDF：JPEG 尺寸讀取（SOF0，16 高 32 寬 3 色）', function () {
  var b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03]);
  var info = PDF.jpegInfo(b);
  assert.deepEqual(info, { h: 16, w: 32, comps: 3 });
});

t('PDF：buildPdf 產出的檔頭、尾與頁數正確', function () {
  var pg = new PDF.Page(595, 842);
  pg.rect(10, 10, 100, 50, { fill: [255, 220, 0], stroke: [0, 0, 0] });
  pg.roundRect(120, 10, 100, 50, 10, { fill: [255, 255, 255] });
  pg.circle(300, 100, 8, { stroke: [0, 0, 0] });
  pg.arrow(10, 200, 200, 200, { color: [0, 0, 0] });
  pg.text('CVC words', 50, 300, { size: 30, bold: true, align: 'center' });
  var bytes = PDF.buildPdf([pg]);
  var head = String.fromCharCode.apply(null, bytes.slice(0, 8));
  var tail = String.fromCharCode.apply(null, bytes.slice(bytes.length - 6));
  assert.equal(head.slice(0, 5), '%PDF-');
  assert.ok(/%%EOF/.test(tail));
  var txt = String.fromCharCode.apply(null, bytes);
  assert.ok(/\/Count 1 /.test(txt));
  assert.ok(/\/MediaBox \[0 0 595 842\]/.test(txt));
});

t('重畫：drawPage 把合格描述畫成 PDF，文字與框都在內容串流裡', function () {
  var d = { index: 1, elements: [
    { type: 'box', src: 'seen', x: 100, y: 100, w: 300, h: 60, r: 10, fill: [255, 220, 0], stroke: [0, 0, 0] },
    { type: 'text', src: 'seen', text: 'pet', x: 250, y: 130, size: 28, bold: true, align: 'center' },
    { type: 'arrow', src: 'seen', x1: 100, y1: 200, x2: 300, y2: 200 }
  ] };
  assert.equal(C.validatePageDesc(d).ok, true);
  var pg = C.drawPage(d, 595, 842, 36);
  var stream = pg.ops.join('\n');
  assert.ok(/\(pet\) Tj/.test(stream));
  assert.ok(/ re /.test(stream) || / c\n/.test(stream) || / c /.test(stream));
  var bytes = PDF.buildPdf([pg]);
  assert.ok(bytes.length > 500);
});

console.log('\n' + passes + ' passed, ' + fails + ' failed');
if (fails) process.exit(1);
