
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
typedef void (WINAPI *FOMSet)(void*,DWORD,void**,void*);
typedef void (WINAPI *FOMSetBlend)(void*,void*,const float*,DWORD);
typedef void (WINAPI *FOMGetBlend)(void*,void**,float*,DWORD*);
typedef LONG (WINAPI *FPresent)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FMap)(void*,DWORD,DWORD,DWORD,void*);
typedef void (WINAPI *FUnmap)(void*,DWORD);
typedef void (WINAPI *FSetVP)(void*,DWORD,const void*);
typedef void (WINAPI *FDrawIdx)(void*,DWORD,DWORD,LONG);
typedef LONG (WINAPI *FCreateIL)(void*,const void*,DWORD,const void*,DWORD,void**);
typedef void (WINAPI *FSetIL)(void*,void*);
typedef void (WINAPI *FIASetVB)(void*,DWORD,DWORD,void**,const DWORD*,const DWORD*);
typedef void (WINAPI *FIASetIB)(void*,void*,DWORD,DWORD);
typedef void (WINAPI *FIASetTop)(void*,DWORD);
typedef LONG (WINAPI *FCreateState)(void*,const void*,void**);
typedef void (WINAPI *FGetDesc)(void*,void*);
typedef void (WINAPI *FRSSet)(void*,void*);
typedef void (WINAPI *FRSGet)(void*,void**);
typedef void (WINAPI *FSetScissor)(void*,DWORD,const void*);
typedef void (WINAPI *FClearDS)(void*,void*,DWORD,float,BYTE);
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail; static int failLine;
#define CHK(c) do{if(!(c)){fail++;if(!failLine)failLine=__LINE__;}}while(0)
void __main(void){}
static void*dev; static void*ilCol;
static void draw_quad(float x0,float y0,float x1,float y1,
    float r,float g,float b,float a,int rev,float zz,float zz2){
  float verts[4][7]={
    {x0,y1,zz,r,g,b,a},{x1,y1,zz,r,g,b,a},
    {x0,y0,zz2,r,g,b,a},{x1,y0,zz2,r,g,b,a}};
  static DWORD vdesc[5]; z(vdesc,20); vdesc[0]=sizeof(verts);vdesc[2]=1;
  DWORD vinit[3]; vinit[0]=(DWORD)verts;vinit[1]=0;vinit[2]=0;
  void*vb=NULL; LONG hr=((FCreate)vt(dev)[71])(dev,vdesc,vinit,&vb);
  CHK(hr>=0&&vb);
  static const unsigned short idxN[6]={0,1,2,2,1,3};
  static const unsigned short idxR[6]={0,2,1,2,3,1};
  const unsigned short*idx=rev?idxR:idxN;
  static DWORD idesc[5]; z(idesc,20); idesc[0]=12;idesc[2]=2;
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
/* D3D10_RASTERIZER_DESC DWORDs: 0 Fill 1 Cull 2 FrontCCW 3 DepthBias
   4 DepthBiasClamp 5 SlopeScaledDepthBias 6 DepthClip 7 Scissor
   8 Multisample 9 AntialiasedLine */
static void*make_rs(DWORD fill,DWORD cull,DWORD fccw,LONG bias,DWORD scis,DWORD dclip){
  static DWORD desc[10]; z(desc,40);
  desc[0]=fill;desc[1]=cull;desc[2]=fccw;desc[3]=(DWORD)bias;
  desc[6]=dclip;desc[7]=scis;
  void*rs=NULL;
  LONG hr=((FCreateState)vt(dev)[85])(dev,desc,&rs);
  CHK(hr>=0&&rs);
  ((FRSSet)vt(dev)[29])(dev,rs);
  return rs;
}
void _start(void){
  static const BYTE iidT[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  HANDLE dll=LoadLibraryA("d10667d3d.dll"); CHK(dll!=NULL);
  FCreateSC csc=(FCreateSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain"); CHK(csc!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10667",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  static DWORD scdesc[15]; z(scdesc,60);
  scdesc[0]=320;scdesc[1]=240;scdesc[4]=28;scdesc[7]=1;
  scdesc[9]=0x20;scdesc[10]=1;scdesc[11]=(DWORD)hwnd;scdesc[12]=1;
  void*swap=NULL; dev=NULL;
  LONG hr=csc(NULL,1,NULL,0,29,scdesc,&swap,&dev);
  CHK(hr>=0&&swap&&dev);
  void*back=NULL; hr=((FGetBuf)vt(swap)[9])(swap,0,iidT,&back); CHK(hr>=0&&back);
  void*rtv=NULL; hr=((FCreateView)vt(dev)[76])(dev,back,NULL,&rtv); CHK(hr>=0&&rtv);
  void*rtvs[1]; rtvs[0]=rtv;
  ((FOMSet)vt(dev)[24])(dev,1,rtvs,NULL);
  float vp[6]; vp[0]=0;vp[1]=0;vp[2]=320;vp[3]=240;vp[4]=0;vp[5]=1;
  ((FSetVP)vt(dev)[30])(dev,1,vp);
  float blue[4]; blue[0]=0;blue[1]=0;blue[2]=1;blue[3]=1;
  ((FClear)vt(dev)[35])(dev,rtv,blue);
  static const BYTE bc[16]={0x44,0x58,0x42,0x43,0,0,0,0,0,0,0,0,0,0,0,0};
  static DWORD elemsC[14]; z(elemsC,56);
  elemsC[0]=(DWORD)"POSITION";elemsC[2]=6;elemsC[4]=0;
  elemsC[7]=(DWORD)"COLOR";elemsC[9]=2;elemsC[11]=0xFFFFFFFF;
  hr=((FCreateIL)vt(dev)[78])(dev,elemsC,2,bc,16,&ilCol);
  CHK(hr>=0&&ilCol);
  /* A left top: DepthClipEnable=1, z outside [0,1] clipped -> blue */
  void*rsA=make_rs(3,1,0,0,0,1);
  static DWORD gotDesc[10]; z(gotDesc,40);
  ((FGetDesc)vt(rsA)[7])(rsA,gotDesc);
  CHK(gotDesc[0]==3&&gotDesc[1]==1&&gotDesc[6]==1);
  void*gotRs=NULL; ((FRSGet)vt(dev)[60])(dev,&gotRs); CHK(gotRs==rsA);
  draw_quad(-1,0.5f,0,1,1,0,0,1,0,1.5f,1.5f);   /* red z=1.5 clipped */
  draw_quad(-1,0,0,0.5f,0,1,0,1,0,-0.5f,-0.5f); /* green z=-0.5 clipped */
  /* B right top: DepthClipEnable=0 clamps z, both land */
  void*rsB=make_rs(3,1,0,0,0,0);
  z(gotDesc,40); ((FGetDesc)vt(rsB)[7])(rsB,gotDesc);
  CHK(gotDesc[6]==0);
  draw_quad(0,0.5f,1,1,1,1,0,1,0,1.5f,1.5f);    /* yellow */
  draw_quad(0,0,1,0.5f,1,0,1,1,0,-0.5f,-0.5f);  /* magenta */
  /* C left bottom: gradient z top=1.5 bottom=0.5, clip on:
     upper half clipped (blue), lower half white lands */
  make_rs(3,1,0,0,0,1);
  draw_quad(-1,-1,0,0,1,1,1,1,0,1.5f,0.5f);
  /* D right bottom: viewport MinDepth=0 MaxDepth=0.5, DSV cleared
     0.5. z=0.75 maps to depth 0.375 < 0.5 passes (cyan); without
     the viewport map 0.75 would fail. z=0.9 -> 0.45 vs stored
     0.375 fails LESS, green must not land. */
  static DWORD dsdesc[9]; z(dsdesc,36);
  dsdesc[0]=320;dsdesc[1]=240;dsdesc[2]=1;dsdesc[3]=1;dsdesc[4]=45;
  dsdesc[5]=1;dsdesc[8]=0x40;
  void*dstex=NULL; hr=((FCreate)vt(dev)[73])(dev,dsdesc,NULL,&dstex);
  CHK(hr>=0&&dstex);
  void*dsv=NULL; hr=((FCreateView)vt(dev)[77])(dev,dstex,NULL,&dsv);
  CHK(hr>=0&&dsv);
  ((FOMSet)vt(dev)[24])(dev,1,rtvs,dsv);
  ((FClearDS)vt(dev)[36])(dev,dsv,3,0.5f,0);
  vp[4]=0;vp[5]=0.5f;
  ((FSetVP)vt(dev)[30])(dev,1,vp);
  make_rs(3,1,0,0,0,1);
  draw_quad(0,-1,1,0,0,1,1,1,0,0.75f,0.75f);    /* cyan */
  draw_quad(0,-1,1,0,0,1,0,1,0,0.9f,0.9f);      /* green must fail */
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(back)[11])(back,0,3,0,mapped); CHK(hr>=0&&mapped[0]!=0);
  if(mapped[0]){
    DWORD*fb=(DWORD*)mapped[0];
    DWORD al=fb[30*320+80], al2=fb[90*320+80];
    DWORD br=fb[30*320+240], br2=fb[90*320+240];
    DWORD ct=fb[140*320+80], cb=fb[220*320+80];
    DWORD dd=fb[180*320+240];
    /* fb dword = 0xAARRGGBB */
    CHK(((al>>16)&255)<60&&((al>>8)&255)<60&&(al&255)>200);    /* blue clipped */
    CHK(((al2>>16)&255)<60&&((al2>>8)&255)<60&&(al2&255)>200); /* blue clipped */
    CHK(((br>>16)&255)>200&&((br>>8)&255)>200&&(br&255)<60);   /* yellow clamp */
    CHK(((br2>>16)&255)>200&&((br2>>8)&255)<60&&(br2&255)>200);/* magenta clamp */
    CHK(((ct>>16)&255)<60&&((ct>>8)&255)<60&&(ct&255)>200);    /* blue grad top */
    CHK(((cb>>16)&255)>200&&((cb>>8)&255)>200&&(cb&255)>200);  /* white grad bot */
    CHK(((dd>>16)&255)<60&&((dd>>8)&255)>200&&(dd&255)>200);   /* cyan vp map */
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
