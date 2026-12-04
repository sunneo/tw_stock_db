// 路由器請求參數的實測比較（真實 Electron）：同一個模型、同一份提示詞，只改請求參數。
// 每個變體記錄：耗時、finish_reason、content 長度與前 300 字、content 能否解析成含 domains 的 JSON。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
const fa = window.fa;
const R = { variants: [] };
const TEXT = '看一下某個存取點有什麼';
const api = fa._agentStageApi('router') || {};
const index = fa._compactIndex({ all: true });
const prompt = fa._compactRootRoutePrompt(index);
const VARIANTS = [
  { name: 'baseline max_tokens 1500', extra: {}, maxTokens: 1500 },
  { name: 'max_tokens 6000', extra: {}, maxTokens: 6000 },
  { name: 'enable_thinking false', extra: { chat_template_kwargs: { enable_thinking: false } }, maxTokens: 1500 },
  { name: 'reasoning_effort low', extra: { reasoning_effort: 'low' }, maxTokens: 1500 },
];
const parseOk = (s) => {
  const t = String(s || '').trim().replace(/^```(json)?/i, '').replace(/```$/, '').trim();
  try { const j = JSON.parse(t); return { json: true, hasDomains: Array.isArray(j.domains), domains: j.domains || null, tools: j.tools || null }; }
  catch (e) { return { json: false, err: String((e && e.message) || e).slice(0, 80) }; }
};
for (const v of VARIANTS) {
  const t = Date.now();
  const rec = { name: v.name };
  try {
    const body = Object.assign({
      model: api.apiModel,
      messages: [{ role: 'system', content: prompt }, { role: 'user', content: TEXT }],
      temperature: 0,
      max_tokens: v.maxTokens,
      stream: false,
    }, v.extra);
    const res = await Promise.race([
      FaLlm.fetch(`${api.apiUrl}/chat/completions`, { method: 'POST', headers: { 'Authorization': `Bearer ${api.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('eval-90s-cap')), 90000)),
    ]);
    rec.ms = Date.now() - t; rec.status = res.status;
    const j = await res.json();
    const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
    const content = String(msg.content == null ? '' : msg.content);
    rec.finish = j.choices && j.choices[0] ? j.choices[0].finish_reason : null;
    rec.contentLen = content.length;
    rec.contentHead = content.slice(0, 300);
    rec.reasoningLen = String(msg.reasoning_content || msg.reasoning || '').length;
    rec.parse = parseOk(content);
  } catch (e) { rec.ms = Date.now() - t; rec.error = String((e && e.message) || e).slice(0, 160); }
  R.variants.push(rec);
}
return R;
