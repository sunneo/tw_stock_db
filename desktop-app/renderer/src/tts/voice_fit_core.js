/* 聲音擬合（voice fitting）核心：不算梯度，用無梯度的演化策略調整 Kokoro 語音包的「混合權重＋風格偏移」，
 * 讓合成出來的聲音在聲紋嵌入（ECAPA，192 維）上與使用者錄音的餘弦相似度最高。
 *
 * 參數（維度 K+256）：
 *   - K 個現有聲音的混合權重（logits → softmax，保證非負、和為 1）
 *   - 256 維風格偏移 δ，加在混合後語音包的每一列（只做平移，不動列與列之間的差異）
 * 目標：loss = 1 − 平均餘弦相似度（合成句 × 使用者樣本的所有組合）。
 * 搜尋：可分離（對角）的 (μ, λ) 演化策略，步長用 1/5 規則調整；全部用注入的 rng 與注入的 synth／embed，
 * 所以同一個 seed 與同一組輸入會得到同一條 loss 曲線（方便對拍與實跑比較）。
 * 不自己載入 Kokoro 或 ECAPA：synth(text, matrix) 與 embed(samples) 由呼叫端注入（桌面版／網頁版各自接）。
 * 檢查點：state 可 JSON 序列化；resume 時從 state 續跑，結果與不中斷的跑法一致（測試驗證）。
 * 測試：tests/tts/voice_fit_core.test.js（mock synth／embed）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaVoiceFit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const ROWS = 510, COLS = 256, MATN = ROWS * COLS;

  // 可重現的亂數（mulberry32）＋ Box–Muller 常態
  function makeRng(seed) {
    let a = (Number(seed) >>> 0) || 1;
    const u = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    // 每次只用一個 u1、u2（不留快取），所以狀態只有 a，檢查點存 a 即可精確續跑
    const normal = () => { let u1 = 0; while (u1 === 0) u1 = u(); const u2 = u(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); };
    return { u, normal, state: () => a >>> 0 };
  }

  function softmax(logits) {
    let m = -Infinity; for (const x of logits) if (x > m) m = x;
    const e = logits.map((x) => Math.exp(x - m)); const s = e.reduce((a, b) => a + b, 0);
    return e.map((x) => x / s);
  }

  // 由參數向量建出語音包矩陣（510×256）。voices：K 個 Float32Array(MATN)；x：長度 K+256
  function buildMatrix(voices, x) {
    const K = voices.length; if (x.length !== K + COLS) throw new Error('參數長度不符');
    const p = softmax(Array.from(x.slice(0, K)));
    const out = new Float32Array(MATN);
    for (let k = 0; k < K; k++) { const w = p[k], v = voices[k]; for (let i = 0; i < MATN; i++) out[i] += w * v[i]; }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) out[r * COLS + c] += x[K + c];
    return out;
  }
  function recipeOf(names, x) {
    const K = names.length; const p = softmax(Array.from(x.slice(0, K)));
    return { parts: names.map((id, k) => ({ id, weight: Math.round(p[k] * 1000) / 1000 })), spreadShift: Array.from(x.slice(K, K + COLS)).map((v) => Math.round(v * 1e5) / 1e5) };
  }

  function cosine(a, b) { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return d / (Math.sqrt(na) * Math.sqrt(nb) || 1); }

  // 目標：loss = 1 − 平均餘弦（synth 產生的嵌入 vs 使用者樣本嵌入）。回傳 { loss, sims }
  async function scoreCandidate(x, ctx) {
    const mat = buildMatrix(ctx.voices, x);
    const sims = [];
    for (const text of ctx.texts) {
      const wav = await ctx.synth(text, mat);
      const e = await ctx.embed(wav);
      for (const ue of ctx.userEmbs) sims.push(cosine(e, ue));
    }
    const mean = sims.reduce((a, b) => a + b, 0) / sims.length;
    return { loss: 1 - mean, sims: sims.length };
  }

  // 主流程。opts: { voices, names, texts, userEmbs, synth, embed, gens, lambda, seed, sigma0, state(檢查點), onProgress }
  // 回傳 { ok, state, best: { x, loss }, history: [{gen, best, mean, step}], recipe, matrix? }
  async function fit(opts) {
    if (!opts || !Array.isArray(opts.voices) || opts.voices.length < 1) return { ok: false, error: '需要至少一個現有聲音' };
    if (!opts.texts || !opts.texts.length) return { ok: false, error: '需要至少一句合成文字' };
    if (!opts.userEmbs || !opts.userEmbs.length) return { ok: false, error: '需要使用者錄音的嵌入（至少一段）' };
    const K = opts.voices.length, D = K + COLS, lambda = opts.lambda || 8, mu = Math.max(1, Math.floor(lambda / 2)), gens = opts.gens || 20;
    const ctx = { voices: opts.voices, texts: opts.texts, userEmbs: opts.userEmbs, synth: opts.synth, embed: opts.embed };
    let st = opts.state;
    if (!st) {
      const x0 = new Array(D).fill(0);
      st = { v: 1, K, D, gen: 0, m: x0, sigma: new Array(D).fill(1), s: opts.sigma0 || 0.3, rngState: (opts.seed >>> 0) || 1, best: null, history: [] };
    } else if (st.D !== D) return { ok: false, error: '檢查點與現有聲音數不符（檢查點 ' + st.D + '，目前 ' + D + '）' };
    const rng = makeRng(st.rngState);   // 檢查點存 rngState，續跑與不中斷一致：每代結束後更新
    const weights = []; { const raw = []; for (let i = 0; i < mu; i++) raw.push(Math.log(mu + 0.5) - Math.log(i + 1)); const s = raw.reduce((a, b) => a + b, 0); for (const r of raw) weights.push(r / s); }
    for (let g = st.gen; g < gens; g++) {
      if (opts.isStopped && opts.isStopped()) return { ok: true, stopped: true, state: st, best: st.best, history: st.history, recipe: recipeOf(opts.names || opts.voices.map((_, i) => 'v' + i), st.best ? st.best.x : st.m), matrix: st.best ? buildMatrix(opts.voices, st.best.x) : null };
      const cands = [];
      for (let i = 0; i < lambda; i++) { const z = new Array(D); for (let j = 0; j < D; j++) z[j] = rng.normal(); const x = new Array(D); for (let j = 0; j < D; j++) x[j] = st.m[j] + st.s * st.sigma[j] * z[j]; cands.push({ x, z }); }
      const scored = [];
      for (const c of cands) { const r = await scoreCandidate(c.x, ctx); scored.push({ x: c.x, z: c.z, loss: r.loss }); }
      scored.sort((a, b) => a.loss - b.loss);
      const elite = scored.slice(0, mu);
      const prevBest = st.best ? st.best.loss : Infinity;
      if (!st.best || elite[0].loss < st.best.loss) st.best = { x: elite[0].x.slice(), loss: elite[0].loss, gen: g };
      // 均值更新（加權中心）與對角尺度更新（以 elite 的標準化殘差）
      const mNew = new Array(D).fill(0), varNew = new Array(D).fill(0);
      for (let k = 0; k < mu; k++) for (let j = 0; j < D; j++) mNew[j] += weights[k] * elite[k].x[j];
      for (let k = 0; k < mu; k++) for (let j = 0; j < D; j++) { const r = (elite[k].x[j] - st.m[j]) / (st.s * (st.sigma[j] || 1e-9)); varNew[j] += weights[k] * r * r; }
      for (let j = 0; j < D; j++) st.sigma[j] = Math.max(0.05, Math.min(5, Math.sqrt(0.7 * st.sigma[j] * st.sigma[j] + 0.3 * varNew[j] * st.sigma[j] * st.sigma[j])));
      st.m = mNew;
      st.s = st.s * (st.best.loss < prevBest ? 1.1 : 0.9);   // 1/5 規則（以本代是否改進最佳解為準）
      const mean = scored.reduce((a, b) => a + b.loss, 0) / scored.length;
      st.gen = g + 1;
      st.rngState = rng.state();   // 亂數內部狀態：存進檢查點，續跑與不中斷一致
      const rec = { gen: g, best: st.best.loss, mean, step: st.s };
      st.history.push(rec);
      if (opts.onProgress) opts.onProgress(rec);
      if (opts.onCheckpoint) await opts.onCheckpoint(JSON.parse(JSON.stringify(st)));
    }
    return { ok: true, state: st, best: st.best, history: st.history, recipe: recipeOf(opts.names || opts.voices.map((_, i) => 'v' + i), st.best.x), matrix: buildMatrix(opts.voices, st.best.x) };
  }

  return { fit, buildMatrix, recipeOf, cosine, makeRng, softmax, ROWS, COLS, MATN };
});
