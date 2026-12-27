#!/usr/bin/env python3
"""Build the PE32 dsound shim with the x86_64 MinGW toolchain on
DESKTOP-Q0R4M94, same route as tools/ddraw-shim/build_ddraw_shim.py
(gcc -m32 -ffreestanding -c + dlltool -m i386 -f --32 + ld -mi386pe).
The shim is freestanding (no CRT) and imports only kernel32/ntdll.
Usage: python build_dsound_shim.py [out_dir]   (default: script dir/out)
"""
import os, struct, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
IMPORTS = {
    "kernel32": ["GetProcessHeap@0", "HeapAlloc@12", "HeapFree@12",
                 "GetTickCount@0", "InitializeCriticalSection@4",
                 "EnterCriticalSection@4", "LeaveCriticalSection@4"],
    "ntdll": ["NtCreateFile@44", "NtWriteFile@36", "NtClose@4"],
}
# 序號照微軟原版 dsound.dll：早期遊戲用序號匯入（1＝建立、2＝列舉），順序錯會呼叫到別的函式。
EXPORTS = ["DirectSoundCreate@12 @1", "DirectSoundEnumerateA@8 @2",
           "DirectSoundEnumerateW@8 @3", "DllCanUnloadNow@0 @4",
           "DllGetClassObject@12 @5", "GetDeviceID@8 @9",
           "DirectSoundCreate8@12 @11"]


def run(args):
    print("+", " ".join(args), flush=True)
    r = subprocess.run(args, capture_output=True, text=True,
                       errors="replace", timeout=55)
    if r.returncode:
        print(r.stdout[-2000:], r.stderr[-2000:])
        raise SystemExit(f"failed rc={r.returncode}: {args[0]}")
    return r


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "out")
    os.makedirs(out, exist_ok=True)
    libs = []
    for dll, funcs in IMPORTS.items():
        defpath = os.path.join(out, dll + ".def")
        with open(defpath, "w") as f:
            f.write(f"LIBRARY {dll}.dll\nEXPORTS\n" + "\n".join(funcs) + "\n")
        lib = os.path.join(out, "lib" + dll + ".a")
        run(["dlltool", "-m", "i386", "-f", "--32", "-k", "-d", defpath, "-l", lib])
        libs.append("-l" + dll)
    obj = os.path.join(out, "dsound_shim.o")
    run(["gcc", "-m32", "-ffreestanding", "-fno-builtin", "-O2",
         "-march=i586", "-mno-mmx", "-mno-sse", "-mno-sse2",
         "-Wall", "-c", "-o", obj, os.path.join(HERE, "dsound_shim.c")])
    edef = os.path.join(out, "dsound.def")
    with open(edef, "w") as f:
        f.write("LIBRARY dsound.dll\nEXPORTS\n" + "\n".join(EXPORTS) + "\n")
    dll = os.path.join(out, "dsound.dll")
    run(["ld", "-mi386pe", "--shared", "--kill-at", "-e", "_DllMain@12",
         "-o", dll, obj, edef, "-L" + out] + libs)
    data = open(dll, "rb").read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    machine = struct.unpack_from("<H", data, pe + 4)[0]
    assert data[:2] == b"MZ" and machine == 0x14C, hex(machine)
    for name in (b"DirectSoundCreate", b"kernel32.dll", b"ntdll.dll",
                 b"wasm-audio.pcm"):
        assert name in data, name
    print(f"OK {dll} size={len(data)} machine=0x{machine:x}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
