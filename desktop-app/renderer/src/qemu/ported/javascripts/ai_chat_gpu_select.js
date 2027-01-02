// AiChatGpuSelect -- the page's benchmark-driven backend choice (DESIGN.webgpu-cuda.md 7.3, handoff 9 item 1). Browser only; the pure rules live in AiChatGpuBench.
//   AiChatGpuSelect.ensure()          -> Promise<status>   reads the stored benchmark. Missing, or keyed to another browser / adapter / setting (a stored result never expires by age): the defaults stay in use and ONE background run starts (never blocks, cancellable). Never throws.
//   AiChatGpuSelect.current(op, shape) -> backend id       sync; the choice in memory now (shape-level for matmul, op-level otherwise)
//   AiChatGpuSelect.cancel()          -> void              stops a running background run (between samples; nothing is stored)
//   AiChatGpuSelect.forget()          -> void              restores the defaults in memory and stops a running run (does NOT start one; the caller clears the stored result)
//   AiChatGpuSelect.measured(op, shape) -> backend id | null   ONLY a choice that comes from a stored benchmark for this shape (null for defaults). Routing uses this, so no fresh result means no change.
//   AiChatGpuSelect.status()          -> { source, reason, at, job, progress, error, ops }
// Ops the runner does not measure yet (softmax, rmsnorm, silu, rope, adamw) always report the default with reason 'not measured yet'.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(typeof globalThis !== 'undefined' ? globalThis : {}); } else { root.AiChatGpuSelect = factory(root).create(); }
}(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var OPS = ['matmul', 'softmax', 'rmsnorm', 'silu', 'rope', 'adamw'];

  // create(deps) -- deps are optional and only exist so node tests can inject fakes; the page uses the globals
  function create(deps) {
    var d = deps || {};
    function B() { return d.bench || root.AiChatGpuBench; }
    function R() { return d.run || root.AiChatGpuBenchRun; }
    function now() { return d.now ? d.now() : Date.now(); }

    var picked = null, state = null, job = null;

    function defaultOps(reason) {
      var out = {};
      OPS.forEach(function (op) { out[op] = { backend: B().DEFAULTS[op], shapes: {}, reason: reason || 'default (not measured)' }; });
      return out;
    }
    function reset(reason) {
      picked = defaultOps(reason);
      state = { source: 'default', reason: reason || 'no benchmark result on this machine yet; the default is used', at: null, error: null };
    }
    reset();

    // a stored record (fresh, same key) decides matmul per shape with the hysteresis rule; the other ops keep their default
    function apply(rec) {
      var next = defaultOps('not measured yet (no stored result for this op on this machine)');
      OPS.forEach(function (op) {
        var shapes = {};
        (rec.results || []).forEach(function (r) { if (r.op === op) { shapes[r.shape] = true; } });
        if (!Object.keys(shapes).length) { return; }
        next[op].reason = 'no ' + op + ' result for these shapes';
        Object.keys(shapes).forEach(function (sh) {
          var c = R().choose(rec, op, sh, next[op].backend);
          // only a backend that passed the validity rules is a measured choice; a "not decided, the current stays" default is not
          if (B().okIds(rec.results, op, sh).indexOf(c.backend) >= 0) { next[op].shapes[sh] = c.backend; }
          next[op].reason = c.reason;
        });
      });
      picked = next;
      state = { source: 'bench', reason: 'measured on this machine (' + new Date(rec.at).toISOString() + ')', at: rec.at, error: null };
    }

    function startJob() {
      if (job) { return; }
      var ctl = typeof AbortController === 'function' ? new AbortController() : { signal: { aborted: false }, abort: function () { this.signal.aborted = true; } };
      job = { ctl: ctl, progress: '' };
      R().run({ signal: ctl.signal, onProgress: function (p) { if (job) { job.progress = p; } } }).then(function (rec) {
        apply(rec);
        state.reason = 'measured in the background just now';
      }, function (e) {
        state.error = e && e.cancelled ? 'cancelled' : String((e && e.message) || e);
      }).then(function () { job = null; });
    }

    function status() {
      return { source: state.source, reason: state.reason, at: state.at, error: state.error,
        job: job ? 'running' : 'idle', progress: job ? job.progress : '', ops: JSON.parse(JSON.stringify(picked)) };
    }

    function ensure() {
      // storage missing or cleared: treated as "no stored result" (measure again), never an error
      return Promise.resolve().then(function () { return R().cached().catch(function () { return null; }); }).then(function (rec) {
        if (rec) { apply(rec); } else {
          // missing, or another machine's key: the defaults stay, a fresh run starts in the background
          if (state.source !== 'default' || !picked) { reset('stored result missing, or measured on another browser / adapter / setting; re-measuring in the background'); }
          startJob();
        }
        return status();
      }).catch(function (e) { state.error = String((e && e.message) || e); return status(); });
    }

    function current(op, shape) {
      var p = picked && picked[op];
      if (!p) { return null; }
      return shape && p.shapes[shape] ? p.shapes[shape] : p.backend;
    }

    function measured(op, shape) {
      if (!picked || state.source !== 'bench' || !picked[op]) { return null; }
      return shape && picked[op].shapes[shape] ? picked[op].shapes[shape] : null;
    }
    function cancel() { if (job) { job.ctl.abort(); } }
    // restore the defaults: stops a running run and drops the choice in memory; the caller clears the stored result
    function forget() { cancel(); reset('restored to the defaults by the user'); }

    return { ensure: ensure, current: current, measured: measured, cancel: cancel, forget: forget, status: status };
  }

  return { create: create };
}));
