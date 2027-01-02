// What PTX instructions mean (FaPtxOps), written once for both generators: ptx_wasm.js and ptx_wgsl.js.
//   narrow(fn)      64-bit registers of which only the lower half matters become 32-bit ones (addresses, mostly)
//   spaces(fn)      which memory a generic load or store goes to: x.sp = 'global' | 'shared' | 'local' | null (not known)
//   demote(fn)      double arithmetic that begins and ends as float inside one block (a literal without f) becomes float. -> false: real doubles
//   new Lower(fn, B).ins(x)     one instruction, through the basic operations of B
// Classes of values: i (up to 32 bits), l (64 bits), f, d, p (true or false). Registers of 8 and 16 bits hold their value zero-extended.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ptx.js')); } else { root.FaPtxOps = factory(root.FaPtx); }
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';
  const no = (m, x) => { throw new P.Unsup((x && x.line ? 'PTX line ' + x.line + ': ' : '') + m); };
  const bits = P.bits, cls = (t) => (t === 'pred' ? 'p' : t[0] === 'f' ? (bits(t) === 64 ? 'd' : bits(t) === 32 ? 'f' : no('the type ' + t)) : bits(t) === 64 ? 'l' : 'i');
  const SP = (x) => ['global', 'const', 'shared', 'local', 'param'].find((s) => x.m.includes(s)) || null;
  const isMem = (x) => x.op === 'ld' || x.op === 'ldu' || x.op === 'st' || x.op === 'atom' || x.op === 'red';
  const memOf = (x) => x.a.find((a) => a.k === 'm');
  const clone = (fn) => Object.assign({}, fn, { regs: new Map(fn.regs), blocks: fn.blocks.map((b) => ({ ins: b.ins.map((x) => Object.assign({}, x)), term: b.term })) });

  function spaces(fn) {
    const at = new Map(), join = (a, b) => (a === undefined || a === b ? b : b === undefined ? a : a === 'n' ? b : b === 'n' ? a : '?');
    const val = (o) => (o.k === 'r' ? at.get(o.n) : o.k === 'sym' ? 'global' : o.k === 'at' ? '=' + o.space : o.k === 'm' ? val(o.base || { k: 'i' }) : 'n');
    for (let again = true; again;) {
      again = false;
      fn.blocks.forEach((b) => b.ins.forEach((x) => {
        let v; const d = P.defs(x); if (!d.length || !/64$/.test(fn.regs.get(d[0]) || '')) { return; }
        if (x.op === 'cvta') { const s = SP(x); v = x.m.includes('to') ? '=' + s : s === 'const' ? 'global' : s; } else if (x.op === 'ld' || x.op === 'ldu') { v = SP(x) === 'param' ? 'global' : '?'; } else if (/^(mov|selp)$/.test(x.op)) { v = x.a.slice(1).filter((o) => o.k !== 'v' && fn.regs.get(o.n) !== 'pred').map(val).reduce(join, x.a.slice(1).some((o) => o.k === 'v') ? '?' : undefined); } else if (/^(add|sub|and|or)$/.test(x.op)) { v = x.a.slice(1).map(val).reduce((a, c) => (a === 'global' && c && c !== 'n' ? c : c === 'global' && a && a !== 'n' ? a : join(a, c)), undefined); } else if (x.op === 'mad') { v = val(x.a[3]); } else if (x.op === 'atom') { v = '?'; } else { v = 'n'; }
        const was = at.get(d[0]), now = join(was, v); if (now !== was) { at.set(d[0], now); again = true; }
      }));
    }
    fn.blocks.forEach((b) => b.ins.forEach((x) => { if (!isMem(x)) { return; } const s = SP(x); if (s) { x.sp = s === 'const' ? 'global' : s; return; } const v = val(memOf(x)); x.generic = true; x.sp = v === 'global' || v === 'shared' || v === 'local' ? v : v && v[0] === '=' ? no('a generic access with an address that is none', x) : null; }));
    return fn;
  }

  const PASS = /^(add|sub|and|or|xor|not|mov|selp|neg)$/;
  function narrow(fn) {
    fn = clone(fn); const low = new Set(); fn.regs.forEach((t, n) => { if (/^[bsu]64$/.test(t)) { low.add(n); } });
    const passes = (x) => x.ts.length && (PASS.test(x.op) || (x.op === 'shl') || ((x.op === 'mul' || x.op === 'mad') && x.m.includes('lo'))) && /64$/.test(x.t) && x.t !== 'f64' && !x.m.includes('cc') && !x.a.some((o) => o.k === 'v');
    for (let again = true; again;) {
      again = false; const need = (n) => { if (low.delete(n)) { again = true; } };
      fn.blocks.forEach((b) => b.ins.forEach((x) => {
        const d = P.defs(x);
        if (isMem(x)) { const m = memOf(x); x.a.forEach((o) => { if (o !== m && (x.op !== 'ld' && x.op !== 'ldu')) { P.uses({ op: 'st', a: [o] }).forEach(need); } }); if (m.base && m.base.k === 'r' && !x.sp) { need(m.base.n); } if (/^ldu?$/.test(x.op) && x.a[0].k === 'v') { d.forEach(need); } if (x.op === 'atom') { d.forEach(need); } return; }
        if (d.length === 1 && low.has(d[0])) {
          if (passes(x)) { if (x.op === 'shl' && x.a[2].k !== 'i') { /* the amount is a 32-bit register */ } return; }
          if (x.op === 'cvta' || ((x.op === 'mul' || x.op === 'mad') && x.m.includes('wide') && bits(x.t) === 32)) { return; }
          if (x.op === 'cvt' && !/^f/.test(x.ts[0]) && !/^f/.test(x.ts[1]) && !x.m.includes('sat')) { return; }
          need(d[0]);
        }
        if (x.op === 'cvt' && bits(x.ts[0]) <= 32 && !/^f/.test(x.ts[1]) && !/^f/.test(x.ts[0]) && !x.m.includes('sat')) { return; }
        if (passes(x) && low.has(d[0])) { return; }
        d.forEach(need); P.uses(x).forEach(need);
      }));
      // what goes into a register that stays wide must be wide
      fn.blocks.forEach((b) => b.ins.forEach((x) => { const d = P.defs(x); if (!isMem(x) && d.some((n) => /64$/.test(fn.regs.get(n)) && !low.has(n))) { if (x.op === 'cvt' && bits(x.ts[1]) <= 32) { return; } if (x.m.includes('wide') && x.op === 'mul') { return; } P.uses(x).forEach(need); } }));
      if (fn.blocks.some((b) => b.term.k === 'sw' && low.has(b.term.r))) { no('a 64-bit index of a table'); }
    }
    const half = (t) => (/64$/.test(t) && t[0] !== 'f' ? t[0] + '32' : t);
    fn.blocks.forEach((b) => b.ins.forEach((x) => {
      const d = P.defs(x); if (d.length !== 1 || !low.has(d[0])) { return; }
      if (isMem(x)) { x.m = x.m.map(half); x.ts = x.ts.map(half); x.t = x.ts[0]; return; }
      if (x.op === 'cvta') { x.op = 'mov'; x.m = ['b32']; x.ts = ['b32']; x.t = 'b32'; return; }
      if (x.m.includes('wide')) { x.m = x.m.map((w) => (w === 'wide' ? 'lo' : w)); return; }
      x.m = x.m.map(half); x.ts = x.ts.map(half); x.t = x.ts[0];
    }));
    low.forEach((n) => fn.regs.set(n, 'b32')); return fn;
  }

  function demote(fn) {
    const dbl = []; fn.regs.forEach((t, n) => { if (t === 'f64') { dbl.push(n); } }); const used = new Set(); fn.blocks.forEach((b) => b.ins.forEach((x) => P.defs(x).concat(P.uses(x)).forEach((r) => used.add(r)))); const D = new Set(dbl.filter((n) => used.has(n)));
    const has64 = fn.blocks.some((b) => b.ins.some((x) => x.ts.includes('f64'))); if (!D.size && !has64) { return fn; }
    const live = P.liveness(fn); if (live.some((s) => Array.from(s).some((r) => D.has(r)))) { return null; }
    fn = clone(fn); let fine = true;
    fn.blocks.forEach((b) => b.ins.forEach((x) => {
      if (!x.ts.includes('f64') && !P.defs(x).concat(P.uses(x)).some((r) => D.has(r))) { return; }
      if (isMem(x) || !/^(add|sub|mul|mad|fma|div|neg|abs|min|max|sqrt|cvt|setp|selp|mov)$/.test(x.op) || x.a.some((o) => o.k === 'v')) { fine = false; return; }
      const f = (t) => (t === 'f64' ? 'f32' : t); x.m = x.m.map(f); x.ts = x.ts.map(f); x.t = x.ts[0];
      x.a = x.a.map((o) => { if (o.k !== 'i' || o.f !== 64) { return o; } const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, o.v); const y = v.getFloat64(0); v.setFloat32(0, y); return { k: 'i', f: 32, v: BigInt(v.getUint32(0)) }; });
    }));
    if (!fine) { return null; } D.forEach((n) => fn.regs.set(n, 'f32')); fn.demoted = true; return fn;
  }

  // ---------------------------------------------------------------- the instructions
  const PI = Math.PI;
  class Lower {
    constructor(fn, B) { this.fn = fn; this.B = B; }
    regc(n) { return cls(this.fn.regs.get(n)); }
    conv(v, from, to, x) { const B = this.B; if (from === to) { return v; } const k = from + to; switch (k) { case 'fi': return B.f2b(v); case 'if': return B.b2f(v); case 'dl': return B.d2b(v); case 'ld': return B.b2d(v); case 'li': return B.lo(v); case 'il': return B.extu(v); } return no('a register of another kind (' + k + ')', x); }
    // the operand as a value of type t
    get(o, t, x) {
      const B = this.B, c = cls(t);
      switch (o.k) {
        case 'r': { let v = this.conv(B.reg(o.n, this.regc(o.n)), this.regc(o.n), c, x); if (o.not) { v = B.pnot(v); } return c === 'i' ? this.small(v, t, bits(this.fn.regs.get(o.n))) : v; }
        case 'i': { if (c === 'p') { return B.con('p', o.v ? 1n : 0n); } let v = o.v; if (o.f === 64 && c === 'f') { const d = new DataView(new ArrayBuffer(8)); d.setBigUint64(0, v); d.setFloat32(0, d.getFloat64(0)); v = BigInt(d.getUint32(0)); } else if (o.f === 32 && c === 'd') { const d = new DataView(new ArrayBuffer(8)); d.setUint32(0, Number(v)); d.setFloat64(0, d.getFloat32(0)); v = d.getBigUint64(0); } else if (!o.f && (c === 'f' || c === 'd')) { v = BigInt.asUintN(c === 'd' ? 64 : 32, v); } else if (c === 'i' && bits(t) < 32) { v = BigInt.asUintN(32, t[0] === 's' ? BigInt.asIntN(bits(t), v) : BigInt.asUintN(bits(t), v)); } return B.con(c, BigInt.asUintN(c === 'd' || c === 'l' ? 64 : 32, v)); }
        case 'sr': { const r = B.sreg(o.n, x); return c === 'l' ? (/64$/.test(o.n) ? r : B.extu(r)) : c === 'i' && /64$/.test(o.n) ? B.lo(r) : this.conv(r, 'i', c, x); }
        case 'sym': case 'at': { const v = o.k === 'sym' ? B.sym(o.n, o.off) : B.con('l', BigInt.asUintN(64, BigInt(o.off))); return this.conv(v, 'l', c, x); }
      }
      return no('an operand of kind ' + o.k, x);
    }
    small(v, t, w) { const n = bits(t); if (n >= 32) { return v; } return t[0] === 's' ? this.B.sx(v, n) : w <= n ? v : this.B.iand(v, this.B.con('i', BigInt(2 ** n - 1))); }
    put(o, v, c, t, x) {
      if (o.k === '_') { return; } if (o.k !== 'r') { no('a result that is not a register', x); }
      const r = this.fn.regs.get(o.n), rc = cls(r); if (c === 'i' && rc === 'i' && bits(r) < 32) { v = this.B.iand(v, this.B.con('i', 65535n)); }
      if (c === 'i' && rc === 'l' && t && t[0] === 's') { v = this.B.exts(v); c = 'l'; } this.B.set(o.n, rc, this.conv(v, c, rc, x));
    }
    ins(x) { if (x.p) { this.B.when(x.neg ? this.B.pnot(this.B.reg(x.p, 'p')) : this.B.reg(x.p, 'p'), () => this.one(x)); } else { this.one(x); } }
    k(c, n) { return this.B.con(c, BigInt.asUintN(c === 'l' || c === 'd' ? 64 : 32, BigInt(n))); }
    fk(c, v) { const d = new DataView(new ArrayBuffer(8)); if (c === 'f') { d.setFloat32(0, v); return this.B.con('f', BigInt(d.getUint32(0))); } d.setFloat64(0, v); return this.B.con('d', d.getBigUint64(0)); }
    sat(v, c) { const B = this.B; v = B.let(c, v); return B.sel(c, B.fcmp(c, 'gt', v, this.fk(c, 0)), B.fmin(c, v, this.fk(c, 1)), this.fk(c, 0)); }
    minmax(c, max, a, b) { const B = this.B; if (c === 'f' || c === 'd') { a = B.let(c, a); b = B.let(c, b); return B.sel(c, B.nan(c, a), b, B.sel(c, B.nan(c, b), a, max ? B.fmax(c, a, b) : B.fmin(c, a, b))); } return null; }
    icmp(c, op, sign, a, b) { const B = this.B; switch (op) { case 'eq': return B.eq(c, a, b); case 'ne': return B.pnot(B.eq(c, a, b)); case 'lt': case 'lo': return B.lt(c, sign, a, b); case 'gt': case 'hi': return B.lt(c, sign, b, a); case 'le': case 'ls': return B.pnot(B.lt(c, sign, b, a)); case 'ge': case 'hs': return B.pnot(B.lt(c, sign, a, b)); } return no('the comparison ' + op); }
    fcmp(c, op, a, b) {
      const B = this.B; if (/^(eq|lt|le|gt|ge)$/.test(op)) { return B.fcmp(c, op, a, b); } if (op === 'neu') { return B.pnot(B.fcmp(c, 'eq', a, b)); }
      const neg = { ltu: 'ge', leu: 'gt', gtu: 'le', geu: 'lt' }[op]; if (neg) { return B.pnot(B.fcmp(c, neg, a, b)); }
      a = B.let(c, a); b = B.let(c, b); const nan = B.por(B.nan(c, a), B.nan(c, b)); if (op === 'nan') { return nan; } if (op === 'num') { return B.pnot(nan); } if (op === 'ne') { return B.pand(B.pnot(nan), B.pnot(B.fcmp(c, 'eq', a, b))); } if (op === 'equ') { return B.por(nan, B.fcmp(c, 'eq', a, b)); } return no('the comparison ' + op);
    }
    cmp(x, t, a, b) { const op = x.m.find((w) => /^(eq|ne|lt|le|gt|ge|lo|ls|hi|hs|equ|neu|ltu|leu|gtu|geu|num|nan)$/.test(w)), c = cls(t); return c === 'f' || c === 'd' ? this.fcmp(c, op, a, b) : this.icmp(c, op, t[0] === 's', a, b); }
    combine(x, v) { const w = x.m.find((y) => /^(and|or|xor)$/.test(y)); if (!w || !x.a[3]) { return v; } const q = this.get(x.a[3], 'pred', x); return w === 'and' ? this.B.pand(v, q) : w === 'or' ? this.B.por(v, q) : this.B.pxor(v, q); }
    addr(x) { const B = this.B, m = memOf(x); if (x.sp === 'param') { return m.base && m.base.k === 'at' ? { con: m.base.off + m.off } : no('a parameter that is not at a fixed place', x); } const wide = !x.sp, b = m.base; if (!b) { return { v: this.k(wide ? 'l' : 'i', m.off), off: 0, wide }; } if (b.k === 'at') { return { v: this.k('i', b.off + m.off), off: 0, wide: false }; } return { v: this.get(b, wide ? 'b64' : 'b32', x), off: m.off, wide }; }

    one(x) {
      const B = this.B, t = x.t, a = x.a, m = x.m, g = (i, ty) => this.get(a[i], ty || t, x), c = t && x.op !== 'cvt' ? cls(t) : null, fl = c === 'f' || c === 'd', out = (v, cc, ty) => this.put(a[0], v, cc || c, ty || t, x), sg = t && t[0] === 's';
      if (a.some((o) => o.k === 'v') && !isMem(x) && x.op !== 'mov' && x.op !== 'wscan') { no(x.op + ' with a vector', x); }
      switch (x.op) {
        case 'mov': case 'movs': {
          if (a[0].k === 'v' || a[1].k === 'v') {
            const w = bits(t), halfT = 'b' + w / 2; if (w !== 64 && w !== 32) { no('mov of a vector of ' + w + ' bits', x); }
            if (a[1].k === 'v') { const lo = this.get(a[1].e[0], halfT, x), hi = this.get(a[1].e[1], halfT, x); return this.put(a[0], w === 64 ? B.pack(lo, hi) : B.ior(lo, B.shl('i', hi, this.k('i', 16))), w === 64 ? 'l' : 'i', t, x); }
            const v = B.let(w === 64 ? 'l' : 'i', this.get(a[1], 'b' + w, x)); if (a[0].e[0].k !== '_') { this.put(a[0].e[0], w === 64 ? B.lo(v) : B.iand(v, this.k('i', 65535)), 'i', halfT, x); } if (a[0].e[1].k !== '_') { this.put(a[0].e[1], w === 64 ? B.hi(v) : B.shr('i', false, v, this.k('i', 16)), 'i', halfT, x); } return;
          }
          return out(g(1));
        }
        case 'add': case 'addc': case 'sub': case 'subc': {
          const sub = x.op[0] === 's', carry = /c$/.test(x.op);
          if (m.includes('cc') || carry) { return out(B.carry(c, sub, g(1), g(2), carry, m.includes('cc'))); }
          if (fl) { const v = B.fbin(c, sub ? '-' : '+', g(1), g(2)); return out(m.includes('sat') ? this.sat(v, c) : v); }
          if (m.includes('sat')) { const A = B.exts(g(1)), Y = B.exts(g(2)), v = B.let('l', sub ? B.sub('l', A, Y) : B.add('l', A, Y)), hi = this.k('l', 2147483647), lo = this.k('l', -2147483648); return out(B.lo(B.sel('l', B.lt('l', true, v, lo), lo, B.sel('l', B.lt('l', true, hi, v), hi, v)))); }
          return out(sub ? B.sub(c, g(1), g(2)) : B.add(c, g(1), g(2)));
        }
        case 'mul': case 'mul24': { const v = this.mul(x, c, g(1), g(2)); return m.includes('wide') ? out(v, bits(t) === 32 ? 'l' : 'i', t[0] + bits(t) * 2) : out(v); }
        case 'mad': case 'madc': case 'mad24': case 'fma': {
          if (fl) { const v = B.fma(c, g(1), g(2), g(3)); return out(m.includes('sat') ? this.sat(v, c) : v); }
          const wide = m.includes('wide'), w = wide ? t[0] + bits(t) * 2 : t, wc = cls(w), p = this.mul(x, c, g(1), g(2)), q = this.get(a[3], w, x), carry = x.op === 'madc';
          return out(m.includes('cc') || carry ? B.carry(wc, false, p, q, carry, m.includes('cc')) : B.add(wc, p, q), wc, w);
        }
        case 'sad': { const A = B.let(c, g(1)), Y = B.let(c, g(2)); return out(B.add(c, g(3), B.sel(c, B.lt(c, sg, A, Y), B.sub(c, Y, A), B.sub(c, A, Y)))); }
        case 'div': if (fl) { return out(B.fbin(c, '/', g(1), g(2))); } return out(B.div(c, sg, g(1), g(2), a[2].k === 'i' && a[2].v !== 0n && a[2].v !== -1n));
        case 'rem': return out(B.rem(c, sg, g(1), g(2), a[2].k === 'i' && a[2].v !== 0n && a[2].v !== -1n));
        case 'abs': { if (fl) { return out(B.fabs(c, g(1))); } const v = B.let(c, g(1)); return out(B.sel(c, B.lt(c, true, v, this.k(c, 0)), B.sub(c, this.k(c, 0), v), v)); }
        case 'neg': return out(fl ? B.fneg(c, g(1)) : B.sub(c, this.k(c, 0), g(1)));
        case 'min': case 'max': { const mx = x.op === 'max'; if (fl) { const v = this.minmax(c, mx, g(1), g(2)); return out(v); } const A = B.let(c, g(1)), Y = B.let(c, g(2)); return out(B.sel(c, mx ? B.lt(c, sg, Y, A) : B.lt(c, sg, A, Y), A, Y)); }
        case 'and': case 'or': case 'xor': { if (c === 'p') { return out(B[{ and: 'pand', or: 'por', xor: 'pxor' }[x.op]](g(1), g(2))); } return out(B.bit(c, x.op, g(1), g(2))); }
        case 'not': return out(c === 'p' ? B.pnot(g(1)) : B.bit(c, 'xor', g(1), this.k(c, -1)));
        case 'cnot': return out(B.sel(c, B.eq(c, g(1), this.k(c, 0)), this.k(c, 1), this.k(c, 0)));
        case 'lop3': { const n = Number(a[4].v), A = B.let(c, g(1)), Y = B.let(c, g(2)), Z = B.let(c, g(3)), inv = (v) => B.bit(c, 'xor', v, this.k(c, -1)); let r = null; for (let i = 0; i < 8; i++) { if (n >> i & 1) { const v = B.bit(c, 'and', B.bit(c, 'and', i & 4 ? A : inv(A), i & 2 ? Y : inv(Y)), i & 1 ? Z : inv(Z)); r = r === null ? v : B.bit(c, 'or', r, v); } } return out(r === null ? this.k(c, 0) : r); }
        case 'shl': case 'shr': {
          const w = bits(t), n = this.get(a[2], 'u32', x), left = x.op === 'shl', sh = (y) => (left ? B.shl(c, g(1), y) : B.shr(c, sg, g(1), y));
          if (a[2].k === 'i') { const k = Number(BigInt.asUintN(32, a[2].v)); if (k >= w) { return out(sg && !left ? sh(this.k('i', Math.max(w, 32) - 1)) : this.k(c, 0)); } return out(sh(this.k('i', k))); }
          const N = B.let('i', n), over = B.lt('i', false, this.k('i', (w < 32 ? 32 : w) - 1), N); return out(sg && !left ? sh(B.sel('i', over, this.k('i', Math.max(w, 32) - 1), N)) : B.sel(c, over, this.k(c, 0), sh(B.iand(N, this.k('i', Math.max(w, 32) - 1)))));
        }
        case 'shf': { const lo = B.let('i', g(1)), hi = B.let('i', g(2)), wrap = m.includes('wrap'), n = B.let('i', g(3, 'u32')), N = B.let('i', wrap ? B.iand(n, this.k('i', 31)) : B.sel('i', B.lt('i', false, this.k('i', 32), n), this.k('i', 32), n)), v = B.pack(lo, hi); return out(m.includes('l') ? B.hi(B.shl('l', v, N)) : B.lo(B.shr('l', false, v, N)), 'i'); }
        case 'bfe': { const w = bits(t), v = B.let(c, g(1)), p = B.let('i', B.iand(this.get(a[2], 'u32', x), this.k('i', 255))), n = B.let('i', B.iand(this.get(a[3], 'u32', x), this.k('i', 255))); return out(this.bfe(c, w, sg, v, p, n)); }
        case 'bfi': { const w = bits(t), lim = this.k('i', w), p = B.let('i', B.iand(this.get(a[3], 'u32', x), this.k('i', 255))), n = B.let('i', B.iand(this.get(a[4], 'u32', x), this.k('i', 255))), ones = B.sel(c, B.lt('i', false, n, lim), B.sub(c, B.shl(c, this.k(c, 1), B.iand(n, this.k('i', w - 1))), this.k(c, 1)), this.k(c, -1)), mask = B.let(c, B.sel(c, B.lt('i', false, p, lim), B.shl(c, ones, B.iand(p, this.k('i', w - 1))), this.k(c, 0))), v = B.shl(c, g(1), B.iand(p, this.k('i', w - 1))); return out(B.bit(c, 'or', B.bit(c, 'and', v, mask), B.bit(c, 'and', g(2), B.bit(c, 'xor', mask, this.k(c, -1))))); }
        case 'bfind': { let v = B.let(c, g(1)); const w = bits(t); if (sg) { v = B.let(c, B.bit(c, 'xor', v, B.shr(c, true, v, this.k('i', w - 1)))); } const z = B.let('i', B.clz(c, v)); return out(B.sel('i', B.eq(c, v, this.k(c, 0)), this.k('i', -1), m.includes('shiftamt') ? z : B.sub('i', this.k('i', w - 1), z)), 'i', 'u32'); }
        case 'clz': return out(B.clz(c, g(1)), 'i', 'u32');
        case 'popc': return out(B.popc(c, g(1)), 'i', 'u32');
        case 'brev': return out(B.brev(c, g(1)));
        case 'prmt': { const s = B.let('l', B.pack(g(1), g(2))), sel = B.let('i', g(3)); let r = null; for (let i = 0; i < 4; i++) { const n = B.let('i', B.iand(B.shr('i', false, sel, this.k('i', i * 4)), this.k('i', 15))), by = B.let('i', B.iand(B.lo(B.shr('l', false, s, B.shl('i', B.iand(n, this.k('i', 7)), this.k('i', 3)))), this.k('i', 255))), v = B.sel('i', B.eq('i', B.iand(n, this.k('i', 8)), this.k('i', 0)), by, B.iand(B.shr('i', true, B.sx(by, 8), this.k('i', 31)), this.k('i', 255))), y = i ? B.shl('i', v, this.k('i', i * 8)) : v; r = r === null ? y : B.ior(r, y); } return out(r); }
        case 'setp': { const v = B.let('p', this.cmp(x, t, g(1), g(2))), d = a[0]; const q = d.two; const r = this.combine(x, v), s = q ? this.combine(x, B.pnot(v)) : null; const keep = q ? B.let('p', s) : null; this.put({ k: d.k, n: d.n }, r, 'p', 'pred', x); if (q) { this.put(q, keep, 'p', 'pred', x); } return; }
        case 'set': { const d = x.ts[0], s = x.ts[1], v = this.combine(x, this.cmp(x, s, g(1, s), g(2, s))), dc = cls(d); return out(dc === 'f' ? B.sel('f', v, this.fk('f', 1), this.fk('f', 0)) : B.sel('i', v, this.k('i', -1), this.k('i', 0)), dc, d); }
        case 'selp': return out(B.sel(c, g(3, 'pred'), g(1), g(2)));
        case 'slct': { const s = x.ts[1], v = g(3, s); return out(B.sel(c, s === 'f32' ? B.fcmp('f', 'ge', v, this.fk('f', 0)) : B.pnot(B.lt('i', true, v, this.k('i', 0))), g(1), g(2))); }
        case 'cvt': return this.cvt(x);
        case 'cvta': { const s = SP(x), v = g(1, 'b64'); return out(s === 'global' || s === 'const' ? v : m.includes('to') ? B.raw(s, v) : B.gen(s, v), 'l', 'b64'); }
        case 'isspacep': return this.put(a[0], B.isSpace(SP(x), g(1, 'b64')), 'p', 'pred', x);
        case 'rcp': if (m.includes('ftz') && c === 'd' && m.includes('approx')) { return out(B.top(B.fbin('d', '/', this.fk('d', 1), g(1)))); } return out(B.fbin(c, '/', this.fk(c, 1), g(1)));
        case 'sqrt': return out(B.sqrt(c, g(1)));
        case 'rsqrt': { const v = B.fbin(c, '/', this.fk(c, 1), B.sqrt(c, g(1))); return out(c === 'd' && m.includes('ftz') ? B.top(v) : v); }
        case 'sin': case 'cos': case 'tanh': return out(B.math(x.op, g(1)));
        case 'ex2': return out(B.math('exp2', g(1))); case 'lg2': return out(B.math('log2', g(1)));
        case 'copysign': { const ic = c === 'd' ? 'l' : 'i', s = c === 'd' ? 1n << 63n : 1n << 31n, S = B.con(ic, s), v = B.bit(ic, 'or', B.bit(ic, 'and', this.conv(g(1), c, ic, x), S), B.bit(ic, 'and', this.conv(g(2), c, ic, x), this.k(ic, s - 1n))); return out(this.conv(v, ic, c, x)); }
        case 'testp': { const ic = c === 'd' ? 'l' : 'i', man = c === 'd' ? 52n : 23n, inf = (c === 'd' ? 0x7ffn : 0xffn) << man, v = B.let(ic, B.bit(ic, 'and', this.conv(g(1), c, ic, x), this.k(ic, (c === 'd' ? 1n << 63n : 1n << 31n) - 1n))), I = this.k(ic, inf), low = this.k(ic, 1n << man), lt = (p, q) => B.lt(ic, false, p, q); const w = m.find((y) => /^(finite|infinite|number|notanumber|normal|subnormal)$/.test(y)); return this.put(a[0], { finite: () => lt(v, I), infinite: () => B.eq(ic, v, I), number: () => B.pnot(lt(I, v)), notanumber: () => lt(I, v), normal: () => B.pand(lt(v, I), B.pnot(lt(v, low))), subnormal: () => B.pand(lt(v, low), B.pnot(B.eq(ic, v, this.k(ic, 0)))) }[w](), 'p', 'pred', x); }
        case 'ld': case 'ldu': case 'st': return this.mem(x);
        case 'atom': case 'red': return this.atom(x);
        case 'wpub': B.wpub(x.site, this.get(a[0], 'b32', x)); return;
        case 'wscan': { const r = B.wscan(x.site, x.low); a[0].e.forEach((d, i) => this.put(d, r[i], 'i', 'b32', x)); return; }
        case 'wany': return this.put(a[0], B.wany(), 'i', 'b32', x);
        case 'wget': return this.put(a[0], B.wget(this.get(x.lane, 'b32', x), x.site), 'i', 'b32', x);
        case 'membar': case 'fence': B.fence(); return;
        case 'printf': B.print(this.get(a[0], 'b64', x), this.get(a[1], 'b64', x), x); return;
        case 'assert': B.assert(this.get(a[0], 'b64', x), this.get(a[1], 'b64', x), this.get(a[2], 'b32', x), x); return;
      }
      no('the instruction ' + x.op + (m.length ? '.' + m.join('.') : ''), x);
    }
    mul(x, c, a, b) {
      const B = this.B, t = x.t, w = bits(t), sg = t[0] === 's'; if (c === 'f' || c === 'd') { const v = B.fbin(c, '*', a, b); return x.m.includes('sat') ? this.sat(v, c) : v; }
      if (x.m.includes('wide')) { return w === 32 ? B.mulw(sg, a, b) : B.mul('i', a, b); } if (x.m.includes('hi') && !/24/.test(x.op)) { return w < 32 ? B.shr('i', sg, B.mul('i', a, b), this.k('i', w)) : B.mulhi(c, sg, a, b); } if (/24/.test(x.op) && x.m.includes('hi')) { no(x.op + '.hi', x); } return B.mul(c, a, b);
    }
    bfe(c, w, sg, v, p, n) {
      const B = this.B, lim = this.k('i', w), W = this.k('i', w - 1), zero = this.k(c, 0);
      // shifted so that the field's top is the top bit, then back; a field that goes past the end is filled with the sign
      const end = B.let('i', B.add('i', p, n)), past = B.lt('i', false, lim, end), up = B.iand(B.sub('i', lim, end), W), down = B.iand(B.sub('i', lim, n), W);
      if (!sg) { const s = B.let(c, B.sel(c, B.lt('i', false, p, lim), B.shr(c, false, v, B.iand(p, W)), zero)); return B.sel(c, B.lt('i', false, n, lim), B.bit(c, 'and', s, B.sub(c, B.shl(c, this.k(c, 1), B.iand(n, W)), this.k(c, 1))), s); }
      return B.sel(c, B.eq('i', n, this.k('i', 0)), zero, B.sel(c, past, B.shr(c, true, v, B.sel('i', B.lt('i', false, p, lim), p, W)), B.shr(c, true, B.shl(c, v, up), down)));
    }
    cvt(x) {
      const B = this.B, d = x.ts[0], s = x.ts[1], dc = cls(d), sc = cls(s), df = dc === 'f' || dc === 'd', sf = sc === 'f' || sc === 'd', m = x.m, rnd = m.find((w) => /^(rni|rzi|rmi|rpi)$/.test(w)); let v = this.get(x.a[1], s, x); const o = (y, c) => this.put(x.a[0], y, c || dc, d, x);
      if (sf && df) { if (rnd) { v = B.round(sc, rnd, v); } if (sc !== dc) { v = dc === 'f' ? B.d2f(v) : B.f2d(v); } return o(m.includes('sat') ? this.sat(v, dc) : v); }
      if (sf) { const w = bits(d), sg = d[0] === 's'; v = B.round(sc, rnd || 'rzi', v); if (w < 32) { const lo = this.fk(sc, sg ? -(2 ** (w - 1)) : 0), hi = this.fk(sc, sg ? 2 ** (w - 1) - 1 : 2 ** w - 1); v = B.fmax(sc, B.fmin(sc, v, hi), lo); } return o(B.trunc(sc, dc, sg, v)); }
      if (df) { return o(B.fromInt(sc, dc, s[0] === 's', v)); }
      if (m.includes('sat')) { const dw = bits(d), wide = bits(s) === 64; if (bits(d) >= bits(s) && d[0] === s[0]) { /* fits */ } else { const k = wide ? 'l' : 'i', A = B.let(k, v), sg = s[0] === 's', hi = d[0] === 's' ? (1n << BigInt(dw - 1)) - 1n : (1n << BigInt(dw)) - 1n, lo = d[0] === 's' ? -(1n << BigInt(dw - 1)) : 0n; let r = A; if (hi < (1n << BigInt(bits(s) - (sg ? 1 : 0))) - 1n) { r = B.sel(k, B.lt(k, sg, this.k(k, hi), A), this.k(k, hi), r); } if (sg && -(1n << BigInt(bits(s) - 1)) < lo) { r = B.sel(k, B.lt(k, true, A, this.k(k, lo)), this.k(k, lo), r); } v = r; } }
      if (sc === 'l' && dc === 'l') { return o(v); } if (sc === 'l') { return o(this.small(B.lo(v), d, 32)); } if (dc === 'l') { return o(s[0] === 's' ? B.exts(v) : B.extu(v)); } return o(bits(d) < 32 ? this.small(v, d, 32) : v);
    }
    mem(x) {
      const B = this.B, t = x.t, w = bits(t) >> 3, store = x.op === 'st', val = store ? x.a[1] : x.a[0], e = val.k === 'v' ? val.e : [val]; if (!w) { no('a predicate in memory', x); }
      let A = this.addr(x); if (A.con === undefined && e.length > 1) { A = Object.assign({}, A, { v: B.let(A.wide ? 'l' : 'i', A.v) }); } const ic = w === 8 ? 'l' : 'i', got = [];
      e.forEach((o, i) => {
        if (o.k === '_') { return; }
        if (store) { const c = cls(t); B.store(x.sp, A, i * w, w, this.conv(this.get(o, t[0] === 'f' ? t : 'b' + w * 8, x), c, ic, x)); return; }
        const at = A.con !== undefined ? { con: A.con + i * w } : A, v = B.load(x.sp, at, A.con !== undefined ? 0 : i * w, w); got.push([o, e.length > 1 ? B.let(ic, w < 4 && t[0] === 's' ? B.sx(v, w * 8) : v) : w < 4 && t[0] === 's' ? B.sx(v, w * 8) : v]);
      });
      got.forEach(([o, v]) => this.put(o, v, ic, t, x));
    }
    atom(x) {
      const B = this.B, t = x.t, red = x.op === 'red', s = red ? 0 : 1, op = x.m.find((w) => /^(and|or|xor|cas|exch|add|inc|dec|min|max)$/.test(w)), c = cls(t), w = bits(t) >> 3, ic = w === 8 ? 'l' : 'i', fl = c === 'f' || c === 'd', sg = t[0] === 's'; if (w < 4) { no('atomic operations on ' + bits(t) + ' bits', x); }
      const A = this.addr(x), b = B.let(ic, this.conv(this.get(x.a[s + 1], t, x), c, ic, x)), z = op === 'cas' ? B.let(ic, this.conv(this.get(x.a[s + 2], t, x), c, ic, x)) : null, F = (v) => this.conv(v, ic, c, x), I = (v) => this.conv(v, c, ic, x);
      const f = (old) => { switch (op) { case 'exch': return b; case 'cas': return B.sel(ic, B.eq(ic, old, b), z, old); case 'add': return fl ? I(B.fbin(c, '+', F(old), F(b))) : B.add(ic, old, b); case 'and': case 'or': case 'xor': return B.bit(ic, op, old, b); case 'inc': return B.sel(ic, B.lt(ic, false, old, b), B.add(ic, old, this.k(ic, 1)), this.k(ic, 0)); case 'dec': return B.sel(ic, B.por(B.eq(ic, old, this.k(ic, 0)), B.lt(ic, false, b, old)), b, B.sub(ic, old, this.k(ic, 1))); } if (fl) { return I(this.minmax(c, op === 'max', F(old), F(b))); } return B.sel(ic, op === 'max' ? B.lt(ic, sg, old, b) : B.lt(ic, sg, b, old), b, old); };
      const used = !red && x.a[0].k !== '_', old = B.rmw(x.sp, A, w, fl && op !== 'exch' && op !== 'cas' ? 'f' : op, sg, b, z, f, used, x); if (used) { this.put(x.a[0], old, ic, t, x); }
    }
  }
  return { spaces, narrow, demote, clone, Lower, cls, isMem, VERSION: 1 };
});
