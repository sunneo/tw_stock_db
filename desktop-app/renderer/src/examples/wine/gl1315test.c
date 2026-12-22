
/* gl1315test: OpenGL 1.3-1.5 acceptance test (cube map, compressed
 * texture, VBO, occlusion query). Rotating textured cube, VBO path
 * when available. Structured PASS/FAIL/SKIP lines.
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

/* r748: actual VBO cube path (interleaved pos3+color3+tex2, 36 verts).
   Exercises ARB entry points end to end: Gen/Bind/BufferDataARB,
   client-state pointers with buffer offsets, glDrawArrays. */
static int g_vbo_ready;
typedef void (WINAPI *FDrawArrays)(DWORD,int,int);
static FDrawArrays pDrawArrays;
static int setup_vbo_cube(const char *tag){
  typedef void (WINAPI *FGenBuf)(int,DWORD*);
  typedef void (WINAPI *FBindBuf)(DWORD,DWORD);
  typedef void (WINAPI *FBufData)(DWORD,int,const void*,DWORD);
  typedef void (WINAPI *FClientState)(DWORD);
  typedef void (WINAPI *FPointer)(int,DWORD,int,const void*);
  static const float faces[6][4][3]={
    {{-1,-1,-1},{1,-1,-1},{1,1,-1},{-1,1,-1}},
    {{1,-1,1},{-1,-1,1},{-1,1,1},{1,1,1}},
    {{-1,-1,1},{-1,-1,-1},{-1,1,-1},{-1,1,1}},
    {{1,-1,-1},{1,-1,1},{1,1,1},{1,1,-1}},
    {{-1,1,-1},{1,1,-1},{1,1,1},{-1,1,1}},
    {{-1,-1,1},{1,-1,1},{1,-1,-1},{-1,-1,-1}}};
  static const float cols[6][3]={{1,0.3f,0.3f},{0.3f,1,0.3f},{0.3f,0.3f,1},
    {1,1,0.3f},{1,0.3f,1},{0.3f,1,1}};
  static float data[36*8];
  static const int idx[6]={0,1,2,0,2,3};
  static const float uv[4][2]={{0,0},{1,0},{1,1},{0,1}};
  FGenBuf gen=(FGenBuf)glproc("glGenBuffersARB");
  FBindBuf bind=(FBindBuf)glproc("glBindBufferARB");
  FBufData bufdata=(FBufData)glproc("glBufferDataARB");
  FClientState enablecs=(FClientState)glproc("glEnableClientState");
  FPointer vptr=(FPointer)glproc("glVertexPointer");
  FPointer cptr=(FPointer)glproc("glColorPointer");
  FPointer tptr=(FPointer)glproc("glTexCoordPointer");
  DWORD buf=0; int f,i,n=0;
  if(!gen)gen=(FGenBuf)glproc("glGenBuffers");
  if(!bind)bind=(FBindBuf)glproc("glBindBuffer");
  if(!bufdata)bufdata=(FBufData)glproc("glBufferData");
  pDrawArrays=(FDrawArrays)glproc("glDrawArrays");
  if(!gen||!bind||!bufdata||!enablecs||!vptr||!cptr||!tptr||!pDrawArrays){
    report(tag,"VBO cube upload+draw setup",0,"entry missing"); return 0; }
  for(f=0;f<6;f++)for(i=0;i<6;i++){ int j=idx[i];
    data[n++]=faces[f][j][0]; data[n++]=faces[f][j][1]; data[n++]=faces[f][j][2];
    data[n++]=cols[f][0]; data[n++]=cols[f][1]; data[n++]=cols[f][2];
    data[n++]=uv[j][0]; data[n++]=uv[j][1]; }
  gen(1,&buf); bind(0x8892,buf); /* ARRAY_BUFFER */
  bufdata(0x8892,(int)sizeof(data),data,0x88E4); /* STATIC_DRAW */
  enablecs(0x8074); enablecs(0x8076); enablecs(0x8078); /* VERTEX/COLOR/TEXCOORD */
  vptr(3,0x1406,32,(const void*)0);
  cptr(3,0x1406,32,(const void*)12);
  tptr(2,0x1406,32,(const void*)24);
  g_vbo_ready=buf!=0;
  report(tag,"VBO cube upload+draw setup",g_vbo_ready,"36 verts interleaved 1152B");
  return g_vbo_ready; }
static void draw_cube(int multi){ float s=1.0f;
  if(g_vbo_ready&&!multi&&pDrawArrays){ pDrawArrays(0x0004,0,36); return; }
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

#define TAG "gl1315"
int main(void){
  DWORD tex; int vbo=0;
  if(!gl_init(TAG)) return result(TAG);
  report(TAG,"cube map glTexImage2D target probe",glproc("glTexImage2D")!=0,
         "entry exists; cube-map target 0x8513 needs runtime check below");
  { FglGenTextures gen=(FglGenTextures)glproc("glGenTextures");
    FglBindTexture bind=(FglBindTexture)glproc("glBindTexture");
    FglTexImage2D img=(FglTexImage2D)glproc("glTexImage2D");
    static DWORD px[16*16]; DWORD ct=0; int i;
    for(i=0;i<256;i++)px[i]=0xff804020;
    if(gen&&bind&&img){ gen(1,&ct); bind(0x8513,ct); /* TEXTURE_CUBE_MAP */
      img(0x8515,0,0x1908,16,16,0,0x80E1,0x1401,px); /* POSITIVE_X face */
      report(TAG,"cube map face upload",ct!=0,"no error channel; visual check in cube");
    } else report_skip(TAG,"cube map face upload","texture entry missing"); }
  report(TAG,"compressed texture glCompressedTexImage2DARB",
         glproc("glCompressedTexImage2DARB")!=0||glproc("glCompressedTexImage2D")!=0,
         "GL 1.3 not implemented yet if FAIL");
  report(TAG,"VBO glGenBuffersARB",glproc("glGenBuffersARB")!=0||glproc("glGenBuffers")!=0,
         "GL 1.5 not implemented yet if FAIL");
  report(TAG,"VBO glBindBufferARB",glproc("glBindBufferARB")!=0||glproc("glBindBuffer")!=0,"");
  report(TAG,"VBO glBufferDataARB",glproc("glBufferDataARB")!=0||glproc("glBufferData")!=0,"");
  report(TAG,"occlusion query glGenQueriesARB",
         glproc("glGenQueriesARB")!=0||glproc("glGenQueries")!=0,"");
  report(TAG,"point parameters glPointParameterfARB",
         glproc("glPointParameterfARB")!=0||glproc("glPointParameterf")!=0,"");
  vbo=glproc("glGenBuffersARB")!=0||glproc("glGenBuffers")!=0;
  tex=make_checker(TAG,0);
  if(tex&&pEnable)pEnable(0x0DE1);
  if(vbo)setup_vbo_cube(TAG);
  else report_skip(TAG,"VBO cube path","immediate-mode cube instead");
  perf_cube(TAG,0);
  return result(TAG);
}
