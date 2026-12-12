#include <windows.h>
static LRESULT CALLBACK wp(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
  case WM_PAINT: { PAINTSTRUCT ps; HDC dc = BeginPaint(h, &ps); Rectangle(dc, 10, 10, 100, 60); TextOutA(dc, 20, 20, "hello gui", 9); EndPaint(h, &ps); return 0; }
  case WM_TIMER: DestroyWindow(h); return 0;
  case WM_DESTROY: PostQuitMessage(7); return 0; }
  return DefWindowProcA(h, m, w, l);
}
int WINAPI WinMain(HINSTANCE i, HINSTANCE p, LPSTR c, int n) {
  WNDCLASSA wc = {0}; wc.lpfnWndProc = wp; wc.hInstance = i; wc.lpszClassName = "g0"; wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  RegisterClassA(&wc);
  HWND h = CreateWindowA("g0", "g0", WS_OVERLAPPEDWINDOW, 0, 0, 200, 120, 0, 0, i, 0);
  ShowWindow(h, SW_SHOW); UpdateWindow(h); SetTimer(h, 1, 200, 0);
  MSG m; while (GetMessageA(&m, 0, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageA(&m); }
  return (int)m.wParam;
}
