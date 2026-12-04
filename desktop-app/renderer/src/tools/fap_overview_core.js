// File Access Point 目錄概覽的純函式（無 DOM；UMD）。
// 給 fap_list_files（depth）與 fap_find_file（萬用字元列全部、預設略過雜訊目錄）共用。
// 走訪（讀磁碟）在 floating-assistant.js 做；這裡只做「略過哪些」「怎麼摘要」「專案說明檔挑哪些」「開頭截取」。
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaFapOverview = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // 預設略過：版本庫、套件目錄、建置輸出、快取。名稱完全相符就略過。
    const SKIP_NAMES = new Set([
        '.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '__pycache__',
        '.venv', 'venv', '.cache', 'coverage', 'target', '.gradle', '.idea', '.vscode',
        '.pytest_cache', '.mypy_cache', '.tox', '.parcel-cache', '.turbo',
    ]);
    // 以相對路徑（從存取點根算起、用 / 分隔）前綴略過：AI 工具的工作樹副本會讓搜尋結果全是重複雜訊。
    const SKIP_REL_PREFIXES = ['.claude/worktrees'];

    // 專案說明與設定檔（只看存取點根目錄）。順序就是回傳順序。
    const PROJECT_DOCS = [
        'README.md', 'README.rst', 'README.txt', 'README', 'CLAUDE.md', 'AGENTS.md',
        'package.json', 'requirements.txt', 'pyproject.toml', 'setup.py', 'setup.cfg',
        'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'CMakeLists.txt', 'composer.json',
        'Gemfile', 'Makefile', 'Dockerfile', 'docker-compose.yml',
    ];

    function normRel(p) { return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, ''); }

    // 要不要略過這個項目。name＝單一段名稱；relPath＝從存取點根算起的完整相對路徑（可省略，只比名稱）。
    function shouldSkip(name, relPath) {
        if (SKIP_NAMES.has(String(name || ''))) return true;
        const rp = normRel(relPath || name);
        return SKIP_REL_PREFIXES.some((p) => rp === p || rp.indexOf(p + '/') === 0);
    }

    // 萬用：空字串、*、.、**、*.* 都代表「列全部」（回 true）。
    function isMatchAll(query) {
        const q = String(query == null ? '' : query).trim();
        return q === '' || q === '*' || q === '.' || q === '**' || q === '*.*';
    }

    // entries＝[{rel:'src/a.js', type:'file'|'directory'}]（rel 從概覽起點算、用 /）。
    // 回傳 { lines, text, totalFiles, totalDirs, exts, truncated }。
    // depth＝顯示到第幾層（1＝只列第一層資料夾）；更深的檔案併入上層的計數，不逐一列。
    // maxLines＝行數上限，超過就截斷並寫明剩幾行沒列。
    function summarize(entries, opts) {
        const o = opts || {};
        const depth = Math.max(1, Math.floor(Number(o.depth) || 3));
        const maxLines = Math.max(10, Math.floor(Number(o.maxLines) || 200));
        const dirs = new Map(); // 相對路徑 → { files, dirs }（直接子項數）
        const ensure = (p) => { if (!dirs.has(p)) dirs.set(p, { files: 0, dirs: 0 }); return dirs.get(p); };
        ensure('');
        let totalFiles = 0, totalDirs = 0;
        const extCount = new Map();
        for (const e of (entries || [])) {
            const rel = normRel(e && e.rel);
            if (!rel) continue;
            const parts = rel.split('/');
            for (let i = 1; i < parts.length; i++) ensure(parts.slice(0, i).join('/'));
            const parent = parts.slice(0, -1).join('/');
            if (e.type === 'directory') { ensure(rel); ensure(parent).dirs++; totalDirs++; }
            else {
                ensure(parent).files++; totalFiles++;
                const dot = parts[parts.length - 1].lastIndexOf('.');
                const ext = dot > 0 ? parts[parts.length - 1].slice(dot).toLowerCase() : '(無副檔名)';
                extCount.set(ext, (extCount.get(ext) || 0) + 1);
            }
        }
        const exts = Array.from(extCount.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ext, count]) => ({ ext, count }));

        const rootInfo = dirs.get('');
        const all = [`（存取點根目錄）：${rootInfo.files} 個檔案、${rootInfo.dirs} 個子資料夾`];
        const keys = Array.from(dirs.keys()).filter((k) => k !== '' && k.split('/').length <= depth).sort();
        for (const k of keys) {
            const info = dirs.get(k);
            const segs = k.split('/');
            const indent = '  '.repeat(segs.length - 1);
            const deeper = info.dirs > 0 && segs.length === depth;
            const counts = `${info.files} 個檔案` + (info.dirs ? `、${info.dirs} 個子資料夾` : '');
            all.push(`${indent}${segs[segs.length - 1]}/（${counts}${deeper ? '；更深層未展開' : ''}）`);
        }
        let truncated = false;
        let lines = all;
        if (all.length > maxLines) {
            truncated = true;
            lines = all.slice(0, maxLines - 1);
            lines.push(`…（還有 ${all.length - (maxLines - 1)} 行沒列：縮小 depth，或用 fap_list_files 的 ref 指定子資料夾）`);
        }
        return { lines, text: lines.join('\n'), totalFiles, totalDirs, exts, truncated };
    }

    // 從存取點根目錄的檔名清單挑出專案說明／設定檔，依 PROJECT_DOCS 的順序回傳（大小寫不敏感，回傳實際檔名）。
    function pickDocs(rootNames) {
        const byLower = new Map();
        for (const n of (rootNames || [])) byLower.set(String(n).toLowerCase(), String(n));
        const out = [];
        for (const d of PROJECT_DOCS) { const hit = byLower.get(d.toLowerCase()); if (hit) out.push(hit); }
        return out;
    }

    // 開頭截取：最多 maxChars 字元與 maxLines 行；回傳 { text, truncated, totalChars }。
    function headOf(text, maxChars, maxLines) {
        const s = String(text == null ? '' : text);
        const mc = Math.max(200, Math.floor(Number(maxChars) || 2500));
        const ml = Math.max(5, Math.floor(Number(maxLines) || 60));
        let out = s.split(/\r?\n/).slice(0, ml).join('\n');
        let truncated = out.length < s.length && s.length > 0;
        if (out.length > mc) { out = out.slice(0, mc); truncated = true; }
        return { text: out, truncated, totalChars: s.length };
    }

    return { SKIP_NAMES, SKIP_REL_PREFIXES, PROJECT_DOCS, shouldSkip, isMatchAll, summarize, pickDocs, headOf };
});
