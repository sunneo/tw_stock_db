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
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docgen_render.js'), require('./docgen_vector.js'));
  // 嵌入 floating-assistant.js 時 self 是 holder，FaDocRender 是外層 const（見 embed-code-ui.js 的 DOCOFFICE 區塊）；獨立載入時走全域
  else root.FaDocOffice = factory(typeof FaDocRender !== 'undefined' ? FaDocRender : root.FaDocRender, typeof FaDocVector !== 'undefined' ? FaDocVector : root.FaDocVector);
})(typeof self !== 'undefined' ? self : this, function (FaDocRender, FaDocVector) {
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

  // ───────── 投影片版面（英吋；pptx 與 pdf 共用同一份計算結果）─────────
  var PT = 72;
  var SLIDE_W = 13.333, SLIDE_H = 7.5;          // 16:9 寬螢幕，pdf 頁寬 = SLIDE_W × 72 = 959.976 pt，與 pptx 一致
  var AREA = { x: 0.6, y: 1.6, w: SLIDE_W - 1.2, h: 5.4 };  // 內容區（標題以下）
  var TITLE = { x: 0.6, y: 0.4, w: SLIDE_W - 1.2, h: 1.0 };
  var GAP = 0.4;                                  // 影格與文字欄之間的間距（英吋）
  var FONT_MAX = 20, FONT_MIN = 12;               // 字級：先由 20 往下縮，最小 12
  var LINE_H = 1.35, PARA_GAP = 0.45, BULLET_PT = 18;
  var TBL_ROW_IN = 0.4, TBL_MAX_IN = 2.4;

  function isCjk(cp) { return cp >= 0x2e80; }
  // 粗估字寬（pt）：CJK 1 em，其他 0.55 em
  function charW(ch, size) { return (isCjk(ch.codePointAt(0)) ? 1.0 : 0.55) * size; }
  // 一段文字在寬度 widthPt 內排成幾行（貪婪換行，粗估）
  function countLines(text, size, widthPt) {
    var n = 1, cur = 0, chars = Array.from(String(text));
    for (var i = 0; i < chars.length; i++) {
      var cw = charW(chars[i], size);
      if (cur + cw > widthPt && cur > 0) { n++; cur = cw; } else { cur += cw; }
    }
    return n;
  }
  // 段落清單（條列＋逐字稿）在指定字級與寬度下的高度（pt）
  function itemsHeight(items, size, widthPt) {
    var h = 0;
    items.forEach(function (it) {
      var w = widthPt - (it.bullet ? BULLET_PT : 0);
      h += countLines(it.text, size, w) * size * LINE_H + size * PARA_GAP;
    });
    return h;
  }
  // 由大到小找能放進高度 hPt 的字級；都放不下回 0
  function fitSize(items, widthPt, hPt) {
    for (var s = FONT_MAX; s >= FONT_MIN; s--) {
      if (itemsHeight(items, s, widthPt) <= hPt) return s;
    }
    return 0;
  }
  function tableHeightIn(tbl) {
    if (!tbl) return 0;
    return Math.min(TBL_MAX_IN, (tbl.rows.length + 1) * TBL_ROW_IN);
  }
  function imageAspect(im) { return im.w / im.h; }

  // 版面：依影格比例與文字量決定影格與文字欄的位置大小（英吋）
  function layoutFor(hasImage, aspect, tblH) {
    var L = { image: null, text: null, table: null };
    var textTop = AREA.y, textH = AREA.h - tblH - (tblH ? 0.2 : 0);
    if (hasImage) {
      var maxW = 6.4, maxH = AREA.h;                       // 影格框：左欄最寬 6.4 吋
      var f = FaDocRender.fitBox(aspect, 1, maxW, maxH);  // 比例縮放
      var imgW = f.w, imgH = f.h;
      L.image = { x: AREA.x, y: AREA.y + (AREA.h - imgH) / 2, w: imgW, h: imgH };
      var tx = AREA.x + imgW + GAP;
      L.text = { x: tx, y: textTop, w: AREA.x + AREA.w - tx, h: textH };
    } else {
      L.text = { x: AREA.x, y: textTop, w: AREA.w, h: textH };
    }
    if (tblH) {
      L.table = { x: L.text.x, y: AREA.y + textH + 0.2, w: L.text.w, h: tblH };
    }
    return L;
  }

  // 把一張投影片（輸入模型）拆成一頁或多頁（溢出時依文字量自動續頁）。
  // 每頁：{ title, items:[{text,bullet}], image, table(只放第一頁), notes(只放第一頁) }
  function paginateSlide(sl) {
    var items = [];
    (sl.lines || []).forEach(function (t) { items.push({ text: String(t), bullet: true }); });
    if (sl.transcript) String(sl.transcript).split(/\n+/).forEach(function (p) { if (p.trim()) items.push({ text: p.trim(), bullet: false }); });
    var im = null;
    if (sl.image) {
      im = FaDocRender.imgOf(sl.image);
      if (!im) throw new Error('投影片「' + (sl.title || '') + '」的圖片格式不支援（只認 PNG、JPEG）');
    }
    var tbl = null;
    if (sl.table && Array.isArray(sl.table.rows)) tbl = { head: (sl.table.head || []).map(String), rows: sl.table.rows.map(function (r) { return r.map(function (c) { return String(c == null ? '' : c); }); }) };
    var L = layoutFor(!!im, im ? imageAspect(im) : 1, tableHeightIn(tbl));
    var widthPt = L.text.w * PT, hPt = L.text.h * PT;
    // 逐項放進頁面；放不下（以最小字級計）就換頁；單項超過一頁就按字切開
    var pages = [], cur = [];
    function fitsAt(list, size) { return itemsHeight(list, size, widthPt) <= hPt; }
    items.forEach(function (it) {
      var trial = cur.concat([it]);
      if (fitsAt(trial, FONT_MIN)) { cur = trial; return; }
      if (cur.length) { pages.push(cur); cur = []; }
      var rest = it.text;
      while (rest.length) {
        var take = rest.length;
        while (take > 1 && !fitsAt([{ text: rest.slice(0, take), bullet: it.bullet }], FONT_MIN)) take--;
        cur.push({ text: rest.slice(0, take), bullet: it.bullet });
        rest = rest.slice(take);
        if (rest.length) { pages.push(cur); cur = []; }
      }
    });
    if (cur.length || !pages.length) pages.push(cur);
    var n = pages.length;
    return pages.map(function (its, i) {
      var title = sl.title ? String(sl.title) : '';
      if (n > 1 && title) title = title + '（續 ' + (i + 1) + '/' + n + '）';
      return { title: title, items: its, image: im, table: i === 0 ? tbl : null, notes: i === 0 && sl.notes ? String(sl.notes) : '' };
    });
  }

  // 整份投影片 → 頁清單，並算好每頁的版面（pptx 與 pdf 都用這份結果）
  function layoutSlides(spec) {
    var pages = [];
    (spec.slides || []).forEach(function (sl) { paginateSlide(sl).forEach(function (p) { pages.push(p); }); });
    return pages.map(function (p) {
      var tblH = tableHeightIn(p.table);
      var L = layoutFor(!!p.image, p.image ? imageAspect(p.image) : 1, tblH);
      var size = fitSize(p.items, L.text.w * PT, L.text.h * PT) || FONT_MIN;
      var imgFit = p.image ? L.image : null;
      return {
        title: p.title, items: p.items, size: size, notes: p.notes,
        image: imgFit ? { dataUrl: p.image.dataUrl, x: imgFit.x, y: imgFit.y, w: imgFit.w, h: imgFit.h } : null,
        text: L.text, table: p.table ? { head: p.table.head, rows: p.table.rows, box: L.table } : null
      };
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
    layoutSlides(spec).forEach(function (P) {
      var s = pres.addSlide();
      if (P.title) s.addText(P.title, { x: TITLE.x, y: TITLE.y, w: TITLE.w, h: TITLE.h, fontFace: fonts.latin, fontSize: 30, bold: true, color: '1E3A5F' });
      if (P.image) s.addImage({ data: P.image.dataUrl, x: P.image.x, y: P.image.y, w: P.image.w, h: P.image.h });
      if (P.items.length) {
        s.addText(P.items.map(function (it) { return { text: it.text, options: it.bullet ? { bullet: true, breakLine: true, paraSpaceAfter: 6 } : { breakLine: true, paraSpaceAfter: 6 } }; }),
          { x: P.text.x, y: P.text.y, w: P.text.w, h: P.text.h, fontFace: fonts.eastAsia, fontSize: P.size, color: '111827', valign: 'top' });
      }
      if (P.table) {
        var rows = [P.table.head.map(function (h) { return { text: h, options: { bold: true, color: 'FFFFFF', fill: { color: '1E3A5F' } } }; })];
        P.table.rows.forEach(function (r) { rows.push(r.map(function (c) { return { text: c, options: {} }; })); });
        s.addTable(rows, { x: P.table.box.x, y: P.table.box.y, w: P.table.box.w, fontFace: fonts.eastAsia, fontSize: 14, color: '111827', border: { type: 'solid', color: 'D1D5DB', pt: 0.75 } });
      }
      if (P.notes) s.addNotes(P.notes);
    });
    return Promise.resolve(pres.write({ outputType: 'uint8array' })).then(function (out) {
      return out instanceof Uint8Array ? out : new Uint8Array(out);
    });
  }

  // ───────── pdf ─────────
  // 投影片 → pdfmake：每頁一張投影片（頁寬 SLIDE_W×72 pt，座標與 pptx 相同）
  function pdfSlidesOf(spec, opts) {
    var fonts = fontsOf(opts), pt = function (inch) { return inch * PT; };
    var content = [], images = {}, n = 0, pages = layoutSlides(spec);
    pages.forEach(function (P, i) {
      if (P.title) content.push({ text: P.title, absolutePosition: { x: pt(TITLE.x), y: pt(TITLE.y) }, width: pt(TITLE.w), fontSize: 30, bold: true, color: '#1E3A5F' });
      if (P.image) { var nm = 'img' + (++n); images[nm] = P.image.dataUrl; content.push({ image: nm, width: pt(P.image.w), height: pt(P.image.h), absolutePosition: { x: pt(P.image.x), y: pt(P.image.y) } }); }
      if (P.items.length) {
        content.push({
          stack: P.items.map(function (it) { return it.bullet ? { ul: [it.text], margin: [0, 0, 0, P.size * 0.45] } : { text: it.text, margin: [0, 0, 0, P.size * 0.45] }; }),
          fontSize: P.size, lineHeight: LINE_H, color: '#111827', absolutePosition: { x: pt(P.text.x), y: pt(P.text.y) }, width: pt(P.text.w)
        });
      }
      if (P.table) {
        var body = [P.table.head.map(function (h) { return { text: h, bold: true, color: '#ffffff', fillColor: '#1E3A5F' }; })];
        P.table.rows.forEach(function (r) { body.push(r.map(function (c) { return { text: c }; })); });
        content.push({ table: { headerRows: 1, widths: P.table.head.map(function () { return '*'; }), body: body }, fontSize: 14, absolutePosition: { x: pt(P.table.box.x), y: pt(P.table.box.y) }, width: pt(P.table.box.w) });
      }
      if (i < pages.length - 1) content.push({ text: '', pageBreak: 'after' });
    });
    return { pageSize: { width: SLIDE_W * PT, height: SLIDE_H * PT }, pageMargins: [0, 0, 0, 0], content: content, images: images, defaultStyle: { font: fonts.latin }, language: langOf(opts) };
  }

  function pdfDocOf(doc, opts) { return FaDocRender.toPdfmake(doc); }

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

  // ───────── 向量頁面（input.vector === true）：新增的輸出路徑，既有的文件／投影片行為不改 ─────────
  // 座標與版面由 docgen_vector.js 算好（A4 直向、pt），三種格式共用。
  function vecCheck(spec) {
    var pages = spec.pages || [], errs = [];
    if (!pages.length) errs.push('沒有頁面（pages 是空的）');
    pages.forEach(function (p, i) {
      FaDocVector.validatePage(p).forEach(function (e) { errs.push('第 ' + (i + 1) + ' 頁：' + e); });
    });
    if (errs.length) throw new Error('向量頁面不合格：' + errs.slice(0, 6).join('；'));
    return pages;
  }

  function vecPptxBytes(spec, opts) {
    var Pptx = opts && opts.libs && opts.libs.PptxGenJS;
    if (typeof Pptx !== 'function') return Promise.reject(new Error('pptx 需要 PptxGenJS（opts.libs.PptxGenJS）'));
    var pages = vecCheck(spec), fonts = fontsOf(opts), V = FaDocVector;
    var pres = new Pptx();
    pres.defineLayout({ name: 'A4P', width: V.A4.w / PT, height: V.A4.h / PT });
    pres.layout = 'A4P';
    pres.lang = langOf(opts);
    var sh = pres.shapes || {}, inch = function (v) { return v / PT; };
    pages.forEach(function (page) {
      var s = pres.addSlide();
      V.layoutPage(page, V.A4).forEach(function (o) {
        if (o.k === 'text') {
          s.addText(o.text, { x: inch(o.x), y: inch(o.y), w: inch(o.w), h: inch(o.h), fontFace: o.cjk ? fonts.eastAsia : fonts.latin, fontSize: o.size, bold: o.bold, color: o.color, align: o.align, valign: 'top', margin: 0 });
        } else if (o.k === 'rect') {
          s.addShape(o.r > 0 ? sh.ROUNDED_RECTANGLE : sh.RECTANGLE, { x: inch(o.x), y: inch(o.y), w: inch(o.w), h: inch(o.h), rectRadius: o.r > 0 ? inch(o.r) : undefined,
            fill: o.fill ? { color: o.fill } : { type: 'none' }, line: o.stroke ? { color: o.stroke, width: o.lw } : { type: 'none' } });
        } else if (o.k === 'ellipse') {
          s.addShape(sh.OVAL, { x: inch(o.cx - o.rx), y: inch(o.cy - o.ry), w: inch(2 * o.rx), h: inch(2 * o.ry),
            fill: o.fill ? { color: o.fill } : { type: 'none' }, line: o.stroke ? { color: o.stroke, width: o.lw } : { type: 'none' } });
        } else if (o.k === 'image') {
          s.addImage({ data: o.dataUrl, x: inch(o.x), y: inch(o.y), w: inch(o.w), h: inch(o.h) });
        } else if (o.k === 'line' || o.k === 'arrow') {
          var x = Math.min(o.x1, o.x2), y = Math.min(o.y1, o.y2);
          s.addShape(sh.LINE, { x: inch(x), y: inch(y), w: inch(Math.abs(o.x2 - o.x1)), h: inch(Math.abs(o.y2 - o.y1)), flipH: o.x2 < o.x1, flipV: o.y2 < o.y1,
            line: { color: o.k === 'arrow' ? o.color : o.stroke, width: o.lw, endArrowType: o.k === 'arrow' ? 'triangle' : undefined } });
        }
      });
    });
    return Promise.resolve(pres.write({ outputType: 'uint8array' })).then(function (out) { return out instanceof Uint8Array ? out : new Uint8Array(out); });
  }

  function vecPdfBytes(spec, opts) {
    var pdfmake = opts && opts.libs && opts.libs.pdfmake;
    if (!pdfmake || typeof pdfmake.createPdf !== 'function') return Promise.reject(new Error('pdf 需要 pdfmake（opts.libs.pdfmake）'));
    var pages = vecCheck(spec), fonts = fontsOf(opts), V = FaDocVector, content = [];
    pages.forEach(function (page, i) {
      V.layoutPage(page, V.A4).forEach(function (o) {
        if (o.k === 'text') {
          // pdfmake 的文字節點不會受 width 限制：置中／靠右是在「到頁面右緣的剩餘寬度」裡對齊，字會跑出元素框。
          // 改用固定寬度、無框線、不換行的單格表格，對齊才是在 o.w 這個寬度裡算。
          content.push({
            // 版面操作的 y 是行框頂端、基線在 +0.8 倍字級；pdfmake 的基線在 +1.16 倍字級（實測），所以這裡往上移 0.36 倍字級
            absolutePosition: { x: o.x, y: o.y - 0.36 * o.size },
            table: { widths: [o.w], body: [[{ text: o.text, noWrap: true, fontSize: o.size, bold: o.bold, color: '#' + o.color, alignment: o.align, font: o.cjk ? fonts.eastAsia : fonts.latin }]] },
            layout: { hLineWidth: function () { return 0; }, vLineWidth: function () { return 0; }, paddingLeft: function () { return 0; }, paddingRight: function () { return 0; }, paddingTop: function () { return 0; }, paddingBottom: function () { return 0; } }
          });
        } else if (o.k === 'rect') {
          var rc = { type: 'rect', x: 0, y: 0, w: o.w, h: o.h, r: o.r, lineWidth: o.lw };
          if (o.fill) rc.color = '#' + o.fill; if (o.stroke) rc.lineColor = '#' + o.stroke; else rc.lineColor = o.fill ? '#' + o.fill : '#000000';
          content.push({ canvas: [rc], absolutePosition: { x: o.x, y: o.y } });
        } else if (o.k === 'ellipse') {
          var ec = { type: 'ellipse', x: o.cx, y: o.cy, r1: o.rx, r2: o.ry, lineWidth: o.lw };
          if (o.fill) ec.color = '#' + o.fill; if (o.stroke) ec.lineColor = '#' + o.stroke; else ec.lineColor = o.fill ? '#' + o.fill : '#000000';
          content.push({ canvas: [ec], absolutePosition: { x: 0, y: 0 } });
        } else if (o.k === 'line') {
          content.push({ canvas: [{ type: 'line', x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, lineWidth: o.lw, lineColor: '#' + o.stroke }], absolutePosition: { x: 0, y: 0 } });
        } else if (o.k === 'image') {
          content.push({ image: o.dataUrl, absolutePosition: { x: o.x, y: o.y }, width: o.w, height: o.h });
        } else if (o.k === 'arrow') {
          var dx = o.x2 - o.x1, dy = o.y2 - o.y1, L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L;
          var hl = 9, hw = 6, bx = o.x2 - ux * hl, by = o.y2 - uy * hl, px = -uy * hw / 2, py = ux * hw / 2;
          content.push({ canvas: [
            { type: 'line', x1: o.x1, y1: o.y1, x2: bx, y2: by, lineWidth: o.lw, lineColor: '#' + o.color },
            { type: 'polyline', points: [{ x: o.x2, y: o.y2 }, { x: bx + px, y: by + py }, { x: bx - px, y: by - py }], closePath: true, color: '#' + o.color, lineWidth: 0 }
          ], absolutePosition: { x: 0, y: 0 } });
        }
      });
      if (i < pages.length - 1) content.push({ text: '', pageBreak: 'after' });
    });
    var def = { pageSize: { width: V.A4.w, height: V.A4.h }, pageMargins: [0, 0, 0, 0], content: content, defaultStyle: { font: fonts.latin }, language: langOf(opts) };
    return new Promise(function (resolve, reject) {
      try { pdfmake.createPdf(def).getBuffer(function (buf) { resolve(new Uint8Array(buf)); }); }
      catch (e) { reject(e); }
    });
  }

  // docx（預設）：每頁是一段帶「錨定」圖形的段落，文字是可編輯的文字方塊（wps:txbx），方框、圓、線、箭頭是 DrawingML 形狀，
  // 影像是錨定圖片。位置用「相對於頁面」的絕對座標（EMU），與 pdf／pptx 用同一份 layoutPage 的座標，所以版面對得上。
  // opts.docxMode === 'raster' 才走舊的整頁 PNG 路線（每頁是圖片、不能改字），需要 opts.rasterPage。
  var EMU_PT = 12700;
  function emu(pt) { return Math.round(pt * EMU_PT); }
  function xmlEsc(s) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function solidOrNo(hex) { return hex ? '<a:solidFill><a:srgbClr val="' + hex + '"/></a:solidFill>' : '<a:noFill/>'; }
  // 錨定到頁面的圖形外殼（位置用 pt，轉成 EMU）。graphic 是 a:graphicData 裡的內容；uri 決定它是形狀還是圖片。
  function anchorXml(id, box, z, uri, inner, name) {
    return '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + (z || 1) + '" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
      + '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>' + emu(box.x) + '</wp:posOffset></wp:positionH>'
      + '<wp:positionV relativeFrom="page"><wp:posOffset>' + emu(box.y) + '</wp:posOffset></wp:positionV>'
      + '<wp:extent cx="' + emu(box.w) + '" cy="' + emu(box.h) + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>'
      + '<wp:docPr id="' + id + '" name="' + xmlEsc(name) + '"/><wp:cNvGraphicFramePr/>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="' + uri + '">' + inner + '</a:graphicData></a:graphic>'
      + '</wp:anchor></w:drawing></w:r>';
  }
  var WPS_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
  // 形狀用 mc:AlternateContent 包住（Word 2010 以後的寫法；舊版走空的 Fallback）
  function shapeRun(id, box, z, name, prst, spInner, txbx, bodyPr, flip) {
    var xf = '<a:xfrm' + (flip && flip.h ? ' flipH="1"' : '') + (flip && flip.v ? ' flipV="1"' : '') + '><a:off x="0" y="0"/><a:ext cx="' + emu(box.w) + '" cy="' + emu(box.h) + '"/></a:xfrm>';
    var inner = '<wps:wsp>' + (txbx ? '<wps:cNvSpPr txBox="1"/>' : '<wps:cNvSpPr/>') + '<wps:spPr>' + xf + '<a:prstGeom prst="' + prst + '"><a:avLst>' + (spInner.adj || '') + '</a:avLst></a:prstGeom>' + spInner.fill + spInner.ln + '</wps:spPr>'
      + (txbx || '') + (bodyPr || '<wps:bodyPr/>') + '</wps:wsp>';
    return '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps" xmlns:wps="' + WPS_URI + '">'
      + anchorXml(id, box, z, WPS_URI, inner, name) + '</mc:Choice><mc:Fallback/></mc:AlternateContent>';
  }
  function lnOf(hex, lw, tail) {
    if (!hex) return '<a:ln><a:noFill/></a:ln>';
    return '<a:ln w="' + emu(lw || 1) + '">' + solidOrNo(hex) + (tail ? '<a:tailEnd type="triangle" w="med" len="med"/>' : '') + '</a:ln>';
  }
  // 一個操作 → 一段 XML。images 收集影像位元組（靠 @@RIDn@@ 佔位，toDocxParts 換成真正的關係 id）。
  function vecShapeXml(o, n, images) {
    var id = 1000 + n;
    if (o.k === 'text') {
      var jc = o.align === 'center' ? 'center' : o.align === 'right' ? 'right' : 'left';
      var sz = Math.max(2, Math.round(o.size * 2));
      var run = '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft JhengHei"/>' + (o.bold ? '<w:b/>' : '') + '<w:color w:val="' + o.color + '"/><w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr><w:t xml:space="preserve">' + xmlEsc(o.text) + '</w:t></w:r>';
      // 行距用固定值（exact）＝ 1.0 倍字級（w:line 單位是 1/20 pt），不再用 auto。
      var lineTw = Math.round(o.size * 20);
      var txbx = '<wps:txbx><w:txbxContent><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="' + lineTw + '" w:lineRule="exact"/><w:jc w:val="' + jc + '"/></w:pPr>' + run + '</w:p></w:txbxContent></wps:txbx>';
      // 靠上對齊、內距 0：文字框頂端就是版面的行框頂端（layout 的 y），不靠中心位置換算。
      var body = '<wps:bodyPr rot="0" vert="horz" wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr>';
      // 基線位置的推導（OOXML 規範可算的部分）：固定行距 L = 1.0 倍字級；固定行距時基線 = 行頂 + L − 下行高（descent）。
      // 假設下行高 = 0.2 倍字級（多數拉丁與 CJK 字型的 descent 在 0.2 附近；規範沒有定義這個值，屬於假設），
      // 所以基線 = 行頂 + 0.8 倍字級，與版面約定（docgen_vector.js：基線 = 行框頂端 + 0.8 倍字級）一致。
      // 框高至少 1.2 倍字級，框內不會出現溢出。
      var bh = Math.max(o.h, o.size * 1.2), by = o.y;
      // 上下層：文字的 relativeHeight 必須大於同頁所有形狀（見 docgen-tests 的 z 順序測試）。
      // 實測：文字 z 只是序號時 LibreOffice 會把字畫在色塊下面；這裡用 1000000+序號，形狀維持 n+1。
      return shapeRun(id, { x: o.x, y: by, w: o.w, h: bh }, 1000000 + n, '文字' + n, 'rect', { fill: '<a:noFill/>', ln: '<a:ln><a:noFill/></a:ln>' }, txbx, body);
    }
    if (o.k === 'rect') {
      var adj = o.r > 0 ? '<a:gd name="adj" fmla="val ' + Math.min(50000, Math.round(o.r / Math.max(1, Math.min(o.w, o.h)) * 100000)) + '"/>' : '';
      return shapeRun(id, { x: o.x, y: o.y, w: o.w, h: o.h }, n + 1, '方框' + n, o.r > 0 ? 'roundRect' : 'rect', { adj: adj, fill: solidOrNo(o.fill), ln: lnOf(o.stroke, o.lw) });
    }
    if (o.k === 'ellipse') {
      return shapeRun(id, { x: o.cx - o.rx, y: o.cy - o.ry, w: 2 * o.rx, h: 2 * o.ry }, n + 1, '圓' + n, 'ellipse', { fill: solidOrNo(o.fill), ln: lnOf(o.stroke, o.lw) });
    }
    if (o.k === 'line' || o.k === 'arrow') {
      var x1 = o.x1, y1 = o.y1, x2 = o.x2, y2 = o.y2, isArrow = o.k === 'arrow';
      var box = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
      var color = isArrow ? o.color : o.stroke;
      return shapeRun(id, box, n + 1, (isArrow ? '箭頭' : '線') + n, 'line', { fill: '<a:noFill/>', ln: lnOf(color, o.lw, isArrow) }, null, null, { h: x1 > x2, v: y1 > y2 });
    }
    if (o.k === 'image') {
      var idx = images.length;
      images.push({ data: o.dataUrl });
      var pic = '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="' + id + '" name="圖' + n + '"/><pic:cNvPicPr/></pic:nvPicPr>'
        + '<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="@@RID' + idx + '@@"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        + '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(o.w) + '" cy="' + emu(o.h) + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';
      // 圖片放在最上層（z 2000000+）：插圖不會被後面的字或色塊蓋住
      return anchorXml(id, { x: o.x, y: o.y, w: o.w, h: o.h }, 2000000 + n, 'http://schemas.openxmlformats.org/drawingml/2006/picture', pic, '圖' + n);
    }
    return '';
  }

  function vecDocxBytes(spec, opts) {
    if (opts && opts.docxMode === 'raster') return vecDocxRaster(spec, opts);
    var pages = vecCheck(spec), V = FaDocVector, blocks = [], n = 0;
    pages.forEach(function (page, i) {
      var images = [];
      // 每個元素各放一段（錨定圖形）：同一段裡後面的文字會被前面的方框蓋住（LibreOffice 實測），分段就沒有這個問題
      // 圖形先、文字後：文字永遠疊在圖形上面（LibreOffice 實測：文字在前、方框在後時，後面的文字會被蓋住）
      var ops0 = V.layoutPage(page, V.A4);
      var ops = ops0.filter(function (o) { return o.k !== 'text' && o.k !== 'image'; }).concat(ops0.filter(function (o) { return o.k === 'text'; }), ops0.filter(function (o) { return o.k === 'image'; }));
      ops.forEach(function (o, j) {
        n++;
        var xml = vecShapeXml(o, n, images);
        var brk = (i > 0 && j === 0) ? '<w:pageBreakBefore/>' : '';
        blocks.push({ t: 'vraw', xml: '<w:p><w:pPr>' + brk + '<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr>' + xml + '</w:p>', images: images.splice(0) });
      });
      if (!ops.length) blocks.push({ t: 'vraw', xml: '<w:p><w:pPr>' + (i > 0 ? '<w:pageBreakBefore/>' : '') + '</w:pPr></w:p>', images: [] });
    });
    // 文件標題段會留在最前面；向量頁的版面都是錨定到頁面，所以標題留空，避免與第一頁的內容重疊
    return Promise.resolve(docxBytes({ title: '', meta: {}, blocks: blocks }, opts));
  }

  function vecDocxRaster(spec, opts) {
    if (typeof (opts && opts.rasterPage) !== 'function') return Promise.reject(new Error('docx 的向量頁（raster 模式）需要 opts.rasterPage（每頁轉成 PNG 的函式）'));
    var pages = vecCheck(spec);
    return Promise.all(pages.map(function (p, i) { return Promise.resolve(opts.rasterPage(p, i)); })).then(function (imgs) {
      var blocks = [];
      imgs.forEach(function (bytes, i) {
        if (!bytes || !bytes.length) throw new Error('第 ' + (i + 1) + ' 頁轉圖失敗（rasterPage 回傳空內容）');
        if (i > 0) blocks.push({ t: 'pb' });
        blocks.push({ t: 'img', data: bytes });
      });
      return docxBytes({ title: String(spec.title || 'document'), meta: {}, blocks: blocks }, opts);
    });
  }

  function render(kind, input, opts) {
    try {
      if (input && input.vector === true) {
        if (kind === 'pptx') return vecPptxBytes(input, opts || {});
        if (kind === 'pdf') return vecPdfBytes(input, opts || {});
        if (kind === 'docx') return vecDocxBytes(input, opts || {});
        return Promise.reject(new Error('未知的輸出格式：' + kind + '（可用：docx、pdf、pptx）'));
      }
      if (kind === 'docx') return Promise.resolve(docxBytes(input, opts || {}));
      if (kind === 'pdf') return pdfBytes(input, opts || {});
      if (kind === 'pptx') return pptxBytes(input, opts || {});
      return Promise.reject(new Error('未知的輸出格式：' + kind + '（可用：docx、pdf、pptx）'));
    } catch (e) { return Promise.reject(e); }
  }

  return { render: render, zipStore: zipStore, crc32: crc32, DEFAULT_FONTS: DEFAULT_FONTS, fontsOf: fontsOf, layoutSlides: layoutSlides, paginateSlide: paginateSlide, fitSize: fitSize, itemsHeight: itemsHeight, SLIDE_W: SLIDE_W, SLIDE_H: SLIDE_H, FONT_MIN: FONT_MIN, FONT_MAX: FONT_MAX };
});
