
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
typedef void (WINAPI *FPixStore)(DWORD,int);
typedef void (WINAPI *FDrawPix)(int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FReadPix)(int,int,int,int,DWORD,DWORD,void*);
typedef void (WINAPI *FBitmap)(int,int,float,float,float,float,const BYTE*);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int slen(const char*s){ int n=0; while(s[n])n++; return n; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl605-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static BYTE imgA[200*150*4];   /* RGBA red */
static BYTE imgB[100*75*3];    /* RGB green, zoom 2x */
static BYTE bits[25*150];      /* bitmap 200x150 all ones */
static BYTE readback[200*150*4];
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GLPIX",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl605gl.dll");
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
  F2f glRasterPos2f=(F2f)GetProcAddress(gl,"glRasterPos2f");
  F2f glPixelZoom=(F2f)GetProcAddress(gl,"glPixelZoom");
  FPixStore glPixelStorei=(FPixStore)GetProcAddress(gl,"glPixelStorei");
  FDrawPix glDrawPixels=(FDrawPix)GetProcAddress(gl,"glDrawPixels");
  FReadPix glReadPixels=(FReadPix)GetProcAddress(gl,"glReadPixels");
  FBitmap glBitmap=(FBitmap)GetProcAddress(gl,"glBitmap");
  logs("proc draw="); logi(glDrawPixels!=NULL);
  logs(" read="); logi(glReadPixels!=NULL);
  logs(" bitmap="); logi(glBitmap!=NULL);
  logs(" raster="); logi(glRasterPos2f!=NULL);
  logs(" zoom="); logi(glPixelZoom!=NULL);
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc);
  wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int i;
  for(i=0;i<200*150;i++){ imgA[i*4]=255; imgA[i*4+1]=0; imgA[i*4+2]=0; imgA[i*4+3]=255; }
  for(i=0;i<100*75;i++){ imgB[i*3]=0; imgB[i*3+1]=255; imgB[i*3+2]=0; }
  for(i=0;i<25*150;i++) bits[i]=0xFF;
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    glClearColor(0,0,0,1); glClear(0x4000);
    glPixelStorei(0x0CF5,1); /* UNPACK_ALIGNMENT */
    glPixelStorei(0x0D05,1); /* PACK_ALIGNMENT */
    /* A TL: RGBA red 200x150 at NDC(-0.9,0.1) -> win(32,264) */
    glPixelZoom(1,1);
    glRasterPos2f(-0.9f,0.1f);
    glDrawPixels(200,150,0x1908,0x1401,imgA);
    /* B TR: RGB green 100x75 zoom2 -> 200x150 at win(352,264) */
    glRasterPos2f(0.1f,0.1f);
    glPixelZoom(2,2);
    glDrawPixels(100,75,0x1907,0x1401,imgB);
    glPixelZoom(1,1);
    /* C BL: bitmap blue 200x150 at win(32,24) */
    glColor3f(0,0,1);
    glRasterPos2f(-0.9f,-0.9f);
    glBitmap(200,150,0,0,0,0,bits);
    /* D BR: read A back, draw at win(352,24) -> red copy */
    z(readback,sizeof(readback));
    glReadPixels(32,264,200,150,0x1908,0x1401,readback);
    if(frame==0){
      logs(" rb="); logi(readback[0]); logc(','); logi(readback[1]);
      logc(','); logi(readback[2]); logc(','); logi(readback[3]);
      logs(" rbMid="); logi(readback[(75*200+100)*4]);
      logc('\n'); logflush();
    }
    glRasterPos2f(0.1f,-0.9f);
    glDrawPixels(200,150,0x1908,0x1401,readback);
    if(wglSwap) wglSwap(hdc);
    frame++;
    Sleep(16);
  }
}
