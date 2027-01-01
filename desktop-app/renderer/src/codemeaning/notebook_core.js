/* 筆記本（.ipynb，nbformat 4）：讀、逐格修改、寫回時不動沒改到的部分、語法檢查。純函式 UMD。
 *   parse(text) → nb（丟錯＝不是能改的筆記本）   stringify(nb) → text（縮排、結尾換行、非 ASCII 的寫法都照原檔）
 *   view(text) → 給人和模型讀的文字（# %% [格號] 種類）    edit(text, ops) → { text, changed:[格號] }
 *     ops：{cell, search, replace}｜{cell, source}｜{add_after, type:'code'|'markdown', source}｜{delete_cell}   格號從 1 起算，都指修改前的編號
 *   checkProgram(text) → 一支 Python 程式，逐格 compile 並找出沒有定義的名稱，每個問題印一行 FA_NB<TAB>格<TAB>行<TAB>訊息；不是 Python 筆記本回 null
 *   problems(output, path) → [{kind:'error', path, line, text}] */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaNotebook = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const META = new WeakMap(), raw = typeof JSON.rawJSON === 'function';
    function parse(text) {
        const s = String(text).replace(/^\uFEFF/, ''); let nb;
        // 1.0、很大的整數照原來的寫法保留（JSON.rawJSON；舊引擎沒有就照一般數字）
        try { nb = raw ? JSON.parse(s, (k, v, c) => (typeof v === 'number' && c && c.source !== undefined && String(v) !== c.source ? JSON.rawJSON(c.source) : v)) : JSON.parse(s); } catch (e) { throw new Error('不是合法的筆記本（JSON 有錯）：' + String(e.message).slice(0, 160)); }
        if (!nb || !Array.isArray(nb.cells)) throw new Error(nb && nb.worksheets ? '這是舊版（nbformat 3）的筆記本，請先用 Jupyter 轉成 nbformat 4' : '不是筆記本：沒有 cells');
        const ind = /^\{\r?\n([ \t]+)"/.exec(s); META.set(nb, { indent: ind ? ind[1] : '', eol: /\r\n/.test(s) ? '\r\n' : '\n', end: /\r?\n$/.test(s), ascii: !/[^\x00-\x7f]/.test(s) && /\\u[0-9a-f]{4}/i.test(s) }); return nb;
    }
    function stringify(nb) {
        const m = META.get(nb) || { indent: ' ', eol: '\n', end: true }; let t = JSON.stringify(nb, null, m.indent || undefined);
        if (m.ascii) t = t.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); if (m.eol !== '\n') t = t.replace(/\n/g, m.eol); return t + (m.end ? m.eol : '');
    }
    const source = (c) => (Array.isArray(c.source) ? c.source.join('') : String(c.source || ''));
    const pack = (t, like) => (like !== undefined && !Array.isArray(like) ? t : t === '' ? [] : t.match(/[^\n]*\n|[^\n]+$/g));
    function outputs(c, most) { const t = (c.outputs || []).map((o) => { if (o.output_type === 'error') return '錯誤 ' + o.ename + ': ' + o.evalue; const d = o.text !== undefined ? o.text : o.data && (o.data['text/plain'] !== undefined ? o.data['text/plain'] : '[' + Object.keys(o.data).join(', ') + ']'); return Array.isArray(d) ? d.join('') : String(d === undefined ? '' : d); }).join('\n').trim(); return t.length > most ? t.slice(0, most) + '…' : t; }
    function view(text, o) { const nb = typeof text === 'string' ? parse(text) : text; return nb.cells.map((c, i) => { const r = c.cell_type === 'code' && (!o || o.outputs !== false) ? outputs(c, 600) : ''; return '# %% [' + (i + 1) + '] ' + c.cell_type + '\n' + source(c) + (r ? '\n# → ' + r.split('\n').join('\n#   ') : ''); }).join('\n\n') + '\n'; }
    function edit(text, ops) {
        const nb = parse(text), at = nb.cells.slice(), changed = [], minor = Number(nb.nbformat_minor) || 0, ids = new Set(at.map((c) => c.id));
        const pick = (n) => { const i = Number(n); if (!(i >= 1 && i <= at.length)) throw new Error('沒有第 ' + n + ' 格（共 ' + at.length + ' 格）'); return at[i - 1]; };
        const put = (c, t) => { if (t === source(c)) return false; c.source = pack(t, c.source); if (c.cell_type === 'code') { c.outputs = []; c.execution_count = null; } return true; }; // 舊的執行結果不再是這段程式的結果
        for (const op of [].concat(ops || [])) {
            if (op.delete_cell !== undefined) { const c = pick(op.delete_cell); nb.cells.splice(nb.cells.indexOf(c), 1); changed.push(Number(op.delete_cell)); continue; }
            if (op.add_after !== undefined) {
                const n = Number(op.add_after), type = op.type === 'markdown' ? 'markdown' : 'code', c = { cell_type: type }; if (type === 'code') c.execution_count = null;
                if (minor >= 5 || Number(nb.nbformat) > 4) { let id, k = 1; do { id = 'fa-' + (at.length + k++); } while (ids.has(id)); ids.add(id); c.id = id; } c.metadata = {}; if (type === 'code') c.outputs = []; c.source = pack(String(op.source || ''));
                let i = n === 0 ? 0 : nb.cells.indexOf(pick(n)) + 1; while (nb.cells[i] && nb.cells[i]._after === n) i++; Object.defineProperty(c, '_after', { value: n, enumerable: false }); nb.cells.splice(i, 0, c); changed.push(n); continue;
            }
            const c = pick(op.cell), now = source(c); if (!nb.cells.includes(c)) throw new Error('第 ' + op.cell + ' 格已經在這次修改裡刪除');
            if (op.search !== undefined) { const n = op.search ? now.split(op.search).length - 1 : 0; if (n !== 1) throw new Error('第 ' + op.cell + ' 格：要找的文字' + (n ? '出現 ' + n + ' 次，請寫長一點讓它唯一' : '不存在，請重新讀這一格')); const i = now.indexOf(op.search); if (put(c, now.slice(0, i) + String(op.replace || '') + now.slice(i + op.search.length))) changed.push(Number(op.cell)); }
            else if (typeof op.source === 'string') { if (put(c, op.source)) changed.push(Number(op.cell)); } else throw new Error('第 ' + op.cell + ' 格：要給 search＋replace 或 source');
        }
        return { text: changed.length ? stringify(nb) : text, changed };
    }
    const language = (nb) => { const m = nb.metadata || {}; return String((m.kernelspec && m.kernelspec.language) || (m.language_info && m.language_info.name) || 'python').toLowerCase(); };
    const PY = `import ast, builtins, json, sys
def clean(src):
    out = []
    for i, l in enumerate(src.split("\\n")):
        t = l.strip(); pad = l[:len(l) - len(l.lstrip())]
        if i == 0 and t.startswith("%%"):
            if t[2:].split(" ")[0] not in ("time", "timeit", "capture", "prun"): return None
            out.append("pass"); continue
        if t[:1] in ("%", "!") or (t.endswith("?") and not t.startswith("#")) or t.startswith("?"): out.append(pad + "pass"); continue
        k = l.split("=", 1)
        if len(k) == 2 and k[0].strip().isidentifier() and k[1].strip()[:1] in ("!", "%"): out.append(k[0] + "= None"); continue
        out.append(l)
    return "\\n".join(out)
def say(c, l, m): print("FA_NB\\t%d\\t%d\\t%s" % (c, l or 0, str(m).replace("\\n", " ")))
known = set(dir(builtins)) | {"get_ipython", "display", "In", "Out", "_", "__", "___", "__file__", "__name__"}
trees = []; star = False
for n, src in CELLS:
    s = clean(src)
    if s is None: star = True; continue
    try: trees.append((n, ast.parse(s))); compile(s, "cell", "exec", getattr(ast, "PyCF_ALLOW_TOP_LEVEL_AWAIT", 0), True)
    except SyntaxError as e: say(n, e.lineno, "SyntaxError: " + str(e.msg)); star = True
made = {}
for n, t in trees:
    for x in ast.walk(t):
        names = []
        if isinstance(x, ast.Name) and not isinstance(x.ctx, ast.Load): names = [x.id]
        elif isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): names = [x.name]
        elif isinstance(x, ast.arg): names = [x.arg]
        elif isinstance(x, ast.ExceptHandler) and x.name: names = [x.name]
        elif isinstance(x, (ast.Global, ast.Nonlocal)): names = x.names
        elif isinstance(x, (ast.Import, ast.ImportFrom)):
            for a in x.names:
                if a.name == "*": star = True
                names.append(a.asname or a.name.split(".")[0])
        elif type(x).__name__ in ("MatchAs", "MatchStar", "MatchMapping"): names = [v for v in (getattr(x, "name", None), getattr(x, "rest", None)) if v]
        for v in names: made.setdefault(v, n)
if not star:
    seen = set()
    for n, t in trees:
        for x in ast.walk(t):
            if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Load) and x.id not in known and x.id not in made and x.id not in seen:
                seen.add(x.id); say(n, x.lineno, "NameError: " + x.id + " is not defined in any cell")
print("FA_NB_DONE")
`;
    function checkProgram(text) { const nb = typeof text === 'string' ? parse(text) : text; if (!/python/.test(language(nb))) return null; const cells = nb.cells.map((c, i) => [i + 1, source(c), c.cell_type]).filter((c) => c[2] === 'code').map((c) => [c[0], c[1]]); return 'import json\nCELLS = json.loads(' + JSON.stringify(JSON.stringify(cells)).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + ')\n' + PY; }
    function problems(output, path) { return String(output || '').split(/\r?\n/).map((l) => l.split('\t')).filter((p) => p[0] === 'FA_NB').map((p) => ({ kind: 'error', path, line: 0, text: '第 ' + p[1] + ' 格第 ' + p[2] + ' 行：' + p.slice(3).join(' ') })); }
    return { parse, stringify, view, edit, source, language, checkProgram, problems, is: (p) => /\.ipynb$/i.test(String(p)) };
});
