// node scripts/harness-integration.test.js   （在 desktop-app/ 目錄執行）
// 整合測試：用真的 UMD 模組（intent_harness、normalize_core、embed_ladder_core、practice_core、teacher_stuck_core、experience_core）
// 加上 harness_host.js 的真實 _harnessRun，接在假的「App 實例」上。驗證：
//   1. 原句能分解的結果與舊行為相同（正規化不介入）；原句分解不出、正規化後能分解，結果標 normalized 並記在 derived。
//   2. 否決詞生效，而且正規化不能繞過否決。
//   3. offlineDictFirst 關閉時，嵌入呼叫的查詢與舊行為相同（全部查詢都送去嵌入）；打開後字典命中的查詢不嵌入。
//   4. 接不上的步驟只產生 suggestions（不執行），缺口併入 gaps；每個結果都有 stuck 分類。
//   5. experience 記錄只新增欄位（沒傳 error 時不出現），骨架只差路徑與行號時相同。
// 真桌面版（Electron）未啟動，本測試不驗證 UI；UI 的開關列只在報告裡寫「真機：未驗證」。
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
global.self = global; // UMD 用 self 當 root
global.window = global; // harness_host.js 用 window.X 取得各模組

function load(rel) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    // module 傳 undefined，UMD 走 root.X = factory() 的瀏覽器分支（與嵌入後的行為一致）
    new Function('module', code)(undefined);
}
load('renderer/src/harness/intent_harness.js');
load('renderer/src/harness/experience_core.js');
load('renderer/src/harness/normalize_core.js');
load('renderer/src/catalog/embed_ladder_core.js');
load('renderer/src/catalog/practice_core.js');
load('renderer/src/harness/teacher_stuck_core.js');
load('renderer/src/harness/choice_core.js');
load('renderer/src/harness/harness_host.js');
// 嵌入後 harness_host 讀的全域：正規化表與練習單元（與 embed-code-ui.js 同樣的 JSON 字面值）
global.FaHarnessNormTable = JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer/src/harness/normalize.json'), 'utf8'));
global.FaPracticeUnits = JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer/src/catalog/practice_units.json'), 'utf8'));

const FH = global.FaHarness;
const M = global.FaHarnessHost.methods;
let ok = 0; const bad = [];
const check = (name, cond, extra) => { if (cond) ok++; else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); };

// 測試用領域：一個操作 removeSegment，frames 只認「刪掉」；另一個領域帶否決詞「禁止」
const frames = [{
    name: 'del',
    test: (c) => /刪掉/.test(c),
    build: (c) => [{ op: 'removeSegment', args: { start: 1, end: 2 }, derived: [], gaps: [] }],
}];
FH.registerDomain({ id: 'itest', label: '整合測試', ops: { removeSegment: { params: 'start:int,end:int', ret: 'bool', tool: 'remove_segment' } }, frames, unitIntents: {} });
FH.registerDomain({ id: 'itestveto', label: '否決測試', ops: { removeSegment: { params: 'start:int,end:int', ret: 'bool', tool: 'remove_segment' } }, frames, veto: ['禁止'], unitIntents: {} });

// 假的 App 實例：目錄接線、嵌入都可控
function fakeApp(opts) {
    const o = opts || {};
    const app = {
        advancedSettings: o.advancedSettings || {},
        denseCalls: [],
        _unitCatalogStoreLoad: async () => {},
        _unitCatalogBuild: () => ({ units: o.units || [] }),
        _unitCatalogBind: () => ({ ok: true, results: [{ steps: [] }] }),
        _unitCatalogDenseFor: async (qs) => { app.denseCalls.push(qs.slice()); return null; },
    };
    // 主機轉接層的方法混進假實例（與 App 實際的混入方式相同）
    return Object.assign(app, M);
}
// 讓 _harnessRun 的 UML 解析走「有用例」的路徑，觸發嵌入判斷
global.FaUml = { parseDsl: () => ({ errors: [], model: { usecases: [{}] } }) };
global.FaCatalogBind = { queriesOf: () => ['removeSegment', '其他查詢'] };

(async () => {
    // ---- 1. 正規化 ----
    const plain = await M._harnessRun.call(fakeApp(), 'itest', '刪掉第一段', {}, {});
    const direct = FH.decompose('itest', '刪掉第一段', {});
    check('原句可分解：有呼叫', plain.ok === true && plain.calls.length === 1, plain);
    check('原句可分解：不標 normalized', plain.normalized === null, plain.normalized);
    check('原句可分解：呼叫與直接分解一致', JSON.stringify(plain.calls.map((c) => [c.op, c.tool, c.args])) === JSON.stringify(direct.intents.map((x) => [x.op, 'remove_segment', x.args])), { plain: plain.calls, direct: direct.intents });

    const norm = await M._harnessRun.call(fakeApp(), 'itest', '移除第一段', {}, {});
    check('原句不能分解、正規化後能：有呼叫', norm.ok === true && norm.calls.length === 1, norm);
    check('正規化結果標在 normalized', typeof norm.normalized === 'string' && norm.normalized.indexOf('刪掉') >= 0, norm.normalized);
    check('正規化結果記在 derived', norm.derived.some((d) => /經正規化/.test(d)), norm.derived);

    const nothing = await M._harnessRun.call(fakeApp(), 'itest', '完全不相關的話', {}, {});
    check('正規化也分解不出：ok 為 false 且不標 normalized', nothing.ok === false && nothing.normalized == null, nothing);

    // ---- 2. 否決詞 ----
    const vetoed = await M._harnessRun.call(fakeApp(), 'itestveto', '禁止刪掉第一段', {}, {});
    check('否決詞擋下', vetoed.ok === false && !!vetoed.vetoed && vetoed.vetoed.word === '禁止', vetoed);
    const vetoedNorm = await M._harnessRun.call(fakeApp(), 'itestveto', '禁止移除第一段', {}, {});
    check('正規化不能繞過否決詞', vetoedNorm.ok === false && !!vetoedNorm.vetoed, vetoedNorm);
    const notVetoed = await M._harnessRun.call(fakeApp(), 'itest', '禁止刪掉第一段', {}, {});
    check('沒設否決詞的領域不受影響', notVetoed.ok === true, notVetoed);

    // ---- 3. 字典優先 ----
    const units = [{ id: 'u.remove', name: 'removeSegment' }];
    const appOff = fakeApp({ units, advancedSettings: {} });
    const rOff = await M._harnessRun.call(appOff, 'itest', '刪掉第一段', {}, {});
    check('開關關閉：dictFirst 為 false', rOff.dictFirst === false, rOff.dictFirst);
    check('開關關閉：所有查詢都送去嵌入（舊行為）', appOff.denseCalls.length === 1 && appOff.denseCalls[0].length === 2, appOff.denseCalls);
    const appOn = fakeApp({ units, advancedSettings: { offlineDictFirst: true } });
    const rOn = await M._harnessRun.call(appOn, 'itest', '刪掉第一段', {}, {});
    check('開關打開：dictFirst 為 true', rOn.dictFirst === true, rOn.dictFirst);
    check('開關打開：字典命中的查詢不嵌入', appOn.denseCalls.length === 1 && appOn.denseCalls[0].length === 1 && appOn.denseCalls[0][0] === '其他查詢', appOn.denseCalls);
    check('開關打開：嵌入呼叫數記在結果', rOn.embedded === 1, rOn.embedded);
    const rOverride = await M._harnessRun.call(fakeApp({ units, advancedSettings: { offlineDictFirst: true } }), 'itest', '刪掉第一段', {}, { dictFirst: false });
    check('opts.dictFirst 可覆蓋設定', rOverride.dictFirst === false, rOverride.dictFirst);

    // ---- 4. 練習單元與卡關分類 ----
    const pr = await M._harnessRun.call(fakeApp(), 'itest', '刪掉第一段', {}, {});
    check('接不上的步驟不自動執行（仍是 fallback）', pr.calls.every((c) => !c.wired && c.by === 'fallback'), pr.calls);
    check('練習建議只放 suggestions', pr.suggestions === null || (Array.isArray(pr.suggestions.matched) && /只是建議/.test(pr.suggestions.note)), pr.suggestions);
    check('每個結果都有 stuck 分類', pr.stuck && typeof pr.stuck.class === 'string', pr.stuck);
    check('失敗結果也有 stuck 分類', nothing.stuck && typeof nothing.stuck.class === 'string', nothing.stuck);

    // ---- 5. 經驗骨架與卡關欄位（只新增欄位） ----
    const X = global.FaHarnessExp;
    const base = X.makeRecord({ template: 't', task: '刪掉第一段', verdict: 'ok', steps: [{ id: 's', kind: 'choice', by: 'program', ok: true }] });
    check('沒傳 error 時沒有 skeleton 欄位', !('skeleton' in base), base);
    check('沒傳 stuck 時沒有 stuck 欄位', !('stuck' in base), base);
    const withErr = X.makeRecord({ template: 't', task: '刪掉第一段', verdict: 'failed', error: 'Error at C:/x/main.c:12 code 0x1f', stuck: { class: 'wiring' } });
    check('有 error 時記骨架', typeof withErr.skeleton === 'string' && withErr.skeleton.length > 0 && withErr.skeleton.indexOf('C:/x') < 0, withErr.skeleton);
    check('有 stuck 時記分類', withErr.stuck === 'wiring', withErr.stuck);
    const s1 = X.errorSkeleton('TypeError at src/a.js:12 x is undefined');
    const s2 = X.errorSkeleton('TypeError at lib/bb/b.js:99 x is undefined');
    const s3 = X.errorSkeleton('RangeError at src/a.js:12 x is undefined');
    check('只差路徑與行號的骨架相同', s1 === s2, [s1, s2]);
    check('差錯誤碼的骨架不同', s1 !== s3, [s1, s3]);

    const total = ok + bad.length;
    if (bad.length) { console.log('harness-integration: ' + ok + ' / ' + total + ' 通過，失敗:\n  - ' + bad.join('\n  - ')); process.exit(1); }
    console.log('harness-integration: ' + ok + ' / ' + total + ' 通過');
})().catch((e) => { console.error('harness-integration 例外:', e && e.stack || e); process.exit(1); });
