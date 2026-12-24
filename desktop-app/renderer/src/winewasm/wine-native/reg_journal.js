'use strict';
/* 登錄檔的永久保存：只記「客體改了什麼」，不存整份 system.reg／user.reg。
 * 伺服端是唯讀前綴（wsrv.wasm 不做定期存檔），所以在請求層旁聽建立／寫入／刪除（unix_host.js 每個客體請求之後呼叫 onRequest），
 * 下次啟動時把這份變更套到當次產生的登錄檔文字上。宿主每次啟動加上的修補（字型、光碟、MCI、Windows 版本）從不進到變更紀錄，不會累積。
 * 保存格式（JSON）：{ v:1, keys:[{ p:完整路徑, gone?:1, vals:{ 值名稱: [類型, base64] | null＝刪除 } }] }。揮發性的機碼（重開機就消失）不記。 */

const CODES = { create_key: 1, open_key: 1, delete_key: 1, set_key_value: 1, delete_key_value: 1, rename_key: 1 };
const u16 = (b) => { let s = ''; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8)); return s; };
const b64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const canon = (p) => ('\\' + p.split('\\').filter(Boolean).join('\\')).replace(/^\\registry\\machine\\system\\currentcontrolset(?=\\|$)/i, '\\Registry\\Machine\\System\\ControlSet001');
const HIVES = [['system.reg', /^\\registry\\machine\\(.+)$/i], ['userdef.reg', /^\\registry\\user\\\.default\\(.+)$/i], ['user.reg', /^\\registry\\user\\s-1-5-21-[^\\]+\\(.+)$/i]];

class RegJournal {
  constructor(codes, saved) {
    this.by = new Map(); for (const k of Object.keys(CODES)) if (codes[k] !== undefined) this.by.set(codes[k], k);
    this.handles = new Map(); this.keys = new Map(); this.volatile = new Set(); this.dirty = false; this.stats = { sets: 0, dels: 0, unknown: 0 };
    if (saved && saved.v === 1) for (const k of saved.keys) this.keys.set(k.p.toLowerCase(), { p: k.p, gone: !!k.gone, vals: new Map(Object.entries(k.vals || {}).map(([n, v]) => [n.toLowerCase(), { n, v: v && [v[0], unb64(v[1])] }])) });
  }
  _path(root, name) { if (!root) return canon(name); const b = this.handles.get(root); return b === undefined ? null : canon(b + '\\' + name); }
  _isVolatile(low) { for (const v of this.volatile) if (low === v || low.startsWith(v + '\\')) return true; return false; }
  _entry(p) { const low = p.toLowerCase(); let k = this.keys.get(low); if (!k) { k = { p, gone: false, vals: new Map() }; this.keys.set(low, k); } return k; }
  _keep(p) { if (p === null || p === undefined) { this.stats.unknown++; return false; } return !this._isVolatile(p.toLowerCase()) && HIVES.some(([, re]) => re.test(p)); }
  /** header＝請求的固定部分、varb＝變長資料、r＝{ status, reply } */
  onRequest(code, header, varb, r) {
    const op = this.by.get(code); if (op === undefined) return; this.seen = (this.seen || 0) + 1; if (r.status >>> 0 >= 0x80000000) return;   // 0x40000000（STATUS_OBJECT_NAME_EXISTS）＝機碼本來就有，也是成功
    const h = new DataView(header.buffer, header.byteOffset, header.byteLength), u = (o) => h.getUint32(o, true), out = () => new DataView(r.reply.buffer, r.reply.byteOffset, r.reply.byteLength).getUint32(8, true);
    if (op === 'open_key') { const p = this._path(u(12), u16(varb)); if (p !== null) this.handles.set(out(), p); else this.handles.delete(out()); return; }
    if (op === 'create_key') {
      const v = new DataView(varb.buffer, varb.byteOffset, varb.byteLength), sd = v.getUint32(8, true), nl = v.getUint32(12, true), p = this._path(v.getUint32(0, true), u16(varb.subarray(16 + sd, 16 + sd + nl)));
      if (p === null) { this.handles.delete(out()); this.stats.unknown++; return; } this.handles.set(out(), p);
      if (u(16) & 1) { if (!r.status && !this.keys.has(p.toLowerCase())) this.volatile.add(p.toLowerCase()); return; }
      this.volatile.delete(p.toLowerCase()); return;   // 沒有任何值的空機碼不記
    }
    const p = this.handles.get(u(12)); if (!this._keep(p)) return;
    if (op === 'set_key_value') { const nl = u(20), n = u16(varb.subarray(0, nl)), data = varb.slice(nl), k = this._entry(p), old = k.vals.get(n.toLowerCase()), type = u(16);
      if (old && old.v && old.v[0] === type && old.v[1].length === data.length && old.v[1].every((x, i) => x === data[i])) return;
      k.vals.set(n.toLowerCase(), { n, v: [type, Uint8Array.from(data)] }); this.stats.sets++; this.dirty = true; return; }
    if (op === 'delete_key_value') { const n = u16(varb); this._entry(p).vals.set(n.toLowerCase(), { n, v: null }); this.stats.dels++; this.dirty = true; return; }
    if (op === 'delete_key') { const low = p.toLowerCase(); for (const k of [...this.keys.keys()]) if (k.startsWith(low + '\\')) this.keys.delete(k); this.keys.set(low, { p, gone: true, vals: new Map() }); this.stats.dels++; this.dirty = true; return; }
    if (op === 'rename_key') this.stats.unknown++;   // 很少用；不記（下次啟動看到的是舊名稱）
  }
  toJSON() { return { v: 1, keys: [...this.keys.values()].map((k) => { const o = { p: k.p, vals: {} }; if (k.gone) o.gone = 1; for (const { n, v } of k.vals.values()) o.vals[n] = v && [v[0], b64(v[1])]; return o; }) }; }
  /** 把變更套到一份登錄檔文字；name＝system.reg／user.reg／userdef.reg */
  apply(name, text) {
    const re = (HIVES.find((x) => x[0] === name) || [])[1]; if (!re) return text;
    const mine = new Map(); for (const [low, k] of this.keys) { const m = re.exec(k.p); if (m) mine.set(low.slice(low.length - m[1].length), { sub: m[1], k }); }
    if (!mine.size) return text;
    const goneList = [...mine].filter(([, x]) => x.k.gone).map(([s]) => s), out = []; let cut = false, vals = null, skipLine = false;
    for (const line of text.split('\n')) {
      if (line[0] === '[') {
        const end = line.lastIndexOf(']'), sec = unesc(line.slice(1, end)).toLowerCase(); cut = goneList.some((g) => sec === g || sec.startsWith(g + '\\')); vals = mine.has(sec) ? mine.get(sec).k.vals : null; skipLine = false; if (!cut) out.push(line); continue;
      }
      if (cut) continue;
      if (skipLine) { skipLine = /\\\r?$/.test(line); continue; }
      if (vals && (line[0] === '"' || line[0] === '@')) { const m = /^(?:@|"((?:[^"\\]|\\.)*)")=/.exec(line); if (m && vals.has(m[1] === undefined ? '' : unesc(m[1]).toLowerCase())) { skipLine = /\\\r?$/.test(line) && !/"\r?$/.test(line); continue; } }
      out.push(line);
    }
    let t = out.join('\n'); if (!t.endsWith('\n')) t += '\n';
    for (const { sub, k } of mine.values()) {
      const lines = []; for (const { n, v } of k.vals.values()) if (v) lines.push((n === '' ? '@' : '"' + esc(n, '"') + '"') + '=' + (v[0] === 4 && v[1].length === 4 ? 'dword:' + (new DataView(v[1].buffer, v[1].byteOffset).getUint32(0, true)).toString(16).padStart(8, '0') : 'hex(' + v[0].toString(16) + '):' + Array.from(v[1], (x) => x.toString(16).padStart(2, '0')).join(',')));
      if (lines.length) t += '\n[' + esc(sub, '[]') + '] 1796898812\n' + lines.join('\n') + '\n';
    }
    return t;
  }
}
function esc(s, extra) { let o = ''; for (const c of s.split('')) { const n = c.charCodeAt(0); o += c === '\\' ? '\\\\' : extra.includes(c) ? '\\' + c : n < 32 || n > 126 ? '\\x' + n.toString(16).padStart(4, '0') : c; } return o; }
function unesc(s) { return s.replace(/\\(?:x([0-9a-fA-F]{1,4})|([0-7]{1,3})|(.))/g, (_, x, o, c) => (x ? String.fromCharCode(parseInt(x, 16)) : o ? String.fromCharCode(parseInt(o, 8)) : ({ n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' })[c] || c)); }

module.exports = { RegJournal };
