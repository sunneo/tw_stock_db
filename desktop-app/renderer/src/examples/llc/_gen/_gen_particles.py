# -*- coding: utf-8 -*-
"""產生 ../patterns/particles.ll：examples/wine/patterns/particles.exe 的對照組。python _gen_particles.py
粒子更新與 Wine 端同一套雙精度運算（checksum 一致）；光柵用 LLVM IR 直接寫（邊函數增量、最近點貼圖、加法混合、565）。"""
import os
from _irb import Mod, V

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'patterns', 'particles.ll')
W, H, MAXN = 640, 480, 2000
TINT = [0xff9030, 0xffe060, 0x4080ff]
QUV = [(0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1)]
TEX = []
for y in range(16):
    for x in range(16):
        c = max(0, 255 - ((2 * x - 15) ** 2 + (2 * y - 15) ** 2))
        TEX.append((c >> 3 << 3 | c >> 5) if c else 0)   # 灰階，565 截位後的亮度

m = Mod("; particles.ll -- examples/wine/patterns/particles.exe 的對照組（由 _gen/_gen_particles.py 產生，不要手改）。\n"
        "; 用法：lli particles.ll [格數=60] [n=600] [cpu=20]。主機函式庫沒有整張畫面送出的介面，畫面只留在記憶體。")
for r, n_, p in [('i32', 'atoi', ['ptr']), ('i32', 'SDL_GetTicks', []), ('ptr', 'malloc', ['i32'])]:
    m.decl(r, n_, *p)
m.decl('i32', 'printf', 'ptr', varargs=True)
m.const_array('tex', 'i32', TEX)
m.const_array('tint', 'i32', TINT)
m.const_array('quv', 'i32', [v for p_ in QUV for v in p_])
for nm in ('px', 'py', 'vx', 'vy'):
    m.globs.append('@%s = global [%d x double] zeroinitializer' % (nm, MAXN))
for nm in ('life', 'maxl'):
    m.globs.append('@%s = global [%d x i32] zeroinitializer' % (nm, MAXN))
m.globs.append('@vf = global [%d x float] zeroinitializer' % (MAXN * 6 * 4))   # x y u v
m.globs.append('@vc = global [%d x i32] zeroinitializer' % MAXN)              # 每粒子一個 ARGB
for nm in ('seed', 'n'):
    m.globs.append('@%s = global i32 0' % nm)
m.globs.append('@fb = global ptr null')


def G(name, ty):
    return V(f, '@' + name, 'ptr', ty)


def lshr(v, k):
    return f.tmp_v('i32', 'lshr i32 %s, %d' % (v.name, k))


f = m.fn('i32', 'rnd')
s = f.load('i32', '@seed') * 1103515245 + 12345
f.store('i32', s, '@seed')
f.ret(lshr(s, 16) & 0x7fff)

f = m.fn('void', 'spawn', ('i32', 'i'))
i = f.args[0]
G('px', 'double')[i] = f.const('double', 320.0)
G('py', 'double')[i] = f.const('double', 360.0)
G('vx', 'double')[i] = (f.call('rnd') - 16384).to('double') / 4096.0
a = f.call('rnd').to('double') / 32768.0 * 6.0 + 2.0
G('vy', 'double')[i] = f.bin('fsub', 'double', f.const('double', -0.0), a)
life = f.call('rnd') % 60 + 30
G('life', 'i32')[i] = life
G('maxl', 'i32')[i] = life
f.ret()

f = m.fn('void', 'reset')
f.store('i32', f.const('i32', 12345), '@seed')
i = f.var('i32')
with f.loop(i, 0, f.load('i32', '@n')):
    f.call('spawn', i.get())
f.ret()

f = m.fn('i32', 'update', ('i32', 'h'))
h = f.var('i32', f.args[0])
i = f.var('i32'); j = f.var('i32')
n = f.load('i32', '@n')
with f.loop(i, 0, n):
    PX, PY, VX, VY = G('px', 'double'), G('py', 'double'), G('vx', 'double'), G('vy', 'double')
    PX[i.get()] = PX[i.get()] + VX[i.get()]
    PY[i.get()] = PY[i.get()] + VY[i.get()]
    VY[i.get()] = VY[i.get()] + 0.15
    L = G('life', 'i32')
    L[i.get()] = L[i.get()] - 1
    with f.if_(L[i.get()] <= 0):
        f.call('spawn', i.get())
    x, y = PX[i.get()], PY[i.get()]
    al = (L[i.get()] * 255) / G('maxl', 'i32')[i.get()]
    G('vc', 'i32')[i.get()] = (al << 24) | G('tint', 'i32')[i % 3]
    with f.loop(j, 0, 6):
        qu, qv = G('quv', 'i32')[j * 2], G('quv', 'i32')[j * 2 + 1]
        o = (i * 6 + j.get()) * 4
        F = G('vf', 'float')
        F[o] = (x + (qu * 16 - 8).to('double')).to('float')
        F[o + 1] = (y + (qv * 16 - 8).to('double')).to('float')
        F[o + 2] = qu.to('float')
        F[o + 3] = qv.to('float')
    for val_ in ((x * 16.0).to('i32'), (y * 16.0).to('i32'), al):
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
n = f.load('i32', '@n')
with f.loop(tv, 0, n * 6, 3):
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
        c = G('vc', 'i32')[tv / 6]
        al = lshr(c, 24)
        cr, cg, cb = (c >> 16) & 255, (c >> 8) & 255, c & 255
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
                    k = (t * al) >> 8
                    r = (cr * k) >> 8
                    g = (cg * k) >> 8
                    b = (cb * k) >> 8
                    at = line + x.get()
                    d = f.tmp_v('i32', 'zext i16 %s to i32' % fb[at].name)
                    nr = ((d >> 11) & 31) + (r >> 3)
                    ng = ((d >> 5) & 63) + (g >> 2)
                    nb = (d & 31) + (b >> 3)
                    nr = (nr > 31).sel(f.const('i32', 31), nr)
                    ng = (ng > 63).sel(f.const('i32', 63), ng)
                    nb = (nb > 31).sel(f.const('i32', 31), nb)
                    pix = (nr << 11) | (ng << 5) | nb
                    fb[at] = f.tmp_v('i16', 'trunc i32 %s to i16' % pix.name)
                w0.set(w0 + d0)
                w1.set(w1 + d1)
f.ret()

f = m.fn('i32', 'main', ('i32', 'argc'), ('ptr', 'argv'))
argc, argv = f.args
argv.elem = 'ptr'
frames = f.var('i32', 60); warm = f.var('i32', 10); rounds = f.var('i32', 20); w1 = f.var('i32', 0)
f.store('i32', f.const('i32', 600), '@n')
i = f.var('i32')
with f.loop(i, 1, argc):
    s = argv[i.get()]; s.elem = 'i8'
    c0 = s[0].to('i32')
    with f.if_((c0 >= 48) & (c0 <= 57)):
        frames.set(f.call('atoi', s))
    with f.if_(c0.eq(ord('n'))):
        with f.if_(s[1].to('i32').eq(ord('='))):
            f.store('i32', f.call('atoi', s.at(2)), '@n')
    with f.if_(c0.eq(ord('c'))):
        rounds.set(f.call('atoi', s.at(4)))
with f.if_(frames < 1):
    frames.set(1)
with f.if_(warm >= frames.get()):
    warm.set(0)
with f.if_(f.load('i32', '@n') < 1):
    f.store('i32', f.const('i32', 1), '@n')
with f.if_(f.load('i32', '@n') > MAXN):
    f.store('i32', f.const('i32', MAXN), '@n')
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
f.call('printf', 'PERF particles frames=%d n=%d warm_ms=%d steady_ms=%d ms_per_frame=%.3f cpu_ms_per_frame=%.4f raster=llvm backend=wasm\n',
       frames.get(), f.load('i32', '@n'), tw - t0.get(), t1 - tw.get(), per, cper)
f.call('printf', 'RESULT particles pass=%d fail=%d checksum=%08x\n', fail.get() ^ 1, fail.get(), check.get())
f.ret(fail.get())

open(OUT, 'w', encoding='utf-8', newline='\n').write(m.text())
print('wrote', os.path.normpath(OUT))
