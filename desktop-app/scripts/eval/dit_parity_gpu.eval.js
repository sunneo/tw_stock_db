// 真顯示卡的條件分支逐值對拍：真桌面版的顯示卡（WebGPU）跑一步（含條件／空條件），對 float64 PyTorch 參考（FA_EVAL_DATA，由 dit_parity_ref.js 產生）比損失與全部梯度。
// 門檻沿用假裝置版：損失相對誤差 ≤ 2e-5；各梯度的「最大絕對誤差 ÷ 該梯度最大絕對值」≤ 2e-4。真顯示卡是 f32，預期可能比假裝置大，如實回報數字、不放寬門檻。
// 用法：FA_EVAL=dit_parity_gpu FA_EVAL_DATA_FILE=<json> node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]
return (async () => {
    const R = { cases: [] };
    const fa = window.fa; fa.advancedSettings.offlineMode = false;
    // 模組在 FaStudio 的 holder 裡（embed-code-ui 以 self＝holder 執行 UMD），不是 window 上的全域
    const DDv = (typeof FaStudio !== 'undefined' && FaStudio.FaDitDevice) || window.FaDitDevice;
    if (!DDv) return { error: '渲染行程找不到 FaDitDevice（FaStudio 與 window 都沒有）' };
    if (typeof fa._llmFullGpu !== 'function') return { error: 'window.fa 沒有 _llmFullGpu' };
    const G = await fa._llmFullGpu();
    R.gpu = { hasDevice: !!(G && G.device), reason: G && G.reason, hasExtend: !!(G && typeof G.extend === 'function') };
    try { const ad = G && G.device && G.device.adapterInfo; R.adapter = ad ? { vendor: ad.vendor, architecture: ad.architecture, description: ad.description } : null; } catch (_) { R.adapter = null; }
    if (!G || !G.device) return R;
    const X = FA_EVAL_DATA, cfg = X.cfg;
    const P = DDv.hostParams(X.init, cfg);
    for (const c of X.cases) {
        const r = await DDv.ditStepDevice({ nn: G.nn, device: G.device, cfg, P, xt: X.xt, eps: X.eps, t: X.t, lr: 0, extend: G.extend, tok: c.tok, noUpdate: true });
        const lrel = Math.abs(r.loss - c.loss) / Math.abs(c.loss);
        const per = []; let worst = 0, worstName = '';
        for (const nm of X.names) {
            const a = r.grads[nm], b = c.grads[nm]; let mx = 0, mxd = 0;
            for (let i = 0; i < b.length; i++) { mx = Math.max(mx, Math.abs(b[i])); mxd = Math.max(mxd, Math.abs(a[i] - b[i])); }
            const rel = mx === 0 ? mxd : mxd / mx; per.push({ nm, rel, len: a.length === b.length }); if (rel > worst) { worst = rel; worstName = nm; }
        }
        R.cases.push({ label: c.label, devLoss: r.loss, refLoss: c.loss, lossRel: lrel, lossOk: lrel <= 2e-5, worstGradRel: worst, worstName, gradOk: per.every((p) => p.len && p.rel <= 2e-4), failing: per.filter((p) => !(p.len && p.rel <= 2e-4)).map((p) => p.nm + ':' + p.rel.toExponential(2)) });
    }
    R.ok = R.cases.length === 2 && R.cases.every((c) => c.lossOk && c.gradOk);
    return R;
})();
