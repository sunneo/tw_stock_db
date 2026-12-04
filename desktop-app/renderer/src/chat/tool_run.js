// 工具呼叫與工具結果收進同一個「執行紀錄」框（純函式，不碰 DOM、不做 I/O、不呼叫模型）。
//
// 沒有配到領域的回合，主對話原本是每一次工具呼叫、每一次工具結果各自一則訊息，攤得很長。
// 這裡把「連續的」工具呼叫（assistant 的 tool_calls，或文字式 [CALL:...]）與工具結果（role:'tool'）
// 歸成一組，畫面與匯出都放進一個可折疊框，外觀跟領域的進度卡片一致。
//
// 只收「純文字」的成員：帶有特殊顯示旗標（圖片、3D 場景、進度卡、下載卡…）的訊息一律不收，
// 維持原本的渲染，才不會把圖片之類的最終產出藏進紀錄框。
// 委派給領域（delegate_to_subagent）的那一段也不收：領域自己有執行紀錄框，行為不變。
//
// 只影響顯示與匯出，不改送給模型的 messages（這裡只讀、不改任何訊息物件）。
//
// 用法：
//   groupToolRuns(messages) → [{ run: true, msgs: [...] } | { run: false, msg }]
//   runEntries(msgs, { clean }) → [{ kind: 'text' | 'call' | 'result', line }]
//   runMarkdown(msgs, { clean }) → Markdown 字串（一個 <details> 框）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaToolRun = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 委派給領域的工具：這一段維持原本的領域執行紀錄框，不併進一般的工具框
  const DELEGATE_TOOLS = new Set(['delegate_to_subagent']);
  // 允許出現的底線開頭屬性：只是內部記號，不影響渲染
  const BENIGN_UNDERSCORE = new Set(['_keep', '_placeholder']);

  // 純文字訊息：沒有任何特殊顯示旗標（_displayX、_progressWidget、_card、_humanOnly…）
  function isPlain(m) {
    if (!m || typeof m !== 'object') return false;
    for (const k of Object.getOwnPropertyNames(m)) {
      if (k[0] === '_' && !BENIGN_UNDERSCORE.has(k)) return false;
    }
    return true;
  }
  function hasToolCalls(m) { return m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0; }
  function isTextCall(m) { return m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().startsWith('[CALL:'); }
  function isCallMsg(m) { return hasToolCalls(m) || isTextCall(m); }
  // 可以收進執行紀錄框的成員：純文字的工具呼叫、純文字的工具結果
  function isMember(m) {
    if (!isPlain(m)) return false;
    if (m.role === 'tool') return true;
    return isCallMsg(m);
  }

  // 把訊息陣列切成「一般訊息」與「工具執行紀錄」。連續的成員才會成為同一框；
  // 中間被一般訊息（例如模型的文字回答）打斷就分成兩框。含委派領域的那段整段不收。
  function groupToolRuns(messages) {
    const out = [];
    const arr = Array.isArray(messages) ? messages : [];
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const hasCall = run.some(isCallMsg);
      const delegated = run.some((m) => hasToolCalls(m) && m.tool_calls.some((tc) => DELEGATE_TOOLS.has(tc && tc.function && tc.function.name)));
      if (hasCall && !delegated) out.push({ run: true, msgs: run });
      else run.forEach((msg) => out.push({ run: false, msg }));
      run = [];
    };
    for (const m of arr) {
      if (isMember(m)) run.push(m);
      else { flush(); out.push({ run: false, msg: m }); }
    }
    flush();
    return out;
  }

  // 框裡的每一筆：模型的文字（有的話）、工具呼叫、工具結果。結果依 tool_call_id 找回工具名稱。
  function runEntries(msgs, opts) {
    const clean = (opts && typeof opts.clean === 'function') ? opts.clean : (s) => s;
    const names = {};
    const out = [];
    for (const m of Array.isArray(msgs) ? msgs : []) {
      if (m.role === 'assistant') {
        if (isTextCall(m)) { out.push({ kind: 'call', line: '⚙️ ' + clean(m.content.trim()) }); continue; }
        const text = typeof m.content === 'string' ? m.content.trim() : '';
        if (text) out.push({ kind: 'text', line: '💬 ' + clean(text) });
        for (const tc of m.tool_calls || []) {
          const name = (tc && tc.function && tc.function.name) || '?';
          const args = (tc && tc.function && tc.function.arguments) || '';
          if (tc && tc.id) names[tc.id] = name;
          out.push({ kind: 'call', line: '⚙️ 呼叫工具：' + name + '(' + clean(String(args)) + ')' });
        }
      } else if (m.role === 'tool') {
        const name = names[m.tool_call_id] || '';
        const body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content, null, 2);
        out.push({ kind: 'result', line: '↳ 工具結果' + (name ? '（' + name + '）' : '') + '：' + clean(String(body == null ? '' : body)) });
      }
    }
    return out;
  }

  // 匯出用：一個 <details> 框，格式與領域的執行紀錄一致（``` 會被換成 '''，避免撐破程式區塊）
  function runMarkdown(msgs, opts) {
    const entries = runEntries(msgs, opts);
    const body = entries.map((e) => String(e.line).replace(/```/g, "'''")).join('\n');
    return [
      '### 🔧 工具呼叫與結果',
      '<details><summary>執行紀錄（' + entries.length + ' 筆：工具呼叫與結果）</summary>',
      '```text\n' + body + '\n```',
      '</details>',
    ].join('\n\n');
  }

  return { groupToolRuns, runEntries, runMarkdown, isPlain, isMember, DELEGATE_TOOLS };
});
