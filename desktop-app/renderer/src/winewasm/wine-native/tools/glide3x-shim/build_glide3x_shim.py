#!/usr/bin/env python3
"""建 glide3x.dll（PE32）。匯出清單直接由 glide3x_shim.c 的 API(...) 定義產生：
原版 3dfx DLL 匯出的名字是帶底線與參數位元組數的 `_grXxx@N`（D2Glide.dll 就照這個匯入），
另外附一份不帶修飾的名字給 GetProcAddress。
用法：python build_glide3x_shim.py [輸出目錄]"""
import os, re, struct, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'glide3x_shim.c')
IMPORTS = {
    'kernel32': ['GetProcessHeap@0', 'HeapAlloc@12', 'HeapFree@12', 'GetModuleHandleA@4', 'GetProcAddress@8',
                 'CreateFileA@28', 'ReadFile@20', 'CloseHandle@4'],
    'user32': ['GetActiveWindow@0', 'GetDC@4', 'ReleaseDC@8', 'GetClientRect@8', 'GetWindowRect@8', 'SetWindowPos@28', 'ClientToScreen@8', 'GetAncestor@8', 'GetWindow@8', 'IsWindowVisible@4'],
    'gdi32': ['StretchDIBits@52'],
}


def exports():
    src = open(SRC, encoding='utf-8').read()
    out = []
    for m in re.finditer(r'^API\((?:[^,()]+?),\s*(\w+)\)\(([^)]*)\)', src, re.M):
        name, args = m.group(1), m.group(2).strip()
        args = [] if args in ('', 'void') else [a.strip() for a in args.split(',')]
        out.append((name, 4 * len(args)))   # 這份檔案裡沒有超過 4 位元組的參數型別
    return out


def run(args):
    print('+', ' '.join(args), flush=True)
    r = subprocess.run(args, capture_output=True, text=True, errors='replace', timeout=120)
    if r.stdout.strip() or r.stderr.strip():
        print(r.stdout[-3000:], r.stderr[-3000:])
    if r.returncode:
        raise SystemExit('failed rc=%d: %s' % (r.returncode, args[0]))


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'out')
    os.makedirs(out, exist_ok=True)
    libs = []
    for dll, funcs in IMPORTS.items():
        d = os.path.join(out, dll + '.def')
        open(d, 'w').write('LIBRARY %s.dll\nEXPORTS\n%s\n' % (dll, '\n'.join(funcs)))
        lib = os.path.join(out, 'lib%s.a' % dll)
        run(['dlltool', '-m', 'i386', '-f', '--32', '-k', '-d', d, '-l', lib])
        libs.append('-l' + dll)
    ex = exports()
    defp = os.path.join(out, 'glide3x.def')
    with open(defp, 'w') as f:
        f.write('LIBRARY glide3x.dll\nEXPORTS\n')
        for name, n in ex:
            f.write('  _%s@%d = %s@%d\n  %s = %s@%d\n' % (name, n, name, n, name, name, n))
    obj = os.path.join(out, 'glide3x_shim.o')
    run(['gcc', '-m32', '-ffreestanding', '-fno-builtin', '-fno-tree-loop-distribute-patterns', '-O2',
         '-march=i586', '-mno-mmx', '-mno-sse', '-mno-sse2', '-Wall', '-c', '-o', obj, SRC])
    dll = os.path.join(out, 'glide3x.dll')
    run(['ld', '-mi386pe', '--shared', '-s', '-e', '_DllMain@12', '-o', dll, obj, defp, '-L' + out] + libs)
    data = open(dll, 'rb').read()
    pe = struct.unpack_from('<I', data, 0x3C)[0]
    assert data[:2] == b'MZ' and struct.unpack_from('<H', data, pe + 4)[0] == 0x14C
    assert b'_grBufferSwap@4\0' in data and b'_grDrawVertexArray@12\0' in data
    print('OK %s size=%d exports=%d' % (dll, len(data), len(ex)))


if __name__ == '__main__':
    main()
