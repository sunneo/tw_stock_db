'use strict';
// 接手自動觸發與審查存索引的接線測試（純 Node）：node renderer/src/tools/takeover_auto_wiring.test.js
// 從 floating-assistant.js 抽出方法本體，用假物件執行（與 fap_takeover_wiring.test.js 同一做法）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./project_handoff_core.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');

function extractMethods(names) {
    const parts = [];
    for (const name of names) {
        const sig = '\n    ' + name;
        const i = SRC.indexOf(sig);
        if (i < 0) throw new Error('找不到方法 ' + name);
        const end = SRC.indexOf('\n    }\n', i + sig.length);
        parts.push(SRC.slice(i + 1, end + 7));
    }
    return new Function('FaProjectHandoff', 'return {' + parts.join(',\n') + '};')(H);
}

let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log('ok - ' + name); }

function fakeApp(over) {
    const app = {
        messages: [], logs: [], said: [], writes: [], buildCalls: 0, reviewCalls: 0,
        _log(s) { this.logs.push(s); },
        _pushAssistantMessage(text) { this.said.push(text); },
        async _listAllFapAccessPoints() { return []; },
        async _repoMapRun(p) {
            if (p.action === 'status') return { ok: true, root: p.root, handoff_found: false, stage: 'none' };
            if (p.action === 'build') { this.buildCalls++; return { ok: true, phase: this.buildCalls >= 3 ? 'complete' : 'building' }; }
            return { ok: false, error: 'unexpected ' + p.action };
        },
        async _projectReviewRun(p) {
            this.reviewCalls++;
            return { ok: true, confirmed: 2, pending: 1, total: 3, by_category: {}, rows: [{ file: 'a.js', line: 1, rule: 'eval-call' }], questions: [], doc_vs_code: [], index_saved: { saved: false, reason: '沒有索引' }, reconcile: { design_index: { entries: 4, ok: 4 } } };
        },
    };
    return Object.assign(app, over || {});
}

(async () => {
    const M = extractMethods(['async _takeoverAutoRun(userText)', 'async _reviewSaveToIndex(key, data)']);

    await t('沒有接手意圖：什麼都不呼叫', async () => {
        const app = fakeApp();
        const r = await M._takeoverAutoRun.call(app, '幫我解釋這段程式 fap:mathkit');
        assert.strictEqual(r, null);
        assert.strictEqual(app.buildCalls, 0);
        assert.strictEqual(app.reviewCalls, 0);
    });

    await t('有交接檔：只讀狀態，不掃描、不審查，摘要注入給模型', async () => {
        const app = fakeApp({ _repoMapRun: async function (p) { return p.action === 'status' ? { ok: true, handoff_found: true, handoff: { found: true } } : { ok: false }; } });
        const r = await M._takeoverAutoRun.call(app, '接手 fap:mathkit');
        assert.deepStrictEqual(r, { handoff: true });
        assert.strictEqual(app.reviewCalls, 0);
        assert.ok(app.messages[0].content.includes('[接手自動掃描] 專案有交接檔'));
    });

    await t('沒有交接檔：自動 build 到 complete、跑 project_review，說「我試著建立一下」，注入結果', async () => {
        const app = fakeApp();
        const r = await M._takeoverAutoRun.call(app, '接手 fap:mathkit，它是做到一半的');
        assert.strictEqual(r.handoff, false);
        assert.strictEqual(app.buildCalls, 3, 'build 次數不對：' + app.buildCalls);
        assert.strictEqual(app.reviewCalls, 1);
        assert.ok(app.said.some((s) => s.includes('我找不到交接檔') && s.includes('我試著建立一下')), '進度口吻沒說');
        assert.ok(app.said.some((s) => s.includes('3 批') && s.includes('寫進索引：否')), '沒說批數與索引結果');
        assert.ok(app.messages[0].content.startsWith('[接手自動掃描結果]'));
        assert.ok(app.messages[0].content.includes('"design_index_suggestion":{"entries":4,"ok":4,"written":false}'), '建議沒標未寫入');
    });

    await t('只有 DESIGN-INDEX.md 不算交接檔：progress_found 為 0；有 TODO 才算', async () => {
        const O = extractMethods(['async _handoffOverview(io)']);
        const mk = (names) => ({ listEntries: async (dir) => (dir === '' ? names.map((n) => ({ name: n, kind: 'file' })) : []), readText: async () => 'x' });
        const app = { _getAdaptiveContentBudgetChars: () => 500 };
        const only = await O._handoffOverview.call(app, mk(['DESIGN-INDEX.md', 'package.json']));
        assert.strictEqual(only.progress_found, 0, 'DESIGN-INDEX 被當成交接檔');
        assert.strictEqual(only.found, 1);
        const todo = await O._handoffOverview.call(app, mk(['DESIGN-INDEX.md', 'TODO.md']));
        assert.strictEqual(todo.progress_found, 1);
    });

    await t('沒寫參照但唯一已授權的資料夾：用它當專案', async () => {
        const app = fakeApp({ async _listAllFapAccessPoints() { return [{ label: 'mathkit' }]; } });
        await M._takeoverAutoRun.call(app, '接手這個專案');
        assert.strictEqual(app.buildCalls, 3);
    });

    await t('網頁版或沒有 SQLite 索引：審查結果寫入失敗要說原因，不假裝寫入', async () => {
        const web = fakeApp({ _sqlDesktop() { return false; } });
        const r1 = await M._reviewSaveToIndex.call(web, 'fap:x', { candidates: [], verdicts: {} });
        assert.strictEqual(r1.saved, false);
        assert.ok(r1.reason.includes('網頁版'));
        const noIdx = fakeApp({ _sqlDesktop() { return true; }, async _idxHas() { return false; } });
        const r2 = await M._reviewSaveToIndex.call(noIdx, 'D:/p', { candidates: [], verdicts: {} });
        assert.strictEqual(r2.saved, false);
        assert.ok(r2.reason.includes('index_start'));
    });

    console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
