// Python 備援 handler 的純函式核心（UMD，不碰 DOM、不呼叫模型、不執行程式）。
// 設計見 docs/DESIGN.python-fallback-handler.md。
//   pickTemplate(templateId, need, params)：選模板（模型指定的優先；否則依關鍵字計分；都不合就回 no_template）
//   validateParams(templateId, params)：依模板的欄位表檢查型別與上限
//   buildScript(templateId, params)：組出 Python 腳本。參數以 base64(JSON) 傳入，不把使用者文字拼進原始碼
//   parseBlocks(stdout)：從 stdout 取出 <<FA_BLOCKS>>…<<END_FA_BLOCKS>> 之間的 blocks 清單，依 kind 與上限驗證
//   interpret(run, opts)：把 {stdout, stderr, returncode} 轉成工具回傳值
//   viewerFor(kind)：blocks 的 kind → viewer 名稱（L0 只定義對照，viewer 實作在 L1）
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaPyFallback = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const LIMITS = {
        blocks: 50, textChars: 20000, svgChars: 500000, imageChars: 5000000, videoChars: 5000000,
        tableRows: 500, tableCols: 50, paramJsonChars: 200000, needChars: 2000, stdoutChars: 2000000,
    };
    const KINDS = ['text', 'table', 'svg', 'image', 'video', 'chart', 'widget'];
    const VIEWER = {
        text: 'text', table: 'table-viewer', svg: 'inline-svg', image: 'inline-image',
        video: 'inline-video', chart: 'chart-viewer', widget: 'widget-registry',
    };
    const MARK_BEGIN = '<<FA_BLOCKS>>';
    const MARK_END = '<<END_FA_BLOCKS>>';

    // ===== 模板（L0：3 個）。Python 原始碼是固定的；模型只能選模板、填 params。=====
    // 段落順序固定：準備資料 → 計算／處理 → 輸出整形 → viewer 接線（emit）。
    const HEADER = String.raw`import base64, json, sys
P = json.loads(base64.b64decode("__B64__").decode("utf-8"))
BLOCKS = []
def emit(kind, **kw):
    b = {"kind": kind}
    b.update(kw)
    BLOCKS.append(b)
`;
    const FOOTER = String.raw`
sys.stdout.write("\n<<FA_BLOCKS>>" + json.dumps(BLOCKS, ensure_ascii=True) + "<<END_FA_BLOCKS>>\n")
`;
    const TEMPLATES = {
        table_from_data: {
            id: 'table_from_data',
            title: '表格資料整理（csv → 排序 → 表格）',
            keywords: ['表格', 'csv', 'CSV', '排序', '整理', '統計', '試算表', '列表', '欄位'],
            params: {
                csv: { type: 'string', required: true, maxChars: 1000000, desc: 'csv 文字（第一列是欄位名）' },
                sort_by: { type: 'string', required: false, desc: '排序用的欄位名（不在欄位裡就不排）' },
                desc: { type: 'boolean', required: false, desc: '是否由大到小' },
                title: { type: 'string', required: false, desc: '表格標題' },
            },
            body: String.raw`import csv, io
text = str(P.get("csv", ""))
rows = list(csv.reader(io.StringIO(text)))
if not rows:
    raise SystemExit("csv 是空的")
header, body = rows[0], rows[1:]
key = P.get("sort_by")
if key in header:
    i = header.index(key)
    body.sort(key=lambda r: (r[i] if i < len(r) else ""), reverse=bool(P.get("desc")))
emit("text", text="共 %d 列" % len(body))
emit("table", title=str(P.get("title", "")), columns=header, rows=body[:500])
`,
        },
        svg_chart: {
            id: 'svg_chart',
            title: '長條圖（labels／values → SVG）',
            keywords: ['圖', '畫', '長條', '柱狀', '圓餅', 'chart', 'Chart', '視覺化', '圖表'],
            params: {
                labels: { type: 'array', required: true, maxItems: 200, desc: '每一根長條的名稱' },
                values: { type: 'array', required: true, maxItems: 200, desc: '每一根長條的數值（數字）' },
                title: { type: 'string', required: false, desc: '圖的標題' },
            },
            body: String.raw`import html
labels = [str(x) for x in P["labels"]]
values = [float(x) for x in P["values"]]
if len(labels) != len(values) or not labels:
    raise SystemExit("labels 與 values 長度要相同且不能是空的")
W, H, PAD = 640, 360, 40
top = PAD + 20
n = len(values)
mx = max(max(values), 0) or 1.0
bw = (W - 2 * PAD) / n
parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d">' % (W, H, W, H)]
parts.append('<text x="%d" y="24" font-size="16">%s</text>' % (PAD, html.escape(str(P.get("title", "")))))
for i, (lab, v) in enumerate(zip(labels, values)):
    h = (H - top - PAD) * max(v, 0) / mx
    x = PAD + i * bw + bw * 0.15
    y = H - PAD - h
    parts.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="#4e79a7"/>' % (x, y, bw * 0.7, h))
    parts.append('<text x="%.1f" y="%d" font-size="12" text-anchor="middle">%s</text>' % (x + bw * 0.35, H - PAD + 16, html.escape(lab)))
    parts.append('<text x="%.1f" y="%.1f" font-size="12" text-anchor="middle">%s</text>' % (x + bw * 0.35, y - 4, "%g" % v))
parts.append("</svg>")
emit("svg", title=str(P.get("title", "")), svg="".join(parts))
`,
        },
        text_calc: {
            id: 'text_calc',
            title: '算式計算（白名單 AST，只允許數字與四則／次方／取餘）',
            keywords: ['計算', '算', '等於', '多少', '加', '減', '乘', '除', '百分之', '%', '平方', '次方'],
            params: {
                expression: { type: 'string', required: true, maxChars: 200, desc: '算式，例如 (3+4)*2**3' },
            },
            body: String.raw`import ast, operator
OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
       ast.Div: operator.truediv, ast.Pow: operator.pow, ast.Mod: operator.mod, ast.FloorDiv: operator.floordiv}
def ev(n):
    if isinstance(n, ast.Expression):
        return ev(n.body)
    if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)) and not isinstance(n.value, bool):
        return n.value
    if isinstance(n, ast.BinOp) and type(n.op) in OPS:
        a = ev(n.left)
        b = ev(n.right)
        if isinstance(n.op, ast.Pow) and abs(b) > 1000:
            raise ValueError("指數太大")
        return OPS[type(n.op)](a, b)
    if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.UAdd, ast.USub)):
        v = ev(n.operand)
        return v if isinstance(n.op, ast.UAdd) else -v
    raise ValueError("不允許的運算式")
expr = str(P.get("expression", ""))
val = ev(ast.parse(expr, mode="eval"))
emit("text", text="%s = %s" % (expr, val))
`,
        },
    };

    function templateIds() { return Object.keys(TEMPLATES); }

    // 關鍵字計分：模板的 keywords 在需求文字裡出現一次加 1。沒有任何命中回傳 0。
    function score(template, need) {
        const s = String(need || '');
        let n = 0;
        for (const k of template.keywords) if (s.indexOf(k) >= 0) n++;
        return n;
    }

    // pickTemplate：templateId 有給就必須是合法 id（不合法不猜）；沒給就依 need 計分，同分取清單前面的。
    function pickTemplate(templateId, need, params) {
        if (templateId !== undefined && templateId !== null && templateId !== '') {
            const t = TEMPLATES[String(templateId)];
            if (!t) return { ok: false, reason: 'unknown_template', error: '沒有這個模板：' + String(templateId) + '。可用：' + templateIds().join('、') };
            return { ok: true, template: t, params: params || {}, by: 'model' };
        }
        let best = null, bestScore = 0;
        for (const id of templateIds()) {
            const sc = score(TEMPLATES[id], need);
            if (sc > bestScore) { best = id; bestScore = sc; }
        }
        if (!best) return { ok: false, reason: 'no_template', error: '沒有合適的模板（需求不屬於表格整理、長條圖、算式計算）' };
        return { ok: true, template: TEMPLATES[best], params: params || {}, by: 'keyword' };
    }

    // validateParams：回傳 { ok, errors }。只檢查型別、必填、上限；內容對不對由模板執行時判斷。
    function validateParams(templateId, params) {
        const t = TEMPLATES[String(templateId)];
        const errors = [];
        if (!t) return { ok: false, errors: ['未知模板'] };
        const p = params || {};
        let json = '';
        try { json = JSON.stringify(p); } catch (_) { return { ok: false, errors: ['params 無法序列化'] }; }
        if (json.length > LIMITS.paramJsonChars) errors.push('params 太大（上限 ' + LIMITS.paramJsonChars + ' 字元）');
        for (const [name, spec] of Object.entries(t.params)) {
            const v = p[name];
            if (v === undefined || v === null) { if (spec.required) errors.push('缺少必填欄位 ' + name); continue; }
            if (spec.type === 'string' && typeof v !== 'string') errors.push(name + ' 應為字串');
            else if (spec.type === 'boolean' && typeof v !== 'boolean') errors.push(name + ' 應為布林值');
            else if (spec.type === 'array') {
                if (!Array.isArray(v)) errors.push(name + ' 應為陣列');
                else if (spec.maxItems && v.length > spec.maxItems) errors.push(name + ' 超過 ' + spec.maxItems + ' 項');
            }
            if (spec.type === 'string' && spec.maxChars && v.length > spec.maxChars) errors.push(name + ' 超過 ' + spec.maxChars + ' 字元');
        }
        for (const k of Object.keys(p)) if (!t.params[k]) errors.push('未知欄位 ' + k);
        return { ok: errors.length === 0, errors };
    }

    function utf8ToB64(s) {
        if (typeof Buffer !== 'undefined') return Buffer.from(s, 'utf8').toString('base64');
        return btoa(unescape(encodeURIComponent(s)));
    }

    // buildScript：回傳 { ok, script } 或 { ok:false, errors }。腳本只含固定模板＋base64 參數。
    function buildScript(templateId, params) {
        const t = TEMPLATES[String(templateId)];
        if (!t) return { ok: false, errors: ['未知模板'] };
        const v = validateParams(templateId, params);
        if (!v.ok) return { ok: false, errors: v.errors };
        const b64 = utf8ToB64(JSON.stringify(params || {}));
        const script = HEADER.replace('__B64__', b64) + t.body + FOOTER;
        return { ok: true, script, template: t.id };
    }

    // parseBlocks：從 stdout 取出最後一組標記之間的 JSON，驗證 kind 與上限。
    function parseBlocks(stdout) {
        const out = String(stdout || '');
        if (out.length > LIMITS.stdoutChars) return { ok: false, error: 'stdout 太大', blocks: [], warnings: [] };
        const a = out.lastIndexOf(MARK_BEGIN), b = out.lastIndexOf(MARK_END);
        if (a < 0 || b < 0 || b < a) return { ok: false, error: '腳本沒有輸出 blocks 標記', blocks: [], warnings: [] };
        let raw;
        try { raw = JSON.parse(out.slice(a + MARK_BEGIN.length, b)); }
        catch (err) { return { ok: false, error: 'blocks JSON 解析失敗：' + String((err && err.message) || err), blocks: [], warnings: [] }; }
        if (!Array.isArray(raw)) return { ok: false, error: 'blocks 不是陣列', blocks: [], warnings: [] };
        const warnings = [];
        let list = raw;
        if (list.length > LIMITS.blocks) { warnings.push('blocks 超過 ' + LIMITS.blocks + '，已截斷'); list = list.slice(0, LIMITS.blocks); }
        const blocks = [];
        for (const b0 of list) {
            if (!b0 || typeof b0 !== 'object' || KINDS.indexOf(b0.kind) < 0) { warnings.push('略過不認得的 block：' + (b0 && b0.kind)); continue; }
            const blk = Object.assign({}, b0);
            if (blk.kind === 'text') {
                blk.text = String(blk.text || '');
                if (blk.text.length > LIMITS.textChars) { blk.text = blk.text.slice(0, LIMITS.textChars); warnings.push('文字已截斷'); }
            } else if (blk.kind === 'svg') {
                blk.svg = String(blk.svg || '');
                if (blk.svg.length > LIMITS.svgChars) { warnings.push('svg 過大，略過'); continue; }
                if (!/^\s*<svg[\s>]/.test(blk.svg)) { warnings.push('svg 格式不對，略過'); continue; }
            } else if (blk.kind === 'image') {
                if (typeof blk.src !== 'string' || !/^data:image\//.test(blk.src) || blk.src.length > LIMITS.imageChars) { warnings.push('image 來源不合法，略過'); continue; }
            } else if (blk.kind === 'video') {
                if (typeof blk.src !== 'string' || !(/^data:video\//.test(blk.src) || /^https:\/\//.test(blk.src)) || blk.src.length > LIMITS.videoChars) { warnings.push('video 來源不合法，略過'); continue; }
            } else if (blk.kind === 'table') {
                const cols = Array.isArray(blk.columns) ? blk.columns.slice(0, LIMITS.tableCols) : [];
                const rows = Array.isArray(blk.rows) ? blk.rows : [];
                if (rows.length > LIMITS.tableRows) warnings.push('表格列數超過 ' + LIMITS.tableRows + '，已截斷');
                blk.columns = cols.map(String);
                blk.rows = rows.slice(0, LIMITS.tableRows).map((r) => (Array.isArray(r) ? r.slice(0, LIMITS.tableCols).map((c) => String(c == null ? '' : c)) : []));
            } else if (blk.kind === 'widget') {
                if (typeof blk.widget !== 'string' || !blk.widget) { warnings.push('widget 缺少名稱，略過'); continue; }
            }
            blocks.push(blk);
        }
        return { ok: true, blocks, warnings };
    }

    // viewerFor：blocks 的 kind 對應到 viewer。不認得的 kind 退回 text。
    function viewerFor(kind) { return VIEWER[kind] || 'text'; }

    // interpret：{stdout, stderr, returncode} → 工具回傳值（給模型與對話顯示用）。
    function interpret(run, opts) {
        const o = opts || {};
        const r = run || {};
        if (r.returncode && r.returncode !== 0) {
            return { ok: false, error: '腳本執行失敗（returncode ' + r.returncode + '）', stderr: String(r.stderr || '').slice(0, 4000), template: o.template || null };
        }
        const parsed = parseBlocks(r.stdout);
        if (!parsed.ok) return { ok: false, error: parsed.error, stderr: String(r.stderr || '').slice(0, 4000), template: o.template || null };
        return {
            ok: true, template: o.template || null, blocks: parsed.blocks, warnings: parsed.warnings,
            viewers: parsed.blocks.map((b) => viewerFor(b.kind)),
            // 存檔詢問（L0 只回傳旗標；真正存檔在 L1）
            ask_save: parsed.blocks.length > 0,
        };
    }

    // resolveShowTerminal：是否要求開啟 bash 模擬終端機視窗。預設 false（2026-12-10 使用者要求：備援／pybridge／模板路徑預設靜默）。
    // 只有明確的布林 true 才算要求；字串 "true"、數字 1 一律視為 false（不猜）。
    function resolveShowTerminal(a) { return !!a && a.show_terminal === true; }

    // runPlan：不執行、只回傳「這次會走哪條路、會不會顯示終端機」。路徑只有一條（共用 runner），show_terminal 只決定顯示。
    function runPlan(a) {
        const showTerminal = resolveShowTerminal(a);
        return { path: 'shared_runner', showTerminal, opensTerminal: showTerminal, note: showTerminal ? '同一 runner 執行；結果另外回顯到終端機分頁（驗證模式）' : '同一 runner 執行；靜默（不開終端機）' };
    }

    // ===== 支援性檢查（emulator 不支援的 import 明確列出，不假成功）=====
    // Pyodide 內建的標準函式庫（本核心的模板只用這些；清單外的一律列為「未確認支援」）。
    const SUPPORTED_STDLIB = ['sys', 'json', 'csv', 'io', 'base64', 'html', 'ast', 'operator', 'math', 're', 'datetime', 'collections', 'itertools', 'functools', 'string', 'random', 'time', 'textwrap', 'decimal', 'fractions', 'statistics', 'heapq', 'bisect', 'copy', 'enum', 'dataclasses', 'typing', 'hashlib', 'struct', 'array', 'unicodedata'];
    // 明確不支援（給理由）。
    const UNSUPPORTED = {
        subprocess: '沒有子行程（Pyodide 不能開 shell）', socket: '沒有原始網路', ctypes: '沒有原生函式庫', multiprocessing: '沒有多行程', threading: 'Pyodide 無執行緒',
        tkinter: '沒有 GUI 工具包', urllib: '沒有網路（需透過 pybridge 的 fetch）', requests: '沒有網路（需透過 pybridge 的 fetch）', http: '沒有網路（需透過 pybridge）', ftplib: '沒有網路', smtplib: '沒有網路',
        numpy: '需要 Pyodide loadPackage（目前未載入）', pandas: '需要 Pyodide loadPackage（目前未載入）', matplotlib: '需要 Pyodide loadPackage（目前未載入）', PIL: '需要 micropip（目前未載入）',
    };
    // scanImports：找出腳本裡所有 import 的頂層模組名。
    function scanImports(script) {
        const mods = new Set();
        const re = /^\s*(?:import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)|from\s+([A-Za-z_][\w.]*)\s+import\b)/gm;
        let m;
        while ((m = re.exec(String(script || ''))) !== null) {
            const list = m[1] ? m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]) : [m[2]];
            for (const full of list) mods.add(full.split('.')[0]);
        }
        return Array.from(mods);
    }
    // supportReport：{supported:[…], unsupported:[{module, reason}]}。未知模組不猜，列為未確認。
    function supportReport(script) {
        const supported = [], unsupported = [];
        for (const mod of scanImports(script)) {
            if (UNSUPPORTED[mod]) unsupported.push({ module: mod, reason: UNSUPPORTED[mod] });
            else if (SUPPORTED_STDLIB.indexOf(mod) >= 0) supported.push(mod);
            else unsupported.push({ module: mod, reason: '未在已驗證支援清單內（未確認 emulator 能否執行）' });
        }
        return { supported, unsupported };
    }

    // transcript：驗證模式要顯示的文字（與結果同源，只是排版）。
    function transcript(name, run) {
        const r = run || {};
        return '$ python ' + String(name || 'script') + '  （同一 runner，顯示用）\r\n' + String(r.stdout || '') + (r.stderr ? '\n[stderr]\n' + String(r.stderr) : '') + '\n[exit ' + (r.returncode == null ? '?' : r.returncode) + ']\n';
    }

    // runTemplate：唯一的執行路徑。silent 與驗證模式都走這裡；visible 只決定要不要把 transcript 交給 sink 顯示。
    // opts：{ runner(script) → Promise<{stdout, stderr, returncode}>, visible: bool, sink(text) }
    // 回傳的結果物件與 visible 無關（兩種模式必須相同）。
    async function runTemplate(templateId, params, opts) {
        const o = opts || {};
        const built = buildScript(templateId, params);
        if (!built.ok) return { ok: false, error: '參數不合格：' + built.errors.join('；'), template: String(templateId) };
        const rep = supportReport(built.script);
        if (rep.unsupported.length) {
            return { ok: false, error: 'emulator 不支援（未執行）：' + rep.unsupported.map((u) => u.module + '（' + u.reason + '）').join('；'), template: built.template, unsupported: rep.unsupported };
        }
        if (typeof o.runner !== 'function') return { ok: false, error: '沒有 runner', template: built.template };
        let run;
        try { run = await o.runner(built.script); }
        catch (err) { return { ok: false, error: 'Python 執行失敗：' + String((err && err.message) || err), template: built.template }; }
        const res = interpret(run, { template: built.template });
        if (o.visible && typeof o.sink === "function") await o.sink(transcript(built.template + ".py", run));
        return res;
    }

    return {
        LIMITS, KINDS, MARK_BEGIN, MARK_END, templateIds, TEMPLATES: Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, { id: t.id, title: t.title, params: t.params }])),
        pickTemplate, validateParams, buildScript, parseBlocks, interpret, viewerFor, resolveShowTerminal, runPlan,
        scanImports, supportReport, transcript, runTemplate, SUPPORTED_STDLIB, UNSUPPORTED,
    };
});
