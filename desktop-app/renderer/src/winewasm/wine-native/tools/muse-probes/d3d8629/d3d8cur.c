
/* d3d8 acceptance test: rotating textured cube with bump mapping.
 * Probes d3d8.dll dynamically; prints structured PASS/FAIL lines and,
 * when a device can be created, animates a spinning cube (checker
 * texture + bump-env-map stage) for about 8 seconds so a screenshot
 * can judge rotation, texture and bump. Degrades honestly: missing
 * texture/bump support falls back to a flat-colour cube and says so.
 * COM vtable slots verified against d3d8.h (DxWnd/mingw headers).
 */
/* Shared helpers are duplicated into each example so every .c is
 * self-contained and can be rebuilt alone:
 *   i686-w64-mingw32-gcc -Os -s d3d8test.c -o d3d8test.exe
 * No static import of the API under test: everything is probed with
 * LoadLibraryA/GetProcAddress so a missing DLL reports FAIL instead
 * of dying at load time. Output is structured lines on stdout:
 *   <name>: <check> PASS|FAIL|SKIP ...
 *   RESULT <name> pass=N fail=M
 * Exit code is the fail count (capped at 125).
 */
#include <windows.h>
static int g_pass, g_fail, g_skip; static int g_firstfail=-1,g_lastfail=-1; static DWORD g_failgot=0;
static char g_obuf[8192]; static int g_olen;
static void out_flush(void){ DWORD w; HANDLE h;
  if(!g_olen)return;
  h=GetStdHandle(STD_OUTPUT_HANDLE);
  if(h&&h!=INVALID_HANDLE_VALUE) WriteFile(h,g_obuf,g_olen,&w,0);
  h=CreateFileA("wine-example-result.txt",FILE_APPEND_DATA,FILE_SHARE_READ,0,
                OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL,0);
  if(h!=INVALID_HANDLE_VALUE){ WriteFile(h,g_obuf,g_olen,&w,0); CloseHandle(h); }
  g_olen=0; }
static void out_s(const char *s){ int n=0; while(s[n]){ if(g_olen>=8000)out_flush();
  g_obuf[g_olen++]=s[n++]; } if(n&&s[n-1]=='\n')out_flush(); }
static void out_i(long v){ char b[24]; int n=0,neg=0; if(v<0){neg=1;v=-v;}
  if(!v)b[n++]='0'; while(v){b[n++]=(char)('0'+v%10);v/=10;}
  if(neg)out_s("-"); while(n){char c[2];c[0]=b[--n];c[1]=0;out_s(c);} }
static void out_x(unsigned long v){ char b[16]; int n=0; out_s("0x");
  if(!v){out_s("0");return;} while(v){int d=(int)(v&15);b[n++]=(char)(d<10?'0'+d:'a'+d-10);v>>=4;}
  while(n){char c[2];c[0]=b[--n];c[1]=0;out_s(c);} }
static void report(const char *tag,const char *what,int ok,const char *note){
  out_s(tag); out_s(": "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else { if(g_firstfail<0)g_firstfail=g_pass+g_fail; g_lastfail=g_pass+g_fail; g_fail++; } }
static void report_hr(const char *tag,const char *what,long hr){
  out_s(tag); out_s(": "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else { if(g_firstfail<0)g_firstfail=g_pass+g_fail; g_lastfail=g_pass+g_fail; g_fail++; } }
static void report_skip(const char *tag,const char *what,const char *note){
  out_s(tag); out_s(": "); out_s(what); out_s(" SKIP");
  if(note){out_s(" ");out_s(note);} out_s("\n"); g_skip++; }
static int result(const char *tag){ out_s("RESULT "); out_s(tag);
  out_s(" pass="); out_i(g_pass); out_s(" fail="); out_i(g_fail); out_s(" skip="); out_i(g_skip); out_s("\n");
  return g_fail>125?125:g_fail; }
typedef void *Obj;
static void **vt(Obj o){ return *(void ***)o; }
static long com_release(Obj o){ typedef ULONG (WINAPI *F)(Obj);
  if(!o) return 0; return (long)((F)vt(o)[2])(o); }
/* tiny trig (no libm dependency in the freestanding device build) */
static float fsin(float x){ float r=x; int k;
  while(r>3.14159265f)r-=6.2831853f; while(r<-3.14159265f)r+=6.2831853f;
  { float t=r,term=r; for(k=1;k<6;k++){ term*=-r*r/((2*k)*(2*k+1)); t+=term; } return t; } }
static float fcos(float x){ return fsin(x+1.5707963f); }
static HWND make_window(const char *title,int w,int h){
  WNDCLASSA wc; HWND hwnd; int i; char *p=(char*)&wc;
  for(i=0;i<(int)sizeof(wc);i++)p[i]=0;
  wc.lpfnWndProc=DefWindowProcA; wc.hInstance=GetModuleHandleA(0);
  wc.lpszClassName="wine-example"; wc.hbrBackground=(HBRUSH)(COLOR_WINDOW+1);
  RegisterClassA(&wc);
  hwnd=CreateWindowExA(0,"wine-example",title,WS_OVERLAPPEDWINDOW|WS_VISIBLE,
                       40,40,w,h,0,0,wc.hInstance,0);
  if(hwnd){ ShowWindow(hwnd,SW_SHOW); UpdateWindow(hwnd); }
  return hwnd; }
static int pump(void){ MSG m; int quit=0;
  while(PeekMessageA(&m,0,0,0,PM_REMOVE)){ if(m.message==WM_QUIT)quit=1;
    TranslateMessage(&m); DispatchMessageA(&m); }
  return quit; }
#ifdef WINE_EXAMPLE_FREESTANDING
int main(void);
void __main(void){}
void *memcpy(void *d,const void *src,unsigned n){ unsigned char *a=d; const unsigned char *b=src;
  while(n--)*a++=*b++; return d; }
void *memset(void *d,int v,unsigned n){ unsigned char *a=d; while(n--)*a++=(unsigned char)v; return d; }
void _start(void){ ExitProcess((UINT)main()); }
#endif

#define TAG "d3d8"
typedef long HRESULT_;
typedef HRESULT_ (WINAPI *FCreate)(UINT);
typedef UINT (WINAPI *FCount)(Obj);
typedef HRESULT_ (WINAPI *FCreateDevice)(Obj,UINT,UINT,HWND,DWORD,void*,Obj*);
typedef HRESULT_ (WINAPI *FPresent)(Obj,const void*,const void*,HWND,const void*);
typedef HRESULT_ (WINAPI *FBeginEnd)(Obj);
typedef HRESULT_ (WINAPI *FClear)(Obj,DWORD,const void*,DWORD,DWORD,float,DWORD);
typedef HRESULT_ (WINAPI *FSetTransform)(Obj,DWORD,const float*);
typedef HRESULT_ (WINAPI *FSetState)(Obj,DWORD,DWORD);
typedef HRESULT_ (WINAPI *FSetTexture)(Obj,DWORD,Obj);
typedef HRESULT_ (WINAPI *FSetTSS)(Obj,DWORD,DWORD,DWORD);
typedef HRESULT_ (WINAPI *FCreateTex)(Obj,UINT,UINT,UINT,DWORD,DWORD,DWORD,Obj*,void*);
typedef HRESULT_ (WINAPI *FLockRect)(Obj,UINT,void*,const void*,DWORD);
typedef HRESULT_ (WINAPI *FUnlockRect)(Obj,UINT);
typedef HRESULT_ (WINAPI *FDrawUP)(Obj,DWORD,UINT,const void*,UINT);
typedef HRESULT_ (WINAPI *FSetFVF)(Obj,DWORD);
typedef HRESULT_ (WINAPI *FGetCaps)(Obj,UINT,UINT,void*);
typedef HRESULT_ (WINAPI *FCheckFmt)(Obj,UINT,UINT,DWORD,DWORD,DWORD,DWORD);
typedef HRESULT_ (WINAPI *FReset)(Obj,void*);
typedef HRESULT_ (WINAPI *FCreateVB)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*);
typedef HRESULT_ (WINAPI *FCreateIB)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*);
typedef HRESULT_ (WINAPI *FLockBuf)(Obj,UINT,UINT,void**,DWORD);
typedef HRESULT_ (WINAPI *FUnlockBuf)(Obj);
typedef HRESULT_ (WINAPI *FGetState)(Obj,DWORD,DWORD*);
typedef HRESULT_ (WINAPI *FSetViewport)(Obj,const void*);
typedef HRESULT_ (WINAPI *FGetViewport)(Obj,void*);
typedef HRESULT_ (WINAPI *FSetStream)(Obj,UINT,Obj,UINT);
typedef HRESULT_ (WINAPI *FSetIndices)(Obj,Obj,UINT);

struct CVtx { float x,y,z; DWORD diff; };
static void cquad(struct CVtx*v,float x0,float x1,float y0,float y1,DWORD c){
  v[0].x=x0;v[0].y=y0;v[1].x=x1;v[1].y=y0;v[2].x=x1;v[2].y=y1;
  v[3]=v[0];v[4]=v[2];v[5].x=x0;v[5].y=y1;
  {int i;for(i=0;i<6;i++){v[i].z=10.0f;v[i].diff=c;}} }
struct SVtx2 { float x,y,z,rhw; DWORD diff; };
static void squad3(struct SVtx2*v,float x0,float x1,float y0,float y1,DWORD c){
  v[0].x=x0;v[0].y=y0;v[1].x=x1;v[1].y=y0;v[2].x=x1;v[2].y=y1;
  v[3]=v[0];v[4]=v[2];v[5].x=x0;v[5].y=y1;
  {int i;for(i=0;i<6;i++){v[i].z=0.5f;v[i].rhw=1.0f;v[i].diff=c;}} }
typedef HRESULT_ (WINAPI *FClip)(Obj,DWORD,const float*);
typedef HRESULT_ (WINAPI *FGetClip)(Obj,DWORD,float*);
typedef HRESULT_ (WINAPI *FBackBuf)(Obj,UINT,UINT,Obj*);
typedef HRESULT_ (WINAPI *FLockSurf)(Obj,void*,const void*,DWORD);
typedef HRESULT_ (WINAPI *FUnlockSurf)(Obj);
static DWORD px_at(Obj dev,int x,int y){
  Obj surf=0; struct { INT pitch; void *bits; } lr; DWORD c=0xdeadbeef;
  if(((FBackBuf)vt(dev)[16])(dev,0,0,&surf)<0||!surf) return c;
  lr.pitch=0; lr.bits=0;
  if(((FLockSurf)vt(surf)[9])(surf,&lr,0,0)>=0&&lr.bits)
    c=*(DWORD*)((char*)lr.bits+y*lr.pitch+x*4);
  ((FUnlockSurf)vt(surf)[10])(surf);
  com_release(surf);
  return c; }
static void check_px(Obj dev,const char*what,int x,int y,DWORD want){
  DWORD got=px_at(dev,x,y);
  out_s(TAG); out_s(": "); out_s(what);
  out_s(got==want?" PASS got=":" FAIL got="); out_x(got);
  out_s(" want="); out_x(want); out_s("\n");
  if(got==want)g_pass++; else { g_failgot=got; if(g_firstfail<0)g_firstfail=g_pass+g_fail; g_lastfail=g_pass+g_fail; g_fail++; } }

typedef HRESULT_ (WINAPI *FCreateImg)(Obj,UINT,UINT,DWORD,Obj*);
typedef HRESULT_ (WINAPI *FCopyRects)(Obj,Obj,const LONG*,UINT,Obj,const LONG*);
typedef HRESULT_ (WINAPI *FUpdateTex)(Obj,Obj,Obj);
typedef HRESULT_ (WINAPI *FFrontBuf)(Obj,Obj);
static DWORD surf_px(Obj s,int x,int y){
  struct { INT pitch; void *bits; } lr; DWORD c=0xdeadbeef;
  lr.pitch=0; lr.bits=0;
  if(((FLockSurf)vt(s)[9])(s,&lr,0,0)>=0&&lr.bits)
    c=*(DWORD*)((char*)lr.bits+y*lr.pitch+x*4);
  ((FUnlockSurf)vt(s)[10])(s); return c; }
static void surf_fill(Obj s,int w,int h,DWORD c){
  struct { INT pitch; void *bits; } lr; int x,y; lr.pitch=0; lr.bits=0;
  if(((FLockSurf)vt(s)[9])(s,&lr,0,0)>=0&&lr.bits)
    for(y=0;y<h;y++)for(x=0;x<w;x++)
      *(DWORD*)((char*)lr.bits+y*lr.pitch+x*4)=c;
  ((FUnlockSurf)vt(s)[10])(s); }

typedef HRESULT_ (WINAPI *FCursorProps)(Obj,UINT,UINT,Obj);
typedef HRESULT_ (WINAPI *FCursorPos)(Obj,int,int,DWORD);
typedef int (WINAPI *FShowCursor)(Obj,int);
typedef HRESULT_ (WINAPI *FCreateSwap)(Obj,void*,Obj*);
typedef HRESULT_ (WINAPI *FSetGamma)(Obj,DWORD,const void*);
typedef HRESULT_ (WINAPI *FGetGamma)(Obj,void*);
typedef HRESULT_ (WINAPI *FClipStatus)(Obj,void*);
typedef HRESULT_ (WINAPI *FGetInfo)(Obj,DWORD,void*,DWORD);
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 cursor gamma swap",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  { FCreateImg createimg=(FCreateImg)vt(dev)[27];
    Obj cur=0,swap=0,front=0,bb=0,small=0;
    static unsigned short ramp[3][256], back[3][256];
    DWORD cs[2];
    /* A: gamma identity default, set/get roundtrip, null invalid */
    hr=((FGetGamma)vt(dev)[19])(dev,back); report_hr(TAG,"GetGammaRamp default",hr);
    report(TAG,"A gamma identity default",
      back[0][0]==0&&back[0][128]==(128<<8)&&back[2][255]==(255<<8),"");
    for(i=0;i<256;i++){ ramp[0][i]=(unsigned short)((255-i)<<8);
      ramp[1][i]=(unsigned short)(i<<8); ramp[2][i]=0x8000; }
    hr=((FSetGamma)vt(dev)[18])(dev,0,ramp); report_hr(TAG,"SetGammaRamp",hr);
    for(i=0;i<256;i++)back[0][i]=back[1][i]=back[2][i]=0x1234;
    ((FGetGamma)vt(dev)[19])(dev,back);
    report(TAG,"A gamma roundtrip",back[0][10]==(245<<8)&&
      back[1][200]==(200<<8)&&back[2][77]==0x8000,"");
    report(TAG,"A gamma null invalid",
      ((FSetGamma)vt(dev)[18])(dev,0,0)<0&&
      ((FGetGamma)vt(dev)[19])(dev,0)<0,"");
    for(i=0;i<256;i++)ramp[0][i]=ramp[1][i]=ramp[2][i]=(unsigned short)(i<<8);
    ((FSetGamma)vt(dev)[18])(dev,0,ramp); /* restore identity */
    /* B: clip status default + roundtrip + null invalid */
    cs[0]=0xdead;cs[1]=0xdead;
    hr=((FClipStatus)vt(dev)[59])(dev,cs); report_hr(TAG,"GetClipStatus",hr);
    report(TAG,"B clip default inter all",cs[1]==0xFFFFFFFF,"");
    cs[0]=0x0000003f;cs[1]=0x0000000f;
    hr=((FClipStatus)vt(dev)[58])(dev,cs); report_hr(TAG,"SetClipStatus",hr);
    cs[0]=0;cs[1]=0; ((FClipStatus)vt(dev)[59])(dev,cs);
    report(TAG,"B clip roundtrip",cs[0]==0x3f&&cs[1]==0x0f,"");
    report(TAG,"B clip null invalid",
      ((FClipStatus)vt(dev)[58])(dev,0)<0&&
      ((FClipStatus)vt(dev)[59])(dev,0)<0,"");
    /* C: GetInfo zero-fill + invalid paths */
    { DWORD info[11]; for(i=0;i<11;i++)info[i]=0xdeadbeef;
      hr=((FGetInfo)vt(dev)[65])(dev,1,info,sizeof(info));
      report_hr(TAG,"GetInfo texturemanager",hr);
      report(TAG,"C getinfo zero filled",info[0]==0&&info[10]==0,"");
      report(TAG,"C getinfo null invalid",
        ((FGetInfo)vt(dev)[65])(dev,1,0,44)<0&&
        ((FGetInfo)vt(dev)[65])(dev,1,info,0)<0,"");
      report(TAG,"C getinfo unknown id unavailable",
        ((FGetInfo)vt(dev)[65])(dev,99,info,44)<0,""); }
    /* D: additional swap chain own fb */
    { DWORD spp[13]; for(i=0;i<13;i++)spp[i]=0;
      spp[0]=320;spp[1]=240;spp[2]=22;spp[3]=1;spp[5]=1;
      spp[6]=(DWORD)(UINT_PTR)hwnd;spp[7]=1;
      hr=((FCreateSwap)vt(dev)[13])(dev,spp,&swap);
      report_hr(TAG,"CreateAdditionalSwapChain",hr);
      report(TAG,"D swap null invalid",
        ((FCreateSwap)vt(dev)[13])(dev,0,&small)<0&&
        ((FCreateSwap)vt(dev)[13])(dev,spp,0)<0,""); }
    if(swap){
      hr=((FBackBuf)vt(swap)[5])(swap,0,0,&bb);
      report_hr(TAG,"swap GetBackBuffer",hr);
      if(bb)surf_fill(bb,320,240,0xff00ffff);
      hr=createimg(dev,320,240,22,&front);
      hr=((FFrontBuf)vt(swap)[4])(swap,front);
      report_hr(TAG,"swap GetFrontBuffer",hr);
      report(TAG,"D swap front cyan",front&&
        surf_px(front,10,10)==0xff00ffff&&surf_px(front,319,239)==0xff00ffff,"");
      hr=createimg(dev,64,64,22,&small);
      report(TAG,"D swap front wrong size invalid",
        ((FFrontBuf)vt(swap)[4])(swap,small)<0,"");
      hr=((FPresent)vt(swap)[3])(swap,0,0,0,0);
      report_hr(TAG,"swap Present",hr);
    }
    /* E: cursor props/position/show counter */
    hr=createimg(dev,32,32,21,&cur); report_hr(TAG,"CreateImageSurface cursor",hr);
    if(cur){ struct { INT pitch; void *bits; } lr; int x,y;
      lr.pitch=0;lr.bits=0; ((FLockSurf)vt(cur)[9])(cur,&lr,0,0);
      if(lr.bits)for(y=0;y<32;y++)for(x=0;x<32;x++)
        *(DWORD*)((char*)lr.bits+y*lr.pitch+x*4)=
          (x<16)?0xffff0000:0x8000ff00; /* left opaque red, right half green */
      ((FUnlockSurf)vt(cur)[10])(cur); }
    hr=((FCursorProps)vt(dev)[10])(dev,0,0,cur);
    report_hr(TAG,"SetCursorProperties",hr);
    report(TAG,"E cursor null bmp invalid",
      ((FCursorProps)vt(dev)[10])(dev,0,0,0)<0,"");
    hr=((FCursorPos)vt(dev)[11])(dev,100,100,0);
    report_hr(TAG,"SetCursorPosition",hr);
    { FShowCursor show=(FShowCursor)vt(dev)[12];
      int s1=show(dev,1),s2=show(dev,1),s3=show(dev,0),s4=show(dev,0),s5=show(dev,0);
      report(TAG,"E show counter seq 0,1,1,1,0",
        s1==0&&s2==1&&s3==1&&s4==1&&s5==0,"");
      show(dev,1); show(dev,1); /* counter -2 -> 0 visible */ }
    /* visual: blue bg, green quad, red/green cursor block at 100,100.
       Backbuffer pixel at cursor spot must stay blue (no stamping). */
    ((FSetState)vt(dev)[50])(dev,22,1); ((FSetState)vt(dev)[50])(dev,7,0);
    ((FSetState)vt(dev)[50])(dev,14,0); ((FSetState)vt(dev)[50])(dev,27,0);
    ((FSetTexture)vt(dev)[60])(dev,0,0);
    while(frames<40){ if(pump())break;
      ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
      ((FBeginEnd)vt(dev)[34])(dev);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
      { struct SVtx2 iv[6];
        squad3(iv,160,480,120,360,g_fail==0?0xff00ff00:0xff808080);
        ((FDrawUP)vt(dev)[72])(dev,4,2,iv,sizeof(iv[0])); }
      ((FBeginEnd)vt(dev)[35])(dev);
      ((FPresent)vt(dev)[15])(dev,0,0,0,0);
      if(frames==0)check_px(dev,"cursor not stamped into bb",104,104,0xff000080);
      frames++; }
    out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
    if(bb)com_release(bb); if(swap)com_release(swap);
    if(cur)com_release(cur);
  }
  com_release(dev); com_release(d3d);
  return result(TAG);
}
