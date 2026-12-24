'use strict';
/* 合成場景：經 raster_host.attach 的中斷入口畫、同時錄製，再重播比對。 */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const raster = require('../../raster_host.js');
const { createRecorder } = require('./recorder.js');
const { verify } = require('./verify_sw.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rrec-'));
const rec = createRecorder(dir, { RASTER_REC_EVERY: '1000', RASTER_REC_LEN: '1000' });
globalThis.__faRasterRec = rec;

const buffer = new ArrayBuffer(0x01000000), dv = new DataView(buffer);
const FB = 0x100000, Z = 0x200000, TEX = 0x300000, VB = 0x400000, P = 0x500000, IB = 0x600000;
const W = 128, H = 96;
const cpu = { dv, S: new Uint32Array(8), onInt: () => { throw new Error('不該走到'); } };
raster.attach(cpu);
for (let i = 0; i < 16 * 16; i++) dv.setUint16(TEX + i * 2, (i * 977) & 0xFFFF, true);
for (let i = 0; i < W * H; i++) dv.setFloat32(Z + i * 4, 1, true);
function vert(i, x, y, z, c, u, v) { const o = VB + i * 28; [x, y, z, 1].forEach((f, k) => dv.setFloat32(o + k * 4, f, true)); dv.setUint32(o + 16, c, true); dv.setFloat32(o + 20, u, true); dv.setFloat32(o + 24, v, true); }
vert(0, 3, 4, 0.2, 0xFFFF0000, 0, 0); vert(1, 120, 10, 0.5, 0x8000FF00, 2, 0); vert(2, 10, 90, 0.9, 0xFF0000FF, 0, 2); vert(3, 110, 88, 0.3, 0x40FFFFFF, 2, 2);
[0, 1, 2, 2, 1, 3].forEach((v, i) => dv.setUint16(IB + i * 2, v, true));
function draw(blend) {
  const p = new Array(72).fill(0);
  Object.assign(p, { 0: FB, 1: W * 2, 2: 16, 3: Z, 4: 4, 5: 1, 6: TEX, 7: 32, 8: 1, 9: 16, 10: 16, 13: 1, 14: 1, 16: blend, 19: 8, 42: W, 46: VB, 47: 28, 48: 4, 49: IB, 50: 6, 51: 4, 52: 16, 53: 20, 54: -1, 55: 1, 56: 1, 57: H });
  p.forEach((v, i) => dv.setInt32(P + i * 4, v | 0, true));
  cpu.S[0] = 0x42415253; cpu.S[3] = P; cpu.onInt(0xfa, cpu);
}
draw(0);
for (let x = 0; x < W; x++) dv.setUint16(FB + 40 * W * 2 + x * 2, 0x1234, true);   // 客體在兩次繪圖之間自己寫一列
draw(2); draw(1);
globalThis.__faRasterRec = undefined;
rec.close();
const r = verify(path.join(dir, 'draws.bin'));
assert.strictEqual(r.draws, 3); assert.strictEqual(r.fbMismatch, 0, JSON.stringify(r.firstMismatch)); assert.strictEqual(r.zMismatch, 0);
assert.ok(r.extFb >= 1 && r.px > 1000, JSON.stringify(r));
assert.strictEqual(rec.stats().textures, 1);
fs.rmSync(dir, { recursive: true, force: true });
console.log('recorder.test OK', r.draws, r.px);
