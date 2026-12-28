'use strict';
/* 合成場景：經 raster_host.attach 的中斷入口畫、同時錄製，再重播比對。 */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const raster = require('../../raster_host.js');
const { createRecorder, createMemoryRecorder } = require('./recorder.js');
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
function draw(blend, fb = FB, z = Z) {
  const p = new Array(77).fill(0);
  Object.assign(p, { 0: fb, 1: W * 2, 2: 16, 3: z, 4: 4, 5: 1, 6: TEX, 7: 32, 8: 1, 9: 16, 10: 16, 13: 1, 14: 1, 16: blend, 19: 8, 42: W, 46: VB, 47: 28, 48: 4, 49: IB, 50: 6, 51: 4, 52: 16, 53: 20, 54: -1, 55: 1, 56: 1, 57: H, 72: 12345, 73: 0x56524554, 76: 0x46525701 });
  p.forEach((v, i) => dv.setInt32(P + i * 4, v | 0, true));
  cpu.S[0] = 0x42415253; cpu.S[3] = P; cpu.onInt(0xfa, cpu);
}
draw(0);
// ring 路徑（D2 常態）：batch + blit + clear 一次敲門，都要錄到
const RING = 0x700000, SRC = 0x800000;
for (let i = 0; i < W * H; i++) dv.setUint16(SRC + i * 2, 0x07E0, true);
dv.setUint32(RING, 3, true);
const entry = (i, kind, words) => { const e = RING + 16 + i * 320; dv.setUint32(e, kind, true); words.forEach((v, k) => dv.setInt32(e + 4 + k * 4, v | 0, true)); };
const batchWords = []; for (let i = 0; i < 77; i++) batchWords.push(dv.getInt32(P + i * 4, true));
entry(0, 1, batchWords);
entry(1, 2, [SRC, W, H, W * 2, FB, W, H, W * 2, 16, 0, 0, 32, 32, 0, 0, 32, 32, -1]);
entry(2, 3, [1, FB, W, H, W * 2, 16, 0, 0, 0, W, H]);
cpu.S[0] = 0x47415253; cpu.S[3] = RING; cpu.onInt(0xfa, cpu);
// 直接 present 敲門：present + frame 紀錄
const PP = 0x900000; [FB, W, H, W * 2, 16, 0, 0, W, H, 0, 0].forEach((v, i) => dv.setInt32(PP + i * 4, v | 0, true));
cpu.S[0] = 0x50415253; cpu.S[3] = PP; cpu.onInt(0xfa, cpu);
for (let x = 0; x < W; x++) dv.setUint16(FB + 40 * W * 2 + x * 2, 0x1234, true);   // 客體在兩次繪圖之間自己寫一列
draw(2); draw(1);
globalThis.__faRasterRec = undefined;
rec.close();
// 記憶體 sink（wsnap_dev 路徑）：分塊收齊寫檔，未壓縮 payload 也要能重播驗證
{ const parts = []; const mrec = createMemoryRecorder({ RASTER_REC_EVERY: '1000', RASTER_REC_LEN: '1000' }, (u) => parts.push(Buffer.from(u)));
  const FB2 = 0xA00000, Z2 = 0xB00000;   // 全新表面：舊 FB 已 present 過，客體記憶體不再是權威副本
  for (let i = 0; i < W * H; i++) dv.setFloat32(Z2 + i * 4, 1, true);
  globalThis.__faRasterRec = mrec; draw(0, FB2, Z2);
  [FB2, W, H, W * 2, 16, 0, 0, W, H, 0, 0].forEach((v, i) => dv.setInt32(PP + i * 4, v | 0, true));
  cpu.S[0] = 0x50415253; cpu.S[3] = PP; cpu.onInt(0xfa, cpu);
  globalThis.__faRasterRec = undefined; mrec.close();
  const mf = path.join(os.tmpdir(), 'rrec-mem-' + process.pid + '.bin');
  fs.writeFileSync(mf, Buffer.concat(parts));
  const mr = verify(mf); assert.strictEqual(mr.draws, 1); assert.strictEqual(mr.fbMismatch, 0, JSON.stringify(mr.firstMismatch));
  let raw = 0; for (const { head } of require('./replay_core.js').records(mf)) { assert.ok(!head.z, 'memory sink must not compress'); if (head.n) raw++; }
  assert.ok(raw >= 2 && mrec.stats().frames >= 1, JSON.stringify(mrec.stats()));
  fs.rmSync(mf, { force: true }); console.log('memory sink OK', mrec.stats()); }
const r = verify(path.join(dir, 'draws.bin'));
assert.strictEqual(r.draws, 4); assert.strictEqual(r.fbMismatch, 0, JSON.stringify(r.firstMismatch)); assert.strictEqual(r.zMismatch, 0);
assert.ok(r.extFb >= 1 && r.px > 1000, JSON.stringify(r));
assert.strictEqual(rec.stats().textures, 1);
{ const { records } = require('./replay_core.js'); const kinds = {}; let texver = 0;
  for (const { head } of records(path.join(dir, 'draws.bin'))) { kinds[head.k] = (kinds[head.k] || 0) + 1;
    if (head.k === 'draw') { assert.strictEqual(head.p.length, 77); if (head.p[72] === 12345 && head.p[73] === 0x56524554 && head.p[76] === 0x46525701) texver++; } }
  assert.ok(kinds.blit >= 1 && kinds.clear >= 1 && kinds.present >= 1 && kinds.frame >= 1, JSON.stringify(kinds));
  assert.strictEqual(texver, 4, 'texver/texflags preserved');
  assert.ok(rec.stats().cmds >= 3 && rec.stats().frames >= 1, JSON.stringify(rec.stats()));
  console.log('kinds', JSON.stringify(kinds)); }
fs.rmSync(dir, { recursive: true, force: true });
console.log('recorder.test OK', r.draws, r.px);
