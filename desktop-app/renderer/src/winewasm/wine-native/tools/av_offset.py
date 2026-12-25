# -*- coding: utf-8 -*-
"""量配樂相對開場影片的位置（魔法少年）：錄影裡第幾格影片出現在什麼時間、配樂第 0 秒在什麼時間。
用法：python av_offset.py <錄影.webm> <原影片.avi> <原配樂.wav> [應開始的格號=85] [影片左上角=4,17]
原版在影片第 85 格開始播配樂（0x574ff7）；「慢」＝配樂第 0 秒的時間 − 第 85 格的時間（用前後各格的直線擬合求出，不靠單一格）。"""
import sys, subprocess, numpy as np
rec, avi, wav = sys.argv[1:4]; K = int(sys.argv[4]) if len(sys.argv) > 4 else 85
W, H, FPS = 64, 48, 30
def frames(p, vf, extra=()):
    b = subprocess.run(['ffmpeg', '-v', 'error', *extra, '-i', p, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(b, 'u1').reshape(-1, H, W).astype(np.float32)
def pcm(p):
    b = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '11025', '-f', 's16le', '-'], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(b, '<i2').astype(np.float64)
src = frames(avi, f'scale={W}:{H}')
def norm(a):   # 每格減平均、除長度；幾乎全黑的不用
    v = a.reshape(len(a), -1); v = v - v.mean(1, keepdims=True); n = np.linalg.norm(v, axis=1); return v / np.maximum(n, 1e-6)[:, None], n
S, sn = norm(src)
def match(vf): r = frames(rec, vf); R, rn = norm(r); C = R @ S.T; C[:, sn < 60] = -1; return C, rn
X, Y = (sys.argv[5] if len(sys.argv) > 5 else '4,17').split(',')   # 視窗邊框與標題列：影片在錄影裡的左上角
C, rn = match(f'fps={FPS}:start_time=0,crop=640:480:{X}:{Y},scale={W}:{H}')
best = C.argmax(1); score = C.max(1); ok = (score > 0.9) & (rn > 60)
# 內容每格都不同的段落才拿來擬合：只留往前走的格
ts, ks, last = [], [], -1
for i in np.nonzero(ok)[0]:
    if best[i] != last: ts.append(i / FPS); ks.append(best[i]); last = best[i]
ts, ks = np.array(ts), np.array(ks); near = (ks > K - 5) & (ks < K + 150)
print('原影片格數', len(src), '對上', len(ks), '個換格，第', K, '格附近', int(near.sum()))
a = np.polyfit(ks[near], ts[near], 1)
for _ in range(4):
    e = ts - np.polyval(a, ks); m = near & (np.abs(e) < 0.3); a = np.polyfit(ks[m], ts[m], 1)
tk = np.polyval(a, K); print('第 %d 格 %.3f 秒；每格 %.4f 秒；用 %d 點，殘差 %.3f 秒' % (K, tk, a[0], m.sum(), np.std((ts - np.polyval(a, ks))[m])))
x, y = pcm(rec), pcm(wav); Q = 11025; L = int(1.5 * Q)
def find(seg, lo, hi):   # 在錄音 lo～hi 秒裡找這一小段，回（秒，相關）
    z = x[max(0, int(lo * Q)):int(hi * Q)]; n = 1 << int(np.ceil(np.log2(len(z) + len(seg))))
    if len(z) <= len(seg): return 0, 0
    c = np.fft.irfft(np.fft.rfft(z, n) * np.conj(np.fft.rfft(seg, n)), n)[:len(z) - len(seg)]
    cs = np.concatenate([[0], np.cumsum(z * z)]); q = c / np.sqrt(np.maximum(cs[len(seg):len(seg) + len(c)] - cs[:len(c)], 1)) / (np.linalg.norm(seg) + 1); j = int(q.argmax())
    return max(0, lo) + j / Q, q[j]
# 逐小段比對：機器忙時錄音會斷續，整段比對會失敗；每段都換算成「配樂第 0 秒在什麼時間」
off = []
for k in np.arange(0, 10, 0.75):
    t, q = find(y[int(k * Q):int(k * Q) + L], tk + k - 3, tk + k + 4.5); off.append((k, t - k - tk, q))
print('各段（配樂秒:慢:相關）', ' '.join('%.2f:%.3f:%.2f' % o for o in off))
good = [o[1] for o in off if o[2] > 0.8]
print('慢 %s 秒（相關 0.8 以上 %d／%d 段的中位數；第一個可信段 %s）' % ('%.3f' % np.median(good) if good else '量不到', len(good), len(off), '%.3f' % good[0] if good else '無'))
