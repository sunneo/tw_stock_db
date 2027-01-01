// Containers people write themselves, in a language that has none: a struct and the functions that work on it. Found in the syntax tree of C (and
// C-like C++) and named by what the functions do, not only by what they are called: which container it is and which operation each function stands for.
//   SpeContainers(rootNode) -> [{ type, concept, line, ops: [{ name, op, line }] }]    concept: list stack queue set dict linked-list
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeContainers = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function all(n, type, out) { out = out || []; if (n.type === type) { out.push(n); } n.namedChildren.forEach(function (c) { all(c, type, out); }); return out; }
  function field(n, k) { return n.childForFieldName(k); }
  function inner(d) { while (d && d.type !== 'identifier' && d.type !== 'field_identifier' && d.type !== 'type_identifier') { d = field(d, 'declarator') || d.namedChildren[0]; } return d ? d.text : ''; }
  // struct types: typedef struct {...} Name;  and  struct Name {...};
  function structs(tree) {
    var found = new Map();
    function add(name, spec, line) {
      var body = spec && field(spec, 'body'); if (!name || !body) { return; }
      var fields = body.namedChildren.filter(function (f) { return f.type === 'field_declaration'; }).map(function (f) {
        var d = field(f, 'declarator'), type = field(f, 'type').text, text = f.text;
        return { name: inner(d), type: type, pointer: /\*/.test(text), array: /\[/.test(text), self: text.indexOf(name) >= 0 && /\*/.test(text) || (field(spec, 'name') && type.indexOf(field(spec, 'name').text) >= 0 && /\*/.test(text)) };
      });
      found.set(name, { name: name, fields: fields, line: line });
    }
    all(tree, 'type_definition').forEach(function (t) { var spec = field(t, 'type'); if (spec && spec.type === 'struct_specifier') { add(inner(field(t, 'declarator')), spec, t.startPosition.row + 1); } });
    all(tree, 'struct_specifier').forEach(function (s) { var n = field(s, 'name'); if (n && field(s, 'body') && s.parent.type !== 'type_definition') { add(n.text, s, s.startPosition.row + 1); } });
    return found;
  }
  function functions(tree, types) {
    var out = [];
    all(tree, 'function_definition').forEach(function (f) {
      var d = field(f, 'declarator'), ret = field(f, 'type').text, stars = '';
      while (d && d.type !== 'function_declarator') { stars += '*'; d = field(d, 'declarator') || d.namedChildren[0]; }
      if (!d) { return; }
      var params = field(d, 'parameters').namedChildren.filter(function (p) { return p.type === 'parameter_declaration'; }).map(function (p) { var pd = field(p, 'declarator'); return { name: pd ? inner(pd) : '', type: field(p, 'type').text.replace(/^struct\s+/, ''), pointer: /\*/.test(p.text) }; });
      var bare = ret.replace(/^struct\s+/, ''), first = params[0], on = first && types.has(first.type) ? first.type : types.has(bare) ? bare : null;
      if (on) { out.push({ name: inner(field(d, 'declarator')), on: on, self: first && first.type === on ? first.name : '', params: params, ret: ret, body: field(f, 'body').text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), line: f.startPosition.row + 1 }); }
    });
    return out;
  }
  var NAMES = [[/push|append|add(?!r)|enqueue|insert_(back|tail)/i, 'append'], [/pop|dequeue|remove_(last|back)/i, 'pop'], [/(^|_)(put|set|store|assoc)/i, 'put'], [/get|at$|find|lookup|peek|front|top/i, 'get'], [/has|contains|exists/i, 'contains'], [/del|remove|erase/i, 'delete'], [/(^|_)(len|size|count)$/i, 'len'], [/new|init|create|make/i, 'new'], [/free|destroy|release|delete_all/i, 'free'], [/empty/i, 'is_empty'], [/reverse/i, 'reverse'], [/sort/i, 'sort'], [/print|dump|show/i, 'print']];
  // What one function does to its struct, read from the body; the name decides only between behaviours that look alike.
  function does(f, s, counter) {
    var b = f.body, me = f.self ? f.self + '\\s*(->|\\.)\\s*' : '[A-Za-z_]\\w*\\s*(->|\\.)\\s*', n = counter ? me + counter : null;
    var named = (NAMES.filter(function (x) { return x[0].test(f.name); })[0] || [null, ''])[1];
    var grows = n && new RegExp(n + '\\s*(\\+\\+|\\+=\\s*1)|\\+\\+\\s*' + n).test(b), shrinks = n && new RegExp(n + '\\s*(--|-=\\s*1)|--\\s*' + n).test(b);
    var searches = /\b(for|while)\b/.test(b) && /==|strcmp|strncmp|memcmp/.test(b), stores = /\]\s*=[^=]|->\s*\w+\s*=[^=]|\.\w+\s*=[^=]/.test(b);
    if (/\bfree\s*\(/.test(b) && !stores && !grows && !shrinks) { return 'free'; }
    if (f.params[0] === undefined || f.params[0].type !== f.on) { return 'new'; }
    if (named === 'new' && !grows) { return 'new'; }
    if (shrinks) { return searches || named === 'delete' ? 'delete' : 'pop'; }
    if (grows) { return searches ? (named === 'append' ? 'add' : 'put') : 'append'; }
    if (searches) { return named === 'contains' || /return\s+(1|0|true|false)\s*;/.test(b) ? 'contains' : named === 'delete' ? 'delete' : named === 'put' ? 'put' : 'get'; }
    if (n && new RegExp('return\\s+' + n + '\\s*;').test(b)) { return 'len'; }
    if (n && new RegExp('return\\s+' + n + '\\s*==\\s*0').test(b)) { return 'is_empty'; }
    if (/return[^;]*\[[^\]]*\][^;]*;/.test(b) && !stores) { return named === 'pop' ? 'pop' : 'get'; }
    return named || '';
  }
  function SpeContainers(tree) {
    var types = structs(tree), funs = functions(tree, types), out = [];
    types.forEach(function (s) {
      var mine = funs.filter(function (f) { return f.on === s.name; }); if (!mine.length) { return; }
      var counter = s.fields.filter(function (f) { return !f.pointer && !f.array && /^(n|len|size|count|top|used|length|cnt|num\w*)$/i.test(f.name); })[0];
      var store = s.fields.filter(function (f) { return (f.pointer || f.array) && !f.self; }), linked = s.fields.some(function (f) { return f.self; }) || s.fields.some(function (f) { return f.pointer && /^(head|first|root)$/i.test(f.name); });
      var ops = mine.map(function (f) { return { name: f.name, what: does(f, s, counter && counter.name), line: f.line }; }).filter(function (o) { return o.what; });
      var has = function (w) { return ops.some(function (o) { return o.what === w; }); }, keys = s.fields.some(function (f) { return /^(keys?|k)$/i.test(f.name); }) && s.fields.some(function (f) { return /^(vals?|values?|v)$/i.test(f.name); }) || /hash|%/.test(mine.map(function (f) { return f.body; }).join(' '));
      var concept = null;
      if (linked) { concept = 'linked-list'; }
      else if (store.length && counter) {
        var pair = mine.some(function (f) { return /put|set/i.test(f.name) && f.params.length >= 3; }) || store.length >= 2;
        if (keys || has('put') && pair) { concept = 'dict'; }
        else if (has('add') || has('append') && has('contains') && mine.some(function (f) { return /for|while/.test(f.body) && does(f, s, counter.name) === 'add'; })) { concept = 'set'; }
        else if (has('append') && has('pop')) { concept = mine.some(function (f) { return /head|front/i.test(f.body); }) ? 'queue' : ops.length <= 7 && /stack|top/i.test(s.name + ' ' + counter.name) ? 'stack' : 'list'; }
        else if (has('append')) { concept = 'list'; }
      }
      if (!concept) { return; }
      var family = { list: 'list', stack: 'list', queue: 'list', 'linked-list': 'list', set: 'set', dict: 'dict' }[concept];
      var semantic = { list: { append: 'list.append', put: 'list.set', pop: 'list.pop', get: 'list.get', len: 'coll.len', contains: 'coll.contains', 'new': 'list.new', reverse: 'list.reverse', sort: 'list.sort' }, set: { add: 'set.add', append: 'set.add', put: 'set.add', contains: 'coll.contains', get: 'coll.contains', len: 'coll.len', 'new': 'set.add' }, dict: { put: 'dict.put', append: 'dict.put', add: 'dict.put', get: 'dict.get', contains: 'coll.contains', 'delete': 'dict.delete', len: 'coll.len', 'new': 'dict.new' } }[family];
      out.push({ type: s.name, concept: concept, line: s.line, ops: ops.map(function (o) { return { name: o.name, op: semantic[o.what] || o.what, line: o.line }; }) });
    });
    return out;
  }
  return SpeContainers;
});
