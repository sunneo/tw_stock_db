/* 客體端測試：16 位元表面的 GetDC／ReleaseDC 行為。新舊轉接層各跑一次，輸出必須相同。
 * 建置：i686-w64-mingw32-gcc -O2 -o getdc_test.exe getdc_test.c -lddraw -lgdi32 -luser32 -ldxguid */
#define COBJMACROS
#include <windows.h>
#include <ddraw.h>
#include <stdio.h>

static void fill(IDirectDrawSurface7 *s, int w, int h, int seed)
{
    DDSURFACEDESC2 d; int x, y;
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d;
    IDirectDrawSurface7_Lock(s, NULL, &d, DDLOCK_WAIT, NULL);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++)
        ((WORD *)((BYTE *)d.lpSurface + y * d.lPitch))[x] = (WORD)(x * 31 + y * 1057 + seed);
    IDirectDrawSurface7_Unlock(s, NULL);
}
static unsigned sum(IDirectDrawSurface7 *s, int w, int h, WORD *at)
{
    DDSURFACEDESC2 d; int x, y; unsigned v = 2166136261u;
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d;
    IDirectDrawSurface7_Lock(s, NULL, &d, DDLOCK_WAIT, NULL);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) v = (v ^ ((WORD *)((BYTE *)d.lpSurface + y * d.lPitch))[x]) * 16777619u;
    if (at) *at = ((WORD *)((BYTE *)d.lpSurface + 5 * d.lPitch))[7];
    IDirectDrawSurface7_Unlock(s, NULL);
    return v;
}
/* 期望值：底圖、左上 20x20 塗白、(7,5) 綠 */
static void check(const char *name, IDirectDrawSurface7 *s, int w, int h)
{
    DDSURFACEDESC2 d; int x, y, bad = 0;
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d;
    IDirectDrawSurface7_Lock(s, NULL, &d, DDLOCK_WAIT, NULL);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
        WORD got = ((WORD *)((BYTE *)d.lpSurface + y * d.lPitch))[x], want = (WORD)(x * 31 + y * 1057 + 3);
        if (x < 20 && y < 20) want = 0xFFFF;
        if (x == 7 && y == 5) want = 0x07E0;
        if (got != want && bad++ < 3) printf("T %s diff %d,%d got=%04x want=%04x\n", name, x, y, got, want);
    }
    printf("T %s bad=%d pitch=%ld\n", name, bad, d.lPitch);
    IDirectDrawSurface7_Unlock(s, NULL);
}
static void run(const char *name, IDirectDrawSurface7 *s, int w, int h)
{
    HDC dc = 0, dc2 = 0; HRESULT hr, hr2; WORD px = 0; DDSURFACEDESC2 d; RECT r = { 0, 0, 20, 20 }, clip;
    fill(s, w, h, 3);
    hr = IDirectDrawSurface7_GetDC(s, &dc);
    printf("T %s getdc=%08lx see=%06lx\n", name, hr, GetPixel(dc, 7, 5));
    SetPixel(dc, 7, 5, RGB(255, 0, 0));
    FillRect(dc, &r, (HBRUSH)GetStockObject(WHITE_BRUSH));
    SetPixel(dc, 7, 5, RGB(0, 255, 0));
    SetTextColor(dc, RGB(1, 2, 3)); SetBkMode(dc, TRANSPARENT); SelectObject(dc, GetStockObject(SYSTEM_FIXED_FONT));
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d;
    hr2 = IDirectDrawSurface7_Lock(s, NULL, &d, DDLOCK_WAIT, NULL);
    if (SUCCEEDED(hr2)) IDirectDrawSurface7_Unlock(s, NULL);
    printf("T %s lock_during_dc=%08lx again=%08lx\n", name, hr2, IDirectDrawSurface7_GetDC(s, &dc2));
    IntersectClipRect(dc, 0, 0, 4, 4);
    hr = IDirectDrawSurface7_ReleaseDC(s, dc);
    { unsigned v = sum(s, w, h, &px); printf("T %s release=%08lx sum=%08x px=%04x\n", name, hr, v, px); }
    check(name, s, w, h);
    hr = IDirectDrawSurface7_GetDC(s, &dc);
    GetClipBox(dc, &clip);
    printf("T %s fresh color=%06lx bk=%d font=%d clip=%ld,%ld,%ld,%ld\n", name, GetTextColor(dc), GetBkMode(dc),
           GetCurrentObject(dc, OBJ_FONT) == GetStockObject(SYSTEM_FONT), clip.left, clip.top, clip.right, clip.bottom);
    SetPixel(dc, w - 1, h - 1, RGB(0, 0, 255)); SetPixel(dc, 0, h + 3, RGB(0, 0, 255));
    IDirectDrawSurface7_ReleaseDC(s, dc);
    printf("T %s after sum=%08x\n", name, sum(s, w, h, NULL));
}
int main(void)
{
    IDirectDraw7 *dd = NULL; IDirectDrawSurface7 *off = NULL, *pri = NULL, *back = NULL; DDSURFACEDESC2 d; DDSCAPS2 c; HWND hw; HRESULT hr;
    hw = CreateWindowA("STATIC", "t", WS_POPUP | WS_VISIBLE, 0, 0, 640, 480, 0, 0, 0, 0);
    if (FAILED(DirectDrawCreateEx(NULL, (void **)&dd, &IID_IDirectDraw7, NULL))) { puts("T nodd"); return 1; }
    IDirectDraw7_SetCooperativeLevel(dd, hw, DDSCL_EXCLUSIVE | DDSCL_FULLSCREEN);
    IDirectDraw7_SetDisplayMode(dd, 640, 480, 16, 0, 0);
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d; d.dwFlags = DDSD_CAPS | DDSD_BACKBUFFERCOUNT;
    d.ddsCaps.dwCaps = DDSCAPS_PRIMARYSURFACE | DDSCAPS_FLIP | DDSCAPS_COMPLEX; d.dwBackBufferCount = 1;
    hr = IDirectDraw7_CreateSurface(dd, &d, &pri, NULL);
    printf("T create=%08lx\n", hr);
    ZeroMemory(&c, sizeof c); c.dwCaps = DDSCAPS_BACKBUFFER;
    IDirectDrawSurface7_GetAttachedSurface(pri, &c, &back);
    ZeroMemory(&d, sizeof d); d.dwSize = sizeof d; d.dwFlags = DDSD_CAPS | DDSD_WIDTH | DDSD_HEIGHT; d.dwWidth = 333; d.dwHeight = 101;
    d.ddsCaps.dwCaps = DDSCAPS_OFFSCREENPLAIN | DDSCAPS_SYSTEMMEMORY;
    IDirectDraw7_CreateSurface(dd, &d, &off, NULL);
    run("back", back, 640, 480);
    run("off", off, 333, 101);
    IDirectDrawSurface7_Flip(pri, NULL, DDFLIP_WAIT);
    printf("T flip sum=%08x\n", sum(pri, 640, 480, NULL));
    IDirectDrawSurface7_Release(off); IDirectDrawSurface7_Release(pri);
    puts("T done");
    return 0;
}
