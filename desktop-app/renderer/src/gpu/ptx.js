// PTX, the assembly language nvcc puts into programs: reading it (FaPtx). Two generators use the result: ptx_wasm.js (CPU) and ptx_wgsl.js (WebGPU).
//   parse(text) -> module { vars: Map(name -> {space, align, size, init: [{at, n, v | sym, off}]}), funcs: Map(name -> {entry, params, ret, body}) }
//   flat(module, kernel) -> { params: [{name, off, size}], paramSize, blocks: [{ins, term}], regs: Map(name -> type), shared, stack, segs, ... }
// flat() makes one piece of a kernel: calls are inlined (no recursion), every name is resolved, and barriers end a block. Terminators:
//   {k: 'br', to}  {k: 'if', p, neg, a, b}  {k: 'sw', r, to: []}  {k: 'ret'}  {k: 'bar', to}
// tree(fn, entry) turns the jumps reachable from a block, up to the next barrier, into blocks, loops and ifs (Ramsey, "Beyond Relooper", 2022).
// Warp operations (shfl, vote, match, bar.warp): threads run in rounds, from barrier to barrier. At such an operation a thread publishes where it is and its
// value, and after the barrier looks at its warp (wscan): it goes on when every lane named in the mask that has not left is at the same place, else it
// publishes again. The older forms have no mask: there, lanes that are behind in the program go first, and the others wait for them. In a kernel that has them bar.sync is done so too: on when nobody waits at a warp operation (wany). fn.warp: the kernel has them.
// What cannot be done throws Unsup.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ptx_tex.js')); } else { root.FaPtx = factory(root.FaPtxTex); }
})(typeof self !== 'undefined' ? self : this, function (TexSource) {
  'use strict';
  class Unsup extends Error {}
  const no = (m, x) => { throw new Unsup((x && x.line ? 'PTX line ' + x.line + ': ' : '') + m); };
  const TYPE = /^(?:[subf](?:8|16|32|64|128)|pred|f16x2|bf16|tf32)$/, bits = (t) => (t === 'pred' ? 1 : +/\d+$/.exec(t)[0]);
  const SPACES = new Set(['global', 'const', 'shared', 'local', 'param', 'reg', 'sreg', 'tex']);

  // ---------------------------------------------------------------- tokens
  const TOK = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|0[fF][0-9a-fA-F]{8}\b|0[dD][0-9a-fA-F]{16}\b|\d+\.\d*(?:[eE][-+]?\d+)?|0[xX][0-9a-fA-F]+U?|[123]d(?:ms)?\b|\d+U?|[%$]?[A-Za-z_$][\w$]*(?:::[\w$]+)*|[%.]|\n|\S/g;
  function tokens(s) {
    const v = [], l = []; let line = 1, m; TOK.lastIndex = 0;
    while ((m = TOK.exec(s))) { const x = m[0]; if (x === '\n') { line++; continue; } if (x[0] === '/' && (x[1] === '/' || x[1] === '*')) { for (let i = 0; i < x.length; i++) { if (x[i] === '\n') { line++; } } continue; } if (x === '\0') { break; } v.push(x); l.push(line); }
    return { v, l };
  }

  class Parser {
    constructor(s) { const t = tokens(s); this.v = t.v; this.l = t.l; this.i = 0; this.vars = new Map(); this.funcs = new Map(); this.version = ''; }
    get x() { return this.v[this.i]; }
    get line() { return this.l[this.i]; }
    eat(c) { if (this.v[this.i] === c) { this.i++; return true; } return false; }
    need(c) { if (!this.eat(c)) { no('expected ' + c + ', found ' + (this.x === undefined ? 'the end' : this.x), { line: this.line }); } }
    word() { const x = this.x; this.i++; return x; }
    dot() { this.need('.'); return this.word(); }                        // .name
    number() {
      let neg = false; while (this.x === '-' || this.x === '+') { neg = neg !== (this.x === '-'); this.i++; }
      if (this.eat('(')) { const n = this.number(); this.need(')'); return neg ? -n : n; }
      const x = this.word(); if (!/^\d/.test(x || '')) { no('a number is expected, found ' + x, { line: this.line }); }
      const n = BigInt(/^0[0-7]+U?$/.test(x) ? '0o' + x.slice(1).replace('U', '') : x.replace(/U$/, '')); return neg ? -n : n;
    }
    module() {
      while (this.x !== undefined) {
        const line = this.line, x = this.x;
        if (x === ';') { this.i++; continue; } if (x !== '.') { no('not understood: ' + x, { line }); }
        const d = this.v[this.i + 1];
        if (d === 'version') { this.i += 2; this.version = this.word(); continue; }
        if (d === 'target') { this.i += 2; do { this.word(); } while (this.eat(',')); continue; }
        if (d === 'address_size') { this.i += 2; if (this.number() !== 64n) { no('32-bit addresses'); } continue; }
        if (d === 'file' || d === 'loc') { this.i += 2; const l = this.l[this.i - 1]; while (this.x !== undefined && this.line === l) { this.i++; } continue; }
        if (d === 'section') { this.i += 2; while (this.x !== undefined && this.x !== '{') { this.i++; } this.skip(); continue; }
        if (d === 'pragma') { while (!this.eat(';')) { this.i++; } continue; }
        if (d === 'alias') { no('.alias', { line }); }
        const q = {}; let k = null;
        while (this.x === '.') { const w = this.v[this.i + 1]; if (w === 'extern' || w === 'visible' || w === 'weak' || w === 'common' || w === 'internal') { q[w] = true; this.i += 2; continue; } k = w; break; }
        if (k === 'entry' || k === 'func') { this.func(k === 'entry', q); } else { this.variable(q, this.vars); }
      }
      return this;
    }
    skip() { this.need('{'); let d = 1; while (d && this.x !== undefined) { if (this.x === '{') { d++; } if (this.x === '}') { d--; } this.i++; } }
    // .space .align n .type name[n] = {...};    several names may follow each other
    variable(q, into) {
      const line = this.line, r = { space: null, align: 0, t: null, line, extern: !!q.extern }; let vec = 1;
      while (this.x === '.') { const w = this.dot(); if (SPACES.has(w)) { r.space = w; } else if (w === 'align') { r.align = Number(this.number()); } else if (TYPE.test(w)) { r.t = w; } else if (/^v[24]$/.test(w)) { vec = +w[1]; } else if (/ref$/.test(w)) { r.t = w; } else if (w === 'attribute') { this.need('('); while (!this.eat(')')) { if (this.x === 'managed') { r.managed = true; } this.i++; } } else if (w === 'ptr') { r.ptr = true; } else { no('.' + w, { line }); } }
      const all = [];
      do {
        const name = this.word(), o = Object.assign({ name }, r); let n = 1, arr = false;
        if (r.space === 'reg') { if (this.eat('<')) { o.count = Number(this.number()); this.need('>'); } all.push(o); continue; }
        while (this.eat('[')) { arr = true; if (this.eat(']')) { n *= 0; o.open = true; continue; } n *= Number(this.number()); this.need(']'); }
        const el = /ref$/.test(r.t || '') ? 8 : Math.max(1, bits(r.t) >> 3) * vec; o.el = el; o.arr = arr; o.init = [];
        if (this.eat('=')) { let at = 0; const one = () => { if (this.eat('{')) { while (!this.eat('}')) { one(); this.eat(','); } return; } at += this.initial(o, at, el); }; one(); if (o.open) { n = at / el; } }
        o.size = n * el; o.align = o.align || el; all.push(o);
      } while (into && this.eat(','));           // in a list of parameters each has its own .param
      if (into) { this.eat(';'); all.forEach((o) => { const had = into.get(o.name); if (!had || !o.extern) { into.set(o.name, o); } }); }
      return all;
    }
    initial(o, at, el) {
      const x = this.x;
      if (/^0[fd]/i.test(x)) { this.i++; o.init.push({ at, n: el, v: BigInt('0x' + x.slice(2)) }); return el; }
      if (/^\d+\./.test(x) || ((x === '-') && /^\d+\./.test(this.v[this.i + 1]))) { const neg = this.eat('-'), v = (neg ? -1 : 1) * Number(this.word()), b = new DataView(new ArrayBuffer(8)); if (el === 4) { b.setFloat32(0, v); } else { b.setFloat64(0, v); } o.init.push({ at, n: el, v: el === 4 ? BigInt(b.getUint32(0)) : b.getBigUint64(0) }); return el; }
      if (/^\d|^-/.test(x)) { const v = this.number(); if (v !== 0n) { o.init.push({ at, n: el, v: BigInt.asUintN(el * 8, v) }); } return el; }
      let mask = null; if (/^0x/i.test(x)) { mask = this.number(); } if (x === 'generic') { this.i++; this.need('('); const r = this.initial(o, at, el); this.need(')'); return r; }
      const sym = this.word(); let off = 0n; if (this.x === '+' || this.x === '-') { off = this.number(); } if (mask !== null) { no('a masked address as initial value', { line: this.line }); } o.init.push({ at, n: el, sym, off: Number(off) }); return el;
    }
    plist() { const r = []; this.need('('); while (!this.eat(')')) { r.push(...this.variable({}, null)); this.eat(','); } return r; }
    func(entry, q) {
      this.i += 2; const line = this.line, f = { entry, line, ret: [], params: [], body: null, extern: !!q.extern }; if (this.x === '(') { f.ret = this.plist(); }
      f.name = this.word(); if (this.x === '(') { f.params = this.plist(); }
      while (this.x === '.') { const w = this.dot(); if (/^(maxntid|reqntid|minnctapersm|maxnreg|abi_preserve|abi_preserve_control)$/.test(w)) { const n = [Number(this.number())]; while (this.eat(',')) { n.push(Number(this.number())); } f[w] = n; } else if (w === 'pragma') { this.word(); this.eat(';'); } else if (w !== 'noreturn') { no('.' + w, { line }); } }
      if (this.eat(';')) { if (!this.funcs.has(f.name)) { this.funcs.set(f.name, f); } return; }
      // the body is read when a kernel needs it, so that one with something unknown does not spoil the others
      f.at = this.i; this.skip(); f.end = this.i; this.funcs.set(f.name, f);
    }
    bodyOf(f) {
      if (f.body) { return f.body; } const was = this.i; this.i = f.at; this.need('{'); const b = { ins: [], vars: new Map(), regs: new Map(), tables: new Map(), protos: new Map() }; this.stmts(b, ''); this.i = was; f.body = b; return b;
    }
    // names of .param variables are valid in their { } only: they get the block's number
    stmts(b, sc) {
      const params = new Map(); const scope = { up: b.scope, params }; b.scope = scope;
      while (!this.eat('}')) {
        const x = this.x, line = this.line; if (x === undefined) { no('} is missing'); }
        if (x === ';') { this.i++; continue; }
        if (x === '{') { this.i++; b.n = (b.n || 0) + 1; this.stmts(b, '#' + b.n); continue; }
        if (x === '.') {
          const d = this.v[this.i + 1];
          if (d === 'loc' || d === 'file') { const l = line; while (this.line === l) { this.i++; } continue; }
          if (d === 'pragma') { while (!this.eat(';')) { this.i++; } continue; }
          if (d === 'section') { this.i += 2; while (this.x !== '{') { this.i++; } this.skip(); continue; }
          this.variable({}, { get() {}, set: (n, o) => { if (o.space === 'reg') { if (o.count !== undefined) { b.regs.set(n, { t: o.t, n: o.count }); } else { b.regs.set(n, { t: o.t }); } } else if (o.space === 'param') { params.set(n, n + sc); } else { b.vars.set(n, o); } } }); continue;
        }
        if (this.v[this.i + 1] === ':') {
          this.i += 2;
          if (this.x === '.' && this.v[this.i + 1] === 'branchtargets') { this.i += 2; const t = []; do { t.push(this.word()); } while (this.eat(',')); this.need(';'); b.tables.set(x, t); continue; }
          if (this.x === '.' && this.v[this.i + 1] === 'callprototype') { this.i += 2; const ret = this.x === '(' ? this.plist() : []; this.word(); const params = this.x === '(' ? this.plist() : []; while (!this.eat(';')) { this.i++; } b.protos.set(x, { ret, params }); continue; }
          if (this.x === '.' && this.v[this.i + 1] === 'calltargets') { this.i += 2; const t = []; do { t.push(this.word()); } while (this.eat(',')); this.need(';'); b.protos.set(x, { names: t }); continue; }
          b.ins.push({ label: x, line }); continue;
        }
        b.ins.push(this.instr(b, line));
      }
      b.scope = scope.up;
    }
    instr(b, line) {
      const o = { op: '', m: [], a: [], p: null, neg: false, line };
      if (this.eat('@')) { o.neg = this.eat('!'); o.p = this.word(); }
      o.op = this.word(); while (this.eat('.')) { o.m.push(this.word()); }
      if (o.op === 'call') {
        const list = () => { const r = []; this.need('('); while (!this.eat(')')) { r.push(this.operand(b)); this.eat(','); } return r; };
        o.ret = this.x === '(' ? list() : []; this.eat(','); o.f = this.word(); o.a = this.eat(',') && this.x === '(' ? list() : []; if (this.eat(',')) { o.proto = this.word(); } this.need(';'); return o;
      }
      while (!this.eat(';')) { o.a.push(this.operand(b)); if (this.eat('|')) { o.a[o.a.length - 1].two = this.operand(b); } this.eat(','); if (this.x === undefined) { no('; is missing', { line }); } }
      o.ts = o.m.filter((w) => TYPE.test(w)); o.t = o.ts[0]; return o;
    }
    operand(b) {
      const x = this.x, line = this.line;
      if (x === '{') { this.i++; const e = []; while (!this.eat('}')) { e.push(this.operand(b)); this.eat(','); } return { k: 'v', e }; }
      if (x === '!') { this.i++; const r = this.operand(b); r.not = true; return r; }
      if (x === '[') {
        this.i++; const m = { k: 'm', base: null, off: 0 }; if (/^[-\d]/.test(this.x)) { m.off = Number(this.number()); } else { m.base = this.operand(b); if (this.x === '+' || this.x === '-') { m.off = Number(this.number()); } }
        while (this.eat(',')) { m.coord = this.operand(b); } this.need(']'); return m;
      }
      if (x === '-' && /^\d+\.|^0[fd]/i.test(this.v[this.i + 1])) { this.i++; const r = this.operand(b); return r.k === 'f' ? { k: 'f', v: -r.v } : { k: 'd', v: -r.v }; }
      if (/^0[fF][0-9a-fA-F]{8}$/.test(x)) { this.i++; return { k: 'i', f: 32, v: BigInt('0x' + x.slice(2)) }; }
      if (/^0[dD][0-9a-fA-F]{16}$/.test(x)) { this.i++; return { k: 'i', f: 64, v: BigInt('0x' + x.slice(2)) }; }
      if (/^\d+\./.test(x)) { this.i++; const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, Number(x)); return { k: 'i', f: 64, v: d.getBigUint64(0) }; }
      if (/^[-\d]/.test(x)) { return { k: 'i', v: this.number() }; }
      if (x === '(') { return { k: 'i', v: this.number() }; }
      this.i++; let n = x;
      if (n[0] === '%') { if (this.x === '.' && /^[xyzw]$/.test(this.v[this.i + 1])) { n += '.' + this.v[this.i + 1]; this.i += 2; } return { k: 'r', n }; }
      if (n === '_') { return { k: '_' }; }
      for (let s = b && b.scope; s; s = s.up) { if (s.params.has(n)) { return { k: 's', n: s.params.get(n), param: true }; } }
      if (this.x === '+' && this.v[this.i - 2] !== '[') { const off = Number(this.number()); return { k: 's', n, off }; }
      return { k: 's', n };
    }
  }

  // ---------------------------------------------------------------- one function out of a kernel and all it calls
  const SREG = /^%(tid|ntid|ctaid|nctaid|laneid|warpid|nwarpid|smid|nsmid|gridid|clock|clock_hi|clock64|lanemask_\w+|pm\d+|envreg\d+|dynamic_smem_size|total_smem_size|nodeid|sreg\w*)(\.[xyzw])?$/;
  const up = (x, a) => Math.ceil(x / a) * a;
  const LIMIT = 60000;                       // instructions after inlining

  // a pointer to a function is its number, from 1. Called through a pointer can be what has its address taken somewhere and the same parameters
  const numberOf = (M, n) => { if (!M.numbers) { M.numbers = new Map(Array.from(M.funcs.keys(), (k, i) => [k, i + 1])); } return M.numbers.get(n); };
  function pointed(M) {
    if (M.pointed) { return M.pointed; } const r = new Set(), see = (n) => { const f = M.funcs.get(n); if (f && !f.entry && f.at !== undefined) { r.add(n); } }, look = (a) => { if (!a) { return; } if (a.k === 's') { see(a.n); } else if (a.k === 'v') { a.e.forEach(look); } else if (a.k === 'm') { look(a.base); } };
    const vars = (m) => m.forEach((v) => v.init.forEach((i) => { if (i.sym !== undefined) { see(i.sym); } })); vars(M.vars);
    M.funcs.forEach((f) => { if (f.at === undefined) { return; } let B; try { B = M.bodyOf(f); } catch (e) { if (!(e instanceof Unsup)) { throw e; } return; } vars(B.vars); B.ins.forEach((x) => { if (x.a && x.op !== 'call') { x.a.forEach(look); } }); }); return (M.pointed = r);
  }

  let TEX = null;
  function flat(M, kernel) { const fn = flatten(M, kernel, false); return fn.warp ? flatten(M, kernel, true) : fn; }
  const WARP = /^(shfl|vote|match|redux)$/, GIVE_UP = 65536;      // rounds after which a warp that can never be complete goes on
  function flatten(M, kernel, warps) {
    const K = M.funcs.get(kernel); if (!K || !K.entry) { no('there is no kernel ' + kernel); } if (K.at === undefined) { no(kernel + ' is declared only'); }
    const fn = { name: kernel, params: [], paramSize: 0, blocks: [], regs: new Map(), shared: 0, sharedAlign: 16, stack: 0, reqd: K.reqntid || null, printf: false, syms: new Set() };
    K.params.forEach((p) => { fn.paramSize = up(fn.paramSize, p.align || p.el); fn.params.push({ name: p.name, off: fn.paramSize, size: p.size }); fn.paramSize += p.size; });
    const shared = new Map(), slots = new Map(); let copies = 0, count = 0;
    const sharedAt = (v) => { if (!shared.has(v)) { if (v.open || v.size === 0) { shared.set(v, -1); } else { fn.shared = up(fn.shared, v.align); shared.set(v, fn.shared); fn.shared += v.size; } } return shared.get(v); };
    const dyn = [];
    const block = () => { const b = { ins: [], term: null }; fn.blocks.push(b); return fn.blocks.length - 1; };
    const slot = (name, off, t) => {                 // a .param of a call: a register for each offset
      const w = bits(t), k = name + '+' + off, had = slots.get(k); if (had && had !== w) { no('a parameter of a call is written and read in different sizes'); } slots.set(k, w);
      const r = '%param:' + k; if (!fn.regs.has(r)) { fn.regs.set(r, w === 8 ? 'b16' : 'b' + w); } return { k: 'r', n: r };
    };

    // emits f into block `cur`; ret goes to block `after`. -> nothing
    function put(f, cur, after, argOf, stack) {
      if (stack.includes(f.name)) { no('recursion (' + f.name + ')'); }
      const B = (f.of || M).bodyOf(f), id = stack.length ? '@' + (++copies) : '', vars = new Map(), labels = new Map(); stack = stack.concat(f.name);
      const reg = (n) => {
        const r = n + id; if (fn.regs.has(r)) { return r; } let d = B.regs.get(n); if (!d) { const m = /^(%[A-Za-z_$][\w$]*?)(\d+)$/.exec(n); if (m) { for (const q of B.regs.keys()) { if (n.startsWith(q) && B.regs.get(q).n !== undefined && /^\d+$/.test(n.slice(q.length)) && +n.slice(q.length) < B.regs.get(q).n) { d = B.regs.get(q); break; } } } }
        if (!d) { no('the register ' + n + ' is not declared', { line: f.line }); } if (d.t === 'b128' || d.t === 'u128' || d.t === 's128') { no('128-bit registers'); } fn.regs.set(r, d.t); return r;
      };
      // a name -> {k: 'sym'} (address in global or constant memory), {k: 'at', space, off}
      const sym = (n, off, line) => {
        const v = B.vars.get(n) || M.vars.get(n); off = off || 0;
        if (v) {
          if (v.space === 'shared') { const at = sharedAt(v); if (at < 0) { const x = { k: 'at', space: 'shared', off, dyn: true }; dyn.push(x); return x; } return { k: 'at', space: 'shared', off: at + off }; }
          if (v.space === 'local') { if (!vars.has(n)) { fn.stack = up(fn.stack, Math.max(v.align, 8)); vars.set(n, fn.stack); fn.stack += v.size; } return { k: 'at', space: 'local', off: vars.get(n) + off }; }
          if (v.space === 'global' || v.space === 'const') { if (B.vars.has(n) && !M.vars.has(n)) { M.vars.set(n, v); } fn.syms.add(n); return { k: 'sym', n, off }; }
        }
        if (f.entry) { const p = fn.params.find((q) => q.name === n); if (p) { return { k: 'at', space: 'param', off: p.off + off }; } }
        if (M.funcs.has(n)) { return { k: 'i', v: BigInt(numberOf(M, n)) }; }
        return no('the name ' + n + ' is not known', { line });
      };
      const conv = (a, line) => {
        if (a.k === 'r') { if (SREG.test(a.n)) { return { k: 'sr', n: a.n.slice(1) }; } const r = { k: 'r', n: reg(a.n) }; if (a.not) { r.not = true; } if (a.two) { r.two = conv(a.two, line); } return r; }
        if (a.k === 's') { return sym(a.n, a.off, line); }
        if (a.k === 'v') { return { k: 'v', e: a.e.map((y) => conv(y, line)) }; }
        if (a.k === 'm') { const r = { k: 'm', base: a.base ? conv(a.base, line) : null, off: a.off }; if (a.coord) { r.coord = conv(a.coord, line); } return r; }
        return a;
      };
      const at = (l, line) => { if (!labels.has(l)) { labels.set(l, block()); } if (!B.ins.some((q) => q.label === l)) { no('the label ' + l + ' is missing', { line }); } return labels.get(l); };
      const end = (t) => { if (cur !== null) { fn.blocks[cur].term = t; } cur = null; };
      const branch = (x, to) => { if (x.p) { const n = block(); end({ k: 'if', p: reg(x.p), neg: x.neg, a: to, b: n }); cur = n; } else { end({ k: 'br', to }); } };
      const cond = (x, body) => { if (!x.p) { body(); return; } const t = block(), n = block(); end({ k: 'if', p: reg(x.p), neg: x.neg, a: t, b: n }); cur = t; body(); end({ k: 'br', to: n }); cur = n; };
      const paramName = (a) => { if (a.k !== 's') { return null; } if (a.param) { return stack.length + ':' + id + ':' + a.n; } const m = argOf && argOf.get(a.n); return m === undefined ? null : m; };
      const I = (v) => ({ k: 'i', v: BigInt(v) }), fresh = (t) => { const n = '%w:' + fn.regs.size; fn.regs.set(n, t); return { k: 'r', n }; }, emit = (o, m, a, line, more) => { const ts = m.filter((w) => TYPE.test(w)); fn.blocks[cur].ins.push(Object.assign({ op: o, m, ts, t: ts[0], a, p: null, neg: false, line }, more)); };
      // publishes `value` at `site` (0: bar.sync) until the lanes of `mask` are there. -> registers: lanes here, those whose value is not 0, those with my value
      const wait = (site, value, mask, x) => {
        const who = fresh('b32'), yes = fresh('b32'), other = fresh('b32'), same = fresh('b32'), left = fresh('b32'), ok = fresh('pred'), L = x.line; if (mask && mask.k === 'r') { const m = fresh('b32'); emit('mov', ['b32'], [m, mask], L); mask = m; }
        emit('mov', ['b32'], [left, I(GIVE_UP)], L); const again = block(), look = block(), on = block(); end({ k: 'br', to: again }); cur = again; emit('wpub', [], [value || I(0)], L, { site }); end({ k: 'bar', to: look }); fn.barrier = true; cur = look;
        if (site) { emit('wscan', [], [{ k: 'v', e: [who, yes, other, same] }], L, { site, low: !mask }); if (mask) { emit('and', ['b32'], [other, other, mask], L); } } else { emit('wany', [], [other], L); }
        emit('sub', ['s32'], [left, left, I(1)], L); const late = fresh('pred'); emit('setp', ['eq', 's32'], [late, left, I(0)], L); emit('setp', ['eq', 'or', 's32'], [ok, other, I(0), late], L); end({ k: 'if', p: ok.n, neg: false, a: on, b: again }); cur = on; return { who, yes, same };
      };
      const warpOp = (x) => {
        const L = x.line, a = x.a.map((y) => conv(y, L)), sync = x.m.includes('sync'), site = (fn.sites = (fn.sites || 0) + 1); if (site > 4094) { no('too many warp operations', x); }
        const b32 = (o, t) => { const v = fresh('b32'); if (t === 'pred') { emit('selp', ['b32'], [v, I(1), I(0), o], L); } else { emit('mov', ['b32'], [v, o], L); } return v; }, both = (p, q) => { const r = fresh('b32'); emit('and', ['b32'], [r, p, q], L); return r; };
        if (x.op === 'bar') { wait(site, null, a[0], x); return; }
        if (x.op === 'shfl') {
          const d = a[0], v = b32(a[1]), mode = x.m.find((w) => /^(up|down|bfly|idx)$/.test(w)); wait(site, v, sync ? a[4] : null, x); if (x.t !== 'b32') { no('shfl.' + x.t, x); }
          const t = () => fresh('b32'), lane = t(), c = t(), mask = t(), b = t(), low = t(), high = t(), j = t(), n = t(), q = fresh('pred'); emit('mov', ['u32'], [lane, { k: 'sr', n: 'laneid' }], L); emit('mov', ['b32'], [c, a[3]], L); emit('bfe', ['u32'], [mask, c, I(8), I(5)], L); emit('and', ['b32'], [c, c, I(31)], L); emit('and', ['b32'], [b, a[2], I(31)], L);
          emit('and', ['b32'], [low, lane, mask], L); emit('xor', ['b32'], [n, mask, I(31)], L); emit('and', ['b32'], [high, c, n], L); emit('or', ['b32'], [high, high, low], L);
          if (mode === 'up') { emit('sub', ['s32'], [j, lane, b], L); emit('setp', ['ge', 's32'], [q, j, low], L); } else { if (mode === 'down') { emit('add', ['s32'], [j, lane, b], L); } else if (mode === 'bfly') { emit('xor', ['b32'], [j, lane, b], L); } else { emit('and', ['b32'], [j, b, n], L); emit('or', ['b32'], [j, j, low], L); } emit('setp', ['le', 's32'], [q, j, high], L); }
          emit('selp', ['b32'], [j, j, lane, q], L); emit('wget', [], [{ k: 'r', n: d.n }], L, { lane: j, site }); if (d.two) { emit('mov', ['pred'], [d.two, q], L); } return;
        }
        if (x.op === 'vote') {
          const ballot = x.m.includes('ballot'), v = b32(a[1], 'pred'), w = wait(site, v, sync ? a[2] : null, x), who = sync ? both(w.who, a[2]) : w.who, yes = both(who, w.yes); if (ballot) { emit('mov', ['b32'], [a[0], yes], L); return; }
          if (x.m.includes('any')) { emit('setp', ['ne', 'b32'], [a[0], yes, I(0)], L); return; } const all = x.m.includes('all') ? a[0] : fresh('pred'); emit('setp', ['eq', 'b32'], [all, yes, who], L); if (x.m.includes('uni')) { emit('setp', ['eq', 'or', 'b32'], [a[0], yes, I(0), all], L); } return;
        }
        if (x.op === 'redux') {
          const o = x.m.find((w) => /^(add|min|max|and|or|xor)$/.test(w)), t = x.t, v = b32(a[1]), w = wait(site, v, a[2], x), who = both(w.who, a[2]), sum = fresh('b32'), j = fresh('b32'), one = fresh('b32'), q = fresh('pred'), m = (n) => emit(o, [t], [sum, sum, n], L);
          emit('mov', ['b32'], [sum, o === 'add' || o === 'xor' ? I(0) : v], L); emit('mov', ['b32'], [j, I(0)], L); const turn = block(), take = block(), next = block(), on = block(); end({ k: 'br', to: turn }); cur = turn;
          emit('shr', ['u32'], [one, who, j], L); emit('and', ['b32'], [one, one, I(1)], L); emit('setp', ['ne', 's32'], [q, one, I(0)], L); end({ k: 'if', p: q.n, neg: false, a: take, b: next }); cur = take; emit('wget', [], [one], L, { lane: j, site }); m(one); end({ k: 'br', to: next });
          cur = next; const more = fresh('pred'); emit('add', ['s32'], [j, j, I(1)], L); emit('setp', ['lt', 's32'], [more, j, I(32)], L); end({ k: 'if', p: more.n, neg: false, a: turn, b: on }); cur = on; emit('mov', ['b32'], [a[0], sum], L); return;
        }
        // match: lanes with my value; 64 bits in two goes
        let who, same; const go = (v, s) => { const w = wait(s, v, a[2], x); who = both(w.who, a[2]); same = same ? both(same, w.same) : both(w.same, a[2]); };
        if (x.t === 'b64') { const lo = fresh('b32'), hi = fresh('b32'); emit('mov', ['b64'], [{ k: 'v', e: [lo, hi] }, a[1]], L); go(lo, site); go(hi, ++fn.sites); } else { go(b32(a[1]), site); }
        if (x.m.includes('any')) { emit('mov', ['b32'], [a[0], same], L); return; } const q = fresh('pred'); emit('setp', ['eq', 'b32'], [q, same, who], L); emit('selp', ['b32'], [{ k: 'r', n: a[0].n }, same, I(0), q], L); if (a[0].two) { emit('mov', ['pred'], [a[0].two, q], L); }
      };
      // bar.red: a barrier that counts. Two hidden numbers in shared memory: threads for which p holds, threads that are here
      const countBar = (x) => {
        const L = x.line, a = x.a.map((y) => conv(y, L)); if (fn.counts === undefined) { fn.shared = up(fn.shared, 8); fn.counts = fn.shared; fn.shared += 8; }
        const cell = (i) => ({ k: 'm', base: null, off: fn.counts + i * 4 }), sync = () => { if (warps) { wait(0, null, null, x); } else { const n = block(); end({ k: 'bar', to: n }); cur = n; } fn.barrier = true; }, v = fresh('b32'), yes = fresh('b32'), all = fresh('b32');
        emit('selp', ['b32'], [v, I(1), I(0), a[a.length - 1]], L); [0, 1].forEach((i) => emit('st', ['shared', 'u32'], [cell(i), I(0)], L)); sync(); emit('red', ['shared', 'add', 'u32'], [cell(0), v], L); emit('red', ['shared', 'add', 'u32'], [cell(1), I(1)], L); sync();
        emit('ld', ['shared', 'u32'], [yes, cell(0)], L); emit('ld', ['shared', 'u32'], [all, cell(1)], L); sync(); if (x.m.includes('popc')) { emit('mov', ['b32'], [a[0], yes], L); } else if (x.m.includes('and')) { emit('setp', ['eq', 's32'], [a[0], yes, all], L); } else { emit('setp', ['ne', 's32'], [a[0], yes, I(0)], L); }
      };
      // compare and swap of 1 or 2 bytes, in the word that holds them
      const smallCas = (x) => {
        const L = x.line, [d, m, c0, z0] = x.a.map((y) => conv(y, L)), t = x.t, mask = bits(t) === 8 ? 255 : 65535, sp = x.m.filter((w) => w === 'global' || w === 'shared'), R = () => fresh('b32'), u = (o) => { const v = R(); emit('cvt', ['u32', 'u16'], [v, o], L); emit('and', ['b32'], [v, v, I(mask)], L); return v; };
        if (!x.m.includes('cas')) { no('atomic operations on ' + bits(t) + ' bits', x); } const p = fresh('b64'), w = fresh('b64'), low = R(), s = R(), hole = R(), c = u(c0), z = u(z0), old = R(), was = R(), want = R(), q = fresh('pred'); if (m.base) { emit('mov', ['b64'], [p, m.base], L); emit('add', ['s64'], [p, p, I(m.off)], L); } else { emit('mov', ['b64'], [p, I(m.off)], L); }
        emit('and', ['b64'], [w, p, I(-4)], L); emit('cvt', ['u32', 'u64'], [low, p], L); emit('and', ['b32'], [s, low, I(3)], L); emit('shl', ['b32'], [s, s, I(3)], L); emit('shl', ['b32'], [hole, I(mask), s], L); emit('not', ['b32'], [hole, hole], L); emit('shl', ['b32'], [z, z, s], L); const at = { k: 'm', base: w, off: 0 };
        emit('ld', sp.concat('u32'), [old, at], L); const turn = block(), go = block(), again = block(), on = block(); end({ k: 'br', to: turn }); cur = turn; emit('shr', ['u32'], [was, old, s], L); emit('and', ['b32'], [was, was, I(mask)], L); emit('setp', ['eq', 's32'], [q, was, c], L); end({ k: 'if', p: q.n, neg: false, a: go, b: on });
        cur = go; const got = R(), ok = fresh('pred'); emit('and', ['b32'], [want, old, hole], L); emit('or', ['b32'], [want, want, z], L); emit('atom', sp.concat('cas', 'b32'), [got, at, old, want], L); emit('setp', ['eq', 's32'], [ok, got, old], L); end({ k: 'if', p: ok.n, neg: false, a: on, b: again }); cur = again; emit('mov', ['b32'], [old, got], L); end({ k: 'br', to: turn });
        cur = on; if (d.k !== '_') { emit('cvt', ['u16', 'u32'], [d, was], L); }
      };
      // textures and surfaces: the functions of ptx_tex.js, put here
      const library = (name, args, line) => {
        if (!TEX) { TEX = parse(TexSource); TEX.funcs.forEach((g) => { g.of = TEX; }); } const g = TEX.funcs.get(name), map = new Map(), nm = '%tex' + (++copies) + ':';
        g.params.forEach((p, i) => { const t = 'b' + p.el * 8; map.set(p.name, nm + i); emit('mov', [t], [slot(nm + i, 0, t), args[i]], line); }); g.ret.forEach((p) => map.set(p.name, nm + 'r')); const n = block(); put(g, cur, n, map, stack); cur = n; return nm + 'r';
      };
      const texture = (x) => {
        const L = x.line, store = x.op === 'sust' || x.op === 'sured', m = conv(store ? x.a[0] : x.a[1], L), h = fresh('b64'), G = x.m.find((w) => /^(a?[123]d|a?cube|2dms|a2dms)$/.test(w)), lay = !!G && G[0] === 'a', dims = G ? +G.replace('a', '')[0] : 0;
        if (m.base.k === 'sym') { emit('ld', ['global', 'b64'], [h, { k: 'm', base: m.base, off: 0 }], L); } else { emit('mov', ['b64'], [h, m.base], L); }          // a texture reference is a variable that holds the address
        if (x.op === 'txq' || x.op === 'suq') { if (x.m.includes('level')) { no('txq.level', x); } if (x.m.includes('num_mipmap_levels')) { emit('ld', ['global', 'b32'], [conv(x.a[0], L), { k: 'm', base: h, off: 64 }], L); return; } const k = ['width', 'height', 'depth'].findIndex((w) => x.m.includes(w)); if (k < 0) { no(x.op + '.' + x.m.join('.'), x); } emit('ld', ['global', 'b32'], [conv(x.a[0], L), { k: 'm', base: h, off: 8 + k * 4 }], L); return; }
        if (/ms$/.test(G)) { no('a texture with several samples', x); } const c = m.coord.k === 'v' ? m.coord.e : [m.coord], layer = lay ? c[0] : I(-1), q = (i) => c[i + (lay ? 1 : 0)];
        if (x.op === 'tex' || x.op === 'tld4') {
          if (x.a[0].two) { emit('setp', ['eq', 's32'], [conv(x.a[0].two, L), I(0), I(0)], L); } const d = conv(x.a[0], L), e = d.k === 'v' ? d.e : [d], list = (y) => { const z = conv(y, L); return z.k === 'v' ? z.e : [z]; }; let r, lod = null;
          if (x.m.includes('level')) { lod = conv(x.a[2], L); } else if (x.m.includes('grad')) { if (/cube/.test(G)) { no('tex.grad of a cube', x); } const p = list(x.a[2]), s = list(x.a[3]), o = (z, i) => (i < dims ? z[i] : I(0)); lod = slot(library('fa_grad', [h, I(dims), o(p, 0), o(p, 1), o(p, 2), o(s, 0), o(s, 1), o(s, 2)], L), 0, 'b32'); }
          const read = (dd, y, u, v, w) => (lod ? library('fa_lod', [h, I(dd), y, u, v, w, lod], L) : library('fa_tex', [h, I(dd), y, u, v, w], L));
          if (x.op === 'tld4') { r = library('fa_gather', [h, I('rgba'.indexOf(x.m.find((w) => /^[rgba]$/.test(w)))), layer, q(0), q(1)], L); } else if (/cube/.test(G)) {
            const f = library('fa_cube', [h, layer, q(0), q(1), q(2)], L); r = read(2, slot(f, 0, 'b32'), slot(f, 4, 'b32'), slot(f, 8, 'b32'), I(0));
          } else if (x.ts[1] === 's32') { if (lod) { no('a level of an integer place', x); } r = library('fa_fetch', [h, q(0), dims > 1 ? q(1) : I(0), lay ? layer : dims > 2 ? q(2) : I(0)], L); } else { r = read(dims, layer, q(0), dims > 1 ? q(1) : I(0), dims > 2 ? q(2) : I(0)); }
          e.forEach((y, i) => { if (y.k !== '_') { emit('mov', ['b32'], [y, slot(r, i * 4, 'b32')], L); } }); return;
        }
        const place = () => [h, q(0), dims > 1 ? q(1) : I(0), lay ? layer : dims > 2 ? q(2) : I(0)], clamp = I(x.m.includes('clamp') ? 1 : 0);
        if (x.op === 'sust' && x.m.includes('p')) { const v = conv(x.a[1], L), e = v.k === 'v' ? v.e : [v], g = (i) => (e[i] && e[i].k !== '_' ? e[i] : I(0)); library('fa_store', place().concat(clamp, g(0), g(1), g(2), g(3)), L); return; }
        if (!x.m.includes('b')) { no(x.op + '.p', x); } const v = conv(store ? x.a[1] : x.a[0], L), e = v.k === 'v' ? v.e : [v], t = x.t, w = bits(t) >> 3, at = fresh('b64'), ok = fresh('pred');
        emit('mov', ['b64'], [at, slot(library('fa_surf', place().concat(I(w * e.length), clamp), L), 0, 'b64')], L); emit('setp', ['ne', 's64'], [ok, at, I(0)], L);
        if (x.op === 'sured') { emit('red', ['global', x.m.find((y) => /^(add|min|max|and|or)$/.test(y)), t], [{ k: 'm', base: at, off: 0 }, e[0]], L, { p: ok.n }); return; }
        e.forEach((y, i) => { if (y.k === '_') { return; } const mem = { k: 'm', base: at, off: i * w }; if (store) { emit('st', ['global', t], [mem, y], L, { p: ok.n }); } else { emit('mov', ['b' + Math.max(16, bits(t))], [y, I(0)], L); emit('ld', ['global', t], [y, mem], L, { p: ok.n }); } });
      };
      for (const x of B.ins) {
        if (x.label !== undefined) { const t = at(x.label); if (cur !== null) { end({ k: 'br', to: t }); } cur = t; continue; }
        if (cur === null) { continue; }              // after a jump, without a label: never reached
        if (++count > LIMIT) { no('the kernel is too large'); }
        const op = x.op;
        if (op === 'bra') { branch(x, at(x.a[0].n, x.line)); continue; }
        if (op === 'brx') { const t = B.tables.get(x.a[1].n); if (!t) { no('brx without a table', x); } end({ k: 'sw', r: reg(x.a[0].n), to: t.map((l) => at(l, x.line)) }); continue; }
        if (op === 'ret') { branch(x, after); continue; }
        if (op === 'exit' || op === 'trap') { if (!fn.exit) { fn.exit = block(); fn.blocks[fn.exit].term = { k: 'ret' }; } branch(x, fn.exit); continue; }
        if ((op === 'bar' || op === 'barrier') && x.m.includes('red')) { cond(x, () => countBar(x)); continue; }
        if (op === 'atom' && bits(x.t) < 32) { cond(x, () => smallCas(x)); continue; }
        if (WARP.test(op) || (op === 'bar' && x.m[0] === 'warp')) { fn.warp = true; if (warps) { cond(x, () => warpOp(x)); continue; } if (op !== 'bar') { continue; } }
        if (warps && (op === 'bar' || op === 'barrier') && !x.m.includes('arrive')) { cond(x, () => wait(0, null, null, x)); continue; }
        if (op === 'bar' || op === 'barrier') { if (x.m.includes('arrive')) { no(op + '.' + x.m.join('.'), x); } cond(x, () => { const n = block(); end({ k: 'bar', to: n }); cur = n; }); fn.barrier = true; continue; }
        if (op === 'call') {
          if (x.f === 'vprintf' || x.f === '__assertfail' || x.f === 'malloc' || x.f === 'free') {
            if (x.f !== 'vprintf' && x.f !== '__assertfail') { no(x.f + '() in a kernel', x); }
            const nm = x.a.map(paramName), g = (i, t) => slot(nm[i], 0, t || 'b64');
            cond(x, () => {
              if (x.f === 'vprintf') { fn.printf = true; fn.blocks[cur].ins.push({ op: 'printf', m: [], ts: [], a: [g(0), g(1)], line: x.line, p: null }); if (x.ret.length) { fn.blocks[cur].ins.push({ op: 'mov', m: ['b32'], ts: ['b32'], t: 'b32', a: [slot(paramName(x.ret[0]), 0, 'b32'), { k: 'i', v: 1n }], p: null, line: x.line }); } } else { fn.printf = true; fn.blocks[cur].ins.push({ op: 'assert', m: [], ts: [], a: [g(0), g(1), g(2, 'b32'), g(3)], line: x.line, p: null }); if (!fn.exit) { fn.exit = block(); fn.blocks[fn.exit].term = { k: 'ret' }; } end({ k: 'br', to: fn.exit }); cur = block(); }
            });
            continue;
          }
          const into = (g) => { const map = new Map(); g.params.forEach((p, i) => map.set(p.name, paramName(x.a[i]))); g.ret.forEach((p, i) => map.set(p.name, paramName(x.ret[i]))); const n = block(); put(g, cur, n, map, stack); cur = n; };
          if (x.f[0] === '%') {
            const pr = B.protos.get(x.proto); if (!pr) { no('a call through a pointer without a prototype', x); } const like = (l, k) => l.length === k.length && l.every((p, i) => p.size === k[i].size), names = (pr.names || Array.from(pointed(M))).filter((n) => { const g = M.funcs.get(n); return g && g.at !== undefined && !stack.includes(n) && (pr.names || (like(g.params, pr.params) && like(g.ret, pr.ret))); });
            cond(x, () => {
              const to = fresh('b64'), done = block(); emit('mov', ['b64'], [to, conv({ k: 'r', n: x.f }, x.line)], x.line);
              names.forEach((n) => { const q = fresh('pred'), yes = block(), other = block(); emit('setp', ['eq', 's64'], [q, to, I(numberOf(M, n))], x.line); end({ k: 'if', p: q.n, neg: false, a: yes, b: other }); cur = yes; into(M.funcs.get(n)); end({ k: 'br', to: done }); cur = other; });
              emit('ld', ['global', 'u32'], [fresh('b32'), { k: 'm', base: null, off: 0xfffffff0 }], x.line); if (!fn.exit) { fn.exit = block(); fn.blocks[fn.exit].term = { k: 'ret' }; } end({ k: 'br', to: fn.exit }); cur = done;      // no function there, or recursion: a wrong address, error 700
            }); continue;
          }
          const g = M.funcs.get(x.f); if (!g) { no('a call of the unknown function ' + x.f, x); } if (g.at === undefined) { no('the function ' + x.f + ' is not in this program', x); }
          cond(x, () => into(g)); continue;
        }
        if ((op === 'ld' || op === 'st') && x.m.includes('param')) {
          const mem = op === 'ld' ? x.a[1] : x.a[0], val = op === 'ld' ? x.a[0] : x.a[1], t = x.t, name = mem.base ? paramName(mem.base) : null;
          if (name) {
            const e = val.k === 'v' ? val.e : [val]; e.forEach((y, i) => { if (y.k === '_') { return; } const s = slot(name, mem.off + i * (bits(t) >> 3), t), v = conv(y, x.line), small = bits(t) === 8; fn.blocks[cur].ins.push({ op: small ? 'cvt' : 'mov', m: small ? [op === 'ld' ? 'u16' : 'u8', 'u8'] : ['b' + bits(t)], ts: small ? [op === 'ld' ? 'u16' : 'u8', 'u8'] : ['b' + bits(t)], t: small ? 'u8' : 'b' + bits(t), a: op === 'ld' ? [v, s] : [s, v], p: x.p ? reg(x.p) : null, neg: x.neg, line: x.line }); }); continue;
          }
          if (!f.entry) { no('a parameter that is not at a fixed place', x); }
        }
        if (/^(tex|txq|sust|suld|sured|suq|tld4)$/.test(op)) { cond(x, () => texture(x)); continue; }
        if (/^istypep$/.test(op)) { no(op, x); }
        if (/^(pragma|nop|prefetch|prefetchu|nanosleep|discard|applypriority)$/.test(op)) { continue; }
        fn.blocks[cur].ins.push({ op, m: x.m, ts: x.ts, t: x.t, a: x.a.map((a) => conv(a, x.line)), p: x.p ? reg(x.p) : null, neg: x.neg, line: x.line });
      }
      if (cur !== null) { end({ k: 'br', to: after }); }
    }
    const first = block(), last = block(); fn.blocks[last].term = { k: 'ret' }; put(K, first, last, null, []);
    fn.shared = up(fn.shared, 16); dyn.forEach((x) => { x.off += fn.shared; }); fn.dyn = dyn.length > 0; fn.stack = up(fn.stack, 16);
    tidy(fn); return fn;
  }

  const succ = (t) => (t.k === 'br' || t.k === 'bar' ? [t.to] : t.k === 'if' ? [t.a, t.b] : t.k === 'sw' ? t.to : []);
  // empty blocks that only jump are passed over, blocks with one way in join the one before, the unreachable goes
  function tidy(fn) {
    const B = fn.blocks, hop = (i) => { const seen = new Set(); while (!B[i].ins.length && B[i].term.k === 'br' && !seen.has(i)) { seen.add(i); i = B[i].term.to; } return i; };
    const re = (t) => { if (t.k === 'br' || t.k === 'bar') { t.to = hop(t.to); } else if (t.k === 'if') { t.a = hop(t.a); t.b = hop(t.b); } else if (t.k === 'sw') { t.to = t.to.map(hop); } };
    B.forEach((b) => { if (!b.term) { b.term = { k: 'ret' }; } }); B.forEach((b) => { re(b.term); if (b.term.k === 'if' && b.term.a === b.term.b) { b.term = { k: 'br', to: b.term.a }; } });
    const live = new Set(), ins = new Map(), walk = [0]; live.add(0); while (walk.length) { const i = walk.pop(); succ(B[i].term).forEach((j) => { ins.set(j, (ins.get(j) || 0) + 1); if (!live.has(j)) { live.add(j); walk.push(j); } }); }
    live.forEach((i) => { while (live.has(i) && B[i].term.k === 'br' && ins.get(B[i].term.to) === 1 && B[i].term.to !== i && B[i].term.to !== 0) { const j = B[i].term.to; B[i].ins = B[i].ins.concat(B[j].ins); B[i].term = B[j].term; live.delete(j); } });
    const ids = Array.from(live).sort((a, b) => a - b), map = new Map(ids.map((x, i) => [x, i])), m = (x) => map.get(x);
    fn.blocks = ids.map((i) => B[i]); fn.blocks.forEach((b) => { const t = b.term; if (t.k === 'br' || t.k === 'bar') { t.to = m(t.to); } else if (t.k === 'if') { t.a = m(t.a); t.b = m(t.b); } else if (t.k === 'sw') { t.to = t.to.map(m); } });
    fn.segs = [0]; fn.blocks.forEach((b) => { if (b.term.k === 'bar' && !fn.segs.includes(b.term.to)) { fn.segs.push(b.term.to); } });
  }

  // ---------------------------------------------------------------- what an instruction reads and writes
  const NODST = new Set(['wpub', 'st', 'printf', 'assert', 'membar', 'fence', 'red']);
  function defs(x) { if (NODST.has(x.op) || !x.a.length) { return []; } const d = x.a[0], r = []; const add = (o) => { if (o.k === 'r') { r.push(o.n); if (o.two && o.two.k === 'r') { r.push(o.two.n); } } else if (o.k === 'v') { o.e.forEach(add); } }; add(d); return r; }
  function uses(x) { const r = []; const add = (o) => { if (!o) { return; } if (o.k === 'r') { r.push(o.n); } else if (o.k === 'v') { o.e.forEach(add); } else if (o.k === 'm') { add(o.base); } }; (NODST.has(x.op) ? x.a : x.a.slice(1)).forEach(add); if (x.lane) { add(x.lane); } if (x.p) { r.push(x.p); } return r; }
  function liveness(fn) {
    const B = fn.blocks, gen = [], kill = [], In = B.map(() => new Set()); B.forEach((b, i) => { const g = new Set(), k = new Set(); b.ins.forEach((x) => { uses(x).forEach((r) => { if (!k.has(r)) { g.add(r); } }); const d = defs(x); if (x.p) { d.forEach((r) => { if (!k.has(r)) { g.add(r); } }); } else { d.forEach((r) => k.add(r)); } }); const t = b.term, r = t.k === 'if' ? t.p : t.k === 'sw' ? t.r : null; if (r && !k.has(r)) { g.add(r); } gen[i] = g; kill[i] = k; In[i] = new Set(g); });
    for (let again = true; again;) { again = false; for (let i = B.length - 1; i >= 0; i--) { succ(B[i].term).forEach((j) => In[j].forEach((r) => { if (!kill[i].has(r) && !In[i].has(r)) { In[i].add(r); again = true; } })); } }
    return In;
  }

  // ---------------------------------------------------------------- structure
  // -> [ {k:'ins', x}, {k:'block', id, body}, {k:'loop', id, body}, {k:'br', id}, {k:'if', p, neg, a, b}, {k:'sw', r, to: [body]}, {k:'ret'}, {k:'bar', to} ]; a br to a loop goes on with it, a br to a block leaves it
  function tree(fn, entry) {
    const B = fn.blocks, next = (i) => (B[i].term.k === 'bar' ? [] : succ(B[i].term)), order = [], state = new Map(), stack = [[entry, 0]]; state.set(entry, 1);
    while (stack.length) { const s = stack[stack.length - 1], n = next(s[0]); if (s[1] < n.length) { const j = n[s[1]++]; if (!state.has(j)) { state.set(j, 1); stack.push([j, 0]); } } else { order.push(s[0]); stack.pop(); } }
    order.reverse(); const rpo = new Map(order.map((x, i) => [x, i])), preds = new Map(order.map((x) => [x, []])); order.forEach((i) => new Set(next(i)).forEach((j) => preds.get(j).push(i)));
    const idom = new Map([[entry, entry]]); for (let again = true; again;) { again = false; for (const i of order) { if (i === entry) { continue; } let d = null; for (const p of preds.get(i)) { if (!idom.has(p)) { continue; } if (d === null) { d = p; continue; } let a = p, b = d; while (a !== b) { while (rpo.get(a) > rpo.get(b)) { a = idom.get(a); } while (rpo.get(b) > rpo.get(a)) { b = idom.get(b); } } d = a; } if (idom.get(i) !== d) { idom.set(i, d); again = true; } } }
    const dom = (a, b) => { for (;;) { if (a === b) { return true; } if (b === entry) { return false; } b = idom.get(b); } }, back = (s, t) => rpo.get(t) <= rpo.get(s);
    for (const i of order) { for (const j of next(i)) { if (back(i, j) && !dom(j, i)) { return dispatch(fn, order); } } }
    const loop = new Set(), merge = new Set(), kids = new Map(order.map((x) => [x, []])); order.forEach((i) => { if (i !== entry) { kids.get(idom.get(i)).push(i); } let fwd = 0; preds.get(i).forEach((p) => { if (back(p, i)) { loop.add(i); } else { fwd += next(p).filter((y) => y === i).length; } }); if (fwd > 1) { merge.add(i); } });
    const go = (s, t) => (back(s, t) ? [{ k: 'br', id: 'L' + t }] : merge.has(t) ? [{ k: 'br', id: 'B' + t }] : doTree(t));
    function within(x, ys) {
      if (ys.length) { return [{ k: 'block', id: 'B' + ys[0], body: within(x, ys.slice(1)) }].concat(doTree(ys[0])); }
      const b = B[x], t = b.term, r = b.ins.map((y) => ({ k: 'ins', x: y }));
      if (t.k === 'br') { return r.concat(go(x, t.to)); } if (t.k === 'if') { r.push({ k: 'if', p: t.p, neg: t.neg, a: go(x, t.a), b: go(x, t.b) }); return r; } if (t.k === 'sw') { r.push({ k: 'sw', r: t.r, to: t.to.map((j) => go(x, j)) }); return r; }
      r.push(t.k === 'bar' ? { k: 'bar', to: t.to } : { k: 'ret' }); return r;
    }
    function doTree(x) { const ys = kids.get(x).filter((y) => merge.has(y)).sort((a, b) => rpo.get(b) - rpo.get(a)), body = within(x, ys); return loop.has(x) ? [{ k: 'loop', id: 'L' + x, body }] : body; }
    return doTree(entry);
  }
  // jumps into the middle of a loop: a loop around a switch over the number of the block
  function dispatch(fn, order) {
    const B = fn.blocks, num = new Map(order.map((x, i) => [x, i])), goto = (j) => [{ k: 'pc', v: num.get(j) }, { k: 'br', id: 'D' }];
    fn.regs.set('%pc', 'b32'); const bodies = order.map((i) => { const t = B[i].term, r = B[i].ins.map((x) => ({ k: 'ins', x })); if (t.k === 'br') { return r.concat(goto(t.to)); } if (t.k === 'if') { r.push({ k: 'if', p: t.p, neg: t.neg, a: goto(t.a), b: goto(t.b) }); return r; } if (t.k === 'sw') { r.push({ k: 'sw', r: t.r, to: t.to.map(goto) }); return r; } r.push(t.k === 'bar' ? { k: 'bar', to: t.to } : { k: 'ret' }); return r; });
    return [{ k: 'pc', v: 0 }, { k: 'loop', id: 'D', body: [{ k: 'sw', r: '%pc', to: bodies }] }];
  }

  // an estimate of the instructions of one thread; the number of turns of a loop is not known
  function cost(list) { let n = 0; list.forEach((s) => { if (s.k === 'ins') { n++; } else if (s.k === 'loop') { n += 16 * cost(s.body); } else if (s.k === 'block') { n += cost(s.body); } else if (s.k === 'if') { n += Math.max(cost(s.a), cost(s.b)) + 1; } else if (s.k === 'sw') { n += Math.max(0, ...s.to.map(cost)) + 1; } }); return n; }

  // the memory of a module's variables: { size, at: Map(name -> offset) }
  function layout(M) { let n = 0; const at = new Map(); M.vars.forEach((v, name) => { if (v.space !== 'global' && v.space !== 'const') { return; } n = up(n, Math.max(v.align, 1)); at.set(name, n); n += Math.max(v.size, 1); }); return { size: up(n, 16), at }; }
  function image(M, lay, base) {             // base: BigInt, the address where it will be
    const b = new Uint8Array(lay.size), d = new DataView(b.buffer);
    lay.at.forEach((at, name) => M.vars.get(name).init.forEach((i) => { let v = i.v; if (i.sym !== undefined && M.funcs.has(i.sym)) { v = BigInt(numberOf(M, i.sym)); } else if (i.sym !== undefined) { if (!lay.at.has(i.sym)) { no('the address of ' + i.sym + ' as an initial value'); } v = base + BigInt(lay.at.get(i.sym) + i.off); } if (i.n === 1) { d.setUint8(at + i.at, Number(v & 255n)); } else if (i.n === 2) { d.setUint16(at + i.at, Number(v & 65535n), true); } else if (i.n === 4) { d.setUint32(at + i.at, Number(v & 0xffffffffn), true); } else { d.setBigUint64(at + i.at, BigInt.asUintN(64, v), true); } }));
    return b;
  }
  function parse(s) { return new Parser(s).module(); }
  return { parse, flat, tree, liveness, defs, uses, succ, cost, layout, image, bits, Unsup, VERSION: 4 };
});
