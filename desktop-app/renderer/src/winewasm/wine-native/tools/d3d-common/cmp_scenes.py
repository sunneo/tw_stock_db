#!/usr/bin/env python3
"""比對兩個資料夾的 sNN.raw（320x240 BGRA）：每場景的不同像素比例、平均與最大差；另存並排圖（甲｜乙｜差 x4）。用法：python cmp_scenes.py <甲> <乙> <輸出圖> [只看場景…]"""
import glob, os, sys
import numpy as np
from PIL import Image
a, b, out = sys.argv[1:4]; only = set(sys.argv[4:]); rows = []
for f in sorted(glob.glob(os.path.join(a, 's??.raw'))):
    n = os.path.basename(f)[1:3]; g = os.path.join(b, os.path.basename(f))
    if (only and n not in only) or not os.path.exists(g): continue
    x, y = (np.fromfile(p, np.uint8).reshape(240, 320, 4)[:, :, 2::-1].astype(int) for p in (f, g)); d = np.abs(x - y).max(2)
    print('s%s 不同(>2) %6.2f%%  明顯(>32) %6.2f%%  平均差 %.2f 最大 %d' % (n, (d > 2).mean() * 100, (d > 32).mean() * 100, d.mean(), d.max()))
    rows.append(np.concatenate([x, y, np.repeat(np.minimum(255, d * 4)[:, :, None], 3, 2)], 1))
if rows:
    k = 3 if len(rows) > 6 else 1; r = [np.concatenate(rows[i:i + k] + [np.zeros_like(rows[0])] * (k - len(rows[i:i + k])), 1) for i in range(0, len(rows), k)]
    im = Image.fromarray(np.concatenate(r, 0).astype(np.uint8)); im.thumbnail((2000, 2000)); im.save(out)
