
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
typedef void (WINAPI *FVoid)(void);
typedef void (WINAPI *FViewport)(int,int,int,int);
typedef void (WINAPI *FGetI)(DWORD,int*);
typedef void (WINAPI *FReadPix)(int,int,int,int,DWORD,DWORD,void*);
typedef void (WINAPI *F2u)(DWORD,DWORD);
typedef void (WINAPI *F3u)(DWORD,DWORD,DWORD);
typedef void (WINAPI *FEnvI)(DWORD,DWORD,int);
typedef void (WINAPI *FEnvFv)(DWORD,DWORD,const float*);
typedef void (WINAPI *FGetEnv)(DWORD,DWORD,int*);
typedef void (WINAPI *FGetEnvF)(DWORD,DWORD,float*);
typedef void (WINAPI *FTexImg)(DWORD,int,DWORD,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FGenTex)(int,DWORD*);
typedef void (WINAPI *FColor3ub)(BYTE,BYTE,BYTE);
typedef void (WINAPI *FColor4us)(unsigned short,unsigned short,unsigned short,unsigned short);
typedef void (WINAPI *FColor3i)(int,int,int);
typedef void (WINAPI *FVertex4f)(float,float,float,float);
typedef BYTE (WINAPI *FIsEn)(DWORD);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[512]; static int logn;
static void logc(char c){ if(logn<500)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl613-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F3f pColor; static F2f pVert,pTex; static F1u pBegin; static FVoid pEnd;
static void tquad(float x0,float y0,float x1,float y1){
  pBegin(7); pTex(0,0); pVert(x0,y0); pTex(1,0); pVert(x1,y0);
  pTex(1,1); pVert(x1,y1); pTex(0,1); pVert(x0,y1); pEnd(); }
static void quad(float x0,float y0,float x1,float y1){
  pBegin(7); pVert(x0,y0); pVert(x1,y0); pVert(x1,y1); pVert(x0,y1); pEnd(); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLTEXENV",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl613gl.dll");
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
  pTex=(F2f)GetProcAddress(gl,"glTexCoord2f");
  pBegin=(F1u)GetProcAddress(gl,"glBegin");
  pEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  F1u glDisable=(F1u)GetProcAddress(gl,"glDisable");
  FReadPix glReadPixels=(FReadPix)GetProcAddress(gl,"glReadPixels");
  FGenTex glGenTextures=(FGenTex)GetProcAddress(gl,"glGenTextures");
  F2u glBindTexture=(F2u)GetProcAddress(gl,"glBindTexture");
  FTexImg glTexImage2D=(FTexImg)GetProcAddress(gl,"glTexImage2D");
  FEnvI glTexParameteri=(FEnvI)GetProcAddress(gl,"glTexParameteri");
  FEnvI glTexEnvi=(FEnvI)GetProcAddress(gl,"glTexEnvi");
  FEnvFv glTexEnvfv=(FEnvFv)GetProcAddress(gl,"glTexEnvfv");
  FEnvI glTexGeni=(FEnvI)GetProcAddress(gl,"glTexGeni");
  FEnvFv glTexGenfv=(FEnvFv)GetProcAddress(gl,"glTexGenfv");
  FGetEnv glGetTexEnviv=(FGetEnv)GetProcAddress(gl,"glGetTexEnviv");
  FGetEnv glGetTexGeniv=(FGetEnv)GetProcAddress(gl,"glGetTexGeniv");
  FGetEnvF glGetTexGenfv=(FGetEnvF)GetProcAddress(gl,"glGetTexGenfv");
  FColor3ub glColor3ub=(FColor3ub)GetProcAddress(gl,"glColor3ub");
  FColor4us glColor4us=(FColor4us)GetProcAddress(gl,"glColor4us");
  FColor3i glColor3i=(FColor3i)GetProcAddress(gl,"glColor3i");
  FVertex4f glVertex4f=(FVertex4f)GetProcAddress(gl,"glVertex4f");
  FIsEn glIsEnabled=(FIsEn)GetProcAddress(gl,"glIsEnabled");
  FEnvFv glLightfv=(FEnvFv)GetProcAddress(gl,"glLightfv");
  FGetEnvF glGetLightfv=(FGetEnvF)GetProcAddress(gl,"glGetLightfv");
  typedef void (WINAPI *FMatF)(DWORD,DWORD,float);
  FMatF glMaterialf=(FMatF)GetProcAddress(gl,"glMaterialf");
  FGetEnvF glGetMaterialfv=(FGetEnvF)GetProcAddress(gl,"glGetMaterialfv");
  logs("proc env="); logi(glTexEnvi!=NULL); logs(" gen="); logi(glTexGeni!=NULL);
  logs(" c3ub="); logi(glColor3ub!=NULL); logs(" v4="); logi(glVertex4f!=NULL);
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);

  int passA=0,passB=0,passC=0,passD=0; int subA[6]={0,0,0,0,0,0};
  F1u glMatrixMode=(F1u)GetProcAddress(gl,"glMatrixMode");
  FVoid glLoadIdentity=(FVoid)GetProcAddress(gl,"glLoadIdentity");
  F3f glTranslatef=(F3f)GetProcAddress(gl,"glTranslatef");
  F3f glNormal3f=(F3f)GetProcAddress(gl,"glNormal3f");
  F3f glVertex3f=(F3f)GetProcAddress(gl,"glVertex3f");
  glClearColor(0,0,0,1); glClear(0x4000);
  /* defaults: mode EYE_LINEAR, eye T plane (0,1,0,0), obj R plane zero */
  { int mode=0; float ep[4]={9,9,9,9}; float rp[4]={9,9,9,9};
    glGetTexGeniv(0x2000,0x2500,&mode);
    glGetTexGenfv(0x2001,0x2502,ep);
    glGetTexGenfv(0x2002,0x2501,rp);
    logs(" def mode="); logi(mode);
    logs(" epT="); logi((int)(ep[1]*100)); logc(','); logi((int)(ep[3]*100));
    logs(" rpR="); logi((int)(rp[2]*100));
    subA[5]=(mode==0x2400&&ep[1]>0.99f&&ep[1]<1.01f&&ep[3]>-0.01f&&ep[3]<0.01f
             &&rp[0]==0&&rp[1]==0&&rp[2]==0&&rp[3]==0); }
  { DWORD tex=0;
    BYTE px[16]={255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,0,255};
    float splane[4]={2.5f,0,0,2.375f}; float got[4]={0,0,0,0};
    BYTE aL[4],aR[4],bL[4],bR[4],cC[4],dL[4],dR[4];
    glGenTextures(1,&tex); glBindTexture(0x0DE1,tex);
    glTexImage2D(0x0DE1,0,0x1908,2,2,0,0x1908,0x1401,px);
    glTexParameteri(0x0DE1,0x2800,0x2600);
    glTexParameteri(0x0DE1,0x2801,0x2600);
    glTexParameteri(0x0DE1,0x2802,0x812F); /* wrapS clamp (default repeat) */
    glTexParameteri(0x0DE1,0x2803,0x812F);
    glEnable(0x0DE1); pColor(1,1,1);
    glTexEnvi(0x2300,0x2200,0x1E01); /* REPLACE */
    pTex(0,0);
    /* A OBJECT_LINEAR S: s=2.5x+2.375, quad x[-.95,-.55] -> s 0..1 */
    glTexGeni(0x2000,0x2500,0x2401);
    glTexGenfv(0x2000,0x2501,splane);
    glEnable(0x0C60);
    quad(-0.95f,0.55f,-0.55f,0.95f);
    /* B EYE_LINEAR: set eye plane under MV translate(+0.4), draw identity
       quad x[-.45,-.05]: g=2.5x+1.375 -> left red, right clamp green.
       Raw-plane bug would give all green. */
    glTexGeni(0x2000,0x2500,0x2400);
    glMatrixMode(0x1700); glLoadIdentity(); glTranslatef(0.4f,0,0);
    glTexGenfv(0x2000,0x2502,splane);
    glLoadIdentity();
    glGetTexGenfv(0x2000,0x2502,got);
    quad(-0.45f,0.55f,-0.05f,0.95f);
    /* C SPHERE_MAP S+T, normal +z, quad z=-1 center (.55,.75):
       expect s~0.61 t~0.65 -> yellow quadrant */
    glTexGeni(0x2000,0x2500,0x2402);
    glTexGeni(0x2001,0x2500,0x2402);
    glEnable(0x0C61);
    glNormal3f(0,0,1);
    pBegin(7);
    glVertex3f(0.35f,0.55f,-1); glVertex3f(0.75f,0.55f,-1);
    glVertex3f(0.75f,0.95f,-1); glVertex3f(0.35f,0.95f,-1);
    pEnd();
    glDisable(0x0C60); glDisable(0x0C61);
    /* D texgen off, explicit texcoords gradient */
    tquad(-0.95f,0.05f,-0.55f,0.45f);
    glDisable(0x0DE1);
    glReadPixels(48,420,1,1,0x1908,0x1401,aL);
    glReadPixels(112,420,1,1,0x1908,0x1401,aR);
    glReadPixels(192,420,1,1,0x1908,0x1401,bL);
    glReadPixels(288,420,1,1,0x1908,0x1401,bR);
    glReadPixels(496,420,1,1,0x1908,0x1401,cC);
    glReadPixels(48,276,1,1,0x1908,0x1401,dL);
    glReadPixels(112,276,1,1,0x1908,0x1401,dR);
    logs(" A="); logi(aL[0]); logc(','); logi(aL[1]); logc('/'); logi(aR[0]); logc(','); logi(aR[1]);
    logs(" B="); logi(bL[0]); logc(','); logi(bL[1]); logc('/'); logi(bR[0]); logc(','); logi(bR[1]);
    logs(" eyeP="); logi((int)(got[0]*100)); logc(','); logi((int)(got[3]*100));
    logs(" C="); logi(cC[0]); logc(','); logi(cC[1]); logc(','); logi(cC[2]);
    logs(" D="); logi(dL[0]); logc(','); logi(dL[1]); logc('/'); logi(dR[0]); logc(','); logi(dR[1]);
    subA[0]=(aL[0]>200&&aL[1]<55);
    subA[1]=(aR[1]>200&&aR[0]<55);
    subA[2]=(bL[0]>200&&bL[1]<55&&got[0]>2.49f&&got[0]<2.51f&&got[3]>1.37f&&got[3]<1.38f);
    subA[3]=(bR[1]>200&&bR[0]<55);
    subA[4]=(cC[0]>200&&cC[1]>200&&cC[2]<55);
    subA[5]=subA[5]&&(dL[0]>200&&dL[1]<55&&dR[1]>200&&dR[0]<55);
    passA=subA[0]&&subA[1]; passB=subA[2]&&subA[3];
    passC=subA[4]; passD=subA[5]; }
  logs(" pass="); logi(passA); logi(passB); logi(passC); logi(passD);
  logc('\n'); logflush();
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
    { int i; for(i=0;i<6;i++){ if(subA[i])pColor(1,1,1); else pColor(0.25f,0,0);
      quad(-0.95f+i*0.32f,-0.08f,-0.7f+i*0.32f,0.08f); } }
    if(wglSwap) wglSwap(hdc);
    Sleep(16);
  }
}
