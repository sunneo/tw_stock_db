// 「修改提案」工具：模型只能走 評估→說明→修改→送出；沒通過的退回模型；規則修 bug 走同一張卡片。
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const T = require('../../../../coding-trial.js'), FaCard = require('../../card/card_core.js'), req = require('./load_all.js')();
let n = 0; const ok = (a, m) => { n++; assert.ok(a, m); }, eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); }, made = [];
(async () => {
    const env0 = await require('./ts_env.js')(); if (!env0) { console.log('略過修改提案工具測試：找不到文法'); return; }
    const M = req('code_meaning_host').make({ req, parser: env0.parser }), gates = [], cards = []; let reply = () => ({});
    const project = (files) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chh-'))); made.push(d); for (const [p, t] of Object.entries(files)) fs.writeFileSync(path.join(d, p), t); return d; };
    const H = req('change_host').make({ req, parser: env0.parser, meaning: async () => M, askCard: async (spec) => { cards.push(spec); const s = FaCard.normalizeSpec(spec); eq(FaCard.validateSpec(s), []); const st = FaCard.createState(s), a = reply(); if (a === null) return { confirmed: false }; for (const [q, v] of Object.entries(a)) FaCard.setAnswer(s, st, 'step1', q, v); ok(FaCard.submitStep(s, st).ok); return FaCard.result(s, st); },
        env: (d, session) => { const un = (r) => { if (!r.ok) throw new Error(r.error); return r; }; return { label: d, tree: async () => un(await T.tree({ cwdAbs: d })), read: async (p) => un(await T.read({ cwdAbs: d, path: p })).text, write: async (p, t, b) => { un(await T.apply({ cwdAbs: d, path: p, text: t, before: b, stamp: session })); }, remove: async () => {}, end: () => T.end({ session }),
            trial: async (a) => { const r = await T.trial(Object.assign({ cwdAbs: d, session, timeoutSec: 20 }, a), async (c) => { gates.push(c); }).catch((e) => ({ error: e.message })); return r.ok ? r : { results: [], error: r.error }; } }; } });
    const d = project({ 'calc.py': 'def total(a):\n    s = 0\n    for i in range(len(a) - 1):\n        s += a[i]\n    return s\n', 'test_calc.py': 'from calc import total\nassert total([1, 2, 3]) == 6\nassert total([5]) == 5\nassert total([]) == 0\nprint("ok")\n' }), k = { key: 'a' };
    eq((await H.run({ action: 'edit', edits: [] }, k)).ok, false); let r = await H.run({ action: 'open', project: d }, k); eq(r.files, ['calc.py', 'test_calc.py']);
    r = await H.run({ action: 'assess', goal: '加總要包含最後一個', needs: [{ need: '迴圈範圍', path: 'calc.py', quote: 'range(len(a) - 1)' }] }, k); ok(r.ok, JSON.stringify(r)); ok(r.needs[0].used_by.includes('test_calc.py'));
    r = await H.run({ action: 'report', title: '少加一個', cause: '範圍少一', check_command: 'python3 test_calc.py' }, k); ok(r.ok); r = await H.run({ action: 'edit', edits: [{ path: 'calc.py', search: 'len(a) - 1', replace: 'len(a) + 1' }] }, k); ok(r.ok);
    r = await H.run({ action: 'submit' }, k); ok(!r.ok && r.feedback && r.tries_left === 2, JSON.stringify(r)); eq(cards.length, 0, '沒通過的不可以拿去問使用者');
    await H.run({ action: 'edit', edits: [{ path: 'calc.py', search: 'len(a) + 1', replace: 'len(a)' }] }, k); reply = () => ({ go: { v: 'revise', x: { revise: { text: '用 sum' } } } }); r = await H.run({ action: 'submit' }, k); eq([r.revise, r.comment, cards.length], [true, '用 sum', 1]);
    await H.run({ action: 'edit', edits: [{ path: 'calc.py', content: 'def total(a):\n    return sum(a)\n' }] }, k); reply = () => ({}); r = await H.run({ action: 'submit' }, k); ok(r.ok && r.applied, JSON.stringify(r)); ok(/sum\(a\)/.test(fs.readFileSync(d + '/calc.py', 'utf8'))); eq(H.size(), 0);
    // 規則修 bug：同一個錯，不用模型
    const b = project({ 'calc.py': 'def total(a):\n    s = 0\n    for i in range(len(a) - 1):\n        s += a[i]\n    return s\n', 'test_calc.py': 'from calc import total\nassert total([1, 2, 3]) == 6\nassert total([5]) == 5\n' }); gates.length = 0; cards.length = 0;
    r = await H.run({ action: 'fix', project: b, question: '測試沒過，請修 `python3 test_calc.py`' }, { key: 'b' }); ok(r.ok && r.applied, JSON.stringify(r)); ok(!/- 1/.test(fs.readFileSync(b + '/calc.py', 'utf8'))); eq(cards.length, 1); ok(gates.length <= 4, '反覆試只問一次，實際問了 ' + gates.length);
    const c = project({ 'a.c': '#include <stdio.h>\nint main(void)\n{\n    int total = 3\n    printf("%d\\n", totl);\n    return 0;\n}\n' }); r = await H.run({ action: 'fix', project: c, path: 'a.c', question: '編譯不過，請修正錯誤' }, { key: 'c' }); ok(r.ok && r.applied, JSON.stringify(r)); ok(/int total = 3;/.test(fs.readFileSync(c + '/a.c', 'utf8')) && /, total\)/.test(fs.readFileSync(c + '/a.c', 'utf8')));
    // 使用者關掉卡片：不寫
    fs.writeFileSync(c + '/a.c', 'int main(void)\n{\n    return 0\n}\n'); reply = () => null; r = await H.run({ action: 'fix', project: c, path: 'a.c', question: '編譯不過，請修正錯誤' }, { key: 'c' }); eq(r.ok, false); ok(/return 0\n/.test(fs.readFileSync(c + '/a.c', 'utf8')));
    console.log('change_host PASS ' + n, '確認次數', gates.length);
})().then(() => 0, (e) => { console.error(e); return 1; }).then(async (x) => { await T.endAll(); made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })); process.exit(x); });
