'use strict';
// 執行：node renderer/src/tools/fap_overview_core.test.js
const assert = require('assert');
const F = require('./fap_overview_core.js');

let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok - ' + name); }

t('略過版本庫、套件、建置輸出與 worktree 副本', () => {
    assert.strictEqual(F.shouldSkip('.git'), true);
    assert.strictEqual(F.shouldSkip('node_modules'), true);
    assert.strictEqual(F.shouldSkip('dist'), true);
    assert.strictEqual(F.shouldSkip('worktrees', '.claude/worktrees'), true);
    assert.strictEqual(F.shouldSkip('worktrees', '.claude/worktrees/x/y'), true);
    assert.strictEqual(F.shouldSkip('settings.json', '.claude/settings.json'), false);
    assert.strictEqual(F.shouldSkip('src'), false);
});

t('萬用查詢：空字串、*、.、**、*.* 都列全部；一般關鍵字不是', () => {
    for (const q of ['', '  ', '*', '.', '**', '*.*', undefined, null]) assert.strictEqual(F.isMatchAll(q), true, JSON.stringify(q));
    assert.strictEqual(F.isMatchAll('readme'), false);
    assert.strictEqual(F.isMatchAll('.js'), false);
});

const sample = [
    { rel: 'README.md', type: 'file' },
    { rel: 'package.json', type: 'file' },
    { rel: 'src', type: 'directory' },
    { rel: 'src/a.js', type: 'file' },
    { rel: 'src/b.js', type: 'file' },
    { rel: 'src/lib', type: 'directory' },
    { rel: 'src/lib/deep', type: 'directory' },
    { rel: 'src/lib/deep/c.ts', type: 'file' },
    { rel: 'test', type: 'directory' },
    { rel: 'test/t.js', type: 'file' },
];

t('summarize：根與各層計數正確', () => {
    const s = F.summarize(sample, { depth: 3 });
    assert.strictEqual(s.totalFiles, 6);
    assert.strictEqual(s.totalDirs, 4);
    assert.ok(s.text.startsWith('（存取點根目錄）：2 個檔案、2 個子資料夾'), s.text);
    assert.ok(s.text.includes('src/（2 個檔案、1 個子資料夾）'), s.text);
    assert.ok(s.text.includes('  lib/（0 個檔案、1 個子資料夾）'), s.text);
    assert.ok(s.text.includes('    deep/（1 個檔案）'), s.text);
    assert.strictEqual(s.truncated, false);
});

t('summarize：depth 之外不逐一列，標「更深層未展開」', () => {
    const s = F.summarize(sample, { depth: 2 });
    assert.ok(!s.text.includes('deep/'), s.text);
    assert.ok(s.text.includes('lib/（0 個檔案、1 個子資料夾；更深層未展開）'), s.text);
});

t('summarize：副檔名統計由多到少', () => {
    const s = F.summarize(sample, { depth: 3 });
    assert.strictEqual(s.exts[0].ext, '.js');
    assert.strictEqual(s.exts[0].count, 3);
});

t('summarize：超過行數上限就截斷並說明剩幾行', () => {
    const many = [];
    for (let i = 0; i < 300; i++) many.push({ rel: 'd' + i, type: 'directory' });
    const s = F.summarize(many, { depth: 1, maxLines: 50 });
    assert.strictEqual(s.truncated, true);
    assert.strictEqual(s.lines.length, 50);
    assert.ok(s.lines[49].includes('還有'), s.lines[49]);
});

t('summarize：空輸入不壞', () => {
    const s = F.summarize([], {});
    assert.strictEqual(s.totalFiles, 0);
    assert.ok(s.text.includes('0 個檔案'));
});

t('pickDocs：依固定順序挑專案說明與設定檔，大小寫不敏感', () => {
    const got = F.pickDocs(['src', 'package.json', 'readme.MD', 'notes.txt', 'Makefile']);
    assert.deepStrictEqual(got, ['readme.MD', 'package.json', 'Makefile']);
    assert.deepStrictEqual(F.pickDocs([]), []);
});

t('headOf：行數與字數上限，回報是否截斷', () => {
    const txt = Array.from({ length: 100 }, (_, i) => 'line ' + i).join('\n');
    const h = F.headOf(txt, 100000, 10);
    assert.strictEqual(h.text.split('\n').length, 10);
    assert.strictEqual(h.truncated, true);
    const short = F.headOf('hi', 2500, 60);
    assert.strictEqual(short.text, 'hi');
    assert.strictEqual(short.truncated, false);
    const longChars = F.headOf('x'.repeat(5000), 300, 60);
    assert.strictEqual(longChars.text.length, 300);
    assert.strictEqual(longChars.truncated, true);
});

console.log(`\n${passed} passed`);
