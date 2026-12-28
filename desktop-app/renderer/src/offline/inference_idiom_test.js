// node renderer/src/offline/inference_idiom_test.js
// inference_idiom.js 的 pattern 骨架測試：flag 預設全關、idiom coverage、有界 cache、
// guard/verify fallback、dispatch batching、thread cap profile 選擇。
const assert = require('assert');
const I = require('./inference_idiom.js');
let ok = 0;
const t = (n, f) => { try { f(); ok++; } catch (e) { console.log('FAIL', n, e.message); process.exitCode = 1; } };

t('flags 預設全關，normalize 只認已知鍵', () => {
  assert.deepStrictEqual(I.normalizeFlags(null), I.DEFAULT_FLAGS);
  const f = I.normalizeFlags({ observe: 1, bogus: true });
  assert.strictEqual(f.observe, true);
  assert.strictEqual(f.specialize, false);
  assert.strictEqual('bogus' in f, false);
});

t('shapeBucket 是 2 的冪，decode/prefill 分 phase', () => {
  assert.strictEqual(I.shapeBucket(1), 1);
  assert.strictEqual(I.shapeBucket(513), 1024);
  assert.strictEqual(I.shapeBucket(4096), 4096);
  assert.strictEqual(I.phaseOf(1), 'decode');
  assert.strictEqual(I.phaseOf(128), 'prefill');
  const k = I.hotShapeKey({ model: 'qwen3-0.6b', seqLen: 600, quant: 'q4_k_m', device: 'cpu', threadCap: 8 });
  assert.strictEqual(k, 'qwen3-0.6b|decode|seq1024|q4_k_m|cpu|t8');
});

t('idiom match：transformer layer 形狀 coverage 高，別名正規化', () => {
  const reg = I.createIdiomRegistry();
  const ops = ['rms_norm', 'matmul', 'rotary', 'flash_attn', 'kv_append', 'add_residual', 'rmsnorm', 'matmul', 'silu', 'matmul'];
  const m = reg.match(ops);
  assert.ok(m.hits.some((h) => h.idiom === 'norm-qkv-rope'));
  assert.ok(m.hits.some((h) => h.idiom === 'attention-kv'));
  assert.ok(m.hits.some((h) => h.idiom === 'silu-mlp'));
  assert.ok(m.coverage >= 0.8, 'coverage=' + m.coverage);
});

t('bounded cache：byte budget 淘汰 LRU，progress 有分母', () => {
  const c = I.createBoundedCache({ maxBytes: 100, maxEntries: 10, boundBytes: 200 });
  c.set('a', 1, 60); c.set('b', 2, 60); // 超過 100，a 被淘汰
  assert.strictEqual(c.get('a'), undefined);
  assert.strictEqual(c.get('b'), 2);
  const s = c.stats();
  assert.strictEqual(s.evictions, 1);
  assert.ok(s.progress > 0 && s.progress <= 1);
  assert.strictEqual(c.set('huge', 3, 101), false); // 單筆超過 budget 直接拒絕
});

t('compareLogits：tolerance 與 argmax 都要過', () => {
  assert.strictEqual(I.compareLogits([1, 2, 3], [1.0001, 2, 3], 1e-3).ok, true);
  assert.strictEqual(I.compareLogits([1, 2, 3], [1, 2, 3.1], 1e-3).reason, 'tolerance');
  assert.strictEqual(I.compareLogits([3, 2.999], [2.999, 3], 0.01).reason, 'argmax');
  assert.strictEqual(I.compareLogits([1], [1, 2]).ok, false);
});

t('tier：達門檻才 hot，demote 後冷卻', () => {
  const tier = I.createTierPolicy({ promoteAfter: 3, cooldown: 10 });
  assert.strictEqual(tier.observe('k').hot, false);
  tier.observe('k');
  assert.strictEqual(tier.observe('k').hot, true);
  tier.demote('k');
  assert.strictEqual(tier.observe('k').hot, false);
});

t('planDispatch：barrier 前合併 submit', () => {
  const p = I.planDispatch(['gemm', 'rmsnorm', 'gemm', 'attention', 'kv', 'sampler', 'gemm']);
  assert.strictEqual(p.opCount, 7);
  assert.strictEqual(p.submitCount, 2); // sampler 是 barrier
  assert.strictEqual(p.naiveSubmitCount, 7);
});

t('shouldMaterialize：預設 lazy，readback/debug 才 materialize', () => {
  assert.strictEqual(I.shouldMaterialize({}).materialize, false);
  assert.strictEqual(I.shouldMaterialize({ readback: true }).materialize, true);
  assert.strictEqual(I.shouldMaterialize({ crossDevice: true }).reason, 'cross-device');
});

t('pickProfile：尊重 threadCap（共用機器不搶滿）', () => {
  const cands = [
    { name: 't24', threads: 24, secPerToken: 0.048 },
    { name: 't16', threads: 16, secPerToken: 0.009 },
    { name: 't8', threads: 8, secPerToken: 0.0092 },
    { name: 't4', threads: 4, secPerToken: 0.012 },
  ];
  const r = I.pickProfile(cands, { threadCap: 8 });
  assert.strictEqual(r.pick.name, 't8');
  assert.strictEqual(r.rejectedByCap, 2);
  assert.strictEqual(I.pickProfile(cands, { threadCap: 0 }), null);
});

t('runtime flag 全關：永遠 generic，行為不變', () => {
  const rt = I.createRuntime({});
  const r = rt.run({ shape: { model: 'm' }, generic: () => 'g', compile: () => ({ run: () => 's', bytes: 1 }) });
  assert.strictEqual(r.path, 'generic');
  assert.strictEqual(r.result, 'g');
  assert.strictEqual(rt.observe({ model: 'm' }).disabled, true);
  assert.strictEqual(rt.pickProfile([{ threads: 1, secPerToken: 1 }]), null);
});

t('runtime specialize：compile 一次、cache 命中、verify 失敗 fallback 並淘汰', () => {
  const rt = I.createRuntime({ flags: { observe: true, idiom: true, specialize: true } });
  let compiles = 0;
  const job = {
    shape: { model: 'qwen3-0.6b', seqLen: 512, quant: 'q4_k_m', device: 'cpu', threadCap: 8 },
    guard: () => true,
    compile: () => { compiles++; return { run: () => [1, 2, 3], bytes: 1024 }; },
    generic: () => [1, 2, 3],
    verify: (res) => I.compareLogits(res, [1, 2, 3], 1e-3),
  };
  assert.strictEqual(rt.run(job).path, 'specialized');
  assert.strictEqual(rt.run(job).path, 'specialized');
  assert.strictEqual(compiles, 1);
  const bad = Object.assign({}, job, { verify: () => ({ ok: false, reason: 'tolerance' }) });
  const r = rt.run(bad);
  assert.strictEqual(r.path, 'generic');
  assert.strictEqual(r.fallback, 'verify:tolerance');
  assert.strictEqual(rt.counters().verifyFallbacks, 1);
});

t('runtime guard 失敗：不 compile、直接 generic', () => {
  const rt = I.createRuntime({ flags: { specialize: true } });
  let compiles = 0;
  const r = rt.run({
    shape: { model: 'm' }, guard: () => false,
    compile: () => { compiles++; return { run: () => 1, bytes: 1 }; },
    generic: () => 'g',
  });
  assert.strictEqual(r.fallback, 'guard');
  assert.strictEqual(compiles, 0);
});

console.log('inference_idiom_test: ' + ok + ' ok');
