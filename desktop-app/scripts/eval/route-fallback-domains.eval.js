// 回合路由的實測（真實 Electron）：
//  (a) 真實路由器（不替換）跑兩句：看它實際回應時間、是否解析成功、配到什麼領域
//  (b) 路由器失敗時（替換成一個回傳失敗的路由器，只為了驗證退路）：字詞比對＋領域線索配到什麼
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
const fa = window.fa;
const R = { real: {}, fallback: {} };
const SENTENCES = ['看一下某個存取點有什麼', '接手這個專案'];
const origRouter = fa._callRouterLLM;
const origLog = fa._log;
const logs = [];
fa._log = function (m) { logs.push(String(m).slice(0, 220)); return origLog.apply(this, arguments); };
const routeOf = () => (fa._compactRoute ? { source: fa._compactRoute.source, error: fa._compactRoute.error || null, ms: fa._compactRoute.ms, domains: fa._compactRoute.domains, tools: fa._compactRoute.tools } : null);
try {
  for (const s of SENTENCES) {
    fa._callRouterLLM = origRouter;
    const t = Date.now();
    await fa._compactRootRoute(s);
    R.real[s] = Object.assign({ wallMs: Date.now() - t }, routeOf());
  }
  fa._callRouterLLM = async () => ({ ok: false, error: '（測試）路由器失敗，只驗證退路' });
  for (const s of SENTENCES) {
    await fa._compactRootRoute(s);
    R.fallback[s] = routeOf();
  }
} finally {
  fa._callRouterLLM = origRouter;
  fa._log = origLog;
}
R.logs = logs.filter((l) => l.indexOf('路由') >= 0).slice(-6);
return R;
