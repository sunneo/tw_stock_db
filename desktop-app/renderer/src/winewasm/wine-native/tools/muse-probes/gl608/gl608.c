
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) HANDLE WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) HWND WINAPI CreateWindowExA(DWORD,const char*,const char*,DWORD,int,int,int,int,HWND,HANDLE,HANDLE,void*);
__declspec(dllimport) BOOL WINAPI ShowWindow(HWND,int);
__declspec(dllimport) BOOL WINAPI UpdateWindow(HWND);
__declspec(dllimport) BOOL WINAPI PeekMessageA(void*,HWND,DWORD,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI TranslateMessage(const void*);
__declspec(dllimport) LONG WINAPI DispatchMessageA(const void*);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
typedef int (WINAPI *FChoose)(HDC,const void*);
typedef BOOL (WINAPI *FSet)(HDC,int,const void*);
typedef BOOL (WINAPI *FSwap)(HDC);
typedef HANDLE (WINAPI *FWglCC)(HDC);
typedef BOOL (WINAPI *FWglMC)(HDC,HANDLE);
typedef void (WINAPI *F4f)(float,float,float,float);
typedef void (WINAPI *F3f)(float,float,float);
typedef void (WINAPI *F2f)(float,float);
typedef void (WINAPI *F1u)(DWORD);
typedef void (WINAPI *F1f)(float);
typedef void (WINAPI *FViewport)(int,int,int,int);
typedef void (WINAPI *FVoid)(void);
typedef int (WINAPI *FRenderMode)(DWORD);
typedef void (WINAPI *FSelBuf)(int,DWORD*);
typedef void (WINAPI *FFbBuf)(int,DWORD,float*);
typedef void (WINAPI *FGetI)(DWORD,int*);
typedef void (WINAPI *FReadPix)(int,int,int,int,DWORD,DWORD,void*);
typedef void (WINAPI *FBitmap)(int,int,float,float,float,float,const BYTE*);
typedef DWORD (WINAPI *FGenLists)(int);
typedef void (WINAPI *FNewList)(DWORD,DWORD);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[512]; static int logn;
static void logc(char c){ if(logn<500)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl608-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F3f pColor; static F2f pVert; static F1u pBegin; static FVoid pEnd;
static void quad(float x0,float y0,float x1,float y1){
  pBegin(7); pVert(x0,y0); pVert(x1,y0); pVert(x1,y1); pVert(x0,y1); pEnd(); }
static int approx(float a,float b){ float d=a-b; if(d<0)d=-d; return d<2.0f; }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLRASTER",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl608gl.dll");
  HANDLE gdi=LoadLibraryA("gdi32.dll");
  FChoose pChoose=(FChoose)GetProcAddress(gdi,"ChoosePixelFormat");
  FSet pSet=(FSet)GetProcAddress(gdi,"SetPixelFormat");
  FWglCC wglCC=(FWglCC)GetProcAddress(gl,"wglCreateContext");
  FWglMC wglMC=(FWglMC)GetProcAddress(gl,"wglMakeCurrent");
  FSwap wglSwap=(FSwap)GetProcAddress(gl,"wglSwapBuffers");
  F4f glClearColor=(F4f)GetProcAddress(gl,"glClearColor");
  F1u glClear=(F1u)GetProcAddress(gl,"glClear");
  FViewport glViewport=(FViewport)GetProcAddress(gl,"glViewport");
  pColor=(F3f)GetProcAddress(gl,"glColor3f");
  pVert=(F2f)GetProcAddress(gl,"glVertex2f");
  pBegin=(F1u)GetProcAddress(gl,"glBegin");
  pEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FReadPix glReadPixels=(FReadPix)GetProcAddress(gl,"glReadPixels");
  typedef void (WINAPI *F2u)(DWORD,DWORD);
  typedef void (WINAPI *FRect)(float,float,float,float);
  typedef void (WINAPI *FStip)(int,unsigned short);
  F2u glPolygonMode=(F2u)GetProcAddress(gl,"glPolygonMode");
  F1u glCullFace=(F1u)GetProcAddress(gl,"glCullFace");
  F1u glFrontFace=(F1u)GetProcAddress(gl,"glFrontFace");
  F1f glLineWidth=(F1f)GetProcAddress(gl,"glLineWidth");
  F1f glPointSize=(F1f)GetProcAddress(gl,"glPointSize");
  FStip glLineStipple=(FStip)GetProcAddress(gl,"glLineStipple");
  F1u glEdgeFlag=(F1u)GetProcAddress(gl,"glEdgeFlag");
  F1u glLogicOp=(F1u)GetProcAddress(gl,"glLogicOp");
  F1u glShadeModel=(F1u)GetProcAddress(gl,"glShadeModel");
  FRect glRectf=(FRect)GetProcAddress(gl,"glRectf");
  typedef void (WINAPI *FPtr)(const void*);
  FPtr glPolygonStipple=(FPtr)GetProcAddress(gl,"glPolygonStipple");
  logs("proc pm="); logi(glPolygonMode!=NULL);
  logs(" rect="); logi(glRectf!=NULL);
  logs(" logic="); logi(glLogicOp!=NULL);
  logs(" cull="); logi(glCullFace!=NULL);
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int passA=0,passB=0,passC=0,passD=0;
  BYTE px[4];
  /* A: culling BACK + CCW front + glRectf; CW green must be culled */
  { int q[2]={0,0};
    glClearColor(0,0,0,1); glClear(0x4000);
    glEnable(0x0B44); glCullFace(0x0405); glFrontFace(0x0901);
    pColor(1,0,0); glRectf(-0.9f,0.1f,-0.1f,0.9f);
    pColor(0,1,0);
    pBegin(7); pVert(-0.9f,0.1f); pVert(-0.9f,0.9f);
    pVert(-0.1f,0.9f); pVert(-0.1f,0.1f); pEnd();
    glDisable(0x0B44);
    glGetIntegerv(0x0B45,q); glGetIntegerv(0x0B46,q+1);
    glReadPixels(160,360,1,1,0x1908,0x1401,px);
    logs(" Apx="); logi(px[0]); logc(','); logi(px[1]); logc(','); logi(px[2]);
    logs(" Aq="); logi(q[0]); logc(','); logi(q[1]);
    passA=(px[0]>200&&px[1]<55&&px[2]<55&&q[0]==0x0405&&q[1]==0x0901); }
  /* B: polygon LINE + edge flag off on left edge + line width */
  { BYTE pc[4],pl[4],pr[4]; int q[2]={0,0};
    glPolygonMode(0x0408,0x1B01); glLineWidth(9);
    pColor(0,1,0);
    pBegin(7);
    glEdgeFlag(1); pVert(0.1f,0.1f);
    glEdgeFlag(1); pVert(0.9f,0.1f);
    glEdgeFlag(1); pVert(0.9f,0.9f);
    glEdgeFlag(0); pVert(0.1f,0.9f);
    pEnd();
    glEdgeFlag(1);
    glPolygonMode(0x0408,0x1B02); glLineWidth(1);
    glGetIntegerv(0x0B40,q);
    glReadPixels(480,360,1,1,0x1908,0x1401,pc);
    glReadPixels(352,360,1,1,0x1908,0x1401,pl);
    glReadPixels(608,360,1,1,0x1908,0x1401,pr);
    logs(" B c="); logi(pc[1]); logs(" l="); logi(pl[1]);
    logs(" r="); logi(pr[1]); logs(" q="); logi(q[0]); logc(','); logi(q[1]);
    passB=(pc[1]<55&&pl[1]<55&&pr[1]>200&&q[0]==0x1B02&&q[1]==0x1B02); }
  /* C: logic XOR white^white=black, then polygon stipple checker */
  { BYTE p0[4],p1[4],p2[4]; static BYTE pat[128]; int i;
    pColor(1,1,1); quad(-0.9f,-0.9f,-0.1f,-0.1f);
    glEnable(0x0BF2); glLogicOp(0x1506);
    quad(-0.9f,-0.9f,-0.1f,-0.1f);
    glDisable(0x0BF2);
    glReadPixels(160,60,1,1,0x1908,0x1401,p0);
    for(i=0;i<128;i++)pat[i]=0xAA;
    glPolygonStipple(pat); glEnable(0x0B42);
    pColor(1,1,0); quad(-0.9f,-0.45f,-0.1f,-0.1f);
    glDisable(0x0B42);
    glReadPixels(160,180,1,1,0x1908,0x1401,p1);
    glReadPixels(161,180,1,1,0x1908,0x1401,p2);
    logs(" C xor="); logi(p0[0]); logc(','); logi(p0[1]);
    logs(" stip="); logi(p1[0]); logc('/'); logi(p2[0]);
    passC=(p0[0]<55&&p0[1]<55&&
      ((p1[0]>200&&p2[0]<55)||(p1[0]<55&&p2[0]>200))); }
  /* D: flat shading (last vertex yellow) + big point magenta */
  { BYTE pc[4],pp[4]; int q=0;
    glShadeModel(0x1D00);
    pBegin(7);
    pColor(1,0,0); pVert(0.1f,-0.9f);
    pColor(0,1,0); pVert(0.9f,-0.9f);
    pColor(0,0,1); pVert(0.9f,-0.1f);
    pColor(1,1,0); pVert(0.1f,-0.1f);
    pEnd();
    glShadeModel(0x1D01);
    glGetIntegerv(0x0B54,&q);
    glPointSize(25); pColor(1,0,1);
    pBegin(0); pVert(0.5f,-0.5f); pEnd();
    glPointSize(1);
    glReadPixels(430,80,1,1,0x1908,0x1401,pc);
    glReadPixels(488,120,1,1,0x1908,0x1401,pp);
    logs(" D flat="); logi(pc[0]); logc(','); logi(pc[1]); logc(','); logi(pc[2]);
    logs(" pt="); logi(pp[0]); logc(','); logi(pp[1]); logc(','); logi(pp[2]);
    logs(" q="); logi(q);
    passD=(pc[0]>200&&pc[1]>200&&pc[2]<55&&
           pp[0]>200&&pp[1]<55&&pp[2]>200&&q==0x1D01); }
  logs(" pass="); logi(passA); logi(passB); logi(passC); logi(passD);
  logc('\n'); logflush();
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    glClearColor(0,0,0,1); glClear(0x4000);
    if(passA)pColor(1,0,0); else pColor(0.25f,0.25f,0.25f);
    quad(-0.9f,0.1f,-0.1f,0.9f);
    if(passB)pColor(0,1,0); else pColor(0.25f,0.25f,0.25f);
    quad(0.1f,0.1f,0.9f,0.9f);
    if(passC)pColor(0,0,1); else pColor(0.25f,0.25f,0.25f);
    quad(-0.9f,-0.9f,-0.1f,-0.1f);
    if(passD)pColor(1,1,0); else pColor(0.25f,0.25f,0.25f);
    quad(0.1f,-0.9f,0.9f,-0.1f);
    if(wglSwap) wglSwap(hdc);
    frame++;
    Sleep(16);
  }
}
