// docview_docx.js — docx 唯讀讀取器：把 .docx 排成「頁」（見 docview_core.js 的頁面模型）。
// 不修改檔案。做法：
//   - 段落與表格依文件順序排在頁面的內容區裡（上下邊界、頁面大小取自 sectPr）；內容放不下就自動換頁；
//     段落前的「分頁前」與 w:br 分頁會換頁；分節（sectPr 在段落裡）會換成新的頁面大小。
//   - 錨定的圖形與文字方塊（wp:anchor）依 relativeFrom（page、margin、paragraph…）放在錨點所在的那一頁；
//     z 順序依 relativeHeight，behindDoc 的排在文字後面。
//   - mc:AlternateContent 只取 mc:Choice（Word 會優先用 Choice；Fallback 是給舊版的，不畫）。
//   - 行內圖（wp:inline）依段落順序佔高度。
// 還沒支援的（記在 warnings）：頁首頁尾、清單編號（numbering.xml，多數產生器用文字符號代替）、
// 圖形群組（wpg:wgp）、VML（w:pict）、欄（多欄版面）、段落內的分頁位置（只在段落結束後換頁）、
// 表格跨頁切列（一列整列移到下一頁）。
// zip 介面同 docview_pptx.js。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docview_xml.js'), require('./docview_core.js'));
  else root.FaDocDocx = factory(root.FaDocXml, root.FaDocCore);
}(typeof self !== 'undefined' ? self : this, function (X, C) {
  'use strict';

  var DEF_SIZE = 11;                       // pt：樣式與文件預設都沒寫字級時（Word 預設 11pt）
  var JC = { left: 'l', start: 'l', center: 'ctr', right: 'r', end: 'r', both: 'just', distribute: 'just' };
  var TBL_INS_LR = 5.4;                    // pt：表格儲存格左右內距（108 twips，Word 預設）
  var DASH = null;

  // ───── 樣式 ─────
  function onOff(el) {
    if (!el) return null;
    var v = X.attr(el, 'val', null);
    return v === null || v === '1' || v === 'true' || v === 'on';
  }

  function rprOf(el, base) {
    var o = {};
    for (var k in base) o[k] = base[k];
    if (!el) return o;
    var sz = X.kid(el, 'sz');
    if (sz) o.size = X.num(sz, 'val', 0) / 2 || o.size;
    var b = onOff(X.kid(el, 'b')); if (b !== null) o.b = b;
    var it = onOff(X.kid(el, 'i')); if (it !== null) o.i = it;
    var col = X.kid(el, 'color');
    if (col && /^[0-9a-fA-F]{6}$/.test(X.attr(col, 'val', ''))) o.color = '#' + X.attr(col, 'val').toUpperCase();
    var rf = X.kid(el, 'rFonts');
    if (rf) {
      var f = X.attr(rf, 'eastAsia', null) || X.attr(rf, 'ascii', null) || X.attr(rf, 'hAnsi', null);
      if (f) o.font = f;
    }
    return o;
  }

  function pprOf(el, base) {
    var o = {};
    for (var k in base) o[k] = base[k];
    if (!el) return o;
    var jc = X.kid(el, 'jc');
    if (jc && JC[X.attr(jc, 'val', '')]) o.align = JC[X.attr(jc, 'val')];
    var ind = X.kid(el, 'ind');
    if (ind) {
      var left = X.num(ind, 'left', X.num(ind, 'start', null));
      var first = X.num(ind, 'firstLine', null), hang = X.num(ind, 'hanging', null);
      var right = X.num(ind, 'right', X.num(ind, 'end', null));
      o.ind = { l: left === null ? (o.ind ? o.ind.l : 0) : C.twipToPt(left), r: right === null ? (o.ind ? o.ind.r : 0) : C.twipToPt(right), first: first !== null ? C.twipToPt(first) : hang !== null ? -C.twipToPt(hang) : (o.ind ? o.ind.first : 0) };
    }
    var sp = X.kid(el, 'spacing');
    if (sp) {
      if (X.attr(sp, 'before') !== null) o.sb = C.twipToPt(X.num(sp, 'before', 0));
      if (X.attr(sp, 'after') !== null) o.sa = C.twipToPt(X.num(sp, 'after', 0));
      if (X.attr(sp, 'line') !== null) {
        var line = X.num(sp, 'line', 240), rule = X.attr(sp, 'lineRule', 'auto');
        if (rule === 'exact') o.ls = { mode: 'exact', v: C.twipToPt(line) };
        else if (rule === 'atLeast') o.ls = { mode: 'atLeast', v: C.twipToPt(line) };
        else o.ls = { mode: 'pct', v: line / 240 * 100 };
      }
    }
    return o;
  }

  // styles.xml → { defaults: {rpr, ppr}, byId: { id: { basedOn, rpr el, ppr el } } }
  function stylesOf(xml) {
    var st = { defaults: { rpr: {}, ppr: {} }, byId: {} };
    if (!xml) return st;
    var root = X.parse(xml);
    var dd = X.kid(root, 'docDefaults');
    if (dd) {
      st.defaults.rpr = rprOf(X.kid(X.kid(dd, 'rPrDefault'), 'rPr'), { size: DEF_SIZE, b: false, i: false, color: '#000000', font: C.DEFAULT_FONT });
      st.defaults.ppr = pprOf(X.kid(X.kid(dd, 'pPrDefault'), 'pPr'), { align: 'l', ind: { l: 0, r: 0, first: 0 }, sb: 0, sa: 0, ls: { mode: 'pct', v: 100 } });
    } else {
      st.defaults.rpr = { size: DEF_SIZE, b: false, i: false, color: '#000000', font: C.DEFAULT_FONT };
      st.defaults.ppr = { align: 'l', ind: { l: 0, r: 0, first: 0 }, sb: 0, sa: 0, ls: { mode: 'pct', v: 100 } };
    }
    var styles = X.kids(root, 'style');
    for (var i = 0; i < styles.length; i++) {
      var s = styles[i], id = X.attr(s, 'styleId', null);
      if (!id) continue;
      st.byId[id] = { basedOn: X.attr(X.kid(s, 'basedOn'), 'val', null), rpr: X.kid(s, 'rPr'), ppr: X.kid(s, 'pPr') };
    }
    return st;
  }

  // 段落樣式鏈：先套 basedOn 的，再套自己的（最多 8 層，防循環）
  function styleChain(st, id) {
    var chain = [], cur = id, guard = 0;
    while (cur && st.byId[cur] && guard++ < 8) { chain.unshift(st.byId[cur]); cur = st.byId[cur].basedOn; }
    return chain;
  }

  function resolveRpr(st, pStyleId, runRpr) {
    var base = st.defaults.rpr;
    var chain = styleChain(st, pStyleId);
    for (var i = 0; i < chain.length; i++) base = rprOf(chain[i].rpr, base);
    return rprOf(runRpr, base);
  }

  function resolvePpr(st, pStyleId, pPr) {
    var base = st.defaults.ppr;
    var chain = styleChain(st, pStyleId);
    for (var i = 0; i < chain.length; i++) base = pprOf(chain[i].ppr, base);
    return pprOf(pPr, base);
  }

  // ───── 圖片與形狀 ─────
  async function imageUrl(ctx, path) {
    if (!path) return null;
    if (ctx.imgCache[path] !== undefined) return ctx.imgCache[path];
    var mime = C.mimeOf(path), v = null;
    if (!mime) ctx.warn.push('圖片格式先不支援（' + path + '）');
    else {
      var b64 = await ctx.zip.b64(path);
      if (b64) v = 'data:' + mime + ';base64,' + b64;
      else ctx.warn.push('找不到圖片檔：' + path);
    }
    ctx.imgCache[path] = v;
    return v;
  }

  function prstOf(spPr, warn) {
    var pg = X.kid(spPr, 'prstGeom');
    var prst = X.attr(pg, 'prst', 'rect');
    if (prst === 'ellipse') return { geom: 'ellipse' };
    if (prst === 'roundRect') {
      var g = { geom: 'roundRect' };
      var gds = X.kids(X.kid(pg, 'avLst'), 'gd');
      for (var i = 0; i < gds.length; i++) if (X.attr(gds[i], 'name') === 'adj') { var m = /val\s+(-?\d+)/.exec(X.attr(gds[i], 'fmla', '')); if (m) g.adj = Number(m[1]) / 100000; }
      return g;
    }
    if (prst === 'line' || prst === 'straightConnector1') return { geom: 'line' };
    if (prst !== 'rect') warn.push('形狀 ' + prst + ' 先以矩形代替');
    return { geom: 'rect' };
  }

  function fillOf(spPr, ctx) {
    var out = { fill: null, stroke: null, sw: 0.75 };
    var sf = X.kid(spPr, 'solidFill');
    if (sf) out.fill = C.colorOf(sf, null);
    if (X.kid(spPr, 'gradFill')) ctx.warn.push('漸層填滿先以純色代替');
    var ln = X.kid(spPr, 'ln');
    if (ln && !X.kid(ln, 'noFill')) {
      out.stroke = C.colorOf(X.kid(ln, 'solidFill'), null);
      out.sw = C.emuToPt(X.num(ln, 'w', 9525));
    }
    return out;
  }

  // 錨定位置：回傳頁面上的 x 或 y（pt）。kind：'h' 或 'v'；ref：paragraph 的頂端（只有 v 用得到）
  function anchorPos(posEl, kind, sizePt, ctx, paraTop) {
    var rel = X.attr(posEl, 'relativeFrom', 'page');
    var off = posEl ? X.kid(posEl, 'posOffset') : null;
    var alignEl = posEl ? X.kid(posEl, 'align') : null;
    var offPt = off ? C.emuToPt(Number(X.textOf(off)) || 0) : 0;
    var base, span;
    var m = ctx.margins;
    if (kind === 'h') {
      span = rel === 'margin' || rel === 'column' ? m.contentW : ctx.pageW;
      base = rel === 'page' ? 0 : m.left;
      if (alignEl) {
        var al = X.textOf(alignEl);
        if (al === 'center') return base + (span - sizePt) / 2;
        if (al === 'right' || al === 'outside') return base + span - sizePt;
        return base;
      }
      return base + offPt;
    }
    span = rel === 'margin' || rel === 'paragraph' ? ctx.pageH - m.top - m.bottom : ctx.pageH;
    base = rel === 'page' ? 0 : rel === 'paragraph' ? paraTop : m.top;
    if (alignEl) {
      var av = X.textOf(alignEl);
      if (av === 'center') return base + (span - sizePt) / 2;
      if (av === 'bottom') return base + span - sizePt;
      return base;
    }
    return base + offPt;
  }

  // 文字方塊內容（txbxContent）→ 段落模型；樣式鏈用段落自己的 pStyle
  function paragraphsOf(container, st) {
    var out = [];
    var ps = X.kids(container, 'p');
    for (var i = 0; i < ps.length; i++) {
      var pPr = X.kid(ps[i], 'pPr');
      var sid = X.attr(X.kid(pPr, 'pStyle'), 'val', null);
      var par = pprOf(pPr, resolvePpr(st, sid, null));
      par.runs = [];
      collectRuns(ps[i], st, sid, par.runs, [], par);
      out.push(par);
    }
    return out;
  }

  function sameStyle(a, b) { return a.size === b.size && a.b === b.b && a.i === b.i && a.color === b.color && a.font === b.font; }

  // 收集段落內的文字（w:r）與圖形（w:drawing）。runs 會被填上 { text, size, b, i, color, font }。
  // drawings 收集 { el, inline }。段落內遇到 w:br type="page" 時在 par 上記 breakAfter。
  function collectRuns(node, st, sid, runs, drawings, par) {
    var kids = X.kids(node);
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], name = X.local(k.n);
      if (name === 'pPr' || name === 'bookmarkStart' || name === 'bookmarkEnd' || name === 'proofErr' || name === 'del' || name === 'Fallback') continue;
      if (name === 'AlternateContent') { var ch = X.kid(k, 'Choice'); if (ch) collectRuns(ch, st, sid, runs, drawings, par); continue; }
      if (name === 'r') {
        var style = resolveRpr(st, sid, X.kid(k, 'rPr'));
        var rk = X.kids(k);
        for (var j = 0; j < rk.length; j++) {
          var e = rk[j], en = X.local(e.n);
          if (en === 't') pushRun(runs, X.textOf(e), style);
          else if (en === 'tab') pushRun(runs, '    ', style);
          else if (en === 'br' || en === 'cr') {
            if (en === 'br' && X.attr(e, 'type', 'textWrapping') === 'page') { if (par) par.breakAfter = true; }
            else pushRun(runs, '\n', style);
          } else if (en === 'drawing') {
            var anch = X.kid(e, 'anchor'), inl = X.kid(e, 'inline');
            if (anch) drawings.push({ el: anch, inline: false });
            else if (inl) drawings.push({ el: inl, inline: true });
          } else if (en === 'pict') {
            if (st.warn) st.warn.push('VML 圖形（w:pict）先不畫');
          }
        }
        continue;
      }
      if (name === 'hyperlink' || name === 'fldSimple' || name === 'smartTag' || name === 'ins' || name === 'sdtContent' || name === 'sdt' || name === 'customXml') {
        collectRuns(k, st, sid, runs, drawings, par);
        continue;
      }
    }
  }

  function pushRun(runs, text, style) {
    if (!text) return;
    var last = runs[runs.length - 1];
    if (last && sameStyle(last, style)) { last.text += text; return; }
    runs.push({ text: text, size: style.size, b: style.b, i: style.i, color: style.color, font: style.font || C.DEFAULT_FONT });
  }

  // 錨定或行內的圖形 → 頁面項目（不含位置，位置由呼叫端依 anchor 或流程算）
  async function drawingItem(el, ctx, box, paraTop) {
    var graphic = X.kid(el, 'graphic');
    var gd = X.kid(graphic, 'graphicData');
    if (!gd) return null;
    var ext = X.kid(el, 'extent');
    var w = C.emuToPt(X.num(ext, 'cx', 0)), h = C.emuToPt(X.num(ext, 'cy', 0));
    var x = box.x, y = box.y;
    var uri = X.attr(gd, 'uri', '');
    var wsp = X.kid(gd, 'wsp');
    if (wsp) {
      var spPr = X.kid(wsp, 'spPr');
      var g = prstOf(spPr, ctx.warn);
      var fo = fillOf(spPr, ctx);
      var item = { t: 'shape', geom: g.geom, x: x, y: y, w: w, h: h, rot: 0, fx: false, fy: false, fill: fo.fill, stroke: fo.stroke, sw: fo.sw, dash: null, arrow: null };
      if (g.adj !== undefined) item.adj = g.adj;
      var tx = X.kid(wsp, 'txbx');
      if (tx) {
        var tc = X.kid(tx, 'txbxContent');
        var bp = X.kid(wsp, 'bodyPr');
        var ins = {
          l: C.emuToPt(X.num(bp, 'lIns', 91440)), t: C.emuToPt(X.num(bp, 'tIns', 45720)),
          r: C.emuToPt(X.num(bp, 'rIns', 91440)), b: C.emuToPt(X.num(bp, 'bIns', 45720))
        };
        var a = X.attr(bp, 'anchor', 't');
        item.tb = { ins: ins, anchor: a === 'ctr' ? 'ctr' : a === 'b' ? 'b' : 't', wrap: X.attr(bp, 'wrap', 'square') !== 'none', paras: paragraphsOf(tc || { c: [] }, ctx.styles) };
      }
      return item;
    }
    var pic = X.kid(gd, 'pic');
    if (pic) {
      var blip = X.kid(X.kid(pic, 'blipFill'), 'blip');
      var rel = ctx.rels[X.attr(blip, 'r:embed', '')];
      var href = rel ? await imageUrl(ctx, rel.target) : null;
      if (!href) return null;
      var sr = X.kid(X.kid(pic, 'blipFill'), 'srcRect');
      var crop = sr ? { l: X.num(sr, 'l', 0) / 100000, t: X.num(sr, 't', 0) / 100000, r: X.num(sr, 'r', 0) / 100000, b: X.num(sr, 'b', 0) / 100000 } : null;
      return { t: 'img', x: x, y: y, w: w, h: h, href: href, crop: crop };
    }
    if (uri.indexOf('wordprocessingGroup') >= 0 || X.kid(gd, 'wgp')) ctx.warn.push('圖形群組（wpg）先不畫');
    else if (uri.indexOf('chart') >= 0) ctx.warn.push('圖表（chart）先不畫');
    return null;
  }

  // ───── 版面（頁面狀態與換頁） ─────
  function newState(pageW, pageH, margins, bg, st, zip, rels, warn) {
    return {
      pageW: pageW, pageH: pageH, margins: margins, pages: [], items: [], y: margins.top, zSeq: 0, bg: bg,
      st: st, zip: zip, rels: rels, warn: warn, imgCache: {}, anchorsOnPage: 0
    };
  }

  function marginsOf(m) {
    return {
      top: C.twipToPt(X.num(m, 'top', 1440)), bottom: C.twipToPt(X.num(m, 'bottom', 1440)),
      left: C.twipToPt(X.num(m, 'left', 1440)), right: C.twipToPt(X.num(m, 'right', 1440))
    };
  }

  function sectionOf(sectPr) {
    var pg = X.kid(sectPr, 'pgSz'), pm = X.kid(sectPr, 'pgMar');
    var w = pg ? C.twipToPt(X.num(pg, 'w', 11906)) : 595.28;
    var h = pg ? C.twipToPt(X.num(pg, 'h', 16838)) : 841.89;
    var m = marginsOf(pm);
    m.contentW = w - m.left - m.right;
    return { w: w, h: h, m: m };
  }

  function finishPage(S) {
    S.items.sort(function (a, b) { return a._z - b._z; });
    S.pages.push({ w: S.pageW, h: S.pageH, bg: S.bg || '#ffffff', items: S.items });
    S.items = [];
    S.y = S.margins.top;
    S.anchorsOnPage = 0;
  }

  function limitY(S) { return S.pageH - S.margins.bottom; }

  // 段落 → 行（不含換頁）：回傳 { lines（頁內絕對座標，從 y0 起算）, height }
  function layoutPara(par, S, y0, indL, cw) {
    var copy = { align: par.align, runs: par.runs, ls: par.ls, emptySize: par.emptySize, ind: { l: 0, first: (par.ind && par.ind.first) || 0 }, sb: 0, sa: 0 };
    var box = { x: S.margins.left + indL, y: y0, w: cw, h: 0 };
    var lines = C.layoutTextBlock(box, { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 't', wrap: true, paras: [copy] });
    return lines;
  }

  // 一段文字的每一行：換成「文字方塊」項目（位置固定、不再重排）
  function lineItem(line, z) {
    var runs = [];
    for (var i = 0; i < line.segs.length; i++) {
      var sg = line.segs[i];
      runs.push({ text: sg.text, size: sg.size, b: sg.b, i: sg.i, color: sg.color, font: sg.font });
    }
    return {
      t: 'shape', geom: 'rect', x: line.x, y: line.y, w: line.w, h: line.h, rot: 0, fx: false, fy: false,
      fill: null, stroke: null, sw: 0, dash: null, arrow: null, _z: z,
      tb: { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 't', wrap: false, paras: [{ align: 'l', ind: { l: 0, first: 0 }, runs: runs, sb: 0, sa: 0, ls: line.ls || { mode: 'pct', v: 100 } }] }
    };
  }

  // 段落（正文）：逐行排版；行放不下就換頁（第一行也一樣，段落前距保留在新頁頂端之前）。
  async function placeParagraph(p, S, zipCtx) {
    var pPr = X.kid(p, 'pPr');
    var sid = X.attr(X.kid(pPr, 'pStyle'), 'val', null);
    var par = resolvePpr(S.st, sid, pPr);
    var defR = resolveRpr(S.st, sid, null);
    var top = S.margins.top;
    var pbb = X.kid(pPr, 'pageBreakBefore');
    if (pbb && onOff(pbb) !== false && (S.items.length || S.y > top)) finishPage(S);
    var runs = [], drawings = [];
    par.breakAfter = false;
    collectRuns(p, S.st, sid, runs, drawings, par);
    // 段落記號的字級（沒有文字時的行高）
    var markRpr = X.kid(pPr, 'rPr');
    var emptySize = markRpr ? resolveRpr(S.st, sid, markRpr).size : defR.size;
    var sb = par.sb || 0, sa = par.sa || 0;
    var indL = par.ind ? par.ind.l : 0, indR = par.ind ? par.ind.r : 0;
    var cw = S.margins.contentW - indL - indR;
    var anchorTop = S.y;
    var lines = layoutPara({ align: par.align, runs: runs, ls: par.ls, ind: par.ind, emptySize: emptySize }, S, S.y + sb, indL, cw);
    if (lines.length === 0) {
      // 沒有任何行（理論上不會發生，保險起見）：只佔段落間距
      S.y += sb + sa;
    }
    var shift = 0;
    for (var li = 0; li < lines.length; li++) {
      var ln = lines[li];
      var absY = ln.y + shift;
      if (absY + ln.h > limitY(S) && S.y > top) {
        finishPage(S);
        shift = top - ln.y;
        absY = top;
        anchorTop = top;
      }
      // 空行只佔高度，不產生文字項目
      if (ln.segs.length) S.items.push(lineItem({ x: ln.x, y: absY, w: ln.w, h: ln.h, segs: ln.segs, ls: ln.ls }, S.zSeq++));
      S.y = absY + ln.h;
    }
    if (lines.length) S.y += sa;
    // 錨定圖形：錨點在段落開頭的那一頁
    for (var d = 0; d < drawings.length; d++) {
      var dr = drawings[d];
      if (dr.inline) {
        var it0 = await drawingItem(dr.el, zipCtx, { x: S.margins.left + indL, y: S.y }, S.y);
        if (it0) {
          if (S.y + it0.h > limitY(S) && S.y > top) finishPage(S);
          it0.y = S.y; it0.x = S.margins.left + indL;
          it0._z = S.zSeq++;
          S.items.push(it0);
          S.y += it0.h;
        }
        continue;
      }
      var ext = X.kid(dr.el, 'extent');
      var ww = C.emuToPt(X.num(ext, 'cx', 0)), hh = C.emuToPt(X.num(ext, 'cy', 0));
      var ctx2 = { warn: S.warn, zip: S.zip, rels: S.rels, imgCache: S.imgCache, margins: { left: S.margins.left, top: S.margins.top, bottom: S.margins.bottom, contentW: S.margins.contentW }, pageW: S.pageW, pageH: S.pageH, styles: S.st };
      var ax = anchorPos(X.kid(dr.el, 'positionH'), 'h', ww, ctx2, anchorTop);
      var ay = anchorPos(X.kid(dr.el, 'positionV'), 'v', hh, ctx2, anchorTop);
      var it = await drawingItem(dr.el, zipCtx, { x: ax, y: ay }, anchorTop);
      if (!it) continue;
      it.x = ax; it.y = ay; it.w = ww; it.h = hh;
      // z 順序：behindDoc 在文字底下；其餘錨定圖形在文字上面；同層依 relativeHeight
      var rh = X.num(dr.el, 'relativeHeight', 0);
      var behind = X.attr(dr.el, 'behindDoc', '0') === '1' || X.attr(dr.el, 'behindDoc', '0') === 'true';
      it._z = behind ? -1e9 + rh : 1e6 + rh;
      S.items.push(it);
    }
    // w:br type="page"：段落後換頁
    if (par.breakAfter) finishPage(S);
    // 分節（段落內的 sectPr）：換頁並換成新的頁面大小
    var sp = X.kid(pPr, 'sectPr');
    if (sp) {
      var sec = sectionOf(sp);
      finishPage(S);
      S.pageW = sec.w; S.pageH = sec.h; S.margins = sec.m; S.y = S.margins.top;
    }
  }

  // 表格：每一列是一組「列」，列放不下就換頁（列不切開）
  async function placeTable(tbl, S, zipCtx) {
    var grid = X.kids(X.kid(tbl, 'tblGrid'), 'gridCol').map(function (g) { return C.twipToPt(X.num(g, 'w', 0)); });
    var tblPr = X.kid(tbl, 'tblPr');
    var bordersEl = X.kid(tblPr, 'tblBorders');
    var border = { color: '#000000', w: 0.5 };
    if (bordersEl) {
      var anyOn = X.kids(bordersEl).some(function (b) { var v = X.attr(b, 'val', 'nil'); return v !== 'nil' && v !== 'none'; });
      if (!anyOn) border = null;
      else {
        var first = X.kids(bordersEl).filter(function (b) { var v = X.attr(b, 'val', 'nil'); return v !== 'nil' && v !== 'none'; })[0];
        var col = X.attr(first, 'color', '000000');
        // w:sz 單位是八分之一點
        border = { color: /^[0-9a-fA-F]{6}$/.test(col) ? '#' + col.toUpperCase() : '#000000', w: Math.max(0.25, (X.num(first, 'sz', 4) || 4) / 8) };
      }
    }
    var indEl = X.kid(tblPr, 'tblInd');
    var tblX = S.margins.left + (indEl ? C.twipToPt(X.num(indEl, 'w', 0)) : 0);
    var rows = X.kids(tbl, 'tr');
    for (var ri = 0; ri < rows.length; ri++) {
      var tr = rows[ri];
      var trPr = X.kid(tr, 'trPr');
      var minH = trPr && X.kid(trPr, 'trHeight') ? C.twipToPt(X.num(X.kid(trPr, 'trHeight'), 'val', 0)) : 0;
      var tcs = X.kids(tr, 'tc');
      var cells = [], colIdx = 0, rowH = minH, prepared = [];
      for (var k = 0; k < tcs.length; k++) {
        var tc = tcs[k], tcPr = X.kid(tc, 'tcPr');
        var span = X.num(X.kid(tcPr, 'gridSpan'), 'val', 1) || 1;
        var cx = 0; for (var q = 0; q < colIdx; q++) cx += grid[q] || 0;
        var cwid = 0; for (var q2 = colIdx; q2 < colIdx + span && q2 < grid.length; q2++) cwid += grid[q2];
        var shd = X.kid(tcPr, 'shd');
        var fillHex = shd ? X.attr(shd, 'fill', 'auto') : 'auto';
        var fill = /^[0-9a-fA-F]{6}$/.test(fillHex) ? '#' + fillHex.toUpperCase() : null;
        var cellParas = [];
        var ps = X.kids(tc, 'p');
        var innerW = Math.max(1, cwid - 2 * TBL_INS_LR);
        var cellTb = { ins: { l: TBL_INS_LR, t: 0, r: TBL_INS_LR, b: 0 }, anchor: 't', wrap: true, paras: [] };
        for (var pi = 0; pi < ps.length; pi++) {
          var pPr2 = X.kid(ps[pi], 'pPr');
          var sid2 = X.attr(X.kid(pPr2, 'pStyle'), 'val', null);
          var par2 = pprOf(pPr2, resolvePpr(S.st, sid2, null));
          par2.runs = [];
          collectRuns(ps[pi], S.st, sid2, par2.runs, [], null);
          cellParas.push(par2);
        }
        cellTb.paras = cellParas;
        var measured = C.layoutTextBlock({ x: 0, y: 0, w: cwid, h: 0 }, cellTb);
        var textH = 0;
        for (var mi = 0; mi < measured.length; mi++) textH = Math.max(textH, measured[mi].y + measured[mi].h);
        if (textH + 2 > rowH) rowH = textH + 2;
        prepared.push({ c: colIdx, rs: 1, cs: span, fill: fill, tb: cellTb, cx: cx, cw: cwid });
        colIdx += span;
      }
      if (S.y + rowH > limitY(S) && S.y > S.margins.top) finishPage(S);
      // 列內每個儲存格：放進這一頁的一列（rows 只有一列，r 固定 0）
      var cellsForRow = [];
      for (var pp = 0; pp < prepared.length; pp++) cellsForRow.push({ r: 0, c: prepared[pp].c, rs: 1, cs: prepared[pp].cs, fill: prepared[pp].fill, tb: prepared[pp].tb });
      var colsPt = grid.slice();
      var items = C.tableItems({ x: tblX, y: S.y, cols: colsPt, rows: [rowH], cells: cellsForRow, border: border });
      for (var ii = 0; ii < items.length; ii++) { items[ii]._z = S.zSeq++; S.items.push(items[ii]); }
      S.y += rowH;
    }
    return true;
  }

  // 讀整份 docx。回傳 { pages: [{ w, h, bg, items }], warnings: [] }
  async function readDocx(zip) {
    var warn = [];
    var docXml = await zip.text('word/document.xml');
    if (!docXml) throw new Error('這不是有效的 docx（找不到 word/document.xml）');
    var doc = X.parse(docXml);
    var body = X.kid(doc, 'body');
    var stylesXml = await zip.text('word/styles.xml');
    var st = stylesOf(stylesXml);
    st.warn = warn;
    var rels = await C.readRels(zip, 'word/document.xml');
    var bodySect = X.kid(body, 'sectPr');
    var sec0 = bodySect ? sectionOf(bodySect) : sectionOf(null);
    var S = newState(sec0.w, sec0.h, sec0.m, '#ffffff', st, zip, rels, warn);
    S.margins = sec0.m;
    var zipCtx = { zip: zip, rels: rels, imgCache: S.imgCache, warn: warn, styles: st, margins: S.margins, pageW: S.pageW, pageH: S.pageH };
    var kids = X.kids(body);
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i], name = X.local(el.n);
      if (name === 'p') await placeParagraph(el, S, zipCtx);
      else if (name === 'tbl') await placeTable(el, S, zipCtx);
      else if (name === 'sdt') {
        var sc = X.kid(el, 'sdtContent');
        var ps = X.kids(sc, 'p');
        for (var s = 0; s < ps.length; s++) await placeParagraph(ps[s], S, zipCtx);
      }
    }
    if (S.items.length || !S.pages.length) finishPage(S);
    var hasHeaderRefs = bodySect && X.kids(bodySect, 'headerReference').length;
    if (hasHeaderRefs) warn.push('頁首與頁尾先不畫');
    return { pages: S.pages, warnings: warn };
  }

  return { readDocx: readDocx, stylesOf: stylesOf };
}));
