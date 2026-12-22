
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef unsigned char BYTE;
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
typedef LONG (WINAPI *FCreateSC)(void*,DWORD,HANDLE,DWORD,DWORD,const void*,void**,void**);
typedef LONG (WINAPI *FGetBuf)(void*,DWORD,const void*,void**);
typedef LONG (WINAPI *FCreate)(void*,const void*,const void*,void**);
typedef LONG (WINAPI *FCreateView)(void*,void*,const void*,void**);
typedef void (WINAPI *FClear)(void*,void*,const float*);
typedef void (WINAPI *FClearDS)(void*,void*,DWORD,float,BYTE);
typedef void (WINAPI *FOMSet)(void*,DWORD,void**,void*);
typedef void (WINAPI *FOMSetDSS)(void*,void*,DWORD);
typedef LONG (WINAPI *FPresent)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FMap)(void*,DWORD,DWORD,DWORD,void*);
typedef void (WINAPI *FUnmap)(void*,DWORD);
typedef void (WINAPI *FSetVP)(void*,DWORD,const void*);
typedef void (WINAPI *FDraw)(void*,DWORD,DWORD);
typedef void (WINAPI *FDrawIdx)(void*,DWORD,DWORD,LONG);
typedef LONG (WINAPI *FCreateIL)(void*,const void*,DWORD,const void*,DWORD,void**);
typedef void (WINAPI *FSetIL)(void*,void*);
typedef void (WINAPI *FIASetVB)(void*,DWORD,DWORD,void**,const DWORD*,const DWORD*);
typedef void (WINAPI *FIASetIB)(void*,void*,DWORD,DWORD);
typedef void (WINAPI *FIASetTop)(void*,DWORD);
typedef void (WINAPI *FSetSR)(void*,DWORD,DWORD,void**);
typedef LONG (WINAPI *FCreateState)(void*,const void*,void**);
typedef void (WINAPI *FGetSR)(void*,DWORD,DWORD,void**);
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail;
#define CHK(c) do{if(!(c))fail++;}while(0)
void __main(void){}
static void*dev;
static void*ilTex; static void*ilCol;
static void draw_quad(float x0,float y0,float x1,float y1,float zz,
    float r,float g,float b){
  float verts[4][7]={
    {x0,y1,zz,r,g,b,1},{x1,y1,zz,r,g,b,1},
    {x0,y0,zz,r,g,b,1},{x1,y0,zz,r,g,b,1}};
  static DWORD vdesc[5]; z(vdesc,20); vdesc[0]=sizeof(verts);vdesc[2]=1;
  DWORD vinit[3]; vinit[0]=(DWORD)verts;vinit[1]=0;vinit[2]=0;
  void*vb=NULL; LONG hr=((FCreate)vt(dev)[71])(dev,vdesc,vinit,&vb);
  CHK(hr>=0&&vb);
  static const unsigned short idx[6]={0,1,2,2,1,3};
  static DWORD idesc[5]; z(idesc,20); idesc[0]=sizeof(idx);idesc[2]=2;
  DWORD iinit[3]; iinit[0]=(DWORD)idx;iinit[1]=0;iinit[2]=0;
  void*ib=NULL; hr=((FCreate)vt(dev)[71])(dev,idesc,iinit,&ib);
  CHK(hr>=0&&ib);
  ((FSetIL)vt(dev)[11])(dev,ilCol);
  void*vbs[1]; vbs[0]=vb; DWORD stride=28,off=0;
  ((FIASetVB)vt(dev)[12])(dev,0,1,vbs,&stride,&off);
  ((FIASetIB)vt(dev)[13])(dev,ib,57,0);
  ((FIASetTop)vt(dev)[18])(dev,4);
  ((FDrawIdx)vt(dev)[8])(dev,6,0,0);
}
void _start(void){
  static const BYTE iidT[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  HANDLE dll=LoadLibraryA("d10664d3d.dll"); CHK(dll!=NULL);
  FCreateSC csc=(FCreateSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain"); CHK(csc!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10664",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  static DWORD scdesc[15]; z(scdesc,60);
  scdesc[0]=320;scdesc[1]=240;scdesc[4]=28;scdesc[7]=1;
  scdesc[9]=0x20;scdesc[10]=1;scdesc[11]=(DWORD)hwnd;scdesc[12]=1;
  void*swap=NULL; dev=NULL;
  LONG hr=csc(NULL,1,NULL,0,29,scdesc,&swap,&dev);
  CHK(hr>=0&&swap&&dev);
  void*back=NULL; hr=((FGetBuf)vt(swap)[9])(swap,0,iidT,&back); CHK(hr>=0&&back);
  void*rtv=NULL; hr=((FCreateView)vt(dev)[76])(dev,back,NULL,&rtv); CHK(hr>=0&&rtv);
  /* depth texture 640x480 fmt45 D24_UNORM_S8_UINT bind DEPTH_STENCIL */
  static DWORD dsdesc[11]; z(dsdesc,44);
  dsdesc[0]=320;dsdesc[1]=240;dsdesc[2]=1;dsdesc[3]=1;dsdesc[4]=45;
  dsdesc[5]=1;dsdesc[8]=0x40;
  void*dstex=NULL; hr=((FCreate)vt(dev)[73])(dev,dsdesc,NULL,&dstex);
  CHK(hr>=0&&dstex);
  void*dsv=NULL; hr=((FCreateView)vt(dev)[77])(dev,dstex,NULL,&dsv);
  CHK(hr>=0&&dsv);
  void*rtvs[1]; rtvs[0]=rtv;
  ((FOMSet)vt(dev)[24])(dev,1,rtvs,dsv);
  float vp[6]; vp[0]=0;vp[1]=0;vp[2]=320;vp[3]=240;vp[4]=0;vp[5]=1;
  ((FSetVP)vt(dev)[30])(dev,1,vp);
  float black[4]; black[0]=black[1]=black[2]=0;black[3]=1;
  ((FClear)vt(dev)[35])(dev,rtv,black);
  ((FClearDS)vt(dev)[36])(dev,dsv,3,1.0f,0);
  /* 4x4 texture fmt28 RGBA: TL red TR green BL blue BR white */
  static BYTE tex[64]; int tx,ty;
  for(ty=0;ty<4;ty++)for(tx=0;tx<4;tx++){
    BYTE*p=tex+(ty*4+tx)*4;
    if(ty<2&&tx<2){p[0]=255;p[1]=0;p[2]=0;}
    else if(ty<2){p[0]=0;p[1]=255;p[2]=0;}
    else if(tx<2){p[0]=0;p[1]=0;p[2]=255;}
    else{p[0]=255;p[1]=255;p[2]=255;}
    p[3]=255;}
  static DWORD txdesc[11]; z(txdesc,44);
  txdesc[0]=4;txdesc[1]=4;txdesc[2]=1;txdesc[3]=1;txdesc[4]=28;
  txdesc[5]=1;txdesc[8]=8;
  DWORD txinit[3]; txinit[0]=(DWORD)tex;txinit[1]=16;txinit[2]=0;
  void*texture=NULL; hr=((FCreate)vt(dev)[73])(dev,txdesc,txinit,&texture);
  CHK(hr>=0&&texture);
  void*srv=NULL; hr=((FCreateView)vt(dev)[75])(dev,texture,NULL,&srv);
  CHK(hr>=0&&srv);
  void*srvs[1]; srvs[0]=srv;
  ((FSetSR)vt(dev)[4])(dev,0,1,srvs);
  void*got=NULL; ((FGetSR)vt(dev)[40])(dev,0,1,&got); CHK(got==srv);
  /* sampler point + clamp */
  static DWORD sampdesc[13]; z(sampdesc,52);
  sampdesc[0]=0;sampdesc[1]=3;sampdesc[2]=3;sampdesc[3]=3;
  sampdesc[12]=0x7f800000;
  void*sampler=NULL; hr=((FCreateState)vt(dev)[86])(dev,sampdesc,&sampler);
  CHK(hr>=0&&sampler);
  void*samps[1]; samps[0]=sampler;
  ((FSetSR)vt(dev)[6])(dev,0,1,samps);
  got=NULL; ((FGetSR)vt(dev)[42])(dev,0,1,&got); CHK(got==sampler);
  /* layouts */
  static const BYTE bc[16]={0x44,0x58,0x42,0x43,0,0,0,0,0,0,0,0,0,0,0,0};
  static DWORD elemsT[14]; z(elemsT,56);
  elemsT[0]=(DWORD)"POSITION";elemsT[2]=6;elemsT[4]=0;
  elemsT[7]=(DWORD)"TEXCOORD";elemsT[9]=16;elemsT[11]=0xFFFFFFFF;
  hr=((FCreateIL)vt(dev)[78])(dev,elemsT,2,bc,16,&ilTex);
  CHK(hr>=0&&ilTex);
  static DWORD elemsC[14]; z(elemsC,56);
  elemsC[0]=(DWORD)"POSITION";elemsC[2]=6;elemsC[4]=0;
  elemsC[7]=(DWORD)"COLOR";elemsC[9]=2;elemsC[11]=0xFFFFFFFF;
  hr=((FCreateIL)vt(dev)[78])(dev,elemsC,2,bc,16,&ilCol);
  CHK(hr>=0&&ilCol);
  /* textured fullscreen quad z=0.5, POSITION float3 + TEXCOORD float2 */
  static const float tverts[4][5]={
    {-1,1,0.5f,0,0},{1,1,0.5f,1,0},
    {-1,-1,0.5f,0,1},{1,-1,0.5f,1,1}};
  static DWORD tvdesc[5]; z(tvdesc,20); tvdesc[0]=sizeof(tverts);tvdesc[2]=1;
  DWORD tvinit[3]; tvinit[0]=(DWORD)tverts;tvinit[1]=0;tvinit[2]=0;
  void*tvb=NULL; hr=((FCreate)vt(dev)[71])(dev,tvdesc,tvinit,&tvb);
  CHK(hr>=0&&tvb);
  static const unsigned short idx[6]={0,1,2,2,1,3};
  static DWORD idesc[5]; z(idesc,20); idesc[0]=sizeof(idx);idesc[2]=2;
  DWORD iinit[3]; iinit[0]=(DWORD)idx;iinit[1]=0;iinit[2]=0;
  void*ib=NULL; hr=((FCreate)vt(dev)[71])(dev,idesc,iinit,&ib);
  CHK(hr>=0&&ib);
  ((FSetIL)vt(dev)[11])(dev,ilTex);
  void*vbs[1]; vbs[0]=tvb; DWORD stride=20,off=0;
  ((FIASetVB)vt(dev)[12])(dev,0,1,vbs,&stride,&off);
  ((FIASetIB)vt(dev)[13])(dev,ib,57,0);
  ((FIASetTop)vt(dev)[18])(dev,4);
  ((FDrawIdx)vt(dev)[8])(dev,6,0,0);
  /* unbind SRV for colour quads */
  srvs[0]=NULL; ((FSetSR)vt(dev)[4])(dev,0,1,srvs);
  /* far green left half z=0.75: depth LESS must reject */
  draw_quad(-1,-1,0,1,0.75f,0,1,0);
  /* near magenta right half z=0.25: must pass */
  draw_quad(0,-1,1,1,0.25f,1,0,1);
  /* stencil ALWAYS + REPLACE ref9: top strip yellow z=0.1 */
  static DWORD dssdesc[13]; z(dssdesc,52);
  dssdesc[0]=1;dssdesc[1]=1;dssdesc[2]=2;dssdesc[3]=1;
  ((BYTE*)dssdesc)[16]=0xFF;((BYTE*)dssdesc)[17]=0xFF;
  dssdesc[5]=1;dssdesc[6]=1;dssdesc[7]=3;dssdesc[8]=8;
  dssdesc[9]=1;dssdesc[10]=1;dssdesc[11]=1;dssdesc[12]=8;
  void*dss=NULL; hr=((FCreateState)vt(dev)[84])(dev,dssdesc,&dss);
  CHK(hr>=0&&dss);
  ((FOMSetDSS)vt(dev)[26])(dev,dss,9);
  draw_quad(-1,0.5f,1,1,0.1f,1,1,0);
  /* stencil EQUAL ref9: very-top white z=0.05 passes (stencil=9 there),
     bottom white z=0.05 fails (stencil=0 there) */
  dssdesc[8]=3;
  void*dss2=NULL; hr=((FCreateState)vt(dev)[84])(dev,dssdesc,&dss2);
  CHK(hr>=0&&dss2);
  ((FOMSetDSS)vt(dev)[26])(dev,dss2,9);
  draw_quad(-1,0.75f,1,1,0.05f,1,1,1);
  draw_quad(-1,-1,1,-0.5f,0.05f,1,1,1);
  /* verify via Map: fb dword = 0xAARRGGBB */
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(back)[11])(back,0,3,0,mapped); CHK(hr>=0&&mapped[0]!=0);
  if(mapped[0]){
    DWORD*fb=(DWORD*)mapped[0];
    DWORD top=fb[5*320+80];    /* white stencil-equal pass */
    DWORD yel=fb[50*320+80];   /* yellow replace strip */
    DWORD tl=fb[100*320+80];    /* red texel, far green rejected */
    DWORD rt=fb[100*320+240];    /* magenta near pass */
    DWORD bl=fb[220*320+80];    /* blue texel, stencil white rejected */
    DWORD br=fb[220*320+240];    /* magenta, stencil white rejected */
    CHK(((top>>16)&255)>200&&((top>>8)&255)>200&&(top&255)>200);
    CHK(((yel>>16)&255)>200&&((yel>>8)&255)>200&&(yel&255)<60);
    CHK(((tl>>16)&255)>200&&((tl>>8)&255)<60&&(tl&255)<60);
    CHK(((rt>>16)&255)>200&&((rt>>8)&255)<60&&(rt&255)>200);
    CHK((bl&255)>200&&((bl>>16)&255)<60&&((bl>>8)&255)<60);
    CHK(((br>>16)&255)>200&&((br>>8)&255)<60&&(br&255)>200);
    int x,y;
    for(y=0;y<10;y++)for(x=150;x<170;x++)
      fb[y*320+x]=fail?0xFFFF0000:0xFF000080;
  }
  ((FUnmap)vt(back)[12])(back,0);
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){TranslateMessage(msg);DispatchMessageA(msg);}
    ((FPresent)vt(swap)[8])(swap,0,0);
    Sleep(16);
  }
}
