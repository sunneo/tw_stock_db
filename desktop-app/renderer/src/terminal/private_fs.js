/* 終端機的私有檔案系統（純 JS，UMD）：內建範例的更新規則、重置時的 FAP 防護、/work 的永久保存。
 *
 *   guard(fs, isExternal)  所有重置與 sync 的寫入／刪除都經過這一層：路徑正規化後落在 /mnt 或任何真實資料夾掛載時一律丟 EPERM，
 *                          包含經由連結（link(path) 回傳目標）指過去的。重置絕不刪改使用者授權的資料夾，擋在最底層，不靠呼叫端記得檢查。
 *   syncSeeds(o)           內建檔更新到目前版本：沒改過→更新；改過→保留（force 才更新且先備份）；使用者刪掉的 sync 不補、reset 才補；
 *                          新版移除的，沒改過才刪；沒有紀錄的舊安裝與已知舊版比對，判不出就當改過；使用者自己新增的檔案完全不碰。
 *   TreeMirror             記憶體檔案樹 ⇄ 永久儲存（FapMountFs，後端可以是 OPFS／IndexedDB／使用者選的資料夾）。沒改過的內建檔不存。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaPrivFs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const norm = (p) => { const st = []; for (const x of String(p).split('/')) { if (!x || x === '.') continue; if (x === '..') st.pop(); else st.push(x); } return '/' + st.join('/'); };
    const parent = (p) => { const i = p.lastIndexOf('/'); return i > 0 ? p.slice(0, i) : '/'; };
    const err = (code, msg) => { const e = new Error(code + '：' + msg); e.code = code; return e; };
    const isDir = (st) => (st.mode & 0o170000) === 0o040000;
    // 檢查碼：只用來判斷「有沒有被改過」（53 位元＋長度），不是安全用途
    function hash(b) { let a = 0xdeadbeef ^ b.length, c = 0x41c6ce57 ^ b.length; for (let i = 0; i < b.length; i++) { a = Math.imul(a ^ b[i], 2654435761); c = Math.imul(c ^ b[i], 1597334677); } a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(c ^ (c >>> 13), 3266489909); c = Math.imul(c ^ (c >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return b.length.toString(36) + '-' + (4294967296 * (2097151 & c) + (a >>> 0)).toString(36); }

    const F = { // 契約（wasi-sh store）上的小工具
        stat(fs, p) { try { return fs.statSync(p); } catch (_) { return null; } },
        read(fs, p) { const n = fs.statSync(p).size, b = new Uint8Array(n); if (n) fs.readSync(p, b, 0, n); return b; },
        mkdirs(fs, p) { if (p === '/' || F.stat(fs, p)) return; F.mkdirs(fs, parent(p)); fs.mkdirSync(p); },
        write(fs, p, b) { if (fs.replaceSync) { F.mkdirs(fs, parent(p)); fs.replaceSync(p, b); return; } if (F.stat(fs, p)) fs.unlinkSync(p); else F.mkdirs(fs, parent(p)); fs.createFileSync(p); if (b.length) fs.writeSync(p, b, 0); },
        walk(fs, root, skip, out) { out = out || { files: [], dirs: [] }; let ns; try { ns = fs.readdirSync(root); } catch (_) { return out; } for (const n of ns) { if (n === '.' || n === '..') continue; const p = (root === '/' ? '' : root) + '/' + n; if (skip && skip(p)) continue; const st = F.stat(fs, p); if (!st) continue; if (isDir(st)) { out.dirs.push(p); F.walk(fs, p, skip, out); } else out.files.push([p, st]); } return out; },
    };

    function guard(fs, isExternal, link) {
        const real = (p) => { let q = norm(p); for (let i = 0; link && i < 16; i++) { const t = link(q); if (!t) break; q = norm(t); } return q; };
        const ck = (p) => { for (const q of [norm(p), real(p)]) if (q === '/mnt' || q.startsWith('/mnt/') || (isExternal && isExternal(q))) throw err('EPERM', '重置與 sync 不可改動真實資料夾：' + p); return p; };
        const external = (p) => { try { ck(p); return false; } catch (_) { return true; } };
        return {
            external, statSync: (p) => fs.statSync(p), readdirSync: (p) => fs.readdirSync(p), readSync: (p, b, s, e) => fs.readSync(p, b, s, e),
            createFileSync: (p) => fs.createFileSync(ck(p)), writeSync: (p, b, o) => fs.writeSync(ck(p), b, o), mkdirSync: (p) => fs.mkdirSync(ck(p)), touchSync: (p, m) => fs.touchSync(ck(p), m),
            unlinkSync: (p) => fs.unlinkSync(ck(p)), rmdirSync: (p) => fs.rmdirSync(ck(p)), renameSync: (a, b) => fs.renameSync(ck(a), ck(b)),
        };
    }

    /** o：{ fs（一定要是 guard() 包過的）, root, seeds: { 相對路徑: Uint8Array }, version, record: {version, files:{rel:hash}}|null, known: {rel:[hash]}, mode:'sync'|'reset', force, stamp }
     *  回傳 { record, upToDate, updated, added, kept, skipped, removed, backups }；kept＝改過而保留、skipped＝[路徑, 原因] */
    function syncSeeds(o) {
        const { fs, root, seeds, version } = o, reset = o.mode === 'reset', known = o.known || {}, rec = o.record || null, out = { record: rec, upToDate: false, updated: [], added: [], kept: [], skipped: [], removed: [], backups: [] };
        if (fs.external(root)) { out.skipped.push([root, '在真實資料夾裡，不更新也不刪除']); return out; }
        if (rec && rec.version === version && !reset && !o.force) { out.upToDate = true; return out; }
        const files = {}, fresh = !rec && !F.stat(fs, root), old = (rel, h) => (rec ? rec.files[rel] : (known[rel] || []).includes(h) ? h : null);
        for (const [rel, data] of Object.entries(seeds)) {
            const p = root + '/' + rel, want = hash(data); if (fs.external(p)) { out.skipped.push([p, '在真實資料夾裡']); continue; }
            const st = F.stat(fs, p);
            if (!st) {
                const had = rec ? rec.files[rel] !== undefined : !fresh && !!known[rel];
                if (had && !reset) { out.skipped.push([p, '使用者已刪除']); files[rel] = rec ? rec.files[rel] : want; continue; }
                F.write(fs, p, data); out.added.push(p); files[rel] = want; continue;
            }
            if (isDir(st)) { out.kept.push(p); continue; }
            const cur = F.read(fs, p), h = hash(cur); if (h === want) { files[rel] = want; continue; }
            if (old(rel, h) === h) { F.write(fs, p, data); out.updated.push(p); files[rel] = want; continue; }
            if (!o.force) { out.kept.push(p); files[rel] = rec && rec.files[rel] !== undefined ? rec.files[rel] : want; continue; }
            let b = p + '.bak-' + (o.stamp || 'old'), i = 1; while (F.stat(fs, b)) b = p + '.bak-' + (o.stamp || 'old') + '-' + (++i);
            F.write(fs, b, cur); F.write(fs, p, data); out.backups.push(b); out.updated.push(p); files[rel] = want;
        }
        const gone = rec ? Object.keys(rec.files) : Object.keys(known);
        for (const rel of gone) if (!(rel in seeds)) { const p = root + '/' + rel; if (fs.external(p)) continue; const st = F.stat(fs, p); if (!st || isDir(st)) continue; const h = hash(F.read(fs, p)); if (old(rel, h) === h) { fs.unlinkSync(p); out.removed.push(p); } else out.kept.push(p); }
        out.record = { version, files }; return out;
    }
    const seedVersion = (seeds) => { let a = 0; for (const k of Object.keys(seeds).sort()) { const h = k + ':' + hash(seeds[k]); for (let i = 0; i < h.length; i++) a = (Math.imul(a, 31) + h.charCodeAt(i)) | 0; } return (a >>> 0).toString(36) + '.' + Object.keys(seeds).length; };

    const META = '/.fa-meta.json'; // 永久儲存裡的紀錄：{ v:1, seeds:{version, files}, deleted:[] }
    class TreeMirror {
        /** mem＝記憶體檔案系統、store＝FapMountFs、root＝保存的樹（/work）、base＝儲存裡的位置、seeds＝{ 絕對路徑: 檢查碼 }（沒改過的內建檔不存） */
        constructor(o) { this.mem = o.mem; this.store = o.store; this.root = o.root; this.base = o.base || ''; this.seeds = o.seeds || {}; this.last = new Map(); this.dirs = new Set(); this.record = null; this.stats = { loaded: 0, bytes: 0, written: 0, deleted: 0, conflicts: 0 }; }
        _to(p) { return this.base + p.slice(this.root.length) || '/'; }
        _sig(st) { return st.ino + ':' + st.size + ':' + st.mtimeMs; }
        /** 開終端機時：把保存的內容疊到剛種好內建檔的記憶體樹上。maxBytes 以上的檔案不載入（回傳清單，仍留在儲存裡） */
        load(maxBytes) {
            const tooBig = []; let meta = null; try { meta = JSON.parse(new TextDecoder().decode(F.read(this.store, META))); } catch (_) { meta = null; }
            this.record = meta && meta.v === 1 ? meta : { v: 1, seeds: null, deleted: [] };
            const base = this.base || '/'; const t = F.walk(this.store, base, (p) => p === META);
            for (const d of t.dirs) { const p = this.root + d.slice(this.base.length); F.mkdirs(this.mem, p); }
            for (const [s, st] of t.files) { const p = this.root + s.slice(this.base.length); if (maxBytes && this.stats.bytes + st.size > maxBytes) { tooBig.push([p, st.size]); continue; } F.write(this.mem, p, F.read(this.store, s)); this.stats.loaded++; this.stats.bytes += st.size; }
            for (const p of this.record.deleted || []) if (F.stat(this.mem, p)) this.mem.unlinkSync(p);
            this.big = new Set(tooBig.map((x) => x[0])); const now = F.walk(this.mem, this.root); this.dirs = new Set(now.dirs); for (const [p, st] of now.files) this.last.set(p, this._sig(st)); return { tooBig };
        }
        /** 每個指令結束：只寫有變的。回傳 { written, deleted, conflicts, errors } */
        flush(force) {
            const t = F.walk(this.mem, this.root), seen = new Set(), pushed = []; let meta = false;
            for (const d of t.dirs) if (!this.dirs.has(d)) { F.mkdirs(this.store, this._to(d)); this.dirs.add(d); }
            for (const [p, st] of t.files) {
                seen.add(p); const sig = this._sig(st); if (this.last.get(p) === sig) continue; const b = F.read(this.mem, p), s = this._to(p);
                if (this.seeds[p] && hash(b) === this.seeds[p]) { if (F.stat(this.store, s)) this.store.unlinkSync(s); } else { F.mkdirs(this.store, parent(s)); this.store.replaceSync(s, b); pushed.push([p, s]); }
                this.last.set(p, sig);
            }
            for (const p of [...this.last.keys()]) if (!seen.has(p)) { this.last.delete(p); const s = this._to(p); if (F.stat(this.store, s)) this.store.unlinkSync(s); }
            const del = Object.keys(this.seeds).filter((p) => !seen.has(p)).sort(); const had = this.record.deleted || [];
            if (JSON.stringify(del) !== JSON.stringify(had)) { let cur = had; try { this.store.newEpoch(); cur = JSON.parse(new TextDecoder().decode(F.read(this.store, META))).deleted || []; } catch (_) { /* 還沒有紀錄 */ } const s = new Set(cur); for (const p of del) if (!had.includes(p)) s.add(p); for (const p of had) if (!del.includes(p)) s.delete(p); this.record.deleted = del; this.savedDeleted = [...s].sort(); meta = true; }
            if (meta || this.metaDirty) { this.store.replaceSync(META, new TextEncoder().encode(JSON.stringify(Object.assign({}, this.record, { deleted: this.savedDeleted || this.record.deleted || [] })))); this.metaDirty = false; }
            const r = this.store.dirtyCount() ? this.store.flush({ force: !!force }) : { written: 0, deleted: 0, conflicts: [], errors: [] };
            for (const d of [...this.dirs].sort((a, b) => b.length - a.length)) if (!t.dirs.includes(d)) { this.dirs.delete(d); try { this.store.rmdirSync(this._to(d)); } catch (_) { /* 還有另一個終端機的檔案 */ } }
            for (const [p, s] of pushed) if (r.conflicts.includes(s) || r.errors.some((e) => e.startsWith(s + ':'))) this.last.delete(p);   // 下次再試
            this.stats.written += r.written; this.stats.deleted += r.deleted; this.stats.conflicts += r.conflicts.length; return r;
        }
    }
    /** 刪光一棵樹（恢復原始狀態用）；fs 要是 guard() 包過的，或是本來就只裝私有內容的儲存。回傳 { files, bytes } */
    function removeTree(fs, root, keepRoot) { const t = F.walk(fs, root); let bytes = 0; for (const [p, st] of t.files) { bytes += st.size; fs.unlinkSync(p); } if (fs.flush) fs.flush({ force: true }); for (const d of t.dirs.sort((a, b) => b.length - a.length)) fs.rmdirSync(d); if (!keepRoot && root !== '/') { try { fs.rmdirSync(root); } catch (_) { /* 本來就沒有 */ } } return { files: t.files.length, bytes }; }

    // ---- tar（匯出／匯入用；ustar，超過 100 位元組的名稱用 GNU 長檔名）----
    function tar(entries) { // [[名稱, Uint8Array|null（資料夾）]]
        const enc = new TextEncoder(), out = []; const head = (name, size, type) => { const h = new Uint8Array(512), put = (o, s) => h.set(enc.encode(s), o); h.set(name.subarray(0, 100), 0); put(100, type === '5' ? '0000755\0' : '0000644\0'); put(108, '0000000\0'); put(116, '0000000\0'); put(124, size.toString(8).padStart(11, '0') + '\0'); put(136, '00000000000\0'); put(148, '        '); put(156, type); put(257, 'ustar\x0000'); let c = 0; for (const x of h) c += x; put(148, c.toString(8).padStart(6, '0') + '\0 '); return h; };
        const body = (b) => { out.push(b); if (b.length % 512) out.push(new Uint8Array(512 - b.length % 512)); };
        for (const [n, b] of entries) { const nm = enc.encode(b ? n : n + '/'); if (nm.length > 100) { const z = new Uint8Array(nm.length + 1); z.set(nm); out.push(head(enc.encode('././@LongLink'), z.length, 'L')); body(z); } out.push(head(nm, b ? b.length : 0, b ? '0' : '5')); if (b && b.length) body(b); }
        out.push(new Uint8Array(1024)); const all = new Uint8Array(out.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of out) { all.set(x, o); o += x.length; } return all;
    }
    function untar(u) {
        const dec = new TextDecoder(), out = [], str = (o, n) => { let e = o; while (e < o + n && u[e]) e++; return dec.decode(u.subarray(o, e)); }; let long = null;
        for (let p = 0; p + 512 <= u.length && u[p];) { const size = parseInt(str(p + 124, 12).trim() || '0', 8), type = String.fromCharCode(u[p + 156] || 48); let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : u[p + i]; if (sum !== parseInt(str(p + 148, 8).trim(), 8) || !Number.isFinite(size) || p + 512 + size > u.length) throw err('EINVAL', '匯入檔損壞或不是 tar'); const at = p + 512; p = at + Math.ceil(size / 512) * 512; if (type === 'L') { long = dec.decode(u.subarray(at, at + size)).replace(/\0+$/, ''); continue; } const name = long || (str(p - Math.ceil(size / 512) * 512 - 512 + 345, 155) ? str(at - 512 + 345, 155) + '/' : '') + str(at - 512, 100); long = null; if (type === '0' || type === '5') out.push([name.replace(/\/$/, ''), type === '5' ? null : u.slice(at, at + size)]); }
        return out;
    }

    /** 真實資料夾裡的一個子資料夾（使用者選「存在 File Access Point」時用；桌面版同步後端） */
    class SubBackend { constructor(be, pre) { this.be = be; this.pre = pre; } _p(p) { return this.pre + (p === '/' ? '' : p); } init() { let d = ''; for (const x of this.pre.split('/').filter(Boolean)) { d += '/' + x; if (!this.be.stat(d)) this.be.mkdir(d); } return this; } close() { this.be.close && this.be.close(); } stat(p) { return this.be.stat(this._p(p)); } list(p) { return this.be.list(this._p(p)); } read(p, s, e) { return this.be.read(this._p(p), s, e); } writeFile(p, b, x, f) { return this.be.writeFile(this._p(p), b, x, f); } mkdir(p) { return this.be.mkdir(this._p(p)); } rmdir(p) { return this.be.rmdir(this._p(p)); } remove(p) { return this.be.remove(this._p(p)); } }

    const KINDS = { opfs: '瀏覽器私有檔案系統（OPFS）', idb: 'IndexedDB', fap: '你選的資料夾', memory: '記憶體（不會保存）' }, DIR = 'fa-terminal', STATES = 'wine-states';
    /** 終端機私有檔案系統的存放位置。兩個分區：work（/work）與 c（Wine 的 C 槽與登錄檔）。三種後端同一個介面。
     *  o：{ T（FaFapFsTransport）, Fap（FaFapFs）, resolveFap(label) → rec（含 handle）, env（測試用，可換 navigator） } */
    class PrivateStore {
        constructor(o) { this.T = o.T; this.Fap = o.Fap; this.resolveFap = o.resolveFap; this.nav = o.nav || (typeof navigator !== 'undefined' ? navigator : {}); this.kind = null; this.label = null; this.reasons = []; this.work = null; this.locks = new Map(); }
        describe() { return KINDS[this.kind] + (this.label ? '：' + this.label : ''); }
        async _root(part) { if (part === STATES) return (await this.nav.storage.getDirectory()).getDirectoryHandle(STATES, { create: true }); return (await (await this.nav.storage.getDirectory()).getDirectoryHandle(DIR, { create: true })).getDirectoryHandle(part, { create: true }); }
        /** 開一個分區：port＝true 給 Wine 的工作執行緒用（MountPort），否則給頁面用（同步後端） */
        async _open(kind, label, part, port, sub) {
            const T = this.T; if (kind === 'fap') {
                const dir = sub || (DIR + '/' + part);
                const rec = await this.resolveFap(label); if (T.ipcSupported() && rec.handle && rec.handle.rootId) { const be = new SubBackend(new T.IpcSyncBackend(rec.handle.rootId), '/' + dir).init(); return port ? new T.MountPort({ backend: be, writable: true }).open() : be; }
                let h = rec.handle; for (const seg of dir.split('/').filter(Boolean)) h = await h.getDirectoryHandle(seg, { create: true });
                if (port) return new T.MountPort({ dirHandle: h, writable: true }).open(); const be = new T.WorkerBackend(); await be.init(h, { writable: true }); return be;
            }
            if (!T.supported()) throw new Error('這個環境沒有 SharedArrayBuffer'); const h = kind === 'opfs' ? await this._root(part) : undefined, idb = kind === 'idb' ? DIR + '-' + part : undefined;
            if (port) return new T.MountPort({ dirHandle: h, idb, writable: true }).open(); const be = new T.WorkerBackend(); await be.init(h, { writable: true, idb }); return be;
        }
        _probe(be) { const p = '/.probe', b = new Uint8Array([1, 2, 3]); be.writeFile(p, b, null, true); const r = be.read(p, 0, 3).bytes; be.remove(p); if (!r || r.length !== 3 || r[2] !== 3) throw new Error('寫入後讀回不一致'); }
        /** pref：auto／opfs／idb／memory／fap:<名稱>。失敗依序退回並記下原因 */
        async open(pref) {
            this.reasons = []; const fap = /^fap:(.+)$/.exec(pref || ''), order = fap ? [['fap', fap[1]], ['opfs'], ['idb']] : pref === 'memory' ? [] : pref === 'idb' ? [['idb'], ['opfs']] : [['opfs'], ['idb']];
            for (const [k, l] of order) { let be = null; try { if (k === 'opfs' && !(this.nav.storage && this.nav.storage.getDirectory)) throw new Error('瀏覽器沒有 OPFS'); be = await this._open(k, l, 'work'); this._probe(be); this.kind = k; this.label = l || null; this.work = new this.Fap.FapMountFs(be, { label: 'work', writable: true }); break; } catch (e) { this.reasons.push(KINDS[k] + (l ? '「' + l + '」' : '') + '：' + String((e && e.message) || e)); if (be) be.close(); } }
            if (!this.kind) { this.kind = 'memory'; if (pref === 'memory') this.reasons = []; }
            if (this.kind !== 'memory' && this.kind !== 'fap') { try { if (this.nav.storage && this.nav.storage.persist && !(await this.nav.storage.persisted())) this.persisted = await this.nav.storage.persist(); else this.persisted = true; } catch (_) { this.persisted = false; } }
            return this;
        }
        close() { if (this.work) this.work.be.close(); this.work = null; }
        /** Wine 的 C 槽。同時只有一個能寫：拿不到鎖就 writable=false（讀得到、變更只留在記憶體） */
        async openC() { if (this.kind === 'memory') return null; const release = await this.lock('c'); try { const port = await this._open(this.kind, this.label, 'c', true); const close = port.close.bind(port); port.writable = !!release; port.close = () => { close(); if (release) release(); }; return port; } catch (e) { if (release) release(); throw e; } }
        /** C 槽改放指定 fap 的子資料夾（WINE_PREFIX_FAP 測試用）：drive_c/ 與 registry.json 就在 <label>/<subdir>/ 底下，
         *  看得見、可備份、可整包複製做 A/B。鎖以 label+subdir 區分，跟預設 C 槽互不擋。 */
        async openCAt(label, subdir) { const release = await this.lock('c@' + label + '/' + subdir); try { const port = await this._open('fap', label, 'c', true, subdir); const close = port.close.bind(port); port.writable = !!release; port.close = () => { close(); if (release) release(); }; return port; } catch (e) { if (release) release(); throw e; } }
        async partCAt(label, subdir, fn) { const release = await this.lock('c@' + label + '/' + subdir); if (!release) throw err('EBUSY', '有 Windows 程式正在執行，請先結束它'); let be = null; try { be = await this._open('fap', label, 'c', false, subdir); return await fn(new this.Fap.FapMountFs(be, { label: 'c', writable: true })); } finally { if (be) be.close(); release(); } }
        /** 開一個分區來整理（列大小、清除、匯出入）；c 分區要先拿到鎖。
         *  狀態存檔（wine-states/<程式指紋>/<存檔名>.wsave、.json 由執行器寫，見 wine-native/state_slots.js）一律在 OPFS 最上層，和終端機檔案放在哪裡無關；
         *  檔名各自不同，不用鎖。重置、匯出入、搬移都不碰它，只有「管理」與 winestate rm 會刪 */
        async part(part, fn) { if (part === STATES) { if (!(this.nav.storage && this.nav.storage.getDirectory)) throw new Error('這個瀏覽器不能存放狀態存檔'); const be = await this._open('opfs', null, part); try { return await fn(new this.Fap.FapMountFs(be, { label: part, writable: true })); } finally { be.close(); } } if (this.kind === 'memory') return null; if (part === 'work') { this.work.newEpoch(); return fn(this.work); } const release = await this.lock('c'); if (!release) throw err('EBUSY', '有 Windows 程式正在執行，請先結束它'); let be = null; try { be = await this._open(this.kind, this.label, 'c'); return await fn(new this.Fap.FapMountFs(be, { label: 'c', writable: true })); } finally { if (be) be.close(); release(); } }
        /** 回傳釋放函式，拿不到回 null；跨分頁用 Web Locks，沒有就只管這個頁面。釋放要一點時間才生效，所以剛放開就再拿時多試幾次 */
        async lock(part) { for (let i = 0; ; i++) { const l = await this._lock(part); if (l || i >= 5) return l; await new Promise((ok) => setTimeout(ok, 40)); } }
        async _lock(part) {
            const name = DIR + '-' + part + '-' + this.kind + (this.label || ''); if (this.locks.has(name)) return null; this.locks.set(name, 1); let done; const hold = new Promise((r) => { done = r; }); const rel = () => { this.locks.delete(name); done(); };
            if (!(this.nav.locks && this.nav.locks.request)) return rel;
            const got = await new Promise((ok) => { this.nav.locks.request(name, { ifAvailable: true }, (l) => { ok(!!l); return l ? hold : undefined; }).catch(() => ok(true)); }); if (!got) { this.locks.delete(name); return null; } return rel;
        }
        static usage(fs, root) { const t = F.walk(fs, root || '/', (p) => p === META); let bytes = 0; for (const [, st] of t.files) bytes += st.size; return { files: t.files.length, bytes, list: t.files.map(([p, st]) => [p, st.size]) }; }
        async exportTar() { const all = []; for (const part of ['work', 'c']) await this.part(part, (fs) => { const t = F.walk(fs, '/'); for (const d of t.dirs) all.push([part + d, null]); for (const [p] of t.files) all.push([part + p, F.read(fs, p)]); }); return tar([['fa-terminal.json', new TextEncoder().encode(JSON.stringify({ v: 1, what: 'terminal private fs' }))]].concat(all)); }
        async importTar(u) { const es = untar(u); if (!es.length || es[0][0] !== 'fa-terminal.json') throw err('EINVAL', '不是終端機檔案系統的匯出檔'); let files = 0; for (const part of ['work', 'c']) await this.part(part, (fs) => { for (const [n, b] of es) { if (!n.startsWith(part + '/')) continue; const p = norm(n.slice(part.length)); if (b === null) F.mkdirs(fs, p); else { F.write(fs, p, b); files++; } } flushAll(fs); }); return { files }; }
        /** 搬到另一個後端：全部複製、逐檔比對檢查碼之後才算成功；舊的原樣留著，由呼叫端決定要不要刪 */
        async copyTo(dst) { let files = 0, bytes = 0; for (const part of ['work', 'c']) await this.part(part, (a) => dst.part(part, (b) => { const t = F.walk(a, '/'); for (const d of t.dirs) F.mkdirs(b, d); for (const [p] of t.files) { const x = F.read(a, p); F.write(b, p, x); files++; bytes += x.length; } flushAll(b); b.dropCaches(); for (const [p] of t.files) if (hash(F.read(b, p)) !== hash(F.read(a, p))) throw err('EIO', '搬移後檢查碼不符：' + p); })); return { files, bytes }; }
        /** 清掉一個分區。放在使用者的資料夾時一律拒絕：那是真實資料夾，重置不刪 */
        async wipe(part, keep) { if (this.kind === 'fap') throw err('EPERM', '重置不刪真實資料夾的內容（' + this.label + '/' + DIR + '）'); return this.part(part, (fs) => { const t = F.walk(fs, '/', keep); let bytes = 0; for (const [p, st] of t.files) { fs.unlinkSync(p); bytes += st.size; } flushAll(fs); for (const d of t.dirs.sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d); } catch (_) { /* 還有要保留的 */ } } return { files: t.files.length, bytes }; }); }
    }
    function flushAll(fs) { const r = fs.flush({ force: true }); if (r.errors.length) throw err('EIO', r.errors[0]); }

    return { guard, syncSeeds, seedVersion, TreeMirror, removeTree, hash, norm, F, META, PrivateStore, SubBackend, tar, untar, KINDS, DIR, STATES };
});
