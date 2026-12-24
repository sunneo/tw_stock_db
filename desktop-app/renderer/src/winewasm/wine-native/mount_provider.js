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
  /** 自己寫、增、刪之後叫：讓該資料夾的名字重新列 */
  changed(rel) { let d = rel; for (;;) { const i = d.lastIndexOf('/'); d = i < 0 ? '' : d.slice(0, i); this.kinds.delete(d); if (!d) break; } }
  stat(rel) {
    if (this.extra[rel]) return { size: this.extra[rel].length, isDirectory: false };
    if (rel === '') return { size: 0, isDirectory: true };
    if (this._hidden(rel)) return null;
    this.stats.stat++;
    const parts = rel.split('/'); let dir = '';
    for (const p of parts) { if (!this._names(dir).has(p)) { this.stats.missFromList++; return null; } dir = dir ? dir + '/' + p : p; }
    try { const st = this.store.statSync(join(this.base, rel)); const d = (st.mode & 0o170000) === 0o040000; return { size: d ? 0 : st.size, isDirectory: d }; } catch (_) { return null; }
  }
  list(rel) {
    const st = this.stat(rel); if (!st || !st.isDirectory) return null;
    const out = new Set(this._names(rel)); const pre = rel ? rel + '/' : '';
    if (!rel) for (const n of [...out]) if (this._hidden(n)) out.delete(n);
    for (const k of Object.keys(this.extra)) if (k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
    return [...out];
  }
  read(rel, off, len) {
    const x = this.extra[rel]; if (x) return x.subarray(off, Math.min(off + len, x.length));
    const p = join(this.base, rel), size = this.store.statSync(p).size, n = Math.max(0, Math.min(len, size - off)), t0 = Date.now(), buf = new Uint8Array(n);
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
    this.stats = { written: 0, deleted: 0, dirs: 0, conflicts: 0, errors: 0, polls: 0, ms: 0 };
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
    const t0 = Date.now(), st = this.stats; st.polls++; const wrote = [];
    try {
      for (const d of this.fs.__dirs(this.pre)) { const rel = d.slice(this.pre.length); if (this.done.has('d:' + rel) || this.skip(rel)) continue; this.done.set('d:' + rel, 1); this.gone.delete(rel); try { this._mkdirs(rel); } catch (e) { this._fail(rel, null, e); } }
      for (const [k, f] of this.fs.__entries(this.pre)) {
        const rel = k.slice(this.pre.length), ver = f.ino + ':' + (f.ver || 0); if (this.done.get(rel) === ver || this.skip(rel)) continue;
        if (busy && f.size > BIG) { const w = this.wait.get(rel); if (!w || (w.ver !== ver && t0 - w.since < 30000)) { this.wait.set(rel, { ver, since: w ? w.since : t0 }); continue; } }
        this.wait.delete(rel); this.done.set(rel, ver);
        if (!f.ver) { let cur = null; try { cur = this.store.statSync(join(this.base, rel)); } catch (_) { /* 目的地沒有＝新檔 */ } if (cur && cur.size === f.size) continue; }   // 只是開檔時複製進來的原內容
        let b = f.data.subarray(0, f.size); if (this.transform) b = this.transform(rel, b);
        try { const i = rel.lastIndexOf('/'); if (i > 0) this._mkdirs(rel.slice(0, i)); this.store.replaceSync(join(this.base, rel), b); wrote.push([rel, b]); this.gone.delete(rel); } catch (e) { this._fail(rel, b, e); }
      }
      const rmdirs = [];
      if (this.whiteouts) for (const rel of this.whiteouts) {
        if (this.gone.has(rel) || this.fs.existsSync(this.pre + rel)) continue; this.gone.add(rel); this.done.delete(rel); this.done.delete('d:' + rel);
        try { const cur = this.store.statSync(join(this.base, rel)); if ((cur.mode & 0o170000) === 0o040000) { rmdirs.push(rel); continue; } this.store.unlinkSync(join(this.base, rel)); if (this.provider) this.provider.changed(rel); } catch (e) { if (e.code !== 'ENOENT') this._fail(rel, null, e); }
      }
      if (this.store.dirtyCount()) {
        const r = this.store.flush(); st.written += r.written; st.deleted += r.deleted; st.conflicts += r.conflicts.length; st.errors += r.errors.length;
        for (const [rel, b] of wrote) {
          const p = join(this.base, rel), bad = r.conflicts.includes(p) ? '外部改過這個檔案，沒有覆蓋' : (r.errors.find((x) => x.startsWith(p + ': ')) || '').slice(p.length + 2);
          if (bad) { this._fail(rel, b, new Error(bad), true); this.store.dropPath(p); } if (this.provider) this.provider.changed(rel);
        }
      }
      for (const rel of rmdirs.sort((a, b) => b.length - a.length)) { try { this.store.rmdirSync(join(this.base, rel)); st.deleted++; if (this.provider) this.provider.changed(rel); } catch (e) { if (e.code !== 'ENOENT') this._fail(rel, null, e); } }   // 檔案的刪除送出後才輪到資料夾，深的先刪；不是空的就不刪
    } finally { this.last = Date.now(); this.cost = this.last - t0; st.ms += this.cost; }
    return st;
  }
  _fail(rel, bytes, e, counted) { if (!counted) this.stats.errors++; const why = String((e && e.message) || e), again = this.failed.has(rel + '|' + why); this.failed.add(rel + '|' + why); this.onUnsaved(rel, bytes, why, again); }   // again＝同一個檔案、同樣原因已經說過
}

module.exports = { MountProvider, CowSync };
