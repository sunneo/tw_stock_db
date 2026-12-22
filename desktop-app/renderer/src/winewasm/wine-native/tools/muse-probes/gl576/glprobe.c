
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) HANDLE WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) DWORD WINAPI GetLastError(void);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) HWND WINAPI CreateWindowExA(DWORD,const char*,const char*,DWORD,int,int,int,int,HWND,HANDLE,HANDLE,void*);
__declspec(dllimport) BOOL WINAPI ShowWindow(HWND,int);
__declspec(dllimport) BOOL WINAPI UpdateWindow(HWND);
__declspec(dllimport) BOOL WINAPI PeekMessageA(void*,HWND,DWORD,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI TranslateMessage(const void*);
__declspec(dllimport) LONG WINAPI DispatchMessageA(const void*);
__declspec(dllimport) BOOL WINAPI SetWindowTextA(HWND,const char*);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) int WINAPI FillRect(HDC,const LONG*,HANDLE);
typedef int (WINAPI *FChoose)(HDC,const void*);
typedef BOOL (WINAPI *FSet)(HDC,int,const void*);
typedef int (WINAPI *FDesc)(HDC,int,DWORD,void*);
typedef BOOL (WINAPI *FSwap)(HDC);
typedef int (WINAPI *FGet)(HDC);
typedef HANDLE (WINAPI *FBrush)(DWORD);
typedef BOOL (WINAPI *FDel)(HANDLE);
typedef HANDLE (WINAPI *FWglCC)(HDC);
typedef BOOL (WINAPI *FWglMC)(HDC,HANDLE);
typedef BOOL (WINAPI *FWglDel)(HANDLE);
typedef void (WINAPI *FGlClearColor)(float,float,float,float);
typedef void (WINAPI *FGlClear)(DWORD);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int slen(const char*s){ int n=0; while(s[n])n++; return n; }
static char buf[256]; static int bn;
static void app(const char*s){ int i=0; while(s[i]&&bn<240)buf[bn++]=s[i++]; }
static void apphex(DWORD v){ int j; app("0x"); for(j=7;j>=0;j--){ int t=(v>>(j*4))&15; buf[bn++]=t<10?'0'+t:'a'+t-10; } }
static void appdec(long v){ char t[16]; int n=0; if(v<0){app("-");v=-v;} if(!v){app("0");return;} while(v){t[n++]='0'+(v%10);v/=10;} while(n)buf[bn++]=t[--n]; }
static HWND g_hwnd; static int g_checks[8];
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  g_hwnd=CreateWindowExA(0,"STATIC","GLPROBE",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(g_hwnd,5); UpdateWindow(g_hwnd);
  HDC hdc=GetDC(g_hwnd);
  HANDLE gl=LoadLibraryA("opengl32.dll"); DWORD glErr=GetLastError();
  void* wglCC=gl?GetProcAddress(gl,"wglCreateContext"):NULL;
  void* wglMC=gl?GetProcAddress(gl,"wglMakeCurrent"):NULL;
  void* wglSwap=gl?GetProcAddress(gl,"wglSwapBuffers"):NULL;
  void* glClear=gl?GetProcAddress(gl,"glClear"):NULL;
  HANDLE gdi=LoadLibraryA("gdi32.dll"); DWORD gdiErr=GetLastError();
  FChoose pChoose=gdi?(FChoose)GetProcAddress(gdi,"ChoosePixelFormat"):NULL;
  FSet pSet=gdi?(FSet)GetProcAddress(gdi,"SetPixelFormat"):NULL;
  FDesc pDesc=gdi?(FDesc)GetProcAddress(gdi,"DescribePixelFormat"):NULL;
  FSwap pSwap=gdi?(FSwap)GetProcAddress(gdi,"SwapBuffers"):NULL;
  FGet pGet=gdi?(FGet)GetProcAddress(gdi,"GetPixelFormat"):NULL;
  FBrush pBrush=gdi?(FBrush)GetProcAddress(gdi,"CreateSolidBrush"):NULL;
  FDel pDel=gdi?(FDel)GetProcAddress(gdi,"DeleteObject"):NULL;
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001; /* DRAW_TO_WINDOW|SUPPORT_OPENGL|DOUBLEBUFFER */
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8; /* RGBA,32bpp,depth24,stencil8 */
  int choose=pChoose?pChoose(hdc,pfd):-99; DWORD chooseErr=GetLastError();
  BYTE pfd2[40]; z(pfd2,40); *(short*)(pfd2+0)=40;
  int desc=(pDesc&&choose>0)?pDesc(hdc,choose,40,pfd2):-99; DWORD descErr=GetLastError();
  BOOL setpf=(pSet&&choose>0)?pSet(hdc,choose,pfd):0; DWORD setErr=GetLastError();
  int getpf=pGet?pGet(hdc):-99;
  HANDLE ctx=NULL; DWORD ctxErr=0; BOOL mc=0;
  if(wglCC){ ctx=((FWglCC)wglCC)(hdc); ctxErr=GetLastError(); }
  if(ctx&&wglMC) mc=((FWglMC)wglMC)(hdc,ctx);
  if(mc&&glClear){ void* cc=GetProcAddress(gl,"glClearColor"); if(cc)((FGlClearColor)cc)(0,0,0.5f,1); ((FGlClear)glClear)(0x4000); }
  BOOL swap=pSwap?pSwap(hdc):0; DWORD swapErr=GetLastError();
  g_checks[0]=gl!=NULL; g_checks[1]=pChoose!=NULL; g_checks[2]=choose>0; g_checks[3]=pSet!=NULL;
  g_checks[4]=setpf!=0; g_checks[5]=pSwap!=NULL; g_checks[6]=swap!=0; g_checks[7]=desc>0;
  bn=0; app("GLPROBE gl="); apphex((DWORD)gl); app(" glErr="); appdec(glErr);
  app(" gdi="); apphex((DWORD)gdi); app(" gdiErr="); appdec(gdiErr);
  app(" choose="); appdec(choose); app(" cErr="); appdec(chooseErr);
  app(" desc="); appdec(desc); app(" dErr="); appdec(descErr);
  app(" set="); appdec(setpf); app(" sErr="); appdec(setErr);
  app(" get="); appdec(getpf);
  app(" ctx="); apphex((DWORD)ctx); app(" ctxErr="); appdec(ctxErr);
  app(" mc="); appdec(mc); app(" swap="); appdec(swap); app(" swErr="); appdec(swapErr);
  app(" pfd2flags="); apphex(*(DWORD*)(pfd2+4)); app(" pfd2bpp="); appdec(pfd2[9]);
  buf[bn]=0;
  SetWindowTextA(g_hwnd,buf);
  HANDLE h=CreateFileA("glprobe-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  if(h!=(HANDLE)-1){ DWORD w=0; WriteFile(h,buf,slen(buf),&w,NULL); CloseHandle(h); }
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(pBrush){
      int i; for(i=0;i<8;i++){
        LONG rc[4]; rc[0]=10+i*70; rc[1]=10; rc[2]=60+i*70; rc[3]=60;
        HANDLE br=pBrush(g_checks[i]?0x0000FF00:0x000000FF);
        FillRect(hdc,rc,br); if(pDel)pDel(br);
      }
    }
    Sleep(16);
  }
}
