// 在專用 Worker 裡跑取樣器（主執行緒不准 Atomics.wait，協作執行緒會掛）；顯示卡用 OffscreenCanvas，與產品端同。
'use strict';
const fs = require('fs'), util = require('util');
let lfbN = 0;
const out = (...a) => fs.appendFileSync(process.env.FA_GL_LOG, util.format(...a) + '\n');
console.log = console.error = console.warn = out;
self.addEventListener('error', (e) => out('[gl-run] error', e.message, e.filename, e.lineno));
self.addEventListener('unhandledrejection', (e) => out('[gl-run] rejection', e.reason && e.reason.stack || e.reason));
const host = self;   // 取樣器之後會把 self 換成它自己的假 Worker
self.addEventListener('message', function start(e) {
  if (!e.data || !e.data.faRun) return;
  self.removeEventListener('message', start);
  try {
    const { args, dir } = e.data.faRun;
    const ctx = (opts) => new OffscreenCanvas(640, 480).getContext('webgl2', Object.assign({ antialias: false, powerPreference: 'high-performance' }, opts));
    const probe = ctx({});
    out('[gl-run] 顯示卡', probe.getParameter(probe.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL));
    const fwd = [];
    if (process.env.FA_GL_FORWARD === '1') fwd.push(require(dir + '/../gl_forward.js').createGlForward(probe));
    globalThis.__faGlideExternal = process.env.FA_GLIDE !== '0';   // 不讓產品端再掛一份
    if (process.env.FA_GLIDE !== '0') fwd.push(require(dir + '/../glide_forward.js').createGlideForward(ctx({ depth: false }), { trace: process.env.FA_GLIDE_TRACE ? (m) => out('[glide]', m) : null,
      // FA_GLIDE_DUMP=<目錄>：每 10 次解鎖倒一次客體寫的 LFB 原始位元組（除錯用）
      dumpLfb: process.env.FA_GLIDE_DUMP ? (b) => { if (lfbN++ % 10 === 0 && lfbN < 300) fs.writeFileSync(process.env.FA_GLIDE_DUMP + '/lfb' + lfbN + '.raw', b.slice()); } : null }));
    if (fwd.length) globalThis.__faGfx = { install: (cpu) => fwd.forEach((x) => x.install(cpu)), get stats() { return fwd.map((x) => x.stats); } };
    /* Direct3D（ddraw 轉接層）的三角形：WINE_RASTER_GL=1 由顯示卡畫；FA_RASTER_LOG=<檔> 每 2 秒記一行繪圖累計值 */
    if (process.env.WINE_RASTER_GL) globalThis.__wineRasterGl = process.env.WINE_RASTER_GL;
    if (process.env.FA_RASTER_LOG) {
      const t0 = Date.now(); let last = 0;
      globalThis.__wineRasterTick = (st) => { const t = Date.now(); if (t - last < 2000) return; last = t; fs.appendFileSync(process.env.FA_RASTER_LOG, JSON.stringify(Object.assign({ t: (t - t0) / 1000 }, st)) + '\n'); };
    }
    const sampler = dir + '/../../wine-native/tools/x86_sampler.js';
    process.argv = [process.execPath, sampler, ...args];
    process.exit = (code) => host.postMessage({ faExit: code || 0 });
    require(sampler);
  } catch (err) { out('[gl-run] ' + (err && err.stack || err)); host.postMessage({ faExit: 1 }); }
});
