/* dplayx-shim: freestanding PE32 dplayx.dll (DirectPlay 4) replacement
   for Wine-on-wasm. DirectPlayCreate/EnumerateA/W, DllGetClassObject
   (CLSID_DirectPlay), IDirectPlay4A/W vt0-54, IDirectPlayLobby3A/W
   minimal. Real behaviour: local loopback session (host Open,
   CreatePlayer/Group, Send/SendEx to self/all/group queued to
   Receive with DPMSG system messages for create/destroy player,
   EnumPlayers/Groups/Sessions/Connections, caps, names/data,
   session desc). Honest gaps: no network transport (joining a
   remote session / EnumSessions finds only the local session,
   InitializeConnection to TCP/IP etc. is accepted but Open JOIN
   without a local host returns DPERR_NOSESSIONS), no lobby
   launched-app transport, no security/encryption. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned char BYTE; typedef unsigned short WORD; typedef void* HANDLE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
#define S_OK 0
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_POINTER ((LONG)0x80004003)
#define CLASSNOTAVAILABLE ((LONG)0x80040111)
#define DPERR(c) ((LONG)(0x88770000+(c)))
#define ERR_GENERIC DPERR(10)
#define ERR_INVALIDPARAMS DPERR(120)
#define ERR_INVALIDPLAYER DPERR(150)
#define ERR_INVALIDGROUP DPERR(140)
#define ERR_INVALIDOBJECT DPERR(130)
#define ERR_NOMESSAGES DPERR(190)
#define ERR_NOSESSIONS DPERR(220)
#define ERR_BUFFERTOOSMALL DPERR(40)
#define ERR_ALREADYINITIALIZED DPERR(20)
#define ERR_UNINITIALIZED DPERR(270)
#define ERR_NOTLOBBIED DPERR(180)
#define ERR_UNSUPPORTED DPERR(280)
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int slen(const char*s){int n=0;if(s)while(s[n])n++;return n;}
static void scopy(char*d,const char*s,int cap){int i=0;if(s)while(s[i]&&i<cap-1){d[i]=s[i];i++;}d[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;if(!a||!b)return 0;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
static void*alloc(DWORD n){void*p=HeapAlloc(GetProcessHeap(),0,n?n:1);if(p)z(p,(int)n);return p;}
static void afree(void*p){if(p)HeapFree(GetProcessHeap(),0,p);}
#define G(n,a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2) \
  static const BYTE n[16]={(BYTE)(a),(BYTE)(b),(BYTE)(c),(BYTE)(d),(BYTE)(e),(BYTE)(f),(BYTE)(g),(BYTE)(h),\
  (BYTE)(i),(BYTE)(j),(BYTE)(k),(BYTE)(l),(BYTE)(m),(BYTE)(n2),(BYTE)(o),(BYTE)(p2)}
G(IID_IUnknown,0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
G(IID_IClassFactory,1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46);
/* CLSID_DirectPlay d1eb6d20-8923-11d0-9d97-00a0c90a43cb */
G(CLSID_DirectPlay,0x20,0x6D,0xEB,0xD1,0x23,0x89,0xD0,0x11,0x9D,0x97,0x00,0xA0,0xC9,0x0A,0x43,0xCB);
/* CLSID_DirectPlayLobby 2fe8f810-b2a5-11d0-a787-0000f803abfc */
G(CLSID_DPLobby,0x10,0xF8,0xE8,0x2F,0xA5,0xB2,0xD0,0x11,0xA7,0x87,0x00,0x00,0xF8,0x03,0xAB,0xFC);
/* IID_IDirectPlay4A 5474a832-4510-11d2-a7a1-0000f875933c ; 4W = ...a833 */
G(IID_IDP4A,0x32,0xA8,0x74,0x54,0x10,0x45,0xD2,0x11,0xA7,0xA1,0x00,0x00,0xF8,0x75,0x93,0x3C);
G(IID_IDP4W,0x33,0xA8,0x74,0x54,0x10,0x45,0xD2,0x11,0xA7,0xA1,0x00,0x00,0xF8,0x75,0x93,0x3C);
/* IID_IDirectPlay3A 0faacad0-... approx family: accept a830/a831 too */
G(IID_IDP3A,0x30,0xA8,0x74,0x54,0x10,0x45,0xD2,0x11,0xA7,0xA1,0x00,0x00,0xF8,0x75,0x93,0x3C);
G(IID_IDP3W,0x31,0xA8,0x74,0x54,0x10,0x45,0xD2,0x11,0xA7,0xA1,0x00,0x00,0xF8,0x75,0x93,0x3C);
/* IID_IDirectPlayLobby3A 2e95c1c0-... family approx */
G(IID_IDPL3A,0xC0,0xC1,0x95,0x2E,0x0D,0xA7,0xD1,0x11,0xA7,0xA9,0x00,0x00,0xF8,0x75,0x93,0x3C);
G(IID_IDPL3W,0xC1,0xC1,0x95,0x2E,0x0D,0xA7,0xD1,0x11,0xA7,0xA9,0x00,0x00,0xF8,0x75,0x93,0x3C);
/* service providers: TCPIP 36e95ee0-8577-11cf-960c-0080c7534e82 etc. */
#define SPG(n,a) G(n,a,0x5E,0xE9,0x36,0x77,0x85,0xCF,0x11,0x96,0x0C,0x00,0x80,0xC7,0x53,0x4E,0x82)
G(SP_TCPIP,0xE0,0x5E,0xE9,0x36,0x77,0x85,0xCF,0x11,0x96,0x0C,0x00,0x80,0xC7,0x53,0x4E,0x82);
G(SP_IPX,0x60,0x0F,0x3E,0x81,0x77,0x85,0xCF,0x11,0x96,0x0C,0x00,0x80,0xC7,0x53,0x4E,0x82);
G(SP_MODEM,0x20,0x87,0xE5,0x44,0x77,0x85,0xCF,0x11,0x96,0x0C,0x00,0x80,0xC7,0x53,0x4E,0x82);
G(SP_SERIAL,0x60,0x68,0x1D,0x0F,0x77,0x85,0xCF,0x11,0x96,0x0C,0x00,0x80,0xC7,0x53,0x4E,0x82);

#define MAXP 32
#define MAXM 64
struct Ent{ DWORD id; int used,isGroup,local; char name[64]; char sname[64];
  BYTE*data; DWORD dataLen; DWORD flags,parent,owner; DWORD members[MAXP]; int nmem; };
struct Msg{ DWORD from,to,len; BYTE*data; };
struct DP{ void**vt; LONG ref; int wide,init,open,isHost;
  BYTE sp[16]; char sessName[64]; BYTE appGuid[16]; DWORD maxPlayers,curPlayers,sessFlags;
  struct Ent ents[MAXP]; DWORD nextId;
  struct Msg msgs[MAXM]; int mhead,mtail; };
static struct DP* g_local; /* the one local hosted session */
static void queueMsg(struct DP*d,DWORD from,DWORD to,const void*data,DWORD len){
  int nxt=(d->mtail+1)%MAXM; if(nxt==d->mhead)return;
  struct Msg*m=&d->msgs[d->mtail]; m->from=from;m->to=to;m->len=len;
  m->data=alloc(len?len:1); if(len)memcpy(m->data,data,len); d->mtail=nxt; }
static void sysMsg(struct DP*d,DWORD type,DWORD id){
  DWORD buf[8]; z(buf,sizeof buf); buf[0]=type; buf[1]=id; /* DPMSG_GENERIC+id */
  int i; for(i=0;i<MAXP;i++) if(d->ents[i].used&&!d->ents[i].isGroup&&d->ents[i].local)
    queueMsg(d,0,d->ents[i].id,buf,8); }
static struct Ent*findEnt(struct DP*d,DWORD id){int i;for(i=0;i<MAXP;i++)
  if(d->ents[i].used&&d->ents[i].id==id)return &d->ents[i];return 0;}
static struct Ent*newEnt(struct DP*d,int isGroup){int i;for(i=0;i<MAXP;i++)
  if(!d->ents[i].used){z(&d->ents[i],sizeof(struct Ent));d->ents[i].used=1;
    d->ents[i].isGroup=isGroup;d->ents[i].id=d->nextId++;return &d->ents[i];}return 0;}
/* DPNAME: dwSize,dwFlags,union lpszShortName,lpszLongName */
static void readName(struct DP*d,const void*nm,char*out,int cap){
  out[0]=0; if(!nm)return; const DWORD*w=nm; const void*p=(const void*)w[2];
  if(!p)return;
  if(d->wide){const WORD*s=p;int i=0;while(s[i]&&i<cap-1){out[i]=(char)s[i];i++;}out[i]=0;}
  else scopy(out,(const char*)p,cap); }
/* write DPNAME into caller buffer (name strings after struct) */
static LONG writeName(struct DP*d,struct Ent*e,void*buf,DWORD*len){
  DWORD need=16+(DWORD)(slen(e->name)+1)*(d->wide?2:1)+(DWORD)(slen(e->sname)+1)*(d->wide?2:1);
  if(!buf||!len||*len<need){ if(len)*len=need; return ERR_BUFFERTOOSMALL; }
  DWORD*w=buf; w[0]=16; w[1]=0;
  BYTE*p=(BYTE*)buf+16; w[2]=(DWORD)p;
  int i; if(d->wide){WORD*s=(WORD*)p;for(i=0;e->name[i];i++)s[i]=(WORD)e->name[i];s[i]=0;p+=(i+1)*2;}
  else{scopy((char*)p,e->name,64);p+=slen(e->name)+1;}
  w[3]=(DWORD)p;
  if(d->wide){WORD*s=(WORD*)p;for(i=0;e->sname[i];i++)s[i]=(WORD)e->sname[i];s[i]=0;}
  else scopy((char*)p,e->sname,64);
  *len=need; return S_OK; }
static void fillCaps(DWORD*c,DWORD size){
  DWORD tmp[24]; z(tmp,sizeof tmp);
  tmp[0]=size; tmp[1]=0x00000002|0x00000040; /* HOSTSUPPORTED|... */
  tmp[2]=0x10000; tmp[3]=0; tmp[4]=64; tmp[5]=0; tmp[6]=0; tmp[7]=0;
  tmp[8]=0; tmp[9]=0; tmp[10]=0; tmp[11]=1000; tmp[12]=0; tmp[13]=0;
  tmp[14]=0; tmp[15]=0; tmp[16]=0; tmp[17]=0; tmp[18]=0; tmp[19]=0;
  DWORD n=size<sizeof tmp?size:sizeof tmp; memcpy(c,tmp,n); }
static void fillSessDesc(struct DP*d,BYTE*buf,DWORD size){
  /* DPSESSIONDESC2: dwSize,dwFlags,guidInstance(16),guidApplication(16),
     dwMaxPlayers,dwCurrentPlayers,union lpszSessionName,union lpszPassword,
     dwReserved1,dwReserved2,dpUser1..4 */
  z(buf,size); DWORD*w=(DWORD*)buf; w[0]=size; w[1]=d->sessFlags;
  memcpy(buf+8,d->appGuid,16); memcpy(buf+24,d->appGuid,16);
  w[10]=d->maxPlayers; w[11]=d->curPlayers;
  if(size>=80){ BYTE*p=buf+80; w[12]=(DWORD)p; /* name after struct if room */
    if(size>80){ if(d->wide){WORD*s=(WORD*)p;int i;for(i=0;d->sessName[i]&&80+(i+1)*2<(int)size;i++)s[i]=(WORD)d->sessName[i];s[i]=0;}
      else scopy((char*)p,d->sessName,(int)size-80); } } }

static LONG WINAPI dpQI(struct DP*d,const BYTE*iid,void**out){
  if(!out)return E_POINTER; *out=0;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IDP4A)||eq16(iid,IID_IDP3A)){d->wide=0;}
  else if(eq16(iid,IID_IDP4W)||eq16(iid,IID_IDP3W)){d->wide=1;}
  else return E_NOINTERFACE;
  d->ref++; *out=d; return S_OK; }
static DWORD WINAPI dpAddRef(struct DP*d){return (DWORD)++d->ref;}
static DWORD WINAPI dpRelease(struct DP*d){LONG r=--d->ref;
  if(r<=0){ if(g_local==d)g_local=0; int i;for(i=0;i<MAXP;i++)afree(d->ents[i].data);
    for(i=0;i<MAXM;i++)afree(d->msgs[i].data); afree(d);} return (DWORD)(r<0?0:r); }
static LONG WINAPI dpAddPlayerToGroup(struct DP*d,DWORD g,DWORD p){
  struct Ent*ge=findEnt(d,g),*pe=findEnt(d,p);
  if(!ge||!ge->isGroup)return ERR_INVALIDGROUP; if(!pe||pe->isGroup)return ERR_INVALIDPLAYER;
  int i; for(i=0;i<ge->nmem;i++)if(ge->members[i]==p)return S_OK;
  if(ge->nmem<MAXP)ge->members[ge->nmem++]=p; return S_OK; }
static LONG WINAPI dpClose(struct DP*d){ if(!d->open)return ERR_UNINITIALIZED;
  d->open=0; if(g_local==d)g_local=0; return S_OK; }
static LONG WINAPI dpCreateGroup(struct DP*d,DWORD*id,const void*name,void*data,DWORD dlen,DWORD flags){
  if(!d->open)return ERR_UNINITIALIZED; if(!id)return ERR_INVALIDPARAMS;
  struct Ent*e=newEnt(d,1); if(!e)return ERR_GENERIC;
  readName(d,name,e->name,64); scopy(e->sname,e->name,64); e->flags=flags;
  if(data&&dlen){e->data=alloc(dlen);memcpy(e->data,data,dlen);e->dataLen=dlen;}
  *id=e->id; sysMsg(d,0x0003,e->id); return S_OK; } /* DPSYS_CREATEPLAYERORGROUP=3 */
static LONG WINAPI dpCreatePlayer(struct DP*d,DWORD*id,const void*name,HANDLE ev,void*data,DWORD dlen,DWORD flags){
  (void)ev; if(!d->open)return ERR_UNINITIALIZED; if(!id)return ERR_INVALIDPARAMS;
  struct Ent*e=newEnt(d,0); if(!e)return ERR_GENERIC;
  readName(d,name,e->name,64); scopy(e->sname,e->name,64); e->flags=flags; e->local=1;
  if(data&&dlen){e->data=alloc(dlen);memcpy(e->data,data,dlen);e->dataLen=dlen;}
  *id=e->id; d->curPlayers++; sysMsg(d,0x0003,e->id); return S_OK; }
static LONG WINAPI dpDeletePlayerFromGroup(struct DP*d,DWORD g,DWORD p){
  struct Ent*ge=findEnt(d,g); if(!ge||!ge->isGroup)return ERR_INVALIDGROUP;
  int i; for(i=0;i<ge->nmem;i++)if(ge->members[i]==p){
    ge->members[i]=ge->members[--ge->nmem]; return S_OK;} return ERR_INVALIDPLAYER; }
static LONG WINAPI dpDestroyEnt(struct DP*d,DWORD id,int isGroup){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup!=isGroup)
    return isGroup?ERR_INVALIDGROUP:ERR_INVALIDPLAYER;
  sysMsg(d,0x0005,id); /* DPSYS_DESTROYPLAYERORGROUP */
  if(!isGroup&&d->curPlayers)d->curPlayers--;
  afree(e->data); z(e,sizeof *e); return S_OK; }
static LONG WINAPI dpDestroyGroup(struct DP*d,DWORD id){return dpDestroyEnt(d,id,1);}
static LONG WINAPI dpDestroyPlayer(struct DP*d,DWORD id){return dpDestroyEnt(d,id,0);}
typedef LONG (WINAPI*EnumCb)(DWORD,DWORD,const void*,DWORD,void*);
static LONG enumEnts(struct DP*d,DWORD group,int wantGroup,EnumCb cb,void*ctx,DWORD flags){
  (void)flags; if(!cb)return ERR_INVALIDPARAMS;
  struct Ent*ge=group?findEnt(d,group):0;
  int i; for(i=0;i<MAXP;i++){struct Ent*e=&d->ents[i];
    if(!e->used||e->isGroup!=wantGroup)continue;
    if(ge){int j,found=0;for(j=0;j<ge->nmem;j++)if(ge->members[j]==e->id)found=1;
      if(!found)continue;}
    BYTE namebuf[256]; DWORD nl=sizeof namebuf; writeName(d,e,namebuf,&nl);
    if(!cb(e->id,e->isGroup?1:0,namebuf,e->flags,ctx))break; }
  return S_OK; }
static LONG WINAPI dpEnumGroupPlayers(struct DP*d,DWORD g,EnumCb cb,void*ctx,DWORD f){
  return enumEnts(d,g,0,cb,ctx,f); }
static LONG WINAPI dpEnumGroups(struct DP*d,DWORD g,EnumCb cb,void*ctx,DWORD f){
  return enumEnts(d,g,1,cb,ctx,f); }
static LONG WINAPI dpEnumPlayers(struct DP*d,DWORD g,EnumCb cb,void*ctx,DWORD f){
  return enumEnts(d,g,0,cb,ctx,f); }
typedef LONG (WINAPI*SessCb)(const void*,DWORD*,DWORD,void*);
static LONG WINAPI dpEnumSessions(struct DP*d,const void*desc,DWORD timeout,SessCb cb,void*ctx,DWORD flags){
  (void)desc;(void)timeout;(void)flags; if(!cb)return ERR_INVALIDPARAMS;
  if(g_local&&g_local->open){ BYTE buf[256]; fillSessDesc(g_local,buf,176);
    DWORD t=0; cb(buf,&t,1,ctx); }
  return S_OK; }
static LONG WINAPI dpGetCaps(struct DP*d,DWORD*c,DWORD flags){(void)flags;
  if(!c)return ERR_INVALIDPARAMS; fillCaps(c,c[0]?c[0]:96); return S_OK; }
static LONG getData(struct DP*d,DWORD id,void*buf,DWORD*len,int isGroup){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup!=isGroup)
    return isGroup?ERR_INVALIDGROUP:ERR_INVALIDPLAYER;
  if(!len)return ERR_INVALIDPARAMS;
  if(!buf||*len<e->dataLen){*len=e->dataLen;return ERR_BUFFERTOOSMALL;}
  if(e->dataLen)memcpy(buf,e->data,e->dataLen); *len=e->dataLen; return S_OK; }
static LONG WINAPI dpGetGroupData(struct DP*d,DWORD id,void*buf,DWORD*len,DWORD f){(void)f;return getData(d,id,buf,len,1);}
static LONG WINAPI dpGetPlayerData(struct DP*d,DWORD id,void*buf,DWORD*len,DWORD f){(void)f;return getData(d,id,buf,len,0);}
static LONG getName(struct DP*d,DWORD id,void*buf,DWORD*len,int isGroup){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup!=isGroup)
    return isGroup?ERR_INVALIDGROUP:ERR_INVALIDPLAYER;
  return writeName(d,e,buf,len); }
static LONG WINAPI dpGetGroupName(struct DP*d,DWORD id,void*buf,DWORD*len){return getName(d,id,buf,len,1);}
static LONG WINAPI dpGetPlayerName(struct DP*d,DWORD id,void*buf,DWORD*len){return getName(d,id,buf,len,0);}
static LONG WINAPI dpGetMessageCount(struct DP*d,DWORD id,DWORD*count){
  if(!count)return ERR_INVALIDPARAMS; int n=0,i=d->mhead;
  while(i!=d->mtail){ if(d->msgs[i].to==id)n++; i=(i+1)%MAXM; }
  *count=(DWORD)n; return S_OK; }
static LONG WINAPI dpGetPlayerAddress(struct DP*d,DWORD id,void*buf,DWORD*len){
  (void)id; if(!len)return ERR_INVALIDPARAMS;
  if(!buf||*len<16){*len=16;return ERR_BUFFERTOOSMALL;}
  z(buf,16); memcpy(buf,SP_TCPIP,16); *len=16; return S_OK; }
static LONG WINAPI dpGetPlayerCaps(struct DP*d,DWORD id,DWORD*c,DWORD f){
  (void)f; if(!findEnt(d,id))return ERR_INVALIDPLAYER;
  if(!c)return ERR_INVALIDPARAMS; fillCaps(c,c[0]?c[0]:96); return S_OK; }
static LONG WINAPI dpGetSessionDesc(struct DP*d,void*buf,DWORD*len){
  if(!d->open)return ERR_UNINITIALIZED; if(!len)return ERR_INVALIDPARAMS;
  if(!buf||*len<176){*len=176;return ERR_BUFFERTOOSMALL;}
  fillSessDesc(d,buf,176); *len=176; return S_OK; }
static LONG WINAPI dpInitialize(struct DP*d,const BYTE*sp){
  if(d->init)return ERR_ALREADYINITIALIZED;
  if(sp)memcpy(d->sp,sp,16); d->init=1; return S_OK; }
static LONG WINAPI dpOpen(struct DP*d,const void*desc,DWORD flags){
  if(d->open)return ERR_ALREADYINITIALIZED;
  const BYTE*b=desc; const DWORD*w=desc;
  if(desc&&w[0]>=80){ d->sessFlags=w[1]; memcpy(d->appGuid,b+24,16);
    d->maxPlayers=w[10];
    const void*nm=(const void*)w[12];
    if(nm){ if(d->wide){const WORD*s=nm;int i=0;while(s[i]&&i<63){d->sessName[i]=(char)s[i];i++;}d->sessName[i]=0;}
      else scopy(d->sessName,(const char*)nm,64); } }
  if(flags&0x00000002){ /* DPOPEN_CREATE */
    d->isHost=1; d->open=1; d->init=1; g_local=d; return S_OK; }
  /* JOIN: only the local hosted session is reachable */
  if(g_local&&g_local!=d&&g_local->open){ d->open=1; d->init=1; return S_OK; }
  return ERR_NOSESSIONS; }
static LONG WINAPI dpReceive(struct DP*d,DWORD*from,DWORD*to,DWORD flags,void*buf,DWORD*len){
  (void)flags; if(!len)return ERR_INVALIDPARAMS;
  int i=d->mhead,found=-1;
  while(i!=d->mtail){ if(!to||!*to||d->msgs[i].to==*to){found=i;break;} i=(i+1)%MAXM; }
  if(found<0)return ERR_NOMESSAGES;
  struct Msg*m=&d->msgs[found];
  if(!buf||*len<m->len){*len=m->len;return ERR_BUFFERTOOSMALL;}
  if(from)*from=m->from; if(to)*to=m->to;
  if(m->len)memcpy(buf,m->data,m->len); *len=m->len;
  afree(m->data); m->data=0;
  /* compact: shift queue down to found */
  int j=found; while(j!=d->mhead){int prev=(j+MAXM-1)%MAXM;d->msgs[j]=d->msgs[prev];j=prev;}
  d->mhead=(d->mhead+1)%MAXM; return S_OK; }
static LONG doSend(struct DP*d,DWORD from,DWORD to,const void*data,DWORD len){
  if(!d->open)return ERR_UNINITIALIZED;
  if(to==0){ /* DPID_ALLPLAYERS */
    int i; for(i=0;i<MAXP;i++)if(d->ents[i].used&&!d->ents[i].isGroup&&d->ents[i].local)
      queueMsg(d,from,d->ents[i].id,data,len);
    return S_OK; }
  struct Ent*e=findEnt(d,to);
  if(!e)return ERR_INVALIDPLAYER;
  if(e->isGroup){int i;for(i=0;i<e->nmem;i++)queueMsg(d,from,e->members[i],data,len);}
  else queueMsg(d,from,to,data,len);
  return S_OK; }
static LONG WINAPI dpSend(struct DP*d,DWORD from,DWORD to,DWORD flags,const void*data,DWORD len){
  (void)flags; return doSend(d,from,to,data,len); }
static LONG setData(struct DP*d,DWORD id,const void*data,DWORD len,int isGroup){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup!=isGroup)
    return isGroup?ERR_INVALIDGROUP:ERR_INVALIDPLAYER;
  afree(e->data); e->data=0; e->dataLen=len;
  if(data&&len){e->data=alloc(len);memcpy(e->data,data,len);} return S_OK; }
static LONG WINAPI dpSetGroupData(struct DP*d,DWORD id,void*data,DWORD len,DWORD f){(void)f;return setData(d,id,data,len,1);}
static LONG WINAPI dpSetPlayerData(struct DP*d,DWORD id,void*data,DWORD len,DWORD f){(void)f;return setData(d,id,data,len,0);}
static LONG setName(struct DP*d,DWORD id,const void*name,int isGroup){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup!=isGroup)
    return isGroup?ERR_INVALIDGROUP:ERR_INVALIDPLAYER;
  readName(d,name,e->name,64); scopy(e->sname,e->name,64); return S_OK; }
static LONG WINAPI dpSetGroupName(struct DP*d,DWORD id,const void*name){return setName(d,id,name,1);}
static LONG WINAPI dpSetPlayerName(struct DP*d,DWORD id,const void*name){return setName(d,id,name,0);}
static LONG WINAPI dpSetSessionDesc(struct DP*d,const void*desc,DWORD flags){
  (void)flags; if(!d->open)return ERR_UNINITIALIZED;
  if(desc){const DWORD*w=desc; d->sessFlags=w[1]; d->maxPlayers=w[10];}
  return S_OK; }
static LONG WINAPI dpAddGroupToGroup(struct DP*d,DWORD parent,DWORD child){
  struct Ent*p=findEnt(d,parent),*c=findEnt(d,child);
  if(!p||!p->isGroup||!c||!c->isGroup)return ERR_INVALIDGROUP;
  c->parent=parent; return dpAddPlayerToGroup(d,parent,child); }
static LONG WINAPI dpCreateGroupInGroup(struct DP*d,DWORD parent,DWORD*id,const void*name,void*data,DWORD len,DWORD flags){
  LONG hr=dpCreateGroup(d,id,name,data,len,flags);
  if(hr==S_OK){struct Ent*e=findEnt(d,*id); if(e)e->parent=parent;}
  return hr; }
static LONG WINAPI dpDeleteGroupFromGroup(struct DP*d,DWORD parent,DWORD child){
  struct Ent*c=findEnt(d,child); if(c)c->parent=0;
  return dpDeletePlayerFromGroup(d,parent,child); }
typedef LONG (WINAPI*ConnCb)(const BYTE*,void*,DWORD,const void*,DWORD,void*);
static LONG WINAPI dpEnumConnections(struct DP*d,const BYTE*app,ConnCb cb,void*ctx,DWORD flags){
  (void)app;(void)flags; if(!cb)return ERR_INVALIDPARAMS;
  static const char*names[4]={"TCP/IP Connection For DirectPlay","IPX Connection For DirectPlay",
    "Modem Connection For DirectPlay","Serial Connection For DirectPlay"};
  const BYTE*sps[4]={SP_TCPIP,SP_IPX,SP_MODEM,SP_SERIAL};
  int i; for(i=0;i<4;i++){ BYTE namebuf[128]; z(namebuf,sizeof namebuf);
    DWORD*w=(DWORD*)namebuf; w[0]=16; BYTE*p=namebuf+16; w[2]=(DWORD)p;
    if(d->wide){WORD*s=(WORD*)p;int j;for(j=0;names[i][j];j++)s[j]=(WORD)names[i][j];s[j]=0;}
    else scopy((char*)p,names[i],100);
    if(!cb(sps[i],0,0,namebuf,0,ctx))break; }
  return S_OK; }
static LONG WINAPI dpEnumGroupsInGroup(struct DP*d,DWORD g,EnumCb cb,void*ctx,DWORD f){
  (void)g; return enumEnts(d,0,1,cb,ctx,f); }
static LONG WINAPI dpGetGroupConnectionSettings(struct DP*d,DWORD flags,DWORD id,void*buf,DWORD*len){
  (void)flags;(void)id;(void)buf; if(len)*len=0; return ERR_UNSUPPORTED; }
static LONG WINAPI dpInitializeConnection(struct DP*d,const void*addr,DWORD flags){
  (void)flags; if(d->init)return ERR_ALREADYINITIALIZED;
  if(addr)memcpy(d->sp,addr,16); d->init=1; return S_OK; }
static LONG WINAPI dpSecureOpen(struct DP*d,const void*desc,DWORD flags,const void*sec,const void*cred){
  (void)sec;(void)cred; return dpOpen(d,desc,flags); }
static LONG WINAPI dpSendChatMessage(struct DP*d,DWORD from,DWORD to,DWORD flags,const void*chat){
  (void)flags; if(!chat)return ERR_INVALIDPARAMS;
  const DWORD*w=chat; const void*msg=(const void*)w[2];
  char buf[256]; buf[0]=0;
  if(msg){ if(d->wide){const WORD*s=msg;int i=0;while(s[i]&&i<255){buf[i]=(char)s[i];i++;}buf[i]=0;}
    else scopy(buf,(const char*)msg,256); }
  return doSend(d,from,to,buf,(DWORD)slen(buf)+1); }
static LONG WINAPI dpSetGroupConnectionSettings(struct DP*d,DWORD flags,DWORD id,const void*settings){
  (void)flags;(void)id;(void)settings; return ERR_UNSUPPORTED; }
static LONG WINAPI dpStartSession(struct DP*d,DWORD flags,DWORD id){
  (void)flags;(void)id; return d->open?S_OK:ERR_UNINITIALIZED; }
static LONG WINAPI dpGetGroupFlags(struct DP*d,DWORD id,DWORD*flags){
  struct Ent*e=findEnt(d,id); if(!e||!e->isGroup)return ERR_INVALIDGROUP;
  if(!flags)return ERR_INVALIDPARAMS; *flags=e->flags; return S_OK; }
static LONG WINAPI dpGetGroupParent(struct DP*d,DWORD id,DWORD*parent){
  struct Ent*e=findEnt(d,id); if(!e||!e->isGroup)return ERR_INVALIDGROUP;
  if(!parent)return ERR_INVALIDPARAMS; *parent=e->parent; return S_OK; }
static LONG WINAPI dpGetPlayerAccount(struct DP*d,DWORD id,DWORD flags,void*buf,DWORD*len){
  (void)id;(void)flags;(void)buf; if(len)*len=0; return ERR_UNSUPPORTED; }
static LONG WINAPI dpGetPlayerFlags(struct DP*d,DWORD id,DWORD*flags){
  struct Ent*e=findEnt(d,id); if(!e||e->isGroup)return ERR_INVALIDPLAYER;
  if(!flags)return ERR_INVALIDPARAMS; *flags=e->flags; return S_OK; }
static LONG WINAPI dpGetGroupOwner(struct DP*d,DWORD id,DWORD*owner){
  struct Ent*e=findEnt(d,id); if(!e||!e->isGroup)return ERR_INVALIDGROUP;
  if(!owner)return ERR_INVALIDPARAMS; *owner=e->owner; return S_OK; }
static LONG WINAPI dpSetGroupOwner(struct DP*d,DWORD id,DWORD owner){
  struct Ent*e=findEnt(d,id); if(!e||!e->isGroup)return ERR_INVALIDGROUP;
  e->owner=owner; return S_OK; }
static LONG WINAPI dpSendEx(struct DP*d,DWORD from,DWORD to,DWORD flags,const void*data,DWORD len,
    DWORD prio,DWORD timeout,void*ctx,DWORD*msgId){
  (void)flags;(void)prio;(void)timeout;(void)ctx;
  if(msgId)*msgId=GetTickCount();
  return doSend(d,from,to,data,len); }
static LONG WINAPI dpGetMessageQueue(struct DP*d,DWORD from,DWORD to,DWORD flags,DWORD*numMsgs,DWORD*numBytes){
  (void)from;(void)flags; int n=0; DWORD bytes=0; int i=d->mhead;
  while(i!=d->mtail){ if(!to||d->msgs[i].to==to){n++;bytes+=d->msgs[i].len;} i=(i+1)%MAXM; }
  if(numMsgs)*numMsgs=(DWORD)n; if(numBytes)*numBytes=bytes; return S_OK; }
static LONG WINAPI dpCancelMessage(struct DP*d,DWORD msgId,DWORD flags){
  (void)msgId;(void)flags; return ERR_UNSUPPORTED; }
static LONG WINAPI dpCancelPriority(struct DP*d,DWORD minPrio,DWORD maxPrio,DWORD flags){
  (void)minPrio;(void)maxPrio;(void)flags; return ERR_UNSUPPORTED; }
static void* dpVt[55];
static void initVt(void){ static int done; if(done)return; done=1;
  void*f[]={(void*)dpQI,(void*)dpAddRef,(void*)dpRelease,
   (void*)dpAddPlayerToGroup,(void*)dpClose,(void*)dpCreateGroup,(void*)dpCreatePlayer,
   (void*)dpDeletePlayerFromGroup,(void*)dpDestroyGroup,(void*)dpDestroyPlayer,
   (void*)dpEnumGroupPlayers,(void*)dpEnumGroups,(void*)dpEnumPlayers,(void*)dpEnumSessions,
   (void*)dpGetCaps,(void*)dpGetGroupData,(void*)dpGetGroupName,(void*)dpGetMessageCount,
   (void*)dpGetPlayerAddress,(void*)dpGetPlayerCaps,(void*)dpGetPlayerData,(void*)dpGetPlayerName,
   (void*)dpGetSessionDesc,(void*)dpInitialize,(void*)dpOpen,(void*)dpReceive,(void*)dpSend,
   (void*)dpSetGroupData,(void*)dpSetGroupName,(void*)dpSetPlayerData,(void*)dpSetPlayerName,
   (void*)dpSetSessionDesc,(void*)dpAddGroupToGroup,(void*)dpCreateGroupInGroup,
   (void*)dpDeleteGroupFromGroup,(void*)dpEnumConnections,(void*)dpEnumGroupsInGroup,
   (void*)dpGetGroupConnectionSettings,(void*)dpInitializeConnection,(void*)dpSecureOpen,
   (void*)dpSendChatMessage,(void*)dpSetGroupConnectionSettings,(void*)dpStartSession,
   (void*)dpGetGroupFlags,(void*)dpGetGroupParent,(void*)dpGetPlayerAccount,(void*)dpGetPlayerFlags,
   (void*)dpGetGroupOwner,(void*)dpSetGroupOwner,(void*)dpSendEx,(void*)dpGetMessageQueue,
   (void*)dpCancelMessage,(void*)dpCancelPriority};
  int i; for(i=0;i<55;i++)dpVt[i]=f[i]; }
static struct DP* newDP(int wide){ initVt(); struct DP*d=alloc(sizeof *d);
  if(!d)return 0; d->vt=dpVt; d->ref=1; d->wide=wide; d->nextId=100; return d; }

/* lobby minimal */
struct Lobby{ void**vt; LONG ref; int wide; };
static LONG WINAPI lobQI(struct Lobby*l,const BYTE*iid,void**out){
  if(!out)return E_POINTER; *out=0;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IDPL3A))l->wide=0;
  else if(eq16(iid,IID_IDPL3W))l->wide=1;
  else return E_NOINTERFACE;
  l->ref++; *out=l; return S_OK; }
static DWORD WINAPI lobAddRef(struct Lobby*l){return (DWORD)++l->ref;}
static DWORD WINAPI lobRelease(struct Lobby*l){LONG r=--l->ref; if(r<=0)afree(l); return (DWORD)(r<0?0:r);}
static LONG WINAPI lobConnect(struct Lobby*l,DWORD flags,void**dp,void*unk){
  (void)flags;(void)unk; if(!dp)return E_POINTER;
  struct DP*d=newDP(l->wide); if(!d)return E_INVALIDARG; *dp=d; return S_OK; }
static LONG WINAPI lobCreateAddress(struct Lobby*l,const BYTE*sp,const BYTE*type,
    const void*data,DWORD dlen,void*addr,DWORD*alen){
  (void)sp;(void)type; if(!alen)return E_POINTER;
  DWORD need=16+dlen; if(!addr||*alen<need){*alen=need;return ERR_BUFFERTOOSMALL;}
  z(addr,need); if(data&&dlen)memcpy((BYTE*)addr+16,data,dlen); *alen=need; return S_OK; }
static LONG WINAPI lobEnumAddress(struct Lobby*l,void*cb,const BYTE*sp,void*ctx,DWORD flags){
  (void)cb;(void)sp;(void)ctx;(void)flags; return S_OK; }
static LONG WINAPI lobEnumAddressTypes(struct Lobby*l,void*cb,const BYTE*sp,void*ctx,DWORD flags){
  (void)cb;(void)sp;(void)ctx;(void)flags; return S_OK; }
static LONG WINAPI lobEnumLocalApplications(struct Lobby*l,void*cb,void*ctx,DWORD flags){
  (void)cb;(void)ctx;(void)flags; return S_OK; }
static LONG WINAPI lobGetConnectionSettings(struct Lobby*l,DWORD appId,void*buf,DWORD*len,DWORD flags){
  (void)appId;(void)buf;(void)flags; if(len)*len=0; return ERR_NOTLOBBIED; }
static LONG WINAPI lobReceiveLobbyMessage(struct Lobby*l,DWORD flags,DWORD*appId,void*buf,DWORD*len){
  (void)flags;(void)appId;(void)buf; if(len)*len=0; return ERR_NOMESSAGES; }
static LONG WINAPI lobRegisterApplication(struct Lobby*l,DWORD flags,const void*desc){
  (void)flags;(void)desc; return S_OK; }
static LONG WINAPI lobRunApplication(struct Lobby*l,DWORD flags,DWORD*appId,const void*conn,HANDLE ev){
  (void)flags;(void)conn;(void)ev; if(appId)*appId=0; return ERR_UNSUPPORTED; }
static LONG WINAPI lobSendLobbyMessage(struct Lobby*l,DWORD flags,DWORD appId,const void*data,DWORD len){
  (void)flags;(void)appId;(void)data;(void)len; return ERR_NOTLOBBIED; }
static LONG WINAPI lobSetConnectionSettings(struct Lobby*l,DWORD appId,DWORD flags,const void*settings){
  (void)appId;(void)flags;(void)settings; return ERR_NOTLOBBIED; }
static LONG WINAPI lobSetLobbyMessageEvent(struct Lobby*l,DWORD flags,DWORD appId,HANDLE ev){
  (void)flags;(void)appId;(void)ev; return S_OK; }
static LONG WINAPI lobUnregisterApplication(struct Lobby*l,DWORD flags,const BYTE*guid){
  (void)flags;(void)guid; return S_OK; }
static LONG WINAPI lobWaitForConnectionSettings(struct Lobby*l,DWORD flags){
  (void)flags; return ERR_NOTLOBBIED; }
static void* lobVt[20];
static struct Lobby* newLobby(int wide){ static int done;
  if(!done){done=1; void*f[]={(void*)lobQI,(void*)lobAddRef,(void*)lobRelease,
   (void*)lobConnect,(void*)lobCreateAddress,(void*)lobEnumAddress,(void*)lobEnumAddressTypes,
   (void*)lobEnumLocalApplications,(void*)lobGetConnectionSettings,(void*)lobReceiveLobbyMessage,
   (void*)lobRegisterApplication,(void*)lobRunApplication,(void*)lobSendLobbyMessage,
   (void*)lobSetConnectionSettings,(void*)lobSetLobbyMessageEvent,(void*)lobUnregisterApplication,
   (void*)lobWaitForConnectionSettings,(void*)lobConnect,(void*)lobConnect,(void*)lobConnect};
   int i;for(i=0;i<20;i++)lobVt[i]=f[i];}
  struct Lobby*l=alloc(sizeof *l); if(!l)return 0; l->vt=lobVt; l->ref=1; l->wide=wide; return l; }

/* class factory */
struct Factory{ void**vt; LONG ref; int kind; };
static LONG WINAPI facQI(struct Factory*f,const BYTE*iid,void**out){
  if(!out)return E_POINTER; *out=0;
  if(!eq16(iid,IID_IUnknown)&&!eq16(iid,IID_IClassFactory))return E_NOINTERFACE;
  f->ref++; *out=f; return S_OK; }
static DWORD WINAPI facAddRef(struct Factory*f){return (DWORD)++f->ref;}
static DWORD WINAPI facRelease(struct Factory*f){LONG r=--f->ref; if(r<=0)afree(f); return (DWORD)(r<0?0:r);}
static LONG WINAPI facCreate(struct Factory*f,void*outer,const BYTE*iid,void**out){
  (void)outer; if(!out)return E_POINTER; *out=0;
  if(f->kind==0){ struct DP*d=newDP(0); if(!d)return E_INVALIDARG;
    LONG hr=dpQI(d,iid,out); dpRelease(d); return hr; }
  struct Lobby*l=newLobby(0); if(!l)return E_INVALIDARG;
  LONG hr=lobQI(l,iid,out); lobRelease(l); return hr; }
static LONG WINAPI facLock(struct Factory*f,BOOL lock){(void)f;(void)lock;return S_OK;}
static void* facVt[5];
LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*iid,void**out){
  if(!clsid||!out)return E_POINTER; *out=0;
  int kind; if(eq16(clsid,CLSID_DirectPlay))kind=0;
  else if(eq16(clsid,CLSID_DPLobby))kind=1; else return CLASSNOTAVAILABLE;
  static int done; if(!done){done=1;facVt[0]=(void*)facQI;facVt[1]=(void*)facAddRef;
    facVt[2]=(void*)facRelease;facVt[3]=(void*)facCreate;facVt[4]=(void*)facLock;}
  struct Factory*f=alloc(sizeof *f); if(!f)return E_INVALIDARG;
  f->vt=facVt; f->ref=1; f->kind=kind;
  LONG hr=facQI(f,iid,out); facRelease(f); return hr; }
LONG WINAPI DllCanUnloadNow(void){return 1;}
LONG WINAPI DllRegisterServer(void){return S_OK;}
LONG WINAPI DllUnregisterServer(void){return S_OK;}
LONG WINAPI DirectPlayCreate(const BYTE*sp,void**dp,void*unk){
  (void)unk; if(!dp)return E_POINTER; *dp=0;
  struct DP*d=newDP(0); if(!d)return E_INVALIDARG;
  if(sp){memcpy(d->sp,sp,16); d->init=1;}
  *dp=d; return S_OK; }
typedef LONG (WINAPI*EnumSPCb)(const BYTE*,const char*,DWORD,void*);
LONG WINAPI DirectPlayEnumerateA(EnumSPCb cb,void*ctx){
  if(!cb)return E_INVALIDARG;
  static const char*names[4]={"TCP/IP Connection For DirectPlay","IPX Connection For DirectPlay",
    "Modem Connection For DirectPlay","Serial Connection For DirectPlay"};
  const BYTE*sps[4]={SP_TCPIP,SP_IPX,SP_MODEM,SP_SERIAL};
  int i; for(i=0;i<4;i++) if(!cb(sps[i],names[i],1,ctx))break;
  return S_OK; }
typedef LONG (WINAPI*EnumSPCbW)(const BYTE*,const WORD*,DWORD,void*);
LONG WINAPI DirectPlayEnumerateW(EnumSPCbW cb,void*ctx){
  if(!cb)return E_INVALIDARG;
  static const char*names[4]={"TCP/IP Connection For DirectPlay","IPX Connection For DirectPlay",
    "Modem Connection For DirectPlay","Serial Connection For DirectPlay"};
  const BYTE*sps[4]={SP_TCPIP,SP_IPX,SP_MODEM,SP_SERIAL};
  int i,j; for(i=0;i<4;i++){ WORD w[64]; for(j=0;names[i][j];j++)w[j]=(WORD)names[i][j]; w[j]=0;
    if(!cb(sps[i],w,1,ctx))break; }
  return S_OK; }
LONG WINAPI DirectPlayLobbyCreateA(const BYTE*sp,void**lobby,void*unk,const void*data,DWORD dlen){
  (void)sp;(void)unk;(void)data;(void)dlen; if(!lobby)return E_POINTER;
  struct Lobby*l=newLobby(0); if(!l)return E_INVALIDARG; *lobby=l; return S_OK; }
LONG WINAPI DirectPlayLobbyCreateW(const BYTE*sp,void**lobby,void*unk,const void*data,DWORD dlen){
  (void)sp;(void)unk;(void)data;(void)dlen; if(!lobby)return E_POINTER;
  struct Lobby*l=newLobby(1); if(!l)return E_INVALIDARG; *lobby=l; return S_OK; }
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void*res){(void)h;(void)reason;(void)res;return 1;}
