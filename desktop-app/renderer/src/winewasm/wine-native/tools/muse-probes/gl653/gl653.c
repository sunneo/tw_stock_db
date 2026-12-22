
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
  HANDLE h=CreateFileA("gl653-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL653",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl653gl.dll");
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
  typedef void (WINAPI *F3f2)(float,float,float);
  typedef int (WINAPI *FIsTex)(DWORD);
  typedef void (WINAPI *FTexGenI)(DWORD,DWORD,int);
  typedef void (WINAPI *FGetTexGenI)(DWORD,DWORD,int*);
  F3f2 glTexCoord3f=(F3f2)GetProcAddress(gl,"glTexCoord3f");
  FIsTex glIsTexture=(FIsTex)GetProcAddress(gl,"glIsTexture");
  FIsTex glIsEnabled=(FIsTex)GetProcAddress(gl,"glIsEnabled");
  FTexGenI glTexGeni=(FTexGenI)GetProcAddress(gl,"glTexGeni");
  FGetTexGenI glGetTexGeniv=(FGetTexGenI)GetProcAddress(gl,"glGetTexGeniv");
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
  if(!glTexCoord3f||!glIsTexture||!glIsEnabled||!glTexGeni)fail++;
  glGetIntegerv(0x851C,&v); if(v!=1024)fail++; /* MAX_CUBE_MAP_TEXTURE_SIZE */
  { static DWORD tex=0; static BYTE faces[6][4*4*4];
    static BYTE cols[6][3]={{255,0,0},{0,255,0},{0,0,255},
      {255,255,0},{255,0,255},{0,255,255}};
    int f,i;
    for(f=0;f<6;f++)for(i=0;i<16;i++){
      faces[f][i*4]=cols[f][0];faces[f][i*4+1]=cols[f][1];
      faces[f][i*4+2]=cols[f][2];faces[f][i*4+3]=255; }
    glGenTextures(1,&tex);
    glBindTexture(0x8513,tex); /* TEXTURE_CUBE_MAP */
    for(f=0;f<6;f++)
      glTexImage2D(0x8515+f,0,0x1908,4,4,0,0x1908,0x1401,faces[f]);
    glTexParameteri(0x8513,0x2801,0x2600); /* MIN NEAREST */
    glTexParameteri(0x8513,0x2800,0x2600); /* MAG NEAREST */
    glTexParameteri(0x8513,0x2802,0x812F); /* WRAP_S CLAMP_EDGE */
    glTexParameteri(0x8513,0x2803,0x812F);
    glGetIntegerv(0x8514,&v); if(v!=(int)tex)fail++;
    if(!glIsTexture(tex))fail++;
    glEnable(0x8513);
    if(!glIsEnabled(0x8513))fail++;
    /* texgen reflection/normal mode storage */
    glTexGeni(0x2000,0x2500,0x8512); /* S REFLECTION_MAP */
    glTexGeni(0x2001,0x2500,0x8511); /* T NORMAL_MAP */
    { int m=0; glGetTexGeniv(0x2000,0x2500,&m); if(m!=0x8512)fail++;
      glGetTexGeniv(0x2001,0x2500,&m); if(m!=0x8511)fail++; }
    glTexGeni(0x2000,0x2500,0x2400); glTexGeni(0x2001,0x2500,0x2400);
  }
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    /* TL dir +X = red, TR dir -Z = cyan, BL dir -X = green,
       BR dir -Y = yellow (constant direction per quad) */
    { static float dirs[4][3]={{1,0,0},{0,0,-1},{-1,0,0},{0,-1,0}};
      static float rects[4][4]={{-0.9f,0.1f,-0.1f,0.9f},
        {0.1f,0.1f,0.9f,0.9f},{-0.9f,-0.9f,-0.1f,-0.1f},
        {0.1f,-0.9f,0.9f,-0.1f}};
      int q;
      for(q=0;q<4;q++){
        pBegin(7);
        glTexCoord3f(dirs[q][0],dirs[q][1],dirs[q][2]);
        pVert(rects[q][0],rects[q][1]); pVert(rects[q][2],rects[q][1]);
        pVert(rects[q][2],rects[q][3]); pVert(rects[q][0],rects[q][3]);
        pEnd(); } }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
