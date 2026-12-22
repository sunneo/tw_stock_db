'use strict';
/*
 * blit_idiom.js — 逐次貼圖（blit）樣式的改寫（純函式，無相依）。
 *
 * P3 透明 sprite：來源索引等於透明鍵的像素不寫入目的；以 4 位元組整字平行（SWAR）判斷。
 * P4 調色盤重映射：每個像素索引經 R 表映射；以 16 位元「成對查表」T（65536 項）一次換兩個像素。
 * P5 透明＋重映射：先以來源索引判透明，再以成對表重映射，兩者以整字遮罩合併。
 *
 * 參考實作（逐像素）與改寫（整字）必須在差分測試中位元全等。
 * 只認通用形狀：不含任何遊戲位址、函式名或資料常數。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaBlitIdiom = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // 4 位元組（小端）組成的 u32；超出陣列時以 0 補（僅用於尾端，呼叫端已保證長度）。
  function rd4(a, i) { return (a[i] | (a[i + 1] << 8) | (a[i + 2] << 16) | (a[i + 3] << 24)) >>> 0; }
  function wr4(a, i, w) { a[i] = w & 255; a[i + 1] = (w >>> 8) & 255; a[i + 2] = (w >>> 16) & 255; a[i + 3] = (w >>> 24) & 255; }

  // 逐位元組相等遮罩：回 0xFF 於「不等於 key 的位元組」、0x00 於等於者。
  // 精確的零位元組偵測（無跨位元組進位）：t = ((x&0x7F)+0x7F)|x，zero 位元組的高位為 0。
  function opaqueMask(w, key) {
    var x = (w ^ Math.imul(key & 255, 0x01010101)) >>> 0;
    var t = (((x & 0x7f7f7f7f) + 0x7f7f7f7f) | x) >>> 0;
    var zeroHigh = (~(t | 0x7f7f7f7f)) >>> 0;     // 0x80 於每個零位元組
    var opaque = (~zeroHigh) & 0x80808080;         // 0x80 於每個非零（不透明）位元組
    return ((opaque >>> 7) * 255) >>> 0;           // 0x01→0xFF，各 lane 獨立、無進位
  }

  // 逐像素參考：dst[i] = src[i] （src[i] !== key）。
  function blitKeyRef(dst, di, src, si, n, key) {
    for (var i = 0; i < n; i++) { var s = src[si + i]; if (s !== key) dst[di + i] = s; }
  }

  // 整字平行改寫（P3）。尾端不足 4 的部分退回逐像素，保證與參考一致。
  function blitKeySwar(dst, di, src, si, n, key) {
    var i = 0;
    for (; i + 4 <= n; i += 4) {
      var s = rd4(src, si + i), m = opaqueMask(s, key), d = rd4(dst, di + i);
      wr4(dst, di + i, ((d & ~m) | (s & m)) >>> 0);
    }
    for (; i < n; i++) { var v = src[si + i]; if (v !== key) dst[di + i] = v; }
  }

  // 調色盤表 R（長 256）→ 成對表 T（長 65536）。T[p] = R[lo] | R[hi]<<8，p = lo | hi<<8。
  function buildPairTable(R) {
    var T = new Uint16Array(65536);
    for (var p = 0; p < 65536; p++) T[p] = R[p & 255] | (R[p >>> 8] << 8);
    return T;
  }

  // 逐像素參考重映射（P4 參考）：dst[i] = R[src[i]]。
  function remapRef(dst, di, src, si, n, R) {
    for (var i = 0; i < n; i++) dst[di + i] = R[src[si + i]];
  }

  // P4 改寫：一次處理 4 位元組，兩次成對查表。
  function remapPair(dst, di, src, si, n, T) {
    var i = 0;
    for (; i + 4 <= n; i += 4) {
      var s = rd4(src, si + i);
      var r = (T[s & 0xffff] | (T[s >>> 16] << 16)) >>> 0;
      wr4(dst, di + i, r);
    }
    for (; i < n; i++) dst[di + i] = T[src[si + i]] & 255; // 單一位元組：T 的低位即 R[lo]
  }

  // P5 參考：透明判定用來源索引，非透明者寫入 R[src]。
  function transRemapRef(dst, di, src, si, n, key, R) {
    for (var i = 0; i < n; i++) { var s = src[si + i]; if (s !== key) dst[di + i] = R[s]; }
  }

  // P5 改寫：整字透明遮罩 ＋ 成對表重映射，以遮罩合併。
  function transRemapPair(dst, di, src, si, n, key, T, R) {
    var i = 0;
    for (; i + 4 <= n; i += 4) {
      var s = rd4(src, si + i), m = opaqueMask(s, key), d = rd4(dst, di + i);
      var r = (T[s & 0xffff] | (T[s >>> 16] << 16)) >>> 0;
      wr4(dst, di + i, ((d & ~m) | (r & m)) >>> 0);
    }
    for (; i < n; i++) { var v = src[si + i]; if (v !== key) dst[di + i] = R[v]; }
  }

  // 剪裁一次算清：回傳 {dx,dy,sx,sy,w,h} 或 null（完全在外）。
  // 目的矩形 (x,y,w,h) 與目的表面 (W,H) 相交；來源座標同步位移。
  function clipRect(W, H, x, y, w, h, sx0, sy0) {
    var x0 = Math.max(0, x), y0 = Math.max(0, y);
    var x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
    if (x1 <= x0 || y1 <= y0) return null;
    return { dx: x0, dy: y0, sx: sx0 + (x0 - x), sy: sy0 + (y0 - y), w: x1 - x0, h: y1 - y0 };
  }

  // 矩形 blit：mode ∈ 'key' | 'remap' | 'keyRemap'。strideDst / strideSrc 為列跨距（位元組）。
  // R：256 表（remap 模式用）；key：透明鍵；fast：true 用改寫、false 用參考。
  function blitRect(opts) {
    var dst = opts.dst, src = opts.src, mode = opts.mode, fast = opts.fast !== false;
    var c = clipRect(opts.W, opts.H, opts.x, opts.y, opts.w, opts.h, opts.sx || 0, opts.sy || 0);
    if (!c) return;
    var T = (mode !== 'key') ? (opts.T || buildPairTable(opts.R)) : null;
    for (var r = 0; r < c.h; r++) {
      var di = (c.dy + r) * opts.strideDst + c.dx;
      var si = (c.sy + r) * opts.strideSrc + c.sx;
      if (mode === 'key') {
        if (fast) blitKeySwar(dst, di, src, si, c.w, opts.key); else blitKeyRef(dst, di, src, si, c.w, opts.key);
      } else if (mode === 'remap') {
        if (fast) remapPair(dst, di, src, si, c.w, T); else remapRef(dst, di, src, si, c.w, opts.R);
      } else {
        if (fast) transRemapPair(dst, di, src, si, c.w, opts.key, T, opts.R); else transRemapRef(dst, di, src, si, c.w, opts.key, opts.R);
      }
    }
  }

  return { opaqueMask: opaqueMask, blitKeyRef: blitKeyRef, blitKeySwar: blitKeySwar,
    buildPairTable: buildPairTable, remapRef: remapRef, remapPair: remapPair,
    transRemapRef: transRemapRef, transRemapPair: transRemapPair, clipRect: clipRect, blitRect: blitRect };
});
