// docview_target.test.js — /view 對象解析的 node 測試（三種來源、優先序、各類型、沒有對象）。
// 執行：node renderer/src/docview/docview_target.test.js
'use strict';
const assert = require('assert');
const T = require('./docview_target.js');

let n = 0;
function ok(name, fn) { fn(); n++; console.log('ok - ' + name); }

const rec = (id, filename, t) => ({ id, filename, createdAt: t || 0 });
const cardMsg = (id, filename) => {
  const m = { role: 'assistant', content: '' };
  Object.defineProperty(m, '_downloadFile', { value: { id, filename }, enumerable: false, configurable: true });
  return m;
};

ok('viewerKind：各類型分派', () => {
  assert.strictEqual(T.viewerKind('a.docx'), 'docx');
  assert.strictEqual(T.viewerKind('A.DOCX'), 'docx');
  assert.strictEqual(T.viewerKind('a.pptx'), 'pptx');
  assert.strictEqual(T.viewerKind('a.pdf'), 'pdf');
  ['x.xlsx', 'x.csv', 'x.tsv', 'x.json', 'x.jsonc', 'x.yaml', 'x.yml', 'x.toml'].forEach((f) => assert.strictEqual(T.viewerKind(f), 'data', f));
  assert.strictEqual(T.viewerKind('clip.mp4'), null);
  assert.strictEqual(T.viewerKind('archive.zip'), null);
  assert.strictEqual(T.viewerKind('page.html'), null, 'html 不在檢視器裡執行');
  assert.strictEqual(T.viewerKind(''), null);
  assert.strictEqual(T.viewerKind(undefined), null);
});

ok('viewerKind：svg、點陣圖、md、純文字與程式碼', () => {
  assert.strictEqual(T.viewerKind('logo.svg'), 'svg');
  ['a.png', 'a.PNG', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.bmp'].forEach((f) => assert.strictEqual(T.viewerKind(f), 'image', f));
  ['readme.md', 'NOTES.MARKDOWN'].forEach((f) => assert.strictEqual(T.viewerKind(f), 'md', f));
  ['a.txt', 'a.log', 'a.ini', 'a.xml', 'main.py', 'app.ts', 'x.cpp', 'run.ps1', 'q.sql', 'style.css'].forEach((f) => assert.strictEqual(T.viewerKind(f), 'txt', f));
  // 既有類型不受影響
  assert.strictEqual(T.viewerKind('x.json'), 'data');
  assert.strictEqual(T.viewerKind('x.yml'), 'data');
});

ok('各類型經對象解析：svg、圖、md、txt 都分派到對應種類', () => {
  [['a.svg', 'svg'], ['b.jpg', 'image'], ['c.md', 'md'], ['d.txt', 'txt']].forEach(([f, k]) => {
    const r = T.resolveViewTarget({ attachments: [{ id: f, filename: f }], messages: [], cacheRecs: [] });
    assert.strictEqual(r.candidates[0].kind, k, f);
  });
});

ok('最近可檢視清單：新類型會被選到，mp4 仍跳過', () => {
  const recs = [rec('v', 'clip.mp4', 100), rec('m', 'notes.md', 50)];
  const r = T.resolveViewTarget({ messages: [], cacheRecs: recs });
  assert.strictEqual(r.source, 'recent');
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['m']);
});

ok('接受副檔名清單涵蓋每個支援的類型', () => {
  ['.docx', '.pptx', '.pdf', '.xlsx', '.csv', '.svg', '.png', '.jpg', '.jpeg', '.md', '.txt', '.py'].forEach((e) => assert.ok(T.ACCEPT.split(',').includes(e), e));
  assert.ok(T.KIND_LABEL.indexOf('svg') >= 0 && T.KIND_LABEL.indexOf('md') >= 0);
});

ok('來源一：這次指令帶的附件，最優先（即使快取與回應卡片也有）', () => {
  const r = T.resolveViewTarget({
    attachments: [{ id: 'a1', filename: 'deck.pptx' }],
    nameArg: '',
    messages: [cardMsg('c1', 'other.docx')],
    cacheRecs: [rec('r1', 'old.pdf', 5)],
  });
  assert.strictEqual(r.source, 'attachment');
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['a1']);
  assert.strictEqual(r.candidates[0].kind, 'pptx');
  assert.strictEqual(r.ask, false);
});

ok('來源一：多個附件全部用上，最多 5 個', () => {
  const atts = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: 'a' + i, filename: 'f' + i + '.docx' }));
  const r = T.resolveViewTarget({ attachments: atts, messages: [], cacheRecs: [] });
  assert.strictEqual(r.candidates.length, T.MAX_ATTACH);
  assert.strictEqual(r.ask, false);
});

ok('來源二：有檔名→快取同名（不分大小寫）或 id 相同', () => {
  const recs = [rec('x1', 'Report.DOCX', 1), rec('x2', 'other.pdf', 9)];
  const r1 = T.resolveViewTarget({ nameArg: 'report.docx', cacheRecs: recs, messages: [] });
  assert.strictEqual(r1.source, 'name');
  assert.deepStrictEqual(r1.candidates.map((c) => c.id), ['x1']);
  const r2 = T.resolveViewTarget({ nameArg: '"x2"', cacheRecs: recs, messages: [] });
  assert.strictEqual(r2.source, 'name');
  assert.deepStrictEqual(r2.candidates.map((c) => c.id), ['x2']);
});

ok('來源二：檔名只是部分相符時也找得到；同名多筆要問使用者', () => {
  const recs = [rec('p1', 'cvc-v1.pptx', 1), rec('p2', 'cvc-v2.pptx', 2)];
  const r = T.resolveViewTarget({ nameArg: 'cvc', cacheRecs: recs, messages: [] });
  assert.strictEqual(r.source, 'name');
  assert.strictEqual(r.candidates.length, 2);
  assert.strictEqual(r.ask, true);
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['p2', 'p1'], '最近的排前面');
});

ok('來源二：給了檔名但找不到 → source none，不往下退回別的檔案', () => {
  const r = T.resolveViewTarget({ nameArg: '不存在.docx', cacheRecs: [rec('r', 'a.docx', 1)], messages: [cardMsg('c', 'b.docx')] });
  assert.strictEqual(r.source, 'none');
  assert.strictEqual(r.candidates.length, 0);
});

ok('來源三：最近一次回應裡的檔案卡片（只看最後一則使用者訊息之後）', () => {
  const messages = [
    cardMsg('old', 'stale.docx'),
    { role: 'user', content: '下一個問題' },
    cardMsg('new', 'fresh.pptx'),
  ];
  const r = T.resolveViewTarget({ attachments: [], nameArg: '', messages, cacheRecs: [rec('r', 'a.pdf', 9)] });
  assert.strictEqual(r.source, 'response');
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['new']);
  assert.strictEqual(r.candidates[0].kind, 'pptx');
  assert.strictEqual(r.ask, false);
});

ok('來源三：同一則回應有多張卡片→ask；重複卡片只留一筆', () => {
  const messages = [{ role: 'user', content: 'q' }, cardMsg('a', 'x.docx'), cardMsg('b', 'y.pdf'), cardMsg('a', 'x.docx')];
  const r = T.resolveViewTarget({ messages, cacheRecs: [] });
  assert.strictEqual(r.source, 'response');
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['a', 'b']);
  assert.strictEqual(r.ask, true);
});

ok('來源四：沒附件、沒檔名、沒卡片 → 快取最近一個可檢視的檔案（跳過不能檢視的）', () => {
  const recs = [rec('m', 'clip.mp4', 100), rec('d', 'data.xlsx', 50), rec('p', 'old.pdf', 10)];
  const r = T.resolveViewTarget({ messages: [{ role: 'user', content: 'q' }], cacheRecs: recs });
  assert.strictEqual(r.source, 'recent');
  assert.deepStrictEqual(r.candidates.map((c) => c.id), ['d']);
  assert.strictEqual(r.candidates[0].kind, 'data');
  assert.strictEqual(r.ask, false);
});

ok('優先序：附件 > 檔名 > 回應卡片 > 快取', () => {
  const recs = [rec('nm', 'want.pdf', 1)];
  const card = [cardMsg('cd', 'card.docx')];
  assert.strictEqual(T.resolveViewTarget({ attachments: [{ id: 'at', filename: 'a.xlsx' }], nameArg: 'want.pdf', messages: card, cacheRecs: recs }).source, 'attachment');
  assert.strictEqual(T.resolveViewTarget({ nameArg: 'want.pdf', messages: card, cacheRecs: recs }).source, 'name');
  assert.strictEqual(T.resolveViewTarget({ messages: card, cacheRecs: recs }).source, 'response');
  assert.strictEqual(T.resolveViewTarget({ messages: [], cacheRecs: recs }).source, 'recent');
});

ok('各類型：docx、pptx、pdf、資料類經由對象解析都能分派到正確種類', () => {
  const cases = [['word.docx', 'docx'], ['slides.pptx', 'pptx'], ['paper.pdf', 'pdf'], ['sheet.xlsx', 'data']];
  cases.forEach(([f, k]) => {
    const r = T.resolveViewTarget({ attachments: [{ id: f, filename: f }], messages: [], cacheRecs: [] });
    assert.strictEqual(r.candidates[0].kind, k, f);
  });
});

ok('各類型：不能檢視的格式仍被解析出來（kind null），由呼叫端說明', () => {
  const r = T.resolveViewTarget({ attachments: [{ id: 'v', filename: 'clip.mp4' }], messages: [], cacheRecs: [] });
  assert.strictEqual(r.source, 'attachment');
  assert.strictEqual(r.candidates[0].kind, null);
});

ok('沒有對象：沒附件、沒檔名、沒卡片、快取空或只有不能檢視的檔案', () => {
  assert.strictEqual(T.resolveViewTarget({}).source, 'none');
  const r = T.resolveViewTarget({ messages: [{ role: 'user', content: 'q' }], cacheRecs: [rec('m', 'clip.mp4', 1)] });
  assert.strictEqual(r.source, 'none');
  assert.strictEqual(r.candidates.length, 0);
});

ok('輸入不完整不丟例外（null、缺欄位）', () => {
  assert.strictEqual(T.resolveViewTarget(null).source, 'none');
  assert.strictEqual(T.resolveViewTarget({ attachments: [null, {}], messages: [null], cacheRecs: [null, {}] }).source, 'none');
});

console.log('\n' + n + ' checks passed');
