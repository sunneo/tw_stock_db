/* WebNN 推論裝置選擇（純函式，UMD：node 可測，瀏覽器／worker 用 self.FaWebnnDevice）。
 *
 * 使用者選擇（設定鍵 webnnInfer，預設 "off"，與舊行為完全相同）：
 *   "off"  → 不改任何裝置字串（transformers.js 用原本的 webgpu／wasm，ORT 用原本的 ep）
 *   "npu"／"gpu"／"cpu" → WebNN 的 deviceType
 *
 * 輸出：
 *   transformersDevice(choice)            → "webnn-npu"／"webnn-gpu"／"webnn-cpu"／null（off）
 *   ortExecutionProviders(choice, base)   → [{name:"webnn",deviceType}, base]／[base]（off）
 *   tryWithFallback(steps, opt) → Promise<{value, step, reasons}>：steps 是有順序的退回鏈（webnn→webgpu→wasm）
 *   buildChain(choice, baseEps, opt) → 步驟名稱陣列（off＝baseEps 原樣）
 *     鏈的每一步失敗或不可用就往下一步，每步記一行原因；WebNN 關閉時鏈不含 webnn，維持原本的 webgpu／wasm。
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

  // ── 有順序的退回鏈：webnn → webgpu → wasm（每一步失敗或不可用就往下一步，每步記一行原因）──
  // steps: [{ name:'webnn'|'webgpu'|'wasm'|…, available?:boolean（預設 true）, unavailableReason?:string, run: async () => value }]
  // 回傳 { value, step（實際落在哪一步的 name）, reasons（失敗／不可用的步驟，每行一句，格式「步驟名：原因」） }。
  // 全部失敗就丟出錯誤（err.reasons 有完整原因）。opt.onStep(reason) 每退一步呼叫一次（給記錄用）。
  function oneLineReason(name, err) {
    return name + '：' + oneLine(err);
  }
  async function tryWithFallback(steps, opt) {
    const o = opt || {};
    const list = Array.isArray(steps) ? steps : [];
    if (!list.length) throw new Error('退回鏈是空的');
    const reasons = [];
    for (const st of list) {
      const name = String(st.name);
      if (st.available === false) {
        const r = name + '：' + (st.unavailableReason || '不可用');
        reasons.push(r); if (typeof o.onStep === 'function') o.onStep(r);
        continue;
      }
      try {
        const value = await st.run();
        return { value: value, step: name, reasons: reasons };
      } catch (err) {
        const r = oneLineReason(name, err);
        reasons.push(r); if (typeof o.onStep === 'function') o.onStep(r);
      }
    }
    const e = new Error('所有執行方式都失敗：' + reasons.join('；'));
    e.reasons = reasons;
    throw e;
  }

  // 依使用者選擇產生鏈的名稱（順序）。
  //   off → baseEps 原樣（不加任何步驟；預設行為完全不變）。
  //   npu／gpu／cpu → ['webnn', …baseEps]；opt.insertWebgpu 為真且 baseEps 沒有 webgpu 時，webnn 後面補上 webgpu。
  // baseEps 預設 ['wasm']。
  function buildChain(choice, baseEps, opt) {
    const base = (Array.isArray(baseEps) && baseEps.length ? baseEps : ['wasm']).slice();
    const c = normalizeChoice(choice);
    if (c === 'off') return base;
    const o = opt || {};
    let tail = base.slice();
    if (o.insertWebgpu && tail.indexOf('webgpu') < 0) tail = ['webgpu'].concat(tail);
    return ['webnn'].concat(tail.filter((x) => x !== 'webnn'));
  }

  // ORT 組建選擇（onnxruntime-web 1.22.0 同一個 CDN 版本）：
  //   ort.wasm.min.mjs   → 只有 wasm 執行提供者（沒有 webnn／webgpu，註冊不了，會出現 "[webnn] backend not found"）
  //   ort.webgpu.min.mjs → 有 webgpu 與 webnn 執行提供者（含 wasm）
  // 鏈裡有 webnn 或 webgpu 才用 webgpu 組建；只有 wasm 的鏈維持原本的 wasm 組建。
  const ORT_BUNDLE_WASM = 'ort.wasm.min.mjs', ORT_BUNDLE_GPU = 'ort.webgpu.min.mjs';
  function ortBundleFor(chain) {
    const c = Array.isArray(chain) ? chain : [];
    return c.some((x) => x === 'webnn' || x === 'webgpu') ? ORT_BUNDLE_GPU : ORT_BUNDLE_WASM;
  }
  // 依使用者選擇：off → wasm 組建（與原本相同）；npu／gpu／cpu → webgpu 組建
  function ortBundleForChoice(choice) {
    return ortBundleFor(buildChain(choice, ['wasm']));
  }

  // 離線 Qwen 對話的後端順序（只描述決策，實際執行在 _llmGenerateInner）。
  //   off → 維持原本順序：native → cudaweb（q8／q4，預設關）→ transformers.js（webgpu → wasm）。
  //   npu／gpu／cpu → webnn（嚴格單一裝置，先試）→ native → cudaweb → transformers.js（webgpu → wasm）。
  // 實作上 webnn 成功就直接用、跳過其餘步驟；webnn 失敗才照原本順序。
  function qwenStepOrder(choice) {
    return normalizeChoice(choice) === 'off' ? ['native', 'cudaweb', 'transformers'] : ['webnn', 'native', 'cudaweb', 'transformers'];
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
    buildChain: buildChain,
    qwenStepOrder: qwenStepOrder,
    ortBundleFor: ortBundleFor,
    ortBundleForChoice: ortBundleForChoice,
    ORT_BUNDLE_WASM: ORT_BUNDLE_WASM,
    ORT_BUNDLE_GPU: ORT_BUNDLE_GPU,
  };
});
