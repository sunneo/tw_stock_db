#!/usr/bin/env python3
"""Build PE32 cdrom_probe.exe freestanding (same route as ddraw shim, 2.121)."""
import os, subprocess, sys
HERE=os.path.dirname(os.path.abspath(__file__))
FUNCS=["GetLogicalDrives@0","GetDriveTypeA@4","GetVolumeInformationA@32","CreateFileA@28",
"ReadFile@20","CloseHandle@4","GetStdHandle@4","WriteFile@20","GetLastError@0","ExitProcess@4",
"FindFirstFileA@8","FindNextFileA@8","FindClose@4","OutputDebugStringA@4"]
def run(a):
    print("+"," ".join(a),flush=True)
    r=subprocess.run(a,capture_output=True,text=True,errors="replace",timeout=55)
    if r.returncode: print(r.stdout[-2000:],r.stderr[-2000:]); raise SystemExit(r.returncode)
def main():
    out=sys.argv[1] if len(sys.argv)>1 else os.path.join(HERE,"out"); os.makedirs(out,exist_ok=True)
    defp=os.path.join(out,"kernel32.def")
    open(defp,"w").write("LIBRARY kernel32.dll\nEXPORTS\n"+"\n".join(FUNCS)+"\n")
    run(["dlltool","-m","i386","-f","--32","-k","-d",defp,"-l",os.path.join(out,"libkernel32.a")])
    obj=os.path.join(out,"cdrom_probe.o")
    run(["gcc","-m32","-ffreestanding","-fno-builtin","-O2","-Wall","-c","-o",obj,os.path.join(HERE,"cdrom_probe.c")])
    exe=os.path.join(out,"cdrom_probe.exe")
    run(["ld","-mi386pe","--kill-at","-e","__start","-o",exe,obj,"-L"+out,"-lkernel32"])
    print(exe,os.path.getsize(exe))
if __name__=="__main__": main()
