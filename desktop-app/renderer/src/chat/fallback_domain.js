// 沒配到領域時的退路選擇（純函式，不碰 DOM、不做 I/O、不呼叫模型）。
//
// 規則（2026-12-04 使用者）：
//   配到領域 → 照舊（不經過這裡）
//   沒配到領域且有「預設領域」（設定 primaryDomainPreference）→ 預設領域
//   沒配到領域也沒有預設 → 最簡領域（虛擬領域 general：只帶基本工具，缺工具走 request_additional_tools）
// 預設領域設了但不存在、停用、或已在這次委派被排除：視同沒設定，退回最簡領域。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaFallbackDomain = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MINIMAL = 'general';

  // opts: { domains: 領域表, preference: 設定的預設領域鍵（可空）, exclude: 這次不能用的鍵陣列 }
  // 回傳 { key, why }：key 為 null 表示沒有任何退路（呼叫端維持原本行為）
  function pickFallbackDomainKey(opts) {
    const domains = (opts && opts.domains) || {};
    const excl = new Set((opts && opts.exclude) || []);
    const usable = (k) => !!k && !excl.has(k) && !!domains[k] && domains[k].enabled !== false;
    const pref = String((opts && opts.preference) == null ? '' : opts.preference).trim();
    if (pref && usable(pref)) return { key: pref, why: 'preference' };
    if (usable(MINIMAL)) return { key: MINIMAL, why: pref ? 'preference-missing' : 'minimal' };
    return { key: null, why: 'none' };
  }

  // 路由結果是否屬於「沒配到領域」：失敗、或沒有選出任何領域
  function needsFallback(routed) {
    return !routed || !routed.ok || !Array.isArray(routed.domains) || routed.domains.length === 0;
  }

  // 根層級（主對話）直接呼叫工具時的判斷（2026-12-04 使用者：沒配到領域、且這回合要用工具，就交給預設領域）。
  // 不攔的工具：委派與申請類（它們本來就是流程本身）。
  const NEVER_REDIRECT = new Set(["delegate_to_subagent", "request_additional_tools", "request_additional_tool", "get_tool_details"]);
  // opts: { fnName, routeHasDomain（這回合路由已配到領域）, hasFallback（有預設或最簡領域可用）,
  //         turnFallback（這回合已委派過的結果：{ok}，沒有則 null） }
  // 回傳：run＝照舊直接執行；delegate＝改委派給退路領域；blocked＝這回合已委派成功，不再直接用工具
  function rootCallAction(opts) {
    const o = opts || {};
    if (o.routeHasDomain) return "run";
    if (!o.fnName || NEVER_REDIRECT.has(o.fnName)) return "run";
    if (o.turnFallback && o.turnFallback.ok) return "blocked";
    if (o.turnFallback) return "run"; // 已試過委派但失敗：維持原本行為，不再重複委派
    if (!o.hasFallback) return "run";
    return "delegate";
  }

  return { pickFallbackDomainKey, needsFallback, rootCallAction, NEVER_REDIRECT, MINIMAL };
});
