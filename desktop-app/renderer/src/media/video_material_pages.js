// video_material_pages.js — 影片教材的分頁（純函式，無 DOM；輸入是灰階影格）。
// 做法（不是像素整張比對，手與字幕不會把頁切錯）：
//   1. 紙張：亮度高於門檻的最大連通區塊，取四個角（左上、右上、右下、左下）。
//   2. 拉正：四角雙線性內插，把紙張攤成固定大小的正面圖。
//   3. 墨跡遮罩：拉正後，深色＝墨跡；介於墨跡與紙之間＝被手遮住（不算）；紙色＝空白。
//   4. 比對：兩格只比「兩邊都看得到的區域」的墨跡，墨跡膨脹 1 像素容忍鏡頭微動。
//   5. 分頁：連續 K 格都和本頁參考格不同，才開新頁；紙被拿起來翻（看得到的比例太低）的格不算數。
// 門檻來自 CVC.mp4 實測（紙約 190–230、木頭約 50–100、墨跡約 <60）；只是預設值，呼叫端可改。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaVideoMaterialPages = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEF = { paperT: 160, inkT: 120, outW: 120, outH: 170, aspect: 1.45, minPaperFrac: 0.35, minValidFrac: 0.55, diffThr: 0.35, maxShift: 3, confirmK: 2, minFrames: 2 };

  // 亮度高於門檻的像素（1）。
  function brightMask(gray, w, h, T) {
    var m = new Uint8Array(w * h);
    for (var i = 0; i < w * h; i++) m[i] = gray[i] >= T ? 1 : 0;
    return m;
  }

  // 最大的 4 連通區塊（BFS）。回傳 { mask, size }；沒有就 size=0。
  function largestComponent(mask, w, h) {
    var seen = new Uint8Array(w * h), best = null, bestSize = 0, stack = new Int32Array(w * h);
    for (var s = 0; s < w * h; s++) {
      if (!mask[s] || seen[s]) continue;
      var top = 0, comp = [];
      stack[top++] = s; seen[s] = 1;
      while (top) {
        var p = stack[--top]; comp.push(p);
        var x = p % w, y = (p - x) / w;
        if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
        if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[top++] = p - w; }
        if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[top++] = p + w; }
      }
      if (comp.length > bestSize) { bestSize = comp.length; best = comp; }
    }
    var out = new Uint8Array(w * h);
    if (best) best.forEach(function (p) { out[p] = 1; });
    return { mask: out, size: bestSize };
  }

  // 紙的四角：上緣兩角用極值（x+y 最小、x−y 最大，這兩角在實測影片裡最穩）；下緣不用極值
  // （實測下緣常在畫面外或被字幕蓋住，極值會跳來跳去），改由上緣方向往下推 aspect 倍的寬度。
  // 回傳 [TL, TR, BR, BL]，每點 {x,y}（可能超出畫面，超出的取樣點會被當成不可見）。
  function quadOf(comp, w, h, aspect) {
    var TL = null, TR = null, sTL = 1e9, sTR = -1e9;
    for (var p = 0; p < w * h; p++) {
      if (!comp[p]) continue;
      var x = p % w, y = (p - x) / w, a = x + y, b = x - y;
      if (a < sTL) { sTL = a; TL = { x: x, y: y }; }
      if (b > sTR) { sTR = b; TR = { x: x, y: y }; }
    }
    if (!TL || TL === TR) return null;
    var ux = TR.x - TL.x, uy = TR.y - TL.y, len = Math.sqrt(ux * ux + uy * uy);
    if (len < 4) return null;
    var vx = -uy / len * len * (aspect || DEF.aspect), vy = ux / len * len * (aspect || DEF.aspect); // 往下（頁面的高）
    return [TL, TR, { x: TR.x + vx, y: TR.y + vy }, { x: TL.x + vx, y: TL.y + vy }];
  }

  // 字幕帶：畫面下半部裡「大片純黑」的連續列（字幕底色是黑的）。沒有就回傳 null。自動偵測，不寫死位置。
  function subtitleBand(gray, w, h) {
    var rows = [];
    for (var y = Math.floor(h / 2); y < h; y++) {
      var black = 0;
      for (var x = 0; x < w; x++) if (gray[y * w + x] < 28) black++;
      rows.push(black / w >= 0.3 ? 1 : 0);
    }
    var best = null, s = -1;
    for (var k = 0; k <= rows.length; k++) {
      var on = k < rows.length && rows[k] === 1;
      if (on && s < 0) s = k;
      if (!on && s >= 0) { if (!best || (k - s) > (best[1] - best[0])) best = [s, k - 1]; s = -1; }
    }
    if (!best || best[1] - best[0] + 1 < Math.max(4, h * 0.03)) return null;
    return { y0: Math.floor(h / 2) + best[0], y1: Math.floor(h / 2) + best[1] };
  }

  // 雙線性拉正：輸出 (u,v)∈[0,1]² 對應來源四邊形內的點。回傳 { gray, valid }（valid＝取樣點落在影格內）。
  function warpQuad(src, w, h, quad, outW, outH, excl) {
    var out = new Uint8Array(outW * outH), ok = new Uint8Array(outW * outH);
    var TL = quad[0], TR = quad[1], BR = quad[2], BL = quad[3];
    for (var j = 0; j < outH; j++) {
      var v = (j + 0.5) / outH;
      for (var i = 0; i < outW; i++) {
        var u = (i + 0.5) / outW;
        var sx = TL.x * (1 - u) * (1 - v) + TR.x * u * (1 - v) + BR.x * u * v + BL.x * (1 - u) * v;
        var sy = TL.y * (1 - u) * (1 - v) + TR.y * u * (1 - v) + BR.y * u * v + BL.y * (1 - u) * v;
        var x0 = Math.floor(sx), y0 = Math.floor(sy);
        if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
        if (excl && excl[y0 * w + x0]) continue;
        var fx = sx - x0, fy = sy - y0, k = j * outW + i;
        var g = src[y0 * w + x0] * (1 - fx) * (1 - fy) + src[y0 * w + x0 + 1] * fx * (1 - fy) + src[(y0 + 1) * w + x0] * (1 - fx) * fy + src[(y0 + 1) * w + x0 + 1] * fx * fy;
        out[k] = Math.round(g); ok[k] = 1;
      }
    }
    return { gray: out, valid: ok };
  }

  // 一格的分析：拉正後的墨跡圖與可見遮罩。紙找不到或看得見的比例太低（翻頁、手遮很多）就 ok=false。
  function analyzeFrame(gray, w, h, opt) {
    var o = opt || {};
    var paperT = o.paperT || DEF.paperT, inkT = o.inkT || DEF.inkT;
    var comp = largestComponent(brightMask(gray, w, h, paperT), w, h);
    if (comp.size < w * h * 0.05) return { ok: false, reason: '找不到紙' };
    var quad = quadOf(comp.mask, w, h, o.aspect || DEF.aspect);
    if (!quad) return { ok: false, reason: '找不到紙的上緣' };
    // 字幕帶與其上下各 2 列：不算可見（字幕蓋住的紙看不到）
    var excl = new Uint8Array(w * h), band = subtitleBand(gray, w, h);
    if (band) for (var yy = Math.max(0, band.y0 - 2); yy <= Math.min(h - 1, band.y1 + 2); yy++) for (var xx = 0; xx < w; xx++) excl[yy * w + xx] = 1;
    var outW = o.outW || DEF.outW, outH = o.outH || DEF.outH;
    var wp = warpQuad(gray, w, h, quad, outW, outH, excl);
    var ink = new Uint8Array(outW * outH), visible = new Uint8Array(outW * outH);
    var paperN = 0, validN = 0, inQuad = 0;
    for (var k = 0; k < outW * outH; k++) {
      if (!wp.valid[k]) continue;
      inQuad++;
      var g = wp.gray[k];
      if (g < inkT) { ink[k] = 1; visible[k] = 1; validN++; }
      else if (g >= paperT) { visible[k] = 1; validN++; paperN++; }
      // 中間亮度：被手或陰影遮住，不算可見
    }
    var validFrac = inQuad ? validN / (outW * outH) : 0;
    var paperFrac = paperN / Math.max(1, validN);
    var minValid = o.minValidFrac || DEF.minValidFrac;
    if (validFrac < minValid) return { ok: false, reason: '紙只看到一部分（' + Math.round(validFrac * 100) + '%），可能正在翻頁或被遮住', validFrac: validFrac };
    return { ok: true, ink: ink, visible: visible, gray: wp.gray, outW: outW, outH: outH, validFrac: validFrac, paperFrac: paperFrac, quad: quad };
  }

  // 墨跡膨脹 1 像素（3×3）
  function dilate(ink, w, h) {
    var d = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      if (!ink[y * w + x]) continue;
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        var xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) d[yy * w + xx] = 1;
      }
    }
    return d;
  }

  // 兩格的不一致程度：只比兩邊都看得到的區域；墨跡互相沒有對上的比例（墨跡膨脹 1 像素容忍）。
  // 紙的四角每格都有 1–3 像素的抖動，所以在 ±maxShift 像素內平移 b 找最小值。回傳 0–1；沒有可比墨跡就回傳 0。
  function mismatch(a, b, maxShift) {
    var w = a.outW, h = a.outH, S = maxShift == null ? DEF.maxShift : maxShift;
    var dA = dilate(a.ink, w, h), best = 1, any = false;
    var dB0 = dilate(b.ink, w, h);
    for (var dy = -S; dy <= S; dy++) for (var dx = -S; dx <= S; dx++) {
      var both = 0, miss = 0, inkTotal = 0;
      for (var y = 0; y < h; y++) {
        var yb = y - dy; if (yb < 0 || yb >= h) continue;
        for (var x = 0; x < w; x++) {
          var xb = x - dx; if (xb < 0 || xb >= w) continue;
          var k = y * w + x, kb = yb * w + xb;
          if (!a.visible[k] || !b.visible[kb]) continue;
          both++;
          var ia = a.ink[k], ib = b.ink[kb];
          if (ia || ib) inkTotal++;
          if (ia && !dB0[kb]) miss++;
          else if (ib && !dA[k]) miss++;
        }
      }
      if (both > 0 && inkTotal > 0) { any = true; var r = miss / inkTotal; if (r < best) best = r; }
    }
    return any ? best : 0;
  }

  // 分頁。frames：[{gray, w, h}]；回傳 [{startIdx, endIdx}]（含端點），只含可判讀的格（翻頁格不計入也不切頁）。
  function segmentFrames(frames, opts) {
    var o = Object.assign({}, DEF, opts || {});
    var segs = [], cur = null, pending = 0, pendStart = -1, ref = null;
    var res = frames.map(function (f) { return analyzeFrame(f.gray, f.w, f.h, o); });
    var usable = [];
    for (var i = 0; i < frames.length; i++) {
      var a = res[i];
      if (!a.ok) { pending = 0; continue; }
      usable.push(i);
      if (!cur) { cur = { startIdx: i, endIdx: i }; ref = a; pending = 0; continue; }
      var d = mismatch(ref, a);
      if (d > o.diffThr) {
        if (pending === 0) pendStart = i;
        pending++;
        if (pending >= o.confirmK) {
          // cur.endIdx 已是最後一格與本頁相符的格（待確認的那幾格不算進本頁）
          segs.push(cur);
          cur = { startIdx: pendStart, endIdx: i };
          ref = res[pendStart].ok ? res[pendStart] : a;
          pending = 0;
        }
      } else {
        pending = 0;
        cur.endIdx = i;
      }
    }
    if (cur) segs.push(cur);
    return segs.filter(function (s) { return s.endIdx - s.startIdx + 1 >= o.minFrames; });
  }

  // 同一頁的多格：拉正後逐像素取中位數（只取兩邊都看得到的像素，所以手擋住的地方不會進來）。
  // analyses：analyzeFrame 的結果陣列（同尺寸）。回傳 { gray, known, n }：known=1 的像素有值；known=0 的是每格都被擋住的地方（gray 填 255）。
  function medianOf(analyses) {
    var ok = analyses.filter(function (a) { return a && a.ok; });
    if (!ok.length) return null;
    var w = ok[0].outW, h = ok[0].outH, N = w * h;
    var gray = new Uint8Array(N), known = new Uint8Array(N), vals = [];
    for (var k = 0; k < N; k++) {
      vals.length = 0;
      for (var i = 0; i < ok.length; i++) if (ok[i].visible[k]) vals.push(ok[i].gray[k]);
      if (!vals.length) { gray[k] = 255; continue; }
      vals.sort(function (a, b) { return a - b; });
      gray[k] = vals[vals.length >> 1];
      known[k] = 1;
    }
    var kn = 0; for (var q = 0; q < N; q++) kn += known[q];
    return { gray: gray, known: known, outW: w, outH: h, n: ok.length, knownFrac: kn / N };
  }

  // 依頁面標籤分頁（看圖模型的回覆當標籤，視覺路線）。labels：[{idx, label}]，label 為 null 表示看不清。
  // 規則：相鄰且標籤相同的連續格合成一段；短於 minRun 格的段併入前一段（沒有前段就併入後段）；看不清的格不切段。
  function groupByLabels(labels, opts) {
    var minRun = (opts && opts.minRun) || 2;
    var runs = [];
    labels.forEach(function (it) {
      if (it.label == null || it.label === '') return;
      var key = String(it.label).trim().replace(/\s+/g, ' ').toLowerCase();
      var last = runs[runs.length - 1];
      if (last && last.key === key) { last.endIdx = it.idx; last.count++; }
      else runs.push({ key: key, label: String(it.label), startIdx: it.idx, endIdx: it.idx, count: 1 });
    });
    var merged = [];
    runs.forEach(function (r) {
      if (r.count < minRun && merged.length) { merged[merged.length - 1].endIdx = r.endIdx; return; }
      var last = merged[merged.length - 1];
      if (last && last.key === r.key) { last.endIdx = r.endIdx; return; }
      merged.push(Object.assign({}, r));
    });
    if (merged.length > 1 && merged[0].count < minRun) { merged[1].startIdx = merged[0].startIdx; merged.shift(); }
    return merged.map(function (m) { return { startIdx: m.startIdx, endIdx: m.endIdx, label: m.label }; });
  }

  // 換頁候選（像素，只用來決定「要在哪幾格問看圖模型」，不決定分頁）：相鄰兩格的區塊差（4×4 區塊平均，
  // 只比兩邊都看得到的區塊）。取分位數門檻（不寫死：依這支影片自己的變化分佈），局部最大值才算候選，候選之間至少相隔 minGap 格。
  // 寬鬆：寧可多問，也不漏掉換頁點。回傳影格序號（升冪）。
  function candidateCuts(frames, opts) {
    var o = opts || {}, B = 4, BW = 30, BH = 42, NB = BW * BH, Q = o.quantile == null ? 0.85 : o.quantile, minGap = o.minGap || 4;
    var feats = frames.map(function (f) {
      var a = analyzeFrame(f.gray, f.w, f.h, {});
      var m = new Float32Array(NB), v = new Uint8Array(NB);
      if (a.ok) for (var by = 0; by < BH; by++) for (var bx = 0; bx < BW; bx++) {
        var s = 0, c = 0;
        for (var y = 0; y < B; y++) for (var x = 0; x < B; x++) { var k = (by * B + y) * 120 + bx * B + x; if (a.visible[k]) { s += a.gray[k]; c++; } }
        if (c >= B * B * 0.75) { m[by * BW + bx] = s / c; v[by * BW + bx] = 1; }
      }
      return { ok: a.ok, m: m, v: v };
    });
    var ch = new Array(frames.length).fill(-1);
    for (var q = 1; q < frames.length; q++) {
      var A = feats[q - 1], Bf = feats[q];
      if (!A.ok || !Bf.ok) continue;
      var both = 0, diff = 0;
      for (var k2 = 0; k2 < NB; k2++) { if (!A.v[k2] || !Bf.v[k2]) continue; both++; if (Math.abs(A.m[k2] - Bf.m[k2]) > 30) diff++; }
      if (both >= NB * 0.2) ch[q] = diff / both;
    }
    var vals = ch.filter(function (x) { return x >= 0; }).sort(function (a, b) { return a - b; });
    if (!vals.length) return [];
    var thr = vals[Math.min(vals.length - 1, Math.floor(Q * (vals.length - 1)))];
    var floor = o.floor == null ? 0.03 : o.floor; // 幾乎沒變的格（全部相同）不是候選
    var out = [];
    for (var q2 = 1; q2 < frames.length; q2++) {
      var v2 = ch[q2];
      if (v2 < 0 || v2 < thr || v2 < floor) continue;
      var isMax = true;
      for (var d = -2; d <= 2; d++) { var r = ch[q2 + d]; if (d && r !== undefined && r > v2) { isMax = false; break; } }
      if (isMax && (!out.length || q2 - out[out.length - 1] >= minGap)) out.push(q2);
    }
    return out;
  }

  return {
    medianOf: medianOf, groupByLabels: groupByLabels, candidateCuts: candidateCuts,
    DEF: DEF, brightMask: brightMask, largestComponent: largestComponent, quadOf: quadOf, warpQuad: warpQuad, subtitleBand: subtitleBand,
    analyzeFrame: analyzeFrame, dilate: dilate, mismatch: mismatch, segmentFrames: segmentFrames
  };
});
