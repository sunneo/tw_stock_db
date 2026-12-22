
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
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail;
#define CHK(c) do{if(!(c))fail++;}while(0)
void __main(void){}
void _start(void){
  static const BYTE iidT[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  HANDLE dll=LoadLibraryA("d10662d3d.dll"); CHK(dll!=NULL);
  FCreateSC csc=(FCreateSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain"); CHK(csc!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10662",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  static DWORD scdesc[15]; z(scdesc,60);
  scdesc[0]=640;scdesc[1]=480;scdesc[4]=28;scdesc[7]=1;
  scdesc[9]=0x20;scdesc[10]=1;scdesc[11]=(DWORD)hwnd;scdesc[12]=1;
  void*swap=NULL; void*dev=NULL;
  LONG hr=csc(NULL,1,NULL,0,29,scdesc,&swap,&dev);
  CHK(hr>=0&&swap&&dev);
  void*back=NULL; hr=((FGetBuf)vt(swap)[9])(swap,0,iidT,&back); CHK(hr>=0&&back);
  void*rtv=NULL; hr=((FCreateView)vt(dev)[76])(dev,back,NULL,&rtv); CHK(hr>=0&&rtv);
  void*rtvs[1]; rtvs[0]=rtv;
  ((FOMSet)vt(dev)[24])(dev,1,rtvs,NULL);
  float vp[6]; vp[0]=0;vp[1]=0;vp[2]=640;vp[3]=480;vp[4]=0;vp[5]=1;
  ((FSetVP)vt(dev)[30])(dev,1,vp);
  float black[4]; black[0]=black[1]=black[2]=0;black[3]=1;
  ((FClear)vt(dev)[35])(dev,rtv,black);
  /* quad: POSITION float3 + COLOR float4, stride 28 */
  static const float verts[4][7]={
    {-1,1,0, 1,0,0,1},{1,1,0, 0,1,0,1},
    {-1,-1,0, 0,0,1,1},{1,-1,0, 1,1,0,1}};
  static DWORD vdesc[5]; z(vdesc,20); vdesc[0]=sizeof(verts);vdesc[1]=0;vdesc[2]=1;
  DWORD vinit[3]; vinit[0]=(DWORD)verts;vinit[1]=0;vinit[2]=0;
  void*vb=NULL; hr=((FCreate)vt(dev)[71])(dev,vdesc,vinit,&vb); CHK(hr>=0&&vb);
  static const unsigned short idx[6]={0,1,2,2,1,3};
  static DWORD idesc[5]; z(idesc,20); idesc[0]=sizeof(idx);idesc[2]=2;
  DWORD iinit[3]; iinit[0]=(DWORD)idx;iinit[1]=0;iinit[2]=0;
  void*ib=NULL; hr=((FCreate)vt(dev)[71])(dev,idesc,iinit,&ib); CHK(hr>=0&&ib);
  /* input layout: POSITION fmt6 off0, COLOR fmt2 off12 (append for color) */
  static DWORD elems[14]; z(elems,56);
  elems[0]=(DWORD)"POSITION"; elems[1]=0; elems[2]=6; elems[3]=0; elems[4]=0; elems[5]=0; elems[6]=0;
  elems[7]=(DWORD)"COLOR"; elems[8]=0; elems[9]=2; elems[10]=0; elems[11]=0xFFFFFFFF; elems[12]=0; elems[13]=0;
  static const BYTE bc[16]={0x44,0x58,0x42,0x43,0,0,0,0,0,0,0,0,0,0,0,0};
  void*il=NULL; hr=((FCreateIL)vt(dev)[78])(dev,elems,2,bc,16,&il); CHK(hr>=0&&il);
  ((FSetIL)vt(dev)[11])(dev,il);
  void*vbs[1]; vbs[0]=vb; DWORD stride=28,off=0;
  ((FIASetVB)vt(dev)[12])(dev,0,1,vbs,&stride,&off);
  ((FIASetIB)vt(dev)[13])(dev,ib,57,0);
  ((FIASetTop)vt(dev)[18])(dev,4);
  ((FDrawIdx)vt(dev)[8])(dev,6,0,0);
  /* white center triangle via non-indexed Draw, second VB */
  static const float tri[3][7]={
    {0,0.25f,0, 1,1,1,1},{-0.25f,-0.25f,0, 1,1,1,1},{0.25f,-0.25f,0, 1,1,1,1}};
  static DWORD tdesc[5]; z(tdesc,20); tdesc[0]=sizeof(tri);tdesc[2]=1;
  DWORD tinit[3]; tinit[0]=(DWORD)tri;tinit[1]=0;tinit[2]=0;
  void*tb=NULL; hr=((FCreate)vt(dev)[71])(dev,tdesc,tinit,&tb); CHK(hr>=0&&tb);
  vbs[0]=tb;
  ((FIASetVB)vt(dev)[12])(dev,0,1,vbs,&stride,&off);
  ((FDraw)vt(dev)[9])(dev,3,0);
  /* verify via Map */
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(back)[11])(back,0,3,0,mapped); CHK(hr>=0&&mapped[0]!=0);
  if(mapped[0]){
    DWORD*fb=(DWORD*)mapped[0];
    DWORD tl=fb[10*640+10],tr=fb[10*640+629],bl=fb[469*640+10],br=fb[469*640+629];
    DWORD ctr=fb[240*640+320];
    CHK(((tl>>16)&255)>200&&((tl>>8)&255)<60&&(tl&255)<60);
    CHK(((tr>>8)&255)>200&&((tr>>16)&255)<60&&(tr&255)<60);
    CHK((bl&255)>200&&((bl>>16)&255)<60&&((bl>>8)&255)<60);
    CHK(((br>>16)&255)>200&&((br>>8)&255)>200&&(br&255)<60);
    CHK(((ctr>>16)&255)>200&&((ctr>>8)&255)>200&&(ctr&255)>200);
    int x,y;
    for(y=0;y<20;y++)for(x=300;x<340;x++)
      fb[y*640+x]=fail?0xFFFF0000:0xFF000080;
  }
  ((FUnmap)vt(back)[12])(back,0);
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){TranslateMessage(msg);DispatchMessageA(msg);}
    ((FPresent)vt(swap)[8])(swap,0,0);
    Sleep(16);
  }
}
