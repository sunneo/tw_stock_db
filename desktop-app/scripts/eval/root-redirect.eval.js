// 根層級直接呼叫工具的改道（真實 Electron，真實回合路由）。
// 路由用真的 _compactRootRoute（回合開始時的那一步）；這個環境沒有設定模型時路由會回傳錯誤，
// 錯誤也算「沒配到領域」，正是要驗證的情況。委派流程照跑，所以畫面會出現該領域的進度框。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
// 驗證：
//   A 偏好設為 coding、這一輪路由沒配到 → 根層級第一個工具呼叫（fap_find_file）改交給 coding，畫面出現「程式設計（桌面版限定）」框
//   B 同一輪之後的工具呼叫 → 不再直接執行（blocked）
//   C 路由已配到領域（AI 或路由指定 desktop_ops）→ 照舊直接執行（run），不被覆寫
//   D 沒設偏好、沒配到 → 改交給 general（最簡領域）
// 結束時還原設定、路由狀態與函式。
const fa = window.fa;
const R = {};
const orig = {
  pref: fa.advancedSettings.primaryDomainPreference,
  trace: fa.advancedSettings.showInternalTrace,
  route: fa._compactRoute,
  turn: fa._turnFallback,
  text: fa._currentTurnUserText,
  delegate: fa._delegateToSubagentDomain,
};
const calls = [];
fa._delegateToSubagentDomain = function (key, task, o) {
  calls.push(key);
  return orig.delegate.call(this, key, task, o);
};
const TASK = '看一下某個存取點有什麼';
const withTimeout = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(() => res({ timeout: true }), ms))]);
const routeReal = async (userText) => {
  fa._currentTurnUserText = userText;
  fa._turnFallback = null;
  fa._compactRoute = null;
  fa._syncGeneralDomain();
  try { await withTimeout(fa._compactRootRoute(userText), 60000); } catch (e) { R.route_err = String((e && e.message) || e).slice(0, 120); }
  const rt = fa._compactRoute;
  return rt ? { domains: rt.domains || [], error: rt.error || null, source: rt.source || null } : null;
};
try {
  fa.advancedSettings.showInternalTrace = true; // 進度框（領域框）只在「顯示內部過程」開啟時建立，驗證時打開

  // A：偏好 coding，這一輪真實路由沒配到
  fa.advancedSettings.primaryDomainPreference = 'coding';
  R.A_route = await routeReal(TASK);
  R.A_action = fa._rootCallAction('fap_find_file');
  calls.length = 0;
  const msgBefore = fa.messages.length;
  if (R.A_action !== 'run') {
    const out = await withTimeout(fa._rootCallRedirect(R.A_action, 'fap_find_file'), 60000);
    R.A_redirect_timeout = !!(out && out.timeout);
    R.A_redirect_key = calls[0] || null;
    R.A_redirect_head = typeof out === 'string' ? out.slice(0, 160) : null;
  }
  R.A_frames = fa.messages.slice(msgBefore).filter((m) => m._progressWidget).map((m) => m._progressWidget.title);
  // B：同一輪之後的工具呼叫
  R.B_action_after = fa._rootCallAction('fap_read_file');

  // C：路由已配到領域 → 照舊
  fa._turnFallback = null;
  fa._compactRoute = { domains: ['desktop_ops'], tools: [], source: 'test' };
  R.C_action = fa._rootCallAction('fap_find_file');

  // D：沒設偏好、沒配到 → general
  fa.advancedSettings.primaryDomainPreference = '';
  fa._compactRoute = null; fa._turnFallback = null;
  calls.length = 0;
  R.D_action = fa._rootCallAction('fap_find_file');
  if (R.D_action !== 'run') {
    await withTimeout(fa._rootCallRedirect(R.D_action, 'fap_find_file'), 60000);
    R.D_redirect_key = calls[0] || null;
  }
  R.general_exists = !!fa.domains.general;
} finally {
  fa.advancedSettings.primaryDomainPreference = orig.pref;
  fa.advancedSettings.showInternalTrace = orig.trace;
  fa._compactRoute = orig.route;
  fa._turnFallback = orig.turn;
  fa._currentTurnUserText = orig.text;
  fa._delegateToSubagentDomain = orig.delegate;
}
return R;
