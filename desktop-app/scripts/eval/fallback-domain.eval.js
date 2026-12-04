// 沒配到領域的退路（真實 Electron）：有設定「預設領域」→ 委派給預設領域；沒設定 → 委派給最簡領域 general。
// 路由（LLM 分類）固定回傳「沒配到」，避免依賴模型；委派的真實流程照跑，所以畫面上會出現該領域的進度框。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
// 驗證：
//   A 設定預設領域 coding（桌面版程式設計領域）→ 沒配到時委派 coding，畫面出現該領域的進度框
//   B 沒設定預設領域 → 委派 general（最簡領域）
//   C 設定的預設領域不存在 → 視同沒設定，委派 general
// 結束時還原設定與路由函式。
const fa = window.fa;
const R = {};
const origPref = fa.advancedSettings.primaryDomainPreference;
const origTrace = fa.advancedSettings.showInternalTrace;
fa.advancedSettings.showInternalTrace = true; // 進度卡（領域框）只在「顯示內部過程」開啟時建立，驗證時打開，結束還原
const origRoute = { h: fa._routeTaskHierarchical, i: fa._routeTaskIntent, t: fa._routeTaskToDomains, d: fa._delegateToSubagentDomain, s: fa._findSkillDomainForTask };
const noMatch = async () => ({ ok: true, domains: [], toolNames: [], systemPrompt: '' });
fa._routeTaskHierarchical = noMatch;
fa._routeTaskIntent = noMatch;
fa._routeTaskToDomains = noMatch;
fa._findSkillDomainForTask = () => null;
const calls = [];
fa._delegateToSubagentDomain = function (key, task, o) {
  calls.push(key);
  return origRoute.d.call(this, key, task, o);
};
const body = document.getElementById('ai-chat-body');
const TASK = '看一下某個資料夾有什麼';
const runCase = async (pref) => {
  calls.length = 0;
  fa._syncGeneralDomain(); // 真實流程每送出一輪使用者訊息都會先同步一次（見 chat send 的 _syncGeneralDomain 呼叫）
  fa.advancedSettings.primaryDomainPreference = pref;
  const before = fa.messages.length;
  const p = fa._delegateToSubagentAuto(TASK).then(() => 'done', (e) => 'error:' + String((e && e.message) || e).slice(0, 80));
  const outcome = await Promise.race([p, new Promise((res) => setTimeout(() => res('timeout'), 20000))]);
  const heads = fa.messages.slice(before).filter((m) => m._progressWidget).map((m) => m._progressWidget.title);
  return { key: calls[0] || null, calls: calls.slice(), outcome, frames: heads };
};
try {
  R.A = await runCase('coding');
  R.B = await runCase('');
  R.C = await runCase('no_such_domain_xyz');
  R.coding_enabled = !!(fa.domains.coding && fa.domains.coding.enabled);
  R.general_exists = !!fa.domains.general;
  R.coding_label = fa.domains.coding ? fa.domains.coding.label : null;
} finally {
  fa.advancedSettings.primaryDomainPreference = origPref;
  fa.advancedSettings.showInternalTrace = origTrace;
  fa._routeTaskHierarchical = origRoute.h;
  fa._routeTaskIntent = origRoute.i;
  fa._routeTaskToDomains = origRoute.t;
  fa._delegateToSubagentDomain = origRoute.d;
  fa._findSkillDomainForTask = origRoute.s;
}
return R;
