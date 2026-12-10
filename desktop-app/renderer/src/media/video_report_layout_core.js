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

  // ───── 文字量估計與分頁（與 build_report.py text_units／block_height_pt／fit_size／split_pages 同式）─────
  var MAX_SIZE = 18, MIN_SIZE = 12;
  function textUnits(s) {
    var u = 0;
    Array.from(String(s)).forEach(function (ch) {
      if (/\s/.test(ch)) return;
      u += ch.codePointAt(0) < 0x2E80 ? 0.55 : 1.0;
    });
    return u;
  }
  function blockHeightPt(paras, size, widthPt) {
    var lineH = size * 1.2 * LINE_SPACING, perLine = Math.max(1, widthPt / size), lines = 0;
    paras.forEach(function (p) {
      var u = p ? textUnits(p) : 0.5;
      lines += Math.max(1, Math.ceil(u / perLine));
    });
    return lines * lineH;
  }
  function fitSize(paras, maxSize, minSize, heightPt, widthPt) {
    for (var size = maxSize; size >= minSize; size--) {
      if (blockHeightPt(paras, size, widthPt) <= heightPt) return size;
    }
    return null;
  }
  // 回傳 [[字級, 這一頁的文字], ...]（與 split_pages 相同：先逐段、超長段逐字切，每頁盡量塞滿）
  function splitPages(text, widthPt, heightPt, maxSize, minSize) {
    var mx = maxSize || MAX_SIZE, mn = minSize || MIN_SIZE;
    var paragraphs = String(text || '').trim().split(/\n+/).filter(Boolean);
    if (!paragraphs.length) paragraphs = [''];
    var pages = [], cur = [];
    paragraphs.forEach(function (para) {
      var pieces = [para];
      if (fitSize([para], mx, mn, heightPt, widthPt) === null) {
        pieces = [];
        var buf = '';
        Array.from(para).forEach(function (ch) {
          if (fitSize([buf + ch], mx, mn, heightPt, widthPt) === null) { pieces.push(buf); buf = ch; } else { buf += ch; }
        });
        if (buf) pieces.push(buf);
      }
      pieces.forEach(function (piece) {
        var trial = cur.concat([piece]);
        if (fitSize(trial, mx, mn, heightPt, widthPt) === null) { pages.push(cur); cur = [piece]; } else { cur = trial; }
      });
    });
    if (cur.length) pages.push(cur);
    return pages.map(function (pg) {
      var size = fitSize(pg, mx, mn, heightPt, widthPt) || mn;
      return [size, pg.join('\n')];
    });
  }

  // 瀏覽器端：JPEG／PNG 位元組 → w×h 灰階矩陣（與 PIL convert('L') 同一公式 R·299+G·587+B·114）。
  // 只在瀏覽器執行（需要 createImageBitmap 與 canvas）；純函式測試不會走到這裡。
  // fit：cover（中央裁切）或 contain（等比放進、四周黑邊）——與 build_report.py slide_gray 相同的「投影片樣子」
  async function grayGridFromBytes(bytes, w, h, fit) {
    var blob = new Blob([bytes]);
    var bmp = await createImageBitmap(blob);
    var cv = (typeof OffscreenCanvas === 'function') ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d');
    if (fit === 'contain') {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      var sc = Math.min(w / bmp.width, h / bmp.height), nw = Math.max(1, Math.round(bmp.width * sc)), nh = Math.max(1, Math.round(bmp.height * sc));
      ctx.drawImage(bmp, Math.floor((w - nw) / 2), Math.floor((h - nh) / 2), nw, nh);
    } else {
      var c = coverCropBox(bmp.width, bmp.height, w / h);
      ctx.drawImage(bmp, c[0], c[1], c[2] - c[0], c[3] - c[1], 0, 0, w, h);
    }
    var d = ctx.getImageData(0, 0, w, h).data, out = [];
    for (var y = 0; y < h; y++) {
      var row = [];
      for (var x = 0; x < w; x++) {
        var i = (y * w + x) * 4;
        row.push(Math.round((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000));
      }
      out.push(row);
    }
    if (bmp.close) bmp.close();
    return out;
  }

  return {
    GRID_COLS: GRID_COLS, GRID_ROWS: GRID_ROWS, BAND_ROWS: BAND_ROWS, DEFAULT_BAND_ROWS: DEFAULT_BAND_ROWS,
    CAPTION_EDGE_MAX: CAPTION_EDGE_MAX, SAMPLE_W: 160, SAMPLE_H: 90, LINE_SPACING: LINE_SPACING,
    edgeDensity: edgeDensity, chooseCaptionBand: chooseCaptionBand,
    coverCropBox: coverCropBox, captionBoxInches: captionBoxInches, captionFitMetrics: captionFitMetrics,
    textUnits: textUnits, blockHeightPt: blockHeightPt, fitSize: fitSize, splitPages: splitPages,
    grayGridFromBytes: grayGridFromBytes
  };
});
