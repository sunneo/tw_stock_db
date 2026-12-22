
/* dxgitest: DXGI acceptance test (factory, adapter enumeration).
 * Slots verified against mingw dxgi.h IDXGIFactory/IDXGIAdapter vtbl.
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

#define TAG "dxgi"
typedef long HRESULT_;
typedef HRESULT_ (WINAPI *FCreateFactory)(const void*,Obj*);
typedef HRESULT_ (WINAPI *FEnumAdapters)(Obj,UINT,Obj*);
typedef HRESULT_ (WINAPI *FGetDesc)(Obj,void*);
int main(void){
  static const DWORD iid_factory[4]={0x7b7166ec,0x44ae21c7,0x21a2b21a,0x693ae3c9};
  /* IID_IDXGIFactory {7b7166ec-21c7-44ae-b21a-c9ae321ae369} byte order */
  static const unsigned char iid[16]={0xec,0x66,0x71,0x7b,0xc7,0x21,0xae,0x44,
                                      0xb2,0x1a,0xc9,0xae,0x32,0x1a,0xe3,0x69};
  HMODULE dll; FCreateFactory create; Obj factory=0,adapter=0; HRESULT_ hr; UINT i;
  (void)iid_factory;
  dll=LoadLibraryA("dxgi.dll");
  report(TAG,"LoadLibrary dxgi.dll",dll!=0,dll?"":"dll missing (not implemented yet?)");
  if(!dll) return result(TAG);
  create=(FCreateFactory)GetProcAddress(dll,"CreateDXGIFactory");
  report(TAG,"CreateDXGIFactory",create!=0,create?"":"export missing");
  if(!create) return result(TAG);
  hr=create(iid,&factory);
  report_hr(TAG,"factory create",hr);
  if(hr<0||!factory) return result(TAG);
  for(i=0;i<4;i++){
    adapter=0;
    hr=((FEnumAdapters)vt(factory)[7])(factory,i,&adapter);
    if(hr<0||!adapter){ if(i==0)report_hr(TAG,"EnumAdapters(0)",hr);
      else { out_s(TAG); out_s(": EnumAdapters end at "); out_i((long)i); out_s("\n"); }
      break; }
    { static unsigned char desc[512]; int k; char name[65];
      for(k=0;k<512;k++)desc[k]=0;
      hr=((FGetDesc)vt(adapter)[8])(adapter,desc);
      report_hr(TAG,"adapter GetDesc",hr);
      for(k=0;k<64;k++){ unsigned short wc=((unsigned short*)desc)[k];
        name[k]=wc&&wc<128?(char)wc:(wc?'?':0); if(!wc)break; }
      name[64]=0;
      out_s(TAG); out_s(": adapter "); out_i((long)i); out_s(" \"");
      out_s(name); out_s("\" vendor="); out_x(*(DWORD*)(desc+256));
      out_s(" device="); out_x(*(DWORD*)(desc+260)); out_s("\n");
      report(TAG,"adapter vendor/device nonzero",
             *(DWORD*)(desc+256)!=0||*(DWORD*)(desc+260)!=0,""); }
    com_release(adapter);
  }
  { Obj bad=0; hr=((FEnumAdapters)vt(factory)[7])(factory,999,&bad);
    report(TAG,"error path EnumAdapters(999) rejected",hr<0,"no crash");
    if(bad)com_release(bad); }
  com_release(factory);
  out_s("PERF dxgi frames=0 ms=0 fps=0 ms_per_frame=0 res=640x480 (enumeration only)\n");
  return result(TAG);
}
