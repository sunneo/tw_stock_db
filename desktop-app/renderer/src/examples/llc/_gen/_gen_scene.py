# -*- coding: utf-8 -*-
"""產生 ../patterns/scene3d_overlay2d.ll：examples/wine/patterns/scene3d_overlay2d.exe 的對照組。python _gen_scene.py
頂點運算與 2D 疊圖的運算形狀同 Wine 端（checksum＝頂點座標一致）；三角形光柵用 LLVM IR 直接寫。"""
import os
from _irb import Mod, V

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'patterns', 'scene3d_overlay2d.ll')
W, H, NQ, KEY = 640, 480, 100, 0xf81f
QUV = [(0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1)]
TEX = [0xfd20 if ((x ^ y) & 4) else 0x2589 for y in range(16) for x in range(16)]
TILE = [0xffff if ((x * 7 + y * 3 + k * 5) & 7) < 3 else KEY for k in range(4) for y in range(16) for x in range(16)]

m = Mod("; scene3d_overlay2d.ll -- examples/wine/patterns/scene3d_overlay2d.exe 的對照組（由 _gen/_gen_scene.py 產生，不要手改）。\n"
        "; 用法：lli scene3d_overlay2d.ll [格數=60] [noread] [cpu=500]。畫面只留在記憶體。")
for r, n_, p in [('i32', 'atoi', ['ptr']), ('i32', 'SDL_GetTicks', []), ('ptr', 'malloc', ['i32'])]:
    m.decl(r, n_, *p)
m.decl('i32', 'printf', 'ptr', varargs=True)
m.const_array('tex', 'i32', TEX)
m.const_array('tile', 'i32', TILE)
m.const_array('quv', 'i32', [v for p_ in QUV for v in p_])
for nm in ('cx', 'cy', 'cz', 'cs', 'sn'):
    m.globs.append('@%s = global [%d x double] zeroinitializer' % (nm, NQ))
m.globs.append('@vf = global [%d x float] zeroinitializer' % (NQ * 6 * 4))
m.globs.append('@readback = global i32 1')
m.globs.append('@fb = global ptr null')


def G(name, ty):
    return V(f, '@' + name, 'ptr', ty)


def lshr(v, k):
    return f.tmp_v('i32', 'lshr i32 %s, %d' % (v.name, k))


f = m.fn('void', 'reset')
i = f.var('i32')
with f.loop(i, 0, NQ):
    k = i.get()
    G('cx', 'double')[k] = (k % 10).to('double') * 60.0 - 270.0
    G('cy', 'double')[k] = (k / 10).to('double') * 40.0 - 200.0
    G('cz', 'double')[k] = (k * 37 % 100).to('double') / 100.0 + 1.0
    G('cs', 'double')[k] = f.const('double', 1.0)
    G('sn', 'double')[k] = f.const('double', 0.0)
f.ret()

f = m.fn('i32', 'update', ('i32', 'h'))
h = f.var('i32', f.args[0])
i = f.var('i32'); j = f.var('i32')
CA, SA = 0.9995500337489875, 0.02999550020249566
with f.loop(i, 0, NQ):
    c_, s_ = G('cs', 'double')[i.get()], G('sn', 'double')[i.get()]
    c2 = c_ * CA - s_ * SA
    s2 = s_ * CA + c_ * SA
    G('cs', 'double')[i.get()] = c2
    G('sn', 'double')[i.get()] = s2
    with f.loop(j, 0, 6):
        qu, qv = G('quv', 'i32')[j * 2], G('quv', 'i32')[j * 2 + 1]
        lx, ly = (qu * 48 - 24).to('double'), (qv * 48 - 24).to('double')
        x = (G('cx', 'double')[i.get()] + lx * c2 - ly * s2) / G('cz', 'double')[i.get()] + 320.0
        y = (G('cy', 'double')[i.get()] + lx * s2 + ly * c2) / G('cz', 'double')[i.get()] + 240.0
        o = (i * 6 + j.get()) * 4
        F = G('vf', 'float')
        F[o] = x.to('float')
        F[o + 1] = y.to('float')
        F[o + 2] = qu.to('float')
        F[o + 3] = qv.to('float')
        for val_ in ((x * 16.0).to('i32'), (y * 16.0).to('i32')):
            h.set((h.get() ^ val_) * 16777619)
f.ret(h.get())

f = m.fn('void', 'clear')
fb32 = f.load('ptr', '@fb'); fb32.elem = 'i32'
i = f.var('i32')
with f.loop(i, 0, W * H // 2):
    fb32[i.get()] = f.const('i32', 0)
f.ret()

f = m.fn('void', 'raster')
fb = f.load('ptr', '@fb'); fb.elem = 'i16'
F = G('vf', 'float')
tv = f.var('i32'); x = f.var('i32'); y = f.var('i32'); x0 = f.var('i32'); x1 = f.var('i32'); y0 = f.var('i32'); y1 = f.var('i32')
w0 = f.var('float'); w1 = f.var('float')
with f.loop(tv, 0, NQ * 6, 3):
    a_ = tv * 4
    ax, ay, bx, by, cx, cy = F[a_], F[a_ + 1], F[a_ + 4], F[a_ + 5], F[a_ + 8], F[a_ + 9]
    au, av, bu, bv, cu, cv = F[a_ + 2], F[a_ + 3], F[a_ + 6], F[a_ + 7], F[a_ + 10], F[a_ + 11]
    area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    with f.if_(area.ne(0.0)):
        def mn(p, q): return (p < q).sel(p, q)
        def mx(p, q): return (p > q).sel(p, q)

        def clamp(v_, hi):
            v_ = (v_ < 0).sel(f.const('i32', 0), v_)
            return (v_ > hi).sel(f.const('i32', hi), v_)
        x0.set(clamp(mn(mn(ax, bx), cx).to('i32'), W)); x1.set(clamp(mx(mx(ax, bx), cx).to('i32') + 1, W))
        y0.set(clamp(mn(mn(ay, by), cy).to('i32'), H)); y1.set(clamp(mx(mx(ay, by), cy).to('i32') + 1, H))
        inv = f.const('float', 1.0) / area
        d0 = (by - cy) * inv
        d1 = (cy - ay) * inv
        with f.loop(y, y0.get(), y1.get()):
            py_ = y.get().to('float') + 0.5
            px_ = x0.get().to('float') + 0.5
            w0.set(((bx - px_) * (cy - py_) - (by - py_) * (cx - px_)) * inv)
            w1.set(((cx - px_) * (ay - py_) - (cy - py_) * (ax - px_)) * inv)
            line = y * W
            with f.loop(x, x0.get(), x1.get()):
                p0, p1 = w0.get(), w1.get()
                p2 = f.const('float', 1.0) - p0 - p1
                inside = (p0 >= 0.0) & (p1 >= 0.0)
                inside = inside & (p2 >= 0.0)
                with f.if_(inside):
                    u = p0 * au + p1 * bu + p2 * cu
                    v = p0 * av + p1 * bv + p2 * cv
                    ti = (((v * 16.0).to('i32') & 15) << 4) | ((u * 16.0).to('i32') & 15)
                    t = G('tex', 'i32')[ti]
                    at = line + x.get()
                    fb[at] = f.tmp_v('i16', 'trunc i32 %s to i16' % t.name)
                w0.set(w0 + d0)
                w1.set(w1 + d1)
f.ret()

f = m.fn('void', 'overlay', ('i32', 'frame'))
fb = f.load('ptr', '@fb'); fb.elem = 'i16'
x = f.var('i32'); y = f.var('i32'); r = f.var('i32'); c = f.var('i32')
rb = f.load('i32', '@readback')
with f.loop(y, 320, 480):
    line = y * W
    with f.if_(rb.ne(0)):
        with f.loop(x, 0, W):
            at = line + x.get()
            d = f.tmp_v('i32', 'zext i16 %s to i32' % fb[at].name)
            pix = ((d & 0xf7de) / 2) + ((0x001f >> 1) & 0x7bef)
            fb[at] = f.tmp_v('i16', 'trunc i32 %s to i16' % pix.name)
    with f.if_(rb.eq(0)):
        with f.loop(x, 0, W):
            fb[line + x.get()] = f.const('i16', 0x1f)
with f.loop(r, 0, 3):
    with f.loop(c, 0, 32):
        k = (c + r * 3 + f.args[0] / 8) & 3
        base = k * 256
        with f.loop(y, 0, 16):
            line = (r * 22 + 336 + y.get()) * W + c * 18 + 16
            with f.loop(x, 0, 16):
                s = G('tile', 'i32')[base + y * 16 + x.get()]
                with f.if_(s.ne(KEY)):
                    fb[line + x.get()] = f.tmp_v('i16', 'trunc i32 %s to i16' % s.name)
f.ret()

f = m.fn('i32', 'main', ('i32', 'argc'), ('ptr', 'argv'))
argc, argv = f.args
argv.elem = 'ptr'
frames = f.var('i32', 60); warm = f.var('i32', 10); rounds = f.var('i32', 500); w1 = f.var('i32', 0)
i = f.var('i32')
with f.loop(i, 1, argc):
    s = argv[i.get()]; s.elem = 'i8'
    c0 = s[0].to('i32')
    with f.if_((c0 >= 48) & (c0 <= 57)):
        frames.set(f.call('atoi', s))
    with f.if_(c0.eq(ord('n'))):
        f.store('i32', f.const('i32', 0), '@readback')
    with f.if_(c0.eq(ord('c'))):
        rounds.set(f.call('atoi', s.at(4)))
with f.if_(frames < 1):
    frames.set(1)
with f.if_(warm >= frames.get()):
    warm.set(0)
f.store('ptr', f.call('malloc', W * H * 2), '@fb')
check = f.var('i32', -2128831035); h = f.var('i32'); t0 = f.var('i32'); tw = f.var('i32'); t1 = f.var('i32'); c1 = f.var('i32')
fail = f.var('i32', 0); fi = f.var('i32'); ri = f.var('i32')
f.call('reset')
t0.set(f.call('SDL_GetTicks')); tw.set(t0.get())
with f.loop(fi, 0, frames.get()):
    with f.if_(fi.get().eq(warm.get())):
        tw.set(f.call('SDL_GetTicks'))
    check.set(f.call('update', check.get()))
    f.call('clear')
    f.call('raster')
    f.call('overlay', fi.get())
t1.set(f.call('SDL_GetTicks'))
with f.loop(ri, 0, rounds.get()):
    f.call('reset')
    h.set(-2128831035)
    with f.loop(fi, 0, frames.get()):
        h.set(f.call('update', h.get()))
    with f.if_(h.get().ne(check.get())):
        fail.set(1)
w1.set(f.call('SDL_GetTicks'))   # 上一輪是暖身，不計入
with f.loop(ri, 0, rounds.get()):
    f.call('reset')
    h.set(-2128831035)
    with f.loop(fi, 0, frames.get()):
        h.set(f.call('update', h.get()))
    with f.if_(h.get().ne(check.get())):
        fail.set(1)
c1.set(f.call('SDL_GetTicks'))
per = (t1 - tw.get()).to('double') / (frames - warm.get()).to('double')
cnt = (rounds * frames.get()).to('double')
cper = (cnt > 0.0).sel((c1 - w1.get()).to('double') / cnt, f.const('double', 0.0))
f.call('printf', 'PERF scene3d_overlay2d frames=%d readback=%d warm_ms=%d steady_ms=%d ms_per_frame=%.3f cpu_ms_per_frame=%.4f raster=llvm backend=wasm\n',
       frames.get(), f.load('i32', '@readback'), tw - t0.get(), t1 - tw.get(), per, cper)
f.call('printf', 'RESULT scene3d_overlay2d pass=%d fail=%d checksum=%08x\n', fail.get() ^ 1, fail.get(), check.get())
f.ret(fail.get())

open(OUT, 'w', encoding='utf-8', newline='\n').write(m.text())
print('wrote', os.path.normpath(OUT))
