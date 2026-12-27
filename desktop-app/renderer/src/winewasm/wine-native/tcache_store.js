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

const MAGIC = 'FATC1';

function createTcache(opts = {}) {
  const version = opts.version | 0;
  const prefix = 'tc' + version + '-';
  const maxBytes = opts.maxBytes || 512 * 1024 * 1024;   // §2.300 使用者定調（原 128MB，§2.216）
  const maxEntries = opts.maxEntries || 32768;           // §2.300（原 8192）
  const normApp = (a) => (typeof a === 'string' && a ? a.toLowerCase().slice(0, 128) : null);
  const appId = normApp(opts.appId);   // 目前遊戲/應用（worker_entry 以 exeName 傳入）；null＝未知，退回逐條 LRU
  const backend = opts.backend || null;
  const modPrecompileOn = opts.modPrecompile === true;   // §2.461 背景預編 Module（opt-in，宿主決定）
  const modPrecompileMaxBytes = opts.modPrecompileMaxBytes || 64 * 1024 * 1024;   // 預編 bytes 預算（RSS 約 +1.5x）
  const modPrecompileConcurrency = Math.max(1, opts.modPrecompileConcurrency || 4);
  const now = opts.now || (() => Date.now());
  const map = new Map();   // key -> {bytes, escRecs, reexec, lastUsed, app}；插入序＝LRU 序（舊→新）
  let totalBytes = 0;
  const agg = new Map();   // §2.300 app -> {entries, bytes, lastUsed} 增量聚合（evict 不掃全表；lastUsed 只增不減，刪條目後偏新＝保守保留）
  const aggAdd = (ent) => { if (!ent.app) return; const g = agg.get(ent.app) || { entries: 0, bytes: 0, lastUsed: 0 };
    g.entries++; g.bytes += ent.bytes.length; if (ent.lastUsed > g.lastUsed) g.lastUsed = ent.lastUsed; agg.set(ent.app, g); };
  const aggRemove = (ent) => { if (!ent.app) return; const g = agg.get(ent.app); if (!g) return;
    g.entries--; g.bytes -= ent.bytes.length; if (g.entries <= 0) agg.delete(ent.app); };
  // preload 未載入的其他 app：只記 metadata（key/大小/時間），bytes 留在後端不占 RAM；
  // 但後端總量仍受 maxBytes/maxEntries 約束，超量時整包淘汰價值最低者（§2.300）。
  const otherMeta = new Map();   // key -> {app, bytes, lastUsed}
  let otherBytes = 0;
  const otherAdd = (key, app, bytes, lastUsed) => { const o = otherMeta.get(key); if (o) otherBytes -= o.bytes; otherMeta.set(key, { app, bytes, lastUsed: lastUsed || 0 }); otherBytes += bytes; };
  const otherRemove = (key) => { const o = otherMeta.get(key); if (o) { otherBytes -= o.bytes; otherMeta.delete(key); } };
  const pending = new Set();
  const stats = { preloaded: 0, preloadMs: 0, puts: 0, evicted: 0, evictedGroups: 0, evictedBytes: 0, backendErrors: 0, imported: 0, exported: 0, modPrecompileQueued: 0, modPrecompiled: 0, modPrecompileErrors: 0, modPrecompileBytes: 0 };   // §2.461

  const track = (p) => {
    if (!p || typeof p.then !== 'function') return;
    const q = p.catch(() => { stats.backendErrors++; });
    pending.add(q);
    q.then(() => pending.delete(q));
  };
  const backendPut = (key, ent) => { if (backend) { try { track(backend.put({ key, bytes: ent.bytes, escRecs: ent.escRecs, reexec: ent.reexec, lastUsed: ent.lastUsed, app: ent.app || null })); } catch (_) { stats.backendErrors++; } } };
  const backendDel = (key) => { if (backend) { try { track(backend.del(key)); } catch (_) { stats.backendErrors++; } } };

  function evictOne(k) {
    aggRemove(map.get(k));
    totalBytes -= map.get(k).bytes.length;
    stats.evictedBytes += map.get(k).bytes.length;
    map.delete(k);
    stats.evicted++;
    backendDel(k);
  }
  function evict() {
    while (map.size + otherMeta.size > maxEntries || totalBytes + otherBytes > maxBytes) {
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
        for (const [k, o] of [...otherMeta]) if (o.app === victim) { stats.evicted++; stats.evictedBytes += o.bytes; otherRemove(k); backendDel(k); }
        stats.evictedGroups++;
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
    if (bytes.length > maxBytes) return false;   // 單條大於上限永遠放不下，不淘汰全表陪葬
    const old = map.get(key);
    if (old) { aggRemove(old); totalBytes -= old.bytes.length; map.delete(key); }
    otherRemove(key);   // 這條現在載入記憶體了，不再算未載入的其他 app
    const rec = { bytes, escRecs: ent.escRecs || [], reexec: !!ent.reexec, lastUsed: ent.lastUsed || now(),
      mod: (typeof WebAssembly !== 'undefined' && ent.mod instanceof WebAssembly.Module) ? ent.mod : null,   // §2.460 預編 Module 只留記憶體，不入後端/bundle
      app: normApp(ent.app) || (tagCurrent ? appId : null) };   // §2.300 put/import 標目前 app；preload 保留後端標籤（legacy 無標籤＝null）
    map.set(key, rec);
    aggAdd(rec);
    totalBytes += bytes.length;
    evict();
    if (writeBackend && map.has(key)) backendPut(key, rec);
    return map.has(key);
  }

  // §2.461 背景預編：preload/import 後以 WebAssembly.compile 非同步編 ent.mod，
  // 命中時 x86_jit 跳過同步 new WebAssembly.Module（modMs）。優先目前 app、lastUsed 新者；
  // bytes 預算控 RSS。失敗/被淘汰/已被同步編譯填 mod 皆無害，正確性不依賴預編。
  const modPreQueue = []; let modPreActive = 0, preloading = false;
  const modPrePump = () => {
    while (modPreActive < modPrecompileConcurrency && modPreQueue.length) {
      const [key, ent] = modPreQueue.shift(); modPreActive++;
      WebAssembly.compile(ent.bytes).then((mod) => {
        if (map.get(key) === ent && !ent.mod) { ent.mod = mod; stats.modPrecompiled++; }
      }).catch(() => { stats.modPrecompileErrors++; })
        .finally(() => { modPreActive--; modPrePump(); });
    }
  };
  function precompileMods() {
    if (!modPrecompileOn || typeof WebAssembly === 'undefined' || !WebAssembly.compile) return 0;
    // 只預編目前 app（與無標籤的共用條目）：其他遊戲的模組預編了也用不到，
    // 只占 RSS（預編 bytes 預算的約 1.5 倍）。它們留在後端，下次玩那款再預編。
    const rows = [...map.entries()].filter(([, e]) => !e.mod && !e._modPreQueued && (!appId || !e.app || e.app === appId));
    rows.sort((a, b) => ((b[1].app === appId) - (a[1].app === appId)) || ((b[1].lastUsed || 0) - (a[1].lastUsed || 0)));
    let n = 0;
    for (const [key, ent] of rows) {
      if (stats.modPrecompileBytes + ent.bytes.length > modPrecompileMaxBytes) continue;
      ent._modPreQueued = true; stats.modPrecompileBytes += ent.bytes.length;
      modPreQueue.push([key, ent]); n++;
    }
    stats.modPrecompileQueued += n; modPrePump(); return n;
  }

  return {
    // cpu.translationCache 同步介面
    get(key) {
      const ent = map.get(key);
      if (!ent) return null;
      map.delete(key); map.set(key, ent);   // touch：移到最新
      ent.lastUsed = now();
      if (appId && ent.app !== appId) { aggRemove(ent); ent.app = appId; aggAdd(ent); backendPut(key, ent); }   // §2.300 命中 retag：共用/legacy 區塊歸目前 app，不被整包淘汰誤殺
      else if (ent.app) { const g = agg.get(ent.app); if (g && ent.lastUsed > g.lastUsed) g.lastUsed = ent.lastUsed; }
      return ent;
    },
    put(key, ent) { stats.puts++; insert(key, ent, true, true); },
    precompileMods,   // §2.461 手動觸發背景預編（preload/import 已自動觸發）
    busyStats() { return { preQueue: modPreQueue.length, preActive: modPreActive, preDone: stats.modPrecompiled, preTotal: stats.modPrecompileQueued, preloading }; },   // 標題列忙碌狀態（worker 每 250ms 讀，須便宜：不建 groups）
    // 啟動預載：只收現行版本、且只收目前 app 與無標籤條目進記憶體；其他遊戲的條目
    // 留在後端不載入（上限 512 MB 全載進 RAM 是執行中記憶體的大頭之一，下次玩那款
    // 再載）。共用 DLL 區塊若標在其他 app 名下，這次 miss 重編、put 時改標目前 app。
    // 依 lastUsed 舊→新插入（LRU 序正確），超量淘汰最舊；舊版本條目順手刪。
    // 後端支援 loadEach（IndexedDB cursor）時逐條串流，不把全部條目一次讀進記憶體。
    async preload() {
      const t0 = now(); preloading = true;
      try {
        if (!backend) { stats.preloadMs = 0; return 0; }
        const rows = [];
        const consider = (r) => {
          if (!r || typeof r.key !== 'string') return;
          if (!r.key.startsWith(prefix)) { backendDel(r.key); return; }
          const app = normApp(r.app);
          if (appId && app && app !== appId) { otherAdd(r.key, app, r.bytes ? r.bytes.length : 0, r.lastUsed); return; }   // 其他 app：bytes 留在後端不占 RAM，只記 metadata 供總量淘汰
          rows.push(r);
        };
        try {
          if (typeof backend.loadEach === 'function') await backend.loadEach(consider);
          else for (const r of (await backend.loadAll()) || []) consider(r);
        } catch (_) { stats.backendErrors++; }
        rows.sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
        for (const r of rows) {
          if (map.has(r.key)) continue;   // §2.277 背景 preload：執行期已編譯 put 的同 key 較新，不覆蓋也不動 LRU 序
          if (insert(r.key, r, false)) stats.preloaded++;
        }
        rows.length = 0;
        evict();   // 目前 app 沒載入任何條目時，也要執行後端總量上限
        stats.preloadMs = now() - t0;
        precompileMods();   // §2.461
        return stats.preloaded;
      } finally { preloading = false; }
    },
    // 等待後端寫入落盤（有界；逾時不擋結束，快取遺失只是下次 miss）
    async flush(timeoutMs = 2000) {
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
      hv.setUint32(9, map.size, true);
      parts.push(head);
      for (const [key, ent] of map) {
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
      return { ...stats, entries: map.size, bytes: totalBytes, maxBytes, maxEntries, appId, groups, pending: pending.size, modPrecompileQueue: modPreQueue.length, modPrecompileActive: modPreActive, preloading };
    },
  };
}

// IndexedDB 後端（瀏覽器 Worker 可用；Node 無 indexedDB 時回 null，呼叫端當無快取）。
// 單一 object store 'tcache'，keyPath 'key'，值 {key, bytes(Uint8Array), escRecs, reexec, lastUsed}。
function createIndexedDbBackend(opts = {}) {
  const idb = opts.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
  if (!idb) return null;
  const dbName = opts.dbName || 'fa-wine-tcache';
  let dbP = null;
  const open = () => {
    if (!dbP) {
      dbP = new Promise((resolve, reject) => {
        const req = idb.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('tcache')) db.createObjectStore('tcache', { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbP;
  };
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction('tcache', mode);
      const store = t.objectStore('tcache');
      let out;
      try { out = fn(store); } catch (e) { reject(e); return; }
      t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('idb abort'));
    });
  };
  return {
    loadAll: () => tx('readonly', (s) => s.getAll()),
    // 逐條串流（cursor）：preload 只留目前 app 的條目，其他遊戲的 bytes 不必整包進 RAM
    loadEach: async (fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction('tcache', 'readonly');
        const req = t.objectStore('tcache').openCursor();
        req.onsuccess = () => { const cur = req.result; if (!cur) return; try { fn(cur.value); } catch (_) { /* 單條壞掉不擋其餘 */ } cur.continue(); };
        req.onerror = () => reject(req.error);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('idb abort'));
      });
    },
    put: (ent) => tx('readwrite', (s) => s.put(ent)),
    del: (key) => tx('readwrite', (s) => s.delete(key)),
  };
}

module.exports = { createTcache, createIndexedDbBackend };
