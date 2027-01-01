// A Python program written in another language, where the writers alone would change what it does:
//   module(preparedIr, target) -> [why it cannot be converted]: the module's variables that functions use (declared, renamed, or refused)
//   inRange(preparedIr): marks the positions that a loop over range(len(x)) cannot take out of x, so that they are written plainly
//   augments(preparedIr, target) -> [errors]: x[i] += v becomes x[i] = x[i] + v where a checked x[i] cannot be assigned to
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ir_core.js'), require('./ir_prep_core.js')); } else { root.SpePyFaithful = factory(root.FaIr, root.FaIrPrep); } })(typeof self !== 'undefined' ? self : this, function (IR, Prep) {
  'use strict';
  var FIELDS = ['to', 'val', 'e', 'cond', 'iter', 'from', 'step'];
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function each(s, see) { FIELDS.forEach(function (k) { if (s[k] && typeof s[k] === 'object') { IR.walkExpr(s[k], see); } }); }
  function isLoop(s) { return s.k === 'forrange' || s.k === 'foreach'; }
  function isSet(s) { return (s.k === 'assign' || s.k === 'aug') && s.to.k === 'name'; }
  function where(n) { return n && n.pos ? ' (line ' + n.pos[0] + ')' : ''; }

  // The names a function has of its own, and the ones it declares global.
  function namesOf(f) {
    var own = new Set(f.params.map(function (p) { return p.name; })), declared = new Set();
    IR.walkStmts(f.body, function (s) { (s.globals || []).forEach(function (v) { declared.add(v); }); if (isSet(s)) { own.add(s.to.v); } if (isLoop(s)) { own.add(s.var); } });
    declared.forEach(function (v) { own.delete(v); });
    return { own: own, declared: declared };
  }

  // The first thing a function does with a name of its own must be to set it: otherwise Python fails there, whatever the module holds.
  function readFirst(f, v) {
    var done = false, bad = null;
    IR.walkStmts(f.body, function (s) {
      if (done) { return; }
      var reads = false;
      each(s.k === 'assign' && s.to.k === 'name' ? { val: s.val } : s, function (e) { if (e.k === 'name' && e.v === v) { reads = true; } });
      if (reads) { done = true; bad = s; } else if ((s.k === 'assign' && s.to.k === 'name' && s.to.v === v) || (isLoop(s) && s.var === v)) { done = true; }
    });
    return bad;
  }

  function moduleVariables(ir, to) {
    var out = [], funcs = IR.funcs(ir), byName = {}, top = ir.body.filter(function (s) { return s.k !== 'func' && s.k !== 'import' && s.k !== 'comment'; });
    var live = to === 'nodejs' || to === 'ts' || to === 'rb' || to === 'pl', fixed = to === 'java' || to === 'cs' || to === 'cpp';
    funcs.forEach(function (f) { byName[f.name] = f; });
    var info = new Map(), names = new Set();
    IR.walkStmts(top, function (s) { if (isSet(s)) { names.add(s.to.v); } if (isLoop(s)) { names.add(s.var); } });
    funcs.forEach(function (f) { var n = namesOf(f); info.set(f, n); n.declared.forEach(function (v) { names.add(v); if (!live) { out.push('a function changes the module variable ' + v + ' (global ' + v + '): not converted to this language' + where(f)); } }); });
    var shared = new Set();
    funcs.forEach(function (f) { var n = info.get(f); IR.walkStmts(f.body, function (s) { if (isLoop(s) && n.declared.has(s.var)) { out.push('the loop variable ' + s.var + ' is declared global: not converted' + where(s)); } }); });
    funcs.forEach(function (f) {
      var n = info.get(f); n.uses = new Set(); n.calls = new Set();
      IR.walkStmts(f.body, function (s) {
        each(s, function (e) { if (e.k === 'name' && names.has(e.v) && !n.own.has(e.v)) { n.uses.add(e.v); } if (e.k === 'call' && e.fn && byName[e.fn]) { n.calls.add(e.fn); } });
        if (isSet(s) && n.declared.has(s.to.v)) { n.uses.add(s.to.v); }
      });
      n.uses.forEach(function (v) { shared.add(v); });
      n.own.forEach(function (v) { if (names.has(v) && !f.params.some(function (p) { return p.name === v; })) { var at = readFirst(f, v); if (at) { out.push(v + ' is a variable of ' + f.name + '() that is read before it is set there: Python fails at that point' + where(at)); } } });
    });
    if (!top.length && !shared.size) { return out; }
    if ((live || fixed) && names.size) { names.forEach(function (v) { if (byName[v]) { out.push(v + ' names both a function and a variable'); } }); }

    // where each module variable is first set by a statement of its own
    var direct = new Map(), count = new Map();
    top.forEach(function (s, i) { if (s.k === 'assign' && s.to.k === 'name' && !direct.has(s.to.v)) { direct.set(s.to.v, i); } });
    IR.walkStmts(top, function (s) { if (isSet(s)) { count.set(s.to.v, (count.get(s.to.v) || 0) + 1); } });

    if (fixed) {
      count.forEach(function (n, v) { if (n > 1) { out.push('the module variable ' + v + ' is set more than once outside the functions: not converted to this language'); } });
      shared.forEach(function (v) {
        var set = direct.has(v) ? ir.body.indexOf(top[direct.get(v)]) : -1;
        if (set < 0) { out.push('the module variable ' + v + ' that a function uses is not set by a statement of its own: not converted to this language'); return; }
        if (to === 'cpp' && funcs.some(function (f) { return info.get(f).uses.has(v) && ir.body.indexOf(f) < set; })) { out.push('the module variable ' + v + ' is set after a function that uses it: C++ needs it first'); }
      });
      return out;
    }
    var quiet = to === 'rb' || to === 'pl' || to === 'sh';
    if (!live && to !== 'sh') { return out; }

    var loops = new Set(); IR.walkStmts(top, function (s) { if (isLoop(s)) { loops.add(s.var); } });
    shared.forEach(function (v) {
      if (loops.has(v)) { out.push('a function uses ' + v + ', the variable of a loop outside the functions: not converted'); return; }
      if (!direct.has(v)) { out.push('the module variable ' + v + ' that a function uses is set only inside a function or a block: not converted'); return; }
      top.slice(0, direct.get(v)).forEach(function (s) { IR.walkStmts([s], function (x) { each(x, function (e) { if (e.k === 'name' && e.v === v) { out.push('the module variable ' + v + ' is used before it is set' + where(x)); } }); }); });
    });
    // JavaScript fails on a variable that is not set yet, as Python does. Ruby, Perl and bash would read nothing: every call must come after.
    if (quiet) {
      top.forEach(function (s, i) {
        var todo = []; IR.walkStmts([s], function (x) { each(x, function (e) { if (e.k === 'call' && e.fn && byName[e.fn]) { todo.push(e.fn); } }); });
        var seen = new Set();
        while (todo.length) {
          var name = todo.pop(); if (seen.has(name)) { continue; } seen.add(name);
          var n = info.get(byName[name]); n.calls.forEach(function (c) { todo.push(c); });
          n.uses.forEach(function (v) { if (direct.has(v) && !(direct.get(v) < i)) { out.push(name + '() may run before the module variable ' + v + ' is set' + where(s)); } });
        }
      });
    }
    if (out.length || to === 'sh') { return out; }

    if (to === 'rb') {
      var taken = /^(stdin|stdout|stderr|DEBUG|FILENAME|LOADED_FEATURES|LOAD_PATH|PROGRAM_NAME|VERBOSE|SAFE|_)$/;
      var global = function (v) { return '$' + (taken.test(v) ? v + '_g' : v); };
      var rename = function (body, which) {
        IR.walkStmts(body, function (s) {
          each(s, function (e) { if (e.k === 'name' && which.has(e.v)) { e.v = global(e.v); } });
          if (s.k === 'declare' && which.has(s.name)) { s.name = global(s.name); }
        });
      };
      // a target and an expression may be one object: every node is renamed once, by its first name
      rename(top, shared); funcs.forEach(function (f) { rename(f.body, info.get(f).uses); });
      return out;
    }

    // JavaScript and Perl declare a variable where it is first set
    var pseudo = { k: 'func', name: '', params: Array.from(shared).map(function (v) { return { name: v }; }), body: top.slice(), locals: ir.locals || {} };
    Prep.scope({ body: [pseudo] });
    var added = pseudo.body.slice(0, pseudo.body.length - top.length), first = [];
    shared.forEach(function (v) {
      var s = top[direct.get(v)], ty = (ir.locals || {})[v] || s.val.ty;
      s.ty = ty; s.decl = to !== 'pl';
      if (to === 'pl') { first.push({ k: 'declare', name: v, ty: ty }); } // ahead of the subs, which can only see what is above them
    });
    ir.body = first.concat(added, ir.body);
    return out;
  }

  function inRange(ir) {
    var number = function (e) { return e && e.k === 'lit' && e.t === 'int' && !/^-/.test(e.v); };
    var lenOf = function (e) { if (e && e.k === 'bin' && e.op === '-' && number(e.r)) { e = e.l; } return e && e.k === 'call' && e.op === 'coll.len' && e.args[0].k === 'name' ? e.args[0] : null; };
    function loop(s) {
      var a = lenOf(s.to), v = s.var;
      if (!a || !number(s.from) || (s.step && !(number(s.step) && +s.step.v > 0)) || !a.ty || !/^(list|str)$/.test(a.ty.t)) { return; }
      var safe = true;
      IR.walkStmts(s.body, function (x) {
        if ((isSet(x) && (x.to.v === a.v || x.to.v === v)) || (isLoop(x) && (x.var === a.v || x.var === v))) { safe = false; }
        each(x, function (e) { if (e.k === 'call' && ((e.fn && !e.pure) || e.op === 'list.pop')) { safe = false; } });
      });
      if (!safe) { return; }
      var here = function (o, i) { return o.k === 'name' && o.v === a.v && i.k === 'name' && i.v === v; };
      IR.walkStmts(s.body, function (x) {
        if ((x.k === 'assign' || x.k === 'aug') && x.to.k === 'index' && here(x.to.o, x.to.i)) { x.inRange = x.to.inRange = true; }
        each(x, function (e) { if ((e.k === 'index' && here(e.o, e.i)) || (e.k === 'call' && (e.op === 'list.get' || e.op === 'str.char_at') && here(e.args[0], e.args[1]))) { e.inRange = true; } });
      });
    }
    IR.walkStmts(ir.body, function (s) { if (s.k === 'forrange') { loop(s); } });
  }

  function augments(ir, to) {
    var out = [], uid = 0;
    // Java writes x[i] += v as set(i, get(i) + v), MATLAB as x(i) = x(i) + v: an index that does something must still be done once
    var once = to === 'java' || to === 'matlab';
    if (!(once || to === 'nodejs' || to === 'ts' || to === 'rb' || to === 'pl')) { return out; }
    var effects = function (e) { var x = false; IR.walkExpr(e, function (n) { if (n.k === 'call' && ((n.fn && !n.pure) || n.op === 'list.pop' || n.op === 'io.read_line')) { x = true; } }); return x; };
    function body(list) {
      var done = [];
      list.forEach(function (s) {
        ['then', 'else', 'body'].forEach(function (k) { if (s[k]) { s[k] = body(s[k]); } });
        // a list keeps its own += (it changes the list in place, which the writers do)
        if (s.k !== 'aug' || s.to.k !== 'index' || s.inRange || (s.to.ty && s.to.ty.t === 'list')) { done.push(s); return; }
        var t = s.to;
        if (effects(t.o)) { out.push('augmented assignment into a container that a call gives is not converted' + where(s)); done.push(s); return; }
        if (effects(t.i)) {
          var name = 'fa_k' + (++uid), ty = t.i.ty;
          done.push({ k: 'assign', to: { k: 'name', v: name, ty: ty }, val: t.i, decl: true, ty: ty });
          t = Object.assign({}, t, { i: { k: 'name', v: name, ty: ty } });
        }
        if (once) { done.push(Object.assign({}, s, { to: t })); return; }
        var read = IR.clone(t);
        done.push({ k: 'assign', to: t, val: { k: 'bin', op: s.op, l: read, r: s.val, ty: t.ty, pos: s.pos }, pos: s.pos, c: s.c });
      });
      return done;
    }
    ir.body = body(ir.body);
    return out;
  }
  return { module: moduleVariables, inRange: inRange, augments: augments, namesOf: namesOf };
});
