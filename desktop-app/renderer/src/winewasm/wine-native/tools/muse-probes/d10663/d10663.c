
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC; typedef unsigned char BYTE;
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
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) int WINAPI FillRect(HDC,const LONG*,HANDLE);
__declspec(dllimport) HANDLE WINAPI CreateSolidBrush(DWORD);
typedef LONG (WINAPI *FCreate)(HANDLE,DWORD,const BYTE*,void**,void*);
typedef LONG (WINAPI *FCreateDev)(void*,const BYTE*,void**,void*);
typedef LONG (WINAPI *FEnum)(void*,DWORD,void*,void*,DWORD);
typedef LONG (WINAPI *FStatus)(void*,const BYTE*);
typedef LONG (WINAPI *FQI)(void*,const BYTE*,void**);
typedef LONG (WINAPI *FCaps)(void*,DWORD*);
typedef LONG (WINAPI *FState)(void*,DWORD,void*);
typedef LONG (WINAPI *FFmt)(void*,const void*);
typedef LONG (WINAPI *FCoop)(void*,HWND,DWORD);
typedef LONG (WINAPI *FSimple)(void*);
typedef LONG (WINAPI *FInfo)(void*,BYTE*);
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void**vt(void*o){return *(void***)o;}
static int fail; static int enumCount; static DWORD enumTypes[4];
#define CHK(c) do{if(!(c))fail++;}while(0)
static BOOL WINAPI enumCb(const BYTE*inst,void*ref){
  if(enumCount<4)enumTypes[enumCount]=*(DWORD*)(inst+36);
  enumCount++; return 1;}
void __main(void){}
void _start(void){
  static const BYTE iidW[16]={0x30,0x80,0x79,0xBF,0x3A,0x48,0xA2,0x4D,0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00};
  static const BYTE iidA[16]={0x31,0x80,0x79,0xBF,0x3A,0x48,0xA2,0x4D,0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00};
  static const BYTE gKbd[16]={0x61,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
  static const BYTE gMouse[16]={0x60,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
  static const BYTE gBad[16]={1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
  HANDLE dll=LoadLibraryA("d10663di.dll"); CHK(dll!=NULL);
  FCreate create=(FCreate)GetProcAddress(dll,"DirectInput8Create"); CHK(create!=NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","d10663",0x10CF0000,40,40,656,518,NULL,NULL,GetModuleHandleA(NULL),NULL);
  CHK(hwnd!=NULL); ShowWindow(hwnd,5); UpdateWindow(hwnd);
  void*di=NULL; LONG hr=create(GetModuleHandleA(NULL),0x800,iidW,&di,NULL);
  CHK(hr>=0&&di);
  void*diA=NULL; hr=((FQI)vt(di)[0])(di,iidA,&diA); CHK(hr>=0&&diA);
  hr=((FEnum)vt(di)[4])(di,0,(void*)enumCb,NULL,1);
  CHK(hr>=0&&enumCount==2);
  CHK(((FStatus)vt(di)[5])(di,gKbd)==0);
  CHK(((FStatus)vt(di)[5])(di,gBad)!=0);
  void*kbd=NULL; hr=((FCreateDev)vt(di)[3])(di,gKbd,&kbd,NULL); CHK(hr>=0&&kbd);
  void*mouse=NULL; hr=((FCreateDev)vt(di)[3])(di,gMouse,&mouse,NULL); CHK(hr>=0&&mouse);
  void*bad=NULL; hr=((FCreateDev)vt(di)[3])(di,gBad,&bad,NULL); CHK(hr<0&&bad==NULL);
  static DWORD fmt[6]; z(fmt,24); fmt[0]=24; fmt[1]=16; fmt[2]=1; fmt[3]=256;
  CHK(((FFmt)vt(kbd)[11])(kbd,fmt)>=0);
  CHK(((FCoop)vt(kbd)[13])(kbd,hwnd,2|4)>=0);
  CHK(((FSimple)vt(kbd)[7])(kbd)>=0);
  CHK(((FSimple)vt(kbd)[25])(kbd)>=0);
  static BYTE keys[256]; int i; for(i=0;i<256;i++)keys[i]=0x55;
  CHK(((FState)vt(kbd)[9])(kbd,256,keys)>=0);
  int anyBad=0; for(i=0;i<256;i++)if(keys[i]!=0&&keys[i]!=0x80)anyBad=1;
  CHK(!anyBad);
  static DWORD caps[11]; z(caps,44); caps[0]=44;
  CHK(((FCaps)vt(kbd)[3])(kbd,caps)>=0&&(caps[1]&1));
  static BYTE info[1100]; z(info,1100);
  CHK(((FInfo)vt(kbd)[15])(kbd,info)>=0&&*(DWORD*)info==1100);
  CHK(info[40]=='K'&&info[42]=='e');
  CHK(((FSimple)vt(mouse)[7])(mouse)>=0);
  static LONG ms[5]; for(i=0;i<5;i++)ms[i]=0x7777;
  CHK(((FState)vt(mouse)[9])(mouse,20,ms)>=0);
  CHK(ms[0]>=-10000&&ms[0]<=10000&&ms[1]>=-10000&&ms[1]<=10000);
  CHK(((FSimple)vt(kbd)[8])(kbd)>=0);
  CHK(((FSimple)vt(mouse)[8])(mouse)>=0);
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){TranslateMessage(msg);DispatchMessageA(msg);}
    HDC dc=GetDC(hwnd);
    if(dc){LONG r[4]={0,0,640,480};
      FillRect(dc,r,CreateSolidBrush(fail?0x0000FF:0x800000));
      ReleaseDC(hwnd,dc);}
    Sleep(50);
  }
}
