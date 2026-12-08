'use strict';
// G3 正確性閘：同一組參數、同一批序列，GPU（cudaweb／WebGPU，隱藏 Electron）的平均梯度 vs CPU（cpu-py／PyTorch，f32）。
// 門檻（事前定好）：逐名稱相對誤差（max|差| ÷ max|參考|）≤ 1e-4（f32 GPU 與 f32 CPU 的加總順序不同，1e-5 太嚴，不合理）。
// 也檢查：reduce_data.layoutOf(cfg) 與 Python 工作者回傳的參數佈局逐項相同。
// 用法：node renderer/src/group_train/run_gpu_check.js [--size=medium] [--python=python] [--seqs=2]
const path = require('path');
const { createCpuPyResource } = require('../studio-lib/host/hetero_cpu_py.js');
const { createGpuWorker } = require('./reduce_gpu_worker.js');
const D = require('./reduce_data.js');
const { SIZES } = require('./run_group.js');

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const sizeName = arg('size', 'medium');
const PY = arg('python', 'python');
const NSEQ = Number(arg('seqs', '2'));
const GATE = 1e-4;
const cfg = SIZES[sizeName];
let ok = 0, bad = 0;
const check = (name, c, d) => { if (c) { ok++; console.log('ok   ' + name); } else { bad++; console.log('FAIL ' + name + (d === undefined ? '' : ' ' + JSON.stringify(d).slice(0, 300))); } };
const rel = (a, b) => { const out = {}; for (const k of Object.keys(b)) { let m = 0, s = 0; for (let i = 0; i < b[k].length; i++) { s = Math.max(s, Math.abs(b[k][i])); m = Math.max(m, Math.abs(a[k][i] - b[k][i])); } out[k] = s > 0 ? m / s : m; } return out; };
const worst = (e) => Object.entries(e).reduce((w, [k, v]) => (v > w.v ? { k, v } : w), { k: '', v: 0 });

(async () => {
    const cpu = await createCpuPyResource({ id: 'chk-cpu', python: PY, cfg, dtype: 'float32', rate: 1 });
    const layout = cpu.layout;
    const mine = D.layoutOf(cfg);
    check('佈局：reduce_data.layoutOf(cfg) 與 Python 工作者回傳逐項相同（名稱、長度、順序）', JSON.stringify(mine) === JSON.stringify(layout), { py: layout.length, mine: mine.length });

    const params = D.initParams(layout, 20261209);
    const corpus = D.makeCorpus({ V: cfg.V, T: cfg.T, M: 64, seed: 4242 });
    const seqs = corpus.slice(0, NSEQ);
    const ref = await cpu.impl.gradient({ params, seqs });

    const gpu = createGpuWorker({ cfg, names: layout, log: (s) => console.log('     ' + s) });
    let g1, g2;
    try {
        g1 = await gpu.impl.gradient({ params, seqs });   // 第一次含 shader 編譯與裝置建立
        g2 = await gpu.impl.gradient({ params, seqs });   // 穩態
    } finally {
        gpu.impl.close();
        cpu.impl.close();
    }
    const e = rel(g2.grads, ref.grads);
    const w = worst(e);
    console.log(`     尺寸 ${sizeName}：參數 ${D.paramCount(layout)}；序列 ${NSEQ} 條`);
    console.log(`     損失 CPU ${ref.loss.toFixed(7)}  GPU ${g2.loss.toFixed(7)}；GPU 第一次 ${g1.ms.toFixed(0)} ms、穩態 ${g2.ms.toFixed(0)} ms（計算 ${(g2.computeMs || 0).toFixed(0)} ms）；CPU ${ref.ms.toFixed(0)} ms`);
    check(`梯度：GPU vs CPU（f32）逐名稱相對誤差 ≤ ${GATE}（最差 ${w.v.toExponential(3)} @ ${w.k}）`, w.v <= GATE, w);
    check('損失：GPU vs CPU 相對誤差 ≤ 1e-4', Math.abs(g2.loss - ref.loss) <= 1e-4 * Math.max(1, Math.abs(ref.loss)), { gpu: g2.loss, cpu: ref.loss });
    check('穩態重複呼叫結果一致（第一次與第二次梯度相同）', worst(rel(g2.grads, g1.grads)).v === 0 || worst(rel(g2.grads, g1.grads)).v < 1e-6, worst(rel(g2.grads, g1.grads)));
    console.log(`\n${bad === 0 ? 'PASS' : 'FAIL'} run_gpu_check（${path.basename(__filename)}）：${ok} 項通過，${bad} 項失敗`);
    process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('錯誤：' + (e && e.stack ? e.stack : e)); process.exit(1); });
