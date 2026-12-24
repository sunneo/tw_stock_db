'use strict';
/* Electron 畫面端：直接呈現的重播。清畫面／清深度在顯示卡上做，客體寫緩衝前才讀回，每格結束貼到畫布。
 * 兩種跑法：compare＝同時用軟體畫，每格比對「畫布上實際貼出的影像」與軟體畫面；time＝只跑顯示卡路徑量時間。 */
const path = require('path');
const raster = require('../../raster_host.js');
const { createRenderer } = require('../../raster_webgl.js');
const { records, Space } = require('./replay_core.js');
const png = require('../gui_png.js');

const pct = (a, q) => (a.length ? +a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(2) : 0);
const dist = (a) => ({ median: pct(a, 0.5), p90: pct(a, 0.9), mean: a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : 0 });
const uniform = (data, unit) => { for (let i = unit; i < data.length; i++) if (data[i] !== data[i - unit]) return false; return true; };

/* 先把整份錄製讀進記憶體（解壓縮不計時），並把每筆分類成重播動作 */
function load(file) {
  const ops = [], info = new Map();
  for (const { head, data } of records(file)) {
    if (head.k === 'draw') { info.set(head.p[0], { w: head.p[42], h: head.h, pitch: head.p[1], bpp: head.p[2] }); if (head.p[3]) info.set(head.p[3], { w: head.p[42], h: head.h }); }
    ops.push({ head, data });
  }
  for (const o of ops) {
    const h = o.head, s = info.get(h.id);
    if (h.k === 'z' && s && uniform(o.data, 4)) { o.act = 'clearZ'; o.value = o.data.readFloatLE(0); o.s = s; }
    else if (h.k === 'fb' && s && h.rows === s.h && uniform(o.data, s.bpp >>> 3)) { o.act = 'clearC'; o.value = s.bpp === 16 ? o.data.readUInt16LE(0) : o.data.readUInt32LE(0); o.s = s; }
    else o.act = h.k;
  }
  return ops;
}

async function run(opt) {
  const ops = load(opt.file);
  if (opt.control) for (const o of ops) if (o.act === 'clearC' || o.act === 'clearZ') o.ctl = true;   // 對照：清除當成客體寫入（先讀回再上傳）
  const sw = new Space(), hw = new Space();
  if (opt.compare) raster.useKernel(sw.memory);
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480; document.body.style.margin = '0'; document.body.appendChild(canvas);
  const gr = createRenderer({ canvas, mode: 'lazy', host: raster, fast: opt.fast, noMerge: opt.noMerge });
  if (!gr) throw new Error('沒有 WebGL2');
  const gl = gr.gl, one = new Uint8Array(4);
  const R = { renderer: gr.stats.renderer, fast: gr.stats.fast, frames: 0, rejected: 0, comparedPx: 0, diffPx: 0, bigDiffPx: 0, maxDiff: 0, worstFrame: null, triggers: {} };
  const frameMs = [], reads = [];
  let pending = null, pngs = 0, shot = null, last = performance.now(), nReads = 0;
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
  const flush = (what, why) => { const n = gr.stats.colorReads + gr.stats.zReads; gr.flush(hw.buffer, 0, what); const d = gr.stats.colorReads + gr.stats.zReads - n; nReads += d; if (d) R.triggers[why] = (R.triggers[why] || 0) + d; };
  function compare(f) {
    shot = shot || new Uint8Array(f.w * f.h * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, f.w, f.h, gl.RGBA, gl.UNSIGNED_BYTE, shot);
    const a = sw.surface('fb', f.id, f.pitch).addr, n = f.w * f.h;
    let diff = 0, big = 0, max = 0; const A = new Uint8Array(n * 4), B = new Uint8Array(n * 4), D = new Uint8Array(n * 4);
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const o = a + y * f.pitch + x * (f.bpp >>> 3), g = ((f.h - 1 - y) * f.w + x) * 4, t = (y * f.w + x) * 4;
      let p;
      if (f.bpp === 16) { const v = sw.u8[o] | (sw.u8[o + 1] << 8); p = [(v >> 11) * 255 / 31 | 0, ((v >> 5) & 63) * 255 / 63 | 0, (v & 31) * 255 / 31 | 0]; }
      else p = [sw.u8[o + 2], sw.u8[o + 1], sw.u8[o]];
      const q = [shot[g], shot[g + 1], shot[g + 2]];
      let d = 0; for (let k = 0; k < 3; k++) { const e = Math.abs(p[k] - q[k]); if (e > d) d = e; A[t + 2 - k] = p[k]; B[t + 2 - k] = q[k]; D[t + 2 - k] = Math.min(255, e * 8); }
      A[t + 3] = B[t + 3] = D[t + 3] = 255;
      if (d > 2) { diff++; if (d > 16) big++; if (d > max) max = d; }   // 2 以內＝565 放大成 8 位元的捨入
    }
    R.comparedPx += n; R.diffPx += diff; R.bigDiffPx += big; if (max > R.maxDiff) R.maxDiff = max;
    const frac = big / n;
    if (!R.worstFrame || frac > R.worstFrame.frac) R.worstFrame = { frame: R.frames, frac: +frac.toFixed(5), diffFrac: +(diff / n).toFixed(5), max };
    if (opt.dump && pngs < opt.maxPng && (R.frames % opt.every === 0 || frac > 0.01)) {
      pngs++; const base = path.join(opt.dump, 'd' + String(R.frames).padStart(5, '0'));
      for (const [tag, bits] of [['_sw', A], ['_gl', B], ['_diff', D]]) png.save(base + tag + '.png', { sw: f.w, sh: f.h, bits }, 1);
    }
  }
  async function endFrame() {
    if (!pending) return;
    if (!gr.presentSurface(hw.buffer, 0, hw.surface('fb', pending.id, pending.pitch).addr)) throw new Error('呈現失敗');
    if (opt.compare) compare(pending);
    else {
      if (opt.wait) sync();
      if (opt.pace === 'raf') await new Promise((r) => requestAnimationFrame(r));
      else if (opt.pace === 'yield') await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
      const t = performance.now(); frameMs.push(t - last); last = t;
    }
    reads.push(nReads); nReads = 0; R.frames++; pending = null;
  }
  for (let loop = 0; loop < (opt.compare ? 1 : opt.loops); loop++) {
    for (const o of ops) {
      const { head, data } = o;
      if (head.k === 'draw') {
        if (opt.compare) { const a = sw.place(head, data); if (a.batch) raster.batch(sw.buffer, 0, a.ptr); else raster.draw(sw.buffer, 0, a.ptr); }
        const b = hw.place(head, data);
        const d = raster.collect(hw.buffer, 0, b.ptr, !b.batch);
        if (d && gr.draw(hw.buffer, 0, b.ptr, d, !b.batch) === null) { R.rejected++; flush(undefined, '不支援的繪圖'); if (b.batch) raster.batch(hw.buffer, 0, b.ptr); else raster.draw(hw.buffer, 0, b.ptr); }
        pending = { id: head.p[0], pitch: head.p[1], bpp: head.p[2], w: head.p[42], h: head.h };
        continue;
      }
      if (head.k === 'tex') { if (!hw.tex.has(head.h)) { if (opt.compare) sw.apply(head, data); hw.apply(head, data); } continue; }
      if (head.k === 'burst') { await endFrame(); continue; }
      if (o.act === 'clearC') await endFrame();
      if (o.act === 'clearC' && !o.ctl) {
        if (opt.compare) sw.apply(head, data);
        const s = hw.surface('fb', head.id, head.row);
        if (!gr.clearColor(hw.buffer, 0, s.addr, o.s.w, o.s.h, head.row, o.s.bpp, o.value)) throw new Error('清畫面失敗');
        continue;
      }
      if (o.act === 'clearZ' && !o.ctl) {
        if (opt.compare) sw.apply(head, data);
        const s = hw.surface('z', head.id, head.row);
        if (!gr.clearDepth(hw.buffer, 0, s.addr, o.s.w, o.s.h, o.value)) throw new Error('清深度失敗');
        continue;
      }
      /* 客體自己寫緩衝：真實接法是先敲門讀回 */
      flush(head.k === 'fb' ? 'color' : undefined, head.full ? '錄製分段的整張重設' : '客體寫' + (head.k === 'fb' ? '畫面 ' : '深度 ') + head.rows + ' 列');
      if (opt.compare) sw.apply(head, data);
      hw.apply(head, data);
    }
    await endFrame();
  }
  sync();
  if (!opt.compare) { R.frameMs = dist(frameMs.slice(5)); delete R.comparedPx; delete R.diffPx; delete R.bigDiffPx; delete R.maxDiff; delete R.worstFrame; }
  R.readbacksPerFrame = dist(reads);
  const s = gr.stats; R.gl = { draws: s.draws, colorReads: s.colorReads, zReads: s.zReads, colorUploads: s.colorUploads, zUploads: s.zUploads, uploadRows: s.uploadRows, readRows: s.readRows, submits: s.submits, colorClears: s.colorClears, zClears: s.zClears, presents: s.presents, rejected: s.rejected, errors: s.errors, glError: gl.getError() };
  return R;
}
module.exports = { run };
