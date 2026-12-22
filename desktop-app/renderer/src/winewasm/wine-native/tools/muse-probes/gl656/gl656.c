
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
  HANDLE h=CreateFileA("gl656-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HWND hwnd=CreateWindowExA(0,"STATIC","GL656",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl656gl.dll");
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
  typedef void (WINAPI *FGenBuf)(int,DWORD*);
  typedef void (WINAPI *FBindBuf)(DWORD,DWORD);
  typedef int (WINAPI *FIsBuf)(DWORD);
  typedef void (WINAPI *FBufData)(DWORD,int,const void*,DWORD);
  typedef void (WINAPI *FBufSub)(DWORD,int,int,const void*);
  typedef void* (WINAPI *FMapBuf)(DWORD,DWORD);
  typedef int (WINAPI *FUnmapBuf)(DWORD);
  typedef void (WINAPI *FGetBufPar)(DWORD,DWORD,int*);
  typedef void (WINAPI *FDrawEl)(DWORD,int,DWORD,const void*);
  FGenBuf glGenBuffers=(FGenBuf)GetProcAddress(gl,"glGenBuffers");
  FBindBuf glBindBuffer=(FBindBuf)GetProcAddress(gl,"glBindBuffer");
  FIsBuf glIsBuffer=(FIsBuf)GetProcAddress(gl,"glIsBuffer");
  FGenBuf glDeleteBuffers=(FGenBuf)GetProcAddress(gl,"glDeleteBuffers");
  FBufData glBufferData=(FBufData)GetProcAddress(gl,"glBufferData");
  FBufSub glBufferSubData=(FBufSub)GetProcAddress(gl,"glBufferSubData");
  FBufSub glGetBufferSubData=(FBufSub)GetProcAddress(gl,"glGetBufferSubData");
  FMapBuf glMapBuffer=(FMapBuf)GetProcAddress(gl,"glMapBuffer");
  FUnmapBuf glUnmapBuffer=(FUnmapBuf)GetProcAddress(gl,"glUnmapBuffer");
  FGetBufPar glGetBufferParameteriv=(FGetBufPar)GetProcAddress(gl,"glGetBufferParameteriv");
  FVertPtr glColorPointer=(FVertPtr)GetProcAddress(gl,"glColorPointer");
  FDrawEl glDrawElements=(FDrawEl)GetProcAddress(gl,"glDrawElements");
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
  DWORD bufs[3];
  if(!glGenBuffers||!glBindBuffer||!glIsBuffer||!glDeleteBuffers
     ||!glBufferData||!glBufferSubData||!glGetBufferSubData
     ||!glMapBuffer||!glUnmapBuffer||!glGetBufferParameteriv
     ||!glColorPointer||!glDrawElements||!glGetString)fail++;
  { const char*ext=glGetString(0x1F03); int k,found=0;
    if(ext)for(k=0;ext[k];k++)
      if(ext[k]=='v'&&ext[k+1]=='e'&&ext[k+2]=='r'&&ext[k+3]=='t')found=1;
    if(!found)fail++; }
  /* one ARRAY_BUFFER: 16 verts xy (128B) + 16 colors rgb (192B);
     quads TL red, TR green, BL white->blue via BufferSubData,
     BR white->yellow via MapBuffer */
  { static float pos[32]={-0.9f,0.1f,-0.1f,0.1f,-0.1f,0.9f,-0.9f,0.9f,
      0.1f,0.1f,0.9f,0.1f,0.9f,0.9f,0.1f,0.9f,
      -0.9f,-0.9f,-0.1f,-0.9f,-0.1f,-0.1f,-0.9f,-0.1f,
      0.1f,-0.9f,0.9f,-0.9f,0.9f,-0.1f,0.1f,-0.1f};
    static float col[48]={1,0,0, 1,0,0, 1,0,0, 1,0,0,
      0,1,0, 0,1,0, 0,1,0, 0,1,0,
      1,1,1, 1,1,1, 1,1,1, 1,1,1,
      1,1,1, 1,1,1, 1,1,1, 1,1,1};
    static unsigned short idx[8]={0,0,0,0,4,5,6,7};
    static float blue[12]={0,0,1, 0,0,1, 0,0,1, 0,0,1};
    float back[2]={0,0}; float*mp; int k;
    glGenBuffers(3,bufs);
    glBindBuffer(0x8892,bufs[0]);
    if(!glIsBuffer(bufs[0]))fail++;
    glGetIntegerv(0x8894,&v); if(v!=(int)bufs[0])fail++;
    glBufferData(0x8892,128,pos,0x88E4);
    glBufferSubData(0x8892,0,0,pos); /* no-op sanity */
    /* grow to full size with colors appended via second upload */
    { static float all[80]; for(k=0;k<32;k++)all[k]=pos[k];
      for(k=0;k<48;k++)all[32+k]=col[k];
      glBufferData(0x8892,320,all,0x88E8); }
    glGetBufferParameteriv(0x8892,0x8764,&v); if(v!=320)fail++;
    glGetBufferParameteriv(0x8892,0x8765,&v); if(v!=0x88E8)fail++;
    glGetBufferSubData(0x8892,0,8,back);
    if(back[0]>-0.89f||back[0]<-0.91f)fail++;
    glBufferSubData(0x8892,128+96,48,blue); /* BL colors */
    mp=(float*)glMapBuffer(0x8892,0x88B9);   /* WRITE_ONLY */
    if(!mp)fail++;
    else { for(k=0;k<12;k++)mp[32+36+k]=(k%3==2)?0.0f:1.0f;
      glGetBufferParameteriv(0x8892,0x88BC,&v); if(v!=1)fail++;
      if(!glUnmapBuffer(0x8892))fail++; }
    glBindBuffer(0x8893,bufs[1]);
    glBufferData(0x8893,16,idx,0x88E4);
    glGetIntegerv(0x8895,&v); if(v!=(int)bufs[1])fail++;
    glBindBuffer(0x8892,bufs[2]);
    glBufferData(0x8892,4,pos,0x88E4);
    glDeleteBuffers(1,&bufs[2]);
    if(glIsBuffer(bufs[2]))fail++;
    glGetIntegerv(0x8894,&v); if(v!=0)fail++;
    glBindBuffer(0x8892,bufs[0]);
  }
  logs(" fail="); logi(fail); logc('\n'); logflush();
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glDisable(0x0DE1);
    glBindBuffer(0x8892,bufs[0]);
    glBindBuffer(0x8893,bufs[1]);
    glEnableClientState(0x8074); /* VERTEX_ARRAY */
    glEnableClientState(0x8076); /* COLOR_ARRAY */
    glVertexPointer(2,0x1406,0,(const void*)0);
    glColorPointer(3,0x1406,0,(const void*)128);
    glDrawArrays(7,0,4);                              /* TL red */
    glDrawElements(7,4,0x1403,(const void*)8);        /* TR green */
    glDrawArrays(7,8,4);                              /* BL blue */
    glDrawArrays(7,12,4);                             /* BR yellow */
    glDisableClientState(0x8074);
    glDisableClientState(0x8076);
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
