/* 成對立方體的 Wine 端（對照組：examples/llc/gpgpu/cube_cl.ll）。Direct3D 7，640x480 16 位元翻頁。
 * 用法：cube_3d.exe [格數=120] [notext] [raw] [cpu=50]
 *   角度依格號（每格 0.03 弧度），不限速，跑完離開。notext 關掉畫面文字；raw 開樣板狀態讓轉接層走客體逐像素光柵。
 *   頂點轉換由本程式在客體做完（雙精度），送 XYZRHW 給裝置；cpu=N 之後另外量 N 回合只有轉換的時間。
 * 輸出 PERF／RESULT 兩行，格式與 cube_cl.ll 相同；checksum 是全部格的頂點結果，兩邊必須一致。建置：python ../build_cubes.py */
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

/* ---- 頂點計算：雙精度、運算順序與 cube_cl.ll 完全相同 ---- */
static void fpu53(void) { unsigned short cw = 0x27f; __asm__ volatile("fldcw %0" : : "m"(cw)); }
static double dsin(double x) { double t, r; int k; while (x > 3.141592653589793) x -= 6.283185307179586; while (x < -3.141592653589793) x += 6.283185307179586;
  t = x; r = x; for (k = 1; k < 7; k++) { r = r * ((-x * x) / (double)((2 * k) * (2 * k + 1))); t = t + r; } return t; }
static double dcos(double x) { return dsin(x + 1.5707963267948966); }
static void dmul(double *o, const double *a, const double *b) { int i, j;
  for (i = 0; i < 4; i++) for (j = 0; j < 4; j++) o[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j]; }
static Tlv g_tlv[36];
static DWORD compute(int frame, DWORD h) {
  double w[16], v[16], p[16], wv[16], m[16], a, b, ca, sa, cb, sb; int i;
  fpu53();
  a = (double)frame * 0.03; b = a * 0.63; ca = dcos(a); sa = dsin(a); cb = dcos(b); sb = dsin(b);
  for (i = 0; i < 16; i++) { w[i] = 0; v[i] = 0; p[i] = 0; }
  w[0] = ca; w[1] = sa * sb; w[2] = sa * cb; w[5] = cb; w[6] = -sb; w[8] = -sa; w[9] = ca * sb; w[10] = ca * cb; w[15] = 1.0;
  v[0] = 1.0; v[5] = 1.0; v[10] = 1.0; v[14] = 5.0; v[15] = 1.0;
  p[0] = 1.8 * 480.0 / 640.0; p[5] = 1.8; p[10] = 100.0 / 99.0; p[11] = 1.0; p[14] = -100.0 / 99.0;
  dmul(wv, w, v); dmul(m, wv, p);
  for (i = 0; i < 36; i++) {
    double x = g_cube[i].x, y = g_cube[i].y, z = g_cube[i].z, px, py, pz, pw, sx, sy, sz, rhw; Tlv *t = &g_tlv[i];
    px = x * m[0] + y * m[4] + z * m[8] + m[12]; py = x * m[1] + y * m[5] + z * m[9] + m[13];
    pz = x * m[2] + y * m[6] + z * m[10] + m[14]; pw = x * m[3] + y * m[7] + z * m[11] + m[15];
    sx = (px / pw * 0.5 + 0.5) * 640.0; sy = (0.5 - py / pw * 0.5) * 480.0; sz = pz / pw; rhw = 1.0 / pw;
    t->x = (float)sx; t->y = (float)sy; t->z = (float)sz; t->rhw = (float)rhw; t->color = g_cube[i].color; t->u = g_cube[i].u; t->v = g_cube[i].v;
    h = (h ^ (DWORD)(int)(sx * 16.0)) * 16777619u; h = (h ^ (DWORD)(int)(sy * 16.0)) * 16777619u;
    h = (h ^ (DWORD)(int)(sz * 65536.0)) * 16777619u; h = (h ^ (DWORD)(int)(rhw * 65536.0)) * 16777619u; }
  return h; }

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

void start(void) {
  HMODULE dll; Obj dd = 0, d3d = 0, prim = 0, back = 0, dev = 0, tex = 0; HWND hwnd; int x, y, f, r;
  int frames = 120, text = 1, raw = 0, rounds = 50, warm = 10;
  DWORD check = 2166136261u, h = 0; double t0, tw, t1, tw2, c0, c1; int fail = 0;
  const char *p = GetCommandLineA();
  if (*p == '"') { for (p++; *p && *p != '"'; p++) {} if (*p) p++; } else while (*p && *p != ' ') p++;
  while (*p) { while (*p == ' ') p++; if (!*p) break;
    if (*p >= '0' && *p <= '9') frames = to_int(p); else if (word_is(p, "notext")) text = 0; else if (word_is(p, "raw")) raw = 1;
    else if (p[0] == 'c' && p[1] == 'p' && p[2] == 'u' && p[3] == '=') rounds = to_int(p + 4);
    while (*p && *p != ' ') p++; }
  if (frames < 1) frames = 1;
  if (warm >= frames) warm = 0;
  { LARGE_INTEGER q; QueryPerformanceFrequency(&q); freq = (double)q.u.HighPart * 4294967296.0 + (double)q.u.LowPart; }
  hwnd = make_window("CUBE 3D", WS_POPUP);
  dll = LoadLibraryA("ddraw.dll"); if (!dll) die("load ddraw.dll");
  { HRESULT (WINAPI *create)(void *, Obj *, const void *, void *) = (void *)GetProcAddress(dll, "DirectDrawCreateEx");
    if (!create || create(0, &dd, IID_DD7, 0) < 0) die("DirectDrawCreateEx"); }
  if (CALL(dd, 20, FCoop)(dd, hwnd, 0x11) < 0) die("SetCooperativeLevel");
  if (CALL(dd, 21, FMode)(dd, W, H, 16, 0, 0) < 0) die("SetDisplayMode");
  desc(0x1 | 0x20, 0x200 | 0x8 | 0x10 | 0x2000); sd[5] = 1;
  if (CALL(dd, 6, FSurface)(dd, sd, &prim, 0) < 0) die("CreateSurface primary");
  { static DWORD caps[4] = {0x4, 0, 0, 0}; if (CALL(prim, 12, FAttached)(prim, caps, &back) < 0) die("GetAttachedSurface"); }
  if (CALL(dd, 0, FQI)(dd, IID_D3D7, &d3d) < 0) die("QueryInterface IDirect3D7");
  if (CALL(d3d, 4, FDevice)(d3d, IID_HAL, back, &dev) < 0 || !dev) die("CreateDevice HAL");
  desc(0x1 | 0x2 | 0x4 | 0x1000, 0x1000); sd[2] = sd[3] = 64;
  sd[19] = 0x40; sd[21] = 16; sd[22] = 0xf800; sd[23] = 0x07e0; sd[24] = 0x001f;
  if (CALL(dd, 6, FSurface)(dd, sd, &tex, 0) < 0) die("CreateSurface texture");
  desc(0, 0);
  if (CALL(tex, 25, FLock)(tex, 0, sd, 1, 0) < 0) die("Lock texture");
  for (y = 0; y < 64; y++) { unsigned short *row = (unsigned short *)((char *)sd[9] + y * sd[4]);
    for (x = 0; x < 64; x++) { DWORD c = texel(x, y); row[x] = (unsigned short)((c >> 8 & 0xf800) | (c >> 5 & 0x07e0) | (c >> 3 & 0x1f)); } }
  CALL(tex, 32, FUnlock)(tex, 0);
  build_cube();
  /* 不用深度緩衝：凸立方體只要丟掉背面（逆時針，CULLMODE=3） */
  CALL(dev, 20, FState)(dev, 137, 0); CALL(dev, 20, FState)(dev, 22, 3); CALL(dev, 20, FState)(dev, 7, 0);
  if (raw) CALL(dev, 20, FState)(dev, 52, 1);
  t0 = tw = now_ms();
  for (f = 0; f < frames; f++) {
    pump();
    if (f == warm) tw = now_ms();
    check = compute(f, check);
    CALL(dev, 10, FClear)(dev, 0, 0, 1, 0xff101830, 1.0f, 0);
    CALL(dev, 5, FSimple)(dev);
    CALL(dev, 35, FSetTex)(dev, 0, tex);
    CALL(dev, 37, FTss)(dev, 0, 1, 4); CALL(dev, 37, FTss)(dev, 0, 2, 2); CALL(dev, 37, FTss)(dev, 0, 3, 0);
    CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, g_tlv, 36, 0);
    if (text) { char line[24] = "FRAME "; line[6 + put_num(line + 6, (unsigned)f)] = 0;
      g_hudn = 0; hud_line(8, 8, "CUBE 3D"); hud_line(8, 28, line);
      CALL(dev, 35, FSetTex)(dev, 0, 0);
      CALL(dev, 37, FTss)(dev, 0, 1, 2); CALL(dev, 37, FTss)(dev, 0, 2, 0);
      CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, g_hud, g_hudn, 0); }
    CALL(dev, 6, FSimple)(dev);
    CALL(prim, 11, FFlip)(prim, 0, 1);
  }
  t1 = now_ms();
  /* 先跑同樣回合數暖身（不計入）：翻譯器分層重編與 wasm 升級的一次性開銷會蓋過穩定期 */
  tw2 = now_ms();
  for (r = 0; r < rounds; r++) { h = 2166136261u; for (f = 0; f < frames; f++) h = compute(f, h); if (h != check) fail = 1; }
  c0 = now_ms();
  for (r = 0; r < rounds; r++) { h = 2166136261u; for (f = 0; f < frames; f++) h = compute(f, h); if (h != check) fail = 1; }
  c1 = now_ms();
  put_s("PERF cube_3d frames="); put_u((DWORD)frames); put_s(" warm="); put_u((DWORD)warm);
  put_s(" warm_ms="); put_f(tw - t0, 1); put_s(" steady_ms="); put_f(t1 - tw, 1);
  put_s(" ms_per_frame="); put_f((t1 - tw) / (double)(frames - warm), 3);
  put_s(" cpu_rounds="); put_u((DWORD)rounds); put_s(" cpu_warm_ms="); put_f(c0 - tw2, 1); put_s(" cpu_ms="); put_f(c1 - c0, 1);
  put_s(" cpu_ms_per_frame="); put_f(rounds ? (c1 - c0) / ((double)rounds * (double)frames) : 0.0, 4);
  put_s(" res=640x480 text="); put_u((DWORD)text); put_s(" raster="); put_s(raw ? "guest" : "device"); put_s(" backend=d3d7\n");
  put_s("RESULT cube_3d pass="); put_u(!fail); put_s(" fail="); put_u((DWORD)fail); put_s(" checksum="); put_x(check); put_s("\n");
  out[outn] = 0; say(out);
  ExitProcess((UINT)fail);
}
