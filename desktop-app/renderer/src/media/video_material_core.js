// video_material_core.js — 影片教材擷取的純邏輯（無 DOM、無 I/O、無模型呼叫）。
// 包含：(1) 依畫面中位數差異分頁（手移動時中位數不會被拉高）；(2) 頁面描述的欄位檢查（不合格就退回重問）；
//      (3) 版面檢查（超出版面、文字重疊）；(4) 依頁面描述向量重畫到 A4。
// 頁面描述座標一律用 0–1000 的正規化座標（相對於頁面內容區），重畫時才換算成 pt。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_material_pdf.js'));
  else root.FaVideoMaterial = factory(root.FaVideoMaterialPdf);
})(typeof self !== 'undefined' ? self : this, function (PDF) {
  'use strict';

  // image：畫面上的插圖（圖片、照片、圖示）的位置框（x,y,w,h，0–1000）。不重畫，從拉正後的頁面影像裁下原圖嵌進輸出。
  var ELEM_TYPES = { text: 1, box: 1, circle: 1, line: 1, arrow: 1, image: 1 };
  var SRC = { seen: 1, inferred: 1 };

  // ── (1) 分頁：frames 是每秒（或每取樣點）一格的灰階陣列，每格 length = w*h。
  // 相鄰兩格的「像素差」取中位數；中位數小於 thr 視為同一頁。
  // 回傳區段 [{startIdx, endIdx}]（含端點）。短於 minRun 格的區段併入前一段（避免手掃過的瞬間被當成新頁）。
  function medianAbsDiff(a, b) {
    var n = a.length, d = new Array(n);
    for (var i = 0; i < n; i++) d[i] = Math.abs(a[i] - b[i]);
    d.sort(function (x, y) { return x - y; });
    return d[(n - 1) >> 1];
  }
  function segmentPages(frames, opts) {
    var o = opts || {}, thr = o.thr == null ? 6 : o.thr, minRun = o.minRun || 1;
    if (!frames || !frames.length) return [];
    var breaks = [0];
    for (var i = 1; i < frames.length; i++) {
      if (medianAbsDiff(frames[i - 1], frames[i]) >= thr) breaks.push(i);
    }
    var segs = [];
    for (var k = 0; k < breaks.length; k++) {
      var s = breaks[k], e = (k + 1 < breaks.length ? breaks[k + 1] : frames.length) - 1;
      segs.push({ startIdx: s, endIdx: e });
    }
    // 併入過短的段（minRun）：短段併到前一段；第一段過短則併到後一段
    var merged = [];
    segs.forEach(function (sg) {
      var len = sg.endIdx - sg.startIdx + 1;
      if (len < minRun && merged.length) merged[merged.length - 1].endIdx = sg.endIdx;
      else merged.push({ startIdx: sg.startIdx, endIdx: sg.endIdx });
    });
    if (merged.length > 1 && (merged[0].endIdx - merged[0].startIdx + 1) < minRun) {
      merged[1].startIdx = merged[0].startIdx; merged.shift();
    }
    return merged;
  }

  // ── (2) 頁面描述欄位檢查。回傳 { ok, errors[], inferredCount }。
  // 規則：每個元素都要有 type 與 src（seen＝畫面看得到；inferred＝推斷，必須在 note 說明理由）。
  function checkNum(v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; }
  function validatePageDesc(desc) {
    var errors = [], inferred = 0;
    if (!desc || typeof desc !== 'object') return { ok: false, errors: ['頁面描述不是物件'], inferredCount: 0 };
    if (!checkNum(desc.index, 1, 9999)) errors.push('缺少頁序 index（1 起算）');
    if (!Array.isArray(desc.elements) || !desc.elements.length) errors.push('elements 為空');
    (desc.elements || []).forEach(function (el, i) {
      var tag = '第 ' + (i + 1) + ' 個元素';
      if (!el || !ELEM_TYPES[el.type]) { errors.push(tag + ' type 不合法：' + (el && el.type)); return; }
      if (!SRC[el.src]) errors.push(tag + ' 缺少 src（seen 或 inferred）');
      if (el.src === 'inferred') {
        inferred++;
        if (!el.note || !String(el.note).trim()) errors.push(tag + ' 是推斷內容，必須附 note 說明依據');
      }
      var coords = el.type === 'circle' ? ['cx', 'cy', 'r'] : (el.type === 'line' || el.type === 'arrow') ? ['x1', 'y1', 'x2', 'y2'] : ['x', 'y'];
      coords.forEach(function (k) { if (!checkNum(el[k], 0, 1000)) errors.push(tag + ' 座標 ' + k + ' 超出 0–1000 或不是數字'); });
      if (el.type === 'text') {
        if (typeof el.text !== 'string' || !el.text.length) errors.push(tag + ' 文字為空');
        else for (var c = 0; c < el.text.length; c++) if (el.text.charCodeAt(c) > 255) { errors.push(tag + ' 含非 Latin-1 字元，尚不能重畫'); break; }
      }
      if (el.type === 'box' && (!checkNum(el.w, 0, 1000) || !checkNum(el.h, 0, 1000))) errors.push(tag + ' 方框缺 w／h');
      if (el.type === 'image' && (!checkNum(el.w, 1, 1000) || !checkNum(el.h, 1, 1000))) errors.push(tag + ' 插圖位置框缺 w／h（0–1000，且大於 0）');
    });
    return { ok: errors.length === 0, errors: errors, inferredCount: inferred };
  }

  // ── 版面換算：0–1000 → A4 內容區（pt，左上原點）。
  function toPt(v, origin, span) { return origin + (v / 1000) * span; }
  function pageBox(pageW, pageH, margin) {
    var m = margin == null ? 36 : margin;
    return { x0: m, y0: m, w: pageW - 2 * m, h: pageH - 2 * m };
  }

  // ── (3) 版面檢查：文字是否超出內容區、彼此是否重疊（用 PDF 模組量字寬）。
  function layoutIssues(desc, pageW, pageH, margin) {
    var box = pageBox(pageW, pageH, margin), issues = [], texts = [];
    (desc.elements || []).forEach(function (el, i) {
      var tag = '第 ' + (i + 1) + ' 個元素';
      if (el.type === 'text') {
        var size = el.size || 14, bold = !!el.bold;
        var w = PDF.measure(el.text, size, bold);
        var x = toPt(el.x, box.x0, box.w);
        if (el.align === 'center') x -= w / 2; else if (el.align === 'right') x -= w;
        var y = toPt(el.y, box.y0, box.h);
        var r = { id: tag, x0: x, x1: x + w, y0: y - size, y1: y + size * 0.25 };
        if (r.x0 < 0 || r.x1 > pageW || r.y0 < 0 || r.y1 > pageH) issues.push(tag + '「' + el.text + '」超出頁面');
        texts.push(r);
      }
    });
    for (var a = 0; a < texts.length; a++) for (var b = a + 1; b < texts.length; b++) {
      var p = texts[a], q = texts[b];
      if (p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1) issues.push(p.id + ' 與 ' + q.id + ' 文字重疊');
    }
    return issues;
  }

  // ── (4) 重畫：依頁面描述畫到 PDF.Page。pageW/H 預設 A4（pt）。
  // 元素的 src=inferred 會畫成虛線以外的同樣外觀，但在 notes 收集，附錄列出。
  function drawPage(desc, pageW, pageH, margin) {
    var pg = new PDF.Page(pageW, pageH), box = pageBox(pageW, pageH, margin);
    var X = function (v) { return toPt(v, box.x0, box.w); }, Y = function (v) { return toPt(v, box.y0, box.h); };
    (desc.elements || []).forEach(function (el) {
      var fill = el.fill || null, stroke = el.stroke || null, lw = el.lw || 1;
      if (el.type === 'text') {
        pg.text(el.text, X(el.x), Y(el.y), { size: el.size || 14, bold: !!el.bold, color: el.color || [0, 0, 0], align: el.align || 'left' });
      } else if (el.type === 'box') {
        pg.roundRect(X(el.x), Y(el.y), (el.w / 1000) * box.w, (el.h / 1000) * box.h, el.r || 6, { fill: fill, stroke: stroke, lw: lw });
      } else if (el.type === 'circle') {
        pg.circle(X(el.cx), Y(el.cy), (el.r / 1000) * box.w, { fill: fill, stroke: stroke, lw: lw });
      } else if (el.type === 'line') {
        pg.line(X(el.x1), Y(el.y1), X(el.x2), Y(el.y2), { stroke: stroke || [0, 0, 0], lw: lw });
      } else if (el.type === 'arrow') {
        pg.arrow(X(el.x1), Y(el.y1), X(el.x2), Y(el.y2), { color: stroke || [0, 0, 0], lw: lw });
      }
    });
    return pg;
  }

  function inferredNotes(desc) {
    return (desc.elements || []).filter(function (e) { return e.src === 'inferred'; }).map(function (e) { return e.note; });
  }

  return {
    segmentPages: segmentPages, medianAbsDiff: medianAbsDiff,
    validatePageDesc: validatePageDesc, layoutIssues: layoutIssues,
    drawPage: drawPage, inferredNotes: inferredNotes, pageBox: pageBox
  };
});
