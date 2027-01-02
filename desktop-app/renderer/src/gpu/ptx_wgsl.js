// PTX -> WGSL (FaPtxWgsl): a compiled CUDA kernel on the browser's GPU (WebGPU). The meaning of the instructions is in ptx_ops.js.
//   plan(module, kernel, layout) -> p          throws Unsup when the kernel needs what WGSL lacks (real double arithmetic, printf, 64-bit atomics ...)
//   gen(p, block, dynamic, piece) -> { wgsl, size }   the shader for blocks of this size and so many bytes of dynamic shared memory; size of the uniforms.
//                                                     piece: the part of a block that one workgroup computes, when the GPU takes no larger one
// Memory: the device's heap is one buffer of 32-bit words and the lower half of a global pointer is the offset in it, as in the wasm memory. It is an
// array of atomics when the kernel has atomic operations or stores bytes there. Uniforms: U.n blocks of the grid, U.o first block of this part,
// U.m.x where the module's variables are, U.p the parameters. Registers of 64 bits are vec2<u32>.
// Barriers: WGSL wants them where every thread comes by. The kernel is cut there into parts (functions). When each part has one way on, they follow
// each other, and threads that have left only stand at the barriers; else a loop runs the part each thread is at until nobody is left.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ptx.js'), require('./ptx_ops.js')); } else { root.FaPtxWgsl = factory(root.FaPtx, root.FaPtxOps); }
})(typeof self !== 'undefined' ? self : this, function (P, O) {
  'use strict';
  const T = { i: 'u32', l: 'vec2<u32>', f: 'f32', p: 'bool' }, no = (m, x) => { throw new P.Unsup((x && x.line ? 'PTX line ' + x.line + ': ' : '') + m); };
  // name: [what it needs..., source]
  const LIB = {
    umulh: 'fn umulh(a: u32, b: u32) -> u32 { let al = a & 0xffffu; let ah = a >> 16u; let bl = b & 0xffffu; let bh = b >> 16u; let l = al * bl; let m = ah * bl + (l >> 16u); let n = al * bh + (m & 0xffffu); return ah * bh + (m >> 16u) + (n >> 16u); }',
    imulh: ['umulh', 'fn imulh(a: u32, b: u32) -> u32 { return umulh(a, b) - select(0u, b, (a >> 31u) == 1u) - select(0u, a, (b >> 31u) == 1u); }'],
    ladd: 'fn ladd(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let l = a.x + b.x; return vec2<u32>(l, a.y + b.y + select(0u, 1u, l < a.x)); }',
    lsub: 'fn lsub(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { return vec2<u32>(a.x - b.x, a.y - b.y - select(0u, 1u, a.x < b.x)); }',
    lmul: ['umulh', 'fn lmul(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { return vec2<u32>(a.x * b.x, umulh(a.x, b.x) + a.x * b.y + a.y * b.x); }'],
    lmulhu: ['umulh', 'ladd', 'fn lmulhu(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let m = ladd(ladd(vec2<u32>(umulh(a.x, b.x), 0u), vec2<u32>(a.x * b.y, 0u)), vec2<u32>(a.y * b.x, 0u)); return ladd(ladd(vec2<u32>(a.y * b.y, umulh(a.y, b.y)), vec2<u32>(umulh(a.x, b.y), 0u)), ladd(vec2<u32>(umulh(a.y, b.x), 0u), vec2<u32>(m.y, 0u))); }'],
    lmulhs: ['lmulhu', 'lsub', 'fn lmulhs(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { return lsub(lsub(lmulhu(a, b), select(vec2<u32>(0u), b, (a.y >> 31u) == 1u)), select(vec2<u32>(0u), a, (b.y >> 31u) == 1u)); }'],
    lshl: 'fn lshl(a: vec2<u32>, n: u32) -> vec2<u32> { if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(0u, a.x << (n & 31u)); } return vec2<u32>(a.x << n, (a.y << n) | (a.x >> (32u - n))); }',
    lshru: 'fn lshru(a: vec2<u32>, n: u32) -> vec2<u32> { if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(a.y >> (n & 31u), 0u); } return vec2<u32>((a.x >> n) | (a.y << (32u - n)), a.y >> n); }',
    lshrs: 'fn lshrs(a: vec2<u32>, n: u32) -> vec2<u32> { let h = bitcast<i32>(a.y); if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(bitcast<u32>(h >> (n & 31u)), bitcast<u32>(h >> 31u)); } return vec2<u32>((a.x >> n) | (a.y << (32u - n)), bitcast<u32>(h >> n)); }',
    lltu: 'fn lltu(a: vec2<u32>, b: vec2<u32>) -> bool { return a.y < b.y || (a.y == b.y && a.x < b.x); }',
    llts: 'fn llts(a: vec2<u32>, b: vec2<u32>) -> bool { return bitcast<i32>(a.y) < bitcast<i32>(b.y) || (a.y == b.y && a.x < b.x); }',
    lneg: ['lsub', 'fn lneg(a: vec2<u32>) -> vec2<u32> { return lsub(vec2<u32>(0u), a); }'],
    ldivmod: ['lltu', 'lsub', 'fn ldivmod(a: vec2<u32>, b: vec2<u32>) -> vec4<u32> { if (a.y == 0u && b.y == 0u && b.x != 0u) { return vec4<u32>(a.x / b.x, 0u, a.x % b.x, 0u); } var q = vec2<u32>(0u); var r = vec2<u32>(0u); for (var i = 63; i >= 0; i--) { let top = (r.y >> 31u) == 1u; r = vec2<u32>(r.x << 1u, (r.y << 1u) | (r.x >> 31u)); let w = select(a.x, a.y, i >= 32); r.x |= (w >> (u32(i) & 31u)) & 1u; if (top || !lltu(r, b)) { r = lsub(r, b); if (i >= 32) { q.y |= 1u << (u32(i) - 32u); } else { q.x |= 1u << u32(i); } } } return vec4<u32>(q, r); }'],
    ldivs: ['ldivmod', 'lneg', 'fn ldivs(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { if (all(b == vec2<u32>(0u))) { return vec2<u32>(0xffffffffu); } let x = (a.y >> 31u) == 1u; let y = (b.y >> 31u) == 1u; let q = ldivmod(select(a, lneg(a), x), select(b, lneg(b), y)).xy; return select(q, lneg(q), x != y); }'],
    lmods: ['ldivmod', 'lneg', 'fn lmods(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let x = (a.y >> 31u) == 1u; let r = ldivmod(select(a, lneg(a), x), select(b, lneg(b), (b.y >> 31u) == 1u)).zw; return select(r, lneg(r), x); }'],
    udiv: 'fn udiv(a: u32, b: u32) -> u32 { if (b == 0u) { return 0xffffffffu; } return a / b; }',
    sdiv: 'fn sdiv(a: u32, b: u32) -> u32 { if (b == 0u) { return 0xffffffffu; } if (b == 0xffffffffu) { return 0u - a; } return bitcast<u32>(bitcast<i32>(a) / bitcast<i32>(b)); }',
    umod: 'fn umod(a: u32, b: u32) -> u32 { if (b == 0u) { return a; } return a % b; }',
    smod: 'fn smod(a: u32, b: u32) -> u32 { if (b == 0u) { return a; } if (b == 0xffffffffu) { return 0u; } return bitcast<u32>(bitcast<i32>(a) % bitcast<i32>(b)); }',
    l2fu: ['lshl', 'fn l2fu(a: vec2<u32>) -> f32 { if (a.y == 0u && a.x < 0x1000000u) { return f32(a.x); } let n = select(countLeadingZeros(a.y), 32u + countLeadingZeros(a.x), a.y == 0u); let t = lshl(a, n); let m = t.y >> 8u; let r = (t.y & 255u) * 2u + select(0u, 1u, t.x != 0u); return ldexp(f32(m + select(0u, 1u, r > 256u || (r == 256u && (m & 1u) == 1u))), 40 - i32(n)); }'],
    l2fs: ['l2fu', 'lneg', 'fn l2fs(a: vec2<u32>) -> f32 { if ((a.y >> 31u) == 1u) { return -l2fu(lneg(a)); } return l2fu(a); }'],
    f2lu: 'fn f2lu(x: f32) -> vec2<u32> { if (!(x > 0.0f)) { return vec2<u32>(0u); } if (x >= 18446744073709551616.0f) { return vec2<u32>(0xffffffffu); } let h = floor(x / 4294967296.0f); return vec2<u32>(u32(x - h * 4294967296.0f), u32(h)); }',
    f2ls: ['f2lu', 'lneg', 'fn f2ls(x: f32) -> vec2<u32> { if (x >= 9223372036854775808.0f) { return vec2<u32>(0xffffffffu, 0x7fffffffu); } if (x <= -9223372036854775808.0f) { return vec2<u32>(0u, 0x80000000u); } if (x < 0.0f) { return lneg(f2lu(-x)); } return f2lu(x); }'],
    f2iu: 'fn f2iu(x: f32) -> u32 { if (!(x > 0.0f)) { return 0u; } if (x >= 4294967296.0f) { return 0xffffffffu; } return u32(x); }',
    f2is: 'fn f2is(x: f32) -> u32 { if (x >= 2147483648.0f) { return 0x7fffffffu; } if (x <= -2147483648.0f) { return 0x80000000u; } return bitcast<u32>(i32(x)); }',
    fbits: 'fn fbits(x: u32) -> f32 { return bitcast<f32>(x); }'
  };
  const LIT = /^(\d+)u$/, OPI = { add: '+', sub: '-', mul: '*', and: '&', or: '|', xor: '^', shl: '<<' }, FOLD = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: Math.imul, and: (a, b) => a & b, or: (a, b) => a | b, xor: (a, b) => a ^ b, shl: (a, b) => a << b, shru: (a, b) => a >>> b, shrs: (a, b) => a >> b };

  class Emit {
    constructor(g) { this.g = g; this.code = []; this.n = 0; }
    push(s) { this.code.push(s); }
    use(f) { this.g.lib.add(f); return f; }
    let(c, v) { if (/^(t\d+|\d+u)$/.test(v)) { return v; } const n = 't' + this.g.temps++; this.push('let ' + n + ' = ' + v + ';'); return n; }
    reg(n, c) { return this.g.reg(n, c); } set(n, c, v) { this.push(this.g.reg(n, c) + ' = ' + v + ';'); }
    when(p, body) { this.push('if (' + p + ') {'); body(); this.push('}'); }
    con(c, v) { v = BigInt(v); if (c === 'p') { return v ? 'true' : 'false'; } if (c === 'i') { return v + 'u'; } if (c === 'l') { return 'vec2<u32>(' + (v & 0xffffffffn) + 'u, ' + (v >> 32n) + 'u)'; } if (c === 'f') { return (v & 0x7f800000n) === 0x7f800000n ? this.use('fbits') + '(' + v + 'u)' : 'bitcast<f32>(' + v + 'u)'; } return no('double arithmetic'); }
    f2b(v) { return 'bitcast<u32>(' + v + ')'; } b2f(v) { const m = LIT.exec(v); return m ? this.con('f', BigInt(m[1])) : 'bitcast<f32>(' + v + ')'; } d2b() { no('double arithmetic'); } b2d() { no('double arithmetic'); } lo(v) { return v + '.x'; } hi(v) { return v + '.y'; } extu(v) { return 'vec2<u32>(' + v + ', 0u)'; } exts(v) { v = this.let('i', v); return 'vec2<u32>(' + v + ', bitcast<u32>(bitcast<i32>(' + v + ') >> 31u))'; } pack(l, h) { return 'vec2<u32>(' + l + ', ' + h + ')'; }
    fold(op, a, b) { const x = LIT.exec(a), y = LIT.exec(b); return x && y ? (FOLD[op](+x[1] | 0, +y[1] | 0) >>> 0) + 'u' : null; }
    i2(op, a, b) { if (b === '0u' && /^(add|sub|or|xor|shl)$/.test(op)) { return a; } return this.fold(op, a, b) || '(' + a + ' ' + OPI[op] + ' ' + b + ')'; }
    add(c, a, b) { return c === 'l' ? this.use('ladd') + '(' + a + ', ' + b + ')' : this.i2('add', a, b); } sub(c, a, b) { return c === 'l' ? this.use('lsub') + '(' + a + ', ' + b + ')' : this.i2('sub', a, b); } mul(c, a, b) { return c === 'l' ? this.use('lmul') + '(' + a + ', ' + b + ')' : this.i2('mul', a, b); } bit(c, op, a, b) { return c === 'l' ? '(' + a + ' ' + OPI[op] + ' ' + b + ')' : this.i2(op, a, b); } iand(a, b) { return this.i2('and', a, b); } ior(a, b) { return this.i2('or', a, b); }
    shl(c, v, n) { return c === 'l' ? this.use('lshl') + '(' + v + ', ' + n + ')' : this.i2('shl', v, n); } shr(c, sg, v, n) { return c === 'l' ? this.use(sg ? 'lshrs' : 'lshru') + '(' + v + ', ' + n + ')' : this.fold(sg ? 'shrs' : 'shru', v, n) || (n === '0u' ? v : sg ? 'bitcast<u32>(bitcast<i32>(' + v + ') >> ' + n + ')' : '(' + v + ' >> ' + n + ')'); }
    sx(v, n) { return n >= 32 ? v : this.shr('i', true, this.shl('i', v, (32 - n) + 'u'), (32 - n) + 'u'); }
    eq(c, a, b) { return c === 'l' ? 'all(' + a + ' == ' + b + ')' : '(' + a + ' == ' + b + ')'; } lt(c, sg, a, b) { return c === 'l' ? this.use(sg ? 'llts' : 'lltu') + '(' + a + ', ' + b + ')' : sg ? '(bitcast<i32>(' + a + ') < bitcast<i32>(' + b + '))' : '(' + a + ' < ' + b + ')'; }
    pnot(v) { return '!(' + v + ')'; } pand(a, b) { return '(' + a + ' && ' + b + ')'; } por(a, b) { return '(' + a + ' || ' + b + ')'; } pxor(a, b) { return '(' + a + ' != ' + b + ')'; }
    sel(c, p, a, b) { return 'select(' + b + ', ' + a + ', ' + p + ')'; }
    carry(c, sub, a, b, use, put) { this.g.cc = true; a = this.let(c, a); b = this.let(c, b); const cin = c === 'l' ? 'vec2<u32>(cc, 0u)' : 'cc', t = this.let(c, sub ? this.sub(c, a, b) : this.add(c, a, b)), r = use ? this.let(c, sub ? this.sub(c, t, cin) : this.add(c, t, cin)) : t; if (put) { const c1 = sub ? this.lt(c, false, a, b) : this.lt(c, false, t, a); this.push('cc = select(0u, 1u, ' + (use ? this.por(c1, sub ? this.lt(c, false, t, cin) : this.lt(c, false, r, t)) : c1) + ');'); } return r; }
    div(c, sg, a, b, safe) { if (c === 'l') { return sg ? this.use('ldivs') + '(' + a + ', ' + b + ')' : this.use('ldivmod') + '(' + a + ', ' + b + ').xy'; } return safe && !sg ? '(' + a + ' / ' + b + ')' : this.use(sg ? 'sdiv' : 'udiv') + '(' + a + ', ' + b + ')'; }
    rem(c, sg, a, b, safe) { if (c === 'l') { return sg ? this.use('lmods') + '(' + a + ', ' + b + ')' : this.use('ldivmod') + '(' + a + ', ' + b + ').zw'; } return safe && !sg ? '(' + a + ' % ' + b + ')' : this.use(sg ? 'smod' : 'umod') + '(' + a + ', ' + b + ')'; }
    mulw(sg, a, b) { a = this.let('i', a); b = this.let('i', b); return 'vec2<u32>(' + this.i2('mul', a, b) + ', ' + this.use(sg ? 'imulh' : 'umulh') + '(' + a + ', ' + b + '))'; } mulhi(c, sg, a, b) { return this.use(c === 'l' ? (sg ? 'lmulhs' : 'lmulhu') : sg ? 'imulh' : 'umulh') + '(' + a + ', ' + b + ')'; }
    clz(c, v) { if (c === 'i') { return 'countLeadingZeros(' + v + ')'; } v = this.let('l', v); return 'select(countLeadingZeros(' + v + '.y), 32u + countLeadingZeros(' + v + '.x), ' + v + '.y == 0u)'; } popc(c, v) { if (c === 'i') { return 'countOneBits(' + v + ')'; } v = this.let('l', v); return '(countOneBits(' + v + '.x) + countOneBits(' + v + '.y))'; } brev(c, v) { return c === 'i' ? 'reverseBits(' + v + ')' : 'reverseBits(' + v + ').yx'; }
    f(c) { if (c !== 'f') { no('double arithmetic'); } } fbin(c, op, a, b) { this.f(c); return '(' + a + ' ' + op + ' ' + b + ')'; } fma(c, a, b, q) { this.f(c); return 'fma(' + a + ', ' + b + ', ' + q + ')'; } fabs(c, v) { this.f(c); return 'abs(' + v + ')'; } fneg(c, v) { this.f(c); return '(-' + v + ')'; } sqrt(c, v) { this.f(c); return 'sqrt(' + v + ')'; } fmin(c, a, b) { this.f(c); return 'min(' + a + ', ' + b + ')'; } fmax(c, a, b) { this.f(c); return 'max(' + a + ', ' + b + ')'; }
    fcmp(c, op, a, b) { this.f(c); return '(' + a + ' ' + { eq: '==', lt: '<', le: '<=', gt: '>', ge: '>=' }[op] + ' ' + b + ')'; } nan(c, v) { this.f(c); return '((bitcast<u32>(' + v + ') & 0x7fffffffu) > 0x7f800000u)'; }
    round(c, m, v) { this.f(c); return { rni: 'round', rzi: 'trunc', rmi: 'floor', rpi: 'ceil' }[m] + '(' + v + ')'; } d2f() { no('double arithmetic'); } f2d() { no('double arithmetic'); }
    fromInt(sc, dc, sg, v) { this.f(dc); return sc === 'l' ? this.use(sg ? 'l2fs' : 'l2fu') + '(' + v + ')' : sg ? 'f32(bitcast<i32>(' + v + '))' : 'f32(' + v + ')'; } trunc(sc, dc, sg, v) { this.f(sc); return this.use(dc === 'l' ? (sg ? 'f2ls' : 'f2lu') : sg ? 'f2is' : 'f2iu') + '(' + v + ')'; }
    math(op, v) { return op + '(' + v + ')'; } top() { no('double arithmetic'); }
    sreg(n, x) {
      const m = /^(tid|ntid|ctaid|nctaid)(?:\.([xyzw]))?$/.exec(n), lane = () => '(tix & 31u)'; if (m) { const c = m[2] || 'x', k = 'xyz'.indexOf(c); if (k < 0) { return m[1][0] === 'n' ? '1u' : '0u'; } return m[1] === 'tid' ? 'tid.' + c : m[1] === 'ntid' ? this.g.block[k] + 'u' : m[1] === 'ctaid' ? 'cta.' + c : 'U.n.' + c; }
      if (n === 'laneid') { return lane(); } if (n === 'warpid') { return '(tix >> 5u)'; } if (n === 'nwarpid') { return '32u'; } if (/^(smid|nodeid|gridid|clock|clock_hi)$/.test(n)) { return '0u'; } if (n === 'nsmid') { return '1u'; } if (n === 'clock64') { return 'vec2<u32>(0u)'; }
      if (n.startsWith('lanemask_')) { const b = '(1u << ' + lane() + ')'; switch (n.slice(9)) { case 'eq': return b; case 'lt': return '(' + b + ' - 1u)'; case 'le': return '((' + b + ' << 1u) - 1u)'; case 'gt': return '(0u - (' + b + ' << 1u))'; case 'ge': return '(0u - ' + b + ')'; } } return no('the register %' + n, x);
    }
    sym(n, off) { const at = this.g.p.lay.at.get(n); if (at === undefined) { no('the variable ' + n); } return 'vec2<u32>(U.m.x + ' + ((at + off) >>> 0) + 'u, 7u)'; }
    raw(s, v) { return 'vec2<u32>(' + v + '.x, 0u)'; } gen(s, v) { return 'vec2<u32>(' + v + '.x, ' + (s === 'shared' ? 1 : 2) + 'u)'; } isSpace(s, v) { return s === 'shared' ? '(' + v + '.y == 1u)' : s === 'local' ? '(' + v + '.y == 2u)' : '(' + v + '.y != 1u && ' + v + '.y != 2u)'; }
    // memory. G the heap, S shared, L the thread's own; words of it, atomic or not
    word(m, i) { return this.g.p.atomic[m] ? 'atomicLoad(&' + m + '[' + i + '])' : m + '[' + i + ']'; }
    ld(m, a, n) { if (n === 8) { a = this.let('i', '(' + a + ' >> 2u)'); return 'vec2<u32>(' + this.word(m, a) + ', ' + this.word(m, a + ' + 1u') + ')'; } if (n === 4) { return this.word(m, a + ' >> 2u'); } a = this.let('i', a); return '((' + this.word(m, a + ' >> 2u') + ' >> ((' + a + ' & 3u) * 8u)) & ' + (n === 1 ? 255 : 65535) + 'u)'; }
    st(m, a, n, v) {
      const at = this.g.p.atomic[m], put = (i, w) => this.push(at ? 'atomicStore(&' + m + '[' + i + '], ' + w + ');' : m + '[' + i + '] = ' + w + ';'); if (n === 4) { put(a + ' >> 2u', v); return; } if (n === 8) { a = this.let('i', '(' + a + ' >> 2u)'); v = this.let('l', v); put(a, v + '.x'); put(a + ' + 1u', v + '.y'); return; }
      a = this.let('i', a); const s = this.let('i', '((' + a + ' & 3u) * 8u)'), k = n === 1 ? '255u' : '65535u', x = this.let('i', '((' + v + ' & ' + k + ') << ' + s + ')'), i = a + ' >> 2u'; if (at) { this.push('atomicAnd(&' + m + '[' + i + '], ~(' + k + ' << ' + s + '));'); this.push('atomicOr(&' + m + '[' + i + '], ' + x + ');'); } else { this.push(m + '[' + i + '] = (' + m + '[' + i + '] & ~(' + k + ' << ' + s + ')) | ' + x + ';'); }
    }
    at(A, more) { const o = (A.off + more) >>> 0; return A.wide ? this.i2('add', this.let('l', A.v) + '.x', o + 'u') : this.i2('add', A.v, o + 'u'); }
    spaces() { const p = this.g.p; return ['G'].concat(p.fn.shared || p.fn.dyn ? ['S'] : [], p.fn.stack ? ['L'] : []); }
    load(sp, A, more, n) {
      if (A.con !== undefined) { const o = A.con + more, q = (k) => 'U.p[' + (k >> 4) + '].' + 'xyzw'[k >> 2 & 3]; return n === 8 ? 'vec2<u32>(' + q(o) + ', ' + q(o + 4) + ')' : n === 4 ? q(o) : '((' + q(o) + ' >> ' + (o & 3) * 8 + 'u) & ' + (n === 1 ? 255 : 65535) + 'u)'; }
      if (!A.wide) { return this.ld({ shared: 'S', local: 'L' }[sp] || 'G', this.at(A, more), n); }
      const v = this.let('l', A.v), a = this.let('i', this.at({ v, wide: true, off: A.off }, more)), r = 't' + this.g.temps++, m = this.spaces(); this.push('var ' + r + ': ' + (n === 8 ? 'vec2<u32>' : 'u32') + ';'); m.slice(1).forEach((k) => { this.push('if (' + v + '.y == ' + (k === 'S' ? 1 : 2) + 'u) {'); this.push(r + ' = ' + this.ld(k, a, n) + ';'); this.push('} else {'); }); this.push(r + ' = ' + this.ld('G', a, n) + ';'); m.slice(1).forEach(() => this.push('}')); return r;
    }
    store(sp, A, more, n, v) { if (!A.wide) { this.st({ shared: 'S', local: 'L' }[sp] || 'G', this.at(A, more), n, v); return; } this.each(A, more, (m, a) => this.st(m, a, n, v)); }
    each(A, more, f) { const v = this.let('l', A.v), a = this.let('i', this.at({ v, wide: true, off: A.off }, more)), m = this.spaces(); m.slice(1).forEach((k) => { this.push('if (' + v + '.y == ' + (k === 'S' ? 1 : 2) + 'u) {'); f(k, a); this.push('} else {'); }); f('G', a); m.slice(1).forEach(() => this.push('}')); }
    rmw(sp, A, n, op, sg, b, z, f, used, x) {
      const c = n === 8 ? 'l' : 'i', r = used ? 't' + this.g.temps++ : null; if (r) { this.push('var ' + r + ': ' + T[c] + ';'); }
      const one = (m, a) => {
        if (m === 'L') { const o = this.let(c, this.ld(m, a, n)); this.st(m, a, n, f(o)); if (r) { this.push(r + ' = ' + o + ';'); } return; }
        if (n === 8) { if (op !== 'add' || used) { no('atomic operations on 64 bits', x); } const i = this.let('i', '(' + a + ' >> 2u)'), o = this.let('i', 'atomicAdd(&' + m + '[' + i + '], ' + b + '.x)'); this.push('atomicAdd(&' + m + '[' + i + ' + 1u], ' + b + '.y + select(0u, 1u, (' + o + ' + ' + b + '.x) < ' + o + '));'); return; }
        const i = '&' + m + '[' + this.let('i', '(' + a + ' >> 2u)') + ']', F = { add: 'Add', and: 'And', or: 'Or', xor: 'Xor', exch: 'Exchange' }[op] || (!sg && { min: 'Min', max: 'Max' }[op]); if (F) { const e = 'atomic' + F + '(' + i + ', ' + b + ')'; this.push((r ? r + ' = ' : '') + e + ';'); return; }
        const o = 't' + this.g.temps++; this.push('var ' + o + ' = ' + (op === 'cas' ? b : 'atomicLoad(' + i + ')') + '; loop {'); const v = op === 'cas' ? z : f(o); this.push('let q = atomicCompareExchangeWeak(' + i + ', ' + o + ', ' + v + '); if (q.exchanged' + (op === 'cas' ? ' || q.old_value != ' + o : '') + ') { ' + (op === 'cas' ? o + ' = q.old_value; ' : '') + 'break; }' + (op === 'cas' ? '' : ' ' + o + ' = q.old_value;') + ' }'); if (r) { this.push(r + ' = ' + o + ';'); }
      };
      if (A.wide) { this.each(A, 0, one); } else { one({ shared: 'S', local: 'L' }[sp] || 'G', this.at(A, 0)); } return r;
    }
    // warp operations: two pairs (round * 4096 + place, value) a thread, as in the other generator; rd is the round
    wpub(site, v) { const i = this.let('i', '(tix * 4u + ((rd >> 12u) & 1u) * 2u)'); this.push('WV[' + i + '] = rd | ' + site + 'u; WV[' + i + ' + 1u] = ' + v + ';'); if (site) { this.push('atomicStore(&WL[(rd >> 12u) & 1u], rd);'); } }
    wany() { return 'select(0u, 1u, atomicLoad(&WL[((rd >> 12u) & 1u) ^ 1u]) == rd - 4096u)'; }
    old() { return '(((rd >> 12u) & 1u) ^ 1u) * 2u'; }
    wget(lane, site) { const n = this.g.block[0] * this.g.block[1] * this.g.block[2], j = this.let('i', '((tix & ~31u) + ' + lane + ')'), r = 't' + this.g.temps++; this.push('var ' + r + ' = WV[tix * 4u + ' + this.old() + ' + 1u]; if (' + j + ' < ' + n + 'u) { let q = ' + j + ' * 4u + ' + this.old() + '; if (WV[q] == ((rd - 4096u) | ' + site + 'u)) { ' + r + ' = WV[q + 1u]; } }'); return r; }
    wscan(site, low) { const n = this.g.block[0] * this.g.block[1] * this.g.block[2], r = 't' + this.g.temps++; this.push('var ' + r + ' = vec4<u32>(0u); { let base = tix & ~31u; let me = WV[tix * 4u + ' + this.old() + ' + 1u]; for (var i = 0u; i < min(32u, ' + n + 'u - base); i++) { let q = (base + i) * 4u + ' + this.old() + '; let x = WV[q] ^ (rd - 4096u); if (x < 4096u) { if (x == ' + site + 'u) { let v = WV[q + 1u]; ' + r + ' |= vec4<u32>(1u, select(0u, 1u, v != 0u), 0u, select(0u, 1u, v == me)) << vec4<u32>(i); } else ' + (low ? 'if (x != 0u && x < ' + site + 'u) ' : '') + '{ ' + r + '.z |= 1u << i; } } } }'); return ['x', 'y', 'z', 'w'].map((c) => r + '.' + c); }
    fence() { this.push('storageBarrier();'); } print(a, b, x) { no('printf', x); } assert(a, b, n, x) { no('assert', x); }
  }

  // ---------------------------------------------------------------- jumps. A block becomes a loop that runs once, when something really jumps out of its middle
  // drop jumps to `id` from where the end comes next anyway. -> the list without them
  function tail(list, id) { const l = list[list.length - 1]; if (!l) { return list; } const r = list.slice(0, -1); if (l.k === 'br' && l.id === id) { return tail(r, id); } if (l.k === 'if') { return r.concat(Object.assign({}, l, { a: tail(l.a, id), b: tail(l.b, id) })); } if (l.k === 'sw') { return r.concat(Object.assign({}, l, { to: l.to.map((x) => tail(x, id)) })); } if (l.k === 'block') { return r.concat(Object.assign({}, l, { body: tail(l.body, id) })); } return list; }
  const jumps = (list, id) => list.some((s) => (s.k === 'br' ? s.id === id : s.k === 'if' ? jumps(s.a, id) || jumps(s.b, id) : s.k === 'sw' ? s.to.some((x) => jumps(x, id)) : s.body ? jumps(s.body, id) : false));
  const ends = (list) => { const l = list[list.length - 1]; return !!l && (l.k === 'br' || l.k === 'ret' || l.k === 'bar' || (l.k === 'if' && ends(l.a) && ends(l.b))); };
  function walk(B, L, list, at, far, onEnd) {
    const num = (id) => { if (!far.has(id)) { far.set(id, far.size + 1); } return far.get(id); };
    // leaves to a construct further out: says which one, and each construct on the way passes it on
    const jump = (id) => {
      const i = at.map((x) => x.id).lastIndexOf(id), t = at[i], between = at.slice(i + 1); if (t.k === 'loop' && between.every((x) => x.k === 'sw')) { B.push('continue;'); return; } if (!between.length) { B.push('break;'); return; }
      between.forEach((x) => x.pass.add(id)); B.push('to = ' + num(id) + 'u; break;');
    };
    const passed = (c) => c.pass.forEach((id) => { const last = at[at.length - 1], direct = last && last.id === id; B.push('if (to == ' + num(id) + 'u) { ' + (direct ? 'to = 0u; ' : '')); if (direct) { B.push(last.k === 'loop' ? 'continue;' : 'break;'); } else { const i = at.map((x) => x.id).lastIndexOf(id), t = at[i]; if (t.k === 'loop' && at.slice(i + 1).every((x) => x.k === 'sw')) { B.push('to = 0u; continue;'); } else { at.slice(i + 1).forEach((x) => x.pass.add(id)); B.push('break;'); } } B.push('}'); });
    for (const s of list) {
      switch (s.k) {
        case 'ins': L.ins(s.x); break;
        case 'pc': B.set('%pc', 'i', s.v + 'u'); break;
        case 'br': jump(s.id); return;
        case 'ret': case 'bar': onEnd(s.k === 'bar' ? s.to : -1); B.push('return;'); return;
        case 'if': { const p = B.reg(s.p, 'p'), a = s.neg ? s.b : s.a, b = s.neg ? s.a : s.b; if (!a.length && !b.length) { break; } B.push('if (' + (a.length ? p : '!' + p) + ') {'); walk(B, L, a.length ? a : b, at, far, onEnd); if (a.length && b.length) { B.push('} else {'); walk(B, L, b, at, far, onEnd); } B.push('}'); if (ends([s])) { return; } break; }
        case 'block': { const body = tail(s.body, s.id); if (!jumps(body, s.id)) { walk(B, L, body, at, far, onEnd); if (ends(body) && !jumps(s.body, s.id)) { return; } break; } const c = { k: 'block', id: s.id, pass: new Set() }; B.push('loop {'); walk(B, L, body, at.concat(c), far, onEnd); if (!ends(body)) { B.push('break;'); } B.push('}'); passed(c); break; }
        case 'loop': { const c = { k: 'loop', id: s.id, pass: new Set() }; B.push('loop {'); walk(B, L, s.body, at.concat(c), far, onEnd); if (!ends(s.body)) { B.push('break;'); } B.push('}'); passed(c); break; }
        case 'sw': { const c = { k: 'sw', id: '', pass: new Set() }; B.push('switch ' + B.reg(s.r, 'i') + ' {'); s.to.forEach((x, i) => { B.push(i === s.to.length - 1 ? 'default: {' : 'case ' + i + 'u: {'); walk(B, L, x, at.concat(c), far, onEnd); B.push('}'); }); B.push('}'); passed(c); break; }
      }
    }
  }

  function plan(M, kernel, lay) {
    let fn = O.spaces(P.flat(M, kernel)); if (fn.printf) { no('printf'); } fn = O.demote(fn); if (!fn) { no('double arithmetic'); } fn = O.narrow(fn);
    const atomic = { G: false, S: false, L: false }; let stores = false;
    fn.blocks.forEach((b) => b.ins.forEach((x) => { if (!O.isMem(x) || x.sp === 'param') { return; } const w = /^(ld|ldu)$/.test(x.op), small = P.bits(x.t) < 32, a = x.op === 'atom' || x.op === 'red'; if (!w && (!x.sp || x.sp === 'global')) { stores = true; } if (a || (x.op === 'st' && small)) { if (!x.sp) { atomic.G = atomic.S = true; } else if (x.sp === 'global') { atomic.G = true; } else if (x.sp === 'shared') { atomic.S = true; } } }));
    const trees = fn.segs.map((s) => P.tree(fn, s)), exits = trees.map((t) => { const e = new Set(); const look = (l) => l.forEach((s) => { if (s.k === 'bar') { e.add(fn.segs.indexOf(s.to)); } else if (s.k === 'if') { look(s.a); look(s.b); } else if (s.k === 'sw') { s.to.forEach(look); } else if (s.body) { look(s.body); } }); look(t); return Array.from(e); });
    let chain = null; if (!fn.warp && exits.every((e) => e.length <= 1)) { chain = [0]; for (let k = 0; exits[k].length;) { k = exits[k][0]; if (chain.includes(k)) { chain = null; break; } chain.push(k); } }
    const p = { fn, lay, atomic, trees, chain, stores, reqd: fn.reqd, paramSize: fn.paramSize, shared: fn.shared, dyn: fn.dyn, barrier: !!fn.barrier, warp: !!fn.warp, cost: trees.reduce((a, t) => a + P.cost(t), 0) };
    gen(p, [1, 1, 1], 0);            // everything that cannot be said in WGSL shows here
    return p;
  }

  function gen(p, block, dyn, piece) {
    const cut = piece && piece.some((x, i) => x !== block[i]); if (!piece) { piece = block; }
    const fn = p.fn, g = { p, block, lib: new Set(), temps: 0, cc: false }, names = new Map(), live = fn.barrier ? P.liveness(fn) : [], across = new Set(), priv = [], funcs = []; if (fn.barrier) { fn.segs.forEach((s) => live[s].forEach((r) => across.add(r))); }
    let own; g.reg = (n, c) => { const keep = across.has(n), m = keep ? names : own; if (!m.has(n)) { const s = (keep ? 'k' : 'r') + m.size; m.set(n, s); if (keep) { priv.push('var<private> ' + s + ': ' + T[c] + ';'); } else { own.decl.push('var ' + s + ': ' + T[c] + ';'); } } return m.get(n); };
    fn.segs.forEach((s, k) => { own = new Map(); own.decl = []; g.cc = false; const B = new Emit(g), L = new O.Lower(fn, B), far = new Map(); walk(B, L, p.trees[k], [], far, (to) => { if (fn.barrier) { if (to < 0) { B.push('pc = 99999u;'); } else if (!p.chain) { B.push('pc = ' + fn.segs.indexOf(to) + 'u;'); } } }); funcs.push('fn part' + k + '() {\n' + own.decl.join(' ') + (g.cc ? ' var cc = 0u;' : '') + (far.size ? ' var to = 0u;' : '') + '\n' + B.code.join('\n') + '\n}'); });
    const shared = p.shared + (fn.dyn ? dyn : 0), need = [], add = (n) => { const x = LIB[n]; (Array.isArray(x) ? x.slice(0, -1) : []).forEach(add); if (!need.includes(n)) { need.push(n); } }; g.lib.forEach(add);
    const words = Math.max(1, Math.ceil(p.paramSize / 16)), el = (m) => (p.atomic[m] ? 'atomic<u32>' : 'u32'); let run;
    if (!fn.barrier) { run = 'part0();'; } else if (p.chain) { run = p.chain.map((k) => 'if (pc == 0u) { part' + k + '(); }').join('\nworkgroupBarrier(); storageBarrier();\n'); } else {
      run = 'loop {\nswitch pc { ' + fn.segs.map((_, k) => 'case ' + k + 'u: { part' + k + '(); }').join(' ') + ' default: {} }\nif (pc != 99999u) { atomicStore(&busy, 1u); }\nworkgroupBarrier(); storageBarrier();' + (fn.warp ? ' rd += 4096u;' : '') + '\nif (tix == 0u) { go = atomicExchange(&busy, 0u); }\nif (workgroupUniformLoad(&go) == 0u) { break; }\n}';
      if (fn.warp) { priv.push('var<private> rd: u32 = 4096u; var<workgroup> WV: array<u32, ' + block[0] * block[1] * block[2] * 4 + '>; var<workgroup> WL: array<atomic<u32>, 2>;'); }
      priv.push('var<workgroup> busy: atomic<u32>; var<workgroup> go: u32;');
    }
    const wgsl = ['struct Uni { n: vec4<u32>, o: vec4<u32>, m: vec4<u32>, p: array<vec4<u32>, ' + words + '> }', '@group(0) @binding(0) var<uniform> U: Uni;', '@group(0) @binding(1) var<storage, read_write> G: array<' + el('G') + '>;', shared ? 'var<workgroup> S: array<' + el('S') + ', ' + Math.ceil(shared / 4) + '>;' : '', fn.stack ? 'var<private> L: array<u32, ' + Math.ceil(fn.stack / 4) + '>;' : '', 'var<private> tid: vec3<u32>; var<private> cta: vec3<u32>; var<private> tix: u32; var<private> pc: u32;', priv.join('\n')]
      .concat(need.map((n) => (Array.isArray(LIB[n]) ? LIB[n][LIB[n].length - 1] : LIB[n])), funcs, ['@compute @workgroup_size(' + piece.join(', ') + ')', 'fn main(@builtin(local_invocation_id) l: vec3<u32>, @builtin(local_invocation_index) i: u32, @builtin(workgroup_id) w: vec3<u32>) {', cut ? ((v) => 'let n = ' + v(block.map((x, i) => x / piece[i])) + '; cta = w / n + U.o.xyz; tid = l + (w % n) * ' + v(piece) + '; tix = tid.x + ' + block[0] + 'u * (tid.y + ' + block[1] + 'u * tid.z);')((x) => 'vec3<u32>(' + x.map((y) => y + 'u').join(', ') + ')') : 'tid = l; tix = i; cta = w + U.o.xyz;', run, '}']).filter(Boolean).join('\n');
    return { wgsl, size: 48 + words * 16 };
  }
  return { plan, gen, VERSION: 2 };
});
