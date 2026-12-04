/* WebNN 推論裝置選擇（純函式，UMD：node 可測，瀏覽器／worker 用 self.FaWebnnDevice）。
 *
 * 使用者選擇（設定鍵 webnnInfer，預設 "off"，與舊行為完全相同）：
 *   "off"  → 不改任何裝置字串（transformers.js 用原本的 webgpu／wasm，ORT 用原本的 ep）
 *   "npu"／"gpu"／"cpu" → WebNN 的 deviceType
 *
 * 輸出：
 *   transformersDevice(choice)            → "webnn-npu"／"webnn-gpu"／"webnn-cpu"／null（off）
 *   ortExecutionProviders(choice, base)   → [{name:"webnn",deviceType}, base]／[base]（off）
 *   tryWithFallback(webnnFn, fallbackFn, opt) → Promise<{value, device:"webnn"|"fallback", reason}>
 *     webnn 不可用（navigator.ml 沒有、選 off）、webnnFn 丟例外時，退回 fallbackFn 並給一行原因。
 */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  if (root) root.FaWebnnDevice = lib;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  const CHOICES = ['off', 'npu', 'gpu', 'cpu'];
  const DEFAULT_CHOICE = 'off';
  const SETTING_KEY = 'webnnInfer';
  const REASON_MAX = 160;

  function normalizeChoice(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return CHOICES.indexOf(s) >= 0 ? s : DEFAULT_CHOICE;
  }

  // 從 desktop-settings 物件讀取選擇（沒有欄位或不認得 → "off"）
  function choiceFromSettings(settings) {
    return normalizeChoice(settings && settings[SETTING_KEY]);
  }

  function transformersDevice(choice) {
    const c = normalizeChoice(choice);
    return c === 'off' ? null : 'webnn-' + c;
  }

  // base 是原本的 ORT 執行提供者（字串，例如 'wasm'／'webgpu'）
  function ortExecutionProviders(choice, base) {
    const c = normalizeChoice(choice);
    const fallback = base == null ? 'wasm' : base;
    if (c === 'off') return [fallback];
    return [{ name: 'webnn', deviceType: c }, fallback];
  }

  // 瀏覽器是否有 WebNN（navigator.ml.createContext 存在）。傳入 navigator 或 null。
  function webnnAvailable(nav) {
    return !!(nav && nav.ml && typeof nav.ml.createContext === 'function');
  }

  function oneLine(err) {
    let s = err && err.message ? String(err.message) : String(err);
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > REASON_MAX ? s.slice(0, REASON_MAX) + '…' : s;
  }

  // 失敗原因（一行）。webnnFn 丟例外時呼叫。
  function fallbackReason(err, choice) {
    return 'WebNN(' + normalizeChoice(choice) + ')失敗，改用原路徑：' + oneLine(err);
  }

  // opt: { choice, available (boolean，預設 true), label, onFallback(reason) }
  async function tryWithFallback(webnnFn, fallbackFn, opt) {
    const o = opt || {};
    const choice = normalizeChoice(o.choice);
    if (choice === 'off') {
      return { value: await fallbackFn(), device: 'fallback', reason: null };
    }
    if (o.available === false) {
      const reason = 'WebNN(' + choice + ')不可用（瀏覽器沒有 navigator.ml），改用原路徑';
      if (typeof o.onFallback === 'function') o.onFallback(reason);
      return { value: await fallbackFn(), device: 'fallback', reason: reason };
    }
    try {
      const value = await webnnFn(choice);
      return { value: value, device: 'webnn', reason: null };
    } catch (err) {
      const reason = fallbackReason(err, choice);
      if (typeof o.onFallback === 'function') o.onFallback(reason);
      return { value: await fallbackFn(), device: 'fallback', reason: reason };
    }
  }

  return {
    CHOICES: CHOICES.slice(),
    DEFAULT_CHOICE: DEFAULT_CHOICE,
    SETTING_KEY: SETTING_KEY,
    normalizeChoice: normalizeChoice,
    choiceFromSettings: choiceFromSettings,
    transformersDevice: transformersDevice,
    ortExecutionProviders: ortExecutionProviders,
    webnnAvailable: webnnAvailable,
    fallbackReason: fallbackReason,
    tryWithFallback: tryWithFallback,
  };
});
