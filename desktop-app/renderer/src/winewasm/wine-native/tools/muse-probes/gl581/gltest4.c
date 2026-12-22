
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
typedef void (WINAPI *F2f)(float,float);
typedef void (WINAPI *FGen)(int,DWORD*);
typedef void (WINAPI *FBind)(DWORD,DWORD);
typedef void (WINAPI *FTexPar)(DWORD,DWORD,int);
typedef void (WINAPI *FTexImg)(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static F1u glBegin; static FVoid glEnd; static F3f glVertex3f, glColor3f; static F2f glTexCoord2f;
static void quad(float smax,float tmax){
  glBegin(0x0007);
  glTexCoord2f(0,0); glVertex3f(-0.25f,-0.25f,0);
  glTexCoord2f(smax,0); glVertex3f(0.25f,-0.25f,0);
  glTexCoord2f(smax,tmax); glVertex3f(0.25f,0.25f,0);
  glTexCoord2f(0,tmax); glVertex3f(-0.25f,0.25f,0);
  glEnd();
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLTEX",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  glTexCoord2f=(F2f)GetProcAddress(gl,"glTexCoord2f");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FGen glGenTextures=(FGen)GetProcAddress(gl,"glGenTextures");
  FBind glBindTexture=(FBind)GetProcAddress(gl,"glBindTexture");
  FTexPar glTexParameteri=(FTexPar)GetProcAddress(gl,"glTexParameteri");
  FTexImg glTexImage2D=(FTexImg)GetProcAddress(gl,"glTexImage2D");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  /* 2x2 RGBA, row0=bottom: red,green / row1: blue,white */
  static const BYTE img[16]={255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,255,255};
  DWORD texid=0;
  glGenTextures(1,&texid);
  glBindTexture(0x0DE1,texid);
  glTexParameteri(0x0DE1,0x2800,0x2600); /* MAG NEAREST */
  glTexParameteri(0x0DE1,0x2801,0x2600); /* MIN NEAREST */
  glTexParameteri(0x0DE1,0x2802,0x2901); /* WRAP_S REPEAT */
  glTexParameteri(0x0DE1,0x2803,0x2901);
  glTexImage2D(0x0DE1,0,0x1908,2,2,0,0x1908,0x1401,img);
  int fr=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    int el=++fr;
    if(el<3){
      /* A: texture on, white modulate: BL red BR green TL blue TR white */
      glClearColor(0,0,0.5f,1); glClear(0x4000);
      glEnable(0x0DE1); glColor3f(1,1,1); quad(1,1);
    } else if(el<6){
      /* B: texture off, yellow quad */
      glClearColor(0,0.5f,0,1); glClear(0x4000);
      glDisable(0x0DE1); glColor3f(1,1,0); quad(1,1);
    } else {
      /* C: texture on, texcoord 0..2 repeat both axes */
      glClearColor(0.5f,0,0.5f,1); glClear(0x4000);
      glEnable(0x0DE1); glColor3f(1,1,1); quad(2,2);
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
