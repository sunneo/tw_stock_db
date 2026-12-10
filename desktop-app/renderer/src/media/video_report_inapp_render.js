// video_report_inapp_render.js — 影片報告「應用程式內建」的三種產生器（pptx／docx／pdf）。
// 三種格式一律經統一入口 FaDocOffice.render（renderer/src/docgen/docgen_office.js），不另接 deck_export、不走外部程式。
// 同一份投影片資料（model）轉成投影片模型（pptx／pdf）或文件模型（docx）；pptx 投影片數＝pdf 頁數＝docx 的投影片區塊數。
// 函式庫與入口由呼叫端注入（瀏覽器端：window.FaDocOffice、PptxGenJS、pdfMake；測試用假的）。
// model: { title, durationLabel, slides:[{index,start,end,text,size,cont,image:Uint8Array(jpeg)}], transcript:[line] }
// 字級自動縮（最小 12）、溢出自動續頁（「（續 i/n）」）、影格比例、逐字稿欄都由入口 FaDocOffice 處理；核心不再切頁。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_report_layout_core.js')); else root.FaVideoReportInappRender = factory(root.FaVideoReportLayout);
})(typeof self !== 'undefined' ? self : this, function (LAY) {
  'use strict';

  var FONT = '微軟正黑體';
  // 滿版（model.layout = {mode:'fullbleed', fit, caption}）：與 build_report.py 同一組版面常數（見 video_report_layout_core.js）
  var FB = { BG: 'A6A6A6', BG_ALPHA: 50, TEXT: 'FFFFFF', OUTLINE_PT: 1.0, SHADOW: '000000', SHADOW_ALPHA: 75, TITLE_PT: 14, PX_W: 1920, PX_H: 1080, SLIDE_W: 13.333, SLIDE_H: 7.5, PX_PER_IN: 1920 / 13.333 };
  var FONTS = { latin: 'Microsoft JhengHei', eastAsia: 'Microsoft JhengHei', mono: 'Microsoft JhengHei' };
  var PDF_FONTS = { latin: 'NotoSansTC', eastAsia: 'NotoSansTC', mono: 'NotoSansTC' };
  var LANG = 'zh-TW';

  function stamp(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(r) : p(m) + ':' + p(r);
  }

  function slideTitle(s) {
    return '第 ' + s.index + ' 張' + (s.cont ? '（續 ' + s.cont[0] + '/' + s.cont[1] + '）' : '') + '　' + stamp(s.start) + ' – ' + stamp(s.end);
  }

  function requireImage(s, fmt) {
    if (!s.image || !s.image.length) throw new Error('第 ' + s.index + ' 張沒有影格，無法產生 ' + fmt);
  }

  function requireOffice(Office) {
    if (!Office || typeof Office.render !== 'function') throw new Error('統一文件入口 FaDocOffice 沒有載入');
  }

  // 投影片模型（FaDocOffice）：{ title, slides:[{ title, lines:[字串], image:{data}, notes? }] }
  function toSlideSpec(model) {
    return {
      title: String(model.title || 'report'),
      slides: (model.slides || []).map(function (s) {
        requireImage(s, 'pptx／pdf');
        return {
          title: slideTitle(s),
          transcript: String(s.text || ''),
          image: { data: s.image }
        };
      })
    };
  }

  // ───── 滿版（model.layout = {mode:'fullbleed', fit, caption}）─────
  // 每張影格整張填滿；逐字稿疊在 model.slides[i].band（空白帶，見 video_report_layout_core.js）；
  // 文字太長就分頁（同一張影格延續，標題加「（續 i/n）」）。字級與分頁用同一套 splitPages。
  function fbPages(model) {
    var out = [];
    (model.slides || []).forEach(function (s) {
      requireImage(s, 'pptx／pdf');
      var band = s.band || { r0: LAY.GRID_ROWS - LAY.DEFAULT_BAND_ROWS, r1: LAY.GRID_ROWS, zone: 'fallback' };
      var m = LAY.captionFitMetrics(band);
      var body = String(s.text || '');
      var pages = body ? LAY.splitPages(body, m.widthPt, m.heightPt) : [[FB.TITLE_PT + 4, '（此段沒有語音）']];
      var base = slideTitle(s);
      pages.forEach(function (pg, k) {
        out.push({ image: s.image, fit: model.layout.fit, band: band, size: pg[0], text: pg[1],
          title: base + (pages.length > 1 ? '（續 ' + (k + 1) + '/' + pages.length + '）' : '') });
      });
    });
    return out;
  }

  function bytesToBase64(bytes) {
    var s = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(s);
  }

  // pptx 滿版：PptxGenJS 原生物件（影格 sizing cover／contain 填滿投影片；文字框：淡灰半透明底、亮字、亮外框、暗陰影，文字可編輯）
  async function renderPptxFullbleed(model, PptxGenJS) {
    var pres = new PptxGenJS();
    pres.layout = 'LAYOUT_WIDE';
    fbPages(model).forEach(function (p) {
      var s = pres.addSlide();
      if (p.fit === 'contain') s.background = { color: FB.SHADOW };
      s.addImage({ data: 'data:image/jpeg;base64,' + bytesToBase64(p.image), x: 0, y: 0, w: FB.SLIDE_W, h: FB.SLIDE_H,
        sizing: { type: p.fit === 'contain' ? 'contain' : 'cover', w: FB.SLIDE_W, h: FB.SLIDE_H } });
      var b = LAY.captionBoxInches(p.band);
      var runs = [{ text: p.title, options: { fontSize: FB.TITLE_PT, bold: true, breakLine: true } }];
      p.text.split('\n').forEach(function (line) { runs.push({ text: line, options: { fontSize: p.size, breakLine: true } }); });
      s.addText(runs, { x: b[0], y: b[1], w: b[2], h: b[3], fontFace: FONTS.eastAsia, color: FB.TEXT, valign: 'top',
        fill: { color: FB.BG, transparency: 100 - FB.BG_ALPHA },
        outline: { size: FB.OUTLINE_PT, color: FB.TEXT },
        shadow: { type: 'outer', color: FB.SHADOW, blur: 3, offset: 2, angle: 45, opacity: FB.SHADOW_ALPHA / 100 } });
    });
    return Promise.resolve(pres.write({ outputType: 'uint8array' })).then(function (out) {
      return out instanceof Uint8Array ? out : new Uint8Array(out);
    });
  }

  // pdf 滿版：pdfmake 不能畫文字外框與陰影，所以每頁先用 canvas 把底色與文字畫進影格（燒字），再整頁放進 pdf（同 build_report.py 的燒字版）
  function wrapCanvas(text, ctx, widthPx) {
    var lines = [], cur = '';
    Array.from(String(text)).forEach(function (ch) {
      if (cur && ctx.measureText(cur + ch).width > widthPx) { lines.push(cur); cur = ch; } else { cur += ch; }
    });
    lines.push(cur);
    return lines;
  }
  async function bakeFullbleedDataUrl(p) {
    var bmp = await createImageBitmap(new Blob([p.image], { type: 'image/jpeg' }));
    var cv = document.createElement('canvas');
    cv.width = FB.PX_W; cv.height = FB.PX_H;
    var ctx = cv.getContext('2d');
    if (p.fit === 'contain') {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, FB.PX_W, FB.PX_H);
      var sc = Math.min(FB.PX_W / bmp.width, FB.PX_H / bmp.height), nw = bmp.width * sc, nh = bmp.height * sc;
      ctx.drawImage(bmp, (FB.PX_W - nw) / 2, (FB.PX_H - nh) / 2, nw, nh);
    } else {
      var c = LAY.coverCropBox(bmp.width, bmp.height, FB.PX_W / FB.PX_H);
      ctx.drawImage(bmp, c[0], c[1], c[2] - c[0], c[3] - c[1], 0, 0, FB.PX_W, FB.PX_H);
    }
    var k = FB.PX_PER_IN, pt = k / 72, b = LAY.captionBoxInches(p.band);
    var x = b[0] * k, y = b[1] * k, w = b[2] * k, h = b[3] * k;
    ctx.fillStyle = 'rgba(166,166,166,' + (FB.BG_ALPHA / 100) + ')';
    ctx.fillRect(x, y, w, h);
    var inset = 0.15 * k, tw = w - 2 * inset, rows = [];
    var items = [{ t: p.title, sz: FB.TITLE_PT }];
    p.text.split('\n').forEach(function (line) { items.push({ t: line, sz: p.size }); });
    items.forEach(function (it) {
      ctx.font = (it.sz * pt) + 'px "Microsoft JhengHei", "PingFang TC", sans-serif';
      wrapCanvas(it.t, ctx, tw).forEach(function (line) { rows.push({ line: line, font: ctx.font, px: it.sz * pt }); });
    });
    var cy = y + 0.08 * k;
    rows.forEach(function (r) {
      ctx.font = r.font; ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0,0,0,' + (FB.SHADOW_ALPHA / 100) + ')'; ctx.shadowBlur = 4; ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 3;
      ctx.fillStyle = '#' + FB.TEXT;
      ctx.fillText(r.line, x + inset, cy);
      cy += r.px * 1.2 * LAY.LINE_SPACING;
    });
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
    cy = y + 0.08 * k;
    rows.forEach(function (r) {
      ctx.font = r.font; ctx.textBaseline = 'top';
      ctx.strokeStyle = '#' + FB.TEXT; ctx.lineWidth = Math.max(1, FB.OUTLINE_PT * pt / 2);
      ctx.strokeText(r.line, x + inset, cy);
      cy += r.px * 1.2 * LAY.LINE_SPACING;
    });
    return cv.toDataURL('image/jpeg', 0.92);
  }
  async function renderPdfFullbleed(model, pdfMake) {
    var content = [], images = {}, pages = fbPages(model);
    for (var i = 0; i < pages.length; i++) {
      var nm = 'p' + i;
      images[nm] = await bakeFullbleedDataUrl(pages[i]);
      var item = { image: nm, width: FB.SLIDE_W * 72, height: FB.SLIDE_H * 72, absolutePosition: { x: 0, y: 0 } };
      if (i > 0) item.pageBreak = 'before';
      content.push(item);
    }
    var def = { pageSize: { width: FB.SLIDE_W * 72, height: FB.SLIDE_H * 72 }, pageMargins: [0, 0, 0, 0], content: content, images: images, language: LANG };
    return new Promise(function (resolve, reject) {
      try { pdfMake.createPdf(def).getBuffer(function (buf) { resolve(new Uint8Array(buf)); }); }
      catch (e) { reject(e); }
    });
  }

  // pptx：FaDocOffice 的 pptx（PptxGenJS）。滿版版面另走 renderPptxFullbleed（同一個 PptxGenJS 函式庫）。
  async function renderPptx(model, PptxGenJS, Office) {
    if (typeof PptxGenJS !== 'function') throw new Error('pptx 需要 PptxGenJS 函式庫');
    if (model.layout && model.layout.mode === 'fullbleed') return renderPptxFullbleed(model, PptxGenJS);
    requireOffice(Office);
    return Office.render('pptx', toSlideSpec(model), { libs: { PptxGenJS: PptxGenJS }, fonts: FONTS, lang: LANG });
  }

  // pdf：FaDocOffice 的 pdf（pdfmake，每張一頁 960×540 pt）。呼叫端必須先註冊中文字型（NotoSansTC）。
  async function renderPdf(model, pdfMake, Office) {
    if (model.layout && model.layout.mode === 'fullbleed') {
      if (!pdfMake || typeof pdfMake.createPdf !== 'function') throw new Error('pdf 需要 pdfMake 函式庫');
      return renderPdfFullbleed(model, pdfMake);
    }
    requireOffice(Office);
    if (!pdfMake || typeof pdfMake.createPdf !== 'function') throw new Error('pdf 需要 pdfMake 函式庫');
    return Office.render('pdf', toSlideSpec(model), { libs: { pdfmake: pdfMake }, fonts: PDF_FONTS, lang: LANG });
  }

  // docx：FaDocOffice 的 docx（純內建，影格用 {t:'img'} 區塊）。
  async function renderDocx(model, Office) {
    requireOffice(Office);
    var blocks = [];
    (model.slides || []).forEach(function (s) {
      requireImage(s, 'docx');
      blocks.push({ t: 'h', l: 2, x: slideTitle(s) });
      blocks.push({ t: 'img', data: s.image });
      if (s.text) blocks.push({ t: 'p', x: String(s.text) });
    });
    if ((model.transcript || []).length) {
      blocks.push({ t: 'pb' });
      blocks.push({ t: 'h', l: 1, x: '逐字稿' });
      model.transcript.forEach(function (l) { blocks.push({ t: 'p', x: String(l) }); });
    }
    return Office.render('docx', {
      title: String(model.title || 'report'),
      meta: { date: model.durationLabel ? '長度 ' + model.durationLabel : '' },
      blocks: blocks
    }, { fonts: FONTS, lang: LANG });
  }

  return { renderPptx: renderPptx, renderPdf: renderPdf, renderDocx: renderDocx, slideTitle: slideTitle, toSlideSpec: toSlideSpec, stamp: stamp, FONT: FONT,
    fbPages: fbPages, renderPptxFullbleed: renderPptxFullbleed, renderPdfFullbleed: renderPdfFullbleed, bakeFullbleedDataUrl: bakeFullbleedDataUrl };
});
