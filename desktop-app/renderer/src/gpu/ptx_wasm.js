// PTX -> WebAssembly (FaPtxWasm): a compiled CUDA kernel on the CPU. For double arithmetic, for machines without WebGPU, and as the reference for
// the other generator (ptx_wgsl.js).
//   build(module, kernel, layout, o) -> { wasm, params, paramSize, shared, dyn, frame, stack, barrier, printf, reqd }      o.fma: the engine has a fused relaxed_madd (see probe)
//   start(built, wasmModule, memory, env) -> { run(first, end) }     blocks by their number: x + y * nx + z * nx * ny
// Memory: the device's heap begins at address 0 of the wasm memory, so the lower half of a global pointer is the address. One kernel works in
// [w, w + need(built, threads, dynamic)): HEAD (ntid, nctaid, ctaid, address of the frames; parameters from PARAM), shared memory, then a frame for
// each thread of a block: [number of the next part] [registers that live across a barrier] [its own memory].
// Barriers: the kernel is cut there into parts; all threads do a part, then all do the next. Threads may leave early or wait at different barriers.
// Warp operations: a frame has two more pairs [round * 4096 + place, value], for rounds of either parity: one is written while the other is read. HEAD
// has the round (40) and, for either parity, the last round in which a thread waited at a warp operation (44, 48).
// Generic pointers: the upper half says what it is: 1 shared, 2 local, anything else global.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ptx.js'), require('./ptx_ops.js')); } else { root.FaPtxWasm = factory(root.FaPtx, root.FaPtxOps); }
})(typeof self !== 'undefined' ? self : this, function (P, O) {
  'use strict';
  const PARAM = 64, SHARED = 8192, T = { i: 0x7f, l: 0x7e, f: 0x7d, d: 0x7c, p: 0x7f };
  const leb = (n) => { const r = []; n = Number(n) >>> 0; do { const b = n & 127; n >>>= 7; r.push(n ? b | 128 : b); } while (n); return r; };
  const sleb = (v) => { const r = []; v = BigInt(v); for (;;) { const b = Number(v & 127n); v >>= 7n; if ((v === 0n && !(b & 64)) || (v === -1n && (b & 64))) { r.push(b); return r; } r.push(b | 128); } };
  const str = (s) => leb(s.length).concat(Array.from(s, (c) => c.charCodeAt(0)));
  const vec = (a) => leb(a.length).concat(...a), sect = (id, b) => [id].concat(leb(b.length), b);
  const flatten = (v, out) => { for (const x of v) { if (typeof x === 'number') { out.push(x); } else { flatten(x, out); } } return out; };
  const get = (n) => [0x20, leb(n)], set = (n) => [0x21, leb(n)], i32 = (n) => [0x41, sleb(BigInt.asIntN(32, BigInt(n)))], i64 = (n) => [0x42, sleb(BigInt.asIntN(64, BigInt(n)))];
  const IMPORT = ['print', 'assert', 'sin', 'cos', 'exp2', 'log2', 'tanh'], F = {}; IMPORT.forEach((n, i) => { F[n] = i; });
  ['lin', 'mulhu', 'mulhs', 'brev', 'fma'].forEach((n, i) => { F[n] = IMPORT.length + i; }); const FIRST = IMPORT.length + 5;
  // types: 0 (i,i)->() 1 (i,i,i)->() 2 (f)->f 3 (l)->i 4 (l,l)->l 5 (i)->i 6 (d,d,d)->d 7 (i,i)->i
  const TYPES = [[[T.i, T.i], []], [[T.i, T.i, T.i], []], [[T.f], [T.f]], [[T.l], [T.i]], [[T.l, T.l], [T.l]], [[T.i], [T.i]], [[T.d, T.d, T.d], [T.d]]], ITYPE = [0, 1, 2, 2, 2, 2, 2];

  class Fun {
    constructor(params) { this.n = params; this.types = []; }
    local(c) { this.types.push(T[c]); return this.n++; }
    body(code) { const loc = []; this.types.forEach((t) => { const l = loc[loc.length - 1]; if (l && l[1] === t) { l[0]++; } else { loc.push([1, t]); } }); const b = vec(loc.map(([n, t]) => leb(n).concat(t))); flatten(code, b); b.push(0x0b); return leb(b.length).concat(b); }
  }
  const OPI = { add: [0x6a, 0x7c], sub: [0x6b, 0x7d], mul: [0x6c, 0x7e], and: [0x71, 0x83], or: [0x72, 0x84], xor: [0x73, 0x85], shl: [0x74, 0x86], shrs: [0x75, 0x87], shru: [0x76, 0x88] };
  const FOP = { '+': 0, '-': 1, '*': 2, '/': 3 }, FCMP = { eq: 0, ne: 1, lt: 2, gt: 3, le: 4, ge: 5 }, ROUND = { rni: [0x90, 0x9e], rzi: [0x8f, 0x9d], rmi: [0x8e, 0x9c], rpi: [0x8d, 0x9b] };
  const w = (c) => (c === 'l' ? 1 : 0), fd = (c) => (c === 'd' ? 1 : 0);

  // the basic operations Lower wants; a value is its code
  class Emit {
    constructor(g, f) { this.g = g; this.f = f; this.code = []; this.regs = new Map(); this.pool = { i: [], l: [], f: [], d: [], p: [] }; this.used = {}; this.fresh(); this.cc = -1; }
    fresh() { this.used = { i: 0, l: 0, f: 0, d: 0, p: 0 }; }
    push(...c) { this.code.push(...c); }
    let(c, v) { const p = this.pool[c], n = this.used[c]++; if (n === p.length) { p.push(this.f.local(c)); } this.push(v, set(p[n])); return get(p[n]); }
    idx(n, c) { let r = this.regs.get(n); if (r === undefined) { r = this.f.local(c); this.regs.set(n, r); } return r; }
    reg(n, c) { return get(this.idx(n, c)); }
    set(n, c, v) { this.push(v, set(this.idx(n, c))); }
    when(p, body) { this.push(p, 0x04, 0x40); body(); this.push(0x0b); }
    con(c, v) { if (c === 'i' || c === 'p') { return i32(v); } if (c === 'l') { return i64(v); } const d = new DataView(new ArrayBuffer(8)); if (c === 'f') { d.setUint32(0, Number(v), true); return [0x43, Array.from(new Uint8Array(d.buffer, 0, 4))]; } d.setBigUint64(0, v, true); return [0x44, Array.from(new Uint8Array(d.buffer))]; }
    f2b(v) { return [v, 0xbc]; } b2f(v) { return [v, 0xbe]; } d2b(v) { return [v, 0xbd]; } b2d(v) { return [v, 0xbf]; } lo(v) { return [v, 0xa7]; } extu(v) { return [v, 0xad]; } exts(v) { return [v, 0xac]; } hi(v) { return [v, i64(32), 0x88, 0xa7]; }
    pack(l, h) { return [l, 0xad, h, 0xad, i64(32), 0x86, 0x84]; }
    bin(c, op, a, b) { return [a, b, OPI[op][w(c)]]; }
    add(c, a, b) { return this.bin(c, 'add', a, b); } sub(c, a, b) { return this.bin(c, 'sub', a, b); } mul(c, a, b) { return this.bin(c, 'mul', a, b); } bit(c, op, a, b) { return this.bin(c, op, a, b); } iand(a, b) { return this.bin('i', 'and', a, b); } ior(a, b) { return this.bin('i', 'or', a, b); }
    shl(c, v, n) { return [v, n, c === 'l' ? 0xad : [], OPI.shl[w(c)]]; } shr(c, sg, v, n) { return [v, n, c === 'l' ? 0xad : [], OPI[sg ? 'shrs' : 'shru'][w(c)]]; }
    sx(v, n) { return n === 8 ? [v, 0xc0] : n === 16 ? [v, 0xc1] : v; }
    eq(c, a, b) { return [a, b, c === 'l' ? 0x51 : 0x46]; } lt(c, sg, a, b) { return [a, b, (c === 'l' ? 0x53 : 0x48) + (sg ? 0 : 1)]; }
    pnot(v) { return [v, 0x45]; } pand(a, b) { return [a, b, 0x71]; } por(a, b) { return [a, b, 0x72]; } pxor(a, b) { return [a, b, 0x73]; }
    sel(c, p, a, b) { return [a, b, p, 0x1b]; }
    carry(c, sub, a, b, use, put) {
      if (this.cc < 0) { this.cc = this.f.local('i'); } a = this.let(c, a); b = this.let(c, b); const cin = c === 'l' ? [get(this.cc), 0xad] : get(this.cc), t = this.let(c, sub ? this.sub(c, a, b) : this.add(c, a, b)), r = use ? this.let(c, sub ? this.sub(c, t, cin) : this.add(c, t, cin)) : t;
      if (put) { const c1 = sub ? this.lt(c, false, a, b) : this.lt(c, false, t, a); this.push(use ? this.por(c1, sub ? this.lt(c, false, t, cin) : this.lt(c, false, r, t)) : c1, set(this.cc)); } return r;
    }
    div(c, sg, a, b, safe) {
      const op = (c === 'l' ? 0x7f : 0x6d) + (sg ? 0 : 1); if (safe) { return [a, b, op]; } a = this.let(c, a); b = this.let(c, b); const k = (n) => (c === 'l' ? i64(n) : i32(n)), zero = this.eq(c, b, k(0));
      if (!sg) { return this.sel(c, zero, k(-1), [a, this.sel(c, zero, k(1), b), op]); } const m1 = this.eq(c, b, k(-1)); return this.sel(c, zero, k(-1), this.sel(c, m1, this.sub(c, k(0), a), [a, this.sel(c, this.por(zero, m1), k(1), b), op]));
    }
    rem(c, sg, a, b, safe) { const op = (c === 'l' ? 0x81 : 0x6f) + (sg ? 0 : 1); if (safe) { return [a, b, op]; } a = this.let(c, a); b = this.let(c, b); const k = (n) => (c === 'l' ? i64(n) : i32(n)), zero = this.eq(c, b, k(0)); return this.sel(c, zero, a, [a, this.sel(c, zero, k(1), b), op]); }
    mulw(sg, a, b) { const e = sg ? 0xac : 0xad; return [a, e, b, e, 0x7e]; }
    mulhi(c, sg, a, b) { return c === 'l' ? [a, b, 0x10, leb(sg ? F.mulhs : F.mulhu)] : this.hi(this.mulw(sg, a, b)); }
    clz(c, v) { return c === 'l' ? [v, 0x79, 0xa7] : [v, 0x67]; } popc(c, v) { return c === 'l' ? [v, 0x7b, 0xa7] : [v, 0x69]; }
    brev(c, v) { if (c === 'i') { return [v, 0x10, leb(F.brev)]; } v = this.let('l', v); return this.pack([this.hi(v), 0x10, leb(F.brev)], [this.lo(v), 0x10, leb(F.brev)]); }
    fbin(c, op, a, b) { return [a, b, (c === 'd' ? 0xa0 : 0x92) + FOP[op]]; }
    fma(c, a, b, q) { if (c === 'd') { return this.g.o.fma ? [a, 0xfd, 0x14, b, 0xfd, 0x14, q, 0xfd, 0x14, 0xfd, leb(0x107), 0xfd, 0x21, 0] : [a, b, q, 0x10, leb(F.fma)]; } return this.g.o.fma ? [a, 0xfd, 0x13, b, 0xfd, 0x13, q, 0xfd, 0x13, 0xfd, leb(0x105), 0xfd, 0x1f, 0] : [a, 0xbb, b, 0xbb, 0xa2, q, 0xbb, 0xa0, 0xb6]; }
    fabs(c, v) { return [v, c === 'd' ? 0x99 : 0x8b]; } fneg(c, v) { return [v, c === 'd' ? 0x9a : 0x8c]; } sqrt(c, v) { return [v, c === 'd' ? 0x9f : 0x91]; } fmin(c, a, b) { return [a, b, c === 'd' ? 0xa4 : 0x96]; } fmax(c, a, b) { return [a, b, c === 'd' ? 0xa5 : 0x97]; }
    fcmp(c, op, a, b) { return [a, b, (c === 'd' ? 0x61 : 0x5b) + FCMP[op]]; } nan(c, v) { return [v, v, c === 'd' ? 0x62 : 0x5c]; }
    round(c, m, v) { return [v, ROUND[m][fd(c)]]; } d2f(v) { return [v, 0xb6]; } f2d(v) { return [v, 0xbb]; }
    fromInt(sc, dc, sg, v) { return [v, (dc === 'd' ? 0xb7 : 0xb2) + (sc === 'l' ? 2 : 0) + (sg ? 0 : 1)]; } trunc(sc, dc, sg, v) { return [v, 0xfc, (dc === 'l' ? 4 : 0) + (sc === 'd' ? 2 : 0) + (sg ? 0 : 1)]; }
    math(op, v) { return [v, 0x10, leb(F[op])]; }
    top(v) { return [v, 0xbd, i64(-4294967296), 0x83, 0xbf]; }
    sreg(n, x) {
      const g = this.g.v, m = /^(tid|ntid|ctaid|nctaid)(?:\.([xyzw]))?$/.exec(n); if (m) { const k = 'xyzw'.indexOf(m[2] || 'x'); if (k === 3) { return i32(m[1][0] === 'n' ? 1 : 0); } return get(g[m[1]][k]); }
      if (n === 'laneid') { return [get(g.t), i32(31), 0x71]; } if (n === 'warpid') { return [get(g.t), i32(5), 0x76]; } if (n === 'nwarpid') { return i32(32); } if (/^(smid|nodeid|gridid)$/.test(n)) { return i32(0); } if (n === 'nsmid') { return i32(1); }
      if (/^clock(_hi)?$/.test(n)) { return i32(0); } if (n === 'clock64') { return i64(0); }
      if (n.startsWith('lanemask_')) { const b = this.bin('i', 'shl', i32(1), [get(g.t), i32(31), 0x71]); switch (n.slice(9)) { case 'eq': return b; case 'lt': return this.sub('i', b, i32(1)); case 'le': return this.sub('i', this.bin('i', 'shl', b, i32(1)), i32(1)); case 'gt': return this.sub('i', i32(0), this.bin('i', 'shl', b, i32(1))); case 'ge': return this.sub('i', i32(0), b); } }
      throw new P.Unsup('PTX line ' + x.line + ': the register %' + n);
    }
    sym(n, off) { const at = this.g.lay.at.get(n); if (at === undefined) { throw new P.Unsup('the variable ' + n); } return [0x23, 1, i64(at + off), 0x7c]; }
    raw(s, v) { return [v, i64(0xffffffff), 0x83]; } gen(s, v) { return [v, i64(0xffffffff), 0x83, i64((s === 'shared' ? 1n : 2n) << 32n), 0x84]; }
    isSpace(s, v) { const k = (n) => [v, i64(32), 0x88, i64(n), 0x51]; return s === 'shared' ? k(1) : s === 'local' ? k(2) : this.pnot(this.por(k(1), k(2))); }
    // -> [address, constant part]
    addr(sp, A, more) {
      const g = this.g.v; if (A.con !== undefined) { return [get(g.w), PARAM + A.con + more]; } let off = A.off + more, v = A.v; if (off < 0) { v = A.wide ? [v, i64(off), 0x7c] : [v, i32(off), 0x6a]; off = 0; }
      if (A.wide) { this.g.wide = true; return [[v, get(g.sh), get(g.lb), 0x10, leb(F.lin)], off]; } if (sp === 'shared') { return [[v, get(g.sh), 0x6a], off]; } if (sp === 'local') { return [[v, get(g.lb), 0x6a], off]; } return [v, off];
    }
    load(sp, A, more, n) { const [a, off] = this.addr(sp, A, more); return [a, { 1: 0x2d, 2: 0x2f, 4: 0x28, 8: 0x29 }[n], 0, leb(off)]; }
    store(sp, A, more, n, v) { const [a, off] = this.addr(sp, A, more); this.push(a, v, { 1: 0x3a, 2: 0x3b, 4: 0x36, 8: 0x37 }[n], 0, leb(off)); }
    rmw(sp, A, n, op, sg, b, z, f) { const c = n === 8 ? 'l' : 'i', [a, off] = this.addr(sp, A, 0), at = this.let('i', a), old = this.let(c, [at, c === 'l' ? 0x29 : 0x28, 0, leb(off)]); this.push(at, f(old), c === 'l' ? 0x37 : 0x36, 0, leb(off)); return old; }
    fence() {}
    wpub(site, v) { const g = this.g.v, R = this.let('i', [get(g.w), 0x28, 0, 40]), at = this.let('i', [get(g.fb), this.par(R, 0), 0x6a]); this.push(at, R, i32(site), 0x72, 0x36, 0, 8, at, v, 0x36, 0, 12); if (site) { this.push(get(g.w), R, i32(10), 0x76, i32(4), 0x71, 0x6a, R, 0x36, 0, 44); } }
    par(R, other) { return [R, i32(9), 0x76, i32(8), 0x71, other ? [i32(8), 0x73] : []]; }          // 0 or 8: which pair
    wany() { const g = this.g.v, R = this.let('i', [get(g.w), 0x28, 0, 40]); return [get(g.w), R, i32(10), 0x76, i32(4), 0x71, i32(4), 0x73, 0x6a, 0x28, 0, 44, R, i32(4096), 0x6b, 0x46]; }
    base() { const g = this.g.v; return [get(g.fb), get(g.t), i32(31), 0x71, i32(this.g.frame), 0x6c, 0x6b]; }                // the frame of the warp's first lane
    wget(lane, site) { const g = this.g.v, R = this.let('i', [get(g.w), 0x28, 0, 40]), at = this.let('i', [this.base(), this.par(R, 1), 0x6a, lane, i32(this.g.frame), 0x6c, 0x6a]), me = [get(g.fb), this.par(R, 1), 0x6a, 0x28, 0, 12], ok = [get(g.ntid[0]), get(g.ntid[1]), 0x6c, get(g.ntid[2]), 0x6c, get(g.t), i32(-32), 0x71, 0x6b, lane, 0x4b]; const r = this.let('i', me); this.push(ok, 0x04, 0x40, at, 0x28, 0, 8, R, i32(4096), 0x6b, i32(site), 0x72, 0x46, 0x04, 0x40, at, 0x28, 0, 12, 0x21, r[1], 0x0b, 0x0b); return r; }
    wscan(site, low) {
      const g = this.g.v, z = () => this.let('i', i32(0)), who = z(), yes = z(), other = z(), same = z(), i = z(), R = this.let('i', [get(g.w), 0x28, 0, 40, i32(4096), 0x6b]), p = this.let('i', [this.base(), this.par(R, 0), 0x6a]), me = this.let('i', [get(g.fb), this.par(R, 0), 0x6a, 0x28, 0, 12]), x = z(), v = z(), bit = z(), st = (l) => [0x21, l[1]], or = (l, c) => [l, bit, c ? [i32(0), c, 0x1b] : [], 0x72, st(l)];
      const n = this.let('i', [get(g.ntid[0]), get(g.ntid[1]), 0x6c, get(g.ntid[2]), 0x6c, get(g.t), i32(-32), 0x71, 0x6b]); this.push(n, i32(32), n, i32(32), 0x49, 0x1b, st(n));
      this.push(0x03, 0x40, p, 0x28, 0, 8, R, 0x73, st(x), x, i32(4096), 0x49, 0x04, 0x40, i32(1), i, 0x74, st(bit), x, i32(site), 0x46, 0x04, 0x40, or(who), p, 0x28, 0, 12, st(v), or(yes, [v, i32(0), 0x47]), or(same, [v, me, 0x46]), 0x05, or(other, low ? [x, i32(1), 0x6b, i32(site - 1), 0x49] : null), 0x0b, 0x0b, p, i32(this.g.frame), 0x6a, st(p), i, i32(1), 0x6a, 0x22, i[1], n, 0x49, 0x0d, 0, 0x0b); return [who, yes, other, same];
    }
    line(v) { const g = this.g.v; return [v, get(g.sh), get(g.lb), 0x10, leb(F.lin)]; }
    print(a, b) { this.push(this.line(a), this.line(b), 0x10, leb(F.print)); } assert(a, b, n) { this.push(this.line(a), this.line(b), n, 0x10, leb(F.assert)); }
  }

  function build(M, kernel, lay, o) {
    o = o || {}; const fn = O.narrow(O.spaces(P.flat(M, kernel))), S = fn.segs.length, live = fn.barrier ? P.liveness(fn) : [], slot = new Map(); let frame = fn.warp ? 24 : 8;
    if (fn.paramSize > SHARED - PARAM) { throw new P.Unsup('more than ' + (SHARED - PARAM) + ' bytes of parameters'); }
    if (fn.barrier) { fn.segs.forEach((s) => live[s].forEach((r) => { if (!slot.has(r)) { slot.set(r, 0); } })); ['l', 'i'].forEach((z) => slot.forEach((v, r) => { const c = O.cls(fn.regs.get(r)), big = c === 'l' || c === 'd'; if (big === (z === 'l')) { slot.set(r, frame); frame += big ? 8 : 4; } })); frame = Math.ceil(frame / 16) * 16; }
    const own = frame; if (fn.barrier) { frame += fn.stack; } const few = S <= 31;

    const part = (k) => {
      const f = new Fun(1), g = { o, lay, v: {}, frame }, v = g.v, B = new Emit(g, f), L = new O.Lower(fn, B), code = []; const lc = () => f.local('i'), head = (n) => [get(v.w), 0x28, 0, leb(n)];
      v.w = lc(); v.sh = lc(); v.lb = lc(); v.fb = lc(); v.t = lc(); v.mask = lc(); v.tid = [lc(), lc(), lc()]; v.ntid = [lc(), lc(), lc()]; v.nctaid = [lc(), lc(), lc()]; v.ctaid = [lc(), lc(), lc()];
      const word = (c) => (c === 'l' ? [0x29, 0x37] : c === 'd' ? [0x2b, 0x39] : c === 'f' ? [0x2a, 0x38] : [0x28, 0x36]);
      const mark = (to) => { if (fn.barrier) { const n = fn.segs.indexOf(to); if (to >= 0) { live[to].forEach((r) => { const c = O.cls(fn.regs.get(r)); B.push(get(v.fb), B.reg(r, c), word(c)[1], 0, leb(slot.get(r))); }); B.push(get(v.fb), i32(n), get(0), 0x45, i32(S), 0x6c, 0x6a, 0x36, 0, 0, get(v.mask), i32(few ? 1 << n : 1), 0x72, set(v.mask)); } else { B.push(get(v.fb), i32(-1), 0x36, 0, 0); } } };
      const walk = (list, at) => list.forEach((s) => {
        const br = (id) => { const i = at.lastIndexOf(id); B.push(0x0c, leb(at.length - 1 - i)); };
        switch (s.k) {
          case 'ins': B.fresh(); L.ins(s.x); break;
          case 'block': B.push(0x02, 0x40); walk(s.body, at.concat(s.id)); B.push(0x0b); break;
          case 'loop': B.push(0x03, 0x40); walk(s.body, at.concat(s.id)); B.push(0x0b); break;
          case 'br': br(s.id); break;
          case 'pc': B.set('%pc', 'i', i32(s.v)); break;
          case 'if': { const p = B.reg(s.p, 'p'), a = s.neg ? s.b : s.a, b = s.neg ? s.a : s.b; B.push(p, 0x04, 0x40); walk(a, at.concat('')); if (b.length) { B.push(0x05); walk(b, at.concat('')); } B.push(0x0b); break; }
          case 'sw': { const n = s.to.length; const inner = at.concat('', new Array(n).fill('')); B.push(0x02, 0x40); for (let i = 0; i < n; i++) { B.push(0x02, 0x40); } B.push(B.reg(s.r, 'i'), 0x0e, leb(n - 1), s.to.map((_, i) => leb(i)).slice(0, n - 1), leb(n - 1)); s.to.forEach((b, i) => { B.push(0x0b); walk(b, inner.slice(0, at.length + n - i)); B.push(0x0c, leb(n - 1 - i)); }); B.push(0x0b); break; }
          case 'ret': mark(-1); br('R'); break;
          case 'bar': mark(s.to); br('R'); break;
        }
      });
      // for z, y, x: the threads of the block
      if (fn.barrier) { live[fn.segs[k]].forEach((r) => { const c = O.cls(fn.regs.get(r)); B.set(r, c, [get(v.fb), word(c)[0], 0, leb(slot.get(r))]); }); }
      walk(P.tree(fn, fn.segs[k]), ['loop', 'skip', 'R']);
      code.push(0x23, 0, set(v.w), get(v.w), i32(SHARED), 0x6a, set(v.sh), head(36), set(v.lb)); [0, 1, 2].forEach((i) => code.push(head(i * 4), set(v.ntid[i]), head(12 + i * 4), set(v.nctaid[i]), head(24 + i * 4), set(v.ctaid[i]))); if (fn.barrier) { code.push(get(v.lb), set(v.fb)); }
      code.push(0x03, 0x40);                                                                                     // loop
      if (fn.barrier) { code.push(get(v.fb), i32(own), 0x6a, set(v.lb), 0x02, 0x40, get(v.fb), 0x28, 0, 0, i32(k), get(0), i32(S), 0x6c, 0x6a, 0x47, 0x0d, 0); } else { code.push(0x02, 0x40); }
      code.push(0x02, 0x40, B.code, 0x0b, 0x0b);                                                                // R, skip
      if (fn.barrier) { code.push(get(v.fb), i32(frame), 0x6a, set(v.fb)); } const inc = (i) => [get(v.tid[i]), i32(1), 0x6a, 0x22, leb(v.tid[i]), get(v.ntid[i]), 0x49, 0x0d, 0];
      code.push(get(v.t), i32(1), 0x6a, set(v.t), inc(0), i32(0), set(v.tid[0]), inc(1), i32(0), set(v.tid[1]), inc(2), 0x0b, get(v.mask));
      return f.body(code);
    };
    const parts = fn.segs.map((s, k) => part(k));

    // lin(generic pointer, shared, local) -> address
    const lin = new Fun(3).body([get(0), i64(32), 0x88, 0xa7, i32(1), 0x46, 0x04, T.i, get(0), 0xa7, get(1), 0x6a, 0x05, get(0), 0xa7, get(0), i64(32), 0x88, 0xa7, i32(2), 0x46, 0x04, T.i, get(2), 0x05, i32(0), 0x0b, 0x6a, 0x0b]);
    const mh = (sg) => { const f = new Fun(2), a = f.local('l'), b = f.local('l'), c = f.local('l'), t = f.local('l'), m = i64(0xffffffff), lo = (x) => [x, m, 0x83], hi = (x) => [x, i64(32), 0x88], x = get(0), y = get(1);
      const body = [lo(x), lo(y), 0x7e, set(a), hi(x), lo(y), 0x7e, hi(get(a)), 0x7c, set(b), lo(x), hi(y), 0x7e, lo(get(b)), 0x7c, set(c), hi(x), hi(y), 0x7e, hi(get(b)), 0x7c, hi(get(c)), 0x7c, set(t), get(t)]; if (sg) { body.push(x, i64(63), 0x87, y, 0x83, 0x7d, y, i64(63), 0x87, x, 0x83, 0x7d); } return f.body(body); };
    const brev = (() => { const f = new Fun(1), x = get(0), st = (m, n) => [x, i32(n), 0x76, i32(m), 0x71, x, i32(m), 0x71, i32(n), 0x74, 0x72, set(0)]; return f.body([st(0x55555555, 1), st(0x33333333, 2), st(0x0f0f0f0f, 4), st(0x00ff00ff, 8), x, i32(16), 0x77]); })();
    // a * b + c with one rounding: the product's error (Dekker) and the sum's (Knuth) are added at the end; plain where that would overflow
    const fma = (() => { const f = new Fun(3), L = () => f.local('d'), p = L(), ah = L(), al = L(), bh = L(), bl = L(), e = L(), s = L(), z = L(), d = new DataView(new ArrayBuffer(8)), K = (v) => { d.setFloat64(0, v, true); return [0x44, Array.from(new Uint8Array(d.buffer))]; }, g = get, sp = (x, h, l) => [g(x), K(134217729), 0xa2, set(h), g(h), g(h), g(x), 0xa1, 0xa1, set(h), g(x), g(h), 0xa1, set(l)], big = (x) => [g(x), 0x99, K(1e150), 0x63];
      return f.body([g(0), g(1), 0xa2, set(p), g(p), g(2), 0xa0, set(s), big(0), big(1), 0x71, big(p), 0x71, big(s), 0x71, 0x45, 0x04, 0x40, g(s), 0x0f, 0x0b, sp(0, ah, al), sp(1, bh, bl),
        g(ah), g(bh), 0xa2, g(p), 0xa1, g(ah), g(bl), 0xa2, 0xa0, g(al), g(bh), 0xa2, 0xa0, g(al), g(bl), 0xa2, 0xa0, set(e), g(s), g(p), 0xa1, set(z), g(p), g(s), g(z), 0xa1, 0xa1, g(2), g(z), 0xa1, 0xa0, g(e), 0xa0, set(z), g(z), K(0), 0x61, 0x04, T.d, g(s), 0x05, g(s), g(z), 0xa0, 0x0b]); })();
    // run(first, end)
    const run = (() => {
      const f = new Fun(2), W = f.local('i'), n = f.local('i'), fb = f.local('i'), par = f.local('i'), mask = f.local('i'), m = f.local('i'), nx = f.local('i'), ny = f.local('i'), h = (k) => [get(W), 0x28, 0, leb(k)], c = [0x23, 0, set(W), h(12), set(nx), h(16), set(ny), h(0), h(4), 0x6c, h(8), 0x6c, set(n)];
      c.push(0x02, 0x40, 0x03, 0x40, get(0), get(1), 0x4f, 0x0d, 1, get(W), get(0), get(nx), 0x70, 0x36, 0, 24, get(W), get(0), get(nx), 0x6e, get(ny), 0x70, 0x36, 0, 28, get(W), get(0), get(nx), 0x6e, get(ny), 0x6e, 0x36, 0, 32);
      if (!fn.barrier) { c.push(i32(0), 0x10, leb(FIRST), 0x1a); } else {
        c.push(fn.warp ? [[40, 4096], [44, 0], [48, 0]].map(([k, v]) => [get(W), i32(v), 0x36, 0, k]) : [], h(36), set(fb), get(n), set(m), 0x03, 0x40, get(fb), i32(0), 0x36, 0, 0, fn.warp ? [8, 16].map((k) => [get(fb), i32(0), 0x36, 0, k]) : [], get(fb), i32(frame), 0x6a, set(fb), get(m), i32(1), 0x6b, 0x22, leb(m), 0x0d, 0, 0x0b, i32(0), set(par), i32(1), set(mask), 0x03, 0x40, i32(0), set(m));
        parts.forEach((_, k) => c.push(few ? [get(mask), i32(1 << k), 0x71] : i32(1), 0x04, 0x40, get(par), 0x10, leb(FIRST + k), get(m), 0x72, set(m), 0x0b)); c.push(fn.warp ? [get(W), h(40), i32(4096), 0x6a, 0x36, 0, 40] : [], get(par), 0x45, set(par), get(m), 0x22, leb(mask), 0x0d, 0, 0x0b);
      }
      c.push(get(0), i32(1), 0x6a, set(0), 0x0c, 0, 0x0b, 0x0b); return f.body(c);
    })();

    const linT = TYPES.length, types = TYPES.concat([[[T.l, T.i, T.i], [T.i]]]), bytes = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0].concat(
      sect(1, vec(types.map(([a, r]) => [0x60].concat(vec(a.map((x) => [x])), vec(r.map((x) => [x])))))),
      sect(2, vec([str('e').concat(str('mem'), [2, 0, 1]), str('e').concat(str('w'), [3, T.i, 0]), str('e').concat(str('mb'), [3, T.l, 0])].concat(IMPORT.map((n, i) => str('e').concat(str(n), [0], leb(ITYPE[i])))))),
      sect(3, vec([linT, 4, 4, 5, 6].concat(parts.map(() => 5), 0).map((x) => [x]))), sect(7, vec([str('run').concat([0], leb(FIRST + parts.length))])), sect(10, vec([lin, mh(false), mh(true), brev, fma].concat(parts, [run]))));
    return { wasm: new Uint8Array(bytes), params: fn.params, paramSize: fn.paramSize, shared: fn.shared, dyn: fn.dyn, frame: fn.barrier ? frame : 0, stack: fn.stack, barrier: !!fn.barrier, printf: fn.printf, reqd: fn.reqd, parts: S };
  }
  const need = (b, threads, dyn) => SHARED + Math.ceil((b.shared + (dyn || 0)) / 16) * 16 + (b.barrier ? threads * b.frame : b.stack) + 16;
  // env: { w, mb: BigInt, print(format, arguments), assert(message, file, line) }: addresses
  function start(b, mod, memory, env) {
    const fr = Math.fround, E = { mem: memory, w: env.w, mb: env.mb, print: env.print, assert: env.assert, sin: (x) => Math.sin(x), cos: (x) => Math.cos(x), exp2: (x) => Math.pow(2, x), log2: (x) => Math.log2(x), tanh: (x) => Math.tanh(x) };
    const at = (v) => new WebAssembly.Global({ value: typeof v === 'bigint' ? 'i64' : 'i32', mutable: false }, v), x = new WebAssembly.Instance(mod, { e: Object.assign(E, { w: at(env.w), mb: at(env.mb) }) }); void fr;
    return {
      set(grid, block, params, dyn) { const d = new DataView(memory.buffer), W = env.w; for (let i = 0; i < 3; i++) { d.setUint32(W + i * 4, block[i], true); d.setUint32(W + 12 + i * 4, grid[i], true); } d.setUint32(W + 36, W + SHARED + Math.ceil((b.shared + (dyn || 0)) / 16) * 16, true); new Uint8Array(memory.buffer, W + PARAM, b.paramSize).set(params.subarray(0, b.paramSize)); },
      run: x.exports.run
    };
  }
  // does the engine have relaxed SIMD with a fused madd? (x64 with FMA, ARM64)
  let fused; function probe() {
    if (fused !== undefined) { return fused; } fused = false;
    try { const c = [].concat(get(0), [0xfd, 0x14], get(1), [0xfd, 0x14], get(2), [0xfd, 0x14, 0xfd], leb(0x107), [0xfd, 0x21, 0]).flat(9), f = new Fun(3).body(c), b = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0].concat(sect(1, vec([[0x60].concat(vec([[T.d], [T.d], [T.d]]), vec([[T.d]]))])), sect(3, vec([[0]])), sect(7, vec([str('f').concat([0, 0])])), sect(10, vec([f]))), x = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(b))).exports.f, q = 1 + Math.pow(2, -30); fused = x(q, q, -(q * q)) !== 0; } catch (e) { /* no relaxed SIMD */ }
    return fused;
  }
  return { build, start, need, probe, PARAM, SHARED, VERSION: 2 };
});
