/* dsetuptest: verify DirectSetup shim version/register behaviour. */
typedef unsigned long DWORD; typedef unsigned short WORD;
typedef void* HANDLE;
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
void __cdecl _start(void){
  HANDLE h=LoadLibraryA("dsetup.dll"); chk("load",h!=0);
  HANDLE h32=LoadLibraryA("dsetup32.dll"); chk("load32",h32!=0);
  if(!h){puts_("RESULT dsetup pass=0 fail=1\n");ExitProcess(1);}
  int (__stdcall *setupA)(void*,const char*,DWORD)=(void*)GetProcAddress(h,"DirectXSetupA");
  int (__stdcall *setupW)(void*,const WORD*,DWORD)=(void*)GetProcAddress(h,"DirectXSetupW");
  int (__stdcall *getVer)(DWORD*,DWORD*)=(void*)GetProcAddress(h,"DirectXSetupGetVersion");
  int (__stdcall *getFileVer)(const char*,DWORD*,DWORD*)=(void*)GetProcAddress(h,"DirectXSetupGetFileVersion");
  int (__stdcall *isInst)(const DWORD*)=(void*)GetProcAddress(h,"DirectXSetupIsAppInstalled");
  int (__stdcall *regA)(void*,const void*)=(void*)GetProcAddress(h,"DirectXRegisterApplicationA");
  int (__stdcall *unregA)(void*,const void*)=(void*)GetProcAddress(h,"DirectXUnRegisterApplicationA");
  int (__stdcall *setCb)(void*)=(void*)GetProcAddress(h,"DirectXSetupSetCallback");
  chk("exports",setupA&&setupW&&getVer&&getFileVer&&isInst&&regA&&unregA&&setCb);
  chk("bogus",GetProcAddress(h,"DirectXSetupBogus")==0);
  DWORD ver=0,rev=0;
  chk("getver",getVer(&ver,&rev)==1 && ver==0x00040009UL && rev==904);
  chk("getver_null",getVer(0,0)==0);
  ver=0; chk("getver_one_null",getVer(&ver,0)==1 && ver==0x00040009UL);
  chk("setupA",setupA(0,"C:\\directx",0x00010018)==0);
  WORD wroot[4]={'C',':','\\',0}; chk("setupW",setupW(0,wroot,0x00010000)==0);
  chk("setup_null_root",setupA(0,0,0)==0);
  ver=9;rev=9; chk("filever_dx",getFileVer("C:\\WINDOWS\\SYSTEM32\\ddraw.dll",&ver,&rev)==1 && ver==0x00040009UL && rev==904);
  ver=9;rev=9; chk("filever_unknown",getFileVer("whatever.dll",&ver,&rev)==0 && ver==0 && rev==0);
  chk("filever_null",getFileVer(0,&ver,&rev)==0);
  DWORD guid[4]={0x11111111,0x22222222,0x33333333,0x44444444};
  chk("not_installed",isInst(guid)==0);
  chk("isinst_null",isInst(0)==0);
  DWORD app[10]; int i; for(i=0;i<10;i++)app[i]=0;
  app[0]=40; app[1]=0; app[2]=(DWORD)"dsetuptest";
  app[3]=guid[0];app[4]=guid[1];app[5]=guid[2];app[6]=guid[3];
  chk("register",regA(0,app)==0);
  chk("installed",isInst(guid)==1);
  chk("register_again",regA(0,app)==0 && isInst(guid)==1);
  chk("register_bad",regA(0,0)!=0);
  chk("unregister",unregA(0,app)==0);
  chk("not_installed2",isInst(guid)==0);
  chk("setcb",setCb((void*)0x1234)==1);
  chk("setcb_null",setCb(0)==1);
  DWORD t0=GetTickCount(); DWORD acc=0;
  for(i=0;i<20000;i++){ DWORD v,r; acc+=getVer(&v,&r); }
  DWORD dt=GetTickCount()-t0;
  chk("perf_acc",acc==20000);
  puts_("PERF getversion 20000 ms="); num((int)dt); puts_("\n");
  puts_("RESULT dsetup pass="); num(pass); puts_(" fail="); num(fail); puts_("\n");
  ExitProcess(fail?1:0);
}
