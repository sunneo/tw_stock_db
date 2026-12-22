/* dplayxtest: verify DirectPlay4 shim local loopback session. */
typedef unsigned long DWORD; typedef long LONG; typedef unsigned char BYTE;
typedef unsigned short WORD; typedef void* HANDLE;
__declspec(dllimport) HANDLE __stdcall LoadLibraryA(const char*);
__declspec(dllimport) void* __stdcall GetProcAddress(HANDLE,const char*);
__declspec(dllimport) HANDLE __stdcall GetStdHandle(DWORD);
__declspec(dllimport) int __stdcall WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) DWORD __stdcall GetTickCount(void);
__declspec(dllimport) void __stdcall ExitProcess(DWORD);
static int pass,fail;
static void puts_(const char*s){DWORD n=0;while(s[n])n++;DWORD w;WriteFile(GetStdHandle((DWORD)-11),s,n,&w,0);}
static void num(int v){char b[16];int i=0;if(!v)b[i++]='0';char t[16];int j=0;while(v){t[j++]='0'+v%10;v/=10;}while(j)b[i++]=t[--j];b[i]=0;puts_(b);}
static void chk(const char*name,int ok){ if(ok)pass++; else {fail++;puts_("FAIL ");puts_(name);puts_("\n");} }
static int slen(const char*s){int n=0;while(s[n])n++;return n;}
static int contains(const char*h,const char*n){int i,j;for(i=0;h[i];i++){for(j=0;n[j]&&h[i+j]==n[j];j++);if(!n[j])return 1;}return 0;}
typedef struct{ void**vt; } Obj;
static LONG qi(Obj*o,const BYTE*g,void**out){ return ((LONG(__stdcall*)(Obj*,const BYTE*,void**))o->vt[0])(o,g,out); }
static DWORD rel(Obj*o){ return ((DWORD(__stdcall*)(Obj*))o->vt[2])(o); }
static void guid(BYTE*g,DWORD a,WORD b,WORD c,BYTE d0,BYTE d1,BYTE d2,BYTE d3,BYTE d4,BYTE d5,BYTE d6,BYTE d7){
  g[0]=a;g[1]=a>>8;g[2]=a>>16;g[3]=a>>24;g[4]=b;g[5]=b>>8;g[6]=c;g[7]=c>>8;
  g[8]=d0;g[9]=d1;g[10]=d2;g[11]=d3;g[12]=d4;g[13]=d5;g[14]=d6;g[15]=d7;}
static int spCount; static int spTcp;
static LONG __stdcall enumCb(const BYTE*sp,const char*name,DWORD major,void*ctx){
  (void)ctx; spCount++; if(contains(name,"TCP/IP"))spTcp=1;
  if(major!=1)return 0; (void)sp; return 1; }
static int playerCount; static DWORD seenIds[8];
static LONG __stdcall playerCb(DWORD id,DWORD type,const void*name,DWORD flags,void*ctx){
  (void)type;(void)name;(void)flags;(void)ctx;
  if(playerCount<8)seenIds[playerCount]=id; playerCount++; return 1; }
static int sessCount;
static LONG __stdcall sessCb(const void*desc,DWORD*timeout,DWORD flags,void*ctx){
  (void)timeout;(void)flags;(void)ctx; const DWORD*w=desc;
  if(w[11]>=1)sessCount++; return 1; }
static int connCount;
static LONG __stdcall connCb(const BYTE*sp,void*conn,DWORD size,const void*name,DWORD flags,void*ctx){
  (void)sp;(void)conn;(void)size;(void)name;(void)flags;(void)ctx; connCount++; return 1; }
void __cdecl _start(void){
  HANDLE h=LoadLibraryA("dplayx.dll"); chk("load",h!=0);
  if(!h){puts_("RESULT dplayx pass=0 fail=1\n");ExitProcess(1);}
  LONG (__stdcall *create)(const BYTE*,Obj**,void*)=(void*)GetProcAddress(h,"DirectPlayCreate");
  LONG (__stdcall *enumerate)(void*,void*)=(void*)GetProcAddress(h,"DirectPlayEnumerateA");
  LONG (__stdcall *getClass)(const BYTE*,const BYTE*,void**)=(void*)GetProcAddress(h,"DllGetClassObject");
  LONG (__stdcall *lobbyCreate)(const BYTE*,Obj**,void*,const void*,DWORD)=(void*)GetProcAddress(h,"DirectPlayLobbyCreateA");
  chk("exports",create&&enumerate&&getClass&&lobbyCreate);
  chk("bogus",GetProcAddress(h,"DirectPlayBogus")==0);
  chk("enumerate",enumerate((void*)enumCb,0)==0&&spCount==4&&spTcp);
  BYTE tcp[16],iid4a[16],clsid[16],bogus[16];
  guid(tcp,0x36e95ee0,0x8577,0x11cf,0x96,0x0c,0x00,0x80,0xc7,0x53,0x4e,0x82);
  guid(iid4a,0x5474a832,0x4510,0x11d2,0xa7,0xa1,0x00,0x00,0xf8,0x75,0x93,0x3c);
  guid(clsid,0xd1eb6d20,0x8923,0x11d0,0x9d,0x97,0x00,0xa0,0xc9,0x0a,0x43,0xcb);
  {int i;for(i=0;i<16;i++)bogus[i]=0xEE;}
  Obj*dp=0; chk("create",create(tcp,&dp,0)==0&&dp!=0);
  chk("create_null",create(tcp,0,0)!=0);
  Obj*q=0; chk("qi_4a",qi(dp,iid4a,(void**)&q)==0&&q==dp); if(q)rel(q);
  q=(Obj*)1; chk("qi_bogus",qi(dp,bogus,(void**)&q)!=0&&q==0);
  /* factory */
  BYTE iidFac[16]; guid(iidFac,1,0,0,0xC0,0,0,0,0,0,0,0x46);
  Obj*fac=0; chk("factory",getClass(clsid,iidFac,(void**)&fac)==0&&fac!=0);
  Obj*dp2=0; chk("factory_create",fac&&((LONG(__stdcall*)(Obj*,void*,const BYTE*,void**))fac->vt[3])(fac,0,iid4a,(void**)&dp2)==0&&dp2!=0);
  if(fac)rel(fac);
  /* join with no host -> NOSESSIONS (honest) */
  BYTE desc[256]; {int i;for(i=0;i<256;i++)desc[i]=0;}
  DWORD*dw=(DWORD*)desc; dw[0]=80; dw[10]=8; dw[12]=(DWORD)"Arena";
  guid(desc+24,0x12345678,0x1234,0x1234,0x12,0x34,0x56,0x78,0x9a,0xbc,0xde,0xf0);
  chk("join_nohost",dp2&&((LONG(__stdcall*)(Obj*,const void*,DWORD))dp2->vt[24])(dp2,desc,1)!=0);
  /* Open CREATE (host) vt24 */
  chk("open_host",((LONG(__stdcall*)(Obj*,const void*,DWORD))dp->vt[24])(dp,desc,2)==0);
  chk("open_twice",((LONG(__stdcall*)(Obj*,const void*,DWORD))dp->vt[24])(dp,desc,2)!=0);
  /* GetSessionDesc vt22 */
  BYTE sd[256]; DWORD sdl=sizeof sd;
  chk("sessdesc",((LONG(__stdcall*)(Obj*,void*,DWORD*))dp->vt[22])(dp,sd,&sdl)==0&&((DWORD*)sd)[10]==8);
  /* caps vt14 */
  DWORD caps[24]; caps[0]=sizeof caps;
  chk("caps",((LONG(__stdcall*)(Obj*,DWORD*,DWORD))dp->vt[14])(dp,caps,0)==0&&caps[4]==64);
  /* CreatePlayer vt6 */
  DWORD name1[4]={16,0,(DWORD)"Alice",(DWORD)"Alice L"};
  DWORD name2[4]={16,0,(DWORD)"Bob",(DWORD)"Bob"};
  DWORD p1=0,p2=0;
  chk("create_player1",((LONG(__stdcall*)(Obj*,DWORD*,const void*,HANDLE,void*,DWORD,DWORD))dp->vt[6])(dp,&p1,name1,0,0,0,0)==0&&p1!=0);
  chk("create_player2",((LONG(__stdcall*)(Obj*,DWORD*,const void*,HANDLE,void*,DWORD,DWORD))dp->vt[6])(dp,&p2,name2,0,0,0,0)==0&&p2!=0&&p2!=p1);
  /* EnumPlayers vt12 */
  playerCount=0;
  chk("enum_players",((LONG(__stdcall*)(Obj*,DWORD,void*,void*,DWORD))dp->vt[12])(dp,0,(void*)playerCb,0,0)==0&&playerCount==2);
  /* GetPlayerName vt21 */
  BYTE nb[256]; DWORD nbl=sizeof nb;
  chk("player_name",((LONG(__stdcall*)(Obj*,DWORD,void*,DWORD*))dp->vt[21])(dp,p1,nb,&nbl)==0&&contains((char*)((DWORD*)nb)[2],"Alice"));
  /* player data vt29 set / vt20 get */
  chk("set_player_data",((LONG(__stdcall*)(Obj*,DWORD,void*,DWORD,DWORD))dp->vt[29])(dp,p1,(void*)"hp=99",6,0)==0);
  char db[32]; DWORD dbl=sizeof db;
  chk("get_player_data",((LONG(__stdcall*)(Obj*,DWORD,void*,DWORD*,DWORD))dp->vt[20])(dp,p1,db,&dbl,0)==0&&dbl==6&&contains(db,"hp=99"));
  /* group vt5 create, vt3 add, vt10 enum group players */
  DWORD gname[4]={16,0,(DWORD)"Red",(DWORD)"Red"};
  DWORD g1=0;
  chk("create_group",((LONG(__stdcall*)(Obj*,DWORD*,const void*,void*,DWORD,DWORD))dp->vt[5])(dp,&g1,gname,0,0,0)==0&&g1!=0);
  chk("add_to_group",((LONG(__stdcall*)(Obj*,DWORD,DWORD))dp->vt[3])(dp,g1,p1)==0);
  chk("add_bad_group",((LONG(__stdcall*)(Obj*,DWORD,DWORD))dp->vt[3])(dp,9999,p1)!=0);
  playerCount=0;
  chk("enum_group_players",((LONG(__stdcall*)(Obj*,DWORD,void*,void*,DWORD))dp->vt[10])(dp,g1,(void*)playerCb,0,0)==0&&playerCount==1&&seenIds[0]==p1);
  /* drain system messages vt25 Receive */
  int sysSeen=0; DWORD from,to,len; BYTE mb[256];
  for(;;){ from=0;to=0;len=sizeof mb;
    LONG hr=((LONG(__stdcall*)(Obj*,DWORD*,DWORD*,DWORD,void*,DWORD*))dp->vt[25])(dp,&from,&to,0,mb,&len);
    if(hr!=0)break; if(from==0)sysSeen++; }
  chk("sys_msgs",sysSeen>=3);
  chk("receive_empty",((LONG(__stdcall*)(Obj*,DWORD*,DWORD*,DWORD,void*,DWORD*))dp->vt[25])(dp,&from,&to,0,mb,&len)!=0);
  /* Send vt26 p1->p2, Receive */
  chk("send",((LONG(__stdcall*)(Obj*,DWORD,DWORD,DWORD,const void*,DWORD))dp->vt[26])(dp,p1,p2,0,"hello",6)==0);
  DWORD cnt=0;
  chk("msg_count",((LONG(__stdcall*)(Obj*,DWORD,DWORD*))dp->vt[17])(dp,p2,&cnt)==0&&cnt==1);
  from=0;to=p2;len=sizeof mb;
  chk("receive",((LONG(__stdcall*)(Obj*,DWORD*,DWORD*,DWORD,void*,DWORD*))dp->vt[25])(dp,&from,&to,0,mb,&len)==0&&from==p1&&len==6&&contains((char*)mb,"hello"));
  /* Send to ALL (0) -> both */
  chk("send_all",((LONG(__stdcall*)(Obj*,DWORD,DWORD,DWORD,const void*,DWORD))dp->vt[26])(dp,p1,0,0,"all!",5)==0);
  DWORD qn=0,qb=0;
  chk("msg_queue",((LONG(__stdcall*)(Obj*,DWORD,DWORD,DWORD,DWORD*,DWORD*))dp->vt[50])(dp,0,0,0,&qn,&qb)==0&&qn==2&&qb==10);
  /* SendEx vt50 to group */
  DWORD mid=0;
  chk("send_ex_group",((LONG(__stdcall*)(Obj*,DWORD,DWORD,DWORD,const void*,DWORD,DWORD,DWORD,void*,DWORD*))dp->vt[49])(dp,p2,g1,0,"grp",4,0,0,0,&mid)==0);
  /* drain rest */
  int rest=0; for(;;){from=0;to=0;len=sizeof mb;
    if(((LONG(__stdcall*)(Obj*,DWORD*,DWORD*,DWORD,void*,DWORD*))dp->vt[25])(dp,&from,&to,0,mb,&len)!=0)break; rest++;}
  chk("drain_all_group",rest==3);
  /* EnumSessions vt13 sees local */
  sessCount=0;
  chk("enum_sessions",((LONG(__stdcall*)(Obj*,const void*,DWORD,void*,void*,DWORD))dp->vt[13])(dp,desc,0,(void*)sessCb,0,0)==0&&sessCount==1);
  /* EnumConnections vt35 */
  connCount=0;
  chk("enum_connections",((LONG(__stdcall*)(Obj*,const BYTE*,void*,void*,DWORD))dp->vt[35])(dp,0,(void*)connCb,0,0)==0&&connCount==4);
  /* GetPlayerFlags vt47 / caps vt19 / address vt18 */
  DWORD fl=99; LONG pfhr=((LONG(__stdcall*)(Obj*,DWORD,DWORD*))dp->vt[46])(dp,p1,&fl); if(pfhr||fl){puts_("DBG pfhr=");num((int)pfhr);puts_(" fl=");num((int)fl);puts_(" p1=");num((int)p1);puts_("\n");} chk("player_flags",pfhr==0&&fl==0);
  caps[0]=sizeof caps;
  chk("player_caps",((LONG(__stdcall*)(Obj*,DWORD,DWORD*,DWORD))dp->vt[19])(dp,p1,caps,0)==0);
  BYTE ab[32]; DWORD abl=sizeof ab;
  chk("player_address",((LONG(__stdcall*)(Obj*,DWORD,void*,DWORD*))dp->vt[18])(dp,p1,ab,&abl)==0&&abl==16);
  /* SetPlayerName vt30 */
  DWORD name3[4]={16,0,(DWORD)"Alicia",(DWORD)"Alicia"};
  chk("set_player_name",((LONG(__stdcall*)(Obj*,DWORD,const void*))dp->vt[30])(dp,p1,name3)==0);
  nbl=sizeof nb;
  chk("player_name2",((LONG(__stdcall*)(Obj*,DWORD,void*,DWORD*))dp->vt[21])(dp,p1,nb,&nbl)==0&&contains((char*)((DWORD*)nb)[2],"Alicia"));
  /* DestroyPlayer vt9 / DestroyGroup vt8 */
  chk("destroy_player",((LONG(__stdcall*)(Obj*,DWORD))dp->vt[9])(dp,p2)==0);
  chk("destroy_bad",((LONG(__stdcall*)(Obj*,DWORD))dp->vt[9])(dp,p2)!=0);
  chk("destroy_group",((LONG(__stdcall*)(Obj*,DWORD))dp->vt[8])(dp,g1)==0);
  /* lobby */
  Obj*lob=0; chk("lobby_create",lobbyCreate(0,&lob,0,0,0)==0&&lob!=0);
  Obj*dp3=0;
  chk("lobby_connect",lob&&((LONG(__stdcall*)(Obj*,DWORD,void**,void*))lob->vt[3])(lob,0,(void**)&dp3,0)==0&&dp3!=0);
  if(dp3)rel(dp3); if(lob)rel(lob);
  /* Close vt4 */
  chk("close",((LONG(__stdcall*)(Obj*))dp->vt[4])(dp)==0);
  chk("close_twice",((LONG(__stdcall*)(Obj*))dp->vt[4])(dp)!=0);
  if(dp2)rel(dp2);
  rel(dp);
  /* PERF send/receive loopback */
  Obj*dp4=0; create(tcp,&dp4,0);
  ((LONG(__stdcall*)(Obj*,const void*,DWORD))dp4->vt[24])(dp4,desc,2);
  DWORD pp=0; ((LONG(__stdcall*)(Obj*,DWORD*,const void*,HANDLE,void*,DWORD,DWORD))dp4->vt[6])(dp4,&pp,name1,0,0,0,0);
  DWORD t0=GetTickCount(); int i;
  for(i=0;i<2000;i++){ ((LONG(__stdcall*)(Obj*,DWORD,DWORD,DWORD,const void*,DWORD))dp4->vt[26])(dp4,pp,pp,0,"ping",5);
    from=0;to=pp;len=sizeof mb;
    ((LONG(__stdcall*)(Obj*,DWORD*,DWORD*,DWORD,void*,DWORD*))dp4->vt[25])(dp4,&from,&to,0,mb,&len); }
  puts_("PERF send_recv_2000 ms="); num((int)(GetTickCount()-t0)); puts_("\n");
  rel(dp4);
  puts_("RESULT dplayx pass="); num(pass); puts_(" fail="); num(fail); puts_("\n");
  ExitProcess(fail?1:0);
}
