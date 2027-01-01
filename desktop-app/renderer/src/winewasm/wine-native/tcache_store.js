'use strict';
// §2.216 翻譯快取持久化層：同步 get/put（x86_jit makeFactory 的 cpu.translationCache 介面）
// ＋非同步後端（瀏覽器 IndexedDB／測試 fake／宿主 FAP 檔案經 export-import）。
// 設計：啟動時 preload 現行 TCACHE_VERSION 的條目進記憶體 Map（get 只查 Map，零 await）；
// put 進 Map 後 fire-and-forget 寫後端（pending 佇列可 flush）；LRU 以 Map 插入序維護，
// 超過 maxBytes/maxEntries 淘汰並同步刪後端。正確性不依賴快取：任何後端錯誤都吞掉當 miss。
// §2.300 上限拉到 512MB/32768 條（WinQuake compiled 67-111MB、Diablo 40-63MB，128MB 兩款互擠）；
// 淘汰以遊戲/應用整包為單位：條目帶 app 標籤（put 標目前 app、get 命中 retag 到目前 app，
// 共用 DLL 區塊因此歸目前使用者），超限先整包淘汰其他 app 中保留價值最低者——
// 保留價值＝整包 bytes（學習成本≈重編成本）／(1+距上次使用天數)（再用機率隨時間衰減）；
// 不逐條啃其他遊戲的熱 block（啃一半＝學習成本照付、命中率還掉）。目前 app 自己超限、
// 或無標籤 legacy 條目（無法歸屬）才退回逐條 LRU。
// export/import：整包 bundle（magic FATC1）供宿主存進使用者提供的 FAP／檔案再帶回，
// 版本不符或損壞整包拒絕（不部分匯入）。
// 2026-12-27 總量有界（使用者定調）：編譯/預載/預編最差不應超過程式總量
// （主程式＋實際載入的 DLL＋patches＋Wine PE，宿主以 opts.programBytes 傳入）。
// 因此記憶體 Map、preload 選取、mod 預編三者都以 programBytes 為預算上限
// （512MB/32768 只剩「跨 app 後端總量」上限）；超過預算的目前 app 冷條目在
// preload 時就自後端淘汰，不再全載進 RAM 才逐條啃。preload 先掃 metadata
// （key/app/大小/時間，不 materialize bytes）選熱條目，只 fetch 選中的 bytes：
// 熱批（預設 16MB）先載、其餘選中條目背景限流分批載，未載到的 miss 照常即時
// 編譯 put（正確性不依賴快取）。舊版/其他 app 條目不再把 bytes 讀進來才丟棄。
// 後端 put/delete 改批次（一批一個 IndexedDB transaction），不再每條一個
// transaction 與 preload 讀取、guest 編譯搶事件迴圈。

const MAGIC = 'FATC1';
const RUN_GAP_MS = 5 * 60 * 1000;

function createTcache(opts = {}) {
  const version = opts.version | 0;
  const prefix = 'tc' + version + '-';
  const globalMaxBytes = opts.maxBytes || 512 * 1024 * 1024;   // §2.300 跨 app 後端總量上限
  const globalMaxEntries = opts.maxEntries || 32768;           // §2.300
  // 程式總量預算：宿主傳入時，記憶體/preload/預編都不得超過它（分母）。
  const programBytes = opts.programBytes > 0 ? Math.floor(opts.programBytes) : 0;
  const budgetBytes = programBytes ? Math.min(globalMaxBytes, programBytes * 2) : globalMaxBytes;   // wasm bytes 膨脹約 2x guest code；編譯量界以 scanBytes 計，bytes 預算給膨脹空間避免淘汰抖動
  const maxBytes = budgetBytes;   // 記憶體 Map 上限（stats.maxBytes＝有效預算）
  // 條數預算：每 2KB 程式碼一條已很寬鬆（複合區塊平均遠大於此），下限 1024 條。
  const maxEntries = programBytes
    ? Math.min(globalMaxEntries, Math.max(1024, Math.ceil(programBytes / 2048)))
    : globalMaxEntries;
  const preloadMaxBytes = Math.min(budgetBytes, opts.preloadMaxBytes || 128 * 1024 * 1024);   // Diablo II 一個城鎮場景的翻譯結果就約 130 MB；64 MB 放不下的部分下次啟動要重翻
  const preloadHotBytes = Math.min(preloadMaxBytes, opts.preloadHotBytes || 16 * 1024 * 1024);
  const normApp = (a) => (typeof a === 'string' && a ? a.toLowerCase().slice(0, 128) : null);
  const appId = normApp(opts.appId);   // 目前遊戲/應用（worker_entry 以 exeName 傳入）；null＝未知，退回逐條 LRU
  const backend = opts.backend || null;
  const modPrecompileOn = opts.modPrecompile === true;   // §2.461 背景預編 Module（opt-in，宿主決定）
  const modPrecompileMaxBytes = Math.min(opts.modPrecompileMaxBytes || 64 * 1024 * 1024, budgetBytes);   // 預編亦受程式總量預算約束
  const modPrecompileConcurrency = Math.max(1, opts.modPrecompileConcurrency || 4);
  const now = opts.now || (() => Date.now());
  const yieldFn = opts.yieldFn || (() => new Promise((r) => setTimeout(r, 0)));
  const backgroundDelayMs = opts.backgroundDelayMs == null ? 10 : opts.backgroundDelayMs;
  const evictedKeys = new Set();   // v877 量測：evict 後同 key 再 put 計 rePuts（重編率）；有界 maxEntries，FIFO 丟最舊
  const noteEvicted = (k) => { evictedKeys.add(k); if (evictedKeys.size > maxEntries) evictedKeys.delete(evictedKeys.values().next().value); };
  const map = new Map();   // key -> {bytes, escRecs, reexec, lastUsed, app}；插入序＝LRU 序（舊→新）
  const entryIndex = new Map();   // v878 (app|entry) -> key：同 entry 去重 O(1)；舊版每 put 全表掃描+spread，13.5k 條目時每 put 約 2ms、累計十餘秒
  const idxKey = (app, entry, tier) => (app || '') + '|' + (entry >>> 0) + '|' + (tier || '');   // 快速版與最佳化版是兩份翻譯：只留一份會互相蓋掉，下次啟動兩次都沒命中
  const idxAdd = (key, rec) => { if (rec && rec.entry != null) entryIndex.set(idxKey(rec.app, rec.entry, rec.tier), key); };
  const idxRemove = (key, rec) => { if (rec && rec.entry != null && entryIndex.get(idxKey(rec.app, rec.entry, rec.tier)) === key) entryIndex.delete(idxKey(rec.app, rec.entry, rec.tier)); };
  let totalBytes = 0;
  const agg = new Map();   // §2.300 app -> {entries, bytes, lastUsed} 增量聚合（evict 不掃全表；lastUsed 只增不減，刪條目後偏新＝保守保留）
  const aggAdd = (ent) => { if (!ent.app) return; const g = agg.get(ent.app) || { entries: 0, bytes: 0, lastUsed: 0 };
    g.entries++; g.bytes += sizeOf(ent); if (ent.lastUsed > g.lastUsed) g.lastUsed = ent.lastUsed; agg.set(ent.app, g); };
  const aggRemove = (ent) => { if (!ent.app) return; const g = agg.get(ent.app); if (!g) return;
    g.entries--; g.bytes -= sizeOf(ent); if (g.entries <= 0) agg.delete(ent.app); };
  // preload 未載入的其他 app：只記 metadata（key/大小/時間），bytes 留在後端不占 RAM；
  // 但後端總量仍受 globalMaxBytes/globalMaxEntries 約束，超量時整包淘汰價值最低者（§2.300）。
  const otherMeta = new Map();   // key -> {app, bytes, lastUsed}
  let otherBytes = 0;
  const otherAdd = (key, app, bytes, lastUsed) => { const o = otherMeta.get(key); if (o) otherBytes -= o.bytes; otherMeta.set(key, { app, bytes, lastUsed: lastUsed || 0 }); otherBytes += bytes; };
  const otherRemove = (key) => { const o = otherMeta.get(key); if (o) { otherBytes -= o.bytes; otherMeta.delete(key); } };
  // 目前 app 已選取預算外、留在後端的冷條目（preloadMaxBytes < budgetBytes 時才有）；
  // 計入後端總量，超量時逐條淘汰最冷者（不整包誤殺目前 app）。
  const coldMeta = new Map();   // key -> {bytes, lastUsed}
  let coldBytes = 0;
  const coldAdd = (key, bytes, lastUsed) => { const o = coldMeta.get(key); if (o) coldBytes -= o.bytes; coldMeta.set(key, { bytes, lastUsed: lastUsed || 0 }); coldBytes += bytes; };
  const coldRemove = (key) => { const o = coldMeta.get(key); if (o) { coldBytes -= o.bytes; coldMeta.delete(key); } };
  // 模組編好之後 V8 自己留一份 wasm bytes，我們這份就是重複的（Diablo II 啟動一分鐘約多 110 MB）。
  // releaseCompiledBytes 開著時放掉，只記大小；命中直接用 ent.mod，不會重翻。要整包匯出時不能開（Module 取不回 bytes）。
  const releaseOn = opts.releaseCompiledBytes === true;
  const sizeOf = (e) => (e.bytes ? e.bytes.length : e.size);
  const release = (e) => {
    if (!releaseOn || !e || !e.bytes || typeof WebAssembly === 'undefined' || !(e.mod instanceof WebAssembly.Module)) return;
    e.size = e.bytes.length; e.bytes = null; stats.released++; stats.releasedBytes += e.size;
  };
  const pending = new Set();
  const stats = { released: 0, releasedBytes: 0, preloaded: 0, preloadMs: 0, puts: 0, rePuts: 0, deduped: 0, dedupBytes: 0, evicted: 0, evictedGroups: 0, evictedBytes: 0, backendErrors: 0, imported: 0, exported: 0, modPrecompileQueued: 0, modPrecompiled: 0, modPrecompileErrors: 0, modPrecompileBytes: 0,
    // 總量有界量測：分母 programBytes/budgetBytes，分子為各階段實際量。
    programBytes, budgetBytes, preloadScannedEntries: 0, preloadScannedBytes: 0, preloadMaterializedBytes: 0,
    preloadStaleEntries: 0, preloadStaleBytes: 0, preloadOtherEntries: 0, preloadOtherBytes: 0,
    preloadCandidateEntries: 0, preloadCandidateBytes: 0, preloadSelectedEntries: 0, preloadSelectedBytes: 0, preloadScanSeenEntries: 0, preloadOwnScannedEntries: 0, preloadOwnScanSeenEntries: 0,
    preloadLoadedBytes: 0, preloadRemainingEntries: 0, preloadRemainingBytes: 0, preloadDroppedEntries: 0, preloadSkippedEntries: 0, preloadSkippedBytes: 0, preloadHotMs: 0, preloadBackgroundMs: 0,
    backendPutBatches: 0, backendDelBatches: 0, backendPutRows: 0, backendDelRows: 0 };

  const track = (p) => {
    if (!p || typeof p.then !== 'function') return;
    const q = p.catch(() => { stats.backendErrors++; });
    pending.add(q);
    q.then(() => pending.delete(q));
  };
  // 後端寫入批次化：put/delete/meta 先進佇列，滿批或逾時或 flush() 才落盤，
  // 一批一個 transaction。guest 編譯尖峰每秒上千條 put 不再逐條開 transaction
  // 與 preload 讀取互卡（IndexedDB 同 store 的 readwrite 會排在長 readonly 後）。
  const putQueue = new Map(); let putQueueBytes = 0;
  const delQueue = new Set();
  const metaQueue = new Map();
  let writeTimer = null;
  function flushWrites() {
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    if (!backend) { putQueue.clear(); delQueue.clear(); metaQueue.clear(); putQueueBytes = 0; return; }
    if (putQueue.size) {
      const rows = [...putQueue.values()]; putQueue.clear(); putQueueBytes = 0;
      stats.backendPutBatches++; stats.backendPutRows += rows.length;
      try { track(typeof backend.putMany === 'function' ? backend.putMany(rows) : Promise.all(rows.map((r) => backend.put(r)))); }
      catch (_) { stats.backendErrors++; }
    }
    if (metaQueue.size) {
      const rows = [...metaQueue.values()]; metaQueue.clear();
      try { if (typeof backend.putMetaMany === 'function') track(backend.putMetaMany(rows)); } catch (_) { stats.backendErrors++; }
    }
    if (delQueue.size) {
      const keys = [...delQueue]; delQueue.clear();
      stats.backendDelBatches++; stats.backendDelRows += keys.length;
      try { track(typeof backend.delMany === 'function' ? backend.delMany(keys) : Promise.all(keys.map((k) => backend.del(k)))); }
      catch (_) { stats.backendErrors++; }
    }
  }
  const scheduleWrites = () => {
    if (putQueue.size >= 128 || putQueueBytes >= 4 * 1024 * 1024 || delQueue.size >= 512) { flushWrites(); return; }
    if (!writeTimer) { writeTimer = setTimeout(() => { writeTimer = null; flushWrites(); }, opts.writeBatchMs == null ? 50 : opts.writeBatchMs); if (writeTimer.unref) writeTimer.unref(); }
  };
  const backendPut = (key, ent) => { if (!backend) return;
    delQueue.delete(key); metaQueue.delete(key);
    const old = putQueue.get(key); if (old) putQueueBytes -= old.bytes.length;
    putQueue.set(key, { key, bytes: ent.bytes, escRecs: ent.escRecs, reexec: ent.reexec, lastUsed: ent.lastUsed, app: ent.app || null });
    putQueueBytes += ent.bytes.length; scheduleWrites(); };
  const backendDel = (key) => { if (!backend) return;
    const old = putQueue.get(key); if (old) { putQueueBytes -= old.bytes.length; putQueue.delete(key); }
    metaQueue.delete(key); delQueue.add(key); scheduleWrites(); };
  // retag 只改 app 標籤：有 metadata 後端時不重寫整條 bytes。
  const backendMeta = (key, ent) => { if (!backend) return;
    const queued = putQueue.get(key);
    if (queued) { queued.app = ent.app || null; queued.lastUsed = ent.lastUsed; return; }   // 還沒落盤：改佇列裡那一列即可
    if (typeof backend.putMetaMany !== 'function') { if (ent.bytes) backendPut(key, ent); return; }
    metaQueue.set(key, { key, app: ent.app || '', bytes: sizeOf(ent), lastUsed: ent.lastUsed }); scheduleWrites(); };

  function evictOne(k) {
    idxRemove(k, map.get(k));
    aggRemove(map.get(k));
    totalBytes -= sizeOf(map.get(k));
    stats.evictedBytes += sizeOf(map.get(k));
    map.delete(k);
    stats.evicted++; noteEvicted(k);
    backendDel(k);
  }
  function evict() {
    // 兩道上限：記憶體 Map <= 程式總量預算；後端總量（Map＋未載入 metadata）
    // <= 跨 app 全域上限。任一超限才淘汰。
    while (map.size > maxEntries || totalBytes > maxBytes
        || map.size + otherMeta.size + coldMeta.size > globalMaxEntries
        || totalBytes + otherBytes + coldBytes > globalMaxBytes) {
      // §2.300 先找其他 app 整包：保留價值最低者整包淘汰（學習成本加權，見檔頭）。
      // 候選含已載入的（agg）與 preload 未載入只記 metadata 的（otherMeta，刪後端即可）。
      const groups = new Map();   // app -> {bytes, lastUsed}
      for (const [app, g] of agg) if (app !== appId) groups.set(app, { bytes: g.bytes, lastUsed: g.lastUsed });
      for (const o of otherMeta.values()) {
        const g = groups.get(o.app) || { bytes: 0, lastUsed: 0 };
        g.bytes += o.bytes; if (o.lastUsed > g.lastUsed) g.lastUsed = o.lastUsed; groups.set(o.app, g);
      }
      if (groups.size) {
        const tNow = now();
        let victim = null, victimValue = Infinity;
        for (const [app, g] of groups) {
          const ageDays = Math.max(0, tNow - g.lastUsed) / 86400000;
          const value = g.bytes / (1 + ageDays);   // 學習成本（bytes）× 再用機率衰減
          if (value < victimValue) { victimValue = value; victim = app; }
        }
        for (const k of [...map.keys()]) if (map.get(k).app === victim) evictOne(k);
        for (const [k, o] of [...otherMeta]) if (o.app === victim) { stats.evicted++; stats.evictedBytes += o.bytes; noteEvicted(k); otherRemove(k); backendDel(k); }
        stats.evictedGroups++;
        continue;
      }
      // 目前 app 留在後端的冷條目：逐條淘汰最冷（只在後端總量超限時走到這裡，
      // 記憶體超限且無其他 app 時先啃 Map 最舊，冷條目不占 RAM 不必陪葬）。
      if (coldMeta.size && map.size <= maxEntries && totalBytes <= maxBytes) {
        let coldKey = null, coldT = Infinity;
        for (const [k, o] of coldMeta) if (o.lastUsed < coldT) { coldT = o.lastUsed; coldKey = k; }
        const o = coldMeta.get(coldKey);
        stats.evicted++; stats.evictedBytes += o.bytes; noteEvicted(coldKey); coldRemove(coldKey); backendDel(coldKey);
        continue;
      }
      // 只剩目前 app／legacy 無標籤：逐條 LRU（Map 插入序最舊）
      const k = map.keys().next().value;
      if (k === undefined) break;
      evictOne(k);
    }
  }
  function insert(key, ent, writeBackend, tagCurrent) {
    if (!key.startsWith(prefix) || !ent || !ent.bytes || !ent.bytes.length) return false;
    const bytes = ent.bytes instanceof Uint8Array ? ent.bytes : new Uint8Array(ent.bytes);
    if (bytes.length > maxBytes) return false;   // 單條大於預算永遠放不下，不淘汰全表陪葬
    const appTag = normApp(ent.app) || (tagCurrent ? appId : null);
    if (ent.entry != null) { const pk = entryIndex.get(idxKey(appTag, ent.entry, ent.tier));   // 同 entry 同版本只留一份，O(1)
      if (pk !== undefined && pk !== key) { const v = map.get(pk); if (v) { idxRemove(pk, v); aggRemove(v); totalBytes -= sizeOf(v); map.delete(pk); stats.deduped++; stats.dedupBytes += sizeOf(v); if (writeBackend) backendDel(pk); } } }
    const old = map.get(key);
    if (old) { idxRemove(key, old); aggRemove(old); totalBytes -= sizeOf(old); map.delete(key); }
    otherRemove(key);   // 這條現在載入記憶體了，不再算未載入的其他 app
    coldRemove(key);
    const rec = { bytes, escRecs: ent.escRecs || [], reexec: !!ent.reexec, entry: ent.entry != null ? ent.entry >>> 0 : null, tier: ent.tier || '', lastUsed: ent.lastUsed || now(),
      mod: (typeof WebAssembly !== 'undefined' && ent.mod instanceof WebAssembly.Module) ? ent.mod : null,   // §2.460 預編 Module 只留記憶體，不入後端/bundle
      app: appTag };   // §2.300 put/import 標目前 app；preload 保留後端標籤（legacy 無標籤＝null）
    map.set(key, rec); idxAdd(key, rec);
    aggAdd(rec);
    totalBytes += bytes.length;
    evict();
    if (writeBackend && map.has(key)) backendPut(key, rec);
    return map.has(key);
  }

  // §2.461 背景預編：preload/import 後以 WebAssembly.compile 非同步編 ent.mod，
  // 命中時 x86_jit 跳過同步 new WebAssembly.Module（modMs）。優先目前 app、lastUsed 新者；
  // bytes 預算控 RSS，且不超過程式總量預算。失敗/被淘汰/已被同步編譯填 mod 皆無害。
  const modPreQueue = []; let modPreActive = 0, preloading = false;
  let preloadBackground = null;   // 熱批之後的背景分批載入（Promise，宿主可等它印完成 log）
  const modPrePump = () => {
    while (modPreActive < modPrecompileConcurrency && modPreQueue.length) {
      const [key, ent] = modPreQueue.shift();
      if (!ent.bytes) continue;   // 排隊期間客體已同步編好並放掉 bytes
      modPreActive++;
      WebAssembly.compile(ent.bytes).then((mod) => {
        if (map.get(key) === ent && !ent.mod) { ent.mod = mod; stats.modPrecompiled++; release(ent); }
      }).catch(() => { stats.modPrecompileErrors++; })
        .finally(() => { modPreActive--; modPrePump(); });
    }
  };
  function precompileMods() {
    if (!modPrecompileOn || typeof WebAssembly === 'undefined' || !WebAssembly.compile) return 0;
    // 只預編目前 app（與無標籤的共用條目）：其他遊戲的模組預編了也用不到，
    // 只占 RSS（預編 bytes 預算的約 1.5 倍）。它們留在後端，下次玩那款再預編。
    const rows = [...map.entries()].filter(([, e]) => !e.mod && !e._modPreQueued && (!appId || !e.app || e.app === appId));
    const ordered = rows.map((r) => ({ r, lastUsed: r[1].lastUsed || 0 })); orderByLastRun(ordered);   // 和預載同一個順序
    ordered.forEach((o, i) => { rows[i] = o.r; });
    let n = 0;
    for (const [key, ent] of rows) {
      if (stats.modPrecompileBytes + sizeOf(ent) > modPrecompileMaxBytes) continue;
      ent._modPreQueued = true; stats.modPrecompileBytes += ent.bytes.length;
      modPreQueue.push([key, ent]); n++;
    }
    stats.modPrecompileQueued += n; modPrePump(); return n;
  }

  // 預載順序：上一次執行用到的條目照當時的先後（開場要用的先載，超過上限時被略過的是最晚才用到的），
  // 更早的執行留下的條目排後面、新者優先。「上一次執行」＝從最新往回、時間間隔不超過 RUN_GAP 的那一串。
  function orderByLastRun(c) {
    c.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
    let n = Math.min(1, c.length);
    while (n < c.length && (c[n - 1].lastUsed || 0) - (c[n].lastUsed || 0) <= RUN_GAP_MS) n++;
    const run = c.slice(0, n).reverse();
    for (let i = 0; i < n; i++) c[i] = run[i];
  }

  // preload 選取＋分批載入（metadata 路徑與全量 fallback 共用）：
  // candidates 已分類為目前 app／legacy，每項 {key, bytesLen, lastUsed, app, row?}；
  // row 有值＝bytes 已 materialize（fallback），無值＝只 fetch 選中者（loadOne）。
  // 依 orderByLastRun 的順序選到 preloadMaxBytes／條數預算為止；超過 budgetBytes 的
  // 冷條目自後端淘汰（總量有界），預算內未選者留後端記 coldMeta。
  // 熱批（preloadHotBytes）先載完才 return，其餘背景限流分批；期間 guest
  // miss 即時編譯 put 的同 key 不覆蓋（§2.277）。
  async function loadSelected(candidates) {
    orderByLastRun(candidates);
    stats.preloadCandidateEntries = candidates.length;
    stats.preloadCandidateBytes = candidates.reduce((s, c) => s + c.bytesLen, 0);
    // guest 已在背景 preload 期間編譯 put 的量占預算，選取只補剩餘額度。
    let roomBytes = Math.max(0, preloadMaxBytes - totalBytes);
    let roomEntries = Math.max(0, maxEntries - map.size);
    const selected = [];
    for (const c of candidates) {
      if (map.has(c.key)) { stats.preloadSkippedEntries++; stats.preloadSkippedBytes += c.bytesLen; continue; }
      if (c.bytesLen <= roomBytes && roomEntries > 0) {
        selected.push(c); roomBytes -= c.bytesLen; roomEntries--;
        stats.preloadSelectedEntries++; stats.preloadSelectedBytes += c.bytesLen;
      } else if (totalBytes + stats.preloadSelectedBytes + c.bytesLen > budgetBytes || selected.length >= maxEntries) {
        // 超過程式總量預算的冷條目：後端一併淘汰，不留膨脹存量下次再掃。
        stats.preloadSkippedEntries++; stats.preloadSkippedBytes += c.bytesLen;
        stats.evicted++; stats.evictedBytes += c.bytesLen;
        backendDel(c.key);
      } else {
        stats.preloadSkippedEntries++; stats.preloadSkippedBytes += c.bytesLen;
        coldAdd(c.key, c.bytesLen, c.lastUsed);
      }
    }
    // 熱批切分：累計到 preloadHotBytes 為止（至少一條，避免單條大模組永遠背景化）。
    stats.preloadRemainingEntries = selected.length; stats.preloadRemainingBytes = selected.reduce((s, c) => s + c.bytesLen, 0);
    let hotEnd = 0, hotBytes = 0;
    while (hotEnd < selected.length && (hotEnd === 0 || hotBytes + selected[hotEnd].bytesLen <= preloadHotBytes)) {
      hotBytes += selected[hotEnd].bytesLen; hotEnd++;
    }
    const loadBatch = async (rows) => {
      let inserted = 0;
      let fetched = null;
      if (typeof backend.loadMany === 'function') {
        const need = rows.filter((c) => !c.row && !map.has(c.key));
        if (need.length) { try { const got = await backend.loadMany(need.map((c) => c.key)); fetched = new Map(need.map((c, i) => [c.key, got && got[i]])); } catch (_) { stats.backendErrors++; } }
      }
      for (const c of [...rows].reverse()) {
        stats.preloadRemainingEntries = Math.max(0, stats.preloadRemainingEntries - 1);
        stats.preloadRemainingBytes = Math.max(0, stats.preloadRemainingBytes - c.bytesLen);
        if (map.has(c.key)) continue;   // 批次內舊→新插入，LRU 序正確   // §2.277 背景 preload：執行期已編譯 put 的同 key 較新
        let row = c.row || null;
        if (!row) {
          if (fetched) row = fetched.get(c.key) || null; else try { row = await backend.loadOne(c.key); } catch (_) { stats.backendErrors++; }
          if (!row || !row.bytes) { backendDel(c.key); continue; }   // metadata 指向已消失的 bytes：清掉，下次不再掃
          stats.preloadMaterializedBytes += row.bytes.length;
        }
        if (insert(c.key, row, false)) {
          stats.preloaded++; stats.preloadLoadedBytes += c.bytesLen; inserted++;
        }
      }
      return inserted;
    };
    const loadInBatches = async (rows, delayMs) => {
      // 分批＋讓出事件迴圈：每批約 1MB/128 條，guest 切片與 IDB 回呼交錯，
      // 不再一口氣把上百 MB structured clone 塞進事件迴圈。
      let inserted = 0, i = 0;
      while (i < rows.length) {
        // 收斂上限：guest 已編到預算/條目上限時，背景 preload 不再灌入（否則永遠載不完、還擠掉熱條目）
        if (totalBytes >= budgetBytes || map.size >= maxEntries) {
          const drop = rows.slice(i);
          stats.preloadDroppedEntries += drop.length;
          stats.preloadRemainingEntries = Math.max(0, stats.preloadRemainingEntries - drop.length);
          stats.preloadRemainingBytes = Math.max(0, stats.preloadRemainingBytes - drop.reduce((s, c) => s + c.bytesLen, 0));
          break;
        }
        let j = i, batchBytes = 0;
        while (j < rows.length && j - i < 128 && (j === i || batchBytes + rows[j].bytesLen <= 1024 * 1024)) {
          batchBytes += rows[j].bytesLen; j++;
        }
        inserted += await loadBatch(rows.slice(i, j));
        i = j;
        if (i < rows.length) {
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          else await yieldFn();
        }
      }
      return inserted;
    };
    // 熱批先載、背景後載會打亂 Map 的 LRU 序（背景條目較冷卻較晚插入）：
    // 每階段載完依 lastUsed 重排一次（guest 執行期 put/get 的 lastUsed 較新，自然排後）。
    const sortMapByLastUsed = () => {
      const rows = [...map.entries()].sort((a, b) => (a[1].lastUsed || 0) - (b[1].lastUsed || 0));
      map.clear(); for (const [k, v] of rows) map.set(k, v);
    };
    const hotInserted = await loadInBatches(selected.slice(0, hotEnd), 0);
    sortMapByLastUsed();
    const rest = selected.slice(hotEnd);
    if (rest.length) {
      const bgT0 = now();
      preloadBackground = loadInBatches(rest, backgroundDelayMs)
        .catch(() => { stats.backendErrors++; })
        .then(() => {
          sortMapByLastUsed();
          stats.preloadBackgroundMs = now() - bgT0;
          precompileMods();
          evict();
        })
        .finally(() => { preloading = false; preloadBackground = null; });
    }
    return hotInserted;
  }

  return {
    // cpu.translationCache 同步介面
    get(key) {
      const ent = map.get(key);
      if (!ent) return null;
      map.delete(key); map.set(key, ent);   // touch：移到最新
      ent.lastUsed = now();
      if (appId && ent.app !== appId) { idxRemove(key, ent); aggRemove(ent); ent.app = appId; aggAdd(ent); idxAdd(key, ent); backendMeta(key, ent); }   // §2.300 命中 retag：共用/legacy 區塊歸目前 app，不被整包淘汰誤殺
      else if (ent.app) { const g = agg.get(ent.app); if (g && ent.lastUsed > g.lastUsed) g.lastUsed = ent.lastUsed; }
      else if (backend && typeof backend.putMetaMany === 'function') backendMeta(key, ent);   // 使用時間要落盤：下次預載靠它排「上次的首次使用順序」（只寫小 metadata，不重寫 bytes）
      return ent;
    },
    put(key, ent) { stats.puts++; if (evictedKeys.delete(key)) stats.rePuts++; insert(key, ent, true, true); },   // rePuts＝曾被淘汰又重編 put 回來
    release,   // x86_jit 同步編好 Module 後呼叫
    precompileMods,   // §2.461 手動觸發背景預編（preload/import 已自動觸發）
    // 標題列忙碌狀態（worker 每 250ms 讀，須便宜：不建 groups）。
    // preLoadedBytes/preTotalBytes＝已載/程式總量預算（進度分母，分子不超分母）。
    busyStats() { return { preQueue: modPreQueue.length, preActive: modPreActive, preDone: stats.modPrecompiled, preTotal: stats.modPrecompileQueued, preloading,
      preRemain: stats.preloadRemainingEntries, preRemainBytes: stats.preloadRemainingBytes, preSelected: stats.preloadSelectedEntries, preDropped: stats.preloadDroppedEntries,
      preScanned: Math.max(stats.preloadOwnScannedEntries, stats.preloadOwnScanSeenEntries), preCandidate: stats.preloadCandidateEntries,   // v877 修：原 preCandidate 被行尾註解吞掉，busyStats 缺欄位（busy_status.test 既有紅）   // 標籤只計本程式（appId/無標籤），其他程式條目不串台 preCandidate: stats.preloadCandidateEntries,
      tcEntries: map.size, tcBytes: totalBytes, tcPuts: stats.puts, tcRePuts: stats.rePuts, tcDeduped: stats.deduped, tcPreloaded: stats.preloaded, tcEvicted: stats.evicted,
      preLoadedBytes: Math.min(totalBytes, budgetBytes), preTotalBytes: budgetBytes,
      preCandidateBytes: stats.preloadCandidateBytes, programBytes }; },
    get preloadBackground() { return preloadBackground; },
    // 啟動預載：只收現行版本、且只收目前 app 與無標籤條目進記憶體；其他遊戲的條目
    // 留在後端不載入（下次玩那款再載）。共用 DLL 區塊若標在其他 app 名下，這次
    // miss 重編、put 時改標目前 app。
    // metadata 路徑（IndexedDB 後端）：先掃小 metadata 分類/選取，只 fetch 選中
    // 熱條目的 bytes；舊版條目以 key cursor 清理，不 materialize bytes。
    // fallback（無 metadata 的後端/舊存量首次）：全量掃描一次並回填 metadata，
    // 之後走 metadata 路徑。回傳熱批載入條數；其餘選中條目背景分批載入
    // （preloadBackground），未載到者 miss 即時編譯，正確性不依賴快取。
    async preload() {
      const t0 = now(); preloading = true;
      let backgroundStarted = false;
      try {
        if (!backend) { stats.preloadMs = 0; return 0; }
        const candidates = [];
        let metas = null;
        if (typeof backend.loadMetaEach === 'function' && typeof backend.loadOne === 'function') {
          try {
            const rows = [];
            await backend.loadMetaEach((m) => { rows.push(m); stats.preloadScanSeenEntries++; const a = normApp(m && m.app); if ((!appId || !a || a === appId) && m && typeof m.key === 'string' && m.key.startsWith(prefix)) stats.preloadOwnScanSeenEntries++; }, prefix);   // 掃描期即時計數：分類/選入完成前標籤也要有數量（v860）
            // metadata 與 bytes 存量差太多＝舊版存量未回填：全量掃一次回填，
            // 否則舊條目永遠不可見、後端膨脹也量不到。
            let partial = rows.length === 0;
            if (!partial && typeof backend.counts === 'function') {
              const c = await backend.counts(prefix);
              if (c && c.metaEntries > rows.length + Math.max(64, rows.length * 0.1)) partial = true;
            }
            if (!partial) metas = rows;
          } catch (_) { stats.backendErrors++; }
        }
        if (metas) {
          for (const m of metas) {
            if (!m || typeof m.key !== 'string') continue;
            const len = m.bytes | 0;
            stats.preloadScannedEntries++; stats.preloadScannedBytes += len;
            if (!m.key.startsWith(prefix)) {
              stats.preloadStaleEntries++; stats.preloadStaleBytes += len;
              if (typeof backend.cleanupStale !== 'function') backendDel(m.key);
              continue;
            }
            const app = normApp(m.app);
            if (appId && app && app !== appId) {
              stats.preloadOtherEntries++; stats.preloadOtherBytes += len;
              otherAdd(m.key, app, len, m.lastUsed);   // 其他 app：bytes 留後端，只記 metadata 供總量淘汰
              continue;
            }
            stats.preloadOwnScannedEntries++;
            candidates.push({ key: m.key, bytesLen: len, lastUsed: m.lastUsed || 0, app });
          }
          // 舊版存量（含無 metadata 者）以 key cursor 批次清理，不讀 bytes。
          if (typeof backend.cleanupStale === 'function') {
            try {
              const stale = await backend.cleanupStale(prefix);
              if (stale && stale.entries > stats.preloadStaleEntries) stats.preloadStaleEntries = stale.entries;
            } catch (_) { stats.backendErrors++; }
          }
        } else {
          const backfill = [];
          const consider = (r) => {
            if (!r || typeof r.key !== 'string') return;
            const len = r.bytes ? r.bytes.length : 0;
            stats.preloadScannedEntries++; stats.preloadScannedBytes += len;
            stats.preloadMaterializedBytes += len;
            if (!r.key.startsWith(prefix)) {
              stats.preloadStaleEntries++; stats.preloadStaleBytes += len;
              if (typeof backend.cleanupStale !== 'function') backendDel(r.key);
              return;
            }
            const app = normApp(r.app);
            backfill.push({ key: r.key, app: app || '', bytes: len, lastUsed: r.lastUsed || 0 });
            if (appId && app && app !== appId) {
              stats.preloadOtherEntries++; stats.preloadOtherBytes += len;
              otherAdd(r.key, app, len, r.lastUsed);
              return;
            }
            stats.preloadOwnScannedEntries++; stats.preloadOwnScanSeenEntries++;
            candidates.push({ key: r.key, bytesLen: len, lastUsed: r.lastUsed || 0, app, row: r });
          };
          try {
            if (typeof backend.loadEachChunked === 'function') await backend.loadEachChunked(consider, prefix, yieldFn);
            else if (typeof backend.loadEach === 'function') await backend.loadEach(consider, prefix);
            else for (const r of (await backend.loadAll()) || []) consider(r);
          } catch (_) { stats.backendErrors++; }
          if (typeof backend.cleanupStale === 'function') {
            try {
              const stale = await backend.cleanupStale(prefix);
              if (stale && stale.entries > stats.preloadStaleEntries) stats.preloadStaleEntries = stale.entries;
            } catch (_) { stats.backendErrors++; }
          }
          // 回填 metadata（分批），下次 preload 只掃 metadata。
          if (backfill.length && typeof backend.putMetaMany === 'function') {
            for (let i = 0; i < backfill.length; i += 512) {
              try { track(backend.putMetaMany(backfill.slice(i, i + 512))); } catch (_) { stats.backendErrors++; }
            }
          }
        }
        const hotInserted = await loadSelected(candidates);
        backgroundStarted = !!preloadBackground;
        evict();   // 目前 app 沒載入任何條目時，也要執行後端總量上限
        stats.preloadMs = now() - t0;
        stats.preloadHotMs = stats.preloadMs;
        precompileMods();   // §2.461 只預編已載入的熱條目，預算不超程式總量
        return hotInserted;
      } finally { if (!backgroundStarted) preloading = false; }
    },
    // 等待後端寫入落盤（有界；逾時不擋結束，快取遺失只是下次 miss）
    async flush(timeoutMs = 2000) {
      flushWrites();
      if (!pending.size) return true;
      let timer = null;
      const timeout = new Promise((res) => { timer = setTimeout(() => res(false), timeoutMs); });
      const done = Promise.all([...pending]).then(() => true);
      const ok = await Promise.race([done, timeout]);
      if (timer) clearTimeout(timer);
      return ok;
    },
    // 整包匯出：FATC1 | u32 version | u32 count | 每條 u16 keyLen,key,u32 bytesLen,bytes,u32 metaLen,metaJSON
    exportBundle() {
      const enc = new TextEncoder();
      const parts = [];
      let size = 5 + 4 + 4;
      const head = new Uint8Array(13);
      head.set(enc.encode(MAGIC), 0);
      const hv = new DataView(head.buffer);
      hv.setUint32(5, version, true);
      const rows = [...map].filter(([, e]) => e.bytes);   // 已放掉 bytes 的無法匯出（要匯出的宿主不開 release）
      hv.setUint32(9, rows.length, true);
      parts.push(head);
      for (const [key, ent] of rows) {
        const kb = enc.encode(key);
        const mb = enc.encode(JSON.stringify({ escRecs: ent.escRecs, reexec: ent.reexec, lastUsed: ent.lastUsed, app: ent.app || null }));
        const h = new Uint8Array(2 + kb.length + 4);
        const dv = new DataView(h.buffer);
        dv.setUint16(0, kb.length, true);
        h.set(kb, 2);
        dv.setUint32(2 + kb.length, ent.bytes.length, true);
        const mh = new Uint8Array(4);
        new DataView(mh.buffer).setUint32(0, mb.length, true);
        parts.push(h, ent.bytes, mh, mb);
        size += h.length + ent.bytes.length + 4 + mb.length;
      }
      const out = new Uint8Array(size);
      let off = 0;
      for (const p of parts) { out.set(p, off); off += p.length; }
      stats.exported = map.size;
      return out;
    },
    // 整包匯入：先全解析驗證（magic/版本/長度）才插入，損壞不部分匯入。回傳匯入條數。
    importBundle(data) {
      const buf = data instanceof Uint8Array ? data : new Uint8Array(data || []);
      const dec = new TextDecoder();
      if (buf.length < 13 || dec.decode(buf.subarray(0, 5)) !== MAGIC) throw new Error('tcache bundle: bad magic');
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      if (dv.getUint32(5, true) !== version) throw new Error('tcache bundle: version mismatch');
      const count = dv.getUint32(9, true);
      const rows = [];
      let off = 13;
      for (let i = 0; i < count; i++) {
        if (off + 2 > buf.length) throw new Error('tcache bundle: truncated');
        const kl = dv.getUint16(off, true); off += 2;
        if (off + kl + 4 > buf.length) throw new Error('tcache bundle: truncated');
        const key = dec.decode(buf.subarray(off, off + kl)); off += kl;
        const bl = dv.getUint32(off, true); off += 4;
        if (off + bl + 4 > buf.length) throw new Error('tcache bundle: truncated');
        const bytes = buf.slice(off, off + bl); off += bl;
        const ml = dv.getUint32(off, true); off += 4;
        if (off + ml > buf.length) throw new Error('tcache bundle: truncated');
        let meta = {};
        try { meta = JSON.parse(dec.decode(buf.subarray(off, off + ml))); } catch (_) { throw new Error('tcache bundle: bad meta'); }
        off += ml;
        rows.push({ key, bytes, escRecs: meta.escRecs || [], reexec: !!meta.reexec, lastUsed: meta.lastUsed || 0, app: meta.app || null });
      }
      rows.sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
      let n = 0;
      for (const r of rows) if (insert(r.key, r, true, true)) n++;   // §2.300 bundle 無 app 標籤時歸目前 app（FAP 整包本就是為目前遊戲帶回）
      stats.imported += n;
      precompileMods();   // §2.461
      return n;
    },
    stats() {
      const groups = {};
      for (const [a, g] of agg) groups[a] = { ...g };
      const legacyEntries = map.size - [...agg.values()].reduce((s, g) => s + g.entries, 0);
      if (legacyEntries > 0) groups['(legacy)'] = { entries: legacyEntries, bytes: totalBytes - [...agg.values()].reduce((s, g) => s + g.bytes, 0), lastUsed: 0 };
      return { ...stats, entries: map.size, bytes: totalBytes, maxBytes, maxEntries, globalMaxBytes, globalMaxEntries, preloadMaxBytes, preloadHotBytes, modPrecompileMaxBytes, otherEntries: otherMeta.size, otherBytes, coldEntries: coldMeta.size, coldBytes, appId, groups, pending: pending.size, modPrecompileQueue: modPreQueue.length, modPrecompileActive: modPreActive, preloading };
    },
  };
}

// IndexedDB 後端（瀏覽器 Worker 可用；Node 無 indexedDB 時回 null，呼叫端當無快取）。
// bytes 庫 'fa-wine-tcache' store 'tcache'，值 {key, bytes(Uint8Array), escRecs, reexec, lastUsed, app}；
// metadata 庫 '<dbName>-meta' store 'meta'，值 {key, app, bytes(長度), lastUsed}——
// preload 只掃 metadata 選熱條目，再以 loadOne 只 fetch 選中的 bytes，舊版/其他
// app 的 bytes 不再 structured clone 進事件迴圈才丟棄。兩庫分開 transaction，
// metadata 與 bytes 不一致時 preload 以 loadOne miss 清理，正確性不依賴快取。
function createIndexedDbBackend(opts = {}) {
  const idb = opts.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
  if (!idb) return null;
  const dbName = opts.dbName || 'fa-wine-tcache';
  const openDb = (name, storeName) => {
    let p = null;
    return () => {
      if (!p) {
        p = new Promise((resolve, reject) => {
          const req = idb.open(name, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath: 'key' });
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }
      return p;
    };
  };
  const openBytes = openDb(dbName, 'tcache');
  const openMeta = openDb(dbName + '-meta', 'meta');
  const tx = async (open, storeName, mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const store = t.objectStore(storeName);
      let out;
      try { out = fn(store); } catch (e) { reject(e); return; }
      t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('idb abort'));
    });
  };
  const metaOf = (ent) => ({ key: ent.key, app: ent.app || '', bytes: ent.bytes ? ent.bytes.length : 0, lastUsed: ent.lastUsed || 0 });
  const cursorEach = async (open, storeName, fn, range, keyOnly) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, 'readonly');
      const store = t.objectStore(storeName);
      const req = keyOnly && store.openKeyCursor ? store.openKeyCursor(range) : store.openCursor(range);
      req.onsuccess = () => { const cur = req.result; if (!cur) return; try { fn(keyOnly ? cur.key : cur.value); } catch (_) { /* 單條壞掉不擋其餘 */ } cur.continue(); };
      req.onerror = () => reject(req.error);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('idb abort'));
    });
  };
  const prefixRange = (prefix) => (prefix && typeof IDBKeyRange !== 'undefined'
    ? IDBKeyRange.bound(prefix, prefix + '\uffff') : undefined);
  // 分段 cursor：每段一個短 readonly transaction，段間讓出事件迴圈，
  // 長 readonly transaction 不再擋住 guest 的 putMany readwrite 排隊。
  const cursorChunk = async (open, storeName, range, limit, keyOnly) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, 'readonly');
      const store = t.objectStore(storeName);
      const out = []; let lastKey = null;
      // 整段一次取回（getAll／getAllKeys）：cursor 每一筆都要等事件迴圈輪到一次，客體在跑時一筆約十幾毫秒，
      // 八千筆的掃描要兩分鐘，預載永遠趕不上暖機。
      const all = keyOnly ? store.getAllKeys : store.getAll;
      if (all) {
        const r = all.call(store, range, limit);
        r.onsuccess = () => { for (const v of r.result) out.push(v); if (out.length) lastKey = keyOnly ? out[out.length - 1] : out[out.length - 1].key; };
        r.onerror = () => reject(r.error);
        t.oncomplete = () => resolve({ rows: out, lastKey, exhausted: out.length < limit });
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('idb abort'));
        return;
      }
      const req = keyOnly && store.openKeyCursor ? store.openKeyCursor(range) : store.openCursor(range);
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        out.push(keyOnly ? cur.key : cur.value); lastKey = cur.key;
        if (out.length < limit) cur.continue();
      };
      req.onerror = () => reject(req.error);
      t.oncomplete = () => resolve({ rows: out, lastKey, exhausted: out.length < limit });
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('idb abort'));
    });
  };
  const putMany = async (rows) => {
    await tx(openBytes, 'tcache', 'readwrite', (s) => { for (const r of rows) s.put(r); });
    await tx(openMeta, 'meta', 'readwrite', (s) => { for (const r of rows) s.put(metaOf(r)); });
  };
  const delMany = async (keys) => {
    await tx(openBytes, 'tcache', 'readwrite', (s) => { for (const k of keys) s.delete(k); });
    await tx(openMeta, 'meta', 'readwrite', (s) => { for (const k of keys) s.delete(k); });
  };
  return {
    loadAll: () => tx(openBytes, 'tcache', 'readonly', (s) => s.getAll()),
    // 逐條串流（cursor）：有 prefix 時以 key range 只掃現行版本，不 materialize
    // 舊版 bytes（舊版由 cleanupStale 以 key cursor 清理）。
    loadEach: (fn, prefix) => cursorEach(openBytes, 'tcache', fn, prefixRange(prefix), false),
    // 分段版 loadEach（需 IDBKeyRange 才能 resume；無則退回單段 loadEach）
    loadEachChunked: async (fn, prefix, yieldFn) => {
      if (typeof IDBKeyRange === 'undefined' || !prefix) return cursorEach(openBytes, 'tcache', fn, prefixRange(prefix), false);
      let range = IDBKeyRange.bound(prefix, prefix + '\uffff');
      for (;;) {
        const { rows, lastKey, exhausted } = await cursorChunk(openBytes, 'tcache', range, 256, false);
        for (const r of rows) { try { fn(r); } catch (_) { /* 單條壞掉不擋其餘 */ } }
        if (exhausted || lastKey == null) return;
        if (yieldFn) await yieldFn();
        range = IDBKeyRange.bound(lastKey, prefix + '\uffff', true, false);
      }
    },
    loadMetaEach: async (fn, prefix) => {
      if (typeof IDBKeyRange === 'undefined' || !prefix) return cursorEach(openMeta, 'meta', fn, prefixRange(prefix), false);
      let range = prefixRange(prefix);
      for (;;) {
        const { rows, lastKey, exhausted } = await cursorChunk(openMeta, 'meta', range, 2048, false);
        for (const r of rows) { try { fn(r); } catch (_) { /* 單條壞掉不擋其餘 */ } }
        if (exhausted || lastKey == null) return;
        range = IDBKeyRange.bound(lastKey, prefix + '\uffff', true, false);
      }
    },
    loadOne: async (key) => (await tx(openBytes, 'tcache', 'readonly', (s) => s.get(key))) || null,
    loadMany: async (keys) => { const reqs = await tx(openBytes, 'tcache', 'readonly', (s) => keys.map((k) => s.get(k))); return (reqs || []).map((r) => (r && r.result) || null); },
    counts: async (prefix) => {
      const range = prefixRange(prefix);
      const entries = await tx(openBytes, 'tcache', 'readonly', (s) => range ? s.count(range) : s.count());
      const metaEntries = await tx(openMeta, 'meta', 'readonly', (s) => range ? s.count(range) : s.count());
      return { entries: entries | 0, metaEntries: metaEntries | 0 };
    },
    // 舊版清理：key cursor 只讀 key（不 materialize bytes），分批刪除兩庫。
    cleanupStale: async (prefix) => {
      let total = 0;
      const scanKeys = async (open, storeName) => {
        if (typeof IDBKeyRange === 'undefined') {
          const stale = [];
          await cursorEach(open, storeName, (k) => { if (typeof k === 'string' && !k.startsWith(prefix)) stale.push(k); }, undefined, true);
          return stale;
        }
        const stale = []; let range = undefined;
        for (;;) {
          const { rows: keys, lastKey, exhausted } = await cursorChunk(open, storeName, range, 1024, true);
          for (const k of keys) if (typeof k === 'string' && !k.startsWith(prefix)) stale.push(k);
          if (exhausted || lastKey == null) return stale;
          await new Promise((r) => setTimeout(r, 0));
          range = IDBKeyRange.lowerBound(lastKey, true);
        }
      };
      const stale = await scanKeys(openBytes, 'tcache');
      const seen = new Set(stale);
      for (const k of await scanKeys(openMeta, 'meta')) if (!seen.has(k)) stale.push(k);
      for (let i = 0; i < stale.length; i += 512) { await delMany(stale.slice(i, i + 512)); total += Math.min(512, stale.length - i); }
      return { entries: total };
    },
    putMany,
    putMetaMany: (rows) => tx(openMeta, 'meta', 'readwrite', (s) => { for (const r of rows) s.put(r); }),
    delMany,
    put: (ent) => putMany([ent]),
    del: (key) => delMany([key]),
  };
}

module.exports = { createTcache, createIndexedDbBackend };
