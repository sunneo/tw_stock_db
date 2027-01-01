// What a piece of code means, said above its words. It works on the common form (assets/ir), so one set of rules serves every language the
// converters read. normalize() brings different ways of writing to one form; concepts() names the everyday idioms found in a function.
//   SpeSemantics.normalize(ir func) -> func (a new one)
//   SpeSemantics.concepts(ir func) -> [{ id, en, zh, over, line }]
//   SpeSemantics.lift(ir func | module) -> the same with plain accumulating loops said as the operation they are
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeSemantics = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function walk(n, see) { if (Array.isArray(n)) { n.forEach(function (x) { walk(x, see); }); } else if (n && typeof n === 'object') { see(n); Object.keys(n).forEach(function (k) { if (k !== 'pos' && k !== 'ty') { walk(n[k], see); } }); } }
  function same(a, b) { var strip = function (x) { return JSON.stringify(x, function (k, v) { return k === 'pos' || k === 'ty' || k === 'runes' ? undefined : v; }); }; return strip(a) === strip(b); }
  function name(v) { return { k: 'name', v: v }; }
  function isName(e, v) { return !!e && e.k === 'name' && (v === undefined || e.v === v); }
  function isInt(e, v) { return !!e && e.k === 'lit' && e.t === 'int' && (v === undefined || +e.v === v); }
  function uses(node, v) { var n = 0; walk(node, function (x) { if (x.k === 'name' && x.v === v) { n++; } }); return n; }
  function writes(node, v) { var yes = false; walk(node, function (x) { if ((x.k === 'assign' || x.k === 'aug') && x.to && (isName(x.to, v) || x.to.k === 'index' && isName(x.to.o, v))) { yes = true; } if (x.k === 'call' && /^(list\.(append|pop|insert|reverse|sort)|dict\.(put|delete)|set\.add)$/.test(x.op || '') && isName(x.args[0], v)) { yes = true; } }); return yes; }
  function has(node, kind) { var yes = false; walk(node, function (x) { if (x.k === kind) { yes = true; } }); return yes; }
  function lenOf(e) { return e && e.k === 'call' && e.op === 'coll.len' && isName(e.args[0]) ? e.args[0].v : null; }
  // a[i] -> x, everywhere
  function swap(node, a, i, x) {
    if (Array.isArray(node)) { return node.map(function (y) { return swap(y, a, i, x); }); } if (!node || typeof node !== 'object') { return node; }
    if (node.k === 'index' && isName(node.o, a) && isName(node.i, i)) { return name(x); }
    var o = {}; Object.keys(node).forEach(function (k) { o[k] = swap(node[k], a, i, x); }); return o;
  }
  function one(s, lengths) {
    // s = s + e  ->  s += e
    if (s.k === 'assign' && isName(s.to) && s.val && s.val.k === 'bin' && (s.val.op === '+' || s.val.op === '*') && isName(s.val.l, s.to.v)) { return { k: 'aug', op: s.val.op, to: s.to, val: s.val.r, pos: s.pos }; }
    // if x > best: best = x  ->  best = max(best, x)
    if (s.k === 'if' && !(s.else || []).length && s.then.length === 1 && s.cond && s.cond.k === 'cmp' && /^[<>]=?$/.test(s.cond.op)) {
      var t = s.then[0]; if (t.k === 'assign' && isName(t.to)) {
        var bigger = s.cond.op.charAt(0) === '>';
        if (same(s.cond.l, t.val) && isName(s.cond.r, t.to.v)) { return { k: 'assign', to: t.to, val: { k: 'call', op: bigger ? 'num.max' : 'num.min', args: [t.to, t.val] }, pos: s.pos }; }
        if (same(s.cond.r, t.val) && isName(s.cond.l, t.to.v)) { return { k: 'assign', to: t.to, val: { k: 'call', op: bigger ? 'num.min' : 'num.max', args: [t.to, t.val] }, pos: s.pos }; }
      }
    }
    // for i in range(len(a)): ... a[i] ...  ->  for x in a
    if (s.k === 'forrange' && !s.step && isInt(s.from, 0)) {
      var a = lenOf(s.to) || (isName(s.to) && lengths.get(s.to.v)) || null;
      if (a && !writes(s.body, a) && !writes(s.body, s.var)) {
        var x = s.var + '_item', body = swap(s.body, a, s.var, x);
        if (!uses(body, s.var)) { return { k: 'foreach', var: x, iter: name(a), body: body, pos: s.pos }; }
      }
    }
    return s;
  }
  function block(list, lengths) {
    var out = [];
    (list || []).forEach(function (s) {
      var o = Object.assign({}, s); ['body', 'then', 'else'].forEach(function (k) { if (Array.isArray(o[k])) { o[k] = block(o[k], lengths); } });
      if (o.k === 'assign' && isName(o.to) && lenOf(o.val)) { lengths.set(o.to.v, lenOf(o.val)); }
      // i = A; while i < B: ...; i += 1   ->   for i in range(A, B)
      var before = out[out.length - 1];
      if (o.k === 'while' && o.cond && o.cond.k === 'cmp' && o.cond.op === '<' && isName(o.cond.l) && before && before.k === 'assign' && isName(before.to, o.cond.l.v) && o.body.length > 1) {
        var i = o.cond.l.v, last = one(o.body[o.body.length - 1], lengths), rest = o.body.slice(0, -1);
        if (last.k === 'aug' && last.op === '+' && isName(last.to, i) && isInt(last.val, 1) && !writes(rest, i) && !has(rest, 'cont')) { out.pop(); o = { k: 'forrange', var: i, from: before.val, to: o.cond.r, step: null, body: rest, pos: o.pos }; }
      }
      out.push(one(o, lengths));
    });
    return out;
  }
  function normalize(f) { return Object.assign({}, f, { body: block(f.body, new Map()) }); }
  // Loops that only do what one operation does become that operation, so every language writes it its own way (sum(a), a.stream()..., std::accumulate).
  function liftBlock(list) {
    var out = [];
    (list || []).forEach(function (s) {
      var o = Object.assign({}, s); ['body', 'then', 'else'].forEach(function (k) { if (Array.isArray(o[k])) { o[k] = liftBlock(o[k]); } });
      var before = out[out.length - 1];
      if (o.k === 'foreach' && isName(o.iter) && o.body.length === 1 && before && before.k === 'assign' && isName(before.to)) {
        var b = o.body[0], v = before.to.v, a = o.iter.v;
        if (b.k === 'aug' && b.op === '+' && isName(b.to, v) && isName(b.val, o.var) && isInt(before.val, 0)) { out[out.length - 1] = { k: 'assign', to: before.to, val: { k: 'call', op: 'list.sum', args: [name(a)] }, pos: before.pos }; return; }
        var first = before.val && before.val.k === 'index' && isName(before.val.o, a) && isInt(before.val.i, 0);
        if (b.k === 'assign' && isName(b.to, v) && first && b.val.k === 'call' && /^num\.(max|min)$/.test(b.val.op) && isName(b.val.args[0], v) && isName(b.val.args[1], o.var)) { out[out.length - 1] = { k: 'assign', to: before.to, val: { k: 'call', op: 'list.' + b.val.op.slice(4), args: [name(a)] }, pos: before.pos }; return; }
      }
      // for x in a: if x == v: return True   +   return False   ->   return v in a
      if (o.k === 'ret' && o.val && o.val.k === 'lit' && o.val.v === 'false' && before && before.k === 'foreach' && isName(before.iter) && before.body.length === 1) {
        var i = before.body[0];
        if (i.k === 'if' && !(i.else || []).length && i.then.length === 1 && i.then[0].k === 'ret' && i.then[0].val && i.then[0].val.v === 'true' && i.cond.k === 'cmp' && i.cond.op === '==') {
          var want = isName(i.cond.l, before.var) ? i.cond.r : isName(i.cond.r, before.var) ? i.cond.l : null;
          if (want && !uses(want, before.var)) { out[out.length - 1] = { k: 'ret', val: { k: 'call', op: 'coll.contains', args: [before.iter, want] }, pos: before.pos }; return; }
        }
      }
      out.push(o);
    });
    return out;
  }
  function lift(node) {
    if (node.k === 'func') { return Object.assign({}, node, { body: liftBlock(normalize(node).body) }); }
    return Object.assign({}, node, { body: (node.body || []).map(function (x) { return x.k === 'func' || x.k === 'class' ? lift(x) : x; }) });
  }
  var SAY = {
    sum: ['adds up', '加總'], product: ['multiplies together', '連乘'], count: ['counts', '計數'], 'count-if': ['counts those that match', '計算符合條件的個數'], 'sum-if': ['adds up those that match', '加總符合條件的項目'],
    max: ['finds the largest', '找最大值'], min: ['finds the smallest', '找最小值'], filter: ['picks the matching ones', '篩選'], map: ['turns each into another', '逐一轉換'], contains: ['looks whether it is there', '判斷是否存在'],
    find: ['finds the position', '找出位置'], all: ['checks every one', '檢查是否全部符合'], join: ['builds a text', '串接文字'], frequency: ['counts how often each appears', '統計出現次數'], swap: ['exchanges two elements', '交換兩個元素'],
    halving: ['searches by halving', '二分搜尋'], recursion: ['calls itself', '遞迴'], 'nested-loop': ['compares pairs (nested loops)', '兩兩比對（巢狀迴圈）'], stack: ['uses a list as a stack', '用串列當堆疊'], queue: ['uses a list as a queue', '用串列當佇列'], 'read-input': ['reads input', '讀取輸入'], table: ['fills a table step by step', '逐步填表（動態規劃）']
  };
  function concepts(f) {
    var g = normalize(f), found = [], seen = new Set();
    function say(id, over, node) { var key = id + ':' + (over || ''); if (seen.has(key)) { return; } seen.add(key); found.push({ id: id, en: SAY[id][0], zh: SAY[id][1], over: over || '', line: node && node.pos ? node.pos[0] + 1 : 0 }); }
    function loop(s) {
      var x = s.var, over = isName(s.iter) ? s.iter.v : '';
      walk(s.body, function (n) {
        if (n.k === 'aug' && isName(n.to)) {
          if (n.op === '+' && isName(n.val, x)) { say(inIf(s.body, n) ? 'sum-if' : 'sum', over, s); }
          else if (n.op === '*' && isName(n.val, x)) { say('product', over, s); }
          else if (n.op === '+' && isInt(n.val, 1)) { say(inIf(s.body, n) ? 'count-if' : 'count', over, s); }
          else if (n.op === '+' && n.val && n.val.k === 'call' && n.val.op === 'conv.str') { say('join', over, s); }
          else if (n.op === '+' && uses(n.val, x)) { say(inIf(s.body, n) ? 'sum-if' : 'sum', over, s); }
        }
        if (n.k === 'assign' && n.val && n.val.k === 'call' && (n.val.op === 'num.max' || n.val.op === 'num.min') && uses(n.val, x)) { say(n.val.op === 'num.max' ? 'max' : 'min', over, s); }
        if (n.k === 'call' && n.op === 'list.append') { if (isName(n.args[1], x)) { if (inIf(s.body, n)) { say('filter', over, s); } } else if (uses(n.args[1], x)) { say('map', over, s); } }
        if (n.k === 'ret' && n.val && n.val.k === 'lit' && n.val.t === 'bool' && inIf(s.body, n)) { say(n.val.v === 'true' ? 'contains' : 'all', over, s); }
        if (n.k === 'ret' && isName(n.val, x) && s.k === 'forrange' && inIf(s.body, n)) { say('find', over, s); }
        if (n.k === 'call' && n.op === 'dict.get_default' && isName(n.args[1], x)) { say('frequency', over, s); }
      });
    }
    function inIf(body, node) { var yes = false; walk(body, function (n) { if (n.k === 'if') { walk([n.then, n.else], function (m) { if (m === node) { yes = true; } }); } }); return yes; }
    var pops = new Set(), appends = new Set();
    walk(g.body, function (n) {
      if (n.k === 'foreach' || n.k === 'forrange') {
        loop(n); walk(n.body, function (m) { if (m !== n && (m.k === 'foreach' || m.k === 'forrange')) { say('nested-loop', '', n); } if (m.k === 'assign' && m.to && m.to.k === 'index' && m.val && uses(m.val, m.to.o.v) > 0 && m.val.k !== 'index') { say('table', m.to.o.v || '', n); } });
      }
      if (n.k === 'while') {
        var mid = null; walk(n.body, function (m) { if (m.k === 'assign' && isName(m.to) && m.val && m.val.k === 'bin' && (m.val.op === '//' || m.val.op === '/' || m.val.op === '>>')) { mid = m.to.v; } });
        if (mid && n.cond && n.cond.k === 'cmp') { var moved = false; walk(n.body, function (m) { if (m.k === 'assign' && isName(m.to) && uses(m.val, mid)) { moved = true; } }); if (moved) { say('halving', '', n); } }
      }
      if (n.k === 'call' && n.op === 'list.pop' && isName(n.args[0])) { pops.add(n.args[0].v); }
      if (n.k === 'call' && n.op === 'list.append' && isName(n.args[0])) { appends.add(n.args[0].v); }
      if (n.k === 'call' && !n.op && n.fn === f.name) { say('recursion', '', n); }
      if (n.k === 'call' && /^io\.read/.test(n.op || '')) { say('read-input', '', n); }
    });
    pops.forEach(function (v) { if (appends.has(v)) { say('stack', v, g); } });
    walk(g.body, function (n) { if (n.k === 'index' && isName(n.o) && isName(n.i) && appends.has(n.o.v)) { var h = n.i.v, moves = false; walk(g.body, function (m) { if (m.k === 'aug' && m.op === '+' && isName(m.to, h) && isInt(m.val, 1)) { moves = true; } }); if (moves && /head|front/i.test(h)) { say('queue', n.o.v, n); } } });
    // exchange through a third variable
    (function blocks(l) { for (var i = 0; i + 2 < (l || []).length; i++) { var a = l[i], b = l[i + 1], c = l[i + 2]; if (a.k === 'assign' && b.k === 'assign' && c.k === 'assign' && isName(a.to) && a.val.k === 'index' && same(b.to, a.val) && b.val.k === 'index' && same(c.to, b.val) && isName(c.val, a.to.v)) { say('swap', a.val.o.v || '', a); } } (l || []).forEach(function (s) { ['body', 'then', 'else'].forEach(function (k) { if (Array.isArray(s[k])) { blocks(s[k]); } }); }); })(g.body);
    return found;
  }
  return { normalize: normalize, concepts: concepts, lift: lift };
});
