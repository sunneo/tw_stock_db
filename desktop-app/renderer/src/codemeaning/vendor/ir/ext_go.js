/* Go frontend (hand written parser: there is no grammar) and backend for the core IR. UMD: module.exports in node, self.SpeIrGo in the page
 * (load after ir_core, ir_ops_core, ir_prep_core and ext_rust, whose shared analysis it uses).
 *   parse(source) -> { ir, natives, syntax, diags }     emit(preparedIr) -> { code, diags:[{level:'error',msg}] }
 * Anything without an exact translation becomes a native node (frontend) or an error diag (backend). Go's int is taken as 64 bit and wraps on overflow. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ir_ops_core.js'), require('./ext_rust.js').shared); else root.SpeIrGo = factory(root.FaIr, root.FaIrOps, root.SpeIrRust.shared); })(typeof self !== 'undefined' ? self : this, function (IR, OPS, X) {
    'use strict';
    const T = IR.T;
    const { walksDicts, sortedKeys, movable, typeOf, placeRoot, usage, alwaysReturns, escapes, layout, finish, scopes, pyName, namesIn, Unsupported, no, lit, nm, op, ucall, bin, cmp, asg, norm, CONTAINER } = X;

    // ---------- backend ----------
    const KW = new Set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var append bool byte cap clear close complex complex64 complex128 copy delete error false float32 float64 imag int int8 int16 int32 int64 len make max min new nil panic print println real recover rune string true uint uint8 uint16 uint32 uint64 uintptr any comparable iota init fmt os strings strconv math sort bufio io faIn'.split(' '));
    // [packages, source]
    const HELPERS = {
        faReadLine: [['bufio', 'os', 'strings'], 'var faIn = bufio.NewReader(os.Stdin)\n\nfunc faReadLine() string {\n\ts, err := faIn.ReadString(\'\\n\')\n\tif err != nil && s == "" {\n\t\tpanic("EOF when reading a line")\n\t}\n\treturn strings.TrimRight(s, "\\r\\n")\n}'],
        faReadAll: [['io', 'os'], 'func faReadAll() string {\n\tb, err := io.ReadAll(os.Stdin)\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\treturn string(b)\n}'],
        faAtoi: [['strconv', 'strings'], 'func faAtoi(s string) int {\n\tv, err := strconv.Atoi(strings.TrimSpace(s))\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\treturn v\n}'],
        faAtof: [['strconv', 'strings'], 'func faAtof(s string) float64 {\n\tv, err := strconv.ParseFloat(strings.TrimSpace(s), 64)\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\treturn v\n}'],
        faBool: [[], 'func faBool(b bool) string {\n\tif b {\n\t\treturn "True"\n\t}\n\treturn "False"\n}'],
        faFloat: [['math', 'strconv', 'strings'], 'func faFloat(x float64) string {\n\tif math.IsNaN(x) {\n\t\treturn "nan"\n\t}\n\tif math.IsInf(x, 1) {\n\t\treturn "inf"\n\t}\n\tif math.IsInf(x, -1) {\n\t\treturn "-inf"\n\t}\n\ta := math.Abs(x)\n\tif a != 0 && (a >= 1e16 || a < 1e-4) {\n\t\treturn strconv.FormatFloat(x, \'e\', -1, 64)\n\t}\n\ts := strconv.FormatFloat(x, \'f\', -1, 64)\n\tif !strings.Contains(s, ".") {\n\t\ts += ".0"\n\t}\n\treturn s\n}'],
        faFloorDiv: [[], 'func faFloorDiv(a, b int) int {\n\tq := a / b\n\tif a%b != 0 && (a < 0) != (b < 0) {\n\t\tq--\n\t}\n\treturn q\n}'],
        faMod: [[], 'func faMod(a, b int) int {\n\tr := a % b\n\tif r != 0 && (r < 0) != (b < 0) {\n\t\tr += b\n\t}\n\treturn r\n}'],
        faPow: [[], 'func faPow(b, e int) int {\n\tif e < 0 {\n\t\tpanic("negative exponent")\n\t}\n\tr := 1\n\tfor i := 0; i < e; i++ {\n\t\tr *= b\n\t}\n\treturn r\n}'],
        faDiv: [[], 'func faDiv(a, b float64) float64 {\n\tif b == 0 {\n\t\tpanic("division by zero")\n\t}\n\treturn a / b\n}'],
        faSqrt: [['math'], 'func faSqrt(x float64) float64 {\n\tif x < 0 {\n\t\tpanic("math domain error")\n\t}\n\treturn math.Sqrt(x)\n}'],
        faAbs: [[], 'func faAbs(a int) int {\n\tif a < 0 {\n\t\treturn -a\n\t}\n\treturn a\n}'],
        faMin: [[], 'func faMin(a, b int) int {\n\tif b < a {\n\t\treturn b\n\t}\n\treturn a\n}'],
        faMax: [[], 'func faMax(a, b int) int {\n\tif b > a {\n\t\treturn b\n\t}\n\treturn a\n}'],
        faGcd: [[], 'func faGcd(a, b int) int {\n\tfor b != 0 {\n\t\ta, b = b, a%b\n\t}\n\tif a < 0 {\n\t\treturn -a\n\t}\n\treturn a\n}'],
        faListMin: [[], 'func faListMin[T int | float64 | string](a []T) T {\n\tm := a[0]\n\tfor _, v := range a {\n\t\tif v < m {\n\t\t\tm = v\n\t\t}\n\t}\n\treturn m\n}'],
        faListMax: [[], 'func faListMax[T int | float64 | string](a []T) T {\n\tm := a[0]\n\tfor _, v := range a {\n\t\tif v > m {\n\t\t\tm = v\n\t\t}\n\t}\n\treturn m\n}'],
        faSum: [[], 'func faSum(a []int) int {\n\ts := 0\n\tfor _, v := range a {\n\t\ts += v\n\t}\n\treturn s\n}'],
        faContains: [[], 'func faContains[T comparable](a []T, x T) bool {\n\tfor _, v := range a {\n\t\tif v == x {\n\t\t\treturn true\n\t\t}\n\t}\n\treturn false\n}'],
        faNewSet: [[], 'func faNewSet[T comparable](_ []T) map[T]bool {\n\treturn map[T]bool{}\n}'],
        faSetAdd: [[], 'func faSetAdd[T comparable](s map[T]bool, x T) {\n\ts[x] = true\n}'],
        faSetRemove: [[], 'func faSetRemove[T comparable](s map[T]bool, x T) {\n\tif !s[x] {\n\t\tpanic("KeyError")\n\t}\n\tdelete(s, x)\n}'],
        faSetDiscard: [[], 'func faSetDiscard[T comparable](s map[T]bool, x T) {\n\tdelete(s, x)\n}'],
        faHas: [[], 'func faHas[K comparable, V any](m map[K]V, k K) bool {\n\t_, ok := m[k]\n\treturn ok\n}'],
        faGet: [[], 'func faGet[K comparable, V any](m map[K]V, k K) V {\n\tv, ok := m[k]\n\tif !ok {\n\t\tpanic("KeyError")\n\t}\n\treturn v\n}'],
        faGetOr: [[], 'func faGetOr[K comparable, V any](m map[K]V, k K, d V) V {\n\tif v, ok := m[k]; ok {\n\t\treturn v\n\t}\n\treturn d\n}'],
        faDelete: [[], 'func faDelete[K comparable, V any](m map[K]V, k K) {\n\tif _, ok := m[k]; !ok {\n\t\tpanic("KeyError")\n\t}\n\tdelete(m, k)\n}'],
        faSortedKeys: [['sort'], 'func faSortedKeys[K int | float64 | string, V any](m map[K]V) []K {\n\tr := make([]K, 0, len(m))\n\tfor k := range m {\n\t\tr = append(r, k)\n\t}\n\tsort.Slice(r, func(i, j int) bool { return r[i] < r[j] })\n\treturn r\n}'],
        faSplit: [['strings'], 'func faSplit(s, sep string) []string {\n\tif sep == "" {\n\t\tpanic("empty separator")\n\t}\n\treturn strings.Split(s, sep)\n}'],
        faSort: [['sort'], 'func faSort[T int | float64 | string](a []T) {\n\tsort.Slice(a, func(i, j int) bool { return a[i] < a[j] })\n}'],
        faSorted: [['sort'], 'func faSorted[T int | float64 | string](a []T) []T {\n\tr := append([]T{}, a...)\n\tsort.Slice(r, func(i, j int) bool { return r[i] < r[j] })\n\treturn r\n}'],
        faReverse: [[], 'func faReverse[T any](a []T) {\n\tfor i, j := 0, len(a)-1; i < j; i, j = i+1, j-1 {\n\t\ta[i], a[j] = a[j], a[i]\n\t}\n}'],
        faPop: [[], 'func faPop[T any](a *[]T) T {\n\tv := (*a)[len(*a)-1]\n\t*a = (*a)[:len(*a)-1]\n\treturn v\n}'],
        faInsert: [[], 'func faInsert[T any](a *[]T, i int, v T) {\n\tn := len(*a)\n\tif i < 0 {\n\t\ti += n\n\t\tif i < 0 {\n\t\t\ti = 0\n\t\t}\n\t} else if i > n {\n\t\ti = n\n\t}\n\t*a = append(*a, v)\n\tcopy((*a)[i+1:], (*a)[i:])\n\t(*a)[i] = v\n}'],
        faIndex: [[], 'func faIndex[T comparable](a []T, x T) int {\n\tfor i, v := range a {\n\t\tif v == x {\n\t\t\treturn i\n\t\t}\n\t}\n\tpanic("value is not in list")\n}'],
        faFilled: [[], 'func faFilled[T any](v T, n int) []T {\n\tr := []T{}\n\tfor i := 0; i < n; i++ {\n\t\tr = append(r, v)\n\t}\n\treturn r\n}'],
        faSlice: [[], 'func faSlice[T any](a []T, i, j int) []T {\n\tn := len(a)\n\tif i < 0 {\n\t\ti += n\n\t}\n\tif j < 0 {\n\t\tj += n\n\t}\n\ti = min(max(i, 0), n)\n\tj = min(max(j, 0), n)\n\tif i >= j {\n\t\treturn []T{}\n\t}\n\treturn append([]T{}, a[i:j]...)\n}'],
        faSubstr: [[], 'func faSubstr(s string, i, j int) string {\n\tr := []rune(s)\n\tn := len(r)\n\tif i < 0 {\n\t\ti += n\n\t}\n\tif j < 0 {\n\t\tj += n\n\t}\n\ti = min(max(i, 0), n)\n\tj = min(max(j, 0), n)\n\tif i >= j {\n\t\treturn ""\n\t}\n\treturn string(r[i:j])\n}'],
        faSplitInts: [['strconv', 'strings'], 'func faSplitInts(s string) []int {\n\tr := []int{}\n\tfor _, t := range strings.Fields(s) {\n\t\tv, err := strconv.Atoi(t)\n\t\tif err != nil {\n\t\t\tpanic(err)\n\t\t}\n\t\tr = append(r, v)\n\t}\n\treturn r\n}'],
        faJoinNums: [['strconv', 'strings'], 'func faJoinNums(sep string, a []int) string {\n\tr := []string{}\n\tfor _, v := range a {\n\t\tr = append(r, strconv.Itoa(v))\n\t}\n\treturn strings.Join(r, sep)\n}'],
        faFind: [['strings'], 'func faFind(s, t string) int {\n\tp := strings.Index(s, t)\n\tif p < 0 {\n\t\treturn -1\n\t}\n\treturn len([]rune(s[:p]))\n}'],
        faIsDigit: [[], 'func faIsDigit(s string) bool {\n\tfor _, c := range s {\n\t\tif c < \'0\' || c > \'9\' {\n\t\t\treturn false\n\t\t}\n\t}\n\treturn s != ""\n}']
    };
    const HELPER_OP = { faReadLine: 'io.read_line', faReadAll: 'io.read_all', faAtoi: 'conv.int', faAtof: 'conv.float', faBool: 'conv.str', faFloat: 'conv.str', faFloorDiv: 'int.floordiv', faMod: 'int.mod', faPow: 'int.pow', faDiv: 'num.div', faSqrt: 'math.sqrt', faAbs: 'num.abs', faMin: 'num.min', faMax: 'num.max', faGcd: 'math.gcd', faListMin: 'list.min', faListMax: 'list.max', faSum: 'list.sum', faContains: 'coll.contains', faHas: 'coll.contains', faGet: 'dict.get', faGetOr: 'dict.get_default', faDelete: 'dict.delete', faSortedKeys: 'dict.sorted_keys', faSplit: 'str.split_sep', faSort: 'list.sort', faSorted: 'list.sorted', faReverse: 'list.reverse', faPop: 'list.pop', faInsert: 'list.insert', faIndex: 'list.index_of', faFilled: 'list.filled', faSlice: 'list.slice', faSubstr: 'str.slice', faSplitInts: 'str.split_ints', faJoinNums: 'str.join_num', faFind: 'str.find', faIsDigit: 'str.is_digit', faSetAdd: 'set.add', faSetRemove: 'set.remove', faSetDiscard: 'set.discard' };
    const PREC = { or: 1, and: 2, cmp: 3, '+': 4, '-': 4, '|': 4, '^': 4, '*': 5, '/': 5, '%': 5, '<<': 5, '>>': 5, '&': 5, un: 6, atom: 20 };
    const strLit = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (c) => '\\x' + ('0' + c.charCodeAt(0).toString(16)).slice(-2)) + '"';

    // Go's map forgets the order a dictionary was filled in, Python keeps it: the map beside the list of its keys, handed about by pointer
    const ORDERED = [
        'type faDict[K comparable, V any] struct {\n\tm    map[K]V\n\tkeys []K\n}',
        'func faDictOf[K comparable, V any](keys []K, values []V) *faDict[K, V] {\n\td := &faDict[K, V]{m: map[K]V{}}\n\tfor i, k := range keys {\n\t\tfaDictSet(d, k, values[i])\n\t}\n\treturn d\n}',
        'func faDictSet[K comparable, V any](d *faDict[K, V], k K, v V) {\n\tif _, ok := d.m[k]; !ok {\n\t\td.keys = append(d.keys, k)\n\t}\n\td.m[k] = v\n}',
        'func faDictDelete[K comparable, V any](d *faDict[K, V], k K) {\n\tif _, ok := d.m[k]; !ok {\n\t\tpanic("KeyError")\n\t}\n\tdelete(d.m, k)\n\tfor i, x := range d.keys {\n\t\tif x == k {\n\t\t\td.keys = append(d.keys[:i], d.keys[i+1:]...)\n\t\t\tbreak\n\t\t}\n\t}\n}',
        'func faDictKeys[K comparable, V any](d *faDict[K, V]) []K {\n\treturn append([]K{}, d.keys...)\n}'
    ];
    function emit(ir0) {
        const diags = []; const error = (msg) => { if (!diags.some((d) => d.msg === msg)) diags.push({ level: 'error', msg }); };
        const ir = sortedKeys(IR.clone(ir0)), L = layout(ir, error), funcs = L.funcs, used = new Set(), pkgs = new Set();
        const byOrder = walksDicts(ir);
        const mapOf = (e) => (byOrder ? e + '.m' : e);
        const safe = (n) => (n === '_' ? 'u_' : KW.has(n) || /^fa[A-Z]/.test(n) ? n + '_' : n);
        const fname = (n) => (n === 'main' && L.entry !== 'main' ? 'main_' : n === 'main' ? 'main' : safe(n));
        const help = (h) => { used.add(h); HELPERS[h][0].forEach((p) => pkgs.add(p)); };
        const pkg = (p, s) => { pkgs.add(p); return p + '.' + s; };
        const allFns = IR.funcs(ir).concat(L.main ? [L.main] : []);
        const pty = (f, p) => p.ty || (f.locals && f.locals[p.name]) || T.unknown;
        // a list parameter whose length changes is passed as a pointer; element changes are already visible to the caller
        const modes = {}; allFns.forEach((f) => { modes[f.name] = f.params.map(() => 'val'); });
        for (let round = 0, changed = true; changed && round < 20; round++) {
            changed = false;
            allFns.forEach((f) => {
                const u = usage(f, modes);
                f.params.forEach((p, i) => { if (modes[f.name][i] === 'val' && pty(f, p).t === 'list' && u.len.has(p.name)) { modes[f.name][i] = 'ptr'; changed = true; if (u.set.has(p.name)) error('parameter ' + p.name + ' of ' + f.name + ' is both reassigned and resized'); } });
            });
        }
        let fn = null, U = null, ptrs = new Set(), tmp = 0, cur = null, free = null;
        const ty = (e) => typeOf(e, fn, funcs);
        function gty(t) {
            switch (t && t.t) {
                case 'int': return 'int'; case 'float': return 'float64'; case 'bool': return 'bool'; case 'str': return 'string';
                case 'list': return '[]' + gty(t.a[0]);
                case 'dict': return byOrder ? '*faDict[' + gty(t.a[0]) + ', ' + gty(t.a[1]) + ']' : 'map[' + gty(t.a[0]) + ']' + gty(t.a[1]);
                case 'set': return 'map[' + gty(t.a[0]) + ']bool';
                default: error('Go needs an explicit type, found ' + IR.tyStr(t || T.unknown) + (fn ? ' in ' + fn.name : '') + '; annotate the source'); return 'any';
            }
        }
        const A = (s, p) => ({ s, p: p === undefined ? PREC.atom : p });
        const wrap = (x, min) => (x.p < min ? '(' + x.s + ')' : x.s);
        const recv = (x) => (x.p < PREC.atom || /^[-!^&*]/.test(x.s) ? '(' + x.s + ')' : x.s);
        const H = (name, ...args) => { help(name); return A(name + '(' + args.join(', ') + ')'); };
        const floatLit = (v) => { let s = String(v); if (s[0] === '.') s = '0' + s; if (!/[.eE]/.test(s)) s += '.0'; return s; };
        const num = (e, wantFloat) => { const x = ex(e); if (!wantFloat || ty(e).t === 'float') return x; if (e.k === 'lit' && e.t === 'int') return A(e.v + '.0'); return A('float64(' + x.s + ')'); };
        const isEmptySet = (e) => e.k === 'call' && e.fn === 'set' && !e.args.length && !funcs.set;
        function val(e, want) {
            if (isEmptySet(e)) { const t = want && want.t === 'set' ? want : ty(e); return A(emptySet(t.t === 'set' ? t : IR.set(T.unknown))); }
            const have = ty(e);
            if (want && want.t === 'float' && have.t === 'int') error('an int is stored where a float is expected; Python would keep it an int (write it as a float in the source)');
            if (e.k === 'list' && want && want.t === 'list') return A(gty(want) + '{' + e.items.map((x) => val(x, want.a[0]).s).join(', ') + '}');
            if (byOrder && e.k === 'dict' && want && want.t === 'dict') return A('faDictOf([]' + gty(want.a[0]) + '{' + e.items.map((p) => val(p[0], want.a[0]).s).join(', ') + '}, []' + gty(want.a[1]) + '{' + e.items.map((p) => val(p[1], want.a[1]).s).join(', ') + '})');
            if (e.k === 'dict' && want && (want.t === 'dict' || want.t === 'set')) return A(gty(want) + '{' + e.items.map((p) => val(p[0], want.a[0]).s + ': ' + val(p[1], want.a[1]).s).join(', ') + '}');
            return ex(e);
        }
        // two names for one list must not diverge when one of them is resized
        function alias(value, target) {
            const r = placeRoot(value);
            if (r && ty(value).t === 'list' && (U.len.has(r) || (target && U.len.has(target))) && !free(cur, r)) error('two names would share one list that is later resized (' + r + ')');
        }
        function textOf(e) {
            const t = ty(e);
            if (t.t === 'str' || t.t === 'int') return ex(e).s;
            if (t.t === 'bool') return H('faBool', ex(e).s).s;
            if (t.t === 'float') return H('faFloat', ex(e).s).s;
            error('printing a ' + IR.tyStr(t) + ' does not look the same in Go'); return '""';
        }
        function asText(e) { const t = ty(e); if (t.t === 'str') return ex(e).s; if (t.t === 'int') return pkg('strconv', 'Itoa') + '(' + ex(e).s + ')'; return textOf(e); }
        function place(e) {
            if (e.k === 'name') return ptrs.has(e.v) ? '(*' + safe(e.v) + ')' : safe(e.v);
            const o = e.k === 'index' ? e.o : e.args && e.args[0], i = e.k === 'index' ? e.i : e.args && e.args[1];
            if (o && (e.k === 'index' || e.op === 'list.get' || e.op === 'dict.get')) {
                const t = ty(o);
                if (t.t === 'list' || t.t === 'dict') return (t.t === 'dict' ? mapOf(place(o)) : place(o)) + '[' + ex(i).s + ']';
                error('indexing a value of type ' + IR.tyStr(t));
            }
            return recv(ex(e));
        }
        function pointer(e) { // &list for append/pop/insert and for ptr parameters
            if (e.k === 'name') return ptrs.has(e.v) ? safe(e.v) : '&' + safe(e.v);
            const o = e.k === 'index' ? e.o : e.args && e.args[0];
            if (o && ty(o).t === 'list') return '&' + place(e);
            error('a list inside a map cannot be resized through a pointer'); return '&' + place(e);
        }
        const givesBack = (f, name) => { let back = false; IR.walkStmts(f.body, (x) => { if (x.k === 'ret' && x.val && placeRoot(x.val) === name) back = true; }); return back; };
        function ex(e) {
            switch (e.k) {
                case 'lit':
                    if (e.t === 'int') return A(e.v);
                    if (e.t === 'float') return A(floatLit(e.v));
                    if (e.t === 'str') return A(strLit(e.v));
                    if (e.t === 'bool') return A(e.v);
                    error('None has no Go translation'); return A('0');
                case 'name': return A(ptrs.has(e.v) ? '*' + safe(e.v) : safe(e.v), ptrs.has(e.v) ? PREC.un : PREC.atom);
                case 'bin': {
                    const a = ty(e.l), b = ty(e.r), flt = a.t === 'float' || b.t === 'float';
                    if (e.op === '//') { if (!flt) { error('// on values of unknown type'); return A('0'); } return A(pkg('math', 'Floor') + '(' + wrap(num(e.l, true), PREC['/']) + ' / ' + wrap(num(e.r, true), PREC['/'] + 1) + ')'); }
                    if (['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(e.op) < 0 || !((a.t === 'int' || a.t === 'float') && (b.t === 'int' || b.t === 'float'))) { error('operator ' + e.op + ' on ' + IR.tyStr(a) + ' and ' + IR.tyStr(b)); return A('0'); }
                    const p = PREC[e.op];
                    return A(wrap(num(e.l, flt), p) + ' ' + e.op + ' ' + wrap(num(e.r, flt), p + 1), p);
                }
                case 'un': return A((e.op === '~' ? '^' : e.op === '+' ? '+' : '-') + wrap(ex(e.e), PREC.un + 1), PREC.un);
                case 'not': return A('!' + wrap(ex(e.e), PREC.un + 1), PREC.un);
                case 'logic': { const p = e.op === 'and' ? PREC.and : PREC.or; return A(wrap(ex(e.l), p) + (e.op === 'and' ? ' && ' : ' || ') + wrap(ex(e.r), p + 1), p); }
                case 'cmp': {
                    const a = ty(e.l), b = ty(e.r), isNum = (t) => t.t === 'int' || t.t === 'float';
                    if (['==', '!=', '<', '<=', '>', '>='].indexOf(e.op) < 0) { error('comparison ' + e.op); return A('false'); }
                    const flt = a.t === 'float' || b.t === 'float';
                    if (!((isNum(a) && isNum(b)) || (a.t === b.t && (a.t === 'str' || a.t === 'bool')))) { error('comparing ' + IR.tyStr(a) + ' with ' + IR.tyStr(b)); return A('false'); }
                    return A(wrap(num(e.l, flt), PREC.cmp + 1) + ' ' + e.op + ' ' + wrap(num(e.r, flt), PREC.cmp + 1), PREC.cmp);
                }
                case 'cond': { const t = ty(e); return A('func() ' + gty(t) + ' {\nif ' + ex(e.c).s + ' {\nreturn ' + val(e.a, t).s + '\n}\nreturn ' + val(e.b, t).s + '\n}()'); }
                case 'list': { const t = ty(e); e.items.forEach((x) => alias(x)); return val(e, t.t === 'list' ? t : IR.list(T.unknown)); }
                case 'dict': return val(e, ty(e));
                case 'index': { if (ty(e.o).t === 'str') return opx(op('str.char_at', e.o, e.i)); if (ty(e.o).t === 'dict') return H('faGet', mapOf(ex(e.o).s), ex(e.i).s); return A(place(e)); }
                case 'call': {
                    if (isEmptySet(e)) return val(e);
                    if (!e.fn) return opx(e);
                    const f = funcs[e.fn];
                    if (!f) { error('call of an unknown function: ' + e.fn); return A('0'); }
                    if (e.args.length !== f.params.length) error('wrong number of arguments for ' + e.fn);
                    return A(fname(e.fn) + '(' + e.args.map((a, i) => {
                        const p = f.params[i]; if (!p) return '';
                        if (modes[e.fn][i] === 'ptr') {
                            // the function may hand this very list back: the caller then has it under two names
                            if (cur && cur.k === 'assign' && cur.to.k === 'name' && cur.val === e && givesBack(f, p.name)) { const r = placeRoot(a); if (r && r !== cur.to.v && (U.len.has(r) || U.len.has(cur.to.v)) && !free(cur, r)) error('two names would share one list that is later resized (' + r + ')'); }
                            else if (givesBack(f, p.name) && !(cur && cur.k === 'expr' && cur.e === e)) error('a resized list is handed back inside a larger expression (' + e.fn + ')');
                            return pointer(a);
                        }
                        if (modes[e.fn][i] === 'val' && pty(f, p).t === 'list') { let back = false; IR.walkStmts(f.body, (x) => { if (x.k === 'ret' && x.val && placeRoot(x.val) === p.name) back = true; }); if (back) alias(a); }
                        return val(a, pty(f, p)).s;
                    }).join(', ') + ')');
                }
                case 'native': error('a native ' + e.lang + ' expression cannot be translated: ' + e.src.split('\n')[0]); return A('0');
            }
            error('unknown expression ' + e.k); return A('0');
        }
        function opx(e) {
            const a = e.args || [], t = a.map(ty), t0 = t[0] || T.unknown;
            const X0 = () => ex(a[0]).s, X1 = () => ex(a[1]).s, X2 = () => ex(a[2]).s;
            const bad = (why) => { error(why || (e.op + ' on ' + IR.tyStr(t0) + ' has no Go translation')); return A('0'); };
            const str = (n) => A(pkg('strings', n) + '(' + a.map((x) => ex(x).s).join(', ') + ')');
            const ordered = (x) => x && (x.t === 'int' || x.t === 'float' || x.t === 'str');
            const elem = t0.t === 'list' ? t0.a[0] : null;
            switch (e.op) {
                case 'io.print_line': return A(pkg('fmt', 'Println') + '(' + textOf(a[0]) + ')');
                case 'io.read_line': return H('faReadLine');
                case 'io.read_all': return H('faReadAll');
                case 'conv.int': if (t0.t === 'str') return H('faAtoi', X0()); if (t0.t === 'int') return ex(a[0]); if (t0.t === 'float') return A('int(' + X0() + ')'); return bad();
                case 'conv.float': if (t0.t === 'str') return H('faAtof', X0()); if (t0.t === 'float') return ex(a[0]); if (t0.t === 'int') return A('float64(' + X0() + ')'); return bad();
                case 'conv.str': if (t0.t === 'int') return A(pkg('strconv', 'Itoa') + '(' + X0() + ')'); return A(asText(a[0]));
                case 'conv.bool': if (t0.t === 'bool') return ex(a[0]); if (t0.t === 'int' || t0.t === 'float') return A(wrap(ex(a[0]), PREC.cmp + 1) + ' != 0', PREC.cmp); if (t0.t === 'str' || CONTAINER(t0)) return A('len(' + X0() + ') > 0', PREC.cmp); return bad();
                case 'num.abs': if (t0.t === 'int') return H('faAbs', X0()); if (t0.t === 'float') return A(pkg('math', 'Abs') + '(' + X0() + ')'); return bad();
                case 'num.min': case 'num.max': {
                    if (t0.t === 'int' && t[1].t === 'int') return H(e.op === 'num.min' ? 'faMin' : 'faMax', X0(), X1());
                    if (t0.t === 'float' && t[1].t === 'float') return A(pkg('math', e.op === 'num.min' ? 'Min' : 'Max') + '(' + X0() + ', ' + X1() + ')');
                    return bad(e.op + ' needs two ints or two floats');
                }
                case 'list.min': case 'list.max': if (ordered(elem)) return H(e.op === 'list.min' ? 'faListMin' : 'faListMax', X0()); return bad();
                case 'list.sum': if (elem && elem.t === 'int') return H('faSum', X0()); return bad('sum of ' + IR.tyStr(t0) + ' (Python sums floats differently)');
                case 'int.floordiv': return H('faFloorDiv', X0(), X1());
                case 'int.mod': return H('faMod', X0(), X1());
                case 'int.pow': return H('faPow', X0(), X1());
                case 'num.div': return H('faDiv', num(a[0], true).s, num(a[1], true).s);
                case 'math.sqrt': return H('faSqrt', num(a[0], true).s);
                case 'math.floor': case 'math.ceil': if (t0.t === 'int') return ex(a[0]); return A('int(' + pkg('math', e.op === 'math.floor' ? 'Floor' : 'Ceil') + '(' + X0() + '))');
                case 'math.gcd': return H('faGcd', X0(), X1());
                case 'num.round': if (t0.t === 'int') return ex(a[0]); return A('int(' + pkg('math', 'RoundToEven') + '(' + X0() + '))');
                case 'fmt.fixed': return A(pkg('fmt', 'Sprintf') + '("%.*f", ' + X1() + ', ' + num(a[0], true).s + ')');
                case 'coll.len': if (t0.t === 'str') return A('len([]rune(' + X0() + '))'); if (t0.t === 'dict') return A('len(' + mapOf(X0()) + ')'); if (CONTAINER(t0)) return A('len(' + X0() + ')'); return bad();
                case 'coll.contains': if (t0.t === 'str') return str('Contains'); if (t0.t === 'list') return H('faContains', X0(), X1()); if (t0.t === 'dict') return H('faHas', mapOf(X0()), X1()); if (t0.t === 'set') return H('faHas', X0(), X1()); return bad();
                case 'list.new': return A('[]' + gty(e.ty && e.ty.a && e.ty.a[0]) + '{}');
                case 'list.filled': if (CONTAINER(t0)) return bad('a list filled with one shared collection'); return H('faFilled', X0(), X1());
                case 'list.append': { if (!elem) return bad(); alias(a[1]); const p = place(a[0]), held = (a[0].k === 'index' && ty(a[0].o).t === 'dict') || a[0].op === 'dict.get'; return A(p + ' = append(' + (held ? ex(a[0]).s : p) + ', ' + val(a[1], elem).s + ')'); }
                case 'list.pop': if (!elem || a.length > 1) return bad(); return H('faPop', pointer(a[0]));
                case 'list.insert': if (!elem) return bad(); alias(a[2]); return H('faInsert', pointer(a[0]), X1(), val(a[2], elem).s);
                case 'list.reverse': return H('faReverse', X0());
                case 'list.sort': if (ordered(elem)) return H('faSort', X0()); return bad();
                case 'list.sorted': if (ordered(elem)) return H('faSorted', X0()); return bad();
                case 'list.index_of': if (!elem) return bad(); return H('faIndex', X0(), X1());
                case 'list.copy': if (!elem || CONTAINER(elem)) return bad(); return A('append(' + gty(t0) + '{}, ' + X0() + '...)');
                case 'list.get': if (t0.t === 'str') return opx(op('str.char_at', a[0], a[1])); return A(place(e));
                case 'list.set': return A(place(a[0]) + '[' + X1() + '] = ' + val(a[2], elem).s);
                case 'list.slice': if (!elem || CONTAINER(elem)) return bad(); return H('faSlice', X0(), X1(), X2());
                case 'str.char_at': return A('string([]rune(' + X0() + ')[' + X1() + '])');
                case 'str.split_ws': return str('Fields');
                case 'str.split_sep': if (a[1].k !== 'lit' || !a[1].v) return H('faSplit', X0(), X1()); return str('Split');
                case 'str.split_ints': return H('faSplitInts', X0());
                case 'str.strip': return str('TrimSpace');
                case 'str.upper': return str('ToUpper');
                case 'str.lower': return str('ToLower');
                case 'str.join': return A(pkg('strings', 'Join') + '(' + X1() + ', ' + X0() + ')');
                case 'str.join_num': if (!t[1] || t[1].t !== 'list' || t[1].a[0].t !== 'int') return bad('join of non integers'); return H('faJoinNums', X0(), X1());
                case 'str.replace': return str('ReplaceAll');
                case 'str.startswith': return str('HasPrefix');
                case 'str.endswith': return str('HasSuffix');
                case 'str.find': return H('faFind', X0(), X1());
                case 'str.concat': return A(wrap(A(asText(a[0])), PREC['+']) + ' + ' + asText(a[1]), PREC['+']);
                case 'str.repeat': { if (a[1].k === 'lit') return str('Repeat'); return A(pkg('strings', 'Repeat') + '(' + X0() + ', ' + H('faMax', X1(), '0').s + ')'); }
                case 'str.slice': return H('faSubstr', X0(), X1(), X2());
                case 'str.is_digit': return H('faIsDigit', X0());
                case 'str.char_code': return A('int([]rune(' + X0() + ')[0])');
                case 'str.from_code': return A('string(rune(' + X0() + '))');
                case 'dict.new': return A(byOrder && e.ty && e.ty.t === 'dict' ? 'faDictOf([]' + gty(e.ty.a[0]) + '{}, []' + gty(e.ty.a[1]) + '{})' : gty(e.ty) + '{}');
                case 'dict.get': if (t0.t !== 'dict') return bad(); return H('faGet', mapOf(X0()), X1());
                case 'dict.get_default': if (t0.t !== 'dict') return bad(); return H('faGetOr', mapOf(X0()), X1(), val(a[2], t0.a[1]).s);
                case 'dict.put': alias(a[2]); if (byOrder) return A('faDictSet(' + place(a[0]) + ', ' + X1() + ', ' + val(a[2], t0.a && t0.a[1]).s + ')'); return A(place(a[0]) + '[' + X1() + '] = ' + val(a[2], t0.a && t0.a[1]).s);
                case 'dict.delete': if (byOrder) return A('faDictDelete(' + X0() + ', ' + X1() + ')'); return H('faDelete', X0(), X1());
                case 'dict.keys': if (t0.t !== 'dict') return bad(); return A('faDictKeys(' + X0() + ')');
                case 'dict.sorted_keys': return H('faSortedKeys', mapOf(X0()));
                case 'set.add': return H('faSetAdd', X0(), X1());
                case 'set.remove': return H('faSetRemove', X0(), X1());
                case 'set.discard': return H('faSetDiscard', X0(), X1());
                case 'io.write': return A(pkg('fmt', 'Print') + '(' + textOf(a[0]) + ')');
            }
            return bad();
        }
        const out = []; const ind = (d) => '\t'.repeat(d);
        const post = (s) => (s.c && s.c.a ? ' // ' + s.c.a : '');
        const block = (body, d) => (body || []).forEach((s) => stmt(s, d));
        const put = (d, text, s) => { const lines = text.split('\n'); lines.forEach((l, i) => out.push(ind(d) + l + (i === lines.length - 1 && s ? post(s) : ''))); };
        const readAnywhere = (body, v) => { let r = false; IR.walkStmts(body, (s) => { ['to', 'val', 'cond', 'from', 'step', 'iter', 'e'].forEach((k) => { if (s[k] && !(k === 'to' && s.to.k === 'name')) { if (namesIn(s[k]).has(v)) r = true; } }); }); return r; };
        const emptySet = (t) => { help('faNewSet'); return 'faNewSet([]' + gty(t.a[0]) + '{})'; };
        const defaultOf = (t) => (t.t === 'set' ? emptySet(t) : t.t === 'int' ? '0' : t.t === 'float' ? '0.0' : t.t === 'bool' ? 'false' : t.t === 'str' ? '""' : byOrder && t.t === 'dict' ? 'faDictOf([]' + gty(t.a[0]) + '{}, []' + gty(t.a[1]) + '{})' : gty(t) + '{}');
        function declare(s, d, v, t, value) {
            let text;
            if (value === null) text = CONTAINER(t) ? safe(v) + ' := ' + defaultOf(t) : 'var ' + safe(v) + ' ' + gty(t);
            else text = safe(v) + ' := ' + value;
            put(d, text, s);
            if (!readAnywhere(fn.body, v)) out.push(ind(d) + '_ = ' + safe(v));
        }
        function stmt(s, d) {
            cur = s;
            if (s.c && s.c.sp) out.push('');
            ((s.c && s.c.b) || []).forEach((t) => out.push(ind(d) + '// ' + t));
            switch (s.k) {
                case 'comment': put(d, '// ' + s.s); return;
                case 'pass': case 'import': if (s.c && s.c.a) put(d, '// ' + s.c.a); return;
                case 'declare': declare(s, d, s.name, (s.ty && s.ty.t !== 'unknown' && s.ty) || fn.locals[s.name] || T.unknown, null); return;
                case 'assign': {
                    if (s.to.k === 'index') {
                        const t = ty(s.to.o);
                        if (t.t === 'list') { alias(s.val); put(d, place(s.to) + ' = ' + val(s.val, t.a[0]).s, s); } else if (t.t === 'dict') { alias(s.val); put(d, byOrder ? 'faDictSet(' + place(s.to.o) + ', ' + ex(s.to.i).s + ', ' + val(s.val, t.a[1]).s + ')' : place(s.to.o) + '[' + ex(s.to.i).s + '] = ' + val(s.val, t.a[1]).s, s); } else error('assignment into a ' + IR.tyStr(t));
                        return;
                    }
                    const v = s.to.v, t = (fn.locals && fn.locals[v]) || s.ty || ty(s.val);
                    if (t.t === 'list') alias(s.val, v);
                    const value = val(s.val, t).s;
                    if (ptrs.has(v)) { error('a resized list parameter is reassigned: ' + v); return; }
                    if (s.decl) { gty(t); declare(s, d, v, t, value); } else put(d, safe(v) + ' = ' + value, s);
                    return;
                }
                case 'aug': {
                    const t = ty(s.to);
                    if (!(t.t === 'int' || t.t === 'float') || ['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(s.op) < 0) { error(s.op + '= on ' + IR.tyStr(t)); return; }
                    if (t.t === 'int' && ty(s.val).t !== 'int') error('a float is added into an int variable');
                    let to;
                    if (s.to.k === 'index' && ty(s.to.o).t === 'dict') { const key = ex(s.to.i).s, m = mapOf(place(s.to.o)); put(d, m + '[' + key + '] = ' + H('faGet', mapOf(ex(s.to.o).s), key).s + ' ' + s.op + ' ' + wrap(num(s.val, t.t === 'float'), PREC.atom), s); return; }
                    to = s.to.k === 'name' ? (ptrs.has(s.to.v) ? '*' : '') + safe(s.to.v) : place(s.to);
                    put(d, to + ' ' + s.op + '= ' + num(s.val, t.t === 'float').s, s); return;
                }
                case 'expr': if (s.e.k === 'lit') return; if (s.e.k === 'call' && s.e.op && !/^(io\.|list\.(append|pop|insert|reverse|sort|set)|dict\.(put|delete)|set\.(add|remove|discard))/.test(s.e.op)) { put(d, '_ = ' + ex(s.e).s, s); return; } put(d, ex(s.e).s, s); return;
                case 'ret': {
                    const want = fn.ret || T.void;
                    if (!s.val) { if (want.t !== 'void') error('return without a value in ' + fn.name); put(d, 'return', s); return; }
                    if (want.t === 'void') { error('a value is returned from ' + fn.name + ' which has no return type'); return; }
                    const r = placeRoot(s.val); if (r && s.val.k !== 'name' && want.t === 'list' && fn.params.some((p) => p.name === r) && U.len.has(r)) error('a resized parameter is returned as an alias: ' + r);
                    put(d, 'return ' + val(s.val, want).s, s); return;
                }
                case 'brk': put(d, 'break', s); return;
                case 'cont': put(d, 'continue', s); return;
                case 'raise': put(d, 'panic(' + (s.val ? textOf(s.val) : '"error"') + ')', s); return;
                case 'if': {
                    put(d, 'if ' + ex(s.cond).s + ' {', s); block(s.then, d + 1); let cur = s;
                    while (cur.else && cur.else.length === 1 && cur.else[0].k === 'if' && !(cur.else[0].c && (cur.else[0].c.b || cur.else[0].c.sp))) { cur = cur.else[0]; put(d, '} else if ' + ex(cur.cond).s + ' {', cur); block(cur.then, d + 1); }
                    if (cur.else && cur.else.length) { put(d, '} else {'); block(cur.else, d + 1); }
                    put(d, '}'); return;
                }
                case 'while': put(d, s.cond.k === 'lit' && s.cond.v === 'true' ? 'for {' : 'for ' + ex(s.cond).s + ' {', s); block(s.body, d + 1); put(d, '}'); return;
                case 'forrange': {
                    const st = s.step ? (s.step.k === 'lit' ? +s.step.v : s.step.k === 'un' && s.step.op === '-' && s.step.e.k === 'lit' ? -s.step.e.v : null) : 1;
                    if (!st) { error('range step must be a non zero literal'); return; }
                    const changed = new Set(), resized = usage({ body: s.body, locals: fn.locals }, modes).len; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name') changed.add(x.to.v); });
                    // Python evaluates the bound once
                    let to = ex(s.to);
                    const stable = (e) => (e.k === 'lit' ? true : e.k === 'name' ? !changed.has(e.v) : e.k === 'call' && e.op === 'coll.len' ? e.args[0].k === 'name' && !changed.has(e.args[0].v) && !resized.has(e.args[0].v) : e.k === 'bin' ? stable(e.l) && stable(e.r) : false);
                    if (!stable(s.to)) { const t = 'faTo' + (++tmp); put(d, t + ' := ' + to.s); to = A(t); }
                    const v = safe(s.var), own = changed.has(s.var), i = own ? 'faI' + (++tmp) : v;
                    put(d, 'for ' + i + ' := ' + ex(s.from).s + '; ' + i + (st > 0 ? ' < ' : ' > ') + wrap(to, PREC.cmp + 1) + '; ' + i + (st === 1 ? '++' : st === -1 ? '--' : st > 0 ? ' += ' + st : ' -= ' + -st) + ' {', s);
                    if (own) { put(d + 1, v + ' := ' + i); if (!readAnywhere(s.body, s.var)) put(d + 1, '_ = ' + v); }
                    block(s.body, d + 1); put(d, '}'); return;
                }
                case 'foreach': {
                    let written = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'name' && x.to.v === s.var) written = true; });
                    const t = ty(s.iter), root = placeRoot(s.iter), v = safe(s.var), read = readAnywhere(s.body, s.var), seen = read || written;
                    const over = (x) => 'for ' + (seen ? '_, ' + v + ' := ' : '') + 'range ' + x + ' {';
                    if (t.t === 'str') put(d, over(pkg('strings', 'Split') + '(' + ex(s.iter).s + ', "")'), s);
                    else if (t.t === 'list') { if (root && usage({ body: s.body, locals: fn.locals }, modes).len.has(root)) error('the list changes size while it is iterated: ' + root); put(d, over(ex(s.iter).s), s); }
                    else if (t.t === 'dict') {
                        let adds = false; IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' && x.to.k === 'index' && placeRoot(x.to) === root && !(x.to.i.k === 'name' && x.to.i.v === s.var)) || (x.k === 'expr' && x.e.op && /^dict\.(put|delete)$/.test(x.e.op) && placeRoot(x.e.args[0]) === root)) adds = true; });
                        if (adds) error('the dictionary may change size while it is iterated: ' + root);
                        put(d, over('faDictKeys(' + ex(s.iter).s + ')'), s);
                    }
                    else { error('iterating a ' + IR.tyStr(t) + ' (Python keeps no order Go can follow)'); put(d, 'for {', s); }
                    if (seen && !read) put(d + 1, '_ = ' + v);
                    block(s.body, d + 1); put(d, '}'); return;
                }
                case 'native': error('a native ' + s.lang + ' block cannot be translated: ' + s.src.split('\n')[0]); s.src.split('\n').forEach((l) => put(d, '// NATIVE ' + l)); return;
            }
            error('unsupported statement ' + s.k);
        }
        function func(f) {
            fn = f; f.locals = f.locals || {}; f.params.forEach((p) => { if (p.ty) f.locals[p.name] = p.ty; });
            U = usage(f, modes); free = movable(f); ptrs = new Set(f.params.filter((p, i) => modes[f.name][i] === 'ptr').map((p) => p.name));
            escapes(f).forEach((v) => error('loop variable ' + v + ' is used outside its loop in ' + f.name));
            if (f.doc) f.doc.split('\n').forEach((l) => out.push('// ' + l));
            const ps = f.params.map((p, i) => safe(p.name) + ' ' + (modes[f.name][i] === 'ptr' ? '*' : '') + gty(pty(f, p)));
            const ret = f.ret && f.ret.t !== 'void' ? ' ' + gty(f.ret) : '';
            if (ret && !alwaysReturns(f.body)) error(f.name + ' can reach its end without returning a value');
            out.push('func ' + (f === L.main ? 'main' : fname(f.name)) + '(' + ps.join(', ') + ')' + ret + ' {' + post(f));
            block(f.body, 1); out.push('}');
        }
        L.globals.forEach((g) => { const t = g.val.t; if (t === 'none') error('None module constants are not supported'); out.push('const ' + safe(g.to.v) + ' = ' + (t === 'str' ? strLit(g.val.v) : t === 'float' ? floatLit(g.val.v) : g.val.v)); });
        ir.body.forEach((s) => { if (s.k === 'func') { if (out.length) out.push(''); ((s.c && s.c.b) || []).forEach((t) => out.push('// ' + t)); func(s); } });
        if (L.main) { if (out.length) out.push(''); func(L.main); }
        else if (L.entry && L.entry !== 'main') out.push('', 'func main() {', '\t' + fname(L.entry) + '()', '}');
        else if (!L.entry) error('there is no entry point to run');
        const helpers = (byOrder ? ORDERED : []).concat(Object.keys(HELPERS).filter((h) => used.has(h)).map((h) => HELPERS[h][1]));
        const imports = pkgs.size ? 'import (\n' + [...pkgs].sort().map((p) => '\t"' + p + '"').join('\n') + '\n)\n\n' : '';
        return { code: 'package main\n\n' + imports + (helpers.length ? helpers.join('\n\n') + '\n\n' : '') + out.join('\n') + '\n', diags };
    }

    // ---------- lexer ----------
    const PUNCT = ['<<=', '>>=', '&^=', '...', '&&', '||', '<-', '++', '--', '==', '!=', '<=', '>=', ':=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '&^', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>', '=', '!', '(', ')', '[', ']', '{', '}', ',', ';', '.', ':', '~'];
    class SyntaxProblem extends Error {}
    function lex(src) {
        const toks = [], comments = []; let i = 0, line = 1, lineStart = 0;
        const push = (t, v, s) => toks.push({ t, v, s, e: i, line, col: s - lineStart });
        const semi = () => { const p = toks[toks.length - 1]; if (p && (p.t === 'id' && !/^(if|for|func|else|switch|var|const|type|import|package|range|case|default|go|defer|map|chan|struct|interface|select|goto)$/.test(p.v) || p.t === 'int' || p.t === 'float' || p.t === 'str' || p.t === 'rune' || (p.t === 'p' && /^(\)|\]|\}|\+\+|--)$/.test(p.v)))) toks.push({ t: 'p', v: ';', s: p.e, e: p.e, line: p.line, col: 0, auto: true }); };
        while (i < src.length) {
            const c = src[i];
            if (c === '\n') { semi(); i++; line++; lineStart = i; continue; }
            if (/\s/.test(c)) { i++; continue; }
            if (c === '/' && src[i + 1] === '/') { let j = src.indexOf('\n', i); if (j < 0) j = src.length; comments.push({ text: src.slice(i + 2, j).replace(/^\s/, '').replace(/\s+$/, ''), line, trailing: toks.length > 0 && toks[toks.length - 1].line === line }); i = j; continue; }
            if (c === '/' && src[i + 1] === '*') { const j = src.indexOf('*/', i + 2); if (j < 0) throw new SyntaxProblem('unterminated comment'); const body = src.slice(i + 2, j); comments.push({ text: body.trim(), line, trailing: false }); const nl = body.split('\n').length - 1; if (nl) { semi(); line += nl; lineStart = i + 2 + body.lastIndexOf('\n') + 1; } i = j + 2; continue; }
            const s = i; let m;
            if (/[A-Za-z_\u0080-\uffff]/.test(c)) { m = /^[A-Za-z0-9_\u0080-\uffff]+/.exec(src.slice(i)); i += m[0].length; push('id', m[0], s); continue; }
            if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
                m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*)?\.?\d[\d_]*(\.\d*)?([eE][+-]?\d+)?|\d[\d_]*\.)/.exec(src.slice(i)); i += m[0].length;
                const v = m[0].replace(/_/g, ''); push(!/^0[xXbBoO]/.test(v) && /[.eE]/.test(v) ? 'float' : 'int', v, s); continue;
            }
            if (c === '"' || c === '\'' || c === '`') {
                let j = i + 1; while (j < src.length && src[j] !== c) { if (c !== '`' && src[j] === '\\') j++; if (c !== '`' && src[j] === '\n') throw new SyntaxProblem('unterminated string'); j++; }
                if (j >= src.length) throw new SyntaxProblem('unterminated string');
                const raw = src.slice(i + 1, j); i = j + 1;
                const M = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v' };
                let v = raw;
                if (c !== '`') v = raw.replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{2})|([0-7]{3})|(.))/g, (mm, u, U, x, o, ch) => (u || U || x ? String.fromCodePoint(parseInt(u || U || x, 16)) : o ? String.fromCodePoint(parseInt(o, 8)) : M[ch] !== undefined ? M[ch] : ch));
                else v = raw.replace(/\r/g, '');
                push(c === '\'' ? 'rune' : 'str', v, s); if (c === '`') line += (raw.match(/\n/g) || []).length; continue;
            }
            const p = PUNCT.find((x) => src.startsWith(x, i)); if (!p) throw new SyntaxProblem('unexpected character ' + c);
            i += p.length; push('p', p, s);
        }
        semi();
        toks.push({ t: 'eof', v: '', s: src.length, e: src.length, line, col: 0 });
        let d = 0; for (const t of toks) { if (t.t !== 'p') continue; if (t.v === '{' || t.v === '(' || t.v === '[') d++; if (t.v === '}' || t.v === ')' || t.v === ']') { if (--d < 0) throw new SyntaxProblem('unbalanced brackets'); } }
        if (d) throw new SyntaxProblem('unbalanced brackets');
        return { toks, comments };
    }

    // ---------- syntax tree ----------
    function parser(toks) {
        let p = 0;
        const peek = (n) => toks[p + (n || 0)];
        const is = (v, n) => { const t = peek(n); return (t.t === 'p' || t.t === 'id') && t.v === v; };
        const eat = (v) => (is(v) ? toks[p++] : null);
        const need = (v) => { const t = eat(v); if (!t) no('expected ' + v + ' before ' + peek().v); return t; };
        const ident = () => { if (peek().t !== 'id') no('expected a name'); return toks[p++].v; };
        const skipSemi = () => { while (eat(';')); };
        function type() {
            if (eat('[')) { if (!eat(']')) no('array type'); return IR.list(type()); }
            if (eat('*') && is('faDict') && is('[', 1)) { p += 2; const k = type(); need(','); const v = type(); need(']'); return IR.dict(k, v); }
            else if (toks[p - 1] && toks[p - 1].v === '*' && toks[p - 1].t === 'p') { const t = type(); if (t.t !== 'list') no('pointer type'); return Object.assign({}, t, { pointer: true }); }
            if (eat('map')) { need('['); const k = type(); need(']'); return IR.dict(k, type()); }
            const n = ident();
            if (/^(int|int64|int32|uint|uint64|uint32|int16|int8|uint16|uint8|byte)$/.test(n)) return T.int;
            if (n === 'float64' || n === 'float32') return T.float;
            if (n === 'string' || n === 'rune') return T.str; if (n === 'bool') return T.bool;
            return no('type ' + n);
        }
        const startsType = () => is('[') || is('map') || is('*') || peek().t === 'id';
        const LEVEL = [['||'], ['&&'], ['==', '!=', '<', '<=', '>', '>='], ['+', '-', '|', '^'], ['*', '/', '%', '<<', '>>', '&', '&^']];
        function expr(level) {
            level = level || 0;
            if (level >= LEVEL.length) return unary();
            let l = expr(level + 1);
            while (peek().t === 'p' && LEVEL[level].indexOf(peek().v) >= 0) { const o = toks[p++].v; l = { n: 'bin', op: o, l, r: expr(level + 1) }; }
            return l;
        }
        function unary() {
            const t = peek();
            if (t.t === 'p' && ['!', '-', '+', '^', '&', '*', '<-'].indexOf(t.v) >= 0) { p++; return { n: 'un', op: t.v, e: unary() }; }
            return primary();
        }
        function list(close) { const out = []; skipSemi(); while (!is(close)) { out.push(element()); if (!eat(',')) break; skipSemi(); } skipSemi(); need(close); return out; }
        function element() { if (is('{')) { p++; return { n: 'braces', items: list('}') }; } const e = expr(); if (eat(':')) return { n: 'kv', k: e, v: element() }; return e; }
        function operand() {
            const t = peek();
            if (t.t === 'int' || t.t === 'float' || t.t === 'str' || t.t === 'rune') { p++; return { n: t.t, v: t.v }; }
            if (eat('(')) { const e = expr(); need(')'); return e; }
            if (is('[') || is('map')) { const ty = type(); if (eat('{')) return { n: 'composite', ty, items: list('}') }; if (eat('(')) { const a = list(')'); return { n: 'convert', ty, args: a }; } return { n: 'type', ty }; }
            if (eat('func')) { const sig = signature(); const body = block(); return { n: 'funclit', sig, body }; }
            if (t.t === 'id') { p++; return { n: 'id', v: t.v }; }
            return no('unexpected ' + t.v);
        }
        function primary() {
            let e = operand();
            for (;;) {
                if (eat('.')) { if (eat('(')) no('type assertion'); e = { n: 'sel', e, name: ident() }; continue; }
                if (eat('(')) {
                    const args = []; let spread = false; skipSemi();
                    while (!is(')')) { args.push(is('[') || is('map') ? typeOrExpr() : expr()); if (eat('...')) spread = true; if (!eat(',')) break; skipSemi(); }
                    skipSemi(); need(')'); e = { n: 'call', fn: e, args, spread }; continue;
                }
                if (eat('[')) {
                    const lo = is(':') ? null : expr();
                    if (eat(':')) { const hi = is(']') ? null : expr(); if (is(':')) no('full slice expression'); need(']'); e = { n: 'slice', e, lo, hi }; } else { need(']'); e = { n: 'index', e, i: lo }; }
                    continue;
                }
                return e;
            }
        }
        function typeOrExpr() { const save = p; const ty = type(); if (is(',') || is(')')) return { n: 'type', ty }; p = save; return expr(); }
        function signature() {
            need('('); const groups = []; let names = [];
            skipSemi();
            while (!is(')')) {
                const first = ident();
                if (eat(',')) { names.push(first); skipSemi(); continue; }
                if (is(')')) no('unnamed parameters');
                if (eat('...')) no('variadic parameters');
                const ty = type(); names.push(first); names.forEach((x) => groups.push({ name: x, ty })); names = [];
                if (!eat(',')) break; skipSemi();
            }
            skipSemi(); need(')');
            let results = [];
            if (eat('(')) { while (!is(')')) { const t = type(); if (!is(',') && !is(')')) no('named results'); results.push(t); if (!eat(',')) break; } need(')'); } else if (!is('{') && startsType()) results = [type()];
            return { params: groups, results };
        }
        function skipStatement() { // to the end of one statement, brackets balanced
            let d = 0;
            while (peek().t !== 'eof') {
                const v = peek().t === 'p' ? peek().v : null;
                if (v === '{' || v === '(' || v === '[') d++;
                else if (v === '}' || v === ')' || v === ']') { if (!d) return; d--; }
                else if (v === ';' && !d) return;
                p++;
            }
        }
        function guarded(read) {
            const start = p;
            try { const s = read(); if (!is(';') && !is('}') && peek().t !== 'eof') no('unexpected ' + peek().v); s.from = start; s.to = p - 1; return s; } catch (err) {
                if (!(err instanceof Unsupported)) throw err;
                p = start; skipStatement(); if (p === start) p++;
                return { n: 'unsupported', why: err.message, from: start, to: p - 1 };
            }
        }
        function block() {
            need('{'); const out = []; skipSemi();
            while (!is('}')) { out.push(guarded(statement)); skipSemi(); }
            need('}'); return out;
        }
        function exprList() { const out = [expr()]; while (eat(',')) out.push(expr()); return out; }
        function simple() { // expression, assignment, short declaration, ++/--
            if (is('range')) { p++; return { n: 'range', lhs: [], define: true, e: expr() }; }
            const lhs = exprList();
            const t = peek();
            if (t.t === 'p' && (t.v === ':=' || t.v === '=')) { p++; if (eat('range')) return { n: 'range', lhs, define: t.v === ':=', e: expr() }; return { n: 'assign', define: t.v === ':=', lhs, rhs: exprList() }; }
            if (t.t === 'p' && /^(\+|-|\*|\/|%|&|\||\^|<<|>>|&\^)=$/.test(t.v)) { p++; return { n: 'opassign', op: t.v.slice(0, -1), lhs: lhs[0], rhs: expr() }; }
            if (t.t === 'p' && (t.v === '++' || t.v === '--')) { p++; return { n: 'opassign', op: t.v[0], lhs: lhs[0], rhs: { n: 'int', v: '1' } }; }
            if (lhs.length > 1) no('expression list');
            return { n: 'expr', e: lhs[0] };
        }
        function varDecl() {
            const names = [ident()]; while (eat(',')) names.push(ident());
            const ty = is('=') ? null : type();
            const values = eat('=') ? exprList() : [];
            return { n: 'var', names, ty, values };
        }
        function ifStatement() {
            let init = null, cond = simple();
            if (eat(';')) { init = cond; cond = simple(); }
            if (cond.n !== 'expr') no('if condition');
            const then = block(); let els = null;
            if (eat('else')) { if (is('if')) { const at = p++, inner = ifStatement(); inner.from = at; inner.to = p - 1; els = [inner]; } else els = block(); }
            return { n: 'if', init, cond: cond.e, then, els };
        }
        function forStatement() {
            let init = null, cond = null, post = null;
            if (!is('{')) {
                const first = is(';') ? null : simple();
                if (first && first.n === 'range') return { n: 'forrange', range: first, body: block() };
                if (eat(';')) { init = first; if (!is(';')) cond = expr(); need(';'); if (!is('{')) post = simple(); } else { if (first.n !== 'expr') no('for header'); cond = first.e; }
            }
            return { n: 'for', init, cond, post, body: block() };
        }
        function switchStatement() {
            let init = null, tag = null;
            if (!is('{')) { let first = is(';') ? null : simple(); if (eat(';')) { init = first; first = is('{') ? null : simple(); } if (first) { if (first.n !== 'expr') no('type switch'); tag = first.e; } }
            need('{'); skipSemi(); const cases = [];
            while (!is('}')) {
                let values = null;
                if (eat('case')) values = exprList(); else need('default');
                need(':'); const body = []; skipSemi();
                while (!is('case') && !is('default') && !is('}')) { body.push(guarded(statement2)); skipSemi(); }
                cases.push({ values, body });
            }
            need('}'); return { n: 'switch', init, tag, cases };
        }
        const statement2 = () => statement();
        function statement() {
            if (is('{')) return { n: 'block', body: block() };
            if (eat('var')) { if (is('(')) no('grouped var'); return varDecl(); }
            if (eat('const')) { if (is('(')) no('grouped const'); return varDecl(); }
            if (eat('if')) return ifStatement();
            if (eat('for')) return forStatement();
            if (eat('switch')) return switchStatement();
            if (eat('return')) return { n: 'return', values: is(';') || is('}') ? [] : exprList() };
            if (eat('break')) { if (peek().t === 'id') no('labelled break'); return { n: 'break' }; }
            if (eat('continue')) { if (peek().t === 'id') no('labelled continue'); return { n: 'continue' }; }
            if (peek().t === 'id' && /^(go|defer|select|goto|fallthrough|type)$/.test(peek().v)) no(peek().v + ' statement');
            if (peek().t === 'id' && is(':', 1)) no('label');
            return simple();
        }
        function file() {
            const decls = []; skipSemi();
            if (eat('package')) { ident(); skipSemi(); }
            while (peek().t !== 'eof') {
                if (eat('import')) { if (eat('(')) { while (!is(')')) { p++; } need(')'); } else { while (!is(';') && peek().t !== 'eof') p++; } skipSemi(); continue; }
                const start = p;
                if (eat('func')) {
                    const d = guarded(() => { if (is('(')) no('method'); const name = ident(); if (is('[')) no('generic function'); const sig = signature(); return { n: 'func', name, sig, body: block() }; });
                    decls.push(d); d.from = start;
                } else if (eat('var') || eat('const')) {
                    if (eat('(')) { skipSemi(); while (!is(')')) { decls.push(guarded(varDecl)); skipSemi(); } need(')'); } else { const d = guarded(varDecl); d.from = start; decls.push(d); }
                } else { skipStatement(); if (p === start) p++; decls.push({ n: 'unsupported', why: 'declaration ' + toks[start].v, from: start, to: p - 1 }); }
                skipSemi();
            }
            return decls;
        }
        return { file };
    }

    // ---------- syntax tree -> IR ----------
    let orderedNorm = null;
    const HELPER_NORM = {}; Object.keys(HELPERS).forEach((h) => { HELPER_NORM[h] = norm(HELPERS[h][1].replace(/^var faIn[^\n]*\n\n/, '')); });
    function parse(source) {
        const src = String(source).replace(/\r\n/g, '\n'), diags = [], srcOf = new WeakMap(), S = scopes();
        const ir = IR.mod({ src: { lang: 'go' }, name: 'Module' });
        let toks, comments, decls;
        try { ({ toks, comments } = lex(src)); decls = parser(toks).file(); } catch (err) {
            if (!(err instanceof SyntaxProblem) && !(err instanceof Unsupported)) throw err;
            return { ir, natives: 0, syntax: false, diags: [{ level: 'error', msg: 'The source has syntax errors: ' + err.message }] };
        }
        const text = (n) => src.slice(toks[n.from].s, toks[Math.max(n.from, n.to)].e);
        const posOf = (n) => { const a = toks[n.from], b = toks[Math.max(n.from, n.to)]; return [a.line, a.col, b.line, b.col + (b.e - b.s)]; };
        const funcsByName = {}; const mine = new Set();
        const own = orderedNorm || (orderedNorm = ORDERED.map(norm));
        const ordered = decls.some((d) => d.from !== undefined && norm(text(d)) === own[0]);
        if (ordered) {
            decls = decls.filter((d) => d.from === undefined || norm(text(d)) !== own[0]);
            decls.forEach((d) => { const m = d.from !== undefined && /^func\s+(faDict\w+)\s*\[/.exec(text(d)); if (m && own.indexOf(norm(text(d))) > 0) { d.n = 'func'; d.name = m[1]; d.sig = { params: [], results: [] }; funcsByName[m[1]] = d; mine.add(m[1]); } });
        }
        decls.forEach((d) => { if (d.n === 'func') { funcsByName[d.name] = d; if (HELPER_NORM[d.name] === norm(text(d))) mine.add(d.name); } });
        // generic helpers are not parsed; they count only when they are exactly the ones this backend writes
        decls.forEach((d) => { if (d.n !== 'unsupported') return; const m = /^func\s+(\w+)\s*\[/.exec(text(d)); if (m && HELPER_NORM[m[1]] === norm(text(d))) { d.n = 'func'; d.name = m[1]; d.sig = { params: [], results: [] }; funcsByName[m[1]] = d; mine.add(m[1]); } });
        const globals = new Set(); decls.forEach((d) => { if (d.n === 'var') d.names.forEach((x) => globals.add(x)); });
        let tmp = 0, declaredTy = [new Map()];
        const runeVars = new Set(); // names holding []rune(s), kept as the string itself
        const note = (name, ty) => { if (ty) declaredTy[0].set(name, ty); };
        const tyOfName = (name) => declaredTy[0].get(name);
        const clone = IR.clone;
        const zero = (t) => (t.t === 'int' ? lit('int', 0) : t.t === 'float' ? lit('float', '0.0') : t.t === 'str' ? lit('str', '') : t.t === 'bool' ? lit('bool', 'false') : t.t === 'list' ? { k: 'list', items: [], ty: t } : t.t === 'dict' ? { k: 'dict', items: [], ty: t } : no('zero value'));
        // the declared type of a simple expression, where Go's syntax gives it
        function hint(e) {
            if (!e) return null;
            if (e.k === 'name') return tyOfName(e.v) || null;
            if (e.k === 'index') { const t = hint(e.o); return t && t.t === 'list' ? t.a[0] : t && t.t === 'dict' ? t.a[1] : null; }
            if (e.k === 'list' || e.k === 'dict') return e.ty || null;
            return null;
        }
        const index = (o, i) => { const t = hint(o); if (t && t.t === 'dict') return { k: 'index', o, i, byteIndex: true }; if (t && t.t === 'str' && o.runes) return { k: 'index', o, i }; return { k: 'index', o, i, byteIndex: true }; };
        function composite(ty, items) {
            if (ty.t === 'list') return { k: 'list', items: items.map((x) => (x.n === 'braces' ? composite(ty.a[0], x.items) : x.n === 'kv' ? no('indexed element') : value(x))), ty };
            if (ty.t === 'dict') return { k: 'dict', items: items.map((x) => { if (x.n !== 'kv') no('map element'); return [value(x.k), x.v.n === 'braces' ? composite(ty.a[1], x.v.items) : value(x.v)]; }), ty };
            return no('composite literal');
        }
        const pkgCall = (e) => (e.fn.n === 'sel' && e.fn.e.n === 'id' && S.find(e.fn.e.v) === null ? e.fn.e.v + '.' + e.fn.name : null);
        function value(e) {
            switch (e.n) {
                case 'int': return lit('int', /^0[xXbBoO]/.test(e.v) ? BigInt(e.v).toString() : /^0\d/.test(e.v) ? BigInt('0o' + e.v.slice(1)).toString() : e.v);
                case 'float': return lit('float', e.v);
                case 'str': return lit('str', e.v);
                case 'rune': return Object.assign(lit('str', e.v), { rune: true });
                case 'id': {
                    if (S.find(e.v) !== null) { const v = S.find(e.v); return runeVars.has(v) ? Object.assign(nm(v), { runes: true }) : nm(v); }
                    if (e.v === 'true' || e.v === 'false') return lit('bool', e.v);
                    if (globals.has(e.v)) return nm(pyName(e.v));
                    if (e.v === 'nil') return no('nil');
                    return no('unknown name ' + e.v);
                }
                case 'un': {
                    if (e.op === '!') return { k: 'not', e: value(e.e) };
                    if (e.op === '-' || e.op === '+') return { k: 'un', op: e.op, e: value(e.e) };
                    if (e.op === '^') return { k: 'un', op: '~', e: value(e.e) };
                    const x = value(e.e), t = hint(x);
                    if (e.op === '&' && t && t.t === 'list') return x;
                    if (e.op === '*' && t && t.t === 'list' && t.pointer) return x;
                    return no('pointer operation ' + e.op);
                }
                case 'bin': {
                    const o = e.op;
                    if (o === '&^') return bin('&', value(e.l), { k: 'un', op: '~', e: value(e.r) });
                    const l = value(e.l), r = value(e.r);
                    if (o === '&&' || o === '||') return { k: 'logic', op: o === '&&' ? 'and' : 'or', l, r };
                    if (['==', '!=', '<', '<=', '>', '>='].indexOf(o) >= 0) return cmp(o, l, r);
                    if (o === '/' || o === '%') return Object.assign(bin(o === '/' ? '//' : '%', l, r), { trunc: true });
                    const out = bin(o, l, r); if (l.rune || r.rune) out.rune = true; return out;
                }
                case 'sel': { // d.m is the map inside an ordered dictionary
                    if (e.name === 'm' && e.e.n === 'id') { const d = value(e.e), t = hint(d); if (t && t.t === 'dict') return d; }
                    return no('expression sel');
                }
                case 'composite': return composite(e.ty, e.items);
                case 'index': return index(value(e.e), value(e.i));
                case 'slice': {
                    const o = value(e.e), t = hint(o);
                    if (!e.lo && !e.hi) return o;
                    if (!t || t.t !== 'list') { if (!o.runes) no('slicing a string by byte or a value of unknown type'); }
                    return Object.assign(op('list.slice', o, e.lo ? value(e.lo) : lit('int', 0), e.hi ? value(e.hi) : op('coll.len', clone(o))), { goSlice: true });
                }
                case 'convert': {
                    if (e.ty.t === 'list' && e.ty.a[0] === T.str && e.args.length === 1) { const x = value(e.args[0]); return Object.assign(x, { runes: true }); }
                    return no('conversion');
                }
                case 'funclit': return no('function literal'); // the called form is read by ternary()
                case 'call': return call(e);
                default: return no('expression ' + e.n);
            }
        }
        function ternary(e) {
            const f = e.fn;
            if (f.n !== 'funclit' || e.args.length || f.sig.params.length || f.sig.results.length !== 1 || f.body.length !== 2) return null;
            const [a, b] = f.body;
            if (a.n !== 'if' || a.init || a.els || a.then.length !== 1 || a.then[0].n !== 'return' || b.n !== 'return' || a.then[0].values.length !== 1 || b.values.length !== 1) return null;
            return { k: 'cond', c: value(a.cond), a: value(a.then[0].values[0]), b: value(b.values[0]) };
        }
        function formatted(fmt, args) { // %d %s %v %.Nf
            if (fmt.n !== 'str') no('format string is not a literal');
            const parts = []; let cur = '', next = 0; const s = fmt.v;
            for (let i = 0; i < s.length; i++) {
                if (s[i] !== '%') { cur += s[i]; continue; }
                const m = /^%(%|d|s|v|t|\.(\d+)f|\.\*f)/.exec(s.slice(i)); if (!m) no('format verb');
                i += m[0].length - 1;
                if (m[1] === '%') { cur += '%'; continue; }
                if (cur) { parts.push(lit('str', cur)); cur = ''; }
                if (m[1] === '.*f') { const prec = value(args[next++]); if (!args[next]) no('format arguments'); parts.push(Object.assign(op('fmt.fixed', value(args[next++]), prec), { fixed: true })); continue; }
                if (!args[next]) no('format arguments');
                const v = value(args[next++]);
                if (m[2] !== undefined) parts.push(Object.assign(op('fmt.fixed', v, lit('int', m[2])), { fixed: true }));
                else parts.push(Object.assign(op('conv.str', v), { fmt: m[1] === 'd' ? 'int' : 'any' }));
            }
            if (next !== args.length) no('format argument count');
            if (cur || !parts.length) parts.push(lit('str', cur));
            return parts;
        }
        const joined = (parts) => parts.reduce((a, b) => op('str.concat', a, b));
        const spaced = (args) => { const parts = []; args.forEach((a, i) => { if (i) parts.push(lit('str', ' ')); parts.push(Object.assign(op('conv.str', value(a)), { fmt: 'any' })); }); return parts.length ? joined(parts) : lit('str', ''); };
        function helperCall(name, a) {
            const o = HELPER_OP[name], v = a.map((x) => (x.n === 'un' && x.op === '&' ? value(x.e) : value(x)));
            if (name === 'faNewSet') { if (!v[0] || v[0].k !== 'list' || v[0].items.length || !v[0].ty) no('faNewSet'); return { k: 'call', fn: 'set', args: [], ty: IR.set(v[0].ty.a[0]) }; }
            if (name === 'faBool') return { k: 'cond', c: v[0], a: lit('str', 'True'), b: lit('str', 'False') };
            if (name === 'faFloat') return op('conv.str', v[0]);
            if (name === 'faDictOf') { if (v.length !== 2 || v[0].k !== 'list' || v[1].k !== 'list' || v[0].items.length !== v[1].items.length) no('faDictOf'); return { k: 'dict', items: v[0].items.map((x, i) => [x, v[1].items[i]]), ty: IR.dict((v[0].ty && v[0].ty.a[0]) || T.unknown, (v[1].ty && v[1].ty.a[0]) || T.unknown) }; }
            if (name === 'faDictKeys') return op('dict.keys', v[0]);
            return op(o, ...v);
        }
        function call(e) {
            const t = ternary(e); if (t) return t;
            const f = e.fn, a = e.args;
            if (f.n === 'id' && S.find(f.v) === null) {
                const n = f.v;
                if (funcsByName[n]) { if (mine.has(n)) return helperCall(n, a); if (e.spread) no('spread arguments'); return ucall(pyName(n), ...a.map((x) => (x.n === 'un' && x.op === '&' ? value(x.e) : value(x)))); }
                if (n === 'len') { const x = value(a[0]); return Object.assign(op('coll.len', x), { bytes: true }); }
                if (n === 'make') {
                    const ty = a[0].ty; if (!ty) no('make');
                    if (ty.t === 'dict') return { k: 'dict', items: [], ty };
                    if (ty.t !== 'list') no('make');
                    const len = a[1] ? value(a[1]) : lit('int', 0);
                    if (len.k === 'lit' && len.v === '0') return { k: 'list', items: [], ty };
                    const et = ty.a[0];
                    return Object.assign(op('list.filled', CONTAINER(et) ? lit('none', 'None') : zero(et), len), { ty });
                }
                if (n === 'int' || n === 'int64') { const x = value(a[0]); if (x.rounded) return x.rounded; if (x.k === 'call' && x.op === 'coll.len') return x; if ((x.k === 'lit' && x.t === 'str') || (x.k === 'index' && x.o.runes)) return op('str.char_code', x); return Object.assign(op('conv.int', x), { cast: true }); }
                if (n === 'float64') return Object.assign(op('conv.float', value(a[0])), { cast: true });
                if (n === 'string' && a[0].n === 'call' && a[0].fn.n === 'id' && a[0].fn.v === 'rune' && S.find('rune') === null) return op('str.from_code', value(a[0].args[0]));
                if (n === 'string') { const x = value(a[0]); if (x.runes || x.rune) return x; const h = hint(x); if (h && h.t === 'str') return x; if (x.k === 'index' && x.o.runes) return x; if (x.k === 'call' && x.op === 'list.slice' && x.args[0].runes) return x; if (x.k === 'call' && x.fn === undefined && x.op === 'conv.int') return op('str.from_code', x.args[0]); if (h && h.t === 'int') return op('str.from_code', x); return no('string conversion'); }
                if ((n === 'min' || n === 'max') && a.length === 2) return op('num.' + n, value(a[0]), value(a[1]));
                return no('function ' + n);
            }
            if (f.n === 'sel' && f.e.n === 'id' && readers.get(S.find(f.e.v)) === 'scanner' && f.name === 'Text') return nm('__line');
            const p = pkgCall(e);
            if (!p) no('method or function value call');
            const v = () => a.map(value);
            const strings = { 'strings.Fields': 'str.split_ws', 'strings.ToUpper': 'str.upper', 'strings.ToLower': 'str.lower', 'strings.TrimSpace': 'str.strip', 'strings.ReplaceAll': 'str.replace', 'strings.HasPrefix': 'str.startswith', 'strings.HasSuffix': 'str.endswith', 'strings.Contains': 'coll.contains', 'strings.Repeat': 'str.repeat' };
            if (strings[p]) return op(strings[p], ...v());
            switch (p) {
                case 'strings.Split': { const s = value(a[0]), sep = value(a[1]); if (sep.k !== 'lit' || !sep.v) no('split separator'); return op('str.split_sep', s, sep); }
                case 'strings.Join': return op('str.join', value(a[1]), value(a[0]));
                case 'strconv.Itoa': return op('conv.str', value(a[0]));
                case 'fmt.Sprintf': return joined(formatted(a[0], a.slice(1)));
                case 'fmt.Sprint': if (a.length !== 1) no('Sprint of several values'); return Object.assign(op('conv.str', value(a[0])), { fmt: 'any' });
                case 'math.Sqrt': return op('math.sqrt', value(a[0]));
                case 'math.Abs': return op('num.abs', value(a[0]));
                case 'math.Floor': case 'math.Ceil': case 'math.RoundToEven': { const inner = op(p === 'math.Floor' ? 'math.floor' : p === 'math.Ceil' ? 'math.ceil' : 'num.round', value(a[0])); const out = op('conv.float', inner); out.rounded = inner; return out; }
                case 'math.Min': case 'math.Max': return op(p === 'math.Min' ? 'num.min' : 'num.max', value(a[0]), value(a[1]));
                default: return no(p);
            }
        }
        // ---- statements ----
        const declare = (name, ty) => { if (name === '_') return '__blank' + (++tmp); const v = S.declare(name); note(v, ty); return v; };
        const existing = (name) => { const v = S.find(name); if (v !== null) return v; if (globals.has(name)) return pyName(name); return no('unknown name ' + name); };
        const guessTy = (v) => {
            if (v.ty) return v.ty;
            if (v.k === 'lit') return T[v.t] || null;
            if (v.k === 'name' || v.k === 'index') return hint(v) || (v.k === 'index' && v.o.runes ? T.str : null);
            if (v.k === 'call' && v.fn) { const d = Object.values(funcsByName).find((x) => pyName(x.name) === v.fn); return d && d.sig && d.sig.results.length === 1 ? d.sig.results[0] : null; }
            if (v.k === 'call') {
                if (v.runes) return T.str;
                if (/^str\.split/.test(v.op)) return IR.list(v.op === 'str.split_ints' ? T.int : T.str);
                if (v.op === 'list.slice' || v.op === 'list.copy' || v.op === 'list.sorted') return guessTy(v.args[0]);
                const r = OPS.retType(v.op, (v.args || []).map((x) => guessTy(x) || T.unknown)); return r.t === 'unknown' ? null : r;
            }
            if (v.k === 'bin') return guessTy(v.l) || guessTy(v.r);
            return null;
        };
        function target(e) {
            if (e.n === 'id') { if (S.find(e.v) === null && globals.has(e.v)) no('assigning a package variable inside a function'); return nm(existing(e.v)); }
            if (e.n === 'index') { const o = value(e.e); const t = hint(o); if (t && t.t === 'str') no('assigning into a string'); return { k: 'index', o, i: value(e.i) }; }
            if (e.n === 'un' && e.op === '*' && e.e.n === 'id') { const v = existing(e.e.v), t = tyOfName(v); if (t && t.pointer) return nm(v); no('assignment through a pointer'); }
            return no('assignment target');
        }
        const readsInput = (e) => e.n === 'call' && e.fn.n === 'sel' && e.fn.e.n === 'id';
        const readers = new Map(); // name -> 'scanner' | 'reader'
        // `m[k] = append(m[k], v)` on a map of lists: create the list first, then append to it
        const sameExpr = (a, b) => JSON.stringify(IR.strip(a)) === JSON.stringify(IR.strip(b));
        function appendTo(lhs, rhs) {
            if (rhs.n !== 'call' || rhs.fn.n !== 'id' || rhs.fn.v !== 'append' || S.find('append') !== null) return null;
            const to = target(lhs), from = value(rhs.args[0].n === 'un' && rhs.args[0].op === '*' ? rhs.args[0].e : rhs.args[0]);
            // append(faGet(m, k), v): the key has to be there
            const held = from.k === 'call' && from.op === 'dict.get' && to.k === 'index' && sameExpr(from.args[0], to.o) && sameExpr(from.args[1], to.i);
            const same = held || from.k === to.k && sameExpr(Object.assign({}, from, { byteIndex: undefined }), Object.assign({}, to, { byteIndex: undefined }));
            if (!same) no('append to a different variable shares memory in Go');
            const rest = rhs.args.slice(1).map(value), pre = [];
            if (to.k === 'name') { const t = tyOfName(to.v); if (t && t.pointer === undefined && readonlyParams.has(to.v)) appended.add(to.v); }
            let dest = to;
            if (to.k === 'index') { const t = hint(to.o); if (t && t.t === 'dict') { if (!held) pre.push({ k: 'if', cond: { k: 'not', e: op('coll.contains', clone(to.o), clone(to.i)) }, then: [asg({ k: 'index', o: clone(to.o), i: clone(to.i) }, { k: 'list', items: [], ty: t.a[1] })] }); dest = { k: 'index', o: to.o, i: to.i }; } }
            if (rhs.spread) { if (rest.length !== 1) no('append form'); const v = '__e' + (++tmp); return pre.concat({ k: 'foreach', var: v, iter: rest[0], body: [{ k: 'expr', e: op('list.append', clone(dest), nm(v)) }] }); }
            if (rest.length === 1) return pre.concat({ k: 'expr', e: op('list.append', dest, rest[0]) });
            const temps = rest.map(() => '__t' + (++tmp));
            return pre.concat(rest.map((x, i) => asg(nm(temps[i]), x)), temps.map((t) => ({ k: 'expr', e: op('list.append', clone(dest), nm(t)) })));
        }
        let readonlyParams = new Set(), appended = new Set();
        function assign(s) {
            const { lhs, rhs, define } = s;
            // input idioms
            if (rhs.length === 1 && readsInput(rhs[0])) {
                const p = rhs[0].fn.e.v + '.' + rhs[0].fn.name;
                if (define && (p === 'bufio.NewReader' || p === 'bufio.NewScanner')) { readers.set(declare(lhs[0].v), p === 'bufio.NewReader' ? 'reader' : 'scanner'); return []; }
                const v = S.find(rhs[0].fn.e.v);
                if (v !== null && readers.get(v) === 'reader' && rhs[0].fn.name === 'ReadString') {
                    if (rhs[0].args[0].n !== 'rune' || rhs[0].args[0].v !== '\n') no('ReadString delimiter');
                    if (lhs.length === 2 && lhs[1].v !== '_') no('the error result of ReadString is used');
                    const name = define ? declare(lhs[0].v, T.str) : existing(lhs[0].v);
                    return [asg(nm(name), op('str.concat', op('io.read_line'), lit('str', '\n')))];
                }
            }
            if (lhs.length === 2 && rhs.length === 1) {
                const r = rhs[0];
                if (r.n === 'index') { // v, ok := m[k]
                    const m = value(r.e), t = hint(m); if (!t || t.t !== 'dict') no('two results from an index');
                    const key = value(r.i), a = lhs[0].v, b = lhs[1].v, out = [];
                    const k = '__k' + (++tmp); out.push(asg(nm(k), key));
                    if (a !== '_') { const v = define ? declare(a, t.a[1]) : existing(a); out.push(asg(nm(v), op('dict.get_default', clone(m), nm(k), zero(t.a[1])))); }
                    if (b !== '_') { const v = define ? declare(b, T.bool) : existing(b); out.push(asg(nm(v), op('coll.contains', clone(m), nm(k)))); }
                    return out;
                }
                if (r.n === 'call' && r.fn.n === 'sel' && r.fn.e.n === 'id' && r.fn.e.v === 'strconv' && (r.fn.name === 'Atoi' || r.fn.name === 'ParseFloat')) {
                    if (lhs[1].v !== '_') no('a conversion error is handled');
                    const t = r.fn.name === 'Atoi' ? T.int : T.float, x = op(t === T.int ? 'conv.int' : 'conv.float', value(r.args[0]));
                    return [asg(nm(define ? declare(lhs[0].v, t) : existing(lhs[0].v)), x)];
                }
                if (r.n === 'call' && r.fn.n === 'id' && funcsByName[r.fn.v]) {
                    const res = funcsByName[r.fn.v].sig.results; if (res.length !== 2) no('result count');
                    const t = '__r' + (++tmp), out = [asg(nm(t), value(r))];
                    lhs.forEach((l, i) => { if (l.v === '_') return; const v = define && S.find(l.v) === null ? declare(l.v, res[i]) : existing(l.v); const a = asg(nm(v), { k: 'index', o: nm(t), i: lit('int', i) }); a.ty = res[i]; out.push(a); });
                    return out;
                }
            }
            if (lhs.length !== rhs.length) no('assignment count');
            if (lhs.length === 1) {
                if (lhs[0].n === 'id' && lhs[0].v === '_') return [{ k: 'expr', e: value(rhs[0]) }];
                if (!define) { const ap = appendTo(lhs[0], rhs[0]); if (ap) return ap; }
                else if (rhs[0].n === 'call' && rhs[0].fn.n === 'id' && rhs[0].fn.v === 'append') no('append to a different variable shares memory in Go');
                const v = value(rhs[0]);
                const t = guessTy(v);
                const to = define ? nm(declare(lhs[0].v, t)) : target(lhs[0]);
                const o = asg(to, v);
                if (v.runes && to.k === 'name') runeVars.add(to.v);
                if (v.goSlice) o.slice = true;
                if (v.k === 'name' || v.k === 'index') o.alias = true;
                if (define && t && t.t !== 'unknown' && !(t.a && t.a.some((x) => x.t === 'unknown'))) o.ty = t;
                return [o];
            }
            // parallel assignment through temporaries
            const values = rhs.map(value), temps = values.map(() => '__t' + (++tmp)), out = values.map((v, i) => asg(nm(temps[i]), v));
            lhs.forEach((l, i) => {
                if (l.n === 'id' && l.v === '_') return;
                if (define && S.find(l.v) === null) { const t = guessTy(values[i]); const o = asg(nm(declare(l.v, t)), nm(temps[i])); if (t) o.ty = t; out.push(o); } else if (define && l.n === 'id') out.push(asg(nm(declare(l.v, guessTy(values[i]))), nm(temps[i]))); else out.push(asg(target(l), nm(temps[i])));
            });
            return out;
        }
        function varStmt(s) {
            const values = s.values.map(value);
            if (values.length && values.length !== s.names.length) no('declaration count');
            return s.names.map((x, i) => {
                const v = values[i] || zero(s.ty);
                const t = s.ty || guessTy(v), o = asg(nm(declare(x, t)), v);
                if (t && t.t !== 'unknown') o.ty = t;
                return o;
            });
        }
        function exprStmt(e) {
            if (e.n !== 'call') no('expression without effect');
            const p = pkgCall(e), a = e.args;
            if (p === 'fmt.Print' && a.length === 1) return [{ k: 'expr', e: op('io.write', Object.assign(op('conv.str', value(a[0])), { fmt: 'any' })) }];
            if (p === 'fmt.Println') return [{ k: 'expr', e: op('io.print_line', a.length === 1 ? Object.assign(op('conv.str', value(a[0])), { fmt: 'any' }) : spaced(a)) }];
            if (p === 'fmt.Printf') {
                if (!a.length || a[0].n !== 'str' || !a[0].v.endsWith('\n')) no('Printf without a final newline');
                return [{ k: 'expr', e: op('io.print_line', joined(formatted({ n: 'str', v: a[0].v.slice(0, -1) }, a.slice(1)))) }];
            }
            if (p === 'sort.Ints' || p === 'sort.Strings' || p === 'sort.Float64s') return [{ k: 'expr', e: op('list.sort', value(a[0])) }];
            if (e.fn.n === 'sel' && e.fn.e.n === 'id' && readers.get(S.find(e.fn.e.v)) === 'scanner') {
                if (e.fn.name === 'Buffer') return [];
                if (e.fn.name === 'Scan') return [asg(nm('__line'), op('io.read_line'))];
                no('scanner.' + e.fn.name);
            }
            if (e.fn.n === 'id' && S.find(e.fn.v) === null) {
                if (e.fn.v === 'panic') return [{ k: 'raise', val: value(a[0]) }];
                if (e.fn.v === 'delete') { const m = value(a[0]), k = value(a[1]); return [{ k: 'if', cond: op('coll.contains', m, k), then: [{ k: 'expr', e: op('dict.delete', clone(m), clone(k)) }] }]; }
                if (mine.has(e.fn.v) && e.fn.v === 'faDictSet') { return [asg({ k: 'index', o: value(a[0]), i: value(a[1]) }, value(a[2]))]; }
                if (mine.has(e.fn.v) && /^faSet(Add|Remove|Discard)$/.test(e.fn.v)) return [{ k: 'expr', e: helperCall(e.fn.v, a) }];
                if (mine.has(e.fn.v) && e.fn.v === 'faDictDelete') return [{ k: 'expr', e: op('dict.delete', value(a[0]), value(a[1])) }];
                if (mine.has(e.fn.v) && e.fn.v === 'faDelete') return [{ k: 'expr', e: helperCall(e.fn.v, a) }];
            }
            const x = value(e);
            if (x.k !== 'call') no('expression without effect');
            return [{ k: 'expr', e: x }];
        }
        const scoped = (f) => { S.push(); try { return f(); } finally { S.pop(); } };
        const hasContinue = (body) => body.some((s) => s.n === 'continue' || (s.n === 'if' && (hasContinue(s.then) || (s.els && hasContinue(s.els)))) || (s.n === 'block' && hasContinue(s.body)) || (s.n === 'switch' && s.cases.some((c) => hasContinue(c.body))));
        const ownBreak = (body) => body.some((s) => s.n === 'break' || (s.n === 'if' && (ownBreak(s.then) || (s.els && ownBreak(s.els)))) || (s.n === 'block' && ownBreak(s.body)));
        const assignsName = (body, v) => { let hit = false; IR.walkStmts(body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && placeRoot(x.to) === v) hit = true; if (x.k === 'expr' && x.e.op && /^list\.(append|pop|insert)$/.test(x.e.op) && placeRoot(x.e.args[0]) === v) hit = true; }); return hit; };
        function forClause(s) {
            return scoped(() => {
                const init = s.init ? stmt(s.init) : [];
                const i = s.init && s.init.n === 'assign' && s.init.define && init.length === 1 && init[0].to.k === 'name' ? init[0].to.v : null;
                const cond = s.cond ? value(s.cond) : lit('bool', 'true');
                const post = s.post ? stmt(s.post) : [];
                const body = scoped(() => block(s.body));
                // counting loop: for i := a; i < b; i++
                if (i && cond.k === 'cmp' && cond.l.k === 'name' && cond.l.v === i && post.length === 1 && post[0].k === 'aug' && post[0].to.k === 'name' && post[0].to.v === i && (post[0].op === '+' || post[0].op === '-') && post[0].val.k === 'lit' && post[0].val.t === 'int') {
                    const up = post[0].op === '+', o = cond.op;
                    const stable = [...namesIn(cond.r)].every((v) => v !== i && !assignsName(body, v));
                    let calls = false; IR.walkExpr(cond.r, (x) => { if (x.k === 'call' && x.op !== 'coll.len') calls = true; });
                    if (stable && !calls && !assignsName(body, i) && ((up && (o === '<' || o === '<=')) || (!up && (o === '>' || o === '>=')))) {
                        const to = o === '<' || o === '>' ? cond.r : bin(up ? '+' : '-', cond.r, lit('int', 1));
                        const r = { k: 'forrange', var: i, from: init[0].val, to, body };
                        const k = post[0].val.v;
                        if (!up || k !== '1') r.step = up ? lit('int', k) : { k: 'un', op: '-', e: lit('int', k) };
                        return [r];
                    }
                }
                // general loop: the post statement also runs before every continue
                if (post.length && hasContinue(s.body)) {
                    const before = (list) => { const out = []; for (const x of list) { if (x.k === 'cont') out.push(...clone(post)); if (x.k === 'if') { x.then = before(x.then); if (x.else) x.else = before(x.else); } out.push(x); } return out; };
                    return init.concat({ k: 'while', cond, body: before(body).concat(post) });
                }
                return init.concat({ k: 'while', cond, body: body.concat(post) });
            });
        }
        function rangeLoop(s) {
            const r = s.range;
            return scoped(() => {
                const seq = value(r.e), t = guessTy(seq), names = r.lhs.map((x) => (x.n === 'id' ? x.v : no('range target')));
                if (!r.define && names.length) no('range into existing variables');
                const key = names[0] && names[0] !== '_' ? names[0] : null, val = names[1] && names[1] !== '_' ? names[1] : null;
                if (t && t.t === 'int') { const v = key ? declare(key, T.int) : '_'; return [{ k: 'forrange', var: v, from: lit('int', 0), to: seq, body: scoped(() => block(s.body)) }]; }
                if (t && t.t === 'dict') {
                    const k = key ? declare(key, t.a[0]) : '__k' + (++tmp), pre = [];
                    if (val) { const v = declare(val, t.a[1]); const a = asg(nm(v), { k: 'index', o: clone(seq), i: nm(k), byteIndex: true }); a.ty = t.a[1]; pre.push(a); }
                    return [{ k: 'foreach', var: k, iter: seq, body: pre.concat(scoped(() => block(s.body))) }];
                }
                if (!t || (t.t !== 'list' && t.t !== 'str')) no('range over a value of unknown type');
                const isStr = t.t === 'str' && !seq.runes;
                if (!key) { const v = val ? declare(val, isStr ? T.str : t.t === 'list' ? t.a[0] : T.str) : '_'; return [{ k: 'foreach', var: v, iter: seq, body: scoped(() => block(s.body)) }]; }
                if (isStr) no('byte positions of a string');
                const i = declare(key, T.int), pre = [];
                if (val) { const et = t.t === 'list' ? t.a[0] : T.str; const v = declare(val, et); const a = asg(nm(v), { k: 'index', o: clone(seq), i: nm(i) }); a.ty = et; pre.push(a); }
                return [{ k: 'forrange', var: i, from: lit('int', 0), to: op('coll.len', clone(seq)), body: pre.concat(scoped(() => block(s.body))) }];
            });
        }
        function switchStmt(s) {
            return scoped(() => {
                const out = s.init ? stmt(s.init) : [];
                let tag = s.tag ? value(s.tag) : null;
                if (tag && tag.k !== 'name' && tag.k !== 'lit') { const t = '__s' + (++tmp); out.push(asg(nm(t), tag)); tag = nm(t); }
                const arms = s.cases.map((c) => {
                    if (ownBreak(c.body)) no('break inside switch');
                    if (c.body.some((x) => x.n === 'unsupported' && /fallthrough/.test(x.why))) no('fallthrough');
                    const test = c.values && c.values.map((v) => (tag ? cmp('==', clone(tag), value(v)) : value(v))).reduce((a, b) => ({ k: 'logic', op: 'or', l: a, r: b }));
                    return { test, body: scoped(() => block(c.body)) };
                });
                const def = arms.filter((a) => !a.test);
                let chain = def.length ? def[0].body : null;
                for (let i = arms.length - 1; i >= 0; i--) { const a = arms[i]; if (!a.test) continue; const o = { k: 'if', cond: a.test, then: a.body }; if (chain) o.else = chain; chain = [o]; }
                return out.concat(chain || []);
            });
        }
        function stmt(s) {
            switch (s.n) {
                case 'unsupported': return no(s.why);
                case 'block': return scoped(() => block(s.body));
                case 'var': return varStmt(s);
                case 'assign': return assign(s);
                case 'opassign': {
                    const to = target(s.lhs), t = hint(to), v = value(s.rhs);
                    if (to.k === 'index' && t === null && hint(to.o) === null) no('compound assignment on a value of unknown type');
                    const dict = to.k === 'index' && hint(to.o).t === 'dict';
                    const cur = () => (dict ? op('dict.get_default', clone(to.o), clone(to.i), zero(hint(to.o).a[1])) : clone(to));
                    if (s.op === '/' || s.op === '%') return [asg(to, Object.assign(bin(s.op === '/' ? '//' : '%', cur(), v), { trunc: true }))];
                    if (s.op === '&^') no('&^=');
                    if (dict) return [asg(to, bin(s.op, cur(), v))];
                    if (t && t.t === 'str') return [asg(to, bin('+', cur(), v))];
                    return [{ k: 'aug', to, op: s.op, val: v }];
                }
                case 'expr': return exprStmt(s.e);
                case 'if': return scoped(() => {
                    const pre = s.init ? stmt(s.init) : [];
                    const o = { k: 'if', cond: value(s.cond), then: scoped(() => block(s.then)) };
                    if (s.els) o.else = scoped(() => block(s.els));
                    return pre.concat(o);
                });
                case 'for': {
                    if (!s.init && !s.post) {
                        const c = s.cond;
                        if (c && c.n === 'call' && c.fn.n === 'sel' && c.fn.e.n === 'id' && readers.get(S.find(c.fn.e.v)) === 'scanner') no('reading until end of input');
                        const cond = c ? value(c) : lit('bool', 'true');
                        return [{ k: 'while', cond, body: scoped(() => block(s.body)) }];
                    }
                    return forClause(s);
                }
                case 'forrange': return rangeLoop(s);
                case 'switch': return switchStmt(s);
                case 'return': {
                    if (!s.values.length) return [{ k: 'ret' }];
                    const v = s.values.map(value);
                    if (v.length === 1) return [{ k: 'ret', val: v[0] }];
                    return [{ k: 'ret', val: { k: 'list', items: v } }];
                }
                case 'break': return [{ k: 'brk' }];
                case 'continue': return [{ k: 'cont' }];
                default: return no('statement ' + s.n);
            }
        }
        const pendingFor = (line, out) => { while (comments.length && comments[0].line < line) { const c = comments.shift(); if (!c.trailing) out.push(c.text); } };
        const trailing = (line) => { const i = comments.findIndex((c) => c.line === line && c.trailing); return i < 0 ? null : comments.splice(i, 1)[0].text; };
        function block(list) {
            const out = [];
            for (const s of list) {
                const start = toks[s.from].line, end = toks[Math.max(s.from, s.to)].line, lead = [];
                pendingFor(start, lead);
                let ss;
                const saveComments = comments.slice();
                try { ss = stmt(s); } catch (err) {
                    if (!(err instanceof Unsupported)) throw err;
                    comments.length = 0; comments.push(...saveComments.filter((c) => c.line > end));
                    diags.push({ level: 'warn', msg: 'kept as native: ' + err.message, pos: posOf(s) });
                    ss = [{ k: 'native', lang: 'go', src: text(s), why: err.message }];
                }
                const tail = trailing(end);
                if (!ss.length) continue;
                ss.forEach((x) => { x.pos = x.pos || posOf(s); if (!srcOf.has(x)) srcOf.set(x, text(s)); });
                if (lead.length) ss[0].c = Object.assign(ss[0].c || {}, { b: lead });
                if (tail) { const last = ss[ss.length - 1]; last.c = Object.assign(last.c || {}, { a: tail }); }
                out.push(...ss);
            }
            return out;
        }
        for (const d of decls) {
            if (d.n === 'func' && mine.has(d.name)) { pendingFor(toks[d.from].line, []); const end = toks[d.to].line; while (comments.length && comments[0].line <= end) comments.shift(); continue; }
            const lead = []; pendingFor(toks[d.from].line, lead);
            let o;
            try {
                if (d.n === 'func') {
                    S.reset(); declaredTy = [new Map()]; readers.clear(); runeVars.clear(); appended = new Set(); readonlyParams = new Set();
                    const params = d.sig.params.map((x) => { const v = declare(x.name, x.ty); if (x.ty.t === 'list' && !x.ty.pointer) readonlyParams.add(v); return { name: v, ty: x.ty.t === 'list' ? IR.list(x.ty.a[0]) : x.ty }; });
                    const res = d.sig.results;
                    const ret = !res.length ? T.void : res.length === 1 ? res[0] : res.every((t) => IR.tyEq(t, res[0])) ? IR.list(res[0]) : IR.list(T.any);
                    if (d.name === 'init') no('init function');
                    o = { k: 'func', name: pyName(d.name), params, ret, body: block(d.body) };
                    // append on a value parameter does not reach the caller in Go: work on a copy
                    if (appended.size) {
                        let elementWrites = false; IR.walkStmts(o.body, (x) => { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'index' && appended.has(placeRoot(x.to))) elementWrites = true; });
                        if (elementWrites) no('a slice parameter is both written and appended to');
                        o.body = [...appended].map((v) => asg(nm(v), op('list.copy', nm(v)))).concat(o.body);
                    }
                } else if (d.n === 'var') {
                    S.reset(); declaredTy = [new Map()];
                    const first = d.values[0];
                    if (d.names.length === 1 && first && first.n === 'call' && first.fn.n === 'sel' && first.fn.e.n === 'id' && first.fn.e.v === 'bufio') { if (d.names[0] === 'faIn') continue; no('a package level reader'); }
                    const out = varStmt(d); if (out.length !== 1) no('grouped declaration');
                    o = out[0]; o.to.v = pyName(d.names[0]);
                } else no(d.why);
            } catch (err) {
                if (!(err instanceof Unsupported)) throw err;
                diags.push({ level: 'warn', msg: 'kept as native: ' + err.message, pos: posOf(d) });
                o = { k: 'native', lang: 'go', src: text(d), why: err.message };
            }
            srcOf.set(o, text(d));
            if (lead.length) o.c = Object.assign(o.c || {}, { b: lead });
            ir.body.push(o);
        }
        if (IR.funcs(ir).some((x) => x.name === 'main')) ir.entry = 'main';
        const natives = finish(ir, 'go', srcOf, diags);
        IR.walkStmts(ir.body, (s) => { delete s.alias; delete s.slice; });
        IR.eachExpr(ir.body, (e) => { delete e.byType; delete e.goSlice; delete e.rounded; if (e.ty) delete e.ty; });
        return { ir, natives, syntax: true, diags };
    }

    return { parse, emit, HELPERS };
});
