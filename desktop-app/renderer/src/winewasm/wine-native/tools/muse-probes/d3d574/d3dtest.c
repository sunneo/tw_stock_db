
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL; typedef long HRESULT;
typedef void* HANDLE; typedef void* HWND; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) HANDLE WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) void WINAPI ExitProcess(DWORD);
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
static void* vt(void*o,int i){ return (*(void***)o)[i]; }
typedef HRESULT (WINAPI *F0)(void*);
typedef HRESULT (WINAPI *F1)(void*,DWORD);
typedef HRESULT (WINAPI *F2)(void*,DWORD,DWORD);
typedef HRESULT (WINAPI *F3)(void*,DWORD,DWORD,DWORD);
typedef HRESULT (WINAPI *FP)(void*,void*);
typedef HRESULT (WINAPI *FPP)(void*,void*,void*);
typedef HRESULT (WINAPI *FPPP)(void*,void*,void*,void*);
typedef HRESULT (WINAPI *FClear)(void*,DWORD,void*,DWORD,DWORD,float,DWORD);
typedef HRESULT (WINAPI *FDraw)(void*,DWORD,DWORD,void*,DWORD,DWORD);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int slen(const char*s){ int n=0; while(s[n])n++; return n; }
static void logline(const char*s){
  HANDLE h=CreateFileA("d3dtest-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,s,slen(s),&w,NULL); CloseHandle(h);
}
typedef struct { float x,y,z; DWORD c; } VX;
typedef struct { float x,y,z,rhw; DWORD c; } VR;
static HWND g_hwnd; static void *g_dd,*g_pri,*g_back,*g_d3d,*g_dev;
static DWORD g_px[4]; static int g_checks[4]; static int g_stage;
static DWORD sample(int x,int y){
  DWORD desc[31]; z(desc,sizeof(desc)); desc[0]=124;
  ((FPPP)vt(g_back,25))(g_back,NULL,desc,(void*)1); /* Lock(self,rc,desc,flags) arity fix below */
  return 0;
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  g_hwnd=CreateWindowExA(0,"STATIC","D3DTEST",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(g_hwnd,5); UpdateWindow(g_hwnd);
  HANDLE dll=LoadLibraryA("ddraw.dll");
  if(!dll){ logline("FAIL load ddraw\n"); ExitProcess(1); }
  typedef HRESULT (WINAPI *PCreate)(void*,void**,void*);
  PCreate create=(PCreate)GetProcAddress(dll,"DirectDrawCreate");
  if(!create){ logline("FAIL DirectDrawCreate\n"); ExitProcess(2); }
  HRESULT hr=create(NULL,&g_dd,NULL);
  if(hr||!g_dd){ logline("FAIL create hr\n"); ExitProcess(3); }
  ((F2)vt(g_dd,20))(g_dd,(DWORD)g_hwnd,0x11);       /* SetCooperativeLevel */
  ((F3)vt(g_dd,21))(g_dd,640,480,32);               /* SetDisplayMode */
  DWORD desc[31]; z(desc,sizeof(desc));
  desc[0]=124; desc[1]=0x1|0x20; desc[5]=1;         /* caps+backbuffercount */
  desc[26]=0x200|0x8|0x10|0x2000;                   /* primary|complex|flip|3ddevice */
  hr=((FPPP)vt(g_dd,6))(g_dd,desc,&g_pri,NULL);    /* CreateSurface */
  if(hr||!g_pri){ logline("FAIL primary\n"); ExitProcess(4); }
  DWORD caps[4]; z(caps,sizeof(caps)); caps[0]=0x4; /* backbuffer */
  hr=((FPP)vt(g_pri,12))(g_pri,caps,&g_back);      /* GetAttachedSurface */
  if(hr||!g_back){ logline("FAIL backbuffer\n"); ExitProcess(5); }
  static const DWORD iid_d3d7[4]={0xF5049E77,0x11D24861,0xA00007A4,0xA82906C9};
  /* note: GUID fields little-endian dwords; shim keys on first dword */
  hr=((FPP)vt(g_dd,0))(g_dd,(void*)iid_d3d7,&g_d3d); /* QI IDirect3D7 */
  if(hr||!g_d3d){ logline("FAIL QI D3D7\n"); ExitProcess(6); }
  static const DWORD clsid_hal[4]={0xF5049E78,0x11D24861,0xA00007A4,0xA82906C9};
  hr=((FPPP)vt(g_d3d,4))(g_d3d,(void*)clsid_hal,g_back,&g_dev); /* CreateDevice */
  if(hr||!g_dev){ logline("FAIL CreateDevice\n"); ExitProcess(7); }
  DWORD vp[10]; z(vp,sizeof(vp)); vp[2]=640; vp[3]=480;
  ((float*)vp)[4]=0.0f; ((float*)vp)[5]=1.0f;
  ((FP)vt(g_dev,13))(g_dev,vp);                     /* SetViewport */
  ((F2)vt(g_dev,20))(g_dev,7,1);                    /* ZENABLE */
  ((F2)vt(g_dev,20))(g_dev,14,1);                   /* ZWRITEENABLE */
  ((F2)vt(g_dev,20))(g_dev,23,4);                   /* ZFUNC LESSEQUAL */
  ((F2)vt(g_dev,20))(g_dev,22,1);                   /* CULLMODE NONE */
  g_stage=1;
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    ((FClear)vt(g_dev,10))(g_dev,0,NULL,1|2,0xFF000080,1.0f,0); /* Clear dark blue */
    ((F0)vt(g_dev,5))(g_dev);                       /* BeginScene */
    VX tri[3]={{-0.9f,-0.9f,0.8f,0xFFFF0000},{0.0f,0.9f,0.8f,0xFFFF0000},{0.9f,-0.9f,0.8f,0xFFFF0000}};
    ((FDraw)vt(g_dev,25))(g_dev,4,0x002|0x040,tri,3,0); /* XYZ red */
    VR grn[3]={{270,190,0.2f,1,0xFF00FF00},{370,190,0.2f,1,0xFF00FF00},{320,290,0.2f,1,0xFF00FF00}};
    ((FDraw)vt(g_dev,25))(g_dev,4,0x004|0x040,grn,3,0); /* XYZRHW green near */
    VR yel[3]={{250,170,0.5f,1,0xFFFFFF00},{390,170,0.5f,1,0xFFFFFF00},{320,310,0.5f,1,0xFFFFFF00}};
    ((FDraw)vt(g_dev,25))(g_dev,4,0x004|0x040,yel,3,0); /* XYZRHW yellow far, must lose z */
    ((F0)vt(g_dev,6))(g_dev);                       /* EndScene */
    if(frame==2){
      DWORD d2[31]; z(d2,sizeof(d2)); d2[0]=124;
      typedef HRESULT (WINAPI *FLock)(void*,void*,void*,DWORD,HANDLE);
      hr=((FLock)vt(g_back,25))(g_back,NULL,d2,1,NULL);
      DWORD pitch=d2[4]; BYTE* surf=(BYTE*)d2[9];
      if(!hr&&surf&&pitch>=2560){
        g_px[0]=*(DWORD*)(surf+20*pitch+620*4);     /* clear corner */
        g_px[1]=*(DWORD*)(surf+400*pitch+120*4);    /* XYZ red */
        g_px[2]=*(DWORD*)(surf+220*pitch+320*4);    /* green near */
        g_px[3]=*(DWORD*)(surf+180*pitch+320*4);    /* yellow far ring above green */
      }
      ((FP)vt(g_back,32))(g_back,NULL);             /* Unlock */
      g_checks[0]=((g_px[0]&0xFFFFFF)==0x000080);
      g_checks[1]=((g_px[1]&0xFFFFFF)==0xFF0000);
      g_checks[2]=((g_px[2]&0xFFFFFF)==0x00FF00);
      g_checks[3]=((g_px[3]&0xFFFFFF)==0xFFFF00);
      char buf[160]; int n=0; const char*pre="checks=";
      while(pre[n]){buf[n]=pre[n];n++;}
      int i; for(i=0;i<4;i++)buf[n++]='0'+g_checks[i];
      const char*mid=" px="; i=0; while(mid[i])buf[n++]=mid[i++];
      for(i=0;i<4;i++){ int j; for(j=7;j>=0;j--){ int v=(g_px[i]>>(j*4))&15; buf[n++]=v<10?'0'+v:'a'+v-10; } buf[n++]=' '; }
      buf[n++]='\n'; buf[n]=0; logline(buf);
      SetWindowTextA(g_hwnd,buf);
    }
    int i; for(i=0;i<4;i++){
      LONG rc[4]; rc[0]=10+i*50; rc[1]=10; rc[2]=50+i*50; rc[3]=50;
      ((FClear)vt(g_dev,10))(g_dev,1,rc,1,g_checks[i]?0xFF00FF00:0xFFFF0000,1.0f,0);
    }
    ((F2)vt(g_pri,11))(g_pri,0,0);                  /* Flip */
    frame++; Sleep(16);
  }
}
