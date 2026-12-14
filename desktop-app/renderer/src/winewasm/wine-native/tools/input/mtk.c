/* 輸入驗收用的小 GUI 程式（只匯入 user32／gdi32／kernel32／msvcrt，不需要 comctl32／shell32）。
 * 行為：
 *   左鍵按下 → 在該處畫黑方塊、印 "LBUTTONDOWN x y"
 *   右鍵按下 → 在該處畫紅方塊、印 "RBUTTONDOWN x y"
 *   鍵盤按下 → 印 "KEYDOWN vk"；Escape → PostQuitMessage(7)
 * 視窗是 WS_POPUP 在 (0,0)，因此客戶區座標＝螢幕座標，注入腳本可直接用螢幕座標。
 * 建置（WSL）：i686-w64-mingw32-gcc -Os -s -mwindows -o mtk.exe mtk.c -luser32 -lgdi32 */
#include <windows.h>
#include <stdio.h>
#include <string.h>

#define MAX_CELLS 64
static int g_cx[MAX_CELLS], g_cy[MAX_CELLS], g_kind[MAX_CELLS];
static int g_ncells = 0;

static void add_cell(int x, int y, int kind)
{
    if (g_ncells < MAX_CELLS)
    {
        g_cx[g_ncells] = x; g_cy[g_ncells] = y; g_kind[g_ncells] = kind;
        g_ncells++;
    }
}

static LRESULT CALLBACK WndProc(HWND h, UINT m, WPARAM w, LPARAM l)
{
    switch (m)
    {
    case WM_LBUTTONDOWN:
        printf("LBUTTONDOWN %d %d\n", (int)(short)LOWORD(l), (int)(short)HIWORD(l));
        add_cell((short)LOWORD(l), (short)HIWORD(l), 0);
        InvalidateRect(h, NULL, TRUE);
        return 0;
    case WM_RBUTTONDOWN:
        printf("RBUTTONDOWN %d %d\n", (int)(short)LOWORD(l), (int)(short)HIWORD(l));
        add_cell((short)LOWORD(l), (short)HIWORD(l), 1);
        InvalidateRect(h, NULL, TRUE);
        return 0;
    case WM_CHAR:
        printf("CHAR %u\n", (unsigned)w);
        return 0;
    case WM_MOUSEWHEEL:
        printf("WHEEL %d\n", (int)(short)HIWORD(w));
        return 0;
    case WM_KEYDOWN:
        printf("KEYDOWN %u\n", (unsigned)w);
        if (w == VK_ESCAPE) { UpdateWindow(h); PostQuitMessage(7); }   /* 先同步重繪（畫出所有方塊），再結束 */
        return 0;
    case WM_PAINT:
    {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(h, &ps);
        int i;
        for (i = 0; i < g_ncells; i++)
        {
            RECT r;
            HBRUSH b = CreateSolidBrush(g_kind[i] ? RGB(255, 0, 0) : RGB(0, 0, 0));
            r.left = g_cx[i] - 10; r.top = g_cy[i] - 10; r.right = g_cx[i] + 10; r.bottom = g_cy[i] + 10;
            FillRect(dc, &r, b);
            DeleteObject(b);
        }
        EndPaint(h, &ps);
        return 0;
    }
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcA(h, m, w, l);
}

int WINAPI WinMain(HINSTANCE hi, HINSTANCE hp, LPSTR cmd, int show)
{
    WNDCLASSA wc;
    HWND h;
    MSG msg;
    (void)hp; (void)cmd; (void)show;
    memset(&wc, 0, sizeof(wc));
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hi;
    wc.lpszClassName = "MTWIN";
    wc.hCursor = LoadCursorA(NULL, (LPCSTR)IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    RegisterClassA(&wc);
    h = CreateWindowA("MTWIN", "mt", WS_POPUP | WS_VISIBLE, 0, 0, 300, 200, NULL, NULL, hi, NULL);
    ShowWindow(h, SW_SHOW);
    UpdateWindow(h);
    SetForegroundWindow(h);
    printf("READY\n");
    /* 非阻塞版（mtk.c）：PeekMessageA 輪詢；每次 get_message 都讓宿主有機會注入下一個輸入事件 */
    for (;;)
    {
        if (PeekMessageA(&msg, NULL, 0, 0, PM_REMOVE))
        {
            if (msg.message == WM_QUIT) break;
            TranslateMessage(&msg);
            DispatchMessageA(&msg);
        }
    }
    printf("QUIT %d\n", (int)msg.wParam);
    return (int)msg.wParam;
}
