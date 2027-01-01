// Ported verbatim from desktop-app (sunneo), renderer/src/ir/ir_core.js @ 4dcf877bd. Do not edit here; re-copy from upstream.
// Differs here (keep when re-copying): keepLoopVars (Python's loop variable lives on after its loop) and mayBeInt (a float that Python may print as an int), used by the writers.
/* 核心中間語言（Core IR）：語言中立、保留結構化控制流／運算式／型別／註解的程式樹（JSON）。純函式 UMD，不碰 I/O。
 * 設計見 DESIGN.core-ir.md。各語言的「進」（原始碼→IR）與「出」（IR→原始碼）各自獨立成檔，只有這一層（IR 本身、標準操作目錄、型別推斷）共用。
 *
 *   IR 形狀：{ ir:'fa-core-ir', v:1, src:{lang, file?}, name, imports:[...], body:[節點], entry?:函式名 }
 *   節點共通欄位：k（種類）、pos:[起行,起欄,迄行,迄欄]（原檔位置，1 起算行、0 起算欄；選用）、c:{b:[前置註解…], a:行尾註解, sp:前面空行數}（trivia，選用）
 *   宣告／敘述：func{name,params:[{name,ty,def?}],ret,doc?,body}  assign{to,val,decl?,ty?}  aug{to,op,val}  if{cond,then,else}
 *              while{cond,body}  forrange{var,from,to,step,body}  foreach{var,iter,body}  ret{val?}  brk  cont  pass  expr{e}
 *              raise{val?}  comment{s}（獨立成行的註解）  native{lang,src,why}（原樣保留的原生區塊／運算式，不翻譯）
 *   運算式：lit{t:int|float|str|bool|none,v}  name{v}  bin{op,l,r}  un{op,e}  cmp{op,l,r}  logic{op:and|or,l,r}  not{e}
 *          index{o,i}  call{op,args}（標準操作，op 是目錄 id，接收者是 args[0]）  call{fn,args}（使用者函式）
 *          list{items}  dict{items:[[k,v]…]}  cond{c,a,b}  native{lang,src}
 *   型別 ty：{t:'int'|'float'|'str'|'bool'|'void'|'any'|'unknown'} 或 {t:'list'|'dict'|'set'|'tuple', a:[…]}；unknown＝動態語言沒標註且推不出，any＝明確的任意型別 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaIr = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const VERSION = 1;
    const STMT = ['func', 'assign', 'aug', 'if', 'while', 'forrange', 'foreach', 'ret', 'brk', 'cont', 'pass', 'expr', 'raise', 'comment', 'native', 'declare', 'import'];
    const EXPR = ['lit', 'name', 'bin', 'un', 'cmp', 'logic', 'not', 'index', 'call', 'list', 'dict', 'cond', 'native'];
    const PRIM = ['int', 'float', 'str', 'bool', 'void', 'any', 'unknown'], GEN = ['list', 'dict', 'set', 'tuple'];
    const BINOPS = ['+', '-', '*', '/', '//', '%', '**', '&', '|', '^', '<<', '>>'], CMPOPS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not in', 'is', 'is not'];

    const T = { int: { t: 'int' }, float: { t: 'float' }, str: { t: 'str' }, bool: { t: 'bool' }, void: { t: 'void' }, any: { t: 'any' }, unknown: { t: 'unknown' } };
    const list = (e) => ({ t: 'list', a: [e || T.unknown] }), dict = (k, v) => ({ t: 'dict', a: [k || T.unknown, v || T.unknown] }), set = (e) => ({ t: 'set', a: [e || T.unknown] });
    const tyEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const tyStr = (t) => !t ? '?' : (t.a ? t.t + '<' + t.a.map(tyStr).join(',') + '>' : t.t);
    // 'list<int>'、'dict<str,list<int>>' → 型別；沒寫或不認得 → unknown
    function tyParse(s) {
        s = String(s).replace(/\s+/g, ''); let i = 0;
        const one = () => { const m = /^[a-z_]+/.exec(s.slice(i)); if (!m) return T.unknown; i += m[0].length; const t = m[0]; if (s[i] === '<') { i++; const a = [one()]; while (s[i] === ',') { i++; a.push(one()); } if (s[i] === '>') i++; return { t, a }; } return PRIM.indexOf(t) >= 0 ? { t } : T.unknown; };
        return one();
    }
    // 兩個型別合流（賦值多處）：相同取原；unknown 讓位；int 與 float 取 float；其餘 any
    function tyJoin(a, b) {
        if (!a || a.t === 'unknown') return b || T.unknown; if (!b || b.t === 'unknown') return a; if (tyEq(a, b)) return a;
        if ((a.t === 'int' && b.t === 'float') || (a.t === 'float' && b.t === 'int')) return T.float;
        if (a.t === b.t && a.a && b.a && a.a.length === b.a.length) return { t: a.t, a: a.a.map((x, i) => tyJoin(x, b.a[i])) };
        return T.any;
    }

    // ---- 建構 ----
    const mod = (o) => Object.assign({ ir: 'fa-core-ir', v: VERSION, src: { lang: 'unknown' }, name: 'Module', imports: [], body: [] }, o || {});
    const lit = (t, v) => ({ k: 'lit', t, v }), nm = (v) => ({ k: 'name', v });
    const call = (op, args) => ({ k: 'call', op, args: args || [] }), ucall = (fn, args) => ({ k: 'call', fn, args: args || [] });

    // ---- 走訪 ----
    const KIDS = { func: ['body'], if: ['then', 'else'], while: ['body'], forrange: ['body'], foreach: ['body'] };
    function walkStmts(body, fn, depth) { depth = depth || 0; (body || []).forEach((s) => { fn(s, depth); (KIDS[s.k] || []).forEach((f) => { if (s[f]) walkStmts(s[f], fn, depth + 1); }); }); }
    const EKEYS = ['e', 'l', 'r', 'o', 'i', 'c', 'a', 'b', 'val', 'to', 'cond', 'from', 'step', 'iter'];
    function walkExpr(e, fn) {
        if (!e || typeof e !== 'object') return; if (Array.isArray(e)) { e.forEach((x) => walkExpr(x, fn)); return; }
        if (e.k) fn(e);
        if (e.args) e.args.forEach((x) => walkExpr(x, fn)); if (e.items) e.items.forEach((x) => walkExpr(x, fn));
        if (e.k === 'dict') (e.items || []).forEach((p) => { walkExpr(p[0], fn); walkExpr(p[1], fn); });
        if (e.k !== 'func') EKEYS.forEach((f) => { if (e[f] && typeof e[f] === 'object' && e[f].k && !STMT_ONLY[e[f].k]) walkExpr(e[f], fn); });
    }
    const STMT_ONLY = { func: 1, assign: 1, aug: 1, if: 1, while: 1, forrange: 1, foreach: 1, ret: 1, brk: 1, cont: 1, pass: 1, expr: 1, raise: 1, comment: 1, declare: 1 };
    // 每個敘述上的運算式欄位
    const SFIELDS = { assign: ['to', 'val'], aug: ['to', 'val'], if: ['cond'], while: ['cond'], forrange: ['from', 'to', 'step'], foreach: ['iter'], ret: ['val'], expr: ['e'], raise: ['val'], declare: [] };
    function eachExpr(body, fn) { walkStmts(body, (s) => { (SFIELDS[s.k] || []).forEach((f) => { if (s[f]) walkExpr(s[f], fn); }); (s.params || []).forEach((p) => { if (p.def) walkExpr(p.def, fn); }); }); }
    function funcs(ir) { return (ir.body || []).filter((s) => s.k === 'func'); }

    // ---- 驗證 ----
    function validate(ir, opts) {
        const errors = [], ops = opts && opts.ops; const err = (m, n) => errors.push(m + (n && n.pos ? '（第 ' + n.pos[0] + ' 行）' : ''));
        if (!ir || typeof ir !== 'object') return { ok: false, errors: ['不是物件'] };
        if (ir.ir !== 'fa-core-ir') err('缺 ir 標記'); if (typeof ir.v !== 'number' || ir.v > VERSION) err('版本不支援：' + ir.v);
        if (!Array.isArray(ir.body)) { err('body 要是陣列'); return { ok: false, errors }; }
        const chkTy = (t, where) => { if (t == null) return; if (typeof t !== 'object' || (PRIM.indexOf(t.t) < 0 && GEN.indexOf(t.t) < 0)) return err('型別不合法 ' + JSON.stringify(t) + ' @' + where); if (GEN.indexOf(t.t) >= 0 && (!Array.isArray(t.a) || !t.a.length)) err('型別 ' + t.t + ' 缺型別參數 @' + where); (t.a || []).forEach((x) => chkTy(x, where)); };
        const chkPos = (n) => { if (n.pos && !(Array.isArray(n.pos) && n.pos.length === 4 && n.pos.every(Number.isInteger))) err('pos 要是 4 個整數', n); };
        const chkC = (n) => { if (!n.c) return; if (n.c.b && (!Array.isArray(n.c.b) || n.c.b.some((x) => typeof x !== 'string'))) err('c.b 要是字串陣列', n); if (n.c.a != null && typeof n.c.a !== 'string') err('c.a 要是字串', n); };
        const ex = (e, where) => {
            if (!e || typeof e !== 'object') return err('運算式缺失 @' + where); if (EXPR.indexOf(e.k) < 0) return err('不認得的運算式種類 ' + e.k + ' @' + where, e); chkPos(e); chkTy(e.ty, where);
            switch (e.k) {
                case 'lit': if (['int', 'float', 'str', 'bool', 'none'].indexOf(e.t) < 0) err('lit.t 不合法 ' + e.t, e); break;
                case 'name': if (typeof e.v !== 'string' || !e.v) err('name 缺 v', e); break;
                case 'bin': if (BINOPS.indexOf(e.op) < 0) err('bin 運算子不合法 ' + e.op, e); ex(e.l, where); ex(e.r, where); break;
                case 'cmp': if (CMPOPS.indexOf(e.op) < 0) err('cmp 運算子不合法 ' + e.op, e); ex(e.l, where); ex(e.r, where); break;
                case 'logic': if (e.op !== 'and' && e.op !== 'or') err('logic 運算子要是 and／or', e); ex(e.l, where); ex(e.r, where); break;
                case 'un': if (['-', '+', '~'].indexOf(e.op) < 0) err('un 運算子不合法', e); ex(e.e, where); break;
                case 'not': ex(e.e, where); break;
                case 'index': ex(e.o, where); ex(e.i, where); break;
                case 'call': if (!e.op === !e.fn) err('call 要有 op（標準操作）或 fn（使用者函式）其中之一', e); if (e.op && ops && !ops.has(e.op)) err('標準操作不在目錄：' + e.op, e); (e.args || []).forEach((a) => ex(a, where)); break;
                case 'list': (e.items || []).forEach((a) => ex(a, where)); break;
                case 'dict': (e.items || []).forEach((p) => { if (!Array.isArray(p) || p.length !== 2) err('dict.items 要是 [k,v] 對', e); else { ex(p[0], where); ex(p[1], where); } }); break;
                case 'cond': ex(e.c, where); ex(e.a, where); ex(e.b, where); break;
                case 'native': if (!e.lang || typeof e.src !== 'string') err('native 要有 lang 與 src', e); break;
            }
        };
        const block = (body, where) => {
            if (!Array.isArray(body)) return err('區塊要是陣列 @' + where);
            body.forEach((s) => {
                if (!s || STMT.indexOf(s.k) < 0) return err('不認得的敘述種類 ' + (s && s.k) + ' @' + where, s); chkPos(s); chkC(s);
                switch (s.k) {
                    case 'func': if (!s.name) err('func 缺 name', s); (s.params || []).forEach((p) => { if (!p.name) err('參數缺 name', s); chkTy(p.ty, s.name); if (p.def) ex(p.def, s.name); }); chkTy(s.ret, s.name); block(s.body, s.name); break;
                    case 'assign': ex(s.to, where); ex(s.val, where); chkTy(s.ty, where); break;
                    case 'aug': ex(s.to, where); ex(s.val, where); if (BINOPS.indexOf(s.op) < 0) err('aug 運算子不合法', s); break;
                    case 'if': ex(s.cond, where); block(s.then, where); if (s.else) block(s.else, where); break;
                    case 'while': ex(s.cond, where); block(s.body, where); break;
                    case 'forrange': if (!s.var) err('forrange 缺 var', s); ex(s.from, where); ex(s.to, where); if (s.step) ex(s.step, where); block(s.body, where); break;
                    case 'foreach': if (!s.var) err('foreach 缺 var', s); ex(s.iter, where); block(s.body, where); break;
                    case 'ret': if (s.val) ex(s.val, where); break;
                    case 'expr': ex(s.e, where); break;
                    case 'raise': if (s.val) ex(s.val, where); break;
                    case 'comment': if (typeof s.s !== 'string') err('comment 缺 s', s); break;
                    case 'native': if (!s.lang || typeof s.src !== 'string') err('native 要有 lang 與 src', s); break;
                    case 'declare': if (!s.name) err('declare 缺 name', s); chkTy(s.ty, where); break;
                    case 'import': if (typeof s.src !== 'string') err('import 缺 src（原文）', s); break;
                }
            });
        };
        block(ir.body, '模組'); return { ok: !errors.length, errors };
    }

    // ---- 序列化：鍵固定順序（k 最前、pos／c 最後），同一棵樹永遠得到同一段文字，方便 diff 與比對 ----
    const LAST = ['ty', 'pos', 'c'];
    function canon(x) {
        if (Array.isArray(x)) return x.map(canon); if (!x || typeof x !== 'object') return x;
        const keys = Object.keys(x).filter((k) => x[k] !== undefined && x[k] !== null).sort((a, b) => { const ra = a === 'k' ? -1 : LAST.indexOf(a) >= 0 ? 100 + LAST.indexOf(a) : 0, rb = b === 'k' ? -1 : LAST.indexOf(b) >= 0 ? 100 + LAST.indexOf(b) : 0; return ra - rb || (a < b ? -1 : a > b ? 1 : 0); });
        const o = {}; keys.forEach((k) => { o[k] = canon(x[k]); }); return o;
    }
    const stringify = (ir, indent) => JSON.stringify(canon(ir), null, indent == null ? 0 : indent);
    function parse(text, opts) { let ir; try { ir = JSON.parse(text); } catch (e) { return { ok: false, errors: ['JSON 解析失敗：' + e.message] }; } const v = validate(ir, opts); return v.ok ? { ok: true, ir } : { ok: false, errors: v.errors }; }
    const clone = (x) => JSON.parse(JSON.stringify(x));
    // 去掉 pos／c／ty（比較「語意」相同用）
    function strip(x, keepTrivia) { if (Array.isArray(x)) return x.map((y) => strip(y, keepTrivia)); if (!x || typeof x !== 'object') return x; const o = {}; Object.keys(x).forEach((k) => { if (k === 'pos' || k === 'ty' || (!keepTrivia && (k === 'c'))) return; o[k] = strip(x[k], keepTrivia); }); return o; }
    function comments(ir) { const out = []; walkStmts(ir.body, (s) => { if (s.c) { (s.c.b || []).forEach((t) => out.push(t)); if (s.c.a) out.push(s.c.a); } if (s.k === 'comment') out.push(s.s); if (s.k === 'func' && s.doc) out.push(s.doc); }); return out; }

    // ---- Python keeps a loop variable after its loop ----
    // Where the value is read after the loop (or, for a counted loop, changed inside it) the loop gets a counter of its own and the variable is
    // assigned from it. When the loop may not have run and nothing set the variable before, reading it raises, as Python does.
    // opts: eachCopy = also copy a for-each item that is changed (Perl aliases it), onlyUnset = only where the loop may leave it unset (Ruby keeps it),
    //       prefix = start of the added names (default __),
    //       noCopy(type) = an item that a copy would detach from its list -> message. Takes and returns a prepared IR; the input is not changed.
    function keepLoopVars(ir0, opts) {
        opts = opts || {}; const ir = JSON.parse(JSON.stringify(ir0)); let uid = 0; const problems = [], pre = opts.prefix || '__', ranName = (v) => pre + 'ran_' + v;
        const isLoop = (s) => s.k === 'forrange' || s.k === 'foreach';
        const intLit = (e) => (!e ? null : e.k === 'lit' && e.t === 'int' ? +e.v : e.k === 'un' && e.op === '-' && e.e.k === 'lit' ? -e.e.v : null);
        const runs = (s) => { if (s.k === 'foreach') return s.iter.k === 'list' && s.iter.items.length > 0; const a = intLit(s.from), b = intLit(s.to), c = s.step ? intLit(s.step) : 1; return a !== null && b !== null && c !== null && (c > 0 ? a < b : a > b); };
        const changes = (v, body) => { let m = false; walkStmts(body, (x) => { if (((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name' && x.to.v === v) || (isLoop(x) && x.var === v)) m = true; }); return m; };
        function scope(body, params, locals) {
            const vars = new Set(); walkStmts(body, (s) => { if (isLoop(s) && s.k !== 'func') vars.add(s.var); }); if (!vars.size) return body;
            // state of a variable: 0 never set, 1 set by an ordinary assignment, 2 left by a loop, 3 left by a loop that may not have run
            const leaked = new Set(), unset = new Map();
            const join = (a, b) => { const o = Object.assign({}, a); vars.forEach((v) => { const x = a[v] || 0, y = b[v] || 0; o[v] = x === y ? x : x >= 2 || y >= 2 ? (x === 3 || y === 3 || !x || !y ? 3 : 2) : 0; }); return o; };
            const read = (e, st, bound, s) => walkExpr(e, (n) => {
                if (n.k !== 'name' || !vars.has(n.v) || bound.has(n.v) || st[n.v] < 2) return; leaked.add(n.v);
                if (st[n.v] === 3) { if (!unset.has(s)) unset.set(s, new Set()); unset.get(s).add(n.v); }
            });
            function walk(list, st, bound) {
                (list || []).forEach((s) => {
                    switch (s.k) {
                        case 'assign': read(s.val, st, bound, s); if (s.to.k === 'name') st[s.to.v] = 1; else read(s.to, st, bound, s); break;
                        case 'aug': read(s.to, st, bound, s); read(s.val, st, bound, s); break;
                        case 'if': { read(s.cond, st, bound, s); const a = walk(s.then, Object.assign({}, st), bound), b = walk(s.else, Object.assign({}, st), bound); st = join(a, b); break; }
                        case 'while': read(s.cond, st, bound, s); st = join(st, walk(s.body, Object.assign({}, st), bound)); read(s.cond, st, bound, s); st = join(st, walk(s.body, Object.assign({}, st), bound)); break;
                        case 'forrange': case 'foreach': {
                            [s.from, s.to, s.step, s.iter].forEach((e) => { if (e) read(e, st, bound, s); });
                            const before = st[s.var] || 0, inner = new Set(bound).add(s.var);
                            let after = walk(s.body, Object.assign({}, st), inner); after = walk(s.body, join(st, after), inner);
                            st = runs(s) ? after : join(st, after); st[s.var] = runs(s) || before === 1 || before === 2 ? 2 : 3; break;
                        }
                        default: read(s.val || s.e, st, bound, s);
                    }
                });
                return st;
            }
            const start = {}; params.forEach((p) => { start[p] = 1; }); walk(body, start, new Set());
            const flagged = new Set();
            vars.forEach((v) => {
                if (opts.onlyUnset) { let need = false; unset.forEach((set) => { if (set.has(v)) need = true; }); if (need) flagged.add(v); return; }
                if (leaked.has(v)) flagged.add(v);
                walkStmts(body, (s) => { if (isLoop(s) && s.var === v && (s.k === 'forrange' || opts.eachCopy) && changes(v, s.body)) flagged.add(v); });
            });
            if (!flagged.size) return body;
            const types = {}, ran = new Set(); unset.forEach((set) => set.forEach((v) => { if (flagged.has(v)) ran.add(v); }));
            walkStmts(body, (s) => { if (isLoop(s) && flagged.has(s.var)) { const t = s.k === 'forrange' ? T.int : s.iter.ty && s.iter.ty.a ? s.iter.ty.a[0] : s.iter.ty && s.iter.ty.t === 'str' ? T.str : T.unknown; types[s.var] = tyJoin(types[s.var], t); } });
            flagged.forEach((v) => { if (locals && locals[v] && locals[v].t !== 'unknown') types[v] = locals[v]; });
            const flag = (v, val) => ({ k: 'assign', to: { k: 'name', v: '__ran_' + v, ty: T.bool }, val: { k: 'lit', t: 'bool', v: val, ty: T.bool }, decl: false, ty: T.bool });
            const guard = (v) => ({ k: 'if', cond: { k: 'not', e: { k: 'name', v: '__ran_' + v, ty: T.bool }, ty: T.bool }, then: [{ k: 'raise', val: { k: 'lit', t: 'str', v: "name '" + v + "' is not defined: its loop did not run", ty: T.str } }] });
            function rewrite(list) {
                const out = [];
                (list || []).forEach((s) => {
                    const need = unset.get(s); if (need) need.forEach((v) => { if (ran.has(v)) out.push(guard(v)); });
                    if (s.k === 'declare' && flagged.has(s.name)) return;
                    if (s.k === 'assign' && s.to.k === 'name' && flagged.has(s.to.v)) { s.decl = false; s.to.ty = s.ty = types[s.to.v]; }
                    if (s.k === 'if') { s.then = rewrite(s.then); if (s.else) s.else = rewrite(s.else); } else if (s.k === 'while') s.body = rewrite(s.body);
                    else if (isLoop(s)) {
                        s.body = rewrite(s.body);
                        if (flagged.has(s.var)) {
                            const v = s.var, item = s.k === 'foreach' && s.iter.ty && s.iter.ty.a ? s.iter.ty.a[0] : T.int, why = opts.noCopy && s.k === 'foreach' && opts.noCopy(item);
                            if (why) problems.push({ msg: why, pos: s.pos });
                            s.var = pre + (s.k === 'forrange' ? 'at_' : 'it_') + v + (++uid);
                            const head = [{ k: 'assign', to: { k: 'name', v, ty: types[v] }, val: { k: 'name', v: s.var, ty: item }, decl: false, ty: types[v] }];
                            if (ran.has(v)) head.push(flag(v, 'true'));
                            s.body = head.concat(s.body);
                        }
                    }
                    out.push(s);
                });
                return out;
            }
            const done = rewrite(body), head = [];
            if (locals) flagged.forEach((v) => { locals[v] = types[v]; if (ran.has(v)) locals[ranName(v)] = T.bool; });
            flagged.forEach((v) => {
                if (params.indexOf(v) < 0) head.push({ k: 'declare', name: v, ty: types[v] });
                if (ran.has(v)) head.push(Object.assign(flag(v, 'false'), { decl: true }));
            });
            return head.concat(done);
        }
        funcs(ir).forEach((f) => { f.body = scope(f.body, (f.params || []).map((p) => p.name), f.locals); });
        const top = (ir.body || []).filter((s) => s.k !== 'func');
        if (top.some(isLoop) || top.some((s) => s.k === 'if' || s.k === 'while')) {
            const done = scope(top, [], ir.locals); if (done !== top) { const rest = done.slice(); ir.body = (ir.body || []).map((s) => (s.k === 'func' ? s : null)).filter(Boolean).concat(rest); }
        }
        return { ir, problems };
    }

    // Printing a whole list, map or set: the target language writes it its own way. allow(type) keeps the ones that look the same.
    function printedContainers(ir, allow) {
        const out = []; eachExpr(ir.body, (e) => { if (e.k === 'call' && (e.op === 'conv.str' || e.op === 'io.print_line')) { const t = e.args[0].ty; if (t && GEN.indexOf(t.t) >= 0 && !(allow && allow(t))) out.push(e); } }); return out;
    }

    // ---- A float to the checker that Python may still hold as an int (x = 2 in a variable that also gets 2.5): printed, it would differ ----
    // Returns the printed expressions of that kind.
    function mayBeInt(ir) {
        const fns = {}; funcs(ir).forEach((f) => { fns[f.name] = f; });
        const defs = new Map(); // (a name a function does not have of its own is the module's)
        const key = (f, v) => (f && (!f.locals || Object.prototype.hasOwnProperty.call(f.locals, v)) ? f.name : '') + '/' + v;
        const add = (f, v, e) => { const k = key(f, v); if (!defs.has(k)) defs.set(k, []); defs.get(k).push([f, e]); };
        const rets = {}; let mixedList = false;
        const scopes = funcs(ir).map((f) => [f, f.body]).concat([[null, (ir.body || []).filter((s) => s.k !== 'func')]]);
        const flt = (t) => !!t && (t.t === 'float' || (t.a || []).some(flt));
        scopes.forEach(([f, body]) => walkStmts(body, (s) => {
            if (s.k === 'assign' && s.to.k === 'name') add(f, s.to.v, s.val);
            if (s.k === 'ret' && s.val && f) (rets[f.name] = rets[f.name] || []).push([f, s.val]);
            (SFIELDS[s.k] || []).forEach((k) => { if (s[k]) walkExpr(s[k], (e) => {
                if (e.k === 'call' && e.fn && fns[e.fn]) (e.args || []).forEach((a, i) => { const p = fns[e.fn].params[i]; if (p) add(fns[e.fn], p.name, Object.assign({ from: f }, { e: a })); });
                if (e.k === 'list' && flt(e.ty) && (e.items || []).some((x) => x.ty && x.ty.t === 'int')) mixedList = true;
                if (e.k === 'dict' && flt(e.ty) && (e.items || []).some((p) => p[1].ty && p[1].ty.t === 'int' && flt(e.ty.a[1]))) mixedList = true;
                if (e.k === 'call' && (e.op === 'list.append' || e.op === 'list.insert') && flt(e.args[0].ty) && e.args[e.args.length - 1].ty && e.args[e.args.length - 1].ty.t === 'int') mixedList = true;
            }); });
        }));
        const seen = new Set();
        function may(f, e) {
            if (!e) return false; if (e.e && !e.k) return may(e.from, e.e);
            if (e.ty && e.ty.t === 'int') return true;
            switch (e.k) {
                case 'name': { const k = key(f, e.v); if (seen.has(k)) return false; seen.add(k); const r = (defs.get(k) || []).some((d) => may(d[0], d[1])); seen.delete(k); return r; }
                case 'un': return may(f, e.e);
                case 'bin': return e.op !== '/' && may(f, e.l) && may(f, e.r);
                case 'cond': return may(f, e.a) || may(f, e.b);
                case 'index': return mixedList;
                case 'call': {
                    if (e.fn) { const k = 'ret ' + e.fn; if (seen.has(k)) return false; seen.add(k); const r = (rets[e.fn] || []).some((d) => may(d[0], d[1])); seen.delete(k); return r; }
                    if (e.op === 'num.min' || e.op === 'num.max') return e.args.some((a) => may(f, a));
                    if (e.op === 'num.abs') return may(f, e.args[0]);
                    if (/^(list\.(min|max|sum|pop)|dict\.get)/.test(e.op)) return mixedList;
                    return false;
                }
            }
            return false;
        }
        const out = [];
        scopes.forEach(([f, body]) => walkStmts(body, (s) => (SFIELDS[s.k] || []).forEach((k) => { if (s[k]) walkExpr(s[k], (e) => {
            if (e.k === 'call' && (e.op === 'conv.str' || e.op === 'io.print_line') && e.args[0].ty && e.args[0].ty.t === 'float' && may(f, e.args[0])) out.push(e.args[0].pos ? e.args[0] : s);
        }); })));
        return out;
    }

    return { keepLoopVars, mayBeInt, printedContainers, VERSION, STMT, EXPR, T, list, dict, set, tyEq, tyStr, tyParse, tyJoin, mod, lit, nm, call, ucall, walkStmts, walkExpr, eachExpr, funcs, validate, stringify, parse, clone, strip, comments, canon, BINOPS, CMPOPS };
});
