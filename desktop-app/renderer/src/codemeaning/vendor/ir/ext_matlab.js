// MATLAB <-> core IR. parse(source) -> { ir, natives, syntax, diags }; emit(preparedIr) -> { code, diags }.
// What cannot be said in the other language is a native statement (parse) or an error diag (emit), never a guess.
// MATLAB counts from 1, its ranges include the end and its arrays are values; the IR is Python-like: from 0, end excluded, lists shared.
// A loop variable read after (or changed inside) its loop gets its value from a counter of the loop's own; if the loop did not run, reading it raises.
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ir_core.js'), require('./ext_rust.js').shared); } else { root.SpeIrMatlab = factory(root.FaIr, root.SpeIrRust.shared); } })(typeof self !== 'undefined' ? self : this, function (IR, X) {
  'use strict';
  const T = IR.T;
  const words = (s) => new Set(s.split(' '));

  // ───── helpers of the emitted MATLAB (parse() knows them again, so code goes there and back)
  const HELPERS = {
    py_float_str: ['function s = py_float_str(x)', 'if isnan(x)', "s = 'nan';", 'return;', 'end', 'if isinf(x)', "s = 'inf';", 'if x < 0', "s = '-inf';", 'end', 'return;', 'end', 'for p = 1:17', "s = sprintf(sprintf('%%.%de', p - 1), x);", 'if str2double(s) == x', 'break;', 'end', 'end', "k = strfind(s, 'e');", 'e = str2double(s(k + 1:end));', 'if e < -4 || e >= 16', 'm = s(1:k - 1);', "if any(m == '.')", "while m(end) == '0'", 'm = m(1:end - 1);', 'end', "if m(end) == '.'", 'm = m(1:end - 1);', 'end', 'end', 's = [m, s(k:end)];', 'else', "s = sprintf(sprintf('%%.%df', max(p - 1 - e, 1)), x);", 'end', 'end'],
    py_bool_str: ['function s = py_bool_str(b)', 'if b', "s = 'True';", 'else', "s = 'False';", 'end', 'end'],
    py_int: ['function v = py_int(s)', 't = strtrim(s);', "if isempty(regexp(t, '^[+-]?\\d+$', 'once'))", "error('invalid literal for int(): %s', s);", 'end', 'v = str2double(t);', 'end'],
    py_split_ws: ['function c = py_split_ws(s)', 't = strtrim(s);', 'if isempty(t)', 'c = cell(1, 0);', 'else', 'c = strsplit(t);', 'end', 'end'],
    py_split_ints: ['function v = py_split_ints(s)', 't = strtrim(s);', 'v = zeros(1, 0);', 'if ~isempty(t)', 'c = strsplit(t);', 'for k = 1:numel(c)', "if isempty(regexp(c{k}, '^[+-]?\\d+$', 'once'))", "error('invalid literal for int(): %s', c{k});", 'end', 'v(k) = str2double(c{k});', 'end', 'end', 'end'],
    py_floordiv: ['function q = py_floordiv(a, b)', 'if b == 0', "error('division by zero');", 'end', 'q = floor(a / b);', 'end'],
    py_mod: ['function r = py_mod(a, b)', 'if b == 0', "error('modulo by zero');", 'end', 'r = mod(a, b);', 'end'],
    py_div: ['function q = py_div(a, b)', 'if b == 0', "error('division by zero');", 'end', 'q = a / b;', 'end'],
    py_sqrt: ['function r = py_sqrt(x)', 'if x < 0', "error('math domain error');", 'end', 'r = sqrt(x);', 'end'],
    py_round: ['function r = py_round(x)', 'r = round(x);', 'if abs(x - fix(x)) == 0.5', 'r = 2 * round(x / 2);', 'end', 'end'],
    py_min: ['function r = py_min(a)', 'if isempty(a)', "error('min() of an empty list');", 'end', 'r = min(a);', 'end'],
    py_max: ['function r = py_max(a)', 'if isempty(a)', "error('max() of an empty list');", 'end', 'r = max(a);', 'end'],
    py_index: ['function k = py_index(a, x)', 'if iscell(a)', 'k = find(strcmp(x, a), 1) - 1;', 'else', 'k = find(a == x, 1) - 1;', 'end', 'if isempty(k)', "error('value is not in list');", 'end', 'end'],
    py_slice: ['function r = py_slice(a, i, j)', 'n = numel(a);', 'if i < 0', 'i = max(i + n, 0);', 'end', 'if j < 0', 'j = max(j + n, 0);', 'end', 'r = a(min(i, n) + 1:min(j, n));', 'end'],
    py_insert: ['function a = py_insert(a, i, x)', 'if i < 0', "error('negative insert position');", 'end', 'k = min(i, numel(a));', 'if iscell(a)', 'a = [a(1:k), {x}, a(k + 1:end)];', 'else', 'a = [a(1:k), x, a(k + 1:end)];', 'end', 'end'],
    // a set is a containers.Map whose keys are its elements (a handle, so shared as in Python)
    py_set: ['function s = py_set(kind)', "s = containers.Map('KeyType', kind, 'ValueType', 'any');", 'end'],
    py_set_add: ['function py_set_add(s, x)', 's(x) = true;', 'end'],
    py_set_remove: ['function py_set_remove(s, x)', 'if ~isKey(s, x)', "error('KeyError');", 'end', 'remove(s, x);', 'end'],
    py_set_discard: ['function py_set_discard(s, x)', 'if isKey(s, x)', 'remove(s, x);', 'end', 'end'],
    py_set_has: ['function r = py_set_has(s, x)', 'r = isKey(s, x);', 'end'],
    py_set_len: ['function n = py_set_len(s)', 'n = double(s.Count);', 'end'],
    py_get: ['function v = py_get(d, k, other)', 'if isKey(d, k)', 'v = d(k);', 'else', 'v = other;', 'end', 'end'],
    py_streq: ['function r = py_streq(a, b)', 'r = numel(a) == numel(b) && all(a == b);', 'end'],
    py_strhas: ['function r = py_strhas(s, t)', 'r = isempty(t) || ~isempty(strfind(s, t));', 'end'],
    py_find: ['function k = py_find(s, t)', 'if isempty(t)', 'k = 0;', 'return;', 'end', 'p = strfind(s, t);', 'if isempty(p)', 'k = -1;', 'else', 'k = p(1) - 1;', 'end', 'end'],
    py_at: ['function v = py_at(a, i)', 'if iscell(a)', 'v = a{i + 1};', 'else', 'v = a(i + 1);', 'end', 'end'],
    // an ordered dictionary: a map of two, the containers.Map of the values and the cell of the keys in the order they came in (a handle, so shared as in Python)
    py_dict: ['function d = py_dict(m, ks, vs)', "d = containers.Map({'m', 'k'}, {m, cell(1, 0)}, 'UniformValues', false);", 'for i = 1:numel(ks)', 'py_dset(d, ks{i}, vs{i});', 'end', 'end'],
    py_dmap: ['function m = py_dmap(d)', "m = d('m');", 'end'],
    py_dset: ['function py_dset(d, k, v)', "m = d('m');", 'if ~isKey(m, k)', "ks = d('k');", 'ks{end + 1} = k;', "d('k') = ks;", 'end', 'm(k) = v;', 'end'],
    py_dget: ['function v = py_dget(d, k)', "m = d('m');", 'v = m(k);', 'end'],
    py_ddel: ['function py_ddel(d, k)', "m = d('m');", 'remove(m, k);', "ks = d('k');", 'rest = cell(1, 0);', 'for i = 1:numel(ks)', 'if ~isequal(ks{i}, k)', 'rest{end + 1} = ks{i};', 'end', 'end', "d('k') = rest;", 'end'],
    py_dkeys: ['function ks = py_dkeys(d)', "ks = d('k');", 'end'],
    py_ord: ['function n = py_ord(c)', 'if numel(c) ~= 1', "error('ord() expects one character');", 'end', 'n = double(c);', 'end'],
    py_split: ['function c = py_split(s, sep)', 'if isempty(sep)', "error('empty separator');", 'end', "c = strsplit(s, strrep(sep, '\\', '\\\\'), 'CollapseDelimiters', false);", 'end']
  };
  const norm = (lines) => lines.map((l) => l.trim()).filter((l) => l && l[0] !== '%').join('\n');

  const KEYWORDS = words('break case catch classdef continue else elseif end for function global if otherwise parfor persistent return spmd switch try while');
  const BUILTINS = words('abs all any arrayfun cell cell2mat ceil char containers disp double error false find fix fliplr floor fprintf gcd input isempty isinf iscell isKey isnan isstrprop keys lower max mean min mod nargin numel ones randi regexp remove repmat round sort sprintf sqrt str2double strcmp strfind strjoin strrep strsplit strtrim sum true upper zeros length size startsWith endsWith num2str isequal');

  // ══════════ emit
  function emit(ir0) {
    const ir = IR.keepLoopVars(ir0, { prefix: 'fa_' }).ir, diags = [], used = new Set(), out = [];
    // sorted(d.keys()) is what keys() of a containers.Map gives
    X.sortedKeys(ir);
    // containers.Map keeps its keys sorted: a program that walks a dictionary in Python's order gets one with the list of keys beside it
    const ordered = X.walksDicts(ir);
    const bad = (msg, n) => { diags.push({ level: 'error', msg: msg + (n && n.pos ? ' (line ' + n.pos[0] + ')' : ''), pos: n && n.pos }); };
    const funcs = {}; IR.funcs(ir).forEach((f) => { funcs[f.name] = f; });
    const ids = new Map(), taken = new Set();
    function id(name) {
      if (ids.has(name)) { return ids.get(name); }
      let s = String(name).replace(/[^A-Za-z0-9_]/g, (c) => 'u' + c.charCodeAt(0).toString(16));
      if (!/^[A-Za-z]/.test(s)) { s = 'v' + s.replace(/^_+/, '_'); }
      if (KEYWORDS.has(s) || BUILTINS.has(s) || HELPERS[s]) { s += '_v'; }
      s = s.slice(0, 60); while (taken.has(s)) { s += '_'; }
      taken.add(s); ids.set(name, s); return s;
    }
    const help = (n) => { used.add(n); return n; };
    let env = {}, mixed = new Set(), mixedRet = new Set();
    function tyOf(e) {
      if (!e) { return T.unknown; }
      if (e.k === 'name' && env[e.v] && env[e.v].t !== 'unknown') { return env[e.v]; }
      if (e.ty && e.ty.t !== 'unknown') { return e.ty; }
      // the shared inference reads a dictionary before it has seen what is put into it
      if (e.k === 'call' && e.op === 'dict.get_default') { const v = elemOfDict(e.args[0]); return v.t !== 'unknown' ? v : tyOf(e.args[2]); }
      if (e.k === 'index') { const o = tyOf(e.o); return o.t === 'dict' ? o.a[1] : o.t === 'list' ? o.a[0] : o.t === 'str' ? T.str : T.unknown; }
      if (e.k === 'bin') { const a = tyOf(e.l), b = tyOf(e.r); return a.t === 'unknown' || b.t === 'unknown' ? T.unknown : IR.tyJoin(a, b); }
      return T.unknown;
    }
    const elemOfDict = (d) => { const t = tyOf(d); return (t.t === 'dict' && t.a[1]) || T.unknown; };
    const elem = (t) => (t && t.t === 'list' && t.a[0]) || T.unknown;
    const isCell = (t) => t.t === 'list' && ['str', 'list', 'dict', 'any', 'set', 'tuple'].indexOf(elem(t).t) >= 0;
    const isNum = (t) => t.t === 'int' || t.t === 'float' || t.t === 'bool';
    const lit = (e) => (e && e.k === 'lit' && e.t === 'int' ? +e.v : e && e.k === 'un' && e.op === '-' && e.e.k === 'lit' && e.e.t === 'int' ? -e.e.v : null);
    const A = (s) => ({ s, p: 20 });
    const wrap = (x, min) => (x.p < min ? '(' + x.s + ')' : x.s);
    const mstr = (s) => (/[\x00-\x1f\x7f]/.test(s) ? "sprintf('" + s.replace(/\\/g, '\\\\').replace(/%/g, '%%').replace(/'/g, "''").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/[\x00-\x1f\x7f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16)) + "')" : "'" + s.replace(/'/g, "''") + "'");
    function delim(e) { // strsplit and strjoin read escapes in the delimiter
      if (!e || e.k !== 'lit' || e.t !== 'str') { bad('the separator of split/join has to be a literal text', e); return "''"; }
      return mstr(e.v.replace(/\\/g, '\\\\'));
    }
    function plus(x, k) { // x + k, folded
      const v = lit(x); if (v != null) { return A(String(v + k)); }
      if (x.k === 'bin' && (x.op === '+' || x.op === '-') && lit(x.r) != null) { const c = (x.op === '+' ? lit(x.r) : -lit(x.r)) + k, l = ex(x.l); return c === 0 ? l : { s: wrap(l, 7) + (c > 0 ? ' + ' : ' - ') + Math.abs(c), p: 7 }; }
      const a = ex(x); return { s: wrap(a, 7) + (k < 0 ? ' - ' : ' + ') + Math.abs(k), p: 7 };
    }
    const fn = (name, args) => A(name + '(' + args.map((a) => ex(a).s).join(', ') + ')');
    function mapNew(t) {
      if (ordered) { const m = plainMap(t); return A(help('py_dict') + '(' + m.s + ', {}, {})'); }
      return plainMap(t);
    }
    // py_dict calls the others, and py_dmap is what reading goes through
    const dmap = (d) => (ordered ? help('py_dmap') + '(' + ex(d).s + ')' : ex(d).s);
    function dput(d, k, v) { help('py_dset'); return 'py_dset(' + ex(d).s + ', ' + ex(k).s + ', ' + v + ')'; }
    function plainMap(t) {
      const k = t.a && t.a[0];
      if (!k || ['int', 'str'].indexOf(k.t) < 0) { bad('dictionary keys have to be all integers or all texts (found ' + IR.tyStr(k) + ')'); }
      return A("containers.Map('KeyType', '" + (k && k.t === 'str' ? 'char' : 'double') + "', 'ValueType', 'any')");
    }
    function emptyList(t) { return A(isCell(t) ? 'cell(1, 0)' : elem(t).t === 'bool' ? 'false(1, 0)' : 'zeros(1, 0)'); }
    function toStr(x, n) {
      const t = tyOf(x);
      if ((x.k === 'name' && mixed.has(x.v)) || (x.k === 'call' && x.fn && mixedRet.has(x.fn))) { bad('a value that is sometimes an integer and sometimes not cannot be printed the way Python does', n); }
      if (t.t === 'str') { return ex(x); }
      if (t.t === 'int') { return A("sprintf('%d', " + ex(x).s + ')'); }
      if (t.t === 'float') { return fn(help('py_float_str'), [x]); }
      if (t.t === 'bool') { return fn(help('py_bool_str'), [x]); }
      bad('cannot turn a ' + IR.tyStr(t) + ' into text', n); return A("''");
    }
    function indexText(o, i, n) { // an element of o, as MATLAB writes it (also a target)
      const t = tyOf(o), base = ex(o).s;
      const plain = o.k === 'name' || (o.k === 'index' && isCell(tyOf(o.o)) && (o.o.k === 'name' || o.o.k === 'index'));
      if (t.t === 'dict') { if (!plain) { bad('a dictionary inside another container cannot be indexed', n); } return base + '(' + ex(i).s + ')'; }
      if (t.t !== 'list' && t.t !== 'str') { bad('indexing a value of unknown type ' + IR.tyStr(t), n); }
      if (lit(i) != null && lit(i) < 0) { bad('negative index', n); }
      if (!plain) { return null; }
      const k = plus(i, 1).s; return isCell(t) ? base + '{' + k + '}' : base + '(' + k + ')';
    }
    function ex(e) {
      switch (e.k) {
        case 'lit':
          if (e.t === 'bool') { return A(e.v === 'true' ? 'true' : 'false'); }
          if (e.t === 'str') { return A(mstr(e.v)); }
          if (e.t === 'int') { if (Math.abs(Number(e.v)) > Number.MAX_SAFE_INTEGER) { bad('the integer ' + e.v + ' does not fit a double', e); } return A(String(Number(e.v))); }
          if (e.t === 'float') { return A(e.v); }
          bad('None has no MATLAB counterpart', e); return A('[]');
        case 'name':
          if (!(e.v in env)) { bad('the name ' + e.v + ' is not a local variable (MATLAB functions see no globals or function values)', e); }
          return A(id(e.v));
        case 'bin': {
          const a = tyOf(e.l), b = tyOf(e.r);
          if (e.op === '+' && (a.t === 'str' && b.t === 'str')) { return A('[' + ex(e.l).s + ', ' + ex(e.r).s + ']'); }
          if (e.op === '+' && a.t === 'list' && b.t === 'list') { if (isCell(a) !== isCell(b) && elem(a).t !== 'unknown' && elem(b).t !== 'unknown') { bad('lists of different element kinds are added', e); } return A('[' + ex(e.l).s + ', ' + ex(e.r).s + ']'); }
          if (!isNum(a) || !isNum(b)) { bad('the operator ' + e.op + ' on ' + IR.tyStr(a) + ' and ' + IR.tyStr(b), e); }
          if (['+', '-', '*', '**'].indexOf(e.op) >= 0) {
            const op = e.op === '**' ? '^' : e.op, p = op === '^' ? 10 : op === '*' ? 8 : 7, l = ex(e.l), r = ex(e.r);
            return { s: wrap(l, op === '^' ? 11 : p) + (op === '^' ? '^' : ' ' + op + ' ') + wrap(r, op === '^' ? 11 : p + 1), p };
          }
          if (e.op === '/') { return div(e.l, e.r); }
          if (e.op === '//') { return lit(e.r) ? A('floor(' + div(e.l, e.r).s + ')') : fn(help('py_floordiv'), [e.l, e.r]); }
          if (e.op === '%') { return lit(e.r) ? fn('mod', [e.l, e.r]) : fn(help('py_mod'), [e.l, e.r]); }
          bad('bit operators are not supported', e); return A('0');
        }
        case 'un': { if (e.op === '~') { bad('bit operators are not supported', e); } return { s: e.op + wrap(ex(e.e), 9), p: 9 }; }
        case 'not': return { s: '~' + wrap(ex(e.e), 9), p: 9 };
        case 'logic': {
          if (tyOf(e.l).t !== 'bool' || tyOf(e.r).t !== 'bool') { bad('"' + e.op + '" used for its value, not as a condition', e); }
          const p = e.op === 'and' ? 2 : 1, l = ex(e.l), r = ex(e.r);
          return { s: wrap(l, p) + (p === 2 ? ' && ' : ' || ') + wrap(r, p + 1), p };
        }
        case 'cmp': {
          const a = tyOf(e.l), b = tyOf(e.r), eq = e.op === '==', ne = e.op === '!=';
          if (['==', '!=', '<', '<=', '>', '>='].indexOf(e.op) < 0) { bad('the comparison ' + e.op, e); return A('false'); }
          if (a.t === 'str' && b.t === 'str' && (eq || ne)) {
            const empty = (x) => x.k === 'lit' && x.v === '', text = (x) => x.k === 'lit' && x.t === 'str';
            const s = empty(e.r) ? fn('isempty', [e.l]).s : empty(e.l) ? fn('isempty', [e.r]).s : text(e.l) || text(e.r) ? fn('strcmp', [e.l, e.r]).s : fn(help('py_streq'), [e.l, e.r]).s;
            return ne ? { s: '~' + s, p: 9 } : A(s);
          }
          if (a.t === 'list' && b.t === 'list' && (eq || ne)) { const s = fn('isequal', [e.l, e.r]).s; return ne ? { s: '~' + s, p: 9 } : A(s); }
          const one = (x) => (x.k === 'lit' && x.t === 'str' && x.v.length === 1) || (x.k === 'index' && tyOf(x.o).t === 'str');
          if (!(isNum(a) && isNum(b)) && !(one(e.l) && one(e.r))) { bad('comparing ' + IR.tyStr(a) + ' with ' + IR.tyStr(b), e); }
          const l = ex(e.l), r = ex(e.r); return { s: wrap(l, 6) + ' ' + (ne ? '~=' : e.op) + ' ' + wrap(r, 6), p: 5 };
        }
        case 'list': {
          const t = tyOf(e); if (!e.items.length) { return emptyList(t); }
          if (elem(t).t === 'any') { bad('a list of mixed types', e); }
          const s = e.items.map((x) => ex(x).s).join(', '); return A(isCell(t) ? '{' + s + '}' : '[' + s + ']');
        }
        case 'dict': {
          const t = tyOf(e); if (!e.items.length) { return mapNew(t); }
          const empty = plainMap(t);
          if (ordered) { help('py_dset'); return A(help('py_dict') + '(' + empty.s + ', {' + e.items.map((p) => ex(p[0]).s).join(', ') + '}, {' + e.items.map((p) => ex(p[1]).s).join(', ') + '})'); }
          return A('containers.Map({' + e.items.map((p) => ex(p[0]).s).join(', ') + '}, {' + e.items.map((p) => ex(p[1]).s).join(', ') + "}, 'UniformValues', false)");
        }
        case 'index': {
          if (ordered && tyOf(e.o).t === 'dict') { return fn(help('py_dget'), [e.o, e.i]); }
          const s = indexText(e.o, e.i, e); if (s != null) { return A(s); }
          return fn(help('py_at'), [e.o, e.i]);
        }
        case 'cond': bad('a conditional expression is only supported as the whole value of an assignment or return', e); return A('0');
        case 'call': return e.fn ? userCall(e) : opCall(e);
        case 'native': if (e.lang === 'matlab') { return { s: e.src, p: 0 }; } bad('code of ' + e.lang + ' that has no common form: ' + e.src, e); return A('[]');
        default: bad('unknown expression ' + e.k, e); return A('[]');
      }
    }
    function div(l, r) { if (lit(r)) { return { s: wrap(ex(l), 8) + ' / ' + wrap(ex(r), 9), p: 8 }; } return fn(help('py_div'), [l, r]); }
    function emptySet(t) {
      const el = t && t.t === 'set' ? t.a[0] : T.unknown;
      if (el.t !== 'int' && el.t !== 'str') { bad('the element type of this set is not known'); }
      return A(help('py_set') + "('" + (el.t === 'str' ? 'char' : 'double') + "')");
    }
    function userCall(e) {
      if (e.fn === 'set' && !(e.args || []).length && !funcs.set) { return emptySet(e.ty); }
      const f = funcs[e.fn];
      if (!f) { bad('the function ' + e.fn + ' is not defined in this program', e); return A('[]'); }
      if ((e.args || []).length > f.params.length) { bad('too many arguments for ' + e.fn, e); }
      return A(id(e.fn) + '(' + (e.args || []).map((a) => ex(a).s).join(', ') + ')');
    }
    function opCall(e) {
      const a = e.args || [], t0 = a.length ? tyOf(a[0]) : T.unknown;
      const one = (name) => fn(name, [a[0]]);
      switch (e.op) {
        case 'io.read_line': return A("input('', 's')");
        case 'conv.str': return toStr(a[0], e);
        case 'conv.int': if (t0.t === 'str') { return one(help('py_int')); } if (t0.t === 'float') { return one('fix'); } if (t0.t === 'bool') { return one('double'); } if (t0.t !== 'int') { bad('int() of ' + IR.tyStr(t0), e); } return ex(a[0]);
        case 'conv.float': if (t0.t === 'str') { return one('str2double'); } if (t0.t === 'bool') { return one('double'); } if (!isNum(t0)) { bad('float() of ' + IR.tyStr(t0), e); } return ex(a[0]);
        case 'num.abs': return one('abs');
        case 'num.min': case 'num.max': if (!a.every((x) => isNum(tyOf(x)))) { bad(e.op + ' of non-numbers', e); } return fn(e.op.slice(4), a);
        case 'list.min': case 'list.max': if (t0.t !== 'list' || isCell(t0)) { bad(e.op + ' needs a list of numbers', e); } return one(help('py_' + e.op.slice(5)));
        case 'list.sum': if (t0.t !== 'list' || isCell(t0)) { bad('sum needs a list of numbers', e); } return one('sum');
        case 'int.floordiv': return ex({ k: 'bin', op: '//', l: a[0], r: a[1], pos: e.pos });
        case 'int.mod': return ex({ k: 'bin', op: '%', l: a[0], r: a[1], pos: e.pos });
        case 'num.div': return div(a[0], a[1]);
        case 'int.pow': if (lit(a[1]) != null && lit(a[1]) < 0) { bad('a negative integer exponent', e); } return ex({ k: 'bin', op: '**', l: a[0], r: a[1], pos: e.pos });
        case 'math.sqrt': return one(help('py_sqrt'));
        case 'math.floor': return one('floor');
        case 'math.ceil': return one('ceil');
        case 'math.gcd': return fn('gcd', a);
        case 'num.round': return one(help('py_round'));
        case 'fmt.fixed': { const d = lit(a[1]); return A('sprintf(' + (d != null ? "'%." + d + "f'" : "sprintf('%%.%df', " + ex(a[1]).s + ')') + ', ' + ex(a[0]).s + ')'); }
        case 'rand.randint': return A('randi([' + ex(a[0]).s + ', ' + ex(a[1]).s + '])');
        case 'dict.keys': { if (!ordered || t0.t !== 'dict') { bad('the keys of ' + IR.tyStr(t0), e); } const s = help('py_dkeys') + '(' + ex(a[0]).s + ')', k = t0.a && t0.a[0]; return A(k && k.t === 'str' ? s : 'cell2mat(' + s + ')'); }
        case 'coll.len': if (t0.t === 'set') { return one(help('py_set_len')); } if (ordered && t0.t === 'dict') { return A('numel(' + help('py_dkeys') + '(' + ex(a[0]).s + '))'); } return t0.t === 'dict' ? A((a[0].k === 'name' ? ex(a[0]).s + '.Count' : 'length(' + ex(a[0]).s + ')')) : one('numel');
        case 'coll.contains':
          if (t0.t === 'set') { return fn(help('py_set_has'), a); }
          if (t0.t === 'dict') { return A('isKey(' + dmap(a[0]) + ', ' + ex(a[1]).s + ')'); }
          if (t0.t === 'str') { return fn(help('py_strhas'), a); }
          if (t0.t === 'list' && elem(t0).t === 'str') { return A('any(strcmp(' + ex(a[1]).s + ', ' + ex(a[0]).s + '))'); }
          if (t0.t === 'list' && !isCell(t0)) { return A('any(' + ex(a[0]).s + ' == ' + wrap(ex(a[1]), 6) + ')'); }
          bad('"in" on ' + IR.tyStr(t0), e); return A('false');
        case 'list.filled': {
          const tv = tyOf(a[0]), n = lit(a[1]) != null && lit(a[1]) >= 0 ? String(lit(a[1])) : 'max(' + ex(a[1]).s + ', 0)';
          return A('repmat(' + (isNum(tv) ? ex(a[0]).s : '{' + ex(a[0]).s + '}') + ', 1, ' + n + ')');
        }
        case 'list.sorted': return one('sort');
        case 'list.copy': return ex(a[0]);
        case 'list.index_of': if (['int', 'float', 'bool', 'str', 'unknown'].indexOf(elem(t0).t) < 0) { bad('searching a list of ' + IR.tyStr(elem(t0)), e); } return fn(help('py_index'), a);
        case 'list.slice': case 'str.slice': return fn(help('py_slice'), a);
        case 'list.get': case 'str.char_at': return ex({ k: 'index', o: a[0], i: a[1], ty: e.ty, pos: e.pos });
        case 'str.concat': return A('[' + ex(a[0]).s + ', ' + ex(a[1]).s + ']');
        case 'str.repeat': return A('repmat(' + ex(a[0]).s + ', 1, max(' + ex(a[1]).s + ', 0))');
        case 'str.strip': return one('strtrim');
        case 'str.upper': return one('upper');
        case 'str.lower': return one('lower');
        case 'str.split_ws': return one(help('py_split_ws'));
        case 'str.split_ints': return one(help('py_split_ints'));
        case 'str.split_sep': if (a[1].k !== 'lit') { return fn(help('py_split'), a); } return A('strsplit(' + ex(a[0]).s + ', ' + delim(a[1]) + ", 'CollapseDelimiters', false)");
        case 'str.join': if (elem(tyOf(a[1])).t !== 'str' && elem(tyOf(a[1])).t !== 'unknown') { bad('join needs a list of texts', e); } return A('strjoin(' + ex(a[1]).s + ', ' + delim(a[0]) + ')');
        case 'str.join_num': if (elem(tyOf(a[1])).t !== 'int') { bad('only integer lists can be joined with map(str, ...)', e); } return A("strjoin(arrayfun(@(v) sprintf('%d', v), " + ex(a[1]).s + ", 'UniformOutput', false), " + delim(a[0]) + ')');
        case 'str.replace': if (a[1].k === 'lit' && a[1].v === '') { bad('replacing the empty text', e); } return fn('strrep', a);
        case 'str.startswith': return fn('startsWith', a);
        case 'str.endswith': return fn('endsWith', a);
        case 'str.find': return fn(help('py_find'), a);
        case 'str.is_digit': { const s = ex(a[0]).s; return { s: '~isempty(' + s + ') && all(isstrprop(' + s + ", 'digit'))", p: 2 }; }
        case 'str.char_code': return one(help('py_ord'));
        case 'str.from_code': return one('char');
        case 'dict.get': return ex({ k: 'index', o: a[0], i: a[1], ty: e.ty, pos: e.pos });
        case 'dict.get_default': return A(help('py_get') + '(' + dmap(a[0]) + ', ' + ex(a[1]).s + ', ' + ex(a[2]).s + ')');
        case 'dict.sorted_keys': { const s = 'keys(' + dmap(a[0]) + ')', k = t0.a && t0.a[0]; return A(k && k.t === 'str' ? s : 'cell2mat(' + s + ')'); }
        default: bad('the operation ' + e.op + ' has no MATLAB counterpart here', e); return A('[]');
      }
    }

    // [result, a, b] = f(x, a, b): the lists the function changes are handed back to the names they came from
    function several(first, e) {
      const names = inout[e.fn].map((i) => { const a = e.args[i]; return a && a.k === 'name' ? id(a.v) : '~'; });
      return '[' + [first].concat(names).join(', ') + '] = ' + userCall(e).s;
    }
    // ---- statements
    const ind = (d) => '    '.repeat(d);
    const rooted = (e) => { while (e && (e.k === 'index' || (e.k === 'call' && (e.op === 'list.get' || e.op === 'dict.get')))) { e = e.k === 'index' ? e.o : e.args[0]; } return e && e.k === 'name' ? e.v : null; };
    let cur = null, tmp = 0;
    function block(body, d) { (body || []).forEach((s) => stmt(s, d)); }
    function value(e, d, write) { // write(text of the value); a conditional becomes an if
      if (e.k === 'cond') { out.push(ind(d) + 'if ' + ex(e.c).s); value(e.a, d + 1, write); out.push(ind(d) + 'else'); value(e.b, d + 1, write); out.push(ind(d) + 'end'); return; }
      if (e.k === 'call' && e.op === 'list.pop') { const name = lvalue(e.args[0]); write(name + (isCell(tyOf(e.args[0])) ? '{end}' : '(end)')); out.push(ind(d) + name + '(end) = [];'); return; }
      write(ex(e).s);
    }
    function lvalue(e) {
      if (e.k === 'name') { return ex(e).s; }
      if (e.k === 'index') { const s = indexText(e.o, e.i, e); if (s != null) { lvalue(e.o); return s; } }
      bad('this cannot be changed in place', e); return 'unsupported';
    }
    function stmt(s, d) {
      const I = ind(d), post = s.c && s.c.a ? ' % ' + s.c.a : '', put = (t) => out.push(I + t + post);
      if (s.c && s.c.sp) { out.push(''); }
      ((s.c && s.c.b) || []).forEach((t) => out.push(I + '% ' + t));
      switch (s.k) {
        case 'comment': out.push(I + '% ' + s.s); return;
        case 'pass': if (post) { out.push(I + post.trim()); } return;
        case 'declare': return;
        case 'import': if (!/^\s*(from\s+typing\s+import|import\s+(math|sys|random|time)\b)/.test(s.src)) { bad('import cannot be carried over: ' + s.src, s); } return;
        case 'assign': {
          if (selfCopy(s)) { return; } // MATLAB hands arrays over as copies
          if (s.to.k === 'name') {
            const name = id(s.to.v), t = env[s.to.v] || T.unknown;
            if (s.val.k === 'call' && s.val.fn && inout[s.val.fn]) { put(several(name, s.val) + ';'); return; }
            if (s.val.k === 'list' && !s.val.items.length) { put(name + ' = ' + emptyList(t).s + ';'); return; }
            if (s.val.k === 'dict' && !s.val.items.length) { put(name + ' = ' + mapNew(t).s + ';'); return; }
            if (s.val.k === 'call' && s.val.fn === 'set' && !s.val.args.length && !funcs.set) { put(name + ' = ' + emptySet(t).s + ';'); return; }
            value(s.val, d, (v) => out.push(ind(d + (s.val.k === 'cond' ? 1 : 0)) + name + ' = ' + v + ';' + post));
            return;
          }
          if (ordered && s.to.k === 'index' && tyOf(s.to.o).t === 'dict') { value(s.val, d, (v) => put(dput(s.to.o, s.to.i, v) + ';')); return; }
          const target = lvalue(s.to); value(s.val, d, (v) => put(target + ' = ' + v + ';')); return;
        }
        case 'aug': {
          if (ordered && s.to.k === 'index' && tyOf(s.to.o).t === 'dict') { put(dput(s.to.o, s.to.i, ex({ k: 'bin', op: s.op, l: s.to, r: s.val, ty: s.to.ty, pos: s.pos }).s) + ';'); return; }
          const t = lvalue(s.to); put(t + ' = ' + ex({ k: 'bin', op: s.op, l: s.to, r: s.val, ty: s.to.ty, pos: s.pos }).s + ';'); return;
        }
        case 'expr': {
          const e = s.e;
          if (e.k === 'call' && e.op) {
            const a = e.args;
            if (e.op === 'io.print_line') {
              const x = a[0];
              if (x.k === 'call' && x.op === 'conv.str' && tyOf(x.args[0]).t === 'int' && !mixed.has(x.args[0].v) && !mixedRet.has(x.args[0].fn)) { put("fprintf('%d\\n', " + ex(x.args[0]).s + ');'); return; }
              if (tyOf(x).t === 'int' && !(x.k === 'name' && mixed.has(x.v)) && !mixedRet.has(x.fn)) { put("fprintf('%d\\n', " + ex(x).s + ');'); return; }
              put("fprintf('%s\\n', " + toStr(x, e).s + ');'); return;
            }
            if (['list.append', 'list.pop', 'list.insert', 'list.sort', 'list.reverse'].indexOf(e.op) >= 0) {
              const name = lvalue(a[0]), t = tyOf(a[0]);
              if (e.op === 'list.append') { if (!isCell(t) && !isNum(tyOf(a[1]))) { bad('appending ' + IR.tyStr(tyOf(a[1])) + ' to ' + IR.tyStr(t), e); } put(name + (isCell(t) ? '{end + 1}' : '(end + 1)') + ' = ' + ex(a[1]).s + ';'); } else if (e.op === 'list.pop') { put(name + '(end) = [];'); } else if (e.op === 'list.insert') { put(name + ' = ' + help('py_insert') + '(' + name + ', ' + ex(a[1]).s + ', ' + ex(a[2]).s + ');'); } else { put(name + ' = ' + (e.op === 'list.sort' ? 'sort' : 'fliplr') + '(' + name + ');'); }
              return;
            }
            if (ordered && e.op === 'dict.put') { put(dput(a[0], a[1], ex(a[2]).s) + ';'); return; }
            if (ordered && e.op === 'dict.delete') { put(help('py_ddel') + '(' + ex(a[0]).s + ', ' + ex(a[1]).s + ');'); return; }
            if (e.op === 'dict.put') { put(lvalue({ k: 'index', o: a[0], i: a[1] }) + ' = ' + ex(a[2]).s + ';'); return; }
            if (e.op === 'dict.delete') { put('remove(' + ex(a[0]).s + ', ' + ex(a[1]).s + ');'); return; }
            if (/^set\./.test(e.op)) { put(help('py_set_' + e.op.slice(4)) + '(' + ex(a[0]).s + ', ' + ex(a[1]).s + ');'); return; }
            if (e.op === 'io.write') { put("fprintf('%s', " + toStr(a[0], e).s + ');'); return; }
          }
          if (e.k === 'call' && e.fn && inout[e.fn]) { put(several('~', e) + ';'); return; }
          if (e.k === 'call') { put(ex(e).s + ';'); return; }
          if (e.k === 'lit' && e.t === 'str') { return; }
          if (e.k === 'native') { nativeStmt({ lang: e.lang, src: e.src, pos: e.pos }, d); return; }
          bad('a statement without effect', s); return;
        }
        case 'if': {
          out.push(I + 'if ' + ex(s.cond).s + post); block(s.then, d + 1); let c = s;
          while (c.else && c.else.length === 1 && c.else[0].k === 'if' && !(c.else[0].c && c.else[0].c.b)) { c = c.else[0]; out.push(I + 'elseif ' + ex(c.cond).s + (c.c && c.c.a ? ' % ' + c.c.a : '')); block(c.then, d + 1); }
          if (c.else && c.else.length) { out.push(I + 'else'); block(c.else, d + 1); }
          out.push(I + 'end'); return;
        }
        case 'while': out.push(I + 'while ' + ex(s.cond).s + post); block(s.body, d + 1); out.push(I + 'end'); return;
        case 'forrange': {
          const step = s.step ? lit(s.step) : 1;
          if (!step) { bad('the step of a range has to be a constant', s); }
          [s.from, s.to].forEach((x) => { if (tyOf(x).t !== 'int') { bad('range() over ' + IR.tyStr(tyOf(x)), s); } });
          out.push(I + 'for ' + id(s.var) + ' = ' + wrap(ex(s.from), 7) + (step === 1 ? ':' : ':' + step + ':') + wrap(plus(s.to, step > 0 ? -1 : 1), 7) + post);
          block(s.body, d + 1); out.push(I + 'end'); return;
        }
        case 'foreach': {
          let t = tyOf(s.iter), seq = s.iter;
          if (ordered && t.t === 'dict') {
            const root = rooted(s.iter);
            IR.walkStmts(s.body, (x) => { if ((x.k === 'assign' && x.to.k === 'index' && rooted(x.to) === root && !(x.to.i.k === 'name' && x.to.i.v === s.var)) || (x.k === 'expr' && x.e.op && /^dict\.(put|delete)$/.test(x.e.op) && rooted(x.e.args[0]) === root)) { bad('the dictionary may change size while it is iterated', s); } });
            seq = { k: 'call', op: 'dict.keys', args: [s.iter], ty: IR.list(t.a[0]) }; t = seq.ty;
          }
          if (t.t !== 'list' && t.t !== 'str') { bad('a loop over ' + IR.tyStr(t) + ' (a set keeps no order MATLAB can follow)', s); }
          const it = ex(seq).s;
          if (isCell(t)) { const c = id(s.var + '_c' + (tmp++)); out.push(I + 'for ' + c + ' = ' + it + post); out.push(ind(d + 1) + id(s.var) + ' = ' + c + '{1};'); } else { out.push(I + 'for ' + id(s.var) + ' = ' + it + post); }
          block(s.body, d + 1); out.push(I + 'end'); return;
        }
        case 'brk': put('break;'); return;
        case 'cont': put('continue;'); return;
        case 'ret': {
          if (!cur) { bad('return outside of a function', s); return; }
          if (cur.out) { if (!s.val) { bad('a function that returns a value also returns nothing', s); return; } value(s.val, d, (v) => out.push(ind(d + (s.val.k === 'cond' ? 1 : 0)) + cur.out + ' = ' + v + ';' + post)); } else if (s.val && !(s.val.k === 'lit' && s.val.t === 'none')) { bad('a value is returned by a function without a result', s); }
          out.push(I + 'return;'); return;
        }
        case 'raise': put('error(' + (s.val ? "'%s', " + toStr(s.val, s).s : "'error'") + ');'); return;
        case 'native': nativeStmt(s, d); return;
        case 'func': bad('a function inside a function or block', s); return;
        default: bad('unknown statement ' + s.k, s);
      }
    }
    function nativeStmt(s, d) {
      if (s.lang === 'matlab') { s.src.split('\n').forEach((l) => out.push(ind(d) + l)); return; }
      bad('a statement of ' + s.lang + ' has no common form: ' + String(s.src).split('\n')[0], s);
      String(s.src).split('\n').forEach((l) => out.push(ind(d) + '% NOT CONVERTED: ' + l));
    }

    // ---- MATLAB copies arrays, Python shares lists: where that could show, say so
    const CHANGES = words('list.append list.pop list.insert list.sort list.reverse');
    function changed(body) {
      const set = new Set();
      IR.walkStmts(body, (s) => { if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'index') { set.add(rooted(s.to)); } if (s.k === 'aug' && s.to.k === 'name' && env[s.to.v] && env[s.to.v].t === 'list') { set.add(s.to.v); } });
      IR.eachExpr(body, (e) => { if (e.k === 'call' && e.op && CHANGES.has(e.op)) { set.add(rooted(e.args[0])); } });
      set.delete(null); return set;
    }
    const readNames = (x, into) => { IR.walkExpr(x, (n) => { if (n.k === 'name') { into.push(n.v); } }); return into; };
    const paramChanged = {}, returned = {}, inout = {};
    const selfCopy = (s) => s.k === 'assign' && s.to.k === 'name' && s.val.k === 'call' && s.val.op === 'list.copy' && s.val.args[0].k === 'name' && s.val.args[0].v === s.to.v;
    IR.funcs(ir).forEach((f) => {
      env = f.locals || {}; const c = changed(f.body);
      const own = new Set(f.body.filter(selfCopy).map((s) => s.to.v)); // a copy of its own first: the caller's list stays
      paramChanged[f.name] = f.params.map((p) => c.has(p.name) && !own.has(p.name) && ['dict', 'set'].indexOf(((f.locals || {})[p.name] || p.ty || T.unknown).t) < 0); // a containers.Map is a handle: nothing to hand back
      const r = [];
      IR.walkStmts(f.body, (s) => { if (s.k === 'ret' && s.val && s.val.k === 'name') { r.push(s.val.v); } });
      returned[f.name] = f.params.map((p) => !own.has(p.name) && r.indexOf(p.name) >= 0 && (p.ty || T.unknown).t === 'list');
    });
    // handing a parameter on to a function that changes it changes it here too
    for (let again = true; again;) {
      again = false;
      IR.funcs(ir).forEach((f) => { IR.eachExpr(f.body, (e) => { if (e.k !== 'call' || !e.fn || !paramChanged[e.fn]) { return; } (e.args || []).forEach((a, i) => { const j = f.params.findIndex((p) => p.name === rooted(a)); if (paramChanged[e.fn][i] && j >= 0 && !paramChanged[f.name][j] && ((f.locals || {})[f.params[j].name] || T.unknown).t !== 'dict') { paramChanged[f.name][j] = true; again = true; } }); }); });
    }
    const SF = ['to', 'val', 'e', 'cond', 'from', 'step', 'iter'];
    const units = IR.funcs(ir).concat([{ body: ir.body.filter((s) => s.k !== 'func'), params: [] }]);
    // a list that a function changes and its caller looks at again has to come back as one more result
    units.forEach((f) => {
      const free = X.movable(f), own = new Set((f.params || []).map((p) => p.name));
      IR.walkStmts(f.body, (s) => { SF.forEach((k) => { if (!s[k]) { return; } IR.walkExpr(s[k], (e) => {
        if (e.k !== 'call' || !e.fn || !paramChanged[e.fn]) { return; }
        (e.args || []).forEach((a, i) => {
          if (!paramChanged[e.fn][i] || !a || a.k !== 'name') { return; }
          if (own.has(a.v) || !free.dead(s, a.v)) { (inout[e.fn] = inout[e.fn] || new Set()).add(i); }
        });
      }); }); });
    });
    Object.keys(inout).forEach((n) => { inout[n] = [...inout[n]].sort((a, b) => a - b); const f = funcs[n]; inout[n].forEach((i) => { IR.walkStmts(f.body, (s) => { if (s.k === 'assign' && s.to.k === 'name' && s.to.v === f.params[i].name) { bad('the function ' + n + ' both changes the list it was given and gives its name a new one', s); } }); }); });
    // a pop or a handing-back call inside a larger expression happens first, in a statement of its own
    let temps = 0;
    function hoist(body, f) {
      const out2 = [];
      (body || []).forEach((s) => {
        const pre = [], seen = {};
        SF.forEach((k) => { if (s[k]) { IR.walkExpr(s[k], (e) => { if (e.k === 'name') { seen[e.v] = (seen[e.v] || 0) + 1; } }); } });
        const visit = (e, top, sometimes) => {
          if (!e || typeof e !== 'object' || !e.k) { return e; }
          ['l', 'r', 'e', 'o', 'i', 'c', 'a', 'b'].forEach((k) => { if (e[k] && typeof e[k] === 'object' && e[k].k) { e[k] = visit(e[k], false, sometimes || (e.k === 'logic' && k === 'r') || (e.k === 'cond' && k !== 'c')); } });
          if (e.args) { e.args = e.args.map((x) => visit(x, false, sometimes)); }
          if (e.items) { e.items = e.k === 'dict' ? e.items.map((p) => [visit(p[0], false, sometimes), visit(p[1], false, sometimes)]) : e.items.map((x) => visit(x, false, sometimes)); }
          const pops = e.k === 'call' && e.op === 'list.pop', back = e.k === 'call' && e.fn && inout[e.fn];
          if ((!pops && !back) || top) { return e; }
          const lists = (pops ? [e.args[0]] : inout[e.fn].map((i) => e.args[i])).filter((a) => a && a.k === 'name');
          if (sometimes || s.k === 'while') { bad('a list is changed by a call that does not always run, or runs again and again', s); return e; }
          if (lists.some((a) => seen[a.v] > 1)) { bad('a list is changed and read in the same statement', s); return e; }
          const t = 'fa_t' + (++temps), ty = e.ty || (e.fn && funcs[e.fn].ret) || T.unknown;
          if (f.locals) { f.locals[t] = ty; }
          pre.push({ k: 'assign', to: { k: 'name', v: t, ty }, val: e, pos: s.pos });
          return { k: 'name', v: t, ty };
        };
        // the whole statement may stay as it is: x = pop(), x = f(a) with x not among a, f(a) on its own
        const direct = (e) => e && e.k === 'call' && (e.op === 'list.pop' || (e.fn && inout[e.fn]));
        SF.forEach((k) => {
          if (!s[k] || typeof s[k] !== 'object') { return; }
          let top = false;
          if (direct(s[k])) { top = (s.k === 'expr') || (s.k === 'assign' && k === 'val' && s.to.k === 'name' && !(s.val.args || []).some((a) => a.k === 'name' && a.v === s.to.v)); }
          s[k] = visit(s[k], top, false);
        });
        ['then', 'else', 'body'].forEach((k) => { if (s[k]) { s[k] = hoist(s[k], f); } });
        if (pre.length && s.c) { pre[0].c = s.c; delete s.c; }
        out2.push(...pre, s);
      });
      return out2;
    }
    // d[k].append(x) and d[k][i] = x: MATLAB cannot change an array inside a map, so it is taken out, changed and put back
    function through(body, f) {
      const out2 = [];
      (body || []).forEach((s) => {
        ['then', 'else', 'body'].forEach((k) => { if (s[k]) { s[k] = through(s[k], f); } });
        const holder = s.k === 'expr' && s.e.k === 'call' && s.e.op && CHANGES.has(s.e.op) ? s.e.args : (s.k === 'assign' || s.k === 'aug') && s.to.k === 'index' ? [s.to.o] : null;
        const at = holder && holder[0];
        if (!at || at.k !== 'index' || !at.o.ty || at.o.ty.t !== 'dict' || at.o.k !== 'name' || (at.i.k !== 'name' && at.i.k !== 'lit')) { out2.push(s); return; }
        const t = 'fa_e' + (++temps), ty = at.ty || at.o.ty.a[1], held = { k: 'name', v: t, ty };
        if (f.locals) { f.locals[t] = ty; }
        if (s.k === 'expr') { s.e.args[0] = held; } else { s.to.o = held; }
        out2.push({ k: 'assign', to: held, val: at, writeback: true, pos: s.pos }, s, { k: 'assign', to: IR.clone(at), val: held, writeback: true, pos: s.pos });
      });
      return out2;
    }
    IR.funcs(ir).forEach((f) => { f.locals = f.locals || {}; f.body = through(hoist(f.body, f), f); });
    { const top = { locals: (ir.locals = ir.locals || {}) }; const rest = through(hoist(ir.body.filter((s) => s.k !== 'func'), top), top); ir.body = IR.funcs(ir).concat(rest); }
    function shared(body, params) {
      const flat = [], free = X.movable({ body, params: params || [] });
      const changedBy = (list) => { const set = changed(list); IR.walkStmts(list, (s) => { SF.forEach((k) => { if (s[k]) { IR.walkExpr(s[k], (e) => { if (e.k === 'call' && e.fn && paramChanged[e.fn]) { (e.args || []).forEach((a, i) => { if (paramChanged[e.fn][i] && rooted(a)) { set.add(rooted(a)); } }); } }); } }); }); return set; };
      const ch = changedBy(body);
      (function walk(list) { (list || []).forEach((s) => { flat.push(s); if (s.k !== 'func') { walk(s.body); walk(s.then); walk(s.else); } }); })(body);
      const refs = (v) => v && env[v] && env[v].t === 'list';
      const msg = (v, n) => bad('the list "' + v + '" is shared and then changed; MATLAB arrays are copied, so the result would differ', n);
      const source = (e) => (e && (e.k === 'name' || e.k === 'index') && tyOf(e).t === 'list' ? rooted(e) : null);
      flat.forEach((s) => {
        if (s.writeback) { return; }
        if (s.k === 'assign') {
          const y = source(s.val), x = rooted(s.to);
          if (y && (ch.has(y) || ch.has(x)) && !free(s, y)) { msg(y, s); }
          if (s.val.k === 'call' && s.val.fn && returned[s.val.fn]) { s.val.args.forEach((a, i) => { const v = source(a); if (returned[s.val.fn][i] && v && v !== x && (ch.has(x) || ch.has(v)) && !free(s, v)) { msg(v, s); } }); }
          if (s.val.k === 'call' && s.val.op === 'list.filled' && tyOf(s.val.args[0]).t === 'list' && ch.has(x)) { msg(x, s); }
        }
        if (s.k === 'foreach') { const it = source(s.iter); if (it && changedBy(s.body).has(it)) { msg(it, s); } if (refs(s.var) && ch.has(s.var)) { msg(s.var, s); } }
        SF.forEach((k) => {
          if (!s[k]) { return; }
          IR.walkExpr(s[k], (e) => {
            let put = [];
            if (e.k === 'list') { put = e.items; } else if (e.k === 'dict') { put = e.items.map((p) => p[1]); } else if (e.k === 'call' && (e.op === 'list.append' || e.op === 'list.insert' || e.op === 'dict.put')) { put = e.args.slice(1); }
            put.forEach((a) => { const v = source(a); if (v && ch.has(v) && !free(s, v)) { msg(v, s); } });
            if (e.k !== 'call' || !e.fn || !paramChanged[e.fn]) { return; }
            (e.args || []).forEach((a, i) => {
              const v = source(a); if (!paramChanged[e.fn][i] || !v) { return; }
              // the same list twice in one call, or a changed element of another list, cannot be handed back
              if (e.args.filter((b) => source(b) === v).length > 1) { msg(v, s); }
              if (a.k !== 'name' && !free.dead(s, v)) { msg(v, s); }
            });
          });
        });
      });
    }
    function mixing(f) { // names that hold an integer at one time and a float at another
      const m = new Set();
      IR.walkStmts(f.body, (s) => { if (s.k === 'assign' && s.to.k === 'name' && (env[s.to.v] || T.unknown).t === 'float' && s.val.ty && s.val.ty.t === 'int') { m.add(s.to.v); } });
      return m;
    }
    IR.funcs(ir).forEach((f) => { if (f.ret && f.ret.t === 'float') { IR.walkStmts(f.body, (s) => { if (s.k === 'ret' && s.val && s.val.ty && s.val.ty.t === 'int') { mixedRet.add(f.name); } }); } });

    function locals(names, body) { const e = Object.assign({}, names); IR.walkStmts(body, (s) => { if (s.k === 'assign' && s.to.k === 'name' && !(s.to.v in e)) { e[s.to.v] = s.to.ty || T.unknown; } if (s.k === 'declare' && !(s.name in e)) { e[s.name] = s.ty || T.unknown; } if ((s.k === 'forrange' || s.k === 'foreach') && !(s.var in e)) { e[s.var] = s.k === 'forrange' ? T.int : elem(e[s.iter.v] || s.iter.ty || T.unknown); if (s.k === 'foreach' && (s.iter.ty || {}).t === 'str') { e[s.var] = T.str; } } }); return e; }

    IR.funcs(ir).forEach((f) => { id(f.name); });
    const script = ir.body.filter((s) => s.k !== 'func');
    env = locals(ir.locals || {}, script); cur = null; mixed = mixing({ body: script }); shared(script); block(script, 0);
    if (ir.entry) { out.push(id(ir.entry) + '();'); }
    IR.funcs(ir).forEach((f) => {
      const names = {}; f.params.forEach((p) => { names[p.name] = (f.locals && f.locals[p.name]) || p.ty || T.unknown; });
      env = locals(Object.assign({}, f.locals, names), f.body); mixed = mixing(f); shared(f.body, f.params);
      let result = !!(f.ret && f.ret.t !== 'void'); cur = { out: null };
      if (result) { let r = 'result'; while (r in env || funcs[r]) { r += '_'; } cur.out = id(r); }
      const back = inout[f.name] ? inout[f.name].map((i) => id(f.params[i].name)) : [];
      const results = back.length ? '[' + [result ? cur.out : 'fa_none'].concat(back).join(', ') + '] = ' : result ? cur.out + ' = ' : '';
      out.push('');
      ((f.c && f.c.b) || []).forEach((t) => out.push('% ' + t));
      out.push('function ' + results + id(f.name) + '(' + f.params.map((p) => id(p.name)).join(', ') + ')' + (f.c && f.c.a ? ' % ' + f.c.a : ''));
      if (f.doc) { f.doc.split('\n').forEach((l) => out.push('    % ' + l.trim())); }
      f.params.forEach((p, i) => { if (p.def) { if (p.def.k === 'list' || p.def.k === 'dict') { bad('a mutable default value', f); } out.push('    if nargin < ' + (i + 1), '        ' + id(p.name) + ' = ' + ex(p.def).s + ';', '    end'); } });
      if (back.length && !result) { out.push('    fa_none = [];'); }
      const at = out.length; block(f.body, 1);
      const last = f.body[f.body.length - 1];
      if (last && last.k === 'ret' && out.length > at && out[out.length - 1].trim() === 'return;') { out.pop(); }
      out.push('end');
    });
    Object.keys(HELPERS).forEach((n) => { if (used.has(n)) { out.push(''); let d = 0; HELPERS[n].forEach((l) => { if (/^(end|else)\b/.test(l)) { d--; } out.push(ind(d) + l); if (/^(function|if|for|while|else)\b/.test(l)) { d++; } }); } });
    return { code: out.join('\n').replace(/^\n+/, '') + '\n', diags };
  }

  // ══════════ parse: text -> tokens -> tree -> IR
  function Syntax(msg, line) { this.message = msg; this.line = line; }
  function Unsupported(why) { this.message = why; }
  const no = (why) => { throw new Unsupported(why); };

  function lex(src) {
    const t = [], stack = [], comments = {}; let i = 0, line = 1, sp = false, m;
    const add = (k, v, x) => { t.push(Object.assign({ k, v, line, sp }, x)); sp = false; };
    const inMat = () => stack.length && stack[stack.length - 1] !== '(';
    const lineStart = () => /(^|\n)[ \t]*$/.test(src.slice(Math.max(0, i - 200), i));
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\ufeff') { sp = true; i++; continue; }
      if (src.startsWith('...', i)) { while (i < src.length && src[i] !== '\n') { i++; } i++; line++; sp = true; continue; }
      if (c === '%' || c === '#') {
        let e = src.indexOf('\n', i); e = e < 0 ? src.length : e;
        if (/^[%#]\{\s*$/.test(src.slice(i, e)) && lineStart()) {
          const close = /\n[ \t]*[%#]\}[ \t\r]*(?=\n|$)/g; close.lastIndex = i; const end = close.exec(src);
          if (!end) { throw new Syntax('a block comment is not closed', line); }
          const stop = end.index + end[0].length; src.slice(i, stop).split('\n').slice(1, -1).forEach((l, n) => { comments[line + n + 1] = { s: l.trim(), alone: true }; });
          line += src.slice(i, stop).split('\n').length - 1; i = stop; continue;
        }
        comments[line] = { s: src.slice(i, e).replace(/^[%#]+ ?/, '').trim(), alone: lineStart() }; i = e; continue;
      }
      if (c === '\n') { if (inMat()) { add(';', ';', { nl: true }); } else if (!stack.length) { add('nl', '\n'); } i++; line++; continue; }
      if ((m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(src.slice(i, i + 100)))) {
        let s = m[0]; if (/\.$/.test(s) && /[*\/\\^']/.test(src[i + s.length] || '')) { s = s.slice(0, -1); }
        i += s.length; if (/[A-Za-z_]/.test(src[i] || '')) { throw new Syntax('invalid number', line); }
        add('num', s); continue;
      }
      if ((m = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 200)))) {
        const prev = t[t.length - 1]; i += m[0].length;
        add(KEYWORDS.has(m[0]) && !(prev && prev.k === '.') && !(m[0] === 'end' && stack.length) ? 'kw' : 'id', m[0]); continue;
      }
      if (c === '"' || c === "'") {
        const p = t[t.length - 1];
        if (c === "'" && p && (['num', 'id', ')', ']', '}', "'", 'str'].indexOf(p.k) >= 0) && !(sp && inMat())) { add("'", "'"); i++; continue; }
        let j = i + 1, v = '';
        for (;;) { if (j >= src.length || src[j] === '\n') { throw new Syntax('a text is not closed', line); } if (src[j] === c) { if (src[j + 1] !== c) { break; } j++; } v += src[j++]; }
        add('str', v, { dq: c === '"' }); i = j + 1; continue;
      }
      m = /^(\.\*|\.\/|\.\\|\.\^|\.'|==|~=|<=|>=|&&|\|\||[-+*\/\\^<>=&|~!:;,()\[\]{}@.])/.exec(src.slice(i, i + 2));
      if (!m) { throw new Syntax('invalid character ' + c, line); }
      const s = m[0]; i += s.length;
      if (s === '(' || s === '[' || s === '{') { stack.push(s); } else if (s === ')' || s === ']' || s === '}') { const o = stack.pop(); if (!o || '([{'.indexOf(o) !== ')]}'.indexOf(s)) { throw new Syntax('brackets do not match', line); } }
      add(s, s, { sa: /[ \t]/.test(src[i] || '') });
    }
    if (stack.length) { throw new Syntax('a bracket is not closed', line); }
    add('nl', '\n'); add('eof', ''); return { t, comments };
  }

  function tree(src) {
    const L = lex(src), t = L.t; let p = 0, mat = 0;
    const is = (k) => t[p].k === k, kw = (w) => t[p].k === 'kw' && t[p].v === w;
    const need = (k) => { if (t[p].k !== k) { throw new Syntax('expected ' + k + ' but found ' + (t[p].v || t[p].k), t[p].line); } return t[p++]; };
    const binary = (next, ops) => () => { let a = next(); for (;;) { const k = t[p]; if (ops.indexOf(k.k) < 0 || (mat && k.sp && !k.sa && (k.k === '+' || k.k === '-'))) { return a; } p++; a = { t: 'bin', op: k.k, a, b: next() }; } };
    function primary() {
      const k = t[p];
      if (k.k === 'num') { p++; return { t: 'num', v: k.v }; }
      if (k.k === 'str') { p++; return { t: 'str', v: k.v, dq: k.dq }; }
      if (k.k === 'id') { p++; return { t: 'id', n: k.v }; }
      if (k.k === '(') { p++; const was = mat; mat = 0; const a = expr(); mat = was; need(')'); return { t: 'par', a }; }
      if (k.k === '[' || k.k === '{') {
        p++; mat++; const close = k.k === '[' ? ']' : '}', rows = []; let row = [];
        while (!is(close)) { if (is(';')) { p++; if (row.length) { rows.push(row); } row = []; } else if (is(',')) { p++; } else if (is('~') && (t[p + 1].k === ',' || t[p + 1].k === ']')) { p++; row.push({ t: 'tilde' }); } else { row.push(expr()); } }
        p++; mat--; if (row.length) { rows.push(row); } return { t: k.k === '[' ? 'mat' : 'cell', rows };
      }
      if (k.k === '@') { p++; if (is('(')) { p++; while (!is(')')) { p++; if (is('eof')) { throw new Syntax('@( is not closed', k.line); } } p++; const was = mat; mat = 0; expr(); mat = was; } else { need('id'); } return { t: 'fh', at: k }; }
      if (k.k === ':') { p++; return { t: 'colon' }; }
      throw new Syntax('unexpected ' + (k.v || k.k), k.line);
    }
    function args(close) { const a = [], was = mat; mat = 0; while (!is(close)) { if (is(':') && (t[p + 1].k === ',' || t[p + 1].k === close)) { p++; a.push({ t: 'colon' }); } else { a.push(expr()); } if (is(',')) { p++; } else if (!is(close)) { need(close); } } p++; mat = was; return a; }
    function postfix() {
      let a = primary();
      for (;;) {
        const k = t[p];
        if (mat && k.sp && (k.k === '(' || k.k === '{')) { return a; }
        if (k.k === '(' || k.k === '{') { p++; a = { t: 'idx', k: k.k, o: a, a: args(k.k === '(' ? ')' : '}') }; } else if (k.k === '.' && t[p + 1].k === 'id') { p++; a = { t: 'field', o: a, f: t[p++].v }; } else if (k.k === "'" || k.k === ".'") { p++; a = { t: 'post', a }; } else { return a; }
      }
    }
    function power() { let a = postfix(); while (is('^') || is('.^')) { const op = t[p++].k; const sign = is('-') || is('~') || is('+') ? t[p++].k : null; let b = postfix(); if (sign) { b = { t: 'un', op: sign, a: b }; } a = { t: 'bin', op, a, b }; } return a; }
    function unary() { if (is('-') || is('+') || is('~') || is('!')) { const op = t[p++].k; return { t: 'un', op: op === '!' ? '~' : op, a: unary() }; } return power(); }
    const mul = binary(unary, ['*', '/', '\\', '.*', './', '.\\']), add = binary(mul, ['+', '-']);
    function range() { const a = add(); if (!is(':') || t[p + 1].k === ')' || t[p + 1].k === ',') { return a; } p++; const b = add(); if (is(':')) { p++; return { t: 'range', a, s: b, b: add() }; } return { t: 'range', a, s: null, b }; }
    const cmp = binary(range, ['==', '~=', '<', '<=', '>', '>=']), and1 = binary(cmp, ['&']), or1 = binary(and1, ['|']), and2 = binary(or1, ['&&']), expr = binary(and2, ['||']);
    const skip = () => { while (is('nl') || is(';') || is(',')) { p++; } };
    function block(stops) { const l = []; for (;;) { skip(); if (is('eof') || (t[p].k === 'kw' && stops.indexOf(t[p].v) >= 0)) { return l; } l.push(statement()); } }
    const end = () => { if (!kw('end')) { throw new Syntax('"end" is missing', t[p].line); } return t[p++].line; };
    const finish = (s) => { s.to = t[p - 1].line; return s; };
    function statement() {
      const k = t[p], s = { line: k.line };
      if (k.k === 'kw') {
        p++;
        switch (k.v) {
          case 'if': {
            s.t = 'if'; s.c = []; s.e = null; let c = expr(), line = k.line;
            for (;;) { const b = block(['end', 'else', 'elseif']); s.c.push({ c, b, line }); if (kw('elseif')) { line = t[p].line; p++; c = expr(); continue; } if (kw('else')) { p++; s.e = block(['end']); } end(); return finish(s); }
          }
          case 'while': s.t = 'while'; s.c = expr(); s.b = block(['end']); end(); return finish(s);
          case 'for': { s.t = 'for'; const par = is('('); if (par) { p++; } s.v = need('id').v; need('='); s.e = expr(); if (par) { need(')'); } s.b = block(['end']); end(); return finish(s); }
          case 'switch': {
            s.t = 'switch'; s.e = expr(); s.c = []; s.o = null; skip();
            while (kw('case') || kw('otherwise')) { if (t[p++].v === 'case') { const c = expr(); s.c.push({ c, b: block(['case', 'otherwise', 'end']) }); } else { s.o = block(['case', 'otherwise', 'end']); } }
            end(); return finish(s);
          }
          case 'try': { s.t = 'other'; block(['catch', 'end']); if (kw('catch')) { p++; block(['end']); } end(); return finish(s); }
          case 'break': case 'continue': case 'return': s.t = k.v; return finish(s);
          case 'global': case 'persistent': s.t = 'other'; while (is('id')) { p++; } return finish(s);
          case 'function': {
            s.t = 'func'; s.o = [];
            if (is('[')) { p++; while (!is(']')) { if (is(',')) { p++; } else { s.o.push(need('id').v); } } p++; need('='); s.n = need('id').v; } else { s.n = need('id').v; if (is('=')) { p++; s.o = [s.n]; s.n = need('id').v; } }
            s.p = []; if (is('(')) { p++; while (!is(')')) { if (is(',')) { p++; } else if (is('~')) { p++; s.p.push('unused' + s.p.length); } else { s.p.push(need('id').v); } } p++; }
            s.b = block(closed ? ['end'] : ['function']); if (closed) { end(); } return finish(s);
          }
          case 'classdef': throw new Syntax('classdef is not supported', k.line);
          default: throw new Syntax('"' + k.v + '" does not belong here', k.line);
        }
      }
      if (k.k === 'id' && /^(hold|format|close|clear|clc|warning|more|pkg|disp)$/.test(k.v) && t[p + 1].k === 'id' && t[p + 1].sp) { s.t = 'other'; s.cmd = k.v; while (!is('nl') && !is(';') && !is(',')) { p++; } return finish(s); }
      const a = expr();
      if (is('=')) { p++; s.t = 'set'; s.l = a.t === 'mat' ? a.rows[0] || [] : [a]; s.r = expr(); } else { s.t = 'do'; s.e = a; }
      s.quiet = is(';');
      if (!is(';') && !is(',') && !is('nl') && !is('eof')) { throw new Syntax('unexpected ' + t[p].v, t[p].line); }
      return finish(s);
    }
    const opens = t.filter((k) => k.k === 'kw' && /^(if|while|for|parfor|switch|try|function)$/.test(k.v)).length;
    const closed = opens === t.filter((k) => k.k === 'kw' && k.v === 'end').length;
    const body = block([]); return { body, comments: L.comments };
  }

  // ---- tree -> IR
  const lit = (ty, v) => ({ k: 'lit', t: ty, v: String(v), ty: T[ty] });
  const num = (v) => lit('int', v), str = (v) => lit('str', v);
  const name = (v, ty) => ({ k: 'name', v, ty });
  const op = (o, args, ty) => ({ k: 'call', op: o, args, ty: ty || T.unknown });
  const bin = (o, l, r, ty) => ({ k: 'bin', op: o, l, r, ty });
  const cmp = (o, l, r) => ({ k: 'cmp', op: o, l, r, ty: T.bool });
  const ucall = (f, args, ty) => ({ k: 'call', fn: f, args, ty: ty || T.unknown });
  const isLit = (e) => (e.k === 'lit' && e.t === 'int' ? +e.v : e.k === 'un' && e.op === '-' && e.e.k === 'lit' && e.e.t === 'int' ? -e.e.v : null);
  function shift(e, k) { // e + k, folded
    const v = isLit(e); if (v != null) { return v + k < 0 ? { k: 'un', op: '-', e: num(-(v + k)), ty: T.int } : num(v + k); }
    if (e.k === 'bin' && (e.op === '+' || e.op === '-') && isLit(e.r) != null) { const c = (e.op === '+' ? isLit(e.r) : -isLit(e.r)) + k; return c === 0 ? e.l : bin(c > 0 ? '+' : '-', e.l, num(Math.abs(c)), e.ty); }
    return bin(k < 0 ? '-' : '+', e, num(Math.abs(k)), e.ty);
  }
  const PYNAMES = words('False None True and as assert async await class def del elif except finally from global import in is lambda nonlocal not or pass raise try with yield abs all any bool chr dict enumerate filter float int len list map max min open ord pow print range reversed round set sorted str sum tuple type zip math input');
  const rename = (n) => (PYNAMES.has(n) ? n + '_' : n);
  const isNumTy = (t) => t.t === 'int' || t.t === 'float' || t.t === 'bool';
  const numTy = (a, b) => (a.t === 'float' || b.t === 'float' ? T.float : a.t === 'unknown' || b.t === 'unknown' ? T.unknown : T.int);
  const join = (a, b) => IR.tyJoin(a || T.unknown, b || T.unknown);

  // functions the generated IR needs to behave as MATLAB does
  function support(which) {
    const v = name('x', T.float), ret = (e) => ({ k: 'ret', val: e }), raise = (m) => ({ k: 'raise', val: str(m) });
    const whole = cmp('==', v, op('math.floor', [v], T.int)), asInt = op('conv.str', [op('conv.int', [v], T.int)], T.str);
    const f = (n, params, r, body) => ({ k: 'func', name: n, params, ret: r, body });
    const p = [{ name: 'x', ty: T.float }];
    if (which === 'matlab_int') { return f(which, p, T.str, [{ k: 'if', cond: { k: 'not', e: whole }, then: [raise('%d of a number that is not whole')] }, ret(asInt)]); }
    if (which === 'matlab_round') { return f(which, p, T.int, [{ k: 'if', cond: cmp('<', v, num(0)), then: [ret({ k: 'un', op: '-', e: op('math.floor', [bin('+', { k: 'un', op: '-', e: v }, lit('float', '0.5'), T.float)], T.int) })] }, ret(op('math.floor', [bin('+', v, lit('float', '0.5'), T.float)], T.int))]); }
    if (which === 'matlab_strsplit') { const r = name('r', IR.list(T.str)); return f(which, [{ name: 's', ty: T.str }], IR.list(T.str), [{ k: 'assign', to: r, val: op('str.split_ws', [name('s', T.str)], IR.list(T.str)) }, { k: 'if', cond: cmp('==', op('coll.len', [r], T.int), num(0)), then: [ret({ k: 'list', items: [str('')] })] }, ret(r)]); }
    // disp of a number, with the blanks the command window puts before it
    const s = name('s', T.str), w = name('w', T.int);
    const pad = () => ret(op('str.concat', [op('str.repeat', [str(' '), w], T.str), s], T.str));
    const set = (to, val) => ({ k: 'assign', to, val }), len = op('coll.len', [s], T.int), a = op('num.abs', [v], T.float);
    return f('matlab_disp', p, T.str, [
      { k: 'if', cond: whole, then: [set(s, asInt), set(w, op('num.max', [bin('-', num(6), len, T.int), num(3)], T.int)), { k: 'if', cond: cmp('>=', a, num(1000)), then: [set(w, op('num.max', [bin('-', num(12), len, T.int), num(3)], T.int))] }, pad()] },
      { k: 'if', cond: { k: 'logic', op: 'or', l: cmp('>=', a, num(1000)), r: cmp('<=', a, lit('float', '0.001')) }, then: [raise('disp of this number is not reproduced')] },
      set(s, op('fmt.fixed', [v, num(4)], T.str)), set(w, num(4)),
      { k: 'if', cond: cmp('>=', a, num(10)), then: [set(w, num(3))] }, { k: 'if', cond: cmp('>=', a, num(100)), then: [set(w, num(2))] },
      { k: 'if', cond: cmp('<', v, num(0)), then: [set(w, bin('-', w, num(1), T.int))] }, pad()]);
  }

  function parse(source) {
    const src = String(source).replace(/\r\n/g, '\n'), lines = src.split('\n'), diags = [];
    const fail = (msg, line) => { diags.push({ level: 'error', msg: msg + ' (line ' + line + ')', pos: [line, 0, line, 0] }); return { ir: IR.mod({ src: { lang: 'matlab' } }), natives: 0, syntax: false, diags }; };
    let T0;
    try { T0 = tree(src); } catch (e) { if (e instanceof Syntax) { return fail(e.message, e.line); } if (e instanceof RangeError) { return fail('nested too deeply', 1); } throw e; }

    const defs = {}, known = {}; // functions of the file; helpers emit() wrote, known again
    T0.body.filter((s) => s.t === 'func').forEach((s) => {
      if (HELPERS[s.n] && norm(lines.slice(s.line - 1, s.to)) === norm(HELPERS[s.n])) { known[s.n] = true; return; }
      if (defs[s.n]) { diags.push({ level: 'error', msg: 'the function ' + s.n + ' is there twice' }); }
      defs[s.n] = { node: s, params: s.p.map(() => T.unknown), ret: T.unknown, multi: s.o.length > 1 || s.p.some((x) => x === 'varargin') };
      // [result, a] = f(x, a): lists the function changes and hands back, as emit() writes them
      const back = s.o.slice(1).map((o) => s.p.indexOf(o));
      if (back.length && back.every((i) => i >= 0) && s.p.indexOf(s.o[0]) < 0 && !s.p.some((x) => x === 'varargin')) { defs[s.n].multi = false; defs[s.n].inout = back; }
    });
    let early = false, natives = 0, need = new Set(), env = {}, fnNow = null, changedSet = new Set(), tmpN = 0, prior = {}, scriptVars = {};

    // ---- expressions: -> IR node with ty
    const isVar = (n) => Object.prototype.hasOwnProperty.call(env, n);
    const helperCall = (n, args, ty) => { need.add(n); return ucall(n, args, ty); };
    const strip = (e) => (e.t === 'par' ? strip(e.a) : e);
    const text = (e) => { const x = ex(e); if (x.ty.t !== 'str') { no('a text is expected'); } return x; };
    const number = (e, end) => { const x = ex(e, end); if (!isNumTy(x.ty) && x.ty.t !== 'unknown') { no('arithmetic on ' + IR.tyStr(x.ty) + ' (element by element operations are not in the common form)'); } return x; };
    const truth = (e, end) => { const x = ex(e, end); if (x.ty.t !== 'bool' && x.ty.t !== 'int' && x.ty.t !== 'float' && x.ty.t !== 'unknown') { no('a condition on ' + IR.tyStr(x.ty)); } return x; };
    const oneChar = (x) => (x.k === 'lit' && x.t === 'str' && x.v.length === 1) || (x.k === 'index' && x.o.ty.t === 'str');
    const vector = (x) => { if (x.ty.t !== 'list') { no('a list is expected'); } return x; };
    const elemTy = (t) => (t.t === 'list' ? t.a[0] : t.t === 'str' ? T.str : T.unknown);

    function ex(e, end) {
      switch (e.t) {
        case 'num': return /[.eE]/.test(e.v) ? lit('float', e.v) : num(e.v.replace(/^0+(?=\d)/, ''));
        case 'str': if (e.dq) { no('string objects ("...") are not char arrays'); } return str(e.v);
        case 'par': return ex(e.a, end);
        case 'id': {
          if (e.n === 'end' && end) { return end; }
          if (isVar(e.n)) { return name(rename(e.n), env[e.n]); }
          if (e.n === 'true' || e.n === 'false') { return lit('bool', e.n); }
          return call(e.n, [], end);
        }
        case 'un': {
          if (e.op === '~') { return { k: 'not', e: truth(e.a, end), ty: T.bool }; }
          const x = number(e.a, end); return e.op === '+' ? x : { k: 'un', op: '-', e: x, ty: x.ty };
        }
        case 'bin': {
          if (e.op === '&&' || e.op === '||' || e.op === '&' || e.op === '|') { return { k: 'logic', op: e.op[0] === '&' ? 'and' : 'or', l: truth(e.a, end), r: truth(e.b, end), ty: T.bool }; }
          if (['==', '~=', '<', '<=', '>', '>='].indexOf(e.op) >= 0) {
            const a = ex(e.a, end), b = ex(e.b, end);
            if (a.ty.t === 'str' || b.ty.t === 'str') { if (!oneChar(a) || !oneChar(b)) { no('== compares texts character by character; use strcmp'); } } else if ([a, b].some((x) => x.ty.t === 'list' || x.ty.t === 'dict')) { no('comparison of arrays element by element'); }
            return cmp(e.op === '~=' ? '!=' : e.op, a, b);
          }
          const a = number(e.a, end), b = number(e.b, end);
          const map = { '+': '+', '-': '-', '*': '*', '.*': '*', '/': '/', './': '/', '^': '**', '.^': '**' }, o = map[e.op];
          if (!o) { no('the operator ' + e.op); }
          return bin(o, a, b, o === '/' ? T.float : numTy(a.ty, b.ty));
        }
        case 'mat': {
          if (!e.rows.length) { return { k: 'list', items: [], ty: IR.list(T.unknown) }; }
          if (e.rows.length > 1 && e.rows.some((r) => r.length !== 1)) { no('a matrix with several rows and columns'); }
          const items = (e.rows.length > 1 ? e.rows.map((r) => r[0]) : e.rows[0]).map((x) => ex(x, end));
          if (items.every((x) => x.ty.t === 'str')) { if (e.rows.length > 1) { no('a char matrix'); } return items.reduce((a, b) => op('str.concat', [a, b], T.str)); }
          // before the callers have told what the parameters are, [a, b] could be texts as well as numbers
          if (early && items.length > 1 && items.every((x) => x.ty.t === 'unknown')) { no('an array of values whose kind is not known yet'); }
          if (items.some((x) => x.ty.t === 'str' || x.ty.t === 'dict')) { no('text and numbers put into one array'); }
          if (items.some((x) => x.ty.t === 'list')) { // concatenation
            const parts = items.map((x) => (x.ty.t === 'list' ? x : { k: 'list', items: [x], ty: IR.list(x.ty) }));
            return parts.reduce((a, b) => bin('+', a, b, join(a.ty, b.ty)));
          }
          return { k: 'list', items, ty: IR.list(items.map((x) => x.ty).reduce(join)) };
        }
        case 'cell': {
          if (e.rows.length > 1) { no('a cell array with several rows'); }
          const items = (e.rows[0] || []).map((x) => ex(x, end));
          if (items.length && items.every((x) => x.ty.t === 'list')) { return { k: 'list', items: items.map(copy), ty: IR.list(items.map((x) => x.ty).reduce(join)) }; }
          if (items.some((x) => x.ty.t !== 'str')) { no('only cell arrays of texts or of lists are understood'); }
          return { k: 'list', items, ty: IR.list(T.str) };
        }
        case 'idx': {
          const base = e.o;
          if (base.t === 'field' && base.o.t === 'id' && base.o.n === 'containers') { return newMap(e.a); }
          if (base.t === 'id' && !isVar(base.n)) { if (e.k !== '(') { no('brace index of a function'); } return call(base.n, e.a, end); }
          const o = ex(base, end);
          if (e.a.length !== 1) { no('indexing with several subscripts'); }
          const a = e.a[0];
          if (o.ty.t === 'dict') { if (e.k !== '(') { no('brace index of a map'); } return { k: 'index', o, i: ex(a), ty: o.ty.a[1] }; }
          if (o.ty.t === 'list' && o.ty.a[0].t === 'str' && e.k === '(' && a.t !== 'range') { no('( ) on a cell array gives a cell; use { }'); }
          if (e.k === '{' && o.ty.t !== 'unknown' && !(o.ty.t === 'list' && !isNumTy(o.ty.a[0]))) { no('brace index of a value that is not a cell array'); }
          if (o.ty.t !== 'list' && o.ty.t !== 'str' && o.ty.t !== 'unknown') { if (o.ty.t === 'int' || o.ty.t === 'float') { no('indexing a scalar'); } }
          if (a.t === 'colon') { no('(:) is not in the common form'); }
          const len = op('coll.len', [o], T.int);
          if (a.t === 'range') {
            if (a.s) { no('a slice with a step'); } if (o.k !== 'name') { no('a slice of an expression'); }
            const lo = shift(number(a.a, len), -1); let hi = number(a.b, len);
            if (isLit(lo) < 0 || isLit(hi) < 0) { no('an index below 1'); }
            const safe = isLit(hi) != null || hi === len || (hi.k === 'call' && hi.op === 'coll.len');
            if (!safe) { hi = op('num.max', [hi, num(0)], T.int); } // Python would count a negative end from the back
            return op(o.ty.t === 'str' ? 'str.slice' : 'list.slice', [o, lo, hi], o.ty);
          }
          const i = number(a, len);
          if (i.ty.t === 'bool') { no('logical indexing'); }
          if (isLit(i) != null && isLit(i) < 1) { no('an index below 1'); }
          return { k: 'index', o, i: shift(i, -1), ty: elemTy(o.ty) };
        }
        case 'field': {
          const o = ex(e.o, end); if (e.f === 'Count' && o.ty.t === 'dict') { return op('coll.len', [o], T.int); }
          return no('fields of structs are not in the common form');
        }
        case 'range': return no('a range used as an array');
        case 'post': return no('transpose');
        default: return no('function handles, ":" or "~" here');
      }
    }
    function newMap(args) {
      if (!args.length) { return { k: 'dict', items: [], ty: IR.dict(T.unknown, T.unknown) }; }
      const a = args.map(strip);
      if (a[0].t === 'str' && /^(KeyType|ValueType)$/.test(a[0].v)) {
        let kt = T.unknown, vt = T.unknown;
        for (let i = 0; i + 1 < a.length; i += 2) { if (a[i].v === 'KeyType') { kt = a[i + 1].v === 'char' ? T.str : T.int; } else if (a[i].v === 'ValueType') { vt = a[i + 1].v === 'char' ? T.str : T.unknown; } else { no('this option of containers.Map'); } }
        return { k: 'dict', items: [], ty: IR.dict(kt, vt) };
      }
      if (a.length >= 2 && a[0].t === 'cell' && a[1].t === 'cell' && a[0].rows.length === 1) {
        const k = a[0].rows[0].map((x) => ex(x)), v = a[1].rows[0].map((x) => ex(x));
        return { k: 'dict', items: k.map((x, i) => [x, v[i]]), ty: IR.dict(k.map((x) => x.ty).reduce(join), v.map((x) => x.ty).reduce(join)) };
      }
      return no('this form of containers.Map');
    }
    function call(f, args, end) {
      const d = defs[f];
      if (d) {
        if (d.multi) { no('a function with several results'); }
        const a = args.map((x) => ex(x, end));
        if (a.length !== d.params.length) { no('a call with fewer or more arguments than parameters'); }
        a.forEach((x, i) => { d.params[i] = join(d.params[i], x.ty); });
        return ucall(rename(f), a.map((x) => (x.k === 'name' && x.ty.t === 'list' ? x : x)), d.ret);
      }
      const n = args.length, a = (i) => ex(args[i], end), arity = (...ok) => { if (ok.indexOf(n) < 0) { no(f + ' with ' + n + ' arguments'); } };
      if (known[f] && f === 'py_dict') { // its keys and values stand in cells, numbers too
        arity(3); const m = ex(args[0], end), cells = [args[1], args[2]].map(strip);
        if (m.k !== 'dict' || cells.some((c) => c.t !== 'cell' || c.rows.length > 1)) { no('py_dict of something computed'); }
        const [ks, vs] = cells.map((c) => (c.rows[0] || []).map((v) => copy(ex(v, end))));
        if (ks.length !== vs.length) { no('py_dict of something computed'); }
        return { k: 'dict', items: ks.map((k, i) => [k, vs[i]]), ty: IR.dict(ks.map((k) => k.ty).reduce(join, m.ty.a[0]), vs.map((v) => v.ty).reduce(join, m.ty.a[1])) };
      }
      if (known[f]) {
        const x = args.map((v) => ex(v, end)), t = (i) => x[i].ty;
        const K = {
          py_float_str: () => op('conv.str', x, T.str), py_bool_str: () => op('conv.str', x, T.str), py_int: () => op('conv.int', x, T.int),
          py_split_ws: () => op('str.split_ws', x, IR.list(T.str)), py_split_ints: () => op('str.split_ints', x, IR.list(T.int)),
          py_floordiv: () => bin('//', x[0], x[1], numTy(t(0), t(1))), py_mod: () => bin('%', x[0], x[1], numTy(t(0), t(1))), py_div: () => bin('/', x[0], x[1], T.float),
          py_sqrt: () => op('math.sqrt', x, T.float), py_round: () => op('num.round', x, T.int), py_min: () => op('list.min', x, elemTy(t(0))), py_max: () => op('list.max', x, elemTy(t(0))),
          py_index: () => op('list.index_of', x, T.int), py_slice: () => op(t(0).t === 'str' ? 'str.slice' : 'list.slice', x, t(0)), py_get: () => op('dict.get_default', x, x[2].ty),
          py_streq: () => cmp('==', x[0], x[1]), py_strhas: () => op('coll.contains', x, T.bool), py_find: () => op('str.find', x, T.int), py_at: () => ({ k: 'index', o: x[0], i: x[1], ty: elemTy(t(0)) }),
          py_split: () => op('str.split_sep', x, IR.list(T.str)), py_ord: () => op('str.char_code', x, T.int),
          py_dmap: () => x[0], py_dget: () => ({ k: 'index', o: x[0], i: x[1], ty: t(0).t === 'dict' ? t(0).a[1] : T.unknown }), py_dkeys: () => op('dict.keys', x, IR.list(t(0).t === 'dict' ? t(0).a[0] : T.unknown)),
          py_set: () => { const kt = x[0] && x[0].k === 'lit' ? (x[0].v === 'char' ? T.str : T.int) : no('py_set of something computed'); return { k: 'call', fn: 'set', args: [], ty: IR.set(kt) }; },
          py_set_has: () => op('coll.contains', x, T.bool), py_set_len: () => op('coll.len', x, T.int),
          py_set_add: () => no('py_set_add as a value'), py_set_remove: () => no('py_set_remove as a value'), py_set_discard: () => no('py_set_discard as a value'),
          py_dset: () => no('py_dset as a value'), py_ddel: () => no('py_ddel as a value'), py_insert: () => no('py_insert outside of a = py_insert(a, ...)')
        };
        return K[f]();
      }
      switch (f) {
        case 'true': return lit('bool', f);
        case 'false': {
          if (!n) { return lit('bool', f); }
          arity(2); const o = args.map(strip), one = (x) => x.t === 'num' && x.v === '1';
          if (!one(o[0]) && !one(o[1])) { no('a matrix of several rows and columns'); }
          const count = number(args[one(o[0]) ? 1 : 0], end);
          return isLit(count) === 0 ? { k: 'list', items: [], ty: IR.list(T.bool) } : op('list.filled', [lit('bool', 'false'), count], IR.list(T.bool));
        }
        case 'numel': case 'length': { arity(1); const x = a(0); if (x.ty.t !== 'list' && x.ty.t !== 'str' && !(x.ty.t === 'dict' && f === 'length') && x.ty.t !== 'unknown') { no(f + ' of a ' + IR.tyStr(x.ty)); } return op('coll.len', [x], T.int); }
        case 'isempty': { arity(1); const x = a(0); if (x.ty.t === 'int' || x.ty.t === 'float' || x.ty.t === 'bool') { no('isempty of a scalar'); } return cmp('==', op('coll.len', [x], T.int), num(0)); }
        case 'abs': { arity(1); const x = number(args[0], end); return op('num.abs', [x], x.ty); }
        case 'sqrt': arity(1); return op('math.sqrt', [number(args[0], end)], T.float);
        case 'floor': case 'ceil': arity(1); return op('math.' + f, [number(args[0], end)], T.int);
        case 'fix': arity(1); return op('conv.int', [number(args[0], end)], T.int);
        case 'round': arity(1); return helperCall('matlab_round', [number(args[0], end)], T.int);
        case 'double': { arity(1); const x = a(0); if (x.ty.t === 'str') { no('double of a text'); } return x.ty.t === 'bool' ? op('conv.int', [x], T.int) : x; }
        case 'mod': { arity(2); const x = number(args[0], end), y = number(args[1], end); if (isLit(y) === 0) { no('mod by 0'); } return bin('%', x, y, numTy(x.ty, y.ty)); }
        case 'gcd': arity(2); return op('math.gcd', [number(args[0], end), number(args[1], end)], T.int);
        case 'sum': case 'min': case 'max': {
          if (n === 1) { const x = vector(a(0)); if (!isNumTy(x.ty.a[0]) && x.ty.a[0].t !== 'unknown') { no(f + ' of texts'); } return op('list.' + f, [x], x.ty.a[0]); }
          arity(2); if (f === 'sum') { no('sum along a dimension'); } const x = number(args[0], end), y = number(args[1], end); return op('num.' + f, [x, y], numTy(x.ty, y.ty));
        }
        case 'sort': { arity(1); const x = vector(a(0)); return op('list.sorted', [x], x.ty); }
        case 'fliplr': { arity(1); const x = vector(a(0)); if (x.k !== 'call') { no('fliplr outside of a = fliplr(a)'); } return no('fliplr of an expression'); }
        case 'upper': case 'lower': arity(1); return op('str.' + f, [text(args[0])], T.str);
        case 'strtrim': arity(1); return op('str.strip', [text(args[0])], T.str);
        case 'strrep': { arity(3); const o = strip(args[1]); if (o.t !== 'str' || !o.v) { no('strrep of a computed or empty pattern'); } } return op('str.replace', [text(args[0]), text(args[1]), text(args[2])], T.str);
        case 'startsWith': case 'endsWith': arity(2); return op('str.' + f.toLowerCase(), [text(args[0]), text(args[1])], T.bool);
        case 'str2double': arity(1); return op('conv.float', [text(args[0])], T.float);
        case 'char': { arity(1); const x = number(args[0], end); return op('str.from_code', [x], T.str); }
        case 'strsplit': {
          if (n === 1) { const s = strip(args[0]); if (s.t === 'idx' && s.o.t === 'id' && s.o.n === 'strtrim' && !isVar('strtrim')) { return helperCall('matlab_strsplit', [text(s.a[0])], IR.list(T.str)); } return no('strsplit of an untrimmed text'); }
          const o = args.map(strip);
          if (n === 4 && o[1].t === 'idx' && o[1].o.t === 'id' && o[1].o.n === 'sprintf') { const d = ex(args[1]); if (d.k === 'lit' && d.t === 'str') { o[1] = { t: 'str', v: d.v.replace(/\\/g, '\\\\') }; } }
          if (n === 4 && o[1].t === 'str' && o[2].t === 'str' && /^collapsedelimiters$/i.test(o[2].v) && o[3].t === 'id' && o[3].n === 'false') { return op('str.split_sep', [text(args[0]), str(unescape(o[1].v))], IR.list(T.str)); }
          return no('strsplit joins neighbouring delimiters unless CollapseDelimiters is false');
        }
        case 'strjoin': {
          arity(2); const d2 = strip(args[1]); if (d2.t !== 'str') { no('a computed delimiter'); }
          const sep = str(unescape(d2.v)), j = strip(args[0]);
          if (j.t === 'idx' && j.o.t === 'id' && j.o.n === 'arrayfun' && j.a.length === 4 && j.a[0].t === 'fh' && /^@\(v\)sprintf\('%d',v\)/.test(handleText(j.a[0]))) { const l = vector(ex(j.a[1])); return op('str.join_num', [sep, l], T.str); }
          const l = vector(a(0)); if (l.ty.a[0].t !== 'str' && l.ty.a[0].t !== 'unknown') { no('strjoin of numbers'); } return op('str.join', [sep, l], T.str);
        }
        case 'num2str': case 'int2str': {
          arity(1); const x = a(0); if (x.ty.t === 'str') { return x; }
          if (x.ty.t === 'int') { return op('conv.str', [x], T.str); }
          if (x.ty.t === 'bool') { return op('conv.str', [op('conv.int', [x], T.int)], T.str); }
          if (x.ty.t !== 'float' && x.ty.t !== 'unknown') { no('num2str of an array'); }
          return f === 'int2str' ? op('conv.str', [helperCall('matlab_round', [x], T.int)], T.str) : helperCall('matlab_int', [x], T.str);
        }
        case 'sprintf': { const r = format(args, end); if (r.each) { no('sprintf over an array'); } return r.text(); }
        case 'strcmp': { arity(2); const x = a(0), y = a(1); if (x.ty.t !== 'str' || y.ty.t !== 'str') { no('strcmp of something that is not one text'); } return cmp('==', x, y); }
        case 'isKey': arity(2); { const m = a(0); if (m.ty.t !== 'dict') { no('isKey of no map'); } return op('coll.contains', [m, a(1)], T.bool); }
        case 'keys': { arity(1); const m = a(0); if (m.ty.t !== 'dict') { no('keys of no map'); } return op('dict.sorted_keys', [m], IR.list(m.ty.a[0])); }
        case 'cell2mat': { arity(1); const x = a(0); if (x.k === 'call' && (x.op === 'dict.sorted_keys' || x.op === 'dict.keys')) { return x; } return no('cell2mat'); }
        case 'any': {
          arity(1); const x = strip(args[0]);
          if (x.t === 'bin' && x.op === '==') { const l = ex(x.a), r = ex(x.b); if (l.ty.t === 'list' && isNumTy(r.ty)) { return op('coll.contains', [l, r], T.bool); } }
          if (x.t === 'idx' && x.o.t === 'id' && x.o.n === 'strcmp' && x.a.length === 2) { const v = ex(x.a[0]), l = ex(x.a[1]); if (v.ty.t === 'str' && l.ty.t === 'list') { return op('coll.contains', [l, v], T.bool); } }
          return no('any');
        }
        case 'zeros': case 'ones': {
          arity(2); const o = args.map(strip), one = (x) => x.t === 'num' && x.v === '1';
          if (!one(o[0]) && !one(o[1])) { no('a matrix of several rows and columns'); }
          const count = number(args[one(o[0]) ? 1 : 0], end);
          return op('list.filled', [num(f === 'ones' ? 1 : 0), count], IR.list(T.int));
        }
        case 'repmat': {
          arity(3); const o = strip(args[1]); if (!(o.t === 'num' && o.v === '1')) { no('repmat over rows'); }
          const x = a(0), count = number(args[2], end);
          if (x.ty.t === 'str') { return op('str.repeat', [x, count], T.str); }
          if (isNumTy(x.ty)) { return op('list.filled', [x, count], IR.list(x.ty)); }
          return no('repmat of an array');
        }
        case 'cell': { arity(2); const o = args.map(strip); if (o[0].v === '1' && o[1].v === '0') { return { k: 'list', items: [], ty: IR.list(T.unknown) }; } return no('a cell array of empty arrays'); }
        case 'input': { arity(2); const o = args.map(strip); if (o[0].t === 'str' && o[0].v === '' && o[1].t === 'str' && o[1].v === 's') { return op('io.read_line', [], T.str); } return no('input with a prompt or evaluating what is typed'); }
        default: return no('the function ' + f + ' is not known here');
      }
    }
    function handleText(h) { return src.split('\n')[h.at.line - 1].slice(src.split('\n')[h.at.line - 1].indexOf('@(')).replace(/\s+/g, ''); }
    function unescape(s) { return s.replace(/\\([\\ntr])/g, (m, c) => ({ '\\': '\\', n: '\n', t: '\t', r: '\r' }[c])); }

    // fprintf and sprintf: -> { text() -> IR string, each?: array to loop over, newline }
    function format(args, end) {
      const f = args.length && strip(args[0]);
      if (!f || f.t !== 'str' || f.dq) { no('the format has to be a literal char array'); }
      const parts = []; let lastText = '', count = 0;
      const re = /\\([\\ntr])|%%|%([-+ 0#]*\d*(?:\.\d+)?)([diouxXfFeEgGcs])|\\.|%|[^\\%]+/g; let m;
      while ((m = re.exec(f.v))) {
        if (m[3]) { parts.push({ s: lastText }); lastText = ''; parts.push({ c: m[3], flags: m[2] }); count++; } else if (m[1]) { lastText += unescape(m[0]); } else if (m[0] === '%%') { lastText += '%'; } else if (m[0][0] === '\\' || m[0] === '%') { no('this escape or conversion in a format'); } else { lastText += m[0]; }
      }
      parts.push({ s: lastText });
      const vals = args.slice(1).map((x) => ex(x, end));
      let each = null;
      if (vals.some((v) => v.ty.t === 'list')) { if (vals.length !== 1 || count !== 1 || !isNumTy(vals[0].ty.a[0])) { no('arrays given to a format'); } each = vals[0]; } else if ((count === 0 && vals.length) || (count && (!vals.length || vals.length % count))) { no('the number of values does not fit the format'); }
      const newline = lastText.endsWith('\n');
      const piece = (c, v) => {
        if (c.c === 's') { if (c.flags) { no('a width in a format'); } if (v.ty.t !== 'str') { no('%s with a number'); } return v; }
        if (c.c === 'f') { const d = /^(?:\.(\d+))?$/.exec(c.flags); if (!d) { no('a width or flag in a format'); } if (!isNumTy(v.ty) && v.ty.t !== 'unknown') { no('%f with a text'); } return op('fmt.fixed', [v, num(d[1] === undefined ? 6 : d[1])], T.str); }
        if ((c.c === 'd' || c.c === 'i') && !c.flags) { if (v.ty.t === 'int') { return op('conv.str', [v], T.str); } if (v.ty.t === 'bool') { return op('conv.str', [op('conv.int', [v], T.int)], T.str); } if (v.ty.t !== 'float' && v.ty.t !== 'unknown') { no('%d with a text'); } return helperCall('matlab_int', [v], T.str); }
        return no('the conversion %' + c.flags + c.c);
      };
      const build = (values, drop) => {
        const out = []; const rounds = count ? values.length / count : 1; let at = 0;
        for (let r = 0; r < rounds; r++) { parts.forEach((q, i) => { if (q.c) { out.push(piece(q, values[at++])); } else { let s = q.s; if (drop && r === rounds - 1 && i === parts.length - 1) { s = s.slice(0, -1); } if (s) { const prev = out[out.length - 1]; if (prev && prev.k === 'lit') { out[out.length - 1] = str(prev.v + s); } else { out.push(str(s)); } } } }); }
        return out.length ? out.reduce((x, y) => op('str.concat', [x, y], T.str)) : str('');
      };
      return { each, newline, text: (drop) => build(vals, drop), one: (v, drop) => build([v], drop) };
    }

    // ---- statements
    const print = (e) => ({ k: 'expr', e: op('io.print_line', [e], T.void) });
    const native = (s, why) => { natives++; diags.push({ level: 'warn', msg: 'kept as MATLAB: ' + why + ' (line ' + s.line + ')', pos: [s.line, 0, s.to || s.line, 0] }); const text = lines.slice(s.line - 1, s.to || s.line); const cut = text[0].length - text[0].trimStart().length; return { k: 'native', lang: 'matlab', src: text.map((l) => l.slice(Math.min(cut, l.length - l.trimStart().length))).join('\n'), why }; };
    const copy = (x) => (x.k === 'name' && x.ty.t === 'list' ? op('list.copy', [x], x.ty) : x);
    const declare = (v, ty) => { env[v] = join(isVar(v) ? env[v] : prior[v], ty); if (env[v].t === 'any' && ty.t !== 'any') { no('the variable ' + v + ' changes its kind'); } };
    const assignName = (v, val) => { declare(v, val.ty); return { k: 'assign', to: name(rename(v), env[v]), val }; };
    const emptyBrackets = (e) => strip(e).t === 'mat' && !strip(e).rows.length;
    const endOf = (e) => e.t === 'id' && e.n === 'end';
    const appendPlace = (a) => a.t === 'bin' && a.op === '+' && endOf(a.a) && a.b.t === 'num' && a.b.v === '1';

    function handedBack(s) {
      const R = strip(s.r), d = R.t === 'idx' && R.o.t === 'id' && !isVar(R.o.n) && defs[R.o.n];
      if (!d || !d.inout || s.l.length > d.inout.length + 1) { no('several results at once'); }
      s.l.slice(1).forEach((l, j) => { const a = R.a[d.inout[j]]; if (l.t !== 'tilde' && !(l.t === 'id' && a && a.t === 'id' && a.n === l.n)) { no('several results at once'); } });
      const value = call(R.o.n, R.a), first = s.l[0];
      if (first.t === 'tilde') { return [{ k: 'expr', e: value }]; }
      if (first.t !== 'id') { no('this assignment target'); }
      return [assignName(first.n, value)];
    }
    function statement(s) { // -> list of IR statements
      switch (s.t) {
        case 'set': {
          if (!s.quiet) { no('the result is shown (no semicolon)'); }
          if (s.l.length !== 1) { return handedBack(s); }
          const L = s.l[0], R = strip(s.r);
          if (L.t === 'id' && L.n === 'fa_none' && fnNow && fnNow.inout) { return []; }
          if (L.t === 'id') {
            const v = L.n;
            if (R.t === 'idx' && R.o.t === 'id' && isVar(v) && R.a[0] && R.a[0].t === 'id' && R.a[0].n === v) {
              if (R.o.n === 'py_insert' && known.py_insert) { const x = [ex(R.a[1]), ex(R.a[2])]; return [{ k: 'expr', e: op('list.insert', [name(rename(v), env[v]), x[0], x[1]], T.void) }]; }
              if ((R.o.n === 'fliplr' || R.o.n === 'sort') && !isVar(R.o.n) && R.a.length === 1 && env[v].t === 'list') { return [{ k: 'expr', e: op(R.o.n === 'sort' ? 'list.sort' : 'list.reverse', [name(rename(v), env[v])], T.void) }]; }
            }
            if (R.t === 'mat' && R.rows.length === 1 && R.rows[0].length === 2 && R.rows[0][0].t === 'id' && R.rows[0][0].n === v && isVar(v) && env[v].t === 'list') {
              const x = ex(R.rows[0][1]); if (isNumTy(x.ty)) { declare(v, IR.list(x.ty)); return [{ k: 'expr', e: op('list.append', [name(rename(v), env[v]), x], T.void) }]; }
            }
            return [assignName(v, copy(ex(s.r)))];
          }
          if (L.t === 'idx' && L.k === '(' && L.a.length === 1 && L.o.t === 'idx' && L.o.k === '{' && L.o.o.t === 'id' && L.o.a.length === 1 && isVar(L.o.o.n)) { // an element of a list inside a cell
            const g = L.o.o.n, outer = name(rename(g), env[g]), i = number(L.o.a[0], op('coll.len', [outer], T.int)), val = copy(ex(s.r));
            if (val.ty.t === 'list' || val.ty.t === 'dict' || val.ty.t === 'str' || !(env[g].t === 'list' || env[g].t === 'unknown')) { no('this assignment target'); }
            declare(g, IR.list(IR.list(val.ty))); outer.ty = env[g];
            const row = { k: 'index', o: outer, i: shift(i, -1), ty: env[g].a[0] }, j = number(L.a[0], op('coll.len', [row], T.int));
            if (L.a[0].t === 'range' || L.o.a[0].t === 'range' || isLit(j) != null && isLit(j) < 1) { no('this assignment target'); }
            if (appendPlace(L.a[0])) { return [{ k: 'expr', e: op('list.append', [row, val], T.void) }]; }
            return [{ k: 'assign', to: { k: 'index', o: row, i: shift(j, -1), ty: val.ty }, val }];
          }
          if (L.t !== 'idx' || L.o.t !== 'id' || L.a.length !== 1) { no('this assignment target'); }
          const v = L.o.n, a = L.a[0];
          if (!isVar(v)) { if (appendPlace(a)) { no('appending to a variable that does not exist yet'); } no('an array that grows by indexing'); }
          const o = name(rename(v), env[v]), len = op('coll.len', [o], T.int);
          if (emptyBrackets(s.r)) {
            if (L.k !== '(' || !endOf(a) || o.ty.t !== 'list') { no('deleting elements other than the last'); }
            return [{ k: 'expr', e: op('list.pop', [o], T.unknown) }];
          }
          const val = copy(ex(s.r));
          if (o.ty.t === 'dict') {
            const k = ex(a); env[v] = IR.dict(join(o.ty.a[0], k.ty), join(o.ty.a[1], val.ty)); o.ty = env[v];
            return [{ k: 'assign', to: { k: 'index', o, i: k, ty: val.ty }, val }];
          }
          if (o.ty.t !== 'list') { no('changing a part of a ' + IR.tyStr(o.ty)); }
          const boxed = (t) => t.t === 'str' || t.t === 'list';
          const cell = boxed(o.ty.a[0]) || boxed(val.ty) || (L.k === '{' && o.ty.a[0].t === 'unknown');
          if ((L.k === '{') !== cell) { no('braces and parentheses of a cell array mixed up'); }
          if (val.ty.t === 'dict' || (val.ty.t === 'list' && L.k !== '{')) { no('an array put into an element'); }
          declare(v, IR.list(val.ty)); o.ty = env[v];
          if (appendPlace(a)) { return [{ k: 'expr', e: op('list.append', [o, val], T.void) }]; }
          const i = number(a, len);
          if (a.t === 'range' || i.ty.t === 'bool') { no('assigning to several elements'); }
          if (isLit(i) != null && isLit(i) < 1) { no('an index below 1'); }
          return [{ k: 'assign', to: { k: 'index', o, i: shift(i, -1), ty: val.ty }, val }];
        }
        case 'do': {
          if (strip(s.e).t === 'idx' && strip(s.e).o.t === 'id' && strip(s.e).o.n === 'fa_none') { return []; }
          const e = strip(s.e), f = e.t === 'id' ? e.n : e.t === 'idx' && e.o.t === 'id' ? e.o.n : null, args = e.t === 'idx' ? e.a : [];
          if (!f || isVar(f)) { no('showing a value by leaving out the semicolon'); }
          if (/^py_set_(add|remove|discard)$/.test(f) && known[f] && args.length === 2) { const m = ex(args[0]); if (m.ty.t !== 'set') { no(f + ' of no set'); } return [{ k: 'expr', e: op('set.' + f.slice(7), [m, ex(args[1])], T.void) }]; }
          if (f === 'fprintf' && !defs[f] && args.length === 2 && args[0].t === 'str' && args[0].v === '%s') { return [{ k: 'expr', e: op('io.write', [ex(args[1])], T.void) }]; }
          if (f === 'fprintf' && !defs[f]) {
            const a = args.length > 1 && args[0].t === 'num' && args[0].v === '1' ? args.slice(1) : args;
            const r = format(a);
            if (!r.newline) { no('output that does not end the line'); }
            if (r.each) { const t = 'item' + (tmpN++); return [{ k: 'foreach', var: t, iter: r.each, body: [print(r.one(name(t, r.each.ty.a[0]), true))] }]; }
            return [print(r.text(true))];
          }
          if (f === 'disp' && !defs[f]) {
            if (args.length !== 1) { no('disp'); }
            const x = ex(args[0]);
            if (x.ty.t === 'str') { return [print(x)]; }
            if (x.ty.t === 'bool') { return [print(op('str.concat', [str('   '), op('conv.str', [op('conv.int', [x], T.int)], T.str)], T.str))]; }
            if (x.ty.t !== 'int' && x.ty.t !== 'float' && x.ty.t !== 'unknown') { no('disp of an array or map'); }
            return [print(helperCall('matlab_disp', [x], T.str))];
          }
          if (f === 'error' && !defs[f]) {
            const r = args.length === 1 && strip(args[0]).t === 'str' ? { text: () => str(strip(args[0]).v) } : format(args);
            return [{ k: 'raise', val: r.text(false) }];
          }
          if (f === 'py_dset' && known.py_dset && args.length === 3) {
            const m = ex(args[0]), k = ex(args[1]), v = copy(ex(args[2]));
            if (m.ty.t !== 'dict' || m.k !== 'name') { no('py_dset of no dictionary'); }
            const v0 = strip(args[0]).n; env[v0] = IR.dict(join(m.ty.a[0], k.ty), join(m.ty.a[1], v.ty)); m.ty = env[v0];
            return [{ k: 'assign', to: { k: 'index', o: m, i: k, ty: v.ty }, val: v }];
          }
          if (f === 'py_ddel' && known.py_ddel && args.length === 2) { const m = ex(args[0]); if (m.ty.t !== 'dict') { no('py_ddel of no dictionary'); } return [{ k: 'expr', e: op('dict.delete', [m, ex(args[1])], T.void) }]; }
          if (f === 'remove' && !defs[f] && args.length === 2) { const m = ex(args[0]); if (m.ty.t !== 'dict') { no('remove from no map'); } return [{ k: 'expr', e: op('dict.delete', [m, ex(args[1])], T.void) }]; }
          if (defs[f]) { if (!s.quiet && defs[f].node.o.length) { no('the result is shown (no semicolon)'); } return [{ k: 'expr', e: call(f, args) }]; }
          return no('the command ' + f);
        }
        case 'if': {
          const conds = s.c.map((c) => truth(c.c));
          let rest = s.e ? block(s.e) : undefined;
          const bodies = s.c.map((c) => block(c.b));
          for (let i = s.c.length - 1; i >= 0; i--) { const node = { k: 'if', cond: conds[i], then: bodies[i] }; if (rest && rest.length) { node.else = rest; } rest = [node]; }
          return rest;
        }
        case 'while': { const cond = truth(s.c); return [{ k: 'while', cond, body: block(s.b) }]; }
        case 'for': {
          const e = strip(s.e), v = s.v;
          if (e.t === 'range') {
            const from = number(e.a), to = number(e.b); let step = 1;
            if (e.s) { const x = number(e.s); step = isLit(x); if (!step) { no('a step that is not a constant whole number'); } }
            if ([from, to].some((x) => x.ty.t === 'float')) { no('a loop over fractional numbers'); }
            declare(v, T.int);
            const o = { k: 'forrange', var: rename(v), from, to: shift(to, step > 0 ? 1 : -1), body: [] };
            if (step !== 1) { o.step = step < 0 ? { k: 'un', op: '-', e: num(-step), ty: T.int } : num(step); }
            o.body = block(s.b); return [o];
          }
          const it = ex(s.e);
          if (it.ty.t !== 'list' && it.ty.t !== 'str') { no('a loop over a value that is not a list'); }
          let body = s.b, item = v, ty = elemTy(it.ty);
          const head = body[0], got = head && head.t === 'set' && head.r;
          const unboxes = !!(got && got.t === 'idx' && got.k === '{' && got.o.t === 'id' && got.o.n === v && got.a[0].v === '1' && head.l[0].t === 'id');
          if (it.ty.t === 'list' && (ty.t === 'str' || ty.t === 'list' || (ty.t === 'unknown' && unboxes))) { // for c = cells: c is a cell of one
            if (!unboxes) { no('a loop over a cell array gives cells'); }
            item = head.l[0].n; body = body.slice(1);
          }
          declare(item, ty);
          return [{ k: 'foreach', var: rename(item), iter: changedSet.has(it.v) ? copy(it) : it, body: block(body) }];
        }
        case 'switch': {
          const v = ex(s.e), text = v.ty.t === 'str';
          if (v.ty.t === 'list' || v.ty.t === 'dict') { no('switch on an array'); }
          if (v.k !== 'name' && v.k !== 'index') { no('switch on an expression'); }
          const conds = s.c.map((c) => {
            const vals = c.c.t === 'cell' ? c.c.rows[0] : [c.c];
            return vals.map((x) => { const y = ex(x); if ((y.ty.t === 'str') !== text) { no('switch cases of another kind'); } return cmp('==', v, y); }).reduce((a, b) => ({ k: 'logic', op: 'or', l: a, r: b, ty: T.bool }));
          });
          let rest = s.o ? block(s.o) : undefined;
          for (let i = s.c.length - 1; i >= 0; i--) { const node = { k: 'if', cond: conds[i], then: block(s.c[i].b) }; if (rest && rest.length) { node.else = rest; } rest = [node]; }
          return rest || [];
        }
        case 'break': return [{ k: 'brk' }];
        case 'continue': return [{ k: 'cont' }];
        case 'return': {
          if (!fnNow) { no('return in a script'); }
          return [fnNow.node.o.length && fnNow.node.o[0] !== 'fa_none' ? { k: 'ret', val: name(rename(fnNow.node.o[0]), env[fnNow.node.o[0]] || fnNow.ret) } : { k: 'ret' }];
        }
        default:
          if (s.cmd === 'format') { return []; }
          return no('this statement');
      }
    }
    const pass = (o, s) => { o.pos = [s.line, 0, s.to, 0]; return o; };
    let doneComments = new Set();
    function block(body) {
      const out = [];
      (body || []).forEach((s) => {
        const before = [];
        for (let l = s.line - 1; l > 0 && (T0.comments[l] ? T0.comments[l].alone : !lines[l - 1].trim()); l--) { if (T0.comments[l] && !doneComments.has(l)) { before.unshift(T0.comments[l].s); doneComments.add(l); } }
        const saved = Object.assign({}, env), count = natives;
        let r;
        try { r = statement(s); } catch (e) { if (!(e instanceof Unsupported)) { throw e; } env = saved; natives = count; r = [native(s, e.message)]; for (let l = s.line; l <= s.to; l++) { doneComments.add(l); } }
        if (r.length) {
          const first = r[0]; pass(first, s);
          if (before.length) { first.c = { b: before }; }
          const after = T0.comments[s.line]; if (after && !after.alone && !doneComments.has(s.line)) { first.c = first.c || {}; first.c.a = after.s; doneComments.add(s.line); }
        } else { before.forEach((b) => out.push({ k: 'comment', s: b })); }
        out.push(...r);
      });
      return out;
    }
    const changes = (body, into) => { // names whose elements are changed
      (body || []).forEach((s) => {
        if (s.t === 'set') { s.l.forEach((l) => { if (l.t === 'idx' && l.o.t === 'id') { into.add(l.o.n); } const r = s.r; if (l.t === 'id' && r.t === 'idx' && r.o.t === 'id' && (r.o.n === 'fliplr' || r.o.n === 'sort' || r.o.n === 'py_insert') && r.a[0].t === 'id' && r.a[0].n === l.n) { into.add(l.n); } if (l.t === 'id' && r.t === 'mat' && r.rows.length === 1 && r.rows[0].length === 2 && r.rows[0][0].t === 'id' && r.rows[0][0].n === l.n) { into.add(l.n); } }); }
        if (s.b) { changes(s.b, into); } if (s.e && Array.isArray(s.e)) { changes(s.e, into); } if (s.o && s.t === 'switch') { changes(s.o, into); }
        if (s.c && Array.isArray(s.c)) { s.c.forEach((c) => changes(c.b, into)); }
      });
      return into;
    };

    function func(d) {
      const s = d.node, out = d.inout && s.o[0] === 'fa_none' ? undefined : s.o[0], back = (d.inout || []).map((i) => s.p[i]);
      env = {}; prior = d.vars || {}; fnNow = d; changedSet = changes(s.b, new Set());
      s.p.forEach((p, i) => { env[p] = d.params[i]; });
      if (d.multi) { return pass(native(s, 'a function with several results or varargin'), s); }
      const lead = []; for (let l = s.line - 1; l > 0 && T0.comments[l] && T0.comments[l].alone && !doneComments.has(l); l--) { lead.unshift(T0.comments[l].s); doneComments.add(l); }
      let body = block(s.b);
      d.vars = env;
      s.p.forEach((p, i) => { d.params[i] = join(d.params[i], env[p]); if (changedSet.has(p) && env[p].t === 'list' && back.indexOf(p) < 0) { body.unshift({ k: 'assign', to: name(rename(p), env[p]), val: op('list.copy', [name(rename(p), env[p])], env[p]) }); } });
      if (out) {
        if (!isVar(out)) { diags.push({ level: 'warn', msg: 'the result ' + out + ' of ' + s.n + ' is never set in a converted statement' }); }
        const ty = env[out] || T.unknown; d.ret = join(d.ret, ty);
        // "r = value; return" is "return value"
        const fold = (list, tail) => {
          for (let i = 0; i < list.length; i++) {
            const x = list[i], y = list[i + 1];
            if (x.k === 'assign' && x.to.k === 'name' && x.to.v === rename(out) && ((y && y.k === 'ret' && y.val && y.val.v === rename(out)) || (!y && tail))) { list.splice(i, y ? 2 : 1, { k: 'ret', val: x.val, c: x.c }); }
            ['then', 'else', 'body'].forEach((k) => { if (list[i] && list[i][k]) { fold(list[i][k], false); } });
          }
        };
        fold(body, true);
        const last = body[body.length - 1];
        const ends = (x) => !!x && (x.k === 'ret' || x.k === 'raise' || (x.k === 'if' && x.else && ends(x.then[x.then.length - 1]) && ends(x.else[x.else.length - 1])));
        if (!ends(last)) { body.push({ k: 'ret', val: name(rename(out), ty) }); }
      }
      const o = { k: 'func', name: rename(s.n), params: s.p.map((p, i) => ({ name: rename(p), ty: d.params[i].t === 'unknown' ? undefined : d.params[i] })), body };
      if (!out) { o.ret = T.void; }
      if (lead.length) { o.c = { b: lead }; }
      return pass(o, s);
    }

    const scriptNodes = T0.body.filter((s) => s.t !== 'func');
    let script, funcs;
    const round = () => {
      natives = 0; need = new Set(); diags.length = 0; tmpN = 0; doneComments = new Set();
      env = {}; prior = scriptVars; fnNow = null; changedSet = changes(scriptNodes, new Set()); script = block(scriptNodes); scriptVars = env;
      funcs = Object.keys(defs).map((n) => func(defs[n]));
    };
    for (let i = 0; i < 3; i++) { early = i < 2; round(); }
    const ir = IR.mod({ src: { lang: 'matlab' } });
    const names = Object.keys(defs);
    let entry = null;
    const callOnly = (x, f) => x.k === 'expr' && x.e.k === 'call' && x.e.fn === f && !x.e.args.length;
    if (script.length === 1 && callOnly(script[0], 'main')) { entry = 'main'; script = []; } else if (!scriptNodes.length && names.length && !defs[names[0]].node.p.length) { entry = rename(names[0]); }
    const added = Array.from(need).sort().map(support); // functions stand before a script (Python needs that); in a file of functions the first one stays first
    ir.body = script.length ? added.concat(funcs, script) : funcs.concat(added);
    if (entry) { ir.entry = entry; }
    const tail = Object.keys(T0.comments).filter((l) => !doneComments.has(+l)).map((l) => T0.comments[l].s);
    tail.forEach((s) => ir.body.push({ k: 'comment', s }));
    // the types found on the way are hints for this pass only
    const clean = (x) => { if (Array.isArray(x)) { x.forEach(clean); return x; } if (x && typeof x === 'object') { if (x.k && x.k !== 'func' && x.ty) { delete x.ty; } Object.keys(x).forEach((k) => { if (k !== 'ty' && k !== 'ret') { clean(x[k]); } }); } return x; };
    clean(ir.body);
    return { ir: JSON.parse(JSON.stringify(ir)), natives, syntax: true, diags };
  }

  return { parse, emit };
});
