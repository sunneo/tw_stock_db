/* 畫線測試：dev_line 要落在正確像素（水平、垂直、斜線、反向、超出畫面）。
 * 建置：gcc -o line_test line_test.c && ./line_test */
#include <string.h>
#include <stdio.h>
#include <assert.h>
#define __declspec(x)
#define WINAPI
#define __cdecl
static volatile unsigned int g_test_gpuflag;
#define GPU_HOSTFLAG g_test_gpuflag
#define RASTER_HOSTFLAG g_test_gpuflag
#define GPU_ANNOUNCE() ((void)0)
static unsigned int test_host_call(unsigned int op, void *p) { (void)op; (void)p; return 0; }
#define HOST_CALL(op, p) test_host_call(op, p)
#include "ddraw_shim.c"

/* ---- 假 Win32 ---- */
void Sleep(DWORD ms) { (void)ms; }
HANDLE GetProcessHeap(void) { return NULL; }
void *HeapAlloc(HANDLE h, DWORD f, DWORD n) { (void)h; void *p = malloc(n ? n : 1); if (p && (f & 8)) memset(p, 0, n); return p; }
BOOL HeapFree(HANDLE h, DWORD f, void *p) { (void)h; (void)f; free(p); return 1; }
DWORD GetTickCount(void) { return 0; }
HDC GetDC(HWND w) { (void)w; return malloc(1); }
HWND GetForegroundWindow(void) { return NULL; }
HWND GetActiveWindow(void) { return NULL; }
int IsWindowVisible(HWND w) { (void)w; return 0; }
int ClientToScreen(HWND w, LONG *p) { (void)w; (void)p; return 0; }
void *GetModuleHandleA(const char *n) { (void)n; return NULL; }
void *GetProcAddress(void *m, const char *n) { (void)m; (void)n; return NULL; }
HANDLE GetStdHandle(DWORD n) { (void)n; return NULL; }
BOOL WriteFile(HANDLE h, const void *b, DWORD n, DWORD *w, void *o) { (void)h; (void)b; (void)o; if (w) *w = n; return 1; }
int ReleaseDC(HWND w, HDC dc) { (void)w; free(dc); return 1; }
BOOL SetWindowTextA(HWND w, const char *t) { (void)w; (void)t; return 1; }
BOOL GetClientRect(HWND w, void *r) { (void)w; RECT_ *rc = r; rc->left = rc->top = 0; rc->right = 800; rc->bottom = 600; return 1; }
int StretchDIBits(HDC dc, int a, int b, int c, int d, int e, int f, int g, int h, const void *i, const void *j, UINT k, DWORD l)
{ (void)dc; (void)a; (void)b; (void)c; (void)d; (void)e; (void)f; (void)g; (void)h; (void)i; (void)j; (void)k; (void)l; return 1; }
HDC CreateCompatibleDC(HDC dc) { (void)dc; return malloc(1); }
HANDLE CreateDIBSection(HDC dc, const void *bmi, UINT u, void **bits, HANDLE s, DWORD o)
{ (void)dc; (void)u; (void)s; (void)o; const DWORD *d = bmi; const WORD *w = bmi;
  LONG h = (LONG)d[2]; if (h < 0) h = -h;
  *bits = malloc((size_t)d[1] * (w[7] / 8) * (size_t)h);
  return *bits; }                       /* handle 就是 bits，DeleteObject 釋放它 */
HANDLE SelectObject(HDC dc, HANDLE o) { (void)dc; (void)o; return NULL; }
BOOL DeleteDC(HDC dc) { free(dc); return 1; }
BOOL DeleteObject(HANDLE o) { free(o); return 1; }
int SaveDC(HDC dc) { (void)dc; return 1; }
BOOL RestoreDC(HDC dc, int n) { (void)dc; (void)n; return 1; }
int IntersectClipRect(HDC dc, int a, int b, int c, int d) { (void)dc; (void)a; (void)b; (void)c; (void)d; return 1; }
int SetStretchBltMode(HDC dc, int m) { (void)dc; (void)m; return 1; }

static Dev d;
static Surface *s;
static int lit(int x, int y) { return ((WORD *)(s->pixels + y * s->pitch))[x] != 0; }
static void line(float x0, float y0, float x1, float y1)
{
  RVtx a, b; memset(&a, 0, sizeof a); memset(&b, 0, sizeof b);
  a.x = x0; a.y = y0; b.x = x1; b.y = y1; a.iw = b.iw = 1; a.c = b.c = 0xffffffffu; a.ok = b.ok = 1;
  memset(s->pixels, 0, s->pitch * s->h);
  dev_line(&d, s, a, b);
}
/* 主軸每一格恰好一個像素，位置離理想直線不超過半格多一點 */
static void check(float x0, float y0, float x1, float y1)
{
  float dx = x1 - x0, dy = y1 - y0; int xmajor = (dx < 0 ? -dx : dx) >= (dy < 0 ? -dy : dy);
  int lo = (int)(xmajor ? (x0 < x1 ? x0 : x1) : (y0 < y1 ? y0 : y1));
  int hi = (int)(xmajor ? (x0 < x1 ? x1 : x0) : (y0 < y1 ? y1 : y0));
  int m, n, total = 0, x, y;
  line(x0, y0, x1, y1);
  for (y = 0; y < (int)s->h; y++) for (x = 0; x < (int)s->w; x++) total += lit(x, y);
  for (m = lo; m <= hi; m++) {
    if (m < 0 || m >= (int)(xmajor ? s->w : s->h)) continue;
    int count = 0, at = 0;
    for (n = 0; n < (int)(xmajor ? s->h : s->w); n++) if (xmajor ? lit(m, n) : lit(n, m)) { count++; at = n; }
    float t = xmajor ? (m - x0) / (dx ? dx : 1) : (m - y0) / (dy ? dy : 1);
    float ideal = xmajor ? y0 + t * dy : x0 + t * dx, err = at - ideal;
    if (count != 1 || err < -1.01f || err > 1.01f) {
      printf("FAIL (%g,%g)-(%g,%g) 第 %d 格：%d 個像素，位置 %d 理想 %.2f\n", x0, y0, x1, y1, m, count, at, ideal);
      exit(1); }
    total -= count;
  }
  assert(total == 0);   /* 線以外沒有多畫 */
}
int main(void)
{
  int i; unsigned r = 1;
  s = new_surface(64, 64, 16, DDSCAPS_BACKBUFFER); assert(s);
  d.surf = s; d.rs[22] = 3; d.tss[0][1] = 1;
  check(5, 10, 40, 10); check(40, 10, 5, 10); check(7, 3, 7, 50); check(7, 50, 7, 3);
  check(0, 0, 63, 63); check(63, 63, 0, 0); check(0, 63, 63, 0); check(2, 2, 60, 9); check(9, 60, 2, 2);
  check(20, 20, 20, 20);
  for (i = 0; i < 20000; i++) {
    int v[4], k; for (k = 0; k < 4; k++) { r = r * 1103515245u + 12345u; v[k] = (r >> 16) & 63; }
    check((float)v[0], (float)v[1], (float)v[2], (float)v[3]);
  }
  assert(d.rs[22] == 3);
  printf("line_test OK\n");
  return 0;
}
