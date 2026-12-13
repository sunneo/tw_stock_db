// docview_core.js — 文件檢視器的共用核心（純函式，無 DOM、無 I/O，node 與瀏覽器都能跑）。
// 負責三件事：
//   1. 版面模型（頁 → 項目：形狀、圖片、文字方塊）與單位換算（EMU、twip → pt）。
//   2. 文字排版：依寬度斷行、對齊、段落間距、垂直錨點。寬度用字元估算（CJK 全形、拉丁字母依大小寫），
//      所以座標是「我們排出來的座標」，不是瀏覽器量出來的；probe（pageTexts）回傳的就是這份座標。
//   3. 把一頁轉成 SVG 字串（沒有 foreignObject，方便之後光柵化成 PNG）。
// pptx 與 docx 的讀取器（docview_pptx.js、docview_docx.js）只負責把 OOXML 轉成這個模型。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docview_xml.js'));
  else root.FaDocCore = factory(root.FaDocXml);
}(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  var EMU_PER_PT = 12700;
  var TWIP_PER_PT = 20;
  var DEFAULT_SIZE = 18;      // pt：沒寫字級時的預設（pptx 內文預設 18pt）
  var DEFAULT_FONT = 'Microsoft JhengHei';
  var LINE_FACTOR = 1.2;      // 單行高度 = 字級 × 1.2（與 Word／PowerPoint 的單行距大致相同）
  // 基線 = 行框頂端 + 0.8 倍字級。與專案的版面約定相同（docgen_vector.js：「文字基線 = 行框頂端 + 0.8 倍字級」）
  var BASE_RATIO = 0.8;
  var FONT_STACK = ['Microsoft JhengHei', 'Noto Sans CJK TC', 'PingFang TC', 'sans-serif'];

  function emuToPt(v) { return (Number(v) || 0) / EMU_PER_PT; }
  function twipToPt(v) { return (Number(v) || 0) / TWIP_PER_PT; }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // CJK、假名、韓文、全形字：都當作一個字寬（0x2e80 以後的字元）
  function isCjk(c) { return c >= 0x2e80; }

  // 拉丁字寬：與 PDF 產生器（media/video_material_pdf.js）相同，取 Helvetica 的 AFM 字寬（1/1000 em），
  // 所以 ASCII 字元在三種檔案裡的寬度一致。粗體用粗體表。數字一律 556。
  var W_REG = { ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015, '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333, '{': 334, '|': 260, '}': 334, '~': 584,
    A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500 };
  var W_BOLD = { ' ': 278, '!': 333, '.': 278, ',': 278, '-': 333, '?': 611, "'": 238, '(': 333, ')': 333, ':': 333, '/': 278,
    A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889, n: 611, o: 611, p: 611, q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500 };

  // 單一字元的寬度（pt）。CJK 與全形標點 = 1 個字級；ASCII 與 Latin-1 用 AFM 表（表外的以 556 估）。
  function charWidth(ch, size, bold) {
    var c = ch.codePointAt(0);
    if (c >= 0x2000) return size * (bold ? 1.05 : 1);   // CJK、假名、韓文、全形與標點（如 — “ ”）
    var tbl = bold ? W_BOLD : W_REG;
    var w = /[0-9]/.test(ch) ? 556 : (tbl[ch] !== undefined ? tbl[ch] : 556);
    return w * size / 1000;
  }

  function textWidth(s, size, bold) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += charWidth(s.charAt(i), size, bold);
    return w;
  }

  // 把段落的 runs 切成「不可斷開的單位」：單位之間才可以換行。
  // 可以斷行的位置：前一字是空白之後，或前後任一字是 CJK。
  function splitUnits(runs) {
    var chars = [];   // { ch, run }
    for (var r = 0; r < runs.length; r++) {
      var txt = String(runs[r].text || '');
      for (var i = 0; i < txt.length; i++) chars.push({ ch: txt.charAt(i), run: runs[r] });
    }
    var units = [], cur = null;
    for (var k = 0; k < chars.length; k++) {
      var cc = chars[k], code = cc.ch.codePointAt(0);
      if (cc.ch === '\n') { if (cur) units.push(cur); units.push({ brk: true }); cur = null; continue; }
      var prev = k > 0 ? chars[k - 1].ch : '';
      var breakBefore = !cur || prev === ' ' || isCjk(code) || (prev && isCjk(prev.codePointAt(0)));
      if (breakBefore) { if (cur) units.push(cur); cur = { segs: [] }; }
      var last = cur.segs[cur.segs.length - 1];
      if (last && last.run === cc.run) last.text += cc.ch;
      else cur.segs.push({ text: cc.ch, run: cc.run });
    }
    if (cur) units.push(cur);
    return units;
  }

  function unitWidth(u) {
    var w = 0;
    for (var i = 0; i < u.segs.length; i++) {
      var r = u.segs[i].run;
      w += textWidth(u.segs[i].text, r.size, r.b);
    }
    return w;
  }

  function maxSize(runs, def) {
    var m = 0;
    for (var i = 0; i < runs.length; i++) if (runs[i].size > m) m = runs[i].size;
    return m || def;
  }

  // 段落 → 行清單。avail：可用寬度（pt），Infinity 表示不斷行。
  // 回傳 [{ segs:[{text, run, x}], w, size, h, base }]，座標相對於段落起點（x 從 0 起）。
  function layoutRuns(par, avail, firstIndent) {
    var runs = par.runs || [];
    var units = splitUnits(runs);
    var lines = [], line = null;
    function newLine(indent) { line = { segs: [], w: 0, size: 0, indent: indent }; lines.push(line); }
    newLine(firstIndent || 0);
    // 同一個 run 的相鄰文字併成一段（一段 = 一個 <text>），不是每個字一段
    function addSeg(seg) {
      var r = seg.run, sw = textWidth(seg.text, r.size, r.b);
      var last = line.segs[line.segs.length - 1];
      if (last && last.run === r) { last.text += seg.text; last.w += sw; }
      else line.segs.push({ text: seg.text, run: r, x: line.indent + line.w, w: sw });
      line.w += sw;
      if (r.size > line.size) line.size = r.size;
    }
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.brk) { newLine(0); continue; }
      var uw = unitWidth(u);
      var room = avail - line.indent;
      if (line.segs.length && line.w + uw > room) {
        // 行尾的空白不算寬度；這裡直接換行
        newLine(0);
        room = avail;
      }
      if (uw > room && !line.segs.length) {
        // 單一單位比一行還寬：逐字切
        for (var s = 0; s < u.segs.length; s++) {
          var seg = u.segs[s];
          for (var c = 0; c < seg.text.length; c++) {
            var one = { text: seg.text.charAt(c), run: seg.run };
            var ow = textWidth(one.text, one.run.size, one.run.b);
            if (line.segs.length && line.w + ow > avail - line.indent) newLine(0);
            addSeg(one);
          }
        }
        continue;
      }
      for (var t = 0; t < u.segs.length; t++) addSeg(u.segs[t]);
    }
    // 沒有任何字的段落：用空行的高度（取段落的預設字級）
    for (var q = 0; q < lines.length; q++) if (!lines[q].size) lines[q].size = par.emptySize || DEFAULT_SIZE;
    return lines;
  }

  function lineHeight(par, size) {
    var ls = par.ls || { mode: 'pct', v: 100 };
    if (ls.mode === 'exact') return ls.v;
    if (ls.mode === 'atLeast') return Math.max(ls.v, size * LINE_FACTOR);
    return size * LINE_FACTOR * (ls.v / 100);
  }

  // 基線位置（行頂到基線的距離）：
  //  - 固定行距（exact）：基線 = 行頂 + L − 0.2 倍字級（假設下行高 0.2 倍字級；見 docgen_office.js 的說明）。
  //  - 其他（單倍、百分比）：基線 = 行頂 + 0.8 倍字級（版面約定）。
  function baseOffset(ls, size, h) {
    if (ls && ls.mode === 'exact') return h - size * 0.2;
    return size * BASE_RATIO;
  }

  // 文字方塊排版 → 行清單（絕對座標，pt，原點左上）。
  // box: { x, y, w, h }；tb: { ins:{l,t,r,b}, anchor, wrap, paras:[...] }
  // 回傳 [{ text, x, y (行頂), w, h, base (基線), size, font, color, b, i, segs }]，每個 seg 也帶絕對 x。
  function layoutTextBlock(box, tb) {
    var ins = tb.ins || { l: 7.2, t: 3.6, r: 7.2, b: 3.6 };
    var innerW = Math.max(0, box.w - ins.l - ins.r);
    var avail = tb.wrap === false ? Infinity : innerW;
    var blocks = [], total = 0;
    var paras = tb.paras || [];
    for (var p = 0; p < paras.length; p++) {
      var par = paras[p];
      var ind = par.ind || {};
      var lines = layoutRuns(par, avail - (ind.l || 0), ind.first || 0);
      var rows = [];
      for (var li = 0; li < lines.length; li++) {
        var ln = lines[li];
        var h = lineHeight(par, ln.size);
        rows.push({ ln: ln, h: h });
      }
      var ph = 0;
      for (var ri = 0; ri < rows.length; ri++) ph += rows[ri].h;
      if (!rows.length) ph = lineHeight(par, par.emptySize || DEFAULT_SIZE);
      var sb = par.sb || 0, sa = par.sa || 0;
      blocks.push({ par: par, rows: rows, sb: sb, sa: sa, ph: ph, ind: ind });
      total += sb + ph + sa;
    }
    var top;
    var anchor = tb.anchor || 't';
    if (anchor === 'ctr') top = box.y + ins.t + Math.max(0, (box.h - ins.t - ins.b - total) / 2);
    else if (anchor === 'b') top = box.y + box.h - ins.b - total;
    else top = box.y + ins.t;
    var out = [], y = top;
    for (var bi = 0; bi < blocks.length; bi++) {
      var bk = blocks[bi];
      y += bk.sb;
      var align = bk.par.align || 'l';
      var first = true;
      for (var r2 = 0; r2 < bk.rows.length; r2++) {
        var row = bk.rows[r2], ln2 = row.ln;
        var lineW = ln2.w;
        var base0 = box.x + ins.l + (bk.ind.l || 0);
        var room = innerW - (bk.ind.l || 0);
        // 對齊以方塊的內寬計算，不論是否斷行（wrap="none" 的文字方塊也是置中於方塊內）
        var offset = 0;
        if (align === 'ctr') offset = Math.max(0, (room - lineW) / 2);
        else if (align === 'r') offset = Math.max(0, room - lineW);
        var lx = base0 + offset;
        var segs = [];
        for (var sI = 0; sI < ln2.segs.length; sI++) {
          var sg = ln2.segs[sI];
          segs.push({ text: sg.text, x: lx + sg.x, w: sg.w, size: sg.run.size, font: sg.run.font || DEFAULT_FONT, color: sg.run.color || '#000000', b: !!sg.run.b, i: !!sg.run.i });
        }
        var sizeL = ln2.size || DEFAULT_SIZE;
        var text = '';
        for (var t2 = 0; t2 < segs.length; t2++) text += segs[t2].text;
        out.push({
          text: text, x: lx, y: y, w: lineW, h: row.h, base: y + baseOffset(bk.par.ls, sizeL, row.h), size: sizeL, ls: bk.par.ls,
          font: segs.length ? segs[0].font : DEFAULT_FONT, color: segs.length ? segs[0].color : '#000000',
          b: segs.length ? segs[0].b : false, i: segs.length ? segs[0].i : false, segs: segs
        });
        y += row.h;
        first = false;
      }
      if (!bk.rows.length) y += bk.ph;
      y += bk.sa;
    }
    return out;
  }

  // ───── 形狀與文字的 SVG ─────
  function fontFamily(f) {
    var first = String(f || DEFAULT_FONT).replace(/['"<>&]/g, '');
    return "'" + first + "', " + FONT_STACK.map(function (x) { return "'" + x + "'"; }).join(', ');
  }

  function fillAttr(v) { return v ? esc(v) : 'none'; }

  // 線段的翻轉由外層 <g> 的 transform 處理（transformOf），這裡只畫左上到右下
  function lineSvg(it) {
    var x1 = it.x, x2 = it.x + it.w, y1 = it.y, y2 = it.y + it.h;
    var mark = it.arrow && it.arrow.tail ? ' marker-end="url(#fa-arrow)"' : '';
    return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + esc(it.stroke || '#000000') + '" stroke-width="' + (it.sw || 0.75) + '"' + (it.dash ? ' stroke-dasharray="' + it.dash + '"' : '') + mark + '/>';
  }

  function geomSvg(it) {
    var g = it.geom || 'rect';
    if (g === 'line') return lineSvg(it);
    var fill = fillAttr(it.fill), stroke = it.stroke ? esc(it.stroke) : 'none';
    var sw = it.stroke ? ' stroke-width="' + (it.sw || 0.75) + '"' : '';
    var dash = it.stroke && it.dash ? ' stroke-dasharray="' + it.dash + '"' : '';
    var attrs = ' fill="' + fill + '" stroke="' + stroke + '"' + sw + dash;
    if (g === 'ellipse') return '<ellipse cx="' + (it.x + it.w / 2) + '" cy="' + (it.y + it.h / 2) + '" rx="' + (it.w / 2) + '" ry="' + (it.h / 2) + '"' + attrs + '/>';
    if (g === 'roundRect') {
      var r = Math.min(it.w, it.h) * (it.adj === undefined ? 1 / 6 : it.adj);
      return '<rect x="' + it.x + '" y="' + it.y + '" width="' + it.w + '" height="' + it.h + '" rx="' + r + '" ry="' + r + '"' + attrs + '/>';
    }
    return '<rect x="' + it.x + '" y="' + it.y + '" width="' + it.w + '" height="' + it.h + '"' + attrs + '/>';
  }

  function textSvg(lines) {
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      for (var s = 0; s < ln.segs.length; s++) {
        var sg = ln.segs[s];
        if (!sg.text) continue;
        out.push('<text x="' + sg.x + '" y="' + ln.base + '" font-family="' + esc(fontFamily(sg.font)) + '" font-size="' + sg.size + '" fill="' + esc(sg.color) + '"' + (sg.b ? ' font-weight="bold"' : '') + (sg.i ? ' font-style="italic"' : '') + ' xml:space="preserve">' + esc(sg.text) + '</text>');
      }
    }
    return out.join('');
  }

  function transformOf(it) {
    var parts = [];
    var cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    if (it.fx || it.fy) parts.push('translate(' + cx + ' ' + cy + ') scale(' + (it.fx ? -1 : 1) + ' ' + (it.fy ? -1 : 1) + ') translate(' + (-cx) + ' ' + (-cy) + ')');
    if (it.rot) parts.push('rotate(' + it.rot + ' ' + cx + ' ' + cy + ')');
    return parts.length ? ' transform="' + parts.join(' ') + '"' : '';
  }

  function imageSvg(it) {
    var c = it.crop;
    if (c && (c.l || c.t || c.r || c.b)) {
      var fullW = it.w / Math.max(0.001, 1 - c.l - c.r), fullH = it.h / Math.max(0.001, 1 - c.t - c.b);
      var ox = it.x - c.l * fullW, oy = it.y - c.t * fullH;
      return '<svg x="' + it.x + '" y="' + it.y + '" width="' + it.w + '" height="' + it.h + '" viewBox="' + it.x + ' ' + it.y + ' ' + it.w + ' ' + it.h + '" overflow="hidden"><image x="' + ox + '" y="' + oy + '" width="' + fullW + '" height="' + fullH + '" preserveAspectRatio="none" href="' + esc(it.href) + '"/></svg>';
    }
    return '<image x="' + it.x + '" y="' + it.y + '" width="' + it.w + '" height="' + it.h + '" preserveAspectRatio="none" href="' + esc(it.href) + '"/>';
  }

  // 一頁 → SVG 字串。page: { w, h (pt), bg, items }
  function pageSvg(page) {
    var out = [];
    out.push('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ' + page.w + ' ' + page.h + '" width="' + page.w + 'pt" height="' + page.h + 'pt">');
    out.push('<defs><marker id="fa-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#000000"/></marker></defs>');
    out.push('<rect x="0" y="0" width="' + page.w + '" height="' + page.h + '" fill="' + esc(page.bg || '#ffffff') + '"/>');
    var items = page.items || [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.t === 'img') { out.push(imageSvg(it)); continue; }
      if (it.t === 'shape') {
        var tr = transformOf(it);
        var body = geomSvg(it);
        var txt = it.tb ? textSvg(layoutTextBlock({ x: it.x, y: it.y, w: it.w, h: it.h }, it.tb)) : '';
        out.push('<g' + tr + '>' + body + txt + '</g>');
      }
    }
    out.push('</svg>');
    return out.join('');
  }

  // probe：一頁所有文字的實際座標（pt，原點左上）。
  // 回傳 [{ text, x, y (行頂), w, h, base, size, font, color, b, i, item }]；item 是所在項目的序號（同一方塊的文字共用）。
  function pageTexts(page) {
    var out = [];
    var items = page.items || [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.t !== 'shape' || !it.tb) continue;
      var lines = layoutTextBlock({ x: it.x, y: it.y, w: it.w, h: it.h }, it.tb);
      for (var k = 0; k < lines.length; k++) {
        var ln = lines[k];
        if (!ln.text) continue;   // 空行沒有文字
        out.push({ text: ln.text, x: round2(ln.x), y: round2(ln.y), w: round2(ln.w), h: round2(ln.h), base: round2(ln.base), size: ln.size, font: ln.font, color: ln.color, b: ln.b, i: ln.i, item: i });
      }
    }
    return out;
  }
  function round2(v) { return Math.round(v * 100) / 100; }

  // 表格 → 項目（底色、框線、文字）。tbl: { x, y, cols:[pt], rows:[pt], cells:[{r,c,rs,cs,fill,tb,noText}], border:{color,w}|null }
  function tableItems(tbl) {
    var xs = [tbl.x], ys = [tbl.y], i;
    for (i = 0; i < tbl.cols.length; i++) xs.push(xs[i] + tbl.cols[i]);
    for (i = 0; i < tbl.rows.length; i++) ys.push(ys[i] + tbl.rows[i]);
    var items = [];
    for (var k = 0; k < tbl.cells.length; k++) {
      var c = tbl.cells[k];
      var x = xs[c.c], y = ys[c.r];
      var rs = c.rs || 1, cs = c.cs || 1;
      var x2 = xs[Math.min(xs.length - 1, c.c + cs)], y2 = ys[Math.min(ys.length - 1, c.r + rs)];
      var w = x2 - x, h = y2 - y;
      if (c.fill) items.push({ t: 'shape', geom: 'rect', x: x, y: y, w: w, h: h, fill: c.fill, stroke: null });
      if (tbl.border) {
        var bd = tbl.border, bw = bd.w || 0.5;
        items.push({ t: 'shape', geom: 'line', x: x, y: y, w: w, h: 0, stroke: bd.color, sw: bw, fill: null });
        items.push({ t: 'shape', geom: 'line', x: x, y: y + h, w: w, h: 0, stroke: bd.color, sw: bw, fill: null });
        items.push({ t: 'shape', geom: 'line', x: x, y: y, w: 0, h: h, stroke: bd.color, sw: bw, fill: null });
        items.push({ t: 'shape', geom: 'line', x: x + w, y: y, w: 0, h: h, stroke: bd.color, sw: bw, fill: null });
      }
      if (c.tb && !c.noText) items.push({ t: 'shape', geom: 'rect', x: x, y: y, w: w, h: h, fill: null, stroke: null, tb: c.tb });
    }
    return items;
  }

  // ───── OOXML 共用：套件內路徑、關係檔、顏色、圖片 MIME ─────
  // 相對路徑解析：base 是來源檔所在的目錄（例如 "ppt/slides/"），target 是關係檔裡的 Target。
  function resolvePart(base, target) {
    var t = String(target || '');
    if (t.charAt(0) === '/') return t.slice(1);
    var parts = (base + t).split('/'), out = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '' || parts[i] === '.') continue;
      if (parts[i] === '..') out.pop(); else out.push(parts[i]);
    }
    return out.join('/');
  }

  // 關係檔：partPath 例如 "ppt/slides/slide1.xml" → { rId: { type, target（已解析成套件內路徑）} }
  async function readRels(zip, partPath) {
    var slash = partPath.lastIndexOf('/');
    var dir = slash < 0 ? '' : partPath.slice(0, slash + 1);
    var file = partPath.slice(slash + 1);
    var xml = await zip.text(dir + '_rels/' + file + '.rels');
    var map = {};
    if (!xml) return map;
    var root = X.parse(xml);
    var list = X.kids(root, 'Relationship');
    for (var i = 0; i < list.length; i++) {
      var r = list[i], mode = X.attr(r, 'TargetMode');
      map[X.attr(r, 'Id')] = { type: String(X.attr(r, 'Type', '')).split('/').pop(), target: mode === 'External' ? X.attr(r, 'Target') : resolvePart(dir, X.attr(r, 'Target')), external: mode === 'External' };
    }
    return map;
  }

  var MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  function mimeOf(path) {
    var m = /\.([a-zA-Z0-9]+)$/.exec(String(path || ''));
    return m ? (MIME[m[1].toLowerCase()] || null) : null;
  }

  // 顏色：fillEl 可以是 solidFill（子元素 srgbClr／schemeClr／sysClr），themeMap 是 { dk1:'#..', tx1:'#..', … }。
  // 回傳 "#RRGGBB" 或 null（沒有顏色時）。schemeClr 的亮度修飾（lumMod 等）不套用。
  function colorOf(fillEl, themeMap) {
    if (!fillEl) return null;
    var s = X.kid(fillEl, 'srgbClr');
    if (s && /^[0-9a-fA-F]{6}$/.test(X.attr(s, 'val', ''))) return '#' + X.attr(s, 'val').toUpperCase();
    var sc = X.kid(fillEl, 'schemeClr');
    if (sc && themeMap) { var v = themeMap[X.attr(sc, 'val')]; if (v) return v; }
    var sy = X.kid(fillEl, 'sysClr');
    if (sy && /^[0-9a-fA-F]{6}$/.test(X.attr(sy, 'lastClr', ''))) return '#' + X.attr(sy, 'lastClr').toUpperCase();
    return null;
  }

  return {
    resolvePart: resolvePart, readRels: readRels, mimeOf: mimeOf, colorOf: colorOf,
    EMU_PER_PT: EMU_PER_PT, TWIP_PER_PT: TWIP_PER_PT, DEFAULT_SIZE: DEFAULT_SIZE, DEFAULT_FONT: DEFAULT_FONT,
    emuToPt: emuToPt, twipToPt: twipToPt, esc: esc, charWidth: charWidth, textWidth: textWidth,
    layoutTextBlock: layoutTextBlock, pageSvg: pageSvg, pageTexts: pageTexts, tableItems: tableItems,
    fontFamily: fontFamily,
  };
}));
