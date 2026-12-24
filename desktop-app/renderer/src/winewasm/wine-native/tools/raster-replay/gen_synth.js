'use strict';
/* 產生合成錄製（涵蓋各種狀態組合），供沒有真遊戲錄製時檢查顯示卡路徑：node gen_synth.js <輸出資料夾> [格數] [種子] */
const raster = require('../../raster_host.js');
const { createRecorder } = require('./recorder.js');

const dir = process.argv[2], frames = +(process.argv[3] || 40);
let seed = +(process.argv[4] || 1);
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const rec = createRecorder(dir, { RASTER_REC_EVERY: '100000', RASTER_REC_LEN: '100000' });
globalThis.__faRasterRec = rec;

const buffer = new ArrayBuffer(0x01000000), dv = new DataView(buffer);
const FB = 0x100000, Z = 0x300000, TEX = 0x500000, VB = 0x700000, P = 0x800000, IB = 0x900000, W = 320, H = 240;
const cpu = { dv, S: new Uint32Array(8), onInt: () => { throw new Error('不該走到'); } };
raster.attach(cpu);
for (let f = 0; f < frames; f++) {
  const bpp = f % 4 === 3 ? 32 : 16;
  for (let i = 0; i < W * H; i++) dv.setFloat32(Z + i * 4, 1, true);
  for (let i = 0; i < W * H; i++) if (bpp === 16) dv.setUint16(FB + i * 2, ((i % W) >> 4) * 2113, true); else dv.setUint32(FB + i * 4, 0xFF203040 + (i % W), true);
  for (let d = 0; d < 12; d++) {
    const kind = [0, 1, 2, 3, 4, 1][rnd(6)], tl = 16 << rnd(3), texBytes = kind === 4 ? 4 : 2;
    const slot = TEX + rnd(4) * 0x40000 + kind * 0x100000;
    for (let i = 0; i < tl * tl; i++) { if (kind === 4) dv.setUint32(slot + i * 4, (rnd(0x1000000) * 257) >>> 0, true); else dv.setUint16(slot + i * 2, rnd(0x10000), true); }
    const nv = 6, stride = 28, single = false;
    for (let i = 0; i < nv; i++) {
      const o = VB + i * stride;
      [rnd(W + 40) - 20 + rnd(100) / 100, rnd(H + 40) - 20 + rnd(100) / 100, rnd(1000) / 1000, 1].forEach((v, k) => dv.setFloat32(o + k * 4, v, true));
      dv.setUint32(o + 16, d % 3 === 0 ? 0xFFFFFFFF : ((rnd(0x1000000) | (rnd(256) << 24)) >>> 0), true);
      dv.setFloat32(o + 20, rnd(300) / 100 - 0.5, true); dv.setFloat32(o + 24, rnd(300) / 100 - 0.5, true);
    }
    [0, 1, 2, 3, 4, 5].forEach((v, i) => dv.setUint16(IB + i * 2, v, true));
    const p = new Array(72).fill(0);
    Object.assign(p, { 0: FB, 1: W * bpp / 8, 2: bpp, 3: rnd(3) ? Z : 0, 4: [4, 2, 8][rnd(3)], 5: rnd(3) ? 1 : 0, 6: kind ? slot : 0, 7: tl * texBytes, 8: kind, 9: tl, 10: tl,
      11: rnd(2), 12: rnd(2), 13: rnd(2), 14: kind ? 1 + rnd(2) : 0, 15: kind ? rnd(3) : 0, 16: rnd(4), 17: rnd(4) ? 0 : 1, 18: rnd(200), 19: 1 + rnd(8), 42: W,
      46: VB, 47: stride, 48: nv, 49: IB, 50: nv, 51: 4, 52: 16, 53: 20, 54: -1, 55: 1, 56: 1, 57: H });
    p.forEach((v, i) => dv.setInt32(P + i * 4, v | 0, true));
    void single; cpu.S[0] = 0x42415253; cpu.S[3] = P; cpu.onInt(0xfa, cpu);
  }
}
rec.close();
console.log('合成錄製', JSON.stringify(rec.stats()));
