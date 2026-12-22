'use strict';
/* blit_bench.js — 純 JS 函式的同條件微基準（參考 vs 改寫）。
 * 執行：node blit_bench.js > 輸出檔（標準輸出請重導向到檔案）。
 * 只量本機 node 上的純函式，不是遊戲實測、不是 guest 實測、不是真 GPU。 */
const B = require('./blit_idiom.js');

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const r = rng(9);
const W = 640, H = 480, SW = 64, SH = 64;
const src = new Uint8Array(SW * SH); for (let i = 0; i < src.length; i++) src[i] = r() < 0.4 ? 0 : Math.floor(r() * 256);
const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
const T = B.buildPairTable(R);
const dst = new Uint8Array(W * H);

function timeRuns(label, fn, reps, iters) {
  const t = [];
  for (let k = 0; k < reps; k++) {
    const s = process.hrtime.bigint();
    for (let i = 0; i < iters; i++) fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6 / iters);
  }
  t.sort((a, b) => a - b);
  const med = t[Math.floor(t.length / 2)], p90 = t[Math.floor(t.length * 0.9)];
  console.log(label + ' median=' + med.toFixed(4) + 'ms p90=' + p90.toFixed(4) + 'ms (reps=' + reps + ', iters=' + iters + ')');
  return med;
}

// 同一幀內 64x64 sprite 貼 46 次（對應 §2.614 P3 的貼圖數量量級，僅為函式負載）
function frameWith(mode, fast) {
  for (let s = 0; s < 46; s++) {
    B.blitRect({ dst, W, H, x: (s * 13) % 600, y: (s * 7) % 400, w: SW, h: SH,
      strideDst: W, strideSrc: SW, src, key: 0, R, T, mode, fast, sx: 0, sy: 0 });
  }
}

console.log('# blit_bench 純 JS 微基準（本機 node，非遊戲、非 guest、非真 GPU）');
for (const mode of ['key', 'remap', 'keyRemap']) {
  const ref = timeRuns(mode + ' 參考(逐像素)', () => frameWith(mode, false), 15, 20);
  const fast = timeRuns(mode + ' 改寫(整字)  ', () => frameWith(mode, true), 15, 20);
  console.log(mode + ' 比值（改寫/參考）=' + (fast / ref).toFixed(3));
}
