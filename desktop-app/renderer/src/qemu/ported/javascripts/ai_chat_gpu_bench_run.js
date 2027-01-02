// AiChatGpuBench runner (browser only) -- times the candidate backends on THIS machine and stores the result (no expiry: kept in this browser until Re-run or Restore default; keyed by browser family + adapter + settings).
//   AiChatGpuBenchRun.run({ shapes, reps, warm, onProgress })  -> record { key, at, env, results[] }   runs the matmul benchmark (about a minute on a real GPU)
//   AiChatGpuBenchRun.cached()                                 -> record | null                        the stored record if it is still fresh and its key matches this page
//   AiChatGpuBenchRun.choose(record, op, shape, current)       -> { backend, switched, reason }        the hysteresis choice for one op and shape (AiChatGpuBench.decide)
//   AiChatGpuBenchRun.ortMatmul(backend, M, K, N)              -> Promise<fn(A, B) -> Promise<Float32Array>>   the routed ORT matmul (session cached per backend and shape)
//   AiChatGpuBenchRun.ortSession(backend, key, build)          -> Promise<fn(feeds) -> Promise<Float32Array[]>>   any ORT graph (build(GR) -> { g }), cached by backend + key
// What is timed: the WHOLE call (upload + compute + readback). cudaweb's public call() does not expose the three parts separately, so they are NOT split; this is said in every result.
// Candidates: 'cudaweb' (AiChatGpu.call('matmul'), layer reported by backendInfo), 'ort-webgpu' and 'ort-wasm' (onnxruntime-web 1.22.0, one MatMul graph built by FaOnnxGrad, session built once and not timed).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.AiChatGpuBenchRun = factory(root); }
}(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var B = root.AiChatGpuBench, ORT_VERSION = '1.22.0', ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/';
  // Results live in persistentStorage as pinned json records (record version 2). The old IndexedDB slot (AiChatGpuBench) is migrated once.
  var KEY = 'matmul-v1', OLD_DB = 'AiChatGpuBench', OLD_STORE = 'kv';
  var DEFAULT_SHAPES = [[32, 1024, 1024], [32, 1024, 3072], [512, 1024, 1024], [512, 1024, 3072]];   // 0.6B典型形狀：M = 序列長度，K/N = 隱藏維與 MLP 維

  function P() { return root.AiChatPersistentStorage || null; }
  function recId(k) { return 'gpu-bench-' + k; }
  // persistentStorage can be missing or cleared: then the benchmark simply runs again, never an error
  var migrated = null;
  function migrate() { if (!migrated) { var p = P(); migrated = p ? p.migrateKv(recId(KEY), OLD_DB, OLD_STORE, KEY).catch(function () { return false; }) : Promise.resolve(false); } return migrated; }
  function safeGet(k) { var p = P(); if (!p) { return Promise.resolve(null); } return migrate().then(function () { return p.getJson(recId(k)); }).catch(function () { return null; }); }
  // best effort: ask the browser not to evict this origin's storage under pressure (the result is meant to stay until Re-run / Restore default)
  function keepStored() { try { if (root.navigator && root.navigator.storage && root.navigator.storage.persist) { root.navigator.storage.persist(); } } catch (e) { /* optional */ } }
  function safeSet(k, v) { var p = P(); if (!p) { return Promise.resolve(false); } keepStored(); return p.putJson(recId(k), v, { pinned: true }).then(function () { return true; }, function () { return false; }); }

  function rng(seed) { var s = seed >>> 0 || 1; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; }; }
  function now() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
  function sleep0() { return new Promise(function (r) { setTimeout(r, 0); }); }

  // reference for a few sampled outputs only (a full f64 reference of 512x1024x3072 would dominate the run)
  function refAt(A, Bm, M, K, N, idx) { var i = Math.floor(idx / N), j = idx % N, s = 0; for (var k = 0; k < K; k++) { s += A[i * K + k] * Bm[k * N + j]; } return s; }
  function checkOut(out, A, Bm, M, K, N) { var worst = 0; for (var idx = 0; idx < M * N; idx += Math.max(1, Math.floor(M * N / 37))) { var r = refAt(A, Bm, M, K, N, idx), e = Math.abs(out[idx] - r) / Math.max(1e-6, Math.abs(r)); if (e > worst) { worst = e; } } return worst; }

  function browserName() {
    var ua = String((root.navigator && root.navigator.userAgent) || ''), m = /(Chrome|Edg)\/([\d.]+)/.exec(ua);
    return m ? m[1] : ua.slice(0, 40);   // the family only: a browser update must not throw a stored benchmark away
  }
  // the same key for a stored record and for a later check: browser family + adapter + the settings that change the device
  function keyFor(bi, hasAd) {
    var G = root.AiChatGpu, c = G && G.config ? G.config() : {};
    return B.envKey({ browser: browserName(), adapter: (bi && bi.adapterInfo) || (hasAd ? { vendor: 'adapter' } : {}), profile: bi ? bi.profile : null, budgetMB: c.budgetMB, adapters: (c.adapters || []).join(',') });
  }
  function hasAdapter() { return root.navigator && root.navigator.gpu ? root.navigator.gpu.requestAdapter().then(function (a) { return !!a; }, function () { return false; }) : Promise.resolve(false); }
  function ensureOnnxGrad() {
    if (root.FaOnnxGrad) { return Promise.resolve(root.FaOnnxGrad); }
    return new Promise(function (res, rej) { var s = root.document.createElement('script'); s.src = (root.AiChatGpuBenchBase || '/plugin_assets/redmine_ai_chat/') + 'studio/onnx_grad_core.js'; s.onload = function () { res(root.FaOnnxGrad); }; s.onerror = function () { rej(new Error('onnx_grad_core.js did not load')); }; root.document.head.appendChild(s); });
  }
  function loadOrt(ep) { return import(ORT_BASE + (ep === 'webgpu' ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs')).then(function (ort) { ort.env.wasm.wasmPaths = ORT_BASE; ort.env.wasm.numThreads = 1; return ort; }); }

  // one candidate, one shape: returns { samples[], valid, relErr, layer }
  function timeCudaweb(G, A, Bm, M, K, N, reps, warm) {
    var samples = [], gpu = [], gpuSource = 'none', out = null, layer = null;
    function once() { return G.call('matmul', { a: A, b: Bm, m: M, k: K, n: N }); }
    // split timing: the GPU-only time of the same call when the device has timestamp-query (the decision still uses the whole call)
    function sampleSplit() { var sp = G.lastMatmulSplit ? G.lastMatmulSplit() : null; if (sp && typeof sp.gpuMs === 'number') { gpu.push(sp.gpuMs); gpuSource = sp.source; } }
    return once().then(function (r0) { out = r0.result || r0; return G.backendInfo(); }).then(function (bi) { layer = bi && bi.ops && bi.ops.matmul ? bi.ops.matmul.layer : null; })
      .then(function () { var chain = Promise.resolve(); for (var w = 0; w < warm; w++) { chain = chain.then(once).then(sleep0); } for (var i = 0; i < reps; i++) { chain = chain.then(function () { var t0 = now(); return once().then(function () { samples.push(now() - t0); sampleSplit(); }); }).then(sleep0); } return chain; })
      .then(function () { return { samples: samples, gpu: gpu, gpuSource: gpuSource, relErr: checkOut(out, A, Bm, M, K, N), layer: layer }; });
  }
  function timeOrt(ort, graphBytes, ep, A, Bm, M, K, N, reps, warm) {
    return ort.InferenceSession.create(graphBytes, { executionProviders: [ep] }).then(function (sess) {
      var samples = [], out = null;
      function once() { return sess.run({ a: new ort.Tensor('float32', A, [M, K]), b: new ort.Tensor('float32', Bm, [K, N]) }).then(function (o) { var t = o[Object.keys(o)[0]]; return t.getData(); }); }
      var chain = Promise.resolve(); for (var w = 0; w < warm; w++) { chain = chain.then(once).then(function (d) { out = d; }); }
      for (var i = 0; i < reps; i++) { chain = chain.then(function () { var t0 = now(); return once().then(function (d) { out = d; samples.push(now() - t0); }); }).then(sleep0); }
      return chain.then(function () { return { samples: samples, relErr: checkOut(out, A, Bm, M, K, N), layer: ep }; });
    });
  }
  function resultOf(id, shape, t, reps) {
    var st = B.stats(t.samples), valid = t.relErr < 1e-4 && st.n >= reps;   // f32 accumulation over K<=3072: 1e-4 relative is generous
    // gpu: GPU-only stats from timestamp-query when the device had it; null otherwise (the whole call is then the only number)
    var gpuStats = t.gpu && t.gpu.length ? B.stats(t.gpu) : null;
    return { op: 'matmul', shape: shape, id: id, stats: st, valid: valid, relErr: t.relErr, layer: t.layer, gpu: gpuStats, gpuSource: t.gpuSource || 'none',
      note: gpuStats ? 'whole call (upload + compute + readback) and GPU-only time (timestamp-query, dispatch only)' : 'whole call: upload + compute + readback (not split: no timestamp-query on this device)' };
  }

  // cancellation: checked between samples, so a cancelled run stops within one call and stores nothing
  function checkAbort(signal) { return function (v) { if (signal && signal.aborted) { var e = new Error('cancelled'); e.cancelled = true; throw e; } return v; }; }

  function run(opts) {
    var o = opts || {}, shapes = o.shapes || DEFAULT_SHAPES, reps = o.reps || 20, warm = o.warm === undefined ? 3 : o.warm, prog = o.onProgress || function () {};
    var G = root.AiChatGpu, results = [], rec = { key: KEY, at: Date.now(), env: null, results: results, note: 'Each number is the WHOLE call (upload + compute + readback); cudaweb is not split. Median of ' + reps + ' runs after ' + warm + ' warm-up runs.' };
    var hasAd = false;
    return hasAdapter().then(function (ad) { hasAd = ad; return G ? G.backendInfo() : null; })
      .then(function (bi) {
        rec.env = { browser: browserName(), adapter: bi && bi.adapterInfo ? bi.adapterInfo : null, profile: bi ? bi.profile : null, hasAdapter: hasAd };
        rec.key = keyFor(bi, hasAd);
        return ensureOnnxGrad();
      })
      .then(function (GR) {
        var chain = Promise.resolve();
        shapes.forEach(function (sh) {
          chain = chain.then(function () {
            var M = sh[0], K = sh[1], N = sh[2], rnd = rng(M * 131 + K * 7 + N), A = new Float32Array(M * K), Bm = new Float32Array(K * N);
            for (var i = 0; i < A.length; i++) { A[i] = rnd(); } for (i = 0; i < Bm.length; i++) { Bm[i] = rnd(); }
            var label = M + '×' + K + '×' + N, g = new GR.G(); g.output(g.matmul(g.input('a', [M, K]), g.input('b', [K, N]))); var bytes = GR.toOnnx(g, { name: 'mm' });
            var jobs = [];
            if (G) { jobs.push(function () { prog(label + ' cudaweb'); return timeCudaweb(G, A, Bm, M, K, N, reps, warm).then(function (t) { results.push(resultOf('cudaweb', label, t, reps)); }).catch(function (err) { results.push({ op: 'matmul', shape: label, id: 'cudaweb', stats: B.stats([]), valid: false, error: String((err && err.message) || err) }); }); }); }
            jobs.push(function () { prog(label + ' ort-wasm'); return loadOrt('wasm').then(function (ort) { return timeOrt(ort, bytes, 'wasm', A, Bm, M, K, N, reps, warm); }).then(function (t) { results.push(resultOf('ort-wasm', label, t, reps)); }).catch(function (err) { results.push({ op: 'matmul', shape: label, id: 'ort-wasm', stats: B.stats([]), valid: false, error: String((err && err.message) || err) }); }); });
            if (hasAd) { jobs.push(function () { prog(label + ' ort-webgpu'); return loadOrt('webgpu').then(function (ort) { return timeOrt(ort, bytes, 'webgpu', A, Bm, M, K, N, reps, warm); }).then(function (t) { results.push(resultOf('ort-webgpu', label, t, reps)); }).catch(function (err) { results.push({ op: 'matmul', shape: label, id: 'ort-webgpu', stats: B.stats([]), valid: false, error: String((err && err.message) || err) }); }); }); }
            var inner = Promise.resolve(); jobs.forEach(function (j) { inner = inner.then(checkAbort(o.signal)).then(j).then(sleep0); }); return inner;
          });
        });
        return chain.then(checkAbort(o.signal));
      })
      .then(function () {
        // the training kernels (softmax, RMSNorm, SiLU, AdamW, RoPE) go into the same record: one Re-run measures everything the selection needs
        if (o.ops === false || !root.AiChatGpuOpRun) { return; }
        return root.AiChatGpuOpRun.run({ reps: o.reps, warm: o.warm, signal: o.signal, onProgress: prog }).then(function (rows) { rows.forEach(function (r) { results.push(r); }); });
      })
      .then(function () { return safeSet(KEY, rec).then(function () { return rec; }); });
  }
  function cached() {
    var G = root.AiChatGpu;
    return Promise.all([safeGet(KEY), (G ? G.backendInfo() : Promise.resolve(null)), hasAdapter()]).then(function (v) {
      var rec = v[0];
      return rec && B.fresh(rec, Date.now(), B.BENCH_TTL_MS) && rec.key === keyFor(v[1], v[2]) ? rec : null;
    });
  }
  function choose(rec, op, shape, current) {
    var cands = (rec && rec.results || []).filter(function (r) { return r.op === op && r.shape === shape; }).map(function (r) { return { id: r.id, stats: r.stats, valid: r.valid }; });
    // no WebGPU adapter on this machine: the WebGPU default is not possible, the WASM one is the same choice without a GPU
    var def = B.DEFAULTS[op] || 'cudaweb';
    if (rec && rec.env && rec.env.hasAdapter === false && def === 'ort-webgpu') { def = 'ort-wasm'; }
    return B.decide(current, cands, { defaultBackend: def });
  }
  // routing side: one ORT session per (backend, key), built once and reused. build(GR) returns { g, inputs: [names], outputs: [graph tensors] }; resolves to fn(feeds: { name: Float32Array }) -> Promise<Float32Array[]> in output order. Rejects when ORT or the graph is unusable.
  // ep: the backend id ('ort-webgpu' | 'ort-wasm'); onnxruntime-web names its execution providers 'webgpu' | 'wasm'
  var ortSessions = {};
  function ortSession(backend, key, build) {
    var ep = backend === 'ort-webgpu' ? 'webgpu' : (backend === 'ort-wasm' ? 'wasm' : null);
    if (!ep) { return Promise.reject(new Error('not an ORT backend: ' + backend)); }
    var k = backend + '|' + key;
    if (!ortSessions[k]) {
      ortSessions[k] = ensureOnnxGrad().then(function (GR) {
        var spec = build(GR), bytes = GR.toOnnx(spec.g, { name: 'op' }), outNames = spec.g.outputs.map(function (t) { return t.name; });
        return loadOrt(ep).then(function (ort) { return ort.InferenceSession.create(bytes, { executionProviders: [ep] }).then(function (sess) {
          return function (feeds) {
            var tens = {}; Object.keys(feeds).forEach(function (n) { tens[n] = new ort.Tensor('float32', feeds[n].data, feeds[n].shape); });
            // getData() may be a promise (ORT's async tensor API): every output is awaited before it is returned
            return sess.run(tens).then(function (o) { return Promise.all(outNames.map(function (n) { return o[n].getData(); })); });
          };
        }); });
      }).catch(function (e) { delete ortSessions[k]; throw e; });
    }
    return ortSessions[k];
  }
  // the matmul graph A[M,K] x B[K,N] (the bench's own shape, see run())
  function ortMatmul(backend, M, K, N) {
    return ortSession(backend, M + '×' + K + '×' + N, function (GR) {
      var g = new GR.G(); g.output(g.matmul(g.input('a', [M, K]), g.input('b', [K, N])));
      return { g: g };
    }).then(function (run) {
      return function (A, Bm) { return run({ a: { data: A, shape: [M, K] }, b: { data: Bm, shape: [K, N] } }).then(function (o) { return o[0]; }); };
    });
  }

  // forget the stored result: the next run measures from scratch (gpu bench --reset)
  function clear() { return safeSet(KEY, null).then(function () { return true; }); }
  return { run: run, cached: cached, choose: choose, clear: clear, ortMatmul: ortMatmul, ortSession: ortSession, DEFAULT_SHAPES: DEFAULT_SHAPES, KEY: KEY };
}));
