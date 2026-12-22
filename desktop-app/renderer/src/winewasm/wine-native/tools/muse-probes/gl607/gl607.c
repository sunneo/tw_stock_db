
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
  HANDLE h=CreateFileA("gl607-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F3f pColor; static F2f pVert; static F1u pBegin; static FVoid pEnd;
static void quad(float x0,float y0,float x1,float y1){
  pBegin(7); pVert(x0,y0); pVert(x1,y0); pVert(x1,y1); pVert(x0,y1); pEnd(); }
static int approx(float a,float b){ float d=a-b; if(d<0)d=-d; return d<2.0f; }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLSELFB",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl607gl.dll");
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
  FRenderMode glRenderMode=(FRenderMode)GetProcAddress(gl,"glRenderMode");
  FSelBuf glSelectBuffer=(FSelBuf)GetProcAddress(gl,"glSelectBuffer");
  FFbBuf glFeedbackBuffer=(FFbBuf)GetProcAddress(gl,"glFeedbackBuffer");
  FVoid glInitNames=(FVoid)GetProcAddress(gl,"glInitNames");
  F1u glLoadName=(F1u)GetProcAddress(gl,"glLoadName");
  F1u glPushName=(F1u)GetProcAddress(gl,"glPushName");
  FVoid glPopName=(FVoid)GetProcAddress(gl,"glPopName");
  F1f glPassThrough=(F1f)GetProcAddress(gl,"glPassThrough");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FReadPix glReadPixels=(FReadPix)GetProcAddress(gl,"glReadPixels");
  F2f glRasterPos2f=(F2f)GetProcAddress(gl,"glRasterPos2f");
  FBitmap glBitmap=(FBitmap)GetProcAddress(gl,"glBitmap");
  FGenLists glGenLists=(FGenLists)GetProcAddress(gl,"glGenLists");
  FNewList glNewList=(FNewList)GetProcAddress(gl,"glNewList");
  FVoid glEndList=(FVoid)GetProcAddress(gl,"glEndList");
  F1u glCallList=(F1u)GetProcAddress(gl,"glCallList");
  logs("proc rm="); logi(glRenderMode!=NULL);
  logs(" sel="); logi(glSelectBuffer!=NULL);
  logs(" fb="); logi(glFeedbackBuffer!=NULL);
  logs(" pass="); logi(glPassThrough!=NULL);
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
  /* A: selection hits + names + partial clip + outside miss */
  { static DWORD sel[64]; int i,hits,ok=1,pos=0;
    DWORD expect[4]={10,20,40,50};
    for(i=0;i<64;i++)sel[i]=0xDEADBEEF;
    glSelectBuffer(64,sel);
    glRenderMode(0x1C02);
    glInitNames(); glPushName(10);
    quad(-0.9f,0.1f,-0.1f,0.9f);
    glLoadName(20); quad(0.1f,0.1f,0.9f,0.9f);
    glPushName(30); quad(2.0f,2.0f,3.0f,3.0f);
    glPopName(); glLoadName(40);
    pBegin(4); pVert(-0.9f,-0.9f); pVert(-0.1f,-0.9f); pVert(-0.5f,-0.1f); pEnd();
    glLoadName(50); quad(0.9f,-0.9f,1.5f,-0.1f);
    hits=glRenderMode(0x1C00);
    logs(" hits="); logi(hits);
    if(hits!=4)ok=0;
    for(i=0;i<4&&ok;i++){
      if(sel[pos]!=1)ok=0;
      if(sel[pos+1]<0x70000000u||sel[pos+1]>0x90000000u)ok=0;
      if(sel[pos+2]<sel[pos+1])ok=0;
      if(sel[pos+3]!=expect[i])ok=0;
      pos+=4; }
    logs(" selnames="); logi((int)sel[3]); logc(','); logi((int)sel[7]);
    logc(','); logi((int)sel[11]); logc(','); logi((int)sel[15]);
    passA=ok; }
  /* B: feedback tokens/coords/colors */
  { static float fb[256]; int n,ok=1;
    glFeedbackBuffer(256,0x0602,fb); /* 3D_COLOR */
    glRenderMode(0x1C01);
    glPassThrough(7.5f);
    pColor(1,0,0);
    pBegin(4); pVert(-0.5f,-0.5f); pVert(0.5f,-0.5f); pVert(0,0.5f); pEnd();
    pColor(0,1,0);
    pBegin(3); pVert(-0.5f,0.5f); pVert(0,0); pVert(0.5f,0.5f); pEnd();
    pBegin(0); pVert(0,0); pEnd();
    glRasterPos2f(-0.5f,-0.5f);
    { static BYTE bm[1]={0xFF}; glBitmap(8,1,0,0,0,0,bm); }
    n=glRenderMode(0x1C00);
    logs(" fbn="); logi(n);
    if(n!=71)ok=0;
    if((int)fb[0]!=0x0700||!approx(fb[1],7.5f))ok=0;
    if((int)fb[2]!=0x0703||(int)fb[3]!=3)ok=0;
    if(!approx(fb[4],160)||!approx(fb[5],120))ok=0;
    if(fb[6]<0.49f||fb[6]>0.51f||fb[7]<0.99f)ok=0;
    if((int)fb[25]!=0x0702)ok=0;
    if((int)fb[40]!=0x0707)ok=0;
    if((int)fb[55]!=0x0701)ok=0;
    if((int)fb[63]!=0x0704)ok=0;
    if(!approx(fb[64],160)||!approx(fb[65],120))ok=0;
    passB=ok; }
  /* C: queries, overflow, display-list name ops */
  { int v=0,ok=1,hits,n;
    static DWORD small[2]; static float smallf[4];
    static DWORD sel2[32];
    glGetIntegerv(0x0C40,&v); if(v!=0x1C00)ok=0;
    glGetIntegerv(0x0D37,&v); if(v<64)ok=0;
    glSelectBuffer(2,small); glRenderMode(0x1C02);
    glInitNames(); glPushName(1); glPushName(2);
    glGetIntegerv(0x0D70,&v); if(v!=2)ok=0;
    glGetIntegerv(0x0C40,&v); if(v!=0x1C02)ok=0;
    quad(-0.5f,-0.5f,0.5f,0.5f);
    hits=glRenderMode(0x1C00);
    logs(" ovhits="); logi(hits);
    if(hits!=-1)ok=0;
    glFeedbackBuffer(4,0x0600,smallf); glRenderMode(0x1C01);
    pBegin(4); pVert(-0.5f,-0.5f); pVert(0.5f,-0.5f); pVert(0,0.5f); pEnd();
    n=glRenderMode(0x1C00);
    logs(" ovfb="); logi(n);
    if(n>=0)ok=0;
    { DWORD list=glGenLists(1);
      glNewList(list,0x1300);
      glInitNames(); glPushName(77);
      quad(0.1f,-0.9f,0.9f,-0.1f);
      glEndList();
      glSelectBuffer(32,sel2); glRenderMode(0x1C02);
      glCallList(list);
      hits=glRenderMode(0x1C00);
      logs(" dlhits="); logi(hits); logs(" dlname="); logi((int)sel2[3]);
      if(hits!=1||sel2[3]!=77)ok=0; }
    passC=ok; }
  /* D: framebuffer preserved in select/feedback */
  { BYTE px1[4],px2[4]; static DWORD sel3[32]; static float fb3[64];
    glClearColor(0,0,0,1); glClear(0x4000);
    pColor(1,0,1); quad(-0.1f,-0.1f,0.1f,0.1f);
    glReadPixels(320,240,1,1,0x1908,0x1401,px1);
    glSelectBuffer(32,sel3); glRenderMode(0x1C02);
    glClearColor(0,1,0,1); glClear(0x4000);
    glInitNames(); glPushName(5); quad(-1,-1,1,1);
    glRenderMode(0x1C00);
    glFeedbackBuffer(64,0x0600,fb3); glRenderMode(0x1C01);
    glClearColor(0,0,1,1); glClear(0x4000);
    quad(-1,-1,1,1);
    glRenderMode(0x1C00);
    glReadPixels(320,240,1,1,0x1908,0x1401,px2);
    logs(" px="); logi(px1[0]); logc(','); logi(px1[1]); logc(','); logi(px1[2]);
    logs("->"); logi(px2[0]); logc(','); logi(px2[1]); logc(','); logi(px2[2]);
    passD=(px1[0]>200&&px1[1]<55&&px1[2]>200&&
           px2[0]==px1[0]&&px2[1]==px1[1]&&px2[2]==px1[2]); }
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
