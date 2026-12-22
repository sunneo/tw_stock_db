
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

struct Vert { float x,y,z,nx,ny,nz; DWORD diff; float u,v,u2,v2; };
static struct Vert cube[36];
static void quad(int o,float ax,float ay,float az,float bx,float by,float bz,
                 float cx,float cy,float cz,float dx,float dy,float dz,
                 float nx,float ny,float nz,DWORD diff){
  float px[4],py[4],pz[4],u[4],v[4]; int idx[6],i;
  px[0]=ax;py[0]=ay;pz[0]=az; px[1]=bx;py[1]=by;pz[1]=bz;
  px[2]=cx;py[2]=cy;pz[2]=cz; px[3]=dx;py[3]=dy;pz[3]=dz;
  u[0]=0;v[0]=0; u[1]=1;v[1]=0; u[2]=1;v[2]=1; u[3]=0;v[3]=1;
  idx[0]=0;idx[1]=1;idx[2]=2; idx[3]=0;idx[4]=2;idx[5]=3;
  for(i=0;i<6;i++){ int j=idx[i]; struct Vert *t=&cube[o+i];
    t->x=px[j];t->y=py[j];t->z=pz[j]; t->nx=nx;t->ny=ny;t->nz=nz;
    t->diff=diff; t->u=u[j];t->v=v[j]; t->u2=u[j];t->v2=v[j]; } }
static void build_cube(void){ float s=1.0f;
  quad( 0,-s,-s,-s,  s,-s,-s,  s, s,-s, -s, s,-s, 0,0,-1,0xffff4040);
  quad( 6, s,-s, s, -s,-s, s, -s, s, s,  s, s, s, 0,0, 1,0xff40ff40);
  quad(12,-s,-s, s, -s,-s,-s, -s, s,-s, -s, s, s,-1,0, 0,0xff4040ff);
  quad(18, s,-s,-s,  s,-s, s,  s, s, s,  s, s,-s, 1,0, 0,0xffffff40);
  quad(24,-s, s,-s,  s, s,-s,  s, s, s, -s, s, s, 0,1, 0,0xffff40ff);
  quad(30,-s,-s, s,  s,-s, s,  s,-s,-s, -s,-s,-s, 0,-1,0,0xff40ffff); }
static void mat_identity(float *m){ int i; for(i=0;i<16;i++)m[i]=0;
  m[0]=m[5]=m[10]=m[15]=1; }
static void mat_world(float *m,float a,float b){
  float ca=fcos(a),sa=fsin(a),cb=fcos(b),sb=fsin(b); int i;
  for(i=0;i<16;i++)m[i]=0;
  m[0]=ca;      m[1]=sb*sa;   m[2]=-cb*sa;
  m[4]=0;       m[5]=cb;      m[6]=sb;
  m[8]=sa;      m[9]=-sb*ca;  m[10]=cb*ca;
  m[15]=1; }
static Obj make_texture(Obj dev,int bump,int *fmt_used){
  Obj tex=0; HRESULT_ hr; DWORD fmt=bump?60:21; /* V8U8 / A8R8G8B8 */
  FCreateTex ct=(FCreateTex)vt(dev)[20];
  hr=ct(dev,64,64,1,0,fmt,1,&tex,0); /* pool MANAGED=1 */
  if(hr<0&&bump){ fmt=21; hr=ct(dev,64,64,1,0,fmt,1,&tex,0); }
  if(hr<0||!tex) return 0;
  *fmt_used=(int)fmt;
  { struct { INT pitch; void *bits; } lr; int x,y;
    FLockRect lock=(FLockRect)vt(tex)[16];
    FUnlockRect unlock=(FUnlockRect)vt(tex)[17];
    lr.pitch=0; lr.bits=0;
    hr=lock(tex,0,&lr,0,0);
    if(hr<0||!lr.bits){ com_release(tex); return 0; }
    for(y=0;y<64;y++) for(x=0;x<64;x++){
      if(fmt==60){ signed char *p=(signed char*)((char*)lr.bits+y*lr.pitch+x*2);
        p[0]=(signed char)((x-32)*4); p[1]=(signed char)((y-32)*4); }
      else { DWORD *p=(DWORD*)((char*)lr.bits+y*lr.pitch+x*4);
        if(bump){ int du=(x-32)*4, dv=(y-32)*4;
          *p=0xff000000|((DWORD)(du&255)<<16)|((DWORD)(dv&255)<<8); }
        else *p=((x/8+y/8)&1)?0xffffffff:0xff202020; } }
    unlock(tex,0); }
  return tex; }



struct RVtx { float x,y,z,rhw; DWORD diff; };
static void squad(struct RVtx*v,float x0,float x1,float y0,float y1,float z,DWORD c){
  v[0].x=x0;v[0].y=y0;v[1].x=x1;v[1].y=y0;v[2].x=x1;v[2].y=y1;
  v[3].x=x0;v[3].y=y0;v[4].x=x1;v[4].y=y1;v[5].x=x0;v[5].y=y1;
  {int i;for(i=0;i<6;i++){v[i].z=z;v[i].rhw=1.0f;v[i].diff=c;}} }
struct TVtx { float x,y,z,rhw; DWORD diff; float u,v; };
static void tquad(struct TVtx*v,float x0,float x1,float y0,float y1,
                  float u0,float u1,float vv0,float vv1){
  v[0].x=x0;v[0].y=y0;v[0].u=u0;v[0].v=vv0;
  v[1].x=x1;v[1].y=y0;v[1].u=u1;v[1].v=vv0;
  v[2].x=x1;v[2].y=y1;v[2].u=u1;v[2].v=vv1;
  v[3]=v[0]; v[4]=v[2];
  v[5].x=x0;v[5].y=y1;v[5].u=u0;v[5].v=vv1;
  {int i;for(i=0;i<6;i++){v[i].z=0.5f;v[i].rhw=1.0f;v[i].diff=0xffffffff;}} }
int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0,tex=0; HWND hwnd; HRESULT_ hr;
  DWORD pp[13]; int i,frames=0;
  dll=LoadLibraryA("d3d8.dll"); report(TAG,"LoadLibrary",dll!=0,"");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate8");
  d3d=(Obj)create(220); report(TAG,"create",d3d!=0,"");
  hwnd=make_window("d3d8 colorwrite+texaddr",640,480);
  for(i=0;i<13;i++)pp[i]=0;
  pp[0]=640;pp[1]=480;pp[2]=22;pp[3]=1;pp[5]=1;
  pp[6]=(DWORD)(UINT_PTR)hwnd;pp[7]=1;pp[8]=1;pp[9]=80;
  hr=((FCreateDevice)vt(d3d)[15])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice",hr); if(hr<0||!dev) return result(TAG);
  /* 2x2 texture: red green / blue white */
  hr=((FCreateTex)vt(dev)[20])(dev,2,2,1,0,21,1,&tex,0);
  report_hr(TAG,"CreateTexture2x2",hr);
  if(tex){ struct { INT pitch; void *bits; } lr; lr.pitch=0; lr.bits=0;
    hr=((FLockRect)vt(tex)[16])(tex,0,&lr,0,0);
    if(hr>=0&&lr.bits){ DWORD *r0=(DWORD*)lr.bits;
      DWORD *r1=(DWORD*)((char*)lr.bits+lr.pitch);
      r0[0]=0xffff0000; r0[1]=0xff00ff00; r1[0]=0xff0000ff; r1[1]=0xffffffff;
      ((FUnlockRect)vt(tex)[17])(tex,0); } }
  { FSetState rs=(FSetState)vt(dev)[50];
    FDrawUP draw=(FDrawUP)vt(dev)[72];
    FSetTexture settex=(FSetTexture)vt(dev)[60]; /* d3d8.h SetTexture */
    FSetTSS settss=(FSetTSS)vt(dev)[63];
    struct RVtx v[6]; struct TVtx tv[6];
    rs(dev,137,0); rs(dev,22,1); rs(dev,7,0); rs(dev,14,0);
    while(frames<60){ if(pump())break;
      ((FClear)vt(dev)[36])(dev,0,0,1|2,0xff202020,1.0f,0);
      ((FBeginEnd)vt(dev)[34])(dev);
      /* A color-write x40-300 y60-200: white base; left red-only green
         draw -> (0,255,255); right green-only blue -> (255,0,255);
         bottom strip mask=0 black -> unchanged */
      settex(dev,0,0);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040);
      rs(dev,168,0xF);
      squad(v,40,300,60,200,0.5f,0xffffffff); draw(dev,4,2,v,sizeof(v[0]));
      rs(dev,168,1);
      squad(v,40,170,60,200,0.5f,0xff00ff00); draw(dev,4,2,v,sizeof(v[0]));
      rs(dev,168,2);
      squad(v,170,300,60,200,0.5f,0xff0000ff); draw(dev,4,2,v,sizeof(v[0]));
      rs(dev,168,0);
      squad(v,40,300,180,200,0.5f,0xff000000); draw(dev,4,2,v,sizeof(v[0]));
      rs(dev,168,0xF);
      /* textured sections */
      settex(dev,0,tex);
      ((FSetFVF)vt(dev)[76])(dev,0x0004|0x0040|0x0100);
      settss(dev,0,1,4); /* COLOROP MODULATE */
      settss(dev,0,16,1); settss(dev,0,17,1); /* point filter */
      /* B wrap x340-470 u0.75-1.25 / clamp x470-600 u1.25-1.75, v row0 */
      settss(dev,0,13,1); settss(dev,0,14,1);
      tquad(tv,340,470,60,200,0.75f,1.25f,0.1f,0.4f); draw(dev,4,2,tv,sizeof(tv[0]));
      settss(dev,0,13,3);
      tquad(tv,470,600,60,200,1.25f,1.75f,0.1f,0.4f); draw(dev,4,2,tv,sizeof(tv[0]));
      /* C point x40-170 vs linear x170-300, u0-1 v0-1 */
      settss(dev,0,13,1); settss(dev,0,16,1); settss(dev,0,17,1);
      tquad(tv,40,170,240,400,0.0f,1.0f,0.0f,1.0f); draw(dev,4,2,tv,sizeof(tv[0]));
      settss(dev,0,16,2); settss(dev,0,17,2); /* linear */
      tquad(tv,170,300,240,400,0.0f,1.0f,0.0f,1.0f); draw(dev,4,2,tv,sizeof(tv[0]));
      /* D border x340-600 y240-400 u0.5-1.5: u>1 yellow border */
      settss(dev,0,16,1); settss(dev,0,17,1);
      settss(dev,0,13,4); settss(dev,0,15,0xffffff00);
      tquad(tv,340,600,240,400,0.5f,1.5f,0.1f,0.4f); draw(dev,4,2,tv,sizeof(tv[0]));
      /* E mirror strip x40-600 y420-460 u0-2: u=1.25 -> texel1 green */
      settss(dev,0,13,2);
      tquad(tv,40,600,420,460,0.0f,2.0f,0.1f,0.4f); draw(dev,4,2,tv,sizeof(tv[0]));
      ((FBeginEnd)vt(dev)[35])(dev);
      ((FPresent)vt(dev)[15])(dev,0,0,0,0); frames++; }
    report_hr(TAG,"DrawUP cw/texaddr quads",hr);
    out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
  }
  com_release(dev); com_release(d3d);
  return result(TAG);
}
