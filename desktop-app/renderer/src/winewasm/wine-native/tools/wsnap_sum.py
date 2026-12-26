# wsnap.sh 的結果摘要；list＝列出書籤
import sys, json, os, glob, collections, subprocess, shutil
def load(p): return json.load(open(p, encoding='utf8'))
if sys.argv[1] == 'list':
    for f in sorted(glob.glob(sys.argv[2] + '/*/*.json')):
        j = load(f); b = f[:-5]
        if j.get('version') and os.path.exists(b + '.wsave'): print('%-10s %-14s %4d MB  %s  %s  %s' % (os.path.basename(os.path.dirname(f)), j['name'], j['bytes'] / 1e6, j['time'][:16], j.get('git', '?'), j.get('desc', '')))
    sys.exit()
out, snap, git = sys.argv[2:5]; ev = out + '/ev.json'
if not os.path.exists(ev): print('失敗：沒有結果'); print(open(out + '/log.txt', encoding='utf8', errors='replace').read()[-1500:]); sys.exit(1)
e = load(ev); t0 = e.get('from') or e.get('loadedAt') or 0; bad = e.get('fail') or (e.get('end') or [0, 0, None])[2]
print('輸出', out)
if bad: print('失敗：' + str(bad)[:600])
for t, m in e.get('state') or []:
    if m.get('phase') in ('done', 'error') or m.get('note'): print('%s %s（啟動後 %.1f 秒）%s %s' % ({'save': '存', 'load': '讀'}[m['op']], {'done': '完成', 'error': '失敗'}.get(m['phase'], m['phase']), t, '%d 毫秒' % m['ms'] if 'ms' in m else '', m.get('reason') or m.get('note') or ''))
if e.get('end'): print('程式結束', e['end'])
pt = [t - t0 for t in e.get('pt') or [] if t >= t0]
if t0 and pt:
    n = int(e['ended'] - t0) + 1; c = collections.Counter(int(t) for t in pt); g = sorted(((b - a, a) for a, b in zip([0] + pt, pt)), reverse=True)[:3]
    print('每秒畫面', [c[i] for i in range(n)]); print('最長沒有新畫面', '、'.join('%.2f 秒（第 %.1f 秒起）' % x for x in g))
for n in e.get('made') or []:
    p = snap + '/' + n; j = load(p + '.json'); j['git'] = git; json.dump(j, open(p + '.json', 'w', encoding='utf8'), ensure_ascii=False); s = out + '/shot-save-' + n + '.png'
    if os.path.exists(s): shutil.copy(s, p + '.png')
    print('書籤', p + '.wsave', '%d MB' % (j['bytes'] / 1e6))
sh = sorted(glob.glob(out + '/shot-*.png'), key=os.path.getmtime)
if sh:
    try:
        from PIL import Image, ImageDraw
        im = Image.new('RGB', (400 * min(4, len(sh)), 300 * ((len(sh) + 3) // 4)))
        for i, f in enumerate(sh):
            try: im.paste(Image.open(f).convert('RGB').resize((400, 300)), (i % 4 * 400, i // 4 * 300))
            except Exception: pass
            ImageDraw.Draw(im).text((i % 4 * 400 + 4, i // 4 * 300 + 4), os.path.basename(f)[5:-4].encode('ascii', 'replace').decode(), fill=(255, 255, 0))
        im.save(out + '/sheet.png'); print('截圖總表', out + '/sheet.png')
    except ImportError: print('截圖', out + '/shot-*.png')
if os.path.exists(out + '/rec.webm') and os.path.getsize(out + '/rec.webm'): print('錄影', out + '/rec.webm')
if os.path.exists(out + '/worker.cpuprofile'):
    d = load(out + '/worker.cpuprofile'); N = {n['id']: n for n in d['nodes']}; a = collections.Counter()
    for s, t in zip(d['samples'], d['timeDeltas']):
        c = N[s]['callFrame']; a['wasm（翻譯出的遊戲程式與 Unix 端）' if c['url'].startswith('wasm') else (c['functionName'] or '?') + ':' + str(c['lineNumber'] + 1)] += t / 1000
    print('剖析（毫秒，自身時間，工作執行緒）', out + '/worker.cpuprofile')
    for k, v in a.most_common(20): print('  %6d %s' % (v, k))
if os.path.exists(out + '/calls.wrec'):
    print('呼叫錄製', out + '/calls.wrec', '（重播核對：node tools/rec_replay.js）')
    print(subprocess.run(['node', os.path.dirname(os.path.abspath(sys.argv[0])) + '/rec_stat.js', out + '/calls.wrec', '20'], capture_output=True, encoding='utf8', errors='replace').stdout)
sys.exit(1 if bad else 0)
