'use strict';
/* 宿主繪製 raster_host.js 對通用路徑的逐像素比對。資料檔由 tools/ddraw-shim/raster_fast_test.c 倒出：
 *   raster_fast_test.exe cases.bin && node raster_host.test.js cases.bin
 * 沒給資料檔時只驗基本行為（覆蓋、混色、深度）。 */
const assert = require('assert');
const fs = require('fs');
const { draw, PARAM_WORDS } = require('./raster_host.js');

// 基本行為：4×4 畫面、16 位元、不貼圖的全畫面三角形
{
  const mem = new ArrayBuffer(4096), P = new Int32Array(mem, 0, PARAM_WORDS), F = new Float32Array(mem, 0, PARAM_WORDS);
  P[0] = 1024; P[1] = 8; P[2] = 16; P[4] = 4; P[20] = 0; P[21] = 4; P[22] = 0; P[23] = 4; P[42] = 4;
  const v = [[-10, -10], [20, -10], [-10, 20]];
  v.forEach(([x, y], i) => { F[24 + i * 6] = x; F[25 + i * 6] = y; P[27 + i * 6] = 0xFFFF0000 | 0; });
  assert.strictEqual(draw(mem, 0, 0), 16);
  assert.deepStrictEqual(Array.from(new Uint16Array(mem, 1024, 16)), new Array(16).fill(0xF800));
  P[16] = 2; v.forEach((_, i) => { P[27 + i * 6] = 0xFF0000FF | 0; });   // 相加混色
  draw(mem, 0, 0);
  assert.strictEqual(new Uint16Array(mem, 1024, 1)[0], 0xF81F);
}

let cases = 0, pxBad = 0, pxAll = 0;
if (process.argv[2]) {
  const data = fs.readFileSync(process.argv[2]);
  const TEX = 64 * 64 * 4, Z = 64 * 64 * 4, FB = 64 * 64 * 4, REC = PARAM_WORDS * 4 + TEX + Z + FB + FB + Z;
  const mem = new ArrayBuffer(1024 + TEX + Z + FB), u8 = new Uint8Array(mem);
  const texAt = 1024, zAt = texAt + TEX, fbAt = zAt + Z;
  for (let off = 0; off + REC <= data.length; off += REC) {
    u8.set(data.subarray(off, off + PARAM_WORDS * 4), 0);
    u8.set(data.subarray(off + PARAM_WORDS * 4, off + PARAM_WORDS * 4 + TEX + Z + FB), texAt);
    const P = new Int32Array(mem, 0, PARAM_WORDS);
    P[0] = fbAt; if (P[3]) P[3] = zAt; if (P[6]) P[6] = texAt;
    const n = draw(mem, 0, 0);
    const want = data.subarray(off + PARAM_WORDS * 4 + TEX + Z + FB, off + PARAM_WORDS * 4 + TEX + Z + FB + FB);
    const bpp = P[2];
    let bad = 0;
    for (let i = 0; i < 64 * 64; i++) {
      if (bpp === 16) {
        const a = u8[fbAt + i * 2] | (u8[fbAt + i * 2 + 1] << 8), b = want[i * 2] | (want[i * 2 + 1] << 8);
        if (Math.abs((a >> 11) - (b >> 11)) > 1 || Math.abs(((a >> 5) & 63) - ((b >> 5) & 63)) > 2 || Math.abs((a & 31) - (b & 31)) > 1) bad++;
      } else {
        for (let c = 0; c < 4; c++) if (Math.abs(u8[fbAt + i * 4 + c] - want[i * 4 + c]) > 3) { bad++; break; }
      }
    }
    cases++; pxBad += bad; pxAll += n;
    assert.ok(bad <= n / 100 + 3, `case ${cases}: ${bad} 個像素超出容差（畫了 ${n}）kind=${P[8]} linear=${P[13]} blend=${P[16]} bpp=${bpp}`);
  }
}
console.log('raster_host.test.js OK' + (cases ? `：${cases} 組，${pxAll} 像素，超出容差 ${(100 * pxBad / pxAll).toFixed(4)}%` : ''));
