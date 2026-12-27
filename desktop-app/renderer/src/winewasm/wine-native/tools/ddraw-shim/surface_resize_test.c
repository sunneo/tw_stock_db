/* 表面改尺寸的宿主端測試：直接 include 轉接層，用假的 Win32 函式。
 * 重現 Diablo II -w 切解析度死當：640x480x16 放大到 800x600 時舊碼只改 w/h/pitch
 * 不重配置，照新 pitch 寫最後一列就寫穿舊緩衝加 guard 到相鄰 heap。
 * 建置（任一有 ASan 的 gcc/clang）：
 *   gcc -fsanitize=address -g -o surface_resize_test surface_resize_test.c && ./surface_resize_test
 * 舊碼在 ASan 下會在寫最後一像素時報 heap-buffer-overflow。 */
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <assert.h>
#define __declspec(x)
#define WINAPI
#define __cdecl
static volatile unsigned int g_test_gpuflag;
#define GPU_HOSTFLAG g_test_gpuflag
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

static void set_desc(Surface *s, DWORD fl, DWORD w, DWORD h, DWORD pitch, void *lp)
{
  DWORD d[27]; memset(d, 0, sizeof d); d[0] = sizeof d; d[1] = fl; d[2] = h; d[3] = w; d[4] = pitch; d[9] = (DWORD)(size_t)lp;
  assert(Surf_SetSurfaceDesc(s, d, 0) == DD_OK);
}
static void write_pattern(Surface *s)
{
  DWORD x, y;
  for (y = 0; y < s->h; y++) for (x = 0; x < s->w; x++)
    ((WORD *)(s->pixels + y * s->pitch))[x] = (WORD)(x * 31 + y * 1057);
}
static void check_pattern(Surface *s, DWORD w, DWORD h)
{
  DWORD x, y;
  assert(s->w == w && s->h == h && s->pitch >= w * 2 && s->pixcap >= s->pitch * s->h);
  for (y = 0; y < h; y++) for (x = 0; x < w; x++)
    assert(((WORD *)(s->pixels + y * s->pitch))[x] == (WORD)(x * 31 + y * 1057));
}

int main(void)
{
  /* 主表面＋後緩衝 640x480，來回切 800x600 三次，每次照新 pitch 寫滿再驗 */
  Surface *pri = new_surface(640, 480, 16, DDSCAPS_PRIMARYSURFACE);
  Surface *back = new_surface(640, 480, 16, DDSCAPS_BACKBUFFER);
  int i;
  assert(pri && back);
  pri->attached = back;
  for (i = 0; i < 3; i++) {
    set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT | DDSD_PITCH, 800, 600, 1600, NULL);
    assert(back->w == 800 && back->h == 600 && back->pixcap >= 1600u * 600u);  /* 後緩衝跟著放大 */
    write_pattern(back); check_pattern(back, 800, 600);
    write_pattern(pri); check_pattern(pri, 800, 600);
    Surf_Flip(pri, NULL, 0);
    set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT, 640, 480, 0, NULL);              /* 沒給 pitch：跟著寬走 */
    assert(pri->pitch == 1280 && back->pitch == 1280);
    write_pattern(back); check_pattern(back, 640, 480);
  }
  printf("640<->800 來回三次、後緩衝跟隨 OK\n");

  /* 只給寬高放大：pitch 必須跟著變，列不可重疊 */
  set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT, 800, 600, 0, NULL);
  assert(pri->pitch == 1600);
  write_pattern(pri); check_pattern(pri, 800, 600);
  printf("只給寬高時 pitch 跟隨 OK\n");

  /* 縮小後內容保留左上、再放大不越界 */
  set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT, 640, 480, 0, NULL);
  check_pattern(pri, 640, 480);
  set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT, 800, 600, 0, NULL);
  { DWORD x, y; for (y = 0; y < 480; y++) for (x = 0; x < 640; x++)   /* 左上仍是舊圖案（逐列複製） */
      assert(((WORD *)(pri->pixels + y * pri->pitch))[x] == (WORD)(x * 31 + y * 1057)); }
  printf("縮放保留左上內容 OK\n");

  /* 呼叫端記憶體（extmem）放大超過原容量：換成自己的緩衝，不寫穿呼叫端的 */
  {
    BYTE *ext = malloc(640 * 480 * 2);
    Surface *off = new_surface(640, 480, 16, DDSCAPS_OFFSCREENPLAIN);
    memset(ext, 0xA5, 640 * 480 * 2);
    assert(surf_resize(off, 640, 480, 1280, ext, 1) == DD_OK);   /* 宿主指標比 DWORD 寬，不經描述傳 */
    assert(off->extmem && off->pixels == ext);
    set_desc(off, DDSD_WIDTH | DDSD_HEIGHT, 800, 600, 0, NULL);
    assert(off->pixels != ext && off->pixcap >= 1600u * 600u);
    write_pattern(off); check_pattern(off, 800, 600);
    assert(ext[0] == 0xA5 && ext[640 * 480 * 2 - 1] == 0xA5);   /* 呼叫端的記憶體沒被寫穿 */
    free(ext);
    Surf_Release(off);
    printf("extmem 放大換緩衝 OK\n");
  }

  /* 無效描述不改狀態：lpSurface 為空、尺寸為零 */
  {
    DWORD d[27]; memset(d, 0, sizeof d); d[0] = sizeof d;
    d[1] = DDSD_WIDTH | DDSD_LPSURFACE; d[3] = 1024; d[9] = 0;
    assert(Surf_SetSurfaceDesc(pri, d, 0) != DD_OK && pri->w == 800);
    d[1] = DDSD_HEIGHT; d[2] = 0;
    assert(Surf_SetSurfaceDesc(pri, d, 0) != DD_OK && pri->h == 600);
    printf("無效描述不改狀態 OK\n");
  }

  /* Blt 部分在畫面外（含負座標）：裁切後不越界，畫面內的部分正確 */
  {
    Surface *src = new_surface(64, 64, 16, DDSCAPS_OFFSCREENPLAIN);
    RECT_ dst = { -32, -32, 32, 32 }, sr = { 0, 0, 64, 64 };
    write_pattern(src);
    memset(pri->pixels, 0, pri->pitch * pri->h);
    assert(Surf_Blt(pri, &dst, src, &sr, 0, NULL) == DD_OK);
    assert(((WORD *)pri->pixels)[0] == (WORD)(32 * 31 + 32 * 1057));
    assert(Surf_BltFast(pri, (DWORD)-16, (DWORD)-16, src, &sr, 0) == DD_OK);
    assert(((WORD *)pri->pixels)[0] == (WORD)(16 * 31 + 16 * 1057));
    Surf_Release(src);
    printf("Blt 負座標裁切 OK\n");
  }

  /* GetDC 後改尺寸、重複 ReleaseDC：不讀已釋放的點陣區 */
  {
    HDC dc = NULL;
    assert(Surf_GetDC(pri, &dc) == DD_OK && dc);
    set_desc(pri, DDSD_WIDTH | DDSD_HEIGHT, 640, 480, 0, NULL);
    assert(Surf_ReleaseDC(pri, dc) == DD_OK);
    assert(Surf_ReleaseDC(pri, dc) == DD_OK);
    printf("GetDC 後改尺寸＋重複 ReleaseDC OK\n");
  }

  Surf_Release(pri);   /* 連帶釋放後緩衝 */
  printf("surface_resize_test OK\n");
  return 0;
}
