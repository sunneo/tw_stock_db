/* dinput8-shim: freestanding PE32 dinput8.dll replacement for Wine-on-wasm.
   Step 1 (2026-12-22): DirectInput8Create (A/W), DllGetClassObject,
   IDirectInput8 vt0-10 (CreateDevice/EnumDevices/GetDeviceStatus/
   RunControlPanel/Initialize/FindDevice/EnumDevicesBySemantics/
   ConfigureDevices), IDirectInputDevice8 vt0-31.
   Devices: system keyboard + system mouse only (the demand found in
   tree: winmm delay-loads dinput8 for joystick probing; no dmusic/
   dplay/dshow references exist). GetDeviceState reads real host state
   through user32 GetAsyncKeyState (DIK->VK table) and GetCursorPos
   deltas + mouse buttons. EnumDevices reports keyboard+mouse.
   Honest gaps: no joystick/gamepad devices, no force feedback,
   GetDeviceData buffered events return 0 items, action mapping and
   semantics enumeration are stubs, keyboard table covers common keys. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned int UINT; typedef void* HANDLE; typedef void* HWND;
typedef unsigned char BYTE; typedef unsigned short WORD;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) short WINAPI GetAsyncKeyState(int);
__declspec(dllimport) BOOL WINAPI GetCursorPos(LONG*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
#define S_OK 0
#define S_FALSE 1
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_FAIL ((LONG)0x80004005)
#define DIERR_NOTFOUND ((LONG)0x80070002)
#define DIERR_NOTACQUIRED ((LONG)0x8007000C)
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
static const BYTE IID_IUnknown[16]={0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
/* IID_IDirectInput8W {BF798030-483A-4DA2-AA99-5D64ED369700} / A BF798031 */
static const BYTE IID_DI8W[16]={0x30,0x80,0x79,0xBF,0x3A,0x48,0xA2,0x4D,0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00};
static const BYTE IID_DI8A[16]={0x31,0x80,0x79,0xBF,0x3A,0x48,0xA2,0x4D,0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00};
/* IID_IDirectInputDevice8W {54D41080-DC15-4833-A4D8-748F73A38179} / A 54D41081 */
static const BYTE IID_DEVW[16]={0x80,0x10,0xD4,0x54,0x15,0xDC,0x33,0x48,0xA4,0xD8,0x74,0x8F,0x73,0xA3,0x81,0x79};
static const BYTE IID_DEVA[16]={0x81,0x10,0xD4,0x54,0x15,0xDC,0x33,0x48,0xA4,0xD8,0x74,0x8F,0x73,0xA3,0x81,0x79};
/* CLSID_DirectInput8 {25E609E4-B259-11CF-BFC7-444553540000} */
static const BYTE CLSID_DI8[16]={0xE4,0x09,0xE6,0x25,0x59,0xB2,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
/* GUID_SysMouse 6F1D2B60 / SysKeyboard 6F1D2B61 / SysKeyboardEm 62 / SysMouseEm 63, rest -D5A0-11CF-BFC7-444553540000 */
static const BYTE GUID_MOUSE[16]={0x60,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
static const BYTE GUID_KBD[16]={0x61,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
static const BYTE GUID_KBDEM[16]={0x62,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
static const BYTE GUID_MOUSEEM[16]={0x63,0x2B,0x1D,0x6F,0xA0,0xD5,0xCF,0x11,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00};
typedef struct Obj{void**vt;LONG ref;int kind;int wide;int devType; /*1 kbd 2 mouse*/
  int acquired;HWND hwnd;DWORD coopFlags;DWORD dataFmtSize;
  BYTE prev[256];DWORD seq;int di1;
  LONG lastX,lastY;int havePos;DWORD eventCount;}Obj;
static void*allocObj(void**vt,int kind,int wide){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj)); if(!o)return NULL;
  z(o,sizeof(Obj)); o->vt=vt; o->ref=1; o->kind=kind; o->wide=wide; return o;}
static LONG WINAPI unkQI(Obj*o,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG; *out=NULL;
#ifdef DI1
  (void)iid; o->ref++; *out=o; return S_OK;
#endif
  if(eq16(iid,IID_IUnknown)||(o->kind==1&&(eq16(iid,IID_DI8W)||eq16(iid,IID_DI8A)))
     ||(o->kind==2&&(eq16(iid,IID_DEVW)||eq16(iid,IID_DEVA)))){
    o->ref++; *out=o; return S_OK;}
  return E_NOINTERFACE;}
static DWORD WINAPI unkAddRef(Obj*o){return ++o->ref;}
static DWORD WINAPI unkRelease(Obj*o){LONG r=--o->ref; if(r<=0)HeapFree(GetProcessHeap(),0,o); return r>0?r:0;}
/* ---- device ---- */
static void*devVt[32];
static LONG WINAPI devCaps(Obj*o,DWORD*caps){
  if(!caps||caps[0]<20)return E_INVALIDARG;
  DWORD sz=caps[0]; z(caps,sz<44?sz:44); caps[0]=sz;
  caps[1]=0x1|0x2; /* DIDC_ATTACHED|DIDC_POLLEDDEVICE */
  caps[2]=o->devType==1?0x13:0x12; /* DI8DEVTYPE_KEYBOARD/MOUSE-ish */
  caps[3]=o->devType==1?256:4; caps[4]=o->devType==1?0:3;
  caps[5]=o->devType==1?0:4; return S_OK;}
static LONG WINAPI devEnumObjects(Obj*o,void*cb,void*ref,DWORD flags){
  (void)o;(void)cb;(void)ref;(void)flags; return S_OK;}
static LONG WINAPI devGetProp(Obj*o,const void*prop,void*out){
  (void)o;(void)prop; if(!out)return E_INVALIDARG; return E_FAIL;}
static LONG WINAPI devSetProp(Obj*o,const void*prop,const void*in){
  (void)o;(void)prop;(void)in; return S_OK;}
static LONG WINAPI devAcquire(Obj*o){o->acquired=1;return S_OK;}
static LONG WINAPI devUnacquire(Obj*o){o->acquired=0;return S_OK;}
/* DIK scan code -> VK for common keys, 0 = unmapped */
static const BYTE dik2vk[256]={
0,0x1B,'1','2','3','4','5','6','7','8','9','0',0xBD,0xBB,0x08,0x09,
'Q','W','E','R','T','Y','U','I','O','P',0xDB,0xDD,0x0D,0xA2,'A','S',
'D','F','G','H','J','K','L',0xBA,0xDE,0xC0,0xA0,0xDC,'Z','X','C','V',
'B','N','M',0xBC,0xBE,0xBF,0xA1,0x6A,0xA4,0x20,0x14,0x70,0x71,0x72,0x73,
0x74,0x75,0x76,0x77,0x78,0x79,0x90,0x91,0x67,0x68,0x69,0x6D,0x64,0x65,
0x66,0x6B,0x61,0x62,0x63,0x60,0x6E,0,0,0,0x7A,0x7B,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0xA3,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0};
/* 延伸鍵（方向鍵、Home 等，掃描碼 0x80 以上）不在上表 */
static int vkOf(int i){
  switch(i){
    case 0x9C:return 0x0D; case 0x9D:return 0xA3; case 0xB5:return 0x6F; case 0xB8:return 0xA5;
    case 0xC5:return 0x13; case 0xC7:return 0x24; case 0xC8:return 0x26; case 0xC9:return 0x21;
    case 0xCB:return 0x25; case 0xCD:return 0x27; case 0xCF:return 0x23; case 0xD0:return 0x28;
    case 0xD1:return 0x22; case 0xD2:return 0x2D; case 0xD3:return 0x2E; case 0xDB:return 0x5B;
    case 0xDC:return 0x5C;
  }
  return dik2vk[i];}
/* 低位元＝上次查詢後按過：畫面很慢的程式也不會漏掉短按 */
/* 逐鍵詢問一輪約 100 次系統呼叫，遊戲每格都做。宿主在固定位址放按鍵變動計數（最高位元組 'K'＝有提供），
 * 沒變就沿用上一輪；變過或看到短按的那一輪之後再問一次（短按位元讀過就清掉），另外每 250 毫秒保底重問。 */
#define KEY_GEN (*(volatile DWORD*)0x00f011c4)
static void kbdRead(BYTE*k){
  static BYTE c[256]; static DWORD gen,tick; static int again=1;
  DWORD v=KEY_GEN,now=GetTickCount(); int i,tap=0;
  if((v>>24)!=0x4B||v!=gen||again||now-tick>=250){
    for(i=0;i<256;i++){int vk=vkOf(i); short s=vk?GetAsyncKeyState(vk):0; c[i]=(s&0x8001)?0x80:0; if((s&1)&&!(s&0x8000))tap=1;}
    again=tap||v!=gen; gen=v; tick=now; }
  for(i=0;i<256;i++)k[i]=c[i];}
static LONG WINAPI devGetState(Obj*o,DWORD size,void*out){
  if(!out||!size)return E_INVALIDARG;
  if(o->devType==1){
    BYTE k[256]; DWORD i,n=size<256?size:256; z(out,size); kbdRead(k);
    for(i=0;i<n;i++)((BYTE*)out)[i]=k[i];
    return S_OK;}
  /* DIMOUSESTATE(16)/STATE2(20): lX,lY,lZ,rgbButtons[4/8] */
  LONG*m=out; z(out,size);
  LONG pos[2]={0,0};
  if(GetCursorPos(pos)){
    if(o->havePos&&size>=8){m[0]=pos[0]-o->lastX;m[1]=pos[1]-o->lastY;}
    o->lastX=pos[0];o->lastY=pos[1];o->havePos=1;}
  if(size>=16){BYTE*b=(BYTE*)out+12;
    if(GetAsyncKeyState(0x01)&0x8000)b[0]=0x80;
    if(GetAsyncKeyState(0x02)&0x8000)b[1]=0x80;
    if(GetAsyncKeyState(0x04)&0x8000)b[2]=0x80;
    if(size>=20){if(GetAsyncKeyState(0x05)&0x8000)b[4]=0x80;
                 if(GetAsyncKeyState(0x06)&0x8000)b[5]=0x80;}}
  return S_OK;}
static LONG WINAPI devGetData(Obj*o,DWORD objSize,void*out,DWORD*count,DWORD flags){
  if(!count)return E_INVALIDARG;
  DWORD cap=*count,n=0; *count=0;
  if(o->devType!=1||objSize<16)return S_OK; /* 滑鼠緩衝事件未供應 */
  BYTE k[256]; int i; kbdRead(k);
  for(i=0;i<256;i++){ if(k[i]==o->prev[i])continue;
    if(n>=cap)break;
    if(out){BYTE*e=(BYTE*)out+n*objSize; z(e,objSize);
      ((DWORD*)e)[0]=i; ((DWORD*)e)[1]=k[i]; ((DWORD*)e)[2]=GetTickCount(); ((DWORD*)e)[3]=++o->seq;}
    n++; if(!(flags&1))o->prev[i]=k[i]; } /* DIGDD_PEEK=1 */
  *count=n; return S_OK;}
static LONG WINAPI devSetFmt(Obj*o,const DWORD*fmt){
  if(!fmt)return E_INVALIDARG; o->dataFmtSize=fmt[0]; return S_OK;}
static LONG WINAPI devSetEvent(Obj*o,HANDLE ev){(void)o;(void)ev;return S_OK;}
static LONG WINAPI devSetCoop(Obj*o,HWND hwnd,DWORD flags){
  o->hwnd=hwnd;o->coopFlags=flags;return S_OK;}
static LONG WINAPI devGetObjInfo(Obj*o,void*out,DWORD obj,DWORD how){
  (void)o;(void)obj;(void)how; if(!out)return E_INVALIDARG; return E_FAIL;}
static void fillName(BYTE*dst,int wide,const char*s){
  int i; for(i=0;s[i]&&i<250;i++){dst[wide?i*2:i]=(BYTE)s[i]; if(wide)dst[i*2+1]=0;}}
static void fillInstance(BYTE*inst,int wide,int devType){
  DWORD sz=wide?1100:580; z(inst,sz); *(DWORD*)inst=sz;
  memcpy(inst+4,devType==1?GUID_KBD:GUID_MOUSE,16);
  memcpy(inst+20,devType==1?GUID_KBD:GUID_MOUSE,16);
  *(DWORD*)(inst+36)=devType==1?0x13:0x12;
  fillName(inst+40,wide,devType==1?"Keyboard":"Mouse");
  fillName(inst+40+(wide?520:260),wide,devType==1?"Keyboard":"Mouse");}
static LONG WINAPI devGetInfo(Obj*o,BYTE*out){
  if(!out)return E_INVALIDARG; fillInstance(out,o->wide,o->devType); return S_OK;}
static LONG WINAPI devRunCP(Obj*o,HWND hwnd,DWORD flags){(void)o;(void)hwnd;(void)flags;return S_OK;}
static LONG WINAPI devInit(Obj*o,HANDLE inst,DWORD ver,const BYTE*guid){
  (void)o;(void)inst;(void)ver;(void)guid;return S_OK;}
static LONG WINAPI devCreateEffect(Obj*o,const BYTE*g,const void*eff,void**out,void*unk){
  (void)o;(void)g;(void)eff;(void)unk; if(out)*out=NULL; return E_FAIL;}
static LONG WINAPI devEnumFx(Obj*o,void*cb,void*ref,DWORD type){
  (void)o;(void)cb;(void)ref;(void)type;return S_OK;}
static LONG WINAPI devGetFxInfo(Obj*o,void*out,const BYTE*g){
  (void)o;(void)g; if(!out)return E_INVALIDARG; return E_FAIL;}
static LONG WINAPI devFFState(Obj*o,DWORD*out){
  (void)o; if(!out)return E_INVALIDARG; *out=0; return S_OK;}
static LONG WINAPI devFFCmd(Obj*o,DWORD cmd){(void)o;(void)cmd;return S_OK;}
static LONG WINAPI devEnumCreated(Obj*o,void*cb,void*ref,DWORD flags){
  (void)o;(void)cb;(void)ref;(void)flags;return S_OK;}
static LONG WINAPI devEscape(Obj*o,void*esc){(void)o;(void)esc;return E_FAIL;}
static LONG WINAPI devPoll(Obj*o){(void)o;return S_OK;}
static LONG WINAPI devSendData(Obj*o,DWORD sz,const void*data,DWORD*count,DWORD flags){
  (void)o;(void)sz;(void)data;(void)flags; if(count)*count=0; return S_OK;}
static LONG WINAPI devEnumFxFile(Obj*o,void*cb,void*ref,const void*file,DWORD flags){
  (void)o;(void)cb;(void)ref;(void)file;(void)flags;return S_OK;}
static LONG WINAPI devWriteFxFile(Obj*o,const void*file,DWORD n,const void*eff,DWORD flags){
  (void)o;(void)file;(void)n;(void)eff;(void)flags;return E_FAIL;}
static LONG WINAPI devBuildMap(Obj*o,void*fmt,const void*user,DWORD flags){
  (void)o;(void)fmt;(void)user;(void)flags;return E_FAIL;}
static LONG WINAPI devSetMap(Obj*o,void*fmt,const void*user,DWORD flags){
  (void)o;(void)fmt;(void)user;(void)flags;return E_FAIL;}
static LONG WINAPI devGetImage(Obj*o,void*out){
  (void)o; if(!out)return E_INVALIDARG; return E_FAIL;}
static void initDevVt(void){
  devVt[0]=(void*)unkQI;devVt[1]=(void*)unkAddRef;devVt[2]=(void*)unkRelease;
  devVt[3]=(void*)devCaps;devVt[4]=(void*)devEnumObjects;devVt[5]=(void*)devGetProp;
  devVt[6]=(void*)devSetProp;devVt[7]=(void*)devAcquire;devVt[8]=(void*)devUnacquire;
  devVt[9]=(void*)devGetState;devVt[10]=(void*)devGetData;devVt[11]=(void*)devSetFmt;
  devVt[12]=(void*)devSetEvent;devVt[13]=(void*)devSetCoop;devVt[14]=(void*)devGetObjInfo;
  devVt[15]=(void*)devGetInfo;devVt[16]=(void*)devRunCP;devVt[17]=(void*)devInit;
  devVt[18]=(void*)devCreateEffect;devVt[19]=(void*)devEnumFx;devVt[20]=(void*)devGetFxInfo;
  devVt[21]=(void*)devFFState;devVt[22]=(void*)devFFCmd;devVt[23]=(void*)devEnumCreated;
  devVt[24]=(void*)devEscape;devVt[25]=(void*)devPoll;devVt[26]=(void*)devSendData;
  devVt[27]=(void*)devEnumFxFile;devVt[28]=(void*)devWriteFxFile;devVt[29]=(void*)devBuildMap;
  devVt[30]=(void*)devSetMap;devVt[31]=(void*)devGetImage;}
/* ---- IDirectInput8 ---- */
static void*diVt[11];
typedef BOOL (WINAPI *EnumCb)(const BYTE*,void*);
static LONG WINAPI diCreateDevice(Obj*o,const BYTE*guid,void**out,void*unk){
  (void)unk; if(!guid||!out)return E_INVALIDARG; *out=NULL;
  int type=0;
  if(eq16(guid,GUID_KBD)||eq16(guid,GUID_KBDEM))type=1;
  else if(eq16(guid,GUID_MOUSE)||eq16(guid,GUID_MOUSEEM))type=2;
  else return DIERR_NOTFOUND;
  initDevVt();
  Obj*d=allocObj(devVt,2,o->wide); if(!d)return E_FAIL;
  d->devType=type; *out=d; return S_OK;}
static LONG WINAPI diEnumDevices(Obj*o,DWORD devClass,EnumCb cb,void*ref,DWORD flags){
  (void)flags; if(!cb)return E_INVALIDARG;
  /* DI8DEVCLASS_ALL=0 DEVICE=1 POINTER=2 KEYBOARD=3 GAMECTRL=4 */
  static BYTE inst[1100];
  if(devClass==0||devClass==3){fillInstance(inst,o->wide,1); if(!cb(inst,ref))return S_OK;}
  if(devClass==0||devClass==2){fillInstance(inst,o->wide,2); if(!cb(inst,ref))return S_OK;}
  return S_OK;}
static LONG WINAPI diGetStatus(Obj*o,const BYTE*guid){
  (void)o; if(!guid)return E_INVALIDARG;
  if(eq16(guid,GUID_KBD)||eq16(guid,GUID_MOUSE)||eq16(guid,GUID_KBDEM)||eq16(guid,GUID_MOUSEEM))
    return S_OK;
  return S_FALSE;}
static LONG WINAPI diRunCP(Obj*o,HWND hwnd,DWORD flags){(void)o;(void)hwnd;(void)flags;return S_OK;}
static LONG WINAPI diInit(Obj*o,HANDLE inst,DWORD ver){(void)o;(void)inst;(void)ver;return S_OK;}
static LONG WINAPI diFindDevice(Obj*o,const BYTE*cls,const void*name,BYTE*outGuid){
  (void)cls;(void)name; if(!outGuid)return E_INVALIDARG;
  memcpy(outGuid,GUID_KBD,16); (void)o; return S_OK;}
static LONG WINAPI diEnumSemantics(Obj*o,const void*user,void*fmt,void*cb,void*ref,DWORD flags){
  (void)o;(void)user;(void)fmt;(void)cb;(void)ref;(void)flags;return S_OK;}
static LONG WINAPI diConfigure(Obj*o,void*cb,void*params,DWORD flags,void*ref){
  (void)o;(void)cb;(void)params;(void)flags;(void)ref;return S_OK;}
static void initDiVt(void){
  diVt[0]=(void*)unkQI;diVt[1]=(void*)unkAddRef;diVt[2]=(void*)unkRelease;
  diVt[3]=(void*)diCreateDevice;diVt[4]=(void*)diEnumDevices;diVt[5]=(void*)diGetStatus;
  diVt[6]=(void*)diRunCP;diVt[7]=(void*)diInit;diVt[8]=(void*)diFindDevice;
  diVt[9]=(void*)diEnumSemantics;diVt[10]=(void*)diConfigure;}
LONG WINAPI DirectInput8Create(HANDLE inst,DWORD ver,const BYTE*riid,void**out,void*unk){
  (void)inst;(void)ver;(void)unk;
  if(!riid||!out)return E_INVALIDARG; *out=NULL;
  int wide;
  if(eq16(riid,IID_DI8W))wide=1;
  else if(eq16(riid,IID_DI8A))wide=0;
  else return E_NOINTERFACE;
  initDiVt();
  Obj*o=allocObj(diVt,1,wide); if(!o)return E_FAIL;
  *out=o; return S_OK;}
#ifdef DI1
/* dinput.dll（DirectX 3–7）：裝置虛擬表與 8 版相同（前段一致），工廠表第 8 格起不同 */
static void*di1Vt[10];
static LONG WINAPI di1FindDevice(Obj*o,const BYTE*cls,const void*name,BYTE*outGuid){return diFindDevice(o,cls,name,outGuid);}
static LONG WINAPI di1CreateDeviceEx(Obj*o,const BYTE*guid,const BYTE*riid,void**out,void*unk){
  (void)riid; return diCreateDevice(o,guid,out,unk);}
static LONG makeDI1(int wide,void**out){
  if(!out)return E_INVALIDARG; *out=NULL; initDiVt();
  int i; for(i=0;i<8;i++)di1Vt[i]=diVt[i];
  di1Vt[8]=(void*)di1FindDevice; di1Vt[9]=(void*)di1CreateDeviceEx;
  Obj*o=allocObj(di1Vt,1,wide); if(!o)return E_FAIL; o->di1=1; *out=o; return S_OK;}
LONG WINAPI DirectInputCreateA(HANDLE inst,DWORD ver,void**out,void*unk){(void)inst;(void)ver;(void)unk;return makeDI1(0,out);}
LONG WINAPI DirectInputCreateW(HANDLE inst,DWORD ver,void**out,void*unk){(void)inst;(void)ver;(void)unk;return makeDI1(1,out);}
LONG WINAPI DirectInputCreateEx(HANDLE inst,DWORD ver,const BYTE*riid,void**out,void*unk){
  (void)inst;(void)ver;(void)unk; return makeDI1(riid&&(riid[0]&1),out);} /* IID 末位奇數＝W */
#endif
LONG WINAPI DllCanUnloadNow(void){return S_FALSE;}
LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*riid,void**out){
  if(!clsid||!riid||!out)return E_INVALIDARG; *out=NULL;
  if(!eq16(clsid,CLSID_DI8))return E_FAIL;
  return DirectInput8Create(NULL,0x800,riid,out,NULL);}
LONG WINAPI DllRegisterServer(void){return S_OK;}
LONG WINAPI DllUnregisterServer(void){return S_OK;}
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void*r){(void)h;(void)reason;(void)r;return 1;}
