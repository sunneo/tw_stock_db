#!/usr/bin/env python3
"""拿 MinGW 的 ddraw.h／d3d.h 逐欄位比對轉接層虛表：欄位數與每個函式的參數個數（stdcall 由被呼叫者清堆疊，
個數不符就會把呼叫端堆疊弄壞）。用法：python check_vtables.py [標頭目錄]。有不符時結束碼 1。"""
import glob, os, re, shutil, sys
HERE = os.path.dirname(os.path.abspath(__file__))
inc = sys.argv[1] if len(sys.argv) > 1 else None
if not inc:
    root = os.path.dirname(os.path.dirname(shutil.which('gcc')))
    inc = os.path.dirname(glob.glob(root + '/**/include/ddraw.h', recursive=True)[0])
strip = lambda s: re.sub(r'/\*.*?\*/|//[^\n]*', ' ', s, flags=re.S)
api = {}
for h in ('ddraw.h', 'd3d.h'):
    t = strip(open(os.path.join(inc, h), encoding='utf-8', errors='replace').read())
    for m in re.finditer(r'DECLARE_INTERFACE_\(\s*(\w+)\s*,[^)]*\)\s*\{(.*?)\n\};', t, re.S):
        ms = []
        for x in re.finditer(r'STDMETHOD(?:_\([^,]+,\s*(\w+)\)|\((\w+)\))\s*\((.*?)\)\s*PURE', m.group(2), re.S):
            a = re.sub(r'\bTHIS_?\b', '', x.group(3)).strip()
            ms.append((x.group(1) or x.group(2), 1 + (len(a.split(',')) if a else 0)))
        api[m.group(1)] = ms
src = ''.join(strip(open(os.path.join(HERE, f), encoding='utf-8').read()) for f in ('ddraw_shim.c', 'd3d6.inc'))
arity = {}
for m in re.finditer(r'static\s+[\w\s\*]*?WINAPI\s+(\w+)\s*\(([^)]*)\)', src):
    arity[m.group(1)] = len([p for p in m.group(2).split(',') if p.strip() not in ('', 'void')])
macros = {m.group(1): m.group(2).replace('\\\n', ' ') for m in re.finditer(r'#define (\w+_VT_\w+)((?:[^\n]*\\\n)*[^\n]*)', src)}
tables = {}
for m in re.finditer(r'static void \*(\w+)\[\]\s*=\s*\{(.*?)\};', src, re.S):
    body = m.group(2)
    for k, v in macros.items():
        body = re.sub(r'\b%s\b' % k, lambda _: v, body)
    tables[m.group(1)] = re.findall(r'\(void\s*\*\)\s*(\w+)', body)
WANT = {'surf_vt': 'IDirectDrawSurface7', 'dev_vt': 'IDirect3DDevice7', 'dev3_vt': 'IDirect3DDevice3',
        'dd_vt': 'IDirectDraw7', 'dd_vt2': 'IDirectDraw2', 'dd_vt7': 'IDirectDraw7', 'd3d_vt7': 'IDirect3D7', 'd3d_vt3': 'IDirect3D3',
        'd3d_vt2': 'IDirect3D2', 'd3d_vt1': 'IDirect3D', 'vb_vt': 'IDirect3DVertexBuffer7',
        'clip_vt': 'IDirectDrawClipper', 'pal_vt': 'IDirectDrawPalette', 'tex2_vt': 'IDirect3DTexture2',
        'vp3_vt': 'IDirect3DViewport3', 'light3_vt': 'IDirect3DLight', 'mat3_vt': 'IDirect3DMaterial3'}
bad = 0
for t, names in tables.items():
    i = WANT.get(t)
    if not i or i not in api:
        print('未比對的虛表', t, len(names)); continue
    m = api[i]
    if len(names) != len(m):
        print('%s 欄位數 %d，%s 是 %d' % (t, len(names), i, len(m))); bad += 1
    for k, (fn, (meth, n)) in enumerate(zip(names, m)):
        if (t, meth) == ('dd_vt', 'SetDisplayMode'):
            n = 4  # 舊版 IDirectDraw 的虛表：沒有更新率與旗標兩個參數
        if arity.get(fn) != n:
            print('%s[%d] %s：%s 需要 %d 個參數，%s 有 %s' % (t, k, i, meth, n, fn, arity.get(fn))); bad += 1
print('checked', len(tables), 'tables, mismatches', bad)
sys.exit(1 if bad else 0)
