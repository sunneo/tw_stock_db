// node scripts/tts-tests/voice_fit_core.test.js
// 聲音擬合核心（無梯度演化策略）：mock synth／embed；驗證 loss 會下降、同 seed 可重現、檢查點續跑與不中斷一致、輸入錯誤會明確回報。
const F = require('../../renderer/src/tts/voice_fit_core.js');
let fail = 0; const ok = (c, n, e) => { if (!c) fail++; console.log((c ? 'ok   ' : 'FAIL ') + n + (e === undefined ? '' : '  ' + JSON.stringify(e).slice(0, 160))); };
const { MATN, COLS } = F;
const rng = F.makeRng(99);
const voices = [0, 1, 2].map(() => { const v = new Float32Array(MATN); for (let i = 0; i < MATN; i++) v[i] = rng.normal() * 0.1; return v; });
const names = ['af_a', 'af_b', 'af_c'];
// mock：合成「波形」＝矩陣 8 個區塊的平均；嵌入＝該 8 維向量（cosine 對應聲音像不像）
const blocks = (m) => { const out = new Float32Array(8); const n = m.length / 8; for (let b = 0; b < 8; b++) { let s = 0; for (let i = b * n; i < (b + 1) * n; i++) s += m[i]; out[b] = s / n; } return out; };
const synth = async (text, m) => blocks(m);
const embed = async (wav) => wav;
const xTarget = new Array(3 + COLS).fill(0).map((_, i) => (i % 5 - 2) * 0.8);
const target = blocks(F.buildMatrix(voices, xTarget));
const userEmbs = [new Float32Array([1, -1, 1, -1, 1, -1, 1, -1])];   // 目標方向與初始合成相差很大，才測得出下降
const base = { voices, names, texts: ['你好', 'hello'], userEmbs, synth, embed, gens: 6, lambda: 8, seed: 5, sigma0: 0.5 };

(async () => {
  // 參數與混合權重
  const w = F.softmax([0, 1, 2]); ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'softmax 和為 1');
  const rec = F.recipeOf(names, xTarget); ok(rec.parts.length === 3 && rec.spreadShift.length === COLS, '配方含 K 個權重與 256 維偏移', rec.parts);
  let thrown = null; try { F.buildMatrix(voices, [0, 1]); } catch (e) { thrown = e; } ok(!!thrown, '參數長度不符會丟錯');

  // loss 下降
  const r1 = await F.fit(base);
  ok(r1.ok && r1.history.length === 6, '跑完 6 代', r1.ok);
  ok(r1.history[5].best < r1.history[0].best, 'loss 嚴格下降（第 6 代最佳 < 第 1 代最佳）', { first: r1.history[0].best, last: r1.history[5].best });
  ok(r1.matrix.length === MATN, '輸出語音包矩陣大小正確');

  // 同 seed 重現
  const r2 = await F.fit(base);
  ok(r2.best.loss === r1.best.loss && JSON.stringify(r2.history) === JSON.stringify(r1.history), '同 seed 完全重現（loss 曲線相同）');

  // 檢查點續跑：中途存 state（第 3 代後），從那裡續跑，應與不中斷一致
  let mid = null;
  await F.fit(Object.assign({}, base, { gens: 3, onCheckpoint: (s) => { mid = s; } }));
  const r3 = await F.fit(Object.assign({}, base, { state: JSON.parse(JSON.stringify(mid)) }));
  ok(r3.ok && r3.state.gen === 6 && r3.best.loss === r1.best.loss && JSON.stringify(r3.history) === JSON.stringify(r1.history), '檢查點續跑與不中斷一致', { a: r3.best.loss, b: r1.best.loss });

  // 錯誤輸入
  ok((await F.fit(Object.assign({}, base, { voices: [] }))).ok === false, '沒有現有聲音 → 明確失敗');
  ok((await F.fit(Object.assign({}, base, { userEmbs: [] }))).ok === false, '沒有使用者嵌入 → 明確失敗');
  ok((await F.fit(Object.assign({}, base, { state: Object.assign({}, mid, { D: 99 }) }))).ok === false, '檢查點與聲音數不符 → 拒絕續跑');

  console.log(fail ? fail + ' 項失敗' : '全部通過'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL 例外', e && e.stack); process.exit(1); });
