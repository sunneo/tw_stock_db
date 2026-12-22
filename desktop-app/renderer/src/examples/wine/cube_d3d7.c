/* 旋轉材質立方體：DirectDraw＋Direct3D 7（早期 dxdiag 的測試畫面那一代；全螢幕 640x480 16 位元翻頁）。 */
#include "cube_common.h"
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
typedef HRESULT (WINAPI *FXform)(Obj, DWORD, const float *);
typedef HRESULT (WINAPI *FState)(Obj, DWORD, DWORD);
typedef HRESULT (WINAPI *FSetTex)(Obj, DWORD, Obj);
typedef HRESULT (WINAPI *FTss)(Obj, DWORD, DWORD, DWORD);
typedef HRESULT (WINAPI *FDraw)(Obj, DWORD, DWORD, const void *, DWORD, DWORD);

static const DWORD IID_DD7[4] = {0x15e65ec0, 0x11d23b9c, 0x60002fb9, 0x5bea9797};
static const DWORD IID_D3D7[4] = {0xf5049e77, 0x11d24861, 0xa00007a4, 0xa82906c9};
static const DWORD IID_HAL[4] = {0x84E63DE0, 0x11CF46AA, 0x00006F81, 0x6E1520C0};

/* DDSURFACEDESC2（124 位元組）＝31 個 DWORD：[1]旗標 [2]高 [3]寬 [4]間距 [5]背景緩衝數 [9]點陣指標
 * [18..25]像素格式 [26]表面能力 */
static DWORD sd[31];
static void desc(DWORD flags, DWORD caps) { memset(sd, 0, sizeof(sd)); sd[0] = 124; sd[1] = flags; sd[18] = 32; sd[26] = caps; }

void start(void) {
  HMODULE dll; Obj dd = 0, d3d = 0, prim = 0, back = 0, dev = 0, tex = 0; HWND hwnd; float m[16]; int x, y;
  hwnd = make_window("DIRECT3D 7 CUBE", WS_POPUP);
  dll = LoadLibraryA("ddraw.dll"); if (!dll) die("load ddraw.dll");
  { HRESULT (WINAPI *create)(void *, Obj *, const void *, void *) = (void *)GetProcAddress(dll, "DirectDrawCreateEx");
    if (!create || create(0, &dd, IID_DD7, 0) < 0) die("DirectDrawCreateEx"); }
  if (CALL(dd, 20, FCoop)(dd, hwnd, 0x11) < 0) die("SetCooperativeLevel");
  if (CALL(dd, 21, FMode)(dd, W, H, 16, 0, 0) < 0) die("SetDisplayMode");
  desc(0x1 | 0x20, 0x200 | 0x8 | 0x10 | 0x2000); sd[5] = 1;           /* 主表面＋一張背景緩衝，可翻頁、可給立體裝置畫 */
  if (CALL(dd, 6, FSurface)(dd, sd, &prim, 0) < 0) die("CreateSurface primary");
  { static DWORD caps[4] = {0x4, 0, 0, 0}; if (CALL(prim, 12, FAttached)(prim, caps, &back) < 0) die("GetAttachedSurface"); }
  if (CALL(dd, 0, FQI)(dd, IID_D3D7, &d3d) < 0) die("QueryInterface IDirect3D7");
  if (CALL(d3d, 4, FDevice)(d3d, IID_HAL, back, &dev) < 0 || !dev) die("CreateDevice HAL");
  desc(0x1 | 0x2 | 0x4 | 0x1000, 0x1000); sd[2] = sd[3] = 64;          /* 565 材質 */
  sd[19] = 0x40; sd[21] = 16; sd[22] = 0xf800; sd[23] = 0x07e0; sd[24] = 0x001f;
  if (CALL(dd, 6, FSurface)(dd, sd, &tex, 0) < 0) die("CreateSurface texture");
  desc(0, 0);
  if (CALL(tex, 25, FLock)(tex, 0, sd, 1, 0) < 0) die("Lock texture");
  for (y = 0; y < 64; y++) { unsigned short *row = (unsigned short *)((char *)sd[9] + y * sd[4]);
    for (x = 0; x < 64; x++) { DWORD c = texel(x, y); row[x] = (unsigned short)((c >> 8 & 0xf800) | (c >> 5 & 0x07e0) | (c >> 3 & 0x1f)); } }
  CALL(tex, 32, FUnlock)(tex, 0);
  build_cube();
  CALL(dev, 20, FState)(dev, 137, 0); CALL(dev, 20, FState)(dev, 22, 1);
  m_view(m); CALL(dev, 11, FXform)(dev, 2, m); m_proj(m); CALL(dev, 11, FXform)(dev, 3, m);
  say("DIRECT3D 7 cube: running\n");
  while (pump()) {
    m_world(m, angle()); CALL(dev, 11, FXform)(dev, 1, m);
    CALL(dev, 10, FClear)(dev, 0, 0, 3, 0xff101830, 1.0f, 0);
    CALL(dev, 5, FSimple)(dev);
    CALL(dev, 20, FState)(dev, 7, 1);
    CALL(dev, 35, FSetTex)(dev, 0, tex);
    CALL(dev, 37, FTss)(dev, 0, 1, 4); CALL(dev, 37, FTss)(dev, 0, 2, 2); CALL(dev, 37, FTss)(dev, 0, 3, 0);
    CALL(dev, 25, FDraw)(dev, 4, FVF_VTX, g_cube, 36, 0);
    build_hud("DIRECT3D 7", "DEVICE HAL");
    CALL(dev, 20, FState)(dev, 7, 0);
    CALL(dev, 35, FSetTex)(dev, 0, 0);
    CALL(dev, 37, FTss)(dev, 0, 1, 2); CALL(dev, 37, FTss)(dev, 0, 2, 0);
    CALL(dev, 25, FDraw)(dev, 4, FVF_TLV, g_hud, g_hudn, 0);
    CALL(dev, 6, FSimple)(dev);
    CALL(prim, 11, FFlip)(prim, 0, 1);
    count_frame("DIRECT3D 7");
  }
  ExitProcess(0);
}
