/* d3d9-shim: freestanding PE32 d3d9.dll replacement for Wine-on-wasm.
   Forked 2026-12-22 from d3d8_shim.c (software rasterizer core shared
   verbatim). Step 1: Direct3DCreate9 + IDirect3D9 vt (17 entries:
   CheckDeviceFormatConversion inserted at 13, EnumAdapterModes and
   GetAdapterModeCount take a format arg, CheckDeviceMultiSampleType
   quality out-param, adapter identifier zeroed 1100B) + PP9 layout
   (14 DWORD: MultiSampleQuality added, PresentationInterval last).
   Step 2 (2026-12-22): IDirect3DDevice9 vt (119 entries, d3d9.h
   order), D3DSURFACE_DESC9/VOLUME_DESC9 field order, sampler state
   split (samp[16][14] mirrored into the legacy TSS slots the
   rasterizer reads), shader/declaration/state-block/query objects
   (storage + constants F/I/B; execution still not implemented),
   SetRenderTarget(index)/SetDepthStencilSurface split,
   StretchRect/ColorFill/UpdateSurface/GetRenderTargetData/
   CreateOffscreenPlainSurface, scissor rect (RS174 applied in
   plot_px), stream offset/freq, swap chain9 vt (10).
   Direct3DCreate9Ex not exported yet.
   ---- inherited d3d8 notes ----
   Software framebuffer presented via GDI StretchDIBits, same route as
   ddraw/opengl shims. Step 1 (2026-12-22): Direct3DCreate8,
   IDirect3D8 adapter queries + CreateDevice, IDirect3DDevice8
   Clear/BeginScene/EndScene/Present/GetBackBuffer/Reset/render-state
   + transform/viewport/material/light storage, IDirect3DSurface8
   LockRect/UnlockRect/GetDesc, IDirect3DTexture8 (LockRect level
   signature vt16) + IDirect3DVertexBuffer8/IndexBuffer8 (Lock vt11).
   Step 2 (2026-12-22): DrawPrimitive/UP/Indexed(+UP) software
   rasterizer: FVF parse (XYZ/XYZRHW/NORMAL/DIFFUSE/TEXn), world*view*
   proj transform, viewport, z-test/write, cull, stage0 texture
   modulate (nearest, wrap), stage1 BUMPENVMAP DuDv uv offset
   (0.1 scale), alpha test/blend common factors, simple directional
   lighting when enabled, fog (linear/exp/exp2, eye depth=1/iw),
    stencil (func/ref/mask/writemask, fail/zfail/pass ops, Clear
   stencil), color-write mask (RS168), texture addressing
   wrap/mirror/clamp/border + point/linear filter (TSS 13-17),
   lighting: 8 lights (directional/point/spot, attenuation, cone),
   material ambient/emissive/specular (Blinn, RS29 SPECULARENABLE,
   RS139 AMBIENT, RS142 LOCALVIEWER, material sources 145-148),
   FVF specular colour interpolated separately, added post-texture,
   user clip planes (Set/GetClipPlane, RS47 CLIPPLANEENABLE bits,
   world-space plane distance interpolated, discard <0; XYZRHW
   evaluated in screen space), texture palettes (Set/GetPaletteEntries
   vt66/67, Set/GetCurrentTexturePalette vt68/69, 16 palettes x256,
   P8=41/A8P8=40 sampling through current palette),
   ProcessVertices (vt74: transform+lighting into XYZRHW dest VB,
   D3DPV_DONOTCOPYDATA=1 writes only generated diffuse/specular;
   texcoords copied raw, no tex transform/gen yet),
   cursor (SetCursorProperties/Position, ShowCursor counter,
   alpha-composited in Present), gamma ramp storage applied in
   Present via temp copy, clip status storage, GetInfo zero-fill,
   CreateAdditionalSwapChain (own fb, Present/GetFrontBuffer,
   GetBackBuffer as extra slot 5),
   vertex/pixel shader objects (vt75/78-93: declaration/function
   storage with terminator scan, handle Set/Get/Delete, constant
   registers 96 VS / 8 PS; shader execution not implemented and
   caps still report version 0, drawing keeps FVF layout). */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC;
typedef unsigned char BYTE; typedef unsigned short WORD;
typedef float FLOAT; typedef int INT; typedef unsigned UINT;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,LONG*);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,UINT,DWORD);
#define D3D_OK 0
#define D3DERR_INVALIDCALL ((LONG)0x8876086C)
#define E_NOINTERFACE ((LONG)0x80004002)
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static void cp(void*d,const void*s,int n){ BYTE*a=d; const BYTE*b=s; int i; for(i=0;i<n;i++)a[i]=b[i]; }
typedef struct { DWORD Width,Height,RefreshRate,Format; } D3DDISPLAYMODE;
typedef struct { DWORD Format,Type,Usage,Pool,MultiSampleType,MultiSampleQuality,Width,Height; } D3DSURFACE_DESC; /* D3DSURFACE_DESC9 order */
typedef struct {
  UINT BackBufferWidth,BackBufferHeight,BackBufferFormat,BackBufferCount;
  UINT MultiSampleType,MultiSampleQuality,SwapEffect; HWND hDeviceWindow;
  BOOL Windowed; BOOL EnableAutoDepthStencil; UINT AutoDepthStencilFormat;
  DWORD Flags; UINT FullScreen_RefreshRateInHz,PresentationInterval;
} D3DPRESENT_PARAMETERS;
#define D3DG_TYPES
#include "../d3d-common/d3d_gpu.inc"
typedef struct Dev Dev; typedef struct Surf Surf; typedef struct Tex Tex; typedef struct Buf Buf;
/* state block snapshot: values + per-field dirty masks (only dirty
 * fields are applied/captured, matching recorded-state semantics) */
typedef struct {
  int used; DWORD type;
  DWORD rs[256]; BYTE rsDirty[256];
  float xf[NXF][16]; BYTE xfDirty[NXF];
  DWORD vp[6]; int vpDirty;
  BYTE mat[68]; int matDirty;
  BYTE lights[8][104]; BYTE lightDirty[8]; int lightOn[8]; BYTE lightOnDirty[8];
  void*tex[8]; BYTE texDirty[8];
  DWORD tss[8][32]; BYTE tssDirty[8][32];
  float clip[6][4]; BYTE clipDirty[6];
  DWORD fvf; int fvfDirty;
} SB;
/* sfmt＝記憶體裡實際的像素格式（畫面類一律 32 位元 21）；bind＝裝置自己還在用，放開後才釋放 */
struct Surf { void**vt; LONG ref; Dev*dev; DWORD w,h,fmt; DWORD*bits; int ownBits; DWORD sfmt; Tex*tex; int bind,ro; };
struct Dev {
  void**vt; LONG ref; void*d3d; HWND hwnd; DWORD w,h,fmt; /* w h fb＝目前的繪圖目標；背景緩衝在 back */
  GDev g; DWORD rtfmt,palVer,zcap; Surf*rt;
  DWORD*fb; float*zb; DWORD*zbi; BYTE*stb; Surf*back; Surf*depth;
  int inScene; DWORD rs[256]; float xf[NXF][16]; DWORD vp[6];
  BYTE mat[68]; BYTE lights[8][104]; int lightOn[8];
  void*tex[8]; DWORD tss[8][32]; void*streamVb; DWORD streamStride;
  void*indices; DWORD indexBase; DWORD fvf;
  float clip[6][4];
  SB sb[16]; int sbRecording; SB sbBase;
  DWORD pal[16][256]; BYTE palSet[16]; UINT curPal;
  WORD gamma[3][256]; int gammaNonId;
  Surf*curBmp; UINT curHotX,curHotY; int curX,curY,curShow;
  DWORD clipUnion,clipInter;
  struct { int used; DWORD declLen,funcLen; DWORD*decl; DWORD*func; } vs[16],ps[16];
  DWORD curVS,curPS; float vsConst[256][4]; float psConst[224][4];
  void*curVSObj; void*curPSObj; void*curDecl;
  DWORD samp[16][14]; LONG scissor[4]; int swvp; float npatch; int dialog;
  DWORD streamOff,streamFreq; Surf*mrt[4]; int nSwap; DWORD pp[14];
  int vsConstI[16][4]; int psConstI[16][4]; BOOL vsConstB[16],psConstB[16];
  struct { int used; UINT handle; int kind; float segs[4]; DWORD info[7]; } patch[16];
};
typedef struct { void**vt; LONG ref; } D3D8;
static LONG WINAPI unk_qi(void*self,const void*iid,void**out){
  (void)iid; if(!out)return E_NOINTERFACE; *out=self;
  (*(LONG*)((BYTE*)self+4))++; return D3D_OK; }
static DWORD WINAPI unk_addref(void*self){ return ++(*(LONG*)((BYTE*)self+4)); }
static DWORD WINAPI unk_release(void*self){
  LONG r=--(*(LONG*)((BYTE*)self+4)); if(r<=0)HeapFree(GetProcessHeap(),0,self);
  return r<0?0:(DWORD)r; }
/* ---- surface ---- */
static LONG WINAPI surf_getdev(Surf*s,Dev**out){ if(out)*out=s->dev; return D3D_OK; }
static LONG WINAPI surf_setpriv(void*a,const void*b,const void*c,DWORD d,DWORD e){(void)a;(void)b;(void)c;(void)d;(void)e;return D3D_OK;}
static LONG WINAPI surf_getpriv(void*a,const void*b,void*c,DWORD*d){(void)a;(void)b;(void)c;if(d)*d=0;return D3D_OK;}
static LONG WINAPI surf_freepriv(void*a,const void*b){(void)a;(void)b;return D3D_OK;}
static LONG WINAPI surf_container(void*a,const void*b,void**c){(void)a;(void)b;if(c)*c=NULL;return E_NOINTERFACE;}
static LONG WINAPI surf_desc(Surf*s,D3DSURFACE_DESC*d){
  if(!d)return D3DERR_INVALIDCALL; z(d,sizeof(*d));
  d->Width=s->w; d->Height=s->h; d->Format=s->fmt; d->Type=1;
  return D3D_OK; }
static int fmt_bits(DWORD f){
  switch(f){ case 20: return 24; case 23: case 24: case 25: case 26: case 29: case 30: case 40: case 51: case 60: case 61: return 16;
    case 27: case 28: case 41: case 50: case 52: return 8; default: return 32; } }
static DWORD fmt_block(DWORD f){ /* DXT1..5：4x4 一塊的位元組數，其他 0 */
  return f==0x31545844?8:(f&0xF8FFFFFF)==0x30545844&&(f>>24)<=0x35?16:0; }
static DWORD fmt_pitch(DWORD f,DWORD w){ DWORD b=fmt_block(f); return b?(w+3)/4*b:w*(DWORD)fmt_bits(f)/8; }
static DWORD fmt_rows(DWORD f,DWORD h){ return fmt_block(f)?(h+3)/4:h; }
static DWORD fmt_at(DWORD f,DWORD pitch,LONG x,LONG y){ DWORD b=fmt_block(f); return b?(DWORD)(y/4)*pitch+(DWORD)(x/4)*b:(DWORD)y*pitch+(DWORD)x*(DWORD)fmt_bits(f)/8; }
static void gpu_rd(const void*bits); static void gpu_wr(const void*bits); static void gpu_drop(const void*bits); static void surf_wrote(Surf*s); static void tex_unbind(Tex*t);
static LONG WINAPI surf_lock(Surf*s,void*lr,const LONG*rect,DWORD flags){
  if(!lr||!s->bits)return D3DERR_INVALIDCALL;
  DWORD*pitch=(DWORD*)lr; void**bits=(void**)((BYTE*)lr+4);
  gpu_rd(s->bits); s->ro=(flags&0x10)!=0; /* READONLY */
  *pitch=fmt_pitch(s->sfmt,s->w);
  *bits=(BYTE*)s->bits+(rect?fmt_at(s->sfmt,*pitch,rect[0],rect[1]):0);
  return D3D_OK; }
static LONG WINAPI surf_unlock(Surf*s){ if(!s->ro)surf_wrote(s); return D3D_OK; }
static void surf_free(Surf*s){
  if(s->tex)tex_unbind(s->tex);
  if(s->ownBits&&s->bits){ gpu_drop(s->bits); HeapFree(GetProcessHeap(),0,s->bits); }
  HeapFree(GetProcessHeap(),0,s); }
static DWORD WINAPI surf_release(Surf*s){ LONG r=--s->ref; if(r<=0&&!s->bind){ s->ref=0; surf_free(s); } return r<0?0:(DWORD)r; }
static void surf_bind(Surf*s,int on){ if(!s)return; s->bind+=on; if(!s->bind&&s->ref<=0)surf_free(s); }
/* IDirect3DSurface9 比 8 版多了資源的四格與 GetDC／ReleaseDC（d3d9.h 順序，共 17 格） */
static DWORD WINAPI surf_setprio(Surf*s,DWORD p){ (void)s;(void)p; return 0; }
static DWORD WINAPI surf_getprio(Surf*s){ (void)s; return 0; }
static void WINAPI surf_preload(Surf*s){ (void)s; }
static DWORD WINAPI surf_gettype(Surf*s){ (void)s; return 1; }
static LONG WINAPI surf_nodc(Surf*s,void*dc){ (void)s;(void)dc; return D3DERR_INVALIDCALL; }
static void* surf_vt[]={unk_qi,unk_addref,surf_release,surf_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,surf_setprio,surf_getprio,surf_preload,surf_gettype,
  surf_container,surf_desc,surf_lock,surf_unlock,surf_nodc,surf_nodc};
static Surf* surf_new(Dev*dev,DWORD w,DWORD h,DWORD fmt,DWORD*bits){
  Surf*s=HeapAlloc(GetProcessHeap(),8,sizeof(Surf)); if(!s)return NULL;
  s->vt=surf_vt; s->ref=1; s->dev=dev; s->w=w; s->h=h; s->fmt=fmt; s->sfmt=21;
  if(bits){ s->bits=bits; }
  else { s->bits=HeapAlloc(GetProcessHeap(),8,w*h*4); s->ownBits=1; }
  return s; }

/* ---- texture / buffers (true vtables; surface vtable differs) ---- */
struct Tex { void**vt; LONG ref; Dev*dev; DWORD w,h,fmt,levels,prio,lod,usage,pool,kind,depth;
  BYTE*lv[12]; DWORD id,ver,sentA,sentB,sfmt; int bind; }; /* sfmt＝實際儲存格式；ver＝內容版次；sent＝送過顯示卡的版次 */
struct Buf { void**vt; LONG ref; Dev*dev; DWORD len,usage,fvf,pool,prio,type;
  BYTE*bits; DWORD id,ver; int bind; };
static DWORD tex_lw(Tex*t,DWORD l){ DWORD w=t->w>>l; return w?w:1; }
static DWORD tex_lh(Tex*t,DWORD l){ DWORD h=t->h>>l; return h?h:1; }
static DWORD tex_ld(Tex*t,DWORD l){ DWORD d=(t->depth?t->depth:1)>>l; return d?d:1; }
static DWORD tex_face(Tex*t,DWORD l){ return fmt_pitch(t->sfmt,tex_lw(t,l))*fmt_rows(t->sfmt,tex_lh(t,l)); }
static DWORD tex_lvsize(Tex*t,DWORD l){ DWORD n=tex_face(t,l);
  if(t->kind==5)n*=6; else if(t->kind==4)n*=tex_ld(t,l); return n; }
#include "../d3d-common/d3d_gpu.inc"
static void surf_wrote(Surf*s){ gpu_wr(s->bits); if(s->tex)s->tex->ver++; }
static void tex_free(Tex*t){ DWORD l; for(l=0;l<t->levels;l++)if(t->lv[l]){ gpu_drop(t->lv[l]); HeapFree(GetProcessHeap(),0,t->lv[l]); }
  gpu_del(14,t->id); HeapFree(GetProcessHeap(),0,t); }
static void tex_unbind(Tex*t){ if(--t->bind<=0&&t->ref<=0)tex_free(t); }
static DWORD WINAPI tex_release(Tex*t){ LONG r=--t->ref; if(r<=0&&!t->bind){ t->ref=0; tex_free(t); } return r<0?0:(DWORD)r; }
static void buf_free(Buf*b){ if(b->bits)HeapFree(GetProcessHeap(),0,b->bits); gpu_del(17,b->id); HeapFree(GetProcessHeap(),0,b); }
static void buf_bind(Buf*b,int on){ if(!b)return; b->bind+=on; if(!b->bind&&b->ref<=0)buf_free(b); }
static DWORD WINAPI buf_release(Buf*b){ LONG r=--b->ref; if(r<=0&&!b->bind){ b->ref=0; buf_free(b); } return r<0?0:(DWORD)r; }
static void dev_bindtex(Dev*d,DWORD i,Tex*t){ Tex*o=(Tex*)d->tex[i]; if(o==t)return; if(t)t->bind++; d->tex[i]=t; if(o)tex_unbind(o); }
static LONG WINAPI tex_getdev(Tex*t,Dev**out){ if(out)*out=t->dev; return D3D_OK; }
static DWORD WINAPI tex_setprio(Tex*t,DWORD p){ DWORD o=t->prio; t->prio=p; return o; }
static DWORD WINAPI tex_getprio(Tex*t){ return t->prio; }
static void WINAPI tex_preload(Tex*t){ (void)t; }
static DWORD WINAPI tex_gettype(Tex*t){ return t->kind?t->kind:3; } /* 3 TEXTURE 4 VOLUMETEXTURE 5 CUBETEXTURE */
static DWORD WINAPI tex_setlod(Tex*t,DWORD l){ DWORD o=t->lod; t->lod=l; return o; }
static DWORD WINAPI tex_getlod(Tex*t){ return t->lod; }
static DWORD WINAPI tex_levelcount(Tex*t){ return t->levels; }
static LONG WINAPI tex_leveldesc(Tex*t,DWORD l,D3DSURFACE_DESC*d){
  if(!d||l>=t->levels)return D3DERR_INVALIDCALL; z(d,sizeof(*d));
  d->Width=tex_lw(t,l); d->Height=tex_lh(t,l); d->Format=t->fmt; d->Type=t->kind?t->kind:3;
  d->Usage=t->usage; d->Pool=t->pool; return D3D_OK; }
static LONG WINAPI tex_surfacelevel(Tex*t,DWORD l,Surf**out){
  if(!out||l>=t->levels)return D3DERR_INVALIDCALL;
  Surf*s=surf_new(t->dev,tex_lw(t,l),tex_lh(t,l),t->fmt,(DWORD*)t->lv[l]);
  if(!s)return D3DERR_INVALIDCALL; s->ownBits=0; s->sfmt=t->sfmt; s->tex=t; t->bind++; *out=s; return D3D_OK; }
static volatile DWORD* d9_wst(void); /* r745 fwd */
static LONG WINAPI tex_lock(Tex*t,DWORD l,void*lr,const LONG*rect,DWORD flags){ d9_wst()[58]++; /* r745 */
  if(!lr||l>=t->levels||!t->lv[l])return D3DERR_INVALIDCALL;
  DWORD*pitch=(DWORD*)lr; void**bits=(void**)((BYTE*)lr+4);
  gpu_rd(t->lv[l]); if(!(flags&0x10)){ t->ver++; gpu_wr(t->lv[l]); }
  *pitch=fmt_pitch(t->sfmt,tex_lw(t,l));
  *bits=t->lv[l]+(rect?fmt_at(t->sfmt,*pitch,rect[0],rect[1]):0);
  return D3D_OK; }
static LONG WINAPI tex_unlock(Tex*t,DWORD l){ t->ver++;
  return l<t->levels?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI tex_dirty(Tex*t,const LONG*r){ (void)t;(void)r; return D3D_OK; }
/* 14–16 格：自動產生多層貼圖（不支援自動產生，回預設） */
static LONG WINAPI tex_setautogen(void*t,DWORD f){ (void)t;(void)f; return D3D_OK; }
static DWORD WINAPI tex_getautogen(void*t){ (void)t; return 2; } /* D3DTEXF_LINEAR */
static void WINAPI tex_genmips(void*t){ (void)t; }
static void* tex_vt[]={unk_qi,unk_addref,tex_release,tex_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,tex_setprio,tex_getprio,tex_preload,tex_gettype,
  tex_setlod,tex_getlod,tex_levelcount,tex_setautogen,tex_getautogen,tex_genmips,
  tex_leveldesc,tex_surfacelevel,
  tex_lock,tex_unlock,tex_dirty};
static Tex* tex_new(Dev*dev,DWORD w,DWORD h,DWORD levels,DWORD usage,
                    DWORD fmt,DWORD pool){
  Tex*t=HeapAlloc(GetProcessHeap(),8,sizeof(Tex)); if(!t)return NULL;
  t->vt=tex_vt; t->ref=1; t->dev=dev; t->w=w; t->h=h; t->fmt=fmt;
  t->usage=usage; t->pool=pool; t->id=gpu_newid(); t->ver=1; t->sfmt=(usage&3)?21:fmt; /* 可當繪圖目標的一律用 32 位元存 */
  t->levels=levels?levels:1; if(!levels){ DWORD m=w>h?w:h; while(m>1){ m>>=1; t->levels++; } } /* 0＝整串 */
  if(t->levels>12)t->levels=12;
  DWORD l; for(l=0;l<t->levels;l++)
    t->lv[l]=HeapAlloc(GetProcessHeap(),8,tex_lvsize(t,l));
  return t; }
/* Cube/volume textures: real objects (was dev_ok stubs). Sampling a
   cube/volume bound via SetTexture reads face0/slice0 of level0 as a
   plain 2D image (documented approximation). */
typedef struct Vol Vol;
struct Vol { void**vt; LONG ref; Dev*dev; Tex*tex; DWORD level; };
static LONG WINAPI vol_desc(Vol*v,DWORD*d){ /* D3DVOLUME_DESC9 7 DWORD */
  if(!d)return D3DERR_INVALIDCALL; z(d,28);
  d[0]=v->tex->fmt; d[1]=2; /* VOLUME */ d[2]=v->tex->usage; d[3]=v->tex->pool;
  d[4]=tex_lw(v->tex,v->level); d[5]=tex_lh(v->tex,v->level);
  d[6]=tex_ld(v->tex,v->level); return D3D_OK; }
static LONG WINAPI vol_lockbox(Vol*v,void*lb,const UINT*box,DWORD flags){
  (void)flags; if(!lb)return D3DERR_INVALIDCALL;
  Tex*t=v->tex; DWORD l=v->level; t->ver++;
  DWORD row=fmt_pitch(t->sfmt,tex_lw(t,l)), slice=tex_face(t,l);
  DWORD*p=(DWORD*)lb; p[0]=row; p[1]=slice;
  BYTE*bits=t->lv[l];
  if(box){ if(box[0]>=tex_lw(t,l)||box[1]>=tex_lh(t,l)||box[4]>=tex_ld(t,l))
      return D3DERR_INVALIDCALL;
    bits+=box[4]*slice+fmt_at(t->sfmt,row,(LONG)box[0],(LONG)box[1]); }
  *(void**)(p+2)=bits; return D3D_OK; }
static LONG WINAPI vol_unlockbox(Vol*v){ (void)v; return D3D_OK; }
static void* vol_vt[]={unk_qi,unk_addref,unk_release,tex_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,surf_container,vol_desc,vol_lockbox,vol_unlockbox};
static LONG WINAPI cube_surface(Tex*t,DWORD face,DWORD l,Surf**out){
  if(!out||face>=6||l>=t->levels)return D3DERR_INVALIDCALL;
  DWORD fs=tex_face(t,l);
  Surf*s=surf_new(t->dev,tex_lw(t,l),tex_lh(t,l),t->fmt,(DWORD*)(t->lv[l]+face*fs));
  if(!s)return D3DERR_INVALIDCALL; s->ownBits=0; s->sfmt=t->sfmt; s->tex=t; t->bind++; *out=s; return D3D_OK; }
static LONG WINAPI cube_lock(Tex*t,DWORD face,DWORD l,void*lr,const LONG*rect,DWORD flags){
  (void)flags; if(!lr||face>=6||l>=t->levels)return D3DERR_INVALIDCALL;
  DWORD fs=tex_face(t,l);
  DWORD*pitch=(DWORD*)lr; void**bits=(void**)((BYTE*)lr+4);
  *pitch=fmt_pitch(t->sfmt,tex_lw(t,l)); t->ver++;
  *bits=t->lv[l]+face*fs+(rect?fmt_at(t->sfmt,*pitch,rect[0],rect[1]):0);
  return D3D_OK; }
static LONG WINAPI cube_unlock(Tex*t,DWORD face,DWORD l){
  return (face<6&&l<t->levels)?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI cube_dirty(Tex*t,DWORD face,const LONG*r){
  (void)r; return face<6?D3D_OK:D3DERR_INVALIDCALL; }
static void* cube_vt[]={unk_qi,unk_addref,tex_release,tex_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,tex_setprio,tex_getprio,tex_preload,tex_gettype,
  tex_setlod,tex_getlod,tex_levelcount,tex_setautogen,tex_getautogen,tex_genmips,
  tex_leveldesc,cube_surface,
  cube_lock,cube_unlock,cube_dirty};
static LONG WINAPI voltex_level(Tex*t,DWORD l,Vol**out){
  if(!out||l>=t->levels)return D3DERR_INVALIDCALL;
  Vol*v=HeapAlloc(GetProcessHeap(),8,sizeof(Vol)); if(!v)return D3DERR_INVALIDCALL;
  v->vt=vol_vt; v->ref=1; v->dev=t->dev; v->tex=t; v->level=l; *out=v; return D3D_OK; }
static LONG WINAPI voltex_lockbox(Tex*t,DWORD l,void*lb,const UINT*box,DWORD flags){
  if(l>=t->levels)return D3DERR_INVALIDCALL;
  Vol tmp; tmp.tex=t; tmp.level=l; return vol_lockbox(&tmp,lb,box,flags); }
static LONG WINAPI voltex_unlockbox(Tex*t,DWORD l){
  return l<t->levels?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI voltex_dirty(Tex*t,const UINT*box){ (void)t;(void)box; return D3D_OK; }
static void* voltex_vt[]={unk_qi,unk_addref,tex_release,tex_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,tex_setprio,tex_getprio,tex_preload,tex_gettype,
  tex_setlod,tex_getlod,tex_levelcount,tex_setautogen,tex_getautogen,tex_genmips,
  tex_leveldesc,voltex_level,
  voltex_lockbox,voltex_unlockbox,voltex_dirty};
static Tex* tex_new_ex(Dev*dev,DWORD w,DWORD h,DWORD depth,DWORD levels,
                       DWORD usage,DWORD fmt,DWORD pool,DWORD kind){
  Tex*t=HeapAlloc(GetProcessHeap(),8,sizeof(Tex)); if(!t)return NULL;
  t->vt=kind==5?cube_vt:voltex_vt; t->ref=1; t->dev=dev; t->w=w; t->h=h;
  t->fmt=fmt; t->usage=usage; t->pool=pool; t->kind=kind; t->depth=depth;
  t->id=gpu_newid(); t->ver=1; t->sfmt=fmt; t->levels=levels?levels:1; if(t->levels>12)t->levels=12;
  DWORD l; for(l=0;l<t->levels;l++)
    t->lv[l]=HeapAlloc(GetProcessHeap(),8,tex_lvsize(t,l));
  return t; }
static LONG WINAPI buf_getdev(Buf*b,Dev**out){ if(out)*out=b->dev; return D3D_OK; }
static DWORD WINAPI buf_setprio(Buf*b,DWORD p){ DWORD o=b->prio; b->prio=p; return o; }
static DWORD WINAPI buf_getprio(Buf*b){ return b->prio; }
static void WINAPI buf_preload(Buf*b){ (void)b; }
static DWORD WINAPI buf_gettype(Buf*b){ return b->type; } /* VB6 IB7 */
static LONG WINAPI buf_lock(Buf*b,UINT off,UINT size,void**out,DWORD flags){ d9_wst()[87]++; /* r746 */
  (void)size; if(!out||off>=b->len)return D3DERR_INVALIDCALL; if(!(flags&0x10))b->ver++;
  *out=b->bits+off; return D3D_OK; }
static LONG WINAPI buf_unlock(Buf*b){ b->ver++; return D3D_OK; }
static LONG WINAPI buf_desc(Buf*b,DWORD*d){ /* fmt,type,usage,pool,size,fvf */
  if(!d)return D3DERR_INVALIDCALL; z(d,24);
  d[0]=b->type==7?b->fvf:0; d[1]=b->type; d[2]=b->usage; d[3]=b->pool;
  d[4]=b->len; d[5]=b->fvf; return D3D_OK; }
static void* buf_vt[]={unk_qi,unk_addref,buf_release,buf_getdev,surf_setpriv,
  surf_getpriv,surf_freepriv,buf_setprio,buf_getprio,buf_preload,buf_gettype,
  buf_lock,buf_unlock,buf_desc};
static Buf* buf_new(Dev*dev,DWORD len,DWORD usage,DWORD fvf,DWORD pool,
                    DWORD type){
  Buf*b=HeapAlloc(GetProcessHeap(),8,sizeof(Buf)); if(!b)return NULL;
  b->vt=buf_vt; b->ref=1; b->dev=dev; b->len=len; b->usage=usage;
  b->fvf=fvf; b->pool=pool; b->type=type; b->id=gpu_newid(); b->ver=1;
  b->bits=HeapAlloc(GetProcessHeap(),8,len); return b; }
/* ---- device ---- */
static LONG WINAPI dev_ok(void*a){(void)a;return D3D_OK;}
static LONG WINAPI dev_ok2(void*a,void*b){(void)a;(void)b;return D3D_OK;}
static LONG WINAPI dev_ok3(void*a,void*b,void*c){(void)a;(void)b;(void)c;return D3D_OK;}
static LONG WINAPI dev_ok4(void*a,void*b,void*c,void*d){(void)a;(void)b;(void)c;(void)d;return D3D_OK;}
static LONG WINAPI dev_ok5(void*a,void*b,void*c,void*d,void*e){(void)a;(void)b;(void)c;(void)d;(void)e;return D3D_OK;}
static LONG WINAPI dev_ok6(void*a,void*b,void*c,void*d,void*e,void*f){(void)a;(void)b;(void)c;(void)d;(void)e;(void)f;return D3D_OK;}
static LONG WINAPI dev_ok7(void*a,void*b,void*c,void*d,void*e,void*f,void*g){(void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;return D3D_OK;}
static LONG WINAPI dev_ok9(void*a,void*b,void*c,void*d,void*e,void*f,void*g,void*h,void*i){(void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;(void)h;(void)i;return D3D_OK;}
static LONG WINAPI dev_createimg(Dev*d,UINT w,UINT h,DWORD f,Surf**out){
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!w||!h)return D3DERR_INVALIDCALL;
  *out=surf_new(d,w,h,f,NULL); if(*out)(*out)->sfmt=f; return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_setstream(Dev*d,UINT stream,void*vb,UINT off,UINT stride){ d9_wst()[62]++; /* r746 */
  if(stream==0){ buf_bind((Buf*)vb,1); buf_bind((Buf*)d->streamVb,-1); d->streamVb=vb; d->streamOff=off; d->streamStride=stride; }
  return D3D_OK; }
static LONG WINAPI dev_getstream(Dev*d,UINT stream,void**vb,UINT*off,UINT*stride){
  (void)stream; if(vb)*vb=d->streamVb; if(off)*off=d->streamOff;
  if(stride)*stride=d->streamStride; return D3D_OK; }
static LONG WINAPI dev_setindices(Dev*d,void*ib){ d9_wst()[63]++; /* r746 */
  buf_bind((Buf*)ib,1); buf_bind((Buf*)d->indices,-1); d->indices=ib; d->indexBase=0; return D3D_OK; }
static LONG WINAPI dev_getindices(Dev*d,void**ib){
  if(ib)*ib=d->indices; return D3D_OK; }
static UINT WINAPI dev_texmem(Dev*d){(void)d;return 64*1024*1024;}
static LONG WINAPI dev_getd3d(Dev*d,void**out){ if(out){*out=d->d3d; unk_addref(d->d3d);} return D3D_OK; }

/* D3DCAPS9 (304 bytes) honest software-rasterizer values; shader
   versions stay 0 because shader objects are stored, not executed. */
static void caps_fill(void*caps){
  DWORD*c=(DWORD*)caps; int i; if(!caps)return; z(caps,304);
  c[0]=1; /* DeviceType HAL */ c[1]=0; /* AdapterOrdinal */
  c[2]=0x00020000; /* Caps: READ_SCANLINE */
  c[5]=0x80000001u; /* PresentationIntervals IMMEDIATE|ONE */
  c[7]=0x00080010; /* DevCaps EXECUTESYSTEMMEMORY|HWRASTERIZATION-ish */
  c[8]=0x00000272; /* PrimitiveMiscCaps MASKZ|CULLNONE/CW/CCW|COLORWRITEENABLE */
  c[9]=0x0E030191; /* RasterCaps dither/ztest/fog/scissor/depthbias */
  c[10]=0xFF; c[11]=0x3FFF; c[12]=0x3FFF; c[13]=0xFF; /* Z/Src/Dest/Alpha cmp+blend */
  c[14]=0x268; /* ShadeCaps gouraud rgb/alpha/fog/specular */
  c[15]=0x00023C05; /* TextureCaps perspective/alpha/projected/cube/volume/mip */
  c[16]=0x1F07; c[17]=0x1F07; c[18]=0x1F07; /* filter caps */
  c[19]=31; c[20]=31; c[21]=31; /* address + line caps */
  c[22]=4096; c[23]=4096; c[24]=256; c[25]=4096; c[26]=4096; c[27]=16;
  *(float*)&c[28]=1e10f; /* MaxVertexW */
  *(float*)&c[29]=-32768.0f; *(float*)&c[30]=-32768.0f;
  *(float*)&c[31]=32767.0f; *(float*)&c[32]=32767.0f;
  c[34]=0x1FF; /* StencilCaps incl TWOSIDED */
  c[35]=8|0x80000; /* FVFCaps 8 texcoord sets */
  c[36]=0x03FFFFFF; /* TextureOpCaps */
  c[37]=8; c[38]=8; /* blend stages / simultaneous textures */
  c[39]=0x1F7; /* VertexProcessingCaps */
  c[40]=8; c[41]=6; c[42]=4; c[43]=255; /* lights/clipplanes/blend */
  c[44]=1048575; c[45]=16777215; c[46]=16; c[47]=255; /* prim/index/streams/stride */
  c[48]=0; c[49]=0; c[50]=0; /* VS/PS version: stored, not executed */
  c[52]=3; /* DevCaps2 stream offset */
  c[56]=1; /* NumberOfAdaptersInGroup */
  c[58]=1; /* NumSimultaneousRTs: only RT0 rasterizes */
  c[59]=0x1F07; /* StretchRectFilterCaps */
  for(i=60;i<76;i++)c[i]=0;
}
static LONG WINAPI dev_caps(Dev*d,void*caps){ (void)d; caps_fill(caps); return D3D_OK; }
static LONG WINAPI dev_dispmode(Dev*d,UINT swap,D3DDISPLAYMODE*m){ (void)swap;
  if(!m)return D3DERR_INVALIDCALL;
  m->Width=d->w; m->Height=d->h; m->RefreshRate=60; m->Format=22; return D3D_OK; }
static LONG WINAPI dev_createparams(Dev*d,void*p){ if(p)z(p,20); (void)d; return D3D_OK; }
static int dev_zalloc(Dev*d,DWORD n){ /* 深度與樣板：目標變大時重配 */
  if(d->zcap>=n&&d->zb)return 1;
  if(d->zb)HeapFree(GetProcessHeap(),0,d->zb);
  if(d->zbi)HeapFree(GetProcessHeap(),0,d->zbi);
  if(d->stb)HeapFree(GetProcessHeap(),0,d->stb);
  d->zb=HeapAlloc(GetProcessHeap(),8,n*4); d->zbi=HeapAlloc(GetProcessHeap(),8,n*4); d->stb=HeapAlloc(GetProcessHeap(),8,n);
  d->zcap=n; return d->zb&&d->zbi&&d->stb; }
static void dev_target(Dev*d,Surf*s){ /* 換繪圖目標；視埠回到整張 */
  float one=1.0f; surf_bind(s,1); surf_bind(d->rt,-1); d->rt=s;
  d->fb=s->bits; d->w=s->w; d->h=s->h; d->rtfmt=s->fmt; dev_zalloc(d,s->w*s->h);
  d->vp[0]=0;d->vp[1]=0;d->vp[2]=d->w;d->vp[3]=d->h;d->vp[4]=0;d->vp[5]=*(DWORD*)&one; d->g.vpd=1; }
static LONG WINAPI dev_reset(Dev*d,D3DPRESENT_PARAMETERS*p){
  DWORD w=d->back?d->back->w:640,h=d->back?d->back->h:480; DWORD*bits;
  if(p){ if(p->hDeviceWindow)d->hwnd=p->hDeviceWindow;
    if(p->BackBufferWidth)w=p->BackBufferWidth; if(p->BackBufferHeight)h=p->BackBufferHeight;
    if(p->Windowed&&(!p->BackBufferWidth||!p->BackBufferHeight)&&d->hwnd){ LONG rc[4];
      if(GetClientRect(d->hwnd,rc)&&rc[2]>0&&rc[3]>0){ if(!p->BackBufferWidth)w=(DWORD)rc[2]; if(!p->BackBufferHeight)h=(DWORD)rc[3]; } }
    d->fmt=p->BackBufferFormat==21?21:22; }
  bits=HeapAlloc(GetProcessHeap(),8,w*h*4); if(!bits)return D3DERR_INVALIDCALL;
  if(!d->back){ d->back=surf_new(d,w,h,d->fmt,bits); if(!d->back)return D3DERR_INVALIDCALL; d->back->ownBits=1; }
  else { gpu_drop(d->back->bits); HeapFree(GetProcessHeap(),0,d->back->bits); d->back->bits=bits; d->back->w=w; d->back->h=h; d->back->fmt=d->fmt; }
  d->scissor[0]=d->scissor[1]=0; d->scissor[2]=(LONG)w; d->scissor[3]=(LONG)h; d->g.scd=1;
  dev_target(d,d->back); return D3D_OK; }
static void blit_fb(DWORD*fb,DWORD fw,DWORD fh,HWND w){
  if(!w||!fb)return;
  HDC hdc=GetDC(w); if(!hdc)return;
  LONG rc[4]; int cw=(int)fw,ch=(int)fh;
  if(GetClientRect(w,rc)&&rc[2]>rc[0]&&rc[3]>rc[1]){cw=rc[2]-rc[0];ch=rc[3]-rc[1];}
  BYTE bmi[40]; z(bmi,40); *(DWORD*)(bmi+0)=40; *(LONG*)(bmi+4)=(LONG)fw;
  *(LONG*)(bmi+8)=-(LONG)fh; *(WORD*)(bmi+12)=1; *(WORD*)(bmi+14)=32;
  StretchDIBits(hdc,0,0,cw,ch,0,0,(int)fw,(int)fh,fb,bmi,0,0x00CC0020);
  ReleaseDC(w,hdc); }
/* Present composites the hardware cursor (alpha-blended, under-pixels
 * restored after blit so the backbuffer stays clean) and applies a
 * non-identity gamma ramp to a temporary copy (front buffer raw). */
/* r744 shim stats page (see ddraw dg_stats_mirror): draw counters at
 * DWORDs [48..], direct increments, zero behavior change. */
static volatile DWORD* d9_wst(void){ volatile DWORD*p=(volatile DWORD*)0x00f01000;
  if(p[0]!=0x31545357){ p[0]=0x31545357; p[1]=1; } return p; }
/* r749 gfx command trace (WINE_GFX_TRACE=1 sets stats[100]): records
 * clear/draw(full state snapshot+vertex/index blobs)/texture uploads
 * (hash-deduped)/present(fb FNV hash) into reserved guest region
 * 0x00f02000..0x00f82000 for offline idiom-rewrite replay. Default
 * off: one stats-word check per clear/draw/present. Stops after 16
 * presents or when the region fills (dropped counter in header). */
#define TR_BASE 0x00f02000
#define TR_CAP 0x80000
static DWORD tr_hash(const BYTE*p,DWORD n){ DWORD h=2166136261u; DWORD i;
  for(i=0;i<n;i++){ h^=p[i]; h*=16777619u; } return h; }
static volatile DWORD* tr_hdr(void){ volatile DWORD*p=(volatile DWORD*)TR_BASE;
  if(p[0]!=0x31525457){ p[0]=0x31525457; p[1]=1; p[2]=TR_CAP; p[3]=64;
    p[4]=0; p[5]=0; p[6]=0; } return p; }
static int tr_on(void){ return d9_wst()[100]!=0 && tr_hdr()[6]<16; }
static BYTE* tr_alloc(DWORD type,DWORD len){ volatile DWORD*h=tr_hdr();
  DWORD pos=h[3]; DWORD need=8+((len+3)&~3u);
  if(pos+need>TR_CAP){ h[5]++; return NULL; }
  BYTE*r=(BYTE*)TR_BASE+pos; *(DWORD*)r=type; *(DWORD*)(r+4)=len;
  h[3]=pos+need; h[4]++; d9_wst()[101]=h[3]; return r+8; }
static void tr_put(BYTE**q,const void*s,DWORD n){ cp(*q,s,n); *q+=n; }
static void tr_u32(BYTE**q,DWORD v){ *(DWORD*)*q=v; *q+=4; }
static DWORD tr_texhash[2]; static int tr_texseen[2];
static void tr_tex(Dev*d,int stage){ Tex*t=(Tex*)d->tex[stage];
  if(!t||!t->lv[0])return;
  DWORD bpp=(DWORD)fmt_bits(t->sfmt)/8; DWORD bytes=tex_face(t,0);
  DWORD hash=tr_hash(t->lv[0],bytes);
  if(tr_texseen[stage]&&tr_texhash[stage]==hash)return;
  BYTE*r=tr_alloc(3,32+bytes); if(!r)return; BYTE*q=r;
  tr_u32(&q,(DWORD)stage); tr_u32(&q,t->w); tr_u32(&q,t->h);
  tr_u32(&q,t->fmt); tr_u32(&q,t->levels); tr_u32(&q,bpp);
  tr_u32(&q,hash); tr_u32(&q,bytes); tr_put(&q,t->lv[0],bytes);
  tr_texseen[stage]=1; tr_texhash[stage]=hash; }
static void tr_clear(Dev*d,DWORD flags,DWORD color,float zval,DWORD stencil){
  if(!tr_on())return; BYTE*r=tr_alloc(1,24); if(!r)return; BYTE*q=r;
  tr_u32(&q,flags); tr_u32(&q,color); tr_u32(&q,*(DWORD*)&zval);
  tr_u32(&q,stencil); tr_u32(&q,d->w); tr_u32(&q,d->h); }
static void tr_present(Dev*d){ if(!tr_on())return;
  DWORD hash=d->fb?tr_hash((const BYTE*)d->fb,d->w*d->h*4):0;
  BYTE*r=tr_alloc(4,16+d->h*4); if(r){ BYTE*q=r; tr_u32(&q,d->w); tr_u32(&q,d->h);
    tr_u32(&q,hash); tr_u32(&q,tr_hdr()[6]);
    DWORD y; for(y=0;y<d->h;y++)
      tr_u32(&q,d->fb?tr_hash((const BYTE*)(d->fb+y*d->w),d->w*4):0); }
  tr_hdr()[6]++; } /* r749 row hashes for replay diff localization */
static void tr_draw(Dev*d,DWORD type,const BYTE*verts,UINT stride,
                    const DWORD*idx,UINT count){
  if(!tr_on()||!verts||!stride)return;
  tr_tex(d,0); tr_tex(d,1);
  UINT nidx=(type==1)?count:(type==2)?count*2:(type==4)?count*3:count+2;
  UINT nverts=nidx; UINT i;
  if(idx){ nverts=0; for(i=0;i<nidx;i++)if(idx[i]+1>nverts)nverts=idx[i]+1; }
  DWORD fixed=40+24+320+1024+256+112+72+32+832+96+16;
  BYTE*r=tr_alloc(2,fixed+nverts*stride+(idx?nidx*4:0)); if(!r)return;
  BYTE*q=r;
  tr_u32(&q,type); tr_u32(&q,count); tr_u32(&q,stride); tr_u32(&q,d->fvf);
  tr_u32(&q,d->w); tr_u32(&q,d->h); tr_u32(&q,nverts);
  tr_u32(&q,idx?nidx:0);
  tr_u32(&q,tr_texseen[0]?tr_texhash[0]:0);
  tr_u32(&q,tr_texseen[1]?tr_texhash[1]:0);
  tr_put(&q,d->vp,24);
  { int s; const int slots[5]={0,1,2,6,7};
    for(s=0;s<5;s++)tr_put(&q,d->xf[slots[s]],64); }
  tr_put(&q,d->rs,1024); tr_put(&q,d->tss,256); tr_put(&q,d->samp,112);
  tr_put(&q,d->mat,68); tr_u32(&q,0);
  { int li; for(li=0;li<8;li++)tr_u32(&q,(DWORD)d->lightOn[li]); }
  tr_put(&q,d->lights,832); tr_put(&q,d->clip,96);
  tr_put(&q,d->scissor,16);
  tr_put(&q,verts,nverts*stride);
  if(idx)tr_put(&q,idx,nidx*4); }

static LONG WINAPI dev_present(Dev*d,const LONG*src,const LONG*dst,HWND hwnd,const void*dirty){ d9_wst()[48]++; if(tr_on())gpu_rd(d->fb); tr_present(d); /* r744 r749 */
  (void)src;(void)dst;(void)dirty;
  HWND w=hwnd?hwnd:d->hwnd; if(!w||!d->back||!d->back->bits)return D3D_OK;
  DWORD*fb=d->back->bits,W=d->back->w,H=d->back->h;
  if(!d->gammaNonId&&!(d->curShow>=0&&d->curBmp&&d->curBmp->bits)&&gpu_present(fb,w))return D3D_OK;
  gpu_rd(fb);
  DWORD*show=fb; DWORD*tmp=NULL;
  if(d->gammaNonId){
    tmp=HeapAlloc(GetProcessHeap(),0,W*H*4);
    if(tmp){ DWORD i,n=W*H;
      for(i=0;i<n;i++){ DWORD c=fb[i];
        tmp[i]=0xFF000000|((DWORD)(d->gamma[0][(c>>16)&255]>>8)<<16)|
               ((DWORD)(d->gamma[1][(c>>8)&255]>>8)<<8)|
               (DWORD)(d->gamma[2][c&255]>>8); }
      show=tmp; } }
  DWORD*under=NULL; int cx=0,cy=0; Surf*cb=d->curBmp;
  int drawCur=(d->curShow>=0&&cb&&cb->bits);
  if(drawCur){
    cx=d->curX-(int)d->curHotX; cy=d->curY-(int)d->curHotY;
    if(show==fb){ /* need writable copy to avoid stamping fb */
      tmp=HeapAlloc(GetProcessHeap(),0,W*H*4);
      if(tmp){ cp(tmp,fb,W*H*4); show=tmp; } else drawCur=0; }
    if(drawCur){ DWORD x,y;
      for(y=0;y<cb->h;y++)for(x=0;x<cb->w;x++){
        int px=cx+(int)x,py=cy+(int)y; DWORD c,a;
        if(px<0||py<0||px>=(int)W||py>=(int)H)continue;
        c=cb->bits[y*cb->w+x]; a=c>>24; if(!a)continue;
        if(a==255){ show[py*W+px]=0xFF000000|(c&0xFFFFFF); continue; }
        { DWORD o=show[py*W+px];
          DWORD r=(((c>>16)&255)*a+((o>>16)&255)*(255-a))/255;
          DWORD g=(((c>>8)&255)*a+((o>>8)&255)*(255-a))/255;
          DWORD b=((c&255)*a+(o&255)*(255-a))/255;
          show[py*W+px]=0xFF000000|(r<<16)|(g<<8)|b; } } } }
  (void)under;
  blit_fb(show,W,H,w);
  if(tmp)HeapFree(GetProcessHeap(),0,tmp);
  return D3D_OK; }
static LONG WINAPI dev_backbuffer(Dev*d,UINT chain,UINT i,UINT type,Surf**out){ /* 9 版多一個交換鏈編號 */
  (void)chain;(void)i;(void)type; if(!out)return D3DERR_INVALIDCALL;
  *out=d->back; if(d->back)d->back->ref++; return D3D_OK; }
/* 同樣儲存格式的表面間搬一塊（壓縮格式以 4x4 為單位；來源與目的可重疊） */
static int surf_copy(Surf*src,LONG x0,LONG y0,Surf*dst,LONG dx,LONG dy,LONG w,LONG h){
  DWORD sp=fmt_pitch(src->sfmt,src->w),dp=fmt_pitch(dst->sfmt,dst->w),n=fmt_pitch(src->sfmt,(DWORD)w),r=fmt_rows(src->sfmt,(DWORD)h),y;
  BYTE*tmp=HeapAlloc(GetProcessHeap(),0,n*r+4); if(!tmp)return 0;
  for(y=0;y<r;y++)cp(tmp+y*n,(BYTE*)src->bits+fmt_at(src->sfmt,sp,x0,y0)+y*sp,(int)n);
  for(y=0;y<r;y++)cp((BYTE*)dst->bits+fmt_at(dst->sfmt,dp,dx,dy)+y*dp,tmp+y*n,(int)n);
  HeapFree(GetProcessHeap(),0,tmp); return 1; }
/* CopyRects/UpdateTexture/GetFrontBuffer: real copies (was dev_ok stubs).
 * Surface storage is uniform DWORD pixels; no format conversion. */
static LONG WINAPI dev_copyrects(Dev*d,Surf*src,const LONG*rects,UINT n,Surf*dst,const LONG*pts){
  (void)d;
  if(!src||!dst||!src->bits||!dst->bits)return D3DERR_INVALIDCALL;
  if(!rects)n=1;
  if(fmt_pitch(src->sfmt,4)!=fmt_pitch(dst->sfmt,4))return D3DERR_INVALIDCALL;
  gpu_rd(src->bits); gpu_rd(dst->bits);
  if(!n)return D3DERR_INVALIDCALL;
  UINT i; LONG y;
  for(i=0;i<n;i++){ /* validate all before copying any */
    LONG x0=rects?rects[i*4]:0,y0=rects?rects[i*4+1]:0;
    LONG x1=rects?rects[i*4+2]:(LONG)src->w,y1=rects?rects[i*4+3]:(LONG)src->h;
    LONG dx=pts?pts[i*2]:0,dy=pts?pts[i*2+1]:0;
    if(x0<0||y0<0||x1<=x0||y1<=y0||x1>(LONG)src->w||y1>(LONG)src->h||
       dx<0||dy<0||dx+(x1-x0)>(LONG)dst->w||dy+(y1-y0)>(LONG)dst->h)
      return D3DERR_INVALIDCALL; }
  (void)y; for(i=0;i<n;i++){
    LONG x0=rects?rects[i*4]:0,y0=rects?rects[i*4+1]:0;
    LONG x1=rects?rects[i*4+2]:(LONG)src->w,y1=rects?rects[i*4+3]:(LONG)src->h;
    LONG dx=pts?pts[i*2]:0,dy=pts?pts[i*2+1]:0;
    LONG w=x1-x0,h=y1-y0;
    if(!surf_copy(src,x0,y0,dst,dx,dy,w,h))return D3DERR_INVALIDCALL; }
  surf_wrote(dst); return D3D_OK; }
static LONG WINAPI dev_updatetex(Dev*d,Tex*src,Tex*dst){ d9_wst()[56]++; /* r745 */
  (void)d;
  if(!src||!dst||src->w!=dst->w||src->h!=dst->h||src->fmt!=dst->fmt)
    return D3DERR_INVALIDCALL;
  DWORD l,n=src->levels<dst->levels?src->levels:dst->levels;
  for(l=0;l<n;l++)
    if(src->lv[l]&&dst->lv[l]&&src->sfmt==dst->sfmt){
      gpu_rd(src->lv[l]); cp(dst->lv[l],src->lv[l],(int)tex_lvsize(src,l)); gpu_wr(dst->lv[l]); }
  dst->ver++; return D3D_OK; }
static LONG WINAPI dev_frontbuffer(Dev*d,Surf*dst){
  /* no separate front buffer: fb holds last presented content */
  Surf*k=d->back; if(!dst||!dst->bits||!k||!k->bits||fmt_bits(dst->sfmt)!=32)return D3DERR_INVALIDCALL;
  if(dst->w!=k->w||dst->h!=k->h)return D3DERR_INVALIDCALL;
  gpu_rd(k->bits); cp(dst->bits,k->bits,(int)(k->w*k->h*4)); surf_wrote(dst);
  return D3D_OK; }

/* Cursor / gamma / clip status / GetInfo / additional swap chain:
 * real stored state (was dev_ok stubs; GetGammaRamp also had the
 * wrong stdcall arity in the stub table). */
static LONG WINAPI dev_setcursorprops(Dev*d,UINT hx,UINT hy,Surf*bmp){
  if(!bmp||!bmp->bits)return D3DERR_INVALIDCALL;
  if(d->curBmp)d->curBmp->ref--;
  d->curBmp=bmp; bmp->ref++; d->curHotX=hx; d->curHotY=hy;
  return D3D_OK; }
static LONG WINAPI dev_setcursorpos(Dev*d,int x,int y,DWORD flags){
  (void)flags; d->curX=x; d->curY=y; return D3D_OK; }
static int WINAPI dev_showcursor2(Dev*d,BOOL s){
  int was=d->curShow>=0; d->curShow+=s?1:-1; return was; }
static LONG WINAPI dev_setgamma(Dev*d,UINT swap,DWORD flags,const WORD*ramp){
  (void)swap;(void)flags; if(!ramp)return D3DERR_INVALIDCALL;
  cp(d->gamma,ramp,1536); d->gammaNonId=0;
  { int c,i; for(c=0;c<3&&!d->gammaNonId;c++)
      for(i=0;i<256;i++) if(d->gamma[c][i]!=(WORD)(i<<8)){d->gammaNonId=1;break;} }
  return D3D_OK; }
static LONG WINAPI dev_getgamma(Dev*d,UINT swap,WORD*ramp){ (void)swap;
  if(!ramp)return D3DERR_INVALIDCALL; cp(ramp,d->gamma,1536); return D3D_OK; }
static LONG WINAPI dev_setclipstatus(Dev*d,const DWORD*cs){
  if(!cs)return D3DERR_INVALIDCALL;
  d->clipUnion=cs[0]; d->clipInter=cs[1]; return D3D_OK; }
static LONG WINAPI dev_getclipstatus(Dev*d,DWORD*cs){
  if(!cs)return D3DERR_INVALIDCALL;
  cs[0]=d->clipUnion; cs[1]=d->clipInter; return D3D_OK; }
static LONG WINAPI dev_getinfo(Dev*d,DWORD id,void*info,DWORD size){
  (void)d; if(!info||!size)return D3DERR_INVALIDCALL;
  if(id<1||id>8)return (LONG)0x8876086A; /* D3DERR_NOTAVAILABLE */
  z(info,(int)size); return D3D_OK; }
typedef struct Swap Swap;
struct Swap { void**vt; LONG ref; Dev*dev; HWND hwnd; DWORD w,h,fmt; DWORD*fb; DWORD pp[14]; };
static LONG WINAPI swap_present(Swap*s,const LONG*src,const LONG*dst,HWND hwnd,const void*dirty,DWORD flags){ /* 9 版多一個旗標 */
  (void)flags;(void)src;(void)dst;(void)dirty;
  if(gpu_present(s->fb,hwnd?hwnd:s->hwnd))return D3D_OK;
  gpu_rd(s->fb); blit_fb(s->fb,s->w,s->h,hwnd?hwnd:s->hwnd); return D3D_OK; }
static LONG WINAPI swap_frontbuffer(Swap*s,Surf*dst){
  if(!dst||!dst->bits||dst->w!=s->w||dst->h!=s->h)return D3DERR_INVALIDCALL;
  gpu_rd(s->fb); cp(dst->bits,s->fb,s->w*s->h*4); surf_wrote(dst); return D3D_OK; }
static LONG WINAPI swap_backbuffer(Swap*s,UINT i,UINT type,Surf**out){
  (void)i;(void)type; if(!out)return D3DERR_INVALIDCALL;
  *out=surf_new(s->dev,s->w,s->h,s->fmt,s->fb);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI swap_raster(Swap*s,void*st){(void)s;if(st)z(st,8);return D3D_OK;}
static LONG WINAPI swap_dispmode(Swap*s,D3DDISPLAYMODE*m){
  if(!m)return D3DERR_INVALIDCALL;
  m->Width=s->w;m->Height=s->h;m->RefreshRate=60;m->Format=22;return D3D_OK;}
static LONG WINAPI swap_getdev(Swap*s,Dev**out){
  if(out){*out=s->dev; if(s->dev)s->dev->ref++;} return D3D_OK;}
static LONG WINAPI swap_getpp(Swap*s,DWORD*pp){
  if(!pp)return D3DERR_INVALIDCALL; cp(pp,s->pp,56); return D3D_OK;}
static void* swap_vt[]={unk_qi,unk_addref,unk_release,swap_present,
  swap_frontbuffer,swap_backbuffer,swap_raster,swap_dispmode,
  swap_getdev,swap_getpp}; /* IDirect3DSwapChain9: 10 entries */
static LONG WINAPI dev_createswap(Dev*d,D3DPRESENT_PARAMETERS*p,Swap**out){
  if(!p||!out)return D3DERR_INVALIDCALL; *out=NULL;
  Swap*s=HeapAlloc(GetProcessHeap(),8,sizeof(Swap));
  if(!s)return D3DERR_INVALIDCALL;
  s->vt=swap_vt; s->ref=1; s->dev=d;
  s->w=p->BackBufferWidth?p->BackBufferWidth:d->w;
  s->h=p->BackBufferHeight?p->BackBufferHeight:d->h;
  s->fmt=p->BackBufferFormat?p->BackBufferFormat:d->fmt;
  s->hwnd=p->hDeviceWindow?p->hDeviceWindow:d->hwnd;
  cp(s->pp,p,56); d->nSwap++;
  s->fb=HeapAlloc(GetProcessHeap(),8,s->w*s->h*4);
  if(!s->fb){ HeapFree(GetProcessHeap(),0,s); return D3DERR_INVALIDCALL; }
  *out=s; return D3D_OK; }
static LONG WINAPI dev_raster(Dev*d,UINT swap,void*st){(void)d;(void)swap;if(st)z(st,8);return D3D_OK;}
/* trailing shared-handle arg: examples/wine d3d8test passes one
   (D3D9-style); accept+ignore so stdcall stack stays balanced */
static LONG WINAPI dev_createtex(Dev*d,UINT w,UINT h,UINT lv,DWORD u,DWORD f,DWORD pool,void**out,void*shared){ { volatile DWORD*q=d9_wst(); q[54]++; q[55]+=w*h; } /* r745 */
  (void)shared; if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!w||!h)return D3DERR_INVALIDCALL;
  *out=tex_new(d,w,h,lv,u,f,pool); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_createvoltex(Dev*d,UINT w,UINT h,UINT depth,UINT lv,
    DWORD u,DWORD f,DWORD pool,void**out,void*shared){ (void)shared;
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!w||!h||!depth)return D3DERR_INVALIDCALL;
  *out=tex_new_ex(d,w,h,depth,lv,u,f,pool,4);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_createcubetex(Dev*d,UINT edge,UINT lv,DWORD u,DWORD f,
    DWORD pool,void**out,void*shared){ (void)shared;
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!edge)return D3DERR_INVALIDCALL;
  *out=tex_new_ex(d,edge,edge,1,lv,u,f,pool,5);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_createvb(Dev*d,UINT len,DWORD u,DWORD fvf,DWORD pool,void**out,void*shared){ { volatile DWORD*q=d9_wst(); q[59]++; q[60]+=len; } /* r746 */
  (void)shared; if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!len)return D3DERR_INVALIDCALL;
  *out=buf_new(d,len,u,fvf,pool,6); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_createib(Dev*d,UINT len,DWORD u,DWORD f,DWORD pool,void**out,void*shared){ d9_wst()[61]++; /* r746 */
  (void)shared; if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(!len)return D3DERR_INVALIDCALL;
  *out=buf_new(d,len,u,f,pool,7); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_creatert(Dev*d,UINT w,UINT h,DWORD f,UINT ms,DWORD msq,BOOL lock,Surf**out,void*shared){
  (void)ms;(void)msq;(void)lock;(void)shared; if(!out)return D3DERR_INVALIDCALL;
  *out=surf_new(d,w,h,f,NULL); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_createds(Dev*d,UINT w,UINT h,DWORD f,UINT ms,DWORD msq,BOOL discard,Surf**out,void*shared){
  (void)ms;(void)msq;(void)discard;(void)shared; if(!out)return D3DERR_INVALIDCALL;
  *out=surf_new(d,w,h,f,NULL); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev_setrt(Dev*d,DWORD index,Surf*s){
  if(index>=4)return D3DERR_INVALIDCALL;
  if(index==0){ if(!s||!s->bits)return D3DERR_INVALIDCALL; dev_target(d,s); }
  else { surf_bind(s,1); surf_bind(d->mrt[index],-1); d->mrt[index]=s; }
  return D3D_OK; }
static LONG WINAPI dev_getrt(Dev*d,DWORD index,Surf**out){
  if(index>=4||!out)return D3DERR_INVALIDCALL;
  *out=index==0?d->rt:d->mrt[index];
  if(!*out)return (LONG)0x88760866; /* D3DERR_NOTFOUND */
  (*out)->ref++; return D3D_OK; }
static LONG WINAPI dev_setds(Dev*d,Surf*ds){ surf_bind(ds,1); surf_bind(d->depth,-1); d->depth=ds; return D3D_OK; }
static LONG WINAPI dev_getds(Dev*d,Surf**out){ if(out){*out=d->depth; if(d->depth)d->depth->ref++;} return D3D_OK; }
static LONG WINAPI dev_begin(Dev*d){ d->inScene=1; return D3D_OK; }
static LONG WINAPI dev_end(Dev*d){ d->inScene=0; return D3D_OK; }
static LONG WINAPI dev_clear(Dev*d,DWORD n,const void*rects,DWORD flags,DWORD color,float zval,DWORD stencil){
  tr_clear(d,flags,color,zval,stencil); /* r749 */
  if(gpu_clear(d,n,(const LONG*)rects,flags,color,zval,stencil))return D3D_OK;
  (void)n;(void)rects; DWORD i,total=d->w*d->h;
  if(flags&1)for(i=0;i<total;i++)d->fb[i]=color;
  if(flags&2){ DWORD zi=(DWORD)(zval*16777215.0f);
    if(d->zb)for(i=0;i<total;i++)d->zb[i]=zval;
    if(d->zbi)for(i=0;i<total;i++)d->zbi[i]=zi; }
  if((flags&4)&&d->stb)for(i=0;i<total;i++)d->stb[i]=(BYTE)(stencil&255);
  return D3D_OK; }
static int xf_slot(DWORD t){ /* VIEW2 PROJ3 WORLD256-259 TEX0-7 16-23 -> 0..7 subset */
  if(t==2)return 0; if(t==3)return 1; if(t>=256&&t<=259)return 2+(int)(t-256);
  if(t>=16&&t<=23)return 6+(int)(t-16); return -1; }
static LONG WINAPI dev_setxf(Dev*d,DWORD t,const float*m){
  int s=xf_slot(t); if(s>=0&&m){ cp(d->xf[s],m,64); d->g.xfd|=1u<<s; } return D3D_OK; }
static LONG WINAPI dev_getxf(Dev*d,DWORD t,float*m){
  int s=xf_slot(t); if(m){ if(s>=0)cp(m,d->xf[s],64); else z(m,64);} return D3D_OK; }
static LONG WINAPI dev_multxf(Dev*d,DWORD t,const float*m){
  int s=xf_slot(t); if(s<0||!m)return D3D_OK;
  float a[16],o[16]; int c,r,k; cp(a,d->xf[s],64);
  for(c=0;c<4;c++)for(r=0;r<4;r++){ float v=0;
    for(k=0;k<4;k++)v+=a[r*4+k]*m[k*4+c]; o[r*4+c]=v; }
  cp(d->xf[s],o,64); d->g.xfd|=1u<<s; return D3D_OK; }
static LONG WINAPI dev_setvp(Dev*d,const DWORD*vp){ if(vp){ cp(d->vp,vp,24); d->g.vpd=1; } return D3D_OK; }
static LONG WINAPI dev_getvp(Dev*d,DWORD*vp){ if(vp)cp(vp,d->vp,24); return D3D_OK; }
static LONG WINAPI dev_setmat(Dev*d,const void*m){ if(m){ cp(d->mat,m,68); d->g.matd=1; } return D3D_OK; }
static LONG WINAPI dev_getmat(Dev*d,void*m){ if(m)cp(m,d->mat,68); return D3D_OK; }
static LONG WINAPI dev_setlight(Dev*d,DWORD i,const void*l){
  if(i<8&&l){ cp(d->lights[i],l,104); d->g.lightd|=1u<<i; } return D3D_OK; }
static LONG WINAPI dev_getlight(Dev*d,DWORD i,void*l){
  if(l){ if(i<8)cp(l,d->lights[i],104); else z(l,104);} return D3D_OK; }
static LONG WINAPI dev_lighten(Dev*d,DWORD i,BOOL on){ if(i<8){ d->lightOn[i]=on; d->g.lond=1; } return D3D_OK; }
static LONG WINAPI dev_getlighten(Dev*d,DWORD i,BOOL*on){ if(on)*on=i<8?d->lightOn[i]:0; return D3D_OK; }
static LONG WINAPI dev_setclip(Dev*d,DWORD i,const float*pl){
  if(i>=6||!pl)return D3DERR_INVALIDCALL; cp(d->clip[i],pl,16); d->g.clipd=1; return D3D_OK; }
static LONG WINAPI dev_getclip(Dev*d,DWORD i,float*pl){
  if(i>=6||!pl)return D3DERR_INVALIDCALL; cp(pl,d->clip[i],16); return D3D_OK; }
static LONG WINAPI dev_setrs(Dev*d,DWORD s,DWORD v){ if(s<256&&d->rs[s]!=v){ d->rs[s]=v; d->g.rsd[s>>5]|=1u<<(s&31); } return D3D_OK; }
static LONG WINAPI dev_getrs(Dev*d,DWORD s,DWORD*v){ if(v)*v=s<256?d->rs[s]:0; return D3D_OK; }
static LONG WINAPI dev_settex(Dev*d,DWORD stage,void*t){ d9_wst()[57]++; if(stage<8)dev_bindtex(d,stage,(Tex*)t); return D3D_OK; } /* r745 */
static LONG WINAPI dev_gettex(Dev*d,DWORD stage,void**t){ if(t)*t=stage<8?d->tex[stage]:NULL; return D3D_OK; }
static void dev_tssv(Dev*d,DWORD stage,DWORD type,DWORD v){ if(d->tss[stage][type]!=v){ d->tss[stage][type]=v; d->g.tssd[stage]|=1u<<type; } }
static const BYTE samp2tss[14]={0,13,14,25,15,16,17,18,19,20,21,0,0,0};
static LONG WINAPI dev_settss(Dev*d,DWORD stage,DWORD type,DWORD v){
  if(stage<8&&type<32){ dev_tssv(d,stage,type,v);
    int i; for(i=1;i<14;i++)if(samp2tss[i]==type)d->samp[stage][i]=v; }
  return D3D_OK; }
static LONG WINAPI dev_gettss(Dev*d,DWORD stage,DWORD type,DWORD*v){
  if(v)*v=(stage<8&&type<32)?d->tss[stage][type]:0; return D3D_OK; }
/* ---- texture palettes (66-69) ---- */
static LONG WINAPI dev_setpal(Dev*d,UINT n,const DWORD*entries){
  if(n>=16||!entries)return D3DERR_INVALIDCALL;
  cp(d->pal[n],entries,256*4); d->palSet[n]=1; d->palVer++; return D3D_OK; }
static LONG WINAPI dev_getpal(Dev*d,UINT n,DWORD*entries){
  if(n>=16||!entries)return D3DERR_INVALIDCALL;
  cp(entries,d->pal[n],256*4); return D3D_OK; }
static LONG WINAPI dev_setcurpal(Dev*d,UINT n){
  if(n>=16)return D3DERR_INVALIDCALL; d->curPal=n; d->palVer++; return D3D_OK; }
static LONG WINAPI dev_getcurpal(Dev*d,UINT*n){
  if(!n)return D3DERR_INVALIDCALL; *n=d->curPal; return D3D_OK; }
static LONG WINAPI dev_validate(Dev*d,DWORD*passes){(void)d;if(passes)*passes=1;return D3D_OK;}
/* ---- state blocks (52-57) ---- */
static int sb_eq(const void*a,const void*b,int n){ const BYTE*x=a,*y=b; int i;
  for(i=0;i<n;i++)if(x[i]!=y[i])return 0; return 1; }
static void sb_snap(Dev*d,SB*s){ int i;
  cp(s->rs,d->rs,sizeof(s->rs)); cp(s->xf,d->xf,sizeof(s->xf));
  cp(s->vp,d->vp,sizeof(s->vp)); cp(s->mat,d->mat,sizeof(s->mat));
  cp(s->lights,d->lights,sizeof(s->lights));
  for(i=0;i<8;i++){ s->lightOn[i]=d->lightOn[i]; s->tex[i]=d->tex[i]; }
  cp(s->tss,d->tss,sizeof(s->tss)); cp(s->clip,d->clip,sizeof(s->clip));
  s->fvf=d->fvf; }
static void sb_mark_all(SB*s,DWORD type){ int i,j;
  /* type: 1 ALL, 2 PIXELSTATE, 3 VERTEXSTATE (coarse split) */
  int pix=(type!=3), vtx=(type!=2);
  for(i=0;i<256;i++)s->rsDirty[i]=1;
  for(i=0;i<NXF;i++)s->xfDirty[i]=vtx;
  for(i=0;i<8;i++){ s->lightDirty[i]=vtx;
    s->lightOnDirty[i]=vtx; s->texDirty[i]=pix;
    for(j=0;j<32;j++)s->tssDirty[i][j]=pix; }
  s->vpDirty=vtx; s->matDirty=vtx; s->fvfDirty=vtx;
  for(i=0;i<6;i++)s->clipDirty[i]=vtx; }
static void sb_mark_diff(Dev*d,SB*s,const SB*base){ int i,j;
  for(i=0;i<256;i++)s->rsDirty[i]=d->rs[i]!=base->rs[i];
  for(i=0;i<8;i++){
    s->lightDirty[i]=!sb_eq(d->lights[i],base->lights[i],104);
    s->lightOnDirty[i]=d->lightOn[i]!=base->lightOn[i];
    s->texDirty[i]=d->tex[i]!=base->tex[i];
    for(j=0;j<32;j++)s->tssDirty[i][j]=d->tss[i][j]!=base->tss[i][j]; }
  for(i=0;i<NXF;i++)s->xfDirty[i]=!sb_eq(d->xf[i],base->xf[i],64);
  s->vpDirty=!sb_eq(d->vp,base->vp,sizeof(d->vp));
  s->matDirty=!sb_eq(d->mat,base->mat,sizeof(d->mat));
  s->fvfDirty=d->fvf!=base->fvf;
  for(i=0;i<6;i++)s->clipDirty[i]=!sb_eq(d->clip[i],base->clip[i],16); }
static SB* sb_alloc(Dev*d,DWORD*token){ int i;
  for(i=0;i<16;i++)if(!d->sb[i].used){ z(&d->sb[i],sizeof(SB));
    d->sb[i].used=1; *token=(DWORD)(i+1); return &d->sb[i]; }
  return NULL; }
static SB* sb_get(Dev*d,DWORD token){
  if(token<1||token>16||!d->sb[token-1].used)return NULL;
  return &d->sb[token-1]; }
static LONG WINAPI dev_begin_sb(Dev*d){
  if(d->sbRecording)return D3DERR_INVALIDCALL;
  sb_snap(d,&d->sbBase); d->sbRecording=1; return D3D_OK; }
static LONG WINAPI dev_end_sb(Dev*d,DWORD*token){
  if(!d->sbRecording||!token)return D3DERR_INVALIDCALL;
  SB*s=sb_alloc(d,token); if(!s)return D3DERR_INVALIDCALL;
  d->sbRecording=0; s->type=1; sb_snap(d,s); sb_mark_diff(d,s,&d->sbBase);
  return D3D_OK; }
static LONG WINAPI dev_apply_sb(Dev*d,DWORD token){
  SB*s=sb_get(d,token); if(!s)return D3DERR_INVALIDCALL; int i,j;
  for(i=0;i<256;i++)if(s->rsDirty[i])d->rs[i]=s->rs[i];
  for(i=0;i<8;i++){
    if(s->lightDirty[i])cp(d->lights[i],s->lights[i],104);
    if(s->lightOnDirty[i])d->lightOn[i]=s->lightOn[i];
    if(s->texDirty[i])dev_bindtex(d,(DWORD)i,(Tex*)s->tex[i]);
    for(j=0;j<32;j++)if(s->tssDirty[i][j])d->tss[i][j]=s->tss[i][j]; }
  for(i=0;i<NXF;i++)if(s->xfDirty[i])cp(d->xf[i],s->xf[i],64);
  gpu_all_dirty(d);
  if(s->vpDirty)cp(d->vp,s->vp,sizeof(d->vp));
  if(s->matDirty)cp(d->mat,s->mat,sizeof(d->mat));
  if(s->fvfDirty)d->fvf=s->fvf;
  for(i=0;i<6;i++)if(s->clipDirty[i])cp(d->clip[i],s->clip[i],16);
  return D3D_OK; }
static LONG WINAPI dev_capture_sb(Dev*d,DWORD token){
  SB*s=sb_get(d,token); if(!s)return D3DERR_INVALIDCALL;
  static SB cur; sb_snap(d,&cur); int i,j;
  for(i=0;i<256;i++)if(s->rsDirty[i])s->rs[i]=cur.rs[i];
  for(i=0;i<8;i++){
    if(s->lightDirty[i])cp(s->lights[i],cur.lights[i],104);
    if(s->lightOnDirty[i])s->lightOn[i]=cur.lightOn[i];
    if(s->texDirty[i])s->tex[i]=cur.tex[i];
    for(j=0;j<32;j++)if(s->tssDirty[i][j])s->tss[i][j]=cur.tss[i][j]; }
  for(i=0;i<NXF;i++)if(s->xfDirty[i])cp(s->xf[i],cur.xf[i],64);
  if(s->vpDirty)cp(s->vp,cur.vp,sizeof(s->vp));
  if(s->matDirty)cp(s->mat,cur.mat,sizeof(s->mat));
  if(s->fvfDirty)s->fvf=cur.fvf;
  for(i=0;i<6;i++)if(s->clipDirty[i])cp(s->clip[i],cur.clip[i],16);
  return D3D_OK; }
static LONG WINAPI dev_delete_sb(Dev*d,DWORD token){
  SB*s=sb_get(d,token); if(!s)return D3DERR_INVALIDCALL;
  s->used=0; return D3D_OK; }
static LONG WINAPI dev_create_sb(Dev*d,DWORD type,DWORD*token){
  if(!token||type<1||type>3)return D3DERR_INVALIDCALL;
  SB*s=sb_alloc(d,token); if(!s)return D3DERR_INVALIDCALL;
  s->type=type; sb_snap(d,s); sb_mark_all(s,type); return D3D_OK; }

/* ---- rasterizer ---- */
typedef struct { float sx,sy,sz,iw,r,g,b,a,u,v,u2,v2,sr,sg,sb,cd[6]; } RV;
static float fabsf_(float x){ return x<0?-x:x; }
static int fvf_stride(DWORD f){
  int n=0; DWORD pos=f&0x00E;
  if(pos==2)n+=12; else if(pos==4)n+=16; else if(pos)n+=12+4*((pos>>1)-1);
  if(f&0x010)n+=12; if(f&0x020)n+=4; if(f&0x040)n+=4; if(f&0x080)n+=4;
  n+=8*((f>>8)&0xF); return n; }
static void mat_mul(float*o,const float*a,const float*b){
  int c,r,k; for(c=0;c<4;c++)for(r=0;r<4;r++){ float v=0;
    for(k=0;k<4;k++)v+=a[r*4+k]*b[k*4+c]; o[r*4+c]=v; } }
static float rsqrt_(float x){ if(x<=0)return 0; float inv=1.0f/x; int it;
  for(it=0;it<3;it++)inv=inv*(1.5f-0.5f*x*inv*inv); return inv; }
static float pow_(float x,float p){ /* x in [0,1], p>=0: exp2(p*log2 x) */
  if(x<=0)return 0; if(p<=0)return 1; if(x>=1)return 1;
  union{float f;DWORD u;}v; v.f=x;
  int e=(int)((v.u>>23)&255)-127; v.u=(v.u&0x7FFFFF)|0x3F800000;
  float m=v.f-1.0f; /* log2(1+m), m in [0,1) */
  float lg=(float)e+m*(1.442695f+m*(-0.721348f+m*(0.480898f+m*(-0.360674f+m*0.288539f))));
  float t=p*lg; if(t<-30)return 0;
  int k=(int)t; if(t<0&&t!=(float)k)k--;
  float f=t-(float)k; /* exp2(f), f in [0,1) */
  float r=1.0f+f*(0.693147f+f*(0.240226f+f*(0.055504f+f*(0.009618f+f*0.001333f))));
  union{float f;DWORD u;}w; w.u=(DWORD)(k+127)<<23; return r*w.f; }
static void fetch_vert(Dev*d,const BYTE*p,RV*o){
  DWORD f=d->fvf,pos=f&0x00E; const float*fp=(const float*)p;
  float x=fp[0],y=fp[1],z=fp[2]; int off=3;
  o->r=o->g=o->b=o->a=1; o->u=o->v=o->u2=o->v2=0; o->sr=o->sg=o->sb=0;
  float difr=1,difg=1,difb=1,difa=1,specr=0,specg=0,specb=0;
  float nx=0,ny=0,nz=1; int hasN=0;
  if(pos==4){ /* XYZRHW: already screen space */
    float rhw=fp[3]; off=4;
    o->sx=x; o->sy=y; o->sz=z; o->iw=rhw>0?rhw:1;
  } else {
    if(pos&&pos!=2)off+=((pos>>1)-1);
    float m1[16],m2[16],cx,cy,cz,cw;
    mat_mul(m1,d->xf[2],d->xf[0]); mat_mul(m2,m1,d->xf[1]);
    cx=x*m2[0]+y*m2[4]+z*m2[8]+m2[12];
    cy=x*m2[1]+y*m2[5]+z*m2[9]+m2[13];
    cz=x*m2[2]+y*m2[6]+z*m2[10]+m2[14];
    cw=x*m2[3]+y*m2[7]+z*m2[11]+m2[15];
    if(cw<0.0001f&&cw>-0.0001f)cw=0.0001f;
    o->iw=1.0f/cw;
    float vpw=(float)d->vp[2],vph=(float)d->vp[3];
    if(vpw<=0)vpw=(float)d->w; if(vph<=0)vph=(float)d->h;
    o->sx=(float)d->vp[0]+(cx*o->iw+1.0f)*0.5f*vpw;
    o->sy=(float)d->vp[1]+(1.0f-cy*o->iw)*0.5f*vph;
    float minz=*(float*)&d->vp[4],maxz=*(float*)&d->vp[5];
    if(maxz<=minz){minz=0;maxz=1;}
    o->sz=minz+cz*o->iw*(maxz-minz);
  }
  { float px=x,py=y,pz=z; int ci;
    if(pos!=4){ float*W=d->xf[2];
      px=x*W[0]+y*W[4]+z*W[8]+W[12];
      py=x*W[1]+y*W[5]+z*W[9]+W[13];
      pz=x*W[2]+y*W[6]+z*W[10]+W[14]; }
    for(ci=0;ci<6;ci++){
      if(d->rs[152]&(1u<<ci)){ float*pl=d->clip[ci];
        float dist=pl[0]*px+pl[1]*py+pl[2]*pz+pl[3];
        if(dist>64)dist=64; if(dist<-64)dist=-64; o->cd[ci]=dist; }
      else o->cd[ci]=1.0f; } }
  if(f&0x010){ nx=fp[off];ny=fp[off+1];nz=fp[off+2];off+=3;hasN=1; }
  if(f&0x020)off+=1;
  if(f&0x040){ DWORD c=((const DWORD*)p)[off];off+=1;
    difa=((c>>24)&255)/255.0f;difr=((c>>16)&255)/255.0f;
    difg=((c>>8)&255)/255.0f;difb=(c&255)/255.0f; }
  if(f&0x080){ DWORD c=((const DWORD*)p)[off];off+=1;
    specr=((c>>16)&255)/255.0f;specg=((c>>8)&255)/255.0f;
    specb=(c&255)/255.0f; }
  { int tc=(f>>8)&0xF,i;
    for(i=0;i<tc;i++){ if(i==0){o->u=fp[off];o->v=fp[off+1];}
      if(i==1){o->u2=fp[off];o->v2=fp[off+1];} off+=2; } }
  o->r=difr;o->g=difg;o->b=difb;o->a=difa;
  if(hasN&&d->rs[137]){ /* LIGHTING: material + up to 8 lights */
    const float*mat=(const float*)d->mat;
    float md[3],ma[3],ms[3],me[3]; int ci;
    for(ci=0;ci<3;ci++){
      float dc=ci==0?difr:ci==1?difg:difb;
      float sc=ci==0?specr:ci==1?specg:specb;
      md[ci]=d->rs[145]==1&&(f&0x040)?dc:d->rs[145]==2&&(f&0x080)?sc:mat[ci];
      ma[ci]=d->rs[147]==1&&(f&0x040)?dc:d->rs[147]==2&&(f&0x080)?sc:mat[4+ci];
      ms[ci]=d->rs[146]==1&&(f&0x040)?dc:d->rs[146]==2&&(f&0x080)?sc:mat[8+ci];
      me[ci]=d->rs[148]==1&&(f&0x040)?dc:d->rs[148]==2&&(f&0x080)?sc:mat[12+ci]; }
    float power=mat[16]; if(power<0)power=0; if(power>512)power=512;
    float*W=d->xf[2];
    float px=x,py=y,pz=z;
    if(pos!=4){ px=x*W[0]+y*W[4]+z*W[8]+W[12];
      py=x*W[1]+y*W[5]+z*W[9]+W[13];
      pz=x*W[2]+y*W[6]+z*W[10]+W[14]; }
    float wx=nx*W[0]+ny*W[4]+nz*W[8];
    float wy=nx*W[1]+ny*W[5]+nz*W[9];
    float wz=nx*W[2]+ny*W[6]+nz*W[10];
    float ninv=rsqrt_(wx*wx+wy*wy+wz*wz);
    wx*=ninv;wy*=ninv;wz*=ninv;
    float vx,vy,vz;
    if(d->rs[142]==0){ vx=0;vy=0;vz=-1; }
    else { float*V=d->xf[0];
      float ex=-(V[12]*V[0]+V[13]*V[1]+V[14]*V[2]);
      float ey=-(V[12]*V[4]+V[13]*V[5]+V[14]*V[6]);
      float ez=-(V[12]*V[8]+V[13]*V[9]+V[14]*V[10]);
      vx=ex-px;vy=ey-py;vz=ez-pz;
      float vinv=rsqrt_(vx*vx+vy*vy+vz*vz);
      if(vinv>0){vx*=vinv;vy*=vinv;vz*=vinv;} else {vx=0;vy=0;vz=-1;} }
    DWORD rsamb=d->rs[139];
    float ambR=((rsamb>>16)&255)/255.0f,ambG=((rsamb>>8)&255)/255.0f,
          ambB=(rsamb&255)/255.0f;
    int legacyAmb=(ma[0]==0&&ma[1]==0&&ma[2]==0&&rsamb==0);
    float cr=me[0]+(legacyAmb?md[0]*0.25f:ma[0]*ambR);
    float cg=me[1]+(legacyAmb?md[1]*0.25f:ma[1]*ambG);
    float cb=me[2]+(legacyAmb?md[2]*0.25f:ma[2]*ambB);
    float sr=0,sg=0,sb=0;
    int li;
    for(li=0;li<8;li++){ if(!d->lightOn[li])continue;
      const float*L=(const float*)d->lights[li];
      DWORD type=*(const DWORD*)L; /* 1 point 2 spot 3 directional */
      float lx,ly,lz,att=1;
      if(type==3||type==0){ lx=-L[16];ly=-L[17];lz=-L[18]; }
      else { lx=L[13]-px;ly=L[14]-py;lz=L[15]-pz;
        float dist2=lx*lx+ly*ly+lz*lz;
        float dist=dist2>0?1.0f/rsqrt_(dist2):0;
        float range=L[19];
        if(range>0&&dist>range)continue;
        float denom=L[21]+L[22]*dist+L[23]*dist2;
        att=denom>0?1.0f/denom:1; if(att>1)att=1;
        if(type==2){
          float dinv=rsqrt_(L[16]*L[16]+L[17]*L[17]+L[18]*L[18]);
          float linv2=rsqrt_(dist2);
          float cosang=(-lx*L[16]-ly*L[17]-lz*L[18])*linv2*dinv;
          float cosPhi=1.0f-0.5f*L[25]*L[25];
          float cosTheta=1.0f-0.5f*L[24]*L[24];
          if(cosang<=cosPhi)continue;
          if(cosang<cosTheta&&cosTheta>cosPhi){
            float f=(cosang-cosPhi)/(cosTheta-cosPhi);
            att*=pow_(f,L[20]>0?L[20]:1); } } }
      float linv=rsqrt_(lx*lx+ly*ly+lz*lz);
      if(linv<=0)continue; lx*=linv;ly*=linv;lz*=linv;
      cr+=ma[0]*L[9]*att; cg+=ma[1]*L[10]*att; cb+=ma[2]*L[11]*att;
      float dot=wx*lx+wy*ly+wz*lz; if(dot<0)dot=0;
      cr+=md[0]*L[1]*dot*att; cg+=md[1]*L[2]*dot*att;
      cb+=md[2]*L[3]*dot*att;
      if(d->rs[29]&&dot>0){
        float hx=lx+vx,hy=ly+vy,hz=lz+vz;
        float hinv=rsqrt_(hx*hx+hy*hy+hz*hz);
        float ndh=(wx*hx+wy*hy+wz*hz)*hinv; if(ndh<0)ndh=0;
        float sp=pow_(ndh,power)*att;
        sr+=ms[0]*L[5]*sp; sg+=ms[1]*L[6]*sp; sb+=ms[2]*L[7]*sp; }
    }
    o->r=cr;o->g=cg;o->b=cb;o->a=mat[3]?mat[3]:difa;
    o->sr=sr;o->sg=sg;o->sb=sb;
  } else if(d->rs[29]){
    o->sr=specr;o->sg=specg;o->sb=specb; }
}
static DWORD cw_mask(Dev*d){ /* RS168 COLORWRITEENABLE R1 G2 B4 A8 */
  DWORD m=0,v=d->rs[168];
  if(v&1)m|=0x00FF0000; if(v&2)m|=0x0000FF00;
  if(v&4)m|=0x000000FF; if(v&8)m|=0xFF000000; return m; }
/* D3DTADDRESS: 1 wrap 2 mirror 3 clamp 4 border 5 mirroronce */
static int addr_idx(DWORD mode,int i,int n,int*border){
  *border=0;
  if(mode==3){ return i<0?0:i>=n?n-1:i; }
  if(mode==4){ if(i<0||i>=n){ *border=1; return 0; } return i; }
  if(mode==2){ int p=2*n; i%=p; if(i<0)i+=p; return i<n?i:p-1-i; }
  if(mode==5){ if(i<0)i=-i-1; if(i>=n)i=2*n-1-i;
    return i<0?0:i>=n?n-1:i; }
  i%=n; return i<0?i+n:i; } /* wrap (also unset default) */
static DWORD c565(DWORD c){ DWORD r=(c>>11)&31,g=(c>>5)&63,b=c&31; return 0xFF000000|((r<<3|r>>2)<<16)|((g<<2|g>>4)<<8)|(b<<3|b>>2); }
static DWORD cmix(DWORD a,DWORD b,int wa,int wb){ DWORD o=0; int s; for(s=0;s<24;s+=8)o|=((((a>>s)&255)*wa+((b>>s)&255)*wb)/(wa+wb))<<s; return o|0xFF000000; }
static DWORD texel_raw(DWORD f,const BYTE*p,DWORD w,int x,int y){
  DWORD b=fmt_block(f),c,k,a;
  if(b){ const BYTE*q; const WORD*e; DWORD c0,c1,i=(DWORD)((y&3)*4+(x&3));
    p+=(DWORD)(y/4)*((w+3)/4)*b+(DWORD)(x/4)*b; q=p+b-8; e=(const WORD*)q;
    c0=c565(e[0]); c1=c565(e[1]); k=(*(const DWORD*)(q+4)>>(i*2))&3;
    c=k==0?c0:k==1?c1:(b==16||e[0]>e[1])?(k==2?cmix(c0,c1,2,1):cmix(c0,c1,1,2)):k==2?cmix(c0,c1,1,1):0;
    if(b==8)return c;
    if((f>>24)<=0x33){ a=(((const WORD*)p)[y&3]>>((x&3)*4))&15; a*=17; }
    else { DWORD a0=p[0],a1=p[1],bit=i*3,v=(p[2+bit/8]|(bit/8<5?p[3+bit/8]<<8:0))>>(bit%8)&7;
      a=v==0?a0:v==1?a1:a0>a1?((8-v)*a0+(v-1)*a1)/7:v==6?0:v==7?255:((6-v)*a0+(v-1)*a1)/5; }
    return (c&0xFFFFFF)|(a<<24); }
  k=(DWORD)y*w+(DWORD)x;
  switch(f){
    case 20: p+=k*3; return 0xFF000000|((DWORD)p[2]<<16)|((DWORD)p[1]<<8)|p[0];
    case 22: return ((const DWORD*)p)[k]|0xFF000000;
    case 23: return c565(((const WORD*)p)[k]);
    case 24: case 25: c=((const WORD*)p)[k]; a=(f==24||(c&0x8000))?0xFF000000:0;
      { DWORD r=(c>>10)&31,g=(c>>5)&31,l=c&31; return a|((r<<3|r>>2)<<16)|((g<<3|g>>2)<<8)|(l<<3|l>>2); }
    case 26: case 30: c=((const WORD*)p)[k]; a=f==30?15:c>>12;
      return (a*17<<24)|(((c>>8)&15)*17<<16)|(((c>>4)&15)*17<<8)|((c&15)*17);
    case 28: return (DWORD)p[k]<<24;
    case 50: return 0xFF000000|p[k]*0x10101u;
    case 51: c=((const WORD*)p)[k]; return (c>>8<<24)|(c&255)*0x10101u;
    case 52: c=p[k]; return ((c>>4)*17<<24)|(c&15)*0x111111u;
    case 32: case 33: c=((const DWORD*)p)[k]; return (f==33?0xFF000000:c&0xFF000000)|((c&255)<<16)|(c&0xFF00)|((c>>16)&255);
    default: return ((const DWORD*)p)[k]; } }
static DWORD texel_at(Dev*d,int stage,Tex*t,int x,int y){
  int bx,by; int ix=addr_idx(d->tss[stage][13],x,(int)t->w,&bx);
  int iy=addr_idx(d->tss[stage][14],y,(int)t->h,&by);
  if(bx||by)return d->tss[stage][15]; /* BORDERCOLOR */
  if(t->fmt==41||t->fmt==40){ /* P8 / A8P8 through current palette.
     Palette entry bytes are PALETTEENTRY R,G,B,flags; flags doubles
     as alpha, 0 means opaque (common app behaviour). */
    const BYTE*p=t->lv[0]+(iy*t->w+ix)*(t->fmt==41?1:2);
    DWORD e=d->pal[d->curPal&15][p[0]];
    DWORD a=t->fmt==40?p[1]:((e>>24)&255);
    if(t->fmt==41&&!a)a=255;
    return (a<<24)|((e&255)<<16)|(((e>>8)&255)<<8)|((e>>16)&255); }
  return texel_raw(t->sfmt,t->lv[0],t->w,ix,iy); }
static int tex_linear(Dev*d,int stage){ /* MAGFILTER16 else MINFILTER17; 2=LINEAR */
  DWORD f=d->tss[stage][16]?d->tss[stage][16]:d->tss[stage][17];
  return f==2; }
static DWORD sample_tex(Dev*d,int stage,Tex*t,float u,float v){
  if(!t||!t->lv[0]||t->fmt==60)return 0xFFFFFFFF;
  if(!tex_linear(d,stage)){
    int x=(int)(u*(float)t->w); if(u<0&&u*(float)t->w!=(float)x)x--;
    int y=(int)(v*(float)t->h); if(v<0&&v*(float)t->h!=(float)y)y--;
    return texel_at(d,stage,t,x,y); }
  /* bilinear at texel centers */
  float fx=u*(float)t->w-0.5f, fy=v*(float)t->h-0.5f;
  int x0=(int)fx; if(fx<0&&fx!=(float)x0)x0--;
  int y0=(int)fy; if(fy<0&&fy!=(float)y0)y0--;
  float ax=fx-(float)x0, ay=fy-(float)y0;
  DWORD c00=texel_at(d,stage,t,x0,y0),c10=texel_at(d,stage,t,x0+1,y0);
  DWORD c01=texel_at(d,stage,t,x0,y0+1),c11=texel_at(d,stage,t,x0+1,y0+1);
  DWORD out=0; int s;
  for(s=0;s<32;s+=8){
    float v00=((c00>>s)&255),v10=((c10>>s)&255);
    float v01=((c01>>s)&255),v11=((c11>>s)&255);
    float top=v00+(v10-v00)*ax, bot=v01+(v11-v01)*ax;
    out|=((DWORD)(top+(bot-top)*ay+0.5f))<<s; }
  return out;
}
static float blend_f(DWORD f,float sa,float da,float sc,float dc){
  switch(f){ case 1:return 0; case 2:return 1; case 3:return sc;
    case 4:return 1-sc; case 5:return sa; case 6:return 1-sa;
    case 7:return da; case 8:return 1-da; case 9:return dc;
    case 10:return 1-dc; case 11:return sa<1-sa?sa:1-sa; default:return 1; }
}
static float expf_(float x){ /* e^x, x<=0 in fog use; range-reduce by ln2 */
  if(x<-30)return 0; if(x>30)x=30;
  int k=(int)(x*1.442695f); float f=x-(float)k*0.693147f;
  float t=1+f+f*f*0.5f+f*f*f*0.166667f+f*f*f*f*0.041667f;
  union{float f;DWORD u;}v; v.u=(DWORD)(k+127)<<23; return t*v.f; }
static float fog_factor(Dev*d,float depth){
  DWORD mode=d->rs[35]?d->rs[35]:d->rs[140]; /* TABLEMODE else VERTEXMODE */
  if(!mode)mode=3; /* FOGENABLE with no mode: linear (common default use) */
  if(depth<0)depth=0;
  if(mode==1||mode==2){ float dens=*(float*)&d->rs[38];
    if(dens<=0)dens=0.01f; float e=dens*depth;
    return expf_(mode==1?-e:-e*e); }
  { float st=*(float*)&d->rs[36],en=*(float*)&d->rs[37];
    if(en<=st)return depth>=en?0:1;
    float f=(en-depth)/(en-st); return f<0?0:f>1?1:f; } }
static int cmp_pass(DWORD f,int a,int b){ /* D3DCMP: ref a vs current b */
  switch(f){ case 1:return 0; case 2:return a<b; case 3:return a==b;
    case 5:return a>b; case 6:return a!=b; case 7:return a>=b;
    case 8:return 1; default:return a<=b; } }
static void stencil_op(Dev*d,DWORD idx,DWORD op){ /* D3DSTENCILOP 1..8 */
  if(!d->stb)return; DWORD wm=d->rs[59]&255; int cur=d->stb[idx],n=cur;
  switch(op){ case 2:n=0;break; case 3:n=(int)(d->rs[57]&255);break;
    case 4:n=cur<255?cur+1:255;break; case 5:n=cur>0?cur-1:0;break;
    case 6:n=~cur&255;break; case 7:n=(cur+1)&255;break;
    case 8:n=(cur-1)&255;break; default:return; }
  d->stb[idx]=(BYTE)((cur&~(int)wm)|(n&(int)wm)); }
static int stencil_test(Dev*d,DWORD idx){
  if(!d->rs[52]||!d->stb)return 1;
  return cmp_pass(d->rs[56],(int)(d->rs[57]&d->rs[58]),
                  (int)(d->stb[idx]&d->rs[58])); }
static void plot_px(Dev*d,int x,int y,float z,float r,float g,float b,float a,
                    float u,float v,float u2,float v2,float depth,
                    float sr,float sg,float sb){
  if(x<0||y<0||x>=(int)d->w||y>=(int)d->h)return;
  if(d->rs[174]&&(x<d->scissor[0]||y<d->scissor[1]||
     x>=d->scissor[2]||y>=d->scissor[3]))return; /* SCISSORTESTENABLE */
  DWORD idx=(DWORD)y*d->w+x;
  int sten=d->rs[52]&&d->stb;
  if(sten&&!stencil_test(d,idx)){ stencil_op(d,idx,d->rs[53]); return; }
  if(d->rs[7]&&(d->zbi||d->zb)){
    /* zbi is the unified depth (fast path writes it); keep zb in sync */
    float zc=z<0?0:z>1?1:z; int zi=(int)(zc*16777215.0f);
    int oz=d->zbi?(int)d->zbi[idx]:(int)(d->zb[idx]*16777215.0f);
    if(!cmp_pass(d->rs[23],zi,oz)){
      if(sten)stencil_op(d,idx,d->rs[54]); return; }
    if(d->rs[14]){ if(d->zbi)d->zbi[idx]=(DWORD)zi; if(d->zb)d->zb[idx]=z; }
  }
  if(sten)stencil_op(d,idx,d->rs[55]);
  Tex*t0=(Tex*)d->tex[0];
  if(t0&&d->tss[0][1]!=1){
    float su=u,sv=v;
    Tex*t1=(Tex*)d->tex[1];
    if(t1&&d->tss[1][1]==22&&t1->lv[0]){ /* BUMPENVMAP */
      float bu=u2-(int)u2; if(bu<0)bu+=1; float bv=v2-(int)v2; if(bv<0)bv+=1;
      int bx=(int)(bu*t1->w); if(bx>=(int)t1->w)bx=t1->w-1;
      int by=(int)(bv*t1->h); if(by>=(int)t1->h)by=t1->h-1;
      float du,dv;
      if(t1->fmt==60){ const signed char*p=(const signed char*)(t1->lv[0]+(by*t1->w+bx)*2);
        du=p[0]/128.0f; dv=p[1]/128.0f; }
      else { DWORD c=(t1->fmt!=21)?texel_at(d,1,t1,bx,by)
          :((DWORD*)t1->lv[0])[by*t1->w+bx];
        du=((signed char)((c>>16)&255))/128.0f;
        dv=((signed char)((c>>8)&255))/128.0f; }
      float m00=*(float*)&d->tss[1][7],m01=*(float*)&d->tss[1][8];
      float m10=*(float*)&d->tss[1][9],m11=*(float*)&d->tss[1][10];
      su=u+(du*m00+dv*m10)*0.1f; sv=v+(du*m01+dv*m11)*0.1f;
    }
    DWORD tc=sample_tex(d,0,t0,su,sv);
    if(d->tss[0][1]==2){ /* SELECTARG1 TEXTURE */
      r=((tc>>16)&255)/255.0f; g=((tc>>8)&255)/255.0f;
      b=(tc&255)/255.0f; a=((tc>>24)&255)/255.0f;
    } else { /* MODULATE (default) */
      r*=((tc>>16)&255)/255.0f; g*=((tc>>8)&255)/255.0f;
      b*=(tc&255)/255.0f; a*=((tc>>24)&255)/255.0f;
    }
  }
  r+=sr;g+=sg;b+=sb; /* specular added post-texture (D3D order) */
  if(d->rs[15]){ int av=(int)(a*255); int ref=(int)(d->rs[24]&255); int pass;
    switch(d->rs[25]){ case 1:pass=0;break; case 2:pass=av<ref;break;
      case 3:pass=av==ref;break; case 4:pass=av<=ref;break;
      case 5:pass=av>ref;break; case 6:pass=av!=ref;break;
      case 7:pass=av>=ref;break; default:pass=1;break; }
    if(!pass)return; }
  if(d->rs[28]){ float f=fog_factor(d,depth); DWORD fc=d->rs[34];
    r=r*f+((fc>>16)&255)/255.0f*(1-f);
    g=g*f+((fc>>8)&255)/255.0f*(1-f);
    b=b*f+(fc&255)/255.0f*(1-f); }
  if(r<0)r=0; if(r>1)r=1; if(g<0)g=0; if(g>1)g=1;
  if(b<0)b=0; if(b>1)b=1; if(a<0)a=0; if(a>1)a=1;
  if(d->rs[27]){ DWORD dst=d->fb[idx];
    float da=((dst>>24)&255)/255.0f,dr=((dst>>16)&255)/255.0f;
    float dg=((dst>>8)&255)/255.0f,db=(dst&255)/255.0f;
    float sr=blend_f(d->rs[19],a,da,r,dr),sg=blend_f(d->rs[19],a,da,g,dg);
    float sb=blend_f(d->rs[19],a,da,b,db),sa2=blend_f(d->rs[19],a,da,a,da);
    float tr=blend_f(d->rs[20],a,da,r,dr),tg=blend_f(d->rs[20],a,da,g,dg);
    float tb=blend_f(d->rs[20],a,da,b,db),ta=blend_f(d->rs[20],a,da,a,da);
    r=r*sr+dr*tr; g=g*sg+dg*tg; b=b*sb+db*tb; a=a*sa2+da*ta;
    if(r>1)r=1; if(g>1)g=1; if(b>1)b=1; if(a>1)a=1;
  }
  { DWORD m=cw_mask(d);
    DWORD nv=((DWORD)(a*255)<<24)|((DWORD)(r*255)<<16)|
             ((DWORD)(g*255)<<8)|(DWORD)(b*255);
    d->fb[idx]=(d->fb[idx]&~m)|(nv&m); }
}

/* integer scanline rasterizer: guest float/x87 per-pixel work escapes
   to the host and costs ~200us/px (measured 2026-12-22: 2 presents in
   32s); fixed-point inner loop stays in JIT-compiled integer code.
   Attributes carried as q=attr*iw (scale 2^20), perspective restored
   every 16px span; z in 24-bit integer depth buffer (zbi). */
typedef struct { int sx,sy,z,iw,rq,gq,bq,aq,uq,vq,u2q,v2q,srq,sgq,sbq,cdq[6]; } IV;
#define QS 1048576.0f
static void to_iv(const RV*v,IV*o){
  o->sx=(int)(v->sx*65536.0f); o->sy=(int)(v->sy*65536.0f);
  float z=v->sz; if(z<0)z=0; if(z>1)z=1;
  o->z=(int)(z*16777215.0f); o->iw=(int)(v->iw*QS);
  o->rq=(int)(v->r*v->iw*QS); o->gq=(int)(v->g*v->iw*QS);
  o->bq=(int)(v->b*v->iw*QS); o->aq=(int)(v->a*v->iw*QS);
  o->uq=(int)(v->u*v->iw*QS); o->vq=(int)(v->v*v->iw*QS);
  o->u2q=(int)(v->u2*v->iw*QS); o->v2q=(int)(v->v2*v->iw*QS);
  o->srq=(int)(v->sr*v->iw*QS); o->sgq=(int)(v->sg*v->iw*QS);
  o->sbq=(int)(v->sb*v->iw*QS);
  { int ci; for(ci=0;ci<6;ci++)o->cdq[ci]=(int)(v->cd[ci]*v->iw*QS); }
}
static int rdiv(int a,int b){ return b?(a+(a>=0?b/2:-b/2))/b:0; }
typedef struct { int x,z,iw,rq,gq,bq,aq,uq,vq,u2q,v2q,srq,sgq,sbq,cdq[6]; } Edge;
static void edge_at(const IV*a,const IV*b,int y,Edge*e){
  /* 8-bit edge fraction; 32-bit only (previous split overflowed sx) */
  int dy=(b->sy-a->sy)>>8; if(!dy)dy=1;
  int t=((y<<16)+32768-a->sy)>>8;
  int f=(t*256)/dy; if(f<0)f=0; if(f>256)f=256;
  #define EI(dst,srcf) e->dst=a->srcf+((b->srcf-a->srcf)>>8)*f+ \
    ((((b->srcf-a->srcf)&255)*f)>>8)
  EI(x,sx); EI(z,z); EI(iw,iw); EI(rq,rq); EI(gq,gq); EI(bq,bq);
  EI(aq,aq); EI(uq,uq); EI(vq,vq); EI(u2q,u2q); EI(v2q,v2q);
  EI(srq,srq); EI(sgq,sgq); EI(sbq,sbq);
  EI(cdq[0],cdq[0]); EI(cdq[1],cdq[1]); EI(cdq[2],cdq[2]);
  EI(cdq[3],cdq[3]); EI(cdq[4],cdq[4]); EI(cdq[5],cdq[5]);
  #undef EI
}
static void tri(Dev*d,const RV*A,const RV*B,const RV*C){
  float area=(B->sx-A->sx)*(C->sy-A->sy)-(B->sy-A->sy)*(C->sx-A->sx);
  if(area==0)return;
  if(d->rs[22]==3&&area<0)return;
  if(d->rs[22]==2&&area>0)return;
  if(A->iw<=0||B->iw<=0||C->iw<=0)return;
  IV v[3]; to_iv(A,&v[0]); to_iv(B,&v[1]); to_iv(C,&v[2]);
  int i,j; for(i=0;i<2;i++)for(j=i+1;j<3;j++)
    if(v[j].sy<v[i].sy){ IV t=v[i];v[i]=v[j];v[j]=t; }
  int y0=(v[0].sy+32768)>>16, y1=(v[2].sy-32768)>>16;
  if(y0<0)y0=0; if(y1>=(int)d->h)y1=d->h-1;
  Tex*t0=(Tex*)d->tex[0]; Tex*t1=(Tex*)d->tex[1];
  int useTex=t0&&t0->lv[0]&&t0->fmt!=60&&d->tss[0][1]!=1;
  int selTex=useTex&&d->tss[0][1]==2;
  int useBump=useTex&&t1&&t1->lv[0]&&d->tss[1][1]==22;
  int bx00=0,bx01=0,bx10=0,bx11=0;
  if(useBump){ bx00=(int)(*(float*)&d->tss[1][7]*51.2f);
    bx01=(int)(*(float*)&d->tss[1][8]*51.2f);
    bx10=(int)(*(float*)&d->tss[1][9]*51.2f);
    bx11=(int)(*(float*)&d->tss[1][10]*51.2f); }
  int hasSpec=(A->sr||A->sg||A->sb||B->sr||B->sg||B->sb||
               C->sr||C->sg||C->sb);
  int slow=d->rs[27]||d->rs[15]||d->rs[28]||hasSpec;
  int flat=!slow&&A->r==B->r&&B->r==C->r&&A->g==B->g&&B->g==C->g&&
           A->b==B->b&&B->b==C->b&&A->a==B->a&&B->a==C->a;
  int fcr=(int)(A->r*255),fcg=(int)(A->g*255),fcb=(int)(A->b*255),
      fca=(int)(A->a*255);
  int zen=d->rs[7]&&d->zbi, zwrite=d->rs[14], zfunc=d->rs[23];
  DWORD cwm=cw_mask(d);
  int texLin=useTex&&tex_linear(d,0);
  int sten=d->rs[52]&&d->stb;
  DWORD clipEn=d->rs[152]&63;
  int y;
  for(y=y0;y<=y1;y++){
    Edge e[2]; int ne=0;
    int yc=(y<<16)+32768;
    for(i=0;i<3;i++){ const IV*a=&v[i],*b=&v[(i+1)%3];
      if((a->sy<=yc&&b->sy>yc)||(b->sy<=yc&&a->sy>yc)){
        if(ne<2)edge_at(a,b,y,&e[ne++]); } }
    if(ne<2)continue;
    Edge*L=&e[0],*R=&e[1];
    if(L->x>R->x){ Edge*t=L;L=R;R=t; }
    int x0=(L->x+32768)>>16, x1=(R->x-32768)>>16;
    if(x0<0)x0=0; if(x1>=(int)d->w)x1=d->w-1;
    if(x1<x0)continue;
    int wdt=((R->x-L->x)>>16); if(wdt<1)wdt=1;
    /* per-pixel steps (32-bit) */
    int dz=rdiv(R->z-L->z,wdt), diw=rdiv(R->iw-L->iw,wdt);
    int drq=rdiv(R->rq-L->rq,wdt), dgq=rdiv(R->gq-L->gq,wdt);
    int dbq=rdiv(R->bq-L->bq,wdt), daq=rdiv(R->aq-L->aq,wdt);
    int duq=rdiv(R->uq-L->uq,wdt), dvq=rdiv(R->vq-L->vq,wdt);
    int du2q=rdiv(R->u2q-L->u2q,wdt), dv2q=rdiv(R->v2q-L->v2q,wdt);
    int dsrq=rdiv(R->srq-L->srq,wdt), dsgq=rdiv(R->sgq-L->sgq,wdt);
    int dsbq=rdiv(R->sbq-L->sbq,wdt);
    int dcdq[6],cdq[6],ci;
    for(ci=0;ci<6;ci++)dcdq[ci]=rdiv(R->cdq[ci]-L->cdq[ci],wdt);
    int skip=x0-((L->x+32768)>>16); if(skip<0)skip=0;
    int z=L->z+dz*skip, iw=L->iw+diw*skip;
    int rq=L->rq+drq*skip, gq=L->gq+dgq*skip;
    int bq=L->bq+dbq*skip, aq=L->aq+daq*skip;
    int uq=L->uq+duq*skip, vq=L->vq+dvq*skip;
    int u2q=L->u2q+du2q*skip, v2q=L->v2q+dv2q*skip;
    int srq=L->srq+dsrq*skip, sgq=L->sgq+dsgq*skip, sbq=L->sbq+dsbq*skip;
    for(ci=0;ci<6;ci++)cdq[ci]=L->cdq[ci]+dcdq[ci]*skip;
    DWORD row=(DWORD)y*d->w;
    int x=x0;
    while(x<=x1){
      int span=x1-x+1; if(span>32)span=32;
      /* perspective restore at span ends, lerp inside (fixed 16.16 uv,
         8-bit color scaled <<8) */
      int iwE=iw+diw*span; if(iw==0)iw=1; if(iwE==0)iwE=1;
      /* float divide at span ends only: (q<<8) overflowed int for
         large iw (close geometry, rhw=10 -> red channel vanished) */
      #define AT(q,dq) ((int)((float)(q)/(float)iw*65536.0f))
      #define ATE(q,dq) ((int)((float)((q)+(dq)*span)/(float)iwE*65536.0f))
      int rS=0,rE=0,gS=0,gE=0,bS=0,bE=0,aS=0,aE=0;
      if(!flat){ rS=AT(rq,drq);rE=ATE(rq,drq);gS=AT(gq,dgq);gE=ATE(gq,dgq);
        bS=AT(bq,dbq);bE=ATE(bq,dbq);aS=AT(aq,daq);aE=ATE(aq,daq); }
      int uS=0,uE=0,vS=0,vE=0,u2S=0,u2E=0,v2S=0,v2E=0;
      if(useTex||slow){ uS=AT(uq,duq);uE=ATE(uq,duq);
        vS=AT(vq,dvq);vE=ATE(vq,dvq); }
      if(useBump||slow){ u2S=AT(u2q,du2q);u2E=ATE(u2q,du2q);
        v2S=AT(v2q,dv2q);v2E=ATE(v2q,dv2q); }
      int srS=0,srE=0,sgS=0,sgE=0,sbS=0,sbE=0;
      int cdS[6]={0,0,0,0,0,0},cdE[6]={0,0,0,0,0,0};
      if(clipEn)for(ci=0;ci<6;ci++)if(clipEn&(1u<<ci)){
        cdS[ci]=AT(cdq[ci],dcdq[ci]);cdE[ci]=ATE(cdq[ci],dcdq[ci]); }
      if(slow){ srS=AT(srq,dsrq);srE=ATE(srq,dsrq);
        sgS=AT(sgq,dsgq);sgE=ATE(sgq,dsgq);
        sbS=AT(sbq,dsbq);sbE=ATE(sbq,dsbq); }
      #undef AT
      #undef ATE
      /* AT gives attr*65536 (q,iw both scale 2^20: (q<<8)/(iw>>8)
         = attr*65536) ; color use >>8 -> 8.8 */
      int dr=rdiv(rE-rS,span),dg=rdiv(gE-gS,span);
      int db=rdiv(bE-bS,span),da=rdiv(aE-aS,span);
      int du=rdiv(uE-uS,span),dv=rdiv(vE-vS,span);
      int du2=rdiv(u2E-u2S,span),dv2=rdiv(v2E-v2S,span);
      int dsr=rdiv(srE-srS,span),dsg=rdiv(sgE-sgS,span),dsb=rdiv(sbE-sbS,span);
      int dcd[6],cd[6];
      for(ci=0;ci<6;ci++){ dcd[ci]=rdiv(cdE[ci]-cdS[ci],span); cd[ci]=cdS[ci]; }
      int r=rS,g=gS,b=bS,a=aS,u=uS,v=vS,u2=u2S,v2=v2S;
      int sr=srS,sg=sgS,sb=sbS;
      int s;
      for(s=0;s<span;s++,x++){
        DWORD idx=row+x;
        int pass=1;
        if(clipEn)for(ci=0;ci<6;ci++)
          if((clipEn&(1u<<ci))&&cd[ci]<0){ pass=0; break; }
        if(!slow&&pass){ /* slow path: plot_px does stencil+z (float) */
          if(sten&&!stencil_test(d,idx)){
            stencil_op(d,idx,d->rs[53]); pass=0;
          } else {
            if(zen&&!cmp_pass(zfunc,z,(int)d->zbi[idx])){
              if(sten)stencil_op(d,idx,d->rs[54]); pass=0;
            } else {
              if(zen&&zwrite)d->zbi[idx]=(DWORD)z;
              if(sten)stencil_op(d,idx,d->rs[55]);
            }
          }
        }
        if(pass){
          if(slow){
            plot_px(d,x,y,z/16777215.0f,(r>>8)/255.0f,(g>>8)/255.0f,
              (b>>8)/255.0f,(a>>8)/255.0f,u/65536.0f,v/65536.0f,
              u2/65536.0f,v2/65536.0f,(iw+diw*s)>0?QS/(float)(iw+diw*s):0,
              (sr>>8)/255.0f,(sg>>8)/255.0f,(sb>>8)/255.0f);
          } else {
            int cr=flat?fcr:r>>8,cg=flat?fcg:g>>8,cb=flat?fcb:b>>8,ca=flat?fca:a>>8;
            if(useTex){
              int su=u,sv=v;
              if(useBump){
                int bx=((u2&0xFFFF)*(int)t1->w)>>16;
                int by=((v2&0xFFFF)*(int)t1->h)>>16;
                int duv,dvv;
                if(t1->fmt==60){ const signed char*p=
                    (const signed char*)(t1->lv[0]+(by*t1->w+bx)*2);
                  duv=p[0]; dvv=p[1]; }
                else { DWORD c=(t1->fmt!=21)
                    ?texel_at(d,1,t1,bx,by):((DWORD*)t1->lv[0])[by*t1->w+bx];
                  duv=(signed char)((c>>16)&255);
                  dvv=(signed char)((c>>8)&255); }
                su=u+duv*bx00+dvv*bx10; sv=v+duv*bx01+dvv*bx11;
              }
              /* keep su/sv bounded for 32-bit math: wrap period 1,
                 mirror period 2 (clamp/border keep raw range) */
              { DWORD am=d->tss[0][13];
                if(am==2||am==5)su&=0x1FFFF; else if(am!=3&&am!=4)su&=0xFFFF;
                am=d->tss[0][14];
                if(am==2||am==5)sv&=0x1FFFF; else if(am!=3&&am!=4)sv&=0xFFFF; }
              DWORD tc;
              if(texLin){ /* integer bilinear, texel centers */
                int fx=((su*(int)t0->w)>>8)-128, fy=((sv*(int)t0->h)>>8)-128;
                int x0=fx>>8,y0=fy>>8,ax=fx&255,ay=fy&255,sh;
                DWORD c00=texel_at(d,0,t0,x0,y0),c10=texel_at(d,0,t0,x0+1,y0);
                DWORD c01=texel_at(d,0,t0,x0,y0+1),c11=texel_at(d,0,t0,x0+1,y0+1);
                tc=0;
                for(sh=0;sh<32;sh+=8){
                  int v00=(c00>>sh)&255,v10=(c10>>sh)&255;
                  int v01=(c01>>sh)&255,v11=(c11>>sh)&255;
                  int top=v00+(((v10-v00)*ax)>>8);
                  int bot=v01+(((v11-v01)*ax)>>8);
                  tc|=((DWORD)(top+(((bot-top)*ay)>>8)))<<sh; }
              } else {
                tc=texel_at(d,0,t0,(su*(int)t0->w)>>16,(sv*(int)t0->h)>>16);
              }
              int tr=(tc>>16)&255,tg=(tc>>8)&255,tb=tc&255,ta=(tc>>24)&255;
              if(selTex){ cr=tr;cg=tg;cb=tb;ca=ta; }
              else { cr=cr*tr>>8; cg=cg*tg>>8; cb=cb*tb>>8; ca=ca*ta>>8; }
            }
            if(cr<0)cr=0; if(cr>255)cr=255;
            if(cg<0)cg=0; if(cg>255)cg=255;
            if(cb<0)cb=0; if(cb>255)cb=255;
            if(ca<0)ca=0; if(ca>255)ca=255;
            { DWORD nv=((DWORD)ca<<24)|((DWORD)cr<<16)|
                       ((DWORD)cg<<8)|(DWORD)cb;
              d->fb[idx]=(d->fb[idx]&~cwm)|(nv&cwm); }
          }
        }
        z+=dz; r+=dr; g+=dg; b+=db; a+=da;
        u+=du; v+=dv; u2+=du2; v2+=dv2; sr+=dsr; sg+=dsg; sb+=dsb;
        for(ci=0;ci<6;ci++)cd[ci]+=dcd[ci];
      }
      iw+=diw*span; rq+=drq*span; gq+=dgq*span; bq+=dbq*span;
      aq+=daq*span; uq+=duq*span; vq+=dvq*span;
      u2q+=du2q*span; v2q+=dv2q*span;
      srq+=dsrq*span; sgq+=dsgq*span; sbq+=dsbq*span;
      for(ci=0;ci<6;ci++)cdq[ci]+=dcdq[ci]*span;
    }
  }
}
static void draw_prims(Dev*d,DWORD type,const BYTE*verts,UINT stride,
                       const DWORD*idx,UINT count){
  tr_draw(d,type,verts,stride,idx,count); /* r749 */
  /* count = primitive count; idx NULL = sequential */
  RV v[3]; UINT i,n;
  if(!verts||!stride)return;
  if(gpu_draw(d,type,count,verts,stride,idx,4,NULL))return;
  if(type==1){ for(i=0;i<count;i++){ UINT k=idx?idx[i]:i;
      fetch_vert(d,verts+k*stride,&v[0]);
      { int ci,cl=0; for(ci=0;ci<6;ci++)
          if((d->rs[152]&(1u<<ci))&&v[0].cd[ci]<0)cl=1;
        if(cl)continue; }
      plot_px(d,(int)v[0].sx,(int)v[0].sy,v[0].sz,v[0].r,v[0].g,v[0].b,
              v[0].a,v[0].u,v[0].v,v[0].u2,v[0].v2,
              v[0].iw>0?1.0f/v[0].iw:0,v[0].sr,v[0].sg,v[0].sb); }
    return; }
  if(type==2||type==3){ UINT segs=count;
    for(i=0;i<segs;i++){ UINT k0,k1;
      if(type==2){ k0=idx?idx[i*2]:i*2; k1=idx?idx[i*2+1]:i*2+1; }
      else { k0=idx?idx[i]:i; k1=idx?idx[i+1]:i+1; }
      fetch_vert(d,verts+k0*stride,&v[0]);
      fetch_vert(d,verts+k1*stride,&v[1]);
      float dx=v[1].sx-v[0].sx,dy=v[1].sy-v[0].sy;
      float steps=fabsf_(dx)>fabsf_(dy)?fabsf_(dx):fabsf_(dy);
      int s,ns=(int)steps; if(ns<1)ns=1; if(ns>4096)ns=4096;
      for(s=0;s<=ns;s++){ float t=(float)s/ns;
        { int ci,cl=0; for(ci=0;ci<6;ci++)
            if((d->rs[152]&(1u<<ci))&&
               v[0].cd[ci]+(v[1].cd[ci]-v[0].cd[ci])*t<0)cl=1;
          if(cl)continue; }
        plot_px(d,(int)(v[0].sx+dx*t),(int)(v[0].sy+dy*t),
          v[0].sz+(v[1].sz-v[0].sz)*t, v[0].r+(v[1].r-v[0].r)*t,
          v[0].g+(v[1].g-v[0].g)*t, v[0].b+(v[1].b-v[0].b)*t,
          v[0].a+(v[1].a-v[0].a)*t, v[0].u+(v[1].u-v[0].u)*t,
          v[0].v+(v[1].v-v[0].v)*t, v[0].u2+(v[1].u2-v[0].u2)*t,
          v[0].v2+(v[1].v2-v[0].v2)*t,
          (v[0].iw+(v[1].iw-v[0].iw)*t)>0?
            1.0f/(v[0].iw+(v[1].iw-v[0].iw)*t):0,
          v[0].sr+(v[1].sr-v[0].sr)*t, v[0].sg+(v[1].sg-v[0].sg)*t,
          v[0].sb+(v[1].sb-v[0].sb)*t); } } return; }
  for(i=0;i<count;i++){ UINT k[3];
    if(type==4){ k[0]=i*3;k[1]=i*3+1;k[2]=i*3+2; }
    else if(type==5){ k[0]=i;k[1]=i+1;k[2]=i+2; if(i&1){UINT t=k[0];k[0]=k[1];k[1]=t;} }
    else if(type==6){ k[0]=0;k[1]=i+1;k[2]=i+2; }
    else return;
    for(n=0;n<3;n++){ UINT kk=idx?idx[k[n]]:k[n];
      fetch_vert(d,verts+kk*stride,&v[n]); }
    tri(d,&v[0],&v[1],&v[2]);
  }
}
static LONG WINAPI dev_draw(Dev*d,DWORD type,UINT start,UINT count){ { volatile DWORD*p=d9_wst(); p[49]++; p[53]+=count; } /* r744 */
  Buf*vb=(Buf*)d->streamVb; if(!vb||!vb->bits)return D3D_OK;
  UINT stride=d->streamStride?d->streamStride:(UINT)fvf_stride(d->fvf);
  { const BYTE*vp=vb->bits+d->streamOff+(DWORD)start*stride;
    if(!gpu_draw(d,type,count,vp,stride,NULL,0,vb))draw_prims(d,type,vp,stride,NULL,count); }
  return D3D_OK; }
static LONG WINAPI dev_drawidx(Dev*d,DWORD type,INT base,UINT minv,UINT numv,
                               UINT startidx,UINT count){ { volatile DWORD*p=d9_wst(); p[50]++; p[53]+=count; } /* r744 */
  Buf*vb=(Buf*)d->streamVb; Buf*ib=(Buf*)d->indices;
  if(!vb||!vb->bits||!ib||!ib->bits)return D3D_OK;
  UINT stride=d->streamStride?d->streamStride:(UINT)fvf_stride(d->fvf);
  if(gpu_draw(d,type,count,vb->bits+(LONG)d->streamOff+base*(LONG)stride,stride,ib->bits+startidx*(ib->fvf==102?4:2),ib->fvf==102?4:2,vb))return D3D_OK;
  UINT total=(type==4)?count*3:(type==2)?count*2:count+(type==1?0:type==3?1:2);
  DWORD*idx=HeapAlloc(GetProcessHeap(),0,total*4); if(!idx)return D3D_OK;
  UINT i; for(i=0;i<total;i++){
    if(ib->fvf==102)idx[i]=((DWORD*)ib->bits)[startidx+i];
    else idx[i]=((WORD*)ib->bits)[startidx+i];
    idx[i]+=(DWORD)base; }
  (void)minv;(void)numv;
  draw_prims(d,type,vb->bits+d->streamOff,stride,idx,count);
  HeapFree(GetProcessHeap(),0,idx); return D3D_OK; }
static LONG WINAPI dev_drawup(Dev*d,DWORD type,UINT count,const void*verts,UINT stride){ { volatile DWORD*p=d9_wst(); p[51]++; p[53]+=count; } /* r744 */
  if(!gpu_draw(d,type,count,(const BYTE*)verts,stride,NULL,0,NULL))draw_prims(d,type,(const BYTE*)verts,stride,NULL,count); return D3D_OK; }
static LONG WINAPI dev_drawidxup(Dev*d,DWORD type,UINT minv,UINT numv,
    UINT count,const void*idata,DWORD ifmt,const void*verts,UINT stride){ { volatile DWORD*p=d9_wst(); p[52]++; p[53]+=count; } /* r744 */
  if(gpu_draw(d,type,count,(const BYTE*)verts,stride,idata,ifmt==102?4:2,NULL))return D3D_OK;
  UINT total=(type==4)?count*3:(type==2)?count*2:count+(type==1?0:type==3?1:2);
  DWORD*idx=HeapAlloc(GetProcessHeap(),0,total*4); if(!idx)return D3D_OK;
  UINT i; for(i=0;i<total;i++)
    idx[i]=(ifmt==102)?((const DWORD*)idata)[i]:((const WORD*)idata)[i];
  (void)minv;(void)numv;
  draw_prims(d,type,(const BYTE*)verts,stride,idx,count);
  HeapFree(GetProcessHeap(),0,idx); return D3D_OK; }

static DWORD pv_pack(float r,float g,float b,float a){
  int R=(int)(r*255.0f+0.5f),G=(int)(g*255.0f+0.5f);
  int B=(int)(b*255.0f+0.5f),A=(int)(a*255.0f+0.5f);
  if(R<0)R=0; if(R>255)R=255; if(G<0)G=0; if(G>255)G=255;
  if(B<0)B=0; if(B>255)B=255; if(A<0)A=0; if(A>255)A=255;
  return ((DWORD)A<<24)|((DWORD)R<<16)|((DWORD)G<<8)|(DWORD)B; }
static int fvf_tex_off(DWORD f){ /* float offset of texcoord0 */
  DWORD pos=f&0x00E; int off=3;
  if(pos==4)off=4; else if(pos&&pos!=2)off+=((pos>>1)-1);
  if(f&0x010)off+=3; if(f&0x020)off+=1;
  if(f&0x040)off+=1; if(f&0x080)off+=1; return off; }
/* ProcessVertices: fixed-function transform (+lighting) of stream 0
   into an XYZRHW destination VB. Flags bit0 = D3DPV_DONOTCOPYDATA:
   diffuse written only when lighting generates it, specular only
   when lighting+specular generate it, texcoords/psize not copied
   (no texture transform/generation implemented, so never generated).
   Without the flag, unaffected components are copied (or zeroed
   when the source lacks them). */
static LONG WINAPI dev_process_vertices(Dev*d,UINT srcStart,UINT destIndex,
    UINT count,Buf*dest,void*decl,DWORD flags){ (void)decl;
  Buf*src=(Buf*)d->streamVb;
  if(!dest||!dest->bits||!src||!src->bits)return D3DERR_INVALIDCALL;
  DWORD df=dest->fvf;
  if(!df||(df&0x00E)!=4||(df&0x010))return D3DERR_INVALIDCALL;
  if(!count)return D3D_OK;
  UINT sstride=d->streamStride?d->streamStride:(UINT)fvf_stride(d->fvf);
  UINT dstride=(UINT)fvf_stride(df);
  if(!sstride||!dstride)return D3DERR_INVALIDCALL;
  if(srcStart>src->len/sstride||count>src->len/sstride-srcStart)
    return D3DERR_INVALIDCALL;
  if(destIndex>dest->len/dstride||count>dest->len/dstride-destIndex)
    return D3DERR_INVALIDCALL;
  int dontCopy=(flags&1)!=0;
  int lit=d->rs[137]&&(d->fvf&0x010);
  int specGen=lit&&d->rs[29];
  int stc=(d->fvf>>8)&0xF, dtc=(df>>8)&0xF;
  int stoff=fvf_tex_off(d->fvf);
  UINT i;
  for(i=0;i<count;i++){
    const BYTE*sp=src->bits+d->streamOff+(srcStart+i)*sstride;
    BYTE*dp=dest->bits+(destIndex+i)*dstride;
    RV v; fetch_vert(d,sp,&v);
    float*out=(float*)dp; int off=0;
    out[off++]=v.sx; out[off++]=v.sy; out[off++]=v.sz; out[off++]=v.iw;
    if(df&0x020){ if(!dontCopy){
        /* source psize sits before diffuse/specular */
        DWORD pos=d->fvf&0x00E; int poff=3;
        if(pos==4)poff=4; else if(pos&&pos!=2)poff+=((pos>>1)-1);
        if(d->fvf&0x010)poff+=3;
        out[off]=(d->fvf&0x020)?((const float*)sp)[poff]:0; }
      off++; }
    if(df&0x040){ if(!dontCopy||lit)
        ((DWORD*)dp)[off]=pv_pack(v.r,v.g,v.b,v.a); off++; }
    if(df&0x080){ if(specGen)
        ((DWORD*)dp)[off]=pv_pack(v.sr,v.sg,v.sb,0);
      else if(!dontCopy) /* unaffected: copy raw source specular */
        ((DWORD*)dp)[off]=(d->fvf&0x080)?
          ((const DWORD*)sp)[stoff-1]:0;
      off++; }
    if(!dontCopy){ int t;
      for(t=0;t<dtc;t++){
        if(t<stc){ out[off]=((const float*)sp)[stoff+t*2];
                   out[off+1]=((const float*)sp)[stoff+t*2+1]; }
        else { out[off]=0; out[off+1]=0; }
        off+=2; } }
  }
  dest->ver++; return D3D_OK; }
/* ---- vertex/pixel shader objects: storage + constants (no execution;
 * caps report shader version 0, drawing keeps the last FVF layout) ---- */
#define VS_HANDLE_BASE 0x80000000u
#define PS_HANDLE_BASE 0x80000100u
static DWORD sh_scan(const DWORD*p,DWORD term,DWORD maxn){
  DWORD i; if(!p)return 0;
  for(i=0;i<maxn;i++) if(p[i]==term) return i+1;
  return 0; }
static DWORD* sh_dup(const DWORD*p,DWORD n){
  DWORD*q=HeapAlloc(GetProcessHeap(),0,n*4); DWORD i;
  if(q) for(i=0;i<n;i++) q[i]=p[i];
  return q; }
static int sh_slot(Dev*d,DWORD h,int isPS){
  DWORD base=isPS?PS_HANDLE_BASE:VS_HANDLE_BASE; DWORD s;
  if((h&0xFFFFFF00u)!=base) return -1;
  s=h&0xFF; if(s>=16) return -1;
  return (isPS?d->ps[s].used:d->vs[s].used)?(int)s:-1; }
static LONG WINAPI dev_createvs(Dev*d,const DWORD*decl,const DWORD*func,
    DWORD*out,DWORD usage){
  DWORD dl,fl; int i; (void)usage;
  if(!decl||!func||!out) return D3DERR_INVALIDCALL;
  dl=sh_scan(decl,0xFFFFFFFFu,256); fl=sh_scan(func,0x0000FFFFu,8192);
  if(!dl||!fl) return D3DERR_INVALIDCALL;
  for(i=0;i<16;i++) if(!d->vs[i].used) break;
  if(i>=16) return D3DERR_INVALIDCALL;
  d->vs[i].decl=sh_dup(decl,dl); d->vs[i].func=sh_dup(func,fl);
  if(!d->vs[i].decl||!d->vs[i].func) return D3DERR_INVALIDCALL;
  d->vs[i].declLen=dl; d->vs[i].funcLen=fl; d->vs[i].used=1;
  *out=VS_HANDLE_BASE|(DWORD)i; return D3D_OK; }
static LONG WINAPI dev_setvs(Dev*d,DWORD h){
  if(sh_slot(d,h,0)>=0){ d->curVS=h; return D3D_OK; }
  if((h&0xFFFFFF00u)==VS_HANDLE_BASE) return D3DERR_INVALIDCALL;
  d->curVS=0; d->fvf=h; return D3D_OK; }
static LONG WINAPI dev_getvs(Dev*d,DWORD*h){
  if(!h) return D3DERR_INVALIDCALL;
  *h=d->curVS?d->curVS:d->fvf; return D3D_OK; }
static LONG WINAPI dev_delvs(Dev*d,DWORD h){
  int s=sh_slot(d,h,0); if(s<0) return D3DERR_INVALIDCALL;
  HeapFree(GetProcessHeap(),0,d->vs[s].decl);
  HeapFree(GetProcessHeap(),0,d->vs[s].func);
  d->vs[s].used=0; d->vs[s].decl=d->vs[s].func=NULL;
  if(d->curVS==h) d->curVS=0;
  return D3D_OK; }
static LONG sh_const(float*dst,DWORD maxreg,DWORD reg,const void*data,DWORD count,int wr){
  DWORD i; if(!data||count==0||reg>=maxreg||count>maxreg-reg)
    return D3DERR_INVALIDCALL;
  for(i=0;i<count*4;i++)
    if(wr) dst[reg*4+i]=((const float*)data)[i];
    else ((float*)data)[i]=dst[reg*4+i];
  return D3D_OK; }
static LONG WINAPI dev_setvsc(Dev*d,DWORD r,const void*p,DWORD n){
  return sh_const(&d->vsConst[0][0],256,r,p,n,1); }
static LONG WINAPI dev_getvsc(Dev*d,DWORD r,void*p,DWORD n){
  return sh_const(&d->vsConst[0][0],256,r,p,n,0); }
static LONG sh_getblob(const DWORD*src,DWORD len,void*data,DWORD*size){
  DWORD need=len*4,i;
  if(!size) return D3DERR_INVALIDCALL;
  if(data){ DWORD n=*size<need?*size:need;
    for(i=0;i<n;i++) ((BYTE*)data)[i]=((const BYTE*)src)[i]; }
  *size=need; return D3D_OK; }
static LONG WINAPI dev_getvsdecl(Dev*d,DWORD h,void*p,DWORD*sz){
  int s=sh_slot(d,h,0); if(s<0) return D3DERR_INVALIDCALL;
  return sh_getblob(d->vs[s].decl,d->vs[s].declLen,p,sz); }
static LONG WINAPI dev_getvsfunc(Dev*d,DWORD h,void*p,DWORD*sz){
  int s=sh_slot(d,h,0); if(s<0) return D3DERR_INVALIDCALL;
  return sh_getblob(d->vs[s].func,d->vs[s].funcLen,p,sz); }
static LONG WINAPI dev_createps(Dev*d,const DWORD*func,DWORD*out){
  DWORD fl; int i;
  if(!func||!out) return D3DERR_INVALIDCALL;
  fl=sh_scan(func,0x0000FFFFu,8192);
  if(!fl) return D3DERR_INVALIDCALL;
  for(i=0;i<16;i++) if(!d->ps[i].used) break;
  if(i>=16) return D3DERR_INVALIDCALL;
  d->ps[i].func=sh_dup(func,fl);
  if(!d->ps[i].func) return D3DERR_INVALIDCALL;
  d->ps[i].decl=NULL; d->ps[i].declLen=0; d->ps[i].funcLen=fl; d->ps[i].used=1;
  *out=PS_HANDLE_BASE|(DWORD)i; return D3D_OK; }
static LONG WINAPI dev_setps(Dev*d,DWORD h){
  if(h==0){ d->curPS=0; return D3D_OK; }
  if(sh_slot(d,h,1)<0) return D3DERR_INVALIDCALL;
  d->curPS=h; return D3D_OK; }
static LONG WINAPI dev_getps(Dev*d,DWORD*h){
  if(!h) return D3DERR_INVALIDCALL;
  *h=d->curPS; return D3D_OK; }
static LONG WINAPI dev_delps(Dev*d,DWORD h){
  int s=sh_slot(d,h,1); if(s<0) return D3DERR_INVALIDCALL;
  HeapFree(GetProcessHeap(),0,d->ps[s].func);
  d->ps[s].used=0; d->ps[s].func=NULL;
  if(d->curPS==h) d->curPS=0;
  return D3D_OK; }
static LONG WINAPI dev_setpsc(Dev*d,DWORD r,const void*p,DWORD n){
  return sh_const(&d->psConst[0][0],224,r,p,n,1); }
static LONG WINAPI dev_getpsc(Dev*d,DWORD r,void*p,DWORD n){
  return sh_const(&d->psConst[0][0],224,r,p,n,0); }
static LONG WINAPI dev_getpsfunc(Dev*d,DWORD h,void*p,DWORD*sz){
  int s=sh_slot(d,h,1); if(s<0) return D3DERR_INVALIDCALL;
  return sh_getblob(d->ps[s].func,d->ps[s].funcLen,p,sz); }
/* IDirect3DDevice8 vtable order (d3d8.h) */

/* ---- patches (vt94-96): DrawRectPatch/DrawTriPatch/DeletePatch ----
 * Control points come from the current stream-0 vertex buffer in the
 * current FVF layout; the surface is tessellated on the CPU and fed to
 * draw_prims as a triangle list, blending every vertex field (diffuse/
 * specular per channel, everything else as float). Rect basis: Bezier
 * (Bernstein over the whole row/column), B-spline (clamped uniform,
 * degree = order), Catmull-Rom (through all points, clamped ends).
 * Tri patch: Bezier barycentric (degree from NumVertices 3/6/10/15/21);
 * other tri bases return INVALIDCALL. A nonzero handle caches the info
 * (+segs) so a later call with NULL info redraws it (re-tessellated
 * from the current stream/FVF, not a frozen tessellation); DeletePatch
 * drops the cache. Caps still report no patch support (all-zero caps),
 * so this is reachable only by apps that call it unconditionally. */
static float patch_binom(int n,int k){ float r=1; int i;
  if(k<0||k>n)return 0; if(k>n-k)k=n-k;
  for(i=0;i<k;i++)r=r*(n-i)/(i+1); return r; }
static float patch_pow(float x,int n){ float r=1; while(n-->0)r*=x; return r; }
/* weights over n control points at t for one rect axis; returns 0 ok */
static int patch_axis_w(DWORD basis,DWORD order,int n,float t,float*w){
  int i; for(i=0;i<n;i++)w[i]=0;
  if(t<0)t=0; if(t>1)t=1;
  if(basis==1){ int deg=n-1; /* Bezier */
    for(i=0;i<n;i++)w[i]=patch_binom(deg,i)*patch_pow(t,i)*patch_pow(1-t,deg-i);
    return 0; }
  if(basis==2){ int deg=(int)order; /* B-spline, clamped uniform */
    if(deg<1)deg=1; if(deg>5)deg=5; if(n<deg+1)return -1;
    { int nk=n+deg+1,spans=n-deg,k; float knots[80];
      if(nk>80)return -1;
      for(k=0;k<nk;k++){ if(k<=deg)knots[k]=0;
        else if(k>=nk-deg-1)knots[k]=1;
        else knots[k]=(float)(k-deg)/spans; }
      if(t>=1){ w[n-1]=1; return 0; }
      { float N[80]; int d,j;
        for(i=0;i<nk-1;i++)N[i]=(t>=knots[i]&&t<knots[i+1])?1:0;
        for(d=1;d<=deg;d++){ float M[80];
          for(i=0;i<nk-1-d;i++){ float a=0,b=0,den;
            den=knots[i+d]-knots[i];
            if(den>0)a=(t-knots[i])/den*N[i];
            den=knots[i+d+1]-knots[i+1];
            if(den>0)b=(knots[i+d+1]-t)/den*N[i+1];
            M[i]=a+b; }
          for(j=0;j<nk-1-d;j++)N[j]=M[j]; }
        for(i=0;i<n;i++)w[i]=N[i]; }
      return 0; } }
  if(basis==3){ /* Catmull-Rom through all points */
    if(n<2)return -1;
    if(n==2){ w[0]=1-t; w[1]=t; return 0; }
    { float ft=t*(n-1); int seg=(int)ft; float u,t2,t3;
      int idx[4],j;
      if(seg>n-2)seg=n-2; u=ft-seg; t2=u*u; t3=t2*u;
      idx[0]=seg-1; idx[1]=seg; idx[2]=seg+1; idx[3]=seg+2;
      { float cw[4];
        cw[0]=-0.5f*t3+t2-0.5f*u;
        cw[1]=1.5f*t3-2.5f*t2+1;
        cw[2]=-1.5f*t3+2*t2+0.5f*u;
        cw[3]=0.5f*t3-0.5f*t2;
        for(j=0;j<4;j++){ int c=idx[j]; if(c<0)c=0; if(c>n-1)c=n-1; w[c]+=cw[j]; } }
      return 0; } }
  return -1; }
static void patch_color_off(Dev*d,int*diff,int*spec){
  DWORD f=d->fvf,pos=f&0x00E; int off=3;
  if(pos==4)off=4; else if(pos&&pos!=2)off+=((pos>>1)-1);
  if(f&0x010)off+=3; if(f&0x020)off+=1;
  *diff=(f&0x040)?off++:-1; *spec=(f&0x080)?off++:-1; (void)off; }
/* blend ctrl[0..nc) with weights into out vertex (stride bytes) */
static void patch_blend(Dev*d,const BYTE**ctrl,const float*w,int nc,
                        UINT stride,BYTE*out){
  int diff,spec,fi,nf=(int)(stride/4),i;
  patch_color_off(d,&diff,&spec);
  for(fi=0;fi<nf;fi++){
    if(fi==diff||fi==spec){ float ch[4]={0,0,0,0}; int c;
      for(i=0;i<nc;i++){ DWORD col=((const DWORD*)ctrl[i])[fi];
        if(w[i]==0)continue;
        for(c=0;c<4;c++)ch[c]+=w[i]*((col>>(c*8))&255); }
      { DWORD col=0; for(c=0;c<4;c++){ int v=(int)(ch[c]+0.5f);
          if(v<0)v=0; if(v>255)v=255; col|=((DWORD)v)<<(c*8); }
        ((DWORD*)out)[fi]=col; } }
    else { float s=0;
      for(i=0;i<nc;i++) if(w[i]!=0)s+=w[i]*((const float*)ctrl[i])[fi];
      ((float*)out)[fi]=s; } } }
static int patch_segs(const float*segs,int idx,float dflt){
  float s=segs?segs[idx]:dflt; int n;
  if(!(s>0))s=dflt; n=(int)(s+0.5f); if(n<1)n=1; if(n>64)n=64; return n; }
static LONG patch_draw_rect(Dev*d,const float*segs,const DWORD*info){
  Buf*vb=(Buf*)d->streamVb;
  UINT offW=info[0],offH=info[1],W=info[2],H=info[3],strideV=info[4];
  DWORD basis=info[5],order=info[6];
  UINT stride; int nu,nv,i,j;
  BYTE*grid,*tris; const BYTE**ctrl; float*wu,*wv,*w;
  if(!vb||!vb->bits)return D3DERR_INVALIDCALL;
  if(W<2||H<2||W>64||H>64)return D3DERR_INVALIDCALL;
  if(basis<1||basis>3||order<1||order>5)return D3DERR_INVALIDCALL;
  if(!strideV)strideV=W;
  stride=d->streamStride?d->streamStride:(UINT)fvf_stride(d->fvf);
  if(!stride)return D3DERR_INVALIDCALL;
  if(((offH+H-1)*strideV+offW+W-1+1)*stride>vb->len)
    return D3DERR_INVALIDCALL;
  nu=patch_segs(segs,0,8); nv=patch_segs(segs,1,8);
  if(segs){ int a=patch_segs(segs,2,nu),b=patch_segs(segs,3,nv);
    if(a>nu)nu=a; if(b>nv)nv=b; }
  grid=HeapAlloc(GetProcessHeap(),0,(nu+1)*(nv+1)*stride);
  tris=HeapAlloc(GetProcessHeap(),0,nu*nv*6*stride);
  ctrl=HeapAlloc(GetProcessHeap(),0,W*H*sizeof(BYTE*));
  wu=HeapAlloc(GetProcessHeap(),0,W*4); wv=HeapAlloc(GetProcessHeap(),0,H*4);
  w=HeapAlloc(GetProcessHeap(),0,W*H*4);
  if(!grid||!tris||!ctrl||!wu||!wv||!w){
    if(grid)HeapFree(GetProcessHeap(),0,grid);
    if(tris)HeapFree(GetProcessHeap(),0,tris);
    if(ctrl)HeapFree(GetProcessHeap(),0,ctrl);
    if(wu)HeapFree(GetProcessHeap(),0,wu);
    if(wv)HeapFree(GetProcessHeap(),0,wv);
    if(w)HeapFree(GetProcessHeap(),0,w);
    return D3DERR_INVALIDCALL; }
  for(j=0;j<(int)H;j++)for(i=0;i<(int)W;i++)
    ctrl[j*W+i]=vb->bits+d->streamOff+((offH+j)*strideV+offW+i)*stride;
  { int gx,gy,ok=1;
    for(gy=0;gy<=nv&&ok;gy++){
      if(patch_axis_w(basis,order,(int)H,nv?(float)gy/nv:0,wv))ok=0;
      for(gx=0;gx<=nu&&ok;gx++){
        if(patch_axis_w(basis,order,(int)W,nu?(float)gx/nu:0,wu))ok=0;
        else { for(j=0;j<(int)H;j++)for(i=0;i<(int)W;i++)w[j*W+i]=wv[j]*wu[i];
          patch_blend(d,ctrl,w,(int)(W*H),stride,grid+(gy*(nu+1)+gx)*stride); } } }
    if(ok){ int n=0;
      for(gy=0;gy<nv;gy++)for(gx=0;gx<nu;gx++){
        int a=gy*(nu+1)+gx,b=a+1,c=a+nu+1,e=c+1,k;
        int idx[6]; idx[0]=a;idx[1]=c;idx[2]=b;idx[3]=b;idx[4]=c;idx[5]=e;
        for(k=0;k<6;k++){ const BYTE*s=grid+idx[k]*stride; BYTE*dst=tris+n*stride;
          UINT q; for(q=0;q<stride;q++)dst[q]=s[q]; n++; } }
      draw_prims(d,4,tris,stride,NULL,(UINT)(nu*nv*2)); }
    HeapFree(GetProcessHeap(),0,grid); HeapFree(GetProcessHeap(),0,tris);
    HeapFree(GetProcessHeap(),0,ctrl); HeapFree(GetProcessHeap(),0,wu);
    HeapFree(GetProcessHeap(),0,wv); HeapFree(GetProcessHeap(),0,w);
    return ok?D3D_OK:D3DERR_INVALIDCALL; } }
static LONG patch_draw_tri(Dev*d,const float*segs,const DWORD*info){
  Buf*vb=(Buf*)d->streamVb;
  UINT off=info[0],nvtx=info[1]; DWORD basis=info[2],order=info[3];
  int deg,nseg,i,j,npts=0;
  UINT stride; BYTE*grid,*tris; const BYTE**ctrl; float*w;
  int *gi,*gj; /* grid barycentric (i,j), k=nseg-i-j */
  if(!vb||!vb->bits)return D3DERR_INVALIDCALL;
  if(basis!=1||order<1||order>5)return D3DERR_INVALIDCALL;
  deg=nvtx==3?1:nvtx==6?2:nvtx==10?3:nvtx==15?4:nvtx==21?5:-1;
  if(deg<0)return D3DERR_INVALIDCALL;
  stride=d->streamStride?d->streamStride:(UINT)fvf_stride(d->fvf);
  if(!stride||(off+nvtx)*stride>vb->len)return D3DERR_INVALIDCALL;
  nseg=patch_segs(segs,0,8);
  if(segs){ int a=patch_segs(segs,1,nseg),b=patch_segs(segs,2,nseg);
    if(a>nseg)nseg=a; if(b>nseg)nseg=b; }
  npts=(nseg+1)*(nseg+2)/2;
  grid=HeapAlloc(GetProcessHeap(),0,npts*stride);
  tris=HeapAlloc(GetProcessHeap(),0,nseg*nseg*3*stride);
  ctrl=HeapAlloc(GetProcessHeap(),0,nvtx*sizeof(BYTE*));
  w=HeapAlloc(GetProcessHeap(),0,nvtx*4);
  gi=HeapAlloc(GetProcessHeap(),0,npts*4); gj=HeapAlloc(GetProcessHeap(),0,npts*4);
  if(!grid||!tris||!ctrl||!w||!gi||!gj){
    if(grid)HeapFree(GetProcessHeap(),0,grid);
    if(tris)HeapFree(GetProcessHeap(),0,tris);
    if(ctrl)HeapFree(GetProcessHeap(),0,ctrl);
    if(w)HeapFree(GetProcessHeap(),0,w);
    if(gi)HeapFree(GetProcessHeap(),0,gi);
    if(gj)HeapFree(GetProcessHeap(),0,gj);
    return D3DERR_INVALIDCALL; }
  for(i=0;i<(int)nvtx;i++)ctrl[i]=vb->bits+d->streamOff+(off+i)*stride;
  { int n=0;
    for(i=0;i<=nseg;i++)for(j=0;j<=nseg-i;j++){
      float u=(float)i/nseg,v=(float)j/nseg,ww=1-u-v; int ci=0,a,b;
      /* control order: rows a=0..deg (weight of corner B), b=0..deg-a
       * (corner C), remainder corner A */
      for(a=0;a<=deg;a++)for(b=0;b<=deg-a;b++){
        int c=deg-a-b;
        w[ci++]=patch_binom(deg,a)*patch_binom(deg-a,b)*
          patch_pow(u,a)*patch_pow(v,b)*patch_pow(ww,c); }
      patch_blend(d,ctrl,w,(int)nvtx,stride,grid+n*stride);
      gi[n]=i; gj[n]=j; n++; }
    /* index grid point (i,j): rows i=0.. , j=0..nseg-i */
    { int ntri=0;
      for(i=0;i<nseg;i++)for(j=0;j<nseg-i;j++){
        int base=0,r; int a,b,c,e,k;
        for(r=0;r<i;r++)base+=nseg-r+1;
        a=base+j; b=a+(nseg-i+1); c=a+1; e=b+1;
        { int idx[3]; idx[0]=a;idx[1]=b;idx[2]=c;
          for(k=0;k<3;k++){ const BYTE*s=grid+idx[k]*stride;
            BYTE*dst=tris+ntri*stride; UINT q;
            for(q=0;q<stride;q++)dst[q]=s[q]; ntri++; } }
        if(j<nseg-i-1){ int idx[3]; idx[0]=c;idx[1]=b;idx[2]=e;
          for(k=0;k<3;k++){ const BYTE*s=grid+idx[k]*stride;
            BYTE*dst=tris+ntri*stride; UINT q;
            for(q=0;q<stride;q++)dst[q]=s[q]; ntri++; } } }
      draw_prims(d,4,tris,stride,NULL,(UINT)(ntri/3)); } }
  HeapFree(GetProcessHeap(),0,grid); HeapFree(GetProcessHeap(),0,tris);
  HeapFree(GetProcessHeap(),0,ctrl); HeapFree(GetProcessHeap(),0,w);
  HeapFree(GetProcessHeap(),0,gi); HeapFree(GetProcessHeap(),0,gj);
  return D3D_OK; }
static int patch_slot(Dev*d,UINT handle,int kind){
  int i; for(i=0;i<16;i++)
    if(d->patch[i].used&&d->patch[i].handle==handle&&
       (kind<0||d->patch[i].kind==kind))return i;
  return -1; }
static void patch_cache(Dev*d,UINT handle,int kind,const float*segs,
                        const DWORD*info,int ninfo){
  int i=patch_slot(d,handle,-1),k;
  if(i<0)for(i=0;i<16;i++)if(!d->patch[i].used)break;
  if(i>=16)return;
  d->patch[i].used=1; d->patch[i].handle=handle; d->patch[i].kind=kind;
  for(k=0;k<4;k++)d->patch[i].segs[k]=segs?segs[k]:8;
  for(k=0;k<7;k++)d->patch[i].info[k]=k<ninfo?info[k]:0; }
static LONG WINAPI dev_drawrectpatch(Dev*d,UINT handle,const float*segs,
                                     const DWORD*info){
  if(info){ LONG hr=patch_draw_rect(d,segs,info);
    if(hr==D3D_OK&&handle)patch_cache(d,handle,0,segs,info,7);
    return hr; }
  { int i=patch_slot(d,handle,0);
    if(i<0)return D3DERR_INVALIDCALL;
    return patch_draw_rect(d,segs?segs:d->patch[i].segs,d->patch[i].info); } }
static LONG WINAPI dev_drawtripatch(Dev*d,UINT handle,const float*segs,
                                    const DWORD*info){
  if(info){ LONG hr=patch_draw_tri(d,segs,info);
    if(hr==D3D_OK&&handle)patch_cache(d,handle,1,segs,info,4);
    return hr; }
  { int i=patch_slot(d,handle,1);
    if(i<0)return D3DERR_INVALIDCALL;
    return patch_draw_tri(d,segs?segs:d->patch[i].segs,d->patch[i].info); } }
static LONG WINAPI dev_deletepatch(Dev*d,UINT handle){
  int i=patch_slot(d,handle,-1);
  if(i<0)return D3DERR_INVALIDCALL;
  d->patch[i].used=0; return D3D_OK; }

/* ---- D3D9 device additions: objects + new entries ---- */
typedef struct Obj Obj;
struct Obj { void**vt; LONG ref; Dev*dev; DWORD kind; DWORD handle;
  DWORD len; DWORD*data; };
/* kind: 1 decl, 2 vs, 3 ps, 4 stateblock, 5 query */
static Obj* obj_new(Dev*d,void**vt,DWORD kind,DWORD handle){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj)); if(!o)return NULL;
  o->vt=vt; o->ref=1; o->dev=d; o->kind=kind; o->handle=handle; return o; }
static LONG WINAPI obj_getdev(Obj*o,Dev**out){
  if(out){*out=o->dev; if(o->dev)o->dev->ref++;} return D3D_OK; }
static LONG WINAPI decl_getdecl(Obj*o,void*elems,DWORD*num){
  if(!num)return D3DERR_INVALIDCALL;
  if(elems){ DWORD n=*num<o->len?*num:o->len; cp(elems,o->data,(int)(n*8)); }
  *num=o->len; return D3D_OK; }
static void* decl_vt[]={unk_qi,unk_addref,unk_release,obj_getdev,decl_getdecl};
static LONG WINAPI shobj_getfunc(Obj*o,void*data,DWORD*size){
  Dev*d=o->dev; int s=(int)o->handle;
  if(o->kind==2){ if(s>=16||!d->vs[s].used)return D3DERR_INVALIDCALL;
    return sh_getblob(d->vs[s].func,d->vs[s].funcLen,data,size); }
  if(s>=16||!d->ps[s].used)return D3DERR_INVALIDCALL;
  return sh_getblob(d->ps[s].func,d->ps[s].funcLen,data,size); }
static void* vs_vt[]={unk_qi,unk_addref,unk_release,obj_getdev,shobj_getfunc};
static void* ps_vt[]={unk_qi,unk_addref,unk_release,obj_getdev,shobj_getfunc};
static LONG WINAPI sbobj_apply(Obj*o){ return dev_apply_sb(o->dev,o->handle); }
static LONG WINAPI sbobj_capture(Obj*o){ return dev_capture_sb(o->dev,o->handle); }
static void* sb_vt[]={unk_qi,unk_addref,unk_release,obj_getdev,
  sbobj_apply,sbobj_capture};
static DWORD WINAPI query_type(Obj*o){ return o->handle; }
static DWORD WINAPI query_datasize(Obj*o){
  switch(o->handle){ case 14: case 15: return 4; /* EVENT OCCLUSION */
    case 3: case 5: return 8; /* TIMESTAMP TIMESTAMPFREQ */
    case 4: return 16; /* TIMESTAMPDISJOINT (approx) */
    default: return 4; } }
static LONG WINAPI query_issue(Obj*o,DWORD flags){ (void)flags; o->len=1;
  return D3D_OK; }
static LONG WINAPI query_getdata(Obj*o,void*data,DWORD size,DWORD flags){
  (void)flags; if(!o->len)return 1; /* S_FALSE: not issued yet */
  if(data&&size){ z(data,(int)size);
    if(o->handle==14&&size>=4)*(DWORD*)data=1; /* EVENT: signalled */
    /* OCCLUSION reports 0: pixel counting not implemented */ }
  return D3D_OK; }
static void* query_vt[]={unk_qi,unk_addref,unk_release,obj_getdev,
  query_type,query_datasize,query_issue,query_getdata};
static LONG WINAPI dev9_getswap(Dev*d,UINT i,Swap**out){
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  if(i>0)return D3DERR_INVALIDCALL; /* only implicit chain retrievable */
  Swap*s=HeapAlloc(GetProcessHeap(),8,sizeof(Swap));
  if(!s)return D3DERR_INVALIDCALL;
  s->vt=swap_vt; s->ref=1; s->dev=d; s->w=d->back->w; s->h=d->back->h; s->fmt=d->fmt;
  s->hwnd=d->hwnd; s->fb=d->back->bits; cp(s->pp,d->pp,56);
  *out=s; return D3D_OK; }
static UINT WINAPI dev9_nswap(Dev*d){ return 1+(UINT)d->nSwap; }
static LONG WINAPI dev9_dialog(Dev*d,BOOL on){ d->dialog=on; return D3D_OK; }
static LONG WINAPI dev9_updatesurf(Dev*d,Surf*src,const LONG*sr,Surf*dst,
    const LONG*pt){
  (void)d; if(!src||!dst||!src->bits||!dst->bits)return D3DERR_INVALIDCALL;
  LONG x0=sr?sr[0]:0,y0=sr?sr[1]:0;
  LONG x1=sr?sr[2]:(LONG)src->w,y1=sr?sr[3]:(LONG)src->h;
  LONG dx=pt?pt[0]:0,dy=pt?pt[1]:0;
  if(x0<0||y0<0||x1<=x0||y1<=y0||x1>(LONG)src->w||y1>(LONG)src->h||
     dx<0||dy<0||dx+(x1-x0)>(LONG)dst->w||dy+(y1-y0)>(LONG)dst->h)
    return D3DERR_INVALIDCALL;
  LONG w=x1-x0,h=y1-y0;
  if(fmt_pitch(src->sfmt,4)!=fmt_pitch(dst->sfmt,4))return D3DERR_INVALIDCALL;
  gpu_rd(src->bits); gpu_rd(dst->bits);
  if(!surf_copy(src,x0,y0,dst,dx,dy,w,h))return D3DERR_INVALIDCALL;
  surf_wrote(dst); return D3D_OK; }
static LONG WINAPI dev9_rtdata(Dev*d,Surf*rt,Surf*dst){
  (void)d; if(!rt||!dst||!rt->bits||!dst->bits)return D3DERR_INVALIDCALL;
  if(rt->w!=dst->w||rt->h!=dst->h)return D3DERR_INVALIDCALL;
  if(fmt_bits(dst->sfmt)!=32)return D3DERR_INVALIDCALL;
  gpu_rd(rt->bits); cp(dst->bits,rt->bits,(int)(rt->w*rt->h*4)); surf_wrote(dst); return D3D_OK; }
static LONG WINAPI dev9_frontdata(Dev*d,UINT swap,Surf*dst){
  (void)swap; return dev_frontbuffer(d,dst); }
static LONG WINAPI dev9_stretch(Dev*d,Surf*src,const LONG*sr,Surf*dst,
    const LONG*dr,DWORD filter){
  (void)d;(void)filter; /* nearest-neighbour regardless of filter */
  if(!src||!dst||!src->bits||!dst->bits)return D3DERR_INVALIDCALL;
  LONG sx0=sr?sr[0]:0,sy0=sr?sr[1]:0;
  LONG sx1=sr?sr[2]:(LONG)src->w,sy1=sr?sr[3]:(LONG)src->h;
  LONG dx0=dr?dr[0]:0,dy0=dr?dr[1]:0;
  LONG dx1=dr?dr[2]:(LONG)dst->w,dy1=dr?dr[3]:(LONG)dst->h;
  if(sx0<0||sy0<0||sx1<=sx0||sy1<=sy0||sx1>(LONG)src->w||sy1>(LONG)src->h||
     dx0<0||dy0<0||dx1<=dx0||dy1<=dy0||dx1>(LONG)dst->w||dy1>(LONG)dst->h)
    return D3DERR_INVALIDCALL;
  LONG dw=dx1-dx0,dh=dy1-dy0,sw=sx1-sx0,sh=sy1-sy0,x,y;
  if(fmt_bits(src->sfmt)!=32||fmt_bits(dst->sfmt)!=32)return D3DERR_INVALIDCALL;
  gpu_rd(src->bits); gpu_rd(dst->bits);
  DWORD*tmp=HeapAlloc(GetProcessHeap(),0,(DWORD)(dw*dh*4));
  if(!tmp)return D3DERR_INVALIDCALL;
  for(y=0;y<dh;y++)for(x=0;x<dw;x++)
    tmp[y*dw+x]=src->bits[(sy0+y*sh/dh)*src->w+(sx0+x*sw/dw)];
  for(y=0;y<dh;y++)cp(dst->bits+(dy0+y)*dst->w+dx0,tmp+y*dw,(int)(dw*4));
  HeapFree(GetProcessHeap(),0,tmp); surf_wrote(dst); return D3D_OK; }
static LONG WINAPI dev9_colorfill(Dev*d,Surf*s,const LONG*r,DWORD color){
  (void)d; if(!s||!s->bits)return D3DERR_INVALIDCALL;
  LONG x0=r?r[0]:0,y0=r?r[1]:0;
  LONG x1=r?r[2]:(LONG)s->w,y1=r?r[3]:(LONG)s->h;
  if(x0<0||y0<0||x1<=x0||y1<=y0||x1>(LONG)s->w||y1>(LONG)s->h)
    return D3DERR_INVALIDCALL;
  if(fmt_bits(s->sfmt)!=32)return D3DERR_INVALIDCALL;
  gpu_rd(s->bits);
  LONG x,y; for(y=y0;y<y1;y++)for(x=x0;x<x1;x++)s->bits[y*s->w+x]=color;
  surf_wrote(s); return D3D_OK; }
static LONG WINAPI dev9_offscreen(Dev*d,UINT w,UINT h,DWORD f,DWORD pool,
    Surf**out,void*shared){
  (void)pool;(void)shared; return dev_createimg(d,w,h,f,out); }
static LONG WINAPI dev9_createsb(Dev*d,DWORD type,Obj**out){
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  DWORD token; LONG hr=dev_create_sb(d,type,&token);
  if(hr)return hr;
  *out=obj_new(d,sb_vt,4,token); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev9_endsb(Dev*d,Obj**out){
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  DWORD token; LONG hr=dev_end_sb(d,&token);
  if(hr)return hr;
  *out=obj_new(d,sb_vt,4,token); return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev9_getsamp(Dev*d,DWORD stage,DWORD type,DWORD*v){
  if(stage>=16||type>=14||!v)return D3DERR_INVALIDCALL;
  *v=d->samp[stage][type]; return D3D_OK; }
static LONG WINAPI dev9_setsamp(Dev*d,DWORD stage,DWORD type,DWORD v){
  if(stage>=16||type>=14)return D3DERR_INVALIDCALL;
  d->samp[stage][type]=v;
  if(stage<8&&samp2tss[type])dev_tssv(d,stage,samp2tss[type],v);
  return D3D_OK; }
static LONG WINAPI dev9_setscissor(Dev*d,const LONG*r){
  if(!r)return D3DERR_INVALIDCALL; cp(d->scissor,r,16); d->g.scd=1; return D3D_OK; }
static LONG WINAPI dev9_getscissor(Dev*d,LONG*r){
  if(!r)return D3DERR_INVALIDCALL; cp(r,d->scissor,16); return D3D_OK; }
static LONG WINAPI dev9_setswvp(Dev*d,BOOL on){ d->swvp=on; return D3D_OK; }
static BOOL WINAPI dev9_getswvp(Dev*d){ return d->swvp; }
static LONG WINAPI dev9_setnpatch(Dev*d,float n){ d->npatch=n; return D3D_OK; }
static float WINAPI dev9_getnpatch(Dev*d){ return d->npatch; }
static LONG WINAPI dev9_createdecl(Dev*d,const BYTE*elems,Obj**out){
  if(!elems||!out)return D3DERR_INVALIDCALL; *out=NULL;
  DWORD n=0; while(n<65&&elems[n*8]!=0xFF)n++;
  if(n>=65)return D3DERR_INVALIDCALL; n++; /* include D3DDECL_END */
  Obj*o=obj_new(d,decl_vt,1,0); if(!o)return D3DERR_INVALIDCALL;
  o->data=HeapAlloc(GetProcessHeap(),0,n*8);
  if(!o->data)return D3DERR_INVALIDCALL;
  cp(o->data,elems,(int)(n*8)); o->len=n; *out=o; return D3D_OK; }
static DWORD decl_to_fvf(const BYTE*e){ /* canonical FVF layout only */
  DWORD fvf=0; int off=0,tex=0,i;
  for(i=0;e[i*8]!=0xFF;i++){
    const BYTE*el=e+i*8; int eoff=el[2]|(el[3]<<8);
    int type=el[4],usage=el[6],uidx=el[7];
    if(el[0]!=0||eoff!=off)return 0;
    if(usage==0&&type==2){ fvf|=0x002; off+=12; }        /* POSITION XYZ */
    else if(usage==0&&type==3){ fvf|=0x004; off+=16; }   /* POSITION XYZW */
    else if(usage==9&&type==3){ fvf|=0x004; off+=16; }   /* POSITIONT */
    else if(usage==3&&type==2){ fvf|=0x010; off+=12; }   /* NORMAL */
    else if(usage==4&&type==0){ fvf|=0x020; off+=4; }    /* PSIZE */
    else if(usage==10&&uidx==0){ fvf|=0x040; off+=4; }   /* COLOR0 */
    else if(usage==10&&uidx==1){ fvf|=0x080; off+=4; }   /* COLOR1 */
    else if(usage==5&&type==1&&uidx==tex){ tex++; off+=8; } /* TEXCOORDn */
    else return 0; }
  if(tex>8)return 0;
  return fvf|((DWORD)tex<<8); }
static LONG WINAPI dev9_setdecl(Dev*d,Obj*o){
  if(o&&(o->kind!=1))return D3DERR_INVALIDCALL;
  d->curDecl=o;
  if(o){ DWORD f=decl_to_fvf((const BYTE*)o->data); if(f)d->fvf=f; }
  return D3D_OK; }
static LONG WINAPI dev9_getdecl(Dev*d,Obj**out){
  if(!out)return D3DERR_INVALIDCALL;
  *out=(Obj*)d->curDecl; if(*out)(*out)->ref++; return D3D_OK; }
static LONG WINAPI dev9_setfvf(Dev*d,DWORD f){ d->fvf=f; return D3D_OK; }
static LONG WINAPI dev9_getfvf(Dev*d,DWORD*f){
  if(!f)return D3DERR_INVALIDCALL; *f=d->fvf; return D3D_OK; }
static LONG WINAPI dev9_createvs(Dev*d,const DWORD*func,Obj**out){
  if(!func||!out)return D3DERR_INVALIDCALL; *out=NULL;
  DWORD fl=sh_scan(func,0x0000FFFFu,8192); int i;
  if(!fl)return D3DERR_INVALIDCALL;
  for(i=0;i<16;i++)if(!d->vs[i].used)break;
  if(i>=16)return D3DERR_INVALIDCALL;
  d->vs[i].func=sh_dup(func,fl); d->vs[i].decl=NULL; d->vs[i].declLen=0;
  if(!d->vs[i].func)return D3DERR_INVALIDCALL;
  d->vs[i].funcLen=fl; d->vs[i].used=1;
  *out=obj_new(d,vs_vt,2,(DWORD)i);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev9_setvs(Dev*d,Obj*o){
  if(o&&(o->kind!=2||o->handle>=16||!d->vs[o->handle].used))
    return D3DERR_INVALIDCALL;
  d->curVSObj=o; d->curVS=o?VS_HANDLE_BASE|o->handle:0; return D3D_OK; }
static LONG WINAPI dev9_getvs(Dev*d,Obj**out){
  if(!out)return D3DERR_INVALIDCALL;
  *out=(Obj*)d->curVSObj; if(*out)(*out)->ref++; return D3D_OK; }
static LONG WINAPI dev9_createps(Dev*d,const DWORD*func,Obj**out){
  if(!func||!out)return D3DERR_INVALIDCALL; *out=NULL;
  DWORD fl=sh_scan(func,0x0000FFFFu,8192); int i;
  if(!fl)return D3DERR_INVALIDCALL;
  for(i=0;i<16;i++)if(!d->ps[i].used)break;
  if(i>=16)return D3DERR_INVALIDCALL;
  d->ps[i].func=sh_dup(func,fl); d->ps[i].decl=NULL; d->ps[i].declLen=0;
  if(!d->ps[i].func)return D3DERR_INVALIDCALL;
  d->ps[i].funcLen=fl; d->ps[i].used=1;
  *out=obj_new(d,ps_vt,3,(DWORD)i);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }
static LONG WINAPI dev9_setps(Dev*d,Obj*o){
  if(o&&(o->kind!=3||o->handle>=16||!d->ps[o->handle].used))
    return D3DERR_INVALIDCALL;
  d->curPSObj=o; d->curPS=o?PS_HANDLE_BASE|o->handle:0; return D3D_OK; }
static LONG WINAPI dev9_getps(Dev*d,Obj**out){
  if(!out)return D3DERR_INVALIDCALL;
  *out=(Obj*)d->curPSObj; if(*out)(*out)->ref++; return D3D_OK; }
static LONG WINAPI dev9_setvsci(Dev*d,DWORD r,const void*p,DWORD n){
  return sh_const((float*)&d->vsConstI[0][0],16,r,p,n,1); }
static LONG WINAPI dev9_getvsci(Dev*d,DWORD r,void*p,DWORD n){
  return sh_const((float*)&d->vsConstI[0][0],16,r,p,n,0); }
static LONG WINAPI dev9_setvscb(Dev*d,DWORD r,const BOOL*p,DWORD n){
  if(!p||!n||r>=16||n>16-r)return D3DERR_INVALIDCALL;
  DWORD i; for(i=0;i<n;i++)d->vsConstB[r+i]=p[i]; return D3D_OK; }
static LONG WINAPI dev9_getvscb(Dev*d,DWORD r,BOOL*p,DWORD n){
  if(!p||!n||r>=16||n>16-r)return D3DERR_INVALIDCALL;
  DWORD i; for(i=0;i<n;i++)p[i]=d->vsConstB[r+i]; return D3D_OK; }
static LONG WINAPI dev9_setpsci(Dev*d,DWORD r,const void*p,DWORD n){
  return sh_const((float*)&d->psConstI[0][0],16,r,p,n,1); }
static LONG WINAPI dev9_getpsci(Dev*d,DWORD r,void*p,DWORD n){
  return sh_const((float*)&d->psConstI[0][0],16,r,p,n,0); }
static LONG WINAPI dev9_setpscb(Dev*d,DWORD r,const BOOL*p,DWORD n){
  if(!p||!n||r>=16||n>16-r)return D3DERR_INVALIDCALL;
  DWORD i; for(i=0;i<n;i++)d->psConstB[r+i]=p[i]; return D3D_OK; }
static LONG WINAPI dev9_getpscb(Dev*d,DWORD r,BOOL*p,DWORD n){
  if(!p||!n||r>=16||n>16-r)return D3DERR_INVALIDCALL;
  DWORD i; for(i=0;i<n;i++)p[i]=d->psConstB[r+i]; return D3D_OK; }
static LONG WINAPI dev9_setfreq(Dev*d,UINT stream,UINT freq){
  if(stream==0)d->streamFreq=freq; return D3D_OK; }
static LONG WINAPI dev9_getfreq(Dev*d,UINT stream,UINT*freq){
  (void)stream; if(!freq)return D3DERR_INVALIDCALL;
  *freq=d->streamFreq; return D3D_OK; }
static LONG WINAPI dev9_createquery(Dev*d,DWORD type,Obj**out){
  if(!out||!type||type>20)return D3DERR_INVALIDCALL; *out=NULL;
  *out=obj_new(d,query_vt,5,type);
  return *out?D3D_OK:D3DERR_INVALIDCALL; }

static DWORD WINAPI dev_release(Dev*d);
static void* dev_vt[]={ /* IDirect3DDevice9: 119 entries (d3d9.h) */
 unk_qi,unk_addref,dev_release,          /* 0-2 IUnknown */
 dev_ok,            /* 3 TestCooperativeLevel */
 dev_texmem,        /* 4 GetAvailableTextureMem */
 dev_ok,            /* 5 EvictManagedResources */
 dev_getd3d,        /* 6 GetDirect3D */
 dev_caps,          /* 7 GetDeviceCaps */
 dev_dispmode,      /* 8 GetDisplayMode (swap arg ignored: arity differs) */
 dev_createparams,  /* 9 GetCreationParameters */
 dev_setcursorprops,/* 10 SetCursorProperties */
 dev_setcursorpos,  /* 11 SetCursorPosition */
 dev_showcursor2,   /* 12 ShowCursor */
 dev_createswap,    /* 13 CreateAdditionalSwapChain */
 dev9_getswap,      /* 14 GetSwapChain */
 dev9_nswap,        /* 15 GetNumberOfSwapChains */
 dev_reset,         /* 16 Reset */
 dev_present,       /* 17 Present */
 dev_backbuffer,    /* 18 GetBackBuffer */
 dev_raster,        /* 19 GetRasterStatus (swap arg ignored) */
 dev9_dialog,       /* 20 SetDialogBoxMode */
 dev_setgamma,      /* 21 SetGammaRamp */
 dev_getgamma,      /* 22 GetGammaRamp */
 dev_createtex,     /* 23 CreateTexture */
 dev_createvoltex,  /* 24 CreateVolumeTexture */
 dev_createcubetex, /* 25 CreateCubeTexture */
 dev_createvb,      /* 26 CreateVertexBuffer */
 dev_createib,      /* 27 CreateIndexBuffer */
 dev_creatert,      /* 28 CreateRenderTarget */
 dev_createds,      /* 29 CreateDepthStencilSurface */
 dev9_updatesurf,   /* 30 UpdateSurface */
 dev_updatetex,     /* 31 UpdateTexture */
 dev9_rtdata,       /* 32 GetRenderTargetData */
 dev9_frontdata,    /* 33 GetFrontBufferData */
 dev9_stretch,      /* 34 StretchRect */
 dev9_colorfill,    /* 35 ColorFill */
 dev9_offscreen,    /* 36 CreateOffscreenPlainSurface */
 dev_setrt,         /* 37 SetRenderTarget */
 dev_getrt,         /* 38 GetRenderTarget */
 dev_setds,         /* 39 SetDepthStencilSurface */
 dev_getds,         /* 40 GetDepthStencilSurface */
 dev_begin,         /* 41 BeginScene */
 dev_end,           /* 42 EndScene */
 dev_clear,         /* 43 Clear */
 dev_setxf,         /* 44 SetTransform */
 dev_getxf,         /* 45 GetTransform */
 dev_multxf,        /* 46 MultiplyTransform */
 dev_setvp,         /* 47 SetViewport */
 dev_getvp,         /* 48 GetViewport */
 dev_setmat,        /* 49 SetMaterial */
 dev_getmat,        /* 50 GetMaterial */
 dev_setlight,      /* 51 SetLight */
 dev_getlight,      /* 52 GetLight */
 dev_lighten,       /* 53 LightEnable */
 dev_getlighten,    /* 54 GetLightEnable */
 dev_setclip,       /* 55 SetClipPlane */
 dev_getclip,       /* 56 GetClipPlane */
 dev_setrs,         /* 57 SetRenderState */
 dev_getrs,         /* 58 GetRenderState */
 dev9_createsb,     /* 59 CreateStateBlock */
 dev_begin_sb,      /* 60 BeginStateBlock */
 dev9_endsb,        /* 61 EndStateBlock */
 dev_setclipstatus, /* 62 SetClipStatus */
 dev_getclipstatus, /* 63 GetClipStatus */
 dev_gettex,        /* 64 GetTexture */
 dev_settex,        /* 65 SetTexture */
 dev_gettss,        /* 66 GetTextureStageState */
 dev_settss,        /* 67 SetTextureStageState */
 dev9_getsamp,      /* 68 GetSamplerState */
 dev9_setsamp,      /* 69 SetSamplerState */
 dev_validate,      /* 70 ValidateDevice */
 dev_setpal,        /* 71 SetPaletteEntries */
 dev_getpal,        /* 72 GetPaletteEntries */
 dev_setcurpal,     /* 73 SetCurrentTexturePalette */
 dev_getcurpal,     /* 74 GetCurrentTexturePalette */
 dev9_setscissor,   /* 75 SetScissorRect */
 dev9_getscissor,   /* 76 GetScissorRect */
 dev9_setswvp,      /* 77 SetSoftwareVertexProcessing */
 dev9_getswvp,      /* 78 GetSoftwareVertexProcessing */
 dev9_setnpatch,    /* 79 SetNPatchMode */
 dev9_getnpatch,    /* 80 GetNPatchMode */
 dev_draw,          /* 81 DrawPrimitive */
 dev_drawidx,       /* 82 DrawIndexedPrimitive */
 dev_drawup,        /* 83 DrawPrimitiveUP */
 dev_drawidxup,     /* 84 DrawIndexedPrimitiveUP */
 dev_process_vertices, /* 85 ProcessVertices */
 dev9_createdecl,   /* 86 CreateVertexDeclaration */
 dev9_setdecl,      /* 87 SetVertexDeclaration */
 dev9_getdecl,      /* 88 GetVertexDeclaration */
 dev9_setfvf,       /* 89 SetFVF */
 dev9_getfvf,       /* 90 GetFVF */
 dev9_createvs,     /* 91 CreateVertexShader */
 dev9_setvs,        /* 92 SetVertexShader */
 dev9_getvs,        /* 93 GetVertexShader */
 dev_setvsc,        /* 94 SetVertexShaderConstantF */
 dev_getvsc,        /* 95 GetVertexShaderConstantF */
 dev9_setvsci,      /* 96 SetVertexShaderConstantI */
 dev9_getvsci,      /* 97 GetVertexShaderConstantI */
 dev9_setvscb,      /* 98 SetVertexShaderConstantB */
 dev9_getvscb,      /* 99 GetVertexShaderConstantB */
 dev_setstream,     /* 100 SetStreamSource */
 dev_getstream,     /* 101 GetStreamSource */
 dev9_setfreq,      /* 102 SetStreamSourceFreq */
 dev9_getfreq,      /* 103 GetStreamSourceFreq */
 dev_setindices,    /* 104 SetIndices */
 dev_getindices,    /* 105 GetIndices */
 dev9_createps,     /* 106 CreatePixelShader */
 dev9_setps,        /* 107 SetPixelShader */
 dev9_getps,        /* 108 GetPixelShader */
 dev_setpsc,        /* 109 SetPixelShaderConstantF */
 dev_getpsc,        /* 110 GetPixelShaderConstantF */
 dev9_setpsci,      /* 111 SetPixelShaderConstantI */
 dev9_getpsci,      /* 112 GetPixelShaderConstantI */
 dev9_setpscb,      /* 113 SetPixelShaderConstantB */
 dev9_getpscb,      /* 114 GetPixelShaderConstantB */
 dev_drawrectpatch, /* 115 DrawRectPatch */
 dev_drawtripatch,  /* 116 DrawTriPatch */
 dev_deletepatch,   /* 117 DeletePatch */
 dev9_createquery   /* 118 CreateQuery */
};
static DWORD WINAPI dev_release(Dev*d){ LONG r=--d->ref; int i;
  if(r>0)return (DWORD)r;
  for(i=0;i<8;i++)dev_bindtex(d,(DWORD)i,NULL);
  buf_bind((Buf*)d->streamVb,-1); buf_bind((Buf*)d->indices,-1); surf_bind(d->rt,-1); surf_bind(d->depth,-1);
  if(d->back){ gpu_drop(d->back->bits); HeapFree(GetProcessHeap(),0,d->back->bits); d->back->bits=NULL; d->back->ownBits=0; surf_release(d->back); }
  if(g_cn)gpu_bell();
  if(d->zb)HeapFree(GetProcessHeap(),0,d->zb); if(d->zbi)HeapFree(GetProcessHeap(),0,d->zbi); if(d->stb)HeapFree(GetProcessHeap(),0,d->stb);
  HeapFree(GetProcessHeap(),0,d); return 0; }
/* ---- IDirect3D9 ---- */
static LONG WINAPI d3d_regsw(void*a,void*b){(void)a;(void)b;return D3D_OK;}
static UINT WINAPI d3d_adaptercount(void*a){(void)a;return 1;}
static LONG WINAPI d3d_adapterid(void*a,UINT ad,DWORD flags,void*id){
  (void)a;(void)ad;(void)flags; if(id)z(id,1100); /* D3DADAPTER_IDENTIFIER9 */ return D3D_OK; }
static UINT WINAPI d3d_modecount(void*a,UINT ad,UINT fmt){(void)a;(void)ad;(void)fmt;return 1;}
static LONG WINAPI d3d_enummodes(void*a,UINT ad,UINT fmt,UINT mode,D3DDISPLAYMODE*m){
  (void)a;(void)ad;(void)fmt;(void)mode; if(!m)return D3DERR_INVALIDCALL;
  m->Width=640;m->Height=480;m->RefreshRate=60;m->Format=22; return D3D_OK; }
static LONG WINAPI d3d_dispmode(void*a,UINT ad,D3DDISPLAYMODE*m){
  return d3d_enummodes(a,ad,22,0,m); }
static LONG WINAPI d3d_checktype(void*a,UINT ad,UINT dev,DWORD af,DWORD bf,BOOL win){
  (void)a;(void)ad;(void)dev;(void)af;(void)bf;(void)win;return D3D_OK;}
static LONG WINAPI d3d_checkfmt(void*a,UINT ad,UINT dev,DWORD af,DWORD u,DWORD rt,DWORD cf){
  (void)a;(void)ad;(void)dev;(void)af;(void)u;(void)rt;
  if((cf>=20&&cf<=43)||(cf>=50&&cf<=65)||(cf>=70&&cf<=82)||
     cf==100||cf==101||cf==102||cf>0x20202020) return D3D_OK; /* FOURCC DXT */
  return (LONG)0x8876086A; /* D3DERR_NOTAVAILABLE */ }
static LONG WINAPI d3d_checkms(void*a,UINT ad,UINT dev,DWORD f,BOOL win,UINT ms,DWORD*quality){
  (void)a;(void)ad;(void)dev;(void)f;(void)win;(void)ms;
  if(quality)*quality=1; return D3D_OK;}
static LONG WINAPI d3d_checkconv(void*a,UINT ad,UINT dev,DWORD sf,DWORD tf){
  (void)a;(void)ad;(void)dev;(void)sf;(void)tf;return D3D_OK;}
static LONG WINAPI d3d_checkds(void*a,UINT ad,UINT dev,DWORD af,DWORD rt,DWORD ds){
  (void)a;(void)ad;(void)dev;(void)af;(void)rt;(void)ds;return D3D_OK;}
static LONG WINAPI d3d_caps(void*a,UINT ad,UINT dev,void*caps){
  (void)a;(void)ad;(void)dev; caps_fill(caps); return D3D_OK; }
static HANDLE WINAPI d3d_monitor(void*a,UINT ad){(void)a;(void)ad;return NULL;}
static LONG WINAPI d3d_createdev(D3D8*self,UINT ad,UINT devtype,HWND hwnd,
    DWORD flags,D3DPRESENT_PARAMETERS*p,Dev**out){
  (void)ad;(void)devtype;(void)flags;
  if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  Dev*d=HeapAlloc(GetProcessHeap(),8,sizeof(Dev)); if(!d)return D3DERR_INVALIDCALL;
  d->vt=dev_vt; d->ref=1; d->d3d=self; d->hwnd=hwnd; d->w=640; d->h=480; d->fmt=21;
  { int i; for(i=0;i<NXF;i++){ int j; for(j=0;j<16;j++)d->xf[i][j]=(j%5==0)?1.0f:0; } }
  d->rs[7]=1; d->rs[14]=1; d->rs[22]=3; d->rs[23]=4; /* ZENABLE/ZWRITE/CULL CCW/ZFUNC LESSEQUAL */
  d->rs[19]=2; d->rs[20]=1; d->rs[25]=8; d->rs[137]=1; /* ONE/ZERO/ALPHAFUNC ALWAYS/LIGHTING */
  d->rs[8]=3; d->rs[9]=2; d->rs[60]=~0u; d->rs[141]=1; d->rs[145]=1; d->rs[146]=2; d->rs[171]=1; d->rs[37]=d->rs[38]=0x3f800000; d->rs[154]=0x3f800000;
  { int i; for(i=0;i<8;i++){ DWORD*t=d->tss[i]; t[1]=i?1:4; t[2]=2; t[3]=1; t[4]=i?1:2; t[5]=2; t[6]=1; t[11]=(DWORD)i; t[13]=t[14]=1; t[16]=t[17]=1; t[26]=t[27]=t[28]=1; } } /* 貼圖階段的 D3D 預設值 */
  d->rs[53]=d->rs[54]=d->rs[55]=1; d->rs[56]=8; /* STENCIL fail/zfail/pass KEEP, func ALWAYS */
  d->rs[58]=0xFFFFFFFF; d->rs[59]=0xFFFFFFFF; /* STENCILMASK/WRITEMASK */
  d->rs[168]=0xF; /* COLORWRITEENABLE all channels */
  d->rs[142]=1; /* LOCALVIEWER */
  { int c,i; for(c=0;c<3;c++)for(i=0;i<256;i++)d->gamma[c][i]=(WORD)(i<<8); }
  d->curShow=-1; d->clipInter=0xFFFFFFFF;
  if(p)cp(d->pp,p,56);
  if(dev_reset(d,p)){ HeapFree(GetProcessHeap(),0,d); return D3DERR_INVALIDCALL; }
  d->g.id=gpu_newid(); gpu_all_dirty(d);
  *out=d; return D3D_OK; }
static void* d3d_vt[]={unk_qi,unk_addref,unk_release,d3d_regsw,
  d3d_adaptercount,d3d_adapterid,d3d_modecount,d3d_enummodes,d3d_dispmode,
  d3d_checktype,d3d_checkfmt,d3d_checkms,d3d_checkds,d3d_checkconv,
  d3d_caps,d3d_monitor,d3d_createdev}; /* IDirect3D9: 17 entries */

/* ---- IDirect3DDevice9Ex extra entries (119..133) ---- */
static LONG WINAPI dev9ex_ok2(Dev*d,void*a,void*b){(void)d;(void)a;(void)b;return D3D_OK;}
static LONG WINAPI dev9ex_present(Dev*d,const void*a,const void*b,HWND h,const void*c,DWORD f){
  (void)f; return dev_present(d,(const LONG*)a,(const LONG*)b,h,(const LONG*)c); }
static LONG WINAPI dev9ex_pri(Dev*d,INT*p){(void)d; if(p)*p=0; return D3D_OK;}
static LONG WINAPI dev9ex_setpri(Dev*d,INT p){(void)d;(void)p;return D3D_OK;}
static LONG WINAPI dev9ex_lat(Dev*d,UINT*p){(void)d; if(p)*p=1; return D3D_OK;}
static LONG WINAPI dev9ex_setlat(Dev*d,UINT p){(void)d;(void)p;return D3D_OK;}
static LONG WINAPI dev9ex_reset(Dev*d,D3DPRESENT_PARAMETERS*p,void*mode){
  (void)mode; return dev_reset(d,p); }
static LONG WINAPI dev9ex_dispmode(Dev*d,UINT swap,void*m,void*rot){
  LONG r=dev_dispmode(d,swap,(D3DDISPLAYMODE*)m);
  if(rot)*(DWORD*)rot=1; return r; }
static void* dev9ex_vt[134];
static void dev9ex_init_vt(void){ int i; if(dev9ex_vt[0])return;
  for(i=0;i<119;i++)dev9ex_vt[i]=dev_vt[i];
  dev9ex_vt[119]=dev9ex_ok2; /* SetConvolutionMonoKernel */
  dev9ex_vt[120]=dev9ex_ok2; /* ComposeRects (approx: no-op) */
  dev9ex_vt[121]=dev9ex_present; /* PresentEx */
  dev9ex_vt[122]=dev9ex_pri; /* GetGPUThreadPriority */
  dev9ex_vt[123]=dev9ex_setpri; /* SetGPUThreadPriority */
  dev9ex_vt[124]=dev_ok; /* WaitForVBlank */
  dev9ex_vt[125]=dev9ex_ok2; /* CheckResourceResidency */
  dev9ex_vt[126]=dev9ex_setlat; /* SetMaximumFrameLatency */
  dev9ex_vt[127]=dev9ex_lat; /* GetMaximumFrameLatency */
  dev9ex_vt[128]=dev_ok; /* CheckDeviceState */
  dev9ex_vt[129]=dev_creatert; /* CreateRenderTargetEx (extra usage arg ignored) */
  dev9ex_vt[130]=dev9_offscreen; /* CreateOffscreenPlainSurfaceEx */
  dev9ex_vt[131]=dev_createds; /* CreateDepthStencilSurfaceEx */
  dev9ex_vt[132]=dev9ex_reset; /* ResetEx */
  dev9ex_vt[133]=dev9ex_dispmode; /* GetDisplayModeEx */ }
/* ---- IDirect3D9Ex extra entries (17..21) ---- */
static UINT WINAPI d3dex_modecount(void*a,UINT ad,const void*f){
  (void)a;(void)ad;(void)f; return 1; }
static LONG WINAPI d3dex_enummodes(void*a,UINT ad,const void*f,UINT mode,void*m){
  (void)a;(void)ad;(void)f;(void)mode; if(!m)return D3DERR_INVALIDCALL;
  { DWORD*d=(DWORD*)m; d[0]=640;d[1]=480;d[2]=60;d[3]=22;d[4]=1; } return D3D_OK; }
static LONG WINAPI d3dex_dispmode(void*a,UINT ad,void*m,void*rot){
  LONG r=d3dex_enummodes(a,ad,0,0,m); if(rot)*(DWORD*)rot=1; return r; }
static LONG WINAPI d3dex_createdev(D3D8*self,UINT ad,UINT devtype,HWND hwnd,
    DWORD flags,D3DPRESENT_PARAMETERS*p,void*mode,Dev**out){
  LONG r; (void)mode; dev9ex_init_vt();
  r=d3d_createdev(self,ad,devtype,hwnd,flags,p,out);
  if(r==D3D_OK&&out&&*out)(*out)->vt=dev9ex_vt;
  return r; }
static LONG WINAPI d3dex_luid(void*a,UINT ad,void*luid){
  (void)a;(void)ad; if(luid)z(luid,8); return D3D_OK; }
static void* d3d9ex_vt[22];
static void d3d9ex_init_vt(void){ int i; if(d3d9ex_vt[0])return;
  for(i=0;i<17;i++)d3d9ex_vt[i]=d3d_vt[i];
  d3d9ex_vt[17]=d3dex_modecount; d3d9ex_vt[18]=d3dex_enummodes;
  d3d9ex_vt[19]=d3dex_dispmode; d3d9ex_vt[20]=d3dex_createdev;
  d3d9ex_vt[21]=d3dex_luid; }
LONG WINAPI Direct3DCreate9Ex(UINT sdk,void**out){
  D3D8*d; (void)sdk; if(!out)return D3DERR_INVALIDCALL; *out=NULL;
  d=HeapAlloc(GetProcessHeap(),8,sizeof(D3D8)); if(!d)return D3DERR_INVALIDCALL;
  d3d9ex_init_vt(); d->vt=d3d9ex_vt; d->ref=1; *out=d; return D3D_OK; }
void* WINAPI Direct3DCreate9(UINT sdk){
  (void)sdk; D3D8*d=HeapAlloc(GetProcessHeap(),8,sizeof(D3D8));
  if(!d)return NULL; d->vt=d3d_vt; d->ref=1; return d; }
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void*r){(void)h;(void)reason;(void)r;return 1;}
