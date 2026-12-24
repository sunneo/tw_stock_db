'use strict';
/* 用現有軟體光柵重播，逐次繪圖比對當時的畫面／深度雜湊，並列出格數與客體在兩次繪圖之間寫緩衝的次數。
 *   node verify_sw.js <draws.bin>（node 要支援 WebAssembly SIMD，否則自動用 JS 迴圈） */
const raster = require('../../raster_host.js');
const { records, Space, BATCH_MAGIC } = require('./replay_core.js');

function verify(file) {
  const sp = new Space(); raster.useKernel(sp.memory);
  const r = { draws: 0, fbMismatch: 0, zMismatch: 0, px: 0, tris: 0, bursts: 0, frames: 0, textures: 0, ms: 0,
    extFb: 0, extFbRows: 0, extZ: 0, extZRows: 0, firstMismatch: null, kernel: !!raster.stats.kernel, states: {} };
  let inFrame = false;
  for (const { head, data } of records(file)) {
    if (head.k !== 'draw') {
      if (head.k === 'burst') { r.bursts++; inFrame = false; }
      else if (head.k === 'tex') r.textures++;
      else if (!head.full) { if (head.k === 'fb') { r.extFb++; r.extFbRows += head.rows; } else { r.extZ++; r.extZRows += head.rows; if (head.rows > 200) inFrame = false; } }
      sp.apply(head, data); continue;
    }
    const d = sp.place(head, data);
    if (!inFrame) { inFrame = true; r.frames++; }
    const t0 = performance.now();
    const n = d.batch ? raster.batch(sp.buffer, 0, d.ptr) : raster.draw(sp.buffer, 0, d.ptr);
    r.ms += performance.now() - t0; r.draws++; if (n !== 0xFFFFFFFF) r.px += n;
    const p = d.p, key = `kind${p[8]} lin${p[13]} usetex${p[14]} amode${p[15]} blend${p[16]} atest${p[17]} z${p[3] ? p[4] : 0} bpp${p[2]}` + (d.batch ? ` tl${p[55]} cull${p[56]} type${p[51]}` : ' single');
    r.states[key] = (r.states[key] || 0) + 1;
    const bad = sp.hash(d.fb, head.h) !== head.fbh, zbad = d.z && sp.hash(d.z, head.h) !== head.zh;
    if (bad) r.fbMismatch++; if (zbad) r.zMismatch++;
    if ((bad || zbad) && !r.firstMismatch) r.firstMismatch = { draw: r.draws, t: head.t, fb: bad, z: !!zbad, key };
  }
  return r;
}
if (require.main === module) {
  const r = verify(process.argv[2]);
  console.log(JSON.stringify(r, null, 1));
  process.exitCode = r.fbMismatch || r.zMismatch ? 1 : 0;
}
module.exports = { verify };
