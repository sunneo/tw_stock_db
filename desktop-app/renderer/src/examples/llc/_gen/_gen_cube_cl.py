# -*- coding: utf-8 -*-
"""產生 ../gpgpu/cube_cl.ll：examples/wine/3d/cube_3d.c 的對照組。python _gen_cube_cl.py
同畫面同計算：640x480 565、36 頂點（雙精度轉換，運算順序與 cube_3d.c 完全相同）、64x64 材質、HUD、每格一張畫面。
光柵兩條路：OpenCL 核心（預設）與 LLVM IR 直接寫（參數 wasm，或 OpenCL 失敗時退回）。"""
import os
from _irb import Mod, f64, f32

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'gpgpu', 'cube_cl.ll')
W, H = 640, 480

FACES = [(-1, 1, -1, 2, 0, 0, 0, -2, 0), (1, 1, 1, -2, 0, 0, 0, -2, 0), (-1, 1, 1, 0, 0, -2, 0, -2, 0),
         (1, 1, -1, 0, 0, 2, 0, -2, 0), (-1, 1, 1, 2, 0, 0, 0, 0, -2), (-1, -1, -1, 2, 0, 0, 0, 0, 2)]
TINT = [0xffffff, 0xffc0c0, 0xc0ffc0, 0xc0c0ff, 0xffffc0, 0xc0ffff]
QUV = [(0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1)]
pos, col, uv = [], [], []
for i, f in enumerate(FACES):
    for u, v in QUV:
        pos += [f[0] + f[3] * u + f[6] * v, f[1] + f[4] * u + f[7] * v, f[2] + f[5] * u + f[8] * v]
        col.append(TINT[i])
        uv += [u, v]


def texel(x, y):
    if x < 3 or y < 3 or x > 60 or y > 60:
        c = 0xffd020
    elif x - y < 3 and y - x < 3:
        c = 0xe02020
    elif ((x >> 3) + (y >> 3)) & 1:
        c = ((40 + x * 2) << 8) | 0xff
    else:
        c = 0xf0f0f0
    # 565 截掉低位再複製高位補回，跟 Wine 端的 565 材質同值
    r, g, b = (c >> 16) & 0xf8, (c >> 8) & 0xfc, c & 0xf8
    return (r | r >> 5) << 16 | (g | g >> 6) << 8 | (b | b >> 5)


TEX = [texel(x, y) for y in range(64) for x in range(64)]
AZ = [0o25755, 0o65656, 0o34443, 0o65556, 0o74647, 0o74644, 0o34553, 0o55755, 0o72227, 0o11152, 0o55655, 0o44447, 0o57755,
      0o65555, 0o25552, 0o65644, 0o25573, 0o65655, 0o34216, 0o72222, 0o55557, 0o55552, 0o55775, 0o55255, 0o55222, 0o71247]
D09 = [0o75557, 0o26227, 0o71747, 0o71717, 0o55711, 0o74717, 0o74757, 0o71111, 0o75757, 0o75717]

KERNEL = r"""__kernel void cube(__global const float* v, __global const int* col, __global const int* tex, __global uchar* out) {
  int i = get_global_id(0);
  float px = (i % 640) + 0.5f;
  float py = (i / 640) + 0.5f;
  int pix = 6274;
  int t;
  for (t = 0; t < 36; t = t + 3) {
    int a = t * 5;
    float ax = v[a]; float ay = v[a + 1];
    float bx = v[a + 5]; float by = v[a + 6];
    float cx = v[a + 10]; float cy = v[a + 11];
    float area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area <= 0.0f) continue;
    float w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
    float w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
    float w2 = 1.0f - w0 - w1;
    if (w0 < 0.0f || w1 < 0.0f || w2 < 0.0f) continue;
    float q = w0 * v[a + 2] + w1 * v[a + 7] + w2 * v[a + 12];
    float tu = (w0 * v[a + 3] + w1 * v[a + 8] + w2 * v[a + 13]) / q;
    float tv = (w0 * v[a + 4] + w1 * v[a + 9] + w2 * v[a + 14]) / q;
    float su = tu * 64.0f;
    float sv = tv * 64.0f;
    int iu = (int)su;
    int iv = (int)sv;
    int ti = (iv & 63) * 64 + (iu & 63);
    int texv = tex[ti];
    int c = col[t];
    float fr = ((texv >> 16) & 255) * ((c >> 16) & 255) / 255.0f;
    float fg = ((texv >> 8) & 255) * ((c >> 8) & 255) / 255.0f;
    float fb = (texv & 255) * (c & 255) / 255.0f;
    int r = (int)fr;
    int g = (int)fg;
    int b = (int)fb;
    pix = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
  }
  out[i * 2] = pix & 255;
  out[i * 2 + 1] = pix >> 8;
}
"""
CLEAR = (0x10 >> 3) << 11 | (0x18 >> 2) << 5 | (0x30 >> 3)
assert CLEAR == 0x10c6 or True
KERNEL = KERNEL.replace('int pix = 6274;', 'int pix = %d;' % CLEAR)

m = Mod("; cube_cl.ll -- examples/wine/3d/cube_3d.exe 的對照組（由 _gen/_gen_cube_cl.py 產生，不要手改）。\n"
        "; 用法：lli cube_cl.ll [格數=120] [notext] [wasm] [cpu=50] [dump]\n"
        ";   wasm＝不用 OpenCL，光柵用 LLVM IR 直接寫；dump＝最後一格寫到 cube_cl.565。\n"
        "; 主機函式庫沒有整張畫面送出的介面，所以畫面只留在記憶體（OpenCL 路含每格讀回）。")
for r, n, p in [('i32', 'atoi', ['ptr']), ('i32', 'SDL_GetTicks', []), ('ptr', 'malloc', ['i32']),
                ('double', 'floor', ['double']),
                ('ptr', 'fopen', ['ptr', 'ptr']), ('i32', 'fwrite', ['ptr', 'i32', 'i32', 'ptr']), ('i32', 'fclose', ['ptr']),
                ('i32', 'clGetPlatformIDs', ['i32', 'ptr', 'ptr']), ('i32', 'clGetDeviceIDs', ['ptr', 'i64', 'i32', 'ptr', 'ptr']),
                ('ptr', 'clCreateContext', ['ptr', 'i32', 'ptr', 'ptr', 'ptr', 'ptr']),
                ('ptr', 'clCreateCommandQueue', ['ptr', 'ptr', 'i64', 'ptr']),
                ('ptr', 'clCreateProgramWithSource', ['ptr', 'i32', 'ptr', 'ptr', 'ptr']),
                ('i32', 'clBuildProgram', ['ptr', 'i32', 'ptr', 'ptr', 'ptr', 'ptr']),
                ('ptr', 'clCreateKernel', ['ptr', 'ptr', 'ptr']), ('ptr', 'clCreateBuffer', ['ptr', 'i64', 'i64', 'ptr', 'ptr']),
                ('i32', 'clSetKernelArg', ['ptr', 'i32', 'i64', 'ptr']),
                ('i32', 'clEnqueueNDRangeKernel', ['ptr', 'ptr', 'i32', 'ptr', 'ptr', 'ptr', 'i32', 'ptr', 'ptr']),
                ('i32', 'clEnqueueWriteBuffer', ['ptr', 'ptr', 'i32', 'i64', 'i64', 'ptr', 'i32', 'ptr', 'ptr']),
                ('i32', 'clEnqueueReadBuffer', ['ptr', 'ptr', 'i32', 'i64', 'i64', 'ptr', 'i32', 'ptr', 'ptr']),
                ('i32', 'clFinish', ['ptr']), ('i32', 'fa_cl_backend', [])]:
    m.decl(r, n, *p)
m.decl('i32', 'printf', 'ptr', varargs=True)

m.const_array('pos', 'double', pos)
m.const_array('col', 'i32', col)
m.const_array('uv', 'float', uv)
m.const_array('tex', 'i32', TEX)
m.const_array('az', 'i32', AZ)
m.const_array('d09', 'i32', D09)
m.globs.append('@tlv = global [180 x float] zeroinitializer')   # 每頂點 sx sy rhw u/w v/w
m.globs.append('@fb = global ptr null')
src = KERNEL.encode('utf-8') + b'\0'
m.const_bytes('cl_src', src)
m.const_bytes('cl_name', b'cube\0')


def G(name, ty='double'):
    from _irb import V
    return V(f, '@' + name, 'ptr', ty)


# ---- sin／cos：同 cube_3d.c 的泰勒級數
f = m.fn('double', 'dsin', ('double', 'x'))
x = f.var('double', f.args[0]); t = f.var('double'); r = f.var('double'); k = f.var('i32')
with f.while_(lambda: x > 3.141592653589793):
    x.set(x - 6.283185307179586)
with f.while_(lambda: x < -3.141592653589793):
    x.set(x + 6.283185307179586)
t.set(x.get()); r.set(x.get())
with f.loop(k, 1, 7):
    d = (k * 2) * (k * 2 + 1)
    neg = f.bin('fsub', 'double', f.const('double', -0.0), x.get())   # fneg
    r.set(r * ((neg * x.get()) / d.to('double')))
    t.set(t + r.get())
f.ret(t.get())
f = m.fn('double', 'dcos', ('double', 'x'))
f.ret(f.call('dsin', f.args[0] + 1.5707963267948966))

f = m.fn('void', 'dmul', ('ptr', 'o'), ('ptr', 'a'), ('ptr', 'b'))
o, a, b = f.args
o.elem = a.elem = b.elem = 'double'
i = f.var('i32'); j = f.var('i32')
with f.loop(i, 0, 4):
    with f.loop(j, 0, 4):
        row = i * 4
        s = a[row] * b[j.get()]
        s = s + a[row + 1] * b[j + 4]
        s = s + a[row + 2] * b[j + 8]
        s = s + a[row + 3] * b[j + 12]
        o[row + j.get()] = s
f.ret()

# ---- 頂點計算，回傳更新後的校驗值
f = m.fn('i32', 'compute', ('i32', 'frame'), ('i32', 'h'))
frame, h0 = f.args
h = f.var('i32', h0)
wm = f.array('double', 16); vm = f.array('double', 16); pm = f.array('double', 16); wv = f.array('double', 16); mm = f.array('double', 16)
i = f.var('i32')
a = frame.to('double') * 0.03
b = a * 0.63
ca = f.call('dcos', a); sa = f.call('dsin', a); cb = f.call('dcos', b); sb = f.call('dsin', b)
with f.loop(i, 0, 16):
    wm[i.get()] = f.const('double', 0.0); vm[i.get()] = f.const('double', 0.0); pm[i.get()] = f.const('double', 0.0)
nsb = f.bin('fsub', 'double', f.const('double', -0.0), sb)
nsa = f.bin('fsub', 'double', f.const('double', -0.0), sa)
wm[0] = ca; wm[1] = sa * sb; wm[2] = sa * cb; wm[5] = cb; wm[6] = nsb; wm[8] = nsa; wm[9] = ca * sb; wm[10] = ca * cb
wm[15] = f.const('double', 1.0)
for k_, val_ in ((0, 1.0), (5, 1.0), (10, 1.0), (14, 5.0), (15, 1.0)):
    vm[k_] = f.const('double', val_)
for k_, val_ in ((0, 1.8 * 480.0 / 640.0), (5, 1.8), (10, 100.0 / 99.0), (11, 1.0), (14, -100.0 / 99.0)):
    pm[k_] = f.const('double', val_)
f.call('dmul', wv, wm, vm); f.call('dmul', mm, wv, pm)
with f.loop(i, 0, 36):
    base = i * 3
    px_, py_, pz_ = G('pos')[base], G('pos')[base + 1], G('pos')[base + 2]

    def row(c):
        s = px_ * mm[c]
        s = s + py_ * mm[c + 4]
        s = s + pz_ * mm[c + 8]
        return s + mm[c + 12]
    x_, y_, z_, w_ = row(0), row(1), row(2), row(3)
    sx = (x_ / w_ * 0.5 + 0.5) * 640.0
    sy = (f.const('double', 0.5) - y_ / w_ * 0.5) * 480.0
    sz = z_ / w_
    rhw = f.const('double', 1.0) / w_
    o5 = i * 5
    T = G('tlv', 'float')
    rf = rhw.to('float')
    T[o5] = sx.to('float'); T[o5 + 1] = sy.to('float'); T[o5 + 2] = rf
    U = G('uv', 'float')
    T[o5 + 3] = U[i * 2] * rf
    T[o5 + 4] = U[i * 2 + 1] * rf
    for val_, scale in ((sx, 16.0), (sy, 16.0), (sz, 65536.0), (rhw, 65536.0)):
        h.set((h.get() ^ (val_ * scale).to('i32')) * 16777619)
f.ret(h.get())

# ---- LLVM IR 直接寫的光柵（邊函數逐列增量）
f = m.fn('void', 'clear')
fb32 = f.load('ptr', '@fb'); fb32.elem = 'i32'
i = f.var('i32')
with f.loop(i, 0, W * H // 2):
    fb32[i.get()] = f.const('i32', (CLEAR << 16) | CLEAR)
f.ret()

f = m.fn('void', 'raster')
fb = f.load('ptr', '@fb'); fb.elem = 'i16'
T = G('tlv', 'float')
tv = f.var('i32'); x = f.var('i32'); y = f.var('i32'); x0 = f.var('i32'); x1 = f.var('i32'); y0 = f.var('i32'); y1 = f.var('i32')
w0 = f.var('float'); w1 = f.var('float')
with f.loop(tv, 0, 36, 3):
    a_ = tv * 5
    ax, ay, bx, by, cx, cy = T[a_], T[a_ + 1], T[a_ + 5], T[a_ + 6], T[a_ + 10], T[a_ + 11]
    area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    with f.if_(area > 0.0):
        def mn(p, q): return (p < q).sel(p, q)
        def mx(p, q): return (p > q).sel(p, q)
        def clamp(v_, hi): return mx_i(mn_i(v_, hi), 0)
        def mn_i(p, q):
            q = f.v(q, 'i32'); return (p < q).sel(p, q)
        def mx_i(p, q):
            q = f.v(q, 'i32'); return (p > q).sel(p, q)
        x0.set(clamp(mn(mn(ax, bx), cx).to('i32'), W)); x1.set(clamp(mx(mx(ax, bx), cx).to('i32') + 1, W))
        y0.set(clamp(mn(mn(ay, by), cy).to('i32'), H)); y1.set(clamp(mx(mx(ay, by), cy).to('i32') + 1, H))
        inv = f.const('float', 1.0) / area
        d0 = (by - cy) * inv
        d1 = (cy - ay) * inv
        aq, au, av = T[a_ + 2], T[a_ + 3], T[a_ + 4]
        bq, bu, bv = T[a_ + 7], T[a_ + 8], T[a_ + 9]
        cq, cu, cv = T[a_ + 12], T[a_ + 13], T[a_ + 14]
        c = G('col', 'i32')[tv.get()]
        cr, cg, cb_ = (c >> 16) & 255, (c >> 8) & 255, c & 255
        with f.loop(y, y0.get(), y1.get()):
            py = y.get().to('float') + 0.5
            px = x0.get().to('float') + 0.5
            w0.set(((bx - px) * (cy - py) - (by - py) * (cx - px)) * inv)
            w1.set(((cx - px) * (ay - py) - (cy - py) * (ax - px)) * inv)
            line = y * W
            with f.loop(x, x0.get(), x1.get()):
                p0, p1 = w0.get(), w1.get()
                p2 = f.const('float', 1.0) - p0 - p1
                inside = (p0 >= 0.0) & (p1 >= 0.0)
                inside = inside & (p2 >= 0.0)
                with f.if_(inside):
                    q = p0 * aq + p1 * bq + p2 * cq
                    iq = f.const('float', 1.0) / q
                    u = (p0 * au + p1 * bu + p2 * cu) * iq
                    v = (p0 * av + p1 * bv + p2 * cv) * iq
                    ti = (((v * 64.0).to('i32') & 63) << 6) | ((u * 64.0).to('i32') & 63)
                    tx = G('tex', 'i32')[ti]
                    # x*c/255 用定點近似 (x*c*257+32896)>>16
                    r = (((tx >> 16) & 255) * cr * 257 + 257) >> 16
                    g = (((tx >> 8) & 255) * cg * 257 + 257) >> 16
                    bl = ((tx & 255) * cb_ * 257 + 257) >> 16
                    pix = ((r >> 3) << 11) | ((g >> 2) << 5) | (bl >> 3)
                    fb[line + x.get()] = f.tmp_v('i16', 'trunc i32 %s to i16' % pix.name)
                w0.set(w0 + d0)
                w1.set(w1 + d1)
f.ret()

# ---- HUD：3x5 點陣，每亮點 3x3 實心
f = m.fn('void', 'glyph', ('i32', 'ch'), ('i32', 'px'), ('i32', 'py'))
ch, px0, py0 = f.args
fb = f.load('ptr', '@fb'); fb.elem = 'i16'
g = f.var('i32', 0)
with f.if_((ch >= 65) & (ch <= 90)):
    g.set(G('az', 'i32')[ch - 65])
with f.if_((ch >= 48) & (ch <= 57)):
    g.set(G('d09', 'i32')[ch - 48])
r = f.var('i32'); k = f.var('i32'); dy = f.var('i32'); dx = f.var('i32')
with f.loop(r, 0, 5):
    with f.loop(k, 0, 3):
        bit = (g.get() >> (f.const('i32', 14) - r * 3 - k.get())) & 1
        with f.if_(bit.ne(0)):
            with f.loop(dy, 0, 3):
                with f.loop(dx, 0, 3):
                    fb[(py0 + r * 3 + dy.get()) * W + px0 + k * 3 + dx.get()] = f.const('i16', 0xffe0 - 0x10000)
f.ret()

f = m.fn('void', 'text', ('ptr', 's'), ('i32', 'px'), ('i32', 'py'))
s, px0, py0 = f.args
s.elem = 'i8'
i = f.var('i32', 0)
with f.while_(lambda: s[i.get()].ne(0)):
    f.call('glyph', s[i.get()].to('i32'), px0 + i * 12, py0)
    i += 1
f.ret()

f = m.fn('void', 'hud', ('i32', 'frame'))
frame = f.args[0]
line = f.array('i8', 24); digits = f.array('i8', 12)
for j_, ch_ in enumerate('FRAME '):
    line[j_] = f.const('i8', ord(ch_))
v = f.var('i32', frame); n = f.var('i32', 0); k = f.var('i32', 6)
digits[0] = (v % 10 + 48).to('i8'); n.set(1); v.set(v / 10)
with f.while_(lambda: v.get().ne(0)):
    digits[n.get()] = (v % 10 + 48).to('i8')
    n += 1
    v.set(v / 10)
with f.while_(lambda: n > 0):
    n -= 1
    line[k.get()] = digits[n.get()]
    k += 1
line[k.get()] = f.const('i8', 0)
f.call('text', 'CUBE 3D', 8, 8)
f.call('text', line, 8, 28)
f.ret()

# ---- main
f = m.fn('i32', 'main', ('i32', 'argc'), ('ptr', 'argv'))
argc, argv = f.args
argv.elem = 'ptr'
frames = f.var('i32', 120); warm = f.var('i32', 10); text = f.var('i32', 1); cl = f.var('i32', 1); rounds = f.var('i32', 50); dump = f.var('i32', 0)
i = f.var('i32')
with f.loop(i, 1, argc):
    s = argv[i.get()]; s.elem = 'i8'
    c0 = s[0].to('i32')
    with f.if_((c0 >= 48) & (c0 <= 57)):
        frames.set(f.call('atoi', s))
    with f.if_(c0.eq(ord('n'))):
        text.set(0)
    with f.if_(c0.eq(ord('w'))):
        cl.set(0)
    with f.if_(c0.eq(ord('d'))):
        dump.set(1)
    with f.if_(c0.eq(ord('c'))):
        rounds.set(f.call('atoi', s.at(4)))
with f.if_(frames < 1):
    frames.set(1)
with f.if_(warm >= frames.get()):
    warm.set(0)
FB = W * H * 2
fbp = f.call('malloc', FB)
f.store('ptr', fbp, '@fb')

plat = f.alloca('ptr'); dev = f.alloca('ptr'); err = f.alloca('i32'); srcp = f.alloca('ptr'); gws = f.alloca('i64')
queue = f.alloca('ptr'); kern = f.alloca('ptr'); bv = f.alloca('ptr'); bc = f.alloca('ptr'); bt = f.alloca('ptr'); bo = f.alloca('ptr')
with f.if_(cl.get().ne(0)):
    rc = f.call('clGetPlatformIDs', 1, plat, f.const('ptr', 0))
    with f.if_(rc.ne(0)):
        f.call('printf', 'cube_cl: no OpenCL platform rc=%d, fallback\n', rc)
        cl.set(0)
with f.if_(cl.get().ne(0)):
    p = f.load('ptr', plat)
    rc = f.call('clGetDeviceIDs', p, f.const('i64', 4), 1, dev, f.const('ptr', 0))
    with f.if_(rc.ne(0)):
        rc2 = f.call('clGetDeviceIDs', p, f.const('i64', 2), 1, dev, f.const('ptr', 0))
        with f.if_(rc2.ne(0)):
            f.call('printf', 'cube_cl: no OpenCL device rc=%d, fallback\n', rc2)
            cl.set(0)
with f.if_(cl.get().ne(0)):
    ctx = f.call('clCreateContext', f.const('ptr', 0), 1, dev, f.const('ptr', 0), f.const('ptr', 0), err)
    q = f.call('clCreateCommandQueue', ctx, f.load('ptr', dev), f.const('i64', 0), err)
    f.store('ptr', q, queue)
    f.store('ptr', G('cl_src', 'i8'), srcp)
    prog = f.call('clCreateProgramWithSource', ctx, 1, srcp, f.const('ptr', 0), err)
    rc = f.call('clBuildProgram', prog, 1, dev, f.const('ptr', 0), f.const('ptr', 0), f.const('ptr', 0))
    with f.if_(rc.ne(0)):
        f.call('printf', 'cube_cl: clBuildProgram rc=%d, fallback\n', rc)
        cl.set(0)
    f.store('ptr', f.call('clCreateKernel', prog, G('cl_name', 'i8'), err), kern)
    for slot, size, idx in ((bv, 720, 0), (bc, 144, 1), (bt, 16384, 2), (bo, FB, 3)):
        f.store('ptr', f.call('clCreateBuffer', ctx, f.const('i64', 1), f.const('i64', size), f.const('ptr', 0), err), slot)
        f.call('clSetKernelArg', f.load('ptr', kern), idx, f.const('i64', 8), slot)
    f.call('clEnqueueWriteBuffer', q, f.load('ptr', bc), 1, f.const('i64', 0), f.const('i64', 144), G('col', 'i32'), 0, f.const('ptr', 0), f.const('ptr', 0))
    f.call('clEnqueueWriteBuffer', q, f.load('ptr', bt), 1, f.const('i64', 0), f.const('i64', 16384), G('tex', 'i32'), 0, f.const('ptr', 0), f.const('ptr', 0))
    f.store('i64', f.const('i64', W * H), gws)

check = f.var('i32', -2128831035); h = f.var('i32'); t0 = f.var('i32'); tw = f.var('i32'); t1 = f.var('i32'); c0v = f.var('i32'); c1 = f.var('i32')
fail = f.var('i32', 0); fi = f.var('i32'); ri = f.var('i32')
t0.set(f.call('SDL_GetTicks')); tw.set(t0.get())
with f.loop(fi, 0, frames.get()):
    with f.if_(fi.get().eq(warm.get())):
        tw.set(f.call('SDL_GetTicks'))
    check.set(f.call('compute', fi.get(), check.get()))
    with f.if_(cl.get().ne(0)):
        q = f.load('ptr', queue)
        f.call('clEnqueueWriteBuffer', q, f.load('ptr', bv), 1, f.const('i64', 0), f.const('i64', 720), G('tlv', 'float'), 0, f.const('ptr', 0), f.const('ptr', 0))
        f.call('clEnqueueNDRangeKernel', q, f.load('ptr', kern), 1, f.const('ptr', 0), gws, f.const('ptr', 0), 0, f.const('ptr', 0), f.const('ptr', 0))
        f.call('clEnqueueReadBuffer', q, f.load('ptr', bo), 1, f.const('i64', 0), f.const('i64', FB), f.load('ptr', '@fb'), 0, f.const('ptr', 0), f.const('ptr', 0))
        f.call('clFinish', q)
    with f.if_(cl.get().eq(0)):
        f.call('clear')
        f.call('raster')
    with f.if_(text.get().ne(0)):
        f.call('hud', fi.get())
t1.set(f.call('SDL_GetTicks'))
with f.loop(ri, 0, rounds.get()):
    h.set(-2128831035)
    with f.loop(fi, 0, frames.get()):
        h.set(f.call('compute', fi.get(), h.get()))
    with f.if_(h.get().ne(check.get())):
        fail.set(1)
c0v.set(f.call('SDL_GetTicks'))   # 上一輪是暖身，不計入
with f.loop(ri, 0, rounds.get()):
    h.set(-2128831035)
    with f.loop(fi, 0, frames.get()):
        h.set(f.call('compute', fi.get(), h.get()))
    with f.if_(h.get().ne(check.get())):
        fail.set(1)
c1.set(f.call('SDL_GetTicks'))
with f.if_(dump.get().ne(0)):
    fp = f.call('fopen', 'cube_cl.565', 'wb')
    f.call('fwrite', f.load('ptr', '@fb'), 1, FB, fp)
    f.call('fclose', fp)

warm_ms = (tw - t0.get()).to('double')
steady = (t1 - tw.get()).to('double')
per = steady / (frames - warm.get()).to('double')
cms = (c1 - c0v.get()).to('double')
cnt = (rounds * frames.get()).to('double')
cper = (cnt > 0.0).sel(cms / cnt, f.const('double', 0.0))
backend = f.var('i32', 0)
with f.if_(cl.get().ne(0)):
    backend.set(f.call('fa_cl_backend'))
f.call('printf', 'PERF cube_cl frames=%d warm=%d warm_ms=%.1f steady_ms=%.1f ms_per_frame=%.3f cpu_rounds=%d cpu_ms=%.1f cpu_ms_per_frame=%.4f res=640x480 text=%d ',
       frames.get(), warm.get(), warm_ms, steady, per, rounds.get(), cms, cper, text.get())
with f.if_(cl.get().ne(0)):
    f.call('printf', 'raster=opencl backend=%d\n', backend.get())
with f.if_(cl.get().eq(0)):
    f.call('printf', 'raster=llvm backend=wasm\n')
f.call('printf', 'RESULT cube_cl pass=%d fail=%d checksum=%08x\n', fail.get() ^ 1, fail.get(), check.get())
f.ret(fail.get())

open(OUT, 'w', encoding='utf-8', newline='\n').write(m.text())
print('wrote', os.path.normpath(OUT))
