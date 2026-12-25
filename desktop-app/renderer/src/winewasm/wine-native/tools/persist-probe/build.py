import os, subprocess, sys
H = os.path.dirname(os.path.abspath(__file__)); O = sys.argv[1]; os.makedirs(O, exist_ok=True)
I = {'kernel32': ['GetStdHandle@4', 'WriteFile@20', 'ReadFile@20', 'CreateFileA@28', 'CloseHandle@4', 'GetLastError@0', 'GetCommandLineA@0', 'CreateDirectoryA@8', 'DeleteFileA@4', 'MoveFileA@8', 'RemoveDirectoryA@4', 'GetFileAttributesA@4', 'Sleep@4', 'ExitProcess@4'],
     'advapi32': ['RegCreateKeyExA@36', 'RegSetValueExA@24', 'RegQueryValueExA@24', 'RegOpenKeyExA@20', 'RegCloseKey@4', 'RegDeleteValueA@8']}
run = lambda *a: subprocess.run(a, check=True)
for n, f in I.items():
    d = f'{O}/{n}.def'; open(d, 'w').write(f'LIBRARY {n}.dll\nEXPORTS\n' + '\n'.join(f) + '\n'); run('dlltool', '-m', 'i386', '-f', '--32', '-k', '-d', d, '-l', f'{O}/lib{n}.a')
run('gcc', '-m32', '-ffreestanding', '-fno-builtin', '-Os', '-march=i586', '-mno-sse', '-c', '-o', f'{O}/p.o', f'{H}/persist_probe.c')
run('ld', '-mi386pe', '--subsystem', 'console', '-e', '_start', '-o', f'{O}/persist_probe.exe', f'{O}/p.o', f'-L{O}', '-lkernel32', '-ladvapi32')
