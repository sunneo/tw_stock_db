// (matmul calls go through AiChatGpuRoute when it is loaded: the stored benchmark picks cudaweb or ORT per shape.)
// AiChatGpuPy -- puts the CUDA compatibility shims (numba / cupy / torch / pycuda, ported from floating-assistant's pybridge) into a Pyodide instance and wires their transport to the page-level AiChatGpu.
//   AiChatGpuPy.install(pyodide, {base})   once per Pyodide instance: register the JS modules _fa_gpu / _fa_cudaweb, fetch + write the shim files to /fa_gpu (/fa_cudaweb), sys.path; every call: switch the finder on/off by config().compat, hand over config().float64
//   AiChatGpuPy.prepare(pyodide, text, {base}) -> { lines }   install + numpy preload for the script's imports + register the script source (@cuda.jit needs it) + kick off the capability probe in the background; never throws (a failure becomes a visible line)
// In the python_execute Worker the transport is remote: _fa_gpu.call -> Atomics.wait RPC 'gpu.<op>' -> the page's AiChatGpu (ai_chat_python.js answers it with hostOps); pass {remote, config, filesBase}.
// Transport: Python -> run_sync(_fa_gpu.call(...)) -> AiChatGpu (WGSL T1/T2 -> WebGL2 T3 -> JS T5). run_sync needs a JSPI suspension point, i.e. the Python call must run under runPythonAsync. Under the synchronous runPython (the terminal's `python`
// builtin, wasi-sh constraint) it raises; fa_gpu turns that into GpuCompatError and every shim falls back to numpy with a visible "[fa-bridge] CUDA 相容層：目前使用 ..." line.
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(root); } else { root.AiChatGpuPy = factory(root); } })(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';
  // must equal the files under assets/pybridge/gpu/ (test/gpu/gpu_py.test.js compares)
  var FILES = ['fa_gpu.py', 'cudaweb.py', 'numba/__init__.py', 'numba/cuda.py', 'numba/openclc.py', 'numba/wgsl.py', 'cupy/__init__.py', 'cupy/cuda.py', 'torch/__init__.py', 'torch/cuda.py', 'torch/optim.py', 'torch/nn/__init__.py', 'torch/nn/functional.py', 'pycuda/__init__.py', 'pycuda/autoinit.py', 'pycuda/compiler.py', 'pycuda/driver.py'];
  var ready = typeof WeakMap === 'function' ? new WeakMap() : null, loading = ready ? new WeakMap() : null;

  function gpuOf(o) { return (o && o.gpu) || root.AiChatGpu; }
  function errText(e) { return String((e && e.message) || e); }
  function json(fn) { return async function (op, argsJson) { var res; try { res = { ok: true, result: await fn(String(op), JSON.parse(String(argsJson || '{}'))) }; } catch (e) { res = { ok: false, error: errText(e) }; } try { return JSON.stringify(res); } catch (e) { return JSON.stringify({ ok: false, error: 'result is not serializable' }); } }; }

  // the training ops the torch shim sends to the page (torch/__init__.py _train_op). Each one goes through AiChatGpu.trainerOps(), which answers with the layer it really used.
  var TRAIN_OPS = { softmax: true, rmsnorm: true, silu: true, adamw: true };
  async function trainOp(gpu, op, x) {
    var T = gpu.trainerOps(), r;
    if (op === 'softmax') { r = await T.softmax(Float32Array.from(x.x), x.rows, x.cols); }
    else if (op === 'rmsnorm') { r = await T.rmsnorm(Float32Array.from(x.x), Float32Array.from(x.g), x.T, x.d, x.eps); }
    else if (op === 'silu') { r = await T.silu(Float32Array.from(x.x), [x.T, x.n]); }
    else { var o = await T.adamw(Float32Array.from(x.p), Float32Array.from(x.g), Float32Array.from(x.m), Float32Array.from(x.v), x.t, x.lr, x.b1, x.b2, x.eps, x.wd); r = { p: Array.from(o.p), m: Array.from(o.m), v: Array.from(o.v) }; }
    var last = T.stats.last || {};
    return { result: op === 'adamw' ? r : Array.from(r), layer: last.layer || 'unknown', reason: last.reason || '' };
  }

  // host side of fa_gpu's three operations ('info' | 'call' | 'kernel'); arrays arrive as lists (no .bin mailbox in the browser)
  function hostOps(gpu) {
    var dtOf = function (b) { return b.dtype === 'i32' ? 'i32' : 'f32'; };
    return async function (name, a) {
      if (name === 'info') { var i = await gpu.backendInfo(); return { hasWebGPU: !!i.hasWebGPU, hasAdapter: !!i.hasAdapter, deviceReady: !!i.deviceReady, adapter: i.adapterInfo || '', probeReason: i.probeReason || '', f64Mode: gpu.config().float64 }; }
      if (name === 'call') {
        var op = String(a.op || ''), x = a.args || {};
        if (op === 'matmul' && root.AiChatGpuRoute && !x.transA && !x.transB) { var rt = await root.AiChatGpuRoute.matmul(x.a, x.b, x.m, x.k, x.n, null); return { result: ArrayBuffer.isView(rt.result) ? Array.from(rt.result) : rt.result, layer: rt.layer, reason: rt.reason }; }   // the benchmark's choice for this shape (cudaweb unless measured faster on ORT)
        if (TRAIN_OPS[op] && gpu.trainerOps) { return trainOp(gpu, op, x); }   // softmax, rmsnorm, silu, adamw: the layer per shape comes from the stored benchmark (cudaweb by default)
        var result = await gpu.call(op, a.args || {}), info = await gpu.backendInfo(), o = (info.ops && info.ops[op]) || {};
        return { result: ArrayBuffer.isView(result) ? Array.from(result) : result, layer: o.layer || 'unknown', reason: o.reason || '' };
      }
      if (name === 'kernel') {
        // the wire format of upstream floating-assistant's kernel op (renderer/src/floating-assistant.js): inputs arrive as base64 raw
        // bytes (b.b64, what fa_gpu sends in the browser; before this fix they were dropped and the kernel saw zeros) or as a JSON list
        // (b.list, fallback); outputs go back as base64 when a.b64out is set (no JSON per float per step).
        var b64ToU8 = function (s) { var bin = atob(s), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) { u8[i] = bin.charCodeAt(i); } return u8; };
        var u8ToB64 = function (u8) { var CH = 0x8000, parts = []; for (var i = 0; i < u8.length; i += CH) { parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH))); } return btoa(parts.join('')); };
        var bindings = (a.bindings || []).map(function (b) {
          var dt = dtOf(b), data = null;
          if (typeof b.b64 === 'string') { var u = b64ToU8(b.b64); data = dt === 'i32' ? new Int32Array(u.buffer) : new Float32Array(u.buffer); }
          else if (Array.isArray(b.list)) { data = dt === 'i32' ? Int32Array.from(b.list) : Float32Array.from(b.list); }
          return { name: String(b.name), dtype: dt, n: Number(b.n) || 0, write: !!b.write, data: data };
        });
        var r = await gpu.kernel({ wgsl: String(a.wgsl || ''), groups: a.groups || [1, 1], bindings: bindings });
        if (!r.ran) { return { ran: false, layer: r.layer, reason: r.reason, outputs: {} }; }
        var outputs = {};
        (a.bindings || []).forEach(function (b) {
          if (!b.write) { return; }
          var copy = new Uint8Array(r.outputs[String(b.name)]);
          if (a.b64out) { outputs[b.name] = { b64: u8ToB64(copy) }; }
          else { outputs[b.name] = { list: Array.from(dtOf(b) === 'i32' ? new Int32Array(copy.buffer) : new Float32Array(copy.buffer)) }; }
        });
        return { ran: true, layer: r.layer, reason: '', outputs: outputs };
      }
      throw new Error('GPU compat layer has no such operation: ' + name);
    };
  }

  // the async GPU operations fa_gpu.py's _arpc sends through _fa_gpu.aop (upstream floating-assistant.js _gpuAsync, same switch):
  // submit returns at once; wait / sync / event_* / query wait for the queue. The queue is the plugin's FaGpuAsyncQueue
  // (ai_chat_gpu_async_queue.js, same as upstream gpu/gpu_async_queue.js). Each submitted op runs hostOps('call'|'kernel', body).
  function asyncOps(hostFn) {
    var q = null, evs = new Map(), evSeq = 0;
    function queue() {
      if (!q) {
        var Q = root.FaGpuAsyncQueue;
        if (!Q || typeof Q.createGpuQueue !== 'function') { throw new Error('GPU async queue is not loaded on this page'); }
        q = Q.createGpuQueue({ maxPending: 64, execute: function (name, body) { return hostFn(name, body); } });
      }
      return q;
    }
    function ev(x) { var e = evs.get(Number(x)); if (!e) { throw new Error('unknown GPU event: ' + x); } return e; }
    var hid = function (x) { return { id: Number(x) }; };
    return async function (name, a) {
      a = a || {}; var Q = queue();
      switch (name) {
        case 'submit': {
          if (a.name !== 'call' && a.name !== 'kernel') { throw new Error('async submit takes only call or kernel: ' + a.name); }
          var h = Q.submit(String(a.name), a.body || {}, a.stream == null ? 0 : Number(a.stream));
          return { handle: h.id, stream: h.stream };
        }
        case 'wait': return await Q.wait(hid(a.handle));
        case 'query': return Q.query(hid(a.handle));
        case 'forget': Q.forget(hid(a.handle)); return { ok: true };
        case 'sync': await Q.synchronize(a.stream == null ? undefined : Number(a.stream)); return { ok: true };
        case 'reset': Q.reset(a.stream == null ? 0 : Number(a.stream)); return { ok: true };
        case 'event_record': { var e = Q.record(a.stream == null ? 0 : Number(a.stream)); var id = ++evSeq; evs.set(id, e); return { event: id }; }
        case 'event_sync': await Q.eventSynchronize(ev(a.event)); return { ok: true };
        case 'event_query': return Q.eventQuery(ev(a.event));
        case 'event_elapsed': { var ms = Q.eventElapsed(ev(a.start), ev(a.end)); return { ms: Number.isNaN(ms) ? null : ms }; }
        case 'stats': return Q.stats();
        default: throw new Error('unknown async GPU operation: ' + name);
      }
    };
  }

  async function fetchText(url, o) {
    if (o && o.fetchText) { return o.fetchText(url); }
    var r = await root.fetch(url); if (!r.ok) { throw new Error('GET ' + url + ' -> ' + r.status); } return r.text();
  }
  // remote mode (the python_execute Worker): o.remote(op, argsJson) -> Promise<string "{ok,result}"> reaches the page's AiChatGpu through the SAB bridge; o.config replaces AiChatGpu.config() (the Worker has no AiChatGpu)
  async function loadOnce(pyodide, o) {
    var gpu = gpuOf(o), remote = o && o.remote; if (!gpu && !remote) { throw new Error('AiChatGpu is not loaded'); }
    var fb = (o && o.filesBase) || (((o && o.base) || '') + 'pybridge/gpu/'), FS = pyodide.FS;
    var host = remote ? async function (op, argsJson) { return remote(String(op), String(argsJson || '{}')); } : json(hostOps(gpu));
    var cuda = remote ? async function (op, argsJson) { var d = JSON.parse(await remote('call', JSON.stringify({ op: String(op), args: JSON.parse(String(argsJson || '{}')) }))); return JSON.stringify(d.ok ? { ok: true, result: d.result && d.result.result } : d); } : json(async function (op, args) { return gpu.call(op, args); });
    // aop: the async operations (fa_gpu _arpc). In the python_execute Worker the queue is not reachable: it answers an error, which fa_gpu turns into GpuCompatError (the shim falls back, visibly)
    var aop = remote ? json(async function () { throw new Error('GPU async operations are not available in this Python worker (the page queue is not reachable here)'); }) : json(asyncOps(hostOps(gpu)));
    pyodide.registerJsModule('_fa_gpu', { call: host, aop: aop });
    pyodide.registerJsModule('_fa_cudaweb', { call: cuda });
    var texts = await Promise.all(FILES.map(function (f) { return fetchText(fb + f, o); }));
    FILES.forEach(function (f, i) { var full = '/fa_gpu/' + f; try { FS.mkdirTree(full.slice(0, full.lastIndexOf('/'))); } catch (_) {} FS.writeFile(full, texts[i]); });
    try { FS.mkdirTree('/fa_cudaweb'); } catch (_) {}
    FS.writeFile('/fa_cudaweb/cudaweb.py', texts[FILES.indexOf('cudaweb.py')]);
    pyodide.runPython("import sys\nfor _p in ('/fa_cudaweb', '/fa_gpu'):\n    if _p not in sys.path:\n        sys.path.insert(0, _p)");
  }
  async function install(pyodide, o) {
    var gpu = gpuOf(o), cfg = (o && o.config) || gpu.config();
    if (!ready.get(pyodide)) {
      if (!loading.get(pyodide)) { loading.set(pyodide, loadOnce(pyodide, o).then(function () { ready.set(pyodide, true); }, function (e) { loading.delete(pyodide); throw e; })); }
      await loading.get(pyodide);
    }
    if (cfg.compat === 'off') { pyodide.runPython("try:\n    import fa_gpu\n    fa_gpu.uninstall()\nexcept ImportError:\n    pass"); return { installed: false, compat: 'off' }; }
    pyodide.globals.set('__fa_f64', cfg.float64);
    try { pyodide.runPython("import os, fa_gpu\nos.environ['FA_CUDA_F64'] = __fa_f64\nfa_gpu.install()"); } finally { try { pyodide.globals.delete('__fa_f64'); } catch (_) {} }
    return { installed: true, compat: 'on', float64: cfg.float64 };
  }
  function registerScript(pyodide, text) {
    try { pyodide.globals.set('__fa_script_src__', String(text || '')); pyodide.runPython("import fa_gpu\nfa_gpu.register_script(__fa_script_src__)\ndel __fa_script_src__"); } catch (_) {}
  }
  // the one entry point a python host calls before running a script
  async function prepare(pyodide, text, o) {
    var Pre = (o && o.preload) || root.AiChatGpuPreload, gpu = gpuOf(o), lines = [], needs = !!(Pre && Pre.scriptNeedsShim(text));
    if (!needs) { return { lines: lines, needs: false }; }   // a script that never imports a shim pays nothing: no fetch, no probe, no device
    var err = '';
    try { await install(pyodide, o); } catch (e) { err = errText(e); }
    var prep = Pre ? await Pre.prepareRun(pyodide, text, err) : { lines: err ? ['[fa-bridge] CUDA 相容層安裝失敗：' + err] : [] };
    lines = prep.lines || [];
    if (!err) { registerScript(pyodide, text); if (gpu && gpu.probe) { try { Promise.resolve(gpu.probe({ deep: true })).catch(function () {}); } catch (_) {} } if (root.AiChatGpuSelect) { root.AiChatGpuSelect.ensure(); } }   // background: never blocks the run; ensure() re-measures only when the stored benchmark is missing, expired or keyed to another setup
    return { lines: lines, needs: true, error: err };
  }
  function isReady(pyodide) { return !!(ready && ready.get(pyodide)); }
  return { FILES: FILES, isReady: isReady, install: install, prepare: prepare, hostOps: hostOps, asyncOps: asyncOps, registerScript: registerScript };
});
