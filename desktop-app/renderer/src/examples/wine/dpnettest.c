/* dpnet test: DirectPlay8 acceptance test (DllGetClassObject
 * Client/Server/Peer/Address, EnumServiceProviders, Initialize,
 * Host + CREATE_PLAYER callback, application desc, peer info,
 * groups create/add/enum/info/context/destroy, loopback SendTo
 * self/all/group with RECEIVE callback, caps/SP caps, connection
 * info, local host addresses, address components/URL/IP build-get,
 * honest Connect/EnumHosts/client-Send errors, PERF QI/caps loop).
 * Vtable slots verified against MinGW dplay8.h/dpaddr.h:
 * Client Initialize=3 EnumSP=4 EnumHosts=5 Cancel=6 Connect=7
 * Send=8 GetSendQueueInfo=9 GetAppDesc=10 SetClientInfo=11
 * GetServerInfo=12 GetServerAddress=13 Close=14 GetCaps=16;
 * Server GetClientInfo=9 GetLocalHostAddresses=11 Host=13
 * SendTo=14 CreateGroup=15 DestroyGroup=16 AddPlayerToGroup=17
 * RemovePlayerFromGroup=18 GetGroupInfo=20 EnumPlayersAndGroups=21
 * EnumGroupMembers=22 DestroyClient=24 GetPlayerContext=26
 * GetGroupContext=27 GetConnectionInfo=32;
 * Peer Connect=6 SendTo=7 Host=9 SetPeerInfo=20 GetPeerInfo=21
 * GetPeerAddress=22 EnumHosts=25 TerminateSession=36;
 * Address BuildFromURLW=3 Duplicate=5 SetEqual=6 IsEqual=7
 * Clear=8 GetURLW=9 GetSP=11 GetUserData=12 SetUserData=14
 * GetNumComponents=15 GetComponentByName=16 GetComponentByIndex=17
 * AddComponent=18; AddressIP BuildAddress=4 BuildLocalAddress=5
 * GetSockAddress=6 GetAddress=8.
 * Honest scope: shim has no network transport yet. Self-contained,
 * dynamic LoadLibrary. */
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
  out_s("dpnet: "); out_s(what); out_s(ok?" PASS":" FAIL");
  if(note){out_s(" ");out_s(note);} out_s("\n");
  if(ok)g_pass++; else g_fail++; }
static void report_hr(const char *what,long hr){
  out_s("dpnet: "); out_s(what); out_s(hr>=0?" PASS hr=":" FAIL hr=");
  out_x((unsigned long)hr); out_s("\n"); if(hr>=0)g_pass++; else g_fail++; }
static int result(void){ out_s("RESULT dpnet pass="); out_i(g_pass);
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
int memcmp(const void *a,const void *b,unsigned n){ const unsigned char *x=a,*y=b; while(n--){ if(*x!=*y)return *x-*y; x++;y++; } return 0; }
void _start(void){ ExitProcess((UINT)main()); }
#endif
typedef long (WINAPI *FGetClass)(const void*,const void*,Obj*);
typedef long (WINAPI *FQI)(Obj,const void*,Obj*);
typedef long (WINAPI *FCreate)(Obj,Obj,const void*,Obj*);
typedef long (WINAPI *FInit)(Obj,void*,void*,DWORD);
typedef long (WINAPI *FEnumSP)(Obj,const void*,const void*,void*,DWORD*,DWORD*,DWORD);
typedef long (WINAPI *FHost)(Obj,const void*,void*,DWORD,void*,void*,void*,DWORD);
typedef long (WINAPI *FSendTo)(Obj,DWORD,const void*,DWORD,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FGetBuf)(Obj,void*,DWORD*,DWORD);
typedef long (WINAPI *FSetInfo)(Obj,const void*,void*,DWORD*,DWORD);
typedef long (WINAPI *FGetInfo4)(Obj,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FCreateGroup)(Obj,const void*,void*,void*,DWORD*,DWORD);
typedef long (WINAPI *FGroupOp)(Obj,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FGroupOp2)(Obj,DWORD,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FAddGroup)(Obj,DWORD,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FEnumPG)(Obj,DWORD*,DWORD*,DWORD);
typedef long (WINAPI *FEnumGM)(Obj,DWORD,DWORD*,DWORD*,DWORD);
typedef long (WINAPI *FGetAddr)(Obj,DWORD,Obj*,DWORD);
typedef long (WINAPI *FLocalAddrs)(Obj,Obj*,DWORD*,DWORD);
typedef long (WINAPI *FGetCaps)(Obj,void*,DWORD);
typedef long (WINAPI *FSetSPCaps)(Obj,const void*,const void*,DWORD);
typedef long (WINAPI *FConnInfo)(Obj,DWORD,void*,DWORD);
typedef long (WINAPI *FQueue)(Obj,DWORD,DWORD*,DWORD*,DWORD);
typedef long (WINAPI *FClose)(Obj,DWORD);
typedef long (WINAPI *FCancel)(Obj,DWORD,DWORD);
typedef long (WINAPI *FClientConnect)(Obj,const void*,Obj,Obj,void*,void*,const void*,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FClientSend)(Obj,const void*,DWORD,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FEnumHosts)(Obj,void*,Obj,Obj,void*,DWORD,DWORD,DWORD,DWORD,void*,DWORD*,DWORD);
typedef long (WINAPI *FTerminate)(Obj,void*,DWORD,DWORD);
typedef long (WINAPI *FDestroyClient)(Obj,DWORD,const void*,DWORD,DWORD);
typedef long (WINAPI *FGetCtx)(Obj,DWORD,void**,DWORD);
typedef long (WINAPI *FAddrURL)(Obj,const WCHAR*);
typedef long (WINAPI *FAddrGetURL)(Obj,WCHAR*,DWORD*);
typedef long (WINAPI *FAddrDup)(Obj,Obj*);
typedef long (WINAPI *FAddrEq)(Obj,Obj);
typedef long (WINAPI *FAddrClear)(Obj);
typedef long (WINAPI *FAddrSP)(Obj,void*);
typedef long (WINAPI *FAddrUserGet)(Obj,void*,DWORD*);
typedef long (WINAPI *FAddrUserSet)(Obj,const void*,DWORD);
typedef long (WINAPI *FAddrNum)(Obj,DWORD*);
typedef long (WINAPI *FAddrByName)(Obj,const WCHAR*,void*,DWORD*,DWORD*);
typedef long (WINAPI *FAddrByIndex)(Obj,DWORD,WCHAR*,DWORD*,void*,DWORD*,DWORD*);
typedef long (WINAPI *FAddrAdd)(Obj,const WCHAR*,const void*,DWORD,DWORD);
typedef long (WINAPI *FIPBuild)(Obj,const WCHAR*,WORD);
typedef long (WINAPI *FIPBuildLocal)(Obj,const void*,WORD);
typedef long (WINAPI *FIPGet)(Obj,WCHAR*,DWORD*,WORD*);
typedef long (WINAPI *FIPSock)(Obj,void*,DWORD*);
static const BYTE IID_IUnknown_[16]={0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const BYTE IID_IClassFactory_[16]={1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const BYTE CLSID_Client[16]={0xC6,0x1D,0x3F,0x74,0xBA,0x5A,0x9F,0x42,0x8B,0xDF,0xC5,0x4D,0x03,0x25,0x3D,0xC2};
static const BYTE CLSID_Server[16]={0x1B,0x5E,0x82,0xDA,0x30,0x68,0xD7,0x43,0x83,0x5D,0x0B,0x5A,0xD8,0x29,0x56,0xA2};
static const BYTE CLSID_Peer[16]={0x4D,0x48,0x6F,0x28,0x5E,0x37,0x58,0x44,0xA2,0x72,0xB1,0x38,0xE2,0xF8,0x0A,0x6A};
static const BYTE CLSID_Address[16]={0x23,0x95,0x4A,0x93,0xCA,0xA3,0xC5,0x4B,0xAD,0xA0,0xD6,0xD9,0x5D,0x97,0x94,0x21};
static const BYTE IID_Client[16]={0xCD,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11};
static const BYTE IID_Server[16]={0xCE,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11};
static const BYTE IID_Peer[16]={0xCF,0xDA,0x02,0x51,0x1B,0x24,0xD3,0x11,0xAE,0xA7,0,0x60,0x97,0xB0,0x14,0x11};
static const BYTE IID_Address[16]={0x00,0x33,0x78,0x83,0x63,0x40,0x8A,0x4C,0x9D,0xB3,0x82,0x83,0x0A,0x7F,0xEB,0x31};
static const BYTE IID_AddressIP[16]={0x90,0xD9,0xA0,0xE5,0xAD,0x2B,0x0B,0x43,0x87,0xDA,0xA1,0x42,0xCF,0x75,0xDE,0x58};
static const BYTE CLSID_TCPIP[16]={0xA0,0x7B,0xFE,0xEB,0x8D,0x62,0xD2,0x11,0xAE,0x0F,0,0x60,0x97,0xB0,0x14,0x11};
static int g_createPlayer,g_createGroup,g_recv; static DWORD g_localId,g_groupId;
static char g_recvData[64]; static DWORD g_recvSize,g_recvSender;
static long WINAPI handler(void *ctx,DWORD msgid,void *msg){
  DWORD *m=(DWORD*)msg; (void)ctx;
  if(msgid==0xFFFF0007){ g_createPlayer++; g_localId=m[1]; }
  else if(msgid==0xFFFF0006){ g_createGroup++; g_groupId=m[1]; }
  else if(msgid==0xFFFF0011){ int i; g_recv++; g_recvSender=m[1];
    g_recvSize=m[4]; for(i=0;i<(int)m[4]&&i<63;i++)g_recvData[i]=((char*)m[3])[i];
    g_recvData[i<63?i:63]=0; }
  return 0; }
static int wstr_eq(const WCHAR *a,const char *b){ int i=0;
  if(!a)return 0; while(b[i]){ if(a[i]!=(WCHAR)b[i])return 0; i++; } return a[i]==0; }
static int wstr_contains(const WCHAR *a,const char *b){ int i,j;
  if(!a)return 0;
  for(i=0;a[i];i++){ for(j=0;b[j]&&a[i+j]==(WCHAR)b[j];j++); if(!b[j])return 1; }
  return 0; }
int main(void){
  HMODULE dll; FGetClass getClass; Obj fac=NULL,peer=NULL,client=NULL,server=NULL,addr=NULL,ip=NULL,dup=NULL;
  long hr; DWORD i;
  static DWORD appDesc[12]; static WCHAR sessionName[]={'T','e','s','t','S','e','s','s','i','o','n',0};
  static WCHAR playerName[]={'G','a','g','e',0};
  static WCHAR groupName[]={'T','e','a','m',0};
  dll=LoadLibraryA("dpnet.dll");
  report("LoadLibrary dpnet.dll",dll!=NULL,NULL);
  if(!dll)return result();
  getClass=(FGetClass)GetProcAddress(dll,"DllGetClassObject");
  report("DllGetClassObject export",getClass!=NULL,NULL);
  if(!getClass)return result();
  hr=getClass(CLSID_Peer,IID_IClassFactory_,&fac);
  report_hr("factory Peer",hr);
  hr=((FCreate)vt(fac)[3])(fac,NULL,IID_Peer,&peer);
  report_hr("CreateInstance Peer",hr);
  { Obj bogus=NULL; static const BYTE bogusIid[16]={9,9,9,9,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
    hr=((FQI)vt(peer)[0])(peer,bogusIid,&bogus);
    report("QI bogus E_NOINTERFACE",hr==(long)0x80004002&&!bogus,NULL); }
  /* EnumServiceProviders before Initialize (allowed) */
  { static BYTE spbuf[64]; DWORD cb=sizeof(spbuf),ret=0;
    hr=((FEnumSP)vt(peer)[4])(peer,NULL,NULL,spbuf,&cb,&ret,0);
    report("EnumServiceProviders 1 TCPIP",hr>=0&&ret==1&&cb==32&&
      memcmp(spbuf+4,CLSID_TCPIP,16)==0&&wstr_contains(*(WCHAR**)(spbuf+20),"TCP/IP"),NULL);
    cb=0;ret=0;
    hr=((FEnumSP)vt(peer)[4])(peer,NULL,NULL,NULL,&cb,&ret,0);
    report("EnumSP size query BUFFERTOOSMALL",hr==(long)0x80158100&&cb==32&&ret==1,NULL); }
  hr=((FInit)vt(peer)[3])(peer,(void*)0x1234,(void*)handler,0);
  report_hr("Peer Initialize",hr);
  hr=((FInit)vt(peer)[3])(peer,NULL,(void*)handler,0);
  report("Initialize twice ALREADYINITIALIZED",hr==(long)0x80158080,NULL);
  { static DWORD info[6]; DWORD asyncH=99;
    memset(info,0,sizeof(info)); info[0]=24; info[1]=1; info[2]=(DWORD)playerName;
    hr=((FSetInfo)vt(peer)[20])(peer,info,NULL,&asyncH,0);
    report("SetPeerInfo",hr>=0&&asyncH==0,NULL); }
  memset(appDesc,0,sizeof(appDesc));
  appDesc[0]=48; appDesc[1]=0x0004; appDesc[10]=8; appDesc[12]=(DWORD)sessionName;
  hr=((FHost)vt(peer)[9])(peer,appDesc,NULL,0,NULL,NULL,(void*)0x5678,0);
  report_hr("Peer Host",hr);
  report("CREATE_PLAYER callback local id",g_createPlayer==1&&g_localId!=0,NULL);
  { static DWORD desc[12]; DWORD cb=sizeof(desc);
    hr=((FGetBuf)vt(peer)[10])(peer,desc,&cb,0);
    report("GetApplicationDesc session/players",hr>=0&&desc[0]==48&&desc[10]==8&&
      desc[11]==1&&wstr_eq((WCHAR*)desc[12],"TestSession"),NULL); }
  { static DWORD info[6]; DWORD sz=sizeof(info);
    hr=((FGetInfo4)vt(peer)[21])(peer,g_localId,info,&sz,0);
    report("GetPeerInfo name+LOCAL|HOST",hr>=0&&wstr_eq((WCHAR*)info[2],"Gage")&&
      (info[5]&6)==6,NULL); }
  { void *ctx=NULL;
    hr=((FGetCtx)vt(peer)[28])(peer,g_localId,&ctx,0);
    report("GetPlayerContext",hr>=0&&ctx==(void*)0x5678,NULL); }
  /* groups */
  { static DWORD ginfo[6]; DWORD asyncH=99;
    memset(ginfo,0,sizeof(ginfo)); ginfo[0]=24; ginfo[1]=1; ginfo[2]=(DWORD)groupName;
    hr=((FCreateGroup)vt(peer)[12])(peer,ginfo,(void*)0x9abc,NULL,&asyncH,0);
    report("CreateGroup + callback",hr>=0&&g_createGroup==1&&g_groupId!=0,NULL); }
  hr=((FAddGroup)vt(peer)[14])(peer,g_groupId,g_localId,NULL,NULL,0);
  report_hr("AddPlayerToGroup",hr);
  hr=((FAddGroup)vt(peer)[14])(peer,g_groupId,g_localId,NULL,NULL,0);
  report("Add again PLAYERALREADYINGROUP",hr==(long)0x80158560,NULL);
  { DWORD ids[8],cnt=8;
    hr=((FEnumPG)vt(peer)[18])(peer,ids,&cnt,1|0x10);
    report("EnumPlayersAndGroups 2 ids",hr>=0&&cnt==2&&ids[0]==g_localId&&ids[1]==g_groupId,NULL); }
  { DWORD ids[8],cnt=8;
    hr=((FEnumGM)vt(peer)[19])(peer,g_groupId,ids,&cnt,0);
    report("EnumGroupMembers local",hr>=0&&cnt==1&&ids[0]==g_localId,NULL); }
  { static DWORD ginfo[6]; DWORD sz=sizeof(ginfo);
    hr=((FGetInfo4)vt(peer)[17])(peer,g_groupId,ginfo,&sz,0);
    report("GetGroupInfo name",hr>=0&&wstr_eq((WCHAR*)ginfo[2],"Team"),NULL); }
  { void *ctx=NULL;
    hr=((FGetCtx)vt(peer)[29])(peer,g_groupId,&ctx,0);
    report("GetGroupContext",hr>=0&&ctx==(void*)0x9abc,NULL); }
  /* loopback send: self, all, group */
  { static char payload[]="hello-dpnet"; DWORD bufDesc[2]; DWORD asyncH=99;
    bufDesc[0]=11; bufDesc[1]=(DWORD)payload;
    hr=((FSendTo)vt(peer)[7])(peer,g_localId,bufDesc,1,0,NULL,&asyncH,0x80000008);
    report("SendTo self loopback RECEIVE",hr>=0&&g_recv==1&&g_recvSize==11&&
      g_recvSender==g_localId&&memcmp(g_recvData,"hello-dpnet",11)==0,NULL);
    hr=((FSendTo)vt(peer)[7])(peer,0,bufDesc,1,0,NULL,NULL,0);
    report("SendTo ALL_PLAYERS loopback",hr>=0&&g_recv==2,NULL);
    hr=((FSendTo)vt(peer)[7])(peer,g_groupId,bufDesc,1,0,NULL,NULL,0);
    report("SendTo own group loopback",hr>=0&&g_recv==3,NULL);
    hr=((FSendTo)vt(peer)[7])(peer,0x7777,bufDesc,1,0,NULL,NULL,0);
    report("SendTo unknown INVALIDPLAYER",hr==(long)0x80158420&&g_recv==3,NULL); }
  { DWORD msgs=9,bytes=9;
    hr=((FQueue)vt(peer)[8])(peer,g_localId,&msgs,&bytes,0);
    report("GetSendQueueInfo zero",hr>=0&&msgs==0&&bytes==0,NULL); }
  { static DWORD caps[5]; caps[0]=20;
    hr=((FGetCaps)vt(peer)[30])(peer,caps,0);
    report_hr("GetCaps",hr);
    caps[2]=5000;
    hr=((FGetCaps)vt(peer)[31])(peer,caps,0);
    memset(caps,0,sizeof(caps)); caps[0]=20;
    hr=((FGetCaps)vt(peer)[30])(peer,caps,0);
    report("SetCaps/GetCaps roundtrip",hr>=0&&caps[2]==5000,NULL); }
  { static DWORD spcaps[9]; spcaps[0]=36;
    hr=((FSetSPCaps)vt(peer)[33])(peer,CLSID_TCPIP,spcaps,0);
    report("GetSPCaps TCPIP",hr>=0&&spcaps[0]==36,NULL); }
  { static DWORD ci[23]; ci[0]=92;
    hr=((FConnInfo)vt(peer)[34])(peer,g_localId,ci,0);
    report("GetConnectionInfo zeroed",hr>=0&&ci[0]==92&&ci[1]==0,NULL); }
  { Obj addrs[4]; DWORD cnt=4;
    hr=((FLocalAddrs)vt(peer)[23])(peer,addrs,&cnt,0);
    report("GetLocalHostAddresses 1",hr>=0&&cnt==1&&addrs[0]!=NULL,NULL);
    if(hr>=0&&cnt==1)com_release(addrs[0]); }
  { Obj pa=NULL;
    hr=((FGetAddr)vt(peer)[22])(peer,g_localId,&pa,0);
    report("GetPeerAddress local",hr>=0&&pa!=NULL,NULL);
    if(pa)com_release(pa); }
  hr=((FDestroyClient)vt(peer)[26])(peer,0x7777,NULL,0,0);
  report("DestroyPeer unknown DOESNOTEXIST",hr==(long)0x80158180,NULL);
  hr=((FCancel)vt(peer)[5])(peer,0,0x8000);
  report("CancelAsyncOperation 0 INVALIDHANDLE",hr==(long)0x80158360,NULL);
  /* honest no-network */
  { DWORD asyncH=99;
    hr=((FEnumHosts)vt(peer)[25])(peer,appDesc,NULL,NULL,NULL,0,1,250,250,NULL,&asyncH,0);
    report("EnumHosts honest NORESPONSE",hr==(long)0x80158510,NULL); }
  hr=((FGroupOp2)vt(peer)[15])(peer,g_groupId,g_localId,NULL,NULL,0);
  report_hr("RemovePlayerFromGroup",hr);
  hr=((FGroupOp)vt(peer)[13])(peer,g_groupId,NULL,NULL,0);
  report_hr("DestroyGroup",hr);
  hr=((FTerminate)vt(peer)[36])(peer,NULL,0,0);
  report_hr("TerminateSession",hr);
  hr=((FTerminate)vt(peer)[36])(peer,NULL,0,0);
  report("Terminate again NOTHOST",hr==(long)0x80158530,NULL);
  hr=((FClose)vt(peer)[24])(peer,0);
  report_hr("Peer Close",hr);
  com_release(peer); com_release(fac); fac=NULL;
  /* client honest errors */
  hr=getClass(CLSID_Client,IID_IClassFactory_,&fac);
  hr=((FCreate)vt(fac)[3])(fac,NULL,IID_Client,&client);
  report_hr("CreateInstance Client",hr);
  hr=((FInit)vt(client)[3])(client,NULL,(void*)handler,0);
  { DWORD asyncH=99;
    hr=((FClientConnect)vt(client)[7])(client,appDesc,NULL,NULL,NULL,NULL,NULL,0,NULL,&asyncH,0);
    report("Client Connect honest NOCONNECTION",hr==(long)0x80158480,NULL); }
  { static char payload[]="x"; DWORD bufDesc[2]; bufDesc[0]=1; bufDesc[1]=(DWORD)payload;
    hr=((FClientSend)vt(client)[8])(client,bufDesc,1,0,NULL,NULL,0);
    report("Client Send honest NOCONNECTION",hr==(long)0x80158480,NULL); }
  com_release(client); com_release(fac); fac=NULL;
  /* server host smoke */
  hr=getClass(CLSID_Server,IID_IClassFactory_,&fac);
  hr=((FCreate)vt(fac)[3])(fac,NULL,IID_Server,&server);
  report_hr("CreateInstance Server",hr);
  hr=((FInit)vt(server)[3])(server,NULL,(void*)handler,0);
  hr=((FHost)vt(server)[13])(server,appDesc,NULL,0,NULL,NULL,NULL,0);
  report_hr("Server Host",hr);
  { static DWORD info[6]; DWORD sz=sizeof(info);
    hr=((FGetInfo4)vt(server)[9])(server,g_localId,info,&sz,0);
    report("Server GetClientInfo local",hr>=0,NULL); }
  hr=((FClose)vt(server)[23])(server,0);
  com_release(server); com_release(fac); fac=NULL;
  /* address */
  hr=getClass(CLSID_Address,IID_IClassFactory_,&fac);
  hr=((FCreate)vt(fac)[3])(fac,NULL,IID_Address,&addr);
  report_hr("CreateInstance Address",hr);
  { static WCHAR url[]={'x','-','d','i','r','e','c','t','p','l','a','y',':','/',
      'p','r','o','v','i','d','e','r','=','I','P',';',
      'h','o','s','t','n','a','m','e','=','1','9','2','.','1','6','8','.','1','.','5',';',
      'p','o','r','t','=','2','3','0','2',0};
    hr=((FAddrURL)vt(addr)[3])(addr,url);
    report_hr("Address BuildFromURLW",hr); }
  { DWORD n=0;
    hr=((FAddrNum)vt(addr)[15])(addr,&n);
    report("Address components=2",hr>=0&&n==2,NULL); }
  { static WCHAR hn[]={'h','o','s','t','n','a','m','e',0};
    static WCHAR buf[64]; DWORD sz=sizeof(buf),type=0;
    hr=((FAddrByName)vt(addr)[16])(addr,hn,buf,&sz,&type);
    report("GetComponentByName hostname",hr>=0&&type==1&&wstr_eq(buf,"192.168.1.5"),NULL); }
  { static WCHAR pn[]={'p','o','r','t',0}; DWORD v=0,sz=4,type=0;
    hr=((FAddrByName)vt(addr)[16])(addr,pn,&v,&sz,&type);
    report("GetComponentByName port dword",hr>=0&&type==2&&v==2302,NULL); }
  { static WCHAR name[32]; static BYTE buf[64]; DWORD nl=32,sz=sizeof(buf),type=0;
    hr=((FAddrByIndex)vt(addr)[17])(addr,0,name,&nl,buf,&sz,&type);
    report("GetComponentByIndex 0",hr>=0&&wstr_eq(name,"hostname"),NULL); }
  { static WCHAR url[256]; DWORD chars=256;
    hr=((FAddrGetURL)vt(addr)[9])(addr,url,&chars);
    report("GetURLW roundtrip",hr>=0&&wstr_contains(url,"hostname=192.168.1.5")&&
      wstr_contains(url,"port=2302"),NULL); }
  { BYTE sp[16];
    hr=((FAddrSP)vt(addr)[11])(addr,sp);
    report("GetSP TCPIP default",hr>=0&&memcmp(sp,CLSID_TCPIP,16)==0,NULL); }
  { static char ud[]="userdata"; static char buf[32]; DWORD sz=sizeof(buf);
    hr=((FAddrUserSet)vt(addr)[14])(addr,ud,9);
    hr=((FAddrUserGet)vt(addr)[12])(addr,buf,&sz);
    report("UserData roundtrip",hr>=0&&sz==9&&memcmp(buf,"userdata",9)==0,NULL); }
  hr=((FAddrDup)vt(addr)[5])(addr,&dup);
  report_hr("Address Duplicate",hr);
  hr=((FAddrEq)vt(addr)[7])(addr,dup);
  report("IsEqual duplicate EQUAL",hr==(long)0x00158005,NULL);
  hr=((FAddrClear)vt(dup)[8])(dup);
  hr=((FAddrEq)vt(addr)[7])(addr,dup);
  report("IsEqual cleared NOTEQUAL",hr==(long)0x0015800A,NULL);
  hr=((FAddrEq)vt(dup)[6])(dup,addr);
  hr=((FAddrEq)vt(addr)[7])(addr,dup);
  report("SetEqual then EQUAL",hr==(long)0x00158005,NULL);
  com_release(dup);
  /* AddressIP */
  hr=((FQI)vt(addr)[0])(addr,IID_AddressIP,&ip);
  report_hr("QI AddressIP",hr);
  { static WCHAR host[64]; DWORD len=64; WORD port=0;
    hr=((FIPGet)vt(ip)[8])(ip,host,&len,&port);
    report("IP GetAddress",hr>=0&&wstr_eq(host,"192.168.1.5")&&port==2302,NULL); }
  { static BYTE sa[16]; DWORD sz=16;
    hr=((FIPSock)vt(ip)[6])(ip,sa,&sz);
    report("IP GetSockAddress AF_INET+port+addr",hr>=0&&*(WORD*)sa==2&&
      sa[2]==(2302>>8)&&sa[3]==(2302&0xff)&&sa[4]==192&&sa[7]==5,NULL); }
  { static WCHAR lh[]={'l','o','c','a','l','h','o','s','t',0};
    hr=((FIPBuild)vt(ip)[4])(ip,lh,2300);
    report_hr("IP BuildAddress localhost",hr); }
  { static WCHAR host[64]; DWORD len=64; WORD port=0;
    hr=((FIPGet)vt(ip)[8])(ip,host,&len,&port);
    report("IP GetAddress localhost:2300",hr>=0&&wstr_eq(host,"localhost")&&port==2300,NULL); }
  com_release(ip); com_release(addr); com_release(fac);
  /* PERF: QI + caps loop on a fresh peer */
  { Obj p2=NULL,f2=NULL; DWORD t0,dt; int ok=0;
    getClass(CLSID_Peer,IID_IClassFactory_,&f2);
    ((FCreate)vt(f2)[3])(f2,NULL,IID_Peer,&p2);
    t0=GetTickCount();
    for(i=0;i<20000;i++){ Obj u=NULL; static DWORD caps[5]; caps[0]=20;
      if(((FQI)vt(p2)[0])(p2,IID_IUnknown_,&u)>=0){ ok++; com_release(u); }
      if(((FGetCaps)vt(p2)[30])(p2,caps,0)>=0)ok++; }
    dt=GetTickCount()-t0;
    out_s("PERF dpnet qi_caps 20000 ms="); out_i((long)dt); out_s("\n");
    report("PERF loop all ok",ok==40000,NULL);
    com_release(p2); com_release(f2); }
  return result();
}
