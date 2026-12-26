'use strict';
/* 執行期接線測試（Electron 畫面端）：經 raster_host.attach 的中斷入口，比較開與關 WINE_RASTER_GL 畫出的記憶體。 */
const raster = require('../../raster_host.js');
const assert = require('assert');
module.exports.run = async () => {
  const W = 128, H = 96, FB = 0x100000, Z = 0x200000, TEX = 0x300000, VB = 0x400000, P = 0x500000, IB = 0x600000;
  process.env.WINE_RASTER_GL = 'lazy';
  const memory = process.env.RGL_PLAIN ? null : new WebAssembly.Memory({ initial: 256, maximum: 256 });   // RGL_PLAIN=1：普通緩衝區，走貼圖比對的 JavaScript 版
  const buffer = memory ? memory.buffer : new ArrayBuffer(0x01000000), dv = new DataView(buffer), ref = new ArrayBuffer(0x01000000), rv = new DataView(ref);
  const cpu = { dv, memory, S: new Uint32Array(8), onInt: () => { throw new Error('不該走到'); } };
  raster.attach(cpu); raster.useKernel(null);   // 對照組畫在另一塊緩衝區，不能用綁在 memory 上的向量核心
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

  assert.strictEqual(!!raster.scan(), !!memory, '貼圖比對應走 wasm');
  { const u0 = st.texUploads; assert.strictEqual(u0, 1, '內容沒變只傳一次 ' + u0);   // 首、中、尾任一位元組改了都要重傳，沒改不可重傳
    let k = 0; for (const o of [0, 17, 255, 511]) { knock(0x42415253); assert.strictEqual(st.texUploads, u0 + k); dv.setUint8(TEX + o, dv.getUint8(TEX + o) ^ 1); knock(0x42415253); assert.strictEqual(st.texUploads, u0 + ++k, '位元組 ' + o); }
    assert.strictEqual(raster.stats.errors, 0, raster.stats.lastError); }

  /* 直接呈現指令（轉接層自報 SYNC 後）：清除在顯示卡上做；弄丟內容後指令回 0、繪圖退回軟體、客體記憶體不被垃圾蓋掉 */
  const hw2 = require('../../raster_host.js'); assert.strictEqual(hw2, raster);
  const gp = 0x700000, gpArgs = (a) => a.forEach((x, i) => dv.setUint32(gp + i * 4, x >>> 0, true));
  const cmd = (op, a) => { gpArgs(a); cpu.S[0] = op; cpu.S[3] = gp; cpu.onInt(0xfa, cpu); return cpu.S[0]; };
  put(dv); put(rv);
  assert.strictEqual(cmd(0x43415253, [1, FB, W, H, W * 2, 16, 0xF800, 0, 0, W, H]), 1);   // 清畫面
  assert.strictEqual(dv.getUint16(FB, true), 0x0841, '清除不該寫客體記憶體');
  assert.strictEqual(cmd(0x59415253, [FB, W * 2 * H, 1, 0]), 1);
  assert.strictEqual(dv.getUint16(FB, true), 0xF800, '同步後讀得到清除結果');
  assert.strictEqual(cmd(0x50415253, [FB, W, H, W * 2, 16, 0, 0, W, H, 0, 0]), 0, '沒有人接手呈現就回 0');
  let shown = 0; globalThis.__wineRasterPresent = (c) => { if (c) shown++; };
  assert.strictEqual(cmd(0x50415253, [FB, W, H, W * 2, 16, 0, 0, W, H, 0, 0]), 1); assert.strictEqual(shown, 1);
  /* 縮放／色鍵搬移（SRAX）：逐像素比對轉接層記憶體迴圈的取樣公式 */
  let blits = 0;
  for (const bpp of [16, 32]) {
    const B = bpp / 8, SRC = 0x800000, DST = 0x900000, SW = 64, SH = 48, DW = 160, DH = 100;
    const get = (a) => bpp === 16 ? dv.getUint16(a, true) : dv.getUint32(a, true);
    const set = (a, v) => bpp === 16 ? dv.setUint16(a, v, true) : dv.setUint32(a, v, true);
    const KEY = bpp === 16 ? 0xF81F : 0x00FF00FF;
    for (let i = 0; i < SW * SH; i++) set(SRC + i * B, i % 7 === 3 ? KEY : ((i * 2654435761) >>> (bpp === 16 ? 16 : 8)));
    const want = new Array(DW * DH).fill(bpp === 16 ? 0x0841 : 0x00102030);
    for (let i = 0; i < DW * DH; i++) set(DST + i * B, want[i]);
    assert.strictEqual(cmd(0x43415253, [1, DST, DW, DH, DW * B, bpp, want[0], 0, 0, DW, 1]), 1);   // 讓目的地在顯示卡上
    for (const [sx, sy, sw, sh, dx, dy, dw, dh, key] of [
      [0, 0, 64, 48, 0, 0, 128, 96, -1], [0, 0, 64, 48, 3, 1, 150, 97, -1], [5, 7, 40, 30, 20, 10, 40, 30, KEY], [1, 2, 60, 40, 7, 3, 101, 77, KEY], [0, 0, 64, 48, 10, 5, 33, 21, -1]]) {
      assert.strictEqual(cmd(0x58415253, [SRC, SW, SH, SW * B, DST, DW, DH, DW * B, bpp, sx, sy, sw, sh, dx, dy, dw, dh, key]), 1); blits++;
      const step = Math.floor(sw * 65536 / dw);
      for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
        const u = bpp === 16 ? Math.floor(x * step / 65536) : Math.floor(x * sw / dw), v = get(SRC + ((sy + Math.floor(y * sh / dh)) * SW + sx + u) * B);
        if (key < 0 || v !== key) want[(dy + y) * DW + dx + x] = v;
      }
    }
    assert.strictEqual(cmd(0x59415253, [DST, DW * B * DH, 1, 0]), 1);
    let bad = 0; for (let i = 0; i < DW * DH; i++) if (get(DST + i * B) !== want[i]) bad++;
    const ex = []; for (let i = 0; i < DW * DH && ex.length < 5; i++) if (get(DST + i * B) !== want[i]) ex.push([i % DW, (i / DW) | 0, get(DST + i * B).toString(16), want[i].toString(16)]);
    assert.strictEqual(bad, 0, JSON.stringify(ex) + bpp + ' 位元搬移與記憶體迴圈不同像素數 ' + bad);
  }
  /* 文字（SRAT）：每個濃度級照對照表，逐像素比對；換編號才重傳 */
  { const C = 0xB00000, L = 0xB10000, D = 0xB20000, cw = 37, ch = 21, w = 160, h = 100, n = 9, buf = new Uint8Array(buffer), want = new Uint16Array(w * h);
    for (let i = 0; i < cw * ch; i++) buf[C + i] = i % 3 ? (i * 7) % (n + 1) : 0;
    for (let k = 0; k < n; k++) for (let i = 0; i < 128; i++) buf[L + k * 128 + i] = ((i * (k + 3) + k * 11) ^ (i >> 2)) & (i >= 32 && i < 96 ? 63 : 31);
    assert.strictEqual(cmd(0x59415253, [D, w * h * 2, 2, 0]), 1, '還沒在顯示卡上');
    assert.strictEqual(cmd(0x43415253, [1, D, w, h, w * 2, 16, 0x1234, 0, 0, w, h]), 1);
    for (let i = 0; i < w * h; i++) dv.setUint16(D + i * 2, 0x1234, true);
    assert.strictEqual(cmd(0x59415253, [D, w * h * 2, 1, 0]), 1);
    for (let i = 0; i < w * h; i++) { want[i] = (i * 40503) & 0xffff; dv.setUint16(D + i * 2, want[i], true); }   // 客體寫過的背景：要先上傳
    const T = (id, sx, sy, dx, dy, tw, th) => { assert.strictEqual(cmd(0x54415253, [C, cw, ch, id, L, n, 77, D, w, h, w * 2, sx, sy, dx, dy, tw, th]), 1);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const k = buf[C + (sy + y) * cw + sx + x]; if (!k) continue; const o = (dy + y) * w + dx + x, v = want[o], t = L + (k - 1) * 128; want[o] = (buf[t + (v >> 11)] << 11) | (buf[t + 32 + ((v >> 5) & 63)] << 5) | buf[t + 96 + (v & 31)]; } };
    T(1, 0, 0, 5, 6, cw, ch); T(1, 0, 0, 6, 7, cw, ch); T(1, 10, 3, 0, 0, 20, 18); T(1, 0, 0, w - 12, h - 9, 12, 9);
    for (let i = 0; i < cw * ch; i++) buf[C + i] = (i * 5) % (n + 1); T(2, 0, 0, 60, 40, cw, ch);
    assert.strictEqual(cmd(0x54415253, [C, cw, ch, 3, L, n, 77, D, w, h, w * 2, 0, 0, w - 5, 0, cw, ch]), 0, '超出畫面要拒絕');
    assert.strictEqual(cmd(0x59415253, [D, w * h * 2, 2, 0]), 2, '只問：顯示卡那份較新'); assert.strictEqual(cmd(0x59415253, [D, w * h * 2, 1, 0]), 1); assert.strictEqual(cmd(0x59415253, [D, w * h * 2, 2, 0]), 1);
    let bad = 0; for (let i = 0; i < w * h; i++) if (dv.getUint16(D + i * 2, true) !== want[i]) bad++; assert.strictEqual(bad, 0, '文字混色不同像素數 ' + bad); }
  /* 32 位元呈現到畫布：紅藍與上下都要正確 */
  { const S = 0xA00000, w = 16, h = 8;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) dv.setUint32(S + (y * w + x) * 4, y < 4 ? 0x00C02010 : 0x001020C0, true);
    assert.strictEqual(cmd(0x43415253, [1, S, w, h, w * 4, 32, 0x00C02010, 0, 0, w, 4]), 1);
    let px = null; globalThis.__wineRasterPresent = (c) => { if (c) { const g = raster.stats.glContext, o = new Uint8Array(8); g.readPixels(0, c.height - 1, 1, 1, g.RGBA, g.UNSIGNED_BYTE, o.subarray(0, 4)); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, o.subarray(4)); px = Array.from(o); } };
    assert.strictEqual(cmd(0x50415253, [S, w, h, w * 4, 32, 0, 0, w, h, 0, 0]), 1);
    assert.deepStrictEqual(px, [0xC0, 0x20, 0x10, 255, 0x10, 0x20, 0xC0, 255], '32 位元呈現 ' + px);
    globalThis.__wineRasterPresent = (c) => { if (c) shown++; };
  }
  params(dv, 0); knock(0x42415253);
  const lose = raster.stats.glContext.getExtension('WEBGL_lose_context'); lose.loseContext();
  const before = new Uint8Array(buffer, FB, W * 2 * H).slice();
  assert.strictEqual(cmd(0x59415253, [0, 0, 0, 0]), 0);
  assert.deepStrictEqual(Array.from(new Uint8Array(buffer, FB, W * 2 * H)), Array.from(before), '內容遺失後客體記憶體不可被改');
  for (let i = 0; i < W * H; i++) { dv.setUint16(FB + i * 2, 0x0841, true); rv.setUint16(FB + i * 2, 0x0841, true); dv.setFloat32(Z + i * 4, 1, true); rv.setFloat32(Z + i * 4, 1, true); }
  assert.strictEqual(cmd(0x43415253, [1, FB, W, H, W * 2, 16, 0xF800, 0, 0, W, H]), 0, '清除改由客體做');
  params(dv, 0); params(rv, 0); knock(0x42415253); raster.batch(ref, 0, P);
  assert.deepStrictEqual(Array.from(new Uint16Array(buffer, FB, W * H)), Array.from(new Uint16Array(ref, FB, W * H)), '退回軟體後逐像素相同');
  return { ok: true, wasmScan: !!memory, diff, big, zd, blits, renderer: st.renderer, fallback: 'context-loss OK' };
};
