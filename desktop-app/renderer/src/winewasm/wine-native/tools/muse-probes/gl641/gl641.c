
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
typedef void (WINAPI *FTexImg3)(DWORD,int,int,int,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FTexSub3)(DWORD,int,int,int,int,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FCopyImg)(DWORD,int,DWORD,int,int,int,int,int);
typedef void (WINAPI *FCopySub)(DWORD,int,int,int,int,int,int,int);
typedef void (WINAPI *FCopySub3)(DWORD,int,int,int,int,int,int,int,int);
typedef void (WINAPI *FTexParI)(DWORD,DWORD,int);
typedef void (WINAPI *FGetTexParFv)(DWORD,DWORD,float*);
typedef void (WINAPI *FGetTexLvl)(DWORD,int,DWORD,int*);
typedef void (WINAPI *FPixStore)(DWORD,int);
typedef const char* (WINAPI *FGetS)(DWORD);
typedef DWORD (WINAPI *FGenList)(int);
typedef void (WINAPI *FNewList)(DWORD,DWORD);
typedef void (WINAPI *FCallList)(DWORD);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl641-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F1u pBegin; static FVoid pEnd; static F2f pVert; static F3f pTexC3;
static void tquad3(float x0,float y0,float x1,float y1,float r){
 pBegin(7);
 pTexC3(0,0,r); pVert(x0,y0); pTexC3(1,0,r); pVert(x1,y0);
 pTexC3(1,1,r); pVert(x1,y1); pTexC3(0,1,r); pVert(x0,y1); pEnd(); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GL641",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl641gl.dll");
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
  pTexC3=(F3f)GetProcAddress(gl,"glTexCoord3f");
  pBegin=(F1u)GetProcAddress(gl,"glBegin");
  pEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FGenTex glGenTextures=(FGenTex)GetProcAddress(gl,"glGenTextures");
  FBindTex glBindTexture=(FBindTex)GetProcAddress(gl,"glBindTexture");
  FTexImg3 glTexImage3D=(FTexImg3)GetProcAddress(gl,"glTexImage3D");
  FTexSub3 glTexSubImage3D=(FTexSub3)GetProcAddress(gl,"glTexSubImage3D");
  FCopyImg glCopyTexImage2D=(FCopyImg)GetProcAddress(gl,"glCopyTexImage2D");
  FCopySub glCopyTexSubImage2D=(FCopySub)GetProcAddress(gl,"glCopyTexSubImage2D");
  FCopySub3 glCopyTexSubImage3D=(FCopySub3)GetProcAddress(gl,"glCopyTexSubImage3D");
  FTexParI glTexParameteri=(FTexParI)GetProcAddress(gl,"glTexParameteri");
  FGetTexParFv glGetTexParameterfv=(FGetTexParFv)GetProcAddress(gl,"glGetTexParameterfv");
  FGetTexLvl glGetTexLevelParameteriv=(FGetTexLvl)GetProcAddress(gl,"glGetTexLevelParameteriv");
  FPixStore glPixelStorei=(FPixStore)GetProcAddress(gl,"glPixelStorei");
  FGetS glGetString=(FGetS)GetProcAddress(gl,"glGetString");
  FGenList glGenLists=(FGenList)GetProcAddress(gl,"glGenLists");
  FNewList glNewList=(FNewList)GetProcAddress(gl,"glNewList");
  FCallList glCallList=(FCallList)GetProcAddress(gl,"glCallList");
  FVoid glEndList=(FVoid)GetProcAddress(gl,"glEndList");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fail=0; int v=0;
  if(!glTexImage3D||!glTexSubImage3D||!glCopyTexImage2D||!glCopyTexSubImage2D||!glCopyTexSubImage3D)fail++;
  const char*ver=glGetString(0x1F02);
  if(!ver||ver[0]!='1'||ver[1]!='.'||ver[2]!='2')fail++;
  logs("ver="); logs(ver?ver:"null");
  glGetIntegerv(0x8073,&v); if(v!=256)fail++; logs(" max3d="); logi(v);
  DWORD tex[4]; glGenTextures(4,tex);
  /* tex0 3D 2x2x2 RGB: skip-image junk white, slice0 red, slice1 green.
     Upload inside COMPILE_AND_EXECUTE list, then CallList re-upload. */
  static BYTE vol[36];
  int i; for(i=0;i<12;i++){ vol[i*3]=255; vol[i*3+1]=255; vol[i*3+2]=255; }
  for(i=4;i<8;i++){ vol[i*3]=255; vol[i*3+1]=0; vol[i*3+2]=0; }
  for(i=8;i<12;i++){ vol[i*3]=0; vol[i*3+1]=255; vol[i*3+2]=0; }
  glPixelStorei(0x0CF5,1);
  glPixelStorei(0x806D,1); glPixelStorei(0x806E,2);
  DWORD list=glGenLists(1);
  glNewList(list,0x1301);
  glBindTexture(0x806F,tex[0]);
  glTexParameteri(0x806F,0x2800,0x2600); glTexParameteri(0x806F,0x2801,0x2600);
  glTexParameteri(0x806F,0x2802,0x812F); glTexParameteri(0x806F,0x2803,0x812F);
  glTexParameteri(0x806F,0x8072,0x812F);
  glTexImage3D(0x806F,0,0x1907,2,2,2,0,0x1907,0x1401,vol);
  glEndList();
  glCallList(list);
  glPixelStorei(0x806D,0); glPixelStorei(0x806E,0);
  /* replace slice1 with blue via TexSubImage3D */
  static BYTE blue[12]; for(i=0;i<4;i++){ blue[i*3]=0; blue[i*3+1]=0; blue[i*3+2]=255; }
  glBindTexture(0x806F,tex[0]);
  glTexSubImage3D(0x806F,0,0,0,1,2,2,1,0x1907,0x1401,blue);
  v=0; glGetIntegerv(0x806A,&v); if(v!=(int)tex[0])fail++; logs(" bind3d="); logi(v);
  float wg=0; glGetTexParameterfv(0x806F,0x8072,&wg);
  if((int)wg!=0x812F)fail++; logs(" wrapR="); logi((int)wg);
  v=0; glGetTexLevelParameteriv(0x806F,0,0x8071,&v);
  if(v!=2)fail++; logs(" depth="); logi(v);
  /* tex2 2D via CopyTexImage2D (yellow) then CopyTexSubImage2D (cyan) */
  glClearColor(1,1,0,1); glClear(0x4000);
  glBindTexture(0x0DE1,tex[2]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glCopyTexImage2D(0x0DE1,0,0x1908,0,0,64,64,0);
  glClearColor(0,1,1,1); glClear(0x4000);
  glCopyTexSubImage2D(0x0DE1,0,0,0,0,0,64,64);
  /* tex3 3D black slices; CopyTexSubImage3D slice1 from magenta fb */
  static BYTE blk[24]; z(blk,24);
  glBindTexture(0x806F,tex[3]);
  glTexParameteri(0x806F,0x2800,0x2600); glTexParameteri(0x806F,0x2801,0x2600);
  glTexImage3D(0x806F,0,0x1907,2,2,2,0,0x1907,0x1401,blk);
  glClearColor(1,0,1,1); glClear(0x4000);
  glCopyTexSubImage3D(0x806F,0,0,0,1,0,0,2,2);
  v=0; glGetIntegerv(0x806A,&v); if(v!=(int)tex[3])fail+=10; logs(" bind3dSetup="); logi(v); logs(" tex3="); logi((int)tex[3]); logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    glBindTexture(0x806F,tex[3]); v=0; glGetIntegerv(0x806A,&v);
    if(fail) glClearColor(1,0,0,1); else if(v==(int)tex[3]) glClearColor(0,0,0.5f,1); else glClearColor(0,1,0,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    glDisable(0x0DE1); glEnable(0x806F);
    glBindTexture(0x806F,tex[0]);
    tquad3(-0.9f,0.1f,-0.1f,0.9f,0.75f);   /* TL slice1 blue */
    tquad3(0.1f,0.1f,0.9f,0.9f,0.25f);     /* TR slice0 red */
    glDisable(0x806F); glEnable(0x0DE1);
    glBindTexture(0x0DE1,tex[2]);
    tquad3(-0.9f,-0.9f,-0.1f,-0.1f,0);     /* BL cyan copy */
    glDisable(0x0DE1); glEnable(0x806F);
    glBindTexture(0x806F,tex[3]);
    tquad3(0.1f,-0.9f,0.9f,-0.1f,0.75f);   /* BR magenta copy slice */
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
