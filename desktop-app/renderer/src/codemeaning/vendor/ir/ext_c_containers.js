/* C with containers written by hand (and the C that ext_c writes) -> core IR. UMD: module.exports in node, self.SpeIrCRead in the page (load
 * after ir_core, ext_c, ext_c_libs and ext_c_chain).
 *   read(rootNode) -> { ir } | { refused: why, containers: true|false }
 * A struct that holds data and a count is a native list, dict or set. Nothing is decided by names: every statement of every function is
 * translated with the struct seen as the native container (count = len, data[count++] = x is an append, data[--count] is a pop, a search over the
 * keys is "in"), and a function that is nothing but one such operation disappears into its callers. A function that does more keeps its body, so it
 * behaves as written. A statement with no exact meaning on a native container refuses the whole program.
 * What only guards C itself is left out: tests for a container that is NULL, asserts, locks, text to stderr, DEBUG blocks, memory failures.
 * A test that changes what the program does (a full stack that says so, a bounds check that answers -1) is kept and translated.
 * Container libraries are mapped by their API (ext_c_libs).
 * The runtime functions ext_c writes (Vec_*, Map_*, Set_*, str_*) are taken for their operation only when their text is what ext_c would write. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ext_c.js'), require('./ext_c_libs.js'), require('./ext_c_chain.js')); else root.SpeIrCRead = factory(root.FaIr, root.SpeIrC, root.SpeIrCLibs, root.SpeIrCChain); })(typeof self !== 'undefined' ? self : this, function (IR, CW, LIB, CHAIN) {
    'use strict';
    const T = IR.T;
    class Refused extends Error {}
    const no = (why, n) => { throw new Refused(why + (n && n.startPosition ? ' (line ' + (n.startPosition.row + 1) + ')' : '')); };

    // ---------- tree helpers ----------
    const F = (n, k) => n.childForFieldName(k);
    const named = (n) => n.namedChildren.filter((c) => c.type !== 'comment');
    function unparen(n) { while (n && n.type === 'parenthesized_expression') n = named(n)[0]; return n; }
    function all(n, type, out) { out = out || []; if (n.type === type) out.push(n); n.namedChildren.forEach((c) => all(c, type, out)); return out; }
    const squash = (s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\s+/g, '');
    const opOf = (n) => { const o = F(n, 'operator'); return o ? o.text : n.children.filter((c) => !c.isNamed())[0].text; };
    function declName(d) { while (d && d.type !== 'identifier' && d.type !== 'field_identifier' && d.type !== 'type_identifier') d = F(d, 'declarator') || named(d)[0]; return d ? d.text : ''; }
    function declShape(d) { // pointer stars and array sizes around a declarator
        let stars = 0, array = null, fn = false;
        while (d && d.type !== 'identifier' && d.type !== 'field_identifier' && d.type !== 'type_identifier') {
            if (d.type === 'pointer_declarator' || d.type === 'abstract_pointer_declarator') stars++;
            else if (d.type === 'array_declarator') { if (array) no('arrays of two dimensions', d); array = { size: F(d, 'size') }; }
            else if (d.type === 'function_declarator') fn = true;
            d = F(d, 'declarator') || named(d).filter((c) => /declarator|identifier/.test(c.type))[0];
        }
        return { stars, array, fn };
    }
    const unescape = (s) => s.replace(/\\([0-7]{1,3}|x[0-9a-fA-F]+|[\s\S])/g, (m, u) => {
        if (/^[0-7]+$/.test(u)) return String.fromCharCode(parseInt(u, 8));
        if (u[0] === 'x') return String.fromCharCode(parseInt(u.slice(1), 16));
        return { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '?': '?', b: '\b', f: '\f', v: '\v', a: '\x07' }[u] || u;
    });

    // ---------- types ----------
    const INT = { t: 'int' }, FLOAT = { t: 'float' }, STR = { t: 'str' }, BOOL = { t: 'bool' }, VOID = { t: 'void' };
    const isCont = (t) => t && (t.t === 'seq' || t.t === 'map');
    const irTy = (t) => {
        if (!t) return T.unknown;
        if (t.t === 'seq') return { t: 'list', a: [irTy(t.elem)], _r: t.r };
        if (t.t === 'map') return t.set ? { t: 'set', a: [irTy(t.key)], _r: t.r } : { t: 'dict', a: [irTy(t.key), irTy(t.val)], _r: t.r };
        return T[t.t] || T.unknown;
    };
    const sameTy = (a, b) => a && b && a.t === b.t && (a.t !== 'seq' || sameTy(a.elem, b.elem)) && (a.t !== 'map' || (sameTy(a.key, b.key) && (a.set || sameTy(a.val, b.val))));

    const lit = (t, v) => ({ k: 'lit', t, v: String(v) });
    const nm = (v, t) => ({ k: 'name', v, ty: irTy(t) });
    const op = (id, ...args) => ({ k: 'call', op: id, args });
    const bin = (o, l, r) => ({ k: 'bin', op: o, l, r });
    const cmp = (o, l, r) => ({ k: 'cmp', op: o, l, r });
    const len = (x) => op('coll.len', x);
    const val = (e, t) => ({ e, t });
    const plus = (e, c) => (c === 0 ? e : bin(c > 0 ? '+' : '-', e, lit('int', Math.abs(c))));

    const RESERVED = new Set(('False None True and as assert async await def del elif except finally from global in is lambda nonlocal not or pass raise with yield match type len list dict set str int float bool range input print map sum min max sorted open iter next id abs pow round ord chr tuple object super property filter zip any all format hash vars dir bytes slice ' +
        'abstract arguments boolean byte catch class constructor delete export extends final finally function implements import instanceof interface let native new null package private protected public super synchronized this throw throws transient try typeof var with yield string namespace using virtual template operator lock base event out ref params is as object decimal foreach checked sealed readonly stackalloc fixed delegate explicit implicit internal override unsafe ' +
        'and_eq bitand bitor compl mutable friend inline typename export not_eq or_eq xor std begin end self then until unless elsif module next redo retry undef ensure rescue rand require Math String Integer Number Boolean Array Object Map Set List console process System Main').split(/\s+/));
    const pyName = (n) => (RESERVED.has(n) ? n + '_' : n);

    // ---------- the runtime ext_c writes ----------
    const mangled = (s) => { // 'Vec_int', 'Map_str_Vec_int', 'Set_str' -> type
        const parts = s.split('_'); let i = 0;
        const one = () => { const p = parts[i++]; if (p === 'Vec') return { t: 'seq', elem: one() }; if (p === 'Map') { const key = one(); return { t: 'map', key, val: one() }; } if (p === 'Set') return { t: 'map', set: true, key: one() }; return { int: INT, float: FLOAT, bool: BOOL, str: STR }[p] || null; };
        const t = one(); const ok = (x) => x && (x.t !== 'seq' || ok(x.elem)) && (x.t !== 'map' || (ok(x.key) && (x.set || ok(x.val))));
        return i === parts.length && isCont(t) && ok(t) ? t : null;
    };

    // ---------- structs ----------
    function baseType(typeNode, structs, typedefs) {
        const text = typeNode.text.replace(/\s+/g, ' ').trim();
        const tag = text.replace(/^(const |static )*(struct )?/, '');
        if (LIB.kindOf(tag) && !structs.has(tag) && !structs.has('struct ' + tag) && !typedefs.has(tag) && !F(typeNode, 'body')) return { lib: tag };
        if (typeNode.type === 'macro_type_specifier' && F(typeNode, 'name').text === 'kvec_t') return { kvec: baseType(F(typeNode, 'type').childForFieldName('type'), structs, typedefs) };
        if (typeNode.type === 'struct_specifier') { const n = F(typeNode, 'name'); const key = n ? 'struct ' + n.text : null; if (key && structs.has(key)) return { struct: structs.get(key) }; const m = n && mangled(n.text); if (m) return m; no('a struct that is not a container: ' + text.slice(0, 60), typeNode); }
        if (/\bunsigned\b|\buint/.test(text)) no('unsigned arithmetic', typeNode);
        const s = text.replace(/\b(const|static|extern|signed|inline|volatile|register)\b/g, '').replace(/\s+/g, '');
        if (/^(int|long|short|longint|longlong|longlongint|shortint|size_t|ssize_t|int(8|16|32|64)_t)$/.test(s)) return s === 'size_t' ? { t: 'int', size: true } : INT;
        if (s === 'double' || s === 'float' || s === 'longdouble') return FLOAT;
        if (s === 'bool' || s === '_Bool') return BOOL;
        if (s === 'void') return VOID;
        if (s === 'char') return { t: 'char' };
        if (structs.has(s)) return { struct: structs.get(s) };
        if (typedefs.has(s)) return typedefs.get(s);
        const m = mangled(s); if (m) return m;
        return no('a type that is not supported: ' + text.slice(0, 60), typeNode);
    }

    // #ifdef DEBUG and the like, not defined by the program itself: the part a normal build has
    function debugBlock(c, tree) {
        const name = c.childForFieldName('name');
        if (c.type !== 'preproc_ifdef' || !name || !/^_*(DEBUG|TRACE|VERBOSE|DBG)\w*$/.test(name.text) || all(tree, 'preproc_def').some((d) => F(d, 'name').text === name.text)) no('conditional compilation', c);
        const rest = named(c).filter((x) => x.startIndex !== name.startIndex), alt = rest.filter((x) => x.type === 'preproc_else' || x.type === 'preproc_elif')[0];
        if (alt && alt.type === 'preproc_elif') no('conditional compilation', c);
        if (/^#\s*ifndef/.test(c.text)) return rest.filter((x) => x !== alt);
        return alt ? named(alt) : [];
    }

    function read(tree) {
        let containers = false;
        try { return { ir: translate(tree, (v) => { containers = v; }) }; }
        catch (e) { if (!(e instanceof Refused)) { return { refused: 'the C reader failed: ' + e.message, containers }; } return { refused: e.message, containers }; }
    }

    function translate(tree, found) {
        const hasStruct = all(tree, 'struct_specifier').some((s) => F(s, 'body')); found(hasStruct);
        if (tree.hasError && tree.hasError()) no('syntax errors');
        const structs = new Map(), typedefs = new Map(), consts = new Map(), funs = new Map(), runtime = new Map(), structNodes = [], globalDecls = [];

        // ----- top level -----
        const top = [];
        const flat = (n) => named(n).forEach((c) => { if (/^preproc_(if|ifdef)$/.test(c.type)) { debugBlock(c, tree).forEach((x) => { if (x.type === 'preproc_else') flat(x); else top.push(x); }); return; } top.push(c); });
        flat(tree);
        top.forEach((c) => {
            if (c.type !== 'function_definition') return;
            let d = F(c, 'declarator'); while (d && d.type !== 'function_declarator') d = F(d, 'declarator') || named(d)[0];
            if (!d) no('a function declaration that is not supported', c);
            const name = declName(F(d, 'declarator'));
            funs.set(name, { name, node: c, decl: d });
        });
        // the runtime ext_c writes: recognised by its exact text
        recogniseRuntime(funs, runtime);
        if (runtime.size) found(true);
        runtime.forEach((v, name) => funs.delete(name));
        const libs = LIB.scan(tree, funs, (why, at) => { found(true); no(why, at); });
        libs.hidden.forEach((name) => funs.delete(name));
        if (all(tree, 'call_expression').some((c) => { const n = F(c, 'function').text; return !funs.has(n) && LIB.isCall(n); })) found(true);
        const ELEM = { int: INT, long: INT, longlong: INT, size_t: INT, double: FLOAT, float: FLOAT, 'char*': STR, 'constchar*': STR, bool: BOOL };
        const elemOf = (text, at) => ELEM[text] || no('a library container of ' + text, at);
        const libType = (kind, at) => {
            if (kind === 'Hashtable' || kind === 'HashMap') return { t: 'map', key: STR, val: STR, r: 'lib' };
            if (kind === 'GHashTable') return { t: 'map', key: STR, val: /GINT_TO_POINTER/.test(tree.text) ? INT : STR, r: 'lib' };
            const size = libs.sizes.get(kind); if (!size) no('the element type of a ' + kind + ' is not written (sizeof)', at);
            return { t: 'seq', elem: elemOf(size, at) };
        };
        const declareStruct = (keys, spec, line) => { const s = { keys, body: F(spec, 'body'), name: keys[keys.length - 1].replace(/^struct /, ''), line }; keys.forEach((k) => structs.set(k, s)); structNodes.push(s); };
        const isRuntimeName = (n) => runtime.size > 0 && (n === 'mem_head' || mangled(n) || (/_entry$/.test(n) && mangled(n.slice(0, -6))));
        top.forEach((c) => {
            if (c.type === 'type_definition') {
                const spec = F(c, 'type'), name = declName(F(c, 'declarator')), shape = declShape(F(c, 'declarator'));
                if (isRuntimeName(name)) return;
                if (spec.type === 'struct_specifier' && F(spec, 'body')) { if (shape.stars || shape.array) no('a typedef of a pointer to a struct', c); const tag = F(spec, 'name'); declareStruct((tag ? ['struct ' + tag.text] : []).concat(name), spec, c); return; }
                if (spec.type === 'struct_specifier' && F(spec, 'name') && !shape.stars) { const tag = 'struct ' + F(spec, 'name').text; structs.set(name, { alias: tag }); return; }
                if (shape.stars === 0 && !shape.array && !shape.fn) { typedefs.set(name, baseType(spec, structs, typedefs)); return; }
                no('a typedef that is not supported: ' + name, c);
            } else if (c.type === 'struct_specifier' && F(c, 'body')) { declareStruct(['struct ' + F(c, 'name').text], c, c); }
            else if (c.type === 'enum_specifier' || c.type === 'union_specifier') no('enum and union are not supported', c);
        });
        structs.forEach((s, k) => { if (s.alias) { const to = structs.get(s.alias); if (!to) no('an incomplete struct: ' + s.alias); structs.set(k, to); } });
        top.forEach((c) => {
            if (c.type === 'preproc_def') {
                const n = F(c, 'name').text, v = F(c, 'value') ? F(c, 'value').text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/, '').trim() : '';
                if (/^\(?-?\d+(LL|L)?\)?$/.test(v)) consts.set(n, val(lit('int', v.replace(/[()L]/g, '')), INT));
                else if (/^"(\\.|[^"\\])*"$/.test(v)) consts.set(n, val(lit('str', unescape(v.slice(1, -1))), STR));
                else if (v) consts.set(n, null);
            } else if (c.type === 'preproc_function_def') no('function-like macros', c);
            else if (c.type === 'declaration') globalDecls.push(c);
        });
        globalDecls.forEach((c) => {
            if (all(c, 'function_declarator').length) return;
            const q = c.text.replace(/\s+/g, ' ');
            if (/^static mem_head|^static size_t mem_count, mem_room;/.test(q)) return;
            const ds = named(c).filter((d) => d.type === 'init_declarator');
            if (!/\bconst\b/.test(q.split('=')[0]) || !ds.length) no('a global variable that is not a constant', c);
            ds.forEach((d) => { const v = unparen(F(d, 'value')); const t = declShape(F(d, 'declarator')); const name = declName(F(d, 'declarator')); const neg = v.type === 'unary_expression' && opOf(v) === '-'; const x = neg ? F(v, 'argument') : v; if (t.array) no('a global array', c); if (x.type === 'number_literal') { const s = x.text.replace(/[uUlLfF]+$/, ''); consts.set(name, val(lit(/[.eE]/.test(s) ? 'float' : 'int', (neg ? '-' : '') + s), /[.eE]/.test(s) ? FLOAT : INT)); } else if (x.type === 'string_literal') consts.set(name, val(lit('str', unescape(x.text.slice(1, -1))), STR)); else no('a global constant that is not written out', c); });
        });

        // ----- which container each struct is -----
        // hash tables with chains first: their entries point at each other
        const chains = CHAIN.find(structs, funs, tree, no), roles = new Map();
        const scalar = { int: INT, str: STR, float: FLOAT };
        chains.forEach((h) => {
            h.table.repr = { id: h.table.name, counter: h.count, cap: null, off: 0, fields: [], type: { t: 'map', key: scalar[h.keyType], val: scalar[h.valType], r: h.table.name } };
            h.node.repr = null; h.node.entry = true;
            h.roles.forEach((role, name) => { roles.set(name, role); });
        });
        // the hash itself is how the table works inside, not what the program does
        if (chains.length) [...funs.keys()].forEach((name) => {
            if (roles.has(name)) return;
            const calls = all(tree, 'call_expression').filter((c) => F(c, 'function').text === name);
            const inside = (c) => { for (let p = c; p; p = p.parent) if (p.type === 'function_definition') return [...roles.keys()].some((r) => funs.get(r).node.startIndex === p.startIndex); return false; };
            const g = funs.get(name);
            if (calls.length && calls.every(inside) && !all(g.node, 'call_expression').some((c) => !/^(strlen|tolower|toupper)$/.test(F(c, 'function').text))) funs.delete(name);
        });
        structNodes.forEach((s) => describe(s, structs, typedefs, funs, tree, consts));
        const reprs = structNodes.map((s) => s.repr).filter(Boolean);
        const typeOfStruct = (s, at) => { if (s.entry && !s.repr) no('a pair struct used outside its container: ' + s.name, at); if (!s.repr) no('a struct that is not a container: ' + s.name, at); return s.repr.type; };

        const pointers = (shape) => (shape.array ? -1 : shape.stars);
        function ctype(typeNode, declarator, param) {
            const shape = declarator ? declShape(declarator) : { stars: 0, array: null }, called = declarator ? declName(declarator) : '';
            // stb_ds: a struct with key and value that sh*/hm* work on, and a plain pointer that arr* work on
            if (typeNode.type === 'struct_specifier' && F(typeNode, 'body') && libs.maps.has(called) && shape.stars === 1) {
                const e = entryOf({ body: F(typeNode, 'body'), name: called }, structs, typedefs);
                if (e.fields[0].name !== 'key' || e.fields[1].name !== 'value') no('a table entry without key and value', typeNode);
                return { type: { t: 'map', key: e.fields[0].type, val: e.fields[1].type, r: 'stb ' + called }, byValue: false, lib: true };
            }
            const base = baseType(typeNode, structs, typedefs);
            if (base.lib) { if (pointers(shape) !== 1) no('a library container that is not held by pointer', typeNode); return { type: libType(base.lib, typeNode), byValue: false, lib: true }; }
            if (base.kvec) return { type: { t: 'seq', elem: base.kvec.t === 'int' ? INT : base.kvec }, byValue: shape.stars === 0, lib: true };
            if (libs.arrays.has(called) && shape.stars && !shape.array) { const t = base.t === 'char' && shape.stars === 2 ? STR : shape.stars === 1 && base.t !== 'char' ? base : no('an array of these', typeNode); return { type: { t: 'seq', elem: t.t === 'int' ? INT : t }, byValue: false, lib: true }; }
            if (shape.fn) no('function pointers', declarator);
            let stars = shape.stars, t = base;
            if (base.t === 'char') { if (stars < 1) { if (shape.array) no('a char array', typeNode); return { type: t, byValue: true }; } stars--; t = STR; }
            if (base.struct) { t = typeOfStruct(base.struct, typeNode); if (stars > 1) no('a pointer to a pointer to a container', typeNode); if (shape.array) no('an array of containers', typeNode); return { type: t, byValue: stars === 0 }; }
            if (isCont(base)) { if (stars !== 1) no('a runtime container that is not held by pointer', typeNode); return { type: base, byValue: false }; }
            if (shape.array) { if (stars) no('an array of pointers', typeNode); return { type: { t: 'seq', elem: t }, array: shape.array, byValue: false }; }
            if (stars === 1 && param) return { type: { t: 'seq', elem: t }, byValue: false };
            if (stars) no('a pointer that is not a container or a string', typeNode);
            return { type: t, byValue: true };
        }

        // ----- signatures -----
        roles.forEach((role, name) => { funs.get(name).chain = role; });
        funs.forEach((f) => {
            let d = F(f.node, 'declarator'), stars = 0; while (d !== f.decl && d.type === 'pointer_declarator') { stars++; d = F(d, 'declarator'); }
            const typeNode = F(f.node, 'type'), base = baseType(typeNode, structs, typedefs);
            if (base.lib) { if (stars !== 1) no('a library container returned by value', f.node); f.ret = libType(base.lib, typeNode); }
            else if (base.struct) f.ret = typeOfStruct(base.struct, typeNode);
            else if (isCont(base)) f.ret = base;
            else if (base.t === 'char') { if (stars !== 1) no('a function returning a char', f.node); f.ret = STR; }
            else if (stars) no('a function returning a pointer: ' + f.name, f.node);
            else f.ret = base;
            f.params = named(F(f.decl, 'parameters')).filter((p) => !(p.type === 'parameter_declaration' && p.text === 'void')).map((p) => {
                if (p.type !== 'parameter_declaration') no('variable arguments', p);
                const pd = F(p, 'declarator'); if (!pd) no('an unnamed parameter', p);
                if (f.name === 'main') return { name: declName(pd), unused: true };
                const c = ctype(F(p, 'type'), pd, true);
                return { name: declName(pd), type: c.type, byValue: isCont(c.type) && c.byValue };
            });
            f.py = pyName(f.name);
        });
        boolReturns(funs);
        funs.forEach((f) => { if (f.chain && f.chain.kind === 'has') f.ret = BOOL; });

        // ----- bodies -----
        const world = { structs, typedefs, consts, funs, runtime, libs, libType, ctype, typeOfStruct, reprs, facts: { unordered: new Set(), iterated: new Set() } };
        // a function's effect on its callers, known before they are translated
        effects(world);
        const order = [...funs.values()];
        const out = order.map((f) => functionIR(f, world));
        reprs.forEach((r) => { if (world.facts.unordered.has(r) && world.facts.iterated.has(r)) no('a removal that moves the last entry into the gap, in a table that is also walked in order'); });
        const main = out.filter((f) => f.name === 'main')[0];
        if (!main) no('no main function');
        const ir = IR.mod({ src: { lang: 'c' }, name: 'Module', body: out, entry: 'main' });
        searches(ir);
        inline(ir, order);
        sets(ir);
        strip(ir);
        return ir;
    }

    // ---------- runtime recognition ----------
    function recogniseRuntime(funs, runtime) {
        const STRS = ['str_copy', 'str_concat', 'str_repeat', 'str_len', 'str_offset', 'str_ord_at', 'str_code_at', 'str_ord', 'str_from_code', 'str_at', 'str_slice', 'str_find', 'str_starts_with', 'str_ends_with', 'str_space', 'str_strip', 'str_split_ws', 'str_split', 'str_split_ints', 'str_parse_int', 'str_parse_float', 'str_from_int', 'str_from_float', 'str_fixed', 'str_upper', 'str_lower', 'str_is_digit', 'str_replace', 'str_join', 'str_join_ints', 'read_line', 'read_all', 'int_floordiv', 'int_mod', 'int_pow', 'int_gcd', 'num_div', 'num_sqrt', 'str_hash'];
        const VOPS = 'new|push|at|get|set|pop|insert|of|filled|slice|extend|copy|concat|reverse|sort|sorted|contains|index_of|eq|sum|min|max|repr';
        const MOPS = 'new|slot|find|grow|put|add|has|get|get_or|del|discard|of|keys|sorted_keys';
        const want = [];
        funs.forEach((f, name) => {
            let m;
            if (STRS.indexOf(name) >= 0) want.push({ str: name });
            else if ((m = new RegExp('^((?:Vec)_\\w+?)_(' + VOPS + ')$').exec(name)) && mangled(m[1])) want.push({ vec: m[1], op: m[2] });
            else if ((m = new RegExp('^((?:Map|Set)_\\w+?)_(' + MOPS + ')$').exec(name)) && mangled(m[1])) want.push({ map: m[1], op: m[2] });
            else if (/^(cmp|min|max)_(int|float|str|bool)$/.test(name) || name === 'die' || name === 'mem_alloc' || name === 'mem_free_all') want.push({ plain: name });
        });
        if (!want.length) return;
        const toIr = (t) => (t.t === 'seq' ? IR.list(toIr(t.elem)) : t.t === 'map' ? (t.set ? IR.set(toIr(t.key)) : IR.dict(toIr(t.key), toIr(t.val))) : T[t.t]);
        const known = squash(CW.runtime(want.map((w) => (w.vec ? { vec: toIr(mangled(w.vec)), op: w.op } : w.map ? { map: toIr(mangled(w.map)), op: w.op } : w))));
        const nameOf = (w) => w.str || w.plain || ((w.vec || w.map) + '_' + w.op);
        // all of it or none: one function of another text can change what the others do
        if (!want.every((w) => known.indexOf(squash(funs.get(nameOf(w)).node.text)) >= 0)) return;
        want.forEach((w) => runtime.set(nameOf(w), w));
    }

    // ---------- which container a struct is ----------
    function describe(s, structs, typedefs, funs, tree, consts) {
        if (s.repr !== undefined || s.entry) return;
        const fields = [];
        named(s.body).forEach((fd) => {
            if (fd.type !== 'field_declaration') no('a struct member that is not supported', fd);
            if (/^pthread_(mutex|spinlock|rwlock)_t$/.test(F(fd, 'type').text)) return;
            const typeNode = F(fd, 'type'), decls = fd.namedChildren.filter((c) => /declarator|field_identifier/.test(c.type));
            const self = typeNode.type === 'struct_specifier' && F(typeNode, 'name') && structs.get('struct ' + F(typeNode, 'name').text) === s || structs.get(typeNode.text) === s;
            if (self) no('a linked list is not converted: ' + s.name, fd);
            const base = baseType(typeNode, structs, typedefs);
            decls.forEach((d) => { const sh = declShape(d); fields.push({ name: declName(d), base, stars: sh.stars, array: sh.array }); });
        });
        const data = [], ints = [];
        fields.forEach((f) => {
            let stars = f.stars, base = f.base;
            if (base.t === 'char' && stars) { base = STR; stars--; }
            const levels = stars + (f.array ? 1 : 0);
            if (levels === 1) {
                if (base.struct) { const e = entryOf(base.struct, structs, typedefs); data.push({ name: f.name, entry: e, array: f.array }); }
                else if (base === STR || base.t === 'int' || base === FLOAT || base === BOOL) data.push({ name: f.name, elem: base.t === 'int' ? INT : base, array: f.array });
                else no('a container of this element type: ' + s.name, s.line);
            } else if (levels === 0 && base.t === 'int') ints.push({ name: f.name, size: !!base.size });
            else { s.repr = null; data.push(null); }
        });
        if (!data.length || data.indexOf(null) >= 0 || data.length > 2 || !ints.length || ints.length > 2) { s.repr = null; return; }
        // the counter is the number used inside [ ] of the data
        const subscripts = all(tree, 'subscript_expression'), dataNames = new Set(data.map((d) => d.name));
        const used = ints.filter((i) => subscripts.some((x) => { const a = unparen(F(x, 'argument')); return a.type === 'field_expression' && dataNames.has(F(a, 'field').text) && all(F(x, 'index'), 'field_expression').some((y) => F(y, 'field').text === i.name); }));
        const r = { id: s.name, counter: used.length === 1 ? used[0].name : null, counterSize: false, cap: null, off: 0 };
        if (!r.counter) { // only loops read it: for (i = 0; i < x->count; i++) x->data[i]
            const bound = ints.filter((i) => all(tree, 'for_statement').some((x) => { const c = F(x, 'condition'); return c && all(c, 'field_expression').some((y) => F(y, 'field').text === i.name); }));
            if (bound.length !== 1) { s.repr = null; return; }
            r.counter = bound[0].name;
        }
        const other = ints.filter((i) => i.name !== r.counter)[0]; r.cap = other ? other.name : null;
        r.counterSize = ints.filter((i) => i.name === r.counter)[0].size;
        const minusOne = (v) => v && /^\(?-1\)?$/.test(v.text.replace(/\s/g, ''));
        if (all(tree, 'assignment_expression').some((a) => { const l = unparen(F(a, 'left')); return l.type === 'field_expression' && F(l, 'field').text === r.counter && opOf(a) === '=' && minusOne(F(a, 'right')); }) ||
            all(tree, 'initializer_pair').some((p) => p.text.replace(/\s/g, '') === '.' + r.counter + '=-1') ||
            all(tree, 'declaration').some((d) => { const ty = F(d, 'type'); const st = ty && structs.get(ty.text); return st === s && all(d, 'initializer_list').some((l) => minusOne(named(l)[fields.findIndex((f) => f.name === r.counter)])); })) r.off = -1;
        r.fields = fields;
        if (data.length === 1 && data[0].elem) { r.data = data[0].name; r.type = { t: 'seq', elem: data[0].elem, r: r.id }; }
        else if (data.length === 1) {
            const e = data[0].entry; r.data = data[0].name; r.pair = true;
            const key = keyOf(tree, (x) => x.type === 'field_expression' && e.fields.some((f) => f.name === F(x, 'field').text) && unparen(F(x, 'argument')).type === 'subscript_expression' && isData(F(unparen(F(x, 'argument')), 'argument'), r.data), (x) => F(x, 'field').text);
            if (!key) { s.repr = null; return; }
            const k = e.fields.filter((f) => f.name === key)[0], v = e.fields.filter((f) => f.name !== key)[0];
            r.keyField = k.name; r.valField = v.name; r.entryName = e.name; r.entryOrder = e.fields.map((f) => f.name);
            r.type = { t: 'map', key: k.type, val: v.type, r: r.id };
        } else {
            if (!data[0].elem || !data[1].elem) { s.repr = null; return; }
            const key = keyOf(tree, (x) => x.type === 'subscript_expression' && data.some((d) => isData(F(x, 'argument'), d.name)), (x) => F(unparen(F(x, 'argument')), 'field').text);
            if (!key) { s.repr = null; return; }
            const k = data.filter((d) => d.name === key)[0], v = data.filter((d) => d.name !== key)[0];
            r.keys = k.name; r.vals = v.name; r.type = { t: 'map', key: k.elem, val: v.elem, r: r.id };
        }
        if (r.type.t === 'map' && r.off) { s.repr = null; return; }
        s.repr = r;
    }
    const isData = (n, name) => { n = unparen(n); return n.type === 'field_expression' && F(n, 'field').text === name; };
    // the key is what is compared with something else
    function keyOf(tree, isPart, nameOf) {
        const hits = new Map();
        const take = (n) => { n = unparen(n); if (n && isPart(n)) { const k = nameOf(n); hits.set(k, (hits.get(k) || 0) + 1); } };
        all(tree, 'binary_expression').forEach((b) => { if (/^[=!]=$/.test(opOf(b))) { take(F(b, 'left')); take(F(b, 'right')); } });
        all(tree, 'call_expression').forEach((c) => { if (/^strn?cmp$/.test(F(c, 'function').text)) named(F(c, 'arguments')).forEach(take); });
        const best = [...hits].sort((a, b) => b[1] - a[1]);
        return best.length && (best.length === 1 || best[0][1] > best[1][1]) ? best[0][0] : null;
    }
    function entryOf(s, structs, typedefs) {
        const fields = [];
        named(s.body).forEach((fd) => {
            const base = baseType(F(fd, 'type'), structs, typedefs);
            fd.namedChildren.filter((c) => /declarator|field_identifier/.test(c.type)).forEach((d) => {
                const sh = declShape(d); let type = base;
                if (base.t === 'char' && sh.stars === 1 && !sh.array) type = STR; else if (sh.stars || sh.array || !(base.t === 'int' || base === FLOAT || base === BOOL)) no('a table entry of this type: ' + s.name, fd);
                fields.push({ name: declName(d), type: type.t === 'int' ? INT : type });
            });
        });
        if (fields.length !== 2) no('a container of records: ' + s.name, s.line);
        s.entry = true;
        return { name: s.name, fields };
    }

    // int functions that only ever answer yes or no are boolean
    function boolReturns(funs) {
        const yesNo = (e, seen) => {
            e = unparen(e); if (!e) return null;
            if (e.type === 'binary_expression' && /^(==|!=|<|<=|>|>=|&&|\|\|)$/.test(opOf(e))) return 'test';
            if (e.type === 'unary_expression' && opOf(e) === '!') return 'test';
            if (e.type === 'number_literal' && /^[01]$/.test(e.text)) return e.text;
            if (e.type === 'true' || e.type === 'false') return 'test';
            if (e.type === 'call_expression') { const f = funs.get(F(e, 'function').text); return f && f.ret === BOOL ? 'test' : null; }
            return null;
        };
        for (let grew = true; grew;) {
            grew = false;
            funs.forEach((f) => {
                if (f.name === 'main' || f.ret.t !== 'int') return;
                const rets = all(f.node, 'return_statement').map((r) => (named(r)[0] ? yesNo(named(r)[0]) : null));
                if (rets.length && rets.every((x) => x) && (rets.indexOf('test') >= 0 || (rets.indexOf('0') >= 0 && rets.indexOf('1') >= 0))) { f.ret = BOOL; grew = true; }
            });
        }
    }

    const changesIt = (n) => /_(push|pop|put|insert|clear|remove|append)|^(arrput|arrpush|arrpop|arrins|kv_push|kv_pop|shput|hmput|shdel|hmdel|utarray_(push|pop|clear))|g_hash_table_insert/.test(n);

    // which functions change a container, print, or read input
    function effects(world) {
        const { funs, runtime } = world;
        funs.forEach((f) => { f.prints = false; f.mutates = false; f.reads = false; });
        for (let grew = true; grew;) {
            grew = false;
            funs.forEach((f) => {
                let prints = f.prints, mutates = f.mutates, reads = f.reads;
                all(f.node, 'call_expression').forEach((c) => {
                    const n = F(c, 'function').text, g = funs.get(n), w = runtime.get(n);
                    if (n === 'printf' || n === 'puts' || n === 'putchar' || n === 'fputs') prints = true;
                    if (w && /^read_/.test(w.str || '')) reads = true;
                    if (w && /^(push|set|pop|insert|extend|reverse|sort|put|add|del)$/.test(w.op || '')) mutates = true;
                    if (!g && LIB.isCall(n) && changesIt(n)) mutates = true;
                    if (g) { prints = prints || g.prints; mutates = mutates || g.mutates; reads = reads || g.reads; }
                });
                all(f.node, 'update_expression').concat(all(f.node, 'assignment_expression')).forEach((a) => { const l = F(a, 'argument') || F(a, 'left'); if (l && /->|\.|\[/.test(l.text)) mutates = true; });
                if (prints !== f.prints || mutates !== f.mutates || reads !== f.reads) { f.prints = prints; f.mutates = mutates; f.reads = reads; grew = true; }
            });
        }
    }

    // ---------- one function ----------
    function functionIR(f, world) {
        let root = f.node; while (root.parent) root = root.parent;
        const { consts, funs, runtime, ctype, facts, structs, libType } = world;
        const isMain = f.name === 'main';
        const scopes = [new Map()], used = new Map(), touched = new Set(), freed = new Map();
        let uid = 0;
        const reprOf = (t) => world.reprs.filter((r) => r.id === t.r)[0] || { counter: 'len', data: 'data', cap: 'cap', off: 0, runtime: true, type: t };
        const lookup = (n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return null; };
        const declare = (name, type, extra) => {
            let py = pyName(name), i = 2;
            while (funs.has(py) || lookup(name) && lookup(name).py === py || (used.has(py) && !sameTy(used.get(py), type)) || [...scopes].some((s) => [...s.values()].some((v) => v.py === py))) py = pyName(name) + '_' + i++;
            used.set(py, type);
            const v = Object.assign({ py, type }, extra || {}); scopes[scopes.length - 1].set(name, v); return v;
        };
        const fresh = (base) => { let n; do { n = base + (uid++ || ''); } while (used.has(n)); used.set(n, null); return n; };
        const inScope = (fn) => { scopes.push(new Map()); try { return fn(); } finally { scopes.pop(); } };

        // ----- values -----
        const asInt = (x) => (x.t === BOOL ? val({ k: 'cond', c: x.e, a: lit('int', 1), b: lit('int', 0) }, INT) : x);
        const truth = (x, n) => {
            if (x.t === BOOL) return x.e;
            if (x.e.k === 'lit' && x.e.t === 'int') return lit('bool', Number(x.e.v) ? 'true' : 'false');
            if (x.t.t === 'int' || x.t.t === 'char') return cmp('!=', x.e, lit('int', 0));
            if (x.t === FLOAT) return cmp('!=', x.e, lit('float', '0.0'));
            return no('a test of something that is not a number', n);
        };
        // x placed where `want` is expected
        const coerce = (x, want, n) => {
            if (x.t === null) no('NULL used as a value', n);
            if (!want) return x.e;
            if (want.t === 'bool') return truth(x, n);
            if (want.t === 'int' || want.t === 'char') { if (x.t === BOOL) return asInt(x).e; if (x.t === FLOAT) return op('conv.int', x.e); if (x.t.t === 'int' || x.t.t === 'char') return x.e; }
            else if (want === FLOAT) { if (x.t === FLOAT) return x.e; if (x.t.t === 'int' || x.t === BOOL) return x.e.k === 'lit' ? lit('float', x.e.v + '.0') : op('conv.float', asInt(x).e); }
            else if (sameTy(want, x.t)) return x.e;
            return no('a value of another type', n);
        };

        // the counter, data or capacity of a container
        function member(n) {
            n = unparen(n);
            if (n.type !== 'field_expression') return null;
            const arg = unparen(F(n, 'argument')), field = F(n, 'field').text;
            if (arg.type === 'subscript_expression') return null;
            const c = expr(arg); if (!isCont(c.t)) no('a member of something that is not a container', n);
            const r = reprOf(c.t);
            return { c, r, field };
        }
        const dataOf = (n) => { const m = member(n); return m && (m.field === m.r.data || m.field === m.r.keys || m.field === m.r.vals) ? m : null; };
        const counterOf = (n) => { const m = member(n); return m && (m.field === m.r.counter || (m.r.runtime && m.c.t.t === 'map' && m.field === 'size')) ? m : null; };
        const sameCont = (a, b) => JSON.stringify(a.e) === JSON.stringify(b.e);

        // position of a subscript as (counter of `of`) + c, or null
        function relative(index, of) {
            index = unparen(index);
            const m = index.type === 'field_expression' && counterOf(index);
            if (m && sameCont(m.c, of)) return 0;
            if (index.type === 'binary_expression' && /^[+-]$/.test(opOf(index))) {
                const l = unparen(F(index, 'left')), r = unparen(F(index, 'right'));
                const k = r.type === 'number_literal' ? Number(r.text) : null;
                const lm = l.type === 'field_expression' && counterOf(l);
                if (lm && k !== null && sameCont(lm.c, of)) return opOf(index) === '+' ? k : -k;
            }
            return null;
        }

        // a subscript of a container or an array, read or written
        function subscript(n, write) {
            const arg = unparen(F(n, 'argument')), index = unparen(F(n, 'index'));
            const d = arg.type === 'field_expression' ? dataOf(arg) : null;
            if (arg.type === 'field_expression' && !d) no('a member used as an array', n);
            if (d && d.c.t.t === 'map') {
                const cur = cursorFor(index, d.c);
                if (!cur || d.r.pair) no('a table entry reached by position', n);
                if (d.field === d.r.keys) { if (write) no('a key is overwritten', n); return { read: val(cur.key, d.c.t.key) }; }
                return { o: d.c, i: val(cur.key, d.c.t.key), t: d.c.t.val };
            }
            const o = d ? d.c : expr(arg);
            if (!o.t || (o.t.t !== 'seq' && o.t !== STR)) no('a subscript of this value', n);
            if (o.t === STR) no('a character of a string', n);
            // popping reads: data[--count] (count from 0), data[count--] (top from -1)
            if (d && index.type === 'update_expression') {
                const a = F(index, 'argument'), m = counterOf(a), down = opOf(index) === '--', prefix = index.children[0].type === '--';
                if (!write && m && sameCont(m.c, d.c) && down && (d.r.off === 0) === prefix) { mutate(d.c, n); return { read: val(op('list.pop', d.c.e), d.c.t.elem), popped: true }; }
                no('a count changed inside [ ] in a way that is not a push or a pop', n);
            }
            if (d) {
                const c = relative(index, d.c);
                if (c !== null) {
                    const back = d.r.off + c; // len + back
                    if (back >= 0) no(write ? 'a write past the end that is not a push' : 'a read of an element past the end', n);
                    return { o, i: val(plus(len(o.e), back), INT), t: o.t.elem };
                }
            }
            const i = expr(index);
            if (i.t.t !== 'int' && i.t !== BOOL) no('an index that is not a whole number', n);
            return { o, i: asInt(i), t: o.t.elem };
        }
        const cursorOfTable = (sub) => { const i = unparen(F(sub, 'index')), v = i.type === 'identifier' && lookup(i.text); return v && v.cursor && unparen(F(sub, 'argument')).type === 'identifier' ? { cur: v.cursor } : null; };
        const cursorFor = (index, cont) => { index = unparen(index); if (index.type !== 'identifier') return null; const v = lookup(index.text); return v && v.cursor && sameCont(v.cursor.of, cont) ? v.cursor : null; };

        function mutate(c, n) {
            let e = c.e; while (e.k === 'index') e = e.o;
            if (e.k !== 'name') return;
            for (let i = scopes.length - 1; i >= 0; i--) for (const v of scopes[i].values()) if (v.py === e.v && v.byValue) no('a struct passed by value is changed: the caller would not see the same thing', n);
        }

        // ----- expressions -----
        function expr(n, want) {
            n = unparen(n);
            switch (n.type) {
                case 'number_literal': {
                    const s = n.text.replace(/'/g, '');
                    if (/^0x[0-9a-f]+(u?l{0,2})$/i.test(s)) return val(lit('int', parseInt(s, 16)), INT);
                    const t = s.replace(/[lL]+$/, '');
                    if (/^0\d/.test(t) || /[uU]/.test(t)) no('an octal or unsigned number', n);
                    if (/[.eE]/.test(t)) return val(lit('float', t.replace(/[fF]$/, '')), FLOAT);
                    return val(lit('int', t), INT);
                }
                case 'true': return val(lit('bool', 'true'), BOOL);
                case 'false': return val(lit('bool', 'false'), BOOL);
                case 'null': return val(lit('none', 'None'), null);
                case 'char_literal': { const c = unescape(n.text.slice(1, -1)); return val(lit('int', c.codePointAt(0)), INT); }
                case 'string_literal': return val(lit('str', unescape(n.text.slice(1, -1))), STR);
                case 'concatenated_string': return val(lit('str', named(n).map((c) => unescape(c.text.slice(1, -1))).join('')), STR);
                case 'identifier': {
                    const v = lookup(n.text);
                    if (v) { if (v.cursor) no('a position in a table used as a number', n); touched.add(v); return val(nm(v.py, v.type), v.type); }
                    const c = consts.get(n.text); if (c) return val(Object.assign({}, c.e), c.t);
                    if (n.text === 'NULL') return val(lit('none', 'None'), null);
                    return no('a name that is not known: ' + n.text, n);
                }
                case 'pointer_expression': {
                    const x = expr(F(n, 'argument'));
                    if (opOf(n) === '*' && x.t && x.t.t === 'at') return val(x.e, x.t.of);
                    if (!x.t || !isCont(x.t)) no('the address or target of a value that is not a container', n);
                    return x;
                }
                case 'field_expression': {
                    const arg = unparen(F(n, 'argument')), field = F(n, 'field').text;
                    if (arg.type === 'subscript_expression') {
                        const d = dataOf(unparen(F(arg, 'argument')));
                        if (d && d.r.pair) {
                            const cur = cursorFor(F(arg, 'index'), d.c); if (!cur) no('a table entry reached by position', n);
                            if (field === d.r.keyField) return val(cur.key, d.c.t.key);
                            if (field === d.r.valField) return val({ k: 'index', o: d.c.e, i: cur.key }, d.c.t.val);
                        }
                    }
                    if (arg.type === 'subscript_expression') {
                        const cur = cursorOfTable(arg);
                        if (cur && field === 'key') return val(cur.cur.key, cur.cur.of.t.key);
                        if (cur && field === 'value') return val({ k: 'index', o: cur.cur.of.e, i: cur.cur.key }, cur.cur.of.t.val);
                    }
                    const m = member(n); if (!m) no('a member of this value', n);
                    if (counterOf(n)) { const l = plus(len(m.c.e), m.r.off); return val(l, INT); }
                    return no('the ' + (m.field === m.r.cap ? 'capacity' : 'inside') + ' of a container is used', n);
                }
                case 'subscript_expression': {
                    const s = subscript(n, false);
                    if (s.read) return s.read;
                    return val({ k: 'index', o: s.o.e, i: s.i.e }, s.t);
                }
                case 'cast_expression': {
                    const t = F(n, 'type').text.replace(/\s+/g, ' ').trim(), x = expr(F(n, 'value'), want);
                    if (/\*/.test(t)) { if (x.t === STR || (x.t && (isCont(x.t) || x.t.t === 'at'))) return x; return no('a pointer cast', n); }
                    if (/^(const )?(double|float)$/.test(t)) return val(coerce(x, FLOAT, n), FLOAT);
                    if (/^(const )?(long|int|long long|short)( int)?$/.test(t)) return val(coerce(x, INT, n), INT);
                    return no('a cast to ' + t, n);
                }
                case 'unary_expression': {
                    const o = opOf(n), a = F(n, 'argument');
                    // a container is always there in the other language
                    if (o === '!') { const x = expr(a); if (x.t && isCont(x.t)) return val(lit('bool', 'false'), BOOL); if (x.e.k === 'call' && x.e.op === 'strcmp') return val(cmp('==', x.e.args[0], x.e.args[1]), BOOL); return val({ k: 'not', e: truth(x, n) }, BOOL); }
                    const x = asInt(expr(a));
                    if (x.t.t !== 'int' && x.t !== FLOAT) no('a sign on something that is not a number', n);
                    if (o === '+') return x;
                    return val({ k: 'un', op: o, e: x.e }, x.t);
                }
                case 'binary_expression': return binary(n);
                case 'conditional_expression': {
                    const c = truth(expr(F(n, 'condition')), n), a = expr(F(n, 'consequence'), want), b = expr(F(n, 'alternative'), want);
                    const t = a.t === b.t || sameTy(a.t, b.t) ? a.t : a.t === FLOAT || b.t === FLOAT ? FLOAT : INT;
                    return val({ k: 'cond', c, a: coerce(a, t, n), b: coerce(b, t, n) }, t);
                }
                case 'call_expression': return call(n, want);
                case 'sizeof_expression': return no('sizeof', n);
                case 'compound_literal_expression': return initial(F(n, 'value'), ctype(F(F(n, 'type'), 'type'), F(F(n, 'type'), 'declarator')), n);
                case 'update_expression': return no('++ or -- inside an expression', n);
                case 'assignment_expression': return no('an assignment inside an expression', n);
            }
            return no('an expression that is not supported: ' + n.type, n);
        }

        function nonNegative(e) {
            if (e.k === 'lit') return e.t === 'int' && !/^-/.test(e.v);
            if (e.k === 'call') return e.op === 'coll.len';
            if (e.k === 'name') { for (let i = scopes.length - 1; i >= 0; i--) for (const v of scopes[i].values()) if (v.py === e.v) return !!v.natural; return false; }
            if (e.k === 'bin') return /^[+*]$/.test(e.op) && nonNegative(e.l) && nonNegative(e.r);
            return false;
        }

        function binary(n) {
            const o = opOf(n), ln = F(n, 'left'), rn = F(n, 'right');
            if (o === '/' && unparen(ln).type === 'sizeof_expression') {
                const a = /^sizeof\s*\(?\s*([A-Za-z_]\w*)\s*\)?$/.exec(unparen(ln).text), v = a && lookup(a[1]);
                const d = squash(unparen(rn).text);
                if (v && v.local_array && (d === 'sizeof(' + a[1] + '[0])' || d === 'sizeof*' + a[1] || d === 'sizeof(*' + a[1] + ')' || /^sizeof\((int|long|longlong|double|float|char\*|constchar\*)\)$/.test(d))) return val(len(nm(v.py, v.type)), INT);
                return no('sizeof', n);
            }
            if (o === '&&' || o === '||') return val({ k: 'logic', op: o === '&&' ? 'and' : 'or', l: truth(expr(ln), n), r: truth(expr(rn), n) }, BOOL);
            const sizeSide = (x) => { x = unparen(x); const m = x.type === 'field_expression' && counterOf(x); return !!(m && (m.r.counterSize)); };
            if (/^[<>]=?$/.test(o)) for (const side of [ln, rn]) { const s = unparen(side); if (s.type === 'binary_expression' && opOf(s) === '-' && sizeSide(F(s, 'left'))) no('an unsigned count is subtracted from and compared', n); }
            const l = expr(ln), r = expr(rn);
            if (/^(==|!=|<|<=|>|>=)$/.test(o)) {
                if (/^[=!]=$/.test(o) && ((l.t === null && r.t && isCont(r.t)) || (r.t === null && l.t && isCont(l.t)))) return val(lit('bool', o === '==' ? 'false' : 'true'), BOOL);
                if (l.t && l.t.t === 'found') { // shgeti(m, k) >= 0
                    const text = o + (r.e.k === 'un' ? '-' + r.e.e.v : r.e.v), there = op('coll.contains', l.t.in.e, l.e);
                    if (/^(>=0|!=-1|>-1)$/.test(text)) return val(there, BOOL);
                    if (/^(<0|==-1)$/.test(text)) return val({ k: 'not', e: there }, BOOL);
                    no('the position of a key is used', n);
                }
                if (l.e.k === 'call' && l.e.op === 'dict.get' && r.t === null && /^[=!]=$/.test(o)) { const there = op('coll.contains', l.e.args[0], l.e.args[1]); return val(o === '!=' ? there : { k: 'not', e: there }, BOOL); }
                if (l.e.k === 'call' && l.e.op === 'strcmp' && r.e.k === 'lit' && r.e.v === '0') return val(cmp(o, l.e.args[0], l.e.args[1]), BOOL);
                if (r.e.k === 'call' && r.e.op === 'strcmp' && l.e.k === 'lit' && l.e.v === '0') return val(cmp({ '<': '>', '>': '<', '<=': '>=', '>=': '<=' }[o] || o, r.e.args[0], r.e.args[1]), BOOL);
                if (l.e.k === 'call' && l.e.op === 'strstr' && r.t === null) { if (o === '!=') return val(op('coll.contains', l.e.args[0], l.e.args[1]), BOOL); if (o === '==') return val({ k: 'not', e: op('coll.contains', l.e.args[0], l.e.args[1]) }, BOOL); }
                if (l.t === null || r.t === null) no('a comparison with NULL', n);
                if (l.e.k === 'call' && /^str(cmp|str)$/.test(l.e.op) || r.e.k === 'call' && /^str(cmp|str)$/.test(r.e.op)) no('the result of strcmp used as a number', n);
                if (l.t === STR || r.t === STR) no('two strings compared by address', n);
                if (l.t === BOOL && r.t === BOOL) return val(cmp(o, l.e, r.e), BOOL);
                const a = asInt(l), b = asInt(r);
                const num = (x) => x.t.t === 'int' || x.t === FLOAT || x.t.t === 'char';
                if (!num(a) || !num(b)) no('comparing these values', n);
                return val(cmp(o, a.e, b.e), BOOL);
            }
            const a = asInt(l), b = asInt(r);
            if (!a.t || !b.t || !(a.t.t === 'int' || a.t === FLOAT) || !(b.t.t === 'int' || b.t === FLOAT)) no('the operator ' + o + ' on these values', n);
            const float = a.t === FLOAT || b.t === FLOAT;
            if (o === '/' && float) return val(bin('/', a.e, b.e), FLOAT);
            if (o === '/' || o === '%') {
                if (float) no('% of a fraction', n);
                if (nonNegative(a.e) && b.e.k === 'lit' && Number(b.e.v) > 0) return val(bin(o === '/' ? '//' : '%', a.e, b.e), INT);
                return val({ k: 'call', fn: o === '/' ? 'c_div' : 'c_mod', args: [a.e, b.e] }, INT); // C rounds toward zero
            }
            if (!/^(\+|-|\*|&|\||\^|<<|>>)$/.test(o) || (float && !/^[+\-*]$/.test(o))) no('the operator ' + o, n);
            return val(bin(o, a.e, b.e), float ? FLOAT : INT);
        }

        function call(n, want) {
            const fn = F(n, 'function'), name = fn.text, args = named(F(n, 'arguments'));
            if (fn.type !== 'identifier') no('a call through a pointer or member', n);
            const g = funs.get(name);
            if (g) {
                if (name === 'main') no('main called by the program', n);
                if (args.length !== g.params.length) no('a call with the wrong number of arguments', n);
                const out = args.map((a, i) => { const x = expr(a, g.params[i].type); const e = coerce(x, g.params[i].type, a); if (isCont(x.t) && g.mutates) mutate(x, a); return e; });
                return val({ k: 'call', fn: g.py, args: out }, g.ret);
            }
            const w = runtime.get(name);
            if (w) return runtimeCall(w, args, n, want);
            if (LIB.isCall(name)) return LIB.call(name, args, n, helpers);
            const a = () => args.map((x) => expr(x));
            const str = (i) => { const x = expr(args[i]); if (x.t !== STR) no(name + ' of something that is not a string', n); return x.e; };
            switch (name) {
                case 'strcmp': if (args.length === 2) return val({ k: 'call', op: 'strcmp', args: [str(0), str(1)] }, INT); break;
                case 'strstr': if (args.length === 2) return val({ k: 'call', op: 'strstr', args: [str(0), str(1)] }, STR); break;
                case 'strdup': if (args.length === 1) return val(str(0), STR); break; // a string does not change here, a copy is the string
                case 'strlen': { const s = str(0); if (args[0].tree ? false : all(tree(n), 'string_literal').some((x) => /[^\x00-\x7f]/.test(x.text))) no('strlen counts bytes, and the program has text beyond ASCII', n); return val(op('coll.len', s), INT); }
                case 'abs': case 'labs': case 'llabs': { const x = asInt(a()[0]); return val(op('num.abs', x.e), INT); }
                case 'fabs': return val(op('num.abs', coerce(a()[0], FLOAT, n)), FLOAT);
                case 'sqrt': return val(op('math.sqrt', coerce(a()[0], FLOAT, n)), FLOAT);
            }
            return no('a call of a function that is not part of this program: ' + name, n);
        }
        const tree = (n) => { while (n.parent) n = n.parent; return n; };

        function runtimeCall(w, args, n, want) {
            if (w.plain) {
                let m = /^(min|max)_(int|float)$/.exec(w.plain);
                if (m) { const t = m[2] === 'int' ? INT : FLOAT; return val(op('num.' + m[1], coerce(expr(args[0]), t, n), coerce(expr(args[1]), t, n)), t); }
                return no('a runtime function used directly: ' + w.plain, n);
            }
            if (w.str) {
                const id = w.str;
                if (id === 'read_line') return val(op('io.read_line'), STR);
                if (id === 'read_all') return val(op('io.read_all'), STR);
                const x = args.map((a) => expr(a)), e = (i, t) => coerce(x[i], t, n), SS = { t: 'seq', elem: STR };
                const T2 = { str_concat: ['str.concat', STR, STR, STR], str_repeat: ['str.repeat', STR, STR, INT], str_len: ['coll.len', INT, STR], str_ord: ['str.char_code', INT, STR], str_from_code: ['str.from_code', STR, INT], str_at: ['str.char_at', STR, STR, INT], str_slice: ['str.slice', STR, STR, INT, INT], str_find: ['str.find', INT, STR, STR], str_starts_with: ['str.startswith', BOOL, STR, STR], str_ends_with: ['str.endswith', BOOL, STR, STR], str_strip: ['str.strip', STR, STR], str_split_ws: ['str.split_ws', SS, STR], str_split: ['str.split_sep', SS, STR, STR], str_split_ints: ['str.split_ints', { t: 'seq', elem: INT }, STR], str_parse_int: ['conv.int', INT, STR], str_parse_float: ['conv.float', FLOAT, STR], str_from_int: ['conv.str', STR, INT], str_from_float: ['conv.str', STR, FLOAT], str_fixed: ['fmt.fixed', STR, FLOAT, INT], str_upper: ['str.upper', STR, STR], str_lower: ['str.lower', STR, STR], str_is_digit: ['str.is_digit', BOOL, STR], str_replace: ['str.replace', STR, STR, STR, STR], int_floordiv: ['int.floordiv', INT, INT, INT], int_mod: ['int.mod', INT, INT, INT], int_pow: ['int.pow', INT, INT, INT], int_gcd: ['math.gcd', INT, INT, INT], num_div: ['num.div', FLOAT, FLOAT, FLOAT], num_sqrt: ['math.sqrt', FLOAT, FLOAT] };
                if (T2[id]) { const [o, ret, ...ps] = T2[id]; return val({ k: 'call', op: o, args: ps.map((t, i) => e(i, t)) }, ret); }
                if (id === 'str_code_at') return val(op('str.char_code', op('str.char_at', e(0, STR), e(1, INT))), INT);
                if (id === 'str_join' || id === 'str_join_ints') return val(op(id === 'str_join' ? 'str.join' : 'str.join_num', e(0, STR), x[1].e), STR);
                return no('a runtime function used directly: ' + id, n);
            }
            const ct = mangled(w.vec || w.map), o = w.op;
            const literal = (node) => { const u = unparen(node); if (u.type !== 'compound_literal_expression') return null; return named(F(u, 'value')); };
            if (o === 'new') return val(ct.t === 'seq' ? op('list.new') : ct.set ? { k: 'call', fn: 'set', args: [] } : op('dict.new'), ct);
            if (o === 'of') {
                const items = literal(args[1]);
                if (ct.t === 'seq') { if (!items) no('a list built from memory', n); return val({ k: 'list', items: items.map((a) => coerce(expr(a, ct.elem), ct.elem, n)) }, ct); }
                if (!ct.set) { const values = literal(args[2]); if (!items || !values) no('a table built from memory', n); return val({ k: 'dict', items: items.map((a, i) => [coerce(expr(a), ct.key, n), coerce(expr(values[i], ct.val), ct.val, n)]) }, ct); }
                if (items) return val({ k: 'call', fn: 'set', args: [{ k: 'list', items: items.map((a) => coerce(expr(a), ct.key, n)) }] }, ct);
                const d = unparen(args[1]); if (d.type !== 'field_expression' || F(d, 'field').text !== 'data') no('a set built from memory', n);
                return val({ k: 'call', fn: 'set', args: [expr(F(d, 'argument')).e] }, ct);
            }
            if (o === 'filled') return val(op('list.filled', coerce(expr(args[0], ct.elem), ct.elem, n), coerce(expr(args[1]), INT, n)), ct);
            const c = expr(args[0]); if (!sameTy(c.t, ct)) no('a runtime function on another container', n);
            const arg = (i, t) => coerce(expr(args[i], t), t, n);
            const change = (e, t) => { mutate(c, n); return val(e, t || VOID); };
            if (ct.t === 'seq') {
                switch (o) {
                    case 'push': return change(op('list.append', c.e, arg(1, ct.elem)));
                    case 'pop': return change(op('list.pop', c.e), ct.elem);
                    case 'insert': return change(op('list.insert', c.e, arg(1, INT), arg(2, ct.elem)));
                    case 'get': return val({ k: 'index', o: c.e, i: arg(1, INT) }, ct.elem);
                    case 'set': return change({ k: 'setitem', o: c.e, i: arg(1, INT), val: arg(2, ct.elem) });
                    case 'at': return val({ k: 'index', o: c.e, i: arg(1, INT) }, ct.elem);
                    case 'slice': return val(op('list.slice', c.e, arg(1, INT), arg(2, INT)), ct);
                    case 'extend': return change({ k: 'extend', o: c.e, val: arg(1, ct) });
                    case 'copy': return val(op('list.copy', c.e), ct);
                    case 'concat': return val(bin('+', c.e, arg(1, ct)), ct);
                    case 'reverse': return change(op('list.reverse', c.e));
                    case 'sort': return change(op('list.sort', c.e));
                    case 'sorted': return val(op('list.sorted', c.e), ct);
                    case 'contains': return val(op('coll.contains', c.e, arg(1, ct.elem)), BOOL);
                    case 'index_of': return val(op('list.index_of', c.e, arg(1, ct.elem)), INT);
                    case 'eq': return val(cmp('==', c.e, arg(1, ct)), BOOL);
                    case 'sum': return val(op('list.sum', c.e), ct.elem === FLOAT ? FLOAT : INT);
                    case 'min': case 'max': return val(op('list.' + o, c.e), ct.elem);
                    case 'repr': return val(op('conv.str', c.e), STR);
                }
            } else {
                switch (o) {
                    case 'put': return change(op('dict.put', c.e, arg(1, ct.key), arg(2, ct.val)));
                    case 'add': return change(op('set.add', c.e, arg(1, ct.key)));
                    case 'has': return val(op('coll.contains', c.e, arg(1, ct.key)), BOOL);
                    case 'get': return val(op('dict.get', c.e, arg(1, ct.key)), ct.val);
                    case 'get_or': return val(op('dict.get_default', c.e, arg(1, ct.key), arg(2, ct.val)), ct.val);
                    case 'del': return change(op(ct.set ? 'set.remove' : 'dict.delete', c.e, arg(1, ct.key)));
                    case 'discard': return change(op('set.discard', c.e, arg(1, ct.key)));
                    case 'keys': return val(ct.set ? c.e : op('dict.keys', c.e), { t: 'seq', elem: ct.key }); // of a set: only read by min, max and sum
                    case 'sorted_keys': return val(op(ct.set ? 'list.sorted' : 'dict.sorted_keys', c.e), { t: 'seq', elem: ct.key });
                }
            }
            return no('a runtime function used directly: ' + o, n);
        }

        const variable = (c) => (c.e.k === 'name' ? [...scopes].reverse().map((s) => [...s.values()].filter((y) => y.py === c.e.v)[0]).filter(Boolean)[0] : null);
        const helpers = { expr, coerce, op, lit, val, no, len, bin, cmp, mutate, VOID, INT, STR, BOOL,
            libType: (kind) => libType(kind, f.node), tableType: () => libType('GHashTable', f.node),
            isFresh: (c) => { const v = variable(c); if (v && v.fresh) { v.fresh = false; return true; } return false; },
            // stb_ds and kvec move the array when it grows: the caller of a function would not see it
            growing: (c, n) => { if (c.e.k === 'name' && params.some((p) => p.name === c.e.v) && !/->/.test(named(F(n, 'arguments'))[0].text)) no('an array handed to a function grows there: the caller would not see it in C', n); },
            unordered: (c) => facts.unordered.add(c.t.r) };

        const fold = (e) => {
            if (e.k === 'not') { const x = fold(e.e); return x.k === 'lit' ? lit('bool', x.v === 'true' ? 'false' : 'true') : { k: 'not', e: x }; }
            if (e.k !== 'logic') return e;
            const l = fold(e.l), r = fold(e.r), stop = e.op === 'or' ? 'true' : 'false';
            if (l.k === 'lit') return l.v === stop ? l : r;
            if (r.k === 'lit' && r.v !== stop) return l;
            return { k: 'logic', op: e.op, l, r };
        };

        // ----- initialisers -----
        function initial(v, c, n) {
            const t = c.type;
            if (v.type !== 'initializer_list') { const x = expr(v, t); return val(coerce(x, t, v), t); }
            const items = named(v);
            if (c.array) {
                if (items.some((i) => i.type === 'initializer_pair')) no('a designated array initialiser', n);
                const list = items.map((i) => coerce(expr(i, t.elem), t.elem, i));
                if (c.array.size) {
                    const size = expr(c.array.size); if (size.e.k !== 'lit') no('an array size that is not written out', n);
                    const more = Number(size.e.v) - list.length;
                    if (more > 0) { if (list.length > 1 || (list.length === 1 && !(list[0].k === 'lit' && Number(list[0].v) === 0))) no('a partly initialised array', n); return val(op('list.filled', zero(t.elem, n), size.e), t); }
                }
                return val({ k: 'list', items: list }, t);
            }
            if (!isCont(t)) no('an initialiser list', n);
            const r = reprOf(t);
            // every member must start empty
            const order = (r.fields || []).map((f) => f.name);
            let counter = 0;
            items.forEach((i, at) => {
                let name = order[at], v2 = i;
                if (i.type === 'initializer_pair') { name = F(i, 'designator') ? F(i, 'designator').text.replace(/^\./, '') : named(i)[0].text.replace(/^\./, ''); v2 = F(i, 'value'); }
                const zeroish = v2.type === 'initializer_list' ? named(v2).every((x) => /^(0|NULL)$/.test(x.text)) : /^(0|NULL)$/.test(v2.text);
                if (name === r.counter) counter = Number(v2.text.replace(/[()\s]/g, ''));
                else if (name !== r.cap && !zeroish) no('a container that does not start empty', n);
                else if (name === r.cap && !zeroish && (r.fields.some((f) => f.name === (r.data || r.keys) && !f.array))) no('a capacity set without memory for it', n);
            });
            if (counter !== r.off) no('a container that does not start empty', n);
            return val(emptyOf(t), t);
        }
        const emptyOf = (t) => (t.t === 'seq' ? op('list.new') : t.set ? { k: 'call', fn: 'set', args: [] } : op('dict.new'));
        const zero = (t, n) => (t.t === 'int' ? lit('int', 0) : t === FLOAT ? lit('float', '0.0') : t === BOOL ? lit('bool', 'false') : no('an uninitialised array of this type', n));

        // ----- statements -----
        const assignName = (v, e, decl) => { const s = { k: 'assign', to: nm(v.py, v.type), val: e }; if (decl) s.ty = irTy(v.type); return s; };

        function block(nodes) {
            const out = [];
            let pending = [], lastRow = -1, last = null;
            const list = [];
            const add = (c) => { if (/^preproc_(if|ifdef)$/.test(c.type)) debugBlock(c, root).forEach((x) => (x.type === 'preproc_else' ? named(x).forEach(add) : add(x))); else list.push(c); };
            nodes.forEach(add);
            for (let i = 0; i < list.length; i++) {
                const c = list[i];
                if (c.type === 'comment') {
                    const t = c.text.replace(/^\/\/\s?/, '').replace(/^\/\*+\s?|\s?\*+\/$/g, '').trim();
                    if (last && c.startPosition.row === lastRow) { last.c = last.c || {}; last.c.a = last.c.a ? last.c.a + ' ' + t : t; } else pending.push(t);
                    continue;
                }
                const r = statement(c, list, i);
                i += r.used || 0;
                if (r.out.length) {
                    if (pending.length) { r.out[0].c = Object.assign({}, r.out[0].c, { b: pending }); pending = []; }
                    out.push(...r.out); last = r.out[r.out.length - 1]; lastRow = c.endPosition.row;
                }
            }
            pending.forEach((t) => out.push({ k: 'comment', s: t }));
            return out;
        }
        const body = (n) => (!n ? [] : inScope(() => block(n.type === 'compound_statement' ? n.namedChildren : [n])));
        const one = (...out) => ({ out });

        // `x->cap` grown when full: C's own business
        function growth(n) {
            const cond = unparen(F(n, 'condition')); if (F(n, 'alternative') || cond.type !== 'binary_expression') return false;
            const o = opOf(cond); if (o !== '==' && o !== '>=' && o !== '>') return false;
            const right = unparen(F(cond, 'right')); if (right.type !== 'field_expression') return false;
            const m = member(right); if (!m || m.field !== m.r.cap || !m.r.cap) return false;
            let left = unparen(F(cond, 'left')), add = 0;
            if (left.type === 'binary_expression' && opOf(left) === '+' && unparen(F(left, 'right')).text === '1') { left = unparen(F(left, 'left')); add = 1; }
            const lm = left.type === 'field_expression' && counterOf(left);
            if (!lm || !sameCont(lm.c, m.c) || (o === '>' && !add && m.r.off === 0)) return false;
            const then = F(n, 'consequence'), list = then.type === 'compound_statement' ? named(then) : [then];
            let grew = false; const temps = new Set();
            for (const s of list) {
                const t = squash(s.text);
                if (s.type === 'if_statement' && /^if\((!|NULL==)?[\w>.\-]+(==NULL)?\)/.test(t) && /exit\(|die\(|abort\(|return/.test(t)) continue;
                const e = s.type === 'expression_statement' ? named(s)[0] : null;
                if (e && e.type === 'assignment_expression') {
                    const l = unparen(F(e, 'left')), r = F(e, 'right');
                    const lmem = l.type === 'field_expression' && member(l);
                    if (lmem && lmem.field === m.r.cap) {
                        const rhs = squash(r.text).replace(new RegExp(squash(right.text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), 'CAP');
                        const op0 = opOf(e);
                        if (!(op0 === '*=' && rhs === '2') && !(op0 === '+=' && /^[1-9]\d*$/.test(rhs)) && !(op0 === '=' && /^(\(?CAP(>0|!=0)?\)?\?\(?CAP(\*2|\*=2)\)?:[1-9]\d*|\(?CAP==0\)?\?[1-9]\d*:CAP\*2|CAP\*2\+[1-9]\d*|\(CAP\+1\)\*2|CAP\+[1-9]\d*|CAP\*2|2\*CAP)$/.test(rhs))) no('a growth that may not make room', s);
                        if ((op0 === '*=' || /^(CAP\*2|2\*CAP)$/.test(rhs)) && !startsWithRoom(m.r)) no('a growth by doubling of a capacity that may be zero', s);
                        grew = true; continue;
                    }
                    if (/^\(?[\w\s*]*\)?realloc\(/.test(squash(r.text))) { if (l.type === 'identifier') temps.add(l.text); continue; }
                    if (l.type === 'field_expression' && temps.has(squash(r.text))) continue;
                }
                if (s.type === 'declaration' && /=(\([\w*]+\))?realloc\(/.test(t)) { named(s).filter((d) => d.type === 'init_declarator').forEach((d) => temps.add(declName(F(d, 'declarator')))); continue; }
                no('a full container does more than grow', s);
            }
            if (!grew) no('a full container does more than grow', n);
            return true;
        }
        // is the capacity ever set to something above zero to begin with?
        function startsWithRoom(r) {
            const positive = (v) => { v = unparen(v); const c = consts.get(v.text); return /^[1-9]\d*$/.test(v.text) || !!(c && c.t.t === 'int' && Number(c.e.v) > 0); };
            let top = f.node; while (top.parent) top = top.parent;
            const order = (r.fields || []).map((x) => x.name);
            const inits = all(top, 'assignment_expression').filter((a) => { const l = unparen(F(a, 'left')); return l.type === 'field_expression' && F(l, 'field').text === r.cap && opOf(a) === '=' && !/\bcap|\?/.test(F(a, 'right').text) && F(a, 'right').text.indexOf(r.cap) < 0; }).map((a) => F(a, 'right'));
            all(top, 'declaration').forEach((d) => { const st = F(d, 'type') && structs.get(F(d, 'type').text); if (st && st.repr === r) all(d, 'initializer_list').forEach((l) => { const v = named(l)[order.indexOf(r.cap)]; if (v) inits.push(v); }); });
            return inits.length > 0 && inits.every(positive);
        }
        // `if (!p) exit` after asking for memory: running out of memory is not modelled
        function outOfMemory(n, list, i) {
            const cond = squash(unparen(F(n, 'condition')).text), m = /^(?:!([\w>.\-]+)|([\w>.\-]+)==NULL|NULL==([\w>.\-]+))$/.exec(cond);
            if (!m) return false;
            const x = m[1] || m[2] || m[3];
            const before = list.slice(0, i).filter((c) => c.type !== 'comment');
            return before.slice(-4).some((p) => { const t = squash(p.text); return new RegExp('(^|\\*|\\b)' + x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=(\\([\\w*]+\\))?(malloc|calloc|realloc|strdup)\\(').test(t); });
        }

        // for (i = 0; i < count; i++) over a container
        function header(n) {
            const init = F(n, 'initializer'), cond = F(n, 'condition'), upd = F(n, 'update');
            if (!init || !cond || !upd) return null;
            let name, from, declared = false, typeNode = null;
            if (init.type === 'declaration') { const d = named(init).filter((c) => c.type === 'init_declarator'); if (d.length !== 1 || F(d[0], 'declarator').type !== 'identifier') return null; name = F(d[0], 'declarator').text; from = F(d[0], 'value'); declared = true; typeNode = F(init, 'type'); }
            else if (init.type === 'assignment_expression' && F(init, 'left').type === 'identifier' && opOf(init) === '=') { name = F(init, 'left').text; from = F(init, 'right'); }
            else return null;
            const c = unparen(cond); if (c.type !== 'binary_expression' || unparen(F(c, 'left')).text !== name) return null;
            const cop = opOf(c); if (!/^(<|<=|>|>=|!=)$/.test(cop) || cop === '!=') return null;
            let step = null; const u = unparen(upd);
            if (u.type === 'update_expression' && F(u, 'argument').text === name) step = opOf(u) === '++' ? 1 : -1;
            else if (u.type === 'assignment_expression' && F(u, 'left').text === name && /^[+-]=$/.test(opOf(u)) && /^[1-9]\d*$/.test(F(u, 'right').text)) step = Number(F(u, 'right').text) * (opOf(u) === '+=' ? 1 : -1);
            if (step === null || (step > 0) !== (cop[0] === '<')) return null;
            return { name, from, declared, typeNode, cop, bound: F(c, 'right'), step };
        }
        const assigns = (node, name) => all(node, 'assignment_expression').some((a) => F(a, 'left').text === name) || all(node, 'update_expression').some((a) => F(a, 'argument').text === name);
        const lengthChanges = (node) => all(node, 'call_expression').some((c) => { const t = F(c, 'function').text, g = funs.get(t), w = runtime.get(t); return (!g && LIB.isCall(t) && changesIt(t)) || (g && g.mutates) || (w && /^(push|pop|insert|extend|put|add|del)$/.test(w.op || '')); }) ||
            all(node, 'update_expression').some((a) => /->|\./.test(F(a, 'argument').text)) || all(node, 'assignment_expression').some((a) => { const l = unparen(F(a, 'left')); return l.type === 'field_expression'; });

        // walking a table: every use of the position is "the key here" or "the value here"
        function tableLoop(n, h) {
            const c = unparen(h.bound); if (c.type !== 'field_expression' || h.step !== 1 || h.cop !== '<' || h.from.text !== '0') return null;
            const m = counterOf(c); if (!m || m.c.t.t !== 'map' || m.r.runtime) return null;
            return m;
        }
        const usesPosition = (node, name, m) => all(node, 'identifier').filter((x) => x.text === name).every((x) => {
            const p = x.parent; if (p.type !== 'subscript_expression') return false;
            const a = unparen(F(p, 'argument')); if (a.type !== 'field_expression') return false;
            return [m.r.keys, m.r.vals, m.r.data].indexOf(F(a, 'field').text) >= 0;
        });

        // for (...) if (keys[i] == k) { ...; return }  ->  if k in table: ...
        function search(n, h, m) {
            let inner = F(n, 'body'); while (inner.type === 'compound_statement' && named(inner).length === 1) inner = named(inner)[0];
            if (inner.type !== 'if_statement' || F(inner, 'alternative')) return null;
            const cond = unparen(F(inner, 'condition'));
            const keyAt = (x) => {
                x = unparen(x);
                if (x.type === 'subscript_expression') { const a = unparen(F(x, 'argument')); return a.type === 'field_expression' && !m.r.pair && F(a, 'field').text === m.r.keys && F(x, 'index').text === h.name; }
                if (x.type === 'field_expression' && m.r.pair && F(x, 'field').text === m.r.keyField) { const s = unparen(F(x, 'argument')); return s.type === 'subscript_expression' && F(s, 'index').text === h.name; }
                return false;
            };
            const strcmpOf = (x) => { x = unparen(x); return x.type === 'call_expression' && F(x, 'function').text === 'strcmp' ? named(F(x, 'arguments')) : null; };
            let pair = null;
            if (cond.type === 'unary_expression' && opOf(cond) === '!') pair = strcmpOf(F(cond, 'argument'));
            else if (cond.type === 'binary_expression' && opOf(cond) === '==') {
                const l = unparen(F(cond, 'left')), r = unparen(F(cond, 'right'));
                if (strcmpOf(l) && r.text === '0') pair = strcmpOf(l); else if (strcmpOf(r) && l.text === '0') pair = strcmpOf(r);
                else if (m.c.t.key !== STR) pair = [l, r];
            }
            if (!pair || pair.length !== 2) return null;
            const other = keyAt(pair[0]) ? pair[1] : keyAt(pair[1]) ? pair[0] : null;
            if (!other || all(other, 'identifier').some((x) => x.text === h.name)) return null;
            const then = F(inner, 'consequence'), stmts = then.type === 'compound_statement' ? then.namedChildren : [then];
            const real = stmts.filter((s) => s.type !== 'comment');
            if (!real.length || real[real.length - 1].type !== 'return_statement') return null;
            const key = coerce(expr(other), m.c.t.key, other);
            const out = inScope(() => { scopes[scopes.length - 1].set(h.name, { py: null, type: INT, cursor: { of: m.c, key } }); return block(stmts); });
            return { key, out };
        }

        // inside a search: close the gap at the position found
        function removal(stmtNode, list, i) {
            let cursor = null, cname = null;
            for (let s = scopes.length - 1; s >= 0 && !cursor; s--) for (const [name, v] of scopes[s]) if (v.cursor) { cursor = v.cursor; cname = name; }
            if (!cursor) return null;
            const m = { c: cursor.of, r: reprOf(cursor.of.t) };
            const slots = m.r.pair ? [m.r.data] : [m.r.keys, m.r.vals];
            const at = (x) => { x = unparen(x); if (x.type !== 'subscript_expression') return null; const a = unparen(F(x, 'argument')); if (a.type !== 'field_expression' || slots.indexOf(F(a, 'field').text) < 0) return null; return { slot: F(a, 'field').text, index: unparen(F(x, 'index')) }; };
            const rest = list.slice(i).filter((c) => c.type !== 'comment' && !/^free\(/.test(squash(c.text)));
            const isDec = (s) => { const e = s && s.type === 'expression_statement' && named(s)[0]; const a = e && (e.type === 'update_expression' && opOf(e) === '--' ? F(e, 'argument') : e.type === 'assignment_expression' && opOf(e) === '-=' && F(e, 'right').text === '1' ? F(e, 'left') : null); const c = a && counterOf(a); return !!(c && sameCont(c.c, m.c)); };
            const moveFrom = (s) => { const e = s && s.type === 'expression_statement' && named(s)[0]; if (!e || e.type !== 'assignment_expression' || opOf(e) !== '=') return null; const l = at(F(e, 'left')), r = at(F(e, 'right')); return l && r && l.slot === r.slot ? { slot: l.slot, to: l.index, from: r.index } : null; };
            const covers = (moves) => moves.length === slots.length && new Set(moves.map((x) => x.slot)).size === slots.length && moves.every((x) => x);
            const skip = list.length - i; // everything up to the return that ends the search body
            const ret = rest[rest.length - 1];
            if (!ret || ret.type !== 'return_statement') return null;
            const done = (unordered) => { mutate(m.c, stmtNode); if (unordered) facts.unordered.add(m.r.id); return { out: [{ k: 'expr', e: op('dict.delete', m.c.e, cursor.key) }], used: skip - 2 }; };
            // shift the later entries down, then count one less
            if (rest.length === 3 && rest[0].type === 'for_statement' && isDec(rest[1])) {
                const h = header(rest[0]); if (!h || h.step !== 1 || h.cop !== '<') return null;
                const init = h.from.text, b = unparen(h.bound);
                const bm = b.type === 'binary_expression' && opOf(b) === '-' && F(b, 'right').text === '1' && counterOf(F(b, 'left'));
                if (init !== cname || !bm || !sameCont(bm.c, m.c)) return null;
                const bodyNode = F(rest[0], 'body'), moves = (bodyNode.type === 'compound_statement' ? named(bodyNode) : [bodyNode]).map(moveFrom);
                if (!covers(moves) || !moves.every((x) => x && x.to.text === h.name && squash(x.from.text) === h.name + '+1')) return null;
                return done(false);
            }
            // move the last entry into the gap
            const body2 = rest.slice(0, -1), dec = body2.findIndex(isDec);
            if (dec < 0) return null;
            const moves = body2.filter((s, k) => k !== dec).map(moveFrom);
            if (!covers(moves) || !moves.every((x, k) => {
                if (!x || x.to.text !== cname) return false;
                const before = (k >= dec); // the count is already one less
                const f = x.from;
                if (before) { const c = counterOf(f); return !!(f.type === 'field_expression' && c && sameCont(c.c, m.c)); }
                const c = f.type === 'binary_expression' && opOf(f) === '-' && F(f, 'right').text === '1' && counterOf(F(f, 'left'));
                return !!(c && sameCont(c.c, m.c));
            })) return null;
            return done(true);
        }

        // keys[count] = k; vals[count] = v; count++  ->  table[k] = v, only after the search for k failed
        function appendEntry(list, i) {
            let parts = {}, used = 0, table = null, searched = null, done = false;
            for (let j = i; j < list.length && !done; j++, used++) {
                const s = list[j]; if (s.type === 'comment') continue;
                const e = s.type === 'expression_statement' ? named(s)[0] : null; if (!e) break;
                if (e.type === 'assignment_expression' && opOf(e) === '=') {
                    let l = unparen(F(e, 'left')), slot = null;
                    if (l.type === 'field_expression' && unparen(F(l, 'argument')).type === 'subscript_expression') { slot = F(l, 'field').text; l = unparen(F(l, 'argument')); }
                    if (l.type !== 'subscript_expression') break;
                    const a = unparen(F(l, 'argument')); if (a.type !== 'field_expression') break;
                    const d = dataOf(a); if (!d || d.c.t.t !== 'map' || (table && !sameCont(table.c, d.c))) break;
                    table = d;
                    let idx = unparen(F(l, 'index'));
                    if (idx.type === 'update_expression') { const c = counterOf(F(idx, 'argument')); if (!c || !sameCont(c.c, d.c) || opOf(idx) !== '++' || idx.children[0].type === '++') break; done = true; }
                    else { const c = idx.type === 'field_expression' && counterOf(idx); if (!c || !sameCont(c.c, d.c)) break; }
                    const r = F(e, 'right');
                    if (d.r.pair && !slot) { // data[count] = (Entry){k, v}
                        const u = unparen(r); if (u.type !== 'compound_literal_expression') break;
                        named(F(u, 'value')).forEach((x, at) => { let name = d.r.entryOrder[at], v = x; if (x.type === 'initializer_pair') { name = named(x)[0].text.replace(/^\./, ''); v = F(x, 'value'); } parts[name] = v; });
                        continue;
                    }
                    const key = d.r.pair ? slot : d.field;
                    if (parts[key]) break;
                    parts[key] = r; continue;
                }
                if (e.type === 'update_expression' && opOf(e) === '++') { const c = counterOf(F(e, 'argument')); if (c && table && sameCont(c.c, table.c)) { done = true; continue; } }
                if (e.type === 'assignment_expression' && opOf(e) === '+=' && F(e, 'right').text === '1') { const c = counterOf(F(e, 'left')); if (c && table && sameCont(c.c, table.c)) { done = true; continue; } }
                break;
            }
            if (!table || !done) return null;
            const r = table.r, k = parts[r.pair ? r.keyField : r.keys], v = parts[r.pair ? r.valField : r.vals];
            if (!k || !v) no('an entry added without its key or value', list[i]);
            const key = coerce(expr(k), table.c.t.key, k), value = coerce(expr(v), table.c.t.val, v);
            searched = scopes.some((s) => s.has('?searched ' + JSON.stringify([table.c.e, key])));
            if (!searched) no('a table entry is added without first looking for the key', list[i]);
            mutate(table.c, list[i]);
            return { out: [{ k: 'expr', e: op('dict.put', table.c.e, key, value) }], used: used - 1 };
        }

        // count++ / count-- / count = start, and what goes with them
        function counting(e, list, i) {
            let target = null, delta = null;
            if (e.type === 'update_expression') { target = F(e, 'argument'); delta = opOf(e) === '++' ? 1 : -1; }
            else if (e.type === 'assignment_expression') { target = F(e, 'left'); const o = opOf(e), r = F(e, 'right').text; if ((o === '+=' || o === '-=') && r === '1') delta = o === '+=' ? 1 : -1; else if (o === '=') delta = 0; }
            const m = target && unparen(target).type === 'field_expression' && counterOf(target);
            if (!m) return null;
            mutate(m.c, e);
            let j = i + 1; while (j < list.length && list[j].type === 'comment') j++;
            const next = list[j];
            const stale = (node) => node && all(node, 'subscript_expression').filter((s) => { const a = unparen(F(s, 'argument')); if (a.type !== 'field_expression') return false; const d = dataOf(a); return d && sameCont(d.c, m.c) && relative(F(s, 'index'), m.c) === -m.r.off; });
            if (delta === 0) {
                if (unparen(F(e, 'right')).text.replace(/[()\s]/g, '') !== String(m.r.off)) no('the count is set to something else than empty', e);
                if (m.c.t.t !== 'seq') no('a table is emptied', e);
                return one({ k: 'while', cond: cmp('>', len(m.c.e), lit('int', 0)), body: [{ k: 'expr', e: op('list.pop', m.c.e) }] });
            }
            if (m.c.t.t !== 'seq') no('the number of entries is changed without an entry', e);
            if (delta === 1) {
                // top++; data[top] = x
                const a = next && next.type === 'expression_statement' && named(next)[0];
                if (m.r.off === -1 && a && a.type === 'assignment_expression' && opOf(a) === '=') {
                    const l = unparen(F(a, 'left'));
                    if (l.type === 'subscript_expression' && unparen(F(l, 'argument')).type === 'field_expression') {
                        const d = dataOf(unparen(F(l, 'argument')));
                        if (d && sameCont(d.c, m.c) && relative(F(l, 'index'), m.c) === 0) {
                            if (all(F(a, 'right'), 'field_expression').some((x) => F(x, 'field').text === m.r.counter)) no('the pushed value depends on the count', next);
                            const x = expr(F(a, 'right'), m.c.t.elem);
                            return { out: [{ k: 'expr', e: op('list.append', m.c.e, coerce(x, m.c.t.elem, next)) }], used: j - i };
                        }
                    }
                }
                return no('the count grows without a new element', e);
            }
            // count--; then the removed element may still be read: it is the popped value
            const reads = stale(next);
            if (reads && reads.length) {
                if (reads.length > 1 || !/^(return_statement|declaration|expression_statement)$/.test(next.type)) no('a removed element is read', next);
                const tmp = fresh('popped');
                const v = declare(tmp, m.c.t.elem, {});
                popped.set(reads[0].id, val(nm(v.py, v.type), v.type));
                return one(assignName(v, op('list.pop', m.c.e), true));
            }
            return one({ k: 'expr', e: op('list.pop', m.c.e) });
        }
        const popped = new Map(); // subscript node -> the value it stands for

        const fieldsAssigned = (e) => { const l = unparen(F(e, 'left')); return l.type === 'field_expression' ? member(l) : null; };

        function assignment(e, list, i) {
            const o = opOf(e), left = unparen(F(e, 'left')), right = F(e, 'right');
            if (left.type === 'identifier') {
                const v = lookup(left.text); if (!v) no('a name that is not known: ' + left.text, e);
                touched.add(v);
                if (v.cursor) no('a position is changed', e);
                if (isCont(v.type)) {
                    if (o !== '=') no('arithmetic on a container', e);
                    const c = unparen(right);
                    if (c.type !== 'call_expression') { if (v.byValue !== false) no('a whole struct is copied', e); }
                    const x = expr(right, v.type); return one(assignName(v, coerce(x, v.type, e)));
                }
                if (o === '=') { const x = expr(right, v.type); v.natural = false; return one(assignName(v, coerce(x, v.type, e))); }
                v.natural = false;
                return one(compound(nm(v.py, v.type), v.type, o.slice(0, -1), right, e));
            }
            if (left.type === 'field_expression') {
                const a = unparen(F(left, 'argument'));
                if (a.type === 'subscript_expression') { // data[i].val = x
                    const d = dataOf(unparen(F(a, 'argument')));
                    if (d && d.r.pair) {
                        const cur = cursorFor(F(a, 'index'), d.c); if (!cur || F(left, 'field').text !== d.r.valField) no('a table entry changed by position', e);
                        mutate(d.c, e);
                        const to = { k: 'index', o: d.c.e, i: cur.key };
                        if (o === '=') { const x = expr(right, d.c.t.val); return one({ k: 'assign', to, val: coerce(x, d.c.t.val, e) }); }
                        return one(spelled(compound(to, d.c.t.val, o.slice(0, -1), right, e)));
                    }
                    no('a member of an array element', e);
                }
                const m = fieldsAssigned(e);
                if (m && m.field === m.r.cap) { if (!initialising(m.c)) no('the capacity is changed outside initialising and growing', e); return one(); }
                if (m && (m.field === m.r.data || m.field === m.r.keys || m.field === m.r.vals)) {
                    if (!initialising(m.c) || !/^(\([\w\s*]*\))?(malloc|calloc)\(|^(\([\w\s*]*\))?realloc\(NULL|^NULL$|^0$/.test(squash(right.text))) no('the memory of a container is replaced', e);
                    return one();
                }
                if (m && m.field === m.r.counter && o === '=' && initialising(m.c) && right.text.replace(/[()\s]/g, '') === String(m.r.off)) return one();
                const c = counting(e, list, i); if (c) return c;
                no('a member is changed', e);
            }
            if (left.type === 'subscript_expression') {
                const s = subscript(left, true);
                if (s.read) no('this element cannot be written', e);
                mutate(s.o, e);
                const to = { k: 'index', o: s.o.e, i: s.i.e };
                if (o === '=') { const x = expr(right, s.t); return one({ k: 'assign', to, val: coerce(x, s.t, e) }); }
                const done = compound(to, s.t, o.slice(0, -1), right, e);
                return one(s.o.t.t === 'map' ? spelled(done) : done);
            }
            if (left.type === 'pointer_expression' && opOf(left) === '*') {
                const a = unparen(F(left, 'argument'));
                // *(int *)vector_at(v, i) = x
                let c = a; while (c.type === 'cast_expression') c = unparen(F(c, 'value'));
                if (c.type === 'call_expression' && !runtime.get(F(c, 'function').text) && !funs.has(F(c, 'function').text) && LIB.isCall(F(c, 'function').text)) {
                    const x = expr(c);
                    if (x.t && x.t.t === 'at') { mutate(val(x.e.o), e); if (o === '=') return one({ k: 'assign', to: x.e, val: coerce(expr(right, x.t.of), x.t.of, e) }); return one(compound(x.e, x.t.of, o.slice(0, -1), right, e)); }
                }
                // *Vec_int_at(v, i) += x  (what ext_c writes)
                if (a.type === 'call_expression') { const w = runtime.get(F(a, 'function').text); if (w && w.op === 'at') { const x = expr(a); mutate(val(x.e.o), e); if (o === '=') return one({ k: 'assign', to: x.e, val: coerce(expr(right, x.t), x.t, e) }); return one(compound(x.e, x.t, o.slice(0, -1), right, e)); } }
                no('a write through a pointer', e);
            }
            return no('an assignment to this', e);
        }
        // an entry of a table is changed as `table[k] = table[k] + x`
        const spelled = (s) => (s.k === 'aug' ? { k: 'assign', to: s.to, val: bin(s.op, JSON.parse(JSON.stringify(s.to)), s.val) } : s);
        function compound(to, t, o, right, n) {
            const x = expr(right, t);
            if (t.t === 'int') {
                const r = coerce(x, x.t === BOOL ? INT : x.t === FLOAT ? no('a fraction added to a whole number', n) : INT, n);
                if (o === '/' || o === '%') return { k: 'assign', to, val: { k: 'call', fn: o === '/' ? 'c_div' : 'c_mod', args: [JSON.parse(JSON.stringify(to)), r] } };
                return { k: 'aug', to, op: o, val: r };
            }
            if (t === FLOAT && /^[+\-*/]$/.test(o)) return { k: 'aug', to, op: o, val: coerce(x, FLOAT, n) };
            return no('a compound assignment on this value', n);
        }

        // is this function filling in a fresh struct?

        const fills = new Set();
        const initialising = (c) => c.e.k === 'name' && fills.has(c.e.v);

        function printf(n) {
            const args = named(F(n, 'arguments')), name = F(n, 'function').text;
            if (name === 'fputs') { // to standard output only: anywhere else is refused rather than lost
                const x = expr(args[0]); if (x.t !== STR || !args[1] || args[1].text !== 'stdout') no('fputs other than a string to stdout', n); return { k: 'emit', parts: [x.e], nl: false };
            }
            if (name === 'puts') { const x = expr(args[0]); if (x.t !== STR) no('puts of something that is not a string', n); return { k: 'emit', parts: [x.e], nl: true }; }
            if (name === 'putchar') { const c = unparen(args[0]); if (c.type !== 'char_literal') no('putchar of a value', n); const s = unescape(c.text.slice(1, -1)); return { k: 'emit', parts: s === '\n' ? [] : [lit('str', s)], nl: s === '\n' }; }
            const f = unparen(args[0]);
            if (f.type !== 'string_literal' && f.type !== 'concatenated_string') no('a format that is not written out', n);
            let fmt = expr(f).e.v, at = 1, text = '', parts = [];
            const flush = () => { if (text) { parts.push(lit('str', text)); text = ''; } };
            const nl = /\n$/.test(fmt); if (nl) fmt = fmt.slice(0, -1);
            const re = /%(%|(?:\.(\d+))?(d|i|ld|lld|zu|zd|s|f|lf))|%|[^%]+/g; let m;
            while ((m = re.exec(fmt))) {
                if (m[0] === '%%') { text += '%'; continue; }
                if (m[0][0] !== '%') { text += m[0]; continue; }
                if (!m[3]) no('a format that is not supported: ' + fmt, n);
                if (at >= args.length) no('a format with too few values', n);
                const a = args[at++], x = expr(a);
                flush();
                if (m[3] === 's') { if (x.t !== STR) no('%s of something that is not a string', a); if (m[2] !== undefined) no('a precision for a string', n); parts.push(x.e); }
                else if (/f$/.test(m[3])) { if (x.t !== FLOAT) no('%f of something that is not a fraction', a); parts.push(op('fmt.fixed', x.e, lit('int', m[2] === undefined ? 6 : m[2]))); }
                else { if (m[2] !== undefined) no('a precision for a whole number', n); const y = asInt(x); if (y.t.t !== 'int' && y.t.t !== 'char') no('%d of something that is not a whole number', a); parts.push(op('conv.str', y.e)); }
            }
            flush();
            if (at !== args.length) no('a format with unused values', n);
            return { k: 'emit', parts, nl };
        }

        // C does not say which argument is computed first
        function ordered(node) {
            const calls = all(node, 'call_expression').filter((c) => { const t = F(c, 'function').text, g = funs.get(t), w = runtime.get(t); return (g && (g.mutates || g.prints || g.reads)) || (!g && LIB.isCall(t) && changesIt(t)) || (w && /^(push|set|pop|insert|extend|reverse|sort|put|add|del)$/.test(w.op || '')) || (w && /^read_/.test(w.str || '')); });
            const pops = all(node, 'update_expression').filter((u) => u.parent.type === 'subscript_expression');
            const effects = calls.concat(pops);
            if (effects.length > 1) no('two changes in one statement: C does not say which comes first', node);
            if (!effects.length || /&&|\|\||\?/.test(node.text.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'/g, ''))) return;
            const e = effects[0], within = (a, b) => a.startIndex >= b.startIndex && a.endIndex <= b.endIndex;
            if (e.type === 'update_expression') { // data[count++] = ...: nothing else in the statement may look at that count
                const what = squash(F(e, 'argument').text);
                if (all(node, 'field_expression').some((x) => squash(x.text) === what && !within(x, e))) no('a count is read and changed in one statement: C does not say which comes first', node);
                return;
            }
            const g = funs.get(F(e, 'function').text);
            if (g && !g.mutates && !g.reads) return;
            const looks = all(node, 'field_expression').concat(all(node, 'subscript_expression'), all(node, 'call_expression').filter((c) => c !== e && named(F(c, 'arguments')).some((a) => { const x = unparen(a); const v = x.type === 'pointer_expression' ? unparen(F(x, 'argument')) : x; const s = v.type === 'identifier' && lookup(v.text); return s && isCont(s.type); })));
            if (looks.some((x) => !within(x, e) && !within(e, x))) no('a container is read and changed in one statement: C does not say which comes first', node);
        }

        function statement(n, list, i) {
            switch (n.type) {
                case 'compound_statement': return one(...body(n));
                case 'expression_statement': {
                    const e = named(n)[0]; if (!e) return one();
                    ordered(n);
                    const entry = appendEntry(list, i); if (entry) return entry;
                    const gone = removal(n, list, i); if (gone) return gone;
                    if (e.type === 'assignment_expression') {
                        // data[count++] = x  /  data[++top] = x  /  data[count] = x; count++
                        const l = unparen(F(e, 'left'));
                        if (opOf(e) === '=' && l.type === 'subscript_expression' && unparen(F(l, 'argument')).type === 'field_expression') {
                            const d = dataOf(unparen(F(l, 'argument')));
                            if (d && d.c.t.t === 'seq') {
                                const idx = unparen(F(l, 'index'));
                                let push = false, used = 0;
                                if (idx.type === 'update_expression') {
                                    const c = counterOf(F(idx, 'argument')), prefix = idx.children[0].type === '++';
                                    push = !!(c && sameCont(c.c, d.c) && opOf(idx) === '++' && (d.r.off === -1) === prefix);
                                } else if (d.r.off === 0 && relative(idx, d.c) === 0) {
                                    let j = i + 1; while (j < list.length && list[j].type === 'comment') j++;
                                    const nx = list[j] && list[j].type === 'expression_statement' && named(list[j])[0];
                                    const t = nx && (nx.type === 'update_expression' && opOf(nx) === '++' ? F(nx, 'argument') : nx.type === 'assignment_expression' && opOf(nx) === '+=' && F(nx, 'right').text === '1' ? F(nx, 'left') : null);
                                    const c = t && counterOf(t);
                                    if (c && sameCont(c.c, d.c)) { push = true; used = j - i; }
                                }
                                if (push) {
                                    if (idx.type === 'update_expression' && all(F(e, 'right'), 'field_expression').some((x) => F(x, 'field').text === d.r.counter)) no('the pushed value depends on the count', e);
                                    mutate(d.c, e);
                                    const x = expr(F(e, 'right'), d.c.t.elem);
                                    return { out: [{ k: 'expr', e: op('list.append', d.c.e, coerce(x, d.c.t.elem, e)) }], used };
                                }
                            }
                        }
                        const c = fieldsAssigned(e) && !fills.size ? counting(e, list, i) : null; if (c) return c;
                        return assignment(e, list, i);
                    }
                    if (e.type === 'update_expression') {
                        const t = unparen(F(e, 'argument'));
                        const c = counting(e, list, i); if (c) return c;
                        const o = opOf(e) === '++' ? '+' : '-';
                        if (t.type === 'identifier') { const v = lookup(t.text); if (!v || v.type.t !== 'int') no('++ on this', e); touched.add(v); if (o === '-') v.natural = false; return one({ k: 'aug', to: nm(v.py, v.type), op: o, val: lit('int', 1) }); }
                        if (t.type === 'subscript_expression') { const s = subscript(t, true); if (s.read || s.t.t !== 'int') no('++ on this', e); mutate(s.o, e); const done = { k: 'aug', to: { k: 'index', o: s.o.e, i: s.i.e }, op: o, val: lit('int', 1) }; return one(s.o.t.t === 'map' ? spelled(done) : done); }
                        if (t.type === 'field_expression' && unparen(F(t, 'argument')).type === 'subscript_expression') {
                            const a = unparen(F(t, 'argument')), d = dataOf(unparen(F(a, 'argument'))), cur = d && d.r.pair && cursorFor(F(a, 'index'), d.c);
                            if (cur && F(t, 'field').text === d.r.valField && d.c.t.val.t === 'int') { mutate(d.c, e); return one(spelled({ k: 'aug', to: { k: 'index', o: d.c.e, i: cur.key }, op: o, val: lit('int', 1) })); }
                        }
                        return no('++ on this', e);
                    }
                    if (e.type === 'call_expression') {
                        const name = F(e, 'function').text, args = named(F(e, 'arguments'));
                        if ((name === 'printf' || name === 'puts' || name === 'putchar' || name === 'fputs') && !funs.has(name)) return one(printf(e));
                        if (name === 'free') return one();
                        if (name === 'fflush' && /^\(?stdout\)?$/.test(F(e, 'arguments').text.replace(/[()]/g, ''))) return one();
                        if (name === 'fprintf' && args[0] && args[0].text === 'stderr') {
                            let j = i + 1; while (j < list.length && list[j].type === 'comment') j++;
                            if (!list[j] || !/^(exit\((1|EXIT_FAILURE)\)|abort\(\));$/.test(squash(list[j].text))) return one(); // a message for whoever is debugging
                            return { out: [{ k: 'raise', val: lit('str', args[1] && args[1].type === 'string_literal' ? unescape(args[1].text.slice(1, -1)).replace(/\n$/, '') : 'error') }], used: j - i };
                        }
                        if (name === 'exit' && /^\((1|EXIT_FAILURE)\)$/.test(squash(F(e, 'arguments').text))) return one({ k: 'raise', val: lit('str', 'error') });
                        const w = runtime.get(name);
                        if (w && w.plain === 'die') return one({ k: 'raise', val: lit('str', expr(args[0]).e.v || 'error') });
                        const g = funs.get(name);
                        if (g && (g.role === 'init' || g.role === 'free')) {
                            const x = expr(args[0]);
                            if (x.e.k !== 'name') no('initialising or freeing something that is not a variable', e);
                            const v = [...scopes].reverse().map((s) => [...s.values()].filter((y) => y.py === x.e.v)[0]).filter(Boolean)[0];
                            if (g.role === 'free') { if (g.empties) freed.set(v, e.endIndex); return one(); }
                            freed.delete(v);
                            if (v.fresh) { v.fresh = false; return one(); }
                            if (x.t.t !== 'seq') no('a table is initialised again', e);
                            return one({ k: 'while', cond: cmp('>', len(x.e), lit('int', 0)), body: [{ k: 'expr', e: op('list.pop', x.e) }] });
                        }
                        if (name === 'assert') { if (all(F(e, 'arguments'), 'call_expression').some((a) => { const t = F(a, 'function').text, g2 = funs.get(t); return g2 ? g2.mutates || g2.prints : changesIt(t); }) || all(F(e, 'arguments'), 'update_expression').length) no('an assert that does something', e); return one(); }
                        if (/^pthread_(mutex|spin|rwlock)_(init|destroy|lock|unlock|rdlock|wrlock)$/.test(name) && !g) return one();
                        const x = expr(e);
                        if (x.e.k === 'stmts') return { out: x.e.body };
                        if (x.e.k === 'setitem') return one({ k: 'assign', to: { k: 'index', o: x.e.o, i: x.e.i }, val: x.e.val });
                        if (x.e.k === 'extend') return one({ k: 'aug', to: x.e.o, op: '+', val: x.e.val });
                        if (x.e.k !== 'call') return one();
                        return one({ k: 'expr', e: x.e });
                    }
                    if (e.type === 'cast_expression' && /void/.test(F(e, 'type').text)) return one();
                    return no('an expression with no effect', n);
                }
                case 'declaration': {
                    ordered(n);
                    const typeNode = F(n, 'type');
                    const decls = n.namedChildren.filter((c) => /declarator|^identifier$/.test(c.type));
                    const out = [];
                    for (const d of decls) {
                        if (d.type === 'function_declarator') continue;
                        const inner = d.type === 'init_declarator' ? F(d, 'declarator') : d;
                        const base = typeNode.type === 'struct_specifier' && F(typeNode, 'body') ? {} : baseType(typeNode, structs, world.typedefs);
                        const value = d.type === 'init_declarator' ? F(d, 'value') : null;
                        const name = declName(inner), shape = declShape(inner);
                        // Vec *v = malloc(sizeof *v)
                        if (base.struct && shape.stars === 1 && value && /^(\([\w\s*]*\))?(malloc|calloc)\(/.test(squash(value.text))) {
                            const t = world.typeOfStruct(base.struct, typeNode);
                            const v = declare(name, t, { byValue: false }); fills.add(v.py);
                            out.push(assignName(v, emptyOf(t), true)); continue;
                        }
                        const c = ctype(typeNode, inner, false);
                        if (c.type.t === 'char') no('a char variable', d);
                        if (c.lib && (!value || /^(NULL|0)$/.test(value.text) || /^\{\s*0/.test(value.text))) { const v = declare(name, c.type, { byValue: false, fresh: true }); out.push(assignName(v, emptyOf(c.type), true)); continue; }
                        if (isCont(c.type) && !c.array) {
                            if (!value) {
                                if (!c.byValue) { declare(name, c.type, { byValue: false }); continue; }
                                const v = declare(name, c.type, { byValue: false, fresh: true }); fills.add(v.py); out.push(assignName(v, emptyOf(c.type), true)); continue;
                            }
                            const u = unparen(value);
                            if (c.byValue && u.type !== 'call_expression' && u.type !== 'initializer_list' && u.type !== 'compound_literal_expression') no('a whole struct is copied', d);
                            const x = initial(value, c, d);
                            const v = declare(name, c.type, { byValue: false }); out.push(assignName(v, x.e, true)); continue;
                        }
                        if (c.array) {
                            let x;
                            if (value) x = initial(value, c, d);
                            else { if (!c.array.size) no('an array of unknown size', d); const size = coerce(expr(c.array.size), INT, d); x = val(op('list.filled', zero(c.type.elem, d), size), c.type); }
                            const v = declare(name, c.type, { local_array: true }); out.push(assignName(v, x.e, true)); continue;
                        }
                        if (!value) { declare(name, c.type, {}); continue; }
                        const x = initial(value, c, d);
                        const natural = nonNegative(x.e) && !assigns(f.node, name);
                        const v = declare(name, c.type, { natural }); out.push(assignName(v, x.e, true));
                    }
                    return { out };
                }
                case 'return_statement': {
                    ordered(n);
                    const e = named(n)[0];
                    if (isMain) { if (e && !/^(0|EXIT_SUCCESS)$/.test(e.text.replace(/[()]/g, ''))) no('main returns an exit status', n); return one({ k: 'ret' }); }
                    if (!e) return one({ k: 'ret' });
                    if (isCont(f.ret)) { const u = unparen(e); const x = expr(u, f.ret); const copied = x.e.k === 'name' && f.params.some((p, k) => p.byValue && params[k].name === x.e.v); if (copied) no('a container handed in is returned: it would be shared where C copies', n); return one({ k: 'ret', val: coerce(x, f.ret, n) }); }
                    const x = expr(e, f.ret);
                    return one({ k: 'ret', val: coerce(x, f.ret, n) });
                }
                case 'if_statement': {
                    if (growth(n) || outOfMemory(n, list, i)) return one();
                    ordered(F(n, 'condition'));
                    const c = expr(F(n, 'condition')), cond = truth(c, n);
                    const known = fold(cond);
                    if (known.k === 'lit') { let els = F(n, 'alternative'); if (els && els.type === 'else_clause') els = named(els)[0]; return one(...(known.v === 'true' ? body(F(n, 'consequence')) : els ? body(els) : [])); }
                    const o = { k: 'if', cond: known, then: body(F(n, 'consequence')) };
                    let alt = F(n, 'alternative'); if (alt && alt.type === 'else_clause') alt = named(alt)[0];
                    if (alt) o.else = alt.type === 'if_statement' ? inScope(() => statement(alt, [alt], 0).out) : body(alt);
                    return one(o);
                }
                case 'while_statement': {
                    ordered(F(n, 'condition'));
                    return one({ k: 'while', cond: truth(expr(F(n, 'condition')), n), body: body(F(n, 'body')) });
                }
                case 'for_statement': return removal(n, list, i) || inScope(() => forLoop(n, list, i));
                case 'break_statement': return one({ k: 'brk' });
                case 'continue_statement': return one({ k: 'cont' });
            }
            return no('a statement that is not supported: ' + n.type.replace('_statement', ''), n);
        }

        const used_elsewhere = (name, loop) => all(f.node, 'identifier').some((x) => x.text === name && !(x.startIndex >= loop.startIndex && x.endIndex <= loop.endIndex) && x.parent.type !== 'declaration' && !(x.parent.type === 'assignment_expression' && x.parent.parent.type === 'for_statement') && !insideForOf(x, name));
        const insideForOf = (x, name) => { for (let p = x.parent; p; p = p.parent) if (p.type === 'for_statement') { const h = header(p); if (h && h.name === name && !h.declared) return true; } return false; };

        function forLoop(n, list, i) {
            const h = header(n), bodyNode = F(n, 'body');
            const own = h && (h.declared || !used_elsewhere(h.name, n)) && !assigns(bodyNode, h.name);
            if (own) {
                const m = tableLoop(n, h);
                if (m) {
                    const s = search(n, h, m);
                    if (s) {
                        // what follows is reached only when the key was not there
                        scopes[scopes.length - 2].set('?searched ' + JSON.stringify([m.c.e, s.key]), {});
                        return one({ k: 'if', cond: op('coll.contains', m.c.e, s.key), then: s.out });
                    }
                    if (usesPosition(bodyNode, h.name, m) && !lengthChanges(bodyNode)) {
                        const key = declare(fresh('key'), m.c.t.key, {});
                        scopes[scopes.length - 1].set(h.name, { py: null, type: INT, cursor: { of: m.c, key: nm(key.py, key.type) } });
                        facts.iterated.add(m.r.id);
                        return one({ k: 'foreach', var: key.py, iter: m.c.e, body: body(bodyNode) });
                    }
                    no('a table walked in a way that is not over its entries', n);
                }
                // for (i = 0; i < shlen(m); i++) m[i].key, m[i].value
                const sized = unparen(h.bound);
                if (sized.type === 'call_expression' && /^(sh|hm)lenu?$/.test(F(sized, 'function').text) && h.step === 1 && h.cop === '<' && h.from.text === '0') {
                    const table = expr(named(F(sized, 'arguments'))[0]);
                    const uses = all(bodyNode, 'identifier').filter((x) => x.text === h.name);
                    if (table.t.t !== 'map' || lengthChanges(bodyNode) || !uses.every((x) => { const p = x.parent; return p.type === 'subscript_expression' && p.parent.type === 'field_expression' && squash(F(p, 'argument').text) === squash(named(F(sized, 'arguments'))[0].text); })) no('a table walked in a way that is not over its entries', n);
                    const key = declare(fresh('key'), table.t.key, {});
                    scopes[scopes.length - 1].set(h.name, { py: null, type: INT, cursor: { of: table, key: nm(key.py, key.type) } });
                    facts.iterated.add(table.t.r);
                    return one({ k: 'foreach', var: key.py, iter: table.e, body: body(bodyNode) });
                }
                // the loop ext_c writes over a dictionary or set
                const bm = unparen(h.bound);
                if (bm.type === 'field_expression' && F(bm, 'field').text === 'count') {
                    const x = expr(F(bm, 'argument'));
                    if (x.t.t === 'map' && !x.t.r) {
                        const stmts = named(bodyNode), q = squash(unparen(F(bm, 'argument')).text) + '->entries[' + h.name + ']';
                        let k = 0;
                        if (stmts[k] && /^if\(\w+->size!=\w+\)die\(/.test(squash(stmts[k].text))) k++;
                        if (!stmts[k] || squash(stmts[k].text) !== 'if(!' + q + '.used)continue;') no('the inside of a table is used', n);
                        const d = stmts[k + 1]; const init = d && d.type === 'declaration' && named(d).filter((c) => c.type === 'init_declarator')[0];
                        if (!init || squash(F(init, 'value').text) !== q + '.key') no('the inside of a table is used', n);
                        const v = declare(declName(F(init, 'declarator')), x.t.key, {});
                        return one({ k: 'foreach', var: v.py, iter: x.e, body: inScope(() => block(bodyNode.namedChildren.slice(bodyNode.namedChildren.findIndex((c) => c.startIndex === d.startIndex) + 1))) });
                    }
                }
                const from = expr(h.from), bound = expr(h.bound);
                const stable = !all(h.bound, 'identifier').some((x) => assigns(bodyNode, x.text)) && !all(h.bound, 'call_expression').some((c) => { const g = funs.get(F(c, 'function').text); return g && (g.mutates || g.prints || g.reads); }) &&
                    !((all(h.bound, 'field_expression').length || all(h.bound, 'call_expression').length) && lengthChanges(bodyNode)) && !all(h.bound, 'subscript_expression').length;
                if (stable && from.t.t === 'int' && bound.t.t === 'int') {
                    const v = declare(h.name, INT, { natural: h.step > 0 && nonNegative(from.e) });
                    const to = h.cop === '<=' ? plus(bound.e, 1) : h.cop === '>=' ? plus(bound.e, -1) : bound.e;
                    const o = { k: 'forrange', var: v.py, from: from.e, to, body: body(bodyNode) };
                    if (h.step !== 1) o.step = h.step > 0 ? lit('int', h.step) : { k: 'un', op: '-', e: lit('int', -h.step) };
                    return one(o);
                }
            }
            // any other loop: first; while (condition) { body; step }
            const init = F(n, 'initializer'), cond = F(n, 'condition'), upd = F(n, 'update');
            if (upd && all(bodyNode, 'continue_statement').length) no('continue in a loop whose step has to run', n);
            const out = [];
            if (init) out.push(...(init.type === 'declaration' ? statement(init, [init], 0).out : statement(wrapExpr(init), [wrapExpr(init)], 0).out));
            if (cond) ordered(cond);
            const test = cond ? truth(expr(cond), cond) : lit('bool', 'true');
            const inner = body(bodyNode);
            if (upd) inner.push(...statement(wrapExpr(upd), [wrapExpr(upd)], 0).out);
            out.push({ k: 'while', cond: test, body: inner });
            return { out };
        }
        const wrapExpr = (e) => ({ type: 'expression_statement', namedChildren: [e], startIndex: e.startIndex, endIndex: e.endIndex, startPosition: e.startPosition, endPosition: e.endPosition, text: e.text + ';', isNamed: () => true, childForFieldName: () => null, children: [e], parent: e.parent });

        // ----- the function -----
        const params = isMain ? [] : f.params.map((p) => { const v = declare(p.name, p.type, { byValue: !!p.byValue }); return { name: v.py, ty: irTy(p.type) }; });
        // the functions of a chained hash table are already known
        if (f.chain) {
            const c = f.chain, d = params[0] && nm(params[0].name, f.params[0].type), k = params[1] && nm(params[1].name, f.params[1].type), v = params[2] && nm(params[2].name, f.params[2].type);
            const written = (x, t) => (x === '§V' ? v : t === STR ? lit('str', unescape(x.slice(1, -1))) : t === FLOAT ? lit('float', /\./.test(x) ? x : x + '.0') : lit('int', x));
            const done = (role, body, ret) => ({ k: 'func', name: f.py, params, ret: ret || T.void, body, _role: role });
            if (c.kind === 'init' || c.kind === 'free') { f.role = c.kind; f.empties = true; return done(c.kind, [{ k: 'pass' }]); }
            if (c.kind === 'new') return done(undefined, [{ k: 'ret', val: op('dict.new') }], irTy(f.ret));
            const t = f.params[0].type, there = () => op('coll.contains', d, k), at = () => ({ k: 'index', o: d, i: k });
            if (c.kind === 'put') return done(undefined, [{ k: 'expr', e: op('dict.put', d, k, v) }]);
            if (c.kind === 'get') return done(undefined, [{ k: 'ret', val: op('dict.get_default', d, k, written(c.fallback, t.val)) }], irTy(t.val));
            if (c.kind === 'has') return done(undefined, [{ k: 'ret', val: there() }], T.bool);
            const by = c.by === '§V' ? v : lit(t.val === FLOAT ? 'float' : 'int', t.val === FLOAT ? '1.0' : '1');
            return done(undefined, [{ k: 'if', cond: there(), then: [{ k: 'assign', to: at(), val: bin('+', at(), by) }], else: [{ k: 'assign', to: at(), val: written(c.start, t.val) }] }]);
        }
        // init and free functions only set up or release the struct
        const first = f.params[0];
        if (first && first.type && isCont(first.type) && f.ret === VOID && f.params.length >= 1 && !isMain) {
            const r = reprOf(first.type), stmts = named(F(f.node, 'body'));
            const texts = stmts.map((s) => squash(s.text));
            const field = (x) => first.name + '(->|\\.)' + x;
            const release = (t) => /^free\(/.test(t) || /^for\(.*\)\{?free\([^;]*\);\}?$/.test(t);
            const reset = (t) => new RegExp('^' + field('(\\w+)') + '=(NULL|0|-1|' + field('\\w+') + '=0);$').test(t);
            const setup = (t) => reset(t) || new RegExp('^' + field('\\w+') + '=(\\([\\w*]+\\))?(malloc|calloc)\\(').test(t) || new RegExp('^' + field(r.cap) + '=\\w+;$').test(t) || /^if\(![\w>.\-]+\)/.test(t);
            const counterReset = texts.some((t) => new RegExp('^' + field(r.counter) + '=' + r.off + ';$').test(t) || new RegExp('^' + field(r.counter) + '=' + field(r.cap || r.counter) + '=0;$').test(t));
            if (texts.length && texts.some(release) && texts.every((t) => release(t) || reset(t))) { f.role = 'free'; f.empties = counterReset; }
            else if (f.params.length === 1 && counterReset && texts.every((t) => setup(t))) f.role = 'init';
            if (f.role) return { k: 'func', name: f.py, params, ret: T.void, body: [{ k: 'pass' }], _role: f.role };
        }
        const stmts = block(F(f.node, 'body').namedChildren);
        for (const [v, end] of freed) {
            if (all(f.node, 'identifier').some((x) => v && pyName(x.text) === v.py && x.startIndex > end)) no('a container is used after it is freed');
        }
        if (isMain) { while (stmts.length && stmts[stmts.length - 1].k === 'ret') stmts.pop(); }
        const out = lines(stmts, f, world, used);
        const o = { k: 'func', name: f.py, params, ret: isMain ? T.void : irTy(f.ret), body: out.length ? out : [{ k: 'pass' }] };
        const before = []; for (let p = f.node.previousNamedSibling; p && p.type === 'comment'; p = p.previousNamedSibling) before.unshift(p.text.replace(/^\/\/\s?/, '').replace(/^\/\*+\s?|\s?\*+\/$/g, '').trim());
        if (before.length) o.c = { b: before };
        return o;
    }

    // ---------- printing in pieces ----------
    // C prints a line in several calls; the other side gets one print per line, so the pieces are gathered first.
    function lines(stmts, f, world, used) {
        const join = (parts) => (parts.length ? parts.reduce((a, b) => op('str.concat', a, b)) : lit('str', ''));
        const inner = (s) => [s.then, s.else, s.body].filter(Boolean);
        const open = (list) => { let pending = false; for (const s of list) { if (s.k === 'emit') pending = !s.nl; else if (!pending && inner(s).some(open)) pending = true; } return pending; };
        const printer = (e) => { let hit = false; IR.walkExpr(e, (x) => { if (x.k === 'call' && x.fn) world.funs.forEach((g) => { if (g.py === x.fn && g.prints) hit = true; }); }); return hit; };
        const guard = (s, loop) => {
            if (s.k === 'ret' || s.k === 'raise' || (!loop && (s.k === 'brk' || s.k === 'cont'))) no('the program leaves while a line is half printed');
            ['e', 'val', 'cond', 'to', 'from', 'iter'].forEach((k) => { if (s[k] && typeof s[k] === 'object' && printer(s[k])) no('a function that prints is called while a line is half printed'); });
        };
        let n = 0;
        const gather = (s, buf, loop) => {
            if (s.k === 'emit') { const parts = s.parts.concat(s.nl ? [lit('str', '\n')] : []); return { k: 'aug', to: nm(buf, STR), op: '+', val: join(parts), c: s.c }; }
            guard(s, loop);
            const o = Object.assign({}, s), l = loop || s.k === 'forrange' || s.k === 'foreach' || s.k === 'while';
            ['then', 'else', 'body'].forEach((k) => { if (o[k]) o[k] = o[k].map((x) => gather(x, buf, l)); });
            return o;
        };
        const print = (parts, s) => ({ k: 'expr', e: op('io.print_line', join(parts)), c: s.c });
        const block = (list) => {
            const out = []; let buf = null;
            for (const s of list) {
                if (buf) {
                    if (s.k === 'emit' && s.nl) { out.push(print([nm(buf, STR)].concat(s.parts), s)); buf = null; }
                    else out.push(gather(s, buf, false));
                    continue;
                }
                if (s.k === 'emit') {
                    if (s.nl) { out.push(print(s.parts, s)); continue; }
                    buf = 'line' + (n++ || ''); while (used.has(buf)) buf = 'line' + n++;
                    out.push({ k: 'assign', to: nm(buf, STR), val: join(s.parts), ty: T.str, c: s.c }); continue;
                }
                if (inner(s).some(open)) {
                    buf = 'line' + (n++ || ''); while (used.has(buf)) buf = 'line' + n++;
                    out.push({ k: 'assign', to: nm(buf, STR), val: lit('str', ''), ty: T.str });
                    out.push(gather(s, buf, false)); continue;
                }
                const o = Object.assign({}, s);
                ['then', 'else', 'body'].forEach((k) => { if (o[k]) o[k] = block(o[k]); });
                out.push(o);
            }
            if (buf) no('output that does not end with a new line');
            return out;
        };
        return block(stmts);
    }

    // ---------- after translation ----------
    const meta = (node, k) => k === 'ty' || (k === 'c' && node.k !== 'cond'); // comments; a conditional's condition is also called c
    const walk = (n, f) => { if (Array.isArray(n)) n.forEach((x) => walk(x, f)); else if (n && typeof n === 'object') { f(n); Object.keys(n).forEach((k) => { if (!meta(n, k)) walk(n[k], f); }); } };
    const isContTy = (t) => t && /^(list|dict|set)$/.test(t.t);

    // Looking through a list for a value is `in`; answering yes or no by an `if` is answering the test.
    function searches(ir) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const uses = (node, v) => { let hit = false; walk(node, (x) => { if (x.k === 'name' && x.v === v) hit = true; }); return hit; };
        const found = (s) => {
            if (s.k !== 'forrange' || s.step || s.from.k !== 'lit' || s.from.v !== '0' || s.to.op !== 'coll.len' || s.body.length !== 1) return null;
            const list = s.to.args[0], t = s.body[0];
            if (list.k !== 'name' || t.k !== 'if' || t.else || t.cond.k !== 'cmp' || t.cond.op !== '==' || !t.then.length || t.then[t.then.length - 1].k !== 'ret') return null;
            const at = (e) => e.k === 'index' && same(e.o, list) && e.i.k === 'name' && e.i.v === s.var;
            const x = at(t.cond.l) ? t.cond.r : at(t.cond.r) ? t.cond.l : null;
            if (!x || uses(x, s.var) || uses(t.then, s.var)) return null;
            return { k: 'if', cond: op('coll.contains', list, x), then: t.then, c: s.c };
        };
        const yes = (b, v) => b.length === 1 && b[0].k === 'ret' && b[0].val && b[0].val.k === 'lit' && b[0].val.t === 'bool' && b[0].val.v === v;
        const go = (body) => {
            const out = body.map((s) => { const f = found(s) || s; const o = Object.assign({}, f); ['then', 'else', 'body'].forEach((k) => { if (o[k]) o[k] = go(o[k]); }); return o; });
            for (let i = 0; i + 1 < out.length; i++) if (out[i].k === 'if' && !out[i].else && yes(out[i].then, 'true') && yes([out[i + 1]], 'false')) out.splice(i, 2, { k: 'ret', val: out[i].cond, c: out[i].c });
            return out;
        };
        ir.body = ir.body.map((f) => Object.assign({}, f, { body: go(f.body) }));
    }

    // A function that is one operation on its containers disappears into its callers.
    function inline(ir, order) {
        const funcs = {}; ir.body.forEach((f) => { funcs[f.name] = f; });
        const gone = new Set();
        const template = (f) => {
            const container = (f.params.length && isContTy(f.params[0].ty)) || isContTy(f.ret);
            if (!container || f.name === 'main') return null;
            const b = f.body.filter((s) => s.k !== 'comment');
            if (!f.params.length && b.length === 2 && b[0].k === 'assign' && b[0].to.k === 'name' && b[1].k === 'ret' && b[1].val.k === 'name' && b[1].val.v === b[0].to.v && isEmpty(b[0].val)) return { e: b[0].val, value: true };
            if (b.length !== 1) return null;
            const s = b[0];
            if (s.k === 'ret' && s.val) return { e: s.val, value: true };
            if (s.k === 'expr') return { e: s.e, value: false };
            if (s.k === 'assign' && s.to.k === 'index') return { set: s, value: false };
            return null;
        };
        const isEmpty = (e) => (e.k === 'call' && (e.op === 'list.new' || e.op === 'dict.new' || e.fn === 'set') && !e.args.length);
        const simple = (e) => e.k === 'name' || e.k === 'lit';
        const usesOf = (e, params) => { const seq = []; const go = (x) => { if (Array.isArray(x)) x.forEach(go); else if (x && typeof x === 'object') { if (x.k === 'name' && params.indexOf(x.v) >= 0) seq.push(x.v); else Object.keys(x).forEach((k) => { if (!meta(x, k)) go(x[k]); }); } }; go(e); return seq; };
        const subst = (e, map) => { if (Array.isArray(e)) return e.map((x) => subst(x, map)); if (!e || typeof e !== 'object') return e; if (e.k === 'name' && map.has(e.v)) return JSON.parse(JSON.stringify(map.get(e.v))); const o = {}; Object.keys(e).forEach((k) => { o[k] = meta(e, k) ? e[k] : subst(e[k], map); }); return o; };
        for (let round = 0; round < 4; round++) {
            Object.keys(funcs).forEach((name) => {
                if (gone.has(name)) return;
                const f = funcs[name], t = template(f);
                if (!t) return;
                let self = false; walk(f.body, (x) => { if (x.k === 'call' && x.fn === name) self = true; });
                if (self) return;
                const params = f.params.map((p) => p.name);
                const seq = usesOf(t.e || [t.set.to, t.set.val], params);
                const ordered = seq.length === params.length && seq.every((x, i) => x === params[i]);
                let missed = false;
                const rewrite = (x) => {
                    if (Array.isArray(x)) return x.map(rewrite);
                    if (!x || typeof x !== 'object') return x;
                    const o = {}; Object.keys(x).forEach((k) => { o[k] = meta(x, k) ? x[k] : rewrite(x[k]); });
                    const target = o.k === 'expr' && o.e && o.e.k === 'call' && o.e.fn === name ? o.e : o.k === 'call' && o.fn === name ? o : null;
                    if (!target) return o;
                    // arguments may be moved into the expression only if that computes them once and in the same order
                    if (!(target.args.every(simple) || ordered) || (t.set && o.k !== 'expr')) { missed = true; return o; }
                    const map = new Map(params.map((p, i) => [p, target.args[i]]));
                    if (o.k === 'expr') { if (t.set) return { k: 'assign', to: subst(t.set.to, map), val: subst(t.set.val, map), c: o.c }; return { k: 'expr', e: subst(t.e, map), c: o.c }; }
                    if (!t.value) { missed = true; return o; }
                    return subst(t.e, map);
                };
                ir.body = ir.body.map((g) => { if (g.name === name) return g; const b = rewrite(g.body); const n = Object.assign({}, g, { body: b }); funcs[g.name] = n; return n; });
                if (!missed) gone.add(name);
            });
        }
        Object.keys(funcs).forEach((name) => { if (funcs[name]._role) gone.add(name); });
        // an expression statement left with nothing to do goes
        const clean = (body) => body.filter((s) => !(s.k === 'expr' && s.e && (s.e.k !== 'call' || s.e.op === 'coll.len'))).map((s) => { const o = Object.assign({}, s); ['then', 'else', 'body'].forEach((k) => { if (o[k]) o[k] = clean(o[k]); }); return o; });
        ir.body = ir.body.filter((f) => !gone.has(f.name)).map((f) => Object.assign({}, f, { body: clean(f.body).length ? clean(f.body) : [{ k: 'pass' }] }));
        // C's division rounds toward zero
        const called = new Set(); walk(ir.body, (x) => { if (x.k === 'call' && x.fn) called.add(x.fn); });
        const a = () => ({ k: 'name', v: 'a' }), b = () => ({ k: 'name', v: 'b' }), two = [{ name: 'a', ty: T.int }, { name: 'b', ty: T.int }];
        const abs = (x) => op('num.abs', x);
        const negate = (x) => ({ k: 'un', op: '-', e: x });
        if (called.has('c_mod')) ir.body.unshift({ k: 'func', name: 'c_mod', params: two, ret: T.int, body: [{ k: 'assign', to: { k: 'name', v: 'r' }, val: bin('%', abs(a()), abs(b())) }, { k: 'if', cond: cmp('<', a(), lit('int', 0)), then: [{ k: 'ret', val: negate({ k: 'name', v: 'r' }) }] }, { k: 'ret', val: { k: 'name', v: 'r' } }] });
        if (called.has('c_div')) ir.body.unshift({ k: 'func', name: 'c_div', params: two, ret: T.int, body: [{ k: 'assign', to: { k: 'name', v: 'q' }, val: bin('//', abs(a()), abs(b())) }, { k: 'if', cond: cmp('!=', cmp('<', a(), lit('int', 0)), cmp('<', b(), lit('int', 0))), then: [{ k: 'ret', val: negate({ k: 'name', v: 'q' }) }] }, { k: 'ret', val: { k: 'name', v: 'q' } }] });
    }

    // A list that is only ever added to when the value is not there yet, and only asked for membership and size, is a set.
    function sets(ir) {
        const reprs = new Set();
        const note = (t) => { if (t && t._r && t.t === 'list') reprs.add(t._r); };
        ir.body.forEach((f) => { (f.params || []).forEach((p) => note(p.ty)); walk(f.body, (x) => { if (x.k === 'name') note(x.ty); }); });
        reprs.forEach((r) => {
            const mine = (e) => !!(e && e.k === 'name' && e.ty && e.ty._r === r);
            let ok = true; const guarded = new Set();
            const isIn = (c, coll, x) => c && c.k === 'call' && c.op === 'coll.contains' && JSON.stringify(c.args) === JSON.stringify([coll, x]);
            const scan = (body) => {
                // if x in s: return ...   then   s.append(x)        or        if x not in s: s.append(x)
                for (let i = 0; i < body.length; i++) {
                    const s = body[i];
                    const appendOf = (a) => (a && a.k === 'expr' && a.e.k === 'call' && a.e.op === 'list.append' && mine(a.e.args[0]) ? a.e : null);
                    if (s.k === 'if' && s.then.length && s.then[s.then.length - 1].k === 'ret') {
                        for (let j = i + 1; j < body.length; j++) { const a = appendOf(body[j]); if (a && isIn(s.cond, a.args[0], a.args[1]) && j === i + 1) guarded.add(a); }
                    }
                    if (s.k === 'if' && s.cond.k === 'not' && s.then.length) { const a = appendOf(s.then[0]); if (a && isIn(s.cond.e, a.args[0], a.args[1])) guarded.add(a); }
                    ['then', 'else', 'body'].forEach((k) => { if (s[k]) scan(s[k]); });
                }
            };
            ir.body.forEach((f) => scan(f.body));
            if (!guarded.size) return;
            const check = (x, allowed) => {
                if (Array.isArray(x)) { x.forEach((y) => check(y, false)); return; }
                if (!x || typeof x !== 'object') return;
                if (mine(x)) { if (!allowed) ok = false; return; }
                if (x.k === 'call' && x.op) {
                    const first = x.op === 'coll.len' || x.op === 'coll.contains' || (x.op === 'list.append' && guarded.has(x));
                    x.args.forEach((a, i) => check(a, first && i === 0)); return;
                }
                if (x.k === 'call' && x.fn) { x.args.forEach((a) => check(a, true)); return; }
                if (x.k === 'assign' && mine(x.to)) { const v = x.val; if (!(v.k === 'call' && (v.op === 'list.new' || v.fn))) ok = false; check(v, false); return; }
                if (x.k === 'ret') { check(x.val, true); return; }
                Object.keys(x).forEach((k) => { if (!meta(x, k)) check(x[k], false); });
            };
            ir.body.forEach((f) => check(f.body, false));
            if (!ok) return;
            const turn = (t) => { if (t && t._r === r && t.t === 'list') t.t = 'set'; };
            ir.body.forEach((f) => { (f.params || []).forEach((p) => turn(p.ty)); turn(f.ret); walk(f, (x) => {
                turn(x.ty);
                if (x.k === 'call' && x.op === 'list.new' && x.ty === undefined) x._new = true;
                if (x.k === 'assign' && x.to.k === 'name' && x.to.ty && x.to.ty._r === r && x.val.op === 'list.new') { x.val = { k: 'call', fn: 'set', args: [] }; }
                if (x.k === 'call' && x.op === 'list.append' && guarded.has(x)) x.op = 'set.add';
            }); if (f.ret && f.ret._r === r) walk(f.body, (x) => { if (x.k === 'ret' && x.val && x.val.op === 'list.new') x.val = { k: 'call', fn: 'set', args: [] }; }); });
        });
    }

    // the notes kept for the translation are taken off the tree
    function strip(ir) {
        const go = (x) => { if (Array.isArray(x)) x.forEach(go); else if (x && typeof x === 'object') { delete x._r; delete x._role; delete x._new; if (x.k === 'call' && x.ty) delete x.ty; Object.keys(x).forEach((k) => go(x[k])); } };
        go(ir);
    }

    return { read };
});
