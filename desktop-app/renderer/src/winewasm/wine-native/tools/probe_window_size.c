#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
/* 視窗大小探針（主控台版本）：建立 200x120 的視窗，印出 HWND、各 API 回傳值與矩形 */
static LRESULT CALLBACK wp(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_DESTROY) { PostQuitMessage(0); return 0; }
  return DefWindowProcA(h, m, w, l);
}
int main(void) {
  WNDCLASSA wc = {0}; HINSTANCE i = GetModuleHandleA(NULL); RECT wr = {-1,-1,-1,-1}, cr = {-1,-1,-1,-1};
  BOOL a, b; HWND h;
  wc.lpfnWndProc = wp; wc.hInstance = i; wc.lpszClassName = "sz";
  printf("register %u\n", (unsigned)RegisterClassA(&wc));
  h = CreateWindowA("sz", "sz", WS_OVERLAPPEDWINDOW, 0, 0, 200, 120, 0, 0, i, 0);
  printf("hwnd %p err %lu\n", (void *)h, (unsigned long)GetLastError());
  a = GetWindowRect(h, &wr); b = GetClientRect(h, &cr);
  printf("getwindowrect %d %ld,%ld,%ld,%ld\n", a, wr.left, wr.top, wr.right, wr.bottom);
  printf("getclientrect %d %ld,%ld,%ld,%ld\n", b, cr.left, cr.top, cr.right, cr.bottom);
  { HDC dc = GetDC(NULL);
    printf("logpixels %d x %d horz %d vert %d\n", GetDeviceCaps(dc, LOGPIXELSX), GetDeviceCaps(dc, LOGPIXELSY), GetDeviceCaps(dc, HORZRES), GetDeviceCaps(dc, VERTRES));
    ReleaseDC(NULL, dc); }
  { HDC dc2 = GetDC(NULL); TEXTMETRICA tm; BOOL ok = GetTextMetricsA(dc2, &tm);
    printf("textmetrics ok %d height %ld ext %ld avg %ld\n", ok, tm.tmHeight, tm.tmExternalLeading, tm.tmAveCharWidth);
    ReleaseDC(NULL, dc2); }
  { HDC dc3 = GetDC(NULL); LOGFONTA lf; int n = 0; memset(&lf, 0, sizeof lf); lf.lfCharSet = DEFAULT_CHARSET;
    n = EnumFontFamiliesExA(dc3, &lf, NULL, 0, 0); printf("font families enumerated %d\n", n); ReleaseDC(NULL, dc3); }
  printf("metrics minx %d miny %d maxtrackx %d maxtracky %d screenx %d frame %d cap %d\n",
         GetSystemMetrics(SM_CXMINTRACK), GetSystemMetrics(SM_CYMINTRACK), GetSystemMetrics(SM_CXMAXTRACK),
         GetSystemMetrics(SM_CYMAXTRACK), GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CXFRAME), GetSystemMetrics(SM_CYCAPTION));
  DestroyWindow(h);
  return 0;
}
