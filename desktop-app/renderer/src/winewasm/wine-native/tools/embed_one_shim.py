#!/usr/bin/env python3
"""只替換 ../host_shims.js 裡指定的轉接層（其他轉接層的 out/ 不一定是最新，不要整份重產）。

用法：python embed_one_shim.py <建好的 dll> [<dll> ...]   （以檔名當鍵；沒有的鍵加在表尾）
"""
import base64, hashlib, os, re, sys

P = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'host_shims.js')
src = open(P, encoding='utf-8', newline='').read()
for path in sys.argv[1:]:
    name = os.path.basename(path)
    data = open(path, 'rb').read()
    s = base64.b64encode(data).decode()
    b64 = '\n'.join("    '%s' +" % s[i:i + 100] for i in range(0, len(s), 100)).rstrip('+')
    md5 = hashlib.md5(data).hexdigest()
    # 版次：內容變了就加一（執行時只有遠端版次比內嵌新才下載，見 shim_remote.js）
    old = re.search(r"^  '%s': \{ size: \d+, md5: '(\w+)',(?: rev: (\d+),)?" % re.escape(name), src, re.M)
    rev = 1 if not old else int(old.group(2) or 1) + (old.group(1) != md5)
    entry = "  '%s': { size: %d, md5: '%s', rev: %d, b64:\n%s },\n" % (name, len(data), md5, rev, b64)
    pat = re.compile(r"^  '%s': \{ size:.*?\},\r?\n" % re.escape(name), re.M | re.S)
    if '\r\n' in src:
        entry = entry.replace('\n', '\r\n')
    src, n = pat.subn(lambda m: entry, src, count=1)
    if n == 0:   # 新的轉接層：加在表尾
        src, n = re.subn(r"\r?\n\};\r?\nfunction decode", lambda m: ('\r\n' if '\r\n' in src else '\n') + entry.rstrip('\r\n') + m.group(0), src, count=1)
    if n != 1:
        sys.exit('host_shims.js 插入失敗：' + name)
    print(name, len(data))
open(P, 'w', encoding='utf-8', newline='').write(src)
