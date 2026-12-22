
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
typedef void (WINAPI *F1u)(DWORD);
typedef void (WINAPI *F0)(void);
typedef void (WINAPI *FViewport)(int,int,int,int);
typedef DWORD (WINAPI *FGenLists)(int);
typedef void (WINAPI *FNewList)(DWORD,DWORD);
typedef void (WINAPI *FDelLists)(DWORD,int);
typedef int (WINAPI *FIsList)(DWORD);
typedef void (WINAPI *FCallLists)(int,DWORD,const void*);
typedef void (WINAPI *FPtr)(int,DWORD,int,const void*);
typedef void (WINAPI *FDrawArrays)(DWORD,int,int);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int slen(const char*s){ int n=0; while(s[n])n++; return n; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl600-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
/* L3 blue quad BL via vertex arrays; mutated after compile */
static float posB[4][2]={{-0.9f,-0.9f},{-0.1f,-0.9f},{-0.1f,-0.1f},{-0.9f,-0.1f}};
static float colB[4][3]={{0,0,1},{0,0,1},{0,0,1},{0,0,1}};
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLDL",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl600gl.dll");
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
  F1u glBegin=(F1u)GetProcAddress(gl,"glBegin");
  F0 glEnd=(F0)GetProcAddress(gl,"glEnd");
  F3f glVertex3f=(F3f)GetProcAddress(gl,"glVertex3f");
  F3f glTranslatef=(F3f)GetProcAddress(gl,"glTranslatef");
  F0 glPushMatrix=(F0)GetProcAddress(gl,"glPushMatrix");
  F0 glPopMatrix=(F0)GetProcAddress(gl,"glPopMatrix");
  FGenLists glGenLists=(FGenLists)GetProcAddress(gl,"glGenLists");
  FNewList glNewList=(FNewList)GetProcAddress(gl,"glNewList");
  F0 glEndList=(F0)GetProcAddress(gl,"glEndList");
  F1u glCallList=(F1u)GetProcAddress(gl,"glCallList");
  FCallLists glCallLists=(FCallLists)GetProcAddress(gl,"glCallLists");
  FDelLists glDeleteLists=(FDelLists)GetProcAddress(gl,"glDeleteLists");
  FIsList glIsList=(FIsList)GetProcAddress(gl,"glIsList");
  F1u glListBase=(F1u)GetProcAddress(gl,"glListBase");
  F1u glEnableCS=(F1u)GetProcAddress(gl,"glEnableClientState");
  FPtr glVertexPointer=(FPtr)GetProcAddress(gl,"glVertexPointer");
  FPtr glColorPointer=(FPtr)GetProcAddress(gl,"glColorPointer");
  FDrawArrays glDrawArrays=(FDrawArrays)GetProcAddress(gl,"glDrawArrays");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  DWORD base=glGenLists(5);
  logs("base="); logi((int)base);
  logs(" isBefore="); logi(glIsList(base));
  /* L0 first magenta, then redefined red TL quad (COMPILE only) */
  glNewList(base+0,0x1300);
  glColor3f(1,0,1); glBegin(0x0007);
  glVertex3f(-0.9f,0.1f,0); glVertex3f(-0.1f,0.1f,0);
  glVertex3f(-0.1f,0.9f,0); glVertex3f(-0.9f,0.9f,0);
  glEnd(); glEndList();
  glNewList(base+0,0x1300);
  glColor3f(1,0,0); glBegin(0x0007);
  glVertex3f(-0.9f,0.1f,0); glVertex3f(-0.1f,0.1f,0);
  glVertex3f(-0.1f,0.9f,0); glVertex3f(-0.9f,0.9f,0);
  glEnd(); glEndList();
  logs(" isAfter="); logi(glIsList(base));
  /* L2 inner green quad centered; L1 = push/translate/call L2/pop (TR) */
  glNewList(base+2,0x1300);
  glColor3f(0,1,0); glBegin(0x0007);
  glVertex3f(-0.4f,-0.4f,0); glVertex3f(0.4f,-0.4f,0);
  glVertex3f(0.4f,0.4f,0); glVertex3f(-0.4f,0.4f,0);
  glEnd(); glEndList();
  glNewList(base+1,0x1300);
  glPushMatrix(); glTranslatef(0.5f,0.5f,0);
  glCallList(base+2);
  glPopMatrix(); glEndList();
  /* L3 blue BL via DrawArrays inside COMPILE_AND_EXECUTE */
  glEnableCS(0x8074); glEnableCS(0x8076);
  glVertexPointer(2,0x1406,0,posB);
  glColorPointer(3,0x1406,0,colB);
  glNewList(base+3,0x1301);
  glDrawArrays(0x0007,0,4);
  glEndList();
  /* mutate arrays after compile: replay must keep BL blue */
  posB[0][0]=0.1f; posB[1][0]=0.9f; posB[2][0]=0.9f; posB[3][0]=0.1f;
  colB[0][0]=1; colB[0][2]=0; colB[1][0]=1; colB[1][2]=0;
  colB[2][0]=1; colB[2][2]=0; colB[3][0]=1; colB[3][2]=0;
  /* L4 yellow BR, then deleted */
  glNewList(base+4,0x1300);
  glColor3f(1,1,0); glBegin(0x0007);
  glVertex3f(0.1f,-0.9f,0); glVertex3f(0.9f,-0.9f,0);
  glVertex3f(0.9f,-0.1f,0); glVertex3f(0.1f,-0.1f,0);
  glEnd(); glEndList();
  logs(" isL4="); logi(glIsList(base+4));
  glDeleteLists(base+4,1);
  logs(" isDeleted="); logi(glIsList(base+4));
  logc('\n'); logflush();
  DWORD t0=GetTickCount(); int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    DWORD el=((frame++/6)%6)*8; (void)t0;
    float br=0,bg=0,bb=0.5f;
    if(el<8){br=0.25f;bb=0;} else if(el<16){bg=0.25f;bb=0;}
    else if(el<24){bb=0.25f;} else if(el<32){br=0.25f;bg=0.25f;bb=0;}
    else if(el<40){br=0.25f;bb=0.25f;} else {bg=0.25f;bb=0.25f;}
    glClearColor(br,bg,bb,1); glClear(0x4000);
    if(el<8){ BYTE o[1]={0}; glListBase(0); glCallLists(1,0x1401,o); }
    else if(el<16){ BYTE o[1]={0}; glListBase(base); glCallLists(1,0x1401,o); }
    else if(el<24){ BYTE o[1]={1}; glListBase(0); glCallLists(1,0x1401,o); }
    else if(el<32){ BYTE o[1]={1}; glListBase(base); glCallLists(1,0x1401,o); }
    else if(el<40){ glCallList(base+0); }
    else { glCallList(base+1); }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
