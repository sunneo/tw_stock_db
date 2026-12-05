// node scripts/webnn_device.test.js
'use strict';
const assert = require('assert');
const D = require('../renderer/src/offline/webnn_device.js');

let n = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { n++; console.log('ok  ' + name); }, (e) => { console.error('FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; }); }
const thrower = (msg) => async () => { throw new Error(msg); };
const val = (v, calls) => async () => { if (calls) calls.push(v); return v; };

(async () => {
  // 既有測試是 WebNN 開啟時的行為：先強制開（正式程式的 WEBNN_ENABLED 是 false）。關閉時的行為在最後一段測。
  D.setEnabledForTest(true);
  // ── 設定與裝置字串（與舊行為相同）──
  await ok('預設值是 off', () => { assert.strictEqual(D.DEFAULT_CHOICE, 'off'); assert.strictEqual(D.choiceFromSettings({}), 'off'); assert.strictEqual(D.choiceFromSettings(null), 'off'); });
  await ok('不認得的值 → off', () => { assert.strictEqual(D.normalizeChoice('tpu'), 'off'); assert.strictEqual(D.normalizeChoice(undefined), 'off'); assert.strictEqual(D.normalizeChoice(42), 'off'); });
  await ok('大小寫與空白容錯', () => { assert.strictEqual(D.normalizeChoice(' NPU '), 'npu'); assert.strictEqual(D.choiceFromSettings({ webnnInfer: 'Gpu' }), 'gpu'); });
  await ok('transformers.js device 字串', () => {
    assert.strictEqual(D.transformersDevice('off'), null);
    assert.strictEqual(D.transformersDevice('npu', 'slimsam-77-uniform'), null);
    assert.strictEqual(D.transformersDevice('gpu', 'slimsam-77-uniform'), 'webnn-gpu');
    assert.strictEqual(D.transformersDevice('cpu', 'slimsam-77-uniform'), 'webnn-cpu');
    assert.strictEqual(D.transformersDevice('cpu'), null);
    assert.strictEqual(D.transformersDevice('cpu', 'qwen3-0.6b'), null);
  });
  await ok('ORT execution providers：off 與原本完全相同；webnn 在前', () => {
    assert.deepStrictEqual(D.ortExecutionProviders('off', 'wasm'), ['wasm']);
    assert.deepStrictEqual(D.ortExecutionProviders('off', 'webgpu'), ['webgpu']);
    assert.deepStrictEqual(D.ortExecutionProviders('npu', 'wasm', 'slimsam-77-uniform'), ['wasm']);
    assert.deepStrictEqual(D.ortExecutionProviders('cpu', 'wasm', 'slimsam-77-uniform'), [{ name: 'webnn', deviceType: 'cpu' }, 'wasm']);
  });
  await ok('webnnAvailable', () => {
    assert.strictEqual(D.webnnAvailable(undefined), false);
    assert.strictEqual(D.webnnAvailable({ ml: {} }), false);
    assert.strictEqual(D.webnnAvailable({ ml: { createContext() {} } }), true);
  });

  // ── buildChain：鏈的順序 ──
  await ok('buildChain：off → 原樣（預設行為不變，不加任何步驟）', () => {
    assert.deepStrictEqual(D.buildChain('off', ['webgpu', 'wasm']), ['webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('off', ['wasm']), ['wasm']);
    assert.deepStrictEqual(D.buildChain(undefined, undefined), ['wasm']);
  });
  await ok('buildChain：npu／gpu／cpu → webnn 在最前，後面接原本的 eps', () => {
    const V = { modelId: 'slimsam-77-uniform' };
    assert.deepStrictEqual(D.buildChain('gpu', ['webgpu', 'wasm'], V), ['webnn', 'webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('cpu', ['wasm'], V), ['webnn', 'wasm']);
    assert.deepStrictEqual(D.buildChain('npu', ['webgpu', 'wasm'], V), ['webgpu', 'wasm']);
  });
  await ok('buildChain：insertWebgpu 只在缺 webgpu 時補上，不重複', () => {
    assert.deepStrictEqual(D.buildChain('cpu', ['wasm'], { insertWebgpu: true, modelId: 'slimsam-77-uniform' }), ['webnn', 'webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('cpu', ['webgpu', 'wasm'], { insertWebgpu: true, modelId: 'slimsam-77-uniform' }), ['webnn', 'webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('off', ['wasm'], { insertWebgpu: true }), ['wasm']);
  });

  // ── tryWithFallback：鏈上每個位置 ──
  await ok('位置 1：webnn 成功 → 落在 webnn，webgpu／wasm 都不呼叫，沒有原因', async () => {
    const calls = [];
    const r = await D.tryWithFallback([
      { name: 'webnn', run: val('W', calls) }, { name: 'webgpu', run: val('G', calls) }, { name: 'wasm', run: val('A', calls) },
    ]);
    assert.deepStrictEqual([r.value, r.step, r.reasons, calls], ['W', 'webnn', [], ['W']]);
  });
  await ok('位置 2：webnn 丟例外 → 落在 webgpu，原因一行「webnn：…」', async () => {
    const reasons = [];
    const r = await D.tryWithFallback([
      { name: 'webnn', run: thrower('Unsupported operator X\nline 2') }, { name: 'webgpu', run: val('G') }, { name: 'wasm', run: val('A') },
    ], { onStep: (x) => reasons.push(x) });
    assert.strictEqual(r.step, 'webgpu'); assert.strictEqual(r.value, 'G');
    assert.strictEqual(r.reasons.length, 1); assert.ok(r.reasons[0].startsWith('webnn：')); assert.ok(r.reasons[0].indexOf('\n') < 0);
    assert.deepStrictEqual(reasons, r.reasons);
  });
  await ok('位置 2b：webnn 不可用（沒有 navigator.ml）→ 落在 webgpu，原因寫明不可用', async () => {
    const r = await D.tryWithFallback([
      { name: 'webnn', available: false, unavailableReason: '瀏覽器沒有 navigator.ml' }, { name: 'webgpu', run: val('G') }, { name: 'wasm', run: val('A') },
    ]);
    assert.strictEqual(r.step, 'webgpu'); assert.ok(r.reasons[0].indexOf('webnn：') === 0 && r.reasons[0].indexOf('瀏覽器沒有 navigator.ml') >= 0);
  });
  await ok('位置 3：webnn 失敗、webgpu 失敗 → 落在 wasm，兩行原因依序', async () => {
    const r = await D.tryWithFallback([
      { name: 'webnn', run: thrower('a') }, { name: 'webgpu', run: thrower('no WebGPU adapter') }, { name: 'wasm', run: val('A') },
    ]);
    assert.strictEqual(r.step, 'wasm'); assert.strictEqual(r.reasons.length, 2);
    assert.ok(r.reasons[0].indexOf('webnn：') === 0); assert.ok(r.reasons[1].indexOf('webgpu：') === 0);
  });
  await ok('位置 3b：webnn 不可用、webgpu 不可用 → 落在 wasm', async () => {
    const r = await D.tryWithFallback([
      { name: 'webnn', available: false }, { name: 'webgpu', available: false, unavailableReason: '沒有 navigator.gpu' }, { name: 'wasm', run: val('A') },
    ]);
    assert.strictEqual(r.step, 'wasm'); assert.strictEqual(r.reasons.length, 2); assert.ok(r.reasons[1].indexOf('沒有 navigator.gpu') >= 0);
  });
  await ok('位置 4（全部失敗）：丟出錯誤，err.reasons 有三行，不吞掉', async () => {
    await assert.rejects(D.tryWithFallback([
      { name: 'webnn', run: thrower('x') }, { name: 'webgpu', run: thrower('y') }, { name: 'wasm', run: thrower('z') },
    ]), (e) => e.reasons.length === 3 && /所有執行方式都失敗/.test(e.message) && /wasm：z/.test(e.message));
  });
  await ok('位置 4b：鏈全部不可用 → 丟出錯誤', async () => {
    await assert.rejects(D.tryWithFallback([{ name: 'webnn', available: false }, { name: 'wasm', available: false }]), (e) => e.reasons.length === 2);
  });
  await ok('空鏈 → 丟出錯誤', async () => { await assert.rejects(D.tryWithFallback([]), /退回鏈是空的/); });

  // ── WebNN 關閉：鏈從 webgpu 開始，行為與舊版相同 ──
  await ok('WebNN 關閉：鏈從 webgpu 開始，webgpu 成功時不呼叫 webnn、沒有原因', async () => {
    const calls = [];
    const chain = D.buildChain('off', ['webgpu', 'wasm']);
    const map = { webnn: { name: 'webnn', run: val('W', calls) }, webgpu: { name: 'webgpu', run: val('G', calls) }, wasm: { name: 'wasm', run: val('A', calls) } };
    const r = await D.tryWithFallback(chain.map((x) => map[x]));
    assert.deepStrictEqual([r.step, r.reasons, calls], ['webgpu', [], ['G']]);
  });
  await ok('WebNN 關閉：webgpu 失敗 → 直接 wasm（沒有 webnn 步驟）', async () => {
    const chain = D.buildChain('off', ['webgpu', 'wasm']);
    const map = { webgpu: { name: 'webgpu', run: thrower('no gpu') }, wasm: { name: 'wasm', run: val('A') } };
    const r = await D.tryWithFallback(chain.map((x) => map[x]));
    assert.strictEqual(r.step, 'wasm'); assert.strictEqual(r.reasons.length, 1); assert.ok(r.reasons[0].indexOf('webgpu：') === 0);
  });
  await ok('WebNN 關閉、wasm-only 路徑：鏈只有 wasm（不會憑空多出 webgpu）', async () => {
    assert.deepStrictEqual(D.buildChain('off', ['wasm']), ['wasm']);
  });

  // ── ORT 組建：只有 wasm 的 bundle 註冊不了 webnn／webgpu，鏈上有它們就必須換 webgpu 組建 ──
  await ok('ortBundleFor：鏈裡有 webnn 或 webgpu → ort.webgpu.min.mjs', () => {
    assert.strictEqual(D.ortBundleFor(['webnn', 'webgpu', 'wasm']), 'ort.webgpu.min.mjs');
    assert.strictEqual(D.ortBundleFor(['webnn', 'wasm']), 'ort.webgpu.min.mjs');
    assert.strictEqual(D.ortBundleFor(['webgpu', 'wasm']), 'ort.webgpu.min.mjs');
  });
  await ok('ortBundleFor：只有 wasm 的鏈 → ort.wasm.min.mjs（預設不變）', () => {
    assert.strictEqual(D.ortBundleFor(['wasm']), 'ort.wasm.min.mjs');
    assert.strictEqual(D.ortBundleFor([]), 'ort.wasm.min.mjs');
    assert.strictEqual(D.ortBundleFor(undefined), 'ort.wasm.min.mjs');
  });
  await ok('ortBundleForChoice：off → wasm 組建；npu／gpu／cpu → webgpu 組建', () => {
    assert.strictEqual(D.ortBundleForChoice('off'), 'ort.wasm.min.mjs');
    assert.strictEqual(D.ortBundleForChoice(undefined), 'ort.wasm.min.mjs');
    // 沒有 modelId＝未驗證：原本路線（wasm 組建）；WEBNN_VERIFIED 的模型才會走 webnn
    assert.strictEqual(D.ortBundleForChoice('npu'), 'ort.wasm.min.mjs');
    assert.strictEqual(D.ortBundleForChoice('gpu'), 'ort.wasm.min.mjs');
    assert.strictEqual(D.ortBundleForChoice('cpu'), 'ort.wasm.min.mjs');
  });
  await ok('bundle 名稱常數與 CDN 檔名一致', () => {
    assert.strictEqual(D.ORT_BUNDLE_WASM, 'ort.wasm.min.mjs'); assert.strictEqual(D.ORT_BUNDLE_GPU, 'ort.webgpu.min.mjs');
  });

  // ── 離線 Qwen 對話的後端順序（每個位置）──
  await ok('qwenStepOrder：off → 原本順序 native → cudaweb → transformers（不變）', () => {
    assert.deepStrictEqual(D.qwenStepOrder('off'), ['native', 'cudaweb', 'transformers']);
    assert.deepStrictEqual(D.qwenStepOrder(undefined), ['native', 'cudaweb', 'transformers']);
  });
  await ok('qwenStepOrder：npu／gpu／cpu → webnn 第一位（位置 1）', () => {
    for (const c of ['npu', 'gpu']) assert.strictEqual(D.qwenStepOrder(c, 'qwen3-0.6b')[0], 'webnn'); // Qwen3-0.6B 已驗證 gpu／npu
    assert.ok(D.qwenStepOrder('cpu', 'qwen3-0.6b').indexOf('webnn') < 0); // cpu 未驗證：不接 webnn
    assert.strictEqual(D.qwenStepOrder('cpu', 'slimsam-77-uniform')[0], 'webnn');
  });
  await ok('qwenStepOrder：webnn 之後是 native（位置 2）、cudaweb（位置 3）、transformers（位置 4）', () => {
    assert.deepStrictEqual(D.qwenStepOrder('cpu', 'slimsam-77-uniform'), ['webnn', 'native', 'cudaweb', 'transformers']);
  });
  await ok('qwenStepOrder：WebNN 關閉時完全不含 webnn', () => {
    assert.ok(D.qwenStepOrder('off').indexOf('webnn') < 0);
  });
  // ── 輸出驗證（正確性守門）──
  await ok('validateOutput：logits 合理值通過', () => { assert.deepStrictEqual(D.validateOutput('logits', [1, -2.5, 30]), { ok: true }); });
  await ok('validateOutput：NaN 失敗', () => { const r = D.validateOutput('logits', [1, NaN]); assert.strictEqual(r.ok, false); assert.ok(/NaN/.test(r.reason)); });
  await ok('validateOutput：Infinity 失敗', () => { const r = D.validateOutput('embeddings', [Infinity]); assert.strictEqual(r.ok, false); assert.ok(/無限大/.test(r.reason)); });
  await ok('validateOutput：logits 超過 1e3 失敗（Qwen webgpu 的 1e9 類型）', () => { const r = D.validateOutput('logits', [1274450688]); assert.strictEqual(r.ok, false); assert.ok(/超出/.test(r.reason)); });
  await ok('validateOutput：mask 上限 1e4（5000 通過，2e4 失敗）', () => {
    assert.strictEqual(D.validateOutput('mask', [5000]).ok, true);
    assert.strictEqual(D.validateOutput('mask', [2e4]).ok, false);
  });
  await ok('validateOutput：embeddings 6e7 失敗（SmolVLM webgpu 類型）', () => { assert.strictEqual(D.validateOutput('embeddings', [62371768]).ok, false); });
  await ok('validateOutput：空陣列與未知 kind 失敗', () => {
    assert.strictEqual(D.validateOutput('logits', []).ok, false);
    assert.strictEqual(D.validateOutput('nope', [1]).ok, false);
  });
  await ok('validateOutput：與 wasm 參考很接近（相對誤差 <10%）通過', () => {
    assert.strictEqual(D.validateOutput('mask', [1.0, 2.0, 3.0], [1.0, 2.0, 3.1]).ok, true);
  });
  await ok('validateOutput：與參考差太多（>10%）失敗', () => {
    const r = D.validateOutput('logits', [1, 2, 3], [1, 2, 5]);
    assert.strictEqual(r.ok, false); assert.ok(/相對誤差/.test(r.reason));
  });
  await ok('validateOutput：長度不同失敗', () => { assert.strictEqual(D.validateOutput('logits', [1, 2], [1]).ok, false); });
  const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, _m: m }; };
  await ok('probeOnce：合理輸出 → ok，並寫入快取', async () => {
    const st = mem(); let calls = 0;
    const r = await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e1', storage: st, kind: 'logits', probe: async () => { calls++; return [1, 2]; } });
    assert.strictEqual(r.ok, true); assert.strictEqual(r.cached, false); assert.strictEqual(calls, 1);
  });
  await ok('probeOnce：快取命中不再跑探針', async () => {
    const st = mem(); let calls = 0; const p = async () => { calls++; return [1, 2]; };
    await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e1', storage: st, kind: 'logits', probe: p });
    const r = await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e1', storage: st, kind: 'logits', probe: p });
    assert.strictEqual(calls, 1); assert.strictEqual(r.cached, true); assert.strictEqual(r.ok, true);
  });
  await ok('probeOnce：舊探針版本的裁定不再被讀取（鍵含 probeVersion）', async () => {
    const st = mem();
    st.setItem('faWebnnVerdict:qwen3:webnn:e1', JSON.stringify({ ok: false, reason: '輸出是空的', at: 0 }));
    assert.notStrictEqual(D.verdictKey('qwen3', 'webnn', 'e1'), 'faWebnnVerdict:qwen3:webnn:e1');
    assert.ok(D.verdictKey('qwen3', 'webnn', 'e1').indexOf('p' + D.PROBE_VERSION) >= 0);
    let calls = 0;
    const r = await D.probeOnce({ model: 'qwen3', step: 'webnn', env: 'e1', storage: st, kind: 'logits', probe: async () => { calls++; return [1, 2]; } });
    assert.strictEqual(calls, 1); assert.strictEqual(r.cached, false); assert.strictEqual(r.ok, true);
  });
  await ok('probeOnce：壞輸出 → fail 並快取 fail（之後仍 fail）', async () => {
    const st = mem();
    const r1 = await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e1', storage: st, kind: 'logits', probe: async () => [1274450688] });
    assert.strictEqual(r1.ok, false); assert.ok(/超出/.test(r1.reason));
    const r2 = await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e1', storage: st, kind: 'logits', probe: async () => [1, 2] });
    assert.strictEqual(r2.ok, false); assert.strictEqual(r2.cached, true);
  });
  await ok('probeOnce：探針丟錯 → fail，原因一行', async () => {
    const r = await D.probeOnce({ model: 'm', step: 'webnn', env: 'e', storage: mem(), kind: 'logits', probe: async () => { throw new Error('boom\n line2'); } });
    assert.strictEqual(r.ok, false); assert.ok(/探針執行失敗：boom line2/.test(r.reason));
  });
  await ok('probeOnce：logOnly（WebNN 關閉的 webgpu）→ 不擋，但記錄失敗原因', async () => {
    const st = mem();
    const r = await D.probeOnce({ model: 'qwen3', step: 'webgpu', env: 'e', storage: st, kind: 'logits', logOnly: true, probe: async () => [1274450688] });
    assert.strictEqual(r.ok, true); assert.strictEqual(r.logOnly, true); assert.ok(/超出/.test(r.reason));
  });
  await ok('probeOnce：storage 壞掉（getItem 丟錯）不影響結果', async () => {
    const bad = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const r = await D.probeOnce({ model: 'm', step: 'webgpu', env: 'e', storage: bad, kind: 'logits', probe: async () => [1] });
    assert.strictEqual(r.ok, true);
  });
  await ok('快取鍵：model＋步驟＋環境分開', () => {
    assert.notStrictEqual(D.verdictKey('a', 'webgpu', 'e1'), D.verdictKey('a', 'webnn', 'e1'));
    assert.notStrictEqual(D.verdictKey('a', 'webgpu', 'e1'), D.verdictKey('a', 'webgpu', 'e2'));
  });
  await ok('退回鏈：webnn 輸出驗證失敗 → 落到 webgpu（合理）並記一行原因', async () => {
    const reasons = [];
    const steps = [
      D.validatedStep('webnn', async () => ({ value: 'bad', out: [1e9] }), { kind: 'logits' }),
      D.validatedStep('webgpu', async () => ({ value: 'good', out: [1, 2] }), { kind: 'logits' }),
    ];
    const r = await D.tryWithFallback(steps, { onStep: (x) => reasons.push(x) });
    assert.strictEqual(r.step, 'webgpu'); assert.strictEqual(r.value, 'good');
    assert.strictEqual(reasons.length, 1); assert.ok(/輸出驗證失敗：第 0 個值/.test(reasons[0]));
  });
  await ok('退回鏈：webnn 與 webgpu 都驗證失敗 → 落到 wasm', async () => {
    const steps = [
      D.validatedStep('webnn', async () => ({ value: 'x', out: [NaN] }), { kind: 'logits' }),
      D.validatedStep('webgpu', async () => ({ value: 'y', out: [1e9] }), { kind: 'logits' }),
      { name: 'wasm', run: async () => 'wasm-ok' },
    ];
    const r = await D.tryWithFallback(steps);
    assert.strictEqual(r.step, 'wasm'); assert.strictEqual(r.reasons.length, 2);
  });
  await ok('退回鏈：驗證通過的步驟回傳原值（不被改寫）', async () => {
    const r = await D.tryWithFallback([D.validatedStep('webnn', async () => ({ value: { text: '你好' }, out: [0.5] }), { kind: 'embeddings' })]);
    assert.deepStrictEqual(r.value, { text: '你好' }); assert.strictEqual(r.step, 'webnn');
  });
  await ok("Qwen dtype：webnn-* 與 webnn 落點選 fp16，其他（webgpu／wasm／none）選 q8（暫定）", () => {
    assert.strictEqual(D.qwenDtypeForStep("webnn-npu"), "fp16");
    assert.strictEqual(D.qwenDtypeForStep("webnn-gpu"), "fp16");
    assert.strictEqual(D.qwenDtypeForStep("webnn"), "fp16");
    assert.strictEqual(D.qwenDtypeForStep("webgpu"), "q8");
    assert.strictEqual(D.qwenDtypeForStep("wasm"), "q8");
    assert.strictEqual(D.qwenDtypeForStep(undefined), "q8");
  });
  await ok("Qwen 檔名：fp16 指向 onnx/model_fp16.onnx，標記暫定；q8 不是暫定", () => {
    const f = D.qwenFileForStep('qwen3-0.6b', "webnn-npu");
    assert.strictEqual(f.file, "onnx/model_fp16.onnx"); assert.strictEqual(f.provisional, true);
    const g = D.qwenFileForStep('qwen3-0.6b', "webgpu");
    assert.strictEqual(g.file, "onnx/model_quantized.onnx"); assert.strictEqual(g.provisional, false);
    assert.strictEqual(D.qwenFileForStep('qwen3-1.7b', 'webnn-npu').file, null);
    assert.strictEqual(D.qwenFileForStep('qwen3-1.7b', 'webnn-npu', { dtype: 'int4qdq' }).file, null);
    assert.strictEqual(D.qwenFileForStep('no-such-model', 'webgpu'), null);
  });
  await ok('WebNN 閘門：未驗證模型 → 原本路線（任何選擇都不加 webnn，webnn 載入器不被呼叫）', async () => {
    assert.deepStrictEqual(D.buildChain('cpu', ['webgpu', 'wasm'], { modelId: 'qwen3-0.6b' }), ['webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('gpu', ['webgpu', 'wasm'], { modelId: 'qwen3-0.6b' }), ['webnn', 'webgpu', 'wasm']);
    let spy = 0;
    const chain = D.buildChain('cpu', ['webgpu', 'wasm'], { modelId: 'qwen3-0.6b' });
    const map = { webnn: { name: 'webnn', run: async () => { spy++; return 'W'; } }, webgpu: { name: 'webgpu', run: async () => 'G' }, wasm: { name: 'wasm', run: async () => 'A' } };
    const r = await D.tryWithFallback(chain.map((x) => map[x]));
    assert.strictEqual(spy, 0); assert.strictEqual(r.step, 'webgpu');
  });
  await ok('WebNN 閘門：沒有 modelId → 原本路線', () => {
    assert.deepStrictEqual(D.buildChain('cpu', ['webgpu', 'wasm']), ['webgpu', 'wasm']);
    assert.strictEqual(D.transformersDevice('npu'), null);
  });
  await ok('WebNN 閘門：已驗證模型＋未驗證裝置 → 原本路線；已驗證＋已驗證裝置 → webnn 在最前', () => {
    assert.deepStrictEqual(D.buildChain('npu', ['wasm'], { modelId: 'slimsam-77-uniform' }), ['wasm']);
    assert.deepStrictEqual(D.buildChain('cpu', ['wasm'], { modelId: 'slimsam-77-uniform' }), ['webnn', 'wasm']);
    assert.strictEqual(D.webnnVerified('slimsam-77-uniform', 'npu'), false);
    assert.strictEqual(D.webnnVerified('slimsam-77-uniform', 'gpu'), true);
  });
  await ok('VLM 探針種類：keypoints／mask 的上限擋掉 1e9（~1e9 垃圾）、NaN、空輸出', () => {
    assert.strictEqual(D.validateOutput('keypoints', [12, 40, 0.9, 88, 70, 0.4], null, { bound: 1e4 }).ok, true);
    assert.strictEqual(D.validateOutput('keypoints', [1e9, 2], null, { bound: 1e4 }).ok, false);
    assert.strictEqual(D.validateOutput('mask', [0.1, NaN], null, { bound: 1e4 }).ok, false);
    assert.strictEqual(D.validateOutput('embedding', [], null, { bound: 1e4 }).ok, false);
  });
  await ok('VLM 文字探針：字元碼上限 70000 通過一般文字，空文字不通過', () => {
    const codes = Array.from('一張灰色的圖', (c) => c.charCodeAt(0));
    assert.strictEqual(D.validateOutput('embedding', codes, null, { bound: 70000 }).ok, true);
    assert.strictEqual(D.validateOutput('embedding', [], null, { bound: 70000 }).ok, false);
  });
  await ok('probeOnce：探針失敗的結果寫入快取，第二次讀快取（不重跑）；logOnly 不擋落點', async () => {
    const mem = {}; const st = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } };
    let runs = 0; const probe = async () => { runs++; return [1e9, 1e9]; };
    const a = await D.probeOnce({ model: 'm', step: 'webnn-npu', env: 'npu', storage: st, kind: 'keypoints', bound: 1e4, probe });
    assert.strictEqual(a.ok, false); assert.strictEqual(a.cached, false);
    const b = await D.probeOnce({ model: 'm', step: 'webnn-npu', env: 'npu', storage: st, kind: 'keypoints', bound: 1e4, probe });
    assert.strictEqual(b.ok, false); assert.strictEqual(b.cached, true); assert.strictEqual(runs, 1);
    const c = await D.probeOnce({ model: 'm', step: 'webgpu', env: 'npu', storage: st, kind: 'keypoints', bound: 1e4, probe, logOnly: true });
    assert.strictEqual(c.ok, true);
  });
  // ── 總開關關閉（WEBNN_ENABLED＝false 的正式設定）：任何 WebNN 設定都不接，回到原本路線 ──
  D.setEnabledForTest(false);
  await ok('switch off：WEBNN_ENABLED 預設 false，且所有 WebNN 選擇都退回 off／原本路線', () => {
    assert.strictEqual(D.WEBNN_ENABLED, false);
    assert.strictEqual(D.isEnabled(), false);
    assert.strictEqual(D.normalizeChoice('gpu'), 'off');
    assert.strictEqual(D.choiceFromSettings({ webnnInfer: 'npu' }), 'off');
    assert.strictEqual(D.webnnVerified('qwen3-0.6b', 'gpu'), false);
    assert.strictEqual(D.webnnVerified('slimsam-77-uniform', 'cpu'), false);
    assert.strictEqual(D.transformersDevice('gpu', 'slimsam-77-uniform'), null);
    assert.deepStrictEqual(D.ortExecutionProviders('cpu', 'wasm', 'slimsam-77-uniform'), ['wasm']);
    assert.deepStrictEqual(D.buildChain('gpu', ['webgpu', 'wasm'], { modelId: 'qwen3-0.6b' }), ['webgpu', 'wasm']);
    assert.deepStrictEqual(D.buildChain('npu', ['wasm'], { insertWebgpu: true, modelId: 'qwen3-0.6b' }), ['wasm']);
    assert.deepStrictEqual(D.qwenStepOrder('gpu', 'qwen3-0.6b'), ['native', 'cudaweb', 'transformers']);
    assert.strictEqual(D.ortBundleForChoice('gpu'), D.ORT_BUNDLE_WASM);
    assert.strictEqual(D.WEBNN_VERIFIED['qwen3-0.6b'].indexOf('gpu') >= 0, true, '資料保留');
  });
  D.setEnabledForTest(true);
  console.log('webnn_device: ' + n + ' 項通過');
})();
