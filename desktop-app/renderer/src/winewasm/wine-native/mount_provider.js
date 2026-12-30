'use strict';
/* Wine 直接掛載終端機資料夾（/mnt/<label>）與寫回。
 *   MountProvider：覆蓋層（host_overlay.js）的來源，內容來自 terminal/fapfs_core.js 的 FapMountFs（自己的區塊額度、整個執行期間的列表／stat／「找不到」快取）。
 *   CowSync：客體寫入照舊落在記憶體副本（COW），這裡把「真的改過」的檔案、新資料夾、刪除寫回同一個 FapMountFs（衝突與唯讀由它判斷）。
 *            永久保存 C 槽（c_drive_store.js）用同一個類別，只是目的地不同。 */

const join = (a, b) => (a === '/' ? '' : a) + (b ? '/' + b : '') || '/';

class MountProvider {
  /** store＝FapMountFs（或同介面）；base＝掛載裡的子資料夾；hide＝不顯示的檔名（小寫 Set，例如被內建轉接層取代的 DLL）；extra＝另外疊上的 { 相對路徑: Uint8Array } */
  constructor(store, base, opts) {
    this.store = store; this.base = base && base !== '/' ? base.replace(/\/+$/, '') : '/'; this.hide = (opts && opts.hide) || new Set(); this.extra = (opts && opts.extra) || {};
    this.kinds = new Map(); this.stats = { stat: 0, missFromList: 0, reads: 0, bytes: 0, ms: 0 };
  }
  _hidden(rel) { return this.hide.size > 0 && !rel.includes('/') && this.hide.has(rel.toLowerCase()); }
  /* 有沒有這個名字由上層資料夾的列表回答：遊戲會反覆找不存在的檔案，列表快取住就不必每個檔名各問一次 */
  _names(dir) {
    let m = this.kinds.get(dir); if (m) return m;
    try { m = new Set(this.store.readdirSync(join(this.base, dir))); } catch (_) { m = null; }
    m = m || new Set(); this.kinds.set(dir, m); return m;
  }
  /* Windows 檔案系統大小寫不敏感：客體用 SWORDMAN.EXE／Swordman.exe／中文路徑任何寫法，
   * 都要對到保存區裡實際的檔名（安裝紀錄的捷徑大小寫常跟光碟上的檔案不同）。 */
  _resolve(rel) {
    if (!rel) return '';
    const parts = rel.split('/'); let dir = '';
    for (let i = 0; i < parts.length; i++) {
      const names = this._names(dir);
      let hit = names.has(parts[i]) ? parts[i] : null;
      if (!hit) { const want = parts[i].normalize('NFC').toLowerCase(); for (const n of names) if (n.normalize('NFC').toLowerCase() === want) { hit = n; break; } }
      if (!hit) return null;
      parts[i] = hit; dir = dir ? dir + '/' + hit : hit;
    }
    return parts.join('/');
  }
  /** 自己寫、增、刪之後叫：讓該資料夾的名字重新列 */
  changed(rel) { let d = rel; for (;;) { const i = d.lastIndexOf('/'); d = i < 0 ? '' : d.slice(0, i); this.kinds.delete(d); if (!d) break; } }
  stat(rel) {
    if (this.extra[rel]) return { size: this.extra[rel].length, isDirectory: false };
    if (rel === '') return { size: 0, isDirectory: true };
    if (this._hidden(rel)) return null;
    this.stats.stat++;
    const actual = this._resolve(rel); if (actual === null) { this.stats.missFromList++; return null; }
    try { const st = this.store.statSync(join(this.base, actual)); const d = (st.mode & 0o170000) === 0o040000; return { size: d ? 0 : st.size, isDirectory: d }; } catch (_) { return null; }
  }
  list(rel) {
    const st = this.stat(rel); if (!st || !st.isDirectory) return null;
    const out = new Set(this._names(this._resolve(rel) || '')); const pre = rel ? rel + '/' : '';
    if (!rel) for (const n of [...out]) if (this._hidden(n)) out.delete(n);
    for (const k of Object.keys(this.extra)) if (k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
    return [...out];
  }
  read(rel, off, len) {
    const x = this.extra[rel]; if (x) return x.subarray(off, Math.min(off + len, x.length));
    const p = join(this.base, this._resolve(rel) || rel), size = this.store.statSync(p).size, n = Math.max(0, Math.min(len, size - off)), t0 = Date.now(), buf = new Uint8Array(n);
    if (n) this.store.readSync(p, buf, off, off + n);
    this.stats.reads++; this.stats.bytes += n; this.stats.ms += Date.now() - t0; return buf;
  }
}

const BIG = 4 * 1024 * 1024;
class CowSync {
  /** o：{ fs（web/shims.js 的 fs）, cowDir, store, base, provider?, whiteouts?, skip?(rel), transform?(rel, bytes), onUnsaved?(rel, bytes, 原因, 已說過), minMs } */
  constructor(o) {
    Object.assign(this, { base: '/', skip: () => false, onUnsaved: () => {}, minMs: 1000, transform: null }, o);
    this.pre = this.cowDir.replace(/\/+$/, '') + '/'; this.done = new Map(); this.failed = new Set(); this.gone = new Set(); this.last = 0; this.cost = 0; this.wait = new Map();
    this.blocked = new Map(); this.retryAt = 0;   // 還沒存成功的寫入：路徑（資料夾加 d:）→ { ver, conflict, base }；有任何一筆就不送刪除（改名＝寫新檔＋刪舊檔，新檔沒存好舊檔要留著）
    this.stats = { written: 0, deleted: 0, held: 0, dirs: 0, conflicts: 0, errors: 0, polls: 0, ms: 0 };
  }
  _mkdirs(rel) { // rel＝資料夾
    if (!rel) return; const p = join(this.base, rel);
    try { this.store.statSync(p); return; } catch (_) { /* 還沒有 */ }
    const i = rel.lastIndexOf('/'); if (i > 0) this._mkdirs(rel.slice(0, i)); this.store.mkdirSync(p); this.stats.dirs++; if (this.provider) this.provider.changed(rel);
  }
  /** 有節流的檢查：每個時間片與每次關檔都可以叫 */
  tick() { const t = Date.now(); if (t - this.last < Math.max(this.minMs, 10 * this.cost)) return; this.poll(true); }
  /** busy＝執行中的定期檢查：還在寫的大檔（4 MB 以上）等它停一輪或滿 30 秒才存，免得每秒重存整個檔 */
  poll(busy) {
    const t0 = Date.now(), st = this.stats; st.polls++; const wrote = [], retry = this.blocked.size > 0 && (!busy || t0 >= this.retryAt), live = new Set(); if (retry) this.retryAt = t0 + 5000;
    try {
      for (const d of this.fs.__dirs(this.pre)) { const rel = d.slice(this.pre.length), key = 'd:' + rel; live.add(key); if ((this.done.has(key) && !(retry && this.blocked.has(key))) || this.skip(rel)) continue; this.done.set(key, 1); this.gone.delete(rel); try { this._mkdirs(rel); this.blocked.delete(key); } catch (e) { this._block(key, 1, null, e); } }
      for (const [k, f] of this.fs.__entries(this.pre)) {
        const rel = k.slice(this.pre.length), ver = f.ino + ':' + (f.ver || 0), old = this.blocked.get(rel); live.add(rel); if ((this.done.get(rel) === ver && !(retry && old)) || this.skip(rel)) continue;
        if (old && old.ver === ver && old.conflict && !this._sameAsBase(rel, old.base)) continue;   // 外部那一份還在：不重送，免得把它當成新的基準蓋掉
        if (busy && f.size > BIG) { const w = this.wait.get(rel); if (!w || (w.ver !== ver && t0 - w.since < 30000)) { this.wait.set(rel, { ver, since: w ? w.since : t0 }); continue; } }
        this.wait.delete(rel); this.done.set(rel, ver);
        if (!f.ver) { let cur = null; try { cur = this.store.statSync(join(this.base, rel)); } catch (_) { /* 目的地沒有＝新檔 */ } if (cur && cur.size === f.size) continue; }   // 只是開檔時複製進來的原內容
        let b = f.data.subarray(0, f.size); if (this.transform) b = this.transform(rel, b);
        try { const i = rel.lastIndexOf('/'); if (i > 0) this._mkdirs(rel.slice(0, i)); this.store.replaceSync(join(this.base, rel), b); wrote.push([rel, b, ver]); this.gone.delete(rel); } catch (e) { this._block(rel, ver, b, e); }
      }
      // 先寫後刪：這一輪的寫入全部確定存好，才送刪除
      if (wrote.length || this.store.dirtyCount()) {
        let r; try { r = this.store.flush(); } catch (e) { r = { written: 0, conflicts: [], errors: wrote.map(([rel]) => join(this.base, rel) + ': ' + String((e && e.message) || e)) }; }
        st.written += r.written; st.conflicts += r.conflicts.length; st.errors += r.errors.length;
        for (const [rel, b, ver] of wrote) {
          const p = join(this.base, rel), bad = r.conflicts.includes(p) ? '外部改過這個檔案，沒有覆蓋' : (r.errors.find((x) => x.startsWith(p + ': ')) || '').slice(p.length + 2);
          if (bad) { const o = this.store.ov && this.store.ov.get(p); this._block(rel, ver, b, new Error(bad), { conflict: r.conflicts.includes(p), base: o ? o.base : null }); this.store.dropPath(p); } else this.blocked.delete(rel); if (this.provider) this.provider.changed(rel);
        }
      }
      const rmdirs = [];
      for (const k of [...this.blocked.keys()]) if (!live.has(k)) this.blocked.delete(k);   // 程式自己又刪掉了
      for (const k of [...this.wait.keys()]) if (!live.has(k)) this.wait.delete(k);
      const hold = this.blocked.size > 0 || this.wait.size > 0; st.held = 0;
      if (this.whiteouts) for (const rel of this.whiteouts) {
        if (this.gone.has(rel) || this.fs.existsSync(this.pre + rel)) continue;
        if (hold) { st.held++; if (!busy) this._fail(rel, null, new Error('有檔案還沒存成功，先不刪除原來的'), true); continue; } this.gone.add(rel); this.done.delete(rel); this.done.delete('d:' + rel);
        try { const cur = this.store.statSync(join(this.base, rel)); if ((cur.mode & 0o170000) === 0o040000) { rmdirs.push(rel); continue; } this.store.unlinkSync(join(this.base, rel)); if (this.provider) this.provider.changed(rel); } catch (e) { if (e.code !== 'ENOENT') this._fail(rel, null, e); }
      }
      if (this.store.dirtyCount()) { const r = this.store.flush(); st.deleted += r.deleted; st.conflicts += r.conflicts.length; st.errors += r.errors.length; }
      for (const rel of rmdirs.sort((a, b) => b.length - a.length)) { try { this.store.rmdirSync(join(this.base, rel)); st.deleted++; if (this.provider) this.provider.changed(rel); } catch (e) { if (e.code !== 'ENOENT') this._fail(rel, null, e); } }   // 檔案的刪除送出後才輪到資料夾，深的先刪；不是空的就不刪
    } finally { this.last = Date.now(); this.cost = this.last - t0; st.ms += this.cost; }
    return st;
  }
  _block(key, ver, bytes, e, extra) {   // 記下沒存成功的寫入；同一份內容重試又失敗就不再重複通知
    const old = this.blocked.get(key); this.blocked.set(key, Object.assign({ ver, conflict: false, base: null }, extra)); if (!old) this.retryAt = Date.now() + 5000;
    if (!old || old.ver !== ver) this._fail(key.replace(/^d:/, ''), bytes, e, !!extra);
  }
  _sameAsBase(rel, base) {
    const p = join(this.base, rel); let cur; try { cur = this.store.be.stat(p); } catch (_) { return false; }
    if (!(base ? cur && cur.size === base.size && cur.mtime === base.mtime : !cur)) return false;
    this.store.statCache.delete(p); return true;
  }
  _fail(rel, bytes, e, counted) { if (!counted) this.stats.errors++; const why = String((e && e.message) || e), again = this.failed.has(rel + '|' + why); this.failed.add(rel + '|' + why); this.onUnsaved(rel, bytes, why, again); }   // again＝同一個檔案、同樣原因已經說過
}

module.exports = { MountProvider, CowSync };
