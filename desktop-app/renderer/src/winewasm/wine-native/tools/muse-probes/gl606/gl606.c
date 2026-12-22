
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
typedef void (WINAPI *FMap1)(DWORD,float,float,int,int,const float*);
typedef void (WINAPI *FMap2)(DWORD,float,float,int,int,float,float,int,int,const float*);
typedef void (WINAPI *FGrid1)(int,float,float);
typedef void (WINAPI *FGrid2)(int,float,float,int,float,float);
typedef void (WINAPI *FMesh1)(DWORD,int,int);
typedef void (WINAPI *FMesh2)(DWORD,int,int,int,int);
typedef void (WINAPI *FGetMap)(DWORD,DWORD,float*);
typedef int (WINAPI *FIsEn)(DWORD);
typedef DWORD (WINAPI *FGenLists)(int);
typedef void (WINAPI *FNewList)(DWORD,DWORD);
typedef void (WINAPI *FVoid)(void);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl606-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
/* A TL patch corners (u=x, v=y) */
static float patchA[4][3]={{-0.9f,0.1f,0},{-0.1f,0.1f,0},{-0.9f,0.9f,0},{-0.1f,0.9f,0}};
static float patchB[4][3]={{0.1f,0.1f,0},{0.9f,0.1f,0},{0.1f,0.9f,0},{0.9f,0.9f,0}};
static float colB[4][4]={{0,1,0,1},{0,1,0,1},{0,1,0,1},{0,1,0,1}};
static float curveC[4][3]={{-0.9f,-0.9f,0},{-0.9f,-0.1f,0},{-0.1f,-0.1f,0},{-0.1f,-0.9f,0}};
static float patchD[4][4]={{0.2f,-1.8f,0,2},{1.8f,-1.8f,0,2},{0.2f,-0.2f,0,2},{1.8f,-0.2f,0,2}};
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLEVAL",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl606gl.dll");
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
  FMap1 glMap1f=(FMap1)GetProcAddress(gl,"glMap1f");
  FMap2 glMap2f=(FMap2)GetProcAddress(gl,"glMap2f");
  FGrid1 glMapGrid1f=(FGrid1)GetProcAddress(gl,"glMapGrid1f");
  FGrid2 glMapGrid2f=(FGrid2)GetProcAddress(gl,"glMapGrid2f");
  F1f glEvalCoord1f=(F1f)GetProcAddress(gl,"glEvalCoord1f");
  FMesh1 glEvalMesh1=(FMesh1)GetProcAddress(gl,"glEvalMesh1");
  FMesh2 glEvalMesh2=(FMesh2)GetProcAddress(gl,"glEvalMesh2");
  FGetMap glGetMapfv=(FGetMap)GetProcAddress(gl,"glGetMapfv");
  FIsEn glIsEnabled=(FIsEn)GetProcAddress(gl,"glIsEnabled");
  FGenLists glGenLists=(FGenLists)GetProcAddress(gl,"glGenLists");
  FNewList glNewList=(FNewList)GetProcAddress(gl,"glNewList");
  FVoid glEndList=(FVoid)GetProcAddress(gl,"glEndList");
  F1u glCallList=(F1u)GetProcAddress(gl,"glCallList");
  logs("proc map1="); logi(glMap1f!=NULL);
  logs(" map2="); logi(glMap2f!=NULL);
  logs(" eval1="); logi(glEvalCoord1f!=NULL);
  logs(" mesh2="); logi(glEvalMesh2!=NULL);
  logs(" getmap="); logi(glGetMapfv!=NULL);
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  /* record A (red TL) into a display list: Map2+grid+EvalMesh2 FILL */
  DWORD list=glGenLists(1);
  glNewList(list,0x1300); /* COMPILE */
  glColor3f(1,0,0);
  glMap2f(0x0DB7,0,1,3,2,0,1,6,2,&patchA[0][0]); /* MAP2_VERTEX_3 */
  glEnable(0x0DB7);
  glMapGrid2f(4,0,1,4,0,1);
  glEvalMesh2(0x1B02,0,4,0,4); /* FILL */
  glDisable(0x0DB7);
  glEndList();
  logs(" isenDB7after="); logi(glIsEnabled(0x0DB7));
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    glClearColor(0,0,0,1); glClear(0x4000);
    glCallList(list); /* A red TL via display list */
    /* B TR green: color map overrides current red */
    glColor3f(1,0,0);
    glMap2f(0x0DB7,0,1,3,2,0,1,6,2,&patchB[0][0]);
    glMap2f(0x0DB6,0,1,4,2,0,1,8,2,&colB[0][0]); /* MAP2_COLOR_4 */
    glEnable(0x0DB7); glEnable(0x0DB6);
    glMapGrid2f(4,0,1,4,0,1);
    glEvalMesh2(0x1B02,0,4,0,4);
    glDisable(0x0DB6); glDisable(0x0DB7);
    /* C BL blue: Map1 cubic Bezier arch, triangle fan + EvalCoord1 */
    glColor3f(0,0,1);
    glMap1f(0x0D97,0,1,3,4,&curveC[0][0]); /* MAP1_VERTEX_3 */
    glEnable(0x0D97);
    glBegin(0x0006); /* TRIANGLE_FAN */
    glVertex2f(-0.5f,-0.9f);
    { int i; for(i=0;i<=20;i++) glEvalCoord1f(i*0.05f); }
    glEnd();
    glDisable(0x0D97);
    /* D BR yellow: Map2 VERTEX_4 (w=2) + AUTO_NORMAL */
    glColor3f(1,1,0);
    glMap2f(0x0DB8,0,1,4,2,0,1,8,2,&patchD[0][0]); /* MAP2_VERTEX_4 */
    glEnable(0x0DB8); glEnable(0x0D80); /* AUTO_NORMAL */
    glMapGrid2f(4,0,1,4,0,1);
    glEvalMesh2(0x1B02,0,4,0,4);
    glDisable(0x0DB8); glDisable(0x0D80);
    if(frame==0){
      float coeff[12]; z(coeff,sizeof(coeff));
      glGetMapfv(0x0D97,0x0A00,coeff); /* COEFF */
      logs(" coeff0x10="); logi((int)(coeff[0]*10));
      logs(" coeff9x10="); logi((int)(coeff[9]*10));
      float ord[2]; z(ord,sizeof(ord));
      glGetMapfv(0x0DB8,0x0A01,ord); /* ORDER */
      logs(" ordD="); logi((int)ord[0]); logc(','); logi((int)ord[1]);
      logc('\n'); logflush();
    }
    if(wglSwap) wglSwap(hdc);
    frame++;
    Sleep(16);
  }
}
