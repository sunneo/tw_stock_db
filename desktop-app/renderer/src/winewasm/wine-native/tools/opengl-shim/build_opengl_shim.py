#!/usr/bin/env python3
"""Build the PE32 opengl32 shim with the x86_64 MinGW toolchain on
DESKTOP-Q0R4M94 (same freestanding recipe as tools/ddraw-shim).
Usage: python build_opengl_shim.py [out_dir]   (default: script dir/out)
Exports come from opengl32.def next to this script.
"""
import os, struct, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
IMPORTS = {
    "kernel32": ["GetProcessHeap@0", "HeapAlloc@12", "HeapFree@12",
                 "GetModuleHandleA@4", "GetProcAddress@8"],
    "user32": ["WindowFromDC@4", "GetClientRect@8"],
    "gdi32": ["StretchDIBits@52"],
}
def run(args):
    print("+", " ".join(args), flush=True)
    r = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=55)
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
    obj = os.path.join(out, "opengl_shim.o")
    run(["gcc", "-m32", "-ffreestanding", "-fno-builtin", "-O2",
         "-march=i586", "-mno-mmx", "-mno-sse", "-mno-sse2",
         "-Wall", "-c", "-o", obj, os.path.join(HERE, "opengl_shim.c")])
    dll = os.path.join(out, "opengl32.dll")
    run(["ld", "-mi386pe", "--shared", "--kill-at", "-e", "_DllMain@12",
         "-o", dll, obj, os.path.join(HERE, "opengl32.def"), "-L" + out] + libs)
    data = open(dll, "rb").read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    machine = struct.unpack_from("<H", data, pe + 4)[0]
    assert data[:2] == b"MZ" and machine == 0x14C, hex(machine)
    for name in (b"wglCreateContext", b"glClear", b"kernel32.dll", b"gdi32.dll"):
        assert name in data, name
    print(f"OK {dll} size={len(data)} machine=0x{machine:x}")
    return 0
if __name__ == "__main__":
    raise SystemExit(main())
