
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
typedef LONG (WINAPI *FCreate)(const void*,void**);
typedef LONG (WINAPI *F2)(void*,DWORD,void**);
typedef LONG (WINAPI *FDesc)(void*,void*);
typedef LONG (WINAPI *FModes)(void*,DWORD,DWORD,DWORD*,void*);
typedef LONG (WINAPI *FSwap)(void*,void*,void*,void**);
typedef LONG (WINAPI *FPresent)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FBuf)(void*,DWORD,const void*,void**);
typedef LONG (WINAPI *FMap)(void*,void*,DWORD);
typedef LONG (WINAPI *F1)(void*);
typedef LONG (WINAPI *FResize)(void*,DWORD,DWORD,DWORD,DWORD,DWORD);
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail;
#define CHK(c) do{if(!(c))fail++;}while(0)
void __main(void){}
void _start(void){
  static const BYTE iidF[16]={0xec,0x66,0x71,0x7b,0xc7,0x21,0xae,0x44,0xb2,0x1a,0xc9,0xae,0x32,0x1a,0xe3,0x69};
  static const BYTE iidT[16]={0x15,0xcd,0xf8,0x6f,0x95,0xd2,0x4e,0x4c,0x9a,0xb4,0x48,0x95,0x35,0xd3,0x4f,0x9c};
  HANDLE dll=LoadLibraryA("dx659dx.dll"); CHK(dll!=NULL);
  FCreate create=(FCreate)GetProcAddress(dll,"CreateDXGIFactory"); CHK(create!=NULL);
  FCreate create1=(FCreate)GetProcAddress(dll,"CreateDXGIFactory1"); CHK(create1!=NULL);
  void*factory=NULL; LONG hr=create(iidF,&factory); CHK(hr>=0&&factory);
  void*adapter=NULL; hr=((F2)vt(factory)[7])(factory,0,&adapter); CHK(hr>=0&&adapter);
  void*bad=NULL; hr=((F2)vt(factory)[7])(factory,999,&bad); CHK(hr<0&&!bad);
  static BYTE desc[512]; z(desc,512);
  hr=((FDesc)vt(adapter)[8])(adapter,desc); CHK(hr>=0);
  CHK(*(DWORD*)(desc+256)!=0); CHK(desc[0]!=0);
  void*output=NULL; hr=((F2)vt(adapter)[7])(adapter,0,&output); CHK(hr>=0&&output);
  void*bad2=NULL; hr=((F2)vt(adapter)[7])(adapter,5,&bad2); CHK(hr<0);
  static BYTE odesc[128]; hr=((FDesc)vt(output)[7])(output,odesc); CHK(hr>=0);
  CHK(*(LONG*)(odesc+72)==1024);
  DWORD nmodes=0; hr=((FModes)vt(output)[8])(output,87,0,&nmodes,NULL);
  CHK(hr>=0&&nmodes==4);
  static BYTE modes[28*4]; nmodes=4;
  hr=((FModes)vt(output)[8])(output,87,0,&nmodes,modes); CHK(hr>=0&&nmodes==4);
  CHK(*(DWORD*)modes==640&&*(DWORD*)(modes+4)==480);
  HWND hwnd=CreateWindowExA(0,"STATIC","dx659",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  static DWORD scdesc[15]; z(scdesc,60);
  scdesc[0]=640;scdesc[1]=480;scdesc[2]=60;scdesc[3]=1;scdesc[4]=87;
  scdesc[7]=1;scdesc[9]=0x20;scdesc[10]=1;scdesc[11]=(DWORD)hwnd;scdesc[12]=1;
  void*swap=NULL; hr=((FSwap)vt(factory)[10])(factory,NULL,scdesc,&swap);
  CHK(hr>=0&&swap);
  static DWORD sdesc[15]; hr=((FDesc)vt(swap)[12])(swap,sdesc); CHK(hr>=0);
  CHK(sdesc[0]==640&&sdesc[1]==480&&sdesc[11]==(DWORD)hwnd);
  void*tex=NULL; hr=((FBuf)vt(swap)[9])(swap,0,iidT,&tex); CHK(hr>=0&&tex);
  void*bad3=NULL; hr=((FBuf)vt(swap)[9])(swap,3,iidT,&bad3); CHK(hr<0);
  static BYTE tdesc[64]; hr=((FDesc)vt(tex)[14])(tex,tdesc); CHK(hr>=0);
  CHK(*(DWORD*)tdesc==640&&*(DWORD*)(tdesc+4)==480);
  DWORD mapped[2]; mapped[0]=0;mapped[1]=0;
  hr=((FMap)vt(tex)[12])(tex,mapped,2); CHK(hr>=0&&mapped[0]==2560&&mapped[1]!=0);
  DWORD*fb=(DWORD*)mapped[1]; int x,y;
  for(y=0;y<480;y++)for(x=0;x<640;x++){
    DWORD c=(y<240)?(x<320?0xFFFF0000:0xFF00FF00):(x<320?0xFF0000FF:0xFFFFFF00);
    if(x>=300&&x<340&&y>=220&&y<260)c=fail?0xFFFF0000:0xFF000080;
    fb[y*640+x]=c;}
  hr=((F1)vt(tex)[13])(tex); CHK(hr>=0);
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){TranslateMessage(msg);DispatchMessageA(msg);}
    ((FPresent)vt(swap)[8])(swap,0,0);
    Sleep(16);
  }
}
