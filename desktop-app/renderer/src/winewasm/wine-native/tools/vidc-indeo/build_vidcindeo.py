#!/usr/bin/env python3
"""編出 vidcindeo.dll（PE32、不用 CRT、只匯入 kernel32）；工具鏈同 ../dsound-shim/build_dsound_shim.py。
用法：python build_vidcindeo.py [輸出資料夾，預設 ./out]；再以 ../embed_one_shim.py 換進 host_shims.js。
"""
import os, struct, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def run(args):
    r = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=55)
    if r.stdout or r.stderr:
        print(r.stdout[-2000:], r.stderr[-2000:])
    if r.returncode:
        raise SystemExit("失敗 rc=%d：%s" % (r.returncode, args[0]))


out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "out")
os.makedirs(out, exist_ok=True)
p = lambda n: os.path.join(out, n)
open(p("kernel32.def"), "w").write("LIBRARY kernel32.dll\nEXPORTS\nGetProcessHeap@0\nHeapAlloc@12\nHeapFree@12\n")
open(p("vidcindeo.def"), "w").write("LIBRARY vidcindeo.dll\nEXPORTS\nDriverProc@20\n")
run(["dlltool", "-m", "i386", "-f", "--32", "-k", "-d", p("kernel32.def"), "-l", p("libkernel32.a")])
run(["gcc", "-m32", "-ffreestanding", "-fno-builtin", "-O2", "-march=i586", "-mno-mmx", "-mno-sse", "-Wall", "-c", "-o", p("vidcindeo.o"), os.path.join(HERE, "vidcindeo.c")])
run(["ld", "-mi386pe", "--shared", "--kill-at", "--no-insert-timestamp", "-s", "-e", "_DllMain@12", "-o", p("vidcindeo.dll"), p("vidcindeo.o"), p("vidcindeo.def"), "-L" + out, "-lkernel32"])
data = open(p("vidcindeo.dll"), "rb").read()
pe = struct.unpack_from("<I", data, 0x3C)[0]
assert struct.unpack_from("<H", data, pe + 4)[0] == 0x14C and b"DriverProc" in data
print("OK", len(data))
