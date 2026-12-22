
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
  HANDLE h=CreateFileA("d3dttx-result.txt",0x40000000,0,NULL,2,0x80,NULL);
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


static void tss(DWORD t,DWORD v){ ((F3)vt(g_dev,37))(g_dev,0,t,v); }
static void texmat(float a,float b,float c,float d){
  float m[16]; int i; for(i=0;i<16;i++)m[i]=0;
  m[0]=a; m[5]=b; m[10]=1; m[15]=1; m[12]=c; m[13]=d;
  ((FPP)vt(g_dev,11))(g_dev,(void*)16,m); } /* TEXTURE0 */
typedef struct { float x,y,z,rhw; DWORD c; float u,v; } VT2;
static void quaduv(float x0,float y0,float x1,float y1){
  VT2 q[4]={{x0,y0,0.5f,1,0xFFFFFFFF,0,0},{x1,y0,0.5f,1,0xFFFFFFFF,1,0},
            {x1,y1,0.5f,1,0xFFFFFFFF,1,1},{x0,y1,0.5f,1,0xFFFFFFFF,0,1}};
  ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040|0x100,q,4,0); }
typedef struct { float x,y,z,rhw; DWORD c; float u,v,w; } VT3;
static void quaduvw(float x0,float y0,float x1,float y1){
  VT3 q[4]={{x0,y0,0.5f,1,0xFFFFFFFF,0,0,2},{x1,y0,0.5f,1,0xFFFFFFFF,1,0,2},
            {x1,y1,0.5f,1,0xFFFFFFFF,1,1,2},{x0,y1,0.5f,1,0xFFFFFFFF,0,1,2}};
  /* XYZRHW|DIFFUSE|TEX1|TEXCOORDSIZE3(0) */
  ((FDraw)vt(g_dev,25))(g_dev,6,0x004|0x040|0x100|0x10000,q,4,0); }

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
  g_hwnd=CreateWindowExA(0,"STATIC","D3DTTX",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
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
  /* 2x2 texture: TL red TR green / BL blue BR white */
  DWORD td[31]; z(td,sizeof(td));
  td[0]=124; td[1]=0x1|0x2|0x4|0x1000; td[2]=2; td[3]=2;
  td[18]=32; td[19]=0x40|0x1; td[21]=32;
  td[22]=0x00FF0000; td[23]=0x0000FF00; td[24]=0x000000FF; td[25]=0xFF000000;
  td[26]=0x1000;
  hr=((FPPP)vt(g_dd,6))(g_dd,td,&g_tex,NULL);
  if(hr||!g_tex){ logline("FAIL texsurf\n"); ExitProcess(5); }
  DWORD ld[31]; z(ld,sizeof(ld)); ld[0]=124;
  hr=((FLock)vt(g_tex,25))(g_tex,NULL,ld,1,NULL);
  if(hr||!ld[9]){ logline("FAIL texlock\n"); ExitProcess(6); }
  DWORD* tp=(DWORD*)ld[9]; DWORD tpitch=ld[4];
  tp[0]=0xFFFF0000; tp[1]=0xFF00FF00;
  *(DWORD*)((BYTE*)tp+tpitch)=0xFF0000FF;
  *(DWORD*)((BYTE*)tp+tpitch+4)=0xFFFFFFFF;
  ((FP)vt(g_tex,32))(g_tex,NULL);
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
  ((FPP)vt(g_dev,35))(g_dev,(void*)0,g_tex); /* SetTexture stage0 */
  ((F3)vt(g_dev,37))(g_dev,0,2,2);  /* COLORARG1 TEXTURE */
  ((F3)vt(g_dev,37))(g_dev,0,3,0);  /* COLORARG2 DIFFUSE */
  ((F3)vt(g_dev,37))(g_dev,0,16,1); /* MAGFILTER POINT */
  ((F3)vt(g_dev,37))(g_dev,0,13,3); /* ADDRESSU CLAMP */
  ((F3)vt(g_dev,37))(g_dev,0,14,3); /* ADDRESSV CLAMP */
  int frame=0;
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    ((FClear)vt(g_dev,10))(g_dev,0,NULL,7,0xFF000000,1.0f,0);
    ((F0)vt(g_dev,5))(g_dev);
    rs(137,0); rs(7,0); /* LIGHTING off, ZENABLE off */
    tss(1,4); /* COLOROP MODULATE */
    /* A TL: COUNT2 scale u*0.5 -> left texel column only */
    tss(11,0); tss(24,2); texmat(0.5f,1,0,0);
    quaduv(40,40,300,220);
    /* B TR: COUNT2 translate u+0.5 -> right texel column */
    texmat(1,1,0.5f,0);
    quaduv(340,40,600,220);
    /* C BL: COUNT3|PROJECTED, w=2 -> u,v halved, all red */
    tss(24,3|0x100); texmat(1,1,0,0);
    quaduvw(40,260,300,440);
    /* D BR: TCI CAMERASPACENORMAL n=(1,0,0) -> u=1,v=0 green */
    tss(11,0x00010000); tss(24,2);
    quadn(0.0625f,-0.8333f,0.875f,-0.0833f,1,0,0);
    tss(11,0); tss(24,0);

    ((F0)vt(g_dev,6))(g_dev);
    if(frame==2){
      DWORD d2[31]; z(d2,sizeof(d2)); d2[0]=124;
      hr=((FLock)vt(g_back,25))(g_back,NULL,d2,1,NULL);
      DWORD pitch=d2[4]; BYTE* surf=(BYTE*)d2[9];
      static const short xy[9][2]={{105,85},{235,85},{105,175},{235,175},{405,85},{535,175},{105,305},{235,395},{470,350}};
      if(!hr&&surf&&pitch>=2560){
        int i; for(i=0;i<9;i++)
          g_px[i]=*(DWORD*)(surf+xy[i][1]*pitch+xy[i][0]*4);
      }
      ((FP)vt(g_back,32))(g_back,NULL);
      /* channel within +-2 of expected */
      #define NEAR(px,r,g,b) ((((px)>>16)&255) >=(r)-4&&(((px)>>16)&255)<=(r)+4&&\
        (((px)>>8)&255)>=(g)-4&&(((px)>>8)&255)<=(g)+4&&\
        ((px)&255)>=(b)-4&&((px)&255)<=(b)+4)
      g_checks[0]=NEAR(g_px[0],255,0,0);
      g_checks[1]=NEAR(g_px[1],255,0,0);
      g_checks[2]=NEAR(g_px[2],0,0,255);
      g_checks[3]=NEAR(g_px[3],0,0,255);
      g_checks[4]=NEAR(g_px[4],0,255,0);
      g_checks[5]=NEAR(g_px[5],255,255,255);
      g_checks[6]=NEAR(g_px[6],255,0,0);
      g_checks[7]=NEAR(g_px[7],255,0,0);
      g_checks[8]=NEAR(g_px[8],0,255,0);
      char buf[300]; int n=0; const char*pre="checks=";
      while(pre[n]){buf[n]=pre[n];n++;}
      int i; for(i=0;i<9;i++)buf[n++]='0'+g_checks[i];
      const char*mid=" px="; i=0; while(mid[i])buf[n++]=mid[i++];
      for(i=0;i<9;i++){ int j; for(j=7;j>=0;j--){ int v=(g_px[i]>>(j*4))&15; buf[n++]=v<10?'0'+v:'a'+v-10; } buf[n++]=' '; }
      buf[n++]='\n'; buf[n]=0; logline(buf);
      SetWindowTextA(g_hwnd,buf);
    }
    int i; for(i=0;i<9;i++){
      LONG rc[4]; rc[0]=10+i*30; rc[1]=10; rc[2]=35+i*30; rc[3]=35;
      ((FClear)vt(g_dev,10))(g_dev,1,rc,1,g_checks[i]?0xFF00FF00:0xFFFF0000,1.0f,0);
    }
    ((F2)vt(g_pri,11))(g_pri,0,0);
    frame++; Sleep(16);
  }
}
