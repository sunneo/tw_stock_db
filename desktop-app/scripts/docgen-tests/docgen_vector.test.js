// docgen_vector.test.js — 向量頁面（input.vector === true）的 pptx／pdf／docx 輸出。假函式庫，不需要真的 pdfmake／PptxGenJS。
// 執行：node scripts/docgen-tests/docgen_vector.test.js
'use strict';
var assert = require('assert');
var path = require('path');
var V = require(path.join(__dirname, '../../renderer/src/docgen/docgen_vector.js'));
var Office = require(path.join(__dirname, '../../renderer/src/docgen/docgen_office.js'));

var passes = 0, fails = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(function () { passes++; console.log('ok   ' + name); }, function (e) { fails++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); });
}

// 1×1 PNG（合法，有 IHDR，docgen 讀得到尺寸）
var PNG1 = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));

var spec = { vector: true, title: 'CVC', pages: [{ elements: [
  { type: 'rect', x: 100, y: 100, w: 300, h: 60, r: 40, fill: [255, 214, 0], stroke: [0, 0, 0], lw: 1 },
  { type: 'text', x: 250, y: 140, text: 'pet', size: 28, bold: true, align: 'center' },
  { type: 'text', x: 100, y: 300, text: '注音教材', size: 20, color: [214, 40, 120] },
  { type: 'circle', cx: 200, cy: 400, r: 30, stroke: [0, 0, 0] },
  { type: 'arrow', x1: 100, y1: 500, x2: 400, y2: 500, color: [0, 0, 0] },
  { type: 'line', x1: 100, y1: 520, x2: 400, y2: 520, stroke: [0, 0, 0] }
] }] };

var tests = [];
tests.push(t('驗證：合格頁面沒有錯誤', function () { assert.deepEqual(V.validatePage(spec.pages[0]), []); }));
tests.push(t('驗證：座標越界、未知 type、空文字都會被指出', function () {
  var errs = V.validatePage({ elements: [{ type: 'rect', x: 2000, y: 1, w: 10, h: 10 }, { type: 'blob' }, { type: 'text', x: 1, y: 1, text: '' }] });
  assert.ok(errs.some(function (e) { return /座標 x/.test(e); }));
  assert.ok(errs.some(function (e) { return /type 不合法/.test(e); }));
  assert.ok(errs.some(function (e) { return /文字為空/.test(e); }));
}));
tests.push(t('版面：居中文字的框以 x 為中心對稱', function () {
  var ops = V.layoutPage({ elements: [{ type: 'text', x: 500, y: 500, text: 'A', size: 20, align: 'center' }] }, V.A4);
  var b = V.boxOf(V.A4), cx = b.x0 + 0.5 * b.w;
  assert.ok(Math.abs((ops[0].x + ops[0].w / 2) - cx) < 1e-6);
}));
tests.push(t('版面：箭頭與圓形輸出正確型別，顏色為 6 位十六進位', function () {
  var ops = V.layoutPage(spec.pages[0], V.A4);
  var kinds = ops.map(function (o) { return o.k; });
  assert.deepEqual(kinds, ['rect', 'text', 'text', 'ellipse', 'arrow', 'line']);
  assert.equal(ops[0].fill, 'FFD600');
}));
tests.push(t('pdf：向量頁面產出 pdfmake 定義（有 canvas、有中文字用 eastAsia 字型）', function () {
  var captured = null;
  var fakePdfmake = { createPdf: function (def) { captured = def; return { getBuffer: function (cb) { cb(new Uint8Array([37, 80, 68, 70])); } }; } };
  return Office.render('pdf', spec, { libs: { pdfmake: fakePdfmake }, fonts: { latin: 'Arial', eastAsia: 'NotoSansTC', mono: 'Arial' } }).then(function (bytes) {
    assert.equal(bytes.length, 4);
    assert.equal(captured.pageSize.width, V.A4.w);
    // 文字現在是固定寬度的單格表格（置中才會在元素框內算），字型與文字都在格子裡
    var cell = null;
    captured.content.forEach(function (c) { if (c.table && c.table.body[0][0].text === '注音教材') cell = c.table.body[0][0]; });
    assert.ok(cell, '找不到「注音教材」的表格格子');
    assert.equal(cell.font, 'NotoSansTC');
    assert.equal(cell.noWrap, true);
    assert.ok(captured.content.some(function (c) { return c.canvas && c.canvas[0].type === 'rect'; }));
    assert.ok(captured.content.some(function (c) { return c.canvas && c.canvas.some(function (x) { return x.type === 'polyline'; }); }));
  });
}));
tests.push(t('版面：置中文字在小方框內垂直置中；同一框內兩行整組平移、不疊在一起', function () {
  // 方框 y 100..160（中心 130）；文字的視覺中線 = 行框頂端 + 0.47 倍字級
  var p = { elements: [
    { type: 'rect', x: 100, y: 100, w: 300, h: 60, r: 0, fill: [255, 214, 0] },
    { type: 'text', x: 250, y: 125, text: 'pet', size: 28, align: 'center' }
  ] };
  var ops = V.layoutPage(p, V.A4);
  var txt = ops.filter(function (o) { return o.k === 'text'; })[0];
  var rect = ops.filter(function (o) { return o.k === 'rect'; })[0];
  assert.ok(Math.abs((txt.y + 0.47 * txt.size) - (rect.y + rect.h / 2)) < 0.01, '單行未置中');
  // 兩行（GET、FREE）在同一個圓內：整組移動，兩行的間距保留
  var q = { elements: [
    { type: 'circle', cx: 500, cy: 430, r: 45, fill: [200, 40, 50] },
    { type: 'text', x: 500, y: 415, text: 'GET', size: 16, align: 'center' },
    { type: 'text', x: 500, y: 440, text: 'FREE', size: 14, align: 'center' }
  ] };
  var qo = V.layoutPage(q, V.A4).filter(function (o) { return o.k === 'text'; });
  var gap = qo[1].y - qo[0].y;
  assert.ok(gap > 0, '兩行順序錯誤');
  var circ = V.layoutPage(q, V.A4).filter(function (o) { return o.k === 'ellipse'; })[0];
  var topV = qo[0].y + 0.47 * qo[0].size, botV = qo[1].y + 0.47 * qo[1].size;
  assert.ok(Math.abs((topV + botV) / 2 - circ.cy) < 0.5, '兩行整組未置中於圓心');
}));
tests.push(t('pptx：自訂 A4 直向版面，中文字用 eastAsia 字型，箭頭帶三角頭', function () {
  var log = { layout: null, texts: [], shapes: [] };
  function FakePptx() {
    this.shapes = { RECTANGLE: 'rect', ROUNDED_RECTANGLE: 'rrect', OVAL: 'oval', LINE: 'line' };
    this.defineLayout = function (o) { log.layout = o; };
    this.addSlide = function () { return { addText: function (txt, o) { log.texts.push({ txt: txt, o: o }); }, addShape: function (k, o) { log.shapes.push({ k: k, o: o }); } }; };
    this.write = function () { return Promise.resolve(new Uint8Array([80, 75])); };
  }
  return Office.render('pptx', spec, { libs: { PptxGenJS: FakePptx }, fonts: { latin: 'Arial', eastAsia: 'NotoSansTC', mono: 'Arial' } }).then(function (bytes) {
    assert.equal(bytes.length, 2);
    assert.equal(log.layout.name, 'A4P');
    assert.ok(Math.abs(log.layout.width - V.A4.w / 72) < 1e-9);
    var cjk = log.texts.filter(function (x) { return x.txt === '注音教材'; })[0];
    assert.equal(cjk.o.fontFace, 'NotoSansTC');
    var arrow = log.shapes.filter(function (s) { return s.k === 'line' && s.o.line.endArrowType === 'triangle'; });
    assert.equal(arrow.length, 1);
    assert.equal(log.shapes.filter(function (s) { return s.k === 'rrect'; }).length, 1);
  });
}));
tests.push(t('docx（raster 模式）：每頁用 rasterPage 的圖片，頁與頁之間分頁', function () {
  var calls = 0;
  var opts = { docxMode: 'raster', rasterPage: function () { calls++; return PNG1; }, fonts: { latin: 'Arial', eastAsia: 'NotoSansTC', mono: 'Arial' } };
  var two = { vector: true, title: 'two', pages: [spec.pages[0], spec.pages[0]] };
  return Office.render('docx', two, opts).then(function (bytes) {
    assert.equal(calls, 2);
    assert.ok(bytes.length > 100);
  });
}));
tests.push(t('docx（raster 模式）沒有 rasterPage 時明說，不假裝完成', function () {
  return Office.render('docx', spec, { docxMode: 'raster' }).then(function () { throw new Error('應該要失敗'); }, function (e) {
    assert.ok(/rasterPage/.test(e.message));
  });
}));
tests.push(t('docx（預設）：文字是可編輯的文字方塊，圖形是錨定形狀，不是整頁圖片', function () {
  var page = { vector: true, title: 'ed', pages: [{ elements: [
    { type: 'text', x: 100, y: 100, text: '可以改的字', size: 20 },
    { type: 'rect', x: 50, y: 50, w: 300, h: 100, r: 0, fill: [255, 214, 0] }
  ] }] };
  return Office.render('docx', page, {}).then(function (bytes) {
    var s = Buffer.from(bytes).toString('utf8');
    assert.ok(/<wps:txbx>[\s\S]*可以改的字/.test(s), '文字應在 wps:txbx 內');
    assert.ok(/prst="rect"/.test(s), '方框應是 DrawingML 形狀');
    assert.ok(!/word\/media\//.test(s), '沒有整頁影像');
  });
}));
// docx 上下層：文字錨點的 relativeHeight 必須大於同頁所有形狀；否則 LibreOffice 會把文字畫在色塊下面（會被蓋住）
function anchorsOf(s) {
  var out = [], re = /<wp:anchor [^>]*relativeHeight="(\d+)"[\s\S]*?<\/wp:anchor>/g, m;
  while ((m = re.exec(s))) out.push({ z: Number(m[1]), isText: /<wps:txbx>/.test(m[0]), xml: m[0] });
  return out;
}
tests.push(t('docx：文字的上下層在同頁所有形狀之上（relativeHeight），文字沒有被色塊蓋住的風險', function () {
  var page = { vector: true, title: 'z', pages: [{ elements: [
    { type: 'rect', x: 50, y: 50, w: 300, h: 100, r: 0, fill: [255, 214, 0] },
    { type: 'circle', cx: 200, cy: 300, r: 30, fill: [255, 255, 255], stroke: [0, 0, 0] },
    { type: 'text', x: 200, y: 90, text: '在色塊上的字', size: 28, bold: true, align: 'center' },
    { type: 'text', x: 200, y: 300, text: '圈內的字', size: 28, bold: true, align: 'center' }
  ] }] };
  return Office.render('docx', page, {}).then(function (bytes) {
    var a = anchorsOf(Buffer.from(bytes).toString('utf8'));
    var texts = a.filter(function (x) { return x.isText; }), shapes = a.filter(function (x) { return !x.isText; });
    assert.equal(texts.length, 2, '應有 2 個文字方塊');
    assert.ok(shapes.length >= 2, '應有形狀');
    var maxShape = Math.max.apply(null, shapes.map(function (x) { return x.z; }));
    texts.forEach(function (x) { assert.ok(x.z > maxShape, '文字 z=' + x.z + ' 不大於形狀 z=' + maxShape + '（會被蓋住）'); });
    // 實測門檻：文字的 relativeHeight 要 ≥ 1000000。舊版文字 z 只是序號（約 3–300），LibreOffice 會把字畫在色塊下面。
    texts.forEach(function (x) { assert.ok(x.z >= 1000000, '文字 z=' + x.z + ' 低於 1000000（LibreOffice 實測會被色塊蓋住）'); });
  });
}));
// docx 文字方塊：不靠實測常數。靠上對齊、內距 0，方塊頂端 = 版面的行框頂端；固定行距 = 1.0 倍字級。
// 基線 = 行頂 + 0.8 倍字級（假設下行高 0.2 倍字級，見 docgen_office.js）。
tests.push(t('docx：文字方塊靠上對齊、內距 0、頂端 = 版面的 y，固定行距 = 1.0 倍字級', function () {
  var page = { vector: true, title: 'h', pages: [{ elements: [{ type: 'text', x: 100, y: 200, text: 'Words', size: 72, bold: true, align: 'center' }] }] };
  return Office.render('docx', page, {}).then(function (bytes) {
    var s = Buffer.from(bytes).toString('utf8');
    assert.ok(/<wps:bodyPr[^>]*anchor="t"/.test(s), '文字方塊應用 anchor=t（靠上）');
    assert.ok(/<wps:bodyPr[^>]*lIns="0"[^>]*tIns="0"[^>]*rIns="0"[^>]*bIns="0"/.test(s), '內距應為 0');
    assert.ok(!/anchor="ctr"/.test(s), '不應再用 anchor=ctr（實測擬合）');
    assert.ok(/w:line="1440" w:lineRule="exact"/.test(s), '固定行距應為 1.0 倍字級（72pt＝1440 twips）');
    var m = /<wp:positionV relativeFrom="page"><wp:posOffset>(\d+)<\/wp:posOffset>/.exec(s);
    assert.ok(m, '找不到文字方塊的垂直位置');
    var topPt = Number(m[1]) / 12700;
    // 版面的行框頂端（pt）：與 pdf、pptx 用的是同一個 y
    var layoutY = V.layoutPage(page.pages[0], V.A4)[0].y;
    assert.ok(Math.abs(topPt - layoutY) < 0.05, '文字方塊頂端 ' + topPt.toFixed(2) + ' pt，應等於版面的 y=' + layoutY.toFixed(2));
  });
}));

tests.push(t('輸出：不合格的向量頁面整份拒絕，列出錯誤', function () {
  var bad = { vector: true, pages: [{ elements: [{ type: 'text', x: 5, y: 5, text: '' }] }] };
  return Office.render('pdf', bad, { libs: { pdfmake: { createPdf: function () { return {}; } } } }).then(function () { throw new Error('應該要失敗'); }, function (e) {
    assert.ok(/向量頁面不合格/.test(e.message) && /文字為空/.test(e.message));
  });
}));
tests.push(t('既有行為不變：非向量輸入仍走原本的 docx（不要求 rasterPage）', function () {
  var doc = { title: 'x', blocks: [{ t: 'p', x: 'hello' }] };
  return Office.render('docx', doc, {}).then(function (bytes) { assert.ok(bytes.length > 100); });
}));

tests.push(t('影像：缺 data 或尺寸為零會被擋；JPEG 位元組轉成 data: 網址', function () {
  var errs = V.validatePage({ elements: [{ type: 'image', x: 1, y: 1, w: 0, h: 10 }] });
  assert.ok(errs.some(function (e) { return /影像缺 w／h/.test(e); }));
  assert.ok(errs.some(function (e) { return /影像缺 data/.test(e); }));
  var jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  assert.ok(V.dataUrlOf(jpeg).indexOf('data:image/jpeg;base64,') === 0);
  assert.ok(V.dataUrlOf(PNG1).indexOf('data:image/png;base64,') === 0);
}));
tests.push(t('影像：pdf 與 pptx 都放進頁面（pdf 用 data 網址，pptx 用 addImage）', function () {
  var imgSpec = { vector: true, pages: [{ elements: [{ type: 'image', x: 0, y: 0, w: 500, h: 500, data: PNG1 }] }] };
  var captured = null, addImg = null;
  var fakePdf = { createPdf: function (def) { captured = def; return { getBuffer: function (cb) { cb(new Uint8Array([1])); } }; } };
  function FakePptx() {
    this.shapes = {}; this.defineLayout = function () {};
    this.addSlide = function () { return { addText: function () {}, addShape: function () {}, addImage: function (o) { addImg = o; } }; };
    this.write = function () { return Promise.resolve(new Uint8Array([1])); };
  }
  return Office.render('pdf', imgSpec, { libs: { pdfmake: fakePdf }, fonts: {} }).then(function () {
    assert.ok(captured.content[0].image.indexOf('data:image/png;base64,') === 0);
    return Office.render('pptx', imgSpec, { libs: { PptxGenJS: FakePptx }, fonts: {} });
  }).then(function () {
    assert.ok(addImg && addImg.data.indexOf('data:image/png;base64,') === 0);
  });
}));

Promise.all(tests).then(function () {
  console.log('\ndocgen_vector: ' + passes + ' passed, ' + fails + ' failed');
  if (fails) process.exit(1);
});
