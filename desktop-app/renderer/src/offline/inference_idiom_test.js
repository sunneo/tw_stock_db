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

t('selectProfileForShape：per-phase/depth 選 quant/fa，guard 退 null', () => {
  // fixture 對應 profile_gen.py 在 insydesp1 量測產生的 profile 形狀
  const prof = {
    version: 1, threadCap: 4, prio: -1,
    decode: { quant: 'IQ4_XS', threads: 4, cpuMask: '0x55', cpuStrict: 1, poll: 100, faBelowDepth: 1, fa0FromDepth: 512 },
    prefill: { quant: 'Q4_K_M', threads: 4, ubatch: 256, fa: 1 },
  };
  const d0 = I.selectProfileForShape(prof, { batchTokens: 1, seqLen: 0 });
  assert.strictEqual(d0.quant, 'IQ4_XS');
  assert.strictEqual(d0.fa, 1);
  assert.strictEqual(d0.cpuMask, '0x55');
  const d2048 = I.selectProfileForShape(prof, { batchTokens: 1, seqLen: 2048 });
  assert.strictEqual(d2048.fa, 0); // 長 depth CPU flash-attn 反而慢，量測判定
  const pp = I.selectProfileForShape(prof, { batchTokens: 512, seqLen: 512 });
  assert.strictEqual(pp.phase, 'prefill');
  assert.strictEqual(pp.quant, 'Q4_K_M');
  assert.strictEqual(pp.ubatch, 256);
  // guard：threads 超 cap / profile 缺欄位 -> null，caller 退 generic
  assert.strictEqual(I.selectProfileForShape(
    { threadCap: 4, decode: { quant: 'X', threads: 8 } }, { seqLen: 0 }), null);
  assert.strictEqual(I.selectProfileForShape(null, { seqLen: 0 }), null);
  // runtime flag 關閉時不選（行為不變）
  const off = I.createRuntime({});
  assert.strictEqual(off.selectProfileForShape(prof, { seqLen: 0 }), null);
  const on = I.createRuntime({ flags: { profileSelect: true } });
  assert.strictEqual(on.selectProfileForShape(prof, { seqLen: 0 }).quant, 'IQ4_XS');
});

t('selectProfileForShape kernel guard：merged 預設、缺檔/hash 不符 fallback base 並計數', () => {
  // fixture 對應 profile v2（merged kernel 里程碑 1 產出形狀，hash 為實檔值）
  const prof2 = {
    version: 2, threadCap: 4, prio: -1,
    kernel: {
      default: { kernel: 'merged_v2-IQ4_XS', modelFile: 'lora/merged_v2-IQ4_XS.gguf', sha256: 'ff78afe7494a6b5aa4487f397d84fda08b00c315662bc8642a72078ff265bc19' },
      fallback: { kernel: 'base-IQ4_XS', modelFile: 'models/Qwen_Qwen3-0.6B-IQ4_XS.gguf', sha256: '87c112e51ae42471c51081e9ea35c7ec57d6b93d72d857affbc84790eda31341' },
    },
    decode: {
      quant: 'IQ4_XS', kernel: 'merged_v2-IQ4_XS', modelFile: 'lora/merged_v2-IQ4_XS.gguf',
      modelSha256: 'ff78afe7494a6b5aa4487f397d84fda08b00c315662bc8642a72078ff265bc19',
      fallbackKernel: 'base-IQ4_XS', fallbackModelFile: 'models/Qwen_Qwen3-0.6B-IQ4_XS.gguf',
      fallbackModelSha256: '87c112e51ae42471c51081e9ea35c7ec57d6b93d72d857affbc84790eda31341',
      threads: 4, cpuMask: '0x55', cpuStrict: 1, poll: 100, faBelowDepth: 1, fa0FromDepth: 512,
    },
    prefill: {
      quant: 'Q4_K_M', kernel: 'merged_v2-Q4_K_M', modelFile: 'lora/merged_v2-Q4_K_M.gguf',
      modelSha256: 'b1540948c6b79d81f338a7b55692483330475f634e28707bc4d95d7854cc0d71',
      fallbackKernel: 'base-Q4_K_M', fallbackModelFile: 'models/Qwen_Qwen3-0.6B-Q4_K_M.gguf',
      fallbackModelSha256: '9acfc1e001311f34b4252001b626f2e466d592a42065f66571bff3790d4e1b14',
      threads: 4, ubatch: 256, fa: 1,
    },
  };
  const hashes = {
    'merged_v2-IQ4_XS': prof2.decode.modelSha256, 'base-IQ4_XS': prof2.decode.fallbackModelSha256,
    'merged_v2-Q4_K_M': prof2.prefill.modelSha256, 'base-Q4_K_M': prof2.prefill.fallbackModelSha256,
  };
  const okCheck = (c) => ({ exists: true, sha256: hashes[c.kernel] });
  // 驗證通過：decode/prefill 都選 merged，欄位齊全
  const d = I.selectProfileForShape(prof2, { batchTokens: 1, seqLen: 0 }, { kernelCheck: okCheck });
  assert.strictEqual(d.kernel, 'merged_v2-IQ4_XS');
  assert.strictEqual(d.modelFile, 'lora/merged_v2-IQ4_XS.gguf');
  assert.strictEqual(d.modelSha256, prof2.decode.modelSha256);
  assert.strictEqual(d.kernelVerified, true);
  assert.strictEqual(d.kernelFallback, false);
  assert.strictEqual(d.fallbackKernel, 'base-IQ4_XS');
  const pp = I.selectProfileForShape(prof2, { batchTokens: 512, seqLen: 512 }, { kernelCheck: okCheck });
  assert.strictEqual(pp.kernel, 'merged_v2-Q4_K_M');
  // 沒給 checker：仍回 merged 但明示未驗證（載入前必須重驗，不假裝驗過）
  const unver = I.selectProfileForShape(prof2, { seqLen: 0 });
  assert.strictEqual(unver.kernel, 'merged_v2-IQ4_XS');
  assert.strictEqual(unver.kernelVerified, false);
  // merged 缺檔 -> fallback base IQ4_XS，quant 不變
  const missing = I.selectProfileForShape(prof2, { seqLen: 0 },
    { kernelCheck: (c) => c.kernel.startsWith('merged') ? { exists: false } : okCheck(c) });
  assert.strictEqual(missing.kernel, 'base-IQ4_XS');
  assert.strictEqual(missing.modelFile, 'models/Qwen_Qwen3-0.6B-IQ4_XS.gguf');
  assert.strictEqual(missing.quant, 'IQ4_XS');
  assert.strictEqual(missing.kernelFallback, true);
  assert.strictEqual(missing.kernelFallbackReason, 'missing');
  // merged hash 不符 -> fallback，reason 區分
  const badHash = I.selectProfileForShape(prof2, { seqLen: 0 },
    { kernelCheck: (c) => ({ exists: true, sha256: c.kernel.startsWith('merged') ? 'deadbeef' : hashes[c.kernel] }) });
  assert.strictEqual(badHash.kernel, 'base-IQ4_XS');
  assert.strictEqual(badHash.kernelFallbackReason, 'hash-mismatch');
  // checker throw 視同缺檔，不炸 caller
  const threw = I.selectProfileForShape(prof2, { seqLen: 0 },
    { kernelCheck: (c) => { if (c.kernel.startsWith('merged')) throw new Error('io'); return okCheck(c); } });
  assert.strictEqual(threw.kernel, 'base-IQ4_XS');
  // merged 與 base 都不可用 -> kernel null + unavailable，caller 不得載入
  const none = I.selectProfileForShape(prof2, { seqLen: 0 }, { kernelCheck: () => false });
  assert.strictEqual(none.kernel, null);
  assert.strictEqual(none.kernelUnavailable, true);
  // 舊 profile v1（無 kernel 欄位）：kernel null，其餘行為不變
  const v1 = I.selectProfileForShape(
    { version: 1, threadCap: 4, decode: { quant: 'IQ4_XS', threads: 4, faBelowDepth: 1, fa0FromDepth: 512 } },
    { seqLen: 0 }, { kernelCheck: okCheck });
  assert.strictEqual(v1.kernel, null);
  assert.strictEqual(v1.kernelFallback, false);
  assert.strictEqual(v1.quant, 'IQ4_XS');
  // runtime 計數：fallback/missing/hash/unavailable 分開記，flag 關不計
  const rt = I.createRuntime({ flags: { profileSelect: true } });
  rt.selectProfileForShape(prof2, { seqLen: 0 }, { kernelCheck: okCheck });
  rt.selectProfileForShape(prof2, { seqLen: 0 },
    { kernelCheck: (c) => c.kernel.startsWith('merged') ? false : okCheck(c) });
  rt.selectProfileForShape(prof2, { seqLen: 0 },
    { kernelCheck: (c) => ({ exists: true, sha256: c.kernel.startsWith('merged') ? 'deadbeef' : hashes[c.kernel] }) });
  rt.selectProfileForShape(prof2, { seqLen: 0 }, { kernelCheck: () => false });
  const c = rt.counters();
  assert.strictEqual(c.kernelSelections, 4);
  assert.strictEqual(c.kernelFallbacks, 3);
  assert.strictEqual(c.kernelMissing, 2);
  assert.strictEqual(c.kernelHashMismatch, 1);
  assert.strictEqual(c.kernelUnavailable, 1);
  const off = I.createRuntime({});
  assert.strictEqual(off.selectProfileForShape(prof2, { seqLen: 0 }, { kernelCheck: okCheck }), null);
  assert.strictEqual(off.counters().kernelSelections, 0);
});

t('observer 記帳：decoderOps(28) coverage、idiom hits、sec/token 聚合', () => {
  const ops = I.decoderOps(28); // Qwen3-0.6B GGUF block_count=28
  assert.strictEqual(ops.length, 28 * 12 + 3);
  const ob = I.createObserver({ flags: { observe: true, idiom: true } });
  const shape = { model: 'qwen3-0.6b', batchTokens: 1, seqLen: 2048, quant: 'IQ4_XS', device: 'cpu', threadCap: 4 };
  const r = ob.record(shape, ops, { tokens: 128, sec: 128 * 0.0098 });
  // attn-out-residual 補上後全蓋（補之前 311/339=0.917，唯一未蓋是每層 o-proj gemm）
  assert.strictEqual(r.coverage, 1);
  ob.record(shape, ops, { tokens: 128, sec: 128 * 0.0098 });
  const snap = ob.snapshot();
  assert.strictEqual(snap.records, 2);
  assert.strictEqual(snap.shapeCount, 1);
  assert.strictEqual(snap.shapes[0].count, 2);
  assert.ok(Math.abs(snap.shapes[0].secPerToken - 0.0098) < 1e-12);
  assert.strictEqual(snap.idiomTotals['norm-qkv-rope'], 56);
  assert.strictEqual(snap.idiomTotals['attention-kv'], 56);
  assert.strictEqual(snap.idiomTotals['silu-mlp'], 56);
  assert.strictEqual(snap.idiomTotals['residual-norm'], 112); // 每層 2 次（attn 後、MLP 後）
  assert.strictEqual(snap.idiomTotals['sampler-tail'], 2);
  assert.strictEqual(snap.idiomTotals['attn-out-residual'], 56);
});

t('observer 有界：maxShapes 滿了只計 overflow；flag 關閉完全 no-op', () => {
  const ob = I.createObserver({ flags: { observe: true, idiom: true }, maxShapes: 2 });
  for (let i = 0; i < 5; i++) ob.record({ model: 'm' + i, seqLen: 1 }, I.decoderOps(1));
  const snap = ob.snapshot();
  assert.strictEqual(snap.shapeCount, 2);
  assert.strictEqual(snap.overflow, 3);
  const off = I.createObserver({});
  assert.strictEqual(off.record({ model: 'm' }, I.decoderOps(28)).disabled, true);
  assert.strictEqual(off.snapshot().records, 0);
  // idiom 關閉：記 shape 與時間，不做 match
  const noIdiom = I.createObserver({ flags: { observe: true } });
  noIdiom.record({ model: 'm' }, I.decoderOps(28), { tokens: 10, sec: 0.1 });
  assert.strictEqual(noIdiom.snapshot().totalOps, 0);
  assert.strictEqual(noIdiom.snapshot().shapes[0].secPerToken, 0.01);
});

t('runtime observe 只記帳：generic 結果與 flag 全關時相同（differential）', () => {
  const job = { shape: { model: 'qwen3-0.6b', seqLen: 512, quant: 'IQ4_XS', threadCap: 4 }, generic: () => [1, 2, 3] };
  const off = I.createRuntime({});
  const on = I.createRuntime({ flags: { observe: true, idiom: true } });
  on.observe(job.shape, I.decoderOps(28), { tokens: 128, sec: 1.25 });
  assert.deepStrictEqual(on.run(job).result, off.run(job).result);
  assert.strictEqual(on.run(job).path, 'generic');
  const snap = on.observerSnapshot();
  assert.strictEqual(snap.records, 1);
  assert.ok(snap.coverage > 0.8, 'coverage=' + snap.coverage);
  assert.strictEqual(off.observerSnapshot().records, 0);
});

t('speculative guard：repetitionScore 分辨重複型與散文', () => {
  const rep = Array.from({ length: 12 }, (_, i) => '[build] module_' + String(i + 1).padStart(3, '0') + ' compiled ok in 12 ms').join('\n');
  const prose = 'The history of steam engines spans several centuries of invention and industry and transport across many countries and cultures with different outcomes';
  const r = I.repetitionScore(rep), q = I.repetitionScore(prose);
  assert.ok(r.score > 0.35, 'rep score=' + r.score);
  assert.ok(q.score < 0.35, 'prose score=' + q.score);
  assert.strictEqual(I.repetitionScore('').score, 0);
});

t('speculative guard：probe→promote 常開，接受率崩→demote 冷卻後可再 probe', () => {
  const g = I.createSpeculativeGuard({ cooldown: 3 });
  assert.strictEqual(g.decide('log', { repetition: 0.1 }).enable, false);
  assert.strictEqual(g.decide('log', { repetition: 0.8 }).mode, 'probe');
  g.record('log', { accepted: 80, drafted: 100, secPerToken: 0.007, baselineSecPerToken: 0.010 });
  assert.strictEqual(g.record('log', { accepted: 75, drafted: 100, secPerToken: 0.007, baselineSecPerToken: 0.010 }).mode, 'on');
  assert.strictEqual(g.decide('log', { repetition: 0 }).enable, true); // promoted 後不看 repetition
  g.record('log', { accepted: 2, drafted: 100, secPerToken: 0.012, baselineSecPerToken: 0.010 });
  const dem = g.record('log', { accepted: 1, drafted: 100, secPerToken: 0.012, baselineSecPerToken: 0.010 });
  assert.strictEqual(dem.mode, 'cooldown');
  assert.strictEqual(g.decide('log', { repetition: 0.9 }).enable, false); // 冷卻中
  g.decide('x', { repetition: 0 }); g.decide('x', { repetition: 0 }); g.decide('x', { repetition: 0 });
  assert.strictEqual(g.decide('log', { repetition: 0.9 }).enable, true); // 冷卻結束可再 probe
  const c = g.counters();
  assert.ok(c.promotions >= 1 && c.demotions >= 1 && c.probes >= 1, JSON.stringify(c));
});

t('speculative guard：開了反而慢（秒/token 輸 baseline）也會 demote', () => {
  const g = I.createSpeculativeGuard({});
  g.decide('code', { repetition: 0.9 });
  g.record('code', { accepted: 90, drafted: 100, secPerToken: 0.013, baselineSecPerToken: 0.010 });
  assert.strictEqual(g.record('code', { accepted: 90, drafted: 100, secPerToken: 0.013, baselineSecPerToken: 0.010 }).mode, 'cooldown');
});

t('runtime speculativeGuard flag 關閉完全 no-op；開啟才決策與記帳', () => {
  const off = I.createRuntime({});
  assert.strictEqual(off.speculativeDecision('log', { repetition: 0.99 }).enable, false);
  assert.strictEqual(off.recordSpeculative('log', { accepted: 9, drafted: 10 }).disabled, true);
  assert.strictEqual(off.counters().specDecisions, 0);
  const on = I.createRuntime({ flags: { speculativeGuard: true } });
  const shape = { model: 'qwen3-0.6b-merged-v3-iq4', seqLen: 512, quant: 'IQ4_XS', threadCap: 4 };
  assert.strictEqual(on.speculativeDecision(shape, { repetition: 0.8 }).enable, true);
  on.recordSpeculative(shape, { accepted: 80, drafted: 100, secPerToken: 0.007, baselineSecPerToken: 0.010 });
  on.recordSpeculative(shape, { accepted: 80, drafted: 100, secPerToken: 0.007, baselineSecPerToken: 0.010 });
  assert.strictEqual(on.counters().specPromotions, 1);
  assert.strictEqual(on.speculativeDecision(shape, { repetition: 0 }).mode, 'on');
  assert.ok(Object.keys(on.speculativeSnapshot().states).length === 1);
});

console.log('inference_idiom_test: ' + ok + ' ok');

