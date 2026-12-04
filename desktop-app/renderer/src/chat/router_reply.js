// 根層級回合路由器（路由子代理）的請求與回應判讀（純函式，不碰 DOM、不做 I/O、不呼叫模型）。
//
// 實測根因（2026-12-04，scripts/eval/root-router-variants.eval.js）：
//   路由器模型是推理模型（nemotron）。請求沒有關掉推理時，推理過程把 max_tokens 1500 用完：
//   content 是空字串、finish_reason 是 length，解析器拿到空字串，回「Tokenizer 無法修復 JSON」。
//   原本的做法是用同一份 prompt 重問一次，只會再燒一次推理，所以一輪要 20–34 秒、仍然失敗。
//   實測：關掉推理（chat_template_kwargs.enable_thinking=false）→ 約 1 秒、直接輸出合法 JSON。
//
// 這裡的做法：(1) 請求一律關掉推理；(2) 回應解析失敗就直接回報原因，不整輪重問，交給字詞比對退路。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaRouterReply = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_TOKENS = 1500; // 只給 JSON 用；推理已經關掉，不再需要大的預算

  // 路由請求的參數（不含 model／messages 以外的呼叫端細節）
  function requestBody(opt) {
    const o = opt || {};
    return {
      model: o.model,
      messages: [
        { role: 'system', content: String(o.system || '') },
        { role: 'user', content: String(o.user || '') },
      ],
      temperature: 0,
      max_tokens: MAX_TOKENS,
      stream: false,
      // 關掉推理：推理會把 max_tokens 用完、content 變空（實測，見檔頭）
      chat_template_kwargs: { enable_thinking: false },
    };
  }

  // 從回應內容取出 JSON 物件：去掉 ``` 圍欄；內容前後若有說明文字，取第一個 { 到最後一個 } 之間。
  function extractJsonObject(text) {
    let t = String(text || '').trim();
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(t.slice(a, b + 1)); } catch (_) { return null; }
  }

  // 判讀一次路由回應。回傳 { ok:true, parsed } 或 { ok:false, reason }。
  // reason：empty-length（推理用完了 token，沒有輸出）／empty（空回應）／not-json（有內容但不是 JSON 物件）
  function classifyReply(r) {
    const content = String((r && r.content) == null ? '' : (r && r.content));
    if (!content.trim()) return { ok: false, reason: (r && r.finish) === 'length' ? 'empty-length' : 'empty' };
    const obj = extractJsonObject(content);
    if (!obj || typeof obj !== 'object') return { ok: false, reason: 'not-json' };
    const parsed = {
      tools: Array.isArray(obj.tools) ? obj.tools.map(String) : [],
      domains: Array.isArray(obj.domains) ? obj.domains.map(String) : [],
      reason: String(obj.reason || ''),
    };
    return { ok: true, parsed };
  }

  // 失敗原因的白話說明（給紀錄與路由結果用）
  function failureText(reason) {
    if (reason === 'empty-length') return '路由器的推理用完了輸出長度，沒有寫出 JSON';
    if (reason === 'empty') return '路由器沒有回應內容';
    return '路由器的回應不是 JSON 物件';
  }

  // 字詞比對：候選工具依排名取出所屬領域（去重、只留存在的領域、最多 max 個）
  function lexicalDomains(candidates, knownDomains, max) {
    const known = knownDomains || {};
    const out = [];
    for (const c of Array.isArray(candidates) ? candidates : []) {
      const k = c && c.domain;
      if (k && known[k] && out.indexOf(k) < 0) out.push(k);
      if (out.length >= (max || 2)) break;
    }
    return out;
  }


  // 領域線索（手寫）：使用者怎麼說 → 領域鍵。只會指到已存在的領域；沒有線索就不猜。
  // 2026-12-04 實測：「接手這個專案」字詞比對在工具層級選不到程式設計的工具，所以在領域層級補這張表。
  const DOMAIN_CUES = {
    "專案": ["coding"], "接手": ["coding"], "程式": ["coding"], "程式碼": ["coding"], "原始碼": ["coding"], "程式設計": ["coding"],
    "存取點": ["file_access_points", "desktop_ops"], "資料夾": ["desktop_ops", "file_access_points"], "檔案": ["file_access_points", "file_analysis", "desktop_ops"],
  };
  // 依線索從文字挑領域（依命中的線索數排序、去重、最多 max 個；只留存在的領域）
  function domainsByCue(text, knownDomains, max) {
    const known = knownDomains || {};
    const t = String(text || "");
    const score = {};
    for (const cue of Object.keys(DOMAIN_CUES)) {
      if (!t.includes(cue)) continue;
      for (const k of DOMAIN_CUES[cue]) { if (known[k]) score[k] = (score[k] || 0) + 1; }
    }
    return Object.keys(score).sort((a, b) => score[b] - score[a]).slice(0, max || 2);
  }

  return { requestBody, extractJsonObject, classifyReply, failureText, lexicalDomains, domainsByCue, MAX_TOKENS };
});
