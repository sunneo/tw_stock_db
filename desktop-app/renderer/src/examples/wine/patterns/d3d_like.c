/* 成對範例「類 Direct3D」的 Wine 端（對照組 examples/llc/patterns/d3d_like.ll）。
 * 用法：d3d_like.exe [格數=60] [cpu=500]。每格：200 個物件，各自組 4x4 世界矩陣再乘投影（客體做完），逐物件切材質／混合後
 * DrawPrimitive 一個四邊形（6 頂點），開深度測試。資料自製。checksum 是全部格的螢幕座標與深度。
 * 建置：python ../build_cubes.py <暫存目錄> patterns/d3d_like */
#define PAIR_ZBUFFER 1
#include "pair_common.h"
#define NO 200
static double cs_[NO], sn_[NO]; static Tlv g_v[NO * 6]; static double g_proj[16];
static void fpu53(void) { unsigned short cw = 0x27f; __asm__ volatile("fldcw %0" : : "m"(cw)); }
static void reset(void) { int i; for (i = 0; i < NO; i++) { cs_[i] = 1.0; sn_[i] = 0.0; } }
static void mul(double *d, const double *a, const double *b) {
  int i, j, k; for (i = 0; i < 4; i++) for (j = 0; j < 4; j++) { double s = 0; for (k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j]; d[i * 4 + j] = s; } }
static DWORD update(DWORD h) {
  static const signed char q[6][2] = {{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
  int i, j; fpu53();
  for (i = 0; i < 16; i++) g_proj[i] = 0;
  g_proj[0] = 1.35; g_proj[5] = 1.8; g_proj[10] = 100.0 / 99.0; g_proj[11] = 1.0; g_proj[14] = -100.0 / 99.0;
  for (i = 0; i < NO; i++) { double c = cs_[i], s = sn_[i], c2, s2, w[16], m[16];
    c2 = c * 0.9995500337489875 - s * 0.02999550020249566; s2 = s * 0.9995500337489875 + c * 0.02999550020249566; cs_[i] = c2; sn_[i] = s2;
    for (j = 0; j < 16; j++) w[j] = 0;
    w[0] = c2; w[2] = s2; w[5] = 1.0; w[8] = -s2; w[10] = c2; w[15] = 1.0;
    w[12] = (double)(i % 20) * 0.5 - 4.75; w[13] = (double)(i / 20) * 0.5 - 2.25; w[14] = 6.0 + (double)(i * 37 % 100) / 50.0;
    mul(m, w, g_proj);
    for (j = 0; j < 6; j++) { Tlv *t = &g_v[i * 6 + j]; double lx = (double)q[j][0] * 0.6 - 0.3, ly = (double)q[j][1] * 0.6 - 0.3, px, py, pz, pw, x, y, z, rw;
      px = lx * m[0] + ly * m[4] + m[12]; py = lx * m[1] + ly * m[5] + m[13]; pz = lx * m[2] + ly * m[6] + m[14]; pw = lx * m[3] + ly * m[7] + m[15];
      rw = 1.0 / pw; x = 320.0 + px * rw * 320.0; y = 240.0 - py * rw * 240.0; z = pz * rw;
      t->x = (float)x; t->y = (float)y; t->z = (float)z; t->rhw = (float)rw;
      t->color = (i & 3) == 3 ? 0x80ffffffu : 0xffffffffu; t->u = (float)q[j][0]; t->v = (float)q[j][1];
      h = (h ^ (DWORD)(int)(x * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(y * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(z * 65536.0)) * 16777619u; } }
  return h; }

void start(void) {
  Obj tex[4]; int i, k, x, y, f, r, frames = 60, rounds = 500, warm = 10, fail = 0; DWORD check = 2166136261u, h = 0; double t0, tw, t1, w1, c1;
  const char *p = GetCommandLineA();
  if (*p == '"') { for (p++; *p && *p != '"'; p++) {} if (*p) p++; } else while (*p && *p != ' ') p++;
  while (*p) { while (*p == ' ') p++; if (!*p) break;
    if (*p >= '0' && *p <= '9') frames = to_int(p); else if (p[0] == 'c' && p[1] == 'p' && p[2] == 'u' && p[3] == '=') rounds = to_int(p + 4);
    while (*p && *p != ' ') p++; }
  if (frames < 1) frames = 1; if (warm >= frames) warm = 0;
  open_d3d("D3D LIKE");
  for (k = 0; k < 4; k++) { tex[k] = 0;
    desc(0x1 | 0x2 | 0x4 | 0x1000, 0x1000); sd[2] = sd[3] = 16; sd[19] = 0x40; sd[21] = 16; sd[22] = 0xf800; sd[23] = 0x07e0; sd[24] = 0x001f;
    if (CALL(dd, 6, FSurface)(dd, sd, &tex[k], 0) < 0) die("CreateSurface texture");
    desc(0, 0); if (CALL(tex[k], 25, FLock)(tex[k], 0, sd, 1, 0) < 0) die("Lock texture");
    for (y = 0; y < 16; y++) { unsigned short *row = (unsigned short *)((char *)sd[9] + y * sd[4]);
      for (x = 0; x < 16; x++) row[x] = (unsigned short)(((x ^ y) & 4) ? 0xfd20 >> k : 0x2589 + k * 0x0841); }
    CALL(tex[k], 32, FUnlock)(tex[k], 0); }
  CALL(dev, 20, FState)(dev, 137, 0); CALL(dev, 20, FState)(dev, 22, 1); CALL(dev, 20, FState)(dev, 7, 1);
  CALL(dev, 20, FState)(dev, 14, 1); CALL(dev, 20, FState)(dev, 23, 4);
  CALL(dev, 20, FState)(dev, 19, 5); CALL(dev, 20, FState)(dev, 20, 6);
  reset(); t0 = tw = now_ms();
  for (f = 0; f < frames; f++) {
    pump(); if (f == warm) tw = now_ms();
    check = update(check);
    CALL(dev, 10, FClear)(dev, 0, 0, 1 | 2, 0xff000000, 1.0f, 0);
    CALL(dev, 5, FSimple)(dev);
    CALL(dev, 37, FTss)(dev, 0, 1, 4); CALL(dev, 37, FTss)(dev, 0, 2, 2); CALL(dev, 37, FTss)(dev, 0, 3, 0);
    CALL(dev, 37, FTss)(dev, 0, 4, 4); CALL(dev, 37, FTss)(dev, 0, 5, 2); CALL(dev, 37, FTss)(dev, 0, 6, 0);
    for (i = 0; i < NO; i++) {
      CALL(dev, 35, FSetTex)(dev, 0, tex[i % 4]);
      CALL(dev, 20, FState)(dev, 27, (i & 3) == 3);
      CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, &g_v[i * 6], 6, 0); }
    CALL(dev, 6, FSimple)(dev);
    CALL(prim, 11, FFlip)(prim, 0, 1);
  }
  t1 = now_ms();
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  w1 = now_ms();   /* 上一輪是暖身，不計入 */
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  c1 = now_ms();
  put_s("PERF d3d_like frames="); put_u((DWORD)frames); put_s(" warm_ms="); put_f(tw - t0, 1); put_s(" steady_ms="); put_f(t1 - tw, 1);
  put_s(" ms_per_frame="); put_f((t1 - tw) / (double)(frames - warm), 3);
  put_s(" cpu_ms_per_frame="); put_f(rounds ? (c1 - w1) / ((double)rounds * (double)frames) : 0.0, 4);
  put_s(" raster=device backend=d3d7\n");
  put_s("RESULT d3d_like pass="); put_u(!fail); put_s(" fail="); put_u((DWORD)fail); put_s(" checksum="); put_x(check); put_s("\n");
  out[outn] = 0; say(out);
  ExitProcess((UINT)fail);
}
