// 根層級回合路由的逐段計時（真實 Electron）：看「路由逾時」到底卡在哪一步。
// 記錄：索引建立、路由提示詞組裝、路由器 LLM 呼叫（不設門檻，最多等 150 秒）、字詞比對（lexical）、整段 _compactRootRoute。
// 路由器內部的 _log 也會按時間記下來（不含金鑰）。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
const fa = window.fa;
const R = { steps: [] };
const now = () => Date.now();
const T0 = now();
const mark = (name, t) => R.steps.push({ step: name, ms: now() - t });
const TEXT = '看一下某個存取點有什麼';
const logs = [];
const origLog = fa._log;
fa._log = function (msg) { logs.push('+' + (now() - T0) + 'ms ' + String(msg).slice(0, 200)); return origLog.apply(this, arguments); };
try {
  // 路由器設定（只記 host 與模型，不記金鑰）
  const api = fa._agentStageApi('router') || {};
  let host = null; try { host = new URL(api.apiUrl || '').host; } catch (_) { host = null; }
  R.router = { host, model: api.apiModel || null, hasKey: !!api.apiKey, compactIx: fa._compactIxOn() };

  let t = now(); const index = fa._compactIndex({ all: true }); mark('compactIndex', t);
  t = now(); const prompt = fa._compactRootRoutePrompt(index); mark('routePrompt', t);
  R.promptChars = String(prompt).length;

  t = now();
  const r = await Promise.race([fa._callRouterLLM(prompt, TEXT, 'router'), new Promise((res) => setTimeout(() => res({ ok: false, error: 'eval-150s-cap' }), 150000))]);
  mark('routerLLM', t);
  R.routerResult = { ok: !!(r && r.ok), error: r && r.error ? String(r.error).slice(0, 200) : null, hasParsed: !!(r && r.parsed) };

  t = now();
  let sel = null; try { sel = FaCompactIndex.select(index, TEXT, { exclude: [] }); } catch (e) { sel = { error: String(e && e.message || e) }; }
  mark('lexicalSelect', t);
  R.lexical = sel && sel.candidates ? { confident: !!sel.confident, names: sel.candidates.slice(0, 4).map((c) => c.name) } : sel;

  t = now(); await fa._compactRootRoute(TEXT); mark('compactRootRoute(full)', t);
  R.route = fa._compactRoute ? { source: fa._compactRoute.source, error: fa._compactRoute.error, ms: fa._compactRoute.ms, domains: fa._compactRoute.domains, tools: fa._compactRoute.tools } : null;
} finally {
  fa._log = origLog;
}
R.logs = logs.slice(-40);
return R;
