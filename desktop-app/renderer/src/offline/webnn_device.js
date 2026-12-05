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
  // 總開關（2026-12-06 使用者決定：WebNN 不成熟，只留設計、不在 GUI 與功能中啟用）。
  // false＝關閉：normalizeChoice 一律回 'off'，webnnVerified 回 false，所以推論、訓練處理器、SDXS／SlimSAM 都不會走 WebNN（不載入、不建 session、不記錄）。
  // 要重新啟用：改成 true（GUI 選項與 main-ext 的啟動參數也要一起還原）。WEBNN_VERIFIED 等資料保留不動。
  const WEBNN_ENABLED = false;
  let enabledNow = WEBNN_ENABLED;
  function isEnabled() { return enabledNow; }
  // 只給測試用：強制開或關（正式程式不呼叫）
  function setEnabledForTest(v) { enabledNow = !!v; }
  const SETTING_KEY = 'webnnInfer';
  const REASON_MAX = 160;

  function normalizeChoice(v) {
    if (!enabledNow) return DEFAULT_CHOICE;
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return CHOICES.indexOf(s) >= 0 ? s : DEFAULT_CHOICE;
  }

  // 從 desktop-settings 物件讀取選擇（沒有欄位或不認得 → "off"）
  function choiceFromSettings(settings) {
    return normalizeChoice(settings && settings[SETTING_KEY]);
  }

  // WebNN 已驗證清單（2026-12-05 指示：未驗證的模型／裝置一律走原本路線，webnn 不接）。
  // 只有 §11 有實測、與 wasm 真實輸入對得上的才加；新增 WEBNN_VERIFIED 需附 §11 實測。
  //   slimsam-77-uniform：cpu（§11：與 wasm 完全相同）；gpu（§11：接近但不完全相同，最大差約 1%，領導確認後列入）。npu：真圖輸出錯，不列入。
  //   qwen3-0.6b：gpu、npu（fp16 檔 onnx/model_fp16.onnx；chat 提示詞「台灣的首都是哪裡？」答「台灣的首都是台北市。」與 fp16 wasm 參考 32/32 token 相同；效率見 docs/HANDOFF.webnn-npu.md「Qwen 效率」）。cpu 不列入（未測）。int4 QDQ 也正確但較慢，不接。
  const WEBNN_VERIFIED = { 'slimsam-77-uniform': ['cpu', 'gpu'], 'qwen3-0.6b': ['gpu', 'npu'] };
  function webnnVerified(modelId, choice) {
    if (!enabledNow) return false;
    const c = normalizeChoice(choice);
    const l = modelId ? WEBNN_VERIFIED[modelId] : null;
    return !!(l && c !== 'off' && l.indexOf(c) >= 0);
  }
  function transformersDevice(choice, modelId) {
    const c = normalizeChoice(choice);
    return (c === 'off' || !webnnVerified(modelId, c)) ? null : 'webnn-' + c;
  }

  // base 是原本的 ORT 執行提供者（字串，例如 'wasm'／'webgpu'）
  function ortExecutionProviders(choice, base, modelId) {
    const c = normalizeChoice(choice);
    const fallback = base == null ? 'wasm' : base;
    if (c === 'off' || !webnnVerified(modelId, c)) return [fallback];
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
    if (!webnnVerified(o.modelId, c)) return tail; // 未驗證：原本路線，不加 webnn 步驟（沒有載入、沒有 session、沒有 compile）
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
  function qwenStepOrder(choice, modelId) {
    return webnnVerified(modelId, choice) ? ['webnn', 'native', 'cudaweb', 'transformers'] : ['native', 'cudaweb', 'transformers'];
  }

  // ── Qwen 在 WebNN 上的 dtype（暫定，尚未實測）──
  // q8（model_quantized.onnx）的 DequantizeLinear 在 WebNN 上 scale 的 rank 與 input 不符（§11.1）。
  // 暫定：webnn-* 落點改用 fp16（onnx/model_fp16.onnx，1,202,829,402 bytes，HEAD 確認；它不含 DequantizeLinear，但尚未實測）。
  // 其他落點維持 q8。這個函式只決定「選哪個檔」，實際載入點另外接；檔案不在本機時不能自動下載（會佔 1.2 GB）。
  // 每個模型的 Qwen ONNX 檔（相對於模型倉庫）。null＝還沒有經 GUI 驗證的檔。int4qdq＝int4 sym g128 QDQ（webnn-npu-2 產出）。
  const QWEN_FILES = {
    'qwen3-0.6b': { q8: 'onnx/model_quantized.onnx', fp16: 'onnx/model_fp16.onnx', q4f16: 'onnx/model_q4f16.onnx' },
    'qwen3-1.7b': { q8: null, fp16: null, int4qdq: null },
  };
  function qwenDtypeForStep(step) {
    const s = String(step == null ? '' : step);
    return (s === 'webnn' || s.indexOf('webnn-') === 0) ? 'fp16' : 'q8';
  }
  // opt.dtype 可指定（例如 'int4qdq'）；未指定就用 qwenDtypeForStep(step)。模型沒有列出 → null。
  function qwenFileForStep(modelId, step, opt) {
    const files = QWEN_FILES[modelId];
    if (!files) return null;
    const d = (opt && opt.dtype) || qwenDtypeForStep(step);
    return { dtype: d, file: files[d] || null, provisional: d === 'fp16' };
  }

  // ── 輸出驗證（正確性守門）：一個落點只有在輸出合理時才算成功 ──
  // kind：'logits'（語言模型 logits，|x| 上限 1e3）、'embeddings'（嵌入，1e3）、'mask'（分割 logits，1e4）。
  // ref：同一個小探針輸入在 wasm 跑出來的參考輸出（可選）；有 ref 時比最大相對誤差（max|a-b| / max|ref|）。
  // 回傳 { ok:true } 或 { ok:false, reason:'…' }。reason 是一行中文，會被 tryWithFallback 記成「步驟：輸出驗證失敗：…」。
  const VALIDATE_BOUND = { logits: 1e3, embeddings: 1e3, mask: 1e4 };
  const VALIDATE_TOL = 0.1;
  function validateOutput(kind, out, ref, opt) {
    const bound = (opt && opt.bound) || VALIDATE_BOUND[kind];
    if (!bound) return { ok: false, reason: '未知的輸出種類：' + kind };
    if (!out || typeof out.length !== 'number' || out.length === 0) return { ok: false, reason: '輸出是空的' };
    let maxAbs = 0;
    for (let i = 0; i < out.length; i++) {
      const v = Number(out[i]);
      if (!isFinite(v)) return { ok: false, reason: '第 ' + i + ' 個值是 ' + (v !== v ? 'NaN' : '無限大') };
      const a = Math.abs(v);
      if (a > bound) return { ok: false, reason: '第 ' + i + ' 個值 ' + v.toPrecision(4) + ' 超出 ±' + bound + '（' + kind + '）' };
      if (a > maxAbs) maxAbs = a;
    }
    if (ref && typeof ref.length === 'number') {
      if (ref.length !== out.length) return { ok: false, reason: '長度與參考不同（' + out.length + ' 對 ' + ref.length + '）' };
      let refMax = 0, diff = 0;
      for (let i = 0; i < ref.length; i++) {
        const r = Math.abs(Number(ref[i])); if (r > refMax) refMax = r;
        const d = Math.abs(Number(out[i]) - Number(ref[i])); if (d > diff) diff = d;
      }
      const rel = diff / Math.max(refMax, 1e-6);
      const tol = (opt && opt.tol != null) ? opt.tol : VALIDATE_TOL;
      if (rel > tol) return { ok: false, reason: '與 wasm 參考的最大相對誤差 ' + (rel * 100).toFixed(1) + '% 超過 ' + (tol * 100).toFixed(0) + '%' };
    }
    return { ok: true };
  }

  // 每個模型＋步驟＋環境只跑一次探針；結果存 storage（localStorage 形式：getItem／setItem），讀寫失敗就不快取。
  //   opt: { model, step, env, storage, kind, probe: async () => out, ref?, tol?, bound?, logOnly? }
  //   logOnly（WebNN 關閉時的 webgpu）：不擋落點，只回傳原因供記錄。
  // 回傳 { ok, reason, cached, logOnly }。
  // PROBE_VERSION：探針的內容（輸入圖樣、比對方式）改了就加一，舊版本的裁定不再被讀取。
  //   v1 = 均勻灰色 32×32（會放過 SlimSAM npu 的錯誤輸出）；v2 = 固定種子非均勻圖樣＋與 wasm 參考比對。
  const PROBE_VERSION = 2;
  function verdictKey(model, step, env) { return 'faWebnnVerdict:p' + PROBE_VERSION + ':' + String(model) + ':' + String(step) + ':' + String(env || 'default'); }
  function readVerdict(storage, key) {
    try { const raw = storage && storage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function writeVerdict(storage, key, v) {
    try { if (storage) storage.setItem(key, JSON.stringify(v)); } catch (_) {}
  }
  async function probeOnce(opt) {
    const o = opt || {};
    const key = verdictKey(o.model, o.step, o.env);
    const cached = readVerdict(o.storage, key);
    if (cached && typeof cached.ok === 'boolean') {
      return { ok: o.logOnly ? true : cached.ok, reason: cached.reason || '', cached: true, logOnly: !!o.logOnly };
    }
    let verdict;
    try {
      const out = await o.probe();
      verdict = validateOutput(o.kind, out, o.ref, { tol: o.tol, bound: o.bound });
    } catch (err) {
      verdict = { ok: false, reason: '探針執行失敗：' + oneLine(err) };
    }
    const rec = { ok: !!verdict.ok, reason: verdict.reason || '', at: 0 };
    writeVerdict(o.storage, key, rec);
    return { ok: o.logOnly ? true : rec.ok, reason: rec.reason, cached: false, logOnly: !!o.logOnly };
  }

  // 把一個步驟包成「輸出要先通過驗證」：驗證失敗就丟錯，tryWithFallback 會記原因並往下一步。
  //   run 回傳的值要是 { value, out }（out 是要驗證的陣列）；驗證用的參考與種類由 opt 給。
  function validatedStep(name, run, opt) {
    const o = opt || {};
    return {
      name: name,
      run: async () => {
        const r = await run();
        const v = validateOutput(o.kind, r && r.out, o.ref, { tol: o.tol, bound: o.bound });
        if (!v.ok) throw new Error('輸出驗證失敗：' + v.reason);
        return r.value;
      },
    };
  }

  return {
    qwenDtypeForStep: qwenDtypeForStep,
    qwenFileForStep: qwenFileForStep,
    webnnVerified: webnnVerified,
    WEBNN_ENABLED: WEBNN_ENABLED,
    isEnabled: isEnabled,
    setEnabledForTest: setEnabledForTest,
    WEBNN_VERIFIED: WEBNN_VERIFIED,
    QWEN_FILES: QWEN_FILES,
    validateOutput: validateOutput,
    verdictKey: verdictKey,
    PROBE_VERSION: PROBE_VERSION,
    readVerdict: readVerdict,
    writeVerdict: writeVerdict,
    probeOnce: probeOnce,
    validatedStep: validatedStep,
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
