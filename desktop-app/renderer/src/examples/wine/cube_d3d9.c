/* 旋轉材質立方體：Direct3D 9。 */
#include "cube_common.h"
#ifndef CUBE_D3D8
#define API "DIRECT3D 9"
#define DLL "d3d9.dll"
#define ENTRY "Direct3DCreate9"
#define SDK 32
#define I_CREATEDEVICE 16
#define I_PRESENT 17
#define I_CREATETEX 23
#define I_BEGIN 41
#define I_END 42
#define I_CLEAR 43
#define I_XFORM 44
#define I_RS 57
#define I_SETTEX 65
#define I_TSS 67
#define I_DRAWUP 83
#define I_FVF 89
#define I_LOCK 19
#define I_UNLOCK 20
#define WORLD 256
#endif
typedef HRESULT (WINAPI *FSimple)(Obj);
typedef HRESULT (WINAPI *FCreateDevice)(Obj, UINT, UINT, HWND, DWORD, void *, Obj *);
typedef HRESULT (WINAPI *FPresent)(Obj, const void *, const void *, HWND, const void *);
typedef HRESULT (WINAPI *FClear)(Obj, DWORD, const void *, DWORD, DWORD, float, DWORD);
typedef HRESULT (WINAPI *FXform)(Obj, DWORD, const float *);
typedef HRESULT (WINAPI *FState)(Obj, DWORD, DWORD);
typedef HRESULT (WINAPI *FSetTex)(Obj, DWORD, Obj);
typedef HRESULT (WINAPI *FTss)(Obj, DWORD, DWORD, DWORD);
typedef HRESULT (WINAPI *FDrawUP)(Obj, DWORD, UINT, const void *, UINT);
typedef HRESULT (WINAPI *FFvf)(Obj, DWORD);
typedef HRESULT (WINAPI *FLock)(Obj, UINT, void *, const void *, DWORD);
typedef HRESULT (WINAPI *FUnlock)(Obj, UINT);

void start(void) {
  HMODULE dll; Obj d3d, dev = 0, tex = 0; HWND hwnd; DWORD pp[16]; float m[16]; const char *kind = "DEVICE HAL HW-VERTEX";
  struct { INT pitch; void *bits; } lr; int x, y; HRESULT hr;
  hwnd = make_window(API " CUBE", WS_OVERLAPPEDWINDOW);
  dll = LoadLibraryA(DLL); if (!dll) die("load " DLL);
  { Obj (WINAPI *create)(UINT) = (void *)GetProcAddress(dll, ENTRY); if (!create) die(ENTRY); d3d = create(SDK); }
  if (!d3d) die("create object");
  memset(pp, 0, sizeof(pp)); pp[0] = W; pp[1] = H; pp[2] = 22; pp[3] = 1;
#ifdef CUBE_D3D8
  pp[5] = 1; pp[6] = (DWORD)hwnd; pp[7] = 1; pp[8] = 1; pp[9] = 80;
#else
  pp[6] = 1; pp[7] = (DWORD)hwnd; pp[8] = 1; pp[9] = 1; pp[10] = 80;   /* 9 版多一格 MultiSampleQuality */
#endif
  hr = CALL(d3d, I_CREATEDEVICE, FCreateDevice)(d3d, 0, 1, hwnd, 0x40, pp, &dev);
  if (hr < 0 || !dev) { kind = "DEVICE HAL SW-VERTEX"; hr = CALL(d3d, I_CREATEDEVICE, FCreateDevice)(d3d, 0, 1, hwnd, 0x20, pp, &dev); }
  if (hr < 0 || !dev) die("CreateDevice HAL");
#ifdef CUBE_D3D8
  { HRESULT (WINAPI *ct)(Obj, UINT, UINT, UINT, DWORD, DWORD, DWORD, Obj *) = (void *)VT(dev)[I_CREATETEX]; hr = ct(dev, 64, 64, 1, 0, 21, 1, &tex); }
#else
  { HRESULT (WINAPI *ct)(Obj, UINT, UINT, UINT, DWORD, DWORD, DWORD, Obj *, void *) = (void *)VT(dev)[I_CREATETEX]; hr = ct(dev, 64, 64, 1, 0, 21, 1, &tex, 0); }
#endif
  if (hr < 0 || !tex) die("CreateTexture");
  if (CALL(tex, I_LOCK, FLock)(tex, 0, &lr, 0, 0) < 0) die("LockRect");
  for (y = 0; y < 64; y++) for (x = 0; x < 64; x++) ((DWORD *)((char *)lr.bits + y * lr.pitch))[x] = 0xff000000 | texel(x, y);
  CALL(tex, I_UNLOCK, FUnlock)(tex, 0);
  build_cube();
  CALL(dev, I_RS, FState)(dev, 7, 1); CALL(dev, I_RS, FState)(dev, 137, 0); CALL(dev, I_RS, FState)(dev, 22, 1);
  m_view(m); CALL(dev, I_XFORM, FXform)(dev, 2, m); m_proj(m); CALL(dev, I_XFORM, FXform)(dev, 3, m);
  say(API " cube: running\n");
  while (pump()) {
    m_world(m, angle()); CALL(dev, I_XFORM, FXform)(dev, WORLD, m);
    CALL(dev, I_CLEAR, FClear)(dev, 0, 0, 3, 0xff101830, 1.0f, 0);
    CALL(dev, I_BEGIN, FSimple)(dev);
    CALL(dev, I_RS, FState)(dev, 7, 1);
    CALL(dev, I_SETTEX, FSetTex)(dev, 0, tex);
    CALL(dev, I_TSS, FTss)(dev, 0, 1, 4); CALL(dev, I_TSS, FTss)(dev, 0, 2, 2); CALL(dev, I_TSS, FTss)(dev, 0, 3, 0);
    CALL(dev, I_FVF, FFvf)(dev, FVF_VTX);
    CALL(dev, I_DRAWUP, FDrawUP)(dev, 4, 12, g_cube, sizeof(Vtx));
    build_hud(API, kind);
    CALL(dev, I_RS, FState)(dev, 7, 0);
    CALL(dev, I_SETTEX, FSetTex)(dev, 0, 0);
    CALL(dev, I_TSS, FTss)(dev, 0, 1, 2); CALL(dev, I_TSS, FTss)(dev, 0, 2, 0); /* 只取頂點色 */
    CALL(dev, I_FVF, FFvf)(dev, FVF_TLV);
    CALL(dev, I_DRAWUP, FDrawUP)(dev, 4, g_hudn / 3, g_hud, sizeof(Tlv));
    CALL(dev, I_END, FSimple)(dev);
    CALL(dev, I_PRESENT, FPresent)(dev, 0, 0, 0, 0);
    count_frame(API);
  }
  ExitProcess(0);
}
