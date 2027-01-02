// AiChatGpuOpRun -- timing of the training kernels for the benchmark (handoff 11 item 3, DESIGN.webgpu-cuda.md 7.2): softmax, RMSNorm, SiLU, AdamW, RoPE. Browser only.
//   AiChatGpuOpRun.OP_SHAPES                     -> { softmax: [[rows, cols]], rmsnorm: [[T, d]], silu: [[T, n]], rope: [[T, H, hd]], adamw: [[n]] }   the 0.6B-typical sizes
//   AiChatGpuOpRun.run({ reps, warm, onProgress, signal }) -> Promise<rows[]>   rows in the benchmark record format: { op, shape, id, stats, valid, relErr, layer, note }
// Candidates: 'cudaweb' (the trainer's own layer path: T1 WGSL, else T3 WebGL2, else cpu-js; the row's layer says which one ran) and, where a graph exists, 'ort-webgpu' / 'ort-wasm' (the same formula as one ONNX graph, see graphs below). RoPE has no ORT graph yet (it needs slicing the builder lacks), so it is cudaweb only.
// Validity: the error against the CPU reference (AiChatGpuNn.*Ref, float64), relative to the output's scale, must be below 1e-3 (float32 kernels); an invalid candidate is recorded and never chosen.
(function (root, factory) {
  var api = factory(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
  if (typeof module === 'object' && module.exports) { module.exports = api; } else { root.AiChatGpuOpRun = api; }
}(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';
  var OP_SHAPES = { softmax: [[512, 1024], [32, 1024]], rmsnorm: [[512, 1024], [32, 1024]], silu: [[512, 3072]], rope: [[512, 16, 64]], adamw: [[1048576]] };
  var EPS = 1e-6, LR = 1e-3, B1 = 0.9, B2 = 0.999, ADAM_EPS = 1e-8, WD = 0.01, STEP = 7;   // fixed hyper-parameters: the timing does not depend on them, the reference uses the same ones

  function rng(seed) { var s = seed >>> 0 || 1; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; }; }
  function now() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
  function sleep0() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function fill(n, seed) { var r = rng(seed), a = new Float32Array(n); for (var i = 0; i < n; i++) { a[i] = r(); } return a; }
  function fillPos(n, seed) { var r = rng(seed), a = new Float32Array(n); for (var i = 0; i < n; i++) { a[i] = Math.abs(r()) + 0.01; } return a; }   // v of AdamW must be >= 0
  // error relative to the output's scale: max |out - ref| / max |ref|. An element-wise relative error is ill-conditioned where the reference is near zero (rotations cross zero often), so it is not used. A missing or non-finite output is infinitely wrong.
  function relErr(out, ref) {
    if (out.length !== ref.length) { return Infinity; }
    var dif = 0, scale = 0;
    for (var i = 0; i < ref.length; i++) { if (!isFinite(out[i])) { return Infinity; } dif = Math.max(dif, Math.abs(out[i] - ref[i])); scale = Math.max(scale, Math.abs(ref[i])); }
    return dif / Math.max(1e-6, scale);
  }
  function stats(samples) { return root.AiChatGpuBench.stats(samples); }
  function checkAbort(signal) { return function (v) { if (signal && signal.aborted) { var e = new Error('cancelled'); e.cancelled = true; throw e; } return v; }; }

  // ---- the ORT graphs (the same formulas as the CPU reference; G is FaOnnxGrad.G from studio/onnx_grad_core.js) ----
  function graphSoftmax(R, C) { return function (GR) { var g = new GR.G(), x = g.input('x', [R, C]); g.output(g.softmax(x, -1)); return { g: g }; }; }
  function graphSilu(T, n) { return function (GR) { var g = new GR.G(), x = g.input('x', [T, n]); g.output(g.mul(x, g.sigmoid(x))); return { g: g }; }; }
  // eps is a rank-0 input (not baked in), so the graph is valid for any eps the trainer passes (NN.ortInputs builds the feeds)
  function graphRmsnorm(T, d) {
    return function (GR) {
      var g = new GR.G(), x = g.input('x', [T, d]), w = g.input('g', [d]), eps = g.input('eps', []);
      var mean = g.reduceMean(g.mul(x, x), [1], true), inv = g.recip(g.sqrt(g.add(mean, eps)));
      g.output(g.mul(g.mul(x, inv), w));
      return { g: g };
    };
  }
  // AdamW with decoupled decay. Every hyper-parameter is a rank-0 input (b1, b2, lr, wd, eps, and the step's bias corrections c1 = 1 - b1^t, c2 = 1 - b2^t), so one graph serves every step; outputs p, m, v
  function graphAdamw(n) {
    return function (GR) {
      var g = new GR.G(), p = g.input('p', [n]), gr = g.input('g', [n]), m = g.input('m', [n]), v = g.input('v', [n]);
      var b1 = g.input('b1', []), b2 = g.input('b2', []), c1 = g.input('c1', []), c2 = g.input('c2', []), lr = g.input('lr', []), wd = g.input('wd', []), eps = g.input('eps', []);
      var one = g.scalar(1);
      var m2 = g.add(g.mul(b1, m), g.mul(g.sub(one, b1), gr));
      var v2 = g.add(g.mul(b2, v), g.mul(g.sub(one, b2), g.mul(gr, gr)));
      var step = g.div(g.div(m2, c1), g.add(g.sqrt(g.div(v2, c2)), eps));
      var p2 = g.sub(g.sub(p, g.mul(g.mul(lr, wd), p)), g.mul(lr, step));
      g.output(p2); g.output(m2); g.output(v2);
      return { g: g };
    };
  }
  // the ORT graph of one trainer op and shape, for the trainer routing (ai_chat_gpu.js): { key, build } where key is the session cache key. null for ops without a graph (rope).
  function ortGraph(op, dims) {
    var label = dims.join('×');
    if (op === 'softmax') { return { key: 'softmax ' + label, build: graphSoftmax(dims[0], dims[1]) }; }
    if (op === 'rmsnorm') { return { key: 'rmsnorm ' + label, build: graphRmsnorm(dims[0], dims[1]) }; }
    if (op === 'silu') { return { key: 'silu ' + label, build: graphSilu(dims[0], dims[1]) }; }
    if (op === 'adamw') { return { key: 'adamw ' + label, build: graphAdamw(dims[0]) }; }
    return null;
  }

  // ---- the cudaweb candidate: the trainer's own ops, with the layer each call actually used ----
  function makeCudaweb(NN, navigator) {
    var ops = NN.trainerOps({ navigator: navigator });
    return {
      softmax: function (x, R, C) { return ops.softmax(x, R, C).then(function (r) { return { out: r, layer: ops.stats.last.layer }; }); },
      rmsnorm: function (x, g, T, d) { return ops.rmsnorm(x, g, T, d, EPS).then(function (r) { return { out: r, layer: ops.stats.last.layer }; }); },
      silu: function (x) { return ops.silu(x).then(function (r) { return { out: r, layer: ops.stats.last.layer }; }); },
      rope: function (x, T, H, hd) { return ops.rope(x, T, H, hd, 1).then(function (r) { return { out: r, layer: ops.stats.last.layer }; }); },
      adamw: function (p, g, m, v) { return ops.adamw(p, g, m, v, STEP, LR, B1, B2, ADAM_EPS, WD).then(function (r) { return { out: r, layer: ops.stats.last.layer }; }); }
    };
  }
  // flatten an output that may be an array, a typed array, or { p, m, v }
  function flat(out) { if (out && typeof out === 'object' && !ArrayBuffer.isView(out) && !Array.isArray(out)) { return Object.keys(out).map(function (k) { return Float64Array.from(out[k]); }); } return [Float64Array.from(out)]; }

  // one (op, shape): the inputs, the reference, and per candidate a call, a check and the timed samples
  function caseOf(op, sh) {
    var label = sh.join('×');
    if (op === 'softmax') { var R = sh[0], C = sh[1], x = fill(R * C, R * 31 + C); return { label: label, inputs: [x], ref: function () { return [root.AiChatGpuNn.softmaxRef(x, R, C)]; }, cw: function (c) { return c.softmax(x, R, C); }, ort: { backendKey: 'softmax ' + label, build: graphSoftmax(R, C), feeds: function () { return root.AiChatGpuNn.ortInputs('softmax', { x: x, rows: R, cols: C }); } } }; }
    if (op === 'rmsnorm') { var T = sh[0], d = sh[1], xr = fill(T * d, T * 17 + d), gw = fill(d, 5 + d); return { label: label, ref: function () { return [root.AiChatGpuNn.rmsnormRef(xr, gw, T, d, EPS)]; }, cw: function (c) { return c.rmsnorm(xr, gw, T, d); }, ort: { backendKey: 'rmsnorm ' + label, build: graphRmsnorm(T, d), feeds: function () { return root.AiChatGpuNn.ortInputs('rmsnorm', { x: xr, g: gw, T: T, d: d, eps: EPS }); } } }; }
    if (op === 'silu') { var Ts = sh[0], ns = sh[1], xs = fill(Ts * ns, Ts + ns); return { label: label, ref: function () { return [root.AiChatGpuNn.siluRef(xs)]; }, cw: function (c) { return c.silu(xs); }, ort: { backendKey: 'silu ' + label, build: graphSilu(Ts, ns), feeds: function () { return root.AiChatGpuNn.ortInputs('silu', { x: xs, T: Ts, n: ns }); } } }; }
    if (op === 'rope') { var Tr = sh[0], H = sh[1], hd = sh[2], xp = fill(Tr * H * hd, Tr + H * hd); return { label: label, ref: function () { return [root.AiChatGpuNn.ropeRef(xp, Tr, H, hd, 1)]; }, cw: function (c) { return c.rope(xp, Tr, H, hd); }, ort: null }; }
    if (op === 'adamw') { var na = sh[0], pa = fill(na, 3), ga = fill(na, 4), ma = fill(na, 5), va = fillPos(na, 6);
      return { label: label, ref: function () { var r = root.AiChatGpuNn.adamwRef(pa, ga, ma, va, STEP, LR, B1, B2, ADAM_EPS, WD); return [r.p, r.m, r.v]; }, cw: function (c) { return c.adamw(pa, ga, ma, va); }, ort: { backendKey: 'adamw ' + label, build: graphAdamw(na), feeds: function () { return root.AiChatGpuNn.ortInputs('adamw', { p: pa, g: ga, m: ma, v: va, n: na, t: STEP, lr: LR, b1: B1, b2: B2, eps: ADAM_EPS, wd: WD }); } } }; }
    throw new Error('no op runner for ' + op);
  }

  // one candidate of one case: returns { samples, valid, relErr, layer }; a failing candidate returns an error instead
  function timeCandidate(id, c, reps, warm, signal, call) {
    var samples = [], lastOut = null, layer = id;
    function once() { return call().then(function (r) { lastOut = r.out; if (r.layer) { layer = r.layer; } return r; }); }
    var chain = Promise.resolve().then(once).then(checkAbort(signal));
    for (var w = 0; w < warm; w++) { chain = chain.then(function () { return once(); }).then(sleep0).then(checkAbort(signal)); }
    for (var i = 0; i < reps; i++) { chain = chain.then(function () { var t0 = now(); return once().then(function () { samples.push(now() - t0); }); }).then(sleep0).then(checkAbort(signal)); }
    return chain.then(function () { return { samples: samples, out: lastOut, layer: layer }; });
  }

  function run(opts) {
    var o = opts || {}, reps = o.reps || 20, warm = o.warm === undefined ? 3 : o.warm, prog = o.onProgress || function () {}, rows = [];
    var NN = root.AiChatGpuNn, B = root.AiChatGpuBench, BR = root.AiChatGpuBenchRun;
    if (!NN || !B || !BR) { return Promise.reject(new Error('the trainer kernels or the benchmark runner are not loaded')); }
    var cw = makeCudaweb(NN, root.navigator), ops = Object.keys(OP_SHAPES), jobs = [];
    ops.forEach(function (op) { OP_SHAPES[op].forEach(function (sh) { jobs.push({ op: op, sh: sh }); }); });
    var chain = Promise.resolve();
    jobs.forEach(function (j) {
      chain = chain.then(checkAbort(o.signal)).then(function () {
        var cs = caseOf(j.op, j.sh), ref = cs.ref();
        var cands = [{ id: 'cudaweb', call: function () { return cs.cw(cw); } }];
        var ortOk = cs.ort && root.navigator && root.navigator.gpu;   // the ORT graph exists for this op
        if (cs.ort) { cands.push({ id: 'ort-wasm', ort: 'wasm' }); if (ortOk) { cands.push({ id: 'ort-webgpu', ort: 'webgpu' }); } }
        var inner = Promise.resolve();
        cands.forEach(function (cand) {
          inner = inner.then(checkAbort(o.signal)).then(function () {
            prog(cs.label + ' ' + j.op + ' ' + cand.id);
            var call = cand.id === 'cudaweb' ? cand.call : function () {
              return BR.ortSession(cand.id, cs.ort.backendKey, cs.ort.build).then(function (run1) { return run1(cs.ort.feeds()).then(function (outs) { return { out: outs.length === 1 ? outs[0] : { p: outs[0], m: outs[1], v: outs[2] }, layer: cand.id }; }); });
            };
            return timeCandidate(cand.id, cand, reps, warm, o.signal, call).then(function (t) {
              var refs = ref.map(function (r) { return Float64Array.from(r); }), outs = flat(t.out), err = 0;
              refs.forEach(function (r, i) { var e = relErr(outs[i] || [], r); if (e > err) { err = e; } });
              var st = stats(t.samples);
              rows.push({ op: j.op, shape: cs.label, id: cand.id, stats: st, valid: err < 1e-3 && st.n >= reps, relErr: err, layer: t.layer, note: 'whole call (upload + compute + readback); the layer is the one that ran' });
            }, function (err) {
              if (err && err.cancelled) { throw err; }
              rows.push({ op: j.op, shape: cs.label, id: cand.id, stats: stats([]), valid: false, error: String((err && err.message) || err), layer: cand.id });
            });
          }).then(sleep0);
        });
        return inner;
      });
    });
    return chain.then(checkAbort(o.signal)).then(function () { return rows; });
  }

  return { OP_SHAPES: OP_SHAPES, run: run, caseOf: caseOf, ortGraph: ortGraph, flat: flat, relErr: relErr };
}));
