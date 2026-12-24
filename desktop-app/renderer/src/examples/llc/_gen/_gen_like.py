# -*- coding: utf-8 -*-
"""產生 ../patterns/glide_like.ll 與 d3d_like.ll：examples/wine/patterns 同名 .exe 的對照組。python _gen_like.py
頂點運算與 Wine 端相同（checksum 一致）；狀態切換與批次數相同，三角形光柵用 LLVM IR 直接寫（等價而非真的 Glide／Direct3D）。"""
import os
from _irb import Mod, V

HERE = os.path.dirname(os.path.abspath(__file__))
W, H = 640, 480
CA, SA = 0.9995500337489875, 0.02999550020249566


def common(name, note):
    m = Mod("; %s.ll -- examples/wine/patterns/%s.exe 的對照組（由 _gen/_gen_like.py 產生，不要手改）。\n"
            "; 用法：lli %s.ll [格數=60] [cpu=500]。畫面只留在記憶體。%s" % (name, name, name, note))
    for r, n_, p in [('i32', 'atoi', ['ptr']), ('i32', 'SDL_GetTicks', []), ('ptr', 'malloc', ['i32'])]:
        m.decl(r, n_, *p)
    m.decl('i32', 'printf', 'ptr', varargs=True)
    for g in ('fb', 'zb'):
        m.globs.append('@%s = global ptr null' % g)
    for g in ('textured', 'blend', 'ztest', 'color', 'texbase', 'texsize'):
        m.globs.append('@%s = global i32 0' % g)
    return m


def raster(m):
    """raster(a,b,c)：@vf 裡第 a、b、c 個頂點（x,y,z,u,v）。狀態讀全域變數。"""
    f = m.fn('void', 'raster', ('i32', 'a'), ('i32', 'b'), ('i32', 'c'))
    F = V(f, '@vf', 'ptr', 'float')
    A, B, C = [f.args[k] * 5 for k in range(3)]
    ax, ay, az, au, av = [F[A + k] for k in range(5)]
    bx, by, bz, bu, bv = [F[B + k] for k in range(5)]
    cx, cy, cz, cu, cv = [F[C + k] for k in range(5)]
    fb = f.load('ptr', '@fb'); fb.elem = 'i16'
    zb = f.load('ptr', '@zb'); zb.elem = 'float'
    textured, blend, ztest = f.load('i32', '@textured'), f.load('i32', '@blend'), f.load('i32', '@ztest')
    color, texbase, texsize = f.load('i32', '@color'), f.load('i32', '@texbase'), f.load('i32', '@texsize')
    TEX = V(f, '@tex', 'ptr', 'i32')
    x = f.var('i32'); y = f.var('i32'); x0 = f.var('i32'); x1 = f.var('i32'); y0 = f.var('i32'); y1 = f.var('i32')
    w0 = f.var('float'); w1 = f.var('float')

    def mn(p, q): return (p < q).sel(p, q)

    def mx(p, q): return (p > q).sel(p, q)

    def clamp(v_, hi):
        v_ = (v_ < 0).sel(f.const('i32', 0), v_)
        return (v_ > hi).sel(f.const('i32', hi), v_)
    area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    with f.if_(area.ne(0.0)):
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
                    at = line + x.get()
                    ok = f.var('i32', 1)
                    with f.if_(ztest.ne(0)):
                        z = p0 * az + p1 * bz + p2 * cz
                        with f.if_(z <= zb[at]):
                            zb[at] = z
                        with f.if_(z > zb[at]):
                            ok.set(0)
                    with f.if_(ok.get().ne(0)):
                        pix = f.var('i32', color)
                        with f.if_(textured.ne(0)):
                            u = p0 * au + p1 * bu + p2 * cu
                            v = p0 * av + p1 * bv + p2 * cv
                            size = texsize.to('float')
                            ti = (v * size).to('i32') & (texsize - 1)
                            tj = (u * size).to('i32') & (texsize - 1)
                            t = TEX[texbase + ti * texsize + tj]
                            r = ((t >> 11) & 31) * ((color >> 11) & 31) / 31
                            g = ((t >> 5) & 63) * ((color >> 5) & 63) / 63
                            b = (t & 31) * (color & 31) / 31
                            pix.set((r << 11) | (g << 5) | b)
                        with f.if_(blend.ne(0)):
                            d = f.tmp_v('i32', 'zext i16 %s to i32' % fb[at].name)
                            pix.set(((pix.get() & 0xf7de) / 2) + ((d & 0xf7de) / 2))
                        fb[at] = f.tmp_v('i16', 'trunc i32 %s to i16' % pix.get().name)
                w0.set(w0 + d0)
                w1.set(w1 + d1)
    f.ret()


def clear(m, depth):
    f = m.fn('void', 'clear')
    fb = f.load('ptr', '@fb'); fb.elem = 'i32'
    i = f.var('i32')
    with f.loop(i, 0, W * H // 2):
        fb[i.get()] = f.const('i32', 0)
    if depth:
        zb = f.load('ptr', '@zb'); zb.elem = 'float'
        with f.loop(i, 0, W * H):
            zb[i.get()] = f.const('float', 1.0)
    f.ret()


def hashv(h, v_):
    h.set((h.get() ^ v_) * 16777619)


def main(m, name, raster_name):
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
        with f.if_(c0.eq(ord('c'))):
            rounds.set(f.call('atoi', s.at(4)))
    with f.if_(frames < 1):
        frames.set(1)
    with f.if_(warm >= frames.get()):
        warm.set(0)
    f.store('ptr', f.call('malloc', W * H * 2), '@fb')
    f.store('ptr', f.call('malloc', W * H * 4), '@zb')
    check = f.var('i32', -2128831035); h = f.var('i32'); t0 = f.var('i32'); tw = f.var('i32'); t1 = f.var('i32'); c1 = f.var('i32')
    fail = f.var('i32', 0); fi = f.var('i32'); ri = f.var('i32')
    f.call('reset')
    t0.set(f.call('SDL_GetTicks')); tw.set(t0.get())
    with f.loop(fi, 0, frames.get()):
        with f.if_(fi.get().eq(warm.get())):
            tw.set(f.call('SDL_GetTicks'))
        check.set(f.call('update', check.get()))
        f.call('clear')
        f.call('draw')
    t1.set(f.call('SDL_GetTicks'))
    for timed in (False, True):
        with f.loop(ri, 0, rounds.get()):
            f.call('reset')
            h.set(-2128831035)
            with f.loop(fi, 0, frames.get()):
                h.set(f.call('update', h.get()))
            with f.if_(h.get().ne(check.get())):
                fail.set(1)
        if not timed:
            w1.set(f.call('SDL_GetTicks'))   # 上一輪是暖身，不計入
    c1.set(f.call('SDL_GetTicks'))
    per = (t1 - tw.get()).to('double') / (frames - warm.get()).to('double')
    cnt = (rounds * frames.get()).to('double')
    cper = (cnt > 0.0).sel((c1 - w1.get()).to('double') / cnt, f.const('double', 0.0))
    f.call('printf', 'PERF %s frames=%%d warm_ms=%%d steady_ms=%%d ms_per_frame=%%.3f cpu_ms_per_frame=%%.4f raster=%s backend=wasm\n' % (name, raster_name),
           frames.get(), tw - t0.get(), t1 - tw.get(), per, cper)
    f.call('printf', 'RESULT %s pass=%%d fail=%%d checksum=%%08x\n' % name, fail.get() ^ 1, fail.get(), check.get())
    f.ret(fail.get())


def write(m, name):
    out = os.path.join(HERE, '..', 'patterns', name + '.ll')
    open(out, 'w', encoding='utf-8', newline='\n').write(m.text())
    print('wrote', os.path.normpath(out))


def glide():
    NQ = 300
    QUV = [(0, 0), (1, 0), (1, 1), (0, 1)]
    m = common('glide_like', '')
    m.const_array('tex', 'i32', [0xfd20 if ((x ^ y) & (8 << k)) else 0x2589 for k in range(2) for y in range(64) for x in range(64)])
    m.const_array('quv', 'i32', [v for p in QUV for v in p])
    for nm in ('cs', 'sn'):
        m.globs.append('@%s = global [%d x double] zeroinitializer' % (nm, NQ))
    m.globs.append('@vf = global [%d x float] zeroinitializer' % (NQ * 4 * 5))

    f = m.fn('void', 'reset')
    i = f.var('i32')
    with f.loop(i, 0, NQ):
        V(f, '@cs', 'ptr', 'double')[i.get()] = f.const('double', 1.0)
        V(f, '@sn', 'ptr', 'double')[i.get()] = f.const('double', 0.0)
    f.ret()

    f = m.fn('i32', 'update', ('i32', 'h'))
    h = f.var('i32', f.args[0]); i = f.var('i32'); j = f.var('i32')
    CS, SN = V(f, '@cs', 'ptr', 'double'), V(f, '@sn', 'ptr', 'double')
    F, Q = V(f, '@vf', 'ptr', 'float'), V(f, '@quv', 'ptr', 'i32')
    with f.loop(i, 0, NQ):
        c_, s_ = CS[i.get()], SN[i.get()]
        c2 = c_ * CA - s_ * SA
        s2 = s_ * CA + c_ * SA
        CS[i.get()] = c2
        SN[i.get()] = s2
        ox = (i % 20).to('double') * 32.0 + 16.0
        oy = (i / 20).to('double') * 32.0 + 16.0
        with f.loop(j, 0, 4):
            qu, qv = Q[j * 2], Q[j * 2 + 1]
            lx, ly = (qu * 40 - 20).to('double'), (qv * 40 - 20).to('double')
            x = ox + lx * c2 - ly * s2
            y = oy + lx * s2 + ly * c2
            o = (i * 4 + j.get()) * 5
            F[o] = x.to('float')
            F[o + 1] = y.to('float')
            F[o + 2] = f.const('float', 0.0)
            F[o + 3] = qu.to('float')
            F[o + 4] = qv.to('float')
            hashv(h, (x * 16.0).to('i32'))
            hashv(h, (y * 16.0).to('i32'))
    f.ret(h.get())

    raster(m)
    clear(m, False)

    f = m.fn('void', 'draw')
    i = f.var('i32')
    f.store('i32', f.const('i32', 64), '@texsize')
    with f.loop(i, 0, NQ):
        with f.if_((i.get() & 1).eq(0)):
            g = i / 2
            mode = g % 3
            f.store('i32', mode.eq(1).sel(f.const('i32', 1), f.const('i32', 0)), '@textured')
            f.store('i32', ((g / 3) & 1) * 4096, '@texbase')
            f.store('i32', mode.eq(2).sel(f.const('i32', 1), f.const('i32', 0)), '@blend')
        r = ((i * 7) & 255) >> 3
        gg = ((i * 3) & 255) >> 2
        f.store('i32', (r << 11) | (gg << 5) | (0xc0 >> 3), '@color')
        v = i * 4
        f.call('raster', v, v + 1, v + 2)
        f.call('raster', v, v + 2, v + 3)
    f.ret()
    main(m, 'glide_like', 'llvm')
    write(m, 'glide_like')


def d3d():
    NO = 200
    QUV = [(0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1)]
    m = common('d3d_like', '')
    m.const_array('tex', 'i32', [(0xfd20 >> k) if ((x ^ y) & 4) else 0x2589 + k * 0x0841 for k in range(4) for y in range(16) for x in range(16)])
    m.const_array('quv', 'i32', [v for p in QUV for v in p])
    for nm in ('cs', 'sn'):
        m.globs.append('@%s = global [%d x double] zeroinitializer' % (nm, NO))
    for nm in ('proj', 'wm', 'mm'):
        m.globs.append('@%s = global [16 x double] zeroinitializer' % nm)
    m.globs.append('@vf = global [%d x float] zeroinitializer' % (NO * 6 * 5))

    f = m.fn('void', 'reset')
    i = f.var('i32')
    with f.loop(i, 0, NO):
        V(f, '@cs', 'ptr', 'double')[i.get()] = f.const('double', 1.0)
        V(f, '@sn', 'ptr', 'double')[i.get()] = f.const('double', 0.0)
    f.ret()

    f = m.fn('void', 'mul')   # mm = wm * proj
    D, A, B = V(f, '@mm', 'ptr', 'double'), V(f, '@wm', 'ptr', 'double'), V(f, '@proj', 'ptr', 'double')
    i = f.var('i32'); j = f.var('i32'); k = f.var('i32'); s = f.var('double', 0.0)
    with f.loop(i, 0, 4):
        with f.loop(j, 0, 4):
            s.set(0.0)
            with f.loop(k, 0, 4):
                s.set(s.get() + A[i * 4 + k.get()] * B[k * 4 + j.get()])
            D[i * 4 + j.get()] = s.get()
    f.ret()

    f = m.fn('i32', 'update', ('i32', 'h'))
    h = f.var('i32', f.args[0]); i = f.var('i32'); j = f.var('i32')
    CS, SN = V(f, '@cs', 'ptr', 'double'), V(f, '@sn', 'ptr', 'double')
    P, WM, MM = V(f, '@proj', 'ptr', 'double'), V(f, '@wm', 'ptr', 'double'), V(f, '@mm', 'ptr', 'double')
    F, Q = V(f, '@vf', 'ptr', 'float'), V(f, '@quv', 'ptr', 'i32')
    with f.loop(j, 0, 16):
        P[j.get()] = f.const('double', 0.0)
    for at, val_ in ((0, 1.35), (5, 1.8), (10, 100.0 / 99.0), (11, 1.0), (14, -100.0 / 99.0)):
        P[at] = f.const('double', val_)
    with f.loop(i, 0, NO):
        c_, s_ = CS[i.get()], SN[i.get()]
        c2 = c_ * CA - s_ * SA
        s2 = s_ * CA + c_ * SA
        CS[i.get()] = c2
        SN[i.get()] = s2
        with f.loop(j, 0, 16):
            WM[j.get()] = f.const('double', 0.0)
        WM[0] = c2
        WM[2] = s2
        WM[5] = f.const('double', 1.0)
        WM[8] = -s2
        WM[10] = c2
        WM[15] = f.const('double', 1.0)
        WM[12] = (i % 20).to('double') * 0.5 - 4.75
        WM[13] = (i / 20).to('double') * 0.5 - 2.25
        WM[14] = (i * 37 % 100).to('double') / 50.0 + 6.0
        f.call('mul')
        with f.loop(j, 0, 6):
            qu, qv = Q[j * 2], Q[j * 2 + 1]
            lx, ly = qu.to('double') * 0.6 - 0.3, qv.to('double') * 0.6 - 0.3
            px = lx * MM[0] + ly * MM[4] + MM[12]
            py = lx * MM[1] + ly * MM[5] + MM[13]
            pz = lx * MM[2] + ly * MM[6] + MM[14]
            pw = lx * MM[3] + ly * MM[7] + MM[15]
            rw = f.const('double', 1.0) / pw
            x = px * rw * 320.0 + 320.0
            y = f.const('double', 240.0) - py * rw * 240.0
            z = pz * rw
            o = (i * 6 + j.get()) * 5
            F[o] = x.to('float')
            F[o + 1] = y.to('float')
            F[o + 2] = z.to('float')
            F[o + 3] = qu.to('float')
            F[o + 4] = qv.to('float')
            hashv(h, (x * 16.0).to('i32'))
            hashv(h, (y * 16.0).to('i32'))
            hashv(h, (z * 65536.0).to('i32'))
    f.ret(h.get())

    raster(m)
    clear(m, True)

    f = m.fn('void', 'draw')
    i = f.var('i32')
    for g, val_ in (('textured', 1), ('ztest', 1), ('texsize', 16), ('color', 0xffff)):
        f.store('i32', f.const('i32', val_), '@' + g)
    with f.loop(i, 0, NO):
        f.store('i32', (i % 4) * 256, '@texbase')
        f.store('i32', (i.get() & 3).eq(3).sel(f.const('i32', 1), f.const('i32', 0)), '@blend')
        v = i * 6
        f.call('raster', v, v + 1, v + 2)
        f.call('raster', v + 3, v + 4, v + 5)
    f.ret()
    main(m, 'd3d_like', 'llvm')
    write(m, 'd3d_like')


glide()
d3d()
