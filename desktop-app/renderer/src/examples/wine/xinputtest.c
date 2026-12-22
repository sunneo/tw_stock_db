/* xinputtest: verify xinput1_3 shim honest no-gamepad behaviour. */
typedef unsigned long DWORD; typedef unsigned short WORD; typedef unsigned char BYTE;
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
typedef DWORD (__stdcall *PFN2)(DWORD,void*);
typedef DWORD (__stdcall *PFN3)(DWORD,DWORD,void*);
void __cdecl _start(void){
  HANDLE h=LoadLibraryA("xinput1_3.dll"); chk("load13",h!=0);
  HANDLE h9=LoadLibraryA("xinput9_1_0.dll"); chk("load9",h9!=0);
  HANDLE h4=LoadLibraryA("xinput1_4.dll"); chk("load14",h4!=0);
  if(!h){puts_("RESULT xinput pass=0 fail=1\n");ExitProcess(1);}
  PFN2 getState=(PFN2)GetProcAddress(h,"XInputGetState"); chk("expGetState",getState!=0);
  PFN2 setState=(PFN2)GetProcAddress(h,"XInputSetState"); chk("expSetState",setState!=0);
  PFN3 getCaps=(PFN3)GetProcAddress(h,"XInputGetCapabilities"); chk("expCaps",getCaps!=0);
  PFN3 getBatt=(PFN3)GetProcAddress(h,"XInputGetBatteryInformation"); chk("expBatt",getBatt!=0);
  PFN3 getKey=(PFN3)GetProcAddress(h,"XInputGetKeystroke"); chk("expKey",getKey!=0);
  void (__stdcall *enable)(int)=(void*)GetProcAddress(h,"XInputEnable"); chk("expEnable",enable!=0);
  PFN3 getGuids=(PFN3)GetProcAddress(h,"XInputGetDSoundAudioDeviceGuids"); chk("expGuids",getGuids!=0);
  chk("bogus",GetProcAddress(h,"XInputBogus")==0);
  unsigned char buf[64]; int i; for(i=0;i<64;i++)buf[i]=0xAA;
  chk("state0_notconn",getState(0,buf)==1167);
  chk("state3_notconn",getState(3,buf)==1167);
  chk("state4_badargs",getState(4,buf)==160);
  chk("state_null",getState(0,0)==87);
  chk("set_notconn",setState(0,buf)==1167);
  chk("caps_notconn",getCaps(0,1,buf)==1167);
  chk("batt_notconn",getBatt(0,0,buf)==1167);
  chk("key_notconn",getKey(0,0,buf)==1167);
  unsigned char g1[16],g2[16]; for(i=0;i<16;i++){g1[i]=0xAA;g2[i]=0xAA;}
  chk("guids_notconn",getGuids(0,(DWORD)g1,(DWORD)g2)==1167);
  int z=1; for(i=0;i<16;i++) if(g1[i]||g2[i]) z=0;
  chk("guids_zeroed",z);
  enable(0); enable(1); chk("enable_ok",1);
  DWORD t0=GetTickCount(); DWORD acc=0;
  for(i=0;i<20000;i++) acc+=getState(0,buf);
  DWORD dt=GetTickCount()-t0;
  chk("perf_acc",acc==20000UL*1167UL);
  puts_("PERF getstate 20000 ms="); num((int)dt); puts_("\n");
  puts_("RESULT xinput pass="); num(pass); puts_(" fail="); num(fail); puts_("\n");
  ExitProcess(fail?1:0);
}
