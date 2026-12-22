'use strict';
/* blit_bench.js — 純 JS 函式的同條件微基準（參考 vs 改寫）。
 * 執行：node blit_bench.js > 輸出檔（標準輸出請重導向到檔案）。
 * 方法：5 次試驗；每次試驗內 15 次重複取中位數；報告各試驗中位數的中位數與範圍（最小～最大）。
 * 只量本機 node 上的純函式，不是遊戲實測、不是 guest 實測、不是真 GPU。 */
const B = require('./blit_idiom.js');

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const r = rng(9);
const W = 640, H = 480, SW = 64, SH = 64;
const src = new Uint8Array(SW * SH); for (let i = 0; i < src.length; i++) src[i] = r() < 0.4 ? 0 : Math.floor(r() * 256);
const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
const T = B.buildPairTable(R);
const dst = new Uint8Array(W * H);

function median(a) { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

// 一次計時：iters 次呼叫的平均毫秒
function timeOnce(fn, iters) {
  const s = process.hrtime.bigint();
  for (let i = 0; i < iters; i++) fn();
  return Number(process.hrtime.bigint() - s) / 1e6 / iters;
}

// 一個 frame：64x64 sprite 貼 46 次（函式負載，非遊戲實測）
function frameWith(mode, fast) {
  for (let s = 0; s < 46; s++) {
    B.blitRect({ dst, W, H, x: (s * 13) % 600, y: (s * 7) % 400, w: SW, h: SH,
      strideDst: W, strideSrc: SW, src, key: 0, R, T, mode, fast, sx: 0, sy: 0 });
  }
}

const TRIALS = 5, REPS = 15, ITERS = 20;
console.log('# blit_bench 純 JS 微基準（本機 node，非遊戲、非 guest、非真 GPU）');
console.log('# LITTLE_ENDIAN=' + B.LITTLE_ENDIAN + '，每筆＝64x64 sprite×46/幀，' + TRIALS + ' 次試驗×' + REPS + ' 重複×' + ITERS + ' 迭代');
for (const mode of ['key', 'remap', 'keyRemap']) {
  const refT = [], fastT = [];
  for (let t = 0; t < TRIALS; t++) {
    const rs = [], fs = [];
    for (let k = 0; k < REPS; k++) rs.push(timeOnce(() => frameWith(mode, false), ITERS));
    for (let k = 0; k < REPS; k++) fs.push(timeOnce(() => frameWith(mode, true), ITERS));
    refT.push(median(rs)); fastT.push(median(fs));
  }
  const rMed = median(refT), fMed = median(fastT);
  const rng2 = (a) => Math.min(...a).toFixed(4) + '～' + Math.max(...a).toFixed(4);
  const ratios = refT.map((v, i) => fastT[i] / v);
  console.log(mode + ' 參考(逐像素) 試驗中位數＝' + rMed.toFixed(4) + 'ms 範圍 ' + rng2(refT));
  console.log(mode + ' 改寫(整字)   試驗中位數＝' + fMed.toFixed(4) + 'ms 範圍 ' + rng2(fastT));
  console.log(mode + ' 比值（改寫/參考）中位數＝' + median(ratios).toFixed(3) + ' 範圍 ' + Math.min(...ratios).toFixed(3) + '～' + Math.max(...ratios).toFixed(3));
}
