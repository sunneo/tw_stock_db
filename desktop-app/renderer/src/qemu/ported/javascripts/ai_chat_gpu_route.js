// AiChatGpuRoute -- sends matmul to the backend the stored benchmark chose for THIS shape (DESIGN.webgpu-cuda.md 7.3, handoff 11 item 1). Browser only; the Python shims (ai_chat_gpu_py.js hostOps) and the JS trainer (runtime()) both come through here.
//   AiChatGpuRoute.matmul(A, B, m, k, n, {signal}) -> Promise<{ result, backend, layer, reason }>
//   AiChatGpuRoute.backendFor(m, k, n)              -> 'cudaweb' | 'ort-webgpu' | 'ort-wasm'   sync; what matmul would use for this shape now
//   AiChatGpuRoute.pins() / setPin(shape, backend | null) / clearPins()   the user's own choice per shape (localStorage 'ai_chat_gpu_pins'); a pin beats the measured choice
//   AiChatGpuRoute.runtime()                         -> { matmul(A, B, m, k, n) -> Promise<{ result, info: { layer, reason, backend } }>, backendInfo() }   the shape cudawebMatmulBackend (studio/lora_ref_train.js) expects
// Rule: a pin for this shape if there is one; else cudaweb, unless a stored benchmark for this exact shape picked ORT (AiChatGpuSelect.measured). Nothing measured = cudaweb, the shipping behaviour. An ORT failure falls back to cudaweb for that call and marks that backend broken for the rest of the page session (reason says so).
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = api; } else { root.AiChatGpuRoute = api; }
}(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';

  // deps are optional and exist so node tests can inject fakes; the page uses the globals, looked up lazily
  var PIN_KEY = 'ai_chat_gpu_pins', BACKENDS = ['cudaweb', 'ort-webgpu', 'ort-wasm'];

  function create(deps) {
    var d = deps || {}, broken = {};
    function store() { return d.storage || root.localStorage; }
    function pins() { try { var o = JSON.parse(store().getItem(PIN_KEY) || 'null') || {}, out = {}; Object.keys(o).forEach(function (k) { if (BACKENDS.indexOf(o[k]) >= 0) { out[k] = o[k]; } }); return out; } catch (e) { return {}; } }
    function writePins(o) { try { if (!Object.keys(o).length) { store().removeItem(PIN_KEY); } else { store().setItem(PIN_KEY, JSON.stringify(o)); } } catch (e) { /* storage unavailable: the pin lasts for this page only */ } }
    function setPin(sh, be) { var o = pins(); if (!be || BACKENDS.indexOf(be) < 0) { delete o[sh]; } else { o[sh] = be; } writePins(o); }
    function clearPins() { writePins({}); }
    function S() { return d.select || root.AiChatGpuSelect; }
    function G() { return d.gpu || root.AiChatGpu; }
    function R() { return d.run || root.AiChatGpuBenchRun; }
    function hasGpu() { return d.hasGpu ? !!d.hasGpu() : !!(root.navigator && root.navigator.gpu); }
    function label(m, k, n) { return m + '×' + k + '×' + n; }
    function errText(e) { return String((e && e.message) || e); }

    function backendFor(m, k, n) {
      var sel = S(), sh = label(m, k, n), b = pins()[sh] || (sel && sel.measured ? sel.measured('matmul', sh) : null);
      if (!b || b === 'cudaweb' || broken[b + '|' + sh]) { return 'cudaweb'; }
      if (b === 'ort-webgpu' && !hasGpu()) { return 'ort-wasm'; }   // the same choice without a GPU (the bench does the same)
      return b;
    }
    function cancelled(sig) { if (sig && sig.aborted) { var e = new Error('cancelled'); e.cancelled = true; throw e; } }

    function viaCudaweb(A, B, m, k, n, sig, why) {
      var g = G();
      return g.call('matmul', { a: A, b: B, m: m, k: k, n: n }, { signal: sig }).then(function (res) {
        return Promise.resolve(g.backendInfo()).then(function (bi) {
          var o = (bi && bi.ops && bi.ops.matmul) || {};
          return { result: res, backend: 'cudaweb', layer: o.layer || 'unknown', reason: why || o.reason || '' };
        }, function () { return { result: res, backend: 'cudaweb', layer: 'unknown', reason: why || '' }; });
      });
    }

    function matmul(A, B, m, k, n, o) {
      var sig = o && o.signal, sh = label(m, k, n);
      return Promise.resolve().then(function () {
        cancelled(sig);
        var be = backendFor(m, k, n);
        if (be === 'cudaweb') { return viaCudaweb(A, B, m, k, n, sig, ''); }
        return Promise.resolve().then(function () { return R().ortMatmul(be, m, k, n); }).then(function (run) {
          cancelled(sig);
          return run(Float32Array.from(A), Float32Array.from(B));
        }).then(function (out) {
          cancelled(sig);
          var why = pins()[sh] === be ? 'pinned by the user' : 'benchmark: ' + be + ' is the measured choice for ' + sh;
          return { result: out, backend: be, layer: be, reason: why };
        }, function (err) {
          if (err && err.cancelled) { throw err; }
          broken[be + '|' + sh] = true;
          return viaCudaweb(A, B, m, k, n, sig, be + ' failed (' + errText(err) + '); cudaweb is used for ' + sh + ' from now on in this page');
        });
      });
    }

    function runtime() {
      return {
        backendInfo: function () { return G().backendInfo(); },
        matmul: function (A, B, m, k, n) {
          return matmul(A, B, m, k, n, null).then(function (r) { return { result: r.result, info: { layer: r.layer, reason: r.reason, backend: r.backend } }; });
        },
        // resident weights: the layer is still the benchmark's choice for this shape. cudaweb keeps B on the device; an ORT choice gets B as a plain array (the same numbers, no device buffer kept)
        upload: function (B, k, n) { return G().upload(B, k, n); },
        matmulResident: function (A, h, m) {
          if (backendFor(m, h.k, h.n) !== 'cudaweb') {
            return matmul(A, h.data, m, h.k, h.n, null).then(function (r) { return { result: r.result, info: { layer: r.layer, reason: r.reason, backend: r.backend } }; });
          }
          return G().residentMatmul(A, h, m).then(function (r) { return { result: r.result, info: { layer: r.info.layer, reason: r.info.reason, backend: 'cudaweb' } }; });
        },
        releaseResident: function (h) { return G().releaseResident(h); }
      };
    }

    return { matmul: matmul, backendFor: backendFor, runtime: runtime, pins: pins, setPin: setPin, clearPins: clearPins };
  }

  var api = create();
  api.create = create;
  return api;
}));
