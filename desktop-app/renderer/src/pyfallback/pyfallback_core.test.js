// 用 node 直接跑：node renderer/src/pyfallback/pyfallback_core.test.js
// 純函式測試；不需要瀏覽器、不需要 Pyodide。生成的 Python 的實跑驗證見 docs/HANDOFF-python-fallback.md 的「驗證」段。
'use strict';
const assert = require('assert');
const FP = require('./pyfallback_core.js');

let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log('ok   ' + name); }
    catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

t('模板清單是 3 個（L0）', () => {
    assert.deepStrictEqual(FP.templateIds().sort(), ['svg_chart', 'table_from_data', 'text_calc']);
});

t('pickTemplate：關鍵字命中算式', () => {
    const r = FP.pickTemplate(undefined, '幫我計算 3 加 4 乘 2', {});
    assert.strictEqual(r.ok, true); assert.strictEqual(r.template.id, 'text_calc'); assert.strictEqual(r.by, 'keyword');
});
t('pickTemplate：關鍵字命中長條圖', () => {
    const r = FP.pickTemplate(undefined, '幫我畫一個長條圖', {});
    assert.strictEqual(r.template.id, 'svg_chart');
});
t('pickTemplate：沒有命中回 no_template（不猜）', () => {
    const r = FP.pickTemplate(undefined, '幫我寄一封信給老闆', {});
    assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'no_template');
});
t('pickTemplate：模型指定不合法 id 不猜，回 unknown_template', () => {
    const r = FP.pickTemplate('evil_template', '計算', {});
    assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'unknown_template');
});
t('pickTemplate：模型指定合法 id 優先', () => {
    const r = FP.pickTemplate('table_from_data', '計算 1+1', {});
    assert.strictEqual(r.template.id, 'table_from_data'); assert.strictEqual(r.by, 'model');
});

t('validateParams：缺必填欄位', () => {
    const v = FP.validateParams('text_calc', {});
    assert.strictEqual(v.ok, false); assert.ok(v.errors.some((e) => e.indexOf('expression') >= 0));
});
t('validateParams：型別錯誤', () => {
    const v = FP.validateParams('svg_chart', { labels: 'a', values: [1] });
    assert.strictEqual(v.ok, false);
});
t('validateParams：未知欄位被拒', () => {
    const v = FP.validateParams('text_calc', { expression: '1+1', code: 'import os' });
    assert.strictEqual(v.ok, false); assert.ok(v.errors.some((e) => e.indexOf('未知欄位') >= 0));
});
t('validateParams：陣列上限', () => {
    const big = new Array(201).fill(1);
    const v = FP.validateParams('svg_chart', { labels: big.map(String), values: big });
    assert.strictEqual(v.ok, false);
});

t('buildScript：參數不進原始碼（只有 base64）', () => {
    const evil = '"); import os; os.system("rm -rf /") #';
    const b = FP.buildScript('text_calc', { expression: evil.slice(0, 0) + '1+1' });
    assert.strictEqual(b.ok, true);
    assert.ok(b.script.indexOf('os.system') < 0, '模板不得含使用者字串');
    // 參數本身只能以 base64 形式出現
    const b2 = FP.buildScript('table_from_data', { csv: 'a,b\n1,2', title: evil });
    assert.strictEqual(b2.ok, true);
    assert.ok(b2.script.indexOf('os.system') < 0, '使用者字串不得出現在原始碼');
    assert.ok(/base64\.b64decode\("[A-Za-z0-9+/=]+"\)/.test(b2.script));
});
t('buildScript：不合法參數回 ok:false', () => {
    const b = FP.buildScript('text_calc', {});
    assert.strictEqual(b.ok, false); assert.ok(Array.isArray(b.errors));
});
t('buildScript：每個模板都能組出含 FOOTER 的腳本', () => {
    const samples = {
        table_from_data: { csv: 'name,score\nA,3\nB,5', sort_by: 'score', desc: true, title: '成績' },
        svg_chart: { labels: ['一', '二'], values: [3, 5], title: '比較' },
        text_calc: { expression: '(3+4)*2**3' },
    };
    for (const id of Object.keys(samples)) {
        const b = FP.buildScript(id, samples[id]);
        assert.strictEqual(b.ok, true, id + ' ' + JSON.stringify(b.errors));
        assert.ok(b.script.indexOf('<<END_FA_BLOCKS>>') >= 0, id);
    }
});

t('parseBlocks：正常取出 blocks', () => {
    const out = 'hi\n<<FA_BLOCKS>>[{"kind":"text","text":"ok"},{"kind":"table","columns":["a"],"rows":[["1"]]}]<<END_FA_BLOCKS>>\n';
    const r = FP.parseBlocks(out);
    assert.strictEqual(r.ok, true); assert.strictEqual(r.blocks.length, 2); assert.strictEqual(r.blocks[1].kind, 'table');
});
t('parseBlocks：沒有標記回 ok:false', () => {
    assert.strictEqual(FP.parseBlocks('just text').ok, false);
});
t('parseBlocks：壞 JSON 回 ok:false', () => {
    assert.strictEqual(FP.parseBlocks('<<FA_BLOCKS>>[{bad<<END_FA_BLOCKS>>').ok, false);
});
t('parseBlocks：不認得的 kind 略過並警告', () => {
    const r = FP.parseBlocks('<<FA_BLOCKS>>[{"kind":"exec","x":1},{"kind":"text","text":"a"}]<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks.length, 1); assert.ok(r.warnings.length >= 1);
});
t('parseBlocks：超過 blocks 上限截斷', () => {
    const arr = []; for (let i = 0; i < 60; i++) arr.push({ kind: 'text', text: String(i) });
    const r = FP.parseBlocks('<<FA_BLOCKS>>' + JSON.stringify(arr) + '<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks.length, 50); assert.ok(r.warnings.some((w) => w.indexOf('截斷') >= 0));
});
t('parseBlocks：svg 格式不對或過大都略過', () => {
    const r = FP.parseBlocks('<<FA_BLOCKS>>[{"kind":"svg","svg":"<div>no</div>"},{"kind":"svg","svg":"<svg></svg>"}]<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks.length, 1);
});
t('parseBlocks：image 只收 data:image，video 只收 data:video 或 https', () => {
    const r = FP.parseBlocks('<<FA_BLOCKS>>[{"kind":"image","src":"file:///etc/passwd"},{"kind":"image","src":"data:image/png;base64,AAAA"},{"kind":"video","src":"http://x/a.mp4"},{"kind":"video","src":"https://x/a.mp4"}]<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks.length, 2);
    assert.strictEqual(r.blocks[0].kind, 'image'); assert.strictEqual(r.blocks[1].kind, 'video');
});
t('parseBlocks：表格列數與欄數上限', () => {
    const rows = []; for (let i = 0; i < 600; i++) rows.push(['x']);
    const r = FP.parseBlocks('<<FA_BLOCKS>>' + JSON.stringify([{ kind: 'table', columns: ['a'], rows }]) + '<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks[0].rows.length, 500);
});
t('parseBlocks：取最後一組標記（腳本前面印的假標記不算）', () => {
    const r = FP.parseBlocks('<<FA_BLOCKS>>[]<<END_FA_BLOCKS>>\n<<FA_BLOCKS>>[{"kind":"text","text":"真的"}]<<END_FA_BLOCKS>>');
    assert.strictEqual(r.blocks[0].text, '真的');
});

t('interpret：returncode≠0 回 ok:false 並帶 stderr', () => {
    const r = FP.interpret({ stdout: '', stderr: 'Traceback…', returncode: 1 }, { template: 'text_calc' });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.stderr, 'Traceback…');
});
t('interpret：成功回 blocks、viewers、ask_save', () => {
    const r = FP.interpret({ stdout: '<<FA_BLOCKS>>[{"kind":"text","text":"7"},{"kind":"svg","svg":"<svg></svg>"}]<<END_FA_BLOCKS>>', stderr: '', returncode: 0 }, { template: 'text_calc' });
    assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.viewers, ['text', 'inline-svg']); assert.strictEqual(r.ask_save, true);
});
t('viewerFor：未知 kind 退回 text', () => {
    assert.strictEqual(FP.viewerFor('nope'), 'text'); assert.strictEqual(FP.viewerFor('table'), 'table-viewer');
});

// ===== 補缺口（L0）=====
t('補缺口：planGapFill 把有既有路線的缺口對到路線，其餘標 ai_evaluate', () => {
    const plan = FP.planGapFill([{ module: 'numpy', reason: 'x' }, { module: 'foo', reason: 'y' }, { module: 'urllib', reason: 'z' }]);
    assert.strictEqual(plan[0].route, 'pyodide_package'); assert.deepStrictEqual(plan[0].packages, ['numpy']);
    assert.strictEqual(plan[1].action, 'ai_evaluate');
    assert.strictEqual(plan[2].route, 'browser_control');
});
t('補缺口：validateGlue 拒絕禁用呼叫、超行數、計畫外的 import／resolves', () => {
    const plan = FP.planGapFill([{ module: 'numpy', reason: '' }]);
    assert.strictEqual(FP.validateGlue({ resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: 'x = eval("1")' }, plan).ok, false);
    assert.strictEqual(FP.validateGlue({ resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: 'import os\nos.system("ls")' }, plan).ok, false);
    assert.strictEqual(FP.validateGlue({ resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: new Array(70).fill('x=1').join('\n') }, plan).ok, false);
    assert.strictEqual(FP.validateGlue({ resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: 'import pandas' }, plan).ok, false);
    assert.strictEqual(FP.validateGlue({ resolves: ['foo'], route: 'x', packages: [], code: 'x=1' }, plan).ok, false);
});
t('補缺口：合格的 glue 通過（計畫內的 numpy 可 import）', () => {
    const plan = FP.planGapFill([{ module: 'numpy', reason: '' }]);
    const v = FP.validateGlue({ resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: 'import numpy as np\nX = np.array([1])' }, plan);
    assert.strictEqual(v.ok, true, JSON.stringify(v.errors));
});
t('補缺口：parseGlueReply 從回覆取出 JSON；route none 明確回傳不硬寫', () => {
    const plan = FP.planGapFill([{ module: 'tkinter', reason: '' }]);
    const none = FP.parseGlueReply('好的：{"resolves":[],"route":"none","code":"","reason":"沒有 GUI"}', plan);
    assert.strictEqual(none.ok, false); assert.strictEqual(none.none, true);
    assert.strictEqual(FP.parseGlueReply('沒有 JSON', plan).ok, false);
});
t('補缺口：buildScript 帶 glue 時接在標頭之後、模板本體之前；沒有 glue 時與原來相同', () => {
    const plain = FP.buildScript('text_calc', { expression: '1+1' });
    const same = FP.buildScript('text_calc', { expression: '1+1' }, undefined);
    assert.strictEqual(plain.script, same.script);
    const g = FP.buildScript('text_calc', { expression: '1+1' }, { code: 'GLUE_MARK = 1' });
    assert.ok(g.script.indexOf('GLUE_MARK = 1') > -1);
    assert.ok(g.script.indexOf('GLUE_MARK = 1') < g.script.indexOf('import ast'));
});
t('補缺口：runTemplate 的 glue.resolves 會把已解決的缺口從 gaps 移除（替身 runner）', async () => {
    const runner = async () => ({ stdout: '<<FA_BLOCKS>>[{"kind":"text","text":"4"}]<<END_FA_BLOCKS>>', stderr: '', returncode: 0 });
    const withGlue = await FP.runTemplate('text_calc', { expression: '2+2' }, { runner, glue: { code: 'import numpy as np', resolves: ['numpy'] } });
    assert.strictEqual(withGlue.ok, true); assert.strictEqual(withGlue.gaps, undefined);
    const noGlue = await FP.runTemplate('text_calc', { expression: '2+2' }, { runner, glue: { code: 'import numpy as np', resolves: [] } });
    assert.ok(noGlue.gaps && noGlue.gaps.some((g) => g.module === 'numpy'));
});
t('補缺口：makeProposal 產生 JSONL；fromJsonl 讀回相同模板；缺行或壞 glue 被拒', () => {
    const glue = { resolves: ['numpy'], route: 'pyodide_package', packages: ['numpy'], code: 'import numpy as np' };
    const p = FP.makeProposal('text_calc', glue);
    assert.strictEqual(p.ok, true, JSON.stringify(p.errors)); assert.strictEqual(p.requires_user_consent, true);
    const back = FP.fromJsonl(p.jsonl);
    assert.strictEqual(back.ok, true); assert.strictEqual(back.template.id, p.id); assert.strictEqual(back.template.base, 'text_calc');
    assert.deepStrictEqual(back.template.glue.resolves, ['numpy']);
    assert.strictEqual(FP.fromJsonl(p.jsonl.split('\n').slice(0, 2).join('\n')).ok, false);
    assert.strictEqual(FP.fromJsonl(p.jsonl.replace('import numpy as np', 'x = eval("1")')).ok, false);
    assert.strictEqual(FP.makeProposal('text_calc', { resolves: ['x'], route: 'y', packages: [], code: 'exec(1)' }).ok, false);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
