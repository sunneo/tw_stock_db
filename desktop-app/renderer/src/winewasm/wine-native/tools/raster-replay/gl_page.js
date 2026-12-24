'use strict';
/* Electron 畫面端：同一份錄製同時用軟體與 WebGL2 重播，逐格比對、量時間、存差異圖。由 gl_main.js 載入。 */
const fs = require('fs'), path = require('path');
const raster = require('../../raster_host.js');
const { createRenderer } = require('../../raster_webgl.js');
const { records, Space } = require('./replay_core.js');
const png = require('../gui_png.js');

const pct = (a, q) => (a.length ? +a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(2) : 0);
const rgb = (u8, addr, bpp, i) => {
  if (bpp === 16) { const v = u8[addr + i * 2] | (u8[addr + i * 2 + 1] << 8); return [(v >> 11) * 255 / 31 | 0, ((v >> 5) & 63) * 255 / 63 | 0, (v & 31) * 255 / 31 | 0]; }
  return [u8[addr + i * 4 + 2], u8[addr + i * 4 + 1], u8[addr + i * 4]];
};

async function run(opt) {
  const sw = new Space(), hw = new Space();
  raster.useKernel(sw.memory);
  const gr = createRenderer({ canvas: document.createElement('canvas'), mode: opt.mode, host: raster, splitWait: !!opt.splitWait, fast: opt.fast });
  if (!gr) throw new Error('沒有 WebGL2');
  const R = { renderer: gr.stats.renderer, mode: opt.mode, kernel: !!raster.stats.kernel, draws: 0, frames: 0, rejected: 0, comparedPx: 0, diffPx: 0, bigDiffPx: 0, maxDiff: 0, worstFrame: null, byState: {} };
  const swMs = [], glMs = [], upMs = [], drMs = [], rdMs = [], wtMs = [], readsPerFrame = [], drawsPerFrame = [];
  let f = null, pngs = 0, tm = null;
  const endTiming = () => {
    if (!tm) return;
    const s = snap();
    swMs.push(tm.sw); glMs.push(tm.gl); upMs.push(s.up - tm.s.up); drMs.push(s.dr - tm.s.dr); rdMs.push(s.rd - tm.s.rd); wtMs.push(s.wt - tm.s.wt); readsPerFrame.push(s.n - tm.s.n); drawsPerFrame.push(tm.draws); tm = null;
  };
  const bufs = () => hw.buffer;
  const snap = () => ({ up: gr.stats.uploadMs, dr: gr.stats.drawMs, rd: gr.stats.readMs, wt: gr.stats.waitMs || 0, n: gr.stats.colorReads + gr.stats.zReads });
  function endFrame() {
    if (!f) return;
    let t = performance.now(); gr.flush(bufs(), 0, 'color'); if (tm) tm.gl += performance.now() - t;
    for (const [key, t2] of f.targets) {
      const a = sw.surface('fb', t2.id, t2.row), b = hw.surface('fb', t2.id, t2.row), n = t2.w * t2.h;
      let diff = 0, big = 0, max = 0;
      for (let y = 0; y < t2.h; y++) for (let x = 0; x < t2.w; x++) {
        const i = y * (t2.row / (t2.bpp >> 3)) + x;
        const p = rgb(sw.u8, a.addr, t2.bpp, i), q = rgb(hw.u8, b.addr, t2.bpp, i);
        const d = Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]));
        if (d) { diff++; if (d > 16) big++; if (d > max) max = d; }
      }
      R.comparedPx += n; R.diffPx += diff; R.bigDiffPx += big; if (max > R.maxDiff) R.maxDiff = max;
      const frac = big / n;
      if (!R.worstFrame || frac > R.worstFrame.frac) R.worstFrame = { frame: R.frames, frac: +frac.toFixed(5), diffFrac: +(diff / n).toFixed(5), max };
      const want = opt.dump && (R.frames % opt.every === 0 || (frac > 0.01 && pngs < opt.maxPng));
      if (want && pngs < opt.maxPng) {
        pngs++;
        const img = (get) => { const bits = new Uint8Array(n * 4); for (let y = 0, o = 0; y < t2.h; y++) for (let x = 0; x < t2.w; x++, o += 4) { const c = get(y * (t2.row / (t2.bpp >> 3)) + x); bits[o] = c[2]; bits[o + 1] = c[1]; bits[o + 2] = c[0]; bits[o + 3] = 255; } return { sw: t2.w, sh: t2.h, bits }; };
        const base = path.join(opt.dump, 'f' + String(R.frames).padStart(5, '0') + '_' + key);
        png.save(base + '_sw.png', img((i) => rgb(sw.u8, a.addr, t2.bpp, i)), 1);
        png.save(base + '_gl.png', img((i) => rgb(hw.u8, b.addr, t2.bpp, i)), 1);
        png.save(base + '_diff.png', img((i) => { const p = rgb(sw.u8, a.addr, t2.bpp, i), q = rgb(hw.u8, b.addr, t2.bpp, i); return [0, 1, 2].map((k) => Math.min(255, Math.abs(p[k] - q[k]) * 8)); }), 1);
      }
    }
    R.frames++; f = null;
  }
  for (const { head, data } of records(opt.file)) {
    if (head.k !== 'draw') {
      const boundary = head.k === 'burst' || ((head.k === 'z' || head.k === 'fb') && !head.full && head.rows > 200);   // 整張改寫＝換格
      if (boundary) endFrame();   // 比對段：整張改寫前先比一次
      if (head.k === 'burst' || (head.k === 'z' && !head.full && head.rows > 200)) endTiming();   // 計時的一格：深度清除或新的一段
      if (head.k === 'tex') { sw.apply(head, data); hw.apply(head, data); continue; }
      if (head.k === 'burst') continue;
      /* 客體寫緩衝＝遊戲 Lock／Blt／Clear：真實接法要先敲門讓顯示卡讀回 */
      const t = performance.now(); gr.flush(bufs(), 0, head.k === 'fb' ? 'color' : undefined); if (tm) tm.gl += performance.now() - t;
      sw.apply(head, data); hw.apply(head, data); continue;
    }
    if (opt.maxFrames && R.frames >= opt.maxFrames) break;
    const a = sw.place(head, data), b = hw.place(head, data);
    if (!f) f = { targets: new Map() };
    if (!tm) tm = { sw: 0, gl: 0, s: snap(), draws: 0 };
    let t = performance.now();
    if (a.batch) raster.batch(sw.buffer, 0, a.ptr); else raster.draw(sw.buffer, 0, a.ptr);
    tm.sw += performance.now() - t;
    t = performance.now();
    const d = raster.collect(hw.buffer, 0, b.ptr, !b.batch);
    if (d && gr.draw(hw.buffer, 0, b.ptr, d, !b.batch) === null) { R.rejected++; gr.flush(hw.buffer, 0); if (b.batch) raster.batch(hw.buffer, 0, b.ptr); else raster.draw(hw.buffer, 0, b.ptr); }
    tm.gl += performance.now() - t;
    const p = b.p, id = head.p[0];
    f.targets.set(id.toString(16), { id, row: p[1], bpp: p[2], w: p[42], h: head.h }); tm.draws++;
    R.draws++;
    if (opt.perDraw) {
      gr.flush(hw.buffer, 0);
      const x = sw.surface('fb', id, p[1]), y = hw.surface('fb', id, p[1]);
      let big = 0, any = 0;
      for (let row = 0; row < head.h; row++) for (let col = 0; col < p[42]; col++) { const i = row * (p[1] / (p[2] >> 3)) + col; const m = rgb(sw.u8, x.addr, p[2], i), n2 = rgb(hw.u8, y.addr, p[2], i); const dm = Math.max(Math.abs(m[0] - n2[0]), Math.abs(m[1] - n2[1]), Math.abs(m[2] - n2[2])); if (dm > 16) big++; if (dm) any++; }
      const key = `kind${p[8]} lin${p[13]} usetex${p[14]} amode${p[15]} blend${p[16]} atest${p[17]} z${p[3] ? p[4] : 0} bpp${p[2]}`;
      const s = R.byState[key] || (R.byState[key] = { draws: 0, px: 0, big: 0, any: 0 });
      s.draws++; s.px += head.px; s.big += big; s.any += any;
      hw.u8.set(sw.u8.subarray(x.addr, x.addr + x.row * head.h), y.addr);   // 每次比完對齊，差異不累積
      if (p[3]) { const za = sw.surface('z', head.p[3], p[42] * 4), zb = hw.surface('z', head.p[3], p[42] * 4); hw.u8.set(sw.u8.subarray(za.addr, za.addr + za.row * head.h), zb.addr); }
    }
  }
  endFrame(); endTiming();
  const dist = (a) => ({ median: pct(a, 0.5), p90: pct(a, 0.9), mean: a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : 0 });
  R.frameMs = { software: dist(swMs), webgl: dist(glMs), upload: dist(upMs), submit: dist(drMs), readback: dist(rdMs), gpuWait: dist(wtMs) };
  R.perFrame = { draws: dist(drawsPerFrame), readbacks: dist(readsPerFrame) };
  R.gl = gr.stats;
  if (opt.perDraw) { const t = [0, 0, 0]; const bm = {}; for (const [k, v] of Object.entries(R.byState)) { const bl = k.match(/blend(\d) .*bpp(\d+)/); const key = 'blend' + bl[1] + ' bpp' + bl[2]; const m = bm[key] || (bm[key] = [0, 0, 0]); m[0] += v.px; m[1] += v.any; m[2] += v.big; } R.byBlend = bm; R.byState = Object.entries(R.byState).map(([k, v]) => [k, v.draws, v.px, v.any, v.big]).sort((a, b) => b[3] / (b[2] || 1) - a[3] / (a[2] || 1)).slice(0, 6); }
  else delete R.byState;
  return R;
}
module.exports = { run };
