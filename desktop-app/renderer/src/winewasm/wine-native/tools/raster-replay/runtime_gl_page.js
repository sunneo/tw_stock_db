'use strict';
/* 執行期接線測試（Electron 畫面端）：經 raster_host.attach 的中斷入口，比較開與關 WINE_RASTER_GL 畫出的記憶體。 */
const raster = require('../../raster_host.js');
const assert = require('assert');
module.exports.run = async () => {
  const W = 128, H = 96, FB = 0x100000, Z = 0x200000, TEX = 0x300000, VB = 0x400000, P = 0x500000, IB = 0x600000;
  process.env.WINE_RASTER_GL = '1';
  const buffer = new ArrayBuffer(0x01000000), dv = new DataView(buffer), ref = new ArrayBuffer(0x01000000), rv = new DataView(ref);
  const cpu = { dv, S: new Uint32Array(8), onInt: () => { throw new Error('不該走到'); } };
  raster.attach(cpu);
  assert.strictEqual(typeof raster.stats.gl, 'object', '沒開顯示卡：' + raster.stats.gl);
  const put = (v) => {
    for (let i = 0; i < 256; i++) v.setUint16(TEX + i * 2, (i * 977) & 0xFFFF, true);
    for (let i = 0; i < W * H; i++) { v.setFloat32(Z + i * 4, 1, true); v.setUint16(FB + i * 2, 0x0841, true); }
    [[3, 4, .2, 0xFFFF0000, 0, 0], [120, 10, .5, 0xFF00FF00, 2, 0], [10, 90, .9, 0xFF0000FF, 0, 2], [110, 88, .3, 0xFFFFFFFF, 2, 2]].forEach((a, i) => {
      const o = VB + i * 28; [a[0], a[1], a[2], 1].forEach((f, k) => v.setFloat32(o + k * 4, f, true)); v.setUint32(o + 16, a[3], true); v.setFloat32(o + 20, a[4], true); v.setFloat32(o + 24, a[5], true);
    });
    [0, 1, 2, 2, 1, 3].forEach((x, i) => v.setUint16(IB + i * 2, x, true));
  };
  const params = (v, blend) => {
    const p = new Array(72).fill(0);
    Object.assign(p, { 0: FB, 1: W * 2, 2: 16, 3: Z, 4: 4, 5: 1, 6: TEX, 7: 32, 8: 1, 9: 16, 10: 16, 14: 1, 16: blend, 19: 8, 42: W, 46: VB, 47: 28, 48: 4, 49: IB, 50: 6, 51: 4, 52: 16, 53: 20, 54: -1, 55: 1, 56: 1, 57: H });
    p.forEach((x, i) => v.setInt32(P + i * 4, x | 0, true));
  };
  put(dv); put(rv);
  const knock = (op) => { cpu.S[0] = op; cpu.S[3] = P; cpu.onInt(0xfa, cpu); return cpu.S[0]; };
  for (const blend of [0, 2]) {
    params(dv, blend); params(rv, blend);
    assert.strictEqual(knock(0x42415253), 0);
    raster.batch(ref, 0, P);
  }
  for (let x = 0; x < W; x++) { dv.setUint16(FB + 50 * W * 2 + x * 2, 0x1234, true); rv.setUint16(FB + 50 * W * 2 + x * 2, 0x1234, true); }   // 客體自己寫一列
  params(dv, 1); params(rv, 1); knock(0x42415253); raster.batch(ref, 0, P);
  assert.strictEqual(knock(0x59415253), 1);
  let diff = 0, big = 0;
  for (let i = 0; i < W * H; i++) {
    const a = dv.getUint16(FB + i * 2, true), b = rv.getUint16(FB + i * 2, true);
    if (a !== b) { diff++; if (Math.abs((a >> 11) - (b >> 11)) > 2 || Math.abs(((a >> 5) & 63) - ((b >> 5) & 63)) > 4 || Math.abs((a & 31) - (b & 31)) > 2) big++; }
  }
  let zd = 0; for (let i = 0; i < W * H; i++) if (Math.abs(dv.getFloat32(Z + i * 4, true) - rv.getFloat32(Z + i * 4, true)) > 1e-4) zd++;
  const st = raster.stats.gl;
  assert.strictEqual(raster.stats.errors, 0, raster.stats.lastError);
  assert.ok(st.draws === 3 && big < 400 && zd < 400, JSON.stringify({ diff, big, zd, draws: st.draws }));
  return { ok: true, diff, big, zd, renderer: st.renderer };
};
