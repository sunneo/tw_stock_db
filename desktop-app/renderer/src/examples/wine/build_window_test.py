#!/usr/bin/env python3
"""建置 一般視窗小程式 window_test.exe（不需 32 位元 C 執行期）：python build_window_test.py [暫存目錄]"""
import os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp()
IMPORTS = {
    'kernel32': ['ExitProcess@4', 'GetModuleHandleA@4'],
    'user32': ['RegisterClassA@4', 'CreateWindowExA@48', 'DefWindowProcA@16', 'GetMessageA@16', 'TranslateMessage@4', 'DispatchMessageA@4',
               'PostQuitMessage@4', 'MessageBoxA@16', 'CreateMenu@0', 'CreatePopupMenu@0', 'AppendMenuA@16', 'BeginPaint@8', 'EndPaint@8',
               'InvalidateRect@12', 'LoadCursorA@8', 'SetFocus@4', 'DestroyWindow@4'],
    'gdi32': ['TextOutA@20', 'GetStockObject@4'],
}


def run(*a):
    subprocess.run(list(a), check=True)


libs = []
for dll, funcs in IMPORTS.items():
    d = os.path.join(OUT, dll + '.def')
    with open(d, 'w') as f:
        f.write('LIBRARY %s.dll\nEXPORTS\n%s\n' % (dll, '\n'.join(funcs)))
    lib = os.path.join(OUT, 'lib%s.a' % dll)
    run('dlltool', '-m', 'i386', '-f', '--32', '-k', '-d', d, '-l', lib)
    libs.append(lib)
obj = os.path.join(OUT, 'window_test.o')
exe = os.path.join(HERE, 'window_test.exe')
run('gcc', '-m32', '-ffreestanding', '-fno-builtin', '-fno-stack-protector', '-mno-stack-arg-probe',
    '-fno-tree-loop-distribute-patterns', '-O2', '-march=i586', '-mno-mmx', '-mno-sse', '-Wall', '-c', '-o', obj,
    os.path.join(HERE, 'window_test.c'))
run('ld', '-mi386pe', '-s', '-e', '_start', '--subsystem', 'windows', '-o', exe, obj, *libs)
print('OK', exe, os.path.getsize(exe))
