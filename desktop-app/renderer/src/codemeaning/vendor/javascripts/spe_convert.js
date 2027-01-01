// One door to the code converters of assets/ir (ported from desktop-app): source of one language -> the common form -> source of another.
//   SpeConvert(parser(lang) -> Promise<source -> rootNode>) -> { langs, toIR(source, lang), emit(ir, lang), convert(source, from, to) -> { ok, code, natives, errors } }
//   SpeConvert.open(base, ts) loads the parts in the page. Languages: py nodejs java c cpp cs rb pl ts sh matlab rust go.
// Perl, shell, MATLAB and Go are read without a grammar; TypeScript and Rust use the JavaScript and Rust grammars.
// natives counts the statements the common form does not know and keeps as text: they survive within one language only, and ok says whether the result is complete.
(function (root, factory) { var f = factory(root); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeConvert = f; } })(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var PARTS = ['ir_core', 'json_struct_core', 'ir_ops_core', 'ir_prep_core', 'ir_in_brace_core', 'ir_in_typed_core', 'ir_in_python_core', 'ir_in_ruby_core', 'ir_in_perl_core', 'ir_out_python_core', 'ir_out_js_core', 'ir_out_java_core', 'ir_out_typed_core', 'ir_out_cpp_core', 'ir_out_cs_core', 'ir_out_dyn_core', 'ir_out_ruby_core', 'ir_out_perl_core', 'ext_rust', 'ext_go', 'ext_ts', 'ext_shell', 'ext_matlab', 'ext_c', 'ext_c_libs', 'ext_c_chain', 'ext_c_containers', 'ext_py_plain', 'py_faithful', 'py_checked'];
  // The languages added here, each one file that reads and writes: [file, global, grammar it is read with]
  var EXT = { ts: ['ext_ts', 'SpeIrTs', 'js'], sh: ['ext_shell', 'SpeIrShell'], matlab: ['ext_matlab', 'SpeIrMatlab'], rust: ['ext_rust', 'SpeIrRust', 'rust'], go: ['ext_go', 'SpeIrGo'] };
  var NAMES = { py: 'py', python: 'py', js: 'nodejs', mjs: 'nodejs', cjs: 'nodejs', nodejs: 'nodejs', javascript: 'nodejs', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'cs', csharp: 'cs', rb: 'rb', ruby: 'rb', pl: 'pl', pm: 'pl', perl: 'pl', ts: 'ts', tsx: 'ts', typescript: 'ts', sh: 'sh', bash: 'sh', shell: 'sh', m: 'matlab', matlab: 'matlab', rs: 'rust', rust: 'rust', go: 'go', golang: 'go' };
  var GLOBALS = { prep: 'FaIrPrep', py: 'FaIrInPython', brace: 'FaIrInBrace', typed: 'FaIrInTyped', rb: 'FaIrInRuby', pl: 'FaIrInPerl' }, OUT = { py: ['Python', 'python'], nodejs: ['Js', 'js'], java: ['Java', 'java'], c: ['C', 'c'], cpp: ['Cpp', 'cpp'], cs: ['Cs', 'cs'], rb: ['Ruby', 'ruby'], pl: ['Perl', 'perl'] };
  function SpeConvert(parser) {
    var node = typeof require === 'function' && typeof module === 'object';
    function part(file, name) { return node ? require('../ir/' + file + '.js') : root[name]; }
    var prep = function () { return part('ir_prep_core', GLOBALS.prep); }, patterns = {};
    function lang(l) { var n = NAMES[String(l || '').toLowerCase()]; if (!n) { throw new Error('This language cannot be converted: ' + l); } return n; }
    async function toIR(source, from) {
      var f = lang(from), src = String(source), r;
      if (EXT[f]) { r = part(EXT[f][0], EXT[f][1]).parse(src, EXT[f][2] ? await parser(EXT[f][2]) : undefined); return { ir: r.ir, natives: r.natives || 0, syntax: r.syntax !== false, diags: r.diags || [] }; }
      // C: containers written by hand, and what the C writer wrote, are read by ext_c_containers; other C by the brace reader
      if (f === 'c') {
        var ctree = (await parser(f))(src), cr = part('ext_c_containers', 'SpeIrCRead').read(ctree);
        if (cr.ir) { return { ir: cr.ir, natives: 0, syntax: !(ctree.hasError && ctree.hasError()), diags: [] }; }
        // the brace reader drops fputs without saying so: such a program is refused instead
        if (cr.containers || /\bfputs\s*\(/.test(src)) { return { ir: { ir: 'fa-core-ir', v: 1, src: { lang: 'c' }, name: 'Module', imports: [], body: [], refused: cr.refused || 'a C program using fputs that cannot be read faithfully' }, natives: 1, syntax: !(ctree.hasError && ctree.hasError()), diags: [{ level: 'error', msg: cr.refused || 'a C program using fputs that cannot be read faithfully' }] }; }
      }
      if (f === 'pl') { var pl = part('ir_in_perl_core', GLOBALS.pl); patterns.pl = patterns.pl || pl.buildPatterns(); r = pl.fromSource(src, { source: src, patterns: patterns.pl }); }
      else {
        var parse = await parser(f), tree = parse(src), bad = !!(tree.hasError && tree.hasError());
        if (f === 'py') { r = part('ir_in_python_core', GLOBALS.py).fromTree(tree, { source: src }); }
        else if (f === 'rb') { var rb = part('ir_in_ruby_core', GLOBALS.rb); patterns.rb = patterns.rb || rb.buildPatterns(parse); r = rb.fromTree(tree, { source: src, patterns: patterns.rb }); }
        else { var typed = f === 'cpp' || f === 'cs', m = typed ? part('ir_in_typed_core', GLOBALS.typed) : part('ir_in_brace_core', GLOBALS.brace); patterns[f] = patterns[f] || m.buildPatterns(f, parse); r = m.fromTree(parse(src), { lang: f, source: src, patterns: patterns[f] }); }
        r.syntax = !bad;
      }
      return { ir: r.ir, natives: r.coverage && r.coverage.natives || 0, syntax: r.syntax !== false, diags: r.diags || [] };
    }
    // Statements outside every function become main(), for the languages that need one or a declaration: only when no function reads what they set.
    function inMain(ir) {
      var loose = (ir.body || []).filter(function (s) { return s.k !== 'func' && s.k !== 'import' && s.k !== 'comment' && s.k !== 'declare'; });
      var work = loose.filter(function (s) { return !(s.k === 'assign' && s.val && s.val.k === 'lit') && !(s.k === 'expr' && s.e && s.e.k === 'call' && !s.e.op); });
      if (!work.length || ir.entry) { return ir; }
      var set = new Set(), seen = new Set();
      function walk(n, see) { if (Array.isArray(n)) { n.forEach(function (x) { walk(x, see); }); } else if (n && typeof n === 'object') { see(n); Object.keys(n).forEach(function (k) { walk(n[k], see); }); } }
      walk(loose, function (n) { if (n.k === 'assign' && n.to && n.to.k === 'name') { set.add(n.to.v); } if (n.k === 'forrange' || n.k === 'foreach') { set.add(n.var); } });
      var funcs = ir.body.filter(function (s) { return s.k === 'func'; }), shared = false;
      funcs.forEach(function (f) { var own = new Set(f.params.map(function (p) { return p.name; })); walk(f.body, function (n) { if (n.k === 'assign' && n.to && n.to.k === 'name') { own.add(n.to.v); } if (n.k === 'forrange' || n.k === 'foreach') { own.add(n.var); } }); walk(f.body, function (n) { (n.globals || []).forEach(function (v) { own.delete(v); shared = true; }); }); walk(f.body, function (n) { if (n.k === 'name' && set.has(n.v) && !own.has(n.v)) { shared = true; } }); seen.add(f.name); });
      if (shared) { return ir; }
      var name = seen.has('main') ? 'run_main' : 'main';
      return Object.assign({}, ir, { entry: name, body: ir.body.filter(function (s) { return loose.indexOf(s) < 0; }).concat([{ k: 'func', name: name, params: [], ret: { t: 'void' }, body: loose, made: true }]) });
    }
    // `for ch in s` over text, for the many languages that cannot walk a string: by position, one character at a time.
    function walkText(ir) {
      var n = 0;
      function walk(x) {
        if (Array.isArray(x)) { return x.filter(function (y) { return !(y && y.k === 'declare'); }).map(walk); }
        if (!x || typeof x !== 'object') { return x; }
        var o = {}; Object.keys(x).forEach(function (k) { o[k] = walk(x[k]); });
        // prepare() runs again on this tree and says anew where each variable is declared
        if (o.k === 'assign') { delete o.decl; }
        if (o.k === 'foreach' && o.iter && o.iter.ty && o.iter.ty.t === 'str' && (o.iter.k === 'name' || o.iter.k === 'lit')) {
          var at = 'at_' + o.var + (n++ || ''), str = o.iter.k === 'lit' ? o.iter : { k: 'name', v: o.iter.v };
          var one = { k: 'assign', to: { k: 'name', v: o.var }, val: { k: 'call', op: 'str.char_at', args: [str, { k: 'name', v: at }] } };
          return { k: 'forrange', var: at, from: { k: 'lit', t: 'int', v: '0' }, to: { k: 'call', op: 'coll.len', args: [str] }, step: null, body: [one].concat(o.body), pos: o.pos };
        }
        return o;
      }
      return walk(ir);
    }
    // Python's sets and print(sep=, end=) in another language: what would not behave the same there is reported. ir: prepared.
    function checkPython(ir, to) {
      var IR = part('ir_core', 'FaIr'), out = [], seen = new Set();
      function bad(msg, n) { var m = msg + (n && n.pos ? ' (line ' + n.pos[0] + ')' : ''); if (!seen.has(m)) { seen.add(m); out.push(m); } }
      var isSet = function (t) { return !!t && t.t === 'set'; }, inside = function (t) { return !!t && !!t.a && t.a.some(function (x) { return x.t === 'set' || inside(x); }); };
      var unsure = function (t) { return !t || t.t === 'unknown'; };
      var copies = to === 'cpp' || to === 'rust', textKeys = to === 'pl' || to === 'sh' || to === 'matlab';
      var funcs = {}; IR.funcs(ir).forEach(function (f) { funcs[f.name] = f; });
      function element(set, x, what, n) {
        var el = set.a[0]; if (unsure(el)) { if ((to === 'pl' || to === 'sh') && what !== 'add()') { bad(what + ' needs to know what the set holds: annotate it (set[int], set[str])', n); } return; } // Perl and bash take 1 and "1" for one key
        if (unsure(x.ty) || !IR.tyEq(el, x.ty)) { bad(what + ' with ' + IR.tyStr(x.ty) + ' on a set of ' + IR.tyStr(el) + ' does not behave the same', n); }
      }
      function held(t, n) {
        if (inside(t)) { bad('a set inside a list, dictionary or set is not converted', n); }
        if (!isSet(t) || unsure(t.a[0])) { return; }
        var el = t.a[0].t;
        if (!/^(int|str|float|bool)$/.test(el)) { bad('a set of ' + IR.tyStr(t.a[0]) + ' (mixed or unsupported elements) is not converted', n); }
        else if ((textKeys && el === 'float') || (to === 'matlab' && el === 'bool')) { bad('a set of ' + el + ' cannot be kept exactly in this language', n); }
      }
      function expression(e) {
        if (e.mustBeStr && (!e.ty || e.ty.t !== 'str')) { bad(e.mustBeStr + ' needs a string', e); }
        held(e.ty, e);
        if (e.k === 'call' && e.fn === 'set' && !funcs.set && (e.args || []).length) { bad('set(...) of this is not converted', e); }
        if (e.k === 'cmp' && (isSet(e.l.ty) || isSet(e.r.ty))) { bad('comparing sets is not converted', e); }
        if (e.k === 'bin' && (isSet(e.l.ty) || isSet(e.r.ty))) { bad('the operator ' + e.op + ' on a set is not converted', e); }
        if (e.k !== 'call') { return; }
        var args = e.args || [];
        if (!e.op) { if (to === 'cpp' && args.some(function (a) { return a.k === 'call' && a.fn === 'set'; })) { bad('a new set() passed to a function: give it a name first', e); } return; }
        var a0 = args[0] && args[0].ty;
        if (e.op === 'set.add' || e.op === 'set.remove' || e.op === 'set.discard') {
          var method = e.op.slice(4);
          if (!isSet(a0)) { bad(method + '() is converted only for a set, this is ' + IR.tyStr(a0), e); } else { element(a0, args[1], method + '()', e); }
          return;
        }
        if (e.op === 'coll.contains' && isSet(a0)) { element(a0, args[1], '"in"', e); return; }
        args.forEach(function (a) {
          if (!isSet(a.ty)) { return; }
          if (e.op === 'conv.str' || e.op === 'io.print_line') { bad('printing a set is not converted: Python has an order of its own', e); }
          else if (!/^(coll\.len|list\.(min|max|sum|sorted))$/.test(e.op)) { bad(e.op + ' of a set is not converted (it depends on the order or copies the set)', e); }
          else if (to === 'matlab' && e.op !== 'coll.len') { bad(e.op + ' of a set is not converted to MATLAB', e); }
          else if (e.op === 'list.sum' && a.ty.a[0].t === 'float') { bad('the sum of a set of floats depends on its order', e); }
        });
      }
      function body(list, params, ret) {
        (list || []).forEach(function (s) {
          if (s.k === 'func') { body(s.body, new Set(s.params.map(function (p) { return p.name; })), s); return; }
          ['to', 'val', 'e', 'cond', 'iter', 'from', 'step'].forEach(function (k) { if (s[k] && typeof s[k] === 'object') { IR.walkExpr(s[k], expression); } });
          if (s.k === 'foreach' && isSet(s.iter.ty)) { bad('a loop over a set is not converted: Python walks it in an order of its own', s); }
          if (s.k === 'aug' && isSet(s.to.ty)) { bad('changing a set with ' + s.op + '= is not converted', s); }
          if (copies && s.k === 'assign' && s.val && isSet(s.val.ty)) {
            if (s.val.k !== 'call' || !s.val.fn) { bad('a second name for a set would be a copy in this language', s); }
            else if (s.to.k === 'name' && params.has(s.to.v)) { bad('a set parameter that gets a new set is not converted', s); }
          }
          if (copies && s.k === 'ret' && s.val && isSet(s.val.ty) && s.val.k === 'name' && (params.has(s.val.v) || !(ret && ret.locals && ret.locals[s.val.v]))) { bad('handing back a set the caller already has would copy it in this language', s); }
          body(s.then, params, ret); body(s.else, params, ret); body(s.body, params, ret);
        });
      }
      var globals = ir.locals || {}, held_ = {};
      function own(f, name) { return f.params.some(function (p) { return p.name === name; }) || Object.prototype.hasOwnProperty.call(f.locals || {}, name); }
      function names(f, see) { IR.walkStmts(f.body, function (s) { ['to', 'val', 'e', 'cond', 'iter', 'from', 'step'].forEach(function (k) { if (s[k] && typeof s[k] === 'object') { IR.walkExpr(s[k], see); } }); }); }
      var shared = function (f, x) { return x && x.k === 'name' && !own(f, x.v) && isSet(globals[x.v]); };
      IR.funcs(ir).forEach(function (f) { names(f, function (e) { if (e.k === 'call' && e.op === 'set.add' && shared(f, e.args[0]) && e.args[1].ty) { var v = e.args[0].v; held_[v] = IR.tyJoin(held_[v] || globals[v].a[0], e.args[1].ty); } }); });
      Object.keys(held_).forEach(function (v) { globals[v] = IR.set(held_[v]); });
      IR.funcs(ir).forEach(function (f) { names(f, function (e) { if (shared(f, e)) { e.ty = globals[e.v]; } }); });
      IR.walkStmts(ir.body.filter(function (s) { return s.k !== 'func'; }), function (s) { ['to', 'val', 'e', 'cond', 'iter'].forEach(function (k) { if (s[k] && typeof s[k] === 'object') { IR.walkExpr(s[k], function (e) { if (e.k === 'name' && held_[e.v]) { e.ty = globals[e.v]; } }); } }); if (s.k === 'assign' && s.to.k === 'name' && held_[s.to.v]) { s.ty = s.to.ty = globals[s.to.v]; } });
      body(ir.body, new Set(), null);
      IR.funcs(ir).forEach(function (f) { Object.keys(f.locals || {}).forEach(function (v) { held(f.locals[v], f); }); f.params.forEach(function (p) { held(p.ty, f); }); held(f.ret, f); });
      return out;
    }
    function emit(ir, to, options) {
      var t = lang(to); if (ir.refused) { return { code: '', errors: ['C: ' + ir.refused] }; } if (t !== 'py') { ir = inMain(ir); }
      // Rust and Go make a program: functions alone get a main that does nothing
      if ((t === 'rust' || t === 'go') && !ir.entry && !(ir.body || []).some(function (x) { return x.k === 'func' && x.name === 'main'; }) && (ir.body || []).every(function (x) { return x.k === 'func' || x.k === 'import' || x.k === 'comment'; })) { ir = Object.assign({}, ir, { entry: 'main', body: ir.body.concat([{ k: 'func', name: 'main', params: [], ret: { t: 'void' }, body: [{ k: 'pass' }] }]) }); }
      // Python source: the checks it needs in the target (py_checked); a variable that may be unset is flagged before types are settled
      var pyChecks = [], checkedPart = ir.src && ir.src.lang === 'python' ? part('py_checked', 'SpePyChecked') : null;
      if (checkedPart && t !== 'py') { var flagged = checkedPart.assigned(ir, t, prep()); ir = flagged.ir; pyChecks = flagged.errors; }
      var o = OUT[t], out = t === 'c' ? part('ext_c', 'SpeIrC') : EXT[t] ? part(EXT[t][0], EXT[t][1]) : part('ir_out_' + o[1] + '_core', 'FaIrOut' + o[0]), given = t === 'py' ? { negative: true } : undefined, ready = prep().prepare(ir, given); if (t !== 'py') { var plainText = walkText(ready.ir); ready = prep().prepare(plainText); }
      var checks = t !== 'py' && ir.src && ir.src.lang === 'python' ? checkPython(ready.ir, t) : []; // before the writers, which rewrite the tree
      // Python source: what a function shares with the module, and an element or key that is not there
      var python = t !== 'py' && ir.src && ir.src.lang === 'python', e;
      if (python) {
        var faithful = part('py_faithful', 'SpePyFaithful'), OPS = part('ir_ops_core', 'FaIrOps');
        checks = checks.concat(pyChecks, checkedPart.apply(ready.ir, t, options && options.checkNames || {}, options));
        checks = checks.concat(faithful.module(ready.ir, t));
        faithful.inRange(ready.ir);
        checks = checks.concat(faithful.augments(ready.ir, t));
        var text = checkedPart.text(ready.ir, t); checks = checks.concat(text.errors);
        e = OPS.checked(true, function () { return OPS.wide(text.wide, function () { return out.emit(ready.ir, options); }); });
        e = { code: checkedPart.header(e.code, t, text), diags: e.diags };
      } else { e = out.emit(ready.ir, options); }
      return { code: e.code, errors: checks.concat((e.diags || []).filter(function (d) { return d.level === 'error'; }).map(function (d) { return d.msg || d.message || String(d.code || d); })) };
    }
    async function convert(source, from, to, options) {
      if (lang(from) === 'py' && lang(to) !== 'py') {
        var pyParse = await parser('py'), checkedFirst = part('py_checked', 'SpePyChecked'), held = checkedFirst.frames(pyParse(String(source))); // before comprehensions are written out
        options = Object.assign({}, options, { frames: held });
        source = part('ext_py_plain', 'SpePyPlain')(String(source), pyParse); // the short forms said with loops first
        var withChecks = part('py_checked', 'SpePyChecked').source(source); source = withChecks.text; options = Object.assign({}, options, { checkNames: withChecks.names });
      }
      var a = await toIR(source, from); if (!a.syntax) { return { ok: false, code: '', natives: a.natives, errors: ['The source has syntax errors.'] }; }
      var b; try { b = emit(a.ir, to, options); } catch (e) { return { ok: false, code: '', natives: a.natives, errors: [e.message] }; }
      return { ok: !b.errors.length && (lang(from) === lang(to) || !a.natives), code: b.code, natives: a.natives, errors: b.errors };
    }
    return { langs: Object.keys(OUT).concat(Object.keys(EXT)), lang: lang, toIR: toIR, emit: emit, convert: convert };
  }
  SpeConvert.PARTS = PARTS; SpeConvert.NAMES = NAMES;
  var loading = null;
  SpeConvert.open = function (base, ts, version) { // base: the assets of this plugin; ts: SpeTs.open(base of redmine_ai_chat)
    if (!loading) {
      loading = PARTS.reduce(function (chain, f) { return chain.then(function () { return new Promise(function (ok, no) { var s = root.document.createElement('script'); s.src = base.replace(/\/?$/, '/') + 'ir/' + f + '.js' + (version ? '?v=' + version : ''); s.onload = ok; s.onerror = function () { s.remove(); no(new Error('could not load ' + f)); }; root.document.head.appendChild(s); }); }); }, Promise.resolve()).catch(function (e) { loading = null; throw e; });
    }
    return loading.then(function () { return Promise.resolve(ts); }).then(function (t) { return SpeConvert(t.parser); });
  };
  return SpeConvert;
});
