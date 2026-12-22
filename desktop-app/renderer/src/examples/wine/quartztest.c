/* quartz test: DirectShow acceptance test (DllGetClassObject
 * FilterGraph, QI control/event/seeking/position/video/audio,
 * RenderFile missing/existing, Run/Pause/Stop state machine,
 * EC_COMPLETE via WaitForCompletion, volume/balance, window
 * geometry, seeking caps/positions, EnumFilters, source filter,
 * VideoRenderer factory, PERF QI/state loop).
 * Vtable slots verified against MinGW strmif.h/control.h:
 * IGraphBuilder AddFilter=3 EnumFilters=5 RenderFile=13
 * AddSourceFilter=14 Abort=16; IMediaControl Run=7 Pause=8 Stop=9
 * GetState=10 RenderFile=11 StopWhenReady=15; IMediaEventEx
 * GetEventHandle=7 GetEvent=8 WaitForCompletion=9 SetNotifyFlags=14
 * GetNotifyFlags=15; IMediaSeeking GetCapabilities=3
 * IsFormatSupported=5 GetDuration=10 GetCurrentPosition=12
 * SetPositions=14 GetPositions=15 SetRate=17 GetRate=18;
 * IMediaPosition get_Duration=7 put_CurrentPosition=8
 * get_CurrentPosition=9 CanSeekForward=16; IVideoWindow
 * put_Caption=7 get_Caption=8 put_Visible=19 get_Visible=20
 * put_Left=21 get_Left=22 put_Width=23 get_Width=24
 * SetWindowPosition=39 GetWindowPosition=40; IBasicAudio
 * put_Volume=7 get_Volume=8 put_Balance=9 get_Balance=10;
 * IBasicVideo get_VideoWidth=10 GetVideoSize=34;
 * IBaseFilter EnumPins=10 QueryFilterInfo=12; IEnumFilters Next=3.
 * Honest scope: shim has no demux/decode yet, RenderFile builds an
 * empty graph (duration 0). Self-contained, dynamic LoadLibrary. */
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
  out_s("quartz: "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *what,long hr){
  out_s("quartz: "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
static int result(void){ out_s("RESULT quartz pass="); out_i(g_pass);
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
typedef long (WINAPI *FGetClass)(const void*,const void*,Obj*);
typedef long (WINAPI *FQI)(Obj,const void*,Obj*);
typedef long (WINAPI *FCreate)(Obj,Obj,const void*,Obj*);
typedef long (WINAPI *F1)(Obj);
typedef long (WINAPI *FPtr)(Obj,void*);
typedef long (WINAPI *FLong)(Obj,long);
typedef long (WINAPI *FGetLong)(Obj,long*);
typedef long (WINAPI *FGetState)(Obj,long,long*);
typedef long (WINAPI *FRenderFile)(Obj,const WCHAR*,const WCHAR*);
typedef long (WINAPI *FAddSource)(Obj,const WCHAR*,const WCHAR*,Obj*);
typedef long (WINAPI *FWait)(Obj,long,long*);
typedef long (WINAPI *FGetEvent)(Obj,long,long*,long*,long*);
typedef long (WINAPI *FGetQ)(Obj,long long*);
typedef long (WINAPI *FSetPos)(Obj,long long*,DWORD,long long*,DWORD);
typedef long (WINAPI *FGetPos)(Obj,long long*,long long*);
typedef long (WINAPI *FSetRate)(Obj,double);
typedef long (WINAPI *FGetRate)(Obj,double*);
typedef long (WINAPI *FGetDbl)(Obj,double*);
typedef long (WINAPI *FPutDbl)(Obj,double);
typedef long (WINAPI *FSetWinPos)(Obj,long,long,long,long);
typedef long (WINAPI *FGetWinPos)(Obj,long*,long*,long*,long*);
typedef long (WINAPI *FEnumNext)(Obj,DWORD,Obj*,DWORD*);
typedef long (WINAPI *FGetSize)(Obj,long*,long*);
typedef long (WINAPI *FPutCaption)(Obj,const WCHAR*);
typedef long (WINAPI *FGetCaption)(Obj,WCHAR**);
static const unsigned char IID_IUnknown_[16]={0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const unsigned char IID_IClassFactory_[16]={1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const unsigned char CLSID_FilterGraph_[16]={0xB3,0xEB,0x36,0xE4,0x4F,0x52,0xCE,0x11,0x9F,0x53,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char CLSID_VideoRenderer_[16]={0xB0,0x02,0xE1,0x70,0x56,0x55,0xCE,0x11,0x97,0xC0,0x00,0xAA,0x00,0x55,0x59,0x5A};
static const unsigned char IID_IGraphBuilder_[16]={0xA9,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IMediaControl_[16]={0xB1,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IMediaEventEx_[16]={0xC0,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IMediaSeeking_[16]={0x80,0x38,0xB7,0x36,0xC8,0xC2,0xCF,0x11,0x8B,0x46,0x00,0x80,0x5F,0x6C,0xEF,0x60};
static const unsigned char IID_IMediaPosition_[16]={0xB2,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IVideoWindow_[16]={0xB4,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IBasicAudio_[16]={0xB3,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IBasicVideo_[16]={0xB5,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IMediaFilter_[16]={0x99,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char IID_IBaseFilter_[16]={0x95,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70};
static const unsigned char TIME_FORMAT_MEDIA_TIME_[16]={0x74,0x55,0x78,0x7B,0x82,0x8C,0xCF,0x11,0xBC,0x0C,0x00,0xAA,0x00,0xAC,0x74,0xF6};
static Obj qi(Obj o,const unsigned char*iid,const char*what){
  Obj r=0; long hr=((FQI)vt(o)[0])(o,iid,&r);
  report(what,hr>=0&&r!=0,0); return r; }
int main(void){
  HMODULE dll=LoadLibraryA("quartz.dll");
  report("LoadLibrary quartz.dll",dll!=0,0);
  if(!dll) return result();
  FGetClass getClass=(FGetClass)GetProcAddress(dll,"DllGetClassObject");
  report("DllGetClassObject export",getClass!=0,0);
  if(!getClass) return result();
  Obj factory=0;
  long hr=getClass(CLSID_FilterGraph_,IID_IClassFactory_,&factory);
  report_hr("factory FilterGraph",hr);
  if(!factory) return result();
  Obj graph=0;
  hr=((FCreate)vt(factory)[3])(factory,0,IID_IGraphBuilder_,&graph);
  report_hr("CreateInstance IGraphBuilder",hr);
  com_release(factory);
  if(!graph) return result();
  Obj control=qi(graph,IID_IMediaControl_,"QI IMediaControl");
  Obj event=qi(graph,IID_IMediaEventEx_,"QI IMediaEventEx");
  Obj seeking=qi(graph,IID_IMediaSeeking_,"QI IMediaSeeking");
  Obj position=qi(graph,IID_IMediaPosition_,"QI IMediaPosition");
  Obj vwin=qi(graph,IID_IVideoWindow_,"QI IVideoWindow");
  Obj baudio=qi(graph,IID_IBasicAudio_,"QI IBasicAudio");
  Obj bvideo=qi(graph,IID_IBasicVideo_,"QI IBasicVideo");
  Obj mfilter=qi(graph,IID_IMediaFilter_,"QI IMediaFilter");
  Obj bogus=0; static const unsigned char bogusIid[16]={9,9,9,9,0,0,0,0,0,0,0,0,0,0,0,0};
  hr=((FQI)vt(graph)[0])(graph,bogusIid,&bogus);
  report("QI bogus E_NOINTERFACE",hr==(long)0x80004002&&bogus==0,0);
  /* RenderFile missing must fail honestly */
  hr=((FRenderFile)vt(graph)[13])(graph,L"no-such-file-684.avi",0);
  report("RenderFile missing fails",hr<0,0);
  /* create dummy media file, RenderFile builds empty graph */
  HANDLE fh=CreateFileA("quartz684.avi",GENERIC_WRITE,0,0,CREATE_ALWAYS,
                        FILE_ATTRIBUTE_NORMAL,0);
  if(fh!=INVALID_HANDLE_VALUE){ DWORD w; WriteFile(fh,"RIFFxxxxAVI ",12,&w,0);
    CloseHandle(fh); }
  hr=((FRenderFile)vt(graph)[13])(graph,L"quartz684.avi",0);
  report_hr("RenderFile existing",hr);
  long state=-1;
  hr=((FGetState)vt(control)[10])(control,0,&state);
  report("GetState stopped",hr>=0&&state==0,0);
  hr=((F1)vt(control)[7])(control);
  report_hr("Run",hr);
  state=-1; ((FGetState)vt(control)[10])(control,0,&state);
  report("GetState running",state==2,0);
  long evCode=-1;
  hr=((FWait)vt(event)[9])(event,2000,&evCode);
  report("WaitForCompletion EC_COMPLETE",hr>=0&&evCode==1,0);
  hr=((F1)vt(control)[8])(control);
  state=-1; ((FGetState)vt(control)[10])(control,0,&state);
  report("Pause state",hr>=0&&state==1,0);
  hr=((F1)vt(control)[15])(control);
  report_hr("StopWhenReady",hr);
  hr=((F1)vt(control)[9])(control);
  state=-1; ((FGetState)vt(control)[10])(control,0,&state);
  report("Stop state",hr>=0&&state==0,0);
  long eh=0;
  hr=((FGetLong)vt(event)[7])(event,&eh);
  report("GetEventHandle",hr>=0&&eh!=0,0);
  hr=((FLong)vt(event)[14])(event,1);
  long nf=-1; ((FGetLong)vt(event)[15])(event,&nf);
  report("notify flags roundtrip",hr>=0&&nf==1,0);
  /* seeking */
  DWORD caps=0;
  hr=((FPtr)vt(seeking)[3])(seeking,&caps);
  report("seeking caps",hr>=0&&(caps&1)!=0,0);
  hr=((FPtr)vt(seeking)[5])(seeking,(void*)TIME_FORMAT_MEDIA_TIME_);
  report("IsFormatSupported media time",hr==0,0);
  long long dur=-1;
  hr=((FGetQ)vt(seeking)[10])(seeking,&dur);
  report("GetDuration zero (no decode)",hr>=0&&dur==0,0);
  long long cur=50000000LL, stop=0;
  hr=((FSetPos)vt(seeking)[14])(seeking,&cur,1,&stop,0);
  long long gotCur=-1,gotStop=-1;
  ((FGetPos)vt(seeking)[15])(seeking,&gotCur,&gotStop);
  report("Set/GetPositions 5s",hr>=0&&gotCur==50000000LL,0);
  hr=((FSetRate)vt(seeking)[17])(seeking,2.0);
  double rate=0; ((FGetRate)vt(seeking)[18])(seeking,&rate);
  report("rate roundtrip 2.0",hr>=0&&rate>1.99&&rate<2.01,0);
  /* position (seconds) */
  double dpos=-1;
  hr=((FPutDbl)vt(position)[8])(position,2.5);
  ((FGetDbl)vt(position)[9])(position,&dpos);
  report("position put/get 2.5s",hr>=0&&dpos>2.49&&dpos<2.51,0);
  long canSeek=0;
  hr=((FGetLong)vt(position)[16])(position,&canSeek);
  report("CanSeekForward",hr>=0&&canSeek!=0,0);
  /* audio */
  hr=((FLong)vt(baudio)[7])(baudio,-2000);
  long vol=0; ((FGetLong)vt(baudio)[8])(baudio,&vol);
  report("volume roundtrip",hr>=0&&vol==-2000,0);
  ((FLong)vt(baudio)[7])(baudio,500);
  ((FGetLong)vt(baudio)[8])(baudio,&vol);
  report("volume clamp 0",vol==0,0);
  hr=((FLong)vt(baudio)[9])(baudio,-3000);
  long bal=0; ((FGetLong)vt(baudio)[10])(baudio,&bal);
  report("balance roundtrip",hr>=0&&bal==-3000,0);
  /* video window */
  hr=((FPutCaption)vt(vwin)[7])(vwin,L"quartz684");
  WCHAR *cap=0; ((FGetCaption)vt(vwin)[8])(vwin,&cap);
  report("caption roundtrip",hr>=0&&cap&&cap[0]=='q'&&cap[6]=='6',0);
  hr=((FSetWinPos)vt(vwin)[39])(vwin,10,20,640,480);
  long l=0,t=0,w=0,h=0;
  ((FGetWinPos)vt(vwin)[40])(vwin,&l,&t,&w,&h);
  report("window position roundtrip",hr>=0&&l==10&&t==20&&w==640&&h==480,0);
  ((FLong)vt(vwin)[19])(vwin,-1);
  long vis=0; ((FGetLong)vt(vwin)[20])(vwin,&vis);
  report("visible roundtrip",vis==-1,0);
  /* basic video */
  long vw2=0,vh2=0;
  hr=((FGetSize)vt(bvideo)[34])(bvideo,&vw2,&vh2);
  report("GetVideoSize 320x240",hr>=0&&vw2==320&&vh2==240,0);
  /* enum filters: source filter from RenderFile present */
  Obj enumf=0;
  hr=((FPtr)vt(graph)[5])(graph,&enumf);
  report_hr("EnumFilters",hr);
  if(enumf){ Obj items[4]={0,0,0,0}; DWORD fetched=0;
    hr=((FEnumNext)vt(enumf)[3])(enumf,4,items,&fetched);
    report("EnumFilters Next>=1",fetched>=1&&items[0]!=0,0);
    DWORD k; for(k=0;k<fetched;k++) com_release(items[k]);
    com_release(enumf); }
  /* AddSourceFilter */
  Obj src=0;
  hr=((FAddSource)vt(graph)[14])(graph,L"quartz684.avi",L"src684",&src);
  report_hr("AddSourceFilter",hr);
  if(src){ Obj pins=0;
    hr=((FPtr)vt(src)[10])(src,&pins);
    report_hr("filter EnumPins",hr);
    if(pins) com_release(pins);
    com_release(src); }
  /* VideoRenderer factory */
  Obj vfactory=0;
  hr=getClass(CLSID_VideoRenderer_,IID_IClassFactory_,&vfactory);
  report_hr("factory VideoRenderer",hr);
  if(vfactory){ Obj vf=0;
    hr=((FCreate)vt(vfactory)[3])(vfactory,0,IID_IBaseFilter_,&vf);
    report_hr("CreateInstance IBaseFilter",hr);
    if(vf) com_release(vf);
    com_release(vfactory); }
  /* PERF: QI + GetState loop */
  { DWORD t0=GetTickCount(); int i,ok=0;
    for(i=0;i<20000;i++){ Obj c=0; long st=0;
      if(((FQI)vt(graph)[0])(graph,IID_IMediaControl_,&c)>=0&&c){
        if(((FGetState)vt(c)[10])(c,0,&st)>=0)ok++;
        com_release(c); } }
    DWORD ms=GetTickCount()-t0;
    out_s("PERF quartz qi_state iters=20000 ok="); out_i(ok);
    out_s(" ms="); out_i((long)ms); out_s("\n");
    report("PERF loop",ok==20000,0); }
  com_release(mfilter); com_release(bvideo); com_release(baudio);
  com_release(vwin); com_release(position); com_release(seeking);
  com_release(event); com_release(control); com_release(graph);
  return result();
}
