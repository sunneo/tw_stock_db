'use strict';
/* 切解析度後舊尺寸的顯示卡表面不可把讀回寫到新緩衝之外（那段記憶體可能已改給 Fog 池）。
 * 用假的 WebGL2：readPixels 一律填 0xFF，檢查哨兵位元組有沒有被蓋掉。 */
const assert = require('assert');
const { createRenderer } = require('./raster_webgl.js');

function fakeGl() {
  const consts = new Map(); let next = 1;
  const special = {
    canvas: { width: 16, height: 16 },
    getExtension: () => null,
    getParameter: (p) => p === gl.MAX_TEXTURE_SIZE ? 8192
      : p === gl.IMPLEMENTATION_COLOR_READ_FORMAT ? gl.RGB
      : p === gl.IMPLEMENTATION_COLOR_READ_TYPE ? gl.UNSIGNED_SHORT_5_6_5 : 'fake',
    getShaderParameter: () => true,
    getProgramParameter: (p, k) => k === gl.ACTIVE_UNIFORMS ? 0 : true,
    checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
    isContextLost: () => false,
    readPixels: (x, y, w, h, fmt, type, px) => { px.fill(0xFF); },
  };
  const gl = new Proxy(special, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'string' && /^[A-Z][A-Z0-9_]*$/.test(k)) {
        if (!consts.has(k)) consts.set(k, next++);
        return consts.get(k);
      }
      return () => ({});
    },
  });
  return gl;
}
const host = { texel: () => 0, scan: () => null };
const mk = () => createRenderer({ gl: fakeGl(), host, mode: 'lazy', fast: {} });

// 1) 同位址 4x4 -> 4x2（寬與 pitch 不變、只有高變小）：舊表面讀回只能寫新範圍內的列
{
  const r = mk(), mem = new ArrayBuffer(4096), u8 = new Uint8Array(mem);
  assert.strictEqual(r.clearColor(mem, 0, 1024, 4, 4, 8, 16, 0xFFFF, [0, 0, 4, 4]), true);
  u8.fill(0xA5, 1024 + 16, 1024 + 32);           // 新緩衝（2 列）之後的哨兵＝已改作他用的記憶體
  assert.strictEqual(r.clearColor(mem, 0, 1024, 4, 2, 8, 16, 0xF800, [0, 0, 4, 2]), true);
  r.flush(mem, 0, 'color', 1024, 16);
  assert.ok(u8.subarray(1024 + 16, 1024 + 32).every((b) => b === 0xA5),
    '縮小後讀回寫出新緩衝之外：' + Array.from(u8.subarray(1024 + 16, 1024 + 32)));
  // 新尺寸要能呈現、舊尺寸不可冒充
  assert.strictEqual(r.presentSurface(mem, 0, 1024, 0, { w: 4, h: 2, pitch: 8, bpp: 16 }), true);
  assert.strictEqual(r.presentSurface(mem, 0, 1024, 0, { w: 4, h: 4, pitch: 8, bpp: 16 }), false);
  console.log('縮小高度：讀回不越界、呈現認新尺寸 OK');
}
// 2) 同位址換寬/pitch（640->800 的縮小版）：evict 讀回只能寫進新範圍
{
  const r = mk(), mem = new ArrayBuffer(8192), u8 = new Uint8Array(mem);
  assert.strictEqual(r.clearColor(mem, 0, 2048, 8, 4, 16, 16, 0xFFFF, [0, 0, 8, 4]), true);
  u8.fill(0x5A, 2048 + 32, 2048 + 64);           // 新緩衝 4x4 pitch8=32 之後的哨兵
  assert.strictEqual(r.clearColor(mem, 0, 2048, 4, 4, 8, 16, 0xF800, [0, 0, 4, 4]), true);
  r.flush(mem, 0, 'color', 2048, 32);
  assert.ok(u8.subarray(2048 + 32, 2048 + 64).every((b) => b === 0x5A),
    '換 pitch 後 evict 讀回寫出新緩衝之外');
  console.log('換寬/pitch：evict 讀回不越界 OK');
}
// 3) copy 來源高度不符（快取是舊高）不可用舊表面冒充
{
  const r = mk(), mem = new ArrayBuffer(8192);
  assert.strictEqual(r.clearColor(mem, 0, 1024, 4, 4, 8, 16, 0xFFFF, [0, 0, 4, 4]), true);
  assert.strictEqual(r.copy(mem, 0, 1024, 2048, 4, 2, 8, 16, 0, 0, 0, 0, 4, 2), false,
    'copy 用了高度不符的舊表面');
  console.log('copy 高度不符退回 OK');
}
// 4) 超出客體記憶體的表面直接拒絕，不丟例外把顯示卡關掉
{
  const r = mk(), mem = new ArrayBuffer(4096);
  assert.strictEqual(r.clearColor(mem, 0, 4000, 64, 64, 128, 16, 0, [0, 0, 64, 64]), false);
  assert.strictEqual(r.clearDepth(mem, 0, 4000, 64, 64, 1, [0, 0, 64, 64]), false);
  console.log('越界表面拒絕 OK');
}
console.log('raster_webgl_resize.test.js OK');
