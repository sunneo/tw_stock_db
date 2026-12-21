#!/usr/bin/env python3
"""Regenerate ../host_shims.js from the built ddraw/dsound/opengl32 shim DLLs.

Usage: python build_ddraw_shim.py && python ../dsound-shim/build_dsound_shim.py && python ../opengl-shim/build_opengl_shim.py
       python embed_host_shims.py
The embedded copies are what ships in the patch bundle (HANDOFF 2.225);
game-directory copies are replaced at run time by injectHostShims.
"""
import base64, hashlib, os
HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.dirname(HERE)
SHIMS = [('ddraw.dll', os.path.join(HERE, 'ddraw-shim', 'out', 'ddraw.dll')),
         ('dsound.dll', os.path.join(HERE, 'dsound-shim', 'out', 'dsound.dll')),
         ('opengl32.dll', os.path.join(HERE, 'opengl-shim', 'out', 'opengl32.dll'))]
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
