'use strict';
// Glide 視窗開著時存讀的來回測試，要真的 WebGL2：FA_GL_TEST=<本檔> FA_GL_LOG=<紀錄> electron gl-run x x x 30 x
const assert = require('assert');
module.exports = (makeCtx, out) => {
  const { createGlideForward, MAGIC } = require('./glide_forward.js');
  const LIST = 0x100000, FB = 0x200000, W = 40, H = 30, buf = new ArrayBuffer(4), fl = new Float32Array(buf), it = new Uint32Array(buf), F = (v) => { fl[0] = v; return it[0]; };
  let seed = 7; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8;
  const mk = () => { const cpu = { dv: new DataView(new ArrayBuffer(0x1000000)), S: new Uint32Array(8), onInt() {}, runSlice() {} }; const g = createGlideForward(() => makeCtx({ alpha: false, depth: false }), {}); g.attach(cpu); return { cpu, g, part: cpu.saveParts.find((p) => p.name === 'glide') }; };
  const send = (A, cmds) => {
    const u = new Uint32Array(A.cpu.dv.buffer, LIST); let n = 0; for (const [op, ...a] of cmds) { u[n++] = op; u[n++] = a.length + 2; for (const v of a) u[n++] = v; }
    A.cpu.S.set([MAGIC, n * 4, FB, LIST]); A.cpu.onInt(0xfa, A.cpu); assert.strictEqual(A.g.stats.errors, 0, A.g.stats.lastError); return A.cpu.S[0];
  };
  const words = (n) => Array.from({ length: n }, () => (rnd() << 12 ^ rnd()) >>> 0);
  // 頂點：x y z oow a r g b s t
  const L = Array(14).fill(0); [[0, 0], [1, 2], [2, 3], [5, 4], [6, 5], [8, 8]].forEach(([k, o]) => { L[k] = 0x10000 | o; });
  const vtx = (x, y, z, s, t) => [x, y, z, 1, 200, 255, 180, 90, s, t].map(F);
  const draw = (mode, vs) => [3, mode, vs.length, 10, ...L, ...vs.flat()];
  const tri = (z, d = 0) => draw(6, [vtx(1 + d, 1, z, 0, 0), vtx(38 - d, 3, z, 256, 0), vtx(9, 28, z, 0, 256)]);
  const tex = (tmu, addr, lod, fmt) => [69, tmu, addr, 3, lod, lod, 0, fmt];
  const A = mk(), B = mk();
  send(A, [
    [1, W, H, 1, 0], [11, F(1.7), F(1.1), F(1.3)], [9, ...words(16)],
    [8, 2, 0, 255, ...words(256)], [6, 0, 0x3000, 0, 0, 0, 0, 0, 1024, ...words(256)], [6, 0, 0x200000, 0, 0, 0, 0, 0, 512, ...words(128)], [6, 1, 0x8000, 0, 0, 0, 0, 0, 512, ...words(128)],
  ]);
  const src = require('fs').readFileSync(require.resolve('./glide_forward.js'), 'utf8'), S = Object.assign({}, ...[...src.slice(src.indexOf('const S = {'), src.indexOf('TEXMULTIBASEADDR')).matchAll(/([A-Z]\w+): (\d+)/g)].map((m) => ({ [m[1]]: +m[2] })));
  const depthOn = [[S.DEPTHMODE, 1], [S.DEPTHFUNC, 1], [S.DEPTHMASK, 1], [S.COLORMASK, 1, 1]], texOn = [[S.COLORCOMBINE, 3, 8, 0, 1, 0], [S.TEXCOMBINE, 0, 1, 0, 1, 0, 0, 0]];
  send(A, [...depthOn, ...texOn, tex(0, 0x3000, 5, 5), [4, 0xff304050, 255, 60000], tri(30000), [5, 0],
    [4, 0xff102030, 77, 65535], [8, 2, 0, 255, ...words(256)], tex(0, 0x200000, 4, 10), tri(20000.5, 3), draw(4, [vtx(2, 2, 100, 0, 0), vtx(20, 4, 9000, 256, 0), vtx(5, 20, 50000, 99, 256)])]);
  const s = A.part.save(); assert.ok(s && s.palNext === 2 && s.tmu[0].runs.length === 2 && s.tmu[1].runs.length === 1);
  const z = new Float32Array(s.depth.slice().buffer); assert.ok(new Set(z).size > 20, '深度有內容'); assert.ok(new Set(new Uint32Array(s.color[0].slice().buffer)).size > 20 && new Set(new Uint32Array(s.color[1].slice().buffer)).size > 20, '兩張畫面都有內容');
  const flat = (o) => JSON.stringify(o, (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') : v)), want = flat(s);
  const next = [draw(7, [vtx(35, 25, 40000, 10, 9), vtx(30, 8, 100, 50, 3)]), tex(0, 0x3000, 5, 5), tri(25000, 6), [5, 0]];   // 接著上一串的條帶、換回索引貼圖、換頁
  const shot = (X) => { assert.strictEqual(send(X, next), 0x100); return Buffer.from(X.cpu.dv.buffer, FB, W * H * 4).toString('base64'); };
  B.part.ready(s); B.part.load(s); assert.strictEqual(flat(B.part.save()), want, '存 → 讀 → 再存要一樣（全新的內容）');
  const a1 = shot(A), b1 = shot(B); assert.strictEqual(b1, a1, '讀檔後接著畫');
  send(A, [[4, 0xffffffff, 255, 65535], [8, 2, 0, 255, ...words(256)], [6, 0, 0x3000, 0, 0, 0, 0, 0, 1024, ...words(256)], [5, 0]]);
  assert.strictEqual(flat(s), want, '存檔內容不受之後的畫面影響'); A.part.load(s); assert.strictEqual(shot(A), a1, '同一視窗讀回');
  send(A, [[2]]); assert.strictEqual(A.part.save(), null); A.part.load(s); assert.strictEqual(shot(A), a1, '視窗關掉後讀回'); A.part.load(null); assert.strictEqual(A.part.save(), null, '讀一份沒有 Glide 的存檔');
  out('glide_state ok');
};
