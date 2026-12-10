// video_report_inapp_render.test.js — 內建三種產生器（經統一入口 FaDocOffice）用假函式庫驗證（node 直接執行）。
'use strict';
var assert = require('assert');
var RN = require('./video_report_inapp_render.js');
var Office = require('../docgen/docgen_office.js');

var pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

// 最小 JPEG 標頭（SOF0，高 9 寬 16）：FaDocRender.imgOf 需要能辨識 JPEG
function fakeJpeg(w, h) {
  var b = [0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  for (var i = 0; i < 20; i++) b.push(0);
  b.push(0xFF, 0xD9);
  return new Uint8Array(b);
}

function model(n) {
  var slides = [];
  for (var i = 1; i <= n; i++) slides.push({ index: i, start: (i - 1) * 10, end: i * 10, text: '第' + i + '段 逐字稿 hello', size: 18, cont: null, image: fakeJpeg(16, 9) });
  return { title: 'lec', durationLabel: '01:00', slides: slides, transcript: ['[00:00] 第一句', '[00:10] 第二句'] };
}

(async function () {
  await t('renderPptx：經 FaDocOffice，每張一頁、有影格與標題、文字', async function () {
    var slides = 0, images = 0, texts = 0;
    function PptxGenJS() {}
    PptxGenJS.prototype.addSlide = function () {
      slides++;
      return { addText: function () { texts++; }, addImage: function () { images++; }, addTable: function () {}, addNotes: function () {} };
    };
    PptxGenJS.prototype.write = async function () { return new Uint8Array([1, 2, 3]); };
    var out = await RN.renderPptx(model(3), PptxGenJS, Office);
    assert.strictEqual(slides, 3); assert.strictEqual(images, 3); assert.ok(texts >= 6, 'texts=' + texts); // 標題＋內文
    assert.strictEqual(out.length, 3);
  });

  await t('renderPptx：缺影格就丟錯（不假成功）', async function () {
    var m = model(2); m.slides[1].image = null;
    function P() {} P.prototype.addSlide = function () { return { addText: function () {}, addImage: function () {}, addTable: function () {}, addNotes: function () {} }; };
    P.prototype.write = async function () { return new Uint8Array(1); };
    await assert.rejects(RN.renderPptx(m, P, Office), /第 2 張沒有影格/);
  });

  await t('renderPdf：經 FaDocOffice，頁數＝投影片數（pageBreak 數＝張數−1），影格都在', async function () {
    var captured = null;
    var pdfMake = {
      createPdf: function (dd) {
        captured = dd;
        return { getBuffer: function (cb) { cb(new Uint8Array([37, 80, 68, 70]).buffer); } };
      }
    };
    var out = await RN.renderPdf(model(4), pdfMake, Office);
    var breaks = captured.content.filter(function (c) { return c.pageBreak === 'after'; }).length;
    assert.strictEqual(breaks, 3);
    assert.strictEqual(Object.keys(captured.images).length, 4);
    assert.strictEqual(captured.defaultStyle.font, 'NotoSansTC');
    assert.ok(Math.abs(captured.pageSize.width - 960) < 0.1, "寬度約 960pt（13.333 吋）");
    assert.strictEqual(out[0], 37);
  });

  await t('renderPdf：文字很長時入口自動續頁（頁數多於關鍵影格數）', async function () {
    var captured = null;
    var pdfMake = { createPdf: function (dd) { captured = dd; return { getBuffer: function (cb) { cb(new Uint8Array([1]).buffer); } }; } };
    var m = model(1);
    m.slides[0].text = new Array(60).join('這是一段很長很長的逐字稿內容，用來測試續頁。');
    await RN.renderPdf(m, pdfMake, Office);
    var pages = captured.content.filter(function (c) { return c.pageBreak === 'after'; }).length + 1;
    assert.ok(pages > 1, '應續頁，實際 ' + pages + ' 頁');
  });

  await t('renderDocx：經 FaDocOffice 內建 zip，影格以 media 檔收進去', async function () {
    var bytes = await RN.renderDocx(model(2), Office);
    var s = Buffer.from(bytes).toString('latin1');
    assert.ok(s.indexOf('word/media/') >= 0, '缺 media');
    assert.ok(s.indexOf('word/document.xml') >= 0, '缺 document');
    assert.ok(s.indexOf('[[IMG:') < 0, '殘留佔位');
  });

  // ── 滿版（layout=fullbleed）：假 PptxGenJS 記錄呼叫，驗證幾何與樣式；頁數＝分頁後的頁數
  function fakePptx() {
    var log = { slides: [] };
    function Pres() { this.layout = null; this.background = null; }
    Pres.prototype.addSlide = function () {
      var sl = { images: [], texts: [], background: null };
      log.slides.push(sl);
      return { set background(v) { sl.background = v; }, get background() { return sl.background; },
        addImage: function (o) { sl.images.push(o); }, addText: function (runs, o) { sl.texts.push({ runs: runs, o: o }); } };
    };
    Pres.prototype.write = function () { return Promise.resolve(new Uint8Array([80, 75])); };
    return { ctor: Pres, log: log };
  }
  var JPG = new Uint8Array([255, 216, 255, 217]);
  var fbModel = {
    title: 't', durationLabel: '00:10',
    layout: { mode: 'fullbleed', fit: 'cover', caption: 'auto' },
    slides: [
      { index: 1, start: 0, end: 5, text: '大家好，今天談頭肩底。', image: JPG, band: { r0: 5, r1: 9, zone: 'bottom' } },
      { index: 2, start: 5, end: 9, text: '甲乙丙丁戊己庚辛壬癸'.repeat(300), image: JPG, band: { r0: 0, r1: 4, zone: 'top' } }
    ]
  };
  await t('滿版 pptx：每頁一張整張影格（cover）＋疊在空白帶的文字框（淡灰半透明、亮字、亮外框、暗陰影）', async function () {
    var f = fakePptx();
    var bytes = await RN.renderPptxFullbleed(fbModel, f.ctor);
    assert.ok(bytes.length > 0);
    var n = f.log.slides.length;
    assert.ok(n > 2, '長文字應續頁，頁數 ' + n);
    var s0 = f.log.slides[0];
    assert.strictEqual(s0.images.length, 1);
    assert.deepStrictEqual([s0.images[0].x, s0.images[0].y, s0.images[0].w, s0.images[0].h], [0, 0, 13.333, 7.5]);
    assert.strictEqual(s0.images[0].sizing.type, 'cover');
    var tx = s0.texts[0].o;
    assert.strictEqual(tx.fill.color, 'A6A6A6');
    assert.strictEqual(tx.fill.transparency, 50);
    assert.strictEqual(tx.outline.color, 'FFFFFF');
    assert.strictEqual(tx.shadow.type, 'outer');
    assert.ok(Math.abs(tx.y - 4.3233) < 0.01, '下方帶的 y：' + tx.y);
    assert.ok(tx.y + tx.h <= 7.5 + 1e-9 && tx.x + tx.w <= 13.334);
    assert.strictEqual(s0.texts[0].runs[0].text, '第 1 張　00:00 – 00:05');
  });
  await t('滿版 pptx：contain 用黑底＋sizing contain；上方帶 band 的文字框在上方', async function () {
    var f = fakePptx();
    var m = { title: 't', layout: { mode: 'fullbleed', fit: 'contain', caption: 'auto' }, slides: [fbModel.slides[1]] };
    await RN.renderPptxFullbleed(m, f.ctor);
    var s = f.log.slides[0];
    assert.strictEqual(s.background.color, '000000');
    assert.strictEqual(s.images[0].sizing.type, 'contain');
    assert.ok(s.texts[0].o.y < 1.0, '上方帶');
  });
  await t('滿版 pptx：沒有空白帶的投影片退到下方預設帶', async function () {
    var f = fakePptx();
    var m = { title: 't', layout: fbModel.layout, slides: [{ index: 1, start: 0, end: 5, text: '短', image: JPG }] };
    await RN.renderPptxFullbleed(m, f.ctor);
    assert.ok(f.log.slides[0].texts[0].o.y > 4, '預設下方');
  });
  await t('fbPages：文字溢出續頁，標題帶「（續 i/n）」', async function () {
    var pages = RN.fbPages(fbModel);
    assert.ok(pages.length >= 3);
    assert.ok(/（續 2\/\d+）$/.test(pages[1].title) || /續/.test(pages[1].title));
  });

  console.log('\n' + pass + ' 項通過');
})();
