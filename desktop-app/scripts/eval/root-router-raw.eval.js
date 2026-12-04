// 路由器（根層級回合路由）每一次請求的原始回應與解析結果（真實 Electron）。
// 包住 FaLlm.fetch 記錄每次請求的耗時、狀態、回應內容前 2000 字；包住 repairJsonPayload 記錄解析的輸入與結果。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
const fa = window.fa;
const R = { attempts: [], parses: [] };
const TEXT = '看一下某個存取點有什麼';
const origFetch = FaLlm.fetch;
const origRepair = fa.repairJsonPayload;
const T0 = Date.now();
FaLlm.fetch = async function (url, opts) {
  const t = Date.now(); const rec = { at: t - T0, url: String(url).split('/').slice(0, 3).join('/'), model: (() => { try { return JSON.parse(opts.body).model; } catch (_) { return null; } })() };
  try {
    const res = await origFetch.apply(this, arguments);
    rec.ms = Date.now() - t; rec.status = res.status;
    try {
      const j = await res.clone().json();
      const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
      rec.content2000 = String(msg.content == null ? '' : msg.content).slice(0, 2000);
      rec.contentLen = String(msg.content == null ? '' : msg.content).length;
      rec.reasoningHead = String(msg.reasoning_content || msg.reasoning || '').slice(0, 300);
      rec.finish = j.choices && j.choices[0] ? j.choices[0].finish_reason : null;
      rec.usage = j.usage || null;
    } catch (e) { rec.bodyErr = String((e && e.message) || e).slice(0, 120); }
    R.attempts.push(rec);
    return res;
  } catch (e) { rec.ms = Date.now() - t; rec.netErr = String((e && e.message) || e).slice(0, 160); R.attempts.push(rec); throw e; }
};
fa.repairJsonPayload = async function (raw) {
  const t = Date.now(); const p = { at: t - T0, inLen: String(raw).length, in2000: String(raw).slice(0, 2000) };
  try { const v = await origRepair.apply(this, arguments); p.ok = true; p.ms = Date.now() - t; p.outHead = JSON.stringify(v).slice(0, 300); R.parses.push(p); return v; }
  catch (e) { p.ok = false; p.ms = Date.now() - t; p.err = String((e && e.message) || e).slice(0, 200); R.parses.push(p); throw e; }
};
try {
  const api = fa._agentStageApi('router') || {};
  let host = null; try { host = new URL(api.apiUrl || '').host; } catch (_) { /* */ }
  R.router = { host, model: api.apiModel || null, hasKey: !!api.apiKey };
  const index = fa._compactIndex({ all: true });
  const prompt = fa._compactRootRoutePrompt(index);
  const t = Date.now();
  const r = await Promise.race([fa._callRouterLLM(prompt, TEXT, 'router'), new Promise((res) => setTimeout(() => res({ ok: false, error: 'eval-150s-cap' }), 150000))]);
  R.callMs = Date.now() - t;
  R.result = { ok: !!(r && r.ok), error: r && r.error ? String(r.error).slice(0, 240) : null, parsed: r && r.parsed ? JSON.stringify(r.parsed).slice(0, 400) : null };
} finally {
  FaLlm.fetch = origFetch;
  fa.repairJsonPayload = origRepair;
}
return R;
