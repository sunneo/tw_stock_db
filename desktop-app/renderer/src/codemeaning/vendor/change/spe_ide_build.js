// What a project needs to be built and run, and what the messages of compilers mean. No screen, no network (works in Node too).
//   SpeBuild.plans(files, read, front) -> [{ id, name, note, build, run, after, debug: { build, run, after } what differs for the debugger }]     files: paths; read(path) -> text; front: the file one looks at
//   SpeBuild.problems(text, { cwd, root, has(path) }) -> [{ kind: error|warning|note, path, line, col, text }]
//   SpeBuild.spots(line, o) -> [{ from, to, path, line, col }]      places in a line of the terminal that can be opened
(function (root, make) { if (typeof module === 'object' && module.exports) { module.exports = make(); } else { root.SpeBuild = make(); } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var OUT = /(^|\/)(build|out|bin|obj|dist|target|CMakeFiles|cmake-build-[^/]+|Debug|Release|__pycache__|node_modules|\.git)\//, MADE = /\.(o|obj|a|so|d|wasm|class|pyc|gch|pch)$|(^|\/)(\.ninja_(log|deps)|CMakeCache\.txt|cmake_install\.cmake|[^/]*\.tab\.(c|h)|lex\.yy\.c|[^/]+\.dtbo?|CTestTestfile\.cmake|a\.out)$/;
  function made(p) { return OUT.test(p) || MADE.test(p); }
  function q(t) { return /^[\w@%+=:,.\/-]+$/.test(t) ? t : "'" + String(t).replace(/'/g, "'\\''") + "'"; }
  function dir(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); } function base(p) { return p.slice(p.lastIndexOf('/') + 1); }
  function plain(t) { return t.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"/g, ' '); }
  function hasMain(t) { return /(^|[\s;}])(int|void|auto)\s+main\s*\(/.test(plain(t)); }

  // the Java release that pom.xml or build.gradle asks for
  function release(files, read) { var v = null; ['pom.xml', 'build.gradle', 'build.gradle.kts'].some(function (f) { var t = files.indexOf(f) >= 0 && read(f), m = t && (f === 'pom.xml' ? /<(?:maven\.compiler\.(?:release|source|target)|java\.version|release|source)>\s*(?:1\.)?(\d+)\s*</ : /(?:sourceCompatibility|targetCompatibility|release(?:\.set)?|JavaLanguageVersion\.of|jvmToolchain)\s*[=(]?\s*(?:JavaVersion\.VERSION_)?['"]?(?:1[._])?(\d+)/).exec(t); v = m && m[1]; return v; }); return v; }

  function plans(files, read, front) {
    var l = [], src = files.filter(function (p) { return !made(p); }), into = function (d, c) { return d ? 'cd ' + q(d) + ' && ' + c : c; };
    function near(re) { return src.filter(function (p) { return re.test(base(p)); }).sort(function (a, b) { return a.split('/').length - b.split('/').length || (a < b ? -1 : 1); }); }
    var seen = {}; near(/^CMakeLists\.txt$/).forEach(function (p) { var d = dir(p); for (var up = d; up; up = dir(up)) { if (seen[dir(up)]) { return; } } if (seen['']) { return; } seen[d] = true; l.push({ id: 'cmake:' + d, name: 'CMake' + (d ? '（' + d + '）' : ''), build: into(d, 'cmake -S . -B build && cmake --build build'), run: null, after: { targets: (d ? d + '/' : '') + 'build/CMakeFiles/targets.json', build: (d ? d + '/' : '') + 'build' }, debug: { build: into(d, 'cmake -S . -B build/debug -DCMAKE_BUILD_TYPE=Debug && cmake --build build/debug'), after: { targets: (d ? d + '/' : '') + 'build/debug/CMakeFiles/targets.json', build: (d ? d + '/' : '') + 'build/debug' } } }); });
    var mk = {}; near(/^(GNUmakefile|[Mm]akefile)$/).forEach(function (p) { var d = dir(p); if (mk[d] || Object.keys(mk).some(function (x) { return !x || (d + '/').indexOf(x + '/') === 0; })) { return; } mk[d] = true; var t = read(p) || '', run = /^run\s*:(?!=)/m.test(t); l.push({ id: 'make:' + d, name: 'make' + (d ? '（' + d + '）' : ''), build: into(d, 'make'), run: run ? into(d, 'make run') : null, after: run ? null : { newest: d } }); });
    near(/^build\.ninja$/).slice(0, 1).forEach(function (p) { var d = dir(p); l.push({ id: 'ninja:' + d, name: 'ninja' + (d ? '（' + d + '）' : ''), build: into(d, 'ninja'), run: null, after: { newest: d } }); });
    var c = src.filter(function (p) { return /\.(c|cc|cpp|cxx)$/i.test(p); }); if (c.length && c.length <= 200) {
      // main() may also stand in a file of the project that the source includes
      var entry = function (p, seen) { if (seen[p]) { return false; } seen[p] = true; var t = read(p) || '', m, re = /^[ \t]*#[ \t]*include[ \t]*"([^"]+)"/gm; if (hasMain(t)) { return true; } while ((m = re.exec(t))) { var at = m[1], h = [(dir(p) ? dir(p) + '/' : '') + at, at].map(function (x) { var l = []; x.split('/').forEach(function (y) { if (y === '..') { l.pop(); } else if (y !== '.') { l.push(y); } }); return l.join('/'); }).filter(function (x) { return src.indexOf(x) >= 0; })[0]; if (h && entry(h, seen)) { return true; } } return false; };
      var mains = c.filter(function (p) { return entry(p, {}); }), rest = c.filter(function (p) { return mains.indexOf(p) < 0; }), inc = {}; src.forEach(function (p) { if (/\.(h|hh|hpp|hxx|inl)$/i.test(p)) { inc[dir(p) || '.'] = true; } });
      mains.forEach(function (p) { var all = mains.length > 1 ? [p].concat(rest) : c, cc = all.every(function (x) { return /\.c$/.test(x); }) ? 'clang' : 'clang++', name = base(p).replace(/\.[^.]+$/, ''), line = function (d, how) { return 'mkdir -p ' + d + ' && ' + cc + how + ' -Wall' + Object.keys(inc).sort().map(function (x) { return ' -I' + q(x); }).join('') + ' -o ' + q(d + '/' + name) + ' ' + all.map(q).join(' '); }; l.push({ id: 'cc:' + p, name: base(p), note: cc, front: p, build: line('build', ' -O2'), run: q('./build/' + name), debug: { build: line('build/debug', ' -g -O0 -fstandalone-debug'), run: q('./build/debug/' + name) } }); });
    }
    var py = src.filter(function (p) { return /\.py$/i.test(p) && !/(^|\/)(__init__|setup|conftest)\.py$/.test(p); }), begin = py.filter(function (p) { return /(^|\/)(__main__|main|app|run)\.py$/.test(p) || /__name__\s*==\s*['"]__main__['"]/.test(read(p) || ''); }); if (front && /\.py$/i.test(front) && begin.indexOf(front) < 0) { begin.push(front); } if (!begin.length && py.length === 1) { begin = py; }
    begin.forEach(function (p) { var pack = /(^|\/)__main__\.py$/.test(p) && dir(p); l.push({ id: 'py:' + p, name: pack || p, note: 'Python', front: p, build: null, run: pack && !/[^\w/]/.test(pack) ? 'python -m ' + pack.replace(/\//g, '.') : 'python ' + q(p) }); });
    // C#: a project file, else the files of a folder that has a Main or top-level statements
    var proj = near(/\.csproj$/i);
    proj.forEach(function (p) { l.push({ id: 'cs:' + p, name: base(p).replace(/\.csproj$/i, ''), note: 'C#', front: front && /\.cs$/i.test(front) && front.indexOf(dir(p) ? dir(p) + '/' : '') === 0 ? front : p, build: 'dotnet build ' + q(p), run: 'dotnet run --project ' + q(p) }); });
    if (!proj.length) {
      var cs = src.filter(function (p) { return /\.cs$/i.test(p); });
      cs.filter(function (p) { var t = read(p) || ''; return /static\s+(async\s+)?[\w<>]+\s+Main\s*\(/.test(t) || p === front && !/\b(namespace|class|struct|record|interface)\s+\w+/.test(t); }).forEach(function (p) {
        var all = cs.filter(function (x) { return dir(x) === dir(p); }), exe = 'build/' + base(p).replace(/\.cs$/i, '') + '.exe';
        l.push({ id: 'cs:' + p, name: base(p), note: 'C#', front: p, build: 'mkdir -p build && csc -out:' + q(exe) + ' ' + all.map(q).join(' '), run: 'mono ' + q(exe) });
      });
    }
    if (front && /\.sh$/i.test(front)) { l.push({ id: 'sh:' + front, name: front, note: 'sh', front: front, build: null, run: 'sh ' + q(front) }); }
    var jv = src.filter(function (p) { return /\.java$/.test(p) && !/(^|\/)src\/test\//.test(p); }); if (jv.length) {
      var jt = {}; jv.forEach(function (p) { jt[p] = plain(read(p) || ''); }); var jm = jv.filter(function (p) { return /\bstatic\s+(?:final\s+)?void\s+main\s*\(\s*(?:final\s+)?String\b/.test(jt[p]); }), libs = src.filter(function (p) { return /\.jar$/i.test(p); }), cp = ['build/classes'].concat(libs).join(':'), mi = jv.filter(function (p) { return base(p) === 'module-info.java'; }), mod = mi.length === 1 ? (/\bmodule\s+([\w.]+)\s*\{/.exec(jt[mi[0]]) || [])[1] : null, rel = release(src, read);
      var res = src.some(function (p) { return p.indexOf('src/main/resources/') === 0; }) ? ' && cp -r src/main/resources/. build/classes/' : '', make = 'mkdir -p build/classes && javac -g -encoding UTF-8' + (rel ? ' --release ' + rel : '') + ' -d build/classes' + (libs.length ? mod ? ' -p ' : ' -cp ' + q(libs.join(':')) : '') + ' ' + (jv.length > 150 ? "$(find . -name '*.java' -not -path './build/*' -not -path './src/test/*')" : jv.map(q).join(' ')) + res;
      jm.forEach(function (p) { var pk = /(?:^|;|\s)package\s+([\w.]+)\s*;/.exec(jt[p]), n = (pk ? pk[1] + '.' : '') + base(p).replace(/\.java$/, ''); l.push({ id: 'java:' + p, name: n, note: 'Java', front: p, build: make, run: mod ? 'java -p ' + q(cp) + ' -m ' + q(mod + '/' + n) : 'java -cp ' + q(cp) + ' ' + q(n) }); });
      if (jm.length) { var one = l.filter(function (x) { return x.front === jm[0] && /^java:/.test(x.id); })[0]; l.push({ id: 'jar', name: 'jar', note: 'Java', build: make + ' && jar cfe build/app.jar ' + q(one.name) + ' -C build/classes .', run: 'java -jar build/app.jar' }); } else { l.push({ id: 'java', name: 'Java', note: 'Java', build: make, run: null }); }
    }
    return l;
  }
  // the plan to take when nobody chose: the file one looks at when it is a program of its own, else the first
  function choose(l, front, id) { var by = function (f) { return l.filter(f)[0]; }; return by(function (p) { return p.id === id; }) || by(function (p) { return front && p.front === front && /^(py|sh|java|cs):/.test(p.id); }) || by(function (p) { return !p.front && p.id !== 'jar'; }) || by(function (p) { return p.front === front; }) || l[0] || null; }

  function norm(p) { var l = []; p.split('/').forEach(function (x) { if (x === '..') { l.pop(); } else if (x && x !== '.') { l.push(x); } }); return '/' + l.join('/'); }
  function find(p, o) { // the file of the project that a message means
    p = p.replace(/\\/g, '/').replace(/^file:\/\//, ''); var top = o.root.replace(/\/$/, '') + '/', tries = p[0] === '/' ? [p] : [(o.cwd || o.root) + '/' + p, o.root + '/' + p].concat((o.dirs || []).map(function (d) { return d + '/' + p; }));
    for (var i = 0; i < tries.length; i++) { var a = norm(tries[i]); if (a.indexOf(top) === 0 && o.has(a.slice(top.length))) { return a.slice(top.length); } } return null;
  }
  var AT = /:(\d+)(?:[:.](\d+)(?:-[\d.]+)?)?(?=[:\s,)]|$)/g; // the path stands before it: read backwards, so that long lines stay cheap
  function spots(t, o) {
    t = t.slice(0, 3000); var l = [], m; AT.lastIndex = 0; while ((m = AT.exec(t))) { var a = m.index; while (a > 0 && m.index - a < 400 && !/[\s:"'(),<>|]/.test(t[a - 1])) { a--; } var p = a < m.index ? find(t.slice(a, m.index), o) : null; if (p) { l.push({ from: a, to: m.index + m[0].length, path: p, line: +m[1], col: +m[2] || 0 }); } }
    m = /File "([^"]+)", line (\d+)/.exec(t); if (m) { var f = find(m[1], o); if (f) { l.push({ from: m.index, to: m.index + m[0].length, path: f, line: +m[2], col: 0 }); } }
    m = /\bat (?:[\w.]+\/)?([\w$.]+)\.[\w$<>]+\((\w+\.java):(\d+)\)/.exec(t); if (m && !l.length) { var jd = m[1].split('.').slice(0, -1).join('/'), jf = null; ['', 'src/main/java/', 'src/', 'src/test/java/'].some(function (d) { return (jf = find(o.root + '/' + d + (jd ? jd + '/' : '') + m[2], o)); }); if (jf) { var ja = m.index + m[0].lastIndexOf('(') + 1; l.push({ from: ja, to: m.index + m[0].length - 1, path: jf, line: +m[3], col: 0 }); } }
    m = / at ([^\s:]*(?:CMakeLists\.txt|\.cmake)):(\d+)/.exec(t); if (m && !l.length) { var g = find(m[1], o); if (g) { l.push({ from: m.index + 4, to: m.index + m[0].length, path: g, line: +m[2], col: 0 }); } } return l;
  }
  function problems(text, o) {
    var lines = text.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/), out = [], have = {}, dirs = o.dirs = [];
    function add(kind, p, line, col, t) { var k = [kind, p, line, col, t].join('|'); if (!have[k] && out.length < 500) { have[k] = true; out.push({ kind: kind, path: p, line: +line || 0, col: +col || 0, text: t.trim() }); } }
    function next(i) { for (var k = i + 1; k < lines.length; k++) { if (lines[k].trim()) { return lines[k].trim(); } } return ''; }
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].slice(0, 3000), m; if ((m = /Entering directory ['‘`](.+?)['’]$/.exec(t))) { dirs.unshift(m[1]); continue; } if (/Leaving directory/.test(t)) { if (dirs.length) { dirs.push(dirs.shift()); } continue; } // kept as a last guess: the two outputs of a program can arrive out of order
      if ((m = /^\s*(.+?):(\d+)(?:[:.](\d+)(?:-[\d.]+)?)?:\s*(fatal error|error|warning|note)\s*(?:\([^)]*\))?:\s*(.*)$/i.exec(t))) { var g = m[4].toLowerCase(); add(g === 'warning' ? 'warning' : g === 'note' ? 'note' : 'error', find(m[1], o) || m[1], m[2], m[3], m[5]); }
      else if ((m = /^\s*(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+(CS\d+:.*)$/.exec(t))) { add(m[4], find(m[1], o) || m[1], m[2], m[3], m[5]); } // csc
      else if ((m = /^Error: (.+?):(\d+)[.:](\d+)(?:-[\d.]+)? (.*)$/.exec(t))) { add('error', find(m[1], o) || m[1], m[2], m[3], m[4]); } // dtc
      else if ((m = /^CMake (Error|Warning)(?: \([^)]*\))? (?:at|in) (.+?):(\d+)(?: \(([^)]*)\))?:?/.exec(t))) { add(m[1].toLowerCase(), find(m[2], o) || m[2], m[3], 0, (m[4] ? m[4] + ': ' : '') + next(i)); }
      else if ((m = /^(\S*[Mm]akefile\S*|\S+\.mk):(\d+): \*\*\* (.*)$/.exec(t))) { add('error', find(m[1], o) || m[1], m[2], 0, m[3]); }
      else if ((m = /^g?make(?:\[\d+\])?: \*\*\* (No rule .*|No targets.*)$/.exec(t))) { add('error', null, 0, 0, m[1]); }
      else if ((m = /^ninja: error: (?:(.+?):(\d+): )?(.*)$/.exec(t))) { add('error', m[1] ? find(m[1], o) || m[1] : null, m[2], 0, m[3]); }
      else if ((m = /^(?:wasm-ld|ld\.lld|ld): (error|warning): (.*)$/.exec(t))) { add(m[1], null, 0, 0, m[2]); } else if ((m = /^clang(?:\+\+)?: (error|warning): (.*)$/.exec(t))) { if (!/linker command failed/.test(m[2])) { add(m[1], null, 0, 0, m[2]); } }
      else if (/^Traceback \(most recent call last\):|^\s+File ".*", line \d+$/.test(t)) { // Python: the deepest place that is in the project
        var at = null, first = null; for (; i < lines.length; i++) { t = lines[i]; if ((m = /^\s*File "([^"]+)", line (\d+)/.exec(t))) { var f = find(m[1], o); if (f) { at = [f, m[2]]; } first = first || [m[1], m[2]]; } else if ((m = /^([A-Za-z_][\w.]*)(?:: (.*))?$/.exec(t)) && !/^Traceback/.test(t)) { if (!at && first && /[\\/]lib[\\/]python/.test(first[0]) && /During handling of|direct cause of/.test(next(i))) { break; } at = at || [null, 0]; add('error', at[0], at[1], 0, m[1] + (m[2] ? ': ' + m[2] : '')); break; } }
      }
    }
    return out;
  }
  // what turns the lines a into the lines b, from the bottom to the top: [{ at, n, l }] = n lines from `at` become l
  function hunks(a, b) {
    var s = 0, x = a.length, y = b.length; while (s < x && s < y && a[s] === b[s]) { s++; } while (x > s && y > s && a[x - 1] === b[y - 1]) { x--; y--; } if (s === x && s === y) { return []; } var n = x - s, m = y - s; if (!n || !m || n * m > 4e6) { return [{ at: s, n: n, l: b.slice(s, y) }]; }
    var w = m + 1, t = new Uint32Array((n + 1) * w), i, j; for (i = n - 1; i >= 0; i--) { for (j = m - 1; j >= 0; j--) { t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]); } }
    var out = [], now = null; i = j = 0; while (i < n || j < m) { if (i < n && j < m && a[s + i] === b[s + j]) { i++; j++; now = null; continue; } if (!now) { now = { at: s + i, n: 0, l: [] }; out.unshift(now); } if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) { now.l.push(b[s + j++]); } else { now.n++; i++; } } return out;
  }
  return { hunks: hunks, plans: plans, choose: choose, problems: problems, spots: spots, made: made, quote: q, norm: norm };
});
