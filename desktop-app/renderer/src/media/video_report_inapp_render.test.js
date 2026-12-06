// video_report_inapp_render.test.js — 內建三種產生器用假函式庫驗證（node 直接執行）。
'use strict';
var assert = require('assert');
var RN = require('./video_report_inapp_render.js');
var FaDocRender = require('../docgen/docgen_render.js');

var pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

// 最小 JPEG 標頭（SOF0，高 9 寬 16）
function fakeJpeg(w, h) {
  var b = [0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 0x01, 0x01, 0x11, 0x00];
  for (var i = 0; i < 20; i++) b.push(0);
  return new Uint8Array(b);
}

function model(n) {
  var slides = [];
  for (var i = 1; i <= n; i++) slides.push({ index: i, start: (i - 1) * 10, end: i * 10, text: '第' + i + '段 逐字稿 hello', size: 18, cont: null, image: fakeJpeg(16, 9) });
  return { title: 'lec', durationLabel: '01:00', slides: slides, transcript: ['[00:00] 第一句', '[00:10] 第二句'] };
}

function fakeJSZip() {
  function Z() { this.files = {}; }
  Z.prototype.file = function (k, v) { this.files[k] = v; };
  Z.prototype.generateAsync = async function () { return new Uint8Array([80, 75]); };
  return Z;
}

(async function () {
  await t('jpegSize 讀得到 16×9', async function () {
    assert.deepStrictEqual(RN.jpegSize(fakeJpeg(16, 9)), { w: 16, h: 9 });
    assert.strictEqual(RN.jpegSize(new Uint8Array([1, 2, 3])), null);
  });

  await t('renderPptx：每張一頁、影格與文字都放進去（假 PptxGenJS）', async function () {
    var slides = 0, images = 0, texts = 0;
    function PptxGenJS() { this.layout = ''; }
    PptxGenJS.prototype.addSlide = function () {
      slides++;
      return { addText: function () { texts++; }, addImage: function () { images++; } };
    };
    PptxGenJS.prototype.write = async function () { return new Uint8Array([1, 2, 3]).buffer; };
    var out = await RN.renderPptx(model(3), PptxGenJS);
    assert.strictEqual(slides, 3); assert.strictEqual(images, 3); assert.strictEqual(texts, 6); // 標題＋內文
    assert.strictEqual(out.length, 3);
  });

  await t('renderPptx：缺影格就丟錯（不假成功）', async function () {
    var m = model(2); m.slides[1].image = null;
    function P() {} P.prototype.addSlide = function () { return { addText: function () {}, addImage: function () {} }; };
    P.prototype.write = async function () { return new ArrayBuffer(1); };
    await assert.rejects(RN.renderPptx(m, P), /第 2 張沒有影格/);
  });

  await t('renderPdf：頁數＝投影片數（每張一個 pageBreak 起點，第一張無）', async function () {
    var captured = null;
    var pdfMake = {
      createPdf: function (dd) {
        captured = dd;
        return { getBuffer: function (cb) { cb(new Uint8Array([37, 80, 68, 70]).buffer); } };
      }
    };
    var out = await RN.renderPdf(model(4), pdfMake);
    var breaks = captured.content.filter(function (c) { return c.pageBreak === 'before'; }).length;
    assert.strictEqual(captured.content.length, 4);
    assert.strictEqual(breaks, 3);
    assert.strictEqual(captured.defaultStyle.font, 'NotoSansTC');
    assert.strictEqual(out[0], 37);
  });

  await t('renderDocx：影格以 drawing 段落插入、rels 與 media 都在、沒有殘留佔位', async function () {
    var zipFiles = null;
    var Z = fakeJSZip();
    var orig = Z.prototype.generateAsync;
    Z.prototype.generateAsync = async function () { zipFiles = this.files; return orig.call(this); };
    await RN.renderDocx(model(2), Z, FaDocRender);
    var doc = zipFiles['word/document.xml'];
    assert.ok(doc.indexOf('[[IMG:') < 0, '殘留佔位');
    assert.ok(doc.indexOf('r:embed="rIdImg1"') >= 0 && doc.indexOf('r:embed="rIdImg2"') >= 0, '缺 drawing');
    assert.ok(zipFiles['word/_rels/document.xml.rels'].indexOf('rIdImg2') >= 0, '缺 rels');
    assert.ok(zipFiles['word/media/img1.jpg'] && zipFiles['word/media/img2.jpg'], '缺 media');
    assert.ok(doc.indexOf('逐字稿') >= 0, '缺逐字稿區');
    assert.ok(zipFiles['[Content_Types].xml'].indexOf('Extension="jpg"') >= 0, '缺 jpg content type');
  });

  console.log('\n' + pass + ' 項通過');
})();
