// video_report_layout_core.js — 影片報告「滿版」版面的純函式（空白文字帶偵測、cover 裁切、文字框位置）。
// 與 renderer/video-report/build_report.py 的同名函式一致（同一組常數、同一套比較順序）；兩邊共用黃金測資
// scripts/video-report/fullbleed_golden.json，改任一邊的數字或規則都要同時改另一邊並重跑兩邊的測試。
// 無 DOM、無 I/O：灰階矩陣（二維陣列，0–255）由呼叫端準備（瀏覽器端用 canvas 取像素，Python 端用 PIL）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReportLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GRID_COLS = 16;
  var GRID_ROWS = 9;
  var BAND_ROWS = [4, 3];        // 候選帶高（格數）
  var DEFAULT_BAND_ROWS = 4;     // 找不到空白區域時的下方預設帶
  var CAPTION_EDGE_MAX = 12.0;   // 平均邊緣強度上限（超過 = 忙，不能放字）
  var SLIDE_W_IN = 13.333;
  var SLIDE_H_IN = 7.5;
  var FB_MARGIN_IN = 0.4;
  var FB_PAD_IN = 0.15;
  var FB_INSET_LR_IN = 0.15;
  var FB_INSET_TB_IN = 0.08;
  var FB_TITLE_PT = 14;
  var LINE_SPACING = 1.15;

  // 每格平均邊緣強度：右邊與下方像素差的絕對值和（與 Python edge_density 同式）
  function edgeDensity(gray, cols, rows) {
    cols = cols || GRID_COLS; rows = rows || GRID_ROWS;
    var H = gray.length, W = H ? gray[0].length : 0, sums = [], cnts = [], r, c, y, x;
    for (r = 0; r < rows; r++) { sums.push(new Array(cols).fill(0)); cnts.push(new Array(cols).fill(0)); }
    for (y = 0; y < H; y++) {
      var row = gray[y], gy = Math.min(rows - 1, Math.floor(y * rows / H));
      for (x = 0; x < W; x++) {
        var dx = x + 1 < W ? Math.abs(row[x + 1] - row[x]) : 0;
        var dy = y + 1 < H ? Math.abs(gray[y + 1][x] - row[x]) : 0;
        var gx = Math.min(cols - 1, Math.floor(x * cols / W));
        sums[gy][gx] += dx + dy; cnts[gy][gx] += 1;
      }
    }
    var out = [];
    for (r = 0; r < rows; r++) {
      var line = [];
      for (c = 0; c < cols; c++) line.push(cnts[r][c] ? sums[r][c] / cnts[r][c] : 0);
      out.push(line);
    }
    return out;
  }

  // 空白文字帶（與 Python choose_caption_band 同規則）：
  // auto：全寬候選帶（高 4 或 3 格）中平均強度 ≤ edgeMax 的；優先序 下方 > 上方 > 其他，同區取強度低、再取較高的帶；
  //       都不合格 → 下方預設帶（zone 'fallback'）。bottom：直接下方預設帶。
  function chooseCaptionBand(density, caption, edgeMax) {
    var rows = density.length, lim = edgeMax == null ? CAPTION_EDGE_MAX : edgeMax;
    if (!rows) return { r0: 0, r1: 0, zone: 'fallback', score: null };
    var fallback = { r0: rows - DEFAULT_BAND_ROWS, r1: rows, zone: 'fallback', score: null };
    if (caption === 'bottom') return { r0: fallback.r0, r1: fallback.r1, zone: 'bottom', score: null };
    var best = null, bestKey = null;
    BAND_ROWS.forEach(function (h) {
      for (var r0 = 0; r0 <= rows - h; r0++) {
        var r1 = r0 + h, sum = 0, n = 0;
        for (var r = r0; r < r1; r++) for (var c = 0; c < density[r].length; c++) { sum += density[r][c]; n++; }
        var score = n ? sum / n : 0;
        if (score > lim) continue;
        var zone = r1 === rows ? 0 : (r0 === 0 ? 1 : 2);
        var key = [zone, score, -h, -r0];
        if (!bestKey || cmpKey(key, bestKey) < 0) {
          bestKey = key;
          best = { r0: r0, r1: r1, zone: ['bottom', 'top', 'other'][zone], score: Math.round(score * 1000) / 1000 };
        }
      }
    });
    return best || fallback;
  }
  function cmpKey(a, b) {
    for (var i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; }
    return 0;
  }

  // cover 裁切區塊（與 Python cover_crop_box 同式）：回傳 [left, top, right, bottom]（像素）
  function coverCropBox(w, h, ar) {
    if (w / h > ar) {
      var nw = Math.max(1, Math.round(h * ar)), left = Math.floor((w - nw) / 2);
      return [left, 0, left + nw, h];
    }
    var nh = Math.max(1, Math.round(w / ar)), top = Math.floor((h - nh) / 2);
    return [0, top, w, top + nh];
  }

  // 文字帶的位置（吋）：[x, y, w, h]
  function captionBoxInches(band) {
    var rowH = SLIDE_H_IN / GRID_ROWS;
    return [FB_MARGIN_IN, band.r0 * rowH + FB_PAD_IN, SLIDE_W_IN - 2 * FB_MARGIN_IN, (band.r1 - band.r0) * rowH - 2 * FB_PAD_IN];
  }

  // 文字框可放的寬高（pt）：扣內距與標題行
  function captionFitMetrics(band) {
    var b = captionBoxInches(band);
    return { widthPt: (b[2] - 2 * FB_INSET_LR_IN) * 72, heightPt: (b[3] - 2 * FB_INSET_TB_IN) * 72 - FB_TITLE_PT * 1.2 * LINE_SPACING };
  }

  return {
    GRID_COLS: GRID_COLS, GRID_ROWS: GRID_ROWS, BAND_ROWS: BAND_ROWS, DEFAULT_BAND_ROWS: DEFAULT_BAND_ROWS,
    CAPTION_EDGE_MAX: CAPTION_EDGE_MAX, edgeDensity: edgeDensity, chooseCaptionBand: chooseCaptionBand,
    coverCropBox: coverCropBox, captionBoxInches: captionBoxInches, captionFitMetrics: captionFitMetrics
  };
});
