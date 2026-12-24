/* 成對範例 Wine 端的共用部分：Direct3D 7 全螢幕 640x480 16 位元裝置、計時、PERF／RESULT 的數字格式。取自 ../3d/cube_3d.c。 */
#include "../cube_common.h"
typedef HRESULT (WINAPI *FQI)(Obj, const void *, Obj *);
typedef HRESULT (WINAPI *FCoop)(Obj, HWND, DWORD);
typedef HRESULT (WINAPI *FMode)(Obj, DWORD, DWORD, DWORD, DWORD, DWORD);
typedef HRESULT (WINAPI *FSurface)(Obj, void *, Obj *, void *);
typedef HRESULT (WINAPI *FAttached)(Obj, void *, Obj *);
typedef HRESULT (WINAPI *FFlip)(Obj, Obj, DWORD);
typedef HRESULT (WINAPI *FLock)(Obj, void *, void *, DWORD, HANDLE);
typedef HRESULT (WINAPI *FUnlock)(Obj, void *);
typedef HRESULT (WINAPI *FDevice)(Obj, const void *, Obj, Obj *);
typedef HRESULT (WINAPI *FSimple)(Obj);
typedef HRESULT (WINAPI *FClear)(Obj, DWORD, const void *, DWORD, DWORD, float, DWORD);
typedef HRESULT (WINAPI *FState)(Obj, DWORD, DWORD);
typedef HRESULT (WINAPI *FSetTex)(Obj, DWORD, Obj);
typedef HRESULT (WINAPI *FTss)(Obj, DWORD, DWORD, DWORD);
typedef HRESULT (WINAPI *FDraw)(Obj, DWORD, DWORD, const void *, DWORD, DWORD);

static const DWORD IID_DD7[4] = {0x15e65ec0, 0x11d23b9c, 0x60002fb9, 0x5bea9797};
static const DWORD IID_D3D7[4] = {0xf5049e77, 0x11d24861, 0xa00007a4, 0xa82906c9};
static const DWORD IID_HAL[4] = {0x84E63DE0, 0x11CF46AA, 0x00006F81, 0x6E1520C0};

static DWORD sd[31];
static void desc(DWORD flags, DWORD caps) { memset(sd, 0, sizeof(sd)); sd[0] = 124; sd[1] = flags; sd[18] = 32; sd[26] = caps; }

/* ---- 參數與輸出 ---- */
static char out[512]; static int outn;
static void put_s(const char *s) { while (*s) out[outn++] = *s++; }
static void put_u(DWORD v) { outn += put_num(out + outn, v); }
static void put_x(DWORD v) { int i; for (i = 28; i >= 0; i -= 4) out[outn++] = "0123456789abcdef"[v >> i & 15]; }
static void put_f(double v, int digits) { double s = 1; int i; DWORD whole, frac, scale = 1;
  for (i = 0; i < digits; i++) { s *= 10; scale *= 10; }
  if (v < 0) v = 0; whole = (DWORD)v; frac = (DWORD)((v - (double)whole) * s + 0.5);
  if (frac >= scale) { whole++; frac -= scale; }
  put_u(whole); out[outn++] = '.'; for (scale /= 10; scale; scale /= 10) out[outn++] = (char)('0' + frac / scale % 10); }
static int word_is(const char *p, const char *w) { while (*w) if (*p++ != *w++) return 0; return !*p || *p == ' '; }
static int to_int(const char *p) { int v = 0; while (*p >= '0' && *p <= '9') v = v * 10 + (*p++ - '0'); return v; }
static double freq;
static double now_ms(void) { LARGE_INTEGER t; QueryPerformanceCounter(&t); return ((double)t.u.HighPart * 4294967296.0 + (double)t.u.LowPart) * 1000.0 / freq; }

static Obj dd, d3d, prim, back, dev;
static void open_d3d(const char *title) {
  HMODULE dll; HWND hwnd;
  { LARGE_INTEGER q; QueryPerformanceFrequency(&q); freq = (double)q.u.HighPart * 4294967296.0 + (double)q.u.LowPart; }
  hwnd = make_window(title, WS_POPUP);
  dll = LoadLibraryA("ddraw.dll"); if (!dll) die("load ddraw.dll");
  { HRESULT (WINAPI *create)(void *, Obj *, const void *, void *) = (void *)GetProcAddress(dll, "DirectDrawCreateEx");
    if (!create || create(0, &dd, IID_DD7, 0) < 0) die("DirectDrawCreateEx"); }
  if (CALL(dd, 20, FCoop)(dd, hwnd, 0x11) < 0) die("SetCooperativeLevel");
  if (CALL(dd, 21, FMode)(dd, W, H, 16, 0, 0) < 0) die("SetDisplayMode");
  desc(0x1 | 0x20, 0x200 | 0x8 | 0x10 | 0x2000); sd[5] = 1;
  if (CALL(dd, 6, FSurface)(dd, sd, &prim, 0) < 0) die("CreateSurface primary");
  { static DWORD caps[4] = {0x4, 0, 0, 0}; if (CALL(prim, 12, FAttached)(prim, caps, &back) < 0) die("GetAttachedSurface"); }
  if (CALL(dd, 0, FQI)(dd, IID_D3D7, &d3d) < 0) die("QueryInterface IDirect3D7");
#ifdef PAIR_ZBUFFER   /* 深度緩衝：要在建裝置前掛到背景緩衝 */
  { Obj z = 0; typedef HRESULT (WINAPI *FAttach)(Obj, Obj);
    desc(0x1 | 0x2 | 0x4 | 0x1000, 0x20000); sd[2] = H; sd[3] = W; sd[19] = 0x400; sd[21] = 16; sd[23] = 0xffff;
    if (CALL(dd, 6, FSurface)(dd, sd, &z, 0) < 0) die("CreateSurface zbuffer");
    if (CALL(back, 3, FAttach)(back, z) < 0) die("AddAttachedSurface zbuffer"); }
#endif
  if (CALL(d3d, 4, FDevice)(d3d, IID_HAL, back, &dev) < 0 || !dev) die("CreateDevice HAL");
}
