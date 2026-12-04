'use strict';
// 專案接手核心單元測試（純 Node）：node renderer/src/tools/project_handoff_core.test.js
const assert = require('assert');
const H = require('./project_handoff_core.js');

let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok - ' + name); }

t('交接檔：各種檔名變體（大小寫、docs 底下、DESIGN-INDEX 變體）都找得到，其他不收', () => {
    const e = [
        'HANDOFF.md', 'handoff-2.md', 'Handoff.MD', 'TODO.md', 'todo-next.md', 'HARNESS.md', 'harness.md', 'CLAUDE.md',
        'DESIGN-INDEX.md', 'DESIGN_INDEX.md', 'DESIGN.INDEX.md', 'DesignIndex.md', 'docs/DESIGN-INDEX.md', 'docs/HANDOFF.x.md',
        'DESIGN.project-index.md', 'docs/DESIGN.gpu.md', 'README.md', 'src/HANDOFF.md', 'notes.md', 'docs/TODO.txt',
    ].map((rel) => ({ rel, type: 'file', mtime: 1 }));
    const found = H.findHandoffDocs(e).map((d) => d.rel);
    for (const want of ['HANDOFF.md', 'handoff-2.md', 'Handoff.MD', 'TODO.md', 'todo-next.md', 'HARNESS.md', 'harness.md', 'CLAUDE.md', 'DESIGN-INDEX.md', 'DESIGN_INDEX.md', 'DESIGN.INDEX.md', 'DesignIndex.md', 'docs/DESIGN-INDEX.md', 'docs/HANDOFF.x.md', 'DESIGN.project-index.md', 'docs/DESIGN.gpu.md']) {
        assert.ok(found.includes(want), 'missing ' + want + ' in ' + JSON.stringify(found));
    }
    for (const no of ['README.md', 'src/HANDOFF.md', 'notes.md', 'docs/TODO.txt']) assert.ok(!found.includes(no), 'should not include ' + no);
});
t('交接檔：依類別排序（設計索引最前），同類依修改時間新到舊', () => {
    const got = H.findHandoffDocs([
        { rel: 'DESIGN.a.md', type: 'file', mtime: 9 }, { rel: 'HANDOFF.old.md', type: 'file', mtime: 1 },
        { rel: 'HANDOFF.new.md', type: 'file', mtime: 5 }, { rel: 'DESIGN-INDEX.md', type: 'file', mtime: 0 }, { rel: 'CLAUDE.md', type: 'file', mtime: 7 },
    ]).map((d) => d.rel);
    assert.deepStrictEqual(got, ['DESIGN-INDEX.md', 'HANDOFF.new.md', 'HANDOFF.old.md', 'CLAUDE.md', 'DESIGN.a.md']);
});
t('摘要：開頭＋待辦段落，超過預算就截斷並標記', () => {
    const md = '# 交接\n狀態：第1項完成\n' + '背景\n'.repeat(30) + '\n## 待辦\n1. 做 A\n2. 做 B\n\n## 其他\n略';
    const ex = H.excerptDoc(md, 400);
    assert.ok(ex.text.includes('做 A') && ex.text.includes('做 B'), ex.text);
    const long = '# 交接\n' + 'y'.repeat(500) + '\n';
    const cut = H.excerptDoc(long, 200);
    assert.strictEqual(cut.truncated, true);
    assert.ok(cut.text.length <= 201);
});
t('待辦：只取待辦段落底下的編號項與核取方塊', () => {
    const md = '# 交接\n1. 不是待辦的編號\n## 待辦\n1. 做 mul\n2. 做 div\n- [x] 已勾的\n## 其他\n3. 不算';
    const items = H.parseTodos(md);
    assert.deepStrictEqual(items.map((i) => i.text), ['做 mul', '做 div', '已勾的']);
    assert.strictEqual(items[2].checked, true);
});
t('對帳分類：四種狀態（未開始／對不上／做一半／已完成）', () => {
    assert.strictEqual(H.classifyTodo({ hits: [] }).status, 'notStarted');
    assert.strictEqual(H.classifyTodo({ hits: [{ file: 'a.js', line: 3 }], docMismatch: '文件說 foo，程式是 fooV2' }).status, 'mismatch');
    assert.strictEqual(H.classifyTodo({ hits: [{ file: 'a.js', line: 3 }], testsOk: false }).status, 'partial');
    assert.strictEqual(H.classifyTodo({ hits: [{ file: 'a.js', line: 3 }], uncommitted: true }).status, 'partial');
    assert.strictEqual(H.classifyTodo({ hits: [{ file: 'a.js', line: 3 }], markers: 2 }).status, 'partial');
    const done = H.classifyTodo({ hits: [{ file: 'a.js', line: 3 }], testsOk: true });
    assert.strictEqual(done.status, 'done');
    assert.deepStrictEqual(done.evidence, ['a.js:3', '相關測試通過']);
});
t('設計索引：表格與箭頭兩種格式都解析，表頭列不算', () => {
    const md = '| 功能 | 位置 | 說明 |\n| --- | --- | --- |\n| 續頁 | `a/b.js:12` | 大內容續頁 |\n| 選擇題 | `c.js:fn_name` | 追問 |\n- 比對 → `d/e.js:40` — 工具比對';
    const it = H.parseDesignIndex(md);
    assert.deepStrictEqual(it.map((x) => x.feature), ['續頁', '選擇題', '比對']);
    assert.strictEqual(it[0].line, 12);
    assert.strictEqual(it[1].symbol, 'fn_name');
    assert.strictEqual(it[2].file, 'd/e.js');
});
t('設計索引驗證：檔案不在、符號改名、行號超出都標出來；正確的通過', () => {
    const files = { 'a.js': 'function ok_fn() {}\nconst x = 1;\n', 'b.js': 'function fooV2() {}\n' };
    const r = H.validateDesignEntries([
        { feature: '1', file: 'gone.js', line: 1, symbol: null },
        { feature: '2', file: 'b.js', line: null, symbol: 'foo' },
        { feature: '3', file: 'a.js', line: 99, symbol: null },
        { feature: '4', file: 'a.js', line: null, symbol: 'ok_fn' },
    ], files);
    assert.deepStrictEqual(r.map((x) => x.reason), ['missing_file', 'missing_symbol', 'stale_line', null]);
});
t('設計索引產生：每一條都指向存在的檔案與符號（往返驗證）', () => {
    const files = { 'src/a.js': 'function alpha() {}\nclass Beta {}\n', 'src/b.js': 'const gamma = () => 1;\n' };
    const items = [
        { feature: '甲', file: 'src/a.js', line: null, symbol: 'alpha', desc: '說明一' },
        { feature: '乙', file: 'src/a.js', line: null, symbol: 'Beta', desc: '說明二' },
        { feature: '丙', file: 'src/b.js', line: null, symbol: 'gamma', desc: '說明三' },
    ];
    const md = H.buildDesignIndexMd(items, '2026-12-04');
    assert.ok(md.includes('由專案索引自動產生，未經人工確認'));
    assert.ok(md.includes('2026-12-04'));
    const back = H.parseDesignIndex(md);
    assert.strictEqual(back.length, items.length);
    const res = H.validateDesignEntries(back, files);
    assert.ok(res.every((x) => x.ok), JSON.stringify(res));
});
t('索引完整性：改、刪、加，只標出受影響的批次', () => {
    const index = { 'a.js': { size: 1, mtime: 1 }, 'b.js': { size: 2, mtime: 1 }, 'c.js': { size: 3, mtime: 1 } };
    const disk = { 'a.js': { size: 1, mtime: 2 }, 'c.js': { size: 3, mtime: 1 }, 'd.js': { size: 4, mtime: 1 } };
    const batchOf = (rel) => ({ 'a.js': 0, 'b.js': 1, 'c.js': 1, 'd.js': 2 })[rel];
    const r = H.indexIntegrity(index, disk, batchOf);
    assert.deepStrictEqual(r.changed, ['a.js']);
    assert.deepStrictEqual(r.deleted, ['b.js']);
    assert.deepStrictEqual(r.added, ['d.js']);
    assert.deepStrictEqual(r.rebuildBatches, [0, 1, 2]);
});
t('靜態分析：沒寫完、安全性的真問題都找到；假陽性（process.env 金鑰、排除的檔）不報', () => {
    const files = [
        { rel: 'src/a.js', text: '// TODO 補完\nfunction f() {\n  eval(userInput);\n}\nconst cmd = exec("ls " + dir);\nconst q = "SELECT * FROM t WHERE id=" + id;\nthrow new Error("未實作");\ntry { go(); } catch (e) {}\n' },
        { rel: 'src/b.js', text: 'const apiKey = process.env.API_KEY;\nconst token = "abcdefghijklmnop";\nconst ok = "safe";\n' },
        { rel: 'node_modules/x/c.js', text: '// TODO ignored\neval(1)\n' },
    ];
    const c = H.scanRules(files);
    const ids = c.map((x) => x.rule);
    for (const want of ['todo-marker', 'eval-call', 'exec-concat', 'sql-concat', 'not-implemented', 'silent-catch']) assert.ok(ids.includes(want), 'missing ' + want + ' in ' + ids);
    assert.ok(!c.some((x) => x.file.startsWith('node_modules')), 'excluded path reported');
    assert.ok(!c.some((x) => x.file === 'src/b.js' && x.rule === 'hardcoded-secret' && x.line === 1), 'process.env key false positive');
    assert.ok(c.some((x) => x.file === 'src/b.js' && x.rule === 'hardcoded-secret' && x.line === 2), 'literal key missed');
});
t('沒用到的宣告：沒有引用的函式被找出；有引用、進入點、測試檔不報', () => {
    const files = [
        { rel: 'src/a.js', text: 'function usedFn() { return 1; }\nfunction deadFn() { return 2; }\nfunction main() { usedFn(); }\n' },
        { rel: 'src/a.test.js', text: 'function onlyInTest() {}\n' },
    ];
    const r = H.unusedDeclarations(files).map((x) => x.reason);
    assert.ok(r.some((x) => /deadFn/.test(x)), JSON.stringify(r));
    assert.ok(!r.some((x) => /usedFn/.test(x)), 'usedFn false positive');
    assert.ok(!r.some((x) => /main/.test(x)), 'entry point reported');
    assert.ok(!r.some((x) => /onlyInTest/.test(x)), 'test file reported');
});
t('審查報告：依嚴重度排序；沒有客觀證據的 AI 判斷不能標確定', () => {
    const rep = H.reviewReport([
        { file: 'z.js', line: 1, category: '沒用到', objective: true, verdict: 'yes', reason: 'x' },
        { file: 'a.js', line: 9, category: '安全性', objective: true, verdict: 'yes', reason: 'y' },
        { file: 'm.js', line: 2, category: '其他正確性', objective: false, verdict: 'yes', reason: 'AI 說有問題但沒證據' },
        { file: 'n.js', line: 3, category: '安全性', objective: true, verdict: 'no', reason: '排除' },
    ]);
    assert.strictEqual(rep.rows[0].severity, '嚴重');
    assert.strictEqual(rep.rows.find((r) => r.file === 'm.js').status, '待確認');
    assert.ok(!rep.rows.some((r) => r.file === 'n.js'), 'excluded finding kept');
    assert.strictEqual(rep.confirmed, 2);
});

t('誤報三條：RegExp 的 .exec() 不算子程序；清理資源的空 catch 不算沒寫完；eval 只套 JavaScript', () => {
    const rel = (c) => c.map((x) => x.rule);
    // exec：RegExp 用法不報，真的 child_process 字串串接仍報
    assert.ok(!rel(H.scanRules([{ rel: 'a.js', text: 'const m = /x/.exec(reason + " " + message);' }])).includes('exec-concat'), 'RegExp exec 被誤報');
    assert.ok(rel(H.scanRules([{ rel: 'a.js', text: 'child_process.exec("ls " + dir);' }])).includes('exec-concat'), '真的子程序串接漏報');
    // 空 catch：清理資源（destroy）與有註解、有記錄的不報；真的空吞仍報
    assert.ok(!rel(H.scanRules([{ rel: 'b.js', text: 'finally { try { b.destroy(); } catch (_) {} }' }])).includes('silent-catch'), '清理用空 catch 被誤報');
    assert.ok(!rel(H.scanRules([{ rel: 'b.js', text: 'try { x(); } catch (e) {} // 忽略' }])).includes('silent-catch'), '有註解的空 catch 被誤報');
    assert.ok(rel(H.scanRules([{ rel: 'b.js', text: 'try { x(); } catch (e) {}' }])).includes('silent-catch'), '真的空吞漏報');
    // eval：JavaScript 報，Python 不報
    assert.ok(rel(H.scanRules([{ rel: 'c.js', text: 'eval(s);' }])).includes('eval-call'), 'JS eval 漏報');
    assert.ok(!rel(H.scanRules([{ rel: 'c.py', text: 'x = eval(s)' }])).includes('eval-call'), 'Python eval 被報');
    // not-implemented：註解裡提到 NotImplementedError 不報；真的丟出不報的 throw 仍報
    assert.ok(!rel(H.scanRules([{ rel: 'd.py', text: '# emscripten）會丟 NotImplementedError、在 Linux 要 GLX' }])).includes('not-implemented'), '註解被誤報');
    assert.ok(!rel(H.scanRules([{ rel: 'd.js', text: '// 會 throw new Error("未實作")' }])).includes('not-implemented'), 'JS 註解被誤報');
    assert.ok(rel(H.scanRules([{ rel: 'd.js', text: "function pow() { throw new Error('未實作'); }" }])).includes('not-implemented'), '真的未實作漏報');
});

t('專案自帶工具輸出：eslint JSON、ruff JSON、tsc 文字都解析成客觀證據；壞掉的輸出不收', () => {
    const es = JSON.stringify([{ filePath: 'D:\\p\\a.js', messages: [{ line: 3, ruleId: 'no-unused-vars', message: 'x 未使用', severity: 2 }] }]);
    const e1 = H.parseLinterOutput('eslint', es);
    assert.strictEqual(e1.length, 1);
    assert.strictEqual(e1[0].file, 'D:/p/a.js');
    assert.strictEqual(e1[0].rule, 'eslint:no-unused-vars');
    assert.strictEqual(e1[0].objective, true);
    const r1 = H.parseLinterOutput('ruff', JSON.stringify([{ filename: 'b.py', location: { row: 7 }, code: 'F401', message: 'os 未用' }]));
    assert.strictEqual(r1[0].rule, 'ruff:F401');
    assert.strictEqual(r1[0].line, 7);
    const t1 = H.parseLinterOutput('tsc', 'src/c.ts(12,5): error TS2339: 屬性不存在\nnoise line\n');
    assert.strictEqual(t1.length, 1);
    assert.strictEqual(t1[0].rule, 'tsc:TS2339');
    assert.strictEqual(t1[0].file, 'src/c.ts');
    assert.deepStrictEqual(H.parseLinterOutput('eslint', '{壞掉'), []);
    assert.deepStrictEqual(H.parseLinterOutput('eslint', ''), []);
});

t('DESIGN-INDEX 寫入：沒同意不寫；已有索引不寫；沒有建議不寫；只有明確選建立才寫', () => {
    assert.strictEqual(H.designIndexWriteDecision({ requested: true, hasSuggestion: true, indexExists: false, answer: null }).write, false, '沒問就寫了');
    assert.strictEqual(H.designIndexWriteDecision({ requested: true, hasSuggestion: true, indexExists: false, answer: '不要' }).write, false, '選不要還寫了');
    assert.strictEqual(H.designIndexWriteDecision({ requested: true, hasSuggestion: true, indexExists: false, answer: undefined }).write, false, '取消還寫了');
    assert.strictEqual(H.designIndexWriteDecision({ requested: true, hasSuggestion: true, indexExists: true, answer: '建立' }).write, false, '覆蓋既有索引');
    assert.strictEqual(H.designIndexWriteDecision({ requested: true, hasSuggestion: false, indexExists: false, answer: '建立' }).write, false, '沒有建議還寫了');
    assert.strictEqual(H.designIndexWriteDecision({ requested: false, hasSuggestion: true, indexExists: false, answer: '建立' }).write, false, '沒要求還寫了');
    const ok = H.designIndexWriteDecision({ requested: true, hasSuggestion: true, indexExists: false, answer: '建立' });
    assert.deepStrictEqual(ok, { write: true, reason: 'consented' });
});

t('審查結果存索引：寫入計畫參數數量正確；重讀後與寫入的內容一致；AI 作答會保留', () => {
    const cands = [
        { file: 'a.js', line: 3, rule: 'eval-call', category: '安全性', reason: 'eval', confidence: 'medium', objective: true },
        { file: 'b.js', line: 9, rule: 'unused-declaration', category: '沒用到', reason: '沒用到', confidence: 'high', objective: true },
    ];
    const verdicts = { 'a.js:3:eval-call': 'yes' };
    const plan = H.reviewSavePlan({ at: 1, scanned: 2, rep: { total: 2, confirmed: 2, pending: 0 }, files: { 'a.js': 'h1', 'b.js': 'h2' }, candidates: cands, verdicts });
    assert.strictEqual(plan[0].sql.startsWith('CREATE TABLE'), true);
    assert.strictEqual(plan[plan.length - 1].sql, 'COMMIT');
    assert.ok(plan.some((s) => s.sql === 'BEGIN'));
    for (const s of plan) assert.strictEqual((s.sql.match(/\?/g) || []).length, s.params.length, '參數數量不符：' + s.sql);
    // 模擬寫入再讀回：取出各表的參數列，重組成 prev
    const rowsOf = (table) => plan.filter((s) => s.sql.startsWith('INSERT') && s.sql.includes(' ' + table + ' ')).map((s) => s.params);
    const files = rowsOf('review_files').map(([path, hash]) => ({ path, hash }));
    const findings = rowsOf('review_findings').map(([file, line, rule, category, reason, confidence, objective]) => ({ file, line, rule, category, reason, confidence, objective }));
    const vs = rowsOf('review_verdicts').map(([key, verdict]) => ({ key, verdict }));
    const prev = H.reviewPrevFromRows({ files, findings, verdicts: vs });
    assert.deepStrictEqual(prev.files, { 'a.js': 'h1', 'b.js': 'h2' });
    assert.strictEqual(prev.candidates.length, 2);
    assert.strictEqual(prev.candidates[0].objective, true);
    assert.strictEqual(prev.verdicts['a.js:3:eval-call'], 'yes', 'AI 作答沒保留');
    // 第二次只審改動的檔：沿用 prev 的候選時，作答仍在
    assert.ok(H.reviewPrevFromRows({ files: [], findings: [], verdicts: [] }).candidates.length === 0);
});

t('接手意圖：接手／做到一半等字眼要觸發；一般問答不觸發；fap 參照取得到且去掉標點', () => {
    assert.strictEqual(H.isTakeoverIntent('請接手 fap:mathkit 這個專案'), true);
    assert.strictEqual(H.isTakeoverIntent('這是 Claude 做到一半的專案，接著改'), true);
    assert.strictEqual(H.isTakeoverIntent('幫我解釋這個函式'), false);
    assert.strictEqual(H.extractFapRef('看 fap:mathkit-takeover/src，然後改'), 'fap:mathkit-takeover/src');
    assert.strictEqual(H.extractFapRef('專案是 fap:專案A/ 。'), 'fap:專案A');
    assert.strictEqual(H.extractFapRef('沒有參照'), null);
    assert.strictEqual(H.extractFapRef('接手（E:/Temp/fa-takeover/scenario2-nohandoff）。做到一半'), 'E:/Temp/fa-takeover/scenario2-nohandoff');
    assert.strictEqual(H.extractFapRef('看 D:\\proj\\app\\ 然後改'), 'D:\\proj\\app');
});

console.log(`\n${passed} passed`);
