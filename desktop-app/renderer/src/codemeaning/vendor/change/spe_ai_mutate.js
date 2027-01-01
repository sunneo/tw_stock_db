// The small changes that put common mistakes right, for spe_ai_fix.js. Only proposals: nothing here knows what is right, the person's command or examples judge each one.
// Every change is a few characters or a few lines written the way the file is written (indent, braces, semicolons, line ends); nothing else is touched.
//   SpeAiMutate.candidates(source, lang, { style, keepTop, keepExits }) -> [{ line, was, now, text, rank }]   lower rank = more often the mistake, tried first
//       keepTop: code outside functions is part of what judges, leave it; keepExits: lines that decide how the program ends are part of what judges
//   SpeAiMutate.compileFixes(source, lang, errors [{ line, text }]) -> the same, for names, members and headers a compiler misses
//   SpeAiMutate.probes(inputs) -> other inputs of the same shape, to see whether two changes that both pass really do the same
//   SpeAiMutate.functions(lines, masked, lang) -> [{ name, params, head, body, end }]
(function (root, factory) { var f = factory(); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeAiMutate = f; } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var CONTROL = /^(if|else|for|foreach|while|switch|catch|do|try|return|sizeof|synchronized|using|lock)$/;
  var WORDS = ('if else elif for foreach while do return def class function var let const int long char double float bool boolean void string String static public private protected final struct new import from include using namespace std in is not and or true false True False None null NULL this self break continue switch case default try catch except finally throw raise throws with as pass lambda yield auto unsigned signed short size_t ' +
    'main Main printf scanf puts putchar getchar cin cout endl print input len range sum min max abs sorted int str float list dict set System out println Console WriteLine ReadLine Write Parse Math length Length size Count push push_back append map filter reduce join split require module exports console log assert args argv').split(' ');
  var HEADERS = {
    c: { 'stdio.h': 'printf scanf puts putchar getchar fgets fprintf sprintf snprintf sscanf', 'string.h': 'strlen strcpy strncpy strcat strcmp strncmp strchr strstr strtok memset memcpy strdup', 'stdlib.h': 'malloc calloc realloc free atoi atol atof abs qsort exit rand srand', 'math.h': 'sqrt pow floor ceil fabs round', 'ctype.h': 'isdigit isalpha isspace isupper islower toupper tolower', 'limits.h': 'INT_MAX INT_MIN LONG_MAX', 'stdbool.h': 'bool true false' },
    cpp: { 'iostream': 'cin cout cerr endl getline', 'string': 'string to_string stoi', 'vector': 'vector', 'algorithm': 'sort reverse find max min count unique max_element min_element lower_bound swap', 'numeric': 'accumulate iota', 'map': 'map', 'set': 'set', 'unordered_map': 'unordered_map', 'unordered_set': 'unordered_set', 'cmath': 'sqrt pow floor ceil fabs round', 'climits': 'INT_MAX INT_MIN', 'cstring': 'strlen strcmp memset', 'cstdlib': 'atoi abs rand' },
    java: { 'java.util.*': 'List ArrayList Map HashMap Set HashSet Scanner Arrays Collections Deque ArrayDeque LinkedList TreeMap TreeSet Queue Stack Random Optional Objects', 'java.io.*': 'BufferedReader InputStreamReader PrintWriter BufferedWriter StringWriter IOException FileReader FileWriter', 'java.util.stream.*': 'Collectors IntStream Stream' },
    cs: { 'System': 'Console Math Convert String DateTime Exception Array', 'System.Collections.Generic': 'List Dictionary HashSet Queue Stack', 'System.Linq': 'Sum Max Min Where Select OrderBy ToList ToArray Average Count', 'System.Text': 'StringBuilder' },
    py: { math: 'math', sys: 'sys', re: 're', random: 'random', collections: 'collections', itertools: 'itertools', 'collections:Counter': 'Counter', 'collections:defaultdict': 'defaultdict', 'collections:deque': 'deque' }
  };
  var BRACES = { c: 1, cpp: 1, java: 1, cs: 1, js: 1 };

  // strings and comments blanked, everything else in its place
  function mask(source, lang) {
    var blank = function (x) { return x.replace(/[^\n]/g, ' '); }, str = function (x) { return x[0] + x.slice(1, -1).replace(/[^\n]/g, 'q') + x[x.length - 1]; };
    var re = /^(py|rb|sh|pl)$/.test(lang) ? /("""[\s\S]*?"""|'''[\s\S]*?''')|(#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/g : /(\/\*[\s\S]*?\*\/)|(\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)/g;
    return source.replace(re, function (m, block, line, s) { return s ? str(s) : blank(m); });
  }
  function indent(l) { return /^[ \t]*/.exec(l)[0]; }
  function functions(lines, m, lang) {
    var out = [], i, k;
    if (lang === 'py') {
      for (i = 0; i < m.length; i++) {
        var d = /^([ \t]*)(?:async )?def (\w+)\s*\((.*)\)[^:]*:?\s*$/.exec(m[i]); if (!d) { continue; }
        for (k = i + 1; k < m.length && (!m[k].trim() || indent(m[k]).length > d[1].length); k++) { /* its body */ }
        while (k > i + 1 && !m[k - 1].trim()) { k--; }
        out.push({ name: d[2], params: params(d[3], lang), head: i, body: i + 1, end: k - 1 });
      }
      return out;
    }
    for (i = 0; i < m.length; i++) {
      var h = /(?:^|[\s*&.])([A-Za-z_$]\w*)\s*\(([^()]*(?:\([^()]*\))?[^()]*)\)\s*(?:const\s*|throws [\w., ]+)?(\{)?\s*$/.exec(m[i]); if (!h || CONTROL.test(h[1]) || /(^|\s)(return|new|else)\s|=|^\s*[.}]/.test(m[i].slice(0, h.index + h[0].indexOf(h[1])))) { continue; }
      var open = h[3] ? i : i + 1 < m.length && /^\s*\{\s*$/.test(m[i + 1]) ? i + 1 : -1; if (open < 0) { continue; }
      var depth = 0, opened = false;
      for (k = open; k < m.length; k++) { depth += (m[k].match(/\{/g) || []).length - (m[k].match(/\}/g) || []).length; opened = opened || m[k].indexOf('{') >= 0; if (opened && depth <= 0) { break; } }
      out.push({ name: h[1], params: params(h[2], lang), head: i, body: open + 1, end: Math.min(k, m.length - 1) });
    }
    return out;
  }
  function params(text, lang) {
    return String(text).split(',').map(function (p) {
      p = p.replace(/=.*$/, '').trim(); if (!p || p === 'void' || p === 'self' || p === 'cls') { return null; }
      if (lang === 'py') { var n = /^\**(\w+)\s*(?::\s*(.+))?$/.exec(p); return n ? { name: n[1], type: n[2] || '' } : null; }
      if (lang === 'js') { return /^[A-Za-z_$]\w*$/.test(p) ? { name: p, type: '' } : null; }
      var t = /^(.*?)([A-Za-z_]\w*)\s*(\[\s*\])?$/.exec(p); return t && t[1].trim() ? { name: t[2], type: t[1].trim() + (t[3] || '') } : null;
    }).filter(Boolean);
  }

  function distance(a, b) {
    var d = [], i, j; for (i = 0; i <= a.length; i++) { d[i] = [i]; } for (j = 0; j <= b.length; j++) { d[0][j] = j; }
    for (i = 1; i <= a.length; i++) { for (j = 1; j <= b.length; j++) { d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) { d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); } } }
    return d[a.length][b.length];
  }
  function tally(m) { var n = new Map(); m.forEach(function (l) { (l.match(/[A-Za-z_$][\w$]*/g) || []).forEach(function (w) { n.set(w, (n.get(w) || 0) + 1); }); }); return n; }

  function state(source, lang) {
    var eol = /\r\n/.test(source) ? '\r\n' : '\n', lines = source.split(/\r?\n/), m = mask(lines.join('\n'), lang).split('\n'), out = [], seen = new Set([lines.join('\n')]);
    var S = { lang: lang, lines: lines, m: m, out: out };
    // the lines from `at`, `count` of them, become `now`
    S.put = function (rank, at, count, now) {
      var l = lines.slice(); Array.prototype.splice.apply(l, [at, count].concat(now)); var key = l.join('\n'); if (seen.has(key)) { return; } seen.add(key);
      var was = lines.slice(at, at + (count || 1)).map(function (x) { return x.trim(); }).join(' '), said = now.map(function (x) { return x.trim(); }).join(' ');
      out.push({ line: at + 1, was: count ? was : '', now: said, text: l.join(eol), rank: rank });
    };
    S.cut = function (rank, i, from, to, by) { S.put(rank, i, 1, [lines[i].slice(0, from) + by + lines[i].slice(to)]); };
    // every place in the code of line i where re is found; `by` is the text for it (or a function of the match)
    S.each = function (rank, i, re, by) { var r = new RegExp(re.source, 'g'), hit; while ((hit = r.exec(m[i]))) { var old = lines[i].slice(hit.index, hit.index + hit[0].length), now = typeof by === 'function' ? by(hit, old) : by; if (now !== null && now !== undefined && now !== old) { S.cut(rank, i, hit.index, hit.index + old.length, now); } if (!hit[0].length) { r.lastIndex++; } } };
    return S;
  }

  function addHeader(S, rank, header) {
    var lang = S.lang, lines = S.lines, last = -1, i;
    var line = lang === 'py' ? header.indexOf(':') > 0 ? 'from ' + header.split(':')[0] + ' import ' + header.split(':')[1] : 'import ' + header : lang === 'java' ? 'import ' + header + ';' : lang === 'cs' ? 'using ' + header + ';' : '#include <' + header + '>';
    var like = lang === 'py' ? /^(import|from)\s/ : lang === 'java' ? /^import\s/ : lang === 'cs' ? /^using\s[\w.]+;/ : /^\s*#\s*include/;
    if (lines.some(function (l) { return l.trim() === line; })) { return; }
    for (i = 0; i < lines.length; i++) { if (like.test(lines[i])) { last = i; } }
    if (last >= 0) { S.put(rank, last + 1, 0, [line]); return; }
    var at = 0; while (at < lines.length && (/^\s*(\/\/|\/\*|\*|#!|package\s|""")/.test(lines[at]))) { at++; }
    S.put(rank, at, 0, lang === 'py' ? [line, '', ''] : [line]);
  }
  function headerOf(lang, name) { var t = HEADERS[lang] || {}; return Object.keys(t).filter(function (h) { return t[h].split(' ').indexOf(name) >= 0; }); }

  // a name written once that is nearly one written elsewhere
  function names(S, rank, only) {
    var n = tally(S.m), known = Array.from(n.keys());
    S.m.forEach(function (l, i) {
      if (only && only.indexOf(i) < 0) { return; }
      var re = /[A-Za-z_$][\w$]*/g, hit;
      while ((hit = re.exec(l))) {
        var w = hit[0]; if (w.length < 3 || n.get(w) > 1 || /^(import|from|using|#)/.test(l.trim()) || /\b(def|function|class)\s+$/.test(l.slice(0, hit.index))) { continue; }
        var near = known.filter(function (k) { return k !== w && k.length >= 2 && (n.get(k) > 1 || WORDS.indexOf(k) >= 0) && distance(w, k) <= (w.length > 3 ? 2 : 1); }).sort(function (a, b) { return distance(w, a) - distance(w, b) || n.get(b) - n.get(a); }).slice(0, 3);
        near.forEach(function (k) { S.cut(rank, i, hit.index, hit.index + w.length, k); });
      }
    });
  }
  function members(S, rank, i) {
    var all = S.lang === 'java' ? ['.length', '.length()', '.size()'] : S.lang === 'cs' ? ['.Length', '.Count'] : S.lang === 'cpp' ? ['.size()', '.length()'] : S.lang === 'js' ? ['.length', '.size'] : [];
    if (!all.length) { return; }
    S.each(rank, i, /\.(length|size|Length|Count)\b(\(\))?/, function () { return null; });
    var re = /\.(length|size|Length|Count)\b(\(\))?/g, hit;
    while ((hit = re.exec(S.m[i]))) { for (var k = 0; k < all.length; k++) { if (all[k] !== hit[0]) { S.cut(rank, i, hit.index, hit.index + hit[0].length, all[k]); } } }
  }
  function compileFixes(source, lang, errors) {
    var S = state(source, lang);
    (errors || []).forEach(function (e) {
      var i = (e.line || 0) - 1, quoted = (e.text.match(/[‘'"`]([A-Za-z_]\w*)[’'"`]/g) || []).map(function (x) { return x.slice(1, -1); });
      var mean = /did you mean [‘'"`]([A-Za-z_]\w*)[’'"`]/.exec(e.text);
      if (i >= 0 && i < S.lines.length) {
        if (mean && quoted[0] && quoted[0] !== mean[1]) { S.each(0, i, new RegExp('\\b' + quoted[0] + '\\b'), mean[1]); }
        names(S, 1, [i]); members(S, 1, i);
        (S.m[i].match(/[A-Za-z_]\w*/g) || []).forEach(function (w) { headerOf(lang, w).forEach(function (h) { addHeader(S, 2, h); }); });
      }
      quoted.forEach(function (w) { headerOf(lang, w).forEach(function (h) { addHeader(S, 0, h); }); });
    });
    return S.out.sort(function (a, b) { return a.rank - b.rank; });
  }

  // an early `if (condition) return value` written the way the file writes such things
  function guard(S, st, pad, unit, cond, give) {
    var lang = S.lang, src = S.lines.join('\n'), semi = lang === 'js' && st.semi === false ? '' : ';';
    if (lang === 'py') { return [pad + 'if ' + cond + ':', pad + unit + 'return' + (give === '' ? '' : ' ' + give)]; }
    var head = 'if' + (st.space === false ? '' : ' ') + '(' + cond + ')', ret = 'return' + (give === '' ? '' : ' ' + give) + semi;
    if (/\bif\s*\([^\n]*\)[ \t]*return\b/.test(src)) { return [pad + head + ' ' + ret]; }
    if (/\bif\s*\([^\n{]*\)[ \t]*\n[ \t]*[^\s{]/.test(src)) { return [pad + head, pad + unit + ret]; }
    return st.brace === 'next' ? [pad + head, pad + '{', pad + unit + ret, pad + '}'] : [pad + head + ' {', pad + unit + ret, pad + '}'];
  }
  function guards(S, fns, st) {
    var lang = S.lang, unit = st.unit || '    ';
    fns.forEach(function (f) {
      if (f.body > f.end || /^(main|Main)$/.test(f.name)) { return; }
      var body = S.m.slice(f.body, f.end + 1).join('\n'), first = f.body; while (first <= f.end && !S.m[first].trim()) { first++; } if (first > f.end) { return; }
      if (lang === 'py') { while (first < f.end && /^\s*("""|''')?\s*$/.test(S.m[first])) { first++; } }
      var pad = indent(S.lines[first]), recursive = new RegExp('\\b' + f.name + '\\s*\\(').test(body), head = S.m[f.head];
      var none = lang === 'py' ? 'None' : lang === 'c' || lang === 'cpp' ? '0' : 'null', give = ['0', '1'];
      if (/\bvoid\b/.test(head.slice(0, head.indexOf(f.name)))) { give = ['']; } else if (/\b(bool|boolean)\b/.test(head.slice(0, head.indexOf(f.name)))) { give = lang === 'py' ? ['True', 'False'] : ['true', 'false']; } else if (/\b[Ss]tring\b/.test(head.slice(0, head.indexOf(f.name)))) { give = ['""', none]; }
      var loose = lang === 'py' || lang === 'js'; if (loose) { give = ['0', '1', lang === 'js' ? "''" : '""', '[]', none]; }
      var put = function (rank, cond, values) { values.forEach(function (v) { S.put(rank, first, 0, guard(S, st, pad, unit, cond, v)); }); };
      f.params.forEach(function (p) {
        var n = p.name, used = function (re) { return new RegExp(re.replace(/@/g, '\\b' + n)).test(body); };
        var list = /\[|\bList\b|vector|\[\]|\*|list|array/i.test(p.type) || used('@\\s*\\[|@\\.(length|size|Count|Length|forEach|map|reduce|split|get|at)\\b|len\\(@\\b|\\bin @\\b');
        if (recursive && !list) {
          [n + ' <= 0', n + ' <= 1', n + ' == 0', n + ' == 1'].forEach(function (c, k) { put(4 + (k > 1 ? 0.5 : 0), lang === 'js' ? c.replace('==', '===') : c, give.concat(give[0] === '' ? [] : [n])); });
          if (!/^(int|long|float|double|unsigned)\b/.test(p.type)) { put(4.2, lang === 'py' ? 'not ' + n : lang === 'js' || lang === 'c' || lang === 'cpp' ? '!' + n : n + ' == null', give); }
        } else if (list || /[Ss]tring|str\b/.test(p.type) || loose) {
          if (lang === 'py') { put(4, 'not ' + n, give); } else if (lang === 'js') { put(4, '!' + n, give); if (list) { put(4.3, '!' + n + ' || !' + n + '.length', give); } }
          else if (lang === 'java') { put(4, n + ' == null', give); put(4.2, n + ' == null || ' + n + (/\[\]/.test(p.type) ? '.length == 0' : '.isEmpty()'), give); }
          else if (lang === 'cs') { put(4, n + ' == null', give); put(4.2, n + ' == null || ' + n + (/[Ss]tring|\[\]/.test(p.type) ? '.Length == 0' : '.Count == 0'), give); }
          else if (lang === 'cpp') { put(4, /\*/.test(p.type) ? '!' + n : n + '.empty()', give); } else if (/\*/.test(p.type)) { put(4, '!' + n, give); }
          if (recursive && (lang === 'c' || lang === 'cpp')) { put(4.2, '!' + n, give); }
        }
        if (recursive && (lang === 'java' || lang === 'cs') && list) { put(4.1, n + ' == null', give); }
      });
    });
  }

  function statements(S, st) {
    var lang = S.lang, lines = S.lines, m = S.m, unit = st.unit || '    ', semi = lang === 'py' || lang === 'js' && st.semi === false ? '' : ';';
    m.forEach(function (l, i) {
      // a while loop whose counter never moves
      var w = /^\s*while\b\s*\(?\s*([A-Za-z_]\w*)\s*(>=|>|<=|<|!=)/.exec(l); if (w) {
        var v = w[1], end = i + 1, pad = indent(lines[i]);
        if (lang === 'py') { while (end < m.length && (!m[end].trim() || indent(m[end]).length > pad.length)) { end++; } while (end > i + 1 && !m[end - 1].trim()) { end--; } }
        else { var depth = 0, opened = false; for (end = i; end < m.length; end++) { depth += (m[end].match(/\{/g) || []).length - (m[end].match(/\}/g) || []).length; opened = opened || m[end].indexOf('{') >= 0; if (opened && depth <= 0) { break; } } if (!opened) { return; } }
        var body = m.slice(i + 1, end).join('\n');
        if (body.trim() && !new RegExp('\\b' + v + '\\b\\s*([-+*/]?=[^=]|\\+\\+|--|//=)|(\\+\\+|--)' + v + '\\b').test(body)) { var inner = indent(lines[i + 1]) || pad + unit;[/>/.test(w[2]) ? '-' : '+', />/.test(w[2]) ? '+' : '-'].forEach(function (op) { S.put(3, end, 0, [inner + v + ' ' + op + '= 1' + semi]); }); }
      }
      // return one level too deep: it leaves the loop at the first turn
      var r = /^(\s*)return\b/.exec(l); if (r && lang === 'py' && r[1]) { for (var k = i - 1; k >= 0; k--) { if (m[k].trim() && indent(m[k]).length < r[1].length) { if (/^\s*(for|while|if|elif|else)\b/.test(m[k])) { S.put(3, i, 1, [indent(lines[k]) + lines[i].trim()]); } break; } } }
      if (r && BRACES[lang] && i + 1 < m.length && /^\s*\}\s*$/.test(m[i + 1])) { S.put(3, i, 2, [lines[i + 1], indent(lines[i + 1]) + lines[i].trim()]); }
    });
    // what is written through a buffer is not there until it is flushed
    var writers = []; m.forEach(function (l) { var d = /([A-Za-z_]\w*)\s*=\s*new\s+(PrintWriter|BufferedWriter|BufferedOutputStream|StreamWriter)\b/.exec(l); if (d) { writers.push({ name: d[1], flush: lang === 'cs' ? '.Flush()' : '.flush()' }); } });
    writers.forEach(function (x) { m.forEach(function (l, i) { if (l.trim() && !/^\s*[{}]/.test(l) && i && /[;{]\s*$/.test(m[i - 1]) && !new RegExp('=\\s*new\\b').test(l)) { S.put(3, i, 0, [indent(lines[i]) + x.name + x.flush + ';']); } }); });
    if (lang === 'py') {
      // a list or dict as a default value is shared by all calls
      functions(lines, m, lang).forEach(function (f) { var d = /\b(\w+)\s*=\s*(\[\]|\{\}|set\(\))/.exec(m[f.head]); if (!d || f.body > f.end) { return; } var pad = indent(lines[f.body]); var head = lines[f.head].slice(0, d.index) + d[1] + '=None' + lines[f.head].slice(d.index + d[0].length); S.put(3, f.head, 1, [head, pad + 'if ' + d[1] + ' is None:', pad + unit + d[1] + ' = ' + d[2]]); });
    }
  }

  // the arrays a program walks: what a wrong starting value should often have been
  function walked(m) { var out = new Set(); m.forEach(function (l) { (l.match(/\b(for\s+\w+\s+in|for\s*\([^:;]*:|\bof)\s+([A-Za-z_]\w*)\b/g) || []).forEach(function (x) { out.add(x.split(/[\s:]+/).pop()); }); var re = /\b([A-Za-z_]\w*)\s*\[\s*[a-z]\w{0,2}\b/g, hit; while ((hit = re.exec(l))) { out.add(hit[1]); } }); return Array.from(out).slice(0, 3); }

  function expressions(S, i) {
    var lang = S.lang, m = S.m, l = m[i], py = lang === 'py', s = function (rank, re, by) { S.each(rank, i, re, by); };
    var cmp = /([^<>=!\-+*\/&|]|^)/; void cmp;
    // comparisons (not the angle brackets of types, arrows or shifts)
    var tidy = l.replace(/<<=?|>>>?=?|->|=>/g, function (x) { return '~'.repeat(x.length); }).replace(/\b[A-Z]\w*<[\w<>\[\], ?]*>|\b(vector|map|set|pair|unordered_map|unordered_set|static_cast|template)\s*<[^;(){}]*>|#include.*$/g, function (x) { return '~'.repeat(x.length); });
    var re = /<=|>=|===|!==|==|!=|<|>/g, hit, turn = { '<=': ['<', '>='], '>=': ['>', '<='], '<': ['<=', '>', '!='], '>': ['>=', '<', '!='], '==': ['!='], '!=': ['==', '<'], '===': ['!=='], '!==': ['==='] };
    while ((hit = re.exec(tidy))) { var at = hit.index, n = hit[0].length; turn[hit[0]].forEach(function (op, k) { S.cut(1 + k * 0.4, i, at, at + n, op); }); }
    if (py) { s(1.5, /range\(1, /, 'range(0, '); s(1.5, /range\(0, /, 'range(1, '); s(1.2, /range\((len\(\w+\)|\w+)\)/, function (h) { return 'range(' + h[1] + ' - 1)'; }); s(1.2, /range\((len\(\w+\)|\w+)\)/, function (h) { return 'range(' + h[1] + ' + 1)'; }); s(1.3, /range\((\w+)\)/, function (h) { return 'range(1, ' + h[1] + ')'; }); s(1.2, /range\((\w+), (\w+)\)/, function (h) { return 'range(' + h[1] + ', ' + h[2] + ' + 1)'; }); s(1.6, /range\((\w+), (\w+)\)/, function (h) { return 'range(' + h[1] + ' + 1, ' + h[2] + ')'; });
      s(2, /\[::1\]/, '[::-1]'); s(2, /\band\b/, 'or'); s(2, /\bor\b/, 'and'); s(2.5, /\bnot /, ''); s(6, /\bTrue\b/, 'False'); s(6, /\bFalse\b/, 'True'); s(2, / \/ /, ' // '); s(2, / \/\/ /, ' / '); }
    else { s(2, /&&/, '||'); s(2, /\|\|/, '&&'); s(6, /\btrue\b/, 'false'); s(6, /\bfalse\b/, 'true'); var loop = /\bfor\s*\([^;]*;([^;]*);/.exec(l); if (!loop || />/.test(loop[1])) { s(2, /\+\+/, '--'); } if (!loop || /</.test(loop[1])) { s(2, /--/, '++'); } s(2.5, /!(?=[A-Za-z_(])/, ''); }
    // one more or one less
    s(1.4, / - 1\b/, ''); s(1.4, / \+ 1\b/, ''); s(1.6, /\+ 2\b/, '+ 1'); s(1.6, /- 2\b/, '- 1');
    s(1.3, /(\.(?:length|size)\(\)|\.(?:length|Length|Count)\b(?!\()|\blen\(\w+\))(?!\s*-)/, function (h, old) { return old + ' - 1'; });
    s(1.7, /\[\s*([A-Za-z_]\w*)\s*\]/, function (h) { return '[' + h[1] + ' - 1]'; }); s(1.8, /\[\s*([A-Za-z_]\w*)\s*\]/, function (h) { return '[' + h[1] + ' + 1]'; });
    if (/\b(for|while)\b/.test(l)) { s(1.5, /(<=?|>=?)\s*([A-Za-z_][\w.]*(?:\(\))?)(?=\s*[;):{])/, function (h) { return h[1] + ' ' + h[2] + ' - 1'; }); s(1.6, /(<=?)\s*([A-Za-z_][\w.]*(?:\(\))?)(?=\s*[;):{])/, function (h) { return h[1] + ' ' + h[2] + ' + 1'; }); }
    s(1.5, /(\blo\w*|\bleft|\bstart|\bl)\s*=\s*(m\w*)\b(?!\s*[-+])/, function (h, old) { return old + ' + 1'; }); s(1.5, /(\bhi\w*|\bright|\bend|\br)\s*=\s*(m\w*)\b(?!\s*[-+])/, function (h, old) { return old + ' - 1'; });
    // the wrong operator
    s(2.2, / \+ /, ' - '); s(2.2, / - /, ' + '); s(2.2, / \* /, ' + '); s(2.4, / \+ /, ' * '); s(2.4, / % /, ' / '); s(2.4, / \/ /, ' % '); s(2.5, / \/ /, ' * '); s(2.5, / \* /, ' / ');
    s(2, /\+=/, '-='); s(2, /-=/, '+='); s(2.2, /\*=/, '+='); s(2.4, /(?<![-+*\/])\+=/, '*=');
    s(2.6, /\b([A-Za-z_]\w*) (-|\/|%) ([A-Za-z_]\w*)\b/, function (h) { return h[3] + ' ' + h[2] + ' ' + h[1]; });
    s(2.2, /\bmin\b/, 'max'); s(2.2, /\bmax\b/, 'min'); s(2.2, /\bMin\b/, 'Max'); s(2.2, /\bMax\b/, 'Min');
    // division that throws the fraction away, and a divisor that may be nothing
    var div = /([A-Za-z_][\w.]*(?:\(\))?) \/ ([A-Za-z_][\w.]*(?:\(\))?|len\(\w+\))/.exec(l);
    if (div) {
      var a = div[1], b = div[2], from = div.index, to = div.index + div[0].length, whole = a + ' / ' + b;
      if (lang === 'c' || lang === 'cpp' || lang === 'java' || lang === 'cs') { S.cut(2, i, from, to, '(double)' + whole); }
      var safe = py ? '(' + whole + ' if ' + b + ' else 0)' : lang === 'java' || lang === 'cs' ? '(' + b + ' == 0 ? 0 : ' + whole + ')' : '(' + b + ' ? ' + whole + ' : 0)';
      S.cut(3.5, i, from, to, safe);
    }
    if (lang === 'c' || lang === 'cpp' || lang === 'java' || lang === 'cs') {
      s(2, /\bint(?= [A-Za-z_]\w* *(=[^;]*\/|;))/, 'double'); s(5.5, /\bint\b(?=\s+[A-Za-z_])/, lang === 'c' || lang === 'cpp' ? 'long long' : 'long');
      s(3, /^(\s*(?:unsigned )?(?:int|long long|long|double|float|size_t) )([A-Za-z_]\w*)(?=\s*;)/, function (h, old) { return old + ' = 0'; }); s(3.2, /^(\s*(?:unsigned )?(?:int|long long|long|double|float) )([A-Za-z_]\w*)(?=\s*;)/, function (h, old) { return old + ' = 1'; });
    }
    if (lang === 'java') { var eq = /([A-Za-z_][\w.]*(?:\([^()]*\))?)\s*(==|!=)\s*("q*")/.exec(l); if (eq) { var raw = S.lines[i].slice(eq.index, eq.index + eq[0].length), lit = raw.slice(raw.indexOf('"')); S.cut(1, i, eq.index, eq.index + eq[0].length, (eq[2] === '!=' ? '!' : '') + eq[1] + '.equals(' + lit + ')'); } }
    if (lang === 'js') { s(2, /\.sort\(\)/, '.sort((a, b) => a - b)'); s(2.1, /\.sort\(\)/, '.sort((a, b) => b - a)'); s(3, /, (''|"")(?=\))/, ', 0'); }
    // the wrong starting value
    var init = /(^|[^=!<>+\-*\/])=\s*(-?\d+)\s*(;|$|,)/.exec(l);
    if (init) {
      var numAt = l.indexOf(init[2], init.index + init[1].length), numEnd = numAt + init[2].length;
      walked(m).forEach(function (arr, k) { S.cut(3 + k * 0.1, i, numAt, numEnd, arr + '[0]'); });
      S.cut(3.3, i, numAt, numEnd, lang === 'py' ? "float('inf')" : lang === 'js' ? 'Infinity' : lang === 'java' ? 'Integer.MAX_VALUE' : lang === 'cs' ? 'int.MaxValue' : lang === 'cpp' ? 'INT_MAX' : '2147483647');
      S.cut(3.3, i, numAt, numEnd, lang === 'py' ? "float('-inf')" : lang === 'js' ? '-Infinity' : lang === 'java' ? 'Integer.MIN_VALUE' : lang === 'cs' ? 'int.MinValue' : lang === 'cpp' ? 'INT_MIN' : '(-2147483647 - 1)');
    }
    s(6, /\b0\b/, '1'); s(6, /\b1\b/, '0'); s(6.2, /\b1\b/, '2'); s(6.3, /\b10\b/, '100'); s(6.3, /\b100\b/, '10');
    // one size too small for the closing zero
    if (lang === 'c') { s(3, /\bmalloc\((strlen\([^()]*\)(?: \+ strlen\([^()]*\))*)\)/, function (h) { return 'malloc(' + h[1] + ' + 1)'; }); }
  }

  function candidates(source, lang, opt) {
    var o = opt || {}, S = state(source, lang), st = o.style || {}, m = S.m, fns = functions(S.lines, m, lang), fixed = new Set(), i;
    var helper = /^(test|check|expect|assert|verify)/i, own = fns.filter(function (f) { return !/^(main|Main)$/.test(f.name) && !helper.test(f.name); });
    var hold = function (a, b) { for (var k = a; k <= b; k++) { fixed.add(k); } };
    // what judges the program is not for changing: a change there passes and means nothing
    fns.forEach(function (f) { if (helper.test(f.name) || o.keepTop && own.length && /^(main|Main)$/.test(f.name)) { hold(f.head, f.end); } });
    if (o.keepTop && own.length) { for (i = 0; i < m.length; i++) { if (!own.some(function (f) { return i >= f.head && i <= f.end; })) { fixed.add(i); } } }
    for (i = 0; i < m.length; i++) {
      if (/\bassert/i.test(m[i])) { fixed.add(i); }
      if (/^if __name__/.test(m[i])) { var k = i + 1; while (k < m.length && (!m[k].trim() || indent(m[k]).length)) { k++; } if (o.keepTop) { hold(i, k - 1); } }
      if (o.keepExits && /\bexit\b|\bexit\s*\(|\bthrow\b|\braise\b|\babort\b/.test(m[i])) { fixed.add(i); for (var j = i - 1; j >= Math.max(0, i - 2); j--) { if (/\bif\b/.test(m[j])) { fixed.add(j); } } }
      if (o.keepExits && !own.length && /\breturn\b/.test(m[i])) { fixed.add(i); if (i && /\bif\b/.test(m[i - 1])) { fixed.add(i - 1); } }
    }
    for (i = 0; i < m.length; i++) { if (!fixed.has(i) && m[i].trim() && !/^\s*(#\s*include|import\b|from\b|using\b|package\b)/.test(m[i])) { expressions(S, i); } }
    names(S, 0.5, m.map(function (l, n) { return n; }).filter(function (n) { return !fixed.has(n); }));
    m.forEach(function (l, n) { if (!fixed.has(n)) { members(S, 2.8, n); } });
    statements(S, st);
    guards(S, fns, st);
    // an empty line of input
    m.forEach(function (l, n) { var r = /^(\s*)(?:var|String|string)\s+(\w+)\s*=\s*(?:Console\.ReadLine\(\)|[\w.]+\.(?:readLine|nextLine)\(\))\s*;/.exec(l); if (r) { var c = lang === 'cs' ? 'string.IsNullOrEmpty(' + r[2] + ')' : r[2] + ' == null || ' + r[2] + '.isEmpty()'; S.put(4.5, n + 1, 0, guard(S, st, indent(S.lines[n]), st.unit || '    ', c, '')); } });
    Object.keys(HEADERS[lang] || {}).forEach(function (h) { HEADERS[lang][h].split(' ').forEach(function (w) { if (m.some(function (l) { return new RegExp(lang === 'py' ? (h.indexOf(':') > 0 ? '(^|[^.\\w])' + w + '\\(' : '\\b' + w + '\\.') : '(^|[^.\\w])' + w + '\\b').test(l); }) && lang === 'py') { addHeader(S, 0.2, h); } }); });
    return S.out.map(function (c, n) { c.n = n; return c; }).sort(function (a, b) { return a.rank - b.rank || a.n - b.n; });
  }

  function probes(inputs) {
    var out = [], seen = new Set(inputs);
    var add = function (t) { if (!seen.has(t) && t.length < 4000) { seen.add(t); out.push(t); } };
    var nums = function (t, f) { return t.replace(/-?\d+/g, function (x) { return String(f(+x)); }); };
    var tokens = function (t, f) { return t.split('\n').map(function (l) { var w = l.split(' '); return w.length > 1 ? f(w).join(' ') : l; }).join('\n'); };
    var makers = [function (t) { return nums(t, function (n) { return n + 1; }); }, function (t) { return tokens(t, function (w) { return w.slice().reverse(); }); }, function (t) { return nums(t, function (n) { return -n; }); }, function (t) { return tokens(t, function (w) { return w.concat(w[w.length - 1]); }); },
      function (t) { return nums(t, function (n) { return n * 7 + 3; }); }, function (t) { return tokens(t, function (w) { return w.slice(0, -1); }); }, function (t) { return tokens(t, function (w) { return w.concat(w); }); }, function (t) { return nums(t, function () { return 0; }); }, function (t) { return t.replace(/[a-z]+/g, function (w) { return w.split('').reverse().join('') + w; }); }, function () { return '\n'; }, function (t) { return nums(t, function (n) { return n + 13; }); }];
    makers.forEach(function (f) { inputs.slice(0, 3).forEach(function (t) { add(f(t)); }); });
    return out.slice(0, 16);
  }

  return { candidates: candidates, compileFixes: compileFixes, probes: probes, functions: functions, mask: mask };
});
