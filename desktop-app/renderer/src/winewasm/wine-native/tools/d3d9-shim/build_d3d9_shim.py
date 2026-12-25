#!/usr/bin/env python3
"""Build PE32 d3d9 shim (same freestanding recipe as ddraw/opengl shims).
Usage: python build_d3d9_shim.py [out_dir]"""
import os, struct, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
IMPORTS = {
    "kernel32": ["GetProcessHeap@0", "HeapAlloc@12", "HeapFree@12",
                 "GetModuleHandleA@4", "GetProcAddress@8"],
    "user32": ["GetDC@4", "ReleaseDC@8", "GetClientRect@8"],
    "gdi32": ["StretchDIBits@52"],
}
EXPORTS = ["Direct3DCreate9@4", "Direct3DCreate9Ex@8"]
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
    obj = os.path.join(out, "d3d9_shim.o")
    run(["gcc", "-m32", "-ffreestanding", "-fno-builtin", "-O2", "-fno-strict-aliasing",
         "-march=i586", "-mno-mmx", "-mno-sse", "-mno-sse2",
         "-Wall", "-c", "-o", obj, os.path.join(HERE, "d3d9_shim.c")])
    edef = os.path.join(out, "d3d9.def")
    with open(edef, "w") as f:
        f.write("LIBRARY d3d9.dll\nEXPORTS\n" + "\n".join(EXPORTS) + "\n")
    dll = os.path.join(out, "d3d9.dll")
    run(["ld", "-mi386pe", "--shared", "--kill-at", "-e", "_DllMain@12",
         "-o", dll, obj, edef, "-L" + out] + libs)
    data = open(dll, "rb").read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    machine = struct.unpack_from("<H", data, pe + 4)[0]
    assert data[:2] == b"MZ" and machine == 0x14C, hex(machine)
    assert b"Direct3DCreate9" in data and b"Direct3DCreate9Ex" in data
    print(f"OK {dll} size={len(data)} machine=0x{machine:x}")
    return 0
if __name__ == "__main__":
    raise SystemExit(main())
