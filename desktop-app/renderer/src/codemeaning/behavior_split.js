/* 行為拆解（純函式 UMD，不碰 I/O、不呼叫模型）：吃核心中介表示（IR，見 vendor/ir/ir_core.js）的一個函式，把「主要行為」定下來，其餘如實記錄。
 *
 *   split(func) → {
 *     main      去掉安全檢查與紀錄輸出後的函式（拿去比對程式範本）
 *     guards    安全檢查：[{ line, kind:'raise'|'early-return'|'skip'|'assert', on:[名稱], changesResult }]   只記錄、不丟掉；changesResult＝拿掉會改變輸出
 *     aux       紀錄／除錯輸出：[{ line, src }]
 *     streams   資料流：[{ id, vars, result, lines, role:'compute'|'index', loops:[行], feeds:[id], func, separable, why }]   一條＝一個演算法自己維護的狀態；func＝只留這一條的函式
 *     shared    算一次、給多條資料流用的中間值：[{ name, line, usedBy:[id] }]
 *     mixed     同一個迴圈裡混了互不依賴的演算法：[{ loop, streams:[id] }]
 *     chained   一條的狀態餵給另一條：[{ from, to }]
 *     combine   迴圈之後把多條結果合起來的地方：[{ line, streams:[id] }]
 *     unread    讀不懂、原樣保留的敘述：[{ line, src }]（有它們時，碰到的資料流不宣稱可以拆開） }
 *
 * 判斷全部靠資料相依，不看名字：同一個迴圈裡，兩組狀態互相到不了對方＝兩個演算法；只是共用同一個中間值不算相依。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaBehaviorSplit = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const LOOP = { foreach: 1, forrange: 1, while: 1 }, KIDS = ['body', 'then', 'else'];
    const MUTATE = /^(list\.(append|pop|insert|extend|remove|reverse|sort|clear)|dict\.(put|delete|set)|set\.(add|discard|remove))$/;
    const LOG = /\b(stderr|console\.(error|warn|debug|log)|logg(?:er|ing)\b|log\.(debug|info|warn|error)|syslog|System\.err|Console\.Error|Debug\.(Write|Log)|printk|dev_(dbg|err|info|warn)|warn\s*\()/;
    const ASSERT = /^\s*(static_)?assert\b|\bassert\s*\(|Debug\.Assert/;
    const KEYWORD = new Set('if else for while return new var let const int long float double char void bool true false null None True False self this and or not in is lambda def function static unsigned struct sizeof print printf fprintf console log error file sys stderr stdout'.split(' '));
    const line = (n) => (n && n.pos ? n.pos[0] : 0);
    const isName = (e) => !!e && e.k === 'name';
    const uniq = (l) => Array.from(new Set(l));
    // 原樣保留的原始碼裡出現的名稱（字串內容與屬性名不算）
    function nativeNames(src) { const s = String(src || '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' '), out = []; const re = /(\.\s*)?([A-Za-z_]\w*)(\s*\()?/g; let m; while ((m = re.exec(s))) if (!m[1] && !m[3] && !KEYWORD.has(m[2])) out.push(m[2]); return uniq(out); }
    function reads(e, out) {
        out = out || []; if (!e || typeof e !== 'object') return out; if (Array.isArray(e)) { e.forEach((x) => reads(x, out)); return out; }
        if (e.k === 'name') { out.push(e.v); return out; } if (e.k === 'native') { out.push(...nativeNames(e.src)); return out; }
        for (const k of Object.keys(e)) if (k !== 'pos' && k !== 'ty' && k !== 'c') reads(e[k], out);
        return out;
    }
    const base = (e) => { while (e && e.k === 'index') e = e.o; return isName(e) ? e.v : null; };
    // 一個運算式裡被就地修改的容器
    function mutated(e, out) { out = out || []; if (!e || typeof e !== 'object') return out; if (Array.isArray(e)) { e.forEach((x) => mutated(x, out)); return out; } if (e.k === 'call' && MUTATE.test(e.op || '')) { const b = base(e.args[0]); if (b) out.push(b); } for (const k of Object.keys(e)) if (k !== 'pos' && k !== 'ty') mutated(e[k], out); return out; }
    // 一個敘述自己（不含子區塊）寫了哪些、讀了哪些；self＝新的值還要看舊的值
    function effect(s) {
        if (s.k === 'assign' || s.k === 'aug') {
            const b = base(s.to), whole = isName(s.to), w = (b ? [b] : []).concat(mutated(s.val)); const r = reads(s.val); if (!whole) reads(s.to, r); if (s.k === 'aug' || !whole) { if (b) r.push(b); }
            return { w: uniq(w), r: uniq(r) };
        }
        if (s.k === 'expr') { const w = uniq(mutated(s.e)); return { w, r: uniq(reads(s.e)) }; }
        if (s.k === 'native') { const r = nativeNames(s.src), m = /^\s*\*?\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\]|\.\w+|->\w+)*\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)/.exec(s.src || ''); return { w: m ? [m[1]] : [], r }; }
        if (s.k === 'ret' || s.k === 'raise') return { w: [], r: uniq(reads(s.val)) };
        return { w: [], r: [] };
    }
    const condOf = (s) => (s.k === 'if' || s.k === 'while' ? uniq(reads(s.cond)) : s.k === 'foreach' ? uniq(reads(s.iter)) : s.k === 'forrange' ? uniq(reads([s.from, s.to, s.step])) : []);
    const isAux = (s) => (s.k === 'native' && LOG.test(s.src || '')) || (s.k === 'expr' && s.e && s.e.k === 'native' && LOG.test(s.e.src || '')) || (s.k === 'expr' && s.e && s.e.k === 'call' && /^(io\.(print_err|eprint)|log\.)/.test(s.e.op || ''));
    const src = (s) => String(s.src || (s.e && s.e.src) || s.k).replace(/\s+/g, ' ').trim().slice(0, 160);
    const constant = (e) => !e || e.k === 'lit' || (e.k === 'un' && constant(e.e)) || ((e.k === 'list' || e.k === 'dict') && !(e.items || []).length);
    function calls(body, name) { let yes = false; (function walk(n) { if (yes || !n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walk); if (n.k === 'call' && !n.op && n.fn === name) { yes = true; return; } for (const k of Object.keys(n)) if (k !== 'pos' && k !== 'ty') walk(n[k]); })(body); return yes; }
    // 只在看輸入本身能不能用：跟 none／空／長度／常數比
    function checksInput(c, inputs) {
        if (!c) return false; if (c.k === 'logic') return checksInput(c.l, inputs) && checksInput(c.r, inputs); if (c.k === 'not') return checksInput(c.e, inputs);
        const plain = (e) => (isName(e) && inputs.has(e.v)) || (e.k === 'call' && e.op === 'coll.len' && isName(e.args[0]) && inputs.has(e.args[0].v));
        if (plain(c)) return true; return c.k === 'cmp' && ((plain(c.l) && constant(c.r)) || (plain(c.r) && constant(c.l)));
    }
    const noneCheck = (c) => !!c && ((c.k === 'not' && isName(c.e)) || (c.k === 'cmp' && [c.l, c.r].some((e) => e && e.k === 'lit' && e.t === 'none')));

    function split(f) {
        const guards = [], aux = [], unread = [], inputs = new Set((f.params || []).map((p) => p.name)), recursive = calls(f.body, f.name);
        // ── 1. 安全檢查與紀錄輸出分開記，主要行為留下 ──
        let worked = false;   // 已經開始做事（進過迴圈）之後的提早回傳是演算法的一部分
        function guard(s, depth) {
            if (s.k === 'native' && ASSERT.test(s.src || '')) return { line: line(s), kind: 'assert', on: nativeNames(s.src), changesResult: false };
            if (s.k !== 'if' || (s.else || []).length) return null; const then = (s.then || []).filter((x) => !isAux(x) && x.k !== 'pass' && x.k !== 'comment'); if (then.length !== 1) return null;
            const t = then[0], on = uniq(reads(s.cond));
            if (t.k === 'raise') return { line: line(s), kind: 'raise', on, changesResult: true };
            if (t.k === 'ret' && constant(t.val) && !depth && !worked && !recursive && checksInput(s.cond, inputs)) return { line: line(s), kind: 'early-return', on, changesResult: true };
            if (t.k === 'cont' && depth && noneCheck(s.cond)) return { line: line(s), kind: 'skip', on, changesResult: true };
            return null;
        }
        function strip(list, depth) {
            const out = [];
            for (const s of list || []) {
                if (s.k === 'comment') { out.push(s); continue; }
                const g = guard(s, depth); if (g) { guards.push(g); (s.then || []).filter(isAux).forEach((x) => aux.push({ line: line(x), src: src(x) })); continue; }
                if (isAux(s)) { aux.push({ line: line(s), src: src(s) }); continue; }
                if (s.k === 'native') unread.push({ line: line(s), src: src(s) });
                const o = Object.assign({}, s); for (const k of KIDS) if (Array.isArray(o[k])) o[k] = strip(o[k], depth + (LOOP[s.k] ? 1 : 0));
                if (LOOP[s.k]) worked = true; out.push(o);
            }
            return out;
        }
        const main = Object.assign({}, f, { body: strip(f.body, 0) });

        // ── 2. 迴圈裡的狀態與它們的相依 ──
        const dep = new Map(), where = new Map(), lines = new Map(), defs = new Map(), loopOf = new Map(), loopVars = new Set(), exits = [], native = new Set();
        const link = (a, b) => { if (!dep.has(a)) dep.set(a, new Set()); dep.get(a).add(b); }, put = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
        (function walk(list, ctl, loops) {
            for (const s of list || []) {
                const inner = LOOP[s.k] ? loops.concat([s]) : loops, c = condOf(s);
                if (loops.length || LOOP[s.k]) {
                    const e = effect(s); for (const w of e.w) { put(where, w, loops[loops.length - 1]); put(lines, w, line(s)); if (!defs.has(w)) defs.set(w, []); defs.get(w).push({ s, cond: ctl.length > 0 && ctl[ctl.length - 1].k === 'if' }); loops.forEach((l) => put(loopOf, w, l)); e.r.forEach((r) => link(w, r)); ctl.forEach((x) => condOf(x).forEach((r) => link(w, r))); }
                    if (s.k === 'native') e.r.concat(e.w).forEach((x) => native.add(x));
                    if (s.k === 'foreach' || s.k === 'forrange') { loopVars.add(s.var); condOf(s).forEach((r) => link(s.var, r)); }
                    if (loops.length && /^(brk|cont|ret)$/.test(s.k)) exits.push({ loop: loops[loops.length - 1], loops, on: uniq([].concat(...ctl.filter((x) => x.k === 'if').map(condOf))), kind: s.k, line: line(s) });
                }
                for (const k of KIDS) if (Array.isArray(s[k])) walk(s[k], ctl.concat([s]), inner);
            }
        })(main.body, [], []);
        // 提早離開迴圈：迴圈裡每個狀態都受那個條件影響
        for (const [v, ls] of loopOf) for (const x of exits) if (ls.has(x.loop)) x.on.forEach((r) => link(v, r));
        // foreach 的變數也可能拆自容器；沒在迴圈裡寫過的名稱都是輸入，不進圖
        const nodes = Array.from(where.keys()).filter((v) => !loopVars.has(v)), known = new Set(nodes), comp = new Map(), comps = [];
        { // Tarjan
            let n = 0; const idx = new Map(), low = new Map(), st = [], on = new Set();
            const go = (v) => { idx.set(v, n); low.set(v, n++); st.push(v); on.add(v); for (const w of dep.get(v) || []) { if (!known.has(w)) continue; if (!idx.has(w)) { go(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w))); } if (low.get(v) === idx.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); comp.set(w, comps.length); } while (w !== v); comps.push(c); } };
            nodes.forEach((v) => { if (!idx.has(v)) go(v); });
        }
        const readIn = (list, v, skip) => { let yes = false; (function walk(l) { for (const s of l || []) { if (yes || s === skip) continue; const e = effect(s); if (e.r.includes(v) || condOf(s).includes(v)) { yes = true; return; } for (const k of KIDS) if (Array.isArray(s[k])) walk(s[k]); } })(list); return yes; };
        const outermost = (v) => Array.from(loopOf.get(v) || []).filter((l) => main.body.includes(l));
        // 狀態：新值看舊值（或互相看），或有條件地留到迴圈之後（例如記住最後一個符合的）
        const isState = (c) => c.length > 1 || (dep.get(c[0]) || new Set()).has(c[0]) || (defs.get(c[0]).some((d) => d.cond) && outermost(c[0]).some((l) => readIn(main.body.slice(main.body.indexOf(l) + 1), c[0])));
        const streams = []; const ofVar = new Map();
        comps.forEach((c) => { if (!isState(c)) return; const id = streams.length + 1, vars = c.slice().sort((a, b) => Math.min(...lines.get(a)) - Math.min(...lines.get(b)) || (a < b ? -1 : 1)); streams.push({ id, vars, role: 'compute' }); c.forEach((v) => ofVar.set(v, id)); });
        // 只加減常數、拿來當條件或索引的是迴圈的位置，不是演算法
        const step = (d, v) => { const s = d.s, lit = (e) => e && e.k === 'lit'; return (s.k === 'aug' && lit(s.val)) || (s.k === 'assign' && s.val && s.val.k === 'bin' && /^[-+]$/.test(s.val.op) && isName(s.val.l) && s.val.l.v === v && lit(s.val.r)); };
        const conds = new Set(), indexes = new Set();
        (function walk(n) { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walk); if (n.k === 'while') reads(n.cond).forEach((v) => conds.add(v)); if (n.k === 'index') reads(n.i).forEach((v) => indexes.add(v)); if (n.k === 'call' && n.op === 'str.char_at') reads(n.args[1]).forEach((v) => indexes.add(v)); for (const k of Object.keys(n)) if (k !== 'pos' && k !== 'ty') walk(n[k]); })(main.body);
        for (const s of streams) if (s.vars.length === 1 && conds.has(s.vars[0]) && indexes.has(s.vars[0]) && defs.get(s.vars[0]).every((d) => step(d, s.vars[0]))) s.role = 'index';
        if (!streams.some((s) => s.role === 'compute')) streams.forEach((s) => { s.role = 'compute'; });
        // 從一組名稱往回走得到的所有名稱
        const closure = (vars) => { const seen = new Set(vars), q = vars.slice(); while (q.length) for (const w of dep.get(q.pop()) || []) if (!seen.has(w)) { seen.add(w); q.push(w); } return seen; };
        const reach = new Map(streams.map((s) => [s.id, closure(s.vars)]));
        const chained = []; for (const a of streams) { a.feeds = []; for (const b of streams) if (a !== b && a.role === 'compute' && b.role === 'compute' && a.vars.some((v) => reach.get(b.id).has(v))) { a.feeds.push(b.id); chained.push({ from: a.id, to: b.id }); } }
        const compute = streams.filter((s) => s.role === 'compute'), linked = (a, b) => a.feeds.includes(b.id) || b.feeds.includes(a.id);
        const loopSet = (s) => new Set([].concat(...s.vars.map((v) => Array.from(where.get(v)).filter(Boolean))));
        const allLoops = uniq([].concat(...compute.map((s) => Array.from(loopSet(s))))), mixed = [];
        for (const l of allLoops) { const here = compute.filter((s) => loopSet(s).has(l)), apart = here.filter((a) => here.some((b) => a !== b && !linked(a, b))); if (apart.length > 1) mixed.push({ loop: line(l), streams: apart.map((s) => s.id) }); }
        // 算一次、用很多次：不是狀態、有實際運算、被兩條以上資料流直接或經由其他中間值用到
        const shared = [];
        for (const v of nodes) { if (ofVar.has(v)) continue; const d = defs.get(v)[0].s, work = d.k === 'assign' && d.val && !/^(name|lit|index)$/.test(d.val.k); if (!work) continue; const by = compute.filter((s) => reach.get(s.id).has(v)); if (by.length > 1) shared.push({ name: v, line: line(d), usedBy: by.map((s) => s.id) }); }
        const combine = []; (function () { const first = main.body.findIndex((s) => LOOP[s.k]); if (first < 0) return; main.body.slice(first + 1).forEach((s) => { if (LOOP[s.k]) return; const r = uniq(effect(s).r.concat(condOf(s))), by = compute.filter((x) => x.vars.some((v) => r.includes(v))); if (by.length > 1) combine.push({ line: line(s), streams: by.map((x) => x.id) }); }); })();

        // ── 3. 每條資料流單獨成為一個函式 ──
        const innerRet = exits.find((x) => x.kind === 'ret'), returned = []; main.body.forEach((s) => { if (s.k === 'ret') returned.push(...effect(s).r); else if (s.k === 'native' && /^\s*return\b/.test(s.src || '')) returned.push(...nativeNames(s.src)); });
        for (const s of compute) {
            s.lines = uniq([].concat(...s.vars.map((v) => Array.from(lines.get(v))))).sort((a, b) => a - b); s.loops = Array.from(loopSet(s)).map(line);
            s.result = s.vars.find((v) => returned.includes(v)) || s.vars.filter((v) => outermost(v).some((l) => readIn(main.body.slice(main.body.indexOf(l) + 1), v)))[0] || s.vars[0];
            const need = reach.get(s.id); const touched = Array.from(native).find((v) => need.has(v) && known.has(v));
            s.why = compute.length === 1 ? '只有一條資料流' : innerRet ? '第 ' + innerRet.line + ' 行在迴圈裡直接回傳，拆開會改變結果' : touched ? '「' + touched + '」經過讀不懂的敘述' : ''; s.separable = !s.why;
            if (!s.separable) continue;
            const all = closure(Array.from(need)); // 迴圈外的初值也要留：名稱在 all 裡、或初值運算用到的
            (function grow() { let more = false; (function walk(l) { for (const x of l || []) { const e = effect(x); if (e.w.some((v) => all.has(v))) for (const r of e.r) if (!all.has(r)) { all.add(r); more = true; } for (const k of KIDS) if (Array.isArray(x[k])) walk(x[k]); } })(main.body); if (more) grow(); })();
            const last = Math.max(...s.vars.map((v) => Math.max(...outermost(v).map((l) => main.body.indexOf(l)))));
            const keep = (list) => { const out = []; for (const x of list || []) { if (/^(brk|cont|raise)$/.test(x.k)) { out.push(x); continue; } if (LOOP[x.k] || x.k === 'if') { const o = Object.assign({}, x); for (const k of KIDS) if (Array.isArray(o[k])) o[k] = keep(o[k]); if (KIDS.some((k) => (o[k] || []).length)) { if (o.k !== 'if' && !(o.body || []).some((y) => !/^(brk|cont)$/.test(y.k))) continue; if (o.k === 'if' && !(o.then || []).length) o.then = [{ k: 'pass' }]; out.push(o); } continue; } if (effect(x).w.some((v) => all.has(v))) out.push(x); } return out; };
            s.func = Object.assign({}, f, { name: f.name + '_' + s.result, ret: undefined, doc: undefined, body: keep(main.body.slice(0, last + 1)).concat([{ k: 'ret', val: { k: 'name', v: s.result } }]) });
        }
        for (const s of streams) if (s.role === 'index') { s.lines = Array.from(lines.get(s.vars[0])).sort((a, b) => a - b); s.loops = Array.from(loopSet(s)).map(line); s.result = s.vars[0]; s.separable = false; s.why = '迴圈的位置'; }
        return { main, guards: guards.sort((a, b) => a.line - b.line), aux: aux.sort((a, b) => a.line - b.line), streams, shared, mixed, chained, combine, unread };
    }
    return { split, effect, reads };
});
