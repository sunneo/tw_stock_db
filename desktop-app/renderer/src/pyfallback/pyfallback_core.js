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
    function buildScript(templateId, params, glue) {
        const t = TEMPLATES[String(templateId)];
        if (!t) return { ok: false, errors: ['未知模板'] };
        const v = validateParams(templateId, params);
        if (!v.ok) return { ok: false, errors: v.errors };
        const b64 = utf8ToB64(JSON.stringify(params || {}));
        // glue（缺口銜接段，見下方「補缺口」）接在標頭之後、模板本體之前；沒有 glue 時與之前完全相同。
        const gluePart = glue && glue.code ? String(glue.code) + '\n' : '';
        const script = HEADER.replace('__B64__', b64) + gluePart + t.body + FOOTER;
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
        return { path: showTerminal ? "terminal_emulator" : "chat_echo", showTerminal, opensTerminal: showTerminal, note: showTerminal ? "在終端機 emulator 內實跑（驗證模式）；結果取自終端機輸出" : "靜默：不開終端機，結果與執行過程回顯在對話中" };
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

    // runTemplate：唯一的執行路徑（靜默與終端機驗證都走這裡）。
    // 2026-12-10 第三次修訂：沒有「不支援」出口。轉換器保證腳本可執行；runner 照常執行，
    // supportReport 找到的缺口（缺能力）只附在結果的 gaps 欄位當待補清單（當成 bug），不擋執行。
    // opts：{ runner(script) → Promise<{stdout, stderr, returncode}>, sink(text) → 顯示用（可省略）, mode: "chat" | "terminal" }
    // 結果物件只取決於 runner 的輸出，與 sink／mode 無關（顯示不影響結果）。
    async function runTemplate(templateId, params, opts) {
        const o = opts || {};
        const built = buildScript(templateId, params, o.glue);
        if (!built.ok) return { ok: false, error: "參數不合格：" + built.errors.join("；"), template: String(templateId) };
        // 剩下的缺口＝supportReport 找到、且沒有被已驗證的 glue 解決的模組（glue.resolves 列出的模組視為已銜接）
        const resolved = (o.glue && Array.isArray(o.glue.resolves)) ? o.glue.resolves : [];
        const gaps = supportReport(built.script).unsupported.filter((u) => resolved.indexOf(u.module) < 0);
        if (typeof o.runner !== "function") return { ok: false, error: "沒有 runner", template: built.template, gaps };
        let run;
        try { run = await o.runner(built.script); }
        catch (err) { return { ok: false, error: "Python 執行失敗：" + String((err && err.message) || err), template: built.template, gaps }; }
        const res = interpret(run, { template: built.template });
        if (gaps.length) res.gaps = gaps;
        if (typeof o.sink === "function") await o.sink(transcript(built.template + ".py", run));
        return res;
    }

    // ===== 補缺口（設計核心，2026-12-10；設計見 DESIGN.python-fallback-handler.md 第十一節）=====
    // 模板是「現成的結合零件」。模板有缺口（supportReport 的 gaps）時，不是死路、也不是靜默忽略，而是走封閉流程：
    //   1. planGapFill：每個缺口對應到一條既有路線（現成的 browser control、pyodide 套件…），或標為 ai_evaluate（交給 AI 評估）。
    //   2. buildGluePrompt／parseGlueReply：AI 只寫「銜接段 glue」，回覆必須是 JSON 物件（resolves、route、packages、code）。
    //   3. validateGlue：格式、禁用呼叫、import 與套件只能來自計畫中的路線，resolves 只能是計畫中的缺口。
    //   4. runTemplate({glue})：執行；只有 glue 解決的缺口才會從 gaps 移除（驗證通過才算）。
    //   5. makeProposal／toJsonl：驗證通過的 glue 可提議存成新模板（JSONL）；實際存檔要使用者同意，由宿主做。
    const GLUE_MAX_LINES = 60;
    const GLUE_FORBIDDEN = /\b(exec|eval|compile|__import__|globals|locals|breakpoint|input)\s*\(|\bos\.system\b|\bos\.popen\b|\bopen\s*\(\s*['"]\/|\bsubprocess\b/;
    // 缺口 → 既有路線。allow＝這條路線允許 import 的模組（不含標準函式庫，標準函式庫永遠允許）。
    const GAP_ROUTES = {
        urllib: { route: 'browser_control', api: 'fa_bridge.tool(tab_navigate／get_page_text)', allow: ['fa_bridge'] },
        requests: { route: 'browser_control', api: 'fa_bridge.tool(tab_navigate／get_page_text)', allow: ['fa_bridge'] },
        http: { route: 'browser_control', api: 'fa_bridge.tool(tab_navigate／get_page_text)', allow: ['fa_bridge'] },
        numpy: { route: 'pyodide_package', api: 'pyodide.loadPackage(numpy)', allow: ['numpy'], packages: ['numpy'] },
        pandas: { route: 'pyodide_package', api: 'pyodide.loadPackage(pandas)', allow: ['pandas'], packages: ['pandas'] },
        matplotlib: { route: 'pyodide_package', api: 'pyodide.loadPackage(matplotlib)', allow: ['matplotlib'], packages: ['matplotlib'] },
        PIL: { route: 'micropip', api: 'micropip.install(pillow)', allow: ['PIL'], packages: ['pillow'] },
    };
    // planGapFill：gaps（supportReport 的 unsupported）→ 計畫。沒有既有路線的一律 ai_evaluate。
    function planGapFill(gaps) {
        return (gaps || []).map((g) => {
            const r = GAP_ROUTES[g.module];
            if (r) return { module: g.module, action: 'use_existing', route: r.route, api: r.api, allow: r.allow.slice(), packages: (r.packages || []).slice(), reason: g.reason };
            return { module: g.module, action: 'ai_evaluate', route: 'ai_evaluate', api: null, allow: [], packages: [], reason: g.reason };
        });
    }
    // buildGluePrompt：給 AI 的提示（只要 JSON）。模板與參數固定，AI 不改模板本體。
    function buildGluePrompt(plan, templateId, params) {
        const gapLines = (plan || []).map((p) => '- ' + p.module + '：' + (p.action === 'use_existing' ? '既有路線 ' + p.route + '（' + p.api + '）' : '沒有既有路線，請評估能否用上面的路線銜接；不能就回 route:"none"') + '；原因：' + (p.reason || '—'));
        return [
            '你要替 Python 模板補一段「銜接程式」（glue）。模板是現成零件；你只寫缺口那一小段，其餘由模板負責。',
            '模板：' + String(templateId),
            '參數（JSON，不可改寫）：' + JSON.stringify(params || {}),
            '缺口：', gapLines.join('\n'),
            '只回傳一個 JSON 物件，欄位：resolves（字串陣列，本次解決的模組名）、route（路線名）、packages（字串陣列，要先載入的套件）、code（Python 銜接程式，最多 ' + GLUE_MAX_LINES + ' 行；不得 exec／eval／compile／open 絕對路徑／os.system／subprocess）。',
            '若現有路線接不起來，回傳 {"resolves":[],"route":"none","code":"","reason":"說明"}，不要硬寫。',
        ].join('\n');
    }
    // validateGlue：o 是 AI 回傳的物件；plan 是 planGapFill 的結果（有就用它檢查 resolves 與 import 範圍）。
    function validateGlue(o, plan) {
        const errors = [];
        if (!o || typeof o !== 'object') return { ok: false, errors: ['不是 JSON 物件'], none: false };
        if (o.route === 'none') return { ok: false, errors: ['AI 判定無法銜接：' + String(o.reason || '未說明')], none: true };
        const resolves = Array.isArray(o.resolves) ? o.resolves.map(String) : [];
        const packages = Array.isArray(o.packages) ? o.packages.map(String) : [];
        const code = typeof o.code === 'string' ? o.code : '';
        if (!resolves.length) errors.push('resolves 不可空');
        if (!code.trim()) errors.push('code 不可空');
        if (code.split('\n').length > GLUE_MAX_LINES) errors.push('code 超過 ' + GLUE_MAX_LINES + ' 行');
        const bad = code.match(GLUE_FORBIDDEN);
        if (bad) errors.push('code 含禁用呼叫：' + bad[0]);
        // 沒有 plan（makeProposal／fromJsonl）時，允許範圍＝所有既有路線（GAP_ROUTES），與計畫檢查一致。
        const routes = plan || Object.keys(GAP_ROUTES).map((k) => GAP_ROUTES[k]);
        const allow = new Set(SUPPORTED_STDLIB.concat(...routes.map((p) => p.allow || [])));
        for (const mod of scanImports(code)) if (!allow.has(mod)) errors.push('import 不在計畫允許的範圍：' + mod);
        if (plan) {
            const pkgOk = new Set((plan || []).reduce((acc, p) => acc.concat(p.packages || []), []));
            for (const pk of packages) if (!pkgOk.has(pk)) errors.push('套件不在計畫中：' + pk);
            for (const r of resolves) if (!plan.some((p) => p.module === r)) errors.push('resolves 含非缺口模組：' + r);
        }
        return { ok: errors.length === 0, errors, none: false, glue: { resolves, route: String(o.route || ''), packages, code } };
    }
    // parseGlueReply：從 AI 回覆取出第一個 JSON 物件並驗證。
    function parseGlueReply(text, plan) {
        const m = /\{[\s\S]*\}/.exec(String(text || ''));
        if (!m) return { ok: false, errors: ['回覆裡沒有 JSON 物件'], none: false };
        let o;
        try { o = JSON.parse(m[0]); } catch (err) { return { ok: false, errors: ['JSON 解析失敗：' + String((err && err.message) || err)], none: false }; }
        return validateGlue(o, plan);
    }
    // makeProposal：驗證通過的 glue → 新模板的提議（需要使用者同意才存）。id＝基底模板＋缺口名稱。
    function makeProposal(baseTemplateId, glue) {
        const base = TEMPLATES[String(baseTemplateId)];
        if (!base) return { ok: false, errors: ['未知基底模板'] };
        const v = validateGlue({ resolves: glue.resolves, route: glue.route, packages: glue.packages, code: glue.code });
        if (!v.ok) return { ok: false, errors: v.errors };
        const id = base.id + '+' + glue.resolves.join('+').replace(/[^A-Za-z0-9_+]/g, '_');
        const tpl = { id, title: base.title + '（銜接：' + glue.resolves.join('、') + '）', keywords: base.keywords.slice(), params: base.params, base: base.id, glue: v.glue };
        return { ok: true, status: 'proposed', requires_user_consent: true, id, template: tpl, jsonl: toJsonl(tpl) };
    }
    // toJsonl／fromJsonl：模板庫格式（每行一個 JSON 物件）：header、base、glue 三種 kind。
    function toJsonl(tpl) {
        return [
            JSON.stringify({ kind: 'header', id: tpl.id, title: tpl.title, keywords: tpl.keywords, params: tpl.params }),
            JSON.stringify({ kind: 'base', template: tpl.base }),
            JSON.stringify(Object.assign({ kind: 'glue' }, tpl.glue)),
        ].join('\n') + '\n';
    }
    function fromJsonl(text) {
        const lines = String(text || '').split('\n').filter((l) => l.trim());
        const byKind = {};
        for (const l of lines) {
            let o; try { o = JSON.parse(l); } catch (err) { return { ok: false, errors: ['JSONL 行解析失敗'] }; }
            if (!o || !o.kind) return { ok: false, errors: ['缺少 kind'] };
            byKind[o.kind] = o;
        }
        if (!byKind.header || !byKind.base || !byKind.glue) return { ok: false, errors: ['缺少 header／base／glue 其中一行'] };
        const glue = { resolves: byKind.glue.resolves, route: byKind.glue.route, packages: byKind.glue.packages, code: byKind.glue.code };
        const v = validateGlue({ resolves: glue.resolves, route: glue.route, packages: glue.packages, code: glue.code });
        if (!v.ok) return { ok: false, errors: v.errors };
        return { ok: true, template: { id: byKind.header.id, title: byKind.header.title, keywords: byKind.header.keywords, params: byKind.header.params, base: byKind.base.template, glue: v.glue } };
    }

    return {
        LIMITS, KINDS, MARK_BEGIN, MARK_END, templateIds, TEMPLATES: Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, { id: t.id, title: t.title, params: t.params }])),
        GLUE_MAX_LINES, GLUE_FORBIDDEN, GAP_ROUTES, planGapFill, buildGluePrompt, validateGlue, parseGlueReply, makeProposal, toJsonl, fromJsonl,
        pickTemplate, validateParams, buildScript, parseBlocks, interpret, viewerFor, resolveShowTerminal, runPlan,
        scanImports, supportReport, transcript, runTemplate, SUPPORTED_STDLIB, UNSUPPORTED,
    };
});
