/* C99 backend for the core IR. UMD: module.exports in node, self.SpeIrC in the page (load after ir_core, ir_ops_core, ir_prep_core,
 * ext_rust, whose shared analysis it uses).
 *   emit(preparedIr) -> { code, diags:[{level:'error',msg}] }
 * What C does not have is supplied as structs with functions that work on them, written only as far as the program needs:
 *   list<T> -> Vec_T (any element type, nested too)   dict<K,V> -> Map_K_V (keeps insertion order)   set<T> -> Set_T
 *   str -> const char * (UTF-8; lengths and positions count characters, as in Python)
 * Containers are handed around by pointer, so they are shared the way Python shares them; their memory is owned by one pool freed at exit.
 * int is long long. Anything without an exact translation is an error diag, never an approximation.
 * ext_c_containers reads the output back: it knows the runtime functions by their text, which it asks for through runtime().
 * A loop variable read after (or changed inside) its loop gets its value from a counter of the loop's own; if the loop did not run, reading it raises. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'), require('./ext_rust.js').shared); else root.SpeIrC = factory(root.FaIr, root.SpeIrRust.shared); })(typeof self !== 'undefined' ? self : this, function (IR, X) {
    'use strict';
    const T = IR.T;
    const { layout, alwaysReturns, escapes } = X;

    const RESERVED = new Set(('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool bool true false NULL ' +
        'main abs labs llabs div ldiv exit abort atexit atoi atof printf puts putchar getchar gets scanf sprintf snprintf fprintf stdin stdout stderr malloc calloc realloc free qsort bsearch rand srand random system getenv ' +
        'memcpy memmove memset memcmp strlen strnlen strcpy strcat strcmp strncmp strchr strstr strtok strdup sqrt pow exp log log2 log10 sin cos tan floor ceil round trunc fabs fmin fmax fmod hypot gamma y0 y1 yn j0 j1 jn index time clock signal raise remove rename read write open close link unlink sleep pipe fork select ' +
        'isdigit isalpha isspace isupper islower toupper tolower isnan isinf offsetof assert errno EOF size_t die mem_alloc mem_free_all mem_head mem_blocks mem_count mem_room read_line read_all int_floordiv int_mod int_pow int_gcd num_div ' +
        'str_hash str_ord_at num_sqrt str_len str_code_at str_offset str_from_code str_at str_ord str_slice str_find str_concat str_repeat str_from_int str_from_float str_fixed str_copy str_space str_strip str_upper str_lower str_replace str_split str_split_ws str_split_ints str_join str_join_ints str_starts_with str_ends_with str_is_digit str_parse_int str_parse_float str_cmp').split(' '));
    const safe = (n) => (RESERVED.has(n) || /^(Vec|Map|Set|fa)_|^_|^IL$|^(cmp|min|max)_(int|float|str|bool)$/.test(n) ? 'u_' + n.replace(/^_+/, '') : n);
    const PREC = { cond: 3, or: 4, and: 5, '|': 6, '^': 7, '&': 8, eq: 9, rel: 10, '<<': 11, '>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13, un: 15, atom: 20 };
    const cStr = (s) => '"' + String(s).replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/(?<=\?)\?/g, '\\?').replace(/[\x00-\x1f\x7f]/g, (c) => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) + '"';
    const cComment = (s) => String(s).replace(/\*\//g, '* /');
    const cont = (t) => !!t && (t.t === 'list' || t.t === 'dict' || t.t === 'set');
    const unknown = (t) => !t || t.t === 'unknown' || t.t === 'any' || (t.a || []).some(unknown);
    const same = (a, b) => IR.tyStr(a) === IR.tyStr(b);
    const name = (v, ty) => ({ k: 'name', v, ty });
    const atom = (s) => ({ s, p: PREC.atom });
    const wrap = (x, min) => (x.p < min ? '(' + x.s + ')' : x.s);
    const decl = (c, n) => (c.endsWith('*') ? c + n : c + ' ' + n);
    const mangle = (t) => (t.t === 'list' ? 'Vec_' + mangle(t.a[0]) : t.t === 'dict' ? 'Map_' + mangle(t.a[0]) + '_' + mangle(t.a[1]) : t.t === 'set' ? 'Set_' + mangle(t.a[0]) : t.t);

    function walk(n, f) { if (Array.isArray(n)) n.forEach((x) => walk(x, f)); else if (n && typeof n === 'object') { f(n); Object.keys(n).forEach((k) => { if (k !== 'ty' && k !== 'c' && k !== 'locals') walk(n[k], f); }); } }

    const sets = (v, body) => { let m = false; walk(body, (x) => { if (((x.k === 'assign' || x.k === 'aug') && x.to && x.to.k === 'name' && x.to.v === v) || ((x.k === 'forrange' || x.k === 'foreach') && x.var === v)) m = true; }); return m; };

    function write(ir, wanted) {
        const diags = [], seen = new Set();
        const error = (m) => { if (!seen.has(m)) { seen.add(m); diags.push({ level: 'error', msg: 'C: ' + m }); } };
        const L = layout(ir, error), funcs = L.funcs;
        const types = [], parts = [], have = new Set(), includes = new Set(['stdio.h', 'stdlib.h']);
        let fn = null, env = {}, inMain = false, uid = 0, used = new Set();

        const fresh = (base) => { let n; do { n = base + (++uid); } while (used.has(n)); return n; };

        // ---------- runtime: written only when asked for ----------
        function lib(id, make) { if (!have.has(id)) { have.add(id); const code = make(); parts.push(code); } return id; }
        const inc = (h) => includes.add(h);
        const die = () => lib('die', () => 'static void die(const char *message)\n{\n    fprintf(stderr, "%s\\n", message);\n    exit(1);\n}');
        const mem = () => lib('mem_alloc', () => {
            die();
            return `/* Every allocation belongs to one pool that is released when the program ends, so values can be shared freely. */
typedef union { size_t slot; long double align; void *pointer; } mem_head;
static mem_head **mem_blocks;
static size_t mem_count, mem_room;

static void mem_free_all(void)
{
    while (mem_count > 0)
        free(mem_blocks[--mem_count]);
    free(mem_blocks);
}

/* realloc() for the pool: pass NULL for a new block */
static void *mem_alloc(void *old, size_t size)
{
    mem_head *head = old ? (mem_head *)old - 1 : NULL;
    size_t slot = head ? head->slot : mem_count;
    if (!head && mem_count == mem_room) {
        if (!mem_room)
            atexit(mem_free_all);
        mem_room = mem_room ? mem_room * 2 : 64;
        mem_blocks = realloc(mem_blocks, mem_room * sizeof *mem_blocks);
        if (!mem_blocks)
            die("out of memory");
    }
    head = realloc(head, sizeof *head + size);
    if (!head)
        die("out of memory");
    if (!old)
        mem_count++;
    head->slot = slot;
    mem_blocks[slot] = head;
    return head + 1;
}`;
        });

        function cty(t) {
            if (!t) { error('a type is missing'); return 'long long'; }
            switch (t.t) {
                case 'int': return 'long long';
                case 'float': return 'double';
                case 'bool': inc('stdbool.h'); return 'bool';
                case 'str': return 'const char *';
                case 'void': return 'void';
                case 'list': return vec(t) + ' *';
                case 'dict': case 'set': return map(t) + ' *';
            }
            error('the type of a value is not known (' + IR.tyStr(t) + '); annotate it in the source');
            return 'long long';
        }
        const defaultOf = (t) => (t.t === 'str' ? '""' : t.t === 'bool' ? 'false' : cont(t) ? 'NULL' : '0');
        function vec(t) {
            const N = mangle(t);
            if (!have.has('type ' + N)) { have.add('type ' + N); const E = decl(cty(t.a[0]), '*data'); types.push(`typedef struct {\n    ${E};\n    long long len, cap;\n} ${N};`); }
            return N;
        }
        function map(t) {
            const N = mangle(t), set = t.t === 'set';
            if (!have.has('type ' + N)) {
                have.add('type ' + N);
                if (!/^(int|str|bool)$/.test(t.a[0].t)) error('keys of type ' + IR.tyStr(t.a[0]) + ' are not supported');
                const K = decl(cty(t.a[0]), 'key'), V = set ? '' : '\n    ' + decl(cty(t.a[1]), 'value') + ';';
                inc('stdbool.h');
                types.push(`typedef struct {\n    ${K};${V}\n    bool used;\n} ${N}_entry;\n\n/* entries stay in the order they were added; index[] holds entry number + 1, found by hash */\ntypedef struct {\n    ${N}_entry *entries;\n    size_t *index;\n    size_t count, cap;\n    long long size;\n} ${N};`);
            }
            return N;
        }
        const eqExpr = (t, a, b) => {
            if (t.t === 'str') { inc('string.h'); return `strcmp(${a}, ${b}) == 0`; }
            if (t.t === 'list') return `${vecFn(t, 'eq')}(${a}, ${b})`;
            if (cont(t)) { error('comparing dictionaries or sets is not supported'); }
            return `${a} == ${b}`;
        };
        const cmpName = (t) => lib('cmp_' + t.t, () => {
            if (!/^(int|float|str|bool)$/.test(t.t)) error('ordering values of type ' + IR.tyStr(t) + ' is not supported');
            const C = cty(t), body = t.t === 'str' ? (inc('string.h'), 'return strcmp(*(const char *const *)a, *(const char *const *)b);') : `${C} x = *(const ${C} *)a, y = *(const ${C} *)b;\n    return (x > y) - (x < y);`;
            return `static int cmp_${t.t}(const void *a, const void *b)\n{\n    ${body}\n}`;
        });

        // operations on a Vec of one element type
        function vecFn(t, op) {
            const N = vec(t), id = N + '_' + op, e = t.a[0];
            return lib(id, () => {
                const E = cty(e), Ex = decl(E, 'x'), self = (o) => vecFn(t, o);
                const out = (ret, args, body) => `static ${decl(ret, id)}(${args})\n{\n${body}\n}`;
                switch (op) {
                    case 'new': mem(); return out(N + ' *', 'void', `    ${N} *v = mem_alloc(NULL, sizeof *v);\n    v->data = NULL;\n    v->len = v->cap = 0;\n    return v;`);
                    case 'push': mem(); return out('void', `${N} *v, ${Ex}`, `    if (v->len == v->cap) {\n        v->cap = v->cap ? v->cap * 2 : 8;\n        v->data = mem_alloc(v->data, (size_t)v->cap * sizeof *v->data);\n    }\n    v->data[v->len++] = x;`);
                    case 'at': die(); return out(decl(E, '*'), `const ${N} *v, long long i`, '    if (i < 0)\n        i += v->len;\n    if (i < 0 || i >= v->len)\n        die("list index out of range");\n    return &v->data[i];');
                    case 'get': self('at'); return out(E, `const ${N} *v, long long i`, `    return *${N}_at(v, i);`);
                    case 'set': self('at'); return out('void', `${N} *v, long long i, ${Ex}`, `    *${N}_at(v, i) = x;`);
                    case 'pop': die(); return out(E, `${N} *v`, '    if (v->len == 0)\n        die("pop from empty list");\n    return v->data[--v->len];');
                    case 'insert': self('push'); inc('string.h'); return out('void', `${N} *v, long long i, ${Ex}`, `    if (i < 0)\n        i += v->len;\n    i = i < 0 ? 0 : i > v->len ? v->len : i;\n    ${N}_push(v, x);\n    memmove(v->data + i + 1, v->data + i, (size_t)(v->len - 1 - i) * sizeof *v->data);\n    v->data[i] = x;`);
                    case 'of': self('new'); self('push'); return out(N + ' *', `long long n, ${decl(E, 'const *items')}`, `    ${N} *v = ${N}_new();\n    for (long long i = 0; i < n; i++)\n        ${N}_push(v, items[i]);\n    return v;`);
                    case 'filled': self('new'); self('push'); return out(N + ' *', `${Ex}, long long n`, `    ${N} *v = ${N}_new();\n    for (long long i = 0; i < n; i++)\n        ${N}_push(v, x);\n    return v;`);
                    case 'slice': self('new'); self('push'); return out(N + ' *', `const ${N} *v, long long from, long long to`, `    ${N} *part = ${N}_new();\n    if (from < 0)\n        from = from + v->len < 0 ? 0 : from + v->len;\n    if (to < 0)\n        to += v->len;\n    for (long long i = from; i < to && i < v->len; i++)\n        ${N}_push(part, v->data[i]);\n    return part;`);
                    case 'extend': self('push'); return out('void', `${N} *v, const ${N} *more`, `    long long n = more->len;\n    for (long long i = 0; i < n; i++)\n        ${N}_push(v, more->data[i]);`);
                    case 'copy': self('new'); self('extend'); return out(N + ' *', `const ${N} *v`, `    ${N} *c = ${N}_new();\n    ${N}_extend(c, v);\n    return c;`);
                    case 'concat': self('copy'); self('extend'); return out(N + ' *', `const ${N} *a, const ${N} *b`, `    ${N} *c = ${N}_copy(a);\n    ${N}_extend(c, b);\n    return c;`);
                    case 'reverse': return out('void', `${N} *v`, `    for (long long i = 0, j = v->len - 1; i < j; i++, j--) {\n        ${decl(E, 'x')} = v->data[i];\n        v->data[i] = v->data[j];\n        v->data[j] = x;\n    }`);
                    case 'sort': { const c = cmpName(e); return out('void', `${N} *v`, `    if (v->len > 1)\n        qsort(v->data, (size_t)v->len, sizeof *v->data, ${c});`); }
                    case 'sorted': self('copy'); self('sort'); return out(N + ' *', `const ${N} *v`, `    ${N} *c = ${N}_copy(v);\n    ${N}_sort(c);\n    return c;`);
                    case 'contains': { const q = eqExpr(e, 'v->data[i]', 'x'); inc('stdbool.h'); return out('bool', `const ${N} *v, ${Ex}`, `    for (long long i = 0; i < v->len; i++)\n        if (${q})\n            return true;\n    return false;`); }
                    case 'index_of': { die(); const q = eqExpr(e, 'v->data[i]', 'x'); return out('long long', `const ${N} *v, ${Ex}`, `    for (long long i = 0; i < v->len; i++)\n        if (${q})\n            return i;\n    die("value is not in list");\n    return -1;`); }
                    case 'eq': { const q = eqExpr(e, 'a->data[i]', 'b->data[i]'); inc('stdbool.h'); return out('bool', `const ${N} *a, const ${N} *b`, `    if (a->len != b->len)\n        return false;\n    for (long long i = 0; i < a->len; i++)\n        if (!(${q}))\n            return false;\n    return true;`); }
                    case 'sum': {
                        if (!/^(int|float|bool)$/.test(e.t)) error('sum of ' + IR.tyStr(t) + ' is not supported');
                        const S = e.t === 'float' ? 'double' : 'long long'; let guard = '';
                        if (e.t === 'float') { die(); guard = '    if (v->len == 0)\n        die("the sum of no numbers is the whole number 0 in Python");\n'; }
                        return out(S, `const ${N} *v`, `${guard}    ${S} s = 0;\n    for (long long i = 0; i < v->len; i++)\n        s += v->data[i];\n    return s;`);
                    }
                    case 'min': case 'max': {
                        die();
                        if (!/^(int|float|str)$/.test(e.t)) error(op + ' of ' + IR.tyStr(t) + ' is not supported');
                        const better = e.t === 'str' ? (inc('string.h'), `strcmp(v->data[i], best) ${op === 'min' ? '<' : '>'} 0`) : `v->data[i] ${op === 'min' ? '<' : '>'} best`;
                        return out(E, `const ${N} *v`, `    if (v->len == 0)\n        die("${op}() of an empty list");\n    ${decl(E, 'best')} = v->data[0];\n    for (long long i = 1; i < v->len; i++)\n        if (${better})\n            best = v->data[i];\n    return best;`);
                    }
                    case 'repr': {
                        str('str_concat'); let one;
                        if (e.t === 'int') one = `${str('str_from_int')}(v->data[i])`; else if (e.t === 'float') one = `${str('str_from_float')}(v->data[i])`; else if (e.t === 'bool') one = 'v->data[i] ? "True" : "False"'; else if (e.t === 'list') one = `${vecFn(e, 'repr')}(v->data[i])`; else { error('printing ' + IR.tyStr(t) + ' is not supported'); one = '""'; }
                        return out('const char *', `const ${N} *v`, `    const char *s = "[";\n    for (long long i = 0; i < v->len; i++)\n        s = str_concat(str_concat(s, i ? ", " : ""), ${one});\n    return str_concat(s, "]");`);
                    }
                }
                error('a list operation is not supported: ' + op); return '';
            });
        }

        // operations on a Map (dictionary) or a Set
        function mapFn(t, op) {
            const N = map(t), id = N + '_' + op, k = t.a[0], isSet = t.t === 'set';
            return lib(id, () => {
                const K = cty(k), Kx = decl(K, 'key'), self = (o) => mapFn(t, o), V = isSet ? null : cty(t.a[1]);
                const out = (ret, args, body) => `static ${decl(ret, id)}(${args})\n{\n${body}\n}`;
                switch (op) {
                    case 'new': mem(); inc('string.h'); return out(N + ' *', 'void', `    ${N} *m = mem_alloc(NULL, sizeof *m);\n    memset(m, 0, sizeof *m);\n    return m;`);
                    case 'slot': { // where the key is in index[], or where it would go
                        let h = '(size_t)key * 2654435761u';
                        if (k.t === 'str') { h = lib('str_hash', () => 'static size_t str_hash(const char *s)\n{\n    size_t h = 5381;\n    while (*s)\n        h = h * 33 + (unsigned char)*s++;\n    return h;\n}') + '(key)'; }
                        const q = eqExpr(k, 'e->key', 'key');
                        return out('size_t', `const ${N} *m, ${Kx}`, `    size_t mask = m->cap * 2 - 1;\n    size_t at = (${h}) & mask;\n    while (m->index[at]) {\n        const ${N}_entry *e = &m->entries[m->index[at] - 1];\n        if (e->used && ${q})\n            break;\n        at = (at + 1) & mask;\n    }\n    return at;`);
                    }
                    case 'find': self('slot'); return out(N + '_entry *', `const ${N} *m, ${Kx}`, `    if (!m->cap)\n        return NULL;\n    size_t n = m->index[${N}_slot(m, key)];\n    return n ? &m->entries[n - 1] : NULL;`);
                    case 'grow': self('slot'); mem(); inc('string.h'); return out('void', `${N} *m`, `    ${N}_entry *old = m->entries;\n    size_t count = m->count;\n    size_t cap = m->cap ? m->cap : 8;\n    while ((size_t)m->size * 2 >= cap)\n        cap *= 2;\n    m->cap = cap;\n    m->entries = mem_alloc(NULL, cap * sizeof *m->entries);\n    m->index = mem_alloc(m->index, cap * 2 * sizeof *m->index);\n    memset(m->index, 0, cap * 2 * sizeof *m->index);\n    m->count = 0;\n    for (size_t i = 0; i < count; i++) {\n        if (!old[i].used)\n            continue;\n        m->entries[m->count++] = old[i];\n        m->index[${N}_slot(m, old[i].key)] = m->count;\n    }`);
                    case 'put': case 'add': {
                        self('find'); self('grow');
                        const set = isSet ? '' : '\n    e->value = value;';
                        return out('void', `${N} *m, ${Kx}${isSet ? '' : ', ' + decl(V, 'value')}`, `    ${N}_entry *e = ${N}_find(m, key);\n    if (!e) {\n        if (m->count == m->cap)\n            ${N}_grow(m);\n        size_t at = ${N}_slot(m, key);\n        e = &m->entries[m->count++];\n        m->index[at] = m->count;\n        e->key = key;\n        e->used = true;\n        m->size++;\n    }${set}`);
                    }
                    case 'has': self('find'); return out('bool', `const ${N} *m, ${Kx}`, `    return ${N}_find(m, key) != NULL;`);
                    case 'get': self('find'); die(); return out(V, `const ${N} *m, ${Kx}`, `    ${N}_entry *e = ${N}_find(m, key);\n    if (!e)\n        die("KeyError");\n    return e->value;`);
                    case 'get_or': self('find'); return out(V, `const ${N} *m, ${Kx}, ${decl(V, 'fallback')}`, `    ${N}_entry *e = ${N}_find(m, key);\n    return e ? e->value : fallback;`);
                    case 'del': self('find'); die(); return out('void', `${N} *m, ${Kx}`, `    ${N}_entry *e = ${N}_find(m, key);\n    if (!e)\n        die("KeyError");\n    e->used = false;\n    m->size--;`);
                    case 'discard': self('find'); return out('void', `${N} *m, ${Kx}`, `    ${N}_entry *e = ${N}_find(m, key);\n    if (e) {\n        e->used = false;\n        m->size--;\n    }`);
                    case 'of': {
                        self('new'); self(isSet ? 'add' : 'put');
                        return out(N + ' *', `long long n, ${decl(K, 'const *keys')}${isSet ? '' : ', ' + decl(V, 'const *values')}`, `    ${N} *m = ${N}_new();\n    for (long long i = 0; i < n; i++)\n        ${N}_${isSet ? 'add' : 'put'}(m, keys[i]${isSet ? '' : ', values[i]'});\n    return m;`);
                    }
                    case 'keys': case 'sorted_keys': {
                        const vt = IR.list(k), VN = vec(vt); const news = vecFn(vt, 'new'), push = vecFn(vt, 'push'), sort = op === 'keys' ? '' : `\n    ${vecFn(vt, 'sort')}(keys);`;
                        return out(VN + ' *', `const ${N} *m`, `    ${VN} *keys = ${news}();\n    for (size_t i = 0; i < m->count; i++)\n        if (m->entries[i].used)\n            ${push}(keys, m->entries[i].key);${sort}\n    return keys;`);
                    }
                }
                error('a dictionary or set operation is not supported: ' + op); return '';
            });
        }

        // strings, numbers and input
        function str(id) {
            return lib(id, () => {
                const S = str, vs = () => { const t = IR.list(T.str); return { t, N: vec(t), make: vecFn(t, 'new'), push: vecFn(t, 'push') }; };
                const f = (sig, body) => `static ${sig}\n{\n${body}\n}`;
                switch (id) {
                    case 'str_copy': mem(); inc('string.h'); return f('const char *str_copy(const char *from, size_t n)', '    char *s = mem_alloc(NULL, n + 1);\n    memcpy(s, from, n);\n    s[n] = 0;\n    return s;');
                    case 'str_concat': mem(); inc('string.h'); return f('const char *str_concat(const char *a, const char *b)', '    size_t n = strlen(a), m = strlen(b);\n    char *s = mem_alloc(NULL, n + m + 1);\n    memcpy(s, a, n);\n    memcpy(s + n, b, m + 1);\n    return s;');
                    case 'str_repeat': mem(); inc('string.h'); return f('const char *str_repeat(const char *a, long long times)', '    size_t n = strlen(a), total = times > 0 ? n * (size_t)times : 0;\n    char *s = mem_alloc(NULL, total + 1);\n    for (size_t i = 0; i < total; i += n)\n        memcpy(s + i, a, n);\n    s[total] = 0;\n    return s;');
                    case 'str_len': return f('long long str_len(const char *s)', '    long long n = 0;\n    for (; *s; s++)\n        n += (*s & 0xC0) != 0x80; /* count characters, not UTF-8 bytes */\n    return n;');
                    case 'str_offset': return f('const char *str_offset(const char *s, long long i)', '    for (; *s && i > 0; i--)\n        for (s++; (*s & 0xC0) == 0x80; s++)\n            ;\n    return s;');
                    case 'str_ord_at': return f('long long str_ord_at(const char *s)', '    const unsigned char *u = (const unsigned char *)s;\n    if (u[0] < 0x80)\n        return u[0];\n    if (u[0] < 0xE0)\n        return (u[0] & 0x1FLL) << 6 | (u[1] & 0x3F);\n    if (u[0] < 0xF0)\n        return (u[0] & 0x0FLL) << 12 | (u[1] & 0x3FL) << 6 | (u[2] & 0x3F);\n    return (u[0] & 0x07LL) << 18 | (u[1] & 0x3FL) << 12 | (u[2] & 0x3FL) << 6 | (u[3] & 0x3F);');
                    case 'str_code_at': S('str_len'); S('str_offset'); S('str_ord_at'); die(); return f('long long str_code_at(const char *s, long long i)', '    if (i < 0)\n        i += str_len(s);\n    const char *p = i < 0 ? "" : str_offset(s, i);\n    if (!*p)\n        die("string index out of range");\n    return str_ord_at(p);');
                    case 'str_ord': S('str_len'); S('str_ord_at'); die(); return f('long long str_ord(const char *s)', '    if (str_len(s) != 1)\n        die("ord() expected a character");\n    return str_ord_at(s);');
                    case 'str_from_code': mem(); inc('string.h'); return f('const char *str_from_code(long long c)', '    static char ascii[128][2];\n    if (c > 0 && c < 128) {\n        ascii[c][0] = (char)c;\n        return ascii[c];\n    }\n    if (c <= 0 || c > 0x10FFFF)\n        die("this character cannot be held in a C string");\n    char *s = mem_alloc(NULL, 5);\n    memset(s, 0, 5);\n    int more = c < 0x800 ? 1 : c < 0x10000 ? 2 : 3;\n    s[0] = (char)((0xF00 >> (more + 1) & 0xFF) | c >> (6 * more));\n    for (int i = 1; i <= more; i++)\n        s[i] = (char)(0x80 | (c >> (6 * (more - i)) & 0x3F));\n    return s;');
                    case 'str_at': S('str_from_code'); S('str_code_at'); return f('const char *str_at(const char *s, long long i)', '    return str_from_code(str_code_at(s, i));');
                    case 'str_slice': S('str_len'); S('str_offset'); S('str_copy'); return f('const char *str_slice(const char *s, long long from, long long to)', '    long long n = str_len(s);\n    if (from < 0)\n        from = from + n < 0 ? 0 : from + n;\n    if (to < 0)\n        to += n;\n    if (to <= from)\n        return "";\n    const char *a = str_offset(s, from), *b = str_offset(a, to - from);\n    return str_copy(a, (size_t)(b - a));');
                    case 'str_find': inc('string.h'); return f('long long str_find(const char *s, const char *part)', '    const char *at = strstr(s, part);\n    if (!at)\n        return -1;\n    long long n = 0;\n    for (; s < at; s++)\n        n += (*s & 0xC0) != 0x80;\n    return n;');
                    case 'str_starts_with': inc('string.h'); inc('stdbool.h'); return f('bool str_starts_with(const char *s, const char *start)', '    return strncmp(s, start, strlen(start)) == 0;');
                    case 'str_ends_with': inc('string.h'); inc('stdbool.h'); return f('bool str_ends_with(const char *s, const char *end)', '    size_t n = strlen(s), m = strlen(end);\n    return n >= m && strcmp(s + n - m, end) == 0;');
                    case 'str_space': inc('string.h'); return f('size_t str_space(const char *s)', '    /* bytes of the white space character at s, 0 if there is none */\n    static const char *const wide[] = { "\\302\\205", "\\302\\240", "\\341\\232\\200", "\\342\\200\\250", "\\342\\200\\251", "\\342\\200\\257", "\\342\\201\\237", "\\343\\200\\200" };\n    const unsigned char *u = (const unsigned char *)s;\n    if ((u[0] >= 9 && u[0] <= 13) || (u[0] >= 28 && u[0] <= 32))\n        return 1;\n    if (u[0] == 0xE2 && u[1] == 0x80 && u[2] >= 0x80 && u[2] <= 0x8A)\n        return 3;\n    for (size_t i = 0; u[0] >= 0x80 && i < sizeof wide / sizeof *wide; i++)\n        if (strncmp(s, wide[i], strlen(wide[i])) == 0)\n            return strlen(wide[i]);\n    return 0;');
                    case 'str_strip': S('str_space'); S('str_copy'); return f('const char *str_strip(const char *s)', '    size_t n;\n    while ((n = str_space(s)) > 0)\n        s += n;\n    const char *end = s;\n    for (const char *p = s; *p; ) {\n        n = str_space(p);\n        p += n ? n : 1;\n        if (!n)\n            end = p;\n    }\n    return str_copy(s, (size_t)(end - s));');
                    case 'str_split_ws': { S('str_space'); S('str_copy'); const v = vs(); return f(`${v.N} *str_split_ws(const char *s)`, `    ${v.N} *parts = ${v.make}();\n    while (*s) {\n        size_t n = str_space(s);\n        if (n) {\n            s += n;\n            continue;\n        }\n        const char *start = s;\n        while (*s && !str_space(s))\n            s++;\n        ${v.push}(parts, str_copy(start, (size_t)(s - start)));\n    }\n    return parts;`); }
                    case 'str_split': { S('str_copy'); die(); inc('string.h'); const v = vs(); return f(`${v.N} *str_split(const char *s, const char *sep)`, `    ${v.N} *parts = ${v.make}();\n    const char *at;\n    if (!*sep)\n        die("empty separator");\n    while ((at = strstr(s, sep)) != NULL) {\n        ${v.push}(parts, str_copy(s, (size_t)(at - s)));\n        s = at + strlen(sep);\n    }\n    ${v.push}(parts, str_copy(s, strlen(s)));\n    return parts;`); }
                    case 'str_split_ints': { S('str_split_ws'); S('str_parse_int'); const t = IR.list(T.int), N = vec(t); return f(`${N} *str_split_ints(const char *s)`, `    ${vec(IR.list(T.str))} *parts = str_split_ws(s);\n    ${N} *numbers = ${vecFn(t, 'new')}();\n    for (long long i = 0; i < parts->len; i++)\n        ${vecFn(t, 'push')}(numbers, str_parse_int(parts->data[i]));\n    return numbers;`); }
                    case 'str_parse_int': S('str_space'); die(); inc('errno.h'); return f('long long str_parse_int(const char *s)', '    size_t n;\n    char *end;\n    while ((n = str_space(s)) > 0)\n        s += n;\n    errno = 0;\n    long long x = strtoll(s, &end, 10);\n    if (end == s || end[-1] < \'0\' || end[-1] > \'9\' || errno)\n        die("invalid literal for int()");\n    for (const char *p = end; *p; p += n)\n        if ((n = str_space(p)) == 0)\n            die("invalid literal for int()");\n    return x;');
                    case 'str_parse_float': S('str_space'); die(); inc('string.h'); return f('double str_parse_float(const char *s)', '    size_t n;\n    char *end;\n    while ((n = str_space(s)) > 0)\n        s += n;\n    double x = strtod(s, &end);\n    if (end == s || strcspn(s, "xX(") < (size_t)(end - s))\n        die("could not convert string to float");\n    for (const char *p = end; *p; p += n)\n        if ((n = str_space(p)) == 0)\n            die("could not convert string to float");\n    return x;');
                    case 'str_from_int': S('str_copy'); return f('const char *str_from_int(long long x)', '    char text[32];\n    snprintf(text, sizeof text, "%lld", x);\n    return str_copy(text, strlen(text));');
                    case 'str_from_float': S('str_copy'); inc('math.h'); inc('string.h'); return f('const char *str_from_float(double x)', '    /* the shortest text that reads back as x, laid out as Python does */\n    char text[64], digits[24];\n    int precision = 1, exponent, n = 0;\n    if (isnan(x))\n        return "nan";\n    if (isinf(x))\n        return x > 0 ? "inf" : "-inf";\n    for (; precision <= 17; precision++) {\n        snprintf(text, sizeof text, "%.*e", precision - 1, x);\n        if (strtod(text, NULL) == x)\n            break;\n    }\n    exponent = atoi(strchr(text, \'e\') + 1);\n    for (const char *p = text; *p != \'e\'; p++)\n        if (*p >= \'0\' && *p <= \'9\')\n            digits[n++] = *p;\n    while (n > 1 && digits[n - 1] == \'0\')\n        n--;\n    if (exponent < -4 || exponent >= 16) {\n        snprintf(text, sizeof text, "%s%c%s%.*se%c%02d", signbit(x) ? "-" : "", digits[0], n > 1 ? "." : "", n - 1, digits + 1, exponent < 0 ? \'-\' : \'+\', abs(exponent));\n    } else {\n        int decimals = n - 1 - exponent;\n        snprintf(text, sizeof text, "%.*f", decimals > 1 ? decimals : 1, x);\n    }\n    return str_copy(text, strlen(text));');
                    case 'str_fixed': mem(); return f('const char *str_fixed(double x, long long decimals)', '    if (decimals < 0 || decimals > 1000)\n        die("format precision out of range");\n    int n = snprintf(NULL, 0, "%.*f", (int)decimals, x);\n    char *s = mem_alloc(NULL, (size_t)n + 1);\n    snprintf(s, (size_t)n + 1, "%.*f", (int)decimals, x);\n    return s;');
                    case 'str_upper': case 'str_lower': { S('str_copy'); die(); const up = id === 'str_upper', a = up ? 'a' : 'A', z = up ? 'z' : 'Z', d = up ? '- 32' : '+ 32'; return f(`const char *${id}(const char *from)`, `    char *s = (char *)str_copy(from, strlen(from));\n    for (unsigned char *p = (unsigned char *)s; *p; p++) {\n        if (*p >= '${a}' && *p <= '${z}')\n            *p = (unsigned char)(*p ${d});\n        else if ((*p >= 0xC3 && *p <= 0xE2) || *p == 0xEF)\n            die("changing the case of this text is not supported");\n    }\n    return s;`); }
                    case 'str_is_digit': die(); inc('stdbool.h'); return f('bool str_is_digit(const char *s)', '    bool all = *s != 0;\n    for (; *s; s++) {\n        if ((unsigned char)*s > 127)\n            die("isdigit() beyond ASCII is not supported");\n        all = all && *s >= \'0\' && *s <= \'9\';\n    }\n    return all;');
                    case 'str_replace': { S('str_copy'); S('str_concat'); die(); inc('string.h'); return f('const char *str_replace(const char *s, const char *old, const char *new_text)', '    const char *out = "", *at;\n    if (!*old)\n        die("replacing an empty string is not supported");\n    while ((at = strstr(s, old)) != NULL) {\n        out = str_concat(str_concat(out, str_copy(s, (size_t)(at - s))), new_text);\n        s = at + strlen(old);\n    }\n    return str_concat(out, s);'); }
                    case 'str_join': { S('str_concat'); const v = vs(); return f(`const char *str_join(const char *sep, const ${v.N} *parts)`, '    const char *s = "";\n    for (long long i = 0; i < parts->len; i++)\n        s = str_concat(i ? str_concat(s, sep) : s, parts->data[i]);\n    return s;'); }
                    case 'str_join_ints': { S('str_concat'); S('str_from_int'); const N = vec(IR.list(T.int)); return f(`const char *str_join_ints(const char *sep, const ${N} *numbers)`, '    const char *s = "";\n    for (long long i = 0; i < numbers->len; i++)\n        s = str_concat(i ? str_concat(s, sep) : s, str_from_int(numbers->data[i]));\n    return s;'); }
                    case 'read_line': mem(); die(); return f('const char *read_line(void)', '    size_t cap = 128, n = 0;\n    char *s = mem_alloc(NULL, cap);\n    int ch;\n    while ((ch = getchar()) != EOF && ch != \'\\n\') {\n        if (n + 1 >= cap)\n            s = mem_alloc(s, cap *= 2);\n        s[n++] = (char)ch;\n    }\n    if (ch == EOF && n == 0)\n        die("EOF when reading a line");\n    if (n && s[n - 1] == \'\\r\')\n        n--;\n    s[n] = 0;\n    return s;');
                    case 'read_all': mem(); return f('const char *read_all(void)', '    size_t cap = 4096, n = 0;\n    char *s = mem_alloc(NULL, cap);\n    int ch;\n    while ((ch = getchar()) != EOF) {\n        if (n + 1 >= cap)\n            s = mem_alloc(s, cap *= 2);\n        s[n++] = (char)ch;\n    }\n    s[n] = 0;\n    return s;');
                    case 'int_floordiv': die(); return f('long long int_floordiv(long long a, long long b)', '    if (b == 0)\n        die("integer division or modulo by zero");\n    long long q = a / b;\n    return a % b != 0 && (a < 0) != (b < 0) ? q - 1 : q;');
                    case 'int_mod': die(); return f('long long int_mod(long long a, long long b)', '    if (b == 0)\n        die("integer division or modulo by zero");\n    long long r = a % b;\n    return r != 0 && (r < 0) != (b < 0) ? r + b : r;');
                    case 'int_pow': die(); return f('long long int_pow(long long base, long long exponent)', '    if (exponent < 0)\n        die("a negative power of a whole number is not a whole number");\n    long long r = 1;\n    for (; exponent > 0; exponent >>= 1) {\n        if (exponent & 1)\n            r *= base;\n        if (exponent > 1)\n            base *= base;\n    }\n    return r;');
                    case 'int_gcd': return f('long long int_gcd(long long a, long long b)', '    while (b != 0) {\n        long long t = a % b;\n        a = b;\n        b = t;\n    }\n    return a < 0 ? -a : a;');
                    case 'num_div': die(); return f('double num_div(double a, double b)', '    if (b == 0)\n        die("division by zero");\n    return a / b;');
                    case 'num_sqrt': die(); inc('math.h'); return f('double num_sqrt(double x)', '    if (x < 0)\n        die("math domain error");\n    return sqrt(x);');
                }
                error('a runtime function is missing: ' + id); return '';
            });
        }

        // ---------- types of expressions ----------
        function ty(e) {
            if (!e) return T.unknown;
            switch (e.k) {
                case 'name': return env[e.v] || e.ty || T.unknown;
                case 'lit': return e.t === 'none' ? T.unknown : T[e.t];
                case 'index': { const o = ty(e.o); return o.t === 'list' ? o.a[0] : o.t === 'dict' ? o.a[1] : o.t === 'str' ? T.str : T.unknown; }
                case 'cmp': case 'not': return T.bool;
                case 'logic': case 'cond': { const a = ty(e.k === 'cond' ? e.a : e.l), b = ty(e.k === 'cond' ? e.b : e.r); return same(a, b) ? a : unknown(a) ? b : unknown(b) ? a : IR.tyJoin(a, b); }
                case 'un': { const a = ty(e.e); return a.t === 'bool' ? T.int : a; }
                case 'bin': {
                    const a = ty(e.l), b = ty(e.r);
                    if (a.t === 'float' || b.t === 'float') return T.float;
                    if (/^(int|bool)$/.test(a.t) && /^(int|bool)$/.test(b.t)) return a.t === 'bool' && b.t === 'bool' && /^[&|^]$/.test(e.op) ? T.bool : T.int;
                    return unknown(a) ? b : a;
                }
                case 'list': { let el = T.unknown; e.items.forEach((x, i) => { const t = ty(x); el = i === 0 || unknown(el) ? t : same(el, t) || unknown(t) ? el : IR.tyJoin(el, t); }); return el.t === 'unknown' && e.ty ? e.ty : IR.list(el); }
                case 'dict': return e.items.length ? IR.dict(ty(e.items[0][0]), ty(e.items[0][1])) : e.ty || T.unknown;
                case 'call': {
                    if (e.fn) {
                        if (funcs[e.fn]) return funcs[e.fn].ret || T.void;
                        if (e.fn === 'set' && e.args.length === 1) { const a = ty(e.args[0]); return a.t === 'list' || a.t === 'set' ? IR.set(a.a[0]) : a.t === 'str' ? IR.set(T.str) : T.unknown; }
                        return e.ty || T.unknown;
                    }
                    const a = e.args.map(ty), a0 = a[0] || T.unknown;
                    switch (e.op) {
                        case 'dict.get': case 'dict.get_default': return a0.a ? a0.a[1] : T.unknown;
                        case 'dict.keys': case 'dict.sorted_keys': return a0.a ? IR.list(a0.a[0]) : T.unknown;
                        case 'list.get': case 'list.pop': case 'list.min': case 'list.max': return a0.a ? a0.a[0] : T.unknown;
                        case 'list.sum': return a0.a ? (a0.a[0].t === 'float' ? T.float : T.int) : T.unknown;
                        case 'list.filled': return IR.list(a0);
                        case 'list.sorted': case 'list.copy': case 'list.slice': return a0.a ? IR.list(a0.a[0]) : a0;
                        case 'num.abs': return a0.t === 'bool' ? T.int : a0;
                        case 'num.min': case 'num.max': return a0.t === 'float' || (a[1] || {}).t === 'float' ? T.float : a0;
                        case 'str.split_ws': case 'str.split_sep': return IR.list(T.str);
                        case 'str.split_ints': return IR.list(T.int);
                        case 'str.char_at': case 'str.slice': return T.str;
                        default: return (e.ty && !unknown(e.ty)) ? e.ty : X.typeOf(e, { locals: env }, funcs);
                    }
                }
                default: return e.ty || T.unknown;
            }
        }

        // ---------- expressions ----------
        const isChar = (e) => (e.k === 'index' && ty(e.o).t === 'str') || (e.op === 'str.char_at');
        const oneChar = (e) => e.k === 'lit' && e.t === 'str' && [...e.v].length === 1 && e.v !== '\0';
        const charLit = (v) => { const c = v.codePointAt(0); if (c < 32 || c > 126) return { '\n': "'\\n'", '\t': "'\\t'", '\r': "'\\r'" }[v] || '0x' + c.toString(16).toUpperCase(); return "'" + (v === "'" || v === '\\' ? '\\' : '') + v + "'"; };
        const call = (f, ...args) => atom(f + '(' + args.map((a) => (typeof a === 'string' ? a : a.s)).join(', ') + ')');
        const bin = (op, l, r) => { const p = op === '==' || op === '!=' ? PREC.eq : /^[<>]=?$/.test(op) ? PREC.rel : PREC[op]; return { s: wrap(l, p) + ' ' + op + ' ' + wrap(r, p + 1), p }; };

        function intLit(v) {
            let s = String(v).replace(/_/g, '');
            if (/^-?0[bBoO]/.test(s)) s = BigInt(s).toString();
            const b = BigInt(s.replace(/^-/, ''));
            if (b > 9223372036854775807n) error('a whole number too large for long long: ' + v);
            return b > 2147483647n ? s + 'LL' : s;
        }

        // an expression whose value goes into a place of a known type
        function exAs(e, want) {
            if (want && cont(want) && !unknown(want)) {
                if (e.k === 'list' && want.t === 'list') {
                    if (!e.items.length) return call(vecFn(want, 'new'));
                    const E = cty(want.a[0]);
                    return call(vecFn(want, 'of'), String(e.items.length), '(' + decl(E, '[]') + '){' + e.items.map((x) => exAs(x, want.a[0]).s).join(', ') + '}');
                }
                if (e.k === 'dict' && want.t === 'dict') {
                    if (!e.items.length) return call(mapFn(want, 'new'));
                    const arr = (t, i) => '(' + decl(cty(t), '[]') + '){' + e.items.map((p) => exAs(p[i], t).s).join(', ') + '}';
                    return call(mapFn(want, 'of'), String(e.items.length), arr(want.a[0], 0), arr(want.a[1], 1));
                }
                if (e.k === 'dict' && want.t === 'set' && !e.items.length) { error('{} is a dictionary in Python, not a set'); return atom('NULL'); }
                if (e.k === 'call' && e.fn === 'set' && !funcs.set) {
                    if (want.t !== 'set') error('set() where ' + IR.tyStr(want) + ' is expected');
                    if (!e.args.length) return call(mapFn(want, 'new'));
                    const a = ty(e.args[0]);
                    if (a.t === 'list' && same(a.a[0], want.a[0])) return call(mapFn(want, 'of'), ex(e.args[0]).s + '->len', ex(e.args[0]).s + '->data');
                    error('set() of ' + IR.tyStr(a) + ' is not supported'); return atom('NULL');
                }
            }
            const have = ty(e);
            if (want && !unknown(want) && !unknown(have) && !same(want, have)) error('a value of type ' + IR.tyStr(have) + ' is used where ' + IR.tyStr(want) + ' is expected (Python would keep its own type)');
            return ex(e, want);
        }

        function strCmp(e) { // == != < ... between strings or characters
            const op = { is: '==', 'is not': '!=' }[e.op] || e.op;
            const code = (x) => {
                if (oneChar(x)) return atom(charLit(x.v));
                const o = x.k === 'index' ? x.o : x.args[0], i = x.k === 'index' ? x.i : x.args[1];
                str('str_code_at'); return call('str_code_at', ex(o), ex(i));
            };
            if ((isChar(e.l) && (isChar(e.r) || oneChar(e.r))) || (isChar(e.r) && oneChar(e.l))) return bin(op, code(e.l), code(e.r));
            inc('string.h'); return bin(op, call('strcmp', ex(e.l), ex(e.r)), atom('0'));
        }

        function ex(e, want) {
            switch (e.k) {
                case 'lit':
                    if (e.t === 'int') return atom(intLit(e.v));
                    if (e.t === 'float') { const s = String(e.v).replace(/_/g, ''); return atom(/[.eE]/.test(s) ? s : s + '.0'); }
                    if (e.t === 'str') { if (e.v.indexOf('\0') >= 0) error('a string holding a zero byte'); return atom(cStr(e.v)); }
                    if (e.t === 'bool') { inc('stdbool.h'); return atom(e.v === 'true' || e.v === 'True' ? 'true' : 'false'); }
                    error('None is not supported'); return atom('0');
                case 'name': if (funcs[e.v] && !env[e.v]) error('a function used as a value: ' + e.v); return atom(safe(e.v));
                case 'bin': {
                    const t = ty(e), a = ty(e.l), b = ty(e.r);
                    if (a.t === 'list' && e.op === '+' && same(a, b)) return call(vecFn(a, 'concat'), ex(e.l), ex(e.r));
                    if (a.t === 'list' && e.op === '+' && e.r.k === 'list') return call(vecFn(a, 'concat'), ex(e.l), exAs(e.r, a));
                    if (e.op === '+' && a.t === 'str' && b.t === 'str') { str('str_concat'); return call('str_concat', ex(e.l), ex(e.r)); }
                    if (!/^(int|float|bool)$/.test(a.t) || !/^(int|float|bool)$/.test(b.t) || !/^(\+|-|\*|&|\||\^|<<|>>)$/.test(e.op)) { error('the operator ' + e.op + ' between ' + IR.tyStr(a) + ' and ' + IR.tyStr(b) + ' is not supported'); return atom('0'); }
                    let l = ex(e.l); const r = ex(e.r);
                    // whole numbers written out are int in C: widen one so the result is long long
                    if (t.t === 'int' && narrow(e.l) && (narrow(e.r) || e.op === '<<') && /^\d+$/.test(l.s)) l = atom(l.s + 'LL');
                    return bin(e.op, l, r);
                }
                case 'un': { const x = ex(e.e); const s = wrap(x, PREC.un); return { s: e.op + (s[0] === e.op ? '(' + s + ')' : s), p: PREC.un }; }
                case 'not': {
                    if (e.e.k === 'cmp' && ty(e.e.l).t !== 'float') { const flip = { '==': '!=', '!=': '==', '<': '>=', '>=': '<', '>': '<=', '<=': '>' }[e.e.op]; if (flip) return ex(Object.assign({}, e.e, { op: flip })); }
                    const x = ex(e.e); return { s: '!' + wrap(x, PREC.un), p: PREC.un };
                }
                case 'logic': {
                    if (ty(e.l).t !== 'bool' || ty(e.r).t !== 'bool') error('"' + e.op + '" used for its value rather than as a condition');
                    const p = e.op === 'and' ? PREC.and : PREC.or, side = (x, min) => { const y = ex(x); return x.k === 'logic' && x.op === 'and' && e.op === 'or' ? '(' + y.s + ')' : wrap(y, min); };
                    return { s: side(e.l, p) + (e.op === 'and' ? ' && ' : ' || ') + side(e.r, p + 1), p };
                }
                case 'cmp': {
                    const a = ty(e.l), b = ty(e.r), op = { is: '==', 'is not': '!=' }[e.op] || e.op;
                    if (a.t === 'str' && b.t === 'str') return strCmp(e);
                    if (a.t === 'list' && (op === '==' || op === '!=') && (same(a, b) || e.r.k === 'list')) { const c = call(vecFn(a, 'eq'), ex(e.l), exAs(e.r, a)); return op === '==' ? c : { s: '!' + c.s, p: PREC.un }; }
                    if (!/^(int|float|bool)$/.test(a.t) || !/^(int|float|bool)$/.test(b.t)) error('comparing ' + IR.tyStr(a) + ' with ' + IR.tyStr(b) + ' by ' + e.op + ' is not supported');
                    return bin(op, ex(e.l), ex(e.r));
                }
                case 'cond': { const t = want || ty(e), c = ex(e.c), a = exAs(e.a, t), b = exAs(e.b, t); return { s: wrap(c, PREC.cond + 1) + ' ? ' + wrap(a, PREC.cond + 1) + ' : ' + wrap(b, PREC.cond), p: PREC.cond }; }
                case 'list': case 'dict': { const t = want && cont(want) ? want : ty(e); if (unknown(t)) { error('the element type of an empty collection is not known'); return atom('NULL'); } return exAs(e, t); }
                case 'index': {
                    const o = ty(e.o);
                    if (o.t === 'list') { intIndex(e.i); return call(vecFn(o, 'get'), ex(e.o), ex(e.i)); }
                    if (o.t === 'dict') return call(mapFn(o, 'get'), ex(e.o), exAs(e.i, o.a[0]));
                    if (o.t === 'str') { intIndex(e.i); str('str_at'); return call('str_at', ex(e.o), ex(e.i)); }
                    error('indexing a value of type ' + IR.tyStr(o)); return atom('0');
                }
                case 'call': return e.fn ? userCall(e) : opCall(e, want);
                case 'native': error('this has no translation: ' + e.src.split('\n')[0]); return atom('0');
            }
            error('unsupported expression ' + e.k); return atom('0');
        }
        const intIndex = (i) => { if (!/^(int|bool)$/.test(ty(i).t)) error('an index that is not a whole number'); };
        const narrow = (e) => e.k === 'lit' || ty(e).t === 'bool' || (e.k === 'un' && narrow(e.e)) || (e.k === 'bin' && narrow(e.l) && narrow(e.r)) || (e.k === 'cond' && narrow(e.a) && narrow(e.b));

        function userCall(e) {
            const f = funcs[e.fn];
            if (!f) {
                if (e.fn === 'set' && !funcs.set) { const t = ty(e); if (!unknown(t)) return exAs(e, t); }
                error('not a function of this program and not a known operation: ' + e.fn); return atom('0');
            }
            if (e.args.length !== f.params.length) error('wrong number of arguments for ' + e.fn);
            return call(safe(e.fn), ...e.args.map((a, i) => (f.params[i] ? exAs(a, f.params[i].ty) : ex(a))));
        }

        function text(e) { // str(x)
            const t = ty(e);
            if (e.k === 'native' || t.t === 'str') return ex(e);
            if (t.t === 'int') { str('str_from_int'); return call('str_from_int', ex(e)); }
            if (t.t === 'float') { str('str_from_float'); return call('str_from_float', ex(e)); }
            if (t.t === 'bool') return { s: wrap(ex(e), PREC.cond + 1) + ' ? "True" : "False"', p: PREC.cond };
            if (t.t === 'list') return call(vecFn(t, 'repr'), ex(e));
            error('turning ' + IR.tyStr(t) + ' into text is not supported'); return atom('""');
        }

        function print(e, open) { // open: no newline after it. print(...) arrives as one string joined from its parts: give printf the parts back
            const leaves = []; const split = (x) => { if (x.k === 'call' && x.op === 'str.concat') x.args.forEach(split); else if (x.k === 'bin' && x.op === '+' && ty(x).t === 'str') { split(x.l); split(x.r); } else leaves.push(x); };
            split(e);
            let fmt = ''; const args = []; const literal = (s) => s.replace(/%/g, '%%');
            leaves.forEach((x) => {
                if (x.k === 'lit' && x.t === 'str') { if (x.v.indexOf('\0') >= 0) error('a string holding a zero byte'); fmt += literal(x.v); return; }
                const v = x.k === 'call' && x.op === 'conv.str' ? x.args[0] : x, t = ty(v);
                if (t.t === 'int') { fmt += '%lld'; const a = ex(v); args.push(/^-?\d+$/.test(a.s) ? a.s + 'LL' : narrow(v) ? '(long long)(' + a.s + ')' : a.s); return; }
                fmt += '%s'; args.push(text(v).s);
            });
            if (!args.length) return (open ? 'fputs(' + cStr(fmt.replace(/%%/g, '%')) + ', stdout)' : 'puts(' + cStr(fmt.replace(/%%/g, '%')) + ')');
            if (fmt === '%s') return open ? 'fputs(' + args[0] + ', stdout)' : 'puts(' + args[0] + ')';
            return 'printf(' + cStr(fmt + (open ? '' : '\n')) + ', ' + args.join(', ') + ')';
        }

        const numeric = (e) => { const t = ty(e); if (!/^(int|float|bool)$/.test(t.t)) error('a number is expected, not ' + IR.tyStr(t)); return ex(e); };
        function opCall(e, want) {
            const op = e.op, a = e.args, t0 = a.length ? ty(a[0]) : T.unknown;
            const s = (f, ...more) => { str(f); return call(f, ...(more.length ? more : a.map((x) => ex(x)))); };
            const need = (kind) => { if (t0.t !== kind) { error(op + ' on ' + IR.tyStr(t0) + ' is not supported'); return false; } return true; };
            const vf = (o, ...more) => (need('list') ? call(vecFn(t0, o), ex(a[0]), ...more) : atom('0'));
            switch (op) {
                case 'list.min': case 'list.max': case 'list.sum':
                    if (t0.t === 'set') return call(vecFn(IR.list(t0.a[0]), op.slice(5)), call(mapFn(t0, 'keys'), ex(a[0])));
                    break;
                case 'list.sorted':
                    if (t0.t === 'set') return call(mapFn(t0, 'sorted_keys'), ex(a[0]));
                    break;
            }
            switch (op) {
                case 'io.print_line': return atom(print(a[0]));
                case 'io.write': return atom(print(a[0], true));
                case 'io.read_line': return s('read_line');
                case 'io.read_all': return s('read_all');
                case 'conv.int': if (t0.t === 'str') return s('str_parse_int'); if (t0.t === 'int') return ex(a[0]); return { s: '(long long)' + wrap(numeric(a[0]), PREC.un), p: PREC.un };
                case 'conv.float': if (t0.t === 'str') return s('str_parse_float'); if (t0.t === 'float') return ex(a[0]); return { s: '(double)' + wrap(numeric(a[0]), PREC.un), p: PREC.un };
                case 'conv.str': return text(a[0]);
                case 'conv.bool':
                    if (t0.t === 'bool') return ex(a[0]);
                    if (t0.t === 'str') return bin('!=', atom(wrap(ex(a[0]), PREC.atom) + '[0]'), atom('0'));
                    if (cont(t0)) return bin('>', opCall({ op: 'coll.len', args: a }), atom('0'));
                    return bin('!=', numeric(a[0]), atom('0'));
                case 'coll.len':
                    if (t0.t === 'str') return s('str_len');
                    if (t0.t === 'list') return atom(wrap(ex(a[0]), PREC.atom) + '->len');
                    if (t0.t === 'dict' || t0.t === 'set') return atom(wrap(ex(a[0]), PREC.atom) + '->size');
                    error('len of ' + IR.tyStr(t0) + ' is not supported'); return atom('0');
                case 'coll.contains':
                    if (t0.t === 'str') { inc('string.h'); return bin('!=', call('strstr', ex(a[0]), exAs(a[1], T.str)), atom('NULL')); }
                    if (t0.t === 'list') return call(vecFn(t0, 'contains'), ex(a[0]), exAs(a[1], t0.a[0]));
                    if (t0.t === 'dict' || t0.t === 'set') return call(mapFn(t0, 'has'), ex(a[0]), exAs(a[1], t0.a[0]));
                    error('"in" on ' + IR.tyStr(t0) + ' is not supported'); return atom('0');
                case 'num.abs': if (t0.t === 'float') { inc('math.h'); return call('fabs', ex(a[0])); } return call('llabs', numeric(a[0]));
                case 'num.min': case 'num.max': {
                    const t1 = ty(a[1]);
                    if (!same(t0, t1) || !/^(int|float)$/.test(t0.t) || a.length !== 2) error(op + ' of ' + IR.tyStr(t0) + ' and ' + IR.tyStr(t1) + ' is not supported');
                    const id = (op === 'num.min' ? 'min_' : 'max_') + t0.t, C = t0.t === 'float' ? 'double' : 'long long';
                    lib(id, () => `static ${C} ${id}(${C} a, ${C} b)\n{\n    return b ${op === 'num.min' ? '<' : '>'} a ? b : a;\n}`);
                    return call(id, ex(a[0]), ex(a[1]));
                }
                case 'int.floordiv': return s('int_floordiv');
                case 'int.mod': return s('int_mod');
                case 'int.pow': return s('int_pow');
                case 'math.gcd': return s('int_gcd');
                case 'num.div': {
                    const safeDivisor = a[1].k === 'lit' && Number(a[1].v) !== 0;
                    if (safeDivisor) return bin('/', { s: '(double)' + wrap(numeric(a[0]), PREC.un), p: PREC.un }, ex(a[1]));
                    str('num_div'); return call('num_div', numeric(a[0]), numeric(a[1]));
                }
                case 'math.sqrt': str('num_sqrt'); return call('num_sqrt', numeric(a[0]));
                case 'math.floor': case 'math.ceil': inc('math.h'); return { s: '(long long)' + op.slice(5) + '(' + numeric(a[0]).s + ')', p: PREC.un };
                case 'num.round':
                    if (a.length > 1) error('round to a number of places is not supported');
                    if (t0.t === 'int') return ex(a[0]);
                    inc('math.h'); return { s: '(long long)nearbyint(' + numeric(a[0]).s + ')', p: PREC.un };
                case 'fmt.fixed': str('str_fixed'); return call('str_fixed', numeric(a[0]), ex(a[1]));
                case 'list.new': if (want && want.t === 'list') return call(vecFn(want, 'new')); error('the element type of an empty list is not known'); return atom('NULL');
                case 'list.filled': { const t = want && want.t === 'list' ? want : IR.list(t0); return call(vecFn(t, 'filled'), exAs(a[0], t.a[0]), exAs(a[1], T.int)); }
                case 'list.append': return vf('push', exAs(a[1], t0.a && t0.a[0]));
                case 'list.pop': if (a.length > 1) error('pop at a position is not supported'); return vf('pop');
                case 'list.insert': return vf('insert', ex(a[1]), exAs(a[2], t0.a && t0.a[0]));
                case 'list.reverse': return vf('reverse');
                case 'list.sort': return vf('sort');
                case 'list.sorted':
                    if (t0.t === 'set') return call(mapFn(t0, 'sorted_keys'), ex(a[0]));
                    if (t0.t === 'dict') return call(mapFn(t0, 'sorted_keys'), ex(a[0]));
                    if (a[0].op === 'dict.keys') return call(mapFn(ty(a[0].args[0]), 'sorted_keys'), ex(a[0].args[0]));
                    return vf('sorted');
                case 'list.copy':
                    if (t0.t === 'dict') return call(mapFn(t0, 'keys'), ex(a[0]));
                    if (a[0].op === 'dict.keys' || a[0].op === 'dict.sorted_keys') return ex(a[0]);
                    return vf('copy');
                case 'list.index_of': return vf('index_of', exAs(a[1], t0.a && t0.a[0]));
                case 'list.sum': return vf('sum');
                case 'list.min': return vf('min');
                case 'list.max': return vf('max');
                case 'list.get': return ex({ k: 'index', o: a[0], i: a[1] });
                case 'list.set': return vf('set', ex(a[1]), exAs(a[2], t0.a && t0.a[0]));
                case 'list.slice': intIndex(a[1]); intIndex(a[2]); return vf('slice', ex(a[1]), ex(a[2]));
                case 'dict.new': if (want && want.t === 'dict') return call(mapFn(want, 'new')); error('the types of an empty dictionary are not known'); return atom('NULL');
                case 'dict.get': return need('dict') ? call(mapFn(t0, 'get'), ex(a[0]), exAs(a[1], t0.a[0])) : atom('0');
                case 'dict.get_default': return need('dict') ? call(mapFn(t0, 'get_or'), ex(a[0]), exAs(a[1], t0.a[0]), exAs(a[2], t0.a[1])) : atom('0');
                case 'dict.put': return need('dict') ? call(mapFn(t0, 'put'), ex(a[0]), exAs(a[1], t0.a[0]), exAs(a[2], t0.a[1])) : atom('0');
                case 'dict.delete': return need('dict') ? call(mapFn(t0, 'del'), ex(a[0]), exAs(a[1], t0.a[0])) : atom('0');
                case 'dict.keys': return need('dict') ? call(mapFn(t0, 'keys'), ex(a[0])) : atom('0');
                case 'dict.sorted_keys': return t0.t === 'set' ? call(mapFn(t0, 'sorted_keys'), ex(a[0])) : need('dict') ? call(mapFn(t0, 'sorted_keys'), ex(a[0])) : atom('0');
                case 'set.add': return need('set') ? call(mapFn(t0, 'add'), ex(a[0]), exAs(a[1], t0.a[0])) : atom('0');
                case 'set.remove': return need('set') ? call(mapFn(t0, 'del'), ex(a[0]), exAs(a[1], t0.a[0])) : atom('0');
                case 'set.discard': return need('set') ? call(mapFn(t0, 'discard'), ex(a[0]), exAs(a[1], t0.a[0])) : atom('0');
                case 'str.char_at': intIndex(a[1]); return s('str_at');
                case 'str.slice': intIndex(a[1]); intIndex(a[2]); return s('str_slice');
                case 'str.split_ws': return s('str_split_ws');
                case 'str.split_sep': return s('str_split');
                case 'str.split_ints': return s('str_split_ints');
                case 'str.strip': if (a.length > 1) error('strip of chosen characters is not supported'); return s('str_strip');
                case 'str.upper': return s('str_upper');
                case 'str.lower': return s('str_lower');
                case 'str.replace': return s('str_replace');
                case 'str.find': if (a.length > 2) error('find from a position is not supported'); return s('str_find');
                case 'str.startswith': return s('str_starts_with');
                case 'str.endswith': return s('str_ends_with');
                case 'str.is_digit': return s('str_is_digit');
                case 'str.concat': return s('str_concat');
                case 'str.repeat': return s('str_repeat');
                case 'str.from_code': return s('str_from_code');
                case 'str.char_code': {
                    if (isChar(a[0])) { const x = a[0], o = x.k === 'index' ? x.o : x.args[0], i = x.k === 'index' ? x.i : x.args[1]; str('str_code_at'); return call('str_code_at', ex(o), ex(i)); }
                    return s('str_ord');
                }
                case 'str.join': case 'str.join_num': {
                    const t = ty(a[1]);
                    if (t.t !== 'list' || !/^(str|int)$/.test(t.a[0].t)) { error('joining ' + IR.tyStr(t) + ' is not supported'); return atom('""'); }
                    return s(t.a[0].t === 'int' ? 'str_join_ints' : 'str_join');
                }
            }
            error('the operation ' + op + ' has no translation'); return atom('0');
        }

        // ---------- order of evaluation ----------
        // C leaves the order in which operands and arguments are computed open. Where a statement both changes something (a call, pop, input) and
        // looks at it elsewhere, the parts are first put into variables, in the order Python computes them.
        const effectful = new Set();
        const changes = (x) => x.k === 'call' && (x.op ? /^(io\.|list\.(pop|append|insert|sort|reverse|set)$|dict\.(put|delete)$|set\.(add|remove|discard)$)/.test(x.op) : effectful.has(x.fn));
        for (let grew = true; grew;) {
            grew = false;
            Object.keys(funcs).forEach((f) => { if (effectful.has(f)) return; let hit = false; walk(funcs[f].body, (x) => { if (changes(x) || ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'index') || (x.k === 'aug' && cont(ty(x.to)))) hit = true; }); if (hit) { effectful.add(f); grew = true; } });
        }
        const kids = (x) => (x.k === 'dict' ? [].concat(...x.items.map((p, i) => [[p, 0], [p, 1]])) : x.args ? x.args.map((y, i) => [x.args, i]) : x.items ? x.items.map((y, i) => [x.items, i]) : ['l', 'r', 'e', 'o', 'i'].filter((k) => x[k] && x[k].k).map((k) => [x, k]));
        // slots: [[holder, key]] in the order Python evaluates them; keep: the slot whose own call may stay where it is
        function order(slots, keep, pre) {
            const list = [];
            const visit = (holder, key, above) => {
                const x = holder[key];
                if (x.k === 'logic' || x.k === 'cond') { // C does keep the order here; each operand is its own unit
                    const first = x.k === 'cond' ? 'c' : 'l';
                    order([[x, first]], false, pre);
                    (x.k === 'cond' ? ['a', 'b'] : ['r']).forEach((k) => { const inner = []; order([[x, k]], false, inner); if (inner.length) error('a condition that both changes and reads a value, after "and", "or" or "if"'); });
                    let e = false, r = false; walk(x, (y) => { if (changes(y)) e = true; if (reads(y)) r = true; });
                    list.push({ holder, key, above, effect: e, read: r }); return;
                }
                const node = { holder, key, above }; kids(x).forEach(([h, k]) => visit(h, k, above.concat(node)));
                node.effect = changes(x); node.read = reads(x); list.push(node);
            };
            slots.forEach(([h, k]) => visit(h, k, []));
            if (keep) list.pop();
            const effects = list.filter((n) => n.effect);
            if (!effects.length) return;
            const related = (a, b) => a === b || a.above.indexOf(b) >= 0 || b.above.indexOf(a) >= 0;
            if (effects.length === 1 && !list.some((n) => (n.read || n.effect) && !related(n, effects[0]))) return;
            const last = list.indexOf(effects[effects.length - 1]);
            list.slice(0, last + 1).forEach((n) => {
                if (!(n.effect || n.read) || (!n.effect && n.above.some((p) => p.read && !p.effect && list.indexOf(p) <= last))) return;
                const x = n.holder[n.key], t = ty(x);
                if (t.t === 'void') return;
                const v = fresh('tmp'); env[v] = t;
                pre.push(decl(cty(t), v) + ' = ' + ex(x).s + ';');
                n.holder[n.key] = name(v, t);
            });
        }
        const reads = (x) => (x.k === 'index' && ty(x.o).t !== 'str') || (x.k === 'call' && (x.args || []).some((y) => cont(ty(y)))) || (x.k === 'cmp' && cont(ty(x.l)));

        // ---------- statements ----------
        const out = []; const ind = (d) => '    '.repeat(d);
        const post = (s) => (s.c && s.c.a ? ' /* ' + cComment(s.c.a) + ' */' : '');
        function before(s, d) { if (s.c && s.c.sp && out.length && !/\{$/.test(out[out.length - 1])) out.push(''); ((s.c && s.c.b) || []).forEach((t) => out.push(ind(d) + '/* ' + cComment(t) + ' */')); }
        let plan = null;

        // which variables can be declared where they are first set, and which loop variables live beyond their loop
        function declarations(f) {
            const params = new Set(f.params.map((p) => p.name)), loopVars = new Set(), outer = new Set(), refs = new Map(), assigned = new Map();
            IR.walkStmts(f.body, (s) => { if (s.k === 'forrange' || s.k === 'foreach') loopVars.add(s.var); });
            let bid = 0;
            const note = (v, path, bound, stmt) => {
                if (loopVars.has(v) && !bound.has(v)) outer.add(v);
                if (bound.has(v)) { if (stmt) assigned.set(v, true); return; }
                if (!refs.has(v)) refs.set(v, { first: stmt, path, all: [] });
                refs.get(v).all.push(path);
            };
            const look = (e, path, bound) => walk(e, (x) => { if (x.k === 'name') note(x.v, path, bound, null); });
            const go = (body, path, bound) => (body || []).forEach((s) => {
                switch (s.k) {
                    case 'assign': look(s.val, path, bound); if (s.to.k === 'name') note(s.to.v, path, bound, s); else look(s.to, path, bound); break;
                    case 'aug': look(s.to, path, bound); look(s.val, path, bound); if (s.to.k === 'name' && bound.has(s.to.v)) assigned.set(s.to.v, true); break;
                    case 'if': look(s.cond, path, bound); go(s.then, path.concat(++bid), bound); go(s.else, path.concat(++bid), bound); break;
                    case 'while': look(s.cond, path, bound); go(s.body, path.concat(++bid), bound); break;
                    case 'forrange': look(s.from, path, bound); look(s.to, path, bound); go(s.body, path.concat(++bid), new Set([...bound, s.var])); break;
                    case 'foreach': look(s.iter, path, bound); go(s.body, path.concat(++bid), new Set([...bound, s.var])); break;
                    case 'ret': if (s.val) look(s.val, path, bound); break;
                    case 'expr': look(s.e, path, bound); break;
                    case 'raise': if (s.val) look(s.val, path, bound); break;
                }
            });
            go(f.body, [], new Set());
            const here = new Set(), top = [];
            refs.forEach((r, v) => {
                if (params.has(v) || !(v in env) || (L.globals.some((g) => g.to.v === v))) return;
                const inside = r.first && r.all.every((p) => r.path.every((id, i) => p[i] === id));
                if (inside && !outer.has(v)) here.add(r.first); else top.push(v);
            });
            params.forEach((p) => { if (loopVars.has(p)) outer.add(p); });
            // a loop variable that lives only in its loop may have another type in each loop
            Object.keys(env).forEach((v) => { if (unknown(env[v]) && (!loopVars.has(v) || outer.has(v))) error('the type of ' + v + ' is not known, or it holds values of different types'); });
            return { here, top, outer, assigned };
        }

        const block = (body, d) => (body || []).forEach((s) => stmt(s, d));
        const lines = (pre, d) => pre.forEach((l) => out.push(ind(d) + l));
        const conditionOf = (s, pre) => { const h = { c: IR.clone(s.cond) }; order([[h, 'c']], false, pre); return ex(h.c).s; };
        const lenMutates = (body) => { let m = false; walk(body, (x) => { if (x.k === 'call' && ((x.op && /^(list\.(append|pop|insert)|dict\.(put|delete)|set\.(add|remove|discard))$/.test(x.op)) || (x.fn && effectful.has(x.fn)))) m = true; if (x.k === 'aug' && cont(ty(x.to))) m = true; if (x.k === 'assign' && x.to.k === 'index' && ty(x.to.o).t === 'dict') m = true; }); return m; };
        const stable = (e, body) => {
            if (e.k === 'lit') return true;
            if (e.k === 'name') return !sets(e.v, body);
            if (e.k === 'bin') return stable(e.l, body) && stable(e.r, body);
            return e.k === 'call' && e.op === 'coll.len' && e.args[0].k === 'name' && ty(e.args[0]).t !== 'str' && !sets(e.args[0].v, body) && !lenMutates(body);
        };

        function stmt(s, d) {
            before(s, d); const I = ind(d);
            switch (s.k) {
                case 'comment': out.push(I + '/* ' + cComment(s.s) + ' */'); return;
                case 'pass': case 'import': case 'declare': if (s.c && s.c.a) out.push(I + '/* ' + cComment(s.c.a) + ' */'); return;
                case 'brk': out.push(I + 'break;' + post(s)); return;
                case 'cont': out.push(I + 'continue;' + post(s)); return;
                case 'raise': { die(); const v = s.val && s.val.k === 'lit' ? cStr(s.val.v) : '"error"'; out.push(I + 'die(' + v + ');' + post(s)); return; }
                case 'assign': {
                    const h = { v: IR.clone(s.val), o: s.to.k === 'index' ? IR.clone(s.to.o) : null, i: s.to.k === 'index' ? IR.clone(s.to.i) : null }, pre = [];
                    if (s.to.k === 'index') {
                        order([[h, 'v'], [h, 'o'], [h, 'i']], false, pre); lines(pre, d);
                        const t = ty(h.o);
                        if (t.t === 'list') { intIndex(h.i); out.push(I + vecFn(t, 'set') + '(' + ex(h.o).s + ', ' + ex(h.i).s + ', ' + exAs(h.v, t.a[0]).s + ');' + post(s)); return; }
                        if (t.t === 'dict') { out.push(I + mapFn(t, 'put') + '(' + ex(h.o).s + ', ' + exAs(h.i, t.a[0]).s + ', ' + exAs(h.v, t.a[1]).s + ');' + post(s)); return; }
                        error('assigning into ' + IR.tyStr(t)); return;
                    }
                    order([[h, 'v']], true, pre); lines(pre, d);
                    const v = s.to.v, t = env[v], x = exAs(h.v, t);
                    out.push(I + (plan.here.has(s) ? decl(cty(t), safe(v)) : safe(v)) + ' = ' + x.s + ';' + post(s)); return;
                }
                case 'aug': {
                    let to = IR.clone(s.to), val = IR.clone(s.val);
                    const pre = [];
                    if (to.k === 'index') {
                        // the container and the position are computed once, before the value
                        const t = ty(to.o);
                        const once = (k) => { const x = to[k]; if (x.k === 'name' || x.k === 'lit') return; const h = { x }, v = fresh('tmp'), vt = ty(x); order([[h, 'x']], true, pre); env[v] = vt; pre.push(decl(cty(vt), v) + ' = ' + ex(h.x).s + ';'); to[k] = name(v, vt); };
                        once('o'); once('i');
                        let effect = false; walk(val, (y) => { if (changes(y)) effect = true; });
                        let cur = to;
                        if (effect) { const v = fresh('tmp'), vt = ty(to); env[v] = vt; pre.push(decl(cty(vt), v) + ' = ' + ex(to).s + ';'); cur = name(v, vt); }
                        const h = { val }; order([[h, 'val']], true, pre); val = h.val; lines(pre, d);
                        const et = ty(to), next = { k: 'bin', op: s.op, l: cur, r: val };
                        if (et.t === 'list') { error('changing a list that is inside a collection with ' + s.op + '='); return; }
                        if (t.t === 'list' && !effect && et.t !== 'str') { intIndex(to.i); if (!same(ty(next), et)) error('a value of another type is added into ' + IR.tyStr(t)); out.push(I + '*' + vecFn(t, 'at') + '(' + ex(to.o).s + ', ' + ex(to.i).s + ') ' + s.op + '= ' + ex(val).s + ';' + post(s)); return; }
                        if (t.t === 'list') { out.push(I + vecFn(t, 'set') + '(' + ex(to.o).s + ', ' + ex(to.i).s + ', ' + exAs(next, et).s + ');' + post(s)); return; }
                        if (t.t === 'dict') { out.push(I + mapFn(t, 'put') + '(' + ex(to.o).s + ', ' + ex(to.i).s + ', ' + exAs(next, et).s + ');' + post(s)); return; }
                        error('changing part of ' + IR.tyStr(t)); return;
                    }
                    const t = ty(to), h = { val }; order([[h, 'val']], true, pre); val = h.val; lines(pre, d);
                    if (t.t === 'list' && s.op === '+') { out.push(I + vecFn(t, 'extend') + '(' + ex(to).s + ', ' + exAs(val, t).s + ');' + post(s)); return; }
                    if (t.t === 'str' && s.op === '+') { str('str_concat'); out.push(I + ex(to).s + ' = str_concat(' + ex(to).s + ', ' + exAs(val, t).s + ');' + post(s)); return; }
                    if (!/^(int|float)$/.test(t.t) || !/^(\+|-|\*|&|\||\^|<<|>>)$/.test(s.op)) { error(s.op + '= on ' + IR.tyStr(t)); return; }
                    const r = ty(val); if (!/^(int|float|bool)$/.test(r.t) || (t.t === 'int' && r.t === 'float')) error('a ' + IR.tyStr(r) + ' value is added to a whole number');
                    if (s.op === '+' || s.op === '-') { if (val.k === 'lit' && val.v === '1') { out.push(I + ex(to).s + s.op + s.op + ';' + post(s)); return; } }
                    out.push(I + ex(to).s + ' ' + s.op + '= ' + ex(val).s + ';' + post(s)); return;
                }
                case 'expr': {
                    if (s.e.k === 'lit') { if (s.c && s.c.a) out.push(I + '/* ' + cComment(s.c.a) + ' */'); return; }
                    const h = { e: IR.clone(s.e) }, pre = [];
                    order([[h, 'e']], true, pre); lines(pre, d);
                    out.push(I + ex(h.e).s + ';' + post(s)); return;
                }
                case 'ret': {
                    if (!s.val) { out.push(I + (inMain ? 'return 0;' : 'return;') + post(s)); return; }
                    const h = { v: IR.clone(s.val) }, pre = [];
                    order([[h, 'v']], true, pre); lines(pre, d);
                    if (inMain) { error('the entry function returns a value'); return; }
                    out.push(I + 'return ' + exAs(h.v, fn.ret).s + ';' + post(s)); return;
                }
                case 'if': {
                    const pre = [], c = conditionOf(s, pre); lines(pre, d);
                    out.push(I + 'if (' + c + ') {' + post(s)); block(s.then, d + 1); let cur = s;
                    while (cur.else && cur.else.length === 1 && cur.else[0].k === 'if' && !(cur.else[0].c && (cur.else[0].c.b || cur.else[0].c.sp))) {
                        const next = cur.else[0], more = [], cc = conditionOf(next, more);
                        if (more.length) break;
                        cur = next; out.push(I + '} else if (' + cc + ') {' + post(cur)); block(cur.then, d + 1);
                    }
                    if (cur.else && cur.else.length) { out.push(I + '} else {'); block(cur.else, d + 1); }
                    out.push(I + '}'); return;
                }
                case 'while': {
                    const pre = [], c = conditionOf(s, pre);
                    if (pre.length) { out.push(I + 'for (;;) {' + post(s)); lines(pre, d + 1); out.push(ind(d + 1) + 'if (!(' + c + '))', ind(d + 2) + 'break;'); }
                    else out.push(I + 'while (' + c + ') {' + post(s));
                    block(s.body, d + 1); out.push(I + '}'); return;
                }
                case 'forrange': {
                    let step = 1;
                    if (s.step) { if (s.step.k === 'lit') step = Number(s.step.v); else if (s.step.k === 'un' && s.step.op === '-' && s.step.e.k === 'lit') step = -Number(s.step.e.v); else { error('a range step that is not written as a number'); step = 1; } }
                    if (!step) error('a range step of zero');
                    const pre = [], h = { a: IR.clone(s.from), b: IR.clone(s.to) };
                    order([[h, 'a'], [h, 'b']], false, pre); lines(pre, d);
                    if (!/^(int|bool)$/.test(ty(h.a).t) || !/^(int|bool)$/.test(ty(h.b).t)) error('a range over something that is not a whole number');
                    let to = ex(h.b);
                    const v = safe(s.var), hidden = plan.outer.has(s.var) || plan.assigned.has(s.var), i = hidden ? fresh(v + '_at') : v;
                    let from = ex(h.a);
                    if (!plan.outer.has(s.var)) env[s.var] = T.int;
                    // Python computes the bounds once
                    if (!stable(h.b, s.body) || (hidden && sets(s.var, [{ k: 'expr', e: h.b }]))) {
                        if (!stable(h.a, s.body)) { const t = fresh('start'); out.push(I + 'long long ' + t + ' = ' + from.s + ';'); from = atom(t); }
                        const t = fresh('end'); out.push(I + 'long long ' + t + ' = ' + to.s + ';'); to = atom(t);
                    }
                    out.push(I + 'for (long long ' + i + ' = ' + from.s + '; ' + i + (step < 0 ? ' > ' : ' < ') + wrap(to, PREC.rel + 1) + '; ' + i + (step === 1 ? '++' : step === -1 ? '--' : step < 0 ? ' -= ' + -step : ' += ' + step) + ') {' + post(s));
                    if (hidden) out.push(ind(d + 1) + (plan.outer.has(s.var) ? '' : 'long long ') + v + ' = ' + i + ';');
                    block(s.body, d + 1); out.push(I + '}'); return;
                }
                case 'foreach': {
                    const pre = [], h = { it: IR.clone(s.iter) };
                    order([[h, 'it']], true, pre); lines(pre, d);
                    const t = ty(h.it), v = safe(s.var), i = fresh('i');
                    let src = ex(h.it);
                    // the loop keeps walking the collection it started with
                    if (h.it.k !== 'name' || sets(h.it.v, s.body)) { const c = fresh('seq'); out.push(I + decl(cty(t), c) + ' = ' + src.s + ';'); src = atom(c); }
                    const set = (value) => out.push(ind(d + 1) + (plan.outer.has(s.var) ? v : decl(cty(env[s.var]), v)) + ' = ' + value + ';');
                    const item = t.t === 'list' ? t.a[0] : t.t === 'str' ? T.str : t.a ? t.a[0] : T.unknown;
                    if (!plan.outer.has(s.var)) env[s.var] = item;
                    if (unknown(item) || !same(item, env[s.var])) error('the loop variable ' + s.var + ' also holds values of another type');
                    if (t.t === 'list') {
                        out.push(I + 'for (long long ' + i + ' = 0; ' + i + ' < ' + src.s + '->len; ' + i + '++) {' + post(s));
                        set(src.s + '->data[' + i + ']');
                    } else if (t.t === 'str') {
                        str('str_len'); str('str_at'); const n = fresh('n');
                        out.push(I + 'for (long long ' + i + ' = 0, ' + n + ' = str_len(' + src.s + '); ' + i + ' < ' + n + '; ' + i + '++) {' + post(s));
                        set('str_at(' + src.s + ', ' + i + ')');
                    } else if (t.t === 'dict' || t.t === 'set') {
                        if (t.t === 'set' && t.a[0].t !== 'str') error('Python walks a set of numbers in an order C cannot reproduce; walk sorted(...) instead');
                        let n = null; if (lenMutates(s.body)) { n = fresh('size'); die(); out.push(I + 'long long ' + n + ' = ' + src.s + '->size;'); }
                        out.push(I + 'for (size_t ' + i + ' = 0; ' + i + ' < ' + src.s + '->count; ' + i + '++) {' + post(s));
                        if (n) out.push(ind(d + 1) + 'if (' + src.s + '->size != ' + n + ')', ind(d + 2) + 'die("dictionary changed size during iteration");');
                        out.push(ind(d + 1) + 'if (!' + src.s + '->entries[' + i + '].used)', ind(d + 2) + 'continue;');
                        set(src.s + '->entries[' + i + '].key');
                    } else { error('walking a value of type ' + IR.tyStr(t)); return; }
                    block(s.body, d + 1); out.push(I + '}'); return;
                }
                case 'native': error('this has no translation: ' + s.src.split('\n')[0]); return;
            }
            error('unsupported statement ' + s.k);
        }

        // ---------- functions ----------
        function variables(f) {
            env = {};
            L.globals.forEach((g) => { env[g.to.v] = T[g.val.t]; });
            Object.assign(env, f.locals || {});
            f.params.forEach((p) => { env[p.name] = p.ty || T.unknown; });
            // what an empty set() holds, told by what is put into it
            IR.walkStmts(f.body, (s) => {
                if (s.k === 'foreach') { const t = ty(s.iter), item = t.t === 'str' ? T.str : t.a && t.a[0]; if (item && !unknown(item)) env[s.var] = item; }
                ['val', 'e', 'cond', 'to', 'iter'].forEach((k) => { if (s[k]) IR.walkExpr(s[k], (e) => {
                    if (e.k === 'call' && e.op === 'set.add' && e.args[0].k === 'name' && unknown(env[e.args[0].v]) && !unknown(ty(e.args[1]))) env[e.args[0].v] = IR.set(ty(e.args[1]));
                }); });
            });
        }
        const signature = (f) => 'static ' + decl(cty(f.ret && f.ret.t !== 'unknown' ? f.ret : T.void), safe(f.name)) + '(' + (f.params.length ? f.params.map((p) => decl(cty(p.ty), safe(p.name))).join(', ') : 'void') + ')';
        let calls = new Set(); Object.keys(funcs).forEach((f) => walk(funcs[f].body, (x) => { if (x.k === 'call' && x.fn) calls.add(x.fn); }));
        const entry = L.entry && funcs[L.entry];
        const mainFn = L.main || (entry && !calls.has(L.entry) ? entry : null);
        function func(f, asMain) {
            fn = f; inMain = asMain; uid = 0;
            used = new Set(); walk(f.body, (x) => { if (x.k === 'name') used.add(safe(x.v)); }); f.params.forEach((p) => used.add(safe(p.name)));
            variables(f);
            plan = declarations(f);
            if (f.doc) out.push('/* ' + cComment(f.doc) + ' */');
            const ret = f.ret && f.ret.t !== 'unknown' ? f.ret : T.void;
            if (!asMain && ret.t !== 'void' && !alwaysReturns(f.body)) error(f.name + ' can reach its end without returning a value');
            out.push(asMain ? 'int main(void)' : signature(f), '{');
            plan.top.forEach((v) => out.push('    ' + decl(cty(env[v]), safe(v)) + ' = ' + defaultOf(env[v]) + ';'));
            block(f.body, 1);
            if (asMain && !(f.body.length && f.body[f.body.length - 1].k === 'ret')) out.push('    return 0;');
            out.push('}');
        }

        // the text of runtime functions, for the reader that recognises them
        if (wanted) {
            wanted.forEach((w) => {
                if (w.vec) vecFn(w.vec, w.op);
                else if (w.map) mapFn(w.map, w.op);
                else if (w.str) { if (w.str !== 'str_hash') str(w.str); }
                else if (w.plain === 'die') die();
                else if (/^mem_/.test(w.plain)) mem();
                else { const [kind, t] = w.plain.split('_'); if (kind === 'cmp') cmpName(T[t]); else { const x = { k: 'lit', t, v: '0' }; opCall({ op: 'num.' + kind, args: [x, x] }); } }
            });
            return parts.join('\n\n');
        }

        L.globals.forEach((g) => {
            const t = g.val.t; env = {};
            if (t === 'none') error('None module constants are not supported');
            else out.push('static ' + (t === 'str' ? 'const char *const ' : 'const ' + cty(T[t]) + ' ') + safe(g.to.v) + ' = ' + ex(g.val).s + ';');
        });
        ir.body.forEach((s) => {
            if (s.k !== 'func' || s === mainFn) return;
            if (out.length) out.push('');
            ((s.c && s.c.b) || []).forEach((t) => out.push('/* ' + cComment(t) + ' */'));
            func(s, false);
        });
        if (mainFn) { if (out.length) out.push(''); ((mainFn.c && mainFn.c.b) || []).forEach((t) => out.push('/* ' + cComment(t) + ' */')); func(mainFn, true); }
        else if (entry) out.push('', 'int main(void)', '{', '    ' + safe(L.entry) + '();', '    return 0;', '}');

        const protos = Object.keys(funcs).filter((f) => funcs[f] !== mainFn).map((f) => { env = {}; return signature(funcs[f]) + ';'; });
        const head = [...includes].sort().map((h) => '#include <' + h + '>').join('\n');
        const code = [head].concat(types, parts, protos.length ? [protos.join('\n')] : [], [out.join('\n')]).filter(Boolean).join('\n\n') + '\n';
        return { code, diags };
    }

    return { emit: (ir) => write(IR.keepLoopVars(ir).ir), runtime: (wanted) => write({ ir: 'fa-core-ir', v: 1, body: [], imports: [] }, wanted) };
});
