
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
  HANDLE h=CreateFileA("gl654-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL654",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl654gl.dll");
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
  typedef void (WINAPI *FComp2)(DWORD,int,DWORD,int,int,int,int,const void*);
  typedef void (WINAPI *FCompSub2)(DWORD,int,int,int,int,int,DWORD,int,const void*);
  typedef void (WINAPI *FGetComp)(DWORD,int,void*);
  typedef void (WINAPI *FGetTexLvl)(DWORD,int,DWORD,int*);
  typedef const char* (WINAPI *FGetStr)(DWORD);
  FComp2 glCompressedTexImage2D=(FComp2)GetProcAddress(gl,"glCompressedTexImage2D");
  FCompSub2 glCompressedTexSubImage2D=(FCompSub2)GetProcAddress(gl,"glCompressedTexSubImage2D");
  FGetComp glGetCompressedTexImage=(FGetComp)GetProcAddress(gl,"glGetCompressedTexImage");
  FGetTexLvl glGetTexLevelParameteriv=(FGetTexLvl)GetProcAddress(gl,"glGetTexLevelParameteriv");
  FGetStr glGetString=(FGetStr)GetProcAddress(gl,"glGetString");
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
  if(!glCompressedTexImage2D||!glCompressedTexSubImage2D
     ||!glGetCompressedTexImage||!glGetTexLevelParameteriv
     ||!glGetString)fail++;
  { const char*ver=glGetString(0x1F02); /* VERSION */
    const char*ext=glGetString(0x1F03); int k,found=0;
    if(!ver||ver[0]!='1'||ver[1]!='.'||ver[2]!='3')fail++;
    if(ext)for(k=0;ext[k];k++)
      if(ext[k]=='s'&&ext[k+1]=='3'&&ext[k+2]=='t'&&ext[k+3]=='c')found=1;
    if(!found)fail++; }
  glGetIntegerv(0x86A2,&v); if(v!=6)fail++; /* NUM_COMPRESSED... */
  { int fmts[6]={0,0,0,0,0,0},k,has1=0,has3=0,has5=0;
    glGetIntegerv(0x86A3,fmts);
    for(k=0;k<6;k++){ if(fmts[k]==0x83F1)has1=1;
      if(fmts[k]==0x83F3)has3=1; if(fmts[k]==0x83F5)has5=1; }
    if(!has1||!has3||!has5)fail++; }
  /* 4 textures: TL DXT1 red, TR DXT3 green, BL DXT5 blue,
     BR DXT1 black 8x8 + subimage yellow block at (4,4) */
  { static DWORD tx[4]; int q;
    static BYTE dxt1red[8]={0x00,0xF8,0x00,0x00,0,0,0,0};
    static BYTE dxt3grn[16]={0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,
      0xE0,0x07,0x00,0x00,0,0,0,0};
    static BYTE dxt5blu[16]={255,0,0,0,0,0,0,0,
      0x1F,0x00,0x00,0x00,0,0,0,0};
    static BYTE dxt1blk[32]; /* c0=c1=0 idx0 -> black */
    static BYTE dxt1yel[8]={0xE0,0xFF,0x00,0x00,0,0,0,0};
    static BYTE back[16]; int k;
    glGenTextures(4,tx);
    glBindTexture(0x0DE1,tx[0]);
    glCompressedTexImage2D(0x0DE1,0,0x83F1,4,4,0,8,dxt1red);
    glGetTexLevelParameteriv(0x0DE1,0,0x86A1,&v); if(v!=1)fail++;
    glGetTexLevelParameteriv(0x0DE1,0,0x86A0,&v); if(v!=8)fail++;
    glGetTexLevelParameteriv(0x0DE1,0,0x1003,&v); if(v!=0x83F1)fail++;
    glGetCompressedTexImage(0x0DE1,0,back);
    for(k=0;k<8;k++)if(back[k]!=dxt1red[k])fail++;
    glBindTexture(0x0DE1,tx[1]);
    glCompressedTexImage2D(0x0DE1,0,0x83F3,4,4,0,16,dxt3grn);
    glGetTexLevelParameteriv(0x0DE1,0,0x86A0,&v); if(v!=16)fail++;
    glBindTexture(0x0DE1,tx[2]);
    glCompressedTexImage2D(0x0DE1,0,0x83F5,4,4,0,16,dxt5blu);
    glBindTexture(0x0DE1,tx[3]);
    glCompressedTexImage2D(0x0DE1,0,0x83F0,8,8,0,32,dxt1blk);
    glCompressedTexSubImage2D(0x0DE1,0,4,4,4,4,0x83F0,8,dxt1yel);
    for(q=0;q<4;q++){ glBindTexture(0x0DE1,tx[q]);
      glTexParameteri(0x0DE1,0x2801,0x2600);
      glTexParameteri(0x0DE1,0x2800,0x2600);
      glTexParameteri(0x0DE1,0x2802,0x812F);
      glTexParameteri(0x0DE1,0x2803,0x812F); }
    /* stash ids in tex[] for draw loop */
    tex[0]=tx[0]; tex[1]=tx[1]; tex[2]=tx[2]; tex[3]=tx[3];
  }
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    /* TL red(DXT1) TR green(DXT3) BL blue(DXT5)
       BR black with yellow sub-block at tex (4..8,4..8) = upper-right
       of BR quad in texture space (v up) */
    { static float rects[4][4]={{-0.9f,0.1f,-0.1f,0.9f},
        {0.1f,0.1f,0.9f,0.9f},{-0.9f,-0.9f,-0.1f,-0.1f},
        {0.1f,-0.9f,0.9f,-0.1f}};
      int q;
      glEnable(0x0DE1);
      for(q=0;q<4;q++){
        glBindTexture(0x0DE1,tex[q]);
        pBegin(7);
        pTexC2(0,0); pVert(rects[q][0],rects[q][1]);
        pTexC2(1,0); pVert(rects[q][2],rects[q][1]);
        pTexC2(1,1); pVert(rects[q][2],rects[q][3]);
        pTexC2(0,1); pVert(rects[q][0],rects[q][3]);
        pEnd(); } }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
