'use strict';
// 顯示卡狀態存讀的來回測試，要真的 WebGL2：FA_GL_TEST=<本檔> FA_GL_LOG=<紀錄> electron gl-run x x x 30 x
const assert = require('assert');
module.exports = (makeCtx, out) => {
  const { createGlState } = require('./gl_state.js'), { createGlHost, MAGIC } = require('./gl_forward.js');
  let seed = 7; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8, bytes = (n) => Uint8Array.from({ length: n }, () => rnd() & 255);
  const eq = (a, b, m) => { assert.strictEqual(a.length, b.length, m); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) assert.fail(m + ' 第 ' + i + ' 個不同 ' + a[i] + ' ' + b[i]); };
  // 1. 畫面緩衝：隨機顏色、深度（含 0、1 與極小值）、模板
  for (const stencil of [false, true]) {
    const gl = makeCtx(), g = createGlState(gl), w = 37, h = 21, fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const [f, a] of [[gl.RGBA8, gl.COLOR_ATTACHMENT0], stencil ? [gl.DEPTH32F_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT] : [gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT]]) { const rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, f, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, a, gl.RENDERBUFFER, rb); }
    const z = Float32Array.from({ length: w * h }, (_, i) => (i === 0 ? 0 : i === 1 ? 1 : i === 2 ? 1e-30 : rnd() / 16777216)), t = { fbo, w, h, stencil }, d = { color: bytes(w * h * 4), depth: new Uint8Array(z.buffer), stencil: stencil ? bytes(w * h) : undefined };
    g.writeTarget(t, d); const r = g.readTarget(t); eq(r.color, d.color, '顏色'); eq(new Uint32Array(r.depth.buffer), new Uint32Array(z.buffer), '深度'); if (stencil) eq(r.stencil, d.stencil, '模板');
  }
  // 2. 整個轉送層：OpenGL 貼圖與畫面、Direct3D 貼圖（多層、帶號）與狀態 → 換一個全新的內容讀回 → 之後畫的東西相同
  const LIST = 0x100000, FB = 0x200000, FB2 = 0x300000, SRC = 0x400000, W = 32, H = 32;
  const mk = () => { const cpu = { dv: new DataView(new ArrayBuffer(0x1000000)), S: new Uint32Array(8), onInt() {}, runSlice() {} }; createGlHost(() => makeCtx({ alpha: false, depth: false })).attach(cpu); return cpu; };
  const bell = (cpu, fb, ws) => { const u = new Uint32Array(cpu.dv.buffer, LIST), f = new Float32Array(cpu.dv.buffer, LIST); let n = 0; for (const x of [0, W, H, ...ws]) { if (typeof x === 'object') f[n++] = x.f; else u[n++] = x; } cpu.S[0] = MAGIC; cpu.S[3] = LIST; cpu.S[1] = n * 4; cpu.S[2] = fb; cpu.onInt(0xfa); return cpu.S[0]; };
  const F = (f) => ({ f }), tri = (z, a) => [5, ...[[2, 1], [30, 4], [9, 31]].flatMap(([x, y], i) => [F(x), F(y), F(z), F(0), F(1), F(0.5), F(i / 2), F(a), F(x / 32), F(y / 32), F(1)])];
  const state = (slot) => [2, 1, 0x201, 1, 1, 0x302, 0x303, 0x302, 0x303, 0x8006, 0, F(0), slot, 0x2100, 1, 0x2901, 0x2901, 0, 0, 0, 0, 0, 15, 0, ...Array(8).fill(F(0))];
  const A = mk(), B = mk(), texels = [...new Uint32Array(bytes(16 * 16 * 4).buffer)], signed = bytes(8 * 8 * 2), mip = [16, 8, 4].map((n) => bytes(n * n * 4));
  signed.forEach((v, i) => { if (v === 128) signed[i] = 129; });   // -128 與 -127 取樣值相同，存回來會是 -127
  assert.strictEqual(bell(A, FB, [1, 5, 16, 16, ...texels, 3, 0x4100, F(0.2), F(0.4), F(0.6), F(1), F(0.9), 15, 0, 0, 0, 0, 0, ...state(5), ...tri(0.5, 0.7)]), 0x200);
  const mem = new Uint8Array(A.dv.buffer); let at = SRC; const up = (id, lv, fmt, n, levels, b, bpp) => { mem.set(b, at); const r = [13, id, lv, fmt, n, n, levels, at, n * bpp, n, 0]; at += b.length; return r; };
  assert.strictEqual(bell(A, FB2, [19, 1, 10, 0, 3, 11, 22, 33, ...mip.flatMap((b, lv) => up(77, lv, 21, 16 >> lv, 3, b, 4)), ...up(78, 0, 60, 8, 1, signed, 2), 12, 7, 0xff8040c0, F(0.25), 0xa5, 0]), 0x200);
  const part = (c) => c.saveParts.find((p) => p.name === 'gl'), s = part(A).save();
  assert.strictEqual(s.d3d.tex.length, 2); eq(new Uint8Array(s.d3d.tex[1].data[0]), signed, '帶號貼圖'); assert.strictEqual(s.d3d.st[1], 22);
  const tb = s.targets.find((t) => t.ds).data; assert.ok(tb.stencil.length === W * H && new Float32Array(tb.depth.buffer).every((v) => v === 1 || v === 0.25), 'Direct3D 深度');
  part(B).ready(s); part(B).load(s); const s2 = part(B).save(), flat = (o) => JSON.stringify(o, (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') : v instanceof Map ? [...v] : v));
  assert.strictEqual(flat(s2), flat(s), '存 → 讀 → 再存要一樣');
  const px = [A, B].map((c) => { assert.strictEqual(bell(c, FB, [...state(5), ...tri(0.4, 0.5), ...tri(0.6, 1), 9]), 0); return new Uint32Array(c.dv.buffer, FB, W * H).slice(); }); eq(px[0], px[1], '讀檔後接著畫'); assert.ok(new Set(px[0]).size > 50);
  out('gl_state ok');
};
