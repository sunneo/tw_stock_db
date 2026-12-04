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

  return { pickFallbackDomainKey, needsFallback, MINIMAL };
});
