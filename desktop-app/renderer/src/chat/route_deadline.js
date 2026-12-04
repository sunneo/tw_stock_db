// 根層級回合路由的等待門檻訊息（純函式，不碰 DOM、不做 I/O、不呼叫模型）。
//
// 背景（2026-12-04 實測）：路由器 LLM 本身要 33 秒（含它自己的重試），最後回的是解析失敗；
// 原本的 12 秒門檻先到，就把它記成「路由逾時」，真正的解析失敗訊息被蓋掉。
// 這裡把門檻那一支的訊息寫清楚：是「路由器沒在門檻內回應」，不是字詞比對逾時。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaRouteDeadline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 門檻到了還沒回應時的錯誤文字（改用字詞比對，不會把它當成路由器的回答）
  function timeoutMessage(deadlineMs) {
    const sec = Math.round(Number(deadlineMs) / 1000);
    return '路由器 ' + sec + ' 秒內沒有回應，改用字詞比對';
  }

  // 門檻到了之後路由器才回來的結果：只記成紀錄，不採用（這一輪已經用字詞比對）
  function lateResultLog(result) {
    if (result && result.ok) return '🧭 路由器晚回（有結果，但這一輪已改用字詞比對，沒有採用）';
    const why = result && result.error ? String(result.error) : '沒有結果';
    return '🧭 路由器晚回（這一輪已改用字詞比對）：' + why.slice(0, 160);
  }

  return { timeoutMessage, lateResultLog };
});
