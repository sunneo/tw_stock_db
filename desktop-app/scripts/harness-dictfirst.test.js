// node scripts/harness-dictfirst.test.js  (在 desktop-app/ 執行)
// 字典優先的嵌入階梯（embed_ladder_core）測試。純 Node，用假的嵌入器計數；不啟動 GUI、不碰真模型、不寫任何檔案。
// 真機命中率：未量。
const L = require('../renderer/src/catalog/embed_ladder_core.js');
const E = require('../renderer/src/catalog/embed_core.js');

let fail = 0; let count = 0;
const check = (name, cond, detail) => {
  count++;
  if (!cond) { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); } else console.log('ok  ', name);
};
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), [a, '!=', b]);

// 假嵌入器：記錄每次呼叫，回傳固定長度的向量（內容只跟查詢字數有關，方便比對）
const makeEmbed = () => {
  const calls = [];
  const fn = (q) => { calls.push(q); return Float32Array.from([q.length, 1, 0]); };
  fn.calls = calls;
  return fn;
};

// ---- 正規化 ----
eq('normKey 大小寫與底線', L.normKey('  Render_Chart  '), 'render chart');
eq('normKey 全形與連字號', L.normKey('Ｍａｔｈ-log'), 'math log');

// ---- 字典命中：嵌入呼叫數為 0 ----
const dict = { 'render chart': 'tool:render_chart' };
const embedA = makeEmbed();
const r1 = L.runLadder(['render_chart', '畫圖'], {
  dictFirst: true, dict, embed: embedA, bm25: { '畫圖': [{ id: 'x', score: 1 }, { id: 'y', score: 0.9 }] },
});
eq('字典命中的句子嵌入呼叫數為 0', embedA.calls, ['畫圖']);
eq('字典命中的句子不在 vecs 裡', r1.vecs.has('render_chart'), false);
eq('字典命中的 decision 來源是 dict', r1.decisions[0].source, 'dict');
eq('字典命中回傳 unitId', r1.decisions[0].unitId, 'tool:render_chart');

// ---- BM25 明確命中（無字典）：嵌入呼叫數為 0 ----
const embedB = makeEmbed();
const r2 = L.runLadder(['算對數'], {
  dictFirst: true, embed: embedB, bm25: { '算對數': [{ id: 'math.log2', score: 3 }, { id: 'math.log', score: 1.5 }] },
});
eq('BM25 明確命中時嵌入呼叫數為 0', embedB.calls.length, 0);
eq('BM25 明確命中 source', r2.decisions[0].source, 'bm25');

// ---- BM25 不明確 → 未命中，嵌入呼叫數為 1 ----
const embedC = makeEmbed();
const r3 = L.runLadder(['模糊句'], {
  dictFirst: true, embed: embedC, bm25: { '模糊句': [{ id: 'a', score: 2 }, { id: 'b', score: 1.8 }] },
});
eq('BM25 不明確（差距不到 margin）→ 嵌入 1 次', embedC.calls.length, 1);
eq('未命中的 decision 來源是 embed', r3.decisions[0].source, 'embed');

// ---- 完全沒有 BM25 結果 → 未命中 ----
const embedD = makeEmbed();
const r4 = L.runLadder(['完全沒見過'], { dictFirst: true, embed: embedD, bm25: {} });
eq('沒有任何 BM25 結果 → 嵌入 1 次', embedD.calls.length, 1);
eq('未命中時 embedCalls 計數 1', r4.embedCalls, 1);

// ---- 合約閘：第一名沒過型別合約 → 不算命中 ----
const embedE = makeEmbed();
L.runLadder(['合約不過'], {
  dictFirst: true, embed: embedE, contractOk: (id) => id !== 'bad',
  bm25: { '合約不過': [{ id: 'bad', score: 5 }, { id: 'z', score: 1 }] },
});
eq('第一名沒過合約 → 嵌入 1 次', embedE.calls.length, 1);

// ---- 同一句查詢去重：只嵌入一次 ----
const embedF = makeEmbed();
const r5 = L.runLadder(['未知', '未知', '未知'], { dictFirst: true, embed: embedF, bm25: {} });
eq('重複查詢只嵌入一次', embedF.calls.length, 1);
eq('去重後 embedCalls 為 1', r5.embedCalls, 1);

// ---- 選項關閉（預設）：與舊行為逐項相同 ----
// 舊行為：呼叫端先把所有（去重後的）查詢全部嵌入，結果是 查詢 → 向量。
const queries = ['render_chart', '畫圖', '算對數', '模糊句', '完全沒見過', '畫圖'];
const legacyEmbed = makeEmbed();
const legacy = new Map();
for (const q of new Set(queries)) legacy.set(q, legacyEmbed(q));

const embedOff = makeEmbed();
const off = L.runLadder(queries, {
  dictFirst: false, dict, embed: embedOff,
  bm25: { '畫圖': [{ id: 'x', score: 1 }, { id: 'y', score: 0.9 }], '算對數': [{ id: 'math.log2', score: 3 }, { id: 'math.log', score: 1.5 }] },
});
eq('關閉時嵌入呼叫數 = 去重後查詢數（與舊行為相同）', embedOff.calls.length, legacyEmbed.calls.length);
eq('關閉時嵌入呼叫順序與舊行為相同', embedOff.calls, legacyEmbed.calls);
eq('關閉時 vecs 的鍵與舊行為相同', Array.from(off.vecs.keys()), Array.from(legacy.keys()));
let sameVecs = true;
for (const [q, v] of legacy) { const w = off.vecs.get(q); if (!w || w.length !== v.length || w.some((x, i) => x !== v[i])) sameVecs = false; }
check('關閉時每個查詢的向量與舊行為逐項相同', sameVecs);
check('關閉時 decisions 全為 embed', off.decisions.every((d) => d.source === 'embed'));

// ---- 門檻與 margin 是參數 ----
const sr1 = L.suggestRecord('畫圖', E.rankDense(Float32Array.from([1, 0]), new Map([['a', Float32Array.from([0.6, 0.8])]])), {});
check('預設門檻 0.55：0.6 過門檻', sr1 !== null && sr1.threshold === 0.55, sr1);
const sr2 = L.suggestRecord('畫圖', [{ id: 'a', score: 0.5 }], {});
eq('低於門檻 0.55 不產生建議', sr2, null);
const sr3 = L.suggestRecord('畫圖', [{ id: 'a', score: 0.5 }], { threshold: 0.4 });
check('門檻可由參數調整', sr3 !== null && sr3.unitId === 'a', sr3);

// ---- 建議紀錄：含相似度與來源，不改字典 ----
const dictBefore = JSON.stringify(dict);
const rec = L.suggestRecord('幫我畫圖', [{ id: 'tool:render_chart', score: 0.7123456 }], { threshold: 0.55 });
check('建議紀錄含 kind、查詢、單元 id', rec && rec.kind === 'embed-suggestion' && rec.query === '幫我畫圖' && rec.unitId === 'tool:render_chart', rec);
eq('建議紀錄相似度四位小數', rec.similarity, 0.7123);
eq('建議紀錄來源是 embed', rec.source, 'embed');
eq('建議紀錄 written 固定為 false', rec.written, false);
const list0 = [];
const list1 = L.appendSuggestion(list0, rec);
eq('appendSuggestion 不改原清單', list0.length, 0);
eq('appendSuggestion 加進新清單', list1.length, 1);
eq('appendSuggestion null 紀錄不加', L.appendSuggestion(list1, null).length, 1);
eq('建議紀錄不改字典', JSON.stringify(dict), dictBefore);

// ---- 缺嵌入器時未命中會明確報錯，不默默吞掉 ----
let threw = false; try { L.runLadder(['沒見過'], { dictFirst: true, bm25: {} }); } catch (e) { threw = /嵌入器/.test(e.message); }
check('未命中且沒有嵌入器 → 明確報錯', threw);

console.log('\nharness-dictfirst: ' + (count - fail) + '/' + count + ' passed' + (fail ? ', ' + fail + ' FAILED' : ''));
process.exit(fail ? 1 : 0);
