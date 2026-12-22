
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
typedef LONG (WINAPI *FCreateDev)(void*,DWORD,HANDLE,DWORD,DWORD,void**);
typedef LONG (WINAPI *FGetBuf)(void*,DWORD,const void*,void**);
typedef LONG (WINAPI *FCreate)(void*,const void*,const void*,void**);
typedef LONG (WINAPI *FCreateView)(void*,void*,const void*,void**);
typedef void (WINAPI *FClear)(void*,void*,const float*);
typedef void (WINAPI *FCopyRegion)(void*,void*,DWORD,DWORD,DWORD,DWORD,void*,DWORD,const void*);
typedef void (WINAPI *FOMSet)(void*,DWORD,void**,void*);
typedef void (WINAPI *FOMGet)(void*,DWORD,void**,void**);
typedef LONG (WINAPI *FPresent)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FMap)(void*,DWORD,DWORD,DWORD,void*);
typedef void (WINAPI *FUnmap)(void*,DWORD);
typedef void (WINAPI *FGetDesc)(void*,void*);
typedef LONG (WINAPI *FCheckFmt)(void*,DWORD,DWORD*);
typedef DWORD (WINAPI *FGetFlags)(void*);
typedef void (WINAPI *FSetVP)(void*,DWORD,const void*);
typedef void (WINAPI *FGetVP)(void*,DWORD*,void*);
typedef void (WINAPI *FDraw)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FCreateShader)(void*,const void*,DWORD,void**);
typedef void (WINAPI *FSetShader)(void*,void*);
typedef LONG (WINAPI *FCreateIL)(void*,const void*,DWORD,const void*,DWORD,void**);
typedef void (WINAPI *FSetIL)(void*,void*);
typedef void (WINAPI *FGetRes)(void*,void**);
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail;
#define CHK(c) do{if(!(c))fail++;}while(0)
void __main(void){}
void _start(void){
  static const BYTE iidT[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  HANDLE dll=LoadLibraryA("d10660d3d.dll"); CHK(dll!=NULL);
  FCreateSC csc=(FCreateSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain"); CHK(csc!=NULL);
  FCreateDev cd=(FCreateDev)GetProcAddress(dll,"D3D10CreateDevice"); CHK(cd!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10660",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  static DWORD scdesc[15]; z(scdesc,60);
  scdesc[0]=640;scdesc[1]=480;scdesc[4]=28;scdesc[7]=1;
  scdesc[9]=0x20;scdesc[10]=1;scdesc[11]=(DWORD)hwnd;scdesc[12]=1;
  void*swap=NULL; void*dev=NULL;
  LONG hr=csc(NULL,1,NULL,0,29,scdesc,&swap,&dev);
  CHK(hr>=0&&swap&&dev);
  void*dev2=NULL; hr=cd(NULL,1,NULL,0,29,&dev2); CHK(hr>=0&&dev2);
  DWORD sup=0; hr=((FCheckFmt)vt(dev)[90])(dev,28,&sup); CHK(hr>=0&&sup!=0);
  CHK(((FGetFlags)vt(dev)[94])(dev)==0);
  void*back=NULL; hr=((FGetBuf)vt(swap)[9])(swap,0,iidT,&back); CHK(hr>=0&&back);
  void*bad=NULL; hr=((FGetBuf)vt(swap)[9])(swap,3,iidT,&bad); CHK(hr<0);
  static DWORD tdesc[11]; z(tdesc,44);
  tdesc[0]=640;tdesc[1]=480;tdesc[2]=1;tdesc[3]=1;tdesc[4]=28;tdesc[5]=1;
  tdesc[7]=0;tdesc[8]=0x20;
  static DWORD got[11]; ((FGetDesc)vt(back)[10])(back,got);
  CHK(got[0]==640&&got[1]==480&&got[4]==28);
  void*rtv=NULL; hr=((FCreateView)vt(dev)[76])(dev,back,NULL,&rtv); CHK(hr>=0&&rtv);
  void*res=NULL; ((FGetRes)vt(rtv)[7])(rtv,&res); CHK(res==back);
  void*rtvs[1]; rtvs[0]=rtv;
  ((FOMSet)vt(dev)[24])(dev,1,rtvs,NULL);
  void*grtv[1]; void*gdsv=NULL; grtv[0]=NULL;
  ((FOMGet)vt(dev)[56])(dev,1,grtv,&gdsv); CHK(grtv[0]==rtv&&gdsv==NULL);
  float vp[6]; vp[0]=0;vp[1]=0;vp[2]=640;vp[3]=480;vp[4]=0;vp[5]=1;
  ((FSetVP)vt(dev)[30])(dev,1,vp);
  float gvp[6]; DWORD nvp=1; z(gvp,24);
  ((FGetVP)vt(dev)[61])(dev,&nvp,gvp); CHK(nvp==1&&gvp[2]==640&&gvp[3]==480);
  /* buffer create + map write/read */
  static DWORD bdesc[5]; z(bdesc,20); bdesc[0]=256;bdesc[1]=2;bdesc[2]=1;bdesc[3]=0x10000;
  void*buf=NULL; hr=((FCreate)vt(dev)[71])(dev,bdesc,NULL,&buf); CHK(hr>=0&&buf);
  BYTE*bp=NULL; hr=((FMap)vt(buf)[11])(buf,0,2,0,&bp); CHK(hr>=0&&bp);
  if(bp){bp[0]=0x5A;bp[255]=0xA5;CHK(bp[0]==0x5A&&bp[255]==0xA5);}
  ((FUnmap)vt(buf)[12])(buf,0);
  /* shaders + input layout storage */
  static const BYTE bc[16]={0x44,0x58,0x42,0x43,0,0,0,0,0,0,0,0,0,0,0,0};
  void*vs=NULL; hr=((FCreateShader)vt(dev)[79])(dev,bc,16,&vs); CHK(hr>=0&&vs);
  void*ps=NULL; hr=((FCreateShader)vt(dev)[82])(dev,bc,16,&ps); CHK(hr>=0&&ps);
  ((FSetShader)vt(dev)[7])(dev,vs);
  ((FSetShader)vt(dev)[5])(dev,ps);
  void*il=NULL; hr=((FCreateIL)vt(dev)[78])(dev,NULL,0,bc,16,&il); CHK(hr>=0&&il);
  ((FSetIL)vt(dev)[11])(dev,il);
  ((FDraw)vt(dev)[9])(dev,3,0); /* counted only, no raster claim */
  /* quadrants: 320x240 textures cleared via RTV, copied to backbuffer */
  static const float cols[4][4]={{1,0,0,1},{0,1,0,1},{0,0,1,1},{1,1,0,1}};
  int q;
  for(q=0;q<4;q++){
    static DWORD qd[11]; z(qd,44);
    qd[0]=320;qd[1]=240;qd[2]=1;qd[3]=1;qd[4]=28;qd[5]=1;qd[8]=0x20;
    void*tex=NULL; hr=((FCreate)vt(dev)[73])(dev,qd,NULL,&tex); CHK(hr>=0&&tex);
    void*qv=NULL; hr=((FCreateView)vt(dev)[76])(dev,tex,NULL,&qv); CHK(hr>=0&&qv);
    ((FClear)vt(dev)[35])(dev,qv,cols[q]);
    ((FCopyRegion)vt(dev)[32])(dev,back,0,(q&1)*320,(q>>1)*240,0,tex,0,NULL);
  }
  /* center marker via backbuffer Map: navy = self-check pass */
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(back)[11])(back,0,3,0,mapped); CHK(hr>=0&&mapped[1]==2560&&mapped[0]!=0);
  if(mapped[0]){
    DWORD*fb=(DWORD*)mapped[0]; int x,y;
    CHK(fb[0]==0xFFFF0000); CHK(fb[639]==0xFF00FF00);
    CHK(fb[479*640]==0xFF0000FF); CHK(fb[479*640+639]==0xFFFFFF00);
    for(y=220;y<260;y++)for(x=300;x<340;x++)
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
