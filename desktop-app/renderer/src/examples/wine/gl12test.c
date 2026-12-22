
/* gl12test: OpenGL 1.2 acceptance test (multitexture, 3D texture).
 * Rotating textured cube; second texture unit carries a bump-gradient
 * texture when multitexture exists. Structured PASS/FAIL/SKIP lines.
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


typedef void (WINAPI *FglClearColor)(float,float,float,float);
typedef void (WINAPI *FglClear)(DWORD);
typedef void (WINAPI *FglBegin)(DWORD);
typedef void (WINAPI *FglEnd)(void);
typedef void (WINAPI *FglVertex3f)(float,float,float);
typedef void (WINAPI *FglColor3f)(float,float,float);
typedef void (WINAPI *FglTexCoord2f)(float,float);
typedef void (WINAPI *FglEnable)(DWORD);
typedef void (WINAPI *FglDisable)(DWORD);
typedef void (WINAPI *FglViewport)(int,int,int,int);
typedef void (WINAPI *FglMatrixMode)(DWORD);
typedef void (WINAPI *FglLoadIdentity)(void);
typedef void (WINAPI *FglFrustum)(double,double,double,double,double,double);
typedef void (WINAPI *FglTranslatef)(float,float,float);
typedef void (WINAPI *FglRotatef)(float,float,float,float);
typedef const unsigned char *(WINAPI *FglGetString)(DWORD);
typedef void (WINAPI *FglGetIntegerv)(DWORD,int*);
typedef void (WINAPI *FglGenTextures)(int,DWORD*);
typedef void (WINAPI *FglBindTexture)(DWORD,DWORD);
typedef void (WINAPI *FglTexImage2D)(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FglTexParameteri)(DWORD,DWORD,int);
typedef BOOL (WINAPI *FSwap)(HDC);
static HMODULE g_gl; static HWND g_hwnd; static HDC g_hdc; static HANDLE g_ctx;
static FglClearColor pClearColor; static FglClear pClear; static FglBegin pBegin;
static FglEnd pEnd; static FglVertex3f pVert; static FglColor3f pColor;
static FglTexCoord2f pTex; static FglEnable pEnable; static FglDisable pDisable;
static FSwap pSwap;
static void *glproc(const char *name){
  typedef void *(WINAPI *FWglGP)(const char*);
  FWglGP gp=(FWglGP)GetProcAddress(g_gl,"wglGetProcAddress");
  void *p=gp?gp(name):0;
  if(!p) p=(void*)GetProcAddress(g_gl,name);
  return p; }
static int gl_init(const char *tag){
  typedef int (WINAPI *FChoose)(HDC,const void*);
  typedef BOOL (WINAPI *FSet)(HDC,int,const void*);
  typedef HANDLE (WINAPI *FWglCC)(HDC);
  typedef BOOL (WINAPI *FWglMC)(HDC,HANDLE);
  DWORD pfd[10]; int i,fmt; FChoose choose; FSet setpf;
  g_gl=LoadLibraryA("opengl32.dll");
  report(tag,"LoadLibrary opengl32.dll",g_gl!=0,g_gl?"":"dll missing");
  if(!g_gl) return 0;
  g_hwnd=make_window(tag,640,480);
  report(tag,"window",g_hwnd!=0,"");
  if(!g_hwnd) return 0;
  g_hdc=GetDC(g_hwnd);
  for(i=0;i<10;i++)pfd[i]=0;
  /* PIXELFORMATDESCRIPTOR: size,version,flags,pixeltype,colorbits,... */
  ((WORD*)pfd)[0]=40; ((WORD*)pfd)[1]=1;
  pfd[1]=0x00000004|0x00000020|0x00000001; /* DRAW_TO_WINDOW|SUPPORT_OPENGL|DOUBLEBUFFER */
  ((BYTE*)pfd)[8]=0; ((BYTE*)pfd)[9]=32; ((BYTE*)pfd)[23]=24; /* RGBA,32bpp,24 depth */
  choose=(FChoose)GetProcAddress(g_gl,"wglChoosePixelFormat");
  if(!choose) choose=(FChoose)GetProcAddress(LoadLibraryA("gdi32.dll"),"ChoosePixelFormat");
  setpf=(FSet)GetProcAddress(g_gl,"wglSetPixelFormat");
  if(!setpf) setpf=(FSet)GetProcAddress(LoadLibraryA("gdi32.dll"),"SetPixelFormat");
  fmt=choose?choose(g_hdc,pfd):0;
  report(tag,"ChoosePixelFormat",fmt!=0,"");
  if(fmt&&setpf) report(tag,"SetPixelFormat",setpf(g_hdc,fmt,pfd)!=0,"");
  { FWglCC cc=(FWglCC)GetProcAddress(g_gl,"wglCreateContext");
    FWglMC mc=(FWglMC)GetProcAddress(g_gl,"wglMakeCurrent");
    g_ctx=cc?cc(g_hdc):0;
    report(tag,"wglCreateContext",g_ctx!=0,"");
    if(g_ctx&&mc) report(tag,"wglMakeCurrent",mc(g_hdc,g_ctx)!=0,"");
    if(!g_ctx) return 0; }
  pClearColor=(FglClearColor)glproc("glClearColor");
  pClear=(FglClear)glproc("glClear"); pBegin=(FglBegin)glproc("glBegin");
  pEnd=(FglEnd)glproc("glEnd"); pVert=(FglVertex3f)glproc("glVertex3f");
  pColor=(FglColor3f)glproc("glColor3f"); pTex=(FglTexCoord2f)glproc("glTexCoord2f");
  pEnable=(FglEnable)glproc("glEnable"); pDisable=(FglDisable)glproc("glDisable");
  pSwap=(FSwap)GetProcAddress(g_gl,"wglSwapBuffers");
  if(!pSwap)pSwap=(FSwap)GetProcAddress(LoadLibraryA("gdi32.dll"),"SwapBuffers");
  report(tag,"core gl entry points",pClear&&pBegin&&pVert&&pSwap,"");
  { FglGetString gs=(FglGetString)glproc("glGetString");
    const unsigned char *v=gs?gs(0x1F02):0; /* GL_VERSION */
    const unsigned char *e=gs?gs(0x1F03):0; /* GL_EXTENSIONS */
    out_s(tag); out_s(": GL_VERSION "); out_s(v?(const char*)v:"(null)"); out_s("\n");
    report(tag,"glGetString VERSION",v!=0,"");
    out_s(tag); out_s(": GL_EXTENSIONS "); out_s(e?(const char*)e:"(null)"); out_s("\n");
    report(tag,"glGetString EXTENSIONS",e!=0,""); }
  { FglViewport vp=(FglViewport)glproc("glViewport");
    FglMatrixMode mm=(FglMatrixMode)glproc("glMatrixMode");
    FglLoadIdentity li=(FglLoadIdentity)glproc("glLoadIdentity");
    FglFrustum fr=(FglFrustum)glproc("glFrustum");
    if(vp)vp(0,0,640,480);
    if(mm&&li&&fr){ mm(0x1701); li(); fr(-1.33,1.33,-1,1,2,100); mm(0x1700); }
    report(tag,"viewport+projection",vp&&mm&&fr,""); }
  if(pEnable){ pEnable(0x0B71); } /* DEPTH_TEST */
  return pClear&&pBegin&&pVert&&pSwap;
}
static DWORD make_checker(const char *tag,int bump){
  FglGenTextures gen=(FglGenTextures)glproc("glGenTextures");
  FglBindTexture bind=(FglBindTexture)glproc("glBindTexture");
  FglTexImage2D img=(FglTexImage2D)glproc("glTexImage2D");
  FglTexParameteri par=(FglTexParameteri)glproc("glTexParameteri");
  static DWORD px[64*64]; DWORD tex=0; int x,y;
  if(!gen||!bind||!img){ report_skip(tag,bump?"bump texture":"checker texture","glGenTextures/glTexImage2D missing"); return 0; }
  for(y=0;y<64;y++)for(x=0;x<64;x++)
    px[y*64+x]=bump?(0xff000000|((DWORD)((x-32)*4&255)<<16)|((DWORD)((y-32)*4&255)<<8))
                   :(((x/8+y/8)&1)?0xffffffff:0xff202020);
  gen(1,&tex); bind(0x0DE1,tex);
  img(0x0DE1,0,0x1908,64,64,0,0x80E1,0x1401,px); /* RGBA8, BGRA, UBYTE */
  if(par){ par(0x0DE1,0x2801,0x2601); par(0x0DE1,0x2800,0x2601); }
  report(tag,bump?"bump texture":"checker texture",tex!=0,"");
  return tex;
}
static void cube_face(float ax,float ay,float az,float bx,float by,float bz,
                      float cx,float cy,float cz,float dx,float dy,float dz,
                      float r,float g,float b,int multi){
  typedef void (WINAPI *FMultiTex)(DWORD,float,float);
  static FMultiTex mt; static int mt_tried;
  float px[4],py[4],pz[4],u[4],v[4]; int idx[6],i;
  if(!mt_tried){ mt=(FMultiTex)glproc("glMultiTexCoord2fARB"); mt_tried=1; }
  px[0]=ax;py[0]=ay;pz[0]=az;px[1]=bx;py[1]=by;pz[1]=bz;
  px[2]=cx;py[2]=cy;pz[2]=cz;px[3]=dx;py[3]=dy;pz[3]=dz;
  u[0]=0;v[0]=0;u[1]=1;v[1]=0;u[2]=1;v[2]=1;u[3]=0;v[3]=1;
  idx[0]=0;idx[1]=1;idx[2]=2;idx[3]=0;idx[4]=2;idx[5]=3;
  if(pColor)pColor(r,g,b);
  pBegin(0x0004); /* TRIANGLES */
  for(i=0;i<6;i++){ int j=idx[i];
    if(pTex)pTex(u[j],v[j]);
    if(multi&&mt)mt(0x84C1,u[j],v[j]); /* TEXTURE1_ARB */
    pVert(px[j],py[j],pz[j]); }
  pEnd(); }
static void draw_cube(int multi){ float s=1.0f;
  cube_face(-s,-s,-s, s,-s,-s, s,s,-s, -s,s,-s, 1,0.3f,0.3f,multi);
  cube_face( s,-s, s,-s,-s, s,-s,s, s,  s,s, s, 0.3f,1,0.3f,multi);
  cube_face(-s,-s, s,-s,-s,-s,-s,s,-s, -s,s, s, 0.3f,0.3f,1,multi);
  cube_face( s,-s,-s, s,-s, s, s,s, s,  s,s,-s, 1,1,0.3f,multi);
  cube_face(-s, s,-s, s, s,-s, s,s, s, -s,s, s, 1,0.3f,1,multi);
  cube_face(-s,-s, s, s,-s, s, s,-s,-s, -s,-s,-s, 0.3f,1,1,multi); }
static void perf_cube(const char *tag,int multi){
  FglLoadIdentity li=(FglLoadIdentity)glproc("glLoadIdentity");
  FglTranslatef tr=(FglTranslatef)glproc("glTranslatef");
  FglRotatef ro=(FglRotatef)glproc("glRotatef");
  DWORD t0=GetTickCount(); int frames=0;
  while(frames<120){ DWORD el=GetTickCount()-t0; if(el>12000&&el<60000)break;
    float a=(float)frames*1.2f;
    if(pump())break;
    if(pClearColor)pClearColor(0.06f,0.09f,0.19f,1);
    pClear(0x4000|0x0100);
    if(li)li(); if(tr)tr(0,0,-9);
    if(ro){ ro(a,0,1,0); ro(a*0.63f,1,0,0); }
    draw_cube(multi);
    pSwap(g_hdc); frames++; 
  }
  { DWORD ms=GetTickCount()-t0; long fps10=ms?(long)frames*10000/(long)ms:0;
    report(tag,"animation frames",frames>10,"rotating cube, target 120 frames cap 12s");
    out_s("PERF "); out_s(tag); out_s(" frames="); out_i(frames);
    out_s(" ms="); out_i((long)(ms&0x7fffffff)); out_s(" fps="); out_i(fps10/10);
    out_s("."); out_i(fps10%10); out_s(" ms_per_frame=");
    out_i(frames?(long)(ms&0x7fffffff)/frames:0); out_s(" res=640x480\n"); }
}

#define TAG "gl12"
int main(void){
  typedef void (WINAPI *FActiveTex)(DWORD);
  typedef void (WINAPI *FTexImage3D)(DWORD,int,int,int,int,int,int,DWORD,DWORD,const void*);
  FActiveTex active; FTexImage3D tex3d; DWORD tex,bump; int multi=0;
  if(!gl_init(TAG)) return result(TAG);
  active=(FActiveTex)glproc("glActiveTextureARB");
  if(!active)active=(FActiveTex)glproc("glActiveTexture");
  report(TAG,"multitexture glActiveTextureARB",active!=0,active?"":"GL 1.2 not implemented yet");
  report(TAG,"multitexture glMultiTexCoord2fARB",glproc("glMultiTexCoord2fARB")!=0,"");
  { FglGetIntegerv gi=(FglGetIntegerv)glproc("glGetIntegerv"); int units=0;
    if(gi)gi(0x84E2,&units); /* MAX_TEXTURE_UNITS_ARB */
    out_s(TAG); out_s(": MAX_TEXTURE_UNITS "); out_i(units); out_s("\n");
    report(TAG,"texture units >=2",units>=2,""); }
  tex3d=(FTexImage3D)glproc("glTexImage3D");
  report(TAG,"3D texture glTexImage3D",tex3d!=0,tex3d?"":"GL 1.2 not implemented yet");
  report(TAG,"BGRA format entry (glTexImage2D)",glproc("glTexImage2D")!=0,"");
  report(TAG,"glDrawRangeElements",glproc("glDrawRangeElements")!=0,"");
  tex=make_checker(TAG,0);
  if(active&&tex){
    active(0x84C1); bump=make_checker(TAG,1); active(0x84C0);
    multi=bump!=0;
    report(TAG,"second texture unit bound",multi,"bump-gradient on unit1");
    if(pEnable){ /* enable texturing on both units */
      active(0x84C1); pEnable(0x0DE1); active(0x84C0); pEnable(0x0DE1); }
  } else {
    report_skip(TAG,"second texture unit","multitexture missing, single-texture cube");
    if(tex&&pEnable)pEnable(0x0DE1);
  }
  perf_cube(TAG,multi);
  return result(TAG);
}
