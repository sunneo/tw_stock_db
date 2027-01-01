/* Container libraries C programs use, for ext_c_containers: a call of one is the operation its API stands for; the library's own code is not
 * looked at. UMD: module.exports in node, self.SpeIrCLibs in the page.
 *   Lists    Vector, Stack, Queue, List of github.com/sunneo/libs; stb_ds arrays; klib kvec; utarray; GArray
 *   Tables   Hashtable and HashMap of sunneo/libs and GHashTable with string keys; stb_ds hm and sh maps
 * Refused by name, with the reason: what has no exact form here (ordered trees, heaps, intrusive lists, multimaps). */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.SpeIrCLibs = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const TYPES = { Vector: 'seq', Stack: 'seq', Queue: 'seq', List: 'seq', GArray: 'seq', UT_array: 'seq', Hashtable: 'map', HashMap: 'map', GHashTable: 'map' };
    const NOT = [[/^(bst|rbtree|rbt)_/i, 'an ordered tree has no exact form here'], [/^heap_/, 'a heap has no exact form here'], [/^(HASH_|TAILQ_|STAILQ_|SLIST_|LIST_|CIRCLEQ_|RB_)[A-Z_]*$/, 'an intrusive container (uthash, sys/queue) is not converted'], [/^(KHASH_|kh_)/, 'khash is not converted'], [/^string_(create|append|copy)/, 'a string object that is changed in place is not converted'], [/^(hashtbl_create|hashtbl_getkeyiter)$/, 'a table that holds several values for one key is not converted'], [/_(foreach|get_iter|setPopFunction)$|_iter_/, 'an iterator or callback of a library is not converted']];
    const STB = /^(arrput|arrpush|arrpop|arrlen|arrlenu|arrfree|arrins|arrlast|arrsetlen|arrdel|arrdelswap)$/, STBMAP = /^(sh|hm)(put|get|geti|len|lenu|free|del)$/, KV = /^kv_(init|push|pop|size|A|destroy)$/;

    const squash = (s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\s+/g, '');
    const all = (n, type, out) => { out = out || []; if (n.type === type) out.push(n); n.namedChildren.forEach((c) => all(c, type, out)); return out; };
    const named = (n) => n.namedChildren.filter((c) => c.type !== 'comment');
    const args = (c) => named(c.childForFieldName('arguments'));

    // what the program as a whole says about the libraries it uses
    function scan(tree, funs, no) {
        const info = { sizes: new Map(), arrays: new Set(), maps: new Set(), equal: new Set(), hidden: new Set() };
        const calls = all(tree, 'call_expression');
        calls.forEach((c) => {
            const f = c.childForFieldName('function').text; if (funs.has(f)) return;
            NOT.forEach(([re, why]) => { if (re.test(f)) no(why + ': ' + f, c); });
            const a = args(c);
            let m;
            if (STB.test(f) && a[0] && a[0].type === 'identifier') info.arrays.add(a[0].text);
            if (STBMAP.test(f) && a[0] && a[0].type === 'identifier') info.maps.add(a[0].text);
            const kind = { vector_create: 'Vector', stack_create: 'Stack', queue_create: 'Queue', list_create: 'List', g_array_new: 'GArray' }[f];
            if (kind) {
                const size = squash((kind === 'GArray' ? a[2] : a[0]).text); m = /^sizeof\((.+)\)$/.exec(size);
                if (!m) no('a library container whose element type is not written as sizeof(type)', c);
                if (info.sizes.has(kind) && info.sizes.get(kind) !== m[1]) no(kind + ' containers of two element types', c);
                info.sizes.set(kind, m[1]);
            }
            if (f === 'utarray_new') { const icd = /^&?(ut_int_icd|ut_str_icd)$/.exec(squash(a[1].text)); if (!icd) no('a utarray of records', c); const e = icd[1] === 'ut_int_icd' ? 'int' : 'char*'; if (info.sizes.has('UT_array') && info.sizes.get('UT_array') !== e) no('utarrays of two element types', c); info.sizes.set('UT_array', e); }
            // a table of the libraries is a dictionary only if its keys are compared as strings
            const eq = /^(hashtbl_new|hashmap_new)$/.test(f) ? a[1] : f === 'g_hash_table_new' ? a[1] : null;
            if (eq) {
                const hash = a[0].text.replace(/^&/, ''), name = eq.text.replace(/^&/, '');
                if (name !== 'g_str_equal') {
                    const g = funs.get(name);
                    if (!g || !/\{.*return(!strcmp\(.*\)|\(?strcmp\(.*\)==0\)?|0==strcmp\(.*\));\}$/.test(squash(g.node.text)) || /if|for|while/.test(squash(g.node.childForFieldName('body').text))) no('a table whose keys are not compared as strings', c);
                    info.hidden.add(name);
                }
                if (funs.has(hash)) info.hidden.add(hash);
            }
        });
        return info;
    }

    // the type a library name stands for; elem is filled in by the reader from `element`
    const kindOf = (name) => TYPES[name] || null;

    const isCall = (name) => /^(vector|stack|queue|list)_[a-z_]+$/.test(name) || /^(hashtbl|hashmap)_[a-z_]+$/.test(name) || /^utarray_/.test(name) || /^g_(array|hash_table)_/.test(name) || STB.test(name) || STBMAP.test(name) || KV.test(name) || /^G(INT|POINTER)_TO_(POINTER|INT)$/.test(name);

    // one call -> value, or { e: {k:'stmts', body} } for an operation that is several statements
    function call(name, a, node, H) {
        const { expr, coerce, op, lit, val, no, len, bin, cmp, mutate, VOID, INT, STR, BOOL } = H;
        const cont = (x, kind) => { const c = expr(x); if (!c.t || c.t.t !== kind) no(name + ' on this value', node); return c; };
        const list = () => cont(a[0], 'seq'), map = () => cont(a[0], 'map');
        // &x, &(int){5}, or a pointer to the value
        const given = (x, t) => {
            while (x.type === 'parenthesized_expression' || x.type === 'cast_expression') x = x.type === 'cast_expression' ? x.childForFieldName('value') : named(x)[0];
            if (x.type === 'pointer_expression' && x.text[0] === '&') {
                let v = x.childForFieldName('argument');
                if (v.type === 'compound_literal_expression') v = named(v.childForFieldName('value'))[0];
                return coerce(expr(v, t), t, node);
            }
            return no('an element passed to ' + name + ' that is not the address of a value', node);
        };
        const change = (c, e, t) => { mutate(c, node); return val(e, t || VOID); };
        const several = (c, body) => { mutate(c, node); return val({ k: 'stmts', body }, VOID); };
        const empty = (c) => cmp('==', len(c.e), lit('int', 0));
        const at = (c, i) => ({ k: 'index', o: c.e, i });
        const last = (c) => at(c, bin('-', len(c.e), lit('int', 1)));
        const popIf = (c) => ({ k: 'if', cond: cmp('>', len(c.e), lit('int', 0)), then: [{ k: 'expr', e: op('list.pop', c.e) }] });
        const clear = (c) => [{ k: 'while', cond: cmp('>', len(c.e), lit('int', 0)), body: [{ k: 'expr', e: op('list.pop', c.e) }] }];
        // the first element goes: turned round, the last one goes, turned back (in place, so everyone holding the list sees it)
        const popFront = (c) => ({ k: 'if', cond: cmp('>', len(c.e), lit('int', 0)), then: [{ k: 'expr', e: op('list.reverse', c.e) }, { k: 'expr', e: op('list.pop', c.e) }, { k: 'expr', e: op('list.reverse', c.e) }] });
        const index = (x) => coerce(expr(x), INT, node);

        let m = /^(vector|stack|queue|list)_(\w+)$/.exec(name);
        if (m) {
            const [, kind, what] = m;
            if (/^create$/.test(what)) return val(op('list.new'), H.libType(kind[0].toUpperCase() + kind.slice(1)));
            const c = list(), t = c.t.elem;
            if (what === 'size') return val(len(c.e), INT);
            if (what === 'empty') return val(empty(c), BOOL);
            if (what === 'delete') return val({ k: 'stmts', body: [] }, VOID);
            if (what === 'clear') return several(c, clear(c));
            if (what === 'push_back' || (what === 'push' && (kind === 'stack' || kind === 'queue'))) return change(c, op('list.append', c.e, given(a[1], t)));
            if (what === 'push_front') return change(c, op('list.insert', c.e, lit('int', 0), given(a[1], t)));
            if (what === 'pop_back' || (what === 'pop' && kind === 'stack')) return several(c, [popIf(c)]);
            if (what === 'pop_front' || (what === 'pop' && kind === 'queue')) return several(c, [popFront(c)]);
            // these answer the address of an element
            if (what === 'at') return val(at(c, index(a[1])), { t: 'at', of: t });
            if (what === 'back' || (what === 'top' && kind === 'stack')) return val(last(c), { t: 'at', of: t });
            if (what === 'front') return val(at(c, lit('int', 0)), { t: 'at', of: t });
            if (what === 'insert') return change(c, op('list.insert', c.e, index(a[1]), given(a[2], t)));
            return no('a library function that is not converted: ' + name, node);
        }
        m = /^(hashtbl|hashmap)_(\w+)$/.exec(name);
        if (m) {
            const what = m[2];
            if (what === 'new') return val(op('dict.new'), { t: 'map', key: STR, val: STR });
            const c = map();
            const key = () => coerce(expr(a[1]), c.t.key, node);
            if (what === 'put') return change(c, op('dict.put', c.e, key(), coerce(expr(a[2]), c.t.val, node)));
            if (what === 'get') return val(op('dict.get', c.e, key()), c.t.val);
            if (what === 'contains_key') return val(op('coll.contains', c.e, key()), BOOL);
            if (what === 'size') return val(len(c.e), INT);
            if (what === 'empty') return val(empty(c), BOOL);
            if (what === 'delete') return val({ k: 'stmts', body: [] }, VOID);
            if (what === 'remove') { const k = key(); return several(c, [{ k: 'if', cond: op('coll.contains', c.e, k), then: [{ k: 'expr', e: op('dict.delete', c.e, k) }] }]); }
            return no('a library function that is not converted: ' + name, node);
        }
        if (name === 'g_array_new') return val(op('list.new'), H.libType('GArray'));
        if (name === 'g_array_append_val') { const c = list(); return change(c, op('list.append', c.e, coerce(expr(a[1], c.t.elem), c.t.elem, node))); }
        if (name === 'g_array_index') { const c = list(); return val(at(c, index(a[2])), c.t.elem); }
        if (name === 'g_array_free') return val({ k: 'stmts', body: [] }, VOID);
        if (name === 'g_hash_table_new') { const strings = a[1].text.replace(/^&/, ''); return val(op('dict.new'), H.tableType(node, strings)); }
        if (/^G(INT)_TO_POINTER$/.test(name) || name === 'GPOINTER_TO_INT') return val(coerce(expr(a[0]), INT, node), INT);
        if (name === 'g_hash_table_insert') { const c = map(); return change(c, op('dict.put', c.e, coerce(expr(a[1]), c.t.key, node), coerce(expr(a[2]), c.t.val, node))); }
        if (name === 'g_hash_table_lookup') { const c = map(); return val(c.t.val.t === 'int' ? op('dict.get_default', c.e, coerce(expr(a[1]), c.t.key, node), lit('int', 0)) : op('dict.get', c.e, coerce(expr(a[1]), c.t.key, node)), c.t.val); }
        if (name === 'g_hash_table_contains') { const c = map(); return val(op('coll.contains', c.e, coerce(expr(a[1]), c.t.key, node)), BOOL); }
        if (name === 'g_hash_table_size') { const c = map(); return val(len(c.e), INT); }
        if (name === 'g_hash_table_destroy') return val({ k: 'stmts', body: [] }, VOID);
        if (name === 'utarray_new') { const c = list(); return val({ k: 'stmts', body: H.isFresh(c) ? [] : clear(c) }, VOID); }
        if (name === 'utarray_push_back') { const c = list(); return change(c, op('list.append', c.e, given(a[1], c.t.elem))); }
        if (name === 'utarray_pop_back') { const c = list(); return change(c, op('list.pop', c.e)); }
        if (name === 'utarray_len') { const c = list(); return val(len(c.e), INT); }
        if (name === 'utarray_eltptr') { const c = list(); return val(at(c, index(a[1])), { t: 'at', of: c.t.elem }); }
        if (name === 'utarray_clear') { const c = list(); return several(c, clear(c)); }
        if (name === 'utarray_free') return val({ k: 'stmts', body: [] }, VOID);
        if (/^arr|^kv_/.test(name)) {
            if (name === 'kv_push') { const c = cont(a[1], 'seq'); H.growing(c, node); return change(c, op('list.append', c.e, coerce(expr(a[2], c.t.elem), c.t.elem, node))); }
            if (name === 'kv_init') { const c = list(); return val({ k: 'stmts', body: H.isFresh(c) ? [] : clear(c) }, VOID); }
            const c = list(), t = c.t.elem;
            if (name === 'arrput' || name === 'arrpush') { H.growing(c, node); return change(c, op('list.append', c.e, coerce(expr(a[1], t), t, node))); }
            if (name === 'arrpop') return change(c, op('list.pop', c.e), t);
            if (name === 'kv_pop') return change(c, op('list.pop', c.e), t);
            if (name === 'arrlen' || name === 'arrlenu' || name === 'kv_size') return val(len(c.e), INT);
            if (name === 'arrlast') return val(last(c), t);
            if (name === 'kv_A') return val(at(c, index(a[1])), t);
            if (name === 'arrins') { H.growing(c, node); return change(c, op('list.insert', c.e, index(a[1]), coerce(expr(a[2], t), t, node))); }
            if (name === 'arrfree' || name === 'kv_destroy') return val({ k: 'stmts', body: [] }, VOID);
        }
        m = STBMAP.exec(name);
        if (m) {
            const what = m[2], c = map(), key = () => coerce(expr(a[1]), c.t.key, node);
            if (what === 'put') { H.growing(c, node); return change(c, op('dict.put', c.e, key(), coerce(expr(a[2]), c.t.val, node))); }
            // a key that is not there answers zero
            if (what === 'get') return val(op('dict.get_default', c.e, key(), c.t.val.t === 'int' ? lit('int', 0) : c.t.val.t === 'float' ? lit('float', '0.0') : no('a missing key answers NULL here', node)), c.t.val);
            if (what === 'geti') return val(key(), { t: 'found', in: c });
            if (what === 'len' || what === 'lenu') return val(len(c.e), INT);
            if (what === 'free') return val({ k: 'stmts', body: [] }, VOID);
            if (what === 'del') { H.unordered(c); const k = key(); return several(c, [{ k: 'if', cond: op('coll.contains', c.e, k), then: [{ k: 'expr', e: op('dict.delete', c.e, k) }] }]); }
        }
        return no('a library function that is not converted: ' + name, node);
    }

    return { scan, kindOf, isCall, call };
});
