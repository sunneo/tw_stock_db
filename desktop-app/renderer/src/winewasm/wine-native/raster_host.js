'use strict';
const { rangeCheck } = require('../opt_registry.js');
/* ddraw 轉接層的三角形由宿主繪製（客體每像素要跑數百個指令，宿主直接畫快兩個數量級，不需顯示卡）。
 * 開關：attach 在客體位址 0x00f0119c 寫魔數；轉接層看到才改用本檔。
 * 敲門：int 0xfa，eax=魔數 ebx=參數區位址；回傳 eax=通過深度測試的像素數。
 * 參數區版面要和 tools/ddraw-shim/ddraw_shim.c 的 dev_tri_host 一致；演算法同該檔的 dev_tri_fast。 */
const MAGIC = 0x46415253;   // 'SRAF'
const FLAG_ADDR = 0x00f0119c;
const PARAM_WORDS = 77;   // 0..45 單一三角形、46..71 整批、72..74 單一三角形的 iw（rhw）、75＝IW_MAGIC（舊轉接層沒填時 iw 當 1）、76＝TEXWRAP_MAGIC｜旗標
const IW_MAGIC = 0x49415253;   // 'SRAI'
const BATCH_MAGIC = 0x42415253, PV_MAGIC = 0x56415253;   // 'SRAB'、'SRAV'：整批三角形、頂點緩衝轉換
const FLUSH_MAGIC = 0x59415253;   // 'SRAY'：客體要讀寫畫面／深度緩衝前敲門（只有顯示卡的 lazy 模式需要）
/* 直接呈現（只有轉接層在 SYNC_FLAG_ADDR 自報 SYNC_MAGIC 時可用）：清除、表面搬移、呈現、丟棄。回 1＝宿主做完，0＝客體自己做 */
const CLEAR_MAGIC = 0x43415253, COPY_MAGIC = 0x4b415253, PRESENT_MAGIC = 0x50415253, DISCARD_MAGIC = 0x44415253;   // 'SRAC'、'SRAK'、'SRAP'、'SRAD'
const BLIT_MAGIC = 0x58415253, TEXT_MAGIC = 0x54415253;   // 'SRAX'、'SRAT'
const SYNC_MAGIC = 0x434e5953, SYNC_FLAG_ADDR = 0x00f011a8;   // 'SYNC'
const BATCH_FLAG_ADDR = 0x00f011a0;   // 另設旗標：新轉接層遇到不懂整批的舊宿主時走舊路
// 畫面呈現的 565→X8R8G8B8 整面展開（優化項目 draw.present565）：int 0xfa，eax=魔數 ebx=參數區[來源,來源步距,目的,寬,高]；回傳 eax=1 表示做了
const CONV_MAGIC = 0x45415253, CONV_FLAG_ADDR = 0x00f011b4;   // 'SRAE'
const FLUSH_FLAG_ADDR = 0x00f011b0;   // 0x00f011a4 是 indeo_host.js 的旗標，不可共用（曾經蓋掉它，影片就不播）

const WHY_MAGIC = 0x57415253, WHY_FLAG_ADDR = 0x00f011ac;   // 'SRAW'：轉接層回報「為什麼沒走整批／快速路徑」
const TEXWRAP_MAGIC = 0x46525700;   // 參數 76 的高 24 位元；低位元旗標：1＝WRAPU unwrap、2＝WRAPV unwrap、4＝TEXTUREPERSPECTIVE 關（仿射）。舊轉接層沒填時當 0
const BLENDX_MAGIC = 0x42415852, BLENDX_FLAG_ADDR = 0x00f011bc;   // 'RXAB'：混合欄位可以是 0x100｜來源係數<<4｜目的係數（D3DBLEND 1..10）
const RING_MAGIC = 0x47415253, RING_FLAG_ADDR = 0x00f011c0;   // 'SRAG'：客體 ring 累積多批（D3D batch／2D blit／clear）一次敲門
// ring 版面（與 ddraw_shim.c 一致）：header 4 字組 [count, arenaUsed, 0, 0]，其後每 entry 80 字組：[0]=種類（1 batch、2 blit、3 clear）[1..]=該指令參數區原樣
const WHY = ['', '測試關閉', '畫面格式', '模板', '霧', '第二層貼圖', '顏色運算', '透明度運算', '頂點色加貼圖透明度', '貼圖格式', '鏡射／邊框定址', '貼圖非二次方', '貼圖座標過大', '混合模式', '深度比較', '圖元種類或舊宿主', '裁切面', '頂點格式', '打光或座標產生'];

const T5 = new Uint8Array(32); for (let i = 0; i < 32; i++) T5[i] = (i * 255 / 31) | 0;
const T6 = new Uint8Array(64); for (let i = 0; i < 64; i++) T6[i] = (i * 255 / 63) | 0;
/* D3DBLEND 係數（1..10）：s、d＝這個色版的來源與目的，sa、da＝兩邊的透明度；同轉接層 blend_factor() */
const factor = (m, s, d, sa, da) => { switch (m) { case 1: return 0; case 3: return s; case 4: return 255 - s; case 5: return sa; case 6: return 255 - sa; case 7: return da; case 8: return 255 - da; case 9: return d; case 10: return 255 - d; default: return 255; } };
const mix = (sm, dm, s, d, sa, da) => Math.min(255, ((s * factor(sm, s, d, sa, da) + d * factor(dm, s, d, sa, da)) / 255) | 0);
const div255 = (x) => (x + 1 + (x >>> 8)) >>> 8;
const clamp255 = (v) => { v >>= 16; return v < 0 ? 0 : v > 255 ? 255 : v; };

/* 貼圖一次解成 ARGB 列：kind 1＝565、2＝4444、3＝1555、4＝8888 */
function texel(kind, u16, u32, idx16, idx32) {
  if (kind === 4) return u32[idx32] | 0;
  const v = u16[idx16];
  if (kind === 1) return 0xFF000000 | (T5[v >> 11] << 16) | (T6[(v >> 5) & 63] << 8) | T5[v & 31];
  if (kind === 2) return (((v >> 12) * 17) << 24) | ((((v >> 8) & 15) * 17) << 16) | ((((v >> 4) & 15) * 17) << 8) | ((v & 15) * 17);
  return ((v & 0x8000) ? 0xFF000000 : 0) | (T5[(v >> 10) & 31] << 16) | (T5[(v >> 5) & 31] << 8) | T5[v & 31];
}

/* 繪圖狀態與記憶體視圖放模組層：整批三角形共用一次設定 */
let vBuf = null, vBase = -1, u16, u32, i32, f32;
let g_fb, g_pitch, g_bpp, g_zp, g_zfn, g_zwr, g_tex, g_tpitch, g_kind, g_tw, g_th, g_clampu, g_clampv, g_linear, g_usetex, g_amode, g_blend, g_atest, g_aref, g_afunc, g_sw, g_um, g_vm, g_texflags = 0;
function views(buffer, base) {
  if (buffer === vBuf && base === vBase) return;   // 記憶體長大會換 buffer
  const n = buffer.byteLength - base;
  u16 = new Uint16Array(buffer, base, n >>> 1); u32 = new Uint32Array(buffer, base, n >>> 2);
  i32 = new Int32Array(buffer, base, n >>> 2); f32 = new Float32Array(buffer, base, n >>> 2);
  vBuf = buffer; vBase = base;
}
function setup(q) {   // q＝參數區的字組索引
  g_fb = u32[q]; g_pitch = i32[q + 1]; g_bpp = i32[q + 2]; g_zp = u32[q + 3]; g_zfn = i32[q + 4]; g_zwr = i32[q + 5];
  g_tex = u32[q + 6]; g_tpitch = i32[q + 7]; g_kind = i32[q + 8]; g_tw = i32[q + 9]; g_th = i32[q + 10]; g_clampu = i32[q + 11]; g_clampv = i32[q + 12]; g_linear = i32[q + 13];
  g_usetex = i32[q + 14]; g_amode = i32[q + 15]; g_blend = i32[q + 16]; g_atest = i32[q + 17]; g_aref = i32[q + 18]; g_afunc = i32[q + 19];
  g_sw = i32[q + 42]; g_um = g_tw - 1; g_vm = g_th - 1;
  g_texflags = (u32[q + 76] >>> 8) === (TEXWRAP_MAGIC >>> 8) ? u32[q + 76] & 7 : 0;
}

/** 單一三角形（舊介面，int 0xfa eax=MAGIC）。 */
const saneIw = (v) => (v > 0 && v < 1e30 ? v : 1);   // rhw 缺席／不合法（0、NaN）當 1：仿射，與舊行為相同
function draw(buffer, base, paramPtr) {
  views(buffer, base); const q = paramPtr >>> 2; setup(q);
  const hasIw = u32[q + 75] === IW_MAGIC;
  return tri(i32[q + 20], i32[q + 21], i32[q + 22], i32[q + 23],
    f32[q + 24], f32[q + 25], f32[q + 26], u32[q + 27], f32[q + 28], f32[q + 29], i32[q + 43] & 0xFFFFFF,
    f32[q + 30], f32[q + 31], f32[q + 32], u32[q + 33], f32[q + 34], f32[q + 35], i32[q + 44] & 0xFFFFFF,
    f32[q + 36], f32[q + 37], f32[q + 38], u32[q + 39], f32[q + 40], f32[q + 41], i32[q + 45] & 0xFFFFFF,
    hasIw ? saneIw(f32[q + 72]) : 1, hasIw ? saneIw(f32[q + 73]) : 1, hasIw ? saneIw(f32[q + 74]) : 1);
}

/* 像素迴圈優先用 WebAssembly 向量核心（tools/raster-kernel）；不支援或記憶體不是 WebAssembly.Memory 時用下面的 tri()，兩者結果逐位元組相同 */
let kernel = null, scan = null;   // scan＝mem_scan.js（貼圖有沒有變）
function useKernel(memory) {
  kernel = null;
  try { if (memory) kernel = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(atob(require('./raster_kernel.js')), (c) => c.charCodeAt(0))), { env: { memory } }).exports.tri; } catch (e) { stats.kernelError = String(e && e.message || e); }
  stats.kernel = !!kernel; return !!kernel;
}

/* aiw/biw/ciw＝頂點 rhw（1/w）。屬性（顏色、鏡面、貼圖座標）照 D3D 做透視校正：內插 attr*iw 與 iw，逐像素相除；
 * 三個 iw 相同時退回原本的定點仿射（逐位元組不變）。深度 z 是螢幕空間量，維持線性內插。 */
/* WRAPU／WRAPV unwrap：把座標整數平移到離第一個頂點最近（跨 1.0／0.0 接縫走最短路徑），同轉接層 tex_unwrap。
 * 已 unwrap 過的輸入再做一次不動（單一三角形路徑轉接層已處理、整批路徑在這裡處理）。 */
const unwrap1 = (ref, v) => { const df = ref - v; return df > -16 && df < 16 ? v + Math.floor(df + 0.5) : v; };
function tri(x0, x1, y0, y1, ax, ay, az, ac, au, av, as, bx, by, bz, bc, bu, bv, bs, cx, cy, cz, cc, cu, cv, cs, aiw, biw, ciw) {
  aiw = saneIw(aiw); biw = saneIw(biw); ciw = saneIw(ciw);
  if (g_texflags & 1) { bu = unwrap1(au, bu); cu = unwrap1(au, cu); }
  if (g_texflags & 2) { bv = unwrap1(av, bv); cv = unwrap1(av, cv); }
  const persp = !(g_texflags & 4) && !(aiw === biw && biw === ciw) && (g_kind && (g_usetex || g_amode) || ac !== bc || bc !== cc || (as | bs | cs) !== 0);
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (!area) return 0;
  const B0 = (by - cy) / area, B1 = (cy - ay) / area, B2 = -B0 - B1;
  const hasSp = (as | bs | cs) !== 0;
  // 像素迴圈只碰區域變數：模組層變數每次都要重讀，慢數倍
  const h16 = u16, h32 = u32, hf = f32, fb = g_fb, pitch = g_pitch, bpp = g_bpp, zp = g_zp, zfn = g_zfn, zwr = g_zwr, tex = g_tex, tpitch = g_tpitch, kind = g_kind, tw = g_tw, th = g_th, clampu = g_clampu, clampv = g_clampv, linear = g_linear, usetex = g_usetex, amode = g_amode, blend = g_blend, atest = g_atest, aref = g_aref, afunc = g_afunc, sw = g_sw, um = g_um, vm = g_vm;
  let count = 0;
  const white = ac === 0xFFFFFFFF && bc === 0xFFFFFFFF && cc === 0xFFFFFFFF;
  const flat = ac === bc && bc === cc;
  // 每個屬性橫向的增量整個三角形相同，先算一次
  const F = 65536, D = (a, b, c) => ((B0 * (a - c) + B1 * (b - c)) * F) | 0;
  const ar = (ac >>> 16) & 255, ag = (ac >>> 8) & 255, ab = ac & 255, aa = ac >>> 24;
  const br = (bc >>> 16) & 255, bg = (bc >>> 8) & 255, bb = bc & 255, ba = bc >>> 24;
  const c_r = (cc >>> 16) & 255, c_g = (cc >>> 8) & 255, c_b = cc & 255, c_a = cc >>> 24;
  let dr = 0, dg = 0, db = 0, da = 0, dsr = 0, dsg = 0, dsb = 0, dU = 0, dV = 0, dz = 0;
  // 透視：分子（attr*iw）與分母（iw）的橫向增量（浮點，逐像素相除；與 raster_kernel.c 同算式同順序）
  const G = (qa, qb, qc) => B0 * (qa - qc) + B1 * (qb - qc);
  let dden = 0, dnr = 0, dng = 0, dnb = 0, dna = 0, dnsr = 0, dnsg = 0, dnsb = 0, dnU = 0, dnV = 0;
  const twF = tw * F, thF = th * F;
  if (persp) {
    dden = G(aiw, biw, ciw);
    if (!flat) { dnr = G(ar * aiw, br * biw, c_r * ciw); dng = G(ag * aiw, bg * biw, c_g * ciw); dnb = G(ab * aiw, bb * biw, c_b * ciw); dna = G(aa * aiw, ba * biw, c_a * ciw); }
    if (hasSp) { dnsr = G((as >> 16) * aiw, (bs >> 16) * biw, (cs >> 16) * ciw); dnsg = G(((as >> 8) & 255) * aiw, ((bs >> 8) & 255) * biw, ((cs >> 8) & 255) * ciw); dnsb = G((as & 255) * aiw, (bs & 255) * biw, (cs & 255) * ciw); }
    if (kind) { dnU = G(au * aiw, bu * biw, cu * ciw); dnV = G(av * aiw, bv * biw, cv * ciw); }
  } else {
    if (!flat) { dr = D(ar, br, c_r); dg = D(ag, bg, c_g); db = D(ab, bb, c_b); da = D(aa, ba, c_a); }
    if (hasSp) { dsr = D(as >> 16, bs >> 16, cs >> 16); dsg = D((as >> 8) & 255, (bs >> 8) & 255, (cs >> 8) & 255); dsb = D(as & 255, bs & 255, cs & 255); }
    if (kind) { dU = ((B0 * (au - cu) + B1 * (bu - cu)) * tw * F) | 0; dV = ((B0 * (av - cv) + B1 * (bv - cv)) * th * F) | 0; }
  }
  if (zp) dz = B0 * (az - cz) + B1 * (bz - cz);
  for (let y = y0; y < y1; y++) {
    const py = y + 0.5;
    const A0 = (bx * (cy - py) - (by - py) * cx) / area;
    const A1 = (cx * (ay - py) - (cy - py) * ax) / area;
    const A2 = 1 - A0 - A1;
    let lo = x0, hi = x1, r_;
    if (B0 > 0) { r_ = -A0 / B0; if (r_ > lo) lo = r_; } else if (B0 < 0) { r_ = -A0 / B0; if (r_ < hi) hi = r_; } else if (A0 < 0) continue;
    if (B1 > 0) { r_ = -A1 / B1; if (r_ > lo) lo = r_; } else if (B1 < 0) { r_ = -A1 / B1; if (r_ < hi) hi = r_; } else if (A1 < 0) continue;
    if (B2 > 0) { r_ = -A2 / B2; if (r_ > lo) lo = r_; } else if (B2 < 0) { r_ = -A2 / B2; if (r_ < hi) hi = r_; } else if (A2 < 0) continue;
    if (!(hi >= lo - 1)) continue;
    let xs = Math.trunc(lo - 0.5) - 1, xe = Math.trunc(hi - 0.5) + 1;
    if (xs < x0) xs = x0; if (xe > x1 - 1) xe = x1 - 1;
    for (; xs <= xe; xs++) { const u0 = A0 + B0 * (xs + 0.5), u1 = A1 + B1 * (xs + 0.5); if (u0 >= 0 && u1 >= 0 && 1 - u0 - u1 >= 0) break; }
    for (; xe >= xs; xe--) { const u0 = A0 + B0 * (xe + 0.5), u1 = A1 + B1 * (xe + 0.5); if (u0 >= 0 && u1 >= 0 && 1 - u0 - u1 >= 0) break; }
    if (xs > xe) continue;
    const px = xs + 0.5, w0 = A0 + B0 * px, w1 = A1 + B1 * px, w2 = 1 - w0 - w1;
    let cr, cg, cb, ca, sr = 0, sg = 0, sb = 0, U = 0, V = 0, z = 0;
    if (flat) { cr = (ar << 16) + 32; cg = (ag << 16) + 32; cb = (ab << 16) + 32; ca = (aa << 16) + 32; }
    else {
      cr = (((w0 * ar + w1 * br + w2 * c_r) * F) | 0) + 32; cg = (((w0 * ag + w1 * bg + w2 * c_g) * F) | 0) + 32;
      cb = (((w0 * ab + w1 * bb + w2 * c_b) * F) | 0) + 32; ca = (((w0 * aa + w1 * ba + w2 * c_a) * F) | 0) + 32;
    }
    if (hasSp && !persp) {
      sr = (((w0 * (as >> 16) + w1 * (bs >> 16) + w2 * (cs >> 16)) * F) | 0) + 32;
      sg = (((w0 * ((as >> 8) & 255) + w1 * ((bs >> 8) & 255) + w2 * ((cs >> 8) & 255)) * F) | 0) + 32;
      sb = (((w0 * (as & 255) + w1 * (bs & 255) + w2 * (cs & 255)) * F) | 0) + 32;
    }
    if (kind && !persp) { U = ((w0 * au + w1 * bu + w2 * cu) * tw * F) | 0; V = ((w0 * av + w1 * bv + w2 * cv) * th * F) | 0; }
    let den = 0, nr = 0, ng = 0, nb = 0, na = 0, nsr = 0, nsg = 0, nsb = 0, nU = 0, nV = 0;
    if (persp) {
      den = w0 * aiw + w1 * biw + w2 * ciw;
      if (!flat) { nr = w0 * (ar * aiw) + w1 * (br * biw) + w2 * (c_r * ciw); ng = w0 * (ag * aiw) + w1 * (bg * biw) + w2 * (c_g * ciw); nb = w0 * (ab * aiw) + w1 * (bb * biw) + w2 * (c_b * ciw); na = w0 * (aa * aiw) + w1 * (ba * biw) + w2 * (c_a * ciw); }
      if (hasSp) { nsr = w0 * ((as >> 16) * aiw) + w1 * ((bs >> 16) * biw) + w2 * ((cs >> 16) * ciw); nsg = w0 * (((as >> 8) & 255) * aiw) + w1 * (((bs >> 8) & 255) * biw) + w2 * (((cs >> 8) & 255) * ciw); nsb = w0 * ((as & 255) * aiw) + w1 * ((bs & 255) * biw) + w2 * ((cs & 255) * ciw); }
      if (kind) { nU = w0 * (au * aiw) + w1 * (bu * biw) + w2 * (cu * ciw); nV = w0 * (av * aiw) + w1 * (bv * biw) + w2 * (cv * ciw); }
    }
    if (zp) z = w0 * az + w1 * bz + w2 * cz;
    const row = fb + y * pitch;
    let zi = (zp >>> 2) + y * sw + xs;
    for (let x = xs; x <= xe; x++, cr += dr, cg += dg, cb += db, ca += da, sr += dsr, sg += dsg, sb += dsb, U += dU, V += dV, z += dz, zi++,
        den += dden, nr += dnr, ng += dng, nb += dnb, na += dna, nsr += dnsr, nsg += dnsg, nsb += dnsb, nU += dnU, nV += dnV) {
      if (persp) {
        const inv = 1 / den;
        if (!flat) { cr = ((nr * inv) * F) | 0; cr += 32; cg = ((ng * inv) * F) | 0; cg += 32; cb = ((nb * inv) * F) | 0; cb += 32; ca = ((na * inv) * F) | 0; ca += 32; }
        if (hasSp) { sr = ((nsr * inv) * F) | 0; sr += 32; sg = ((nsg * inv) * F) | 0; sg += 32; sb = ((nsb * inv) * F) | 0; sb += 32; }
        if (kind) { U = ((nU * inv) * twF) | 0; V = ((nV * inv) * thF) | 0; }
      }
      let r = clamp255(cr), g = clamp255(cg), b = clamp255(cb), al = clamp255(ca);
      if (usetex) {
        let t = -1;
        if (kind) {
          let u = U, v = V;
          if (clampu) { if (u < 0) u = 0; if (u > tw << 16) u = tw << 16; }
          if (clampv) { if (v < 0) v = 0; if (v > th << 16) v = th << 16; }
          if (linear) {
            if (!clampu) u &= (tw << 16) - 1;
            if (!clampv) v &= (th << 16) - 1;
            u -= 32768; v -= 32768;
            let ix = u >> 16, iy = v >> 16, ix1 = ix + 1, iy1 = iy + 1;
            const fu = (u >> 8) & 255, fv = (v >> 8) & 255;
            if (ix < 0) ix = 0; if (ix > um) ix = um; if (ix1 < 0) ix1 = 0; if (ix1 > um) ix1 = um;
            if (iy < 0) iy = 0; if (iy > vm) iy = vm; if (iy1 < 0) iy1 = 0; if (iy1 > vm) iy1 = vm;
            const r0 = tex + iy * tpitch, r1 = tex + iy1 * tpitch;
            const c00 = texel(kind, h16, h32, (r0 >>> 1) + ix, (r0 >>> 2) + ix), c10 = texel(kind, h16, h32, (r0 >>> 1) + ix1, (r0 >>> 2) + ix1);
            const c01 = texel(kind, h16, h32, (r1 >>> 1) + ix, (r1 >>> 2) + ix), c11 = texel(kind, h16, h32, (r1 >>> 1) + ix1, (r1 >>> 2) + ix1);
            const w11 = (fu * fv) >>> 8, w10 = fu - w11, w01 = fv - w11, w00 = 256 - fu - fv + w11;
            const lo_ = (Math.imul(c00 & 0x00FF00FF, w00) + Math.imul(c10 & 0x00FF00FF, w10) + Math.imul(c01 & 0x00FF00FF, w01) + Math.imul(c11 & 0x00FF00FF, w11) + 0x00800080) | 0;
            const hi_ = (Math.imul((c00 >>> 8) & 0x00FF00FF, w00) + Math.imul((c10 >>> 8) & 0x00FF00FF, w10) + Math.imul((c01 >>> 8) & 0x00FF00FF, w01) + Math.imul((c11 >>> 8) & 0x00FF00FF, w11) + 0x00800080) | 0;
            t = ((lo_ >>> 8) & 0x00FF00FF) | (hi_ & 0xFF00FF00);
          } else {
            let ix = u >> 16, iy = v >> 16;
            if (clampu) { if (ix > um) ix = um; } else ix &= um;
            if (clampv) { if (iy > vm) iy = vm; } else iy &= vm;
            const r0 = tex + iy * tpitch;
            t = texel(kind, h16, h32, (r0 >>> 1) + ix, (r0 >>> 2) + ix);
          }
        }
        if (amode === 1) al = t >>> 24; else if (amode === 2) al = div255((t >>> 24) * al);
        if (usetex === 1 && !white) { r = div255(((t >>> 16) & 255) * r); g = div255(((t >>> 8) & 255) * g); b = div255((t & 255) * b); }
        else { r = (t >>> 16) & 255; g = (t >>> 8) & 255; b = t & 255; }
      }
      if (hasSp) { r = Math.min(255, r + clamp255(sr)); g = Math.min(255, g + clamp255(sg)); b = Math.min(255, b + clamp255(sb)); }
      if (atest) {
        if (afunc === 1 || (afunc === 2 && !(al < aref)) || (afunc === 3 && al !== aref) || (afunc === 4 && !(al <= aref))
          || (afunc === 5 && !(al > aref)) || (afunc === 6 && al === aref) || (afunc === 7 && !(al >= aref))) continue;
      }
      if (zp) {
        const old = hf[zi], fz = Math.fround(z);
        if (zfn === 4) { if (!(fz <= old)) continue; } else if (zfn === 2) { if (!(fz < old)) continue; }
        if (zwr) hf[zi] = fz;
      }
      count++;
      if (blend) {
        if ((blend === 1 || blend === 3) && al === 0) continue;
        let r2, g2, b2, a2 = 255;
        if (bpp === 16) { const v = h16[(row >>> 1) + x]; r2 = T5[v >> 11]; g2 = T6[(v >> 5) & 63]; b2 = T5[v & 31]; }
        else { const v = h32[(row >>> 2) + x]; a2 = v >>> 24; r2 = (v >>> 16) & 255; g2 = (v >>> 8) & 255; b2 = v & 255; }
        if (blend > 255) { const sm = (blend >> 4) & 15, dm = blend & 15, sa = al; r = mix(sm, dm, r, r2, sa, a2); g = mix(sm, dm, g, g2, sa, a2); b = mix(sm, dm, b, b2, sa, a2); al = mix(sm, dm, al, a2, sa, a2); }
        else if (blend === 1) { const ia = 255 - al; r = div255(r * al + r2 * ia); g = div255(g * al + g2 * ia); b = div255(b * al + b2 * ia); al = div255(al * al + a2 * ia); }
        else { if (blend === 3) { r = div255(r * al); g = div255(g * al); b = div255(b * al); al = div255(al * al); }
          r = Math.min(255, r + r2); g = Math.min(255, g + g2); b = Math.min(255, b + b2); al = Math.min(255, al + a2); }
      }
      if (bpp === 16) h16[(row >>> 1) + x] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
      else h32[(row >>> 2) + x] = ((al << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
  }
  return count;
}

/* ---- 整批（eax=BATCH_MAGIC）：參數區字組 0..19、42 同單一三角形，46 起如下；與 ddraw_shim.c 的 dev_batch 一致 ----
 * 46 頂點 47 步距 48 頂點數 49 索引(0=無) 50 個數 51 類型(4/5/6) 52 顏色位移 53 貼圖座標位移 54 鏡面位移（無＝-1）
 * 55 已轉換 56 剔除模式 57 畫面高 58..63 視埠 x y 寬 高 最小深度 最大深度(浮點) 64 裁剪範圍開關 65..68 裁剪範圍 69..71 世界/視角/投影矩陣位址
 * 回傳像素數；貼圖座標超出定點範圍時什麼都不畫、回 0xFFFFFFFF，由客體走通用路徑。 */
const fround = Math.fround;
const M = new Float64Array(48);
let vx, vy, vw, vh, minz, maxz, vclip, cx0, cy0, cw, ch;
function loadXform(q, w, v, p) {   // q＝視埠六個浮點的字組索引，其後是裁剪範圍開關與四個浮點
  vx = f32[q]; vy = f32[q + 1]; vw = f32[q + 2]; vh = f32[q + 3]; minz = f32[q + 4]; maxz = f32[q + 5];
  vclip = i32[q + 6]; cx0 = f32[q + 7]; cy0 = f32[q + 8]; cw = f32[q + 9]; ch = f32[q + 10];
  for (let i = 0; i < 16; i++) { M[i] = f32[(w >>> 2) + i]; M[16 + i] = f32[(v >>> 2) + i]; M[32 + i] = f32[(p >>> 2) + i]; }
}
let ox = 0, oy = 0, oz = 0, ow = 0;
function xform(x, y, z) {   // 結果放 ox oy oz ow（ow＝1/w）；在視點後方回 false
  let w = 1;
  for (let k = 0; k < 48; k += 16) {
    const X = fround(x * M[k] + y * M[k + 4] + z * M[k + 8] + w * M[k + 12]), Y = fround(x * M[k + 1] + y * M[k + 5] + z * M[k + 9] + w * M[k + 13]);
    const Z = fround(x * M[k + 2] + y * M[k + 6] + z * M[k + 10] + w * M[k + 14]), W = fround(x * M[k + 3] + y * M[k + 7] + z * M[k + 11] + w * M[k + 15]);
    x = X; y = Y; z = Z; w = W;
  }
  if (!(w > 0.000001)) return false;
  let nx = x / w, ny = y / w;
  if (vclip) { nx = (nx - cx0) / cw * 2 - 1; ny = 1 - (cy0 - ny) / ch * 2; }
  ox = fround(vx + (nx + 1) * 0.5 * vw); oy = fround(vy + (1 - ny) * 0.5 * vh); oz = fround(minz + z / w * (maxz - minz)); ow = 1 / w;
  return true;
}
let cap = 0, VX, VC, VS, VO, UVB, TI, TB, tcap = 0;
let prepNv = 0, prepZIn = true; const prepBBox = [0, 0, 0, 0];   /* prepare 順手算的頂點數上限、外框與 z 是否全在 0..1，collect／顯示卡路徑免再掃一遍 */
/* 整批的前半段（轉換頂點、剔除、外框），軟體與顯示卡共用。回傳三角形數（TI＝頂點索引三個一組、TB＝x0 x1 y0 y1），-1＝貼圖座標超出範圍 */
function prepare(buffer, base, paramPtr) {
  views(buffer, base); const q = paramPtr >>> 2; setup(q);
  const vp = u32[q + 46], st = u32[q + 47] >>> 2, nv = u32[q + 48], ip = u32[q + 49] >>> 1, n = u32[q + 50], type = i32[q + 51];
  const co = i32[q + 52], to = i32[q + 53], so = i32[q + 54], tl = i32[q + 55], cull = i32[q + 56], sh = i32[q + 57];
  const coW = co >> 2, soW = so >> 2, toW = to >> 2;
  // 有索引時先找最大值：頂點只轉換一次（索引可能超過宣告的個數，照客體原本的行為不擋）
  // （UV 檢查併進這趟掃描量過是負收益：每索引多讀客體頂點的 rhw/UV，省下的第二趟掃描補不回來）
  let nmax = n;
  if (ip) { nmax = 0; for (let i = 0; i < n; i++) { const k = u16[ip + i]; if (k >= nmax) nmax = k + 1; } }
  if (nmax > cap) { cap = nmax * 2; VX = new Float32Array(cap * 6); VC = new Uint32Array(cap); VS = new Int32Array(cap); VO = new Uint8Array(cap); UVB = new Uint8Array(cap); }   // VX 每頂點 x y z u v iw
  if (!tl) loadXform(q + 58, u32[q + 69], u32[q + 70], u32[q + 71]);
  const VXl = VX, VCl = VC, VSl = VS, VOl = VO, f32l = f32, u32l = u32, u16l = u16;
  /* 非索引時引用到的就是全部頂點，UV 範圍檢查併進下面迴圈免再掃一遍；索引時引用子集，維持分開檢查 */
  const checkUV = !ip && g_kind && to >= 0;
  const limUV = (g_texflags & 3) ? 16000 - Math.max(g_tw, g_th) : 16000;
  /* 索引路徑：UV 是否超界在填頂點時順手算成旗標（每頂點一次），引用掃描只查位元組，
   * 不再每索引重算浮點乘法與比較（引用數常多於頂點數、且重複引用同一頂點）。 */
  const uvFlag = ip && g_kind && to >= 0;
  prepZIn = true;
  /* 常見組合特化：已轉換頂點（tl）＋有顏色＋有貼圖座標（D3D TL 頂點常態），分支全在迴圈外決定。
   * so 有無、uvFlag 有無各一版；其餘走下面通用迴圈，語意逐項相同。 */
  if (tl && co >= 0 && to >= 0 && !checkUV) {
    const twl = g_tw, thl = g_th;
    if (so >= 0) for (let i = 0, p = vp >>> 2, o = 0; i < nmax; i++, p += st, o += 6) {
      const iw = f32l[p + 3], z = f32l[p + 2];
      VXl[o] = f32l[p]; VXl[o + 1] = f32l[p + 1]; VXl[o + 2] = z; VXl[o + 5] = iw > 0 && iw < 1e30 ? iw : 1; VOl[i] = iw < 0 ? 0 : 1;
      if (prepZIn && !(iw < 0) && !(z >= 0 && z <= 1)) prepZIn = false;
      VCl[i] = u32l[p + coW]; VSl[i] = u32l[p + soW] & 0xFFFFFF;
      const u = f32l[p + toW], v = f32l[p + toW + 1]; VXl[o + 3] = u; VXl[o + 4] = v;
      if (uvFlag) { const uu = u * twl, vv = v * thl; UVB[i] = !(iw < 0) && !(uu > -limUV && uu < limUV && vv > -limUV && vv < limUV) ? 1 : 0; }
    } else for (let i = 0, p = vp >>> 2, o = 0; i < nmax; i++, p += st, o += 6) {
      const iw = f32l[p + 3], z = f32l[p + 2];
      VXl[o] = f32l[p]; VXl[o + 1] = f32l[p + 1]; VXl[o + 2] = z; VXl[o + 5] = iw > 0 && iw < 1e30 ? iw : 1; VOl[i] = iw < 0 ? 0 : 1;
      if (prepZIn && !(iw < 0) && !(z >= 0 && z <= 1)) prepZIn = false;
      VCl[i] = u32l[p + coW]; VSl[i] = 0;
      const u = f32l[p + toW], v = f32l[p + toW + 1]; VXl[o + 3] = u; VXl[o + 4] = v;
      if (uvFlag) { const uu = u * twl, vv = v * thl; UVB[i] = !(iw < 0) && !(uu > -limUV && uu < limUV && vv > -limUV && vv < limUV) ? 1 : 0; }
    }
  } else for (let i = 0, p = vp >>> 2, o = 0; i < nmax; i++, p += st, o += 6) {
    if (tl) { const iw = f32l[p + 3]; VXl[o] = f32l[p]; VXl[o + 1] = f32l[p + 1]; VXl[o + 2] = f32l[p + 2]; VXl[o + 5] = iw > 0 && iw < 1e30 ? iw : 1; VOl[i] = iw < 0 ? 0 : 1; }
    else if (xform(f32l[p], f32l[p + 1], f32l[p + 2])) { VXl[o] = ox; VXl[o + 1] = oy; VXl[o + 2] = oz; VXl[o + 5] = ow > 0 && ow < 1e30 ? ow : 1; VOl[i] = 1; } else VOl[i] = 0;
    if (VOl[i] && !(VXl[o + 2] >= 0 && VXl[o + 2] <= 1)) prepZIn = false;
    VCl[i] = co >= 0 ? u32l[p + coW] : 0xFFFFFFFF; VSl[i] = so >= 0 ? u32l[p + soW] & 0xFFFFFF : 0;
    if (to >= 0) { VXl[o + 3] = f32l[p + toW]; VXl[o + 4] = f32l[p + toW + 1]; } else { VXl[o + 3] = 0; VXl[o + 4] = 0; }
    if (checkUV && VOl[i]) { const u = VXl[o + 3] * g_tw, v = VXl[o + 4] * g_th; if (!(u > -limUV && u < limUV && v > -limUV && v < limUV)) return -1; }
    else if (uvFlag) { const u = VXl[o + 3] * g_tw, v = VXl[o + 4] * g_th; UVB[i] = VOl[i] && !(u > -limUV && u < limUV && v > -limUV && v < limUV) ? 1 : 0; }
  }
  /* UVB 檢查融進下面三角形迴圈（a/b/c 已讀出，免第二趟掃索引）；type4 尾端不足一顆
   * 三角形的索引仍照舊檢查，語意與逐索引掃描相同。 */
  if (n > tcap) { tcap = n * 2; TI = new Uint32Array(tcap * 3); TB = new Int32Array(tcap * 4); }
  let nt = 0, nvMax = 0, bx0 = 1 << 30, by0 = 1 << 30, bx1 = 0, by1 = 0; const step = type === 4 ? 3 : 1;
  const TIl = TI, TBl = TB, swl = g_sw;
  /* 常見組合特化：索引三角形清單（type4＋ip），免每三角形判 type/ip；其餘走通用迴圈 */
  if (type === 4 && ip) for (let i = 0, t3 = 0, t4 = 0; i + 2 < n; i += 3) {
    const a = u16l[ip + i], b = u16l[ip + i + 1], c = u16l[ip + i + 2];
    if (uvFlag && (UVB[a] | UVB[b] | UVB[c])) return -1;
    if (!(VOl[a] & VOl[b] & VOl[c])) continue;
    const A = a * 6, B = b * 6, C = c * 6, ax = VXl[A], ay = VXl[A + 1], bx = VXl[B], by = VXl[B + 1], cx = VXl[C], cy = VXl[C + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area || area !== area || (cull === 3 && area < 0) || (cull === 2 && area > 0)) continue;
    /* 外框手算夾取，免每三角形 12 次 Math 呼叫；與 trunc 後夾 0..sw/sh 等價
     * （負值夾 0、大於上限夾上限，NaN 已被 area 檢查擋下）。 */
    let mnx = ax < bx ? ax : bx; if (cx < mnx) mnx = cx;
    let mxx = ax > bx ? ax : bx; if (cx > mxx) mxx = cx;
    let mny = ay < by ? ay : by; if (cy < mny) mny = cy;
    let mxy = ay > by ? ay : by; if (cy > mxy) mxy = cy;
    const x0 = mnx <= 0 ? 0 : mnx >= swl ? swl : mnx | 0, x1 = mxx < 0 ? 0 : mxx >= swl - 1 ? swl : (mxx | 0) + 1;
    const y0 = mny <= 0 ? 0 : mny >= sh ? sh : mny | 0, y1 = mxy < 0 ? 0 : mxy >= sh - 1 ? sh : (mxy | 0) + 1;
    if (x0 >= x1 || y0 >= y1) continue;
    TIl[t3] = a; TIl[t3 + 1] = b; TIl[t3 + 2] = c; TBl[t4] = x0; TBl[t4 + 1] = x1; TBl[t4 + 2] = y0; TBl[t4 + 3] = y1; nt++; t3 += 3; t4 += 4;
    const m = a > b ? (a > c ? a : c) : (b > c ? b : c); if (m >= nvMax) nvMax = m + 1;
    if (x0 < bx0) bx0 = x0; if (x1 > bx1) bx1 = x1; if (y0 < by0) by0 = y0; if (y1 > by1) by1 = y1;
  } else for (let i = 0; i + 2 < n; i += step) {
    let a = i, b = i + 1, c = i + 2;
    if (type === 5) { b = i + 1 + (i & 1); c = i + 2 - (i & 1); } else if (type === 6) a = 0;
    if (ip) { a = u16l[ip + a]; b = u16l[ip + b]; c = u16l[ip + c]; if (uvFlag && (UVB[a] | UVB[b] | UVB[c])) return -1; }
    if (!(VOl[a] & VOl[b] & VOl[c])) continue;
    const A = a * 6, B = b * 6, C = c * 6, ax = VXl[A], ay = VXl[A + 1], bx = VXl[B], by = VXl[B + 1], cx = VXl[C], cy = VXl[C + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area || area !== area || (cull === 3 && area < 0) || (cull === 2 && area > 0)) continue;
    /* 外框手算夾取，免每三角形 12 次 Math 呼叫；與 trunc 後夾 0..sw/sh 等價
     * （負值夾 0、大於上限夾上限，NaN 已被 area 檢查擋下）。 */
    let mnx = ax < bx ? ax : bx; if (cx < mnx) mnx = cx;
    let mxx = ax > bx ? ax : bx; if (cx > mxx) mxx = cx;
    let mny = ay < by ? ay : by; if (cy < mny) mny = cy;
    let mxy = ay > by ? ay : by; if (cy > mxy) mxy = cy;
    const x0 = mnx <= 0 ? 0 : mnx >= swl ? swl : mnx | 0, x1 = mxx < 0 ? 0 : mxx >= swl - 1 ? swl : (mxx | 0) + 1;
    const y0 = mny <= 0 ? 0 : mny >= sh ? sh : mny | 0, y1 = mxy < 0 ? 0 : mxy >= sh - 1 ? sh : (mxy | 0) + 1;
    if (x0 >= x1 || y0 >= y1) continue;
    TIl[nt * 3] = a; TI[nt * 3 + 1] = b; TI[nt * 3 + 2] = c; TBl[nt * 4] = x0; TB[nt * 4 + 1] = x1; TB[nt * 4 + 2] = y0; TB[nt * 4 + 3] = y1; nt++;
    const m = a > b ? (a > c ? a : c) : (b > c ? b : c); if (m >= nvMax) nvMax = m + 1;
    if (x0 < bx0) bx0 = x0; if (x1 > bx1) bx1 = x1; if (y0 < by0) by0 = y0; if (y1 > by1) by1 = y1;
  }
  if (uvFlag && (type === 4 || n < 3)) for (let i = type === 4 && n >= 3 ? n - (n % 3) : 0; i < n; i++) if (UVB[u16l[ip + i]]) return -1;   // 尾端不足一顆／n<3 的索引
  prepNv = nvMax; prepBBox[0] = bx0; prepBBox[1] = by0; prepBBox[2] = bx1; prepBBox[3] = by1;
  return nt;
}
function batch(buffer, base, paramPtr) {
  const nt = prepare(buffer, base, paramPtr);
  if (nt < 0) return 0xFFFFFFFF;
  stats.tris += nt;
  let px = 0;
  for (let t = 0; t < nt; t++) {
    const a = TI[t * 3], b = TI[t * 3 + 1], c = TI[t * 3 + 2], x0 = TB[t * 4], x1 = TB[t * 4 + 1], y0 = TB[t * 4 + 2], y1 = TB[t * 4 + 3];
    const A = a * 6, B = b * 6, C = c * 6, ax = VX[A], ay = VX[A + 1], bx = VX[B], by = VX[B + 1], cx = VX[C], cy = VX[C + 1];
    if (kernel && g_blend < 256) { px += kernel(paramPtr, x0, x1, y0, y1, ax, ay, VX[A + 2], VC[a], VX[A + 3], VX[A + 4], VS[a],
      bx, by, VX[B + 2], VC[b], VX[B + 3], VX[B + 4], VS[b], cx, cy, VX[C + 2], VC[c], VX[C + 3], VX[C + 4], VS[c], VX[A + 5], VX[B + 5], VX[C + 5]); continue; }
    px += tri(x0, x1, y0, y1, ax, ay, VX[A + 2], VC[a], VX[A + 3], VX[A + 4], VS[a],
      bx, by, VX[B + 2], VC[b], VX[B + 3], VX[B + 4], VS[b], cx, cy, VX[C + 2], VC[c], VX[C + 3], VX[C + 4], VS[c], VX[A + 5], VX[B + 5], VX[C + 5]);
  }
  return px;
}

/* ---- 顯示卡（raster_webgl.js）：把一次繪圖整理成「頂點陣列＋三角形清單＋狀態字組」 ---- */
const collectScratch = { q: 0, nt: 0, nv: 0, ti: null, tb: null, vx: null, vc: null, vs: null, bbox: null, zIn: true };
function collect(buffer, base, paramPtr, single) {
  views(buffer, base); const q = paramPtr >>> 2;
  let d;
  if (!single) {
    const nt = prepare(buffer, base, paramPtr);
    if (nt < 0) return null;
    /* 回傳物件重用 scratch（vx/ti 本來就是 scratch，下次 collect 就覆寫，呼叫端不可留存） */
    d = collectScratch;
    d.q = q; d.nt = nt; d.nv = prepNv; d.ti = TI; d.tb = TB; d.vx = VX; d.vc = VC; d.vs = VS;
    d.bbox = nt ? prepBBox : null; d.zIn = prepZIn;   // vx 每頂點 6 個：x y z u v iw
  } else {
    setup(q);
    const vx = new Float32Array(18), vc = new Uint32Array(3), vs = new Uint32Array(3);
    const hasIw = u32[q + 75] === IW_MAGIC;
    for (let i = 0; i < 3; i++) { const o = q + 24 + i * 6; vx.set([f32[o], f32[o + 1], f32[o + 2], f32[o + 4], f32[o + 5], hasIw ? saneIw(f32[q + 72 + i]) : 1], i * 6); vc[i] = u32[o + 3]; vs[i] = u32[q + 43 + i] & 0xFFFFFF; }
    d = { q, nt: 1, nv: 3, ti: Uint32Array.of(0, 1, 2), tb: Int32Array.of(i32[q + 20], i32[q + 21], i32[q + 22], i32[q + 23]), vx, vc, vs,
      zIn: vx[2] >= 0 && vx[2] <= 1 && vx[8] >= 0 && vx[8] <= 1 && vx[14] >= 0 && vx[14] <= 1 };
  }
  /* 顯示卡路徑：WRAPU／V unwrap 是逐三角形的，共享頂點做不到，展開成每三角形 3 個頂點再 unwrap；
   * TEXTUREPERSPECTIVE 關（仿射）把 iw 全設 1，著色器的透視校正就退化成仿射（同軟體 persp=0）。 */
  if (g_texflags && d.nt > 0) {
    /* 無接縫（每三角形 b/c 對 a 的 unwrap 平移量全為 0）時展開只是複製：先掃平移量，
     * 全零就免展開、共享頂點原樣送（仿射只需把 iw 原地設 1，VX 是 scratch、下次 prepare 重寫）。
     * 有接縫才走下面展開；掃描遇第一個平移就停，額外成本遠小於展開。 */
    const fl0 = g_texflags;
    if (!(fl0 & 3)) {   // 純仿射
      for (let i = 5, n5 = d.nv * 6; i < n5; i += 6) d.vx[i] = 1;
      stats.texExpandSkip = (stats.texExpandSkip || 0) + 1;
      return d;
    }
    {
      const svx0 = d.vx, sti0 = d.ti, wu0 = !!(fl0 & 1), wv0 = !!(fl0 & 2);
      let seam = false;
      /* floor(df+0.5)!==0 等價 df>=0.5 或 df<-0.5（再加 -16..16 範圍），免 Math.floor */
      for (let t3 = 0, n3 = d.nt * 3; t3 < n3; t3 += 3) {
        const a0 = sti0[t3] * 6, au0 = svx0[a0 + 3], av0 = svx0[a0 + 4];
        const b0 = sti0[t3 + 1] * 6, c0 = sti0[t3 + 2] * 6;
        if (wu0) { let df = au0 - svx0[b0 + 3]; if (df > -16 && df < 16 && (df >= 0.5 || df < -0.5)) { seam = true; break; }
          df = au0 - svx0[c0 + 3]; if (df > -16 && df < 16 && (df >= 0.5 || df < -0.5)) { seam = true; break; } }
        if (wv0) { let df = av0 - svx0[b0 + 4]; if (df > -16 && df < 16 && (df >= 0.5 || df < -0.5)) { seam = true; break; }
          df = av0 - svx0[c0 + 4]; if (df > -16 && df < 16 && (df >= 0.5 || df < -0.5)) { seam = true; break; } }
      }
      if (!seam) {
        if (fl0 & 4) for (let i = 5, n5 = d.nv * 6; i < n5; i += 6) d.vx[i] = 1;
        stats.texExpandSkip = (stats.texExpandSkip || 0) + 1;
        return d;
      }
    }
    stats.texExpand = (stats.texExpand || 0) + 1;
    const nv = d.nt * 3;
    if (nv > xcap) { xcap = nv * 2; xvx = new Float32Array(xcap * 6); xvc = new Uint32Array(xcap); xvs = new Uint32Array(xcap); xti = new Uint32Array(xcap); }
    const vx = xvx, vc = xvc, vs = xvs, ti = xti;
    /* 手抄 6 個浮點，不用 subarray+set：每頂點少一個 view 物件（500 批×24 頂點時這是 collect 的大項）。
     * unwrap inline（同 unwrap1 算式）、首頂點對自己 unwrap 是恆等免算，旗標先拆成布林。 */
    const svx = d.vx, svc = d.vc, svs = d.vs, sti = d.ti, fl = g_texflags;
    const wu = !!(fl & 1), wv = !!(fl & 2), aff = !!(fl & 4);
    for (let t = 0, t3 = 0; t < d.nt; t++, t3 += 3) {
      const a = sti[t3] * 6, au = svx[a + 3], av = svx[a + 4];
      for (let k = 0; k < 3; k++) {
        const s = sti[t3 + k], so = s * 6, o = (t3 + k) * 6;
        vx[o] = svx[so]; vx[o + 1] = svx[so + 1]; vx[o + 2] = svx[so + 2];
        let u = svx[so + 3], v = svx[so + 4];
        if (k) {
          if (wu) { const df = au - u; if (df > -16 && df < 16) u += Math.floor(df + 0.5); }
          if (wv) { const df = av - v; if (df > -16 && df < 16) v += Math.floor(df + 0.5); }
        }
        vx[o + 3] = u; vx[o + 4] = v;
        vx[o + 5] = aff ? 1 : svx[so + 5];
        vc[t3 + k] = svc[s]; vs[t3 + k] = svs[s]; ti[t3 + k] = t3 + k;
      }
    }
    d.nv = nv; d.ti = ti; d.vx = vx; d.vc = vc; d.vs = vs; return d;   // q/nt/tb/bbox/zIn 不變，scratch 原地換展開後的陣列
  }
  return d;
}

let xcap = 0, xvx, xvc, xvs, xti;
/* ---- 頂點緩衝轉換（eax=PV_MAGIC）：與 ddraw_shim.c 的 vb_transform 一致 ----
 * 0 來源 1 來源步距 2 個數 3 目的 4 目的步距 5 來源顏色 6 來源鏡面 7 目的顏色 8 目的鏡面 9 來源貼圖 10 目的貼圖 11 貼圖浮點數 12..22 視埠與裁剪範圍 23..25 矩陣 */
function pv(buffer, base, paramPtr) {
  views(buffer, base); const q = paramPtr >>> 2;
  const ss = u32[q + 1] >>> 2, n = u32[q + 2], ds = u32[q + 4] >>> 2, sc = i32[q + 5], sp = i32[q + 6], dc = i32[q + 7], dp = i32[q + 8], st = i32[q + 9], dt = i32[q + 10], nt = i32[q + 11];
  loadXform(q + 12, u32[q + 23], u32[q + 24], u32[q + 25]);
  for (let i = 0, a = u32[q] >>> 2, o = u32[q + 3] >>> 2; i < n; i++, a += ss, o += ds) {
    let col = sc >= 0 ? u32[a + (sc >> 2)] : 0xFFFFFFFF; const spec = sp >= 0 ? u32[a + (sp >> 2)] : 0;
    if (xform(f32[a], f32[a + 1], f32[a + 2])) { f32[o] = ox; f32[o + 1] = oy; f32[o + 2] = oz; f32[o + 3] = ow; }
    else { f32[o] = 0; f32[o + 1] = 0; f32[o + 2] = 0; f32[o + 3] = -1; col &= 0x00FFFFFF; }
    if (dc >= 0) u32[o + (dc >> 2)] = col;
    if (dp >= 0) u32[o + (dp >> 2)] = spec;
    for (let k = 0; k < nt; k++) u32[o + (dt >> 2) + k] = u32[a + (st >> 2) + k];
  }
  return n;
}

const stats = { sync: {}, frames: 0, tris: 0, batches: 0, pvVerts: 0, ms: 0, pixels: 0, errors: 0, lastError: null, fallbacks: {}, ringKnocks: 0, ringEntries: 0 };   // fallbacks[原因]＝{ batches 整批退回次數, tris 其三角形數, slow 逐點畫的三角形數 }

/* ---- 顯示卡（預設關閉）：WINE_RASTER_GL=1 每次繪圖後讀回；=lazy 只在客體敲門（FLUSH_MAGIC）時讀回，需要轉接層配合 ---- */
let gpu, gpuDraws = 0;
function openGpu() {
  /* globalThis.__wineRasterGl＝量測工具（gfx-idiom/gl-run）直接指定模式：打包後的 Worker 看不到外面的環境變數 */
  const want = globalThis.__wineRasterGl || (typeof process !== 'undefined' && process.env && process.env.WINE_RASTER_GL);
  if (!want || want === '0') return null;
  try {
    /* 快速選項見 raster_webgl.js；WINE_RASTER_GL_FAST 可覆寫（逗號分隔，空字串＝全關，即逐位元仿軟體的畫法） */
    const list = process.env.WINE_RASTER_GL_FAST === undefined ? 'spec,zpos,hwtex' : process.env.WINE_RASTER_GL_FAST;
    const fast = Object.fromEntries(list.split(',').filter(Boolean).map((k) => [k, true]));
    const r = require('./raster_webgl.js').createRenderer({ mode: want === 'lazy' ? 'lazy' : 'each', host: module.exports, fast });
    if (r) { r.strict = true; stats.glContext = r.gl; globalThis.__wineRasterStats = r.stats; }   // v881 stall log reads gpu segment stats   // 轉接層自報會敲門之前，每次繪圖後照樣讀回
    stats.gl = r ? r.stats : 'WebGL2 不可用';
    console.log('raster_host: ' + (r ? '顯示卡繪圖（' + r.mode + '）' + r.stats.renderer : 'WebGL2 不可用，用軟體'));
    return r;
  } catch (e) { stats.gl = String((e && e.message) || e); console.error('raster_host: 顯示卡初始化失敗，用軟體：' + stats.gl); return null; }
}
/* 回傳 null＝這次要走軟體（顯示卡畫面已讀回記憶體） */
function gpuDraw(buffer, base, ptr, single) {
  try {
    const d = collect(buffer, base, ptr, single);
    if (!d) return 0xFFFFFFFF;
    if (gpu.draw(buffer, base, ptr, d, single)) {
      // 前幾十次檢查 GL 錯誤（會同步等顯示卡，之後不查）
      if (++gpuDraws <= 32) { const err = gpu.gl.getError(); if (err) throw new Error('WebGL 錯誤 0x' + err.toString(16)); }
      stats.tris += d.nt; return 0;
    }
    gpu.flush(buffer, base); return null;
  } catch (e) {
    stats.errors++; stats.lastError = String((e && e.stack) || e); console.error('raster_host: 顯示卡停用，改用軟體：' + stats.lastError);
    try { gpu.flush(buffer, base); } catch (_) { /* 讀回也失敗：只能讓下一格重畫 */ }
    gpu = null; return null;
  }
}

/* 轉接層的同步與直接呈現指令。參數（字組）：
 * SRAY 0 位址 1 長度（0＝全部） 2 只同步畫面(1)／只問顯示卡那份是否較新(2，回 2＝是) 3 呼叫端函式名（客體字串，統計用）
 * SRAC 0 種類(1 畫面 2 深度) 1 位址 2 寬 3 高 4 pitch 5 bpp 6 值（畫面原始像素；深度浮點位元） 7..10 矩形 x0 y0 x1 y1
 * SRAK 0 來源 1 目的 2 寬 3 高 4 pitch 5 bpp 6..11 sx sy dx dy 寬 高
 * SRAP 0 位址 1 寬 2 高 3 pitch 4 bpp 5..8 目的地 x y 寬 高（螢幕座標） 9 目的視窗 hwnd
 * SRAD 0 位址 1 長度
 * SRAX（縮放／色鍵搬移）0..3 來源位址 寬 高 pitch 4..7 目的同上 8 bpp 9..12 來源矩形 13..16 目的矩形（x y 寬 高） 17 色鍵（-1＝無）
 * SRAT（565 畫面上的文字，反鋸齒照表混色）0..3 濃度圖位址 寬 高 編號（每點 1 位元組：0 不畫，k＝對照表第 k-1 級） 4..6 對照表位址 級數 編號（每級 128 位元組：紅 32、綠 64、藍 32） 7..10 目的位址 寬 高 pitch 11..16 sx sy dx dy 寬 高；編號變了才重傳 */
/* command 參數 view 快取＋scratch 物件：ring 每顆 blit/clear 都敲一次，逐顆 new
 * Int32Array＋surf/rect 物件＋陣列是純配置。gpu.* 只即時讀這些欄位、不留存
 * （blit pair 快取複製欄位、clearRect 即時算矩形），scratch 重用安全。
 * ptr 未對齊 4 位元組時退回舊路徑（客體參數區本來就對齊）。 */
let cmdBuf = null, cmdBase = -1, cmdI32 = null, cmdF32 = null;
const cmdSurfA = { addr: 0, w: 0, h: 0, pitch: 0 }, cmdSurfB = { addr: 0, w: 0, h: 0, pitch: 0 };
const cmdRectA = [0, 0, 0, 0], cmdRectB = [0, 0, 0, 0];
const cmdTextC = { addr: 0, w: 0, h: 0, id: 0 }, cmdTextL = { addr: 0, n: 0, id: 0 }, cmdTextD = { addr: 0, w: 0, h: 0, pitch: 0 };
const cmdGeom = { w: 0, h: 0, pitch: 0, bpp: 0 };
function command(op, buffer, base, ptr) {
  if (ptr & 3) {   // 未對齊：舊路徑（正確性優先）
    const dv = new DataView(buffer, base + ptr), p = [], u = (i) => p[i] >>> 0;
    for (let i = 0; i < 18; i++) p[i] = dv.getInt32(i * 4, true);
    if (op === TEXT_MAGIC) return gpu.text(buffer, base, { addr: u(0), w: p[1], h: p[2], id: u(3) }, { addr: u(4), n: p[5], id: u(6) }, { addr: u(7), w: p[8], h: p[9], pitch: p[10] }, p[11], p[12], p[13], p[14], p[15], p[16]) ? 1 : 0;
    if (op === BLIT_MAGIC) {
      const surf = (i) => ({ addr: u(i), w: p[i + 1], h: p[i + 2], pitch: p[i + 3] });
      return gpu.blit(buffer, base, surf(0), surf(4), p[8], [p[9], p[10], p[11], p[12]], [p[13], p[14], p[15], p[16]], p[17]) ? 1 : 0;
    }
    if (op === CLEAR_MAGIC) {
      const rect = [p[7], p[8], p[9], p[10]];
      if (p[0] === 1) return gpu.clearColor(buffer, base, u(1), p[2], p[3], p[4], p[5], u(6), rect) ? 1 : 0;
      return gpu.clearDepth(buffer, base, u(1), p[2], p[3], dv.getFloat32(24, true), rect) ? 1 : 0;
    }
    // 其餘指令參數區本來就對齊，走到這裡表示異常，照對齊路徑的欄位讀法會錯位——直接不做
    return 0;
  }
  if (buffer !== cmdBuf || base !== cmdBase) {
    cmdBuf = buffer; cmdBase = base;
    const n = (buffer.byteLength - base) >>> 2;
    cmdI32 = new Int32Array(buffer, base, n); cmdF32 = new Float32Array(buffer, base, n);
  }
  const p = cmdI32, q = ptr >>> 2;
  stats.cmdFast = (stats.cmdFast || 0) + 1;
  if (op === BLIT_MAGIC) {
    cmdSurfA.addr = p[q] >>> 0; cmdSurfA.w = p[q + 1]; cmdSurfA.h = p[q + 2]; cmdSurfA.pitch = p[q + 3];
    cmdSurfB.addr = p[q + 4] >>> 0; cmdSurfB.w = p[q + 5]; cmdSurfB.h = p[q + 6]; cmdSurfB.pitch = p[q + 7];
    cmdRectA[0] = p[q + 9]; cmdRectA[1] = p[q + 10]; cmdRectA[2] = p[q + 11]; cmdRectA[3] = p[q + 12];
    cmdRectB[0] = p[q + 13]; cmdRectB[1] = p[q + 14]; cmdRectB[2] = p[q + 15]; cmdRectB[3] = p[q + 16];
    return gpu.blit(buffer, base, cmdSurfA, cmdSurfB, p[q + 8], cmdRectA, cmdRectB, p[q + 17]) ? 1 : 0;
  }
  if (op === CLEAR_MAGIC) {
    cmdRectA[0] = p[q + 7]; cmdRectA[1] = p[q + 8]; cmdRectA[2] = p[q + 9]; cmdRectA[3] = p[q + 10];
    if (p[q] === 1) return gpu.clearColor(buffer, base, p[q + 1] >>> 0, p[q + 2], p[q + 3], p[q + 4], p[q + 5], p[q + 6] >>> 0, cmdRectA) ? 1 : 0;
    return gpu.clearDepth(buffer, base, p[q + 1] >>> 0, p[q + 2], p[q + 3], cmdF32[q + 6], cmdRectA) ? 1 : 0;
  }
  if (op === TEXT_MAGIC) {
    cmdTextC.addr = p[q] >>> 0; cmdTextC.w = p[q + 1]; cmdTextC.h = p[q + 2]; cmdTextC.id = p[q + 3] >>> 0;
    cmdTextL.addr = p[q + 4] >>> 0; cmdTextL.n = p[q + 5]; cmdTextL.id = p[q + 6] >>> 0;
    cmdTextD.addr = p[q + 7] >>> 0; cmdTextD.w = p[q + 8]; cmdTextD.h = p[q + 9]; cmdTextD.pitch = p[q + 10];
    return gpu.text(buffer, base, cmdTextC, cmdTextL, cmdTextD, p[q + 11], p[q + 12], p[q + 13], p[q + 14], p[q + 15], p[q + 16]) ? 1 : 0;
  }
  if (op === FLUSH_MAGIC) {
    if (p[q + 2] === 2) return gpu.ahead(p[q] >>> 0, p[q + 1] >>> 0) ? 2 : 1;   // 只問：顯示卡那份是不是比客體新（不讀回）
    const g = gpu.stats, n = g.colorReads + g.zReads;
    gpu.flush(buffer, base, p[q + 2] ? 'color' : undefined, p[q] >>> 0, p[q + 1] >>> 0);
    let why = ''; const wa = p[q + 3] >>> 0;
    for (let a = base + wa, m = new Uint8Array(buffer), i = 0; wa && i < 40 && m[a + i]; i++) why += String.fromCharCode(m[a + i]);
    const t = stats.sync[why] || (stats.sync[why] = { calls: 0, reads: 0 }); t.calls++; t.reads += g.colorReads + g.zReads - n;
    return 1;
  }
  if (op === DISCARD_MAGIC) { gpu.discard(p[q] >>> 0, p[q + 1] >>> 0); return 1; }
  if (op === COPY_MAGIC) return gpu.copy(buffer, base, p[q] >>> 0, p[q + 1] >>> 0, p[q + 2], p[q + 3], p[q + 4], p[q + 5], p[q + 6], p[q + 7], p[q + 8], p[q + 9], p[q + 10], p[q + 11]) ? 1 : 0;
  /* 呈現：要有人接手把畫布放到畫面上（globalThis.__wineRasterPresent），否則讓客體照原路呈現 */
  const show = globalThis.__wineRasterPresent;
  if (!show) { gpu.flush(buffer, base, 'color', p[q] >>> 0, (p[q + 3] >>> 0) * (p[q + 2] >>> 0)); return 0; }
  /* 帶現在的尺寸去認表面：同位址的舊尺寸（切解析度前）不可呈現。認不到就先把顯示卡內容
   * 同步回客體這段範圍，客體自己呈現才不會拿到舊畫面。 */
  cmdGeom.w = p[q + 1]; cmdGeom.h = p[q + 2]; cmdGeom.pitch = p[q + 3]; cmdGeom.bpp = p[q + 4];
  if (!gpu.presentSurface(buffer, base, p[q] >>> 0, p[q + 10] >>> 0, cmdGeom)) {
    gpu.flush(buffer, base, 'color', p[q] >>> 0, (p[q + 3] >>> 0) * (p[q + 2] >>> 0)); show(null); return 0; }
  stats.frames++; show(gpu.gl.canvas, { x: p[q + 5], y: p[q + 6], width: p[q + 7], height: p[q + 8], hwnd: p[q + 9] >>> 0 });
  return 1;
}

/** 掛上中斷掛鉤，並在每個時間片重寫旗標（客體初始化記憶體可能清掉那一頁）。 */
let conv = null;
function useConv(memory) {
  conv = null;
  try { if (memory) conv = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(atob(require('./conv565_kernel.js')), (c) => c.charCodeAt(0))), { env: { memory } }).exports.conv565; } catch (e) { stats.convError = String(e && e.message || e); }
  return !!conv;
}
// 目的範圍：Wine 的資料堆整片帶執行權限（rangeCheck 寫入時會一律拒絕），這裡改看「可寫」與「沒有已知的自我修改頁」；
// 若該處真的有翻譯過的區塊，分派器每次進入前比對原始位元組，仍會發現。
function writeCheck(cpu, addr, bytes) {
  const why = rangeCheck(cpu, addr, bytes, false);
  if (why) return why;
  for (let p = addr >>> 12, last = (addr + bytes - 1) >>> 12; p <= last; p++) {
    if (cpu.pageProt && !(cpu.prot[p] & 2)) return 'prot';
    if (cpu.smcPages && cpu.smcPages.has(p)) return 'code';
  }
  return null;
}
// 回傳字串＝退回原因（客體照原迴圈做），null＝已做
function present565(cpu, q) {
  if (!conv) return 'no-kernel';
  const dv = cpu.dv, src = dv.getUint32(q, true), pitch = dv.getUint32(q + 4, true), dst = dv.getUint32(q + 8, true), w = dv.getUint32(q + 12, true), h = dv.getUint32(q + 16, true);
  if (!w || !h || w > 8192 || h > 8192) return 'size';
  const why = rangeCheck(cpu, src, (h - 1) * pitch + w * 2, false) || writeCheck(cpu, dst, w * h * 4);
  if (why) return why;
  conv(src, pitch, dst, w, h);
  return null;
}
function attach(cpu) {
  const flag = () => {
    if (!cpu.dv || cpu.dv.byteLength <= BLENDX_FLAG_ADDR + 4) return;
    cpu.dv.setUint32(FLAG_ADDR, MAGIC, true); cpu.dv.setUint32(BATCH_FLAG_ADDR, BATCH_MAGIC, true); cpu.dv.setUint32(WHY_FLAG_ADDR, WHY_MAGIC, true); cpu.dv.setUint32(BLENDX_FLAG_ADDR, BLENDX_MAGIC, true);
    cpu.dv.setUint32(RING_FLAG_ADDR, RING_MAGIC, true);
    cpu.dv.setUint32(FLUSH_FLAG_ADDR, gpu && gpu.mode === 'lazy' ? FLUSH_MAGIC : 0, true);   // 轉接層看到 FLUSH 旗標才敲 SRAY 等指令
    if (conv) cpu.dv.setUint32(CONV_FLAG_ADDR, CONV_MAGIC, true);
    if (gpu) gpu.strict = cpu.dv.getUint32(SYNC_FLAG_ADDR, true) !== SYNC_MAGIC;   // 舊轉接層不會敲門：每次繪圖後讀回
  };
  if (cpu.opt && !cpu.faPresentReg) { cpu.faPresentReg = true; cpu.opt.register({ id: 'draw.present565', kind: 'draw', site: 'hostcall', example: 'patterns/scene3d_overlay2d' }); }
  if (cpu.memory && cpu.dv && cpu.dv.buffer === cpu.memory.buffer && cpu.dv.byteOffset === 0) useConv(cpu.memory);
  flag();
  if (cpu.faRasterWrapped || !cpu.onInt) return;
  cpu.faRasterWrapped = true;
  if (cpu.memory && cpu.dv.buffer === cpu.memory.buffer && cpu.dv.byteOffset === 0) { useKernel(cpu.memory); scan = require('./mem_scan.js').forMemory(cpu.memory); }
  if (gpu === undefined) gpu = openGpu();
  // 畫面內容存檔時都在客體記憶體裡，所以存檔與讀檔的環境一邊有顯示卡、一邊沒有也能互通
  (cpu.saveParts || (cpu.saveParts = [])).push({ name: 'raster', save: () => (gpu ? gpu.saveState(cpu.dv.buffer, cpu.dv.byteOffset) : null), load: (d) => { if (gpu) gpu.loadState(cpu.dv.buffer, cpu.dv.byteOffset, d || { colors: [], depths: [], last: -1 }); } });
  const oi = cpu.onInt;
  cpu.onInt = (vec, c) => {
    const op = cpu.S[0] >>> 0;
    if (vec === 0xfa && op === CONV_MAGIC) {
      let done = 0;
      if (!cpu.opt || cpu.opt.enabled('draw.present565')) {
        const why = present565(cpu, cpu.S[3] >>> 0);
        if (why) { if (cpu.opt) cpu.opt.fallback('draw.present565', why); }
        else { done = 1; if (cpu.opt) cpu.opt.hit('draw.present565', 1, 0); }
      }
      cpu.S[0] = done; return undefined;
    }
    if (vec === 0xfa && (op === FLUSH_MAGIC || op === CLEAR_MAGIC || op === COPY_MAGIC || op === PRESENT_MAGIC || op === DISCARD_MAGIC || op === BLIT_MAGIC || op === TEXT_MAGIC)) {
      let r = 0;
      const rec = globalThis.__faRasterRec;
      if (rec && rec.beforeCommand) rec.beforeCommand(op, cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0);
      if (gpu) {
        try { r = command(op, cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0); if (gpu.gl.isContextLost()) throw new Error('WebGL 內容遺失'); }
        catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); console.error('raster_host: 顯示卡停用，改用軟體：' + stats.lastError); gpu = null; r = 0; if (globalThis.__wineRasterPresent) globalThis.__wineRasterPresent(null); }
      }
      if (rec && rec.afterCommand) rec.afterCommand(r);
      cpu.S[0] = r; return undefined;
    }
    if (vec === 0xfa && op === RING_MAGIC) {
      // 客體 ring：多批 D3D batch／2D blit／clear 累積後一次敲門，逐 entry 照原路徑執行（順序不變）
      const head = cpu.S[3] >>> 0;
      /* ring header/entry 種類改 Uint32Array view 讀（DataView getUint32 逐顆呼叫貴）；
       * view 依 buffer/base 快取，記憶體長大換 buffer 自動重建；head 未對齊退回 DataView。 */
      let ringView = null, count;
      if (!(head & 3)) {
        if (cpu.dv.buffer !== cmdBuf || cpu.dv.byteOffset !== cmdBase) {
          cmdBuf = cpu.dv.buffer; cmdBase = cpu.dv.byteOffset;
          const n = (cmdBuf.byteLength - cmdBase) >>> 2;
          cmdI32 = new Int32Array(cmdBuf, cmdBase, n); cmdF32 = new Float32Array(cmdBuf, cmdBase, n);
        }
        ringView = cmdI32; count = ringView[head >>> 2] >>> 0;
      } else count = cpu.dv.getUint32(head, true);
      const t0 = performance.now(); let total = 0;
      stats.ringKnocks++; stats.ringEntries += count;
      try {
        for (let i = 0; i < count; i++) {
          const e = head + 16 + i * 320, kind = ringView ? ringView[e >>> 2] : cpu.dv.getUint32(e, true), pp = e + 4;
          const rec = globalThis.__faRasterRec;
          if (kind === 1) {
            if (rec) rec.before(BATCH_MAGIC, cpu.dv.buffer, cpu.dv.byteOffset, pp);
            const g = gpu ? gpuDraw(cpu.dv.buffer, cpu.dv.byteOffset, pp, false) : null;
            const n = g !== null ? g : batch(cpu.dv.buffer, cpu.dv.byteOffset, pp);
            if (rec) rec.after(n);
            stats.batches++; if (n !== 0xFFFFFFFF) { total += n; stats.pixels += n; }
          } else if (kind === 2 || kind === 3) {
            const cop = kind === 2 ? BLIT_MAGIC : CLEAR_MAGIC;
            if (rec && rec.beforeCommand) rec.beforeCommand(cop, cpu.dv.buffer, cpu.dv.byteOffset, pp);
            let r = 0;
            if (gpu) { r = command(cop, cpu.dv.buffer, cpu.dv.byteOffset, pp); total += r; }
            if (rec && rec.afterCommand) rec.afterCommand(r);
          }
        }
      } catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); console.error('raster_host ring: ' + stats.lastError); }
      stats.ms += performance.now() - t0;
      cpu.S[0] = total; return undefined;
    }
    if (vec === 0xfa && op === WHY_MAGIC) {
      const p = cpu.S[3] >>> 0, id = WHY[cpu.dv.getUint32(p, true)] || '其他', f = stats.fallbacks[id] || (stats.fallbacks[id] = { batches: 0, tris: 0, slow: 0 });
      if (cpu.dv.getUint32(p + 4, true)) { f.batches++; f.tris += cpu.dv.getUint32(p + 8, true); } else f.slow++;
      cpu.S[0] = 1; return undefined;
    }
    if (vec !== 0xfa || (op !== MAGIC && op !== BATCH_MAGIC && op !== PV_MAGIC)) return oi(vec, c);
    const rec = globalThis.__faRasterRec;   // 錄製器（tools/raster-replay/recorder.js）只有預載時才存在
    if (rec) rec.before(op, cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0);
    let n = 0; const t0 = performance.now();
    try { const g = gpu && op !== PV_MAGIC ? gpuDraw(cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0, op === MAGIC) : null;
      n = g !== null ? g : (op === BATCH_MAGIC ? batch : op === PV_MAGIC ? pv : draw)(cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0);
      if (op === MAGIC) stats.tris++; else if (op === BATCH_MAGIC) stats.batches++; else stats.pvVerts += n;
      if (op !== PV_MAGIC && n !== 0xFFFFFFFF) stats.pixels += n; stats.ms += performance.now() - t0; }
    catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); if (stats.errors === 1) console.error('raster_host: ' + stats.lastError); }
    if (rec) rec.after(n);
    cpu.S[0] = n;
    return undefined;
  };
  const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
  /* 量測工具可掛 globalThis.__wineRasterTick(stats)：每個時間片之間呼叫（客體同步迴圈裡計時器不會觸發） */
  if (rs) cpu.runSlice = (eip, budget) => { flag(); if (globalThis.__wineRasterTick) globalThis.__wineRasterTick(stats); return rs(eip, budget); };
}

module.exports = { attach, useConv, present565, CONV_MAGIC, CONV_FLAG_ADDR, useKernel, draw, batch, pv, collect, texel, scan: () => scan, stats, MAGIC, FLAG_ADDR, PARAM_WORDS, RING_MAGIC, RING_FLAG_ADDR };
