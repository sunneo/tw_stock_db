// Qwen3 GPU 整段解碼模組（FA_QWEN_SRC）與 web-lazy 區塊（llmfullgpu／qwengpu）在真 Electron 內的「載入」冒煙測試：
// 只實例化模組、不跑生成、不量測（不需要量測鎖；但整體執行仍依規則先取量測鎖）。
// 用法：node scripts/eval/real_electron_gpu.run.js qwen_module_load_smoke 17943
// 證明：嵌入區塊與 web-lazy 區塊能在真渲染程序內執行，且頂層 require 全部解析（缺模組會在這裡丟錯）。
return (async () => {
  const R = {};
  const fa = window.fa;
  R.hasFa = !!fa;
  // 1) 產物內嵌的 FA_QWEN_SRC（經 FA 實例的 _qwenModule）
  try {
    const m = fa._qwenModule();
    R.embeddedQwen = { ok: true, keys: Object.keys(m || {}).length };
  } catch (e) {
    R.embeddedQwen = { ok: false, error: String((e && e.message) || e).slice(0, 300) };
  }
  R.gpuCoreLoaded = !!window.FaGpuCore;
  R.navigatorGpu = !!navigator.gpu;
  // 2) web-lazy 區塊：從網頁版資產抓 chunk 文字，取出常數後實例化（與 chunk 內容相同的證據之外，這裡是在真渲染程序內執行）
  const base = new URL('web-lazy/chunks/', location.href).href;
  for (const [file, name] of [['llmfullgpu.js', 'FA_LLMFULL_GPU_SRC'], ['qwengpu.js', 'FA_QWEN_SRC']]) {
    const key = 'webLazy_' + file;
    try {
      const txt = await (await fetch(base + file)).text();
      const src = (new Function(txt + '\nreturn ' + name + ';'))();
      const lib = (new Function(src))();
      R[key] = { ok: true, bytes: txt.length, keys: Object.keys(lib || {}).length };
    } catch (e) {
      R[key] = { ok: false, error: String((e && e.message) || e).slice(0, 300) };
    }
  }
  return R;
})();
