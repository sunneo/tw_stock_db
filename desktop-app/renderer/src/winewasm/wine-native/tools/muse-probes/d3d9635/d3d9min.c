/* d3d9 step-1 acceptance: Direct3DCreate9, IDirect3D9 vt17 queries
 * (mode count/enum with format arg, multisample quality out,
 * CheckDeviceFormatConversion at vt13, caps vt14, monitor vt15,
 * CreateDevice vt16 with 14-DWORD PP9), then device Clear+Present
 * loop (device vt still D3D8 table this step: Begin 34 End 35
 * Clear 36 Present 15). Green screen = all checks pass, red = fail. */
#include <windows.h>
static int g_fail;
typedef void*Obj;
static void**vt(Obj o){return *(void***)o;}
static void chk(int ok){ if(!ok)g_fail++; }
void __main(void){}
void *memcpy(void*d,const void*s,unsigned n){unsigned char*a=d;const unsigned char*b=s;while(n--)*a++=*b++;return d;}
void *memset(void*d,int v,unsigned n){unsigned char*a=d;while(n--)*a++=(unsigned char)v;return d;}
int main(void);
void _start(void){ExitProcess((UINT)main());}
int main(void){
  WNDCLASSA wc; int i; char*p=(char*)&wc;
  for(i=0;i<(int)sizeof(wc);i++)p[i]=0;
  wc.lpfnWndProc=DefWindowProcA; wc.hInstance=GetModuleHandleA(0);
  wc.lpszClassName="wine-example"; wc.hbrBackground=(HBRUSH)(COLOR_WINDOW+1);
  RegisterClassA(&wc);
  HWND hwnd=CreateWindowExA(0,"wine-example","d3d9",WS_OVERLAPPEDWINDOW|WS_VISIBLE,40,40,660,520,0,0,wc.hInstance,0);
  chk(hwnd!=0);
  HMODULE dll=LoadLibraryA("d3d9.dll"); chk(dll!=0);
  typedef Obj(WINAPI*Create9)(UINT);
  Create9 create9=dll?(Create9)GetProcAddress(dll,"Direct3DCreate9"):0;
  chk(create9!=0);
  Obj d3d=create9?create9(32):0; chk(d3d!=0);
  if(!d3d)return 1;
  typedef UINT(WINAPI*F_u)(Obj);
  typedef UINT(WINAPI*F_uuu)(Obj,UINT,UINT);
  typedef LONG(WINAPI*F_enum)(Obj,UINT,UINT,UINT,DWORD*);
  typedef LONG(WINAPI*F_ms)(Obj,UINT,UINT,DWORD,BOOL,UINT,DWORD*);
  typedef LONG(WINAPI*F_conv)(Obj,UINT,UINT,DWORD,DWORD);
  typedef LONG(WINAPI*F_caps)(Obj,UINT,UINT,void*);
  typedef LONG(WINAPI*F_dev)(Obj,UINT,UINT,HWND,DWORD,DWORD*,Obj*);
  chk(((F_u)vt(d3d)[4])(d3d)==1);                       /* GetAdapterCount */
  chk(((F_uuu)vt(d3d)[6])(d3d,0,22)==1);               /* GetAdapterModeCount(fmt) */
  DWORD mode[4]={0,0,0,0};
  chk(((F_enum)vt(d3d)[7])(d3d,0,22,0,mode)==0&&mode[0]==640&&mode[1]==480&&mode[3]==22);
  DWORD quality=0xdead;
  chk(((F_ms)vt(d3d)[11])(d3d,0,1,22,1,0,&quality)==0&&quality==1);
  chk(((F_conv)vt(d3d)[13])(d3d,0,1,22,22)==0);        /* CheckDeviceFormatConversion */
  static DWORD caps[128]; for(i=0;i<128;i++)caps[i]=0xdeadbeef;
  chk(((F_caps)vt(d3d)[14])(d3d,0,1,caps)==0);         /* GetDeviceCaps */
  DWORD pp[14]; for(i=0;i<14;i++)pp[i]=0;
  pp[0]=640; pp[1]=480; pp[2]=22; pp[3]=1;              /* w,h,fmt,count */
  pp[6]=1;                                              /* SwapEffect DISCARD */
  pp[7]=(DWORD)hwnd; pp[8]=1;                          /* hDeviceWindow, Windowed */
  pp[13]=0x80000000;                                    /* PresentationInterval IMMEDIATE */
  Obj dev=0;
  chk(((F_dev)vt(d3d)[16])(d3d,0,1,hwnd,0x40,pp,&dev)==0&&dev!=0);
  if(!dev)return 2;
  typedef LONG(WINAPI*F0)(Obj);
  typedef LONG(WINAPI*F_clear)(Obj,DWORD,const void*,DWORD,DWORD,float,DWORD);
  typedef LONG(WINAPI*F_present)(Obj,const void*,const void*,HWND,const void*);
  DWORD color=g_fail?0xFFFF0000:0xFF00FF00;
  int f;
  for(f=0;f<90;f++){
    MSG msg; while(PeekMessageA(&msg,0,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageA(&msg);}
    ((F0)vt(dev)[34])(dev);
    ((F_clear)vt(dev)[36])(dev,0,0,1|2|4,color,1.0f,0);
    ((F0)vt(dev)[35])(dev);
    ((F_present)vt(dev)[15])(dev,0,0,0,0);
    Sleep(50);
  }
  return g_fail;
}
