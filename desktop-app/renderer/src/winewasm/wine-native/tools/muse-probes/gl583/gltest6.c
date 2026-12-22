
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
typedef int (WINAPI *FChoose)(HDC,const void*);
typedef BOOL (WINAPI *FSet)(HDC,int,const void*);
typedef BOOL (WINAPI *FSwap)(HDC);
typedef HANDLE (WINAPI *FWglCC)(HDC);
typedef BOOL (WINAPI *FWglMC)(HDC,HANDLE);
typedef void (WINAPI *F4f)(float,float,float,float);
typedef void (WINAPI *F1u)(DWORD);
typedef void (WINAPI *FViewport)(int,int,int,int);
typedef void (WINAPI *FVoid)(void);
typedef void (WINAPI *F3f)(float,float,float);
typedef void (WINAPI *FStencilFunc)(DWORD,int,DWORD);
typedef void (WINAPI *FStencilOp)(DWORD,DWORD,DWORD);
typedef void (WINAPI *F1i)(int);
typedef void (WINAPI *FMask)(BYTE,BYTE,BYTE,BYTE);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static F1u glBegin; static FVoid glEnd; static F3f glVertex3f; static F4f glColor4f;
static void quad(float x0,float x1){
  glBegin(0x0007);
  glVertex3f(x0,-0.25f,0); glVertex3f(x1,-0.25f,0);
  glVertex3f(x1,0.25f,0); glVertex3f(x0,0.25f,0);
  glEnd();
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLSTENCIL",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("opengl32.dll");
  HANDLE gdi=LoadLibraryA("gdi32.dll");
  FChoose pChoose=(FChoose)GetProcAddress(gdi,"ChoosePixelFormat");
  FSet pSet=(FSet)GetProcAddress(gdi,"SetPixelFormat");
  FWglCC wglCC=(FWglCC)GetProcAddress(gl,"wglCreateContext");
  FWglMC wglMC=(FWglMC)GetProcAddress(gl,"wglMakeCurrent");
  FSwap wglSwap=(FSwap)GetProcAddress(gl,"wglSwapBuffers");
  F4f glClearColor=(F4f)GetProcAddress(gl,"glClearColor");
  F1u glClear=(F1u)GetProcAddress(gl,"glClear");
  FViewport glViewport=(FViewport)GetProcAddress(gl,"glViewport");
  glBegin=(F1u)GetProcAddress(gl,"glBegin");
  glEnd=(FVoid)GetProcAddress(gl,"glEnd");
  glVertex3f=(F3f)GetProcAddress(gl,"glVertex3f");
  glColor4f=(F4f)GetProcAddress(gl,"glColor4f");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FViewport glScissor=(FViewport)GetProcAddress(gl,"glScissor");
  FStencilFunc glStencilFunc=(FStencilFunc)GetProcAddress(gl,"glStencilFunc");
  FStencilOp glStencilOp=(FStencilOp)GetProcAddress(gl,"glStencilOp");
  F1i glClearStencil=(F1i)GetProcAddress(gl,"glClearStencil");
  FMask glColorMask=(FMask)GetProcAddress(gl,"glColorMask");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fr=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    int el=++fr;
    if(el<3){
      /* A: stencil write left (colorMask off), EQUAL red quad -> left red, right dark blue */
      glClearColor(0,0,0.5f,1); glClearStencil(0); glClear(0x4000|0x0400);
      glEnable(0x0B90);
      glStencilFunc(0x0207,1,0xFF); glStencilOp(0x1E00,0x1E00,0x1E01);
      glColorMask(0,0,0,0); glColor4f(1,1,1,1); quad(-0.5f,0);
      glColorMask(1,1,1,1);
      glStencilFunc(0x0202,1,0xFF); glStencilOp(0x1E00,0x1E00,0x1E00);
      glColor4f(1,0,0,1); quad(-0.5f,0.5f);
      glDisable(0x0B90);
    } else if(el<6){
      /* B: scissor right half, yellow quad -> right yellow, left dark green */
      glClearColor(0,0.5f,0,1); glClear(0x4000);
      glEnable(0x0C11); glScissor(320,0,320,480);
      glColor4f(1,1,0,1); quad(-0.5f,0.5f);
      glDisable(0x0C11);
    } else {
      /* C: stencil NOTEQUAL cyan -> right cyan, left purple */
      glClearColor(0.5f,0,0.5f,1); glClearStencil(0); glClear(0x4000|0x0400);
      glEnable(0x0B90);
      glStencilFunc(0x0207,1,0xFF); glStencilOp(0x1E00,0x1E00,0x1E01);
      glColorMask(0,0,0,0); quad(-0.5f,0);
      glColorMask(1,1,1,1);
      glStencilFunc(0x0205,1,0xFF); glStencilOp(0x1E00,0x1E00,0x1E00);
      glColor4f(0,1,1,1); quad(-0.5f,0.5f);
      glDisable(0x0B90);
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
