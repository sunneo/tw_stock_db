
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
typedef void (WINAPI *FTexSub)(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
typedef void (WINAPI *FTexParI)(DWORD,DWORD,int);
typedef void (WINAPI *FTexParFv)(DWORD,DWORD,const float*);
typedef void (WINAPI *FGetTexParFv)(DWORD,DWORD,float*);
typedef void (WINAPI *FPixStore)(DWORD,int);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[256]; static int logn;
static void logc(char c){ if(logn<250)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("gl640-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
static F1u pBegin; static FVoid pEnd; static F2f pVert; static F2f pTexC;
static void tquad(float x0,float y0,float x1,float y1,float u0,float v0,float u1,float v1){
 pBegin(7);
 pTexC(u0,v0); pVert(x0,y0); pTexC(u1,v0); pVert(x1,y0);
 pTexC(u1,v1); pVert(x1,y1); pTexC(u0,v1); pVert(x0,y1); pEnd(); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","GL640",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  HDC hdc=GetDC(hwnd);
  HANDLE gl=LoadLibraryA("gl640gl.dll");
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
  pTexC=(F2f)GetProcAddress(gl,"glTexCoord2f");
  pBegin=(F1u)GetProcAddress(gl,"glBegin");
  pEnd=(FVoid)GetProcAddress(gl,"glEnd");
  F1u glEnable=(F1u)GetProcAddress(gl,"glEnable");
  FGetI glGetIntegerv=(FGetI)GetProcAddress(gl,"glGetIntegerv");
  FGenTex glGenTextures=(FGenTex)GetProcAddress(gl,"glGenTextures");
  FBindTex glBindTexture=(FBindTex)GetProcAddress(gl,"glBindTexture");
  FTexImg glTexImage2D=(FTexImg)GetProcAddress(gl,"glTexImage2D");
  FTexSub glTexSubImage2D=(FTexSub)GetProcAddress(gl,"glTexSubImage2D");
  FTexParI glTexParameteri=(FTexParI)GetProcAddress(gl,"glTexParameteri");
  FTexParFv glTexParameterfv=(FTexParFv)GetProcAddress(gl,"glTexParameterfv");
  FGetTexParFv glGetTexParameterfv=(FGetTexParFv)GetProcAddress(gl,"glGetTexParameterfv");
  FPixStore glPixelStorei=(FPixStore)GetProcAddress(gl,"glPixelStorei");
  BYTE pfd[40]; z(pfd,40);
  *(short*)(pfd+0)=40; *(short*)(pfd+2)=1;
  *(DWORD*)(pfd+4)=0x00000004|0x00000020|0x00000001;
  pfd[8]=0; pfd[9]=32; pfd[23]=24; pfd[25]=8;
  int fmt=pChoose(hdc,pfd);
  if(fmt>0) pSet(hdc,fmt,pfd);
  HANDLE ctx=wglCC(hdc); wglMC(hdc,ctx);
  glViewport(0,0,640,480);
  int fail=0; int v=0;
  glGetIntegerv(0x80E8,&v); if(v<=0)fail++; logs("maxelem="); logi(v);
  v=0; glGetIntegerv(0x0D33,&v); if(v!=4096)fail++; logs(" maxtex="); logi(v);
  DWORD tex[4]; glGenTextures(4,tex);
  /* TL tex0: RGB 5_6_5 left red right green, bytes big-endian + SWAP_BYTES */
  static const BYTE tl[8]={0xF8,0x00,0x07,0xE0,0xF8,0x00,0x07,0xE0};
  glBindTexture(0x0DE1,tex[0]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glTexParameteri(0x0DE1,0x2802,0x812F); glTexParameteri(0x0DE1,0x2803,0x812F);
  float bc[4]={0.25f,0.5f,0.75f,1.0f};
  glTexParameterfv(0x0DE1,0x1004,bc);
  float bg[4]={0,0,0,0}; glGetTexParameterfv(0x0DE1,0x1004,bg);
  if(bg[0]<0.24f||bg[0]>0.26f||bg[2]<0.74f||bg[2]>0.76f)fail++;
  float wg=0; glGetTexParameterfv(0x0DE1,0x2802,&wg);
  if((int)wg!=0x812F)fail++;
  logs(" wrap="); logi((int)wg); logs(" border2x100="); logi((int)(bg[2]*100));
  glPixelStorei(0x0CF0,1);
  glTexImage2D(0x0DE1,0,0x1907,2,2,0,0x1907,0x8363,tl);
  glPixelStorei(0x0CF0,0);
  /* TR tex1: RGBA 4_4_4_4 cyan 0x0FFF little-endian */
  static const BYTE tr[8]={0xFF,0x0F,0xFF,0x0F,0xFF,0x0F,0xFF,0x0F};
  glBindTexture(0x0DE1,tex[1]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glTexImage2D(0x0DE1,0,0x1908,2,2,0,0x1908,0x8033,tr);
  /* BL tex2: LUMINANCE_ALPHA ubyte gray128, ROW_LENGTH=4 padding 255 */
  static const BYTE bl[16]={128,255,128,255,255,255,255,255,
                            128,255,128,255,255,255,255,255};
  glBindTexture(0x0DE1,tex[2]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glPixelStorei(0x0CF2,4);
  glTexImage2D(0x0DE1,0,0x190A,2,2,0,0x190A,0x1401,bl);
  glPixelStorei(0x0CF2,0);
  /* BR tex3: RGB ubyte 3x2 red, default align4 rows padded; then packed
     5_6_5 TexSubImage blue 0x001F over whole texture */
  static const BYTE br[24]={255,0,0,255,0,0,255,0,0,9,9,9,
                            255,0,0,255,0,0,255,0,0,9,9,9};
  static const BYTE brsub[16]={0x1F,0x00,0x1F,0x00,0x1F,0x00,9,9,
                               0x1F,0x00,0x1F,0x00,0x1F,0x00,9,9};
  glBindTexture(0x0DE1,tex[3]);
  glTexParameteri(0x0DE1,0x2800,0x2600); glTexParameteri(0x0DE1,0x2801,0x2600);
  glTexImage2D(0x0DE1,0,0x1907,3,2,0,0x1907,0x1401,br);
  glTexSubImage2D(0x0DE1,0,0,0,3,2,0x1907,0x8363,brsub);
  logs(" fail="); logi(fail); logc('\n'); logflush();
  glEnable(0x0DE1);
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(fail) glClearColor(1,0,0,1); else glClearColor(0,0,0.5f,1);
    glClear(0x4000);
    glColor3f(1,1,1);
    glBindTexture(0x0DE1,tex[0]);
    tquad(-0.9f,0.1f,-0.1f,0.9f,1.5f,0,2.5f,1);   /* clamp edge -> green */
    glBindTexture(0x0DE1,tex[1]);
    tquad(0.1f,0.1f,0.9f,0.9f,0,0,1,1);          /* cyan */
    glBindTexture(0x0DE1,tex[2]);
    tquad(-0.9f,-0.9f,-0.1f,-0.1f,0,0,1,1);      /* gray128 */
    glBindTexture(0x0DE1,tex[3]);
    tquad(0.1f,-0.9f,0.9f,-0.1f,0,0,1,1);        /* blue */
    if(wglSwap) wglSwap(hdc);
    frame++; Sleep(16);
  }
}
