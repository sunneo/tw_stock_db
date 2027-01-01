// Python's shorter forms said with loops and calls the common form knows, so that they can be written in other languages. Source to source, so
// the result can be run against the original. One construct at a time, until none is left; what cannot be said the same way is left as it is
// (and then refused by the converter, as before).
//   SpePyPlain(source, parse: source -> tree-sitter root) -> source
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpePyPlain = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var SIMPLE = /^(expression_statement|return_statement)$/, LAZY = /^(boolean_operator|conditional_expression|lambda|list_comprehension|generator_expression|set_comprehension|dictionary_comprehension)$/;
  function all(n, see) { see(n); n.namedChildren.forEach(function (c) { all(c, see); }); }
  function field(n, k) { return n.childForFieldName(k); }
  // what each name holds, where the source says it plainly
  function kinds(tree) {
    var k = new Map();
    function note(name, what) { k.set(name, k.has(name) && k.get(name) !== what ? 'mixed' : what); }
    all(tree, function (n) {
      if (n.type === 'assignment' || n.type === 'typed_parameter' || n.type === 'typed_default_parameter') {
        var left = field(n, 'left') || n.namedChildren[0], type = field(n, 'type'), right = field(n, 'right'); if (!left || left.type !== 'identifier') { return; }
        var t = type ? type.text : '', m = /^(list|dict|set|str)\b/.exec(t);
        if (m) { note(left.text, m[1]); }
        else if (right) { if (right.type === 'list' || right.type === 'list_comprehension') { note(left.text, 'list'); } else if (right.type === 'dictionary') { note(left.text, 'dict'); } else if (right.type === 'set' || /^set\(/.test(right.text)) { note(left.text, 'set'); } else if (right.type === 'string' || /^(input|str|chr)\(/.test(right.text) || (right.type === 'call' && /\.(lower|upper|strip|replace|join)$/.test(field(right, 'function').text)) || (right.type === 'binary_operator' && /^["']|\bchr\(|\+\s*["']/.test(right.text) && /\+/.test(right.text))) { note(left.text, 'str'); } }
      }
    });
    return k;
  }
  function statementOf(n) { for (var p = n; p.parent; p = p.parent) { if (p.parent.type === 'block' || p.parent.type === 'module') { return p; } } return null; }
  // an expression may be moved in front of its statement only when it is always evaluated, once
  function movable(n) {
    for (var p = n.parent; p && p.type !== 'block' && p.type !== 'module'; p = p.parent) { if (LAZY.test(p.type)) { return false; } if (p.parent && (p.parent.type === 'block' || p.parent.type === 'module')) { return SIMPLE.test(p.type); } }
    return false;
  }
  function find(tree, k, fresh, src) {
    var done = null, defined = new Set();
    all(tree, function (n) { if (n.type === 'function_definition') { defined.add(field(n, 'name').text); } });
    function indentOf(n) { var start = src.lastIndexOf('\n', n.startIndex - 1) + 1, pad = src.slice(start, n.startIndex); return /^[ \t]*$/.test(pad) ? pad : null; }
    function before(stmt, lines, from, to, value) { var pad = indentOf(stmt); if (pad === null) { return null; } return src.slice(0, stmt.startIndex) + lines.join('\n' + pad) + '\n' + pad + src.slice(stmt.startIndex, from) + value + src.slice(to); }
    // one `for x in it [if c]` clause: the loop around `inside`
    function clause(comp, inside) {
      var fors = comp.namedChildren.filter(function (c) { return c.type === 'for_in_clause'; }), ifs = comp.namedChildren.filter(function (c) { return c.type === 'if_clause'; });
      if (fors.length !== 1 || ifs.length > 1) { return null; }
      var v = field(fors[0], 'left'), it = field(fors[0], 'right'); if (!v || v.type !== 'identifier' || !it) { return null; }
      var nv = fresh(v.text), renamed = function (node) { var out = '', at = node.startIndex; var hits = []; all(node, function (x) { if (x.type === 'identifier' && x.text === v.text && !(x.parent.type === 'attribute' && field(x.parent, 'attribute').startIndex === x.startIndex) && !(x.parent.type === 'keyword_argument' && field(x.parent, 'name').startIndex === x.startIndex)) { hits.push(x); } }); hits.forEach(function (h) { out += src.slice(at, h.startIndex) + nv; at = h.endIndex; }); return out + src.slice(at, node.endIndex); };
      var lines = ['for ' + nv + ' in ' + it.text + ':'], pad = '    ';
      if (ifs.length) { lines.push(pad + 'if ' + renamed(ifs[0].namedChildren[0]) + ':'); pad += '    '; }
      inside(renamed(comp.namedChildren[0])).forEach(function (l) { lines.push(pad + l); });
      return lines;
    }
    var mutates = function (body, name) { var yes = false; all(body, function (x) { if (x.type === 'call') { var f = field(x, 'function'); if (f && f.type === 'attribute' && field(f, 'object').text === name && /^(append|pop|insert|remove|extend|clear|sort|reverse)$/.test(field(f, 'attribute').text)) { yes = true; } } if ((x.type === 'assignment' || x.type === 'augmented_assignment') && field(x, 'left').text === name) { yes = true; } if (x.type === 'delete_statement' && x.text.indexOf(name + '[') >= 0) { yes = true; } }); return yes; };
    all(tree, function (n) {
      if (done !== null) { return; }
      var stmt, lines, f, args, tmp;
      // for x in a, where the loop changes a: Python reads a's length anew at every step
      if (n.type === 'for_statement' && field(n, 'left').type === 'identifier' && field(n, 'right').type === 'identifier' && k.get(field(n, 'right').text) === 'list' && !field(n, 'alternative')) {
        var seq = field(n, 'right').text, inner = field(n, 'body'), p0 = indentOf(n), p1 = inner && indentOf(inner), resized = false;
        all(inner, function (c) { if (c.type === 'call') { var g = field(c, 'function'); if (g && g.type === 'attribute' && field(g, 'object').text === seq && /^(append|pop|insert|remove|extend|clear)$/.test(field(g, 'attribute').text)) { resized = true; } } });
        if (resized && p0 !== null && p1 !== null) {
          var pos = fresh('at'), from = src.lastIndexOf('\n', inner.startIndex - 1) + 1;
          done = src.slice(0, n.startIndex) + [pos + ' = 0', 'while ' + pos + ' < len(' + seq + '):'].join('\n' + p0) + '\n' + [field(n, 'left').text + ' = ' + seq + '[' + pos + ']', pos + ' += 1'].map(function (l) { return p1 + l; }).join('\n') + '\n' + src.slice(from);
          return;
        }
      }
      if (n.type === 'for_statement') {
        var left = field(n, 'left'), right = field(n, 'right'), body = field(n, 'body'), pad = indentOf(n), bodyPad = body && indentOf(body);
        if (pad === null || bodyPad === null || field(n, 'alternative') || right.type !== 'call') { return; }
        f = field(right, 'function'); args = field(right, 'arguments').namedChildren;
        var head = null, first = [], names = left.type === 'pattern_list' || left.type === 'tuple_pattern' ? left.namedChildren.map(function (x) { return x.type === 'identifier' ? x.text : null; }) : left.type === 'identifier' ? [left.text] : [];
        if (names.indexOf(null) >= 0) { return; }
        if (f.type === 'attribute' && field(f, 'attribute').text === 'items' && !args.length && names.length === 2 && field(f, 'object').type === 'identifier') { var d = field(f, 'object').text; head = 'for ' + names[0] + ' in ' + d + ':'; first = [names[1] + ' = ' + d + '[' + names[0] + ']']; }
        else if (f.type === 'attribute' && field(f, 'attribute').text === 'values' && !args.length && names.length === 1 && field(f, 'object').type === 'identifier') { var dv = field(f, 'object').text, key = fresh('key'); head = 'for ' + key + ' in ' + dv + ':'; first = [names[0] + ' = ' + dv + '[' + key + ']']; }
        else if (f.text === 'enumerate' && names.length === 2 && args.length >= 1 && args.length <= 2 && args[0].type === 'identifier' && !mutates(body, args[0].text)) {
          var a = args[0].text, start = args[1] ? args[1].text : null, at = start ? fresh('at') : names[0];
          head = 'for ' + at + ' in range(len(' + a + ')):'; first = (start ? [names[0] + ' = ' + at + ' + ' + start] : []).concat([names[1] + ' = ' + a + '[' + at + ']']);
        } else if (f.text === 'zip' && args.length === 2 && names.length === 2 && args.every(function (x) { return x.type === 'identifier' && !mutates(body, x.text); })) { var i = fresh('at'); head = 'for ' + i + ' in range(min(len(' + args[0].text + '), len(' + args[1].text + '))):'; first = [names[0] + ' = ' + args[0].text + '[' + i + ']', names[1] + ' = ' + args[1].text + '[' + i + ']']; }
        if (head) { var bodyStart = src.lastIndexOf('\n', body.startIndex - 1) + 1; done = src.slice(0, n.startIndex) + head + '\n' + first.map(function (l) { return bodyPad + l; }).join('\n') + '\n' + src.slice(bodyStart); }
        return;
      }
      if (n.type === 'delete_statement') {
        var t = n.namedChildren[0]; if (t && t.type === 'subscript') { var o = field(t, 'value'), sub = field(t, 'subscript'); if (o.type === 'identifier' && sub.type !== 'slice' && (k.get(o.text) === 'list' || k.get(o.text) === 'dict')) { done = src.slice(0, n.startIndex) + (k.get(o.text) === 'list' ? o.text + '.pop(' + sub.text + ')' : '__dict_delete(' + o.text + ', ' + sub.text + ')') + src.slice(n.endIndex); } } // the reader knows __dict_delete
        return;
      }
      if (n.type === 'expression_statement' && n.namedChildren.length === 1) {
        var e = n.namedChildren[0];
        if (e.type === 'call') {
          f = field(e, 'function'); args = field(e, 'arguments').namedChildren;
          // a.pop(i) as a statement: the elements behind move down one, then the last one goes
          if (f.type === 'attribute' && field(f, 'attribute').text === 'pop' && args.length === 1 && field(f, 'object').type === 'identifier' && k.get(field(f, 'object').text) === 'list') {
            var l = field(f, 'object').text, at = fresh('at'), pp = indentOf(n);
            if (pp !== null) { done = src.slice(0, n.startIndex) + [at + ' = ' + args[0].text, 'if ' + at + ' < 0:', '    ' + at + ' += len(' + l + ')', 'if ' + at + ' < 0 or ' + at + ' >= len(' + l + '):', '    raise IndexError("pop index out of range")', 'while ' + at + ' + 1 < len(' + l + '):', '    ' + l + '[' + at + '] = ' + l + '[' + at + ' + 1]', '    ' + at + ' += 1', l + '.pop()'].join('\n' + pp) + src.slice(n.endIndex); }
            return;
          }
          if (f.type === 'attribute' && field(f, 'attribute').text === 'extend' && args.length === 1 && field(f, 'object').type === 'identifier' && k.get(field(f, 'object').text) === 'list' && args[0].text !== field(f, 'object').text) { var x = fresh('item'), p = indentOf(n); if (p !== null) { done = src.slice(0, n.startIndex) + 'for ' + x + ' in ' + args[0].text + ':\n' + p + '    ' + field(f, 'object').text + '.append(' + x + ')' + src.slice(n.endIndex); } return; }
        }
      }
      // print(f(), g()): where a function runs, or something is taken, the parts are computed first, one after the other, as Python does. Not every
      // language computes the arguments of one call, or the parts of one expression, from left to right.
      if (n.type === 'expression_statement' && n.namedChildren.length === 1 && n.namedChildren[0].type === 'call' && field(n.namedChildren[0], 'function').text === 'print') {
        var argList = field(n.namedChildren[0], 'arguments');
        var parts = argList.namedChildren.filter(function (c) { return c.type !== 'comment' && c.type !== 'keyword_argument'; });
        var acts = function (node) { var yes = false; all(node, function (x) { if (x.type === 'call') { var g = field(x, 'function'); if (g.type === 'identifier' ? g.text === 'input' || defined.has(g.text) : field(g, 'attribute').text === 'pop') { yes = true; } } }); return yes; };
        var fixed = function (c) { return /^(integer|float|string|true|false|none)$/.test(c.type) && !/[{]/.test(c.text); };
        var open = parts.filter(function (c) { return !fixed(c); }), where = indentOf(n);
        if (where !== null && open.length >= 2 && open.some(acts) && open.every(function (c) { return c.type !== 'list_splat' && c.type !== 'generator_expression'; }) && !open.every(function (c) { return c.type === 'identifier' && /^shown_\d+$/.test(c.text); })) {
          var names = open.map(function () { return fresh('shown'); }), rest = '', last = n.startIndex;
          open.forEach(function (c, i) { rest += src.slice(last, c.startIndex) + names[i]; last = c.endIndex; });
          done = src.slice(0, n.startIndex) + open.map(function (c, i) { return names[i] + ' = ' + c.text; }).join('\n' + where) + '\n' + where + rest + src.slice(last);
          return;
        }
      }
      // s = {1, 2}, {"a"}, {x, y}
      if (n.type === 'set' && n.parent.type === 'assignment' && field(n.parent, 'left').type === 'identifier') {
        stmt = statementOf(n); var pd = stmt && indentOf(stmt), name = field(n.parent, 'left').text;
        var items = n.namedChildren.filter(function (c) { return c.type !== 'comment'; });
        var sorts = items.map(function (c) { var plainText = true; all(c, function (x) { if (x.type === 'interpolation' || (x.type === 'identifier' && x.text === name)) { plainText = false; } }); return !plainText ? null : c.type === 'integer' || (c.type === 'unary_operator' && /^-\s*\d+$/.test(c.text)) ? 'int' : c.type === 'string' ? 'str' : c.type === 'float' ? 'float' : c.type === 'identifier' ? 'name' : null; });
        var same = sorts.every(function (x) { return x === sorts[0]; }), typed = field(n.parent, 'type') || !same || sorts[0] === 'name' ? '' : ': set[' + sorts[0] + ']';
        if (pd !== null && items.length && sorts.indexOf(null) < 0) { done = src.slice(0, field(n.parent, 'left').endIndex) + typed + src.slice(field(n.parent, 'left').endIndex, n.startIndex) + 'set()' + src.slice(n.endIndex, stmt.endIndex) + items.map(function (c) { return '\n' + pd + name + '.add(' + c.text + ')'; }).join('') + src.slice(stmt.endIndex); }
        return;
      }
      // set(a list, a text, a dictionary or a range): an empty set and a loop that adds
      if (n.type === 'call' && field(n, 'function').text === 'set' && !/\bdef set\b/.test(src)) {
        var given = field(n, 'arguments').namedChildren;
        if (given.length !== 1) { return; }
        var from = given[0], known = from.type === 'identifier' && /^(list|str|dict)$/.test(k.get(from.text) || '');
        var ranged = from.type === 'call' && field(from, 'function').text === 'range', listed = from.type === 'list';
        if (!known && !ranged && !listed) { return; }
        stmt = statementOf(n); if (!stmt || indentOf(stmt) === null) { return; }
        var item = fresh('item');
        var loop = function (into) { return ['for ' + item + ' in ' + from.text + ':', '    ' + into + '.add(' + item + ')']; };
        var up = n.parent;
        if (up.type === 'assignment' && field(up, 'left').type === 'identifier' && up.parent.type === 'expression_statement' && !(from.text.match(/\w+/g) || []).includes(field(up, 'left').text)) {
          var pl = indentOf(stmt); done = src.slice(0, n.startIndex) + 'set()' + src.slice(n.endIndex, stmt.endIndex) + loop(field(up, 'left').text).map(function (l) { return '\n' + pl + l; }).join('') + src.slice(stmt.endIndex);
        } else if (movable(n)) {
          // moved in front of its statement: only when nothing else there could change what is read
          var quiet = true; all(stmt, function (x) { if (x.type === 'call' && !/^(print|len|str|set|sorted|sum|min|max|range)$/.test(field(x, 'function').text)) { quiet = false; } });
          if (quiet) { tmp = fresh('unique'); done = before(stmt, [tmp + ' = set()'].concat(loop(tmp)), n.startIndex, n.endIndex, tmp); }
        }
        return;
      }
      // x[::-1] and x[::k] of a list or a text: a loop that builds it, in front of the statement (a `for` or an `if` reads it once)
      if (n.type === 'subscript') {
        var sl = field(n, 'subscript'), base = field(n, 'value');
        if (sl && sl.type === 'slice' && base.type === 'identifier' && /^(list|str)$/.test(k.get(base.text) || '') && /^::\s*-?\s*\d+$/.test(sl.text.trim())) {
          var jump = sl.text.replace(/[\s:]/g, ''), once = n.parent && ((n.parent.type === 'for_statement' && field(n.parent, 'right').startIndex === n.startIndex) || (n.parent.type === 'if_statement' || (n.parent.type === 'comparison_operator' && n.parent.parent.type === 'if_statement')));
          stmt = statementOf(n);
          if ((movable(n) || once) && stmt && indentOf(stmt) !== null && (jump === '-1' || /^[1-9]\d*$/.test(jump))) {
            tmp = fresh('sliced'); var pos = fresh('at'), text = k.get(base.text) === 'str';
            done = before(stmt, [tmp + (text ? ' = ""' : ' = []'), 'for ' + pos + ' in range(' + (jump === '-1' ? 'len(' + base.text + ') - 1, -1, -1' : '0, len(' + base.text + '), ' + jump) + '):', '    ' + (text ? tmp + ' += ' + base.text + '[' + pos + ']' : tmp + '.append(' + base.text + '[' + pos + '])')], n.startIndex, n.endIndex, tmp);
          }
          return;
        }
      }
      // a < f() < b: the middle operand is computed once, into a name, ahead of the statement
      if (n.type === 'comparison_operator' && n.namedChildren.length === 3 && (movable(n) || (n.parent && n.parent.type === 'if_statement'))) {
        var works = function (x) { var yes = false; all(x, function (c) { if (c.type === 'call' && !/^(len|abs|ord)$/.test(field(c, 'function').text)) { yes = true; } }); return yes; };
        var mid = n.namedChildren[1], head = n.namedChildren[0];
        stmt = statementOf(n);
        if (works(mid) && stmt && indentOf(stmt) !== null) {
          var firstName = works(head) ? fresh('left') : null, midName = fresh('middle');
          var ahead = (firstName ? [firstName + ' = ' + head.text] : []).concat([midName + ' = ' + mid.text]);
          var between = src.slice(head.endIndex, mid.startIndex);
          done = before(stmt, ahead, n.startIndex, n.endIndex, (firstName || head.text) + between + midName + src.slice(mid.endIndex, n.endIndex));
          return;
        }
      }
      if ((n.type === 'list_comprehension') && movable(n)) {
        stmt = statementOf(n); tmp = fresh('made'); lines = clause(n, function (item) { return [tmp + '.append(' + item + ')']; });
        if (lines) { done = before(stmt, [tmp + ' = []'].concat(lines), n.startIndex, n.endIndex, tmp); }
        return;
      }
      if (n.type === 'call' && movable(n)) {
        f = field(n, 'function'); var argNode = field(n, 'arguments'); args = argNode.namedChildren; stmt = statementOf(n);
        var comp = argNode.type === 'generator_expression' ? argNode : args.length === 1 && /^(generator_expression|list_comprehension)$/.test(args[0].type) ? args[0] : null;
        if (comp && /^(sum|any|all)$/.test(f.text)) {
          tmp = fresh(f.text);
          lines = clause(comp, function (item) { return f.text === 'sum' ? [tmp + ' += ' + item] : ['if ' + (f.text === 'all' ? 'not (' + item + ')' : item) + ':', '    ' + tmp + ' = ' + (f.text === 'all' ? 'False' : 'True'), '    break']; });
          if (lines) { done = before(stmt, [tmp + ' = ' + (f.text === 'sum' ? '0' : f.text === 'all' ? 'True' : 'False')].concat(lines), n.startIndex, n.endIndex, tmp); }
        } else if (f.type === 'attribute' && field(f, 'attribute').text === 'count' && args.length === 1 && field(f, 'object').type === 'identifier' && k.get(field(f, 'object').text) === 'list') {
          tmp = fresh('count'); var each = fresh('item');
          done = before(stmt, [tmp + ' = 0', 'for ' + each + ' in ' + field(f, 'object').text + ':', '    if ' + each + ' == ' + args[0].text + ':', '        ' + tmp + ' += 1'], n.startIndex, n.endIndex, tmp);
        }
      }
    });
    return done;
  }
  return function plain(source, parse) {
    var src = String(source), used = new Set(src.match(/\w+/g) || []), count = 0;
    function fresh(stem) { var name; do { name = stem + '_' + (++count); } while (used.has(name)); used.add(name); return name; }
    for (var round = 0; round < 60; round++) { var tree = parse(src); if (tree.hasError && tree.hasError()) { return String(source); } var next = find(tree, kinds(tree), fresh, src); if (next === null) { return src; } src = next; }
    return String(source);
  };
});
