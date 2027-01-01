// TypeScript in and out of the core IR, on top of the JavaScript frontend and backend.
// Differs from upstream: emit takes loop variables changed in or read after their loop, and prints floats as Python does.
//   parse(source, jsParser: source => tree-sitter-javascript rootNode) -> { ir, natives, syntax, diags }
//       Type syntax is blanked out token by token (positions are kept), the declared types go onto the IR, the rest is read as JavaScript.
//       `number` is not put on the IR: it does not say int or float, inference decides. Constructs whose Python meaning would differ count as natives.
//   Differs from the JavaScript backend in emit: typed helpers, ! where strict mode cannot know a value is there, fs reached without assuming CommonJS.
//   emit(preparedIr) -> { code, diags:[{level:'error', msg}] }   a module that passes tsc --strict; an error diag means the code must not be used
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ir_ops_core.js'), require('./ir_prep_core.js'), require('./ir_in_brace_core.js'), require('./ir_out_js_core.js'));
    else root.SpeIrTs = factory(root.FaIr, root.FaIrOps, root.FaIrPrep, root.FaIrInBrace, root.FaIrOutJs);
})(typeof self !== 'undefined' ? self : this, function (IR, OPS, Prep, InBrace, OutJs) {
    'use strict';

    // ---------- tokens ----------
    const PUNCT = ['===', '!==', '**=', '<<=', '&&=', '||=', '??=', '...', '=>', '==', '!=', '<=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '**'];
    const EXPR_KW = /^(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
    function tokenize(src) {
        const out = []; let i = 0, nl = false; const n = src.length;
        const push = (t, s, e) => { out.push({ t, v: src.slice(s, e), s, e, nl }); nl = false; };
        const regexOk = () => { const p = out[out.length - 1]; if (!p) return true; if (p.t === 'punct') return !/^[)\]}]$/.test(p.v); return p.t === 'id' && EXPR_KW.test(p.v); };
        function template() { // from a backtick or from the } that closes a ${
            let s = i++;
            while (i < n) {
                if (src[i] === '\\') i += 2;
                else if (src[i] === '`') { i++; push('tpl', s, i); return; }
                else if (src[i] === '$' && src[i + 1] === '{') { push('tpl', s, i); push('punct', i + 1, i + 2); i += 2; code(true); if (i >= n) return; push('punct', i, i + 1); s = ++i; }
                else i++;
            }
            throw new Error('unterminated template');
        }
        function code(inTpl) {
            let depth = 0;
            while (i < n) {
                const c = src[i];
                if (c === '\n') { nl = true; i++; continue; }
                if (/\s/.test(c)) { i++; continue; }
                if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
                if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) throw new Error('unterminated comment'); if (src.slice(i, e).indexOf('\n') >= 0) nl = true; i = e + 2; continue; }
                if (c === '"' || c === "'") { const s = i++; while (i < n && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1; if (src[i] !== c) throw new Error('unterminated string'); push('str', s, ++i); continue; }
                if (c === '`') { template(); continue; }
                if (c === '/' && regexOk()) { const s = i++; let cls = false; while (i < n && (cls || src[i] !== '/') && src[i] !== '\n') { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++; } i++; while (i < n && /[a-z]/.test(src[i])) i++; push('regex', s, i); continue; }
                const id = /^[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/.exec(src.substr(i, 200)); if (id) { push('id', i, i += id[0].length); continue; }
                const num = /^(\d[\w.]*|\.\d[\w]*)/.exec(src.substr(i, 100)); if (num) { push('num', i, i += num[0].length); continue; }
                if (c === '{') depth++; if (c === '}') { if (inTpl && !depth) return; depth--; }
                const p = PUNCT.find((x) => src.startsWith(x, i)) || c; push('punct', i, i += p.length);
            }
        }
        code(false); return out;
    }

    // ---------- type syntax ----------
    function strip(src) {
        const tk = tokenize(src), N = tk.length, gone = new Array(N).fill(false), match = {}, st = [];
        tk.forEach((t, i) => { if (t.t !== 'punct') return; if (/^[([{]$/.test(t.v)) st.push(i); else if (/^[)\]}]$/.test(t.v)) { const o = st.pop(); if (o === undefined || '([{'.indexOf(tk[o].v) !== ')]}'.indexOf(t.v)) throw new Error('unbalanced brackets'); match[o] = i; match[i] = o; } });
        if (st.length) throw new Error('unbalanced brackets');
        const v = (i) => (i >= 0 && i < N ? tk[i].v : ''), isId = (i) => i >= 0 && i < N && tk[i].t === 'id';
        const kill = (a, b) => { for (let i = a; i < b; i++) gone[i] = true; };
        const funcs = [{ name: '', open: -1, close: N, params: {}, ret: null, locals: {}, decls: [] }], bad = [];

        function typeArgs(i) { // at '<' -> index after '>', or -1
            i++; for (;;) { i = pType(i); if (i < 0) return -1; if (v(i) === ',') { i++; continue; } if (v(i) === '=' || v(i) === 'extends') { i++; continue; } return v(i) === '>' ? i + 1 : -1; }
        }
        function pType(i) { // -> index after the type, or -1
            if (v(i) === '|' || v(i) === '&') i++;
            for (;;) {
                while (/^(readonly|keyof|typeof|unique|asserts|infer)$/.test(v(i)) && isId(i + 1) | v(i + 1) === '(') i++;
                if (i >= N) return -1;
                const t = tk[i];
                if (t.t === 'id') { i++; while (v(i) === '.' && isId(i + 1)) i += 2; if (v(i) === '<') { i = typeArgs(i); if (i < 0) return -1; } }
                else if (t.t === 'str' || t.t === 'num' || t.t === 'tpl') i++;
                else if (t.v === '-' && tk[i + 1] && tk[i + 1].t === 'num') i += 2;
                else if (t.v === '{' || t.v === '[') i = match[i] + 1;
                else if (t.v === '(') { i = match[i] + 1; if (v(i) === '=>') return pType(i + 1); }
                else if (t.v === '<') { i = typeArgs(i); if (i < 0 || v(i) !== '(') return -1; i = match[i] + 1; return v(i) === '=>' ? pType(i + 1) : -1; }
                else return -1;
                while (v(i) === '[' && !tk[i].nl) i = match[i] + 1;
                if (v(i) === 'is' && !tk[i].nl) { i++; continue; }
                if (v(i) === '|' || v(i) === '&') { i++; continue; }
                return i;
            }
        }
        function tyOf(a, b) { // tokens [a,b) -> IR type; unknown for whatever is not determined (number included)
            let i = a;
            const one = () => {
                if (v(i) === 'readonly') i++;
                let t = IR.T.unknown; const w = v(i++);
                if (w === 'string') t = IR.T.str; else if (w === 'boolean') t = IR.T.bool; else if (w === 'void') t = IR.T.void;
                else if ((w === 'Array' || w === 'Set' || w === 'Map') && v(i) === '<') { i++; const args = [one()]; while (v(i) === ',') { i++; args.push(one()); } i++; t = w === 'Array' ? IR.list(args[0]) : w === 'Set' ? IR.set(args[0]) : IR.dict(args[0], args[1]); }
                else if (w === '(') { t = one(); i++; }
                while (v(i) === '[' && v(i + 1) === ']') { i += 2; t = IR.list(t); }
                return t;
            };
            const t = one(); return i === b && !Prep.hasUnknown(t) ? t : null;
        }
        function annot(i, put) { // at ':' -> blank it and the type, give the type to put
            const e = pType(i + 1); if (e < 0) { bad.push('a type that cannot be read: ' + v(i + 1)); return i + 1; }
            if (put) { const ty = tyOf(i + 1, e); if (ty) put(ty); } kill(i, e); return e;
        }
        function skipTo(i, stops) { while (i < N && stops.indexOf(v(i)) < 0) { if (match[i] !== undefined) { if (match[i] < i) return i; i = match[i]; } i++; } return i; }
        function params(open, into) {
            const close = match[open]; let i = open + 1;
            while (i < close) {
                if (v(i) === '...') i++;
                const nameAt = i; i = match[i] !== undefined ? match[i] + 1 : i + 1;
                if (v(i) === '?') { kill(i, i + 1); i++; }
                if (v(i) === ':') i = annot(i, into && ((ty) => { into[v(nameAt)] = ty; }));
                i = skipTo(i, [',']) + 1;
            }
        }
        const stmtStart = (i) => i === 0 || tk[i].nl || /^[;{}]$/.test(v(i - 1)) || v(i - 1) === 'export';
        function statementEnd(i) { // index after the statement that starts at i (declare / type alias)
            for (let j = i + 1; j < N; j++) {
                if (v(j) === ';') return j + 1;
                if (tk[j].nl && !/^([|&=,:<(\[{.]|=>)$/.test(v(j - 1)) && !/^[|&=.>)\]}]/.test(v(j))) return j;
                if (match[j] !== undefined) { if (match[j] < j) return j; j = match[j]; }
            }
            return N;
        }
        const ends = (i) => { // can the token end an expression
            const t = tk[i]; if (!t || gone[i]) return t ? ends(i - 1) : false;
            if (t.t === 'id') return !EXPR_KW.test(t.v);
            if (t.v === ')') { const o = match[i]; return !/^(if|while|for)$/.test(v(o - 1)); }
            return t.t !== 'punct' || t.v === ']' || t.v === '}' || (t.v === '!' && ends(i - 1));
        };
        const funcAt = (i) => { let best = funcs[0]; funcs.forEach((f) => { if (f.open < i && i < f.close && f.open >= best.open) best = f; }); return best; };

        for (let i = 0; i < N; i++) {
            if (gone[i]) continue;
            const w = v(i), t = tk[i];
            if (t.t === 'id' && v(i - 1) !== '.') {
                if (stmtStart(i) && w === 'declare' && isId(i + 1)) { let e = statementEnd(i); kill(i, e); continue; }
                if (stmtStart(i) && w === 'interface' && isId(i + 1)) { let j = i + 2; while (j < N && v(j) !== '{') j++; if (j < N) { kill(i, match[j] + 1); continue; } }
                if (stmtStart(i) && w === 'type' && isId(i + 1) && (v(i + 2) === '=' || v(i + 2) === '<')) { kill(i, statementEnd(i)); continue; }
                if (stmtStart(i) && w === 'import' && v(i + 1) === 'type') { kill(i, statementEnd(i)); continue; }
                if (w === 'import' || (w === 'export' && v(i + 1) === '*')) { i = statementEnd(i) - 1; continue; }
                if (w === 'export') {
                    if (v(i + 1) === '{' && v(match[i + 1] + 1) !== 'from') { let e = match[i + 1] + 1; if (v(e) === ';') e++; kill(i, e); }
                    else if (/^(function|const|let|var|interface|type|declare|async)$/.test(v(i + 1))) kill(i, i + 1);
                    continue;
                }
                if (/^(enum|namespace|abstract|class)$/.test(w) && isId(i + 1)) { bad.push(w + ' is not supported'); continue; }
                if (w === 'function') {
                    let j = i + 1; if (v(j) === '*') j++; const name = isId(j) ? v(j++) : '';
                    if (v(j) === '<') { const e = typeArgs(j); if (e > 0) { kill(j, e); j = e; } }
                    if (v(j) !== '(') continue;
                    const f = { name, open: -1, close: -1, params: {}, ret: null, locals: {}, decls: [] }; params(j, f.params); let k = match[j] + 1;
                    if (v(k) === ':') k = annot(k, (ty) => { f.ret = ty; });
                    if (v(k) === '{') { f.open = k; f.close = match[k]; funcs.push(f); } else kill(i, v(k) === ';' ? k + 1 : k);
                    continue;
                }
                if ((w === 'let' || w === 'const' || w === 'var') && (isId(i + 1) || v(i + 1) === '{' || v(i + 1) === '[')) {
                    let j = i + 1;
                    for (;;) {
                        const name = v(j), f = funcAt(i);
                        let block = f.open; for (let k = i - 1; k > f.open; k--) { if (match[k] !== undefined && match[k] < k) k = match[k]; else if (v(k) === '{' || v(k) === '(') { block = k; break; } }
                        if (v(block) === '(') block = v(match[block] + 1) === '{' ? match[block] + 1 : block;
                        f.decls.push({ name, block, end: block < 0 ? N : match[block] });
                        j = match[j] !== undefined ? match[j] + 1 : j + 1;
                        if (v(j) === '!') { kill(j, j + 1); j++; }
                        if (v(j) === ':') j = annot(j, (ty) => { f.locals[name] = ty; });
                        if (v(j) === 'of' || v(j) === 'in') break;
                        j = skipTo(j, [';', ',']); while (v(j) === ',' && !(isId(j + 1) && /^[:=!]$/.test(v(j + 2)))) j = skipTo(j + 1, [';', ',']);
                        if (v(j) !== ',') break; j++;
                    }
                    continue;
                }
                if (w === 'new' && isId(i + 1)) { let j = i + 2; while (v(j) === '.' && isId(j + 1)) j += 2; if (v(j) === '<') { const e = typeArgs(j); if (e > 0) kill(j, e); } continue; }
                if ((w === 'as' || w === 'satisfies') && !t.nl && i > 0 && ends(i - 1)) { const e = pType(i + 1); if (e > 0) { kill(i, e); continue; } }
                if (v(i + 1) === '<') { const e = typeArgs(i + 1); if (e > 0 && v(e) === '(') kill(i + 1, e); }
                continue;
            }
            if (w === '!' && t.t === 'punct' && !t.nl && i > 0 && ends(i - 1)) { kill(i, i + 1); continue; }
            if (w === '(' && t.t === 'punct' && v(i - 1) !== 'function' && v(i - 2) !== 'function') {
                const k = match[i] + 1;
                if (v(k) === '=>') params(i, null);
                else if (v(k) === ':') { const e = pType(k + 1); if (e > 0 && v(e) === '=>' && (v(i - 1) !== '?')) { params(i, null); kill(k, e); } }
            }
            if (w === '<' && t.t === 'punct' && (i === 0 || !ends(i - 1))) bad.push('a <Type> cast or generic arrow is not supported');
        }
        let code = '', at = 0;
        tk.forEach((t, i) => { if (!gone[i]) return; code += src.slice(at, t.s) + t.v.replace(/[^\n]/g, ' '); at = t.e; });
        return { code: code + src.slice(at), funcs, bad };
    }

    // ---------- TypeScript -> IR ----------
    const ZERO = (e) => e && e.k === 'lit' && e.t === 'int' && e.v === '0';
    const hasEffect = (e) => { let x = false; IR.walkExpr(e, (n) => { if (n.k === 'call' && (n.fn || n.op === 'list.pop' || n.op === 'io.read_line')) x = true; }); return x; };
    function parse(source, jsParser) {
        const diags = []; const empty = (msg) => ({ ir: IR.mod({ src: { lang: 'typescript' } }), natives: 0, syntax: false, diags: [{ level: 'error', msg }] });
        let s; try { s = strip(String(source)); } catch (e) { return empty(e.message); }
        if (s.bad.length) return empty(s.bad[0]);
        const tree = jsParser(s.code); if (typeof tree.hasError === 'function' ? tree.hasError() : tree.hasError) return empty('The source has syntax errors or type syntax this reader does not know.');
        const patterns = InBrace.buildPatterns('nodejs', jsParser);
        const r = InBrace.fromTree(jsParser(s.code), { lang: 'nodejs', source: s.code, patterns });
        const ir = r.ir; ir.src.lang = 'typescript'; let natives = r.coverage.natives;
        const differ = (msg, node) => { natives++; diags.push({ level: 'error', msg: msg + (node && node.pos ? ' (line ' + node.pos[0] + ')' : ''), pos: node && node.pos }); };
        const lines = String(source).split('\n');

        // declared types
        const byName = {}; s.funcs.forEach((f) => { byName[f.name] = f; });
        const annotate = (body, locals) => IR.walkStmts(body, (x) => {
            if (x.k === 'assign' && x.to.k === 'name' && locals[x.to.v] && !x.ty) x.ty = locals[x.to.v];
            if (x.k === 'declare' && locals[x.name]) x.ty = locals[x.name];
        });
        IR.funcs(ir).forEach((f) => {
            const d = byName[f.name]; if (!d) return;
            (f.params || []).forEach((p) => { if (d.params[p.name]) p.ty = d.params[p.name]; });
            if (d.ret) f.ret = d.ret; annotate(f.body, d.locals);
        });
        annotate(ir.body.filter((x) => x.k !== 'func'), s.funcs[0].locals);

        // scoping that Python does not have
        s.funcs.forEach((f) => f.decls.forEach((a, i) => f.decls.forEach((b, j) => { if (i < j && a.name === b.name && a.block !== b.block && b.block > a.block && b.block < a.end) differ('shadowed variable ' + a.name); })));
        const globals = new Set(s.funcs[0].decls.map((d) => d.name));
        IR.funcs(ir).forEach((f) => {
            const own = new Set(((byName[f.name] || {}).decls || []).map((d) => d.name).concat(f.params.map((p) => p.name)));
            IR.walkStmts(f.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name' && !own.has(x.to.v) && globals.has(x.to.v)) differ('a function changes the global ' + x.to.v, x); });
        });

        // JavaScript's % keeps the sign of the dividend, Python's does not
        const fix = (e, zeroTest) => {
            if (!e || typeof e !== 'object') return e;
            if (Array.isArray(e)) return e.map((x) => fix(x));
            const z = e.k === 'cmp' && (e.op === '==' || e.op === '!=');
            Object.keys(e).forEach((k) => { if (k !== 'ty' && k !== 'pos' && k !== 'c' && e[k] && typeof e[k] === 'object') e[k] = fix(e[k], z && ((k === 'l' && ZERO(e.r)) || (k === 'r' && ZERO(e.l)))); });
            if (e.k === 'bin' && e.op === '%' && !zeroTest && !(e.l.k === 'lit' && e.r.k === 'lit')) return trunc(e.l, e.r, e);
            return e;
        };
        const trunc = (a, b, node) => {
            if (hasEffect(a) || hasEffect(b)) differ('% of an expression with side effects', node);
            return { k: 'bin', op: '-', l: a, r: { k: 'bin', op: '*', l: b, r: { k: 'call', op: 'conv.int', args: [{ k: 'bin', op: '/', l: a, r: b, pos: node.pos }] } }, pos: node.pos };
        };
        IR.walkStmts(ir.body, (x) => {
            if (x.k === 'aug' && x.op === '%') { x.val = trunc(x.to, fix(x.val), x); x.k = 'assign'; delete x.op; return; }
            ['to', 'val', 'e', 'cond', 'iter', 'from', 'step'].forEach((k) => { if (x[k] && typeof x[k] === 'object') x[k] = fix(x[k]); });
            if (x.k === 'forrange') x.to = fix(x.to);
        });

        // meanings that differ in Python, found with the inferred types
        const typed = IR.clone(ir); const prepared = Prep.prepare(ir).ir;
        const pf = {}; IR.funcs(prepared).forEach((f) => { pf[f.name] = f; });
        IR.funcs(typed).forEach((f) => { f.params.forEach((p, i) => { p.ty = pf[f.name].params[i].ty; }); f.ret = pf[f.name].ret; });
        Prep.infer(typed);
        const coll = (t) => t && (t.t === 'list' || t.t === 'dict' || t.t === 'set');
        const src = (e) => (e.pos ? lines.slice(e.pos[0] - 1, e.pos[2]).join('\n') : '');
        const cond = (e) => { if (!e) return; if (e.k === 'logic') { cond(e.l); cond(e.r); } else if (e.k === 'not') cond(e.e); else if (coll(e.ty)) differ('an array or map used as a condition is always true in TypeScript', e); };
        IR.walkStmts(typed.body, (x) => {
            if (x.k === 'if' || x.k === 'while') cond(x.cond);
            if (x.k === 'foreach' && x.iter.ty && x.iter.ty.t === 'dict') differ('iterating a Map gives entries', x);
        });
        IR.funcs(ir).forEach((f) => f.params.forEach((p) => { if (!/^[A-Za-z_$][\w$]*$/.test(p.name)) differ('a parameter with a default, rest or pattern form: ' + p.name, f); }));
        IR.eachExpr(typed.body, (e) => {
            if (e.k === 'call' && e.fn) { const f = pf[e.fn]; if (f && f.params.length !== e.args.length) differ(e.fn + ' is called with ' + e.args.length + ' arguments, it has ' + f.params.length, e); }
            if (e.k === 'cmp' && e.op !== 'in' && (coll(e.l.ty) || coll(e.r.ty))) differ('arrays and maps compare by reference in TypeScript', e);
            if (e.k === 'not' || e.k === 'logic') cond(e);
            if (e.k === 'cond') cond(e.c);
            if (e.k === 'index' && e.i.k === 'un' && e.i.op === '-') differ('a negative index reads past the start in TypeScript', e);
            if (e.k !== 'call') return;
            if ((e.op === 'list.sort' || e.op === 'list.sorted') && /\.sort\(\s*\)/.test(src(e)) && !(e.args[0].ty && e.args[0].ty.a && e.args[0].ty.a[0].t === 'str')) differ('sort() without a comparator sorts numbers as text', e);
            if (e.op === 'str.join_num' && e.args[1].ty && e.args[1].ty.a && /^(bool|float)$/.test(e.args[1].ty.a[0].t)) differ('joining booleans or fractions prints differently', e);
            if (e.op === 'list.index_of') differ('indexOf gives -1 where Python raises', e);
            const a = e.args && e.args[0], t = a && a.ty && a.ty.t;
            if (e.op === 'io.print_line' || e.op === 'conv.str') {
                if ((t === 'float' && !e.same && src(e).indexOf('fa_float(') < 0) || coll(a.ty)) differ('a ' + t + ' is formatted differently in Python', e);
                if (t === 'bool' && src(e).indexOf('"True"') < 0) differ('a boolean prints as true/false in TypeScript', e);
            }
            if (e.op === 'int.floordiv' && e.args.some((q) => q.ty && q.ty.t === 'float')) differ('Math.floor of a non-integer division', e);
        });
        return { ir, natives, syntax: true, diags: diags.concat(r.diags) };
    }

    // ---------- IR -> TypeScript ----------
    const HELP = {
        fa_item: ['(o, k)', '(o: any, k: any): any'], fa_text: ['(v)', '(v: any): string'], fa_count: ['(o)', '(o: any): number'], fa_loads: ['(s)', '(s: string): any'], fa_dumps: ['(v)', '(v: any): string'],
        fa_readLine: 'const __fa_lines: string[] = require("fs").readFileSync(0, "utf8").split("\\n"); let __fa_li: number = 0;\nfunction fa_readLine(): string { if (__fa_li >= __fa_lines.length - (__fa_lines[__fa_lines.length - 1] === "" ? 1 : 0)) throw new Error("EOF when reading a line"); return __fa_lines[__fa_li++].replace(/\\r$/, ""); }',
        fa_parseInt: ['(s)', '(s: string): number'], fa_splitWs: ['(s)', '(s: string): string[]'], fa_splitInts: ['(s)', '(s: string): number[]'],
        fa_cmp: 'function fa_cmp(a: any, b: any): number { if (Array.isArray(a) && Array.isArray(b)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c: number = fa_cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; } return a < b ? -1 : a > b ? 1 : 0; }',
        fa_lmin: 'function fa_lmin<T>(a: Iterable<T>): T { const v: T[] = Array.from(a); if (!v.length) throw new Error("min() of an empty list"); return v.reduce((m, x) => (fa_cmp(x, m) < 0 ? x : m)); }',
        fa_lmax: 'function fa_lmax<T>(a: Iterable<T>): T { const v: T[] = Array.from(a); if (!v.length) throw new Error("max() of an empty list"); return v.reduce((m, x) => (fa_cmp(x, m) > 0 ? x : m)); }',
        fa_pop: 'function fa_pop<T>(a: T[]): T { if (a.length === 0) throw new Error("pop from empty list"); return a.pop() as T; }',
        fa_sremove: ['(s, x)', '<T>(s: Set<T>, x: T): void'],
        fa_dget: 'function fa_dget<K, V>(m: Map<K, V>, k: K): V { if (!m.has(k)) throw new Error("KeyError: " + k); return m.get(k) as V; }',
        fa_float: ['(x)', '(x: number): string'],
        fa_pystrip: ['(s)', '(s: string): string'], fa_pysplit: ['(s)', '(s: string): string[]'],
        fa_ix: ['(a, i)', '(a: { length: number }, i: number): number'], fa_at: 'function fa_at(a: string, i: number): string;\nfunction fa_at<T>(a: T[], i: number): T;\nfunction fa_at(a: any, i: number): any { return a[fa_ix(a, i)]; }',
        fa_set: ['(a, i, v)', '<T>(a: T[], i: number, v: T): void'], fa_ddel: ['(m, k)', '<K, V>(m: Map<K, V>, k: K): void'],
        fa_indexOf: 'function fa_indexOf(a: string, x: string): number;\nfunction fa_indexOf<T>(a: T[], x: T): number;\nfunction fa_indexOf(a: any, x: any): number { const i: number = a.indexOf(x); if (i < 0) throw new Error("ValueError: value is not in list"); return i; }', fa_gcd: ['(a, b)', '(a: number, b: number): number'], fa_fixed: ['(x, d)', '(x: number, d: number): string'], fa_roundEven: ['(x)', '(x: number): number'], fa_ulen: ['(s)', '(s: string): number'], fa_uat: ['(s, i)', '(s: string, i: number): string'], fa_uslice: ['(s, a, b)', '(s: string, a: number, b: number): string'], fa_ufind: ['(s, t)', '(s: string, t: string): number'], fa_uindex: ['(s, t)', '(s: string, t: string): number']
    };
    const DEPS = { fa_at: ['fa_ix'], fa_set: ['fa_ix'], fa_splitInts: ['fa_parseInt'], fa_lmin: ['fa_cmp'], fa_lmax: ['fa_cmp'] };
    const STRICT = /^(interface|implements|package|private|protected|let|static|yield|public)$/;
    const JSRES = new Set(['arguments', 'eval', 'class', 'new', 'delete', 'var', 'const', 'function', 'this', 'typeof', 'void', 'with', 'await', 'default', 'switch', 'case', 'export', 'import', 'null', 'undefined', 'in', 'of', 'do', 'try', 'catch', 'finally', 'throw', 'enum', 'super', 'Math', 'String', 'Number', 'Map', 'Set', 'Array', 'Object', 'JSON', 'console', 'require', 'module']);
    const safe = (n) => (JSRES.has(n) ? n + '_' : n);

    function emit(prepared) {
        const diags = []; const err = (msg, n) => diags.push({ level: 'error', msg: msg + (n && n.pos ? ' (line ' + n.pos[0] + ')' : ''), pos: n && n.pos });
        const ir = IR.clone(prepared);
        const ty = (t, where) => {
            if (!t) t = IR.T.unknown;
            switch (t.t) {
                case 'int': case 'float': return 'number'; case 'str': return 'string'; case 'bool': return 'boolean'; case 'void': return 'void'; case 'any': return 'any';
                case 'list': { const e = ty(t.a[0], where); return e + '[]'; }
                case 'dict': return 'Map<' + ty(t.a[0], where) + ', ' + ty(t.a[1], where) + '>';
                case 'set': return 'Set<' + ty(t.a[0], where) + '>';
                default: err('no type for ' + where); return 'any';
            }
        };
        // what the JavaScript backend would print differently from Python
        const coll = (t) => t && (t.t === 'list' || t.t === 'dict' || t.t === 'set' || t.t === 'tuple');
        IR.eachExpr(ir.body, (e) => {
            if (e.k === 'call' && (e.op === 'io.print_line' || e.op === 'conv.str')) { const t = e.args[0].ty; if (t && (coll(t) || (e.args[0].k === 'lit' && e.args[0].t === 'none'))) err('printing a ' + t.t + ' looks different from Python', e); }
        });
        IR.walkStmts(ir.body, (x) => {
            if (x.k !== 'forrange') return; let calls = false, sized = false;
            IR.walkExpr(x.to, (e) => { if (e.k === 'call' && (e.op === 'coll.len' || (e.fn && !e.pure))) sized = true; });
            IR.walkStmts(x.body, (y) => { ['to', 'val', 'e', 'cond', 'iter'].forEach((k) => { if (y[k] && typeof y[k] === 'object') IR.walkExpr(y[k], (e) => { if (e.k === 'call' && e.fn && !e.pure) calls = true; }); }); });
            if (calls && sized) err('the loop bound may change while the loop runs', x);
        });
        IR.mayBeInt(ir).forEach((n) => err('a float that may hold a whole-number int is printed: Python would print it without .0', n));
        const own = IR.keepLoopVars(ir).ir; ir.body = own.body;

        // module level: declare what is assigned there
        const top = ir.body.filter((x) => x.k !== 'func'), seen = new Set(), hoist = [];
        const locals = ir.locals || {};
        IR.walkStmts(top, (x, depth) => { if (x.k === 'declare') seen.add(x.name); if (x.k === 'assign' && x.to.k === 'name' && !seen.has(x.to.v)) { seen.add(x.to.v); if (!depth) { x.decl = true; x.ty = x.ty || locals[x.to.v] || x.val.ty; } else hoist.push({ k: 'declare', name: x.to.v, ty: locals[x.to.v] || x.val.ty }); } });
        ir.body = hoist.concat(ir.body);

        // names that carry their annotation through the JavaScript backend
        const typedName = (name, t) => safe(name) + ': ' + ty(t, name);
        const rets = [];
        IR.walkStmts(ir.body, (x) => {
            const names = [x.name, x.var, x.to && x.to.v].concat((x.params || []).map((p) => p.name));
            names.forEach((n) => { if (n && STRICT.test(n)) err(n + ' is a reserved word in TypeScript', x); });
            if (x.k === 'assign' && x.decl && x.to.k === 'name') x.to = Object.assign({}, x.to, { v: typedName(x.to.v, x.ty) });
            if (x.k === 'declare') x.name = typedName(x.name, x.ty);
            if (x.k === 'func') { rets.push([safe(x.name), ty(x.ret || IR.T.void, x.name + '()')]); x.params.forEach((p) => { p.name = typedName(p.name, p.ty); }); }
        });

        const get = OPS.get('dict.get_default').cells, ord = OPS.get('str.char_code').cells, oldGet = get.nodejs, oldOrd = ord.nodejs;
        get.nodejs = '(@0.has($1) ? @0.get($1)! : $2)'; ord.nodejs = '$0.codePointAt(0)!';
        let js; try { js = OutJs.emit(ir); } finally { get.nodejs = oldGet; ord.nodejs = oldOrd; }
        js.diags.forEach((d) => { if (d.level === 'error' || /比參考|位元運算|超過 JavaScript/.test(d.msg)) diags.push({ level: 'error', msg: d.msg, pos: d.pos }); });

        const head = OPS.helperSource('nodejs', js.helpers);
        let code = js.code.slice('"use strict";\n'.length);
        if (head.length) code = code.slice(head.join('\n').length + 2);
        rets.forEach(([name, t]) => {
            const re = new RegExp('^([ \\t]*function ' + name.replace(/\$/g, '\\$') + '\\(.*?)\\) \\{(?= //|$)', 'm');
            code = code.replace(re, (m, a) => a + '): ' + t + ' {');
        });
        const used = []; const add = (id) => { if (used.indexOf(id) >= 0) return; (DEPS[id] || []).forEach(add); used.push(id); }; js.helpers.forEach(add);
        const helpers = used.map((id) => {
            const h = HELP[id]; if (typeof h === 'string') return h;
            const plain = OPS.HELPERS.nodejs[id]; if (!h || !plain) { err('no TypeScript helper for ' + id); return plain || ''; }
            return plain.replace('function ' + id + h[0], 'function ' + id + h[1]);
        });
        // The file may be compiled to CommonJS (require) or to an ES module (no require): ask at run time.
        let all = (helpers.length ? helpers.join('\n') + '\n' : '') + '\n' + code.replace(/^\n+/, '');
        if (/\brequire\("fs"\)/.test(all)) all = 'declare const require: any; declare const process: any;\n' + all.replace(/\brequire\("fs"\)/g, '(typeof require === "function" ? require("fs") : process.getBuiltinModule("fs"))');
        if (/\bprocess\.stdout\./.test(all) && !/declare const process/.test(all)) all = 'declare const process: any;\n' + all;
        return { code: 'export {};\n' + all, diags };
    }

    return { parse, emit, stripTypes: strip };
});
