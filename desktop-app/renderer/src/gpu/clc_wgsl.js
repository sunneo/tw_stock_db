// OpenCL C -> WGSL (FaClcWgsl): kernels for WebGPU that KIR does not take: 1 to 3 dimensions, all integer types of up to 64 bits, vectors of
// 2 to 4, structs, helper functions, pointers, __local memory, barriers, atomics. Preprocessing and tokens are those of clc_js.js.
//   compile(src, options) -> { ok, log, kernels: { name: { params: [{name, kind, type, access, size}], exact, barrier, cost(scalars) } }, gen(name, variant) }
//   gen(name, { wg: [x, y, z], over: bool, locals: {param: bytes}, alias: {param: param}, subs: [params] }) -> { wgsl, bindings: [{param, binding, rw}], words }
// What it cannot do throws Unsup (gen) or leaves the kernel out (compile, reason in log): the caller then uses the CPU. Not there: double
// variables (a literal such as 0.5 counts as float), half, images, vectors of 8 and 16, recursion, a pointer that may point into different buffers.
//
// Memory: a buffer is an array of its own element type when every access has that type; else, found out while generating, which then starts
// again, an array of u32 with byte offsets ("raw"). Bytes and shorts are written with atomics, since neighbours may be written at the same time.
// A pointer is an offset (u32) and a root known when compiling; functions that take pointers exist once for each set of roots.
// size_t is 32 bits wide here. Uniforms: 0-3 global size, dimensions; 4-7 offset; 8-11 groups; 12-15 first group of this part; then the scalars.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('../gpgpu/opencl/clc_js.js')); } else { root.FaClcWgsl = factory(root.FaClc); }
})(typeof self !== 'undefined' ? self : this, function (CLC) {
  'use strict';
  class Unsup extends Error {}
  const no = (m, x) => { throw new Unsup((x && x.line ? 'line ' + x.line + ': ' : '') + m); };
  const SZ = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, long: 8, ulong: 8, size: 4, bool: 4 };
  const REP = { char: 'i32', short: 'i32', int: 'i32', uchar: 'u32', ushort: 'u32', uint: 'u32', size: 'u32', float: 'f32', long: 'vec2<u32>', ulong: 'vec2<u32>', bool: 'bool' };
  const isP = (t) => t && t.p !== undefined, isV = (t) => t && t.v !== undefined, isS = (t) => t && t.s !== undefined, isA = (t) => t && t.arr !== undefined, isSc = (t) => typeof t === 'string' && t !== 'void';
  const isL = (t) => t === 'long' || t === 'ulong', isI = (t) => isSc(t) && t !== 'float', uns = (t) => t === 'uchar' || t === 'ushort' || t === 'uint' || t === 'ulong' || t === 'size';
  const tk = (t) => (typeof t === 'string' ? t : isV(t) ? t.v + t.n : isS(t) ? 'S_' + t.s : isP(t) ? 'P' + tk(t.p) : isA(t) ? 'A' + t.n + tk(t.arr) : '?');
  const same = (a, b) => tk(a) === tk(b);
  const QUAL = /^(const|volatile|restrict|__restrict|inline|static|extern|register|__inline|__inline__|__kernel|kernel|__unused)$/;
  const SPACE = { __global: 'global', global: 'global', __local: 'local', local: 'local', __constant: 'constant', constant: 'constant', __private: 'private', private: 'private' };
  const WORD = new Set(['void', 'bool', 'char', 'uchar', 'short', 'ushort', 'int', 'uint', 'long', 'ulong', 'float', 'double', 'half', 'size_t', 'ptrdiff_t', 'intptr_t', 'uintptr_t', 'unsigned', 'signed']);
  const VEC = /^(char|uchar|short|ushort|int|uint|long|ulong|float|double|half|bool)(2|3|4|8|16)$/;

  // ---------------------------------------------------------------- syntax tree
  class Parser {
    constructor(toks) { this.T = toks; this.i = 0; this.structs = new Map(); this.typedefs = new Map(); this.enums = new Map(); this.funcs = new Map(); this.globals = new Map(); this.bad = new Map(); this.anon = 0; this.shadow = [new Set()]; }
    get x() { return this.T[this.i]; }
    is(v, k) { const x = this.T[this.i + (k || 0)]; return !!x && x.v === v && x.t !== 'str' && x.t !== 'chr'; }
    eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
    need(v) { if (!this.eat(v)) { no('expected ' + v + ', found ' + (this.x ? this.x.v : 'the end'), this.x); } }
    name() { const x = this.x; if (!x || x.t !== 'id') { no('a name is expected', x); } this.i++; return x.v; }
    attrs(into) {
      while (this.is('__attribute__')) {
        this.i++; this.need('('); let d = 1; const at = this.i; while (d && this.x) { if (this.is('(')) { d++; } if (this.is(')')) { d--; } this.i++; }
        const s = this.T.slice(at, this.i - 1).map((y) => y.v).join(' '); let m = /reqd_work_group_size \( (\d+) , (\d+) , (\d+)/.exec(s); if (m && into) { into.reqd = [+m[1], +m[2], +m[3]]; } if (/\bpacked\b/.test(s) && into) { into.packed = true; } m = /\baligned \( (\d+)/.exec(s); if (m && into) { into.aligned = +m[1]; }
      }
    }
    isType(k) { const x = this.T[this.i + (k || 0)]; if (!x || x.t !== 'id') { return false; } const v = x.v; if (this.shadow.some((s) => s.has(v))) { return false; } return WORD.has(v) || VEC.test(v) || QUAL.test(v) || SPACE[v] !== undefined || v === 'struct' || v === 'union' || v === 'enum' || this.typedefs.has(v) || /^(image\d|sampler_t|event_t|__read_only|read_only|__write_only|write_only|pipe)/.test(v); }
    base(q) {                     // declaration specifiers -> type; q gets {as, kernel, const, attributes}
      let b = null, sg = null;
      for (;;) {
        const x = this.x; if (!x || x.t !== 'id') { break; } const v = x.v;
        if (v === '__attribute__') { this.attrs(q); continue; }
        if (SPACE[v] !== undefined) { q.as = SPACE[v]; this.i++; continue; }
        if (QUAL.test(v)) { if (/kernel/.test(v)) { q.kernel = true; } if (v === 'const') { q.konst = true; } this.i++; continue; }
        if (v === 'unsigned' || v === 'signed') { sg = v; this.i++; continue; }
        if (b && !(b === 'long' && (v === 'long' || v === 'int')) && !(b === 'short' && v === 'int')) { break; }
        if (/^(image\d|sampler_t|event_t|pipe|__read_only|read_only|__write_only|write_only)/.test(v)) { no(v + ' has no GPU way yet', x); }
        const m = VEC.exec(v);
        if (m) { if (/double|half/.test(m[1])) { no('the type ' + v, x); } if (+m[2] > 4) { no('vectors of more than 4', x); } if (/long/.test(m[1])) { no('vectors of 64-bit numbers', x); } b = { v: m[1], n: +m[2] }; this.i++; continue; }
        if (WORD.has(v)) { if (v === 'double' || v === 'half') { no('the type ' + v, x); } this.i++; if (!(b && v === 'int') && !(b === 'long')) { b = { size_t: 'size', uintptr_t: 'size', ptrdiff_t: 'int', intptr_t: 'int', bool: 'int' }[v] || v; } continue; }
        if (v === 'struct' || v === 'union') { this.i++; b = this.struct(v === 'union'); continue; }
        if (v === 'enum') { this.i++; if (!this.is('{')) { this.name(); } if (this.eat('{')) { let n = 0; while (!this.is('}')) { const k = this.name(); if (this.eat('=')) { n = this.constant(this.cond()); } this.enums.set(k, n++); if (!this.eat(',')) { break; } } this.need('}'); } b = 'int'; continue; }
        if (this.bad.has(v)) { no('the type ' + v + ' (' + this.bad.get(v) + ')', x); }
        if (this.typedefs.has(v) && !sg) { const d = this.typedefs.get(v); b = d.t; if (d.as && !q.as) { q.as = d.as; } this.i++; continue; }
        break;
      }
      if (!b) { if (!sg) { no('a type is expected', this.x); } b = 'int'; }
      if (sg === 'unsigned') { b = { char: 'uchar', short: 'ushort', int: 'uint', long: 'ulong' }[b] || no('unsigned ' + tk(b), this.x); }
      return b;
    }
    struct(union) {
      const q = {}; this.attrs(q); let tag = this.x && this.x.t === 'id' ? this.name() : 'anon' + (++this.anon); this.attrs(q);
      if (union) { no('union', this.x); }
      if (this.eat('{')) {
        const m = [];
        while (!this.eat('}')) { const p = {}, b = this.base(p); do { const d = this.declarator(b, p); if (isP(d.t)) { no('a pointer in a struct', this.x); } let t = d.t; if (t === 'size') { t = 'ulong'; } this.attrs(q); m.push({ name: d.name, t }); } while (this.eat(',')); this.need(';'); }
        this.attrs(q); this.structs.set(tag, { m, packed: q.packed, aligned: q.aligned }); this.layout(tag);
      } else if (!this.structs.has(tag)) { no('struct ' + tag + ' is not defined', this.x); }
      return { s: tag };
    }
    size(t) { if (typeof t === 'string') { return SZ[t] || no('the size of ' + t); } if (isV(t)) { return SZ[t.v] * (t.n === 3 ? 4 : t.n); } if (isA(t)) { return t.n * this.size(t.arr); } if (isP(t)) { return 8; } return this.structs.get(t.s).size; }
    align(t) { return isA(t) ? this.align(t.arr) : isS(t) ? this.structs.get(t.s).align : this.size(t); }
    layout(tag) { const s = this.structs.get(tag); let o = 0, a = 1; s.m.forEach((f) => { const n = s.packed ? 1 : this.align(f.t); o = Math.ceil(o / n) * n; if (s.packed && o % Math.min(4, this.align(f.t))) { no('a packed struct whose members are not aligned'); } f.off = o; o += this.size(f.t); a = Math.max(a, n); }); if (s.aligned) { a = Math.max(a, s.aligned); } s.align = a; s.size = Math.ceil(o / a) * a; }
    declarator(b, q) {
      let t = b;
      while (this.eat('*')) { if (isP(t)) { no('a pointer to a pointer', this.x); } t = { p: t === 'size' ? 'ulong' : t, as: q.as || 'private' }; while (this.x && this.x.t === 'id' && (QUAL.test(this.x.v))) { this.i++; } }
      if (this.is('(')) { no('a pointer to a function', this.x); }
      const name = this.x && this.x.t === 'id' ? this.name() : ''; const dims = [];
      while (this.eat('[')) { dims.push(this.is(']') ? 0 : this.constant(this.cond())); this.need(']'); }
      for (const n of dims.reverse()) { t = { arr: t, n }; }
      return { name, t };
    }
    constant(e) {
      const f = (x) => {
        switch (x.k) {
          case 'num': if (isL(x.t) || x.t === 'float') { return Number(x.v); } return x.v;
          case 'id': if (this.enums.has(x.n)) { return this.enums.get(x.n); } break;
          case 'un': { const a = f(x.a); return x.op === '-' ? -a : x.op === '~' ? ~a : x.op === '!' ? +!a : a; }
          case 'cast': return Math.trunc(f(x.a));
          case 'sizeof': return this.size(x.t);
          case 'cond': return f(x.c) ? f(x.a) : f(x.b);
          case 'bin': { const a = f(x.a), b = f(x.b); switch (x.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return Math.trunc(a / b); case '%': return a % b; case '<<': return a << b; case '>>': return a >> b; case '&': return a & b; case '|': return a | b; case '^': return a ^ b; case '<': return +(a < b); case '>': return +(a > b); case '==': return +(a === b); } }
        }
        return no('a constant is expected', x);
      };
      return f(e);
    }
    program() {
      while (this.x) {
        if (this.eat(';')) { continue; }
        if (this.is('#')) { no('preprocessor line', this.x); }
        const at = this.i, was = this.x; let name = null;
        try { name = this.top(); } catch (e) {
          if (!(e instanceof Unsup)) { throw e; }
          // remembered under its name; it matters only when a kernel uses it
          this.i = at; let d = 0, n = null;
          for (; this.x; this.i++) { if (!d && this.x.t === 'id' && (this.is('(', 1) || this.is(';', 1) || this.is('[', 1) || this.is('=', 1)) && (!n || this.is(';', 1))) { n = n && !this.is(';', 1) ? n : this.x.v; } if (this.is('{') || this.is('(')) { d++; } if (this.is('}') || this.is(')')) { d--; if (!d && this.is('}') && !this.is(';', 1) && !(this.T[this.i + 1] || {}).v?.match(/^\w+$/)) { this.i++; break; } if (!d && this.is('}') && was.v !== 'typedef' && !this.is(';', 1)) { this.i++; break; } } if (!d && this.is(';')) { this.i++; break; } }
          if (n) { this.bad.set(n, e.message); this.funcs.delete(n); }
        }
      }
      return this;
    }
    top() {
      if (this.eat('typedef')) { const q = {}, b = this.base(q); do { const d = this.declarator(b, q); this.attrs(q); this.typedefs.set(d.name, { t: d.t, as: isP(d.t) ? undefined : q.as }); } while (this.eat(',')); this.need(';'); return; }
      const q = {}, b = this.base(q); if (this.eat(';')) { return; }
      for (;;) {
        const line = this.x && this.x.line, d = this.declarator(b, q);
        if (this.eat('(')) {
          const f = { name: d.name, ret: d.t, kernel: q.kernel, reqd: q.reqd, params: [], body: null, line }; this.shadow.push(new Set());
          if (this.is('void') && this.is(')', 1)) { this.i++; }
          while (!this.is(')')) { const p = {}, pb = this.base(p), pd = this.declarator(pb, p); this.attrs(p); let t = pd.t; if (isA(t)) { t = { p: t.arr, as: p.as || 'private' }; } f.params.push({ name: pd.name || '_' + f.params.length, t }); this.shadow[this.shadow.length - 1].add(pd.name); if (!this.eat(',')) { break; } }
          this.need(')'); this.attrs(f);
          if (this.eat(';')) { this.shadow.pop(); if (!this.funcs.has(f.name)) { this.funcs.set(f.name, f); } return; }
          try { f.body = this.block(); } finally { this.shadow.length = 1; } this.funcs.set(f.name, f); return;
        }
        this.attrs(q); const g = { name: d.name, t: d.t, init: this.eat('=') ? this.init() : null }; if (isA(g.t) && !g.t.n && g.init && g.init.k === 'list') { g.t = { arr: g.t.arr, n: g.init.a.length }; } this.globals.set(d.name, g);
        if (!this.eat(',')) { break; }
      }
      this.need(';');
    }
    // statements
    block() { this.need('{'); this.shadow.push(new Set()); const s = []; while (!this.eat('}')) { if (!this.x) { no('} is missing'); } s.push(this.stmt()); } this.shadow.pop(); return { k: 'block', s }; }
    stmt() {
      const x = this.x, line = x && x.line;
      if (this.is('{')) { return this.block(); }
      if (this.eat(';')) { return { k: 'block', s: [] }; }
      if (x.t === 'id') {
        switch (x.v) {
          case 'if': { this.i++; this.need('('); const c = this.expr(); this.need(')'); const a = this.stmt(); return { k: 'if', c, a, b: this.eat('else') ? this.stmt() : null, line }; }
          case 'while': { this.i++; this.need('('); const c = this.expr(); this.need(')'); return { k: 'for', c, body: this.stmt(), line }; }
          case 'do': { this.i++; const body = this.stmt(); if (!this.eat('while')) { no('while is missing', this.x); } this.need('('); const c = this.expr(); this.need(')'); this.need(';'); return { k: 'do', c, body, line }; }
          case 'for': { this.i++; this.need('('); this.shadow.push(new Set()); let init = null, c = null, step = null; if (!this.eat(';')) { if (this.isType()) { init = this.decl(); } else { init = { k: 'expr', e: this.expr() }; this.need(';'); } } if (!this.is(';')) { c = this.expr(); } this.need(';'); if (!this.is(')')) { step = this.expr(); } this.need(')'); const body = this.stmt(); this.shadow.pop(); return { k: 'for', init, c, step, body, line }; }
          case 'switch': {
            this.i++; this.need('('); const c = this.expr(); this.need(')'); this.need('{'); this.shadow.push(new Set()); const cases = []; let cur = null;
            while (!this.eat('}')) { if (this.is('case') || (this.is('default') && this.is(':', 1))) { const v = this.eat('default') ? null : (this.i++, this.constant(this.cond())); this.need(':'); if (cur && !cur.s.length) { cur.v.push(v); } else { cases.push(cur = { v: [v], s: [] }); } } else { if (!cur) { no('a statement before the first case', this.x); } cur.s.push(this.stmt()); } }
            this.shadow.pop(); return { k: 'switch', c, cases, line };
          }
          case 'break': this.i++; this.need(';'); return { k: 'break' };
          case 'continue': this.i++; this.need(';'); return { k: 'continue' };
          case 'return': { this.i++; const e = this.is(';') ? null : this.expr(); this.need(';'); return { k: 'return', e, line }; }
          case 'goto': no('goto', x);
        }
        if (this.is(':', 1) && !this.is('?')) { no('a label', x); }
        if (x.v === 'typedef') { this.top(); return { k: 'block', s: [] }; }
        if (this.isType()) { return this.decl(); }
      }
      const e = this.expr(); this.need(';'); return { k: 'expr', e, line };
    }
    decl() {
      const q = {}, line = this.x.line, b = this.base(q), v = []; if (this.eat(';')) { return { k: 'block', s: [] }; }
      do { const d = this.declarator(b, q); this.attrs(q); this.shadow[this.shadow.length - 1].add(d.name); let init = null; if (this.eat('=')) { init = this.init(); } if (isA(d.t) && !d.t.n && init && init.k === 'list') { d.t = { arr: d.t.arr, n: init.a.length }; } v.push({ name: d.name, t: d.t, init }); } while (this.eat(','));
      this.need(';'); return { k: 'decl', v, as: q.as, line };
    }
    init() { if (this.is('{')) { const line = this.x.line; this.i++; const a = []; while (!this.is('}')) { if (this.is('.') || this.is('[')) { no('a designated initializer', this.x); } a.push(this.init()); if (!this.eat(',')) { break; } } this.need('}'); return { k: 'list', a, line }; } return this.asg(); }
    // expressions
    expr() { let a = this.asg(); while (this.is(',')) { const line = this.x.line; this.i++; a = { k: 'comma', a, b: this.asg(), line }; } return a; }
    asg() { const a = this.cond(), x = this.x; if (x && x.t === 'p' && /^(=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<=|>>=)$/.test(x.v)) { this.i++; return { k: 'asg', op: x.v.slice(0, -1), a, b: this.asg(), line: x.line }; } return a; }
    cond() { const c = this.bin(0); if (this.is('?')) { const line = this.x.line; this.i++; const a = this.expr(); this.need(':'); return { k: 'cond', c, a, b: this.cond(), line }; } return c; }
    bin(l) {
      const L = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']]; if (l === L.length) { return this.unary(); }
      let a = this.bin(l + 1); while (this.x && this.x.t === 'p' && L[l].includes(this.x.v)) { const x = this.x; this.i++; a = { k: 'bin', op: x.v, a, b: this.bin(l + 1), line: x.line }; } return a;
    }
    type() { const q = {}, b = this.base(q); let t = b; while (this.eat('*')) { if (isP(t)) { no('a pointer to a pointer', this.x); } t = { p: t === 'size' ? 'ulong' : t, as: q.as }; while (this.x && this.x.t === 'id' && QUAL.test(this.x.v)) { this.i++; } } return t; }
    unary() {
      const x = this.x; if (!x) { no('an expression is missing'); } const line = x.line;
      if (x.t === 'p') {
        if (x.v === '++' || x.v === '--') { this.i++; return { k: 'inc', op: x.v[0], pre: true, a: this.unary(), line }; }
        if ('+-!~*&'.includes(x.v) && x.v.length === 1) { this.i++; return { k: 'un', op: x.v, a: this.unary(), line }; }
        if (x.v === '(' && this.isType(1)) {
          this.i++; const t = this.type(); this.need(')');
          if (isV(t) && this.is('(')) { this.i++; const a = [this.asg()]; while (this.eat(',')) { a.push(this.asg()); } this.need(')'); return this.post({ k: a.length > 1 ? 'vec' : 'cast', t, a: a.length > 1 ? a : a[0], line }); }
          if (this.is('{')) { const l = this.init(); return this.post(isV(t) ? { k: 'vec', t, a: l.a, line } : { k: 'lit', t, a: l, line }); }
          return { k: 'cast', t, a: this.unary(), line };
        }
      }
      if (x.v === 'sizeof' && x.t === 'id') { this.i++; if (this.is('(') && this.isType(1)) { this.i++; const t = this.type(); this.need(')'); return { k: 'sizeof', t, line }; } return { k: 'sizeof', e: this.unary(), line }; }
      return this.post(this.primary());
    }
    primary() {
      const x = this.x; this.i++; const line = x.line;
      if (x.t === 'num') {
        const m = /^(0[xX][0-9a-fA-F]+|[0-9]+)([uUlL]*)$/.exec(x.v);
        if (m) { const b = /^0[0-7]+$/.test(m[1]) ? BigInt('0o' + m[1].slice(1)) : BigInt(m[1]), u = /u/i.test(m[2]), l = /l/i.test(m[2]), hex = /^0/.test(m[1]); const t = l ? (u ? 'ulong' : 'long') : u ? (b > 0xffffffffn ? 'ulong' : 'uint') : b <= 0x7fffffffn ? 'int' : hex && b <= 0xffffffffn ? 'uint' : 'long'; return { k: 'num', v: isL(t) ? b : Number(b), t, line }; }
        const h = /^0x/i.test(x.v); return h ? no('a hexadecimal float', x) : { k: 'num', v: Math.fround(Number(x.v.replace(/[fFlL]$/, ''))), t: 'float', line };
      }
      if (x.t === 'chr') { const s = x.v.replace(/^\\n$/, '\n').replace(/^\\t$/, '\t').replace(/^\\0$/, '\0').replace(/^\\(.)$/, '$1'); return { k: 'num', v: s.charCodeAt(0), t: 'int', line }; }
      if (x.v === '(' && x.t === 'p') { const e = this.expr(); this.need(')'); return e; }
      if (x.t === 'id') { if (this.is('(')) { this.i++; const a = []; while (!this.is(')')) { a.push(this.asg()); if (!this.eat(',')) { break; } } this.need(')'); return { k: 'call', n: x.v, a, line }; } return { k: 'id', n: x.v, line }; }
      return no('unexpected ' + x.v, x);
    }
    post(e) {
      for (;;) {
        const line = this.x && this.x.line;
        if (this.eat('[')) { const b = this.expr(); this.need(']'); e = { k: 'idx', a: e, b, line }; } else if (this.eat('.')) { e = { k: 'mem', a: e, n: this.member(), line }; } else if (this.eat('->')) { e = { k: 'mem', a: { k: 'un', op: '*', a: e, line }, n: this.name(), line }; } else if (this.is('++') || this.is('--')) { const op = this.x.v[0]; this.i++; e = { k: 'inc', op, a: e, line }; } else { return e; }
      }
    }
    member() { const x = this.x; this.i++; return x.v; }
  }

  // ---------------------------------------------------------------- WGSL
  const FN1 = { sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, sinh: 1, cosh: 1, tanh: 1, asinh: 1, acosh: 1, atanh: 1, exp: 1, exp2: 1, log: 1, log2: 1, sqrt: 1, ceil: 1, floor: 1, trunc: 1, degrees: 1, radians: 1, sign: 1, fabs: 'abs', rint: 'round', rsqrt: 'inverseSqrt' };
  const X1 = { exp10: 'exp(# * 2.302585093f)', log10: '(log(#) * 0.4342944819f)', log1p: 'log(1.0f + #)', expm1: '(exp(#) - 1.0f)', cbrt: '(sign(#) * pow(abs(#), _3))', sinpi: 'sin(# * 3.14159265f)', cospi: 'cos(# * 3.14159265f)', tanpi: 'tan(# * 3.14159265f)', recip: '(1.0f / #)', round: '(sign(#) * floor(abs(#) + 0.5f))' };
  const HELP = {
    k_inf: 'var<private> k_inf: u32 = 0x7f800000u;', k_nan: 'var<private> k_nan: u32 = 0x7fc00000u;',
    powf: 'fn powf(x: f32, y: f32) -> f32 { if (y == 0.0f) { return 1.0f; } if (x < 0.0f) { let r = pow(-x, y); return select(r, -r, abs(y) % 2.0f == 1.0f); } return pow(x, y); }',
    umulh: 'fn umulh(a: u32, b: u32) -> u32 { let al = a & 0xffffu; let ah = a >> 16u; let bl = b & 0xffffu; let bh = b >> 16u; let l = al * bl; let m = ah * bl + (l >> 16u); let n = al * bh + (m & 0xffffu); return ah * bh + (m >> 16u) + (n >> 16u); }',
    imulh: ['umulh', 'fn imulh(a: i32, b: i32) -> i32 { return i32(umulh(u32(a), u32(b))) - select(0i, b, a < 0i) - select(0i, a, b < 0i); }'],
    ladd: 'fn ladd(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let l = a.x + b.x; return vec2<u32>(l, a.y + b.y + select(0u, 1u, l < a.x)); }',
    lsub: 'fn lsub(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { return vec2<u32>(a.x - b.x, a.y - b.y - select(0u, 1u, a.x < b.x)); }',
    lmul: ['umulh', 'fn lmul(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { return vec2<u32>(a.x * b.x, umulh(a.x, b.x) + a.x * b.y + a.y * b.x); }'],
    lshl: 'fn lshl(a: vec2<u32>, m: u32) -> vec2<u32> { let n = m & 63u; if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(0u, a.x << (n - 32u)); } return vec2<u32>(a.x << n, (a.y << n) | (a.x >> (32u - n))); }',
    lshru: 'fn lshru(a: vec2<u32>, m: u32) -> vec2<u32> { let n = m & 63u; if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(a.y >> (n - 32u), 0u); } return vec2<u32>((a.x >> n) | (a.y << (32u - n)), a.y >> n); }',
    lshrs: 'fn lshrs(a: vec2<u32>, m: u32) -> vec2<u32> { let n = m & 63u; let h = bitcast<i32>(a.y); if (n == 0u) { return a; } if (n >= 32u) { return vec2<u32>(u32(h >> (n - 32u)), u32(h >> 31u)); } return vec2<u32>((a.x >> n) | (a.y << (32u - n)), u32(h >> n)); }',
    lltu: 'fn lltu(a: vec2<u32>, b: vec2<u32>) -> bool { return a.y < b.y || (a.y == b.y && a.x < b.x); }',
    llts: 'fn llts(a: vec2<u32>, b: vec2<u32>) -> bool { return bitcast<i32>(a.y) < bitcast<i32>(b.y) || (a.y == b.y && a.x < b.x); }',
    ldivmod: ['lltu', 'lsub', 'fn ldivmod(a: vec2<u32>, b: vec2<u32>) -> vec4<u32> { var q = vec2<u32>(0u); var r = vec2<u32>(0u); if (a.y == 0u && b.y == 0u) { return vec4<u32>(a.x / b.x, 0u, a.x % b.x, 0u); } for (var i = 63; i >= 0; i--) { r = vec2<u32>(r.x << 1u, (r.y << 1u) | (r.x >> 31u)); let w = select(a.x, a.y, i >= 32); r.x |= (w >> (u32(i) & 31u)) & 1u; if (!lltu(r, b)) { r = lsub(r, b); if (i >= 32) { q.y |= 1u << (u32(i) - 32u); } else { q.x |= 1u << u32(i); } } } return vec4<u32>(q, r); }'],
    lneg: ['lsub', 'fn lneg(a: vec2<u32>) -> vec2<u32> { return lsub(vec2<u32>(0u), a); }'],
    ldivs: ['ldivmod', 'lneg', 'fn ldivs(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let x = (a.y >> 31u) == 1u; let y = (b.y >> 31u) == 1u; let q = ldivmod(select(a, lneg(a), x), select(b, lneg(b), y)).xy; return select(q, lneg(q), x != y); }'],
    lmods: ['ldivmod', 'lneg', 'fn lmods(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> { let x = (a.y >> 31u) == 1u; let r = ldivmod(select(a, lneg(a), x), select(b, lneg(b), (b.y >> 31u) == 1u)).zw; return select(r, lneg(r), x); }'],
    l2fu: ['lshl', 'fn l2fu(a: vec2<u32>) -> f32 { if (a.y == 0u && a.x < 0x1000000u) { return f32(a.x); } let n = select(countLeadingZeros(a.y), 32u + countLeadingZeros(a.x), a.y == 0u); let t = lshl(a, n); let m = t.y >> 8u; let r = (t.y & 255u) * 2u + select(0u, 1u, t.x != 0u); return ldexp(f32(m + select(0u, 1u, r > 256u || (r == 256u && (m & 1u) == 1u))), 40 - i32(n)); }'],
    l2fs: ['l2fu', 'lneg', 'fn l2fs(a: vec2<u32>) -> f32 { if ((a.y >> 31u) == 1u) { return -l2fu(lneg(a)); } return l2fu(a); }'],
    f2l: ['lneg', 'fn f2l(x: f32) -> vec2<u32> { let t = trunc(abs(x)); let h = floor(t / 4294967296.0f); let r = vec2<u32>(u32(t - h * 4294967296.0f), u32(h)); return select(r, lneg(r), x < 0.0f); }']
  };
  const ARITH = { '+': 'ladd', '-': 'lsub', '*': 'lmul' };

  class Gen {
    constructor(P, name, v, info) { this.P = P; this.k = name; this.v = v; this.info = info; this.roots = new Map(); this.top = []; this.help = new Set(); this.fns = new Map(); this.ld = new Map(); this.n = 0; this.out = []; this.sc = []; this.structs = new Map(); this.meta = { exact: false, barrier: false }; this.stack = []; this.consts = new Map(); }
    use(h) { if (!this.help.has(h)) { const x = HELP[h]; if (Array.isArray(x)) { x.slice(0, -1).forEach((y) => this.use(y)); } this.help.add(h); } return h; }
    tmp(p) { return (p || 't') + (++this.n); }
    emit(s) { this.out.push(s); }
    size(t) { return this.P.size(t); }
    cost(n) { this.tree.ops += n || 1; }
    ty(t) {
      if (typeof t === 'string') { return REP[t] || no('a value of type ' + t); } if (isV(t)) { return 'vec' + t.n + '<' + REP[t.v] + '>'; } if (isA(t)) { return 'array<' + this.ty(t.arr) + ', ' + t.n + '>'; }
      if (isS(t)) { if (!this.structs.has(t.s)) { this.structs.set(t.s, null); const s = this.P.structs.get(t.s); const b = 'struct S_' + t.s + ' { ' + s.m.map((m) => 'm_' + m.name + ': ' + this.ty(m.t)).join(', ') + ' }'; this.structs.delete(t.s); this.structs.set(t.s, b); } return 'S_' + t.s; }
      return no('a pointer as a value');
    }
    zero(t) { return this.ty(t) + '()'; }
    // ---- constants
    lit(v, t) {
      if (isL(t)) { const b = BigInt.asUintN(64, BigInt(v)); return { c: 'vec2<u32>(' + (b & 0xffffffffn) + 'u, ' + (b >> 32n) + 'u)', t, pure: true, big: b }; }
      if (t === 'float') {
        v = Math.fround(v); if (!Number.isFinite(v)) { const h = Number.isNaN(v) ? this.use('k_nan') : this.use('k_inf'); return { c: (v < 0 ? '(-' : '(') + 'bitcast<f32>(' + h + '))', t, pure: true }; }
        let s = String(Math.abs(v)); if (!/[.e]/.test(s)) { s += '.0'; } s += 'f'; return { c: v < 0 || Object.is(v, -0) ? '(-' + s + ')' : s, t, cv: v, pure: true };
      }
      if (t === 'char' || t === 'short' || t === 'int') { v = t === 'int' ? v | 0 : t === 'char' ? v << 24 >> 24 : v << 16 >> 16; return { c: v === -2147483648 ? '(-2147483647i - 1i)' : v < 0 ? '(' + v + 'i)' : v + 'i', t, cv: v, pure: true }; }
      if (t === 'bool') { return { c: v ? 'true' : 'false', t, cv: +!!v, pure: true }; }
      v = t === 'uchar' ? v & 255 : t === 'ushort' ? v & 65535 : v >>> 0; return { c: v + 'u', t, cv: v, pure: true };
    }
    // ---- conversions
    wrap(c, t, n) {                // a 32-bit value -> what t keeps of it
      const V = (x) => (n ? 'vec' + n + '<u32>(' + x + ')' : x);
      if (t === 'char') { return 'extractBits(' + c + ', 0u, 8u)'; } if (t === 'short') { return 'extractBits(' + c + ', 0u, 16u)'; } if (t === 'uchar') { return '(' + c + ' & ' + V('255u') + ')'; } if (t === 'ushort') { return '(' + c + ' & ' + V('65535u') + ')'; } return c;
    }
    conv(x, t, ex) {
      if (x.t === 'void') { no('a value is expected, not void'); }
      if (same(x.t, t)) { return x; }
      if (isP(t) || isP(x.t) || isS(t) || isS(x.t) || isA(x.t) || isA(t)) { no('a conversion from ' + tk(x.t) + ' to ' + tk(t)); }
      if (isV(t)) {
        if (isSc(x.t)) { const s = this.conv(x, t.v); return { c: this.ty(t) + '(' + s.c + ')', t, pure: s.pure }; }
        if (x.t.n !== t.n || (!ex && x.t.v !== t.v)) { no('a conversion from ' + tk(x.t) + ' to ' + tk(t)); }
        const a = REP[x.t.v], b = REP[t.v]; let c = a === b ? x.c : this.ty(t) + '(' + x.c + ')'; if (SZ[t.v] < 4 && !(SZ[x.t.v] < SZ[t.v] && uns(x.t.v)) && !(SZ[x.t.v] <= SZ[t.v] && uns(x.t.v) === uns(t.v) && a !== 'f32')) { c = this.wrap(c, t.v, t.n); } return { c, t };
      }
      if (isV(x.t)) { no('a vector as a single number'); }
      const f = x.t;
      if (t === 'bool') { if (x.cv !== undefined) { return this.lit(x.cv !== 0, 'bool'); } if (x.big !== undefined) { return this.lit(x.big !== 0n, 'bool'); } return { c: f === 'float' ? '(' + x.c + ' != 0.0f)' : isL(f) ? 'any(' + x.c + ' != vec2<u32>(0u))' : '(' + x.c + ' != ' + (REP[f] === 'i32' ? '0i' : '0u') + ')', t }; }
      if (x.cv !== undefined && !isL(t)) { return this.lit(t === 'float' ? x.cv : Math.trunc(x.cv), t); }
      if (x.cv !== undefined && isL(t)) { return this.lit(f === 'size' ? x.cv | 0 : Math.trunc(x.cv), t); }
      if (x.big !== undefined) { if (isL(t)) { return { c: x.c, t, pure: true, big: x.big }; } const s = f === 'long' ? BigInt.asIntN(64, x.big) : x.big; return this.lit(t === 'float' ? Number(s) : Number(BigInt.asUintN(32, s)), t); }
      if (f === 'bool') { if (isL(t)) { return { c: 'vec2<u32>(select(0u, 1u, ' + x.c + '), 0u)', t }; } return { c: t === 'float' ? 'select(0.0f, 1.0f, ' + x.c + ')' : REP[t] === 'i32' ? 'select(0i, 1i, ' + x.c + ')' : 'select(0u, 1u, ' + x.c + ')', t }; }
      if (isL(t)) {
        if (isL(f)) { return { c: x.c, t, pure: x.pure }; } if (f === 'float') { return { c: this.use('f2l') + '(' + x.c + ')', t }; }
        const y = this.keep(x); return { c: uns(f) && f !== 'size' ? 'vec2<u32>(' + y.c + ', 0u)' : 'vec2<u32>(u32(' + y.c + '), u32(i32(' + y.c + ') >> 31u))', t };
      }
      if (isL(f)) { if (t === 'float') { return { c: this.use(f === 'long' ? 'l2fs' : 'l2fu') + '(' + x.c + ')', t }; } return this.conv({ c: '(' + x.c + ').x', t: 'uint' }, t); }
      const a = REP[f], b = REP[t]; let c = a === b ? x.c : b + '(' + x.c + ')';
      if (SZ[t] < 4 && !(a !== 'f32' && (SZ[f] < SZ[t] ? uns(f) || !uns(t) : SZ[f] === SZ[t] && uns(f) === uns(t)))) { c = this.wrap(c, t); }
      return { c, t, pure: x.pure };
    }
    keep(x) { if (x.pure || /^[a-zA-Z_]\w*$/.test(x.c) && /^[to]\d+$/.test(x.c)) { return x; } const n = this.tmp(); this.emit('let ' + n + ' = ' + x.c + ';'); return Object.assign({}, x, { c: n, pure: true, lv: undefined }); }
    // evaluates in order; what comes later may not change what was computed before
    seq(fs) {
      const r = [], at = [];
      fs.forEach((f) => { const n = this.out.length, x = f(); if (this.out.length > n) { let ins = 0; r.forEach((y, i) => { if (y && y.c !== undefined && !y.pure && !(y.lv && y.keepLv)) { const t = this.tmp(); this.out.splice(at[i] + ins, 0, 'let ' + t + ' = ' + y.c + ';'); for (let j = i + 1; j < at.length; j++) { at[j]++; } y.c = t; y.pure = true; } }); } r.push(x); at.push(this.out.length); });
      return r;
    }
    sub(f) { const o = this.out; this.out = []; let r; try { r = f(); } finally { const s = this.out; this.out = o; r = { r, s }; } return r; }
    rv(x) { if (x.lv && x.c === undefined) { x = this.load(x); } if (isA(x.t)) { return this.decay(x); } return x; }
    val(e) { return this.rv(this.ex(e)); }
    bool(e) { return this.conv(this.val(e), 'bool'); }
    common(a, b) { const p = (t) => (t === 'bool' || (SZ[t] < 4) ? 'int' : t); a = p(a); b = p(b); if (a === 'float' || b === 'float') { return 'float'; } if (a === b) { return a; } if (a === 'ulong' || b === 'ulong') { return 'ulong'; } if (a === 'long' || b === 'long') { return 'long'; } if (a === 'size' || b === 'size') { return 'size'; } return a === 'uint' || b === 'uint' ? 'uint' : 'int'; }

    // ---- memory
    root(key, o) { let r = this.roots.get(key); if (!r) { const i = this.info.get(key) || this.info.set(key, { raw: false, atomic: false }).get(key); r = Object.assign({ key, id: this.roots.size, i, read: false, written: false }, o); this.roots.set(key, r); if (r.sp === 'storage' && !(isSc(r.elem) ? SZ[r.elem] === 4 && r.elem !== 'bool' : isV(r.elem) && SZ[r.elem.v] === 4)) { this.mark(r, 'raw'); } } return r; }
    mark(r, w) { if (!r.i[w]) { if (r.sp === 'private') { no(w === 'raw' ? 'a pointer to private memory of another type' : 'an atomic operation on private memory'); } r.i[w] = true; this.again = true; } if (w === 'atomic' && !r.i.raw && r.elem !== 'int' && r.elem !== 'uint') { this.mark(r, 'raw'); } }
    scale(r, t) { if (t === 'void') { return r.i.raw ? 1 : no('arithmetic with a pointer to void'); } if (!same(r.elem, t) && !r.i.raw) { this.mark(r, 'raw'); } return r.i.raw ? this.size(t) : 1; }
    addr(off, x, k) {              // off + x * k, as u32
      let i = this.conv(x, 'size'); if (i.cv !== undefined) { const v = Math.imul(i.cv, k) >>> 0; if (!v) { return { c: off.c, pure: off.pure }; } if (off.c === '0u') { return { c: v + 'u', pure: true }; } return { c: '(' + off.c + ' + ' + v + 'u)' }; }
      const m = k === 1 ? i.c : '(' + i.c + ' * ' + k + 'u)'; return off.c === '0u' ? { c: m, pure: i.pure && k === 1 } : { c: '(' + off.c + ' + ' + m + ')' };
    }
    place(r, off) { return r.single ? r.place : r.place + '[' + off + ']'; }
    word(r) { return (i) => (r.i.atomic ? 'atomicLoad(&' + r.place + '[' + i + '])' : r.uniform ? 'U.w[(' + i + ') >> 2u][(' + i + ') & 3u]' : r.place + '[' + i + ']'); }
    rawLoad(r, t, o) {             // code for reading a t at byte offset o
      const W = this.word(r), at = (k) => (/^\d+u$/.test(o) ? (parseInt(o, 10) + k) : k ? o + ' + ' + k + 'u' : o), w = (k) => { const a = at(k); return W(typeof a === 'number' ? (a >>> 2) + 'u' : '(' + a + ') >> 2u'); };
      const one = (s, k) => { if (SZ[s] === 4) { return REP[s] === 'u32' ? w(k) : 'bitcast<' + REP[s] + '>(' + w(k) + ')'; } const a = at(k), sh = typeof a === 'number' ? ((a & 3) * 8) + 'u' : '(((' + a + ') & 3u) * 8u)', bits = SZ[s] * 8; return uns(s) ? 'extractBits(' + w(k) + ', ' + sh + ', ' + bits + 'u)' : 'extractBits(bitcast<i32>(' + w(k) + '), ' + sh + ', ' + bits + 'u)'; };
      if (isL(t)) { return 'vec2<u32>(' + w(0) + ', ' + w(4) + ')'; } if (isSc(t)) { return one(t, 0); }
      if (isV(t)) { return this.ty(t) + '(' + Array.from({ length: t.n }, (_, i) => one(t.v, i * SZ[t.v])).join(', ') + ')'; }
      if (isA(t)) { const n = this.size(t.arr); return this.ty(t) + '(' + Array.from({ length: t.n }, (_, i) => this.rawFn(r, t.arr, 'L') + '(' + o + ' + ' + i * n + 'u)').join(', ') + ')'; }
      return this.ty(t) + '(' + this.P.structs.get(t.s).m.map((m) => this.rawFn(r, m.t, 'L') + '(' + o + ' + ' + m.off + 'u)').join(', ') + ')';
    }
    rawStore(r, t, o, v) {
      const P = (k) => r.place + '[(' + o + ' + ' + k + 'u) >> 2u]', W = (k, x) => (r.i.atomic ? 'atomicStore(&' + P(k) + ', ' + x + ');' : P(k) + ' = ' + x + ';');
      const one = (s, k, x) => { if (SZ[s] === 4) { return W(k, REP[s] === 'u32' ? x : 'bitcast<u32>(' + x + ')'); } this.mark(r, 'atomic'); const m = SZ[s] === 1 ? '255u' : '65535u', sh = '(((' + o + ' + ' + k + 'u) & 3u) * 8u)'; return 'atomicAnd(&' + P(k) + ', ~(' + m + ' << ' + sh + ')); atomicOr(&' + P(k) + ', (u32(' + x + ') & ' + m + ') << ' + sh + ');'; };
      if (isL(t)) { return W(0, v + '.x') + ' ' + W(4, v + '.y'); } if (isSc(t)) { return one(t, 0, v); }
      if (isV(t)) { const n = SZ[t.v]; if (n * t.n === 4) { const m = n === 1 ? '255u' : '65535u'; return W(0, Array.from({ length: t.n }, (_, i) => '((u32(' + v + '.' + 'xyzw'[i] + ') & ' + m + ') << ' + i * n * 8 + 'u)').join(' | ')); } return Array.from({ length: t.n }, (_, i) => one(t.v, i * n, v + '.' + 'xyzw'[i])).join(' '); }
      if (isA(t)) { const n = this.size(t.arr); return Array.from({ length: t.n }, (_, i) => this.rawFn(r, t.arr, 'W') + '(' + o + ' + ' + i * n + 'u, ' + v + '[' + i + ']);').join(' '); }
      return this.P.structs.get(t.s).m.map((m) => this.rawFn(r, m.t, 'W') + '(' + o + ' + ' + m.off + 'u, ' + v + '.m_' + m.name + ');').join(' ');
    }
    rawFn(r, t, w) {
      if (isSc(t) && SZ[t] < 4 && w === 'W') { this.mark(r, 'atomic'); }
      const n = w + r.id + '_' + tk(t); if (!this.ld.has(n)) { this.ld.set(n, ''); this.ld.set(n, w === 'L' ? 'fn ' + n + '(o: u32) -> ' + this.ty(t) + ' { return ' + this.rawLoad(r, t, 'o') + '; }' : 'fn ' + n + '(o: u32, v: ' + this.ty(t) + ') { ' + this.rawStore(r, t, 'o', 'v') + ' }'); } return n;
    }
    memLv(r, off, t) { if (t === 'void') { no('a value of type void'); } return { t, lv: { k: 'mem', r, off } }; }
    load(x) {
      const l = x.lv; if (l.k === 'var') { return { c: l.c, t: x.t, lv: l }; } if (l.k === 'swz') { const b = this.load(l.b); return { c: b.c + '.' + l.s, t: x.t, lv: l }; }
      const r = l.r; r.read = true; if (isA(x.t)) { return x; }
      if (r.i.raw) { return { c: this.rawFn(r, x.t, 'L') + '(' + l.off.c + ')', t: x.t, lv: l }; } if (!same(r.elem, x.t)) { this.mark(r, 'raw'); }
      const p = this.place(r, l.off.c); return { c: r.i.atomic ? 'atomicLoad(&' + p + ')' : p, t: x.t, lv: l };
    }
    fix(x) {                       // an lvalue that is used twice: its index is computed once
      const l = x.lv; if (!l) { no('this cannot be assigned to'); } if (l.k === 'mem') { const o = l.off.pure ? l.off : this.keep({ c: l.off.c, t: 'size' }); return { t: x.t, lv: Object.assign({}, l, { off: { c: o.c, pure: true } }) }; } if (l.k === 'swz') { return { t: x.t, lv: Object.assign({}, l, { b: this.fix(l.b) }) }; }
      return { t: x.t, lv: l };
    }
    store(x, v) {
      const l = x.lv; if (!l) { no('this cannot be assigned to'); } this.cost();
      if (l.k === 'var') { if (l.ro) { no('an assignment to a constant'); } this.emit(l.c + ' = ' + v.c + ';'); return; }
      if (l.k === 'swz') {
        if (l.b.lv.k === 'var' || (l.b.lv.k === 'mem' && !l.b.lv.r.i.raw && !l.b.lv.r.i.atomic)) { let p; if (l.b.lv.k === 'var') { p = l.b.lv.c; } else { const r = l.b.lv.r; r.written = true; r.read = true; if (!same(r.elem, l.b.t)) { this.mark(r, 'raw'); } p = this.place(r, l.b.lv.off.c); } if (l.s.length === 1) { this.emit(p + '.' + l.s + ' = ' + v.c + ';'); } else { const t = this.keep(v); Array.from(l.s).forEach((s, i) => this.emit(p + '.' + s + ' = ' + t.c + '.' + 'xyzw'[i] + ';')); } return; }
        const b = this.fix(l.b), t = this.keep(v); Array.from(l.s).forEach((s, i) => { const m = b.lv, e = b.t.v; this.store(this.memLv(m.r, { c: '(' + m.off.c + ' + ' + 'xyzw'.indexOf(s) * SZ[e] + 'u)' }, e), { c: l.s.length > 1 ? t.c + '.' + 'xyzw'[i] : t.c, t: e }); }); return;
      }
      const r = l.r; r.written = true; if (r.ro) { no('an assignment to constant memory'); }
      if (!r.i.raw && !same(r.elem, x.t)) { this.mark(r, 'raw'); }
      if (r.i.raw) { this.emit(this.rawFn(r, x.t, 'W') + '(' + l.off.c + ', ' + v.c + ');'); return; }
      const p = this.place(r, l.off.c); this.emit(r.i.atomic ? 'atomicStore(&' + p + ', ' + v.c + ');' : p + ' = ' + v.c + ';');
    }
    decay(x) {                     // an array -> a pointer to its first element
      const l = x.lv, e = x.t.arr; if (l.k === 'mem') { const r = l.r; if (!r.i.raw) { if (r.sp === 'storage' || !r.single) { this.mark(r, 'raw'); return { t: { p: e }, c: '0u', root: r, pure: true }; } } return { t: { p: e }, c: l.off.c, root: r, pure: l.off.pure }; }
      return { t: { p: e }, c: '0u', pure: true, root: this.priv(l.c, e, false, x.t.n) };
    }
    priv(place, elem, single, n, global) { return { key: 'p:' + place, sp: 'private', place, elem, single, n, i: { raw: false, atomic: false }, global }; }
    deref(p, off) { if (!isP(p.t)) { no('* needs a pointer'); } const t = p.t.p, r = p.root; if (!r) { no('a pointer without a known origin'); } this.cost(2); const o = off || { c: p.c, pure: p.pure }; if (r.sp === 'private') { if (!same(r.elem, t)) { no('a pointer to private memory of another type'); } return { t, lv: { k: 'var', c: r.single ? r.place : r.place + '[' + o.c + ']', ro: r.ro } }; } return this.memLv(r, o, t); }

    // ---- names
    find(n) { for (let i = this.sc.length - 1; i >= 0; i--) { const x = this.sc[i].get(n); if (x) { return x; } } return null; }
    global(n) {
      const g = this.P.globals.get(n); if (!g) { return null; } if (this.consts.has(n)) { return this.consts.get(n); } if (isP(g.t)) { no('a global pointer'); }
      const o = this.out, c = this.sub(() => (g.init ? this.initial(g.t, g.init) : { c: this.zero(g.t) })); this.out = o; if (c.s.length) { no('the initial value of ' + n); }
      if (isSc(g.t) && c.r.cv !== undefined) { const v = c.r; this.consts.set(n, v); return v; }
      this.top.push('var<private> c_' + n + ': ' + this.ty(g.t) + ' = ' + c.r.c + ';'); const v = { t: g.t, lv: { k: 'var', c: 'c_' + n, global: true } }; this.consts.set(n, v); return v;
    }
    declare(n, x) { this.sc[this.sc.length - 1].set(n, x); return x; }
    initial(t, e) {
      if (e.k !== 'list') { return this.conv(this.val(e), t); }
      if (isSc(t)) { return this.initial(t, e.a[0]); }
      const ts = isA(t) ? Array.from({ length: t.n }, () => t.arr) : isV(t) ? Array.from({ length: t.n }, () => t.v) : this.P.structs.get(t.s).m.map((m) => m.t); if (e.a.length > ts.length) { no('too many initial values', e); }
      let a = e.a; if (isA(t) && !(isSc(t.arr)) && a.length && a[0].k !== 'list' && isA(t.arr)) { no('a flat initializer of a nested array', e); }
      const v = this.seq(ts.map((x, i) => () => (i < a.length ? this.initial(x, a[i]) : { c: this.zero(x), pure: true }))); return { c: this.ty(t) + '(' + v.map((x) => x.c).join(', ') + ')', t };
    }

    // ---- expressions: -> {c, t} a value, {t, lv} a place, {c, t, root} a pointer
    ex(e, unused) {
      this.cost(0.5);
      switch (e.k) {
        case 'num': return this.lit(e.v, e.t);
        case 'id': {
          const x = this.find(e.n); if (x) { return Object.assign({}, x); } if (this.P.enums.has(e.n)) { return this.lit(this.P.enums.get(e.n), 'int'); } const g = this.global(e.n); if (g) { return Object.assign({}, g); }
          const K = { M_PI_F: Math.PI, M_PI: Math.PI, M_PI_2_F: Math.PI / 2, M_PI_2: Math.PI / 2, M_PI_4_F: Math.PI / 4, M_PI_4: Math.PI / 4, M_E_F: Math.E, M_E: Math.E, M_1_PI_F: 1 / Math.PI, M_1_PI: 1 / Math.PI, M_2_PI_F: 2 / Math.PI, M_SQRT2_F: Math.SQRT2, M_SQRT2: Math.SQRT2, M_LN2_F: Math.LN2, M_LN10_F: Math.LN10, M_SQRT1_2_F: Math.SQRT1_2, INFINITY: Infinity, HUGE_VALF: Infinity, NAN: NaN, FLT_MAX: 3.4028234663852886e38, MAXFLOAT: 3.4028234663852886e38, FLT_MIN: 1.1754943508222875e-38, FLT_EPSILON: 1.1920928955078125e-7 };
          const I = { INT_MAX: [2147483647, 'int'], INT_MIN: [-2147483648, 'int'], UINT_MAX: [4294967295, 'uint'], CHAR_BIT: [8, 'int'], UCHAR_MAX: [255, 'int'], CHAR_MAX: [127, 'int'], CHAR_MIN: [-128, 'int'], SHRT_MAX: [32767, 'int'], SHRT_MIN: [-32768, 'int'], USHRT_MAX: [65535, 'int'], LONG_MAX: [0x7fffffffffffffffn, 'long'], LONG_MIN: [-0x8000000000000000n, 'long'], ULONG_MAX: [0xffffffffffffffffn, 'ulong'], NULL: [0, 'int'], true: [1, 'int'], false: [0, 'int'] };
          if (Object.prototype.hasOwnProperty.call(K, e.n)) { return this.lit(K[e.n], 'float'); } if (Object.prototype.hasOwnProperty.call(I, e.n)) { return this.lit(I[e.n][0], I[e.n][1]); }
          return no(this.P.bad.has(e.n) ? e.n + ': ' + this.P.bad.get(e.n) : e.n + ' is not defined', e);
        }
        case 'comma': { this.ex(e.a, true); return this.ex(e.b, unused); }
        case 'sizeof': return this.lit(this.size(e.t || this.sub(() => this.ex(e.e)).r.t), 'size');
        case 'cast': {
          if (e.t === 'void') { this.ex(e.a, true); return { t: 'void', c: '' }; }
          const x = this.val(e.a); if (isP(e.t)) { if (!isP(x.t)) { no('a number as a pointer', e); } return Object.assign({}, x, { t: { p: e.t.p } }); } if (isP(x.t)) { no('a pointer as a number', e); } return isS(e.t) ? x : this.conv(x, e.t, false);
        }
        case 'lit': { const v = this.initial(e.t, e.a); return v; }
        case 'vec': {
          const a = this.seq(e.a.map((y) => () => this.val(y))), n = a.reduce((s, x) => s + (isV(x.t) ? x.t.n : 1), 0); if (n !== e.t.n && !(n === 1)) { no('a ' + tk(e.t) + ' of ' + n + ' elements', e); }
          return { c: this.ty(e.t) + '(' + a.map((x) => this.conv(x, isV(x.t) ? { v: e.t.v, n: x.t.n } : e.t.v, true).c).join(', ') + ')', t: e.t, pure: a.every((x) => x.pure) };
        }
        case 'un': return this.un(e);
        case 'inc': {
          const l = this.ex(e.a); if (l.ptrVar) { const r = l.root, k = this.scale(r, l.t.p), old = e.pre || unused ? null : this.keep({ c: l.c, t: 'size' }); this.emit(l.c + ' = ' + l.c + ' ' + e.op + ' ' + k + 'u;'); return old ? Object.assign({}, l, { c: old.c, pure: true, ptrVar: false }) : l; }
          const p = unused ? (l.lv && l.lv.k === 'var' ? l : this.fix(l)) : this.fix(l), v = this.load(p), old = e.pre || unused ? null : this.keep(v); const nv = this.conv(this.arith(e.op, old || v, this.lit(1, 'int'), e), p.t, true);
          if (unused || !e.pre) { this.store(p, nv); return old || { t: 'void', c: '' }; } const k = this.keep(nv); this.store(p, k); return k;
        }
        case 'asg': return this.assign(e, unused);
        case 'cond': return this.ternary(e);
        case 'bin': return this.binary(e);
        case 'idx': {
          const [a, i] = this.seq([() => { const x = this.ex(e.a); if (isA(x.t) && x.lv.k === 'var') { x.keepLv = true; return x; } return this.rv(x); }, () => this.val(e.b)]); this.cost();
          if (isA(a.t)) { return { t: a.t.arr, lv: { k: 'var', c: a.lv.c + '[' + this.conv(i, 'size').c + ']', ro: a.lv.ro, arr: a, idx: this.conv(i, 'size') } }; }
          if (isV(a.t)) { return { t: a.t.v, c: a.c + '[' + this.conv(i, 'size').c + ']' }; }
          if (!isP(a.t)) { no('[ ] needs a pointer or an array', e); } const k = this.scale(a.root, a.t.p); return this.deref(a, this.addr(a, i, k));
        }
        case 'mem': return this.memberOf(e);
        case 'call': return this.call(e, unused);
      }
      return no('an expression of kind ' + e.k, e);
    }
    memberOf(e) {
      const a = this.ex(e.a);
      if (isS(a.t)) {
        const m = this.P.structs.get(a.t.s).m.find((x) => x.name === e.n); if (!m) { no('no member ' + e.n, e); }
        if (a.lv && a.lv.k === 'mem') { const r = a.lv.r; if (r.i.raw) { return { t: m.t, lv: { k: 'mem', r, off: this.addr(a.lv.off, this.lit(m.off, 'size'), 1) } }; } if (r.sp === 'storage') { this.mark(r, 'raw'); return { t: m.t, lv: a.lv }; } return { t: m.t, lv: { k: 'wgm', c: this.place(r, a.lv.off.c) + '.m_' + e.n, r } , c: undefined, ...this.wg(r, this.place(r, a.lv.off.c) + '.m_' + e.n, m.t) }; }
        if (a.lv && a.lv.k === 'var') { return { t: m.t, lv: { k: 'var', c: a.lv.c + '.m_' + e.n, ro: a.lv.ro } }; } return { t: m.t, c: a.c + '.m_' + e.n };
      }
      if (!isV(a.t)) { no('. needs a struct or a vector', e); }
      const n = a.t.n; let s = e.n;
      if (/^s[0-9a-fA-F]+$/i.test(s) && !/^[xyzw]+$/.test(s)) { s = Array.from(s.slice(1)).map((c) => 'xyzw'[parseInt(c, 16)] || no('element ' + c, e)).join(''); } else if (s === 'lo') { s = n === 2 ? 'x' : 'xy'; } else if (s === 'hi') { s = n === 2 ? 'y' : n === 3 ? 'zz' : 'zw'; } else if (s === 'even') { s = n === 2 ? 'x' : 'xz'; } else if (s === 'odd') { s = n === 2 ? 'y' : n === 3 ? 'yy' : 'yw'; } else if (!/^[xyzw]{1,4}$/.test(s)) { no('elements ' + s, e); }
      if (Array.from(s).some((c) => 'xyzw'.indexOf(c) >= n)) { no('no element ' + s + ' in ' + tk(a.t), e); } const t = s.length === 1 ? a.t.v : { v: a.t.v, n: s.length };
      if (a.lv && a.lv.k === 'mem' && a.lv.r.i.raw && s.length === 1) { return this.memLv(a.lv.r, this.addr(a.lv.off, this.lit('xyzw'.indexOf(s) * SZ[a.t.v], 'size'), 1), t); }
      if (a.lv && a.lv.k === 'mem' && !a.lv.r.i.raw && !a.lv.r.i.atomic && a.c === undefined) { const r = a.lv.r; return { t, lv: { k: 'swz', b: a, s } }; }
      if (a.lv) { return { t, lv: { k: 'swz', b: a, s } }; } return { t, c: a.c + '.' + s };
    }
    wg(r, c, t) { r.read = true; r.written = true; return { t, lv: { k: 'var', c } }; }      // a member of a struct in __local memory
    un(e) {
      if (e.op === '*') { const p = this.val(e.a); if (isP(p.t)) { this.scale(p.root, p.t.p); } return this.deref(p); }
      if (e.op === '&') {
        const x = this.ex(e.a); if (x.root && e.a.k === 'un') { return x; } const l = x.lv; if (!l) { no('& of a value', e); }
        if (l.k === 'mem') { return { t: { p: x.t }, c: l.off.c, pure: l.off.pure, root: l.r }; }
        if (l.k === 'var') { if (l.arr) { return { t: { p: x.t }, c: l.idx.c, pure: l.idx.pure, root: this.priv(l.arr.lv.c, x.t, false, l.arr.t.n, l.arr.lv.global) }; } if (isA(x.t)) { return this.decay(x); } return { t: { p: x.t }, c: '0u', pure: true, root: this.priv(l.c, x.t, true, 0, l.global) }; }
        if (l.k === 'swz' && l.s.length === 1 && l.b.lv.k === 'mem') { const r = l.b.lv.r; this.mark(r, 'raw'); return { t: { p: x.t }, c: this.addr(l.b.lv.off, this.lit('xyzw'.indexOf(l.s) * SZ[x.t], 'size'), 1).c, root: r }; } no('& of this', e);
      }
      const x = this.val(e.a); this.cost();
      if (e.op === '!') { if (isV(x.t)) { return this.vbool('(' + x.c + ' == ' + this.zero(x.t) + ')', x.t); } const b = this.conv(x, 'bool'); return b.cv !== undefined ? this.lit(!b.cv, 'bool') : { c: '!' + b.c, t: 'bool' }; }
      if (isV(x.t)) { if (e.op === '+') { return x; } if (e.op === '~') { return this.small({ c: '(~' + x.c + ')', t: x.t }); } return this.small({ c: REP[x.t.v] === 'u32' ? '(' + this.zero(x.t) + ' - ' + x.c + ')' : '(-' + x.c + ')', t: x.t }); }
      const t = this.common(x.t, 'int'), y = this.conv(x, t); if (e.op === '+') { return y; }
      if (y.cv !== undefined) { return this.lit(e.op === '-' ? -y.cv : ~y.cv, t); } if (isL(t)) { return e.op === '-' ? (y.big !== undefined ? this.lit(-y.big, t) : { c: this.use('lneg') + '(' + y.c + ')', t }) : y.big !== undefined ? this.lit(~y.big, t) : { c: '(~' + y.c + ')', t }; }
      if (e.op === '~') { if (t === 'float') { no('~ of a float', e); } return { c: '(~' + y.c + ')', t }; } return { c: REP[t] === 'u32' ? '(0u - ' + y.c + ')' : '(-' + y.c + ')', t };
    }
    vbool(c, t) { const r = { v: { 1: 'char', 2: 'short' }[SZ[t.v]] || 'int', n: t.n }; return { c: 'select(' + this.zero(r) + ', ' + this.ty(r) + '(-1i), ' + c + ')', t: r }; }
    small(x) { return isV(x.t) && SZ[x.t.v] < 4 ? { c: this.wrap(x.c, x.t.v, x.t.n), t: x.t } : x; }
    arith(op, a, b, e) {
      if (isP(a.t) || isP(b.t)) {
        if (isP(a.t) && isP(b.t)) { const k = this.scale(a.root, a.t.p); if (op !== '-' || a.root.key !== b.root.key) { no('these pointers together', e); } return { c: k === 1 ? 'i32(' + a.c + ' - ' + b.c + ')' : '(i32(' + a.c + ' - ' + b.c + ') / ' + k + 'i)', t: 'int' }; }
        if (isP(b.t)) { if (op !== '+') { no('a number minus a pointer', e); } [a, b] = [b, a]; } if (op !== '+' && op !== '-') { no(op + ' with a pointer', e); }
        const k = this.scale(a.root, a.t.p), n = op === '-' ? this.un2neg(b) : b; return Object.assign({}, a, { ptrVar: false, lv: undefined, pure: false }, this.addr(a, n, k));
      }
      if (isV(a.t) || isV(b.t)) {
        const t = isV(a.t) ? a.t : b.t; a = this.conv(a, t); b = this.conv(b, t); if (op === '%' && t.v === 'float') { no('% of floats', e); }
        if (op === '<<' || op === '>>') { return this.small({ c: '(' + a.c + ' ' + op + ' (vec' + t.n + '<u32>(' + b.c + ') & vec' + t.n + '<u32>(' + (SZ[t.v] * 8 - 1) + 'u)))', t }); } return this.small({ c: '(' + a.c + ' ' + op + ' ' + b.c + ')', t });
      }
      if (op === '<<' || op === '>>') {
        const t = this.common(a.t, 'int'), x = this.conv(a, t); if (t === 'float' || b.t === 'float') { no(op + ' of a float', e); } const s = this.conv(b, 'uint'); if (x.big !== undefined && s.cv !== undefined) { const n = BigInt(s.cv & 63); return this.lit(op === '<<' ? this.num(x) << n : this.num(x) >> n, t); } if (isL(t)) { return { c: this.use(op === '<<' ? 'lshl' : t === 'long' ? 'lshrs' : 'lshru') + '(' + x.c + ', ' + s.c + ')', t }; }
        if (x.cv !== undefined && s.cv !== undefined) { return this.lit(op === '<<' ? x.cv << s.cv : uns(t) ? x.cv >>> s.cv : x.cv >> s.cv, t); } return { c: '(' + x.c + ' ' + op + ' ' + (s.cv !== undefined ? (s.cv & 31) + 'u' : '(' + s.c + ' & 31u)') + ')', t };
      }
      const t = this.common(a.t, b.t), x = this.conv(a, t), y = this.conv(b, t);
      if (t === 'float' && !'+-*/'.includes(op)) { no(op + ' of floats', e); }
      if (x.cv !== undefined && y.cv !== undefined && !((op === '/' || op === '%') && !y.cv)) { const p = x.cv, q = y.cv; return this.lit(op === '+' ? p + q : op === '-' ? p - q : op === '*' ? (t === 'float' ? p * q : Math.imul(p, q)) : op === '/' ? (t === 'float' ? p / q : Math.trunc(p / q)) : op === '%' ? p % q : op === '&' ? p & q : op === '|' ? p | q : p ^ q, t); }
      if (y.cv === 0 && (op === '/' || op === '%')) { const z = this.tmp('v'); this.emit('var ' + z + ' = ' + y.c + ';'); return { c: '(' + x.c + ' ' + op + ' ' + z + ')', t }; }
      if (x.big !== undefined && y.big !== undefined && !((op === '/' || op === '%') && !y.big)) { const p = this.num(x), q = this.num(y); return this.lit(op === '+' ? p + q : op === '-' ? p - q : op === '*' ? p * q : op === '/' ? p / q : op === '%' ? p % q : op === '&' ? p & q : op === '|' ? p | q : p ^ q, t); }
      if (isL(t)) { if (ARITH[op]) { return { c: this.use(ARITH[op]) + '(' + x.c + ', ' + y.c + ')', t }; } if (op === '/') { return t === 'long' ? { c: this.use('ldivs') + '(' + x.c + ', ' + y.c + ')', t } : { c: this.use('ldivmod') + '(' + x.c + ', ' + y.c + ').xy', t }; } if (op === '%') { return t === 'long' ? { c: this.use('lmods') + '(' + x.c + ', ' + y.c + ')', t } : { c: this.use('ldivmod') + '(' + x.c + ', ' + y.c + ').zw', t }; } }
      return { c: '(' + x.c + ' ' + op + ' ' + y.c + ')', t };
    }
    num(x) { return x.t === 'long' ? BigInt.asIntN(64, x.big) : x.big; }
    un2neg(b) { return b.cv !== undefined ? this.lit(-b.cv, 'int') : { c: '(0u - ' + this.conv(b, 'size').c + ')', t: 'size' }; }
    compare(op, a, b, e) {
      if (isP(a.t) || isP(b.t)) { if (!(isP(a.t) && isP(b.t))) { const k = isP(a.t) ? b : a; if (k.cv === 0 && (op === '==' || op === '!=')) { return this.lit(op === '!=', 'bool'); } no('a pointer with a number', e); } if (a.root.key !== b.root.key) { no('pointers into different buffers', e); } return { c: '(' + a.c + ' ' + op + ' ' + b.c + ')', t: 'bool' }; }
      if (isV(a.t) || isV(b.t)) { const t = isV(a.t) ? a.t : b.t; return this.vbool('(' + this.conv(a, t).c + ' ' + op + ' ' + this.conv(b, t).c + ')', t); }
      if (a.t === 'bool' && b.t === 'bool' && (op === '==' || op === '!=')) { return { c: '(' + a.c + ' ' + op + ' ' + b.c + ')', t: 'bool' }; }
      const t = this.common(a.t, b.t), x = this.conv(a, t), y = this.conv(b, t);
      if (x.cv !== undefined && y.cv !== undefined) { const p = x.cv, q = y.cv; return this.lit({ '==': p === q, '!=': p !== q, '<': p < q, '>': p > q, '<=': p <= q, '>=': p >= q }[op], 'bool'); }
      if (x.big !== undefined && y.big !== undefined) { const p = this.num(x), q = this.num(y); return this.lit({ '==': p === q, '!=': p !== q, '<': p < q, '>': p > q, '<=': p <= q, '>=': p >= q }[op], 'bool'); }
      if (isL(t)) { const L = this.use(t === 'long' ? 'llts' : 'lltu'); return { c: op === '==' ? 'all(' + x.c + ' == ' + y.c + ')' : op === '!=' ? 'any(' + x.c + ' != ' + y.c + ')' : op === '<' ? L + '(' + x.c + ', ' + y.c + ')' : op === '>' ? L + '(' + y.c + ', ' + x.c + ')' : op === '<=' ? '!' + L + '(' + y.c + ', ' + x.c + ')' : '!' + L + '(' + x.c + ', ' + y.c + ')', t: 'bool' }; }
      return { c: '(' + x.c + ' ' + op + ' ' + y.c + ')', t: 'bool' };
    }
    binary(e) {
      const op = e.op; this.cost();
      if (op === '&&' || op === '||') {
        const a = this.val(e.a); if (isV(a.t)) { const b = this.val(e.b), t = a.t; return this.vbool('((' + a.c + ' != ' + this.zero(t) + ') ' + op[0] + ' (' + this.conv(b, t).c + ' != ' + this.zero(t) + '))', t); }
        const x = this.conv(a, 'bool'); if (x.cv !== undefined && !!x.cv === (op === '||')) { return this.lit(x.cv, 'bool'); } const b = this.sub(() => this.bool(e.b)); if (x.cv !== undefined) { this.out.push(...b.s); return b.r; }
        if (!b.s.length) { return { c: '(' + x.c + ' ' + op + ' ' + b.r.c + ')', t: 'bool' }; } const t = this.tmp('v'); this.emit('var ' + t + ' = ' + x.c + '; if (' + (op === '||' ? '!' : '') + t + ') {'); this.out.push(...b.s); this.emit(t + ' = ' + b.r.c + '; }'); return { c: t, t: 'bool', pure: true };
      }
      const [a, b] = this.seq([() => this.val(e.a), () => this.val(e.b)]); return /^([=!]=|[<>]=?)$/.test(op) ? this.compare(op, a, b, e) : this.arith(op, a, b, e);
    }
    ternary(e) {
      const c = this.val(e.c); this.cost(); if (isV(c.t)) { const [a, b] = this.seq([() => this.val(e.a), () => this.val(e.b)]), t = isV(a.t) ? a.t : b.t; return { c: 'select(' + this.conv(b, t).c + ', ' + this.conv(a, t).c + ', ' + c.c + ' < ' + this.zero(c.t) + ')', t }; }
      const k = this.conv(c, 'bool'); if (k.cv !== undefined) { const x = this.val(k.cv ? e.a : e.b), y = this.sub(() => this.val(k.cv ? e.b : e.a)).r; return isSc(x.t) && isSc(y.t) && x.t !== y.t ? this.conv(x, this.common(x.t, y.t)) : x; }
      let a = this.sub(() => this.val(e.a)), b = this.sub(() => this.val(e.b)), t;
      if (isP(a.r.t) || isP(b.r.t)) { if (!isP(a.r.t) || !isP(b.r.t) || a.r.root.key !== b.r.root.key || a.s.length || b.s.length) { no('a choice between pointers into different buffers', e); } return Object.assign({}, a.r, { c: 'select(' + b.r.c + ', ' + a.r.c + ', ' + k.c + ')', pure: false, ptrVar: false }); }
      if (a.r.t === 'void') { this.emit('if (' + k.c + ') {'); this.out.push(...a.s); this.emit('} else {'); this.out.push(...b.s); this.emit('}'); return { t: 'void', c: '' }; }
      t = isV(a.r.t) ? a.r.t : isV(b.r.t) ? b.r.t : isS(a.r.t) ? a.r.t : a.r.t === 'bool' && b.r.t === 'bool' ? 'bool' : this.common(a.r.t, b.r.t); const A = this.sub(() => this.conv(a.r, t)), B = this.sub(() => this.conv(b.r, t)); a.s.push(...A.s); b.s.push(...B.s);
      if (!a.s.length && !b.s.length && !isS(t)) { return { c: 'select(' + B.r.c + ', ' + A.r.c + ', ' + k.c + ')', t }; }
      const v = this.tmp('v'); this.emit('var ' + v + ': ' + this.ty(t) + '; if (' + k.c + ') {'); this.out.push(...a.s); this.emit(v + ' = ' + A.r.c + '; } else {'); this.out.push(...b.s); this.emit(v + ' = ' + B.r.c + '; }'); return { c: v, t, pure: true };
    }
    assign(e, unused) {
      const probe = e.a.k === 'id' && this.find(e.a.n);
      if (probe && probe.ptrVar) {
        const d = this.find(e.a.n), v = this.val(e.op ? { k: 'bin', op: e.op, a: e.a, b: e.b, line: e.line } : e.b); if (!isP(v.t)) { no('a number as a pointer', e); }
        if (!d.root) { d.root = v.root; } if (d.root.key !== v.root.key) { no('a pointer that changes its buffer', e); } this.emit(d.c + ' = ' + v.c + ';'); return Object.assign({}, d, { ptrVar: false });
      }
      const [l, v] = this.seq([() => { let x = this.ex(e.a); if (e.op || !unused) { x = this.fix(x); } x.keepLv = true; return x; }, () => this.val(e.b)]); if (isP(l.t)) { no('this pointer', e); }
      if (!l.lv) { no('this cannot be assigned to', e); }
      // the index of the left side was computed before the right side ran: seq() cannot see it, so it is kept when something happened in between
      let r = e.op ? this.arith(e.op, this.load(l), v, e) : v; r = isS(l.t) ? (same(r.t, l.t) ? r : no('another struct', e)) : this.conv(r, l.t, !!e.op); if (unused) { this.store(l, r); return { t: 'void', c: '' }; } const k = this.keep(r); this.store(l, k); return k;
    }

    // ---- calls
    call(e, unused) {
      const f = this.P.funcs.get(e.n); if (f && f.body) { return this.user(f, e); } if (this.P.bad.has(e.n)) { no(e.n + ': ' + this.P.bad.get(e.n), e); }
      return this.builtin(e, unused);
    }
    user(f, e) {
      if (e.a.length !== f.params.length) { no(f.name + ' takes ' + f.params.length + ' arguments', e); } if (this.stack.includes(f.name)) { no('recursion (' + f.name + ')', e); }
      const a = this.seq(e.a.map((x, i) => () => { const v = this.val(x), t = f.params[i].t; if (isP(t)) { if (!isP(v.t)) { no('a number as a pointer', e); } return Object.assign({}, v, { t: { p: t.p === 'void' ? v.t.p : t.p } }); } return isS(t) ? v : this.conv(v, t); }));
      const twin = (x, i) => (isP(x.t) && x.root.sp === 'private' && !x.root.global ? a.findIndex((y) => isP(y.t) && y.root.key === x.root.key) : i); // WGSL takes the same memory in one argument only
      const key = f.name + '|' + a.map((x, i) => (isP(x.t) ? (twin(x, i) < i ? '=' + twin(x, i) + ':' : '') + tk(x.t) + ':' + (x.root.sp === 'private' && !x.root.global ? 'f' + this.ty(x.root.elem) + (x.root.single ? '' : x.root.n) : x.root.key) : '')).join(',');
      let g = this.fns.get(key); if (!g) { g = this.func(f, key, a, twin); }
      this.tree.calls.push(g.tree); const args = []; a.forEach((x, i) => { if (isP(x.t)) { if (x.root.sp === 'private' && !x.root.global && twin(x, i) === i) { args.push(/^\(\*(\w+)\)$/.test(x.root.place) ? RegExp.$1 : '&' + x.root.place); } if (!x.root.single) { args.push(x.c); } } else { args.push(x.c); } });
      const c = g.name + '(' + args.join(', ') + ')'; if (f.ret === 'void') { this.emit(c + ';'); return { t: 'void', c: '' }; } const n = this.tmp(); this.emit('let ' + n + ' = ' + c + ';'); return { c: n, t: f.ret, pure: true };
    }
    func(f, key, args, twin) {
      const was = { out: this.out, sc: this.sc, tree: this.tree, ret: this.ret }, g = { name: 'f_' + f.name + '_' + this.fns.size, tree: { ops: 0, loops: [], calls: [] } }; this.fns.set(key, g); this.stack.push(f.name);
      this.out = []; this.sc = [new Map()]; this.tree = g.tree; this.ret = f.ret; const ps = [], set = assigned(f.body);
      f.params.forEach((p, i) => {
        const x = args && args[i], n = 'a_' + p.name;
        if (isP(p.t)) { const t = x.t; let r = x.root; if (twin(x, i) < i) { r = args[twin(x, i)].inner; } else if (r.sp === 'private' && !r.global) { ps.push('q_' + p.name + ': ptr<function, ' + (r.single ? this.ty(r.elem) : 'array<' + this.ty(r.elem) + ', ' + r.n + '>') + '>'); r = this.priv('(*q_' + p.name + ')', r.elem, r.single, r.n); } x.inner = r; let c = '0u'; if (!r.single) { ps.push(n + ': u32'); c = n; } if (set.has(p.name)) { const v = this.tmp('v_' + p.name + '_'); this.emit('var ' + v + ' = ' + c + ';'); this.declare(p.name, { t, c: v, root: r, ptrVar: true }); } else { this.declare(p.name, { t, c, root: r, pure: true }); } return; }
        ps.push(n + ': ' + this.ty(p.t)); const v = this.tmp('v_' + p.name + '_'); this.emit((set.has(p.name) || isA(p.t) || isS(p.t) ? 'var ' : 'let ') + v + ' = ' + n + ';'); this.declare(p.name, { t: p.t, lv: { k: 'var', c: v } });
      });
      this.stmt(f.body); if (f.ret !== 'void' && !/^return/.test(this.out[this.out.length - 1] || '') && !/^return[^;]*;$/.test(this.out[this.out.length - 2] || '')) { this.emit('return ' + this.zero(f.ret) + ';'); }
      const text = 'fn ' + g.name + '(' + ps.join(', ') + ')' + (f.ret === 'void' ? '' : ' -> ' + this.ty(f.ret)) + ' {\n' + this.out.join('\n') + '\n}'; this.top.push(text); this.stack.pop(); Object.assign(this, was); return g;
    }
    wi(n, d) {                     // a work-item function; d: {c, cv, t} the dimension
      const K = { get_global_id: 'gid', get_local_id: 'lid', get_group_id: 'grp' }, i = d.cv, pick = (b) => (i !== undefined ? (i > 2 || i < 0 ? '0u' : b + '.' + 'xyz'[i]) : b + '[min(' + this.conv(d, 'uint').c + ', 2u)]');
      const r = (c) => ({ c, t: 'size' }); if (K[n]) { if (n !== 'get_global_id') { this.meta.exact = true; } return r(pick(K[n])); }
      if (n === 'get_global_size') { return r(i > 2 ? '1u' : pick('U.w[0]')); } if (n === 'get_global_offset') { return r(pick('U.w[1]')); } this.meta.exact = true; if (n === 'get_num_groups') { return r(i > 2 ? '1u' : pick('U.w[2]')); }
      return i !== undefined ? this.lit(i > 2 ? 1 : this.v.wg[i], 'size') : r('vec3<u32>(' + this.v.wg.map((w) => w + 'u').join(', ') + ')[min(' + this.conv(d, 'uint').c + ', 2u)]');
    }
    builtin(e, unused) {
      const name = e.n, N = (k) => { if (e.a.length !== k) { no(name + ' with ' + e.a.length + ' arguments', e); } };
      if (/^get_(global|local|group|num)_(id|size|offset|groups)$/.test(name)) { N(1); return this.wi(name, this.val(e.a[0])); } if (name === 'get_work_dim') { return { c: 'U.w[0].w', t: 'uint' }; }
      if (name === 'barrier' || name === 'work_group_barrier') { const f = this.val(e.a[0]); this.meta.barrier = this.meta.exact = true; if (f.cv === undefined || f.cv & 2 || !f.cv) { this.emit('storageBarrier();'); } this.emit('workgroupBarrier();'); return { t: 'void', c: '' }; }
      if (/^(read_|write_)?mem_fence$/.test(name) || name === 'prefetch') { return { t: 'void', c: '' }; }
      if (name === 'printf') { no('printf', e); }
      let m = /^(?:atomic|atom)_(add|sub|inc|dec|xchg|cmpxchg|min|max|and|or|xor)$/.exec(name);
      if (m) {
        const a = this.seq(e.a.map((x) => () => this.val(x))), p = a[0]; if (!isP(p.t) || (p.t.p !== 'int' && p.t.p !== 'uint' && !(p.t.p === 'float' && m[1] === 'xchg'))) { no(name + ' of this type', e); } this.scale(p.root, p.t.p); const r = p.root, t = p.t.p; this.mark(r, 'atomic'); r.read = r.written = true; this.cost(8);
        const store = r.i.raw ? 'u32' : REP[r.elem], pl = '&' + (r.single ? r.place : r.i.raw ? r.place + '[(' + p.c + ') >> 2u]' : this.place(r, p.c)), to = (x) => { const c = this.conv(x, t).c; return store === REP[t] ? c : 'bitcast<' + store + '>(' + c + ')'; };
        let c; const op = m[1]; if ((op === 'min' || op === 'max') && store !== REP[t]) { this.info.get(r.key).signed = true; no(name + ' of int in raw memory', e); }
        if (op === 'cmpxchg') { const o = this.keep({ c: to(a[1]), t }), n = this.keep({ c: to(a[2]), t }), v = this.tmp('v'); this.emit('var ' + v + ' = ' + o.c + '; loop { let x = atomicCompareExchangeWeak(' + pl + ', ' + o.c + ', ' + n.c + '); ' + v + ' = x.old_value; if (x.exchanged || ' + v + ' != ' + o.c + ') { break; } }'); c = v; return { c: store === REP[t] ? c : 'bitcast<' + REP[t] + '>(' + c + ')', t, pure: true }; }
        const fn = { add: 'atomicAdd', sub: 'atomicSub', inc: 'atomicAdd', dec: 'atomicSub', xchg: 'atomicExchange', min: 'atomicMin', max: 'atomicMax', and: 'atomicAnd', or: 'atomicOr', xor: 'atomicXor' }[op]; c = fn + '(' + pl + ', ' + (op === 'inc' || op === 'dec' ? '1' + (store === 'i32' ? 'i' : 'u') : to(a[1])) + ')';
        if (unused) { this.emit(c + ';'); return { t: 'void', c: '' }; } const n = this.tmp(); this.emit('let ' + n + ' = ' + c + ';'); return { c: store === REP[t] ? n : 'bitcast<' + REP[t] + '>(' + n + ')', t, pure: true };
      }
      m = /^vload([234])$/.exec(name); if (m) { N(2); const [i, p] = this.seq([() => this.val(e.a[0]), () => this.val(e.a[1])]), n = +m[1], t = p.t.p; if (!isP(p.t) || !isSc(t)) { no(name, e); } const k = this.scale(p.root, t), o = this.keep({ c: this.addr(p, i, k * n).c, t: 'size' }), c = Array.from({ length: n }, (_, j) => this.load(this.fixp(p, { c: j ? '(' + o.c + ' + ' + j * k + 'u)' : o.c }, t)).c); return { c: this.ty({ v: t, n }) + '(' + c.join(', ') + ')', t: { v: t, n } }; }
      m = /^vstore([234])$/.exec(name); if (m) { N(3); const [v0, i, p] = this.seq(e.a.map((x) => () => this.val(x))), n = +m[1], t = p.t.p; if (!isP(p.t) || !isSc(t)) { no(name, e); } const v = this.keep(this.conv(v0, { v: t, n })), k = this.scale(p.root, t), o = this.keep({ c: this.addr(p, i, k * n).c, t: 'size' }); for (let j = 0; j < n; j++) { this.store(this.fixp(p, { c: j ? '(' + o.c + ' + ' + j * k + 'u)' : o.c }, t), { c: v.c + '.' + 'xyzw'[j], t }); } return { t: 'void', c: '' }; }
      const A = this.seq(e.a.map((x) => () => this.val(x))); this.cost(2);
      m = /^convert_([a-z]+)(2|3|4|8|16)?(_sat)?(_rt[ezpn])?$/.exec(name);
      if (m && (SZ[m[1]] || m[1] === 'double')) { if (m[1] === 'double' || +m[2] > 4) { no(name, e); } const t = m[2] ? { v: m[1], n: +m[2] } : m[1], f = isV(A[0].t) ? A[0].t.v : A[0].t; let x = A[0]; if (m[4] && f === 'float' && m[1] !== 'float') { x = { c: { _rte: 'round', _rtz: 'trunc', _rtp: 'ceil', _rtn: 'floor' }[m[4]] + '(' + x.c + ')', t: x.t }; }
        if (m[3]) { const S = SZ[m[1]]; if (S > 4 || isL(f)) { no(name, e); } const lo = uns(m[1]) ? 0 : -(2 ** (S * 8 - 1)), hi = uns(m[1]) ? 2 ** (S * 8) - 1 : 2 ** (S * 8 - 1) - 1; if (f === 'float') { if (S < 4) { x = { c: 'clamp(' + x.c + ', ' + this.conv(this.lit(lo, 'float'), x.t).c + ', ' + this.conv(this.lit(hi, 'float'), x.t).c + ')', t: x.t }; } } else { const g = uns(f) ? 'uint' : 'int', w = isV(x.t) ? { v: g, n: x.t.n } : g, L = uns(f) ? 0 : Math.max(lo, -2147483648), H = Math.min(hi, uns(f) ? 4294967295 : 2147483647); x = { c: 'clamp(' + this.conv(x, w, true).c + ', ' + this.conv(this.lit(L, g), w).c + ', ' + this.conv(this.lit(H, g), w).c + ')', t: w }; } }
        return this.conv(x, t, true); }
      m = /^as_([a-z]+)(2|3|4|8|16)?$/.exec(name); if (m && SZ[m[1]]) { const t = m[2] ? { v: m[1], n: +m[2] } : m[1], x = A[0], fs = isV(x.t) ? x.t.v : x.t; if (SZ[m[1]] !== SZ[fs] || (m[2] || 0) !== (x.t.n ? String(x.t.n) : 0) && +m[2] !== x.t.n) { if (this.size(t) !== 4 || this.size(x.t) !== 4) { no(name + ' from ' + tk(x.t), e); } const u = isV(x.t) ? Array.from({ length: x.t.n }, (_, i) => '((u32(' + this.keep(x).c + '.' + 'xyzw'[i] + ') & ' + (SZ[x.t.v] === 1 ? '255u' : '65535u') + ') << ' + i * SZ[x.t.v] * 8 + 'u)').join(' | ') : 'bitcast<u32>(' + x.c + ')', k = this.keep({ c: '(' + u + ')', t: 'uint' }); if (!isV(t)) { return { c: 'bitcast<' + this.ty(t) + '>(' + k.c + ')', t }; } return { c: this.ty(t) + '(' + Array.from({ length: t.n }, (_, i) => 'extractBits(' + (uns(t.v) ? k.c : 'bitcast<i32>(' + k.c + ')') + ', ' + i * SZ[t.v] * 8 + 'u, ' + SZ[t.v] * 8 + 'u)').join(', ') + ')', t }; }
        if (isL(t) || SZ[m[1]] < 4) { return this.conv(x, t, true); } return { c: 'bitcast<' + this.ty(t) + '>(' + this.keep2(x).c + ')', t }; }
      const base = name.replace(/^(native|half)_/, ''), fv = A.find((x) => isV(x.t)), FT = fv ? { v: 'float', n: fv.t.n } : 'float', F = (x) => (isV(x.t) && x.t.v !== 'float' ? no(name + ' of ' + tk(x.t), e) : this.conv(x, FT).c);
      const inf = (x) => '(bitcast<' + (isV(x.t) ? 'vec' + x.t.n + '<u32>' : 'u32') + '>(' + x.c + ') & ' + (isV(x.t) ? 'vec' + x.t.n + '<u32>(0x7fffffffu)' : '0x7fffffffu') + ')', lim = isV(FT) ? 'vec' + FT.n + '<u32>(0x7f800000u)' : '0x7f800000u', B = (c) => (fv ? this.vbool('(' + c + ')', FT) : { c: '(' + c + ')', t: 'bool' });
      if (FN1[base] && A.length === 1) { return { c: (FN1[base] === 1 ? base : FN1[base]) + '(' + F(A[0]) + ')', t: FT }; }
      if (X1[base] && A.length === 1) { const x = this.keep({ c: F(A[0]), t: FT }); return { c: X1[base].replace(/#/g, x.c).replace('_3', fv ? this.ty(FT) + '(0.33333333f)' : '0.33333333f'), t: FT }; }
      switch (base) {
        case 'pow': case 'pown': case 'powr': { N(2); const x = F(A[0]), y = base === 'pown' ? this.conv(A[1], FT, true).c : F(A[1]); if (base === 'powr') { return { c: 'pow(' + x + ', ' + y + ')', t: FT }; } this.use('powf'); if (!fv) { return { c: 'powf(' + x + ', ' + y + ')', t: FT }; } const p = this.keep({ c: x, t: FT }), q = this.keep({ c: y, t: FT }); return { c: this.ty(FT) + '(' + Array.from({ length: FT.n }, (_, i) => 'powf(' + p.c + '.' + 'xyzw'[i] + ', ' + q.c + '.' + 'xyzw'[i] + ')').join(', ') + ')', t: FT }; }
        case 'fmin': case 'fmax': N(2); return { c: base.slice(1) + '(' + F(A[0]) + ', ' + F(A[1]) + ')', t: FT };
        case 'atan2': case 'step': N(2); return { c: base + '(' + F(A[0]) + ', ' + F(A[1]) + ')', t: FT };
        case 'atan2pi': N(2); return { c: '(atan2(' + F(A[0]) + ', ' + F(A[1]) + ') * 0.318309886f)', t: FT };
        case 'fmod': N(2); return { c: '(' + F(A[0]) + ' % ' + F(A[1]) + ')', t: FT }; case 'divide': N(2); return { c: '(' + F(A[0]) + ' / ' + F(A[1]) + ')', t: FT };
        case 'hypot': { N(2); const x = this.keep({ c: F(A[0]), t: FT }).c, y = this.keep({ c: F(A[1]), t: FT }).c; return { c: 'sqrt(' + x + ' * ' + x + ' + ' + y + ' * ' + y + ')', t: FT }; } case 'fdim': { N(2); return { c: 'max(' + F(A[0]) + ' - ' + F(A[1]) + ', ' + this.zero(FT) + ')', t: FT }; }
        case 'copysign': { N(2); const u = fv ? 'vec' + FT.n + '<u32>' : 'u32'; return { c: 'bitcast<' + this.ty(FT) + '>((bitcast<' + u + '>(' + F(A[0]) + ') & ' + u + '(0x7fffffffu)) | (bitcast<' + u + '>(' + F(A[1]) + ') & ' + u + '(0x80000000u)))', t: FT }; }
        case 'ldexp': { N(2); return { c: '(' + F(A[0]) + ' * exp2(' + this.conv(A[1], FT, true).c + '))', t: FT }; }
        case 'fma': case 'mad': N(3); if (isI(isV(A[0].t) ? A[0].t.v : A[0].t) && base === 'mad') { break; } return { c: 'fma(' + F(A[0]) + ', ' + F(A[1]) + ', ' + F(A[2]) + ')', t: FT };
        case 'mix': case 'smoothstep': N(3); return { c: base + '(' + F(A[0]) + ', ' + F(A[1]) + ', ' + F(A[2]) + ')', t: FT };
        case 'dot': N(2); return fv ? { c: 'dot(' + F(A[0]) + ', ' + F(A[1]) + ')', t: 'float' } : { c: '(' + F(A[0]) + ' * ' + F(A[1]) + ')', t: 'float' };
        case 'length': case 'fast_length': N(1); return { c: 'length(' + F(A[0]) + ')', t: 'float' }; case 'distance': case 'fast_distance': N(2); return { c: 'distance(' + F(A[0]) + ', ' + F(A[1]) + ')', t: 'float' };
        case 'normalize': case 'fast_normalize': { N(1); const x = this.keep({ c: F(A[0]), t: FT }); return fv ? { c: '(' + x.c + ' / max(length(' + x.c + '), 1e-37f))', t: FT } : { c: 'sign(' + x.c + ')', t: FT }; }
        case 'cross': { N(2); if (!fv || FT.n < 3) { no(name, e); } const x = F(A[0]), y = F(A[1]); return FT.n === 3 ? { c: 'cross(' + x + ', ' + y + ')', t: FT } : { c: 'vec4<f32>(cross((' + x + ').xyz, (' + y + ').xyz), 0.0f)', t: FT }; }
        case 'sincos': case 'modf': case 'fract': { N(2); const x = this.keep({ c: F(A[0]), t: FT }), p = A[1]; if (!isP(p.t)) { no(name, e); } this.store(this.fix(this.deref(p)), { c: base === 'sincos' ? 'cos(' + x.c + ')' : base === 'modf' ? 'trunc(' + x.c + ')' : 'floor(' + x.c + ')', t: FT }); return this.keep({ c: base === 'sincos' ? 'sin(' + x.c + ')' : base === 'modf' ? '(' + x.c + ' - trunc(' + x.c + '))' : 'fract(' + x.c + ')', t: FT }); }
        case 'isnan': return B(inf({ c: F(A[0]), t: FT }) + ' > ' + lim); case 'isinf': return B(inf({ c: F(A[0]), t: FT }) + ' == ' + lim); case 'isfinite': return B(inf({ c: F(A[0]), t: FT }) + ' < ' + lim);
        case 'signbit': return B('bitcast<' + (fv ? 'vec' + FT.n + '<u32>' : 'u32') + '>(' + F(A[0]) + ') >= ' + (fv ? 'vec' + FT.n + '<u32>(0x80000000u)' : '0x80000000u'));
        case 'isequal': return this.compare('==', A[0], A[1], e); case 'isnotequal': return this.compare('!=', A[0], A[1], e); case 'isless': return this.compare('<', A[0], A[1], e); case 'isgreater': return this.compare('>', A[0], A[1], e); case 'islessequal': return this.compare('<=', A[0], A[1], e); case 'isgreaterequal': return this.compare('>=', A[0], A[1], e);
        case 'any': case 'all': N(1); return { c: isV(A[0].t) ? base + '(' + A[0].c + ' < ' + this.zero(A[0].t) + ')' : '(' + this.conv(A[0], 'int').c + ' < 0i)', t: 'bool' };
        case 'select': { N(3); const t = isV(A[0].t) ? A[0].t : isV(A[1].t) ? A[1].t : A[0].t === A[1].t ? A[0].t : this.common(A[0].t, A[1].t), c = A[2]; return { c: 'select(' + this.conv(A[0], t).c + ', ' + this.conv(A[1], t).c + ', ' + (isV(c.t) ? (uns(c.t.v) ? '(' + c.c + ' >> vec' + c.t.n + '<u32>(' + (SZ[c.t.v] * 8 - 1) + 'u)) != ' + this.zero(c.t) : c.c + ' < ' + this.zero(c.t)) : this.conv(c, 'bool').c) + ')', t }; }
      }
      // whole numbers and floats alike
      const t0 = A.length ? (fv ? fv.t : A.map((x) => x.t).filter(isSc).reduce((a, b) => this.common(a, b), A[0].t === 'bool' ? 'int' : A.every((x) => x.t === A[0].t) ? A[0].t : 'int')) : 'int', own = A.length && A.every((x) => same(x.t, A[0].t)) ? A[0].t : t0, sb = isV(own) ? own.v : own, O = (x) => this.conv(x, own).c;
      if (/^(min|max)$/.test(base) && A.length === 2) { if (isL(own)) { const a = this.keep({ c: O(A[0]), t: own }), b = this.keep({ c: O(A[1]), t: own }); return { c: 'select(' + b.c + ', ' + a.c + ', ' + this.compare(base === 'min' ? '<' : '>', a, b, e).c + ')', t: own }; } return { c: base + '(' + O(A[0]) + ', ' + O(A[1]) + ')', t: own }; }
      if (base === 'clamp' && A.length === 3 && !isL(own)) { return { c: 'clamp(' + O(A[0]) + ', ' + O(A[1]) + ', ' + O(A[2]) + ')', t: own }; }
      if (sb === 'float' || isL(sb) && !/^(abs|popcount)$/.test(base) || !A.length) { no('the function ' + name + (this.P.funcs.has(name) ? ' (declared, not defined)' : ''), e); }
      const ut = isV(own) ? { v: { char: 'uchar', short: 'ushort', int: 'uint' }[sb] || sb, n: own.n } : { char: 'uchar', short: 'ushort', int: 'uint', long: 'ulong' }[sb] || sb, U = this.ty(isL(ut) ? 'ulong' : ut);
      if (base === 'abs') { if (isL(own)) { const x = this.keep(A[0]); return own === 'ulong' ? x : { c: 'select(' + x.c + ', ' + this.use('lneg') + '(' + x.c + '), (' + x.c + '.y >> 31u) == 1u)', t: 'ulong' }; } return uns(sb) ? { c: O(A[0]), t: own } : { c: U + '(abs(' + O(A[0]) + '))', t: ut }; }
      if (base === 'popcount') { if (isL(own)) { const x = this.keep(A[0]); return { c: 'vec2<u32>(countOneBits(' + x.c + '.x) + countOneBits(' + x.c + '.y), 0u)', t: own }; } return { c: 'countOneBits(' + (SZ[sb] < 4 && !uns(sb) ? this.wrap('bitcast<' + (isV(own) ? 'vec' + own.n + '<u32>' : 'u32') + '>(' + O(A[0]) + ')', sb === 'char' ? 'uchar' : 'ushort', isV(own) && own.n) : O(A[0])) + ')', t: SZ[sb] < 4 && !uns(sb) ? ut : own }; }
      if (base === 'clz' && SZ[sb] === 4) { return { c: 'countLeadingZeros(' + O(A[0]) + ')', t: own }; }
      if (base === 'mul24') { return { c: '(' + O(A[0]) + ' * ' + O(A[1]) + ')', t: own }; } if (base === 'mad24') { return { c: '(' + O(A[0]) + ' * ' + O(A[1]) + ' + ' + O(A[2]) + ')', t: own }; }
      if (base === 'mad_sat' || base === 'mad') { no(name, e); }
      if (base === 'rotate' && SZ[sb] === 4) { const x = this.keep({ c: U + '(' + O(A[0]) + ')', t: ut }), n = this.keep({ c: '(' + U + '(' + O(A[1]) + ') & ' + U + '(31u))', t: ut }); return { c: this.ty(own) + '((' + x.c + ' << ' + n.c + ') | (' + x.c + ' >> ((' + U + '(32u) - ' + n.c + ') & ' + U + '(31u))))', t: own }; }
      if (base === 'mul_hi' && SZ[sb] === 4 && !isV(own)) { return { c: this.use(uns(sb) ? 'umulh' : 'imulh') + '(' + O(A[0]) + ', ' + O(A[1]) + ')', t: own }; }
      if (base === 'abs_diff') { const a = this.keep({ c: O(A[0]), t: own }), b = this.keep({ c: O(A[1]), t: own }); return { c: U + '(max(' + a.c + ', ' + b.c + ') - min(' + a.c + ', ' + b.c + '))', t: ut }; }
      if (base === 'bitselect') { const a = this.keep({ c: O(A[0]), t: own }), b = O(A[1]), c = this.keep({ c: O(A[2]), t: own }); return { c: '((' + a.c + ' & ~' + c.c + ') | (' + b + ' & ' + c.c + '))', t: own }; }
      if (base === 'hadd' && uns(sb)) { const a = this.keep({ c: O(A[0]), t: own }), b = this.keep({ c: O(A[1]), t: own }); return { c: '((' + a.c + ' & ' + b.c + ') + ((' + a.c + ' ^ ' + b.c + ') >> ' + U + '(1u)))', t: own }; }
      if ((base === 'add_sat' || base === 'sub_sat') && sb === 'uint') { const a = this.keep({ c: O(A[0]), t: own }), b = this.keep({ c: O(A[1]), t: own }); return base === 'sub_sat' ? { c: '(' + a.c + ' - min(' + a.c + ', ' + b.c + '))', t: own } : { c: '(' + a.c + ' + min(~' + a.c + ', ' + b.c + '))', t: own }; }
      if ((base === 'add_sat' || base === 'sub_sat') && SZ[sb] < 4) { const lo = uns(sb) ? 0 : -(2 ** (SZ[sb] * 8 - 1)), hi = uns(sb) ? 2 ** (SZ[sb] * 8) - 1 : 2 ** (SZ[sb] * 8 - 1) - 1, w = isV(own) ? { v: 'int', n: own.n } : 'int', c = (x) => this.conv({ c: O(x), t: own }, w, true).c, k = (v) => this.conv(this.lit(v, 'int'), w).c; return this.conv({ c: 'clamp(' + c(A[0]) + (base === 'add_sat' ? ' + ' : ' - ') + c(A[1]) + ', ' + k(lo) + ', ' + k(hi) + ')', t: w }, own, true); }
      return no('the function ' + name, e);
    }
    keep2(x) { return x.cv !== undefined ? { c: this.hold(x).c, t: x.t } : x; }        // the bits of a constant may be no number: not while compiling
    hold(x) { const n = this.tmp('v'); this.emit('var ' + n + ' = ' + x.c + ';'); return { c: n }; }
    fixp(p, off, t) { const r = p.root; if (r.sp === 'private') { if (!same(r.elem, t)) { no('a pointer to private memory of another type'); } return { t, lv: { k: 'var', c: r.place + '[' + off.c + ']' } }; } return this.memLv(r, off, t); }

    // ---- statements
    stmt(s) {
      if (!s) { return; }
      switch (s.k) {
        case 'block': this.sc.push(new Map()); s.s.forEach((x) => { if (x.k === 'block' || x.k === 'for') { this.emit('{'); this.stmt(x); this.emit('}'); } else { this.stmt(x); } }); this.sc.pop(); return;
        case 'expr': this.ex(s.e, true); return;
        case 'decl': s.v.forEach((d) => this.local(d, s)); return;
        case 'if': { const c = this.bool(s.c); if (c.cv !== undefined) { const x = c.cv ? s.a : s.b; if (x) { this.emit('{'); this.stmt(x); this.emit('}'); } return; } this.emit('if (' + c.c + ') {'); this.stmt(s.a); if (s.b) { this.emit('} else {'); this.stmt(s.b); } this.emit('}'); return; }
        case 'for': {
          this.sc.push(new Map()); if (s.init) { this.stmt(s.init); } const was = this.tree, t = { ops: 0, loops: [], calls: [], n: this.bound(s) }; was.loops.push(t); this.tree = t;
          this.emit('loop {'); if (s.c) { const c = this.bool(s.c); if (c.cv === undefined || !c.cv) { this.emit('if (!' + c.c + ') { break; }'); } } this.emit('{'); this.stmt(s.body); this.emit('}');
          if (s.step) { const st = this.sub(() => this.ex(s.step, true)); if (st.s.length) { this.emit('continuing {'); this.out.push(...st.s); this.emit('}'); } } this.emit('}'); this.tree = was; this.sc.pop(); return;
        }
        case 'do': { const was = this.tree, t = { ops: 0, loops: [], calls: [], n: null }; was.loops.push(t); this.tree = t; this.emit('loop {'); this.emit('{'); this.stmt(s.body); this.emit('}'); const c = this.sub(() => this.bool(s.c)); this.emit('continuing {'); this.out.push(...c.s); this.emit('break if !(' + c.r.c + ');'); this.emit('}'); this.emit('}'); this.tree = was; return; }
        case 'switch': {
          const c = this.conv(this.val(s.c), 'int'), ends = (x) => { const l = x[x.length - 1]; return !!l && (/^(break|return|continue)$/.test(l.k) || (l.k === 'block' && ends(l.s))); }; this.emit('switch (' + c.c + ') {'); let def = false;
          s.cases.forEach((k, i) => { let body = k.s.slice(), j = i; while (!ends(body) && ++j < s.cases.length) { body = body.concat(s.cases[j].s); } if (k.v.includes(null)) { def = true; } const v = k.v.filter((x) => x !== null); if (k.v.includes(null)) { this.emit((v.length ? 'case ' + v.map((x) => x + 'i').join(', ') + ', default: {' : 'default: {')); } else { this.emit('case ' + v.map((x) => x + 'i').join(', ') + ': {'); } this.stmt({ k: 'block', s: body }); this.emit('}'); });
          if (!def) { this.emit('default: {}'); } this.emit('}'); return;
        }
        case 'break': this.emit('break;'); return; case 'continue': this.emit('continue;'); return;
        case 'return': if (s.e && this.ret !== 'void') { const v = this.val(s.e); this.emit('return ' + (isS(this.ret) ? v : this.conv(v, this.ret)).c + ';'); } else { if (s.e) { this.ex(s.e, true); } this.emit('return;'); } return;
      }
      no('a statement of kind ' + s.k, s);
    }
    bound(s) { const c = s.c; if (c && c.k === 'bin' && /^[<>]=?$/.test(c.op)) { for (const x of [c.b, c.a]) { if (x.k === 'num') { const v = Number(x.v); if (v > 1) { return v; } } if (x.k === 'id') { const d = this.find(x.n); if (d && d.arg) { return d.arg; } } } } return null; }
    local(d, s) {
      const v = this.tmp('v_' + d.name + '_');
      if (isP(d.t)) { let root = null, c = '0u'; if (d.init) { const x = this.val(d.init); if (isP(x.t)) { root = x.root; c = x.c; } else if (x.cv !== 0) { no('a number as a pointer', s); } } this.emit('var ' + v + ' = ' + c + ';'); this.declare(d.name, { t: { p: d.t.p === 'void' && root ? d.t.p : d.t.p }, c: v, root, ptrVar: true }); return; }
      if (s.as === 'local') { if (this.stack.length > 1) { no('a __local variable outside of a kernel', s); } const arr = isA(d.t), r = this.root('w:' + d.name + v, { sp: 'workgroup', elem: arr ? d.t.arr : d.t, single: !arr, n: arr ? d.t.n : 1, place: v }); if (arr && isA(d.t.arr)) { r.elem = d.t.arr; } if (r.i.raw && r.single) { no('this use of ' + d.name, s); } this.declare(d.name, arr ? (isA(d.t.arr) ? no('a __local array of arrays', s) : { t: { p: d.t.arr }, c: '0u', root: r, pure: true }) : { t: d.t, lv: { k: 'mem', r, off: { c: '0u', pure: true } } }); return; }
      const x = d.init ? this.initial(d.t, d.init) : null; this.emit('var ' + v + ': ' + this.ty(d.t) + (x ? ' = ' + x.c : '') + ';'); this.declare(d.name, { t: d.t, lv: { k: 'var', c: v } });
    }

    kernel() {
      const f = this.P.funcs.get(this.k), v = this.v; let w = 16; this.tree = { ops: 0, loops: [], calls: [] }; const args = [], words = []; this.sc = [new Map()];
      f.params.forEach((p) => {
        if (isP(p.t)) {
          const local = p.t.as === 'local', el = p.t.p; if (el === 'void') { no('a kernel argument of type void*'); }
          if (local) { const n = Math.max(1, Math.ceil(((v.locals || {})[p.name] || this.size(el)) / this.size(el))); args.push({ t: p.t, c: '0u', pure: true, root: this.root('l:' + p.name, { sp: 'workgroup', elem: el, n, place: 'l_' + p.name }) }); return; }
          const of = (v.alias || {})[p.name] || p.name, decl = f.params.find((q) => q.name === of).t.p, r = this.root('b:' + of, { sp: 'storage', elem: decl, place: 'b_' + of, param: of }); let c = '0u';
          if ((v.subs || []).includes(p.name)) { const i = w++; words.push({ name: p.name, kind: 'sub', at: i }); this.scale(r, el); this.mark(r, 'raw'); c = 'U.w[' + (i >> 2) + '].' + 'xyzw'[i & 3]; } args.push({ t: p.t, c, pure: true, root: r }); return;
        }
        const t = p.t, n = isS(t) ? Math.ceil(this.size(t) / 4) : isL(t) ? 2 : isV(t) ? t.n : 1; if (isS(t)) { w = Math.ceil(w / 4) * 4; } const at = w; w += n; words.push({ name: p.name, kind: 'scalar', t: isS(t) ? 'struct' : tk(t), at, n }); const W = (i) => 'U.w[' + ((at + i) >> 2) + '].' + 'xyzw'[(at + i) & 3], b = (s, i) => (REP[s] === 'u32' ? W(i) : 'bitcast<' + REP[s] + '>(' + W(i) + ')');
        if (isS(t)) { const r = { key: 'u:' + p.name, id: 'U' + p.name, sp: 'storage', uniform: true, i: { raw: true, atomic: false }, elem: t, place: '' }; args.push({ t, c: this.rawFn(r, t, 'L') + '(' + at * 4 + 'u)' }); return; }
        args.push({ t, c: isL(t) ? 'vec2<u32>(' + W(0) + ', ' + W(1) + ')' : isV(t) ? this.ty(t) + '(' + Array.from({ length: n }, (_, i) => b(t.v, i)).join(', ') + ')' : b(t, 0) });
      });
      // the scalars are read inside the kernel's function, so that the compiler sees that they are the same for all
      const was = this.out; this.out = []; const call = f.params.map((p, i) => args[i]); const g = this.entry(f, call); this.out = was; const wgs = [], bind = []; let b = 1;
      this.roots.forEach((r) => {
        const el = r.i.raw ? 'u32' : this.ty(r.elem), T = r.i.atomic ? 'atomic<' + (r.i.raw ? 'u32' : REP[r.elem]) + '>' : el;
        if (r.sp === 'storage') { if (!r.read && !r.written) { return; } const rw = r.written || r.i.atomic; bind.push({ param: r.param, binding: b, rw, read: r.read, written: r.written }); wgs.push('@group(0) @binding(' + b++ + ') var<storage, ' + (rw ? 'read_write' : 'read') + '> ' + r.place + ': array<' + T + '>;'); } else { const n = r.i.raw ? Math.ceil(r.n * this.size(r.elem) / 4) : r.n; wgs.push('var<workgroup> ' + r.place + ': ' + (r.single ? T : 'array<' + T + ', ' + n + '>') + ';'); }
      });
      const W = v.wg, H = []; this.help.forEach((h) => { const x = HELP[h]; H.push(Array.isArray(x) ? x[x.length - 1] : x); });
      const wgsl = ['struct Uni { w: array<vec4<u32>, ' + Math.ceil(w / 4) + '> }', '@group(0) @binding(0) var<uniform> U: Uni;'].concat(wgs, ['var<private> gid: vec3<u32>; var<private> lid: vec3<u32>; var<private> grp: vec3<u32>;'], H, Array.from(this.structs.values()), Array.from(this.ld.values()), this.top,
        ['@compute @workgroup_size(' + W.join(', ') + ')', 'fn main(@builtin(local_invocation_id) l: vec3<u32>, @builtin(workgroup_id) g: vec3<u32>) {', 'lid = l; grp = g + U.w[3].xyz; let i = grp * vec3<u32>(' + W.map((x) => x + 'u').join(', ') + ') + l;', v.over ? 'if (any(i >= U.w[0].xyz)) { return; }' : '', 'gid = i + U.w[1].xyz;', g.name + '();', '}']).filter(Boolean).join('\n');
      const access = {}; f.params.forEach((p) => { if (isP(p.t) && p.t.as !== 'local') { const r = this.roots.get('b:' + p.name); access[p.name] = !r || (!r.read && !r.written) ? 'in' : r.written ? (r.read || r.i.atomic && !r.i.raw ? 'rw' : 'out') : 'in'; } });
      return { wgsl, bindings: bind, words, size: Math.ceil(w / 4) * 16, access, meta: this.meta, tree: this.tree0 };
    }
    entry(f, args) {
      const g = { name: 'k_' + f.name, tree: { ops: 0, loops: [], calls: [] } }; this.tree0 = g.tree; this.stack.push(f.name); this.sc = [new Map()]; this.tree = g.tree; this.ret = 'void'; const set = assigned(f.body);
      f.params.forEach((p, i) => { const x = args[i]; if (isP(p.t)) { const c = { t: { p: p.t.p }, c: x.c, root: x.root, pure: true }; if (set.has(p.name)) { const v = this.tmp('v_' + p.name + '_'); this.emit('var ' + v + ' = ' + x.c + ';'); c.c = v; c.ptrVar = true; c.pure = false; } this.declare(p.name, c); return; } const v = this.tmp('v_' + p.name + '_'); this.emit((set.has(p.name) || isS(p.t) ? 'var ' : 'let ') + v + ' = ' + x.c + ';'); this.declare(p.name, { t: p.t, lv: { k: 'var', c: v }, arg: set.has(p.name) ? null : p.name }); });
      this.stmt(f.body); this.top.push('fn ' + g.name + '() {\n' + this.out.join('\n') + '\n}'); this.stack.pop(); return g;
    }
  }
  // the names that are assigned to, or whose address is taken
  function assigned(b) { const s = new Set(), id = (e) => { while (e && (e.k === 'mem' || e.k === 'idx')) { e = e.a; } if (e && e.k === 'id') { s.add(e.n); } }, w = (x) => { if (!x || typeof x !== 'object') { return; } if (Array.isArray(x)) { x.forEach(w); return; } if (x.k === 'asg' || x.k === 'inc' || (x.k === 'un' && x.op === '&')) { if (x.k !== 'un' || x.a.k === 'id' || x.a.k === 'mem') { id(x.a.k === 'idx' && x.k !== 'un' ? null : x.a); } } for (const k in x) { if (k !== 't' && typeof x[k] === 'object') { w(x[k]); } } }; w(b); return s; }

  function total(t, sc) { let n = t.ops; t.loops.forEach((l) => { const b = typeof l.n === 'number' ? l.n : l.n ? Number(sc && sc[l.n]) || 16 : 16; n += Math.max(1, b) * total(l, sc); }); t.calls.forEach((c) => { n += total(c, sc); }); return n; }

  function compile(src, options) {
    let P; try { P = new Parser(CLC.tokensOf(src, options)).program(); } catch (e) { if (e instanceof Unsup || e instanceof CLC.CErr) { return { ok: false, log: e.message, kernels: {} }; } throw e; }
    const kernels = {}, log = [], infos = {};
    function gen(name, v) { const info = infos[name] = infos[name] || new Map(); v = Object.assign({ wg: [64, 1, 1] }, v); for (let i = 0; i < 12; i++) { const g = new Gen(P, name, v, info), r = g.kernel(); if (!g.again) { return r; } } return no('the memory of ' + name + ' does not settle'); }
    P.funcs.forEach((f, n) => {
      if (!f.kernel || !f.body) { return; }
      try { const r = gen(n); kernels[n] = { params: f.params.map((p) => ({ name: p.name, kind: isP(p.t) ? (p.t.as === 'local' ? 'local' : 'buf') : 'scalar', type: isP(p.t) ? tk(p.t.p) : isS(p.t) ? 'struct' : tk(p.t), access: r.access[p.name] || null, size: isP(p.t) ? undefined : P.size(p.t) })), exact: r.meta.exact, barrier: r.meta.barrier, reqd: f.reqd || null, cost: (sc) => total(r.tree, sc) }; } catch (e) { if (!(e instanceof Unsup) && !(e instanceof RangeError)) { throw e; } log.push(n + ': ' + e.message); }
    });
    P.bad.forEach((m, n) => { if (!kernels[n]) { log.push(n + ': ' + m); } });
    return { ok: Object.keys(kernels).length > 0, log: log.join('\n'), kernels, gen };
  }
  return { compile, Unsup, VERSION: 2 };
});
