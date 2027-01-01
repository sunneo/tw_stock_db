// A Python program in a language whose own operations quietly give something else: a number that wraps or loses digits, Infinity for a division
// by zero, int("12abc") giving 12, a negative position, a variable read before it was set. The checks are written as small Python functions
// (so that every writer writes them and every reader reads them like any other function) and put in only where the value cannot be proved safe.
//   source(pythonSource) -> the source with the check functions after it
//   assigned(rawIr, target, prep) -> { ir, errors }: a variable that may be read before it is set gets a flag, and the read fails as in Python
//   apply(preparedIr, target) -> [errors]: rewrites the tree in place and drops the check functions nothing calls
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ir_core.js')); } else { root.SpePyChecked = factory(root.FaIr); } })(typeof self !== 'undefined' ? self : this, function (IR) {
  'use strict';
  var T = IR.T, FIELDS = ['to', 'val', 'e', 'cond', 'iter', 'from', 'step'];
  var SAFE53 = 9007199254740991, MAX64 = 9223372036854775807;
  // the largest whole number a target holds exactly; Python and Ruby have no limit
  var LIMIT = { nodejs: '9007199254740991', ts: '9007199254740991', matlab: '9007199254740991', java: '9223372036854775807', c: '9223372036854775807', cpp: '9223372036854775807', cs: '9223372036854775807', rust: '9223372036854775807', go: '9223372036854775807', sh: '9223372036854775807', pl: '9223372036854775807' };
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function where(n) { return n && n.pos ? ' (line ' + n.pos[0] + ')' : ''; }
  function each(s, see) { FIELDS.forEach(function (k) { if (s[k] && typeof s[k] === 'object') { IR.walkExpr(s[k], see); } }); }

  // ---------- the check functions ----------
  var HELPERS = [
    ['checked_add', '(a: int, b: int) -> int', ['if (b > 0 and a > LIMIT - b) or (b < 0 and a < -LIMIT - b):', '    raise ValueError("integer overflow")', 'return a + b']],
    ['checked_sub', '(a: int, b: int) -> int', ['if (b < 0 and a > LIMIT + b) or (b > 0 and a < -LIMIT + b):', '    raise ValueError("integer overflow")', 'return a - b']],
    ['checked_mul', '(a: int, b: int) -> int', ['if a != 0 and b != 0:', '    if abs(b) > LIMIT // abs(a):', '        raise ValueError("integer overflow")', 'r = a * b', 'if r > LIMIT or r < -LIMIT:', '    raise ValueError("integer overflow")', 'return r']],
    ['checked_pow', '(b: int, e: int) -> int', ['if e < 0:', '    raise ValueError("a negative power is not a whole number")', 'r = 1', 'i = 0', 'while i < e:', '    r = checked_mul(r, b)', '    i += 1', 'return r']],
    ['checked_sum', '(a: list[int]) -> int', ['total = 0', 'for x in a:', '    total = checked_add(total, x)', 'return total']],
    ['nonzero', '(d: int) -> int', ['if d == 0:', '    raise ValueError("division by zero")', 'return d']],
    ['nonzero_float', '(d: float) -> float', ['if d == 0.0:', '    raise ValueError("float division by zero")', 'return d']],
    ['non_negative', '(x: float) -> float', ['if x < 0.0:', '    raise ValueError("math domain error")', 'return x']],
    ['whole_range', '(x: float) -> float', ['if x != x or x > LIMIT_F or x < -LIMIT_F:', '    raise ValueError("cannot convert this float to an integer")', 'return x']],
    ['parse_int', '(s: str) -> int', ['t = s.strip()', 'n = len(t)', 'i = 0', 'sign = 1', 'if n > 0:', '    if t[0] == "-":', '        sign = -1', '        i = 1', '    elif t[0] == "+":', '        i = 1', 'r = 0', 'digit = False', 'while i < n:', '    c = t[i]', '    d = "0123456789".find(c)', '    if d >= 0:', '        if r > (LIMIT - d) // 10:', '            raise ValueError("integer overflow")', '        r = r * 10 + d', '        digit = True', '    elif c == "_" and digit and i + 1 < n:', '        digit = False', '    else:', '        raise ValueError("invalid literal for int()")', '    i += 1', 'if not digit:', '    raise ValueError("invalid literal for int()")', 'return sign * r']],
    ['parse_ints', '(s: str) -> list[int]', ['r: list[int] = []', 'for w in s.split():', '    v = parse_int(w)', '    r.append(v)', 'return r']],
    ['float_text', '(s: str) -> str', ['t = s.strip()', 'n = len(t)', 'r = ""', 'part = 0', 'digits = 0', 'powers = 0', 'last = " "', 'i = 0', 'while i < n:', '    c = t[i]', '    if "0123456789".find(c) >= 0:', '        r += c', '        if part == 2:', '            powers += 1', '        else:', '            digits += 1', '    elif c == "." and part == 0:', '        part = 1', '        if digits == 0:', '            r += "0"', '        r += c', '    elif (c == "e" or c == "E") and part < 2 and digits > 0:', '        if last == ".":', '            r += "0"', '        part = 2', '        r += c', '    elif (c == "+" or c == "-") and (i == 0 or last == "e" or last == "E"):', '        r += c', '    elif c == "_" and "0123456789".find(last) >= 0 and i + 1 < n:', '        if "0123456789".find(t[i + 1]) < 0:', '            raise ValueError("could not convert string to float")', '    else:', '        raise ValueError("could not convert string to float")', '    last = c', '    i += 1', 'if digits == 0 or (part == 2 and powers == 0):', '    raise ValueError("could not convert string to float")', 'if last == ".":', '    r += "0"', 'return r']],
    ['one_char', '(s: str) -> str', ['if len(s) != 1:', '    raise ValueError("ord() expected a character")', 'return s']],
    ['wrap_index', '(i: int, n: int) -> int', ['k = i', 'if k < 0:', '    k = k + n', 'if k < 0 or k >= n:', '    raise ValueError("index out of range")', 'return k']],
    ['float_sum', '(a: list[float]) -> float', ['total = 0.0', 'for x in a:', '    total += x', 'return total']],
    ['float_sum_some', '(a: list[float]) -> float', ['if len(a) == 0:', '    raise ValueError("the sum of an empty float list is the whole number 0 in Python")', 'total = 0.0', 'for x in a:', '    total += x', 'return total']],
    ['float_sum_shown', '(a: list[float]) -> str', ['if len(a) == 0:', '    return "0"', 'total = 0.0', 'for x in a:', '    total += x', 'return str(total)']],
    ['code_point', '(n: int) -> int', ['if n < 0 or n > 1114111:', '    raise ValueError("chr() arg not in range")', 'return n']],
    ['infinity', '() -> float', ['big = 1e308', 'return big * 10.0']],
    ['at_least_zero', '(n: int) -> int', ['if n < 0:', '    return 0', 'return n']],
    ['replace_all', '(s: str, old: str, new: str) -> str', ['r = ""', 'n = len(s)', 'm = len(old)', 'i = 0', 'while i < n:', '    if m == 0:', '        r += new', '        r += s[i]', '        i += 1', '    elif i + m <= n and s[i:i + m] == old:', '        r += new', '        i += m', '    else:', '        r += s[i]', '        i += 1', 'if m == 0:', '    r += new', 'return r']],
    ['joined_ints', '(a: list[int], b: list[int]) -> list[int]', ['r: list[int] = []', 'for x in a:', '    r.append(x)', 'for y in b:', '    r.append(y)', 'return r']],
    ['joined_texts', '(a: list[str], b: list[str]) -> list[str]', ['r: list[str] = []', 'for x in a:', '    r.append(x)', 'for y in b:', '    r.append(y)', 'return r']],
    ['same_ints', '(a: list[int], b: list[int]) -> bool', ['if len(a) != len(b):', '    return False', 'for i in range(len(a)):', '    if a[i] != b[i]:', '        return False', 'return True']],
    ['same_texts', '(a: list[str], b: list[str]) -> bool', ['if len(a) != len(b):', '    return False', 'for i in range(len(a)):', '    if a[i] != b[i]:', '        return False', 'return True']],
    ['slice_end', '(i: int, low: int, n: int) -> int', ['k = i', 'if k < 0:', '    k = k + n', 'if k > n:', '    k = n', 'if k < low:', '    k = low', 'return k']]
  ];
  var NAMES = HELPERS.map(function (h) { return h[0]; });
  function source(src) {
    var text = String(src), names = {};
    NAMES.forEach(function (n) { var m = n; while (new RegExp('\\b' + m + '\\b').test(text)) { m += '_chk'; } names[n] = m; });
    var body = HELPERS.map(function (h) { return 'def ' + h[0] + h[1] + ':\n' + h[2].map(function (l) { return '    ' + l; }).join('\n') + '\n'; }).join('\n');
    body = body.replace(new RegExp('\\b(' + NAMES.join('|') + ')\\b', 'g'), function (m) { return names[m]; }).replace(/\bLIMIT_F\b/g, '9000000000000000.5').replace(/\bLIMIT\b/g, '9007199254740991');
    return { text: text.replace(/\n*$/, '\n') + '\n' + body, names: names };
  }

  // ---------- a variable that may be read before it is set ----------
  function assigned(ir0, to, prep) {
    var errors = [], typed = prep.prepare(ir0).ir, ir = IR.clone(ir0), types = {};
    IR.funcs(typed).forEach(function (f) { types[f.name] = f.locals || {}; });
    var union = function (a, b) { var o = new Set(a); b.forEach(function (x) { o.add(x); }); return o; };
    var meet = function (a, b) { if (a === null) { return b; } if (b === null) { return a; } return new Set(Array.from(a).filter(function (x) { return b.has(x); })); };
    IR.funcs(ir).forEach(function (f) {
      var params = new Set(f.params.map(function (p) { return p.name; })), vars = new Set(), declared = new Set(), loopVars = new Set();
      IR.walkStmts(f.body, function (s) { (s.globals || []).forEach(function (v) { declared.add(v); }); if (s.k === 'assign' && s.to.k === 'name') { vars.add(s.to.v); } if (s.k === 'forrange' || s.k === 'foreach') { loopVars.add(s.var); } });
      params.forEach(function (p) { vars.delete(p); }); declared.forEach(function (v) { vars.delete(v); }); loopVars.forEach(function (v) { vars.delete(v); });
      if (!vars.size) { return; }
      var unsure = new Map(); // statement -> variables it may read unset
      var lazy = new Set();
      function read(e, state, s) {
        if (!e || state === null) { return; }
        var late = new Set();
        IR.walkExpr(e, function (n) { if (n.k === 'logic') { IR.walkExpr(n.r, function (x) { late.add(x); }); } if (n.k === 'cond') { IR.walkExpr([n.a, n.b], function (x) { late.add(x); }); } });
        IR.walkExpr(e, function (n) { if (n.k === 'name' && vars.has(n.v) && !state.has(n.v)) { if (!unsure.has(s)) { unsure.set(s, new Set()); } unsure.get(s).add(n.v); if (late.has(n)) { lazy.add(n.v); } } });
      }
      // state: what is certainly set; null: this point is not reached
      function walk(list, state, breaks) {
        (list || []).forEach(function (s) {
          if (state === null) { return; }
          switch (s.k) {
            case 'assign': read(s.val, state, s); if (s.to.k === 'name') { state = union(state, [s.to.v]); } else { read(s.to, state, s); } break;
            case 'aug': read(s.to, state, s); read(s.val, state, s); break;
            case 'if': { read(s.cond, state, s); var a = walk(s.then, state, breaks), b = walk(s.else, state, breaks); state = meet(a, b); break; }
            case 'while': {
              read(s.cond, state, s);
              var mine = [], end = walk(s.body, state, mine), forever = s.cond.k === 'lit' && s.cond.v === 'true';
              var out = forever ? null : state; mine.forEach(function (x) { out = meet(out, x); }); state = out; void end; break;
            }
            case 'forrange': case 'foreach': {
              [s.from, s.to, s.step, s.iter].forEach(function (e) { read(e, state, s); });
              var brk = [], last = walk(s.body, union(state, [s.var]), brk);
              var n = function (e) { return e && e.k === 'lit' && e.t === 'int' ? +e.v : null; };
              if (s.k === 'forrange' && n(s.from) !== null && n(s.to) !== null && !s.step && n(s.from) < n(s.to) && last !== null) { brk.forEach(function (x) { last = meet(last, x); }); state = last; }
              break;
            }
            case 'brk': if (breaks) { breaks.push(state); } state = null; break;
            case 'cont': state = null; break;
            case 'ret': read(s.val, state, s); state = null; break;
            case 'raise': read(s.val, state, s); state = null; break;
            case 'expr': read(s.e, state, s); break;
          }
        });
        return state;
      }
      walk(f.body, new Set(), null);
      var flagged = new Set(); unsure.forEach(function (set) { set.forEach(function (v) { flagged.add(v); }); });
      if (!flagged.size) { return; }
      var ZERO = { int: ['int', '0'], float: ['float', '0.0'], bool: ['bool', 'false'], str: ['str', ''] }, head = [], flag = {};
      flagged.forEach(function (v) {
        var t = types[f.name][v], z = t && (ZERO[t.t] ? { k: 'lit', t: ZERO[t.t][0], v: ZERO[t.t][1] } : t.t === 'list' && t.a[0].t !== 'unknown' ? { k: 'list', items: [] } : t.t === 'dict' && t.a[0].t !== 'unknown' && t.a[1].t !== 'unknown' ? { k: 'dict', items: [] } : null);
        if (!z || lazy.has(v)) { errors.push(v + ' may be read before it is set in ' + f.name + '(): set it before the branch or loop'); return; }
        flag[v] = v + '_is_set';
        head.push({ k: 'assign', to: { k: 'name', v: v }, val: z, ty: t });
        head.push({ k: 'assign', to: { k: 'name', v: flag[v] }, val: { k: 'lit', t: 'bool', v: 'false' }, ty: T.bool });
      });
      function rewrite(list) {
        var out = [];
        (list || []).forEach(function (s) {
          var need = unsure.get(s);
          if (need) { need.forEach(function (v) { if (has(flag, v)) { out.push({ k: 'if', cond: { k: 'not', e: { k: 'name', v: flag[v] } }, then: [{ k: 'raise', val: { k: 'lit', t: 'str', v: "local variable '" + v + "' referenced before assignment" } }], pos: s.pos }); } }); }
          var c = Object.assign({}, s);
          ['then', 'else', 'body'].forEach(function (k) { if (c[k]) { c[k] = rewrite(c[k]); } });
          out.push(c);
          if (s.k === 'assign' && s.to.k === 'name' && has(flag, s.to.v)) { out.push({ k: 'assign', to: { k: 'name', v: flag[s.to.v] }, val: { k: 'lit', t: 'bool', v: 'true' } }); }
        });
        return out;
      }
      f.body = head.concat(rewrite(f.body));
    });
    return { ir: ir, errors: errors };
  }

  // ---------- how large can a whole number be, and can it be negative ----------
  // bounds: magnitude (Infinity: not known) and lowest value of every int expression, by a fixed point over the program.
  function ranges(ir, skip, limit) {
    var funcs = {}; IR.funcs(ir).forEach(function (f) { funcs[f.name] = f; });
    var size = new Map(), low = new Map(), element = 0, changed = true, round = 0;
    var TIMES = 4294967296; // how often one statement can run before anything else gives out
    var key = function (f, v) { return (f ? f.name : '') + '/' + v; };
    var scopeOf = function (f, v) { return f && f.locals && has(f.locals, v) ? key(f, v) : key(null, v); };
    var defs = new Map(); // key -> [{ e, f, plus: sign of `x = x + e` or 0 }]
    function add(k, d) { if (!defs.has(k)) { defs.set(k, []); } defs.get(k).push(d); }
    var elements = []; // what is put into a container
    var self = function (f, to, e) { // x = x + c, x[i] = x[i] + c, d[k] = d.get(k, 0) + c
      var same = function (a) {
        if (to.k === 'name') { return a.k === 'name' && a.v === to.v; }
        return a.k === 'index' || (a.k === 'call' && /^(list\.get|dict\.get|dict\.get_default)$/.test(a.op || ''));
      };
      var op = e.k === 'bin' ? e.op : e.k === 'call' && /^checked_(add|sub)/.test(e.fn || '') ? (/add/.test(e.fn) ? '+' : '-') : null;
      if (op !== '+' && op !== '-') { return null; }
      var l = e.k === 'bin' ? e.l : e.args[0], r = e.k === 'bin' ? e.r : e.args[1];
      var mentions = function (x) { var y = false; if (to.k === 'name') { IR.walkExpr(x, function (n) { if (n.k === 'name' && n.v === to.v) { y = true; } }); } return y; };
      if (same(l) && !mentions(r)) { return { e: r, f: f, plus: op === '+' ? 1 : -1 }; }
      if (op === '+' && same(r) && !mentions(l)) { return { e: l, f: f, plus: 1 }; }
      return null;
    };
    function statement(f, s) {
      if (s.k === 'assign' && s.to.k === 'name') { add(scopeOf(f, s.to.v), self(f, s.to, s.val) || { e: s.val, f: f, plus: 0 }); }
      if (s.k === 'assign' && s.to.k === 'index') { elements.push(self(f, s.to, s.val) || { e: s.val, f: f, plus: 0 }); elements.push({ e: s.to.i, f: f, plus: 0 }); }
      if (s.k === 'aug') {
        var d = /^[+-]$/.test(s.op) ? { e: s.val, f: f, plus: s.op === '+' ? 1 : -1 } : { e: { k: 'bin', op: s.op, l: s.to, r: s.val, ty: s.to.ty }, f: f, plus: 0 };
        if (s.to.k === 'name') { add(scopeOf(f, s.to.v), d); } else { elements.push(d); }
      }
      if (s.k === 'forrange') { add(scopeOf(f, s.var), { range: s, f: f }); }
      if (s.k === 'foreach') { add(scopeOf(f, s.var), { item: s.iter, f: f }); }
      if (s.k === 'ret' && s.val && f) { add('return ' + f.name, { e: s.val, f: f, plus: 0 }); }
      each(s, function (e) {
        // numbers read from text are as large as they are written
        if (e.k === 'call' && /^(str\.split_ints|json\.loads)$/.test(e.op || '')) { elements.push({ e: { k: 'read', ty: T.int }, f: f, plus: 0 }); }
        if (e.k === 'list') { e.items.forEach(function (x) { elements.push({ e: x, f: f, plus: 0 }); }); }
        if (e.k === 'dict') { e.items.forEach(function (p) { elements.push({ e: p[0], f: f, plus: 0 }); elements.push({ e: p[1], f: f, plus: 0 }); }); }
        if (e.k === 'call' && /^(list\.append|list\.insert|list\.filled|set\.add|dict\.put)$/.test(e.op || '')) {
          var from = e.op === 'list.filled' ? 0 : e.op === 'dict.put' ? 1 : e.args.length - 1, x = e.args[from];
          elements.push((e.op === 'dict.put' && self(f, { k: 'index' }, x)) || { e: x, f: f, plus: 0 });
        }
        if (e.k === 'call' && e.fn && funcs[e.fn] && !skip.has(e.fn)) {
          e.args.forEach(function (a, i) {
            var g = funcs[e.fn], p = g.params[i]; if (!p) { return; }
            add(key(g, p.name), (f === g && self(f, { k: 'name', v: p.name }, a)) || { e: a, f: f, plus: 0 });
          });
        }
      });
    }
    var scopes = IR.funcs(ir).filter(function (f) { return !skip.has(f.name); }).map(function (f) { return [f, f.body]; }).concat([[null, ir.body.filter(function (s) { return s.k !== 'func'; })]]);
    scopes.forEach(function (x) { IR.walkStmts(x[1], function (s) { statement(x[0], s); }); });
    var lit = function (e) { return e && e.k === 'lit' && e.t === 'int' ? Number(e.v) : e && e.k === 'un' && e.op === '-' && e.e.k === 'lit' && e.e.t === 'int' ? -Number(e.e.v) : null; };
    function magnitude(e, f) {
      if (!e) { return Infinity; }
      if (e.ty && e.ty.t === 'bool') { return 1; }
      switch (e.k) {
        case 'lit': return e.t === 'int' ? Math.abs(Number(e.v)) : e.t === 'bool' ? 1 : Infinity;
        case 'name': { var k = scopeOf(f, e.v); return size.has(k) ? size.get(k) : defs.has(k) ? 0 : Infinity; }
        case 'un': return magnitude(e.e, f) + (e.op === '~' ? 1 : 0);
        case 'cond': return Math.max(magnitude(e.a, f), magnitude(e.b, f));
        case 'logic': return Math.max(magnitude(e.l, f), magnitude(e.r, f));
        case 'index': return element;
        case 'bin': {
          var a = magnitude(e.l, f), b = magnitude(e.r, f);
          if (e.op === '+' || e.op === '-') { return Math.min(a + b, Infinity); }
          if (e.op === '*') { return a === 0 || b === 0 ? 0 : a * b; }
          if (e.op === '>>') { return a; }
          if (e.op === '&' || e.op === '|' || e.op === '^') { return 2 * Math.max(a, b) + 1; }
          if (e.op === '<<') { var n = lit(e.r); return n !== null && n >= 0 && n < 63 ? a * Math.pow(2, n) : Infinity; }
          return Infinity;
        }
        case 'call': {
          var x = e.args || [];
          if (e.fn) { if (skip.has(e.fn)) { return /^(wrap_index|slice_end)/.test(e.fn) ? 2147483648 : limit; } var r = 'return ' + e.fn; return size.has(r) ? size.get(r) : defs.has(r) ? 0 : Infinity; }
          if (/^(coll\.len|str\.find|list\.index_of)$/.test(e.op)) { return 2147483648; }
          if (e.op === 'str.char_code') { return 1114111; }
          if (e.op === 'int.floordiv') { return magnitude(x[0], f) + 1; }
          if (e.op === 'int.mod') { var m = magnitude(x[1], f); return m < Infinity ? m : magnitude(x[0], f); }
          if (e.op === 'int.pow') { var p = magnitude(x[0], f), q = lit(x[1]); return q !== null && q >= 0 ? Math.pow(p, q) : Infinity; }
          if (e.op === 'num.abs') { return magnitude(x[0], f); }
          if (e.op === 'math.gcd' || e.op === 'num.min' || e.op === 'num.max') { return Math.max(magnitude(x[0], f), magnitude(x[1], f)); }
          if (/^(list\.(get|pop|min|max)|dict\.get|dict\.get_default)$/.test(e.op)) { return e.op === 'dict.get_default' ? Math.max(element, magnitude(x[2], f)) : element; }
          if (e.op === 'list.sum') { return element * TIMES; }
          if (e.op === 'conv.int') { return x[0].ty && x[0].ty.t === 'bool' ? 1 : x[0].ty && x[0].ty.t === 'int' ? magnitude(x[0], f) : Infinity; }
          return Infinity;
        }
      }
      return Infinity;
    }
    function lowest(e, f) {
      if (!e) { return -Infinity; }
      var v = lit(e); if (v !== null) { return v; }
      switch (e.k) {
        case 'name': { var k = scopeOf(f, e.v); return low.has(k) ? low.get(k) : defs.has(k) ? Infinity : -Infinity; }
        case 'cond': return Math.min(lowest(e.a, f), lowest(e.b, f));
        case 'bin': {
          var a = lowest(e.l, f), b = lowest(e.r, f);
          if (e.op === '+') { return a === Infinity || b === Infinity ? Infinity : a + b; }
          if (e.op === '-') { var n = lit(e.r); return n !== null ? a - n : -Infinity; }
          if (e.op === '*') { return a >= 0 && b >= 0 ? 0 : -Infinity; }
          return -Infinity;
        }
        case 'call': {
          var x = e.args || [];
          if (e.fn) { if (/^(wrap_index|slice_end)/.test(e.fn)) { return 0; } var r = 'return ' + e.fn; return !skip.has(e.fn) && low.has(r) ? low.get(r) : -Infinity; }
          if (e.op === 'coll.len' || e.op === 'num.abs' || e.op === 'str.char_code') { return 0; }
          if (e.op === 'int.floordiv') { var d = lowest(x[1], f), t = lowest(x[0], f); return t >= 0 && d > 0 ? 0 : d > 0 && t > -Infinity ? Math.min(t, -1) : -Infinity; }
          if (e.op === 'int.mod') { return lowest(x[1], f) > 0 ? 0 : -Infinity; }
          if (e.op === 'num.min') { return Math.min(lowest(x[0], f), lowest(x[1], f)); }
          if (e.op === 'num.max') { return Math.max(lowest(x[0], f), lowest(x[1], f)); }
          return -Infinity;
        }
      }
      return -Infinity;
    }
    function whole(e) { return !e || !e.ty || !/^(str|float|list|dict|set|void)$/.test(e.ty.t); }
    function bound(list) {
      var base = 0, step = 0;
      list.forEach(function (d) {
        var v;
        if (d.range) { var s = d.range; v = Math.max(magnitude(s.from, d.f), magnitude(s.to, d.f)) + (s.step ? magnitude(s.step.e || s.step, d.f) : 1); base = Math.max(base, v); }
        else if (d.item) { base = Math.max(base, d.item.ty && d.item.ty.t === 'str' ? Infinity : element); }
        else if (d.plus) { step += magnitude(d.e, d.f) * TIMES; }
        else if (whole(d.e)) { base = Math.max(base, magnitude(d.e, d.f)); }
      });
      return base + step;
    }
    function floor_(list) {
      var least = Infinity, down = false;
      list.forEach(function (d) {
        var v;
        if (d.range) { var s = d.range, up = !s.step || lit(s.step) > 0; v = up ? lowest(s.from, d.f) : lowest(s.to, d.f) + 1; }
        else if (d.item) { v = -Infinity; }
        else if (d.plus) { if (!(d.plus > 0 && lowest(d.e, d.f) >= 0)) { down = true; } return; }
        else if (whole(d.e)) { v = lowest(d.e, d.f); }
        else { return; }
        least = Math.min(least, v);
      });
      return down ? -Infinity : least;
    }
    while (changed && round < 60) {
      changed = false; round++;
      var el = bound(elements); if (el > element) { element = round > 12 ? Infinity : el; changed = true; }
      defs.forEach(function (list, k) {
        var v = bound(list), old = size.has(k) ? size.get(k) : 0;
        if (v > old || !size.has(k)) { size.set(k, round > 12 && v > old ? Infinity : v); changed = true; }
        var w = floor_(list), was = low.has(k) ? low.get(k) : Infinity;
        if (w < was) { low.set(k, round > 12 ? -Infinity : w); changed = true; }
      });
    }
    return { magnitude: magnitude, lowest: lowest };
  }

  // ---------- a variable, parameter or result that holds values of different types ----------
  function dynamic(ir, to, skip, err) {
    var json = false, dumps = false, floats = false;
    var anyIn = function (t) { return !!t && (t.t === 'any' || (t.a || []).some(anyIn)); };
    var flt = function (t) { return !!t && (t.t === 'float' || (t.a || []).some(flt)); };
    var funcs = {}; IR.funcs(ir).forEach(function (f) { funcs[f.name] = f; });
    IR.walkStmts(ir.body, function (s) { each(s, function (e) { if (e.k === 'call' && e.op === 'json.loads') { json = true; } if (e.k === 'call' && e.op === 'json.dumps') { dumps = true; if (flt(e.args[0].ty)) { floats = true; } } }); });
    if (dumps && (to === 'cs' || to === 'pl')) { err('json.dumps is not converted to this language'); }
    if (floats && (to === 'nodejs' || to === 'ts')) { err('json.dumps of floats: JavaScript would write 1.0 as 1'); }
    var script = to === 'nodejs' || to === 'ts' || to === 'rb';
    var list = IR.funcs(ir).filter(function (f) { return !skip.has(f.name); });
    // what is done with such a value
    function uses(f) {
      IR.walkStmts(f.body, function (s) {
        var late = function (e) { return e && e.ty && e.ty.t === 'any'; };
        if ((s.k === 'if' || s.k === 'while') && late(s.cond) && (script || to === 'pl')) { err('the truth of a value whose type is not known: compare it instead', s); }
        if (s.k === 'foreach' && late(s.iter) && (script || to === 'pl')) { err('a loop over a value whose type is not known', s); }
        if (s.k === 'aug' && (late(s.to) || late(s.val)) && to !== 'py' && to !== 'rb') { err('arithmetic on a value whose type is not known', s); }
        each(s, function (e) {
          if (e.k === 'bin' && (late(e.l) || late(e.r)) && to !== 'rb') { err('arithmetic on a value whose type is not known', e); }
          if (e.k === 'cmp' && (late(e.l) || late(e.r)) && to === 'pl') { err('a comparison of a value whose type is not known', e); }
          if (e.k === 'call' && e.op && e.args[0] && late(e.args[0]) && (script || to === 'pl') && !/^(list\.get|dict\.get|io\.print_line|conv\.str|conv\.int|conv\.float|coll\.len)$/.test(e.op)) { err(e.op + ' of a value whose type is not known', e); }
          if (e.k === 'call' && e.op === 'coll.len' && late(e.args[0]) && to === 'rb') { return; }
        });
      });
    }
    list.forEach(uses);
    if (json) { return; } // the writers say which languages have a value for any JSON
    var mixed = [];
    list.forEach(function (f) {
      f.params.forEach(function (p) { if (anyIn(p.ty)) { mixed.push({ f: f, name: p.name, param: true }); } });
      Object.keys(f.locals || {}).forEach(function (v) { if (anyIn(f.locals[v]) && !f.params.some(function (p) { return p.name === v; })) { mixed.push({ f: f, name: v }); } });
      if (anyIn(f.ret)) { mixed.push({ f: f, ret: true }); }
    });
    if (!mixed.length) { return; }
    if (!script) { mixed.forEach(function (m) { err((m.ret ? 'the result of ' + m.f.name + '()' : m.name + ' in ' + m.f.name + '()') + ' holds values of different types: not converted to this language', m.f); }); return; }
    // JavaScript and Ruby hold any value (what prints it writes True, None and refuses lists); JavaScript alone cannot tell 1.0 from 1
    if (to === 'rb') { return; }
    var bad = false;
    mixed.forEach(function (m) {
      IR.walkStmts(ir.body, function (s) {
        each(s, function (e) { if (e.k === 'call' && m.param && e.fn === m.f.name) { var i = m.f.params.findIndex(function (p) { return p.name === m.name; }); if (e.args[i] && flt(e.args[i].ty)) { bad = true; } } });
      });
      IR.walkStmts(m.f.body, function (s) { if (!m.param && !m.ret && s.k === 'assign' && s.to.k === 'name' && s.to.v === m.name && flt(s.val.ty)) { bad = true; } if (m.ret && s.k === 'ret' && s.val && flt(s.val.ty)) { bad = true; } });
    });
    if (bad) { err('a value that may be a float as well as something else: JavaScript would write 1.0 as 1'); }
  }

  // Does any function call itself, directly or through others?
  function recursive(ir) {
    var calls = {}; IR.funcs(ir).forEach(function (f) { var c = calls[f.name] = []; IR.walkStmts(f.body, function (s) { each(s, function (e) { if (e.k === 'call' && e.fn) { c.push(e.fn); } }); }); });
    return Object.keys(calls).some(function (start) {
      var seen = new Set(), todo = calls[start].slice();
      while (todo.length) { var n = todo.pop(); if (n === start) { return true; } if (!seen.has(n) && calls[n]) { seen.add(n); todo.push.apply(todo, calls[n]); } }
      return false;
    });
  }

  // functions that reach each other: C++ must be told of them before the first call
  function mutual(ir) {
    var calls = {}; IR.funcs(ir).forEach(function (f) { var c = calls[f.name] = []; IR.walkStmts(f.body, function (s) { each(s, function (e) { if (e.k === 'call' && e.fn) { c.push(e.fn); } }); }); });
    var reach = function (a, b) { var seen = new Set(), todo = calls[a].slice(); while (todo.length) { var n = todo.pop(); if (n === b) { return true; } if (!seen.has(n) && calls[n]) { seen.add(n); todo.push.apply(todo, calls[n]); } } return false; };
    return Object.keys(calls).filter(function (a) { return Object.keys(calls).some(function (b) { return a !== b && reach(a, b) && reach(b, a); }); });
  }

  // ---------- what has no faithful form ----------
  function meaning(ir, to, skip, err, R) {
    var funcs = {}; IR.funcs(ir).forEach(function (f) { funcs[f.name] = f; });
    var cont = function (t) { return !!t && (t.t === 'list' || t.t === 'dict' || t.t === 'set'); };
    var isNone = function (e) { return !!e && e.k === 'lit' && e.t === 'none'; };
    var nullable = /^(nodejs|ts|rb|pl)$/.test(to);
    var root = function (e) { while (e && (e.k === 'index' || (e.k === 'call' && /^(list\.get|dict\.get)$/.test(e.op || '')))) { e = e.k === 'index' ? e.o : e.args[0]; } return e && e.k === 'name' ? e.v : null; };
    var CHANGE = /^(list\.(append|pop|insert|sort|reverse)|dict\.(put|delete)|set\.(add|remove|discard))$/;
    function changes(body, name) {
      var yes = false;
      IR.walkStmts(body, function (s) {
        if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'index' && root(s.to) === name) { yes = true; }
        if (s.k === 'aug' && s.to.k === 'name' && s.to.v === name && cont(s.to.ty)) { yes = true; }
        each(s, function (e) { if (e.k === 'call' && e.op && CHANGE.test(e.op) && root(e.args[0]) === name) { yes = true; } if (e.k === 'call' && e.fn && funcs[e.fn] && !skip.has(e.fn)) { e.args.forEach(function (a, i) { var p = funcs[e.fn].params[i]; if (p && root(a) === name && funcs[e.fn].body !== body && changes(funcs[e.fn].body, p.name)) { yes = true; } }); } });
      });
      return yes;
    }
    // every way through ends in a return with a value or an error
    function ends(list) {
      return (list || []).some(function (s) {
        if (s.k === 'ret') { return !!s.val; }
        if (s.k === 'raise') { return true; }
        if (s.k === 'if') { return ends(s.then) && ends(s.else); }
        if (s.k === 'while' && s.cond.k === 'lit' && s.cond.v === 'true') { var out = false; (function look(b) { (b || []).forEach(function (x) { if (x.k === 'brk') { out = true; } if (x.k === 'if') { look(x.then); look(x.else); } }); })(s.body); return !out; }
        return false;
      });
    }
    IR.funcs(ir).forEach(function (f) {
      if (skip.has(f.name)) { return; }
      var valued = false, empty = false;
      IR.walkStmts(f.body, function (s) { if (s.k === 'ret') { if (s.val && !isNone(s.val)) { valued = true; } else { empty = true; } } });
      if (valued && (empty || !ends(f.body))) { err(f.name + '() returns a value on some paths and None on others', f); }
    });
    var scopes = IR.funcs(ir).filter(function (f) { return !skip.has(f.name); }).map(function (f) { return f.body; }).concat([ir.body.filter(function (s) { return s.k !== 'func'; })]);
    scopes.forEach(function (body) {
      IR.walkStmts(body, function (s) {
        each(s, function (e) {
          if (e.k !== 'cmp') { return; }
          var none = isNone(e.l) || isNone(e.r);
          if ((e.op === 'is' || e.op === 'is not') && !none) { err('"is" compares whether two names are one object: not converted', e); }
          if (none && !nullable) { err('comparing with None is not converted to this language', e); }
        });
        if (s.k === 'foreach' && s.iter.k === 'name' && cont(s.iter.ty)) {
          var over = s.iter.v, grows = false;
          IR.walkStmts(s.body, function (x) { each(x, function (e) { if (e.k === 'call' && /^(dict\.delete|list\.(append|pop|insert)|set\.(add|remove|discard))$/.test(e.op || '') && root(e.args[0]) === over) { grows = true; } if (e.k === 'call' && e.fn && funcs[e.fn] && !skip.has(e.fn)) { e.args.forEach(function (a, i) { var p = funcs[e.fn].params[i]; if (p && root(a) === over && changes(funcs[e.fn].body, p.name)) { grows = true; } }); } }); });
          // d[k] = ... with a key other than the one the loop is at may add a key
          if (s.iter.ty.t === 'dict') { IR.walkStmts(s.body, function (x) { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'index' && x.to.o.k === 'name' && x.to.o.v === over && !(x.to.i.k === 'name' && x.to.i.v === s.var)) { grows = true; } }); }
          if (grows) { err('the ' + s.iter.ty.t + ' being walked is changed inside the loop', s); }
        }
      });
    });
    scopes.forEach(function (body) {
      IR.walkStmts(body, function (s) {
        if (s.k === 'aug' && s.val.ty && s.val.ty.t === 'bool' && /^[-+*]$/.test(s.op)) { err('arithmetic on True and False (write 1 if ... else 0)', s); }
        if (s.k === 'aug' && /^(\/\/|%|\*\*)$/.test(s.op)) { err(s.op + '= on numbers that are not whole is not converted', s); }
        if (s.k === 'foreach' && s.iter.ty && s.iter.ty.t === 'str' && /^(java|cs|cpp|c)$/.test(to)) { err('a loop over the characters of what is not a name or a text: give it a name first', s); }
        each(s, function (e) {
          if (e.k === 'call' && e.fn && e.fn !== 'set' && !funcs[e.fn]) { err(e.fn + '() with these arguments is not converted', e); }
          if (e.k === 'call' && /^num\.(min|max)$/.test(e.op || '') && e.args.some(function (a) { return a.ty && a.ty.t === 'str'; }) && /^(java|cs|c)$/.test(to)) { err('min() or max() of texts is not converted to this language', e); }
          if (e.k === 'call' && e.op === 'conv.str' && isNone(e.args[0]) && /^(java|cs|cpp|c)$/.test(to)) { err('str() of None is not converted to this language', e); }
          var bits = (e.k === 'bin' && /^(&|\||\^|<<|>>)$/.test(e.op) && !(e.l.ty && e.l.ty.t === 'set')) || (e.k === 'un' && e.op === '~');
          if (bits && to === 'pl') { if (e.k === 'un' || !(R.lowest(e.l, null) >= 0 && R.lowest(e.r, null) >= 0)) { err('Perl treats negative numbers as unsigned in bit operations', e); } }
          var truth = function (t) { return !!t && t.t === 'bool'; };
          if ((e.k === 'bin' && /^(\+|-|\*|\/|\/\/|%|\*\*)$/.test(e.op) && (truth(e.l.ty) || truth(e.r.ty))) || (e.k === 'call' && (e.op === 'int.floordiv' || e.op === 'int.mod' || e.op === 'num.div') && (truth(e.args[0].ty) || truth(e.args[1].ty))) || (e.k === 'call' && e.op === 'list.sum' && e.args[0].ty && e.args[0].ty.a && truth(e.args[0].ty.a[0]))) { err('arithmetic on True and False (write 1 if ... else 0)', e); }
          if (e.k === 'cmp' && /^[<>]=?$/.test(e.op) && e.l.ty && /^(list|dict|set)$/.test(e.l.ty.t) && !/^(cpp|rust)$/.test(to)) { err('ordering lists is not converted to this language', e); }
          if (e.k === 'bin' && /^(\/\/|%|\*\*)$/.test(e.op)) { err(e.op + ' on values that are not whole numbers is not converted', e); }
          if (e.k === 'call' && /^(list\.(sorted|min|max|reverse|copy|sum)|str\.split_sep)$/.test(e.op || '') && e.args.length === 1 && e.args[0].ty && e.args[0].ty.t === 'str' && /^list\./.test(e.op) && !/^(nodejs|ts|pl|cs|cpp)$/.test(to)) { err(e.op.slice(5) + '() of a text is not converted to this language', e); }
        });
      });
    });
    // MATLAB has one kind of number: float() of a whole number is printed without its .0
    if (to === 'matlab') {
      var made = new Set(), ofInt = function (e) { return e && e.k === 'call' && e.op === 'conv.float' && e.args[0].ty && e.args[0].ty.t !== 'str' && e.args[0].ty.t !== 'float'; };
      scopes.forEach(function (body) { IR.walkStmts(body, function (s) { if (s.k === 'assign' && s.to.k === 'name' && ofInt(s.val)) { made.add(s.to.v); } }); });
      scopes.forEach(function (body) { IR.walkStmts(body, function (s) { each(s, function (e) { if (e.k === 'call' && (e.op === 'conv.str' || e.op === 'io.print_line') && (ofInt(e.args[0]) || (e.args[0].k === 'name' && made.has(e.args[0].v)))) { err('MATLAB would print float() of a whole number without .0', e); } }); }); });
    }
    // C++ copies a list or dictionary where Python hands on the same one: refused where that would show
    if (to !== 'cpp') { return; }
    scopes.forEach(function (body) {
      var bad = function (s) { err('two names for one list or dictionary: C++ would copy it', s); };
      var order = []; IR.walkStmts(body, function (s) { order.push(s); });
      var changedAfter = function (name, at) { return changes(order.slice(at + 1), name); };
      // a name that gets a new value in the block and is not mentioned again after it was handed on: nothing can tell a copy from the same one
      var count = function (list, name) { var n = 0; IR.walkStmts(list, function (x) { each(x, function (e) { if (e.k === 'name' && e.v === name) { n++; } }); }); return n; };
      var blockOf = new Map();
      (function walk(list) { (list || []).forEach(function (x) { blockOf.set(x, list); walk(x.then); walk(x.else); walk(x.body); }); })(body);
      var dead = function (s, name) {
        var block = blockOf.get(s), at = block.indexOf(s);
        var fresh = block.slice(0, at).some(function (x) { return x.k === 'assign' && x.to.k === 'name' && x.to.v === name && (x.val.k === 'list' || x.val.k === 'dict' || (x.val.k === 'call' && x.val.op && !/^(list\.get|dict\.get)$/.test(x.val.op))); });
        return fresh && !count(block.slice(at + 1), name) && count(block, name) === count(body, name);
      };
      order.forEach(function (s, at) {
        if (s.k === 'assign' && cont(s.val.ty)) {
          var from = s.val.k === 'name' || s.val.k === 'index' || (s.val.k === 'call' && /^(list\.get|dict\.get)$/.test(s.val.op || '')) ? root(s.val) : null;
          if (from && !(s.val.k === 'name' && dead(s, from)) && (changes(body, from) || (s.to.k === 'name' && changes(body, s.to.v)))) { bad(s); }
          if (s.val.k === 'call' && s.val.op === 'list.filled' && cont(s.val.args[0].ty) && s.to.k === 'name') { var nested = false; IR.walkStmts(body, function (x) { if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'index' && x.to.o.k !== 'name' && root(x.to) === s.to.v) { nested = true; } each(x, function (e) { if (e.k === 'call' && e.op && CHANGE.test(e.op) && e.args[0].k !== 'name' && root(e.args[0]) === s.to.v) { nested = true; } }); }); if (nested) { bad(s); } }
        }
        each(s, function (e) {
          if (e.k !== 'call' || !/^(list\.append|list\.insert|dict\.put)$/.test(e.op || '')) { return; }
          var v = e.args[e.args.length - 1];
          if (cont(v.ty) && v.k === 'name' && !dead(s, v.v) && changedAfter(v.v, at)) { bad(s); }
        });
      });
    });
  }

  // ---------- the sum of no floats ----------
  // sum([]) is the whole number 0, printed "0", also when the list would have held floats. Where that 0 only meets floats (x + 1.5, a comparison,
  // "%.2f") 0.0 is the same; where it is printed as it stands, "0" is written; where it could be seen some other way, an empty list fails loudly.
  function sums(ir, skip) {
    var funcs = {}; IR.funcs(ir).forEach(function (f) { funcs[f.name] = f; });
    var isSum = function (e) { return !!e && e.k === 'call' && e.op === 'list.sum' && e.args[0].ty && e.args[0].ty.t === 'list' && e.args[0].ty.a[0].t === 'float'; };
    var scopes = IR.funcs(ir).filter(function (f) { return !skip.has(f.name); }).map(function (f) { return { f: f, body: f.body }; }).concat([{ f: null, body: ir.body.filter(function (s) { return s.k !== 'func'; }) }]);
    var tainted = function (e, held) { return isSum(e) || (e.k === 'name' && held.has(e.v)); };
    // is a value that may be the whole 0 safe where it stands?
    function safe(e, parent, held) {
      if (!parent) { return false; }
      if (parent.k === 'cmp') { return true; }
      if (parent.k === 'bin' && /^[-+*\/]$/.test(parent.op)) { var other = parent.l === e ? parent.r : parent.l; return !!other.ty && other.ty.t === 'float' && !tainted(other, held); }
      return parent.k === 'call' && (/^(fmt\.fixed|conv\.int|conv\.float|math\.sqrt|math\.floor|math\.ceil|coll\.len)$/.test(parent.op || '') || (parent.op === 'num.div' && !tainted(parent.args[0] === e ? parent.args[1] : parent.args[0], held)));
    }
    function walk(e, parent, see) {
      if (!e || typeof e !== 'object') { return; }
      if (Array.isArray(e)) { e.forEach(function (x) { walk(x, parent, see); }); return; }
      if (e.k) { see(e, parent); }
      Object.keys(e).forEach(function (k) { if (k !== 'ty' && e[k] && typeof e[k] === 'object') { walk(e[k], e.k ? e : parent, see); } });
    }
    // every read of `name` in a scope, or every call of the function `fn`, is a safe place
    var asked = new Set();
    function allSafe(scope, name) {
      var key = (scope.f ? scope.f.name : '') + '/' + name; if (asked.has(key)) { return false; } asked.add(key);
      var good = true, held = new Set([name]);
      IR.walkStmts(scope.body, function (s) {
        if (s.k === 'ret' && s.val && s.val.k === 'name' && s.val.v === name) { good = good && !!scope.f && callsSafe(scope.f.name); return; }
        if (s.k === 'aug' && s.to.k === 'name' && s.to.v === name) { good = false; }
        if (s.k === 'assign' && s.val.k === 'name' && s.val.v === name) { good = false; }
        FIELDS.forEach(function (k) { if (s[k] && typeof s[k] === 'object' && !(k === 'to' && s.to.k === 'name')) { walk(s[k], null, function (e, parent) { if (e.k === 'name' && e.v === name && !safe(e, parent, held)) { good = false; } }); } });
      });
      asked.delete(key); return good;
    }
    function callsSafe(fn) {
      var key = 'call ' + fn; if (asked.has(key)) { return false; } asked.add(key);
      var good = true, called = false;
      scopes.forEach(function (scope) {
        IR.walkStmts(scope.body, function (s) {
          var direct = s.val && s.val.k === 'call' && s.val.fn === fn;
          if (direct && s.k === 'assign' && s.to.k === 'name') { called = true; good = good && allSafe(scope, s.to.v); return; }
          FIELDS.forEach(function (k) { if (s[k] && typeof s[k] === 'object') { walk(s[k], null, function (e, parent) { if (e.k === 'call' && e.fn === fn) { called = true; if (!safe(e, parent, new Set())) { good = false; } } }); } });
        });
      });
      asked.delete(key); return good && called;
    }
    scopes.forEach(function (scope) {
      IR.walkStmts(scope.body, function (s) {
        if (isSum(s.val) && s.k === 'assign' && s.to.k === 'name') { s.val.zero = allSafe(scope, s.to.v) ? 'float' : 'fail'; }
        else if (isSum(s.val) && s.k === 'ret' && scope.f) { s.val.zero = callsSafe(scope.f.name) ? 'float' : 'fail'; }
        FIELDS.forEach(function (k) {
          if (s[k] && typeof s[k] === 'object') { walk(s[k], null, function (e, parent) { if (!isSum(e) || e.zero) { return; } var shown = parent && parent.k === 'call' && /^(conv\.str|io\.print_line)$/.test(parent.op || ''); var a = e.args[0]; e.zero = shown && a.k === 'name' ? 'shown' : safe(e, parent, new Set()) ? 'float' : 'fail'; }); }
        });
      });
    });
  }

  // ---------- recursion ----------
  // Python gives up at 1000 frames; the other languages go on and answer. Every function on the way into a recursion is told how deep it stands.
  var DEEPEST = 999; // frames, the module's own included
  // in the Python source: which functions hold a comprehension, generator or lambda (a frame of their own), and what is called inside those
  function frames(root) {
    var out = {};
    (function walk(n, fn, inside) {
      if (n.type === 'function_definition') { var name = n.childForFieldName('name'); fn = name ? name.text : fn; inside = false; }
      if (/^(list_comprehension|set_comprehension|dictionary_comprehension|generator_expression|lambda)$/.test(n.type)) { inside = true; out[fn] = out[fn] || []; }
      if (inside && n.type === 'call') { var f = n.childForFieldName('function'); if (f && f.type === 'identifier') { out[fn].push(f.text); } }
      n.namedChildren.forEach(function (c) { walk(c, fn, inside); });
    })(root, '', false);
    return out;
  }
  function depth(ir, skip, comp, err) {
    var funcs = {}; IR.funcs(ir).forEach(function (f) { if (!skip.has(f.name)) { funcs[f.name] = f; } });
    var calls = {}; Object.keys(funcs).forEach(function (n) { var c = calls[n] = new Set(); IR.walkStmts(funcs[n].body, function (s) { each(s, function (e) { if (e.k === 'call' && e.fn && funcs[e.fn]) { c.add(e.fn); } }); }); });
    var reach = function (a, b) { var seen = new Set(), todo = Array.from(calls[a]); while (todo.length) { var n = todo.pop(); if (n === b) { return true; } if (!seen.has(n)) { seen.add(n); todo.push.apply(todo, Array.from(calls[n])); } } return false; };
    var loops = Object.keys(funcs).filter(function (n) { return reach(n, n); });
    if (!loops.length) { return; }
    if (ir.entry && loops.indexOf(ir.entry) >= 0) { err('a recursive ' + ir.entry + '() is not converted'); return; }
    var deep = new Set(Object.keys(funcs).filter(function (n) { return n !== ir.entry && (loops.indexOf(n) >= 0 || loops.some(function (l) { return reach(n, l); })); }));
    Object.keys(comp).forEach(function (n) { if (comp[n].some(function (c) { return deep.has(c); })) { err('a recursive call inside a comprehension, generator or lambda takes more of Python\'s stack: write it as a loop'); } });
    // frames a function needs above itself for what it calls that does not recurse
    var height = function (n) { var h = comp[n] ? 1 : 0; calls[n].forEach(function (c) { if (!deep.has(c)) { h = Math.max(h, 1 + height(c)); } }); return h; };
    var all = ''; IR.walkStmts(ir.body, function (s) { each(s, function (e) { if (e.k === 'name') { all += ' ' + e.v; } }); }); IR.funcs(ir).forEach(function (f) { all += ' ' + f.params.map(function (p) { return p.name; }).join(' ') + ' ' + Object.keys(f.locals || {}).join(' '); });
    var at = 'fa_depth'; while (new RegExp('\\b' + at + '\\b').test(all)) { at += '_d'; }
    var number = function (v) { return { k: 'lit', t: 'int', v: String(v), ty: T.int }; };
    var here = { k: 'name', v: at, ty: T.int };
    var program = !!ir.entry || ir.body.some(function (s) { var yes = false; if (s.k !== 'func') { each(s, function (e) { if (e.k === 'call' && e.fn && deep.has(e.fn)) { yes = true; } }); } return yes; });
    // what each deep function is called inside the program: its own name, or a second one when others may call it from outside
    var inner = {}; deep.forEach(function (n) { var m = n; if (!program) { m = n + '_at'; while (funcs[m]) { m += '_d'; } } inner[n] = m; });
    function pass(list, next) { IR.walkStmts(list, function (s) { each(s, function (e) { if (e.k === 'call' && e.fn && deep.has(e.fn) && !e.told) { e.fn = inner[e.fn]; e.args = [next()].concat(e.args); e.told = true; } }); }); }
    var wrappers = [];
    Object.keys(funcs).forEach(function (n) {
      var f = funcs[n];
      if (!deep.has(n)) { if (n === ir.entry) { pass(f.body, function () { return number(f.made ? 2 : 3); }); } else if (Array.from(calls[n]).some(function (c) { return deep.has(c); })) { err(n + '() calls a recursion: not converted'); } return; }
      var room = DEEPEST - height(n);
      if (!program) {
        var call = { k: 'call', fn: inner[n], args: [number(2)].concat(f.params.map(function (p) { return { k: 'name', v: p.name, ty: p.ty }; })), ty: f.ret, told: true };
        wrappers.push(Object.assign({}, f, { params: f.params.map(function (p) { return Object.assign({}, p); }), locals: {}, body: [f.ret && f.ret.t === 'void' ? { k: 'expr', e: call } : { k: 'ret', val: call }] }));
      }
      pass(f.body, function () { return { k: 'bin', op: '+', l: Object.assign({}, here), r: number(1), ty: T.int }; });
      f.name = inner[n];
      f.params = [{ name: at, ty: T.int }].concat(f.params);
      f.body = [{ k: 'if', cond: { k: 'cmp', op: '>', l: Object.assign({}, here), r: number(room), ty: T.bool }, then: [{ k: 'raise', val: { k: 'lit', t: 'str', v: 'maximum recursion depth exceeded', ty: T.str } }] }].concat(f.body);
    });
    pass(ir.body.filter(function (s) { return s.k !== 'func'; }), function () { return number(2); });
    ir.body = ir.body.concat(wrappers);
  }

  // ---------- Perl's zero ----------
  // Perl does whole-number sums on whole-valued floats and loses the sign of -0.0; float operations go through helpers that keep it
  var ZERO_PL = {
    fa_negzero: 'sub fa_negzero { return POSIX::copysign(0, -1); }',
    fa_isneg: 'sub fa_isneg { my ($x) = @_; return $x < 0 || ($x == 0 && sprintf("%.1f", $x) eq "-0.0"); }',
    fa_fmul: 'sub fa_fmul { my ($a, $b) = @_; my $r = $a * $b; return $r unless $r == 0; return fa_isneg($a) != fa_isneg($b) ? fa_negzero() : 0.0; }',
    fa_fdiv: 'sub fa_fdiv { my ($a, $b) = @_; my $r = $a / $b; return $r unless $r == 0; return fa_isneg($a) != fa_isneg($b) ? fa_negzero() : 0.0; }',
    fa_fadd: 'sub fa_fadd { my ($a, $b) = @_; my $r = $a + $b; return $r unless $r == 0; return fa_isneg($a) && fa_isneg($b) ? fa_negzero() : 0.0; }',
    fa_fsub: 'sub fa_fsub { my ($a, $b) = @_; my $r = $a - $b; return $r unless $r == 0; return fa_isneg($a) && !fa_isneg($b) ? fa_negzero() : 0.0; }',
    fa_fneg: 'sub fa_fneg { my ($x) = @_; return -$x unless $x == 0; return fa_isneg($x) ? 0.0 : fa_negzero(); }',
    fa_unsigned: 'sub fa_unsigned { return $_[0] == 0 ? 0 : $_[0]; }',
    fa_fparse: 'sub fa_fparse { my ($t) = @_; my $v = $t + 0; return $v == 0 && $t =~ /^-/ ? fa_negzero() : $v; }'
  };
  function perlSubs(code) {
    var need = new Set(); Object.keys(ZERO_PL).forEach(function (n) { if (new RegExp('\\b' + n + '\\(').test(code)) { need.add(n); } });
    if (!need.size) { return ''; }
    need.forEach(function (n) { Object.keys(ZERO_PL).forEach(function (m) { if (ZERO_PL[n].indexOf(m + '(') > 0) { need.add(m); } }); });
    need.forEach(function (n) { Object.keys(ZERO_PL).forEach(function (m) { if (ZERO_PL[n].indexOf(m + '(') > 0) { need.add(m); } }); });
    return Object.keys(ZERO_PL).filter(function (n) { return need.has(n); }).map(function (n) { return ZERO_PL[n]; }).join('\n') + '\n';
  }

  // ---------- the rewrite ----------
  function apply(ir, to, names, options) {
    var errors = [], seen = new Set();
    var err = function (msg, n) { var m = msg + where(n); if (!seen.has(m)) { seen.add(m); errors.push(m); } };
    var helper = {}; IR.funcs(ir).forEach(function (f) { NAMES.forEach(function (n) { if (f.name === names[n]) { helper[n] = f; } }); });
    var skip = new Set(NAMES.map(function (n) { return names[n]; }));
    var limitText = LIMIT[to], limit = limitText ? Number(limitText) : Infinity, roof = limit * 0.99; // bounds are doubles: keep clear of the edge
    // the limit the helpers were written with becomes the target's
    Object.keys(helper).forEach(function (n) {
      IR.walkStmts(helper[n].body, function (s) { each(s, function (e) { if (e.k === 'lit' && e.v === String(SAFE53) && limitText) { e.v = limitText; } if (e.k === 'lit' && e.t === 'float' && e.v === '9000000000000000.5') { e.v = limit === SAFE53 ? '9007199254740991.0' : '9000000000000000000.0'; } }); });
    });
    var R = ranges(ir, skip, limit), uid = 0, fn = null, lift = null;
    dynamic(ir, to, skip, err);
    if (to !== 'py') { meaning(ir, to, skip, err, R); sums(ir, skip); }
    var bounded = !!limitText, loose = to === 'nodejs' || to === 'ts';
    var wraps = { java: 1, cs: 1, go: 1, rust: 1, matlab: 1 }, clamps = { pl: 1, cs: 1, cpp: 1, java: 1 };
    var call = function (name, args, ty, n) { return { k: 'call', fn: names[name], args: args, ty: ty, pos: n && n.pos, pure: true }; };
    var lit = function (e) { return e && e.k === 'lit' && e.t === 'int' ? Number(e.v) : e && e.k === 'un' && e.op === '-' && e.e.k === 'lit' ? -Number(e.e.v) : null; };
    var isInt = function (t) { return !!t && (t.t === 'int' || t.t === 'bool'); };
    var len = function (o) { return { k: 'call', op: 'coll.len', args: [IR.clone(o)], ty: T.int }; };
    var nonzeroLit = function (e) { var v = e.k === 'un' ? e.e : e; return v.k === 'lit' && (v.t === 'int' || v.t === 'float') && Number(v.v) !== 0; };
    var effects = function (e) { var x = false; IR.walkExpr(e, function (n) { if (n.k === 'call' && ((n.fn && !skip.has(n.fn)) || n.op === 'list.pop' || n.op === 'io.read_line')) { x = true; } }); return x; };
    var NAME = { '+': 'checked_add', '-': 'checked_sub', '*': 'checked_mul' };
    function overflows(op, l, r) { return bounded && R.magnitude({ k: 'bin', op: op, l: l, r: r }, fn) > roof; }
    function position(o, i, n) { // a position into a list or text that may be negative
      if (!wraps[to] || !o.ty || (o.ty.t !== 'list' && o.ty.t !== 'str') || R.lowest(i, fn) >= 0) { return i; }
      var isLen = function (x) { return x && x.k === 'call' && x.op === 'coll.len'; };
      if ((i.k === 'bin' && i.op === '-' && isLen(i.l) && lit(i.r) === 1) || (i.k === 'cond' && isLen(i.b))) { return i; } // what a literal -k was lowered to
      if (effects(o)) { err('an element of what a call gives, at a position that may be negative: give it a name first', n); return i; }
      return call('wrap_index', [i, len(o)], T.int, n);
    }
    var listOf = function (t, ints, texts) { return t.t === 'list' && t.a[0].t === 'int' ? ints : t.t === 'list' && t.a[0].t === 'str' ? texts : null; };
    // `x or y`, `x and y` used as a value: the language's own operator gives True or False, or judges "0" and [] its own way
    function choose(e) {
      var l = e.l, r = e.r, t = l.ty && l.ty.t;
      if (to === 'py') { return e; }
      if ((l.k !== 'name' && l.k !== 'lit') || !r.ty || !l.ty || !IR.tyEq(l.ty, r.ty) || !/^(int|float|str|list|dict)$/.test(t)) { err('"' + e.op + '" used as a value', e); return e; }
      var truth = t === 'int' || t === 'float' ? { k: 'cmp', op: '!=', l: l, r: { k: 'lit', t: t, v: t === 'int' ? '0' : '0.0', ty: l.ty }, ty: T.bool } : { k: 'cmp', op: '>', l: len(l), r: { k: 'lit', t: 'int', v: '0', ty: T.int }, ty: T.bool };
      return { k: 'cond', c: truth, a: e.op === 'or' ? IR.clone(l) : r, b: e.op === 'or' ? r : IR.clone(l), ty: l.ty };
    }
    var nonneg = function (x) { return R.lowest(x, fn) >= 0; };
    var native = function (name, args, ty) { return { k: 'call', fn: name, args: args, ty: ty, pure: true }; };
    var flt = function (x) { return !!x && !!x.ty && x.ty.t === 'float'; };
    // Perl: a float operation whose result may be a zero that has a sign
    function signed(op, l, r) {
      var sure = function (x) { return x.k === 'lit' && Number(x.v) !== 0; };
      if ((op === '+' || op === '-') && (sure(l) || sure(r))) { return null; }
      var name = { '+': 'fa_fadd', '-': 'fa_fsub', '*': 'fa_fmul', '/': 'fa_fdiv' }[op];
      return name ? native(name, [l, r], T.float) : null;
    }
    function zeros(e) {
      if (e.k === 'lit' && e.t === 'float' && Number(e.v) === 0 && /^-/.test(e.v)) { return native('fa_negzero', [], T.float); }
      if (e.k === 'un' && e.op === '-' && flt(e)) { return e.e.k === 'lit' && Number(e.e.v) !== 0 ? e : native('fa_fneg', [e.e], T.float); }
      if (e.k === 'bin' && flt(e)) { return signed(e.op, e.l, e.r) || e; }
      if (e.k !== 'call' || !e.op) { return e; }
      if (e.op === 'num.div') { return native('fa_fdiv', e.args, T.float); }
      if (/^(math\.floor|math\.ceil)$/.test(e.op) || (e.op === 'num.round' && e.args.length === 1) || (e.op === 'conv.int' && e.args[0].ty && e.args[0].ty.t !== 'str' && e.args[0].ty.t !== 'int')) { return native('fa_unsigned', [e], e.ty || T.int); }
      if (e.op === 'conv.float' && e.args[0].ty && e.args[0].ty.t === 'str') { return native('fa_fparse', [e.args[0]], T.float); }
      return e;
    }
    function expr(e) {
      if (!e || typeof e !== 'object') { return e; }
      // print(sum(v)): "0" when v is empty, as Python prints it
      if (e.k === 'call' && /^(conv\.str|io\.print_line)$/.test(e.op || '') && e.args[0] && e.args[0].zero === 'shown') {
        var text = call('float_sum_shown', [e.args[0].args[0]], T.str, e);
        if (e.op === 'conv.str') { return text; }
        e.args = [text].concat(e.args.slice(1).map(expr)); return e;
      }
      var made = walkExpr(e);
      return to === 'pl' && made && made.k ? zeros(made) : made;
    }
    function walkExpr(e) {
      ['l', 'r', 'e', 'o', 'i', 'c', 'a', 'b'].forEach(function (k) { if (e[k] && typeof e[k] === 'object' && e[k].k) { e[k] = expr(e[k]); } });
      if (e.args) { e.args = e.args.map(expr); }
      if (e.k === 'list') { e.items = e.items.map(expr); }
      if (e.k === 'dict') { e.items = e.items.map(function (p) { return [expr(p[0]), expr(p[1])]; }); }
      if (e.k === 'lit' && e.t === 'int' && bounded && BigInt(e.v) > BigInt(limitText)) { err('the number ' + e.v + ' does not fit this language', e); }
      if (e.k === 'index') { e.i = position(e.o, e.i, e); return e; }
      if (e.k === 'logic' && e.ty && e.ty.t !== 'bool') { return choose(e); }
      if (e.k === 'cmp' && to !== 'py' && (e.op === '==' || e.op === '!=') && e.l.ty && e.r.ty && /^(list|dict|set)$/.test(e.l.ty.t) && /^(nodejs|ts|cs)$/.test(to)) {
        var same = listOf(e.l.ty, 'same_ints', 'same_texts');
        if (!same || !IR.tyEq(e.l.ty, e.r.ty)) { err('comparing lists or dictionaries compares references in this language', e); return e; }
        var eq = call(same, [e.l, e.r], T.bool, e); return e.op === '==' ? eq : { k: 'not', e: eq, ty: T.bool };
      }
      if (e.k === 'bin' && e.op === '+' && e.l.ty && e.l.ty.t === 'list' && /^(java|cpp|cs)$/.test(to)) {
        var join = listOf(e.l.ty, 'joined_ints', 'joined_texts');
        if (!join || !e.r.ty || !IR.tyEq(e.l.ty, e.r.ty)) { err('joining these lists with + is not converted to this language', e); return e; }
        return call(join, [e.l, e.r], e.l.ty, e);
      }
      if (e.k === 'bin') {
        var ints = isInt(e.l.ty) && isInt(e.r.ty);
        if (ints && NAME[e.op] && overflows(e.op, e.l, e.r)) { return call(NAME[e.op], [e.l, e.r], T.int, e); }
        if (bounded && (e.op === '<<') && !(R.magnitude(e, fn) <= roof && R.lowest(e.r, fn) >= 0)) { err('a shift that may not fit this language', e); }
        if (loose && /^(&|\||\^|<<|>>)$/.test(e.op) && !(R.magnitude(e.l, fn) < 1073741824 && R.magnitude(e.r, fn) < 1073741824 && R.magnitude(e, fn) < 2147483648)) { err('bit operations in JavaScript are 32 bit: these numbers may be larger', e); }
        if (e.op === '>>' && bounded && !(lit(e.r) !== null && lit(e.r) >= 0 && lit(e.r) < 31)) { err('a shift by an amount that may be large or negative', e); }
        return e;
      }
      if (e.k !== 'call' || e.fn) { return e; }
      var a = e.args, a0 = a[0], t0 = a0 && a0.ty && a0.ty.t;
      switch (e.op) {
        case 'num.div': if (to !== 'py' && to !== 'pl' && to !== 'sh' && to !== 'c' && !nonzeroLit(a[1])) { a[1] = isInt(a[1].ty) ? call('nonzero', [a[1]], T.int, e) : call('nonzero_float', [a[1]], T.float, e); } return e;
        case 'int.floordiv': case 'int.mod': if ((loose || to === 'matlab') && !nonzeroLit(a[1])) { a[1] = call('nonzero', [a[1]], T.int, e); } return e;
        case 'int.pow': if (bounded && !(R.magnitude(e, fn) <= (to === 'cs' || to === 'pl' ? SAFE53 : roof))) { return call('checked_pow', [a0, a[1]], T.int, e); } if (bounded && lit(a[1]) < 0) { err('a negative power gives a float in Python', e); } return e;
        case 'str.replace': {
          var old = a[1], plain = old.k === 'lit' && old.v !== '';
          return to === 'pl' || (/^(nodejs|ts|sh|cs)$/.test(to) && !plain) ? call('replace_all', [a0, a[1], a[2]], T.str, e) : e;
        }
        case 'str.repeat': case 'list.filled': if (to !== 'py' && to !== 'pl' && !nonneg(a[1])) { a[1] = call('at_least_zero', [a[1]], T.int, e); } return e;
        case 'list.insert':
          if (to !== 'py' && to !== 'nodejs' && to !== 'ts' && lit(a[1]) !== 0) { if (effects(a0)) { err('insert into what a call gives: give it a name first', e); } else { a[1] = call('slice_end', [a[1], { k: 'lit', t: 'int', v: '0', ty: T.int }, len(a0)], T.int, e); } }
          return e;
        case 'list.sum':
          if (to !== 'py' && t0 === 'list' && a0.ty.a[0].t === 'float') { return call(e.zero === 'float' ? 'float_sum' : 'float_sum_some', [a0], T.float, e); }
          if (bounded && t0 === 'list' && a0.ty.a[0].t === 'int' && R.magnitude(e, fn) > roof) { return call('checked_sum', [a0], T.int, e); } if (bounded && t0 === 'set' && R.magnitude(e, fn) > roof) { err('the sum of this set may not fit this language', e); } return e;
        case 'math.sqrt': if (to !== 'py' && to !== 'pl' && !(R.lowest(a0, fn) >= 0)) { a[0] = call('non_negative', [a0], T.float, e); } return e;
        case 'math.floor': case 'math.ceil': case 'num.round': if (bounded && t0 === 'float') { a[0] = call('whole_range', [a0], T.float, e); } return e;
        case 'conv.int':
          if (to === 'rb' && t0 === 'str') { return call('parse_int', [a0], T.int, e); }
          if (bounded && t0 === 'str') { return call('parse_int', [a0], T.int, e); }
          if (bounded && t0 === 'float') { a[0] = call('whole_range', [a0], T.float, e); }
          else if (t0 !== 'int' && t0 !== 'bool' && t0 !== 'float' && t0 !== 'str' && bounded) { err('int() of a value whose type is not known', e); }
          return e;
        case 'conv.float':
          if (to !== 'py' && a0.k === 'lit' && t0 === 'str' && /^\s*[+-]?(inf|infinity|nan)\s*$/i.test(a0.v)) {
            if (/nan/i.test(a0.v) || to === 'sh') { err('float("' + a0.v + '") is not converted to this language', e); return e; }
            var inf = call('infinity', [], T.float, e); return /-/.test(a0.v) ? { k: 'un', op: '-', e: inf, ty: T.float } : inf;
          }
          if (to !== 'py' && t0 === 'str') { if (to === 'sh') { return e; } a[0] = call('float_text', [a0], T.str, e); } return e;
        case 'str.split_ints':
          if (to === 'py') { return e; }
          if (lift && a0.k === 'call' && a0.op === 'io.read_line') { var line = 'line_read' + (++uid); if (fn && fn.locals) { fn.locals[line] = T.str; } lift.push({ k: 'assign', to: { k: 'name', v: line, ty: T.str }, val: a0, decl: true, ty: T.str }); a0 = { k: 'name', v: line, ty: T.str }; } // the C reader wants one thing that reads or changes in a statement
          return call('parse_ints', [a0], IR.list(T.int), e);
        case 'str.from_code': if (to !== 'py' && !(a0.k === 'lit' && lit(a0) >= 0 && lit(a0) <= 1114111)) { a[0] = call('code_point', [a0], T.int, e); } return e;
        case 'str.char_code': if (to !== 'py' && !(a0.k === 'index' || a0.op === 'str.char_at' || (a0.k === 'lit' && Array.from(a0.v).length === 1))) { a[0] = call('one_char', [a0], T.str, e); } return e;
        case 'list.get': case 'str.char_at': if (!e.inRange) { a[1] = position(a0, a[1], e); } return e;
        case 'list.slice': case 'str.slice': {
          if (!clamps[to]) { return e; }
          if (effects(a0)) { err('a slice of what a call gives: give it a name first', e); return e; }
          var whole = a[2].k === 'call' && a[2].op === 'coll.len';
          if (!(lit(a[1]) === 0)) { a[1] = call('slice_end', [a[1], { k: 'lit', t: 'int', v: '0', ty: T.int }, len(a0)], T.int, e); }
          if (!(whole && lit(a[1]) === 0)) { a[2] = whole ? len(a0) : call('slice_end', [a[2], lit(a[1]) === 0 ? { k: 'lit', t: 'int', v: '0', ty: T.int } : IR.clone(a[1]), len(a0)], T.int, e); }
          return e;
        }
      }
      return e;
    }
    function body(list) {
      var out = [];
      (list || []).forEach(function (s) {
        var before = [];
        lift = s.k === 'while' || s.k === 'if' ? null : before;
        // += on a list adds its items to that list
        if (s.k === 'aug' && s.op === '+' && s.to.ty && s.to.ty.t === 'list' && /^(java|cpp|cs)$/.test(to)) {
          if (s.to.k !== 'name' || (s.val.k === 'name' && s.val.v === s.to.v) || !s.val.ty || !IR.tyEq(s.to.ty, s.val.ty) || s.val.ty.a[0].t === 'unknown') { err('+= on this list is not converted to this language', s); }
          else { var item = 'fa_item_k' + (++uid); if (fn && fn.locals) { fn.locals[item] = s.to.ty.a[0]; } s = { k: 'foreach', var: item.replace('fa_', ''), iter: expr(s.val), body: [{ k: 'expr', e: { k: 'call', op: 'list.append', args: [IR.clone(s.to), { k: 'name', v: item.replace('fa_', ''), ty: s.to.ty.a[0] }], ty: T.void } }], pos: s.pos, c: s.c }; if (fn && fn.locals) { fn.locals[s.var] = s.body[0].e.args[1].ty; } out.push(s); lift = null; return; }
        }
        if (to === 'pl' && s.k === 'aug' && flt(s.to) && /^[-+*\/]$/.test(s.op) && !(s.to.k === 'index' && (effects(s.to.i) || effects(s.to.o)))) {
          s = { k: 'assign', to: s.to, val: { k: 'bin', op: s.op, l: IR.clone(s.to), r: s.val, ty: T.float, pos: s.pos }, pos: s.pos, c: s.c, ty: s.to.ty };
        }
        if (s.k === 'aug' && isInt(s.to.ty) && isInt(s.val.ty) && NAME[s.op] && overflows(s.op, s.to, s.val)) {
          var t = s.to;
          if (t.k === 'index' && (effects(t.i) || effects(t.o))) {
            if (effects(t.o)) { err('augmented assignment into a container that a call gives', s); }
            var tmp = 'index_k' + (++uid); if (fn && fn.locals) { fn.locals[tmp] = t.i.ty; } before.push({ k: 'assign', to: { k: 'name', v: tmp, ty: t.i.ty }, val: expr(t.i), decl: true, ty: t.i.ty }); t = Object.assign({}, t, { i: { k: 'name', v: tmp, ty: t.i.ty } });
          }
          s = { k: 'assign', to: t, val: { k: 'bin', op: s.op, l: IR.clone(t), r: s.val, ty: T.int, pos: s.pos }, pos: s.pos, c: s.c, ty: T.int };
        }
        if ((s.k === 'assign' || s.k === 'aug') && s.to.k === 'index') { s.to.o = expr(s.to.o); s.to.i = position(s.to.o, expr(s.to.i), s); }
        else if (s.k === 'aug' && s.to.k === 'name' && s.op === '/' && !nonzeroLit(s.val) && to !== 'pl' && to !== 'sh' && to !== 'c') { s.val = isInt(s.val.ty) ? call('nonzero', [s.val], T.int, s) : call('nonzero_float', [s.val], T.float, s); }
        ['val', 'e', 'cond', 'iter', 'from', 'step'].forEach(function (k) { if (s[k] && typeof s[k] === 'object') { s[k] = expr(s[k]); } });
        if (s.k === 'forrange') { s.to = expr(s.to); }
        lift = null;
        ['then', 'else', 'body'].forEach(function (k) { if (s[k]) { s[k] = body(s[k]); } });
        before.forEach(function (x) { out.push(x); });
        out.push(s);
      });
      return out;
    }
    if (to !== 'py') {
      IR.funcs(ir).forEach(function (f) { if (!skip.has(f.name)) { fn = f; f.body = body(f.body); } });
      fn = null;
      ir.body = [].concat.apply([], ir.body.map(function (s) { return s.k === 'func' ? [s] : body([s]); }));
      if (!(options && options.noDepth)) { depth(ir, skip, options && options.frames || {}, err); }
    }
    // keep the check functions that are called (also by one another), ahead of the program
    var used = new Set(), todo = [];
    var calls = function (list) { IR.walkStmts(list, function (s) { each(s, function (e) { if (e.k === 'call' && e.fn && skip.has(e.fn) && !used.has(e.fn)) { used.add(e.fn); todo.push(e.fn); } }); }); };
    calls(ir.body.filter(function (s) { return !(s.k === 'func' && skip.has(s.name)); }));
    while (todo.length) { var name = todo.pop(); IR.funcs(ir).forEach(function (f) { if (f.name === name) { calls(f.body); } }); }
    var order = NAMES.map(function (n) { return names[n]; }), first = IR.funcs(ir).filter(function (f) { return used.has(f.name); });
    // a function comes after the ones it calls
    var rank = function (f) { return ['checked_sum', 'checked_pow', 'parse_ints'].indexOf(NAMES[order.indexOf(f.name)]) >= 0 ? 1 : 0; };
    first.sort(function (x, y) { return rank(x) - rank(y) || order.indexOf(x.name) - order.indexOf(y.name); });
    ir.body = first.concat(ir.body.filter(function (s) { return !(s.k === 'func' && skip.has(s.name)); }));
    return errors;
  }
  // ---------- text outside ASCII ----------
  // may: a string of the program can hold such characters. wide: the target's positional operations must count characters themselves.
  function text(ir, to) {
    var errors = [], control = false, nul = false, high = false, astral = false, outside = false, sure = false, cases = [], wideNames = new Set();
    IR.walkStmts(ir.body, function (s) { if (s.k === 'assign' && s.to.k === 'name' && s.val.k === 'lit' && s.val.t === 'str' && /[^\x00-\x7f]/.test(s.val.v)) { wideNames.add(s.to.v); } });
    IR.walkStmts(ir.body, function (s) {
      each(s, function (e) {
        if (e.k === 'lit' && e.t === 'str') { if (/[^\x00-\x7f]/.test(e.v)) { high = true; } if (/[\ud800-\udfff]/.test(e.v)) { astral = true; } if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(e.v)) { control = true; } if (e.v.indexOf('\0') >= 0) { nul = true; } if (/[\u00df\u0130\u0149\u01f0\u0390\u03b0\u0587\u1e96-\u1e9a\u1f50-\u1ffc\ufb00-\ufb17]/.test(e.v)) { cases.push('special'); } }
        if (e.k === 'call' && (/^(io\.read_line|io\.read_all|file\.read_all|json\.loads)$/.test(e.op || '') || (e.op === 'str.from_code' && !(e.args[0].k === 'lit' && Number(e.args[0].v) < 128)))) { outside = true; }
        if (e.k === 'call' && (e.op === 'str.upper' || e.op === 'str.lower')) { cases.push(e.op); var of = e.args[0]; if ((of.k === 'lit' && /[^\x00-\x7f]/.test(of.v)) || (of.k === 'name' && wideNames.has(of.v))) { sure = true; } }
      });
    });
    var sorts = false; IR.walkStmts(ir.body, function (s) { each(s, function (e) { var t = e.k === 'call' && e.args && e.args[0] && e.args[0].ty; if (t && /^(list\.(sort|sorted|min|max)|dict\.sorted_keys)$/.test(e.op || '') && t.a && t.a[0].t === 'str') { sorts = true; } }); });
    if (sorts && astral && /^(nodejs|ts|java|cs|matlab)$/.test(to)) { errors.push('ordering text with characters beyond U+FFFF differs in this language'); }
    var changes = cases.some(function (c) { return c !== 'special'; });
    if (changes && sure && (to === 'c' || to === 'cpp')) { errors.push('changing the case of text outside ASCII is not converted to this language'); }
    if (changes && cases.indexOf('special') >= 0 && /^(cs|go|matlab|sh)$/.test(to)) { errors.push('changing the case of letters like \u00df is not the same in this language'); }
    // MATLAB reads the digits after \x greedily; a C or C++ string ends at \0
    if (control && to === 'matlab') { errors.push('a control character in a text is not written faithfully in MATLAB'); }
    if (nul && /^(c|cpp)$/.test(to)) { errors.push('a text holding \\0 ends there in C and C++'); }
    if (astral && to === 'matlab') { errors.push('a character beyond U+FFFF counts as two in MATLAB'); }
    var wide = to === 'cpp' ? high || astral || outside : /^(nodejs|ts|java|cs)$/.test(to) ? astral || outside : false;
    return { errors: errors, wide: wide, may: high || astral || outside, recursive: recursive(ir), mutual: to === 'cpp' ? mutual(ir) : [] };
  }
  function header(code, to, t) {
    // a recursion that is too deep ends the program: what it printed before must be out by then
    if (t.recursive && to === 'c') { code = code.replace(/\nint main\(void\)\n\{\n/, function (m) { return m + '    setvbuf(stdout, NULL, _IONBF, 0);\n'; }); }
    if (t.recursive && to === 'cpp') { code = code.replace(/\nint main\(\) \{\n/, function (m) { return m + '    std::cout << std::unitbuf;\n'; }); }
    if (to === 'cpp' && t.mutual && t.mutual.length) {
      var heads = [], first = -1;
      t.mutual.forEach(function (n) { var m = new RegExp('^([^\\s][^\\n{;]*\\b' + n + '_?\\([^\\n]*\\)) \\{$', 'm').exec(code); if (m) { heads.push(m[1] + ';'); first = first < 0 ? m.index : Math.min(first, m.index); } });
      if (first >= 0) { code = code.slice(0, first) + heads.join('\n') + '\n\n' + code.slice(first); }
    }
    if (to === 'pl') { var zero = perlSubs(code); if (zero) { if (code.indexOf('use POSIX ();') < 0) { zero = 'use POSIX ();\n' + zero; } code = code.replace(/((?:^use [^\n]*\n)+)/m, function (m) { return m + '\n' + zero; }); } }
    if (!t.may) { return code; }
    if (to === 'pl') { return code.replace('use warnings;\n', 'use warnings;\nuse utf8;\nuse open qw(:std :utf8);\n'); }
    if (to === 'sh' && code.indexOf('export LC_ALL=') < 0) { return code.replace(/^(#!.*\n)?/, function (m) { return m + 'export LC_ALL=C.UTF-8\n'; }); }
    return code;
  }
  return { text: text, header: header, frames: frames, source: source, assigned: assigned, apply: apply, NAMES: NAMES, LIMIT: LIMIT };
});
