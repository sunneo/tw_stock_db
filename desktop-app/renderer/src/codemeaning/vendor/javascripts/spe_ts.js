// The grammars of redmine_ai_chat (web-tree-sitter 0.25) for the code converters ported from desktop-app, which were written for the older shape of the library:
// there hasError, isNamed, isMissing and isExtra are functions and Parser.Language exists. SpeTs.adapt(module) gives that shape; SpeTs.open(base) loads the parsers
// in the page (base: the assets of redmine_ai_chat) -> { parse(lang, source) -> Promise<rootNode> }.
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeTs = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var FLAGS = { hasError: 1, isNamed: 1, isMissing: 1, isExtra: 1 }, GRAMMAR = { python: 'python', py: 'python', nodejs: 'javascript', javascript: 'javascript', js: 'javascript', java: 'java', c: 'c', cpp: 'cpp', cs: 'c_sharp', csharp: 'c_sharp', ruby: 'ruby', rb: 'ruby', rust: 'rust', lua: 'lua' };
  var NEAR = /^(parent|firstChild|lastChild|firstNamedChild|lastNamedChild|nextSibling|previousSibling|nextNamedSibling|previousNamedSibling)$/;
  function wrap(n) {
    if (!n || typeof n !== 'object') { return n; }
    return new Proxy(n, { get: function (t, k) {
      var v = t[k]; if (typeof k === 'string' && FLAGS[k] && typeof v === 'boolean') { return function () { return v; }; }
      if (k === 'children' || k === 'namedChildren') { return v.map(wrap); } if (typeof k === 'string' && NEAR.test(k)) { return wrap(v); }
      if (typeof v === 'function') { return function () { var r = v.apply(t, arguments); return Array.isArray(r) ? r.map(wrap) : r && typeof r === 'object' && 'type' in r ? wrap(r) : r; }; }
      return v;
    } });
  }
  function adapt(T) {
    var Base = T.Parser || T;
    function Parser() { var p = new Base(); this.setLanguage = function (l) { p.setLanguage(l); return this; }; this.parse = function (src) { var tree = p.parse(src); return { rootNode: wrap(tree.rootNode), delete: function () { tree.delete(); } }; }; }
    Parser.init = function (o) { return Base.init(o); }; Parser.Language = T.Language || Base.Language;
    return Parser;
  }
  var loaded = {};
  function open(base, version) {
    if (loaded[base]) { return loaded[base]; }
    var at = function (f) { return base.replace(/\/?$/, '/') + 'treesitter/' + f + (version ? '?v=' + encodeURIComponent(version) : ''); };
    return (loaded[base] = fetch(at('tree-sitter.cjs')).then(function (r) { if (!r.ok) { throw new Error('tree-sitter: HTTP ' + r.status); } return r.text(); }).then(function (code) {
      var m = { exports: {} }; new Function('module', 'exports', 'require', '__dirname', '__filename', code)(m, m.exports, undefined, '', ''); // a file of this Redmine, as AI Chat loads it
      var P = adapt(m.exports); return P.init({ locateFile: function () { return at('tree-sitter.wasm'); } }).then(function () {
        var parsers = {};
        function parser(lang) { var g = GRAMMAR[lang]; if (!g) { return Promise.reject(new Error('no grammar for ' + lang)); } if (!parsers[g]) { parsers[g] = P.Language.load(at('tree-sitter-' + g + '.wasm')).then(function (l) { var p = new P().setLanguage(l); return function (source) { return p.parse(source).rootNode; }; }); } return parsers[g]; }
        return { parser: parser, parse: function (lang, source) { return parser(lang).then(function (f) { return f(source); }); } };
      });
    }).catch(function (e) { delete loaded[base]; throw e; }));
  }
  return { adapt: adapt, wrap: wrap, open: open, GRAMMAR: GRAMMAR };
});
