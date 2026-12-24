/* 成對範例「3D 場景＋2D 疊圖」的 Wine 端（對照組 examples/llc/patterns/scene3d_overlay2d.ll）。
 * 用法：scene3d_overlay2d.exe [格數=60] [noread] [cpu=500]。每格：100 個旋轉貼圖四邊形（頂點在客體做完），
 * EndScene 後 Lock 背景緩衝疊 2D：下方半透明面板（讀回原像素混色；noread 時直接填色、不讀回）與色鍵圖塊，再翻頁。
 * 資料自製。checksum 是全部格的頂點座標（不含讀回的像素，兩邊光柵捨入不同）。建置：python ../build_cubes.py <暫存目錄> patterns/scene3d_overlay2d */
#include "pair_common.h"
#define NQ 100
#define KEY 0xf81f
static double cx_[NQ], cy_[NQ], cz_[NQ], cs_[NQ], sn_[NQ]; static Tlv g_v[NQ * 6]; static unsigned short tile_[4][256];
static void fpu53(void) { unsigned short cw = 0x27f; __asm__ volatile("fldcw %0" : : "m"(cw)); }
static void reset(void) { int i; for (i = 0; i < NQ; i++) { cx_[i] = (double)(i % 10) * 60.0 - 270.0; cy_[i] = (double)(i / 10) * 40.0 - 200.0;
  cz_[i] = 1.0 + (double)(i * 37 % 100) / 100.0; cs_[i] = 1.0; sn_[i] = 0.0; } }
static DWORD update(DWORD h) {
  static const signed char q[6][2] = {{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
  int i, j; fpu53();
  for (i = 0; i < NQ; i++) { double c = cs_[i], s = sn_[i], c2, s2;
    c2 = c * 0.9995500337489875 - s * 0.02999550020249566; s2 = s * 0.9995500337489875 + c * 0.02999550020249566; cs_[i] = c2; sn_[i] = s2;
    for (j = 0; j < 6; j++) { Tlv *t = &g_v[i * 6 + j]; double lx = (double)(q[j][0] * 48 - 24), ly = (double)(q[j][1] * 48 - 24), x, y;
      x = 320.0 + (cx_[i] + lx * c2 - ly * s2) / cz_[i]; y = 240.0 + (cy_[i] + lx * s2 + ly * c2) / cz_[i];
      t->x = (float)x; t->y = (float)y; t->z = 0; t->rhw = 1; t->color = 0xffffffff; t->u = (float)q[j][0]; t->v = (float)q[j][1];
      h = (h ^ (DWORD)(int)(x * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(y * 16.0)) * 16777619u; } }
  return h; }
static void overlay(unsigned char *base, int pitch, int frame, int readback) {
  int x, y, r, c;
  for (y = 320; y < 480; y++) { unsigned short *p = (unsigned short *)(base + y * pitch);
    if (readback) for (x = 0; x < 640; x++) p[x] = (unsigned short)(((p[x] & 0xf7de) >> 1) + (0x001f >> 1 & 0x7bef));
    else for (x = 0; x < 640; x++) p[x] = 0x001f; }
  for (r = 0; r < 3; r++) for (c = 0; c < 32; c++) { const unsigned short *s = tile_[(c + r * 3 + frame / 8) & 3];
    for (y = 0; y < 16; y++) { unsigned short *p = (unsigned short *)(base + (336 + r * 22 + y) * pitch) + 16 + c * 18;
      for (x = 0; x < 16; x++) if (s[y * 16 + x] != KEY) p[x] = s[y * 16 + x]; } } }

void start(void) {
  Obj tex = 0; int x, y, f, r, readback = 1, frames = 60, rounds = 500, warm = 10, fail = 0; DWORD check = 2166136261u, h = 0; double t0, tw, t1, w1, c1;
  const char *p = GetCommandLineA();
  if (*p == '"') { for (p++; *p && *p != '"'; p++) {} if (*p) p++; } else while (*p && *p != ' ') p++;
  while (*p) { while (*p == ' ') p++; if (!*p) break;
    if (*p >= '0' && *p <= '9') frames = to_int(p); else if (word_is(p, "noread")) readback = 0;
    else if (p[0] == 'c' && p[1] == 'p' && p[2] == 'u' && p[3] == '=') rounds = to_int(p + 4);
    while (*p && *p != ' ') p++; }
  if (frames < 1) frames = 1; if (warm >= frames) warm = 0;
  open_d3d("SCENE 3D+2D");
  desc(0x1 | 0x2 | 0x4 | 0x1000, 0x1000); sd[2] = sd[3] = 16; sd[19] = 0x40; sd[21] = 16; sd[22] = 0xf800; sd[23] = 0x07e0; sd[24] = 0x001f;
  if (CALL(dd, 6, FSurface)(dd, sd, &tex, 0) < 0) die("CreateSurface texture");
  desc(0, 0); if (CALL(tex, 25, FLock)(tex, 0, sd, 1, 0) < 0) die("Lock texture");
  for (y = 0; y < 16; y++) { unsigned short *row = (unsigned short *)((char *)sd[9] + y * sd[4]);
    for (x = 0; x < 16; x++) row[x] = (unsigned short)(((x ^ y) & 4) ? 0xfd20 : 0x2589); }
  CALL(tex, 32, FUnlock)(tex, 0);
  CALL(dev, 20, FState)(dev, 137, 0); CALL(dev, 20, FState)(dev, 22, 1); CALL(dev, 20, FState)(dev, 7, 0);
  { int k; for (k = 0; k < 4; k++) for (y = 0; y < 16; y++) for (x = 0; x < 16; x++)
      tile_[k][y * 16 + x] = (unsigned short)((((x * 7 + y * 3 + k * 5) & 7) < 3) ? 0xffff : KEY); }
  reset(); t0 = tw = now_ms();
  for (f = 0; f < frames; f++) {
    pump(); if (f == warm) tw = now_ms();
    check = update(check);
    CALL(dev, 10, FClear)(dev, 0, 0, 1, 0xff000000, 1.0f, 0);
    CALL(dev, 5, FSimple)(dev);
    CALL(dev, 35, FSetTex)(dev, 0, tex);
    CALL(dev, 37, FTss)(dev, 0, 1, 4); CALL(dev, 37, FTss)(dev, 0, 2, 2); CALL(dev, 37, FTss)(dev, 0, 3, 0);
    CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, g_v, NQ * 6, 0);
    CALL(dev, 6, FSimple)(dev);
    desc(0, 0); if (CALL(back, 25, FLock)(back, 0, sd, 1, 0) < 0) die("Lock back");
    overlay((unsigned char *)sd[9], (int)sd[4], f, readback);
    CALL(back, 32, FUnlock)(back, 0);
    CALL(prim, 11, FFlip)(prim, 0, 1);
  }
  t1 = now_ms();
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  w1 = now_ms();   /* 上一輪是暖身，不計入 */
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  c1 = now_ms();
  put_s("PERF scene3d_overlay2d frames="); put_u((DWORD)frames); put_s(" readback="); put_u((DWORD)readback); put_s(" warm_ms="); put_f(tw - t0, 1); put_s(" steady_ms="); put_f(t1 - tw, 1);
  put_s(" ms_per_frame="); put_f((t1 - tw) / (double)(frames - warm), 3);
  put_s(" cpu_ms_per_frame="); put_f(rounds ? (c1 - w1) / ((double)rounds * (double)frames) : 0.0, 4);
  put_s(" raster=device backend=d3d7\n");
  put_s("RESULT scene3d_overlay2d pass="); put_u(!fail); put_s(" fail="); put_u((DWORD)fail); put_s(" checksum="); put_x(check); put_s("\n");
  out[outn] = 0; say(out);
  ExitProcess((UINT)fail);
}
