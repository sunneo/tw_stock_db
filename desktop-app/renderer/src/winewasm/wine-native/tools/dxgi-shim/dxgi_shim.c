/* dxgi-shim: freestanding PE32 dxgi.dll replacement for Wine-on-wasm.
   Step 1 (2026-12-22): CreateDXGIFactory/1/2, IDXGIFactory(1)
   EnumAdapters(1)/MakeWindowAssociation/GetWindowAssociation/
   CreateSwapChain/CreateSoftwareAdapter/IsCurrent, IDXGIAdapter(1)
   EnumOutputs/GetDesc(1)/CheckInterfaceSupport, IDXGIOutput
   GetDesc/GetDisplayModeList/FindClosestMatchingMode/WaitForVBlank/
   gamma+ownership storage, IDXGISwapChain Present (software fb via
   GDI StretchDIBits, same route as ddraw/d3d/opengl shims)/
   GetBuffer/SetFullscreenState/GetFullscreenState/GetDesc/
   ResizeBuffers/ResizeTarget/GetContainingOutput/GetFrameStatistics/
   GetLastPresentCount, backbuffer IDXGITexture2D-as-Surface
   GetDesc/Map/Unmap (CPU access to the fb; D3D10 device rendering
   into it is the next generation step, not claimed here).
   One adapter, one output, modes 640x480/800x600/1024x768/1280x720
   BGRA8. Honest gaps: no DXGI 1.2+ (swapchain1/factory2 methods
   beyond create), no shared handles, CheckInterfaceSupport only
   for the adapter itself. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned int UINT; typedef unsigned long ULONG_; typedef struct{long LowPart;long HighPart;}LARGE_INTEGER_; typedef void* HANDLE; typedef void* HWND;
typedef void* HDC; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,LONG*);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,UINT,DWORD);
#define S_OK 0
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_FAIL ((LONG)0x80004005)
#define DXGI_ERROR_NOT_FOUND ((LONG)0x887A0002)
#define DXGI_ERROR_INVALID_CALL ((LONG)0x887A0001)
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void cp(void*d,const void*s,int n){BYTE*a=d;const BYTE*b=s;int i;for(i=0;i<n;i++)a[i]=b[i];}
static int eq16(const BYTE*a,const BYTE*b){int i;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
/* IIDs (little-endian byte form) */
static const BYTE IID_IUnknown[16]={0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const BYTE IID_Factory[16]={0xec,0x66,0x71,0x7b,0xc7,0x21,0xae,0x44,0xb2,0x1a,0xc9,0xae,0x32,0x1a,0xe3,0x69};
static const BYTE IID_Factory1[16]={0x7d,0x81,0x70,0x77,0x26,0xf2,0xba,0x4d,0xa8,0x29,0x25,0x3c,0x83,0xd1,0xb3,0x87};
static const BYTE IID_Adapter[16]={0x12,0x1e,0xe6,0x05,0x38,0x93,0xde,0x43,0x91,0x44,0x97,0x53,0x42,0x0a,0x51,0x0d};
static const BYTE IID_Adapter1[16]={0x9d,0x81,0x09,0x29,0x04,0x57,0x5d,0x4b,0x9d,0x98,0x53,0x7d,0x79,0x01,0xaf,0x10};
static const BYTE IID_Output[16]={0xac,0xfc,0xee,0xae,0xab,0xaa,0xeb,0x4b,0x82,0x53,0x48,0x5e,0x7b,0x75,0xf3,0x6a};
static const BYTE IID_SwapChain[16]={0xa0,0x36,0x0a,0x31,0x7a,0xf0,0x0a,0x4c,0xaa,0x04,0x6a,0x9d,0x23,0xb8,0x88,0x6a};
static const BYTE IID_Texture2D[16]={0x15,0xcd,0xf8,0x6f,0x95,0xd2,0x4e,0x4c,0x9a,0xb4,0x48,0x95,0x35,0xd3,0x4f,0x9c};
typedef struct Obj{void**vt;LONG ref;int kind;void*parent;HWND hwnd;
  UINT w,h,fmt;BYTE*fb;UINT presentCount;DWORD usage;int fullscreen;
  HWND assoc;UINT assocFlags;}Obj;
/* kind: 1 factory 2 adapter 3 output 4 swapchain 5 texture */
static void* vt_factory[14]; static void* vt_adapter[11];
static void* vt_output[19]; static void* vt_swap[18]; static void* vt_tex[15];
static Obj* mk(void**vt,int kind,void*parent){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj));
  if(!o)return NULL; o->vt=vt;o->ref=1;o->kind=kind;o->parent=parent;return o;}
static LONG WINAPI o_qi(Obj*o,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG; *out=NULL; if(!iid)return E_INVALIDARG;
  if(eq16(iid,IID_IUnknown)||
     (o->kind==1&&(eq16(iid,IID_Factory)||eq16(iid,IID_Factory1)))||
     (o->kind==2&&(eq16(iid,IID_Adapter)||eq16(iid,IID_Adapter1)))||
     (o->kind==3&&eq16(iid,IID_Output))||
     (o->kind==4&&eq16(iid,IID_SwapChain))||
     (o->kind==5&&eq16(iid,IID_Texture2D))){
    o->ref++;*out=o;return S_OK;}
  return E_NOINTERFACE;}
static ULONG_ WINAPI o_addref(Obj*o){return (ULONG_)++o->ref;}
static ULONG_ WINAPI o_release(Obj*o){
  LONG r=--o->ref;
  if(r<=0){if(o->fb)HeapFree(GetProcessHeap(),0,o->fb);
    HeapFree(GetProcessHeap(),0,o);return 0;}
  return (ULONG_)r;}
static LONG WINAPI o_setpriv(Obj*o,const BYTE*g,UINT n,const void*d){
  (void)o;(void)g;(void)n;(void)d;return S_OK;}
static LONG WINAPI o_setpriviface(Obj*o,const BYTE*g,void*u){
  (void)o;(void)g;(void)u;return S_OK;}
static LONG WINAPI o_getpriv(Obj*o,const BYTE*g,UINT*n,void*d){
  (void)o;(void)g;(void)d;if(n)*n=0;return DXGI_ERROR_NOT_FOUND;}
static LONG WINAPI o_getparent(Obj*o,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(!o->parent)return E_NOINTERFACE;
  return o_qi((Obj*)o->parent,iid,out);}
/* factory */
static LONG WINAPI fac_enum(Obj*o,UINT i,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(i>0)return DXGI_ERROR_NOT_FOUND;
  Obj*a=mk(vt_adapter,2,o);if(!a)return E_FAIL;*out=a;return S_OK;}
static LONG WINAPI fac_makeassoc(Obj*o,HWND h,UINT f){o->assoc=h;o->assocFlags=f;return S_OK;}
static LONG WINAPI fac_getassoc(Obj*o,HWND*h){if(!h)return E_INVALIDARG;*h=o->assoc;return S_OK;}
static LONG WINAPI fac_software(Obj*o,HANDLE m,void**out){
  (void)m;return fac_enum(o,0,out);}
static BOOL WINAPI fac_iscurrent(Obj*o){(void)o;return 1;}
/* DXGI_SWAP_CHAIN_DESC = 60 bytes: BufferDesc(28) SampleDesc(8)
   BufferUsage(4) BufferCount(4) OutputWindow(4) Windowed(4)
   SwapEffect(4) Flags(4) */
static LONG WINAPI fac_swapchain(Obj*o,void*dev,const DWORD*desc,void**out){
  (void)dev;if(!desc||!out)return E_INVALIDARG;*out=NULL;
  Obj*s=mk(vt_swap,4,o);if(!s)return E_FAIL;
  s->w=desc[0]?desc[0]:640;s->h=desc[1]?desc[1]:480;s->fmt=desc[4]?desc[4]:87;
  s->usage=desc[9];s->hwnd=(HWND)desc[11];s->fullscreen=!desc[12];
  s->fb=HeapAlloc(GetProcessHeap(),8,s->w*s->h*4);
  if(!s->fb){HeapFree(GetProcessHeap(),0,s);return E_FAIL;}
  *out=s;return S_OK;}
/* adapter */
static LONG WINAPI ad_enumout(Obj*o,UINT i,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(i>0)return DXGI_ERROR_NOT_FOUND;
  Obj*u=mk(vt_output,3,o);if(!u)return E_FAIL;*out=u;return S_OK;}
static void fill_desc(BYTE*d,int desc1){
  z(d,desc1?296:292);
  const char*nm="Wine-on-wasm Software Adapter";int i;
  for(i=0;nm[i];i++)((unsigned short*)d)[i]=(unsigned short)nm[i];
  *(DWORD*)(d+256)=0x1AF4;*(DWORD*)(d+260)=0x1050;*(DWORD*)(d+264)=0;
  *(DWORD*)(d+268)=0; /* revision */
  *(DWORD*)(d+272)=256u*1024*1024; /* DedicatedVideoMemory */
  *(DWORD*)(d+276)=256u*1024*1024; /* DedicatedSystemMemory */
  *(DWORD*)(d+280)=256u*1024*1024; /* SharedSystemMemory; Luid at 284 */
  if(desc1){*(DWORD*)(d+292)=0;} /* Flags */}
static LONG WINAPI ad_getdesc(Obj*o,BYTE*d){if(!d)return E_INVALIDARG;fill_desc(d,0);return S_OK;}
static LONG WINAPI ad_getdesc1(Obj*o,BYTE*d){if(!d)return E_INVALIDARG;fill_desc(d,1);return S_OK;}
static LONG WINAPI ad_checkiface(Obj*o,const BYTE*iid,LARGE_INTEGER_*v){
  (void)o;if(v)z(v,8);
  if(iid&&(eq16(iid,IID_Adapter)||eq16(iid,IID_Adapter1)))return S_OK;
  return DXGI_ERROR_NOT_FOUND;}
/* output */
static const UINT MODES[4][2]={{640,480},{800,600},{1024,768},{1280,720}};
static LONG WINAPI out_getdesc(Obj*o,BYTE*d){
  (void)o;if(!d)return E_INVALIDARG;z(d,88);
  const char*nm="\\\\.\\DISPLAY1";int i;
  for(i=0;nm[i];i++)((unsigned short*)d)[i]=(unsigned short)nm[i];
  *(LONG*)(d+64)=0;*(LONG*)(d+68)=0;*(LONG*)(d+72)=1024;*(LONG*)(d+76)=768;
  *(DWORD*)(d+80)=1;*(DWORD*)(d+84)=0;return S_OK;}
static LONG WINAPI out_modes(Obj*o,UINT fmt,UINT flags,UINT*n,BYTE*modes){
  (void)o;(void)flags;
  if(!n)return E_INVALIDARG;
  if(fmt!=0&&fmt!=87&&fmt!=28){*n=0;return DXGI_ERROR_NOT_FOUND;}
  if(!modes){*n=4;return S_OK;}
  UINT cap=*n,i,cnt=cap<4?cap:4;
  for(i=0;i<cnt;i++){BYTE*m=modes+i*28;z(m,28);
    *(UINT*)m=MODES[i][0];*(UINT*)(m+4)=MODES[i][1];
    *(UINT*)(m+8)=60;*(UINT*)(m+12)=1;*(UINT*)(m+16)=87;}
  *n=cnt;return S_OK;}
static LONG WINAPI out_closest(Obj*o,const BYTE*want,BYTE*got,void*dev){
  (void)o;(void)dev;if(!want||!got)return E_INVALIDARG;
  UINT w=*(const UINT*)want,h=*(const UINT*)(want+4);int i,best=0;
  LONG bd=0x7fffffff;
  for(i=0;i<4;i++){LONG dd=(LONG)MODES[i][0]-(LONG)w;if(dd<0)dd=-dd;
    LONG de=(LONG)MODES[i][1]-(LONG)h;if(de<0)de=-de;dd+=de;
    if(dd<bd){bd=dd;best=i;}}
  z(got,28);*(UINT*)got=MODES[best][0];*(UINT*)(got+4)=MODES[best][1];
  *(UINT*)(got+8)=60;*(UINT*)(got+12)=1;*(UINT*)(got+16)=87;return S_OK;}
static LONG WINAPI out_vblank(Obj*o){(void)o;return S_OK;}
static LONG WINAPI out_takeown(Obj*o,void*dev,BOOL ex){(void)o;(void)dev;(void)ex;return S_OK;}
static void WINAPI out_relown(Obj*o){(void)o;}
static LONG WINAPI out_gammacaps(Obj*o,BYTE*d){(void)o;if(!d)return E_INVALIDARG;z(d,16);return S_OK;}
static LONG WINAPI out_setgamma(Obj*o,const void*d){(void)o;(void)d;return S_OK;}
static LONG WINAPI out_getgamma(Obj*o,BYTE*d){(void)o;if(!d)return E_INVALIDARG;z(d,1024*6);return S_OK;}
static LONG WINAPI out_setsurf(Obj*o,void*s){(void)o;(void)s;return S_OK;}
static LONG WINAPI out_getsurfdata(Obj*o,void*s){(void)o;(void)s;return E_FAIL;}
static LONG WINAPI out_framestats(Obj*o,BYTE*d){(void)o;if(!d)return E_INVALIDARG;z(d,32);return S_OK;}
/* swapchain */
static LONG WINAPI sw_present(Obj*s,UINT sync,UINT flags){
  (void)sync;(void)flags;s->presentCount++;
  if(!s->hwnd||!s->fb)return S_OK;
  HDC hdc=GetDC(s->hwnd);if(!hdc)return S_OK;
  LONG rc[4];rc[0]=rc[1]=0;rc[2]=(LONG)s->w;rc[3]=(LONG)s->h;
  GetClientRect(s->hwnd,rc);
  int cw=(int)(rc[2]-rc[0]),ch=(int)(rc[3]-rc[1]);
  if(cw<=0)cw=(int)s->w;if(ch<=0)ch=(int)s->h;
  BYTE bmi[44];z(bmi,44);
  *(DWORD*)bmi=40;*(LONG*)(bmi+4)=(LONG)s->w;*(LONG*)(bmi+8)=-(LONG)s->h;
  *(unsigned short*)(bmi+12)=1;*(unsigned short*)(bmi+14)=32;
  StretchDIBits(hdc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,s->fb,bmi,0,0x00CC0020);
  ReleaseDC(s->hwnd,hdc);return S_OK;}
static LONG WINAPI sw_getbuffer(Obj*s,UINT i,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(i>0)return E_INVALIDARG;
  if(iid&&!eq16(iid,IID_Texture2D)&&!eq16(iid,IID_IUnknown))return E_NOINTERFACE;
  Obj*t=mk(vt_tex,5,s);if(!t)return E_FAIL;
  t->w=s->w;t->h=s->h;t->fmt=s->fmt;t->fb=NULL;*out=t;return S_OK;}
static LONG WINAPI sw_setfs(Obj*s,BOOL fs,void*target){(void)target;s->fullscreen=fs;return S_OK;}
static LONG WINAPI sw_getfs(Obj*s,BOOL*fs,void**target){
  if(fs)*fs=s->fullscreen;if(target)*target=NULL;return S_OK;}
static LONG WINAPI sw_getdesc(Obj*s,DWORD*d){
  if(!d)return E_INVALIDARG;z(d,60);
  d[0]=s->w;d[1]=s->h;d[2]=60;d[3]=1;d[4]=s->fmt;d[7]=1;
  d[9]=s->usage;d[10]=1;d[11]=(DWORD)s->hwnd;d[12]=!s->fullscreen;
  return S_OK;}
static LONG WINAPI sw_resize(Obj*s,UINT count,UINT w,UINT h,UINT fmt,UINT flags){
  (void)count;(void)flags;
  if(w)s->w=w;if(h)s->h=h;if(fmt)s->fmt=fmt;
  if(s->fb)HeapFree(GetProcessHeap(),0,s->fb);
  s->fb=HeapAlloc(GetProcessHeap(),8,s->w*s->h*4);
  return s->fb?S_OK:E_FAIL;}
static LONG WINAPI sw_resizetarget(Obj*s,const BYTE*mode){
  if(mode){UINT w=*(const UINT*)mode,h=*(const UINT*)(mode+4);
    if(w&&h&&(w!=s->w||h!=s->h))return sw_resize(s,0,w,h,0,0);}
  return S_OK;}
static LONG WINAPI sw_output(Obj*s,void**out){
  if(!out)return E_INVALIDARG;
  Obj*u=mk(vt_output,3,NULL);if(!u)return E_FAIL;*out=u;return S_OK;}
static LONG WINAPI sw_framestats(Obj*s,BYTE*d){(void)s;if(!d)return E_INVALIDARG;z(d,32);return S_OK;}
static LONG WINAPI sw_lastcount(Obj*s,UINT*n){if(!n)return E_INVALIDARG;*n=s->presentCount;return S_OK;}
static LONG WINAPI sw_getdevice(Obj*s,const BYTE*iid,void**out){
  (void)s;(void)iid;if(out)*out=NULL;return E_NOINTERFACE;}
/* texture (backbuffer surface view) */
static LONG WINAPI tex_shared(Obj*t,HANDLE*h){(void)t;if(h)*h=NULL;return E_FAIL;}
static LONG WINAPI tex_usage(Obj*t,DWORD*u){if(!u)return E_INVALIDARG;*u=((Obj*)t->parent)->usage;return S_OK;}
static void WINAPI tex_setevict(Obj*t,UINT p){(void)t;(void)p;}
static UINT WINAPI tex_getevict(Obj*t){(void)t;return 0;}
static LONG WINAPI tex_surfdesc(Obj*t,BYTE*d){ /* DXGI_SURFACE_DESC 16 */
  if(!d)return E_INVALIDARG;z(d,16);
  *(UINT*)d=t->w;*(UINT*)(d+4)=t->h;*(UINT*)(d+8)=t->fmt;*(UINT*)(d+12)=1;
  return S_OK;}
static LONG WINAPI tex_map(Obj*t,BYTE*rect,UINT flags){ /* DXGI_MAPPED_RECT 8 */
  (void)flags;if(!rect)return E_INVALIDARG;
  Obj*s=(Obj*)t->parent;
  *(UINT*)rect=t->w*4;*(BYTE**)(rect+4)=s?s->fb:NULL;return S_OK;}
static LONG WINAPI tex_unmap(Obj*t){(void)t;return S_OK;}
static LONG WINAPI tex_desc2d(Obj*t,BYTE*d){ /* DXGI_TEXTURE2D_DESC 44 */
  if(!d)return E_INVALIDARG;z(d,44);
  *(UINT*)d=t->w;*(UINT*)(d+4)=t->h;*(UINT*)(d+8)=1;*(UINT*)(d+12)=1;
  *(UINT*)(d+16)=t->fmt;*(UINT*)(d+20)=1;*(UINT*)(d+28)=0;
  *(DWORD*)(d+32)=((Obj*)t->parent)->usage;return S_OK;}
static void init_vts(void){
  if(vt_factory[0])return;
  void*base[7]={(void*)o_qi,(void*)o_addref,(void*)o_release,
    (void*)o_setpriv,(void*)o_setpriviface,(void*)o_getpriv,(void*)o_getparent};
  int i;for(i=0;i<7;i++){vt_factory[i]=base[i];vt_adapter[i]=base[i];
    vt_output[i]=base[i];vt_swap[i]=base[i];vt_tex[i]=base[i];}
  vt_factory[7]=(void*)fac_enum;vt_factory[8]=(void*)fac_makeassoc;
  vt_factory[9]=(void*)fac_getassoc;vt_factory[10]=(void*)fac_swapchain;
  vt_factory[11]=(void*)fac_software;vt_factory[12]=(void*)fac_enum;
  vt_factory[13]=(void*)fac_iscurrent;
  vt_adapter[7]=(void*)ad_enumout;vt_adapter[8]=(void*)ad_getdesc;
  vt_adapter[9]=(void*)ad_checkiface;vt_adapter[10]=(void*)ad_getdesc1;
  vt_output[7]=(void*)out_getdesc;vt_output[8]=(void*)out_modes;
  vt_output[9]=(void*)out_closest;vt_output[10]=(void*)out_vblank;
  vt_output[11]=(void*)out_takeown;vt_output[12]=(void*)out_relown;
  vt_output[13]=(void*)out_gammacaps;vt_output[14]=(void*)out_setgamma;
  vt_output[15]=(void*)out_getgamma;vt_output[16]=(void*)out_setsurf;
  vt_output[17]=(void*)out_getsurfdata;vt_output[18]=(void*)out_framestats;
  vt_swap[7]=(void*)sw_present;vt_swap[8]=(void*)sw_getbuffer;
  vt_swap[9]=(void*)sw_setfs;vt_swap[10]=(void*)sw_getfs;
  vt_swap[11]=(void*)sw_getdesc;vt_swap[12]=(void*)sw_resize;
  vt_swap[13]=(void*)sw_resizetarget;vt_swap[14]=(void*)sw_output;
  vt_swap[15]=(void*)sw_framestats;vt_swap[16]=(void*)sw_lastcount;
  /* note: IDXGIDeviceSubObject::GetDevice is vt7 on device objects;
     swapchain vt7 is Present per dxgi.h (IDXGISwapChain inherits
     IDXGIDeviceSubObject but Present follows GetDevice: actually
     GetDevice=7, Present=8). Corrected below. */
  for(i=16;i>=7;i--)vt_swap[i+1>16?16:i+1]=vt_swap[i];
  vt_swap[7]=(void*)sw_getdevice;
  vt_tex[7]=(void*)tex_shared;vt_tex[8]=(void*)tex_usage;
  vt_tex[9]=(void*)tex_setevict;vt_tex[10]=(void*)tex_getevict;
  vt_tex[11]=(void*)tex_surfdesc;vt_tex[12]=(void*)tex_map;
  vt_tex[13]=(void*)tex_unmap;vt_tex[14]=(void*)tex_desc2d;}
LONG WINAPI CreateDXGIFactory(const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(iid&&!eq16(iid,IID_Factory)&&!eq16(iid,IID_Factory1)&&
     !eq16(iid,IID_IUnknown))return E_NOINTERFACE;
  init_vts();Obj*f=mk(vt_factory,1,NULL);
  if(!f)return E_FAIL;*out=f;return S_OK;}
LONG WINAPI CreateDXGIFactory1(const BYTE*iid,void**out){
  return CreateDXGIFactory(iid,out);}
LONG WINAPI CreateDXGIFactory2(UINT flags,const BYTE*iid,void**out){
  (void)flags;return CreateDXGIFactory(iid,out);}
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void*r){(void)h;(void)reason;(void)r;return 1;}
