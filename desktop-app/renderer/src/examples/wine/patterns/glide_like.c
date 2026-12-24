/* 成對範例「類 Glide」的 Wine 端（對照組 examples/llc/patterns/glide_like.ll）。
 * 用法：glide_like.exe [格數=60] [cpu=500]。每格：300 個旋轉四邊形（600 個三角形，頂點在客體做完），逐三角形 grDrawTriangle，
 * 每 2 個四邊形換一次狀態（頂點色／貼圖乘頂點色／半透明混合輪替，貼圖兩張輪替）。資料自製。
 * checksum 是全部格的頂點座標。繪圖走 glide3x 轉接層→宿主 WebGL2，要用 gfx-idiom/gl-run 跑（純 node 取樣器開不了窗）。
 * 建置：python ../build_cubes.py <暫存目錄> patterns/glide_like */
#include "pair_common.h"
#define NQ 300
typedef struct { float x, y, oow; DWORD argb; float s, t; } GV;
typedef struct { int smallLod, largeLod, aspect; DWORD format; void *data; } TexInfo;
#define FNS(X) X(void,grGlideInit,(void)) X(void,grGlideShutdown,(void)) X(void,grSstSelect,(int)) \
 X(DWORD,grSstWinOpen,(HWND,int,int,int,int,int,int)) X(int,grSstWinClose,(DWORD)) X(void,grVertexLayout,(DWORD,long,DWORD)) \
 X(void,grBufferClear,(DWORD,DWORD,DWORD)) X(void,grBufferSwap,(DWORD)) X(void,grDrawTriangle,(const void*,const void*,const void*)) \
 X(void,grColorCombine,(DWORD,DWORD,DWORD,DWORD,int)) X(void,grAlphaCombine,(DWORD,DWORD,DWORD,DWORD,int)) \
 X(void,grTexCombine,(DWORD,DWORD,DWORD,DWORD,DWORD,int,int)) X(void,grConstantColorValue,(DWORD)) \
 X(void,grAlphaBlendFunction,(DWORD,DWORD,DWORD,DWORD)) X(void,grTexDownloadMipMap,(DWORD,DWORD,DWORD,const void*)) \
 X(void,grTexSource,(DWORD,DWORD,DWORD,const void*)) X(void,grTexFilterMode,(DWORD,DWORD,DWORD)) \
 X(void,grTexClampMode,(DWORD,DWORD,DWORD)) X(DWORD,grTexTextureMemRequired,(DWORD,const void*))
#define DECL(r,n,a) typedef r (WINAPI *T_##n) a; static T_##n n;
FNS(DECL)

static double cs_[NQ], sn_[NQ]; static GV g_v[NQ * 4]; static unsigned short tx_[2][64 * 64];
static void fpu53(void) { unsigned short cw = 0x27f; __asm__ volatile("fldcw %0" : : "m"(cw)); }
static void reset(void) { int i; for (i = 0; i < NQ; i++) { cs_[i] = 1.0; sn_[i] = 0.0; } }
static DWORD update(DWORD h) {
  static const signed char q[4][2] = {{0,0},{1,0},{1,1},{0,1}};
  int i, j; fpu53();
  for (i = 0; i < NQ; i++) { double c = cs_[i], s = sn_[i], c2, s2, ox = (double)(i % 20) * 32.0 + 16.0, oy = (double)(i / 20) * 32.0 + 16.0;
    c2 = c * 0.9995500337489875 - s * 0.02999550020249566; s2 = s * 0.9995500337489875 + c * 0.02999550020249566; cs_[i] = c2; sn_[i] = s2;
    for (j = 0; j < 4; j++) { GV *t = &g_v[i * 4 + j]; double lx = (double)(q[j][0] * 40 - 20), ly = (double)(q[j][1] * 40 - 20), x, y;
      x = ox + lx * c2 - ly * s2; y = oy + lx * s2 + ly * c2;
      t->x = (float)x; t->y = (float)y; t->oow = 1; t->s = (float)(q[j][0] * 256); t->t = (float)(q[j][1] * 256);
      t->argb = 0xff000000u | (DWORD)(i * 7 & 255) << 16 | (DWORD)(i * 3 & 255) << 8 | 0xc0u;
      h = (h ^ (DWORD)(int)(x * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(y * 16.0)) * 16777619u; } }
  return h; }

void start(void) {
  HANDLE dll; HWND hwnd; DWORD ctx, addr1; TexInfo ti[2]; int i, k, x, y, f, r, frames = 60, rounds = 500, warm = 10, fail = 0;
  DWORD check = 2166136261u, h = 0; double t0, tw, t1, w1, c1;
  const char *p = GetCommandLineA();
  if (*p == '"') { for (p++; *p && *p != '"'; p++) {} if (*p) p++; } else while (*p && *p != ' ') p++;
  while (*p) { while (*p == ' ') p++; if (!*p) break;
    if (*p >= '0' && *p <= '9') frames = to_int(p); else if (p[0] == 'c' && p[1] == 'p' && p[2] == 'u' && p[3] == '=') rounds = to_int(p + 4);
    while (*p && *p != ' ') p++; }
  if (frames < 1) frames = 1; if (warm >= frames) warm = 0;
  { LARGE_INTEGER qf; QueryPerformanceFrequency(&qf); freq = (double)qf.u.HighPart * 4294967296.0 + (double)qf.u.LowPart; }
  dll = LoadLibraryA("glide3x.dll"); if (!dll) die("load glide3x.dll");
#define LOAD(r,n,a) n = (T_##n)GetProcAddress(dll, #n); if (!n) die("missing " #n);
  FNS(LOAD)
  hwnd = make_window("GLIDE LIKE", WS_POPUP);
  grGlideInit(); grSstSelect(0);
  ctx = grSstWinOpen(hwnd, 7, 0, 0, 0, 2, 1); if (!ctx) die("grSstWinOpen (no host)");
  grVertexLayout(0x01, 0, 1); grVertexLayout(0x03, 8, 1); grVertexLayout(0x30, 12, 1); grVertexLayout(0x40, 16, 1);
  for (k = 0; k < 2; k++) for (y = 0; y < 64; y++) for (x = 0; x < 64; x++)
    tx_[k][y * 64 + x] = (unsigned short)(((x ^ y) & (8 << k)) ? 0xfd20 : 0x2589);
  for (k = 0; k < 2; k++) { ti[k].smallLod = ti[k].largeLod = 6; ti[k].aspect = 0; ti[k].format = 0xa; ti[k].data = tx_[k]; }
  addr1 = grTexTextureMemRequired(3, &ti[0]);
  grTexDownloadMipMap(0, 0, 3, &ti[0]); grTexDownloadMipMap(0, addr1, 3, &ti[1]);
  grTexFilterMode(0, 0, 0); grTexClampMode(0, 1, 1); grTexCombine(0, 1, 0, 1, 0, 0, 0);
  reset(); t0 = tw = now_ms();
  for (f = 0; f < frames; f++) {
    pump(); if (f == warm) tw = now_ms();
    check = update(check);
    grBufferClear(0xff000000, 0, 0xffff);
    for (i = 0; i < NQ; i++) { GV *v = &g_v[i * 4];
      if (!(i & 1)) { int g = i >> 1, mode = g % 3;
        if (mode == 1) { grColorCombine(3, 1, 0, 1, 0); grAlphaCombine(1, 0, 0, 0, 0); grTexSource(0, (g / 3 & 1) ? addr1 : 0, 3, &ti[g / 3 & 1]); }
        else { grColorCombine(1, 0, 0, 0, 0); grAlphaCombine(1, 0, 0, 0, 0); }
        grConstantColorValue(0xff000000u | (DWORD)g);
        if (mode == 2) grAlphaBlendFunction(1, 5, 4, 0); else grAlphaBlendFunction(4, 0, 4, 0); }
      if ((i >> 1) % 3 == 2) { v[0].argb = v[0].argb & 0x00ffffffu | 0x80000000u; v[1].argb = v[2].argb = v[3].argb = v[0].argb; }
      grDrawTriangle(&v[0], &v[1], &v[2]); grDrawTriangle(&v[0], &v[2], &v[3]); }
    grBufferSwap(1);
  }
  t1 = now_ms();
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  w1 = now_ms();   /* 上一輪是暖身，不計入 */
  for (r = 0; r < rounds; r++) { reset(); h = 2166136261u; for (f = 0; f < frames; f++) h = update(h); if (h != check) fail = 1; }
  c1 = now_ms();
  put_s("PERF glide_like frames="); put_u((DWORD)frames); put_s(" warm_ms="); put_f(tw - t0, 1); put_s(" steady_ms="); put_f(t1 - tw, 1);
  put_s(" ms_per_frame="); put_f((t1 - tw) / (double)(frames - warm), 3);
  put_s(" cpu_ms_per_frame="); put_f(rounds ? (c1 - w1) / ((double)rounds * (double)frames) : 0.0, 4);
  put_s(" raster=webgl2 backend=glide3x\n");
  put_s("RESULT glide_like pass="); put_u(!fail); put_s(" fail="); put_u((DWORD)fail); put_s(" checksum="); put_x(check); put_s("\n");
  out[outn] = 0; say(out);
  grSstWinClose(ctx); grGlideShutdown();
  ExitProcess((UINT)fail);
}
