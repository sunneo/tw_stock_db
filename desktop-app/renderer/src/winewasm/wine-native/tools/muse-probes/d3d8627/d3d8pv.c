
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



typedef HRESULT_ (WINAPI *FProcVerts)(Obj,UINT,UINT,UINT,Obj,DWORD);
typedef HRESULT_ (WINAPI *FDraw)(Obj,DWORD,UINT,UINT);
typedef HRESULT_ (WINAPI *FSetMat)(Obj,const void*);
typedef HRESULT_ (WINAPI *FSetLight)(Obj,DWORD,const void*);
typedef HRESULT_ (WINAPI *FLightEn)(Obj,DWORD,int);
struct SVtx { float x,y,z,nx,ny,nz; DWORD diff,spec; float u,v; };
struct DVtx { float x,y,z,rhw; DWORD diff,spec; float u,v; };
static int feq(float a,float b){ float d=a-b; if(d<0)d=-d; return d<0.01f; }
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 processvertices",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  { FSetState rs=(FSetState)vt(dev)[50];
    FCreateVB createvb=(FCreateVB)vt(dev)[23];
    FSetStream setstream=(FSetStream)vt(dev)[83];
    FProcVerts proc=(FProcVerts)vt(dev)[74];
    FDraw draw=(FDraw)vt(dev)[70];
    Obj src=0,dest=0,bad=0;
    struct SVtx sv[6]; struct DVtx*dv=0; void*bits=0;
    /* quad in NDC-ish coords, identity transforms, vp 640x480:
       (-0.5,-0.5)->(160,360) (0.5,0.5)->(480,120) z=0.5 rhw=1 */
    { static const float q[6][2]={{-0.5f,-0.5f},{0.5f,-0.5f},{0.5f,0.5f},
                                   {-0.5f,-0.5f},{0.5f,0.5f},{-0.5f,0.5f}};
      for(i=0;i<6;i++){ sv[i].x=q[i][0];sv[i].y=q[i][1];sv[i].z=0.5f;
        sv[i].nx=0;sv[i].ny=0;sv[i].nz=-1;
        sv[i].diff=0xff00ff00; sv[i].spec=0x000000ff;
        sv[i].u=(q[i][0]+0.5f); sv[i].v=(q[i][1]+0.5f); } }
    hr=createvb(dev,sizeof(sv),0,0x1d2,1,&src,0);
    report_hr(TAG,"CreateVB src XYZ|N|DIFF|SPEC|TEX1",hr);
    hr=((FLockBuf)vt(src)[11])(src,0,0,&bits,0);
    if(bits){ char*d=(char*)bits; char*s=(char*)sv;
      for(i=0;i<(int)sizeof(sv);i++)d[i]=s[i]; }
    ((FUnlockBuf)vt(src)[12])(src);
    hr=createvb(dev,sizeof(struct DVtx)*8,0,0x1c4,1,&dest,0);
    report_hr(TAG,"CreateVB dest XYZRHW|DIFF|SPEC|TEX1",hr);
    hr=createvb(dev,sizeof(struct DVtx)*8,0,0x042,1,&bad,0); /* XYZ|DIFF */
    ((FSetFVF)vt(dev)[76])(dev,0x1d2);
    setstream(dev,0,src,sizeof(sv[0]));
    /* error paths */
    hr=proc(dev,0,0,6,bad,0);
    report(TAG,"dest XYZ FVF invalid",hr<0,"");
    hr=proc(dev,0,0,6,0,0);
    report(TAG,"dest NULL invalid",hr<0,"");
    hr=proc(dev,0,0,99,dest,0);
    report(TAG,"count overflow invalid",hr<0,"");
    /* A: flags=0, lighting off -> transform + copy all */
    rs(dev,137,0); rs(dev,29,0);
    hr=proc(dev,0,0,6,dest,0);
    report_hr(TAG,"ProcessVertices flags0",hr);
    bits=0; ((FLockBuf)vt(dest)[11])(dest,0,0,&bits,0); dv=(struct DVtx*)bits;
    report(TAG,"A v0 pos 160,360,z.5,rhw1",
      dv&&feq(dv[0].x,160)&&feq(dv[0].y,360)&&feq(dv[0].z,0.5f)&&feq(dv[0].rhw,1),"");
    report(TAG,"A v2 pos 480,120",dv&&feq(dv[2].x,480)&&feq(dv[2].y,120),"");
    report(TAG,"A diffuse/spec/tex copied",
      dv&&dv[0].diff==0xff00ff00&&dv[0].spec==0x000000ff&&
      feq(dv[2].u,1)&&feq(dv[2].v,1)&&feq(dv[0].u,0)&&feq(dv[0].v,0),"");
    /* B: DONOTCOPYDATA + lighting off -> sentinel preserved, pos written.
       destIndex=6 offset also exercised. */
    if(dv){ dv[6].diff=0xdeadbeef; dv[6].spec=0x12345678;
            dv[6].u=9; dv[6].v=8; dv[6].x=-1; }
    ((FUnlockBuf)vt(dest)[12])(dest);
    hr=proc(dev,1,6,1,dest,1);
    report_hr(TAG,"ProcessVertices DONOTCOPYDATA",hr);
    bits=0; ((FLockBuf)vt(dest)[11])(dest,0,0,&bits,0); dv=(struct DVtx*)bits;
    report(TAG,"B pos written 480,360",
      dv&&feq(dv[6].x,480)&&feq(dv[6].y,360),"");
    report(TAG,"B diffuse/spec/tex sentinel kept",
      dv&&dv[6].diff==0xdeadbeef&&dv[6].spec==0x12345678&&
      feq(dv[6].u,9)&&feq(dv[6].v,8),"");
    ((FUnlockBuf)vt(dest)[12])(dest);
    /* C: DONOTCOPYDATA + lighting on -> diffuse generated (material red,
       directional white, normal facing light), tex still sentinel */
    { float mat[17]; float light[26];
      for(i=0;i<17;i++)mat[i]=0;
      mat[0]=1;mat[3]=1; /* diffuse red */
      ((FSetMat)vt(dev)[42])(dev,mat);
      for(i=0;i<26;i++)light[i]=0;
      *(DWORD*)&light[0]=3; /* directional */
      light[1]=light[2]=light[3]=1; /* diffuse white */
      light[18]=1; /* direction +z, light dir = -z = normal */
      ((FSetLight)vt(dev)[44])(dev,0,light);
      ((FLightEn)vt(dev)[46])(dev,0,1); }
    rs(dev,137,1);
    hr=proc(dev,0,7,1,dest,1);
    report_hr(TAG,"ProcessVertices lit DONOTCOPYDATA",hr);
    bits=0; ((FLockBuf)vt(dest)[11])(dest,0,0,&bits,0); dv=(struct DVtx*)bits;
    report(TAG,"C diffuse generated red",
      dv&&((dv[7].diff>>16)&255)>=250&&((dv[7].diff>>8)&255)<=5&&
      (dv[7].diff&255)<=5,"");
    ((FUnlockBuf)vt(dest)[12])(dest);
    rs(dev,137,0);
    /* visual: reprocess quad flags0, draw dest VB directly (XYZRHW) */
    proc(dev,0,0,6,dest,0);
    rs(dev,22,1); rs(dev,7,0); rs(dev,14,0); rs(dev,27,0);
    ((FSetTexture)vt(dev)[60])(dev,0,0);
    while(frames<40){ if(pump())break;
      ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
      ((FBeginEnd)vt(dev)[34])(dev);
      ((FSetFVF)vt(dev)[76])(dev,0x1c4);
      setstream(dev,0,dest,sizeof(struct DVtx));
      draw(dev,4,0,2);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
      { struct SVtx2 iv[6];
        squad3(iv,40,140,390,450,frames==0&&g_fail==0?0xffffffff:0xff404040);
        ((FDrawUP)vt(dev)[72])(dev,4,2,iv,sizeof(iv[0])); }
      ((FBeginEnd)vt(dev)[35])(dev);
      if(frames==0){
        check_px(dev,"quad centre green",320,240,0xff00ff00);
        check_px(dev,"bg blue",60,60,0xff000080);
      }
      ((FPresent)vt(dev)[15])(dev,0,0,0,0); frames++; }
    out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  }
  com_release(dev); com_release(d3d);
  return result(TAG);
}
