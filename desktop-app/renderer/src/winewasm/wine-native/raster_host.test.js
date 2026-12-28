'use strict';
/* 宿主繪製 raster_host.js 對通用路徑的逐像素比對。資料檔由 tools/ddraw-shim/raster_fast_test.c 倒出：
 *   raster_fast_test.exe cases.bin && node raster_host.test.js cases.bin
 * 沒給資料檔時只驗基本行為（覆蓋、混色、深度）。 */
const assert = require('assert');
const fs = require('fs');
const { useKernel, draw, batch, pv, collect, PARAM_WORDS, stats: hostStats } = require('./raster_host.js');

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

// 整批與頂點轉換：照 ddraw_shim.c 的 rvtx_at／dev_raster／dev_tri_raw 逐個三角形算出期望畫面，和一次畫完的結果逐位元組比對
{
  let seed = 7; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; }, rf = (a, b) => a + (b - a) * rnd(100000) / 100000;
  const fr = Math.fround, wm = new WebAssembly.Memory({ initial: 1 }), mem = wm.buffer, I = new Int32Array(mem), U = new Uint32Array(mem), F = new Float32Array(mem), W = new Uint16Array(mem), B8 = new Uint8Array(mem);
  const TEXA = 8192, ZA = 24576, FBA = 40960, VA = 2048, IA = 1536, MA = 1024, PA = 0, QA = 512, OA = 5120;   // 位元組位址
  const xf = (p) => {   // 參照 rvtx_at：世界→視角→投影→視埠
    let v = [p[0], p[1], p[2], 1];
    for (let m = 0; m < 3; m++) { const M = MA / 4 + m * 16; v = [0, 1, 2, 3].map((j) => fr(v[0] * F[M + j] + v[1] * F[M + 4 + j] + v[2] * F[M + 8 + j] + v[3] * F[M + 12 + j])); }
    if (v[3] <= 0.000001) return null;
    let x = v[0] / v[3], y = v[1] / v[3];
    x = (x + 1) / 2 * 2 - 1; y = 1 - (0.75 - y) / 1.5 * 2;   // 裁剪範圍 x=-1 上緣 0.75 寬 2 高 1.5
    return [fr((x + 1) * 0.5 * 64), fr((1 - y) * 0.5 * 64), fr(v[2] / v[3]), 1 / v[3]];
  };
  let drawn = 0, behind = 0, culled = 0, wasmBad = 0; const wasm = useKernel(wm); useKernel(null);
  for (let it = 0; it < 3000; it++) {
    const tl = rnd(2), type = 4 + rnd(3), n = 3 + rnd(12), idx = rnd(2), nv = 16, so = rnd(2) ? (tl ? 20 : 16) : -1, stride = 32, co = tl ? 16 : 12, to = 24, cull = 1 + rnd(3), bpp = rnd(2) ? 16 : 32;
    for (let i = 0; i < 4096; i++) U[TEXA / 4 + i] = (rnd(65536) << 16 | rnd(65536)) >>> 0;
    for (let i = 0; i < 4096; i++) F[ZA / 4 + i] = rf(0, 1);
    for (let i = 0; i < 4096; i++) U[FBA / 4 + i] = (rnd(65536) << 16 | rnd(65536)) >>> 0;
    for (let m = 0; m < 3; m++) for (let i = 0; i < 16; i++) F[MA / 4 + m * 16 + i] = (i % 5 === 0 ? 1 : 0) + (i < 12 && i % 4 < 3 ? rf(-0.2, 0.2) : 0);
    F[MA / 4 + 32 + 11] = 1; F[MA / 4 + 32 + 15] = 0.5; F[MA / 4 + 32 + 14] = -0.1;   // 投影：w＝z+0.5
    for (let i = 0; i < nv; i++) { const v = VA / 4 + i * 8;
      F[v] = tl ? rf(-20, 84) : rf(-1.5, 1.5); F[v + 1] = tl ? rf(-20, 84) : rf(-1.5, 1.5); F[v + 2] = tl ? rf(0, 1) : rf(-0.8, 2); F[v + 3] = tl ? (rnd(8) === 0 ? -1 : rf(0.02, 2)) : 1;   // rhw 隨機：透視校正也要逐位元組相同
      U[v + co / 4] = (rnd(65536) << 16 | rnd(65536)) >>> 0; U[v + co / 4 + 1] = (rnd(65536) << 16 | rnd(65536)) >>> 0; F[v + 6] = rf(-1, 2); F[v + 7] = rf(-1, 2); }
    for (let i = 0; i < n; i++) W[IA / 2 + i] = rnd(nv);
    const st = [FBA, 64 * bpp / 8, bpp, rnd(2) ? ZA : 0, 4, rnd(2), rnd(4) ? TEXA : 0, 256, 4, 64, 64, rnd(2), rnd(2), rnd(2), 1, rnd(3), rnd(4), rnd(2), 40, 5];
    st[8] = 1 + rnd(4); if (st[8] !== 4) st[7] = 128;
    if (rnd(2)) st[19] = 1 + rnd(8);
    if (!st[6]) { st[8] = 0; st[14] = 0; st[15] = 0; }

    const q = PA / 4; I.fill(0, q, q + PARAM_WORDS); st.forEach((x, i) => { I[q + i] = x; }); I[q + 42] = 64;
    U[q + 76] = 0x46525700 | rnd(8);   // WRAPU／V unwrap＋仿射旗標隨機：整批／單一／向量核心都要一致
    [VA, stride, nv, idx ? IA : 0, n, type, co, to, so, tl, cull, 64].forEach((x, i) => { I[q + 46 + i] = x; });
    [0, 0, 64, 64, 0, 1].forEach((x, i) => { F[q + 58 + i] = x; }); I[q + 64] = 1; [-1, 0.75, 2, 1.5].forEach((x, i) => { F[q + 65 + i] = x; });
    [MA, MA + 64, MA + 128].forEach((x, i) => { I[q + 69 + i] = x; });
    const before = B8.slice(ZA, FBA + 16384), params = B8.slice(PA, PA + PARAM_WORDS * 4);
    // 期望
    const get = (k) => { if (idx) k = W[IA / 2 + k]; const v = VA / 4 + k * 8; const p = tl ? (F[v + 3] < 0 ? null : [F[v], F[v + 1], F[v + 2], F[v + 3] > 0 ? F[v + 3] : 1]) : xf([F[v], F[v + 1], F[v + 2]]);
      return p && { p, c: U[v + co / 4], sp: so >= 0 ? U[v + so / 4] & 0xFFFFFF : 0, u: F[v + 6], w: F[v + 7] }; };
    let want = 0;
    for (let i = 0; i + 2 < n; i += type === 4 ? 3 : 1) {
      const t = (type === 4 ? [i, i + 1, i + 2] : type === 5 ? [i, i + 1 + (i & 1), i + 2 - (i & 1)] : [0, i + 1, i + 2]).map(get);
      if (t.some((x) => !x)) { behind++; continue; }
      const [a, b, c] = t.map((x) => x.p), area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (area === 0 || (cull === 3 && area < 0) || (cull === 2 && area > 0)) { culled++; continue; }
      const xs = t.map((x) => x.p[0]), ys = t.map((x) => x.p[1]);
      I[q + 20] = Math.max(0, Math.trunc(Math.min(...xs))); I[q + 21] = Math.min(64, Math.trunc(Math.max(...xs)) + 1);
      I[q + 22] = Math.max(0, Math.trunc(Math.min(...ys))); I[q + 23] = Math.min(64, Math.trunc(Math.max(...ys)) + 1);
      t.forEach((x, k) => { const o = q + 24 + k * 6; F[o] = x.p[0]; F[o + 1] = x.p[1]; F[o + 2] = x.p[2]; U[o + 3] = x.c; F[o + 4] = x.u; F[o + 5] = x.w; });
      const sp = t.map((x) => x.sp), keep = [I[q + 43], I[q + 44], I[q + 45]]; sp.forEach((x, k) => { I[q + 43 + k] = x; });
      t.forEach((x, k) => { F[q + 72 + k] = x.p[3]; }); U[q + 75] = 0x49415253;   // iw 擴充字組
      want += draw(mem, 0, PA); keep.forEach((x, k) => { I[q + 43 + k] = x; });
    }
    const expect = B8.slice(ZA, FBA + 16384);
    B8.set(before, ZA); B8.set(params, PA);
    assert.strictEqual(batch(mem, 0, PA), want, `batch ${it} 像素數`);
    assert.ok(Buffer.compare(Buffer.from(expect), Buffer.from(B8.slice(ZA, FBA + 16384))) === 0, `batch ${it} 畫面 tl=${tl} type=${type}`);
    if (wasm) {   // 向量核心：同一批重畫一次，也要逐位元組相同
      B8.set(before, ZA); B8.set(params, PA); useKernel(wm); const got = batch(mem, 0, PA); useKernel(null);
      const now = B8.slice(ZA, FBA + 16384); let d = 0; for (let i = 0; i < now.length; i++) if (now[i] !== expect[i]) d++;
      if (d || got !== want) { if (wasmBad++ < 5) console.log(`核心不同 ${it}：${d} 位元組，像素 ${got}／${want}，狀態 ${st.slice(2).join(',')}`); }
    }
    drawn += want;
    if (!tl) {   // 頂點緩衝轉換：同一批頂點轉成 XYZRHW
      const k = QA / 4; [VA, 32, nv, OA, 32, 12, 16, 16, 20, 24, 24, 2].forEach((x, i) => { I[k + i] = x; });
      for (let i = 0; i < 11; i++) I[k + 12 + i] = I[q + 58 + i]; for (let i = 0; i < 3; i++) I[k + 23 + i] = I[q + 69 + i];
      assert.strictEqual(pv(mem, 0, QA), nv);
      for (let i = 0; i < nv; i++) { const v = VA / 4 + i * 8, o = OA / 4 + i * 8, e = xf([F[v], F[v + 1], F[v + 2]]);
        assert.deepStrictEqual([F[o], F[o + 1], F[o + 2], F[o + 3], U[o + 4], U[o + 5], F[o + 6], F[o + 7]],
          [...(e ? [e[0], e[1], e[2], fr(e[3])] : [0, 0, 0, -1]), e ? U[v + 3] : U[v + 3] & 0xFFFFFF, U[v + 4], F[v + 6], F[v + 7]]); }
    }
  }
  assert.strictEqual(wasmBad, 0);
  assert.ok(drawn > 1e6 && behind > 1000 && culled > 1000);
  F[VA / 4 + 6] = 1e6; I[PA / 4 + 6] = TEXA; I[PA / 4 + 7] = 256; I[PA / 4 + 8] = 4; I[PA / 4 + 9] = I[PA / 4 + 10] = 64; I[PA / 4 + 49] = 0; I[PA / 4 + 55] = 1; F[VA / 4 + 3] = 1;
  assert.strictEqual(batch(mem, 0, PA), 0xFFFFFFFF);   // 貼圖座標過大：不畫，交回客體
  console.log(`整批 3000 組相同：${drawn} 像素，視點後 ${behind}、剔除 ${culled}；向量核心${wasm ? '也相同' : '不支援，未測'}`);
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
// CLAMP／WRAPU 單團與顯示卡 collect 展開（FT 影子）：64x64 畫面、16x16 貼圖、白團跨接縫
{
  const mem = new ArrayBuffer(65536), P = new Int32Array(mem), U = new Uint32Array(mem), F = new Float32Array(mem);
  const TEXA = 8192, FBA = 16384;
  const setupQuad = (clampu, flags) => {
    P.fill(0, 0, PARAM_WORDS);
    // fb pitch bpp, tex pitch kind tw th clampu clampv linear usetex amode
    [FBA, 256, 32, 0, 4, 0, TEXA, 64, 4, 16, 16, clampu, clampu, 0, 2, 1].forEach((x, i) => { P[i] = x; });
    P[20] = 0; P[21] = 64; P[22] = 0; P[23] = 64; P[42] = 64; U[75] = 0x49415253; U[76] = 0x46525700 | flags;
    for (let i = 0; i < 64 * 64; i++) U[FBA / 4 + i] = 0xFF000000;
  };
  const tri = (pts) => {   // pts: [x,y,u,v,iw] x3, single-triangle draw
    pts.forEach((p, i) => { const o = 24 + i * 6; F[o] = p[0]; F[o + 1] = p[1]; F[o + 2] = 0; U[o + 3] = 0xFFFFFFFF; F[o + 4] = p[2]; F[o + 5] = p[3]; F[72 + i] = p[4] || 1; });
    draw(mem, 0, 0);
  };
  const quad = (u0, u1) => { tri([[0, 0, u0, 0], [64, 0, u1, 0], [64, 64, u1, 1]]); tri([[0, 0, u0, 0], [64, 64, u1, 1], [0, 64, u0, 1]]); };
  const runs = () => { let r = 0, inn = false; for (let x = 0; x < 64; x++) { const w = (U[FBA / 4 + 32 * 64 + x] & 0xFFFFFF) === 0xFFFFFF; if (w && !inn) r++; inn = w; } return r; };
  const px = (x) => U[FBA / 4 + 32 * 64 + x] & 0xFFFFFF;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) U[TEXA / 4 + y * 16 + x] = 0xFF000000 | ((x < 2 || x >= 14) ? 0xFFFFFF : 0);
  setupQuad(0, 0); quad(0.9, 0.1);
  assert.strictEqual(runs(), 2, 'no WRAPU: seam blob splits (control)');
  setupQuad(0, 1); quad(0.9, 0.1);
  assert.strictEqual(runs(), 1, 'WRAPU: single blob'); assert.strictEqual(px(32), 0xFFFFFF);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) U[TEXA / 4 + y * 16 + x] = 0xFF000000 | (x === 0 ? 0xFF0000 : x === 15 ? 0x0000FF : (x >= 6 && x < 10) ? 0xFFFFFF : 0);
  setupQuad(0, 0); quad(-0.5, 0.5);
  assert.strictEqual(runs(), 2, 'WRAP: blob repeats (control)');
  setupQuad(1, 0); quad(-0.5, 0.5);
  assert.strictEqual(runs(), 1, 'CLAMP: single blob'); assert.strictEqual(px(2), 0xFF0000, 'CLAMP: edge stretched');
  // collect（WebGL 路徑）：展開後 unwrap、仿射 iw=1
  setupQuad(0, 1 | 4);
  tri([[0, 0, 0.75, 0, 0.5], [64, 0, 0.25, 0, 2], [64, 64, 0.25, 1, 1]]);   // 先畫一次確認不炸
  const d = collect(mem, 0, 0, true);
  assert.strictEqual(d.nv, 3);
  assert.ok(Math.abs(d.vx[9] - 1.25) < 1e-6, 'collect unwrap bu 0.25->1.25, got ' + d.vx[9]);
  assert.deepStrictEqual([d.vx[5], d.vx[11], d.vx[17]], [1, 1, 1], 'collect affine iw=1');
  console.log('CLAMP/WRAPU single-blob + collect OK');
}
{ // prepare UV 檢查與 zIn：引用到的野 UV 才整批退回，未引用不擋
  const mem = new ArrayBuffer(1 << 20), P = new Int32Array(mem), U = new Uint32Array(mem), F = new Float32Array(mem), W = new Uint16Array(mem);
  const VA = 0x10000, IA = 0x20000;
  P[0] = 0x40000; P[1] = 1600; P[2] = 16; P[4] = 4; P[5] = 1;
  P[6] = 0xC0000; P[7] = 256; P[8] = 1; P[9] = 128; P[10] = 128; P[11] = 1; P[12] = 1; P[14] = 1; P[42] = 800;
  [VA, 32, 16, IA, 24, 4, 16, 24, -1, 1, 0, 600].forEach((x, i) => { P[46 + i] = x; });
  for (let i = 0; i < 16; i++) { const v = VA / 4 + i * 8;
    F[v] = (i % 4) * 32; F[v + 1] = (i >> 2) * 32; F[v + 2] = 0.5; F[v + 3] = 1; U[v + 4] = 0xFFFFFFFF; F[v + 6] = (i % 4) / 3; F[v + 7] = (i >> 2) / 3; }
  for (let t = 0; t < 8; t++) { W[IA / 2 + t * 3] = t; W[IA / 2 + t * 3 + 1] = t + 1; W[IA / 2 + t * 3 + 2] = t + 4; }
  let d = collect(mem, 0, 0, false);
  assert.strictEqual(d.nt, 8); assert.strictEqual(d.zIn, true, 'z 全在 0..1');
  F[VA / 4 + 15 * 8 + 6] = 1e6;   // 未被引用的頂點野 UV：不擋
  d = collect(mem, 0, 0, false);
  assert(d && d.nt === 8, '未引用野 UV 不退回');
  F[VA / 4 + 3 * 8 + 6] = 1e6;    // 被引用的野 UV：整批退回
  assert.strictEqual(collect(mem, 0, 0, false), null, '引用野 UV 退回');
  F[VA / 4 + 3 * 8 + 6] = 0.5; F[VA / 4 + 2] = 1.5;   // z 超出 0..1
  d = collect(mem, 0, 0, false);
  assert.strictEqual(d.zIn, false, 'z 超界 zIn=false');
  console.log('prepare UV 檢查 + zIn OK');
}
{ // collect texflags：無接縫 WRAP 免展開、仿射 iw 原地設 1；有接縫才展開 unwrap
  const mem = new ArrayBuffer(1 << 20), P = new Int32Array(mem), U = new Uint32Array(mem), F = new Float32Array(mem), W = new Uint16Array(mem);
  const VA = 0x10000, IA = 0x20000;
  P[0] = 0x40000; P[1] = 1600; P[2] = 16; P[4] = 4; P[5] = 1;
  P[6] = 0xC0000; P[7] = 256; P[8] = 1; P[9] = 128; P[10] = 128; P[14] = 1; P[42] = 800;
  [VA, 32, 16, IA, 24, 4, 16, 24, -1, 1, 0, 600].forEach((x, i) => { P[46 + i] = x; });
  for (let t = 0; t < 8; t++) { W[IA / 2 + t * 3] = t; W[IA / 2 + t * 3 + 1] = t + 1; W[IA / 2 + t * 3 + 2] = t + 4; }
  const setUV = (fn) => { for (let i = 0; i < 16; i++) { const v = VA / 4 + i * 8;
    F[v] = (i % 4) * 32; F[v + 1] = (i >> 2) * 32; F[v + 2] = 0.5; F[v + 3] = 2; U[v + 4] = 0xFFFFFFFF;
    const [u, w] = fn(i); F[v + 6] = u; F[v + 7] = w; } };
  const skip0 = hostStats.texExpandSkip || 0, exp0 = hostStats.texExpand || 0;
  setUV((i) => [0.1 + (i % 4) * 0.1, 0.1 + (i >> 2) * 0.1]); U[76] = 0x46525700 | 3;   // WRAP 無接縫
  let d = collect(mem, 0, 0, false);
  assert.strictEqual(d.nt, 8); assert.strictEqual(d.nv, 12, '無接縫 WRAP 免展開 nv=12, got ' + d.nv);
  assert.strictEqual(d.vx[5], 2, '無仿射 iw 不動');
  U[76] = 0x46525700 | 7;   // WRAP+仿射無接縫
  d = collect(mem, 0, 0, false);
  assert.strictEqual(d.nv, 12, 'WRAP+仿射無接縫免展開');
  for (let i = 0; i < d.nv; i++) assert.strictEqual(d.vx[i * 6 + 5], 1, '仿射 iw 原地設 1');
  U[76] = 0x46525700 | 4;   // 純仿射
  d = collect(mem, 0, 0, false);
  assert.strictEqual(d.nv, 12, '純仿射免展開');
  for (let i = 0; i < d.nv; i++) assert.strictEqual(d.vx[i * 6 + 5], 1, '純仿射 iw=1');
  setUV((i) => [(i % 4) / 3, (i >> 2) / 3]); U[76] = 0x46525700 | 3;   // 跨接縫（u 1.0 對 0.0）
  d = collect(mem, 0, 0, false);
  assert.strictEqual(d.nv, 24, '有接縫才展開 nv=24, got ' + d.nv);
  assert((hostStats.texExpandSkip || 0) >= skip0 + 3, 'texExpandSkip 計數');
  assert((hostStats.texExpand || 0) >= exp0 + 1, 'texExpand 計數');
  console.log('collect texflags 免展開 OK');
}
{ // 客體位址上的宿主旗標不可共用（顯示卡旗標曾和影片解碼器撞在 0x00f011a4，影片因此不播）
  const fs = require('fs'), path = require('path'), at = new Map();
  for (const f of ['raster_host.js', 'indeo_host.js', '../gfx-idiom/gl_forward.js', '../gfx-idiom/glide_forward.js'])
    for (const m of fs.readFileSync(path.join(__dirname, f), 'utf8').matchAll(/(\w*FLAG_ADDR) = (0x00f0[0-9a-f]{4})/g)) { assert.ok(!at.has(m[2]), `旗標位址重複 ${m[2]}：${at.get(m[2])}、${f} ${m[1]}`); at.set(m[2], f + ' ' + m[1]); }
  assert.ok(at.size >= 7, '旗標清單');
  const c = fs.readFileSync(path.join(__dirname, 'tools/ddraw-shim/ddraw_shim.c'), 'utf8'); assert.ok(c.includes('GPU_HOSTFLAG (*(volatile DWORD*)0x00f011b0)') && at.get('0x00f011b0') === 'raster_host.js FLUSH_FLAG_ADDR', '轉接層與宿主的旗標位址要一致');
  // int 0xfa 的指令代號也不可重複（色彩轉換曾和「清除」都用 SRAC）
  const ops = new Map(); for (const m of fs.readFileSync(path.join(__dirname, 'raster_host.js'), 'utf8').matchAll(/(\w*MAGIC) = (0x[0-9a-f]{8})/g)) { assert.ok(!ops.has(m[2]), `指令代號重複 ${m[2]}：${ops.get(m[2])}、${m[1]}`); ops.set(m[2], m[1]); }
  assert.ok(ops.size >= 10 && c.includes('0x00f011b4!=0x45415253u') && at.get('0x00f011b4') === 'raster_host.js CONV_FLAG_ADDR' && ops.get('0x45415253') === 'CONV_MAGIC', '色彩轉換的旗標與代號要和轉接層一致');
  console.log('旗標位址不重複：' + at.size + ' 個');
}
