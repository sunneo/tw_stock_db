'use strict';
// 接手專案的根因修正（2026-12-04）：續頁被忽略、選擇題只回字母被拒、同一搜尋無上限翻頁、沒有目錄概覽。
// 執行：node renderer/src/tools/fap_takeover_wiring.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fa = fs.readFileSync(path.join(__dirname, '../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n'); // Windows 檢出是 CRLF，抽取方法時以 LF 為準

// 從原始碼抽出一個方法（與 tool_request_wiring.test.js 同一做法）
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

let passed = 0;
function t(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log('ok - ' + name); }); }

const tests = [];
tests.push(t('原始碼：fap_find_file 接受 continue、query 不再必填、有 include_skipped', () => {
    assert.ok(/continue: \{ type: 'string'/.test(fa));
    assert.ok(/}, required: \['ref'\], additionalProperties: false \}/.test(fa));
    assert.ok(/include_skipped: \{ type: 'boolean'/.test(fa));
}));
tests.push(t('原始碼：fap_list_files 有 depth 與 include_skipped、走 _fapListFiles 的 opts；沒有重複的 fap_overview', () => {
    const reg = fa.slice(fa.indexOf("registerOptional('fap_list_files',"), fa.indexOf("registerOptional('fap_list_files',") + 1600);
    assert.ok(/depth: \{ type: 'number'/.test(reg));
    assert.ok(/include_skipped: \{ type: 'boolean'/.test(reg));
    assert.ok(/_fapListFiles\(ref, \{ depth: parsed\.depth/.test(fa));
    assert.ok(!/registerOptional\('fap_overview'/.test(fa));
    assert.ok(!/_fapOverview\(/.test(fa));
}));
tests.push(t('原始碼：request_additional_tools 只帶 choice 時放行', () => {
    assert.ok(/!\(parsed\.choice && this\._cixChoice\)\) return JSON\.stringify\(\{ ok: false/.test(fa));
}));

tests.push(t('續頁：continue 轉給 big_content 的 page，不重新搜尋', async () => {
    const cont = extract('_fapContinueFromArgs');
    const calls = [];
    const self = {
        tools: { big_content: { callback: function (raw) { calls.push(JSON.parse(raw)); return '{"ok":true,"_page":{"page":2}}'; } } },
        _fapFindFile: () => { throw new Error('續頁不應該重跑搜尋'); },
        _fapRepeatNote: () => null,
    };
    const out = await cont.call(self, { ref: 'fap:x', query: '.', continue: 'big_content({"id":"bc_1","action":"page","cursor":"c1:bc_1:35:0:1"})' });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].id, 'bc_1');
    assert.strictEqual(calls[0].cursor, 'c1:bc_1:35:0:1');
    assert.ok(out.includes('"page":2'));
}));
tests.push(t('續頁：沒有 continue 時不介入；continue 給物件也認；看不懂就說清楚', async () => {
    const cont = extract('_fapContinueFromArgs');
    const self = { tools: { big_content: { callback: (raw) => raw } }, _fapRepeatNote: () => null };
    assert.strictEqual(await cont.call(self, { ref: 'fap:x' }), null);
    const obj = await cont.call(self, { continue: { id: 'bc_2', action: 'page', cursor: 'c' } });
    assert.ok(obj.includes('bc_2'));
    const bad = JSON.parse(await cont.call(self, { continue: '隨便寫的' }));
    assert.strictEqual(bad.ok, false);
}));

tests.push(t('重複門檻：依脈絡大小縮放（32k→3，128k→8），超過才提示', () => {
    const note = extract('_fapRepeatNote');
    const mk = (ctx) => ({ _getGenerationSettings: () => ({ contextWindowTokens: ctx }), _fapRepeatNote: note });
    let self = mk(32000);
    assert.strictEqual(note.call(self, 'find', 'k'), null);
    assert.strictEqual(note.call(self, 'find', 'k'), null);
    assert.ok(/門檻 3/.test(note.call(self, 'find', 'k')));
    self = mk(128000);
    for (let i = 1; i < 8; i++) assert.strictEqual(note.call(self, 'find', 'k'), null, '第 ' + i + ' 次不該提示');
    assert.ok(/門檻 8/.test(note.call(self, 'find', 'k')));
    // 換了查詢就重算
    assert.strictEqual(note.call(self, 'find', 'other'), null);
}));

tests.push(t('選擇題：只帶 choice 回答，沿用上一次的描述與名稱', () => {
    const compact = extract('_compactRequest');
    global.FaCompactIndex = {
        resolve: () => ({ names: [], notFound: [] }),
        select: () => ({ confident: false, choices: [{ letter: 'A', name: 'tool_x' }], candidates: [] }),
        answer: (sel, letter) => (letter === 'A' ? ['tool_x'] : null),
        choiceQuestion: () => '哪個？',
    };
    const self = { _compactIndex: () => ({ setHash: 'h' }), _compactNearest: () => ({}), _cixChoice: undefined };
    const first = compact.call(self, { description: '做 X' }, []);
    assert.strictEqual(first.need_choice, true);
    assert.ok(self._cixChoice && self._cixChoice.desc === '做 X');
    const second = compact.call(self, { choice: 'A' }, []);
    assert.deepStrictEqual(second.added_tools, ['tool_x'], JSON.stringify(second));
    delete global.FaCompactIndex;
}));

Promise.all(tests).then(() => console.log(`\n${passed} passed`)).catch((e) => { console.error(e); process.exit(1); });
