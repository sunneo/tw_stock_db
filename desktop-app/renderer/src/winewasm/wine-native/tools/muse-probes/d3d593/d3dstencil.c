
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
  HANDLE h=CreateFileA("d3dstencil-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,s,slen(s),&w,NULL); CloseHandle(h);
}
typedef struct { float x,y,z,rhw; DWORD c; } VT;
typedef struct { float x,y,z; DWORD c; } VX;
typedef struct { float x,y,z,rhw; DWORD c,s; } VS;
static HWND g_hwnd; static void *g_dd,*g_pri,*g_back,*g_d3d,*g_dev;
static DWORD g_px[6]; static int g_checks[6];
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

typedef struct { float x,y,z,nx,ny,nz; } VN;
static void quadn(float x0,float y0,float x1,float y1,float nx,float ny,float nz){
  VN q[4]={{x0,y1,-1.0f,nx,ny,nz},{x1,y1,-1.0f,nx,ny,nz},
           {x1,y0,-1.0f,nx,ny,nz},{x0,y0,-1.0f,nx,ny,nz}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x002|0x010,q,4,0); /* FAN XYZ|NORMAL */
}
static void setmat(float dr,float dg,float db,float ar,float ag,float ab,
    float sr,float sg,float sb,float er,float eg,float eb,float power){
  float m[17]; int i; for(i=0;i<17;i++)m[i]=0;
  m[0]=dr;m[1]=dg;m[2]=db;m[3]=1; m[4]=ar;m[5]=ag;m[6]=ab;m[7]=1;
  m[8]=sr;m[9]=sg;m[10]=sb;m[11]=1; m[12]=er;m[13]=eg;m[14]=eb;m[16]=power;
  ((FP)vt(g_dev,16))(g_dev,m); /* SetMaterial */
}
static void setlight(void){
  float L[26]; int i; for(i=0;i<26;i++)L[i]=0;
  *(DWORD*)L=3; /* DIRECTIONAL */
  L[1]=L[2]=L[3]=L[4]=1; /* diffuse white */
  L[5]=L[6]=L[7]=L[8]=1; /* specular white */
  L[18]=-1.0f; /* direction (0,0,-1): travels toward viewer, L=+z */
  ((FPP)vt(g_dev,18))(g_dev,(void*)0,L); /* SetLight */
  ((F2)vt(g_dev,44))(g_dev,0,1); /* LightEnable */
}

typedef struct { float x,y,z,nx,ny,nz; DWORD c; } VNC;
static void quadnc(float x0,float y0,float x1,float y1,DWORD c){
  VNC q[4]={{x0,y1,-1.0f,0,0,1,c},{x1,y1,-1.0f,0,0,1,c},
            {x1,y0,-1.0f,0,0,1,c},{x0,y0,-1.0f,0,0,1,c}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x002|0x010|0x040,q,4,0);
}
static void setpoint(float px,float py,float att1){
  float L[26]; int i; for(i=0;i<26;i++)L[i]=0;
  *(DWORD*)L=1; /* POINT */
  L[1]=L[2]=L[3]=L[4]=1;
  L[13]=px; L[14]=py; L[15]=0;
  L[19]=10.0f; L[22]=att1; /* range, attenuation1 */
  ((FPP)vt(g_dev,18))(g_dev,(void*)0,L);
  ((F2)vt(g_dev,44))(g_dev,0,1);
}
static void setspot(float px,float py,float theta,float phi){
  float L[26]; int i; for(i=0;i<26;i++)L[i]=0;
  *(DWORD*)L=2; /* SPOT */
  L[1]=L[2]=L[3]=L[4]=1;
  L[13]=px; L[14]=py; L[15]=0;
  L[18]=-1.0f; /* direction toward quad */
  L[19]=10.0f; L[20]=1.0f; L[21]=1.0f; /* range falloff att0 */
  L[24]=theta; L[25]=phi;
  ((FPP)vt(g_dev,18))(g_dev,(void*)0,L);
  ((F2)vt(g_dev,44))(g_dev,0,1);
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  g_hwnd=CreateWindowExA(0,"STATIC","D3DSTENCIL",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  { float id[16]; int i; for(i=0;i<16;i++)id[i]=(i%5==0)?1.0f:0.0f;
    ((FPP)vt(g_dev,11))(g_dev,(void*)256,id); /* WORLD */
    ((FPP)vt(g_dev,11))(g_dev,(void*)2,id);   /* VIEW */
    ((FPP)vt(g_dev,11))(g_dev,(void*)3,id); } /* PROJECTION */
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    ((FClear)vt(g_dev,10))(g_dev,0,NULL,7,0xFF000000,1.0f,0);
    ((F0)vt(g_dev,5))(g_dev);
    rs(137,0); rs(7,0); /* LIGHTING off, ZENABLE off */
    rs(52,1); /* STENCILENABLE */
    /* A TL: REPLACE ref1, EQUAL red, NEVER sfail REPLACE ref5,
       EQUAL ref5 orange -> orange */
    rs(56,8); rs(57,1); rs(53,1); rs(54,1); rs(55,3);
    quad(40,40,300,220,0xFF000000);
    rs(56,3); rs(55,1);
    quad(40,40,300,220,0xFFFF0000);
    rs(56,1); rs(57,5); rs(53,3);
    quad(40,40,300,220,0xFFFFFFFF);
    rs(56,3); rs(53,1);
    quad(40,40,300,220,0xFFFF8000);
    /* B TR: REPLACE ref2, EQUAL blue, NOTEQUAL green blocked
       -> blue */
    rs(56,8); rs(57,2); rs(55,3);
    quad(340,40,600,220,0xFF000000);
    rs(56,3); rs(55,1);
    quad(340,40,600,220,0xFF0000FF);
    rs(56,6);
    quad(340,40,600,220,0xFF00FF00);
    /* C BL: INCRSAT twice 0->2, EQUAL ref2 yellow -> yellow */
    rs(56,8); rs(57,0); rs(55,4);
    quad(40,260,300,440,0xFF000000);
    quad(40,260,300,440,0xFF000000);
    rs(56,3); rs(57,2); rs(55,1);
    quad(40,260,300,440,0xFFFFFF00);
    /* D BR: Z on; z.5 REPLACE ref3 black; z.9 EQUAL ref3
       magenta depth-fails, zfail ZERO; EQUAL ref0 cyan
       -> cyan */
    rs(7,1); rs(23,2); rs(14,1);
    rs(56,8); rs(57,3); rs(55,3); rs(54,1);
    { VT q[4]={{340,260,0.5f,1,0xFF000000},{600,260,0.5f,1,0xFF000000},
               {600,440,0.5f,1,0xFF000000},{340,440,0.5f,1,0xFF000000}};
      ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040,q,4,0); }
    rs(56,3); rs(55,1); rs(54,2);
    { VT q[4]={{340,260,0.9f,1,0xFFFF00FF},{600,260,0.9f,1,0xFFFF00FF},
               {600,440,0.9f,1,0xFFFF00FF},{340,440,0.9f,1,0xFFFF00FF}};
      ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040,q,4,0); }
    rs(57,0); rs(54,1);
    { VT q[4]={{340,260,0.4f,1,0xFF00FFFF},{600,260,0.4f,1,0xFF00FFFF},
               {600,440,0.4f,1,0xFF00FFFF},{340,440,0.4f,1,0xFF00FFFF}};
      ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040,q,4,0); }
    rs(52,0); rs(7,0);
    ((F0)vt(g_dev,6))(g_dev);
    if(frame==2){
      DWORD d2[31]; z(d2,sizeof(d2)); d2[0]=124;
      hr=((FLock)vt(g_back,25))(g_back,NULL,d2,1,NULL);
      DWORD pitch=d2[4]; BYTE* surf=(BYTE*)d2[9];
      static const short xy[6][2]={{176,132},{464,132},{176,348},{464,348},{176,132},{464,348}};
      if(!hr&&surf&&pitch>=2560){
        int i; for(i=0;i<6;i++)
          g_px[i]=*(DWORD*)(surf+xy[i][1]*pitch+xy[i][0]*4);
      }
      ((FP)vt(g_back,32))(g_back,NULL);
      /* channel within +-2 of expected */
      #define NEAR(px,r,g,b) ((((px)>>16)&255) >=(r)-4&&(((px)>>16)&255)<=(r)+4&&\
        (((px)>>8)&255)>=(g)-4&&(((px)>>8)&255)<=(g)+4&&\
        ((px)&255)>=(b)-4&&((px)&255)<=(b)+4)
      g_checks[0]=NEAR(g_px[0],255,128,0);
      g_checks[1]=NEAR(g_px[1],0,0,255);
      g_checks[2]=NEAR(g_px[2],255,255,0);
      g_checks[3]=NEAR(g_px[3],0,255,255);
      g_checks[4]=(((g_px[4]>>24)&255)==255);
      g_checks[5]=(((g_px[5]>>24)&255)==255);
      char buf[220]; int n=0; const char*pre="checks=";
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
