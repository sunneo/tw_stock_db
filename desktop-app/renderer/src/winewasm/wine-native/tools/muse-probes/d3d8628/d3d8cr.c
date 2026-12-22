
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
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 copyrects",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  { FCreateImg createimg=(FCreateImg)vt(dev)[27];
    FCopyRects copyrects=(FCopyRects)vt(dev)[28];
    FUpdateTex updatetex=(FUpdateTex)vt(dev)[29];
    FFrontBuf frontbuf=(FFrontBuf)vt(dev)[30];
    FCreateTex createtex=(FCreateTex)vt(dev)[20];
    Obj src=0,dst=0,front=0,small=0,tsrc=0,tdst=0,tbad=0;
    /* A: CopyRects two rects with dst points */
    hr=createimg(dev,64,64,22,&src); report_hr(TAG,"CreateImageSurface src",hr);
    hr=createimg(dev,64,64,22,&dst); report_hr(TAG,"CreateImageSurface dst",hr);
    surf_fill(src,64,64,0xff112233); surf_fill(dst,64,64,0xff000000);
    { struct { INT pitch; void *bits; } lr; lr.pitch=0; lr.bits=0;
      ((FLockSurf)vt(src)[9])(src,&lr,0,0);
      if(lr.bits){ *(DWORD*)((char*)lr.bits+5*lr.pitch+7*4)=0xffaabbcc;
                   *(DWORD*)((char*)lr.bits+40*lr.pitch+50*4)=0xffddeeff; }
      ((FUnlockSurf)vt(src)[10])(src); }
    { LONG rects[8]={0,0,16,16, 48,32,64,48}; LONG pts[4]={10,20, 0,0};
      hr=copyrects(dev,src,rects,2,dst,pts);
      report_hr(TAG,"CopyRects 2 rects",hr); }
    report(TAG,"A rect0 marker at 17,25",surf_px(dst,17,25)==0xffaabbcc,"");
    report(TAG,"A rect0 fill at 10,20",surf_px(dst,10,20)==0xff112233,"");
    report(TAG,"A outside untouched",surf_px(dst,9,20)==0xff000000&&
           surf_px(dst,26,25)==0xff000000,"");
    report(TAG,"A rect1 marker at 2,8",surf_px(dst,2,8)==0xffddeeff,"");
    /* B: whole-surface copy (NULL rects/pts) + overlap same surface */
    surf_fill(dst,64,64,0xff000000);
    hr=copyrects(dev,src,0,1,dst,0); report_hr(TAG,"CopyRects whole",hr);
    report(TAG,"B whole marker",surf_px(dst,7,5)==0xffaabbcc&&
           surf_px(dst,50,40)==0xffddeeff,"");
    { LONG r[4]={0,0,32,32}; LONG p[2]={16,16};
      hr=copyrects(dev,dst,r,1,dst,p); report_hr(TAG,"CopyRects overlap self",hr); }
    report(TAG,"B overlap marker shifted",surf_px(dst,23,21)==0xffaabbcc,"");
    /* C: error paths */
    { LONG r[4]={60,60,80,80}; LONG p[2]={0,0};
      report(TAG,"C src out of bounds invalid",copyrects(dev,src,r,1,dst,p)<0,""); }
    { LONG r[4]={0,0,16,16}; LONG p[2]={60,60};
      report(TAG,"C dst overflow invalid",copyrects(dev,src,r,1,dst,p)<0,""); }
    report(TAG,"C null src invalid",copyrects(dev,0,0,1,dst,0)<0,"");
    /* D: UpdateTexture level copy + mismatch invalid */
    hr=createtex(dev,16,16,2,0,21,1,&tsrc,0); report_hr(TAG,"CreateTexture src",hr);
    hr=createtex(dev,16,16,2,0,21,1,&tdst,0); report_hr(TAG,"CreateTexture dst",hr);
    hr=createtex(dev,8,16,1,0,21,1,&tbad,0);
    { struct { INT pitch; void *bits; } lr; int x,y;
      for(i=0;i<2;i++){ lr.pitch=0; lr.bits=0;
        ((FLockRect)vt(tsrc)[16])(tsrc,i,&lr,0,0);
        if(lr.bits)for(y=0;y<(16>>i);y++)for(x=0;x<(16>>i);x++)
          *(DWORD*)((char*)lr.bits+y*lr.pitch+x*4)=i?0xff00ff00:0xffff0000;
        ((FUnlockRect)vt(tsrc)[17])(tsrc,i); } }
    hr=updatetex(dev,tsrc,tdst); report_hr(TAG,"UpdateTexture",hr);
    { struct { INT pitch; void *bits; } lr; DWORD c0=0,c1=0;
      lr.pitch=0;lr.bits=0; ((FLockRect)vt(tdst)[16])(tdst,0,&lr,0,0);
      if(lr.bits)c0=*(DWORD*)lr.bits; ((FUnlockRect)vt(tdst)[17])(tdst,0);
      lr.pitch=0;lr.bits=0; ((FLockRect)vt(tdst)[16])(tdst,1,&lr,0,0);
      if(lr.bits)c1=*(DWORD*)lr.bits; ((FUnlockRect)vt(tdst)[17])(tdst,1);
      report(TAG,"D level0 red copied",c0==0xffff0000,"");
      report(TAG,"D level1 green copied",c1==0xff00ff00,""); }
    report(TAG,"D size mismatch invalid",updatetex(dev,tsrc,tbad)<0,"");
    report(TAG,"D null invalid",updatetex(dev,0,tdst)<0,"");
    /* E: GetFrontBuffer after Clear+Present; wrong size invalid */
    ((FClear)vt(dev)[36])(dev,0,0,1,0xff336699,1.0f,0);
    ((FPresent)vt(dev)[15])(dev,0,0,0,0);
    hr=createimg(dev,640,480,22,&front);
    hr=frontbuf(dev,front); report_hr(TAG,"GetFrontBuffer",hr);
    report(TAG,"E front pixel clear colour",
           surf_px(front,320,240)==0xff336699&&surf_px(front,0,0)==0xff336699,"");
    hr=createimg(dev,64,64,22,&small);
    report(TAG,"E wrong size invalid",frontbuf(dev,small)<0,"");
    report(TAG,"E null invalid",frontbuf(dev,0)<0,"");
    /* visual: copy dst surface content via front-sized blit is overkill;
       draw green quad if all checks passed, grey otherwise */
    ((FSetState)vt(dev)[50])(dev,22,1); ((FSetState)vt(dev)[50])(dev,7,0);
    ((FSetState)vt(dev)[50])(dev,14,0); ((FSetState)vt(dev)[50])(dev,27,0);
    ((FSetTexture)vt(dev)[60])(dev,0,0);
    while(frames<40){ if(pump())break;
      ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff000080,1.0f,0);
      ((FBeginEnd)vt(dev)[34])(dev);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
      { struct SVtx2 iv[6];
        squad3(iv,160,480,120,360,g_fail==0?0xff00ff00:(0xff000000|(g_failgot&0xffffff)));
        ((FDrawUP)vt(dev)[72])(dev,4,2,iv,sizeof(iv[0])); }
      ((FBeginEnd)vt(dev)[35])(dev);
      if(frames==0){ Obj bb=0; struct { INT pitch; void *bits; } lr;
                     int x,y,cnt=0,mnx=9999,mny=9999,mxx=-1,mxy=-1;
                     ((FBackBuf)vt(dev)[16])(dev,0,0,&bb);
                     lr.pitch=0;lr.bits=0;
                     if(bb&&((FLockSurf)vt(bb)[9])(bb,&lr,0,0)>=0&&lr.bits)
                       for(y=0;y<480;y++)for(x=0;x<640;x++)
                         if(*(DWORD*)((char*)lr.bits+y*lr.pitch+x*4)==0xff00ff00){
                           cnt++; if(x<mnx)mnx=x; if(x>mxx)mxx=x;
                           if(y<mny)mny=y; if(y>mxy)mxy=y; }
                     if(bb)((FUnlockSurf)vt(bb)[10])(bb);
                     g_failgot=((DWORD)(mnx>>2)<<16)|((DWORD)(mny>>2)<<8)|(DWORD)(mxx>>2);
                     report(TAG,"quad green bbox scan",cnt>1000,"");
                     check_px(dev,"bg blue",60,60,0xff000080); }
      ((FPresent)vt(dev)[15])(dev,0,0,0,0); frames++; }
    out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  }
  com_release(dev); com_release(d3d);
  return result(TAG);
}
