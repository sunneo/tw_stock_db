#!/usr/bin/env python3
"""把 web/state_ui.js 與 terminal/private_fs.js 重新內嵌進 floating-assistant.js（格式與 scripts/embed-code-ui.js 相同，只動這兩段）。用法：python embed_state_ui.py"""
import os
SRC = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
F = os.path.join(SRC, 'floating-assistant.js')
b = open(F, 'rb').read().decode('utf-8')
for rel, tag, name in (('winewasm/wine-native/web/state_ui.js', 'WINESTATE', 'FaWineState'), ('terminal/private_fs.js', 'PRIVFS', 'FaPrivFs')):
    core = open(os.path.join(SRC, rel), 'rb').read().decode('utf-8').replace('\r\n', '\n')
    i, j = b.index('/* %s-BEGIN */' % tag), b.index('/* %s-END */' % tag)
    b = b[:i] + '/* %s-BEGIN */\nconst %s = (function () {\nconst holder = {};\n(function (module, self) {\n%s\n}).call(null, undefined, holder);\nreturn holder.%s;\n})();\n' % (tag, name, core, name) + b[j:]
open(F, 'wb').write(b.encode('utf-8'))
print('OK')
