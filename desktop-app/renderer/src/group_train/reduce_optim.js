(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaReduceOptim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // AdamW＋全域梯度範數裁剪（G2）。純 JS，參數以 { 名稱: Float64Array } 存放，原地更新。
    // 與 studio-lib/core/hetero_step.js 的協調端 AdamW 同一順序（decoupled wd、偏差修正、裁剪 coef＝min(1, clip/(norm+1e-6))）。
    // 每個節點（含協調端）各自持有一份 state：梯度模式只有協調端用；區域 SGD 模式每個節點用自己的 state。

    function createAdamW(opts) {
        const o = Object.assign({ lr: 1e-3, wd: 0.01, betas: [0.9, 0.999], eps: 1e-8, clip: 1.0 }, opts || {});
        const m = {}, v = {};
        let t = 0;
        function ensure(params) {
            for (const k of Object.keys(params)) {
                if (!m[k]) { m[k] = new Float64Array(params[k].length); v[k] = new Float64Array(params[k].length); }
            }
        }
        // grads：{名稱: Float64Array}（同 params 的形狀）。回傳 { gradNorm, coef }
        function step(params, grads, lr) {
            ensure(params);
            const names = Object.keys(params);
            let sq = 0;
            for (const k of names) { const g = grads[k]; for (let i = 0; i < g.length; i++) sq += g[i] * g[i]; }
            const gradNorm = Math.sqrt(sq);
            const coef = (o.clip > 0 && gradNorm > 0) ? Math.min(1, o.clip / (gradNorm + 1e-6)) : 1;
            t += 1;
            const [b1, b2] = o.betas;
            const LR = lr === undefined ? o.lr : lr;
            const bc1 = 1 - Math.pow(b1, t), bc2 = 1 - Math.pow(b2, t);
            for (const k of names) {
                const p = params[k], g = grads[k], mk = m[k], vk = v[k];
                for (let i = 0; i < p.length; i++) {
                    const gi = g[i] * coef;
                    mk[i] = b1 * mk[i] + (1 - b1) * gi;
                    vk[i] = b2 * vk[i] + (1 - b2) * gi * gi;
                    p[i] *= (1 - LR * o.wd);
                    p[i] -= (LR / bc1) * mk[i] / (Math.sqrt(vk[i]) / Math.sqrt(bc2) + o.eps);
                }
            }
            return { gradNorm, coef, t };
        }
        return { step, steps: () => t };
    }

    return { createAdamW };
});
