/* dmusic-shim: freestanding PE32 dmusic.dll replacement for Wine-on-wasm.
   Step 1 (2026-12-22): DirectMusicCreate + DllGetClassObject
   (CLSID_DirectMusic / Performance / Loader / Segment), IDirectMusic
   vt0-11, IDirectMusicPort vt0-19, IDirectMusicBuffer vt0-15 (real
   event storage: PackStructured/PackUnstructured/GetNextEvent),
   IDirectMusicPerformance8 vt0-52, IDirectMusicLoader8 vt0-14,
   IDirectMusicSegment vt0-25, IDirectMusicAudioPath vt0-6,
   IReferenceClock (GetTickCount-based), IClassFactory.
   GUIDs/vtable order verified against MinGW dmusicc.h/dmusici.h.
   Honest gaps: no MIDI synthesis/audio rendering yet (port PlayBuffer
   consumes and counts events, segment playback is timed state only),
   loader GetObject returns an empty segment (no .mid/.sgt parsing),
   DLS instrument download and track/param access return E_NOTIMPL. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned char BYTE; typedef unsigned short WORD;
typedef void* HANDLE; typedef void* HWND;
typedef long long LONGLONG; typedef short SHORT;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
#define S_OK 0
#define S_FALSE 1
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_FAIL ((LONG)0x80004005)
#define E_NOTIMPL ((LONG)0x80004001)
#define E_OUTOFMEMORY ((LONG)0x8007000E)
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;if(!a||!b)return 0;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
#define G(n,a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2) static const BYTE n[16]={a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2}
G(IID_IUnknown,0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IClassFactory,1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IReferenceClock,0x97,0x68,0xA8,0x56,0xD4,0x0A,0xCE,0x11,0xB0,0x3A,0x00,0x20,0xAF,0x0B,0xA7,0x70);
G(CLSID_DM,0x10,0x9F,0x6B,0x63,0x7D,0x0C,0xD1,0x11,0x95,0xB2,0x00,0x20,0xAF,0xDC,0x74,0x21);
G(IID_DM,0x5A,0x11,0x36,0x65,0x2D,0x7B,0xD2,0x11,0xBA,0x18,0x00,0x00,0xF8,0x75,0xAC,0x12);
G(IID_DM8,0xF7,0x29,0x36,0x2D,0x3D,0x81,0x39,0x49,0x85,0x08,0xF0,0x5C,0x6B,0x75,0xFD,0x97);
G(IID_PORT,0xC9,0xD8,0xF2,0x08,0xC2,0x37,0xD2,0x11,0xB9,0xF9,0x00,0x00,0xF8,0x75,0xAC,0x12);
G(IID_BUFFER,0x78,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(CLSID_PERF,0x81,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(IID_PERF,0x03,0x3D,0x43,0x07,0x23,0x65,0xD2,0x11,0x87,0x1D,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(IID_PERF2,0xE0,0xCA,0xC2,0x6F,0x78,0xBC,0xD2,0x11,0xAF,0xA6,0x00,0xAA,0x00,0x24,0xD8,0xB6);
G(IID_PERF8,0x37,0x41,0x9C,0x67,0x2E,0xC6,0x47,0x41,0xB2,0xB4,0x9D,0x56,0x9A,0xCB,0x25,0x4C);
G(CLSID_LOADER,0x92,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(IID_LOADER,0xA2,0xAC,0xFA,0x2F,0xCA,0x5D,0xD2,0x11,0xAF,0xA6,0x00,0xAA,0x00,0x24,0xD8,0xB6);
G(IID_LOADER8,0x8C,0xC0,0xE7,0x19,0x44,0x0A,0x6A,0x4E,0xA1,0x16,0x59,0x5A,0x7C,0xD5,0xDE,0x8C);
G(CLSID_SEG,0x82,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(IID_SEG,0xA2,0x29,0x60,0xF9,0x82,0x42,0xD2,0x11,0x87,0x17,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(IID_SEG8,0x88,0x44,0x78,0xC6,0x3A,0x41,0x8F,0x41,0xAA,0x15,0xB3,0x50,0x93,0xBA,0x42,0xD4);
G(IID_APATH,0xF5,0x31,0x76,0xC8,0xBE,0x23,0x86,0x49,0x88,0x36,0x05,0x83,0x2F,0xCC,0x48,0xF9);
G(GUID_SYNTH,0x32,0x43,0xBB,0x26,0xFE,0x45,0xD3,0x48,0xA3,0x75,0x24,0x72,0xC5,0xE3,0xE7,0x86);
G(GUID_PERF_VOLUME,0xB1,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
G(GUID_PERF_TEMPO,0xB0,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0x00,0x60,0x08,0x93,0xB1,0xBD);
/* kind: 1 dm 2 port 3 buffer 4 perf 5 loader 6 segment 7 audiopath 8 clock 9 factory */
typedef struct Obj{void**vt;LONG ref;int kind;int clsidKind;
  DWORD chanGroups;DWORD priority[16];int active;
  BYTE*buf;DWORD bufMax,bufUsed,bufRead;BYTE bufFmt[16];LONGLONG bufStart,bufTotal;
  DWORD prepareMs,bumperMs;void*playing;void*port;void*graph;void*defPath;
  DWORD startTick;DWORD segLen,segRepeats,segRes,segStart,segLoopS,segLoopE;
  LONG volume;DWORD tempoBits;void*notifyHandle;DWORD pmsgCount,playCount;
  LONG pathVolume;DWORD searchDirLen;}Obj;
static void*dmVt[12];static void*portVt[20];static void*bufVt[16];
static void*perfVt[53];static void*loaderVt[15];static void*segVt[26];
static void*apathVt[7];static void*clockVt[7];static void*factoryVt[5];
static Obj*allocObj(void**vt,int kind){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj));if(!o)return NULL;
  z(o,sizeof(Obj));o->vt=vt;o->ref=1;o->kind=kind;
  o->chanGroups=1;o->prepareMs=1000;o->bumperMs=50;o->startTick=GetTickCount();
  o->segRes=768;o->tempoBits=0x42F00000; /* 120.0f */
  return o;}
static LONG WINAPI unkQI(Obj*o,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;if(!iid)return E_INVALIDARG;
  int ok=eq16(iid,IID_IUnknown)
    ||(o->kind==1&&(eq16(iid,IID_DM)||eq16(iid,IID_DM8)))
    ||(o->kind==2&&eq16(iid,IID_PORT))
    ||(o->kind==3&&eq16(iid,IID_BUFFER))
    ||(o->kind==4&&(eq16(iid,IID_PERF)||eq16(iid,IID_PERF2)||eq16(iid,IID_PERF8)))
    ||(o->kind==5&&(eq16(iid,IID_LOADER)||eq16(iid,IID_LOADER8)))
    ||(o->kind==6&&(eq16(iid,IID_SEG)||eq16(iid,IID_SEG8)))
    ||(o->kind==7&&eq16(iid,IID_APATH))
    ||(o->kind==8&&eq16(iid,IID_IReferenceClock))
    ||(o->kind==9&&eq16(iid,IID_IClassFactory));
  if(ok){o->ref++;*out=o;return S_OK;}
  return E_NOINTERFACE;}
static DWORD WINAPI unkAddRef(Obj*o){return ++o->ref;}
static DWORD WINAPI unkRelease(Obj*o){LONG r=--o->ref;
  if(r<=0){if(o->buf)HeapFree(GetProcessHeap(),0,o->buf);HeapFree(GetProcessHeap(),0,o);}
  return r>0?r:0;}
static void fillW(BYTE*dst,const char*s,int maxw){int i;for(i=0;s[i]&&i<maxw-1;i++){dst[i*2]=(BYTE)s[i];dst[i*2+1]=0;}}
static LONGLONG nowRt(void){return (LONGLONG)GetTickCount()*10000;}
/* ---- clock ---- */
static LONG WINAPI clockGetTime(Obj*o,LONGLONG*rt){(void)o;if(!rt)return E_INVALIDARG;*rt=nowRt();return S_OK;}
static LONG WINAPI clockAdvise(Obj*o,LONGLONG a,LONGLONG b,HANDLE c,DWORD*d){(void)o;(void)a;(void)b;(void)c;if(d)*d=1;return S_OK;}
static LONG WINAPI clockAdviseP(Obj*o,LONGLONG a,LONGLONG b,HANDLE c,DWORD*d){(void)o;(void)a;(void)b;(void)c;if(d)*d=1;return S_OK;}
static LONG WINAPI clockUnadvise(Obj*o,DWORD id){(void)o;(void)id;return S_OK;}
/* ---- buffer ---- */
static LONG WINAPI bufFlush(Obj*o){o->bufUsed=0;o->bufRead=0;o->bufTotal=0;return S_OK;}
static LONG WINAPI bufTotalTime(Obj*o,LONGLONG*rt){if(!rt)return E_INVALIDARG;*rt=o->bufTotal;return S_OK;}
static int bufAppend(Obj*o,LONGLONG rt,DWORD group,const BYTE*data,DWORD cb){
  DWORD need=20+((cb+3)&~3u);
  if(o->bufUsed+need>o->bufMax)return 0;
  BYTE*p=o->buf+o->bufUsed;
  *(DWORD*)p=cb;*(DWORD*)(p+4)=group;*(LONGLONG*)(p+8)=rt;*(DWORD*)(p+16)=0;
  memcpy(p+20,data,cb);o->bufUsed+=need;
  if(rt>o->bufTotal)o->bufTotal=rt;
  return 1;}
static LONG WINAPI bufPackS(Obj*o,LONGLONG rt,DWORD group,DWORD msg){
  BYTE b[4];memcpy(b,&msg,4);
  return bufAppend(o,rt,group,b,4)?S_OK:E_FAIL;}
static LONG WINAPI bufPackU(Obj*o,LONGLONG rt,DWORD group,DWORD cb,BYTE*data){
  if(!data||!cb)return E_INVALIDARG;
  return bufAppend(o,rt,group,data,cb)?S_OK:E_FAIL;}
static LONG WINAPI bufResetRead(Obj*o){o->bufRead=0;return S_OK;}
static LONG WINAPI bufNextEvent(Obj*o,BYTE**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(o->bufRead+20>o->bufUsed)return S_FALSE;
  BYTE*p=o->buf+o->bufRead;DWORD cb=*(DWORD*)p;
  *out=p;o->bufRead+=20+((cb+3)&~3u);return S_OK;}
static LONG WINAPI bufRawPtr(Obj*o,BYTE**out){if(!out)return E_INVALIDARG;*out=o->buf;return S_OK;}
static LONG WINAPI bufGetStart(Obj*o,LONGLONG*rt){if(!rt)return E_INVALIDARG;*rt=o->bufStart;return S_OK;}
static LONG WINAPI bufGetUsed(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->bufUsed;return S_OK;}
static LONG WINAPI bufGetMax(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->bufMax;return S_OK;}
static LONG WINAPI bufGetFormat(Obj*o,BYTE*guid,DWORD*a,DWORD*b){
  if(guid)memcpy(guid,o->bufFmt,16);if(a)*a=0;if(b)*b=0;return S_OK;}
static LONG WINAPI bufSetStart(Obj*o,LONGLONG rt){o->bufStart=rt;return S_OK;}
static LONG WINAPI bufSetUsed(Obj*o,DWORD n){if(n>o->bufMax)return E_INVALIDARG;o->bufUsed=n;return S_OK;}
/* ---- port ---- */
static void fillPortCaps(BYTE*caps){
  DWORD sz=*(DWORD*)caps;if(sz>308)sz=308;z(caps,sz);*(DWORD*)caps=sz;
  *(DWORD*)(caps+4)=1; /* DMUS_PC_OUTPUT? flags: DMUS_PC_DLS */
  memcpy(caps+8,GUID_SYNTH,16);
  *(DWORD*)(caps+24)=1; /* dwClass output */
  *(DWORD*)(caps+28)=1; /* dwType user-mode synth */
  *(DWORD*)(caps+32)=0; /* memory */
  *(DWORD*)(caps+36)=16; /* max channel groups */
  *(DWORD*)(caps+40)=64; /* max voices */
  *(DWORD*)(caps+44)=2; /* audio channels */
  *(DWORD*)(caps+48)=0; /* effects */
  if(sz>52)fillW(caps+52,"Wine-on-wasm Software Synth",128);}
static LONG WINAPI portPlayBuffer(Obj*o,Obj*buf){
  if(!buf)return E_INVALIDARG;o->playCount++;
  /* consume: no synthesis yet, events counted via buffer used bytes */
  return S_OK;}
static LONG WINAPI portSetReadNotify(Obj*o,HANDLE h){(void)o;(void)h;return S_OK;}
static LONG WINAPI portRead(Obj*o,Obj*buf){(void)o;if(!buf)return E_INVALIDARG;return S_FALSE;}
static LONG WINAPI portDownload(Obj*o,void*a,void**b,void*c,DWORD d){
  (void)o;(void)a;(void)c;(void)d;if(b)*b=NULL;return E_NOTIMPL;}
static LONG WINAPI portUnload(Obj*o,void*a,void*b,DWORD c){(void)o;(void)a;(void)b;(void)c;return S_OK;}
static LONG WINAPI portLatencyClock(Obj*o,void**out){
  if(!out)return E_INVALIDARG;Obj*c=allocObj(clockVt,8);
  if(!c)return E_OUTOFMEMORY;*out=c;(void)o;return S_OK;}
static LONG WINAPI portRunningStats(Obj*o,BYTE*st){
  if(!st)return E_INVALIDARG;DWORD sz=*(DWORD*)st;z(st,sz<64?sz:64);*(DWORD*)st=sz;
  if(sz>=8)*(DWORD*)(st+4)=o->playCount;return S_OK;}
static LONG WINAPI portCompact(Obj*o){(void)o;return S_OK;}
static LONG WINAPI portGetCaps(Obj*o,BYTE*caps){
  if(!caps||*(DWORD*)caps<52)return E_INVALIDARG;fillPortCaps(caps);return S_OK;}
static LONG WINAPI portDeviceIo(Obj*o,DWORD a,DWORD b,void*c,void*d,DWORD e,DWORD*f,void*g){
  (void)o;(void)a;(void)b;(void)c;(void)d;(void)e;(void)g;if(f)*f=0;return E_NOTIMPL;}
static LONG WINAPI portSetGroups(Obj*o,DWORD n){if(!n||n>16)return E_INVALIDARG;o->chanGroups=n;return S_OK;}
static LONG WINAPI portGetGroups(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->chanGroups;return S_OK;}
static LONG WINAPI portActivate(Obj*o,BOOL on){o->active=on?1:0;return S_OK;}
static LONG WINAPI portSetPrio(Obj*o,DWORD group,DWORD ch,DWORD prio){
  if(group>=16||ch>=16)return E_INVALIDARG;o->priority[group]=prio;return S_OK;}
static LONG WINAPI portGetPrio(Obj*o,DWORD group,DWORD ch,DWORD*prio){
  if(!prio||group>=16||ch>=16)return E_INVALIDARG;*prio=o->priority[group];return S_OK;}
static LONG WINAPI portSetDSound(Obj*o,void*ds,HWND h){(void)o;(void)ds;(void)h;return S_OK;}
static LONG WINAPI portGetFormat(Obj*o,BYTE*fmt,DWORD*sz,DWORD*max){
  /* WAVEFORMATEX: PCM 44100 stereo 16-bit */
  if(sz&&*sz>=18&&fmt){z(fmt,18);*(WORD*)fmt=1;*(WORD*)(fmt+2)=2;
    *(DWORD*)(fmt+4)=44100;*(DWORD*)(fmt+8)=176400;
    *(WORD*)(fmt+12)=4;*(WORD*)(fmt+14)=16;*(WORD*)(fmt+16)=0;}
  if(sz)*sz=18;if(max)*max=176400;return S_OK;}
/* ---- IDirectMusic ---- */
static LONG WINAPI dmEnumPort(Obj*o,DWORD idx,BYTE*caps){
  (void)o;if(!caps||*(DWORD*)caps<52)return E_INVALIDARG;
  if(idx>0)return S_FALSE;fillPortCaps(caps);return S_OK;}
static LONG WINAPI dmCreateBuffer(Obj*o,BYTE*desc,void**out,void*unk){
  (void)o;(void)unk;if(!desc||!out)return E_INVALIDARG;*out=NULL;
  DWORD cb=*(DWORD*)(desc+24);if(!cb)cb=4096;if(cb>1048576)cb=1048576;
  Obj*b=allocObj(bufVt,3);if(!b)return E_OUTOFMEMORY;
  b->buf=HeapAlloc(GetProcessHeap(),8,cb);
  if(!b->buf){HeapFree(GetProcessHeap(),0,b);return E_OUTOFMEMORY;}
  z(b->buf,cb);b->bufMax=cb;memcpy(b->bufFmt,desc+8,16);*out=b;return S_OK;}
static LONG WINAPI dmCreatePort(Obj*o,const BYTE*guid,BYTE*params,void**out,void*unk){
  (void)o;(void)unk;(void)params;if(!out)return E_INVALIDARG;*out=NULL;
  if(guid&&!eq16(guid,GUID_SYNTH))return E_FAIL;
  Obj*p=allocObj(portVt,2);if(!p)return E_OUTOFMEMORY;*out=p;return S_OK;}
static LONG WINAPI dmEnumClock(Obj*o,DWORD idx,BYTE*info){
  (void)o;if(!info||*(DWORD*)info<24)return E_INVALIDARG;
  if(idx>0)return S_FALSE;
  DWORD sz=*(DWORD*)info;z(info,sz<280?sz:280);*(DWORD*)info=sz;
  *(DWORD*)(info+4)=0;memcpy(info+8,GUID_SYNTH,16);
  if(sz>24)fillW(info+24,"Wine-on-wasm Master Clock",128);
  return S_OK;}
static LONG WINAPI dmGetClock(Obj*o,BYTE*guid,void**out){
  (void)o;if(guid)memcpy(guid,GUID_SYNTH,16);
  if(out){Obj*c=allocObj(clockVt,8);if(!c)return E_OUTOFMEMORY;*out=c;}
  return S_OK;}
static LONG WINAPI dmSetClock(Obj*o,const BYTE*guid){(void)o;(void)guid;return S_OK;}
static LONG WINAPI dmActivate(Obj*o,BOOL on){o->active=on?1:0;return S_OK;}
static LONG WINAPI dmDefaultPort(Obj*o,BYTE*guid){
  (void)o;if(!guid)return E_INVALIDARG;memcpy(guid,GUID_SYNTH,16);return S_OK;}
static LONG WINAPI dmSetDSound(Obj*o,void*ds,HWND h){(void)o;(void)ds;(void)h;return S_OK;}
/* ---- segment ---- */
static LONG WINAPI segGetLen(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->segLen;return S_OK;}
static LONG WINAPI segSetLen(Obj*o,DWORD n){o->segLen=n;return S_OK;}
static LONG WINAPI segGetRep(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->segRepeats;return S_OK;}
static LONG WINAPI segSetRep(Obj*o,DWORD n){o->segRepeats=n;return S_OK;}
static LONG WINAPI segGetRes(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->segRes;return S_OK;}
static LONG WINAPI segSetRes(Obj*o,DWORD n){o->segRes=n;return S_OK;}
static LONG WINAPI segGetTrack(Obj*o,const BYTE*g,DWORD a,DWORD b,void**out){
  (void)o;(void)g;(void)a;(void)b;if(out)*out=NULL;return E_NOTIMPL;}
static LONG WINAPI segGetTrackGroup(Obj*o,void*t,DWORD*n){(void)o;(void)t;if(n)*n=0;return E_NOTIMPL;}
static LONG WINAPI segInsertTrack(Obj*o,void*t,DWORD g){(void)o;(void)t;(void)g;return S_OK;}
static LONG WINAPI segRemoveTrack(Obj*o,void*t){(void)o;(void)t;return S_OK;}
static LONG WINAPI segInitPlay(Obj*o,void*p,void*s,DWORD f){(void)o;(void)p;(void)s;(void)f;return S_OK;}
static LONG WINAPI segGetGraph(Obj*o,void**out){if(!out)return E_INVALIDARG;*out=o->graph;
  if(*out)((Obj*)*out)->ref++;return *out?S_OK:S_FALSE;}
static LONG WINAPI segSetGraph(Obj*o,void*g){o->graph=g;return S_OK;}
static LONG WINAPI segNotifyType(Obj*o,const BYTE*g){(void)o;(void)g;return S_OK;}
static LONG WINAPI segGetParam(Obj*o,const BYTE*g,DWORD a,DWORD b,DWORD c,DWORD*d,void*e){
  (void)o;(void)g;(void)a;(void)b;(void)c;(void)d;(void)e;return E_NOTIMPL;}
static LONG WINAPI segSetParam(Obj*o,const BYTE*g,DWORD a,DWORD b,DWORD c,void*d){
  (void)o;(void)g;(void)a;(void)b;(void)c;(void)d;return E_NOTIMPL;}
static LONG WINAPI segClone(Obj*o,DWORD a,DWORD b,void**out){
  (void)a;(void)b;if(!out)return E_INVALIDARG;
  Obj*s=allocObj(segVt,6);if(!s)return E_OUTOFMEMORY;
  s->segLen=o->segLen;s->segRepeats=o->segRepeats;s->segRes=o->segRes;
  *out=s;return S_OK;}
static LONG WINAPI segSetStart(Obj*o,DWORD n){o->segStart=n;return S_OK;}
static LONG WINAPI segGetStart(Obj*o,DWORD*n){if(!n)return E_INVALIDARG;*n=o->segStart;return S_OK;}
static LONG WINAPI segSetLoop(Obj*o,DWORD a,DWORD b){o->segLoopS=a;o->segLoopE=b;return S_OK;}
static LONG WINAPI segGetLoop(Obj*o,DWORD*a,DWORD*b){
  if(a)*a=o->segLoopS;if(b)*b=o->segLoopE;return S_OK;}
static LONG WINAPI segSetPCh(Obj*o,DWORD n,DWORD*arr){(void)o;(void)n;(void)arr;return S_OK;}
/* ---- audiopath ---- */
static LONG WINAPI apGetObj(Obj*o,DWORD a,DWORD b,DWORD c,const BYTE*g,DWORD d,const BYTE*iid,void**out){
  (void)o;(void)a;(void)b;(void)c;(void)g;(void)d;(void)iid;if(out)*out=NULL;return E_NOINTERFACE;}
static LONG WINAPI apActivate(Obj*o,BOOL on){o->active=on?1:0;return S_OK;}
static LONG WINAPI apSetVolume(Obj*o,LONG vol,DWORD dur){(void)dur;o->pathVolume=vol;return S_OK;}
static LONG WINAPI apConvert(Obj*o,DWORD in,DWORD*out){(void)o;if(!out)return E_INVALIDARG;*out=in;return S_OK;}
/* ---- performance ---- */
static DWORD msToMt(DWORD ms){return (ms/125)*192+(ms%125)*192/125;}
static DWORD rtToMs(LONGLONG rt){ /* 100ns units -> ms, 32-bit ops only (no __divdi3) */
  unsigned long long v=(unsigned long long)rt;DWORD rem=0,q=0;int i;
  for(i=3;i>=0;i--){DWORD cur=(rem<<16)|((DWORD)(v>>(i*16))&0xffff);
    DWORD d=cur/10000;rem=cur%10000;q=(q<<16)|d;}return q;}
static DWORD perfMusicTime(Obj*o){
  DWORD ms=GetTickCount()-o->startTick;
  return msToMt(ms);} /* 120bpm, PPQ 768 */
static LONG WINAPI perfInit(Obj*o,void**dm,HWND h){
  (void)h;if(dm){Obj*d=allocObj(dmVt,1);if(!d)return E_OUTOFMEMORY;*dm=d;}
  o->startTick=GetTickCount();return S_OK;}
static LONG WINAPI perfPlaySegment(Obj*o,void*seg,DWORD flags,LONGLONG start,void**state){
  (void)flags;(void)start;if(!seg)return E_INVALIDARG;
  o->playing=seg;o->playCount++;if(state)*state=NULL;return S_OK;}
static LONG WINAPI perfStop(Obj*o,void*seg,void*state,LONGLONG t,DWORD flags){
  (void)state;(void)t;(void)flags;
  if(!seg||seg==o->playing)o->playing=NULL;return S_OK;}
static LONG WINAPI perfGetSegState(Obj*o,void**out){if(!out)return E_INVALIDARG;*out=NULL;return S_FALSE;}
static LONG WINAPI perfSetPrepare(Obj*o,DWORD ms){o->prepareMs=ms;return S_OK;}
static LONG WINAPI perfGetPrepare(Obj*o,DWORD*ms){if(!ms)return E_INVALIDARG;*ms=o->prepareMs;return S_OK;}
static LONG WINAPI perfSetBumper(Obj*o,DWORD ms){o->bumperMs=ms;return S_OK;}
static LONG WINAPI perfGetBumper(Obj*o,DWORD*ms){if(!ms)return E_INVALIDARG;*ms=o->bumperMs;return S_OK;}
static LONG WINAPI perfSendPMsg(Obj*o,void*msg){
  if(!msg)return E_INVALIDARG;o->pmsgCount++;
  HeapFree(GetProcessHeap(),0,msg);return S_OK;}
static LONG WINAPI perfMusicToRt(Obj*o,DWORD mt,LONGLONG*rt){
  (void)o;if(!rt)return E_INVALIDARG;*rt=(LONGLONG)(mt/12)*78125+(mt%12)*78125/12;return S_OK;}
static LONG WINAPI perfRtToMusic(Obj*o,LONGLONG rt,DWORD*mt){
  (void)o;if(!mt)return E_INVALIDARG;*mt=msToMt(rtToMs(rt));return S_OK;}
static LONG WINAPI perfIsPlaying(Obj*o,void*seg,void*state){
  (void)state;return (o->playing&&(!seg||seg==o->playing))?S_OK:S_FALSE;}
static LONG WINAPI perfGetTime(Obj*o,LONGLONG*rt,DWORD*mt){
  if(rt)*rt=nowRt();if(mt)*mt=perfMusicTime(o);return S_OK;}
static LONG WINAPI perfAllocPMsg(Obj*o,DWORD cb,void**out){
  (void)o;if(!out)return E_INVALIDARG;*out=NULL;
  if(cb<64)cb=64;void*p=HeapAlloc(GetProcessHeap(),8,cb);
  if(!p)return E_OUTOFMEMORY;z(p,cb);*(DWORD*)p=cb;*out=p;return S_OK;}
static LONG WINAPI perfFreePMsg(Obj*o,void*msg){
  (void)o;if(msg)HeapFree(GetProcessHeap(),0,msg);return S_OK;}
static LONG WINAPI perfGetGraph(Obj*o,void**out){if(!out)return E_INVALIDARG;*out=o->graph;
  if(*out)((Obj*)*out)->ref++;return *out?S_OK:S_FALSE;}
static LONG WINAPI perfSetGraph(Obj*o,void*g){o->graph=g;return S_OK;}
static LONG WINAPI perfSetNotify(Obj*o,HANDLE h,LONGLONG t){(void)t;o->notifyHandle=h;return S_OK;}
static LONG WINAPI perfGetNotify(Obj*o,void**out){(void)o;if(!out)return E_INVALIDARG;*out=NULL;return S_FALSE;}
static LONG WINAPI perfNotifyType(Obj*o,const BYTE*g){(void)o;(void)g;return S_OK;}
static LONG WINAPI perfAddPort(Obj*o,void*port){o->port=port;return S_OK;}
static LONG WINAPI perfRemovePort(Obj*o,void*port){if(o->port==port)o->port=NULL;return S_OK;}
static LONG WINAPI perfAssignBlock(Obj*o,DWORD block,void*port,DWORD group){
  (void)block;(void)group;o->port=port;return S_OK;}
static LONG WINAPI perfAssign(Obj*o,DWORD pch,void*port,DWORD group,DWORD mch){
  (void)pch;(void)group;(void)mch;o->port=port;return S_OK;}
static LONG WINAPI perfPChInfo(Obj*o,DWORD pch,void**port,DWORD*group,DWORD*mch){
  if(port){*port=o->port;if(*port)((Obj*)*port)->ref++;}
  if(group)*group=1;if(mch)*mch=pch&15;return S_OK;}
static LONG WINAPI perfDownload(Obj*o,void*a,DWORD b,void**c,void*d,DWORD e,void**f){
  (void)o;(void)a;(void)b;(void)d;(void)e;if(c)*c=NULL;if(f)*f=NULL;return E_NOTIMPL;}
static LONG WINAPI perfInvalidate(Obj*o,LONGLONG t,DWORD f){(void)o;(void)t;(void)f;return S_OK;}
static LONG WINAPI perfGetParam(Obj*o,const BYTE*g,DWORD a,DWORD b,DWORD c,DWORD*d,void*e){
  (void)o;(void)g;(void)a;(void)b;(void)c;(void)d;(void)e;return E_NOTIMPL;}
static LONG WINAPI perfSetParam(Obj*o,const BYTE*g,DWORD a,DWORD b,DWORD c,void*d){
  (void)o;(void)g;(void)a;(void)b;(void)c;(void)d;return E_NOTIMPL;}
static LONG WINAPI perfGetGlobal(Obj*o,const BYTE*g,void*data,DWORD size){
  if(!g||!data||size<4)return E_INVALIDARG;
  if(eq16(g,GUID_PERF_VOLUME))*(LONG*)data=o->volume;
  else if(eq16(g,GUID_PERF_TEMPO))*(DWORD*)data=o->tempoBits;
  else return E_FAIL;
  return S_OK;}
static LONG WINAPI perfSetGlobal(Obj*o,const BYTE*g,void*data,DWORD size){
  if(!g||!data||size<4)return E_INVALIDARG;
  if(eq16(g,GUID_PERF_VOLUME))o->volume=*(LONG*)data;
  else if(eq16(g,GUID_PERF_TEMPO))o->tempoBits=*(DWORD*)data;
  else return E_FAIL;
  return S_OK;}
static LONG WINAPI perfLatency(Obj*o,LONGLONG*rt){(void)o;if(!rt)return E_INVALIDARG;*rt=nowRt()+500000;return S_OK;}
static LONG WINAPI perfQueue(Obj*o,LONGLONG*rt){(void)o;if(!rt)return E_INVALIDARG;*rt=nowRt();return S_OK;}
static LONG WINAPI perfAdjust(Obj*o,LONGLONG rt){(void)o;(void)rt;return S_OK;}
static LONG WINAPI perfCloseDown(Obj*o){o->playing=NULL;o->port=NULL;o->defPath=NULL;return S_OK;}
static LONG WINAPI perfResolved(Obj*o,LONGLONG rt,DWORD flags,LONGLONG*out){
  (void)o;(void)flags;if(!out)return E_INVALIDARG;*out=rt;return S_OK;}
static LONG WINAPI perfMidiToMusic(Obj*o,DWORD midi,DWORD*mt){
  (void)o;if(!mt)return E_INVALIDARG;*mt=midi;return S_OK;}
static LONG WINAPI perfMusicToMidi(Obj*o,DWORD mt,DWORD*midi){
  (void)o;if(!midi)return E_INVALIDARG;*midi=mt;return S_OK;}
static LONG WINAPI perfTimeToRhythm(Obj*o,DWORD mt,void*sig,DWORD*measure,BYTE*beat,WORD*grid,SHORT*off){
  (void)o;(void)sig;DWORD per=768*4;
  if(measure)*measure=mt/per;if(beat)*beat=(BYTE)((mt%per)/768);
  if(grid)*grid=(WORD)((mt%768)/192);if(off)*off=0;return S_OK;}
static LONG WINAPI perfRhythmToTime(Obj*o,DWORD measure,BYTE beat,WORD grid,SHORT off,void*sig,DWORD*mt){
  (void)o;(void)sig;(void)off;if(!mt)return E_INVALIDARG;
  *mt=measure*768*4+beat*768+grid*192;return S_OK;}
static LONG WINAPI perfInitAudio(Obj*o,void**dm,void**ds,HWND h,DWORD type,DWORD pch,DWORD flags,void*params){
  (void)ds;(void)h;(void)type;(void)pch;(void)flags;(void)params;
  if(dm){Obj*d=allocObj(dmVt,1);if(!d)return E_OUTOFMEMORY;*dm=d;}
  Obj*p=allocObj(portVt,2);if(p)o->port=p;
  o->startTick=GetTickCount();return S_OK;}
static LONG WINAPI perfPlaySegmentEx(Obj*o,void*seg,const BYTE*id,void*trans,DWORD flags,
    LONGLONG start,void**state,void*from,void*path){
  (void)id;(void)trans;(void)flags;(void)start;(void)from;(void)path;
  if(!seg)return E_INVALIDARG;o->playing=seg;o->playCount++;
  if(state)*state=NULL;return S_OK;}
static LONG WINAPI perfStopEx(Obj*o,void*obj,LONGLONG t,DWORD flags){
  (void)t;(void)flags;if(!obj||obj==o->playing)o->playing=NULL;return S_OK;}
static LONG WINAPI perfClonePMsg(Obj*o,void*msg,void**out){
  (void)o;if(!msg||!out)return E_INVALIDARG;
  DWORD cb=*(DWORD*)msg;if(cb<64||cb>65536)cb=256;
  void*p=HeapAlloc(GetProcessHeap(),8,cb);if(!p)return E_OUTOFMEMORY;
  memcpy(p,msg,cb);*out=p;return S_OK;}
static LONG WINAPI perfCreatePath(Obj*o,void*cfg,BOOL act,void**out){
  (void)cfg;if(!out)return E_INVALIDARG;
  Obj*a=allocObj(apathVt,7);if(!a)return E_OUTOFMEMORY;a->active=act?1:0;*out=a;return S_OK;}
static LONG WINAPI perfCreateStdPath(Obj*o,DWORD type,DWORD pch,BOOL act,void**out){
  (void)type;(void)pch;return perfCreatePath(o,NULL,act,out);}
static LONG WINAPI perfSetDefPath(Obj*o,void*path){o->defPath=path;return S_OK;}
static LONG WINAPI perfGetDefPath(Obj*o,void**out){
  if(!out)return E_INVALIDARG;*out=o->defPath;
  if(*out)((Obj*)*out)->ref++;return *out?S_OK:S_FALSE;}
static LONG WINAPI perfGetParamEx(Obj*o,const BYTE*g,DWORD a,DWORD b,DWORD c,DWORD d,DWORD*e,void*f){
  (void)o;(void)g;(void)a;(void)b;(void)c;(void)d;(void)e;(void)f;return E_NOTIMPL;}
/* ---- loader ---- */
static LONG WINAPI loaderGetObject(Obj*o,BYTE*desc,const BYTE*iid,void**out){
  (void)desc;if(!out)return E_INVALIDARG;*out=NULL;
  if(iid&&!eq16(iid,IID_SEG)&&!eq16(iid,IID_SEG8)&&!eq16(iid,IID_IUnknown))
    return E_NOINTERFACE;
  Obj*s=allocObj(segVt,6);if(!s)return E_OUTOFMEMORY;*out=s;(void)o;return S_OK;}
static LONG WINAPI loaderSetObject(Obj*o,BYTE*desc){(void)o;(void)desc;return S_OK;}
static LONG WINAPI loaderSetSearchDir(Obj*o,const BYTE*cls,const WORD*path,BOOL clear){
  (void)cls;(void)clear;o->searchDirLen=0;
  if(path)while(path[o->searchDirLen]&&o->searchDirLen<512)o->searchDirLen++;
  return S_OK;}
static LONG WINAPI loaderScanDir(Obj*o,const BYTE*cls,const WORD*ext,const WORD*scan){
  (void)o;(void)cls;(void)ext;(void)scan;return S_OK;}
static LONG WINAPI loaderCache(Obj*o,void*obj){(void)o;(void)obj;return S_OK;}
static LONG WINAPI loaderReleaseObj(Obj*o,void*obj){(void)o;(void)obj;return S_OK;}
static LONG WINAPI loaderClearCache(Obj*o,const BYTE*cls){(void)o;(void)cls;return S_OK;}
static LONG WINAPI loaderEnableCache(Obj*o,const BYTE*cls,BOOL on){(void)o;(void)cls;(void)on;return S_OK;}
static LONG WINAPI loaderEnumObject(Obj*o,const BYTE*cls,DWORD idx,BYTE*desc){
  (void)o;(void)cls;(void)idx;(void)desc;return S_FALSE;}
static LONG WINAPI loaderCollect(Obj*o){(void)o;return S_OK;}
static LONG WINAPI loaderReleaseByUnk(Obj*o,void*obj){(void)o;(void)obj;return S_OK;}
static LONG WINAPI loaderLoadFile(Obj*o,const BYTE*cls,const BYTE*iid,const WORD*file,void**out){
  (void)cls;(void)file;return loaderGetObject(o,NULL,iid,out);}
/* ---- factory / exports ---- */
static Obj*createByKind(int kind){
  switch(kind){
    case 1:return allocObj(dmVt,1);
    case 4:return allocObj(perfVt,4);
    case 5:return allocObj(loaderVt,5);
    case 6:return allocObj(segVt,6);
  }
  return NULL;}
static LONG WINAPI factoryCreate(Obj*o,void*outer,const BYTE*iid,void**out){
  (void)outer;if(!out)return E_INVALIDARG;*out=NULL;
  Obj*n=createByKind(o->clsidKind);if(!n)return E_FAIL;
  LONG hr=unkQI(n,iid,out);unkRelease(n);return hr;}
static LONG WINAPI factoryLock(Obj*o,BOOL lock){(void)o;(void)lock;return S_OK;}
static int clsidKindOf(const BYTE*clsid){
  if(eq16(clsid,CLSID_DM))return 1;
  if(eq16(clsid,CLSID_PERF))return 4;
  if(eq16(clsid,CLSID_LOADER))return 5;
  if(eq16(clsid,CLSID_SEG))return 6;
  return 0;}
LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  int k=clsidKindOf(clsid);if(!k)return E_FAIL;
  Obj*f=allocObj(factoryVt,9);if(!f)return E_OUTOFMEMORY;f->clsidKind=k;
  LONG hr=unkQI(f,iid,out);unkRelease(f);return hr;}
LONG WINAPI DirectMusicCreate(const BYTE*guid,void*unk,const BYTE*iid,void**out){
  (void)guid;(void)unk;if(!out)return E_INVALIDARG;*out=NULL;
  Obj*d=allocObj(dmVt,1);if(!d)return E_OUTOFMEMORY;
  LONG hr=unkQI(d,iid?iid:IID_DM,out);unkRelease(d);return hr;}
LONG WINAPI DllCanUnloadNow(void){return S_FALSE;}
LONG WINAPI DllRegisterServer(void){return S_OK;}
LONG WINAPI DllUnregisterServer(void){return S_OK;}
static void initVts(void){
  static int done;if(done)return;done=1;
  dmVt[0]=unkQI;dmVt[1]=unkAddRef;dmVt[2]=unkRelease;
  dmVt[3]=dmEnumPort;dmVt[4]=dmCreateBuffer;dmVt[5]=dmCreatePort;
  dmVt[6]=dmEnumClock;dmVt[7]=dmGetClock;dmVt[8]=dmSetClock;
  dmVt[9]=dmActivate;dmVt[10]=dmDefaultPort;dmVt[11]=dmSetDSound;
  portVt[0]=unkQI;portVt[1]=unkAddRef;portVt[2]=unkRelease;
  portVt[3]=portPlayBuffer;portVt[4]=portSetReadNotify;portVt[5]=portRead;
  portVt[6]=portDownload;portVt[7]=portUnload;portVt[8]=portLatencyClock;
  portVt[9]=portRunningStats;portVt[10]=portCompact;portVt[11]=portGetCaps;
  portVt[12]=portDeviceIo;portVt[13]=portSetGroups;portVt[14]=portGetGroups;
  portVt[15]=portActivate;portVt[16]=portSetPrio;portVt[17]=portGetPrio;
  portVt[18]=portSetDSound;portVt[19]=portGetFormat;
  bufVt[0]=unkQI;bufVt[1]=unkAddRef;bufVt[2]=unkRelease;
  bufVt[3]=bufFlush;bufVt[4]=bufTotalTime;bufVt[5]=bufPackS;bufVt[6]=bufPackU;
  bufVt[7]=bufResetRead;bufVt[8]=bufNextEvent;bufVt[9]=bufRawPtr;
  bufVt[10]=bufGetStart;bufVt[11]=bufGetUsed;bufVt[12]=bufGetMax;
  bufVt[13]=bufGetFormat;bufVt[14]=bufSetStart;bufVt[15]=bufSetUsed;
  perfVt[0]=unkQI;perfVt[1]=unkAddRef;perfVt[2]=unkRelease;
  perfVt[3]=perfInit;perfVt[4]=perfPlaySegment;perfVt[5]=perfStop;
  perfVt[6]=perfGetSegState;perfVt[7]=perfSetPrepare;perfVt[8]=perfGetPrepare;
  perfVt[9]=perfSetBumper;perfVt[10]=perfGetBumper;perfVt[11]=perfSendPMsg;
  perfVt[12]=perfMusicToRt;perfVt[13]=perfRtToMusic;perfVt[14]=perfIsPlaying;
  perfVt[15]=perfGetTime;perfVt[16]=perfAllocPMsg;perfVt[17]=perfFreePMsg;
  perfVt[18]=perfGetGraph;perfVt[19]=perfSetGraph;perfVt[20]=perfSetNotify;
  perfVt[21]=perfGetNotify;perfVt[22]=perfNotifyType;perfVt[23]=perfNotifyType;
  perfVt[24]=perfAddPort;perfVt[25]=perfRemovePort;perfVt[26]=perfAssignBlock;
  perfVt[27]=perfAssign;perfVt[28]=perfPChInfo;perfVt[29]=perfDownload;
  perfVt[30]=perfInvalidate;perfVt[31]=perfGetParam;perfVt[32]=perfSetParam;
  perfVt[33]=perfGetGlobal;perfVt[34]=perfSetGlobal;perfVt[35]=perfLatency;
  perfVt[36]=perfQueue;perfVt[37]=perfAdjust;perfVt[38]=perfCloseDown;
  perfVt[39]=perfResolved;perfVt[40]=perfMidiToMusic;perfVt[41]=perfMusicToMidi;
  perfVt[42]=perfTimeToRhythm;perfVt[43]=perfRhythmToTime;
  perfVt[44]=perfInitAudio;perfVt[45]=perfPlaySegmentEx;perfVt[46]=perfStopEx;
  perfVt[47]=perfClonePMsg;perfVt[48]=perfCreatePath;perfVt[49]=perfCreateStdPath;
  perfVt[50]=perfSetDefPath;perfVt[51]=perfGetDefPath;perfVt[52]=perfGetParamEx;
  loaderVt[0]=unkQI;loaderVt[1]=unkAddRef;loaderVt[2]=unkRelease;
  loaderVt[3]=loaderGetObject;loaderVt[4]=loaderSetObject;
  loaderVt[5]=loaderSetSearchDir;loaderVt[6]=loaderScanDir;
  loaderVt[7]=loaderCache;loaderVt[8]=loaderReleaseObj;loaderVt[9]=loaderClearCache;
  loaderVt[10]=loaderEnableCache;loaderVt[11]=loaderEnumObject;
  loaderVt[12]=loaderCollect;loaderVt[13]=loaderReleaseByUnk;
  loaderVt[14]=loaderLoadFile;
  segVt[0]=unkQI;segVt[1]=unkAddRef;segVt[2]=unkRelease;
  segVt[3]=segGetLen;segVt[4]=segSetLen;segVt[5]=segGetRep;segVt[6]=segSetRep;
  segVt[7]=segGetRes;segVt[8]=segSetRes;segVt[9]=segGetTrack;
  segVt[10]=segGetTrackGroup;segVt[11]=segInsertTrack;segVt[12]=segRemoveTrack;
  segVt[13]=segInitPlay;segVt[14]=segGetGraph;segVt[15]=segSetGraph;
  segVt[16]=segNotifyType;segVt[17]=segNotifyType;segVt[18]=segGetParam;
  segVt[19]=segSetParam;segVt[20]=segClone;segVt[21]=segSetStart;
  segVt[22]=segGetStart;segVt[23]=segSetLoop;segVt[24]=segGetLoop;
  segVt[25]=segSetPCh;
  apathVt[0]=unkQI;apathVt[1]=unkAddRef;apathVt[2]=unkRelease;
  apathVt[3]=apGetObj;apathVt[4]=apActivate;apathVt[5]=apSetVolume;
  apathVt[6]=apConvert;
  clockVt[0]=unkQI;clockVt[1]=unkAddRef;clockVt[2]=unkRelease;
  clockVt[3]=clockGetTime;clockVt[4]=clockAdvise;clockVt[5]=clockAdviseP;
  clockVt[6]=clockUnadvise;
  factoryVt[0]=unkQI;factoryVt[1]=unkAddRef;factoryVt[2]=unkRelease;
  factoryVt[3]=factoryCreate;factoryVt[4]=factoryLock;}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*reserved){
  (void)inst;(void)reserved;if(reason==1)initVts();return 1;}
