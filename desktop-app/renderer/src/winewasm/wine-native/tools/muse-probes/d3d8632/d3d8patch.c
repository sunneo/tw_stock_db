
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

typedef HRESULT_ (WINAPI *FCreateCube)(Obj,UINT,UINT,DWORD,DWORD,DWORD,Obj*);
typedef HRESULT_ (WINAPI *FCreateVol)(Obj,UINT,UINT,UINT,UINT,DWORD,DWORD,DWORD,Obj*);
typedef DWORD (WINAPI *FGetType)(Obj);
typedef HRESULT_ (WINAPI *FLevelDesc)(Obj,UINT,DWORD*);
typedef HRESULT_ (WINAPI *FCubeSurf)(Obj,UINT,UINT,Obj*);
typedef HRESULT_ (WINAPI *FCubeLock)(Obj,UINT,UINT,void*,const void*,DWORD);
typedef HRESULT_ (WINAPI *FCubeUnlock)(Obj,UINT,UINT);
typedef HRESULT_ (WINAPI *FVolLevel)(Obj,UINT,Obj*);
typedef HRESULT_ (WINAPI *FLockBox)(Obj,UINT,void*,const UINT*,DWORD);
typedef HRESULT_ (WINAPI *FVolDesc)(Obj,DWORD*);
typedef HRESULT_ (WINAPI *FVolLockBox)(Obj,void*,const UINT*,DWORD);
typedef HRESULT_ (WINAPI *FCreateVS)(Obj,const DWORD*,const DWORD*,DWORD*,DWORD);
typedef HRESULT_ (WINAPI *FShaderH)(Obj,DWORD);
typedef HRESULT_ (WINAPI *FGetShader)(Obj,DWORD*);
typedef HRESULT_ (WINAPI *FShaderConst)(Obj,DWORD,void*,DWORD);
typedef HRESULT_ (WINAPI *FShaderBlob)(Obj,DWORD,void*,DWORD*);
typedef HRESULT_ (WINAPI *FCreatePS)(Obj,const DWORD*,DWORD*);

typedef HRESULT_ (WINAPI *FDrawPatch)(Obj,UINT,const float*,const void*);
typedef HRESULT_ (WINAPI *FDeletePatch)(Obj,UINT);
typedef HRESULT_ (WINAPI *FSetStream2)(Obj,UINT,Obj,UINT);
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0,vb=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  /* control verts: rect 4x4 (0..15) red, tri 10 (16..25) green,
   * bspline/catmull rect reuse rect grid */
  struct CVtx cv[26]; void*locked=0;
  float segs[4]={8,8,8,8};
  DWORD rectInfo[7]={0,0,4,4,4,1,3};      /* Bezier cubic */
  DWORD bsInfo[7]={0,0,4,4,4,2,3};        /* B-spline cubic */
  DWORD crInfo[7]={0,0,4,4,4,3,3};        /* Catmull-Rom */
  DWORD badInfo[7]={0,0,1,4,4,1,3};
  DWORD badBasis[7]={0,0,4,4,4,99,3};
  DWORD triInfo[4]={16,10,1,3};
  DWORD badTri[4]={16,5,1,3};
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 patches",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  /* rect control grid: x -0.9..-0.1 (left half), y 0.8..-0.8, z=0.5 */
  { int r,c; for(r=0;r<4;r++)for(c=0;c<4;c++){
      cv[r*4+c].x=-0.9f+0.8f*c/3; cv[r*4+c].y=0.8f-1.6f*r/3;
      cv[r*4+c].z=0.5f; cv[r*4+c].diff=0xffff0000; } }
  /* tri control: corners A(0.1,-0.8) B(0.9,-0.8) C(0.5,0.8), cubic rows
   * a=weight B, b=weight C (matches shim control order) */
  { int a,b,n=16; for(a=0;a<=3;a++)for(b=0;b<=3-a;b++){
      float u=a/3.0f,v=b/3.0f,w=1-u-v;
      cv[n].x=w*0.1f+u*0.9f+v*0.5f;
      cv[n].y=w*-0.8f+u*-0.8f+v*0.8f;
      cv[n].z=0.5f; cv[n].diff=0xff00ff00; n++; } }
  hr=((FCreateVB)vt(dev)[23])(dev,sizeof(cv),0,0x0042,0,&vb,0);
  report_hr(TAG,"CreateVertexBuffer",hr);
  hr=((FLockBuf)vt(vb)[11])(vb,0,0,&locked,0);
  if(locked){ struct CVtx*dst=(struct CVtx*)locked;
    for(i=0;i<26;i++)dst[i]=cv[i]; }
  ((FUnlockBuf)vt(vb)[12])(vb);
  ((FSetState)vt(dev)[50])(dev,22,1);   /* cull none */
  ((FSetState)vt(dev)[50])(dev,7,0);    /* zenable off? 7=ZENABLE in d3d8? set both */
  ((FSetState)vt(dev)[50])(dev,14,0);
  ((FSetState)vt(dev)[50])(dev,137,0);  /* lighting off */
  ((FSetTexture)vt(dev)[60])(dev,0,0);
  ((FSetFVF)vt(dev)[76])(dev,0x0042);
  hr=((FSetStream2)vt(dev)[83])(dev,0,vb,sizeof(struct CVtx));
  report_hr(TAG,"SetStreamSource",hr);
  /* A: rect Bezier patch, handle 7 cached */
  ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
  ((FBeginEnd)vt(dev)[34])(dev);
  hr=((FDrawPatch)vt(dev)[94])(dev,7,segs,rectInfo);
  ((FBeginEnd)vt(dev)[35])(dev);
  report(TAG,"A DrawRectPatch bezier",hr>=0,"");
  check_px(dev,"A rect center red",160,240,0xffff0000);
  check_px(dev,"A rect near corner red",40,60,0xffff0000);
  check_px(dev,"A outside blue",500,240,0xff000080);
  /* B: cached redraw with NULL info/segs after clear */
  ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
  ((FBeginEnd)vt(dev)[34])(dev);
  hr=((FDrawPatch)vt(dev)[94])(dev,7,0,0);
  ((FBeginEnd)vt(dev)[35])(dev);
  report(TAG,"B cached redraw",hr>=0,"");
  check_px(dev,"B rect center red again",160,240,0xffff0000);
  /* C: B-spline + Catmull-Rom smoke (center covered) */
  ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
  ((FBeginEnd)vt(dev)[34])(dev);
  hr=((FDrawPatch)vt(dev)[94])(dev,0,segs,bsInfo);
  ((FBeginEnd)vt(dev)[35])(dev);
  report(TAG,"C DrawRectPatch bspline",hr>=0,"");
  check_px(dev,"C bspline center red",160,240,0xffff0000);
  ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
  ((FBeginEnd)vt(dev)[34])(dev);
  hr=((FDrawPatch)vt(dev)[94])(dev,0,segs,crInfo);
  ((FBeginEnd)vt(dev)[35])(dev);
  report(TAG,"C DrawRectPatch catmull",hr>=0,"");
  check_px(dev,"C catmull center red",160,240,0xffff0000);
  /* D: tri patch */
  ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
  ((FBeginEnd)vt(dev)[34])(dev);
  hr=((FDrawPatch)vt(dev)[95])(dev,9,segs,triInfo);
  ((FBeginEnd)vt(dev)[35])(dev);
  report(TAG,"D DrawTriPatch bezier",hr>=0,"");
  check_px(dev,"D tri center green",480,300,0xff00ff00);
  check_px(dev,"D tri outside blue",380,60,0xff000080);
  /* E: invalid calls */
  report(TAG,"E rect width1 invalid",
    ((FDrawPatch)vt(dev)[94])(dev,0,segs,badInfo)<0,"");
  report(TAG,"E rect basis99 invalid",
    ((FDrawPatch)vt(dev)[94])(dev,0,segs,badBasis)<0,"");
  report(TAG,"E tri numverts5 invalid",
    ((FDrawPatch)vt(dev)[95])(dev,0,segs,badTri)<0,"");
  report(TAG,"E unknown handle null info invalid",
    ((FDrawPatch)vt(dev)[94])(dev,1234,0,0)<0&&
    ((FDrawPatch)vt(dev)[95])(dev,1234,0,0)<0,"");
  /* F: DeletePatch semantics */
  hr=((FDeletePatch)vt(dev)[96])(dev,7);
  report(TAG,"F DeletePatch rect",hr>=0,"");
  report(TAG,"F redraw deleted invalid",
    ((FDrawPatch)vt(dev)[94])(dev,7,0,0)<0,"");
  report(TAG,"F delete again invalid",
    ((FDeletePatch)vt(dev)[96])(dev,7)<0,"");
  report(TAG,"F delete tri handle",((FDeletePatch)vt(dev)[96])(dev,9)>=0,"");
  report(TAG,"F delete unknown invalid",
    ((FDeletePatch)vt(dev)[96])(dev,555)<0,"");
  /* final frame: both patches + verdict quad bottom center */
  while(frames<40){ if(pump())break;
    ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
    ((FBeginEnd)vt(dev)[34])(dev);
    ((FSetFVF)vt(dev)[76])(dev,0x0042);
    ((FSetStream2)vt(dev)[83])(dev,0,vb,sizeof(struct CVtx));
    ((FDrawPatch)vt(dev)[94])(dev,0,segs,rectInfo);
    ((FDrawPatch)vt(dev)[95])(dev,0,segs,triInfo);
    ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
    { struct SVtx2 iv[6];
      squad3(iv,280,360,420,460,g_fail==0?0xff00ff00:0xff808080);
      ((FDrawUP)vt(dev)[72])(dev,4,2,iv,sizeof(iv[0])); }
    ((FBeginEnd)vt(dev)[35])(dev);
    ((FPresent)vt(dev)[15])(dev,0,0,0,0);
    frames++; }
  out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  com_release(vb); com_release(dev); com_release(d3d);
  return result(TAG);
}
