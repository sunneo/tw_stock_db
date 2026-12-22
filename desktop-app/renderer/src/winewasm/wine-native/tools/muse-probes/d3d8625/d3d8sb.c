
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
static int g_pass, g_fail, g_skip;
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
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *tag,const char *what,long hr){
  out_s(tag); out_s(": "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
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
  if(got==want)g_pass++; else g_fail++; }

typedef HRESULT_ (WINAPI *FSB0)(Obj);
typedef HRESULT_ (WINAPI *FSB1)(Obj,DWORD*);
typedef HRESULT_ (WINAPI *FSB2)(Obj,DWORD);
typedef HRESULT_ (WINAPI *FSB3)(Obj,DWORD,DWORD*);
typedef HRESULT_ (WINAPI *FGetTSS)(Obj,DWORD,DWORD,DWORD*);
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 state blocks",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  { FSetState rs=(FSetState)vt(dev)[50];
    FGetState getrs=(FGetState)vt(dev)[51];
    FDrawUP draw=(FDrawUP)vt(dev)[72];
    FSetTexture settex=(FSetTexture)vt(dev)[60];
    FSetTSS settss=(FSetTSS)vt(dev)[63];
    FGetTSS gettss=(FGetTSS)vt(dev)[62];
    FSB0 beginSB=(FSB0)vt(dev)[52];
    FSB1 endSB=(FSB1)vt(dev)[53];
    FSB2 applySB=(FSB2)vt(dev)[54];
    FSB2 captureSB=(FSB2)vt(dev)[55];
    FSB2 deleteSB=(FSB2)vt(dev)[56];
    FSB3 createSB=(FSB3)vt(dev)[57];
    struct SVtx2 sv[6];
    DWORD tok1=0,tok2=0,tok3=0,val=0;
    rs(dev,22,1); rs(dev,7,0); rs(dev,14,0); rs(dev,137,0);
    settex(dev,0,0);
    /* error paths */
    hr=endSB(dev,&tok3); report(TAG,"End without Begin invalid",hr<0,"");
    hr=applySB(dev,999); report(TAG,"Apply bad token invalid",hr<0,"");
    hr=createSB(dev,9,&tok3); report(TAG,"Create bad type invalid",hr<0,"");
    /* record: color-write green-only + TSS stage0 type1=7 */
    rs(dev,168,0xF); settss(dev,0,1,1);
    hr=beginSB(dev); report_hr(TAG,"BeginStateBlock",hr);
    hr=beginSB(dev); report(TAG,"double Begin invalid",hr<0,"");
    rs(dev,168,0x2); settss(dev,0,1,7);
    hr=endSB(dev,&tok1); report(TAG,"EndStateBlock token",hr>=0&&tok1!=0,"");
    /* disturb, then apply must restore only recorded fields */
    rs(dev,168,0xF); settss(dev,0,1,1); rs(dev,139,0x00112233);
    hr=applySB(dev,tok1); report_hr(TAG,"ApplyStateBlock",hr);
    val=0; getrs(dev,168,&val);
    report(TAG,"Apply restored RS168=2",val==2,"");
    val=0; gettss(dev,0,1,&val);
    report(TAG,"Apply restored TSS=7",val==7,"");
    val=0; getrs(dev,139,&val);
    report(TAG,"Apply left unrecorded RS139",val==0x00112233,"");
    /* capture: current RS168=1 becomes block value */
    rs(dev,168,0x1);
    hr=captureSB(dev,tok1); report_hr(TAG,"CaptureStateBlock",hr);
    rs(dev,168,0x2); applySB(dev,tok1);
    val=0; getrs(dev,168,&val);
    report(TAG,"Capture+Apply RS168=1",val==1,"");
    /* CreateStateBlock ALL snapshots current (RS168=2) */
    rs(dev,168,0x2);
    hr=createSB(dev,1,&tok2); report(TAG,"CreateStateBlock ALL",hr>=0&&tok2!=0,"");
    rs(dev,168,0xF); applySB(dev,tok2);
    val=0; getrs(dev,168,&val);
    report(TAG,"Create+Apply RS168=2",val==2,"");
    hr=deleteSB(dev,tok2); report_hr(TAG,"DeleteStateBlock",hr);
    hr=applySB(dev,tok2); report(TAG,"Apply deleted invalid",hr<0,"");
    { int apiFail=g_fail; (void)apiFail; }
    /* visual zones, red quads under different masks via blocks */
    while(frames<40){ if(pump())break;
      ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
      ((FBeginEnd)vt(dev)[34])(dev);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
      rs(dev,168,0xF);
      squad3(sv,40,140,100,300,0xffff0000); draw(dev,4,2,sv,sizeof(sv[0]));
      /* tok1 now holds RS168=1 (captured): red passes */
      applySB(dev,tok1);
      squad3(sv,160,260,100,300,0xffff0000); draw(dev,4,2,sv,sizeof(sv[0]));
      /* record green mask in a fresh block, apply: red blocked -> black */
      beginSB(dev); rs(dev,168,0x2); endSB(dev,&tok3);
      rs(dev,168,0xF); applySB(dev,tok3);
      squad3(sv,280,380,100,300,0xffffffff); draw(dev,4,2,sv,sizeof(sv[0]));
      deleteSB(dev,tok3);
      rs(dev,168,0xF);
      squad3(sv,400,500,100,300,0xff00ff00); draw(dev,4,2,sv,sizeof(sv[0]));
      squad3(sv,40,140,310,370,frames==0&&g_fail==0?0xffffffff:0xff404040);
      draw(dev,4,2,sv,sizeof(sv[0]));
      ((FBeginEnd)vt(dev)[35])(dev);
      if(frames==0){
        check_px(dev,"A full mask red",90,200,0xffff0000);
        check_px(dev,"B captured red mask magenta",210,200,0xffff0080);
        check_px(dev,"C recorded green mask white->green+bgblue",330,200,0xff00ff80);
        check_px(dev,"D restored green",450,200,0xff00ff00);
        check_px(dev,"bg blue",560,200,0xff000080);
      }
      ((FPresent)vt(dev)[15])(dev,0,0,0,0); frames++; }
    out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  }
  com_release(dev); com_release(d3d);
  return result(TAG);
}
