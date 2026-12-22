/* quartz-shim: freestanding PE32 quartz.dll (DirectShow) replacement
   for Wine-on-wasm. Step 1 (2026-12-22): DllGetClassObject
   (CLSID_FilterGraph / FilterGraphNoThread / VideoRenderer /
   DSoundRender / AsyncReader), IGraphBuilder vt0-17 (incl.
   IFilterGraph), IMediaControl vt0-15, IMediaEventEx vt0-15,
   IMediaSeeking vt0-19, IMediaPosition vt0-17, IVideoWindow vt0-45,
   IBasicAudio vt0-10, IBasicVideo vt0-38, IMediaFilter vt0-9,
   IBaseFilter vt0-14, IEnumFilters/IEnumPins vt0-6,
   IReferenceClock vt0-6, IClassFactory vt0-4. One graph object
   carries all graph interfaces (separate iface pointers, shared
   refcount/state). GUIDs/vtable order verified against MinGW
   strmif.h/control.h. State machine Run/Pause/Stop, event queue
   (EC_COMPLETE), seeking position/duration, volume/balance and
   window/video geometry are real stored state.
   Honest gaps: NO demux/decode/render yet -- RenderFile on an
   existing file builds an empty graph (duration 0, Run queues
   EC_COMPLETE immediately), missing file returns VFW_E_NOT_FOUND;
   pins do not carry samples (Connect/Render accept, no dataflow);
   caption BSTR is heap-allocated (not SysAllocString); playback
   rate is stored but position advances at 1x. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned char BYTE; typedef unsigned short WORD;
typedef void* HANDLE; typedef long long LONGLONG;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) HANDLE WINAPI CreateFileW(const WORD*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) HANDLE WINAPI CreateEventA(void*,BOOL,BOOL,const char*);
__declspec(dllimport) BOOL WINAPI SetEvent(HANDLE);
#define S_OK 0
#define S_FALSE 1
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_FAIL ((LONG)0x80004005)
#define E_NOTIMPL ((LONG)0x80004001)
#define E_OUTOFMEMORY ((LONG)0x8007000E)
#define E_ABORT ((LONG)0x80004004)
#define E_POINTER ((LONG)0x80004003)
#define VFW_E_NOT_FOUND ((LONG)0x80040216)
#define VFW_E_CANNOT_CONNECT ((LONG)0x80040217)
#define VFW_E_CANNOT_RENDER ((LONG)0x80040218)
#define EC_COMPLETE 0x01
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;if(!a||!b)return 0;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
#define G(n,a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2) static const BYTE n[16]={a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2}
G(IID_IUnknown,0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IDispatch,0,0x04,0x02,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IPersist,0x0C,0x01,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IClassFactory,1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(CLSID_FilterGraph,0xB3,0xEB,0x36,0xE4,0x4F,0x52,0xCE,0x11,0x9F,0x53,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(CLSID_FilterGraphNoThread,0xB8,0xEB,0x36,0xE4,0x4F,0x52,0xCE,0x11,0x9F,0x53,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(CLSID_VideoRenderer,0xB0,0x02,0xE1,0x70,0x56,0x55,0xCE,0x11,0x97,0xC0,0x00,0xAA,0x00,0x55,0x59,0x5A);
G(CLSID_DSoundRender,0x20,0x68,0x37,0x79,0xD0,0x07,0xCF,0x11,0xA2,0x4D,0x00,0x20,0xAF,0xD7,0x97,0x67);
G(CLSID_AsyncReader,0xB5,0xEB,0x36,0xE4,0x4F,0x52,0xCE,0x11,0x9F,0x53,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IGraphBuilder,0xA9,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IFilterGraph,0x9F,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IMediaControl,0xB1,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IMediaEvent,0xB6,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IMediaEventEx,0xC0,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IMediaPosition,0xB2,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IBasicAudio,0xB3,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IVideoWindow,0xB4,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IBasicVideo,0xB5,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IMediaSeeking,0x80,0x38,0xB7,0x36,0xC8,0xC2,0xCF,0x11,0x8B,0x46,0x00,0x80,0x5F,0x6C,0xEF,0x60);
G(IID_IMediaFilter,0x99,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IBaseFilter,0x95,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IEnumFilters,0x93,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IEnumPins,0x92,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(IID_IReferenceClock,0x97,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(TIME_FORMAT_MEDIA_TIME,0x74,0x55,0x78,0x7B,0x82,0x8C,0xCF,0x11,0xBC,0x0C,0x00,0xAA,0x00,0xAC,0x74,0xF6);
/* kind: 1 graph 2 filter 3 enumfilters 4 enumpins 5 factory 6 clock */
typedef struct Obj Obj;
typedef struct Iface{void**vt;Obj*owner;}Iface;
struct Obj{
  Iface graph,control,event,seeking,position,vwin,baudio,bvideo,mfilter;
  Iface filter,enumf,enump,clock,factory;
  LONG ref;int kind;int clsidKind;
  int state; /* 0 stopped 1 paused 2 running */
  int hasSource;int completed;
  LONG volume,balance;
  LONG vw[24];LONG bv[16];
  WORD caption[128];WORD srcName[260];WORD filterName[128];
  void*filters[16];int nfilters;
  void*enumItems[16];int enumCount,enumIdx;
  LONG notifyHwnd,notifyMsg,notifyInst,notifyFlags;
  LONG evQueue[8];int evHead,evCount;
  LONGLONG posBase,dur,stopPos,preroll,rateBits,posAtStart;
  DWORD startTick;void*syncClock;HANDLE evHandle;void*joinGraph;
};
static void*graphVt[18];static void*controlVt[16];static void*eventVt[16];
static void*seekingVt[20];static void*positionVt[18];static void*vwinVt[46];
static void*baudioVt[11];static void*bvideoVt[39];static void*mfilterVt[10];
static void*filterVt[15];static void*enumVt[7];static void*clockVt[7];
static void*factoryVt[5];
static Obj*allocObj(int kind){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj));if(!o)return NULL;
  z(o,sizeof(Obj));o->ref=1;o->kind=kind;
  o->graph.vt=graphVt;o->control.vt=controlVt;o->event.vt=eventVt;
  o->seeking.vt=seekingVt;o->position.vt=positionVt;o->vwin.vt=vwinVt;
  o->baudio.vt=baudioVt;o->bvideo.vt=bvideoVt;o->mfilter.vt=mfilterVt;
  o->filter.vt=filterVt;o->enumf.vt=enumVt;o->enump.vt=enumVt;
  o->clock.vt=clockVt;o->factory.vt=factoryVt;
  Iface*all[13]={&o->graph,&o->control,&o->event,&o->seeking,&o->position,
    &o->vwin,&o->baudio,&o->bvideo,&o->mfilter,&o->filter,&o->enumf,
    &o->enump,&o->clock};
  int i;for(i=0;i<13;i++)all[i]->owner=o;
  o->factory.owner=o;
  o->rateBits=0x3FF0000000000000LL; /* 1.0 */
  o->bv[0]=320;o->bv[1]=240; /* video width/height defaults */
  o->bv[6]=320;o->bv[7]=240;o->bv[10]=320;o->bv[11]=240;
  o->vw[6]=320;o->vw[7]=240; /* width/height */
  o->vw[8]=-1; /* auto show */
  return o;}
#define O(i) ((i)->owner)
static void queueEvent(Obj*o,LONG code){
  if(o->evCount<8){o->evQueue[(o->evHead+o->evCount)&7]=code;o->evCount++;}
  if(o->evHandle)SetEvent(o->evHandle);}
static LONG popEvent(Obj*o){
  LONG c=o->evQueue[o->evHead];o->evHead=(o->evHead+1)&7;o->evCount--;return c;}
static LONGLONG curPos(Obj*o){
  LONGLONG p=o->posBase;
  if(o->state==2){
    p=o->posAtStart+(LONGLONG)(GetTickCount()-o->startTick)*10000;
    LONGLONG lim=o->stopPos>0?o->stopPos:o->dur;
    if(lim>0&&p>=lim){p=lim;
      if(!o->completed){o->completed=1;queueEvent(o,EC_COMPLETE);}}
    o->posBase=p;}
  return p;}
static void setState(Obj*o,int s){
  if(s==2&&o->state!=2){o->startTick=GetTickCount();o->posAtStart=o->posBase;
    o->completed=0;
    if(o->hasSource&&o->dur==0){o->completed=1;queueEvent(o,EC_COMPLETE);}}
  if(s!=2)curPos(o);
  if(s==0)o->posBase=0;
  o->state=s;}
static LONG WINAPI unkQI(Iface*i,const BYTE*iid,void**out){
  Obj*o=O(i);if(!out)return E_POINTER;*out=NULL;if(!iid)return E_POINTER;
  void*r=NULL;
  if(o->kind==1){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IGraphBuilder)||eq16(iid,IID_IFilterGraph))r=&o->graph;
    else if(eq16(iid,IID_IMediaControl)||eq16(iid,IID_IDispatch))r=&o->control;
    else if(eq16(iid,IID_IMediaEvent)||eq16(iid,IID_IMediaEventEx))r=&o->event;
    else if(eq16(iid,IID_IMediaSeeking))r=&o->seeking;
    else if(eq16(iid,IID_IMediaPosition))r=&o->position;
    else if(eq16(iid,IID_IVideoWindow))r=&o->vwin;
    else if(eq16(iid,IID_IBasicAudio))r=&o->baudio;
    else if(eq16(iid,IID_IBasicVideo))r=&o->bvideo;
    else if(eq16(iid,IID_IMediaFilter)||eq16(iid,IID_IPersist))r=&o->mfilter;
  }else if(o->kind==2){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IBaseFilter)||
       eq16(iid,IID_IMediaFilter)||eq16(iid,IID_IPersist))r=&o->filter;
  }else if(o->kind==3){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IEnumFilters))r=&o->enumf;
  }else if(o->kind==4){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IEnumPins))r=&o->enump;
  }else if(o->kind==6){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IReferenceClock))r=&o->clock;
  }else if(o->kind==5){
    if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IClassFactory))r=&o->factory;
  }
  if(r){o->ref++;*out=r;return S_OK;}
  return E_NOINTERFACE;}
static DWORD WINAPI unkAddRef(Iface*i){return ++O(i)->ref;}
static DWORD WINAPI unkRelease(Iface*i){Obj*o=O(i);LONG r=--o->ref;
  if(r<=0){if(o->evHandle)CloseHandle(o->evHandle);
    HeapFree(GetProcessHeap(),0,o);}
  return r>0?r:0;}
static void copyW(WORD*dst,int maxw,const WORD*src){
  int i;if(!src){dst[0]=0;return;}
  for(i=0;src[i]&&i<maxw-1;i++)dst[i]=src[i];dst[i]=0;}
static int eqW(const WORD*a,const WORD*b){int i;
  if(!a||!b)return 0;for(i=0;a[i]||b[i];i++)if(a[i]!=b[i])return 0;return 1;}
static Obj*newFilter(const WORD*name){
  Obj*f=allocObj(2);if(f)copyW(f->filterName,128,name);return f;}
static void graphAddFilter(Obj*o,void*f){
  if(o->nfilters<16)o->filters[o->nfilters++]=f;}
/* ---- dispatch stubs (slots 3-6 of IDispatch interfaces) ---- */
static LONG WINAPI dispCount(Iface*i,DWORD*n){(void)i;if(!n)return E_POINTER;*n=0;return S_OK;}
static LONG WINAPI dispInfo(Iface*i,DWORD a,DWORD b,void**c){
  (void)i;(void)a;(void)b;if(c)*c=NULL;return E_NOTIMPL;}
static LONG WINAPI dispNames(Iface*i,const BYTE*a,WORD**b,DWORD c,DWORD d,LONG*e){
  (void)i;(void)a;(void)b;(void)c;(void)d;(void)e;return E_NOTIMPL;}
static LONG WINAPI dispInvoke(Iface*i,LONG a,const BYTE*b,DWORD c,WORD d,
  void*e,void*f,void*g,void*h){
  (void)i;(void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;(void)h;
  return E_NOTIMPL;}
/* ---- graph builder ---- */
static LONG WINAPI gAddFilter(Iface*i,void*f,const WORD*name){
  Obj*o=O(i);if(!f)return E_POINTER;graphAddFilter(o,f);(void)name;return S_OK;}
static LONG WINAPI gRemoveFilter(Iface*i,void*f){Obj*o=O(i);int k;
  for(k=0;k<o->nfilters;k++)if(o->filters[k]==f){
    for(;k+1<o->nfilters;k++)o->filters[k]=o->filters[k+1];
    o->nfilters--;return S_OK;}
  return S_FALSE;}
static LONG WINAPI gEnumFilters(Iface*i,void**out){Obj*o=O(i);int k;
  if(!out)return E_POINTER;*out=NULL;
  Obj*e=allocObj(3);if(!e)return E_OUTOFMEMORY;
  e->enumCount=o->nfilters;
  for(k=0;k<o->nfilters;k++)e->enumItems[k]=o->filters[k];
  *out=&e->enumf;return S_OK;}
static LONG WINAPI gFindFilter(Iface*i,const WORD*name,void**out){
  Obj*o=O(i);int k;if(!out)return E_POINTER;*out=NULL;
  for(k=0;k<o->nfilters;k++){
    Iface*f=o->filters[k];
    if(f&&eqW(O(f)->filterName,name)){O(f)->ref++;*out=f;return S_OK;}}
  return VFW_E_NOT_FOUND;}
static LONG WINAPI gConnectDirect(Iface*i,void*a,void*b,void*c){
  (void)i;(void)c;return (a&&b)?S_OK:VFW_E_CANNOT_CONNECT;}
static LONG WINAPI gReconnect(Iface*i,void*a){(void)i;return a?S_OK:E_POINTER;}
static LONG WINAPI gDisconnect(Iface*i,void*a){(void)i;return a?S_OK:E_POINTER;}
static LONG WINAPI gSetDefSync(Iface*i){(void)i;return S_OK;}
static LONG WINAPI gConnect(Iface*i,void*a,void*b){
  (void)i;return (a&&b)?S_OK:VFW_E_CANNOT_CONNECT;}
static LONG WINAPI gRender(Iface*i,void*a){(void)i;return a?S_OK:VFW_E_CANNOT_RENDER;}
static int fileExistsW(const WORD*name){
  if(!name||!name[0])return 0;
  HANDLE h=CreateFileW(name,0x80000000,1|2,NULL,3,0x80,NULL);
  if(h==(HANDLE)-1)return 0;CloseHandle(h);return 1;}
static LONG doRenderFile(Obj*o,const WORD*file){
  if(!file)return E_POINTER;
  if(!fileExistsW(file))return VFW_E_NOT_FOUND;
  copyW(o->srcName,260,file);o->hasSource=1;o->dur=0;o->posBase=0;
  Obj*f=newFilter(file);if(f)graphAddFilter(o,&f->filter);
  return S_OK; /* empty graph: no decode yet, see header */}
static LONG WINAPI gRenderFile(Iface*i,const WORD*file,const WORD*pl){
  (void)pl;return doRenderFile(O(i),file);}
static LONG WINAPI gAddSource(Iface*i,const WORD*file,const WORD*name,void**out){
  Obj*o=O(i);if(!out)return E_POINTER;*out=NULL;
  if(!fileExistsW(file))return VFW_E_NOT_FOUND;
  Obj*f=newFilter(name?name:file);if(!f)return E_OUTOFMEMORY;
  graphAddFilter(o,&f->filter);o->hasSource=1;copyW(o->srcName,260,file);
  *out=&f->filter;return S_OK;}
static LONG WINAPI gSetLogFile(Iface*i,DWORD h){(void)i;(void)h;return S_OK;}
static LONG WINAPI gAbort(Iface*i){(void)i;return S_OK;}
static LONG WINAPI gShouldContinue(Iface*i){(void)i;return S_OK;}
/* ---- media control ---- */
static LONG WINAPI cRun(Iface*i){setState(O(i),2);return S_OK;}
static LONG WINAPI cPause(Iface*i){setState(O(i),1);return S_OK;}
static LONG WINAPI cStop(Iface*i){setState(O(i),0);return S_OK;}
static LONG WINAPI cGetState(Iface*i,LONG ms,LONG*st){
  (void)ms;if(!st)return E_POINTER;*st=O(i)->state;return S_OK;}
static LONG WINAPI cRenderFile(Iface*i,const WORD*file){
  return doRenderFile(O(i),file);}
static LONG WINAPI cAddSource(Iface*i,const WORD*file,void**out){
  return gAddSource(i,file,NULL,out);}
static LONG WINAPI cCollection(Iface*i,void**out){
  (void)i;if(out)*out=NULL;return E_NOTIMPL;}
static LONG WINAPI cStopWhenReady(Iface*i){setState(O(i),1);return S_OK;}
/* ---- media event ---- */
static LONG WINAPI eGetHandle(Iface*i,LONG*h){Obj*o=O(i);
  if(!h)return E_POINTER;
  if(!o->evHandle)o->evHandle=CreateEventA(NULL,0,0,NULL);
  *h=(LONG)o->evHandle;return o->evHandle?S_OK:E_FAIL;}
static int waitEvent(Obj*o,LONG ms){
  LONG waited=0;
  for(;;){curPos(o);
    if(o->evCount>0)return 1;
    if(ms==0)return 0;
    if(ms>0&&waited>=ms)return 0;
    if(waited>=5000)return 0; /* cap INFINITE waits */
    Sleep(5);waited+=5;}}
static LONG WINAPI eGetEvent(Iface*i,LONG ms,LONG*code,LONG*p1,LONG*p2){
  Obj*o=O(i);if(!code)return E_POINTER;
  if(!waitEvent(o,ms))return E_ABORT;
  *code=popEvent(o);if(p1)*p1=0;if(p2)*p2=0;return S_OK;}
static LONG WINAPI eWait(Iface*i,LONG ms,LONG*code){
  Obj*o=O(i);if(!waitEvent(o,ms))return E_ABORT;
  LONG c=popEvent(o);if(code)*code=c;return S_OK;}
static LONG WINAPI eCancelDef(Iface*i,LONG c){(void)i;(void)c;return S_OK;}
static LONG WINAPI eRestoreDef(Iface*i,LONG c){(void)i;(void)c;return S_OK;}
static LONG WINAPI eFreeParams(Iface*i,LONG a,LONG b,LONG c){
  (void)i;(void)a;(void)b;(void)c;return S_OK;}
static LONG WINAPI eSetNotify(Iface*i,LONG hwnd,LONG msg,LONG inst){
  Obj*o=O(i);o->notifyHwnd=hwnd;o->notifyMsg=msg;o->notifyInst=inst;return S_OK;}
static LONG WINAPI eSetNotifyFlags(Iface*i,LONG f){O(i)->notifyFlags=f;return S_OK;}
static LONG WINAPI eGetNotifyFlags(Iface*i,LONG*f){
  if(!f)return E_POINTER;*f=O(i)->notifyFlags;return S_OK;}
/* ---- seeking / position ---- */
static LONG WINAPI sCaps(Iface*i,DWORD*c){(void)i;if(!c)return E_POINTER;
  *c=0x1|0x2|0x4|0x8|0x10|0x20;return S_OK;}
static LONG WINAPI sCheckCaps(Iface*i,DWORD*c){(void)i;
  return c?S_OK:E_POINTER;}
static LONG WINAPI sIsFmt(Iface*i,const BYTE*g){
  (void)i;return eq16(g,TIME_FORMAT_MEDIA_TIME)?S_OK:S_FALSE;}
static LONG WINAPI sPrefFmt(Iface*i,BYTE*g){(void)i;
  if(!g)return E_POINTER;memcpy(g,TIME_FORMAT_MEDIA_TIME,16);return S_OK;}
static LONG WINAPI sGetFmt(Iface*i,BYTE*g){return sPrefFmt(i,g);}
static LONG WINAPI sIsUsingFmt(Iface*i,const BYTE*g){return sIsFmt(i,g);}
static LONG WINAPI sSetFmt(Iface*i,const BYTE*g){
  (void)i;return eq16(g,TIME_FORMAT_MEDIA_TIME)?S_OK:E_INVALIDARG;}
static LONG WINAPI sDuration(Iface*i,LONGLONG*v){
  if(!v)return E_POINTER;*v=O(i)->dur;return S_OK;}
static LONG WINAPI sStopPos(Iface*i,LONGLONG*v){
  if(!v)return E_POINTER;*v=O(i)->stopPos;return S_OK;}
static LONG WINAPI sCurPos(Iface*i,LONGLONG*v){
  if(!v)return E_POINTER;*v=curPos(O(i));return S_OK;}
static LONG WINAPI sConvert(Iface*i,LONGLONG*out,const BYTE*of,
  LONGLONG in,const BYTE*inf){
  (void)i;(void)of;(void)inf;if(!out)return E_POINTER;*out=in;return S_OK;}
static LONG WINAPI sSetPositions(Iface*i,LONGLONG*cur,DWORD cf,
  LONGLONG*stop,DWORD sf){Obj*o=O(i);
  if(cur&&(cf&0xF)==1){o->posBase=*cur;
    if(o->state==2){o->startTick=GetTickCount();o->posAtStart=*cur;}
    o->completed=0;}
  if(stop&&(sf&0xF)==1)o->stopPos=*stop;
  return S_OK;}
static LONG WINAPI sGetPositions(Iface*i,LONGLONG*cur,LONGLONG*stop){
  Obj*o=O(i);if(cur)*cur=curPos(o);if(stop)*stop=o->stopPos;return S_OK;}
static LONG WINAPI sAvailable(Iface*i,LONGLONG*a,LONGLONG*b){
  Obj*o=O(i);if(a)*a=0;if(b)*b=o->dur;return S_OK;}
static LONG WINAPI sSetRate(Iface*i,double r){memcpy(&O(i)->rateBits,&r,8);return S_OK;}
static LONG WINAPI sGetRate(Iface*i,double*r){
  if(!r)return E_POINTER;memcpy(r,&O(i)->rateBits,8);return S_OK;}
static LONG WINAPI sPreroll(Iface*i,LONGLONG*v){
  if(!v)return E_POINTER;*v=O(i)->preroll;return S_OK;}
static double llToSec(LONGLONG v){
  /* avoid __divdi3/__floatdidf: split into sec + remainder */
  int neg=0;if(v<0){neg=1;v=-v;}
  DWORD hi=(DWORD)(v>>32),lo=(DWORD)v;
  /* v < 2^63; divide by 10^7 via 64/32 long division */
  DWORD rem=0;DWORD qhi=0,qlo=0;int k;
  for(k=63;k>=0;k--){
    rem=(rem<<1)|((k>=32)?((hi>>(k-32))&1):((lo>>k)&1));
    if(rem>=10000000){rem-=10000000;
      if(k>=32)qhi|=1u<<(k-32);else qlo|=1u<<k;}}
  double sec=(double)(int)qlo+(double)(int)rem*0.0000001;
  (void)qhi;
  return neg?-sec:sec;}
static LONGLONG secToLl(double s){
  int neg=0;if(s<0){neg=1;s=-s;}
  DWORD sec=(DWORD)s;
  DWORD frac=(DWORD)((s-(double)(int)sec)*10000000.0+0.5);
  LONGLONG v=(LONGLONG)sec*10000000+frac;
  return neg?-v:v;}
static LONG WINAPI pGetDuration(Iface*i,double*v){
  if(!v)return E_POINTER;*v=llToSec(O(i)->dur);return S_OK;}
static LONG WINAPI pPutCur(Iface*i,double v){Obj*o=O(i);
  o->posBase=secToLl(v);
  if(o->state==2){o->startTick=GetTickCount();o->posAtStart=o->posBase;}
  return S_OK;}
static LONG WINAPI pGetCur(Iface*i,double*v){
  if(!v)return E_POINTER;*v=llToSec(curPos(O(i)));return S_OK;}
static LONG WINAPI pGetStop(Iface*i,double*v){
  if(!v)return E_POINTER;*v=llToSec(O(i)->stopPos);return S_OK;}
static LONG WINAPI pPutStop(Iface*i,double v){O(i)->stopPos=secToLl(v);return S_OK;}
static LONG WINAPI pGetPreroll(Iface*i,double*v){
  if(!v)return E_POINTER;*v=llToSec(O(i)->preroll);return S_OK;}
static LONG WINAPI pPutPreroll(Iface*i,double v){O(i)->preroll=secToLl(v);return S_OK;}
static LONG WINAPI pCanSeek(Iface*i,LONG*v){
  if(!v)return E_POINTER;*v=-1;return S_OK;}
/* ---- basic audio ---- */
static LONG WINAPI aPutVolume(Iface*i,LONG v){
  if(v>0)v=0;if(v<-10000)v=-10000;O(i)->volume=v;return S_OK;}
static LONG WINAPI aGetVolume(Iface*i,LONG*v){
  if(!v)return E_POINTER;*v=O(i)->volume;return S_OK;}
static LONG WINAPI aPutBalance(Iface*i,LONG v){
  if(v>10000)v=10000;if(v<-10000)v=-10000;O(i)->balance=v;return S_OK;}
static LONG WINAPI aGetBalance(Iface*i,LONG*v){
  if(!v)return E_POINTER;*v=O(i)->balance;return S_OK;}
/* ---- video window: vw[] slots ---- */
/* 0 style 1 styleEx 8 autoShow 2 winState 3 bgPal 4 visible 5 left
   6 width 7 top... see put/get mapping below */
static LONG vwPut(Iface*i,int idx,LONG v){O(i)->vw[idx]=v;return S_OK;}
static LONG vwGet(Iface*i,int idx,LONG*v){
  if(!v)return E_POINTER;*v=O(i)->vw[idx];return S_OK;}
#define VWPUT(name,idx) static LONG WINAPI name(Iface*i,LONG v){return vwPut(i,idx,v);}
#define VWGET(name,idx) static LONG WINAPI name(Iface*i,LONG*v){return vwGet(i,idx,v);}
VWPUT(vwPutStyle,0) VWGET(vwGetStyle,0)
VWPUT(vwPutStyleEx,1) VWGET(vwGetStyleEx,1)
VWPUT(vwPutAutoShow,8) VWGET(vwGetAutoShow,8)
VWPUT(vwPutWinState,2) VWGET(vwGetWinState,2)
VWPUT(vwPutBgPal,3) VWGET(vwGetBgPal,3)
VWPUT(vwPutVisible,4) VWGET(vwGetVisible,4)
VWPUT(vwPutLeft,5) VWGET(vwGetLeft,5)
VWPUT(vwPutWidth,6) VWGET(vwGetWidth,6)
VWPUT(vwPutTop,9) VWGET(vwGetTop,9)
VWPUT(vwPutHeight,7) VWGET(vwGetHeight,7)
VWPUT(vwPutOwner,10) VWGET(vwGetOwner,10)
VWPUT(vwPutDrain,11) VWGET(vwGetDrain,11)
VWPUT(vwPutBorder,12) VWGET(vwGetBorder,12)
VWPUT(vwPutFull,13) VWGET(vwGetFull,13)
VWPUT(vwHideCursor,14) VWGET(vwIsCursorHidden,14)
static LONG WINAPI vwPutCaption(Iface*i,const WORD*s){
  copyW(O(i)->caption,128,s);return S_OK;}
static LONG WINAPI vwGetCaption(Iface*i,WORD**out){Obj*o=O(i);
  if(!out)return E_POINTER;*out=NULL;
  int n=0;while(o->caption[n])n++;
  WORD*b=HeapAlloc(GetProcessHeap(),8,(n+1)*2);
  if(!b)return E_OUTOFMEMORY;memcpy(b,o->caption,(n+1)*2);*out=b;return S_OK;}
static LONG WINAPI vwSetFg(Iface*i,LONG v){(void)i;(void)v;return S_OK;}
static LONG WINAPI vwNotify(Iface*i,LONG a,LONG b,LONG c,LONG d){
  (void)i;(void)a;(void)b;(void)c;(void)d;return S_OK;}
static LONG WINAPI vwSetPos(Iface*i,LONG l,LONG t,LONG w,LONG h){
  Obj*o=O(i);o->vw[5]=l;o->vw[9]=t;o->vw[6]=w;o->vw[7]=h;return S_OK;}
static LONG WINAPI vwGetPos(Iface*i,LONG*l,LONG*t,LONG*w,LONG*h){Obj*o=O(i);
  if(l)*l=o->vw[5];if(t)*t=o->vw[9];if(w)*w=o->vw[6];if(h)*h=o->vw[7];
  return S_OK;}
static LONG WINAPI vwMinIdeal(Iface*i,LONG*w,LONG*h){
  (void)i;if(w)*w=0;if(h)*h=0;return S_OK;}
static LONG WINAPI vwMaxIdeal(Iface*i,LONG*w,LONG*h){
  (void)i;if(w)*w=320;if(h)*h=240;return S_OK;}
/* ---- basic video: bv[] 0 w 1 h 2 srcL 3 srcW 4 srcT 5 srcH
   6 dstW... mapping: 2..5 source, 6..9 dest? keep explicit ---- */
#define BVPUT(name,idx) static LONG WINAPI name(Iface*i,LONG v){O(i)->bv[idx]=v;return S_OK;}
#define BVGET(name,idx) static LONG WINAPI name(Iface*i,LONG*v){ \
  if(!v)return E_POINTER;*v=O(i)->bv[idx];return S_OK;}
BVPUT(bvPutSrcL,2) BVGET(bvGetSrcL,2)
BVPUT(bvPutSrcW,3) BVGET(bvGetSrcW,3)
BVPUT(bvPutSrcT,4) BVGET(bvGetSrcT,4)
BVPUT(bvPutSrcH,5) BVGET(bvGetSrcH,5)
BVPUT(bvPutDstL,8) BVGET(bvGetDstL,8)
BVPUT(bvPutDstW,6) BVGET(bvGetDstW,6)
BVPUT(bvPutDstT,9) BVGET(bvGetDstT,9)
BVPUT(bvPutDstH,7) BVGET(bvGetDstH,7)
BVGET(bvGetWidth,0) BVGET(bvGetHeight,1)
static LONG WINAPI bvAvgFrame(Iface*i,double*v){(void)i;
  if(!v)return E_POINTER;*v=0.03333333333333333;return S_OK;}
static LONG WINAPI bvZero(Iface*i,LONG*v){
  (void)i;if(!v)return E_POINTER;*v=0;return S_OK;}
static LONG WINAPI bvSetSrcPos(Iface*i,LONG l,LONG t,LONG w,LONG h){
  Obj*o=O(i);o->bv[2]=l;o->bv[4]=t;o->bv[3]=w;o->bv[5]=h;return S_OK;}
static LONG WINAPI bvGetSrcPos(Iface*i,LONG*l,LONG*t,LONG*w,LONG*h){
  Obj*o=O(i);if(l)*l=o->bv[2];if(t)*t=o->bv[4];if(w)*w=o->bv[3];
  if(h)*h=o->bv[5];return S_OK;}
static LONG WINAPI bvDefSrc(Iface*i){Obj*o=O(i);
  o->bv[2]=0;o->bv[4]=0;o->bv[3]=o->bv[0];o->bv[5]=o->bv[1];return S_OK;}
static LONG WINAPI bvSetDstPos(Iface*i,LONG l,LONG t,LONG w,LONG h){
  Obj*o=O(i);o->bv[8]=l;o->bv[9]=t;o->bv[6]=w;o->bv[7]=h;return S_OK;}
static LONG WINAPI bvGetDstPos(Iface*i,LONG*l,LONG*t,LONG*w,LONG*h){
  Obj*o=O(i);if(l)*l=o->bv[8];if(t)*t=o->bv[9];if(w)*w=o->bv[6];
  if(h)*h=o->bv[7];return S_OK;}
static LONG WINAPI bvDefDst(Iface*i){Obj*o=O(i);
  o->bv[8]=0;o->bv[9]=0;o->bv[6]=o->bv[0];o->bv[7]=o->bv[1];return S_OK;}
static LONG WINAPI bvGetSize(Iface*i,LONG*w,LONG*h){Obj*o=O(i);
  if(w)*w=o->bv[0];if(h)*h=o->bv[1];return S_OK;}
static LONG WINAPI bvPalette(Iface*i,LONG a,LONG b,LONG*c,LONG*d){
  (void)i;(void)a;(void)b;(void)c;if(d)*d=0;return S_OK;}
static LONG WINAPI bvImage(Iface*i,LONG*sz,LONG**dib){
  (void)i;if(sz)*sz=0;if(dib)*dib=NULL;return E_FAIL;}
static LONG WINAPI bvIsDef(Iface*i,LONG*v){
  (void)i;if(!v)return E_POINTER;*v=-1;return S_OK;}
/* ---- media filter / base filter ---- */
static LONG WINAPI mfGetClassID(Iface*i,BYTE*g){(void)i;
  if(!g)return E_POINTER;memcpy(g,CLSID_FilterGraph,16);return S_OK;}
static LONG WINAPI mfStop(Iface*i){setState(O(i),0);return S_OK;}
static LONG WINAPI mfPause(Iface*i){setState(O(i),1);return S_OK;}
static LONG WINAPI mfRun(Iface*i,LONGLONG t){(void)t;setState(O(i),2);return S_OK;}
static LONG WINAPI mfGetState(Iface*i,DWORD ms,LONG*st){
  (void)ms;if(!st)return E_POINTER;*st=O(i)->state;return S_OK;}
static LONG WINAPI mfSetSync(Iface*i,void*c){O(i)->syncClock=c;return S_OK;}
static LONG WINAPI mfGetSync(Iface*i,void**c){
  if(!c)return E_POINTER;*c=O(i)->syncClock;return S_OK;}
static LONG WINAPI fEnumPins(Iface*i,void**out){(void)i;
  if(!out)return E_POINTER;*out=NULL;
  Obj*e=allocObj(4);if(!e)return E_OUTOFMEMORY;
  e->enumCount=0;*out=&e->enump;return S_OK;}
static LONG WINAPI fFindPin(Iface*i,const WORD*id,void**out){
  (void)i;(void)id;if(out)*out=NULL;return VFW_E_NOT_FOUND;}
static LONG WINAPI fQueryInfo(Iface*i,BYTE*info){Obj*o=O(i);
  if(!info)return E_POINTER;z(info,128*2+4);
  copyW((WORD*)info,128,o->filterName);
  *(void**)(info+128*2)=o->joinGraph;return S_OK;}
static LONG WINAPI fJoin(Iface*i,void*g,const WORD*name){Obj*o=O(i);
  o->joinGraph=g;if(name)copyW(o->filterName,128,name);return S_OK;}
static LONG WINAPI fVendor(Iface*i,WORD**out){
  (void)i;if(out)*out=NULL;return E_NOTIMPL;}
/* ---- enum ---- */
static LONG WINAPI enNext(Iface*i,DWORD n,void**out,DWORD*fetched){
  Obj*o=O(i);DWORD k=0;
  if(!out)return E_POINTER;
  while(k<n&&o->enumIdx<o->enumCount){
    void*it=o->enumItems[o->enumIdx++];
    if(it)O((Iface*)it)->ref++;
    out[k++]=it;}
  if(fetched)*fetched=k;
  return k==n?S_OK:S_FALSE;}
static LONG WINAPI enSkip(Iface*i,DWORD n){Obj*o=O(i);
  o->enumIdx+=(int)n;if(o->enumIdx>o->enumCount)o->enumIdx=o->enumCount;
  return S_OK;}
static LONG WINAPI enReset(Iface*i){O(i)->enumIdx=0;return S_OK;}
static LONG WINAPI enClone(Iface*i,void**out){Obj*o=O(i);int k;
  if(!out)return E_POINTER;*out=NULL;
  Obj*e=allocObj(o->kind);if(!e)return E_OUTOFMEMORY;
  e->enumCount=o->enumCount;e->enumIdx=o->enumIdx;
  for(k=0;k<o->enumCount;k++)e->enumItems[k]=o->enumItems[k];
  *out=o->kind==3?(void*)&e->enumf:(void*)&e->enump;return S_OK;}
/* ---- clock ---- */
static LONG WINAPI clockGetTime(Iface*i,LONGLONG*rt){(void)i;
  if(!rt)return E_POINTER;*rt=(LONGLONG)GetTickCount()*10000;return S_OK;}
static LONG WINAPI clockAdvise(Iface*i,LONGLONG a,LONGLONG b,HANDLE c,DWORD*d){
  (void)i;(void)a;(void)b;(void)c;if(d)*d=1;return S_OK;}
static LONG WINAPI clockUnadvise(Iface*i,DWORD id){
  (void)i;(void)id;return S_OK;}
/* ---- factory ---- */
static LONG WINAPI factoryCreate(Iface*i,void*outer,const BYTE*iid,void**out){
  Obj*fo=O(i);(void)outer;
  if(!out)return E_POINTER;*out=NULL;
  Obj*o=NULL;
  if(fo->clsidKind==1)o=allocObj(1);
  else if(fo->clsidKind==2){o=newFilter(NULL);}
  if(!o)return E_OUTOFMEMORY;
  Iface*primary=o->kind==1?&o->graph:&o->filter;
  LONG hr=unkQI(primary,iid?iid:IID_IUnknown,out);
  unkRelease(primary);return hr;}
static LONG WINAPI factoryLock(Iface*i,BOOL lock){
  (void)i;(void)lock;return S_OK;}
static int clsidKindOf(const BYTE*clsid){
  if(eq16(clsid,CLSID_FilterGraph)||eq16(clsid,CLSID_FilterGraphNoThread))return 1;
  if(eq16(clsid,CLSID_VideoRenderer)||eq16(clsid,CLSID_DSoundRender)||
     eq16(clsid,CLSID_AsyncReader))return 2;
  return 0;}
LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*iid,void**out){
  if(!out)return E_POINTER;*out=NULL;
  int k=clsidKindOf(clsid);if(!k)return E_FAIL;
  Obj*f=allocObj(5);if(!f)return E_OUTOFMEMORY;f->clsidKind=k;
  LONG hr=unkQI(&f->factory,iid,out);unkRelease(&f->factory);return hr;}
LONG WINAPI DllCanUnloadNow(void){return S_FALSE;}
LONG WINAPI DllRegisterServer(void){return S_OK;}
LONG WINAPI DllUnregisterServer(void){return S_OK;}
#define VT(v,idx,fn) v[idx]=(void*)fn
static void initVts(void){
  static int done;if(done)return;done=1;
  VT(graphVt,0,unkQI);VT(graphVt,1,unkAddRef);VT(graphVt,2,unkRelease);
  VT(graphVt,3,gAddFilter);VT(graphVt,4,gRemoveFilter);
  VT(graphVt,5,gEnumFilters);VT(graphVt,6,gFindFilter);
  VT(graphVt,7,gConnectDirect);VT(graphVt,8,gReconnect);
  VT(graphVt,9,gDisconnect);VT(graphVt,10,gSetDefSync);
  VT(graphVt,11,gConnect);VT(graphVt,12,gRender);
  VT(graphVt,13,gRenderFile);VT(graphVt,14,gAddSource);
  VT(graphVt,15,gSetLogFile);VT(graphVt,16,gAbort);
  VT(graphVt,17,gShouldContinue);
  VT(controlVt,0,unkQI);VT(controlVt,1,unkAddRef);VT(controlVt,2,unkRelease);
  VT(controlVt,3,dispCount);VT(controlVt,4,dispInfo);
  VT(controlVt,5,dispNames);VT(controlVt,6,dispInvoke);
  VT(controlVt,7,cRun);VT(controlVt,8,cPause);VT(controlVt,9,cStop);
  VT(controlVt,10,cGetState);VT(controlVt,11,cRenderFile);
  VT(controlVt,12,cAddSource);VT(controlVt,13,cCollection);
  VT(controlVt,14,cCollection);VT(controlVt,15,cStopWhenReady);
  VT(eventVt,0,unkQI);VT(eventVt,1,unkAddRef);VT(eventVt,2,unkRelease);
  VT(eventVt,3,dispCount);VT(eventVt,4,dispInfo);
  VT(eventVt,5,dispNames);VT(eventVt,6,dispInvoke);
  VT(eventVt,7,eGetHandle);VT(eventVt,8,eGetEvent);VT(eventVt,9,eWait);
  VT(eventVt,10,eCancelDef);VT(eventVt,11,eRestoreDef);
  VT(eventVt,12,eFreeParams);VT(eventVt,13,eSetNotify);
  VT(eventVt,14,eSetNotifyFlags);VT(eventVt,15,eGetNotifyFlags);
  VT(seekingVt,0,unkQI);VT(seekingVt,1,unkAddRef);VT(seekingVt,2,unkRelease);
  VT(seekingVt,3,sCaps);VT(seekingVt,4,sCheckCaps);VT(seekingVt,5,sIsFmt);
  VT(seekingVt,6,sPrefFmt);VT(seekingVt,7,sGetFmt);VT(seekingVt,8,sIsUsingFmt);
  VT(seekingVt,9,sSetFmt);VT(seekingVt,10,sDuration);VT(seekingVt,11,sStopPos);
  VT(seekingVt,12,sCurPos);VT(seekingVt,13,sConvert);
  VT(seekingVt,14,sSetPositions);VT(seekingVt,15,sGetPositions);
  VT(seekingVt,16,sAvailable);VT(seekingVt,17,sSetRate);
  VT(seekingVt,18,sGetRate);VT(seekingVt,19,sPreroll);
  VT(positionVt,0,unkQI);VT(positionVt,1,unkAddRef);VT(positionVt,2,unkRelease);
  VT(positionVt,3,dispCount);VT(positionVt,4,dispInfo);
  VT(positionVt,5,dispNames);VT(positionVt,6,dispInvoke);
  VT(positionVt,7,pGetDuration);VT(positionVt,8,pPutCur);
  VT(positionVt,9,pGetCur);VT(positionVt,10,pGetStop);
  VT(positionVt,11,pPutStop);VT(positionVt,12,pGetPreroll);
  VT(positionVt,13,pPutPreroll);VT(positionVt,14,sSetRate);
  VT(positionVt,15,sGetRate);VT(positionVt,16,pCanSeek);
  VT(positionVt,17,pCanSeek);
  VT(vwinVt,0,unkQI);VT(vwinVt,1,unkAddRef);VT(vwinVt,2,unkRelease);
  VT(vwinVt,3,dispCount);VT(vwinVt,4,dispInfo);
  VT(vwinVt,5,dispNames);VT(vwinVt,6,dispInvoke);
  VT(vwinVt,7,vwPutCaption);VT(vwinVt,8,vwGetCaption);
  VT(vwinVt,9,vwPutStyle);VT(vwinVt,10,vwGetStyle);
  VT(vwinVt,11,vwPutStyleEx);VT(vwinVt,12,vwGetStyleEx);
  VT(vwinVt,13,vwPutAutoShow);VT(vwinVt,14,vwGetAutoShow);
  VT(vwinVt,15,vwPutWinState);VT(vwinVt,16,vwGetWinState);
  VT(vwinVt,17,vwPutBgPal);VT(vwinVt,18,vwGetBgPal);
  VT(vwinVt,19,vwPutVisible);VT(vwinVt,20,vwGetVisible);
  VT(vwinVt,21,vwPutLeft);VT(vwinVt,22,vwGetLeft);
  VT(vwinVt,23,vwPutWidth);VT(vwinVt,24,vwGetWidth);
  VT(vwinVt,25,vwPutTop);VT(vwinVt,26,vwGetTop);
  VT(vwinVt,27,vwPutHeight);VT(vwinVt,28,vwGetHeight);
  VT(vwinVt,29,vwPutOwner);VT(vwinVt,30,vwGetOwner);
  VT(vwinVt,31,vwPutDrain);VT(vwinVt,32,vwGetDrain);
  VT(vwinVt,33,vwGetBorder);VT(vwinVt,34,vwPutBorder);
  VT(vwinVt,35,vwGetFull);VT(vwinVt,36,vwPutFull);
  VT(vwinVt,37,vwSetFg);VT(vwinVt,38,vwNotify);
  VT(vwinVt,39,vwSetPos);VT(vwinVt,40,vwGetPos);
  VT(vwinVt,41,vwMinIdeal);VT(vwinVt,42,vwMaxIdeal);
  VT(vwinVt,43,vwGetPos);VT(vwinVt,44,vwHideCursor);
  VT(vwinVt,45,vwIsCursorHidden);
  VT(baudioVt,0,unkQI);VT(baudioVt,1,unkAddRef);VT(baudioVt,2,unkRelease);
  VT(baudioVt,3,dispCount);VT(baudioVt,4,dispInfo);
  VT(baudioVt,5,dispNames);VT(baudioVt,6,dispInvoke);
  VT(baudioVt,7,aPutVolume);VT(baudioVt,8,aGetVolume);
  VT(baudioVt,9,aPutBalance);VT(baudioVt,10,aGetBalance);
  VT(bvideoVt,0,unkQI);VT(bvideoVt,1,unkAddRef);VT(bvideoVt,2,unkRelease);
  VT(bvideoVt,3,dispCount);VT(bvideoVt,4,dispInfo);
  VT(bvideoVt,5,dispNames);VT(bvideoVt,6,dispInvoke);
  VT(bvideoVt,7,bvAvgFrame);VT(bvideoVt,8,bvZero);VT(bvideoVt,9,bvZero);
  VT(bvideoVt,10,bvGetWidth);VT(bvideoVt,11,bvGetHeight);
  VT(bvideoVt,12,bvPutSrcL);VT(bvideoVt,13,bvGetSrcL);
  VT(bvideoVt,14,bvPutSrcW);VT(bvideoVt,15,bvGetSrcW);
  VT(bvideoVt,16,bvPutSrcT);VT(bvideoVt,17,bvGetSrcT);
  VT(bvideoVt,18,bvPutSrcH);VT(bvideoVt,19,bvGetSrcH);
  VT(bvideoVt,20,bvPutDstL);VT(bvideoVt,21,bvGetDstL);
  VT(bvideoVt,22,bvPutDstW);VT(bvideoVt,23,bvGetDstW);
  VT(bvideoVt,24,bvPutDstT);VT(bvideoVt,25,bvGetDstT);
  VT(bvideoVt,26,bvPutDstH);VT(bvideoVt,27,bvGetDstH);
  VT(bvideoVt,28,bvSetSrcPos);VT(bvideoVt,29,bvGetSrcPos);
  VT(bvideoVt,30,bvDefSrc);VT(bvideoVt,31,bvSetDstPos);
  VT(bvideoVt,32,bvGetDstPos);VT(bvideoVt,33,bvDefDst);
  VT(bvideoVt,34,bvGetSize);VT(bvideoVt,35,bvPalette);
  VT(bvideoVt,36,bvImage);VT(bvideoVt,37,bvIsDef);VT(bvideoVt,38,bvIsDef);
  VT(mfilterVt,0,unkQI);VT(mfilterVt,1,unkAddRef);VT(mfilterVt,2,unkRelease);
  VT(mfilterVt,3,mfGetClassID);VT(mfilterVt,4,mfStop);VT(mfilterVt,5,mfPause);
  VT(mfilterVt,6,mfRun);VT(mfilterVt,7,mfGetState);
  VT(mfilterVt,8,mfSetSync);VT(mfilterVt,9,mfGetSync);
  VT(filterVt,0,unkQI);VT(filterVt,1,unkAddRef);VT(filterVt,2,unkRelease);
  VT(filterVt,3,mfGetClassID);VT(filterVt,4,mfStop);VT(filterVt,5,mfPause);
  VT(filterVt,6,mfRun);VT(filterVt,7,mfGetState);
  VT(filterVt,8,mfSetSync);VT(filterVt,9,mfGetSync);
  VT(filterVt,10,fEnumPins);VT(filterVt,11,fFindPin);
  VT(filterVt,12,fQueryInfo);VT(filterVt,13,fJoin);VT(filterVt,14,fVendor);
  VT(enumVt,0,unkQI);VT(enumVt,1,unkAddRef);VT(enumVt,2,unkRelease);
  VT(enumVt,3,enNext);VT(enumVt,4,enSkip);VT(enumVt,5,enReset);
  VT(enumVt,6,enClone);
  VT(clockVt,0,unkQI);VT(clockVt,1,unkAddRef);VT(clockVt,2,unkRelease);
  VT(clockVt,3,clockGetTime);VT(clockVt,4,clockAdvise);
  VT(clockVt,5,clockAdvise);VT(clockVt,6,clockUnadvise);
  VT(factoryVt,0,unkQI);VT(factoryVt,1,unkAddRef);VT(factoryVt,2,unkRelease);
  VT(factoryVt,3,factoryCreate);VT(factoryVt,4,factoryLock);}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*reserved){
  (void)inst;(void)reserved;if(reason==1)initVts();return 1;}
