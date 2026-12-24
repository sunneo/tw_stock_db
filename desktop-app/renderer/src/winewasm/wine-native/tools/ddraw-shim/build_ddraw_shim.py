#!/usr/bin/env python3
"""Build the PE32 ddraw shim with the x86_64 MinGW toolchain on
DESKTOP-Q0R4M94 (Strawberry gcc 13.2). There is no i686 toolchain and
`gcc -m32 -shared` fails for lack of 32-bit import libs, but:
  gcc -m32 -ffreestanding -c        -> pe-i386 object
  dlltool -m i386 -f --32           -> pe-i386 import lib from a .def
  ld -mi386pe --shared              -> PE32 DLL
works (verified 2026-12-18, HANDOFF 2.121). The shim is freestanding
(no CRT) and imports only kernel32/user32/gdi32, so the import .def
files below are the whole dependency surface.
Usage: python build_ddraw_shim.py [out_dir]   (default: script dir/out)
"""
import os, struct, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
IMPORTS = {
    "kernel32": ["GetProcessHeap@0", "HeapAlloc@12", "HeapFree@12",
                 "GetTickCount@0", "GetModuleHandleA@4",
                 "Sleep@4", "GetProcAddress@8", "GetStdHandle@4", "WriteFile@20"],
    "user32": ["GetDC@4", "ReleaseDC@8", "GetClientRect@8",
               "SetWindowTextA@8", "GetForegroundWindow@0",
               "GetActiveWindow@0", "IsWindowVisible@4",
               "ClientToScreen@8"],
    "gdi32": ["StretchDIBits@52", "CreateCompatibleDC@4",
              "CreateDIBSection@24", "SelectObject@8", "DeleteDC@4",
              "DeleteObject@4", "SetStretchBltMode@8",
              "SaveDC@4", "RestoreDC@8", "IntersectClipRect@20"],
}
EXPORTS = ["DirectDrawCreate@12", "DirectDrawCreateEx@16",
           "DirectDrawEnumerateA@8", "DirectDrawEnumerateW@8",
           "DirectDrawEnumerateExA@12", "DirectDrawEnumerateExW@12",
           "DirectDrawCreateClipper@12"]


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
        run(["dlltool", "-m", "i386", "-f", "--32", "-k", "-d", defpath, "-l", lib])  # -k: import names undecorated, else Wine lookup fails -> aborting stub
        libs.append("-l" + dll)
    obj = os.path.join(out, "ddraw_shim.o")
    run(["gcc", "-m32", "-ffreestanding", "-fno-builtin", "-O2",
         "-march=i586", "-mno-mmx", "-mno-sse", "-mno-sse2",
         "-Wall", *os.environ.get("SHIM_CFLAGS", "").split(), "-c", "-o", obj, os.path.join(HERE, "ddraw_shim.c")])
    edef = os.path.join(out, "ddraw.def")
    with open(edef, "w") as f:
        f.write("LIBRARY ddraw.dll\nEXPORTS\n" + "\n".join(EXPORTS) + "\n")
    dll = os.path.join(out, "ddraw.dll")
    run(["ld", "-mi386pe", "--shared", "--kill-at", "-e", "_DllMain@12",
         "-o", dll, obj, edef, "-L" + out] + libs)
    data = open(dll, "rb").read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    machine = struct.unpack_from("<H", data, pe + 4)[0]
    assert data[:2] == b"MZ" and machine == 0x14C, hex(machine)
    for name in (b"DirectDrawCreate", b"kernel32.dll", b"gdi32.dll"):
        assert name in data, name
    print(f"OK {dll} size={len(data)} machine=0x{machine:x}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
