// docview_pptx.js — pptx 唯讀讀取器：把 .pptx 轉成頁面模型（見 docview_core.js），給 pageSvg／pageTexts 用。
// 不修改檔案、不呼叫模型。讀的是 ppt/presentation.xml 的投影片順序與大小、每張投影片的 spTree
// （形狀、圖片、連接線、群組、表格），以及版面與母片的背景與佔位符位置（沒有自己 xfrm 的佔位符從版面、母片找）。
// 還沒支援的（會記在 warnings 裡，不會默默漏掉）：自訂幾何（custGeom）、漸層填滿、圖案填滿、
// EMF／WMF 圖片、母片文字樣式（字級與字型只看 run 本身與主題字型）、投影片編號欄位的實際數字。
// zip 介面：{ text(path) → Promise<string|null>, b64(path) → Promise<string|null> }（瀏覽器用 JSZip，node 測試用 zlib）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./docview_xml.js'), require('./docview_core.js'));
  else root.FaDocPptx = factory(root.FaDocXml, root.FaDocCore);
}(typeof self !== 'undefined' ? self : this, function (X, C) {
  'use strict';

  var ALIGN = { l: 'l', ctr: 'ctr', r: 'r', just: 'just', dist: 'just' };
  var DASH = { dash: '6 3', sysDash: '3 3', dot: '1 2', sysDot: '1 2', lgDash: '8 3', dashDot: '6 3 1 3', sysDashDot: '3 1 1 1' };

  // 主題：顏色（dk1、lt1…與 tx1、bg1…的對應）與字型（主要、次要）。
  function themeOf(xml) {
    var t = { colors: {}, major: null, minor: null };
    if (!xml) return t;
    var th = X.parse(xml);
    var cs = X.kid(X.kid(th, 'themeElements'), 'clrScheme');
    var kids = X.kids(cs);
    for (var i = 0; i < kids.length; i++) {
      var c = C.colorOf(kids[i], null);
      if (c) t.colors[X.local(kids[i].n)] = c;
    }
    var map = { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' };
    for (var k in map) if (t.colors[map[k]] && !t.colors[k]) t.colors[k] = t.colors[map[k]];
    var fs = X.kid(X.kid(th, 'themeElements'), 'fontScheme');
    t.major = X.attr(X.kid(X.kid(fs, 'majorFont'), 'latin'), 'typeface', null);
    t.minor = X.attr(X.kid(X.kid(fs, 'minorFont'), 'latin'), 'typeface', null);
    return t;
  }

  function fontOf(typeface, theme) {
    if (!typeface) return null;
    if (typeface === '+mn-lt' || typeface === '+mn-ea') return theme.minor || null;
    if (typeface === '+mj-lt' || typeface === '+mj-ea') return theme.major || null;
    return typeface;
  }

  function runStyle(rPr, theme) {
    var sz = X.num(rPr, 'sz', null);
    var fillEl = X.kid(rPr, 'solidFill');
    return {
      size: sz ? sz / 100 : C.DEFAULT_SIZE,
      b: X.attr(rPr, 'b') === '1' || X.attr(rPr, 'b') === 'true',
      i: X.attr(rPr, 'i') === '1' || X.attr(rPr, 'i') === 'true',
      color: C.colorOf(fillEl, theme.colors) || '#000000',
      font: fontOf(X.attr(X.kid(rPr, 'latin'), 'typeface', null), theme) || C.DEFAULT_FONT
    };
  }

  // a:p → 段落模型
  function paraOf(p, theme, warn) {
    var pPr = X.kid(p, 'pPr');
    var par = { align: ALIGN[X.attr(pPr, 'algn', 'l')] || 'l', ind: {}, runs: [], sb: 0, sa: 0, ls: null };
    if (pPr) {
      par.ind = { l: C.emuToPt(X.num(pPr, 'marL', 0)), first: C.emuToPt(X.num(pPr, 'indent', 0)) };
      var ln = X.kid(pPr, 'lnSpc');
      if (ln) {
        var pct = X.kid(ln, 'spcPct'), pts = X.kid(ln, 'spcPts');
        if (pct) par.ls = { mode: 'pct', v: X.num(pct, 'val', 100000) / 1000 };
        else if (pts) par.ls = { mode: 'exact', v: X.num(pts, 'val', 1200) / 100 };
      }
      var sb = X.kid(pPr, 'spcBef'), sa = X.kid(pPr, 'spcAft');
      if (sb && X.kid(sb, 'spcPts')) par.sb = X.num(X.kid(sb, 'spcPts'), 'val', 0) / 100;
      if (sa && X.kid(sa, 'spcPts')) par.sa = X.num(X.kid(sa, 'spcPts'), 'val', 0) / 100;
    }
    var last = null;
    var kids = X.kids(p);
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], name = X.local(k.n);
      if (name === 'r' || name === 'fld') {
        var rPr = X.kid(k, 'rPr');
        var st = runStyle(rPr, theme);
        var t = X.textOf(X.kid(k, 't'));
        if (t) { par.runs.push({ text: t, size: st.size, b: st.b, i: st.i, color: st.color, font: st.font }); last = st; }
      } else if (name === 'br') {
        var brPr = X.kid(k, 'rPr');
        var bst = brPr ? runStyle(brPr, theme) : (last || runStyle(null, theme));
        par.runs.push({ text: '\n', size: bst.size, b: bst.b, i: bst.i, color: bst.color, font: bst.font });
      }
    }
    var end = X.kid(p, 'endParaRPr');
    if (end) par.emptySize = (X.num(end, 'sz', 0) || 0) / 100 || undefined;
    return par;
  }

  // txBody → 文字方塊模型
  function textBlockOf(txBody, theme, warn, defIns) {
    var bp = X.kid(txBody, 'bodyPr');
    var d = defIns || { l: 91440, t: 45720, r: 91440, b: 45720 };
    var ins = {
      l: C.emuToPt(X.num(bp, 'lIns', d.l)), t: C.emuToPt(X.num(bp, 'tIns', d.t)),
      r: C.emuToPt(X.num(bp, 'rIns', d.r)), b: C.emuToPt(X.num(bp, 'bIns', d.b))
    };
    var a = X.attr(bp, 'anchor', 't');
    var paras = X.kids(txBody, 'p').map(function (p) { return paraOf(p, theme, warn); });
    return { ins: ins, anchor: a === 'ctr' ? 'ctr' : a === 'b' ? 'b' : 't', wrap: X.attr(bp, 'wrap', 'square') !== 'none', paras: paras };
  }

  // xfrm → { x, y, cx, cy }（EMU）
  function rectOf(xf) {
    var off = X.kid(xf, 'off'), ext = X.kid(xf, 'ext');
    return { x: X.num(off, 'x', 0), y: X.num(off, 'y', 0), cx: X.num(ext, 'cx', 0), cy: X.num(ext, 'cy', 0) };
  }

  // 佔位符（沒有自己 xfrm 的 sp）：先找版面，再找母片，依 type／idx 比對
  function phRect(el, ctx) {
    var nv = X.kid(X.kid(el, 'nvSpPr'), 'nvPr');
    var ph = X.kid(nv, 'ph');
    if (!ph) return null;
    var type = X.attr(ph, 'type', 'obj'), idx = X.attr(ph, 'idx', null);
    var roots = [ctx.layoutRoot, ctx.masterRoot];
    for (var r = 0; r < roots.length; r++) {
      var tree = X.kid(X.kid(roots[r], 'cSld'), 'spTree');
      var sps = X.kids(tree, 'sp');
      for (var i = 0; i < sps.length; i++) {
        var p2 = X.kid(X.kid(X.kid(sps[i], 'nvSpPr'), 'nvPr'), 'ph');
        if (!p2) continue;
        var t2 = X.attr(p2, 'type', 'obj'), i2 = X.attr(p2, 'idx', null);
        if ((idx !== null && i2 === idx) || (idx === null && t2 === type)) {
          var xf = X.kid(X.kid(sps[i], 'spPr'), 'xfrm');
          if (xf) return rectOf(xf);
        }
      }
    }
    return null;
  }

  // 幾何：prstGeom → 項目的 geom；adj 轉成比例（OOXML 是 1/100000）
  function geomOf(spPr, warn) {
    var pg = X.kid(spPr, 'prstGeom');
    if (!pg && X.kid(spPr, 'custGeom')) { warn.push('自訂幾何（custGeom）先以矩形代替'); return { geom: 'rect' }; }
    var prst = X.attr(pg, 'prst', 'rect');
    var g = { geom: 'rect' };
    if (prst === 'ellipse') g.geom = 'ellipse';
    else if (prst === 'roundRect') {
      g.geom = 'roundRect';
      var kids = X.kids(X.kid(pg, 'avLst'), 'gd');
      for (var i = 0; i < kids.length; i++) {
        if (X.attr(kids[i], 'name') === 'adj') { var m = /val\s+(-?\d+)/.exec(X.attr(kids[i], 'fmla', '')); if (m) g.adj = Number(m[1]) / 100000; }
      }
    } else if (prst === 'line' || prst === 'straightConnector1') g.geom = 'line';
    else if (prst !== 'rect') { g.geom = 'rect'; warn.push('形狀 ' + prst + ' 先以矩形代替'); }
    return g;
  }

  // 形狀的填滿與框線（沒有 solidFill 就是沒有填滿；框線沒有 ln 就沒有框線——pptx 沒有樣式表時就是這樣）
  function styleOf(spPr, theme, warn) {
    var st = { fill: null, stroke: null, sw: 0.75, dash: null, arrow: null };
    var fl = X.kid(spPr, 'solidFill');
    if (fl) st.fill = C.colorOf(fl, theme.colors);
    if (X.kid(spPr, 'gradFill')) { st.fill = C.colorOf(X.kid(X.kid(X.kid(spPr, 'gradFill'), 'gsLst'), 'gs'), theme.colors); warn.push('漸層填滿先以第一個色代替'); }
    var ln = X.kid(spPr, 'ln');
    if (ln) {
      // 沒有顏色的框線（例如空的 <a:ln/>）就是沒有框線：pptx 沒有樣式表時不會有預設黑線
      if (!X.kid(ln, 'noFill')) st.stroke = C.colorOf(X.kid(ln, 'solidFill'), theme.colors);
      st.sw = C.emuToPt(X.num(ln, 'w', 9525));
      var pd = X.kid(ln, 'prstDash');
      if (pd && DASH[X.attr(pd, 'val')]) st.dash = DASH[X.attr(pd, 'val')];
      var te = X.kid(ln, 'tailEnd');
      if (te && X.attr(te, 'type', 'none') !== 'none') st.arrow = { tail: true };
    }
    return st;
  }

  function rotOf(xf) { return X.num(xf, 'rot', 0) / 60000; }

  // 圖片 → data URL（有快取）。失敗或不支援的格式回傳 null 並記下警告。
  async function imageUrl(ctx, path) {
    if (!path) return null;
    if (ctx.imgCache[path] !== undefined) return ctx.imgCache[path];
    var mime = C.mimeOf(path);
    var v = null;
    if (!mime) ctx.warn.push('圖片格式先不支援（' + path + '）');
    else {
      var b64 = await ctx.zip.b64(path);
      if (b64) v = 'data:' + mime + ';base64,' + b64;
      else ctx.warn.push('找不到圖片檔：' + path);
    }
    ctx.imgCache[path] = v;
    return v;
  }

  async function shapeItem(el, T, ctx, isCxn) {
    var spPr = X.kid(el, 'spPr');
    var xf = X.kid(spPr, 'xfrm');
    var rect = xf ? rectOf(xf) : (phRect(el, ctx) || { x: 0, y: 0, cx: 0, cy: 0 });
    var r = T(rect);
    var g = geomOf(spPr, ctx.warn);
    if (isCxn && g.geom === 'rect') g.geom = 'line';
    var st = styleOf(spPr, ctx.theme, ctx.warn);
    var item = {
      t: 'shape', geom: g.geom, x: r.x, y: r.y, w: r.w, h: r.h,
      rot: xf ? rotOf(xf) : 0, fx: !!(xf && X.attr(xf, 'flipH') === '1'), fy: !!(xf && X.attr(xf, 'flipV') === '1'),
      fill: st.fill, stroke: st.stroke, sw: st.sw, dash: st.dash, arrow: st.arrow
    };
    if (g.adj !== undefined) item.adj = g.adj;
    var tx = X.kid(el, 'txBody');
    if (tx) item.tb = textBlockOf(tx, ctx.theme, ctx.warn);
    return item;
  }

  async function picItem(el, T, ctx) {
    var blip = X.kid(X.kid(el, 'blipFill'), 'blip');
    var rel = ctx.rels[X.attr(blip, 'r:embed', '')];
    var spPr = X.kid(el, 'spPr');
    var xf = X.kid(spPr, 'xfrm');
    var r = T(xf ? rectOf(xf) : { x: 0, y: 0, cx: 0, cy: 0 });
    var href = rel ? await imageUrl(ctx, rel.target) : null;
    if (!href) return null;
    var sr = X.kid(X.kid(el, 'blipFill'), 'srcRect');
    var crop = null;
    if (sr) crop = { l: X.num(sr, 'l', 0) / 100000, t: X.num(sr, 't', 0) / 100000, r: X.num(sr, 'r', 0) / 100000, b: X.num(sr, 'b', 0) / 100000 };
    return { t: 'img', x: r.x, y: r.y, w: r.w, h: r.h, href: href, crop: crop };
  }

  // 表格（graphicFrame）→ 項目列表
  async function tableItems(frame, T, ctx) {
    var gd = X.path(frame, ['graphic', 'graphicData']);
    var tbl = X.kid(gd, 'tbl');
    if (!tbl) return [];
    var off = rectOf(X.kid(frame, 'xfrm') || { c: [] });
    var r = T({ x: off.x, y: off.y, cx: 0, cy: 0 });
    var cols = X.kids(X.kid(tbl, 'tblGrid'), 'gridCol').map(function (g) { return C.emuToPt(X.num(g, 'w', 0)); });
    var rows = X.kids(tbl, 'tr').map(function (tr) { return C.emuToPt(X.num(tr, 'h', 0)); });
    var cells = [], occupied = {};
    var trs = X.kids(tbl, 'tr');
    for (var ri = 0; ri < trs.length; ri++) {
      var tcs = X.kids(trs[ri], 'tc'), ci = 0;
      for (var k = 0; k < tcs.length; k++) {
        while (occupied[ri + ':' + ci]) ci++;
        var tc = tcs[k];
        var cs = X.num(tc, 'gridSpan', 1), rs = X.num(tc, 'rowSpan', 1);
        var tcPr = X.kid(tc, 'tcPr');
        var hm = X.attr(tc, 'hMerge') === '1' || X.attr(tc, 'vMerge') === '1';
        var fill = tcPr ? C.colorOf(X.kid(tcPr, 'solidFill'), ctx.theme.colors) : null;
        var ins = tcPr ? { l: X.num(tcPr, 'marL', 91440), t: X.num(tcPr, 'marT', 45720), r: X.num(tcPr, 'marR', 91440), b: X.num(tcPr, 'marB', 45720) } : undefined;
        var tb = null;
        var txBody = X.kid(tc, 'txBody');
        if (txBody) {
          tb = textBlockOf(txBody, ctx.theme, ctx.warn, ins && { l: ins.l, t: ins.t, r: ins.r, b: ins.b });
        }
        cells.push({ r: ri, c: ci, rs: rs, cs: cs, fill: fill, tb: tb, noText: hm });
        for (var a = 0; a < rs; a++) for (var b2 = 0; b2 < cs; b2++) if (a || b2) occupied[(ri + a) + ':' + (ci + b2)] = true;
        ci += cs;
      }
    }
    return C.tableItems({ x: r.x, y: r.y, cols: cols, rows: rows, cells: cells, border: { color: '#7F7F7F', w: 0.5 } });
  }

  // 群組：子座標依 grpSpPr 的 chOff／chExt 對應到 off／ext
  function groupMap(grp, T) {
    var gp = X.kid(grp, 'grpSpPr');
    var xf = X.kid(gp, 'xfrm');
    if (!xf) return T;
    var off = X.kid(xf, 'off'), ext = X.kid(xf, 'ext'), co = X.kid(xf, 'chOff'), ce = X.kid(xf, 'chExt');
    var ox = X.num(off, 'x', 0), oy = X.num(off, 'y', 0), ew = X.num(ext, 'cx', 0), eh = X.num(ext, 'cy', 0);
    var cx0 = X.num(co, 'x', 0), cy0 = X.num(co, 'y', 0), cw = X.num(ce, 'cx', 0) || ew, ch = X.num(ce, 'cy', 0) || eh;
    var sx = cw ? ew / cw : 1, sy = ch ? eh / ch : 1;
    return function (rect) {
      return T({ x: ox + (rect.x - cx0) * sx, y: oy + (rect.y - cy0) * sy, cx: rect.cx * sx, cy: rect.cy * sy });
    };
  }

  // 把 EMU 矩形換成 pt 矩形（T 是最外層的轉換；最後一步才換單位）
  function toPt(T) {
    return function (rect) {
      var r = T(rect);
      return { x: C.emuToPt(r.x), y: C.emuToPt(r.y), w: C.emuToPt(r.cx), h: C.emuToPt(r.cy) };
    };
  }

  async function walk(tree, T, ctx, out) {
    var kids = X.kids(tree);
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i], name = X.local(el.n);
      var item = null;
      if (name === 'sp') item = await shapeItem(el, T, ctx, false);
      else if (name === 'cxnSp') item = await shapeItem(el, T, ctx, true);
      else if (name === 'pic') item = await picItem(el, T, ctx);
      else if (name === 'grpSp') { await walk(el, groupMap(el, T), ctx, out); continue; }
      else if (name === 'graphicFrame') { var ts = await tableItems(el, T, ctx); for (var q = 0; q < ts.length; q++) out.push(ts[q]); continue; }
      if (item) out.push(item);
    }
  }

  // 背景：投影片 → 版面 → 母片（第一個有純色的）
  function bgOf(root, theme) {
    var bg = X.kid(X.kid(root, 'cSld'), 'bg');
    var pr = X.kid(bg, 'bgPr');
    if (!pr) return null;
    return C.colorOf(X.kid(pr, 'solidFill'), theme.colors);
  }

  // 找關係：依類型（slideLayout、slideMaster…）
  function relOfType(rels, type) {
    for (var k in rels) if (rels[k].type === type) return rels[k].target;
    return null;
  }

  // 讀整份 pptx。回傳 { w, h（pt）, pages: [{ bg, items }], warnings: [] }
  async function readPptx(zip) {
    var warn = [];
    var presXml = await zip.text('ppt/presentation.xml');
    if (!presXml) throw new Error('這不是有效的 pptx（找不到 ppt/presentation.xml）');
    var pres = X.parse(presXml);
    var sz = X.kid(pres, 'sldSz');
    var W = C.emuToPt(X.num(sz, 'cx', 9144000)), H = C.emuToPt(X.num(sz, 'cy', 6858000));
    var presRels = await C.readRels(zip, 'ppt/presentation.xml');
    var ids = X.kids(X.kid(pres, 'sldIdLst'), 'sldId');
    var slidePaths = [];
    for (var s = 0; s < ids.length; s++) {
      var rel = presRels[X.attr(ids[s], 'r:id', '')];
      if (rel) slidePaths.push(rel.target);
    }
    var theme = themeOf(await zip.text('ppt/theme/theme1.xml'));
    var imgCache = {};
    var pages = [];
    for (var n = 0; n < slidePaths.length; n++) {
      var sp = slidePaths[n];
      var slideXml = await zip.text(sp);
      if (!slideXml) { warn.push('找不到投影片：' + sp); continue; }
      var sroot = X.parse(slideXml);
      var srels = await C.readRels(zip, sp);
      var layoutPath = relOfType(srels, 'slideLayout');
      var layoutXml = layoutPath ? await zip.text(layoutPath) : null;
      var layoutRoot = layoutXml ? X.parse(layoutXml) : null;
      var masterPath = layoutPath ? relOfType(await C.readRels(zip, layoutPath), 'slideMaster') : null;
      var masterXml = masterPath ? await zip.text(masterPath) : null;
      var masterRoot = masterXml ? X.parse(masterXml) : null;
      var bg = bgOf(sroot, theme) || (layoutRoot && bgOf(layoutRoot, theme)) || (masterRoot && bgOf(masterRoot, theme)) || null;
      var ctx = { zip: zip, rels: srels, layoutRoot: layoutRoot, masterRoot: masterRoot, theme: theme, imgCache: imgCache, warn: warn };
      var items = [];
      var tree = X.kid(X.kid(sroot, 'cSld'), 'spTree');
      await walk(tree, toPt(function (r) { return r; }), ctx, items);
      pages.push({ w: W, h: H, bg: bg || '#ffffff', items: items, name: sp });
    }
    return { w: W, h: H, pages: pages, warnings: warn };
  }

  return { readPptx: readPptx, themeOf: themeOf };
}));
