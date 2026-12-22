#!/usr/bin/env python3
"""Regenerate ../host_shims.js from the built ddraw/dsound/opengl32/d3d8 shim DLLs.

Usage: python build_ddraw_shim.py && python ../dsound-shim/build_dsound_shim.py && python ../opengl-shim/build_opengl_shim.py && python ../d3d8-shim/build_d3d8_shim.py
       python embed_host_shims.py
The embedded copies are what ships in the patch bundle (HANDOFF 2.225);
game-directory copies are replaced at run time by injectHostShims.
"""
import base64, hashlib, os
HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.dirname(HERE)
SHIMS = [('ddraw.dll', os.path.join(HERE, 'ddraw-shim', 'out', 'ddraw.dll')),
         ('dsound.dll', os.path.join(HERE, 'dsound-shim', 'out', 'dsound.dll')),
         ('opengl32.dll', os.path.join(HERE, 'opengl-shim', 'out', 'opengl32.dll')),
         ('d3d8.dll', os.path.join(HERE, 'd3d8-shim', 'out', 'd3d8.dll')),
         ('d3d9.dll', os.path.join(HERE, 'd3d9-shim', 'out', 'd3d9.dll')),
         ('dxgi.dll', os.path.join(HERE, 'dxgi-shim', 'out', 'dxgi.dll')),
         ('d3d10.dll', os.path.join(HERE, 'd3d10-shim', 'out', 'd3d10.dll')),
         ('dinput.dll', os.path.join(HERE, 'dinput8-shim', 'out', 'dinput.dll')),
         ('dinput8.dll', os.path.join(HERE, 'dinput8-shim', 'out', 'dinput8.dll')),
         ('dmusic.dll', os.path.join(HERE, 'dmusic-shim', 'out', 'dmusic.dll')),
         ('quartz.dll', os.path.join(HERE, 'quartz-shim', 'out', 'quartz.dll')),
         ('dpnet.dll', os.path.join(HERE, 'dpnet-shim', 'out', 'dpnet.dll')),
         ('xinput1_3.dll', os.path.join(HERE, 'xinput-shim', 'out', 'xinput1_3.dll')),
         ('xinput9_1_0.dll', os.path.join(HERE, 'xinput-shim', 'out', 'xinput9_1_0.dll')),
         ('xinput1_4.dll', os.path.join(HERE, 'xinput-shim', 'out', 'xinput1_4.dll')),
         ('dsetup.dll', os.path.join(HERE, 'dsetup-shim', 'out', 'dsetup.dll')),
         ('dsetup32.dll', os.path.join(HERE, 'dsetup-shim', 'out', 'dsetup32.dll')),
         ('d3dxof.dll', os.path.join(HERE, 'd3dxof-shim', 'out', 'd3dxof.dll')),
         ('dplayx.dll', os.path.join(HERE, 'dplayx-shim', 'out', 'dplayx.dll'))]
def b64js(data):
    s = base64.b64encode(data).decode()
    return '\n'.join("    '%s' +" % s[i:i+100] for i in range(0, len(s), 100)).rstrip('+')
out = open(os.path.join(BASE, 'host_shims.js'), encoding='utf-8').read()
head = out[:out.index('const SHIMS = {')]
tail = out[out.index('};\nfunction decode'):]
body = 'const SHIMS = {\n'
for name, path in SHIMS:
    data = open(path, 'rb').read()
    print(name, len(data), hashlib.md5(data).hexdigest())
    body += "  '%s': { size: %d, md5: '%s', b64:\n%s },\n" % (
        name, len(data), hashlib.md5(data).hexdigest(), b64js(data))
open(os.path.join(BASE, 'host_shims.js'), 'w', encoding='utf-8', newline='\n').write(head + body + tail)
print('host_shims.js regenerated')
