/*
 * 統一的 Office／PDF 輸出入口（UMD，桌面版與網頁版共用）：把「文件模型」或「投影片規格」變成檔案位元組。
 *
 *   render(kind, input, opts)  →  Promise<Uint8Array>
 *     kind = 'docx'：input＝文件模型（同 docgen_render.js）。純內建：toDocxParts ＋ 內建 STORE 型 zip 寫入器。
 *                    不需要 JSZip、Python、LibreOffice、Word，離線可用。
 *     kind = 'pdf' ：input＝文件模型。toPdfmake ＋ 呼叫端注入的 pdfmake（opts.libs.pdfmake，需已註冊 CJK 字型）。
 *     kind = 'pptx'：input＝{ title, slides:[{ title, lines:[字串], notes? }] }。注入的 PptxGenJS（opts.libs.PptxGenJS）。
 *
 *   opts.fonts  = { latin, eastAsia, mono }   三個字體欄位，預設皆為「Microsoft JhengHei」（微軟正黑體）
 *   opts.lang   = 語言標籤，預設 'zh-TW'
 *   opts.libs   = { pdfmake?, PptxGenJS? }    只有 pdf／pptx 需要；缺少時回傳明確錯誤（不假裝成功）
 *
 *   zipStore(files)  →  Uint8Array            files = [{ name, data: 字串或 Uint8Array }]，不壓縮（STORE）的 zip
 *
 * 字型與語言只是「預設值」，呼叫端可覆寫；沒有任何路徑會呼叫外部程式。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docgen_render.js'));
  else root.FaDocOffice = factory(root.FaDocRender);
})(typeof self !== 'undefined' ? self : this, function (FaDocRender) {
  'use strict';

  var DEFAULT_FONT = 'Microsoft JhengHei';
  var DEFAULT_FONTS = { latin: DEFAULT_FONT, eastAsia: DEFAULT_FONT, mono: DEFAULT_FONT };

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
    // 字體與語言：toDocxParts 寫死 Calibri／Microsoft JhengHei、en-US，這裡換成呼叫端指定的值
    Object.keys(parts).forEach(function (k) {
      parts[k] = parts[k]
        .replace(/w:ascii="Calibri"/g, 'w:ascii="' + fonts.latin + '"')
        .replace(/w:hAnsi="Calibri"/g, 'w:hAnsi="' + fonts.latin + '"')
        .replace(/w:eastAsia="Microsoft JhengHei"/g, 'w:eastAsia="' + fonts.eastAsia + '"')
        .replace(/w:lang w:val="en-US"/g, 'w:lang w:val="' + lang + '"');
    });
    var files = Object.keys(parts).map(function (k) { return { name: k, data: parts[k] }; });
    return zipStore(files);
  }

  // ───────── pdf ─────────
  function pdfBytes(doc, opts) {
    var pdfmake = opts && opts.libs && opts.libs.pdfmake;
    if (!pdfmake || typeof pdfmake.createPdf !== 'function') {
      return Promise.reject(new Error('pdf 需要 pdfmake（opts.libs.pdfmake）；未注入時不會改走外部程式'));
    }
    var fonts = fontsOf(opts);
    var def = FaDocRender.toPdfmake(doc);
    def.defaultStyle = Object.assign({}, def.defaultStyle || {}, { font: fonts.latin });
    def.language = langOf(opts);
    return new Promise(function (resolve, reject) {
      try {
        pdfmake.createPdf(def).getBuffer(function (buf) { resolve(new Uint8Array(buf)); });
      } catch (e) { reject(e); }
    });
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
      var s = pres.addSlide();
      if (sl.title) s.addText(String(sl.title), { x: 0.6, y: 0.4, w: 12.1, h: 1.0, fontFace: fonts.latin, fontSize: 30, bold: true, color: '1E3A5F' });
      var lines = (sl.lines || []).map(function (t) { return { text: String(t), options: { bullet: true, breakLine: true } }; });
      if (lines.length) s.addText(lines, { x: 0.6, y: 1.6, w: 12.1, h: 5.4, fontFace: fonts.eastAsia, fontSize: 20, color: '111827', valign: 'top' });
      if (sl.notes) s.addNotes(String(sl.notes));
    });
    return Promise.resolve(pres.write({ outputType: 'uint8array' })).then(function (out) {
      return out instanceof Uint8Array ? out : new Uint8Array(out);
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

  return { render: render, zipStore: zipStore, crc32: crc32, DEFAULT_FONTS: DEFAULT_FONTS, fontsOf: fontsOf };
});
