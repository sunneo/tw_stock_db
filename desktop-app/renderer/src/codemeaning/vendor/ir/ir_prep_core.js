// Ported verbatim from desktop-app (sunneo), renderer/src/ir/ir_prep_core.js @ 4dcf877bd. Do not edit here; re-copy from upstream.
// Differs here (keep when re-copying): Python functions see the module's variables (infer, scope); negative literal positions; the checked helpers are read back.
// Differs here (keep when re-copying): calls to the writers' own helpers (fa_lmin, fa_float, ...) in non-Python source are read as operations.
// Differs here (keep when re-copying): calls that pass different types to an unannotated parameter make it any, not the type of the first call.
// Differs here (keep when re-copying): an int variable that has a float added to it is a float (long += double truncates in Java and C++).
/* IR 共用的三道處理（語言中立，輸出給任何目標語言之前都要跑）：
 *   infer  型別推斷：標註優先、其次由字面值／操作回傳型別／賦值合流推出；推不出的標 unknown（靜態語言的輸出器遇到 unknown 會要求標註）
 *   lower  降低：把「依型別才有意義的運算子」換成標準操作（// % / ** 字串相加 in 等），真值判斷展開成明確的布林，字面負索引改成 len-k
 *          ——這一步讓每個有語意差異的地方都落在標準操作目錄裡，輸出器不必各自猜
 *   scope  宣告：第一次賦值標 decl（靜態語言需要宣告），在分支裡第一次賦值但分支外也用到的變數提升到函式開頭
 * 全部是純函式；prepare(ir) 回傳 {ir(新的樹), diags}，不改傳入的樹。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ir_ops_core.js')); else root.FaIrPrep = factory(root.FaIr, root.FaIrOps); })(typeof self !== 'undefined' ? self : this, function (IR, OPS) {
    'use strict';
    const T = IR.T;

    const retInferred = new WeakSet(); // 回傳型別是推出來的函式（不是來源標註的）：參數型別補上後要重算；不寫進 IR，免得影響 IR 相等比較
    // The names a Python function has of its own: parameters and what it assigns, except what it declares global (.declared).
    function localNames(f) {
        const own = new Set((f.params || []).map((p) => p.name)), declared = new Set();
        IR.walkStmts(f.body, (s) => { (s.globals || []).forEach((v) => declared.add(v)); if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'name') own.add(s.to.v); if (s.k === 'forrange' || s.k === 'foreach') own.add(s.var); });
        declared.forEach((v) => own.delete(v)); own.declared = declared; return own;
    }
    function infer(ir) {
        const funcs = {}; IR.funcs(ir).forEach((f) => { funcs[f.name] = f; });
        const ret = (f) => (f.ret && f.ret.t !== 'unknown' && !retInferred.has(f) ? f.ret : (f._ret || T.unknown)); // retInf＝回傳型別是推出來的（不是來源標註的）：參數型別補上後要重算
        function ex(e, env, fx) {
            if (!e) return T.unknown; let ty = T.unknown;
            switch (e.k) {
                case 'lit': ty = e.t === 'int' ? T.int : e.t === 'float' ? T.float : e.t === 'str' ? T.str : e.t === 'bool' ? T.bool : T.any; break;
                case 'name': ty = env[e.v] || T.unknown; break;
                case 'bin': {
                    const a = ex(e.l, env, fx), b = ex(e.r, env, fx);
                    if (e.op === '/') ty = T.float; else if (['&', '|', '^', '<<', '>>'].indexOf(e.op) >= 0) ty = T.int;
                    else if (e.op === '+' && a.t === 'str' && b.t === 'str') ty = T.str;
                    else if (e.op === '+' && a.t === 'list') ty = a;
                    else if (e.op === '*' && a.t === 'list') ty = a; else if (e.op === '*' && b.t === 'list') ty = b;
                    else if (e.op === '*' && (a.t === 'str' || b.t === 'str')) ty = T.str;
                    else if (e.op === '**') ty = a.t === 'int' && b.t === 'int' ? T.int : T.float;
                    else ty = IR.tyJoin(a, b); break;
                }
                case 'un': ty = ex(e.e, env, fx); break;
                case 'not': ex(e.e, env, fx); ty = T.bool; break;
                case 'cmp': ex(e.l, env, fx); ex(e.r, env, fx); ty = T.bool; break;
                case 'logic': { const a = ex(e.l, env, fx), b = ex(e.r, env, fx); ty = a.t === 'bool' && b.t === 'bool' ? T.bool : IR.tyJoin(a, b); break; }
                case 'index': { const o = ex(e.o, env, fx); ex(e.i, env, fx); ty = o.t === 'list' ? o.a[0] : o.t === 'str' ? T.str : o.t === 'dict' ? o.a[1] : o.t === 'any' ? T.any : T.unknown; break; }
                case 'list': { let el = T.unknown; (e.items || []).forEach((x, i) => { const t = ex(x, env, fx); el = i === 0 ? t : IR.tyJoin(el, t); }); ty = IR.list(el); break; }
                case 'dict': { let kt = T.unknown, vt = T.unknown; (e.items || []).forEach((p, i) => { const a = ex(p[0], env, fx), b = ex(p[1], env, fx); kt = i === 0 ? a : IR.tyJoin(kt, a); vt = i === 0 ? b : IR.tyJoin(vt, b); }); ty = IR.dict(kt, vt); break; }
                case 'cond': ex(e.c, env, fx); ty = IR.tyJoin(ex(e.a, env, fx), ex(e.b, env, fx)); break;
                case 'call': {
                    const at = (e.args || []).map((a) => ex(a, env, fx));
                    // x[i] read back from another language is written the same for a list, a dictionary and a string
                    if ((e.op === 'list.get' || e.op === 'dict.get') && at[0] && /^(list|dict|str)$/.test(at[0].t) && at.length === 2) e.op = at[0].t === 'dict' ? 'dict.get' : at[0].t === 'str' ? 'str.char_at' : 'list.get';
                    // indexOf of a text answers -1 when it is not there: that is find(), not index() (which our helper stands for)
                    if (e.op === 'list.index_of' && !e.strict && at[0] && at[0].t === 'str' && ir.src && /^(nodejs|javascript|typescript|ts|java)$/.test(ir.src.lang)) e.op = 'str.find';
                    // `del s[x]` of a set is its discard(); a float written as a whole number keeps its .0
                    if (e.op === 'dict.delete' && at[0] && at[0].t === 'set') e.op = 'set.discard';
                    if (e.op === 'conv.str' && e.same && at[0] && at[0].t === 'int') { e.args = [{ k: 'call', op: 'conv.float', args: e.args, ty: T.float }]; at[0] = T.float; }
                    if (e.op === 'io.print_line' && e.args.length === 1 && e.args[0].op === 'conv.str' && e.args[0].same && e.args[0].args[0].ty && e.args[0].args[0].ty.t === 'float') { e.args = [e.args[0].args[0]]; at[0] = T.float; }
                    // C#: a[i].ToString() is written like the character of a text; of a list or dictionary it is str() of the element
                    if (e.op === 'str.char_at' && at[0] && /^(list|dict)$/.test(at[0].t) && e.args.length === 2) { const get = { k: 'call', op: at[0].t === 'dict' ? 'dict.get' : 'list.get', args: e.args, pos: e.pos, ty: at[0].t === 'dict' ? at[0].a[1] : at[0].a[0] }; e.op = 'conv.str'; e.args = [get]; at.length = 0; at.push(get.ty); }
                    if (e.op) {
                        ty = OPS.retType(e.op, at);
                        // 就地加入元素：回頭補齊變數的元素型別
                        const r0 = e.args[0];
                        if (r0 && r0.k === 'name' && at[0].t === 'list' && at[0].a[0].t === 'unknown') {
                            if (e.op === 'list.append' && at[1]) env[r0.v] = IR.list(at[1]); else if (e.op === 'list.insert' && at[2]) env[r0.v] = IR.list(at[2]);
                        }
                        if (e.op === 'set.add' && r0 && r0.k === 'name' && at[0].t === 'set' && at[0].a[0].t === 'unknown' && at[1]) env[r0.v] = IR.set(at[1]);
                        if (e.op === 'dict.put' && r0 && r0.k === 'name' && at[0].t === 'dict' && (at[0].a[0].t === 'unknown' || at[0].a[1].t === 'unknown')) env[r0.v] = IR.dict(at[0].a[0].t === 'unknown' ? at[1] : at[0].a[0], at[0].a[1].t === 'unknown' ? at[2] : at[0].a[1]);
                    } else { const f = funcs[e.fn]; ty = f ? ret(f) : e.fn === 'set' && !at.length ? IR.set(T.unknown) : T.unknown; }
                    break;
                }
                case 'native': ty = e.ty || T.unknown; break;
            }
            e.ty = ty; return ty;
        }
        function block(body, env, fx) {
            (body || []).forEach((s) => {
                switch (s.k) {
                    case 'assign': {
                        const vt = ex(s.val, env, fx);
                        if (s.to.k === 'name') { const t = s.ty || vt; env[s.to.v] = env[s.to.v] ? (s.ty ? s.ty : IR.tyJoin(env[s.to.v], t)) : t; s.to.ty = env[s.to.v]; }
                        else if (s.to.k === 'index') { const o = ex(s.to.o, env, fx); ex(s.to.i, env, fx); if (s.to.o.k === 'name' && o.t === 'dict') env[s.to.o.v] = IR.dict(o.a[0].t === 'unknown' ? s.to.i.ty : o.a[0], o.a[1].t === 'unknown' ? vt : o.a[1]); s.to.ty = vt; }
                        break;
                    }
                    case 'aug': { ex(s.to, env, fx); const add = ex(s.val, env, fx); if (s.to.k === 'name' && env[s.to.v] && env[s.to.v].t === 'int' && (add.t === 'float' || s.op === '/')) env[s.to.v] = T.float; break; }
                    case 'if': ex(s.cond, env, fx); block(s.then, env, fx); block(s.else, env, fx); break;
                    case 'while': ex(s.cond, env, fx); block(s.body, env, fx); break;
                    case 'forrange': ex(s.from, env, fx); ex(s.to, env, fx); if (s.step) ex(s.step, env, fx); env[s.var] = T.int; block(s.body, env, fx); break;
                    case 'foreach': { const it = ex(s.iter, env, fx); env[s.var] = it.t === 'list' ? it.a[0] : it.t === 'str' ? T.str : it.t === 'dict' ? it.a[0] : it.t === 'any' ? T.any : T.unknown; block(s.body, env, fx); break; }
                    case 'ret': { const t = s.val ? ex(s.val, env, fx) : T.void; fx.rets.push(t); break; }
                    case 'expr': ex(s.e, env, fx); break;
                    case 'raise': if (s.val) ex(s.val, env, fx); break;
                }
            });
        }
        // Python source: a function sees the module's variables, and what it puts into a list or dictionary of the module types it
        const python = ir.src && ir.src.lang === 'python', shared = {}, top = ir.body.filter((s) => s.k !== 'func');
        for (let pass = 0; pass < 3; pass++) {
            if (python) block(top, shared, { rets: [] });
            IR.funcs(ir).forEach((f) => {
                const env = {}; (f.params || []).forEach((p) => { env[p.name] = p.ty || T.unknown; }); const fx = { rets: [] };
                const outer = python ? Object.keys(shared).filter((v) => !localNames(f).has(v)) : [];
                if (python) localNames(f).declared.forEach((v) => { if (outer.indexOf(v) < 0) outer.push(v); });
                outer.forEach((v) => { if (shared[v]) env[v] = shared[v]; });
                block(f.body, env, fx); f.locals = env;
                outer.forEach((v) => { if (env[v]) shared[v] = IR.tyJoin(shared[v], env[v]); delete env[v]; });
                if (!f.ret || f.ret.t === 'unknown' || retInferred.has(f)) { f._ret = fx.rets.length ? fx.rets.reduce((a, b) => IR.tyJoin(a, b)) : T.void; }
            });
        }
        // 模組層敘述（非函式）
        const menv = Object.assign({}, shared); const fx0 = { rets: [] }; block(top, menv, fx0); ir.locals = menv;
        IR.funcs(ir).forEach((f) => { if ((!f.ret || f.ret.t === 'unknown' || retInferred.has(f)) && f._ret) { f.ret = f._ret; retInferred.add(f); } delete f._ret; });
        return ir;
    }

    function lower(ir, diags, opts) {
        const d = (m, n) => diags.push({ level: 'warn', msg: m, pos: n && n.pos });
        const callOp = (op, args, node) => { const c = { k: 'call', op, args }; if (node && node.pos) c.pos = node.pos; c.ty = OPS.retType(op, args.map((a) => a.ty || T.unknown)); return c; };
        const mk = (e, ty) => { e.ty = ty; return e; };
        const isLitNeg = (e) => e && e.k === 'un' && e.op === '-' && e.e.k === 'lit' && e.e.t === 'int';
        // 真值：把任意型別在布林情境下變成明確的布林
        function truthy(e) {
            e = lx(e); const t = e.ty || T.unknown;
            if (t.t === 'bool') return e;
            if (t.t === 'int') return mk({ k: 'cmp', op: '!=', l: e, r: mk({ k: 'lit', t: 'int', v: '0' }, T.int) }, T.bool);
            if (t.t === 'float') return mk({ k: 'cmp', op: '!=', l: e, r: mk({ k: 'lit', t: 'float', v: '0.0' }, T.float) }, T.bool);
            if (t.t === 'str' || t.t === 'list' || t.t === 'dict' || t.t === 'set') return mk({ k: 'cmp', op: '>', l: callOp('coll.len', [e], e), r: mk({ k: 'lit', t: 'int', v: '0' }, T.int) }, T.bool);
            d('真值判斷的型別未知（' + IR.tyStr(t) + '），保留原樣', e); return e;
        }
        function boolCtx(e) {
            if (e.k === 'logic') return mk({ k: 'logic', op: e.op, l: boolCtx(e.l), r: boolCtx(e.r), pos: e.pos }, T.bool);
            if (e.k === 'not') return mk({ k: 'not', e: boolCtx(e.e), pos: e.pos }, T.bool);
            return truthy(e);
        }
        // a[-k] is a[len(a) - k]. Where that is still negative (k > 1 and a short list) it must stay out of range, not wrap round once more.
        function position(o, e) {
            const i = lx(e.i);
            if ((opts && opts.negative) || (o.ty && o.ty.t === 'dict') || !(isLitNeg(e.i) || (i.k === 'lit' && i.t === 'int' && /^-/.test(i.v)))) return i;
            const k = isLitNeg(e.i) ? e.i.e : mk({ k: 'lit', t: 'int', v: i.v.replace(/^-/, '') }, T.int);
            if (o.k !== 'name') { d('負索引的接收者不是單純變數，無法改寫為 len-k', e); return i; }
            const len = () => callOp('coll.len', [o], e), from = mk({ k: 'bin', op: '-', l: len(), r: k }, T.int);
            return +k.v > 1 ? mk({ k: 'cond', c: mk({ k: 'cmp', op: '>=', l: len(), r: k }, T.bool), a: from, b: len() }, T.int) : from;
        }
        const target = (to) => { if (to.k !== 'index') return to; const o = lx(to.o); return Object.assign({}, to, { o, i: position(o, to) }); };
        function lx(e) {
            if (!e || typeof e !== 'object') return e;
            switch (e.k) {
                case 'bin': {
                    const l = lx(e.l), r = lx(e.r), a = l.ty || T.unknown, b = r.ty || T.unknown; let out = null;
                    if (e.op === '//') { if (a.t === 'int' && b.t === 'int') out = callOp('int.floordiv', [l, r], e); else d('// 只支援整數（運算元型別 ' + IR.tyStr(a) + '、' + IR.tyStr(b) + '）', e); }
                    else if (e.op === '%') { if (a.t === 'int' && b.t === 'int') out = callOp('int.mod', [l, r], e); else d('% 只支援整數', e); }
                    else if (e.op === '/') out = callOp('num.div', [l, r], e);
                    else if (e.op === '**') { if (a.t === 'int' && b.t === 'int') out = callOp(opts && opts.overflow === 'check' ? 'int.cpow' : 'int.pow', [l, r], e); else d('** 只支援整數', e); }
                    else if (opts && opts.overflow === 'check' && a.t === 'int' && b.t === 'int' && (e.op === '+' || e.op === '-' || e.op === '*')) { out = callOp(e.op === '+' ? 'int.cadd' : e.op === '-' ? 'int.csub' : 'int.cmul', [l, r], e); out.ty = T.int; }
                    else if (e.op === '+' && a.t === 'str' && b.t === 'str') out = callOp('str.concat', [l, r], e);
                    else if (e.op === '*' && a.t === 'str' && b.t === 'int') out = callOp('str.repeat', [l, r], e);
                    else if (e.op === '*' && a.t === 'list' && l.k === 'list' && l.items.length === 1 && b.t === 'int') out = callOp('list.filled', [l.items[0], r], e);
                    else if (e.op === '*' && b.t === 'list' && r.k === 'list' && r.items.length === 1 && a.t === 'int') out = callOp('list.filled', [r.items[0], l], e);
                    else if (e.op === '+' && (a.t === 'list' || b.t === 'list')) d('串列相加尚未支援', e);
                    if (out) { out.ty = out.op === 'int.floordiv' || out.op === 'int.mod' ? T.int : (e.ty || out.ty); if (e.pos) out.pos = e.pos; if (e.op === '/') out.ty = T.float; return out; }
                    return Object.assign({}, e, { l, r });
                }
                case 'cmp': {
                    const l = lx(e.l), r = lx(e.r);
                    if (e.op === 'in' || e.op === 'not in') { const c = callOp('coll.contains', [r, l], e); c.ty = T.bool; return e.op === 'in' ? c : mk({ k: 'not', e: c, pos: e.pos }, T.bool); }
                    if (e.op === 'is' || e.op === 'is not') { d('is 比較只支援與 None，其他語言以 == null 表示（目前保留）', e); }
                    return Object.assign({}, e, { l, r });
                }
                case 'logic': return Object.assign({}, e, { l: lx(e.l), r: lx(e.r) });
                case 'not': return Object.assign({}, e, { e: boolCtx(e.e) });
                case 'un': return Object.assign({}, e, { e: lx(e.e) });
                case 'cond': return Object.assign({}, e, { c: boolCtx(e.c), a: lx(e.a), b: lx(e.b) });
                case 'index': { const o = lx(e.o); return Object.assign({}, e, { o, i: position(o, e) }); }
                case 'call': {
                    const args = (e.args || []).map(lx); const out = Object.assign({}, e, { args });
                    if (e.op === 'list.slice' && args[0] && args[0].ty && args[0].ty.t === 'str') { out.op = 'str.slice'; out.ty = T.str; }
                    if (e.op === 'list.slice' && args[0] && args[0].ty && args[0].ty.t === 'list') out.ty = args[0].ty;
                    if (e.op === 'list.sorted' &&args[0] && args[0].ty && args[0].ty.t === 'dict') { out.op = 'dict.sorted_keys'; out.ty = OPS.retType(out.op, [args[0].ty]); }
                    return out;
                }
                case 'list': return Object.assign({}, e, { items: e.items.map(lx) });
                case 'dict': return Object.assign({}, e, { items: e.items.map((p) => [lx(p[0]), lx(p[1])]) });
                default: return e;
            }
        }
        function ls(body) {
            return (body || []).map((s) => {
                const o = Object.assign({}, s);
                switch (s.k) {
                    case 'assign': o.val = lx(s.val); o.to = target(s.to); break;
                    case 'aug': {
                        o.val = lx(s.val); o.to = target(s.to);
                        // 需要依型別換成標準操作的複合賦值（//= %= /= **= 字串 +=）展開成一般賦值
                        const probe = lx({ k: 'bin', op: s.op, l: o.to, r: s.val, pos: s.pos, ty: undefined });
                        if (probe.k === 'call') { delete o.op; o.k = 'assign'; o.val = probe; }
                        break;
                    }
                    case 'if': o.cond = boolCtx(s.cond); o.then = ls(s.then); o.else = s.else ? ls(s.else) : s.else; break;
                    case 'while': o.cond = boolCtx(s.cond); o.body = ls(s.body); break;
                    case 'forrange': o.from = lx(s.from); o.to = lx(s.to); if (s.step) o.step = lx(s.step); o.body = ls(s.body); break;
                    case 'foreach': o.iter = lx(s.iter); o.body = ls(s.body); break;
                    case 'ret': if (s.val) o.val = lx(s.val); break;
                    case 'expr': o.e = lx(s.e); break;
                    case 'func': o.body = ls(s.body); break;
                    case 'raise': if (s.val) o.val = lx(s.val); break;
                }
                return o;
            });
        }
        return Object.assign({}, ir, { body: ls(ir.body) });
    }

    // 宣告：第一次賦值 decl:true；分支內第一次賦值但分支外也用到 → 提升到函式開頭（declare）
    function scope(ir) {
        function fn(f) {
            const declared = {}; (f.params || []).forEach((p) => { declared[p.name] = true; }); localNames(f).declared.forEach((v) => { declared[v] = true; });
            const first = {}; const refs = {}; let bid = 0;
            const refE = (e, stack) => IR.walkExpr(e, (n) => { if (n.k === 'name') (refs[n.v] = refs[n.v] || []).push(stack); });
            function walk(body, stack) {
                (body || []).forEach((s) => {
                    const myStack = stack;
                    switch (s.k) {
                        case 'assign': refE(s.val, myStack); if (s.to.k === 'name') { if (!declared[s.to.v] && !first[s.to.v]) first[s.to.v] = { stmt: s, stack: myStack }; (refs[s.to.v] = refs[s.to.v] || []).push(myStack); } else refE(s.to, myStack); break;
                        case 'aug': refE(s.to, myStack); refE(s.val, myStack); break;
                        case 'if': refE(s.cond, myStack); walk(s.then, myStack.concat(++bid)); walk(s.else, myStack.concat(++bid)); break;
                        case 'while': refE(s.cond, myStack); walk(s.body, myStack.concat(++bid)); break;
                        case 'forrange': refE(s.from, myStack); refE(s.to, myStack); if (s.step) refE(s.step, myStack); declared[s.var] = true; walk(s.body, myStack.concat(++bid)); break;
                        case 'foreach': refE(s.iter, myStack); declared[s.var] = true; walk(s.body, myStack.concat(++bid)); break;
                        case 'ret': case 'expr': case 'raise': refE(s.val || s.e, myStack); break;
                    }
                });
            }
            walk(f.body, []);
            const hoist = [];
            Object.keys(first).forEach((v) => {
                const fi = first[v], s = fi.stmt; const ty = (f.locals && f.locals[v]) || s.ty || (s.val && s.val.ty) || T.unknown;
                s.decl = true; s.ty = ty;
                if (fi.stack.length) { const id = fi.stack[fi.stack.length - 1]; if ((refs[v] || []).some((st) => st.indexOf(id) < 0)) { s.decl = false; hoist.push({ k: 'declare', name: v, ty }); } }
            });
            if (hoist.length) f.body = hoist.concat(f.body);
        }
        IR.funcs(ir).forEach(fn); return ir;
    }

    // 參數型別沒標註時，由呼叫端引數的型別推（JavaScript／Ruby 這類沒有型別標註的來源要轉成靜態語言時需要）；只補 unknown 的參數，多處呼叫型別不同就取合流，最多跑三輪
    const fromCalls = new WeakSet(); // parameter types that were taken from calls: a call with another type widens them (str and int: any)
    function inferParams(ir) {
        const fns = {}; IR.funcs(ir).forEach((f) => { fns[f.name] = f; }); let changed = false;
        IR.eachExpr(ir.body, (e) => {
            if (e.k !== 'call' || !e.fn || !fns[e.fn]) return; const f = fns[e.fn];
            (e.args || []).forEach((a, i) => {
                const p = f.params[i]; if (!p || !a.ty || a.ty.t === 'unknown') return;
                if (p.ty && p.ty.t !== 'unknown' && !fromCalls.has(p)) return;
                const j = IR.tyJoin(p.ty, a.ty); if (!p.ty || !IR.tyEq(j, p.ty)) { p.ty = j; fromCalls.add(p); changed = true; }
            });
        });
        return changed;
    }
    // 由「用法」推還沒有型別的參數（呼叫端沒給型別時的第二道）：只認一定成立的用法——
    //   整數運算（int.floordiv／int.mod／int.pow／math.gcd 的運算元、forrange 的起訖與步長、索引的下標）→ int；字串操作（str.* 的接收者、coll.len 之外）→ str；list.* 的接收者 → list<unknown>（元素型別仍要使用者補）。
    // 推出來的用診斷記下（warn），使用者可以覆蓋（applyTypes）。回傳新增的診斷。
    function inferUsage(ir) {
        const diags = []; let changed = false;
        const setP = (f, name, ty, why) => { const p = (f.params || []).find((x) => x.name === name); if (!p || (p.ty && p.ty.t !== 'unknown')) return; p.ty = ty; changed = true; diags.push({ level: 'warn', msg: '參數 ' + f.name + '.' + name + ' 沒有型別，由用法推為 ' + IR.tyStr(ty) + '（' + why + '，請確認）', pos: f.pos }); };
        IR.funcs(ir).forEach((f) => {
            const nm = (e) => (e && e.k === 'name' ? e.v : null);
            const visit = (e) => IR.walkExpr(e, (x) => {
                if (x.k === 'call' && x.op) {
                    if (/^(int\.(floordiv|mod|pow|cadd|csub|cmul|cpow)|math\.gcd)$/.test(x.op)) (x.args || []).forEach((a) => { if (nm(a)) setP(f, nm(a), T.int, x.op + ' 的運算元'); });
                    else if (/^str\./.test(x.op) && x.args && x.args[0] && nm(x.args[0]) && !/^str\.(from_code)$/.test(x.op)) setP(f, nm(x.args[0]), T.str, x.op + ' 的接收者');
                    else if (/^list\./.test(x.op) && x.args && x.args[0] && nm(x.args[0])) setP(f, nm(x.args[0]), IR.list(T.unknown), x.op + ' 的接收者');
                    if (x.op === 'list.get' && x.args[1] && nm(x.args[1])) setP(f, nm(x.args[1]), T.int, '串列下標');
                }
                if (x.k === 'index' && nm(x.i)) setP(f, nm(x.i), T.int, '索引下標');
            });
            IR.walkStmts(f.body, (s) => {
                if (s.k === 'forrange') [s.from, s.to, s.step].forEach((e) => { if (e && nm(e)) setP(f, nm(e), T.int, 'for 的範圍'); });
                ['to', 'val', 'e', 'cond', 'iter', 'from'].forEach((k) => { if (s[k]) visit(s[k]); });
                if (s.k === 'foreach' && s.iter && nm(s.iter)) setP(f, nm(s.iter), IR.list(T.unknown), 'foreach 的走訪對象');
            });
        });
        return { changed, diags };
    }
    const hasUnknown = (t) => !t || t.t === 'unknown' || (t.a || []).some(hasUnknown);
    // 仍然推不出型別的地方，列給使用者補：參數、回傳值、區域變數。key 的格式 "函式.名稱"（回傳值用 "函式.return"）。
    function missingTypes(ir) {
        const out = [];
        IR.funcs(ir).forEach((f) => {
            (f.params || []).forEach((p) => { if (hasUnknown(p.ty)) out.push({ key: f.name + '.' + p.name, kind: 'param', func: f.name, name: p.name, now: IR.tyStr(p.ty || T.unknown), line: f.pos && f.pos[0] }); });
            if (f.ret && f.ret.t !== 'void' && hasUnknown(f.ret)) out.push({ key: f.name + '.return', kind: 'return', func: f.name, name: 'return', now: IR.tyStr(f.ret), line: f.pos && f.pos[0] });
            Object.keys(f.locals || {}).forEach((v) => { if (!(f.params || []).some((p) => p.name === v) && hasUnknown(f.locals[v])) out.push({ key: f.name + '.' + v, kind: 'local', func: f.name, name: v, now: IR.tyStr(f.locals[v]), line: f.pos && f.pos[0] }); });
        });
        // 參數或回傳值還缺時，區域變數多半是它們的連帶結果（補了參數就會推出來），先不列，免得一次問太多
        return out.some((x) => x.kind !== 'local') ? out.filter((x) => x.kind !== 'local') : out;
    }
    // 套用使用者補的型別：types＝{ "函式.參數": "list<int>", "函式.return": "int", "函式.區域變數": "str" }（型別字串用 IR.tyParse 的寫法：int float str bool list<T> dict<K,V> set<T>）。
    // 區域變數的型別寫在它第一次賦值的敘述上（assign.ty）。回傳 { applied:[key], bad:[{key, why}] }。必須在 prepare 之前套用。
    function applyTypes(ir, types) {
        const applied = [], bad = []; const fns = {}; IR.funcs(ir).forEach((f) => { fns[f.name] = f; });
        Object.keys(types || {}).forEach((key) => {
            const i = key.lastIndexOf('.'); const fname = i > 0 ? key.slice(0, i) : null, nm = i > 0 ? key.slice(i + 1) : key; let ty;
            try { ty = IR.tyParse(String(types[key])); } catch (e) { ty = T.unknown; } if (!ty || (ty.t === 'unknown' && !/^unknown$/.test(String(types[key]).trim()))) { bad.push({ key, why: '型別寫法看不懂：' + types[key] + '（可用 int float str bool list<T> dict<K,V> set<T>）' }); return; }
            const fs = fname ? [fns[fname]].filter(Boolean) : IR.funcs(ir); if (!fs.length) { bad.push({ key, why: '找不到函式 ' + fname }); return; }
            let ok = false;
            fs.forEach((f) => {
                if (nm === 'return') { f.ret = ty; ok = true; return; }
                const p = (f.params || []).find((x) => x.name === nm); if (p) { p.ty = ty; ok = true; return; }
                IR.walkStmts(f.body, (s) => { if (!ok && s.k === 'assign' && s.to.k === 'name' && s.to.v === nm) { s.ty = ty; ok = true; } });
            });
            if (ok) applied.push(key); else bad.push({ key, why: '找不到參數或變數 ' + key });
        });
        return { applied, bad };
    }
    // Source that our writers produced calls their helpers: read those calls back as the operations they stand for.
    const OWN = { fa_lmin: 'list.min', fa_lmax: 'list.max', fa_float: 'conv.str', fa_str_float: 'conv.str', fa_some: '' };
    function ownHelpers(ir) {
        if (ir.src && ir.src.lang === 'python') return ir;
        const mine = (n) => Object.prototype.hasOwnProperty.call(OWN, n) || /^fa_(ix|at|get|set|ddel|indexOf|pop|dget|ulen|uat|uslice|ufind|uindex|ulist|uoff|text|item|count|loads|dumps|readLine)$/.test(n);
        const AS = { fa_at: ['list.get', 2], fa_get: ['list.get', 2], fa_dget: ['dict.get', 2], fa_ddel: ['dict.delete', 2], fa_indexOf: ['list.index_of', 2], fa_pop: ['list.pop', 1], fa_ulen: ['coll.len', 1], fa_uat: ['str.char_at', 2], fa_uslice: ['str.slice', 3], fa_ufind: ['str.find', 2], fa_uindex: ['list.index_of', 2], fa_text: ['conv.str', 1], fa_item: ['list.get', 2], fa_count: ['coll.len', 1], fa_loads: ['json.loads', 1], fa_dumps: ['json.dumps', 1], fa_readLine: ['io.read_line', 0], fa_pystrip: ['str.strip', 1], fa_pysplit: ['str.split_ws', 1], fa_pyfloat: ['conv.float', 1] };
        const walk = (x) => {
            // (the `require 'json'` that stands ahead of a helper says nothing by itself)
            if (Array.isArray(x)) return x.filter((s) => !(s && s.k === 'expr' && s.e && s.e.fn === 'require' && s.e.args.length === 1 && s.e.args[0].v === 'json')).filter((s) => !(s && s.k === 'func' && mine(s.name))).map(walk);
            if (!x || typeof x !== 'object') return x;
            if (x.k === 'expr' && x.e && x.e.fn === 'fa_set' && x.e.args.length === 3) { const a = x.e.args.map(walk); return { k: 'assign', to: { k: 'index', o: a[0], i: a[1] }, val: a[2], pos: x.pos, c: x.c }; }
            if (x.k === 'call' && x.fn === 'fa_ddel' && (x.args || []).length === 1) return walk(x.args[0]); // C#: around Remove()
            if (x.k === 'call' && x.fn === 'fa_ix' && (x.args || []).length === 2) return walk(x.args[1]);
            if (x.k === 'call' && x.fn && AS[x.fn] && (x.args || []).length === AS[x.fn][1]) return { k: 'call', op: AS[x.fn][0], args: x.args.map(walk), pos: x.pos, strict: true };
            if ((x.k === 'assign' || x.k === 'aug') && x.to && x.to.k === 'call' && (x.to.fn === 'fa_at' || x.to.op === 'list.get')) { const t = x.to.args; return Object.assign({}, x, { to: { k: 'index', o: walk(t[0]), i: walk(t[1]) }, val: walk(x.val) }); }
            if (x.k === 'call' && x.fn && Object.prototype.hasOwnProperty.call(OWN, x.fn) && (x.args || []).length === 1) { const a = walk(x.args[0]); return OWN[x.fn] ? { k: 'call', op: OWN[x.fn], args: [a], same: true, pos: x.pos } : a; }
            const o = {}; Object.keys(x).forEach((k) => { o[k] = walk(x[k]); });
            // C++ copies a list that is assigned from another; `{}` of a set is an empty set
            if (o.k === 'assign' && ir.src && ir.src.lang === 'cpp' && o.ty && o.ty.t === 'list' && o.val && o.val.k === 'name') o.val = { k: 'call', op: 'list.copy', args: [o.val] };
            if (o.k === 'assign' && o.ty && o.ty.t === 'set' && o.val && ((o.val.k === 'list' && !o.val.items.length) || (o.val.op === 'list.new' && !o.val.args.length))) o.val = { k: 'call', fn: 'set', args: [] };
            return o;
        };
        return sharedNames(walk(ir));
    }
    // JavaScript and Perl: a function that assigns a name of the module it does not declare changes the module's variable
    function sharedNames(ir) {
        if (!ir.src || !/^(nodejs|javascript|js|ts|typescript|pl|perl)$/.test(ir.src.lang)) return ir;
        const module = new Set(); IR.walkStmts(ir.body.filter((s) => s.k !== 'func'), (s) => { if (s.k === 'assign' && s.to.k === 'name') module.add(s.to.v); if (s.k === 'declare') module.add(s.name); });
        IR.funcs(ir).forEach((f) => {
            const own = new Set((f.params || []).map((p) => p.name)), set = new Set(); let said = false;
            IR.walkStmts(f.body, (s) => { if (s.globals) said = true; if (s.k === 'declare') own.add(s.name); if (s.k === 'forrange' || s.k === 'foreach') own.add(s.var); if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'name') { if (s.own || s.decl) own.add(s.to.v); else set.add(s.to.v); } });
            const shared = Array.from(set).filter((v) => module.has(v) && !own.has(v));
            if (shared.length && !said) f.body = [{ k: 'pass', globals: shared }].concat(f.body);
        });
        return ir;
    }
    function prepare(ir0, opts) { // opts.negative: the target takes a negative position as it is
        const diags = []; let ir = ownHelpers(IR.clone(ir0)); infer(ir); for (let i = 0; i < 3 && inferParams(ir); i++) infer(ir);
        for (let i = 0; i < 3; i++) { const u = inferUsage(ir); if (!u.changed) break; u.diags.forEach((d) => diags.push(d)); infer(ir); for (let j = 0; j < 3 && inferParams(ir); j++) infer(ir); }
        ir = lower(ir, diags, opts); infer(ir); scope(ir); return { ir, diags };
    }
    return { infer, lower, scope, prepare, inferUsage, missingTypes, applyTypes, hasUnknown };
});
