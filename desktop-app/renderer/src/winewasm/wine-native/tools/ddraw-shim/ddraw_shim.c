/* Minimal DirectDraw shim (PE32, freestanding) for Wine-on-wasm.
 * Diablo (1996) loads ddraw.dll dynamically and only needs
 * DirectDrawCreate; Wine's ddraw pulls wined3d->opengl32 whose unix
 * side dlopen()s libGL (stub returns 0) so DllMain fails with
 * STATUS_DLL_INIT_FAILED (HANDOFF 2.118). This shim implements the
 * IDirectDraw / IDirectDrawSurface / IDirectDrawPalette subset that
 * 2D palettized games use, presenting via GDI StretchDIBits.
 * Every entry point logs to ddraw-shim.log in the current directory
 * so the next missing method is visible from a sampler run.
 * No CRT: imports are kernel32/user32/gdi32 only (see build script).
 */
typedef unsigned int DWORD; typedef unsigned short WORD; typedef unsigned char BYTE; /* PE32 上與 unsigned long 相同，寫死寬度讓宿主端測試也能編 */
typedef int LONG; typedef int BOOL; typedef void *HANDLE; typedef HANDLE HWND; typedef HANDLE HDC;
typedef long HRESULT; typedef unsigned int UINT;
#ifndef WINAPI
#define WINAPI __stdcall
#endif
#ifndef NULL
#define NULL ((void*)0)
#endif
#define DD_OK 0
#define DDERR_UNSUPPORTED ((HRESULT)0x80004001L)
#define DDERR_INVALIDPARAMS ((HRESULT)0x80070057L)
#define DDERR_SURFACELOST ((HRESULT)0x887601C2L)
#define E_NOINTERFACE_ ((HRESULT)0x80004002L)
#define DDERR_ALREADYINITIALIZED ((HRESULT)0x88760005L)
#define DDERR_NOTAOVERLAYSURFACE ((HRESULT)0x88760244L)
#define DDERR_NOTPAGELOCKED ((HRESULT)0x887602A8L)
#define DDERR_VERTICALBLANKINPROGRESS ((HRESULT)0x88760219L)
#define DDERR_OUTOFMEMORY ((HRESULT)0x8007000EL)
__declspec(dllimport) void WINAPI Sleep(DWORD);
#define DDSD_CAPS 0x1
#define DDSD_HEIGHT 0x2
#define DDSD_WIDTH 0x4
#define DDSD_PITCH 0x8
#define DDSD_BACKBUFFERCOUNT 0x20
#define DDSD_PIXELFORMAT 0x1000
#define DDSD_LPSURFACE 0x800
#define DDSCAPS_PRIMARYSURFACE 0x200
#define DDSCAPS_BACKBUFFER 0x4
#define DDSCAPS_FLIP 0x10
#define DDSCAPS_COMPLEX 0x8
#define DDSCAPS_OFFSCREENPLAIN 0x40
#define DDPF_RGB 0x40
#define DDPF_PALETTEINDEXED8 0x20
#define DDBLT_COLORFILL 0x400
#define DDBLT_WAIT 0x1000000

__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) HWND WINAPI GetForegroundWindow(void);
__declspec(dllimport) HWND WINAPI GetActiveWindow(void);
__declspec(dllimport) int WINAPI IsWindowVisible(HWND);
__declspec(dllimport) int WINAPI ClientToScreen(HWND,LONG*);
__declspec(dllimport) void* WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(void*,const char*);
__declspec(dllimport) HANDLE WINAPI GetStdHandle(DWORD);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
/* GetCurrentObject/GetPaletteEntries resolved dynamically: adding
 * them as static gdi32 imports made Diablo report ddraw.dll
 * initialization failed (diablo187/188, HANDOFF 2.140). */
typedef void* (WINAPI *PFN_GetCurrentObject)(HDC,UINT);
typedef UINT (WINAPI *PFN_GetPaletteEntries)(void*,UINT,UINT,void*);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) BOOL WINAPI SetWindowTextA(HWND,const char*);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,void*);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,UINT,DWORD);
__declspec(dllimport) HDC WINAPI CreateCompatibleDC(HDC);
__declspec(dllimport) HANDLE WINAPI CreateDIBSection(HDC,const void*,UINT,void**,HANDLE,DWORD);
__declspec(dllimport) HANDLE WINAPI SelectObject(HDC,HANDLE);
__declspec(dllimport) BOOL WINAPI DeleteDC(HDC);
__declspec(dllimport) BOOL WINAPI DeleteObject(HANDLE);
__declspec(dllimport) int WINAPI SaveDC(HDC);
__declspec(dllimport) BOOL WINAPI RestoreDC(HDC,int);
__declspec(dllimport) int WINAPI IntersectClipRect(HDC,int,int,int,int);
__declspec(dllimport) int WINAPI SetStretchBltMode(HDC,int);

/* D2D accel (HANDOFF 2.171): these were byte loops in guest x86 code;
 * Flip/Blt copy 640x480=307200 bytes through them per frame. Word-wise
 * main loop (alignment head/tail bytes) cuts guest instr ~4x. */
static void *memset_(void *d,int c,DWORD n){BYTE*p=d;DWORD v=(BYTE)c;v|=v<<8;v|=v<<16;
  while(n&&((DWORD)p&3)){*p++=(BYTE)c;n--;}
  {DWORD*q=(DWORD*)p;while(n>=4){*q++=v;n-=4;}p=(BYTE*)q;}
  while(n--)*p++=(BYTE)c;return d;}
static void *memcpy_(void *d,const void *s,DWORD n){BYTE*p=d;const BYTE*q=s;
  if(((DWORD)p&3)==((DWORD)q&3)){
    while(n&&((DWORD)p&3)){*p++=*q++;n--;}
    {DWORD*dp=(DWORD*)p;const DWORD*sq=(const DWORD*)q;
     while(n>=16){dp[0]=sq[0];dp[1]=sq[1];dp[2]=sq[2];dp[3]=sq[3];dp+=4;sq+=4;n-=16;}
     while(n>=4){*dp++=*sq++;n-=4;}p=(BYTE*)dp;q=(const BYTE*)sq;}
  }
  while(n--)*p++=*q++;return d;}
/* pattern fill (COLORFILL): pat is the pixel repeated to 4 bytes */
/* 整塊填雙字：rep stosl（翻譯器有整塊填值快速路徑） */
static void fill_dw(void*p,DWORD v,DWORD n){ __asm__ volatile("cld; rep stosl":"+D"(p),"+c"(n):"a"(v):"memory","cc"); }
static void fill_pat(BYTE*p,DWORD pat,DWORD nbytes){
  while(nbytes&&((DWORD)p&3)){*p++=(BYTE)pat;pat=(pat>>8)|(pat<<24);nbytes--;}
  fill_dw(p,pat,nbytes>>2); p+=nbytes&~3u; nbytes&=3;
  while(nbytes--){*p++=(BYTE)pat;pat=(pat>>8)|(pat<<24);} }
static DWORD strlen_(const char*s){DWORD n=0;while(s[n])n++;return n;}
static void *alloc(DWORD n){void*p=HeapAlloc(GetProcessHeap(),8,n?n:1);return p;}
static void free_(void*p){if(p)HeapFree(GetProcessHeap(),0,p);}

static char g_lastlog[96];
static void logmsg(const char *s){
  /* CreateFileA/W and OutputDebugStringA are aborting stubs in this
   * Wine build (verified diablo13-16), so no file log: keep the last
   * message and show it in the window title from present(). */
  DWORD i=0; while(s[i]&&i<sizeof(g_lastlog)-1){g_lastlog[i]=s[i];i++;}
  g_lastlog[i]=0;
#ifdef SHIM_TRACE /* 診斷版：逐筆寫到標準輸出（取樣器的 stdout 欄），出貨版不編入 */
  { static DWORD hs[128],cnt[128]; DWORD h=2166136261u,k,n=0; /* 同一訊息最多 12 次 */
    for(k=0;k<i;k++)h=(h^(BYTE)g_lastlog[k])*16777619u;
    k=h&127; if(hs[k]!=h){hs[k]=h;cnt[k]=0;} if(++cnt[k]>12)return; }
  { DWORD n=0; WriteFile(GetStdHandle((DWORD)-11),g_lastlog,i,&n,0);
    if(i&&g_lastlog[i-1]!='\n')WriteFile(GetStdHandle((DWORD)-11),"\n",1,&n,0); }
#endif
}
static void lognum(const char *pre,LONG v){
  char buf[96];int i=0;DWORD u;int neg=0;
  while(pre[i]){buf[i]=pre[i];i++;}
  if(v<0){neg=1;u=(DWORD)(-v);}else u=(DWORD)v;
  char tmp[16];int t=0;if(!u)tmp[t++]='0';
  while(u){tmp[t++]=(char)('0'+u%10);u/=10;}
  if(neg)buf[i++]='-';
  while(t)buf[i++]=tmp[--t];
  buf[i++]='\n';buf[i]=0;logmsg(buf);
}

typedef struct { LONG left,top,right,bottom; } RECT_;
typedef struct Palette {
  void **vt; LONG ref; DWORD entries[256]; /* PALETTEENTRY packed */
} Palette;
/* Diablo passes palette entries in BGR byte order (byte0=blue), opposite
 * of PALETTEENTRY (peRed,peGreen,peBlue,peFlags): verified 2026-12-18 by
 * drawing the raw entry bytes (entry 196 raw (84,104,252) is the title
 * flame (252,104,84); entry 103 raw (0,0,180) is (180,0,0)) and by a
 * known-palette 8bpp StretchDIBits probe showing Wine GDI is correct.
 * Translate at the shim boundary so internal entries stay PALETTEENTRY;
 * GetEntries swaps back, preserving the caller's round-trip bytes. */
static void pal_copy_swap(DWORD *dst,const DWORD *src,DWORD n){
  DWORD i; for(i=0;i<n;i++){ DWORD e=src[i];
    dst[i]=(e&0xFF00FF00L)|((e&0xFF)<<16)|((e>>16)&0xFF); }
}
/* Smacker (logo/intro video) passes BGR entries, but Storm's menu
 * fade SetEntries passes PALETTEENTRY order: diablo216/218 menu
 * pentagram blue / text teal with unconditional swap, while the
 * logo flame is correct only with swap. Swap only for smackw32
 * callers; internal entries stay PALETTEENTRY either way. */
static int pal_caller_is_smack(void *ret){
  void *m=GetModuleHandleA("smackw32.dll");
  return m&&(DWORD)ret>=(DWORD)m&&(DWORD)ret<(DWORD)m+0x100000;
}
static void pal_copy_maybe_swap(DWORD *dst,const DWORD *src,DWORD n,void *ret){
  if(pal_caller_is_smack(ret))pal_copy_swap(dst,src,n);
  else { DWORD i; for(i=0;i<n;i++)dst[i]=src[i]; }
}
typedef struct Surface {
  void **vt; LONG ref; DWORD w,h,pitch,bpp,caps;
  BYTE *pixels; Palette *pal; struct Surface *attached; /* back buffer */
  DWORD key_src,key_dst; int has_key_src,has_key_dst;
  HDC dc; HANDLE dib; void *dibbits; HANDLE oldobj;
  void *clipper; DWORD priority,lod,uniq;
  DWORD priv_tag[4]; void *priv_data; DWORD priv_size;
  DWORD pff,rm,gm,bm,am; /* DDPIXELFORMAT 旗標與遮罩（0＝依 bpp 預設） */
  DWORD pagelocks; int extmem; /* PageLock 次數；pixels 是呼叫端給的記憶體（SetSurfaceDesc），不可釋放 */
  void **gvt; /* IDirectDrawGammaControl 子物件：介面指標＝&gvt */
  void **tvt; /* IDirect3DTexture2 子物件：介面指標＝&tvt */
  int lockn; HDC cdc; HANDLE cdib, cold; /* cdc 非 0：pixels 就是 565 點陣區本身（GetDC 免複製） */
  DWORD pixcap; /* pixels 可寫的位元組數（不含 guard）；改尺寸時據此決定要不要重配置，放在最後不動舊欄位位置 */
  DWORD texver; /* 內容序號：全域遞增，表面被寫過就換新號。宿主貼圖快取照序號判斷要不要整張比對（raster_webgl.js texture） */
} Surface;
static DWORD g_texver_seq;
#define TEXVER_BUMP(s) do{ if(s)(s)->texver=++g_texver_seq; }while(0)
#ifndef HOST_CALL
static DWORD host_call(DWORD op,DWORD*p){ DWORD r; __asm__ volatile("int $0xfa":"=a"(r):"a"(op),"b"(p):"memory","cc"); return r; }
#define HOST_CALL(op,p) host_call(op,p)
#endif
/* ---- 宿主用顯示卡畫時的同步與直接呈現指令（版面同 raster_host.js 的 command()） ----
 * 畫面與深度平時留在顯示卡，客體記憶體是舊的：任何讀寫表面像素或深度緩衝之前要先 gpu_sync。
 * 宿主只在直接呈現模式寫 GPU_HOSTFLAG；沒寫時下面全部不敲門。 */
#define FLUSH_MAGIC 0x59415253u   /* 'SRAY' */
#define CLEAR_MAGIC 0x43415253u   /* 'SRAC' */
#define COPY_MAGIC 0x4b415253u    /* 'SRAK' */
#define PRESENT_MAGIC 0x50415253u /* 'SRAP' */
#define DISCARD_MAGIC 0x44415253u /* 'SRAD' */
#define SYNC_MAGIC 0x434e5953u    /* 'SYNC'：轉接層自報會敲門 */
#define BLIT_MAGIC 0x58415253u    /* 'SRAX'：縮放／色鍵搬移 */
#ifndef GPU_HOSTFLAG
#define GPU_HOSTFLAG (*(volatile DWORD*)0x00f011b0)
#define GPU_ANNOUNCE() (*(volatile DWORD*)0x00f011a8=SYNC_MAGIC)
#endif
#ifndef GPU_ANNOUNCE
#define GPU_ANNOUNCE() ((void)0)
#endif
static DWORD g_gp[18];
static void ring_flush(void);   /* 定義在 gpu_blit 後；直接敲門前先送出 ring 保順序 */
/* 主畫面的伽瑪表（紅綠藍各 256 個 WORD）；g_gamma_on＝0 代表原樣 */
static WORD g_gamma[768]; static int g_gamma_on;
static int gpu_on(void){ return GPU_HOSTFLAG==FLUSH_MAGIC; }
/* why＝呼叫端函式名：宿主按它統計每個同步點造成幾次讀回 */
static void gpu_flush_(const void*p,DWORD len,DWORD coloronly,const char*why){ ring_flush(); if(!gpu_on())return; g_gp[0]=(DWORD)p; g_gp[1]=len; g_gp[2]=coloronly; g_gp[3]=(DWORD)why; HOST_CALL(FLUSH_MAGIC,g_gp); }
static void gpu_sync_(Surface*s,const char*why){ if(s&&s->pixels&&s->bpp>8)gpu_flush_(s->pixels,s->pitch*s->h,1,why); }
#define gpu_sync(s) gpu_sync_((s),__func__)
#define gpu_sync_all() gpu_flush_(0,0,0,__func__)
static void gpu_discard(const void*p,DWORD len){ ring_flush(); if(!gpu_on()||!p||!len)return; g_gp[0]=(DWORD)p; g_gp[1]=len; HOST_CALL(DISCARD_MAGIC,g_gp); }
/* 回 1＝宿主清好了；0＝呼叫端自己清（清之前已同步過） */
static int gpu_clear(DWORD kind,const void*p,DWORD w,DWORD h,DWORD pitch,DWORD bpp,DWORD value,LONG x0,LONG y0,LONG x1,LONG y1){
  ring_flush();
  if(!gpu_on())return 0;
  g_gp[0]=kind; g_gp[1]=(DWORD)p; g_gp[2]=w; g_gp[3]=h; g_gp[4]=pitch; g_gp[5]=bpp; g_gp[6]=value; g_gp[7]=x0; g_gp[8]=y0; g_gp[9]=x1; g_gp[10]=y1;
  if(HOST_CALL(CLEAR_MAGIC,g_gp)==1)return 1;
  gpu_flush_(p,pitch*h,0,"clear"); return 0; }
/* 同格式表面間搬一塊矩形。回 1＝宿主在顯示卡上搬好了；0＝呼叫端用記憶體搬（兩邊都已同步） */
static int gpu_copy(Surface*src,Surface*dst,DWORD sx,DWORD sy,DWORD dx,DWORD dy,DWORD w,DWORD h){
  ring_flush();
  if(!gpu_on())return 0;
  if(src->bpp==dst->bpp&&src->bpp>8&&src->w==dst->w&&src->h==dst->h&&src->pitch==dst->pitch&&src->pixels&&dst->pixels){
    g_gp[0]=(DWORD)src->pixels; g_gp[1]=(DWORD)dst->pixels; g_gp[2]=src->w; g_gp[3]=src->h; g_gp[4]=src->pitch; g_gp[5]=src->bpp;
    g_gp[6]=sx; g_gp[7]=sy; g_gp[8]=dx; g_gp[9]=dy; g_gp[10]=w; g_gp[11]=h;
    if(HOST_CALL(COPY_MAGIC,g_gp)==1)return 1; }
  gpu_sync(src); gpu_sync(dst); return 0; }

/* 縮放或帶來源色鍵的搬移交給顯示卡。回 1＝做好了；0＝呼叫端照舊（要自己同步） */
static int gpu_blit(Surface*src,Surface*dst,DWORD sx,DWORD sy,DWORD sw,DWORD sh,DWORD dx,DWORD dy,DWORD dw,DWORD dh,int keyed){
  ring_flush();
  if(!gpu_on()||src==dst||src->bpp!=dst->bpp||(src->bpp!=16&&src->bpp!=32)||!src->pixels||!dst->pixels)return 0;
  g_gp[0]=(DWORD)src->pixels; g_gp[1]=src->w; g_gp[2]=src->h; g_gp[3]=src->pitch;
  g_gp[4]=(DWORD)dst->pixels; g_gp[5]=dst->w; g_gp[6]=dst->h; g_gp[7]=dst->pitch; g_gp[8]=src->bpp;
  g_gp[9]=sx; g_gp[10]=sy; g_gp[11]=sw; g_gp[12]=sh; g_gp[13]=dx; g_gp[14]=dy; g_gp[15]=dw; g_gp[16]=dh;
  g_gp[17]=keyed?(src->bpp==16?(src->key_src&0xFFFF):src->key_src):0xFFFFFFFFu;
  return HOST_CALL(BLIT_MAGIC,g_gp)==1; }

/* ---- 客體 ring：D3D 整批／2D blit／clear 累積多批一次敲門（v860） ----
 * 每批一次 int 0xfa 的進出翻譯模組成本約佔一幀 25%（500 批）；ring 把參數快照＋
 * 頂點/索引/矩陣複製進 arena，同步點（present/Lock/GetDC/CPU 繪圖/EndScene/滿）才 flush。
 * 貼圖與畫面內容不複製：任何可能改寫表面像素的路徑都先 flush（gpu_flush_／present／
 * gpu_clear/copy/blit/discard 直接敲門前），順序與逐批敲門相同。舊宿主不寫旗標就不啟用。 */
#define RING_MAGIC 0x47415253u   /* 'SRAG' */
#ifndef RING_HOSTFLAG
#define RING_HOSTFLAG (*(volatile DWORD*)0x00f011c0)
#endif
#define RING_ENTRIES 1024
#define RING_ENTRY_WORDS 80
#define RING_ARENA (4*1024*1024)
static DWORD *g_ring; static DWORD g_ring_n,g_ring_arena_used; static BYTE *g_ring_arena;
static int ring_on(void){ return RING_HOSTFLAG==RING_MAGIC; }
static int ring_init(void){
  if(g_ring)return 1;
  g_ring=alloc(16+RING_ENTRIES*RING_ENTRY_WORDS*4);
  g_ring_arena=alloc(RING_ARENA);
  return g_ring&&g_ring_arena; }
static void ring_flush(void){
  if(!g_ring_n)return;
  g_ring[0]=g_ring_n; g_ring[1]=g_ring_arena_used; g_ring[2]=0; g_ring[3]=0;
  HOST_CALL(RING_MAGIC,g_ring);
  g_ring_n=0; g_ring_arena_used=0; }
/* 回傳 entry 參數區（80-1 字組）；arena_need＝這批要複製進 arena 的位元組。NULL＝走原路 */
static DWORD* ring_entry(DWORD kind,DWORD arena_need){
  DWORD *e;
  if(!ring_on()||!ring_init())return NULL;
  if(g_ring_n>=RING_ENTRIES||g_ring_arena_used+arena_need>RING_ARENA){
    ring_flush();
    if(arena_need>RING_ARENA)return NULL; }
  e=g_ring+4+g_ring_n*RING_ENTRY_WORDS;
  e[0]=kind; g_ring_n++;
  return e+1; }
static BYTE* ring_arena(DWORD n){
  BYTE *p=g_ring_arena+g_ring_arena_used;
  g_ring_arena_used+=(n+15)&~15u;
  return p; }
/* 2D blit 入列（參數同 gpu_blit 的 g_gp 18 字組）。回 1＝已入列 */
static int ring_blit(Surface*src,Surface*dst,DWORD sx,DWORD sy,DWORD sw,DWORD sh,DWORD dx,DWORD dy,DWORD dw,DWORD dh,int keyed){
  DWORD *e;
  if(!gpu_on()||src==dst||src->bpp!=dst->bpp||(src->bpp!=16&&src->bpp!=32)||!src->pixels||!dst->pixels)return 0;
  e=ring_entry(2,0); if(!e)return 0;
  e[0]=(DWORD)src->pixels; e[1]=src->w; e[2]=src->h; e[3]=src->pitch;
  e[4]=(DWORD)dst->pixels; e[5]=dst->w; e[6]=dst->h; e[7]=dst->pitch; e[8]=src->bpp;
  e[9]=sx; e[10]=sy; e[11]=sw; e[12]=sh; e[13]=dx; e[14]=dy; e[15]=dw; e[16]=dh;
  e[17]=keyed?(src->bpp==16?(src->key_src&0xFFFF):src->key_src):0xFFFFFFFFu;
  return 1; }
/* clear 入列（參數同 gpu_clear 的 g_gp 11 字組）。回 1＝已入列 */
static int ring_clear(DWORD kind,const void*p,DWORD w,DWORD h,DWORD pitch,DWORD bpp,DWORD value,LONG x0,LONG y0,LONG x1,LONG y1){
  DWORD *e;
  if(!gpu_on())return 0;
  e=ring_entry(3,0); if(!e)return 0;
  e[0]=kind; e[1]=(DWORD)p; e[2]=w; e[3]=h; e[4]=pitch; e[5]=bpp; e[6]=value;
  e[7]=(DWORD)x0; e[8]=(DWORD)y0; e[9]=(DWORD)x1; e[10]=(DWORD)y1;
  return 1; }

/* ---- 16 位元表面的像素記憶體改用 565 點陣區：GetDC 直接交出裝置內容，不必整張轉換 ---- */
/* 畫面類表面像素後面多留 256 KB（有些程式會寫過頭）；貼圖不留：Diablo II 的 Direct3D 模式建上千張
 * 32x32 貼圖，每張都留的話光緩衝就把 250 MB 位址空間塞滿 */
static DWORD surf_guard(const Surface*s){ return s->caps&0x1000/*DDSCAPS_TEXTURE*/?0:262144; }
static Surface *g_lazy;
static void surf_drop_dib(Surface*s,int keep){
  if(!s->cdc)return;
  if(g_lazy==s)g_lazy=NULL;
  if(keep)gpu_sync(s);
  gpu_discard(s->pixels,s->pitch*s->h);
  if(keep){ BYTE*p=alloc(s->pitch*s->h+surf_guard(s)); memcpy_(p,s->pixels,s->pitch*s->h+surf_guard(s)); s->pixels=p; s->pixcap=s->pitch*s->h; }
  else { s->pixels=NULL; s->pixcap=0; }
  RestoreDC(s->cdc,-1); SelectObject(s->cdc,s->cold); DeleteDC(s->cdc); DeleteObject(s->cdib);
  s->cdc=NULL; s->cdib=NULL; }
static int surf_to_dib(Surface*s){
  static BYTE bmi[40+12]; DWORD*d=(DWORD*)bmi; WORD*w=(WORD*)bmi; void*bits=NULL; HDC dc; HANDLE dib;
  if(s->bpp!=16||s->extmem||s->lockn||!s->w||!s->h||s->pitch!=s->w*2)return 0; /* pitch 有填充時點陣區列寬對不上，複製會越界 */
  memset_(bmi,0,sizeof(bmi));
  d[0]=40; d[1]=s->w; d[2]=(DWORD)(-(LONG)(s->h+(surf_guard(s)+s->pitch-1)/s->pitch)); w[6]=1; w[7]=16;
  d[4]=3 /* BI_BITFIELDS */; d[10]=0xF800; d[11]=0x07E0; d[12]=0x001F;
  dc=CreateCompatibleDC(NULL); if(!dc)return 0;
  dib=CreateDIBSection(dc,bmi,0,&bits,NULL,0);
  if(!dib||!bits){ if(dib)DeleteObject(dib); DeleteDC(dc); return 0; }
  gpu_sync(s); gpu_discard(s->pixels,s->pitch*s->h);
  memcpy_(bits,s->pixels,s->pitch*s->h+surf_guard(s)); free_(s->pixels); s->pixels=bits; s->pixcap=s->pitch*s->h;
  s->cdc=dc; s->cdib=dib; s->cold=SelectObject(dc,dib);
  IntersectClipRect(dc,0,0,(int)s->w,(int)s->h); SaveDC(dc);
  return 1; }
/* GetDC 的 32 位元點陣區是照舊尺寸建的；改尺寸前先丟掉，免得 ReleaseDC 照新尺寸讀寫舊點陣區 */
static void surf_drop_dc(Surface*s){
  if(s->dc){ SelectObject(s->dc,s->cold); DeleteDC(s->dc); s->dc=NULL; }
  if(s->dib){ DeleteObject(s->dib); s->dib=NULL; }
  s->dibbits=NULL; s->oldobj=NULL; }
/* 改表面尺寸／pitch／記憶體。以前 SetSurfaceDesc 只改 w/h/pitch 不重配置：
 * 640x480x16 放大到 800x600 需要 960000 位元組，舊緩衝加 256KB guard 只有 876544，
 * 遊戲照新 pitch 寫就寫穿到相鄰的 heap（Fog 的記憶體池），幾次來回就當掉。
 * 這裡保證 pixcap >= pitch*h：容量夠就原地保留指標（遊戲可能快取了 Lock 的指標），
 * 不夠就重配置並逐列複製；呼叫端給新記憶體（ext）就換過去、舊的照 extmem 規則釋放。
 * 主表面改尺寸時，附著的後緩衝若原本同尺寸就一起改，免得遊戲照新解析度畫進舊後緩衝。 */
static HRESULT surf_resize(Surface*s,DWORD nw,DWORD nh,DWORD npitch,BYTE*ext,int has_ext){
  DWORD bytes=s->bpp/8; if(!bytes)bytes=1;
  if(!nw||!nh||nw>16384||nh>16384)return DDERR_INVALIDPARAMS;
  if(has_ext&&!ext)return DDERR_INVALIDPARAMS;
  if(npitch<nw*bytes)npitch=((nw*bytes)+3)&~3u;
  if(npitch>0x10000000u/nh)return DDERR_INVALIDPARAMS;
  { DWORD need=npitch*nh, ow=s->w, oh=s->h, opitch=s->pitch;
    Surface*att=s->attached;
    int follow=att&&att!=s&&att->w==ow&&att->h==oh&&att->bpp==s->bpp&&(nw!=ow||nh!=oh||npitch!=opitch);
    if(has_ext&&ext==s->pixels&&s->cdc)has_ext=0; /* 指標是點陣區本身：照自己的緩衝改，內容逐列保留 */
    if(s->pixcap<opitch*oh||s->pixcap>0x4000000u)s->pixcap=opitch*oh; /* 舊存檔的表面沒有 pixcap 欄位：不合理的值照舊尺寸算 */
    if(nw==ow&&nh==oh&&npitch==opitch&&!has_ext&&need<=s->pixcap)return DD_OK;
    gpu_sync(s); TEXVER_BUMP(s); gpu_discard(s->pixels,opitch*oh);
    surf_drop_dc(s);
    if(has_ext&&ext!=s->pixels){
      surf_drop_dib(s,0);
      if(!s->extmem)free_(s->pixels);
      s->pixels=ext; s->extmem=1; s->pixcap=need;
    } else {
      if(has_ext)s->pixcap=need; /* 同指標但呼叫端保證已放大到 need */
      surf_drop_dib(s,1);
      if(s->pixels&&need<=s->pixcap){
        if(npitch!=opitch){ /* pitch 變了要逐列搬，指標不變 */
          BYTE*tmp=alloc(need+surf_guard(s)); DWORD y,rows=oh<nh?oh:nh,row=opitch<npitch?opitch:npitch;
          if(!tmp)return DDERR_OUTOFMEMORY;
          memset_(tmp,0,need+surf_guard(s));
          for(y=0;y<rows;y++)memcpy_(tmp+y*npitch,s->pixels+y*opitch,row);
          memcpy_(s->pixels,tmp,need); free_(tmp);
        }
        if(has_ext)s->extmem=1;
      } else {
        BYTE*p=alloc(need+surf_guard(s)); DWORD y,rows=oh<nh?oh:nh,row=opitch<npitch?opitch:npitch;
        if(!p)return DDERR_OUTOFMEMORY;
        memset_(p,0,need+surf_guard(s));
        if(s->pixels)for(y=0;y<rows;y++)memcpy_(p+y*npitch,s->pixels+y*opitch,row);
        if(!s->extmem)free_(s->pixels);
        s->pixels=p; s->extmem=0; s->pixcap=need;
      }
    }
    s->w=nw; s->h=nh; s->pitch=npitch;
    if(follow)surf_resize(att,nw,nh,npitch,NULL,0);
    return DD_OK; } }
#include "lazy_text.inc"

typedef struct Clipper {
  void **vt; LONG ref; HWND hwnd; void *cliplist; int changed;
} Clipper;
typedef struct DD {
  void **vt; LONG ref; HWND hwnd; DWORD w,h,bpp; Surface *primary;
  DWORD pal_entries[256];
} DD;
static DD *g_dd;
/* DIAG2 temporary counters */
static DWORD dg_present,dg_blt,dg_flip,dg_lock,dg_unlock,dg_setent,dg_getdc,dg_reldc;
/* D2D command stats (HANDOFF 2.171): index 0=colorfill 1=copy 2=keyed
 * 3=flip 4=present 5=getdc-seed 6=reldc-mapback; n=calls, px=pixels */
static volatile DWORD dg_cmd_n[8],dg_cmd_px[8];
/* r743 shim stats page: host reserves 0x00f01000 (unix_host arena used,
 * like the 0x00f00000 KUSER mirror). Layout DWORDs: [0]=magic 'WST1'
 * [1]=ver [2]=present seq [4..11]=cmd_n [12..19]=cmd_px
 * [20..27]=present/blt/flip/lock/unlock/setent/getdc/reldc.
 * Mirrored on every present; zero behavior change otherwise. */
static void dg_stats_mirror(void){ volatile DWORD *p=(volatile DWORD*)0x00f01000; DWORD i;
  p[0]=0x31545357; p[1]=1; p[2]=dg_cmd_n[4]; p[3]=0;
  for(i=0;i<8;i++){ p[4+i]=dg_cmd_n[i]; p[12+i]=dg_cmd_px[i]; }
  p[20]=dg_present; p[21]=dg_blt; p[22]=dg_flip; p[23]=dg_lock;
  p[24]=dg_unlock; p[25]=dg_setent; p[26]=dg_getdc; p[27]=dg_reldc; }
static LONG dg_blt_dst[4],dg_blt_src[4],dg_lock_rc[4]; static DWORD dg_blt_flags;
static DWORD dg_hist[16]; /* DIAG7 */
static DWORD dg_creates,dg_create_info[12]; /* DIAG6 */
static DWORD dg_chrows,dg_chbytes,dg_lockcaps; /* DIAG5 */
static DWORD dg_lockdesc; /* DIAG13 */
static DWORD dg_qi[4],dg_qin,dg_enum,dg_getcaps,dg_coop,dg_mode[3],dg_createflags,dg_stub; /* DIAG16 */
static DWORD dg_lock_caller[3],dg_unlock_caller,dg_setent_caller,dg_lock_flags; /* DIAG19 */
static volatile DWORD dg_fg,dg_active,dg_vis,dg_cw,dg_ch; /* DIAG20 menu present target */
static volatile DWORD dg_px_nz,dg_pal_nz,dg_rgb_nz,dg_px239; /* DIAG21 */
static volatile DWORD dg_pal_ptr,dg_surf_ptr,dg_setent_ptr,dg_setpal_ptr,dg_createpal_ptr; /* DIAG22 */
static volatile DWORD dg_pal_nz_max,dg_setent_nz,dg_setent_nz_max; /* DIAG23 */
static volatile DWORD dg_logpal_nz,dg_logpal0,dg_logpal239; /* DIAG24 */
static volatile DWORD dg_logpal_got,dg_logpal_hp,dg_logpal_mdc,dg_logpal_pfn; /* DIAG26 */
static volatile DWORD dg_logpal_ret,dg_logpal_cnt,dg_logpal_hp2,dg_logpal_ret2; /* DIAG27 */
static volatile DWORD dg_diag_rgbnz,dg_diag_bright,dg_diag_target,dg_fb_nz; /* 2.186 class dialog palette diag */
static BYTE dg_fb_pe[256*4]; static DWORD dg_last_scan_present,dg_last_scan_target;
/* 2.186 diag dump: {magic,ptr,countPtr,entries} for SAMPLER_MEMSCAN;
 * payload = hdr16 + cache_pal + surf_pal + fb_pe + primary indices 640x480 */
static volatile DWORD dg_dump_hdr[16]; static volatile DWORD dg_dump_n;
static BYTE dg_dump[64+3*1024+640*480];
static volatile DWORD dg_scan_handle,dg_scan_found; /* DIAG28 */
static DWORD dg_scan_cached; /* last winning GDI palette handle: re-read it instead of rescanning 4096 handles every present (perf165: ddraw present ~11s of 45s guest) */
static volatile DWORD dg_expand,dg_expand_ret; /* DIAG29 */
static volatile DWORD dg_scan_score,dg_scan_cands; /* DIAG30 */
static volatile DWORD dg_scan_list[64]; static volatile DWORD dg_scan_direct[4]; /* DIAG31 */
static volatile DWORD dg_cand_stats[48]; /* DIAG32 idx,nz,bright,colorful,e0,e255 x8 */
static volatile DWORD dg_cache_max,dg_cache_samp[16]; /* DIAG33 */
static volatile DWORD dg_pal_hist[96]; static volatile DWORD dg_pal_hist_n; /* DIAG34 rgbnz,bright,max x32 */
static volatile DWORD dg_represent,dg_last_pal_max; static void *dg_last_surf; static int dg_in_present; /* palette-only fade re-present */
static DWORD dg_pal_cache[256]; static volatile DWORD dg_cache_nz,dg_cache_used; /* DIAG25 */
/* DIAG35 ring: who writes the Diablo menu top logo rect (x125-515,y0-160)?
 * type,caller,a,b,c,d,e,f,g,h x256. 1=CreateSurf(w,h,caps,bpp) 2=Blt(dst
 * l,t,r,b,flags,srcw,srch) 3=BltFast(dx,dy,srcw,srch,trans,srcl,srct)
 * 4=Lock(w,h,caps,flags) 5=Unlock(bbox l,t,r,b,chbytes,topch) 6=Flip
 * 7=GetDC 8=ReleaseDC 9=SetColorKey(flags,val,w,h) 10=present(topnz,topchk)
 * 11=ColorFill(l,t,r,b,color) 12=SetPalette 13=CreatePalette(flags) */
static volatile DWORD dg_ring[256*10]; static volatile DWORD dg_ring_n;
/* Ring export header (HANDOFF 2.182): sampler SAMPLER_MEMSCAN finds the
 * magic in guest memory and dumps the ring via these pointers, so the
 * diag ring is readable without a title/log channel. */
static volatile DWORD dg_ring_hdr[16];
static volatile BYTE dg_top[390*160]; static volatile DWORD dg_top_chk,dg_pixels_ptr;
static volatile DWORD dg_stack[32*10]; static volatile DWORD dg_stack_n;
static void stack_snap(DWORD ty){
  DWORD *slot=(DWORD*)dg_stack+(dg_stack_n&31)*10; dg_stack_n++;
  DWORD *ebp=(DWORD*)__builtin_frame_address(0); int i;
  slot[0]=ty; for(i=1;i<10;i++)slot[i]=0;
  for(i=1;i<10&&ebp;i++){
    DWORD *next=(DWORD*)ebp[0]; DWORD ret=ebp[1];
    slot[i]=ret;
    if((DWORD)next<=(DWORD)ebp||(DWORD)next>0x7f000000||((DWORD)next&3))break;
    ebp=next; } }
static void ring(DWORD ty,DWORD ca,DWORD a,DWORD b,DWORD c,DWORD d,DWORD e,DWORD f,DWORD g,DWORD h){
  if(dg_ring_hdr[0]!=0xD6314E47UL){ dg_ring_hdr[1]=(DWORD)dg_ring;
    dg_ring_hdr[2]=(DWORD)&dg_ring_n; dg_ring_hdr[3]=256; dg_ring_hdr[0]=0xD6314E47UL; }
  DWORD i=(dg_ring_n++&255)*10; dg_ring[i]=ty;dg_ring[i+1]=ca;dg_ring[i+2]=a;dg_ring[i+3]=b;
  dg_ring[i+4]=c;dg_ring[i+5]=d;dg_ring[i+6]=e;dg_ring[i+7]=f;dg_ring[i+8]=g;dg_ring[i+9]=h; }
/* Storm fills a DirectDraw palette (SetEntries nz=254, diablo194) but
 * the primary surface presented at the main menu carries a different,
 * all-zero palette (pal_nz=0), so present expanded through zeros /
 * the default GDI palette. Cache the last substantially-filled
 * palette at the shim boundary and present through it when the
 * surface palette is all zero. */
static DWORD dg_cache_rgbnz; static DWORD dg_cache_target,dg_cur_target; /* 2.267 cache fill target */
static void pal_cache_update(const DWORD *entries){
  DWORD i,c=0; for(i=0;i<256;i++) if(entries[i]&0xFFFFFF)c++; /* 2.186 rgb only */
  { DWORD rgbnz=0,bright=0,mx=0;
    for(i=0;i<256;i++){ DWORD e=entries[i]&0xFFFFFF;
      if(e)rgbnz++;
      if((e&0xFF)>=64||((e>>8)&0xFF)>=64||((e>>16)&0xFF)>=64)bright++;
      if((e&0xFF)>mx)mx=e&0xFF;
      if(((e>>8)&0xFF)>mx)mx=(e>>8)&0xFF;
      if(((e>>16)&0xFF)>mx)mx=(e>>16)&0xFF; }
    if(dg_pal_hist_n<32){ DWORD *h=(DWORD*)dg_pal_hist+dg_pal_hist_n*3;
      h[0]=rgbnz;h[1]=bright;h[2]=mx;dg_pal_hist_n++; } }
  { DWORD rgbnz=0,bright=0,mx=0;
    for(i=0;i<256;i++){ DWORD e=entries[i]&0xFFFFFF;
      if(e)rgbnz++;
      if((e&0xFF)>=64||((e>>8)&0xFF)>=64||((e>>16)&0xFF)>=64)bright++;
      if((e&0xFF)>mx)mx=e&0xFF;
      if(((e>>8)&0xFF)>mx)mx=(e>>8)&0xFF;
      if(((e>>16)&0xFF)>mx)mx=(e>>16)&0xFF; }
    /* 2.186: only a full, bright palette may replace the cache, and
     * never with a less-filled one (fade-to-black / flags-only
     * SetEntries after the menu destroyed the class-dialog palette) */
    if(rgbnz>=200&&bright>=16&&(rgbnz>dg_cache_rgbnz||
        (rgbnz==dg_cache_rgbnz&&mx>=dg_cache_max))){
      for(i=0;i<256;i++)dg_pal_cache[i]=entries[i];
      dg_cache_nz=rgbnz; dg_cache_rgbnz=rgbnz; dg_cache_max=mx; dg_cache_target=dg_cur_target;
      for(i=0;i<16;i++)dg_cache_samp[i]=entries[i*16]; } }
}

/* Surface palette selection: at the Diablo main menu the primary
 * surface carries an all-zero palette object while the filled
 * palette lives in g_dd->pal_entries (CreatePalette/SetEntries
 * mirror there; diablo186-dd dump nz=254, present pal_nz=0).
 * Prefer a non-zero surface palette, else the DD-level entries. */
static DWORD *pal_select(Surface *s){
  if(s->pal){ DWORD i; for(i=0;i<256;i++) if(s->pal->entries[i]) return s->pal->entries; }
  return g_dd->pal_entries;
}
/* 8bpp->32bpp expand through lut[256] (lut[0] must be 0). Menu frames
 * are ~80% index 0, so skip all-zero DWORDs (4 px) after clearing the
 * row: perf165 ddraw present loops were ~19s of a 56s Diablo run. */
static void expand8(DWORD *rgb,Surface *s,const DWORD *lut){
  DWORD x,y;
  for(y=0;y<s->h;y++){ DWORD sy=y; DWORD *dst=rgb+y*s->w;
    if((y&1)&&y>0){ DWORD xx; int any=0; const DWORD*rw=(const DWORD*)(s->pixels+y*s->pitch);
      for(xx=0;xx<s->w/4;xx++) if(rw[xx]){any=1;break;}
      if(!any)sy=y-1; }
    { BYTE *src=s->pixels+sy*s->pitch; DWORD w4=s->w&~3u;
      memset_(dst,0,s->w*4);
      for(x=0;x<w4;x+=4){ DWORD v=*(DWORD*)(src+x);
        if(!v)continue;
        dst[x]=lut[v&0xFF]; dst[x+1]=lut[(v>>8)&0xFF];
        dst[x+2]=lut[(v>>16)&0xFF]; dst[x+3]=lut[v>>24]; }
      for(;x<s->w;x++)dst[x]=lut[src[x]]; } }
}
/* §2.180 modal re-present timer: a modal dialog loop (Storm SDlg) paints
 * the primary surface after the last Blt/Flip/palette-fade present, then
 * only PeekMessage-polls -- nothing presents the finished paint, so the
 * screen stays at the mid-paint frame (Diablo menu noise, HANDOFF 2.179;
 * host surface re-flush proved the win32u surface itself holds the noise).
 * Real fullscreen DirectDraw scans out the primary continuously, so a
 * late paint would simply appear. Emulate that: a 250ms WM_TIMER on the
 * present target re-presents iff the primary pixels changed since the
 * last present (sampled FNV hash). SetTimer resolved dynamically, like
 * the gdi palette helpers, to keep the static import surface unchanged. */
static volatile DWORD dg_present_hash,dg_timer_n,dg_timer_represent;
static HWND dg_timer_hwnd;
static void present(Surface *s);
static DWORD surf_hash(Surface *s){
  DWORD h=0x811c9dc5u,y; DWORD rowbytes=s->w*(s->bpp==8?1:4);
  for(y=0;y<s->h;y++){ const DWORD *row=(const DWORD*)(s->pixels+y*s->pitch); DWORD x,n=rowbytes/4;
    for(x=0;x<n;x+=4){ h^=row[x]; h*=0x01000193u; } }
  return h;
}
typedef UINT (WINAPI *PFN_SetTimer)(HWND,UINT,UINT,void*);
typedef BOOL (WINAPI *PFN_InvalidateRect)(HWND,const void*,BOOL);
static void WINAPI present_timer(HWND hwnd,UINT msg,UINT id,DWORD tick){
  (void)msg;(void)id;(void)tick; dg_timer_n++;
  int represented=0;
  if(dg_last_surf&&!dg_in_present&&surf_hash((Surface*)dg_last_surf)!=dg_present_hash){
    dg_timer_represent++; present((Surface*)dg_last_surf); represented=1; }
  /* The palette-fade re-present StretchDIBits the primary over the modal
   * dialog's own GDI paint (menu text/background), and WM_PAINT was
   * already validated, so nothing repaints it (HANDOFF 2.179/2.180).
   * Invalidate the present target on the timer tick so dialog paint
   * runs after present and stays; hash-gated present above will not
   * overwrite it again unless the primary really changes. Only when
   * the target is not the cooperative window (in-game present target
   * is the game window itself; invalidating it would fight the game). */
  /* HANDOFF 2.224: invalidate only after an actual re-present. Invalidating
   * every 250ms tick keeps WM_PAINT permanently queued, so the Storm modal
   * loop's PeekMessage never returns FALSE and its SDlg timer check (only
   * in the no-message branch) starves: menu WM_TIMER id1/id2 never fire,
   * the banner logobuf background is never composited (banner noise).
   * Real fullscreen DirectDraw generates no such paint stream. */
  if(represented&&g_dd&&hwnd&&hwnd!=g_dd->hwnd){
    void *u32=GetModuleHandleA("user32.dll");
    PFN_InvalidateRect pIR=u32?(PFN_InvalidateRect)GetProcAddress(u32,"InvalidateRect"):0;
    if(pIR)pIR(hwnd,NULL,0);
  }
}
static void ensure_present_timer(HWND target){
  if(!target||dg_timer_hwnd==target)return;
  { void *u32=GetModuleHandleA("user32.dll");
    PFN_SetTimer pST=u32?(PFN_SetTimer)GetProcAddress(u32,"SetTimer"):0;
    if(pST&&pST(target,0xDDA0,250,(void*)present_timer))dg_timer_hwnd=target; }
}
/* 宿主在 0x00f011b4 寫魔數時，565 整面展開交給 ../raster_host.js（優化項目 draw.present565）；回 0＝宿主不做，照原迴圈。 */
static int present565_host(DWORD *rgb, Surface *s){
  volatile DWORD q[5]; DWORD r;
  if(*(volatile DWORD*)0x00f011b4!=0x45415253u)return 0;
  q[0]=(DWORD)s->pixels; q[1]=s->pitch; q[2]=(DWORD)rgb; q[3]=s->w; q[4]=s->h;
  __asm__ volatile("int $0xfa":"=a"(r):"a"(0x45415253u),"b"((DWORD)q):"memory","cc");
  return r==1; }
/* ---- present: blit an 8bpp (or 32bpp) surface to the window ---- */
/* 全螢幕模式下遊戲自己跳出對話框（Storm 的標題、選單）：真的 Windows 這時整個螢幕就是遊戲設的模式，主視窗也是那個大小。
 * 這裡的虛擬螢幕固定 1024x768，主視窗維持原大小的話，對話框只蓋住左上角，旁邊露出放大過的上一個畫面，滑鼠座標也對不上。
 * 只在真的有對話框時縮一次，沒有對話框的全螢幕遊戲不受影響。 */
static void fit_main_to_mode(DD*d){
  typedef int (WINAPI *PFN_SWP)(HWND,HWND,int,int,int,int,UINT);
  static HWND done; void *u; PFN_SWP swp; RECT_ rc;
  if(!d->hwnd||done==d->hwnd||(dg_coop&0x11)!=0x11||!d->w||!d->h)return;
  done=d->hwnd; rc.left=rc.top=rc.right=rc.bottom=0; GetClientRect(d->hwnd,&rc);
  if(rc.right-rc.left<=(LONG)d->w&&rc.bottom-rc.top<=(LONG)d->h)return;
  u=GetModuleHandleA("user32.dll"); swp=u?(PFN_SWP)GetProcAddress(u,"SetWindowPos"):0;
  if(swp)swp(d->hwnd,0,0,0,(int)d->w,(int)d->h,0x0014); /* NOZORDER|NOACTIVATE */
}

/* 全螢幕獨占時切換模式，真的 Windows 會把視窗撐到整個螢幕；視窗比模式小就會把畫面縮小（Diablo II 選單 800x600 擠進 640x480，字缺筆畫）。
 * 只撐大比模式小的視窗；撐過的視窗之後跟著模式走，回到 640x480 時一起縮回。本來就比模式大的視窗維持放大顯示。
 * 上次切換之後大小變過的視窗（使用者拉過，或程式自己改過）不再動它。 */
static void grow_main_to_mode(DD*d){
  typedef int (WINAPI *PFN_SWP)(HWND,HWND,int,int,int,int,UINT);
  static HWND seen,grown; static LONG cw,ch; void *u; PFN_SWP swp; RECT_ rc; LONG w,h;
  if(!d->hwnd||(dg_coop&0x11)!=0x11||!d->w||!d->h)return;
  rc.left=rc.top=rc.right=rc.bottom=0; if(!GetClientRect(d->hwnd,&rc))return;
  w=rc.right-rc.left; h=rc.bottom-rc.top;
  if(seen==d->hwnd&&(w!=cw||h!=ch))return;
  seen=d->hwnd; cw=w; ch=h;
  if(grown!=d->hwnd&&w>=(LONG)d->w&&h>=(LONG)d->h)return;
  u=GetModuleHandleA("user32.dll"); swp=u?(PFN_SWP)GetProcAddress(u,"SetWindowPos"):0;
  if(swp&&swp(d->hwnd,0,0,0,(int)d->w,(int)d->h,0x0014)){ grown=d->hwnd; /* NOZORDER|NOACTIVATE */
    if(GetClientRect(d->hwnd,&rc)){ cw=rc.right-rc.left; ch=rc.bottom-rc.top; } }
}

static void present(Surface *s){
  ring_flush();
  if(!g_dd||!g_dd->hwnd||!s||!s->pixels||dg_in_present)return;
  dg_in_present=1;
  /* BITMAPINFOHEADER(40) + 256 RGBQUAD */
  static BYTE bmi[40+256*4];
  memset_(bmi,0,sizeof(bmi));
  DWORD *d=(DWORD*)bmi; WORD *w=(WORD*)bmi;
  d[0]=40; d[1]=s->w; d[2]=(DWORD)(-(LONG)s->h); w[6]=1; w[7]=(WORD)s->bpp;
  if(s->bpp==8){
    DWORD *pal=pal_select(s);
    int i; for(i=0;i<256;i++){
      BYTE *q=bmi+40+i*4; DWORD e=pal[i];
      q[0]=(BYTE)(e>>16); q[1]=(BYTE)(e>>8); q[2]=(BYTE)e; q[3]=0;
    }
  }
  /* Diablo title/main-menu dialogs hide the cooperative-level main
   * window (IsWindowVisible=0, HANDOFF 2.139) while the modal dialog
   * (640x482) is foreground; presenting to the hidden main window is
   * clipped to black. Fullscreen DirectDraw would flip regardless of
   * which HWND is visible, so present to the visible foreground
   * window when the main window is hidden. */
  HWND target=g_dd->hwnd;
  /* §2.183: main stays WS_VISIBLE+topmost (style 0x9c000000) over the
   * modal dialog, so the old hidden-main test never switched target
   * and dialog paint was clipped under main (dialog surface bits
   * all-zero, menu noise = primary garbage bottom half). Fullscreen
   * DirectDraw flips to the screen regardless: present to the visible
   * foreground window whenever it is not the cooperative window. */
  { HWND fg=GetForegroundWindow();
    if(fg&&fg!=target&&IsWindowVisible(fg)){ fit_main_to_mode(g_dd); target=fg; } }
  RECT_ rc; rc.left=rc.top=rc.right=rc.bottom=0;
  GetClientRect(target,&rc);
  int cw=(int)(rc.right-rc.left), ch=(int)(rc.bottom-rc.top);
  if(cw<=0)cw=(int)s->w; if(ch<=0)ch=(int)s->h;
  dg_cur_target=(DWORD)target; dg_fg=(DWORD)GetForegroundWindow(); dg_active=(DWORD)GetActiveWindow(); dg_vis=(DWORD)IsWindowVisible(g_dd->hwnd); dg_cw=(DWORD)cw; dg_ch=(DWORD)ch;
  if(dg_cmd_n[4]%120==119){ /* D2D cmd stats export (2.172) */
    char buf[96]; int bi=0; DWORD ci;
    const char *tags="cf cp ky fl pr gd rd";
    buf[bi++]='c';buf[bi++]='m';buf[bi++]='d';
    for(ci=0;ci<7;ci++){ DWORD v=dg_cmd_n[ci]; char tmp[12]; int tn=0;
      buf[bi++]=' '; buf[bi++]=tags[ci*3]; buf[bi++]=tags[ci*3+1]; buf[bi++]='=';
      if(!v)tmp[tn++]='0'; while(v){tmp[tn++]=(char)('0'+v%10);v/=10;}
      while(tn&&bi<90)buf[bi++]=tmp[--tn]; }
    buf[bi]=0; logmsg(buf); }
  { static char last_title[96]; DWORD ti=0; int same=1; /* 2.250 */
    while(g_lastlog[ti]||last_title[ti]){ if(g_lastlog[ti]!=last_title[ti]){same=0;break;} ti++; }
    if(!same){ SetWindowTextA(g_dd->hwnd,g_lastlog);
      for(ti=0;ti<sizeof(last_title);ti++)last_title[ti]=g_lastlog[ti]; } }
  /* §2.183 A/B: dialog surface bits stay all-zero while present runs
   * (SAMPLER_SURFSCAN 640x512 hdr-4 bits nz=0 at 17s) -- StretchDIBits
   * is clipped away, i.e. the dialog visible region is empty (covered
   * in z-order or not really shown). Fullscreen DirectDraw owns the
   * screen, so raise the present target topmost+shown once per hwnd. */
  { static HWND raised[8]; static int raised_n; int ri,seen=0;
    for(ri=0;ri<raised_n;ri++) if(raised[ri]==target)seen=1;
    if(!seen&&raised_n<8&&target!=g_dd->hwnd){ void *u32=GetModuleHandleA("user32.dll");
      typedef int (WINAPI *PFN_SetWindowPos)(HWND,HWND,int,int,int,int,UINT);
      PFN_SetWindowPos pSWP=u32?(PFN_SetWindowPos)GetProcAddress(u32,"SetWindowPos"):0;
      if(pSWP&&pSWP(target,(HWND)-1,0,0,0,0,0x0001|0x0002|0x0010|0x0040))raised[raised_n++]=target; } }
  if(s->bpp>8&&gpu_on()){ /* 宿主直接把顯示卡畫面貼到視窗位置；回 0＝它已把畫面讀回，照原路呈現 */
    LONG pt[2]={0,0}; ClientToScreen(target,pt);
    g_gp[0]=(DWORD)s->pixels; g_gp[1]=s->w; g_gp[2]=s->h; g_gp[3]=s->pitch; g_gp[4]=s->bpp; g_gp[5]=pt[0]; g_gp[6]=pt[1]; g_gp[7]=cw; g_gp[8]=ch; g_gp[9]=(DWORD)target; g_gp[10]=g_gamma_on?(DWORD)g_gamma:0;
    if(HOST_CALL(PRESENT_MAGIC,g_gp)==1){ dg_in_present=0; return; } }
  HDC dc=GetDC(target);
  if(dc){ SetStretchBltMode(dc,3); /* COLORONCOLOR */
    /* Expand 8bpp to 32bpp ourselves so palette byte order is under
     * shim control (title flame red, diablo78).
     * Storm SVid video blitter is interlaced by design (HANDOFF
     * 2.133): generated row code writes 2 dst bytes per src byte
     * (320->640) and the row continuation advances edi by an extra
     * 2*(dstWidth-srcWidth)=640, i.e. total stride 1280 = 2*pitch,
     * so only even surface rows are written and odd rows stay zero.
     * Present therefore duplicates an even row into the following
     * all-zero odd row (vertical 2x, 640x312 for logo.smk). Rows
     * with real odd-row content (full-frame blits) are untouched. */
    static DWORD *rgb; static DWORD rgb_cap;
    if(rgb_cap<s->w*s->h){ if(rgb)free_(rgb); rgb_cap=s->w*s->h; rgb=alloc(rgb_cap*4); }
    { DWORD *pal=pal_select(s); DWORD x,y; static DWORD lut[256];
      /* 2.250: mirror the pal_nz test below; when the 8bpp direct
       * StretchDIBits path will run, rgb is never read, so skip the
       * 640x480 guest expand8 entirely. */
      int skip_expand=0;
      if(s->bpp==8&&s->pitch==s->w){ DWORD i,rgbnz=0,bright=0;
        for(i=0;i<256;i++){ DWORD e=pal[i]&0xFFFFFF;
          if(e)rgbnz++;
          if((e&0xFF)>=64||((e>>8)&0xFF)>=64||((e>>16)&0xFF)>=64)bright=1; }
        if(rgbnz>=200||bright)skip_expand=1; }
      if(s->bpp==8&&!skip_expand){ int i; for(i=0;i<256;i++){ DWORD e=pal[i];
        lut[i]=((e&0xFF)<<16)|(((e>>8)&0xFF)<<8)|((e>>16)&0xFF); } }
      if(s->bpp==8&&!skip_expand){ lut[0]=0; expand8(rgb,s,lut); }
      else if(!(s->bpp==16&&present565_host(rgb,s)))for(y=0;y<s->h;y++){ DWORD *dst=rgb+y*s->w;
        if(s->bpp==32){ DWORD *src=(DWORD*)(s->pixels+y*s->pitch);
          for(x=0;x<s->w;x++)dst[x]=src[x];
        } else if(s->bpp==16){ const WORD *src=(const WORD*)(s->pixels+y*s->pitch); /* 565 */
          for(x=0;x<s->w;x++){ DWORD v=src[x];
            dst[x]=((v&0xF800)<<8)|((v&0xE000)<<3)|((v&0x07E0)<<5)|((v&0x0600)>>1)
                  |((v&0x001F)<<3)|((v&0x001C)>>2); }
        } else for(x=0;x<s->w;x++)dst[x]=0;
        } }
    dg_cmd_n[4]++; dg_cmd_px[4]+=s->w*s->h; dg_stats_mirror(); /* r743 */
    { DWORD i,n1=0,n2=0; DWORD *pal=pal_select(s);
      /* D2D 2.172: diag scan early-exits once >1000 nonzero bytes
       * (only consumer is dg_last_surf selection below); the old
       * full w*h word scan + rgb/239 scans were guest loops every
       * present. dg_px_nz is now capped, dg_rgb_nz/dg_px239 stale. */
      { DWORD nw=(s->w*s->h)/4; const DWORD*pxw=(const DWORD*)s->pixels;
        for(i=0;i<nw&&n1<=1000;i++){ if(pxw[i])n1+=4; } }
      for(i=0;i<256;i++) if(pal[i])n2++;
      dg_pal_ptr=(DWORD)(s->pal?s->pal->entries:g_dd->pal_entries); dg_surf_ptr=(DWORD)s; dg_px_nz=n1; if(n1>1000){ DWORD i,mx=0; dg_last_surf=s;
        for(i=0;i<256;i++){ DWORD e=pal[i];
          if((e&0xFF)>mx)mx=e&0xFF;
          if(((e>>8)&0xFF)>mx)mx=(e>>8)&0xFF;
          if(((e>>16)&0xFF)>mx)mx=(e>>16)&0xFF; }
        dg_last_pal_max=mx; } dg_pal_nz=n2; if(n2>dg_pal_nz_max)dg_pal_nz_max=n2; }
    { /* Main-menu stage: Storm drives the palette through GDI
       * (SDrawUpdatePalette -> SetPaletteEntries/SelectPalette/
       * RealizePalette on this same DC) and the DirectDraw palette
       * entries are all zero (HANDOFF 2.139: px_nz=305943,
       * pal_nz=0, rgb_nz=0). Expanding through the zero palette
       * presents black. When the ddraw palette is all zero, present
       * the 8bpp indices with DIB_PAL_COLORS so GDI maps them
       * through the realized logical palette, as a palettized
       * display would. */
      DWORD *pal=pal_select(s); DWORD i; int pal_nz=0;
      /* ddraw-side entries at the menu are a faded-to-black palette
       * (nz but max component tiny, diablo195/196 black); the real
       * menu palette is Storm's GDI logical palette. Treat a palette
       * with no bright entry the same as all-zero. */
      { DWORD rgbnz=0,bright=0;
        for(i=0;i<256;i++){ DWORD e=pal[i]&0xFFFFFF;
          if(e)rgbnz++;
          if((e&0xFF)>=64||((e>>8)&0xFF)>=64||((e>>16)&0xFF)>=64){pal_nz=1;bright++;} }
        dg_diag_rgbnz=rgbnz; dg_diag_bright=bright;
        /* Diablo fades the menu in by palette only (diablo209
         * hist25: rgbnz=253,max=51 at sampler end); a complete
         * but dim palette is the correct current frame, not a
         * reason to scan GDI handles (red ramp 0x3c). */
        if(rgbnz>=200)pal_nz=1; }
      if(s->bpp==8&&!pal_nz){
        /* Storm selected its logical palette into the cooperative
         * main window DC (SDrawUpdatePalette), not into this
         * foreground dialog DC, so DIB_PAL_COLORS here maps through
         * the default palette (white background, HANDOFF 2.140).
         * Read the logical palette entries from the main DC and
         * expand indices ourselves. PALETTEENTRY = R,G,B,flags. */
        static BYTE pe[256*4]; DWORD nz=0,x,y; int got=0; dg_fb_nz=0; dg_diag_target=(DWORD)target;
        { void *gdi=GetModuleHandleA("gdi32.dll");
          PFN_GetCurrentObject pGCO=gdi?(PFN_GetCurrentObject)GetProcAddress(gdi,"GetCurrentObject"):0;
          PFN_GetPaletteEntries pGPE=gdi?(PFN_GetPaletteEntries)GetProcAddress(gdi,"GetPaletteEntries"):0;
          /* diablo197: main-DC palette handle exists but
           * GetPaletteEntries(hp,0,256) did not return 256, so the
           * DIB_PAL_COLORS fallback presented the menu on white.
           * Query the entry count first, accept a partial palette,
           * and try the foreground dialog DC as well as the main
           * cooperative window DC. Record raw returns (DIAG27). */
          HDC dcs[2]; HWND wins[2]; int k;
          dcs[0]=dc; wins[0]=target;
          dcs[1]=GetDC(g_dd->hwnd); wins[1]=g_dd->hwnd;
          dg_logpal_pfn=(DWORD)pGCO; dg_logpal_got=pGPE?(DWORD)pGPE:0;
          dg_logpal_mdc=(DWORD)dcs[1];
          for(k=0;k<2&&!got;k++){
            void *hp=(pGCO&&dcs[k])?pGCO(dcs[k],5):0; /* OBJ_PAL */
            UINT cnt=0,ret=0;
            if(k==0)dg_logpal_hp2=(DWORD)hp; else dg_logpal_hp=(DWORD)hp;
            if(hp&&pGPE){
              cnt=pGPE(hp,0,0,0);
              memset_(pe,0,sizeof(pe));
              ret=pGPE(hp,0,256,pe);
              if(!ret&&cnt&&cnt<256)ret=pGPE(hp,0,cnt,pe);
              if(k==0){dg_logpal_cnt=cnt;dg_logpal_ret=ret;}
              else dg_logpal_ret2=ret;
              if(ret){ DWORD j,n2=0;
                for(j=0;j<256;j++) if(pe[j*4]||pe[j*4+1]||pe[j*4+2])n2++;
                if(n2>=16&&n2>dg_fb_nz){memcpy_(dg_fb_pe,pe,sizeof(pe));dg_fb_nz=n2;}
                if(ret>=200&&n2>=200){got=1;dg_logpal_got=0x600d+k;} /* 2.186 */ }
            }
          }
          if(dcs[1])ReleaseDC(wins[1],dcs[1]);
          /* Storm selects its 256-entry logical palette into a
           * GetDC window DC and releases it; Wine resets the DC on
           * release, so at present time both DCs report the default
           * 20-entry palette (diablo201: cnt=20, hp=0x188002f) while
           * Storm's palette object (0x4080061, diablo175 calls)
           * still exists in the GDI handle table. Scan handle
           * indices for a 256-entry palette with a black entry 0
           * and bright entries, and expand through it. Invalid
           * handles simply return 0 from GetPaletteEntries. */
          if(!got&&pGPE&&dg_scan_cached&&pGPE((void*)dg_scan_cached,0,0,0)==256){
            static BYTE cand[256*4];
            if(pGPE((void*)dg_scan_cached,0,256,cand)==256){
              DWORD j,n2=0,bright=0,multi=0;
              for(j=0;j<256;j++){ BYTE r=cand[j*4],g=cand[j*4+1],b=cand[j*4+2];
                BYTE mx=r>g?(r>b?r:b):(g>b?g:b);
                if(r||g||b)n2++;
                if(mx>=64)bright++;
                if((r>=32)+(g>=32)+(b>=32)>=2)multi++; }
              if(!cand[0]&&!cand[1]&&!cand[2]&&n2>=200&&bright>=16&&multi>=32){
                memcpy_(pe,cand,sizeof(cand)); got=1; dg_logpal_got=0x5ca1;
                dg_scan_handle=dg_scan_cached; dg_logpal_nz=n2; }
              else dg_scan_cached=0;
            } else dg_scan_cached=0;
          }
          if(!got&&pGPE&&(dg_present-dg_last_scan_present>=30||dg_last_scan_target!=(DWORD)target)){ DWORD idx; static BYTE best[256*4];
            dg_last_scan_present=dg_present; dg_last_scan_target=(DWORD)target; /* 2.186 throttle 4096-handle scan */
            DWORD bestscore=0,cands=0;
            /* Several 256-entry palettes exist (diablo203 first hit
             * idx 0x3c was a red-only fade palette, menu presented
             * red-on-red). Score every candidate: Storm's menu
             * palette is full-color (nz 255, entry0 black, entry255
             * white, diablo175 source buffer), so prefer colorful
             * + bright + filled. */
            { DWORD li=0;
              dg_scan_direct[0]=pGPE((void*)0x4080061,0,0,0);
              dg_scan_direct[1]=pGPE((void*)0x61,0,0,0);
              dg_scan_direct[2]=pGPE((void*)0x188002f,0,0,0);
              dg_scan_direct[3]=pGPE((void*)0x2f,0,0,0);
              for(idx=1;idx<4096&&li<32;idx++){
                UINT c=pGPE((void*)idx,0,0,0);
                if(c){ dg_scan_list[li*2]=idx; dg_scan_list[li*2+1]=c; li++; } }
            }
            for(idx=1;idx<4096;idx++){
              UINT c=pGPE((void*)idx,0,0,0);
              static BYTE cand[256*4];
              if(c!=256)continue;
              memset_(cand,0,sizeof(cand));
              if(pGPE((void*)idx,0,256,cand)!=256)continue;
              { DWORD j,n2=0,bright=0,colorful=0,score;
                for(j=0;j<256;j++){ BYTE r=cand[j*4],g=cand[j*4+1],b=cand[j*4+2];
                  BYTE mx=r>g?(r>b?r:b):(g>b?g:b), mn=r<g?(r<b?r:b):(g<b?g:b);
                  if(r||g||b)n2++;
                  if(mx>=64)bright++;
                  if(mx-mn>16)colorful++; }
                { static DWORD cs_n; if(cs_n<8){ DWORD *cs=(DWORD*)dg_cand_stats+cs_n*6;
                    cs[0]=idx;cs[1]=n2;cs[2]=bright;cs[3]=colorful;
                    cs[4]=*(DWORD*)cand;cs[5]=*(DWORD*)(cand+255*4);cs_n++; } }
                ring(21,0,idx,n2,bright,colorful,*(DWORD*)cand,*(DWORD*)(cand+255*4),dg_present,0); /* 2.186 */
                if(cand[0]||cand[1]||cand[2])continue; /* entry0 black */
                if(n2<200||bright<16)continue;
                { DWORD j,multi=0;
                  for(j=0;j<256;j++){ int ch=(cand[j*4]>=32)+(cand[j*4+1]>=32)+(cand[j*4+2]>=32);
                    if(ch>=2)multi++; }
                  if(multi<32)continue; /* single-channel fade ramp */ }
                cands++;
                score=colorful*4+bright*2+n2;
                if(score>bestscore){ bestscore=score;
                  memcpy_(best,cand,sizeof(best));
                  dg_scan_handle=idx; dg_scan_score=score;
                  dg_logpal_nz=n2; } }
            }
            dg_scan_cands=cands; dg_scan_found=cands;
            if(bestscore){ memcpy_(pe,best,sizeof(pe)); got=1;
              dg_logpal_got=0x5ca0; dg_scan_cached=dg_scan_handle; }
          } }
        if(!got&&dg_fb_nz&&dg_cache_nz<200){memcpy_(pe,dg_fb_pe,sizeof(pe));got=1;dg_logpal_got=0xfb00;} /* 2.186 */
        if(got&&dg_logpal_got!=0xfb00){ DWORD tmp[256]; DWORD j;
          for(j=0;j<256;j++)tmp[j]=(DWORD)pe[j*4+2]|((DWORD)pe[j*4+1]<<8)|((DWORD)pe[j*4]<<16);
          pal_cache_update(tmp); } /* 2.186 */
        if(got){ for(i=0;i<256;i++) if(pe[i*4]||pe[i*4+1]||pe[i*4+2])nz++;
          dg_logpal_nz=nz; dg_logpal0=*(DWORD*)pe; dg_logpal239=*(DWORD*)(pe+239*4); }
        if(!got&&dg_cache_nz>=200&&dg_cache_target==(DWORD)target){ /* 2.186 nz fill test; 2.267 same-target only: title dialog start (ddraw pal all zero, fade not yet set) fell back to the logo/Smacker blue palette cached under the main window, presenting title indices blue for ~4 presents. A palette cached under another target is stale for this surface; present the zero palette (fade-from-black) instead. */
          dg_cache_used++;
          { static DWORD lut2[256]; DWORD i2;
            for(i2=0;i2<256;i2++){ DWORD e=dg_pal_cache[i2];
              lut2[i2]=((e&0xFF)<<16)|(((e>>8)&0xFF)<<8)|((e>>16)&0xFF); }
            lut2[0]=0; expand8(rgb,s,lut2); }
          { static BYTE bmi32[40]; DWORD *d32=(DWORD*)bmi32; WORD *w32=(WORD*)bmi32;
            memset_(bmi32,0,40); d32[0]=40; d32[1]=s->w; d32[2]=(DWORD)(-(LONG)s->h);
            w32[6]=1; w32[7]=32;
            StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,rgb,bmi32,0,0x00CC0020L); }
        } else if(got&&nz){
          dg_expand++;
          { static DWORD lut2[256]; DWORD i2;
            for(i2=0;i2<256;i2++)
              lut2[i2]=((DWORD)pe[i2*4+2]<<16)|((DWORD)pe[i2*4+1]<<8)|pe[i2*4]; /* Storm logical palette bytes are B,G,R (Diablo BGR, diablo216 blue pentagram) */
            lut2[0]=0; expand8(rgb,s,lut2); }
          { static BYTE bmi32[40]; DWORD *d32=(DWORD*)bmi32; WORD *w32=(WORD*)bmi32;
            memset_(bmi32,0,40); d32[0]=40; d32[1]=s->w; d32[2]=(DWORD)(-(LONG)s->h);
            w32[6]=1; w32[7]=32;
            dg_expand_ret=(DWORD)StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,rgb,bmi32,0,0x00CC0020L); }
                } else if(dg_cache_nz>=200){
          /* 2.267: stale cross-target cache (see above): DIB_PAL_COLORS
           * through the default palette is yellow/green garbage, so
           * present through the all-zero ddraw palette directly
           * (black = fade-from-black start, next fade present fixes). */
          StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,s->pixels,bmi,0,0x00CC0020L);
        } else {
          static BYTE bmi8[40+256*2]; DWORD *d8=(DWORD*)bmi8; WORD *w8=(WORD*)bmi8;
          memset_(bmi8,0,sizeof(bmi8)); d8[0]=40; d8[1]=s->w; d8[2]=(DWORD)(-(LONG)s->h);
          w8[6]=1; w8[7]=8;
          for(i=0;i<256;i++) w8[20+i]=(WORD)i;
          StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,s->pixels,bmi8,1,0x00CC0020L);
        }
      } else if(s->bpp==8&&s->pitch==s->w){
        /* 2.250: 8bpp DIB_RGB_COLORS direct: bmi palette (RGBQUAD) was
         * already built at present() top; host expands+scales, guest
         * expand8 output unused on this path. Odd-row SVid interlace
         * duplication is lost here (full-frame surfaces unaffected);
         * logo path has pal_nz=0 and keeps the expand branch above. */
        StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,s->pixels,bmi,0,0x00CC0020L);
      } else {
        static BYTE bmi32[40]; DWORD *d32=(DWORD*)bmi32; WORD *w32=(WORD*)bmi32;
        if(g_gamma_on&&s->bpp>8){ DWORD n=s->w*s->h,k; for(k=0;k<n;k++){ DWORD v=rgb[k];
          rgb[k]=((DWORD)(g_gamma[(v>>16)&255]>>8)<<16)|(g_gamma[256+((v>>8)&255)]&0xFF00)|(g_gamma[512+(v&255)]>>8); } }
        memset_(bmi32,0,40); d32[0]=40; d32[1]=s->w; d32[2]=(DWORD)(-(LONG)s->h);
        w32[6]=1; w32[7]=32;
        StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,rgb,bmi32,0,0x00CC0020L);
      }
    }
    { DWORD x,y,nz=0,chk=0; if(s->bpp==8&&s->w>=515&&s->h>=160&&(dg_present&15)==0){ /* 2.250 diag throttle: banner chk+full-surface dump every 16th present, was every present (62KB scan+307KB copy) */
        for(y=0;y<160;y++)for(x=125;x<515;x++){ BYTE v=s->pixels[y*s->pitch+x];
          if(v)nz++; chk=chk*33+v; }
        if(chk!=dg_top_chk){ /* 2.187: only on banner change */
        ring(10,0,dg_present,nz,chk,s->w,s->h,s->caps,(dg_pal_nz&0xffff)|(dg_last_pal_max<<16),dg_logpal_got);
        ring(20,0,dg_logpal_cnt,dg_logpal_ret,dg_logpal_ret2,dg_logpal_nz,dg_scan_cands,dg_scan_handle,dg_cache_nz,dg_cache_max);
        ring(22,0,dg_diag_rgbnz,dg_diag_bright,dg_diag_target,dg_fb_nz,dg_scan_cached,dg_logpal_hp,dg_logpal_hp2,dg_cache_used); }
        if(s->bpp==8&&s->w<=640&&s->h<=480){ DWORD *dh=(DWORD*)dg_dump; DWORD yy;
          dh[0]=s->w;dh[1]=s->h;dh[2]=s->pitch;dh[3]=s->bpp;dh[4]=dg_diag_target;dh[5]=dg_present;
          dh[6]=dg_cache_nz;dh[7]=dg_cache_max;dh[8]=dg_fb_nz;dh[9]=dg_logpal_got;
          memcpy_(dg_dump+64,dg_pal_cache,1024);
          memcpy_(dg_dump+64+1024,pal_select(s),1024);
          memcpy_(dg_dump+64+2048,dg_fb_pe,1024);
          for(yy=0;yy<s->h;yy++)memcpy_(dg_dump+64+3072+yy*640,s->pixels+yy*s->pitch,s->w);
          dg_dump_n++;
          if(dg_dump_hdr[0]!=0xD6314E48UL){dg_dump_hdr[1]=(DWORD)dg_dump;
            dg_dump_hdr[2]=(DWORD)&dg_dump_n;dg_dump_hdr[3]=1;dg_dump_hdr[0]=0xD6314E48UL;} }
        dg_pixels_ptr=(DWORD)s->pixels;
        if(chk!=dg_top_chk){ dg_top_chk=chk;
          for(y=0;y<160;y++)for(x=0;x<390;x++)
            dg_top[y*390+x]=s->pixels[y*s->pitch+125+x]; } } }
    ring(23,0,dg_present,dg_diag_rgbnz,dg_diag_bright,dg_logpal_got,dg_scan_handle,dg_scan_cached,dg_cache_nz,(DWORD)target); /* 2.267 title blue diag */
    dg_present++;
    /* §2.183 diag export via ring hdr[4..15]: target,cw,ch,dc,expand_ret,
     * clipbox_type,clip_w,clip_h,winrect_w,winrect_h,style,exstyle */
    if(dg_ring_hdr[0]==0xD6314E47UL&&target!=g_dd->hwnd){ void *u32=GetModuleHandleA("user32.dll");
      typedef int (WINAPI *PFN_GetClipBox)(HDC,void*);
      typedef int (WINAPI *PFN_GetWindowRect)(HWND,void*);
      typedef LONG (WINAPI *PFN_GetWindowLongA)(HWND,int);
      PFN_GetClipBox pCB=0; PFN_GetWindowRect pWR=0; PFN_GetWindowLongA pWL=0;
      { void *g32=GetModuleHandleA("gdi32.dll");
        pCB=g32?(PFN_GetClipBox)GetProcAddress(g32,"GetClipBox"):0; }
      pWR=u32?(PFN_GetWindowRect)GetProcAddress(u32,"GetWindowRect"):0;
      pWL=u32?(PFN_GetWindowLongA)GetProcAddress(u32,"GetWindowLongA"):0;
      RECT_ cr={0,0,0,0}, wr={0,0,0,0};
      dg_ring_hdr[4]=(DWORD)target; dg_ring_hdr[5]=(DWORD)cw; dg_ring_hdr[6]=(DWORD)ch;
      dg_ring_hdr[7]=(DWORD)dc; dg_ring_hdr[8]=dg_expand_ret;
      dg_ring_hdr[9]=pCB?(DWORD)pCB(dc,&cr):0xdead;
      dg_ring_hdr[10]=(DWORD)(cr.right-cr.left); dg_ring_hdr[11]=(DWORD)(cr.bottom-cr.top);
      if(pWR)pWR(target,&wr);
      dg_ring_hdr[12]=(DWORD)(wr.right-wr.left); dg_ring_hdr[13]=(DWORD)(wr.bottom-wr.top);
      dg_ring_hdr[14]=pWL?(DWORD)pWL(target,-16):0;
      dg_ring_hdr[15]=pWL?(DWORD)pWL(target,-20):0; }
    ReleaseDC(target,dc);
    /* hash/timer only for modal-dialog targets: in-game present target
     * is the cooperative window and per-frame hash is pure cost */
    if(target!=g_dd->hwnd){ dg_present_hash=surf_hash(s); ensure_present_timer(target); }
  }
  dg_in_present=0;
}

/* QI accepts only the interface families this shim actually
 * implements (matched on the GUID first DWORD; a miss returns
 * E_NOINTERFACE so callers fall back instead of calling through a
 * vtable that is too short, e.g. IDirect3D* on the DD object). */
static DWORD iid0(const void*iid){return iid?((const DWORD*)iid)[0]:0;}
static int iid_is_dd(DWORD v){return v==0||v==0x6C14DB80L||v==0xB3A6F3E0L||v==0x9C59509AL||v==0x15E65EC0L;}
static int iid_is_dd4plus(DWORD v){return v==0x9C59509AL||v==0x15E65EC0L;}
static int iid_is_dd2(DWORD v){return v==0xB3A6F3E0L;} /* IDirectDraw2: SetDisplayMode already has refresh+flags (5 args) */
static int iid_is_surf(DWORD v){return v==0||v==0x6C14DB81L||v==0x57805885L||v==0xDA044E00L||v==0x0B2B8630L||v==0x06675A80L;}
static int iid_is_pal(DWORD v){return v==0||v==0x6C14DB84L;}
static int iid_is_clip(DWORD v){return v==0||v==0x6C14DB85L;}

/* ---- Clipper ---- */
static HRESULT WINAPI Clip_QI(void*self,const void*iid,void**out){
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(!iid_is_clip(iid0(iid)))return E_NOINTERFACE_;
  ((Clipper*)self)->ref++; *out=self; return DD_OK;}
static DWORD WINAPI Clip_AddRef(void*self){Clipper*c=self;return ++c->ref;}
static DWORD WINAPI Clip_Release(void*self){Clipper*c=self;if(--c->ref<=0){free_(c);return 0;}return c->ref;}
static HRESULT WINAPI Clip_GetClipList(void*self,RECT_*rc,void*list,DWORD*size){
  Clipper*c=self;(void)rc;
  if(size){ if(!list){*size=c->cliplist?((DWORD*)c->cliplist)[0]:8;return DD_OK;}
    if(c->cliplist){DWORD n=((DWORD*)c->cliplist)[0]; if(n>*size)n=*size; memcpy_(list,c->cliplist,n); *size=n;}
    else *size=0; }
  return DD_OK;}
static HRESULT WINAPI Clip_GetHWnd(void*self,HWND*hwnd){Clipper*c=self;if(hwnd)*hwnd=c->hwnd;return DD_OK;}
static HRESULT WINAPI Clip_Initialize(void*self,void*dd,DWORD f){(void)self;(void)dd;(void)f;return DDERR_ALREADYINITIALIZED;}
static HRESULT WINAPI Clip_IsClipListChanged(void*self,BOOL*changed){
  Clipper*c=self; if(changed)*changed=c->changed; c->changed=0; return DD_OK;}
static HRESULT WINAPI Clip_SetClipList(void*self,void*list,DWORD f){
  Clipper*c=self;(void)f; c->cliplist=list; c->changed=1; return DD_OK;}
static HRESULT WINAPI Clip_SetHWnd(void*self,DWORD f,HWND hwnd){
  Clipper*c=self;(void)f; c->hwnd=hwnd; c->changed=1; return DD_OK;}
static void *clip_vt[]={(void*)Clip_QI,(void*)Clip_AddRef,(void*)Clip_Release,
  (void*)Clip_GetClipList,(void*)Clip_GetHWnd,(void*)Clip_Initialize,
  (void*)Clip_IsClipListChanged,(void*)Clip_SetClipList,(void*)Clip_SetHWnd};
static Clipper *new_clipper(HWND hwnd){
  Clipper*c=alloc(sizeof(Clipper)); memset_(c,0,sizeof(*c));
  c->vt=clip_vt; c->ref=1; c->hwnd=hwnd; return c;}

/* ---- Palette ---- */
static HRESULT WINAPI Pal_QI(void*self,const void*iid,void**out){
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(!iid_is_pal(iid0(iid)))return E_NOINTERFACE_;
  ((Palette*)self)->ref++; *out=self; return DD_OK;}
static DWORD WINAPI Pal_AddRef(void*self){Palette*p=self;return ++p->ref;}
static DWORD WINAPI Pal_Release(void*self){Palette*p=self;if(--p->ref<=0){free_(p);return 0;}return p->ref;}
static HRESULT WINAPI Pal_GetCaps(void*self,DWORD*c){(void)self;if(c)*c=0x44;return DD_OK;} /* DDPCAPS_8BIT|ALLOW256 */
static HRESULT WINAPI Pal_GetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){
  Palette*p=self;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  if(base+n>256)n=256-base; pal_copy_swap((DWORD*)entries,p->entries+base,n); return DD_OK;
}
static HRESULT WINAPI Pal_Initialize(void*self,void*dd,DWORD f,void*e){(void)self;(void)dd;(void)f;(void)e;return DDERR_ALREADYINITIALIZED;}
/* On a real 8-bit display a palette change recolours what is already on
 * screen. Diablo II flips first and sets the new palette afterwards
 * (D2DDraw.dll 6f8c835a Flip, 6f8c8388 SetEntries), so the picture just
 * flipped would keep the previous screen's colours until the next flip,
 * which can be seconds away while loading. Only flipping primaries: the
 * others draw their dialogs with GDI on top of the picture, and showing
 * it again would cover that text. */
static void palette_changed(Palette*p){
  Surface*s=g_dd?g_dd->primary:0;
  if(s&&s->bpp==8&&s->attached&&s->pal==p&&!dg_in_present){ dg_represent++; present(s); }
}
static HRESULT WINAPI Pal_SetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){ dg_setent_ptr=(DWORD)self;
  Palette*p=self; DWORD old[256]; int same=1;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  memcpy_(old,p->entries,sizeof(old));
  if(base+n>256)n=256-base; pal_copy_maybe_swap(p->entries+base,(DWORD*)entries,n,__builtin_return_address(0));
  if(g_dd)pal_copy_maybe_swap(g_dd->pal_entries+base,(DWORD*)entries,n,__builtin_return_address(0));
  { DWORD i,c=0; for(i=0;i<256;i++) if(p->entries[i])c++; dg_setent_nz=c; if(c>dg_setent_nz_max)dg_setent_nz_max=c; } pal_cache_update(p->entries); dg_setent++; dg_setent_caller=(DWORD)__builtin_return_address(0); lognum("Pal_SetEntries n=",n);
  /* Palettized display: palette change alone updates the screen.
   * Diablo menu fade-in is SetEntries-only after one present
   * (diablo209 present=17, hist fade to max=51), so re-present
   * the last surface through the new palette. */
  { DWORD i,rgbnz=0; for(i=0;i<256;i++) if(p->entries[i]&0xFFFFFF)rgbnz++;
    if(rgbnz>=200&&dg_last_pal_max<200&&dg_last_surf&&!dg_in_present){ dg_represent++; present((Surface*)dg_last_surf); return DD_OK; }
    for(i=0;i<256;i++) if((p->entries[i]^old[i])&0xFFFFFF){ same=0; break; } }
  if(!same)palette_changed(p);
  return DD_OK;
}
static void *pal_vt[]={(void*)Pal_QI,(void*)Pal_AddRef,(void*)Pal_Release,
  (void*)Pal_GetCaps,(void*)Pal_GetEntries,(void*)Pal_Initialize,(void*)Pal_SetEntries};

/* ---- Surface ---- */
static void fill_desc(Surface*s,BYTE*desc){
  DWORD *d=(DWORD*)desc; DWORD sz=d[0]; if(sz>108)sz=108;
  memset_(desc,0,sz); d[0]=sz;
  d[1]=DDSD_CAPS|DDSD_HEIGHT|DDSD_WIDTH|DDSD_PITCH|DDSD_PIXELFORMAT|DDSD_LPSURFACE;
  d[2]=s->h; d[3]=s->w; d[4]=s->pitch;
  d[9]=(DWORD)s->pixels;
  DWORD *pf=d+18; pf[0]=32; pf[1]=DDPF_RGB|(s->bpp==8?DDPF_PALETTEINDEXED8:0);
  pf[3]=s->bpp;
  if(s->bpp==32){pf[4]=0x00FF0000;pf[5]=0x0000FF00;pf[6]=0x000000FF;}
  if(s->bpp==16){pf[4]=0xF800;pf[5]=0x07E0;pf[6]=0x001F;}
  if(s->pff){pf[1]=s->pff; pf[4]=s->rm; pf[5]=s->gm; pf[6]=s->bm; pf[7]=s->am;}
  d[26]=s->caps;
}
static HRESULT WINAPI Surf_QI(void*self,const void*iid,void**out){
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(iid0(iid)==0x93281502L){ /* IDirect3DTexture2 */
    ((Surface*)self)->ref++; *out=&((Surface*)self)->tvt; return DD_OK; }
  if(iid0(iid)==0x69C11C3EL){ /* IDirectDrawGammaControl */
    ((Surface*)self)->ref++; *out=&((Surface*)self)->gvt; return DD_OK; }
  if(!iid_is_surf(iid0(iid)))return E_NOINTERFACE_;
  ((Surface*)self)->ref++; *out=self; return DD_OK;}
static DWORD WINAPI Surf_AddRef(void*self){Surface*s=self;return ++s->ref;}
static DWORD WINAPI Surf_Release(void*self){Surface*s=self;lognum("Surf_Release ref=",s->ref-1);
  if(--s->ref<=0){ if(g_dd&&g_dd->primary==s)g_dd->primary=0;
    if(g_dd&&g_dd->primary&&g_dd->primary->attached==s)g_dd->primary->attached=NULL;
    if(dg_last_surf==s)dg_last_surf=0;
    gpu_discard(s->pixels,s->pitch*s->h); surf_drop_dib(s,0); surf_drop_dc(s);
    if(s->attached){ Surface*att=s->attached; s->attached=NULL; Surf_Release(att); } if(s->pal)Pal_Release(s->pal); if(s->clipper)Clip_Release(s->clipper);
    if(!s->extmem&&s->pixels)free_(s->pixels);free_(s);return 0;}return s->ref;}
/* ---- IDirectDrawGammaControl：表只在換頁顯示時套用，不改表面內容 ---- */
#define GAMMA_SURF(p) ((Surface*)((BYTE*)(p)-__builtin_offsetof(Surface,gvt)))
static HRESULT WINAPI Gam_QI(void*self,const void*iid,void**out){return Surf_QI(GAMMA_SURF(self),iid,out);}
static DWORD WINAPI Gam_AddRef(void*self){return Surf_AddRef(GAMMA_SURF(self));}
static DWORD WINAPI Gam_Release(void*self){return Surf_Release(GAMMA_SURF(self));}
static HRESULT WINAPI Gam_Get(void*self,DWORD fl,WORD*r){ int i; (void)self;(void)fl; if(!r)return DDERR_INVALIDPARAMS;
  for(i=0;i<768;i++)r[i]=g_gamma_on?g_gamma[i]:(WORD)((i&255)*257);
  return DD_OK; }
static HRESULT WINAPI Gam_Set(void*self,DWORD fl,const WORD*r){ int i,on=0; (void)self;(void)fl; if(!r)return DDERR_INVALIDPARAMS;
  for(i=0;i<768;i++){ g_gamma[i]=r[i]; if((r[i]>>8)!=(i&255))on=1; }
  g_gamma_on=on; logmsg("SetGammaRamp\n"); return DD_OK; }
static void *gam_vt[]={(void*)Gam_QI,(void*)Gam_AddRef,(void*)Gam_Release,(void*)Gam_Get,(void*)Gam_Set};
static HRESULT WINAPI Surf_AddAttached(void*self,void*att){Surface*s=self;if(s->attached==att)return DD_OK;if(att)((Surface*)att)->ref++;if(s->attached)Surf_Release(s->attached);s->attached=att;return DD_OK;} /* v861 attached holds a ref */
static HRESULT WINAPI Surf_Blt(void*self,RECT_*dst,void*src,RECT_*srcrect,DWORD flags,void*fx);
/* 覆疊：這個裝置沒有覆疊硬體能力，對一般表面照 DirectDraw 回 DDERR_NOTAOVERLAYSURFACE */
static HRESULT WINAPI Surf_AddOverlayDirtyRect(void*self,RECT_*r){(void)self;(void)r;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_EnumOverlayZOrders(void*self,DWORD f,void*ctx,void*cb){(void)self;(void)f;(void)ctx;
  return cb?DD_OK:DDERR_INVALIDPARAMS;} /* 沒有覆疊可列舉：回呼零次 */
static HRESULT WINAPI Surf_GetOverlayPosition(void*self,LONG*x,LONG*y){(void)self;(void)x;(void)y;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_SetOverlayPosition(void*self,LONG x,LONG y){(void)self;(void)x;(void)y;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_UpdateOverlay(void*self,RECT_*sr,void*dst,RECT_*dr,DWORD f,void*fx){
  (void)self;(void)sr;(void)dst;(void)dr;(void)f;(void)fx;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_UpdateOverlayDisplay(void*self,DWORD f){(void)self;(void)f;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_UpdateOverlayZOrder(void*self,DWORD f,void*ref){(void)self;(void)f;(void)ref;return DDERR_NOTAOVERLAYSURFACE;}
static HRESULT WINAPI Surf_Initialize(void*self,void*dd,void*desc){(void)self;(void)dd;(void)desc;return DDERR_ALREADYINITIALIZED;}
typedef struct { RECT_*dst; void*src; RECT_*srcrect; DWORD flags; void*fx; } BltBatchItem;
static HRESULT WINAPI Surf_BltBatch(void*self,BltBatchItem*b,DWORD count,DWORD flags){ DWORD i; HRESULT hr; (void)flags;
  if(!b&&count)return DDERR_INVALIDPARAMS;
  for(i=0;i<count;i++){ hr=Surf_Blt(self,b[i].dst,b[i].src,b[i].srcrect,b[i].flags,b[i].fx); if(hr!=DD_OK)return hr; }
  return DD_OK; }
static HRESULT WINAPI Surf_PageLock(void*self,DWORD f){(void)f; ((Surface*)self)->pagelocks++; return DD_OK;}
static HRESULT WINAPI Surf_PageUnlock(void*self,DWORD f){Surface*s=self;(void)f;
  if(!s->pagelocks)return DDERR_NOTPAGELOCKED; s->pagelocks--; return DD_OK;}
static HRESULT WINAPI Surf_Blt(void*self,RECT_*dst,void*src,RECT_*srcrect,DWORD flags,void*fx){
  Surface*s=self; Surface*ss=src; TEXVER_BUMP(s);
  dg_blt++; dg_blt_flags=flags;
  ring((flags&DDBLT_COLORFILL)?11:2,(DWORD)__builtin_return_address(0),
    dst?dst->left:0,dst?dst->top:0,dst?dst->right:s->w,dst?dst->bottom:s->h,
    flags,ss?ss->w:0,ss?ss->h:0,(fx?((DWORD*)fx)[20]:0)); if(dst){dg_blt_dst[0]=dst->left;dg_blt_dst[1]=dst->top;dg_blt_dst[2]=dst->right;dg_blt_dst[3]=dst->bottom;} if(srcrect){dg_blt_src[0]=srcrect->left;dg_blt_src[1]=srcrect->top;dg_blt_src[2]=srcrect->right;dg_blt_src[3]=srcrect->bottom;} lognum("Surf_Blt flags=",(LONG)flags);
  if(flags&DDBLT_COLORFILL){
    DWORD color=fx?((DWORD*)fx)[20]:0; /* DDBLTFX.dwFillColor offset 80 */
    DWORD y; DWORD bytes=s->bpp/8;
    LONG lx0=dst?dst->left:0,ly0=dst?dst->top:0,lx1=dst?dst->right:(LONG)s->w,ly1=dst?dst->bottom:(LONG)s->h;
    DWORD x0,y0,x1,y1,pat=color;
    if(bytes==1)pat=(color&0xFF)*0x01010101L;
    else if(bytes==2)pat=(color&0xFFFF)*0x00010001L;
    if(lx0<0)lx0=0; if(ly0<0)ly0=0; if(lx1>(LONG)s->w)lx1=s->w; if(ly1>(LONG)s->h)ly1=s->h;
    if(lx1<=lx0||ly1<=ly0)return DD_OK;
    x0=lx0;y0=ly0;x1=lx1;y1=ly1;
    dg_cmd_n[0]++; if(x1>x0&&y1>y0)dg_cmd_px[0]+=(x1-x0)*(y1-y0);
    if(!(bytes>1&&(s->caps&(DDSCAPS_PRIMARYSURFACE|DDSCAPS_BACKBUFFER|0x2000 /* 3DDEVICE */))&&x1>x0&&y1>y0
        &&(ring_clear(1,s->pixels,s->w,s->h,s->pitch,s->bpp,color,x0,y0,x1,y1)
           ||gpu_clear(1,s->pixels,s->w,s->h,s->pitch,s->bpp,color,x0,y0,x1,y1)))){
      gpu_sync(s);
      for(y=y0;y<y1;y++)
        fill_pat(s->pixels+y*s->pitch+x0*bytes,pat,(x1>x0?(x1-x0)*bytes:0));
    }
    return DD_OK;
  }
  if(!ss)return DDERR_INVALIDPARAMS;
  /* 座標先夾到合理範圍，後面的比例乘法才不會溢位 */
  #define CLAMP_COORD(v) ((v)<-16384?-16384:((v)>16384?16384:(v)))
  LONG lsx=srcrect?CLAMP_COORD(srcrect->left):0, lsy=srcrect?CLAMP_COORD(srcrect->top):0;
  LONG lsw=srcrect?(CLAMP_COORD(srcrect->right)-lsx):(LONG)ss->w;
  LONG lsh=srcrect?(CLAMP_COORD(srcrect->bottom)-lsy):(LONG)ss->h;
  LONG ldx=dst?CLAMP_COORD(dst->left):0, ldy=dst?CLAMP_COORD(dst->top):0;
  LONG ldw=dst?(CLAMP_COORD(dst->right)-ldx):lsw, ldh=dst?(CLAMP_COORD(dst->bottom)-ldy):lsh;
  #undef CLAMP_COORD
  /* 矩形可部分在畫面外（切解析度後貼圖還照舊座標畫）：先裁到來源與目的內，
   * 負座標直接轉 DWORD 會變成天文數字，複製就寫到緩衝外。縮放時來源跟著比例裁。 */
  if(lsw<=0||lsh<=0||ldw<=0||ldh<=0)return DD_OK;
  if(ldx<0){ LONG c=lsw*(-ldx)/ldw; lsx+=c; lsw-=c; ldw+=ldx; ldx=0; }
  if(ldy<0){ LONG c=lsh*(-ldy)/ldh; lsy+=c; lsh-=c; ldh+=ldy; ldy=0; }
  if(ldx+ldw>(LONG)s->w){ LONG c=lsw*(ldx+ldw-(LONG)s->w)/ldw; lsw-=c; ldw=(LONG)s->w-ldx; }
  if(ldy+ldh>(LONG)s->h){ LONG c=lsh*(ldy+ldh-(LONG)s->h)/ldh; lsh-=c; ldh=(LONG)s->h-ldy; }
  if(lsx<0){ LONG c=ldw*(-lsx)/lsw; ldx+=c; ldw-=c; lsw+=lsx; lsx=0; }
  if(lsy<0){ LONG c=ldh*(-lsy)/lsh; ldy+=c; ldh-=c; lsh+=lsy; lsy=0; }
  if(lsx+lsw>(LONG)ss->w){ LONG c=ldw*(lsx+lsw-(LONG)ss->w)/lsw; ldw-=c; lsw=(LONG)ss->w-lsx; }
  if(lsy+lsh>(LONG)ss->h){ LONG c=ldh*(lsy+lsh-(LONG)ss->h)/lsh; ldh-=c; lsh=(LONG)ss->h-lsy; }
  if(lsw<=0||lsh<=0||ldw<=0||ldh<=0||ldx>=(LONG)s->w||ldy>=(LONG)s->h)return DD_OK;
  DWORD sx=lsx, sy=lsy, sw=lsw, sh=lsh, dx=ldx, dy=ldy, dw=ldw, dh=ldh;
  DWORD bytes=s->bpp/8; if(bytes!=ss->bpp/8)return DDERR_UNSUPPORTED;
  DWORD x,y;
  /* DDBLT_KEYSRC=0x8000 / KEYDEST=0x4000: skip keyed pixels.
   * Diablo menu logo Blt showed the raw flame texture rectangle
   * (diablo219 top) because the key was ignored. */
  int keysrc=(flags&0x8000)&&ss->has_key_src;
  int keydst=(flags&0x4000)&&s->has_key_dst;
  dg_cmd_n[(keysrc||keydst)?2:1]++; dg_cmd_px[(keysrc||keydst)?2:1]+=dw*dh;
  if(!keydst&&ring_blit(ss,s,sx,sy,sw,sh,dx,dy,dw,dh,keysrc))dh=0;   /* 入列，flush 時顯示卡搬 */
  else if(!keysrc&&!keydst&&dw==sw&&dh==sh&&s!=ss){
    if(gpu_copy(ss,s,sx,sy,dx,dy,dw,dh))dh=0; }   /* 顯示卡搬好了，下面的記憶體迴圈不跑 */
  else if(!keydst&&gpu_blit(ss,s,sx,sy,sw,sh,dx,dy,dw,dh,keysrc))dh=0;
  else { gpu_sync(ss); gpu_sync(s); }
  for(y=0;y<dh;y++){ DWORD yy=dy+y; if(yy>=s->h)break;
    DWORD srcy=sy+(sh?y*sh/dh:0); if(srcy>=ss->h)break;
    if(dw==sw&&!keysrc&&!keydst){ DWORD n=sw; if(dx+n>s->w)n=s->w-dx;
      memcpy_(s->pixels+yy*s->pitch+dx*bytes,ss->pixels+srcy*ss->pitch+sx*bytes,n*bytes);
    } else if(dw==sw&&dh==sh&&bytes==1){ /* keyed 8bpp span: direct bytes, no per-px memcpy_ */
      BYTE*dp=s->pixels+yy*s->pitch+dx; const BYTE*sp=ss->pixels+srcy*ss->pitch+sx;
      DWORD n=dw; if(dx+n>s->w)n=s->w-dx;
      if(keysrc&&!keydst){ /* 2D sprite 常見：DWORD 一次 4 像素，全鍵跳、無鍵整字複製 */
        DWORD key4=(BYTE)ss->key_src; key4|=key4<<8; key4|=key4<<16;
        for(x=0;x+4<=n;x+=4){ DWORD v; memcpy_(&v,sp+x,4);
          if(v==key4)continue;
          { DWORD t=v^key4; if(!(((t-0x01010101u)&~t)&0x80808080u)){ memcpy_(dp+x,&v,4); continue; } }
          { DWORD k; for(k=0;k<4;k++)if(sp[x+k]!=(BYTE)ss->key_src)dp[x+k]=sp[x+k]; } }
        for(;x<n;x++)if(sp[x]!=(BYTE)ss->key_src)dp[x]=sp[x];
      } else for(x=0;x<n;x++){ BYTE px=sp[x];
        if(keysrc&&px==(BYTE)ss->key_src)continue;
        if(keydst&&dp[x]!=(BYTE)s->key_dst)continue;
        dp[x]=px; }
    } else if(bytes==2&&!keydst&&sw&&sx+sw<=ss->w&&dx<s->w){ /* 16 位元拉伸／色鍵：直接存取，定點步進 */
      WORD*dp=(WORD*)(s->pixels+yy*s->pitch)+dx;
      const WORD*sp=(const WORD*)(ss->pixels+srcy*ss->pitch)+sx;
      DWORD n=dw, step=(sw<<16)/dw, acc=0; if(dx+n>s->w)n=s->w-dx;
      if(keysrc){ WORD key=(WORD)ss->key_src;
        for(x=0;x<n;x++,acc+=step){ WORD v=sp[acc>>16]; if(v!=key)dp[x]=v; } }
      else for(x=0;x<n;x++,acc+=step)dp[x]=sp[acc>>16];
    } else for(x=0;x<dw;x++){ DWORD xx=dx+x; if(xx>=s->w)break;
      DWORD srcx=sx+(sw?x*sw/dw:0); if(srcx>=ss->w)break;
      DWORD px=0; memcpy_(&px,ss->pixels+srcy*ss->pitch+srcx*bytes,bytes);
      if(keysrc&&px==ss->key_src)continue;
      if(keydst){ DWORD dp=0; memcpy_(&dp,s->pixels+yy*s->pitch+xx*bytes,bytes);
        if(dp!=s->key_dst)continue; }
      memcpy_(s->pixels+yy*s->pitch+xx*bytes,&px,bytes);
    }
  }
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static HRESULT WINAPI Surf_BltFast(void*self,DWORD dx,DWORD dy,void*src,RECT_*srcrect,DWORD trans){
  RECT_ dst; Surface*ss=src;
  ring(3,(DWORD)__builtin_return_address(0),dx,dy,ss?ss->w:0,ss?ss->h:0,trans,
    srcrect?srcrect->left:0,srcrect?srcrect->top:0,srcrect?srcrect->right:0);
  dst.left=(LONG)dx;dst.top=(LONG)dy; /* 負座標以 DWORD 傳入，照有號數解讀讓 Blt 裁切 */
  dst.right=dst.left+(srcrect?srcrect->right-srcrect->left:(LONG)ss->w);
  dst.bottom=dst.top+(srcrect?srcrect->bottom-srcrect->top:(LONG)ss->h);
  return Surf_Blt(self,&dst,src,srcrect,(trans&1)?0x8000:0,NULL); /* DDBLTFAST_SRCCOLORKEY */
}
static HRESULT WINAPI Surf_Flip(void*self,void*target,DWORD flags){
  Surface*s=self;(void)target;(void)flags; TEXVER_BUMP(s);
  Surface *back=s->attached;
  dg_flip++; ring(6,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,back?back->w:0,0,0,0,0); logmsg("Surf_Flip\n");
  dg_cmd_n[3]++; dg_cmd_px[3]+=s->w*s->h;
  if(back&&back->pixels&&s->pixels&&ring_blit(back,s,0,0,s->w,s->h,0,0,s->w,s->h,0)){ /* 入列，present 前 flush */ }
  else if(back&&back->pixels&&s->pixels&&!gpu_copy(back,s,0,0,0,0,s->w,s->h)){
    /* 主表面與後緩衝尺寸／pitch 不同（切解析度中）時逐列複製，整塊複製會錯列 */
    DWORD y,rows=s->h<back->h?s->h:back->h,row=s->pitch<back->pitch?s->pitch:back->pitch;
    DWORD wb=(s->w<back->w?s->w:back->w)*(s->bpp/8); if(row>wb)row=wb;
    for(y=0;y<rows;y++)memcpy_(s->pixels+y*s->pitch,back->pixels+y*back->pitch,row);
  }
  present(s); return DD_OK;
}
static HRESULT WINAPI Surf_GetAttached(void*self,void*caps,void**out){
  Surface*s=self;(void)caps;
  if(!out)return DDERR_INVALIDPARAMS;
  if(s->attached){s->attached->ref++;*out=s->attached;return DD_OK;}
  *out=NULL; return DDERR_UNSUPPORTED;
}
static HRESULT WINAPI Surf_GetCaps(void*self,void*caps){Surface*s=self;if(caps)*(DWORD*)caps=s->caps;return DD_OK;}
static HRESULT WINAPI Surf_GetDC(void*self,HDC*out){
  Surface*s=self; dg_getdc++; { DWORD *pp=s->pal?s->pal->entries:(g_dd?g_dd->pal_entries:0); DWORD rn=0,br=0,i2;
    if(pp)for(i2=0;i2<256;i2++){DWORD e=pp[i2]&0xFFFFFF; if(e)rn++;
      if((e&0xFF)>=64||((e>>8)&0xFF)>=64||((e>>16)&0xFF)>=64)br++;}
    ring(23,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,rn,br,dg_cache_nz,dg_present,0); }
  logmsg("Surf_GetDC\n");
  if(!out)return DDERR_INVALIDPARAMS;
  if(lazy_begin(s,(DWORD)__builtin_return_address(0))){ dg_cmd_n[5]++; *out=s->cdc; return DD_OK; }
  gpu_sync(s);
  if(s->bpp==16&&!s->dc&&(s->cdc||surf_to_dib(s))){ dg_cmd_n[5]++; *out=s->cdc; return DD_OK; }
  if(s->dc&&s->dibbits){ *out=s->dc; return DD_OK; } /* 重複 GetDC 不可漏掉舊點陣區又建新的 */
  surf_drop_dc(s);
  static BYTE bmi[40+256*4]; memset_(bmi,0,sizeof(bmi));
  DWORD*d=(DWORD*)bmi; WORD*w=(WORD*)bmi;
  d[0]=40;d[1]=s->w;d[2]=(DWORD)(-(LONG)s->h);w[6]=1;w[7]=32;
  s->dc=CreateCompatibleDC(NULL);
  s->dib=CreateDIBSection(s->dc,bmi,0,&s->dibbits,NULL,0);
  s->oldobj=SelectObject(s->dc,s->dib);
  /* seed DIB from surface (8bpp via palette, 32bpp copy) */
  dg_cmd_n[5]++; dg_cmd_px[5]+=s->w*s->h;
  if(s->dibbits){
    DWORD x,y; DWORD *pal=s->pal?s->pal->entries:(g_dd?g_dd->pal_entries:NULL);
    DWORD lut[256]; int li;
    if(s->bpp==8&&pal)for(li=0;li<256;li++){DWORD e=pal[li];
      lut[li]=((e&0xFF)<<16)|(((e>>8)&0xFF)<<8)|((e>>16)&0xFF);}
    for(y=0;y<s->h;y++){ DWORD *row=(DWORD*)((BYTE*)s->dibbits+y*s->w*4);
      if(s->bpp==8&&pal){ const BYTE*sp=s->pixels+y*s->pitch;
        for(x=0;x<s->w;x++)row[x]=lut[sp[x]]; }
      else if(s->bpp==32)memcpy_(row,s->pixels+y*s->pitch,s->w*4);
      else if(s->bpp==16){ const WORD*sp=(const WORD*)(s->pixels+y*s->pitch); /* 565 */
        for(x=0;x<s->w;x++){ DWORD v=sp[x],r=v>>11,g=(v>>5)&63,b=v&31;
          row[x]=(((r<<3)|(r>>2))<<16)|(((g<<2)|(g>>4))<<8)|((b<<3)|(b>>2)); } }
    }
  }
  *out=s->dc; return DD_OK;
}
static HRESULT WINAPI Surf_ReleaseDC(void*self,HDC dc){
  Surface*s=self;(void)dc; TEXVER_BUMP(s); dg_reldc++; ring(8,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,0,0,0,0,0); logmsg("Surf_ReleaseDC\n");
  dg_cmd_n[6]++; dg_cmd_px[6]+=s->w*s->h;
  if(g_lazy==s)g_lazy=NULL; else gpu_sync(s);   /* GetDC 與這裡之間若畫過圖或呈現過，重新標記讓寫入的列會再上傳 */
  if(!s->dc&&s->cdc){ RestoreDC(s->cdc,-1); SaveDC(s->cdc); /* 下次 GetDC 拿到和新裝置內容一樣的初始狀態 */
    if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s); return DD_OK; }
#ifdef SHIM_TRACE
  if(s->dibbits){ DWORD i,c=0; for(i=0;i<s->w*s->h;i++)if(((DWORD*)s->dibbits)[i]&0xFFFFFF)c++;
    lognum("reldc nonzero=",(LONG)c); lognum("reldc h=",(LONG)s->h); }
#endif
  if(s->dibbits&&s->bpp==8){ DWORD exact_n=0,near_n=0,pal_rn=0;
    /* map back: exact-match hash (1024 slots) built per call, nearest
     * fallback only on miss; was 256-entry scan per pixel */
    DWORD *pal=s->pal?s->pal->entries:(g_dd?g_dd->pal_entries:NULL);
    DWORD x,y; static DWORD hkey[1024]; static WORD hval[1024];
    if(pal){ int i; for(i=0;i<1024;i++)hval[i]=0xFFFF;
      for(i=0;i<256;i++){ DWORD e=pal[i];
        DWORD rgb=((e&0xFF)<<16)|(((e>>8)&0xFF)<<8)|((e>>16)&0xFF);
        DWORD h=(rgb*2654435761L)>>22;
        while(hval[h]!=0xFFFF&&hkey[h]!=rgb)h=(h+1)&1023;
        if(hval[h]==0xFFFF){hkey[h]=rgb;hval[h]=(WORD)i;} } }
    for(y=0;y<s->h;y++){ const DWORD*row=(const DWORD*)((BYTE*)s->dibbits+y*s->w*4);
      BYTE*dp=s->pixels+y*s->pitch;
      for(x=0;x<s->w;x++){
        DWORD px=row[x]&0xFFFFFF; int best=-1;
        if(pal){ DWORD h=(px*2654435761L)>>22;
          while(hval[h]!=0xFFFF){ if(hkey[h]==px){best=hval[h];break;} h=(h+1)&1023; } }
        if(best>=0)exact_n++;
        if(best<0){ near_n++; int r=(px>>16)&0xFF,g=(px>>8)&0xFF,b=px&0xFF,bd=1<<30,i; best=0;
          if(pal)for(i=0;i<256;i++){DWORD e=pal[i];
            int dr=r-(int)(e&0xFF),dg=g-(int)((e>>8)&0xFF),db=b-(int)((e>>16)&0xFF);
            int dd=dr*dr+dg*dg+db*db; if(dd<bd){bd=dd;best=i;if(!dd)break;}} }
        dp[x]=(BYTE)best;
      } }
    { DWORD i2; if(pal)for(i2=0;i2<256;i2++)if(pal[i2]&0xFFFFFF)pal_rn++;
      ring(24,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,exact_n,near_n,pal_rn,dg_cache_nz,dg_present); }
  } else if(s->dibbits&&s->bpp==32){
    DWORD y; for(y=0;y<s->h;y++)memcpy_(s->pixels+y*s->pitch,(BYTE*)s->dibbits+y*s->w*4,s->w*4);
  } else if(s->dibbits&&s->bpp==16){ /* 沒寫回的話，GDI／DrawDib 畫的字與影片全部消失 */
    DWORD x,y; for(y=0;y<s->h;y++){ const DWORD*row=(const DWORD*)((BYTE*)s->dibbits+y*s->w*4);
      WORD*dp=(WORD*)(s->pixels+y*s->pitch);
      for(x=0;x<s->w;x++){ DWORD px=row[x];
        dp[x]=(WORD)(((px>>8)&0xF800)|((px>>5)&0x07E0)|((px>>3)&0x001F)); } }
  }
  surf_drop_dc(s); /* dibbits 一併清掉：留著舊指標，下次 ReleaseDC 會讀已釋放的點陣區 */
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static HRESULT WINAPI Surf_GetPalette(void*self,void**out){Surface*s=self;
  if(!out)return DDERR_INVALIDPARAMS; if(s->pal)s->pal->ref++; *out=s->pal; return DD_OK;}
static HRESULT WINAPI Surf_GetPixelFormat(void*self,void*pf){
  Surface*s=self; DWORD*d=pf; if(!d)return DDERR_INVALIDPARAMS;
  DWORD sz=d[0]; memset_(d,0,sz>32?32:sz); d[0]=32;
  d[1]=DDPF_RGB|(s->bpp==8?DDPF_PALETTEINDEXED8:0); d[3]=s->bpp;
  if(s->bpp==32){d[4]=0x00FF0000;d[5]=0x0000FF00;d[6]=0x000000FF;}
  if(s->bpp==16){d[4]=0xF800;d[5]=0x07E0;d[6]=0x001F;}
  if(s->pff){d[1]=s->pff; d[4]=s->rm; d[5]=s->gm; d[6]=s->bm; if(sz>=32)d[7]=s->am;}
  return DD_OK;
}
static HRESULT WINAPI Surf_GetSurfaceDesc(void*self,void*desc){
  if(!desc)return DDERR_INVALIDPARAMS; fill_desc(self,desc); return DD_OK;
}
static HRESULT WINAPI Surf_IsLost(void*self){(void)self;return DD_OK;}
static HRESULT WINAPI Surf_Lock(void*self,RECT_*rc,void*desc,DWORD flags,HANDLE ev){
  Surface*s=self;(void)rc;(void)flags;(void)ev;
  if(!desc)return DDERR_INVALIDPARAMS;
  stack_snap(4); dg_lock++; ring(4,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,flags,
    rc?rc->left:0,rc?rc->top:0,rc?rc->right:0,rc?rc->bottom:0); dg_lockcaps=s->caps; dg_lockdesc=((DWORD*)desc)[0]; dg_lock_flags=flags;
  { DWORD ca=(DWORD)__builtin_return_address(0); int ci,seen=0;
    for(ci=0;ci<3;ci++) if(dg_lock_caller[ci]==ca)seen=1;
    if(!seen) for(ci=0;ci<3;ci++) if(!dg_lock_caller[ci]){dg_lock_caller[ci]=ca;break;} } if(rc){dg_lock_rc[0]=rc->left;dg_lock_rc[1]=rc->top;dg_lock_rc[2]=rc->right;dg_lock_rc[3]=rc->bottom;}
  gpu_sync(s); TEXVER_BUMP(s);
  s->lockn++;
  fill_desc(s,desc); return DD_OK;
}
static HRESULT WINAPI Surf_Restore(void*self){(void)self;return DD_OK;}
static HRESULT WINAPI Surf_SetPalette(void*self,void*pal){Surface*s=self; int other=pal&&s->pal!=pal; if(pal)((Palette*)pal)->ref++; if(s->pal)Pal_Release(s->pal); s->pal=pal;
  ring(12,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,(DWORD)pal,0,0,0,0); logmsg("Surf_SetPalette\n");
  if(other&&g_dd&&s==g_dd->primary)palette_changed(pal); return DD_OK;}
static HRESULT WINAPI Surf_Unlock(void*self,void*rc){
  lognum("Surf_Unlock caps=",(LONG)((Surface*)self)->caps);
  Surface*s=self;(void)rc; TEXVER_BUMP(s); if(s->lockn)s->lockn--; stack_snap(5); dg_unlock++; dg_unlock_caller=(DWORD)__builtin_return_address(0);
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static HRESULT WINAPI Surf_SetColorKey(void*self,DWORD flags,void*key){
  Surface*s=self; DWORD v=key?*(DWORD*)key:0; /* DDCOLORKEY dwColorSpaceLowValue */
  ring(9,(DWORD)__builtin_return_address(0),flags,v,s->w,s->h,s->caps,0,0,0);
  if(flags&8){s->key_src=v;s->has_key_src=1;} /* DDCKEY_SRCBLT */
  if(flags&2){s->key_dst=v;s->has_key_dst=1;} /* DDCKEY_DESTBLT */
  if(flags&1){s->key_src=v;s->has_key_src=1;} /* DDCKEY_COLORSPACE */
  return DD_OK;
}
static HRESULT WINAPI Surf_GetClipper(void*self,void**out){
  Surface*s=self; if(!out)return DDERR_INVALIDPARAMS;
  if(s->clipper)((Clipper*)s->clipper)->ref++;
  *out=s->clipper; return s->clipper?DD_OK:DDERR_UNSUPPORTED;}
static HRESULT WINAPI Surf_SetClipper(void*self,void*clip){
  Surface*s=self;
  if(s->clipper)Clip_Release(s->clipper);
  s->clipper=clip; if(clip)((Clipper*)clip)->ref++;
  return DD_OK;}
static HRESULT WINAPI Surf_GetColorKey(void*self,DWORD flags,void*key){
  Surface*s=self; if(!key)return DDERR_INVALIDPARAMS;
  *(DWORD*)key=(flags&2)?s->key_dst:s->key_src; ((DWORD*)key)[1]=((DWORD*)key)[0];
  return DD_OK;}
static HRESULT WINAPI Surf_GetStatus(void*self,DWORD flags){(void)self;(void)flags;return DD_OK;}
static HRESULT WINAPI Surf_DeleteAttached(void*self,DWORD flags,void*att){
  Surface*s=self;(void)flags;
  if(!att||s->attached==att){Surface*old=s->attached;s->attached=NULL;if(old)Surf_Release(old);}
  return DD_OK;}
typedef HRESULT (WINAPI *PFN_EnumSurfCb)(void*,void*,void*);
static HRESULT WINAPI Surf_EnumAttached(void*self,void*ctx,void*cb){
  Surface*s=self; if(!cb)return DDERR_INVALIDPARAMS;
  if(s->attached){ BYTE desc[108]; memset_(desc,0,sizeof(desc));
    ((DWORD*)desc)[0]=sizeof(desc); fill_desc(s->attached,desc);
    s->attached->ref++;
    ((PFN_EnumSurfCb)cb)(s->attached,desc,ctx); }
  return DD_OK;}
static HRESULT WINAPI Surf_GetDDInterface(void*self,void**out){
  (void)self; if(!out)return DDERR_INVALIDPARAMS;
  if(g_dd)g_dd->ref++; *out=g_dd; return g_dd?DD_OK:DDERR_UNSUPPORTED;}
/* DDSURFACEDESC2：[1] 旗標、[2] 高、[3] 寬、[4] 跨距、[9] 表面記憶體 */
static HRESULT WINAPI Surf_SetSurfaceDesc(void*self,void*desc,DWORD f){
  Surface*s=self; DWORD*d=desc; DWORD fl; (void)f; if(!d)return DDERR_INVALIDPARAMS; fl=d[1];
  if(!(fl&(DDSD_HEIGHT|DDSD_WIDTH|DDSD_PITCH|DDSD_LPSURFACE))){ s->uniq++; return DD_OK; }
  { DWORD nw=(fl&DDSD_WIDTH)?d[3]:s->w, nh=(fl&DDSD_HEIGHT)?d[2]:s->h;
    DWORD bytes=s->bpp/8; if(!bytes)bytes=1;
    /* 只給新寬沒給 pitch：pitch 跟著寬走，留舊 pitch 會讓每列寫進下一列 */
    DWORD npitch=(fl&DDSD_PITCH)?d[4]:((fl&DDSD_WIDTH)?(((nw*bytes)+3)&~3u):s->pitch);
    HRESULT hr;
    ring(25,(DWORD)__builtin_return_address(0),nw,nh,npitch,fl,s->caps,s->w,s->h,0);
    hr=surf_resize(s,nw,nh,npitch,(fl&DDSD_LPSURFACE)?(BYTE*)d[9]:NULL,!!(fl&DDSD_LPSURFACE));
    if(hr==DD_OK)s->uniq++;
    return hr; } }
static HRESULT WINAPI Surf_SetPrivateData(void*self,const void*tag,void*data,DWORD size,DWORD f){
  Surface*s=self;(void)f; if(!tag)return DDERR_INVALIDPARAMS;
  memcpy_(s->priv_tag,tag,16); s->priv_data=data; s->priv_size=size; return DD_OK;}
static HRESULT WINAPI Surf_GetPrivateData(void*self,const void*tag,void*data,DWORD*size){
  Surface*s=self; if(!tag||!size)return DDERR_INVALIDPARAMS;
  { int i; for(i=0;i<4;i++) if(s->priv_tag[i]!=((const DWORD*)tag)[i])return DDERR_UNSUPPORTED; }
  if(!data){*size=s->priv_size;return DD_OK;}
  { DWORD n=s->priv_size; if(n>*size)n=*size; memcpy_(data,s->priv_data,n); *size=n; }
  return DD_OK;}
static HRESULT WINAPI Surf_FreePrivateData(void*self,const void*tag){
  Surface*s=self;(void)tag; s->priv_data=NULL; s->priv_size=0;
  memset_(s->priv_tag,0,16); return DD_OK;}
static HRESULT WINAPI Surf_GetUniqueness(void*self,DWORD*out){
  Surface*s=self; if(out)*out=s->uniq?s->uniq:1; return DD_OK;}
static HRESULT WINAPI Surf_ChangeUniqueness(void*self){
  Surface*s=self; TEXVER_BUMP(s); s->uniq=(s->uniq?s->uniq:1)+1; return DD_OK;}
static HRESULT WINAPI Surf_SetPriority(void*self,DWORD p){((Surface*)self)->priority=p;return DD_OK;}
static HRESULT WINAPI Surf_GetPriority(void*self,DWORD*p){if(p)*p=((Surface*)self)->priority;return DD_OK;}
static HRESULT WINAPI Surf_SetLOD(void*self,DWORD lod){((Surface*)self)->lod=lod;return DD_OK;}
static HRESULT WINAPI Surf_GetLOD(void*self,DWORD*lod){if(lod)*lod=((Surface*)self)->lod;return DD_OK;}
/* IDirectDrawSurface7-length vtable (49 slots): QI for Surface2/3/4/7
 * returns this same object, so every slot must exist. */
static void *surf_vt[]={
 (void*)Surf_QI,(void*)Surf_AddRef,(void*)Surf_Release,
 (void*)Surf_AddAttached,(void*)Surf_AddOverlayDirtyRect,
 (void*)Surf_Blt,(void*)Surf_BltBatch,(void*)Surf_BltFast,
 (void*)Surf_DeleteAttached,(void*)Surf_EnumAttached,
 (void*)Surf_EnumOverlayZOrders,(void*)Surf_Flip,
 (void*)Surf_GetAttached,(void*)Surf_GetStatus/*GetBltStatus*/,(void*)Surf_GetCaps,
 (void*)Surf_GetClipper,(void*)Surf_GetColorKey,(void*)Surf_GetDC,
 (void*)Surf_GetStatus/*GetFlipStatus*/,(void*)Surf_GetOverlayPosition,
 (void*)Surf_GetPalette,(void*)Surf_GetPixelFormat,(void*)Surf_GetSurfaceDesc,
 (void*)Surf_Initialize,(void*)Surf_IsLost,(void*)Surf_Lock,
 (void*)Surf_ReleaseDC,(void*)Surf_Restore,(void*)Surf_SetClipper,
 (void*)Surf_SetColorKey,(void*)Surf_SetOverlayPosition,
 (void*)Surf_SetPalette,(void*)Surf_Unlock,(void*)Surf_UpdateOverlay,
 (void*)Surf_UpdateOverlayDisplay,(void*)Surf_UpdateOverlayZOrder,
 /* Surface2 */ (void*)Surf_GetDDInterface,(void*)Surf_PageLock,(void*)Surf_PageUnlock,
 /* Surface3 */ (void*)Surf_SetSurfaceDesc,
 /* Surface4 */ (void*)Surf_SetPrivateData,(void*)Surf_GetPrivateData,
 (void*)Surf_FreePrivateData,(void*)Surf_GetUniqueness,(void*)Surf_ChangeUniqueness,
 /* Surface7 */ (void*)Surf_SetPriority,(void*)Surf_GetPriority,
 (void*)Surf_SetLOD,(void*)Surf_GetLOD};

/* ---- DirectDraw ---- */
static void *tex2_vt[];
static Surface *new_surface(DWORD w,DWORD h,DWORD bpp,DWORD caps){
  Surface*s=alloc(sizeof(Surface)); if(!s)return NULL; memset_(s,0,sizeof(*s));
  s->vt=surf_vt; s->tvt=tex2_vt; s->gvt=gam_vt; s->ref=1; s->w=w; s->h=h; s->bpp=bpp; s->caps=caps; s->texver=++g_texver_seq;
  /* pitch = row bytes (640 for 640x480x8). A/B 2026-12-18: pitch 768
   * (padded) and 640 both striped under 8bpp present; stripes were
   * the GDI 8bpp StretchDIBits path, not pitch (see present()). */
  s->pitch=((w*(bpp/8))+3)&~3;
  /* DIAG13: 256KB zeroed guard after pixels; present() histograms it
   * to detect writes past pitch*h (assumed-pitch overflow). */
  s->pixels=alloc(s->pitch*h+surf_guard(s));
  if(!s->pixels){ free_(s); return NULL; }
  s->pixcap=s->pitch*h;
  memset_(s->pixels,0,s->pitch*h+surf_guard(s));
  if(caps&(DDSCAPS_BACKBUFFER|DDSCAPS_PRIMARYSURFACE))surf_to_dib(s); /* 一開始就換好，指標終身不變 */
  return s;
}

/* ---- IDirect3D / IDirect3D3 / IDirect3D7 entry (2026-12-21) ----
 * DirectX completion line: games QI the DD object for IDirect3D7
 * (IID first DWORD F5049E77; IDirect3D 3BBA0080, IDirect3D3
 * BB223240) and previously got E_NOINTERFACE, so any D3D title
 * stopped at startup. This object makes the entry reachable:
 * EnumDevices reports one RGB software device, CreateDevice is
 * logged and returns DDERR_UNSUPPORTED until the device object
 * lands. Vtable slot order follows d3d.h (IDirect3D7: EnumDevices,
 * CreateDevice, CreateVertexBuffer, EnumZBufferFormats,
 * EvictManagedTextures; IDirect3D v1: Initialize, EnumDevices,
 * FindDevice, CreateDevice, CreateLight, CreateMaterial,
 * CreateViewport). One shared object; QI back to DD returns g_dd. */
typedef struct D3D { void **vt; LONG ref; } D3D;
static D3D *g_d3d;
static int iid_is_d3d(DWORD v){return v==0x3BBA0080L||v==0x6AAE1EC1L||v==0xBB223240L||v==0xF5049E77L;}
static void **d3d_vt_for(DWORD v);
static HRESULT WINAPI D3D_QI(void*self,const void*iid,void**out){
  DWORD v=iid0(iid); logmsg("D3D_QueryInterface\n");
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(iid_is_d3d(v)){ D3D*d=self; d->vt=d3d_vt_for(v);
    d->ref++; *out=self; return DD_OK; }
  if(iid_is_dd(v)&&g_dd){ g_dd->ref++; *out=g_dd; return DD_OK; }
  return E_NOINTERFACE_;
}
static DWORD WINAPI D3D_AddRef(void*self){return ++((D3D*)self)->ref;}
static DWORD WINAPI D3D_Release(void*self){D3D*d=self;
  if(--d->ref<=0){if(g_d3d==d)g_d3d=NULL;free_(d);return 0;}return d->ref;}
typedef BOOL (WINAPI *PFN_D3DEnumCb)(char*,char*,void*,void*);
/* D3DDEVICEDESC7 prefix (offsets per d3dtypes.h): dwDevCaps,
 * dpcLineCaps, dpcTriCaps, render/z bit depths, texture size
 * limits. Zero caps = minimal software device, honestly. */
static void dev_fill_caps(BYTE*d){
  int i; for(i=0;i<200;i++)d[i]=0;
  *(DWORD*)(d+116)=0x200|0x800; /* DDBD_16|DDBD_32 render */
  *(DWORD*)(d+120)=0x200|0x800; /* z-buffer depths */
  *(DWORD*)(d+124)=1; *(DWORD*)(d+128)=1;
  *(DWORD*)(d+132)=1024; *(DWORD*)(d+136)=1024;
  *(DWORD*)(d+140)=1024; *(DWORD*)(d+144)=1024;
  *(DWORD*)(d+180)=0x3FFFFFFL; /* textureOpCaps incl. bump */
  *(WORD*)(d+184)=8; *(WORD*)(d+186)=8; /* blend stages/simult. */
}
static HRESULT WINAPI D3D_EnumDevices(void*self,void*cb,void*ctx){
  static BYTE desc[512]; (void)self;
  logmsg("D3D_EnumDevices\n");
  dev_fill_caps(desc);
  if(cb)((PFN_D3DEnumCb)cb)((char*)"RGB Emulation",
    (char*)"Wine-on-wasm RGB software device",desc,ctx);
  return DD_OK;
}
/* IDirect3D/2/3 的 EnumDevices 回呼是 6 個參數（guid,desc,name,hwDesc,helDesc,ctx），
 * 與 IDirect3D7 的 4 個不同；用錯形式會弄壞遊戲堆疊。回報一個硬體「Direct3D HAL」
 * （實際由橋接轉給顯示卡），D3DDEVICEDESC 共 252 位元組。 */
typedef HRESULT (WINAPI *PFN_D3DEnumCb3)(void*,char*,char*,void*,void*,void*);
static const DWORD IID_HAL[4]={0x84E63DE0u,0x11CF46AAu,0x00006F81u,0x6E1520C0u};
static void prim_fill(DWORD*c){ /* D3DPRIMCAPS，56 位元組 */
  c[0]=56; c[1]=0x70|0x02; /* CULLNONE/CW/CCW、MASKZ */
  c[2]=0x0181|0x10; /* DITHER、ZTEST、FOGVERTEX、SUBPIXEL */
  c[3]=0xFF; c[4]=0x1FFF; c[5]=0x1FFF; c[6]=0xFF;
  c[7]=0x000A000A|0x4208; /* 平面／高洛德色彩、透明度、霧 */
  c[8]=0x01|0x04|0x08; c[9]=0x3F; c[10]=0xFF; c[11]=0x1F; c[12]=32; c[13]=32;
}
static void dev3_fill(BYTE*d){
  int i; DWORD*w=(DWORD*)d; for(i=0;i<63;i++)w[i]=0;
  w[0]=252; w[1]=0x7FF; w[2]=2; /* D3DCOLOR_RGB */
  w[3]=0x1|0x40|0x400|0x800|0x8000|0x10000; /* 浮點深度排序、貼圖記憶體、DrawPrimitive、HWTRANSFORMLESS 光柵 */
  w[4]=8; w[5]=1; w[6]=1;
  w[7]=16; w[8]=7; w[9]=1; w[10]=8;
  prim_fill(w+11); prim_fill(w+25);
  w[39]=0x400; w[40]=0x400; w[41]=0; w[42]=65535; /* 16 位元成像與深度 */
  w[43]=1; w[44]=1; w[45]=1024; w[46]=1024;
  w[47]=1; w[48]=1; w[49]=32; w[50]=32;
  w[51]=2048; w[52]=0; w[53]=1;
  w[59]=1; w[60]=8; w[61]=0x3FFFF; *(WORD*)(d+248)=2; *(WORD*)(d+250)=2;
}
static HRESULT WINAPI D3D_EnumDevices3(void*self,void*cb,void*ctx){
  static BYTE hw[252], hel[252]; static DWORD guid[4]; int i; (void)self;
  logmsg("D3D_EnumDevices3\n");
  if(!cb)return DDERR_INVALIDPARAMS;
  for(i=0;i<4;i++)guid[i]=IID_HAL[i];
  dev3_fill(hw); for(i=0;i<252;i++)hel[i]=0; *(DWORD*)hel=252;
  ((PFN_D3DEnumCb3)cb)(guid,
    (char*)"Microsoft Direct3D Hardware acceleration through Direct3D HAL",
    (char*)"Direct3D HAL",hw,hel,ctx);
  return DD_OK;
}
/* ---- IDirect3DDevice7 skeleton (2026-12-21) ----
 * CreateDevice now returns a real device object: full 49-slot
 * vtable in d3d.h order, state recording (render/texture-stage
 * states, transforms, material, lights, viewport, textures,
 * render target), scene/draw/clear counters logged. No rasterizer
 * yet: Draw* are counted, not drawn -- the next step is a software
 * triangle path into the render-target surface. QI accepts only
 * IDirect3DDevice7 (F5049E79); older device layouts differ and
 * return E_NOINTERFACE instead of a wrong-shaped vtable. */
/* ---- IDirect3DVertexBuffer7 (2026-12-21) ----
 * System-memory vertex buffer: Lock hands out the real allocation,
 * DrawPrimitiveVB / DrawIndexedPrimitiveVB feed the software
 * rasterizer with the buffer FVF (XYZRHW path; untransformed XYZ
 * still counts only until transform+lighting lands).
 * ProcessVertices copies same-FVF vertices (no transform yet);
 * Optimize is a no-op (already system memory). Slot order and IIDs
 * per d3d.h: Lock/Unlock/ProcessVertices/GetVertexBufferDesc/
 * Optimize/ProcessVerticesStrided; VB7 f5049e7d, VB (DX6) 7a503555
 * shares the 8-slot prefix. */
static int fvf_stride(DWORD fvf){
  static const BYTE pos[8]={0,3,4,4,5,6,7,8};
  int n=pos[(fvf>>1)&7],i,sets=(fvf>>8)&0xF;
  if(fvf&0x010)n+=3; /* NORMAL */
  if(fvf&0x020)n+=1; /* PSIZE */
  if(fvf&0x040)n+=1; /* DIFFUSE */
  if(fvf&0x080)n+=1; /* SPECULAR */
  for(i=0;i<sets;i++){ int c=(fvf>>(16+2*i))&3;
    n+=(c==0)?2:(c==1)?3:(c==2)?4:1; }
  return n*4; }
typedef struct VBuf { void **vt; LONG ref; DWORD caps,fvf,num,stride;
  BYTE *data; } VBuf;
static void *vb_vt[];
static HRESULT WINAPI VB_QI(void*self,const void*iid,void**out){
  DWORD v=iid0(iid); logmsg("VB_QueryInterface\n");
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(v==0xF5049E7DL||v==0x7A503555L||v==0){
    ((VBuf*)self)->ref++; *out=self; return DD_OK; }
  return E_NOINTERFACE_; }
static DWORD WINAPI VB_AddRef(void*self){return ++((VBuf*)self)->ref;}
static DWORD WINAPI VB_Release(void*self){VBuf*b=self;
  if(--b->ref<=0){ free_(b->data); free_(b); return 0; } return b->ref; }
static HRESULT WINAPI VB_Lock(void*self,DWORD flags,void**out,DWORD*size){
  VBuf*b=self; (void)flags;
  if(!out)return DDERR_INVALIDPARAMS;
  *out=b->data; if(size)*size=b->num*b->stride; return DD_OK; }
static HRESULT WINAPI VB_Unlock(void*self){(void)self;return DD_OK;}
static int vb_transform(VBuf*b,DWORD dstI,DWORD count,VBuf*s,DWORD srcI,void*dev,DWORD op);
static HRESULT WINAPI VB_ProcessVertices(void*self,DWORD op,DWORD dstI,
    DWORD count,void*srcV,DWORD srcI,void*dev,DWORD flags){
  VBuf*b=self,*s=(VBuf*)srcV; DWORD i;
  (void)flags;
  lognum("VB_ProcessVertices count=",(LONG)count);
  if(!s||!s->data)return DD_OK;
  if(vb_transform(b,dstI,count,s,srcI,dev,op))return DD_OK; /* XYZ → XYZRHW */
  if(s->stride!=b->stride)return DD_OK;
  for(i=0;i<count;i++){ DWORD di=dstI+i,si=srcI+i;
    if(di>=b->num||si>=s->num)break;
    memcpy_(b->data+di*b->stride,s->data+si*s->stride,b->stride); }
  return DD_OK; }
static HRESULT WINAPI VB_GetDesc(void*self,void*desc){
  VBuf*b=self; DWORD*d=(DWORD*)desc;
  if(!d)return DDERR_INVALIDPARAMS;
  d[0]=16; d[1]=b->caps; d[2]=b->fvf; d[3]=b->num; return DD_OK; }
static HRESULT WINAPI VB_Optimize(void*self,void*dev,DWORD flags){
  (void)self;(void)dev;(void)flags; return DD_OK; }
/* D3DDRAWPRIMITIVESTRIDEDDATA（位置、法線、漫射、鏡面、貼圖座標 0..7，每項是指標＋跨距）收成一般的交錯頂點 */
static BYTE*strided_gather(DWORD fvf,const void*data,DWORD start,DWORD count,DWORD*outStride){
  const DWORD*sd=data; DWORD part[12],size[12],n=0,i,k,stride=0,pos=fvf&0x00E; BYTE*v,*o;
  if(!sd||!count||(pos!=0x002&&pos!=0x004))return NULL;
  part[n]=0; size[n++]=pos==0x004?16:12;
  if(fvf&0x010){ part[n]=1; size[n++]=12; }
  if(fvf&0x020){ part[n]=12; size[n++]=4; } /* 保留欄：填 0 */
  if(fvf&0x040){ part[n]=2; size[n++]=4; }
  if(fvf&0x080){ part[n]=3; size[n++]=4; }
  { static const BYTE tsz[4]={2,3,4,1}; DWORD sets=(fvf>>8)&0xF; if(sets>8)sets=8;
    for(k=0;k<sets;k++){ part[n]=4+k; size[n++]=tsz[(fvf>>(16+2*k))&3]*4; } }
  for(k=0;k<n;k++)stride+=size[k];
  v=alloc(stride*count); if(!v)return NULL; memset_(v,0,stride*count); o=v;
  for(i=0;i<count;i++)for(k=0;k<n;k++){ if(part[k]<12){ const BYTE*p=(const BYTE*)sd[part[k]*2];
      if(p)memcpy_(o,p+(start+i)*sd[part[k]*2+1],size[k]); } o+=size[k]; }
  *outStride=stride; return v; }
static HRESULT WINAPI VB_ProcessVerticesStrided(void*self,DWORD op,
    DWORD dstI,DWORD count,void*data,DWORD fvf,void*dev,DWORD flags){ VBuf tmp; (void)flags;
  lognum("VB_ProcessVerticesStrided count=",(LONG)count);
  memset_(&tmp,0,sizeof(tmp)); tmp.fvf=fvf; tmp.num=count;
  tmp.data=strided_gather(fvf,data,0,count,&tmp.stride);
  if(tmp.data){ vb_transform((VBuf*)self,dstI,count,&tmp,0,dev,op); free_(tmp.data); }
  return DD_OK; }
static void *vb_vt[]={(void*)VB_QI,(void*)VB_AddRef,(void*)VB_Release,
  (void*)VB_Lock,(void*)VB_Unlock,(void*)VB_ProcessVertices,
  (void*)VB_GetDesc,(void*)VB_Optimize,
  (void*)VB_ProcessVerticesStrided};

typedef struct Dev { void **vt; LONG ref; void *surf; int inScene;
  DWORD draws, verts, clears, px;
  DWORD rs[256]; DWORD tss[8][32]; void *tex[8]; DWORD tblend; /* 舊式 TEXTUREMAPBLEND（0＝未用） */
  DWORD lightEnable[16]; BYTE lights[16][104];
  BYTE material[68]; BYTE viewport[40]; DWORD mats[16][16];
  float vclip[4]; int vclipOn; /* D3D3／6 視埠的裁剪範圍 x、y（上緣）、寬、高；D3D7 視埠沒有，不啟用 */
  DWORD clipPlanes[6][4];
  float *zbuf; DWORD zw,zh; int zWriteSet; DWORD curFvf;
  BYTE *sbuf; DWORD sw,sh;
  void *vp3; DWORD ls[16]; /* IDirect3DDevice3：目前視埠、光照狀態 */
  DWORD clipStatus[8]; void *blocks[64]; void *rec; void *vps[8];
} Dev;
static void *dev_vt[];
static HRESULT WINAPI Dev_QI(void*self,const void*iid,void**out){
  DWORD v=iid0(iid); logmsg("Dev_QueryInterface\n");
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(v==0xF5049E79L||v==0){ ((Dev*)self)->ref++; *out=self; return DD_OK; }
  if(iid_is_d3d(v)&&g_d3d){ g_d3d->ref++; *out=g_d3d; return DD_OK; }
  if(iid_is_dd(v)&&g_dd){ g_dd->ref++; *out=g_dd; return DD_OK; }
  return E_NOINTERFACE_;
}
static DWORD WINAPI Dev_AddRef(void*self){return ++((Dev*)self)->ref;}
static DWORD WINAPI Dev_Release(void*self){Dev*d=self;
  if(--d->ref<=0){ lognum("Dev_Release draws=",(LONG)d->draws);
    lognum("Dev_Release verts=",(LONG)d->verts);
    lognum("Dev_Release px=",(LONG)d->px);
    if(d->zbuf){ gpu_discard(d->zbuf,d->zw*d->zh*4); free_(d->zbuf); } if(d->sbuf)free_(d->sbuf);
    free_(d); return 0; }
  return d->ref;}
static HRESULT WINAPI Dev_GetCaps(void*self,void*caps){(void)self;
  logmsg("Dev_GetCaps\n"); if(caps)dev_fill_caps((BYTE*)caps); return DD_OK;}
typedef HRESULT (WINAPI *PFN_TexFmtCb)(void*,void*);
static HRESULT WINAPI Dev_EnumTextureFormats(void*self,void*cb,void*ctx){
  static DWORD fmt[8]; int k; (void)self;
  logmsg("Dev_EnumTextureFormats\n"); if(!cb)return DDERR_INVALIDPARAMS;
  for(k=0;k<2;k++){ int i; for(i=0;i<8;i++)fmt[i]=0;
    fmt[0]=32; /* dwSize */
    if(k==0){ fmt[1]=0x40|0x1; fmt[2]=32; /* RGB|ALPHAPIXELS */
      fmt[3]=0x00FF0000L; fmt[4]=0x0000FF00L; fmt[5]=0x000000FFL;
      fmt[6]=0xFF000000L; }
    else { fmt[1]=0x40; fmt[2]=16;
      fmt[3]=0xF800; fmt[4]=0x07E0; fmt[5]=0x001F; }
    if(((PFN_TexFmtCb)cb)(fmt,ctx)!=DD_OK)break; }
  return DD_OK;
}
static HRESULT WINAPI Dev_BeginScene(void*self){Dev*d=self;
  d->inScene=1; logmsg("Dev_BeginScene\n"); return DD_OK;}
static HRESULT WINAPI Dev_EndScene(void*self){Dev*d=self;
  d->inScene=0; ring_flush(); logmsg("Dev_EndScene\n"); return DD_OK;}
static HRESULT WINAPI Dev_GetDirect3D(void*self,void**out){(void)self;
  if(!out)return DDERR_INVALIDPARAMS;
  if(g_d3d)g_d3d->ref++; *out=g_d3d; return DD_OK;}
static HRESULT WINAPI Dev_SetRenderTarget(void*self,void*surf,DWORD flags){
  Dev*d=self; (void)flags; d->surf=surf;
  logmsg("Dev_SetRenderTarget\n"); return DD_OK;}
static HRESULT WINAPI Dev_GetRenderTarget(void*self,void**out){Dev*d=self;
  if(!out)return DDERR_INVALIDPARAMS; *out=d->surf; return DD_OK;}
/* ---- software rasterizer, step 1 (2026-12-21) ----
 * Clear really fills the render target; DrawPrimitive /
 * DrawIndexedPrimitive rasterize pre-transformed (D3DFVF_XYZRHW)
 * points/lines/triangles with Gouraud diffuse into the target
 * surface (32bpp ARGB / 16bpp 565 / 8bpp low byte); untransformed
 * XYZ vertices go through world/view/projection + viewport (no
 * polygon clipping: a primitive with a behind-eye vertex is
 * skipped whole; no lighting -- diffuse or white). Stage-0
 * texture sampling + alpha test/blending below. Texcoords/
 * colors are perspective-correct via vertex rhw (iw). Honest
 * limits: strided draws count
 * only (VB draws rasterize). */
static DWORD surf_color(Surface*s,DWORD argb){
  if(s->bpp==16){ DWORD r=(argb>>16)&255,g=(argb>>8)&255,b=argb&255;
    return ((r>>3)<<11)|((g>>2)<<5)|(b>>3); }
  if(s->bpp==8)return argb&255;
  return argb; }
static void surf_put(Surface*s,int x,int y,DWORD argb){
  BYTE*p; if(x<0||y<0||x>=(int)s->w||y>=(int)s->h)return;
  p=s->pixels+y*s->pitch;
  if(s->bpp==32)((DWORD*)p)[x]=argb;
  else if(s->bpp==16)((WORD*)p)[x]=(WORD)surf_color(s,argb);
  else p[x]=(BYTE)argb; }
static void surf_fill_rect(Surface*s,int x1,int y1,int x2,int y2,DWORD argb){
  int y; DWORD pat,c=surf_color(s,argb);
  if(x1<0)x1=0; if(y1<0)y1=0;
  if(x2>(int)s->w)x2=(int)s->w; if(y2>(int)s->h)y2=(int)s->h;
  if(x2<=x1||y2<=y1)return;
  pat=(s->bpp==32)?c:(s->bpp==16?(c|(c<<16)):(c|(c<<8)|(c<<16)|(c<<24)));
  { DWORD bp=s->bpp==32?4:(s->bpp==16?2:1),row=s->w*bp; /* 整列且列與列相接：一次填完整塊 */
    if(x1==0&&x2==(int)s->w&&(DWORD)s->pitch==row){ fill_pat(s->pixels+y1*s->pitch,pat,row*(y2-y1)); return; } }
  for(y=y1;y<y2;y++){ BYTE*p=s->pixels+y*s->pitch;
    if(s->bpp==32)fill_pat(p+x1*4,pat,(x2-x1)*4);
    else if(s->bpp==16)fill_pat(p+x1*2,pat,(x2-x1)*2);
    else fill_pat(p+x1,pat,x2-x1); } }
typedef struct { float x,y,z,ff,iw; DWORD c,sp; int ok; /* iw=rhw=1/w，透視校正用；<=0 當 1 */ /* sp: 鏡面色（SPECULARENABLE 時加在貼圖結果上） */
  float tu[8],tv[8]; /* per-stage texcoords */
  float cd[6]; } RVtx; /* cd: user clip-plane distances */
/* ---- multi-stage texture blending (2026-12-22) ----
 * All 8 stages really sampled and combined in order:
 * CURRENT starts as diffuse; each stage's COLOROP/ALPHAOP
 * combines TEXTURE/DIFFUSE/CURRENT/TFACTOR args (COMPLEMENT
 * and ALPHAREPLICATE modifiers honored; SPECULAR arg falls
 * back to diffuse, no separate specular color is carried).
 * Ops: DISABLE (ends the chain), SELECTARG1/2, MODULATE,
 * MODULATE2X/4X, ADD, ADDSIGNED/2X, SUBTRACT, ADDSMOOTH,
 * BLENDDIFFUSE/TEXTURE/FACTOR/CURRENTALPHA,
 * BLENDTEXTUREALPHAPM, PREMODULATE, MODULATEALPHA_ADDCOLOR,
 * MODULATECOLOR_ADDALPHA, MODULATEINVALPHA_ADDCOLOR,
 * MODULATEINVCOLOR_ADDALPHA, DOTPRODUCT3, MULTIPLYADD and
 * LERP (COLORARG0/ALPHAARG0). BUMPENVMAP(22) perturbs the
 * NEXT stage's texcoords: bump texel R/G are signed Du/Dv
 * (int8/128; no V8U8 surface format is advertised, so the
 * 32bpp ARGB texel carries them), offset =
 * (Du*M00+Dv*M10, Du*M01+Dv*M11) with BUMPENVMAT00/01/10/11
 * (TSS 7..10, float bits); the stage passes ARG2 through.
 * BUMPENVMAPLUMINANCE(23) additionally scales ARG2 rgb by
 * clamp(BUMPENVLSCALE*B/255+BUMPENVLOFFSET) (TSS 22/23,
 * B = bump texel blue). Perturbation applies once, to the
 * immediately following stage's sample.
 * Per stage: FVF texcoord set via TEXCOORDINDEX (or TCI
 * generation), texture transform matrix, ADDRESSU/V
 * wrap/mirror/clamp, MAG/MIN POINT or LINEAR (bilinear),
 * texel 32bpp ARGB / 16bpp 565 / 8bpp palette. Unset
 * COLOROP: stage 0 defaults MODULATE (diffuse passes when
 * no texture bound), stages 1..7 default DISABLE. Arg
 * defaults TEXTURE/CURRENT are set at CreateDevice. */
static int tex_floor(float f){ int i=(int)f; if(f<(float)i)i--; return i; }
static float tex_addr(float u,DWORD mode){
  if(mode==3||mode==4){ if(u<0)return 0; if(u>1)return 1; return u; } /* CLAMP；BORDER 的界外由呼叫端回邊框色 */
  if(mode==5){ if(u<0)u=-u; return u>1?1:u; }               /* MIRRORONCE：鏡射一次後夾住 */
  if(mode==2){ float t=u-2.0f*(float)tex_floor(u*0.5f);    /* MIRROR */
    return t>1.0f?2.0f-t:t; }
  return u-(float)tex_floor(u); }                            /* WRAP */
static DWORD chan(DWORD v,DWORD m){ /* 依遮罩取出並放大到 8 位元 */
  int sh=0; DWORD top; if(!m)return 0; while(!((m>>sh)&1))sh++; top=m>>sh;
  return ((v&m)>>sh)*255/top; }
static DWORD surf_texel(Surface*t,int x,int y){
  BYTE*p; if(x<0)x=0; if(y<0)y=0;
  if(x>=(int)t->w)x=(int)t->w-1; if(y>=(int)t->h)y=(int)t->h-1;
  p=t->pixels+y*t->pitch;
  if(t->bpp==32)return ((DWORD*)p)[x];
  if(t->pff&&!(t->pff&0x20/*PAL8*/)){
    DWORD v=(t->bpp==16)?((WORD*)p)[x]:p[x];
    if(t->pff&0x20000){ DWORD l=v&255, a=(t->pff&1)?(v>>8)&255:255; /* L8／AL88 */
      return (a<<24)|(l<<16)|(l<<8)|l; }
    if(!(t->bpp==16&&t->gm==0x07E0))
      return (t->am?chan(v,t->am)<<24:0xFF000000)|(chan(v,t->rm)<<16)|(chan(v,t->gm)<<8)|chan(v,t->bm); }
  if(t->bpp==16){ DWORD v=((WORD*)p)[x];
    return 0xFF000000|(((v>>11)&31)*255/31<<16)|(((v>>5)&63)*255/63<<8)|((v&31)*255/31); }
  if(t->bpp==8&&t->pal){ DWORD e=t->pal->entries[p[x]];
    return 0xFF000000|((e&255)<<16)|(e&0xFF00)|((e>>16)&255); }
  return 0xFFFFFFFF; }
static DWORD dev_sample_tex(Dev*d,int stage,float u,float v){
  Surface*t=(Surface*)d->tex[stage]; DWORD au,av;
  if(!t||!t->pixels||!t->w||!t->h)return 0xFFFFFFFF;
  au=d->tss[stage][13]?d->tss[stage][13]:d->tss[stage][12];
  av=d->tss[stage][14]?d->tss[stage][14]:d->tss[stage][12];
  if((au==4&&(u<0||u>1))||(av==4&&(v<0||v>1)))return d->tss[stage][15]; /* BORDERCOLOR */
  u=tex_addr(u,au); v=tex_addr(v,av);
  if(d->tss[stage][16]==2||d->tss[stage][17]==2){ /* LINEAR: bilinear */
    float fx=u*(float)t->w-0.5f, fy=v*(float)t->h-0.5f;
    int x0=tex_floor(fx),y0=tex_floor(fy),ch; float tx=fx-(float)x0,ty=fy-(float)y0;
    DWORD c00=surf_texel(t,x0,y0),c10=surf_texel(t,x0+1,y0);
    DWORD c01=surf_texel(t,x0,y0+1),c11=surf_texel(t,x0+1,y0+1),out=0;
    for(ch=0;ch<4;ch++){ int sh=ch*8;
      float a=(float)((c00>>sh)&255)*(1-tx)+(float)((c10>>sh)&255)*tx;
      float b=(float)((c01>>sh)&255)*(1-tx)+(float)((c11>>sh)&255)*tx;
      out|=(DWORD)(a*(1-ty)+b*ty+0.5f)<<sh; }
    return out; }
  return surf_texel(t,(int)(u*(float)t->w),(int)(v*(float)t->h)); }
static DWORD tex_arg(Dev*d,DWORD sel,DWORD tex,DWORD diffuse,DWORD current){
  DWORD v;
  switch(sel&0xF){
    case 2: v=tex; break;              /* TEXTURE */
    case 1: v=current; break;          /* CURRENT */
    case 3: v=d->rs[60]; break;        /* TFACTOR */
    default: v=diffuse; break; }       /* DIFFUSE / SPECULAR */
  if(sel&0x20){ DWORD a=v>>24;         /* ALPHAREPLICATE */
    v=(a<<24)|(a<<16)|(a<<8)|a; }
  if(sel&0x10)v^=0xFFFFFFFFL;          /* COMPLEMENT */
  return v; }
static DWORD tex_combine(DWORD op,DWORD a1,DWORD a2,DWORD a0,
    DWORD da,DWORD ta,DWORD ca,DWORD fa){
  DWORD out=0; int ch;
  if(op==2)return a1;                  /* SELECTARG1 */
  if(op==3)return a2;                  /* SELECTARG2 */
  if(op==22||op==23)return a2;         /* BUMPENVMAP: no perturb yet */
  if(op==24){                          /* DOTPRODUCT3 */
    int s=0; DWORD v;
    for(ch=0;ch<3;ch++){ int sh=ch*8;
      s+=((int)((a1>>sh)&255)-128)*((int)((a2>>sh)&255)-128); }
    s=s*4/255+128; if(s<0)s=0; if(s>255)s=255; v=(DWORD)s;
    return (((a1>>24)*(a2>>24)/255)<<24)|(v<<16)|(v<<8)|v; }
  for(ch=0;ch<4;ch++){ int sh=ch*8;
    int x=(int)((a1>>sh)&255),y=(int)((a2>>sh)&255),
        z=(int)((a0>>sh)&255),v;
    switch(op){
      case 5: v=x*y/255*2; break;                 /* MODULATE2X */
      case 6: v=x*y/255*4; break;                 /* MODULATE4X */
      case 7: v=x+y; break;                       /* ADD */
      case 8: v=x+y-128; break;                   /* ADDSIGNED */
      case 9: v=(x+y-128)*2; break;               /* ADDSIGNED2X */
      case 10: v=x-y; break;                      /* SUBTRACT */
      case 11: v=x+y-x*y/255; break;              /* ADDSMOOTH */
      case 12: v=(x*(int)da+y*(255-(int)da))/255; break;
      case 13: v=(x*(int)ta+y*(255-(int)ta))/255; break;
      case 14: v=(x*(int)fa+y*(255-(int)fa))/255; break;
      case 16: v=(x*(int)ca+y*(255-(int)ca))/255; break;
      case 15: case 17:                           /* BLENDTEXTUREALPHAPM
                                                     / PREMODULATE */
        v=x+y*(255-(int)(a1>>24))/255; break;
      case 18: v=(ch==3)?y:x+y*(int)(a1>>24)/255; break;
      case 19: v=(ch==3)?x+y:x*y/255; break;
      case 20: v=(ch==3)?y:x+y*(255-(int)(a1>>24))/255; break;
      case 21: v=(ch==3)?x+y:x*(255-y)/255; break;
      case 25: v=z+x*y/255; break;                /* MULTIPLYADD */
      case 26: v=(z*x+(255-z)*y)/255; break;      /* LERP */
      default: v=x*y/255; break; }                /* MODULATE */
    if(v<0)v=0; if(v>255)v=255; out|=(DWORD)v<<sh; }
  return out; }
/* Integer fixed-point for the bump path: per-pixel float math
 * in the shim escapes to the interpreter (x87 ops are not
 * JIT-translated), so decode float bits with integer shifts.
 * fbits_fixed(v,frac) = round-ish(value * 2^frac). */
static int fbits_fixed(DWORD v,int frac){
  int e=(int)((v>>23)&255)-127, sh; DWORD m; int r;
  if(e<-30)return 0; if(e>20)e=20;
  m=(v&0x7FFFFFL)|0x800000L; sh=e-23+frac;
  r=(sh>=0)?(int)(m<<sh):(int)(m>>(-sh));
  return (v&0x80000000L)?-r:r; }
static int tex_addr_fixed(int u,DWORD mode){ /* u in 1/65536 */
  if(mode==5){ if(u<0)u=-u; return u>65535?65535:u; }       /* MIRRORONCE */
  if(mode==3||mode==4){ if(u<0)return 0; if(u>65535)return 65535; return u; }
  if(mode==2){ int t=u%131072; if(t<0)t+=131072;
    return t>65536?131072-t:t; }              /* MIRROR */
  u%=65536; if(u<0)u+=65536; return u; }      /* WRAP */
static DWORD dev_sample_tex_perturbed(Dev*d,int stage,float fu,float fv,
    int pdu,int pdv){ /* pdu/pdv in 1/65536 of UV */
  Surface*t=(Surface*)d->tex[stage]; DWORD au,av; int u,v;
  if(!t||!t->pixels||!t->w||!t->h)return 0xFFFFFFFF;
  if(d->tss[stage][16]==2||d->tss[stage][17]==2) /* LINEAR: float path */
    return dev_sample_tex(d,stage,
      fu+(float)pdu/65536.0f,fv+(float)pdv/65536.0f);
  au=d->tss[stage][13]?d->tss[stage][13]:d->tss[stage][12];
  av=d->tss[stage][14]?d->tss[stage][14]:d->tss[stage][12];
  { union{ float f; DWORD u; }cv; cv.f=fu; u=fbits_fixed(cv.u,16)+pdu;
    cv.f=fv; v=fbits_fixed(cv.u,16)+pdv; }
  if((au==4&&(u<0||u>65536))||(av==4&&(v<0||v>65536)))return d->tss[stage][15];
  u=tex_addr_fixed(u,au); v=tex_addr_fixed(v,av);
  return surf_texel(t,u*(int)t->w/65536,v*(int)t->h/65536); }
static DWORD dev_shade(Dev*d,DWORD diffuse,float*tu,float*tv){
  DWORD current=diffuse; int stage; int pdu=0,pdv=0;
  for(stage=0;stage<8;stage++){
    DWORD cop=d->tss[stage][1],aop=d->tss[stage][4];
    DWORD tex,arg1,arg2,arg0,rgb,alpha;
    if(cop==1)break;                   /* DISABLE ends the chain */
    if(stage>0&&cop==0)break;          /* unset above 0 = disabled */
    if(stage==0&&cop==0&&!d->tex[0])continue; /* diffuse to stage 1 */
    tex=(pdu||pdv)?dev_sample_tex_perturbed(d,stage,tu[stage],tv[stage],pdu,pdv)
                   :dev_sample_tex(d,stage,tu[stage],tv[stage]);
    pdu=0; pdv=0;
    arg1=tex_arg(d,d->tss[stage][2],tex,diffuse,current);
    arg2=tex_arg(d,d->tss[stage][3],tex,diffuse,current);
    arg0=tex_arg(d,d->tss[stage][26],tex,diffuse,current);
    rgb=tex_combine(cop?cop:4,arg1,arg2,arg0,
      diffuse>>24,tex>>24,current>>24,d->rs[60]>>24)&0x00FFFFFF;
    if(cop==22||cop==23){ /* bump: perturb next stage (fixed) */
      int du=(int)(signed char)(tex>>16);   /* -128..127 */
      int dv=(int)(signed char)(tex>>8);
      /* offset(1/65536) = du/128 * M ; M fixed 1/256 */
      pdu=2*(du*fbits_fixed(d->tss[stage][7],8)
            +dv*fbits_fixed(d->tss[stage][9],8));
      pdv=2*(du*fbits_fixed(d->tss[stage][8],8)
            +dv*fbits_fixed(d->tss[stage][10],8));
      if(cop==23){ int lum=fbits_fixed(d->tss[stage][22],8)*(int)(tex&255)/255
          +fbits_fixed(d->tss[stage][23],8); int ch; DWORD scaled=0;
        if(lum<0)lum=0; if(lum>256)lum=256;
        for(ch=0;ch<3;ch++){ int sh=ch*8;
          scaled|=(DWORD)(((rgb>>sh)&255)*(DWORD)lum/256)<<sh; }
        rgb=scaled; } }
    if(aop==1)alpha=current&0xFF000000;          /* DISABLE: pass */
    else if(aop==0&&stage>0)alpha=current&0xFF000000;
    else { DWORD aa1=tex_arg(d,d->tss[stage][5],tex,diffuse,current);
      DWORD aa2=tex_arg(d,d->tss[stage][6],tex,diffuse,current);
      DWORD aa0=tex_arg(d,d->tss[stage][27],tex,diffuse,current);
      alpha=tex_combine(aop?aop:4,aa1,aa2,aa0,
        diffuse>>24,tex>>24,current>>24,d->rs[60]>>24)&0xFF000000; }
    if(!d->tex[stage]){ /* 沒綁貼圖卻取用貼圖＝該運算停用，沿用目前值。原本當白色不透明，半透明遮罩畫成全黑全紅 */
      DWORD c1=d->tss[stage][2]&0xF,c2=d->tss[stage][3]&0xF,p1=d->tss[stage][5]&0xF,p2=d->tss[stage][6]&0xF;
      if(cop==2?c1==2:cop==3?c2==2:(c1==2||c2==2))rgb=current&0x00FFFFFF;
      if(aop==2?p1==2:aop==3?p2==2:(p1==2||p2==2))alpha=current&0xFF000000; }
    current=alpha|rgb; }
  return current; }

/* ---- z-buffer (2026-12-21) ----
 * EnumZBufferFormats advertises D16/D32; the device keeps a float
 * depth buffer sized to the render target (allocated lazily,
 * cleared to the Clear z value, default 1.0). Depth test runs
 * only when the game enables it: D3DRENDERSTATE_ZENABLE(7)!=0,
 * ZFUNC(23) default LESSEQUAL, ZWRITEENABLE(14) default on until
 * explicitly set. Painter-order titles that never set
 * ZENABLE see byte-identical raster behavior. */
static float *dev_zbuf(Dev*d,Surface*s){
  if(!s||!s->w||!s->h)return NULL;
  if(d->zbuf&&d->zw==s->w&&d->zh==s->h)return d->zbuf;
  if(d->zbuf){ gpu_discard(d->zbuf,d->zw*d->zh*4); free_(d->zbuf); }
  d->zbuf=(float*)alloc(s->w*s->h*4); d->zw=s->w; d->zh=s->h;
  if(d->zbuf){ DWORD i,n=s->w*s->h; for(i=0;i<n;i++)d->zbuf[i]=1.0f; }
  return d->zbuf; }
/* ---- stencil (2026-12-22) ----
 * 8-bit stencil buffer sized to the render target, allocated
 * lazily, cleared by D3DCLEAR_STENCIL(4) to the Clear stencil
 * value. STENCILENABLE(52), STENCILFAIL(53)/STENCILZFAIL(54)/
 * STENCILPASS(55) D3DSTENCILOP (KEEP1 ZERO2 REPLACE3 INCRSAT4
 * DECRSAT5 INVERT6 INCR7 DECR8), STENCILFUNC(56) D3DCMP,
 * STENCILREF(57), STENCILMASK(58), STENCILWRITEMASK(59).
 * Defaults (set at CreateDevice): ops KEEP, func ALWAYS, ref 0,
 * masks 0xFF. Test compares (ref&mask) against (stored&mask);
 * ops write through the write mask. Order in dev_put: alpha
 * test, stencil test (sfail op), depth test (zfail op), then
 * pass op + fog/blend/write. EnumZBufferFormats also advertises
 * D24S8. Single-sided only (D3D7 has no two-sided stencil). */
static BYTE *dev_sbuf(Dev*d,Surface*s){
  if(!s||!s->w||!s->h)return NULL;
  if(d->sbuf&&d->sw==s->w&&d->sh==s->h)return d->sbuf;
  if(d->sbuf)free_(d->sbuf);
  d->sbuf=(BYTE*)alloc(s->w*s->h); d->sw=s->w; d->sh=s->h;
  if(d->sbuf){ DWORD i,n=s->w*s->h; for(i=0;i<n;i++)d->sbuf[i]=0; }
  return d->sbuf; }
static int dev_cmp(DWORD fn,DWORD a,DWORD b){
  switch(fn){
    case 1: return 0;                 /* NEVER */
    case 2: return a<b;               /* LESS */
    case 3: return a==b;              /* EQUAL */
    case 4: return a<=b;              /* LESSEQUAL */
    case 5: return a>b;               /* GREATER */
    case 6: return a!=b;              /* NOTEQUAL */
    case 7: return a>=b;              /* GREATEREQUAL */
    default: return 1; } }            /* ALWAYS */
static void dev_stencil_op(Dev*d,BYTE*p,DWORD op){
  DWORD v=*p, nv=v;
  switch(op){
    case 2: nv=0; break;                       /* ZERO */
    case 3: nv=d->rs[57]&255; break;           /* REPLACE */
    case 4: nv=v<255?v+1:255; break;           /* INCRSAT */
    case 5: nv=v>0?v-1:0; break;               /* DECRSAT */
    case 6: nv=(~v)&255; break;                /* INVERT */
    case 7: nv=(v+1)&255; break;               /* INCR */
    case 8: nv=(v-1)&255; break;               /* DECR */
    default: return; }                         /* KEEP */
  { DWORD wm=d->rs[59]&255;
    *p=(BYTE)((v&~wm)|(nv&wm)); } }
static int dev_zpass(Dev*d,Surface*s,int x,int y,float z){
  float *zb,*p; DWORD fn;
  if(!d->rs[7])return 1; /* ZENABLE off: painter order */
  if(x<0||y<0||x>=(int)s->w||y>=(int)s->h)return 0;
  zb=dev_zbuf(d,s); if(!zb)return 1;
  p=&zb[y*s->w+x]; fn=d->rs[23]?d->rs[23]:4; /* ZFUNC, def LESSEQUAL */
  switch(fn){
    case 1: return 0;                 /* NEVER */
    case 2: if(!(z<*p))return 0; break;  /* LESS */
    case 3: if(!(z==*p))return 0; break; /* EQUAL */
    case 5: if(!(z>*p))return 0; break;  /* GREATER */
    case 6: if(!(z!=*p))return 0; break; /* NOTEQUAL */
    case 7: if(!(z>=*p))return 0; break; /* GREATEREQUAL */
    case 8: break;                    /* ALWAYS */
    default: if(!(z<=*p))return 0; break; } /* LESSEQUAL */
  if(!d->zWriteSet||d->rs[14])*p=z;   /* ZWRITEENABLE */
  return 1; }
/* ---- alpha test + blending (2026-12-22) ----
 * ALPHATESTENABLE(15)/ALPHAREF(24)/ALPHAFUNC(25, D3DCMP) run
 * before the depth test, so a discarded pixel writes no depth.
 * ALPHABLENDENABLE(27) with SRCBLEND(19)/DESTBLEND(20) D3DBLEND
 * factors (ZERO..SRCALPHASAT, BOTHSRCALPHA/BOTHINVSRCALPHA;
 * defaults ONE/ZERO), per channel including alpha, clamped.
 * Destination read via surf_texel (32/16/8bpp). */
static int dev_alpha_pass(Dev*d,DWORD argb){
  DWORD a=(argb>>24)&255, ref=d->rs[24]&255, fn=d->rs[25]?d->rs[25]:8;
  if(!d->rs[15])return 1;
  switch(fn){
    case 1: return 0;                 /* NEVER */
    case 2: return a<ref;             /* LESS */
    case 3: return a==ref;            /* EQUAL */
    case 4: return a<=ref;            /* LESSEQUAL */
    case 5: return a>ref;             /* GREATER */
    case 6: return a!=ref;            /* NOTEQUAL */
    case 7: return a>=ref;            /* GREATEREQUAL */
    default: return 1; } }            /* ALWAYS */
static DWORD blend_factor(DWORD mode,DWORD src,DWORD dst,int sh){
  DWORD sa=(src>>24)&255, da=(dst>>24)&255;
  switch(mode){
    case 1: return 0;                             /* ZERO */
    case 3: return (src>>sh)&255;                 /* SRCCOLOR */
    case 4: return 255-((src>>sh)&255);           /* INVSRCCOLOR */
    case 5: return sa;                            /* SRCALPHA */
    case 6: return 255-sa;                        /* INVSRCALPHA */
    case 7: return da;                            /* DESTALPHA */
    case 8: return 255-da;                        /* INVDESTALPHA */
    case 9: return (dst>>sh)&255;                 /* DESTCOLOR */
    case 10: return 255-((dst>>sh)&255);          /* INVDESTCOLOR */
    case 11: return sh==24?255:(sa<255-da?sa:255-da); /* SRCALPHASAT */
    default: return 255; } }                      /* ONE */
static DWORD dev_blend(Dev*d,Surface*s,int x,int y,DWORD src){
  DWORD dst=surf_texel(s,x,y), out=0, sm=d->rs[19], dm=d->rs[20];
  int ch;
  if(sm==12){ sm=5; dm=6; }           /* BOTHSRCALPHA */
  else if(sm==13){ sm=6; dm=5; }      /* BOTHINVSRCALPHA */
  if(!sm)sm=2; if(!dm)dm=1;           /* defaults ONE / ZERO */
  for(ch=0;ch<4;ch++){ int sh=ch*8; DWORD v;
    v=(((src>>sh)&255)*blend_factor(sm,src,dst,sh)
      +((dst>>sh)&255)*blend_factor(dm,src,dst,sh))/255;
    if(v>255)v=255; out|=v<<sh; }
  return out; }
/* ---- fog (2026-12-22) ----
 * FOGENABLE(28), FOGCOLOR(34), FOGTABLEMODE(35)/FOGVERTEXMODE(140)
 * D3DFOGMODE (EXP=1 EXP2=2 LINEAR=3; mode 0 with fog enabled is
 * treated as LINEAR, titles often set only enable+start/end),
 * FOGSTART(36)/FOGEND(37)/FOGDENSITY(38) float bits in rs,
 * RANGEFOGENABLE(48). Vertex factor from eye-space distance
 * (-ez, or radial range when RANGEFOGENABLE) for XYZ, from the
 * specular alpha for XYZRHW (D3D pre-transformed convention;
 * without specular, z is the distance). Factor interpolated
 * across the primitive, mixed toward FOGCOLOR before blending,
 * alpha unchanged. Defaults: start 0/end 1, density 1. */
static float rs_float(Dev*d,int i){ union{ DWORD u; float f; }v;
  v.u=d->rs[i]; return v.f; }
static float fexp_neg(float x){ /* exp(-x), x>=0 */
  int k; float r,p; union{ DWORD u; float f; }s;
  if(x>80.0f)return 0.0f; if(x<=0.0f)return 1.0f;
  k=(int)(x*1.44269504f); r=x-(float)k*0.69314718f;
  p=1.0f-r*(1.0f-r*(0.5f-r*(0.16666667f-r*(0.04166667f-r*0.00833333f))));
  s.u=(DWORD)(127-k)<<23; return p*s.f; }
static float fsqrt_(float x){ union{ DWORD u; float f; }v; int i;
  if(x<=0.0f)return 0.0f; v.f=x; v.u=(v.u>>1)+0x1FC00000;
  for(i=0;i<4;i++)v.f=0.5f*(v.f+x/v.f); return v.f; }
static float dev_fog_factor(Dev*d,float dist){
  DWORD mode; float f,start,end,dens;
  if(!d->rs[28])return 1.0f;
  mode=d->rs[140]?d->rs[140]:d->rs[35]; if(!mode)mode=3;
  if(dist<0.0f)dist=0.0f;
  if(mode==1||mode==2){ dens=rs_float(d,38); if(dens<=0.0f)dens=1.0f;
    f=(mode==1)?fexp_neg(dens*dist):fexp_neg(dens*dens*dist*dist); }
  else { start=rs_float(d,36); end=rs_float(d,37);
    if(end<=start){ if(start==0.0f&&end==0.0f)end=1.0f;
      else return dist>=end?0.0f:1.0f; }
    f=(end-dist)/(end-start); }
  if(f<0.0f)f=0.0f; if(f>1.0f)f=1.0f; return f; }
static DWORD dev_apply_fog(Dev*d,DWORD argb,float ff){
  DWORD fog,out; int sh;
  if(!d->rs[28]||ff>=1.0f)return argb;
  fog=d->rs[34]; out=argb&0xFF000000;
  for(sh=0;sh<24;sh+=8){
    float v=ff*(float)((argb>>sh)&255)+(1.0f-ff)*(float)((fog>>sh)&255);
    out|=((DWORD)(v+0.5f)&255)<<sh; }
  return out; }
/* ---- lighting (2026-12-22) ----
 * LIGHTING(137, default on), SPECULARENABLE(29), AMBIENT(139),
 * COLORVERTEX(141, default on), DIFFUSEMATERIALSOURCE(145)/
 * SPECULARMATERIALSOURCE(146)/AMBIENTMATERIALSOURCE(147)/
 * EMISSIVEMATERIALSOURCE(148): 0=COLOR1 vertex diffuse,
 * 1=COLOR2 vertex specular, 2=MATERIAL. D3DLIGHT7 (104 bytes):
 * type, diffuse/specular/ambient COLORVALUEs, position, direction,
 * range, falloff, attenuation0..2, theta, phi. D3DMATERIAL7
 * (68 bytes): diffuse/ambient/specular/emissive, power.
 * Per-vertex in world space: emissive + ambient*(global ambient
 * + sum light ambient*att) + sum att*spot*(diffuse*lightDiffuse*
 * max(NdotL,0) + specular*lightSpecular*pow(max(NdotH,0),power)).
 * Types 1=POINT 2=SPOT 3=DIRECTIONAL; direction is the direction
 * the light travels, so L=-direction. Normals transformed by the
 * world upper 3x3 and normalized (non-uniform scale approximated).
 * Eye from the inverse view translation (LOCALVIEWER assumed).
 * Only XYZ vertices with a normal are lit; XYZRHW and normal-less
 * vertices keep their diffuse color, as before. */
static float fln_(float x){ /* ln(x), 0<x<=1 */
  union{ DWORD u; float f; }v; int e; float m,t,t2,s;
  if(x<=0.0f)return -80.0f; if(x>=1.0f)return 0.0f;
  v.f=x; e=(int)((v.u>>23)&255)-127; v.u=(v.u&0x7FFFFF)|0x3F800000; m=v.f;
  t=(m-1.0f)/(m+1.0f); t2=t*t;
  s=t*(1.0f+t2*(0.33333333f+t2*(0.2f+t2*0.14285714f)));
  return (float)e*0.69314718f+2.0f*s; }
static float fpow_(float x,float p){
  if(x<=0.0f)return 0.0f; if(p<=0.0f||x>=1.0f)return 1.0f;
  return fexp_neg(p*(-fln_(x))); }
static void mat_src(Dev*d,DWORD rsIdx,const float*matCol,DWORD vdiff,
    DWORD vspec,int hasd,int hass,float*out){
  DWORD s=d->rs[rsIdx]; int i;
  if(d->rs[141]&&s==0&&hasd){ DWORD c=vdiff;
    out[0]=((c>>16)&255)/255.0f; out[1]=((c>>8)&255)/255.0f;
    out[2]=(c&255)/255.0f; out[3]=((c>>24)&255)/255.0f; }
  else if(d->rs[141]&&s==1&&hass){ DWORD c=vspec;
    out[0]=((c>>16)&255)/255.0f; out[1]=((c>>8)&255)/255.0f;
    out[2]=(c&255)/255.0f; out[3]=((c>>24)&255)/255.0f; }
  else for(i=0;i<4;i++)out[i]=matCol[i]; }
static DWORD dev_light_vertex(Dev*d,float*wp,float*nrm,DWORD vdiff,DWORD vspec,int hasd,int hass){
  float*mat=(float*)d->material;
  float md[4],ma[4],ms[4],me[4],acc[3],n[3],nl,eye[3];
  float*view=(float*)d->mats[2]; int i,j;
  mat_src(d,145,mat+0,vdiff,vspec,hasd,hass,md);
  mat_src(d,147,mat+4,vdiff,vspec,hasd,hass,ma);
  mat_src(d,146,mat+8,vdiff,vspec,hasd,hass,ms);
  mat_src(d,148,mat+12,vdiff,vspec,hasd,hass,me);
  for(i=0;i<3;i++)acc[i]=me[i]+ma[i]*(((d->rs[139]>>(16-8*i))&255)/255.0f);
  nl=fsqrt_(nrm[0]*nrm[0]+nrm[1]*nrm[1]+nrm[2]*nrm[2]);
  if(nl<=0.0f){ n[0]=0;n[1]=0;n[2]=1; } else
    for(i=0;i<3;i++)n[i]=nrm[i]/nl;
  for(j=0;j<3;j++)eye[j]=-(view[12]*view[j]+view[13]*view[4+j]
                            +view[14]*view[8+j]);
  for(i=0;i<16;i++){ float*L; DWORD type; float lv[3],dist,att,spot,ndl;
    if(!d->lightEnable[i])continue;
    L=(float*)d->lights[i]; type=*(DWORD*)L;
    if(type==3){ lv[0]=-L[16]; lv[1]=-L[17]; lv[2]=-L[18];
      dist=fsqrt_(lv[0]*lv[0]+lv[1]*lv[1]+lv[2]*lv[2]);
      if(dist<=0.0f)continue;
      lv[0]/=dist; lv[1]/=dist; lv[2]/=dist; att=1.0f; spot=1.0f; }
    else if(type==1||type==2){
      lv[0]=L[13]-wp[0]; lv[1]=L[14]-wp[1]; lv[2]=L[15]-wp[2];
      dist=fsqrt_(lv[0]*lv[0]+lv[1]*lv[1]+lv[2]*lv[2]);
      if(dist<=0.0f)continue;
      if(L[19]>0.0f&&dist>L[19])continue; /* range */
      lv[0]/=dist; lv[1]/=dist; lv[2]/=dist;
      att=L[21]+L[22]*dist+L[23]*dist*dist;
      att=(att>0.0f)?1.0f/att:1.0f; spot=1.0f;
      if(type==2){ float dx=-L[16],dy=-L[17],dz=-L[18],dl,cosang;
        float cosPhi,cosTheta;
        dl=fsqrt_(dx*dx+dy*dy+dz*dz); if(dl<=0.0f)continue;
        cosang=(lv[0]*dx+lv[1]*dy+lv[2]*dz)/dl;
        /* theta/phi are full cone angles; compare cosines via
         * cos(a/2)=sqrt((1+cos a)/2), cos a from fpow-free series
         * is overkill: use small-angle-free identity with a
         * polynomial cos. */
        { float a=L[25]*0.5f; cosPhi=1.0f-a*a*(0.5f-a*a*0.04166667f); }
        { float a=L[24]*0.5f; cosTheta=1.0f-a*a*(0.5f-a*a*0.04166667f); }
        if(cosang<=cosPhi)continue;
        if(cosang<cosTheta&&cosTheta>cosPhi){
          float t=(cosang-cosPhi)/(cosTheta-cosPhi);
          spot=fpow_(t,L[20]>0.0f?L[20]:1.0f); } } }
    else continue;
    for(j=0;j<3;j++)acc[j]+=ma[j]*L[9+j]*att;
    ndl=n[0]*lv[0]+n[1]*lv[1]+n[2]*lv[2];
    if(ndl>0.0f)for(j=0;j<3;j++)
      acc[j]+=md[j]*L[1+j]*ndl*att*spot;
    if(d->rs[29]&&ndl>0.0f){ float vv[3],hv[3],vd,hd,ndh,spec;
      vv[0]=eye[0]-wp[0]; vv[1]=eye[1]-wp[1]; vv[2]=eye[2]-wp[2];
      vd=fsqrt_(vv[0]*vv[0]+vv[1]*vv[1]+vv[2]*vv[2]);
      if(vd>0.0f){ vv[0]/=vd; vv[1]/=vd; vv[2]/=vd;
        hv[0]=lv[0]+vv[0]; hv[1]=lv[1]+vv[1]; hv[2]=lv[2]+vv[2];
        hd=fsqrt_(hv[0]*hv[0]+hv[1]*hv[1]+hv[2]*hv[2]);
        if(hd>0.0f){ ndh=(n[0]*hv[0]+n[1]*hv[1]+n[2]*hv[2])/hd;
          spec=fpow_(ndh>0.0f?ndh:0.0f,mat[16]);
          for(j=0;j<3;j++)acc[j]+=ms[j]*L[5+j]*spec*att*spot; } } } }
  { DWORD out=((DWORD)(md[3]*255.0f+0.5f)&255)<<24;
    for(i=0;i<3;i++){ float v=acc[i];
      if(v<0.0f)v=0.0f; if(v>1.0f)v=1.0f;
      out|=((DWORD)(v*255.0f+0.5f)&255)<<(16-8*i); }
    return out; } }
static void dev_put(Dev*d,Surface*s,int x,int y,float z,DWORD argb,float ff){
  BYTE*sp=NULL;
  if(!dev_alpha_pass(d,argb))return;
  if(d->rs[52]){ BYTE*sb; /* STENCILENABLE */
    if(x<0||y<0||x>=(int)s->w||y>=(int)s->h)return;
    sb=dev_sbuf(d,s);
    if(sb){ DWORD mask=d->rs[58]&255;
      sp=&sb[y*s->w+x];
      if(!dev_cmp(d->rs[56]?d->rs[56]:8,(d->rs[57]&255)&mask,*sp&mask)){
        dev_stencil_op(d,sp,d->rs[53]); return; } } }
  if(dev_zpass(d,s,x,y,z)){
    if(sp)dev_stencil_op(d,sp,d->rs[55]);
    argb=dev_apply_fog(d,argb,ff);
    if(d->rs[27])argb=dev_blend(d,s,x,y,argb);
    surf_put(s,x,y,argb); d->px++; }
  else if(sp)dev_stencil_op(d,sp,d->rs[54]); }
/* ---- user clip planes (2026-12-22) ----
 * SetClipPlane(i, float[4]) planes are in world space (D3D7);
 * CLIPPLANEENABLE(152) bit i enables plane i. rvtx_at stores
 * cd[i]=a*x+b*y+c*z+d at the world-space position; keep cd>=0.
 * Triangles Sutherland-Hodgman clip the polygon per enabled
 * plane (attributes interpolated), lines clip the segment,
 * points outside are dropped. XYZRHW (pre-transformed) vertices
 * bypass user clip planes in D3D, so their cd stays +1. */
static float sane_iw(float v){ return (v>0.0f&&v<1e30f)?v:1.0f; }
static RVtx rvtx_lerp(RVtx a,RVtx b,float t){
  RVtx r; int i; float ai=sane_iw(a.iw),bi=sane_iw(b.iw),inv;
  r.x=a.x+(b.x-a.x)*t; r.y=a.y+(b.y-a.y)*t; r.z=a.z+(b.z-a.z)*t;
  /* 屬性以 attr*iw 與 iw 分別內插再相除，裁切點才不會滑 */
  r.iw=ai+(bi-ai)*t; inv=1.0f/r.iw;
  { int k; for(k=0;k<8;k++){ r.tu[k]=(a.tu[k]*ai+(b.tu[k]*bi-a.tu[k]*ai)*t)*inv;
      r.tv[k]=(a.tv[k]*ai+(b.tv[k]*bi-a.tv[k]*ai)*t)*inv; } }
  r.ff=(a.ff*ai+(b.ff*bi-a.ff*ai)*t)*inv; r.ok=1;
#define LERP_CH(C,SH) (DWORD)(((float)((C>>SH)&255)*ai+((float)((b.c>>SH)&255)*bi-(float)((C>>SH)&255)*ai)*t)*inv+0.5f)
  { DWORD al=LERP_CH(a.c,24),rr=LERP_CH(a.c,16),gg=LERP_CH(a.c,8),bb=LERP_CH(a.c,0);
    r.c=(al<<24)|(rr<<16)|(gg<<8)|bb; }
#undef LERP_CH
  { int sh; r.sp=0; for(sh=0;sh<24;sh+=8){ float va=(float)((a.sp>>sh)&255),vb=(float)((b.sp>>sh)&255);
      r.sp|=(DWORD)((va*ai+(vb*bi-va*ai)*t)*inv+0.5f)<<sh; } }
  for(i=0;i<6;i++)r.cd[i]=a.cd[i]+(b.cd[i]-a.cd[i])*t;
  return r; }
static int dev_clip_any(Dev*d){ return (d->rs[152]&0x3F)!=0; }
static int dev_clip_out(Dev*d,RVtx a){
  int i; for(i=0;i<6;i++)
    if((d->rs[152]>>i)&1){ if(a.cd[i]<0)return 1; }
  return 0; }
/* ---- 整數快速路徑 ----
 * 常見情況（單層貼圖或無貼圖、貼圖色乘頂點色、不混色／透明度混色／相加、16 或 32 位元畫面）
 * 用定點數逐列畫，覆蓋範圍與通用路徑相同、顏色誤差至多 1。其餘情況回 0 走通用路徑。
 * 緣由：通用路徑每像素約 1400 個客體指令，魔法少年開場一幀要 38 秒。 */
static int g_fast_off; /* 測試用：1＝一律走通用路徑 */
static BYTE g_t5[32],g_t6[64];
static __inline__ DWORD fx_texel(int kind,const BYTE*row,int x){
  DWORD v;
  if(kind==4)return ((const DWORD*)row)[x];
  v=((const WORD*)row)[x];
  if(kind==1)return 0xFF000000u|((DWORD)g_t5[v>>11]<<16)|((DWORD)g_t6[(v>>5)&63]<<8)|g_t5[v&31];
  if(kind==2)return ((v>>12)*17<<24)|(((v>>8)&15)*17<<16)|(((v>>4)&15)*17<<8)|((v&15)*17);
  return ((v&0x8000)?0xFF000000u:0)|((DWORD)g_t5[(v>>10)&31]<<16)|((DWORD)g_t5[(v>>5)&31]<<8)|g_t5[v&31]; }
static __inline__ DWORD fx_div255(DWORD x){ return (x+1+(x>>8))>>8; }
static __inline__ DWORD fx_lerp4(DWORD c00,DWORD c10,DWORD c01,DWORD c11,DWORD tx,DWORD ty){
  DWORD w11=(tx*ty)>>8,w10=tx-w11,w01=ty-w11,w00=256-tx-ty+w11,lo,hi;
  lo=(c00&0x00FF00FFu)*w00+(c10&0x00FF00FFu)*w10+(c01&0x00FF00FFu)*w01+(c11&0x00FF00FFu)*w11;
  hi=((c00>>8)&0x00FF00FFu)*w00+((c10>>8)&0x00FF00FFu)*w10+((c01>>8)&0x00FF00FFu)*w01+((c11>>8)&0x00FF00FFu)*w11;
  return (((lo+0x00800080u)>>8)&0x00FF00FFu)|((hi+0x00800080u)&0xFF00FF00u); }
static int fx_clamp255(int v){ v>>=16; return v<0?0:v>255?255:v; }
/* 宿主繪製（../raster_host.js；宿主在 0x00f0119c 寫魔數才用）。參數區版面要和該檔一致。 */
#define RASTER_MAGIC 0x46415253u
#ifndef RASTER_HOSTFLAG
#define RASTER_HOSTFLAG (*(volatile DWORD*)0x00f0119c)
#endif
static DWORD g_rp[77]; /* 0..45 單一三角形；46..71 整批（dev_batch）；72..74 單一三角形 iw、75＝IW_MAGIC；76＝TEXWRAP_MAGIC｜旗標 */
#define IW_MAGIC 0x49415253u /* 'SRAI'：宿主看到才讀 72..74，舊轉接層沒填時 iw 當 1 */
#define TEXWRAP_MAGIC 0x46525700u /* 76 的高 24 位元；低位元旗標：1＝WRAPU unwrap、2＝WRAPV unwrap、4＝TEXTUREPERSPECTIVE 關（仿射內插）。舊轉接層沒填時宿主當 0 */
static int g_rsetup;   /* 1＝dev_tri_fast 只把狀態填進 g_rp，不畫 */
/* 整批介面另設旗標：遇到不懂的舊宿主就走逐個三角形的舊路 */
#define BATCH_MAGIC 0x42415253u
#define PV_MAGIC 0x56415253u
#ifndef BATCH_HOSTFLAG
#define BATCH_HOSTFLAG (*(volatile DWORD*)0x00f011a0)
#endif
#ifndef RASTER_CALL
static DWORD raster_call(DWORD*p){ DWORD r; __asm__ volatile("int $0xfa":"=a"(r):"a"(RASTER_MAGIC),"b"(p):"memory","cc"); return r; }
#define RASTER_CALL(p) raster_call(p)
#endif
/* 退回原因統計：宿主寫了旗標才敲門（舊宿主不認得這個編號）。原因編號對應 raster_host.js 的 WHY。 */
#define WHY_MAGIC 0x57415253u /* 'SRAW' */
#ifndef WHY_HOSTFLAG
#define WHY_HOSTFLAG (*(volatile DWORD*)0x00f011ac)
#endif
/* 任意混合係數：宿主寫了旗標才用（舊宿主只懂 0..3）。混合欄位＝0x100｜來源係數<<4｜目的係數（D3DBLEND 1..10） */
#define BLENDX_MAGIC 0x42415852u /* 'RXAB' */
#ifndef BLENDX_HOSTFLAG
#define BLENDX_HOSTFLAG (*(volatile DWORD*)0x00f011bc)
#endif
#ifndef RASTER_NO_HOST
#define BLENDX_OK() (BLENDX_HOSTFLAG==BLENDX_MAGIC&&RASTER_HOSTFLAG==RASTER_MAGIC)
#else
#define BLENDX_OK() 0
#endif
static int g_why; static DWORD g_wp[3];
#define FALL(n) do{ g_why=(n); return 0; }while(0)
static void why_report(DWORD whole,DWORD tris){ /* whole：1＝整批退回、0＝單一三角形逐點畫 */
  if(WHY_HOSTFLAG!=WHY_MAGIC)return; g_wp[0]=(DWORD)g_why; g_wp[1]=whole; g_wp[2]=tris; HOST_CALL(WHY_MAGIC,g_wp); }
static int dev_tri_fast(Dev*d,Surface*s,const RVtx*a,const RVtx*b,const RVtx*c,float area,int x0,int x1,int y0,int y1){
  Surface*t=(Surface*)d->tex[0]; DWORD cop=d->tss[0][1],aop=d->tss[0][4];
  int kind=0,usetex=0,amode=0,blend=0,linear=0,clampu=0,clampv=0,zon=0,zwr=0,um=0,vm=0;
  DWORD zfn=4; float*zbuf=NULL; float A[3],B[3]; int i,y;
  int atest=d->rs[15]!=0; DWORD aref=d->rs[24]&255,afunc=d->rs[25]?d->rs[25]:8;
  if(g_fast_off)FALL(1);
  if(s->bpp!=16&&s->bpp!=32)FALL(2); if(d->rs[52])FALL(3); if(d->rs[28])FALL(4);
  if(s->bpp==16&&s->pff&&!(s->pff&0x20)&&s->gm!=0x07E0)FALL(2);
  if(cop==1||(cop==0&&!d->tex[0])){ if(cop==0&&(d->tss[1][1]>1))FALL(5); }
  else {
    DWORD a1=d->tss[0][2],a2=d->tss[0][3],op=cop?cop:4,cm;
    if(d->tss[1][1]>1)FALL(5);
    if(op==4&&((a1==2&&a2<=1)||(a2==2&&a1<=1)))cm=1;      /* 貼圖×頂點 */
    else if((op==2&&a1==2)||(op==3&&a2==2))cm=2;           /* 只用貼圖 */
    else if((op==2&&a1<=1)||(op==3&&a2<=1))cm=0;           /* 只用頂點色（文字、介面方塊） */
    else FALL(6);
    if(aop==1)amode=0;                                     /* 頂點透明度 */
    else { DWORD p=d->tss[0][5],q=d->tss[0][6],o=aop?aop:4;
      if((o==2&&p==2)||(o==3&&q==2))amode=1;
      else if((o==2&&p<=1)||(o==3&&q<=1))amode=0;
      else if(o==4&&((p==2&&q<=1)||(q==2&&p<=1)))amode=2;
      else FALL(7); }
    usetex=cm;
    if(!d->tex[0]){ usetex=0; amode=0; } /* 同 dev_shade：沒綁貼圖就只用頂點色與頂點透明度 */
    if(!cm&&amode)FALL(8);                                 /* 頂點色＋貼圖透明度：核心沒有這種組合 */
    if((usetex||amode)&&t&&t->pixels&&t->w&&t->h){
      DWORD au=d->tss[0][13]?d->tss[0][13]:d->tss[0][12], av=d->tss[0][14]?d->tss[0][14]:d->tss[0][12];
      if(t->bpp==32)kind=4;
      else if(t->bpp==16){
        if(!t->pff||(t->pff&0x20)||t->gm==0x07E0){ if(t->pff&0x20000)FALL(9); kind=1; }
        else if(t->am==0xF000&&t->rm==0x0F00&&t->gm==0x00F0&&t->bm==0x000F)kind=2;
        else if(t->am==0x8000&&t->rm==0x7C00&&t->gm==0x03E0&&t->bm==0x001F)kind=3;
        else FALL(9); }
      else FALL(9);
      if(au==2||av==2||au==4||av==4||au==5||av==5)FALL(10); /* MIRROR／BORDER／MIRRORONCE：快速路徑只做 WRAP／CLAMP，其餘走通用（正確） */
      clampu=(au==3); clampv=(av==3);
      if((!clampu&&(t->w&(t->w-1)))||(!clampv&&(t->h&(t->h-1))))FALL(11);
      um=(int)t->w-1; vm=(int)t->h-1;
      linear=(d->tss[0][16]==2||d->tss[0][17]==2);
      { const RVtx*q[3]; q[0]=a; q[1]=b; q[2]=c;
        for(i=0;i<3;i++){ float u=q[i]->tu[0]*(float)t->w, v=q[i]->tv[0]*(float)t->h;
          if(!(u>-16000.f&&u<16000.f&&v>-16000.f&&v<16000.f))FALL(12); } }
    } }
  if(d->rs[27]){ DWORD sm=d->rs[19],dm=d->rs[20];
    if(sm==12){sm=5;dm=6;} else if(sm==13){sm=6;dm=5;} if(!sm)sm=2; if(!dm)dm=1;
    if(sm==2&&dm==1)blend=0; else if(sm==5&&dm==6)blend=1; else if(sm==2&&dm==2)blend=2; else if(sm==5&&dm==2)blend=3; else if(sm<=10&&dm<=10&&BLENDX_OK())blend=0x100|(int)(sm<<4)|(int)dm; else FALL(13); } /* 3＝依透明度疊加（光點、火球） */
  if(d->rs[7]){ zfn=d->rs[23]?d->rs[23]:4; if(zfn!=2&&zfn!=4&&zfn!=8)FALL(14);
    zbuf=dev_zbuf(d,s); zon=zbuf!=NULL; zwr=!d->zWriteSet||d->rs[14]; }
  if(!g_t5[31]){ for(i=0;i<32;i++)g_t5[i]=(BYTE)(i*255/31); for(i=0;i<64;i++)g_t6[i]=(BYTE)(i*255/63); }
#ifndef RASTER_NO_HOST
  if(RASTER_HOSTFLAG==RASTER_MAGIC){ DWORD r; const RVtx*q[3]; q[0]=a; q[1]=b; q[2]=c;
    g_rp[0]=(DWORD)s->pixels; g_rp[1]=s->pitch; g_rp[2]=s->bpp; g_rp[3]=zon?(DWORD)zbuf:0; g_rp[4]=zfn; g_rp[5]=zwr;
    g_rp[6]=kind?(DWORD)t->pixels:0; g_rp[7]=kind?t->pitch:0; g_rp[8]=kind; g_rp[9]=kind?t->w:0; g_rp[10]=kind?t->h:0;
    g_rp[11]=clampu; g_rp[12]=clampv; g_rp[13]=linear; g_rp[14]=usetex; g_rp[15]=amode; g_rp[16]=blend;
    g_rp[17]=d->rs[15]!=0; g_rp[18]=d->rs[24]&255; g_rp[19]=d->rs[25]?d->rs[25]:8;
    g_rp[42]=s->w;
    { DWORD set=d->tss[0][11]&0xFFFF,w=set<8?d->rs[128+set]:0; /* WRAP0..7：該貼圖座標組的 unwrap 旗標 */
      g_rp[76]=TEXWRAP_MAGIC|(w&3)|(!d->rs[4]?4:0); }
    /* 整批參數 72＝貼圖內容序號、73＝魔數（單一三角形路徑隨後覆寫 72..75 成 iw）。
     * extmem 表面是呼叫端自己的記憶體，可能不經 Lock 直接寫，不給序號、宿主照舊比對。 */
    g_rp[72]=kind&&t?t->texver:0; g_rp[73]=kind&&t&&!t->extmem?0x56524554u:0;
    if(g_rsetup)return 1;
    ring_flush();
    g_rp[20]=x0; g_rp[21]=x1; g_rp[22]=y0; g_rp[23]=y1;
    for(i=0;i<3;i++){ float*f=(float*)&g_rp[24+i*6]; f[0]=q[i]->x; f[1]=q[i]->y; f[2]=q[i]->z; g_rp[24+i*6+3]=q[i]->c;
      f[4]=q[i]->tu[0]; f[5]=q[i]->tv[0]; g_rp[43+i]=q[i]->sp; ((float*)g_rp)[72+i]=sane_iw(q[i]->iw); }
    g_rp[75]=IW_MAGIC;
    r=RASTER_CALL(g_rp);
    d->px+=r; return 1; }
#endif
  gpu_sync_all();
  /* wi(px)＝A[i]+B[i]*px，每列重算 A */
  B[0]=(b->y-c->y)/area; B[1]=(c->y-a->y)/area; B[2]=-B[0]-B[1];
  for(y=y0;y<y1;y++){
    float py=y+0.5f, lo=(float)x0, hi=(float)x1; int xs,xe,x,n;
    A[0]=(b->x*(c->y-py)-(b->y-py)*c->x)/area;
    A[1]=(c->x*(a->y-py)-(c->y-py)*a->x)/area;
    A[2]=1.0f-A[0]-A[1];
    for(i=0;i<3;i++){
      if(B[i]>0){ float r=-A[i]/B[i]; if(r>lo)lo=r; }
      else if(B[i]<0){ float r=-A[i]/B[i]; if(r<hi)hi=r; }
      else if(A[i]<0){ hi=lo-2.0f; } }
    if(!(hi>=lo-1.0f))continue;
    xs=(int)(lo-0.5f)-1; if(xs<x0)xs=x0; xe=(int)(hi-0.5f)+1; if(xe>x1-1)xe=x1-1;
#define FX_IN(X) ({ float px_=(X)+0.5f; float w0_=((b->x-px_)*(c->y-py)-(b->y-py)*(c->x-px_))/area; \
      float w1_=((c->x-px_)*(a->y-py)-(c->y-py)*(a->x-px_))/area; w0_>=0&&w1_>=0&&1.0f-w0_-w1_>=0; })
    while(xs<=xe&&!FX_IN(xs))xs++;
    while(xe>=xs&&!FX_IN(xe))xe--;
#undef FX_IN
    if(xs>xe)continue;
    n=xe-xs+1;
    { float px=xs+0.5f, w0=A[0]+B[0]*px, w1=A[1]+B[1]*px, w2=1.0f-w0-w1;
      int cr,cg,cb,ca,dr,dg,db,da,U=0,V=0,dU=0,dV=0; float z=0,dz=0;
      int hasSp=(a->sp|b->sp|c->sp)!=0,sr=0,sg=0,sb=0,dsr=0,dsg=0,dsb=0;
      float aiw=sane_iw(a->iw),biw=sane_iw(b->iw),ciw=sane_iw(c->iw);
      int persp=d->rs[4]&&!(aiw==biw&&biw==ciw)&&((kind&&(usetex||amode))||a->c!=b->c||b->c!=c->c||hasSp); /* rs[4]＝TEXTUREPERSPECTIVE，關＝仿射 */
      float den=0,dden=0,nr=0,ng=0,nb=0,na=0,dnr=0,dng=0,dnb=0,dna=0,nsr=0,nsg=0,nsb=0,dnsr=0,dnsg=0,dnsb=0,nU=0,nV=0,dnU=0,dnV=0;
      BYTE*row=s->pixels+y*s->pitch;
#define FX_AT(va,vb,vc) (w0*(va)+w1*(vb)+w2*(vc))
#define FX_DX(va,vb,vc) (B[0]*((va)-(vc))+B[1]*((vb)-(vc)))
#define FX_CH(C_,D_,SH) { float fa=(float)((a->c>>SH)&255),fb=(float)((b->c>>SH)&255),fc=(float)((c->c>>SH)&255); \
        C_=(int)(FX_AT(fa,fb,fc)*65536.0f)+32; D_=(int)(FX_DX(fa,fb,fc)*65536.0f); }
      FX_CH(cr,dr,16) FX_CH(cg,dg,8) FX_CH(cb,db,0) FX_CH(ca,da,24)
      if(hasSp){
#define FX_SP(C_,D_,SH) { float fa=(float)((a->sp>>SH)&255),fb=(float)((b->sp>>SH)&255),fc=(float)((c->sp>>SH)&255); \
        C_=(int)(FX_AT(fa,fb,fc)*65536.0f)+32; D_=(int)(FX_DX(fa,fb,fc)*65536.0f); }
        FX_SP(sr,dsr,16) FX_SP(sg,dsg,8) FX_SP(sb,dsb,0) }
#undef FX_SP
      if(kind){ float tw=(float)t->w*65536.0f, th=(float)t->h*65536.0f;
        U=(int)(FX_AT(a->tu[0],b->tu[0],c->tu[0])*tw); dU=(int)(FX_DX(a->tu[0],b->tu[0],c->tu[0])*tw);
        V=(int)(FX_AT(a->tv[0],b->tv[0],c->tv[0])*th); dV=(int)(FX_DX(a->tv[0],b->tv[0],c->tv[0])*th); }
      if(zon){ z=FX_AT(a->z,b->z,c->z); dz=FX_DX(a->z,b->z,c->z); }
      if(persp){ /* 分子 attr*iw 與分母 iw 分別內插，逐像素相除（同宿主 tri） */
        den=FX_AT(aiw,biw,ciw); dden=FX_DX(aiw,biw,ciw);
#define FX_N(N_,DN_,VA,VB,VC) { N_=FX_AT((VA)*aiw,(VB)*biw,(VC)*ciw); DN_=FX_DX((VA)*aiw,(VB)*biw,(VC)*ciw); }
        FX_N(nr,dnr,(float)((a->c>>16)&255),(float)((b->c>>16)&255),(float)((c->c>>16)&255))
        FX_N(ng,dng,(float)((a->c>>8)&255),(float)((b->c>>8)&255),(float)((c->c>>8)&255))
        FX_N(nb,dnb,(float)(a->c&255),(float)(b->c&255),(float)(c->c&255))
        FX_N(na,dna,(float)(a->c>>24),(float)(b->c>>24),(float)(c->c>>24))
        if(hasSp){ FX_N(nsr,dnsr,(float)(a->sp>>16),(float)(b->sp>>16),(float)(c->sp>>16))
          FX_N(nsg,dnsg,(float)((a->sp>>8)&255),(float)((b->sp>>8)&255),(float)((c->sp>>8)&255))
          FX_N(nsb,dnsb,(float)(a->sp&255),(float)(b->sp&255),(float)(c->sp&255)) }
        if(kind){ FX_N(nU,dnU,a->tu[0],b->tu[0],c->tu[0]) FX_N(nV,dnV,a->tv[0],b->tv[0],c->tv[0]) }
#undef FX_N
      }
#undef FX_CH
#undef FX_DX
#undef FX_AT
      for(x=xs;n>0;n--,x++,cr+=dr,cg+=dg,cb+=db,ca+=da,sr+=dsr,sg+=dsg,sb+=dsb,U+=dU,V+=dV,z+=dz,
          den+=dden,nr+=dnr,ng+=dng,nb+=dnb,na+=dna,nsr+=dnsr,nsg+=dnsg,nsb+=dnsb,nU+=dnU,nV+=dnV){
        if(persp){ float inv=1.0f/den;
          cr=(int)(nr*inv*65536.0f)+32; cg=(int)(ng*inv*65536.0f)+32; cb=(int)(nb*inv*65536.0f)+32; ca=(int)(na*inv*65536.0f)+32;
          if(hasSp){ sr=(int)(nsr*inv*65536.0f)+32; sg=(int)(nsg*inv*65536.0f)+32; sb=(int)(nsb*inv*65536.0f)+32; }
          if(kind){ U=(int)(nU*inv*(float)t->w*65536.0f); V=(int)(nV*inv*(float)t->h*65536.0f); } }
        DWORD r=fx_clamp255(cr),g=fx_clamp255(cg),bl=fx_clamp255(cb),al=fx_clamp255(ca),out;
        if(usetex){ DWORD tx=0xFFFFFFFFu;
          if(kind){ int u=U,v=V,ix,iy;
            if(clampu){ if(u<0)u=0; if(u>(int)(t->w<<16))u=(int)(t->w<<16); }
            if(clampv){ if(v<0)v=0; if(v>(int)(t->h<<16))v=(int)(t->h<<16); }
            if(linear){ int ix1,iy1; DWORD fu,fv;
              if(!clampu)u&=(int)((t->w<<16)-1); if(!clampv)v&=(int)((t->h<<16)-1); /* 同通用路徑：先折回，索引再夾住 */
              u-=32768; v-=32768; ix=u>>16; iy=v>>16; fu=(u>>8)&255; fv=(v>>8)&255;
              ix1=ix+1; iy1=iy+1;
              if(ix<0)ix=0; if(ix>um)ix=um; if(ix1<0)ix1=0; if(ix1>um)ix1=um;
              if(iy<0)iy=0; if(iy>vm)iy=vm; if(iy1<0)iy1=0; if(iy1>vm)iy1=vm;
              { const BYTE*r0=t->pixels+iy*t->pitch,*r1=t->pixels+iy1*t->pitch;
                tx=fx_lerp4(fx_texel(kind,r0,ix),fx_texel(kind,r0,ix1),fx_texel(kind,r1,ix),fx_texel(kind,r1,ix1),fu,fv); } }
            else { ix=u>>16; iy=v>>16;
              if(clampu){ if(ix>um)ix=um; } else ix&=um;
              if(clampv){ if(iy>vm)iy=vm; } else iy&=vm;
              tx=fx_texel(kind,t->pixels+iy*t->pitch,ix); } }
          if(amode==1)al=tx>>24; else if(amode==2)al=fx_div255((tx>>24)*al);
          if(usetex==1){ r=fx_div255(((tx>>16)&255)*r); g=fx_div255(((tx>>8)&255)*g); bl=fx_div255((tx&255)*bl); }
          else { r=(tx>>16)&255; g=(tx>>8)&255; bl=tx&255; } }
        if(hasSp){ r+=fx_clamp255(sr); g+=fx_clamp255(sg); bl+=fx_clamp255(sb); if(r>255)r=255; if(g>255)g=255; if(bl>255)bl=255; }
        out=(al<<24)|(r<<16)|(g<<8)|bl;
        if(atest){ DWORD fn=afunc; /* 逐像素呼叫 dev_alpha_pass 佔快速路徑一成多，改在此判斷 */
          if(fn==5){ if(!(al>aref))continue; } else if(fn==7){ if(!(al>=aref))continue; }
          else if(!dev_alpha_pass(d,out))continue; }
        if(zon){ float*zp=&zbuf[y*s->w+x];
          if(zfn==4){ if(!(z<=*zp))continue; } else if(zfn==2){ if(!(z<*zp))continue; }
          if(zwr)*zp=z; }
        d->px++;
        if(blend){ DWORD dr8,dg8,db8,da8=255;
          if((blend==1||blend==3)&&al==0)continue;
          if(s->bpp==16){ DWORD v=((WORD*)row)[x]; dr8=g_t5[v>>11]; dg8=g_t6[(v>>5)&63]; db8=g_t5[v&31]; }
          else { DWORD v=((DWORD*)row)[x]; da8=v>>24; dr8=(v>>16)&255; dg8=(v>>8)&255; db8=v&255; }
          if(blend==1){ DWORD ia=255-al;
            r=fx_div255(r*al+dr8*ia); g=fx_div255(g*al+dg8*ia); bl=fx_div255(bl*al+db8*ia); al=fx_div255(al*al+da8*ia); }
          else { if(blend==3){ r=fx_div255(r*al); g=fx_div255(g*al); bl=fx_div255(bl*al); al=fx_div255(al*al); }
            r+=dr8; g+=dg8; bl+=db8; al+=da8; if(r>255)r=255; if(g>255)g=255; if(bl>255)bl=255; if(al>255)al=255; }
          out=(al<<24)|(r<<16)|(g<<8)|bl; }
        if(s->bpp==16)((WORD*)row)[x]=(WORD)(((r>>3)<<11)|((g>>2)<<5)|(bl>>3));
        else ((DWORD*)row)[x]=out; } } }
  return 1; }
/* WRAPU／WRAPV（及 WRAP0..7）是「內插走最短路徑」：0.9 與 0.1 之間跨過 1.0／0.0 接縫，
 * 不是定址模式。逐三角形把 b、c 的座標整數平移到離 a 最近的位置（unwrap），
 * 之後照常依 ADDRESS 定址取樣（WRAP 取小數部分、CLAMP 夾邊）。影子 quad 的 UV 跨接縫時，
 * 沒 unwrap 會穿過貼圖中央、裂成兩團。逐層依該層用的座標組（TEXCOORDINDEX 低位）查 rs[128+組]。 */
static float tex_unwrap(float ref,float v){ float df=ref-v;
  if(!(df>-16.0f&&df<16.0f))return v; /* NaN／過大：原樣（規格上 wrap 時座標應在 0..1） */
  return v+(float)tex_floor(df+0.5f); }
static void rvtx_unwrap(Dev*d,RVtx*a,RVtx*b,RVtx*c){ int k;
  for(k=0;k<8;k++){ DWORD set=d->tss[k][11]&0xFFFF,w=set<8?d->rs[128+set]:0;
    if(w&1){ b->tu[k]=tex_unwrap(a->tu[k],b->tu[k]); c->tu[k]=tex_unwrap(a->tu[k],c->tu[k]); }
    if(w&2){ b->tv[k]=tex_unwrap(a->tv[k],b->tv[k]); c->tv[k]=tex_unwrap(a->tv[k],c->tv[k]); } } }
static void dev_tri_raw(Dev*d,Surface*s,RVtx a,RVtx b,RVtx c){
  float minx=a.x,maxx=a.x,miny=a.y,maxy=a.y,area;
  rvtx_unwrap(d,&a,&b,&c);
  if(!a.ok||!b.ok||!c.ok)return;
  int x0,x1,y0,y1,x,y,ns;
  if(b.x<minx)minx=b.x; if(c.x<minx)minx=c.x;
  if(b.x>maxx)maxx=b.x; if(c.x>maxx)maxx=c.x;
  if(b.y<miny)miny=b.y; if(c.y<miny)miny=c.y;
  if(b.y>maxy)maxy=b.y; if(c.y>maxy)maxy=c.y;
  x0=(int)minx; x1=(int)maxx+1; y0=(int)miny; y1=(int)maxy+1;
  if(x0<0)x0=0; if(y0<0)y0=0;
  if(x1>(int)s->w)x1=(int)s->w; if(y1>(int)s->h)y1=(int)s->h;
  area=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  if(area==0)return;
  /* 背面剔除：螢幕 y 向下，area>0 是順時針。CULL_CW(2) 丟順時針、CULL_CCW(3) 丟逆時針、NONE(1) 全畫 */
  if((d->rs[22]==3&&area<0)||(d->rs[22]==2&&area>0))return;
  /* 只內插實際啟用的貼圖層（dev_shade 在第一個停用層就停） */
  { int k; for(k=0;k<8;k++){ if(d->tss[k][1]==1)break; if(k>0&&!d->tss[k][1])break; } ns=k; }
  if(dev_tri_fast(d,s,&a,&b,&c,area,x0,x1,y0,y1))return;
  why_report(0,1);
  gpu_sync_all();   /* 逐點畫直接讀寫客體記憶體 */
  for(y=y0;y<y1;y++)for(x=x0;x<x1;x++){
    float px=x+0.5f,py=y+0.5f,w0,w1,w2; DWORD r,g,bl;
    w0=((b.x-px)*(c.y-py)-(b.y-py)*(c.x-px))/area;
    w1=((c.x-px)*(a.y-py)-(c.y-py)*(a.x-px))/area;
    w2=1.0f-w0-w1;
    if(w0<0||w1<0||w2<0)continue;
    { float ai=d->rs[4]?sane_iw(a.iw):1.0f,bi=d->rs[4]?sane_iw(b.iw):1.0f,ci=d->rs[4]?sane_iw(c.iw):1.0f;
      float inv=1.0f/(w0*ai+w1*bi+w2*ci);   /* 透視校正：attr*iw 內插後除以 iw 內插；TEXTUREPERSPECTIVE 關時 iw 全當 1（仿射） */
#define P_AT(VA,VB,VC) ((w0*(VA)*ai+w1*(VB)*bi+w2*(VC)*ci)*inv)
    r=(DWORD)P_AT((float)((a.c>>16)&255),(float)((b.c>>16)&255),(float)((c.c>>16)&255));
    g=(DWORD)P_AT((float)((a.c>>8)&255),(float)((b.c>>8)&255),(float)((c.c>>8)&255));
    bl=(DWORD)P_AT((float)(a.c&255),(float)(b.c&255),(float)(c.c&255));
    { DWORD al=(DWORD)P_AT((float)(a.c>>24),(float)(b.c>>24),(float)(c.c>>24));
      float tu[8],tv[8]; int k;
      for(k=0;k<ns;k++){ tu[k]=P_AT(a.tu[k],b.tu[k],c.tu[k]);
        tv[k]=P_AT(a.tv[k],b.tv[k],c.tv[k]); }
      DWORD col=dev_shade(d,(al<<24)|(r<<16)|(g<<8)|bl,tu,tv);
      if(a.sp|b.sp|c.sp){ int sh; for(sh=0;sh<24;sh+=8){
          DWORD v_=((col>>sh)&255)+(DWORD)P_AT((float)((a.sp>>sh)&255),(float)((b.sp>>sh)&255),(float)((c.sp>>sh)&255));
          if(v_>255)v_=255; col=(col&~(255u<<sh))|(v_<<sh); } }
      dev_put(d,s,x,y,w0*a.z+w1*b.z+w2*c.z,col,
        P_AT(a.ff,b.ff,c.ff)); }
#undef P_AT
    } } }
static void dev_tri(Dev*d,Surface*s,RVtx a,RVtx b,RVtx c){
  RVtx poly[9],next[9]; int n=3,i,j;
  if(!dev_clip_any(d)){ dev_tri_raw(d,s,a,b,c); return; }
  poly[0]=a; poly[1]=b; poly[2]=c;
  for(i=0;i<6&&n>0;i++){
    int m=0;
    if(!((d->rs[152]>>i)&1))continue;
    for(j=0;j<n;j++){
      RVtx cur=poly[j],nxt=poly[(j+1)%n];
      int cin=cur.cd[i]>=0,nin=nxt.cd[i]>=0;
      if(cin)next[m++]=cur;
      if(cin!=nin){
        float t=cur.cd[i]/(cur.cd[i]-nxt.cd[i]);
        next[m++]=rvtx_lerp(cur,nxt,t); } }
    n=m; for(j=0;j<n;j++)poly[j]=next[j]; }
  for(j=1;j+1<n;j++)dev_tri_raw(d,s,poly[0],poly[j],poly[j+1]); }
static void dev_tri_raw(Dev*d,Surface*s,RVtx a,RVtx b,RVtx c);
/* 一像素寬的線＝兩個三角形，走和三角形相同的路徑（顯示卡批次）。
 * 逐點畫要先把整張畫面讀回客體記憶體，每畫一條線就停一次顯示卡。
 * 主軸方向每一格剛好蓋到一個像素中心，兩端點都畫（與原本逐點畫相同）。 */
/* 次軸偏一點點（比任何斜率的最小間隔小）：沒有左上填色規則的軟體路徑上，像素中心剛好落在兩條長邊時只算一邊 */
#define LINE_NUDGE (1.0f/8192.0f)
static void dev_line_raw(Dev*d,Surface*s,RVtx a,RVtx b){
  float dx,dy,adx,ady; RVtx a0,a1,b0,b1; DWORD cull;
  rvtx_unwrap(d,&a,&b,&b); /* 線段只 unwrap b（第二次呼叫同指標、已在 0.5 內不動） */
  if(!a.ok||!b.ok)return;
  dx=b.x-a.x; dy=b.y-a.y; adx=dx<0?-dx:dx; ady=dy<0?-dy:dy;
  a0=a; b0=b;
  if(adx>=ady){
    a0.x=(float)(int)a.x+(dx<0?1.0f:0.0f); b0.x=(float)(int)b.x+(dx<0?0.0f:1.0f);
    a0.y=(float)(int)a.y+LINE_NUDGE; b0.y=(float)(int)b.y+LINE_NUDGE;
    a1=a0; b1=b0; a1.y+=1.0f; b1.y+=1.0f;
  }else{
    a0.y=(float)(int)a.y+(dy<0?1.0f:0.0f); b0.y=(float)(int)b.y+(dy<0?0.0f:1.0f);
    a0.x=(float)(int)a.x+LINE_NUDGE; b0.x=(float)(int)b.x+LINE_NUDGE;
    a1=a0; b1=b0; a1.x+=1.0f; b1.x+=1.0f;
  }
  cull=d->rs[22]; d->rs[22]=1;   /* 線沒有正反面 */
  dev_tri_raw(d,s,a0,b0,b1); dev_tri_raw(d,s,a0,b1,a1);
  d->rs[22]=cull;
}
static void dev_line(Dev*d,Surface*s,RVtx a,RVtx b){
  int i;
  if(dev_clip_any(d))for(i=0;i<6;i++){
    float da,db;
    if(!((d->rs[152]>>i)&1))continue;
    da=a.cd[i]; db=b.cd[i];
    if(da<0&&db<0)return;
    if(da<0)a=rvtx_lerp(a,b,da/(da-db));
    else if(db<0)b=rvtx_lerp(a,b,da/(da-db)); }
  dev_line_raw(d,s,a,b); }
/* FVF stride/diffuse offset. *tl=1: D3DFVF_XYZRHW pre-transformed;
 * *tl=0: D3DFVF_XYZ untransformed (world/view/proj + viewport below).
 * Blended XYZBn positions still count only. Texcoord sets assumed
 * 2 floats each (FVF texture-format size codes not parsed yet). */
static int fvf_parse(DWORD fvf,int*stride,int*coff,int*tl,int*toff,int*soff,int*noff){
  int n; DWORD pos=fvf&0x00E;
  if(pos==0x004){n=4;*tl=1;}       /* XYZRHW */
  else if(pos==0x002){n=3;*tl=0;}  /* XYZ */
  else return 0;
  *noff=(fvf&0x010)?n*4:-1; /* NORMAL */
  if(fvf&0x010)n+=3;
  if(fvf&0x020)n+=1; /* PSIZE */
  *coff=(fvf&0x040)?n*4:-1; /* DIFFUSE */
  if(fvf&0x040)n+=1;
  *soff=(fvf&0x080)?n*4:-1; /* SPECULAR (fog factor in alpha) */
  if(fvf&0x080)n+=1;
  { int i,sets=(fvf>>8)&0xF; /* texcoord sets, size codes
     * D3DFVF_TEXCOORDSIZE: 0=2 floats,1=3,2=4,3=1 */
    static const BYTE tsz[4]={2,3,4,1};
    *toff=sets?n*4:-1;
    for(i=0;i<sets;i++)n+=tsz[(fvf>>(16+2*i))&3]; }
  *stride=n*4; return 1; }
/* D3DTRANSFORMSTATETYPE -> mats slot. WORLD is 256 (WORLD1..3
 * 257..259), VIEW 2, PROJECTION 3, TEXTURE0..7 16..23; the old
 * type<16 store silently dropped every world matrix. */
static int mat_slot(DWORD type){
  if(type==2||type==3)return (int)type;
  if(type==1)return 4; /* DirectX 7 以前的 D3DTRANSFORMSTATE_WORLD */
  if(type>=256&&type<260)return 4+(int)(type-256);
  if(type>=16&&type<24)return 8+(int)(type-16);
  return -1; }
static void mat_apply(const float*m,float*p){ /* row-vector p*=M */
  float x=p[0],y=p[1],z=p[2],w=p[3]; int j;
  for(j=0;j<4;j++)p[j]=x*m[j]+y*m[4+j]+z*m[8+j]+w*m[12+j]; }
/* ---- texture transform + texcoord generation, per stage ----
 * TSS TEXTURETRANSFORMFLAGS(24): low byte COUNT1..4 (0=disable),
 * 0x100 PROJECTED divides u,v by the last transformed component
 * (w' for COUNT3, q' for COUNT4). Input vector is (u,0,0,1) /
 * (u,v,0,1) / (u,v,w,1) / (u,v,w,q) by count, row-vector times
 * the D3DTS_TEXTUREn matrix (mats slot 8+stage).
 * TSS TEXCOORDINDEX(11):
 * low 16 bits select the FVF texcoord set; high bits
 * D3DTSS_TCI_* generate coords instead of the vertex set:
 * CAMERASPACENORMAL 0x00010000, CAMERASPACEPOSITION 0x00020000,
 * CAMERASPACEREFLECTIONVECTOR 0x00030000 (camera-space, computed
 * in rvtx_at after VIEW; generated coords then go through the
 * texture transform like vertex coords). XYZRHW vertices have no
 * camera space, so generation is skipped for them. */
static int tex_set_size(DWORD fvf,int set){
  static const BYTE tsz[4]={2,3,4,1};
  return tsz[(fvf>>(16+2*set))&3]; }
static void dev_tex_xform(Dev*d,int stage,float*tc,int ncomp){
  DWORD fl=d->tss[stage][24]; int cnt=(int)(fl&0xFF),i;
  float in[4],out[4];
  if(!cnt||cnt>4)return;
  for(i=0;i<4;i++)
    in[i]=(i<cnt&&i<ncomp)?tc[i]:(i==3?1.0f:0.0f);
  for(i=0;i<4;i++)out[i]=in[i];
  mat_apply((float*)d->mats[8+stage],out); /* TEXTUREn */
  if((fl&0x100)&&cnt>=3){ float q=out[cnt-1];
    if(q!=0.0f){ out[0]/=q; out[1]/=q; } }
  tc[0]=out[0];
  if(cnt>1)tc[1]=out[1]; }
/* 把投影後座標依視埠裁剪範圍換成 [-1,1]：遊戲的投影矩陣常不含寬高比（魔法少年 640x480 用高 1.5 的裁剪範圍），忽略它會讓地形與特效直向壓成 0.75 倍、人物浮空 */
static void vp_clip_ndc(Dev*d,float*x,float*y){
  if(!d->vclipOn)return;
  *x=(*x-d->vclip[0])/d->vclip[2]*2.0f-1.0f;
  *y=1.0f-(d->vclip[1]-*y)/d->vclip[3]*2.0f; }
static RVtx rvtx_at(Dev*d,Surface*s,int tl,BYTE*v,int stride,int coff,
    int toff,int soff,int noff,DWORD i){
  float*f=(float*)(v+i*stride); RVtx r; r.ok=1;
  r.c=(coff>=0)?*(DWORD*)((BYTE*)f+coff):0xFFFFFFFF;
  r.sp=(soff>=0&&d->rs[29]&&!(!tl&&noff>=0&&d->rs[137]))?*(DWORD*)((BYTE*)f+soff)&0x00FFFFFF:0; /* 有打光時鏡面已併入頂點色 */
  /* 未啟用層的座標一律歸零：原本留著堆疊垃圾值（含 NaN），內插與裁切照樣拿去算 */
  { int k; for(k=0;k<8;k++){ r.tu[k]=0; r.tv[k]=0; } }
  { int stage; for(stage=0;stage<8;stage++){
    float tc4[4]={0,0,0,1}; int tcn=0;
    DWORD tci=d->tss[stage][11]&0xFFFF0000L;
    r.tu[stage]=0; r.tv[stage]=0;
    if(d->tss[stage][1]==1)break;
    if(stage>0&&!d->tss[stage][1])break;
    if(tci&&!tl)continue; /* generated after VIEW below */
    if(toff>=0){ int set=(int)(d->tss[stage][11]&0xFFFF);
      int sets=(int)((d->curFvf>>8)&0xF),off=toff,k;
      if(set<sets){ float*tc; int k2;
        for(k=0;k<set;k++)off+=tex_set_size(d->curFvf,k)*4;
        tcn=tex_set_size(d->curFvf,set);
        tc=(float*)((BYTE*)f+off);
        for(k2=0;k2<tcn&&k2<4;k2++)tc4[k2]=tc[k2]; } }
    dev_tex_xform(d,stage,tc4,tcn?tcn:2);
    r.tu[stage]=tc4[0]; r.tv[stage]=tc4[1]; } }
  { int i; for(i=0;i<6;i++)r.cd[i]=1.0f; }
  if(tl){ r.x=f[0]; r.y=f[1]; r.z=f[2]; r.iw=sane_iw(f[3]);
    if(f[3]<0.0f)r.ok=0; /* ProcessVertices 標記的視點後方頂點 */
    r.ff=(soff>=0)?(float)((*(DWORD*)((BYTE*)f+soff)>>24)&255)/255.0f
                  :dev_fog_factor(d,r.z);
    return r; }
  { float p[4]; DWORD*vp=(DWORD*)d->viewport;
    float vx=0,vy=0,vw=(float)s->w,vh=(float)s->h,minz=0,maxz=1;
    p[0]=f[0]; p[1]=f[1]; p[2]=f[2]; p[3]=1.0f;
    mat_apply((float*)d->mats[4],p); /* WORLD */
    if(d->rs[152]&0x3F){ int i; /* clip distances, world space */
      for(i=0;i<6;i++){ float*pl=(float*)d->clipPlanes[i];
        r.cd[i]=pl[0]*p[0]+pl[1]*p[1]+pl[2]*p[2]+pl[3]; } }
    if(noff>=0&&d->rs[137]){ float*nf=(float*)((BYTE*)f+noff);
      float*wm=(float*)d->mats[4]; float wn[3]; int j;
      for(j=0;j<3;j++)wn[j]=nf[0]*wm[j]+nf[1]*wm[4+j]+nf[2]*wm[8+j];
      r.c=dev_light_vertex(d,p,wn,r.c,
        (soff>=0)?*(DWORD*)((BYTE*)f+soff):0,coff>=0,soff>=0); }
    mat_apply((float*)d->mats[2],p); /* VIEW */
    r.ff=dev_fog_factor(d,d->rs[48]
      ?fsqrt_(p[0]*p[0]+p[1]*p[1]+p[2]*p[2]):-p[2]);
    { int stage; for(stage=0;stage<8;stage++){
      DWORD tci=d->tss[stage][11]&0xFFFF0000L;
      if(d->tss[stage][1]==1)break;
      if(stage>0&&!d->tss[stage][1])break;
      if(!tci)continue;
      { float gen[4]={0,0,0,1}; int gn=3;
      if(tci==0x00020000L){ /* CAMERASPACEPOSITION */
        gen[0]=p[0]; gen[1]=p[1]; gen[2]=p[2]; }
      else if(tci==0x00010000L||tci==0x00030000L){
        float cn[3]={0,0,1};
        if(noff>=0){ float*nf=(float*)((BYTE*)f+noff);
          float*wm=(float*)d->mats[4]; float*vm=(float*)d->mats[2];
          float wn[3],ln; int j;
          for(j=0;j<3;j++)
            wn[j]=nf[0]*wm[j]+nf[1]*wm[4+j]+nf[2]*wm[8+j];
          for(j=0;j<3;j++)
            cn[j]=wn[0]*vm[j]+wn[1]*vm[4+j]+wn[2]*vm[8+j];
          ln=fsqrt_(cn[0]*cn[0]+cn[1]*cn[1]+cn[2]*cn[2]);
          if(ln>0){ cn[0]/=ln; cn[1]/=ln; cn[2]/=ln; } }
        if(tci==0x00010000L){ /* CAMERASPACENORMAL */
          gen[0]=cn[0]; gen[1]=cn[1]; gen[2]=cn[2]; }
        else { /* CAMERASPACEREFLECTIONVECTOR: R=2(N.V)N-V,
                  V = unit vector from vertex to camera origin */
          float vl=fsqrt_(p[0]*p[0]+p[1]*p[1]+p[2]*p[2]);
          float vx=0,vy=0,vz=1,ndv; int j;
          if(vl>0){ vx=-p[0]/vl; vy=-p[1]/vl; vz=-p[2]/vl; }
          ndv=cn[0]*vx+cn[1]*vy+cn[2]*vz;
          gen[0]=2*ndv*cn[0]-vx; gen[1]=2*ndv*cn[1]-vy;
          gen[2]=2*ndv*cn[2]-vz; (void)j; } }
      else gn=0;
      if(gn){ dev_tex_xform(d,stage,gen,gn);
        r.tu[stage]=gen[0]; r.tv[stage]=gen[1]; } } } }
    mat_apply((float*)d->mats[3],p); /* PROJECTION */
    if(p[3]<=0.000001f){ r.ok=0; r.x=r.y=r.z=0; r.iw=1; return r; }
    r.iw=1.0f/p[3];
    p[0]/=p[3]; p[1]/=p[3]; p[2]/=p[3];
    if(vp[2]&&vp[3]){ vx=(float)vp[0]; vy=(float)vp[1];
      vw=(float)vp[2]; vh=(float)vp[3];
      minz=((float*)d->viewport)[4]; maxz=((float*)d->viewport)[5]; }
    r.x=p[0]; r.y=p[1]; vp_clip_ndc(d,&r.x,&r.y);
    r.x=vx+(r.x+1.0f)*0.5f*vw;
    r.y=vy+(1.0f-r.y)*0.5f*vh;
    r.z=minz+p[2]*(maxz-minz); }
  return r; }
/* ProcessVertices：未轉換來源（XYZ）算成螢幕座標（XYZRHW）寫入目的緩衝。
 * 原本只整批複製，地圖網格等於以模型座標當螢幕座標畫（魔法少年世界地圖不見）。 */
/* 視埠與裁剪範圍交給宿主（raster_host.js 的 loadXform 同一版面，11 個字組） */
static void host_xform(Dev*d,DWORD*o,float vx,float vy,float vw,float vh,float minz,float maxz){ float*f=(float*)o; int i;
  f[0]=vx; f[1]=vy; f[2]=vw; f[3]=vh; f[4]=minz; f[5]=maxz; o[6]=(DWORD)d->vclipOn; for(i=0;i<4;i++)f[7+i]=d->vclip[i]; }
static int vb_transform(VBuf*b,DWORD dstI,DWORD count,VBuf*s,DWORD srcI,void*dev,DWORD op){
  Dev*d=(Dev*)dev; int ss,sc,stl,st,ssp,sn,ds,dc,dtl,dt,dsp,dn; DWORD i,*vp; Surface*rt;
  float vx=0,vy=0,vw,vh,minz=0,maxz=1;
  if(!d||!b->data||!fvf_parse(s->fvf,&ss,&sc,&stl,&st,&ssp,&sn)||stl)return 0;
  if(!fvf_parse(b->fvf,&ds,&dc,&dtl,&dt,&dsp,&dn)||!dtl)return 0;
  rt=(Surface*)d->surf; vp=(DWORD*)d->viewport;
  vw=rt?(float)rt->w:640.0f; vh=rt?(float)rt->h:480.0f;
  if(vp[2]&&vp[3]){ vx=(float)vp[0]; vy=(float)vp[1]; vw=(float)vp[2]; vh=(float)vp[3];
    minz=((float*)d->viewport)[4]; maxz=((float*)d->viewport)[5]; }
#ifndef RASTER_NO_HOST
  if(BATCH_HOSTFLAG==BATCH_MAGIC&&!((op&0x400)&&sn>=0&&d->rs[137])&&dstI<b->num&&srcI<s->num){
    static DWORD g_pv[26]; int k,ok=1,sets=(int)((b->fvf>>8)&0xF),ssets=(int)((s->fvf>>8)&0xF); DWORD n=count;
    if(dt<0||st<0)sets=0; else if(ssets<sets)sets=ssets;
    for(k=0;k<sets;k++)if(tex_set_size(b->fvf,k)!=2||tex_set_size(s->fvf,k)!=2)ok=0;
    if(n>b->num-dstI)n=b->num-dstI; if(n>s->num-srcI)n=s->num-srcI;
    if(ok){ g_pv[0]=(DWORD)(s->data+srcI*s->stride); g_pv[1]=s->stride; g_pv[2]=n; g_pv[3]=(DWORD)(b->data+dstI*b->stride); g_pv[4]=b->stride;
      g_pv[5]=(DWORD)sc; g_pv[6]=(DWORD)ssp; g_pv[7]=(DWORD)dc; g_pv[8]=(DWORD)dsp; g_pv[9]=(DWORD)st; g_pv[10]=(DWORD)dt; g_pv[11]=(DWORD)sets*2;
      host_xform(d,g_pv+12,vx,vy,vw,vh,minz,maxz); g_pv[23]=(DWORD)d->mats[4]; g_pv[24]=(DWORD)d->mats[2]; g_pv[25]=(DWORD)d->mats[3];
      HOST_CALL(PV_MAGIC,g_pv); return 1; } }
#endif
  for(i=0;i<count;i++){ DWORD di=dstI+i,si=srcI+i,col,spec; float*in,*out,p[4]; int k,sets,n;
    if(di>=b->num||si>=s->num)break;
    in=(float*)(s->data+si*s->stride); out=(float*)(b->data+di*b->stride);
    p[0]=in[0]; p[1]=in[1]; p[2]=in[2]; p[3]=1.0f;
    mat_apply((float*)d->mats[4],p);
    col=sc>=0?*(DWORD*)((BYTE*)in+sc):0xFFFFFFFF;
    spec=ssp>=0?*(DWORD*)((BYTE*)in+ssp):0;
    if((op&0x400)&&sn>=0&&d->rs[137]){ float*nf=(float*)((BYTE*)in+sn); float*wm=(float*)d->mats[4]; float wn[3];
      for(k=0;k<3;k++)wn[k]=nf[0]*wm[k]+nf[1]*wm[4+k]+nf[2]*wm[8+k];
      col=dev_light_vertex(d,p,wn,col,spec,sc>=0,ssp>=0); spec&=0xFF000000; /* 鏡面已併入頂點色，別再加一次 */ }
    mat_apply((float*)d->mats[2],p);
    mat_apply((float*)d->mats[3],p);
    if(p[3]>0.000001f){ float iw=1.0f/p[3];
      { float nx=p[0]*iw,ny=p[1]*iw; vp_clip_ndc(d,&nx,&ny); out[0]=vx+(nx+1.0f)*0.5f*vw; out[1]=vy+(1.0f-ny)*0.5f*vh; }
      out[2]=minz+p[2]*iw*(maxz-minz); out[3]=iw; }
    else { out[0]=out[1]=out[2]=0.0f; out[3]=-1.0f; col&=0x00FFFFFF; } /* 在視點後方：rhw<0 作記號，繪製時整個三角形丟掉 */
    if(dc>=0)*(DWORD*)((BYTE*)out+dc)=col;
    if(dsp>=0)*(DWORD*)((BYTE*)out+dsp)=spec;
    sets=(int)((b->fvf>>8)&0xF);
    if(dt>=0&&st>=0){ int off=dt,soffs=st; int ssets=(int)((s->fvf>>8)&0xF);
      for(k=0;k<sets&&k<ssets;k++){ int dsz=tex_set_size(b->fvf,k),ssz=tex_set_size(s->fvf,k);
        for(n=0;n<dsz;n++)*(float*)((BYTE*)out+off+n*4)=n<ssz?*(float*)((BYTE*)in+soffs+n*4):0.0f;
        off+=dsz*4; soffs+=ssz*4; } } }
  return 1; }
/* 整批三角形一次交給宿主（逐個敲門時，客體取頂點與準備參數比實際畫像素還久）。
 * 條件同 dev_tri_fast，再加上：沒有使用者裁切面、打光、座標產生與貼圖矩陣。回 0＝沒畫，走逐個三角形。 */
static int dev_batch(Dev*d,Surface*s,DWORD t,int tl,BYTE*v,int stride,int coff,int toff,int soff,int noff,DWORD count,WORD*idx,DWORD n){
#ifndef RASTER_NO_HOST
  RVtx z; int i,ok; DWORD r,*vp=(DWORD*)d->viewport; BYTE*p=(BYTE*)&z;
  float vx=0,vy=0,vw=(float)s->w,vh=(float)s->h,minz=0,maxz=1;
  if(BATCH_HOSTFLAG!=BATCH_MAGIC||RASTER_HOSTFLAG!=RASTER_MAGIC||t<4||t>6||n<3)FALL(15);
  if(dev_clip_any(d))FALL(16);
  if((stride&3)||((DWORD)v&3)||((DWORD)idx&1)||(d->tss[0][24]&0xFF))FALL(17);
  if(!tl&&((noff>=0&&d->rs[137])||(d->tss[0][11]&0xFFFF0000L)))FALL(18);
  if(toff>=0){ int set=(int)(d->tss[0][11]&0xFFFF),sets=(int)((d->curFvf>>8)&0xF),k;
    if(set>=sets)toff=-1; else { for(k=0;k<set;k++)toff+=tex_set_size(d->curFvf,k)*4; if(tex_set_size(d->curFvf,set)<2)FALL(17); } }
  for(i=0;i<(int)sizeof(z);i++)p[i]=0;
  g_rsetup=1; ok=dev_tri_fast(d,s,&z,&z,&z,1.0f,0,0,0,0); g_rsetup=0;
  if(!ok)return 0;
  g_rp[46]=(DWORD)v; g_rp[47]=(DWORD)stride; g_rp[48]=count; g_rp[49]=(DWORD)idx; g_rp[50]=n; g_rp[51]=t;
  g_rp[52]=(DWORD)coff; g_rp[53]=(DWORD)toff; g_rp[54]=(soff>=0&&d->rs[29])?(DWORD)soff:0xFFFFFFFFu;
  g_rp[55]=(DWORD)tl; g_rp[56]=d->rs[22]; g_rp[57]=s->h;
  if(vp[2]&&vp[3]){ vx=(float)vp[0]; vy=(float)vp[1]; vw=(float)vp[2]; vh=(float)vp[3]; minz=((float*)d->viewport)[4]; maxz=((float*)d->viewport)[5]; }
  host_xform(d,g_rp+58,vx,vy,vw,vh,minz,maxz);
  g_rp[69]=(DWORD)d->mats[4]; g_rp[70]=(DWORD)d->mats[2]; g_rp[71]=(DWORD)d->mats[3];
  /* ring 入列：先預檢貼圖座標範圍（宿主超限回 FFFFFFFF 要客體走通用路徑，延後就無法重演） */
  if(ring_on()&&count<=(1u<<20)){
    int bad=0;
    if(g_rp[8]&&toff>=0){ DWORD tw=g_rp[9],th=g_rp[10],fl=(g_rp[76]>>8)==(TEXWRAP_MAGIC>>8)?g_rp[76]&7:0;
      float lim=(fl&3)?(float)(16000-(tw>th?tw:th)):16000.0f; DWORD vi;
      /* |u*tw|<lim 改成比較浮點數的位元（去掉符號位，NaN／無限大一定超過）：逐頂點只剩整數載入與比較，
       * 不走 x87。門檻乘 0.99999 往保守方向取，邊界上寧可走通用路徑。 */
      union{ float f; DWORD u; } lu,lv; const BYTE*p=v+toff;
      lu.f=lim>0.0f?lim/(float)tw*0.99999f:0.0f; lv.f=lim>0.0f?lim/(float)th*0.99999f:0.0f;
      for(vi=0;vi<count;vi++,p+=stride)
        if((((const DWORD*)p)[0]&0x7FFFFFFFu)>=lu.u||(((const DWORD*)p)[1]&0x7FFFFFFFu)>=lv.u){ bad=1; break; } }
    if(!bad){
      DWORD need=count*(DWORD)stride+(idx?n*2:0)+(tl?0:192);   /* 已轉換頂點不用矩陣，省每批 192 位元組 arena 複製 */
      DWORD *e=ring_entry(1,need);
      if(e){ int wi; BYTE *ar;
        for(wi=0;wi<77;wi++)e[wi]=g_rp[wi];
        ar=ring_arena(count*(DWORD)stride); memcpy_(ar,v,count*(DWORD)stride); e[46]=(DWORD)ar;
        if(idx){ ar=ring_arena(n*2); memcpy_(ar,idx,n*2); e[49]=(DWORD)ar; }
        if(tl){ e[69]=e[70]=e[71]=0; }
        else for(wi=0;wi<3;wi++){ ar=ring_arena(64); memcpy_(ar,(void*)g_rp[69+wi],64); e[69+wi]=(DWORD)ar; }
        return 1; } } }
  ring_flush();
  r=HOST_CALL(BATCH_MAGIC,g_rp);
  if(r==0xFFFFFFFFu)FALL(12);   /* 貼圖座標超出定點範圍，宿主沒畫 */
  d->px+=r; return 1;
#else
  return 0;
#endif
}
static void dev_raster(Dev*d,DWORD t,DWORD fvf,BYTE*v,DWORD count,
    WORD*idx,DWORD icount){
  Surface*s=(Surface*)d->surf; int stride,coff,tl,toff,soff,noff; TEXVER_BUMP(s);
  DWORD i,n=idx?icount:count;
  if(!s||!s->pixels||!v)return;
  d->curFvf=fvf;
  if(!fvf_parse(fvf,&stride,&coff,&tl,&toff,&soff,&noff)){
    if(d->draws<4)lognum("Dev draw unsupported fvf=",(LONG)fvf); return; }
  if(dev_batch(d,s,t,tl,v,stride,coff,toff,soff,noff,count,idx,n))return;
  if(t>=4&&t<=6&&n>=3)why_report(1,t==4?n/3:n-2);
  if(t==1){ /* POINTLIST */
    gpu_sync_all();
    for(i=0;i<n;i++){ RVtx a=rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i);
      if(a.ok&&!dev_clip_out(d,a))dev_put(d,s,(int)a.x,(int)a.y,a.z,dev_shade(d,a.c,a.tu,a.tv),a.ff); } }
  else if(t==2){ /* LINELIST */
    for(i=0;i+1<n;i+=2)dev_line(d,s,rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i+1]:i+1)); }
  else if(t==3){ /* LINESTRIP */
    for(i=0;i+1<n;i++)dev_line(d,s,rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i+1]:i+1)); }
  else if(t==4){ /* TRIANGLELIST */
    for(i=0;i+2<n;i+=3)dev_tri(d,s,rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i+1]:i+1),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i+2]:i+2)); }
  else if(t==5){ /* TRIANGLESTRIP */
    for(i=0;i+2<n;i++){ DWORD i1=i+1+(i&1),i2=i+2-(i&1); /* 奇數三角形繞向相反，交換兩點保持一致 */
      dev_tri(d,s,rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i1]:i1),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i2]:i2)); } }
  else if(t==6){ /* TRIANGLEFAN */
    for(i=1;i+1<n;i++)dev_tri(d,s,rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[0]:0),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i]:i),
      rvtx_at(d,s,tl,v,stride,coff,toff,soff,noff,idx?idx[i+1]:i+1)); } }
static HRESULT WINAPI Dev_Clear(void*self,DWORD n,void*rects,DWORD flags,
    DWORD color,float z,DWORD stencil){Dev*d=self; Surface*s=(Surface*)d->surf; TEXVER_BUMP(s);

  if(d->clears<4||(d->clears&1023)==0){
    lognum("Dev_Clear n=",(LONG)n); lognum("Dev_Clear flags=",(LONG)flags);
    lognum("Dev_Clear color=",(LONG)color); }
  if(s&&s->pixels&&(flags&1)){ /* D3DCLEAR_TARGET */
    DWORD c=surf_color(s,color),i,cnt=(rects&&n)?n:1; LONG all[4]={0,0,(LONG)s->w,(LONG)s->h}; LONG*r=(rects&&n)?(LONG*)rects:all;
    for(i=0;i<cnt;i++)if(!(s->bpp>8&&(ring_clear(1,s->pixels,s->w,s->h,s->pitch,s->bpp,c,r[i*4],r[i*4+1],r[i*4+2],r[i*4+3])
        ||gpu_clear(1,s->pixels,s->w,s->h,s->pitch,s->bpp,c,r[i*4],r[i*4+1],r[i*4+2],r[i*4+3])))){
      gpu_sync(s); surf_fill_rect(s,r[i*4],r[i*4+1],r[i*4+2],r[i*4+3],color); }
    d->px+=s->w*s->h; }
  if(s&&(flags&2)){ float*zb=dev_zbuf(d,s); /* D3DCLEAR_ZBUFFER */
    if(zb){ DWORD i,cnt=(rects&&n)?n:1; LONG all[4]={0,0,(LONG)s->w,(LONG)s->h}; LONG*r=(rects&&n)?(LONG*)rects:all;
      union { float f; DWORD u; } zv; zv.f=z;
      for(i=0;i<cnt;i++){ LONG y,x1=r[i*4],y1=r[i*4+1],x2=r[i*4+2],y2=r[i*4+3];
        if(x1<0)x1=0; if(y1<0)y1=0;
        if(x2>(LONG)s->w)x2=(LONG)s->w;
        if(y2>(LONG)s->h)y2=(LONG)s->h;
        if(x2<=x1||y2<=y1||ring_clear(2,zb,s->w,s->h,s->w*4,32,zv.u,x1,y1,x2,y2)||gpu_clear(2,zb,s->w,s->h,s->w*4,32,zv.u,x1,y1,x2,y2))continue;
        for(y=y1;y<y2;y++)fill_dw(zb+y*s->w+x1,zv.u,x2-x1); } } }
  if(s&&(flags&4)){ BYTE*sb=dev_sbuf(d,s); /* D3DCLEAR_STENCIL */
    if(sb){ BYTE v=(BYTE)(stencil&255);
      if(rects&&n){ DWORD i; LONG*r=(LONG*)rects;
        for(i=0;i<n;i++){ LONG x,y,x1=r[i*4],y1=r[i*4+1],
            x2=r[i*4+2],y2=r[i*4+3];
          if(x1<0)x1=0; if(y1<0)y1=0;
          if(x2>(LONG)s->w)x2=(LONG)s->w;
          if(y2>(LONG)s->h)y2=(LONG)s->h;
          for(y=y1;y<y2;y++)for(x=x1;x<x2;x++)sb[y*s->w+x]=v; } }
      else { DWORD i,cnt=s->w*s->h;
        for(i=0;i<cnt;i++)sb[i]=v; } } }
  d->clears++; return DD_OK;}
static HRESULT WINAPI Dev_SetTransform(void*self,DWORD type,void*mat){
  Dev*d=self; int sl=mat_slot(type);
  if(mat&&sl>=0)memcpy_(d->mats[sl],mat,64); return DD_OK;}
static HRESULT WINAPI Dev_GetTransform(void*self,DWORD type,void*mat){
  Dev*d=self; int sl=mat_slot(type);
  if(mat&&sl>=0)memcpy_(mat,d->mats[sl],64); return DD_OK;}
static HRESULT WINAPI Dev_SetViewport(void*self,void*vp){Dev*d=self;
  if(vp){ memcpy_(d->viewport,vp,40); d->vclipOn=0; } logmsg("Dev_SetViewport\n");
  return DD_OK;}
/* D3D：新矩陣＝傳入矩陣 × 目前矩陣（列向量，傳入的先作用） */
static HRESULT WINAPI Dev_MultiplyTransform(void*self,DWORD type,void*mat){
  Dev*d=self; int sl=mat_slot(type); float cur[16],giv[16],out[16];
  int i,j,k; logmsg("Dev_MultiplyTransform\n");
  if(!mat||sl<0)return DD_OK;
  memcpy_(cur,d->mats[sl],64); memcpy_(giv,mat,64);
  for(i=0;i<4;i++)for(j=0;j<4;j++){ float a=0;
    for(k=0;k<4;k++)a+=giv[i*4+k]*cur[k*4+j]; out[i*4+j]=a; }
  memcpy_(d->mats[sl],out,64); return DD_OK;}
static HRESULT WINAPI Dev_GetViewport(void*self,void*vp){Dev*d=self;
  if(vp)memcpy_(vp,d->viewport,40); return DD_OK;}
static HRESULT WINAPI Dev_SetMaterial(void*self,void*m){Dev*d=self;
  if(m)memcpy_(d->material,m,68); return DD_OK;}
static HRESULT WINAPI Dev_GetMaterial(void*self,void*m){Dev*d=self;
  if(m)memcpy_(m,d->material,68); return DD_OK;}
static HRESULT WINAPI Dev_SetLight(void*self,DWORD i,void*l){Dev*d=self;
  if(l&&i<16)memcpy_(d->lights[i],l,104); return DD_OK;}
static HRESULT WINAPI Dev_GetLight(void*self,DWORD i,void*l){Dev*d=self;
  if(l&&i<16)memcpy_(l,d->lights[i],104); return DD_OK;}
static HRESULT WINAPI Dev_SetRenderState(void*self,DWORD s,DWORD v){
  Dev*d=self; if(s<256)d->rs[s]=v; if(s==14)d->zWriteSet=1;
  /* WRAPU(5)／WRAPV(6) 是舊式寫法，等同 WRAP0(128) 的 bit0／bit1；兩邊互相同步，後寫者贏 */
  if(s==5||s==6){ DWORD bit=(s==5)?1:2; if(v)d->rs[128]|=bit; else d->rs[128]&=~bit; }
  if(s==128){ d->rs[5]=v&1; d->rs[6]=(v>>1)&1; }
  return DD_OK;}
static HRESULT WINAPI Dev_GetRenderState(void*self,DWORD s,DWORD*out){
  Dev*d=self; if(out)*out=(s<256)?d->rs[s]:0; return DD_OK;}
static void dev_draw(Dev*d,DWORD count){
  if(d->draws<4||(d->draws&4095)==0)
    lognum("Dev_Draw count=",(LONG)count);
  d->draws++; d->verts+=count; }
static HRESULT WINAPI Dev_DrawPrimitive(void*self,DWORD t,DWORD fvf,
    void*v,DWORD count,DWORD flags){(void)flags;
  dev_raster((Dev*)self,t,fvf,(BYTE*)v,count,NULL,0);
  dev_draw((Dev*)self,count); return DD_OK;}
static HRESULT WINAPI Dev_DrawIndexedPrimitive(void*self,DWORD t,DWORD fvf,
    void*v,DWORD vc,void*idx,DWORD ic,DWORD flags){
  (void)vc;(void)flags;
  dev_raster((Dev*)self,t,fvf,(BYTE*)v,vc,(WORD*)idx,ic);
  dev_draw((Dev*)self,ic); return DD_OK;}
static HRESULT WINAPI Dev_DrawPrimitiveStrided(void*self,DWORD t,DWORD fvf,
    void*data,DWORD count,DWORD flags){ BYTE*v; DWORD stride; (void)flags;
  v=strided_gather(fvf,data,0,count,&stride);
  if(v){ dev_raster((Dev*)self,t,fvf,v,count,NULL,0); free_(v); }
  dev_draw((Dev*)self,count); return DD_OK;}
static HRESULT WINAPI Dev_DrawIndexedPrimitiveStrided(void*self,DWORD t,
    DWORD fvf,void*data,DWORD vc,void*idx,DWORD ic,DWORD flags){ BYTE*v; DWORD stride; (void)flags;
  v=strided_gather(fvf,data,0,vc,&stride);
  if(v){ dev_raster((Dev*)self,t,fvf,v,vc,(WORD*)idx,ic); free_(v); }
  dev_draw((Dev*)self,ic); return DD_OK;}
static HRESULT WINAPI Dev_DrawPrimitiveVB(void*self,DWORD t,void*vb,
    DWORD start,DWORD count,DWORD flags){VBuf*b=(VBuf*)vb;(void)flags;
  if(b&&b->data&&start<b->num){
    if(start+count>b->num)count=b->num-start;
    dev_raster((Dev*)self,t,b->fvf,b->data+start*b->stride,count,NULL,0); }
  dev_draw((Dev*)self,count); return DD_OK;}
static HRESULT WINAPI Dev_DrawIndexedPrimitiveVB(void*self,DWORD t,void*vb,
    DWORD start,DWORD count,void*idx,DWORD ic,DWORD flags){
  VBuf*b=(VBuf*)vb;(void)flags;
  if(b&&b->data&&start<b->num)
    dev_raster((Dev*)self,t,b->fvf,b->data+start*b->stride,count,
      (WORD*)idx,ic);
  dev_draw((Dev*)self,ic); return DD_OK;}
static HRESULT WINAPI Dev_ComputeSphereVisibility(void*self,void*c,void*r,
    DWORD n,DWORD flags,DWORD*out){int i;(void)self;(void)c;(void)r;
  (void)flags; if(out)for(i=0;i<(int)n;i++)out[i]=0; return DD_OK;}
static HRESULT WINAPI Dev_GetTexture(void*self,DWORD stage,void**out){
  Dev*d=self; if(!out)return DDERR_INVALIDPARAMS;
  *out=(stage<8)?d->tex[stage]:NULL; return DD_OK;}
/* 舊式混合的透明度來源依貼圖而定（與 Wine 相同）：MODULATE、DECAL 在貼圖有
 * alpha 時取貼圖的，沒有時取頂點的。換貼圖或換模式時重算。 */
static void legacy_tblend_alpha(Dev*d){
  Surface*t=(Surface*)d->tex[0]; int has;
  if(d->tblend!=1&&d->tblend!=2)return;
  has=t&&(t->am||(t->pff&1));
  d->tss[0][4]=2; d->tss[0][5]=has?2:0; }
static HRESULT WINAPI Dev_SetTexture(void*self,DWORD stage,void*tex){
  Dev*d=self; if(stage<8)d->tex[stage]=tex;
  if(!stage)legacy_tblend_alpha(d);
  logmsg("Dev_SetTexture\n"); return DD_OK;}
static HRESULT WINAPI Dev_GetTextureStageState(void*self,DWORD stage,
    DWORD type,DWORD*out){Dev*d=self;
  if(out)*out=(stage<8&&type<32)?d->tss[stage][type]:0; return DD_OK;}
static HRESULT WINAPI Dev_SetTextureStageState(void*self,DWORD stage,
    DWORD type,DWORD v){Dev*d=self;
  if(!stage&&type>=1&&type<=6)d->tblend=0;
  if(stage<8&&type<32){
    /* ADDRESS(12) 同時定 U／V（取樣優先看 13／14，只寫 12 會被舊值蓋掉） */
    if(type==12)d->tss[stage][12]=d->tss[stage][13]=d->tss[stage][14]=v;
    else d->tss[stage][type]=v; }
  if(!stage){ /* 與舊式 render state 同步，GetRenderState 讀到後寫者的值 */
    if(type==12)d->rs[3]=d->rs[44]=d->rs[45]=v;
    else if(type==13)d->rs[44]=v;
    else if(type==14)d->rs[45]=v;
    else if(type==15)d->rs[43]=v;                    /* BORDERCOLOR */
    else if(type==16)d->rs[17]=(v==2)?2:1;           /* MAGFILTER -> TEXTUREMAG */
    else if(type==17||type==18){ DWORD mn=d->tss[0][17],mp=d->tss[0][18];
      d->rs[18]=(mp==2)?(mn==2?6:4):(mp==1)?(mn==2?5:3):(mn==2?2:1); } } /* MIN／MIP -> TEXTUREMIN */
  return DD_OK;}
static HRESULT WINAPI Dev_ValidateDevice(void*self,DWORD*passes){
  (void)self; if(passes)*passes=1; return DD_OK;}
static HRESULT WINAPI Dev_LightEnable(void*self,DWORD i,DWORD on){
  Dev*d=self; if(i<16)d->lightEnable[i]=on; return DD_OK;}
static HRESULT WINAPI Dev_GetLightEnable(void*self,DWORD i,DWORD*out){
  Dev*d=self; if(out)*out=(i<16)?d->lightEnable[i]:0; return DD_OK;}
static HRESULT WINAPI Dev_SetClipPlane(void*self,DWORD i,void*p){
  Dev*d=self; if(p&&i<6)memcpy_(d->clipPlanes[i],p,16); return DD_OK;}
static HRESULT WINAPI Dev_GetClipPlane(void*self,DWORD i,void*p){
  Dev*d=self; if(p&&i<6)memcpy_(p,d->clipPlanes[i],16); return DD_OK;}
/* 狀態區塊（D3D7）：裝置狀態是 Dev 中 rs..zbuf 之前的連續欄位，逐字組記錄 */
#define SB_OFF __builtin_offsetof(Dev,rs)
#define SB_WORDS ((__builtin_offsetof(Dev,zbuf)-SB_OFF)/4)
#define SB_NONE 0xFEEDFACEu
typedef struct { DWORD val[SB_WORDS]; BYTE mask[SB_WORDS]; } StateBlk;
static DWORD *sb_area(Dev*d){ return (DWORD*)((BYTE*)d+SB_OFF); }
static int sb_add(Dev*d,StateBlk*b){ int i; for(i=1;i<64;i++)if(!d->blocks[i]){ d->blocks[i]=b; return i; } free_(b); return 0; }
static StateBlk *sb_get(Dev*d,DWORD h){ return (h>0&&h<64)?d->blocks[h]:NULL; }
static HRESULT WINAPI Dev_BeginStateBlock(void*self){Dev*d=self; DWORD i,*a=sb_area(d),*keep;
  if(d->rec)return DDERR_INVALIDPARAMS; keep=alloc(SB_WORDS*4); if(!keep)return DDERR_UNSUPPORTED;
  memcpy_(keep,a,SB_WORDS*4); for(i=0;i<SB_WORDS;i++)a[i]=SB_NONE; d->rec=keep; return DD_OK;}
static HRESULT WINAPI Dev_EndStateBlock(void*self,DWORD*out){Dev*d=self; DWORD i,*a=sb_area(d),*keep=d->rec; StateBlk*b;
  if(!keep||!out)return DDERR_INVALIDPARAMS; b=alloc(sizeof(StateBlk));
  if(b)for(i=0;i<SB_WORDS;i++){ b->mask[i]=a[i]!=SB_NONE; b->val[i]=a[i]; }
  memcpy_(a,keep,SB_WORDS*4); free_(keep); d->rec=NULL;
  if(!b)return DDERR_UNSUPPORTED; *out=sb_add(d,b); return *out?DD_OK:DDERR_UNSUPPORTED;}
static HRESULT WINAPI Dev_CreateStateBlock(void*self,DWORD type,DWORD*out){Dev*d=self; DWORD i; StateBlk*b;
  (void)type; if(!out)return DDERR_INVALIDPARAMS; b=alloc(sizeof(StateBlk)); if(!b)return DDERR_UNSUPPORTED;
  for(i=0;i<SB_WORDS;i++){ b->mask[i]=1; b->val[i]=sb_area(d)[i]; }
  *out=sb_add(d,b); return *out?DD_OK:DDERR_UNSUPPORTED;}
static HRESULT WINAPI Dev_ApplyStateBlock(void*self,DWORD h){Dev*d=self; StateBlk*b=sb_get(d,h); DWORD i,*a=sb_area(d);
  if(!b)return DDERR_INVALIDPARAMS; for(i=0;i<SB_WORDS;i++)if(b->mask[i])a[i]=b->val[i]; return DD_OK;}
static HRESULT WINAPI Dev_CaptureStateBlock(void*self,DWORD h){Dev*d=self; StateBlk*b=sb_get(d,h); DWORD i,*a=sb_area(d);
  if(!b)return DDERR_INVALIDPARAMS; for(i=0;i<SB_WORDS;i++)if(b->mask[i])b->val[i]=a[i]; return DD_OK;}
static HRESULT WINAPI Dev_DeleteStateBlock(void*self,DWORD h){Dev*d=self; StateBlk*b=sb_get(d,h);
  if(!b)return DDERR_INVALIDPARAMS; free_(b); d->blocks[h]=NULL; return DD_OK;}
/* 貼圖本來就在系統記憶體（繪製時直接讀），預載入只需驗證指標 */
static HRESULT WINAPI Dev_PreLoad(void*self,void*tex){(void)self; return tex?DD_OK:DDERR_INVALIDPARAMS;}
static HRESULT WINAPI Dev_SetClipStatus(void*self,void*cs){ if(!cs)return DDERR_INVALIDPARAMS;
  memcpy_(((Dev*)self)->clipStatus,cs,32); return DD_OK;}
static HRESULT WINAPI Dev_GetClipStatus(void*self,void*cs){ if(!cs)return DDERR_INVALIDPARAMS;
  memcpy_(cs,((Dev*)self)->clipStatus,32); return DD_OK;}
static HRESULT WINAPI Dev_Load(void*self,void*dst,const LONG*pt,void*src,RECT_*rc,DWORD flags){
  Surface*ss=src; RECT_ r; (void)self;(void)flags; if(!dst||!ss)return DDERR_INVALIDPARAMS;
  r.left=pt?pt[0]:0; r.top=pt?pt[1]:0;
  r.right=r.left+(rc?rc->right-rc->left:(LONG)ss->w); r.bottom=r.top+(rc?rc->bottom-rc->top:(LONG)ss->h);
  if(ss->pal)((Surface*)dst)->pal=ss->pal;
  return Surf_Blt(dst,&r,src,rc,0,NULL); }
static HRESULT WINAPI Dev_GetInfo(void*self,DWORD id,void*buf,DWORD size){
  (void)self;(void)id;(void)buf;(void)size;
  logmsg("Dev_GetInfo unsupported\n"); return DDERR_UNSUPPORTED;}
static void *dev_vt[]={(void*)Dev_QI,(void*)Dev_AddRef,(void*)Dev_Release,
  (void*)Dev_GetCaps,(void*)Dev_EnumTextureFormats,(void*)Dev_BeginScene,
  (void*)Dev_EndScene,(void*)Dev_GetDirect3D,(void*)Dev_SetRenderTarget,
  (void*)Dev_GetRenderTarget,(void*)Dev_Clear,(void*)Dev_SetTransform,
  (void*)Dev_GetTransform,(void*)Dev_SetViewport,
  (void*)Dev_MultiplyTransform,
  (void*)Dev_GetViewport,(void*)Dev_SetMaterial,(void*)Dev_GetMaterial,
  (void*)Dev_SetLight,(void*)Dev_GetLight,(void*)Dev_SetRenderState,
  (void*)Dev_GetRenderState,(void*)Dev_BeginStateBlock,(void*)Dev_EndStateBlock,
  (void*)Dev_PreLoad,(void*)Dev_DrawPrimitive,
  (void*)Dev_DrawIndexedPrimitive,(void*)Dev_SetClipStatus,
  (void*)Dev_GetClipStatus,(void*)Dev_DrawPrimitiveStrided,
  (void*)Dev_DrawIndexedPrimitiveStrided,(void*)Dev_DrawPrimitiveVB,
  (void*)Dev_DrawIndexedPrimitiveVB,(void*)Dev_ComputeSphereVisibility,
  (void*)Dev_GetTexture,(void*)Dev_SetTexture,
  (void*)Dev_GetTextureStageState,(void*)Dev_SetTextureStageState,
  (void*)Dev_ValidateDevice,(void*)Dev_ApplyStateBlock,(void*)Dev_CaptureStateBlock,
  (void*)Dev_DeleteStateBlock,(void*)Dev_CreateStateBlock,(void*)Dev_Load,
  (void*)Dev_LightEnable,(void*)Dev_GetLightEnable,
  (void*)Dev_SetClipPlane,(void*)Dev_GetClipPlane,(void*)Dev_GetInfo};
static HRESULT WINAPI D3D_CreateDevice(void*self,const void*clsid,
    void*surf,void**out){
  Dev*d; int i; (void)self;
  logmsg("D3D_CreateDevice\n");
  if(clsid)lognum("D3D_CreateDevice clsid0=",(LONG)iid0(clsid));
  if(!out)return DDERR_INVALIDPARAMS;
  d=alloc(sizeof(Dev)); memset_(d,0,sizeof(Dev));
  d->vt=dev_vt; d->ref=1; d->surf=surf;
  for(i=0;i<16;i++){ d->mats[i][0]=0x3F800000L; d->mats[i][5]=0x3F800000L;
    d->mats[i][10]=0x3F800000L; d->mats[i][15]=0x3F800000L; }
  d->rs[53]=1; d->rs[54]=1; d->rs[55]=1; /* stencil ops KEEP */
  d->rs[56]=8; /* STENCILFUNC ALWAYS */
  d->rs[58]=0xFF; d->rs[59]=0xFF; /* stencil masks */
  d->rs[137]=1; /* LIGHTING default on */
  d->rs[141]=1; /* COLORVERTEX default on */
  d->rs[22]=3; /* CULLMODE 預設 D3DCULL_CCW（背向鏡頭的面不畫） */
  { int st; for(st=0;st<8;st++){ d->tss[st][2]=2; d->tss[st][3]=1;
      d->tss[st][5]=2; d->tss[st][6]=1;
      d->tss[st][12]=d->tss[st][13]=d->tss[st][14]=1; /* ADDRESS 預設 WRAP */
      d->tss[st][16]=d->tss[st][17]=1; } } /* MAG／MIN 預設 POINT；TEXTURE/CURRENT 同上 */
  d->rs[4]=1; /* TEXTUREPERSPECTIVE 預設開（IDirect3DDevice3 起）；舊式定址／過濾預設同 tss[0] */
  d->rs[3]=d->rs[44]=d->rs[45]=1; d->rs[17]=d->rs[18]=1;
  { float*mt=(float*)d->material; int j;
    for(j=0;j<4;j++){ mt[j]=1.0f; mt[4+j]=1.0f; } }
  *out=d; return DD_OK;
}
static void *dev3_vt[];
static HRESULT WINAPI D3D_CreateDevice3(void*self,const void*clsid,
    void*surf,void**out,void*unk){(void)unk;
  { HRESULT hr=D3D_CreateDevice(self,clsid,surf,out);
    if(hr==DD_OK)((Dev*)*out)->vt=dev3_vt; return hr; }}
static HRESULT WINAPI D3D_CreateVertexBuffer(void*self,void*desc,
    void**out,DWORD flags){DWORD*d=(DWORD*)desc; VBuf*b; DWORD num,stride;
  (void)self;(void)flags; logmsg("D3D_CreateVertexBuffer\n");
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(!d)return DDERR_INVALIDPARAMS;
  num=d[3]; stride=(DWORD)fvf_stride(d[2]);
  lognum("D3D_CreateVertexBuffer fvf=",(LONG)d[2]);
  lognum("D3D_CreateVertexBuffer num=",(LONG)num);
  if(!stride||num>(1u<<20))return DDERR_INVALIDPARAMS;
  b=alloc(sizeof(VBuf)); memset_(b,0,sizeof(VBuf));
  b->vt=vb_vt; b->ref=1; b->caps=d[1]; b->fvf=d[2]; b->num=num;
  b->stride=stride; b->data=alloc(num*stride);
  if(num&&!b->data){ free_(b); return DDERR_UNSUPPORTED; }
  *out=b; return DD_OK;}
static HRESULT WINAPI D3D_CreateVertexBuffer3(void*self,void*desc,
    void**out,DWORD flags,void*unk){(void)unk;
  return D3D_CreateVertexBuffer(self,desc,out,flags);}
/* 受管理貼圖只存在系統記憶體，沒有顯示記憶體副本要逐出 */
static HRESULT WINAPI D3D_EvictManagedTextures(void*self){(void)self; return DD_OK;}
static HRESULT WINAPI D3D_Initialize(void*self,void*guid){(void)self;(void)guid; return DDERR_ALREADYINITIALIZED;}
static HRESULT WINAPI D3D_FindDevice(void*self,void*search,void*result);
#include "d3d6.inc"
/* FindDevice：唯一的裝置是硬體抽象層；D3DFINDDEVICERESULT＝大小、GUID、硬體描述（252）、軟體描述（252） */
static HRESULT WINAPI D3D_FindDevice(void*self,void*search,void*result){
  static const DWORD hal[4]={0x84E63DE0u,0x11CF46AAu,0x00006F81u,0x6E350220u}; BYTE*r=result; (void)self;
  if(!search||!r)return DDERR_INVALIDPARAMS;
  memset_(r+4,0,*(DWORD*)r>4?*(DWORD*)r-4:0); memcpy_(r+4,hal,16); dev3_fill(r+20); return DD_OK; }
/* Vtable orders per d3d.h: v1 Initialize/EnumDevices/CreateLight/
 * CreateMaterial/CreateViewport/FindDevice; v2 drops Initialize,
 * adds CreateDevice; v3 adds CreateVertexBuffer/EnumZBufferFormats/
 * EvictManagedTextures (CreateDevice takes a 4th arg); v7 is
 * EnumDevices/CreateDevice/CreateVertexBuffer/EnumZBufferFormats/
 * EvictManagedTextures. */
typedef HRESULT (WINAPI *PFN_ZFmtCb)(void*,void*);
/* DDPIXELFORMAT z layout: [0]size [1]flags(DDPF_ZBUFFER=0x400)
 * [2]FourCC [3]dwZBufferBitDepth [4]dwStencilBitDepth
 * [5]dwZBitMask [6]dwStencilBitMask [7]reserved. Depth storage
 * is float internally; D16/D32 match the advertised caps depths. */
static HRESULT WINAPI D3D_EnumZBufferFormats(void*self,const void*guid,
    void*cb,void*ctx){ static DWORD fmt[8]; int k;
  (void)self;(void)guid; logmsg("D3D_EnumZBufferFormats\n");
  if(!cb)return DDERR_INVALIDPARAMS;
  for(k=0;k<3;k++){ int i; for(i=0;i<8;i++)fmt[i]=0;
    fmt[0]=32; fmt[1]=0x400; /* DDPF_ZBUFFER */
    if(k==0){ fmt[3]=16; fmt[5]=0x0000FFFFL; }
    else if(k==1){ fmt[3]=32; fmt[5]=0xFFFFFFFFL; }
    else { fmt[1]=0x400|0x40000; /* +DDPF_STENCILBUFFER, D24S8 */
      fmt[3]=32; fmt[4]=8; fmt[5]=0x00FFFFFFL;
      fmt[6]=0xFF000000L; }
    if(((PFN_ZFmtCb)cb)(fmt,ctx)==0/*D3DENUMRET_CANCEL*/)break; }
  return DD_OK; }
static void *d3d_vt7[]={(void*)D3D_QI,(void*)D3D_AddRef,(void*)D3D_Release,
  (void*)D3D_EnumDevices,(void*)D3D_CreateDevice,
  (void*)D3D_CreateVertexBuffer,(void*)D3D_EnumZBufferFormats,
  (void*)D3D_EvictManagedTextures};
static void *d3d_vt3[]={(void*)D3D_QI,(void*)D3D_AddRef,(void*)D3D_Release,
  (void*)D3D_EnumDevices3,(void*)D3D_CreateLight,(void*)D3D_CreateMaterial,
  (void*)D3D_CreateViewport,(void*)D3D_FindDevice,(void*)D3D_CreateDevice3,
  (void*)D3D_CreateVertexBuffer3,(void*)D3D_EnumZBufferFormats,
  (void*)D3D_EvictManagedTextures};
static void *d3d_vt2[]={(void*)D3D_QI,(void*)D3D_AddRef,(void*)D3D_Release,
  (void*)D3D_EnumDevices3,(void*)D3D_CreateLight,(void*)D3D_CreateMaterial,
  (void*)D3D_CreateViewport,(void*)D3D_FindDevice,(void*)D3D_CreateDevice};
static void *d3d_vt1[]={(void*)D3D_QI,(void*)D3D_AddRef,(void*)D3D_Release,
  (void*)D3D_Initialize,(void*)D3D_EnumDevices3,(void*)D3D_CreateLight,
  (void*)D3D_CreateMaterial,(void*)D3D_CreateViewport,(void*)D3D_FindDevice};
static void **d3d_vt_for(DWORD v){
  if(v==0xF5049E77L)return d3d_vt7;
  if(v==0xBB223240L)return d3d_vt3;
  if(v==0x6AAE1EC1L)return d3d_vt2;
  return d3d_vt1;
}
static void *d3d_get(DWORD v){
  if(!g_d3d){ g_d3d=alloc(sizeof(D3D)); memset_(g_d3d,0,sizeof(D3D));
    g_d3d->ref=0; }
  g_d3d->vt=d3d_vt_for(v);
  g_d3d->ref++; return g_d3d;
}

static void *dd_vt[]; static void *dd_vt2[]; static void *dd_vt7[];
static HRESULT WINAPI DD_QI(void*self,const void*iid,void**out){
  DWORD v=iid0(iid);
  if(iid&&dg_qin<4)dg_qi[dg_qin++]=v;
  logmsg("DD_QueryInterface\n");
  if(!out)return DDERR_INVALIDPARAMS; *out=NULL;
  if(iid_is_d3d(v)){ *out=d3d_get(v); return DD_OK; }
  if(!iid_is_dd(v))return E_NOINTERFACE_;
  /* IDirectDraw2+ SetDisplayMode takes two extra args (refresh,
   * flags; stdcall callee-clean), so swap in the matching vtable:
   * giving a DD2 caller the v1 3-arg slot leaves 8 bytes on its
   * stack and its ret jumps to the refresh value (0). One object
   * is shared between pointers; games normally use only the
   * newest pointer they QI'd for. DD2 keeps 108-byte descs in
   * EnumDisplayModes (only dd_vt7 gets 124). */
  ((DD*)self)->vt=iid_is_dd4plus(v)?dd_vt7:(iid_is_dd2(v)?dd_vt2:dd_vt);
  ((DD*)self)->ref++; *out=self; return DD_OK;
}
static DWORD WINAPI DD_AddRef(void*self){DD*d=self;return ++d->ref;}
static DWORD WINAPI DD_Release(void*self){DD*d=self;lognum("DD_Release ref=",d->ref-1);
  if(--d->ref<=0){if(g_dd==d)g_dd=NULL;free_(d);return 0;}return d->ref;}
/* 表面都在系統記憶體，不會遺失：全部還原與合作層級照實回成功 */
static HRESULT WINAPI DD_RestoreAllSurfaces(void*self){(void)self; return DD_OK;}
static HRESULT WINAPI DD_TestCooperativeLevel(void*self){(void)self; return DD_OK;}
static HRESULT WINAPI DD_Compact(void*self){(void)self; return DD_OK;} /* 沒有顯示記憶體碎片要整理 */
static HRESULT WINAPI DD_Initialize(void*self,void*guid){(void)self;(void)guid; return DDERR_ALREADYINITIALIZED;}
static HRESULT WINAPI DD_FlipToGDISurface(void*self){DD*d=self; if(d->primary)present(d->primary); return DD_OK;}
static HRESULT WINAPI DD_CreatePalette(void*self,DWORD flags,void*entries,void**out,void*unk){
  (void)self;(void)flags;(void)unk; logmsg("DD_CreatePalette\n");
  if(!out)return DDERR_INVALIDPARAMS;
  Palette*p=alloc(sizeof(Palette)); memset_(p,0,sizeof(*p));
  p->vt=pal_vt; p->ref=1;
  if(entries)pal_copy_maybe_swap(p->entries,(DWORD*)entries,256,__builtin_return_address(0));
  if(g_dd&&entries)pal_copy_maybe_swap(g_dd->pal_entries,(DWORD*)entries,256,__builtin_return_address(0));
  if(entries)pal_cache_update(p->entries);
  *out=p; return DD_OK;
}
static HRESULT WINAPI DD_CreateSurface(void*self,void*desc,void**out,void*unk){
  DD*d=self;(void)unk;
  if(!desc||!out)return DDERR_INVALIDPARAMS;
  DWORD *dd=desc; DWORD flags=dd[1], caps=dd[26]; dg_createflags=flags;
  DWORD w=(flags&DDSD_WIDTH)?dd[3]:d->w;
  DWORD h=(flags&DDSD_HEIGHT)?dd[2]:d->h;
  DWORD bpp=d->bpp?d->bpp:8;
  if(flags&DDSD_PIXELFORMAT){DWORD pf_bpp=dd[18+3]; if(pf_bpp)bpp=pf_bpp;}
  lognum("DD_CreateSurface caps=",(LONG)caps);
  lognum("  w=",w); lognum("  h=",h); lognum("  bpp=",bpp);
  ring(1,(DWORD)__builtin_return_address(0),w,h,caps,bpp,flags,0,0,0);
  if(!w||!h||w>16384||h>16384||(bpp!=8&&bpp!=16&&bpp!=24&&bpp!=32))return DDERR_INVALIDPARAMS;
  Surface*s=new_surface(w,h,bpp,caps);
  if(!s)return DDERR_OUTOFMEMORY;
  /* 描述裡給了 pitch／記憶體就照用：以前忽略，遊戲照自己的 pitch 寫會錯列或寫出緩衝 */
  if((flags&DDSD_PITCH)&&dd[4]>s->pitch)surf_resize(s,w,h,dd[4],NULL,0);
  if((flags&DDSD_LPSURFACE)&&dd[9])surf_resize(s,w,h,s->pitch,(BYTE*)dd[9],1);
  if((flags&DDSD_PIXELFORMAT)&&!(caps&0x20000/*ZBUFFER*/)){
    s->pff=dd[19]; s->rm=dd[22]; s->gm=dd[23]; s->bm=dd[24]; s->am=dd[25]; }
  if(dg_creates<4){dg_create_info[dg_creates*3]=w;dg_create_info[dg_creates*3+1]=h;dg_create_info[dg_creates*3+2]=caps;}
  dg_creates++;
  if(caps&DDSCAPS_PRIMARYSURFACE){
    d->primary=s;
    DWORD back=(flags&DDSD_BACKBUFFERCOUNT)?dd[5]:0;
    lognum("  backbuffers=",back);
    if(back>0){
      Surface*b=new_surface(w,h,bpp,DDSCAPS_BACKBUFFER);
      if(b&&b->pitch!=s->pitch)surf_resize(b,w,h,s->pitch,NULL,0);
      s->attached=b; /* ref held by primary; GetAttachedSurface AddRefs */
    }
  }
  *out=s; return DD_OK;
}
/* 列舉常見顯示模式（回呼回 0＝取消）。IDirectDraw4 以上的描述是 124 位元組。
 * 傳入的篩選描述只看寬、高、位元數。 */
typedef HRESULT (WINAPI *PFN_ModeCb)(void*,void*);
static HRESULT WINAPI DD_EnumDisplayModes(void*self,DWORD flags,void*desc,void*ctx,void*cb){
  static const WORD wh[3][2]={{640,480},{800,600},{1024,768}};
  static const BYTE bp[3]={8,16,32}; static DWORD d[31]; int i,k;
  DWORD*f=(DWORD*)desc; DWORD size=(((DD*)self)->vt==dd_vt7)?124:108; (void)flags;
  dg_enum++; logmsg("DD_EnumDisplayModes\n");
  if(!cb)return DDERR_INVALIDPARAMS;
  for(i=0;i<3;i++)for(k=0;k<3;k++){ DWORD w=wh[i][0],h=wh[i][1],bpp=bp[k];
    if(f){ if((f[1]&DDSD_WIDTH)&&f[3]!=w)continue; if((f[1]&DDSD_HEIGHT)&&f[2]!=h)continue;
      if((f[1]&DDSD_PIXELFORMAT)&&f[21]&&f[21]!=bpp)continue; }
    memset_(d,0,sizeof(d)); d[0]=size;
    d[1]=DDSD_WIDTH|DDSD_HEIGHT|DDSD_PITCH|DDSD_PIXELFORMAT|0x40000/*REFRESHRATE*/;
    d[2]=h; d[3]=w; d[4]=w*(bpp/8); d[6]=60;
    d[18]=32; d[19]=DDPF_RGB|(bpp==8?DDPF_PALETTEINDEXED8:0); d[21]=bpp;
    if(bpp==16){d[22]=0xF800;d[23]=0x07E0;d[24]=0x001F;}
    if(bpp==32){d[22]=0x00FF0000;d[23]=0x0000FF00;d[24]=0x000000FF;}
    if(((PFN_ModeCb)cb)(d,ctx)==0)return DD_OK; }
  return DD_OK;
}
static HRESULT WINAPI DD_GetCaps(void*self,void*drv,void*hel){
  (void)self; dg_getcaps++; logmsg("DD_GetCaps\n");
  if(drv){DWORD*d=drv;DWORD sz=d[0];memset_(d,0,sz>380?380:sz);d[0]=sz;
    d[1]=0x00000001|0x00000040|0x00000200; /* DDSCAPS? caps: BLT|... */ if(sz>=12)d[2]|=0x00020000; /* DDCAPS2_PRIMARYGAMMA */ }
  if(hel){DWORD*d=hel;DWORD sz=d[0];memset_(d,0,sz>380?380:sz);d[0]=sz;}
  return DD_OK;
}
static HRESULT WINAPI DD_GetDisplayMode(void*self,void*desc){
  DD*d=self; if(!desc)return DDERR_INVALIDPARAMS;
  Surface tmp; memset_(&tmp,0,sizeof(tmp));
  tmp.w=d->w?d->w:640; tmp.h=d->h?d->h:480; tmp.bpp=d->bpp?d->bpp:8;
  tmp.pitch=tmp.w*(tmp.bpp/8); fill_desc(&tmp,desc); return DD_OK;
}
static HRESULT WINAPI DD_GetGDISurface(void*self,void**out){
  DD*d=self; if(!out)return DDERR_INVALIDPARAMS;
  if(d->primary)d->primary->ref++; *out=d->primary; return DD_OK;
}
/* 以 60 赫茲、每幅 525 條掃描線推算目前位置（480 以後是垂直遮沒） */
static DWORD dd_scanline(void){ return (GetTickCount()%1000)*31500/1000%525; }
static HRESULT WINAPI DD_GetScanLine(void*self,DWORD*line){DWORD l=dd_scanline();(void)self; if(!line)return DDERR_INVALIDPARAMS;
  *line=l; return l>=480?DDERR_VERTICALBLANKINPROGRESS:DD_OK;}
static HRESULT WINAPI DD_GetVerticalBlankStatus(void*self,BOOL*inblank){
  (void)self; if(!inblank)return DDERR_INVALIDPARAMS; *inblank=dd_scanline()>=480; return DD_OK;
}
static HRESULT WINAPI DD_RestoreDisplayMode(void*self){(void)self;logmsg("DD_RestoreDisplayMode\n");return DD_OK;}
static HRESULT WINAPI DD_SetCooperativeLevel(void*self,HWND hwnd,DWORD flags){
  DD*d=self; d->hwnd=hwnd; dg_coop=flags; lognum("DD_SetCooperativeLevel flags=",(LONG)flags); return DD_OK;
}
static HRESULT WINAPI DD_SetDisplayMode(void*self,DWORD w,DWORD h,DWORD bpp){
  DD*d=self; DWORD ow=d->w,oh=d->h; d->w=w;d->h=h;d->bpp=bpp; dg_mode[0]=w;dg_mode[1]=h;dg_mode[2]=bpp;
  lognum("DD_SetDisplayMode w=",w);lognum("  h=",h);lognum("  bpp=",bpp);
  grow_main_to_mode(d);
  /* 主表面原本就是舊模式尺寸：跟著模式改（含後緩衝），遊戲若照新模式寫舊緩衝會寫穿。
   * 遊戲之後重建主表面也沒關係，舊的只是先放大。 */
  if(d->primary&&w&&h&&(w!=ow||h!=oh)&&d->primary->w==ow&&d->primary->h==oh)
    surf_resize(d->primary,w,h,((w*(d->primary->bpp/8))+3)&~3u,NULL,0);
  return DD_OK;
}
static HRESULT WINAPI DD_WaitForVerticalBlank(void*self,DWORD flags,HANDLE ev){
  DWORD l=dd_scanline(); (void)self;(void)ev;
  if(flags&4)return DDERR_UNSUPPORTED; /* BLOCKBEGINEVENT */
  if(flags&1){ /* BLOCKBEGIN：等到下一次垂直遮沒開始 */ DWORD ms=((l<480?480:1005)-l)*1000/31500; if(ms)Sleep(ms); }
  else { /* BLOCKEND：等遮沒結束 */ DWORD ms=((525-l)*1000)/31500; if(ms)Sleep(ms); }
  return DD_OK;
}
static HRESULT WINAPI DD_CreateClipper(void*self,DWORD flags,void**out,void*unk){
  DD*d=self;(void)flags;(void)unk;
  if(!out)return DDERR_INVALIDPARAMS;
  *out=new_clipper(d->hwnd); return DD_OK;}
static HRESULT WINAPI DD_DuplicateSurface(void*self,void*src,void**out){
  (void)self; if(!src||!out)return DDERR_INVALIDPARAMS;
  { Surface*ss=src; Surface*s=new_surface(ss->w,ss->h,ss->bpp,ss->caps);
    if(!s)return DDERR_OUTOFMEMORY;
    gpu_sync(ss);
    if(s->pitch!=ss->pitch)surf_resize(s,ss->w,ss->h,ss->pitch,NULL,0);
    memcpy_(s->pixels,ss->pixels,ss->pitch*ss->h);
    s->pal=ss->pal; if(s->pal)s->pal->ref++;
    *out=s; }
  return DD_OK;}
static HRESULT WINAPI DD_EnumSurfaces(void*self,DWORD flags,void*desc,void*ctx,void*cb){
  DD*d=self;(void)flags;(void)desc;
  if(!cb)return DDERR_INVALIDPARAMS;
  if(d->primary){ BYTE dsc[108]; memset_(dsc,0,sizeof(dsc));
    ((DWORD*)dsc)[0]=sizeof(dsc); fill_desc(d->primary,dsc);
    d->primary->ref++;
    ((PFN_EnumSurfCb)cb)(d->primary,dsc,ctx); }
  return DD_OK;}
static HRESULT WINAPI DD_GetFourCCCodes(void*self,DWORD*num,DWORD*codes){
  (void)self;(void)codes; if(num)*num=0; return DD_OK;}
static HRESULT WINAPI DD_GetMonitorFrequency(void*self,DWORD*freq){
  (void)self; if(freq)*freq=60; return DD_OK;}
static HRESULT WINAPI DD_GetAvailableVidMem(void*self,void*caps,DWORD*total,DWORD*free_){
  (void)self;(void)caps;
  if(total)*total=64*1024*1024; if(free_)*free_=64*1024*1024;
  return DD_OK;}
static HRESULT WINAPI DD_GetSurfaceFromDC(void*self,HDC dc,void**out){
  DD*d=self;(void)dc; if(!out)return DDERR_INVALIDPARAMS;
  if(d->primary)d->primary->ref++; *out=d->primary;
  return d->primary?DD_OK:DDERR_UNSUPPORTED;}
static HRESULT WINAPI DD_GetDeviceIdentifier(void*self,void*desc,DWORD flags){
  (void)self;(void)flags; if(!desc)return DDERR_INVALIDPARAMS;
  memset_(desc,0,1064); /* DDDEVICEIDENTIFIER(2): szDriver[512], szDescription[512], ids */
  /* 名稱不能空：遊戲把 szDescription 列進顯示卡清單（魔法少年啟動對話框） */
  memcpy_(desc,"display.dll",12);
  memcpy_((BYTE*)desc+512,"WebGL2 Display Adapter",23);
  return DD_OK;}
static HRESULT WINAPI DD_StartModeTest(void*self,void*modes,DWORD num,DWORD flags){
  (void)self;(void)modes;(void)num;(void)flags; return DD_OK;}
static HRESULT WINAPI DD_EvaluateMode(void*self,DWORD flags,DWORD*seconds){
  (void)self;(void)flags; if(seconds)*seconds=0; return DD_OK;}
static HRESULT WINAPI DD_SetDisplayMode4(void*self,DWORD w,DWORD h,DWORD bpp,DWORD refresh,DWORD flags){
  (void)refresh;(void)flags; return DD_SetDisplayMode(self,w,h,bpp);}
/* IDirectDraw7-length vtable (30 slots) in both variants; they
 * differ only in the SetDisplayMode slot arity (see DD_QI). */
#define DD_VT_TAIL \
 (void*)DD_GetAvailableVidMem, /* DD2 */ \
 (void*)DD_GetSurfaceFromDC,(void*)DD_RestoreAllSurfaces, \
 (void*)DD_TestCooperativeLevel,(void*)DD_GetDeviceIdentifier, /* DD4 */ \
 (void*)DD_StartModeTest,(void*)DD_EvaluateMode /* DD7 */
static void *dd_vt[]={
 (void*)DD_QI,(void*)DD_AddRef,(void*)DD_Release,
 (void*)DD_Compact,(void*)DD_CreateClipper,
 (void*)DD_CreatePalette,(void*)DD_CreateSurface,
 (void*)DD_DuplicateSurface, (void*)DD_EnumDisplayModes,
 (void*)DD_EnumSurfaces,(void*)DD_FlipToGDISurface,
 (void*)DD_GetCaps,(void*)DD_GetDisplayMode,(void*)DD_GetFourCCCodes,
 (void*)DD_GetGDISurface,(void*)DD_GetMonitorFrequency,
 (void*)DD_GetScanLine,(void*)DD_GetVerticalBlankStatus,
 (void*)DD_Initialize,(void*)DD_RestoreDisplayMode,
 (void*)DD_SetCooperativeLevel,(void*)DD_SetDisplayMode,
 (void*)DD_WaitForVerticalBlank, DD_VT_TAIL};
static void *dd_vt7[]={
 (void*)DD_QI,(void*)DD_AddRef,(void*)DD_Release,
 (void*)DD_Compact,(void*)DD_CreateClipper,
 (void*)DD_CreatePalette,(void*)DD_CreateSurface,
 (void*)DD_DuplicateSurface, (void*)DD_EnumDisplayModes,
 (void*)DD_EnumSurfaces,(void*)DD_FlipToGDISurface,
 (void*)DD_GetCaps,(void*)DD_GetDisplayMode,(void*)DD_GetFourCCCodes,
 (void*)DD_GetGDISurface,(void*)DD_GetMonitorFrequency,
 (void*)DD_GetScanLine,(void*)DD_GetVerticalBlankStatus,
 (void*)DD_Initialize,(void*)DD_RestoreDisplayMode,
 (void*)DD_SetCooperativeLevel,(void*)DD_SetDisplayMode4,
 (void*)DD_WaitForVerticalBlank, DD_VT_TAIL};
/* IDirectDraw2-length vtable (24 slots, ends at GetAvailableVidMem) */
static void *dd_vt2[]={
 (void*)DD_QI,(void*)DD_AddRef,(void*)DD_Release,
 (void*)DD_Compact,(void*)DD_CreateClipper,
 (void*)DD_CreatePalette,(void*)DD_CreateSurface,
 (void*)DD_DuplicateSurface, (void*)DD_EnumDisplayModes,
 (void*)DD_EnumSurfaces,(void*)DD_FlipToGDISurface,
 (void*)DD_GetCaps,(void*)DD_GetDisplayMode,(void*)DD_GetFourCCCodes,
 (void*)DD_GetGDISurface,(void*)DD_GetMonitorFrequency,
 (void*)DD_GetScanLine,(void*)DD_GetVerticalBlankStatus,
 (void*)DD_Initialize,(void*)DD_RestoreDisplayMode,
 (void*)DD_SetCooperativeLevel,(void*)DD_SetDisplayMode4,
 (void*)DD_WaitForVerticalBlank,(void*)DD_GetAvailableVidMem};

HRESULT WINAPI DirectDrawCreate(void*guid,void**out,void*unk){
  (void)guid;(void)unk; logmsg("DirectDrawCreate\n"); GPU_ANNOUNCE();
  if(!out)return DDERR_INVALIDPARAMS;
  DD*d=alloc(sizeof(DD)); memset_(d,0,sizeof(*d));
  d->vt=dd_vt; d->ref=1; d->w=640;d->h=480;d->bpp=8;
  g_dd=d; *out=d; return DD_OK;
}
HRESULT WINAPI DirectDrawCreateEx(void*guid,void**out,const void*iid,void*unk){
  HRESULT hr=DirectDrawCreate(guid,out,unk);
  if(hr==DD_OK&&out&&*out&&(iid_is_dd4plus(iid0(iid))||iid_is_dd2(iid0(iid))))((DD*)*out)->vt=iid_is_dd4plus(iid0(iid))?dd_vt7:dd_vt2;
  return hr;
}
typedef BOOL (WINAPI *PFN_EnumCbA)(void*,char*,char*,void*);
typedef BOOL (WINAPI *PFN_EnumCbExA)(void*,char*,char*,void*,void*);
HRESULT WINAPI DirectDrawEnumerateA(void*cb,void*ctx){
  if(cb)((PFN_EnumCbA)cb)(NULL,(char*)"Primary Display Driver",(char*)"display",ctx);
  return DD_OK;}
HRESULT WINAPI DirectDrawEnumerateW(void*cb,void*ctx){
  static const WORD desc[]={'P','r','i','m','a','r','y',0};
  static const WORD name[]={'d','i','s','p','l','a','y',0};
  if(cb)((PFN_EnumCbA)cb)(NULL,(char*)desc,(char*)name,ctx);
  return DD_OK;}
HRESULT WINAPI DirectDrawEnumerateExA(void*cb,void*ctx,DWORD flags){
  (void)flags;
  if(cb)((PFN_EnumCbExA)cb)(NULL,(char*)"Primary Display Driver",(char*)"display",ctx,NULL);
  return DD_OK;}
HRESULT WINAPI DirectDrawEnumerateExW(void*cb,void*ctx,DWORD flags){
  static const WORD desc[]={'P','r','i','m','a','r','y',0};
  static const WORD name[]={'d','i','s','p','l','a','y',0};
  (void)flags;
  if(cb)((PFN_EnumCbExA)cb)(NULL,(char*)desc,(char*)name,ctx,NULL);
  return DD_OK;}
HRESULT WINAPI DirectDrawCreateClipper(DWORD flags,void**out,void*unk){
  (void)flags;(void)unk;
  if(!out)return DDERR_INVALIDPARAMS;
  *out=new_clipper(g_dd?g_dd->hwnd:NULL); return DD_OK;}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*res){
  (void)inst;(void)res;
  if(reason==1)logmsg("ddraw shim DllMain attach\n");
  return 1;
}
