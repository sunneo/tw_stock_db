/* dpnet-shim: freestanding PE32 dpnet.dll (DirectPlay8) replacement
   for Wine-on-wasm. Step 1 (2026-12-22): DllGetClassObject
   (CLSID_DirectPlay8Client/Server/Peer/Address), IDirectPlay8Client
   vt0-21, IDirectPlay8Server vt0-33, IDirectPlay8Peer vt0-36,
   IDirectPlay8Address vt0-21, IDirectPlay8AddressIP vt0-8,
   IClassFactory vt0-4. GUIDs/vtable order/signatures verified
   against MinGW dplay8.h/dpaddr.h. Real stored state: Initialize
   handler/context, EnumServiceProviders (one TCP/IP provider),
   Host session (application desc, local player, CREATE_PLAYER
   callback), groups (create/destroy/add/remove/enum/info/context),
   player/server/peer info, caps/SP caps, connection info (zeros),
   address components + URL build/parse + IP build/get, and local
   loopback SendTo (self / all-players / own group delivers
   DPN_MSGID_RECEIVE synchronously).
   Honest gaps: NO network transport yet -- Connect returns
   DPNERR_NOCONNECTION, EnumHosts DPNERR_NORESPONSE, client Send
   DPNERR_NOCONNECTION, no remote players; RegisterLobby and
   BuildFromDirectPlay4Address return DPNERR_UNSUPPORTED;
   async operations complete synchronously (no SEND_COMPLETE /
   ASYNC_OP_COMPLETE callbacks, async handles are NULL). */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned char BYTE; typedef unsigned short WORD;
typedef void* HANDLE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
#define S_OK 0
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_NOTIMPL ((LONG)0x80004001)
#define E_OUTOFMEMORY ((LONG)0x8007000E)
#define E_POINTER ((LONG)0x80004003)
#define CLASSNOTAVAILABLE ((LONG)0x80040111)
/* MAKE_DPNHRESULT(c)=MAKE_HRESULT(1,0x015,c+0x8000) */
#define DPNERR(c) ((LONG)(0x80158000+(c)))
#define ERR_BUFFERTOOSMALL DPNERR(0x100)
#define ERR_CANNOTCANCEL DPNERR(0x110)
#define ERR_DOESNOTEXIST DPNERR(0x180)
#define ERR_HOSTING DPNERR(0x250)
#define ERR_INVALIDGROUP DPNERR(0x350)
#define ERR_INVALIDHANDLE DPNERR(0x360)
#define ERR_INVALIDPLAYER DPNERR(0x420)
#define ERR_NOCONNECTION DPNERR(0x480)
#define ERR_NOMORECOMPONENTS DPNERR(0x500)
#define ERR_NORESPONSE DPNERR(0x510)
#define ERR_NOTHOST DPNERR(0x530)
#define ERR_NOTREADY DPNERR(0x540)
#define ERR_PLAYERALREADYINGROUP DPNERR(0x560)
#define ERR_PLAYERNOTINGROUP DPNERR(0x580)
#define ERR_UNINITIALIZED DPNERR(0x640)
#define ERR_ALREADYINITIALIZED DPNERR(0x080)
#define ERR_INCOMPLETEADDRESS DPNERR(0x280)
#define ERR_INVALIDADDRESSFORMAT DPNERR(0x290)
#define MSGID_CREATE_GROUP 0xFFFF0006
#define MSGID_CREATE_PLAYER 0xFFFF0007
#define MSGID_RECEIVE 0xFFFF0011
#define LOCAL_ID 0x1001
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;if(!a||!b)return 0;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
static int wlen(const WORD*s){int n=0;if(s)while(s[n])n++;return n;}
static void wcopy(WORD*d,const WORD*s,int cap){int i=0;if(s)while(s[i]&&i<cap-1){d[i]=s[i];i++;}d[i]=0;}
static int weq(const WORD*a,const char*b){int i=0;while(b[i]){if(a[i]!=(WORD)b[i])return 0;i++;}return a[i]==0;}
#define G(n,a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2) static const BYTE n[16]={a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2}
G(IID_IUnknown,0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IClassFactory,1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(CLSID_Client,0xC6,0x1D,0x3F,0x74,0xBA,0x5A,0x9F,0x42,0x8B,0xDF,0xC5,0x4D,0x03,0x25,0x3D,0xC2);
G(CLSID_Server,0x1B,0x5E,0x82,0xDA,0x30,0x68,0xD7,0x43,0x83,0x5D,0x0B,0x5A,0xD8,0x29,0x56,0xA2);
G(CLSID_Peer,0x4D,0x48,0x6F,0x28,0x5E,0x37,0x58,0x44,0xA2,0x72,0xB1,0x38,0xE2,0xF8,0x0A,0x6A);
G(CLSID_Address,0x23,0x95,0x4A,0x93,0xCA,0xA3,0xC5,0x4B,0xAD,0xA0,0xD6,0xD9,0x5D,0x97,0x94,0x21);
G(IID_Client,0xCD,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11);
G(IID_Server,0xCE,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11);
G(IID_Peer,0xCF,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11);
G(IID_Address,0x00,0x33,0x78,0x83,0x63,0x40,0x8A,0x4C,0x9D,0xB3,0x82,0x83,0x0A,0x7F,0xEB,0x31);
G(IID_AddressIP,0x90,0xD9,0xA0,0xE5,0xAD,0x2B,0x0B,0x43,0x87,0xDA,0xA1,0x42,0xCF,0x75,0xDE,0x58);
G(CLSID_SP_TCPIP,0xA0,0x7B,0xFE,0xEB,0x8D,0x62,0xD2,0x11,0xAE,0x0F,0,0x60,0x97,0xB0,0x14,0x11);
/* kind: 1 client 2 server 3 peer 4 address 5 factory */
typedef struct Obj Obj;
typedef struct Iface{void**vt;Obj*owner;}Iface;
typedef struct Comp{WORD name[32];DWORD type;DWORD size;BYTE data[128];}Comp;
typedef struct Group{DWORD id;int used;int member;void*ctx;WORD name[64];DWORD flags;}Group;
struct Obj{
  Iface main,addr,addrip,factory;
  LONG ref;int kind;int clsidKind;
  int initialized,hosting;
  void*userCtx;void*handler;void*playerCtx;
  DWORD appFlags,maxPlayers,curPlayers;
  BYTE guidInstance[16],guidApplication[16];
  WORD sessionName[128];WORD playerName[128];
  DWORD caps[5];DWORD spCaps[9];
  Group groups[16];DWORD nextGroup;
  /* address */
  BYTE sp[16];BYTE device[16];int hasDevice;
  Comp comps[8];int ncomp;
  BYTE userData[256];DWORD userDataSize;
};
static void*clientVt[22];static void*serverVt[34];static void*peerVt[37];
static void*addrVt[22];static void*addripVt[9];static void*factoryVt[5];
static Obj*allocObj(int kind){
  Obj*o=HeapAlloc(GetProcessHeap(),8,sizeof(Obj));if(!o)return NULL;
  z(o,sizeof(Obj));o->ref=1;o->kind=kind;
  o->main.vt=kind==1?clientVt:kind==2?serverVt:peerVt;
  o->addr.vt=addrVt;o->addrip.vt=addripVt;o->factory.vt=factoryVt;
  o->main.owner=o;o->addr.owner=o;o->addrip.owner=o;o->factory.owner=o;
  o->nextGroup=0x2000;
  o->caps[0]=20;o->spCaps[0]=36;o->spCaps[2]=1;o->spCaps[3]=1;
  o->spCaps[4]=250;o->spCaps[5]=250;o->spCaps[7]=16;o->spCaps[8]=4096;
  memcpy(o->sp,CLSID_SP_TCPIP,16);
  return o;}
static Obj*own(void*iface){return ((Iface*)iface)->owner;}
typedef LONG (WINAPI *HandlerFn)(void*,DWORD,void*);
static void notify(Obj*o,DWORD msgid,void*msg){
  if(o->handler)((HandlerFn)o->handler)(o->userCtx,msgid,msg);}
static LONG WINAPI qi(void*me,const BYTE*riid,void**ppv){
  Obj*o=own(me);if(!ppv)return E_POINTER;*ppv=NULL;
  if(o->kind==5){
    if(eq16(riid,IID_IUnknown)||eq16(riid,IID_IClassFactory))*ppv=&o->factory;
  }else if(o->kind==4){
    if(eq16(riid,IID_IUnknown)||eq16(riid,IID_Address))*ppv=&o->addr;
    else if(eq16(riid,IID_AddressIP))*ppv=&o->addrip;
  }else{
    const BYTE*iid=o->kind==1?IID_Client:o->kind==2?IID_Server:IID_Peer;
    if(eq16(riid,IID_IUnknown)||eq16(riid,iid))*ppv=&o->main;
  }
  if(!*ppv)return E_NOINTERFACE;
  o->ref++;return S_OK;}
static DWORD WINAPI addref(void*me){return ++own(me)->ref;}
static DWORD WINAPI release(void*me){Obj*o=own(me);DWORD r=--o->ref;
  if(!r)HeapFree(GetProcessHeap(),0,o);return r;}
static LONG WINAPI fac_create(void*me,void*outer,const BYTE*riid,void**ppv){
  Obj*f=own(me);Obj*o;if(outer)return (LONG)0x80040110; /* CLASS_E_NOAGGREGATION */
  o=allocObj(f->clsidKind);if(!o)return E_OUTOFMEMORY;
  {LONG hr=qi(&o->main,riid,ppv);release(&o->main);return hr;}}
static LONG WINAPI fac_lock(void*me,int lock){(void)me;(void)lock;return S_OK;}
/* ---- shared session logic ---- */
static LONG do_initialize(Obj*o,void*ctx,void*handler){
  if(o->initialized)return ERR_ALREADYINITIALIZED;
  o->userCtx=ctx;o->handler=handler;o->initialized=1;return S_OK;}
static const WORD spName[]={'D','i','r','e','c','t','P','l','a','y','8',' ','T','C','P','/','I','P',' ','S','e','r','v','i','c','e',' ','P','r','o','v','i','d','e','r',0};
static LONG do_enumSP(Obj*o,const BYTE*sp,const BYTE*app,BYTE*buf,DWORD*pcb,DWORD*pcRet){
  (void)o;(void)app;
  if(sp&&!eq16(sp,CLSID_SP_TCPIP)){if(pcRet)*pcRet=0;if(pcb)*pcb=0;return S_OK;}
  if(!pcb||!pcRet)return E_POINTER;
  *pcRet=1;
  if(!buf||*pcb<32){*pcb=32;return ERR_BUFFERTOOSMALL;}
  z(buf,32);memcpy(buf+4,CLSID_SP_TCPIP,16);
  *(const WORD**)(buf+20)=spName;*pcb=32;return S_OK;}
static LONG do_cancel(DWORD h){return h?ERR_CANNOTCANCEL:ERR_INVALIDHANDLE;}
static void storeAppDesc(Obj*o,const DWORD*d){
  if(!d)return;
  o->appFlags=d[1];memcpy(o->guidInstance,d+2,16);memcpy(o->guidApplication,d+6,16);
  o->maxPlayers=d[10];if(d[11])o->curPlayers=d[11];
  wcopy(o->sessionName,(const WORD*)d[12],128);}
static LONG do_host(Obj*o,const DWORD*desc,void*playerCtx){
  if(!o->initialized)return ERR_UNINITIALIZED;
  if(o->hosting)return ERR_HOSTING;
  if(!desc)return E_POINTER;
  storeAppDesc(o,desc);o->playerCtx=playerCtx;o->hosting=1;
  if(!o->curPlayers)o->curPlayers=1;
  {int i,any=0;for(i=0;i<16;i++)if(o->guidInstance[i])any=1;
   if(!any){DWORD t=GetTickCount();memcpy(o->guidInstance,&t,4);
     t^=0x9E3779B9;memcpy(o->guidInstance+4,&t,4);
     memcpy(o->guidInstance+8,CLSID_Peer,8);}}
  {DWORD msg[3];msg[0]=12;msg[1]=LOCAL_ID;msg[2]=(DWORD)playerCtx;
   notify(o,MSGID_CREATE_PLAYER,msg);}
  return S_OK;}
static LONG do_getAppDesc(Obj*o,DWORD*buf,DWORD*pcb){
  if(!pcb)return E_POINTER;
  if(!o->hosting){*pcb=48;return ERR_NOTREADY;}
  if(!buf||*pcb<48){*pcb=48;return ERR_BUFFERTOOSMALL;}
  z(buf,48);buf[0]=48;buf[1]=o->appFlags;
  memcpy(buf+2,o->guidInstance,16);memcpy(buf+6,o->guidApplication,16);
  buf[10]=o->maxPlayers;buf[11]=o->curPlayers;
  buf[12]=(DWORD)o->sessionName;*pcb=48;return S_OK;}
static LONG do_setAppDesc(Obj*o,const DWORD*desc){
  if(!desc)return E_POINTER;storeAppDesc(o,desc);return S_OK;}
static void storePlayerInfo(Obj*o,const DWORD*info){
  if(info&&info[2])wcopy(o->playerName,(const WORD*)info[2],128);}
static LONG fillPlayerInfo(Obj*o,DWORD*buf,DWORD*psize,int isGroup,Group*g){
  if(!psize)return E_POINTER;
  if(!buf||*psize<24){*psize=24;return ERR_BUFFERTOOSMALL;}
  z(buf,24);buf[0]=24;buf[1]=1; /* DPNINFO_NAME */
  buf[2]=(DWORD)(isGroup?g->name:o->playerName);
  buf[5]=isGroup?g->flags:(0x0002|(o->hosting?0x0004:0)); /* LOCAL|HOST */
  *psize=24;return S_OK;}
static Group*findGroup(Obj*o,DWORD id){int i;
  for(i=0;i<16;i++)if(o->groups[i].used&&o->groups[i].id==id)return &o->groups[i];
  return NULL;}
static LONG do_createGroup(Obj*o,const DWORD*info,void*ctx,DWORD*asyncH){
  int i;Group*g=NULL;
  if(asyncH)*asyncH=0;
  if(!o->hosting)return ERR_NOTREADY;
  for(i=0;i<16;i++)if(!o->groups[i].used){g=&o->groups[i];break;}
  if(!g)return DPNERR(0x620); /* TABLEFULL */
  z(g,sizeof(Group));g->used=1;g->id=o->nextGroup++;g->ctx=ctx;
  if(info){if(info[2])wcopy(g->name,(const WORD*)info[2],64);g->flags=info[5];}
  {DWORD msg[4];msg[0]=16;msg[1]=g->id;msg[2]=(DWORD)ctx;msg[3]=LOCAL_ID;
   notify(o,MSGID_CREATE_GROUP,msg);}
  return S_OK;}
static LONG do_destroyGroup(Obj*o,DWORD id,DWORD*asyncH){
  Group*g;if(asyncH)*asyncH=0;g=findGroup(o,id);
  if(!g)return ERR_INVALIDGROUP;g->used=0;return S_OK;}
static LONG do_addToGroup(Obj*o,DWORD gid,DWORD pid,DWORD*asyncH,int add){
  Group*g;if(asyncH)*asyncH=0;g=findGroup(o,gid);
  if(!g)return ERR_INVALIDGROUP;
  if(pid!=LOCAL_ID)return ERR_INVALIDPLAYER;
  if(add){if(g->member)return ERR_PLAYERALREADYINGROUP;g->member=1;}
  else{if(!g->member)return ERR_PLAYERNOTINGROUP;g->member=0;}
  return S_OK;}
static LONG do_enumPlayersGroups(Obj*o,DWORD*buf,DWORD*pc,DWORD flags){
  DWORD need=0,i;int wantP=!(flags&0x10)||(flags&1),wantG=!(flags&1)||(flags&0x10);
  if(!pc)return E_POINTER;
  if(wantP&&o->hosting)need++;
  if(wantG)for(i=0;i<16;i++)if(o->groups[i].used)need++;
  if(!buf||*pc<need){*pc=need;return ERR_BUFFERTOOSMALL;}
  need=0;
  if(wantP&&o->hosting)buf[need++]=LOCAL_ID;
  if(wantG)for(i=0;i<16;i++)if(o->groups[i].used)buf[need++]=o->groups[i].id;
  *pc=need;return S_OK;}
static LONG do_enumGroupMembers(Obj*o,DWORD gid,DWORD*buf,DWORD*pc){
  Group*g=findGroup(o,gid);if(!pc)return E_POINTER;
  if(!g)return ERR_INVALIDGROUP;
  if(!buf||*pc<(DWORD)(g->member?1:0)){*pc=g->member?1:0;return ERR_BUFFERTOOSMALL;}
  if(g->member)buf[0]=LOCAL_ID;*pc=g->member?1:0;return S_OK;}
static LONG do_sendLoopback(Obj*o,DWORD target,const DWORD*bufs,DWORD cbuf,DWORD*asyncH){
  BYTE data[8192];DWORD total=0,i;int deliver=0;
  if(asyncH)*asyncH=0;
  if(!o->hosting)return o->kind==2?ERR_NOTREADY:ERR_NOCONNECTION;
  if(target==LOCAL_ID||target==0)deliver=1;
  else{Group*g=findGroup(o,target);if(g&&g->member)deliver=1;
       else if(g)return ERR_PLAYERNOTINGROUP;
       else return ERR_INVALIDPLAYER;}
  if(!bufs&&cbuf)return E_POINTER;
  for(i=0;i<cbuf;i++){DWORD sz=bufs[i*2];const BYTE*p=(const BYTE*)bufs[i*2+1];
    if(total+sz>sizeof(data))return DPNERR(0x175); /* DATATOOLARGE */
    if(sz&&!p)return E_POINTER;memcpy(data+total,p,sz);total+=sz;}
  if(deliver){DWORD msg[7];msg[0]=28;msg[1]=LOCAL_ID;msg[2]=(DWORD)o->playerCtx;
    msg[3]=(DWORD)data;msg[4]=total;msg[5]=0;msg[6]=0;
    notify(o,MSGID_RECEIVE,msg);}
  return S_OK;}
static LONG do_getCaps(Obj*o,DWORD*buf){
  if(!buf)return E_POINTER;memcpy(buf,o->caps,20);buf[0]=20;return S_OK;}
static LONG do_setCaps(Obj*o,const DWORD*buf){
  if(!buf)return E_POINTER;if(buf[0]<20)return E_INVALIDARG;
  memcpy(o->caps,buf,20);return S_OK;}
static LONG do_getSPCaps(Obj*o,const BYTE*sp,DWORD*buf){
  if(!buf)return E_POINTER;
  if(sp&&!eq16(sp,CLSID_SP_TCPIP))return DPNERR(0x470); /* NOCAPS */
  memcpy(buf,o->spCaps,36);buf[0]=36;return S_OK;}
static LONG do_setSPCaps(Obj*o,const BYTE*sp,const DWORD*buf){
  if(!buf)return E_POINTER;if(buf[0]<36)return E_INVALIDARG;
  if(sp&&!eq16(sp,CLSID_SP_TCPIP))return DPNERR(0x470);
  memcpy(o->spCaps,buf,36);return S_OK;}
static LONG do_connInfo(DWORD*buf){
  if(!buf)return E_POINTER;z(buf,92);buf[0]=92;return S_OK;}
static LONG do_close(Obj*o){o->initialized=0;o->hosting=0;o->handler=NULL;return S_OK;}
static Obj*makeLocalAddress(void){
  Obj*a=allocObj(4);Comp*c;
  if(!a)return NULL;
  c=&a->comps[a->ncomp++];z(c,sizeof(Comp));
  {const char*n="hostname";int i;for(i=0;n[i];i++)c->name[i]=(WORD)n[i];}
  c->type=1;{const WORD*h[]={0};(void)h;}
  {const char*h="localhost";int i;WORD*w=(WORD*)c->data;
   for(i=0;h[i];i++)w[i]=(WORD)h[i];w[i]=0;c->size=(i+1)*2;}
  c=&a->comps[a->ncomp++];z(c,sizeof(Comp));
  {const char*n="port";int i;for(i=0;n[i];i++)c->name[i]=(WORD)n[i];}
  c->type=2;c->size=4;*(DWORD*)c->data=2300;
  return a;}
static LONG do_localAddrs(void**buf,DWORD*pc){
  Obj*a;if(!pc)return E_POINTER;
  if(!buf||*pc<1){*pc=1;return ERR_BUFFERTOOSMALL;}
  a=makeLocalAddress();if(!a)return E_OUTOFMEMORY;
  buf[0]=&a->addr;*pc=1;return S_OK;}
static LONG do_peerAddr(Obj*o,DWORD id,void**out){
  Obj*a;if(!out)return E_POINTER;*out=NULL;
  if(id!=LOCAL_ID)return ERR_DOESNOTEXIST;
  a=makeLocalAddress();if(!a)return E_OUTOFMEMORY;
  *out=&a->addr;(void)o;return S_OK;}
/* ---- client vt ---- */
static LONG WINAPI c_init(void*m,void*ctx,void*h,DWORD f){(void)f;return do_initialize(own(m),ctx,h);}
static LONG WINAPI c_enumSP(void*m,const BYTE*a,const BYTE*b,BYTE*c,DWORD*d,DWORD*e,DWORD f){(void)f;return do_enumSP(own(m),a,b,c,d,e);}
static LONG WINAPI c_enumHosts(void*m,void*a,void*b,void*c,void*d,DWORD e,DWORD f,DWORD g,DWORD h,void*i,DWORD*j,DWORD k){
  (void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;(void)h;(void)i;(void)k;
  if(j)*j=0;return own(m)->initialized?ERR_NORESPONSE:ERR_UNINITIALIZED;}
static LONG WINAPI c_cancel(void*m,DWORD h,DWORD f){(void)m;(void)f;return do_cancel(h);}
static LONG WINAPI c_connect(void*m,const DWORD*desc,void*a,void*b,void*c,void*d,const void*e,DWORD f,void*g,DWORD*h,DWORD i){
  (void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;(void)i;if(h)*h=0;
  if(!own(m)->initialized)return ERR_UNINITIALIZED;
  if(!desc)return E_POINTER;return ERR_NOCONNECTION;}
static LONG WINAPI c_send(void*m,const DWORD*a,DWORD b,DWORD c,void*d,DWORD*e,DWORD f){
  (void)a;(void)b;(void)c;(void)d;(void)f;if(e)*e=0;
  return own(m)->initialized?ERR_NOCONNECTION:ERR_UNINITIALIZED;}
static LONG WINAPI c_queue3(void*m,DWORD*a,DWORD*b,DWORD f){(void)m;(void)f;
  if(a)*a=0;if(b)*b=0;return S_OK;}
static LONG WINAPI c_queue4(void*m,DWORD id,DWORD*a,DWORD*b,DWORD f){(void)m;(void)f;
  if(id!=LOCAL_ID&&id!=0)return ERR_INVALIDPLAYER;
  if(a)*a=0;if(b)*b=0;return S_OK;}
static LONG WINAPI c_getAppDesc(void*m,DWORD*a,DWORD*b,DWORD f){(void)f;return do_getAppDesc(own(m),a,b);}
static LONG WINAPI c_setInfo(void*m,const DWORD*a,void*b,DWORD*c,DWORD f){
  (void)b;(void)f;if(c)*c=0;storePlayerInfo(own(m),a);return S_OK;}
static LONG WINAPI c_getServerInfo(void*m,DWORD*a,DWORD*b,DWORD f){(void)f;
  if(!own(m)->hosting)return ERR_NOCONNECTION;return fillPlayerInfo(own(m),a,b,0,NULL);}
static LONG WINAPI c_getServerAddr(void*m,void**a,DWORD f){(void)m;(void)f;
  if(a)*a=NULL;return ERR_NOCONNECTION;}
static LONG WINAPI x_close(void*m,DWORD f){(void)f;return do_close(own(m));}
static LONG WINAPI x_returnBuf(void*m,DWORD h,DWORD f){(void)m;(void)h;(void)f;return S_OK;}
static LONG WINAPI x_getCaps(void*m,DWORD*a,DWORD f){(void)f;return do_getCaps(own(m),a);}
static LONG WINAPI x_setCaps(void*m,const DWORD*a,DWORD f){(void)f;return do_setCaps(own(m),a);}
static LONG WINAPI x_setSPCaps(void*m,const BYTE*a,const DWORD*b,DWORD f){(void)f;return do_setSPCaps(own(m),a,b);}
static LONG WINAPI x_getSPCaps(void*m,const BYTE*a,DWORD*b,DWORD f){(void)f;return do_getSPCaps(own(m),a,b);}
static LONG WINAPI c_connInfo(void*m,DWORD*a,DWORD f){(void)m;(void)f;return do_connInfo(a);}
static LONG WINAPI x_connInfo4(void*m,DWORD id,DWORD*a,DWORD f){(void)m;(void)f;
  if(id!=LOCAL_ID&&id!=0)return ERR_INVALIDPLAYER;return do_connInfo(a);}
static LONG WINAPI x_lobby(void*m,DWORD h,void*a,DWORD f){(void)m;(void)h;(void)a;(void)f;return E_NOTIMPL;}
/* ---- server/peer vt ---- */
static LONG WINAPI s_getClientInfo(void*m,DWORD id,DWORD*a,DWORD*b,DWORD f){(void)f;
  if(id!=LOCAL_ID)return ERR_INVALIDPLAYER;return fillPlayerInfo(own(m),a,b,0,NULL);}
static LONG WINAPI s_getClientAddr(void*m,DWORD id,void**a,DWORD f){(void)f;return do_peerAddr(own(m),id,a);}
static LONG WINAPI s_localAddrs(void*m,void**a,DWORD*b,DWORD f){(void)m;(void)f;return do_localAddrs(a,b);}
static LONG WINAPI s_setAppDesc(void*m,const DWORD*a,DWORD f){(void)f;return do_setAppDesc(own(m),a);}
static LONG WINAPI s_host(void*m,const DWORD*desc,void**a,DWORD b,void*c,void*d,void*ctx,DWORD f){
  (void)a;(void)b;(void)c;(void)d;(void)f;return do_host(own(m),desc,ctx);}
static LONG WINAPI s_sendTo(void*m,DWORD id,const DWORD*a,DWORD b,DWORD c,void*d,DWORD*e,DWORD f){
  (void)c;(void)d;(void)f;return do_sendLoopback(own(m),id,a,b,e);}
static LONG WINAPI s_createGroup(void*m,const DWORD*a,void*ctx,void*b,DWORD*c,DWORD f){
  (void)b;(void)f;return do_createGroup(own(m),a,ctx,c);}
static LONG WINAPI s_destroyGroup(void*m,DWORD id,void*a,DWORD*b,DWORD f){
  (void)a;(void)f;return do_destroyGroup(own(m),id,b);}
static LONG WINAPI s_addGroup(void*m,DWORD g,DWORD p,void*a,DWORD*b,DWORD f){
  (void)a;(void)f;return do_addToGroup(own(m),g,p,b,1);}
static LONG WINAPI s_removeGroup(void*m,DWORD g,DWORD p,void*a,DWORD*b,DWORD f){
  (void)a;(void)f;return do_addToGroup(own(m),g,p,b,0);}
static LONG WINAPI s_setGroupInfo(void*m,DWORD id,DWORD*a,void*b,DWORD*c,DWORD f){
  Group*g;(void)b;(void)f;if(c)*c=0;g=findGroup(own(m),id);
  if(!g)return ERR_INVALIDGROUP;
  if(a&&a[2])wcopy(g->name,(const WORD*)a[2],64);return S_OK;}
static LONG WINAPI s_getGroupInfo(void*m,DWORD id,DWORD*a,DWORD*b,DWORD f){
  Group*g;(void)f;g=findGroup(own(m),id);
  if(!g)return ERR_INVALIDGROUP;return fillPlayerInfo(own(m),a,b,1,g);}
static LONG WINAPI s_enumPG(void*m,DWORD*a,DWORD*b,DWORD f){return do_enumPlayersGroups(own(m),a,b,f);}
static LONG WINAPI s_enumGM(void*m,DWORD id,DWORD*a,DWORD*b,DWORD f){(void)f;return do_enumGroupMembers(own(m),id,a,b);}
static LONG WINAPI s_destroyClient(void*m,DWORD id,const void*a,DWORD b,DWORD f){
  (void)m;(void)a;(void)b;(void)f;
  return id==LOCAL_ID?ERR_INVALIDPLAYER:ERR_DOESNOTEXIST;}
static LONG WINAPI s_playerCtx(void*m,DWORD id,void**a,DWORD f){(void)f;
  if(!a)return E_POINTER;if(id!=LOCAL_ID)return ERR_INVALIDPLAYER;
  *a=own(m)->playerCtx;return S_OK;}
static LONG WINAPI s_groupCtx(void*m,DWORD id,void**a,DWORD f){
  Group*g;(void)f;if(!a)return E_POINTER;g=findGroup(own(m),id);
  if(!g)return ERR_INVALIDGROUP;*a=g->ctx;return S_OK;}
static LONG WINAPI p_connect(void*m,const DWORD*desc,void*a,void*b,void*c,void*d,const void*e,DWORD f,void*g,DWORD*h,DWORD i,DWORD j){
  (void)a;(void)b;(void)c;(void)d;(void)e;(void)f;(void)g;(void)i;(void)j;if(h)*h=0;
  if(!own(m)->initialized)return ERR_UNINITIALIZED;
  if(!desc)return E_POINTER;return ERR_NOCONNECTION;}
static LONG WINAPI p_terminate(void*m,void*a,DWORD b,DWORD f){
  Obj*o=own(m);(void)a;(void)b;(void)f;
  if(!o->hosting)return ERR_NOTHOST;o->hosting=0;o->curPlayers=0;return S_OK;}
/* ---- address vt ---- */
static Comp*findComp(Obj*o,const WORD*name){int i;
  for(i=0;i<o->ncomp;i++){int j,eq=1;
    for(j=0;;j++){if(o->comps[i].name[j]!=name[j]){eq=0;break;}if(!name[j])break;}
    if(eq)return &o->comps[i];}
  return NULL;}
static LONG addr_addComp(Obj*o,const WORD*name,const void*data,DWORD size,DWORD type){
  Comp*c;
  if(!name||(size&&!data))return E_POINTER;
  if(size>128)return DPNERR(0x175);
  c=findComp(o,name);
  if(!c){if(o->ncomp>=8)return DPNERR(0x620);c=&o->comps[o->ncomp++];z(c,sizeof(Comp));
    wcopy(c->name,name,32);}
  c->type=type;c->size=size;if(size)memcpy(c->data,data,size);return S_OK;}
static LONG WINAPI a_addComp(void*m,const WORD*n,const void*d,DWORD s,DWORD t){
  return addr_addComp(own(m),n,d,s,t);}
static LONG WINAPI a_getByName(void*m,const WORD*n,void*buf,DWORD*psize,DWORD*ptype){
  Comp*c;if(!n||!psize)return E_POINTER;c=findComp(own(m),n);
  if(!c)return ERR_DOESNOTEXIST;
  if(ptype)*ptype=c->type;
  if(!buf||*psize<c->size){*psize=c->size;return ERR_BUFFERTOOSMALL;}
  memcpy(buf,c->data,c->size);*psize=c->size;return S_OK;}
static LONG WINAPI a_getByIndex(void*m,DWORD idx,WORD*name,DWORD*pnameLen,void*buf,DWORD*psize,DWORD*ptype){
  Obj*o=own(m);Comp*c;DWORD nl;
  if(idx>=(DWORD)o->ncomp)return ERR_NOMORECOMPONENTS;
  c=&o->comps[idx];nl=wlen(c->name)+1;
  if(ptype)*ptype=c->type;
  if(!name||!pnameLen||*pnameLen<nl||!buf||!psize||*psize<c->size){
    if(pnameLen)*pnameLen=nl;if(psize)*psize=c->size;return ERR_BUFFERTOOSMALL;}
  memcpy(name,c->name,nl*2);*pnameLen=nl;
  memcpy(buf,c->data,c->size);*psize=c->size;return S_OK;}
static LONG WINAPI a_numComp(void*m,DWORD*n){if(!n)return E_POINTER;*n=own(m)->ncomp;return S_OK;}
static LONG WINAPI a_clear(void*m){Obj*o=own(m);o->ncomp=0;o->userDataSize=0;o->hasDevice=0;return S_OK;}
static LONG WINAPI a_duplicate(void*m,void**out){
  Obj*o=own(m),*a;if(!out)return E_POINTER;
  a=allocObj(4);if(!a)return E_OUTOFMEMORY;
  memcpy(a->sp,o->sp,16);memcpy(a->device,o->device,16);a->hasDevice=o->hasDevice;
  memcpy(a->comps,o->comps,sizeof(o->comps));a->ncomp=o->ncomp;
  memcpy(a->userData,o->userData,256);a->userDataSize=o->userDataSize;
  *out=&a->addr;return S_OK;}
static LONG WINAPI a_setEqual(void*m,void*other){
  Obj*o=own(m),*b;if(!other)return E_POINTER;b=own(other);
  memcpy(o->sp,b->sp,16);memcpy(o->device,b->device,16);o->hasDevice=b->hasDevice;
  memcpy(o->comps,b->comps,sizeof(o->comps));o->ncomp=b->ncomp;
  memcpy(o->userData,b->userData,256);o->userDataSize=b->userDataSize;return S_OK;}
static LONG WINAPI a_isEqual(void*m,void*other){
  Obj*o=own(m),*b;int i;if(!other)return E_POINTER;b=own(other);
  if(!eq16(o->sp,b->sp)||o->ncomp!=b->ncomp)return (LONG)0x0015800A; /* DPNSUCCESS_NOTEQUAL */
  for(i=0;i<o->ncomp;i++){Comp*c=findComp(b,o->comps[i].name);
    if(!c||c->type!=o->comps[i].type||c->size!=o->comps[i].size)return (LONG)0x0015800A;
    {DWORD j;for(j=0;j<c->size;j++)if(c->data[j]!=o->comps[i].data[j])return (LONG)0x0015800A;}}
  return (LONG)0x00158005;} /* DPNSUCCESS_EQUAL */
static int buildURL(Obj*o,WORD*out,int cap){
  const char*pre="x-directplay:/provider=IP";int n=0,i;
  for(i=0;pre[i]&&n<cap-1;i++)out[n++]=(WORD)pre[i];
  for(i=0;i<o->ncomp;i++){Comp*c=&o->comps[i];int j;
    if(n<cap-1)out[n++]=';';
    for(j=0;c->name[j]&&n<cap-1;j++)out[n++]=c->name[j];
    if(n<cap-1)out[n++]='=';
    if(c->type==1){WORD*w=(WORD*)c->data;for(j=0;w[j]&&n<cap-1;j++)out[n++]=w[j];}
    else if(c->type==2){DWORD v=*(DWORD*)c->data;char tmp[12];int t=0;
      if(!v)tmp[t++]='0';while(v){tmp[t++]=(char)('0'+v%10);v/=10;}
      while(t&&n<cap-1)out[n++]=(WORD)tmp[--t];}
    else if(c->type==5){char*s=(char*)c->data;for(j=0;s[j]&&n<cap-1;j++)out[n++]=(WORD)s[j];}}
  if(n<cap)out[n]=0;return n+1;}
static LONG WINAPI a_getURLW(void*m,WORD*buf,DWORD*pchars){
  WORD tmp[1024];int need;if(!pchars)return E_POINTER;
  need=buildURL(own(m),tmp,1024);
  if(!buf||*pchars<(DWORD)need){*pchars=need;return ERR_BUFFERTOOSMALL;}
  memcpy(buf,tmp,need*2);*pchars=need;return S_OK;}
static LONG WINAPI a_getURLA(void*m,char*buf,DWORD*pchars){
  WORD tmp[1024];int need,i;if(!pchars)return E_POINTER;
  need=buildURL(own(m),tmp,1024);
  if(!buf||*pchars<(DWORD)need){*pchars=need;return ERR_BUFFERTOOSMALL;}
  for(i=0;i<need;i++)buf[i]=(char)tmp[i];*pchars=need;return S_OK;}
static int parseURL(Obj*o,const WORD*url){
  int i=0;const char*pre="x-directplay:/";
  if(!url)return 0;
  for(i=0;pre[i];i++)if(url[i]!=(WORD)pre[i])return 0;
  o->ncomp=0;
  while(url[i]){
    WORD name[32];WORD val[128];int ni=0,vi=0,isNum=1;DWORD num=0;
    while(url[i]&&url[i]!='='&&url[i]!=';'){if(ni<31)name[ni++]=url[i];i++;}
    name[ni]=0;
    if(url[i]!='='){while(url[i]&&url[i]!=';')i++;if(url[i]==';')i++;continue;}
    i++;
    while(url[i]&&url[i]!=';'){if(vi<127)val[vi++]=url[i];i++;}
    val[vi]=0;if(url[i]==';')i++;
    if(weq(name,"provider"))continue;
    {int j;for(j=0;val[j];j++){if(val[j]<'0'||val[j]>'9'){isNum=0;break;}
       num=num*10+(val[j]-'0');}if(!vi)isNum=0;}
    if(isNum&&(weq(name,"port")||weq(name,"baud")))
      addr_addComp(o,name,&num,4,2);
    else addr_addComp(o,name,val,(vi+1)*2,1);}
  return 1;}
static LONG WINAPI a_buildURLW(void*m,WORD*url){
  return parseURL(own(m),url)?S_OK:ERR_INVALIDADDRESSFORMAT;}
static LONG WINAPI a_buildURLA(void*m,char*url){
  WORD tmp[1024];int i;if(!url)return E_POINTER;
  for(i=0;url[i]&&i<1023;i++)tmp[i]=(WORD)(BYTE)url[i];tmp[i]=0;
  return parseURL(own(m),tmp)?S_OK:ERR_INVALIDADDRESSFORMAT;}
static LONG WINAPI a_getSP(void*m,BYTE*g){if(!g)return E_POINTER;memcpy(g,own(m)->sp,16);return S_OK;}
static LONG WINAPI a_setSP(void*m,const BYTE*g){if(!g)return E_POINTER;memcpy(own(m)->sp,g,16);return S_OK;}
static LONG WINAPI a_getUserData(void*m,void*buf,DWORD*psize){
  Obj*o=own(m);if(!psize)return E_POINTER;
  if(!buf||*psize<o->userDataSize){*psize=o->userDataSize;return ERR_BUFFERTOOSMALL;}
  memcpy(buf,o->userData,o->userDataSize);*psize=o->userDataSize;return S_OK;}
static LONG WINAPI a_setUserData(void*m,const void*buf,DWORD size){
  Obj*o=own(m);if(size>256)return DPNERR(0x175);
  if(size&&!buf)return E_POINTER;
  if(size)memcpy(o->userData,buf,size);o->userDataSize=size;return S_OK;}
static LONG WINAPI a_getDevice(void*m,BYTE*g){
  Obj*o=own(m);if(!g)return E_POINTER;
  if(!o->hasDevice){z(g,16);return ERR_DOESNOTEXIST;}
  memcpy(g,o->device,16);return S_OK;}
static LONG WINAPI a_setDevice(void*m,const BYTE*g){
  Obj*o=own(m);if(!g)return E_POINTER;
  memcpy(o->device,g,16);o->hasDevice=1;return S_OK;}
static LONG WINAPI a_buildDP4(void*m,void*a,DWORD b){(void)m;(void)a;(void)b;return E_NOTIMPL;}
/* ---- address IP vt ---- */
static void setHostPort(Obj*o,const WORD*host,WORD port){
  WORD hn[5]={'h','o','s','t','n'};WORD hostname[9];WORD pn[5];
  const char*h="hostname";const char*p="port";int i;
  (void)hn;for(i=0;h[i];i++)hostname[i]=(WORD)h[i];hostname[i]=0;
  for(i=0;p[i];i++)pn[i]=(WORD)p[i];pn[i]=0;
  if(host)addr_addComp(o,hostname,host,(wlen(host)+1)*2,1);
  {DWORD v=port;addr_addComp(o,pn,&v,4,2);}}
static LONG WINAPI ip_buildAddress(void*m,const WORD*host,WORD port){
  if(!host)return E_POINTER;setHostPort(own(m),host,port);return S_OK;}
static LONG WINAPI ip_buildLocal(void*m,const BYTE*adapter,WORD port){
  WORD lh[10];const char*h="localhost";int i;(void)adapter;
  for(i=0;h[i];i++)lh[i]=(WORD)h[i];lh[i]=0;
  setHostPort(own(m),lh,port);return S_OK;}
static LONG WINAPI ip_getAddress(void*m,WORD*buf,DWORD*plen,WORD*pport){
  Obj*o=own(m);WORD hn[9];const char*h="hostname";int i;Comp*c;
  for(i=0;h[i];i++)hn[i]=(WORD)h[i];hn[i]=0;
  c=findComp(o,hn);
  if(pport){WORD pn[5];const char*p="port";Comp*pc;
    for(i=0;p[i];i++)pn[i]=(WORD)p[i];pn[i]=0;pc=findComp(o,pn);
    *pport=pc?(WORD)*(DWORD*)pc->data:0;}
  if(!c)return ERR_INCOMPLETEADDRESS;
  if(!plen)return E_POINTER;
  {DWORD need=c->size/2;if(!buf||*plen<need){*plen=need;return ERR_BUFFERTOOSMALL;}
   memcpy(buf,c->data,c->size);*plen=need;return S_OK;}}
static LONG WINAPI ip_getSock(void*m,BYTE*sa,DWORD*psize){
  Obj*o=own(m);WORD buf[128];DWORD len=128;WORD port=0;LONG hr;
  if(!psize)return E_POINTER;
  if(!sa||*psize<16){*psize=16;return ERR_BUFFERTOOSMALL;}
  hr=ip_getAddress(m,buf,&len,&port);
  z(sa,16);*(WORD*)sa=2; /* AF_INET */
  sa[2]=(BYTE)(port>>8);sa[3]=(BYTE)port;
  /* dotted quad or localhost -> 127.0.0.1 */
  {DWORD parts[4]={127,0,0,1};int pi=0,any=0;DWORD cur=0;int i,ok=1;
   for(i=0;;i++){WORD ch=buf[i];
     if(ch>='0'&&ch<='9'){cur=cur*10+(ch-'0');any=1;}
     else if(ch=='.'||ch==0){if(!any||pi>3){ok=0;break;}parts[pi++]=cur;cur=0;any=0;
       if(ch==0)break;}
     else{ok=0;break;}}
   if(ok&&pi==4){sa[4]=(BYTE)parts[0];sa[5]=(BYTE)parts[1];sa[6]=(BYTE)parts[2];sa[7]=(BYTE)parts[3];}
   else{sa[4]=127;sa[5]=0;sa[6]=0;sa[7]=1;}}
  *psize=16;(void)o;return hr==ERR_INCOMPLETEADDRESS?S_OK:hr;}
static LONG WINAPI ip_buildSock(void*m,const BYTE*sa){
  WORD host[16];int n=0;WORD port;
  if(!sa)return E_POINTER;
  if(*(const WORD*)sa!=2)return ERR_INVALIDADDRESSFORMAT;
  port=(WORD)((sa[2]<<8)|sa[3]);
  {int i;for(i=0;i<4;i++){BYTE v=sa[4+i];char tmp[4];int t=0;
     if(i)host[n++]='.';
     if(!v)tmp[t++]='0';while(v){tmp[t++]=(char)('0'+v%10);v/=10;}
     while(t)host[n++]=(WORD)tmp[--t];}}
  host[n]=0;setHostPort(own(m),host,port);return S_OK;}
static LONG WINAPI ip_getLocal(void*m,BYTE*adapter,WORD*pport){
  WORD buf[128];DWORD len=128;WORD port=0;
  if(adapter)z(adapter,16);
  ip_getAddress(m,buf,&len,&port);
  if(pport)*pport=port;return S_OK;}
static void initVts(void){
  static int done;if(done)return;done=1;
  clientVt[0]=qi;clientVt[1]=addref;clientVt[2]=release;
  clientVt[3]=c_init;clientVt[4]=c_enumSP;clientVt[5]=c_enumHosts;
  clientVt[6]=c_cancel;clientVt[7]=c_connect;clientVt[8]=c_send;
  clientVt[9]=c_queue3;clientVt[10]=c_getAppDesc;clientVt[11]=c_setInfo;
  clientVt[12]=c_getServerInfo;clientVt[13]=c_getServerAddr;
  clientVt[14]=x_close;clientVt[15]=x_returnBuf;clientVt[16]=x_getCaps;
  clientVt[17]=x_setCaps;clientVt[18]=x_setSPCaps;clientVt[19]=x_getSPCaps;
  clientVt[20]=c_connInfo;clientVt[21]=x_lobby;
  serverVt[0]=qi;serverVt[1]=addref;serverVt[2]=release;
  serverVt[3]=c_init;serverVt[4]=c_enumSP;serverVt[5]=c_cancel;
  serverVt[6]=c_queue4;serverVt[7]=c_getAppDesc;serverVt[8]=c_setInfo;
  serverVt[9]=s_getClientInfo;serverVt[10]=s_getClientAddr;
  serverVt[11]=s_localAddrs;serverVt[12]=s_setAppDesc;serverVt[13]=s_host;
  serverVt[14]=s_sendTo;serverVt[15]=s_createGroup;serverVt[16]=s_destroyGroup;
  serverVt[17]=s_addGroup;serverVt[18]=s_removeGroup;serverVt[19]=s_setGroupInfo;
  serverVt[20]=s_getGroupInfo;serverVt[21]=s_enumPG;serverVt[22]=s_enumGM;
  serverVt[23]=x_close;serverVt[24]=s_destroyClient;serverVt[25]=x_returnBuf;
  serverVt[26]=s_playerCtx;serverVt[27]=s_groupCtx;serverVt[28]=x_getCaps;
  serverVt[29]=x_setCaps;serverVt[30]=x_setSPCaps;serverVt[31]=x_getSPCaps;
  serverVt[32]=x_connInfo4;serverVt[33]=x_lobby;
  peerVt[0]=qi;peerVt[1]=addref;peerVt[2]=release;
  peerVt[3]=c_init;peerVt[4]=c_enumSP;peerVt[5]=c_cancel;
  peerVt[6]=p_connect;peerVt[7]=s_sendTo;peerVt[8]=c_queue4;
  peerVt[9]=s_host;peerVt[10]=c_getAppDesc;peerVt[11]=s_setAppDesc;
  peerVt[12]=s_createGroup;peerVt[13]=s_destroyGroup;peerVt[14]=s_addGroup;
  peerVt[15]=s_removeGroup;peerVt[16]=s_setGroupInfo;peerVt[17]=s_getGroupInfo;
  peerVt[18]=s_enumPG;peerVt[19]=s_enumGM;peerVt[20]=c_setInfo;
  peerVt[21]=s_getClientInfo;peerVt[22]=s_getClientAddr;peerVt[23]=s_localAddrs;
  peerVt[24]=x_close;peerVt[25]=c_enumHosts;peerVt[26]=s_destroyClient;
  peerVt[27]=x_returnBuf;peerVt[28]=s_playerCtx;peerVt[29]=s_groupCtx;
  peerVt[30]=x_getCaps;peerVt[31]=x_setCaps;peerVt[32]=x_setSPCaps;
  peerVt[33]=x_getSPCaps;peerVt[34]=x_connInfo4;peerVt[35]=x_lobby;
  peerVt[36]=p_terminate;
  addrVt[0]=qi;addrVt[1]=addref;addrVt[2]=release;
  addrVt[3]=a_buildURLW;addrVt[4]=a_buildURLA;addrVt[5]=a_duplicate;
  addrVt[6]=a_setEqual;addrVt[7]=a_isEqual;addrVt[8]=a_clear;
  addrVt[9]=a_getURLW;addrVt[10]=a_getURLA;addrVt[11]=a_getSP;
  addrVt[12]=a_getUserData;addrVt[13]=a_setSP;addrVt[14]=a_setUserData;
  addrVt[15]=a_numComp;addrVt[16]=a_getByName;addrVt[17]=a_getByIndex;
  addrVt[18]=a_addComp;addrVt[19]=a_getDevice;addrVt[20]=a_setDevice;
  addrVt[21]=a_buildDP4;
  addripVt[0]=qi;addripVt[1]=addref;addripVt[2]=release;
  addripVt[3]=ip_buildSock;addripVt[4]=ip_buildAddress;
  addripVt[5]=ip_buildLocal;addripVt[6]=ip_getSock;
  addripVt[7]=ip_getLocal;addripVt[8]=ip_getAddress;
  factoryVt[0]=qi;factoryVt[1]=addref;factoryVt[2]=release;
  factoryVt[3]=fac_create;factoryVt[4]=fac_lock;}
int WINAPI DllMain(void*h,DWORD reason,void*r){(void)h;(void)reason;(void)r;initVts();return 1;}
LONG WINAPI DllCanUnloadNow(void){return S_OK;}
LONG WINAPI DllRegisterServer(void){return S_OK;}
LONG WINAPI DllUnregisterServer(void){return S_OK;}
LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*riid,void**ppv){
  Obj*f;int kind=0;initVts();
  if(eq16(clsid,CLSID_Client))kind=1;
  else if(eq16(clsid,CLSID_Server))kind=2;
  else if(eq16(clsid,CLSID_Peer))kind=3;
  else if(eq16(clsid,CLSID_Address))kind=4;
  else return CLASSNOTAVAILABLE;
  f=allocObj(5);if(!f)return E_OUTOFMEMORY;f->clsidKind=kind;
  {LONG hr=qi(&f->factory,riid,ppv);release(&f->factory);return hr;}}
LONG WINAPI DirectPlay8Create(const BYTE*clsid,const BYTE*riid,void**ppv,void*unk){
  Obj*f;void*fac=NULL;LONG hr;(void)unk;initVts();
  hr=DllGetClassObject(clsid,IID_IClassFactory,&fac);
  if(hr<0)return hr;
  f=own(fac);hr=fac_create(&f->factory,NULL,riid,ppv);
  release(&f->factory);return hr;}
