
/* d3d10test: Direct3D 10 acceptance test (device + swapchain probe,
 * clear/present loop when available). Slots verified against mingw
 * d3d10.h ID3D10Device vtbl and dxgi.h IDXGISwapChain vtbl.
 */
/* Shared helpers are duplicated into each example so every .c is
 * self-contained and can be rebuilt alone:
 *   i686-w64-mingw32-gcc -Os -s d3d8test.c -o d3d8test.exe
 * No static import of the API under test: everything is probed with
 * LoadLibraryA/GetProcAddress so a missing DLL reports FAIL instead
 * of dying at load time. Output is structured lines on stdout:
 *   <name>: <check> PASS|FAIL|SKIP ...
 *   RESULT <name> pass=N fail=M
 * Exit code is the fail count (capped at 125).
 */
#include <windows.h>
static int g_pass, g_fail, g_skip;
static char g_obuf[8192]; static int g_olen;
static void out_flush(void){ DWORD w; HANDLE h;
  if(!g_olen)return;
  h=GetStdHandle(STD_OUTPUT_HANDLE);
  if(h&&h!=INVALID_HANDLE_VALUE) WriteFile(h,g_obuf,g_olen,&w,0);
  h=CreateFileA("wine-example-result.txt",FILE_APPEND_DATA,FILE_SHARE_READ,0,
                OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL,0);
  if(h!=INVALID_HANDLE_VALUE){ WriteFile(h,g_obuf,g_olen,&w,0); CloseHandle(h); }
  g_olen=0; }
static void out_s(const char *s){ int n=0; while(s[n]){ if(g_olen>=8000)out_flush();
  g_obuf[g_olen++]=s[n++]; } if(n&&s[n-1]=='\n')out_flush(); }
static void out_i(long v){ char b[24]; int n=0,neg=0; if(v<0){neg=1;v=-v;}
  if(!v)b[n++]='0'; while(v){b[n++]=(char)('0'+v%10);v/=10;}
  if(neg)out_s("-"); while(n){char c[2];c[0]=b[--n];c[1]=0;out_s(c);} }
static void out_x(unsigned long v){ char b[16]; int n=0; out_s("0x");
  if(!v){out_s("0");return;} while(v){int d=(int)(v&15);b[n++]=(char)(d<10?'0'+d:'a'+d-10);v>>=4;}
  while(n){char c[2];c[0]=b[--n];c[1]=0;out_s(c);} }
static void report(const char *tag,const char *what,int ok,const char *note){
  out_s(tag); out_s(": "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *tag,const char *what,long hr){
  out_s(tag); out_s(": "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
static void report_skip(const char *tag,const char *what,const char *note){
  out_s(tag); out_s(": "); out_s(what); out_s(" SKIP");
  if(note){out_s(" ");out_s(note);} out_s("\n"); g_skip++; }
static int result(const char *tag){ out_s("RESULT "); out_s(tag);
  out_s(" pass="); out_i(g_pass); out_s(" fail="); out_i(g_fail); out_s(" skip="); out_i(g_skip); out_s("\n");
  return g_fail>125?125:g_fail; }
typedef void *Obj;
static void **vt(Obj o){ return *(void ***)o; }
static long com_release(Obj o){ typedef ULONG (WINAPI *F)(Obj);
  if(!o) return 0; return (long)((F)vt(o)[2])(o); }
/* tiny trig (no libm dependency in the freestanding device build) */
static float fsin(float x){ float r=x; int k;
  while(r>3.14159265f)r-=6.2831853f; while(r<-3.14159265f)r+=6.2831853f;
  { float t=r,term=r; for(k=1;k<6;k++){ term*=-r*r/((2*k)*(2*k+1)); t+=term; } return t; } }
static float fcos(float x){ return fsin(x+1.5707963f); }
static HWND make_window(const char *title,int w,int h){
  WNDCLASSA wc; HWND hwnd; int i; char *p=(char*)&wc;
  for(i=0;i<(int)sizeof(wc);i++)p[i]=0;
  wc.lpfnWndProc=DefWindowProcA; wc.hInstance=GetModuleHandleA(0);
  wc.lpszClassName="wine-example"; wc.hbrBackground=(HBRUSH)(COLOR_WINDOW+1);
  RegisterClassA(&wc);
  hwnd=CreateWindowExA(0,"wine-example",title,WS_OVERLAPPEDWINDOW|WS_VISIBLE,
                       40,40,w,h,0,0,wc.hInstance,0);
  if(hwnd){ ShowWindow(hwnd,SW_SHOW); UpdateWindow(hwnd); }
  return hwnd; }
static int pump(void){ MSG m; int quit=0;
  while(PeekMessageA(&m,0,0,0,PM_REMOVE)){ if(m.message==WM_QUIT)quit=1;
    TranslateMessage(&m); DispatchMessageA(&m); }
  return quit; }
#ifdef WINE_EXAMPLE_FREESTANDING
int main(void);
void __main(void){}
void *memcpy(void *d,const void *src,unsigned n){ unsigned char *a=d; const unsigned char *b=src;
  while(n--)*a++=*b++; return d; }
void *memset(void *d,int v,unsigned n){ unsigned char *a=d; while(n--)*a++=(unsigned char)v; return d; }
void _start(void){ ExitProcess((UINT)main()); }
#endif

typedef BOOL (WINAPI *FQpc)(LARGE_INTEGER*);
static DWORD now_ms(void){ static FQpc qpc,qpf; static DWORD freq_khz; static int init;
  LARGE_INTEGER v;
  if(!init){ HMODULE k=GetModuleHandleA("kernel32.dll"); init=1;
    qpc=(FQpc)GetProcAddress(k,"QueryPerformanceCounter");
    qpf=(FQpc)GetProcAddress(k,"QueryPerformanceFrequency");
    if(qpf&&qpf(&v)&&v.HighPart==0&&v.LowPart>0)freq_khz=(DWORD)v.LowPart/1000; }
  if(qpc&&freq_khz&&qpc(&v))return (DWORD)v.LowPart/freq_khz; /* 32-bit: wraps ~429s, diffs fine */
  return GetTickCount(); }
#define TAG "d3d10"
typedef long HRESULT_;
typedef HRESULT_ (WINAPI *FCreateDevSC)(Obj,UINT,HMODULE,UINT,UINT,const void*,Obj*,Obj*);
typedef HRESULT_ (WINAPI *FCreateDev)(Obj,UINT,HMODULE,UINT,UINT,Obj*);
typedef HRESULT_ (WINAPI *FGetBuffer)(Obj,UINT,const void*,Obj*);
typedef HRESULT_ (WINAPI *FCreateRTV)(Obj,Obj,const void*,Obj*);
typedef void (WINAPI *FClearRTV)(Obj,Obj,const float*);
typedef HRESULT_ (WINAPI *FPresent)(Obj,UINT,UINT);
int main(void){
  static const unsigned char iid_tex2d[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,
                                            0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
  /* IID_ID3D10Texture2D {9b5afb15-2548-4e77-a65a-4f7fd44d989b} */
  HMODULE dll; FCreateDevSC create_sc; FCreateDev create_dev;
  Obj dev=0,sc=0,back=0,rtv=0; HRESULT_ hr; HWND hwnd;
  DWORD scdesc[16]; int i;
  dll=LoadLibraryA("d3d10.dll");
  report(TAG,"LoadLibrary d3d10.dll",dll!=0,dll?"":"dll missing (not implemented yet?)");
  if(!dll) return result(TAG);
  create_sc=(FCreateDevSC)GetProcAddress(dll,"D3D10CreateDeviceAndSwapChain");
  report(TAG,"D3D10CreateDeviceAndSwapChain",create_sc!=0,create_sc?"":"export missing");
  create_dev=(FCreateDev)GetProcAddress(dll,"D3D10CreateDevice");
  report(TAG,"D3D10CreateDevice",create_dev!=0,create_dev?"":"export missing");
  if(!create_sc&&!create_dev) return result(TAG);
  hwnd=make_window(TAG,640,480);
  report(TAG,"window",hwnd!=0,"");
  if(create_sc){
    for(i=0;i<16;i++)scdesc[i]=0;
    /* DXGI_SWAP_CHAIN_DESC: BufferDesc{640,480,0/0,28,0,0}, SampleDesc{1,0},
       BufferUsage=0x20 RENDER_TARGET_OUTPUT, BufferCount=1, OutputWindow,
       Windowed=1, SwapEffect=0, Flags=0 */
    scdesc[0]=640; scdesc[1]=480; scdesc[4]=28; scdesc[7]=1;
    scdesc[9]=0x20; scdesc[10]=1; scdesc[11]=(DWORD)(UINT_PTR)hwnd; scdesc[12]=1;
    hr=create_sc(0,1,0,0,29,scdesc,&sc,&dev);
    report_hr(TAG,"CreateDeviceAndSwapChain HARDWARE",hr);
  } else {
    hr=create_dev(0,1,0,0,29,&dev);
    report_hr(TAG,"CreateDevice HARDWARE",hr);
    report_skip(TAG,"swapchain","only D3D10CreateDevice exported");
  }
  if(hr<0||!dev) return result(TAG);
  if(sc){
    hr=((FGetBuffer)vt(sc)[9])(sc,0,iid_tex2d,&back);
    report_hr(TAG,"swapchain GetBuffer",hr);
    if(back){
      hr=((FCreateRTV)vt(dev)[76])(dev,back,0,&rtv);
      report_hr(TAG,"CreateRenderTargetView",hr);
    }
  }
  if(rtv&&sc){
    /* GetTickCount first read after Present returns a clear-colour
       value on this stack (tick mirror overwritten, under
       investigation), so time the loop with QueryPerformanceCounter. */
    DWORD t0=now_ms(); int frames=0; HRESULT_ phr=0;
    while(frames<120){ DWORD el=now_ms()-t0; if(el>12000)break;
      float a=(float)frames*0.021f;
      float col[4]; col[0]=0.5f+0.5f*fsin(a); col[1]=0.5f+0.5f*fsin(a+2.1f);
      col[2]=0.5f+0.5f*fsin(a+4.2f); col[3]=1;
      if(pump())break;
      ((FClearRTV)vt(dev)[35])(dev,rtv,col);
      phr=((FPresent)vt(sc)[8])(sc,0,0);
      frames++;
    }
    report_hr(TAG,"Present",phr);
    { DWORD ms=now_ms()-t0;
      long fps10=ms?(long)frames*10000/(long)ms:0;
      report(TAG,"animation frames",frames>10,"clear-colour cycle, target 120 frames cap 12s");
      out_s("PERF d3d10 frames="); out_i(frames); out_s(" ms="); out_i((long)(ms&0x7fffffff));
      out_s(" fps="); out_i(fps10/10); out_s("."); out_i(fps10%10);
      out_s(" ms_per_frame="); out_i(frames?(long)(ms&0x7fffffff)/frames:0);
      out_s(" res=640x480\n"); }
  } else {
    report_skip(TAG,"clear/present loop","no swapchain/RTV");
    out_s("PERF d3d10 frames=0 ms=0 fps=0 ms_per_frame=0 res=640x480\n");
  }
  if(rtv)com_release(rtv);
  if(back)com_release(back);
  if(sc)com_release(sc);
  com_release(dev);
  return result(TAG);
}
