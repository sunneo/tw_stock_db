// AiChatGpu -- the page-level GPU layer (DESIGN.webgpu-cuda.md 3, 4, 5): ONE GPUDevice per page, a memory budget, idle unloading, a lease for heavy inference loads, and one capability
// probe that the offline models, the Python emulator shims and the trainers all ask. Everything runs in the browser; the server only serves the files.
//   AiChatGpu.config()                          -> { compat, float64, float64Allowed, budgetMB, idleSec, adapters[] }   admin defaults (window.AiChatGpuAdmin) narrowed by this user's choices (localStorage "ai_chat_gpu_user")
//   AiChatGpu.setUser({compat, float64, budgetMB, idleSec, adapters, matmulKernel} | null)  persist (null clears); out-of-range values are clamped / ignored, see config()
//   AiChatGpu.call(op, args, {signal})          -> Promise<result>   cudaweb ops: vector_add matmul sum axpy scal dot nrm2 gemv  (T1/T2 WGSL -> T3 WebGL2 -> T5 JS, reason in backendInfo)
//   AiChatGpu.kernel(spec, {signal})            -> Promise<{ ran, layer, reason, outputs }>   a numba-style kernel already translated to WGSL (assets/python/gpu/numba/wgsl.py)
//   AiChatGpu.backendInfo()                     -> the cudaweb backend_info() (DESIGN 2.4) plus { config, lease, concurrency }
//   AiChatGpu.pickDevice({kind})                -> { device:'webgpu'|'wasm', f16, subgroups, profile, software, reason }   the one answer llm / vlm / image / whisper / tts use instead of probing navigator.gpu themselves
//   AiChatGpu.probe({deep, force, signal})     -> the capability record (DESIGN 2.5): adapter / profile / reason, and with deep:true a tiny self-test of vector_add / matmul / sum per layer + shim parts. Automatic on first use, cached in persistentStorage (pinned json record) for 1 hour (key = userAgent + adapter info + adapters/compat settings), failures cached too
//   AiChatGpu.reprobe()                         probe({deep:true, force:true}): ignore the cache and measure again (terminal: `gpu reprobe`)
//   AiChatGpu.cachedProbe()                     -> the stored record or null, without probing
//   AiChatGpu.registerProbePart(name, fn)       fn() -> JSON; the Python shims / Pyodide / model cache add their availability to the record (cheap functions only: parts do not invalidate the cache)
//   AiChatGpu.release(reason)                   destroy the cudaweb device now (a heavy model is about to take the GPU); the next call rebuilds it
//   AiChatGpu.trainerOps()                      -> the five training kernels (RMSNorm, softmax, SiLU, RoPE, AdamW) bound to the shared device, each reporting the layer it really used
// Not shared (and said so): onnxruntime-web / transformers.js create their own device inside their own Worker; the browser cannot share a GPUDevice across threads. The lease (release) is how we make room for them.
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(root, require('./ai_chat_gpu_core.js')); } else { root.AiChatGpu = factory(root, root.AiChatGpuCore); } })(typeof window !== 'undefined' ? window : globalThis, function (root, Core) {
  'use strict';
  var USER_KEY = 'ai_chat_gpu_user', MM_KERNELS = ['auto', 'off', 'mm_vec4_f32', 'mm_tiled_f32'], F64 = ['auto', 'f32', 'exact'], ADAPTERS = ['high-performance', 'low-power', 'software'], DEFAULTS = { budgetMB: 256, idleSec: 60 }, PROBE_TTL_MS = 3600000, PROBE_V = 2, PARTS = {};

  function csv(v, allowed) {
    var a = (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(function (x) { return String(x).trim().toLowerCase(); }).filter(Boolean);
    return a.filter(function (x, i) { return a.indexOf(x) === i && (!allowed || allowed.indexOf(x) >= 0); });
  }
  function num(v, min, max) { var n = parseFloat(v); return n >= min ? Math.min(n, max) : null; }
  function admin() { var a = (root && root.AiChatGpuAdmin) || {}; return a; }
  function userGet() { try { return JSON.parse(root.localStorage.getItem(USER_KEY) || 'null') || {}; } catch (e) { return {}; } }

  // admin sets the defaults and the ceilings; the user may only narrow (smaller budget, an allowed float64 mode, a subset of the adapter preferences)
  function config() {
    var a = admin(), u = userGet(), allowed = csv(a.float64Allowed, F64); if (!allowed.length) { allowed = F64.slice(); }
    var f64 = allowed.indexOf(u.float64) >= 0 ? u.float64 : (allowed.indexOf(String(a.float64Default || '').toLowerCase()) >= 0 ? String(a.float64Default).toLowerCase() : allowed[0]);
    var budgetCap = num(a.budgetMB, 16, 8192) || DEFAULTS.budgetMB, idleCap = num(a.idleSec, 5, 3600) || DEFAULTS.idleSec;
    var adm = csv(a.adapters, ADAPTERS), usr = csv(u.adapters, ADAPTERS), ad = usr.length ? usr.filter(function (x) { return !adm.length || adm.indexOf(x) >= 0; }) : adm;
    var compat = (u.compat === 'on' || u.compat === 'off') ? u.compat : (String(a.compat || 'on').toLowerCase() === 'off' ? 'off' : 'on');
    return { compat: compat, float64: f64, float64Allowed: allowed, budgetMB: Math.min(num(u.budgetMB, 16, budgetCap) || budgetCap, budgetCap), idleSec: Math.min(num(u.idleSec, 5, idleCap) || idleCap, idleCap), adapters: ad, matmulKernel: MM_KERNELS.indexOf(u.matmulKernel) >= 0 ? u.matmulKernel : 'auto' };
  }
  function setUser(o) { try { if (o === null) { root.localStorage.removeItem(USER_KEY); } else { root.localStorage.setItem(USER_KEY, JSON.stringify(o || {})); } } catch (e) {} if (inst) { inst.applyConfig(); } }

  // The probe record lives in persistentStorage (a pinned json record, TTL 1 h is enforced by the probe itself). The old IndexedDB slot
  // (AiChatGpuProbe) is migrated once. null when persistentStorage is missing -> every probe is live, no error.
  var PROBE_ID = 'gpu-probe-v1';
  function persistentStore() {
    var P = root && root.AiChatPersistentStorage; if (!P || !P.putJson) { return null; }
    var migrated = P.migrateKv(PROBE_ID, 'AiChatGpuProbe', 'kv', 'probe').catch(function () { return false; });
    return {
      get: function () { return migrated.then(function () { return P.getJson(PROBE_ID); }); },
      set: function (rec) { return P.putJson(PROBE_ID, rec, { pinned: true }); },
      clear: function () { return P.delete(PROBE_ID); }
    };
  }

  function create(env) {
    env = env || {};
    var nav = env.navigator || (typeof navigator !== 'undefined' ? navigator : {}), core = env.core || Core, timers = env.timers || { set: function (fn, ms) { return setTimeout(fn, ms); }, clear: function (h) { clearTimeout(h); } };   // wrapped: a bare setTimeout reference called as timers.set() is an Illegal invocation in browsers
    var rt = null, idleTimer = null, lastSplit = null, lease ={ holder: '', since: 0, reason: '', yields: 0 }, lastCall = 0, adapterMemo = null, probeQ = Promise.resolve(), lastProbe = null, store = ('store' in env) ? env.store : persistentStore(), now = env.now || function () { return Date.now(); }, parts = env.parts || PARTS;

    function cfg() { return env.config ? env.config() : config(); }
    function runtime() {
      if (!rt) { var c = cfg(); applyMatmulKernel(); rt = core.createRuntime({ navigator: nav, webgl2: env.webgl2, budgetBytes: c.budgetMB * 1048576, adapterPrefs: c.adapters }); }
      return rt;
    }
    // matmul kernel policy (upstream O14b): 'auto' = the race winner only when there is one, 'off' = the old kernel, or force one variant. A bad value never blocks start-up.
    function applyMatmulKernel() { try { if (core.setMatmulForce) { core.setMatmulForce(cfg().matmulKernel || 'auto'); } } catch (e) { /* keep the default */ } }
    function applyConfig() { adapterMemo = null; applyMatmulKernel(); if (rt) { rt.setBudget(cfg().budgetMB * 1048576); } armIdle(); }
    function armIdle() {
      if (idleTimer) { timers.clear(idleTimer); idleTimer = null; }
      if (!rt) { return; }
      idleTimer = timers.set(function () {
        idleTimer = null;
        if (Date.now() - lastCall < cfg().idleSec * 1000 - 50) { armIdle(); return; }
        rt.release().then(function (had) { if (had) { lease.reason = 'idle'; } });
      }, cfg().idleSec * 1000);
      if (idleTimer && idleTimer.unref) { idleTimer.unref(); }   // never keeps a Node process alive (tests)
    }
    function touch() { lastCall = Date.now(); armIdle(); }
    function guard(o) { if (o && o.signal && o.signal.aborted) { var e = new Error('cancelled'); e.cancelled = true; throw e; } }

    async function call(op, args, o) {
      guard(o); var r = runtime(), a = args || {}, out;
      if (cfg().compat === 'off' && !(o && o.force)) { throw new Error('CUDA compat layer is switched off (setting cuda_compat)'); }
      touch();
      if (op === 'vector_add') { out = (await r.vectorAdd(a.a, a.b)).result; }
      else if (op === 'matmul') {
        // transA / transB (upstream sgemm): the flag goes into the tiled kernel's index math; M=1 with B stored N×K is a gemv (upstream _cudawebCall small-M path)
        if (a.m === 1 && a.transB && !a.transA) { out = (await r.gemv(a.b, a.a, a.n, a.k)).result; }
        else { var mm = await r.matmul(a.a, a.b, a.m, a.k, a.n, (a.transA || a.transB) ? { transA: !!a.transA, transB: !!a.transB } : undefined); out = mm.result; lastSplit = (mm.info && mm.info.split) || null; }
      }
      else if (op === 'matmul_many') {
        // one submit when the runtime has matmulMany; otherwise item by item (same results)
        var items = a.items || [];
        if (typeof r.matmulMany === 'function') { out = (await r.matmulMany(items)).results.map(function (x) { return Array.from(x); }); }
        else { out = []; for (var qi = 0; qi < items.length; qi++) { var it = items[qi]; out.push(Array.from((await r.matmul(it[0], it[1], it[2], it[3], it[4])).result)); } }
      }
      else if (op === 'sum') { out = (await r.sum(a.a)).result; }
      else if (op === 'axpy') { out = (await r.axpy(a.alpha, a.x, a.y)).result; }
      else if (op === 'scal') { out = (await r.scal(a.alpha, a.x)).result; }
      else if (op === 'dot') { out = (await r.dot(a.x, a.y)).result; }
      else if (op === 'nrm2') { out = (await r.nrm2(a.x)).result; }
      else if (op === 'gemv') { out = (await r.gemv(a.a, a.x, a.m, a.n)).result; }
      else if (op === 'backend_info') { out = await backendInfo(); }
      else { throw new Error('cudaweb has no such operation: ' + op); }
      guard(o); touch(); return out;
    }
    async function kernel(spec, o) { guard(o); touch(); var r = await runtime().runKernel(spec); touch(); return r; }

    async function backendInfo() {
      var info = await runtime().backendInfo(), c = cfg();
      info.config = c; info.probe = lastProbe ? { at: lastProbe.at, cached: lastProbe.cached, ageMs: lastProbe.ageMs, ttlMs: lastProbe.ttlMs, deep: !!lastProbe.deep, profile: lastProbe.profile } : null;
      info.lease = { holder: lease.holder, since: lease.since, reason: lease.reason, yields: lease.yields, rebuilt: info.releases || 0, idleSec: c.idleSec };
      var Cn = root && root.AiChatConcurrency; info.concurrency = Cn ? Cn.stats() : null;
      return info;
    }

    // ---- capability probe (DESIGN 2.5) ----
    // Stage 1 (adapter only, no device) runs once per page: its result is part of the cache key. Stage 2 (deep: a tiny self-test on the real layers) is what the 1-hour cache saves. Failures are records too.
    function adapterStage(c) {
      var k = (c.adapters || []).join(',');
      if (!adapterMemo || adapterMemo.k !== k) { adapterMemo = { k: k, p: core.probeAdapter(nav, c.adapters).then(function (r) { return r.probe; }) }; }
      return adapterMemo.p;
    }
    function keyOf(c, a) {
      var i = a.adapterInfo || {};
      return JSON.stringify([String(nav.userAgent || ''), c.adapters || [], c.compat, !!a.hasWebGPU, !!a.hasAdapter, !!a.isFallbackAdapter, i.vendor || '', i.architecture || '', i.description || '', i.driver || '', (a.features || []).join(',')]);
    }
    function near(x, y) { if (!x || x.length !== y.length) { return false; } for (var i = 0; i < y.length; i++) { if (!(Math.abs(x[i] - y[i]) < 1e-3)) { return false; } } return true; }
    async function deepStage(c, o) {
      if (c.compat === 'off') { return { ok: false, skipped: true, reason: 'CUDA compat layer is switched off (setting cuda_compat)' }; }
      var t0 = now(), r = runtime(), ops = {};
      var tests = [
        ['vector_add', function () { return r.vectorAdd([1, 2, 3, 4], [4, 3, 2, 1]); }, [5, 5, 5, 5]],
        ['matmul', function () { return r.matmul([1, 2, 3, 4], [5, 6, 7, 8], 2, 2, 2); }, [19, 22, 43, 50]],
        ['sum', function () { return r.sum([1, 2, 3, 4]); }, [10]]
      ];
      try {
        for (var i = 0; i < tests.length; i++) {
          guard(o); var out = (await tests[i][1]()).result; ops[tests[i][0]] = { ok: near(typeof out === 'number' ? [out] : Array.from(out), tests[i][2]) };
        }
        touch(); var bi = await r.backendInfo();
        Object.keys(ops).forEach(function (k) { var x = bi.ops && bi.ops[k]; ops[k].layer = x ? x.layer : null; ops[k].reason = x ? x.reason : ''; });
        return { ok: Object.keys(ops).every(function (k) { return ops[k].ok; }), ops: ops, profile: bi.profile, profileReason: bi.profileReason, webgl2: bi.webgl2, last: bi.last, tookMs: now() - t0 };
      } catch (e) {
        if (e && e.cancelled) { throw e; }
        return { ok: false, error: String(e && e.message || e), reason: 'self-test failed: ' + String(e && e.message || e), ops: ops, tookMs: now() - t0 };   // stored with the same TTL: no retry storm
      }
    }
    async function runProbe(o) {
      guard(o); var c = cfg(), t = now();
      if (o.force) { adapterMemo = null; }
      var a = await adapterStage(c); guard(o);
      var key = keyOf(c, a), rec = null;
      if (!o.force && store) { try { rec = await store.get(); } catch (e) { rec = null; } }
      if (rec && rec.v === PROBE_V && rec.key === key && t >= rec.at && t - rec.at < PROBE_TTL_MS && (!o.deep || rec.deep)) {
        lastProbe = Object.assign({}, rec, { cached: true, ageMs: t - rec.at }); return lastProbe;
      }
      var prof = a.hasAdapter && core.profileOf ? core.profileOf(a, null) : { profile: null, reason: a.reason };
      rec = { v: PROBE_V, key: key, at: t, ttlMs: PROBE_TTL_MS, ua: String(nav.userAgent || ''), config: { adapters: c.adapters || [], compat: c.compat }, adapter: a, profile: prof.profile, profileReason: prof.reason, deep: null, parts: {} };
      if (o.deep) { rec.deep = await deepStage(c, o); if (rec.deep.profile) { rec.profile = rec.deep.profile; rec.profileReason = rec.deep.profileReason; } }
      var names = Object.keys(parts);
      for (var i = 0; i < names.length; i++) { guard(o); try { rec.parts[names[i]] = await parts[names[i]](); } catch (e) { rec.parts[names[i]] = { error: String(e && e.message || e) }; } }
      if (store) { try { await store.set(rec); } catch (e) { /* storage unusable or full: next probe is live again, no error */ } }
      lastProbe = Object.assign({}, rec, { cached: false, ageMs: 0 }); return lastProbe;
    }
    function probe(o) { o = o || {}; var run = function () { return runProbe(o); }; probeQ = probeQ.then(run, run); var p = probeQ; probeQ = p.catch(function () {}); return p; }
    function reprobe(o) { return probe(Object.assign({}, o || {}, { deep: true, force: true })); }
    async function cachedProbe() { if (!store) { return null; } try { return await store.get(); } catch (e) { return null; } }
    function registerProbePart(name, fn) { parts[name] = fn; }

    // One probe for everyone (no device is created: only the adapter is looked at); the record is cached (1 h) so a page reload does not redo it.
    async function pickDevice(o) {
      o = o || {};
      var p = (await probe({ deep: false })).adapter, feats = p.features || [], sw = !!p.isFallbackAdapter || softByName(p);
      var lim = p.limits || {}, mb = function (n) { return n ? Math.round(Number(n) / 1048576) : null; };
      var base = { f16: feats.indexOf('shader-f16') >= 0, subgroups: feats.indexOf('subgroups') >= 0, software: sw, adapter: p.adapterInfo || null, kind: o.kind || '', name: p.hasAdapter ? describe(p) : '',
        limits: { maxBufferMB: mb(lim.maxBufferSize), maxStorageBindingMB: mb(lim.maxStorageBufferBindingSize), maxWorkgroupStorageKB: lim.maxComputeWorkgroupStorageSize ? Math.round(lim.maxComputeWorkgroupStorageSize / 1024) : null } };
      if (!p.hasWebGPU) { return Object.assign(base, { device: 'wasm', profile: null, reason: p.reason }); }
      if (!p.hasAdapter) { return Object.assign(base, { device: 'wasm', profile: null, reason: p.reason + hintNoAdapter() }); }
      var prof = core.profileOf ? core.profileOf(p, null) : { profile: null, reason: '' };
      // the stored benchmark (only a real measurement, never a default): ORT WASM measured faster than ORT WebGPU for the 0.6B-typical matmul shape -> the offline models use WASM too. cudaweb cannot run their ORT graphs, so a cudaweb choice does not change the device.
      var mm = root.AiChatGpuSelect && root.AiChatGpuSelect.measured ? root.AiChatGpuSelect.measured('matmul', '512×1024×3072') : null;
      if (mm === 'ort-wasm') { return Object.assign(base, { device: 'wasm', profile: prof.profile, reason: 'the stored benchmark measured ORT WASM faster than ORT WebGPU on this machine (gpu bench shows the numbers)' }); }
      if (sw) { return Object.assign(base, { device: 'wasm', profile: prof.profile, reason: 'The only WebGPU adapter is a software one (' + describe(p) + '): WASM is the default here; device=webgpu forces it anyway' }); }
      return Object.assign(base, { device: 'webgpu', profile: prof.profile, reason: prof.reason });
    }
    function describe(p) { var i = p.adapterInfo || {}; return [i.vendor, i.architecture, i.description].filter(Boolean).join(' ') || 'software'; }
    // copied from floating-assistant renderer/src/gpu/device_pick.js (SOFT_RE): a software adapter can be reported by name without isFallbackAdapter
    var SOFT_RE = /swiftshader|llvmpipe|software|lavapipe|softpipe|basic render/i;
    function softByName(p) { var i = p.adapterInfo || {}; return !!i.vendor || !!i.architecture || !!i.description ? SOFT_RE.test([i.vendor, i.architecture, i.description].filter(Boolean).join(' ')) : false; }
    function hintNoAdapter() {
      var linux = /linux/i.test(String(nav.platform || '')) && !/android/i.test(String(nav.userAgent || ''));
      return linux ? ' -- on Linux Chrome WebGPU is off by default: chrome://flags -> Unsafe WebGPU Support' : ' -- see chrome://gpu for the reason';
    }

    // heavy loads ask for the GPU: the cudaweb device goes away first so two devices never sit in video memory together
    async function release(reason) {
      lease.holder = String(reason || 'inference'); lease.since = Date.now(); lease.reason = lease.holder; lease.yields++;
      if (idleTimer) { timers.clear(idleTimer); idleTimer = null; }
      if (rt) { await rt.release(); }
      adapterMemo = null; return true;
    }
    // the training ops route to the ORT backend the stored benchmark measured for that op and shape (AiChatGpuSelect); no stored choice = cudaweb as before.
    // a failing ORT call marks that op and shape broken for the rest of this page session, and the call itself falls back to cudaweb (NN.trainerOps does that)
    var trainerBroken = {};
    function trainerMeasured(op, label) {
      var S = root.AiChatGpuSelect, be = S && S.measured ? S.measured(op, label) : null;
      if (!be || trainerBroken[op + '|' + label]) { return null; }
      if (be === 'ort-webgpu' && !(nav && nav.gpu)) { return 'ort-wasm'; }   // the same choice without a GPU (the bench does the same)
      return be;
    }
    function trainerOrt(be, op, dims, inputs) {
      var OR = root.AiChatGpuOpRun, BR = root.AiChatGpuBenchRun, spec = OR && OR.ortGraph ? OR.ortGraph(op, dims) : null;
      if (!spec || !BR) { return Promise.reject(new Error('no ORT graph for ' + op)); }
      return BR.ortSession(be, spec.key, spec.build).then(function (run1) { return run1(inputs); }).catch(function (err) { trainerBroken[op + '|' + dims.join('×')] = true; throw err; });
    }
    function trainerOps(o) {
      var NN = env.nn || root.AiChatGpuNn; if (!NN) { throw new Error('ai_chat_gpu_nn.js is not loaded'); }
      probe({ deep: false }).catch(function () {});   // first use: probe in the background, never blocks the training step
      if (root.AiChatGpuSelect) { root.AiChatGpuSelect.ensure(); }   // and the benchmark-driven choice (background, cancellable)
      touch(); return NN.trainerOps(Object.assign({ navigator: nav, measured: trainerMeasured, ort: trainerOrt }, o || {}));
    }
    // split timing of the last matmul call (GPU-only time when timestamp-query was used, else gpuMs null): call() itself returns the result only
    function lastMatmulSplit() { return lastSplit; }
    // resident weights (the cudaweb core's upload / matmulResident / releaseResident): B is uploaded once and reused; releasing with no runtime is a no-op
    async function upload(B, k, n) { var r = runtime(); touch(); return r.upload(B, k, n); }
    async function residentMatmul(A, h, m, o) { guard(o); var r = runtime(); touch(); var mm = await r.matmulResident(A, h, m); lastSplit = (mm.info && mm.info.split) || null; return mm; }
    function releaseResident(h) { return rt ? rt.releaseResident(h) : false; }
    var self = { upload: upload, residentMatmul: residentMatmul, releaseResident: releaseResident, call: call, lastMatmulSplit: lastMatmulSplit, kernel: kernel, backendInfo: backendInfo, pickDevice: pickDevice, probe: probe, reprobe: reprobe, cachedProbe: cachedProbe, registerProbePart: registerProbePart, release: release, trainerOps: trainerOps, applyConfig, runtime: runtime, config: cfg };
    return self;
  }

  var inst = null;
  function get() { if (!inst) { inst = create(); } return inst; }
  var api = { create: create, get: get, config: config, setUser: setUser, getUser: userGet, MATMUL_KERNELS: MM_KERNELS, FLOAT64_MODES: F64, ADAPTER_PREFS: ADAPTERS };
  ['upload', 'residentMatmul', 'releaseResident', 'call', 'lastMatmulSplit', 'kernel', 'backendInfo', 'pickDevice', 'probe', 'reprobe', 'cachedProbe', 'release', 'trainerOps', 'runtime'].forEach(function (k) { api[k] = function () { var g = get(); return g[k].apply(g, arguments); }; });
  api.registerProbePart = function (name, fn) { PARTS[name] = fn; };
  // the one shape the offline models read from a pickDevice answer (name, f16, limits, reason); the VLM's gpuInfo, and so the LLM and image-to-3D, use it
  api.gpuInfoFromPick = function (pd, diag) { var p = pd || {}, ok = p.device === 'webgpu'; return { available: ok, name: p.name || '', f16: !!p.f16, software: !!p.software, reason: ok ? '' : (p.reason || 'WebGPU is not used'), limits: p.limits || null, diag: diag || null, source: 'AiChatGpu.pickDevice' }; };
  api.PROBE_TTL_MS = PROBE_TTL_MS;
  api._reset = function () { inst = null; };
  return api;
});
