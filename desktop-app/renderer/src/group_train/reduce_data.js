(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaReduceData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // 訓練資料與初始權重（G2）。全部由種子決定，各台機器不用傳資料就能重現同一批。
    //   語料：二元組（bigram）馬可夫鏈，每個詞元有少數偏好後繼（可學的結構，損失會真的下降）。
    //   這是合成語料：用來比較「同樣資料下的訓練軌跡與速度」，不代表任何真實語言模型的品質。
    //   初始權重：正態（σ＝0.02）；名稱為正規化權重（n1、n2、nf、qn、kn）者初始化為 1。

    function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return (s + 0.5) / 4294967296; }; }

    // 回傳 M 條長度 T+1 的序列（Int32 陣列的陣列）
    function makeCorpus(o) {
        const { V, T, M, seed } = o;
        const r = rng(seed);
        const fav = [];
        for (let a = 0; a < V; a++) {
            const cand = [];
            for (let k = 0; k < 4; k++) cand.push((r() * V) | 0);
            fav.push(cand);
        }
        const seqs = [];
        for (let s = 0; s < M; s++) {
            const row = new Array(T + 1);
            let a = (r() * V) | 0;
            row[0] = a;
            for (let t = 1; t <= T; t++) {
                // 80% 從偏好後繼取，20% 均勻隨機
                const nxt = r() < 0.8 ? fav[a][(r() * 4) | 0] : ((r() * V) | 0);
                row[t] = nxt; a = nxt;
            }
            seqs.push(row);
        }
        return seqs;
    }

    // 第 step 步（從 0 起算）的批次：取語料中連續的 B 條（循環）
    function batchAt(corpus, step, B) {
        const M = corpus.length, out = [];
        for (let j = 0; j < B; j++) out.push(corpus[(step * B + j) % M]);
        return out;
    }

    function gaussian(r) { const u = r(), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

    // layout：[[名稱, 長度], ...]（由 cpu-py 工作者的 init 回傳）
    function initParams(layout, seed) {
        const r = rng(seed);
        const out = {};
        for (const [name, len] of layout) {
            const a = new Float64Array(len);
            const isNorm = /(^|\.)(n1|n2|nf|qn|kn)$/.test(name);
            for (let i = 0; i < len; i++) a[i] = isNorm ? 1 : 0.02 * gaussian(r);
            out[name] = a;
        }
        return out;
    }

    function paramCount(layout) { return layout.reduce((s, [, n]) => s + n, 0); }

    // 由 cfg 直接算出參數佈局（與 cpu-py 工作者的 init 回傳、cudaweb 的 paramList 同一順序與長度）。
    // GPU 工作者不經過 Python，所以用這個；run_gpu_check.js 會把它與 Python 的回傳逐項對照。
    function layoutOf(cfg) {
        const { V, d, L, H, F } = cfg;
        const kvH = cfg.kvH || H;
        const hd = d / H, kd = kvH * hd;
        const out = [['emb', V * d], ['nf', d]];
        for (let l = 0; l < L; l++) {
            const p = 'L' + l + '.';
            out.push([p + 'n1', d], [p + 'n2', d], [p + 'Wq', d * d], [p + 'Wk', d * kd], [p + 'Wv', d * kd], [p + 'Wo', d * d]);
            if (cfg.qkNorm) out.push([p + 'qn', hd], [p + 'kn', hd]);   // 與 Python 佈局相同：qn／kn 緊接 Wo
            out.push([p + 'Wg', d * F], [p + 'Wu', d * F], [p + 'Wd', F * d]);
        }
        return out;
    }

    return { rng, makeCorpus, batchAt, initParams, paramCount, layoutOf };
});
