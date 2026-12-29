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
    { name: 'attn-out-residual', ops: ['kv', 'gemm', 'residual'], note: 'o-proj+residual add；里程碑 4 coverage 量測發現的唯一未蓋 op' },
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

  // kernel guard（merged LoRA 里程碑 2）：profile v2 起 decode/prefill 各帶
  // kernel/modelFile/modelSha256（預設 merged）與 fallbackKernel/…（base）。
  // 這支是純函式、不碰 fs：caller 以 opt.kernelCheck(candidate) 回報實檔狀態，
  // 回 true（已驗）/ false|null（缺檔）/ {exists, sha256}。merged 缺檔或
  // hash 不符就選 fallback 並標 kernelFallback+reason 供計數；fallback 也
  // 不可用時 kernel=null + kernelUnavailable，caller 不得載入、退 generic。
  // 沒給 kernelCheck 時回傳 merged 但 kernelVerified=false——載入前必須重驗
  // sha256（profile kernel.guard 規格），不假裝驗過。舊 profile（v1，無
  // kernel 欄位）kernel=null、行為與先前相同。
  function checkKernelCandidate(checker, cand) {
    if (!checker) return { verified: false, ok: true, reason: null };
    let r;
    try { r = checker({ kernel: cand.kernel, modelFile: cand.modelFile, sha256: cand.sha256 }); }
    catch (e) { return { verified: true, ok: false, reason: 'missing' }; }
    if (r === true) return { verified: true, ok: true, reason: null };
    if (!r) return { verified: true, ok: false, reason: 'missing' };
    if (r.exists === false || r.ok === false) return { verified: true, ok: false, reason: 'missing' };
    const got = String(r.sha256 || r.hash || '').toLowerCase();
    if (got && cand.sha256 && got !== String(cand.sha256).toLowerCase()) {
      return { verified: true, ok: false, reason: 'hash-mismatch' };
    }
    return { verified: true, ok: true, reason: null };
  }

  function resolveKernel(profile, cfg, opt) {
    const o = opt || {};
    const checker = o.kernelCheck || o.verifyKernel || o.checkKernel || null;
    const fbProfile = (profile.kernel && profile.kernel.fallback) || {};
    const primary = {
      kernel: cfg.kernel || null,
      modelFile: cfg.modelFile || null,
      sha256: cfg.modelSha256 || null,
    };
    const fallback = {
      kernel: cfg.fallbackKernel || fbProfile.kernel || null,
      modelFile: cfg.fallbackModelFile || fbProfile.modelFile || null,
      sha256: cfg.fallbackModelSha256 || fbProfile.sha256 || null,
    };
    const base = {
      fallbackKernel: fallback.kernel,
      fallbackModelFile: fallback.modelFile,
      fallbackModelSha256: fallback.sha256,
      kernelFallback: false, kernelFallbackReason: null,
      kernelUnavailable: false, kernelVerified: false,
    };
    if (!primary.kernel && !primary.modelFile) {
      return Object.assign(base, { kernel: null, modelFile: null, modelSha256: null });
    }
    const chk = checkKernelCandidate(checker, primary);
    if (chk.ok) {
      return Object.assign(base, {
        kernel: primary.kernel, modelFile: primary.modelFile,
        modelSha256: primary.sha256, kernelVerified: chk.verified,
      });
    }
    // primary 不可用 -> fallback（quant 與 primary 同規格，profile 生成端保證）
    if (!fallback.kernel && !fallback.modelFile) {
      return Object.assign(base, {
        kernel: null, modelFile: null, modelSha256: null,
        kernelFallback: true, kernelFallbackReason: chk.reason,
        kernelUnavailable: true, kernelVerified: true,
      });
    }
    const fchk = checkKernelCandidate(checker, fallback);
    if (!fchk.ok) {
      return Object.assign(base, {
        kernel: null, modelFile: null, modelSha256: null,
        kernelFallback: true, kernelFallbackReason: chk.reason,
        kernelUnavailable: true, kernelVerified: true,
      });
    }
    return Object.assign(base, {
      kernel: fallback.kernel, modelFile: fallback.modelFile,
      modelSha256: fallback.sha256,
      kernelFallback: true, kernelFallbackReason: chk.reason,
      kernelVerified: fchk.verified,
    });
  }

  // 從量測產生的 per-machine profile（profile_gen.py 產出，見 DESIGN 文件）
  // 依 shape 選設定：phase 決定 quant/ubatch/kernel，depth 決定 flash-attn 開關。
  // guard：profile 缺欄位或 threads 超過 threadCap 就回 null（caller 退 generic 預設），
  // 不猜、不硬套別台機器的數字。opt.kernelCheck 見 resolveKernel 上方說明。
  function selectProfileForShape(profile, shape, opt) {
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
    const kern = resolveKernel(p, cfg, opt);
    return Object.assign({
      phase, depth,
      quant: cfg.quant,
      threads: cfg.threads || null,
      ubatch: cfg.ubatch || null,
      cpuMask: cfg.cpuMask || null,
      cpuStrict: cfg.cpuStrict == null ? null : cfg.cpuStrict,
      poll: cfg.poll == null ? null : cfg.poll,
      fa: fa == null ? null : fa,
      prio: p.prio == null ? null : p.prio,
      reason: 'profile v' + (p.version || '?') + ' ' + phase + ' depth=' + depth
        + (kern.kernel ? ' kernel=' + kern.kernel : '')
        + (kern.kernelFallback ? ' fallback:' + kern.kernelFallbackReason : ''),
    }, kern);
  }

  // ---- observe 記帳（里程碑 4：只記帳，不改行為）--------------------------
  // decoder 一層的 op 模板（Qwen3 形狀）：norm→qkv→rope→attention→kv→o→residual→
  // norm→gate/up→silu→down→residual，最後 final norm→lm_head→sampler。
  // layers 由 caller 從 model config 給（Qwen3-0.6B GGUF block_count=28），不寫死。
  function decoderOps(layers) {
    const n = Math.max(0, Math.floor(Number(layers) || 0));
    const layer = ['rmsnorm', 'gemm', 'rope', 'attention', 'kv', 'gemm', 'residual',
      'rmsnorm', 'gemm', 'silu_mul', 'gemm', 'residual'];
    const ops = [];
    for (let i = 0; i < n; i++) ops.push.apply(ops, layer);
    ops.push('rmsnorm', 'gemm', 'sampler');
    return ops;
  }

  // 有界記帳：shape 條目上限 maxShapes（預設 128），超過只計 overflow 不再長大，
  // 與 specialize cache 同一個「總量有界」紀律。flag observe 關閉時 record 是 no-op；
  // idiom 關閉時只記 shape/時間，不做 match。sample: {tokens, sec} 皆可省略。
  function createObserver(opt) {
    const o = opt || {};
    const flags = normalizeFlags(o.flags);
    const maxShapes = Math.max(1, o.maxShapes || 128);
    const registry = createIdiomRegistry(o.idioms);
    const shapes = new Map(); // key -> entry
    let overflow = 0, records = 0;
    return {
      record(shape, opSeq, sample) {
        const key = hotShapeKey(shape);
        if (!flags.observe) return { key, disabled: true };
        let e = shapes.get(key);
        if (!e) {
          if (shapes.size >= maxShapes) { overflow++; return { key, overflow: true }; }
          e = { key, count: 0, tokens: 0, sec: 0, coveredOps: 0, totalOps: 0, idiomHits: {} };
          shapes.set(key, e);
        }
        records++;
        e.count++;
        const s = sample || {};
        if (isFinite(s.tokens) && s.tokens > 0) e.tokens += s.tokens;
        if (isFinite(s.sec) && s.sec > 0) e.sec += s.sec;
        let coverage = 0, hits = 0;
        if (flags.idiom && opSeq && opSeq.length) {
          // opSeq 視為 immutable template：同一參考重用 match 結果，
          // 每 token 記帳不必重掃 339 個 op（實測全掃約 18.6 µs、快取後近 shape-only）。
          if (e._opsRef !== opSeq) {
            const m = registry.match(opSeq);
            const byName = {};
            for (const h of m.hits) byName[h.idiom] = (byName[h.idiom] || 0) + 1;
            e._opsRef = opSeq;
            e._match = { coverage: m.coverage, covered: m.coveredCount, total: m.totalOps, hits: m.hits.length, byName };
          }
          coverage = e._match.coverage; hits = e._match.hits;
          e.coveredOps += e._match.covered;
          e.totalOps += e._match.total;
          for (const k of Object.keys(e._match.byName)) e.idiomHits[k] = (e.idiomHits[k] || 0) + e._match.byName[k];
        }
        return { key, count: e.count, coverage, hits };
      },
      snapshot() {
        const list = Array.from(shapes.values()).map((e) => ({
          key: e.key, count: e.count, tokens: e.tokens, sec: e.sec,
          secPerToken: e.tokens ? e.sec / e.tokens : null,
          coverage: e.totalOps ? e.coveredOps / e.totalOps : 0,
          coveredOps: e.coveredOps, totalOps: e.totalOps,
          idiomHits: Object.assign({}, e.idiomHits),
        })).sort((a, b) => (b.sec - a.sec) || (b.count - a.count));
        const idiomTotals = {};
        let coveredOps = 0, totalOps = 0;
        for (const e of list) {
          coveredOps += e.coveredOps; totalOps += e.totalOps;
          for (const k of Object.keys(e.idiomHits)) idiomTotals[k] = (idiomTotals[k] || 0) + e.idiomHits[k];
        }
        return {
          records, overflow, shapeCount: list.length, maxShapes,
          coverage: totalOps ? coveredOps / totalOps : 0,
          coveredOps, totalOps, idiomTotals, shapes: list,
        };
      },
    };
  }

  // ---- runtime：把上面串起來，flag 控制，counters 記帳 ---------------------
  function createRuntime(opt) {
    const o = opt || {};
    const flags = normalizeFlags(o.flags);
    const registry = createIdiomRegistry(o.idioms);
    const cache = createBoundedCache(o.cache || { maxBytes: 64 * 1024 * 1024, maxEntries: 256 });
    const tier = createTierPolicy(o.tier || {});
    const observer = createObserver({ flags, maxShapes: o.maxShapes, idioms: o.idioms });
    const counters = {
      observed: 0, idiomHits: 0, specializedRuns: 0, genericRuns: 0,
      guardFallbacks: 0, verifyFallbacks: 0, compileCount: 0,
      kernelSelections: 0, kernelFallbacks: 0,
      kernelMissing: 0, kernelHashMismatch: 0, kernelUnavailable: 0,
    };

    return {
      flags,
      counters: () => Object.assign({}, counters),
      cacheStats: () => cache.stats(),

      // 觀察一個 hot shape；回傳是否已 hot、idiom coverage。只記帳，不改行為：
      // sample {tokens, sec} 供 snapshot 算 sec/token，省略亦可。
      observe(shape, opSeq, sample) {
        const key = hotShapeKey(shape);
        if (!flags.observe) return { key, hot: false, coverage: 0, disabled: true };
        counters.observed++;
        const t = tier.observe(key);
        const rec = observer.record(shape, opSeq, sample);
counters.idiomHits += rec.hits || 0;
        return { key, hot: t.hot, count: t.count, coverage: rec.coverage || 0, overflow: !!rec.overflow };
      },

      observerSnapshot: () => observer.snapshot(),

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

      selectProfileForShape(profile, shape, opt2) {
        if (!flags.profileSelect) return null;
        const sel = selectProfileForShape(profile, shape, opt2);
        if (sel && (sel.kernel || sel.kernelFallback)) {
          counters.kernelSelections++;
          if (sel.kernelFallback) {
            counters.kernelFallbacks++;
            if (sel.kernelFallbackReason === 'hash-mismatch') counters.kernelHashMismatch++;
            else counters.kernelMissing++;
          }
          if (sel.kernelUnavailable) counters.kernelUnavailable++;
        }
        return sel;
      },
    };
  }

  return {
    DEFAULT_FLAGS, normalizeFlags,
    shapeBucket, phaseOf, hotShapeKey,
    normalizeOp, BUILTIN_IDIOMS, createIdiomRegistry,
    createBoundedCache, compareLogits, createTierPolicy,
    planDispatch, shouldMaterialize, pickProfile, selectProfileForShape, resolveKernel,
    decoderOps, createObserver,
    createRuntime,
  };
});
