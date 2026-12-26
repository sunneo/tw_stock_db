#!/usr/bin/env python3
"""建置 DirectDraw 全螢幕切換與色盤驗收程式 ddraw_mode_test.exe（不需 32 位元 C 執行期）：python build_ddraw_mode_test.py [暫存目錄]"""
import os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp()
IMPORTS = {
    'kernel32': ['GetStdHandle@4', 'WriteFile@20', 'ExitProcess@4', 'LoadLibraryA@4', 'GetProcAddress@8', 'Sleep@4',
                 'QueryPerformanceCounter@4', 'QueryPerformanceFrequency@4'],
    'user32': ['CreateWindowExA@48', 'PeekMessageA@20', 'DispatchMessageA@4', 'GetClientRect@8', 'SetWindowPos@28', 'ShowWindow@8',
               'GetDC@4', 'ReleaseDC@8'],
    'gdi32': ['GetPixel@12'],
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
obj = os.path.join(OUT, 'ddraw_mode_test.o')
exe = os.path.join(HERE, 'ddraw_mode_test.exe')
run('gcc', '-m32', '-ffreestanding', '-fno-builtin', '-fno-stack-protector', '-mno-stack-arg-probe',
    '-fno-tree-loop-distribute-patterns', '-O2', '-march=i586', '-mno-mmx', '-mno-sse', '-Wall', '-c', '-o', obj,
    os.path.join(HERE, 'ddraw_mode_test.c'))
run('ld', '-mi386pe', '-s', '-e', '_start', '--subsystem', 'windows', '-o', exe, obj, *libs)
print('OK', exe, os.path.getsize(exe))
