'use strict';
/* ddraw 轉接層的三角形由宿主繪製（客體每像素要跑數百個指令，宿主直接畫快兩個數量級，不需顯示卡）。
 * 開關：attach 在客體位址 0x00f0119c 寫魔數；轉接層看到才改用本檔。
 * 敲門：int 0xfa，eax=魔數 ebx=參數區位址；回傳 eax=通過深度測試的像素數。
 * 參數區版面要和 tools/ddraw-shim/ddraw_shim.c 的 dev_tri_host 一致；演算法同該檔的 dev_tri_fast。 */
const MAGIC = 0x46415253;   // 'SRAF'
const FLAG_ADDR = 0x00f0119c;
const PARAM_WORDS = 46;

const T5 = new Uint8Array(32); for (let i = 0; i < 32; i++) T5[i] = (i * 255 / 31) | 0;
const T6 = new Uint8Array(64); for (let i = 0; i < 64; i++) T6[i] = (i * 255 / 63) | 0;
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

function draw(buffer, base, paramPtr) {
  const P = new Int32Array(buffer, base + paramPtr, PARAM_WORDS), F = new Float32Array(buffer, base + paramPtr, PARAM_WORDS);
  const u8len = buffer.byteLength - base;
  const u16 = new Uint16Array(buffer, base, u8len >>> 1), u32 = new Uint32Array(buffer, base, u8len >>> 2), f32 = new Float32Array(buffer, base, u8len >>> 2);
  const fb = P[0] >>> 0, pitch = P[1] | 0, bpp = P[2], zp = P[3] >>> 0, zfn = P[4], zwr = P[5];
  const tex = P[6] >>> 0, tpitch = P[7] | 0, kind = P[8], tw = P[9], th = P[10], clampu = P[11], clampv = P[12], linear = P[13];
  const usetex = P[14], amode = P[15], blend = P[16], atest = P[17], aref = P[18], afunc = P[19];
  const x0 = P[20], x1 = P[21], y0 = P[22], y1 = P[23], sw = P[42];
  const um = tw - 1, vm = th - 1;
  const ax = F[24], ay = F[25], az = F[26], ac = P[27] >>> 0, au = F[28], av = F[29];
  const bx = F[30], by = F[31], bz = F[32], bc = P[33] >>> 0, bu = F[34], bv = F[35];
  const cx = F[36], cy = F[37], cz = F[38], cc = P[39] >>> 0, cu = F[40], cv = F[41];
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (!area) return 0;
  const B0 = (by - cy) / area, B1 = (cy - ay) / area, B2 = -B0 - B1;
  const as = P[43] & 0xFFFFFF, bs = P[44] & 0xFFFFFF, cs = P[45] & 0xFFFFFF, hasSp = (as | bs | cs) !== 0;
  let count = 0;
  const white = ac === 0xFFFFFFFF && bc === 0xFFFFFFFF && cc === 0xFFFFFFFF;
  const flat = ac === bc && bc === cc;
  for (let y = y0; y < y1; y++) {
    const py = y + 0.5;
    const A0 = (bx * (cy - py) - (by - py) * cx) / area;
    const A1 = (cx * (ay - py) - (cy - py) * ax) / area;
    const A2 = 1 - A0 - A1;
    let lo = x0, hi = x1;
    if (B0 > 0) lo = Math.max(lo, -A0 / B0); else if (B0 < 0) hi = Math.min(hi, -A0 / B0); else if (A0 < 0) continue;
    if (B1 > 0) lo = Math.max(lo, -A1 / B1); else if (B1 < 0) hi = Math.min(hi, -A1 / B1); else if (A1 < 0) continue;
    if (B2 > 0) lo = Math.max(lo, -A2 / B2); else if (B2 < 0) hi = Math.min(hi, -A2 / B2); else if (A2 < 0) continue;
    if (!(hi >= lo - 1)) continue;
    let xs = Math.trunc(lo - 0.5) - 1, xe = Math.trunc(hi - 0.5) + 1;
    if (xs < x0) xs = x0; if (xe > x1 - 1) xe = x1 - 1;
    const inside = (x) => { const w0 = A0 + B0 * (x + 0.5), w1 = A1 + B1 * (x + 0.5); return w0 >= 0 && w1 >= 0 && 1 - w0 - w1 >= 0; };
    while (xs <= xe && !inside(xs)) xs++;
    while (xe >= xs && !inside(xe)) xe--;
    if (xs > xe) continue;
    const px = xs + 0.5, w0 = A0 + B0 * px, w1 = A1 + B1 * px, w2 = 1 - w0 - w1;
    const at = (a, b, c) => w0 * a + w1 * b + w2 * c, dx = (a, b, c) => B0 * (a - c) + B1 * (b - c);
    let cr = 0, cg = 0, cb = 0, ca = 0, dr = 0, dg = 0, db = 0, da = 0;
    if (flat) { cr = (((ac >>> 16) & 255) << 16) + 32; cg = (((ac >>> 8) & 255) << 16) + 32; cb = ((ac & 255) << 16) + 32; ca = ((ac >>> 24) << 16) + 32; }
    else {
      const ch = (sh) => { const fa = (ac >>> sh) & 255, fb_ = (bc >>> sh) & 255, fc = (cc >>> sh) & 255; return [((at(fa, fb_, fc) * 65536) | 0) + 32, (dx(fa, fb_, fc) * 65536) | 0]; };
      [cr, dr] = ch(16); [cg, dg] = ch(8); [cb, db] = ch(0); [ca, da] = ch(24);
    }
    let sr = 0, sg = 0, sb = 0, dsr = 0, dsg = 0, dsb = 0;
    if (hasSp) {
      const sp = (sh) => { const fa = (as >>> sh) & 255, fb_ = (bs >>> sh) & 255, fc = (cs >>> sh) & 255; return [((at(fa, fb_, fc) * 65536) | 0) + 32, (dx(fa, fb_, fc) * 65536) | 0]; };
      [sr, dsr] = sp(16); [sg, dsg] = sp(8); [sb, dsb] = sp(0);
    }
    let U = 0, V = 0, dU = 0, dV = 0, z = 0, dz = 0;
    if (kind) { const W = tw * 65536, H = th * 65536; U = (at(au, bu, cu) * W) | 0; dU = (dx(au, bu, cu) * W) | 0; V = (at(av, bv, cv) * H) | 0; dV = (dx(av, bv, cv) * H) | 0; }
    if (zp) { z = at(az, bz, cz); dz = dx(az, bz, cz); }
    const row = fb + y * pitch;
    let zi = (zp >>> 2) + y * sw + xs;
    for (let x = xs; x <= xe; x++, cr += dr, cg += dg, cb += db, ca += da, sr += dsr, sg += dsg, sb += dsb, U += dU, V += dV, z += dz, zi++) {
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
            const c00 = texel(kind, u16, u32, (r0 >>> 1) + ix, (r0 >>> 2) + ix), c10 = texel(kind, u16, u32, (r0 >>> 1) + ix1, (r0 >>> 2) + ix1);
            const c01 = texel(kind, u16, u32, (r1 >>> 1) + ix, (r1 >>> 2) + ix), c11 = texel(kind, u16, u32, (r1 >>> 1) + ix1, (r1 >>> 2) + ix1);
            const w11 = (fu * fv) >>> 8, w10 = fu - w11, w01 = fv - w11, w00 = 256 - fu - fv + w11;
            const lo_ = (Math.imul(c00 & 0x00FF00FF, w00) + Math.imul(c10 & 0x00FF00FF, w10) + Math.imul(c01 & 0x00FF00FF, w01) + Math.imul(c11 & 0x00FF00FF, w11) + 0x00800080) | 0;
            const hi_ = (Math.imul((c00 >>> 8) & 0x00FF00FF, w00) + Math.imul((c10 >>> 8) & 0x00FF00FF, w10) + Math.imul((c01 >>> 8) & 0x00FF00FF, w01) + Math.imul((c11 >>> 8) & 0x00FF00FF, w11) + 0x00800080) | 0;
            t = ((lo_ >>> 8) & 0x00FF00FF) | (hi_ & 0xFF00FF00);
          } else {
            let ix = u >> 16, iy = v >> 16;
            if (clampu) { if (ix > um) ix = um; } else ix &= um;
            if (clampv) { if (iy > vm) iy = vm; } else iy &= vm;
            const r0 = tex + iy * tpitch;
            t = texel(kind, u16, u32, (r0 >>> 1) + ix, (r0 >>> 2) + ix);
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
        const old = f32[zi], fz = Math.fround(z);
        if (zfn === 4) { if (!(fz <= old)) continue; } else if (zfn === 2) { if (!(fz < old)) continue; }
        if (zwr) f32[zi] = fz;
      }
      count++;
      if (blend) {
        if ((blend === 1 || blend === 3) && al === 0) continue;
        let r2, g2, b2, a2 = 255;
        if (bpp === 16) { const v = u16[(row >>> 1) + x]; r2 = T5[v >> 11]; g2 = T6[(v >> 5) & 63]; b2 = T5[v & 31]; }
        else { const v = u32[(row >>> 2) + x]; a2 = v >>> 24; r2 = (v >>> 16) & 255; g2 = (v >>> 8) & 255; b2 = v & 255; }
        if (blend === 1) { const ia = 255 - al; r = div255(r * al + r2 * ia); g = div255(g * al + g2 * ia); b = div255(b * al + b2 * ia); al = div255(al * al + a2 * ia); }
        else { if (blend === 3) { r = div255(r * al); g = div255(g * al); b = div255(b * al); al = div255(al * al); }
          r = Math.min(255, r + r2); g = Math.min(255, g + g2); b = Math.min(255, b + b2); al = Math.min(255, al + a2); }
      }
      if (bpp === 16) u16[(row >>> 1) + x] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
      else u32[(row >>> 2) + x] = ((al << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
  }
  return count;
}

const stats = { tris: 0, pixels: 0, errors: 0, lastError: null };

/** 掛上中斷掛鉤，並在每個時間片重寫旗標（客體初始化記憶體可能清掉那一頁）。 */
function attach(cpu) {
  const flag = () => { if (cpu.dv && cpu.dv.byteLength > FLAG_ADDR + 4) cpu.dv.setUint32(FLAG_ADDR, MAGIC, true); };
  flag();
  if (cpu.faRasterWrapped || !cpu.onInt) return;
  cpu.faRasterWrapped = true;
  const oi = cpu.onInt;
  cpu.onInt = (vec, c) => {
    if (vec !== 0xfa || (cpu.S[0] >>> 0) !== MAGIC) return oi(vec, c);
    let n = 0;
    try { n = draw(cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0); stats.tris++; stats.pixels += n; }
    catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); if (stats.errors === 1) console.error('raster_host: ' + stats.lastError); }
    cpu.S[0] = n;
    return undefined;
  };
  const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
  if (rs) cpu.runSlice = (eip, budget) => { flag(); return rs(eip, budget); };
}

module.exports = { attach, draw, stats, MAGIC, FLAG_ADDR, PARAM_WORDS };
