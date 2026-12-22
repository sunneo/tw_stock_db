/* d3d10-shim: freestanding PE32 d3d10.dll replacement for Wine-on-wasm.
   Step 1 (2026-12-22): D3D10CreateDevice / D3D10CreateDeviceAndSwapChain,
   ID3D10Device vt0-97 (slot order verified against the ID3D10Device
   vtable listing: ClearRenderTargetView=35, CreateBuffer=71,
   CreateTexture2D=73, CreateShaderResourceView=75,
   CreateRenderTargetView=76, CreateDepthStencilView=77,
   CreateInputLayout=78, CreateVertexShader=79, CreatePixelShader=82,
   CreateBlendState=83, CreateDepthStencilState=84,
   CreateRasterizerState=85, CreateSamplerState=86, CreateQuery=87,
   CheckFormatSupport=90, GetCreationFlags=94).
   Pipeline state is stored (OM/IA/VS/PS/GS/RS setters+getters),
   ClearRenderTargetView/ClearDepthStencilView fill the software
   framebuffer, CopyResource/CopySubresourceRegion/UpdateSubresource
   copy CPU memory, resources (Buffer/Texture1D/2D/3D) hold CPU data
   with Map/Unmap, views (SRV/RTV/DSV) GetResource/GetDesc, state
   objects GetDesc, shaders/input-layout store bytecode/descs.
   Swapchain is the same software-fb IDXGISwapChain shape as the
   dxgi shim (Present vt8 via GDI StretchDIBits, GetBuffer vt9).
   Draw/DrawIndexed/DrawInstanced rasterize in software with
   shader-passthrough semantics: POSITION is taken as clip space
   (x,y in [-1,1] through the viewport), COLOR (float4 or
   R8G8B8A8_UNORM) is barycentrically interpolated; input layout
   elements (POSITION/COLOR/TEXCOORD semantics, append offsets,
   slots) are parsed. Depth test + stencil run against the bound
   DSV (float depth + byte stencil per pixel, DepthStencilState
   func/write-mask/stencil ops honoured, D3D10 defaults when no
   state is bound); PSSetShaderResources/PSSetSamplers store
   slot 0-7 and TEXCOORD sampling (point/bilinear, wrap/mirror/
   clamp/border address, texel modulated by vertex colour) reads
   the SRV texture level 0. BlendState is applied in plot()
   (BlendEnable[0], Src/Dest factors incl. BLEND_FACTOR and
   SRC_ALPHA_SAT, ADD/SUBTRACT/REV_SUBTRACT/MIN/MAX ops, separate
   alpha factors/op, RenderTargetWriteMask[0] honoured even when
   blending is disabled; no blend bound = opaque write, mask F).
   RasterizerState is applied: FillMode WIREFRAME draws triangle
   edges, CullMode NONE/FRONT/BACK with FrontCounterClockwise
   (screen-space winding; no state bound = D3D10 defaults SOLID/
   BACK/clockwise-front), ScissorEnable gates the scissor rect
   (rect alone no longer clips), DepthBias/SlopeScaledDepthBias/
   DepthBiasClamp adjust the depth fed to the depth test
   (bias = DepthBias*2^-24 + slope*max(|dz/dx|,|dz/dy|)).
   Honest gaps: shader bytecode is
   stored, never executed (no constant-buffer transform), no mip
   level selection (GenerateMips is a no-op), no sRGB conversion,
   an RT rendered in BGRA byte order sampled as R8G8B8A8 swaps
   R/B, no MSAA
   resolve (AlphaToCoverageEnable/sampleMask/MultisampleEnable/
   AntialiasedLineEnable ignored), clip-space w divide (float4
   POSITION, guard-band clamp +-16 NDC, viewport rect clips in
   plot), DepthClipEnable honoured in
   plot() (on: fragments with NDC z outside [0,1] are clipped
   per-pixel, incl. NaN; off: z clamps to [0,1]) and viewport
   MinDepth/MaxDepth map z to depth before bias+depth test, no
   dual-source blending (SRC1_* treated as SRC_*), no stream-out,
   no predication effect, format support
   is a coarse table. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned int UINT; typedef unsigned long ULONG_;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC;
typedef unsigned char BYTE;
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
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static void cp(void*d,const void*s,int n){BYTE*a=d;const BYTE*b=s;int i;for(i=0;i<n;i++)a[i]=b[i];}
static int eq16(const BYTE*a,const BYTE*b){int i;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
static const BYTE IID_IUnknown[16]={0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
/* IID_ID3D10Device {db6f6ddb-ac77-4e88-8253-819df9bbf140} */
static const BYTE IID_Device[16]={0xdb,0x6d,0x6f,0xdb,0x77,0xac,0x88,0x4e,0x82,0x53,0x81,0x9d,0xf9,0xbb,0xf1,0x40};
/* IID_ID3D10Texture2D {9b5afb15-2548-4e77-a65a-4f7fd44d989b} */
static const BYTE IID_Tex2D[16]={0x15,0xfb,0x5a,0x9b,0x48,0x25,0x77,0x4e,0xa6,0x5a,0x4f,0x7f,0xd4,0x4d,0x98,0x9b};
/* IID_IDXGISwapChain {310a36a0-d2e7-4c0a-aa04-6a9d23b8886a} */
static const BYTE IID_Swap[16]={0xa0,0x36,0x0a,0x31,0x7a,0xf0,0x0a,0x4c,0xaa,0x04,0x6a,0x9d,0x23,0xb8,0x88,0x6a};
typedef struct Obj{void**vt;LONG ref;int kind;struct Obj*dev;struct Obj*res;
  HWND hwnd;UINT w,h,fmt;BYTE*fb;UINT fbSize;UINT presentCount;
  DWORD usage,bind,cpuAccess,misc;UINT mipLevels,arraySize,depth;
  BYTE desc[72];UINT descLen;BYTE*blob;UINT blobLen;
  /* device pipeline state */
  struct Obj*rtv[8];struct Obj*dsv;struct Obj*blend;struct Obj*dss;
  struct Obj*rs;struct Obj*il;struct Obj*vs;struct Obj*ps;struct Obj*gs;
  struct Obj*vb[16];UINT vbStride[16],vbOffset[16];struct Obj*ib;
  UINT ibFmt,ibOffset,topology,drawCount;
  float blendFactor[4];UINT sampleMask,stencilRef;
  float vp[6];LONG scissor[4];UINT numVp,numScissor;
  float depthSlope;
  UINT createFlags;
  struct Obj*psSrv[8];struct Obj*psSampler[8];
  float*zb;BYTE*stb;UINT zbW,zbH;}Obj;
/* kind: 1 device 2 swapchain 3 tex2d 4 buffer 5 tex1d 6 tex3d
   7 rtv 8 dsv 9 srv 10 shader 11 state 12 inputlayout 13 query */
static void* vt_dev[98];static void* vt_swap[18];static void* vt_res[13];
static void* vt_view[9];static void* vt_child[8];static void* vt_query[11];
static Obj* mk(void**vt,int kind,Obj*dev){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj));
  if(!o)return NULL;o->vt=vt;o->ref=1;o->kind=kind;o->dev=dev;return o;}
static LONG WINAPI o_qi(Obj*o,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;if(!iid)return E_INVALIDARG;
  if(eq16(iid,IID_IUnknown)||
     (o->kind==1&&eq16(iid,IID_Device))||
     (o->kind==2&&eq16(iid,IID_Swap))||
     (o->kind==3&&eq16(iid,IID_Tex2D))){
    o->ref++;*out=o;return S_OK;}
  return E_NOINTERFACE;}
static ULONG_ WINAPI o_addref(Obj*o){return (ULONG_)++o->ref;}
static ULONG_ WINAPI o_release(Obj*o){
  LONG r=--o->ref;
  if(r<=0){if(o->zb)HeapFree(GetProcessHeap(),0,o->zb);
    if(o->stb)HeapFree(GetProcessHeap(),0,o->stb);
    if(o->fb&&o->kind!=3)HeapFree(GetProcessHeap(),0,o->fb);
    if(o->kind==3&&o->res==NULL&&o->fb)HeapFree(GetProcessHeap(),0,o->fb);
    if(o->blob)HeapFree(GetProcessHeap(),0,o->blob);
    HeapFree(GetProcessHeap(),0,o);return 0;}
  return (ULONG_)r;}
/* ID3D10DeviceChild */
static void WINAPI ch_getdevice(Obj*o,void**out){if(out){*out=o->dev;if(o->dev)o->dev->ref++;}}
static LONG WINAPI ch_getpriv(Obj*o,const BYTE*g,UINT*n,void*d){
  (void)o;(void)g;(void)d;if(n)*n=0;return E_FAIL;}
static LONG WINAPI ch_setpriv(Obj*o,const BYTE*g,UINT n,const void*d){
  (void)o;(void)g;(void)n;(void)d;return S_OK;}
static LONG WINAPI ch_setpriviface(Obj*o,const BYTE*g,void*u){
  (void)o;(void)g;(void)u;return S_OK;}
/* resource */
static void WINAPI res_gettype(Obj*o,UINT*t){if(t)*t=o->kind==4?1:o->kind==5?2:o->kind==3?3:4;}
static void WINAPI res_setevict(Obj*o,UINT p){(void)o;(void)p;}
static UINT WINAPI res_getevict(Obj*o){(void)o;return 0;}
static void WINAPI res_getdesc(Obj*o,BYTE*d){
  if(!d)return;z(d,o->descLen?o->descLen:44);
  if(o->descLen)cp(d,o->desc,o->descLen);
  else{*(UINT*)d=o->w;*(UINT*)(d+4)=o->h;*(UINT*)(d+8)=1;*(UINT*)(d+12)=1;
    *(UINT*)(d+16)=o->fmt;*(UINT*)(d+20)=1;*(DWORD*)(d+32)=o->usage;}}
static BYTE* res_data(Obj*o){return o->res?o->res->fb:o->fb;}
static LONG WINAPI res_map(Obj*o,UINT sub,UINT mapType,UINT flags,void*out){
  (void)sub;(void)mapType;(void)flags;
  if(!out)return E_INVALIDARG;
  BYTE*data=res_data(o);if(!data)return E_FAIL;
  if(o->kind==4){*(BYTE**)out=data;return S_OK;}
  /* D3D10_MAPPED_TEXTURE2D {pData, RowPitch} */
  *(BYTE**)out=data;*(UINT*)((BYTE*)out+4)=o->w*4;return S_OK;}
static void WINAPI res_unmap(Obj*o,UINT sub){(void)o;(void)sub;}
/* view */
static void WINAPI view_getres(Obj*o,void**out){
  if(out){*out=o->res;if(o->res)o->res->ref++;}}
static void WINAPI view_getdesc(Obj*o,BYTE*d){
  if(!d)return;z(d,32);if(o->descLen)cp(d,o->desc,o->descLen<32?o->descLen:32);
  else if(o->res)*(UINT*)d=o->res->fmt;}
/* state/shader GetDesc */
static void WINAPI child_getdesc(Obj*o,BYTE*d){
  if(!d)return;z(d,o->descLen?o->descLen:64);
  if(o->descLen)cp(d,o->desc,o->descLen);}
/* query */
static void WINAPI q_getdesc(Obj*o,BYTE*d){child_getdesc(o,d);}
static void WINAPI q_begin(Obj*o){(void)o;}
static void WINAPI q_end(Obj*o){(void)o;}
static LONG WINAPI q_getdata(Obj*o,void*d,UINT n,UINT flags){
  (void)flags;if(d&&n)z(d,n);return S_OK;}
/* swapchain (IDXGISwapChain shape, same as dxgi shim) */
static LONG WINAPI sw_getdevice(Obj*s,const BYTE*iid,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  if(!s->dev)return E_NOINTERFACE;
  return o_qi(s->dev,iid,out);}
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
  if(iid&&!eq16(iid,IID_Tex2D)&&!eq16(iid,IID_IUnknown))return E_NOINTERFACE;
  Obj*t=mk(vt_res,3,s->dev);if(!t)return E_FAIL;
  t->w=s->w;t->h=s->h;t->fmt=s->fmt;t->res=s;t->usage=0x20;
  *out=t;return S_OK;}
static LONG WINAPI sw_setfs(Obj*s,BOOL fs,void*target){(void)target;(void)s;(void)fs;return S_OK;}
static LONG WINAPI sw_getfs(Obj*s,BOOL*fs,void**target){
  (void)s;if(fs)*fs=0;if(target)*target=NULL;return S_OK;}
static LONG WINAPI sw_getdesc(Obj*s,DWORD*d){
  if(!d)return E_INVALIDARG;z(d,60);
  d[0]=s->w;d[1]=s->h;d[2]=60;d[3]=1;d[4]=s->fmt;d[7]=1;
  d[9]=0x20;d[10]=1;d[11]=(DWORD)s->hwnd;d[12]=1;return S_OK;}
static LONG WINAPI sw_resize(Obj*s,UINT count,UINT w,UINT h,UINT fmt,UINT flags){
  (void)count;(void)flags;
  if(w)s->w=w;if(h)s->h=h;if(fmt)s->fmt=fmt;
  if(s->fb)HeapFree(GetProcessHeap(),0,s->fb);
  s->fbSize=s->w*s->h*4;
  s->fb=HeapAlloc(GetProcessHeap(),8,s->fbSize);
  return s->fb?S_OK:E_FAIL;}
static LONG WINAPI sw_resizetarget(Obj*s,const BYTE*mode){
  if(mode){UINT w=*(const UINT*)mode,h=*(const UINT*)(mode+4);
    if(w&&h&&(w!=s->w||h!=s->h))return sw_resize(s,0,w,h,0,0);}
  return S_OK;}
static LONG WINAPI sw_output(Obj*s,void**out){(void)s;if(out)*out=NULL;return E_FAIL;}
static LONG WINAPI sw_framestats(Obj*s,BYTE*d){(void)s;if(!d)return E_INVALIDARG;z(d,32);return S_OK;}
static LONG WINAPI sw_lastcount(Obj*s,UINT*n){if(!n)return E_INVALIDARG;*n=s->presentCount;return S_OK;}
static LONG WINAPI sw_setpriv(Obj*o,const BYTE*g,UINT n,const void*d){
  (void)o;(void)g;(void)n;(void)d;return S_OK;}
static LONG WINAPI sw_setpriviface(Obj*o,const BYTE*g,void*u){
  (void)o;(void)g;(void)u;return S_OK;}
static LONG WINAPI sw_getpriv(Obj*o,const BYTE*g,UINT*n,void*d){
  (void)o;(void)g;(void)d;if(n)*n=0;return E_FAIL;}
static LONG WINAPI sw_getparent(Obj*o,const BYTE*iid,void**out){
  (void)o;(void)iid;if(out)*out=NULL;return E_NOINTERFACE;}
/* device: state setters/getters (storage only) */
static void WINAPI d_setcb(Obj*d,UINT s,UINT n,Obj**b){(void)d;(void)s;(void)n;(void)b;}
static void WINAPI d_setsr(Obj*d,UINT s,UINT n,Obj**v){(void)d;(void)s;(void)n;(void)v;}
static void WINAPI d_pssetsr(Obj*d,UINT s,UINT n,Obj**v){
  UINT i;for(i=0;i<n&&s+i<8;i++)d->psSrv[s+i]=v?v[i]:NULL;}
static void WINAPI d_setshader(Obj*d,Obj*sh){(void)d;(void)sh;}
static void WINAPI d_pssetshader(Obj*d,Obj*sh){d->ps=sh;}
static void WINAPI d_vssetshader(Obj*d,Obj*sh){d->vs=sh;}
static void WINAPI d_gssetshader(Obj*d,Obj*sh){d->gs=sh;}
static void WINAPI d_setsamplers(Obj*d,UINT s,UINT n,Obj**v){(void)d;(void)s;(void)n;(void)v;}
static void WINAPI d_pssetsamplers(Obj*d,UINT s,UINT n,Obj**v){
  UINT i;for(i=0;i<n&&s+i<8;i++)d->psSampler[s+i]=v?v[i]:NULL;}

/* ---- software rasterizer (shader passthrough) ---- */
static BYTE c2b(float f){if(f<=0)return 0;if(f>=1)return 255;return (BYTE)(f*255.0f+0.5f);}
typedef struct{float x,y,z,w,u,v;BYTE r,g,b,a;int ok,hasUV,hasColor;}Vert;
static UINT fmt_size(UINT f){
  switch(f){case 2:return 16;case 6:return 12;case 16:return 8;
    case 41:return 4;case 28:return 4;case 10:return 8;default:return 4;}}
static void fetch_vert(Obj*d,UINT idx,Vert*v){
  v->x=0;v->y=0;v->z=0;v->w=1;v->u=0;v->v=0;v->hasUV=0;v->hasColor=0;
  v->r=v->g=v->b=v->a=255;v->ok=0;
  int havePos=0;
  if(d->il&&d->il->blob&&d->il->blobLen){
    UINT runOff[16];UINT i;for(i=0;i<16;i++)runOff[i]=0;
    UINT n=d->il->blobLen;
    for(i=0;i<n;i++){
      const BYTE*e=d->il->blob+i*28;
      const char*sem=*(const char*const*)e;
      UINT fmt=*(const UINT*)(e+8),slot=*(const UINT*)(e+12);
      UINT off=*(const UINT*)(e+16);
      if(off==0xFFFFFFFF)off=runOff[slot<16?slot:0];
      if(slot<16)runOff[slot]=off+fmt_size(fmt);
      if(!sem||slot>=16||!d->vb[slot])continue;
      BYTE*data=res_data(d->vb[slot]);if(!data)continue;
      UINT stride=d->vbStride[slot]?d->vbStride[slot]:fmt_size(fmt);
      const BYTE*src=data+d->vbOffset[slot]+idx*stride+off;
      if(sem[0]=='P'||sem[0]=='p'){
        const float*f=(const float*)src;
        v->x=f[0];v->y=(fmt==41)?0:f[1];
        v->z=(fmt==6||fmt==2)?f[2]:0;v->w=(fmt==2)?f[3]:1;havePos=1;
      }else if(sem[0]=='C'||sem[0]=='c'){
        v->hasColor=1;
        if(fmt==28){v->r=src[0];v->g=src[1];v->b=src[2];v->a=src[3];}
        else{const float*f=(const float*)src;
          v->r=c2b(f[0]);v->g=c2b(f[1]);v->b=c2b(f[2]);
          v->a=(fmt==2)?c2b(f[3]):255;}
      }else if(sem[0]=='T'||sem[0]=='t'){
        const float*f=(const float*)src;
        v->u=f[0];v->v=(fmt==41)?0:f[1];v->hasUV=1;
      }
    }
  }else if(d->vb[0]){
    BYTE*data=res_data(d->vb[0]);if(!data)return;
    UINT stride=d->vbStride[0]?d->vbStride[0]:12;
    const float*f=(const float*)(data+d->vbOffset[0]+idx*stride);
    v->x=f[0];v->y=f[1];v->z=f[2];havePos=1;
    if(stride>=28){v->hasColor=1;
      v->r=c2b(f[3]);v->g=c2b(f[4]);v->b=c2b(f[5]);v->a=c2b(f[6]);}
  }
  if(havePos&&(v->x!=v->x||v->y!=v->y||v->z!=v->z||v->w!=v->w||v->w==0.0f))
    havePos=0;              /* NaN / w=0 vertex: drop primitive */
  if(havePos&&v->w!=1.0f)v->z=v->z/v->w;
  v->ok=havePos;
}
static float clampf(float f,float lo,float hi){
  if(!(f>=lo))return lo; if(f>hi)return hi; return f;}
/* clip-space divide: POSITION float4 w divides x/y (z handled in
   raster via v->z/v->w at fetch-normalize below); result clamped
   to a guard band so huge/NaN coords cannot overflow int casts.
   Viewport rect itself clips in plot(). */
static void to_screen(Obj*d,Obj*rt,Vert*v,float*sx,float*sy){
  float vx=0,vy=0,vw=(float)rt->w,vh=(float)rt->h;
  if(d->numVp&&d->vp[2]>0&&d->vp[3]>0){vx=d->vp[0];vy=d->vp[1];vw=d->vp[2];vh=d->vp[3];}
  float iw=(v->w!=0.0f)?1.0f/v->w:0.0f;
  float nx=clampf(v->x*iw,-16.0f,16.0f),ny=clampf(v->y*iw,-16.0f,16.0f);
  *sx=vx+(nx*0.5f+0.5f)*vw;
  *sy=vy+(0.5f-ny*0.5f)*vh;
}
static int cmp_pass(UINT fn,UINT ref,UINT cur){
  switch(fn){case 1:return 0;case 2:return ref<cur;case 3:return ref==cur;
    case 4:return ref<=cur;case 5:return ref>cur;case 6:return ref!=cur;
    case 7:return ref>=cur;default:return 1;}}
static int cmp_passf(UINT fn,float ref,float cur){
  switch(fn){case 1:return 0;case 2:return ref<cur;case 3:return ref==cur;
    case 4:return ref<=cur;case 5:return ref>cur;case 6:return ref!=cur;
    case 7:return ref>=cur;default:return 1;}}
static BYTE stencil_op(UINT op,BYTE cur,UINT ref){
  switch(op){case 2:return 0;case 3:return (BYTE)ref;
    case 4:return cur==255?255:(BYTE)(cur+1);
    case 5:return cur==0?0:(BYTE)(cur-1);
    case 6:return (BYTE)~cur;
    case 7:return (BYTE)(cur+1);case 8:return (BYTE)(cur-1);
    default:return cur;}}
static Obj* ds_res(Obj*d){
  if(!d->dsv)return NULL;
  Obj*r=d->dsv->res?d->dsv->res:d->dsv;
  if(!r->w||!r->h)return NULL;
  if(!r->zb||r->zbW!=r->w||r->zbH!=r->h){
    if(r->zb)HeapFree(GetProcessHeap(),0,r->zb);
    if(r->stb)HeapFree(GetProcessHeap(),0,r->stb);
    r->zb=HeapAlloc(GetProcessHeap(),8,r->w*r->h*4);
    r->stb=HeapAlloc(GetProcessHeap(),8,r->w*r->h);
    r->zbW=r->w;r->zbH=r->h;
    if(r->zb){UINT i;for(i=0;i<r->w*r->h;i++)r->zb[i]=1.0f;}}
  return (r->zb&&r->stb)?r:NULL;}
/* returns 1 if the pixel may be written (depth/stencil applied) */
static int ds_test(Obj*d,int x,int y,float depth){
  Obj*r=ds_res(d);if(!r)return 1;
  if(x<0||y<0||x>=(int)r->w||y>=(int)r->h)return 1;
  UINT idx=(UINT)y*r->w+(UINT)x;
  const UINT*ds=d->dss?(const UINT*)d->dss->desc:NULL;
  int depthEnable=ds?(int)ds[0]:1;
  UINT writeMask=ds?ds[1]:1;
  UINT depthFunc=ds?ds[2]:2;
  int stencilEnable=ds?(int)ds[3]:0;
  if(stencilEnable){
    BYTE readMask=d->dss->desc[16],writeMaskS=d->dss->desc[17];
    const UINT*ff=(const UINT*)(d->dss->desc+20);
    UINT ref=d->stencilRef;
    BYTE cur=r->stb[idx];
    UINT op;
    if(!cmp_pass(ff[3],ref&readMask,cur&readMask))op=ff[0];
    else if(depthEnable&&!cmp_passf(depthFunc,depth,r->zb[idx]))op=ff[1];
    else op=ff[2];
    BYTE nv=stencil_op(op,cur,ref);
    r->stb[idx]=(BYTE)((cur&~writeMaskS)|(nv&writeMaskS));
    if(op!=ff[2])return 0;
  }else if(depthEnable&&!cmp_passf(depthFunc,depth,r->zb[idx]))return 0;
  if(depthEnable&&writeMask)r->zb[idx]=depth;
  return 1;}
static int addr_coord(float t,UINT n,UINT mode,int*border){
  *border=0;
  if(mode==3){if(t<0)t=0;if(t>1)t=1;}
  else if(mode==4){if(t<0||t>1){*border=1;return 0;}}
  else if(mode==2||mode==5){
    float m=t;while(m<0)m+=2.0f;while(m>=2.0f)m-=2.0f;
    t=m>1.0f?2.0f-m:m;}
  else{t=t-(float)(int)t;if(t<0)t+=1.0f;}
  int i=(int)(t*(float)n);
  if(i<0)i=0;if(i>=(int)n)i=(int)n-1;
  return i;}
static void texel(Obj*tex,int x,int y,BYTE*rgba){
  BYTE*data=res_data(tex);
  const BYTE*px=data+((UINT)y*tex->w+(UINT)x)*4;
  if(tex->fmt==87||tex->fmt==88||tex->fmt==91){
    rgba[0]=px[2];rgba[1]=px[1];rgba[2]=px[0];rgba[3]=px[3];}
  else{rgba[0]=px[0];rgba[1]=px[1];rgba[2]=px[2];rgba[3]=px[3];}}
/* sample PS SRV slot 0; returns 0 when nothing is bound */
static int sample_ps(Obj*d,float u,float v,BYTE*rgba){
  Obj*srv=d->psSrv[0];if(!srv)return 0;
  Obj*tex=srv->res?srv->res:srv;
  if(!tex->w||!tex->h||!res_data(tex))return 0;
  UINT filter=0,addrU=3,addrV=3;
  const float*border=NULL;
  if(d->psSampler[0]&&d->psSampler[0]->descLen>=52){
    const UINT*sd=(const UINT*)d->psSampler[0]->desc;
    filter=sd[0];addrU=sd[1];addrV=sd[2];
    border=(const float*)(d->psSampler[0]->desc+28);}
  if(filter&4){
    float fx=u*(float)tex->w-0.5f,fy=v*(float)tex->h-0.5f;
    int x0=(int)fx,y0=(int)fy;
    if(fx<0&&fx!=(float)x0)x0--;if(fy<0&&fy!=(float)y0)y0--;
    float tx=fx-(float)x0,ty=fy-(float)y0;
    float acc[4];int i;for(i=0;i<4;i++)acc[i]=0;
    int dx,dy;
    for(dy=0;dy<2;dy++)for(dx=0;dx<2;dx++){
      float wgt=(dx?tx:1.0f-tx)*(dy?ty:1.0f-ty);
      float uu=((float)(x0+dx)+0.5f)/(float)tex->w;
      float vv=((float)(y0+dy)+0.5f)/(float)tex->h;
      int b1,b2;
      int xi=addr_coord(uu,tex->w,addrU,&b1);
      int yi=addr_coord(vv,tex->h,addrV,&b2);
      BYTE c[4];
      if(b1||b2){for(i=0;i<4;i++)c[i]=border?c2b(border[i]):0;}
      else texel(tex,xi,yi,c);
      for(i=0;i<4;i++)acc[i]+=wgt*(float)c[i];}
    for(i=0;i<4;i++)rgba[i]=(BYTE)(acc[i]+0.5f);
    return 1;}
  int b1,b2;
  int xi=addr_coord(u,tex->w,addrU,&b1);
  int yi=addr_coord(v,tex->h,addrV,&b2);
  if(b1||b2){int i;for(i=0;i<4;i++)rgba[i]=border?c2b(border[i]):0;return 1;}
  texel(tex,xi,yi,rgba);
  return 1;}
static void shade(Obj*d,float u,float v,int hasUV,int hasColor,
    BYTE r,BYTE g,BYTE b,BYTE a,BYTE*out){
  out[0]=r;out[1]=g;out[2]=b;out[3]=a;
  if(!hasUV)return;
  BYTE t[4];
  if(!sample_ps(d,u,v,t))return;
  if(hasColor){
    out[0]=(BYTE)((UINT)t[0]*r/255);out[1]=(BYTE)((UINT)t[1]*g/255);
    out[2]=(BYTE)((UINT)t[2]*b/255);out[3]=(BYTE)((UINT)t[3]*a/255);}
  else{out[0]=t[0];out[1]=t[1];out[2]=t[2];out[3]=t[3];}}
static float blend_factor(Obj*d,UINT f,int ch,const float*src,
    const float*dst){
  switch(f){
    case 1:return 0;                 /* ZERO */
    case 3:case 16:return src[ch];   /* SRC_COLOR / SRC1_COLOR */
    case 4:case 17:return 1.0f-src[ch];
    case 5:case 18:return src[3];    /* SRC_ALPHA / SRC1_ALPHA */
    case 6:case 19:return 1.0f-src[3];
    case 7:return dst[3];            /* DEST_ALPHA */
    case 8:return 1.0f-dst[3];
    case 9:return dst[ch];           /* DEST_COLOR */
    case 10:return 1.0f-dst[ch];
    case 11:{float m=1.0f-dst[3];   /* SRC_ALPHA_SAT */
      if(ch==3)return 1.0f;return src[3]<m?src[3]:m;}
    case 14:return d->blendFactor[ch];
    case 15:return 1.0f-d->blendFactor[ch];
    default:return 1.0f;}}           /* ONE and unknown */
static float blend_op(UINT op,float sv,float sf,float dv,float df){
  switch(op){
    case 2:return sv*sf-dv*df;       /* SUBTRACT */
    case 3:return dv*df-sv*sf;       /* REV_SUBTRACT */
    case 4:return sv<dv?sv:dv;       /* MIN */
    case 5:return sv>dv?sv:dv;       /* MAX */
    default:return sv*sf+dv*df;}}    /* ADD */
/* D3D10_RASTERIZER_DESC DWORDs: 0 FillMode 1 CullMode
   2 FrontCounterClockwise 3 DepthBias 4 DepthBiasClamp(f)
   5 SlopeScaledDepthBias(f) 6 DepthClipEnable 7 ScissorEnable
   8 MultisampleEnable 9 AntialiasedLineEnable.
   No state bound = D3D10 defaults (SOLID/BACK/clockwise front). */
static const UINT rs_default[10]={3,3,0,0,0,0,1,0,0,0};
static const UINT* rs_desc(Obj*d){
  if(d->rs&&d->rs->descLen>=40)return (const UINT*)d->rs->desc;
  return rs_default;}
static void plot(Obj*d,Obj*rt,BYTE*fb,int x,int y,float depth,
    BYTE r,BYTE g,BYTE b,BYTE a){
  if(x<0||y<0||x>=(int)rt->w||y>=(int)rt->h)return;
  const UINT*rs=rs_desc(d);
  if(d->numVp&&d->vp[2]>0&&d->vp[3]>0){ /* viewport rect clips */
    if(x<(int)d->vp[0]||y<(int)d->vp[1]||
       x>=(int)(d->vp[0]+d->vp[2])||y>=(int)(d->vp[1]+d->vp[3]))return;}
  if(rs[7]&&d->numScissor){          /* ScissorEnable */
    if(x<d->scissor[0]||y<d->scissor[1]||x>=d->scissor[2]||y>=d->scissor[3])return;}
  {float minD=0.0f,maxD=1.0f;       /* depth clip + viewport map */
   if(d->numVp){minD=d->vp[4];maxD=d->vp[5];}
   if(rs[6]){if(!(depth>=0.0f&&depth<=1.0f))return;} /* DepthClipEnable */
   else{if(depth<0.0f)depth=0.0f;else if(depth>1.0f)depth=1.0f;}
   depth=minD+depth*(maxD-minD);}
  if(rs[3]||rs[5]){                  /* DepthBias / slope bias */
    float bias=(float)(LONG)rs[3]*(1.0f/16777216.0f)
      +*(const float*)&rs[5]*d->depthSlope;
    float clampv=*(const float*)&rs[4];
    if(clampv>0&&bias>clampv)bias=clampv;
    if(clampv<0&&bias<clampv)bias=clampv;
    depth+=bias;}
  if(!ds_test(d,x,y,depth))return;
  BYTE*px=fb+((UINT)y*rt->w+(UINT)x)*4;
  /* fb is BGRA; work in RGBA */
  BYTE out[4];out[0]=r;out[1]=g;out[2]=b;out[3]=a;
  UINT wmask=0xF;
  if(d->blend&&d->blend->descLen>=68){
    const UINT*bd=(const UINT*)d->blend->desc;
    wmask=d->blend->desc[60]&0xF;
    if(bd[1]){                       /* BlendEnable[0] */
      float src[4],dst[4];int ch;
      src[0]=r/255.0f;src[1]=g/255.0f;src[2]=b/255.0f;src[3]=a/255.0f;
      dst[0]=px[2]/255.0f;dst[1]=px[1]/255.0f;
      dst[2]=px[0]/255.0f;dst[3]=px[3]/255.0f;
      for(ch=0;ch<4;ch++){
        UINT sf=ch==3?bd[12]:bd[9];  /* SrcBlendAlpha / SrcBlend */
        UINT df=ch==3?bd[13]:bd[10]; /* DestBlendAlpha / DestBlend */
        UINT op=ch==3?bd[14]:bd[11]; /* BlendOpAlpha / BlendOp */
        out[ch]=c2b(blend_op(op,src[ch],
          blend_factor(d,sf,ch,src,dst),dst[ch],
          blend_factor(d,df,ch,src,dst)));}}}
  if(wmask&1)px[2]=out[0];
  if(wmask&2)px[1]=out[1];
  if(wmask&4)px[0]=out[2];
  if(wmask&8)px[3]=out[3];
}
static void raster_line(Obj*d,Obj*rt,BYTE*fb,Vert*a,Vert*b);
static void raster_tri(Obj*d,Obj*rt,BYTE*fb,Vert*a,Vert*b,Vert*c){
  float x0,y0,x1,y1,x2,y2;
  to_screen(d,rt,a,&x0,&y0);to_screen(d,rt,b,&x1,&y1);to_screen(d,rt,c,&x2,&y2);
  float den=(y1-y2)*(x0-x2)+(x2-x1)*(y0-y2);
  if(!(den!=0.0f))return;
  const UINT*rs=rs_desc(d);
  /* screen y is down: positive signed area = clockwise on screen */
  float area2=(x1-x0)*(y2-y0)-(y1-y0)*(x2-x0);
  int front=rs[2]?(area2<0):(area2>0);   /* FrontCounterClockwise */
  if(rs[1]==3&&!front)return;            /* CULL_BACK */
  if(rs[1]==2&&front)return;             /* CULL_FRONT */
  if(rs[0]==2){                          /* FILL_WIREFRAME */
    d->depthSlope=0;
    raster_line(d,rt,fb,a,b);raster_line(d,rt,fb,b,c);
    raster_line(d,rt,fb,c,a);return;}
  {float dzdx=((a->z-c->z)*(y1-y2)+(b->z-c->z)*(y2-y0))/den;
   float dzdy=((a->z-c->z)*(x2-x1)+(b->z-c->z)*(x0-x2))/den;
   float ax=dzdx<0?-dzdx:dzdx,ay=dzdy<0?-dzdy:dzdy;
   d->depthSlope=ax>ay?ax:ay;}
  int minx=(int)(x0<x1?(x0<x2?x0:x2):(x1<x2?x1:x2));
  int maxx=(int)(x0>x1?(x0>x2?x0:x2):(x1>x2?x1:x2))+1;
  int miny=(int)(y0<y1?(y0<y2?y0:y2):(y1<y2?y1:y2));
  int maxy=(int)(y0>y1?(y0>y2?y0:y2):(y1>y2?y1:y2))+1;
  if(minx<0)minx=0;if(miny<0)miny=0;
  if(maxx>(int)rt->w)maxx=(int)rt->w;if(maxy>(int)rt->h)maxy=(int)rt->h;
  int x,y;
  for(y=miny;y<maxy;y++)for(x=minx;x<maxx;x++){
    float px=x+0.5f,py=y+0.5f;
    float w0=((y1-y2)*(px-x2)+(x2-x1)*(py-y2))/den;
    float w1=((y2-y0)*(px-x2)+(x0-x2)*(py-y2))/den;
    float w2=1.0f-w0-w1;
    if(w0<0||w1<0||w2<0)continue;
    /* perspective-correct attributes: weight by 1/w (depth z/w
       stays screen-linear below). w<=0 (behind camera, no true
       clipping yet) falls back to linear weights. */
    float p0=w0,p1=w1,p2=w2;
    if(a->w>0&&b->w>0&&c->w>0){
      float i0=1.0f/a->w,i1=1.0f/b->w,i2=1.0f/c->w;
      float den=w0*i0+w1*i1+w2*i2;
      if(den>0){p0=w0*i0/den;p1=w1*i1/den;p2=w2*i2/den;}}
    BYTE col[4];
    shade(d,p0*a->u+p1*b->u+p2*c->u,p0*a->v+p1*b->v+p2*c->v,
      a->hasUV&&b->hasUV&&c->hasUV,a->hasColor&&b->hasColor&&c->hasColor,
      (BYTE)(p0*a->r+p1*b->r+p2*c->r+0.5f),
      (BYTE)(p0*a->g+p1*b->g+p2*c->g+0.5f),
      (BYTE)(p0*a->b+p1*b->b+p2*c->b+0.5f),
      (BYTE)(p0*a->a+p1*b->a+p2*c->a+0.5f),col);
    plot(d,rt,fb,x,y,w0*a->z+w1*b->z+w2*c->z,col[0],col[1],col[2],col[3]);
  }
}
static void raster_line(Obj*d,Obj*rt,BYTE*fb,Vert*a,Vert*b){
  d->depthSlope=0;
  float x0,y0,x1,y1;to_screen(d,rt,a,&x0,&y0);to_screen(d,rt,b,&x1,&y1);
  float dx=x1-x0,dy=y1-y0;
  float adx=dx<0?-dx:dx,ady=dy<0?-dy:dy;
  int steps=(int)(adx>ady?adx:ady);if(steps<1)steps=1;if(steps>8192)steps=8192;
  int i;for(i=0;i<=steps;i++){
    float t=(float)i/(float)steps;
    float q0=1.0f-t,q1=t;         /* perspective-correct, as tri */
    if(a->w>0&&b->w>0){
      float den=q0/a->w+q1/b->w;
      if(den>0){q0=q0/a->w/den;q1=q1/b->w/den;}}
    BYTE col[4];
    shade(d,q0*a->u+q1*b->u,q0*a->v+q1*b->v,
      a->hasUV&&b->hasUV,a->hasColor&&b->hasColor,
      (BYTE)(q0*a->r+q1*b->r+0.5f),(BYTE)(q0*a->g+q1*b->g+0.5f),
      (BYTE)(q0*a->b+q1*b->b+0.5f),255,col);
    plot(d,rt,fb,(int)(x0+dx*t),(int)(y0+dy*t),(1-t)*a->z+t*b->z,
      col[0],col[1],col[2],col[3]);
  }
}
static UINT read_index(Obj*d,UINT i){
  if(!d->ib)return i;
  BYTE*data=res_data(d->ib);if(!data)return i;
  if(d->ibFmt==57)return *(const unsigned short*)(data+d->ibOffset+i*2);
  return *(const UINT*)(data+d->ibOffset+i*4);
}
static void raster_draw(Obj*d,UINT count,UINT start,int indexed,long base){
  d->drawCount++;d->depthSlope=0;
  if(!count||!d->rtv[0])return;
  Obj*rt=d->rtv[0]->res?d->rtv[0]->res:d->rtv[0];
  BYTE*fb=res_data(rt);if(!fb||!rt->w||!rt->h)return;
  UINT topo=d->topology?d->topology:4;
  UINT i;
  if(topo==1){for(i=0;i<count;i++){Vert v;
      UINT idx=indexed?(UINT)(base+(long)read_index(d,start+i)):start+i;
      fetch_vert(d,idx,&v);if(!v.ok)continue;
      float sx,sy;to_screen(d,rt,&v,&sx,&sy);
      BYTE col[4];
      shade(d,v.u,v.v,v.hasUV,v.hasColor,v.r,v.g,v.b,v.a,col);
      plot(d,rt,fb,(int)sx,(int)sy,v.z,col[0],col[1],col[2],col[3]);}return;}
  if(topo==2||topo==3){
    UINT n=(topo==2)?count/2:(count?count-1:0);
    for(i=0;i<n;i++){Vert a,b;
      UINT ia=(topo==2)?start+i*2:start+i,ib2=ia+1;
      UINT va=indexed?(UINT)(base+(long)read_index(d,ia)):ia;
      UINT vb=indexed?(UINT)(base+(long)read_index(d,ib2)):ib2;
      fetch_vert(d,va,&a);fetch_vert(d,vb,&b);
      if(a.ok&&b.ok)raster_line(d,rt,fb,&a,&b);}return;}
  UINT n=(topo==5)?(count>=3?count-2:0):count/3;
  for(i=0;i<n;i++){Vert a,b,c;
    UINT base3=(topo==5)?start+i:start+i*3;
    UINT va=indexed?(UINT)(base+(long)read_index(d,base3)):base3;
    UINT vb=indexed?(UINT)(base+(long)read_index(d,base3+1)):base3+1;
    UINT vc=indexed?(UINT)(base+(long)read_index(d,base3+2)):base3+2;
    fetch_vert(d,va,&a);fetch_vert(d,vb,&b);fetch_vert(d,vc,&c);
    if(a.ok&&b.ok&&c.ok)raster_tri(d,rt,fb,&a,&b,&c);}
}
static void WINAPI d_draw(Obj*d,UINT n,UINT start){raster_draw(d,n,start,0,0);}
static void WINAPI d_drawidx(Obj*d,UINT n,UINT start,long base){raster_draw(d,n,start,1,base);}
static void WINAPI d_drawinst(Obj*d,UINT n,UINT inst,UINT start,UINT istart){
  (void)istart;if(inst)raster_draw(d,n,start,0,0);else d->drawCount++;}
static void WINAPI d_drawidxinst(Obj*d,UINT n,UINT inst,UINT start,long base,UINT istart){
  (void)istart;if(inst)raster_draw(d,n,start,1,base);else d->drawCount++;}
static void WINAPI d_drawauto(Obj*d){d->drawCount++;}
static void WINAPI d_iasetil(Obj*d,Obj*il){d->il=il;}
static void WINAPI d_iasetvb(Obj*d,UINT s,UINT n,Obj**b,const UINT*stride,const UINT*off){
  UINT i;for(i=0;i<n&&s+i<16;i++){d->vb[s+i]=b?b[i]:NULL;
    d->vbStride[s+i]=stride?stride[i]:0;d->vbOffset[s+i]=off?off[i]:0;}}
static void WINAPI d_iasetib(Obj*d,Obj*b,UINT fmt,UINT off){d->ib=b;d->ibFmt=fmt;d->ibOffset=off;}
static void WINAPI d_iasettop(Obj*d,UINT t){d->topology=t;}
static void WINAPI d_setpred(Obj*d,Obj*p,BOOL v){(void)d;(void)p;(void)v;}
static void WINAPI d_omsetrt(Obj*d,UINT n,Obj**v,Obj*dsv){
  UINT i;for(i=0;i<8;i++)d->rtv[i]=(v&&i<n)?v[i]:NULL;d->dsv=dsv;}
static void WINAPI d_omsetblend(Obj*d,Obj*b,const float*f,UINT mask){
  d->blend=b;if(f)cp(d->blendFactor,f,16);d->sampleMask=mask;}
static void WINAPI d_omsetdss(Obj*d,Obj*s,UINT ref){d->dss=s;d->stencilRef=ref;}
static void WINAPI d_sosettargets(Obj*d,UINT n,Obj**b,const UINT*off){
  (void)d;(void)n;(void)b;(void)off;}
static void WINAPI d_rssetstate(Obj*d,Obj*s){d->rs=s;}
static void WINAPI d_rssetvp(Obj*d,UINT n,const float*vp){
  d->numVp=n;if(vp&&n)cp(d->vp,vp,24);}
static void WINAPI d_rssetscissor(Obj*d,UINT n,const LONG*r){
  d->numScissor=n;if(r&&n)cp(d->scissor,r,16);}
static void WINAPI d_copyregion(Obj*d,Obj*dst,UINT dsub,UINT x,UINT y,UINT zz,
    Obj*src,UINT ssub,const LONG*box){
  (void)d;(void)dsub;(void)ssub;(void)box;
  BYTE*dd=res_data(dst),*ss=res_data(src);if(!dd||!ss)return;
  UINT w=dst->w<src->w?dst->w:src->w,h=dst->h<src->h?dst->h:src->h;
  UINT row;for(row=0;row<h;row++){
    UINT dy=row+y;if(dy>=dst->h)break;
    cp(dd+(dy*dst->w+x)*4,ss+row*src->w*4,w*4);}
  (void)zz;}
static void WINAPI d_copyres(Obj*d,Obj*dst,Obj*src){
  (void)d;BYTE*dd=res_data(dst),*ss=res_data(src);if(!dd||!ss)return;
  UINT n=dst->fbSize<src->fbSize?dst->fbSize:src->fbSize;
  if(!n)n=dst->w*dst->h*4<src->w*src->h*4?dst->w*dst->h*4:src->w*src->h*4;
  cp(dd,ss,n);}
static void WINAPI d_updatesub(Obj*d,Obj*dst,UINT sub,const LONG*box,
    const void*data,UINT pitch,UINT slice){
  (void)d;(void)sub;(void)box;(void)slice;
  BYTE*dd=res_data(dst);if(!dd||!data)return;
  if(dst->kind==4){cp(dd,data,dst->fbSize);return;}
  UINT row;for(row=0;row<dst->h;row++)
    cp(dd+row*dst->w*4,(const BYTE*)data+row*pitch,dst->w*4);}
static BYTE f2b(float f){if(f<=0)return 0;if(f>=1)return 255;return (BYTE)(f*255.0f+0.5f);}
static void WINAPI d_clearrtv(Obj*d,Obj*view,const float*col){
  (void)d;if(!view||!col)return;
  Obj*r=view->res?view->res:view;BYTE*data=res_data(r);if(!data)return;
  UINT w=r->w,h=r->h;if(!w||!h)return;
  BYTE b=f2b(col[2]),g=f2b(col[1]),rr=f2b(col[0]),a=f2b(col[3]);
  UINT i,n=w*h;for(i=0;i<n;i++){data[i*4]=b;data[i*4+1]=g;data[i*4+2]=rr;data[i*4+3]=a;}}
static void WINAPI d_cleardsv(Obj*d,Obj*view,UINT flags,float depth,BYTE stencil){
  (void)d;
  if(!view)return;Obj*r=view->res?view->res:view;
  if(!r->w||!r->h)return;
  Obj*save=d->dsv;d->dsv=view;
  Obj*ds=ds_res(d);d->dsv=save;
  if(!ds)return;
  UINT i,n=r->w*r->h;
  if(flags&1)for(i=0;i<n;i++)ds->zb[i]=depth;
  if(flags&2)for(i=0;i<n;i++)ds->stb[i]=stencil;
  BYTE*data=res_data(r);
  if(data)z(data,n*4);}
static void WINAPI d_genmips(Obj*d,Obj*srv){(void)d;(void)srv;}
static void WINAPI d_resolve(Obj*d,Obj*dst,UINT dsub,Obj*src,UINT ssub,UINT fmt){
  (void)fmt;d_copyres(d,dst,src);(void)dsub;(void)ssub;}
static void WINAPI d_getcb(Obj*d,UINT s,UINT n,Obj**b){
  (void)d;(void)s;UINT i;if(b)for(i=0;i<n;i++)b[i]=NULL;}
static void WINAPI d_getsr(Obj*d,UINT s,UINT n,Obj**v){
  (void)d;(void)s;UINT i;if(v)for(i=0;i<n;i++)v[i]=NULL;}
static void WINAPI d_psgetsr(Obj*d,UINT s,UINT n,Obj**v){
  UINT i;if(v)for(i=0;i<n;i++)v[i]=(s+i<8)?d->psSrv[s+i]:NULL;}
static void WINAPI d_getshader(Obj*d,Obj**out){(void)d;if(out)*out=NULL;}
static void WINAPI d_vsgetshader(Obj*d,Obj**out){if(out)*out=d->vs;}
static void WINAPI d_psgetshader(Obj*d,Obj**out){if(out)*out=d->ps;}
static void WINAPI d_gsgetshader(Obj*d,Obj**out){if(out)*out=d->gs;}
static void WINAPI d_getsamplers(Obj*d,UINT s,UINT n,Obj**v){
  (void)d;(void)s;UINT i;if(v)for(i=0;i<n;i++)v[i]=NULL;}
static void WINAPI d_psgetsamplers(Obj*d,UINT s,UINT n,Obj**v){
  UINT i;if(v)for(i=0;i<n;i++)v[i]=(s+i<8)?d->psSampler[s+i]:NULL;}
static void WINAPI d_iagetil(Obj*d,Obj**out){if(out)*out=d->il;}
static void WINAPI d_iagetvb(Obj*d,UINT s,UINT n,Obj**b,UINT*stride,UINT*off){
  UINT i;for(i=0;i<n;i++){if(b)b[i]=(s+i<16)?d->vb[s+i]:NULL;
    if(stride)stride[i]=(s+i<16)?d->vbStride[s+i]:0;
    if(off)off[i]=(s+i<16)?d->vbOffset[s+i]:0;}}
static void WINAPI d_iagetib(Obj*d,Obj**b,UINT*fmt,UINT*off){
  if(b)*b=d->ib;if(fmt)*fmt=d->ibFmt;if(off)*off=d->ibOffset;}
static void WINAPI d_iagettop(Obj*d,UINT*t){if(t)*t=d->topology;}
static void WINAPI d_getpred(Obj*d,Obj**p,BOOL*v){(void)d;if(p)*p=NULL;if(v)*v=0;}
static void WINAPI d_omgetrt(Obj*d,UINT n,Obj**v,Obj**dsv){
  UINT i;if(v)for(i=0;i<n;i++)v[i]=i<8?d->rtv[i]:NULL;
  if(dsv)*dsv=d->dsv;}
static void WINAPI d_omgetblend(Obj*d,Obj**b,float*f,UINT*mask){
  if(b)*b=d->blend;if(f)cp(f,d->blendFactor,16);if(mask)*mask=d->sampleMask;}
static void WINAPI d_omgetdss(Obj*d,Obj**s,UINT*ref){
  if(s)*s=d->dss;if(ref)*ref=d->stencilRef;}
static void WINAPI d_sogettargets(Obj*d,UINT n,Obj**b,UINT*off){
  (void)d;UINT i;if(b)for(i=0;i<n;i++)b[i]=NULL;if(off)for(i=0;i<n;i++)off[i]=0;}
static void WINAPI d_rsgetstate(Obj*d,Obj**s){if(s)*s=d->rs;}
static void WINAPI d_rsgetvp(Obj*d,UINT*n,float*vp){
  if(n){if(vp&&*n)cp(vp,d->vp,24);*n=d->numVp;}}
static void WINAPI d_rsgetscissor(Obj*d,UINT*n,LONG*r){
  if(n){if(r&&*n)cp(r,d->scissor,16);*n=d->numScissor;}}
static LONG WINAPI d_removed(Obj*d){(void)d;return S_OK;}
static LONG WINAPI d_setexc(Obj*d,UINT m){(void)d;(void)m;return S_OK;}
static UINT WINAPI d_getexc(Obj*d){(void)d;return 0;}
static void WINAPI d_clearstate(Obj*d){
  UINT i;for(i=0;i<8;i++)d->rtv[i]=NULL;d->dsv=NULL;d->vs=d->ps=d->gs=NULL;
  d->il=NULL;d->ib=NULL;for(i=0;i<16;i++)d->vb[i]=NULL;
  for(i=0;i<8;i++){d->psSrv[i]=NULL;d->psSampler[i]=NULL;}
  d->blend=NULL;d->dss=NULL;d->rs=NULL;}
static void WINAPI d_flush(Obj*d){(void)d;}
/* device: creation */
static LONG mk_res(Obj*d,int kind,const DWORD*desc,UINT descLen,
    const void*init,void**out){
  if(!desc||!out)return E_INVALIDARG;*out=NULL;
  Obj*r=mk(vt_res,kind,d);if(!r)return E_FAIL;
  r->descLen=descLen<64?descLen:64;cp(r->desc,desc,r->descLen);
  if(kind==4){r->fbSize=desc[0];r->usage=desc[1];r->bind=desc[2];
    r->cpuAccess=desc[3];r->misc=desc[4];r->w=r->fbSize/4;r->h=1;}
  else if(kind==5){r->w=desc[0];r->h=1;r->mipLevels=desc[1];
    r->arraySize=desc[2];r->fmt=desc[3];r->usage=desc[5];r->bind=desc[6];
    r->fbSize=r->w*4;}
  else if(kind==6){r->w=desc[0];r->h=desc[1];r->depth=desc[2];
    r->mipLevels=desc[3];r->fmt=desc[4];r->usage=desc[6];r->bind=desc[7];
    r->fbSize=r->w*r->h*(r->depth?r->depth:1)*4;}
  else{r->w=desc[0];r->h=desc[1];r->mipLevels=desc[2];r->arraySize=desc[3];
    r->fmt=desc[4];r->usage=desc[7];r->bind=desc[8];r->cpuAccess=desc[9];
    r->misc=desc[10];r->fbSize=r->w*r->h*4;}
  if(!r->fbSize){HeapFree(GetProcessHeap(),0,r);return E_INVALIDARG;}
  r->fb=HeapAlloc(GetProcessHeap(),8,r->fbSize);
  if(!r->fb){HeapFree(GetProcessHeap(),0,r);return E_FAIL;}
  if(init){const void*sys=*(const void*const*)init;
    UINT pitch=((const UINT*)init)[1];
    if(sys){if(kind==4)cp(r->fb,sys,r->fbSize);
      else if(pitch){UINT row;for(row=0;row<r->h;row++)
        cp(r->fb+row*r->w*4,(const BYTE*)sys+row*pitch,r->w*4);}
      else cp(r->fb,sys,r->fbSize);}}
  *out=r;return S_OK;}
static LONG WINAPI d_createbuffer(Obj*d,const DWORD*desc,const void*init,void**out){
  return mk_res(d,4,desc,20,init,out);}
static LONG WINAPI d_createtex1d(Obj*d,const DWORD*desc,const void*init,void**out){
  return mk_res(d,5,desc,40,init,out);}
static LONG WINAPI d_createtex2d(Obj*d,const DWORD*desc,const void*init,void**out){
  return mk_res(d,3,desc,44,init,out);}
static LONG WINAPI d_createtex3d(Obj*d,const DWORD*desc,const void*init,void**out){
  return mk_res(d,6,desc,44,init,out);}
static LONG mk_view(Obj*d,int kind,Obj*res,const BYTE*desc,void**out){
  if(!res||!out)return E_INVALIDARG;*out=NULL;
  Obj*v=mk(vt_view,kind,d);if(!v)return E_FAIL;
  v->res=res;v->w=res->w;v->h=res->h;v->fmt=res->fmt;
  if(desc){v->descLen=32;cp(v->desc,desc,32);}
  *out=v;return S_OK;}
static LONG WINAPI d_createsrv(Obj*d,Obj*r,const BYTE*desc,void**out){
  return mk_view(d,9,r,desc,out);}
static LONG WINAPI d_creatertv(Obj*d,Obj*r,const BYTE*desc,void**out){
  return mk_view(d,7,r,desc,out);}
static LONG WINAPI d_createdsv(Obj*d,Obj*r,const BYTE*desc,void**out){
  return mk_view(d,8,r,desc,out);}
static LONG mk_child(Obj*d,int kind,const BYTE*desc,UINT descLen,void**out){
  if(!out)return E_INVALIDARG;*out=NULL;
  Obj*c=mk(kind==13?vt_query:vt_child,kind,d);if(!c)return E_FAIL;
  if(desc&&descLen){c->descLen=descLen<72?descLen:72;cp(c->desc,desc,c->descLen);}
  *out=c;return S_OK;}
static LONG WINAPI d_createil(Obj*d,const BYTE*elems,UINT n,
    const void*bytecode,UINT bcLen,void**out){
  (void)bytecode;(void)bcLen;
  LONG hr=mk_child(d,12,NULL,0,out);if(hr<0)return hr;
  if(elems&&n){Obj*il=(Obj*)*out;
    il->blob=HeapAlloc(GetProcessHeap(),0,n*28);
    if(il->blob){cp(il->blob,elems,n*28);il->blobLen=n;}}
  return S_OK;}
static LONG mk_shader(Obj*d,const void*bytecode,UINT len,void**out){
  LONG hr=mk_child(d,10,NULL,0,out);if(hr<0)return hr;
  Obj*s=(Obj*)*out;
  if(bytecode&&len){s->blob=HeapAlloc(GetProcessHeap(),0,len);
    if(s->blob){cp(s->blob,bytecode,len);s->blobLen=len;}}
  return S_OK;}
static LONG WINAPI d_createvs(Obj*d,const void*bc,UINT len,void**out){
  return mk_shader(d,bc,len,out);}
static LONG WINAPI d_createps(Obj*d,const void*bc,UINT len,void**out){
  return mk_shader(d,bc,len,out);}
static LONG WINAPI d_creategs(Obj*d,const void*bc,UINT len,void**out){
  return mk_shader(d,bc,len,out);}
static LONG WINAPI d_creategsso(Obj*d,const void*bc,UINT len,
    const BYTE*decl,UINT n,UINT stride,void**out){
  (void)decl;(void)n;(void)stride;return mk_shader(d,bc,len,out);}
static LONG WINAPI d_createblend(Obj*d,const BYTE*desc,void**out){
  return mk_child(d,11,desc,68,out);}
static LONG WINAPI d_createdss(Obj*d,const BYTE*desc,void**out){
  return mk_child(d,11,desc,52,out);}
static LONG WINAPI d_creaters(Obj*d,const BYTE*desc,void**out){
  return mk_child(d,11,desc,40,out);}
static LONG WINAPI d_createsampler(Obj*d,const BYTE*desc,void**out){
  return mk_child(d,11,desc,52,out);}
static LONG WINAPI d_createquery(Obj*d,const BYTE*desc,void**out){
  return mk_child(d,13,desc,8,out);}
static LONG WINAPI d_checkfmt(Obj*d,UINT fmt,UINT*support){
  (void)d;if(!support)return E_INVALIDARG;
  /* coarse: common colour/depth formats claim broad support */
  *support=(fmt>=1&&fmt<=115)?0x1FFFFF:0;
  return *support?S_OK:E_FAIL;}
static LONG WINAPI d_checkmsaa(Obj*d,UINT fmt,UINT samples,UINT*levels){
  (void)d;(void)fmt;if(!levels)return E_INVALIDARG;
  *levels=samples<=1?1:0;return S_OK;}
static void WINAPI d_counterinfo(Obj*d,BYTE*info){(void)d;if(info)z(info,12);}
static LONG WINAPI d_checkcounter(Obj*d,const BYTE*desc,UINT*type,
    UINT*active,void*name,UINT*nameLen,void*units,UINT*unitsLen,
    void*descOut,UINT*descLen){
  (void)d;(void)desc;(void)type;(void)active;(void)name;(void)nameLen;
  (void)units;(void)unitsLen;(void)descOut;(void)descLen;return E_FAIL;}
static UINT WINAPI d_creationflags(Obj*d){return d->createFlags;}
static LONG WINAPI d_openshared(Obj*d,HANDLE h,const BYTE*iid,void**out){
  (void)d;(void)h;(void)iid;if(out)*out=NULL;return E_FAIL;}
static LONG WINAPI d_settextfilter(Obj*d,UINT w,UINT h){(void)d;(void)w;(void)h;return S_OK;}
static void WINAPI d_gettextfilter(Obj*d,UINT*w,UINT*h){
  (void)d;if(w)*w=0;if(h)*h=0;}
static void init_vts(void){
  if(vt_dev[0])return;int i;
  vt_dev[0]=(void*)o_qi;vt_dev[1]=(void*)o_addref;vt_dev[2]=(void*)o_release;
  void*dev[95]={
    (void*)d_setcb,(void*)d_pssetsr,(void*)d_pssetshader,(void*)d_pssetsamplers,
    (void*)d_vssetshader,(void*)d_drawidx,(void*)d_draw,(void*)d_setcb,
    (void*)d_iasetil,(void*)d_iasetvb,(void*)d_iasetib,(void*)d_drawidxinst,
    (void*)d_drawinst,(void*)d_setcb,(void*)d_gssetshader,(void*)d_iasettop,
    (void*)d_setsr,(void*)d_setsamplers,(void*)d_setpred,(void*)d_setsr,
    (void*)d_setsamplers,(void*)d_omsetrt,(void*)d_omsetblend,
    (void*)d_omsetdss,(void*)d_sosettargets,(void*)d_drawauto,
    (void*)d_rssetstate,(void*)d_rssetvp,(void*)d_rssetscissor,
    (void*)d_copyregion,(void*)d_copyres,(void*)d_updatesub,
    (void*)d_clearrtv,(void*)d_cleardsv,(void*)d_genmips,(void*)d_resolve,
    (void*)d_getcb,(void*)d_psgetsr,(void*)d_psgetshader,(void*)d_psgetsamplers,
    (void*)d_vsgetshader,(void*)d_getcb,(void*)d_iagetil,(void*)d_iagetvb,
    (void*)d_iagetib,(void*)d_getcb,(void*)d_gsgetshader,(void*)d_iagettop,
    (void*)d_getsr,(void*)d_getsamplers,(void*)d_getpred,(void*)d_getsr,
    (void*)d_getsamplers,(void*)d_omgetrt,(void*)d_omgetblend,
    (void*)d_omgetdss,(void*)d_sogettargets,(void*)d_rsgetstate,
    (void*)d_rsgetvp,(void*)d_rsgetscissor,(void*)d_removed,
    (void*)d_setexc,(void*)d_getexc,(void*)ch_getpriv,(void*)ch_setpriv,
    (void*)ch_setpriviface,(void*)d_clearstate,(void*)d_flush,
    (void*)d_createbuffer,(void*)d_createtex1d,(void*)d_createtex2d,
    (void*)d_createtex3d,(void*)d_createsrv,(void*)d_creatertv,
    (void*)d_createdsv,(void*)d_createil,(void*)d_createvs,
    (void*)d_creategs,(void*)d_creategsso,(void*)d_createps,
    (void*)d_createblend,(void*)d_createdss,(void*)d_creaters,
    (void*)d_createsampler,(void*)d_createquery,(void*)d_createquery,
    (void*)d_createquery,(void*)d_checkfmt,(void*)d_checkmsaa,
    (void*)d_counterinfo,(void*)d_checkcounter,(void*)d_creationflags,
    (void*)d_openshared,(void*)d_settextfilter,(void*)d_gettextfilter};
  for(i=0;i<95;i++)vt_dev[3+i]=dev[i];
  /* swapchain: IUnknown + IDXGIObject + IDXGIDeviceSubObject + own */
  vt_swap[0]=(void*)o_qi;vt_swap[1]=(void*)o_addref;vt_swap[2]=(void*)o_release;
  vt_swap[3]=(void*)sw_setpriv;vt_swap[4]=(void*)sw_setpriviface;
  vt_swap[5]=(void*)sw_getpriv;vt_swap[6]=(void*)sw_getparent;
  vt_swap[7]=(void*)sw_getdevice;vt_swap[8]=(void*)sw_present;
  vt_swap[9]=(void*)sw_getbuffer;vt_swap[10]=(void*)sw_setfs;
  vt_swap[11]=(void*)sw_getfs;vt_swap[12]=(void*)sw_getdesc;
  vt_swap[13]=(void*)sw_resize;vt_swap[14]=(void*)sw_resizetarget;
  vt_swap[15]=(void*)sw_output;vt_swap[16]=(void*)sw_framestats;
  vt_swap[17]=(void*)sw_lastcount;
  /* resource: IUnknown + DeviceChild(3-6) + Resource(7-9) + GetDesc/Map/Unmap */
  vt_res[0]=(void*)o_qi;vt_res[1]=(void*)o_addref;vt_res[2]=(void*)o_release;
  vt_res[3]=(void*)ch_getdevice;vt_res[4]=(void*)ch_getpriv;
  vt_res[5]=(void*)ch_setpriv;vt_res[6]=(void*)ch_setpriviface;
  vt_res[7]=(void*)res_gettype;vt_res[8]=(void*)res_setevict;
  vt_res[9]=(void*)res_getevict;vt_res[10]=(void*)res_getdesc;
  vt_res[11]=(void*)res_map;vt_res[12]=(void*)res_unmap;
  /* view: IUnknown + DeviceChild + GetResource + GetDesc */
  for(i=0;i<7;i++)vt_view[i]=vt_res[i];
  vt_view[7]=(void*)view_getres;vt_view[8]=(void*)view_getdesc;
  /* child (shader/state/layout): + GetDesc at 7 */
  for(i=0;i<7;i++)vt_child[i]=vt_res[i];
  vt_child[7]=(void*)child_getdesc;
  /* query: + GetDesc/Begin/End/GetData */
  for(i=0;i<7;i++)vt_query[i]=vt_res[i];
  vt_query[7]=(void*)q_getdesc;vt_query[8]=(void*)q_begin;
  vt_query[9]=(void*)q_end;vt_query[10]=(void*)q_getdata;}
LONG WINAPI D3D10CreateDevice(void*adapter,UINT driverType,HANDLE sw,
    UINT flags,UINT sdk,void**out){
  (void)adapter;(void)driverType;(void)sw;(void)sdk;
  if(!out)return E_INVALIDARG;*out=NULL;
  init_vts();Obj*d=mk(vt_dev,1,NULL);if(!d)return E_FAIL;
  d->dev=d;d->createFlags=flags;d->sampleMask=0xFFFFFFFF;
  *out=d;return S_OK;}
LONG WINAPI D3D10CreateDeviceAndSwapChain(void*adapter,UINT driverType,
    HANDLE sw,UINT flags,UINT sdk,const DWORD*desc,void**swapOut,void**devOut){
  (void)adapter;(void)driverType;(void)sw;(void)sdk;
  if(!desc||!swapOut||!devOut)return E_INVALIDARG;
  *swapOut=NULL;*devOut=NULL;
  init_vts();Obj*d=mk(vt_dev,1,NULL);if(!d)return E_FAIL;
  d->dev=d;d->createFlags=flags;d->sampleMask=0xFFFFFFFF;
  Obj*s=mk(vt_swap,2,d);if(!s){HeapFree(GetProcessHeap(),0,d);return E_FAIL;}
  s->w=desc[0]?desc[0]:640;s->h=desc[1]?desc[1]:480;
  s->fmt=desc[4]?desc[4]:28;s->hwnd=(HWND)desc[11];
  s->fbSize=s->w*s->h*4;s->fb=HeapAlloc(GetProcessHeap(),8,s->fbSize);
  if(!s->fb){HeapFree(GetProcessHeap(),0,s);HeapFree(GetProcessHeap(),0,d);
    return E_FAIL;}
  *swapOut=s;*devOut=d;return S_OK;}
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void*r){(void)h;(void)reason;(void)r;return 1;}
