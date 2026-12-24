'use strict';
/* node bench_sw.js <draws.bin> [--js] [--dump=<檔>]：只量軟體畫三角形（宿主 batch／draw），依繪圖狀態列出每像素奈秒。
 * covered＝關掉深度與透明測試再畫一次（另一塊記憶體）得到的覆蓋像素數；px＝通過測試的像素。 */
const fs = require('fs'), zlib = require('zlib');
const raster = require('../../raster_host.js');
const { records, Space } = require('./replay_core.js');

/* --kernel=<檔> 換用另一版向量核心（改前改後比對用）；--nocov 略過覆蓋像素那一遍 */
const kfile = (process.argv.find((a) => a.startsWith('--kernel=')) || '').slice(9), nocov = process.argv.includes('--nocov');
if (kfile) { const k = require.resolve('../../raster_kernel.js'); require(k); require.cache[k].exports = require(require('path').resolve(kfile)); }
const file = process.argv[2], useJs = process.argv.includes('--js'), dumpTo = (process.argv.find((a) => a.startsWith('--dump=')) || '').slice(7);
const ops = [...records(file)];
const sp = new Space(), cov = new Space();
if (!useJs) raster.useKernel(sp.memory);
const ms = (a) => Number(process.hrtime.bigint() - a) / 1e6;
const by = new Map(); let frames = 0, inFrame = 0, total = 0, px = 0, covered = 0, tris = 0, setupMs = 0, draws = 0;
const hashes = [];
for (const { head, data } of ops) {
  if (head.k === 'burst' || (head.k === 'z' && !head.full && head.rows > 200)) { if (inFrame) frames++; inFrame = 0; }
  if (head.k === 'burst') continue;
  if (head.k !== 'draw') { sp.apply(head, data); cov.apply(head, data); continue; }
  inFrame++; draws++;
  const b = sp.place(head, data);
  const run = b.batch ? raster.batch : raster.draw;
  let t = process.hrtime.bigint(); const n = run(sp.buffer, 0, b.ptr) >>> 0; const d = ms(t);
  if (n === 0xFFFFFFFF) continue;
  /* 只做頂點轉換與剔除外框（與畫圖共用） */
  t = process.hrtime.bigint(); const col = raster.collect(sp.buffer, 0, b.ptr, !b.batch); const s = ms(t); setupMs += s; tris += col ? col.nt : 0;
  let nc = 0;
  if (!nocov) {
    const c = cov.place(head, data); cov.dv.setUint32(c.ptr + 12, 0, true); cov.dv.setUint32(c.ptr + 68, 0, true);
    if (!useJs) raster.useKernel(null);
    nc = run(cov.buffer, 0, c.ptr) >>> 0;
    if (!useJs) raster.useKernel(sp.memory);
  }
  const p = b.p, key = `tex${p[14] ? p[8] : 0}${p[8] && p[13] ? '雙線性' : ''} amode${p[15]} blend${p[16]} atest${p[17] ? p[19] : 0} z${p[3] ? p[4] + (p[5] ? 'w' : '') : 0} bpp${p[2]}`;
  const e = by.get(key) || by.set(key, { draws: 0, ms: 0, px: 0, cov: 0, tris: 0 }).get(key);
  e.draws++; e.ms += d; e.px += n; e.cov += nc; e.tris += col ? col.nt : 0;
  total += d; px += n; covered += nc;
}
if (inFrame) frames++;
if (dumpTo) {   // 每個畫面與深度緩衝的最後內容，供改前改後比對
  const parts = [];
  for (const [k, s] of sp.surf) parts.push({ k, row: s.row, data: zlib.deflateSync(sp.u8.subarray(s.addr, s.addr + s.row * 512), { level: 1 }).toString('base64') });
  fs.writeFileSync(dumpTo, JSON.stringify(parts));
}
console.log(JSON.stringify({ kernel: !!raster.stats.kernel, kernelError: raster.stats.kernelError || null, frames, draws, tris, px, covered, totalMs: +total.toFixed(0), msPerFrame: +(total / frames).toFixed(2), nsPerPx: +(total * 1e6 / px).toFixed(1), nsPerCovered: covered ? +(total * 1e6 / covered).toFixed(1) : null, setupMsPerFrame: +(setupMs / frames).toFixed(3) }));
for (const [k, e] of [...by].sort((a, b) => b[1].ms - a[1].ms).slice(0, 10)) console.log(`${(100 * e.ms / total).toFixed(1).padStart(5)}%  ${(e.ms * 1e6 / (nocov ? e.px || 1 : e.cov || 1)).toFixed(1).padStart(6)} ns/${nocov ? '通過' : '覆蓋'}  通過 ${nocov ? '-' : (100 * e.px / (e.cov || 1)).toFixed(0) + '%'}  draws ${e.draws} tris ${e.tris}  ${k}`);
