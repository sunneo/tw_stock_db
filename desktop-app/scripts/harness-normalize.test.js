// node scripts/harness-normalize.test.js  (在 desktop-app/ 執行)
// 離線 harness 的語言正規化層：同組改寫正規化後要相同；正規化後的分解結果要和標準句的分解一致。
const N = require('../renderer/src/harness/normalize_core.js');
const TABLE = require('../renderer/src/harness/normalize.json');
const S = require('../renderer/src/video/video_semantics.js');

let fail = 0; let count = 0;
const eq = (name, a, b) => {
  count++;
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) { fail++; console.log('FAIL', name, JSON.stringify(a), '!=', JSON.stringify(b)); } else console.log('ok  ', name);
};

// 影片領域的狀態（與 video_semantics.test.js 同形）
const ST = { duration: 60, now: 12, cues: [{ start: 5, end: 10, text: 'a' }, { start: 12, end: 20, text: 'b' }, { start: 40, end: 50, text: 'c' }], clips: [{ in: 0, out: 20, name: 'x' }, { in: 0, out: 40, name: 'y' }] };
const norm = (t) => N.normalizeProblem(t, TABLE).text;
const ops = (t) => S.decompose(t, ST).intents.map((x) => [x.op, x.args]);

// 改寫組：第一句是標準句，其餘是同一意圖的說法（口語、同義詞、禮貌詞）
const GROUPS = [
  ['刪掉前半段', ['移除前半段', '請拿掉前半段吧', '麻煩去除前半段，謝謝']],
  ['在正中間分割', ['在正中間切一刀', '請在正中間剪開吧', '在正中間一分為二，謝謝']],
  ['從 0:10 到 0:40 產生逐字稿', ['從 0:10 到 0:40 轉成文字', '請從 0:10 到 0:40 生成逐字稿吧', '從 0:10 到 0:40 生成逐字稿，謝謝']],
  ['把 0:10 到 0:30 的逐字稿用英文配音', ['把 0:10 到 0:30 的逐字稿用英文朗讀', '請把 0:10 到 0:30 的逐字稿用英文念出來吧', '把 0:10 到 0:30 的逐字稿用英文語音合成']],
  ['第 2 個片段加圓圈展開轉場 1.5 秒', ['第 2 個片段加圓圈展開過場 1.5 秒', '麻煩第 2 個片段加圓圈展開轉場效果 1.5 秒', '第 2 個片段加圓圈展開過場效果 1.5 秒吧']],
  ['刪掉最後 10 秒', ['移除最後 10 秒', '請砍掉最後 10 秒吧', '砍掉最後 10 秒，謝謝']],
  ['逐字稿整體提早 2 秒', ['逐字稿整體提前 2 秒', '請逐字稿整體提前 2 秒吧', '請逐字稿整體提早 2 秒，謝謝']]
];

GROUPS.forEach(([std, variants], i) => {
  const stdNorm = norm(std);
  // 斷言 1：同組改寫正規化後相同（都等於標準句的正規化結果）
  eq(`G${i + 1} 同組正規化後相同`, variants.map(norm), variants.map(() => stdNorm));
  // 斷言 2：正規化後的分解結果與標準句的分解一致（用現有 FaHarness 的影片領域分解，不改它）
  eq(`G${i + 1} 正規化後分解與原句一致`, variants.map((v) => ops(norm(v))), variants.map(() => ops(std)));
  // 斷言 3：標準句本身分解得出意圖（否則斷言 2 沒有意義）
  eq(`G${i + 1} 標準句有分解結果`, ops(std).length > 0, true);
});

// 子句切割與填充剝除（不靠表也成立）
eq('無表只切子句（不剝填充）', N.normalizeProblem('前半段刪掉，謝謝').clauses, ['前半段刪掉', '謝謝']);
eq('有表才剝填充', N.normalizeProblem('前半段刪掉，謝謝', TABLE).clauses, ['前半段刪掉']);
eq('全形數字與冒號轉半形', N.normalizeProblem('從０:１０到０:４０刪掉').text, '從0:10到0:40刪掉');
eq('長變體優先（切一刀 不被 切 先吃掉）', N.normalizeProblem('切一刀', { synonyms: [{ from: ['切', '切一刀'], to: '分割' }] }).text, '分割');
eq('單次替換不連鎖（刪掉 不會再被當成變體）', N.normalizeProblem('移除', { synonyms: [{ from: ['移除'], to: '刪掉' }, { from: ['刪掉'], to: '分割' }] }).text, '刪掉');
eq('每條同義詞有來源註解', TABLE.synonyms.every((e) => typeof e.source === 'string' && e.source.length > 0), true);
eq('表內每個變體單獨正規化都換成它的標準詞', TABLE.synonyms.every((e) => e.from.every((f) => N.normalizeProblem(f, TABLE).text === e.to)), true);

console.log(fail ? `${fail} failed (of ${count})` : `all passed (${count})`);
if (fail) process.exitCode = 1;
