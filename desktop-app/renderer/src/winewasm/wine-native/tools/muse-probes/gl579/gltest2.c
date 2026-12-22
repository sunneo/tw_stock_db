
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) HANDLE WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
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
typedef void (WINAPI *FOrtho)(double,double,double,double,double,double);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLMAT",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  F1u glBegin=(F1u)GetProcAddress(gl,"glBegin");
  FVoid glEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F3f glVertex3f=(F3f)GetProcAddress(gl,"glVertex3f");
  F2f glVertex2f=(F2f)GetProcAddress(gl,"glVertex2f");
  F3f glColor3f=(F3f)GetProcAddress(gl,"glColor3f");
  F1u glMatrixMode=(F1u)GetProcAddress(gl,"glMatrixMode");
  FVoid glLoadIdentity=(FVoid)GetProcAddress(gl,"glLoadIdentity");
  FVoid glPushMatrix=(FVoid)GetProcAddress(gl,"glPushMatrix");
  FVoid glPopMatrix=(FVoid)GetProcAddress(gl,"glPopMatrix");
  FOrtho glOrtho=(FOrtho)GetProcAddress(gl,"glOrtho");
  FOrtho glFrustum=(FOrtho)GetProcAddress(gl,"glFrustum");
  F3f glTranslatef=(F3f)GetProcAddress(gl,"glTranslatef");
  F3f glScalef=(F3f)GetProcAddress(gl,"glScalef");
  F4f glRotatef=(F4f)GetProcAddress(gl,"glRotatef");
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
    if(el<15){
      /* A: ortho pixel coords, red triangle centred */
      glClearColor(0,0,0.5f,1); glClear(0x4000|0x0100);
      glMatrixMode(0x1701); glLoadIdentity(); glOrtho(0,640,0,480,-1,1);
      glMatrixMode(0x1700); glLoadIdentity();
      glBegin(0x0004); glColor3f(1,0,0);
      glVertex2f(220,140); glVertex2f(420,140); glVertex2f(320,340);
      glEnd();
    } else if(el<30){
      /* B: identity proj, translate+scale, green triangle right of centre */
      glClearColor(0.5f,0,0,1); glClear(0x4000|0x0100);
      glMatrixMode(0x1701); glLoadIdentity();
      glMatrixMode(0x1700); glLoadIdentity();
      glTranslatef(0.5f,0,0); glScalef(0.5f,0.5f,1);
      glBegin(0x0004); glColor3f(0,1,0);
      glVertex3f(-0.5f,-0.5f,0); glVertex3f(0.5f,-0.5f,0); glVertex3f(0,0.5f,0);
      glEnd();
    } else {
      /* C: frustum + translate z, push/rotate180 yellow, pop, cyan small top */
      glClearColor(0,0.5f,0,1); glClear(0x4000|0x0100);
      glMatrixMode(0x1701); glLoadIdentity(); glFrustum(-1,1,-1,1,1,10);
      glMatrixMode(0x1700); glLoadIdentity(); glTranslatef(0,0,-2);
      glPushMatrix(); glRotatef(180,0,0,1);
      glBegin(0x0004); glColor3f(1,1,0);
      glVertex3f(-0.5f,-0.5f,0); glVertex3f(0.5f,-0.5f,0); glVertex3f(0,0.5f,0);
      glEnd();
      glPopMatrix();
      glBegin(0x0004); glColor3f(0,1,1);
      glVertex3f(-0.2f,0.6f,0); glVertex3f(0.2f,0.6f,0); glVertex3f(0,0.9f,0);
      glEnd();
    }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
