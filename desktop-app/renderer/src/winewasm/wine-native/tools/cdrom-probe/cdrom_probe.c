/* cdrom_probe.c - freestanding PE32 guest probe for virtual CD-ROM (HANDOFF 2.124).
   Prints: logical drives mask, GetDriveType for C/D/Z, volume info for D:\,
   directory listing of D:\*, and first bytes of D:\README.TXT. */
typedef unsigned long DWORD; typedef unsigned int UINT; typedef void *HANDLE;
__declspec(dllimport) DWORD __stdcall GetLogicalDrives(void);
__declspec(dllimport) UINT __stdcall GetDriveTypeA(const char *);
__declspec(dllimport) int __stdcall GetVolumeInformationA(const char *, char *, DWORD, DWORD *, DWORD *, DWORD *, char *, DWORD);
__declspec(dllimport) HANDLE __stdcall CreateFileA(const char *, DWORD, DWORD, void *, DWORD, DWORD, HANDLE);
__declspec(dllimport) int __stdcall ReadFile(HANDLE, void *, DWORD, DWORD *, void *);
__declspec(dllimport) int __stdcall CloseHandle(HANDLE);
__declspec(dllimport) HANDLE __stdcall GetStdHandle(DWORD);
__declspec(dllimport) int __stdcall WriteFile(HANDLE, const void *, DWORD, DWORD *, void *);
__declspec(dllimport) DWORD __stdcall GetLastError(void);
__declspec(dllimport) void __stdcall ExitProcess(UINT);
__declspec(dllimport) void __stdcall OutputDebugStringA(const char *);
__declspec(dllimport) DWORD __stdcall mciSendCommandA(DWORD,DWORD,DWORD,void*);
__declspec(dllimport) int __stdcall mciGetErrorStringA(DWORD,char*,UINT);
__declspec(dllimport) UINT __stdcall waveOutGetNumDevs(void);
__declspec(dllimport) void* __stdcall OpenDriverA(const char*,const char*,long);
__declspec(dllimport) long __stdcall SendDriverMessage(void*,UINT,long,long);
__declspec(dllimport) int __stdcall CloseDriver(void*,long,long);
__declspec(dllimport) void* __stdcall GetProcAddress(void*,const char*);
__declspec(dllimport) UINT __stdcall auxGetNumDevs(void);
__declspec(dllimport) UINT __stdcall midiOutGetNumDevs(void);
__declspec(dllimport) long __stdcall RegOpenKeyExA(void*,const char*,DWORD,DWORD,void**);
__declspec(dllimport) long __stdcall RegQueryValueExA(void*,const char*,DWORD*,DWORD*,char*,DWORD*);
__declspec(dllimport) void* __stdcall LoadLibraryA(const char*);
__declspec(dllimport) int __stdcall DeviceIoControl(void*,DWORD,void*,DWORD,void*,DWORD,DWORD*,void*);
static void put(const char*); static void dec(DWORD);
static void regq(const char *key,const char *val){void *h=0;long rc=RegOpenKeyExA((void*)0x80000002,key,0,0x20019,&h);
 put("CDROM_PROBE regopen ");put(key);put(" rc=");dec(rc);put("\n");
 if(!rc){char b[128];DWORD n=127,type=0;b[0]=0;rc=RegQueryValueExA(h,val,0,&type,b,&n);
  put("CDROM_PROBE regquery ");put(val);put(" rc=");dec(rc);put(" type=");dec(type);put(" val=[");put(b);put("]\n");}}
static void put(const char*); static void dec(DWORD);
struct mci_open { DWORD cb; UINT dev; const char *type; const char *elem; const char *alias; };
struct mci_status { DWORD cb; DWORD ret; DWORD item; DWORD track; };
static void mci_err(const char *tag,DWORD rc){char b[160];b[0]=0;mciGetErrorStringA(rc,b,159);put("CDROM_PROBE ");put(tag);put(" rc=");dec(rc);put(" err=[");put(b);put("]\n");}
struct finddata { DWORD attrs; DWORD ct[2]; DWORD at[2]; DWORD wt[2]; DWORD sizehi; DWORD sizelo; DWORD r0; DWORD r1; char name[260]; char alt[14]; char pad[64]; };
__declspec(dllimport) HANDLE __stdcall FindFirstFileA(const char *, struct finddata *);
__declspec(dllimport) int __stdcall FindNextFileA(HANDLE, struct finddata *);
__declspec(dllimport) int __stdcall FindClose(HANDLE);
static HANDLE out_h; static HANDLE file_h;
static int slen(const char *s){int n=0;while(s[n])n++;return n;}
static void put(const char *s){DWORD w;WriteFile(out_h,s,slen(s),&w,0);if(file_h&&file_h!=(HANDLE)-1)WriteFile(file_h,s,slen(s),&w,0);OutputDebugStringA(s);}
static void putn(const char *s,int n){DWORD w;WriteFile(out_h,s,n,&w,0);if(file_h&&file_h!=(HANDLE)-1)WriteFile(file_h,s,n,&w,0);}
static void hex(DWORD v){char b[11];const char *d="0123456789abcdef";b[0]='0';b[1]='x';for(int i=0;i<8;i++)b[2+i]=d[(v>>((7-i)*4))&15];b[10]=0;put(b);}
static void dec(DWORD v){char b[12];int i=11;b[i]=0;if(!v)b[--i]='0';while(v){b[--i]='0'+v%10;v/=10;}put(b+i);}
void _start(void){
  out_h = GetStdHandle((DWORD)-11);
  file_h = CreateFileA("Z:\\work50\\cdrom_probe_out.txt", 0x40000000UL, 0, 0, 2, 0, 0);
  put("CDROM_PROBE logical="); hex(GetLogicalDrives()); put("\n");
  const char *roots[3] = {"C:\\","D:\\","Z:\\"};
  for(int i=0;i<3;i++){put("CDROM_PROBE drivetype ");put(roots[i]);put("=");dec(GetDriveTypeA(roots[i]));put(" err=");dec(GetLastError());put("\n");}
  char label[64]; char fsname[64]; DWORD serial=0,maxlen=0,flags=0;
  label[0]=0;fsname[0]=0;
  int ok = GetVolumeInformationA("D:\\",label,64,&serial,&maxlen,&flags,fsname,64);
  put("CDROM_PROBE volinfo ok=");dec(ok);put(" err=");dec(GetLastError());put(" label=");put(label);put(" fs=");put(fsname);put(" serial=");hex(serial);put("\n");
  struct finddata fd; HANDLE fh = FindFirstFileA("D:\\*", &fd);
  put("CDROM_PROBE findfirst=");hex((DWORD)fh);put(" err=");dec(GetLastError());put("\n");
  if(fh != (HANDLE)-1){
    do{ put("CDROM_PROBE entry ");put(fd.name);put(" size=");dec(fd.sizelo);put(" attrs=");hex(fd.attrs);put("\n"); }while(FindNextFileA(fh,&fd));
    FindClose(fh);
  }
  HANDLE f = CreateFileA("D:\\README.TXT", 0x80000000UL, 1, 0, 3, 0, 0);
  put("CDROM_PROBE open_readme=");hex((DWORD)f);put(" err=");dec(GetLastError());put("\n");
  if(f != (HANDLE)-1){
    char buf[128]; DWORD got=0;
    int rok = ReadFile(f,buf,127,&got,0);
    put("CDROM_PROBE read ok=");dec(rok);put(" got=");dec(got);put(" data=[");putn(buf,got);put("]\n");
    CloseHandle(f);
  }
  regq("Software\\Microsoft\\Windows NT\\CurrentVersion\\MCI32","CDAudio");
  regq("Software\\Microsoft\\Windows NT\\CurrentVersion\\MCI32","cdaudio");
  regq("Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32","wave");
  regq("Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32","cdaudio");
  put("CDROM_PROBE loadlib mcicda=");hex((DWORD)LoadLibraryA("mcicda.dll"));put(" err=");dec(GetLastError());put("\n");
  { const char *devs[5]={"\\.\D:","D:","D:\\","\\?\D:\\","\\.\D:\\"}; int i;
    for(i=0;i<5;i++){ void *h=CreateFileA(devs[i],0x80000000UL,3,0,3,0x02000000UL,0);
      put("CDROM_PROBE devopen ");put(devs[i]);put(" h=");hex((DWORD)h);put(" err=");dec(GetLastError());put("\n");
      if(h!=(void*)-1){ char buf[1024]; DWORD got=0; int ok=DeviceIoControl(h,0x24000,0,0,buf,1024,&got,0);
        put("CDROM_PROBE ioctl_toc ok=");dec(ok);put(" err=");dec(GetLastError());put(" got=");dec(got);put("\n"); CloseHandle(h); } } }
  put("CDROM_PROBE waveOutDevs=");dec(waveOutGetNumDevs());put(" auxDevs=");dec(auxGetNumDevs());put(" midiOutDevs=");dec(midiOutGetNumDevs());put("\n");
  { void *hd=OpenDriverA("cdaudio",0,0); put("CDROM_PROBE opendriver cdaudio=");hex((DWORD)hd);put(" err=");dec(GetLastError());put("\n");
    if(hd){ put("CDROM_PROBE drv_queryidentify=");dec(SendDriverMessage(hd,0x80e,0,0));put("\n"); CloseDriver(hd,0,0); }
    void *hm=LoadLibraryA("mcicda.dll"); void *dp=hm?GetProcAddress(hm,"DriverProc"):0;
    put("CDROM_PROBE mcicda DriverProc=");hex((DWORD)dp);put("\n");
    if(dp){ typedef long (__stdcall *DP)(DWORD,void*,UINT,long,long); DP fn=(DP)dp;
      put("CDROM_PROBE DriverProc DRV_LOAD=");dec(fn(0,0,1,0,0));put("\n");
      put("CDROM_PROBE DriverProc DRV_ENABLE=");dec(fn(0,0,2,0,0));put("\n");
      long id=fn(0,0,3,0,0); put("CDROM_PROBE DriverProc DRV_OPEN id=");dec(id);put(" err=");dec(GetLastError());put("\n");
      if(id){ put("CDROM_PROBE DriverProc MCI_OPEN_DRIVER=");dec(fn(id,0,0x806,0,0));put("\n"); fn(id,0,4,0,0); }
    } }
  struct mci_open op; op.cb=0;op.dev=0;op.type="cdaudio";op.elem=0;op.alias=0;
  DWORD rc=mciSendCommandA(0,0x803,0x2000,&op); mci_err("mci_open_cdaudio",rc); put("CDROM_PROBE mci dev=");dec(op.dev);put("\n");
  if(!rc){ struct mci_status st; st.cb=0;st.ret=0;st.item=3;st.track=0;
    rc=mciSendCommandA(op.dev,0x814,0x100,&st); mci_err("mci_status_tracks",rc); put("CDROM_PROBE tracks=");dec(st.ret);put("\n");
    mciSendCommandA(op.dev,0x804,0,0); }
  struct mci_open op2; op2.cb=0;op2.dev=0;op2.type=0;op2.elem="D:";op2.alias=0;
  rc=mciSendCommandA(0,0x803,0x200,&op2); mci_err("mci_open_elem_D",rc); put("CDROM_PROBE mci2 dev=");dec(op2.dev);put("\n");
  if(!rc) mciSendCommandA(op2.dev,0x804,0,0);
  put("CDROM_PROBE done\n");
  if(file_h&&file_h!=(HANDLE)-1)CloseHandle(file_h);
  ExitProcess(0);
}
