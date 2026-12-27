/* glide3x.dll 轉接層（3dfx Glide 3）。
 * 客體端盡量薄：呼叫序列化成指令串，交換畫面／鎖定 LFB／緩衝滿時以 int 0xfa 敲門，
 * 由宿主 gfx-idiom/glide_forward.js 在 WebGL2 上執行。沒有軟體光柵。
 * 指令格式（32 位元字）：[代號][整筆字數（含這兩字）][參數…]。代號表與宿主端一致。
 */
typedef unsigned long DWORD; typedef unsigned char BYTE; typedef unsigned short WORD;
typedef long LONG; typedef int BOOL; typedef void* HANDLE; typedef void* HWND; typedef void* HDC;
#define WINAPI __stdcall
#define NULL ((void*)0)
#define API(ret,name) ret WINAPI name

__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI ReadFile(HANDLE,void*,DWORD,DWORD*,void*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) HWND WINAPI GetActiveWindow(void);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,LONG*);
__declspec(dllimport) BOOL WINAPI GetWindowRect(HWND,LONG*);
__declspec(dllimport) BOOL WINAPI ClientToScreen(HWND,LONG*);
__declspec(dllimport) HWND WINAPI GetAncestor(HWND,DWORD);
__declspec(dllimport) HWND WINAPI GetWindow(HWND,DWORD);
__declspec(dllimport) BOOL WINAPI IsWindowVisible(HWND);
__declspec(dllimport) BOOL WINAPI SetWindowPos(HWND,HWND,int,int,int,int,DWORD);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,DWORD,DWORD);

/* ---- 指令代號（glide_forward.js 同一份） ---- */
enum {
  C_WINOPEN=1, C_WINCLOSE, C_DRAW, C_CLEAR, C_SWAP, C_TEXDL, C_TEXPART, C_TABLE, C_FOGTABLE,
  C_GAMMATABLE, C_GAMMA, C_LFBLOCK, C_LFBUNLOCK, C_LFBWRITE, C_LFBREAD, C_GUFOG, C_WINPOS,
  /* 狀態類（參數照 API 順序）從 32 起 */
  S_ALPHABLEND=32, S_ALPHACOMBINE, S_ALPHATESTFN, S_ALPHATESTREF, S_CHROMAMODE, S_CHROMAVALUE,
  S_CLIPWINDOW, S_COLORCOMBINE, S_COLORMASK, S_CONSTCOLOR, S_COORDSPACE, S_CULLMODE,
  S_DEPTHBIAS, S_DEPTHFUNC, S_DEPTHMODE, S_DEPTHMASK, S_DEPTHRANGE, S_DITHER,
  S_FOGCOLOR, S_FOGMODE, S_LFBCONSTALPHA, S_LFBCONSTDEPTH, S_LFBCOLORFMT, S_LFBSWIZZLE,
  S_RENDERBUFFER, S_ORIGIN, S_VIEWPORT, S_ENABLE, S_DISABLE, S_ITRGB,
  /* 每個貼圖單元一份（第一個參數是 tmu） */
  S_TEXCOMBINE=64, S_TEXCLAMP, S_TEXFILTER, S_TEXLODBIAS, S_TEXMIPMAP, S_TEXSOURCE, S_TEXDETAIL,
  S_TEXMULTIBASE, S_TEXNCC, S_TEXMULTIBASEADDR,
  S_LAST
};

/* ---- 狀態鏡像（grGlideGetState／SetState 用；每個代號記最後一次參數） ---- */
#define NSTATE (S_LAST-32)
typedef struct { DWORD n; DWORD a[7]; } StEnt;
typedef struct { StEnt e[NSTATE]; StEnt tmu1[S_LAST-S_TEXCOMBINE]; } State;
typedef struct { DWORD off[16]; DWORD on[16]; DWORD mode[16]; } Layout; /* 依參數槽 */
static State g_st;
static Layout g_lay;

#define BUFWORDS (512*1024)
static DWORD g_buf[BUFWORDS];
static DWORD g_used;
static DWORD* g_fb; static int g_w, g_h; static HWND g_hwnd; static int g_open;
static BYTE* g_lfb[3]; static DWORD g_lfbStride = 2048;
static DWORD g_errcb;
static const DWORD MAGIC = 0x46414732u;            /* 'FAG2' */
#define HOSTFLAG (*(volatile DWORD*)0x00f01198)

static void mcopy(void*d,const void*s,DWORD n){ DWORD*a=d; const DWORD*b=s; DWORD w=n>>2; while(w--)*a++=*b++;
  { BYTE*x=(BYTE*)a; const BYTE*y=(const BYTE*)b; DWORD r=n&3; while(r--)*x++=*y++; } }
static void mzero(void*d,DWORD n){ BYTE*p=d; while(n--)*p++=0; }
static DWORD f2u(float f){ union{float f;DWORD u;}v; v.f=f; return v.u; }

static void present(void){
  DWORD bi[10]; LONG rc[4]; HDC dc; HWND w = g_hwnd ? g_hwnd : GetActiveWindow();
  if(!w||!g_fb)return;
  dc=GetDC(w); if(!dc)return;
  mzero(bi,sizeof bi); bi[0]=40; bi[1]=(DWORD)g_w; bi[2]=(DWORD)-g_h; bi[3]=1|(32<<16);
  if(!GetClientRect(w,rc)||rc[2]<=0||rc[3]<=0){ rc[2]=g_w; rc[3]=g_h; }
  StretchDIBits(dc,0,0,rc[2],rc[3],0,0,g_w,g_h,g_fb,bi,0,0x00CC0020);
  ReleaseDC(w,dc);
}

static DWORD flush(void){
  DWORD r=1;
  if(!g_used)return 0;
  if(HOSTFLAG==MAGIC){
    __asm__ volatile("int $0xfa" : "=a"(r) : "a"(MAGIC), "b"(g_buf), "c"(g_used*4), "d"(g_fb) : "memory", "cc");
  }
  g_used=0;
  if(r&0x100) present();
  return r&~0x100u;
}
/* 保留一筆指令（n＝參數字數），回傳參數起點 */
static DWORD* cmd(DWORD op, DWORD n){
  DWORD* p;
  if(n+2>BUFWORDS) return NULL;
  if(g_used+n+2>BUFWORDS) flush();
  p=g_buf+g_used; p[0]=op; p[1]=n+2; g_used+=n+2; return p+2;
}
static void emit_state(DWORD op,DWORD n,const DWORD*a){ DWORD*p=cmd(op,n); if(p)mcopy(p,a,n*4); }
static void state(DWORD op,DWORD n,const DWORD*a){
  StEnt* e;
  if(op>=S_TEXCOMBINE && n && a[0]==1) e=&g_st.tmu1[op-S_TEXCOMBINE]; else e=&g_st.e[op-32];
  e->n=n; { DWORD i; for(i=0;i<n&&i<7;i++)e->a[i]=a[i]; }
  emit_state(op,n,a);
}
#define ST(op,...) do{ DWORD a_[]={__VA_ARGS__}; state(op,sizeof a_/4,a_); }while(0)

/* ================= 初始化與視窗 ================= */
API(void,grGlideInit)(void){}
API(void,grGlideShutdown)(void){ flush(); }
API(void,grSstSelect)(int which){ (void)which; }
API(void,grSelectContext)(DWORD ctx){ (void)ctx; }

static const short RES[][2]={{320,200},{320,240},{400,256},{512,384},{640,200},{640,350},{640,400},{640,480},
  {800,600},{960,720},{856,480},{512,256},{1024,768},{1280,1024},{1600,1200},{400,300}};

static void default_state(void){
  mzero(&g_st,sizeof g_st); mzero(&g_lay,sizeof g_lay);
}

API(DWORD,grSstWinOpen)(HWND hwnd,int res,int refresh,int cfmt,int origin,int ncol,int naux){
  HANDLE hp=GetProcessHeap(); LONG rc[4],wr[4]; DWORD*p; int i;
  if(HOSTFLAG!=MAGIC) return 0;                /* 宿主沒有顯示卡：開窗失敗，不假裝成功 */
  if(g_open){ flush(); }
  if(res<0||res>15) res=7;
  g_w=RES[res][0]; g_h=RES[res][1];
  g_hwnd=hwnd?hwnd:GetActiveWindow();
  if(g_fb)HeapFree(hp,0,g_fb);
  g_fb=HeapAlloc(hp,8,(DWORD)g_w*g_h*4);
  g_lfbStride=2048; while(g_lfbStride < (DWORD)g_w*2) g_lfbStride*=2;
  for(i=0;i<3;i++){ if(g_lfb[i])HeapFree(hp,0,g_lfb[i]); g_lfb[i]=NULL; }
  if(!g_fb) return 0;
  if(g_hwnd && GetClientRect(g_hwnd,rc) && (rc[2]<g_w || rc[3]<g_h ||
     /* 沒有外框、鋪滿舊螢幕的視窗：真的 3dfx 卡會把螢幕換成這個解析度；不跟著縮，遊戲收到的滑鼠座標就會放大（1024/800） */
     ((rc[2]!=g_w || rc[3]!=g_h) && GetWindowRect(g_hwnd,wr) && wr[2]-wr[0]==rc[2] && wr[3]-wr[1]==rc[3])))
    SetWindowPos(g_hwnd,0,0,0,g_w,g_h,0x0040);
  default_state();
  g_open=1;
  p=cmd(C_WINOPEN,7);
  p[0]=g_w;p[1]=g_h;p[2]=cfmt;p[3]=origin;p[4]=ncol;p[5]=naux;p[6]=refresh;
  if(flush()){ g_open=0; return 0; }          /* 宿主建不起繪圖環境 */
  present();                                  /* 開窗後先貼一張黑底，不殘留視窗上一個畫面 */
  return 1;
}
API(BOOL,grSstWinClose)(DWORD ctx){ (void)ctx; if(!g_open)return 0; cmd(C_WINCLOSE,0); flush(); g_open=0; return 1; }
API(void,grSstOrigin)(int o){ ST(S_ORIGIN,o); }

API(int,grQueryResolutions)(const int* t, int* out){
  /* template：resolution, refresh, numColorBuffers, numAuxBuffers；-1＝任意 */
  static const int rs[]={1,3,7,8,12,13,14}; int i,n=0;
  for(i=0;i<7;i++){
    if(t && t[0]!=-1 && t[0]!=rs[i]) continue;
    if(out){ out[n*4]=rs[i]; out[n*4+1]=(t&&t[1]!=-1)?t[1]:0; out[n*4+2]=(t&&t[2]!=-1)?t[2]:2; out[n*4+3]=(t&&t[3]!=-1)?t[3]:1; }
    n++;
  }
  return n*16;
}

/* ================= 查詢 ================= */
#define TMU_BYTES 0x1000000u            /* 16 MB／單元 */
#define TMU_COUNT 2
API(DWORD,grGet)(DWORD pname,DWORD plength,LONG* out){
  LONG v[4]={0,0,0,0}; DWORD n=1;
  switch(pname){
    case 0x01: v[0]=16; break;                              /* BITS_DEPTH */
    case 0x02: v[0]=8; v[1]=8; v[2]=8; v[3]=8; n=4; break;  /* BITS_RGBA */
    case 0x03: v[0]=0; break;
    case 0x04: v[0]=64; break;                              /* FOG_TABLE_ENTRIES */
    case 0x05: v[0]=256; break;                             /* GAMMA_TABLE_ENTRIES */
    case 0x06: v[0]=sizeof(State); break;
    case 0x07: v[0]=sizeof(Layout); break;
    case 0x08: v[0]=0; break;                               /* IS_BUSY */
    case 0x09: v[0]=0; break;
    case 0x0a: v[0]=256; break;                             /* MAX_TEXTURE_SIZE */
    case 0x0b: v[0]=3; break;                               /* 8:1 */
    case 0x0c: v[0]=0x1000000; break;
    case 0x0d: v[0]=TMU_BYTES; break;
    case 0x0e: v[0]=0; break;
    case 0x0f: v[0]=1; break;                               /* NUM_BOARDS */
    case 0x10: v[0]=0; break;
    case 0x11: v[0]=1; break;
    case 0x12: v[0]=8; break;
    case 0x13: v[0]=TMU_COUNT; break;
    case 0x14: v[0]=0; break;                               /* PENDING_BUFFERSWAPS */
    case 0x15: v[0]=4; break;
    case 0x16: v[0]=4; break;
    case 0x23: v[0]=1; break;
    case 0x24: v[0]=16; break;                              /* TEXTURE_ALIGN */
    case 0x25: v[0]=0; break;
    case 0x26: v[0]=0; v[1]=0; v[2]=g_w; v[3]=g_h; n=4; break;
    case 0x27: v[0]=0; v[1]=0xffff; n=2; break;
    case 0x28: v[0]=0; v[1]=0xffff; n=2; break;
    case 0x2a: v[0]=8; break;                               /* BITS_GAMMA */
    default: if(pname>=0x17&&pname<=0x22){ v[0]=0; break; } return 0;
  }
  if(plength<n*4||!out) return 0;
  mcopy(out,v,n*4); return n*4;
}
API(const char*,grGetString)(DWORD p){
  switch(p){
    case 0xa0: return " ";                /* GR_EXTENSION：不宣告任何擴充 */
    case 0xa1: return "Voodoo3";
    case 0xa2: return "Glide";
    case 0xa3: return "3Dfx Interactive";
    case 0xa4: return "3.0";
  }
  return "";
}
API(void,grErrorSetCallback)(void* f){ g_errcb=(DWORD)f; }
API(void,grReset)(DWORD w){ (void)w; }
API(void,grEnable)(DWORD m){ ST(S_ENABLE,m); }
API(void,grDisable)(DWORD m){ ST(S_DISABLE,m); }

/* ================= 頂點版面 ================= */
static int lslot(DWORD param){
  switch(param){
    case 0x01: return 0; /* XY */ case 0x02: return 1; /* Z */ case 0x03: return 2; /* W */
    case 0x04: return 3; /* Q */  case 0x05: return 4; /* FOG */ case 0x10: return 5; /* A */
    case 0x20: return 6; /* RGB */ case 0x30: return 7; /* PARGB */
    case 0x40: return 8; case 0x41: return 9; case 0x42: return 10; /* ST0..2 */
    case 0x50: return 11; case 0x51: return 12; case 0x52: return 13; /* Q0..2 */
  }
  return -1;
}
static const BYTE LSIZE[14]={8,4,4,4,4,4,12,4,8,8,8,4,4,4};
API(void,grVertexLayout)(DWORD param,LONG off,DWORD mode){
  int s=lslot(param); if(s<0)return;
  g_lay.off[s]=(DWORD)off; g_lay.on[s]=mode!=0; g_lay.mode[s]=mode;
}
API(void,grCoordinateSpace)(DWORD m){ ST(S_COORDSPACE,m); }
API(void,grGlideGetVertexLayout)(void* p){ mcopy(p,&g_lay,sizeof g_lay); }
API(void,grGlideSetVertexLayout)(const void* p){ mcopy(&g_lay,p,sizeof g_lay); }
API(void,grGlideGetState)(void* p){ mcopy(p,&g_st,sizeof g_st); }
API(void,grGlideSetState)(const void* p){
  int i; mcopy(&g_st,p,sizeof g_st);
  for(i=0;i<NSTATE;i++) if(g_st.e[i].n) emit_state(i+32,g_st.e[i].n,g_st.e[i].a);
  for(i=0;i<S_LAST-S_TEXCOMBINE;i++) if(g_st.tmu1[i].n) emit_state(i+S_TEXCOMBINE,g_st.tmu1[i].n,g_st.tmu1[i].a);
}

/* ================= 繪圖 ================= */
/* C_DRAW：模式, 頂點數, 每頂點字數, 14 組（啟用|位移字）, 頂點資料… */
static DWORD vstride(void){
  DWORD m=8; int i; for(i=0;i<14;i++) if(g_lay.on[i]){ DWORD e=g_lay.off[i]+LSIZE[i]; if(e>m)m=e; }
  return (m+3)>>2;
}
static DWORD* draw_begin(DWORD mode,DWORD count,DWORD words){
  DWORD*p=cmd(C_DRAW,3+14+count*words); int i;
  if(!p)return NULL;
  p[0]=mode; p[1]=count; p[2]=words;
  for(i=0;i<14;i++) p[3+i]=g_lay.on[i] ? (0x10000u | (g_lay.off[i]>>2)) : 0;
  return p+17;
}
#define MAXVERT 4096
static void draw_ptrs(DWORD mode,int count,const void*const* ptrs,const BYTE* base,DWORD bytestride){
  DWORD words=vstride(), i, n; DWORD*p;
  if(count<=0||words>256)return;
  while(count>0){
    n=count>MAXVERT?MAXVERT:count;
    p=draw_begin(mode,n,words); if(!p)return;
    for(i=0;i<n;i++){ const DWORD* v=ptrs?(const DWORD*)ptrs[i]:(const DWORD*)(base+i*bytestride); DWORD k; for(k=0;k<words;k++)*p++=v[k]; }
    count-=n; if(ptrs)ptrs+=n; else base+=n*bytestride;
    /* 條帶／扇形分段時的接續由宿主端用 CONTINUE 模式接上 */
    if(mode==4)mode=7; else if(mode==5)mode=8;
  }
}
API(void,grDrawVertexArray)(DWORD mode,DWORD count,void* pointers){ draw_ptrs(mode,(int)count,(const void*const*)pointers,NULL,0); }
API(void,grDrawVertexArrayContiguous)(DWORD mode,DWORD count,void* verts,DWORD stride){ draw_ptrs(mode,(int)count,NULL,(const BYTE*)verts,stride); }
API(void,grDrawTriangle)(const void*a,const void*b,const void*c){ const void* v[3]={a,b,c}; draw_ptrs(6,3,v,NULL,0); }
API(void,grAADrawTriangle)(const void*a,const void*b,const void*c,BOOL ab,BOOL bc,BOOL ca){ (void)ab;(void)bc;(void)ca; grDrawTriangle(a,b,c); }
API(void,grDrawPoint)(const void*a){ const void* v[1]={a}; draw_ptrs(0,1,v,NULL,0); }
API(void,grDrawLine)(const void*a,const void*b){ const void* v[2]={a,b}; draw_ptrs(2,2,v,NULL,0); }

/* ================= 緩衝 ================= */
API(void,grBufferClear)(DWORD color,DWORD alpha,DWORD depth){ DWORD*p=cmd(C_CLEAR,3); if(p){p[0]=color;p[1]=alpha&0xff;p[2]=depth&0xffff;} }
/* 告訴宿主這一格要顯示在哪裡，宿主能直接顯示就不必讀回。只用於看得見、沒有子視窗的最上層視窗（其他情形照原路貼） */
static void winpos(void){
  LONG rc[4],pt[2]={0,0}; DWORD*p; HWND w=g_hwnd?g_hwnd:GetActiveWindow();
  if(!w||!GetClientRect(w,rc)||rc[2]<=0||rc[3]<=0||!IsWindowVisible(w)||GetAncestor(w,2)!=w||GetWindow(w,5)||!ClientToScreen(w,pt))return;
  p=cmd(C_WINPOS,5); if(p){ p[0]=(DWORD)w; p[1]=(DWORD)pt[0]; p[2]=(DWORD)pt[1]; p[3]=(DWORD)rc[2]; p[4]=(DWORD)rc[3]; } }
API(void,grBufferSwap)(DWORD interval){ DWORD*p; winpos(); p=cmd(C_SWAP,1); if(p)p[0]=interval; flush(); }
API(void,grFlush)(void){ flush(); }
API(void,grFinish)(void){ flush(); }
API(void,grRenderBuffer)(DWORD b){ ST(S_RENDERBUFFER,b); }
API(void,grClipWindow)(DWORD a,DWORD b,DWORD c,DWORD d){ ST(S_CLIPWINDOW,a,b,c,d); }
API(void,grViewport)(LONG x,LONG y,LONG w,LONG h){ ST(S_VIEWPORT,x,y,w,h); }

/* ================= 像素管線狀態 ================= */
API(void,grAlphaBlendFunction)(DWORD a,DWORD b,DWORD c,DWORD d){ ST(S_ALPHABLEND,a,b,c,d); }
API(void,grAlphaCombine)(DWORD a,DWORD b,DWORD c,DWORD d,BOOL e){ ST(S_ALPHACOMBINE,a,b,c,d,e); }
API(void,grColorCombine)(DWORD a,DWORD b,DWORD c,DWORD d,BOOL e){ ST(S_COLORCOMBINE,a,b,c,d,e); }
API(void,grAlphaControlsITRGBLighting)(BOOL e){ ST(S_ITRGB,e); }
API(void,grAlphaTestFunction)(DWORD f){ ST(S_ALPHATESTFN,f); }
API(void,grAlphaTestReferenceValue)(DWORD v){ ST(S_ALPHATESTREF,v&0xff); }
API(void,grChromakeyMode)(DWORD m){ ST(S_CHROMAMODE,m); }
API(void,grChromakeyValue)(DWORD c){ ST(S_CHROMAVALUE,c); }
API(void,grColorMask)(BOOL rgb,BOOL a){ ST(S_COLORMASK,rgb,a); }
API(void,grConstantColorValue)(DWORD c){ ST(S_CONSTCOLOR,c); }
API(void,grCullMode)(DWORD m){ ST(S_CULLMODE,m); }
API(void,grDepthBiasLevel)(LONG l){ ST(S_DEPTHBIAS,l); }
API(void,grDepthBufferFunction)(DWORD f){ ST(S_DEPTHFUNC,f); }
API(void,grDepthBufferMode)(DWORD m){ ST(S_DEPTHMODE,m); }
API(void,grDepthMask)(BOOL m){ ST(S_DEPTHMASK,m); }
API(void,grDepthRange)(float n,float f){ ST(S_DEPTHRANGE,f2u(n),f2u(f)); }
API(void,grDitherMode)(DWORD m){ ST(S_DITHER,m); }
API(void,grDisableAllEffects)(void){
  ST(S_ALPHABLEND,4,0,4,0); ST(S_ALPHATESTFN,7); ST(S_CHROMAMODE,0); ST(S_DEPTHMODE,0); ST(S_FOGMODE,0);
}
API(void,grStipplePattern)(DWORD p){ (void)p; }
API(void,grSplash)(float x,float y,float w,float h,DWORD f){ (void)x;(void)y;(void)w;(void)h;(void)f; }

/* ================= 霧 ================= */
API(void,grFogColorValue)(DWORD c){ ST(S_FOGCOLOR,c); }
API(void,grFogMode)(DWORD m){ ST(S_FOGMODE,m); }
API(void,grFogTable)(const BYTE* t){ DWORD*p=cmd(C_FOGTABLE,16); if(p)mcopy(p,t,64); }
API(float,guFogTableIndexToW)(int i){ return (float)(8u<<((i>>2)&31))/(float)(8-(i&3)); }
static void gufog(DWORD kind,void*tab,float a,float b){ DWORD*p=cmd(C_GUFOG,4); if(p){p[0]=kind;p[1]=(DWORD)tab;p[2]=f2u(a);p[3]=f2u(b);} flush(); }
API(void,guFogGenerateExp)(void*t,float d){ gufog(0,t,d,0); }
API(void,guFogGenerateExp2)(void*t,float d){ gufog(1,t,d,0); }
API(void,guFogGenerateLinear)(void*t,float n,float f){ gufog(2,t,n,f); }
API(void,guGammaCorrectionRGB)(float r,float g,float b){ DWORD*p=cmd(C_GAMMA,3); if(p){p[0]=f2u(r);p[1]=f2u(g);p[2]=f2u(b);} }
API(void,grLoadGammaTable)(DWORD n,const DWORD*r,const DWORD*g,const DWORD*b){
  DWORD*p; DWORD i; if(n>256)n=256; p=cmd(C_GAMMATABLE,1+n*3); if(!p)return; p[0]=n;
  for(i=0;i<n;i++){ p[1+i]=r[i]; p[1+n+i]=g[i]; p[1+2*n+i]=b[i]; }
}

/* ================= 貼圖 ================= */
static DWORD fmt_bpp(DWORD f){ return f>=0x12 ? 4 : (f>=8 ? 2 : 1); }
static void lod_dim(int lod,int aspect,DWORD*w,DWORD*h){
  DWORD big=1u<<(lod<0?0:(lod>11?11:lod)), a=aspect<0?-aspect:aspect, sm=big>>a; if(!sm)sm=1;
  if(aspect>=0){ *w=big; *h=sm; } else { *w=sm; *h=big; }
}
static DWORD level_bytes(int lod,int aspect,DWORD fmt){ DWORD w,h; lod_dim(lod,aspect,&w,&h); return w*h*fmt_bpp(fmt); }
/* 一串 mip 的資料長度（大到小，依 evenOdd 遮罩過濾） */
static DWORD chain_bytes(int smallLod,int largeLod,int aspect,DWORD fmt,DWORD evenOdd){
  int l; DWORD n=0;
  for(l=largeLod;l>=smallLod;l--){ if(!(evenOdd&((l&1)?2:1)))continue; n+=level_bytes(l,aspect,fmt); }
  return n;
}
API(DWORD,grTexCalcMemRequired)(int smallLod,int largeLod,int aspect,DWORD fmt){ return (chain_bytes(smallLod,largeLod,aspect,fmt,3)+15)&~15u; }
typedef struct { int smallLod, largeLod, aspect; DWORD format; BYTE* data; } TexInfo;
API(DWORD,grTexTextureMemRequired)(DWORD evenOdd,const TexInfo*i){ return (chain_bytes(i->smallLod,i->largeLod,i->aspect,i->format,evenOdd)+15)&~15u; }
API(DWORD,grTexMinAddress)(DWORD tmu){ (void)tmu; return 0; }
API(DWORD,grTexMaxAddress)(DWORD tmu){ (void)tmu; return TMU_BYTES-16; }

/* C_TEXDL：tmu, 位址, evenOdd, small, large, aspect, format, 位元組數, 資料 */
static void texdl(DWORD tmu,DWORD addr,DWORD evenOdd,int smallLod,int largeLod,int aspect,DWORD fmt,const BYTE*data){
  DWORD n=chain_bytes(smallLod,largeLod,aspect,fmt,evenOdd); DWORD*p;
  if(!data||!n)return;
  p=cmd(C_TEXDL,8+((n+3)>>2)); if(!p)return;
  p[0]=tmu;p[1]=addr;p[2]=evenOdd;p[3]=smallLod;p[4]=largeLod;p[5]=aspect;p[6]=fmt;p[7]=n;
  mcopy(p+8,data,n);
}
API(void,grTexDownloadMipMap)(DWORD tmu,DWORD addr,DWORD evenOdd,const TexInfo*i){
  texdl(tmu,addr,evenOdd,i->smallLod,i->largeLod,i->aspect,i->format,i->data);
}
/* 單一層（可只寫部分列）：C_TEXPART：tmu, 位址, evenOdd, thisLod, largeLod, aspect, format, 起列, 迄列, 資料 */
static void texpart(DWORD tmu,DWORD addr,int thisLod,int largeLod,int aspect,DWORD fmt,DWORD evenOdd,const BYTE*data,int t0,int t1){
  DWORD w,h,row,n; DWORD*p;
  if(!data||!(evenOdd&((thisLod&1)?2:1)))return;
  lod_dim(thisLod,aspect,&w,&h); row=w*fmt_bpp(fmt);
  if(t0<0)t0=0; if(t1<0||t1>(int)h-1)t1=h-1; if(t1<t0)return;
  n=row*(t1-t0+1);
  p=cmd(C_TEXPART,10+((n+3)>>2)); if(!p)return;
  p[0]=tmu;p[1]=addr;p[2]=evenOdd;p[3]=thisLod;p[4]=largeLod;p[5]=aspect;p[6]=fmt;p[7]=t0;p[8]=t1;p[9]=n;
  mcopy(p+10,data,n);
}
API(void,grTexDownloadMipMapLevel)(DWORD tmu,DWORD addr,int thisLod,int largeLod,int aspect,DWORD fmt,DWORD evenOdd,const BYTE*data){
  texpart(tmu,addr,thisLod,largeLod,aspect,fmt,evenOdd,data,0,-1);
}
API(void,grTexDownloadMipMapLevelPartial)(DWORD tmu,DWORD addr,int thisLod,int largeLod,int aspect,DWORD fmt,DWORD evenOdd,const BYTE*data,int t0,int t1){
  texpart(tmu,addr,thisLod,largeLod,aspect,fmt,evenOdd,data,t0,t1);
}
API(void,grTexSource)(DWORD tmu,DWORD addr,DWORD evenOdd,const TexInfo*i){
  ST(S_TEXSOURCE,tmu,addr,evenOdd,i->smallLod,i->largeLod,i->aspect,i->format);
}
/* C_TABLE：型別, 起, 迄, 資料 */
static void table(DWORD type,const DWORD*data,int s,int e){
  DWORD*p; DWORD n; if(!data||e<s)return;
  if(type<2){ /* NCC：整張 112 位元組（yRGB[16]、iRGB[4][3]、qRGB[4][3]、packed[12]） */
    p=cmd(C_TABLE,3+28); if(!p)return; p[0]=type;p[1]=0;p[2]=27; mcopy(p+3,data,112); return; }
  n=e-s+1; p=cmd(C_TABLE,3+n); if(!p)return; p[0]=type;p[1]=s;p[2]=e; mcopy(p+3,data+s,n*4);
}
API(void,grTexDownloadTable)(DWORD type,const void*data){ table(type,data,0,255); }
API(void,grTexDownloadTablePartial)(DWORD type,const void*data,int s,int e){ if(s<0)s=0; if(e>255)e=255; table(type,data,s,e); }
API(void,grTexCombine)(DWORD tmu,DWORD rf,DWORD rfa,DWORD af,DWORD afa,BOOL ri,BOOL ai){ ST(S_TEXCOMBINE,tmu,rf,rfa,af,afa,ri,ai); }
API(void,grTexClampMode)(DWORD tmu,DWORD s,DWORD t){ ST(S_TEXCLAMP,tmu,s,t); }
API(void,grTexFilterMode)(DWORD tmu,DWORD mi,DWORD ma){ ST(S_TEXFILTER,tmu,mi,ma); }
API(void,grTexLodBiasValue)(DWORD tmu,float b){ ST(S_TEXLODBIAS,tmu,f2u(b)); }
API(void,grTexMipMapMode)(DWORD tmu,DWORD mode,BOOL blend){ ST(S_TEXMIPMAP,tmu,mode,blend); }
API(void,grTexDetailControl)(DWORD tmu,int bias,DWORD scale,float mx){ ST(S_TEXDETAIL,tmu,bias,scale,f2u(mx)); }
API(void,grTexMultibase)(DWORD tmu,BOOL e){ ST(S_TEXMULTIBASE,tmu,e); }
API(void,grTexMultibaseAddress)(DWORD tmu,DWORD range,DWORD addr,DWORD evenOdd,const TexInfo*i){
  (void)i; ST(S_TEXMULTIBASEADDR,tmu,range,addr,evenOdd);
}
API(void,grTexNCCTable)(DWORD t){ ST(S_TEXNCC,0,t); }

/* ================= 線性畫面緩衝 ================= */
typedef struct { DWORD size; void* lfbPtr; DWORD stride; DWORD writeMode; DWORD origin; } LfbInfo;
static DWORD lfb_stride(DWORD mode){ return (mode==4||mode==5||(mode>=0xc&&mode<=0xe)) ? g_lfbStride*2 : g_lfbStride; }
static BYTE* lfb_buf(DWORD buffer){
  if(buffer>2)buffer=1;
  if(!g_lfb[buffer]) g_lfb[buffer]=HeapAlloc(GetProcessHeap(),8,g_lfbStride*2*g_h);
  return g_lfb[buffer];
}
/* C_LFBLOCK／C_LFBUNLOCK：型別, 緩衝, 寫入模式, 原點, 指標, 跨距 */
static DWORD g_lockMode[3], g_lockOrigin[3], g_lockType[3];
API(BOOL,grLfbLock)(DWORD type,DWORD buffer,DWORD writeMode,DWORD origin,BOOL pipeline,LfbInfo*info){
  BYTE*b; DWORD*p; (void)pipeline;
  if(!g_open||!info||buffer>2)return 0;
  if(writeMode==0xff) writeMode=0;
  if(origin>1) origin=0;
  b=lfb_buf(buffer); if(!b)return 0;
  g_lockMode[buffer]=writeMode; g_lockOrigin[buffer]=origin; g_lockType[buffer]=type&1;
  p=cmd(C_LFBLOCK,6); p[0]=type&1;p[1]=buffer;p[2]=writeMode;p[3]=origin;p[4]=(DWORD)b;p[5]=lfb_stride(writeMode);
  flush();
  info->lfbPtr=b; info->stride=lfb_stride(writeMode); info->writeMode=writeMode; info->origin=origin;
  return 1;
}
API(BOOL,grLfbUnlock)(DWORD type,DWORD buffer){
  DWORD*p; (void)type; if(!g_open||buffer>2||!g_lfb[buffer])return 0;
  p=cmd(C_LFBUNLOCK,6); p[0]=g_lockType[buffer];p[1]=buffer;p[2]=g_lockMode[buffer];p[3]=g_lockOrigin[buffer];
  p[4]=(DWORD)g_lfb[buffer];p[5]=lfb_stride(g_lockMode[buffer]);
  flush(); return 1;
}
/* C_LFBREAD：緩衝, x, y, w, h, 目的跨距, 目的指標 */
API(BOOL,grLfbReadRegion)(DWORD buf,DWORD x,DWORD y,DWORD w,DWORD h,DWORD stride,void*dst){
  DWORD*p; if(!g_open||!dst)return 0;
  p=cmd(C_LFBREAD,7); p[0]=buf;p[1]=x;p[2]=y;p[3]=w;p[4]=h;p[5]=stride;p[6]=(DWORD)dst; flush(); return 1;
}
/* C_LFBWRITE：緩衝, x, y, 格式, w, h, 來源跨距, 來源指標（同步執行，指標有效） */
API(BOOL,grLfbWriteRegion)(DWORD buf,DWORD x,DWORD y,DWORD fmt,DWORD w,DWORD h,BOOL pipe,LONG stride,void*src){
  DWORD*p; (void)pipe; if(!g_open||!src)return 0;
  p=cmd(C_LFBWRITE,8); p[0]=buf;p[1]=x;p[2]=y;p[3]=fmt;p[4]=w;p[5]=h;p[6]=stride;p[7]=(DWORD)src; flush(); return 1;
}
API(void,grLfbConstantAlpha)(DWORD a){ ST(S_LFBCONSTALPHA,a&0xff); }
API(void,grLfbConstantDepth)(DWORD d){ ST(S_LFBCONSTDEPTH,d&0xffff); }
API(void,grLfbWriteColorFormat)(DWORD f){ ST(S_LFBCOLORFMT,f); }
API(void,grLfbWriteColorSwizzle)(BOOL a,BOOL b){ ST(S_LFBSWIZZLE,a,b); }

/* ================= gu3df（讀 .3df 檔） ================= */
typedef struct { DWORD width,height; int small_lod,large_lod,aspect; DWORD format; } Gu3dfHeader;
typedef struct { BYTE yRGB[16]; short iRGB[4][3]; short qRGB[4][3]; DWORD packed_data[12]; } GuNccTable;
typedef struct { Gu3dfHeader header; union { GuNccTable ncc; DWORD palette[256]; } table; void*data; DWORD mem_required; } Gu3dfInfo;
typedef struct { HANDLE h; BYTE b[512]; DWORD n,i; } Rd;
static int rd(Rd*r){ if(r->i>=r->n){ if(!ReadFile(r->h,r->b,sizeof r->b,&r->n,NULL)||!r->n)return -1; r->i=0; } return r->b[r->i++]; }
static int rdline(Rd*r,char*out,int max){ int c,n=0; while((c=rd(r))>=0){ if(c=='\n')break; if(c!='\r'&&n<max-1)out[n++]=(char)c; } out[n]=0; return n||c>=0; }
static int pint(const char**s){ int v=0; while(**s&&(**s<'0'||**s>'9'))(*s)++; while(**s>='0'&&**s<='9'){v=v*10+**s-'0';(*s)++;} return v; }
static int streq(const char*a,const char*b){ while(*a&&*b){ char x=*a>='A'&&*a<='Z'?*a+32:*a; char y=*b>='A'&&*b<='Z'?*b+32:*b; if(x!=y)return 0; a++; b++; } return *a==*b; }
static int log2i(int v){ int l=0; while(v>1){v>>=1;l++;} return l; }
static const char* FNAMES[]={"rgb332","yiq","a8","i8","ai44","p8","","","argb8332","ayiq8422","rgb565","argb1555","argb4444","ai88","ap88"};
static int gu_header(Rd*r,Gu3dfInfo*info){
  char ln[64]; const char*p; int a,b,i; DWORD fmt=0xff;
  if(!rdline(r,ln,sizeof ln)||ln[0]!='3'||ln[1]!='d'||ln[2]!='f') return 0;
  if(!rdline(r,ln,sizeof ln))return 0;
  for(i=0;i<15;i++) if(FNAMES[i][0]&&streq(ln,FNAMES[i]))fmt=i;
  if(fmt==0xff)return 0;
  if(!rdline(r,ln,sizeof ln))return 0; p=ln; a=pint(&p); b=pint(&p);      /* lod range: small large */
  info->header.small_lod=log2i(a); info->header.large_lod=log2i(b);
  if(!rdline(r,ln,sizeof ln))return 0; p=ln; a=pint(&p); b=pint(&p);      /* aspect ratio: s t */
  info->header.aspect = a>=b ? log2i(a/(b?b:1)) : -log2i(b/(a?a:1));
  info->header.format=fmt;
  lod_dim(info->header.large_lod,info->header.aspect,&info->header.width,&info->header.height);
  info->mem_required=(chain_bytes(info->header.small_lod,info->header.large_lod,info->header.aspect,fmt,3)+15)&~15u;
  return 1;
}
static DWORD rdbe(Rd*r,int n){ DWORD v=0; while(n--)v=(v<<8)|(rd(r)&0xff); return v; }
static int gu_open(Rd*r,const char*name){ r->n=r->i=0; r->h=CreateFileA(name,0x80000000u,1,NULL,3,0,NULL); return r->h!=(HANDLE)-1; }
API(BOOL,gu3dfGetInfo)(const char*name,Gu3dfInfo*info){
  static Rd r; int ok; if(!gu_open(&r,name))return 0; ok=gu_header(&r,info); CloseHandle(r.h); return ok;
}
API(BOOL,gu3dfLoad)(const char*name,Gu3dfInfo*info){
  static Rd r; DWORD i,f,n; BYTE*d; if(!gu_open(&r,name))return 0;
  if(!gu_header(&r,info)){ CloseHandle(r.h); return 0; }
  f=info->header.format;
  if(f==1||f==9){ GuNccTable*t=&info->table.ncc;
    for(i=0;i<16;i++)t->yRGB[i]=(BYTE)rdbe(&r,2);
    for(i=0;i<12;i++)(&t->iRGB[0][0])[i]=(short)rdbe(&r,2);
    for(i=0;i<12;i++)(&t->qRGB[0][0])[i]=(short)rdbe(&r,2);
    for(i=0;i<12;i++)t->packed_data[i]=0;
  } else if(f==5||f==14) for(i=0;i<256;i++)info->table.palette[i]=rdbe(&r,4);
  n=chain_bytes(info->header.small_lod,info->header.large_lod,info->header.aspect,f,3); d=info->data;
  if(d){ if(fmt_bpp(f)==2) for(i=0;i+1<n;i+=2){ DWORD v=rdbe(&r,2); d[i]=(BYTE)v; d[i+1]=(BYTE)(v>>8); }
         else for(i=0;i<n;i++)d[i]=(BYTE)rd(&r); }
  CloseHandle(r.h); return d!=NULL;
}

/* ================= grGetProcAddress ================= */
static HANDLE g_self;
API(void*,grGetProcAddress)(const char*name){ return name&&g_self ? GetProcAddress(g_self,name) : NULL; }

BOOL WINAPI DllMain(HANDLE inst,DWORD why,void*res){ (void)res; if(why==1)g_self=inst; return 1; }
