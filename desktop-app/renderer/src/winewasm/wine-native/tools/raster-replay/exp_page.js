'use strict';
/* 對照實驗（Electron 畫面端）：同一份錄製只走顯示卡路徑，每個變體只改一個變因。
 * 「一格」＝深度清除或新的一段之間；計時只含 collect＋draw＋flush（不含套用客體寫入）。 */
const raster = require('../../raster_host.js');
const { createRenderer } = require('../../raster_webgl.js');
const { records, Space } = require('./replay_core.js');

const q = (a, p) => (a.length ? +a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2) : null);
const spin = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };
const nap = () => new Promise((r) => setTimeout(r, 0));

/* 變體：exp＝raster_webgl 的實驗開關；fast＝快速選項；syncs＝每格固定做幾次 1 像素同步（此時關掉原本的讀回）；
 * idleMs＝每次繪圖前 CPU 空轉（顯示卡閒置），模仿原量測穿插的軟體繪圖；present＝不讀回直接貼到畫布 */
const VARIANTS = {
  warmup: {},
  base: {},
  idle: { idleMs: 3.7 },
  scissor1: { exp: { scissor1: true } },
  trivial: { exp: { trivial: true } },
  readPx: { exp: { readMode: 'px' } },
  uploadOnly: { exp: { noDraw: true, readMode: 'px' } },
  syncOnly: { exp: { noDraw: true, noUpload: true, readMode: 'px' } },
  sync0: { exp: { readMode: 'none' }, syncs: 0 },
  sync1: { exp: { readMode: 'none' }, syncs: 1 },
  sync2: { exp: { readMode: 'none' }, syncs: 2 },
  sync4: { exp: { readMode: 'none' }, syncs: 4 },
  sync8: { exp: { readMode: 'none' }, syncs: 8 },
  fast: { fast: { spec: true, zpos: true, hwtex: true } },
  present: { exp: { readMode: 'none' }, present: true },
  presentFast: { exp: { readMode: 'none' }, present: true, fast: { spec: true, zpos: true, hwtex: true } },
  presentIdle: { exp: { readMode: 'none' }, present: true, idleMs: 3.7 },
  frameIdle: { frameIdleMs: 40 },
  baseLong: { repeat: 4 },
  presentLong: { exp: { readMode: 'none' }, present: true, repeat: 10 },
};

/* 把錄製切成格：[{ops:[{head,data}]}]（貼圖紀錄放在出現的那一格） */
function load(file) {
  const frames = []; let f = { ops: [], draws: 0 };
  for (const r of records(file)) {
    const h = r.head;
    if ((h.k === 'burst' || (h.k === 'z' && !h.full && h.rows > 200)) && f.draws) { frames.push(f); f = { ops: [], draws: 0 }; }
    if (h.k === 'burst') continue;
    if (h.k === 'draw') f.draws++;
    f.ops.push(r);
  }
  if (f.draws) frames.push(f);
  return frames;
}

async function one(frames, v, name) {
  const sp = new Space();
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480; document.body.appendChild(canvas);
  const exp = Object.assign({}, v.exp);
  const gr = createRenderer({ canvas, mode: 'lazy', host: raster, splitWait: !v.exp || !v.exp.readMode, exp, fast: v.fast });
  if (!gr) throw new Error('沒有 WebGL2');
  const gl = gr.gl, ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (ext) exp.timerExt = ext;
  const cpu = [], marks = []; let drawsTotal = 0;
  const wall0 = Date.now(), t0 = performance.now(); let idle = 0;
  const list = v.repeat ? [].concat(...Array(v.repeat).fill(frames)) : frames;
  for (const f of list) {
    let ms = 0, nth = 0;
    if (v.frameIdleMs) { const t = performance.now(); gl.flush(); spin(v.frameIdleMs); idle += performance.now() - t; }
    const every = v.syncs ? f.draws / v.syncs : 0; let next = every;
    for (const { head, data } of f.ops) {
      if (head.k !== 'draw') {
        if (head.k !== 'tex') { const t = performance.now(); gr.flush(sp.buffer, 0, head.k === 'fb' ? 'color' : undefined); ms += performance.now() - t; }
        sp.apply(head, data); continue;
      }
      const b = sp.place(head, data);
      if (v.idleMs) { const t = performance.now(); gl.flush(); spin(v.idleMs); idle += performance.now() - t; }
      const t = performance.now();
      const d = raster.collect(sp.buffer, 0, b.ptr, !b.batch);
      if (d) gr.draw(sp.buffer, 0, b.ptr, d, !b.batch);
      nth++; while (every && nth >= next - 1e-9) { gr.syncPx(); next += every; }
      ms += performance.now() - t; drawsTotal++;
    }
    const t = performance.now();
    if (v.present) gr.present();
    gl.flush();
    ms += performance.now() - t; cpu.push(ms); marks.push(gr.stats.queries ? gr.stats.queries.length : 0);
    if (cpu.length % 16 === 0 && !v.present) await nap();   // 讓訊息迴圈走一下
  }
  gr.finish();
  const total = performance.now() - t0 - idle;
  const wall1 = Date.now();
  const queries = (gr.stats.queries || []).slice(), ns = []; let disjoint = false;
  for (let tries = 0; queries.length && tries < 4000; tries++) {
    await nap();
    while (queries.length && gl.getQueryParameter(queries[0], gl.QUERY_RESULT_AVAILABLE)) ns.push(gl.getQueryParameter(queries.shift(), gl.QUERY_RESULT));
  }
  delete gr.stats.queries;
  const gpu = []; for (let i = 0, a = 0; i < marks.length && marks[i] <= ns.length; a = marks[i], i++) gpu.push(ns.slice(a, marks[i]).reduce((x, y) => x + y, 0) / 1e6);
  if (ext) disjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT);
  const s = gr.stats, n = list.length;
  const res = { name, frames: n, draws: drawsTotal, frameMs: { median: q(cpu, 0.5), p90: q(cpu, 0.9) }, meanWallMs: +(total / n).toFixed(2), fps: +(1000 * n / total).toFixed(1),
    gpuMs: ext ? { median: q(gpu, 0.5), p90: q(gpu, 0.9), mean: gpu.length ? +(gpu.reduce((a, b) => a + b, 0) / gpu.length).toFixed(2) : null, samples: gpu.length, disjoint } : '不支援 EXT_disjoint_timer_query_webgl2',
    perFrame: { wait: +((s.waitMs || 0) / n).toFixed(2), upload: +(s.uploadMs / n).toFixed(2), submit: +(s.drawMs / n).toFixed(2), readback: +(s.readMs / n).toFixed(2), reads: +((s.colorReads + s.zReads) / n).toFixed(2), pxSyncs: +((s.pxSyncs || 0) / n).toFixed(2) },
    errors: s.errors, glError: gl.getError(), renderer: s.renderer, wall: [wall0, wall1] };
  const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); canvas.remove();
  return res;
}

module.exports.run = async (opt, log) => {
  const frames = load(opt.file);
  const out = [];
  for (const name of opt.only.length ? ['warmup', ...opt.only] : Object.keys(VARIANTS)) {
    const r = await one(frames, VARIANTS[name], name);
    if (name !== 'warmup') { out.push(r); log(`${name} 格中位/p90=${r.frameMs.median}/${r.frameMs.p90}ms 平均牆鐘=${r.meanWallMs}ms fps=${r.fps} GPU=${JSON.stringify(r.gpuMs)} ${JSON.stringify(r.perFrame)} err=${r.errors}/${r.glError}`); }
    await new Promise((s) => setTimeout(s, 300));
  }
  return out;
};
