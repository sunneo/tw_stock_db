// §2.737 編譯 churn 修復測試：同步編譯預算閘、容量部分淘汰（不全清、
// 不耗 compileCount 黑名單額度）、累計編譯量 counters、tcache fresh Module
// 回寫 rec.mod（命中免同步重編）、meta.guestBytes 膨脹倍率。
// node renderer/src/winewasm/x86_jit_compile_budget_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const MEM = 1 << 20, PROG = 0x1000;

// ---- 1) 編譯預算閘：窗口花滿後延後，不計 compileCount、不黑名單 ----
{
  let calls = 0;
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 2, deferThreshold: 10,
    compileBudgetMs: 5, compileBudgetWindowMs: 10000,
    jitFactory: () => { calls++; const t = Date.now(); while (Date.now() - t < 8) { /* 第一份超支記帳 */ }
      const fn = () => X.HALT; fn.wasmBytes = 100; fn.guestBytes = 10; return fn; } });
  cpu.hits.set(0x2000, 100); cpu.hits.set(0x3000, 100);
  cpu.tryCompile(0x2000);                       // 第一份永遠放行（保進度）
  assert.ok(cpu.blocks.get(0x2000), '第一份編譯放行');
  cpu.tryCompile(0x3000);                       // 窗口已花 >=5ms → 延後
  assert.strictEqual(calls, 1, '超預算不呼叫 factory');
  assert.ok(!cpu.blocks.has(0x3000), '延後不佔 blocks');
  assert.strictEqual(cpu.deferUntil.get(0x3000), 116, 'deferUntil=hits+16（tier baseline 還原條件 du>n）');
  assert.ok(!cpu.compileCount.get(0x3000), '延後不計 compileCount');
  assert.ok(!(cpu.badEips && cpu.badEips.has(0x3000)), '延後不黑名單');
  assert.strictEqual(cpu.stats.compileBudgetDeferred, 1, 'budgetDeferred counter');
  assert.ok(cpu.stats.compileMaxMs >= 8, 'compileMaxMs peak=' + cpu.stats.compileMaxMs);
  assert.ok(cpu.stats.compileWindowMaxMs >= cpu.stats.compileMaxMs, 'compileWindowMaxMs peak=' + cpu.stats.compileWindowMaxMs);
  assert.strictEqual(cpu.stats.compiledBytes, 100, 'compiledBytes 累計');
  assert.strictEqual(cpu.stats.compiledGuestBytes, 10, 'compiledGuestBytes 累計');
  cpu._compileWindowStart -= 20000;             // 窗口過期 → 放行
  cpu.tryCompile(0x3000);
  assert.ok(cpu.blocks.get(0x3000), '新窗口放行編譯');
  console.log('budget gate ok, deferred', cpu.stats.compileBudgetDeferred);
}

// ---- 2) 容量淘汰：部分淘汰最舊、不全清、hits 保留、重編不進黑名單 ----
{
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 2, deferThreshold: 10,
    maxCompiled: 8, maxCompilesPerEip: 4, chain: false,
    jitFactory: () => { const fn = () => X.HALT; fn.wasmBytes = 100; fn.guestBytes = 10; return fn; } });
  const eips = [];
  for (let i = 0; i < 8; i++) { const e = 0x2000 + i * 0x100; eips.push(e); cpu.hits.set(e, 50); cpu.tryCompile(e); }
  assert.strictEqual(cpu.blocks.size, 8, '填滿 maxCompiled');
  const hot = eips[0];
  cpu.blocks.get(hot).tierBaseline = true; cpu.hits.set(hot, 10);   // 即將升級的 baseline 受保護
  cpu.hits.set(0x9000, 50); cpu.tryCompile(0x9000);                  // 觸發容量淘汰
  assert.ok(cpu.blocks.size <= 8, '淘汰後有界 size=' + cpu.blocks.size);
  assert.ok(cpu.blocks.get(hot), '即將升級 baseline 不被淘汰');
  assert.ok(!cpu.blocks.has(eips[1]), '最舊非保護 entry 被淘汰');
  assert.ok(!cpu.stats.flushes, '不全清 flushes=' + cpu.stats.flushes);
  assert.ok(cpu.stats.capacityEvicted >= 2, 'capacityEvicted=' + cpu.stats.capacityEvicted);
  assert.strictEqual(cpu.hits.get(eips[1]), 50, '被淘汰 entry hits 保留（立即有資格重編）');
  assert.strictEqual(cpu.compileCount.get(eips[1]), 0, '容量淘汰退 compileCount');
  // 反覆淘汰/重編 20 輪（舊全清行為 2 輪就黑名單）：永不黑名單、永遠編得回來
  for (let r = 0; r < 20; r++) {
    for (const e of eips) if (!cpu.blocks.has(e)) cpu.tryCompile(e);
    for (let i = 0; i < 4; i++) { const e = 0xa000 + r * 0x1000 + i * 0x100; cpu.hits.set(e, 50); cpu.tryCompile(e); }
  }
  assert.ok(!(cpu.badEips && eips.some((e) => cpu.badEips.has(e))), '反覆淘汰不黑名單');
  assert.ok(cpu.stats.recompiled >= 1, 'recompiled counter=' + cpu.stats.recompiled);
  console.log('capacity evict ok, evicted', cpu.stats.capacityEvicted,
    'compiled', cpu.stats.compiled, 'recompiled', cpu.stats.recompiled,
    'compiledBytes', cpu.stats.compiledBytes, 'guestBytes', cpu.stats.compiledGuestBytes);
}

// ---- 3) 真 factory：guestBytes meta + tcache fresh Module 回寫 rec ----
{
  const store = new Map();
  const tc = {   // 模擬 tcache_store：put 複製欄位進 rec、get 回 rec 本體
    get(k) { return store.get(k) || null; },
    put(k, ent) { store.set(k, { bytes: ent.bytes, escRecs: ent.escRecs, reexec: ent.reexec }); },
  };
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  cpu.translationCache = tc;
  new Uint8Array(cpu.buf).set([0x83, 0xc0, 0x01, 0xc3], PROG);   // add eax,1; ret
  const fn1 = J.makeFactory()(cpu, PROG);
  assert.ok(fn1.wasmBytes > 0 && fn1.guestBytes >= 4, 'meta bytes wasm=' + fn1.wasmBytes + ' guest=' + fn1.guestBytes);
  const rec = [...store.values()][0];
  assert.ok(rec && rec.mod instanceof WebAssembly.Module, 'fresh Module 已回寫 tcache rec.mod');
  const fn2 = J.makeFactory()(cpu, PROG);   // 第二次：tcache hit + cachedMod，免同步 Module
  assert.ok(fn2, '第二次編譯成功');
  assert.ok((cpu.stats.modCacheHits || 0) >= 1, 'modCacheHits=' + cpu.stats.modCacheHits);
  console.log('tcache mod ok, wasmBytes', fn1.wasmBytes, 'guestBytes', fn1.guestBytes,
    'inflation x' + (fn1.wasmBytes / fn1.guestBytes).toFixed(1), 'modCacheHits', cpu.stats.modCacheHits);
}
console.log('x86_jit_compile_budget_test: ok');
