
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
typedef void (WINAPI *F4u)(DWORD,DWORD,DWORD,DWORD);
typedef void (WINAPI *F3ub)(BYTE,BYTE,BYTE);
typedef void (WINAPI *F1f)(float);
typedef void (WINAPI *FFogi)(DWORD,int);
typedef void (WINAPI *F2i)(int,int);
typedef void (WINAPI *FParFV)(DWORD,const float*);
typedef void (WINAPI *FMultiArr)(DWORD,const int*,const int*,int);
typedef void (WINAPI *FMultiEl)(DWORD,const int*,DWORD,const void*const*,int);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl652-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL652",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl652gl.dll");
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
  F4u glBlendFuncSeparate=(F4u)GetProcAddress(gl,"glBlendFuncSeparate");
  F3ub glSecondaryColor3ub=(F3ub)GetProcAddress(gl,"glSecondaryColor3ub");
  F3f glSecondaryColor3f=(F3f)GetProcAddress(gl,"glSecondaryColor3f");
  F1f glFogCoordf=(F1f)GetProcAddress(gl,"glFogCoordf");
  FFogi glFogi=(FFogi)GetProcAddress(gl,"glFogi");
  F2i glWindowPos2i=(F2i)GetProcAddress(gl,"glWindowPos2i");
  FParFV glPointParameterfv=(FParFV)GetProcAddress(gl,"glPointParameterfv");
  F1f glPointSize=(F1f)GetProcAddress(gl,"glPointSize");
  FMultiArr glMultiDrawArrays=(FMultiArr)GetProcAddress(gl,"glMultiDrawArrays");
  FMultiEl glMultiDrawElements=(FMultiEl)GetProcAddress(gl,"glMultiDrawElements");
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
  if(!glBlendFuncSeparate||!glSecondaryColor3ub||!glFogCoordf||
     !glWindowPos2i||!glPointParameterfv||!glMultiDrawArrays||
     !glMultiDrawElements)fail++;
  glGetIntegerv(0x84E2,&v); if(v!=4)fail++; /* MAX_TEXTURE_UNITS */
  glBlendFuncSeparate(0x0302,0x0303,1,0);
  glGetIntegerv(0x80C9,&v); if(v!=0x0302)fail++;
  glGetIntegerv(0x80CB,&v); if(v!=1)fail++;
  glGetIntegerv(0x80CA,&v); if(v!=0)fail++;
  glWindowPos2i(100,50);
  { float rp[4]={0,0,0,0}; glGetFloatv(0x0B07,rp);
    if(rp[0]!=100||rp[1]!=50)fail++; }
  { static float att[3]={1,0.5f,0.25f}; float rb[3]={0,0,0};
    glPointParameterfv(0x8129,att); glGetFloatv(0x8129,rb);
    if(rb[1]!=0.5f||rb[2]!=0.25f)fail++;
    att[1]=0; att[2]=0; glPointParameterfv(0x8129,att); }
  glSecondaryColor3f(0.25f,0.5f,0.75f);
  { float sc[3]={0,0,0}; glGetFloatv(0x8459,sc);
    if(sc[0]!=0.25f||sc[2]!=0.75f)fail++; }
  glSecondaryColor3f(0,0,0);
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glDisable(0x0DE1); /* texture off */
    /* TL secondary: black primary + green secondary = green */
    glColor3f(0,0,0); glSecondaryColor3ub(0,255,0);
    quad(-0.9f,0.1f,-0.1f,0.9f);
    glSecondaryColor3f(0,0,0);
    /* TR blend separate: blue base, red a=0.5 SRC_ALPHA/1-SRC_ALPHA
       rgb -> (128,0,128) */
    glColor3f(0,0,1); quad(0.1f,0.1f,0.9f,0.9f);
    glEnable(0x0BE2); /* BLEND */
    glBlendFuncSeparate(0x0302,0x0303,1,0);
    { F4f c4=(F4f)GetProcAddress(gl,"glColor4f"); c4(1,0,0,0.5f); }
    quad(0.1f,0.1f,0.9f,0.9f);
    glDisable(0x0BE2);
    /* BL fog coord: linear 0..10 white fog, coord 5, black -> gray */
    glColor3f(0,0,0);
    glEnable(0x0B60); /* FOG */
    glFogi(0x0B65,0x0802); /* LINEAR */
    { FParFV ff=(FParFV)GetProcAddress(gl,"glFogfv");
      static float fc[4]={1,1,1,1}; ff(0x0B66,fc); }
    { FFogi fi=(FFogi)GetProcAddress(gl,"glFogi"); (void)fi; }
    { typedef void (WINAPI *FFogf)(DWORD,float);
      FFogf gf=(FFogf)GetProcAddress(gl,"glFogf");
      gf(0x0B63,0); gf(0x0B64,10); }
    glFogi(0x8450,0x8451); /* source = FOG_COORDINATE */
    glFogCoordf(5);
    quad(-0.9f,-0.9f,-0.1f,-0.1f);
    glDisable(0x0B60); glFogi(0x8450,0x8452);
    /* BR multi draw elements: yellow quad from 2 triangles */
    glColor3f(1,1,0);
    { static float verts[8]={0.1f,-0.9f, 0.9f,-0.9f, 0.9f,-0.1f, 0.1f,-0.1f};
      static unsigned short idx[6]={0,1,2,0,2,3};
      static int counts[2]={3,3};
      const void* ptrs[2]; ptrs[0]=idx; ptrs[1]=idx+3;
      glEnableClientState(0x8074);
      glVertexPointer(2,0x1406,0,verts);
      glMultiDrawElements(4,counts,0x1403,ptrs,2);
      glDisableClientState(0x8074); }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
