'use strict';
// G1 梯度合併測試：加權與固定順序（與抵達先後無關、逐位相同）；分層推入；假節點經真封包（假延遲）的端到端。
// 用法：node renderer/src/group_train/reduce_merge_test.js
const { createMerger } = require('./reduce_merge.js');
const W = require('./reduce_wire.js');
const { createMux, WCLASS, STREAM } = require('./link_mux.js');
const { createFakePair } = require('./link_fake.js');

let ok = 0, bad = 0;
const check = (name, cond, detail) => {
    if (cond) { ok++; console.log('ok   ' + name); }
    else { bad++; console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 300))); }
};
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const sameBits = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

// 參考：依切片序號由小到大，逐元素 sum += (n/N)·g（與 hetero_step.js finishStep 同一順序）
function reference(slices, grads, names) {
    const N = slices.reduce((s, x) => s + x.n, 0);
    const ord = slices.slice().sort((a, b) => a.slice - b.slice);
    const out = {};
    for (const nm of names) {
        const n = grads[ord[0].slice][nm].length, sum = new Float64Array(n);
        for (const s of ord) { const w = s.n / N; const g = grads[s.slice][nm]; for (let i = 0; i < n; i++) sum[i] += w * g[i]; }
        out[nm] = sum;
    }
    return out;
}

async function mergeTests() {
    const names = ['emb', 'L0.Wq', 'L0.Wk', 'L1.Wg'];
    const rand = rng(42);
    const mk = (n) => { const a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = (rand() - 0.5) * Math.pow(10, (rand() * 6) - 3); return a; };
    const slices = [{ slice: 0, n: 2 }, { slice: 2, n: 3 }, { slice: 5, n: 1 }];   // 切片序號不連續也要可以
    const grads = {};
    // 同一層在各切片長度相同；不同層長度不同（嵌入與權重大小不一樣）
    for (const s of slices) { grads[s.slice] = {}; for (const nm of names) grads[s.slice][nm] = mk(257 + 13 * names.indexOf(nm)); }
    const ref = reference(slices, grads, names);

    // 1. 任意抵達順序（每次洗牌，層與切片都交錯）→ 結果逐位相同，且等於參考
    const results = [];
    for (let trial = 0; trial < 8; trial++) {
        const items = [];
        for (const s of slices) for (const nm of names) items.push([s.slice, nm]);
        const r = rng(100 + trial);
        for (let i = items.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [items[i], items[j]] = [items[j], items[i]]; }
        const m = createMerger({ slices, names });
        for (const [sl, nm] of items) m.pushLayer(sl, nm, grads[sl][nm]);
        results.push(await m.whenComplete());
    }
    const allSame = results.every((res) => names.every((nm) => sameBits(res.grads[nm], results[0].grads[nm])));
    check('合併：8 種抵達順序結果逐位相同（固定加總順序）', allSame);
    check('合併：結果逐位等於參考（依切片序號加權加總）', names.every((nm) => sameBits(results[0].grads[nm], ref[nm])));
    let sq = 0; for (const nm of names) for (const v of ref[nm]) sq += v * v;
    check('合併：梯度範數平方與參考一致', Math.abs(results[0].gradNormSq - sq) <= 1e-12 * Math.max(1, sq), { a: results[0].gradNormSq, b: sq });

    // 2. 權重＝n/N，各切片權重總和為 1
    const m0 = createMerger({ slices, names });
    const wsum = slices.reduce((s, x) => s + m0.weight(x.slice), 0);
    check('權重：各切片 n/N 總和為 1', Math.abs(wsum - 1) < 1e-15, { wsum });

    // 3. 分層推入（邊算邊合併）：某層三片到齊就立刻出現在 onLayer，不等其他層
    {
        const seen = [];
        const m = createMerger({ slices, names, onLayer: (nm) => seen.push(nm) });
        for (const s of slices) m.pushLayer(s.slice, 'emb', grads[s.slice].emb);
        check('分層：emb 三片到齊就立即完成（不等其他層）', seen.length === 1 && seen[0] === 'emb', { seen });
        check('分層：未完成時 status 列出缺的層', m.status().missing.length === 3 && m.status().have === 1);
    }

    // 4. 錯誤輸入明確拒絕
    {
        const m = createMerger({ slices, names });
        m.pushLayer(0, 'emb', grads[0].emb);
        let e1 = null, e2 = null, e3 = null;
        try { m.pushLayer(0, 'emb', grads[0].emb); } catch (e) { e1 = e.message; }
        try { m.pushLayer(9, 'emb', grads[0].emb); } catch (e) { e2 = e.message; }
        m.pushLayer(0, 'L0.Wq', new Float64Array(259));
        try { m.pushLayer(2, 'L0.Wq', new Float64Array(3)); } catch (e) { e3 = e.message; }
        check('錯誤：重複推入拒絕', typeof e1 === 'string' && e1.indexOf('重複') >= 0, { e1 });
        check('錯誤：未知切片拒絕', typeof e2 === 'string', { e2 });
        check('錯誤：層長度不符拒絕', typeof e3 === 'string' && e3.indexOf('長度') >= 0, { e3 });
    }
}

// 假節點端到端：3 個假節點各自用一條假連線（假延遲、假頻寬）把分層梯度推給協調端；協調端用 merger 合併。
async function fakeNodeWire(dtype) {
    const names = ['emb', 'L0.Wq', 'L0.Wk', 'L1.Wg'];
    const slices = [{ slice: 0, n: 1 }, { slice: 1, n: 1 }, { slice: 2, n: 2 }];
    const rand = rng(7);
    const grads = {};
    for (const s of slices) { grads[s.slice] = {}; for (const nm of names) { const a = new Float64Array(20000); for (let i = 0; i < a.length; i++) a[i] = rand() - 0.5; grads[s.slice][nm] = a; } }
    const ref = reference(slices, grads, names);
    const merger = createMerger({ slices, names });
    const RID = 77;
    const coordLinks = [];
    const nodeLinks = [];
    let wireBytes = 0;
    for (const s of slices) {
        const [nodeT, coordT] = createFakePair({ latencyMs: 3, bytesPerMs: 4000 });
        const node = createMux({ transport: nodeT });
        const coord = createMux({ transport: coordT });
        W.attachLayerReceiver(coord, WCLASS.TRAIN, (rid) => (rid === RID ? merger : null));
        coordLinks.push(coord); nodeLinks.push(node);
        // 節點：邊算邊送——每層算好就 pushLayer，不等整步
        const sender = W.createLayerSender({ mux: node, wclass: WCLASS.TRAIN, rid: RID, slice: s.slice, n: s.n, dtype });
        for (const nm of names) { await sender.pushLayer(nm, grads[s.slice][nm]); }
        await sender.finish();
        wireBytes += sender.payloadBytes();   // 層負載（不含表頭），與 tx（含表頭）對照
    }
    const res = await Promise.race([merger.whenComplete(), new Promise((_, rej) => setTimeout(() => rej(new Error('超時：合併未完成 ' + JSON.stringify(merger.status()).slice(0, 200))), 8000))]);
    const tx = nodeLinks.reduce((s, l) => s + l.stats.txBytes, 0);
    nodeLinks.forEach((l) => l.close()); coordLinks.forEach((l) => l.close());
    return { res, ref, tx, wireBytes };
}

async function wireTests() {
    const f64 = await fakeNodeWire('f64');
    const f64Same = ['emb', 'L0.Wq', 'L0.Wk', 'L1.Wg'].every((nm) => sameBits(f64.res.grads[nm], f64.ref[nm]));
    check('假節點端到端（f64 線上）：三節點分層推送後，合併結果逐位等於參考', f64Same);
    console.log('     傳輸量（f64，三節點，4 層 × 20000 元素）：框含表頭的實際位元組 ' + f64.tx + '（' + (f64.tx / 1048576).toFixed(3) + ' MiB）');

    const f32 = await fakeNodeWire('f32');
    let maxRel = 0;
    for (const nm of ['emb', 'L0.Wq', 'L0.Wk', 'L1.Wg']) {
        let m = 0, s = 0;
        for (let i = 0; i < f32.ref[nm].length; i++) { s = Math.max(s, Math.abs(f32.ref[nm][i])); m = Math.max(m, Math.abs(f32.res.grads[nm][i] - f32.ref[nm][i])); }
        maxRel = Math.max(maxRel, m / s);
    }
    check('假節點端到端（f32 線上）：合併結果與參考的最大相對誤差 ≤ 1e-6', maxRel <= 1e-6, { maxRel });
    console.log('     傳輸量（f32，同上）：' + f32.tx + ' 位元組（f64 的 ' + (f32.tx / f64.tx * 100).toFixed(1) + '%）；f32 最大相對誤差 ' + maxRel.toExponential(3));
    check('傳輸量：f32 線上約為 f64 的一半（≤ 60%）', f32.tx <= 0.6 * f64.tx, { f32: f32.tx, f64: f64.tx });
}

(async () => {
    await mergeTests();
    await wireTests();
    console.log(`\n${bad === 0 ? 'PASS' : 'FAIL'} reduce_merge_test：${ok} 項通過，${bad} 項失敗`);
    process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('未預期的錯誤', e); process.exit(1); });
