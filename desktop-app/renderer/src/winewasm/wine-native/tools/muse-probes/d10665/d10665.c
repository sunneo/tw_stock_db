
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
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail;
#define CHK(c) do{if(!(c))fail++;}while(0)
void __main(void){}
static void*dev; static void*ilCol;
static void draw_quad(float x0,float y0,float x1,float y1,
    float r,float g,float b,float a){
  float verts[4][7]={
    {x0,y1,0.5f,r,g,b,a},{x1,y1,0.5f,r,g,b,a},
    {x0,y0,0.5f,r,g,b,a},{x1,y0,0.5f,r,g,b,a}};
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
/* D3D10_BLEND_DESC as DWORDs: 0 A2C, 1..8 BlendEnable, 9 Src, 10 Dest,
   11 Op, 12 SrcAlpha, 13 DestAlpha, 14 OpAlpha, 15 write masks */
static void*make_blend(DWORD enable,DWORD src,DWORD dst,DWORD op,
    DWORD srcA,DWORD dstA,DWORD opA,BYTE mask){
  static DWORD desc[17]; z(desc,68);
  desc[1]=enable;desc[9]=src;desc[10]=dst;desc[11]=op;
  desc[12]=srcA;desc[13]=dstA;desc[14]=opA;
  ((BYTE*)desc)[60]=mask;
  void*bs=NULL;
  LONG hr=((FCreateState)vt(dev)[83])(dev,desc,&bs);
  CHK(hr>=0&&bs);
  return bs;
}
void _start(void){
  static const BYTE iidT[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  HANDLE dll=LoadLibraryA("d10665d3d.dll"); CHK(dll!=NULL);
  FCreateSC csc=(FCreateSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain"); CHK(csc!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10665",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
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
  float black[4]; black[0]=black[1]=black[2]=0;black[3]=1;
  ((FClear)vt(dev)[35])(dev,rtv,black);
  static const BYTE bc[16]={0x44,0x58,0x42,0x43,0,0,0,0,0,0,0,0,0,0,0,0};
  static DWORD elemsC[14]; z(elemsC,56);
  elemsC[0]=(DWORD)"POSITION";elemsC[2]=6;elemsC[4]=0;
  elemsC[7]=(DWORD)"COLOR";elemsC[9]=2;elemsC[11]=0xFFFFFFFF;
  hr=((FCreateIL)vt(dev)[78])(dev,elemsC,2,bc,16,&ilCol);
  CHK(hr>=0&&ilCol);
  /* base bands, no blend bound: A blue, B green, C grey, D blue */
  draw_quad(-1,0.5f,1,1,0,0,1,1);
  draw_quad(-1,0,1,0.5f,0,1,0,1);
  draw_quad(-1,-0.5f,1,0,0.8f,0.8f,0.8f,1);
  draw_quad(-1,-1,1,-0.5f,0,0,1,1);
  /* A: SRC_ALPHA/INV_SRC_ALPHA ADD, alpha ONE/ZERO; red a=0.5 over blue
     -> (128,0,128) alpha 128 */
  void*bsA=make_blend(1,5,6,1,2,1,1,0xF);
  static DWORD gotDesc[17]; z(gotDesc,68);
  ((FGetDesc)vt(bsA)[7])(bsA,gotDesc);
  CHK(gotDesc[1]==1&&gotDesc[9]==5&&gotDesc[10]==6&&gotDesc[11]==1);
  CHK(gotDesc[12]==2&&gotDesc[13]==1&&((BYTE*)gotDesc)[60]==0xF);
  float bf[4]; bf[0]=bf[1]=bf[2]=0.5f;bf[3]=1;
  ((FOMSetBlend)vt(dev)[25])(dev,bsA,bf,0xFFFFFFFF);
  void*gotBs=NULL; float gotBf[4]; DWORD gotMask=0;
  ((FOMGetBlend)vt(dev)[57])(dev,&gotBs,gotBf,&gotMask);
  CHK(gotBs==bsA&&gotMask==0xFFFFFFFF&&gotBf[0]==0.5f);
  draw_quad(-1,0.5f,1,1,1,0,0,0.5f);
  /* B left: ONE/ONE ADD (0.25,0,0.5) over green -> (64,255,128);
     B right: BLEND_FACTOR/INV_BLEND_FACTOR white over green, f=0.5
     -> (128,255,128) */
  void*bsB=make_blend(1,2,2,1,2,1,1,0xF);
  ((FOMSetBlend)vt(dev)[25])(dev,bsB,bf,0xFFFFFFFF);
  draw_quad(-1,0,0,0.5f,0.25f,0,0.5f,1);
  void*bsB2=make_blend(1,14,15,1,2,1,1,0xF);
  ((FOMSetBlend)vt(dev)[25])(dev,bsB2,bf,0xFFFFFFFF);
  draw_quad(0,0,1,0.5f,1,1,1,1);
  /* C: ONE/ONE REV_SUBTRACT (dest-src): grey 0.8 - (0.3,0.8,0) -> (127,0,204) */
  void*bsC=make_blend(1,2,2,3,2,1,1,0xF);
  ((FOMSetBlend)vt(dev)[25])(dev,bsC,bf,0xFFFFFFFF);
  draw_quad(-1,-0.5f,1,0,0.3f,0.8f,0,1);
  /* D left: blend disabled, write mask R only; red over blue
     -> (255,0,255). D right: mask 0; green must not land -> blue */
  void*bsD=make_blend(0,2,2,1,2,1,1,0x1);
  ((FOMSetBlend)vt(dev)[25])(dev,bsD,bf,0xFFFFFFFF);
  draw_quad(-1,-1,0,-0.5f,1,0,0,1);
  void*bsD2=make_blend(0,2,2,1,2,1,1,0x0);
  ((FOMSetBlend)vt(dev)[25])(dev,bsD2,bf,0xFFFFFFFF);
  draw_quad(0,-1,1,-0.5f,0,1,0,1);
  /* unbind: opaque yellow dot must overwrite band A centre-right */
  ((FOMSetBlend)vt(dev)[25])(dev,NULL,bf,0xFFFFFFFF);
  draw_quad(0.4f,0.65f,0.6f,0.85f,1,1,0,1);
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(back)[11])(back,0,3,0,mapped); CHK(hr>=0&&mapped[0]!=0);
  if(mapped[0]){
    DWORD*fb=(DWORD*)mapped[0];
    DWORD a=fb[30*320+80], dot=fb[30*320+240];
    DWORD bl=fb[90*320+80], br=fb[90*320+240];
    DWORD c=fb[150*320+160];
    DWORD dl=fb[210*320+80], dr=fb[210*320+240];
    /* fb dword = 0xAARRGGBB */
    CHK(((a>>16)&255)>100&&((a>>16)&255)<160&&((a>>8)&255)<40&&(a&255)>100&&(a&255)<160);
    CHK(((a>>24)&255)>100&&((a>>24)&255)<160);
    CHK(((dot>>16)&255)>200&&((dot>>8)&255)>200&&(dot&255)<60);
    CHK(((bl>>16)&255)>40&&((bl>>16)&255)<90&&((bl>>8)&255)>200&&(bl&255)>100&&(bl&255)<160);
    CHK(((br>>16)&255)>100&&((br>>16)&255)<160&&((br>>8)&255)>200&&(br&255)>100&&(br&255)<160);
    CHK(((c>>16)&255)>100&&((c>>16)&255)<160&&((c>>8)&255)<40&&(c&255)>180);
    CHK(((dl>>16)&255)>200&&((dl>>8)&255)<60&&(dl&255)>200);
    CHK(((dr>>16)&255)<60&&((dr>>8)&255)<60&&(dr&255)>200);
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
