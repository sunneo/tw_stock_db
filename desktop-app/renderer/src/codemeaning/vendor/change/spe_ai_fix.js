// What the assistant of a project can change without an online model, through the same merge request (spe_ai_change.js):
//  - compiler errors: a misspelt name or member, a missing header or import (spe_ai_mutate.js), a missing ; ) : or bracket (spe_syntax_fix.js); the project's own compiler judges each one
//  - a program that computes the wrong thing, with the person's command or examples as the judge: the usual mistakes are tried one at a time (spe_ai_mutate.js), then a code template
//  - "write a program that ..." with examples as ```in / ```out blocks: the code templates of redmine_ai_chat (code_write, no model) write it in Python and try it
//    on the examples; it is converted to the wanted language (spe_convert.js) and written the way the project's files are written (spe_style.js)
//   SpeAiFix({ change, build(stage, command), read, files, front(), write: code_write({ task, tests }) | null, convert() -> Promise<SpeConvert> | null, parse(lang) | null, budget: milliseconds for trying, stop(): end what build is running, patience: milliseconds for one run })
//     .run(question, on) -> Promise<answer text | null>   (null: this is nothing it can do)
(function (root, factory) { var f = factory(root); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeAiFix = f; } })(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var LANG = { c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', py: 'python', js: 'nodejs', mjs: 'nodejs', java: 'java', cs: 'csharp', rb: 'ruby', pl: 'perl', sh: 'bash', ts: 'typescript', rs: 'rust', go: 'go', m: 'matlab' }, TO = { ts: 'ts', sh: 'sh', rs: 'rust', go: 'go', m: 'matlab', c: 'c', cpp: 'cpp', py: 'py', js: 'nodejs', java: 'java', cs: 'cs', rb: 'rb', pl: 'pl' };
  var STYLED = ['c', 'cpp', 'py', 'nodejs', 'java', 'cs', 'rb'];
  var WORDS = [[/c\+\+|\bcpp\b/i, 'cpp'], [/c#|csharp/i, 'cs'], [/typescript/i, 'ts'], [/\brust\b/i, 'rs'], [/golang|\bgo\s*語言|(\bin|用)\s*Go\b/, 'go'], [/matlab/i, 'm'], [/\b(shell|bash)\b/i, 'sh'], [/java(?!script)/i, 'java'], [/javascript|node(\.?js)?/i, 'js'], [/python/i, 'py'], [/ruby/i, 'rb'], [/perl/i, 'pl'], [/(^|[^\w+#])c(\s*語言|(?![\w+#]))/i, 'c']];
  function ext(p) { return (/\.([\w+]+)$/.exec(p) || [0, ''])[1].toLowerCase(); }
  function examples(q) { var out = [], re = /```in\n([\s\S]*?)```\s*```out\n([\s\S]*?)```/g, m; while ((m = re.exec(q))) { out.push({ in: m[1], out: m[2] }); } return out; }
  return function (io) {
    var S = root.SpeSyntaxFix || root.FaSyntaxFix || (typeof require === 'function' ? require('./spe_syntax_fix.js') : null), Style = root.SpeStyle || (typeof require === 'function' ? require('./spe_style.js') : null);
    var M = root.SpeAiMutate || (typeof require === 'function' ? require('./spe_ai_mutate.js') : null), MUT = { c: 'c', cpp: 'cpp', python: 'py', nodejs: 'js', typescript: 'js', java: 'java', csharp: 'cs', ruby: 'rb', perl: 'pl', bash: 'sh' }, BUDGET = io.budget || 240000, MOST = 600;
    var tx = root.SpeUI ? root.SpeUI.tx : function (a) { return a; }, C = io.change;
    // a change may loop for ever: what runs far longer than the program did is stopped
    var patience = io.patience || 30000;
    async function built(stage, command) {
      var late = false, timer = null, work = Promise.resolve(io.build(stage, command));
      if (io.stop) { timer = setTimeout(function () { late = true; io.stop(); }, patience); }
      try { var r = await work; return late && r ? Object.assign({}, r, { code: r.code || 124 }) : r; } finally { if (timer) { clearTimeout(timer); } }
    }
    async function tried(extra) { var stage = new Map(C.stage()); if (extra) { stage.set(extra[0], extra[1]); } return built(stage, ''); }
    function of(r, path) { return (r.errors || []).filter(function (e) { return e.path === path; }); }
    function said(e) { return (e.path || '') + (e.line ? ':' + e.line : '') + ' ' + e.text; }
    // a ; or ) put at the start of a line belongs to the end of the line before, where a person would write it
    function tidy(was, now) {
      var a = was.split('\n'), b = now.split('\n'); if (a.length !== b.length) { return now; }
      for (var i = 1; i < b.length; i++) { var m = /^([ \t]*)([;)\]])(.*)$/.exec(b[i]); if (!m || /^[ \t]*[;)\]]/.test(a[i])) { continue; } var k = i - 1; while (k >= 0 && !b[k].trim()) { k--; } if (k < 0 || /\/\/|#|\/\*/.test(b[k])) { continue; } var cr = /\r$/.test(b[k]) ? '\r' : ''; b[k] = b[k].replace(/\s*$/, '') + m[2] + cr; b[i] = m[1] + m[3]; }
      return b.join('\n');
    }
    // names, members and headers: each proposal goes to the compiler; one that leaves fewer errors is kept, and of those that leave none the one the judge accepts
    async function byRule(path, lang, source, test, on) {
      var cur = source;
      for (var round = 0; round < 4; round++) {
        var have = of(await tried([path, cur]), path); if (!have.length) { break; }
        var all = M.compileFixes(cur, MUT[lang] || lang, have).slice(0, 40), best = null, first = null;
        for (var i = 0; i < all.length; i++) {
          var left = of(await tried([path, all[i].text]), path).length;
          if (!left) { if (!test || await test.pass(all[i].text)) { best = all[i]; break; } first = first || all[i]; } else if (left < have.length && !first) { first = all[i]; if (!test) { break; } }
        }
        best = best || first; if (!best) { break; } cur = best.text;
      }
      return cur;
    }
    async function punctuation(path, lang, source, test) {
      var r = await S.repairSyntax({ lang: lang, source: source, concurrency: 1, maxTries: 30, maxRounds: 6, grammar: false /* only missing punctuation and brackets: operators from the grammar compile and mean something else */, check: async function (a) { var b = await tried([path, a.source]); if (!b) { return { verdict: 'UNAVAILABLE' }; } var mine = of(b, path); return mine.length ? { verdict: 'CE', compileLog: String(b.output || '') } : { verdict: 'AC' }; }, verify: test ? function (a) { return test.pass(a.source); } : undefined });
      return r.ok && r.source !== source ? tidy(source, r.source) : source;
    }
    async function syntax(question, on) {
      var asked = question;
      question = question.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
      var front = io.front(), named = io.files().filter(function (p) { return question.indexOf(p) >= 0 || question.indexOf(p.split('/').pop()) >= 0; })[0], at = named || front;
      var first = await tried(at && ext(at) === 'py' ? [at, await C.read(at)] : null); if (!first) { return tx('The terminal cannot be used here, so nothing can be checked.', '這裡無法使用終端機，所以沒辦法驗證任何修改。'); }
      var bad = Array.from(new Set((first.errors || []).map(function (e) { return e.path; }).filter(function (p) { return p && io.files().indexOf(p) >= 0; }))).slice(0, 4);
      if (!bad.length) { return first.code ? tx('It fails, but not with an error at a place in a file of the project. Without the online AI I cannot put this right.', '建置失敗，但錯誤沒有指到專案裡的某個位置。沒有線上 AI 我無法修正。') : first.built === false ? tx('Nothing in this project is compiled, so no error could be looked for. Give a command in back quotes or ```in / ```out examples that show what is wrong.', '這個專案沒有可以編譯的步驟，所以沒有檢查到任何東西。請用反引號給一個指令，或附上 ```in／```out 範例來呈現問題。') : tx('The build shows no error, so there is nothing to put right by rule.', '建置沒有錯誤，沒有可以按規則修正的地方。'); }
      var done = [], left = [], proven = [], unproven = [];
      for (var i = 0; i < bad.length; i++) {
        var path = bad[i], lang = LANG[ext(path)], source = await C.read(path), errs = of(first, path); if (!lang || source === null || command(asked) && isJudge(path)) { left.push(said(errs[0])); continue; }
        on({ k: 'note', text: tx('Trying small edits on ', '嘗試最小修改：') + path });
        var test = judge(path, asked), fixed = source;
        for (var pass = 0; pass < 2 && of(await tried([path, fixed]), path).length; pass++) { fixed = await byRule(path, lang, fixed, test, on); if (of(await tried([path, fixed]), path).length) { fixed = await punctuation(path, lang, fixed, test); } }
        if (fixed === source || of(await tried([path, fixed]), path).length) { left.push(said(errs[0])); continue; }
        var cause = errs.slice(0, 3).map(said).join('\n'), title = tx('Syntax: ', '語法修正：') + path;
        if (test) {
          if (await test.pass(fixed)) { proven.push(path + tx(' passes ', ' 通過') + test.say); }
          else {
            var more = await search(path, fixed, test, on);
            if (more.text) { fixed = more.text; cause += '\n' + tx('It then still failed ', '能編譯後仍無法通過 ') + test.say + '; ' + more.how; proven.push(path + tx(' passes ', ' 通過') + test.say); }
            else { unproven.push(path + tx(' compiles now but still FAILS ', ' 現在可以編譯，但仍然無法通過') + test.say + (more.why ? '\n' + more.why : '')); }
          }
        }
        C.report({ title: title, cause: cause, check_command: test && test.command || '' }); await C.write(path, fixed); done.push(path);
      }
      return (done.length ? tx('I propose a correction for: ', '已提出修正：') + done.join('、') + tx('. It is below, to accept or reject.', '。請在下方接受或拒絕。') : tx('No small edit made the compiler accept it.', '沒有找到讓編譯器接受的最小修改。'))
        + (proven.length ? '\n' + proven.join('\n') + tx(' (only what you gave was checked)', '（只驗證了您給的測試）') : '') + (unproven.length ? '\n' + unproven.join('\n') : '')
        + (left.length ? '\n' + tx('Still open (needs the online AI or you):', '仍未解決（需要線上 AI 或您處理）：') + '\n- ' + left.join('\n- ') : '') + (done.length && !proven.length && !unproven.length ? '\n' + tx('Compiling is not the same as correct: read the change.', '能編譯不代表邏輯正確，請看過修改內容。') : '');
    }
    // the converters know functions and calls, not the guard Python programs usually end with
    function plain(src) { return String(src).replace(/\[\s*(int|float|str)\((\w+)\)\s+for\s+\2\s+in\s+([\w.()'", ]+?\.split\([^()]*\))\s*\]/g, 'list(map($1, $3))').replace(/^if __name__ == (['"])__main__\1:[ \t]*\n((?:[ \t]+.*\n?|[ \t]*\n)+)/m, function (m, q, body) { return 'def main():\n' + body.replace(/\s*$/, '') + '\n\nmain()\n'; }); }
    async function write(question, tests, on) {
      if (!io.write || !io.convert) { return tx('The code templates are not here.', '這裡沒有載入程式範本庫。'); }
      var word = WORDS.filter(function (w) { return w[0].test(question.replace(/```[\s\S]*?```/g, '')); })[0], front = io.front(), to = word ? word[1] : TO[ext(front || '')] ? ext(front) : 'py';
      on({ k: 'note', text: tx('Looking for a code template and trying it on the examples…', '尋找程式範本並用範例測試中…') });
      // first the programs of this plugin's library whose words the request uses, then the larger template program
      var task = question.replace(/```(in|out)\n[\s\S]*?```/g, '').trim(), w = null, judged = judge('solution.py', question);
      if (judged) {
        var Templates = root.SpeTemplates || (typeof require === 'function' ? require('../../../redmine_ai_chat/assets/code_meaning/javascripts/spe_templates.js') : null), near = Templates(await io.convert()).programs(task).slice(0, 4);
        for (var i = 0; i < near.length && !w; i++) { on({ k: 'note', text: tx('Trying the program template ', '試用程式範本 ') + near[i].id }); if (await judged.pass(near[i].code) && (to === 'py' || (await (await io.convert()).convert(near[i].code, 'py', TO[to])).ok)) { w = { ok: true, source: near[i].code }; } } // one that the wanted language cannot take is passed over
      }
      if (!w) { w = await io.write({ task: task, tests: tests, language: 'python' }); }
      if (!w || !w.ok || !w.source) { return tx('No template solved this with the given examples.', '沒有範本能通過您給的範例。') + (w && w.reason ? ' ' + w.reason : ''); }
      var code = w.source, conv = await io.convert(); if (to !== 'py') { var c = await conv.convert(plain(w.source), 'py', TO[to]); if (!c.ok) { return tx('A Python solution passed the examples, but it cannot be converted to ', 'Python 解法通過了範例，但無法轉成 ') + to + tx(': ', '：') + c.errors[0] + '\n```python\n' + w.source + '\n```'; } code = c.code; }
      var like = [front].concat(io.files()).filter(function (p) { return p && ext(p) === to; })[0];
      if (like && STYLED.indexOf(TO[to]) >= 0) { var old = await C.read(like), tree; try { tree = io.parse ? (await io.parse(TO[to]))(code) : undefined; } catch (e) { tree = undefined; } code = Style.apply(code, TO[to], Style.detect(old, TO[to]), tree); }
      var name = 'solution.' + to, k = 1; while (io.files().indexOf(name) >= 0) { name = 'solution' + (++k) + '.' + to; } if (to === 'java') { name = 'Main.java'; if (io.files().indexOf(name) >= 0) { return tx('There is a Main.java already; the new program would replace it.', '專案裡已經有 Main.java，新程式會蓋掉它。') + '\n```java\n' + code + '\n```'; } }
      C.report({ title: tx('New program: ', '新程式：') + name, cause: tx('Asked for, with examples. The Python form passed them in the browser', '依需求與範例撰寫。Python 版本已在瀏覽器通過範例') + (to === 'py' ? '' : tx('; this is its conversion', '；此檔為轉換結果')) + '.' }); await C.write(name, code);
      return tx('I propose ', '已提出新檔 ') + name + tx(' (below).', '（見下方）。') + (to === 'py' ? '' : tx(' The converted file was built but not run against your examples.', ' 轉換後的檔案只做了建置，沒有用您的範例執行。'));
    }
    // ── errors of meaning: only with something that says what is right (a command that fails, or examples of input and output)
    function quoted(t) { return "'" + String(t).replace(/'/g, "'\\''") + "'"; }
    function command(question) {
      var given = /`((?:python3?|make|sh|bash|node|java|javac|mono|dotnet|gcc|g\+\+|clang(?:\+\+)?|csc|ctest|cargo|go|\.\/)[^`\n]*)`/.exec(question); if (given) { return given[1]; }
      var files = io.files(), py = files.filter(function (p) { return /(^|\/)test_\w+\.py$|_test\.py$/.test(p); })[0]; if (py) { return 'python ' + py; }
      var js = files.filter(function (p) { return /(^|\/)test\.js$|\.test\.js$/.test(p); })[0]; return js ? 'node ' + js : null;
    }
    // what says right from wrong is never what gets changed
    function isJudge(p) { return /(^|\/)(test_[^\/]*|[^\/]*[_.]test\.\w+|tests?\.\w+|t\.sh)$|(^|\/)tests?\//i.test(p); }
    // how one file of each language is built and run with an input, in the terminal of the project
    function runner(path, text) {
      var e = ext(path), dir = path.indexOf('/') < 0 ? '' : path.replace(/\/[^\/]*$/, ''), name = path.replace(/^.*\//, '').replace(/\.\w+$/, '');
      var beside = function (re) { return io.files().filter(function (p) { return re.test(p) && (p.indexOf('/') < 0 ? '' : p.replace(/\/[^\/]*$/, '')) === dir; }); };
      if (e === 'py') { return { build: '', run: 'python ' + quoted(path) }; }
      if (e === 'sh') { return { build: '', run: 'sh ' + quoted(path) }; }
      if (e === 'c' || e === 'cpp' || e === 'cc' || e === 'cxx') { return { build: 'mkdir -p build && ' + (e === 'c' ? 'clang' : 'clang++') + ' -o build/fa_judge ' + quoted(path) + ' 2>/dev/null && ', run: './build/fa_judge' }; }
      if (e === 'java') { var pack = /^\s*package\s+([\w.]+)\s*;/m.exec(text); return { build: 'mkdir -p build/fa_judge && javac -encoding UTF-8 -d build/fa_judge -sourcepath ' + quoted(dir || '.') + ' ' + quoted(path) + ' 2>/dev/null && ', run: 'java -cp build/fa_judge ' + (pack ? pack[1] + '.' : '') + name }; }
      if (e === 'cs') { return { build: 'mkdir -p build && csc -out:build/fa_judge.exe ' + beside(/\.cs$/).map(quoted).join(' ') + ' >/dev/null 2>&1 && ', run: 'mono build/fa_judge.exe' }; }
      return null;
    }
    var norm = function (t) { return String(t).replace(/\r/g, '').replace(/[ \t]+$/gm, '').trim(); };
    function judge(path, question) {
      var tests = examples(question), cmd = command(question), by = tests.length && runner(path, '');
      var at = async function (text, line) { return built(new Map(Array.from(C.stage()).concat([[path, text]])), line); };
      if (by) {
        var one = async function (text, input) { var how = runner(path, text); return at(text, how.build + "printf '%s' " + quoted(input) + ' | ' + how.run); };
        return { say: tx('your examples', '您給的範例'), inputs: tests.map(function (x) { return x.in; }), one: one, pass: async function (text) { for (var i = 0; i < tests.length; i++) { var r = await one(text, tests[i].in); if (!r || r.code || norm(r.output) !== norm(tests[i].out)) { return false; } } return true; } };
      }
      return cmd ? { say: '`' + cmd + '`', command: cmd, itself: cmd.split(/\s+/).indexOf(path) >= 0, run: function (text) { return at(text, cmd); }, pass: async function (text) { var r = await at(text, cmd); return !!r && r.code === 0; } } : null;
    }
    // several changes pass: do they still agree on other inputs of the same shape?
    async function apart(passers, test, on) {
      on({ k: 'note', text: tx('Several changes pass; comparing them on other inputs', '有多個修改都通過，換其他輸入比較它們') });
      var inputs = M.probes(test.inputs), seen = [], crashes = passers.map(function () { return 0; });
      for (var i = 0; i < inputs.length; i++) {
        var row = []; for (var k = 0; k < passers.length; k++) { var r = await test.one(passers[k].text, inputs[i]); var okay = !!r && !r.code; if (!okay) { crashes[k]++; } row.push(okay ? norm(r.output) : null); } seen.push(row);
      }
      // two that both answer and answer differently: nothing here says which is meant. Only when they never disagree does the one that fails least often win.
      for (var j = 0; j < inputs.length; j++) { for (var m = 0; m < passers.length; m++) { for (var n = m + 1; n < passers.length; n++) { var a = seen[j][m], b = seen[j][n]; if (a !== null && b !== null && a !== b) { return { input: inputs[j], a: { change: passers[m], out: a }, b: { change: passers[n], out: b } }; } } } }
      var least = Math.min.apply(null, crashes); return { pick: passers[crashes.indexOf(least)] };
    }
    var shown = function (c) { return c.was ? '`' + c.was + '` → `' + c.now + '`' : tx('line ', '第 ') + c.line + tx(' gets ', ' 行加上 ') + '`' + c.now + '`'; };
    // -> { text, how, line } when a change passes the judge; else { why } (why: what the person can do)
    async function search(path, source, test, on) {
      var lang = LANG[ext(path)], style = Style.detect(source, TO[ext(path)] || 'c'), reads = /scanf|getchar|fgets|\bcin\b|getline|\binput\s*\(|\bsys\.stdin|Scanner|BufferedReader|ReadLine|\bargv\b|\bargs\[/.test(source);
      var all = M.candidates(source, MUT[lang] || lang, { style: style, keepExits: !!test.command, keepTop: !!test.command && !reads }), passers = [], end = Date.now() + BUDGET, stop = Math.min(all.length, MOST), i;
      for (i = 0; i < stop && passers.length < 4 && Date.now() < end; i++) {
        if (i % 10 === 0) { on({ k: 'note', text: tx('Trying small changes: ', '嘗試最小改動：') + (i + 1) + '/' + Math.min(all.length, MOST) }); }
        if (await test.pass(all[i].text)) { passers.push(all[i]); if (passers.length === 1) { stop = Math.min(stop, i + 40); end = Math.min(end, Date.now() + 60000); } }
      }
      if (!passers.length) { return { why: i < all.length ? tx('Only ' + i + ' of ' + all.length + ' possible small changes could be tried in the time allowed.', '在時間限制內只試了 ' + all.length + ' 個可能改動中的 ' + i + ' 個。') : '' }; }
      var pick = passers[0], also = passers.slice(1);
      if (passers.length > 1 && test.one) {
        var d = await apart(passers, test, on);
        if (!d.pick) { return { ambiguous: true, why: tx('Different changes pass your examples but do different things, so I propose none of them. For the input\n```in\n', '有不同的修改都能通過您的範例，但行為不一樣，所以我不提出任何一個。對輸入\n```in\n') + d.input + tx('```\n', '```\n') + '- ' + shown(d.a.change) + tx(' prints ', ' 印出 ') + JSON.stringify(d.a.out) + '\n- ' + shown(d.b.change) + tx(' prints ', ' 印出 ') + JSON.stringify(d.b.out) + '\n' + tx('Add that input with the output it should give as one more example.', '請把這個輸入和它應該有的輸出，加成一組範例。') }; }
        pick = d.pick; also = [];
      }
      if (!await test.pass(pick.text)) { return { why: tx('A change passed once and failed the next time: what judges it does not answer the same way twice.', '某個修改第一次通過、第二次失敗：判斷用的測試每次結果不一樣。') }; }
      var how = shown(pick) + (test.command && test.itself ? tx(' (the command runs this file itself: this only shows that it no longer fails)', '（指令執行的就是這個檔案：只能證明它不再失敗）') : tx(' (only checked against what you gave; other inputs were not proven)', '（只用您給的測試驗證過，其他輸入沒有證明）'));
      if (also.length) { how += '\n' + tx('Other changes pass it too, so it does not tell which is meant: ', '下列改動也能通過，代表測試分不出哪個才對：') + also.map(shown).join('；'); }
      return { text: pick.text, how: how, line: pick.line };
    }
    // C and C++ run with whatever stood in memory: a program may pass by luck and fail the next time
    function unset(path, source) {
      if (!/^(c|cpp|cc|cxx)$/.test(ext(path))) { return ''; }
      var m = M.mask(source, 'c'), re = /^[ \t]*(?:unsigned )?(?:int|long long|long|double|float) +([A-Za-z_]\w*) *;/gm, hit, out = [];
      while ((hit = re.exec(m))) { if (new RegExp('\\b' + hit[1] + '\\b *(\\+=|-=|\\*=|\\+\\+)').test(m)) { out.push(hit[1]); } }
      return out.length ? '\n' + tx('But note: ', '但請注意：') + out.join('、') + tx(' gets no value before it is added to; it may pass only by luck.', ' 沒有設初值就被累加，可能只是碰巧通過。') : '';
    }
    async function byTemplate(path, source, test, on) {
      if (!io.convert || !io.parse) { return null; }
      var conv = await io.convert(), lang = TO[ext(path)]; if (STYLED.indexOf(lang) < 0) { return null; } // templates are fitted by grammar and house style
      var kinds = /^(function_definition|function_declaration|method_declaration|method_definition|method|local_function_statement)$/;
      var parse = await io.parse(lang), Templates = root.SpeTemplates || (typeof require === 'function' ? require('../../../redmine_ai_chat/assets/code_meaning/javascripts/spe_templates.js') : null), lib = Templates(conv), found = [];
      (function walk(n) { if (kinds.test(n.type)) { found.push(n); return; } n.namedChildren.forEach(walk); })(parse(source));
      for (var i = 0; i < found.length; i++) {
        var node = found[i], unit = source.slice(node.startIndex, node.endIndex), own;
        try { own = (await conv.toIR(unit, lang)).ir.body.filter(function (x) { return x.k === 'func'; })[0]; } catch (e) { own = null; } if (!own || own.name === 'main') { continue; }
        var near = (await lib.match(own)).slice(0, 3);
        for (var j = 0; j < near.length; j++) {
          var f = lib.adapt(near[j].ir, own), made; try { made = conv.emit({ ir: 'fa-core-ir', v: 1, src: { lang: 'py' }, name: 'Module', imports: [], body: [f] }, lang, { noDepth: true }); } catch (e) { continue; } if (made.errors.length) { continue; }
          var tree = parse(made.code), piece = null; (function walk(n) { if (kinds.test(n.type)) { var t = made.code.slice(n.startIndex, n.endIndex); if (!piece && t.indexOf(own.name) >= 0) { piece = { start: n.startIndex, end: n.endIndex }; } return; } n.namedChildren.forEach(walk); })(tree); if (!piece) { continue; }
          var styled = Style.apply(made.code.slice(piece.start, piece.end), lang, Style.detect(source, lang)).replace(/\r?\n$/, '');
          var indent = /[ \t]*$/.exec(source.slice(0, node.startIndex))[0], text = source.slice(0, node.startIndex) + styled.split('\n').join('\n' + indent) + source.slice(node.endIndex);
          on({ k: 'note', text: tx('Trying the template ', '套用範本試試：') + near[j].id + tx(' for ', ' → ') + own.name });
          if (text !== source && await test.pass(text)) { return { text: text, name: own.name, template: near[j].id }; }
        }
      }
      return null;
    }
    // a script language says at run time what a compiler says before: the smallest edits, judged by the command's own messages
    async function unreadable(path, source, test) {
      if (ext(path) !== 'js' || !test.run) { return source; }
      var wrong = function (r) { return /SyntaxError/.test(String(r && r.output)) && String(r.output).indexOf(path.replace(/^.*\//, '') + ':') >= 0; };
      if (!wrong(await test.run(source))) { return source; }
      var r = await S.repairSyntax({ lang: 'nodejs', source: source, concurrency: 1, maxTries: 40, maxRounds: 4, grammar: false, check: async function (a) { var b = await test.run(a.source); return !b ? { verdict: 'UNAVAILABLE' } : wrong(b) ? { verdict: 'CE', compileLog: String(b.output) } : { verdict: 'AC' }; }, verify: function (a) { return test.pass(a.source); } });
      return r.ok ? tidy(source, r.source) : source;
    }
    // the file to correct: the one named, else the one looked at, never one that judges
    async function subject(question) {
      var front = io.front(), said = question.replace(/`[^`\n]*`|```[\s\S]*?```/g, ''), cmd = command(question), words = cmd ? cmd.split(/\s+/) : [];
      var mine = io.files().filter(function (p) { return LANG[ext(p)] && !(cmd && isJudge(p)); });
      // a file the command runs that calls on another file of the project is the one that checks, not the one to change
      for (var i = mine.length - 1; i >= 0; i--) {
        var p = mine[i]; if (words.indexOf(p) < 0) { continue; }
        var text = String(await C.read(p)), calls = mine.some(function (q) { if (q === p) { return false; } var base = q.replace(/^.*\//, ''), stem = base.replace(/\.\w+$/, '').replace(/[^\w-]/g, ''); return text.indexOf(base) >= 0 || new RegExp('(^|\\n)\\s*(import|from)\\s+' + stem + '\\b|require\\([\'"]\\./' + stem + '\\b').test(text); });
        if (calls) { mine.splice(i, 1); }
      }
      var named = mine.filter(function (q) { return said.indexOf(q) >= 0 || said.indexOf(q.split('/').pop()) >= 0; })[0]; if (named) { return named; }
      if (front && mine.indexOf(front) >= 0) { return front; }
      var rest = mine.filter(function (q) { return words.indexOf(q) < 0; }); return rest.length === 1 ? rest[0] : null;
    }
    async function logic(question, on) {
      var path = await subject(question);
      if (!path) { return null; }
      var test = judge(path, question);
      if (!test) { return (examples(question).length ? tx('This kind of file cannot be given an input here. ', '這種檔案在這裡沒辦法餵輸入。') : '') + tx('To correct what a program computes without the online AI I need something that says what is right: a command in back quotes (for example `python test_a.py` or `node test.js`), or, for Python, C, C++, Java, C# and shell, examples as ```in / ```out blocks.', '沒有線上 AI 時，要修正程式算出的結果，我需要能判斷對錯的東西：用反引號給一個測試指令（例如 `python test_a.py`、`node test.js`），或（Python、C、C++、Java、C#、shell）附上 ```in／```out 範例。'); }
      var source = await C.read(path), began = Date.now(), good = await test.pass(source); patience = io.patience || Math.min(120000, 15000 + 4 * (Date.now() - began)); if (good) { return tx('It already passes: ', '目前就已經通過：') + test.say + unset(path, source); }
      var readable = await unreadable(path, source, test), found = readable !== source && await test.pass(readable) ? { text: readable, how: tx('missing punctuation put in', '補上缺少的符號'), line: 0 } : await search(path, readable, test, on);
      var text = found.text, title, how = found.how;
      if (text) { title = tx('Logic: ', '邏輯修正：') + path + (found.line ? ':' + found.line : ''); }
      else if (found.ambiguous) { return found.why; }
      else {
        var t = await byTemplate(path, readable, test, on);
        if (!t) { return tx('Neither a small change nor a code template made it pass: ', '最小改動和程式範本都無法通過：') + test.say + tx('. This needs the online AI or you.', '。需要線上 AI 或您處理。') + (found.why ? '\n' + found.why : ''); }
        text = t.text; title = tx('Template: ', '套用範本：') + t.name; how = tx('the function ', '函式 ') + t.name + tx(' is written after the template ', ' 依範本改寫：') + t.template + tx(' (only checked against what you gave)', '（只用您給的測試驗證過）');
      }
      C.report({ title: title, cause: tx('It failed ', '原本無法通過 ') + test.say + tx('. Found by trying: ', '。嘗試後找到：') + how, check_command: test.command || '' }); await C.write(path, text);
      return tx('I propose a change that passes ', '已提出可通過 ') + test.say + tx('. It was found by trying, so check that it is what you mean.', ' 的修改。這是嘗試出來的，請確認邏輯是您要的。') + (also(how) ? '\n' + how : '');
    }
    function also(how) { return how.indexOf('\n') >= 0; }
    return {
      examples: examples,
      run: async function (question, on) {
        var t = String(question || ''), tests = examples(t), wrong = /邏輯|結果(不對|錯)|答案(不對|錯)|算錯|測試(沒過|不過|失敗)|\bbug\b|wrong (result|answer|output)|tests? fail/i.test(t) || /修|\bfix\b/i.test(t) && (/`[^`\n]+`/.test(t) || tests.length);
        if (tests.length && !wrong) { return write(t, tests, on); }
        if (wrong) { var first = await tried(null); if (first && (first.errors || []).length) { return syntax(t, on); } return logic(t, on); }
        if (/修|改正|錯誤|編譯不過|\bfix\b|\berror/i.test(t)) { return syntax(t, on); }
        return null;
      }
    };
  };
});
