'use strict';
// §2.216 翻譯快取持久化層：同步 get/put（x86_jit makeFactory 的 cpu.translationCache 介面）
// ＋非同步後端（瀏覽器 IndexedDB／測試 fake／宿主 FAP 檔案經 export-import）。
// 設計：啟動時 preload 現行 TCACHE_VERSION 的條目進記憶體 Map（get 只查 Map，零 await）；
// put 進 Map 後 fire-and-forget 寫後端（pending 佇列可 flush）；LRU 以 Map 插入序維護，
// 超過 maxBytes/maxEntries 從最舊淘汰並同步刪後端。正確性不依賴快取：任何後端錯誤都吞掉當 miss。
// export/import：整包 bundle（magic FATC1）供宿主存進使用者提供的 FAP／檔案再帶回，
// 版本不符或損壞整包拒絕（不部分匯入）。

const MAGIC = 'FATC1';

function createTcache(opts = {}) {
  const version = opts.version | 0;
  const prefix = 'tc' + version + '-';
  const maxBytes = opts.maxBytes || 128 * 1024 * 1024;   // 實測 WinQuake 1614 條＝78MB wasm（§2.216），32MB 會淘汰大半
  const maxEntries = opts.maxEntries || 8192;
  const backend = opts.backend || null;
  const now = opts.now || (() => Date.now());
  const map = new Map();   // key -> {bytes, escRecs, reexec, lastUsed}；插入序＝LRU 序（舊→新）
  let totalBytes = 0;
  const pending = new Set();
  const stats = { preloaded: 0, preloadMs: 0, puts: 0, evicted: 0, backendErrors: 0, imported: 0, exported: 0 };

  const track = (p) => {
    if (!p || typeof p.then !== 'function') return;
    const q = p.catch(() => { stats.backendErrors++; });
    pending.add(q);
    q.then(() => pending.delete(q));
  };
  const backendPut = (key, ent) => { if (backend) { try { track(backend.put({ key, bytes: ent.bytes, escRecs: ent.escRecs, reexec: ent.reexec, lastUsed: ent.lastUsed })); } catch (_) { stats.backendErrors++; } } };
  const backendDel = (key) => { if (backend) { try { track(backend.del(key)); } catch (_) { stats.backendErrors++; } } };

  function evict() {
    while (map.size > maxEntries || totalBytes > maxBytes) {
      const k = map.keys().next().value;
      if (k === undefined) break;
      totalBytes -= map.get(k).bytes.length;
      map.delete(k);
      stats.evicted++;
      backendDel(k);
    }
  }
  function insert(key, ent, writeBackend) {
    if (!key.startsWith(prefix) || !ent || !ent.bytes || !ent.bytes.length) return false;
    const bytes = ent.bytes instanceof Uint8Array ? ent.bytes : new Uint8Array(ent.bytes);
    if (bytes.length > maxBytes) return false;   // 單條大於上限永遠放不下，不淘汰全表陪葬
    const old = map.get(key);
    if (old) { totalBytes -= old.bytes.length; map.delete(key); }
    const rec = { bytes, escRecs: ent.escRecs || [], reexec: !!ent.reexec, lastUsed: ent.lastUsed || now() };
    map.set(key, rec);
    totalBytes += bytes.length;
    evict();
    if (writeBackend && map.has(key)) backendPut(key, rec);
    return map.has(key);
  }

  return {
    // cpu.translationCache 同步介面
    get(key) {
      const ent = map.get(key);
      if (!ent) return null;
      map.delete(key); map.set(key, ent);   // touch：移到最新
      ent.lastUsed = now();
      return ent;
    },
    put(key, ent) { stats.puts++; insert(key, ent, true); },
    // 啟動預載：後端全部條目只收現行版本、依 lastUsed 舊→新插入（LRU 序正確），超量淘汰最舊。
    // 舊版本條目順手刪（永遠不會命中，留著只佔配額）。
    async preload() {
      const t0 = now();
      if (!backend) { stats.preloadMs = 0; return 0; }
      let rows = [];
      try { rows = (await backend.loadAll()) || []; } catch (_) { stats.backendErrors++; }
      rows.sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
      for (const r of rows) {
        if (!r || typeof r.key !== 'string') continue;
        if (!r.key.startsWith(prefix)) { backendDel(r.key); continue; }
        if (map.has(r.key)) continue;   // §2.277 背景 preload：執行期已編譯 put 的同 key 較新，不覆蓋也不動 LRU 序
        if (insert(r.key, r, false)) stats.preloaded++;
      }
      stats.preloadMs = now() - t0;
      return stats.preloaded;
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
        const mb = enc.encode(JSON.stringify({ escRecs: ent.escRecs, reexec: ent.reexec, lastUsed: ent.lastUsed }));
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
        rows.push({ key, bytes, escRecs: meta.escRecs || [], reexec: !!meta.reexec, lastUsed: meta.lastUsed || 0 });
      }
      rows.sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
      let n = 0;
      for (const r of rows) if (insert(r.key, r, true)) n++;
      stats.imported += n;
      return n;
    },
    stats() {
      return { ...stats, entries: map.size, bytes: totalBytes, maxBytes, maxEntries, pending: pending.size };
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
    put: (ent) => tx('readwrite', (s) => s.put(ent)),
    del: (key) => tx('readwrite', (s) => s.delete(key)),
  };
}

module.exports = { createTcache, createIndexedDbBackend };
