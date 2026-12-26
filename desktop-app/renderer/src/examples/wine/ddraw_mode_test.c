/* DirectDraw 全螢幕切換與 8 位元色盤驗收：視窗大小跟著模式走的條件、換色盤立刻反映到畫面、換一次色盤的耗時。
 * 建置：python build_ddraw_mode_test.py。不需 C 執行期。 */
typedef unsigned long DWORD; typedef unsigned char BYTE; typedef void* HANDLE; typedef void* HWND; typedef int BOOL; typedef long HRESULT;
typedef struct { long left,top,right,bottom; } RECT;
#define WINAPI __stdcall
#define IMP __declspec(dllimport)
IMP HANDLE WINAPI GetStdHandle(DWORD); IMP BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*); IMP void WINAPI ExitProcess(DWORD);
IMP HANDLE WINAPI LoadLibraryA(const char*); IMP void* WINAPI GetProcAddress(HANDLE,const char*); IMP void WINAPI Sleep(DWORD);
IMP BOOL WINAPI QueryPerformanceCounter(long long*); IMP BOOL WINAPI QueryPerformanceFrequency(long long*);
IMP HWND WINAPI CreateWindowExA(DWORD,const char*,const char*,DWORD,int,int,int,int,HWND,void*,void*,void*);
IMP BOOL WINAPI PeekMessageA(void*,HWND,unsigned,unsigned,unsigned); IMP long WINAPI DispatchMessageA(const void*);
IMP BOOL WINAPI GetClientRect(HWND,RECT*); IMP BOOL WINAPI SetWindowPos(HWND,HWND,int,int,int,int,unsigned); IMP BOOL WINAPI ShowWindow(HWND,int);
IMP HANDLE WINAPI GetDC(HWND); IMP int WINAPI ReleaseDC(HWND,HANDLE); IMP DWORD WINAPI GetPixel(HANDLE,int,int);

static HANDLE out; static int fails,passes;
static void puts_(const char*s){ DWORD n=0,w; while(s[n])n++; WriteFile(out,s,n,&w,0); }
static void putn(long v){ char b[16]; int i=15,neg=v<0; b[i]=0; if(neg)v=-v; do{ b[--i]='0'+v%10; v/=10; }while(v); if(neg)b[--i]='-'; puts_(b+i); }
static void pump(void){ DWORD msg[8]; while(PeekMessageA(msg,0,0,0,1)) DispatchMessageA(msg); }
static void result(const char*name,int ok){ if(ok)passes++; else fails++; puts_(ok?"PASS ":"FAIL "); puts_(name); }

/* 只用到的方法，照第一版介面的順序取 */
#define M(o,i,t) ((t)(*(void***)(o))[i])
static HRESULT (WINAPI *create)(void*,void**,void*);
static void *newdd(HWND w,DWORD coop){ void*d=0; create(0,&d,0); if(!d){ puts_("FAIL DirectDrawCreate\n"); ExitProcess(2); }
  M(d,20,HRESULT(WINAPI*)(void*,HWND,DWORD))(d,w,coop); return d; }
static void mode(void*d,int w,int h){ M(d,21,HRESULT(WINAPI*)(void*,DWORD,DWORD,DWORD))(d,w,h,8); pump(); }
static HWND win(int w,int h){ HWND x=CreateWindowExA(0,"STATIC","DDRAW MODE",0x90000000,0,0,w,h,0,0,0,0); pump(); return x; }
static void size(const char*name,HWND w,int ew,int eh){ RECT r={0,0,0,0}; GetClientRect(w,&r); result(name,r.right==ew&&r.bottom==eh);
  puts_(" "); putn(r.right); puts_("x"); putn(r.bottom); puts_("\n"); }
static void pixel(const char*name,HWND w,int want){ HANDLE dc=GetDC(w); DWORD c=GetPixel(dc,300,200); int g=(c>>8)&255; ReleaseDC(w,dc);
  result(name,g>=want-2&&g<=want+2); puts_(" "); putn(g); puts_("\n"); }

void start(void) __asm__("_start");
void start(void){
  HANDLE dll; HWND a,b,c,p; void *d,*s=0,*back=0,*pal=0; DWORD desc[27],caps=4,ent[256]; int i,y; long long t0,t1,f;
  out=GetStdHandle((DWORD)-11); dll=LoadLibraryA("ddraw.dll"); create=dll?(void*)GetProcAddress(dll,"DirectDrawCreate"):0;
  if(!create){ puts_("FAIL LoadLibrary\n"); ExitProcess(2); }
  a=win(320,240); d=newdd(a,0x11); mode(d,800,600); size("fullscreen grows to mode",a,800,600);
  mode(d,640,480); size("grown window follows mode",a,640,480);
  SetWindowPos(a,0,0,0,500,400,0x14); pump(); mode(d,800,600); size("resized window untouched",a,500,400); ShowWindow(a,0);
  b=win(900,700); d=newdd(b,0x11); mode(d,640,480); size("larger window untouched",b,900,700); ShowWindow(b,0);
  c=win(320,240); d=newdd(c,8); mode(d,640,480); size("windowed program untouched",c,320,240); ShowWindow(c,0);

  p=win(640,480); d=newdd(p,0x11); mode(d,640,480); size("same size untouched",p,640,480);
  for(i=0;i<27;i++)desc[i]=0; desc[0]=108; desc[1]=0x21; desc[5]=1; desc[26]=0x218; /* 主畫面＋一張後備 */
  M(d,6,HRESULT(WINAPI*)(void*,void*,void**,void*))(d,desc,&s,0);
  if(s)M(s,12,HRESULT(WINAPI*)(void*,void*,void**))(s,&caps,&back);
  for(i=0;i<256;i++)ent[i]=i*0x010101; ent[1]=0x404040;
  M(d,5,HRESULT(WINAPI*)(void*,DWORD,void*,void**,void*))(d,0x44,ent,&pal,0);
  if(!s||!back||!pal){ puts_("FAIL surfaces\n"); ExitProcess(2); }
  M(s,31,HRESULT(WINAPI*)(void*,void*))(s,pal);
  for(i=0;i<2;i++){ desc[0]=108; M(back,25,HRESULT(WINAPI*)(void*,void*,void*,DWORD,void*))(back,0,desc,1,0);
    for(y=0;y<480;y++){ BYTE*r=(BYTE*)desc[9]+y*desc[4]; int x; for(x=0;x<640;x++)r[x]=1; }
    M(back,32,HRESULT(WINAPI*)(void*,void*))(back,0); M(s,11,HRESULT(WINAPI*)(void*,void*,DWORD))(s,0,1); pump(); }
  pixel("flip shows palette",p,0x40);
#define SET() M(pal,6,HRESULT(WINAPI*)(void*,DWORD,DWORD,DWORD,void*))(pal,0,0,256,ent)
  ent[1]=0xC0C0C0; SET(); pixel("palette change recolours screen",p,0xC0);
  QueryPerformanceFrequency(&f);
  for(y=0;y<4;y++){ QueryPerformanceCounter(&t0); for(i=0;i<60;i++){ ent[1]=(i*4)*0x010101; SET(); } QueryPerformanceCounter(&t1);
    puts_("COST 60 changes us "); putn((long)((double)(t1-t0)*1e6/(double)f)); puts_("\n"); pump(); Sleep(50); }
  QueryPerformanceCounter(&t0); for(i=0;i<60;i++)SET(); QueryPerformanceCounter(&t1);
  puts_("COST 60 unchanged us "); putn((long)((double)(t1-t0)*1e6/(double)f)); puts_("\n");
  QueryPerformanceCounter(&t0); for(i=0;i<60;i++)M(s,11,HRESULT(WINAPI*)(void*,void*,DWORD))(s,0,1); QueryPerformanceCounter(&t1);
  puts_("COST 60 flips us "); putn((long)((double)(t1-t0)*1e6/(double)f)); puts_("\n");
  puts_("RESULT pass "); putn(passes); puts_(" fail "); putn(fails); puts_("\n");
  ExitProcess(fails?1:0);
}
