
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
  HANDLE h=CreateFileA("gl611-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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
  HANDLE gl=LoadLibraryA("gl611gl.dll");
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
  glClearColor(0,0,0,1); glClear(0x4000);
  /* A: texenv modes, tex=red a=1, color=green, envcolor=blue
     REPLACE->red DECAL->red BLEND->blue ADD->yellow MODULATE->black */
  { DWORD tex=0; BYTE red[4]={255,0,0,255}; float envc[4]={0,0,1,1};
    BYTE pR[4],pD[4],pB[4],pAdd[4],pM[4]; int q=0;
    glGenTextures(1,&tex); glBindTexture(0x0DE1,tex);
    glTexImage2D(0x0DE1,0,0x1908,1,1,0,0x1908,0x1401,red);
    glTexParameteri(0x0DE1,0x2800,0x2600);
    glTexParameteri(0x0DE1,0x2801,0x2600);
    glEnable(0x0DE1); pColor(0,1,0);
    glTexEnvi(0x2300,0x2200,0x1E01); tquad(-0.95f,0.55f,-0.6f,0.95f);
    glTexEnvi(0x2300,0x2200,0x2101); tquad(-0.55f,0.55f,-0.2f,0.95f);
    glTexEnvfv(0x2300,0x2201,envc);
    glTexEnvi(0x2300,0x2200,0x0BE2); tquad(-0.15f,0.55f,0.2f,0.95f);
    glTexEnvi(0x2300,0x2200,0x0104); tquad(0.25f,0.55f,0.6f,0.95f);
    glTexEnvi(0x2300,0x2200,0x2100); tquad(0.65f,0.55f,0.95f,0.95f);
    glGetTexEnviv(0x2300,0x2200,&q);
    glDisable(0x0DE1);
    glReadPixels(72,420,1,1,0x1908,0x1401,pR);
    glReadPixels(200,420,1,1,0x1908,0x1401,pD);
    glReadPixels(328,420,1,1,0x1908,0x1401,pB);
    glReadPixels(456,420,1,1,0x1908,0x1401,pAdd);
    glReadPixels(576,420,1,1,0x1908,0x1401,pM);
    logs(" A R="); logi(pR[0]); logc(','); logi(pR[1]);
    logs(" D="); logi(pD[0]); logc(','); logi(pD[1]);
    logs(" B="); logi(pB[1]); logc(','); logi(pB[2]);
    logs(" Add="); logi(pAdd[0]); logc(','); logi(pAdd[1]);
    logs(" M="); logi(pM[0]); logc(','); logi(pM[1]); logc(','); logi(pM[2]);
    logs(" q="); logi(q);
    subA[0]=(pR[0]>200&&pR[1]<55); subA[1]=(pD[0]>200&&pD[1]<55);
    subA[2]=(pB[1]>200&&pB[0]<55&&pB[2]<55); subA[3]=(pAdd[0]>200&&pAdd[1]>200);
    subA[4]=(pM[0]<55&&pM[1]<55&&pM[2]<55); subA[5]=(q==0x2100);
    passA=subA[0]&&subA[1]&&subA[2]&&subA[3]&&subA[4]&&subA[5]; }
  /* B: color variants + vertex4f w divide */
  { BYTE p1[4],p2[4],p3[4],p4[4];
    glColor3ub(0,255,0); quad(-0.95f,0.05f,-0.55f,0.45f);
    glColor4us(65535,0,65535,65535); quad(-0.45f,0.05f,-0.05f,0.45f);
    glColor3i(2147483647,2147483647,0); quad(0.05f,0.05f,0.45f,0.45f);
    pColor(0,1,1);
    pBegin(7);
    glVertex4f(1.1f,0.1f,0,2); glVertex4f(1.9f,0.1f,0,2);
    glVertex4f(1.9f,0.9f,0,2); glVertex4f(1.1f,0.9f,0,2);
    pEnd();
    glReadPixels(80,300,1,1,0x1908,0x1401,p1);
    glReadPixels(240,300,1,1,0x1908,0x1401,p2);
    glReadPixels(400,300,1,1,0x1908,0x1401,p3);
    glReadPixels(560,300,1,1,0x1908,0x1401,p4);
    logs(" B ub="); logi(p1[1]); logs(" us="); logi(p2[0]); logc(','); logi(p2[2]);
    logs(" i="); logi(p3[0]); logc(','); logi(p3[1]);
    logs(" v4="); logi(p4[1]); logc(','); logi(p4[2]);
    passB=(p1[1]>200&&p1[0]<55&&p2[0]>200&&p2[2]>200&&p2[1]<55&&
           p3[0]>200&&p3[1]>200&&p3[2]<55&&p4[1]>200&&p4[2]>200&&p4[0]<55); }
  /* C: texgen state store/query (generation not applied yet) */
  { float plane[4]={0.5f,0.25f,0,1}; float got[4]={0,0,0,0}; int mode=0;
    glEnable(0x0C60);
    glTexGeni(0x2000,0x2500,0x2401);
    glTexGenfv(0x2000,0x2501,plane);
    glGetTexGeniv(0x2000,0x2500,&mode);
    glGetTexGenfv(0x2000,0x2501,got);
    logs(" C en="); logi(glIsEnabled(0x0C60));
    logs(" mode="); logi(mode);
    logs(" plane="); logi((int)(got[0]*100)); logc(','); logi((int)(got[1]*100));
    logc(','); logi((int)(got[3]*100));
    glDisable(0x0C60);
    passC=(mode==0x2401&&got[0]>0.49f&&got[0]<0.51f&&
           got[1]>0.24f&&got[1]<0.26f&&got[3]>0.99f); }
  /* D: light/material get roundtrip */
  { float dif[4]={0.25f,0.5f,0.75f,1}; float got[4]={0,0,0,0}; float shin[1]={0};
    glLightfv(0x4000,0x1201,dif);
    glGetLightfv(0x4000,0x1201,got);
    glMaterialf(0x0408,0x1601,42.0f);
    glGetMaterialfv(0x0408,0x1601,shin);
    logs(" D dif="); logi((int)(got[0]*100)); logc(','); logi((int)(got[2]*100));
    logs(" shin="); logi((int)shin[0]);
    passD=(got[0]>0.24f&&got[0]<0.26f&&got[2]>0.74f&&got[2]<0.76f&&
           shin[0]>41.5f&&shin[0]<42.5f); }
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
