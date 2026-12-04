// 專案接手核心（純函式，無 DOM／無磁碟）：交接檔探索、待辦對帳分類、設計索引解析與驗證、
// 索引完整性比對、靜態分析候選（沒寫完／沒用到／安全性）、審查報告排序。
// 走訪與讀檔在呼叫端做；這裡只吃資料、回資料。UMD。
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./review_rules.json'));
    else root.FaProjectHandoff = factory(root.FaReviewRules || {});
})(typeof self !== 'undefined' ? self : this, function (RULES_IN) {
    'use strict';
    const RULES = Array.isArray(RULES_IN.rules) ? RULES_IN : (RULES_IN.default || RULES_IN);

    // ───── 交接類檔案 ─────
    // 不分大小寫；DESIGN-INDEX 的變體：DESIGN-INDEX、DESIGN_INDEX、DESIGN.INDEX、DESIGNINDEX。
    const HANDOFF_PATTERNS = [
        { kind: 'handoff', re: /^handoff[^/]*\.md$/i },
        { kind: 'todo', re: /^todo[^/]*\.md$/i },
        { kind: 'harness', re: /^harness\.md$/i },
        { kind: 'claude', re: /^claude\.md$/i },
        { kind: 'design-index', re: /^design[-_.]?index[^/]*\.md$/i },
        { kind: 'design', re: /^design[^/]*\.md$/i },
    ];
    const HANDOFF_DIRS = ['', 'docs'];
    const KIND_ORDER = { 'design-index': 0, handoff: 1, todo: 2, harness: 3, claude: 4, design: 5 };

    function baseName(rel) { const s = String(rel || '').replace(/\\/g, '/'); return s.slice(s.lastIndexOf('/') + 1); }
    function dirOf(rel) { const s = String(rel || '').replace(/\\/g, '/'); const i = s.lastIndexOf('/'); return i < 0 ? '' : s.slice(0, i); }
    function classifyHandoff(rel) {
        const d = dirOf(rel), b = baseName(rel);
        if (!HANDOFF_DIRS.includes(d.toLowerCase())) return null;
        for (const p of HANDOFF_PATTERNS) if (p.re.test(b)) return p.kind;
        return null;
    }
    // entries：[{rel, type:'file'|'directory', mtime?, size?}]。回傳：依 kind 順序、同類依 mtime 新到舊。
    function findHandoffDocs(entries) {
        const out = [];
        for (const e of entries || []) {
            if (!e || e.type !== 'file') continue;
            const kind = classifyHandoff(e.rel);
            if (kind) out.push({ rel: String(e.rel).replace(/\\/g, '/'), kind, mtime: Number(e.mtime) || 0, size: Number(e.size) || 0 });
        }
        out.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (b.mtime - a.mtime) || a.rel.localeCompare(b.rel));
        return out;
    }
    // 摘要：開頭幾行＋待辦段落（標題含 待辦／TODO／下一步／進度／狀態 的段落），總字數上限 budgetChars。
    function excerptDoc(text, budgetChars) {
        const s = String(text == null ? '' : text).replace(/\r\n/g, '\n');
        const budget = Math.max(200, Math.floor(Number(budgetChars) || 1200));
        const lines = s.split('\n');
        const head = lines.slice(0, 12).join('\n');
        const todoStart = lines.findIndex((l) => /^#{1,6}\s.*(待辦|TODO|下一步|進度|狀態|Todo|Next)/i.test(l));
        let todo = '';
        if (todoStart >= 0) {
            const body = [];
            for (let i = todoStart; i < lines.length; i++) { if (i > todoStart && /^#{1,3}\s/.test(lines[i])) break; body.push(lines[i]); }
            todo = body.join('\n');
        }
        let out = head + (todo && todo !== head ? '\n…\n' + todo : '');
        const truncated = out.length > budget;
        if (truncated) out = out.slice(0, budget) + '…';
        return { text: out, truncated, totalChars: s.length };
    }

    // ───── 待辦項目 ─────
    // 解析「1. xxx」或「- [ ] xxx」；只看在「待辦／TODO／待做」相關標題底下的項目（沒有標題就整份看）。
    function parseTodos(md) {
        const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
        // 文件有待辦標題時只取標題底下的項目；沒有待辦標題才整份看
        const hasSection = lines.some((l) => /^#{1,6}\s/.test(l) && /(待辦|TODO|待做|Todo)/i.test(l));
        let inSection = false; const items = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (/^#{1,6}\s/.test(l)) { inSection = /(待辦|TODO|待做|Todo)/i.test(l); continue; }
            const m = l.match(/^\s*(?:(\d+)\.\s+|[-*]\s+\[([ xX])\]\s+)(.+)$/);
            if (!m) continue;
            if (hasSection && !inSection) continue;
            items.push({ n: m[1] ? Number(m[1]) : items.length + 1, text: m[3].trim(), checked: m[2] ? /x/i.test(m[2]) : null, line: i + 1 });
        }
        return items;
    }

    // 對帳分類。證據由呼叫端提供（程式取得，不是模型猜的）：
    //   hits：程式位置命中（[{file,line}]）；testsOk：相關測試結果（true／false／null＝沒有相關測試）；
    //   uncommitted：相關檔案有未提交改動；markers：沒寫完的標記數；docMismatch：文件描述與程式不符的原因（字串）或 null。
    // 規則：找不到程式＝未開始；文件描述不符＝對不上；有程式但測試失敗、有未提交改動或有沒寫完標記＝做一半；其餘＝已完成。
    function classifyTodo(ev) {
        const e = ev || {};
        const hits = Array.isArray(e.hits) ? e.hits : [];
        const evidence = hits.map((h) => h.file + ':' + h.line);
        if (!hits.length) return { status: 'notStarted', evidence: ['找不到對應程式'] };
        if (e.docMismatch) return { status: 'mismatch', evidence: [...evidence, String(e.docMismatch)] };
        const partial = [];
        if (e.testsOk === false) partial.push('相關測試失敗');
        if (e.uncommitted) partial.push('有未提交改動');
        if (Number(e.markers) > 0) partial.push('有 ' + Number(e.markers) + ' 個沒寫完的標記');
        if (partial.length) return { status: 'partial', evidence: [...evidence, ...partial] };
        return { status: 'done', evidence: [...evidence, e.testsOk === true ? '相關測試通過' : '沒有相關測試'] };
    }

    // ───── 設計索引 ─────
    // 解析格式：表格列「| 功能 | 檔案:行 或 檔案:函式 | 說明 |」或項目「- 功能 → 檔案:行 — 說明」。
    function parseDesignIndex(md) {
        const out = [];
        for (const raw of String(md || '').replace(/\r\n/g, '\n').split('\n')) {
            let feature = null, loc = null, desc = '';
            let m = raw.match(/^\s*\|\s*([^|]+?)\s*\|\s*`?([^|`]+?)`?\s*\|\s*([^|]*?)\s*\|?\s*$/);
            if (m && !/^[-:\s]+$/.test(m[2]) && !/位置|檔案|file/i.test(m[1]) === true) { feature = m[1]; loc = m[2]; desc = m[3]; }
            if (!feature) { m = raw.match(/^\s*[-*]\s+(.+?)\s*(?:→|->)\s*`?([^\s`]+(?::[^\s`]+)?)`?\s*(?:—|--|-)?\s*(.*)$/); if (m) { feature = m[1]; loc = m[2]; desc = m[3] || ''; } }
            if (!feature) continue;
            const lm = loc.match(/^(.+?\.[a-zA-Z0-9]+)(?::(\d+)|:([A-Za-z_$][\w$]*))?$/);
            if (!lm) continue;
            out.push({ feature: feature.trim(), file: lm[1].replace(/\\/g, '/'), line: lm[2] ? Number(lm[2]) : null, symbol: lm[3] || null, desc: desc.trim() });
        }
        return out;
    }
    // 驗證：files＝{rel: text}。回傳每條 {entry, ok, reason}。
    // 檔案不在 → missing_file；有 symbol 但檔內沒有其宣告 → missing_symbol；有行號但超過檔案行數 → stale_line。
    function validateDesignEntries(entries, files) {
        return (entries || []).map((en) => {
            const text = files && Object.prototype.hasOwnProperty.call(files, en.file) ? files[en.file] : null;
            if (text == null) return { entry: en, ok: false, reason: 'missing_file' };
            if (en.symbol) {
                const re = new RegExp('(function\\s+|const\\s+|let\\s+|var\\s+|class\\s+|\\b)' + en.symbol.replace(/\$/g, '\\$') + '\\s*[(=:{]');
                if (!re.test(text)) return { entry: en, ok: false, reason: 'missing_symbol' };
            }
            if (en.line != null && en.line > String(text).split('\n').length) return { entry: en, ok: false, reason: 'stale_line' };
            return { entry: en, ok: true, reason: null };
        });
    }
    // 設計索引檔名變體（不分大小寫）；DESIGN*.md 另外看。
    function designIndexName(rel) { return classifyHandoff(rel) === 'design-index'; }
    // 產生設計索引 markdown：items＝[{feature, file, line, symbol, desc}]，附產生時間與人工未確認標記。
    function buildDesignIndexMd(items, generatedAt) {
        const lines = ['# DESIGN-INDEX（功能 → 程式位置）', '', '> 由專案索引自動產生，未經人工確認。產生時間：' + (generatedAt || 'unknown'), ''];
        const groups = new Map();
        for (const it of items || []) { const g = dirOf(it.file) || '(根目錄)'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
        for (const [g, arr] of Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
            lines.push('## ' + g, '', '| 功能 | 位置 | 說明 |', '| --- | --- | --- |');
            for (const it of arr) {
                const loc = it.file + (it.symbol ? ':' + it.symbol : it.line ? ':' + it.line : '');
                lines.push('| ' + String(it.feature).replace(/\|/g, '\\|') + ' | `' + loc + '` | ' + String(it.desc || '').replace(/\|/g, '\\|') + ' |');
            }
            lines.push('');
        }
        return lines.join('\n');
    }

    // ───── 索引完整性（磁碟 vs 索引快照）─────
    // index：{rel: {size, mtime, hash?}}；disk：{rel: {size, mtime, hash?}}。
    // 回傳 changed（大小／時間／雜湊不同）、deleted（索引有、磁碟沒有）、added（磁碟有、索引沒有）、rebuildBatches（需重建的批次編號）。
    function indexIntegrity(index, disk, batchOf) {
        const changed = [], deleted = [], added = [];
        for (const rel of Object.keys(index || {})) {
            const d = disk && disk[rel];
            if (!d) { deleted.push(rel); continue; }
            const i = index[rel];
            const differ = (i.hash && d.hash) ? i.hash !== d.hash : (i.size !== d.size || i.mtime !== d.mtime);
            if (differ) changed.push(rel);
        }
        for (const rel of Object.keys(disk || {})) if (!(index && index[rel])) added.push(rel);
        const batches = new Set();
        const bo = typeof batchOf === 'function' ? batchOf : () => 0;
        for (const rel of [...changed, ...deleted, ...added]) batches.add(bo(rel));
        return { changed: changed.sort(), deleted: deleted.sort(), added: added.sort(), rebuildBatches: Array.from(batches).sort((a, b) => a - b) };
    }

    // ───── 靜態分析（沒寫完／沒用到／安全性）─────
    // files：[{rel, text}]。規則來自 review_rules.json；只產生「候選」，判斷由呼叫端（或 AI）做。
    // 每個候選：{file, line, category, rule, reason, confidence, objective}。objective＝有客觀證據（規則命中）。
    function ruleExcluded(rel) {
        const r = String(rel || '').replace(/\\/g, '/');
        return RULES.exclude ? RULES.exclude.some((p) => new RegExp(p).test(r)) : false;
    }
    function scanRules(files) {
        const out = [];
        for (const f of files || []) {
            if (ruleExcluded(f.rel)) continue;
            const lines = String(f.text || '').split('\n');
            for (const rule of RULES.rules) {
                if (rule.languages && !rule.languages.some((x) => new RegExp(x).test(f.rel))) continue;
                const re = new RegExp(rule.pattern, rule.flags || '');
                lines.forEach((line, i) => {
                    if (!re.test(line)) return;
                    if (rule.skipIfMatches && new RegExp(rule.skipIfMatches).test(line)) return;
                    out.push({ file: f.rel, line: i + 1, category: rule.category, rule: rule.id, reason: rule.reason, confidence: rule.confidence || 'medium', objective: true });
                });
            }
        }
        return out;
    }
    // 沒用到的宣告：宣告的識別字在整個專案文字裡只出現一次（宣告本身），且不是進入點、匯出、測試檔。
    function unusedDeclarations(files) {
        const decls = [];
        const declRe = /^\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/;
        const all = (files || []).filter((f) => !ruleExcluded(f.rel));
        for (const f of all) {
            if (/\.test\.|_test\.|\/tests?\//.test(f.rel)) continue;
            String(f.text || '').split('\n').forEach((line, i) => {
                const m = line.match(declRe);
                if (m && !/^\s*export\s/.test(line)) decls.push({ file: f.rel, line: i + 1, name: m[1] });
            });
        }
        // 一次計出每個識別字的出現次數（最長的 [\w$] 連續字串）：等同「前後都不是 [\w$]」的邊界比對，但不必對每個宣告掃全文
        const counts = new Map();
        // 字串字面值先去掉：require('fs') 裡的 fs 不算引用（否則未用的匯入永遠被「引用」）
        for (const f of all) for (const w of String(f.text || '').replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, ' ').match(/[\w$]+/g) || []) counts.set(w, (counts.get(w) || 0) + 1);
        const out = [];
        for (const d of decls) {
            if (RULES.entryNames && RULES.entryNames.includes(d.name)) continue;
            const count = counts.get(d.name) || 0;
            if (count <= 1) out.push({ file: d.file, line: d.line, category: '沒用到', rule: 'unused-declaration', reason: '宣告的「' + d.name + '」在專案裡沒有其他引用', confidence: 'medium', objective: true });
        }
        return out;
    }

    // ───── 審查報告 ─────
    const SEVERITY = { '嚴重': 0, '重要': 1, '小問題': 2 };
    // 客觀證據與 AI 判斷分開：只有 objective 且有證據的才能標「確定」；AI 判斷沒有證據就只能是「待確認」。
    function reviewReport(findings) {
        const rows = (findings || []).map((f) => {
            const verdict = f.verdict || null; // 'yes' | 'no' | 'unsure' | null（AI 判斷；沒有就是 null）
            let status;
            if (verdict === 'no') status = '排除';
            else if (f.objective && (verdict === 'yes' || verdict === null)) status = '確定';
            else status = '待確認';
            return Object.assign({}, f, { status, severity: f.severity || (f.category === '安全性' ? '嚴重' : f.category === '沒用到' ? '小問題' : '重要') });
        }).filter((r) => r.status !== '排除');
        rows.sort((a, b) => (SEVERITY[a.severity] - SEVERITY[b.severity]) || a.file.localeCompare(b.file) || (a.line - b.line));
        return { total: rows.length, confirmed: rows.filter((r) => r.status === '確定').length, pending: rows.filter((r) => r.status === '待確認').length, rows };
    }

    return {
        HANDOFF_PATTERNS, classifyHandoff, findHandoffDocs, excerptDoc, parseTodos, classifyTodo,
        parseDesignIndex, validateDesignEntries, designIndexName, buildDesignIndexMd,
        indexIntegrity, scanRules, unusedDeclarations, reviewReport,
    };
});
