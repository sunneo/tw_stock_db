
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
typedef void (WINAPI *FViewport)(int,int,int,int);
typedef void (WINAPI *FGetI)(DWORD,int*);
typedef void (WINAPI *FVoid)(void);
typedef void (WINAPI *FGenTex)(int,DWORD*);
typedef void (WINAPI *FBindTex)(DWORD,DWORD);
typedef void (WINAPI *FTexImg)(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FTexParI)(DWORD,DWORD,int);
typedef void (WINAPI *FTexEnvI)(DWORD,DWORD,int);
typedef void (WINAPI *FMulti2)(DWORD,float,float);
typedef void (WINAPI *FPixStore)(DWORD,int);
typedef void (WINAPI *FTexPtr)(int,DWORD,int,const void*);
typedef void (WINAPI *FVertPtr)(int,DWORD,int,const void*);
typedef void (WINAPI *FDrawArr)(DWORD,int,int);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl647-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F1u pBegin; static FVoid pEnd; static F2f pVert,pTexC2;
static FMulti2 pMulti;
static void quad(float x0,float y0,float x1,float y1){
 pBegin(7);
 pTexC2(0,0); pMulti(0x84C1,0,0); pVert(x0,y0);
 pTexC2(1,0); pMulti(0x84C1,1,0); pVert(x1,y0);
 pTexC2(1,1); pMulti(0x84C1,1,1); pVert(x1,y1);
 pTexC2(0,1); pMulti(0x84C1,0,1); pVert(x0,y1); pEnd(); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GL647",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl647gl.dll");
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
  pVert=(F2f)GetProcAddress(gl,"glVertex2f");
  pTexC2=(F2f)GetProcAddress(gl,"glTexCoord2f");
  pBegin=(F1u)GetProcAddress(gl,"glBegin");
  pEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FGenTex glGenTextures=(FGenTex)GetProcAddress(gl,"glGenTextures");
  FBindTex glBindTexture=(FBindTex)GetProcAddress(gl,"glBindTexture");
  FTexImg glTexImage2D=(FTexImg)GetProcAddress(gl,"glTexImage2D");
  FTexParI glTexParameteri=(FTexParI)GetProcAddress(gl,"glTexParameteri");
  FTexEnvI glTexEnvi=(FTexEnvI)GetProcAddress(gl,"glTexEnvi");
  FPixStore glPixelStorei=(FPixStore)GetProcAddress(gl,"glPixelStorei");
  F1u glActiveTexture=(F1u)GetProcAddress(gl,"glActiveTexture");
  F1u glClientActiveTexture=(F1u)GetProcAddress(gl,"glClientActiveTexture");
  pMulti=(FMulti2)GetProcAddress(gl,"glMultiTexCoord2f");
  F1u glEnableClientState=(F1u)GetProcAddress(gl,"glEnableClientState");
  F1u glDisableClientState=(F1u)GetProcAddress(gl,"glDisableClientState");
  FTexPtr glTexCoordPointer=(FTexPtr)GetProcAddress(gl,"glTexCoordPointer");
  FVertPtr glVertexPointer=(FVertPtr)GetProcAddress(gl,"glVertexPointer");
  FDrawArr glDrawArrays=(FDrawArr)GetProcAddress(gl,"glDrawArrays");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fail=0; int v=0;
  if(!glActiveTexture||!glClientActiveTexture||!pMulti)fail++;
  glGetIntegerv(0x84E2,&v); if(v!=4)fail++; logs(" maxunits="); logi(v);
  DWORD tex[3]; glGenTextures(3,tex);
  static BYTE red[12],grn[12],blu[12]; int i;
  for(i=0;i<4;i++){ red[i*3]=255;red[i*3+1]=0;red[i*3+2]=0;
    grn[i*3]=0;grn[i*3+1]=255;grn[i*3+2]=0;
    blu[i*3]=0;blu[i*3+1]=0;blu[i*3+2]=255; }
  glPixelStorei(0x0CF5,1);
  /* unit0: red, REPLACE; unit1: green, ADD */
  glActiveTexture(0x84C0); glEnable(0x0DE1);
  glBindTexture(0x0DE1,tex[0]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,red);
  glTexEnvi(0x2300,0x2200,0x1E01);
  glActiveTexture(0x84C1); glEnable(0x0DE1);
  glBindTexture(0x0DE1,tex[1]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,grn);
  glTexEnvi(0x2300,0x2200,0x0104);
  v=0; glGetIntegerv(0x84E0,&v); if(v!=0x84C1)fail++; logs(" active="); logi(v);
  v=0; glGetIntegerv(0x8069,&v); if(v!=(int)tex[1])fail++; logs(" bind1="); logi(v);
  glActiveTexture(0x84C0);
  v=0; glGetIntegerv(0x8069,&v); if(v!=(int)tex[0])fail++; logs(" bind0="); logi(v);
  logs(" fail="); logi(fail); logc('\n'); logflush();
  static float verts[8]={0.1f,-0.9f, 0.9f,-0.9f, 0.9f,-0.1f, 0.1f,-0.1f};
  static float tcs[8]={0,0, 1,0, 1,1, 0,1};
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    /* TL: unit0 REPLACE red + unit1 ADD green = yellow */
    glActiveTexture(0x84C0); glEnable(0x0DE1); glBindTexture(0x0DE1,tex[0]);
    glTexEnvi(0x2300,0x2200,0x1E01);
    glActiveTexture(0x84C1); glEnable(0x0DE1); glBindTexture(0x0DE1,tex[1]);
    glTexEnvi(0x2300,0x2200,0x0104);
    glActiveTexture(0x84C0);
    quad(-0.9f,0.1f,-0.1f,0.9f);
    /* TR: unit1 disabled -> red only */
    glActiveTexture(0x84C1); glDisable(0x0DE1); glActiveTexture(0x84C0);
    quad(0.1f,0.1f,0.9f,0.9f);
    /* BL: unit0 disabled, unit1 REPLACE green (MultiTexCoord) */
    glDisable(0x0DE1);
    glActiveTexture(0x84C1); glEnable(0x0DE1); glTexEnvi(0x2300,0x2200,0x1E01);
    glActiveTexture(0x84C0);
    quad(-0.9f,-0.9f,-0.1f,-0.1f);
    /* BR: vertex arrays both units: unit0 REPLACE red + unit1 ADD blue
       = magenta; blue bound on unit1 */
    glEnable(0x0DE1); glBindTexture(0x0DE1,tex[0]);
    glTexEnvi(0x2300,0x2200,0x1E01);
    glActiveTexture(0x84C1); glEnable(0x0DE1); glBindTexture(0x0DE1,tex[2]);
    glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,blu);
    glTexEnvi(0x2300,0x2200,0x0104);
    glActiveTexture(0x84C0);
    glClientActiveTexture(0x84C0);
    glEnableClientState(0x8078); glTexCoordPointer(2,0x1406,0,tcs);
    glClientActiveTexture(0x84C1);
    glEnableClientState(0x8078); glTexCoordPointer(2,0x1406,0,tcs);
    glEnableClientState(0x8074); glVertexPointer(2,0x1406,0,verts);
    glDrawArrays(7,0,4);
    glDisableClientState(0x8074);
    glClientActiveTexture(0x84C1); glDisableClientState(0x8078);
    glClientActiveTexture(0x84C0); glDisableClientState(0x8078);
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
