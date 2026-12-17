#!/usr/bin/env python3
"""Build PE32 cdrom_probe.exe freestanding (same route as ddraw shim, 2.121; MCI probe 2.125)."""
import os, subprocess, sys
HERE=os.path.dirname(os.path.abspath(__file__))
FUNCS=["GetLogicalDrives@0","GetDriveTypeA@4","GetVolumeInformationA@32","CreateFileA@28",
"ReadFile@20","CloseHandle@4","GetStdHandle@4","WriteFile@20","GetLastError@0","ExitProcess@4",
"LoadLibraryA@4","GetProcAddress@8","DeviceIoControl@32","FindFirstFileA@8","FindNextFileA@8","FindClose@4","OutputDebugStringA@4","Sleep@4"]
AFUNCS=["RegOpenKeyExA@20","RegQueryValueExA@24"]
WFUNCS=["mciSendCommandA@16","mciGetErrorStringA@12","waveOutGetNumDevs@0","auxGetNumDevs@0","midiOutGetNumDevs@0","OpenDriverA@12","SendDriverMessage@16","CloseDriver@12"]
def run(a):
    print("+"," ".join(a),flush=True)
    r=subprocess.run(a,capture_output=True,text=True,errors="replace",timeout=55)
    if r.returncode: print(r.stdout[-2000:],r.stderr[-2000:]); raise SystemExit(r.returncode)
def main():
    out=sys.argv[1] if len(sys.argv)>1 else os.path.join(HERE,"out"); os.makedirs(out,exist_ok=True)
    for lib,funcs in [("kernel32",FUNCS),("winmm",WFUNCS),("advapi32",AFUNCS)]:
        defp=os.path.join(out,lib+".def")
        open(defp,"w").write(f"LIBRARY {lib}.dll\nEXPORTS\n"+"\n".join(funcs)+"\n")
        run(["dlltool","-m","i386","-f","--32","-k","-d",defp,"-l",os.path.join(out,f"lib{lib}.a")])
    obj=os.path.join(out,"cdrom_probe.o")
    run(["gcc","-m32","-ffreestanding","-fno-builtin","-O2","-Wall","-c","-o",obj,os.path.join(HERE,"cdrom_probe.c")])
    exe=os.path.join(out,"cdrom_probe.exe")
    run(["ld","-mi386pe","--kill-at","-e","__start","-o",exe,obj,"-L"+out,"-lkernel32","-lwinmm","-ladvapi32"])
    print(exe,os.path.getsize(exe))
if __name__=="__main__": main()
