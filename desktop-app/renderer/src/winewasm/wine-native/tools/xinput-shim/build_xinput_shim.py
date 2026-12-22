#!/usr/bin/env python3
"""Build PE32 xinput shim (same freestanding recipe as dpnet shim)."""
import os, struct, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
EXPORTS = ["XInputGetState@8","XInputSetState@8","XInputGetCapabilities@12",
 "XInputEnable@4","XInputGetBatteryInformation@12","XInputGetKeystroke@12",
 "XInputGetDSoundAudioDeviceGuids@12","XInputGetStateEx@8"]
def run(args):
    print("+"," ".join(args),flush=True)
    r=subprocess.run(args,capture_output=True,text=True,errors="replace",timeout=55)
    if r.returncode:
        print(r.stdout[-2000:],r.stderr[-2000:]); raise SystemExit(f"failed rc={r.returncode}")
    return r
def main():
    out = sys.argv[1] if len(sys.argv)>1 else os.path.join(HERE,"out")
    os.makedirs(out,exist_ok=True)
    obj=os.path.join(out,"xinput_shim.o")
    run(["gcc","-m32","-ffreestanding","-fno-builtin","-O2","-march=i586",
         "-mno-mmx","-mno-sse","-mno-sse2","-mno-stack-arg-probe","-Wall",
         "-c","-o",obj,os.path.join(HERE,"xinput_shim.c")])
    for name in ("xinput1_3","xinput9_1_0","xinput1_4"):
        edef=os.path.join(out,name+".def")
        open(edef,"w").write(f"LIBRARY {name}.dll\nEXPORTS\n"+"\n".join(EXPORTS)+"\n")
        dll=os.path.join(out,name+".dll")
        run(["ld","-mi386pe","--shared","--kill-at","-e","_DllMain@12","-o",dll,obj,edef])
        data=open(dll,"rb").read()
        pe=struct.unpack_from("<I",data,0x3C)[0]
        machine=struct.unpack_from("<H",data,pe+4)[0]
        assert data[:2]==b"MZ" and machine==0x14C
        assert b"XInputGetState" in data
        print(f"OK {dll} size={len(data)}")
    return 0
if __name__=="__main__":
    raise SystemExit(main())
