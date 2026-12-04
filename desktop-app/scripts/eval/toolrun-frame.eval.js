// 沒配到領域時，工具呼叫與工具結果收進同一個「執行紀錄」框（真實 Electron）。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠（不佔 17923）。
// 驗證項目：
//   A 無領域的三次工具呼叫＋結果 → 畫面只有一個框，筆數 6，框外仍有模型最後的回答
//   B 關閉「顯示內部過程」→ 不畫任何框（維持原本隱藏規則）
//   C 委派領域（delegate_to_subagent）→ 不進一般框；領域進度卡片照常
//   D 執行中（最後一則是工具呼叫）→ 框顯示「執行中…」
//   E 匯出 Markdown（含 transcript）→ 只有一個 <details> 執行紀錄框，沒有逐則的「[呼叫工具」
// 結束時還原原本的訊息與設定。
const fa = window.fa;
const body = document.getElementById('ai-chat-body');
const R = {};
const saved = { messages: fa.messages, trace: fa.advancedSettings.showInternalTrace, dl: fa._downloadTextFile };
const sys = fa.messages.filter((m) => m.role === 'system').slice(0, 1);
const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: args || '{}' } }] });
const res = (id, content) => ({ role: 'tool', tool_call_id: id, content });
const frames = () => Array.from(body.querySelectorAll('.fa-toolrun'));
const setMsgs = (msgs) => { fa.messages = sys.concat(msgs); fa._renderMessageHistory(); };
const pageText = () => body.textContent;
const sumOf = (el) => (el ? el.querySelector('summary').textContent : null);
const linesOf = (el) => (el ? el.querySelector('details > div').textContent.split('\n').length : 0);

const runA = [
  { role: 'user', content: '找幾個檔' },
  call('a1', 'fap_find_file', '{"q":"alpha"}'), res('a1', '{"hits":["alpha.txt"]}'),
  call('a2', 'fap_find_file', '{"q":"beta"}'), res('a2', '{"hits":["beta.txt"]}'),
  call('a3', 'fap_find_file', '{"q":"gamma"}'), res('a3', '{"hits":[]}'),
  { role: 'assistant', content: 'FINAL_ANSWER_MARK 找到兩個' },
];
fa.advancedSettings.showInternalTrace = true;
setMsgs(runA);
R.A_frames = frames().length;
R.A_summary = sumOf(frames()[0]);
R.A_lines = linesOf(frames()[0]);
R.A_final_outside = frames().length === 1 && !frames()[0].textContent.includes('FINAL_ANSWER_MARK') && pageText().includes('FINAL_ANSWER_MARK');
R.A_no_loose_calls = !pageText().includes('呼叫工具：fap_find_file') || frames()[0].textContent.includes('呼叫工具：fap_find_file');
R.A_head = frames()[0] ? frames()[0].querySelector('div').textContent : null;

// B 關閉顯示內部過程：不畫框
fa.advancedSettings.showInternalTrace = false;
setMsgs(runA);
R.B_frames = frames().length;
R.B_final_visible = pageText().includes('FINAL_ANSWER_MARK');

// C 委派領域：不進一般框，領域進度卡片照常
fa.advancedSettings.showInternalTrace = true;
const runC = [
  { role: 'user', content: '幫我查' },
  call('d1', 'delegate_to_subagent', '{"domain":"x","task":"t"}'), res('d1', '{"ok":true,"result":"done"}'),
  { role: 'assistant', content: 'DOMAIN_ANSWER_MARK' },
];
setMsgs(runC);
R.C_frames_general = frames().length;
const pw = fa._createProgressWidget('測試領域進度');
pw.log('領域：呼叫工具 x'); pw.finish('完成');
R.C_domain_cards = body.querySelectorAll('.fa-pw-head').length;

// D 執行中：最後一則是工具呼叫（還在等結果）
setMsgs([{ role: 'user', content: 'q' }, call('p1', 'fap_find_file', '{"q":"z"}')]);
R.D_frames = frames().length;
R.D_status = frames()[0] ? frames()[0].querySelectorAll('div')[1].textContent : null;

// E 匯出（含 transcript）
let captured = null;
fa._downloadTextFile = (name, text) => { captured = text; };
fa._exportConversationAsMarkdown(runA, '測試', { transcript: true });
R.E_frames_in_md = captured ? (captured.match(/<details><summary>執行紀錄（/g) || []).length : -1;
R.E_count_line = captured ? captured.includes('執行紀錄（6 筆：工具呼叫與結果）') : false;
R.E_loose_calls = captured ? (captured.match(/\[呼叫工具:/g) || []).length : -1;
R.E_final_outside = captured ? captured.includes('FINAL_ANSWER_MARK') && !captured.slice(captured.indexOf('<details>'), captured.indexOf('</details>')).includes('FINAL_ANSWER_MARK') : false;

// 還原
fa._downloadTextFile = saved.dl;
fa.advancedSettings.showInternalTrace = saved.trace;
fa.messages = saved.messages;
fa._renderMessageHistory();
return R;
