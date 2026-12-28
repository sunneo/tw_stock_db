/* inference_idiom.js — offline inference 的 idiom pattern（純函式，UMD：node 可測，瀏覽器掛 self.FaInferenceIdiom）。
 *
 * 想法（2026-12-28）：Wine-on-wasm 的優化 pattern 搬到 offline inference。
 * 矩陣相乘像一台超慢超大的 VM：weights 是塞不進 cache 的 bytecode，activation 是 registers，
 * KV cache 是 heap，sampler 是 syscall，decode 是 interpreter loop 每 token 重串流整份程式。
 * Wine 那邊 guest 是未知 x86 binary，只能 heuristic 猜 idiom；inference 的 graph 與 shape
 * 大多事先已知，idiom recognition 可以做成精確的 pattern matching + shape specialization。
 *
 * Pattern 本體（每個概念一個 flag，預設全關；關閉時不改變既有行為）：
 *   observe        觀察 hot shape（model × phase × seq bucket × quant × device × thread cap）
 *   idiom          從 op 序列認出固定形狀（norm+qkv+rope、attention+kv、silu mlp、residual+norm、sampler）
 *   specialize     對 hot shape 編譯專門化版本，進有界 cache（byte budget + entry cap，LRU）
 *   batchDispatch  連續可合併的 dispatch 合成少數 submit，readback/sync 是 barrier
 *   lazyMaterialize 不產生沒人需要的 intermediate（lazy dequant / lazy readback 的決策點）
 *   profileSelect  per-machine profile 選 sec/token 最小者，但尊重 thread cap（共用機器不搶滿）
 * 專門化路徑一律 guard + fallback：guard 不過或 differential 驗證不過就退回 generic，並記原因。
 * 驗證用 logits tolerance + argmax 一致，不要求 bit-identical（fused reduction 順序會變）。
 *
 * 這支只做決策與記帳，不碰 GPU、不載模型；接線點（transformers.js / ORT / llama.cpp）在
 * docs/DESIGN.TODO.inference-idiom.md 逐 flag 驗收後再開。
 */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  if (root) root.FaInferenceIdiom = lib;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const DEFAULT_FLAGS = {
    observe: false,
    idiom: false,
    specialize: false,
    batchDispatch: false,
    lazyMaterialize: false,
    profileSelect: false,
  };

  function normalizeFlags(flags) {
    const out = {};
    for (const k of Object.keys(DEFAULT_FLAGS)) out[k] = !!(flags && flags[k]);
    return out;
  }

  // ---- hot shape -----------------------------------------------------------
  // seq 長度分 bucket（2 的冪），避免每個長度編一份專門化版本（cache 爆炸）。
  function shapeBucket(seqLen) {
    const n = Math.max(1, Math.floor(Number(seqLen) || 1));
    let b = 1;
    while (b < n) b *= 2;
    return b;
  }

  function phaseOf(batchTokens) {
    return (Number(batchTokens) || 1) <= 1 ? 'decode' : 'prefill';
  }

  function hotShapeKey(shape) {
    const s = shape || {};
    return [
      s.model || 'unknown',
      s.phase || phaseOf(s.batchTokens),
      'seq' + shapeBucket(s.seqLen),
      s.quant || 'f32',
      s.device || 'cpu',
      't' + (s.threadCap || 0),
    ].join('|');
  }

  // ---- idiom recognition ---------------------------------------------------
  const OP_ALIASES = {
    rms_norm: 'rmsnorm', layer_norm: 'layernorm', norm: 'rmsnorm',
    matmul: 'gemm', mul_mat: 'gemm', linear: 'gemm', gemv: 'gemm',
    rotary: 'rope', rope_apply: 'rope',
    flash_attn: 'attention', sdpa: 'attention', attn: 'attention',
    kv_append: 'kv', kv_cache: 'kv', cache_kv: 'kv',
    silu: 'silu_mul', swiglu: 'silu_mul', gelu_mul: 'silu_mul',
    add_residual: 'residual', residual_add: 'residual',
    top_k: 'sampler', topk: 'sampler', sample: 'sampler', argmax: 'sampler',
  };
  function normalizeOp(op) {
    const s = String(op || '').trim().toLowerCase();
    return OP_ALIASES[s] || s;
  }

  // 內建 idiom：op 子序列形狀。coverage 決定 tuning 順序，不決定做不做（全部先實作）。
  const BUILTIN_IDIOMS = [
    { name: 'norm-qkv-rope', ops: ['rmsnorm', 'gemm', 'rope'], note: 'RMSNorm+QKV projection+RoPE，可 fused 成一個 kernel' },
    { name: 'attention-kv', ops: ['attention', 'kv'], note: 'attention 讀 KV；長 context 時是主段，layout/bucket 優先' },
    { name: 'silu-mlp', ops: ['gemm', 'silu_mul', 'gemm'], note: 'gate/up/down SwiGLU，intermediate 不 materialize' },
    { name: 'residual-norm', ops: ['residual', 'rmsnorm'], note: 'residual add 與下一個 norm 合併，activation 留在 register/cache' },
    { name: 'sampler-tail', ops: ['gemm', 'sampler'], note: 'lm_head+sampler；只讀回 token id，不讀回整份 logits' },
  ];

  function createIdiomRegistry(extra) {
    const idioms = BUILTIN_IDIOMS.slice();
    if (Array.isArray(extra)) {
      for (const it of extra) {
        if (it && it.name && Array.isArray(it.ops) && it.ops.length) {
          idioms.push({ name: String(it.name), ops: it.ops.map(normalizeOp), note: it.note || '' });
        }
      }
    }
    return {
      list: () => idioms.slice(),
      // 在 op 序列裡找每個 idiom 的子序列出現位置，回傳 coverage（被 idiom 蓋住的 op 比例）。
      match(opSeq) {
        const ops = (opSeq || []).map(normalizeOp);
        const covered = new Array(ops.length).fill(false);
        const hits = [];
        for (const idiom of idioms) {
          const pat = idiom.ops;
          for (let i = 0; i + pat.length <= ops.length; i++) {
            let ok = true;
            for (let j = 0; j < pat.length; j++) if (ops[i + j] !== pat[j]) { ok = false; break; }
            if (ok) {
              hits.push({ idiom: idiom.name, at: i, span: pat.length });
              for (let j = 0; j < pat.length; j++) covered[i + j] = true;
            }
          }
        }
        const coveredCount = covered.filter(Boolean).length;
        return {
          hits,
          coverage: ops.length ? coveredCount / ops.length : 0,
          coveredCount,
          totalOps: ops.length,
        };
      },
    };
  }

  // ---- bounded specialization cache ---------------------------------------
  // 有界：byte budget + entry cap，LRU 淘汰。progress 需要分母：
  // boundBytes 是「最差不超過程式總量」的對應物（model bytes 量級），compiledBytes/boundBytes 即進度。
  function createBoundedCache(opt) {
    const o = opt || {};
    const maxBytes = Math.max(0, o.maxBytes || 0);
    const maxEntries = Math.max(0, o.maxEntries || 0);
    const boundBytes = Math.max(0, o.boundBytes || maxBytes);
    const map = new Map(); // key -> {value, bytes}，Map 順序即 LRU 順序
    let bytes = 0;
    const stats = { hits: 0, misses: 0, evictions: 0, rejects: 0 };
    return {
      get(key) {
        const e = map.get(key);
        if (!e) { stats.misses++; return undefined; }
        map.delete(key); map.set(key, e); // touch
        stats.hits++;
        return e.value;
      },
      set(key, value, entryBytes) {
        const b = Math.max(0, entryBytes || 0);
        if ((maxBytes && b > maxBytes) || (maxEntries && maxEntries < 1)) { stats.rejects++; return false; }
        const old = map.get(key);
        if (old) { bytes -= old.bytes; map.delete(key); }
        map.set(key, { value, bytes: b });
        bytes += b;
        while (map.size && ((maxBytes && bytes > maxBytes) || (maxEntries && map.size > maxEntries))) {
          const firstKey = map.keys().next().value;
          if (firstKey === key && map.size === 1) break;
          bytes -= map.get(firstKey).bytes;
          map.delete(firstKey);
          stats.evictions++;
        }
        return map.has(key);
      },
      has: (key) => map.has(key),
      delete(key) {
        const e = map.get(key);
        if (!e) return false;
        bytes -= e.bytes; map.delete(key); return true;
      },
      clear() { map.clear(); bytes = 0; },
      stats() {
        return Object.assign({}, stats, {
          entries: map.size, bytes,
          progress: boundBytes ? Math.min(1, bytes / boundBytes) : 0,
          boundBytes,
        });
      },
    };
  }

  // ---- differential verification ------------------------------------------
  function compareLogits(a, b, tol) {
    const t = tol == null ? 1e-3 : tol;
    if (!a || !b || a.length !== b.length || a.length === 0) {
      return { ok: false, reason: 'shape', maxAbs: Infinity, argmaxMatch: false };
    }
    let maxAbs = 0, argA = 0, argB = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i] - b[i]);
      if (d > maxAbs) maxAbs = d;
      if (a[i] > a[argA]) argA = i;
      if (b[i] > b[argB]) argB = i;
    }
    const argmaxMatch = argA === argB;
    return { ok: maxAbs <= t && argmaxMatch, reason: maxAbs > t ? 'tolerance' : (argmaxMatch ? '' : 'argmax'), maxAbs, argmaxMatch };
  }

  // ---- tiered promotion ----------------------------------------------------
  // observe 計數 → 達門檻 promote 成專門化候選；guard/verify 失敗 demote 並冷卻。
  function createTierPolicy(opt) {
    const o = opt || {};
    const promoteAfter = Math.max(1, o.promoteAfter || 8);
    const cooldown = Math.max(0, o.cooldown || 64);
    const seen = new Map(); // key -> {count, demotedUntil}
    let tick = 0;
    return {
      observe(key) {
        tick++;
        const e = seen.get(key) || { count: 0, demotedUntil: 0 };
        e.count++;
        seen.set(key, e);
        return { count: e.count, hot: e.count >= promoteAfter && tick >= e.demotedUntil };
      },
      demote(key) {
        const e = seen.get(key) || { count: 0, demotedUntil: 0 };
        e.count = 0;
        e.demotedUntil = tick + cooldown;
        seen.set(key, e);
      },
      snapshot() {
        const out = {};
        for (const [k, v] of seen) out[k] = { count: v.count, demotedUntil: v.demotedUntil };
        return out;
      },
    };
  }

  // ---- dispatch batching plan ---------------------------------------------
  const BARRIER_OPS = { readback: 1, sync: 1, present: 1, sampler: 1 };
  function planDispatch(opSeq) {
    const ops = (opSeq || []).map(normalizeOp);
    const submits = [];
    let cur = [];
    for (const op of ops) {
      cur.push(op);
      if (BARRIER_OPS[op]) { submits.push(cur); cur = []; }
    }
    if (cur.length) submits.push(cur);
    return {
      submits,
      submitCount: submits.length,
      opCount: ops.length,
      // 原本逐 op submit 的次數對照（blit batch 101→1 的同一個量法）
      naiveSubmitCount: ops.length,
    };
  }

  // ---- lazy materialize decision ------------------------------------------
  // intermediate 只有在被 readback / 跨 device / 除錯需要時才 materialize。
  function shouldMaterialize(use) {
    const u = use || {};
    if (u.debug) return { materialize: true, reason: 'debug' };
    if (u.readback) return { materialize: true, reason: 'readback' };
    if (u.crossDevice) return { materialize: true, reason: 'cross-device' };
    return { materialize: false, reason: 'lazy' };
  }

  // ---- per-machine profile selection --------------------------------------
  // candidates: [{name, threads, secPerToken, device}]；尊重 threadCap（共用機器、別人的 docker 在跑）。
  function pickProfile(candidates, opt) {
    const o = opt || {};
    const cap = o.threadCap == null ? Infinity : o.threadCap;
    const usable = (candidates || []).filter((c) => c && isFinite(c.secPerToken) && (c.threads || 0) <= cap);
    if (!usable.length) return null;
    usable.sort((a, b) => a.secPerToken - b.secPerToken);
    const best = usable[0];
    return {
      pick: best,
      reason: 'min sec/token within threadCap=' + (cap === Infinity ? 'none' : cap),
      considered: usable.length,
      rejectedByCap: (candidates || []).length - usable.length,
    };
  }

  // 從量測產生的 per-machine profile（profile_gen.py 產出，見 DESIGN 文件）
  // 依 shape 選設定：phase 決定 quant/ubatch，depth 決定 flash-attn 開關。
  // guard：profile 缺欄位或 threads 超過 threadCap 就回 null（caller 退 generic 預設），
  // 不猜、不硬套別台機器的數字。
  function selectProfileForShape(profile, shape) {
    const p = profile || {};
    const s = shape || {};
    const phase = s.phase || phaseOf(s.batchTokens);
    const cfg = phase === 'prefill' ? p.prefill : p.decode;
    if (!cfg || !cfg.quant) return null;
    const cap = p.threadCap == null ? Infinity : p.threadCap;
    if ((cfg.threads || 0) > cap) return null;
    const depth = Math.max(0, Math.floor(Number(s.seqLen) || 0));
    let fa = cfg.fa;
    if (phase !== 'prefill') {
      fa = (cfg.fa0FromDepth != null && depth >= cfg.fa0FromDepth)
        ? 0 : (cfg.faBelowDepth == null ? 1 : cfg.faBelowDepth);
    }
    return {
      phase, depth,
      quant: cfg.quant,
      threads: cfg.threads || null,
      ubatch: cfg.ubatch || null,
      cpuMask: cfg.cpuMask || null,
      cpuStrict: cfg.cpuStrict == null ? null : cfg.cpuStrict,
      poll: cfg.poll == null ? null : cfg.poll,
      fa: fa == null ? null : fa,
      prio: p.prio == null ? null : p.prio,
      reason: 'profile v' + (p.version || '?') + ' ' + phase + ' depth=' + depth,
    };
  }

  // ---- runtime：把上面串起來，flag 控制，counters 記帳 ---------------------
  function createRuntime(opt) {
    const o = opt || {};
    const flags = normalizeFlags(o.flags);
    const registry = createIdiomRegistry(o.idioms);
    const cache = createBoundedCache(o.cache || { maxBytes: 64 * 1024 * 1024, maxEntries: 256 });
    const tier = createTierPolicy(o.tier || {});
    const counters = {
      observed: 0, idiomHits: 0, specializedRuns: 0, genericRuns: 0,
      guardFallbacks: 0, verifyFallbacks: 0, compileCount: 0,
    };

    return {
      flags,
      counters: () => Object.assign({}, counters),
      cacheStats: () => cache.stats(),

      // 觀察一個 hot shape；回傳是否已 hot、idiom coverage。
      observe(shape, opSeq) {
        const key = hotShapeKey(shape);
        if (!flags.observe) return { key, hot: false, coverage: 0, disabled: true };
        counters.observed++;
        const t = tier.observe(key);
        let coverage = 0;
        if (flags.idiom && opSeq) {
          const m = registry.match(opSeq);
          coverage = m.coverage;
          counters.idiomHits += m.hits.length;
        }
        return { key, hot: t.hot, count: t.count, coverage };
      },

      // 執行：專門化路徑（cache 裡有、或 compile 產出）vs generic，guard+verify 把關。
      // job: {shape, guard():bool, compile():{run,bytes}, generic():result,
      //       verify(specializedResult):{ok,reason} | null, verifyEvery}
      run(job) {
        const key = hotShapeKey(job.shape);
        const generic = () => { counters.genericRuns++; return { result: job.generic(), path: 'generic', key }; };
        if (!flags.specialize) return generic();
        if (job.guard && !job.guard()) {
          counters.guardFallbacks++;
          tier.demote(key);
          const g = generic(); g.fallback = 'guard'; return g;
        }
        let entry = cache.get(key);
        if (!entry) {
          if (!job.compile) return generic();
          entry = job.compile();
          counters.compileCount++;
          cache.set(key, entry, entry && entry.bytes);
        }
        const result = entry.run();
        if (job.verify) {
          const v = job.verify(result);
          if (!v || !v.ok) {
            counters.verifyFallbacks++;
            cache.delete(key);
            tier.demote(key);
            const g = generic(); g.fallback = 'verify:' + ((v && v.reason) || 'unknown'); return g;
          }
        }
        counters.specializedRuns++;
        return { result, path: 'specialized', key };
      },

      planDispatch(opSeq) {
        if (!flags.batchDispatch) {
          const ops = (opSeq || []).map(normalizeOp);
          return { submits: ops.map((op) => [op]), submitCount: ops.length, opCount: ops.length, naiveSubmitCount: ops.length, disabled: true };
        }
        return planDispatch(opSeq);
      },

      shouldMaterialize(use) {
        if (!flags.lazyMaterialize) return { materialize: true, reason: 'flag-off' };
        return shouldMaterialize(use);
      },

      pickProfile(candidates, opt2) {
        if (!flags.profileSelect) return null;
        return pickProfile(candidates, opt2);
      },

      selectProfileForShape(profile, shape) {
        if (!flags.profileSelect) return null;
        return selectProfileForShape(profile, shape);
      },
    };
  }

  return {
    DEFAULT_FLAGS, normalizeFlags,
    shapeBucket, phaseOf, hotShapeKey,
    normalizeOp, BUILTIN_IDIOMS, createIdiomRegistry,
    createBoundedCache, compareLogits, createTierPolicy,
    planDispatch, shouldMaterialize, pickProfile, selectProfileForShape,
    createRuntime,
  };
});
