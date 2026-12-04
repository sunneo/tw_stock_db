// node renderer/src/chat/tool_run.test.js
'use strict';
const assert = require('assert');
const T = require('./tool_run.js');

let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: args || '{}' } }] });
const res = (id, content) => ({ role: 'tool', tool_call_id: id, content });
const text = (content) => ({ role: 'assistant', content });
const clone = (x) => JSON.parse(JSON.stringify(x));

it('一次工具呼叫加結果 → 一個框', () => {
  const msgs = [{ role: 'user', content: '找檔' }, call('a', 'fap_find_file', '{"q":"x"}'), res('a', 'ok'), text('找到了')];
  const g = T.groupToolRuns(msgs);
  assert.strictEqual(g.length, 3);
  assert.strictEqual(g[0].run, false);
  assert.strictEqual(g[1].run, true);
  assert.strictEqual(g[1].msgs.length, 2);
  assert.strictEqual(g[2].run, false);
  assert.strictEqual(g[2].msg.content, '找到了');
});

it('連續多次工具呼叫與結果 → 仍是同一個框', () => {
  const msgs = [call('1', 'fap_find_file'), res('1', 'r1'), call('2', 'fap_find_file'), res('2', 'r2'), call('3', 'fap_find_file'), res('3', 'r3')];
  const g = T.groupToolRuns(msgs);
  assert.strictEqual(g.length, 1);
  assert.strictEqual(g[0].run, true);
  assert.strictEqual(g[0].msgs.length, 6);
  const e = T.runEntries(g[0].msgs);
  assert.strictEqual(e.length, 6);
  assert.deepStrictEqual(e.map((x) => x.kind), ['call', 'result', 'call', 'result', 'call', 'result']);
});

it('模型文字回答會把紀錄框切成兩個', () => {
  const msgs = [call('1', 'a'), res('1', 'x'), text('中間說明'), call('2', 'b'), res('2', 'y')];
  const g = T.groupToolRuns(msgs);
  assert.deepStrictEqual(g.map((x) => x.run), [true, false, true]);
});

it('沒有工具呼叫的純結果不成框；純文字訊息不動', () => {
  const g = T.groupToolRuns([text('hi'), res('zz', 'orphan')]);
  assert.deepStrictEqual(g.map((x) => x.run), [false, false]);
});

it('委派（delegate_to_subagent）那一則與它的結果不收，前後的根層級工具各自成框', () => {
  const msgs = [call('1', 'fap_find_file'), res('1', 'r'), call('d', 'delegate_to_subagent', '{"domain":"x"}'), res('d', 'done'), call('2', 'fap_read_file'), res('2', 'r2')];
  const g = T.groupToolRuns(msgs);
  assert.deepStrictEqual(g.map((x) => x.run), [true, false, false, true]);
  assert.strictEqual(g[0].msgs.length, 2);
  assert.strictEqual(g[1].msg.tool_calls[0].function.name, 'delegate_to_subagent');
  assert.strictEqual(g[2].msg.tool_call_id, 'd');
  assert.strictEqual(g[3].msgs.length, 2);
});

it('文字式委派 [CALL: delegate_to_subagent(...)] 也不收', () => {
  const g = T.groupToolRuns([text('[CALL: delegate_to_subagent({"domain":"x"})]'), res('call_text_9', 'ok')]);
  assert.deepStrictEqual(g.map((x) => x.run), [false, false]);
});

it('帶特殊顯示旗標的結果（圖片）也收進同一框，isRich 標出來讓畫面用原本卡片渲染', () => {
  const img = res('i', '[Tool 畫圖 已產生一張圖]');
  Object.defineProperty(img, '_displayDataUrl', { value: 'data:image/png;base64,AAAA', enumerable: false, configurable: true });
  const msgs = [call('1', 'a'), res('1', 'x'), call('i', 'render_chart'), img, call('2', 'b'), res('2', 'y')];
  const g = T.groupToolRuns(msgs);
  assert.deepStrictEqual(g.map((x) => x.run), [true]);
  assert.strictEqual(g[0].msgs.length, 6);
  assert.strictEqual(g[0].msgs[3], img);
  assert.strictEqual(T.isRich(img), true);
  assert.strictEqual(T.isRich(res('1', 'x')), false);
});

it('進度卡片（_progressWidget）與下載卡（_downloadFile）也收進框，不再把框切斷', () => {
  const card = { role: 'tool', tool_call_id: '1', content: '' };
  Object.defineProperty(card, '_progressWidget', { value: { title: 't' }, enumerable: false, configurable: true });
  const dl = res('2', '匯出完成');
  Object.defineProperty(dl, '_downloadFile', { value: { name: 'a.pdf' }, enumerable: false, configurable: true });
  const g = T.groupToolRuns([call('1', 'a'), card, call('2', 'export'), dl]);
  assert.deepStrictEqual(g.map((x) => x.run), [true]);
  assert.strictEqual(g[0].msgs.length, 4);
});

it('模型訊息上的 _reasoningDisplay（非可枚舉）不影響收框', () => {
  const c = call('1', 'fap_find_file');
  Object.defineProperty(c, '_reasoningDisplay', { value: '思考過程', enumerable: false, configurable: true });
  const g = T.groupToolRuns([c, res('1', 'x'), text('完成')]);
  assert.deepStrictEqual(g.map((x) => x.run), [true, false]);
  assert.strictEqual(g[0].msgs.length, 2);
});

it('配到領域（根層級直接呼叫）與沒配到領域（改道結果）產生的訊息形狀相同，都收成一框', () => {
  // 配到領域：根層級直接執行，訊息是一般的 tool_calls 加 tool 結果
  const routed = [{ role: 'user', content: '看一下' }, call('a', 'fap_find_file', '{"ref":"fap:x"}'), res('a', '{"ok":true}'), call('b', 'big_content', '{"page":2}'), res('b', 'page 2'), text('答')];
  // 沒配到領域：改道交給預設領域，根層級仍留下工具結果（_rootCallRedirect 的 JSON）
  const redirected = [{ role: 'user', content: '看一下' }, call('c', 'fap_find_file'), res('c', '{"ok":false,"redirected":true}'), text('答')];
  assert.deepStrictEqual(T.groupToolRuns(routed).map((x) => x.run), [false, true, false]);
  assert.deepStrictEqual(T.groupToolRuns(redirected).map((x) => x.run), [false, true, false]);
});

it('文字式 [CALL:...] 呼叫與結果也會收進同一框', () => {
  const g = T.groupToolRuns([text('[CALL: fap_find_file({"q":"x"})]'), res('call_text_1', 'ok')]);
  assert.strictEqual(g.length, 1);
  assert.strictEqual(g[0].run, true);
});

it('框內每一筆：工具結果會帶回工具名稱；clean 會套用在內容上', () => {
  const msgs = [call('1', 'fap_find_file', '{"q":"a"}'), res('1', 'DATA:xyz')];
  const e = T.runEntries(msgs, { clean: (s) => s.replace('xyz', '[已省略]') });
  assert.strictEqual(e[0].line, '⚙️ 呼叫工具：fap_find_file({"q":"a"})');
  assert.strictEqual(e[1].line, '↳ 工具結果（fap_find_file）：DATA:[已省略]');
});

it('匯出：一個 details 框，筆數正確，``` 被跳脫，格式與領域執行紀錄一致', () => {
  const msgs = [call('1', 'fap_find_file'), res('1', 'a ```code``` b')];
  const md = T.runMarkdown(msgs);
  assert.ok(md.includes('<details><summary>執行紀錄（2 筆：工具呼叫與結果）</summary>'), md);
  assert.ok(md.includes('</details>'));
  assert.ok(!md.includes('a ```code``` b'), '結果內容的 ``` 應被跳脫');
  assert.ok(md.includes("'''code'''"));
  assert.strictEqual((md.match(/<details>/g) || []).length, 1);
});

it('分組與匯出都不改動原訊息', () => {
  const msgs = [{ role: 'user', content: 'q' }, call('1', 'a', '{"x":1}'), res('1', 'r'), text('答')];
  const before = clone(msgs);
  T.groupToolRuns(msgs);
  T.runEntries(msgs.slice(1, 3));
  T.runMarkdown(msgs.slice(1, 3));
  assert.deepStrictEqual(clone(msgs), before);
});

it('根層級委派（_domainFolded）的呼叫與結果不進根層級的框，畫面由領域框呈現', () => {
  const c = call('1', 'fap_find_file');
  const r = res('1', 'x');
  Object.defineProperty(c, '_domainFolded', { value: true, enumerable: false, configurable: true });
  Object.defineProperty(r, '_domainFolded', { value: true, enumerable: false, configurable: true });
  const g = T.groupToolRuns([c, r, text('答')]);
  assert.deepStrictEqual(g.map((x) => x.run), [false, false, false]);
});

console.log('ALL ' + n + ' PASS');
