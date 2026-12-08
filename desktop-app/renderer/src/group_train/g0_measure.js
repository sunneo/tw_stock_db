'use strict';
// G0 量測：用真實訓練步的梯度跑 grad_stats，並量權重的變髒分頁比例。
//
// 梯度來源（都不是隨機數）：
//   A. fixture 內 step1Grads：renderer/src/studio-lib/fixtures/full_param_parity_{f64,f32}.json
//      由 PyTorch autograd 對同一組初始權重與第 1 批資料算出的步 1 梯度（真實反向傳播）。
//      模型：V=48, d=32, L=2, H=4, F=64, T=12，共 22176 個參數；批次：1 條序列、12 個輸入詞元。
//   B. 同一套 JS 訓練核心（studio-lib/core/full_param_train.js）跑「較大」設定，權重用固定種子初始化、
//      詞元用固定種子產生（合成）。這是真的反向傳播，但權重沒有被訓練過、資料不是文字，
//      只用來看分頁大小與模型大小的關係，數字不代表真實訓練。
//
// 用法：node g0_measure.js   （輸出 JSON 到 stdout）

const fs = require('fs');
const path = require('path');
const GS = require('./grad_stats.js');
const STUDIO = path.join(__dirname, '..', 'studio-lib');
const FX = (name) => JSON.parse(fs.readFileSync(path.join(STUDIO, 'fixtures', name), 'utf8'));

function fixtureGrads(name) {
  const fx = FX(name);
  const keys = Object.keys(fx.step1Grads);
  const arrays = keys.map((k) => fx.step1Grads[k]);
  const f32 = GS.concatF32(arrays);
  const cfg = fx.cfg;
  return { name, dtype: fx.dtype, cfg, batchTokens: fx.batches[0].length, floats: f32.length, f32, stats: GS.gradStats(f32) };
}

// 權重變髒：f64 fixture 的 init 與 final（20 步後）逐分頁比對（以 f32 表示）
function fixtureWeightChange() {
  const fx = FX('full_param_parity_f64.json');
  const keys = Object.keys(fx.final);
  const initArr = [];
  for (const k of keys) {
    if (k === 'emb' || k === 'nf') initArr.push(fx.init[k]);
    else { const [l, name] = k.split('.'); initArr.push(fx.init.layers[+l.slice(1)][name]); }
  }
  const a = GS.concatF32(initArr);
  const b = GS.concatF32(keys.map((k) => fx.final[k]));
  return [4096, 65536].map((pb) => GS.changedPageFrac(a, b, pb));
}

// B：較大設定，同一套 JS 訓練核心，固定種子
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function syntheticLarge() {
  const T = require(path.join(STUDIO, 'core', 'full_param_train.js'));
  const cfg = { V: 2048, d: 128, L: 2, H: 4, F: 256, T: 64, kvH: 4, qkNorm: false };
  const rnd = mulberry32(20261209);
  const gauss = (n, s) => { const o = new Float64Array(n); for (let i = 0; i < n; i++) { const u = rnd() || 1e-12, v = rnd(); o[i] = s * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); } return o; };
  const ones = (n) => new Float64Array(n).fill(1);
  const d = cfg.d, F = cfg.F;
  const init = { emb: gauss(cfg.V * d, 0.02), nf: ones(d), layers: [] };
  for (let l = 0; l < cfg.L; l++) {
    init.layers.push({
      n1: ones(d), n2: ones(d),
      Wq: gauss(d * d, 1 / Math.sqrt(d)), Wk: gauss(d * d, 1 / Math.sqrt(d)), Wv: gauss(d * d, 1 / Math.sqrt(d)), Wo: gauss(d * d, 1 / Math.sqrt(d)),
      Wg: gauss(d * F, 1 / Math.sqrt(d)), Wu: gauss(d * F, 1 / Math.sqrt(d)), Wd: gauss(F * d, 1 / Math.sqrt(F)),
    });
  }
  const tokens = Array.from({ length: cfg.T + 1 }, () => Math.floor(rnd() * cfg.V));
  const m = T.fromInit(cfg, init);
  // 只做前向＋反向（不裁剪、不更新），取得未裁剪的步 1 梯度
  const be = T.cpuBackend();
  const t0 = process.hrtime.bigint();
  return (async () => {
    const f = await T.forward(m, tokens, be);
    const g = await T.backward(m, f.cache, be);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const flat = [];
    T.eachParam(m, g, (p, gg) => flat.push(gg));
    const f32 = GS.concatF32(flat);
    return { name: 'synthetic-large (seeded)', cfg, batchTokens: tokens.length, floats: f32.length, loss: f.loss, stepMs: ms, f32, stats: GS.gradStats(f32) };
  })();
}

(async () => {
  const os = require('os');
  const res = { machine: { cpu: os.cpus()[0].model, cores: os.cpus().length, ram_GB: +(os.totalmem() / 2 ** 30).toFixed(1), node: process.version, platform: os.platform() }, runs: [] };
  for (const f of ['full_param_parity_f64.json', 'full_param_parity_f32.json']) {
    const g = fixtureGrads(f);
    res.runs.push({ name: 'fixture ' + f, dtype: g.dtype, cfg: g.cfg, batchTokens: g.batchTokens, floats: g.floats, bytes: g.f32.byteLength, stats: g.stats });
  }
  res.weightChangedPages = fixtureWeightChange();
  const big = await syntheticLarge();
  res.runs.push({ name: big.name, cfg: big.cfg, batchTokens: big.batchTokens, floats: big.floats, bytes: big.f32.byteLength, loss: big.loss, stepMs: big.stepMs, stats: big.stats });
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
})().catch((e) => { console.error('錯誤：' + e.stack); process.exit(1); });
