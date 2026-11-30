'use strict';
// AI 助理的 AI 注入點（假 AI，不需要模型或網路）：
//  1. renderer/src/studio-glue/guide_ask_glue.js 只送 POST /api/guided/ask，模式取自「線上」單選（沒勾就是 offline）；失敗就 reject。
//  2. 接上工作室核心 core/guided_assistant.js 的字母選擇題：假 AI 每次都選對的選項（依提示裡的選項文字），三次一致就成功。
//  3. 假 AI 壞掉（reject）→ 核心退回規則判斷，不拋錯，而且說明沒有用 AI。
// 用法：node scripts/guide-ask-glue.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const desk = path.join(__dirname, '..');
const glue = fs.readFileSync(path.join(desk, 'renderer', 'src', 'studio-glue', 'guide_ask_glue.js'), 'utf8');
const GA = require(path.join(desk, 'renderer', 'src', 'studio-lib', 'core', 'guided_assistant.js'));

// 假瀏覽器環境：document.getElementById('gdAIOn') 代表「線上」單選；fetch 記錄每次請求，回應由 reply(body) 決定
function makeGlue(reply, online) {
    const calls = [];
    const ctx = {
        window: {},
        document: { getElementById: (id) => (id === 'gdAIOn' ? { checked: !!online } : null) },
        fetch: (url, opts) => {
            const body = JSON.parse(opts.body); calls.push({ url, method: opts.method, body });
            return Promise.resolve({ json: () => Promise.resolve(reply(body)) });
        },
    };
    vm.createContext(ctx);
    vm.runInContext(glue, ctx);
    return { ask: ctx.window.FaGuideAskAI, calls };
}

let pass = 0, fail = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('注入點存在，且只送到 /api/guided/ask', async () => {
    const g = makeGlue(() => ({ ok: true, text: 'A' }), false);
    assert.strictEqual(typeof g.ask, 'function');
    const t = await g.ask('hello');
    assert.strictEqual(t, 'A');
    assert.strictEqual(g.calls.length, 1);
    assert.strictEqual(g.calls[0].method, 'POST');
    assert.ok(/\/api\/guided\/ask$/.test(g.calls[0].url), g.calls[0].url);
});

test('模式：沒勾「線上」送 offline；勾了送 online', async () => {
    const off = makeGlue(() => ({ ok: true, text: 'B' }), false);
    await off.ask('p');
    assert.strictEqual(off.calls[0].body.mode, 'offline');
    const on = makeGlue(() => ({ ok: true, text: 'B' }), true);
    await on.ask('p');
    assert.strictEqual(on.calls[0].body.mode, 'online');
    assert.strictEqual(on.calls[0].body.prompt, 'p', '送出的提示內容要原樣');
});

test('送出的提示逐字不變：換行、引號、全形與 JSON 字元都原樣送出（與對話框的逐字預覽相同）', async () => {
    const tricky = '資料摘要：檔案：jsonl 1 個\n使用者說："我要「分類」" \\ {"a":1}\n\n【第 1 段】\nA. 一般對話（語言模型）';
    const g = makeGlue(() => ({ ok: true, text: 'A' }), true);
    await g.ask(tricky);
    assert.strictEqual(g.calls[0].body.prompt, tricky, '送出的字串要與輸入逐字相同');
});

test('主行程回 ok:false → reject 並帶上原因（核心會退回規則）', async () => {
    const g = makeGlue(() => ({ ok: false, error: '離線模型不可用：還沒下載' }), false);
    await assert.rejects(() => g.ask('p'), /離線模型不可用/);
});

test('主行程回的不是合法格式 → reject（不會把空值當成答案）', async () => {
    const g = makeGlue(() => ({}), false);
    await assert.rejects(() => g.ask('p'));
});

// 假 AI：讀提示裡的「X. 選項文字」列，回傳包含目標字樣的那個字母（目標 = 提示裡第一個含「語言模型」的選項，若沒有就第一個）
function smartReply(body) {
    const opts = []; const re = /(^|\n)([A-Z])\. ([^\n]+?)(?=\n|$)/g; let m;
    while ((m = re.exec(body.prompt || '')) !== null) opts.push({ letter: m[2], text: m[3] });
    const target = opts.find((o) => /語言模型/.test(o.text)) || opts[0];
    return { ok: true, text: target ? target.letter : 'A' };
}

const QA_TEXT = ['{"question":"1+1?","answer":"2"}', '{"question":"首都","answer":"台北"}', '{"question":"水的沸點","answer":"100 度"}'].join('\n') + '\n';
const qaFile = { name: 'qa.jsonl', size: Buffer.byteLength(QA_TEXT, 'utf8'), headText: QA_TEXT };

test('核心＋假 AI（一致）：字母選擇題完成，提議可以確認；AI 的呼叫都是字串提示', async () => {
    const g = makeGlue(smartReply, false);
    const seen = [];
    const askAI = (p) => { seen.push(p); return g.ask(p); };
    const r = await GA.assistantTurn({ userText: '我有這份資料想拿來訓練', files: [qaFile], caps: null, askAI, state: null });
    assert.ok(r && typeof r.message === 'string' && r.message.length > 0, '要有說明文字');
    assert.ok(g.calls.length >= 1, '應該有呼叫 AI');
    assert.ok(g.calls.every((c) => c.body.mode === 'offline'), '沒勾線上就一律離線');
    const tried = (r.tried || []).map((t) => t.status);
    assert.ok(tried.length >= 2 && tried.every((s) => s === '成功'), '一致的假 AI 三次中至少兩次成功：' + tried.join('、'));
    assert.ok(r.proposal && r.proposal.leafId && r.needConfirm === true, '成功後要有提議（可以按確認）');
});

test('核心＋假 AI 壞掉：退回規則、不拋錯，說明沒有用 AI 的結果', async () => {
    const g = makeGlue(() => ({ ok: false, error: '沒有模型' }), false);
    const askAI = (p) => g.ask(p);
    const r = await GA.assistantTurn({ userText: '我有這份資料想拿來訓練', files: [qaFile], caps: null, askAI, state: null });
    assert.ok(r && typeof r.message === 'string' && r.message.length > 0);
    assert.ok((r.tried || []).every((t) => t.status !== 'ok'), '壞掉的 AI 不能被記成成功');
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.message || e)); }
    }
    console.log('\n' + (pass + fail) + ' 項：' + pass + ' 通過，' + fail + ' 失敗');
    process.exit(fail ? 1 : 0);
})();
