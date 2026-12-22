#!/usr/bin/env python3
"""Build PE32 dsetup/dsetup32 shim (same freestanding recipe as xinput)."""
import os, struct, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
# 序號照微軟原版 DSETUP.DLL（早期遊戲用序號匯入，例如 FT.exe 匯入 #11）；原版沒有的排在 15 之後。
EXPORTS = [
 "DirectXRegisterApplicationA@8 @3","DirectXRegisterApplicationW@8 @4",
 "DirectXSetupA@12 @5","DirectXSetupW@12 @8",
 "DirectXUnRegisterApplicationA@8 @9","DirectXSetupSetCallback@4 @10",
 "DirectXSetupGetVersion@8 @11","DirectXSetupGetFileVersion@12 @13",
 "DirectXSetupIsAppInstalled@4 @16","DirectXUnRegisterApplicationW@8 @17"]
def run(args):
    print("+"," ".join(args),flush=True)
    r=subprocess.run(args,capture_output=True,text=True,errors="replace",timeout=55)
    if r.returncode:
        print(r.stdout[-2000:],r.stderr[-2000:]); raise SystemExit(f"failed rc={r.returncode}")
    return r
def main():
    out = sys.argv[1] if len(sys.argv)>1 else os.path.join(HERE,"out")
    os.makedirs(out,exist_ok=True)
    obj=os.path.join(out,"dsetup_shim.o")
    run(["gcc","-m32","-ffreestanding","-fno-builtin","-O2","-march=i586",
         "-mno-mmx","-mno-sse","-mno-sse2","-mno-stack-arg-probe","-Wall",
         "-c","-o",obj,os.path.join(HERE,"dsetup_shim.c")])
    for name in ("dsetup","dsetup32"):
        edef=os.path.join(out,name+".def")
        open(edef,"w").write(f"LIBRARY {name}.dll\nEXPORTS\n"+"\n".join(EXPORTS)+"\n")
        dll=os.path.join(out,name+".dll")
        run(["ld","-mi386pe","--shared","--kill-at","-e","_DllMain@12","-o",dll,obj,edef])
        data=open(dll,"rb").read()
        pe=struct.unpack_from("<I",data,0x3C)[0]
        machine=struct.unpack_from("<H",data,pe+4)[0]
        assert data[:2]==b"MZ" and machine==0x14C
        assert b"DirectXSetupGetVersion" in data
        print(f"OK {dll} size={len(data)}")
    return 0
if __name__=="__main__":
    raise SystemExit(main())
