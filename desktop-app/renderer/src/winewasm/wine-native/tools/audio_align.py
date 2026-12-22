# -*- coding: utf-8 -*-
"""比對擷取到的聲音與原始音檔（例：魔法少年開場與 music/bgm01.wav）。

用法：python -I audio_align.py <擷取.wav> <原始.wav> [--win 秒] [--json 輸出]
做法：兩邊轉單聲道 11025 Hz；以原始檔前 8 秒在擷取檔裡做正規化互相關找起點；
之後逐視窗（預設 2 秒）在前後 1.5 秒內找最佳位移，列出位移、相關係數、兩邊均方根。
位移穩定且相關係數高＝一致；位移階梯變化＝掉段或重複；相關係數低＝內容不對或爆音。
"""
import sys, json, wave
import numpy as np

RATE = 11025


def load(path):
    w = wave.open(path, 'rb')
    ch, sw, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
    raw = w.readframes(n)
    w.close()
    if sw == 2:
        a = np.frombuffer(raw, '<i2').astype(np.float64)
    else:
        a = (np.frombuffer(raw, 'u1').astype(np.float64) - 128) * 256
    a = a.reshape(-1, ch).mean(axis=1)
    if rate % RATE == 0:
        k = rate // RATE
        a = a[: len(a) // k * k].reshape(-1, k).mean(axis=1)
    else:
        t = np.arange(int(len(a) * RATE / rate)) * rate / RATE
        a = np.interp(t, np.arange(len(a)), a)
    return a


def ncc(hay, needle):
    """needle 在 hay 每個起點的正規化相關係數。"""
    n = len(needle)
    if len(hay) < n:
        return np.zeros(0)
    nd = needle - needle.mean()
    size = 1
    while size < len(hay) + n:
        size *= 2
    c = np.fft.irfft(np.fft.rfft(hay, size) * np.conj(np.fft.rfft(nd, size)), size)[: len(hay) - n + 1]
    s1 = np.concatenate([[0], np.cumsum(hay)])
    s2 = np.concatenate([[0], np.cumsum(hay * hay)])
    var = (s2[n:] - s2[:-n]) - (s1[n:] - s1[:-n]) ** 2 / n
    den = np.sqrt(np.maximum(var, 1e-9) * max((nd * nd).sum(), 1e-9))
    return c / den


def main():
    args = sys.argv[1:]
    win = 2.0
    out = None
    if '--win' in args:
        i = args.index('--win'); win = float(args[i + 1]); del args[i:i + 2]
    if '--json' in args:
        i = args.index('--json'); out = args[i + 1]; del args[i:i + 2]
    cap, ref = load(args[0]), load(args[1])
    rms = lambda x: float(np.sqrt(np.mean(x * x))) if len(x) else 0.0
    head = ref[: 8 * RATE]
    c = ncc(cap, head)
    if not len(c):
        print('擷取檔短於 8 秒，無法對齊'); return 1
    start = int(np.argmax(c))
    res = {'capSec': len(cap) / RATE, 'refSec': len(ref) / RATE, 'capRms': rms(cap), 'capPeak': float(np.abs(cap).max()),
           'startSec': start / RATE, 'headCorr': float(c[start]), 'rows': []}
    n = int(win * RATE); slack = int(1.5 * RATE); lag = start
    for off in range(0, len(ref) - n + 1, n):
        lo = max(0, off + lag - slack); hi = min(len(cap), off + lag + n + slack)
        if hi - lo < n:
            break
        cc = ncc(cap[lo:hi], ref[off:off + n])
        j = int(np.argmax(cc))
        got = lo + j - off
        row = {'refSec': off / RATE, 'lagSec': got / RATE, 'corr': float(cc[j]),
               'refRms': rms(ref[off:off + n]), 'capRms': rms(cap[lo + j:lo + j + n])}
        res['rows'].append(row)
        if row['corr'] > 0.5:
            lag = got
    good = [r for r in res['rows'] if r['corr'] > 0.8]
    res['goodWindows'] = len(good)
    res['windows'] = len(res['rows'])
    res['lagSpreadSec'] = (max(r['lagSec'] for r in good) - min(r['lagSec'] for r in good)) if good else None
    print('擷取 %.1f 秒（均方根 %.0f、峰值 %.0f）；起點 %.3f 秒，前 8 秒相關係數 %.3f' % (res['capSec'], res['capRms'], res['capPeak'], res['startSec'], res['headCorr']))
    print('視窗 %d，相關係數>0.8 的 %d，這些視窗的位移範圍 %s 秒' % (res['windows'], res['goodWindows'], res['lagSpreadSec']))
    for r in res['rows'][:60]:
        print('  原始 %6.1f 秒 位移 %8.3f 相關 %.3f 均方根 %5.0f/%5.0f' % (r['refSec'], r['lagSec'], r['corr'], r['capRms'], r['refRms']))
    if out:
        json.dump(res, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return 0


if __name__ == '__main__':
    sys.exit(main())
