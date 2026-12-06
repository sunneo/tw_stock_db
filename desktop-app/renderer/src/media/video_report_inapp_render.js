// video_report_inapp_render.js — 影片報告「應用程式內建」的三種產生器（pptx／docx／pdf）。
// 同一份投影片資料（model）交給三個產生器；頁數必須相同（pptx 投影片數＝pdf 頁數＝docx 的投影片區塊數）。
// 函式庫由呼叫端注入（瀏覽器端用 floating-assistant.js 載入的 PptxGenJS／pdfMake／JSZip／FaDocRender），
// 這個檔不碰 DOM、不載 CDN，node 可用假函式庫測。
// model: { title, durationLabel, slides:[{index,start,end,text,size,cont,image:Uint8Array(jpeg)}], transcript:[line] }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReportInappRender = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FONT = '微軟正黑體';          // pptx 字體（Microsoft JhengHei）
  var FONT_PPTX = 'Microsoft JhengHei';
  var PDF_FONT = 'NotoSansTC';      // 呼叫端用 _faEnsureCjkFontRegistered 註冊的中文字型

  function b64(u8) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }

  function stamp(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(r) : p(m) + ':' + p(r);
  }

  function slideTitle(s) {
    return '第 ' + s.index + ' 張' + (s.cont ? '（續 ' + s.cont[0] + '/' + s.cont[1] + '）' : '') + '　' + stamp(s.start) + ' – ' + stamp(s.end);
  }

  // JPEG 尺寸：讀 SOF 標記（0xC0–0xCF，排除 C4／C8／CC）。讀不到回傳 null。
  function jpegSize(u8) {
    if (!u8 || u8.length < 4 || u8[0] !== 0xFF || u8[1] !== 0xD8) return null;
    var i = 2;
    while (i + 9 < u8.length) {
      if (u8[i] !== 0xFF) { i++; continue; }
      var m = u8[i + 1];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        return { h: (u8[i + 5] << 8) | u8[i + 6], w: (u8[i + 7] << 8) | u8[i + 8] };
      }
      var len = (u8[i + 2] << 8) | u8[i + 3];
      i += 2 + len;
    }
    return null;
  }

  function requireImage(s, fmt) {
    if (!s.image || !s.image.length) throw new Error('第 ' + s.index + ' 張沒有影格，無法產生 ' + fmt);
  }

  // ───────── pptx（PptxGenJS，16:9 寬版 13.33×7.5 吋）─────────
  // 版面：左側影格（等比縮放放進 8.2×4.6 吋框）、右側文字（字級由核心決定）、上方標題列。
  async function renderPptx(model, PptxGenJS) {
    if (typeof PptxGenJS !== 'function') throw new Error('pptx 產生器沒有載入（PptxGenJS）');
    var pres = new PptxGenJS();
    pres.layout = 'LAYOUT_WIDE';
    pres.title = String(model.title || 'report');
    (model.slides || []).forEach(function (s) {
      requireImage(s, 'pptx');
      var slide = pres.addSlide();
      slide.addText(slideTitle(s), { x: 0.4, y: 0.15, w: 12.5, h: 0.5, fontFace: FONT_PPTX, fontSize: 16, color: '1E3A5F', bold: true, lang: 'zh-TW' });
      slide.addImage({ data: 'data:image/jpeg;base64,' + b64(s.image), x: 0.4, y: 0.9, w: 8.2, h: 4.6, sizing: { type: 'contain', w: 8.2, h: 4.6 } });
      slide.addText(String(s.text || ''), { x: 8.85, y: 0.9, w: 4.1, h: 6.3, fontFace: FONT_PPTX, fontSize: s.size || 18, color: '111827', valign: 'top', lang: 'zh-TW' });
    });
    var out = await pres.write({ outputType: 'arraybuffer' });
    return new Uint8Array(out);
  }

  // ───────── pdf（pdfMake，每張投影片一頁，橫向 960×540 pt）─────────
  // 呼叫端必須先註冊中文字型（pdfMake.fonts.NotoSansTC）。頁數＝投影片數（每張一個 pageBreak）。
  async function renderPdf(model, pdfMake) {
    if (!pdfMake || typeof pdfMake.createPdf !== 'function') throw new Error('pdf 產生器沒有載入（pdfMake）');
    var content = [];
    (model.slides || []).forEach(function (s, i) {
      requireImage(s, 'pdf');
      content.push({
        stack: [
          { text: slideTitle(s), fontSize: 14, color: '#1E3A5F', bold: true, margin: [0, 0, 0, 6] },
          {
            columns: [
              { width: 540, image: 'data:image/jpeg;base64,' + b64(s.image), fit: [540, 304] },
              { width: '*', text: String(s.text || ''), fontSize: s.size || 18, lineHeight: 1.15, color: '#111827' }
            ],
            columnGap: 16
          }
        ],
        pageBreak: i > 0 ? 'before' : undefined
      });
    });
    var dd = {
      pageSize: { width: 960, height: 540 },
      pageOrientation: 'landscape',
      pageMargins: [30, 24, 30, 24],
      defaultStyle: { font: PDF_FONT },
      info: { title: String(model.title || 'report') },
      content: content
    };
    return await new Promise(function (resolve, reject) {
      try {
        pdfMake.createPdf(dd).getBuffer(function (buf) { resolve(new Uint8Array(buf)); });
      } catch (e) { reject(e); }
    });
  }

  // ───────── docx（docgen 文件模型＋JSZip；影格以 drawing 段落插入）─────────
  // 文字結構交給 FaDocRender.toDocxParts（與 docgen 同一套 XML）；影格是 docgen 模型不支援的圖片，
  // 所以先放 [[IMG:n]] 佔位段落，再換成 drawing 段落並補上 rels 與 media。
  async function renderDocx(model, JSZip, FaDocRender) {
    if (typeof JSZip !== 'function') throw new Error('docx 產生器沒有載入（JSZip）');
    if (!FaDocRender || typeof FaDocRender.toDocxParts !== 'function') throw new Error('docx 產生器沒有載入（FaDocRender）');
    var blocks = [];
    (model.slides || []).forEach(function (s) {
      requireImage(s, 'docx');
      blocks.push({ t: 'h', l: 2, x: slideTitle(s) });
      blocks.push({ t: 'p', x: '[[IMG:' + s.index + ']]' });
      if (s.text) blocks.push({ t: 'p', x: String(s.text) });
    });
    if ((model.transcript || []).length) {
      blocks.push({ t: 'pb' });
      blocks.push({ t: 'h', l: 1, x: '逐字稿' });
      model.transcript.forEach(function (l) { blocks.push({ t: 'p', x: String(l) }); });
    }
    var parts = FaDocRender.toDocxParts({
      title: String(model.title || 'report'),
      meta: { date: model.durationLabel ? '長度 ' + model.durationLabel : '' },
      blocks: blocks
    });
    var doc = parts['word/document.xml'];
    var rels = parts['word/_rels/document.xml.rels'];
    var ct = parts['[Content_Types].xml'];
    var EMU_W = 6.0 * 914400; // 6 吋寬
    var ns = ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
    doc = doc.replace('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"' + ns + '>');
    var media = {};
    (model.slides || []).forEach(function (s) {
      var sz = jpegSize(s.image) || { w: 16, h: 9 };
      var cy = Math.round(EMU_W * sz.h / sz.w);
      var cx = Math.round(EMU_W);
      var rid = 'rIdImg' + s.index, name = 'img' + s.index + '.jpg', id = 1000 + s.index;
      var drawing = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:docPr id="' + id + '" name="' + name + '"/>'
        + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr>'
        + '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        + '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
      var re = new RegExp('<w:p\\b[^>]*>(?:(?!<w:p\\b)[\\s\\S])*?\\[\\[IMG:' + s.index + '\\]\\][\\s\\S]*?</w:p>');
      if (!re.test(doc)) throw new Error('docx 佔位段落找不到：第 ' + s.index + ' 張');
      doc = doc.replace(re, function () { return drawing; });
      rels = rels.replace('</Relationships>', '<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + name + '"/></Relationships>');
      media['word/media/' + name] = s.image;
    });
    ct = ct.replace('</Types>', '<Default Extension="jpg" ContentType="image/jpeg"/></Types>');
    var zip = new JSZip();
    Object.keys(parts).forEach(function (k) {
      if (k === 'word/document.xml') zip.file(k, doc);
      else if (k === 'word/_rels/document.xml.rels') zip.file(k, rels);
      else if (k === '[Content_Types].xml') zip.file(k, ct);
      else zip.file(k, parts[k]);
    });
    Object.keys(media).forEach(function (k) { zip.file(k, media[k]); });
    return await zip.generateAsync({ type: 'uint8array', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  return { renderPptx: renderPptx, renderPdf: renderPdf, renderDocx: renderDocx, jpegSize: jpegSize, slideTitle: slideTitle, stamp: stamp, FONT: FONT };
});
