// 產生「真顯示卡條件分支對拍」要用的資料檔：在這裡（節點）用 python＋PyTorch（float64）算參考的損失與全部梯度，
// 連同輸入（權重、加噪圖、噪聲、時間步、詞元）寫成 JSON；真桌面版評估（dit_parity_gpu.eval.js）讀進去，在真顯示卡上跑一步，逐值比對。
// 用法：node scripts/eval/dit_parity_ref.js <輸出的 json 路徑>
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const LIB = path.join(__dirname, '..', '..', 'renderer', 'src', 'studio-lib');
const DCo = require(path.join(LIB, 'core', 'diffusion_core.js'));
const DDv = require(path.join(LIB, 'training', 'dit_device.js'));
const out = process.argv[2]; if (!out) { console.log('用法：node dit_parity_ref.js <輸出 json>'); process.exit(2); }
const cfg = { H: 8, W: 8, C: 3, patch: 2, d: 16, F: 32, heads: 2, L: 2, T: 100, textCond: true, Tt: 24 };
const D = DCo.ditDims(cfg), abar = DCo.alphaBars(DCo.betasLinear(cfg.T, 1e-4, 0.02));
const img = new Float64Array(64 * 3); for (let i = 0; i < 64; i++) { img[i * 3] = 0.5; img[i * 3 + 1] = -0.5 + (i % 8) / 16; img[i * 3 + 2] = -0.5; }
const init = DCo.ditInit(cfg, 7), t = 37, eps = DCo.gaussArr(4242, D.N * D.pd, 1), x0 = DCo.patchifyC(img, 8, 8, 2, 3);
const xt = Array.from(DCo.qSample(x0, eps, abar[t])), epsA = Array.from(eps);
const pick = (() => { for (const c of [['python', []], ['py', ['-3']]]) { try { cp.execFileSync(c[0], c[1].concat(['-c', 'import torch']), { stdio: 'ignore' }); return c; } catch (e) { /* 下一個 */ } } return null; })();
if (!pick) { console.log('找不到有 torch 的 python'); process.exit(3); }
const cases = [];
for (const [label, tok] of [['有條件（紅色）', DCo.encodeText('紅色', 24)], ['空條件', []]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-dpref-')), jp = path.join(dir, 'job.json');
    fs.writeFileSync(jp, JSON.stringify({ cfg, lr: 0.01, opt: 'sgd', items: [{ t, xt, eps: epsA, tok }], init, dtype: 'float64', T: 100 }));
    const o = cp.execFileSync(pick[0], pick[1].concat([path.join(LIB, 'python', 'diffusion_cpu.py'), '--job', jp]), { encoding: 'utf8', maxBuffer: 1 << 28 });
    const rec = o.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.step === 1);
    cases.push({ label, tok, loss: rec.loss, grads: rec.grads });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* */ }
}
fs.writeFileSync(out, JSON.stringify({ cfg, init, t, xt, eps: epsA, names: DDv.paramNames(cfg), cases }));
console.log('已寫 ' + out + '（' + (fs.statSync(out).size / 1024).toFixed(0) + ' KB）；案例：' + cases.map((c) => c.label + ' 損失 ' + c.loss.toFixed(6)).join('；'));
