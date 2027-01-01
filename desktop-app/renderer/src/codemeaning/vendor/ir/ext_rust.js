/* Rust frontend and backend for the core IR (ir_core.js). UMD: module.exports in node, self.SpeIrRust in the page (load after ir_core, ir_ops_core, ir_prep_core).
 *   parse(source, rustParser)  rustParser: source -> tree-sitter root node (adapted, see spe_ts.js) -> { ir, natives, syntax, diags }
 *   emit(preparedIr) -> { code, diags:[{level:'error',msg}] }   (preparedIr = FaIrPrep.prepare(ir).ir)
 * Anything without an exact translation becomes a native node (frontend) or an error diag (backend), never an approximation.
 * `shared` holds the analysis also used by ext_go.js, which therefore needs this file loaded first. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ir_ops_core.js'), require('./ir_prep_core.js')); else root.SpeIrRust = factory(root.FaIr, root.FaIrOps, root.FaIrPrep); })(typeof self !== 'undefined' ? self : this, function (IR, OPS, PREP) {
    'use strict';
    const T = IR.T;
    const lit = (t, v) => ({ k: 'lit', t, v: String(v) }), nm = (v) => ({ k: 'name', v }), op = (o, ...args) => ({ k: 'call', op: o, args }), ucall = (fn, ...args) => ({ k: 'call', fn, args });
    const bin = (o, l, r) => ({ k: 'bin', op: o, l, r }), cmp = (o, l, r) => ({ k: 'cmp', op: o, l, r }), asg = (to, val) => ({ k: 'assign', to, val });
    const CONTAINER = (t) => !!t && (t.t === 'list' || t.t === 'dict' || t.t === 'set');
    const COPY = (t) => !!t && (t.t === 'int' || t.t === 'float' || t.t === 'bool');
    const LEN_MUT = /^(list\.(append|pop|insert)|dict\.(put|delete)|set\.(add|remove|discard))$/, ANY_MUT = /^(list\.(append|pop|insert|sort|reverse|set)|dict\.(put|delete)|set\.(add|remove|discard))$/;

    // ---------- analysis ----------
    function typeOf(e, fn, funcs) {
        if (!e) return T.unknown;
        const t = (x) => typeOf(x, fn, funcs), known = (x) => x && x.t !== 'unknown';
        switch (e.k) {
            case 'name': { const l = fn && fn.locals && fn.locals[e.v]; return known(l) ? l : e.ty || T.unknown; }
            case 'index': { const o = t(e.o); return o.t === 'list' ? o.a[0] : o.t === 'dict' ? o.a[1] : o.t === 'str' ? T.str : e.ty || T.unknown; }
            case 'cmp': case 'not': return T.bool;
            case 'call': {
                if (e.fn) return (funcs[e.fn] && funcs[e.fn].ret) || e.ty || T.unknown;
                if (e.op === 'dict.get_default' || e.op === 'dict.get') { const d = t(e.args[0]); if (d.t === 'dict' && known(d.a[1])) return d.a[1]; }
                if (e.op === 'coll.contains') return T.bool;
                const r = OPS.retType(e.op, (e.args || []).map(t)); return known(r) ? r : e.ty || T.unknown;
            }
            case 'bin': { if (known(e.ty) && e.ty.t !== 'any') return e.ty; return IR.tyJoin(t(e.l), t(e.r)); }
            default: return e.ty || T.unknown;
        }
    }
    function placeRoot(e) {
        if (!e) return null;
        if (e.k === 'name') return e.v;
        if (e.k === 'index') return placeRoot(e.o);
        if (e.k === 'call' && /^(list\.get|dict\.get|dict\.get_default)$/.test(e.op || '')) return placeRoot(e.args[0]);
        return null;
    }
    const SF = ['to', 'val', 'cond', 'from', 'step', 'iter', 'e'];
    const stmtExprs = (s, f) => SF.forEach((k) => { if (s[k] && typeof s[k] === 'object') f(s[k]); });
    function namesIn(e) { const r = new Set(); IR.walkExpr(e, (x) => { if (x.k === 'name') r.add(x.v); }); return r; }
    // which variables of a function are changed in place, changed in length, reassigned or read
    function usage(fn, modes) {
        const u = { mut: new Set(), len: new Set(), set: new Set(), read: new Set() };
        const note = (root, lenChange) => { if (!root) return; u.mut.add(root); if (lenChange) u.len.add(root); };
        IR.walkStmts(fn.body, (s) => {
            if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'index') { const t = s.to.o.ty; note(placeRoot(s.to), !!(t && t.t === 'dict') || !!(fn.locals && fn.locals[placeRoot(s.to)] && fn.locals[placeRoot(s.to)].t === 'dict')); }
            if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'name') { if (!(s.k === 'assign' && s.decl)) u.set.add(s.to.v); }
            if (s.k === 'forrange' || s.k === 'foreach') u.set.add('for ' + s.var);
            stmtExprs(s, (e) => {
                if (e === s.to && s.to.k === 'name') return;
                IR.walkExpr(e, (x) => {
                    if (x.k === 'name') u.read.add(x.v);
                    if (x.k === 'call' && x.op && ANY_MUT.test(x.op)) note(placeRoot(x.args[0]), LEN_MUT.test(x.op));
                    if (x.k === 'call' && x.fn && modes && modes[x.fn]) (x.args || []).forEach((a, i) => { const m = modes[x.fn][i]; if (m === 'mut') note(placeRoot(a), false); if (m === 'ptr') note(placeRoot(a), true); });
                });
            });
        });
        return u;
    }
    function alwaysReturns(body) {
        const last = (body || []).filter((s) => s.k !== 'comment' && s.k !== 'pass').pop();
        if (!last) return false;
        if (last.k === 'ret' || last.k === 'raise') return true;
        if (last.k === 'if') return alwaysReturns(last.then) && alwaysReturns(last.else);
        if (last.k === 'while' && last.cond.k === 'lit' && last.cond.v === 'true') { let brk = false; const look = (b) => (b || []).forEach((s) => { if (s.k === 'brk') brk = true; if (s.k === 'if') { look(s.then); look(s.else); } }); look(last.body); return !brk; }
        return false;
    }
    // loop variables used outside their loop: Python keeps them, Rust and Go do not. A later assignment starts a new variable.
    function escapes(fn) {
        const loopVars = new Set(); IR.walkStmts(fn.body, (s) => { if (s.k === 'forrange' || s.k === 'foreach') loopVars.add(s.var); });
        const bad = new Set(), fresh = new Set((fn.params || []).map((p) => p.name));
        const walk = (body, bound, top) => (body || []).forEach((s) => {
            if (s.k === 'declare') { fresh.add(s.name); return; }
            const target = s.k === 'assign' && s.to.k === 'name' ? s.to.v : null;
            stmtExprs(s, (e) => { if (target && e === s.to) return; namesIn(e).forEach((v) => { if (loopVars.has(v) && !bound.has(v) && !fresh.has(v)) bad.add(v); }); });
            if (target && loopVars.has(target) && !bound.has(target) && !fresh.has(target)) { if (top) { s.decl = true; fresh.add(target); } else bad.add(target); }
            if (s.k === 'forrange' || s.k === 'foreach') { fresh.delete(s.var); walk(s.body, new Set([...bound, s.var]), false); fresh.delete(s.var); }
            if (s.k === 'if') { walk(s.then, bound, false); walk(s.else, bound, false); }
            if (s.k === 'while') walk(s.body, bound, false);
        });
        walk(fn.body, new Set(), true);
        return [...bad];
    }
    // Sharing one collection under two names is only safe to write as a copy or a move when the source name is never looked at again.
    // movable(fn) -> (stmt, name) -> true when `name` owns a collection made in this function and is dead after that statement (until it is assigned anew).
    function movable(fn) {
        const after = new Map(), reads = (e) => (e ? namesIn(e) : new Set()), join = (...sets) => new Set([].concat(...sets.map((x) => [...x])));
        const block = (body, out, loop) => { let live = out; for (let i = (body || []).length - 1; i >= 0; i--) live = stmt(body[i], live, loop); return live; };
        const fixed = (out, extra, body, kill) => { let head = join(out, extra); for (;;) { const inner = block(body, head, { brk: out, cont: head }); if (kill) inner.delete(kill); const next = join(head, inner); if (next.size === head.size) return head; head = next; } };
        function stmt(s, out, loop) {
            after.set(s, out);
            switch (s.k) {
                case 'assign': if (s.to.k === 'name') { const r = new Set(out); r.delete(s.to.v); return join(r, reads(s.val)); } return join(out, reads(s.to), reads(s.val));
                case 'aug': return join(out, reads(s.to), reads(s.val));
                case 'expr': return join(out, reads(s.e));
                case 'ret': return reads(s.val);
                case 'raise': return reads(s.val);
                case 'brk': return loop ? loop.brk : out;
                case 'cont': return loop ? loop.cont : out;
                case 'if': return join(reads(s.cond), block(s.then, out, loop), block(s.else, out, loop));
                case 'while': return fixed(out, reads(s.cond), s.body);
                case 'forrange': return join(fixed(out, new Set(), s.body, s.var), reads(s.from), reads(s.to), reads(s.step));
                case 'foreach': return join(fixed(out, reads(s.iter), s.body, s.var), reads(s.iter));
                case 'declare': { const r = new Set(out); r.delete(s.name); return r; }
                default: return out;
            }
        }
        block(fn.body, new Set(), null);
        // made here: every value the name is given is a new collection, or another such name
        const FRESH = /^(list\.(new|filled|copy|slice|sorted)|dict\.(new|sorted_keys)|str\.split\w*)$/, values = {}, borrowed = new Set((fn.params || []).map((p) => p.name));
        IR.walkStmts(fn.body, (s) => { if (s.k === 'assign' && s.to.k === 'name') (values[s.to.v] = values[s.to.v] || []).push(s.val); if (s.k === 'foreach') borrowed.add(s.var); });
        const own = (v, seen) => { if (borrowed.has(v) || !values[v]) return false; seen.add(v); return values[v].every((x) => x.k === 'list' || x.k === 'dict' || (x.k === 'call' && (x.fn || FRESH.test(x.op))) || (x.k === 'name' && (seen.has(x.v) || own(x.v, seen)))); };
        const dead = (s, name) => !!s && after.has(s) && (!after.get(s).has(name) || (s.k === 'assign' && s.to.k === 'name' && s.to.v === name));
        return Object.assign((s, name) => {
            if (!dead(s, name) || !own(name, new Set())) return false;
            let uses = 0; stmtExprs(s, (e) => { if (!(e === s.to && s.to.k === 'name')) IR.walkExpr(e, (x) => { if (x.k === 'name' && x.v === name) uses++; }); });
            return uses === 1;
        }, { dead });
    }
    // module layout: functions, package level constants, and the statements main has to run
    function layout(ir, error) {
        const funcs = {}; IR.funcs(ir).forEach((f) => { funcs[f.name] = f; });
        const top = ir.body.filter((s) => s.k !== 'func' && s.k !== 'import' && s.k !== 'pass' && s.k !== 'comment');
        const topNames = new Set(); top.forEach((s) => { if (s.k === 'assign' && s.to.k === 'name') topNames.add(s.to.v); });
        let shared = false;
        IR.funcs(ir).forEach((f) => {
            const own = new Set((f.params || []).map((p) => p.name)); IR.walkStmts(f.body, (s) => { if (s.k === 'assign' && s.to.k === 'name') own.add(s.to.v); if (s.var) own.add(s.var); if (s.k === 'func') error('nested functions are not supported: ' + s.name); });
            IR.walkStmts(f.body, (s) => stmtExprs(s, (e) => namesIn(e).forEach((v) => { if (!own.has(v)) { if (topNames.has(v)) shared = true; else error('name is not defined in ' + f.name + ': ' + v); } })));
            (f.params || []).forEach((p) => { if (p.def) error('default parameter values are not supported: ' + f.name); });
            IR.walkStmts(f.body, (s) => stmtExprs(s, (e) => IR.walkExpr(e, (x) => { if (x.k === 'call' && x.fn && own.has(x.fn)) error('a variable hides the function it is named after: ' + x.fn); })));
        });
        if (ir.entry && !funcs[ir.entry]) error('entry function is missing: ' + ir.entry);
        let main = null, globals = [];
        if (shared || (top.length && ir.entry)) {
            if (top.every((s) => s.k === 'assign' && s.to.k === 'name' && s.val.k === 'lit') && new Set(top.map((s) => s.to.v)).size === top.length) {
                globals = top; IR.funcs(ir).forEach((f) => IR.walkStmts(f.body, (s) => { if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'name' && topNames.has(s.to.v)) error('a module variable is reassigned inside a function: ' + s.to.v); }));
            } else error('module level statements that functions depend on are not supported');
        } else if (top.length) {
            main = { k: 'func', name: 'main', params: [], ret: T.void, body: IR.clone(ir.body.filter((s) => s.k !== 'func' && s.k !== 'import')), locals: ir.locals || {} };
            const seen = new Set(); IR.walkStmts(main.body, (s) => { if (s.k === 'assign' && s.to.k === 'name' && !seen.has(s.to.v)) { seen.add(s.to.v); s.decl = true; s.ty = (ir.locals || {})[s.to.v] || s.val.ty; } });
            main.body.forEach((s) => { if (s.k === 'if' || s.k === 'while' || s.k === 'forrange' || s.k === 'foreach') IR.walkStmts([s], (x) => { if (x.k === 'assign' && x.decl && x !== s) error('module level variables first assigned inside a block are not supported'); }); });
        }
        globals.forEach((g) => IR.funcs(ir).concat(main ? [main] : []).forEach((f) => { f.locals = f.locals || {}; if (!f.locals[g.to.v]) f.locals[g.to.v] = { t: g.val.t }; }));
        const entry = ir.entry && funcs[ir.entry];
        if (entry && (entry.params.length || (entry.ret && entry.ret.t !== 'void' && entry.ret.t !== 'unknown'))) error('the entry function takes arguments or returns a value');
        return { funcs, main, globals, entry: ir.entry || null };
    }

    // ---------- shared frontend helpers ----------
    class Unsupported extends Error {}
    const no = (why) => { throw new Unsupported(why); };
    const PY_RESERVED = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match len int str float bool abs min max sum sorted list dict set range input print map round ord chr open Exception math sys random time json re typing pow iter next type id List Dict Set Any trunc_div trunc_mod utf8_len'.split(' '));
    const pyName = (n) => (PY_RESERVED.has(n) ? n + '_' : n);
    function scopes() {
        const st = [new Map()], used = new Set();
        return {
            push: () => st.push(new Map()), pop: () => st.pop(), reset: () => { st.length = 1; st.push(new Map()); used.clear(); },
            declare(n) { let v = pyName(n), i = 2; while (used.has(v) || (this.find(n) !== null && v === this.find(n))) v = pyName(n) + '_' + i++; if (this.find(n) === null) v = pyName(n); used.add(v); st[st.length - 1].set(n, v); return v; },
            find(n) { for (let i = st.length - 1; i >= 0; i--) if (st[i].has(n)) return st[i].get(n); return null; },
            name(n) { const v = this.find(n); return v === null ? pyName(n) : v; }
        };
    }
    const HELPER_IR = {
        trunc_div: () => ({ k: 'func', name: 'trunc_div', params: [{ name: 'a', ty: T.int }, { name: 'b', ty: T.int }], ret: T.int, body: [asg(nm('q'), op('int.floordiv', nm('a'), nm('b'))), { k: 'if', cond: { k: 'logic', op: 'and', l: cmp('<', nm('q'), lit('int', 0)), r: cmp('!=', bin('*', nm('q'), nm('b')), nm('a')) }, then: [{ k: 'aug', to: nm('q'), op: '+', val: lit('int', 1) }] }, { k: 'ret', val: nm('q') }] }),
        trunc_mod: () => ({ k: 'func', name: 'trunc_mod', params: [{ name: 'a', ty: T.int }, { name: 'b', ty: T.int }], ret: T.int, body: [{ k: 'ret', val: bin('-', nm('a'), bin('*', nm('b'), ucall('trunc_div', nm('a'), nm('b')))) }] }),
        utf8_len: () => { const o = nm('o'), add = (n) => [{ k: 'aug', to: nm('n'), op: '+', val: lit('int', n) }]; return { k: 'func', name: 'utf8_len', params: [{ name: 's', ty: T.str }], ret: T.int, body: [asg(nm('n'), lit('int', 0)), { k: 'foreach', var: 'c', iter: nm('s'), body: [asg(o, op('str.char_code', nm('c'))), { k: 'if', cond: cmp('<', o, lit('int', 128)), then: add(1), else: [{ k: 'if', cond: cmp('<', o, lit('int', 2048)), then: add(2), else: [{ k: 'if', cond: cmp('<', o, lit('int', 65536)), then: add(3), else: add(4) }] }] }] }, { k: 'ret', val: nm('n') }] }; }
    };
    const DEPS = { trunc_mod: ['trunc_div'] };
    function mapExpr(e, f) {
        if (!e || typeof e !== 'object') return e;
        ['l', 'r', 'e', 'o', 'i', 'c', 'a', 'b'].forEach((k) => { if (e[k] && typeof e[k] === 'object' && e[k].k) e[k] = mapExpr(e[k], f); });
        if (e.args) e.args = e.args.map((x) => mapExpr(x, f));
        if (e.items) e.items = e.k === 'dict' ? e.items.map((p) => [mapExpr(p[0], f), mapExpr(p[1], f)]) : e.items.map((x) => mapExpr(x, f));
        return f(e);
    }
    // The Python (and other) backends paste `$N` into operator templates without parentheses, so a compound argument of such a slot
    // is computed into a variable first. Where that would change when it is evaluated, the statement stays native.
    let hoisted = 0;
    const PREC_SENSITIVE = (o) => { const c = OPS.OPS[o] && OPS.OPS[o].cells.py; const r = []; if (typeof c !== 'string') return r; c.replace(/\$(\d)/g, (m, n, at) => { const before = c.slice(0, at).trim().slice(-1), after = c.slice(at + 2).trim()[0] || ''; if (!(/^[([,:=]?$/.test(before) && /^[)\],:]?$/.test(after))) r.push(+n); return m; }); return r; };
    function loose(e, ty) {
        if (e.k === 'bin') return true;
        if (e.k === 'cmp' || e.k === 'logic' || e.k === 'not' || e.k === 'cond' || e.k === 'un') return true;
        return e.k === 'call' && !!e.op && /^(str\.concat|str\.repeat|int\.floordiv|int\.mod|int\.pow|num\.div|list\.filled|coll\.contains)$/.test(e.op);
    }
    const opOf = (x, ty) => { if (x.k !== 'bin') return x.k === 'call' ? x.op : null; const a = ty(x.l).t, b = ty(x.r).t; if (x.op === '/') return 'num.div'; if (x.op === '//') return 'int.floordiv'; if (x.op === '%') return 'int.mod'; if (x.op === '**') return 'int.pow'; if (x.op === '+' && a === 'str' && b === 'str') return 'str.concat'; if (x.op === '*' && (a === 'str' || a === 'list') && b === 'int') return 'str.repeat'; return null; };
    function hoist(s, ty) {
        const pre = [];
        let impure = 0; const isImpure = (x) => x.k === 'call' && (!!x.fn || /^(io\.read|list\.pop)/.test(x.op || ''));
        SF.forEach((k) => { if (s[k] && typeof s[k] === 'object') IR.walkExpr(s[k], (x) => { if (isImpure(x)) impure++; }); });
        const visit = (x, conditional) => {
            if (!x || typeof x !== 'object' || !x.k) return x;
            ['l', 'r', 'e', 'o', 'i', 'c', 'a', 'b'].forEach((f) => { if (x[f] && typeof x[f] === 'object' && x[f].k) x[f] = visit(x[f], conditional || (x.k === 'logic' && f === 'r') || (x.k === 'cond' && f !== 'c')); });
            if (x.args) x.args = x.args.map((y) => visit(y, conditional));
            if (x.items) x.items = x.k === 'dict' ? x.items.map((p) => [visit(p[0], conditional), visit(p[1], conditional)]) : x.items.map((y) => visit(y, conditional));
            const o = opOf(x, ty); if (!o) return x;
            const args = x.k === 'bin' ? [x.l, x.r] : x.args;
            PREC_SENSITIVE(o).forEach((n) => {
                const y = args[n]; if (!y || !loose(y, ty)) return;
                if (o === 'str.concat' && opOf(y, ty) === 'str.concat') return; // associative
                let own = false; IR.walkExpr(y, (z) => { if (isImpure(z)) own = true; });
                if (conditional || s.k === 'while' || (own && impure > 1)) no('a compound argument that the Python template cannot hold');
                const name = '__p' + (++hoisted); pre.push(asg(nm(name), y)); args[n] = Object.assign(nm(name), { ty: ty(y) });
                if (x.k === 'bin') { if (n === 0) x.l = args[0]; else x.r = args[1]; }
            });
            return x;
        };
        SF.forEach((k) => { if (s[k] && typeof s[k] === 'object') s[k] = visit(s[k], false); });
        return pre;
    }
    // the decisions that need types: division, byte lengths, copies, formatting, aliasing
    function finish(ir, lang, srcOf, diags) {
        const need = new Set(); let natives = 0;
        const use = (h) => { (DEPS[h] || []).forEach(use); need.add(h); };
        PREP.infer(ir); PREP.infer(ir);
        const funcs = {}; IR.funcs(ir).forEach((f) => { funcs[f.name] = f; });
        const constants = {}; ir.body.forEach((s) => { if (s.k === 'assign' && s.to.k === 'name' && s.val.k === 'lit') constants[s.to.v] = { t: s.val.t }; });
        IR.funcs(ir).forEach((f) => Object.keys(constants).forEach((v) => { f.locals = f.locals || {}; if (!f.locals[v]) f.locals[v] = constants[v]; }));
        const nativeS = (s, why) => { diags.push({ level: 'warn', msg: 'kept as native: ' + why, pos: s.pos }); return { k: 'native', lang, src: srcOf.get(s) || lang, why }; };
        const modFn = { locals: ir.locals };
        const fixFn = (fn) => {
            const u = usage(fn), free = movable(fn), aliased = (a, b) => u.mut.has(a) || u.mut.has(b), grown = (a, b) => u.len.has(a) || u.len.has(b);
            const ty = (e) => typeOf(e, fn, funcs);
            const fix = (e) => mapExpr(e, (x) => {
                if (x.k === 'bin') {
                    const a = ty(x.l).t, b = ty(x.r).t;
                    if (x.trunc) {
                        delete x.trunc;
                        if (a === 'int' && b === 'int') { const h = x.op === '//' ? 'trunc_div' : 'trunc_mod'; use(h); return Object.assign(ucall(h, x.l, x.r), { ty: T.int }); }
                        if (a === 'float' && b === 'float' && x.op === '//') { x.op = '/'; x.ty = T.float; return x; }
                        no('division with operands of unknown type');
                    }
                    if (x.rune && x.op === '+') no('rune arithmetic');
                    if ((a === 'str' || b === 'str') && !(x.op === '+' && a === 'str' && b === 'str')) no('arithmetic on a string or character');
                    return x;
                }
                if (x.k === 'index' && x.byteIndex) { const o = ty(x.o); if (o.t === 'str' && !x.o.runes) no('indexing a string by byte'); if (o.t === 'dict') { const v = o.a[1]; const z = { int: lit('int', 0), float: lit('float', '0.0'), str: lit('str', ''), bool: lit('bool', 'false') }[v.t]; if (z) return Object.assign(op('dict.get_default', x.o, x.i, z), { ty: v }); } if (o.t === 'unknown') no('index on a value of unknown type'); return x; }
                if (x.k !== 'call' || !x.op) return x;
                const a0 = x.args[0] && ty(x.args[0]);
                if (ANY_MUT.test(x.op) && x.args[0] && x.args[0].k === 'call' && /^(list\.slice|list\.copy)$/.test(x.args[0].op || '')) no('changing part of a list in place');
                if (x.op === 'list.filled' && (CONTAINER(ty(x.args[0])))) no('a list filled with one shared collection');
                if (x.op === 'dict.get_default' && a0.t !== 'dict') no('get with a default on something that is not a known map');
                if (x.op === 'list.insert' && x.byType) { delete x.byType; if (a0.t !== 'list') no('insert into a value of unknown type'); }
                if (x.bytes && x.op === 'coll.len') { delete x.bytes; if (a0.t === 'str' && !x.args[0].runes) { use('utf8_len'); return Object.assign(ucall('utf8_len', x.args[0]), { ty: T.int }); } if (a0.t === 'unknown') no('length of a value of unknown type'); }
                if (x.clone) { delete x.clone; if (a0.t === 'str' || COPY(a0)) return x.args[0]; if (a0.t !== 'list' || CONTAINER(a0.a[0])) no('deep copy of a nested or unknown container'); }
                if (x.cast) { delete x.cast; if (x.op === 'conv.int' && a0.t === 'int') return x.args[0]; if (x.op === 'conv.float' && a0.t === 'float') return x.args[0]; if (!COPY(a0)) no('cast of a value of unknown type'); }
                if (x.fmt) {
                    const how = x.fmt; delete x.fmt;
                    if (a0.t === 'str') return x.args[0];
                    if (a0.t === 'int') return x;
                    if (a0.t === 'bool' && how !== 'int') return { k: 'cond', c: x.args[0], a: lit('str', 'true'), b: lit('str', 'false'), ty: T.str };
                    no('formatting a ' + IR.tyStr(a0) + ' value does not print the same in Python');
                }
                if (x.fixed) { delete x.fixed; if (a0.t !== 'float') no('fixed precision on a non float value'); }
                return x;
            });
            const block = (body) => {
                const out = [];
                for (const s of body || []) {
                    try {
                        let n = s;
                        // insert and remove mean different things on a vector and on a map
                        if (s.k === 'expr' && s.e.k === 'call' && s.e.byType) {
                            const [o, a, b] = s.e.args, t = ty(o).t;
                            if (s.e.op === 'list.insert' && t === 'dict') { n = asg({ k: 'index', o, i: a }, b); }
                            else if (s.e.op === 'dict.delete' && s.e.strict) { if (t !== 'dict') no('remove from something that is not a known map'); delete s.e.byType; delete s.e.strict; }
                            else if (s.e.op === 'dict.delete' && t === 'set') { delete s.e.byType; s.e.op = 'set.discard'; }
                            else if (s.e.op === 'dict.delete') { if (t !== 'dict') no('remove from something that is not a known map'); delete s.e.byType; n = { k: 'if', cond: op('coll.contains', IR.clone(o), IR.clone(a)), then: [{ k: 'expr', e: s.e }] }; }
                            if (n !== s) { n.c = s.c; n.pos = s.pos; srcOf.set(n, srcOf.get(s)); }
                        }
                        if (n === s && s.k === 'expr' && s.e.k === 'call' && s.e.op === 'list.append' && ty(s.e.args[0]).t === 'str') { if (s.e.args[0].k !== 'name') no('appending to a string that is not a plain variable'); n = asg(s.e.args[0], bin('+', nm(s.e.args[0].v), s.e.args[1])); n.c = s.c; n.pos = s.pos; srcOf.set(n, srcOf.get(s)); }
                        SF.forEach((k) => { if (n[k] && typeof n[k] === 'object') n[k] = fix(n[k]); });
                        if (n.k === 'foreach') { const it = ty(n.iter); if (it.t === 'unknown') no('iterating a value of unknown type'); if ((it.t === 'dict' || it.t === 'list') && usage({ body: n.body, locals: fn.locals }).len.has(placeRoot(n.iter))) no('the collection changes size while it is iterated'); }
                        if (n.k === 'assign' && n.to.k === 'index' && ty(n.to.o).t === 'str') no('assigning into a string');
                        if (n.k === 'assign' && n.alias) { const from = placeRoot(n.val); if (from && CONTAINER(ty(n.val)) && (lang === 'go' ? grown(n.to.v, from) && !free(s, from) : false)) no('two names share one list that later changes size'); }
                        if (n.k === 'assign' && n.slice) { const from = placeRoot(n.val.args && n.val.args[0]); if (from && aliased(n.to.v, from)) no('a slice shares memory with its source, which Python copies'); }
                        const pre = hoist(n, ty); if (pre.length && n.c) { pre[0].c = n.c; delete n.c; }
                        out.push(...pre);
                        if (n.then) n.then = block(n.then); if (n.else) n.else = block(n.else); if (n.body && n.k !== 'func') n.body = block(n.body);
                        out.push(n);
                    } catch (err) { if (!(err instanceof Unsupported)) throw err; out.push(nativeS(s, err.message)); }
                }
                return out;
            };
            if (lang === 'go') {
                const shares = (e) => !!e && e.k === 'call' && e.goSlice;
                const why = 'a slice shares memory with its source, which Python copies';
                const check = (s) => {
                    const root = (e) => placeRoot(e.args[0]);
                    if (s.k === 'ret' && shares(s.val) && (fn.params || []).some((p) => p.name === root(s.val))) no(why);
                    SF.forEach((k) => { if (s[k] && typeof s[k] === 'object') IR.walkExpr(s[k], (x) => {
                        if (x.k === 'call' && x.fn && funcs[x.fn]) (x.args || []).forEach((a, i) => { const f = funcs[x.fn], p = f.params[i]; if (!shares(a) || !p) return; let back = false; IR.walkStmts(f.body, (y) => { if (y.k === 'ret' && y.val && placeRoot(y.val) === p.name) back = true; }); if (back || usage(f).mut.has(p.name) || u.mut.has(root(a)) || passed(f, p.name, new Set())) no(why); });
                        if (x.k === 'call' && x.op && /^(list\.append|list\.insert|dict\.put)$/.test(x.op)) x.args.slice(1).forEach((a) => { if (shares(a) && u.mut.has(root(a))) no(why); });
                        if ((x.k === 'list' || x.k === 'dict') && (x.items || []).some((a) => shares(a) && u.mut.has(root(a)))) no(why);
                    }); });
                };
                const guard = (body) => (body || []).map((s) => { try { check(s); if (s.then) s.then = guard(s.then); if (s.else) s.else = guard(s.else); if (s.body && s.k !== 'func') s.body = guard(s.body); return s; } catch (err) { if (!(err instanceof Unsupported)) throw err; return nativeS(s, err.message); } });
                fn.body = guard(fn.body);
            }
            return block(fn.body);
        };
        // is the parameter handed on to a function that changes it
        const passed = (f, name, seen) => { let hit = false; seen.add(f.name); IR.walkStmts(f.body, (s) => SF.forEach((k) => { if (s[k] && typeof s[k] === 'object') IR.walkExpr(s[k], (x) => { if (x.k === 'call' && x.fn && funcs[x.fn]) (x.args || []).forEach((a, i) => { const g = funcs[x.fn], p = g.params[i]; if (p && placeRoot(a) === name && (usage(g).mut.has(p.name) || (!seen.has(g.name) && passed(g, p.name, seen)))) hit = true; }); }); })); return hit; };
        IR.funcs(ir).forEach((f) => { f.body = fixFn(f); });
        const rest = fixFn({ body: ir.body.filter((s) => s.k !== 'func'), locals: modFn.locals }); let i = 0;
        ir.body = ir.body.map((s) => (s.k === 'func' ? s : rest[i++])).filter(Boolean);
        ir.body = Object.keys(HELPER_IR).filter((h) => need.has(h)).map((h) => HELPER_IR[h]()).concat(ir.body);
        IR.walkStmts(ir.body, (s) => { if (s.k === 'native') natives++; stmtExprs(s, (e) => IR.walkExpr(e, (x) => { if (x.k === 'native') natives++; delete x.ty; delete x.runes; delete x.rune; delete x.byteIndex; })); });
        // the inferred annotations are only for the decisions above
        IR.funcs(ir).forEach((f) => { delete f.locals; });
        delete ir.locals;
        return natives;
    }

    // ---------- backend: Rust ----------
    const RUST_KW = new Set('as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn abstract become box do final macro override priv typeof unsized virtual yield try union gen'.split(' '));
    const HELPERS = {
        fa_set_remove: 'fn fa_set_remove<T, Q>(s: &mut HashSet<T>, x: &Q)\nwhere\n    T: std::borrow::Borrow<Q> + Eq + std::hash::Hash,\n    Q: ?Sized + Eq + std::hash::Hash,\n{\n    if !s.remove(x) {\n        panic!("KeyError");\n    }\n}',
        fa_read_line: 'fn fa_read_line() -> String {\n    let mut line = String::new();\n    if std::io::stdin().read_line(&mut line).expect("read failed") == 0 {\n        panic!("EOF when reading a line");\n    }\n    line.trim_end_matches(\'\\n\').trim_end_matches(\'\\r\').to_string()\n}',
        fa_floordiv: 'fn fa_floordiv(a: i64, b: i64) -> i64 {\n    let q = a / b;\n    if a % b != 0 && (a < 0) != (b < 0) { q - 1 } else { q }\n}',
        fa_mod: 'fn fa_mod(a: i64, b: i64) -> i64 {\n    let r = a % b;\n    if r != 0 && (r < 0) != (b < 0) { r + b } else { r }\n}',
        fa_pow: 'fn fa_pow(b: i64, e: i64) -> i64 {\n    let n = u32::try_from(e).expect("negative exponent");\n    b.checked_pow(n).expect("integer overflow")\n}',
        fa_div: 'fn fa_div(a: f64, b: f64) -> f64 {\n    if b == 0.0 {\n        panic!("division by zero");\n    }\n    a / b\n}',
        fa_sqrt: 'fn fa_sqrt(x: f64) -> f64 {\n    if x < 0.0 {\n        panic!("math domain error");\n    }\n    x.sqrt()\n}',
        fa_gcd: 'fn fa_gcd(a: i64, b: i64) -> i64 {\n    let (mut x, mut y) = (a.abs(), b.abs());\n    while y != 0 {\n        (x, y) = (y, x % y);\n    }\n    x\n}',
        fa_float: 'fn fa_float(x: f64) -> String {\n    if x.is_nan() {\n        return String::from("nan");\n    }\n    if x.is_infinite() {\n        return String::from(if x > 0.0 { "inf" } else { "-inf" });\n    }\n    let a = x.abs();\n    if a != 0.0 && (a >= 1e16 || a < 1e-4) {\n        let s = format!("{:e}", x);\n        let (m, e) = s.split_once(\'e\').expect("exponent");\n        let n: i32 = e.parse().expect("exponent");\n        format!("{}e{}{:02}", m, if n < 0 { \'-\' } else { \'+\' }, n.abs())\n    } else {\n        let s = format!("{}", x);\n        if s.contains(\'.\') { s } else { s + ".0" }\n    }\n}',
        fa_returned: '// The list itself is handed back: the copy the caller keeps is not used differently.\nfn fa_returned<T: Clone>(a: &T) -> T {\n    a.clone()\n}',
        fa_split: 'fn fa_split(s: &str, sep: &str) -> Vec<String> {\n    if sep.is_empty() {\n        panic!("empty separator");\n    }\n    s.split(sep).map(String::from).collect()\n}',
        fa_sorted: 'fn fa_sorted<T: Ord + Clone>(a: &[T]) -> Vec<T> {\n    let mut v = a.to_vec();\n    v.sort();\n    v\n}',
        fa_sorted_keys: 'fn fa_sorted_keys<K: Ord + Clone, V>(d: &HashMap<K, V>) -> Vec<K> {\n    let mut v: Vec<K> = d.keys().cloned().collect();\n    v.sort();\n    v\n}',
        fa_slice: 'fn fa_slice<T: Clone>(a: &[T], i: i64, j: i64) -> Vec<T> {\n    let n = a.len() as i64;\n    let i = if i < 0 { (i + n).max(0) } else { i.min(n) };\n    let j = if j < 0 { (j + n).max(0) } else { j.min(n) };\n    if i >= j { Vec::new() } else { a[i as usize..j as usize].to_vec() }\n}',
        fa_substr: 'fn fa_substr(s: &str, i: i64, j: i64) -> String {\n    let n = s.chars().count() as i64;\n    let i = if i < 0 { (i + n).max(0) } else { i.min(n) };\n    let j = if j < 0 { (j + n).max(0) } else { j.min(n) };\n    s.chars().skip(i as usize).take((j - i).max(0) as usize).collect()\n}',
        fa_find: 'fn fa_find(s: &str, t: &str) -> i64 {\n    match s.find(t) {\n        Some(p) => s[..p].chars().count() as i64,\n        None => -1,\n    }\n}',
        fa_isdigit: 'fn fa_isdigit(s: &str) -> bool {\n    !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())\n}'
    };
    // Rust's HashMap forgets the order a dictionary was filled in, Python keeps it: a map beside the list of its keys, with the names HashMap uses
    const ORDERED = '#[derive(Clone)]\nstruct FaDict<K, V> {\n    map: HashMap<K, V>,\n    order: Vec<K>,\n}\n\n#[allow(dead_code)]\nimpl<K: Clone + Eq + std::hash::Hash, V: Clone> FaDict<K, V> {\n    fn new() -> Self {\n        FaDict { map: HashMap::new(), order: Vec::new() }\n    }\n    fn from<const N: usize>(pairs: [(K, V); N]) -> Self {\n        let mut d = Self::new();\n        for (k, v) in pairs {\n            d.insert(k, v);\n        }\n        d\n    }\n    fn insert(&mut self, k: K, v: V) {\n        if self.map.insert(k.clone(), v).is_none() {\n            self.order.push(k);\n        }\n    }\n    fn get<Q: ?Sized + Eq + std::hash::Hash>(&self, k: &Q) -> Option<&V>\n    where\n        K: std::borrow::Borrow<Q>,\n    {\n        self.map.get(k)\n    }\n    fn get_mut<Q: ?Sized + Eq + std::hash::Hash>(&mut self, k: &Q) -> Option<&mut V>\n    where\n        K: std::borrow::Borrow<Q>,\n    {\n        self.map.get_mut(k)\n    }\n    fn contains_key<Q: ?Sized + Eq + std::hash::Hash>(&self, k: &Q) -> bool\n    where\n        K: std::borrow::Borrow<Q>,\n    {\n        self.map.contains_key(k)\n    }\n    fn remove<Q: ?Sized + Eq + std::hash::Hash>(&mut self, k: &Q) -> Option<V>\n    where\n        K: std::borrow::Borrow<Q>,\n    {\n        self.order.retain(|x| std::borrow::Borrow::<Q>::borrow(x) != k);\n        self.map.remove(k)\n    }\n    fn len(&self) -> usize {\n        self.map.len()\n    }\n    fn is_empty(&self) -> bool {\n        self.map.is_empty()\n    }\n    fn keys(&self) -> Vec<K> {\n        self.order.clone()\n    }\n}\n\nimpl<K, Q, V> std::ops::Index<&Q> for FaDict<K, V>\nwhere\n    K: Eq + std::hash::Hash + std::borrow::Borrow<Q>,\n    Q: ?Sized + Eq + std::hash::Hash,\n{\n    type Output = V;\n    fn index(&self, k: &Q) -> &V {\n        &self.map[k]\n    }\n}';
    const HELPER_OP = { fa_set_remove: 'set.remove', fa_read_line: 'io.read_line', fa_floordiv: 'int.floordiv', fa_mod: 'int.mod', fa_pow: 'int.pow', fa_div: 'num.div', fa_sqrt: 'math.sqrt', fa_gcd: 'math.gcd', fa_float: 'conv.str', fa_split: 'str.split_sep', fa_sorted: 'list.sorted', fa_sorted_keys: 'dict.sorted_keys', fa_slice: 'list.slice', fa_substr: 'str.slice', fa_find: 'str.find', fa_isdigit: 'str.is_digit' };
    const PREC = { or: 1, and: 2, cmp: 3, '|': 4, '^': 5, '&': 6, shift: 7, '+': 8, '-': 8, '*': 9, '/': 9, '%': 9, cast: 10, un: 11, atom: 20 };
    const strLit = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (c) => '\\u{' + c.charCodeAt(0).toString(16) + '}') + '"';

    // sorted(d.keys()) is the sorted keys of d: the order the dictionary was filled in plays no part
    function sortedKeys(ir) { IR.eachExpr(ir.body, (e) => { if (e.k === 'call' && e.op === 'list.sorted' && e.args[0] && e.args[0].k === 'call' && e.args[0].op === 'dict.keys') { e.op = 'dict.sorted_keys'; e.args = [e.args[0].args[0]]; } }); return ir; }
    // does the program walk a dictionary in the order it was filled (sorted(d.keys()) is already rewritten and does not count)
    function walksDicts(ir) { let hit = false; IR.walkStmts(ir.body, (s) => { if (s.k === 'foreach' && s.iter.ty && s.iter.ty.t === 'dict') hit = true; }); IR.eachExpr(ir.body, (e) => { if (e.k === 'call' && e.op === 'dict.keys') hit = true; }); return hit; }
    function emit(ir) {
        const diags = []; const error = (msg) => { if (!diags.some((d) => d.msg === msg)) diags.push({ level: 'error', msg }); };
        ir = sortedKeys(IR.clone(ir));
        const L = layout(ir, error), funcs = L.funcs, used = new Set(), uses = new Set();
        const ordered = walksDicts(ir), MAP = ordered ? 'FaDict' : 'HashMap';
        if (ordered) uses.add('HashMap');
        const safe = (n) => (n === '_' ? '_u' : RUST_KW.has(n) || /^fa_/.test(n) ? n + '_' : n);
        const fname = (n) => (n === 'main' && L.entry !== 'main' ? 'main_' : safe(n));
        const help = (h) => { used.add(h); if (h === 'fa_sorted_keys') uses.add('HashMap'); };
        const allFns = IR.funcs(ir).concat(L.main ? [L.main] : []);
        // parameter passing: val (by value), ref (shared borrow), mut (exclusive borrow)
        const modes = {}; const pty = (f, p) => p.ty || (f.locals && f.locals[p.name]) || T.unknown;
        allFns.forEach((f) => { modes[f.name] = (f.params || []).map((p) => (CONTAINER(pty(f, p)) || pty(f, p).t === 'str' ? 'ref' : 'val')); });
        for (let round = 0, changed = true; changed && round < 20; round++) {
            changed = false;
            allFns.forEach((f) => {
                const u = usage(f, modes);
                f.params.forEach((p, i) => {
                    const t = pty(f, p), m = modes[f.name][i]; let want = m;
                    if (CONTAINER(t) && u.mut.has(p.name)) { want = 'mut'; if (u.set.has(p.name)) error('parameter ' + p.name + ' of ' + f.name + ' is both reassigned and changed in place'); }
                    else if (u.set.has(p.name)) want = 'val';
                    if (want !== m) { modes[f.name][i] = want; changed = true; }
                });
            });
        }
        const returnsParam = {};
        allFns.forEach((f) => { returnsParam[f.name] = []; IR.walkStmts(f.body, (s) => { if (s.k === 'ret' && s.val) { const r = placeRoot(s.val), i = f.params.findIndex((p) => p.name === r); if (i >= 0 && CONTAINER(pty(f, f.params[i]))) returnsParam[f.name].push(i); } }); });
        let fn = null, U = null, refs = {}, pre = null, tmp = 0, cur = null, free = null;
        const ty = (e) => typeOf(e, fn, funcs);
        function rty(t) {
            switch (t && t.t) {
                case 'int': return 'i64'; case 'float': return 'f64'; case 'bool': return 'bool'; case 'str': return 'String';
                case 'list': return 'Vec<' + rty(t.a[0]) + '>';
                case 'dict': uses.add('HashMap'); if (t.a[0].t === 'float') error('a float cannot be a Rust map key'); return MAP + '<' + rty(t.a[0]) + ', ' + rty(t.a[1]) + '>';
                case 'set': uses.add('HashSet'); if (t.a[0].t === 'float') error('a float cannot be a Rust set element'); return 'HashSet<' + rty(t.a[0]) + '>';
                default: error('Rust needs an explicit type, found ' + IR.tyStr(t || T.unknown) + (fn ? ' in ' + fn.name : '') + '; annotate the source'); return '_';
            }
        }
        const A = (s, p) => ({ s, p: p === undefined ? PREC.atom : p });
        const wrap = (x, min) => (x.p < min || (x.p === PREC.cast && min > 0) ? '(' + x.s + ')' : x.s);
        const recv = (x) => (x.p < PREC.atom || /^[-!&*]/.test(x.s) ? '(' + x.s + ')' : x.s);
        const isPlace = (e) => e.k === 'name' || e.k === 'index' || (e.k === 'call' && (e.op === 'list.get' || e.op === 'dict.get'));
        const parts = (e) => (e.k === 'index' ? [e.o, e.i] : [e.args[0], e.args[1]]);
        const usizeOf = (e) => (e.k === 'lit' ? e.v : wrap(ex(e), PREC.cast) + ' as usize');
        // a place expression without copying it
        function place(e, mut) {
            if (e.k === 'name') return safe(e.v);
            if (isPlace(e)) {
                const [o, i] = parts(e), t = ty(o);
                if (t.t === 'dict') return mut ? place(o, true) + '.get_mut(' + keyRef(i) + ').expect("KeyError")' : place(o) + '[' + keyRef(i) + ']';
                if (t.t === 'list') return place(o, mut) + '[' + usizeOf(i) + ']';
                error('indexing a value of type ' + IR.tyStr(t));
            }
            return recv(ex(e));
        }
        // &str view of a string expression
        function sref(e) {
            if (e.k === 'lit' && e.t === 'str') return strLit(e.v);
            if (e.k === 'name') return refs[e.v] ? safe(e.v) : '&' + safe(e.v);
            if (isPlace(e) && !(ty(parts(e)[0]).t === 'str')) return '&' + place(e);
            return '&' + recv(ex(e));
        }
        const keyRef = (k) => (ty(k).t === 'str' ? sref(k) : '&' + recv(ex(k)));
        // an owned value of the wanted type
        const isEmptySet = (e) => e.k === 'call' && e.fn === 'set' && !e.args.length && !funcs.set;
        function val(e, want) {
            const have = ty(e);
            if (want && want.t === 'float' && have.t === 'int') error('an int is stored where a float is expected; Python would keep it an int (write it as a float in the source)');
            if (e.k === 'lit' && e.t === 'str') return A('String::from(' + strLit(e.v) + ')');
            if (e.k === 'list' && want && want.t === 'list') return e.items.length ? A('vec![' + e.items.map((x) => val(x, want.a[0]).s).join(', ') + ']') : A('Vec::new()');
            if (e.k === 'dict' && want && want.t === 'dict') { uses.add('HashMap'); return e.items.length ? A(MAP + '::from([' + e.items.map((p) => '(' + val(p[0], want.a[0]).s + ', ' + val(p[1], want.a[1]).s + ')').join(', ') + '])') : A(MAP + '::new()'); }
            if (isPlace(e) && !(e.k !== 'name' && ty(parts(e)[0]).t === 'str') && !COPY(have)) {
                if (e.k === 'name' && refs[e.v]) return A(safe(e.v) + (have.t === 'str' ? '.to_string()' : have.t === 'list' && refs[e.v] === 'ref' ? '.to_vec()' : '.clone()'));
                return A(place(e) + '.clone()');
            }
            return ex(e);
        }
        const num = (e, wantFloat) => { const x = ex(e); if (!wantFloat || ty(e).t === 'float') return x; if (e.k === 'lit' && e.t === 'int') return A(e.v + '.0'); return A(wrap(x, PREC.cast) + ' as f64', PREC.cast); };
        const typed = (e) => (e.k === 'lit' && e.t === 'int' ? A(e.v + '_i64') : e.k === 'lit' && e.t === 'float' ? A(floatLit(e.v) + '_f64') : ex(e));
        const floatLit = (v) => { let s = String(v); if (s[0] === '.') s = '0' + s; if (!/[.eE]/.test(s)) s += '.0'; return s; };
        function alias(value, target) {
            const r = placeRoot(value);
            if (r && CONTAINER(ty(value)) && (U.mut.has(r) || (target && U.mut.has(target))) && !free(cur, r)) error('two names would share one collection that is later changed (' + r + '); Rust needs that sharing written explicitly');
        }
        function textOf(e) { // something println!/format! can print the way Python would
            const t = ty(e);
            if (e.k === 'lit' && e.t === 'str') return strLit(e.v);
            if (t.t === 'int') return ex(e).s;
            if (t.t === 'str') return isPlace(e) && e.k === 'name' ? safe(e.v) : ex(e).s;
            if (t.t === 'bool') return 'if ' + ex(e).s + ' { "True" } else { "False" }';
            if (t.t === 'float') { help('fa_float'); return 'fa_float(' + ex(e).s + ')'; }
            error('printing or formatting a ' + IR.tyStr(t) + ' does not look the same in Rust'); return '""';
        }
        function call(e) {
            if (isEmptySet(e)) { uses.add('HashSet'); return A('HashSet::new()'); }
            const f = funcs[e.fn];
            if (!f) { error('call of an unknown function: ' + e.fn); return A('()'); }
            if (e.args.length !== f.params.length) error('wrong number of arguments for ' + e.fn);
            const m = modes[e.fn], borrowed = e.args.map((a, i) => (m[i] === 'mut' ? placeRoot(a) : null));
            const args = e.args.map((a, i) => {
                const p = f.params[i]; if (!p) return '';
                const want = pty(f, p);
                if (m[i] === 'mut') {
                    if (a.k === 'name') return refs[a.v] === 'mut' ? safe(a.v) : '&mut ' + safe(a.v);
                    return '&mut ' + (isPlace(a) ? place(a, true) : recv(val(a, want)));
                }
                const clash = [...namesIn(a)].some((v) => borrowed.some((b, j) => j !== i && b === v));
                if (clash) {
                    let impure = false; IR.walkExpr(a, (x) => { if (x.k === 'call' && (x.fn || /^(io\.|list\.pop)/.test(x.op))) impure = true; });
                    if (!pre || impure || !(COPY(want) || want.t === 'str')) { error('one call borrows a collection mutably and reads it again (' + e.fn + ')'); return ex(a).s; }
                    const t = '__a' + (++tmp); pre.push('let ' + t + ': ' + rty(want) + ' = ' + val(a, want).s + ';'); return want.t === 'str' && m[i] === 'ref' ? '&' + t : t;
                }
                if (m[i] === 'ref') {
                    if (want.t === 'str') return sref(a);
                    if (a.k === 'name') return refs[a.v] === 'ref' ? safe(a.v) : '&' + safe(a.v);
                    return '&' + (isPlace(a) ? place(a) : recv(val(a, want)));
                }
                if (CONTAINER(want)) alias(a, p.name);
                return val(a, want).s;
            });
            return A(fname(e.fn) + '(' + args.join(', ') + ')');
        }
        function ex(e) {
            switch (e.k) {
                case 'lit':
                    if (e.t === 'int') return A(Math.abs(Number(e.v)) > 2147483647 ? e.v + '_i64' : e.v);
                    if (e.t === 'float') return A(floatLit(e.v));
                    if (e.t === 'str') return A('String::from(' + strLit(e.v) + ')');
                    if (e.t === 'bool') return A(e.v);
                    error('None has no Rust translation'); return A('()');
                case 'name': return A(safe(e.v));
                case 'bin': {
                    const a = ty(e.l), b = ty(e.r), flt = a.t === 'float' || b.t === 'float';
                    if (e.op === '//') { if (!flt) { error('// on values of unknown type'); return A('0'); } return A('(' + wrap(num(e.l, true), PREC['/']) + ' / ' + wrap(num(e.r, true), PREC['/'] + 1) + ').floor()'); }
                    if (['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(e.op) < 0 || !((a.t === 'int' || a.t === 'float') && (b.t === 'int' || b.t === 'float'))) { error('operator ' + e.op + ' on ' + IR.tyStr(a) + ' and ' + IR.tyStr(b)); return A('0'); }
                    const p = e.op === '<<' || e.op === '>>' ? PREC.shift : PREC[e.op];
                    const bothLit = e.l.k === 'lit' && e.r.k === 'lit';
                    const l = bothLit && !flt ? typed(e.l) : num(e.l, flt), r = bothLit && !flt ? typed(e.r) : num(e.r, flt);
                    return A(wrap(l, p) + ' ' + e.op + ' ' + wrap(r, p + 1), p);
                }
                case 'un': { const x = ex(e.e); return A((e.op === '~' ? '!' : e.op === '+' ? '' : '-') + wrap(x, PREC.un), PREC.un); }
                case 'not': return A('!' + wrap(ex(e.e), PREC.un), PREC.un);
                case 'logic': { const p = e.op === 'and' ? PREC.and : PREC.or; return A(wrap(ex(e.l), p) + (e.op === 'and' ? ' && ' : ' || ') + wrap(ex(e.r), p + 1), p); }
                case 'cmp': {
                    const a = ty(e.l), b = ty(e.r);
                    if (['==', '!=', '<', '<=', '>', '>='].indexOf(e.op) < 0) { error('comparison ' + e.op); return A('false'); }
                    let l, r;
                    if (a.t === 'str' && b.t === 'str') {
                        const side = (x) => (x.k === 'lit' ? A(strLit(x.v)) : x.k === 'name' ? A(safe(x.v)) : ex(x));
                        l = side(e.l); r = side(e.r);
                        if (e.op !== '==' && e.op !== '!=') { l = A('&*' + recv(l), PREC.un); r = A('&*' + recv(r), PREC.un); }
                    } else if (a.t === 'list' && b.t === 'list') { l = A(place(e.l) + '[..]'); r = A(place(e.r) + '[..]'); }
                    else if ((a.t === 'int' || a.t === 'float') && (b.t === 'int' || b.t === 'float')) { const flt = a.t === 'float' || b.t === 'float'; l = num(e.l, flt); r = num(e.r, flt); }
                    else if (a.t === 'bool' && b.t === 'bool') { l = ex(e.l); r = ex(e.r); }
                    else { error('comparing ' + IR.tyStr(a) + ' with ' + IR.tyStr(b)); return A('false'); }
                    return A(wrap(l, PREC.cmp + 1) + ' ' + e.op + ' ' + wrap(r, PREC.cmp + 1), PREC.cmp);
                }
                case 'cond': { const want = ty(e); return A('(if ' + ex(e.c).s + ' { ' + val(e.a, want).s + ' } else { ' + val(e.b, want).s + ' })'); }
                case 'list': { const t = ty(e); if (!e.items.length) return A('Vec::<' + rty(t.a && t.a[0]) + '>::new()'); e.items.forEach((x) => alias(x)); return A('vec![' + e.items.map((x) => val(x, t.a && t.a[0]).s).join(', ') + ']'); }
                case 'dict': { const t = ty(e); rty(t); return val(e, t); }
                case 'index': {
                    const t = ty(e.o);
                    if (t.t === 'str') return opx(op('str.char_at', e.o, e.i));
                    return A(place(e));
                }
                case 'call': return e.fn ? call(e) : opx(e);
                case 'native': error('a native ' + e.lang + ' expression cannot be translated: ' + e.src.split('\n')[0]); return A('0');
            }
            error('unknown expression ' + e.k); return A('0');
        }
        function opx(e) {
            const a = e.args || [], t = a.map(ty), t0 = t[0] || T.unknown;
            const cast = (s) => A(s, PREC.cast);
            const h = (name, ...args) => { help(name); return A(name + '(' + args.join(', ') + ')'); };
            const R = (i) => (isPlace(a[i]) && a[i].k === 'name' ? safe(a[i].v) : a[i].k === 'lit' && a[i].t === 'str' ? strLit(a[i].v) : recv(ex(a[i])));
            const C = (i) => (isPlace(a[i]) && !(a[i].k !== 'name' && ty(parts(a[i])[0]).t === 'str') ? place(a[i]) : recv(ex(a[i])));
            const bad = (why) => { error(why || (e.op + ' on ' + IR.tyStr(t0) + ' has no Rust translation')); return A('0'); };
            switch (e.op) {
                case 'io.print_line': return a[0].k === 'lit' && a[0].t === 'str' ? A('println!(' + strLit(a[0].v.replace(/[{}]/g, '$&$&')) + ')') : A('println!("{}", ' + textOf(a[0]) + ')');
                case 'io.read_line': return h('fa_read_line');
                case 'io.read_all': return A('std::io::read_to_string(std::io::stdin()).expect("read failed")');
                case 'conv.int': if (t0.t === 'str') return A(R(0) + '.trim().parse::<i64>().expect("invalid literal for int()")'); if (t0.t === 'int') return ex(a[0]); if (t0.t === 'float' || t0.t === 'bool') return cast(wrap(ex(a[0]), PREC.cast) + ' as i64'); return bad();
                case 'conv.float': if (t0.t === 'str') return A(R(0) + '.trim().parse::<f64>().expect("could not convert string to float")'); if (t0.t === 'float') return ex(a[0]); if (t0.t === 'int') return cast(wrap(ex(a[0]), PREC.cast) + ' as f64'); return bad();
                case 'conv.str':
                    if (t0.t === 'str') return val(a[0]);
                    if (t0.t === 'int') return A(recv(typed(a[0])) + '.to_string()');
                    if (t0.t === 'bool') return A('String::from(if ' + ex(a[0]).s + ' { "True" } else { "False" })');
                    if (t0.t === 'float') return h('fa_float', ex(a[0]).s);
                    return bad();
                case 'conv.bool': if (t0.t === 'bool') return ex(a[0]); if (t0.t === 'int' || t0.t === 'float') return A(wrap(ex(a[0]), PREC.cmp + 1) + ' != ' + (t0.t === 'int' ? '0' : '0.0'), PREC.cmp); if (t0.t === 'str' || CONTAINER(t0)) return A('!' + C(0) + '.is_empty()', PREC.un); return bad();
                case 'num.abs': if (t0.t === 'int' || t0.t === 'float') return A(recv(typed(a[0])) + '.abs()'); return bad();
                case 'num.min': case 'num.max': {
                    const f = e.op.slice(4);
                    if (t0.t === 'int' && t[1].t === 'int') return A('std::cmp::' + f + '(' + ex(a[0]).s + ', ' + ex(a[1]).s + ')');
                    if (t0.t === 'float' && t[1].t === 'float') return A('f64::' + f + '(' + ex(a[0]).s + ', ' + ex(a[1]).s + ')');
                    return bad(e.op + ' needs two ints or two floats');
                }
                case 'list.min': case 'list.max': if (t0.t === 'list' && (t0.a[0].t === 'int' || t0.a[0].t === 'str')) return A(C(0) + '.iter().' + e.op.slice(5) + '().expect("empty sequence").clone()'); return bad();
                case 'list.sum': if (t0.t === 'list' && t0.a[0].t === 'int') return A(C(0) + '.iter().sum::<i64>()'); return bad('sum of ' + IR.tyStr(t0) + ' (Python sums floats differently)');
                case 'int.floordiv': return h('fa_floordiv', ex(a[0]).s, ex(a[1]).s);
                case 'int.mod': return h('fa_mod', ex(a[0]).s, ex(a[1]).s);
                case 'int.pow': return h('fa_pow', ex(a[0]).s, ex(a[1]).s);
                case 'num.div': return h('fa_div', num(a[0], true).s, num(a[1], true).s);
                case 'math.sqrt': return h('fa_sqrt', num(a[0], true).s);
                case 'math.floor': case 'math.ceil': if (t0.t === 'int') return ex(a[0]); return cast(recv(typed(a[0])) + '.' + e.op.slice(5) + '() as i64');
                case 'math.gcd': return h('fa_gcd', ex(a[0]).s, ex(a[1]).s);
                case 'num.round': if (t0.t === 'int') return ex(a[0]); return cast(recv(typed(a[0])) + '.round_ties_even() as i64');
                case 'fmt.fixed': return A('format!("{:.*}", ' + usizeOf(a[1]) + ', ' + num(a[0], true).s + ')');
                case 'coll.len':
                    if (t0.t === 'str') return cast(C(0) + '.chars().count() as i64');
                    if (CONTAINER(t0)) return cast(C(0) + '.len() as i64');
                    return bad();
                case 'coll.contains':
                    if (t0.t === 'str') return A(C(0) + '.contains(' + sref(a[1]) + ')');
                    if (t0.t === 'list') return A(C(0) + '.contains(' + (t[1].t === 'str' ? '&' + recv(val(a[1])) : '&' + recv(ex(a[1]))) + ')');
                    if (t0.t === 'dict') return A(C(0) + '.contains_key(' + keyRef(a[1]) + ')');
                    if (t0.t === 'set') return A(C(0) + '.contains(' + keyRef(a[1]) + ')');
                    return bad();
                case 'list.new': return A('Vec::new()');
                case 'list.filled': if (CONTAINER(t0)) return bad('a list filled with one shared collection'); return A('vec![' + val(a[0]).s + '; ' + usizeOf(a[1]) + ']');
                case 'list.append': if (t0.t !== 'list') return bad(); alias(a[1]); return A(place(a[0], true) + '.push(' + val(a[1], t0.a[0]).s + ')');
                case 'list.pop': if (t0.t !== 'list' || a.length > 1) return bad(); return A(place(a[0], true) + '.pop().expect("pop from empty list")');
                case 'list.insert': if (t0.t !== 'list') return bad(); alias(a[2]); return A(place(a[0], true) + '.insert(' + usizeOf(a[1]) + ', ' + val(a[2], t0.a[0]).s + ')');
                case 'list.reverse': return A(place(a[0], true) + '.reverse()');
                case 'list.sort': if (t0.t === 'list' && (t0.a[0].t === 'int' || t0.a[0].t === 'str')) return A(place(a[0], true) + '.sort()'); return bad();
                case 'list.sorted': if (t0.t === 'list' && (t0.a[0].t === 'int' || t0.a[0].t === 'str')) return h('fa_sorted', '&' + C(0)); return bad();
                case 'list.index_of': if (t0.t !== 'list') return bad(); return cast(C(0) + '.iter().position(|v| *v == ' + val(a[1]).s + ').expect("value is not in list") as i64');
                case 'list.copy': if (t0.t !== 'list' || CONTAINER(t0.a[0])) return bad(); return A(C(0) + '.to_vec()');
                case 'list.get': if (t0.t === 'str') return opx(op('str.char_at', a[0], a[1])); return A(place(e));
                case 'list.set': return A(place(a[0], true) + '[' + usizeOf(a[1]) + '] = ' + val(a[2], t0.a && t0.a[0]).s);
                case 'list.slice': if (t0.t !== 'list' || CONTAINER(t0.a[0])) return bad(); return h('fa_slice', '&' + C(0), ex(a[1]).s, ex(a[2]).s);
                case 'str.char_at': return A(C(0) + '.chars().nth(' + usizeOf(a[1]) + ').expect("string index out of range").to_string()');
                case 'str.split_ws': return A(R(0) + '.split_whitespace().map(String::from).collect::<Vec<String>>()');
                case 'str.split_sep': if (a[1].k !== 'lit' || !a[1].v) return h('fa_split', sref(a[0]), sref(a[1])); return A(R(0) + '.split(' + strLit(a[1].v) + ').map(String::from).collect::<Vec<String>>()');
                case 'str.split_ints': return A(R(0) + '.split_whitespace().map(|t| t.parse::<i64>().expect("invalid literal for int()")).collect::<Vec<i64>>()');
                case 'str.strip': return A(R(0) + '.trim().to_string()');
                case 'str.upper': return A(R(0) + '.to_uppercase()');
                case 'str.lower': return A(R(0) + '.to_lowercase()');
                case 'str.join': return A(C(1) + '.join(' + sref(a[0]) + ')');
                case 'str.join_num': if (!t[1] || t[1].t !== 'list' || t[1].a[0].t !== 'int') return bad('join of non integers'); return A(C(1) + '.iter().map(|v| v.to_string()).collect::<Vec<String>>().join(' + sref(a[0]) + ')');
                case 'str.replace': return A(R(0) + '.replace(' + sref(a[1]) + ', ' + sref(a[2]) + ')');
                case 'str.startswith': return A(R(0) + '.starts_with(' + sref(a[1]) + ')');
                case 'str.endswith': return A(R(0) + '.ends_with(' + sref(a[1]) + ')');
                case 'str.find': return h('fa_find', sref(a[0]), sref(a[1]));
                case 'str.concat': return A('format!("{}{}", ' + textOf(a[0]) + ', ' + textOf(a[1]) + ')');
                case 'str.repeat': return A(R(0) + '.repeat(' + (a[1].k === 'lit' ? a[1].v : wrap(ex(a[1]), PREC.atom) + '.max(0) as usize') + ')');
                case 'str.slice': return h('fa_substr', sref(a[0]), ex(a[1]).s, ex(a[2]).s);
                case 'str.is_digit': return h('fa_isdigit', sref(a[0]));
                case 'str.char_code': return cast(R(0) + '.chars().next().expect("empty string") as i64');
                case 'str.from_code': return A('char::from_u32(' + wrap(ex(a[0]), PREC.cast) + ' as u32).expect("invalid code point").to_string()');
                case 'dict.new': uses.add('HashMap'); return A(MAP + '::new()');
                case 'dict.get': return A(place(e));
                case 'dict.get_default': if (t0.t !== 'dict') return bad(); return A(C(0) + '.get(' + keyRef(a[1]) + ').cloned().unwrap_or(' + val(a[2], t0.a[1]).s + ')');
                case 'dict.put': alias(a[2]); return A(place(a[0], true) + '.insert(' + val(a[1], t0.a && t0.a[0]).s + ', ' + val(a[2], t0.a && t0.a[1]).s + ')');
                case 'dict.delete': return A(place(a[0], true) + '.remove(' + keyRef(a[1]) + ').expect("KeyError")');
                case 'dict.keys': if (t0.t !== 'dict') return bad(); return A(C(0) + '.keys()');
                case 'dict.sorted_keys': if (ordered) return h('fa_sorted', '&' + C(0) + '.keys()'); return h('fa_sorted_keys', (a[0].k === 'name' && refs[a[0].v] ? '' : '&') + C(0));
                case 'set.add': return A(place(a[0], true) + '.insert(' + val(a[1], t0.a && t0.a[0]).s + ')');
                case 'set.remove': return h('fa_set_remove', '&mut ' + place(a[0], true), keyRef(a[1]));
                case 'set.discard': return A(place(a[0], true) + '.remove(' + keyRef(a[1]) + ')');
                case 'io.write': return a[0].k === 'lit' && a[0].t === 'str' ? A('print!(' + strLit(a[0].v.replace(/[{}]/g, '$&$&')) + ')') : A('print!("{}", ' + textOf(a[0]) + ')');
                case 'file.read_all': return A('std::fs::read_to_string(' + sref(a[0]) + ').expect("cannot read file")');
            }
            return bad();
        }
        const out = []; const ind = (d) => '    '.repeat(d);
        const post = (s) => (s.c && s.c.a ? ' // ' + s.c.a : '');
        const declared = (t) => rty(t);
        const defaultOf = (t) => (t.t === 'int' ? '0' : t.t === 'float' ? '0.0' : t.t === 'bool' ? 'false' : t.t === 'str' ? 'String::new()' : t.t === 'list' ? 'Vec::new()' : t.t === 'dict' ? MAP + '::new()' : t.t === 'set' ? 'HashSet::new()' : '()');
        const needsMut = (v) => U.set.has(v) || U.mut.has(v);
        const block = (body, d) => (body || []).forEach((s) => stmt(s, d));
        function line(d, s, build) { // one statement; temporaries it needs go in front
            const saved = pre; pre = []; const text = build(); const p = pre; pre = saved;
            p.forEach((l) => out.push(ind(d) + l)); out.push(ind(d) + text + post(s));
        }
        const cond = (e) => { const s = ex(e).s; return s; };
        function head(e) { const saved = pre; pre = null; const s = cond(e); pre = saved; return s; }
        function indexAssign(s, d) {
            const to = s.to, t = ty(to.o), root = placeRoot(to);
            line(d, s, () => {
                const hoist = (e, want) => { if (!namesIn(e).has(root)) return null; const n = '__i' + (++tmp); pre.push('let ' + n + ': ' + rty(want) + ' = ' + val(e, want).s + ';'); return nm(n); };
                if (t.t === 'dict') {
                    if (s.k === 'aug') return '*' + place(to.o, true) + '.get_mut(' + keyRef(to.i) + ').expect("KeyError") ' + s.op + '= ' + num(s.val, t.a[1].t === 'float').s + ';';
                    alias(s.val); return place(to.o, true) + '.insert(' + val(to.i, t.a[0]).s + ', ' + val(s.val, t.a[1]).s + ');';
                }
                if (t.t !== 'list') { error('assignment into a ' + IR.tyStr(t)); return ''; }
                const i = hoist(to.i, T.int); const v = hoist(s.val, ty(s.val));
                if (i) fn.locals[i.v] = T.int; if (v) fn.locals[v.v] = ty(s.val);
                alias(s.val);
                const value = s.k === 'aug' ? num(v || s.val, t.a[0].t === 'float').s : val(v || s.val, t.a[0]).s;
                return place(to.o, true) + '[' + usizeOf(i || to.i) + '] ' + (s.k === 'aug' ? s.op + '= ' : '= ') + value + ';';
            });
        }
        function stmt(s, d) {
            cur = s;
            if (s.c && s.c.sp) out.push('');
            ((s.c && s.c.b) || []).forEach((t) => out.push(ind(d) + '// ' + t));
            const I = ind(d);
            switch (s.k) {
                case 'comment': out.push(I + '// ' + s.s); return;
                case 'pass': case 'import': if (s.c && s.c.a) out.push(I + '// ' + s.c.a); return;
                case 'declare': { const t = (s.ty && s.ty.t !== 'unknown' && s.ty) || fn.locals[s.name]; out.push(I + 'let mut ' + safe(s.name) + ': ' + declared(t) + ' = ' + defaultOf(t || T.unknown) + ';'); return; }
                case 'assign': {
                    if (s.to.k === 'index') { indexAssign(s, d); return; }
                    const v = s.to.v, t = (fn.locals && fn.locals[v]) || s.ty || ty(s.val);
                    line(d, s, () => {
                        if (CONTAINER(t)) {
                            alias(s.val, v);
                            if (s.val.k === 'call' && s.val.fn && returnsParam[s.val.fn]) returnsParam[s.val.fn].forEach((i) => { const r = placeRoot(s.val.args[i]); if (r && r !== v && (U.mut.has(v) || U.mut.has(r)) && !free(s, r)) error('a function returns its own argument and it is changed afterwards (' + s.val.fn + ')'); });
                        }
                        const value = val(s.val, t).s;
                        if (refs[v]) { error('a borrowed parameter is reassigned: ' + v); return ''; }
                        return (s.decl ? 'let ' + (needsMut(v) ? 'mut ' : '') + safe(v) + ': ' + declared(t) : safe(v)) + ' = ' + value + ';';
                    });
                    return;
                }
                case 'aug': {
                    if (s.to.k === 'index') { indexAssign(s, d); return; }
                    const t = ty(s.to);
                    if (!(t.t === 'int' || t.t === 'float') || ['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(s.op) < 0) { error(s.op + '= on ' + IR.tyStr(t)); return; }
                    if (t.t === 'int' && ty(s.val).t !== 'int') error('a float is added into an int variable');
                    line(d, s, () => safe(s.to.v) + ' ' + s.op + '= ' + num(s.val, t.t === 'float').s + ';'); return;
                }
                case 'expr':
                    if (s.e.k === 'lit') return;
                    line(d, s, () => ex(s.e).s + ';'); return;
                case 'ret': {
                    const want = fn.ret || T.void;
                    if (!s.val) { if (want.t !== 'void') error('return without a value in ' + fn.name); out.push(I + 'return;' + post(s)); return; }
                    if (want.t === 'void') { error('a value is returned from ' + fn.name + ' which has no return type'); return; }
                    line(d, s, () => { const r = placeRoot(s.val); if (r && CONTAINER(want) && !fn.params.some((p) => p.name === r)) { if (s.val.k !== 'name') alias(s.val); else return 'return ' + safe(r) + ';'; } if (s.val.k === 'name' && refs[s.val.v] && want.t === 'list' && CONTAINER(want.a[0])) { help('fa_returned'); return 'return fa_returned(' + safe(s.val.v) + ');'; }
                        return 'return ' + val(s.val, want).s + ';'; });
                    return;
                }
                case 'brk': out.push(I + 'break;' + post(s)); return;
                case 'cont': out.push(I + 'continue;' + post(s)); return;
                case 'raise': out.push(I + (s.val ? 'panic!("{}", ' + textOf(s.val) + ');' : 'panic!("error");') + post(s)); return;
                case 'if': {
                    out.push(I + 'if ' + head(s.cond) + ' {' + post(s)); block(s.then, d + 1); let cur = s;
                    while (cur.else && cur.else.length === 1 && cur.else[0].k === 'if' && !(cur.else[0].c && (cur.else[0].c.b || cur.else[0].c.sp))) { cur = cur.else[0]; out.push(I + '} else if ' + head(cur.cond) + ' {' + post(cur)); block(cur.then, d + 1); }
                    if (cur.else && cur.else.length) { out.push(I + '} else {'); block(cur.else, d + 1); }
                    out.push(I + '}'); return;
                }
                case 'while': out.push(I + (s.cond.k === 'lit' && s.cond.v === 'true' ? 'loop {' : 'while ' + head(s.cond) + ' {') + post(s)); block(s.body, d + 1); out.push(I + '}'); return;
                case 'forrange': {
                    const st = s.step ? (s.step.k === 'lit' ? +s.step.v : s.step.k === 'un' && s.step.op === '-' && s.step.e.k === 'lit' ? -s.step.e.v : null) : 1;
                    if (!st) { error('range step must be a non zero literal'); return; }
                    line(d, s, () => {
                        const from = ex(s.from), to = ex(s.to);
                        let range = wrap(from, PREC['+']) + '..' + wrap(to, PREC['+']);
                        if (st < 0) range = '(' + wrap(to, PREC['+']) + ' + 1..' + wrap(from, PREC['+']) + ' + 1).rev()';
                        if (Math.abs(st) !== 1) range = (st > 0 ? '(' + range + ')' : range) + '.step_by(' + Math.abs(st) + ')';
                        let bodySets = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name' && x.to.v === s.var) bodySets = true; });
                        return 'for ' + (bodySets ? 'mut ' : '') + safe(s.var) + ' in ' + range + ' {';
                    });
                    block(s.body, d + 1); out.push(I + '}'); return;
                }
                case 'foreach': {
                    const t = ty(s.iter), root = placeRoot(s.iter);
                    line(d, s, () => {
                        let sets = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name' && x.to.v === s.var) sets = true; });
                        const v = (sets ? 'mut ' : '') + safe(s.var);
                        if (t.t === 'str') return 'for ' + v + ' in ' + (s.iter.k === 'name' ? safe(s.iter.v) : recv(ex(s.iter))) + '.chars().map(|c| c.to_string()) {';
                        if (t.t === 'dict') {
                            if (root && usage({ body: s.body, locals: fn.locals }, modes).len.has(root)) { let adds = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' && x.to.k === 'index' && placeRoot(x.to) === root && !(x.to.i.k === 'name' && x.to.i.v === s.var)) || (x.k === 'expr' && x.e.op && /^dict\.(put|delete)$/.test(x.e.op) && placeRoot(x.e.args[0]) === root)) adds = true; }); if (adds) error('the dictionary may change size while it is iterated: ' + root); }
                            return 'for ' + v + ' in ' + place(s.iter) + '.keys() {';
                        }
                        if (t.t !== 'list') { error('iterating a ' + IR.tyStr(t) + ' (Python keeps no order Rust can follow)'); return 'for ' + v + ' in [] {'; }
                        const et = t.a[0];
                        if (root && usage({ body: s.body, locals: fn.locals }, modes).len.has(root)) error('the list changes size while it is iterated: ' + root);
                        if (CONTAINER(et) && U.mut.has(s.var)) error('a list element is changed through the loop variable');
                        if (isPlace(s.iter)) { let bodyChanges = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && placeRoot(x.to) === root) bodyChanges = true; }); if (bodyChanges) error('the list is changed while it is iterated: ' + root); return COPY(et) ? 'for &' + v + ' in ' + place(s.iter) + '.iter() {' : 'for ' + v + ' in ' + place(s.iter) + '.iter().cloned() {'; }
                        return 'for ' + v + ' in ' + ex(s.iter).s + ' {';
                    });
                    block(s.body, d + 1); out.push(I + '}'); return;
                }
                case 'native': error('a native ' + s.lang + ' block cannot be translated: ' + s.src.split('\n')[0]); s.src.split('\n').forEach((l) => out.push(I + '// NATIVE ' + l)); return;
            }
            error('unsupported statement ' + s.k);
        }
        function func(f) {
            fn = f; f.locals = f.locals || {}; f.params.forEach((p) => { if (p.ty) f.locals[p.name] = p.ty; });
            U = usage(f, modes); free = movable(f); refs = {};
            escapes(f).forEach((v) => error('loop variable ' + v + ' is used outside its loop in ' + f.name));
            if (f.doc) f.doc.split('\n').forEach((l) => out.push('/// ' + l));
            const ps = f.params.map((p, i) => {
                const t = pty(f, p), m = modes[f.name][i];
                if (m !== 'val') refs[p.name] = m;
                if (m === 'val') return (U.set.has(p.name) ? 'mut ' : '') + safe(p.name) + ': ' + rty(t);
                if (m === 'mut') return safe(p.name) + ': &mut ' + rty(t);
                return safe(p.name) + ': &' + (t.t === 'str' ? 'str' : t.t === 'list' ? '[' + rty(t.a[0]) + ']' : rty(t));
            });
            const ret = f.ret && f.ret.t !== 'void' ? ' -> ' + rty(f.ret) : '';
            if (ret && !alwaysReturns(f.body)) error(f.name + ' can reach its end without returning a value');
            out.push('fn ' + (f === L.main ? 'main' : fname(f.name)) + '(' + ps.join(', ') + ')' + ret + ' {' + post(f));
            block(f.body, 1); out.push('}');
        }
        L.globals.forEach((g) => {
            const t = g.val.t;
            out.push('const ' + safe(g.to.v) + ': ' + (t === 'int' ? 'i64' : t === 'float' ? 'f64' : t === 'bool' ? 'bool' : '&str') + ' = ' + (t === 'str' ? strLit(g.val.v) : t === 'float' ? floatLit(g.val.v) : g.val.v) + ';');
            if (t === 'str' || t === 'none') error('string or None module constants are not supported');
        });
        ir.body.forEach((s) => { if (s.k === 'func') { if (out.length) out.push(''); ((s.c && s.c.b) || []).forEach((t) => out.push('// ' + t)); func(s); } });
        if (L.main) { if (out.length) out.push(''); func(L.main); }
        else if (L.entry && L.entry !== 'main') out.push('', 'fn main() {', '    ' + fname(L.entry) + '();', '}');
        else if (!L.entry) error('there is no entry point to run');
        const head2 = [...uses].sort().map((u) => 'use std::collections::' + u + ';');
        const helpers = (ordered ? [ORDERED] : []).concat(Object.keys(HELPERS).filter((h) => used.has(h)).map((h) => HELPERS[h]));
        const code = (head2.length ? head2.join('\n') + '\n\n' : '') + (helpers.length ? helpers.join('\n\n') + '\n\n' : '') + out.join('\n') + '\n';
        return { code, diags };
    }

    // ---------- frontend: Rust ----------
    const norm = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, '');
    const HELPER_NORM = {}; Object.keys(HELPERS).forEach((h) => { HELPER_NORM[h] = norm(HELPERS[h]); });

    function parse(source, rustParser) {
        const src = String(source), tree = rustParser(src), diags = [], srcOf = new WeakMap(), S = scopes();
        const syntax = !(tree.hasError && tree.hasError());
        const ir = IR.mod({ src: { lang: 'rust' }, name: 'Module' });
        if (!syntax) return { ir, natives: 0, syntax, diags: [{ level: 'error', msg: 'The source has syntax errors.' }] };
        const isC = (n) => n.type === 'line_comment' || n.type === 'block_comment';
        const kids = (n) => n.namedChildren.filter((c) => !isC(c) && c.type !== 'attribute_item');
        const f = (n, k) => n.childForFieldName(k);
        const txt = (n) => n.text;
        const known = new Set();
        function tyOf(n) {
            if (!n) return null;
            const s = txt(n).replace(/\s+/g, '').replace(/^&(?:'\w+)?(?:mut)?/, '');
            const go = (x) => {
                x = x.replace(/^&(?:'\w+)?(?:mut)?/, '');
                if (/^(i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)$/.test(x)) return T.int;
                if (x === 'f64' || x === 'f32') return T.float;
                if (x === 'bool') return T.bool; if (x === 'String' || x === 'str' || x === 'char') return T.str; if (x === '()') return T.void;
                let m = /^Vec<(.*)>$/.exec(x) || /^\[([^;]*)\]$/.exec(x); if (m) return IR.list(go(m[1]));
                m = /^HashSet<(.*)>$/.exec(x); if (m) return IR.set(go(m[1]));
                m = /^(?:HashMap|BTreeMap|FaDict)<(.*)>$/.exec(x);
                if (m) { let d = 0, i = 0; for (; i < m[1].length; i++) { const c = m[1][i]; if (c === '<') d++; if (c === '>') d--; if (c === ',' && !d) break; } return IR.dict(go(m[1].slice(0, i)), go(m[1].slice(i + 1))); }
                if (x === '_') return T.unknown;
                return no('type ' + x);
            };
            return go(s);
        }
        const strValue = (n) => {
            const t = txt(n);
            if (/^r#*"/.test(t)) return t.replace(/^r#*"/, '').replace(/"#*$/, '');
            if (/^b/.test(t)) no('byte string');
            const M = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', "'": "'", '"': '"' };
            return t.slice(1, -1).replace(/\\(?:u\{([0-9a-fA-F]+)\}|x([0-9a-fA-F]{2})|\r?\n\s*|(.))/g, (m, u, x, c) => (u || x ? String.fromCodePoint(parseInt(u || x, 16)) : c === undefined ? '' : M[c] !== undefined ? M[c] : no('escape \\' + c)));
        };
        const reparse = (text) => { const r = rustParser('fn __f() { let __x = ' + text + '; }'); if (r.hasError()) no('macro argument ' + text); const fnn = kids(r)[0]; return f(kids(f(fnn, 'body'))[0], 'value'); };
        function macroArgs(n) {
            const tt = n.namedChildren.find((c) => c.type === 'token_tree'); const body = txt(tt).slice(1, -1);
            const out = []; let d = 0, cur = '', q = false;
            for (let i = 0; i < body.length; i++) {
                const c = body[i];
                if (q) { cur += c; if (c === '\\') cur += body[++i]; else if (c === '"') q = false; continue; }
                if (c === '"') q = true; if ('([{'.indexOf(c) >= 0) d++; if (')]}'.indexOf(c) >= 0) d--;
                if (c === ',' && !d) { out.push(cur); cur = ''; } else cur += c;
            }
            if (cur.trim()) out.push(cur);
            return out.map((x) => x.trim());
        }
        function format(args) { // format!("..", a, b) as a string expression
            if (!args.length) return lit('str', '');
            const first = reparse(args[0]); if (first.type !== 'string_literal' && first.type !== 'raw_string_literal') no('format string is not a literal');
            const fmt = strValue(first), rest = args.slice(1).map((a) => { if (/^\w+\s*=/.test(a)) no('named format argument'); return ex(reparse(a)); });
            const parts = []; let cur = '', next = 0;
            for (let i = 0; i < fmt.length; i++) {
                const c = fmt[i];
                if ((c === '{' || c === '}') && fmt[i + 1] === c) { cur += c; i++; continue; }
                if (c !== '{') { cur += c; continue; }
                const j = fmt.indexOf('}', i), spec = fmt.slice(i + 1, j); i = j;
                if (spec === ':.*') { const prec = rest[next++], v = rest[next++]; if (!v) no('format argument count'); if (cur) { parts.push(lit('str', cur)); cur = ''; } parts.push(Object.assign(op('fmt.fixed', v, prec), { fixed: true })); continue; }
                const m = /^([A-Za-z_]\w*)?(?::(\?|\.(\d+))?)?$/.exec(spec); if (!m) no('format spec {' + spec + '}');
                const v = m[1] ? nm(S.name(m[1])) : rest[next++]; if (!v) no('format argument count');
                if (cur) { parts.push(lit('str', cur)); cur = ''; }
                if (m[3] !== undefined) parts.push(Object.assign(op('fmt.fixed', v, lit('int', m[3])), { fixed: true }));
                else parts.push(Object.assign(op('conv.str', v), { fmt: m[2] === '?' ? 'int' : 'any' }));
            }
            if (next !== rest.length) no('format argument count');
            if (cur || !parts.length) parts.push(lit('str', cur));
            return parts.reduce((a, b) => op('str.concat', a, b));
        }
        const argsOf = (n) => kids(f(n, 'arguments'));
        // a method chain as a list: base, then {name, args, generic}
        function chain(n) {
            const steps = []; let cur = n;
            while (cur.type === 'call_expression') {
                let fun = f(cur, 'function'), generic = null;
                if (fun.type === 'generic_function') { generic = txt(f(fun, 'type_arguments')).replace(/\s+/g, '').slice(1, -1); fun = f(fun, 'function'); }
                if (fun.type !== 'field_expression') break;
                steps.unshift({ name: txt(f(fun, 'field')), args: argsOf(cur), generic });
                cur = f(fun, 'value');
            }
            return { base: cur, steps };
        }
        const closure = (n) => { if (!n || n.type !== 'closure_expression') return null; const ps = kids(f(n, 'parameters')); return ps.length === 1 ? { p: txt(ps[0]).replace(/^&/, ''), body: f(n, 'body') } : null; };
        const mapsTo = (arg, re) => { if (re.test(txt(arg).replace(/\s+/g, ''))) return true; const c = closure(arg); return !!c && re.test(txt(c.body).replace(/\s+/g, '').replace(new RegExp('^\\*?' + c.p + '\\b'), '$')); };
        const INT_PARSE = /^\$(\.trim\(\))?\.parse(::<(i64|i32|u64|u32|usize)>)?\(\)\.(unwrap\(\)|expect\("[^"]*"\))$/;
        const TO_STRING = /^(String::from|str::to_string|str::to_owned|ToString::to_string|\$\.to_string\(\)|\$\.to_owned\(\)|\$\.into\(\))$/;
        function method(node, expect) {
            const { base, steps } = chain(node);
            let v = null, i = 0, view = null; // view: 'chars' | 'iter' | 'split' | 'keys'
            const more = () => i < steps.length;
            const take = (...names) => (more() && names.indexOf(steps[i].name) >= 0 ? steps[i++] : null);
            const unwrapped = () => { if (!take('unwrap', 'expect')) no('Option or Result used without unwrap'); };
            // char::from_u32(n as u32).expect(..).to_string() is chr(n)
            if (base.type === 'call_expression' && path(f(base, 'function')) === 'char::from_u32') {
                let code = argsOf(base)[0]; if (code.type === 'type_cast_expression' && txt(f(code, 'type')) === 'u32') code = f(code, 'value');
                v = op('str.from_code', ex(code)); unwrapped(); take('to_string');
            } else v = ex(base);
            while (more()) {
                const s = steps[i++], a = s.args;
                if (view === 'chars') {
                    if (s.name === 'count') v = op('coll.len', v);
                    else if (s.name === 'nth') { v = op('str.char_at', v, ex(a[0])); unwrapped(); }
                    else if (s.name === 'next') { v = op('str.char_at', v, lit('int', 0)); v.first = true; unwrapped(); if (take('to_digit')) no('to_digit'); }
                    else if (s.name === 'map' && mapsTo(a[0], TO_STRING)) continue;
                    else if (s.name === 'all' && closure(a[0]) && norm(txt(closure(a[0]).body)) === closure(a[0]).p + '.is_ascii_digit()') no('is_ascii_digit on its own');
                    else no('chars().' + s.name);
                    view = null; continue;
                }
                if (view === 'split') {
                    const sp = v;
                    if (s.name === 'map' && mapsTo(a[0], INT_PARSE) && sp.op === 'str.split_ws') { v = op('str.split_ints', sp.args[0]); continue; }
                    if (s.name === 'map' && mapsTo(a[0], TO_STRING)) continue;
                    if (s.name === 'collect') { view = null; continue; }
                    no('split().' + s.name);
                }
                if (view === 'iter' || view === 'keys') {
                    if (s.name === 'cloned' || s.name === 'copied') continue;
                    if (s.name === 'collect') { if (view === 'keys') v = op('dict.keys', v); else v = Object.assign(op('list.copy', v), { clone: true }); view = null; continue; }
                    if (view === 'keys') no('keys().' + s.name);
                    if (s.name === 'sum') { if (s.generic && tyOf2(s.generic).t !== 'int') no('float sum'); v = op('list.sum', v); }
                    else if (s.name === 'max' || s.name === 'min') { v = op('list.' + s.name, v); unwrapped(); take('clone'); }
                    else if (s.name === 'position' && closure(a[0])) { const c = closure(a[0]); const m = c.body; if (m.type !== 'binary_expression' || txt(f(m, 'operator')) !== '==' || txt(f(m, 'left')).replace(/^\*/, '') !== c.p) no('position predicate'); v = op('list.index_of', v, ex(f(m, 'right'))); unwrapped(); }
                    else if (s.name === 'map' && mapsTo(a[0], /^\$\.to_string\(\)$/)) { take('collect'); const j = take('join'); if (!j) no('map without join'); v = op('str.join_num', ex(j.args[0]), v); }
                    else no('iter().' + s.name);
                    view = null; continue;
                }
                switch (s.name) {
                    case 'len': v = Object.assign(op('coll.len', v), { bytes: true }); break;
                    case 'chars': view = 'chars'; break;
                    case 'iter': case 'into_iter': view = 'iter'; break;
                    case 'keys': view = 'keys'; break;
                    case 'split_whitespace': view = 'split'; v = op('str.split_ws', v); break;
                    case 'split': { const sep = ex(a[0]); if (sep.k !== 'lit' || sep.t !== 'str' || !sep.v) no('split separator'); view = 'split'; v = op('str.split_sep', v, sep); break; }
                    case 'clone': v = Object.assign(op('list.copy', v), { clone: true }); break;
                    case 'to_vec': v = Object.assign(op('list.copy', v), { clone: true }); break;
                    case 'to_string': v = Object.assign(op('conv.str', v), { fmt: 'any' }); break;
                    case 'to_owned': case 'as_str': case 'as_slice': break;
                    case 'trim': v = op('str.strip', v); break;
                    case 'to_uppercase': v = op('str.upper', v); break;
                    case 'to_lowercase': v = op('str.lower', v); break;
                    case 'starts_with': v = op('str.startswith', v, ex(a[0])); break;
                    case 'ends_with': v = op('str.endswith', v, ex(a[0])); break;
                    case 'replace': if (a.length !== 2) no('replace'); v = op('str.replace', v, ex(a[0]), ex(a[1])); break;
                    case 'repeat': v = op('str.repeat', v, ex(a[0])); break;
                    case 'join': v = op('str.join', ex(a[0]), v); break;
                    case 'contains': case 'contains_key': v = op('coll.contains', v, ex(a[0])); break;
                    case 'is_empty': v = cmp('==', op('coll.len', v), lit('int', 0)); break;
                    case 'parse': {
                        const want = s.generic ? tyOf2(s.generic) : expect; if (!want || (want.t !== 'int' && want.t !== 'float')) no('parse() without a known number type');
                        v = op(want.t === 'int' ? 'conv.int' : 'conv.float', v); unwrapped(); break;
                    }
                    case 'push': v = op('list.append', v, ex(a[0])); break;
                    case 'push_str': if (v.k !== 'name') no('push_str target'); v = { k: 'pushstr', to: v, val: ex(a[0]) }; break;
                    case 'pop': v = op('list.pop', v); if (more()) unwrapped(); break;
                    case 'insert': if (a.length === 1) { v = op('set.add', v, ex(a[0])); break; } if (a.length !== 2) no('insert'); v = Object.assign(op('list.insert', v, ex(a[0]), ex(a[1])), { byType: true }); break;
                    case 'remove': v = Object.assign(op('dict.delete', v, ex(a[0])), { byType: true }); if (take('expect', 'unwrap')) v.strict = true; break;
                    case 'reverse': v = op('list.reverse', v); break;
                    case 'sort': case 'sort_unstable': v = op('list.sort', v); break;
                    case 'swap': if (v.k !== 'name' && v.k !== 'index') no('swap in a temporary'); v = { k: 'swap', o: v, a: ex(a[0]), b: ex(a[1]) }; break;
                    case 'abs': v = op('num.abs', v); break;
                    case 'pow': v = op('int.pow', v, ex(a[0].type === 'type_cast_expression' && txt(f(a[0], 'type')) === 'u32' ? f(a[0], 'value') : a[0])); break;
                    case 'min': case 'max': v = op('num.' + s.name, v, ex(a[0])); break;
                    case 'sqrt': v = op('math.sqrt', v); break;
                    case 'floor': case 'ceil': { const inner = op('math.' + s.name, v); v = op('conv.float', inner); v.rounded = inner; break; }
                    case 'round_ties_even': { const inner = op('num.round', v); v = op('conv.float', inner); v.rounded = inner; break; }
                    case 'get': {
                        if (a.length !== 1) no('get');
                        const key = ex(a[0]); take('copied', 'cloned');
                        if (take('unwrap_or')) v = op('dict.get_default', v, key, ex(steps[i - 1].args[0]));
                        else { unwrapped(); v = { k: 'index', o: v, i: key }; take('clone'); }
                        break;
                    }
                    case 'get_mut': { v = { k: 'index', o: v, i: ex(a[0]) }; unwrapped(); v.mutref = true; break; }
                    case 'entry': { const key = ex(a[0]); const o = take('or_insert'); if (!o) no('entry without or_insert'); v = { k: 'entry', o: v, i: key, def: ex(o.args[0]) }; break; }
                    default: no('method .' + s.name + '()');
                }
            }
            if (view === 'split') no('lazy split iterator');
            if (view === 'iter' || view === 'keys' || view === 'chars') return { k: 'iterator', of: v, view };
            return v;
        }
        const tyOf2 = (s) => (/^(i\d+|u\d+|isize|usize)$/.test(s) ? T.int : /^f(32|64)$/.test(s) ? T.float : T.unknown);
        function path(n) { return txt(n).replace(/\s+/g, ''); }
        // `a..b`, split on the text: the grammar reads `0..n + 1` as `(0..n) + 1`
        function range(text) {
            let d = 0, q = false;
            for (let i = 0; i < text.length; i++) {
                const c = text[i];
                if (q) { if (c === '\\') i++; else if (c === '"') q = false; continue; }
                if (c === '"') q = true; else if ('([{'.indexOf(c) >= 0) d++; else if (')]}'.indexOf(c) >= 0) d--;
                else if (!d && c === '.' && text[i + 1] === '.') {
                    const incl = text[i + 2] === '=', a = text.slice(0, i).trim(), b = text.slice(i + (incl ? 3 : 2)).trim();
                    return { a: a ? reparse(a) : null, b: b ? reparse(b) : null, incl };
                }
            }
            return null;
        }
        function ex(n, expect) {
            if (!n) no('missing expression');
            switch (n.type) {
                case 'integer_literal': { const t = txt(n).replace(/_/g, '').replace(/(i|u)(8|16|32|64|128|size)$/, ''); return lit('int', /^0[xob]/.test(t) ? BigInt(t).toString() : t); }
                case 'float_literal': return lit('float', txt(n).replace(/_/g, '').replace(/f(32|64)$/, ''));
                case 'boolean_literal': return lit('bool', txt(n));
                case 'string_literal': case 'raw_string_literal': return lit('str', strValue(n));
                case 'char_literal': return lit('str', strValue(n));
                case 'identifier': return nm(S.name(txt(n)));
                case 'parenthesized_expression': return ex(kids(n)[0], expect);
                case 'unit_expression': return no('unit value');
                case 'reference_expression': if (n.namedChildren.some((c) => c.type === 'mutable_specifier') && f(n, 'value').type === 'index_expression' && /\.\./.test(txt(f(n, 'value')))) no('a mutable slice'); return ex(f(n, 'value'), expect);
                case 'unary_expression': {
                    const o = n.children[0].type, x = ex(kids(n)[0], expect);
                    if (o === '!') { if (x.k === 'lit' && x.t === 'int') no('bit not'); return { k: 'not', e: x, maybeBits: true }; }
                    if (o === '-') return { k: 'un', op: '-', e: x };
                    return x; // dereference
                }
                case 'binary_expression': {
                    const o = txt(f(n, 'operator')), l = ex(f(n, 'left'), expect), r = ex(f(n, 'right'), expect);
                    if (o === '&&' || o === '||') return { k: 'logic', op: o === '&&' ? 'and' : 'or', l, r };
                    if (['==', '!=', '<', '<=', '>', '>='].indexOf(o) >= 0) return cmp(o, l, r);
                    if (o === '/' || o === '%') return Object.assign(bin(o === '/' ? '//' : '%', l, r), { trunc: true });
                    if (['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(o) >= 0) return bin(o, l, r);
                    return no('operator ' + o);
                }
                case 'type_cast_expression': {
                    const t = txt(f(n, 'type')), vn = f(n, 'value'), x = ex(vn);
                    if (x.rounded && /^(i64|isize)$/.test(t)) return x.rounded;
                    if (x.first && /^(i64|i32|u32)$/.test(t)) return op('str.char_code', x);
                    if (/^(i64|i128|isize|usize)$/.test(t)) return x.op === 'coll.len' ? x : x.k === 'lit' && x.t === 'str' ? op('str.char_code', x) : Object.assign(op('conv.int', x), { cast: true });
                    if (t === 'f64') return Object.assign(op('conv.float', x), { cast: true });
                    return no('cast to ' + t);
                }
                case 'index_expression': {
                    const [o, i] = kids(n);
                    const r = range(txt(i));
                    if (r) {
                        if (!r.a && !r.b) return ex(o);
                        const a = r.a ? ex(r.a) : lit('int', 0), obj = ex(o);
                        let b = r.b ? ex(r.b) : op('coll.len', obj);
                        if (r.incl) b = bin('+', b, lit('int', 1));
                        return Object.assign(op('list.slice', obj, a, b), { rustSlice: true });
                    }
                    return { k: 'index', o: ex(o), i: ex(i) };
                }
                case 'field_expression': return no('field access');
                case 'array_expression': { if (/;/.test(txt(n))) { const [v, c] = kids(n); return op('list.filled', ex(v), ex(c)); } return { k: 'list', items: kids(n).map((x) => ex(x)) }; }
                case 'macro_invocation': {
                    const m = txt(f(n, 'macro')), a = macroArgs(n);
                    if (m === 'vec') { const t = txt(n.namedChildren.find((c) => c.type === 'token_tree')); if (/;/.test(t.replace(/"(\\.|[^"\\])*"/g, ''))) { const r = reparse('[' + t.slice(1, -1) + ']'); const [v, c] = kids(r); const filled = ex(v); if (filled.k === 'list' || filled.op === 'list.filled') no('nested vec! repeat shares rows in Python'); return op('list.filled', filled, ex(c)); } return { k: 'list', items: a.map((x) => ex(reparse(x))) }; }
                    if (m === 'format') return format(a);
                    return no('macro ' + m + '!');
                }
                case 'call_expression': {
                    let fun = f(n, 'function'), generic = null;
                    if (fun.type === 'generic_function') { generic = fun; fun = f(fun, 'function'); }
                    if (fun.type === 'field_expression') return method(n, expect);
                    const p = path(fun).replace(/::<.*>/, ''), a = argsOf(n);
                    if (fun.type === 'identifier') {
                        const name = txt(fun);
                        if (known.has(name)) {
                            if (name === 'fa_returned' && mineHelpers.has(name)) return ex(a[0]);
                            const args = a.map((x) => { const y = ex(x); return y.k === 'iterator' && y.view === 'keys' ? op('dict.keys', y.of) : y; }), o = HELPER_OP[name];
                            if (o) return o === 'conv.str' ? op(o, args[0]) : op(o, ...args);
                            return ucall(pyName(name), ...args);
                        }
                        return no('unknown function ' + name);
                    }
                    if (p === 'String::new') return lit('str', '');
                    if (p === 'String::from') return ex(a[0]);
                    if (p === 'HashSet::new') return { k: 'call', fn: 'set', args: [] };
                    if (p === 'Vec::new' || p === 'Vec::with_capacity') return { k: 'list', items: [] };
                    if (p === 'HashMap::new' || p === 'BTreeMap::new' || p === 'FaDict::new') return { k: 'dict', items: [] };
                    if (p === 'HashMap::from' || p === 'BTreeMap::from' || p === 'FaDict::from') { if (a[0].type !== 'array_expression') no('map from'); return { k: 'dict', items: kids(a[0]).map((t) => kids(t).map((x) => ex(x))) }; }
                    if (p === 'std::cmp::min' || p === 'cmp::min' || p === 'f64::min') return op('num.min', ex(a[0]), ex(a[1]));
                    if (p === 'std::cmp::max' || p === 'cmp::max' || p === 'f64::max') return op('num.max', ex(a[0]), ex(a[1]));
                    if (p === 'std::fs::read_to_string' || p === 'fs::read_to_string') no('file access result');
                    if (p === 'std::io::read_to_string' || p === 'io::read_to_string') no('read_to_string result');
                    return no('call of ' + p);
                }
                case 'try_expression': return no('the ? operator');
                case 'if_expression': {
                    const alt = f(n, 'alternative'); if (!alt) no('if without else as a value');
                    const single = (b) => { const k = kids(b); if (k.length !== 1 || /statement|declaration/.test(k[0].type)) no('block with statements as a value'); return ex(k[0], expect); };
                    const e = kids(alt)[0];
                    return { k: 'cond', c: ex(f(n, 'condition')), a: single(f(n, 'consequence')), b: e.type === 'if_expression' ? ex(e, expect) : single(e) };
                }
                case 'method_call_expression': return method(n, expect);
                default: return no(n.type);
            }
        }
        const value = (n, expect) => {
            // unwrap()/expect() after a recognised call ends the chain
            const x = ex(n, expect);
            // keys() of the ordered dictionary written above is a list of its own, in Python's order
            if (x.k === 'iterator' && x.view === 'keys' && ordered) return op('dict.keys', x.of);
            if (['pushstr', 'swap', 'iterator', 'entry'].indexOf(x.k) >= 0 || x.byType || x.mutref) no('this value cannot be stored');
            return x;
        };

        // ---- statements ----
        const LOOP = ['for_expression', 'while_expression', 'loop_expression'];
        const target = (n) => {
            if (n.type === 'identifier') return nm(S.name(txt(n)));
            if (n.type === 'index_expression') { const [o, i] = kids(n); if (i.type === 'range_expression') no('assigning a slice'); return { k: 'index', o: ex(o), i: ex(i) }; }
            if (n.type === 'unary_expression' && n.children[0].type === '*') { const x = ex(kids(n)[0]); if (x.mutref) { delete x.mutref; return x; } if (x.k === 'entry') return x; return no('assignment through a reference'); }
            return no('assignment target');
        };
        function assignment(left, o, right) {
            const t = target(left), v = value(right);
            if (t.k === 'entry') {
                const cur = op('dict.get_default', IR.clone(t.o), IR.clone(t.i), t.def);
                return [asg({ k: 'index', o: t.o, i: t.i }, o ? bin(o, cur, v) : v)];
            }
            if (!o) return [asg(t, v)];
            if (o === '/' || o === '%') return [asg(t, Object.assign(bin(o === '/' ? '//' : '%', IR.clone(t), v), { trunc: true }))];
            return [{ k: 'aug', to: t, op: o, val: v }];
        }
        let tmp = 0;
        function effect(x) { // an expression used as a statement
            if (x.k === 'pushstr') return [asg(x.to, bin('+', nm(x.to.v), x.val))];
            if (x.k === 'swap') {
                const a = '__s' + (++tmp), b = '__s' + (++tmp), at = (i) => ({ k: 'index', o: IR.clone(x.o), i: IR.clone(i) });
                return [asg(nm(a), at(x.a)), asg(nm(b), at(x.b)), asg(at(x.a), nm(b)), asg(at(x.b), nm(a))];
            }
            if (x.k !== 'call') no('expression without effect');
            return [{ k: 'expr', e: x }];
        }
        function forLoop(n) {
            const pat = f(n, 'pattern'), label = n.namedChildren.find((c) => c.type === 'label'); if (label) no('labelled loop');
            let it = f(n, 'value'), rev = false, step = null;
            if (it.type === 'reference_expression' && it.namedChildren.some((c) => c.type === 'mutable_specifier')) no('looping over mutable references');
            S.push();
            try {
                // range, possibly reversed or stepped
                let probe = it;
                while (probe.type === 'call_expression' && f(probe, 'function').type === 'field_expression' && /^(rev|step_by)$/.test(txt(f(f(probe, 'function'), 'field')))) {
                    if (txt(f(f(probe, 'function'), 'field')) === 'rev') rev = !rev; else { if (rev) no('step_by before rev'); step = ex(argsOf(probe)[0]); if (step.k !== 'lit') no('step must be a literal'); }
                    probe = f(f(probe, 'function'), 'value');
                }
                while (probe.type === 'parenthesized_expression') probe = kids(probe)[0];
                const r = range(txt(probe));
                if (r) {
                    if (!r.a || !r.b) no('open range');
                    let from = ex(r.a), to = ex(r.b);
                    if (r.incl) to = bin('+', to, lit('int', 1));
                    if (rev) { const a = from; from = bin('-', to, lit('int', 1)); to = bin('-', a, lit('int', 1)); step = { k: 'un', op: '-', e: step || lit('int', 1) }; }
                    const simplify = (e) => (e.k === 'bin' && e.r.k === 'lit' && e.r.v === '1' && e.l.k === 'bin' && e.l.r.k === 'lit' && e.l.r.v === '1' && ((e.op === '-' && e.l.op === '+') || (e.op === '+' && e.l.op === '-')) ? e.l.l : e);
                    const v = pat.type === '_' || txt(pat) === '_' ? '_' : S.declare(txt(pat));
                    const o = { k: 'forrange', var: v, from: simplify(from), to: simplify(to), body: block(f(n, 'body')) };
                    if (step && !(step.k === 'lit' && step.v === '1')) o.step = step;
                    return [o];
                }
                if (rev || step) no('reversed or stepped iterator');
                let seq;
                const c = it.type === 'call_expression' ? chain(it) : null;
                if (c && c.steps.some((s) => s.name === 'enumerate')) {
                    if (pat.type !== 'tuple_pattern' || kids(pat).length !== 2 || c.steps.map((s) => s.name).join(',') !== 'iter,enumerate') no('enumerate form');
                    const seqx = ex(c.base), [pi, pv] = kids(pat);
                    const i = S.declare(txt(pi)), v = S.declare(txt(pv).replace(/^&/, ''));
                    return [{ k: 'forrange', var: i, from: lit('int', 0), to: op('coll.len', seqx), body: [asg(nm(v), { k: 'index', o: IR.clone(seqx), i: nm(i) })].concat(block(f(n, 'body'))) }];
                }
                seq = ex(it);
                if (seq.k === 'iterator') { if (seq.view === 'keys') seq = seq.of; else seq = seq.of; }
                let name = pat;
                if (name.type === 'mut_pattern') name = kids(name).pop();
                if (name.type === 'reference_pattern') name = kids(name)[0];
                if (name.type !== 'identifier' && txt(name) !== '_') no('loop pattern');
                const v = txt(name) === '_' ? '_' : S.declare(txt(name));
                return [{ k: 'foreach', var: v, iter: seq, body: block(f(n, 'body')) }];
            } finally { S.pop(); }
        }
        function matchStmt(n, tail) {
            const subject = value(f(n, 'value')), out = [];
            let s = subject;
            if (subject.k !== 'name') { const t = '__m' + (++tmp); out.push(asg(nm(t), subject)); s = nm(t); }
            const arms = kids(f(n, 'body')).map((arm) => {
                const mp = f(arm, 'pattern'); if (f(mp, 'condition')) no('match guard');
                const p = kids(mp)[0];
                let test = null;
                const one = (q) => {
                    if (!q || txt(q) === '_') return null;
                    if (/literal$/.test(q.type)) return cmp('==', IR.clone(s), ex(q));
                    if (q.type === 'negative_literal') return cmp('==', IR.clone(s), lit('int', txt(q)));
                    if (q.type === 'range_pattern') { const ends = kids(q); if (ends.length !== 2 || !/\.\.=/.test(txt(q))) no('range pattern'); return { k: 'logic', op: 'and', l: cmp('>=', IR.clone(s), ex(ends[0])), r: cmp('<=', IR.clone(s), ex(ends[1])) }; }
                    if (q.type === 'or_pattern') return kids(q).map(one).reduce((a, b) => ({ k: 'logic', op: 'or', l: a, r: b }));
                    return no('match pattern ' + q.type);
                };
                test = txt(mp) === '_' ? null : one(p);
                const v = f(arm, 'value');
                S.push(); let body;
                try { body = v.type === 'block' ? block(v, tail) : stmtOf(v, tail, true); } finally { S.pop(); }
                return { test, body };
            });
            let chainIf = null;
            for (let i = arms.length - 1; i >= 0; i--) {
                const a = arms[i];
                if (!a.test) chainIf = a.body;
                else { const o = { k: 'if', cond: a.test, then: a.body }; if (chainIf) o.else = chainIf; chainIf = [o]; }
            }
            return out.concat(chainIf || []);
        }
        function ifStmt(n, tail) {
            const c = f(n, 'condition'); if (c.type === 'let_condition' || c.type === 'let_chain') no('if let');
            const o = { k: 'if', cond: value(c) };
            S.push(); try { o.then = block(f(n, 'consequence'), tail); } finally { S.pop(); }
            const alt = f(n, 'alternative');
            if (alt) { const e = kids(alt)[0]; S.push(); try { o.else = e.type === 'if_expression' ? ifStmt(e, tail) : block(e, tail); } finally { S.pop(); } }
            return [o];
        }
        function letStmt(n) {
            const pat = f(n, 'pattern'), val = f(n, 'value'), tn = f(n, 'type');
            if (val && val.type === 'reference_expression' && val.namedChildren.some((c) => c.type === 'mutable_specifier')) no('a mutable borrow bound to a name');
            if (pat.type === 'tuple_pattern') {
                if (!val || val.type !== 'tuple_expression') no('destructuring');
                const vals = kids(val).map((x) => value(x)), names = kids(pat).map((x) => txt(x));
                const temps = vals.map(() => '__t' + (++tmp));
                return temps.map((t, i) => asg(nm(t), vals[i])).concat(names.map((x, i) => asg(nm(S.declare(x.replace(/^mut\s+/, ''))), nm(temps[i]))));
            }
            const idn = pat.type === 'mut_pattern' ? kids(pat).pop() : pat;
            if (idn.type !== 'identifier') no('pattern ' + pat.type);
            const t = tn ? tyOf(tn) : null;
            if (!val) { const name = S.declare(txt(idn)); return [{ k: 'declare', name, ty: t || T.unknown }]; }
            const loop = collect(val, idn, t); if (loop) return loop;
            const v = value(val, t), name = S.declare(txt(idn)), o = asg(nm(name), v);
            if (t && t.t !== 'unknown' && !(t.a && t.a.some((x) => x.t === 'unknown'))) o.ty = t;
            return [o];
        }
        function collect(val, idn, t) {
            if (val.type !== 'call_expression') return null;
            const c = chain(val), names = c.steps.map((s) => s.name);
            if (names.length < 3 || !/^(iter|into_iter)$/.test(names[0]) || names[names.length - 1] !== 'collect' || !names.slice(1, -1).every((x) => /^(map|filter|cloned|copied)$/.test(x))) return null;
            const stages = c.steps.slice(1, -1).filter((s) => s.name === 'map' || s.name === 'filter');
            if (!stages.length) return null;
            const seq = ex(c.base), item = '__v' + (++tmp);
            let cur = nm(item); const guards = [];
            for (const s of stages) {
                const cl = closure(s.args[0]); if (!cl || !/^\*{0,2}\w+$/.test(cl.p)) return null;
                S.push();
                try {
                    const param = S.declare(cl.p.replace(/^\**/, ''));
                    const body = value(cl.body);
                    const sub = (e) => { if (!e || typeof e !== 'object') return e; if (e.k === 'name' && e.v === param) return IR.clone(cur); if (Array.isArray(e)) return e.map(sub); Object.keys(e).forEach((k) => { if (e[k] && typeof e[k] === 'object') e[k] = sub(e[k]); }); return e; };
                    if (s.name === 'map') cur = sub(body); else guards.push(sub(body));
                } finally { S.pop(); }
            }
            const name = S.declare(txt(idn));
            const first = asg(nm(name), { k: 'list', items: [] }); if (t && t.t === 'list') first.ty = t;
            let body = [{ k: 'expr', e: op('list.append', nm(name), cur) }];
            for (let i = guards.length - 1; i >= 0; i--) body = [{ k: 'if', cond: guards[i], then: body }];
            return [first, { k: 'foreach', var: item, iter: seq, body }];
        }
        function stmtOf(n, tail, inArm) {
            if (n.type === 'let_declaration') return letStmt(n);
            if (n.type === 'expression_statement') return stmtOf(kids(n)[0], tail && !/;\s*$/.test(txt(n)));
            switch (n.type) {
                case 'empty_statement': return [];
                case 'use_declaration': return [];
                case 'if_expression': return ifStmt(n, tail);
                case 'match_expression': return matchStmt(n, tail);
                case 'while_expression': {
                    if (n.namedChildren.some((c) => c.type === 'label')) no('labelled loop');
                    const c = f(n, 'condition'); if (c.type === 'let_condition') no('while let');
                    const cond = value(c); S.push(); try { return [{ k: 'while', cond, body: block(f(n, 'body')) }]; } finally { S.pop(); }
                }
                case 'loop_expression': { if (n.namedChildren.some((c) => c.type === 'label')) no('labelled loop'); S.push(); try { return [{ k: 'while', cond: lit('bool', 'true'), body: block(f(n, 'body')) }]; } finally { S.pop(); } }
                case 'for_expression': return forLoop(n);
                case 'block': { S.push(); try { return block(n, tail); } finally { S.pop(); } }
                case 'return_expression': { const e = kids(n)[0]; return [e ? { k: 'ret', val: value(e, retTy) } : { k: 'ret' }]; }
                case 'break_expression': if (kids(n).length) no('break with a value or label'); return [{ k: 'brk' }];
                case 'continue_expression': if (kids(n).length) no('labelled continue'); return [{ k: 'cont' }];
                case 'assignment_expression': return assignment(f(n, 'left'), null, f(n, 'right'));
                case 'compound_assignment_expr': return assignment(f(n, 'left'), txt(f(n, 'operator')).slice(0, -1), f(n, 'right'));
                case 'macro_invocation': {
                    const m = txt(f(n, 'macro')), a = macroArgs(n);
                    if (m === 'print') return [{ k: 'expr', e: op('io.write', format(a)) }];
                    if (m === 'println') return [{ k: 'expr', e: op('io.print_line', format(a)) }];
                    if (m === 'panic') return [{ k: 'raise', val: a.length ? format(a) : undefined }];
                    return no('macro ' + m + '!');
                }
            }
            if (tail && retTy && retTy.t !== 'void') return [{ k: 'ret', val: value(n, retTy) }];
            if (inArm && n.type === 'unit_expression') return [];
            return effect(ex(n));
        }
        let retTy = T.void, mineHelpers = new Set(), ordered = false;
        // `let mut s = String::new(); io::stdin().read_line(&mut s)...;` reads one line, newline included
        const readLine = (n) => { const m = /^(?:std::)?(?:io::)?stdin\(\)(?:\.lock\(\))?\.read_line\(&mut(\w+)\)(?:\.unwrap\(\)|\.expect\("[^"]*"\))?;?$/.exec(txt(n).replace(/\s+(?=(?:[^"]*"[^"]*")*[^"]*$)/g, '').replace(/&mut\s*/, '&mut')); return m && m[1]; };
        function block(bn, tail) {
            const out = []; let pending = [], last = null, lastEnd = -1;
            const list = bn.namedChildren.filter((c) => c.type !== 'attribute_item' && c.type !== 'label');
            const lastCode = list.filter((c) => !isC(c)).pop();
            for (const c of list) {
                if (isC(c)) {
                    const t = txt(c).replace(/^\/\/[\/!]?\s?/, '').replace(/^\/\*\s?|\s?\*\/$/g, '').replace(/\s+$/, '');
                    if (last && c.startPosition.row === lastEnd) { last.c = last.c || {}; last.c.a = t; } else pending.push(t);
                    continue;
                }
                let ss;
                try {
                    const rl = readLine(c);
                    if (rl) ss = [asg(nm(S.name(rl)), op('str.concat', nm(S.name(rl)), op('str.concat', op('io.read_line'), lit('str', '\n'))))];
                    else ss = stmtOf(c, tail && c === lastCode);
                } catch (err) {
                    if (!(err instanceof Unsupported)) throw err;
                    diags.push({ level: 'warn', msg: 'kept as native: ' + err.message, pos: [c.startPosition.row + 1, c.startPosition.column, c.endPosition.row + 1, c.endPosition.column] });
                    ss = [{ k: 'native', lang: 'rust', src: txt(c), why: err.message }];
                }
                if (!ss.length) continue;
                ss.forEach((s) => { s.pos = [c.startPosition.row + 1, c.startPosition.column, c.endPosition.row + 1, c.endPosition.column]; srcOf.set(s, txt(c)); });
                if (pending.length) { ss[0].c = Object.assign(ss[0].c || {}, { b: pending }); pending = []; }
                out.push(...ss); last = ss[ss.length - 1]; lastEnd = c.endPosition.row;
            }
            pending.forEach((s) => out.push({ k: 'comment', s }));
            return out;
        }

        // ---- items ----
        const items = tree.namedChildren;
        const mine = new Set(); mineHelpers = new Set();
        items.forEach((c) => { if (c.type === 'function_item') { const name = txt(f(c, 'name')); known.add(name); if (HELPER_NORM[name] && HELPER_NORM[name] === norm(txt(c))) mine.add(c.startIndex); mineHelpers.add(name); } });
        // a helper name only maps to its operation when its body is the one this backend writes
        const userHelpers = new Set(items.filter((c) => c.type === 'function_item' && HELPER_OP[txt(f(c, 'name'))] && !mine.has(c.startIndex)).map((c) => txt(f(c, 'name'))));
        const saved = {}; userHelpers.forEach((h) => { saved[h] = HELPER_OP[h]; delete HELPER_OP[h]; });
        let pending = [];
        const own = norm(ORDERED.replace(/#\[[^\]]*\]/g, ''));
        ordered = items.some((c) => c.type === 'struct_item' && own.indexOf(norm(txt(c))) >= 0);
        try {
            for (const c of items) {
                if (/^(struct_item|impl_item)$/.test(c.type) && own.indexOf(norm(txt(c))) >= 0) { pending = []; continue; }
                if (isC(c)) { pending.push(txt(c).replace(/^\/\/[\/!]?\s?/, '').replace(/^\/\*\s?|\s?\*\/$/g, '').replace(/\s+$/, '')); continue; }
                if (c.type === 'use_declaration' || c.type === 'attribute_item' || c.type === 'inner_attribute_item') continue;
                if (mine.has(c.startIndex)) { pending = []; continue; }
                let o;
                try {
                    if (c.type === 'function_item') {
                        S.reset();
                        if (c.namedChildren.some((x) => x.type === 'type_parameters' || x.type === 'where_clause' || x.type === 'function_modifiers')) no('generic, unsafe or async function');
                        const params = kids(f(c, 'parameters')).map((p) => {
                            if (p.type !== 'parameter') no('parameter form');
                            const tn = f(p, 'type'), ts = txt(tn).replace(/\s+/g, '');
                            if (/^&(?:'\w+)?mut(?!Vec<|\[|HashMap<|HashSet<|BTreeMap<|FaDict<)/.test(ts.replace('&mut', '&mut'))) no('a mutable reference to a plain value');
                            if (/^\[.*;/.test(ts)) no('an array passed by value');
                            const pat = f(p, 'pattern'); const idn = pat.type === 'mut_pattern' ? kids(pat).pop() : pat;
                            if (idn.type !== 'identifier') no('parameter pattern');
                            return { name: S.declare(txt(idn)), ty: tyOf(tn) };
                        });
                        const rt = f(c, 'return_type'); retTy = rt ? tyOf(rt) : T.void;
                        o = { k: 'func', name: pyName(txt(f(c, 'name'))), params, ret: retTy, body: block(f(c, 'body'), true) };
                    } else if (c.type === 'const_item' || (c.type === 'static_item' && !c.namedChildren.some((x) => x.type === 'mutable_specifier'))) {
                        S.reset(); o = asg(nm(pyName(txt(f(c, 'name')))), value(f(c, 'value')));
                    } else no(c.type.replace(/_/g, ' '));
                } catch (err) {
                    if (!(err instanceof Unsupported)) throw err;
                    diags.push({ level: 'warn', msg: 'kept as native: ' + err.message, pos: [c.startPosition.row + 1, c.startPosition.column, c.endPosition.row + 1, c.endPosition.column] });
                    o = { k: 'native', lang: 'rust', src: txt(c), why: err.message };
                }
                srcOf.set(o, txt(c));
                if (pending.length) { o.c = { b: pending }; pending = []; }
                ir.body.push(o);
            }
        } finally { Object.assign(HELPER_OP, saved); }
        if (IR.funcs(ir).some((x) => x.name === 'main')) ir.entry = 'main';
        const natives = finish(ir, 'rust', srcOf, diags);
        return { ir, natives, syntax, diags };
    }

    return { parse, emit, HELPERS, shared: { walksDicts, sortedKeys, movable, typeOf, placeRoot, usage, alwaysReturns, escapes, layout, finish, scopes, pyName, namesIn, Unsupported, no, lit, nm, op, ucall, bin, cmp, asg, norm, CONTAINER, COPY } };
});
