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
let TAKEOVER_NOTE = null;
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
        _takeoverNote(msg) { return TAKEOVER_NOTE.call(this, msg); },
        _repoMapKey(r) { return r; },
        _repoMapIo() { return {}; },
        async _handoffOverview() { return { found: 0, docs: [] }; },
        _sqlDesktop() { return false; },
        _idxCapable() { return false; },
        async requestUserForm() { return { confirmed: true, answer: '建立' }; },
    };
    return Object.assign(app, over || {});
}

(async () => {
    const M = extractMethods(['_takeoverNote(msg)', 'async _takeoverAutoRun(userText)', 'async _reviewSaveToIndex(key, data)']);
    TAKEOVER_NOTE = M._takeoverNote;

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
        assert.ok(app.said.some((s) => s.includes('3 批')), '沒說批數');
        assert.ok(app.said.some((s) => s.includes('寫進索引：否')), '沒說索引結果');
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

    await t('找不到交接檔：程式自動建 SQLite 索引（先問一次、代為同意）、審查寫進索引，進度句留在 _takeoverTrace', async () => {
        let started = null;
        const app = fakeApp({
            _sqlDesktop() { return true; }, _idxCapable() { return true; }, async _idxHas() { return false; },
            async _repoIndexStart(key, parsed) {
                started = { key, parsed };
                const job = { state: 'running' };
                job.promise = Promise.resolve().then(() => { job.state = 'done'; });
                this._repoJobs = new Map([[key, job]]);
                return { ok: true, started: true };
            },
            async _projectReviewRun() { return { ok: true, confirmed: 1, pending: 0, total: 1, rows: [], doc_vs_code: [], index_saved: { saved: true }, reconcile: null }; },
        });
        await M._takeoverAutoRun.call(app, '接手 fap:mathkit，做到一半');
        assert.ok(started && started.parsed.approved === true, '沒有建 SQLite 索引');
        const trace = app._takeoverTrace.map((x) => x.msg).join('\n');
        assert.ok(trace.includes('我找不到交接檔，我試著建立一下'), '缺進度句');
        assert.ok(trace.includes('SQLite 索引已建立'), '缺索引完成句');
        assert.ok(app.messages[0].content.includes('"sqlite_index":"SQLite 索引已建立'), '索引結果沒注入模型');
    });

    await t('使用者不同意建 SQLite 索引：不建、說明原因', async () => {
        let called = false;
        const app = fakeApp({
            _sqlDesktop() { return true; }, _idxCapable() { return true; }, async _idxHas() { return false; },
            async requestUserForm() { return { confirmed: true, answer: '不要' }; },
            async _repoIndexStart() { called = true; return {}; },
        });
        await M._takeoverAutoRun.call(app, '接手 fap:mathkit，做到一半');
        assert.strictEqual(called, false, '不同意還建了');
        assert.ok(app.messages[0].content.includes('不同意寫入 SQLite 索引'));
    });

    await t('DESIGN-INDEX 存在且有出入：進度句提到它、注入的內容含出入清單、不說沒有', async () => {
        const app = fakeApp({
            async _handoffOverview() { return { found: 1, docs: [{ path: 'DESIGN-INDEX.md', kind: 'design-index' }] }; },
            async _projectReviewRun() { return { ok: true, confirmed: 1, pending: 0, total: 1, rows: [], index_saved: { saved: false, reason: 'x' }, reconcile: null, doc_vs_code: [{ doc: 'DESIGN-INDEX.md', kind: 'design-index-missing', reason: '索引「乘法」指向 multiplyNumbers（程式可能已改名或刪除）' }] }; },
        });
        await M._takeoverAutoRun.call(app, '接手 fap:mathkit，做到一半');
        const trace = app._takeoverTrace.map((x) => x.msg).join('\n');
        assert.ok(trace.includes('我想要找看看 DESIGN-INDEX.md'), '缺 DESIGN-INDEX 進度句');
        const sys = app.messages[0].content;
        assert.ok(sys.includes('"found":true') && sys.includes('multiplyNumbers'), '出入沒注入');
        assert.ok(sys.includes('不可說沒有 DESIGN-INDEX'));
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
