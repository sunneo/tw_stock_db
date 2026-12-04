'use strict';
// 交接檔概要接線測試（2026-12-04）：repo_map status／tree 與 fap_list_files 共用 _handoffOverview。
// 用假的目錄控制代碼（只含 entries／getFileHandle／getDirectoryHandle）驗證：交接檔排最前、有摘要、沒有交接檔就不附、docs/ 不存在不出錯。
// 執行：node renderer/src/tools/handoff_overview_wiring.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

globalThis.FaProjectHandoff = require('./project_handoff_core.js');
const fa = fs.readFileSync(path.join(__dirname, '../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');

// 與 fap_takeover_wiring.test.js 同一做法：從原始碼抽出一個方法
function extract(name) {
    const m = fa.match(new RegExp('^    (async )?' + name + '\\(', 'm'));
    assert.ok(m, '找不到方法 ' + name);
    const i = m.index;
    const j = fa.indexOf('\n    }\n', i);
    const t = fa.slice(i, j + 6).trim();
    const isAsync = /^async\s/.test(t);
    const s = t.replace(/^async\s+/, '');
    return new Function('return ' + (isAsync ? 'async ' : '') + 'function ' + s)();
}

// 假目錄：tree = { 名稱: 字串(檔案內容) | 物件(子資料夾) }
function fakeDir(tree) {
    const handle = (node) => ({
        kind: typeof node === 'string' ? 'file' : 'directory',
        async *entries() { for (const k of Object.keys(node)) yield [k, handle(node[k])]; },
        async getFileHandle(name) {
            if (typeof node[name] !== 'string') { const e = new Error('nf'); e.name = 'NotFoundError'; throw e; }
            return { async getFile() { return { async text() { return node[name]; } }; } };
        },
        async getDirectoryHandle(name) {
            if (!node[name] || typeof node[name] !== 'object') { const e = new Error('nf'); e.name = 'NotFoundError'; throw e; }
            return handle(node[name]);
        },
    });
    return handle(tree);
}

const ctx = { _getAdaptiveContentBudgetChars: () => 1200 };
const overview = extract('_handoffOverview');
const dirIo = extract('_fapDirIo');
const handoffOf = (tree) => overview.call(ctx, dirIo.call(ctx, fakeDir(tree)));

let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log('ok - ' + name); }

(async () => {
    await t('交接檔排最前、附摘要、docs/ 的檔也找得到', async () => {
        const r = await handoffOf({
            'README.md': '# 專案',
            'HANDOFF.md': '# 交接\n狀態：做到一半\n## 待辦\n- [ ] 第 2 項',
            'docs': { 'DESIGN-INDEX.md': '# 設計索引\n| 項目 | 檔案 |', 'TODO.md': '# TODO\n- [ ] 做 A' },
            'src': { 'a.js': 'x' },
        });
        assert.strictEqual(r.found, 3);
        assert.deepStrictEqual(r.docs.map((d) => d.path), ['docs/DESIGN-INDEX.md', 'HANDOFF.md', 'docs/TODO.md']);
        assert.ok(r.docs[1].excerpt.includes('做到一半'), '摘要要含交接檔內容');
        assert.ok(r.docs.every((d) => d.excerpt.length > 0));
    });

    await t('沒有交接檔：found 為 0，tool 結果不會多出欄位', async () => {
        const r = await handoffOf({ 'index.js': 'x', 'src': { 'b.js': 'y' } });
        assert.strictEqual(r.found, 0);
        assert.deepStrictEqual(r.docs, []);
    });

    await t('沒有 docs/ 資料夾不出錯', async () => {
        const r = await handoffOf({ 'CLAUDE.md': '# 規則' });
        assert.strictEqual(r.found, 1);
        assert.strictEqual(r.docs[0].kind, 'claude');
    });

    await t('io 缺介面時回 null（例如絕對路徑但沒有讀檔能力）', async () => {
        assert.strictEqual(await overview.call(ctx, { listEntries: async () => [] }), null);
    });

    await t('_fapDirIo：listEntries 對不存在的子資料夾回 null', async () => {
        const io = dirIo.call(ctx, fakeDir({ 'a.md': 'x' }));
        assert.strictEqual(await io.listEntries('nope'), null);
        assert.ok(Array.isArray(await io.listEntries('')));
    });

    await t('repo_map check：action 列舉有 check，分支走 FaProjectHandoff.indexIntegrity，且只標記不重建', async () => {
        const m = fa.match(/else if \(action === 'check'\) \{[\s\S]*?\n        \} else if \(action === 'tree'\)/);
        assert.ok(m, '找不到 check 分支');
        assert.ok(m[0].includes('FaProjectHandoff.indexIntegrity('));
        assert.ok(!/this\._repoMapBuild|_repoMapBuildStep\(/.test(m[0]), 'check 不應自己重建');
        assert.ok(/'refresh', 'check', 'tree'/.test(fa), 'action 列舉要有 check');
    });

    console.log('\n' + passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
