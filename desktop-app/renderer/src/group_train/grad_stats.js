'use strict';
// G0 量測：梯度緩衝區（Float32Array）的分頁統計與 zlib 無失真壓縮。純 node、零相依。
//
// 零分頁：整頁的位元組全為 0（以 Uint32 視圖判定，所以 -0 不算零、NaN 不算零）。
// 壓縮：zlib level 1 與 6，兩種做法：
//   whole  ：整個緩衝區一次壓縮（上限參考值）
//   paged  ：每個分頁各自壓縮再加總（模擬「只送分頁、每頁獨立壓縮」的傳輸）
// 每次壓縮都會解壓並比對位元組，不一致就標 lossless=false。耗時只計壓縮本身。

const zlib = require('zlib');

function ns() { return process.hrtime.bigint(); }
function msSince(t0) { return Number(ns() - t0) / 1e6; }

// 回傳 { pageBytes, pages, zeroPages, zeroFrac }
function zeroPageStats(f32, pageBytes) {
  if (!(f32 instanceof Float32Array)) throw new Error('需要 Float32Array');
  if (pageBytes % 4 !== 0) throw new Error('分頁大小必須是 4 的倍數');
  const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
  const per = pageBytes / 4;
  const pages = Math.ceil(u32.length / per);
  let zero = 0;
  for (let p = 0; p < pages; p++) {
    const s = p * per, e = Math.min(u32.length, s + per);
    let z = true;
    for (let i = s; i < e; i++) if (u32[i] !== 0) { z = false; break; }
    if (z) zero++;
  }
  return { pageBytes, pages, zeroPages: zero, zeroFrac: pages ? zero / pages : 0 };
}

function bytesOf(f32) { return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength); }

// 整體壓縮
function wholeStats(f32, level) {
  const raw = bytesOf(f32);
  const t0 = ns();
  const comp = zlib.deflateSync(raw, { level });
  const ms = msSince(t0);
  const back = zlib.inflateSync(comp);
  return { level, rawBytes: raw.length, compBytes: comp.length, ratio: raw.length / comp.length, compMs: ms, lossless: back.equals(raw) };
}

// 分頁獨立壓縮（每頁 pageBytes），回傳總壓縮位元組與耗時
function pagedStats(f32, pageBytes, level) {
  const raw = bytesOf(f32);
  let compBytes = 0, compMs = 0, lossless = true;
  const parts = [];
  for (let s = 0; s < raw.length; s += pageBytes) {
    const page = raw.subarray(s, Math.min(raw.length, s + pageBytes));
    const t0 = ns();
    const c = zlib.deflateSync(page, { level });
    compMs += msSince(t0);
    compBytes += c.length;
    parts.push(c);
  }
  // 無失真：逐頁解壓比對
  let off = 0;
  for (let s = 0; s < raw.length; s += pageBytes) {
    const page = raw.subarray(s, Math.min(raw.length, s + pageBytes));
    const back = zlib.inflateSync(parts[off++]);
    if (!back.equals(page)) { lossless = false; break; }
  }
  return { pageBytes, level, rawBytes: raw.length, compBytes, ratio: raw.length / compBytes, compMs, lossless };
}

// 一次算完：給梯度 f32、分頁大小清單（預設 4 KB 與 64 KB）
function gradStats(f32, pageSizes = [4096, 65536]) {
  const out = { floats: f32.length, bytes: f32.byteLength, zero: [], whole: [], paged: [] };
  for (const pb of pageSizes) out.zero.push(zeroPageStats(f32, pb));
  for (const level of [1, 6]) out.whole.push(wholeStats(f32, level));
  for (const pb of pageSizes) for (const level of [1, 6]) out.paged.push(pagedStats(f32, pb, level));
  return out;
}

// 把多個梯度陣列依給定順序串成一個 Float32Array（傳輸格式是 f32）
function concatF32(arrays) {
  const n = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const a of arrays) { out.set(Float32Array.from(a), o); o += a.length; }
  return out;
}

// 變髒分頁比例：兩個權重緩衝區逐分頁比位元組，回傳有任何位元組不同的分頁比例
function changedPageFrac(a, b, pageBytes) {
  if (a.length !== b.length) throw new Error('長度不同');
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
  const per = pageBytes / 4;
  const pages = Math.ceil(ua.length / per);
  let changed = 0;
  for (let p = 0; p < pages; p++) {
    const s = p * per, e = Math.min(ua.length, s + per);
    for (let i = s; i < e; i++) if (ua[i] !== ub[i]) { changed++; break; }
  }
  return { pageBytes, pages, changedPages: changed, changedFrac: changed / pages };
}

module.exports = { zeroPageStats, wholeStats, pagedStats, gradStats, concatF32, changedPageFrac };
