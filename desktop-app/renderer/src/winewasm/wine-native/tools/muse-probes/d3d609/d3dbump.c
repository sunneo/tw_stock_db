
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
typedef HRESULT (WINAPI *F2)(void*,DWORD,DWORD);
typedef HRESULT (WINAPI *F3)(void*,DWORD,DWORD,DWORD);
typedef HRESULT (WINAPI *FP)(void*,void*);
typedef HRESULT (WINAPI *FPP)(void*,void*,void*);
typedef HRESULT (WINAPI *FPPP)(void*,void*,void*,void*);
typedef HRESULT (WINAPI *FClear)(void*,DWORD,void*,DWORD,DWORD,float,DWORD);
typedef HRESULT (WINAPI *FDraw)(void*,DWORD,DWORD,void*,DWORD,DWORD);
typedef HRESULT (WINAPI *FLock)(void*,void*,void*,DWORD,HANDLE);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int slen(const char*s){ int n=0; while(s[n])n++; return n; }
static void logline(const char*s){
  HANDLE h=CreateFileA("d3dbump-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,s,slen(s),&w,NULL); CloseHandle(h);
}
typedef struct { float x,y,z,rhw; DWORD c; } VT;
typedef struct { float x,y,z; DWORD c; } VX;
typedef struct { float x,y,z,rhw; DWORD c,s; } VS;
static HWND g_hwnd; static void *g_dd,*g_pri,*g_back,*g_d3d,*g_dev,*g_tex;
static DWORD g_px[9]; static int g_checks[9];
static void quad(float x0,float y0,float x1,float y1,DWORD c){
  VT q[4]={{x0,y0,0.5f,1,c},{x1,y0,0.5f,1,c},
           {x1,y1,0.5f,1,c},{x0,y1,0.5f,1,c}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040,q,4,0); /* FAN XYZRHW|DIFFUSE */
}
static void rs(DWORD s,DWORD v){ ((F2)vt(g_dev,20))(g_dev,s,v); }
static void rsf(DWORD s,float v){ rs(s,*(DWORD*)&v); }
/* XYZ quad in NDC (identity world/view/proj set by caller), z=-1
   so eye distance is 1. FAN, XYZ|DIFFUSE. */
static void quadx(float x0,float y0,float x1,float y1,DWORD c){
  VX q[4]={{x0,y1,-1.0f,c},{x1,y1,-1.0f,c},
           {x1,y0,-1.0f,c},{x0,y0,-1.0f,c}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x002|0x040,q,4,0);
}
/* XYZRHW quad with specular alpha = fog factor. */
static void quads(float x0,float y0,float x1,float y1,DWORD c,DWORD sp){
  VS q[4]={{x0,y0,0.5f,1,c,sp},{x1,y0,0.5f,1,c,sp},
           {x1,y1,0.5f,1,c,sp},{x0,y1,0.5f,1,c,sp}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040|0x080,q,4,0);
}


static void tssS(DWORD stage,DWORD t,DWORD v){
  ((F3)vt(g_dev,37))(g_dev,stage,t,v); }
typedef struct { float x,y,z,rhw; DWORD c; float u0,v0,u1,v1; } VM;
static void quadm(float x0,float y0,float x1,float y1,
    float u0,float v0,float u1,float v1){
  VM q[4]={{x0,y0,0.5f,1,0xFFFFFFFF,u0,v0,u1,v1},
           {x1,y0,0.5f,1,0xFFFFFFFF,u0,v0,u1,v1},
           {x1,y1,0.5f,1,0xFFFFFFFF,u0,v0,u1,v1},
           {x0,y1,0.5f,1,0xFFFFFFFF,u0,v0,u1,v1}};
  /* FAN XYZRHW|DIFFUSE|TEX2 */
  ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040|0x200,q,4,0); }
static void* make_tex(DWORD tl,DWORD tr,DWORD bl,DWORD br){
  DWORD td[31]; void*tex=NULL; int i;
  for(i=0;i<31;i++)td[i]=0;
  td[0]=124; td[1]=0x1|0x2|0x4|0x1000; td[2]=2; td[3]=2;
  td[18]=32; td[19]=0x40|0x1; td[21]=32;
  td[22]=0x00FF0000; td[23]=0x0000FF00; td[24]=0x000000FF;
  td[25]=0xFF000000; td[26]=0x1000;
  if(((FPPP)vt(g_dd,6))(g_dd,td,&tex,NULL)||!tex)return NULL;
  DWORD ld[31]; for(i=0;i<31;i++)ld[i]=0; ld[0]=124;
  if(((FLock)vt(tex,25))(tex,NULL,ld,1,NULL)||!ld[9])return NULL;
  DWORD* tp=(DWORD*)ld[9]; DWORD pitch=ld[4];
  tp[0]=tl; tp[1]=tr;
  *(DWORD*)((BYTE*)tp+pitch)=bl;
  *(DWORD*)((BYTE*)tp+pitch+4)=br;
  ((FP)vt(tex,32))(tex,NULL);
  return tex; }
static void tssf(DWORD stage,DWORD t,float v){ tssS(stage,t,*(DWORD*)&v); }
static void stage_reset(void){
  tssS(0,1,22); tssS(0,2,2); tssS(0,3,1); tssS(0,4,1);
  tssf(0,7,0); tssf(0,8,0); tssf(0,9,0); tssf(0,10,0);
  tssf(0,22,1.0f); tssf(0,23,0);
  tssS(1,1,2); tssS(1,2,2); tssS(1,11,1); tssS(1,24,0); tssS(1,4,1);
  tssS(2,1,1); }
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  g_hwnd=CreateWindowExA(0,"STATIC","D3DBUMP",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(g_hwnd,5); UpdateWindow(g_hwnd);
  HANDLE dll=LoadLibraryA("ddraw.dll");
  if(!dll){ logline("FAIL load\n"); ExitProcess(1); }
  typedef HRESULT (WINAPI *PCreate)(void*,void**,void*);
  PCreate create=(PCreate)GetProcAddress(dll,"DirectDrawCreate");
  HRESULT hr=create(NULL,&g_dd,NULL);
  if(hr||!g_dd){ logline("FAIL create\n"); ExitProcess(2); }
  ((F2)vt(g_dd,20))(g_dd,(DWORD)g_hwnd,0x11);
  ((F3)vt(g_dd,21))(g_dd,640,480,32);
  DWORD desc[31]; z(desc,sizeof(desc));
  desc[0]=124; desc[1]=0x1|0x20; desc[5]=1;
  desc[26]=0x200|0x8|0x10|0x2000;
  hr=((FPPP)vt(g_dd,6))(g_dd,desc,&g_pri,NULL);
  if(hr||!g_pri){ logline("FAIL primary\n"); ExitProcess(3); }
  DWORD caps[4]; z(caps,sizeof(caps)); caps[0]=0x4;
  hr=((FPP)vt(g_pri,12))(g_pri,caps,&g_back);
  if(hr||!g_back){ logline("FAIL back\n"); ExitProcess(4); }
  void*tex0=make_tex(0xFF400080,0xFFC040FF,0xFF000000,0xFF000000);
  void*tex1=make_tex(0xFFFF0000,0xFF00FF00,0xFF0000FF,0xFFFFFFFF);
  if(!tex0||!tex1){ logline("FAIL tex\n"); ExitProcess(5); }
  static const DWORD iid_d3d7[4]={0xF5049E77,0x11D24861,0xA00007A4,0xA82906C9};
  hr=((FPP)vt(g_dd,0))(g_dd,(void*)iid_d3d7,&g_d3d);
  if(hr||!g_d3d){ logline("FAIL d3d7\n"); ExitProcess(7); }
  static const DWORD clsid_hal[4]={0xF5049E78,0x11D24861,0xA00007A4,0xA82906C9};
  hr=((FPPP)vt(g_d3d,4))(g_d3d,(void*)clsid_hal,g_back,&g_dev);
  if(hr||!g_dev){ logline("FAIL device\n"); ExitProcess(8); }
  DWORD vp[10]; z(vp,sizeof(vp)); vp[2]=640; vp[3]=480;
  ((float*)vp)[4]=0.0f; ((float*)vp)[5]=1.0f;
  ((FP)vt(g_dev,13))(g_dev,vp);
  rs(22,1); /* CULLMODE NONE */
  rs(27,1); rs(19,5); rs(20,6); /* alphablend SRCALPHA/INVSRCALPHA */
  ((FPP)vt(g_dev,35))(g_dev,(void*)0,tex0);
  ((FPP)vt(g_dev,35))(g_dev,(void*)1,tex1);
  ((FPP)vt(g_dev,35))(g_dev,(void*)2,tex1);
  { int st; for(st=0;st<3;st++){
    tssS(st,16,1); tssS(st,13,3); tssS(st,14,3); } }
  /* TEXTURE1 matrix translate (+0.5,+0.5) */
  { float m[16]; int i; for(i=0;i<16;i++)m[i]=0;
    m[0]=1; m[5]=1; m[10]=1; m[15]=1; m[12]=0.5f; m[13]=0.5f;
    ((FPP)vt(g_dev,11))(g_dev,(void*)17,m); }
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    ((FClear)vt(g_dev,10))(g_dev,0,NULL,7,0xFF000000,1.0f,0);
    ((F0)vt(g_dev,5))(g_dev);
    rs(137,0); rs(7,0);
    /* A: bump Du=+0.5,M00=1 -> uv1 u 0.25->0.75 green */
    stage_reset(); tssf(0,7,1.0f);
    quadm(40,40,300,220,0.25f,0.25f,0.25f,0.25f);
    /* B: BUMPENVMAPLUMINANCE Dv=+0.5,M11=1 -> white, L=0.5*1 gray128 */
    stage_reset(); tssS(0,1,23); tssf(0,10,1.0f); tssf(0,22,0.5f); tssS(1,1,4); tssS(1,3,1);
    quadm(340,40,600,220,0.75f,0.25f,0.75f,0.25f);
    /* C: zero bump -> blue unchanged */
    stage_reset(); tssf(0,7,1.0f); tssf(0,10,1.0f);
    quadm(40,240,300,420,0.25f,0.75f,0.25f,0.75f);
    /* D: bump Du=-0.5,M00=1 -> uv1 u 0.75->0.25 red */
    stage_reset(); tssf(0,7,1.0f);
    quadm(340,240,600,420,0.75f,0.25f,0.75f,0.25f);
    /* E: matrix zero -> no perturb, red */
    stage_reset();
    quadm(40,425,300,455,0.25f,0.25f,0.25f,0.25f);
    /* F: luminance offset: L=0*..+0.25, white->gray64, no perturb */
    stage_reset(); tssS(0,1,23); tssf(0,22,0); tssf(0,23,0.25f); tssS(1,1,4); tssS(1,3,1);
    quadm(340,425,600,455,0.25f,0.25f,0.75f,0.75f);
    ((F0)vt(g_dev,6))(g_dev);
    if(frame==2){
      DWORD d2[31]; z(d2,sizeof(d2)); d2[0]=124;
      hr=((FLock)vt(g_back,25))(g_back,NULL,d2,1,NULL);
      DWORD pitch=d2[4]; BYTE* surf=(BYTE*)d2[9];
      static const short xy[6][2]={{170,130},{470,130},{170,330},
        {470,330},{170,452},{470,452}};
      if(!hr&&surf&&pitch>=2560){
        int i; for(i=0;i<6;i++)
          g_px[i]=*(DWORD*)(surf+xy[i][1]*pitch+xy[i][0]*4);
      }
      ((FP)vt(g_back,32))(g_back,NULL);
      #define NEAR(px,r,g,b) ((((px)>>16)&255) >=(r)-4&&(((px)>>16)&255)<=(r)+4&&\
        (((px)>>8)&255)>=(g)-4&&(((px)>>8)&255)<=(g)+4&&\
        ((px)&255)>=(b)-4&&((px)&255)<=(b)+4)
      g_checks[0]=NEAR(g_px[0],0,255,0);
      g_checks[1]=NEAR(g_px[1],128,128,128);
      g_checks[2]=NEAR(g_px[2],0,0,255);
      g_checks[3]=NEAR(g_px[3],255,0,0);
      g_checks[4]=NEAR(g_px[4],255,0,0);
      g_checks[5]=NEAR(g_px[5],64,64,64);
      char buf[300]; int n=0; const char*pre="checks=";
      while(pre[n]){buf[n]=pre[n];n++;}
      int i; for(i=0;i<6;i++)buf[n++]='0'+g_checks[i];
      const char*mid=" px="; i=0; while(mid[i])buf[n++]=mid[i++];
      for(i=0;i<6;i++){ int j; for(j=7;j>=0;j--){ int v=(g_px[i]>>(j*4))&15; buf[n++]=v<10?'0'+v:'a'+v-10; } buf[n++]=' '; }
      buf[n++]='\n'; buf[n]=0; logline(buf);
      SetWindowTextA(g_hwnd,buf);
    }
    int i; for(i=0;i<6;i++){
      LONG rc[4]; rc[0]=10+i*30; rc[1]=10; rc[2]=35+i*30; rc[3]=35;
      ((FClear)vt(g_dev,10))(g_dev,1,rc,1,g_checks[i]?0xFF00FF00:0xFFFF0000,1.0f,0);
    }
    ((F2)vt(g_pri,11))(g_pri,0,0);
    frame++; Sleep(16);
  }
}
