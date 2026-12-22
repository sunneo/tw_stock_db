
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
typedef void (WINAPI *F1d)(double);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static F1u glBegin; static FVoid glEnd; static F3f glVertex3f, glColor3f;
static void tri(float s,float zz,float r,float g,float b){
  glBegin(0x0004); glColor3f(r,g,b);
  glVertex3f(-s,-s,zz); glVertex3f(s,-s,zz); glVertex3f(0,s,zz);
  glEnd();
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLDEPTH",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  glColor3f=(F3f)GetProcAddress(gl,"glColor3f");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  F1u glDepthFunc=(F1u)GetProcAddress(gl,"glDepthFunc");
  F1d glClearDepth=(F1d)GetProcAddress(gl,"glClearDepth");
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
    if(el<4){
      /* A: depth ON LESS. near green first, far red after -> centre stays green */
      glClearColor(0,0,0.5f,1); glClearDepth(1); glClear(0x4000|0x0100);
      glEnable(0x0B71); glDepthFunc(0x0201);
      tri(0.2f,-0.5f,0,1,0);
      tri(0.5f, 0.5f,1,0,0);
    } else if(el<8){
      /* B: depth OFF, same order -> painter wins, centre red */
      glClearColor(0.5f,0.5f,0,1); glClear(0x4000|0x0100);
      glDisable(0x0B71);
      tri(0.2f,-0.5f,0,1,0);
      tri(0.5f, 0.5f,1,0,0);
    } else {
      /* C: depth ON GREATER, clearDepth 0. far red first, near green after fails -> centre red */
      glClearColor(0,0.5f,0.5f,1); glClearDepth(0); glClear(0x4000|0x0100);
      glEnable(0x0B71); glDepthFunc(0x0204);
      tri(0.5f, 0.5f,1,0,0);
      tri(0.2f,-0.5f,0,1,0);
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
