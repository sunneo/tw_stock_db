// bash in and out of the core IR, written by hand for the part of bash that maps honestly.
//   parse(source) -> { ir, natives, syntax, diags }   what has no faithful meaning becomes a native statement (counted), never a guess
//   emit(preparedIr) -> { code, diags:[{level:'error', msg}] }   int, str, bool, and lists, dictionaries and sets of them (nested too);
//   what bash lacks is a handful of fa_ functions in the script. An error diag means the code must not be used
// In the generated code a function leaves its result in __ret (so it runs in the same shell and can read stdin and change lists), a list is the
// name of a global array (a reference, as in Python). Integers are bash's 64 bit ones: they wrap where Python's grow.
// A loop variable read after (or changed inside) its loop gets its value from a counter of the loop's own; if the loop did not run, reading it raises.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_core.js'));
    else root.SpeIrShell = factory(root.FaIr);
})(typeof self !== 'undefined' ? self : this, function (IR) {
    'use strict';

    // ====================================================================== IR -> bash
    const H = {
        fa_fail: 'fa_fail() { printf \'%s\\n\' "$1" >&2; exit 1; }',
        fa_int: 'fa_int() {\n    local __s=$1\n    __s=${__s#"${__s%%[![:space:]]*}"}\n    __s=${__s%"${__s##*[![:space:]]}"}\n    [[ $__s =~ ^([+-]?)([0-9]+)$ ]] || fa_fail "invalid literal for int(): $1"\n    __ret=$(( ${BASH_REMATCH[1]}10#${BASH_REMATCH[2]} ))\n}',
        fa_read_line: 'fa_read_line() {\n    __ret=\'\'\n    IFS= read -r __ret || [[ -n $__ret ]] || fa_fail "EOF when reading a line"\n    __ret=${__ret%$\'\\r\'}\n}',
        fa_list: '__lists=0\nfa_list() { __lists=$((__lists + 1)); __ret=__l$__lists; eval "$__ret=(\\"\\$@\\")"; }',
        fa_len: 'fa_len() { eval "__ret=\\${#$1[@]}"; }',
        fa_idx: 'fa_idx() { fa_len "$1"; (( $2 >= -__ret && $2 < __ret )) || fa_fail "list index out of range"; }',
        fa_get: 'fa_get() { fa_idx "$1" "$2"; local __r="$1[$2]"; __ret=${!__r}; }',
        fa_set: 'fa_set() { fa_idx "$1" "$2"; printf -v "$1[$2]" \'%s\' "$3"; }',
        fa_append: 'fa_append() { eval "$1+=(\\"\\$2\\")"; }',
        fa_pop: 'fa_pop() { fa_len "$1"; (( __ret > 0 )) || fa_fail "pop from empty list"; fa_get "$1" -1; unset "$1[-1]"; }',
        fa_filled: 'fa_filled() { local __k; fa_list; for (( __k = 0; __k < $2; __k++ )); do fa_append "$__ret" "$1"; done; }',
        fa_copy: 'fa_copy() { eval "fa_list \\"\\${$1[@]}\\""; }',
        fa_sum: 'fa_sum() { local __x __s=0; eval "for __x in \\"\\${$1[@]}\\"; do __s=\\$((__s + __x)); done"; __ret=$__s; }',
        fa_best: 'fa_best() { # list, 1 for max or -1 for min\n    local __x __b=\'\'\n    eval "for __x in \\"\\${$1[@]}\\"; do [[ -z \\$__b ]] || (( (__x - __b) * $2 > 0 )) && __b=\\$__x; done"\n    [[ -n $__b ]] || fa_fail "min() or max() of an empty list"\n    __ret=$__b\n}',
        fa_sort: 'fa_sort() { # list, int or str\n    local __i __j __n __a __b\n    fa_len "$1"; __n=$__ret\n    for (( __i = 1; __i < __n; __i++ )); do\n        for (( __j = __i; __j > 0; __j-- )); do\n            fa_get "$1" $((__j - 1)); __a=$__ret\n            fa_get "$1" "$__j"; __b=$__ret\n            if [[ $2 == int ]]; then (( __a > __b )) || break; else [[ $__a > $__b ]] || break; fi\n            fa_set "$1" $((__j - 1)) "$__b"\n            fa_set "$1" "$__j" "$__a"\n        done\n    done\n}',
        fa_reverse: 'fa_reverse() {\n    local __i __j __a\n    fa_len "$1"\n    for (( __i = 0, __j = __ret - 1; __i < __j; __i++, __j-- )); do\n        fa_get "$1" "$__i"; __a=$__ret\n        fa_get "$1" "$__j"; fa_set "$1" "$__i" "$__ret"\n        fa_set "$1" "$__j" "$__a"\n    done\n}',
        fa_contains: 'fa_contains() { local __x; eval "for __x in \\"\\${$1[@]}\\"; do [[ \\$__x == \\"\\$2\\" ]] && return 0; done"; return 1; }',
        fa_blanks: 'fa_blanks=(\' \' $\'\\t\' $\'\\n\' $\'\\v\' $\'\\f\' $\'\\r\' $\'\\x1c\' $\'\\x1d\' $\'\\x1e\' $\'\\x1f\' $\'\\xc2\\x85\' $\'\\xc2\\xa0\' $\'\\xe1\\x9a\\x80\' $\'\\xe2\\x80\\x80\' $\'\\xe2\\x80\\x81\' $\'\\xe2\\x80\\x82\' $\'\\xe2\\x80\\x83\' $\'\\xe2\\x80\\x84\' $\'\\xe2\\x80\\x85\' $\'\\xe2\\x80\\x86\' $\'\\xe2\\x80\\x87\' $\'\\xe2\\x80\\x88\' $\'\\xe2\\x80\\x89\' $\'\\xe2\\x80\\x8a\' $\'\\xe2\\x80\\xa8\' $\'\\xe2\\x80\\xa9\' $\'\\xe2\\x80\\xaf\' $\'\\xe2\\x81\\x9f\' $\'\\xe3\\x80\\x80\')',
        fa_split_ws: 'fa_split_ws() {\n    local __s=$1 __b\n    local -a __w=()\n    for __b in "${fa_blanks[@]}"; do __s=${__s//"$__b"/ }; done\n    IFS=$\' \\n\' read -r -d \'\' -a __w <<< "$__s" || true\n    fa_list "${__w[@]}"\n}',
        fa_split_ints: 'fa_split_ints() {\n    local __l __k __n\n    fa_split_ws "$1"; __l=$__ret\n    fa_len "$__l"; __n=$__ret\n    for (( __k = 0; __k < __n; __k++ )); do fa_get "$__l" "$__k"; fa_int "$__ret"; fa_set "$__l" "$__k" "$__ret"; done\n    __ret=$__l\n}',
        fa_strip: 'fa_strip() {\n    local __s=$1 __b __go=1\n    while (( __go )); do\n        __go=0\n        for __b in "${fa_blanks[@]}"; do\n            while [[ $__s == "$__b"* ]]; do __s=${__s#"$__b"}; __go=1; done\n            while [[ $__s == *"$__b" ]]; do __s=${__s%"$__b"}; __go=1; done\n        done\n    done\n    __ret=$__s\n}',
        fa_join: 'fa_join() { # separator, list\n    local __i __n __o=\'\'\n    fa_len "$2"; __n=$__ret\n    for (( __i = 0; __i < __n; __i++ )); do\n        (( __i )) && __o+=$1\n        fa_get "$2" "$__i"; __o+=$__ret\n    done\n    __ret=$__o\n}',
        fa_char: 'fa_char() { local __s=$1 __i=$2; (( __i >= -${#__s} && __i < ${#__s} )) || fa_fail "string index out of range"; __ret=${__s:__i:1}; }',
        fa_repeat: 'fa_repeat() { local __i __o=\'\'; for (( __i = 0; __i < $2; __i++ )); do __o+=$1; done; __ret=$__o; }',
        fa_floordiv: 'fa_floordiv() {\n    (( $2 != 0 )) || fa_fail "division by zero"\n    __ret=$(( $1 / $2 ))\n    if (( $1 % $2 != 0 && ($1 < 0) != ($2 < 0) )); then __ret=$((__ret - 1)); fi\n}',
        fa_mod: 'fa_mod() { (( $2 != 0 )) || fa_fail "modulo by zero"; __ret=$(( ($1 % $2 + $2) % $2 )); }',
        fa_pow: 'fa_pow() { (( $2 >= 0 )) || fa_fail "negative exponent"; __ret=$(( $1 ** $2 )); }',
        // bash has no dictionary that remembers its order: an associative array (the values, each key prefixed with k so that the empty
        // text is a key too) and beside it an ordinary array NAME_k of the keys in the order they came in. A dictionary is passed by name.
        fa_dict: '__dicts=0\nfa_dict() { # key value ...\n    __dicts=$((__dicts + 1)); __ret=__d$__dicts\n    declare -gA "$__ret"; declare -ga "${__ret}_k=()"\n    while (( $# )); do fa_dset "$__ret" "$1" "$2"; shift 2; done\n}',
        fa_dset: 'fa_dset() {\n    local -n __d=$1 __o=$1_k\n    [[ ${__d["k$2"]+x} ]] || __o+=("$2")\n    __d["k$2"]=$3\n}',
        fa_dget: 'fa_dget() {\n    local -n __d=$1\n    [[ ${__d["k$2"]+x} ]] || fa_fail "KeyError: $2"\n    __ret=${__d["k$2"]}\n}',
        fa_dget_or: 'fa_dget_or() {\n    local -n __d=$1\n    if [[ ${__d["k$2"]+x} ]]; then __ret=${__d["k$2"]}; else __ret=$3; fi\n}',
        fa_dhas: 'fa_dhas() { local -n __d=$1; [[ ${__d["k$2"]+x} ]]; }',
        fa_ddel: 'fa_ddel() {\n    local -n __d=$1 __o=$1_k\n    [[ ${__d["k$2"]+x} ]] || fa_fail "KeyError: $2"\n    unset \'__d["k$2"]\'\n    local __x\n    local -a __n=()\n    for __x in "${__o[@]}"; do [[ $__x == "$2" ]] || __n+=("$__x"); done\n    __o=("${__n[@]}")\n}',
        fa_keys: 'fa_keys() { local -n __o=$1_k; fa_list "${__o[@]}"; }',
        // text and list operations bash has no word for
        fa_substr: 'fa_substr() { # text, from, to (negative counts from the end)\n    local __s=$1 __i=$2 __j=$3 __n=${#1}\n    (( __i >= 0 )) || __i=$(( __i + __n > 0 ? __i + __n : 0 ))\n    (( __j >= 0 )) || __j=$(( __j + __n > 0 ? __j + __n : 0 ))\n    (( __i <= __n )) || __i=$__n\n    (( __j <= __n )) || __j=$__n\n    __ret=\'\'\n    if (( __i < __j )); then __ret=${__s:__i:__j-__i}; fi\n}',
        fa_split: 'fa_split() { # text, separator\n    local __s=$1\n    local -a __w=()\n    [[ -n $2 ]] || fa_fail "empty separator"\n    while [[ $__s == *"$2"* ]]; do __w+=("${__s%%"$2"*}"); __s=${__s#*"$2"}; done\n    __w+=("$__s")\n    fa_list "${__w[@]}"\n}',
        fa_find: 'fa_find() {\n    local __h\n    if [[ $1 == *"$2"* ]]; then __h=${1%%"$2"*}; __ret=${#__h}; else __ret=-1; fi\n}',
        fa_replace: 'fa_replace() {\n    [[ -n $2 ]] || fa_fail "replacing the empty text is not supported"\n    __ret=${1//"$2"/"$3"}\n}',
        fa_ord: 'fa_ord() { (( ${#1} == 1 )) || fa_fail "ord() expects a character"; printf -v __ret \'%d\' "\'$1"; }',
        fa_chr: 'fa_chr() {\n    local __h\n    (( $1 > 0 && $1 <= 0x10ffff )) || fa_fail "chr() arg not in range"\n    printf -v __h \'%08x\' "$1"\n    printf -v __ret \'%b\' "\\\\U$__h"\n}',
        fa_slice: 'fa_slice() { # list, from, to\n    local __i=$2 __j=$3 __n\n    fa_len "$1"; __n=$__ret\n    (( __i >= 0 )) || __i=$(( __i + __n > 0 ? __i + __n : 0 ))\n    (( __j >= 0 )) || __j=$(( __j + __n > 0 ? __j + __n : 0 ))\n    (( __i <= __n )) || __i=$__n\n    (( __j >= __i )) || __j=$__i\n    eval "fa_list \\"\\${$1[@]:__i:__j-__i}\\""\n}',
        fa_insert: 'fa_insert() { # list, place, value\n    local __i=$2 __n\n    fa_len "$1"; __n=$__ret\n    (( __i >= 0 )) || __i=$(( __i + __n > 0 ? __i + __n : 0 ))\n    (( __i <= __n )) || __i=$__n\n    eval "$1=(\\"\\${$1[@]:0:__i}\\" \\"\\$3\\" \\"\\${$1[@]:__i}\\")"\n}',
        fa_str_index: 'fa_str_index() {\n    fa_find "$1" "$2"\n    (( __ret >= 0 )) || fa_fail "substring not found"\n}',
        fa_index: 'fa_index() {\n    local __i __n\n    fa_len "$1"; __n=$__ret\n    for (( __i = 0; __i < __n; __i++ )); do\n        fa_get "$1" "$__i"\n        if [[ $__ret == "$2" ]]; then __ret=$__i; return 0; fi\n    done\n    fa_fail "value is not in list"\n}'
    };
    const DEPS = { fa_str_index: ['fa_fail', 'fa_find'], fa_int: ['fa_fail'], fa_read_line: ['fa_fail'], fa_idx: ['fa_fail', 'fa_len'], fa_get: ['fa_idx'], fa_set: ['fa_idx'], fa_pop: ['fa_fail', 'fa_len', 'fa_get'], fa_filled: ['fa_list', 'fa_append'], fa_copy: ['fa_list'], fa_best: ['fa_fail'], fa_sort: ['fa_len', 'fa_get', 'fa_set'], fa_reverse: ['fa_len', 'fa_get', 'fa_set'], fa_split_ws: ['fa_blanks', 'fa_list'], fa_strip: ['fa_blanks'], fa_split_ints: ['fa_split_ws', 'fa_len', 'fa_get', 'fa_set', 'fa_int'], fa_join: ['fa_len', 'fa_get'], fa_char: ['fa_fail'], fa_floordiv: ['fa_fail'], fa_mod: ['fa_fail'], fa_pow: ['fa_fail'], fa_dict: ['fa_dset'], fa_dget: ['fa_fail'], fa_ddel: ['fa_fail'], fa_keys: ['fa_list'], fa_split: ['fa_fail', 'fa_list'], fa_replace: ['fa_fail'], fa_ord: ['fa_fail'], fa_chr: ['fa_fail'], fa_slice: ['fa_len', 'fa_list'], fa_insert: ['fa_len'], fa_index: ['fa_fail', 'fa_len', 'fa_get'] };
    const BUILTINS = new Set('alias bg bind break builtin caller case cd command compgen complete continue declare dirs disown do done echo elif else enable esac eval exec exit export false fc fg fi for function getopts hash help history if in jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return select set shift shopt source suspend test then time times trap true type typeset ulimit umask unalias unset until wait while'.split(' '));
    const q = (s) => s.replace(/[\\"$`]/g, '\\$&');

    function emit(prepared) {
        const diags = [], used = new Set(); let out = [];
        const err = (msg, n) => diags.push({ level: 'error', msg: msg + (n && n.pos ? ' (line ' + n.pos[0] + ')' : ''), pos: n && n.pos });
        const ir = IR.keepLoopVars(prepared).ir, fns = {}; IR.funcs(ir).forEach((f) => { fns[f.name] = f; });
        const need = (h) => { if (used.has(h)) return; (DEPS[h] || []).forEach(need); used.add(h); };

        // what bash cannot hold
        const badType = (t) => t && (t.t === 'float' ? 'floating point numbers' : t.t === 'tuple' ? 'a tuple' : (t.a || []).map(badType).find((x) => x) || null);
        const typeCheck = (t, n) => { const b = badType(t); if (b && !diags.some((d) => d.msg.indexOf('cannot hold ' + b) >= 0)) err('bash cannot hold ' + b + ' faithfully', n); };
        IR.funcs(ir).forEach((f) => { typeCheck(f.ret, f); f.params.forEach((p) => typeCheck(p.ty, f)); Object.keys(f.locals || {}).forEach((k) => typeCheck(f.locals[k], f)); });
        IR.eachExpr(ir.body, (e) => typeCheck(e.ty, e));

        // names
        const namesIn = (body) => { const s = new Set(); IR.walkStmts(body, (x) => { if (x.k === 'assign' && x.to.k === 'name') s.add(x.to.v); if (x.k === 'forrange' || x.k === 'foreach') s.add(x.var); if (x.k === 'declare') s.add(x.name); }); return s; };
        const topNames = namesIn(ir.body.filter((x) => x.k !== 'func'));
        const shadowed = new Set(); IR.funcs(ir).forEach((f) => { namesIn(f.body).forEach((n) => { if (topNames.has(n)) shadowed.add(n); }); f.params.forEach((p) => { if (topNames.has(p.name)) shadowed.add(p.name); }); });
        const plain = (n) => (/^__|^[A-Z_0-9]+$/.test(n) || !/^[A-Za-z_]\w*$/.test(n) ? 'v_' + n.replace(/\W/g, '_') : n);
        const fname = (n) => (BUILTINS.has(n) || /^(fa_|__)/.test(n) ? 'fn_' + n : n);
        let scope = null; // { f, locals:Set, temps }
        const v = (n) => {
            const p = plain(n);
            if (scope.f && scope.locals.has(n)) return p;
            if (scope.f && !topNames.has(n)) err('unknown variable ' + n);
            return shadowed.has(n) ? 'G__' + p : p;
        };
        const temp = () => { const t = '__t' + (++scope.temps); return t; };

        const T = (e) => (e.ty && e.ty.t) || 'unknown';
        const isNum = (t) => t === 'int' || t === 'bool';
        const isRef = (t) => t === 'list' || t === 'dict' || t === 'set';
        const isMap = (t) => t === 'dict' || t === 'set';
        const callRet = (pre, cmd) => { pre.push(cmd); const t = temp(); pre.push(t + '=$__ret'); return t; };
        const helper = (pre, h, args) => { need(h); return callRet(pre, h + (args.length ? ' ' + args.join(' ') : '')); };

        // int and bool values as arithmetic text
        function num(e, pre) {
            switch (e.k) {
                case 'lit':
                    if (e.t === 'bool') return e.v === 'true' ? '1' : '0';
                    if (e.t !== 'int' || !/^(0x[0-9a-f]+|[1-9]\d*|0)$/i.test(e.v) || (!/^0x/i.test(e.v) && BigInt(e.v) > 9223372036854775807n)) err('literal ' + e.v + ' is not a 64 bit integer', e);
                    return e.v;
                case 'name': return v(e.v);
                case 'bin': {
                    if (['+', '-', '*', '&', '|', '^', '<<', '>>'].indexOf(e.op) < 0) { err('operator ' + e.op + ' has no faithful bash form here', e); return '0'; }
                    if (!isNum(T(e.l)) || !isNum(T(e.r))) { err('arithmetic on ' + T(e.l) + ' and ' + T(e.r), e); return '0'; }
                    const a = num(e.l, pre), b = num(e.r, pre); return paren(a) + ' ' + e.op + ' ' + paren(b);
                }
                case 'un': { const a = num(e.e, pre); return e.op + (/^[\w]+$/.test(a) ? a : '(' + a + ')'); }
                case 'not': return '!(' + num(e.e, pre) + ')';
                case 'cmp':
                    if (isNum(T(e.l)) && isNum(T(e.r)) && ['==', '!=', '<', '<=', '>', '>='].indexOf(e.op) >= 0) { const a = num(e.l, pre), b = num(e.r, pre); return '(' + paren(a) + ' ' + e.op + ' ' + paren(b) + ')'; }
                    return boolTemp(e, pre);
                case 'logic':
                    if (T(e) !== 'bool') { err('and/or used as a value', e); return '0'; }
                    return boolTemp(e, pre);
                case 'cond': {
                    const t = temp(), c = cond(e.c, pre), pa = [], pb = [], a = num(e.a, pa), b = num(e.b, pb);
                    pre.push('if ' + c + '; then', ...indent(pa), '    ' + t + '=$((' + a + '))', 'else', ...indent(pb), '    ' + t + '=$((' + b + '))', 'fi'); return t;
                }
                case 'index': case 'call': return value(e, pre).n;
            }
            err('no bash form for this expression', e); return '0';
        }
        const paren = (s) => (/^[\w]+$/.test(s) || /^\([^()]*\)$/.test(s) ? s : '(' + s + ')');
        const indent = (lines) => lines.map((l) => '    ' + l);
        const numWord = (s) => (/^\d+$/.test(s) ? s : /^[A-Za-z_]\w*$/.test(s) ? '"$' + s + '"' : '"$((' + s + '))"');
        const boolTemp = (e, pre) => { const c = cond(e, pre), t = temp(); pre.push('if ' + c + '; then ' + t + '=1; else ' + t + '=0; fi'); return t; };
        // str values as the inside of a double quoted string; lists as the inside holding the array's name
        function str(e, pre) {
            if (e.k === 'lit' && e.t === 'str') { if (e.v.indexOf('\0') >= 0) err('a NUL character', e); return q(e.v); }
            if (e.k === 'name') return '${' + v(e.v) + '}';
            if (e.k === 'dict') { const words = [].concat(...e.items.map((p) => [word(p[0], pre), word(p[1], pre)])); need('fa_dict'); return '${' + callRet(pre, ['fa_dict'].concat(words).join(' ')) + '}'; }
            if (e.k === 'list') { const words = e.items.map((x) => word(x, pre)); need('fa_list'); return '${' + callRet(pre, ['fa_list'].concat(words).join(' ')) + '}'; }
            if (e.k === 'cond') {
                const t = temp(), c = cond(e.c, pre), pa = [], pb = [], a = str(e.a, pa), b = str(e.b, pb);
                pre.push('if ' + c + '; then', ...indent(pa), '    ' + t + '="' + a + '"', 'else', ...indent(pb), '    ' + t + '="' + b + '"', 'fi'); return '${' + t + '}';
            }
            if (e.k === 'index' || e.k === 'call') return value(e, pre).s;
            err('no bash form for this ' + T(e) + ' expression', e); return '';
        }
        function word(e, pre) {
            const t = T(e);
            if (isNum(t)) return numWord(num(e, pre));
            if (t === 'str' || isRef(t)) return '"' + str(e, pre) + '"';
            err('a value of unknown or unsupported type', e); return '""';
        }
        // a list of lists holds names: nothing that compares elements may run on it
        const byName = (e) => { const l = e.op === 'coll.contains' || /^list\.(index_of|sort|sorted|min|max|sum)$/.test(e.op || '') ? e.args[0] : null; return !!(l && l.ty && l.ty.t === 'list' && l.ty.a[0].t !== 'int' && l.ty.a[0].t !== 'str' && l.ty.a[0].t !== 'bool'); };
        // index and call: { n: arithmetic } or { s: string inside }
        function value(e, pre) {
            const t = T(e);
            const res = (name) => (isNum(t) ? { n: name, s: '${' + name + '}' } : { s: '${' + name + '}', n: '0' });
            const h = (name, args) => res(helper(pre, name, args));
            const W = (x) => word(x, pre);
            const bad = (msg) => { err(msg, e); return { n: '0', s: '' }; };
            if (e.k === 'index') {
                const o = T(e.o); if (o === 'dict') return h('fa_dget', [W(e.o), W(e.i)]); if (o !== 'list' && o !== 'str') return bad('indexing a ' + o);
                return h(o === 'list' ? 'fa_get' : 'fa_char', [W(e.o), W(e.i)]);
            }
            if (e.fn === 'set' && !fns.set && !(e.args || []).length) return h('fa_dict', []);
            if (e.fn) {
                const f = fns[e.fn]; if (!f) return bad('unknown function ' + e.fn);
                if (f.params.length !== e.args.length) return bad('argument count of ' + e.fn);
                if (!f.ret || f.ret.t === 'void') return bad('the value of a function that returns nothing');
                const args = e.args.map(W); return res(callRet(pre, [fname(e.fn)].concat(args).join(' ')));
            }
            const a = e.args || [], A = (i) => T(a[i]);
            // sum, min, max and sorted of a set work on the array of its elements
            if (a[0] && A(0) === 'set' && /^list\.(sum|min|max|sorted)$/.test(e.op)) {
                const keys = '"' + str(a[0], pre) + '_k"', el = a[0].ty.a[0].t;
                if (e.op === 'list.sorted') { const l = helper(pre, 'fa_copy', [keys]); need('fa_sort'); pre.push('fa_sort "$' + l + '" ' + (el === 'str' ? 'str' : 'int')); return res(l); }
                if (el !== 'int') return bad(e.op + ' needs integers');
                return e.op === 'list.sum' ? h('fa_sum', [keys]) : h('fa_best', [keys, e.op === 'list.max' ? '1' : '-1']);
            }
            if (byName(e)) return bad(e.op + ' on a list of lists would compare the names of the lists, not what they hold');
            switch (e.op) {
                case 'io.read_line': return h('fa_read_line', []);
                case 'conv.int': if (A(0) === 'str') return h('fa_int', [W(a[0])]); if (isNum(A(0))) return { n: num(a[0], pre) }; return bad('int() of ' + A(0));
                case 'conv.str':
                    if (A(0) === 'str') return { s: str(a[0], pre) }; if (A(0) === 'int') return { s: '$((' + num(a[0], pre) + '))' };
                    if (A(0) === 'bool') { const c = cond(a[0], pre), x = temp(); pre.push('if ' + c + '; then ' + x + '=True; else ' + x + '=False; fi'); return { s: '${' + x + '}' }; }
                    return bad('str() of ' + A(0));
                case 'num.abs': case 'num.min': case 'num.max': {
                    if (!a.every((x) => T(x) === 'int')) return bad(e.op + ' needs integers');
                    const x = paren(num(a[0], pre)); if (e.op === 'num.abs') return { n: '(' + x + ' < 0 ? -' + x + ' : ' + x + ')' };
                    const y = paren(num(a[1], pre)); return { n: '(' + x + (e.op === 'num.min' ? ' < ' : ' > ') + y + ' ? ' + x + ' : ' + y + ')' };
                }
                case 'int.floordiv': return h('fa_floordiv', [W(a[0]), W(a[1])]);
                case 'int.mod': return h('fa_mod', [W(a[0]), W(a[1])]);
                case 'int.pow': return h('fa_pow', [W(a[0]), W(a[1])]);
                case 'coll.len':
                    if (A(0) === 'list') return h('fa_len', [W(a[0])]);
                    if (isMap(A(0))) return h('fa_len', ['"' + str(a[0], pre) + '_k"']);
                    if (A(0) === 'str') { let s = str(a[0], pre); let m = /^\$\{(\w+)\}$/.exec(s); if (!m) { const x = temp(); pre.push(x + '="' + s + '"'); m = [0, x]; } const n = temp(); pre.push(n + '=${#' + m[1] + '}'); return res(n); }
                    return bad('len() of ' + A(0));
                case 'list.get': return h('fa_get', [W(a[0]), W(a[1])]);
                case 'str.char_at': return h('fa_char', [W(a[0]), W(a[1])]);
                case 'list.pop': return h('fa_pop', [W(a[0])]);
                case 'list.filled': return h('fa_filled', [W(a[0]), W(a[1])]);
                case 'list.copy': return h('fa_copy', [W(a[0])]);
                case 'list.sum': return h('fa_sum', [W(a[0])]);
                case 'list.min': case 'list.max': if (!a[0].ty || a[0].ty.a[0].t !== 'int') return bad(e.op + ' needs integers'); return h('fa_best', [W(a[0]), e.op === 'list.max' ? '1' : '-1']);
                case 'list.sorted': { const l = helper(pre, 'fa_copy', [W(a[0])]); need('fa_sort'); pre.push('fa_sort "$' + l + '" ' + (a[0].ty.a[0].t === 'str' ? 'str' : 'int')); return res(l); }
                case 'str.slice': return h('fa_substr', [W(a[0]), W(a[1]), W(a[2])]);
                case 'str.split_sep': return h('fa_split', [W(a[0]), W(a[1])]);
                case 'str.find': return h('fa_find', [W(a[0]), W(a[1])]);
                case 'str.replace': return h('fa_replace', [W(a[0]), W(a[1]), W(a[2])]);
                case 'str.char_code': return h('fa_ord', [W(a[0])]);
                case 'str.from_code': return h('fa_chr', [W(a[0])]);
                case 'str.is_digit': return { n: boolTemp(e, pre) };
                case 'list.slice': return h('fa_slice', [W(a[0]), W(a[1]), W(a[2])]);
                case 'list.index_of': if (A(0) === 'str') return h('fa_str_index', [W(a[0]), W(a[1])]); return h('fa_index', [W(a[0]), W(a[1])]);
                case 'dict.get': return h('fa_dget', [W(a[0]), W(a[1])]);
                case 'dict.get_default': return h('fa_dget_or', [W(a[0]), W(a[1]), W(a[2])]);
                case 'dict.keys': return h('fa_keys', [W(a[0])]);
                case 'dict.sorted_keys': { const l = helper(pre, 'fa_keys', [W(a[0])]); need('fa_sort'); pre.push('fa_sort "$' + l + '" ' + (a[0].ty.a[0].t === 'str' ? 'str' : 'int')); return res(l); }
                case 'dict.new': return h('fa_dict', []);
                case 'str.concat': return { s: str(a[0], pre) + str(a[1], pre) };
                case 'str.strip': return h('fa_strip', [W(a[0])]);
                case 'str.upper': case 'str.lower': { const x = temp(), s = str(a[0], pre); pre.push(x + '="' + s + '"'); return { s: '${' + x + (e.op === 'str.upper' ? '^^' : ',,') + '}' }; }
                case 'str.split_ws': return h('fa_split_ws', [W(a[0])]);
                case 'str.split_ints': return h('fa_split_ints', [W(a[0])]);
                case 'str.join': case 'str.join_num': return h('fa_join', [W(a[0]), W(a[1])]);
                case 'str.repeat': return h('fa_repeat', [W(a[0]), W(a[1])]);
                case 'coll.contains': case 'str.startswith': case 'str.endswith': return { n: boolTemp(e, pre) };
            }
            return bad(e.op + ' has no bash form');
        }
        // a command whose status is the truth of e
        function cond(e, pre) {
            const group = (c) => (/ (&&|\|\|) /.test(c) ? '{ ' + c + '; }' : c);
            if (e.k === 'lit' && e.t === 'bool') return e.v === 'true' ? 'true' : 'false';
            if (e.k === 'not') { const c = group(cond(e.e, pre)); return /^! /.test(c) ? c.slice(2) : '! ' + c; }
            if (e.k === 'logic') {
                const l = cond(e.l, pre), more = [], r = cond(e.r, more);
                if (!more.length) return group(l) + (e.op === 'and' ? ' && ' : ' || ') + group(r);
                // the right side has work that must only happen when it is reached
                const t = temp();
                if (e.op === 'and') pre.push(t + '=0', 'if ' + l + '; then', ...indent(more), '    if ' + r + '; then ' + t + '=1; fi', 'fi');
                else pre.push(t + '=1', 'if ! ' + group(l) + '; then', ...indent(more), '    if ! ' + group(r) + '; then ' + t + '=0; fi', 'fi');
                return '(( ' + t + ' ))';
            }
            if (e.k === 'cmp') {
                const a = T(e.l), b = T(e.r);
                if (isNum(a) && isNum(b)) { const x = num(e.l, pre), y = num(e.r, pre); return '(( ' + x + ' ' + e.op + ' ' + y + ' ))'; }
                if (a === 'str' && b === 'str') {
                    const x = '"' + str(e.l, pre) + '"', y = '"' + str(e.r, pre) + '"';
                    if (e.op === '==' || e.op === '!=' || e.op === '<' || e.op === '>') return '[[ ' + x + ' ' + e.op + ' ' + y + ' ]]';
                    if (e.op === '<=' || e.op === '>=') return '! [[ ' + x + ' ' + (e.op === '<=' ? '>' : '<') + ' ' + y + ' ]]';
                }
                err('comparing ' + a + ' and ' + b + ' with ' + e.op, e); return 'false';
            }
            if (e.k === 'call' && e.op === 'coll.contains') {
                const c = T(e.args[0]);
                if (c === 'str') { const s = word(e.args[0], pre), x = word(e.args[1], pre); return '[[ ' + s + ' == *' + x + '* ]]'; }
                if (isMap(c)) { need('fa_dhas'); const d = word(e.args[0], pre), x = word(e.args[1], pre); return 'fa_dhas ' + d + ' ' + x; }
                if (c === 'list' && byName(e)) { err('"in" on a list of lists would compare the names of the lists, not what they hold', e); return 'false'; }
                if (c === 'list') { need('fa_contains'); const l = word(e.args[0], pre), x = word(e.args[1], pre); return 'fa_contains ' + l + ' ' + x; }
            }
            if (e.k === 'call' && (e.op === 'str.startswith' || e.op === 'str.endswith')) { const s = word(e.args[0], pre), x = word(e.args[1], pre); return '[[ ' + s + ' == ' + (e.op === 'str.startswith' ? x + '*' : '*' + x) + ' ]]'; }
            if (e.k === 'call' && e.op === 'str.is_digit') { const s = word(e.args[0], pre); return '[[ ' + s + ' =~ ^[0-9]+$ ]]'; }
            if (!isNum(T(e))) { err('the truth of a ' + T(e), e); return 'false'; }
            return '(( ' + num(e, pre) + ' ))';
        }

        const ind = (d) => '    '.repeat(d);
        const push = (d, lines) => lines.forEach((l) => out.push(ind(d) + l));
        function block(body, d) { const n = out.length; (body || []).forEach((s) => stmt(s, d)); if (!out.slice(n).some((l) => !/^\s*(#.*)?$/.test(l))) out.push(ind(d) + ':'); }
        function assignTo(name, e, pre) {
            const t = T(e);
            if (isNum(t)) { const n = num(e, pre); return name + '=' + (/^\d+$/.test(n) ? n : /^[A-Za-z_]\w*$/.test(n) ? '$' + n : '$((' + n + '))'); }
            return name + '=' + word(e, pre);
        }
        function stmt(s, d) {
            if (s.c && s.c.sp) out.push('');
            ((s.c && s.c.b) || []).forEach((t) => push(d, t.split('\n').map((l) => '# ' + l)));
            const pre = [], post = s.c && s.c.a ? ' # ' + s.c.a.replace(/\n/g, ' ') : '';
            const line = (l) => { push(d, pre); out.push(ind(d) + l + post); };
            switch (s.k) {
                case 'comment': push(d, s.s.split('\n').map((l) => '# ' + l)); return;
                case 'pass': case 'import': if (post) out.push(ind(d) + post.trim()); return;
                case 'declare': {
                    const t = s.ty && s.ty.t;
                    if (isRef(t)) { const make = t === 'list' ? 'fa_list' : 'fa_dict'; need(make); line(make + '; ' + v(s.name) + '=$__ret'); } else line(v(s.name) + '=' + (isNum(t) ? '0' : "''"));
                    return;
                }
                case 'assign': {
                    if (s.to.k === 'index') {
                        const set = T(s.to.o) === 'list' ? 'fa_set' : T(s.to.o) === 'dict' ? 'fa_dset' : null;
                        if (!set) { err('item assignment on a ' + T(s.to.o), s); return; }
                        const val = word(s.val, pre), o = word(s.to.o, pre), i = word(s.to.i, pre); need(set); line(set + ' ' + o + ' ' + i + ' ' + val); return;
                    }
                    line(assignTo(v(s.to.v), s.val, pre)); return;
                }
                case 'aug': {
                    const bin = (l) => ({ k: 'bin', op: s.op, l, r: s.val, ty: l.ty, pos: s.pos });
                    if (s.to.k === 'index') {
                        const map = T(s.to.o) === 'dict';
                        if (T(s.to.o) !== 'list' && !map) { err('item assignment on a ' + T(s.to.o), s); return; }
                        if (T(s.to) !== 'int') { err('augmented assignment on a ' + T(s.to), s); return; }
                        const o = word(s.to.o, pre), i = word(s.to.i, pre), ti = temp(); pre.push(ti + '=' + i); need(map ? 'fa_dset' : 'fa_set');
                        const old = helper(pre, map ? 'fa_dget' : 'fa_get', [o, '"$' + ti + '"']);
                        const n = num(bin({ k: 'lit', t: 'int', v: '0', ty: IR.T.int }), pre).replace(/^0\b/, old);
                        line((map ? 'fa_dset ' : 'fa_set ') + o + ' "$' + ti + '" "$((' + n + '))"'); return;
                    }
                    if (T(s.to) !== 'int') { err('augmented assignment on a ' + T(s.to), s); return; }
                    line(assignTo(v(s.to.v), bin(s.to), pre)); return;
                }
                case 'expr': {
                    const e = s.e;
                    if (e.k === 'call' && e.op === 'io.write') { line('printf \'%s\' ' + word(e.args[0], pre)); return; }
                    if (e.k === 'call' && (e.op === 'set.remove' || e.op === 'set.discard')) {
                        const d = word(e.args[0], pre), x = word(e.args[1], pre); need('fa_ddel');
                        if (e.op === 'set.remove') line('fa_ddel ' + d + ' ' + x);
                        else { need('fa_dhas'); line('if fa_dhas ' + d + ' ' + x + '; then fa_ddel ' + d + ' ' + x + '; fi'); }
                        return;
                    }
                    if (e.k === 'call' && e.op === 'io.print_line') {
                        const a = e.args[0], t = T(a);
                        if (t === 'str' || t === 'int') { const w = word(a, pre); line('printf \'%s\\n\' ' + w); }
                        else if (t === 'bool') { const c = cond(a, pre); line('if ' + c + '; then echo True; else echo False; fi'); }
                        else err('printing a ' + t, s);
                        return;
                    }
                    if (e.k === 'call' && e.fn) {
                        const f = fns[e.fn]; if (!f || f.params.length !== e.args.length) { err('call of ' + e.fn, s); return; }
                        const args = e.args.map((a) => word(a, pre)); line([fname(e.fn)].concat(args).join(' ')); return;
                    }
                    if (e.k === 'call' && (e.op === 'dict.put' || e.op === 'set.add' || e.op === 'dict.delete' || e.op === 'list.insert')) {
                        const h = { 'dict.put': 'fa_dset', 'set.add': 'fa_dset', 'dict.delete': 'fa_ddel', 'list.insert': 'fa_insert' }[e.op];
                        const args = e.args.map((a) => word(a, pre)); if (e.op === 'set.add') args.push('1'); need(h); line(h + ' ' + args.join(' ')); return;
                    }
                    const simple = { 'list.append': 'fa_append', 'list.sort': 'fa_sort', 'list.reverse': 'fa_reverse', 'list.pop': 'fa_pop' }[e.op];
                    if (simple) {
                        if (byName(e)) { err(e.op + ' on a list of lists would compare the names of the lists, not what they hold', s); return; }
                        const args = e.args.map((a) => word(a, pre)); need(simple);
                        if (e.op === 'list.sort') args.push(e.args[0].ty.a[0].t === 'str' ? 'str' : 'int');
                        line(simple + ' ' + args.join(' ')); return;
                    }
                    if (e.k === 'lit') return;
                    word(e, pre); push(d, pre); return;
                }
                case 'ret':
                    if (!scope.f) { err('return outside a function', s); return; }
                    if (s.val && !(s.val.k === 'lit' && s.val.t === 'none')) line(assignTo('__ret', s.val, pre) + '; return 0'); else line('return 0');
                    return;
                case 'brk': line('break'); return;
                case 'cont': line('continue'); return;
                case 'raise': { const m = s.val ? word(s.val, pre) : "'error'"; line('printf \'%s\\n\' ' + m + ' >&2; exit 1'); return; }
                case 'if': {
                    let cur = s, depth = d, opened = 1, head = 'if ';
                    for (;;) {
                        const p = [], c = cond(cur.cond, p);
                        if (head === 'elif ' && p.length) { out.push(ind(depth) + 'else'); depth++; opened++; head = 'if '; }
                        push(depth, p); out.push(ind(depth) + head + c + '; then' + (cur === s ? post : '')); block(cur.then, depth + 1);
                        if (cur.else && cur.else.length === 1 && cur.else[0].k === 'if' && !(cur.else[0].c && (cur.else[0].c.b || cur.else[0].c.sp))) { cur = cur.else[0]; head = 'elif '; continue; }
                        break;
                    }
                    if (cur.else && cur.else.length) { out.push(ind(depth) + 'else'); block(cur.else, depth + 1); }
                    while (opened--) out.push(ind(depth--) + 'fi');
                    return;
                }
                case 'while': {
                    const p = [], c = cond(s.cond, p);
                    if (!p.length) out.push(ind(d) + 'while ' + c + '; do' + post);
                    else { out.push(ind(d) + 'while :; do' + post); push(d + 1, p); out.push(ind(d + 1) + c + ' || break'); }
                    block(s.body, d + 1); out.push(ind(d) + 'done'); return;
                }
                case 'forrange': {
                    const step = !s.step ? 1 : s.step.k === 'lit' ? +s.step.v : s.step.k === 'un' && s.step.op === '-' && s.step.e.k === 'lit' ? -s.step.e.v : 0;
                    if (!step) { err('a step that is not a constant', s); return; }
                    const from = num(s.from, pre); let to = num(s.to, pre); if (!/^\d+$/.test(to)) { const t = temp(); pre.push(t + '=$((' + to + '))'); to = t; }
                    const i = temp();
                    line('for (( ' + i + ' = ' + from + '; ' + i + (step < 0 ? ' > ' : ' < ') + to + '; ' + i + ' += ' + step + ' )); do');
                    out.push(ind(d + 1) + v(s.var) + '=$' + i); block(s.body, d + 1); out.push(ind(d) + 'done'); return;
                }
                case 'foreach': {
                    const t = T(s.iter); if (t !== 'list' && t !== 'str' && t !== 'dict') { err('iterating a ' + t + (t === 'set' ? ' (Python walks it in an order of its own)' : ''), s); return; }
                    const src = temp(); pre.push(src + '=' + word(s.iter, pre)); const i = temp();
                    if (t === 'str') { line('for (( ' + i + ' = 0; ' + i + ' < ${#' + src + '}; ' + i + '++ )); do'); out.push(ind(d + 1) + v(s.var) + '=${' + src + ':' + i + ':1}'); }
                    else if (t === 'dict') { // the keys, in the order they were put in
                        need('fa_len'); need('fa_get'); need('fa_fail'); const n = temp();
                        push(d, pre); pre.length = 0; out.push(ind(d) + 'fa_len "${' + src + '}_k"; ' + n + '=$__ret');
                        line('for (( ' + i + ' = 0; ; ' + i + '++ )); do');
                        push(d + 1, ['fa_len "${' + src + '}_k"; (( __ret == ' + n + ' )) || fa_fail "dictionary changed size during iteration"', '(( ' + i + ' < __ret )) || break', 'fa_get "${' + src + '}_k" "$' + i + '"; ' + v(s.var) + '=$__ret']);
                    }
                    else {
                        need('fa_len'); need('fa_get');
                        line('for (( ' + i + ' = 0; ; ' + i + '++ )); do');
                        push(d + 1, ['fa_len "$' + src + '"; (( ' + i + ' < __ret )) || break', 'fa_get "$' + src + '" "$' + i + '"; ' + v(s.var) + '=$__ret']);
                    }
                    block(s.body, d + 1); out.push(ind(d) + 'done'); return;
                }
                case 'func': err('a nested function', s); return;
            }
            err(s.k === 'native' ? 'a native ' + s.lang + ' block' : 'statement ' + s.k, s);
        }
        function func(f) {
            if (f.c && f.c.sp) out.push('');
            ((f.c && f.c.b) || []).concat(f.doc ? f.doc.split('\n') : []).forEach((t) => out.push('# ' + t));
            if (f.params.some((p) => p.def)) err('default arguments of ' + f.name, f);
            const locals = namesIn(f.body); f.params.forEach((p) => locals.add(p.name)); scope = { f, locals, temps: 0 };
            const keep = out; out = []; block(f.body, 1); const body = out; out = keep;
            out.push(fname(f.name) + '() {');
            if (f.params.length) out.push('    local ' + f.params.map((p, i) => plain(p.name) + '="${' + (i + 1) + '}"').join(' '));
            const rest = [...locals].filter((n) => !f.params.some((p) => p.name === n)).map(plain);
            for (let i = 1; i <= scope.temps; i++) rest.push('__t' + i);
            if (rest.length) out.push('    local ' + rest.join(' '));
            out.push(...body, '}', '');
        }

        ir.body.forEach((s) => { if (s.k === 'func') func(s); else { if (!scope || scope.f) scope = { f: null, locals: new Set(), temps: scope ? scope.temps : 0 }; stmt(s, 0); } });
        if (ir.entry) out.push(fname(ir.entry));
        const helpers = Object.keys(H).filter((k) => used.has(k)).map((k) => H[k]);
        return { code: '#!/usr/bin/env bash\nexport LC_ALL=C.UTF-8\n\n' + (helpers.length ? helpers.join('\n') + '\n\n' : '') + out.join('\n') + '\n', diags };
    }

    // ====================================================================== bash -> IR
    function SyntaxErr(m, line) { const e = new Error(m + ' (line ' + line + ')'); e.bash = 1; return e; }
    function lex(src) {
        const out = []; let i = 0, line = 1; const n = src.length;
        const cmdStart = () => { const p = out[out.length - 1]; return !p || p.t === 'op' && /^(\n|;|&&|\|\||\||\{|\(|\))$/.test(p.v) || p.t === 'word' && /^(then|do|else|if|elif|while|until|!|\{|for)$/.test(p.raw); };
        function balanced(open, close) { // from just after the opener; returns the inside
            const s = i; let depth = 0, quote = '';
            for (; i < n; i++) {
                const c = src[i]; if (c === '\n') line++;
                if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = ''; continue; }
                if (c === '\\') { i++; continue; }
                if (c === '"' || c === "'") quote = c; else if (c === open) depth++; else if (c === close) { if (!depth) return src.slice(s, i++); depth--; }
            }
            throw SyntaxErr('missing ' + close, line);
        }
        function dollar(parts, quoted) {
            i++;
            if (src.startsWith('((', i)) { i += 2; const inner = balanced('(', ')'); if (src[i] !== ')') throw SyntaxErr('missing ))', line); i++; parts.push({ t: 'arith', src: inner, quoted }); return; }
            if (src[i] === '(') { i++; parts.push({ t: 'sub', src: balanced('(', ')'), quoted }); return; }
            if (src[i] === '{') {
                i++; const inner = balanced('{', '}'); let m;
                if ((m = /^(\w+)$/.exec(inner))) parts.push({ t: 'var', name: m[1], quoted });
                else if ((m = /^#(\w+)\[[@*]\]$/.exec(inner))) parts.push({ t: 'count', name: m[1], quoted });
                else if ((m = /^#([A-Za-z_]\w*)$/.exec(inner))) parts.push({ t: 'len', name: m[1], quoted });
                else if ((m = /^(\w+)\[([@*])\]$/.exec(inner))) parts.push({ t: 'all', name: m[1], star: m[2] === '*', quoted });
                else if ((m = /^(\w+)\[(.+)\]$/.exec(inner))) parts.push({ t: 'idx', name: m[1], index: m[2], quoted });
                else parts.push({ t: 'bad', quoted });
                return;
            }
            const m = /^([A-Za-z_]\w*|\d|[@*#?$!-])/.exec(src.substr(i, 100));
            if (!m) { parts.push({ t: 'lit', v: '$', quoted }); return; }
            i += m[0].length; parts.push(/^[@*#?$!-]$/.test(m[0]) ? { t: 'bad', quoted } : { t: 'var', name: m[0], quoted });
        }
        function word() {
            const s = i, parts = []; let text = '', quoted = false;
            const flush = () => { if (text !== '' ) parts.push({ t: 'lit', v: text, quoted }); text = ''; };
            while (i < n) {
                const c = src[i];
                if (/[\s;&|<>()]/.test(c)) {
                    if (c === '(' && !parts.length && /^[A-Za-z_]\w*\+?=$/.test(text)) { // name=( ... )
                        i++; const items = [];
                        for (;;) { while (/\s/.test(src[i] || '') || src[i] === '#') { if (src[i] === '#') { while (i < n && src[i] !== '\n') i++; } else { if (src[i] === '\n') line++; i++; } } if (i >= n) throw SyntaxErr('missing )', line); if (src[i] === ')') { i++; break; } if (/[;&|<>(]/.test(src[i])) throw SyntaxErr('unexpected ' + src[i] + ' in an array', line); items.push(word()); }
                        const head = text; text = ''; return { t: 'word', parts: [{ t: 'lit', v: head, quoted: false }], array: items, raw: src.slice(s, i), line };
                    }
                    break;
                }
                if (c === "'") { flush(); const e = src.indexOf("'", i + 1); if (e < 0) throw SyntaxErr('unterminated quote', line); const v = src.slice(i + 1, e); line += v.split('\n').length - 1; parts.push({ t: 'lit', v, quoted: true }); i = e + 1; continue; }
                if (c === '"') {
                    flush(); i++; quoted = true; const before = parts.length;
                    while (i < n && src[i] !== '"') {
                        if (src[i] === '\\' && /[\\"$`\n]/.test(src[i + 1])) { if (src[i + 1] !== '\n') text += src[i + 1]; else line++; i += 2; }
                        else if (src[i] === '$') { flush(); dollar(parts, true); }
                        else if (src[i] === '`') { flush(); parts.push({ t: 'bad', quoted }); i++; }
                        else { if (src[i] === '\n') line++; text += src[i++]; }
                    }
                    if (src[i] !== '"') throw SyntaxErr('unterminated quote', line);
                    i++; flush(); if (parts.length === before) parts.push({ t: 'lit', v: '', quoted: true }); quoted = false; continue;
                }
                if (c === '\\') { if (src[i + 1] === '\n') { i += 2; line++; continue; } flush(); parts.push({ t: 'lit', v: src[i + 1] || '', quoted: true }); i += 2; continue; }
                if (c === '$') { if (src[i + 1] === "'") { flush(); parts.push({ t: 'bad' }); i += 2; while (i < n && src[i] !== "'") i += src[i] === '\\' ? 2 : 1; i++; continue; } flush(); dollar(parts, false); continue; }
                if (c === '`') { flush(); const e = src.indexOf('`', i + 1); if (e < 0) throw SyntaxErr('unterminated `', line); parts.push({ t: 'bad' }); i = e + 1; continue; }
                text += c; i++;
            }
            flush(); return { t: 'word', parts, raw: src.slice(s, i), line };
        }
        while (i < n) {
            const c = src[i];
            if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
            if (c === '\\' && src[i + 1] === '\n') { i += 2; line++; continue; }
            if (c === '#') { const s = i; while (i < n && src[i] !== '\n') i++; out.push({ t: 'comment', v: src.slice(s + 1, i).replace(/^ /, ''), line, bang: src[s + 1] === '!' }); continue; }
            if (c === '\n') { out.push({ t: 'op', v: '\n', line }); line++; i++; continue; }
            if (src.startsWith('((', i) && cmdStart()) { i += 2; const inner = balanced('(', ')'); if (src[i] !== ')') throw SyntaxErr('missing ))', line); i++; out.push({ t: 'arith', src: inner, line }); continue; }
            if (src.startsWith('[[', i) && /\s/.test(src[i + 2] || '')) {
                i += 2; const words = [];
                for (;;) {
                    while (/\s/.test(src[i] || '')) { if (src[i] === '\n') line++; i++; }
                    if (i >= n) throw SyntaxErr('missing ]]', line);
                    if (src.startsWith(']]', i)) { i += 2; break; }
                    const op = /^(&&|\|\||[()<>])/.exec(src.substr(i, 2)); if (op) { words.push({ t: 'word', parts: [{ t: 'lit', v: op[0], quoted: false }], raw: op[0], line }); i += op[0].length; } else words.push(word());
                }
                out.push({ t: 'test', words, dbl: true, line }); continue;
            }
            const redir = /^(\d?>>|\d?>&\d|\d?>|<<<|<<-?|<&|<|&>)/.exec(src.substr(i, 4));
            if (redir) { i += redir[0].length; if (/^<<-?$/.test(redir[0])) throw SyntaxErr('here documents are not read', line); out.push({ t: 'redir', v: redir[0], line }); continue; }
            const op = /^(;;|&&|\|\||[;&|()])/.exec(src.substr(i, 2));
            if (op) { i += op[0].length; out.push({ t: 'op', v: op[0], line }); continue; }
            out.push(word());
        }
        return out;
    }

    // tokens -> shell tree
    function shellTree(src) {
        const tk = lex(src); let i = 0;
        const peek = () => tk[i], isOp = (v) => tk[i] && tk[i].t === 'op' && tk[i].v === v, isW = (v) => tk[i] && tk[i].t === 'word' && tk[i].raw === v;
        const lastLine = () => (tk[Math.max(0, i - 1)] || { line: 1 }).line;
        const skipNl = (comments) => { while (tk[i] && (isOp('\n') || tk[i].t === 'comment')) { if (comments && tk[i].t === 'comment' && !tk[i].bang) comments.push(tk[i].v); i++; } };
        const expect = (w) => { skipNl(); if (!isW(w)) throw SyntaxErr('expected ' + w, lastLine()); i++; };
        const lines = src.split('\n');
        function list(ends) {
            const out = [];
            for (;;) {
                const comments = [];
                for (;;) { skipNl(comments); if (isOp(';')) { i++; continue; } break; }
                if (!tk[i]) { if (ends.length) throw SyntaxErr('expected ' + ends.join(' or '), lastLine()); if (comments.length) out.push({ k: 'comment', comments, line: lastLine() }); return out; }
                if (tk[i].t === 'word' && ends.indexOf(tk[i].raw) >= 0) { if (comments.length) out.push({ k: 'comment', comments, line: lastLine() }); return out; }
                const first = tk[i].line, s = andOr(); s.comments = comments; s.line = first; s.src = lines.slice(first - 1, lastLine()).join('\n').trim();
                if (tk[i] && tk[i].t === 'comment') { if (tk[i].line === lastLine()) s.after = tk[i].v; if (s.after !== undefined) i++; }
                if (isOp('&')) { i++; s.k = 'unsupported'; }
                if (tk[i] && !isOp(';') && !isOp('\n') && tk[i].t !== 'comment' && !(tk[i].t === 'word' && ends.indexOf(tk[i].raw) >= 0)) throw SyntaxErr('unexpected ' + (tk[i].v || tk[i].raw), tk[i].line);
                out.push(s);
            }
        }
        function andOr() {
            let left = pipeline();
            while (isOp('&&') || isOp('||')) { const op = tk[i++].v; skipNl(); left = { k: 'chain', op, l: left, r: pipeline(), line: left.line }; }
            return left;
        }
        function pipeline() {
            let neg = false; while (isW('!')) { i++; neg = !neg; }
            let c = command(); if (isOp('|')) { while (isOp('|')) { i++; skipNl(); command(); } c = { k: 'unsupported' }; }
            if (neg) c = { k: 'neg', cmd: c };
            return c;
        }
        function redirects(node) { const r = []; while (tk[i] && tk[i].t === 'redir') { const v = tk[i++].v; if (v === '>&2' || v === '1>&2') r.push(v); else { r.push(v); if (tk[i] && tk[i].t === 'word') i++; } } if (r.length) node.redir = r; return node; }
        function command() {
            const t = peek(); if (!t) throw SyntaxErr('unexpected end', lastLine());
            if (t.t === 'arith') { i++; return redirects({ k: 'arith', expr: t.src }); }
            if (t.t === 'test') { i++; return redirects({ k: 'test', words: t.words, dbl: true }); }
            if (isOp('(')) { i++; let depth = 1; while (tk[i] && depth) { if (isOp('(')) depth++; if (isOp(')')) depth--; i++; } if (depth) throw SyntaxErr('missing )', lastLine()); return redirects({ k: 'unsupported' }); }
            if (t.t === 'redir') return redirects({ k: 'unsupported' });
            if (t.t !== 'word') throw SyntaxErr('unexpected ' + t.v, t.line);
            if (/^(then|else|elif|fi|do|done|esac|\}|in)$/.test(t.raw)) throw SyntaxErr('unexpected ' + t.raw, t.line);
            if (t.raw === 'if') {
                i++; const clauses = []; let els = null;
                for (;;) { const cond = list(['then']); expect('then'); clauses.push({ cond, body: list(['elif', 'else', 'fi']) }); if (isW('elif')) { i++; continue; } break; }
                if (isW('else')) { i++; els = list(['fi']); } expect('fi'); return redirects({ k: 'if', clauses, els });
            }
            if (t.raw === 'while' || t.raw === 'until') { i++; const cond = list(['do']); expect('do'); const body = list(['done']); expect('done'); return redirects({ k: 'while', until: t.raw === 'until', cond, body }); }
            if (t.raw === 'for') {
                i++; const node = { k: 'for' };
                if (tk[i] && tk[i].t === 'arith') node.head = tk[i++].src;
                else { if (!tk[i] || tk[i].t !== 'word') throw SyntaxErr('for without a name', t.line); node.name = tk[i++].raw; skipNl(); node.words = []; if (isW('in')) { i++; while (tk[i] && tk[i].t === 'word') node.words.push(tk[i++]); } else node.words = null; }
                if (isOp(';')) i++; expect('do'); node.body = list(['done']); expect('done'); return redirects(node);
            }
            if (t.raw === 'case') { while (tk[i] && !isW('esac')) i++; if (!tk[i]) throw SyntaxErr('missing esac', t.line); i++; return redirects({ k: 'unsupported' }); }
            if (t.raw === '{') { i++; const body = list(['}']); expect('}'); return redirects({ k: 'group', body }); }
            let name = null;
            if (t.raw === 'function') { i++; if (!tk[i] || tk[i].t !== 'word') throw SyntaxErr('function without a name', t.line); name = tk[i++].raw; if (isOp('(')) { i++; if (!isOp(')')) throw SyntaxErr('expected )', t.line); i++; } }
            else if (tk[i + 1] && tk[i + 1].t === 'op' && tk[i + 1].v === '(' && tk[i + 2] && tk[i + 2].v === ')') { name = t.raw; i += 3; }
            if (name !== null) { skipNl(); const b = command(); if (b.k !== 'group' || b.redir) throw SyntaxErr('function body must be { }', t.line); return { k: 'func', name, body: b.body }; }
            const words = []; const node = { k: 'cmd', words };
            while (tk[i] && (tk[i].t === 'word' || tk[i].t === 'redir')) { if (tk[i].t === 'redir') redirects(node); else words.push(tk[i++]); }
            if (words[0] && words[0].raw === '[') { if (words[words.length - 1].raw !== ']') throw SyntaxErr('missing ]', t.line); return { k: 'test', words: words.slice(1, -1), dbl: false, redir: node.redir }; }
            return node;
        }
        return list([]);
    }

    // arithmetic text -> tree: {n} {v} {idx} {len} {count} {sub} {u,e} {b,l,r} {q,c,a,b} {set,op,to,val}
    function arithTree(src) {
        const tk = []; let i = 0; const bad = () => { throw new Unsupported('arithmetic: ' + src.trim()); };
        while (i < src.length) {
            if (/\s/.test(src[i])) { i++; continue; }
            const rest = src.slice(i); let m;
            if ((m = /^\$\{#(\w+)\[[@*]\]\}/.exec(rest))) tk.push({ count: m[1] });
            else if ((m = /^\$\{#(\w+)\}/.exec(rest))) tk.push({ len: m[1] });
            else if ((m = /^\$?\{(\w+)\[([^\]]+)\]\}/.exec(rest))) tk.push({ idx: m[1], i: m[2] });
            else if ((m = /^\$\{(\w+)\}|^\$(\d|[A-Za-z_]\w*)/.exec(rest))) tk.push({ v: m[1] || m[2] });
            else if (rest.startsWith('$(') && rest[2] !== '(') { let depth = 0, j = 1; for (; j < rest.length; j++) { if (rest[j] === '(') depth++; if (rest[j] === ')' && !--depth) break; } tk.push({ sub: rest.slice(2, j) }); m = [rest.slice(0, j + 1)]; }
            else if ((m = /^([A-Za-z_]\w*)\[([^\]]+)\]/.exec(rest))) tk.push({ idx: m[1], i: m[2] });
            else if ((m = /^[A-Za-z_]\w*/.exec(rest))) tk.push({ v: m[0] });
            else if ((m = /^\d[\w#]*/.exec(rest))) { if (!/^(0|[1-9]\d*|0[xX][\da-fA-F]+)$/.test(m[0])) bad(); tk.push({ n: m[0] }); }
            else if ((m = /^(<<=|>>=|\*\*|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||\+=|-=|\*=|\/=|%=|&=|\|=|\^=|[-+*/%<>=!~&|^?:(),])/.exec(rest))) tk.push({ o: m[0] });
            else bad();
            i += m[0].length;
        }
        i = 0;
        const op = () => (tk[i] && tk[i].o) || '';
        const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
        const bin = (lv) => { if (lv === LEVELS.length) return power(); let l = bin(lv + 1); while (LEVELS[lv].indexOf(op()) >= 0) { const o = tk[i++].o; l = { b: o, l, r: bin(lv + 1) }; } return l; };
        const power = () => { const l = unary(); if (op() === '**') { i++; return { b: '**', l, r: power() }; } return l; };
        const unary = () => {
            const o = op(); if (o === '++' || o === '--') { i++; const to = primary(); return { set: to, op: o[0], val: { n: '1' } }; }
            if (/^[-+!~]$/.test(o)) { i++; return { u: o, e: unary() }; }
            const p = primary(); if (op() === '++' || op() === '--') { const x = tk[i++].o; return { set: p, op: x[0], val: { n: '1' }, post: true }; }
            return p;
        };
        const primary = () => { const t = tk[i++]; if (!t) bad(); if (t.o === '(') { const e = ternary(); if (op() !== ')') bad(); i++; return e; } if (t.o) bad(); return t; };
        const ternary = () => { const c = bin(0); if (op() !== '?') return c; i++; const a = ternary(); if (op() !== ':') bad(); i++; return { q: 1, c, a, b: ternary() }; };
        const assign = () => { const l = ternary(); const m = /^(\+|-|\*|\/|%|&|\||\^|<<|>>)?=$/.exec(op()); if (!m) return l; i++; return { set: l, op: m[1] || '', val: assign() }; };
        const out = [assign()]; while (op() === ',') { i++; out.push(assign()); }
        if (i < tk.length) bad();
        return out;
    }
    function Unsupported(why) { this.why = why; }

    const PY_NAMES = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield int str float bool list dict set len sum max min abs input print range sorted map round type id open pow chr ord tuple object format next iter all any zip hash vars dir'.split(' '));
    const pyName = (n) => (PY_NAMES.has(n) || /^__/.test(n) ? n.replace(/^__/, 'v_') + '_' : n);

    function parse(source) {
        const ir = IR.mod({ src: { lang: 'bash' } }); const diags = [];
        let tree; try { tree = shellTree(String(source).replace(/\r\n/g, '\n')); } catch (e) { if (!e.bash) throw e; return { ir, natives: 0, syntax: false, diags: [{ level: 'error', msg: e.message }] }; }
        const L = (t, v) => ({ k: 'lit', t, v }), int = (v) => (String(v)[0] === '-' ? { k: 'un', op: '-', e: L('int', String(v).slice(1)) } : L('int', String(v))), S = (v) => L('str', v);
        const NM = (v) => ({ k: 'name', v: pyName(v) }), C = (op, ...args) => ({ k: 'call', op, args }), B = (op, l, r) => ({ k: 'bin', op, l, r }), CMP = (op, l, r) => ({ k: 'cmp', op, l, r });

        // ---- what exists: functions, their locals and parameters, how they are called
        const funcs = {}; let errexit = false;
        const each = (list, fn) => (list || []).forEach((s) => { fn(s); if (s.k === 'if') { s.clauses.forEach((c) => { each(c.cond, fn); each(c.body, fn); }); each(s.els, fn); } if (s.k === 'while') { each(s.cond, fn); each(s.body, fn); } if (s.k === 'for' || s.k === 'group') each(s.body, fn); if (s.k === 'chain') each([s.l, s.r], fn); if (s.k === 'neg') each([s.cmd], fn); });
        tree.forEach((s) => { if (s.k === 'func') funcs[s.name] = { name: s.name, node: s, params: [], locals: new Set(), assigned: new Set(), used: new Set(), calls: new Set(), capture: false, status: false, plain: false }; });
        const assignName = (w) => { const p = w.parts[0]; const m = p && p.t === 'lit' && !p.quoted && /^([A-Za-z_]\w*)(\[([^\]]*)\])?(\+?)=/.exec(p.v); return m ? { name: m[1], index: m[2] ? m[3] : null, append: !!m[4], value: { parts: [{ t: 'lit', v: p.v.slice(m[0].length), quoted: false }].concat(w.parts.slice(1)).filter((x, j) => j || x.v !== '' || w.parts.length === 1), array: w.array } } : null; };
        const subWords = (text) => { const t = shellTree(text); if (t.length !== 1 || t[0].k !== 'cmd' || t[0].redir) throw new Unsupported('command substitution $(' + text + ')'); return t[0].words; };

        // ---- types: union find over variables ('scope:name'), their elements ('scope:name[]') and returns ('ret:f')
        const node = {}; const find = (k) => { const x = node[k] || (node[k] = { up: k, int: 0, str: 0 }); if (x.up === k) return k; return (x.up = find(x.up)); };
        const union = (a, b) => { const x = find(a), y = find(b); if (x === y) return; node[x].up = y; node[y].int |= node[x].int; node[y].str |= node[x].str; };
        const mark = (k, t) => { if (k) node[find(k)][t] = 1; };
        const typeOf = (k) => (node[find(k)].int ? 'int' : 'str');

        let natives = 0;
        const topAssigned = new Set();
        // first look: assignments, locals, parameters, calls
        function survey(list, f) {
            each(list, (s) => {
                const set = (n) => (f ? f.assigned : topAssigned).add(n);
                if (s.k === 'for' && s.name) set(s.name);
                if (s.k === 'for' && s.head) { const m = /^\s*([A-Za-z_]\w*)\s*=/.exec(s.head); if (m) set(m[1]); }
                if (s.k === 'arith') { const re = /([A-Za-z_]\w*)\s*(\+\+|--|[-+*/%]?=(?!=))|(\+\+|--)\s*([A-Za-z_]\w*)/g; let m; while ((m = re.exec(s.expr))) set(m[1] || m[4]); }
                if (s.k !== 'cmd' || !s.words.length) return;
                const w0 = s.words[0].raw;
                if (w0 === 'set') { if (s.words.some((w) => /^-\w*e/.test(w.raw))) errexit = true; return; }
                let args = s.words;
                if (f && (w0 === 'local' || w0 === 'declare')) {
                    args = s.words.slice(1);
                    args.forEach((w) => { if (w.raw[0] === '-') return; const a = assignName(w); const name = a ? a.name : w.raw; f.locals.add(name); if (a) { f.assigned.add(name); const m = /^\s*"?\$\{?([1-9])\}?"?\s*$/.exec(w.raw.slice(w.raw.indexOf('=') + 1)); if (m) f.params[+m[1] - 1] = name; } });
                    return;
                }
                args.forEach((w) => { const a = assignName(w); if (a) set(a.name); });
                if (w0 === 'read' || w0 === 'IFS=') s.words.slice(1).forEach((w) => { if (w.raw[0] !== '-' && w.raw !== 'read') set(w.raw); });
            });
        }
        survey(tree.filter((s) => s.k !== 'func'), null);
        Object.values(funcs).forEach((f) => { survey(f.node.body, f); const text = f.node.body.map((s) => s.src).join('\n'); const re = /\$\{?([1-9])/g; let m; while ((m = re.exec(text))) if (!f.params[+m[1] - 1]) f.params[+m[1] - 1] = 'p' + m[1]; for (let j = 0; j < f.params.length; j++) { if (!f.params[j]) f.params[j] = 'p' + (j + 1); f.locals.add(f.params[j]); } });
        const words = (list) => { const o = []; each(list, (s) => o.push(s.src || '')); return o.join('\n'); };
        const mentions = (text, n) => new RegExp('(\\$\\{?#?' + n + '\\b)|(\\b' + n + '\\b\\s*(\\+\\+|--|[-+*/%]?=|\\[))|(\\(\\([^\\n]*\\b' + n + '\\b)').test(text);
        Object.values(funcs).forEach((f) => { const text = words(f.node.body); Object.keys(funcs).forEach((g) => { if (new RegExp('(^|[\\s;(])' + g + '($|[\\s;)])', 'm').test(text)) f.calls.add(g); if (new RegExp('\\$\\(\\s*' + g + '\\b').test(text)) funcs[g].capture = true; }); });
        const topText = words(tree.filter((s) => s.k !== 'func'));
        Object.keys(funcs).forEach((g) => { if (new RegExp('\\$\\(\\s*' + g + '\\b').test(topText)) funcs[g].capture = true; });
        const recursive = (f) => { const seen = new Set(), walk = (g) => [...funcs[g].calls].some((h) => h === f.name || (!seen.has(h) && seen.add(h) && walk(h))); return walk(f.name); };
        // a function that assigns a name it did not declare
        Object.values(funcs).forEach((f) => {
            f.leaks = new Set();
            f.assigned.forEach((n) => {
                if (f.locals.has(n)) return;
                const elsewhere = topAssigned.has(n) || mentions(topText, n) || Object.values(funcs).some((g) => g !== f && !g.locals.has(n) && mentions(words(g.node.body), n));
                if (elsewhere || recursive(f)) f.leaks.add(n); else f.locals.add(n);
            });
        });

        // ---- translation
        let sc = null, setter = null, tmp = 0;
        const key = (name) => (sc && sc.locals.has(name) ? sc.name : '') + ':' + name;
        const declared = (name) => { if (sc && sc.locals.has(name)) return true;
            if (sc && Object.values(funcs).some((g) => g.name !== sc.name && g.locals.has(name))) throw new Unsupported(name + ' is a local of another function, bash would find that one when it is the caller');
            if (topAssigned.has(name)) return true; throw new Unsupported('variable ' + name + ' is not set by this script' + (sc ? ' outside the caller' : '')); };
        const positional = (name) => { if (!/^\d+$/.test(name)) return name; if (!sc || !sc.params[+name - 1]) throw new Unsupported('$' + name); return sc.params[+name - 1]; };
        const variable = (name) => { name = positional(name); declared(name); return { e: NM(name), key: key(name) }; };

        // an expression with a known kind: {e, t:'int'|'str'|'bool', key}
        const asInt = (x) => { if (x.key) mark(x.key, 'int'); if (x.t === 'bool') return C('conv.int', x.e); if (x.t === 'str') { if (x.e.k === 'lit' && /^-?(0|[1-9]\d*)$/.test(x.e.v)) return int(x.e.v); if (x.key) return x.e; throw new Unsupported('a string used as a number'); } return x.e; };
        const asStr = (x) => { if (x.key) return typeOf(x.key) === 'int' ? C('conv.str', x.e) : x.e; return x.t === 'str' ? x.e : C('conv.str', x.e); };
        const truth = (e, t) => (t === 'bool' ? e : CMP('!=', e, int(0)));
        const nonneg = (a) => (a.n !== undefined) || a.count !== undefined || a.len !== undefined || (a.v !== undefined && sc && sc.nonneg.has(a.v)) || (a.v !== undefined && !sc && topNonneg.has(a.v)) || ((a.b === '+' || a.b === '*') && nonneg(a.l) && nonneg(a.r));
        const topNonneg = new Set();
        const arith = (a, zeroTest) => {
            if (a.n !== undefined) return { e: int(a.n), t: 'int' };
            if (a.v !== undefined) { const x = variable(a.v); mark(x.key, 'int'); return { e: x.e, t: 'int', key: x.key }; }
            if (a.count !== undefined) { const x = variable(a.count); return { e: C('coll.len', x.e), t: 'int' }; }
            if (a.len !== undefined) { const x = variable(a.len); mark(x.key, 'str'); return { e: C('coll.len', x.e), t: 'int' }; }
            if (a.idx !== undefined) { const x = variable(a.idx); mark(x.key + '[]', 'int'); return { e: { k: 'index', o: x.e, i: arithOne(a.i) }, t: 'int' }; }
            if (a.sub !== undefined) { const c = capture(subWords(a.sub)); mark(c.key, 'int'); return { e: c.e, t: 'int' }; }
            if (a.set !== undefined) throw new Unsupported('an assignment inside an expression');
            if (a.u) { const x = arith(a.e); if (a.u === '!') return { e: { k: 'not', e: truth(x.e, x.t) }, t: 'bool' }; return { e: { k: 'un', op: a.u, e: asInt(x) }, t: 'int' }; }
            if (a.q) { const c = arith(a.c); return { e: { k: 'cond', c: truth(c.e, c.t), a: asInt(arith(a.a)), b: asInt(arith(a.b)) }, t: 'int' }; }
            const o = a.b;
            if (o === '&&' || o === '||') { const l = arith(a.l), r = arith(a.r); return { e: { k: 'logic', op: o === '&&' ? 'and' : 'or', l: truth(l.e, l.t), r: truth(r.e, r.t) }, t: 'bool' }; }
            const zt = (o === '==' || o === '!=') && (a.r.n === '0' || a.l.n === '0');
            const l = asInt(arith(a.l, zt)), r = asInt(arith(a.r, zt));
            if (['==', '!=', '<', '>', '<=', '>='].indexOf(o) >= 0) return { e: CMP(o, l, r), t: 'bool' };
            if (o === '/' || o === '%') {
                // bash rounds towards zero, Python towards minus infinity
                if (nonneg(a.l) && nonneg(a.r)) return { e: B(o === '/' ? '//' : '%', l, r), t: 'int' };
                if (o === '%' && zeroTest) return { e: B('%', l, r), t: 'int' };
                const div = C('conv.int', B('/', l, r));
                return { e: o === '/' ? div : B('-', l, B('*', r, div)), t: 'int' };
            }
            if (o === '**' && !nonneg(a.r)) throw new Unsupported('a possibly negative exponent');
            return { e: B(o, l, r), t: 'int' };
        };
        const arithOne = (text) => { const t = arithTree(text); if (t.length !== 1) throw new Unsupported('arithmetic: ' + text); return asInt(arith(t[0])); };

        // $(f args): the value a function echoes
        const call = (f, args, w) => {
            if (args.length !== f.params.length) throw new Unsupported(f.name + ' called with ' + args.length + ' arguments, it uses ' + f.params.length);
            return { k: 'call', fn: pyName(f.name), args: args.map((a, j) => { const x = single(a, 'argument'); const p = f.name + ':' + f.params[j]; if (x.key) union(x.key, p); else if (x.t === 'int' && !(x.e.k === 'lit')) mark(p, 'int'); else if (x.e.k === 'lit' && x.e.t === 'str' && !/^-?(0|[1-9]\d*)$/.test(x.e.v)) mark(p, 'str'); return typeOf(p) === 'int' ? asInt(x) : asStr(x); }) };
        };
        const capture = (ws) => {
            const f = ws[0] && funcs[ws[0].raw]; if (!f) throw new Unsupported('command substitution of ' + (ws[0] && ws[0].raw));
            if (f.why) throw new Unsupported(f.why);
            return { e: call(f, ws.slice(1)), key: 'ret:' + f.name };
        };
        // one word as one value. splitting: where bash would split or glob an unquoted expansion
        function single(w, where) {
            const parts = w.parts; if (w.array) throw new Unsupported('an array here');
            const splits = where === 'argument' || where === 'list' || where === 'single';
            const one = (p) => {
                if (p.t === 'lit') { if (!p.quoted && splits && (/[*?[]/.test(p.v) || /^~|\{.*(,|\.\.).*\}/.test(p.v))) throw new Unsupported('a pattern that bash expands: ' + p.v); if (!p.quoted && /^~/.test(p.v)) throw new Unsupported('~'); return { e: S(p.v), t: 'str' }; }
                let x;
                if (p.t === 'var') x = Object.assign(variable(p.name), { t: 'str' });
                else if (p.t === 'arith') { x = arith(arithTree(p.src).length === 1 ? arithTree(p.src)[0] : { set: 1 }); if (x.t === 'bool') x = { e: C('conv.int', x.e), t: 'int' }; }
                else if (p.t === 'count') x = { e: C('coll.len', variable(p.name).e), t: 'int' };
                else if (p.t === 'len') { const y = variable(p.name); mark(y.key, 'str'); x = { e: C('coll.len', y.e), t: 'int' }; }
                else if (p.t === 'idx') { const y = variable(p.name); x = { e: { k: 'index', o: y.e, i: arithOne(p.index) }, t: 'str', key: y.key + '[]' }; }
                else if (p.t === 'sub') { x = Object.assign(capture(subWords(p.src)), { t: 'str' }); }
                else if (p.t === 'all' && p.star && p.quoted) { const y = variable(p.name); mark(y.key + '[]', 'str'); return { e: C('str.join', S(' '), y.e), t: 'str' }; }
                else throw new Unsupported('an expansion this reader does not know');
                if (!p.quoted && splits && x.t === 'str' && !(x.key && typeOf(x.key) === 'int')) throw new Unsupported('an unquoted expansion that bash would split: ' + w.raw);
                return x;
            };
            if (parts.length === 1) { const x = one(parts[0]); if (parts[0].t === 'lit' && /^(0|-?[1-9]\d*)$/.test(parts[0].v)) return { e: S(parts[0].v), t: 'str', digits: true }; return x; }
            let e = null; parts.forEach((p) => { const s = asStr(one(p)); e = e ? C('str.concat', e, s) : s; });
            return { e: e || S(''), t: 'str' };
        }
        // a value to be stored at key
        const store = (k, w, where) => {
            const x = single(w, where || 'assign');
            if (x.digits) return typeOf(k) === 'int' ? int(x.e.v) : x.e;
            if (x.key) { union(k, x.key); return x.e; }
            if (x.t === 'int') { mark(k, 'int'); return x.e; }
            if (x.t === 'bool') { mark(k, 'int'); return C('conv.int', x.e); }
            mark(k, 'str'); return x.e;
        };

        // [[ ]] and [ ]
        function test(s) {
            const ws = s.words; let i = 0;
            const raw = () => (ws[i] ? ws[i].raw : '');
            const quotedOk = (w) => { if (!s.dbl && w.parts.some((p) => !p.quoted && (p.t === 'var' || p.t === 'idx') && typeOf(key(positional(p.name))) !== 'int')) throw new Unsupported('an unquoted string in [ ]'); };
            const operand = () => { const w = ws[i++]; if (!w) throw new Unsupported('test: ' + ws.map((x) => x.raw).join(' ')); quotedOk(w); return w; };
            const or = () => { let l = and(); while (raw() === (s.dbl ? '||' : '-o')) { if (!s.dbl) throw new Unsupported('-o in [ ]'); i++; l = { k: 'logic', op: 'or', l, r: and() }; } return l; };
            const and = () => { let l = prim(); while (raw() === '&&' || raw() === '-a') { if (!s.dbl) throw new Unsupported('-a in [ ]'); i++; l = { k: 'logic', op: 'and', l, r: prim() }; } return l; };
            const prim = () => {
                if (raw() === '!') { i++; return { k: 'not', e: prim() }; }
                if (raw() === '(' && s.dbl) { i++; const e = or(); if (raw() !== ')') throw new Unsupported('test'); i++; return e; }
                if (raw() === '-z' || raw() === '-n') { const o = ws[i++].raw; const x = single(operand(), 'assign'); if (x.key) mark(x.key, 'str'); return CMP(o === '-z' ? '==' : '!=', asStr(x), S('')); }
                const a = operand(), o = raw(); const NUM = { '-eq': '==', '-ne': '!=', '-lt': '<', '-le': '<=', '-gt': '>', '-ge': '>=' };
                if (NUM[o]) { i++; const b = operand(); return CMP(NUM[o], asInt(single(a, 'assign')), asInt(single(b, 'assign'))); }
                if (o === '==' || o === '=' || o === '!=' || (s.dbl && (o === '<' || o === '>'))) {
                    i++; const b = operand();
                    if (s.dbl && (o === '==' || o === '=' || o === '!=') && b.parts.some((p) => !p.quoted && (p.t !== 'lit' || /[*?[]/.test(p.v)))) throw new Unsupported('pattern matching with ' + b.raw);
                    const x = single(a, 'assign'), y = single(b, 'assign'); const op = o === '=' ? '==' : o;
                    const text = (z) => z.e.k === 'lit' && !z.digits;
                    if (x.key && y.key) union(x.key, y.key);
                    if (text(y) && x.key) mark(x.key, 'str'); if (text(x) && y.key) mark(y.key, 'str');
                    if ((op === '==' || op === '!=') && x.key && typeOf(x.key) === 'int' && (y.digits || y.t === 'int' || y.key)) return CMP(op, x.e, asInt(y));
                    return CMP(op, asStr(x), asStr(y));
                }
                if (/^-[a-z]$/.test(a.raw) || /^-/.test(o) || o === '=~') throw new Unsupported('test ' + (o || a.raw));
                const x = single(a, 'assign'); if (x.key) mark(x.key, 'str'); return CMP('!=', asStr(x), S(''));
            };
            const e = or(); if (i < ws.length) throw new Unsupported('test: ' + ws.map((x) => x.raw).join(' '));
            return e;
        }
        // a command used for its status
        function condition(s) {
            if (s.redir) throw new Unsupported('a redirection in a condition');
            if (s.k === 'test') return test(s);
            if (s.k === 'neg') return { k: 'not', e: condition(s.cmd) };
            if (s.k === 'arith') { const t = arithTree(s.expr); if (t.length !== 1) throw new Unsupported('((' + s.expr + '))'); const x = arith(t[0]); return truth(x.e, x.t); }
            if (s.k === 'chain') return { k: 'logic', op: s.op === '&&' ? 'and' : 'or', l: condition(s.l), r: condition(s.r) };
            if (s.k === 'cmd' && s.words.length) {
                const w0 = s.words[0].raw;
                if (w0 === 'true' || w0 === ':') return L('bool', 'true');
                if (w0 === 'false') return L('bool', 'false');
                const f = funcs[w0];
                if (f) { if (f.why) throw new Unsupported(f.why); if (!f.status) throw new Unsupported(w0 + ' is used as a condition but does not always end in return 0 or 1'); return call(f, s.words.slice(1)); }
            }
            throw new Unsupported('the status of ' + (s.words && s.words[0] ? s.words[0].raw : s.k) + ' as a condition');
        }
        const one = (list) => { const l = list.filter((x) => x.k !== 'comment'); if (l.length !== 1) throw new Unsupported('a condition of several commands'); return condition(l[0]); };

        const assignS = (to, val) => ({ k: 'assign', to, val });
        const print = (e) => ({ k: 'expr', e: C('io.print_line', e) });
        // the text one echo or printf writes -> statements, or (inside a captured function) the returned value
        function output(s, w0) {
            const ws = s.words.slice(1);
            const allOf = (w) => (w.parts.length === 1 && w.parts[0].t === 'all' && w.parts[0].quoted ? w.parts[0] : null);
            const text = (w) => single(w, 'argument');
            if (w0 === 'echo') {
                if (ws[0] && /^-[neE]+$/.test(ws[0].raw)) throw new Unsupported('echo ' + ws[0].raw);
                if (ws.length === 1 && allOf(ws[0])) { const a = variable(allOf(ws[0]).name); return { e: C(typeOf(a.key + '[]') === 'int' ? 'str.join_num' : 'str.join', S(' '), a.e), t: 'str' }; }
                if (!ws.length) return { e: S(''), t: 'str' };
                const xs = ws.map(text); if (xs.length === 1) return xs[0];
                return { e: xs.map(asStr).reduce((a, b) => C('str.concat', C('str.concat', a, S(' ')), b)), t: 'str' };
            }
            const fw = ws[0]; if (!fw || !fw.parts.every((p) => p.t === 'lit' && p.quoted)) throw new Unsupported('a printf format that is not a quoted constant');
            const format = fw.parts.map((p) => p.v).join(''), pieces = []; let lit = '', i = 0;
            while (i < format.length) {
                const c = format[i];
                if (c === '\\') { const m = { n: '\n', t: '\t', '\\': '\\' }[format[i + 1]]; if (m === undefined) throw new Unsupported('printf escape'); lit += m; i += 2; }
                else if (c === '%') { const n = format[i + 1]; if (n === '%') lit += '%'; else if (n === 's' || n === 'd') { pieces.push({ lit }, { spec: n }); lit = ''; } else throw new Unsupported('printf %' + n); i += 2; }
                else { lit += c; i++; }
            }
            if (lit.slice(-1) !== '\n') throw new Unsupported('printf without a final newline');
            pieces.push({ lit: lit.slice(0, -1) });
            const specs = pieces.filter((p) => p.spec); let args = ws.slice(1);
            if (specs.length === 1 && args.length === 1 && allOf(args[0])) {
                if (pieces[0].lit || pieces[2].lit) throw new Unsupported('printf over an array');
                const a = variable(allOf(args[0]).name); if (specs[0].spec === 'd') mark(a.key + '[]', 'int'); const v = '_item' + (tmp++);
                return { stmts: [{ k: 'foreach', var: v, iter: a.e, body: [print(NM(v))] }] };
            }
            if (args.length !== specs.length) throw new Unsupported('printf with ' + args.length + ' values for ' + specs.length + ' places');
            const parts = []; let j = 0;
            pieces.forEach((p) => { if (p.spec) { const x = text(args[j++]); if (p.spec === 'd') asInt(x); parts.push(x); } else if (p.lit) parts.push({ e: S(p.lit), t: 'str' }); });
            if (parts.length === 1) return parts[0];
            return { e: parts.length ? parts.map(asStr).reduce((a, b) => C('str.concat', a, b)) : S(''), t: 'str' };
        }

        function block(list, ctx) {
            const out = [];
            for (let i = 0; i < list.length; i++) {
                const s = list[i], comments = s.comments || [];
                if (s.k === 'comment') { comments.forEach((c) => out.push({ k: 'comment', s: c })); continue; }
                const next = list[i + 1];
                let made;
                try {
                    made = stmt(s, Object.assign({}, ctx, { next, rest: list.slice(i + 1), last: i === list.length - 1 }));
                } catch (e) {
                    if (!(e instanceof Unsupported)) { if (!e.bash) throw e; e = new Unsupported(e.message); }
                    natives++; diags.push({ level: 'error', msg: e.why + ' (line ' + s.line + ')', pos: [s.line, 0, s.line, 0] });
                    made = [{ k: 'native', lang: 'bash', src: s.src || '', why: e.why }];
                }
                if (made.length && (comments.length || s.after)) made[0] = Object.assign({}, made[0], { c: Object.assign({}, comments.length ? { b: comments } : {}, s.after ? { a: s.after } : {}) });
                out.push(...made);
            }
            return out;
        }
        function forArith(s, ctx) {
            const m = s.head.split(';'); if (m.length !== 3) throw new Unsupported('for ((' + s.head + '))');
            const init = arithTree(m[0]), step = arithTree(m[2]);
            const c = arithTree(m[1]);
            const name = init.length === 1 && init[0].set && init[0].op === '' && init[0].set.v;
            if (!name || step.length !== 1 || !step[0].set || step[0].set.v !== name || c.length !== 1) throw new Unsupported('for ((' + s.head + '))');
            const up = step[0].op === '+', x = variable(name); mark(x.key, 'int');
            if ((step[0].op !== '+' && step[0].op !== '-') || step[0].val.n === undefined || step[0].val.n === '0') throw new Unsupported('the step of for ((' + s.head + '))');
            const k = +step[0].val.n;
            const from = asInt(arith(init[0].val));
            const startsNonneg = up && nonneg(init[0].val);
            const set = sc ? sc.nonneg : topNonneg;
            const bodyText = s.body.map((z) => z.src).join('\n');
            const changes = (n) => new RegExp('(^|[^\\w$])' + n + '(\\[[^\\]]*\\])?\\s*(\\+\\+|--|[-+*/%]?=(?!=)|\\+=)|(\\+\\+|--)\\s*' + n + '\\b|\\bread\\b[^\\n]*\\b' + n + '\\b', 'm').test(bodyText);
            if (startsNonneg && !changes(name)) set.add(name);
            const body = block(s.body, { loop: true, fn: ctx.fn });
            const cmp = c[0];
            const boundNames = []; (function names(a) { if (!a || typeof a !== 'object') return; if (a.v !== undefined) boundNames.push(a.v); if (a.count !== undefined) boundNames.push(a.count); if (a.len !== undefined) boundNames.push(a.len); Object.values(a).forEach(names); })(cmp.r);
            const readLater = new RegExp('\\$\\{?' + name + '\\b|\\(\\([^\\n]*\\b' + name + '\\b').test(ctx.rest.map((z) => z.src).join('\n').replace(new RegExp('for\\s*\\(\\(\\s*' + name + '\\s*=[^\\n]*', 'g'), ''));
            const plain = cmp.l && cmp.l.v === name && (up ? cmp.b === '<' || cmp.b === '<=' : cmp.b === '>' || cmp.b === '>=') && !changes(name) && !boundNames.some((n) => n === name || changes(n) || new RegExp('\\b' + n + '\\+=').test(bodyText)) && !readLater && !/sub|idx/.test(JSON.stringify(cmp.r));
            if (plain) {
                let to = asInt(arith(cmp.r));
                if (cmp.b === '<=' || cmp.b === '>=') { const d = cmp.b === '<=' ? 1 : -1; to = to.k === 'lit' ? int(+to.v + d) : B(d > 0 ? '+' : '-', to, int(1)); }
                const o = { k: 'forrange', var: pyName(name), from, to, body }; if (!up || k !== 1) o.step = int(up ? k : -k); return [o];
            }
            if (/\bcontinue\b/.test(bodyText)) throw new Unsupported('continue in a for loop that has to become a while loop');
            const cond = arith(cmp);
            return [assignS(x.e, from), { k: 'while', cond: truth(cond.e, cond.t), body: body.concat([{ k: 'aug', to: x.e, op: up ? '+' : '-', val: int(k) }]) }];
        }
        function forWords(s, ctx) {
            if (!s.words) throw new Unsupported('for without in');
            const x = variable(s.name), ws = s.words;
            const loop = (iter) => [{ k: 'foreach', var: pyName(s.name), iter, body: block(s.body, { loop: true, fn: ctx.fn }) }];
            const range = (from, to, nn) => { mark(x.key, 'int'); if (nn) (sc ? sc.nonneg : topNonneg).add(s.name); return [{ k: 'forrange', var: pyName(s.name), from, to: to.k === 'lit' ? int(+to.v + 1) : B('+', to, int(1)), body: block(s.body, { loop: true, fn: ctx.fn }) }]; };
            if (ws.length === 1 && ws[0].parts.length === 1) {
                const p = ws[0].parts[0];
                if (p.t === 'all' && p.quoted && !p.star) { const a = variable(p.name); union(x.key, a.key + '[]'); return loop(a.e); }
                const brace = p.t === 'lit' && !p.quoted && /^\{(\d+)\.\.(\d+)\}$/.exec(p.v);
                if (brace && +brace[1] <= +brace[2]) return range(int(+brace[1]), int(+brace[2]), true);
                if (p.t === 'sub') {
                    const sw = subWords(p.src);
                    if (sw[0] && sw[0].raw === 'seq' && !funcs.seq && (sw.length === 2 || sw.length === 3)) { const from = sw.length === 3 ? asInt(single(sw[1], 'assign')) : int(1); return range(from, asInt(single(sw[sw.length - 1], 'assign')), sw.length === 2); }
                }
            }
            const items = ws.map((w) => { const v = single(w, 'list'); if (v.digits) return typeOf(x.key) === 'int' ? int(v.e.v) : v.e; if (v.key) union(x.key, v.key); else mark(x.key, v.t === 'str' ? 'str' : 'int'); return v.e; });
            return loop({ k: 'list', items });
        }
        function readS(s, args, ifsEmpty) {
            let arr = false, i = 0;
            while (args[i] && args[i].raw[0] === '-') { const f = args[i++].raw; if (!/^-[rasp]+$|^-p$/.test(f)) throw new Unsupported('read ' + f); if (f.indexOf('a') >= 0) arr = true; if (f.indexOf('p') >= 0) i++; }
            const names = args.slice(i).map((w) => w.raw); if (!names.length || !names.every((n) => /^[A-Za-z_]\w*$/.test(n))) throw new Unsupported('read without a plain variable');
            const line = C('io.read_line');
            if (arr) { const x = variable(names[0]); return [assignS(x.e, C(typeOf(x.key + '[]') === 'int' ? 'str.split_ints' : 'str.split_ws', line))]; }
            const xs = names.map(variable);
            if (xs.length === 1) return [assignS(xs[0].e, typeOf(xs[0].key) === 'int' ? C('conv.int', line) : ifsEmpty ? line : C('str.strip', line))];
            if (!xs.every((x) => typeOf(x.key) === 'int')) throw new Unsupported('read into several text variables');
            const t = '_fields' + (tmp++);
            return [assignS(NM(t), C('str.split_ints', line))].concat(xs.map((x, j) => assignS(x.e, { k: 'index', o: NM(t), i: int(j) })));
        }
        function assignments(ws, local) {
            const out = [];
            ws.forEach((w) => {
                const a = assignName(w);
                if (!a) { if (local && /^[A-Za-z_]\w*$/.test(w.raw)) return; throw new Unsupported('an assignment before a command'); }
                const x = variable(a.name);
                if (a.value.array) {
                    const k = x.key + '[]';
                    if (a.value.array.length === 1 && a.value.array[0].parts.length === 1 && a.value.array[0].parts[0].t === 'all' && a.value.array[0].parts[0].quoted && !a.append) { const src = variable(a.value.array[0].parts[0].name); union(k, src.key + '[]'); out.push(assignS(x.e, C('list.copy', src.e))); return; }
                    const items = a.value.array.map((z) => store(k, z, 'list'));
                    if (a.append) items.forEach((e) => out.push({ k: 'expr', e: C('list.append', x.e, e) })); else out.push(assignS(x.e, { k: 'list', items }));
                    return;
                }
                if (a.index !== null) { const i = arithOne(a.index), v = store(x.key + '[]', a.value); const to = { k: 'index', o: x.e, i }; out.push(a.append ? null : assignS(to, v)); if (a.append) throw new Unsupported('+= on an array element'); return; }
                if (a.append) { const v = single(a.value, 'assign'); mark(x.key, 'str'); if (typeOf(x.key) === 'int') throw new Unsupported('+= on a number appends text in bash'); out.push(assignS(x.e, C('str.concat', x.e, asStr(v)))); return; }
                const pos = /^"?\$\{?([1-9])\}?"?$/.exec(w.raw.slice(w.raw.indexOf('=') + 1));
                if (pos && sc && sc.params[+pos[1] - 1] === a.name) return; // the parameter itself
                out.push(assignS(x.e, store(x.key, a.value)));
            });
            return out;
        }
        function returnS(s, ctx) {
            if (!ctx.fn) throw new Unsupported('return outside a function');
            const f = ctx.fn, w = s.words[1];
            if (f.capture) { if (w && w.raw !== '0') throw new Unsupported('a failing status from a function used as $( )'); throw new Unsupported('return before any echo in a function used as $( )'); }
            if (w && !/^\d+$/.test(w.raw)) throw new Unsupported('return of a computed status');
            if (f.status) { if (!w) throw new Unsupported('return without a value'); return [{ k: 'ret', val: L('bool', w.raw === '0' ? 'true' : 'false') }]; }
            if (w && w.raw !== '0' && errexit) throw new Unsupported('a failing status under set -e');
            return [{ k: 'ret' }];
        }
        function stmt(s, ctx) {
            if (s.redir && !(s.k === 'cmd' && s.redir.every((r) => /^1?>&2$/.test(r)))) throw new Unsupported('a redirection');
            switch (s.k) {
                case 'func': throw new Unsupported('a function inside a block');
                case 'unsupported': throw new Unsupported('a pipe, subshell, case or background job');
                case 'group': throw new Unsupported('a { } group');
                case 'arith': {
                    if (errexit) throw new Unsupported('(( )) as a statement under set -e stops the script when it is zero');
                    return arithTree(s.expr).map((a) => {
                        if (a.set === undefined) throw new Unsupported('((' + s.expr + '))');
                        const t = a.set, idx = t.idx !== undefined, x = idx ? variable(t.idx) : t.v !== undefined ? variable(t.v) : null;
                        if (!x) throw new Unsupported('((' + s.expr + '))');
                        mark(idx ? x.key + '[]' : x.key, 'int');
                        const to = idx ? { k: 'index', o: x.e, i: arithOne(t.i) } : x.e;
                        if (a.op === '') return assignS(to, asInt(arith(a.val)));
                        if (a.op === '/' || a.op === '%') return assignS(to, asInt(arith({ b: a.op, l: t, r: a.val })));
                        return { k: 'aug', to, op: a.op, val: asInt(arith(a.val)) };
                    });
                }
                case 'test': case 'neg': throw new Unsupported('a test whose result is dropped');
                case 'chain': {
                    if (s.l.k === 'chain' && s.l.op !== s.op) throw new Unsupported('&& and || mixed in one line');
                    const c = condition(s.l); const body = stmt(s.r, Object.assign({}, ctx, { chained: true }));
                    return [{ k: 'if', cond: s.op === '&&' ? c : { k: 'not', e: c }, then: body }];
                }
                case 'if': {
                    const inner = { fn: ctx.fn, loop: ctx.loop, tail: ctx.tail && ctx.last };
                    const make = (j) => { const o = { k: 'if', cond: one(s.clauses[j].cond), then: block(s.clauses[j].body, inner) }; if (j + 1 < s.clauses.length) o.else = [make(j + 1)]; else if (s.els) o.else = block(s.els, inner); return o; };
                    return [make(0)];
                }
                case 'while': {
                    let cond = one(s.cond); if (s.until) cond = { k: 'not', e: cond };
                    return [{ k: 'while', cond, body: block(s.body, { fn: ctx.fn, loop: true }) }];
                }
                case 'for': return s.head !== undefined ? forArith(s, ctx) : forWords(s, ctx);
            }
            const ws = s.words; if (!ws.length) throw new Unsupported('an empty command');
            let w0 = ws[0].raw;
            if (w0 === 'IFS=' && ws[1] && ws[1].raw === 'read') return readS(s, ws.slice(2), true);
            if (w0 === 'set' || w0 === 'shopt') { if (ws.slice(1).every((w) => /^(-[euo]+|pipefail|errexit|nounset)$/.test(w.raw))) return []; throw new Unsupported(s.src); }
            if (w0 === 'export' && ws.length === 2 && /^(LC_ALL|LANG)=/.test(ws[1].raw)) return [];
            if (w0 === 'local' || w0 === 'declare') {
                let rest = ws.slice(1); let isInt = false;
                while (rest[0] && rest[0].raw[0] === '-') { const f = rest.shift().raw; if (f === '-i') isInt = true; else if (f !== '-a' && f !== '-r') throw new Unsupported(w0 + ' ' + f); }
                if (w0 === 'local' && !ctx.fn) throw new Unsupported('local outside a function');
                if (isInt) rest.forEach((w) => { const a = assignName(w); mark(key(a ? a.name : w.raw), 'int'); });
                return assignments(rest, true);
            }
            if (assignName(ws[0])) return assignments(ws, false);
            if (w0 === 'break') { if (ws.length > 1) throw new Unsupported(s.src); return [{ k: 'brk' }]; }
            if (w0 === 'continue') { if (ws.length > 1) throw new Unsupported(s.src); return [{ k: 'cont' }]; }
            if (w0 === ':' || w0 === 'true') return [{ k: 'pass' }];
            if (w0 === 'return') return returnS(s, ctx);
            if (w0 === 'exit') { if (ws[1] && ws[1].raw === '0' && !ctx.fn && !ctx.loop && ctx.last && ctx.top) return []; if (ws[1] && /^[1-9]\d*$/.test(ws[1].raw)) return [{ k: 'raise', val: S('exit ' + ws[1].raw) }]; throw new Unsupported(s.src); }
            if (w0 === 'echo' || w0 === 'printf') {
                if (s.redir) { if (ctx.next && ctx.next.k === 'cmd' && ctx.next.words[0] && ctx.next.words[0].raw === 'exit' && ctx.next.words[1] && ctx.next.words[1].raw !== '0') { const x = output(s, w0); if (x.e) return [{ k: 'raise', val: asStr(x) }]; } throw new Unsupported('writing to standard error'); }
                const x = output(s, w0);
                const f = ctx.fn;
                if (f && f.capture) {
                    const returns = ctx.next && ctx.next.k === 'cmd' && ctx.next.words[0].raw === 'return' && (!ctx.next.words[1] || ctx.next.words[1].raw === '0');
                    if (ctx.loop || ctx.chained || !(returns || (ctx.tail && ctx.last)) || !x.e) throw new Unsupported('output in the middle of a function that is used as $( )');
                    if (x.key) union('ret:' + f.name, x.key); else mark('ret:' + f.name, x.t === 'str' ? (x.digits ? 'int' : 'str') : 'int');
                    if (returns) ctx.next.skip = true;
                    return [{ k: 'ret', val: typeOf('ret:' + f.name) === 'int' ? asInt(x) : asStr(x) }];
                }
                if (x.stmts) return x.stmts;
                return [print(x.e)];
            }
            if (w0 === 'read') return readS(s, ws.slice(1), false);
            const f = funcs[w0];
            if (f) {
                if (f.why) throw new Unsupported(f.why);
                if (f.capture) throw new Unsupported(w0 + ' is used both as $( ) and as a plain command');
                if (f.status && errexit && !ctx.chained) throw new Unsupported('a status function as a plain command under set -e');
                const args = ws.length === 2 && ws[1].raw === '"$@"' && !f.params.length && !ctx.fn ? [] : ws.slice(1);
                return [{ k: 'expr', e: call(f, args) }];
            }
            throw new Unsupported('the command ' + w0);
        }

        // how each function gives its result
        const endsAll = (list, leaf) => {
            const l = list.filter((x) => x.k !== 'comment'); if (!l.length) return false;
            const s = l[l.length - 1];
            if (s.k === 'if') return !!s.els && s.clauses.every((c) => endsAll(c.body, leaf)) && endsAll(s.els, leaf);
            return leaf(s, l[l.length - 2]);
        };
        const isCmd = (s, n) => s && s.k === 'cmd' && s.words[0] && s.words[0].raw === n;
        Object.values(funcs).forEach((f) => {
            const cond = new RegExp('(\\b(if|while|until|elif)\\s+(!\\s+)?' + f.name + '\\b)|(\\b' + f.name + '\\b[^\\n;&|]*(&&|\\|\\|))|((&&|\\|\\|)\\s*' + f.name + '\\b)', 'm');
            const all = [topText].concat(Object.values(funcs).map((g) => words(g.node.body))).join('\n');
            f.status = cond.test(all) && endsAll(f.node.body, (s) => isCmd(s, 'return') && s.words[1] && /^\d+$/.test(s.words[1].raw));
            if (f.leaks.size) f.why = f.name + ' changes the variable ' + [...f.leaks][0] + ' which is shared with other code';
            if (f.capture && !endsAll(f.node.body, (s, before) => isCmd(s, 'echo') || isCmd(s, 'printf') || (isCmd(s, 'return') && (isCmd(before, 'echo') || isCmd(before, 'printf'))))) f.why = f.name + ' is used as $( ) but does not echo on every path';
            if (f.capture) { let changes = false; each(f.node.body, (s) => { if (s.k === 'cmd') s.words.forEach((w) => { const a = assignName(w); if (a && !f.locals.has(a.name)) changes = true; }); if (s.k === 'arith' && /\w+\[[^\]]*\]\s*([-+*/%]?=(?!=)|\+\+|--)/.test(s.expr)) changes = true; }); if (changes) f.why = f.name + ' changes data inside $( ), which is lost there'; }
        });

        const build = () => {
            natives = 0; diags.length = 0; tmp = 0;
            const body = [];
            // one pass over the top level keeps echo/exit pairs together; functions go back where they were
            sc = null; let run = [];
            const flush = () => { if (run.length) body.push(...block(run, { top: true })); run = []; };
            tree.forEach((s) => {
                if (s.k !== 'func') { run.push(s); return; }
                flush();
                const f = funcs[s.name]; sc = { name: f.name, locals: f.locals, params: f.params, nonneg: new Set() };
                let inner = block(s.body, { fn: f, tail: true });
                if (f.why) { natives++; diags.push({ level: 'error', msg: f.why + ' (line ' + s.line + ')' }); inner = [{ k: 'native', lang: 'bash', src: s.src, why: f.why }]; }
                inner = prune(inner);
                const o = { k: 'func', name: pyName(f.name), params: f.params.map((p) => ({ name: pyName(p) })), body: inner.length ? inner : [{ k: 'pass' }], pos: [s.line, 0, s.line, 0] };
                if (s.comments && s.comments.length) o.c = { b: s.comments };
                body.push(o); sc = null;
            });
            flush();
            return body;
        };
        // a return that only closed an echo in a captured function
        const prune = (list) => list.filter((x, j) => !(x.k === 'native' && /^return( 0)?$/.test(x.src) && j && list[j - 1].k === 'ret')).map((x) => { if (x.k === 'if') { x.then = prune(x.then); if (x.else) x.else = prune(x.else); } return x; });
        // types settle over a few passes
        for (let pass = 0; pass < 4; pass++) build();
        const body = build();
        let left = 0; IR.walkStmts(body, (x) => { if (x.k === 'native') left++; });
        natives = left;
        Object.keys(node).forEach((k) => { const r = node[find(k)]; if (r.int && r.str) { const name = k.replace(/^.*:/, ''); const m = name + ' is used both as a number and as text'; if (!diags.some((d) => d.msg === m)) { diags.push({ level: 'error', msg: m }); natives++; } } });
        ir.body = body;
        return { ir, natives, syntax: true, diags };
    }

    return { parse, emit };
});
