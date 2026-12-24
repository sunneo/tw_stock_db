// FAP 檔案系統的 worker（頁面端 fapfs_transport.js 把這個檔案內嵌成字串常數 WORKER_SRC 啟動；不能用 function.toString()，建置的壓縮器會改掉變數名稱）
// 頁面在啟動前先設定 self.__FAPFS_OFF（共享記憶體各區的位移與大小）。
let sab = null, ctrl = null, u8 = null, root = null, writable = false; const writers = new Map();
const OFF = self.__FAPFS_OFF; const enc = new TextEncoder(), dec = new TextDecoder();
const parts = (p) => String(p).split('/').filter(Boolean);
const errOf = (e) => ({ code: e && e.name === 'NotFoundError' ? 'ENOENT' : e && e.name === 'TypeMismatchError' ? 'ENOTDIR' : e && e.name === 'NotAllowedError' ? 'EACCES' : e && e.name === 'InvalidModificationError' ? 'ENOTEMPTY' : e && e.name === 'QuotaExceededError' ? 'ENOSPC' : (e && e.code) || 'EIO', message: String((e && e.message) || e) });
async function dirOf(ps) { let h = root; for (const s of ps) h = await h.getDirectoryHandle(s); return h; }
async function resolve(p) {
    const ps = parts(p); if (!ps.length) return { kind: 'directory', handle: root };
    let parent; try { parent = await dirOf(ps.slice(0, -1)); } catch (e) { if (e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null; throw e; }
    const name = ps[ps.length - 1];
    try { return { kind: 'file', handle: await parent.getFileHandle(name), parent, name }; } catch (e) { if (!e || (e.name !== 'TypeMismatchError' && e.name !== 'NotFoundError')) throw e; if (e.name === 'NotFoundError') return null; }
    try { return { kind: 'directory', handle: await parent.getDirectoryHandle(name), parent, name }; } catch (e) { if (e && e.name === 'NotFoundError') return null; throw e; }
}
const reply = (state, json, bytes) => {
    const j = enc.encode(JSON.stringify(json || {})); if (j.length > OFF.RES_JSON) { const e = enc.encode(JSON.stringify({ error: { code: 'EIO', message: '回應太大' } })); u8.set(e, OFF.OFF_RES_JSON); Atomics.store(ctrl, 3, e.length); Atomics.store(ctrl, 4, 0); Atomics.store(ctrl, 0, 3); Atomics.notify(ctrl, 0); return; }
    u8.set(j, OFF.OFF_RES_JSON); Atomics.store(ctrl, 3, j.length); const b = bytes ? bytes.length : 0; if (b) u8.set(bytes, OFF.OFF_RES_BYTES); Atomics.store(ctrl, 4, b); Atomics.store(ctrl, 0, state); Atomics.notify(ctrl, 0); // 呼叫端在工作執行緒（Wine）時用 Atomics.wait 睡著等
};
const ops = {
    async stat(r) { const x = await resolve(r.path); if (!x) return { json: { st: null } }; if (x.kind === 'directory') return { json: { st: { kind: 'directory', size: 0, mtime: 0 } } }; const f = await x.handle.getFile(); return { json: { st: { kind: 'file', size: f.size, mtime: f.lastModified } } }; },
    async list(r) { const x = await resolve(r.path); if (!x || x.kind !== 'directory') return { json: { entries: null } }; const out = []; let i = 0; for await (const [name, h] of x.handle.entries()) { if (i++ < r.offset) continue; if (out.length >= r.limit) return { json: { entries: out, more: true } }; out.push({ name, kind: h.kind }); } return { json: { entries: out, more: false } }; },
    async read(r) { const x = await resolve(r.path); if (!x || x.kind !== 'file') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); const f = await x.handle.getFile(); const buf = new Uint8Array(await f.slice(r.start, Math.min(r.end, r.start + OFF.RES_BYTES)).arrayBuffer()); return { json: { size: f.size, mtime: f.lastModified }, bytes: buf }; },
    async wBegin(r) {
        if (!writable) throw Object.assign(new Error('唯讀'), { code: 'EROFS' }); const ps = parts(r.path); const x = await resolve(r.path);
        if (x && x.kind === 'directory') throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });
        if (!r.force) { if (x) { const f = await x.handle.getFile(); if (!r.expect || f.size !== r.expect.size || f.lastModified !== r.expect.mtime) return { json: { conflict: true, size: f.size, mtime: f.lastModified } }; } else if (r.expect) return { json: { conflict: true, size: 0, mtime: 0 } }; }
        const parent = await dirOf(ps.slice(0, -1)); const fh = await parent.getFileHandle(ps[ps.length - 1], { create: true }); const w = await fh.createWritable({ keepExistingData: false }); writers.set(r.path, { w, fh }); return { json: { ok: true } };
    },
    async wChunk(r, bytes) { const o = writers.get(r.path); if (!o) throw Object.assign(new Error('沒有進行中的寫入'), { code: 'EIO' }); await o.w.write(bytes.slice()); return { json: { ok: true } }; },
    async wEnd(r) { const o = writers.get(r.path); if (!o) throw Object.assign(new Error('沒有進行中的寫入'), { code: 'EIO' }); writers.delete(r.path); await o.w.close(); const f = await o.fh.getFile(); return { json: { ok: true, size: f.size, mtime: f.lastModified } }; },
    async wAbort(r) { const o = writers.get(r.path); if (o) { writers.delete(r.path); try { await o.w.abort(); } catch (_) { /* 已結束 */ } } return { json: { ok: true } }; },
    async mkdir(r) { if (!writable) throw Object.assign(new Error('唯讀'), { code: 'EROFS' }); const ps = parts(r.path); const parent = await dirOf(ps.slice(0, -1)); await parent.getDirectoryHandle(ps[ps.length - 1], { create: true }); return { json: { ok: true } }; },
    async rmdir(r) { if (!writable) throw Object.assign(new Error('唯讀'), { code: 'EROFS' }); const ps = parts(r.path); const parent = await dirOf(ps.slice(0, -1)); await parent.removeEntry(ps[ps.length - 1], { recursive: false }); return { json: { ok: true } }; },
    async remove(r) { if (!writable) throw Object.assign(new Error('唯讀'), { code: 'EROFS' }); const ps = parts(r.path); const parent = await dirOf(ps.slice(0, -1)); await parent.removeEntry(ps[ps.length - 1]); return { json: { ok: true } }; },
    async setWritable(r) { writable = !!r.writable; return { json: { ok: true } }; },
};
// ---- IndexedDB 後端（init 給 idb＝資料庫名稱）：沒有 OPFS 時的私有檔案系統，同一套操作 ----
// meta：路徑 → { kind, size, mtime, gen, n }；blocks：[gen, i] → 1 MB 一塊；pend：寫到一半的 gen。
// 寫入先把新內容放進新的 gen，最後用一個交易換掉 meta 並刪舊塊：中途被結束時看到的仍是完整的舊檔，孤兒塊下次開啟時清掉。
const IDB_BLOCK = 1024 * 1024; let db = null;
const idbReq = (q) => new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
const idbTx = (stores, mode, fn) => new Promise((ok, no) => { const t = db.transaction(stores, mode); let v; t.oncomplete = () => ok(v); t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('IndexedDB 交易中止')); Promise.resolve(fn(...stores.map((n) => t.objectStore(n)))).then((x) => { v = x; }, (e) => { try { t.abort(); } catch (_) { /* 已結束 */ } no(e); }); });
const idbPath = (p) => '/' + parts(p).join('/');
const codeErr = (c, m) => Object.assign(new Error(m || c), { code: c });
const genRange = (g) => IDBKeyRange.bound([g, 0], [g, Infinity]);
async function idbOpen(name) {
    db = await new Promise((ok, no) => { const q = indexedDB.open(name, 1); q.onupgradeneeded = () => { const d = q.result; const m = d.createObjectStore('meta', { keyPath: 'path' }); m.createIndex('parent', 'parent'); d.createObjectStore('blocks'); d.createObjectStore('pend'); }; q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    db.onversionchange = () => { try { db.close(); } catch (_) { /* 已關 */ } };
    // 寫到一半的殘留：超過一分鐘的才清（可能是另一個分頁正在寫）
    await idbTx(['pend', 'blocks'], 'readwrite', async (pend, blocks) => { const ks = await idbReq(pend.getAllKeys()), vs = await idbReq(pend.getAll()); ks.forEach((g, i) => { if (Date.now() - vs[i] > 60000) { blocks.delete(genRange(g)); pend.delete(g); } }); });
}
const idbOps = {
    async stat(r) { const p = idbPath(r.path); if (p === '/') return { json: { st: { kind: 'directory', size: 0, mtime: 0 } } }; const m = await idbTx(['meta'], 'readonly', (s) => idbReq(s.get(p))); return { json: { st: m ? { kind: m.kind, size: m.size, mtime: m.mtime } : null } }; },
    async list(r) {
        const p = idbPath(r.path); if (p !== '/') { const m = await idbTx(['meta'], 'readonly', (s) => idbReq(s.get(p))); if (!m || m.kind !== 'directory') return { json: { entries: null } }; }
        const all = await idbTx(['meta'], 'readonly', (s) => idbReq(s.index('parent').getAll(p))); return { json: { entries: all.slice(r.offset, r.offset + r.limit).map((m) => ({ name: m.path.slice(m.path.lastIndexOf('/') + 1), kind: m.kind })), more: all.length > r.offset + r.limit } };
    },
    async read(r) {
        const p = idbPath(r.path); return idbTx(['meta', 'blocks'], 'readonly', async (ms, bs) => {
            const m = await idbReq(ms.get(p)); if (!m || m.kind !== 'file') throw codeErr('ENOENT'); const start = r.start, end = Math.min(r.end, m.size, start + OFF.RES_BYTES), buf = new Uint8Array(Math.max(0, end - start));
            if (end > start) { const a = Math.floor(start / IDB_BLOCK), b = Math.floor((end - 1) / IDB_BLOCK); const got = await idbReq(bs.getAll(IDBKeyRange.bound([m.gen, a], [m.gen, b]))); if (got.length !== b - a + 1) throw codeErr('EIO', '內容缺塊'); got.forEach((x, k) => { const at = (a + k) * IDB_BLOCK, from = Math.max(start, at), to = Math.min(end, at + x.length); buf.set(x.subarray(from - at, to - at), from - start); }); }
            return { json: { size: m.size, mtime: m.mtime }, bytes: buf };
        });
    },
    async wBegin(r) {
        const p = idbPath(r.path), par = p.slice(0, p.lastIndexOf('/')) || '/'; const [m, d] = await idbTx(['meta'], 'readonly', async (s) => [await idbReq(s.get(p)), par === '/' ? { kind: 'directory' } : await idbReq(s.get(par))]);
        if (m && m.kind === 'directory') throw codeErr('EISDIR'); if (!d || d.kind !== 'directory') throw codeErr('ENOENT');
        if (!r.force) { if (m) { if (!r.expect || m.size !== r.expect.size || m.mtime !== r.expect.mtime) return { json: { conflict: true, size: m.size, mtime: m.mtime } }; } else if (r.expect) return { json: { conflict: true, size: 0, mtime: 0 } }; }
        const gen = Date.now().toString(36) + Math.random().toString(36).slice(2); await idbTx(['pend'], 'readwrite', (s) => { s.put(Date.now(), gen); }); writers.set(r.path, { gen, n: 0, size: 0, rest: [], restN: 0, base: m ? { size: m.size, mtime: m.mtime } : null, force: r.force }); return { json: { ok: true } };
    },
    async _put(o, all) { // 湊滿一塊才寫（最後一塊除外）
        while (o.restN >= IDB_BLOCK || (all && o.restN)) { const n = Math.min(IDB_BLOCK, o.restN), b = new Uint8Array(n); let at = 0; while (at < n) { const x = o.rest[0], k = Math.min(x.length, n - at); b.set(x.subarray(0, k), at); at += k; if (k === x.length) o.rest.shift(); else o.rest[0] = x.subarray(k); } o.restN -= n; const i = o.n++; await idbTx(['blocks'], 'readwrite', (s) => { s.put(b, [o.gen, i]); }); }
    },
    async wChunk(r, bytes) { const o = writers.get(r.path); if (!o) throw codeErr('EIO', '沒有進行中的寫入'); o.rest.push(bytes); o.restN += bytes.length; o.size += bytes.length; await idbOps._put(o, false); return { json: { ok: true } }; },
    async wEnd(r) {
        const o = writers.get(r.path); if (!o) throw codeErr('EIO', '沒有進行中的寫入'); await idbOps._put(o, true); writers.delete(r.path); const p = idbPath(r.path);
        return idbTx(['meta', 'blocks', 'pend'], 'readwrite', async (ms, bs, ps) => {
            const m = await idbReq(ms.get(p)); if (!o.force && ((m && (!o.base || m.size !== o.base.size || m.mtime !== o.base.mtime)) || (!m && o.base))) { bs.delete(genRange(o.gen)); ps.delete(o.gen); return { json: { conflict: true, size: m ? m.size : 0, mtime: m ? m.mtime : 0 } }; }
            const mtime = Math.max(Date.now(), m ? m.mtime + 1 : 0); ms.put({ path: p, parent: p.slice(0, p.lastIndexOf('/')) || '/', kind: 'file', size: o.size, mtime, gen: o.gen, n: o.n }); if (m && m.gen) bs.delete(genRange(m.gen)); ps.delete(o.gen); return { json: { ok: true, size: o.size, mtime } };
        });
    },
    async wAbort(r) { const o = writers.get(r.path); if (o) { writers.delete(r.path); await idbTx(['blocks', 'pend'], 'readwrite', (b, s) => { b.delete(genRange(o.gen)); s.delete(o.gen); }); } return { json: { ok: true } }; },
    async mkdir(r) { const p = idbPath(r.path); return idbTx(['meta'], 'readwrite', async (s) => { const m = await idbReq(s.get(p)); if (m && m.kind === 'file') throw codeErr('EEXIST'); if (!m) s.put({ path: p, parent: p.slice(0, p.lastIndexOf('/')) || '/', kind: 'directory', size: 0, mtime: Date.now() }); return { json: { ok: true } }; }); },
    async rmdir(r) { const p = idbPath(r.path); return idbTx(['meta'], 'readwrite', async (s) => { if (await idbReq(s.index('parent').count(p))) throw codeErr('ENOTEMPTY'); s.delete(p); return { json: { ok: true } }; }); },
    async remove(r) { const p = idbPath(r.path); return idbTx(['meta', 'blocks'], 'readwrite', async (s, b) => { const m = await idbReq(s.get(p)); if (!m) throw codeErr('ENOENT'); if (m.kind === 'directory') throw codeErr('EISDIR'); s.delete(p); b.delete(genRange(m.gen)); return { json: { ok: true } }; }); },
    async setWritable() { return { json: { ok: true } }; },
};
let use = ops;
const waitChange = async (from) => { const r = Atomics.waitAsync(ctrl, 0, from); if (r.async) await r.value; };
async function loop() {
    for (;;) {
        const s = Atomics.load(ctrl, 0);
        if (s === 0) { await waitChange(0); continue; }
        if (s === 2 || s === 3) { await waitChange(s); continue; } // 等頁面端讀完、把狀態還原成 0
        // s === 1：有請求
        let req, bytes = null;
        try {
            req = JSON.parse(dec.decode(u8.slice(OFF.OFF_REQ_JSON, OFF.OFF_REQ_JSON + Atomics.load(ctrl, 1)))); const bl = Atomics.load(ctrl, 2); if (bl) bytes = u8.slice(OFF.OFF_REQ_BYTES, OFF.OFF_REQ_BYTES + bl);
            if (!use[req.op] || req.op[0] === '_') throw Object.assign(new Error('不認得的操作 ' + req.op), { code: 'ENOSYS' });
            const res = await use[req.op](req, bytes); reply(2, res.json, res.bytes);
        } catch (e) { const er = errOf(e); const j = enc.encode(JSON.stringify({ error: er })); u8.set(j, OFF.OFF_RES_JSON); Atomics.store(ctrl, 3, j.length); Atomics.store(ctrl, 4, 0); Atomics.store(ctrl, 0, 3); Atomics.notify(ctrl, 0); }
    }
}
// 預讀：Wine 循序讀檔時請頁面轉來「下一塊」，讀好放在預讀區等它來拿（格式與狀態見 fapfs_transport.js 的 putAhead）
async function ahead(d) {
    if (!OFF.OFF_AH_JSON || Atomics.compareExchange(ctrl, 5, 0, 1) !== 0) return; let j = { path: d.path, start: d.start, len: 0 };
    try { const r = await use.read({ path: d.path, start: d.start, end: Math.min(d.end, d.start + OFF.AH_BYTES) }); u8.set(r.bytes, OFF.OFF_AH_BYTES); j = { path: d.path, start: d.start, len: r.bytes.length, size: r.json.size, mtime: r.json.mtime }; } catch (_) { /* 失敗就讓呼叫端自己讀 */ }
    const b = enc.encode(JSON.stringify(j)); u8.set(b, OFF.OFF_AH_JSON); Atomics.store(ctrl, 6, b.length); Atomics.store(ctrl, 5, 2); Atomics.notify(ctrl, 5);
}
self.onmessage = (ev) => {
    const d = ev.data; if (d && d.type === 'ahead') { ahead(d); return; }
    if (d && d.type === 'init') { sab = d.sab; ctrl = new Int32Array(sab, 0, 8); u8 = new Uint8Array(sab); root = d.handle; writable = !!d.writable; if (d.idb) { use = idbOps; idbOpen(d.idb).then(() => { self.postMessage({ ready: true }); loop(); }, (e) => self.postMessage({ failed: String((e && e.message) || e) })); return; } self.postMessage({ ready: true }); loop(); }
};
