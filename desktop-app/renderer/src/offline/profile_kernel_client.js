/* profile_kernel_client.js — offline client 的 kernel 選型接線（純邏輯，UMD：node 可測，
 * 瀏覽器掛 self.FaProfileKernelClient）。
 *
 * 盤點（2026-12-29，merged kernel 里程碑 3；下午查證修正）：GGUF 推論存在
 * （local-proxy.js node-llama-cpp、LLAMA_MODELS 白名單、HF 官方 Q8_0、
 * Windows x64 only），但本地 merged GGUF 沒有載入點；renderer 離線聊天走
 * gpu/qwen_models.js + qwen_chat.js 的 ONNX q8 WebGPU 路徑，LoRA 走既有
 * 槽版（lora.bin、nr-engine externalData），inference_idiom.js 尚未被任何
 * client 引用。所以接線先做成這個 seam：
 * 未來的 llama.cpp client（或任何要依 per-machine profile 選 GGUF 的 caller）
 * 只呼叫 createProfileKernelClient(...).select(shape)，flag 與 guard 都在這裡收口，
 * 不必各自重寫 fallback 邏輯。ONNX 路徑不經過這支，行為不受影響。
 *
 * 行為契約：
 *   flag profileSelect 關（預設）→ 直接回 legacySelect(shape) 的結果，
 *     不讀 profile、不呼叫 kernelCheck（differential：與接線前完全相同）。
 *   flag 開 → 以 inference_idiom runtime 的 selectProfileForShape 選 kernel：
 *     merged 為預設、缺檔/hash 不符退 base（計數在 runtime counters）、
 *     雙缺或 profile guard 不過 → 退 legacy（generic），不硬載。
 *   singleLoad（預設 true）：decode/prefill 是不同檔案，單次載入的 client
 *     以 decode kernel 跑兩 phase（profile caveat）；prefill 的 ubatch/fa 等
 *     執行參數仍取 prefill 選型。caller 若真的會 reload 可關掉。
 *   kernelVerified=false（沒給 kernelCheck）時 verifyBeforeLoad=true：
 *     caller 載入前必須自己重驗 sha256，不假裝驗過。
 */
(function (root, factory) {
  const idiom = (typeof module === 'object' && module && module.exports)
    ? require('./inference_idiom.js')
    : (root && root.FaInferenceIdiom);
  const lib = factory(idiom);
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  if (root) root.FaProfileKernelClient = lib;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function (I) {
  'use strict';

  function createProfileKernelClient(opt) {
    const o = opt || {};
    const idiom = o.idiom || I;
    if (!idiom || typeof idiom.createRuntime !== 'function') {
      throw new Error('profile_kernel_client: inference_idiom 未載入');
    }
    const flags = idiom.normalizeFlags(o.flags);
    const runtime = idiom.createRuntime({ flags });
    const legacySelect = typeof o.legacySelect === 'function' ? o.legacySelect : null;
    const singleLoad = o.singleLoad !== false;
    let legacyRuns = 0, profileRuns = 0;

    function legacy(shape, reason, profileSelection) {
      legacyRuns++;
      return {
        source: 'legacy', reason,
        legacy: legacySelect ? legacySelect(shape) : null,
        profileSelection: profileSelection || null,
      };
    }

    function select(shape) {
      if (!flags.profileSelect) return legacy(shape, 'flag-off', null);
      const sel = runtime.selectProfileForShape(o.profile, shape, { kernelCheck: o.kernelCheck });
      if (!sel) return legacy(shape, 'profile-guard', null);
      if (sel.kernelUnavailable) return legacy(shape, 'kernel-unavailable', sel);
      if (!sel.kernel) return legacy(shape, 'profile-no-kernel', sel);

      let kern = sel, kernelPhase = sel.phase, note = '';
      if (singleLoad && sel.phase === 'prefill') {
        const dshape = Object.assign({}, shape, { batchTokens: 1, phase: 'decode' });
        const dsel = runtime.selectProfileForShape(o.profile, dshape, { kernelCheck: o.kernelCheck });
        if (dsel && dsel.kernel && !dsel.kernelUnavailable) {
          kern = dsel; kernelPhase = 'decode';
          note = ' singleLoad: prefill 參數 + decode kernel';
        } else {
          note = ' singleLoad: decode kernel 不可用，改用 prefill kernel';
        }
      }
      profileRuns++;
      return {
        source: 'profile',
        phase: sel.phase, depth: sel.depth,
        quant: kern.quant, threads: sel.threads, ubatch: sel.ubatch,
        cpuMask: sel.cpuMask, cpuStrict: sel.cpuStrict, poll: sel.poll,
        fa: sel.fa, prio: sel.prio,
        kernel: kern.kernel, kernelPhase,
        modelFile: kern.modelFile, modelSha256: kern.modelSha256,
        kernelVerified: !!kern.kernelVerified,
        verifyBeforeLoad: !kern.kernelVerified,
        kernelFallback: !!kern.kernelFallback,
        kernelFallbackReason: kern.kernelFallbackReason || null,
        fallbackKernel: kern.fallbackKernel || null,
        fallbackModelFile: kern.fallbackModelFile || null,
        fallbackModelSha256: kern.fallbackModelSha256 || null,
        reason: sel.reason + note,
        profileSelection: sel,
      };
    }

    return {
      flags, select,
      stats() {
        return Object.assign({ legacyRuns, profileRuns, singleLoad }, runtime.counters());
      },
    };
  }

  return { createProfileKernelClient };
});
