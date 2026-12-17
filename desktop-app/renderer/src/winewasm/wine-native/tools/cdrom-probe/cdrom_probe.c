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
  put("CDROM_PROBE done\n");
  if(file_h&&file_h!=(HANDLE)-1)CloseHandle(file_h);
  ExitProcess(0);
}
