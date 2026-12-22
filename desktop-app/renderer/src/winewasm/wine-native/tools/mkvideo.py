# -*- coding: utf-8 -*-
"""把取樣器的逐幀畫面（SAMPLER_FRAME_DIR）與聲音（SAMPLER_PCM_WAV）合成影片。

用法：python mkvideo.py <result.json> <輸出.mp4> [--audio <聲音.wav>] [--ffmpeg <路徑>]
- 畫面逐幀、照實際停留時間、不插幀；主檔無失真（libx264 -qp 0）。
- 聲音時間軸：聲音檔第 0 秒＝result.json 的 cdAudio.firstT，和畫面同一個時鐘。
- 另產生 25 MB 以下的壓縮副本（檔名加 -small）。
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
    lst = os.path.splitext(result)[0] + '.concat.txt'
    with open(lst, 'w', encoding='utf-8') as f:
        for i, a in enumerate(r):
            d = (r[i + 1]['t'] if i + 1 < len(r) else end) - a['t']
            f.write("file '%s'\nduration %.3f\n" % (a['file'], max(d, 0.001)))
        f.write("file '%s'\n" % r[-1]['file'])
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

    def enc(dst, vargs, aargs):
        cmd = [opt['--ffmpeg'], '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst]
        if audio:
            cmd += (['-itsoffset', '%.3f' % delay] if delay >= 0 else ['-ss', '%.3f' % -delay]) + audio
        cmd += ['-vf', 'pad=1024:768:0:0', '-fps_mode', 'vfr'] + vargs
        if audio:
            cmd += ['-map', '0:v', '-map', '1:a'] + aargs
        subprocess.run(cmd + [dst], check=True)

    enc(out, ['-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv444p'], ['-c:a', 'aac', '-b:a', '192k'])
    small = os.path.splitext(out)[0] + '-small.mp4'
    for crf in (26, 32, 38):
        enc(small, ['-c:v', 'libx264', '-crf', str(crf), '-preset', 'slow', '-pix_fmt', 'yuv420p'], ['-c:a', 'aac', '-b:a', '96k'])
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
