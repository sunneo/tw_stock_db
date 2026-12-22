/* dinput8test: DirectInput8 acceptance test (create, enumerate,
 * keyboard/mouse devices, caps, acquire, poll state).
 * Vtable slots: IDirectInput8A CreateDevice=3 EnumDevices=4
 * GetDeviceStatus=5; IDirectInputDevice8A GetCapabilities=3
 * Acquire=7 Unacquire=8 GetDeviceState=9 GetDeviceData=10
 * SetDataFormat=11 SetCooperativeLevel=13 GetDeviceInfo=15 Poll=25.
 * Self-contained, dynamic LoadLibrary probe like the other examples:
 *   i686-w64-mingw32-gcc -Os -s dinput8test.c -o dinput8test.exe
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
static void report(const char *what,int ok,const char *note){
  out_s("dinput8: "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *what,long hr){
  out_s("dinput8: "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
static int result(void){ out_s("RESULT dinput8 pass="); out_i(g_pass);
  out_s(" fail="); out_i(g_fail); out_s(" skip="); out_i(g_skip); out_s("\n");
  return g_fail>125?125:g_fail; }
typedef void *Obj;
static void **vt(Obj o){ return *(void ***)o; }
static long com_release(Obj o){ typedef ULONG (WINAPI *F)(Obj);
  if(!o) return 0; return (long)((F)vt(o)[2])(o); }
#ifdef WINE_EXAMPLE_FREESTANDING
int main(void);
void __main(void){}
void *memcpy(void *d,const void *src,unsigned n){ unsigned char *a=d; const unsigned char *b=src;
  while(n--)*a++=*b++; return d; }
void *memset(void *d,int v,unsigned n){ unsigned char *a=d; while(n--)*a++=(unsigned char)v; return d; }
void _start(void){ ExitProcess((UINT)main()); }
#endif
typedef long (WINAPI *FCreate)(HINSTANCE,DWORD,const void*,Obj*,Obj);
typedef long (WINAPI *FCreateDevice)(Obj,const void*,Obj*,Obj);
typedef long (WINAPI *FEnumDevices)(Obj,DWORD,void*,void*,DWORD);
typedef long (WINAPI *FGetStatus)(Obj,const void*);
typedef long (WINAPI *FDev1)(Obj);
typedef long (WINAPI *FDevPtr)(Obj,void*);
typedef long (WINAPI *FDevState)(Obj,DWORD,void*);
typedef long (WINAPI *FDevData)(Obj,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FDevCoop)(Obj,HWND,DWORD);
typedef long (WINAPI *FQI)(Obj,const void*,void**);
static int g_enumCount; static DWORD g_enumTypes[8];
static BOOL WINAPI enumCb(const void *inst,void *ref){
  const DWORD *d=(const DWORD*)inst; (void)ref;
  if(g_enumCount<8) g_enumTypes[g_enumCount]=d[9]; /* dwDevType at +36 */
  g_enumCount++; return TRUE; }
int main(void){
  /* IID_IDirectInput8A {BF798031-483A-4DA2-AA99-5D64ED369700} */
  static const unsigned char iid_di8a[16]={0x31,0x80,0x79,0xBF,0x3A,0x48,0xA2,0x4D,
                                           0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00};
  /* IID_IDirectInputDevice8A {54D41081-DC15-4833-A4D8-748F73A38179} */
  static const unsigned char iid_deva[16]={0x81,0x10,0xD4,0x54,0x15,0xDC,0x33,0x48,
                                           0xA4,0xD8,0x74,0x8F,0x73,0xA3,0x81,0x79};
  /* GUID_SysKeyboard / GUID_SysMouse {6F1D2B61/60-D5A0-11CF-BFC7-444553540000} */
  static const unsigned char guid_kbd[16]={0x61,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,
                                           0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
  static const unsigned char guid_mouse[16]={0x60,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,
                                             0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
  static const unsigned char guid_bad[16]={1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
  HMODULE dll; FCreate create; Obj di=0,kbd=0,mouse=0,bad=0,qi=0; long hr; int i;
  dll=LoadLibraryA("dinput8.dll");
  report("LoadLibrary dinput8.dll",dll!=0,dll?"":"dll missing");
  if(!dll) return result();
  create=(FCreate)GetProcAddress(dll,"DirectInput8Create");
  report("DirectInput8Create export",create!=0,create?"":"export missing");
  if(!create) return result();
  hr=create(GetModuleHandleA(0),0x0800,iid_di8a,&di,0);
  report_hr("DirectInput8Create",hr);
  if(hr<0||!di) return result();
  g_enumCount=0;
  hr=((FEnumDevices)vt(di)[4])(di,0,(void*)enumCb,0,0);
  report_hr("EnumDevices ALL",hr);
  out_s("dinput8: enum count="); out_i(g_enumCount); out_s(" types=");
  for(i=0;i<g_enumCount&&i<8;i++){ out_x(g_enumTypes[i]); out_s(" "); } out_s("\n");
  report("EnumDevices count>=2",g_enumCount>=2,"keyboard+mouse expected");
  g_enumCount=0;
  hr=((FEnumDevices)vt(di)[4])(di,3,(void*)enumCb,0,0); /* DI8DEVCLASS_KEYBOARD */
  report("EnumDevices KEYBOARD count==1",hr>=0&&g_enumCount==1,"");
  g_enumCount=0;
  hr=((FEnumDevices)vt(di)[4])(di,2,(void*)enumCb,0,0); /* DI8DEVCLASS_POINTER */
  report("EnumDevices POINTER count==1",hr>=0&&g_enumCount==1,"");
  hr=((FGetStatus)vt(di)[5])(di,guid_kbd);
  report("GetDeviceStatus SysKeyboard S_OK",hr==0,"");
  hr=((FGetStatus)vt(di)[5])(di,guid_bad);
  report("GetDeviceStatus unknown S_FALSE",hr==1,"");
  hr=((FCreateDevice)vt(di)[3])(di,guid_kbd,&kbd,0);
  report_hr("CreateDevice SysKeyboard",hr);
  hr=((FCreateDevice)vt(di)[3])(di,guid_mouse,&mouse,0);
  report_hr("CreateDevice SysMouse",hr);
  hr=((FCreateDevice)vt(di)[3])(di,guid_bad,&bad,0);
  report("CreateDevice bad GUID errors",hr<0&&!bad,"no crash, error hr");
  if(kbd){
    static DWORD caps[16]; static unsigned char info[580]; static unsigned char keys[256];
    static DWORD fmt[8]; DWORD count; int pressed=0;
    caps[0]=sizeof(caps);
    hr=((FDevPtr)vt(kbd)[3])(kbd,caps);
    report_hr("kbd GetCapabilities",hr);
    out_s("dinput8: kbd caps flags="); out_x(caps[1]); out_s(" type="); out_x(caps[2]);
    out_s(" buttons="); out_i((long)caps[3]); out_s("\n");
    hr=((FDevPtr)vt(kbd)[15])(kbd,info);
    report_hr("kbd GetDeviceInfo",hr);
    out_s("dinput8: kbd instance name=\""); out_s((const char*)(info+40)); out_s("\"\n");
    fmt[0]=32; fmt[1]=16; fmt[2]=0; fmt[3]=256; fmt[4]=256;
    hr=((FDevPtr)vt(kbd)[11])(kbd,fmt);
    report_hr("kbd SetDataFormat",hr);
    hr=((FDevCoop)vt(kbd)[13])(kbd,0,2|8); /* DISCL_NONEXCLUSIVE|BACKGROUND */
    report_hr("kbd SetCooperativeLevel",hr);
    hr=((FDev1)vt(kbd)[7])(kbd);
    report_hr("kbd Acquire",hr);
    hr=((FDev1)vt(kbd)[25])(kbd);
    report_hr("kbd Poll",hr);
    for(i=0;i<256;i++)keys[i]=0xEE;
    hr=((FDevState)vt(kbd)[9])(kbd,256,keys);
    report_hr("kbd GetDeviceState 256",hr);
    for(i=0;i<256;i++) if(keys[i]&0x80)pressed++;
    out_s("dinput8: kbd pressed="); out_i(pressed); out_s("\n");
    count=16;
    hr=((FDevData)vt(kbd)[10])(kbd,20,0,&count,0);
    report_hr("kbd GetDeviceData",hr);
    hr=((FQI)vt(kbd)[0])(kbd,iid_deva,&qi);
    report("kbd QueryInterface Device8A",hr>=0&&qi==kbd,"");
    if(qi)com_release(qi);
    hr=((FDev1)vt(kbd)[8])(kbd);
    report_hr("kbd Unacquire",hr);
  }
  if(mouse){
    static DWORD caps[16]; static LONG ms[5]; LARGE_INTEGER f,t0,t1; int n;
    caps[0]=sizeof(caps);
    hr=((FDevPtr)vt(mouse)[3])(mouse,caps);
    report_hr("mouse GetCapabilities",hr);
    out_s("dinput8: mouse caps type="); out_x(caps[2]); out_s(" axes=");
    out_i((long)caps[4]); out_s(" buttons="); out_i((long)caps[5]); out_s("\n");
    hr=((FDev1)vt(mouse)[7])(mouse);
    report_hr("mouse Acquire",hr);
    for(i=0;i<5;i++)ms[i]=12345;
    hr=((FDevState)vt(mouse)[9])(mouse,20,ms);
    report_hr("mouse GetDeviceState 20 (STATE2)",hr);
    out_s("dinput8: mouse lX="); out_i(ms[0]); out_s(" lY="); out_i(ms[1]);
    out_s(" buttons="); out_x((unsigned char)(ms[3]&0xff)); out_s("\n");
    /* PERF: 2000 poll+state rounds, QPC timed (dynamic: freestanding
     * import lib has no QPC; 32-bit math avoids __divdi3) */
    { typedef BOOL (WINAPI *FQ)(LARGE_INTEGER*);
      FQ qpf=(FQ)GetProcAddress(GetModuleHandleA("kernel32.dll"),"QueryPerformanceFrequency");
      FQ qpc=(FQ)GetProcAddress(GetModuleHandleA("kernel32.dll"),"QueryPerformanceCounter");
      if(qpf&&qpc){ qpf(&f); qpc(&t0);
    for(n=0;n<2000;n++){ ((FDev1)vt(mouse)[25])(mouse);
      ((FDevState)vt(mouse)[9])(mouse,20,ms);
      if(kbd){ static unsigned char kk[256]; ((FDevState)vt(kbd)[9])(kbd,256,kk); } }
      qpc(&t1);
      out_s("PERF dinput8 polls=2000 ms=");
      out_i(f.LowPart?(long)(((DWORD)(t1.LowPart-t0.LowPart)/(f.LowPart/1000))):-1);
      out_s("\n"); } }
    hr=((FDev1)vt(mouse)[8])(mouse);
    report_hr("mouse Unacquire",hr);
  }
  if(kbd)com_release(kbd);
  if(mouse)com_release(mouse);
  com_release(di);
  report("release all",1,"no crash on teardown");
  return result();
}
