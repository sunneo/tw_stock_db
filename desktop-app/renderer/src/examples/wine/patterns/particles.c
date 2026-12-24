/* 成對範例「粒子特效」的 Wine 端（對照組 examples/llc/patterns/particles.ll）。
 * 用法：particles.exe [格數=60] [n=600] [cpu=20]。每格更新 n 個粒子的位置、速度、透明度，每個粒子一個 16x16 貼圖小四邊形，加法混合。
 * 預設 600 個＝1200 個三角形／格，落在魔法少年純特效段的實測範圍（本線 v828：約 600–1950 個三角形／格）。
 * 資料自製（固定種子）。checksum 是全部格的粒子位置與透明度，兩邊必須一致。建置：python ../build_cubes.py <暫存目錄> patterns/particles */
#include "pair_common.h"
#define MAXN 2000
static double px_[MAXN], py_[MAXN], vx_[MAXN], vy_[MAXN]; static int life_[MAXN], max_[MAXN];
static DWORD seed; static Tlv g_v[MAXN * 6]; static int n = 600;
static void fpu53(void) { unsigned short cw = 0x27f; __asm__ volatile("fldcw %0" : : "m"(cw)); }
static int rnd(void) { seed = seed * 1103515245u + 12345u; return (int)(seed >> 16 & 0x7fff); }
static void spawn(int i) { px_[i] = 320.0; py_[i] = 360.0; vx_[i] = (double)(rnd() - 16384) / 4096.0; vy_[i] = -((double)rnd() / 32768.0 * 6.0 + 2.0); life_[i] = max_[i] = 30 + rnd() % 60; }
static void reset(void) { int i; seed = 12345u; for (i = 0; i < n; i++) spawn(i); }
static DWORD update(DWORD h) {
  static const DWORD tint[3] = {0x00ff9030, 0x00ffe060, 0x004080ff};
  static const signed char q[6][2] = {{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
  int i, j; fpu53();
  for (i = 0; i < n; i++) { double x, y; int a;
    px_[i] = px_[i] + vx_[i]; py_[i] = py_[i] + vy_[i]; vy_[i] = vy_[i] + 0.15; if (--life_[i] <= 0) spawn(i);
    x = px_[i]; y = py_[i]; a = 255 * life_[i] / max_[i];
    for (j = 0; j < 6; j++) { Tlv *t = &g_v[i * 6 + j]; t->x = (float)(x + (double)(q[j][0] * 16 - 8)); t->y = (float)(y + (double)(q[j][1] * 16 - 8));
      t->z = 0; t->rhw = 1; t->color = (DWORD)a << 24 | tint[i % 3]; t->u = (float)q[j][0]; t->v = (float)q[j][1]; }
    h = (h ^ (DWORD)(int)(x * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(y * 16.0)) * 16777619u; h = (h ^ (DWORD)a) * 16777619u; }
  return h; }

void start(void) {
  Obj tex = 0; int x, y, f, r, frames = 60, rounds = 20, warm = 10, fail = 0; DWORD check = 2166136261u, h = 0; double t0, tw, t1, w1, c1;
  const char *p = GetCommandLineA();
  if (*p == '"') { for (p++; *p && *p != '"'; p++) {} if (*p) p++; } else while (*p && *p != ' ') p++;
  while (*p) { while (*p == ' ') p++; if (!*p) break;
    if (*p >= '0' && *p <= '9') frames = to_int(p); else if (p[0] == 'n' && p[1] == '=') n = to_int(p + 2);
    else if (p[0] == 'c' && p[1] == 'p' && p[2] == 'u' && p[3] == '=') rounds = to_int(p + 4);
    while (*p && *p != ' ') p++; }
  if (frames < 1) frames = 1; if (warm >= frames) warm = 0; if (n < 1) n = 1; if (n > MAXN) n = MAXN;
  open_d3d("PARTICLES");
  desc(0x1 | 0x2 | 0x4 | 0x1000, 0x1000); sd[2] = sd[3] = 16; sd[19] = 0x40; sd[21] = 16; sd[22] = 0xf800; sd[23] = 0x07e0; sd[24] = 0x001f;
  if (CALL(dd, 6, FSurface)(dd, sd, &tex, 0) < 0) die("CreateSurface texture");
  desc(0, 0); if (CALL(tex, 25, FLock)(tex, 0, sd, 1, 0) < 0) die("Lock texture");
  for (y = 0; y < 16; y++) { unsigned short *row = (unsigned short *)((char *)sd[9] + y * sd[4]);
    for (x = 0; x < 16; x++) { int d = (2 * x - 15) * (2 * x - 15) + (2 * y - 15) * (2 * y - 15), c = 255 - d; if (c < 0) c = 0;
      row[x] = (unsigned short)((c >> 3) << 11 | (c >> 2) << 5 | c >> 3); } }
  CALL(tex, 32, FUnlock)(tex, 0);
  /* 不打光、不剔除、不用深度；透明混合 來源透明度＋一（加法） */
  CALL(dev, 20, FState)(dev, 137, 0); CALL(dev, 20, FState)(dev, 22, 1); CALL(dev, 20, FState)(dev, 7, 0);
  CALL(dev, 20, FState)(dev, 27, 1); CALL(dev, 20, FState)(dev, 19, 5); CALL(dev, 20, FState)(dev, 20, 2);
  reset(); t0 = tw = now_ms();
  for (f = 0; f < frames; f++) {
    pump(); if (f == warm) tw = now_ms();
    check = update(check);
    CALL(dev, 10, FClear)(dev, 0, 0, 1, 0xff000000, 1.0f, 0);
    CALL(dev, 5, FSimple)(dev);
    CALL(dev, 35, FSetTex)(dev, 0, tex);
    CALL(dev, 37, FTss)(dev, 0, 1, 4); CALL(dev, 37, FTss)(dev, 0, 2, 2); CALL(dev, 37, FTss)(dev, 0, 3, 0);
    CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, g_v, n * 6, 0);
    CALL(dev, 6, FSimple)(dev);
    CALL(prim, 11, FFlip)(prim, 0, 1);
  }
  t1 = now_ms();
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  w1 = now_ms();   /* 上一輪是暖身，不計入 */
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  c1 = now_ms();
  put_s("PERF particles frames="); put_u((DWORD)frames); put_s(" n="); put_u((DWORD)n); put_s(" warm_ms="); put_f(tw - t0, 1); put_s(" steady_ms="); put_f(t1 - tw, 1);
  put_s(" ms_per_frame="); put_f((t1 - tw) / (double)(frames - warm), 3);
  put_s(" cpu_ms_per_frame="); put_f(rounds ? (c1 - w1) / ((double)rounds * (double)frames) : 0.0, 4);
  put_s(" raster=device backend=d3d7\n");
  put_s("RESULT particles pass="); put_u(!fail); put_s(" fail="); put_u((DWORD)fail); put_s(" checksum="); put_x(check); put_s("\n");
  out[outn] = 0; say(out);
  ExitProcess((UINT)fail);
}
