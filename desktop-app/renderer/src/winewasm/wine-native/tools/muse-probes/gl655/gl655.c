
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
  HANDLE h=CreateFileA("gl655-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL655",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl655gl.dll");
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
  typedef void (WINAPI *FGetTexPar)(DWORD,DWORD,int*);
  typedef void (WINAPI *FTexEnvF)(DWORD,DWORD,float);
  typedef void (WINAPI *FGetTexEnvF)(DWORD,DWORD,float*);
  typedef void (WINAPI *FBlendFunc)(DWORD,DWORD);
  FGetTexPar glGetTexParameteriv=(FGetTexPar)GetProcAddress(gl,"glGetTexParameteriv");
  FTexEnvF glTexEnvf=(FTexEnvF)GetProcAddress(gl,"glTexEnvf");
  FGetTexEnvF glGetTexEnvfv=(FGetTexEnvF)GetProcAddress(gl,"glGetTexEnvfv");
  FBlendFunc glBlendFunc=(FBlendFunc)GetProcAddress(gl,"glBlendFunc");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fail=0; int v=0;
  DWORD tex[4]; glGenTextures(4,tex);
  if(!glGetTexParameteriv||!glTexEnvf||!glGetTexEnvfv
     ||!glBlendFunc||!glTexCoord3f||!glGetString)fail++;
  { const char*ext=glGetString(0x1F03); int k,found=0;
    if(ext)for(k=0;ext[k];k++)
      if(ext[k]=='s'&&ext[k+1]=='h'&&ext[k+2]=='a'&&ext[k+3]=='d')found=1;
    if(!found)fail++; }
  { float fv=0; glGetFloatv(0x84FD,&fv); if(fv<1)fail++; }
  glTexEnvf(0x2300,0x8501,1.5f); /* TEXTURE_LOD_BIAS */
  { float fv=0; glGetTexEnvfv(0x2300,0x8501,&fv);
    if(fv<1.49f||fv>1.51f)fail++; }
  glTexEnvf(0x2300,0x8501,0);
  /* 4 depth textures, depth=0.5 (ushort 32768), 4x4.
     TL luminance, TR shadow pass (r=0.25), BL shadow fail (r=0.75),
     BR alpha mode + blend over navy */
  { static unsigned short dep[16]; int q,k;
    for(k=0;k<16;k++)dep[k]=32768;
    glPixelStorei(0x0CF5,1); /* UNPACK_ALIGNMENT */
    for(q=0;q<4;q++){
      glBindTexture(0x0DE1,tex[q]);
      glTexImage2D(0x0DE1,0,0x81A6,4,4,0,0x1902,0x1403,dep);
      glTexParameteri(0x0DE1,0x2801,0x2600);
      glTexParameteri(0x0DE1,0x2800,0x2600);
      glTexParameteri(0x0DE1,0x2802,0x812F);
      glTexParameteri(0x0DE1,0x2803,0x812F); }
    glBindTexture(0x0DE1,tex[0]);
    glGetTexLevelParameteriv(0x0DE1,0,0x1003,&v);
    if(v!=0x81A6)fail++; /* INTERNAL_FORMAT DEPTH_COMPONENT24 */
    glGetTexLevelParameteriv(0x0DE1,0,0x884A,&v);
    if(v<=0)fail++; /* DEPTH_SIZE */
    glGetTexParameteriv(0x0DE1,0x884C,&v); if(v!=0)fail++;
    glGetTexParameteriv(0x0DE1,0x884E,&v); if(v!=0x1909)fail++;
    glTexParameteri(0x0DE1,0x8191,1); /* GENERATE_MIPMAP */
    glGetTexParameteriv(0x0DE1,0x8191,&v); if(v!=1)fail++;
    for(q=1;q<=2;q++){
      glBindTexture(0x0DE1,tex[q]);
      glTexParameteri(0x0DE1,0x884C,0x884E); /* COMPARE_R_TO_TEXTURE */
      glTexParameteri(0x0DE1,0x884D,0x0203); /* LEQUAL */ }
    glGetTexParameteriv(0x0DE1,0x884C,&v); if(v!=0x884E)fail++;
    glGetTexParameteriv(0x0DE1,0x884D,&v); if(v!=0x0203)fail++;
    glBindTexture(0x0DE1,tex[3]);
    glTexParameteri(0x0DE1,0x884E,0x1906); /* DEPTH_TEXTURE_MODE=ALPHA */
    glGetTexParameteriv(0x0DE1,0x884E,&v); if(v!=0x1906)fail++;
  }
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    { static float rects[4][4]={{-0.9f,0.1f,-0.1f,0.9f},
        {0.1f,0.1f,0.9f,0.9f},{-0.9f,-0.9f,-0.1f,-0.1f},
        {0.1f,-0.9f,0.9f,-0.1f}};
      static float rcoord[4]={0,0.25f,0.75f,0};
      int q;
      glEnable(0x0DE1);
      glTexEnvi(0x2300,0x2200,0x1E01); /* REPLACE */
      for(q=0;q<4;q++){
        glBindTexture(0x0DE1,tex[q]);
        if(q==3){ glEnable(0x0BE2); glBlendFunc(0x0302,0x0303); }
        pBegin(7);
        glTexCoord3f(0,0,rcoord[q]); pVert(rects[q][0],rects[q][1]);
        glTexCoord3f(1,0,rcoord[q]); pVert(rects[q][2],rects[q][1]);
        glTexCoord3f(1,1,rcoord[q]); pVert(rects[q][2],rects[q][3]);
        glTexCoord3f(0,1,rcoord[q]); pVert(rects[q][0],rects[q][3]);
        pEnd();
        if(q==3)glDisable(0x0BE2); } }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
