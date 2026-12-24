#!/usr/bin/env python3
"""建置旋轉材質立方體（不需 32 位元 C 執行期）：python build_cubes.py [暫存目錄] [名稱...]
名稱可指定只建哪幾支（例如 3d/cube_3d），不給就全建。"""
import os, subprocess, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp()
ONLY = sys.argv[2:]
IMPORTS = {
    "kernel32": ["GetStdHandle@4", "WriteFile@20", "ExitProcess@4", "LoadLibraryA@4", "GetProcAddress@8",
                 "GetModuleHandleA@4", "GetTickCount@0", "CreateFileA@28", "CloseHandle@4",
                 "GetCommandLineA@0", "QueryPerformanceCounter@4", "QueryPerformanceFrequency@4"],
    "user32": ["DefWindowProcA@16", "RegisterClassA@4", "AdjustWindowRect@12", "CreateWindowExA@48", "ShowWindow@8",
               "UpdateWindow@4", "PeekMessageA@20", "TranslateMessage@4", "DispatchMessageA@4", "GetDC@4"],
    "gdi32": ["GetStockObject@4", "ChoosePixelFormat@8", "SetPixelFormat@12", "SwapBuffers@4"],
}

def run(*a):
    subprocess.run(list(a), check=True)

libs = []
for dll, funcs in IMPORTS.items():
    d = os.path.join(OUT, dll + ".def")
    with open(d, "w") as f:
        f.write("LIBRARY %s.dll\nEXPORTS\n%s\n" % (dll, "\n".join(funcs)))
    lib = os.path.join(OUT, "lib%s.a" % dll)
    run("dlltool", "-m", "i386", "-f", "--32", "-k", "-d", d, "-l", lib)
    libs.append(lib)
for name in ("cube_d3d7", "cube_d3d8", "cube_d3d9", "cube_gl", "3d/cube_3d", "patterns/particles", "patterns/scene3d_overlay2d",
             "patterns/glide_like", "patterns/d3d_like"):
    if ONLY and name not in ONLY:
        continue
    obj = os.path.join(OUT, os.path.basename(name) + ".o")
    exe = os.path.join(HERE, name + ".exe")
    run("gcc", "-m32", "-ffreestanding", "-fno-builtin", "-fno-stack-protector", "-mno-stack-arg-probe", "-O2",
        "-march=i586", "-mno-mmx", "-mno-sse", "-Wall", "-Wno-unused-function", "-c", "-o", obj,
        os.path.join(HERE, name + ".c"))
    run("ld", "-mi386pe", "-s", "-e", "_start", "--subsystem", "windows", "-o", exe, obj, *libs)
    print("OK", name, os.path.getsize(exe))
# 舊的兩支世代驗收範例用同一套匯入庫重建
for name in ("d3d8test", "d3d9test"):
    if ONLY and name not in ONLY:
        continue
    obj = os.path.join(OUT, name + ".o")
    exe = os.path.join(HERE, name + ".exe")
    run("gcc", "-m32", "-ffreestanding", "-fno-builtin", "-fno-stack-protector", "-mno-stack-arg-probe", "-O2",
        "-march=i586", "-mno-mmx", "-mno-sse", "-DWINE_EXAMPLE_FREESTANDING", "-c", "-o", obj, os.path.join(HERE, name + ".c"))
    run("ld", "-mi386pe", "-s", "--kill-at", "-e", "__start", "--subsystem", "console", "-o", exe, obj, *libs)
    print("OK", name, os.path.getsize(exe))
