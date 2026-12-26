'use strict';
// node d3d_forward.test.js：頂點格式、貼圖解碼、著色器產生、與轉接層的約定（不需顯示卡）
const assert = require('assert'), fs = require('fs'), path = require('path');
const { createD3d, fvfLayout, decode, S, D3D_MAGIC, D3D_FLAG } = require('./d3d_forward.js');
// 頂點格式：XYZ＋法線＋漫射色＋1 組貼圖座標、XYZRHW、3 分量貼圖座標、混合權重
let l = fvfLayout(0x152); assert.deepStrictEqual([l.tl, l.normal, l.diffuse, l.tex, l.size], [false, 12, 24, [[28, 2]], 36]);
l = fvfLayout(0x1c4); assert.deepStrictEqual([l.tl, l.diffuse, l.specular, l.tex, l.size], [true, 16, 20, [[24, 2]], 32]);
l = fvfLayout(0x202 | (1 << 16)); assert.deepStrictEqual([l.tex, l.size], [[[12, 3], [24, 2]], 32]);
assert.strictEqual(fvfLayout(0x6).size, 16); assert.strictEqual(fvfLayout(0x40), null);
// 貼圖：565、4444、A8、DXT1（四色與透明）、DXT5
const b16 = (...a) => new Uint8Array(Uint16Array.from(a).buffer), px = (f, b, w = 1, h = 1, pal) => [...decode(f, b, w, h, pal)];
assert.deepStrictEqual(px(23, b16(0xf81f)), [255, 0, 255, 255]); assert.deepStrictEqual(px(26, b16(0x8f0f)), [255, 0, 255, 136]); assert.deepStrictEqual(px(25, b16(0x7c00)), [255, 0, 0, 0]);
assert.deepStrictEqual(px(28, Uint8Array.of(7)), [0, 0, 0, 7]); assert.deepStrictEqual(px(41, Uint8Array.of(1), 1, 1, Uint32Array.of(0, 0x00030201)), [1, 2, 3, 255]);
const block = (c0, c1, bits) => new Uint8Array([c0 & 255, c0 >> 8, c1 & 255, c1 >> 8, bits & 255, (bits >> 8) & 255, 0, 0]);
assert.deepStrictEqual(px(0x31545844, block(0xf800, 0x001f, 0xe4), 4, 1), [255, 0, 0, 255, 0, 0, 255, 255, 170, 0, 85, 255, 85, 0, 170, 255]);
assert.deepStrictEqual(px(0x31545844, block(0x001f, 0xf800, 0xc0), 4, 1).slice(12), [0, 0, 0, 0], 'DXT1 透明格');
assert.strictEqual(px(0x35545844, new Uint8Array([200, 100, 1, 0, 0, 0, 0, 0, ...block(0xf800, 0, 0)]), 4, 1)[3], 100);
// 假的 WebGL2：跑一遍繪圖流程，收集著色器原始碼與呼叫
const calls = [], src = [];
const gl = new Proxy({}, { get: (_, k) => {
  if (/^[A-Z0-9_]+$/.test(k)) return k;
  return (...a) => { calls.push([k, ...a]); if (k === 'shaderSource') src.push(a[1]); if (k === 'getProgramParameter') return a[1] === 'ACTIVE_UNIFORMS' ? 0 : true; if (k === 'getShaderParameter') return true; return { k }; };
} });
const stats = { triangles: 0, draws: 0, clears: 0, uploads: 0, uploadPixels: 0, tri3d: 0, tri3dTex: 0 }, d = createD3d(gl, stats);
const mem = new ArrayBuffer(1 << 16), u = new Uint32Array(mem), f = new Float32Array(mem), core = { fb: 0, find: () => null };
const op = (...w) => { u.set(w, 100); return d.exec(u, f, 100, mem, 0, core); };
d.enter({ w: 320, h: 240, fbo: 1 });
const set = (o, ...v) => assert.strictEqual(op(10, o, v.length, ...v), 3 + v.length);
assert.strictEqual(op(19, 1), 2); set(S.RS + 7, 1, 3, 2); set(S.RS + 22, 3, 4); set(S.TSS + 1, 4, 2, 0); set(S.TSS + 32 + 1, 1);
new Float32Array(mem, 400).set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -1, 0].map((x) => x)); { const P = new Uint32Array(mem.slice(400, 464)); set(S.XF + 16, ...P); }
assert.strictEqual(op(13, 5, 0, 21, 2, 2, 1, 0x4000, 8, 2, 0), 11); set(S.TEX, 5);
const drawOp = () => op(11, 4, 2, 0x2000, 24, 0, 0, 0x142, 0, 0, 0, 0);
assert.strictEqual(drawOp(), 12); assert.strictEqual(drawOp(), 12); d.flush();
const de = calls.filter((c) => c[0] === 'drawElements'); assert.strictEqual(de.length, 1, '狀態相同的相鄰繪圖併成一次'); assert.strictEqual(de[0][2], 12);
assert.ok(src.some((s) => /t0\.rgb\*D\.rgb/.test(s)), '貼圖乘頂點色'); assert.strictEqual(stats.tri3dTex, 4);
assert.deepStrictEqual(calls.filter((c) => c[0] === 'cullFace').pop()[1], 'BACK'); assert.deepStrictEqual(calls.filter((c) => c[0] === 'colorMask').pop().slice(1), [false, false, false, false]);
const idx = calls.filter((c) => c[0] === 'bufferData' && c[1] === 'ELEMENT_ARRAY_BUFFER').pop()[2]; assert.deepStrictEqual([...idx.slice(0, 3)], [1, 2, 0], '平面著色取第一點');
assert.strictEqual(op(99), 0, '不認得的指令要回報');
assert.strictEqual(op(11, 4, 1, 0xfff0, 24, 0, 0, 0x142, 0, 0, 0, 0), 0, '超出記憶體不可讀');
// 與轉接層原始碼的約定
const inc = fs.readFileSync(path.join(__dirname, '../wine-native/tools/d3d-common/d3d_gpu.inc'), 'utf8');
for (const [k, n] of [['RS', 'RS'], ['TSS', 'TSS'], ['XF', 'XF'], ['VP', 'VP'], ['MAT', 'MAT'], ['LIGHT', 'LIGHT'], ['LON', 'LON'], ['CLIP', 'CLIP'], ['SC', 'SC'], ['TEX', 'TEX']]) assert.ok(new RegExp('#define GS_' + n + ' ' + S[k] + '\\b').test(inc), k);
assert.ok(inc.includes('0x' + D3D_MAGIC.toString(16) + 'u') && inc.includes('0x00' + D3D_FLAG.toString(16)));
console.log('d3d_forward.test OK');
