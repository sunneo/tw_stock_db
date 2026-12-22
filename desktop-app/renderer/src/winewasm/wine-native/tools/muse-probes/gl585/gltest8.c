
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
typedef void (WINAPI *FLightfv)(DWORD,DWORD,const float*);
typedef void (WINAPI *FLMfv)(DWORD,const float*);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static F1u glBegin; static FVoid glEnd; static F3f glVertex3f,glNormal3f;
static void quad(void){
  glBegin(0x0007);
  glVertex3f(-0.5f,-0.25f,0); glVertex3f(0.5f,-0.25f,0);
  glVertex3f(0.5f,0.25f,0); glVertex3f(-0.5f,0.25f,0);
  glEnd();
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLLIGHT",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  glNormal3f=(F3f)GetProcAddress(gl,"glNormal3f");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  FLightfv glLightfv=(FLightfv)GetProcAddress(gl,"glLightfv");
  FLightfv glMaterialfv=(FLightfv)GetProcAddress(gl,"glMaterialfv");
  FLMfv glLightModelfv=(FLMfv)GetProcAddress(gl,"glLightModelfv");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  float zero4[4]={0,0,0,1}, white[4]={1,1,1,1}, dir[4]={0,0,1,0};
  float red[4]={1,0,0,1};
  glEnable(0x0B50); glEnable(0x4000);
  glLightfv(0x4000,0x1200,zero4); glLightfv(0x4000,0x1201,white);
  glLightfv(0x4000,0x1202,white); glLightfv(0x4000,0x1203,dir);
  int fr=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    int el=++fr;
    if(el<8){
      /* A diffuse: N=(0,0,1) L=(0,0,1) matDif red -> (255,0,0), bg dark blue */
      glClearColor(0,0,0.5f,1); glClear(0x4000);
      glLightModelfv(0x0B53,zero4);
      glMaterialfv(0x0408,0x1200,zero4); glMaterialfv(0x0408,0x1201,red);
      glMaterialfv(0x0408,0x1202,zero4); glMaterialfv(0x0408,0x1600,zero4);
      glNormal3f(0,0,1); quad();
    } else if(el<16){
      /* B perpendicular normal -> black quad, bg dark green */
      glClearColor(0,0.5f,0,1); glClear(0x4000);
      glNormal3f(1,0,0); quad();
    } else {
      /* C ambient 0.5 red + emission 0.25 green + specular 0.5 blue
         (shine 0, N=H=(0,0,1)) -> (128,64,128), bg dark red */
      float lm[4]={0.5f,0,0,1}, mamb[4]={1,0,0,1}, emi[4]={0,0.25f,0,1};
      float spec[4]={0,0,0.5f,1}, shine[1]={0};
      glClearColor(0.5f,0,0,1); glClear(0x4000);
      glLightModelfv(0x0B53,lm);
      glMaterialfv(0x0408,0x1200,mamb); glMaterialfv(0x0408,0x1201,zero4);
      glMaterialfv(0x0408,0x1202,spec); glMaterialfv(0x0408,0x1600,emi);
      glMaterialfv(0x0408,0x1601,shine);
      glNormal3f(0,0,1); quad();
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
