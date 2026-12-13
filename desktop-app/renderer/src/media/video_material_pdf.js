// video_material_pdf.js — 影片教材的最小 PDF 寫入器（純 JS、無相依、無 DOM）。
// 只用 PDF 標準 14 字型（Helvetica／Helvetica-Bold，WinAnsi，僅 Latin-1 字元），
// 支援：向量矩形、圓角矩形、圓、直線、箭頭、文字，以及 JPEG 影像（DCTDecode，附錄用原始影格）。
// 中文文字需要內嵌字型，這個模組目前不做（遇到非 Latin-1 字元直接丟錯，不默默變成亂碼）。
// 座標系統：呼叫端用「左上角為原點、單位為 pt」；寫入 PDF 時自動轉成左下角原點。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaVideoMaterialPdf = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Helvetica 字寬（1/1000 em），取自 PDF 標準 AFM；只列用得到的 ASCII 範圍，其他字元以 556 估。
  var W_REG = { ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015, '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333, '{': 334, '|': 260, '}': 334, '~': 584,
    A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500 };
  var W_BOLD = { ' ': 278, '!': 333, '.': 278, ',': 278, '-': 333, '?': 611, "'": 238, '(': 333, ')': 333, ':': 333, '/': 278,
    A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889, n: 611, o: 611, p: 611, q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500 };

  function isDigit(ch) { return ch >= '0' && ch <= '9'; }

  // 量文字寬度（pt）。bold 用粗體表，數字一律 556。
  function measure(str, size, bold) {
    var tbl = bold ? W_BOLD : W_REG, w = 0;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      w += isDigit(ch) ? 556 : (tbl[ch] || 556);
    }
    return w * size / 1000;
  }

  function checkText(s) {
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c > 255) throw new Error('PDF 標準字型只支援 Latin-1 字元，遇到：' + s.charAt(i) + '（中文需內嵌字型，尚未實作）');
    }
  }

  function escPdf(s) {
    return '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')';
  }

  function num(n) { return (Math.round(n * 100) / 100).toString(); }

  // 單頁內容畫布。所有座標皆為左上角原點的 pt。
  function Page(w, h) {
    this.w = w; this.h = h; this.ops = []; this.images = []; // images: [{name, idx}]
  }
  Page.prototype._y = function (y) { return this.h - y; };
  Page.prototype._rgb = function (c) { return [c[0] / 255, c[1] / 255, c[2] / 255].map(function (v) { return num(v); }).join(' '); };

  // 形狀：fill／stroke 皆可為 null；r 為圓角半徑
  Page.prototype.rect = function (x, y, w, h, o) {
    o = o || {};
    this.ops.push(this._paint(o, 'x:' + [num(x), num(this._y(y + h)), num(w), num(h)].join(' ') + ' re'));
    return this;
  };
  Page.prototype.roundRect = function (x, y, w, h, r, o) {
    o = o || {};
    var k = 0.5523 * r, X = x, Y = y, R = x + w, B = y + h, self = this;
    var p = function (px, py) { return num(px) + ' ' + num(self._y(py)); };
    var path = [
      p(X + r, Y) + ' m',
      p(R - r, Y) + ' l', p(R - r + k, Y) + ' ' + p(R, Y + r - k) + ' ' + p(R, Y + r) + ' c',
      p(R, B - r) + ' l', p(R, B - r + k) + ' ' + p(R - r + k, B) + ' ' + p(R - r, B) + ' c',
      p(X + r, B) + ' l', p(X + r - k, B) + ' ' + p(X, B - r + k) + ' ' + p(X, B - r) + ' c',
      p(X, Y + r) + ' l', p(X, Y + r - k) + ' ' + p(X + r - k, Y) + ' ' + p(X + r, Y) + ' c'
    ].join(' ');
    this.ops.push(this._paint(o, path));
    return this;
  };
  Page.prototype.circle = function (cx, cy, r, o) {
    o = o || {};
    var k = 0.5523 * r, self = this;
    var p = function (px, py) { return num(px) + ' ' + num(self._y(py)); };
    var path = [
      p(cx, cy - r) + ' m',
      p(cx + k, cy - r) + ' ' + p(cx + r, cy - k) + ' ' + p(cx + r, cy) + ' c',
      p(cx + r, cy + k) + ' ' + p(cx + k, cy + r) + ' ' + p(cx, cy + r) + ' c',
      p(cx - k, cy + r) + ' ' + p(cx - r, cy + k) + ' ' + p(cx - r, cy) + ' c',
      p(cx - r, cy - k) + ' ' + p(cx - k, cy - r) + ' ' + p(cx, cy - r) + ' c'
    ].join(' ');
    this.ops.push(this._paint(o, path));
    return this;
  };
  Page.prototype.line = function (x1, y1, x2, y2, o) {
    o = o || {};
    var lw = o.lw || 1, c = o.stroke || [0, 0, 0];
    this.ops.push('q ' + this._rgb(c) + ' RG ' + num(lw) + ' w ' + num(x1) + ' ' + num(this._y(y1)) + ' m ' + num(x2) + ' ' + num(this._y(y2)) + ' l S Q');
    return this;
  };
  // 箭頭：線段加實心三角箭頭頭部（頭長 hd、頭寬 hw）
  Page.prototype.arrow = function (x1, y1, x2, y2, o) {
    o = o || {};
    var hd = o.head || 9, hw = o.headW || 6, c = o.color || [0, 0, 0], lw = o.lw || 1.5;
    var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L;
    var bx = x2 - ux * hd, by = y2 - uy * hd, px = -uy * hw / 2, py = ux * hw / 2;
    this.line(x1, y1, bx, by, { stroke: c, lw: lw });
    var self = this;
    var p = function (a, b) { return num(a) + ' ' + num(self._y(b)); };
    this.ops.push('q ' + this._rgb(c) + ' rg ' + p(x2, y2) + ' m ' + p(bx + px, by + py) + ' l ' + p(bx - px, by - py) + ' l h f Q');
    return this;
  };
  Page.prototype._paint = function (o, pathOps) {
    var s = 'q ';
    if (o.fill) s += this._rgb(o.fill) + ' rg ';
    if (o.stroke) s += this._rgb(o.stroke) + ' RG ' + num(o.lw || 1) + ' w ';
    s += pathOps + ' ';
    if (o.fill && o.stroke) s += 'b';
    else if (o.fill) s += 'f';
    else if (o.stroke) s += 'S';
    else s += 'n';
    return s + ' Q';
  };

  // 文字：x 為左端（或 align:'center' 時為中心）；y 為基線（左上原點）
  Page.prototype.text = function (str, x, y, o) {
    o = o || {};
    checkText(str);
    var size = o.size || 12, bold = !!o.bold, col = o.color || [0, 0, 0];
    var w = measure(str, size, bold);
    var tx = o.align === 'center' ? x - w / 2 : (o.align === 'right' ? x - w : x);
    this.ops.push('q BT ' + this._rgb(col) + ' rg /' + (bold ? 'F2' : 'F1') + ' ' + num(size) + ' Tf ' +
      '1 0 0 1 ' + num(tx) + ' ' + num(this._y(y)) + ' Tm ' + escPdf(str) + ' Tj ET Q');
    return { width: w };
  };
  // 影像：jpeg 為 Uint8Array（DCTDecode），w／h 為像素；在頁面上畫進 (x,y,w,h)
  Page.prototype.image = function (imgIdx, x, y, w, h) {
    this.ops.push('q ' + num(w) + ' 0 0 ' + num(h) + ' ' + num(x) + ' ' + num(this._y(y + h)) + ' cm /Im' + imgIdx + ' Do Q');
    return this;
  };

  // 讀 JPEG 的寬高（SOF 標記）。回傳 {w, h, comps}；讀不到就丟錯（不假裝有影像）。
  function jpegInfo(bytes) {
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) throw new Error('不是 JPEG（缺 SOI）');
    var i = 2;
    while (i < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      var m = bytes[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8], comps: bytes[i + 9] };
      }
      var len = (bytes[i + 2] << 8) | bytes[i + 3];
      i += 2 + len;
    }
    throw new Error('JPEG 讀不到尺寸（SOF）');
  }

  function concat(parts) {
    var n = 0, i;
    for (i = 0; i < parts.length; i++) n += parts[i].length;
    var out = new Uint8Array(n), p = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], p); p += parts[i].length; }
    return out;
  }
  function asc(s) { var a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff; return a; }

  // pages: [Page]；每頁的 images（[{jpeg:Uint8Array, idx}]）已由 Page.image 引用。
  // 回傳 Uint8Array（完整 PDF）。
  // 物件配置：1 Catalog，2 Pages，3 F1，4 F2，之後每頁 2 物件（Page、Content）＋每張影像 1 物件。
  function buildPdf(pages, meta) {
    var objs = [];      // 每個元素是 Uint8Array（不含 obj/endobj 外框的 body 也可）
    var kids = [];
    var nextId = 5;
    var pageRefs = [];
    var imageRefs = {}; // 每頁影像：先登記所有 image 物件
    var pageDefs = pages.map(function (pg) {
      var imgs = pg.imageList || [];
      var ids = imgs.map(function () { return nextId++; });
      return { pg: pg, pageId: nextId++, contentId: nextId++, imgs: imgs, imgIds: ids };
    });
    var maxId = nextId - 1;
    var body = {}; // id → Uint8Array body (without wrapper)
    body[1] = asc('<< /Type /Catalog /Pages 2 0 R >>');
    body[2] = null; // 之後填
    body[3] = asc('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    body[4] = asc('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    pageDefs.forEach(function (d) {
      var pg = d.pg;
      var xo = d.imgs.map(function (im, k) { return '/Im' + im.idx + ' ' + d.imgIds[k] + ' 0 R'; }).join(' ');
      var resources = '<< /Font << /F1 3 0 R /F2 4 0 R >>' + (xo ? ' /XObject << ' + xo + ' >>' : '') + ' >>';
      var content = pg.ops.join('\n');
      var cbytes = asc(content);
      body[d.pageId] = asc('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + num(pg.w) + ' ' + num(pg.h) + '] /Resources ' + resources + ' /Contents ' + d.contentId + ' 0 R >>');
      body[d.contentId] = concat([asc('<< /Length ' + cbytes.length + ' >>\nstream\n'), cbytes, asc('\nendstream')]);
      kids.push(d.pageId + ' 0 R');
      d.imgs.forEach(function (im, k) {
        var info = jpegInfo(im.jpeg);
        var head = asc('<< /Type /XObject /Subtype /Image /Width ' + info.w + ' /Height ' + info.h + ' /ColorSpace /' +
          (info.comps === 1 ? 'DeviceGray' : 'DeviceRGB') + ' /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.jpeg.length + ' >>\nstream\n');
        body[d.imgIds[k]] = concat([head, im.jpeg, asc('\nendstream')]);
      });
    });
    body[2] = asc('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + pageDefs.length + ' >>');
    // 組檔
    var out = [asc('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
    var offs = {}, pos = out[0].length, id;
    for (id = 1; id <= maxId; id++) {
      if (!body[id]) continue;
      offs[id] = pos;
      var part = concat([asc(id + ' 0 obj\n'), body[id], asc('\nendobj\n')]);
      out.push(part); pos += part.length;
    }
    var xref = pos, count = maxId + 1;
    var xs = 'xref\n0 ' + count + '\n0000000000 65535 f \n';
    for (id = 1; id < count; id++) {
      var o = offs[id];
      xs += (o === undefined ? '0000000000 65535 f ' : (('0000000000' + o).slice(-10) + ' 00000 n ')) + '\n';
    }
    out.push(asc(xs + 'trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'));
    return concat(out);
  }

  return { Page: Page, buildPdf: buildPdf, measure: measure, jpegInfo: jpegInfo };
});
