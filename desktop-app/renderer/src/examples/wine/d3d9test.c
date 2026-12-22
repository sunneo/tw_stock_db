
/* d3d9 acceptance test: rotating textured cube with bump mapping.
 * Probes d3d9.dll dynamically; prints structured PASS/FAIL lines and,
 * when a device can be created, animates a spinning cube (checker
 * texture + bump-env-map stage) for about 8 seconds so a screenshot
 * can judge rotation, texture and bump. Degrades honestly: missing
 * texture/bump support falls back to a flat-colour cube and says so.
 * COM vtable slots verified against d3d9.h (DxWnd/mingw headers).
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

#define TAG "d3d9"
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
  FCreateTex ct=(FCreateTex)vt(dev)[23];
  hr=ct(dev,64,64,1,0,fmt,1,&tex,0); /* pool MANAGED=1 */
  if(hr<0&&bump){ fmt=21; hr=ct(dev,64,64,1,0,fmt,1,&tex,0); }
  if(hr<0||!tex) return 0;
  *fmt_used=(int)fmt;
  { struct { INT pitch; void *bits; } lr; int x,y;
    FLockRect lock=(FLockRect)vt(tex)[19] /* LockRect */;
    FUnlockRect unlock=(FUnlockRect)vt(tex)[20] /* UnlockRect */;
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

int main(void){
  HMODULE dll; FCreate create; Obj d3d=0,dev=0,tex=0,bumptex=0;
  HWND hwnd; HRESULT_ hr; DWORD pp[14]; int i,frames=0,fmt=0,bfmt=0;
  dll=LoadLibraryA("d3d9.dll");
  report(TAG,"LoadLibrary d3d9.dll",dll!=0,dll?"":"dll missing (not implemented yet?)");
  if(!dll) return result(TAG);
  create=(FCreate)GetProcAddress(dll,"Direct3DCreate9");
  report(TAG,"Direct3DCreate9",create!=0,create?"":"export missing");
  if(!create) return result(TAG);
  d3d=(Obj)create(32);
  report(TAG,"create object",d3d!=0,d3d?"":"returned NULL");
  if(!d3d) return result(TAG);
  { UINT n=((FCount)vt(d3d)[4])(d3d);
    out_s(TAG); out_s(": GetAdapterCount "); out_s(n?"PASS count=":"FAIL count=");
    out_i((long)n); out_s("\n"); if(n)g_pass++; else g_fail++; }
  hwnd=make_window(TAG" rotating cube",640,480);
  report(TAG,"window",hwnd!=0,"");
  if(!hwnd){ com_release(d3d); return result(TAG); }
  for(i=0;i<14;i++)pp[i]=0;
  pp[0]=640; pp[1]=480; pp[2]=22; /* X8R8G8B8 */ pp[3]=1;
  pp[6]=1; /* SWAPEFFECT_DISCARD */ pp[7]=(DWORD)(UINT_PTR)hwnd; pp[8]=1; /* windowed */
  pp[9]=1; /* auto depth stencil */ pp[10]=80; /* D16 */
  out_s(TAG); out_s(": CreateDevice probe HAL hardware-vp...\n"); out_flush();
  hr=((FCreateDevice)vt(d3d)[16])(d3d,0,1,hwnd,0x40,pp,&dev);
  report_hr(TAG,"CreateDevice HAL hardware-vp",hr);
  if(hr<0||!dev){ dev=0;
    hr=((FCreateDevice)vt(d3d)[16])(d3d,0,1,hwnd,0x20,pp,&dev);
    report_hr(TAG,"CreateDevice HAL software-vp fallback",hr); }
  if(hr<0||!dev){ com_release(d3d); return result(TAG); }
  tex=make_texture(dev,0,&fmt);
  report(TAG,"checker texture",tex!=0,tex?"":"CreateTexture/LockRect failed, flat colour fallback");
  bumptex=make_texture(dev,1,&bfmt);
  if(bumptex){ out_s(TAG); out_s(": bump texture PASS fmt=");
    out_i(bfmt); out_s(bfmt==60?" (V8U8)\n":" (A8R8G8B8 Du/Dv carrier)\n"); g_pass++; }
  else report_skip(TAG,"bump texture","CreateTexture V8U8+A8R8G8B8 failed, no bump stage");

  /* --- coverage matrix --- */
  { static char caps[1024]; int i; for(i=0;i<1024;i++)caps[i]=0;
    hr=((FGetCaps)vt(d3d)[14])(d3d,0,1,caps);
    report_hr(TAG,"caps GetDeviceCaps",hr); }
  { FCheckFmt cf=(FCheckFmt)vt(d3d)[10] /* CheckDeviceFormat (11=MultiSample) */;
    report_hr(TAG,"format check X8R8G8B8 render-target",cf(d3d,0,1,0,1,1,22));
    report_hr(TAG,"format check A8R8G8B8 texture",cf(d3d,0,1,0,0,3,21));
    hr=cf(d3d,0,1,0,0,3,999);
    report(TAG,"error path bad format rejected",hr<0,"hr must be <0, no crash"); }
  hr=((FReset)vt(dev)[16])(dev,pp);
  report_hr(TAG,"Reset device",hr);
  { Obj vb=0,ib=0; void *ptr=0;
    hr=((FCreateVB)vt(dev)[26])(dev,36*sizeof(struct Vert),8,0x0002|0x0010|0x0040|0x0200,1,&vb,0);
    report_hr(TAG,"vertex buffer create",hr);
    if(vb){ hr=((FLockBuf)vt(vb)[11])(vb,0,0,&ptr,0);
      report(TAG,"vertex buffer lock",hr>=0&&ptr!=0,"");
      if(ptr){ int i; char *d=(char*)ptr,*src=(char*)cube;
        build_cube(); for(i=0;i<(int)(36*sizeof(struct Vert));i++)d[i]=src[i]; }
      ((FUnlockBuf)vt(vb)[12])(vb);
      hr=((FSetStream)vt(dev)[100])(dev,0,vb,0);
      report_hr(TAG,"SetStreamSource",hr); com_release(vb); }
    hr=((FCreateIB)vt(dev)[27])(dev,36*2,8,101,1,&ib,0);
    report_hr(TAG,"index buffer create (D3DFMT_INDEX16=101)",hr);
    if(ib){ hr=((FSetIndices)vt(dev)[104])(dev,ib,0);
      report_hr(TAG,"SetIndices",hr); com_release(ib); } }
  { FSetState rs=(FSetState)vt(dev)[57];
    FGetState gs=(FGetState)vt(dev)[58]; DWORD v=0;
    struct { DWORD state,val; const char *name; } st[6];
    int i; st[0].state=27;st[0].val=1;st[0].name="alpha blend enable";
    st[1].state=19;st[1].val=5;st[1].name="src blend SRCALPHA";
    st[2].state=28;st[2].val=1;st[2].name="fog enable";
    st[3].state=137;st[3].val=1;st[3].name="lighting enable";
    st[4].state=52;st[4].val=1;st[4].name="stencil enable";
    st[5].state=15;st[5].val=1;st[5].name="alpha test enable";
    for(i=0;i<6;i++){ rs(dev,st[i].state,st[i].val); v=0xdead;
      hr=gs(dev,st[i].state,&v);
      out_s(TAG); out_s(": renderstate "); out_s(st[i].name);
      out_s(hr>=0&&v==st[i].val?" PASS readback=":" FAIL readback=");
      out_i((long)v); out_s("\n");
      if(hr>=0&&v==st[i].val)g_pass++; else g_fail++;
      rs(dev,st[i].state,0); }
    rs(dev,137,0); }
  { DWORD vp[6]; DWORD got[6]; int i;
    vp[0]=0;vp[1]=0;vp[2]=640;vp[3]=480;vp[4]=0;vp[5]=0x3f800000;
    hr=((FSetViewport)vt(dev)[47])(dev,vp);
    report_hr(TAG,"SetViewport 640x480",hr);
    for(i=0;i<6;i++)got[i]=0;
    hr=((FGetViewport)vt(dev)[48])(dev,got);
    report(TAG,"GetViewport readback",hr>=0&&got[2]==640&&got[3]==480,""); }
  { Obj bad=0; FCreateTex ct=(FCreateTex)vt(dev)[23];
    hr=ct(dev,0,0,1,0,21,1,&bad,0);
    report(TAG,"error path zero-size texture rejected",hr<0,"no crash");
    if(bad)com_release(bad); }
  build_cube();
  { FSetState rs=(FSetState)vt(dev)[57];
    FSetTexture st=(FSetTexture)vt(dev)[65];
    FSetTSS tss=(FSetTSS)vt(dev)[67];
    float view[16],proj[16];
    rs(dev,7,1);    /* ZENABLE */
    rs(dev,137,0);  /* LIGHTING off: diffuse face colours */
    rs(dev,22,1);   /* CULLMODE NONE */
    ((FSetFVF)vt(dev)[89])(dev,0x0002|0x0010|0x0040|0x0200);
    if(tex){ st(dev,0,tex);
      tss(dev,0,1,4); /* COLOROP MODULATE */
      tss(dev,0,2,2); /* COLORARG1 TEXTURE */
      tss(dev,0,3,0); /* COLORARG2 DIFFUSE */
    } else { tss(dev,0,1,2); tss(dev,0,2,0); } /* SELECTARG1 DIFFUSE */
    if(bumptex){ DWORD one; float f=1.0f; memcpy(&one,&f,4);
      st(dev,1,bumptex);
      tss(dev,1,1,22); /* COLOROP BUMPENVMAP */
      tss(dev,1,7,one); tss(dev,1,10,one); /* BUMPENVMAT00/11 = 1 */
      tss(dev,1,11,1); /* TEXCOORDINDEX 1 */
      tss(dev,2,1,1);  /* stage2 COLOROP DISABLE */
    }
    mat_identity(view); view[14]=5.0f;
    mat_identity(proj); proj[0]=1.6f; proj[5]=2.1f;
    proj[10]=100.0f/99.9f; proj[11]=1.0f; proj[14]=-0.1f*100.0f/99.9f; proj[15]=0;
    ((FSetTransform)vt(dev)[44])(dev,2,view);
    ((FSetTransform)vt(dev)[44])(dev,3,proj);
    { DWORD t0=GetTickCount(); HRESULT_ phr=0,dhr=0;
      while(frames<120){ DWORD el=GetTickCount()-t0; if(el>12000&&el<60000)break;
        float world[16]; float a=(float)frames*0.021f;
        if(pump()) break;
        mat_world(world,a,a*0.63f);
        ((FSetTransform)vt(dev)[44])(dev,256,world);
        ((FClear)vt(dev)[43])(dev,0,0,1|2,0xff101830,1.0f,0);
        ((FBeginEnd)vt(dev)[41])(dev);
        dhr=((FDrawUP)vt(dev)[83])(dev,4,12,cube,sizeof(struct Vert));
        ((FBeginEnd)vt(dev)[42])(dev);
        phr=((FPresent)vt(dev)[17])(dev,0,0,0,0);
        frames++; 
      }
      report_hr(TAG,"DrawPrimitiveUP cube",dhr);
      report_hr(TAG,"Present",phr);
      out_s(TAG); out_s(": frames "); out_i(frames); out_s("\n");
      report(TAG,"animation frames",frames>10,"rotating cube, target 120 frames cap 12s");
      { DWORD ms=GetTickCount()-t0; long fps10=ms?(long)frames*10000/(long)ms:0;
        out_s("PERF "); out_s(TAG); out_s(" frames="); out_i(frames);
        out_s(" ms="); out_i((long)(ms&0x7fffffff)); out_s(" fps="); out_i(fps10/10);
        out_s("."); out_i(fps10%10); out_s(" ms_per_frame=");
        out_i(frames?(long)(ms&0x7fffffff)/frames:0); out_s(" res=640x480\n"); }
    }
  }
  if(bumptex)com_release(bumptex);
  if(tex)com_release(tex);
  com_release(dev); com_release(d3d);
  return result(TAG);
}
