// node renderer/src/chat/router_reply.test.js
// 測試資料是 2026-12-04 實測的真實路由器回應（scripts/eval/root-router-variants.eval.js）。
'use strict';
const assert = require('assert');
const R = require('./router_reply.js');
let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

// 實測：關掉推理（enable_thinking=false）→ 1 秒內輸出，finish=stop
const REAL_NOTHINK = '{"tools":["list_file_access_points"],"domains":["file_access_points"],"reason":"查詢使用者已授權的檔案存取點清單"}';
// 實測：max_tokens 6000 且開著推理 → finish=stop，content 是 JSON（推理在另一欄）
const REAL_THINK_LONG = '{"tools": ["list_file_access_points"], "domains": ["file_access_points"], "reason": "列出已授權的 File Access Point 清單，讓使用者確認或選擇要查看的存取點"}';

it('請求一律關掉推理，且 max_tokens 與 stream 固定', () => {
  const b = R.requestBody({ model: 'm', system: 'S', user: 'U' });
  assert.deepStrictEqual(b.chat_template_kwargs, { enable_thinking: false });
  assert.strictEqual(b.max_tokens, 1500);
  assert.strictEqual(b.stream, false);
  assert.strictEqual(b.temperature, 0);
  assert.deepStrictEqual(b.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
});

it('實測的真實回應（關掉推理）能判讀成功，domains 與 tools 正確', () => {
  const c = R.classifyReply({ content: REAL_NOTHINK, finish: 'stop' });
  assert.strictEqual(c.ok, true);
  assert.deepStrictEqual(c.parsed.domains, ['file_access_points']);
  assert.deepStrictEqual(c.parsed.tools, ['list_file_access_points']);
});

it('實測的真實回應（長輸出）也能判讀', () => {
  const c = R.classifyReply({ content: REAL_THINK_LONG, finish: 'stop' });
  assert.strictEqual(c.ok, true);
  assert.deepStrictEqual(c.parsed.domains, ['file_access_points']);
});

it('實測的失敗：推理用完、content 為空、finish=length → empty-length（不整輪重問）', () => {
  const c = R.classifyReply({ content: '', finish: 'length' });
  assert.deepStrictEqual(c, { ok: false, reason: 'empty-length' });
  assert.ok(R.failureText(c.reason).includes('用完了輸出長度'));
});

it('空回應但不是 length → empty', () => {
  assert.strictEqual(R.classifyReply({ content: '  ', finish: 'stop' }).reason, 'empty');
  assert.strictEqual(R.classifyReply({ content: null, finish: 'stop' }).reason, 'empty');
});

it('內容前有說明文字，JSON 夾在中間 → 仍能取出', () => {
  const c = R.classifyReply({ content: '好的，以下是結果：\n' + REAL_NOTHINK + '\n希望有幫助', finish: 'stop' });
  assert.strictEqual(c.ok, true);
  assert.deepStrictEqual(c.parsed.domains, ['file_access_points']);
});

it('程式碼圍欄包住的 JSON → 能取出', () => {
  const c = R.classifyReply({ content: '```json\n' + REAL_NOTHINK + '\n```', finish: 'stop' });
  assert.strictEqual(c.ok, true);
});

it('純文字、沒有 JSON 物件 → not-json（交給字詞比對，不再重問）', () => {
  const c = R.classifyReply({ content: '我覺得應該用檔案存取的領域', finish: 'stop' });
  assert.deepStrictEqual(c, { ok: false, reason: 'not-json' });
});

it('欄位缺漏時 tools／domains 補成空陣列', () => {
  const c = R.classifyReply({ content: '{"reason":"x"}', finish: 'stop' });
  assert.deepStrictEqual(c.parsed.domains, []);
  assert.deepStrictEqual(c.parsed.tools, []);
});

it('字詞比對選領域：依候選排名取領域、去重、只留存在的', () => {
  const known = { coding: {}, file_access_points: {} };
  const cands = [
    { name: 'a', domain: 'file_access_points' },
    { name: 'b', domain: 'file_access_points' },
    { name: 'c', domain: 'gone_domain' },
    { name: 'd', domain: 'coding' },
  ];
  assert.deepStrictEqual(R.lexicalDomains(cands, known, 2), ['file_access_points', 'coding']);
  assert.deepStrictEqual(R.lexicalDomains([], known, 2), []);
  assert.deepStrictEqual(R.lexicalDomains(cands, undefined, 2), []);
});

it('領域線索：接手這個專案 → 程式設計（字詞比對在工具層級選不到的情況）', () => {
  const known = { coding: {}, desktop_ops: {}, file_access_points: {} };
  assert.deepStrictEqual(R.domainsByCue('接手這個專案', known, 2), ['coding']);
});

it('領域線索：看一下某個存取點有什麼 → 存取點相關領域', () => {
  const known = { coding: {}, desktop_ops: {}, file_access_points: {} };
  const got = R.domainsByCue('看一下某個存取點有什麼', known, 2);
  assert.ok(got.includes('file_access_points'), JSON.stringify(got));
});

it('領域線索：只指到存在的領域；沒有線索就不猜', () => {
  assert.deepStrictEqual(R.domainsByCue('接手這個專案', { desktop_ops: {} }, 2), []);
  assert.deepStrictEqual(R.domainsByCue('你好，今天天氣如何', { coding: {}, file_access_points: {} }, 2), []);
});

console.log('ALL ' + n + ' PASS');
