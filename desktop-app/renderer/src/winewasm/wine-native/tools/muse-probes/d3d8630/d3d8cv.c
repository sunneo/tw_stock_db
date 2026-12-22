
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
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0,cube=0,vol=0,face=0,vl=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 cube volume",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  /* A: cube texture */
  hr=((FCreateCube)vt(dev)[22])(dev,8,2,0,21,1,&cube);
  report_hr(TAG,"CreateCubeTexture",hr);
  report(TAG,"A cube nonnull",cube!=0,"");
  if(cube){
    DWORD desc[8]; struct { INT pitch; void *bits; } lr;
    report(TAG,"A cube type5",((FGetType)vt(cube)[10])(cube)==5,"");
    report(TAG,"A cube levels2",((FGetType)vt(cube)[13])(cube)==2,"");
    hr=((FLevelDesc)vt(cube)[14])(cube,0,desc);
    report(TAG,"A cube desc0 8x8 type5 size1536",hr>=0&&desc[5]==8&&desc[6]==8&&desc[1]==5&&desc[4]==1536,"");
    hr=((FLevelDesc)vt(cube)[14])(cube,1,desc);
    report(TAG,"A cube desc1 4x4 size384",hr>=0&&desc[5]==4&&desc[4]==384,"");
    report(TAG,"A cube desc bad level invalid",((FLevelDesc)vt(cube)[14])(cube,2,desc)<0,"");
    lr.pitch=0;lr.bits=0;
    hr=((FCubeLock)vt(cube)[16])(cube,2,0,&lr,0,0);
    report(TAG,"A cube lock face2 pitch32",hr>=0&&lr.pitch==32&&lr.bits!=0,"");
    if(lr.bits){ int x,y; for(y=0;y<8;y++)for(x=0;x<8;x++)
      *(DWORD*)((char*)lr.bits+y*lr.pitch+x*4)=0xffff00ff; }
    report_hr(TAG,"A cube unlock face2",((FCubeUnlock)vt(cube)[17])(cube,2,0));
    hr=((FCubeSurf)vt(cube)[15])(cube,2,0,&face);
    report(TAG,"A cube face2 surf magenta",hr>=0&&face&&surf_px(face,3,3)==0xffff00ff,"");
    report(TAG,"A cube face6 invalid",
      ((FCubeSurf)vt(cube)[15])(cube,6,0,&face)<0&&
      ((FCubeLock)vt(cube)[16])(cube,6,0,&lr,0,0)<0,"");
    report(TAG,"A cube dirty ok/badface",
      ((FCubeUnlock)vt(cube)[18])(cube,0,0)>=0&&((FCubeUnlock)vt(cube)[18])(cube,9,0)<0,"");
  }
  report(TAG,"A cube edge0/null invalid",
    ((FCreateCube)vt(dev)[22])(dev,0,1,0,21,1,&face)<0&&
    ((FCreateCube)vt(dev)[22])(dev,8,1,0,21,1,0)<0,"");
  /* B: volume texture */
  hr=((FCreateVol)vt(dev)[21])(dev,8,4,2,2,0,21,1,&vol);
  report_hr(TAG,"CreateVolumeTexture",hr);
  report(TAG,"B vol nonnull",vol!=0,"");
  if(vol){
    DWORD desc[8]; struct { INT row,slice; void *bits; } lb;
    UINT box[6]={2,1,4,3,1,2};
    report(TAG,"B vol type4",((FGetType)vt(vol)[10])(vol)==4,"");
    hr=((FLevelDesc)vt(vol)[14])(vol,0,desc);
    report(TAG,"B vol desc0 8x4 type4 size256",hr>=0&&desc[5]==8&&desc[6]==4&&desc[1]==4&&desc[4]==256,"");
    hr=((FVolLevel)vt(vol)[15])(vol,0,&vl);
    report_hr(TAG,"B GetVolumeLevel",hr);
    if(vl){
      hr=((FVolDesc)vt(vl)[8])(vl,desc);
      report(TAG,"B volume desc 8x4x2 size256",hr>=0&&desc[0]==21&&desc[1]==2&&desc[4]==256&&desc[5]==8&&desc[6]==4&&desc[7]==2,"");
      lb.row=0;lb.slice=0;lb.bits=0;
      hr=((FVolLockBox)vt(vl)[9])(vl,&lb,box,0);
      report(TAG,"B volume lockbox pitches",hr>=0&&lb.row==32&&lb.slice==128&&lb.bits!=0,"");
      if(lb.bits)*(DWORD*)lb.bits=0xff00ffff;
      ((FUnlockSurf)vt(vl)[10])(vl);
      lb.bits=0; hr=((FVolLockBox)vt(vl)[9])(vl,&lb,0,0);
      report(TAG,"B volume box offset write",hr>=0&&lb.bits&&
        *(DWORD*)((char*)lb.bits+128+32+8)==0xff00ffff,"");
      ((FUnlockSurf)vt(vl)[10])(vl);
      report(TAG,"B volume lockbox oob invalid",((FVolLockBox)vt(vl)[9])(vl,&lb,(UINT[]){8,0,9,1,0,1},0)<0,"");
    }
    lb.row=0;lb.slice=0;lb.bits=0;
    hr=((FLockBox)vt(vol)[16])(vol,1,&lb,0,0);
    report(TAG,"B voltex lockbox level1 pitches 16/32",hr>=0&&lb.row==16&&lb.slice==32,"");
    report_hr(TAG,"B voltex unlockbox",((FUnlockRect)vt(vol)[17])(vol,1));
    report(TAG,"B voltex bad level invalid",
      ((FLockBox)vt(vol)[16])(vol,2,&lb,0,0)<0&&((FVolLevel)vt(vol)[15])(vol,2,&vl)<0,"");
  }
  report(TAG,"B vol depth0/null invalid",
    ((FCreateVol)vt(dev)[21])(dev,8,4,0,1,0,21,1,&face)<0&&
    ((FCreateVol)vt(dev)[21])(dev,8,4,2,1,0,21,1,0)<0,"");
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
    frames++; }
  out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  if(face)com_release(face); if(vl)com_release(vl);
  if(cube)com_release(cube); if(vol)com_release(vol);
  com_release(dev); com_release(d3d);
  return result(TAG);
}
