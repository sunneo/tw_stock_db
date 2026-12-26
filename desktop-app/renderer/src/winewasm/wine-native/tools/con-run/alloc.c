/* 視窗程式自己開主控台（AllocConsole）：-mwindows 編譯 */
#include <windows.h>
#include <string.h>
static LRESULT CALLBACK P(HWND w, UINT m, WPARAM a, LPARAM b) { return DefWindowProcA(w, m, a, b); }
int WINAPI WinMain(HINSTANCE i, HINSTANCE p, LPSTR c, int s) {
  WNDCLASSA k; HWND w; DWORD n; char t[64]; HANDLE h; MSG m; memset(&k, 0, sizeof k); k.lpfnWndProc = P; k.hInstance = i; k.lpszClassName = "con"; k.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1); RegisterClassA(&k);
  w = CreateWindowA("con", "gui", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 40, 40, 300, 200, 0, 0, i, 0); UpdateWindow(w); while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE)) DispatchMessageA(&m);
  if (!AllocConsole()) return 1; h = GetStdHandle(STD_OUTPUT_HANDLE); WriteFile(h, "console of a GUI program\r\nname? ", 32, &n, 0); if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), t, 63, &n, 0)) return 2;
  return n == 4 && !memcmp(t, "hi\r\n", 4) ? 9 : (int)n;
}
