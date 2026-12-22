# -*- coding: utf-8 -*-
"""把取樣器的逐幀畫面（SAMPLER_FRAME_DIR）與聲音（SAMPLER_PCM_WAV）合成影片。

用法：python mkvideo.py <result.json> <輸出.mp4> [--audio <聲音.wav>] [--ffmpeg <路徑>]
- 畫面逐幀、照實際停留時間、不插幀；主檔無失真（libx264 -qp 0）。
- 聲音時間軸：聲音檔第 0 秒＝result.json 的 cdAudio.firstT，和畫面同一個時鐘。
- 另產生 25 MB 以下的壓縮副本（檔名加 -small）。
- 遊戲中途換解析度時，各幀先裁掉表面的填充列（presentStats.bySize 記的內容尺寸），母檔置中不縮放、
  壓縮副本放大填滿畫布；需要 Pillow（沒有就照舊貼左上角並警告）。
- 列出孤立幀（前後兩幀相同、只有它不同）與聲音均方根／峰值。
"""
import hashlib, json, math, os, subprocess, sys, wave
from array import array

FFMPEG = r'J:\Downloads\softwares\ffmpeg-x86\bin\ffmpeg.exe'
SMALL_LIMIT = 25 * 1000 * 1000


def wav_stats(path):
    w = wave.open(path, 'rb')
    a = array('h', w.readframes(w.getnframes()))
    sec = w.getnframes() / w.getframerate()
    w.close()
    if not a:
        return sec, 0.0, 0
    return sec, math.sqrt(sum(v * v for v in a) / len(a)), max(max(a), -min(a))


def layout(res, r, result):
    """回傳（置中版, 放大版）兩組幀檔路徑；尺寸一致時就是原檔。"""
    orig = [a['file'] for a in r]
    try:
        from PIL import Image
    except ImportError:
        print('沒有 Pillow：換解析度的幀不置中'); return orig, orig
    content = {}
    for k in ((res.get('presentStats') or {}).get('bySize') or {}):
        c, s = (tuple(int(v) for v in part.split('x')) for part in k.split('/'))
        if c != s:
            content[s] = c
    sizes = []
    for f in orig:
        with Image.open(f) as im:
            sizes.append(im.size)
    cw = max(content.get(s, s)[0] for s in sizes)
    ch = max(content.get(s, s)[1] for s in sizes)
    if all(content.get(s, s) == s == (cw, ch) for s in sizes):
        return orig, orig
    d = os.path.splitext(os.path.abspath(result))[0] + '.layout'
    os.makedirs(d, exist_ok=True)
    centered, filled = [], []
    for i, f in enumerate(orig):
        with Image.open(f) as im:
            w, h = content.get(sizes[i], sizes[i])
            crop = im.convert('RGB').crop((0, 0, w, h))
        a = Image.new('RGB', (cw, ch))
        a.paste(crop, ((cw - w) // 2, (ch - h) // 2))
        k = min(cw / w, ch / h)
        z = crop.resize((round(w * k), round(h * k)), Image.BILINEAR)
        b = Image.new('RGB', (cw, ch))
        b.paste(z, ((cw - z.width) // 2, (ch - z.height) // 2))
        for img, out, tag in ((a, centered, 'c'), (b, filled, 'f')):
            p = os.path.join(d, '%s%05d.png' % (tag, i))
            img.save(p, compress_level=1)
            out.append(p.replace(os.sep, '/'))
    return centered, filled


def main():
    args = sys.argv[1:]
    opt = {'--audio': None, '--ffmpeg': FFMPEG}
    for k in list(opt):
        if k in args:
            i = args.index(k); opt[k] = args[i + 1]; del args[i:i + 2]
    result, out = args[0], args[1]
    res = json.load(open(result, encoding='utf-8'))
    r = res['recFrames']
    if not r:
        print('沒有畫面'); return 1
    end = max(r[-1]['t'] + 0.5, res.get('wallSec') or 0)
    def concat(name, files):
        lst = os.path.splitext(result)[0] + name
        with open(lst, 'w', encoding='utf-8') as f:
            for i, a in enumerate(r):
                d = (r[i + 1]['t'] if i + 1 < len(r) else end) - a['t']
                f.write("file '%s'\nduration %.3f\n" % (files[i], max(d, 0.001)))
            f.write("file '%s'\n" % files[-1])
        return lst

    centered, filled = layout(res, r, result)
    lst = concat('.concat.txt', centered)
    lst_small = concat('.concat-small.txt', filled)
    audio, delay = [], 0
    if opt['--audio']:
        sec, rms, peak = wav_stats(opt['--audio'])
        first = (res.get('cdAudio') or {}).get('firstT')
        if peak and first is not None:
            delay = first - r[0]['t']
            audio = ['-i', opt['--audio']]
            print('聲音 %.1f 秒，均方根 %.0f，峰值 %d，比畫面起點晚 %.2f 秒' % (sec, rms, peak, delay))
        else:
            print('聲音檔是靜音或沒有時間戳，影片不含聲音')
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)

    def enc(dst, vargs, aargs, lst=lst):
        cmd = [opt['--ffmpeg'], '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst]
        if audio:
            cmd += (['-itsoffset', '%.3f' % delay] if delay >= 0 else ['-ss', '%.3f' % -delay]) + audio
        cmd += ['-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-fps_mode', 'vfr'] + vargs
        if audio:
            cmd += ['-map', '0:v', '-map', '1:a'] + aargs
        subprocess.run(cmd + [dst], check=True)

    enc(out, ['-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv444p'], ['-c:a', 'aac', '-b:a', '192k'])
    small = os.path.splitext(out)[0] + '-small.mp4'
    for crf in (26, 32, 38):
        enc(small, ['-c:v', 'libx264', '-crf', str(crf), '-preset', 'slow', '-pix_fmt', 'yuv420p'], ['-c:a', 'aac', '-b:a', '96k'], lst_small)
        if os.path.getsize(small) <= SMALL_LIMIT:
            break
    h = [hashlib.md5(open(a['file'], 'rb').read()).hexdigest() for a in r]
    lone = [(i, r[i]['t']) for i in range(1, len(r) - 1) if h[i - 1] == h[i + 1] != h[i]]
    print('畫面 %d 幀、%d 種，%.1f–%.1f 秒，孤立幀 %d %s' % (len(r), len(set(h)), r[0]['t'], r[-1]['t'], len(lone), lone[:8]))
    print(out, os.path.getsize(out))
    print(small, os.path.getsize(small))
    return 0


if __name__ == '__main__':
    sys.exit(main())
