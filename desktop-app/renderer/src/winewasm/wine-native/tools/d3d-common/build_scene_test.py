#!/usr/bin/env python3
"""建 scene8.exe、scene9.exe（免 C 函式庫）。用法：python build_scene_test.py <輸出資料夾> [HIDDEN]；HIDDEN＝不顯示視窗，給真的 Windows 產生標準答案用"""
import os, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__)); out = sys.argv[1]; os.makedirs(out, exist_ok=True)
I = {'kernel32': ['GetStdHandle@4', 'WriteFile@20', 'ExitProcess@4', 'LoadLibraryA@4', 'GetProcAddress@8', 'GetModuleHandleA@4', 'CreateFileA@28', 'CloseHandle@4'],
     'user32': ['DefWindowProcA@16', 'RegisterClassA@4', 'AdjustWindowRect@12', 'CreateWindowExA@48', 'ShowWindow@8', 'UpdateWindow@4', 'PeekMessageA@20', 'TranslateMessage@4', 'DispatchMessageA@4']}
def run(*a): subprocess.run(list(a), check=True)
libs = []
for d, fs in I.items():
    p = os.path.join(out, d + '.def'); open(p, 'w').write('LIBRARY %s.dll\nEXPORTS\n%s\n' % (d, '\n'.join(fs)))
    lib = os.path.join(out, 'lib%s.a' % d); run('dlltool', '-m', 'i386', '-f', '--32', '-k', '-d', p, '-l', lib); libs.append(lib)
for v in '89':
    o = os.path.join(out, 'scene%s.o' % v)
    run('gcc', '-m32', '-ffreestanding', '-fno-builtin', '-fno-strict-aliasing', '-fno-stack-protector', '-mno-stack-arg-probe', '-O2', '-march=i586', '-mno-mmx', '-mno-sse', '-Wall', '-Wno-misleading-indentation', '-Wno-unused-function', *(['-DV8'] if v == '8' else []), *(['-DHIDDEN'] if 'HIDDEN' in sys.argv[2:] else []), '-c', '-o', o, os.path.join(HERE, 'scene_test.c'))
    run('ld', '-mi386pe', '-s', '-e', '_start', '--subsystem', 'windows', '-o', os.path.join(out, 'scene%s.exe' % v), o, *libs)
print('OK')
