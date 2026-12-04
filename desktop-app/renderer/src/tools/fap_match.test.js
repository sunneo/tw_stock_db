'use strict';
// 回歸測試（2026-12-04）：主對話沒配到領域時，request_additional_tools 用「列出資料夾／看專案有什麼／接手專案」比對，
// 要能選到 fap_list_files 與 repo_map（原本選不到：索引只收前 40 個詞，且描述沒有使用者會說的詞）。
// 另外驗 fap_list_files 的 depth 樹狀輸出（用暫存資料夾，不碰真磁碟）。
// 執行：node renderer/src/tools/fap_match.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./compact_index.js');
global.FaFapOverview = require('./fap_overview_core.js');
const fa = fs.readFileSync(path.join(__dirname, '../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n'); // Windows 檢出是 CRLF，抽取方法時以 LF 為準

// 取出 registerOptional('名稱', '描述') 的真描述字串（字面值，含 【】）
function desc(name) {
    const m = fa.match(new RegExp("registerOptional\\('" + name + "',\\s*\\n\\s*'((?:[^'\\\\\\n]|\\\\.)*)'"));
    assert.ok(m, '找不到 ' + name + ' 的描述');
    return m[1];
}
const catalog = {
    files: { label: '檔案與資料夾', tools: {
        list_file_access_points: desc('list_file_access_points'),
        fap_list_files: desc('fap_list_files'),
        fap_find_file: desc('fap_find_file'),
        fap_read_file: desc('fap_read_file'),
        repo_map: desc('repo_map'),
    } },
    deck: { label: '簡報', tools: { render_deck: '把描述轉成簡報（投影片），可指定主題與頁數。回傳檔案。', edit_deck: '修改既有簡報的某一頁或樣式。' } },
    docs: { label: '文件與 PDF', tools: { merge_pdf: '合併多份 PDF 檔成一份。', pdf_extract_text: '從 PDF 擷取文字。' } },
};
const ix = C.build(catalog, { core: [] });

let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok - ' + name); }

t('英文「列出資料夾與檔案」類描述：選到 fap_list_files（有把握）', () => {
    const sel = C.select(ix, 'List all files and directories recursively', {});
    assert.strictEqual(sel.confident, true, JSON.stringify(sel.candidates));
    assert.strictEqual(sel.candidates[0].name, 'fap_list_files');
});
t('「看專案有什麼」：選到 repo_map（有把握）', () => {
    const sel = C.select(ix, '看專案有什麼', {});
    assert.strictEqual(sel.candidates[0].name, 'repo_map', JSON.stringify(sel.candidates));
    assert.strictEqual(sel.confident, true);
});
t('「接手專案，看懂專案結構」：repo_map 排第一', () => {
    const sel = C.select(ix, '接手專案，看懂專案結構', {});
    assert.strictEqual(sel.candidates[0].name, 'repo_map', JSON.stringify(sel.candidates));
});
t('「看一下這個資料夾有什麼」：fap_list_files 進前兩名', () => {
    const sel = C.select(ix, '看一下這個資料夾有什麼', {});
    assert.ok(sel.candidates.slice(0, 2).some((c) => c.name === 'fap_list_files'), JSON.stringify(sel.candidates));
});
t('「列出資料夾結構」：fap_list_files 排第一', () => {
    const sel = C.select(ix, '列出資料夾結構', {});
    assert.strictEqual(sel.candidates[0].name, 'fap_list_files', JSON.stringify(sel.candidates));
});
t('【】裡的使用者用語不會被 summary 顯示出來（只進關鍵詞）', () => {
    const e = ix.tools.repo_map;
    assert.ok(!e.summary.includes('【'), e.summary);
    assert.ok(e.keywords.includes('專案') || e.keywords.some((k) => k === '看專'), JSON.stringify(e.keywords));
});

// depth 樹狀輸出：摘要的計數與截斷（用真的暫存資料夾與 fs 包的 handle）
function fsHandle(p) {
    return {
        kind: 'directory',
        async *entries() {
            for (const d of fs.readdirSync(p, { withFileTypes: true })) {
                const c = path.join(p, d.name);
                yield [d.name, d.isDirectory() ? fsHandle(c) : { kind: 'file', getFile: async () => ({ size: fs.statSync(c).size, lastModified: 0 }) }];
            }
        },
    };
}
const src = fa.slice(fa.indexOf('    async _fapListFiles(ref, opts = {}) {'));
const body = src.slice(0, src.indexOf('\n    }\n') + 6);
const listFiles = new Function('return async function ' + body.replace(/^\s*async _fapListFiles\(/, '_fapListFiles(').trim().replace(/^_fapListFiles/, '_fapListFiles'))();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fap-list-'));
fs.mkdirSync(path.join(tmp, 'src', 'lib', 'deep'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'node_modules', 'x'), { recursive: true });
fs.mkdirSync(path.join(tmp, '.claude', 'worktrees', 'w1'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'README.md'), 'hi');
fs.writeFileSync(path.join(tmp, 'src', 'a.js'), '1');
fs.writeFileSync(path.join(tmp, 'src', 'lib', 'b.js'), '2');
fs.writeFileSync(path.join(tmp, 'src', 'lib', 'deep', 'c.ts'), '3');
fs.writeFileSync(path.join(tmp, 'node_modules', 'x', 'bad.js'), '4');
// _fapListFiles 現在會附交接檔概要（_handoffOverview／_fapDirIo），假的 self 也要有這兩個方法（從原始碼抽出）
globalThis.FaProjectHandoff = require('./project_handoff_core.js');
const extractMethod = (name) => {
    const i = fa.search(new RegExp('^    (async )?' + name + '\\(', 'm'));
    const j = fa.indexOf('\n    }\n', i);
    const t = fa.slice(i, j + 6).trim();
    return new Function('return ' + (/^async\s/.test(t) ? 'async ' : '') + 'function ' + t.replace(/^async\s+/, ''))();
};
const self = { _resolveFapDirectory: async () => ({ rec: { label: 'proj' }, dirHandle: fsHandle(tmp), path: '' }), _getAdaptiveContentBudgetChars: () => 1200 };
self._fapDirIo = extractMethod('_fapDirIo');
self._handoffOverview = extractMethod('_handoffOverview');
const run = (opts) => listFiles.call(self, 'fap:proj', opts);

(async () => {
    const flat = await run({});
    t('depth 預設 1：仍回傳原本的 entries，且略過 node_modules 與 .claude/worktrees', () => {
        assert.strictEqual(flat.depth, 1);
        const names = flat.entries.map((e) => e.name);
        assert.ok(names.includes('src') && names.includes('README.md'), JSON.stringify(names));
        assert.ok(!names.includes('node_modules'), JSON.stringify(names));
        // 只略過 .claude/worktrees，不是整個 .claude
        assert.ok(names.includes('.claude'), JSON.stringify(names));
    });
    const tree = await run({ depth: 2 });
    t('depth 2：回傳樹狀摘要，第二層算出檔案數，第三層標「更深層未展開」', () => {
        assert.ok(tree.tree.includes('src/（1 個檔案、1 個子資料夾）'), tree.tree);
        assert.ok(tree.tree.includes('lib/（1 個檔案、1 個子資料夾；更深層未展開）'), tree.tree);
        assert.ok(!tree.tree.includes('deep/'), tree.tree);
        assert.ok(!tree.tree.includes('node_modules'), tree.tree);
    });
    const all = await run({ depth: 3, includeSkipped: true });
    t('include_skipped：node_modules 與 .claude 才出現', () => {
        assert.ok(all.tree.includes('node_modules/'), all.tree);
    });
    const capped = await run({ depth: 99 });
    t('depth 有上限 6', () => { assert.strictEqual(capped.depth, 6); });
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); });
