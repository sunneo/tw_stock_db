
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
typedef void (WINAPI *FPtr)(int,DWORD,int,const void*);
typedef void (WINAPI *FDrawArrays)(DWORD,int,int);
typedef void (WINAPI *FDrawElem)(DWORD,int,DWORD,const void*);
typedef void (WINAPI *FDrawRange)(DWORD,DWORD,DWORD,int,DWORD,const void*);
typedef void (WINAPI *FInter)(DWORD,int,const void*);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
/* A: interleaved-by-stride vertex+color float arrays, 2 triangles */
static float posA[6][3]={{-0.5f,-0.25f,0},{0.5f,-0.25f,0},{0.5f,0.25f,0},
 {-0.5f,-0.25f,0},{0.5f,0.25f,0},{-0.5f,0.25f,0}};
static float colA[6][3]={{1,0,0},{1,0,0},{1,0,0},{1,0,0},{1,0,0},{1,0,0}};
/* B: indexed quad, ub color array */
static float posB[4][2]={{-0.5f,-0.25f},{0.5f,-0.25f},{0.5f,0.25f},{-0.5f,0.25f}};
static BYTE colB[4][4]={{0,255,0,255},{0,255,0,255},{0,255,0,255},{0,255,0,255}};
static unsigned short idxB[4]={0,1,2,3};
/* C: interleaved C3F_V3F blue quad */
static float interC[4][6]={{0,0,1,-0.5f,-0.25f,0},{0,0,1,0.5f,-0.25f,0},
 {0,0,1,0.5f,0.25f,0},{0,0,1,-0.5f,0.25f,0}};
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLVA",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl586gl.dll");
  HANDLE gdi=LoadLibraryA("gdi32.dll");
  FChoose pChoose=(FChoose)GetProcAddress(gdi,"ChoosePixelFormat");
  FSet pSet=(FSet)GetProcAddress(gdi,"SetPixelFormat");
  FWglCC wglCC=(FWglCC)GetProcAddress(gl,"wglCreateContext");
  FWglMC wglMC=(FWglMC)GetProcAddress(gl,"wglMakeCurrent");
  FSwap wglSwap=(FSwap)GetProcAddress(gl,"wglSwapBuffers");
  F4f glClearColor=(F4f)GetProcAddress(gl,"glClearColor");
  F1u glClear=(F1u)GetProcAddress(gl,"glClear");
  FViewport glViewport=(FViewport)GetProcAddress(gl,"glViewport");
  F1u glEnableCS=(F1u)GetProcAddress(gl,"glEnableClientState");
  F1u glDisableCS=(F1u)GetProcAddress(gl,"glDisableClientState");
  FPtr glVertexPointer=(FPtr)GetProcAddress(gl,"glVertexPointer");
  FPtr glColorPointer=(FPtr)GetProcAddress(gl,"glColorPointer");
  FDrawArrays glDrawArrays=(FDrawArrays)GetProcAddress(gl,"glDrawArrays");
  FDrawElem glDrawElements=(FDrawElem)GetProcAddress(gl,"glDrawElements");
  FDrawRange glDrawRange=(FDrawRange)GetProcAddress(gl,"glDrawRangeElements");
  FInter glInterleaved=(FInter)GetProcAddress(gl,"glInterleavedArrays");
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
      /* A DrawArrays TRIANGLES red quad, bg dark blue */
      glClearColor(0,0,0.5f,1); glClear(0x4000);
      glEnableCS(0x8074); glEnableCS(0x8076);
      glVertexPointer(3,0x1406,0,posA);
      glColorPointer(3,0x1406,0,colA);
      glDrawArrays(0x0004,0,6);
    } else if(el<6){
      /* B DrawElements QUADS ub-green, bg dark red; DrawRangeElements same */
      glClearColor(0.5f,0,0,1); glClear(0x4000);
      glVertexPointer(2,0x1406,0,posB);
      glColorPointer(4,0x1401,0,colB);
      glDrawRange(0x0007,0,3,4,0x1403,idxB);
    } else {
      /* C InterleavedArrays C3F_V3F blue quad, bg dark green */
      glClearColor(0,0.5f,0,1); glClear(0x4000);
      glInterleaved(0x2A24,0,interC);
      glDrawArrays(0x0007,0,4);
      glDisableCS(0x8074);
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
