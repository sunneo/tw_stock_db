/*
 * 向量頁面的純函式層（不碰 DOM、不碰函式庫）：把「正規化頁面」變成絕對座標的繪圖操作（單位 pt，左上角原點）。
 * 給 docgen_office.js 的 pptx／pdf／docx 三個輸出共用，所以三種格式的位置一致。
 *
 * 向量頁面：{ elements: [ … ] }，座標一律 0–1000（相對於頁面內容區，x 向右、y 向下）。
 *   text   {x, y（基線）, text, size（pt）, bold?, color?([r,g,b]）, align?: 'left'|'center'|'right'}
 *   rect   {x, y, w, h, r?（圓角半徑，0–1000 單位）, fill?, stroke?, lw?（pt）}
 *   circle {cx, cy, r（半徑，0–1000 單位）, fill?, stroke?, lw?}
 *   line   {x1, y1, x2, y2, stroke?, lw?}
 *   arrow  {x1, y1, x2, y2, color?, lw?}  線段加實心三角箭頭
 * 顏色：[r, g, b]（0–255）。缺省：文字黑、線黑、填色無。
 *
 * 頁面大小：A4 直向（595.28 × 841.89 pt），內容區留邊 MARGIN_PT。
 * 公開：boxOf(size)、validatePage(page)、layoutPage(page, size)、hex(rgb)、hasCjk(text)。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaDocVector = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var A4 = { w: 595.28, h: 841.89 };
  var MARGIN_PT = 36;
  var TYPES = { text: 1, rect: 1, circle: 1, line: 1, arrow: 1, image: 1 };

  function num(v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; }

  // 內容區（pt）：A4 扣掉四邊留白
  function boxOf(size) {
    var s = size || A4;
    return { x0: MARGIN_PT, y0: MARGIN_PT, w: s.w - 2 * MARGIN_PT, h: s.h - 2 * MARGIN_PT, pageW: s.w, pageH: s.h };
  }

  // 欄位檢查：回傳錯誤清單（空＝合格）。不合格的元素會被明說，不會默默略過。
  function validatePage(page) {
    var errs = [];
    if (!page || !Array.isArray(page.elements)) return ['頁面缺 elements 陣列'];
    page.elements.forEach(function (el, i) {
      var tag = '第 ' + (i + 1) + ' 個元素';
      if (!el || !TYPES[el.type]) { errs.push(tag + ' type 不合法：' + (el && el.type)); return; }
      var keys = el.type === 'circle' ? ['cx', 'cy', 'r'] : (el.type === 'line' || el.type === 'arrow') ? ['x1', 'y1', 'x2', 'y2'] : ['x', 'y'];
      keys.forEach(function (k) { if (!num(el[k], 0, 1000)) errs.push(tag + ' 座標 ' + k + ' 不是 0–1000 的數字'); });
      if (el.type === 'rect' && (!num(el.w, 0, 1000) || !num(el.h, 0, 1000))) errs.push(tag + ' 方框缺 w／h（0–1000）');
      if (el.type === 'text' && (typeof el.text !== 'string' || !el.text.length)) errs.push(tag + ' 文字為空');
      if (el.type === 'text' && el.size != null && !(el.size > 0 && el.size <= 200)) errs.push(tag + ' 字級 size 不合理（pt）');
      if (el.type === 'image') {
        if (!num(el.w, 0, 1000) || !num(el.h, 0, 1000) || !(el.w > 0) || !(el.h > 0)) errs.push(tag + ' 影像缺 w／h（0–1000，且大於 0）');
        if (!el.data) errs.push(tag + ' 影像缺 data（JPEG／PNG 位元組或 data: 網址）');
      }
    });
    return errs;
  }

  // 影像資料 → data: 網址（pdfmake、pptx 都吃這個）。位元組依檔頭判斷 PNG 或 JPEG。
  function dataUrlOf(data) {
    if (typeof data === 'string') return data;
    var b = data instanceof Uint8Array ? data : new Uint8Array(data);
    var isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    var bin = ''; for (var i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    var b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bin, 'binary').toString('base64');
    return 'data:' + (isPng ? 'image/png' : 'image/jpeg') + ';base64,' + b64;
  }

  function hex(rgb) {
    if (!rgb) return null;
    return rgb.map(function (c) { var h = Math.max(0, Math.min(255, Math.round(c))).toString(16); return h.length < 2 ? '0' + h : h; }).join('').toUpperCase();
  }

  function hasCjk(s) { return /[⺀-鿿豈-﫿＀-￯]/.test(String(s)); }

  // 單一頁 → 操作清單（pt）。每個操作都有 k（kind）與絕對座標。
  function layoutPage(page, size) {
    var b = boxOf(size);
    var X = function (v) { return b.x0 + (v / 1000) * b.w; };
    var Y = function (v) { return b.y0 + (v / 1000) * b.h; };
    var out = [];
    (page.elements || []).forEach(function (el) {
      if (el.type === 'text') {
        var size0 = el.size || 14, cx = X(el.x), wBox = b.w;
        var align = el.align || 'left';
        var x = cx;
        if (align === 'center') { var half = Math.min(cx - b.x0, b.x0 + b.w - cx); x = cx - half; wBox = 2 * half; }
        else if (align === 'right') { x = b.x0; wBox = cx - b.x0; }
        out.push({ k: 'text', x: x, y: Y(el.y) - size0 * 0.8, w: wBox, h: size0 * 1.3, text: String(el.text), size: size0, bold: !!el.bold, color: hex(el.color) || '000000', align: align, cjk: hasCjk(el.text) });
      } else if (el.type === 'rect') {
        var rr = el.r ? (el.r / 1000) * b.w : 0;
        out.push({ k: 'rect', x: X(el.x), y: Y(el.y), w: (el.w / 1000) * b.w, h: (el.h / 1000) * b.h, r: rr, fill: hex(el.fill), stroke: hex(el.stroke), lw: el.lw || 1 });
      } else if (el.type === 'circle') {
        var rad = (el.r / 1000) * b.w;
        out.push({ k: 'ellipse', cx: X(el.cx), cy: Y(el.cy), rx: rad, ry: rad, fill: hex(el.fill), stroke: hex(el.stroke), lw: el.lw || 1 });
      } else if (el.type === 'line') {
        out.push({ k: 'line', x1: X(el.x1), y1: Y(el.y1), x2: X(el.x2), y2: Y(el.y2), stroke: hex(el.stroke) || '000000', lw: el.lw || 1 });
      } else if (el.type === 'arrow') {
        out.push({ k: 'arrow', x1: X(el.x1), y1: Y(el.y1), x2: X(el.x2), y2: Y(el.y2), color: hex(el.color) || '000000', lw: el.lw || 1.3 });
      } else if (el.type === 'image') {
        out.push({ k: 'image', x: X(el.x), y: Y(el.y), w: (el.w / 1000) * b.w, h: (el.h / 1000) * b.h, dataUrl: dataUrlOf(el.data) });
      }
    });
    return out;
  }

  return { A4: A4, MARGIN_PT: MARGIN_PT, boxOf: boxOf, validatePage: validatePage, layoutPage: layoutPage, hex: hex, hasCjk: hasCjk, dataUrlOf: dataUrlOf };
});
