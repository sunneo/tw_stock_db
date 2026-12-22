/* dmusic test: DirectMusic acceptance test (DirectMusicCreate, port
 * enumeration/caps, music buffer pack/read, performance + loader +
 * segment playback state, audio path, global params).
 * Vtable slots verified against MinGW dmusicc.h/dmusici.h:
 * IDirectMusic EnumPort=3 CreateMusicBuffer=4 CreatePort=5
 * EnumMasterClock=6 GetMasterClock=7 GetDefaultPort=10;
 * IDirectMusicPort PlayBuffer=3 Read=5 GetLatencyClock=8 GetCaps=11
 * SetNumChannelGroups=13 GetNumChannelGroups=14 Activate=15 GetFormat=19;
 * IDirectMusicBuffer Flush=3 TotalTime=4 PackStructured=5
 * PackUnstructured=6 ResetReadPtr=7 GetNextEvent=8 GetUsedBytes=11
 * GetMaxBytes=12; IDirectMusicPerformance8 InitAudio=44
 * PlaySegmentEx=45 StopEx=46 CreateStandardAudioPath=49
 * SetDefaultAudioPath=50 GetDefaultAudioPath=51 (base: PlaySegment=4
 * Stop=5 IsPlaying=14 GetTime=15 AllocPMsg=16 FreePMsg=17 SendPMsg=11
 * GetGlobalParam=33 SetGlobalParam=34 CloseDown=38);
 * IDirectMusicLoader8 GetObject=3 SetSearchDirectory=5 ScanDirectory=6
 * EnumObject=11 LoadObjectFromFile=14;
 * IDirectMusicSegment GetLength=3 SetLength=4 GetRepeats=5 SetRepeats=6
 * Clone=20 SetLoopPoints=23 GetLoopPoints=24;
 * IDirectMusicAudioPath Activate=4 SetVolume=5 ConvertPChannel=6.
 * Self-contained, dynamic LoadLibrary probe like the other examples. */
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
  out_s("dmusic: "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *what,long hr){
  out_s("dmusic: "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
static int result(void){ out_s("RESULT dmusic pass="); out_i(g_pass);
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
typedef long (WINAPI *FCreate)(const void*,Obj,const void*,Obj*);
typedef long (WINAPI *FGetClass)(const void*,const void*,Obj*);
typedef long (WINAPI *FQI)(Obj,const void*,Obj*);
typedef long (WINAPI *F1)(Obj);
typedef long (WINAPI *FPtr)(Obj,void*);
typedef long (WINAPI *FIdxPtr)(Obj,DWORD,void*);
typedef long (WINAPI *FCreateBuf)(Obj,void*,Obj*,Obj);
typedef long (WINAPI *FCreatePort)(Obj,const void*,void*,Obj*,Obj);
typedef long (WINAPI *FPackS)(Obj,long long,DWORD,DWORD);
typedef long (WINAPI *FPackU)(Obj,long long,DWORD,DWORD,void*);
typedef long (WINAPI *FNextEv)(Obj,void**);
typedef long (WINAPI *FGetQ)(Obj,long long*);
typedef long (WINAPI *FGetTime)(Obj,long long*,DWORD*);
typedef long (WINAPI *FInitAudio)(Obj,Obj*,Obj*,HWND,DWORD,DWORD,DWORD,void*);
typedef long (WINAPI *FPlaySeg)(Obj,Obj,DWORD,long long,Obj*);
typedef long (WINAPI *FStopSeg)(Obj,Obj,Obj,long long,DWORD);
typedef long (WINAPI *FIsPlaying)(Obj,Obj,Obj);
typedef long (WINAPI *FAllocPMsg)(Obj,DWORD,void**);
typedef long (WINAPI *FSendPMsg)(Obj,void*);
typedef long (WINAPI *FGlobal)(Obj,const void*,void*,DWORD);
typedef long (WINAPI *FStdPath)(Obj,DWORD,DWORD,BOOL,Obj*);
typedef long (WINAPI *FGetObj)(Obj,void*,const void*,Obj*);
typedef long (WINAPI *FLoadFile)(Obj,const void*,const void*,const WCHAR*,Obj*);
typedef long (WINAPI *FSetDir)(Obj,const void*,const WCHAR*,BOOL);
typedef long (WINAPI *FScan)(Obj,const void*,const WCHAR*,const WCHAR*);
typedef long (WINAPI *FEnumObj)(Obj,const void*,DWORD,void*);
typedef long (WINAPI *FSetD)(Obj,DWORD);
typedef long (WINAPI *FGetD)(Obj,DWORD*);
typedef long (WINAPI *FClone)(Obj,DWORD,DWORD,Obj*);
typedef long (WINAPI *FSetLoop)(Obj,DWORD,DWORD);
typedef long (WINAPI *FGetLoop)(Obj,DWORD*,DWORD*);
typedef long (WINAPI *FSetVol)(Obj,long,DWORD);
typedef long (WINAPI *FConvert)(Obj,DWORD,DWORD*);
typedef long (WINAPI *FActivate)(Obj,BOOL);
typedef long (WINAPI *FGetFmt)(Obj,void*,DWORD*,DWORD*);
typedef long (WINAPI *FCreateInst)(Obj,Obj,const void*,Obj*);
static int eq16(const unsigned char*a,const unsigned char*b){int i;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
int main(void){
  static const unsigned char iid_dm[16]={0x5A,0x11,0x36,0x65,0x2D,0x7B,0xD2,0x11,0xBA,0x18,0,0,0xF8,0x75,0xAC,0x12};
  static const unsigned char iid_perf8[16]={0x37,0x41,0x9C,0x67,0x2E,0xC6,0x47,0x41,0xB2,0xB4,0x9D,0x56,0x9A,0xCB,0x25,0x4C};
  static const unsigned char iid_loader8[16]={0x8C,0xC0,0xE7,0x19,0x44,0x0A,0x6A,0x4E,0xA1,0x16,0x59,0x5A,0x7C,0xD5,0xDE,0x8C};
  static const unsigned char iid_seg[16]={0xA2,0x29,0x60,0xF9,0x82,0x42,0xD2,0x11,0x87,0x17,0,0x60,0x08,0x93,0xB1,0xBD};
  static const unsigned char iid_factory[16]={1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
  static const unsigned char clsid_perf[16]={0x81,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0,0x60,0x08,0x93,0xB1,0xBD};
  static const unsigned char clsid_loader[16]={0x92,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0,0x60,0x08,0x93,0xB1,0xBD};
  static const unsigned char guid_vol[16]={0xB1,0x28,0xAC,0xD2,0x9B,0xB3,0xD1,0x11,0x87,0x04,0,0x60,0x08,0x93,0xB1,0xBD};
  HMODULE dll; FCreate create; FGetClass getclass;
  Obj dm=0,port=0,buf=0,perf=0,loader=0,seg=0,seg2=0,path=0,clock=0,factory=0,qi=0,defpath=0;
  long hr; DWORD caps[80]; DWORD desc[8]; DWORD used=0,maxb=0,n=0;
  unsigned char *ev=0; long long rt=0,total=0; DWORD mt=0; void *pmsg=0;
  long vol=0; DWORD fmt[8]; DWORD fmtsz=18,fmtmax=0; unsigned char guidbuf[16];
  DWORD t0,ms; int i;
  dll=LoadLibraryA("dmusic.dll");
  report("LoadLibrary dmusic.dll",dll!=0,dll?"":"dll missing");
  if(!dll) return result();
  create=(FCreate)GetProcAddress(dll,"DirectMusicCreate");
  report("DirectMusicCreate export",create!=0,create?"":"export missing");
  if(!create) return result();
  hr=create(0,0,iid_dm,&dm);
  report_hr("DirectMusicCreate",hr);
  if(hr<0||!dm) return result();
  caps[0]=308; hr=((FIdxPtr)vt(dm)[3])(dm,0,caps);
  report("EnumPort 0 caps",hr==0&&caps[9]>=1&&caps[10]>=1,"synth port expected");
  out_s("dmusic: port class="); out_i(caps[6]); out_s(" type="); out_i(caps[7]);
  out_s(" groups="); out_i(caps[9]); out_s(" voices="); out_i(caps[10]); out_s("\n");
  caps[0]=308; hr=((FIdxPtr)vt(dm)[3])(dm,1,caps);
  report("EnumPort 1 S_FALSE",hr==1,"only one synth port");
  hr=((FPtr)vt(dm)[10])(dm,guidbuf);
  report("GetDefaultPort",hr==0&&eq16(guidbuf,(unsigned char*)caps+8),"matches EnumPort guid");
  desc[0]=32;desc[1]=0;desc[2]=0;desc[3]=0;desc[4]=0;desc[5]=0;desc[6]=4096;desc[7]=0;
  hr=((FCreateBuf)vt(dm)[4])(dm,desc,&buf,0);
  report_hr("CreateMusicBuffer 4096",hr);
  if(buf){
    hr=((FPackS)vt(buf)[5])(buf,0,1,0x007F3C90); /* note on ch0 note60 vel127 */
    report_hr("PackStructured note-on",hr);
    hr=((FPackS)vt(buf)[5])(buf,5000000,1,0x00003C80); /* note off +0.5s */
    report_hr("PackStructured note-off",hr);
    { unsigned char sysex[6]={0xF0,0x7E,0x7F,0x09,0x01,0xF7};
      hr=((FPackU)vt(buf)[6])(buf,6000000,1,6,sysex);
      report_hr("PackUnstructured sysex",hr); }
    ((FGetD)vt(buf)[11])(buf,&used); ((FGetD)vt(buf)[12])(buf,&maxb);
    out_s("dmusic: buffer used="); out_i(used); out_s(" max="); out_i(maxb); out_s("\n");
    report("buffer used bytes",used==24+24+28&&maxb==4096,"3 events stored");
    ((FGetQ)vt(buf)[4])(buf,&total);
    report("buffer TotalTime",total==6000000,"last event rt");
    hr=((FNextEv)vt(buf)[8])(buf,(void**)&ev);
    report("GetNextEvent first",hr==0&&ev&&*(DWORD*)ev==4&&*(DWORD*)(ev+20)==0x007F3C90,"note-on roundtrip");
    hr=((FNextEv)vt(buf)[8])(buf,(void**)&ev);
    report("GetNextEvent second",hr==0&&ev&&*(DWORD*)(ev+20)==0x00003C80,"note-off roundtrip");
    hr=((F1)vt(buf)[7])(buf);
    report_hr("ResetReadPtr",hr);
  }
  hr=((FCreatePort)vt(dm)[5])(dm,guidbuf,0,&port,0);
  report_hr("CreatePort synth",hr);
  if(port){
    caps[0]=308; hr=((FPtr)vt(port)[11])(port,caps);
    report("port GetCaps",hr==0&&caps[9]==16,"16 channel groups max");
    hr=((FSetD)vt(port)[13])(port,4);
    ((FGetD)vt(port)[14])(port,&n);
    report("port channel groups set/get",hr==0&&n==4,"");
    hr=((FActivate)vt(port)[15])(port,TRUE);
    report_hr("port Activate",hr);
    if(buf){ hr=((FPtr)vt(port)[3])(port,buf); report_hr("port PlayBuffer",hr); }
    hr=((FPtr)vt(port)[5])(port,buf);
    report("port Read S_FALSE",hr==1,"no input events");
    hr=((FPtr)vt(port)[8])(port,&clock);
    report_hr("port GetLatencyClock",hr);
    if(clock){ hr=((FGetQ)vt(clock)[3])(clock,&rt);
      report("clock GetTime",hr==0&&rt>0,"tick-based reference time"); }
    hr=((FGetFmt)vt(port)[19])(port,fmt,&fmtsz,&fmtmax);
    report("port GetFormat 44100",hr==0&&fmt[1]==44100,"PCM stereo");
  }
  getclass=(FGetClass)GetProcAddress(dll,"DllGetClassObject");
  report("DllGetClassObject export",getclass!=0,"");
  if(getclass){
    hr=getclass(clsid_perf,iid_factory,&factory);
    report_hr("DllGetClassObject Performance factory",hr);
    if(factory){ hr=((FCreateInst)vt(factory)[3])(factory,0,iid_perf8,&perf);
      report_hr("factory CreateInstance Performance8",hr); }
    hr=getclass(clsid_loader,iid_factory,&factory);
    if(factory){ hr=((FCreateInst)vt(factory)[3])(factory,0,iid_loader8,&loader);
      report_hr("factory CreateInstance Loader8",hr); }
  }
  if(perf){
    Obj dm2=0;
    hr=((FInitAudio)vt(perf)[44])(perf,&dm2,0,0,1,16,0,0);
    report_hr("performance InitAudio",hr);
    if(dm2) com_release(dm2);
    hr=((FStdPath)vt(perf)[49])(perf,1,16,TRUE,&path);
    report_hr("CreateStandardAudioPath",hr);
    if(path){
      hr=((FSetVol)vt(path)[5])(path,-1000,0);
      report_hr("audiopath SetVolume",hr);
      n=0; hr=((FConvert)vt(path)[6])(path,5,&n);
      report("audiopath ConvertPChannel",hr==0&&n==5,"identity");
      hr=((FPtr)vt(perf)[50])(perf,path);
      report_hr("SetDefaultAudioPath",hr);
      hr=((FPtr)vt(perf)[51])(perf,&defpath);
      report("GetDefaultAudioPath",hr==0&&defpath==path,"");
    }
    vol=-2000; hr=((FGlobal)vt(perf)[34])(perf,guid_vol,&vol,4);
    vol=0; hr=((FGlobal)vt(perf)[33])(perf,guid_vol,&vol,4);
    report("global master volume roundtrip",hr==0&&vol==-2000,"");
    hr=((FAllocPMsg)vt(perf)[16])(perf,128,&pmsg);
    report_hr("AllocPMsg",hr);
    if(pmsg){ hr=((FSendPMsg)vt(perf)[11])(perf,pmsg);
      report_hr("SendPMsg (takes ownership)",hr); }
  }
  if(loader){
    static const WCHAR dirw[4]={'.',0,0,0};
    hr=((FSetDir)vt(loader)[5])(loader,0,dirw,TRUE);
    report_hr("loader SetSearchDirectory",hr);
    hr=((FScan)vt(loader)[6])(loader,0,0,0);
    report_hr("loader ScanDirectory",hr);
    { DWORD od[4]={0,0,0,0}; hr=((FEnumObj)vt(loader)[11])(loader,0,0,od);
      report("loader EnumObject S_FALSE",hr==1,"no cached objects"); }
    { DWORD od[8]={0,0,0,0,0,0,0,0};
      hr=((FGetObj)vt(loader)[3])(loader,od,iid_seg,&seg);
      report_hr("loader GetObject segment",hr); }
  }
  if(seg){
    hr=((FSetD)vt(seg)[4])(seg,768*4);
    ((FGetD)vt(seg)[3])(seg,&n);
    report("segment length set/get",hr==0&&n==768*4,"one 4/4 bar");
    ((FSetD)vt(seg)[6])(seg,3); ((FGetD)vt(seg)[5])(seg,&n);
    report("segment repeats set/get",n==3,"");
    hr=((FSetLoop)vt(seg)[23])(seg,0,768*4);
    { DWORD a=9,b=9; ((FGetLoop)vt(seg)[24])(seg,&a,&b);
      report("segment loop points",hr==0&&a==0&&b==768*4,""); }
    hr=((FClone)vt(seg)[20])(seg,0,0,&seg2);
    report_hr("segment Clone",hr);
  }
  if(perf&&seg){
    hr=((FPlaySeg)vt(perf)[4])(perf,seg,0,0,0);
    report_hr("performance PlaySegment",hr);
    hr=((FIsPlaying)vt(perf)[14])(perf,seg,0);
    report("IsPlaying after PlaySegment",hr==0,"");
    Sleep(30);
    hr=((FGetTime)vt(perf)[15])(perf,&rt,&mt);
    out_s("dmusic: perf mt="); out_i(mt); out_s("\n");
    report("performance GetTime advances",hr==0&&mt>0,"music time from tick");
    hr=((FStopSeg)vt(perf)[5])(perf,seg,0,0,0);
    report_hr("performance Stop",hr);
    hr=((FIsPlaying)vt(perf)[14])(perf,seg,0);
    report("IsPlaying after Stop S_FALSE",hr==1,"");
    hr=((F1)vt(perf)[38])(perf);
    report_hr("performance CloseDown",hr);
  }
  if(buf&&port){
    t0=GetTickCount();
    for(i=0;i<2000;i++){
      ((F1)vt(buf)[3])(buf);
      ((FPackS)vt(buf)[5])(buf,0,1,0x007F3C90);
      ((FPackS)vt(buf)[5])(buf,1000,1,0x00003C80);
      ((FPtr)vt(port)[3])(port,buf);
    }
    ms=GetTickCount()-t0;
    out_s("PERF dmusic pack+play buffers=2000 ms="); out_i(ms); out_s("\n");
  }
  com_release(seg2); com_release(seg); com_release(defpath); com_release(path);
  com_release(loader); com_release(perf); com_release(factory);
  com_release(clock); com_release(port); com_release(buf); com_release(dm);
  report("release all",1,"no crash on teardown");
  (void)qi;
  return result();
}
