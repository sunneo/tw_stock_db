/*
 * 統一的 Office／PDF 輸出入口（UMD，桌面版與網頁版共用）：把「文件模型」或「投影片模型」變成檔案位元組。
 *
 *   render(kind, input, opts)  →  Promise<Uint8Array>
 *     kind = 'docx'：input＝文件模型（同 docgen_render.js，區塊可含 {t:'img', data, w?, h?}）。純內建，離線可用。
 *     kind = 'pdf' ：input＝文件模型 → toPdfmake；input＝投影片模型（有 slides、沒有 blocks）→ 每張投影片一頁。
 *                    需要注入的 pdfmake（opts.libs.pdfmake，需已註冊 CJK 字型）。
 *     kind = 'pptx'：input＝投影片模型。需要注入的 PptxGenJS（opts.libs.PptxGenJS）。
 *
 *   投影片模型：{ title, slides:[{ title, lines:[字串], notes?, image?: { data, … }, table?: { head:[], rows:[[]] } }] }
 *     image.data＝Uint8Array／ArrayBuffer／base64／data: 網址（PNG 或 JPEG）。
 *     版面（英吋，16:9 寬螢幕）：有圖時圖在左框 IMG（等比例置中），文字在右框 TXT，表格在右框下方 TBL；
 *     沒有圖時文字用全寬 TXT_FULL，表格在其下方。pptx 與 pdf 共用同一組座標，所以兩邊位置一致。
 *
 *   opts.fonts  = { latin, eastAsia, mono }   三個字體欄位，預設皆為「Microsoft JhengHei」（微軟正黑體）
 *   opts.lang   = 語言標籤，預設 'zh-TW'
 *   opts.libs   = { pdfmake?, PptxGenJS? }    缺少時回傳明確錯誤（不改走外部程式）
 *
 *   zipStore(files) → Uint8Array；crc32(bytes)：內建 zip（STORE）寫入器，對外匯出。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docgen_render.js'));
  else root.FaDocOffice = factory(root.FaDocRender);
})(typeof self !== 'undefined' ? self : this, function (FaDocRender) {
  'use strict';

  var DEFAULT_FONT = 'Microsoft JhengHei';
  var DEFAULT_FONTS = { latin: DEFAULT_FONT, eastAsia: DEFAULT_FONT, mono: DEFAULT_FONT };
  // 投影片版面（英吋）：兩邊（pptx 與 pdf）共用
  var LAYOUT = {
    W: 13.333, H: 7.5,
    TITLE: { x: 0.6, y: 0.4, w: 12.1, h: 1.0 },
    IMG: { x: 0.6, y: 1.6, w: 6.4, h: 5.2 },
    TXT: { x: 7.2, y: 1.6, w: 5.5, h: 2.6 },
    TXT_FULL: { x: 0.6, y: 1.6, w: 12.1, h: 2.6 },
    TBL: { x: 7.2, y: 4.5, w: 5.5, h: 2.4 },
    TBL_FULL: { x: 0.6, y: 4.5, w: 12.1, h: 2.4 }
  };

  function fontsOf(opts) {
    var f = (opts && opts.fonts) || {};
    return { latin: f.latin || DEFAULT_FONTS.latin, eastAsia: f.eastAsia || DEFAULT_FONTS.eastAsia, mono: f.mono || DEFAULT_FONTS.mono };
  }
  function langOf(opts) { return (opts && opts.lang) || 'zh-TW'; }

  // ───────── CRC-32（zip 用，表格只算一次）─────────
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    var u = unescape(encodeURIComponent(s)), out = new Uint8Array(u.length);
    for (var i = 0; i < u.length; i++) out[i] = u.charCodeAt(i);
    return out;
  }

  // ───────── STORE 型 zip（不壓縮，格式最單純，Office 與 unzip 都能讀）─────────
  function zipStore(files) {
    var locals = [], centrals = [], offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    var dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    files.forEach(function (f) {
      var name = utf8(f.name);
      var data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      var crc = crc32(data);
      var lh = new Uint8Array(30 + name.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
      lh.set(name, 30);
      var ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
      ch.set(name, 46);
      locals.push(lh, data);
      centrals.push(ch);
      offset += lh.length + data.length;
    });
    var cdSize = centrals.reduce(function (a, c) { return a + c.length; }, 0);
    var eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
    var total = offset + cdSize + 22, out = new Uint8Array(total), p = 0;
    locals.concat(centrals, [eocd]).forEach(function (part) { out.set(part, p); p += part.length; });
    return out;
  }

  // ───────── docx ─────────
  function docxBytes(doc, opts) {
    var fonts = fontsOf(opts), lang = langOf(opts);
    var parts = FaDocRender.toDocxParts(doc);
    // 字體與語言：toDocxParts 寫死 Calibri／Microsoft JhengHei、en-US，這裡換成呼叫端指定的值（只動文字部件，二進位圖片不動）
    Object.keys(parts).forEach(function (k) {
      if (typeof parts[k] !== 'string') return;
      parts[k] = parts[k]
        .replace(/w:ascii="Calibri"/g, 'w:ascii="' + fonts.latin + '"')
        .replace(/w:hAnsi="Calibri"/g, 'w:hAnsi="' + fonts.latin + '"')
        .replace(/w:eastAsia="Microsoft JhengHei"/g, 'w:eastAsia="' + fonts.eastAsia + '"')
        .replace(/w:lang w:val="en-US"/g, 'w:lang w:val="' + lang + '"');
    });
    var files = Object.keys(parts).map(function (k) { return { name: k, data: parts[k] }; });
    return zipStore(files);
  }

  // ───────── 投影片共用版面 ─────────
  // 每張投影片轉成 {title, lines, image:{dataUrl, x, y, w, h}|null, table:{head,rows}|null, textBox, tableBox}（英吋）
  function slideLayout(sl) {
    var out = { title: sl.title ? String(sl.title) : '', lines: (sl.lines || []).map(String), notes: sl.notes ? String(sl.notes) : '', image: null, table: null };
    out.textBox = sl.image ? LAYOUT.TXT : LAYOUT.TXT_FULL;
    out.tableBox = sl.image ? LAYOUT.TBL : LAYOUT.TBL_FULL;
    if (sl.image) {
      var im = FaDocRender.imgOf(sl.image);
      if (!im) throw new Error('投影片「' + (sl.title || '') + '」的圖片格式不支援（只認 PNG、JPEG）');
      var f = FaDocRender.fitBox(im.w, im.h, LAYOUT.IMG.w, LAYOUT.IMG.h);
      out.image = { dataUrl: im.dataUrl, w: f.w, h: f.h, x: LAYOUT.IMG.x + (LAYOUT.IMG.w - f.w) / 2, y: LAYOUT.IMG.y + (LAYOUT.IMG.h - f.h) / 2 };
    }
    if (sl.table && Array.isArray(sl.table.rows)) out.table = { head: (sl.table.head || []).map(String), rows: sl.table.rows.map(function (r) { return r.map(function (c) { return String(c == null ? '' : c); }); }) };
    return out;
  }

  // ───────── pptx ─────────
  function pptxBytes(spec, opts) {
    var Pptx = opts && opts.libs && opts.libs.PptxGenJS;
    if (typeof Pptx !== 'function') {
      return Promise.reject(new Error('pptx 需要 PptxGenJS（opts.libs.PptxGenJS）；未注入時不會改走外部程式'));
    }
    var fonts = fontsOf(opts);
    var pres = new Pptx();
    pres.layout = 'LAYOUT_WIDE';
    pres.lang = langOf(opts);
    (spec.slides || []).forEach(function (sl) {
      var L = slideLayout(sl), s = pres.addSlide();
      if (L.title) s.addText(L.title, { x: LAYOUT.TITLE.x, y: LAYOUT.TITLE.y, w: LAYOUT.TITLE.w, h: LAYOUT.TITLE.h, fontFace: fonts.latin, fontSize: 30, bold: true, color: '1E3A5F' });
      if (L.image) s.addImage({ data: L.image.dataUrl, x: L.image.x, y: L.image.y, w: L.image.w, h: L.image.h });
      if (L.lines.length) s.addText(L.lines.map(function (t) { return { text: t, options: { bullet: true, breakLine: true } }; }), Object.assign({ fontFace: fonts.eastAsia, fontSize: 20, color: '111827', valign: 'top' }, L.textBox));
      if (L.table) {
        var rows = [L.table.head.map(function (h) { return { text: h, options: { bold: true, color: 'FFFFFF', fill: { color: '1E3A5F' } } }; })];
        L.table.rows.forEach(function (r) { rows.push(r.map(function (c) { return { text: c, options: {} }; })); });
        s.addTable(rows, Object.assign({ fontFace: fonts.eastAsia, fontSize: 14, color: '111827', border: { type: 'solid', color: 'D1D5DB', pt: 0.75 } }, L.tableBox));
      }
      if (L.notes) s.addNotes(L.notes);
    });
    return Promise.resolve(pres.write({ outputType: 'uint8array' })).then(function (out) {
      return out instanceof Uint8Array ? out : new Uint8Array(out);
    });
  }

  // ───────── pdf ─────────
  function pdfDocOf(doc, opts) { return FaDocRender.toPdfmake(doc); }
  // 投影片 → pdfmake：每張投影片一頁（960×540 pt＝13.333×7.5 英吋），座標與 pptx 相同（英吋×72）
  function pdfSlidesOf(spec, opts) {
    var fonts = fontsOf(opts), pt = function (inch) { return inch * 72; };
    var content = [], images = {}, n = 0, slides = spec.slides || [];
    slides.forEach(function (sl, i) {
      var L = slideLayout(sl);
      if (L.title) content.push({ text: L.title, absolutePosition: { x: pt(LAYOUT.TITLE.x), y: pt(LAYOUT.TITLE.y) }, width: pt(LAYOUT.TITLE.w), fontSize: 30, bold: true, color: '#1E3A5F' });
      if (L.image) { var nm = 'img' + (++n); images[nm] = L.image.dataUrl; content.push({ image: nm, width: pt(L.image.w), height: pt(L.image.h), absolutePosition: { x: pt(L.image.x), y: pt(L.image.y) } }); }
      if (L.lines.length) content.push({ ul: L.lines, fontSize: 20, color: '#111827', absolutePosition: { x: pt(L.textBox.x), y: pt(L.textBox.y) }, width: pt(L.textBox.w) });
      if (L.table) {
        var body = [L.table.head.map(function (h) { return { text: h, bold: true, color: '#ffffff', fillColor: '#1E3A5F' }; })];
        L.table.rows.forEach(function (r) { body.push(r.map(function (c) { return { text: c }; })); });
        content.push({ table: { headerRows: 1, widths: L.table.head.map(function () { return '*'; }), body: body }, fontSize: 14, absolutePosition: { x: pt(L.tableBox.x), y: pt(L.tableBox.y) }, width: pt(L.tableBox.w) });
      }
      if (i < slides.length - 1) content.push({ text: '', pageBreak: 'after' });
    });
    return { pageSize: { width: pt(LAYOUT.W), height: pt(LAYOUT.H) }, pageMargins: [0, 0, 0, 0], content: content, images: images, defaultStyle: { font: fonts.latin }, language: langOf(opts) };
  }

  function pdfBytes(input, opts) {
    var pdfmake = opts && opts.libs && opts.libs.pdfmake;
    if (!pdfmake || typeof pdfmake.createPdf !== 'function') {
      return Promise.reject(new Error('pdf 需要 pdfmake（opts.libs.pdfmake）；未注入時不會改走外部程式'));
    }
    var fonts = fontsOf(opts);
    var isSlides = input && input.slides && !input.blocks;
    var def = isSlides ? pdfSlidesOf(input, opts) : pdfDocOf(input, opts);
    if (!isSlides) { def.defaultStyle = Object.assign({}, def.defaultStyle || {}, { font: fonts.latin }); def.language = langOf(opts); }
    return new Promise(function (resolve, reject) {
      try {
        pdfmake.createPdf(def).getBuffer(function (buf) { resolve(new Uint8Array(buf)); });
      } catch (e) { reject(e); }
    });
  }

  function render(kind, input, opts) {
    try {
      if (kind === 'docx') return Promise.resolve(docxBytes(input, opts || {}));
      if (kind === 'pdf') return pdfBytes(input, opts || {});
      if (kind === 'pptx') return pptxBytes(input, opts || {});
      return Promise.reject(new Error('未知的輸出格式：' + kind + '（可用：docx、pdf、pptx）'));
    } catch (e) { return Promise.reject(e); }
  }

  return { render: render, zipStore: zipStore, crc32: crc32, LAYOUT: LAYOUT, DEFAULT_FONTS: DEFAULT_FONTS, fontsOf: fontsOf, slideLayout: slideLayout };
});
