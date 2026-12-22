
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
typedef void (WINAPI *FTexEnvFV)(DWORD,DWORD,const float*);
typedef void (WINAPI *FGetTexEnvI)(DWORD,DWORD,int*);
typedef void (WINAPI *FGetF)(DWORD,float*);
typedef void (WINAPI *FMatF)(const float*);
typedef void (WINAPI *FSampleCov)(float,int);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl649-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL649",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl649gl.dll");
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
  FTexEnvFV glTexEnvfv=(FTexEnvFV)GetProcAddress(gl,"glTexEnvfv");
  FGetTexEnvI glGetTexEnviv=(FGetTexEnvI)GetProcAddress(gl,"glGetTexEnviv");
  FGetF glGetFloatv=(FGetF)GetProcAddress(gl,"glGetFloatv");
  FMatF glLoadTransposeMatrixf=(FMatF)GetProcAddress(gl,"glLoadTransposeMatrixf");
  FMatF glLoadMatrixf=(FMatF)GetProcAddress(gl,"glLoadMatrixf");
  FSampleCov glSampleCoverage=(FSampleCov)GetProcAddress(gl,"glSampleCoverage");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fail=0; int v=0;
  if(!glSampleCoverage||!glLoadTransposeMatrixf)fail++;
  DWORD tex[4]; glGenTextures(4,tex);
  static BYTE cA[12],cB[12],cC[12],cD[12]; int i;
  for(i=0;i<4;i++){
    cA[i*3]=255;cA[i*3+1]=0;cA[i*3+2]=0;          /* red */
    cB[i*3]=0;cB[i*3+1]=255;cB[i*3+2]=0;          /* green */
    cC[i*3]=255;cC[i*3+1]=128;cC[i*3+2]=128;      /* dot3 src */
    cD[i*3]=191;cD[i*3+1]=64;cD[i*3+2]=0; }       /* subtract src */
  glPixelStorei(0x0CF5,1);
  glActiveTexture(0x84C0); glEnable(0x0DE1);
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    /* TL ADD_SIGNED: red + const(0,.5,0) - .5 = (.5,0,0) */
    glColor3f(1,1,1);
    glBindTexture(0x0DE1,tex[0]);
    glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,cA);
    { static float ec[4]={0,0.5f,0,1}; glTexEnvfv(0x2300,0x2201,ec); }
    glTexEnvi(0x2300,0x2200,0x1E01); /* diag REPLACE */
    glTexEnvi(0x2300,0x8571,0x8574); /* COMBINE_RGB=ADD_SIGNED */
    glTexEnvi(0x2300,0x8580,0x1702); /* SRC0=TEXTURE */
    glTexEnvi(0x2300,0x8581,0x8576); /* SRC1=CONSTANT */
    glTexEnvi(0x2300,0x8572,0x1E01); /* COMBINE_ALPHA=REPLACE */
    glTexEnvi(0x2300,0x8588,0x1702);
    { float sc=1; glTexEnvfv(0x2300,0x8573,&sc); }
    quad(-0.9f,0.1f,-0.1f,0.9f);
    /* TR INTERPOLATE: green*.5 + const blue(.5 alpha)*.5 = (0,.5,.5) */
    glBindTexture(0x0DE1,tex[1]);
    glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,cB);
    { static float ec[4]={0,0,1,0.5f}; glTexEnvfv(0x2300,0x2201,ec); }
    glTexEnvi(0x2300,0x8571,0x8575); /* INTERPOLATE */
    glTexEnvi(0x2300,0x8582,0x8576); /* SRC2_RGB=CONSTANT */
    glTexEnvi(0x2300,0x858A,0x8576); /* SRC2_ALPHA=CONSTANT */
    glTexEnvi(0x2300,0x859A,0x0302); /* OPERAND2_ALPHA=SRC_ALPHA */
    quad(0.1f,0.1f,0.9f,0.9f);
    /* BL DOT3_RGB: tex(1,.5,.5) . primary(1,.5,.5) -> 1 white */
    glColor3f(1,0.5f,0.5f);
    glBindTexture(0x0DE1,tex[2]);
    glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,cC);
    glTexEnvi(0x2300,0x8571,0x86AE); /* DOT3_RGB */
    glTexEnvi(0x2300,0x8581,0x8577); /* SRC1=PRIMARY_COLOR */
    quad(-0.9f,-0.9f,-0.1f,-0.1f);
    /* BR SUBTRACT x2: ((.75,.25,0)-(.25,0,0))*2 = (1,.5,0) */
    glColor3f(1,1,1);
    glBindTexture(0x0DE1,tex[3]);
    glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x1401,cD);
    { static float ec[4]={0.25f,0,0,1}; glTexEnvfv(0x2300,0x2201,ec); }
    glTexEnvi(0x2300,0x8571,0x84E7); /* SUBTRACT */
    glTexEnvi(0x2300,0x8581,0x8576); /* SRC1=CONSTANT */
    { float sc=2; glTexEnvfv(0x2300,0x8573,&sc); }
    quad(0.1f,-0.9f,0.9f,-0.1f);
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
