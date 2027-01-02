// AiChatGpuBench -- benchmark-driven backend choice for the page's GPU layer (DESIGN.webgpu-cuda.md 7.2 / 7.3). Pure functions here; the runner that times things in the page is below.
//   AiChatGpuBench.stats(samplesMs)                 -> { n, median, p10, p90, mean, cv }   nearest-rank percentiles; cv = sample sd / mean
//   AiChatGpuBench.decide(current, candidates, opts) -> { backend, switched, reason }       the hysteresis rule (see decide); candidates = [{ id, stats, valid }]
//   AiChatGpuBench.envKey(env)                      -> string                               cache key: browser family + adapter + config (a different machine, adapter or setting never reuses a result; a browser update does not drop one)
//   AiChatGpuBench.fresh(record, now, ttlMs)        -> bool                                 a stored result is valid until the user re-runs the benchmark or restores the defaults: no expiry (BENCH_TTL_MS = 0). A positive ttlMs still expires it (the probe uses its own 1 h TTL, separate on purpose)
//   AiChatGpuBench.DEFAULTS                         -> conservative backend per op when nothing was measured on this machine yet
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.AiChatGpuBench = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MIN_RUNS = 20, MAX_CV = 0.30, SWITCH_GAIN = 0.15, BENCH_TTL_MS = 0;   // 0 = a benchmark result does not expire; only Re-run or Restore default replaces it
  // Before any measurement on this machine every op uses cudaweb (the shipping behaviour). A benchmark result, once it is valid (okIds), is the only thing that changes a choice; no op is picked by a guess.
  var DEFAULTS = { matmul: 'cudaweb', softmax: 'cudaweb', rmsnorm: 'cudaweb', silu: 'cudaweb', rope: 'cudaweb', adamw: 'cudaweb' };

  function stats(samples) {
    var a = (samples || []).filter(function (x) { return typeof x === 'number' && isFinite(x) && x >= 0; }).slice().sort(function (x, y) { return x - y; });
    var n = a.length; if (!n) { return { n: 0, median: null, p10: null, p90: null, mean: null, cv: null }; }
    function pct(p) { return a[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))]; }
    var mean = a.reduce(function (s, x) { return s + x; }, 0) / n;
    var sd = n > 1 ? Math.sqrt(a.reduce(function (s, x) { return s + (x - mean) * (x - mean); }, 0) / (n - 1)) : 0;
    return { n: n, median: pct(0.5), p10: pct(0.1), p90: pct(0.9), mean: mean, cv: mean > 0 ? sd / mean : null };
  }

  // Hysteresis: a candidate replaces the current backend only if (1) it has at least MIN_RUNS valid runs and CV < MAX_CV, and (2) its median is at least SWITCH_GAIN faster than the current one's.
  // A single noisy run never flips the choice. Without a current measurement the best valid candidate wins; with no valid candidate the default stays.
  function decide(current, candidates, opts) {
    var o = opts || {}, def = o.defaultBackend || null;
    var ok = (candidates || []).filter(function (c) { return c && c.valid !== false && c.stats && c.stats.n >= MIN_RUNS && c.stats.cv !== null && c.stats.cv < MAX_CV && c.stats.median > 0; });
    var best = ok.slice().sort(function (x, y) { return x.stats.median - y.stats.median; })[0] || null;
    var cur = (candidates || []).filter(function (c) { return c && c.id === current; })[0] || null;
    var curOk = cur && cur.valid !== false && cur.stats && cur.stats.n >= MIN_RUNS && cur.stats.median > 0;
    if (!best) { return { backend: current || def, switched: false, reason: 'no valid benchmark result on this machine yet (need ' + MIN_RUNS + ' runs with CV < ' + MAX_CV + '); the default is used' }; }
    // a candidate that is clearly faster but too noisy to trust does NOT hand the choice to a slower valid one: the choice stays and the run must be repeated
    var noisy = (candidates || []).filter(function (c) { return c && c.valid !== false && c.stats && c.stats.n > 0 && c.stats.median > 0 && !(c.stats.n >= MIN_RUNS && c.stats.cv !== null && c.stats.cv < MAX_CV) && c.stats.median < best.stats.median * (1 - SWITCH_GAIN); })[0];
    if (noisy) { return { backend: current || def, switched: false, reason: noisy.id + ' measured faster (median ' + noisy.stats.median.toFixed(2) + ' ms) but too noisy (CV ' + Math.round(noisy.stats.cv * 100) + '%); not decided, the current choice stays: run gpu bench --runs 60' }; }
    if (!curOk || !current) { return { backend: best.id, switched: best.id !== current, reason: 'first valid result: ' + best.id + ' median ' + best.stats.median.toFixed(2) + ' ms' }; }
    if (best.id === current) { return { backend: current, switched: false, reason: 'the current backend is the fastest measured (' + best.stats.median.toFixed(2) + ' ms)' }; }
    if (best.stats.median <= cur.stats.median * (1 - SWITCH_GAIN)) { return { backend: best.id, switched: true, reason: best.id + ' is ' + Math.round((1 - best.stats.median / cur.stats.median) * 100) + '% faster than ' + current + ' (threshold ' + Math.round(SWITCH_GAIN * 100) + '%)' }; }
    return { backend: current, switched: false, reason: best.id + ' is faster but not by ' + Math.round(SWITCH_GAIN * 100) + '%; ' + current + ' is kept (hysteresis)' };
  }

  function envKey(env) {
    var e = env || {}, a = e.adapter || {};
    return [e.browser || '', a.vendor || '', a.architecture || '', a.description || '', e.profile || '', e.budgetMB || '', e.adapters || ''].join('|');
  }
  function fresh(record, now, ttlMs) {
    if (!(record && record.at)) { return false; }
    var ttl = ttlMs === undefined || ttlMs === null ? BENCH_TTL_MS : ttlMs;
    return ttl > 0 ? (now - record.at) < ttl : true;
  }

  // the candidate ids of one op and shape that pass the same validity rules as decide(): a valid, enough-run, low-CV, positive-median result. Only these may count as a measured choice.
  function okIds(results, op, shape) {
    return (results || []).filter(function (r) { return r && r.op === op && r.shape === shape && r.valid !== false && r.stats && r.stats.n >= MIN_RUNS && r.stats.cv !== null && r.stats.cv < MAX_CV && r.stats.median > 0; }).map(function (r) { return r.id; });
  }
  return { stats: stats, decide: decide, okIds: okIds, envKey: envKey, fresh: fresh, DEFAULTS: DEFAULTS, MIN_RUNS: MIN_RUNS, MAX_CV: MAX_CV, SWITCH_GAIN: SWITCH_GAIN, BENCH_TTL_MS: BENCH_TTL_MS };
}));
