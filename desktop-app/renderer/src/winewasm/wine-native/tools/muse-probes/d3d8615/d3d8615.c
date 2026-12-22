
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef unsigned char BYTE;
typedef unsigned UINT;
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
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static char logbuf[512]; static int logn;
static void logc(char c){ if(logn<500)logbuf[logn++]=c; }
static void logs(const char*s){ while(*s)logc(*s++); }
static void logi(int v){ char t[16]; int n=0; if(v<0){logc('-');v=-v;}
  if(!v){logc('0');return;} while(v){t[n++]='0'+v%10;v/=10;}
  while(n)logc(t[--n]); }
static void logflush(void){
  HANDLE h=CreateFileA("d3d8615-result.txt",0x40000000,0,NULL,2,0x80,NULL);
  DWORD w=0; if(h==(HANDLE)-1)return;
  WriteFile(h,logbuf,logn,&w,NULL); CloseHandle(h);
}
/* COM call helpers: object = { void**vt; } */
#define VT(o,i) (((void**)*(void**)(o))[(i)])
typedef void* (WINAPI *FCreate8)(UINT);
typedef UINT (WINAPI *FCount)(void*);
typedef LONG (WINAPI *FEnum)(void*,UINT,UINT,DWORD*);
typedef LONG (WINAPI *FCreateDev)(void*,UINT,UINT,HWND,DWORD,void*,void**);
typedef LONG (WINAPI *FClear)(void*,DWORD,const void*,DWORD,DWORD,float,DWORD);
typedef LONG (WINAPI *FPresent)(void*,const void*,const void*,HWND,const void*);
typedef LONG (WINAPI *FBackBuf)(void*,UINT,UINT,void**);
typedef LONG (WINAPI *FDesc)(void*,DWORD*);
typedef LONG (WINAPI *FLock)(void*,void*,const void*,DWORD);
typedef LONG (WINAPI *FUnlock)(void*);
typedef LONG (WINAPI *FSetRS)(void*,DWORD,DWORD);
typedef LONG (WINAPI *FGetRS)(void*,DWORD,DWORD*);
typedef LONG (WINAPI *FSetVP)(void*,const DWORD*);
typedef LONG (WINAPI *FGetVP)(void*,DWORD*);
typedef LONG (WINAPI *FCreateTex)(void*,UINT,UINT,UINT,DWORD,DWORD,DWORD,void**);
typedef LONG (WINAPI *FCreateVB)(void*,UINT,DWORD,DWORD,DWORD,void**);
typedef LONG (WINAPI *FBeginEnd)(void*);
static void *dev;
static void paint(int passA,int passB,int passC,int passD){
  void *bb=NULL; DWORD lr[2];
  if(!dev)return;
  if(((FBackBuf)VT(dev,16))(dev,0,0,&bb)!=0||!bb)return;
  if(((FLock)VT(bb,9))(bb,lr,NULL,0)!=0)return;
  DWORD *bits=(DWORD*)lr[1]; int pitch=lr[0]/4; int x,y;
  DWORD cA=passA?0xFFFF0000:0xFF404040, cB=passB?0xFF00FF00:0xFF404040;
  DWORD cC=passC?0xFF0000FF:0xFF404040, cD=passD?0xFFFFFF00:0xFF404040;
  for(y=0;y<480;y++)for(x=0;x<640;x++)
    bits[y*pitch+x]= y<240 ? (x<320?cA:cB) : (x<320?cC:cD);
  ((FUnlock)VT(bb,10))(bb);
}
void _start(void){
  HANDLE inst=GetModuleHandleA(NULL);
  HWND hwnd=CreateWindowExA(0,"STATIC","D3D8TEST",0x10000000|0x80000000,0,0,640,480,NULL,NULL,inst,NULL);
  ShowWindow(hwnd,5); UpdateWindow(hwnd);
  int passA=0,passB=0,passC=0,passD=0;
  HANDLE dll=LoadLibraryA("d3d8615.dll");
  FCreate8 create8=dll?(FCreate8)GetProcAddress(dll,"Direct3DCreate8"):NULL;
  void *d3d=create8?create8(220):NULL;
  logs("dll="); logi(dll!=NULL); logs(" create8="); logi(create8!=NULL);
  logs(" d3d="); logi(d3d!=NULL);
  if(d3d){
    UINT cnt=((FCount)VT(d3d,4))(d3d);
    DWORD mode[4]; z(mode,16);
    LONG hrEnum=((FEnum)VT(d3d,7))(d3d,0,0,mode);
    DWORD pp[13]; z(pp,52);
    pp[0]=640; pp[1]=480; pp[2]=21; pp[3]=1; pp[5]=1; /* SwapEffect DISCARD */
    pp[6]=(DWORD)hwnd; pp[7]=1; /* Windowed */
    pp[8]=1; pp[9]=75; /* EnableAutoDepthStencil, D16 */
    LONG hrDev=((FCreateDev)VT(d3d,15))(d3d,0,1,hwnd,0x20,pp,&dev);
    logs(" cnt="); logi((int)cnt); logs(" mode="); logi((int)mode[0]);
    logc('x'); logi((int)mode[1]); logc('/'); logi((int)mode[3]);
    logs(" hrDev="); logi((int)hrDev); logs(" dev="); logi(dev!=NULL);
    passA=(cnt==1&&hrEnum==0&&mode[0]==640&&mode[1]==480&&hrDev==0&&dev!=NULL);
  }
  if(dev){
    /* B: Clear + backbuffer LockRect readback + GetDesc */
    LONG hrClear=((FClear)VT(dev,35))(dev,0,NULL,1|2,0xFF204060,1.0f,0);
    void *bb=NULL;
    LONG hrBB=((FBackBuf)VT(dev,16))(dev,0,0,&bb);
    DWORD desc[8]; z(desc,32);
    LONG hrDesc=bb?((FDesc)VT(bb,8))(bb,desc):-1;
    DWORD lr[2]; z(lr,8);
    LONG hrLock=bb?((FLock)VT(bb,9))(bb,lr,NULL,0):-1;
    DWORD px=0,px2=0;
    if(hrLock==0&&lr[1]){ DWORD*b=(DWORD*)lr[1]; px=b[0]; px2=b[479*(lr[0]/4)+639]; }
    if(bb)((FUnlock)VT(bb,10))(bb);
    logs(" clear="); logi((int)hrClear); logs(" desc="); logi((int)desc[0]);
    logc('x'); logi((int)desc[1]); logs(" pitch="); logi((int)lr[0]);
    logs(" px="); logi((int)(px>>16&255)); logc(','); logi((int)(px>>8&255));
    logc(','); logi((int)(px&255));
    passB=(hrClear==0&&hrBB==0&&hrDesc==0&&desc[0]==640&&desc[1]==480&&
           hrLock==0&&lr[0]==2560&&px==0xFF204060&&px2==0xFF204060);
    /* C: render state + viewport roundtrip, Begin/EndScene */
    ((FSetRS)VT(dev,49))(dev,7,0); /* D3DRS_ZENABLE=FALSE */
    DWORD rs=99; ((FGetRS)VT(dev,50))(dev,7,&rs);
    DWORD vp[6]={0,0,640,480,0,0x3F800000}; DWORD vp2[6]; z(vp2,24);
    ((FSetVP)VT(dev,39))(dev,vp); ((FGetVP)VT(dev,40))(dev,vp2);
    LONG hrB=((FBeginEnd)VT(dev,33))(dev);
    LONG hrE=((FBeginEnd)VT(dev,34))(dev);
    logs(" rs="); logi((int)rs); logs(" vp="); logi((int)vp2[2]);
    logc('x'); logi((int)vp2[3]);
    passC=(rs==0&&vp2[2]==640&&vp2[3]==480&&hrB==0&&hrE==0);
    /* D: CreateTexture + CreateVertexBuffer, lock/write/readback */
    void *tex=NULL,*vb=NULL;
    LONG hrTex=((FCreateTex)VT(dev,20))(dev,64,64,1,0,21,1,&tex);
    DWORD tlr[2]; z(tlr,8); DWORD tpx=0;
    if(tex&&((FLock)VT(tex,9))(tex,tlr,NULL,0)==0&&tlr[1]){
      DWORD*b=(DWORD*)tlr[1]; b[0]=0xFF112233; b[63*(tlr[0]/4)+63]=0xFF445566;
      tpx=b[0]; ((FUnlock)VT(tex,10))(tex);
    }
    LONG hrVB=((FCreateVB)VT(dev,23))(dev,1024,0,0x44,1,&vb);
    logs(" tex="); logi((int)hrTex); logc('/'); logi(tex!=NULL);
    logs(" vb="); logi((int)hrVB); logc('/'); logi(vb!=NULL);
    passD=(hrTex==0&&tex!=NULL&&tpx==0xFF112233&&hrVB==0&&vb!=NULL);
  }
  logs(" pass="); logi(passA); logi(passB); logi(passC); logi(passD);
  logc('\n'); logflush();
  paint(passA,passB,passC,passD);
  for(;;){
    BYTE msg[28];
    while(PeekMessageA(msg,NULL,0,0,1)){ TranslateMessage(msg); DispatchMessageA(msg); }
    if(dev)((FPresent)VT(dev,15))(dev,NULL,NULL,NULL,NULL);
    Sleep(16);
  }
}
