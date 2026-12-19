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
typedef unsigned long DWORD; typedef unsigned short WORD; typedef unsigned char BYTE;
typedef long LONG; typedef int BOOL; typedef void *HANDLE; typedef HANDLE HWND; typedef HANDLE HDC;
typedef long HRESULT; typedef unsigned int UINT;
#define WINAPI __stdcall
#define NULL ((void*)0)
#define DD_OK 0
#define DDERR_UNSUPPORTED ((HRESULT)0x80004001L)
#define DDERR_INVALIDPARAMS ((HRESULT)0x80070057L)
#define DDERR_SURFACELOST ((HRESULT)0x887601C2L)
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
__declspec(dllimport) void* WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(void*,const char*);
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
static void fill_pat(BYTE*p,DWORD pat,DWORD nbytes){
  while(nbytes&&((DWORD)p&3)){*p++=(BYTE)pat;pat=(pat>>8)|(pat<<24);nbytes--;}
  {DWORD*q=(DWORD*)p;while(nbytes>=4){*q++=pat;nbytes-=4;}p=(BYTE*)q;}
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
} Surface;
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
static LONG dg_blt_dst[4],dg_blt_src[4],dg_lock_rc[4]; static DWORD dg_blt_flags;
static DWORD dg_hist[16]; /* DIAG7 */
static DWORD dg_creates,dg_create_info[12]; /* DIAG6 */
static BYTE *dg_prev; static DWORD dg_prev_cap,dg_chrows,dg_chbytes,dg_lockcaps; /* DIAG5 */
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
/* ---- present: blit an 8bpp (or 32bpp) surface to the window ---- */
static void present(Surface *s){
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
    if(fg&&fg!=target&&IsWindowVisible(fg))target=fg; }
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
      else for(y=0;y<s->h;y++){ DWORD *dst=rgb+y*s->w;
        if(s->bpp==32){ DWORD *src=(DWORD*)(s->pixels+y*s->pitch);
          for(x=0;x<s->w;x++)dst[x]=src[x];
        } else for(x=0;x<s->w;x++)dst[x]=0;
        } }
    dg_cmd_n[4]++; dg_cmd_px[4]+=s->w*s->h;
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

/* ---- Palette ---- */
static HRESULT WINAPI Pal_QI(void*self,const void*iid,void**out){(void)self;(void)iid;if(out)*out=NULL;return DDERR_UNSUPPORTED;}
static DWORD WINAPI Pal_AddRef(void*self){Palette*p=self;return ++p->ref;}
static DWORD WINAPI Pal_Release(void*self){Palette*p=self;if(--p->ref<=0){free_(p);return 0;}return p->ref;}
static HRESULT WINAPI Pal_GetCaps(void*self,DWORD*c){(void)self;if(c)*c=0x44;return DD_OK;} /* DDPCAPS_8BIT|ALLOW256 */
static HRESULT WINAPI Pal_GetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){
  Palette*p=self;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  if(base+n>256)n=256-base; pal_copy_swap((DWORD*)entries,p->entries+base,n); return DD_OK;
}
static HRESULT WINAPI Pal_Initialize(void*self,void*dd,DWORD f,void*e){(void)self;(void)dd;(void)f;(void)e;return DD_OK;}
static HRESULT WINAPI Pal_SetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){ dg_setent_ptr=(DWORD)self;
  Palette*p=self;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  if(base+n>256)n=256-base; pal_copy_maybe_swap(p->entries+base,(DWORD*)entries,n,__builtin_return_address(0));
  if(g_dd)pal_copy_maybe_swap(g_dd->pal_entries+base,(DWORD*)entries,n,__builtin_return_address(0));
  { DWORD i,c=0; for(i=0;i<256;i++) if(p->entries[i])c++; dg_setent_nz=c; if(c>dg_setent_nz_max)dg_setent_nz_max=c; } pal_cache_update(p->entries); dg_setent++; dg_setent_caller=(DWORD)__builtin_return_address(0); lognum("Pal_SetEntries n=",n);
  /* Palettized display: palette change alone updates the screen.
   * Diablo menu fade-in is SetEntries-only after one present
   * (diablo209 present=17, hist fade to max=51), so re-present
   * the last surface through the new palette. */
  { DWORD i,rgbnz=0; for(i=0;i<256;i++) if(p->entries[i]&0xFFFFFF)rgbnz++;
    if(rgbnz>=200&&dg_last_pal_max<200&&dg_last_surf&&!dg_in_present){ dg_represent++; present((Surface*)dg_last_surf); } }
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
  d[26]=s->caps;
}
static HRESULT WINAPI Surf_QI(void*self,const void*iid,void**out){(void)self;(void)iid;if(out)*out=NULL;return DDERR_UNSUPPORTED;}
static DWORD WINAPI Surf_AddRef(void*self){Surface*s=self;return ++s->ref;}
static DWORD WINAPI Surf_Release(void*self){Surface*s=self;lognum("Surf_Release ref=",s->ref-1);
  if(--s->ref<=0){free_(s->pixels);free_(s);return 0;}return s->ref;}
static HRESULT WINAPI Surf_AddAttached(void*self,void*att){Surface*s=self;s->attached=att;return DD_OK;}
static HRESULT WINAPI Surf_Stub(void*self){(void)self;logmsg("Surf stub called\n");return DD_OK;}
static HRESULT WINAPI Surf_Blt(void*self,RECT_*dst,void*src,RECT_*srcrect,DWORD flags,void*fx){
  Surface*s=self; Surface*ss=src;
  dg_blt++; dg_blt_flags=flags;
  ring((flags&DDBLT_COLORFILL)?11:2,(DWORD)__builtin_return_address(0),
    dst?dst->left:0,dst?dst->top:0,dst?dst->right:s->w,dst?dst->bottom:s->h,
    flags,ss?ss->w:0,ss?ss->h:0,(fx?((DWORD*)fx)[20]:0)); if(dst){dg_blt_dst[0]=dst->left;dg_blt_dst[1]=dst->top;dg_blt_dst[2]=dst->right;dg_blt_dst[3]=dst->bottom;} if(srcrect){dg_blt_src[0]=srcrect->left;dg_blt_src[1]=srcrect->top;dg_blt_src[2]=srcrect->right;dg_blt_src[3]=srcrect->bottom;} lognum("Surf_Blt flags=",(LONG)flags);
  if(flags&DDBLT_COLORFILL){
    DWORD color=fx?((DWORD*)fx)[20]:0; /* DDBLTFX.dwFillColor offset 80 */
    DWORD y; DWORD bytes=s->bpp/8;
    DWORD x0=dst?dst->left:0,y0=dst?dst->top:0,x1=dst?dst->right:s->w,y1=dst?dst->bottom:s->h;
    DWORD pat=color;
    if(bytes==1)pat=(color&0xFF)*0x01010101L;
    else if(bytes==2)pat=(color&0xFFFF)*0x00010001L;
    if(x1>s->w)x1=s->w; if(y1>s->h)y1=s->h;
    dg_cmd_n[0]++; if(x1>x0&&y1>y0)dg_cmd_px[0]+=(x1-x0)*(y1-y0);
    for(y=y0;y<y1;y++)
      fill_pat(s->pixels+y*s->pitch+x0*bytes,pat,(x1>x0?(x1-x0)*bytes:0));
    return DD_OK;
  }
  if(!ss)return DDERR_INVALIDPARAMS;
  DWORD sx=srcrect?srcrect->left:0, sy=srcrect?srcrect->top:0;
  DWORD sw=srcrect?(srcrect->right-srcrect->left):ss->w;
  DWORD sh=srcrect?(srcrect->bottom-srcrect->top):ss->h;
  DWORD dx=dst?dst->left:0, dy=dst?dst->top:0;
  DWORD dw=dst?(dst->right-dst->left):sw, dh=dst?(dst->bottom-dst->top):sh;
  DWORD bytes=s->bpp/8; if(bytes!=ss->bpp/8)return DDERR_UNSUPPORTED;
  DWORD x,y;
  /* DDBLT_KEYSRC=0x8000 / KEYDEST=0x4000: skip keyed pixels.
   * Diablo menu logo Blt showed the raw flame texture rectangle
   * (diablo219 top) because the key was ignored. */
  int keysrc=(flags&0x8000)&&ss->has_key_src;
  int keydst=(flags&0x4000)&&s->has_key_dst;
  dg_cmd_n[(keysrc||keydst)?2:1]++; dg_cmd_px[(keysrc||keydst)?2:1]+=dw*dh;
  for(y=0;y<dh;y++){ DWORD yy=dy+y; if(yy>=s->h)break;
    DWORD srcy=sy+(sh?y*sh/dh:0); if(srcy>=ss->h)break;
    if(dw==sw&&!keysrc&&!keydst){ DWORD n=sw; if(dx+n>s->w)n=s->w-dx;
      memcpy_(s->pixels+yy*s->pitch+dx*bytes,ss->pixels+srcy*ss->pitch+sx*bytes,n*bytes);
    } else if(dw==sw&&dh==sh&&bytes==1){ /* keyed 8bpp span: direct bytes, no per-px memcpy_ */
      BYTE*dp=s->pixels+yy*s->pitch+dx; const BYTE*sp=ss->pixels+srcy*ss->pitch+sx;
      DWORD n=dw; if(dx+n>s->w)n=s->w-dx;
      for(x=0;x<n;x++){ BYTE px=sp[x];
        if(keysrc&&px==(BYTE)ss->key_src)continue;
        if(keydst&&dp[x]!=(BYTE)s->key_dst)continue;
        dp[x]=px; }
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
  dst.left=dx;dst.top=dy;
  dst.right=dx+(srcrect?srcrect->right-srcrect->left:ss->w);
  dst.bottom=dy+(srcrect?srcrect->bottom-srcrect->top:ss->h);
  return Surf_Blt(self,&dst,src,srcrect,(trans&1)?0x8000:0,NULL); /* DDBLTFAST_SRCCOLORKEY */
}
static HRESULT WINAPI Surf_Flip(void*self,void*target,DWORD flags){
  Surface*s=self;(void)target;(void)flags;
  Surface *back=s->attached;
  dg_flip++; ring(6,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,back?back->w:0,0,0,0,0); logmsg("Surf_Flip\n");
  dg_cmd_n[3]++; dg_cmd_px[3]+=s->w*s->h;
  if(back&&back->pixels&&s->pixels){
    DWORD n=s->pitch*s->h; if(back->pitch*back->h<n)n=back->pitch*back->h;
    memcpy_(s->pixels,back->pixels,n);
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
    }
  }
  *out=s->dc; return DD_OK;
}
static HRESULT WINAPI Surf_ReleaseDC(void*self,HDC dc){
  Surface*s=self;(void)dc; dg_reldc++; ring(8,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,0,0,0,0,0); logmsg("Surf_ReleaseDC\n");
  dg_cmd_n[6]++; dg_cmd_px[6]+=s->w*s->h;
  { static DWORD dg_reldc_exact,dg_reldc_near; (void)dg_reldc_exact; (void)dg_reldc_near; }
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
  }
  if(s->dc){SelectObject(s->dc,s->oldobj);DeleteDC(s->dc);s->dc=NULL;}
  if(s->dib){DeleteObject(s->dib);s->dib=NULL;}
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
  if(dg_prev_cap<s->pitch*s->h){ if(dg_prev)free_(dg_prev); dg_prev_cap=s->pitch*s->h; dg_prev=alloc(dg_prev_cap); }
  memcpy_(dg_prev,s->pixels,s->pitch*s->h);
  fill_desc(s,desc); return DD_OK;
}
static HRESULT WINAPI Surf_Restore(void*self){(void)self;return DD_OK;}
static HRESULT WINAPI Surf_SetPalette(void*self,void*pal){Surface*s=self;s->pal=pal;
  ring(12,(DWORD)__builtin_return_address(0),s->w,s->h,s->caps,(DWORD)pal,0,0,0,0); logmsg("Surf_SetPalette\n"); return DD_OK;}
static HRESULT WINAPI Surf_Unlock(void*self,void*rc){
  Surface*s=self;(void)rc; stack_snap(5); dg_unlock++; dg_unlock_caller=(DWORD)__builtin_return_address(0);
  if(dg_prev&&dg_prev_cap>=s->pitch*s->h){ DWORD x,y; dg_chrows=0; dg_chbytes=0;
    DWORD bl=9999,bt=9999,br=0,bb=0,topch=0;
    for(y=0;y<s->h;y++){ int any=0;
      for(x=0;x<s->pitch;x++) if(s->pixels[y*s->pitch+x]!=dg_prev[y*s->pitch+x]){any=1;dg_chbytes++;
        if(x<bl)bl=x; if(x>br)br=x; if(y<bt)bt=y; if(y>bb)bb=y;
        if(x>=125&&x<515&&y<160)topch++; }
      if(any)dg_chrows++; }
    ring(5,(DWORD)__builtin_return_address(0),bl,bt,br,bb,dg_chbytes,topch,s->w,s->h);
    if(bl==125&&bt==0&&br==514&&bb==153){ DWORD *ebp=(DWORD*)__builtin_frame_address(0); DWORD rets[8]={0}; int i;
      { DWORD *sp=(DWORD*)__builtin_frame_address(0); int n=0;
        for(i=0;i<512&&n<8;i++){ DWORD v=sp[i];
          if((v>=0x400000&&v<0x6a1000)||(v>=0x15000000&&v<0x1503d000)||(v>=0x20000000&&v<0x20046000)||(v>=0x216a0000&&v<0x216b5000))rets[n++]=v; } }
      ring(30,rets[0],rets[1],rets[2],rets[3],rets[4],rets[5],rets[6],rets[7],dg_chbytes); } }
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
static void *surf_vt[]={
 (void*)Surf_QI,(void*)Surf_AddRef,(void*)Surf_Release,
 (void*)Surf_AddAttached,(void*)Surf_Stub/*AddOverlayDirtyRect*/,
 (void*)Surf_Blt,(void*)Surf_Stub/*BltBatch*/,(void*)Surf_BltFast,
 (void*)Surf_Stub/*DeleteAttachedSurface*/,(void*)Surf_Stub/*EnumAttached*/,
 (void*)Surf_Stub/*EnumOverlayZOrders*/,(void*)Surf_Flip,
 (void*)Surf_GetAttached,(void*)Surf_Stub/*GetBltStatus*/,(void*)Surf_GetCaps,
 (void*)Surf_Stub/*GetClipper*/,(void*)Surf_Stub/*GetColorKey*/,(void*)Surf_GetDC,
 (void*)Surf_Stub/*GetFlipStatus*/,(void*)Surf_Stub/*GetOverlayPosition*/,
 (void*)Surf_GetPalette,(void*)Surf_GetPixelFormat,(void*)Surf_GetSurfaceDesc,
 (void*)Surf_Stub/*Initialize*/,(void*)Surf_IsLost,(void*)Surf_Lock,
 (void*)Surf_ReleaseDC,(void*)Surf_Restore,(void*)Surf_Stub/*SetClipper*/,
 (void*)Surf_SetColorKey,(void*)Surf_Stub/*SetOverlayPosition*/,
 (void*)Surf_SetPalette,(void*)Surf_Unlock,(void*)Surf_Stub/*UpdateOverlay*/,
 (void*)Surf_Stub/*UpdateOverlayDisplay*/,(void*)Surf_Stub/*UpdateOverlayZOrder*/};

/* ---- DirectDraw ---- */
static Surface *new_surface(DWORD w,DWORD h,DWORD bpp,DWORD caps){
  Surface*s=alloc(sizeof(Surface)); memset_(s,0,sizeof(*s));
  s->vt=surf_vt; s->ref=1; s->w=w; s->h=h; s->bpp=bpp; s->caps=caps;
  /* pitch = row bytes (640 for 640x480x8). A/B 2026-12-18: pitch 768
   * (padded) and 640 both striped under 8bpp present; stripes were
   * the GDI 8bpp StretchDIBits path, not pitch (see present()). */
  s->pitch=((w*(bpp/8))+3)&~3;
  /* DIAG13: 256KB zeroed guard after pixels; present() histograms it
   * to detect writes past pitch*h (assumed-pitch overflow). */
  s->pixels=alloc(s->pitch*h+262144);
  memset_(s->pixels,0,s->pitch*h+262144);
  return s;
}
static HRESULT WINAPI DD_QI(void*self,const void*iid,void**out){
  /* accept any IID: games QI for IDirectDraw2/4/7 and use the same
   * leading vtable slots; extra slots beyond IDirectDraw are not
   * provided, so log it. */
  if(iid&&dg_qin<4)dg_qi[dg_qin++]=((DWORD*)iid)[0];
  logmsg("DD_QueryInterface (returning same object)\n");
  if(!out)return DDERR_INVALIDPARAMS; ((DD*)self)->ref++; *out=self; return DD_OK;
}
static DWORD WINAPI DD_AddRef(void*self){DD*d=self;return ++d->ref;}
static DWORD WINAPI DD_Release(void*self){DD*d=self;lognum("DD_Release ref=",d->ref-1);
  if(--d->ref<=0){if(g_dd==d)g_dd=NULL;free_(d);return 0;}return d->ref;}
static HRESULT WINAPI DD_Stub(void*self){(void)self;dg_stub++;logmsg("DD stub called\n");return DD_OK;}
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
  Surface*s=new_surface(w,h,bpp,caps);
  if(dg_creates<4){dg_create_info[dg_creates*3]=w;dg_create_info[dg_creates*3+1]=h;dg_create_info[dg_creates*3+2]=caps;}
  dg_creates++;
  if(caps&DDSCAPS_PRIMARYSURFACE){
    d->primary=s;
    DWORD back=(flags&DDSD_BACKBUFFERCOUNT)?dd[5]:0;
    lognum("  backbuffers=",back);
    if(back>0){
      Surface*b=new_surface(w,h,bpp,DDSCAPS_BACKBUFFER);
      s->attached=b; /* ref held by primary; GetAttachedSurface AddRefs */
    }
  }
  *out=s; return DD_OK;
}
static HRESULT WINAPI DD_EnumDisplayModes(void*self,DWORD flags,void*desc,void*ctx,void*cb){
  (void)self;(void)flags;(void)desc;(void)ctx;(void)cb; dg_enum++;
  logmsg("DD_EnumDisplayModes (none reported)\n"); return DD_OK;
}
static HRESULT WINAPI DD_GetCaps(void*self,void*drv,void*hel){
  (void)self; dg_getcaps++; logmsg("DD_GetCaps\n");
  if(drv){DWORD*d=drv;DWORD sz=d[0];memset_(d,0,sz>380?380:sz);d[0]=sz;
    d[1]=0x00000001|0x00000040|0x00000200; /* DDSCAPS? caps: BLT|... */ }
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
static HRESULT WINAPI DD_GetScanLine(void*self,DWORD*line){(void)self;if(line)*line=0;return DD_OK;}
static HRESULT WINAPI DD_GetVerticalBlankStatus(void*self,BOOL*inblank){
  (void)self; if(inblank)*inblank=1; return DD_OK;
}
static HRESULT WINAPI DD_RestoreDisplayMode(void*self){(void)self;logmsg("DD_RestoreDisplayMode\n");return DD_OK;}
static HRESULT WINAPI DD_SetCooperativeLevel(void*self,HWND hwnd,DWORD flags){
  DD*d=self; d->hwnd=hwnd; dg_coop=flags; lognum("DD_SetCooperativeLevel flags=",(LONG)flags); return DD_OK;
}
static HRESULT WINAPI DD_SetDisplayMode(void*self,DWORD w,DWORD h,DWORD bpp){
  DD*d=self; d->w=w;d->h=h;d->bpp=bpp; dg_mode[0]=w;dg_mode[1]=h;dg_mode[2]=bpp;
  lognum("DD_SetDisplayMode w=",w);lognum("  h=",h);lognum("  bpp=",bpp);
  return DD_OK;
}
static HRESULT WINAPI DD_WaitForVerticalBlank(void*self,DWORD flags,HANDLE ev){
  (void)self;(void)flags;(void)ev; return DD_OK;
}
static void *dd_vt[]={
 (void*)DD_QI,(void*)DD_AddRef,(void*)DD_Release,
 (void*)DD_Stub/*Compact*/,(void*)DD_Stub/*CreateClipper*/,
 (void*)DD_CreatePalette,(void*)DD_CreateSurface,
 (void*)DD_Stub/*DuplicateSurface*/, (void*)DD_EnumDisplayModes,
 (void*)DD_Stub/*EnumSurfaces*/,(void*)DD_Stub/*FlipToGDISurface*/,
 (void*)DD_GetCaps,(void*)DD_GetDisplayMode,(void*)DD_Stub/*GetFourCCCodes*/,
 (void*)DD_GetGDISurface,(void*)DD_Stub/*GetMonitorFrequency*/,
 (void*)DD_GetScanLine,(void*)DD_GetVerticalBlankStatus,
 (void*)DD_Stub/*Initialize*/,(void*)DD_RestoreDisplayMode,
 (void*)DD_SetCooperativeLevel,(void*)DD_SetDisplayMode,
 (void*)DD_WaitForVerticalBlank};

HRESULT WINAPI DirectDrawCreate(void*guid,void**out,void*unk){
  (void)guid;(void)unk; logmsg("DirectDrawCreate\n");
  if(!out)return DDERR_INVALIDPARAMS;
  DD*d=alloc(sizeof(DD)); memset_(d,0,sizeof(*d));
  d->vt=dd_vt; d->ref=1; d->w=640;d->h=480;d->bpp=8;
  g_dd=d; *out=d; return DD_OK;
}
HRESULT WINAPI DirectDrawCreateEx(void*guid,void**out,const void*iid,void*unk){
  (void)iid; return DirectDrawCreate(guid,out,unk);
}
HRESULT WINAPI DirectDrawEnumerateA(void*cb,void*ctx){(void)cb;(void)ctx;return DD_OK;}
HRESULT WINAPI DirectDrawEnumerateW(void*cb,void*ctx){(void)cb;(void)ctx;return DD_OK;}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*res){
  (void)inst;(void)res;
  if(reason==1)logmsg("ddraw shim DllMain attach\n");
  return 1;
}
