#!/usr/bin/env python3
"""把 ../host_shims.js 內嵌的轉接層寫成 vendor-assets 分支的版面（內容定址檔＋manifest.json）。

用法：python publish_shims.py <vendor-assets 工作樹裡的 vendor/wine-shims 資料夾>
只寫檔，不提交、不推送。舊檔保留（使用者端快取的舊清單仍指得到）。
遠端版次比清單裡的舊（代表這份原始碼落後）就停下來，不覆蓋。
"""
import base64, hashlib, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def embedded():
    src = open(os.path.join(HERE, '..', 'host_shims.js'), encoding='utf-8').read()
    for m in re.finditer(r"^  '([^']+\.dll)': \{ size: (\d+), md5: '(\w+)',(?: rev: (\d+),)? b64:(.*?)\},\s*$", src, re.M | re.S):
        data = base64.b64decode(''.join(re.findall(r"'([A-Za-z0-9+/=]*)'", m.group(5))))
        assert len(data) == int(m.group(2)) and hashlib.md5(data).hexdigest() == m.group(3), m.group(1)
        yield m.group(1), data, int(m.group(4) or 1)


def main():
    out = sys.argv[1]
    mp = os.path.join(out, 'manifest.json')
    man = json.load(open(mp, encoding='utf-8')) if os.path.exists(mp) else {'schema': 1, 'files': {}}
    changed = []
    for name, data, rev in embedded():
        md5 = hashlib.md5(data).hexdigest()
        old = man['files'].get(name)
        if old and old['md5'] == md5 and old.get('rev', 1) == rev:
            continue
        if old and old.get('rev', 1) > rev:
            sys.exit('%s：遠端版次 %d 比本地 %d 新，不覆蓋' % (name, old['rev'], rev))
        if old and old['md5'] != md5 and old.get('rev', 1) == rev:
            sys.exit('%s：內容不同但版次相同（%d）；請用 embed_one_shim.py 重新嵌入讓版次加一' % (name, rev))
        path = '%s-%s.dll' % (name[:-4], md5[:12])
        open(os.path.join(out, path), 'wb').write(data)
        man['files'][name] = {'path': path, 'size': len(data), 'md5': md5, 'sha256': hashlib.sha256(data).hexdigest(), 'rev': rev}
        changed.append(name)
    open(mp, 'w', encoding='utf-8', newline='\n').write(json.dumps(man, indent=2, ensure_ascii=False) + '\n')
    print('清單 %d 檔，這次更新 %d：%s' % (len(man['files']), len(changed), ' '.join(changed) or '（無）'))


if __name__ == '__main__':
    main()
