// video_report_inapp_render.js — 影片報告「應用程式內建」的三種產生器（pptx／docx／pdf）。
// 三種格式一律經統一入口 FaDocOffice.render（renderer/src/docgen/docgen_office.js），不另接 deck_export、不走外部程式。
// 同一份投影片資料（model）轉成投影片模型（pptx／pdf）或文件模型（docx）；pptx 投影片數＝pdf 頁數＝docx 的投影片區塊數。
// 函式庫與入口由呼叫端注入（瀏覽器端：window.FaDocOffice、PptxGenJS、pdfMake；測試用假的）。
// model: { title, durationLabel, slides:[{index,start,end,text,size,cont,image:Uint8Array(jpeg)}], transcript:[line] }
// 已知限制（照實寫在報告）：FaDocOffice 投影片目前固定字級（20pt），沒有依 size 自動縮，續頁由核心 expandSlides 先切好。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReportInappRender = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FONT = '微軟正黑體';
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
          lines: String(s.text || '').split(/\n+/).filter(Boolean),
          image: { data: s.image }
        };
      })
    };
  }

  // pptx：FaDocOffice 的 pptx（PptxGenJS）。
  async function renderPptx(model, PptxGenJS, Office) {
    requireOffice(Office);
    if (typeof PptxGenJS !== 'function') throw new Error('pptx 需要 PptxGenJS 函式庫');
    return Office.render('pptx', toSlideSpec(model), { libs: { PptxGenJS: PptxGenJS }, fonts: FONTS, lang: LANG });
  }

  // pdf：FaDocOffice 的 pdf（pdfmake，每張一頁 960×540 pt）。呼叫端必須先註冊中文字型（NotoSansTC）。
  async function renderPdf(model, pdfMake, Office) {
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

  return { renderPptx: renderPptx, renderPdf: renderPdf, renderDocx: renderDocx, slideTitle: slideTitle, toSlideSpec: toSlideSpec, stamp: stamp, FONT: FONT };
});
