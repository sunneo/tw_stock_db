// The way a source file is written, read off it, and new code brought into the same way: indent, where the opening brace stands, how names are written, quotes,
// semicolons, the space after if/for/while, line ends. Names are only changed where the new code declares them itself, found with the grammar, never in text or comments.
//   SpeStyle.detect(source, lang) -> style        SpeStyle.apply(code, lang, style, rootNode?, keep?) -> code   (keep: names that must stay, the ones the file already uses)
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeStyle = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var BRACE = /^(c|h|cpp|cc|cxx|hpp|java|cs|nodejs|js|mjs|cjs|ts|pl|perl)$/;
  function most(counts, fallback) { var best = fallback, n = 0; Object.keys(counts).forEach(function (k) { if (counts[k] > n) { n = counts[k]; best = k; } }); return best; }
  function words(name) { return String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[_ ]+/).filter(Boolean).map(function (w) { return w.toLowerCase(); }); }
  function shape(name) { if (/^[A-Z0-9_]+$/.test(name)) { return null; } if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(name)) { return 'snake'; } if (/^[a-z]+[a-z0-9]*[A-Z]/.test(name)) { return 'camel'; } if (/^[A-Z][a-z0-9]+([A-Z][a-z0-9]*)*$/.test(name)) { return 'pascal'; } return null; }
  function as(name, how) { var w = words(name); if (!w.length || !how) { return name; } var cap = function (x) { return x.charAt(0).toUpperCase() + x.slice(1); }; return how === 'snake' ? w.join('_') : how === 'camel' ? w[0] + w.slice(1).map(cap).join('') : w.map(cap).join(''); }
  function bare(source) { return String(source).replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); }).replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, '""').replace(/\/\/.*$/gm, ''); }
  function detect(source, lang) {
    var src = String(source), lines = src.split(/\r?\n/), code = bare(src), s = { unit: '    ', brace: 'same', fnBrace: 'same', fnNaming: null, naming: null, quote: null, semi: null, space: true, eol: /\r\n/.test(src) ? '\r\n' : '\n' };
    var steps = {}, last = 0, tabs = 0, spaces = 0;
    lines.forEach(function (l) { if (!l.trim() || /^\s*\*/.test(l)) { return; } var lead = /^[ \t]*/.exec(l)[0]; if (lead[0] === '\t') { tabs++; } else if (lead) { spaces++; } if (lead[0] !== '\t' && lead.length > last && (lead.length - last === 2 || lead.length - last === 4 || lead.length - last === 8)) { steps[lead.length - last] = (steps[lead.length - last] || 0) + 1; } if (lead[0] !== '\t') { last = lead.length; } });
    s.unit = tabs > spaces ? '\t' : ' '.repeat(+most(steps, 4));
    var brace = { same: 0, next: 0 }, fn = { same: 0, next: 0 }, c = code.split(/\r?\n/);
    c.forEach(function (l, i) {
      var t = l.trim(), head = /\)\s*(const\s*|throws [\w., ]+)?\{$/.test(t), alone = t === '{' && i > 0 && /\)\s*(const|throws [\w., ]+)?$/.test(c[i - 1].trim()); if (!head && !alone) { return; }
      var h = (alone ? c[i - 1] : l).trim(), control = /^(\}\s*)?(else\s+)?(if|for|while|switch|catch|foreach|unless|elsif)\b/.test(h), into = control ? brace : fn; into[alone ? 'next' : 'same']++;
    });
    s.brace = brace.next > brace.same ? 'next' : brace.same ? 'same' : fn.next > fn.same ? 'next' : 'same'; s.fnBrace = fn.next > fn.same ? 'next' : fn.same ? 'same' : s.brace;
    s.space = (code.match(/\b(if|for|while|switch)\(/g) || []).length <= (code.match(/\b(if|for|while|switch) \(/g) || []).length;
    if (/^(py|python|nodejs|js|mjs|cjs|ts)$/.test(lang)) { var q = { '\'': (src.match(/'(?:\\.|[^'\\\n])*'/g) || []).length, '"': (src.match(/"(?:\\.|[^"\\\n])*"/g) || []).length }; s.quote = most(q, null); }
    if (/^(nodejs|js|mjs|cjs|ts)$/.test(lang)) { var ends = c.map(function (l) { return l.trim(); }).filter(function (l) { return /^(const|let|var|return)\b/.test(l) && !/[{(\[,]$/.test(l); }); s.semi = ends.length ? ends.filter(function (l) { return /;$/.test(l); }).length * 2 >= ends.length : true; }
    var fns = {}, vars = {}, m, F = /(?:\bdef\s+|\bfunction\s+|\bsub\s+|\b(?:static\s+)?(?:[A-Za-z_][\w:<>\[\]*&]*\s+[*&]?))([A-Za-z_]\w*)\s*\([^;{)]*\)\s*(?:const\s*)?(?::|\{|$)/gm, V = /\b(?:let|const|var|int|long|double|float|char|bool|boolean|auto|String|string|size_t|my)\b[ \t*&]+([A-Za-z_$]\w*)|^[ \t]*([a-z_]\w*)[ \t]*=[^=]/gm;
    while ((m = F.exec(code))) { if (!/^(if|for|while|switch|main|catch)$/.test(m[1]) && shape(m[1])) { fns[shape(m[1])] = (fns[shape(m[1])] || 0) + 1; } }
    while ((m = V.exec(code))) { var n = m[1] || m[2]; if (n && shape(n)) { vars[shape(n)] = (vars[shape(n)] || 0) + 1; } }
    s.fnNaming = most(fns, null); s.naming = most(vars, null) || (s.fnNaming === 'pascal' ? 'camel' : s.fnNaming);
    return s;
  }
  // names the code declares itself -> 'fn' or 'var'
  function declared(node, out) {
    var t = node.type, name = function (n, kind) { while (n && !/identifier$/.test(n.type)) { n = n.childForFieldName('declarator') || n.childForFieldName('name') || null; } if (n && !out.has(n.text)) { out.set(n.text, kind); } };
    if (/^(function_definition|function_declaration|method_declaration|method_definition|method|local_function_statement)$/.test(t)) { name(node.childForFieldName('name') || node.childForFieldName('declarator'), 'fn'); }
    else if (/^(variable_declarator|init_declarator)$/.test(t)) { name(node.childForFieldName('name') || node.childForFieldName('declarator'), 'var'); }
    else if (/^(formal_parameter|parameter_declaration|parameter|required_parameter)$/.test(t)) { name(node.childForFieldName('name') || node.childForFieldName('declarator'), 'var'); }
    else if (t === 'parameters' || t === 'formal_parameters') { node.namedChildren.forEach(function (p) { if (p.type === 'identifier') { name(p, 'var'); } }); }
    else if (t === 'assignment' || t === 'for_statement' || t === 'for_in_statement') { var l = node.childForFieldName('left'); if (l && l.type === 'identifier') { name(l, 'var'); } }
    node.namedChildren.forEach(function (k) { declared(k, out); });
    return out;
  }
  function rename(code, tree, style, keep) {
    var names = declared(tree, new Map()), to = new Map(), used = new Set(keep || []), spots = [];
    names.forEach(function (kind, n) { if (used.has(n) || /^(main|Main|__\w+__|self|this)$/.test(n) || /^[A-Z0-9_]+$/.test(n) || /^.$/.test(n)) { return; } var want = as(n, kind === 'fn' ? style.fnNaming : style.naming); if (want !== n && !names.has(want) && !used.has(want)) { to.set(n, want); } });
    (function walk(n) { if (/^(identifier|field_identifier|simple_identifier)$/.test(n.type) && to.has(n.text) && !(n.parent && /^(attribute|member_expression|field_expression|field_access|member_access_expression)$/.test(n.parent.type) && n.parent.namedChildren[0].startIndex !== n.startIndex)) { spots.push([n.startIndex, n.endIndex, to.get(n.text)]); } n.children.forEach(walk); })(tree);
    spots.sort(function (a, b) { return b[0] - a[0]; }).forEach(function (s) { code = code.slice(0, s[0]) + s[2] + code.slice(s[1]); });
    return code;
  }
  function apply(code, lang, style, tree, keep) {
    var s = style, out = String(code).replace(/\r\n/g, '\n'); if (tree) { out = rename(out, tree, s, keep); }
    var lines = out.split('\n'), unit = 0; lines.forEach(function (l) { var n = /^ */.exec(l)[0].length; if (l.trim() && n && (!unit || n < unit) && n > 1) { unit = n; } }); unit = unit || 4;
    lines = lines.map(function (l) { var lead = /^ */.exec(l)[0].length; return s.unit.repeat(Math.floor(lead / unit)) + ' '.repeat(lead % unit) + l.slice(lead); });
    if (BRACE.test(lang)) {
      var next = [];
      lines.forEach(function (l) {
        var lead = /^[ \t]*/.exec(l)[0], t = l.slice(lead.length), control = /^(\}\s*)?(else\b|(if|for|while|switch|catch|foreach|unless|elsif|do|try|finally)\b)/.test(t), want = control ? s.brace : s.fnBrace;
        if (!s.space) { t = t.replace(/^((\}\s*)?(else )?(if|for|while|switch|catch)) \(/, '$1('); } else { t = t.replace(/^((\}\s*)?(else )?(if|for|while|switch|catch))\(/, '$1 ('); }
        var open = /^(.*[^\s{=,(\[])\s*\{$/.exec(t), object = /[=:(\[]\s*\{$|\breturn\s*\{$/.test(t);
        if (want === 'next' && open && !object && !/^\/\//.test(t)) { var head = open[1], turn = /^\}\s*(else\b.*|catch\b.*|finally\b.*)$/.exec(head); if (turn) { next.push(lead + '}', lead + turn[1], lead + '{'); } else { next.push(lead + head, lead + '{'); } return; }
        if (want === 'same' && t === '{' && next.length && /(\)|\belse|\btry|\bdo)\s*$/.test(next[next.length - 1])) { next[next.length - 1] += ' {'; return; }
        next.push(lead + t);
      });
      lines = next;
    }
    out = lines.join('\n');
    if (s.quote && tree === undefined || s.quote) { var other = s.quote === '\'' ? '"' : '\''; if (/^(py|python|nodejs|js|mjs|cjs|ts)$/.test(lang)) { out = out.replace(/("(?:\\.|[^"\\\n])*")|('(?:\\.|[^'\\\n])*')|(\/\/.*$|#.*$)/gm, function (m, d, q) { var lit = s.quote === '\'' ? d : q; if (!lit || lit.slice(1, -1).indexOf(s.quote) >= 0 || lit.slice(1, -1).indexOf(other) >= 0 || /\\/.test(lit)) { return m; } return s.quote + lit.slice(1, -1) + s.quote; }); } }
    if (s.semi === false && /^(nodejs|js|mjs|cjs|ts)$/.test(lang)) { var l2 = out.split('\n'); out = l2.map(function (l, i) { var nx = (l2[i + 1] || '').trim(); return /;\s*$/.test(l) && !/^\s*(for)\b/.test(l) && !/^[\[(`+\-\/]/.test(nx) ? l.replace(/;\s*$/, '') : l; }).join('\n'); }
    return s.eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out;
  }
  return { detect: detect, apply: apply, as: as, shape: shape, declared: declared };
});
