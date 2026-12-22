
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
typedef void (WINAPI *F2u)(DWORD,DWORD);
typedef void (WINAPI *FGetI)(DWORD,int*);
typedef void (WINAPI *FGetF)(DWORD,float*);
typedef int (WINAPI *FIsEn)(DWORD);
typedef void (WINAPI *FVoid)(void);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl639-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
/* A TL patch corners (u=x, v=y) */
static void quad(F1u glBegin,FVoid glEnd,F2f glVertex2f,float x0,float y0,float x1,float y1){
 glBegin(7); glVertex2f(x0,y0); glVertex2f(x1,y0); glVertex2f(x1,y1); glVertex2f(x0,y1); glEnd(); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLBLEND",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl639gl.dll");
  HANDLE gdi=LoadLibraryA("gdi32.dll");
  FChoose pChoose=(FChoose)GetProcAddress(gdi,"ChoosePixelFormat");
  FSet pSet=(FSet)GetProcAddress(gdi,"SetPixelFormat");
  FWglCC wglCC=(FWglCC)GetProcAddress(gl,"wglCreateContext");
  FWglMC wglMC=(FWglMC)GetProcAddress(gl,"wglMakeCurrent");
  FSwap wglSwap=(FSwap)GetProcAddress(gl,"wglSwapBuffers");
  F4f glClearColor=(F4f)GetProcAddress(gl,"glClearColor");
  F1u glClear=(F1u)GetProcAddress(gl,"glClear");
  FViewport glViewport=(FViewport)GetProcAddress(gl,"glViewport");
  F3f glColor3f=(F3f)GetProcAddress(gl,"glColor3f");
  F2f glVertex2f=(F2f)GetProcAddress(gl,"glVertex2f");
  F1u glBegin=(F1u)GetProcAddress(gl,"glBegin");
  FVoid glEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  F4f glBlendColor=(F4f)GetProcAddress(gl,"glBlendColor");
  F1u glBlendEquation=(F1u)GetProcAddress(gl,"glBlendEquation");
  F2u glBlendFunc=(F2u)GetProcAddress(gl,"glBlendFunc");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FGetF glGetFloatv=(FGetF)GetProcAddress(gl,"glGetFloatv");
  logs("proc bc="); logi(glBlendColor!=NULL); logs(" be="); logi(glBlendEquation!=NULL);
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    glClearColor(0,0,0,1); glClear(0x4000);
    glDisable(0x0BE2);
    glColor3f(0,1,0); quad(glBegin,glEnd,glVertex2f,0.1f,0.1f,0.9f,0.9f); /* TR dst green */
    glColor3f(1,1,0); quad(glBegin,glEnd,glVertex2f,-0.9f,-0.9f,-0.1f,-0.1f); /* BL dst yellow */
    glColor3f(1,0,0); quad(glBegin,glEnd,glVertex2f,0.1f,-0.9f,0.9f,-0.1f); /* BR dst red */
    glEnable(0x0BE2);
    /* TL: white * CONSTANT_COLOR(1,0,0) + black*0 = red */
    glBlendColor(1,0,0,1); glBlendEquation(0x8006); glBlendFunc(0x8001,0);
    glColor3f(1,1,1); quad(glBegin,glEnd,glVertex2f,-0.9f,0.1f,-0.1f,0.9f);
    /* TR: REVERSE_SUB dst(0,1,0)-src(0,0.5,0)=(0,0.5,0) */
    glBlendEquation(0x800B); glBlendFunc(1,1);
    glColor3f(0,0.5f,0); quad(glBegin,glEnd,glVertex2f,0.1f,0.1f,0.9f,0.9f);
    /* BL: MIN src(0,1,1) dst(1,1,0) = (0,1,0) green */
    glBlendEquation(0x8007);
    glColor3f(0,1,1); quad(glBegin,glEnd,glVertex2f,-0.9f,-0.9f,-0.1f,-0.1f);
    /* BR: MAX src(0,0.5,0) dst(1,0,0) = (1,0.5,0) orange */
    glBlendEquation(0x8008);
    glColor3f(0,0.5f,0); quad(glBegin,glEnd,glVertex2f,0.1f,-0.9f,0.9f,-0.1f);
    if(frame==0){
      int eq=0; float bc[4]; z(bc,sizeof(bc));
      glGetIntegerv(0x8009,&eq); logs(" eq="); logi(eq);
      glGetFloatv(0x8005,bc); logs(" bc="); logi((int)(bc[0]*10)); logc(','); logi((int)(bc[1]*10));
      logc('\n'); logflush();
    }
    if(wglSwap) wglSwap(hdc);
    frame++; Sleep(16);
  }
}
