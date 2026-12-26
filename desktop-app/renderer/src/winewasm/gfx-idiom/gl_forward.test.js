'use strict';
// node gl_forward.test.js：宿主端清單解析（假的 WebGL2）、延後建立內容、和轉接層的約定
const assert = require('assert'), fs = require('fs'), path = require('path');
const { createGlHost, createDirectGate, MAGIC } = require('./gl_forward.js');
const FLAG = 0x00f01190, LIST = 0x1000, FB = 0x8000;
const calls = [];
const fakeGl = () => new Proxy({}, { get: (_, k) => {
  if (k === "canvas") return { width: 4, height: 4 };
  if (/^[A-Z0-9_]+$/.test(k)) return k === 'FLOAT' ? 0x1406 : k;
  return (...a) => { calls.push([k, a.map((x) => (ArrayBuffer.isView(x) ? x.slice() : x))]); if (k === 'getError' || k === 'isContextLost') return 0; if (/^get(Shader|Program)Parameter$/.test(k)) return true; return { k }; };
} });
const mkCpu = () => ({ dv: new DataView(new ArrayBuffer(0x1000000)), S: new Uint32Array(8), onInt: () => 'old', runSlice() { return 1; } });
let made = 0;
const host = createGlHost(() => { made++; return fakeGl(); }), cpu = mkCpu();
host.attach(cpu);
assert.strictEqual(made, 0, '用到才建內容');
cpu.dv.setUint32(FLAG, 0, true); cpu.runSlice();
assert.strictEqual(cpu.dv.getUint32(FLAG, true), MAGIC, '每個時間片重寫旗標');
const u = new Uint32Array(cpu.dv.buffer, LIST), f = new Float32Array(cpu.dv.buffer, LIST);
let p = 0; const tex = 4095 | (3 << 16);
u.set([0, 4, 4], p); p += 3;
u.set([1, tex, 1, 1, 0xffffffff], p); p += 5;
u[p] = 2; u[p + 1 + 11] = tex; u[p + 1 + 12] = 0x2100; p += 32;
u[p] = 5; for (let i = 0; i < 3; i++) f.set([i, 1, 0.25, 7, 0.1, 0.2, 0.3, 0.4, 5, 6, 2], p + 1 + i * 11); p += 34;
// 指令 7＋6：單位模型矩陣、w＝-z 的投影、整張視埠；四邊形要變兩個三角形
u[p] = 7; const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], P = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -2, 0];
f.set(I, p + 1); f.set(P, p + 17); u.set([0, 0, 4, 4], p + 33); f.set([0, 1], p + 37); u.set([1, 0x405, 0x901, 1], p + 39); p += 43;
u.set([6, 7, 4], p); p += 3; for (let i = 0; i < 4; i++, p += 10) f.set([i, 1, -3, 1, i / 4, 0, 0, 1, 0, 0], p);
u[p++] = 9;
const bell = (c) => { c.S[0] = MAGIC; c.S[3] = LIST; c.S[1] = p * 4; c.S[2] = FB; c.onInt(0xfa); return c.S[0]; };
assert.strictEqual(bell(cpu), 0, '清單整份吃完');
assert.strictEqual(made, 1);
const [d5, d6] = calls.filter((c) => c[0] === 'bufferData').map((c) => [...c[1][1]]), near = (a, b) => assert.ok(a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-6), JSON.stringify([a, b]));
near(d5.slice(11, 22), [-1, -1, -1, 2, 0.1, 0.2, 0.3, 0.4, 5, 6, 7]);   // 視窗 (1,1) → 裁切座標、w 保留、最後是霧距
assert.strictEqual(d6.length, 6 * 11, '四邊形＝兩個三角形');
near(d6.slice(11, 22), [1, -1, 1, 3, 0.75, 0, 0, 1, 0, 0, 3]);          // y 上下顛倒、平面著色取最後一點
assert.deepStrictEqual(calls.find((c) => c[0] === 'frontFace')[1], ['CW'], '上下顛倒後正反面互換');
assert.ok(calls.some((c) => c[0] === 'uniform1i' && c[1][1] === 0x2100), '編號超過 16 的貼圖也要貼');
assert.deepStrictEqual(calls.find((c) => c[0] === 'drawArrays')[1], ['TRIANGLES', 0, 3]);
assert.strictEqual(cpu.onInt(3), 'old');
const c2 = mkCpu(); createGlHost(() => null).attach(c2);
assert.notStrictEqual(bell(c2), 0, '建不起內容就讓客體走軟體路徑');
// 沒有指令 9 就不讀回；指令 8 能直接顯示就顯示，不能就讀回
const reads = () => calls.filter((c) => c[0] === 'readPixels').length, list = (...w) => { u.set([0, 4, 4, ...w]); p = 3 + w.length; };
const c3 = mkCpu(), shown = []; let busy = false;
createGlHost(() => Object.assign(fakeGl(), {}), null, { busy: () => busy, show: (c, r) => shown.push(r) }).attach(c3);
const bell3 = (...w) => { const v = new Uint32Array(c3.dv.buffer, LIST); v.set([0, 4, 4, ...w]); c3.S[0] = MAGIC; c3.S[3] = LIST; c3.S[1] = 12 + w.length * 4; c3.S[2] = FB; c3.onInt(0xfa); return c3.S[0]; };
let r0 = reads();
assert.strictEqual(bell3(), 0x200); assert.strictEqual(reads(), r0, '沒要求就不讀回');
assert.strictEqual(bell3(8, 77, 5, 6), 0x200); assert.strictEqual(reads(), r0); assert.deepStrictEqual(shown, [{ hwnd: 77, x: 5, y: 6, width: 4, height: 4 }]);
assert.strictEqual(bell3(9), 0); assert.strictEqual(reads(), r0 + 1, '要求才讀回');
busy = true; assert.strictEqual(bell3(8, 77, 5, 6), 0); assert.strictEqual(reads(), r0 + 2); assert.strictEqual(shown.length, 1);
// GDI 疊畫：開頭 10 格照原路；直接顯示時看到 GDI 更新就退回，反覆發生就越退越久；安靜很久才恢復
let clock = 0; const gate = createDirectGate(() => clock), run = (n, gdi) => { let d = 0; for (let i = 0; i < n; i++) { clock += 10; if (!gate.busy(1)) d++; if (gdi) gate.gdi(1); } return d; };
assert.strictEqual(run(10), 0); assert.strictEqual(run(5), 5); gate.gdi(1); assert.strictEqual(run(50), 50, '照原路最後一格的更新晚到，不算疊畫');
gate.gdi(1); assert.strictEqual(run(30), 0, '之後的 GDI 更新就退回'); assert.strictEqual(run(5), 5); gate.gdi(1); gate.gdi(1); assert.strictEqual(run(60), 0, '剛切換也只放過一筆');
const many = run(3000, true); assert.ok(many < 30, '一直疊畫的程式幾乎都走原路：' + many); gate.gone(1); assert.strictEqual(run(11), 1);
const src = fs.readFileSync(path.join(__dirname, '../wine-native/tools/opengl-shim/opengl_shim.c'), 'utf8');
assert.ok(src.includes('#define FW_MAGIC 0x' + MAGIC.toString(16) + 'u'), '兩端代號一致');
assert.ok(/FASTV/.test(src));
assert.ok(!fs.readFileSync(path.join(__dirname, 'glide_forward.js'), 'utf8').includes('0x' + MAGIC.toString(16)) && !fs.readFileSync(path.join(__dirname, '../wine-native/raster_host.js'), 'utf8').includes('0x' + MAGIC.toString(16)), '代號不可和 Glide、Direct3D 相撞（曾經撞過，畫面全黑）');
assert.ok(+/#define TEX_MAX (\d+)/.exec(src)[1] <= 65536, '貼圖格號要放得進低 16 位');
console.log('gl_forward.test OK');
