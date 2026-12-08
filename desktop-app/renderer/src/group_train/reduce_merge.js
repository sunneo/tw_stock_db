(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaReduceMerge = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // 梯度合併（G1）：依樣本數加權、依切片序號固定順序相加，按層分塊推入。
    //
    // 與 studio-lib/core/hetero_step.js 的 finishStep 同一個合併契約（那裡的實作寫在閉包裡、沒有匯出，所以這裡另寫純函式版）：
    //   權重 w_r ＝ n_r ／ N（N ＝ 所有切片的序列總數）
    //   加總順序 ＝ 切片序號由小到大（切片序號＝該切片最小的原始序列索引），與抵達先後無關
    //   每個元素 sum = 0; 依序 sum += w_r · g_r[i]
    // 所以同一組切片，不管哪個節點先送完、各層以什麼順序抵達，結果逐位元相同。
    //
    // 用法：
    //   const m = createMerger({ slices: [{ slice, n }, ...], names: ['L0.Wq', ...], onLayer? })
    //   m.pushLayer(slice, name, Float64Array)   // 任意順序；某層的所有切片到齊就立刻加總（邊算邊合併）
    //   await m.whenComplete()  → { grads: { name: Float64Array }, gradNormSq }
    //   m.status()             → { have, need, missing: [...] }   給診斷用
    //
    // 不做裁剪與 AdamW（那是協調端的事，見 hetero_step.js）。

    function createMerger(opts) {
        const slices = (opts && opts.slices) || [];
        const names = (opts && opts.names) || [];
        if (slices.length === 0) throw new Error('至少要有一個切片');
        if (names.length === 0) throw new Error('至少要有一個層名');
        const seen = new Set();
        let N = 0;
        for (const s of slices) {
            if (!Number.isInteger(s.slice) || s.slice < 0) throw new Error('切片序號必須是非負整數');
            if (seen.has(s.slice)) throw new Error('切片序號重複：' + s.slice);
            if (!Number.isInteger(s.n) || s.n <= 0) throw new Error('切片 ' + s.slice + ' 的序列數必須是正整數');
            seen.add(s.slice);
            N += s.n;
        }
        const order = slices.slice().sort((a, b) => a.slice - b.slice);
        const weight = new Map(order.map((s) => [s.slice, s.n / N]));
        const nameSet = new Set(names);
        const onLayer = (opts && opts.onLayer) || null;

        const got = new Map();     // name → Map(slice → Float64Array)
        const grads = {};          // 已完成的層
        let doneCount = 0;
        const waiters = [];
        const need = names.length;

        function finalize(name, parts) {
            const n = parts.get(order[0].slice).length;
            const sum = new Float64Array(n);
            for (const s of order) {
                const g = parts.get(s.slice), w = weight.get(s.slice);
                for (let i = 0; i < n; i++) sum[i] += w * g[i];
            }
            grads[name] = sum;
            doneCount++;
            if (onLayer) onLayer(name, sum);
            if (doneCount === need) {
                const list = waiters.splice(0);
                for (const w of list) w.resolve(result());
            }
        }

        function result() {
            let sq = 0;
            for (const name of names) {
                const g = grads[name];
                for (let i = 0; i < g.length; i++) sq += g[i] * g[i];
            }
            return { grads, gradNormSq: sq };
        }

        function pushLayer(slice, name, arr) {
            if (!weight.has(slice)) throw new Error('未知的切片序號：' + slice);
            if (!nameSet.has(name)) throw new Error('未知的層名：' + name);
            if (!arr || typeof arr.length !== 'number') throw new Error('層 ' + name + ' 的資料不是陣列');
            if (grads[name]) throw new Error('層 ' + name + ' 已完成，不接受新的推入（重複？）');
            let parts = got.get(name);
            if (!parts) { parts = new Map(); got.set(name, parts); }
            // 同一層的各切片長度必須相同（不同層長度可以不同：嵌入與注意力權重大小不一樣）
            const first = parts.size ? parts.values().next().value : null;
            if (first && arr.length !== first.length) throw new Error('層 ' + name + ' 切片 ' + slice + ' 長度 ' + arr.length + ' 與同層的 ' + first.length + ' 不符');
            if (parts.has(slice)) throw new Error('重複推入：層 ' + name + '、切片 ' + slice);
            // 複製一份：呼叫端之後重用緩衝不會改到已收的梯度
            parts.set(slice, Float64Array.from(arr));
            if (parts.size === order.length) { got.delete(name); finalize(name, parts); }
        }

        function status() {
            const missing = [];
            for (const name of names) {
                if (grads[name]) continue;
                const p = got.get(name);
                const have = p ? p.size : 0;
                if (have < order.length) missing.push({ name, have, need: order.length });
            }
            return { have: doneCount, need, missing };
        }

        function whenComplete() {
            if (doneCount === need) return Promise.resolve(result());
            return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
        }

        return { pushLayer, whenComplete, status, weight: (slice) => weight.get(slice), N };
    }

    return { createMerger };
});
