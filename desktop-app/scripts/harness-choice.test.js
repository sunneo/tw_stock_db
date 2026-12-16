// node scripts/harness-choice.test.js   （在 desktop-app/ 目錄執行）
// 用假模型測試 renderer/src/harness/choice_core.js：去重、截斷、建議過濾、不合格兩次改用預設、字母容錯。
const C = require('../renderer/src/harness/choice_core.js');

let ok = 0;
const bad = [];
const check = (name, cond, extra) => {
    if (cond) ok++;
    else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 400) : ''));
};

// 假模型：依序回傳預先設定的回覆（字串或物件），用完後一律回空字串。
const fakeModel = (replies) => {
    const calls = [];
    const fn = async (choices, attempt) => {
        calls.push({ n: choices.length, attempt });
        const r = replies[attempt - 1];
        if (r === undefined) return '';
        return r;
    };
    fn.calls = calls;
    return fn;
};

(async () => {
    // ---- 1. 重複選項被去重（空白與大小寫視為相同） ----
    {
        const b = C.buildChoices(['走路', '  走路 ', '騎車', '騎 車', '騎車', '搭車']);
        check('去重：保留順序並給字母', b.choices.map((c) => c.letter + c.text).join('|') === 'A走路|B騎車|C搭車', b.choices);
        const dupDrop = b.dropped.filter((d) => d.reason === 'duplicate').length;
        check('去重：被丟掉的重複數正確（3 筆）', dupDrop === 3, b.dropped);
        check('去重：trace 有 options 項', b.trace.length === 1 && b.trace[0].kind === 'options' && b.trace[0].kept.length === 3, b.trace);
    }
    {
        const b = C.buildChoices(['Apple', 'apple', 'APPLE']);
        check('去重：英文不分大小寫', b.choices.length === 1 && b.choices[0].text === 'Apple', b.choices);
    }

    // ---- 2. 超過上限被截斷 ----
    {
        const b = C.buildChoices(['一', '二', '三', '四', '五', '六', '七', '八'], { max: 3 });
        check('截斷：只留前 3 個', b.choices.length === 3 && b.choices[2].text === '三', b.choices);
        const overMax = b.dropped.filter((d) => d.reason === 'over_max').map((d) => d.text);
        check('截斷：被丟的是後面的（over_max 5 筆）', overMax.length === 5 && overMax[0] === '四', b.dropped);
    }
    {
        const b = C.buildChoices(['a', 'b', 'c', 'd'], { max: 999 });
        check('截斷：上限不超過 26 個字母（此例 4 筆全留）', b.choices.length === 4, b.choices);
        const many = Array.from({ length: 40 }, (_, i) => 'opt' + i);
        const m = C.buildChoices(many, { max: 999 });
        check('截斷：硬上限 26', m.choices.length === 26 && m.choices[25].letter === 'Z', m.choices.length);
        const dflt = C.buildChoices(many);
        check('截斷：預設上限 6', dflt.choices.length === C.DEFAULT_MAX && dflt.choices.length === 6, dflt.choices.length);
    }
    {
        const b = C.buildChoices(['', '   ', null, 42, '太長'.repeat(120), '正常']);
        const reasons = b.dropped.map((d) => d.reason);
        check('建構：空白／非字串／過長各有理由', reasons.includes('empty') && reasons.includes('not_string') && reasons.includes('too_long'), b.dropped);
        check('建構：只留正常項', b.choices.length === 1 && b.choices[0].text === '正常', b.choices);
    }

    // ---- 3. 字母與回覆解析的容錯 ----
    {
        const ch = C.buildChoices(['甲', '乙', '丙']).choices;
        const cases = [
            ['b', 'B'], [' B ', 'B'], ['c', 'C'], ['(A)', 'A'], ['a.', 'A'], ['B)', 'B'],
            ['"C"', 'C'], ['`A`', 'A'], ['{"letter":"c"}', 'C'], ['{"answer":"B"}', 'B'],
            ['{"choice":" a "}', 'A'], ['["B"]', 'B'], ['\n  b\n', 'B'],
        ];
        for (const [raw, want] of cases) {
            const p = C.parseAnswer(raw, ch);
            check('解析容錯：' + JSON.stringify(raw) + ' → ' + want, p.ok && p.letter === want, p);
        }
        const bad1 = [
            ['', 'empty'], ['   ', 'empty'], [null, 'empty'], ['D', 'out_of_range'], ['Z', 'out_of_range'],
            ['甲', 'not_letter'], ['我選B因為', 'not_letter'], ['{bad', 'bad_json'], ['{"x":1}', 'bad_json'], ['AB', 'not_letter'],
        ];
        for (const [raw, reason] of bad1) {
            const p = C.parseAnswer(raw, ch);
            check('解析拒絕：' + JSON.stringify(raw) + ' → ' + reason, !p.ok && p.reason === reason, p);
        }
        const p = C.parseAnswer('b', ch);
        check('解析：回傳 index 與 choice 物件', p.index === 1 && p.choice.text === '乙', p);
    }

    // ---- 4. 模型建議的新選項被過濾並記 trace ----
    {
        const ch = C.buildChoices(['走路', '騎車']).choices;
        const f = C.filterSuggestions(
            ['搭公車', '走 路', '', '  ', '騎車', 'x'.repeat(300), '含XYZ的選項', '搭捷運', '搭捷運', 7],
            ch,
            { blocklist: ['xyz'], maxLen: 50 }
        );
        check('建議過濾：只接受新且合格的', f.accepted.length === 2 && f.accepted[0] === '搭公車' && f.accepted[1] === '搭捷運', f.accepted);
        const reasons = f.dropped.map((d) => d.reason);
        check('建議過濾：各理由都有記（duplicate/empty/too_long/blocked/not_string）',
            reasons.includes('duplicate') && reasons.includes('empty') && reasons.includes('too_long') &&
            reasons.includes('blocked') && reasons.includes('not_string'), f.dropped);
        const one = C.filterSuggestions('單一字串', []);
        check('建議過濾：單一字串視為一筆', one.accepted.length === 1 && one.accepted[0] === '單一字串', one);
    }
    {
        const model = fakeModel([{ raw: 'B', suggested: ['搭公車', '騎車', '  ', '搭公車'] }]);
        const r = await C.choose({ options: ['走路', '騎車'], ask: model, blocklist: [] });
        check('choose 建議：回答 B 成功', r.ok && r.letter === 'B' && r.choice.text === '騎車' && !r.degraded, r);
        check('choose 建議：建議選項被過濾並回傳', r.suggested && r.suggested.accepted.length === 1 && r.suggested.accepted[0] === '搭公車', r.suggested);
        const sugTrace = r.trace.find((t) => t.kind === 'suggest');
        check('choose 建議：trace 有 suggest 項且記被丟的理由（騎車重複、空白、搭公車重複 共 3 筆）', !!sugTrace && sugTrace.dropped.length === 3, r.trace);
        check('choose 建議：建議不會自動加進選項（選項數不變）', model.calls[0].n === 2, model.calls);
    }

    // ---- 5. 不合格兩次後用預設並標 degraded ----
    {
        const model = fakeModel(['我不知道', '{bad json']);
        const r = await C.choose({ options: ['走路', '騎車', '搭車'], fallback: '騎車', ask: model });
        check('degraded：連續兩次不合格 → 改用預設且 degraded', r.ok && r.degraded === true && r.choice.text === '騎車' && r.letter === 'B', r);
        check('degraded：只問兩次（不再重問）', model.calls.length === 2, model.calls);
        const ansFails = r.trace.filter((t) => t.kind === 'answer' && t.ok === false);
        check('degraded：trace 記兩次原始回覆與原因', ansFails.length === 2 && ansFails[0].raw === '我不知道' && ansFails[0].reason === 'not_letter' && ansFails[1].reason === 'bad_json', r.trace);
        const last = r.trace[r.trace.length - 1];
        check('degraded：最後一筆 result 標 degraded', last.kind === 'result' && last.degraded === true, last);
    }
    {
        // 第一次不合格、第二次合格：不算 degraded
        const model = fakeModel(['亂回', 'c']);
        const r = await C.choose({ options: ['走路', '騎車', '搭車'], fallback: '走路', ask: model });
        check('非 degraded：第二次合格就用模型的答案', r.ok && !r.degraded && r.letter === 'C' && r.choice.text === '搭車', r);
        check('非 degraded：問了兩次', model.calls.length === 2, model.calls);
    }
    {
        // 預設不在選項裡 → 用第一個並記原因
        const model = fakeModel(['x', 'x']);
        const r = await C.choose({ options: ['甲', '乙'], fallback: '不存在', ask: model });
        check('degraded：預設不在選項中改用第一個', r.degraded && r.letter === 'A' && r.choice.text === '甲', r);
        check('degraded：trace 記 fallback_not_in_choices', r.trace.some((t) => t.reason === 'fallback_not_in_choices'), r.trace);
    }
    {
        // 模型丟例外也算不合格
        const throwing = async () => { throw new Error('boom'); };
        const r = await C.choose({ options: ['甲', '乙'], fallback: '乙', ask: throwing });
        check('ask 丟例外：算不合格、用預設、degraded', r.degraded && r.letter === 'B' && r.trace.some((t) => t.reason === 'ask_error'), r);
    }
    {
        const r = await C.choose({ options: [], ask: fakeModel([]) });
        check('無選項：ok=false 且 no_options', r.ok === false && r.error === 'no_options', r);
    }

    // ---- 6. 字母大小寫與前後空白（端到端） ----
    {
        const model = fakeModel([' d ']);
        const r = await C.choose({ options: ['甲', '乙', '丙', '丁'], ask: model });
        check('端到端：小寫加空白的 d 命中丁', r.ok && !r.degraded && r.letter === 'D' && r.choice.text === '丁', r);
    }

    const total = ok + bad.length;
    if (bad.length) {
        console.log('失敗 ' + bad.length + ' 項：');
        for (const b of bad) console.log('  - ' + b);
    }
    console.log('通過 ' + ok + ' / ' + total);
    if (bad.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
