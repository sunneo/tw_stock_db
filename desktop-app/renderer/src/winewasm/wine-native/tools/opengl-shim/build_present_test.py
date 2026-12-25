#!/usr/bin/env python3
"""建 present_test.exe（免 C 函式庫，做法同 build_opengl_shim.py）。用法：python build_present_test.py <輸出資料夾>"""
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from build_opengl_shim import run
I = {'kernel32': ['GetModuleHandleA@4', 'GetCommandLineA@0', 'GetStdHandle@4', 'WriteFile@20', 'ExitProcess@4', 'GetTickCount@0', 'lstrlenA@4'],
     'user32': ['DefWindowProcA@16', 'PostQuitMessage@4', 'RegisterClassA@4', 'CreateWindowExA@48', 'GetDC@4', 'GetClientRect@8', 'PeekMessageA@20', 'DispatchMessageA@4', 'wsprintfA'],
     'gdi32': ['SetBkColor@8', 'SetTextColor@8', 'TextOutA@20'],
     'opengl32': ['glClearColor@16', 'glClear@4', 'glBegin@4', 'glEnd@0', 'glColor3f@12', 'glVertex2f@8', 'glReadPixels@28', 'wglCreateContext@4', 'wglMakeCurrent@8', 'wglSwapBuffers@4']}
out = sys.argv[1]; os.makedirs(out, exist_ok=True); libs = []
for d, fs in I.items():
    p = os.path.join(out, d + '.def'); open(p, 'w').write('LIBRARY %s.dll\nEXPORTS\n%s\n' % (d, '\n'.join(fs)))
    run(['dlltool', '-m', 'i386', '-f', '--32', '-k', '-d', p, '-l', os.path.join(out, 'lib%s.a' % d)]); libs.append('-l' + d)
o = os.path.join(out, 'present_test.o')
run(['gcc', '-m32', '-ffreestanding', '-fno-builtin', '-O2', '-march=i586', '-mno-mmx', '-mno-sse', '-c', '-o', o, os.path.join(HERE, 'present_test.c')])
run(['ld', '-mi386pe', '-e', '_start@0', '--subsystem', 'windows', '-o', os.path.join(out, 'present_test.exe'), o, '-L' + out] + libs)
print('OK')
