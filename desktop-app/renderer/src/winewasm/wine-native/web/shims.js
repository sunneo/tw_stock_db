// 網頁／Worker 用的 Node 內建模組墊片（fs／path／os／Buffer／process／crypto／child_process／url）。
// wine-native 的宿主程式（wsrv_host.js、unix_host.js、m0_run.js…）原本以 Node 內建模組寫成；網頁版不改它們，
// 由 build_web_runtime.js 把 require('fs') 等對應到這裡。只實作它們實際用到的部分，沒實作的函式直接丟錯（不默默略過）。
'use strict';

// ---- Buffer：Uint8Array 的子類，補上用到的方法 ----
class Buffer extends Uint8Array {
  static from(v, enc, len) {
    if (typeof v === 'string') {
      let b;
      if (enc === 'utf16le' || enc === 'ucs2') { b = new Uint8Array(v.length * 2); for (let i = 0; i < v.length; i++) { const c = v.charCodeAt(i); b[2 * i] = c & 255; b[2 * i + 1] = c >> 8; } }
      else if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') { b = new Uint8Array(v.length); for (let i = 0; i < v.length; i++) b[i] = v.charCodeAt(i) & 255; }
      else if (enc === 'hex') { b = new Uint8Array(v.length >> 1); for (let i = 0; i < b.length; i++) b[i] = parseInt(v.substr(2 * i, 2), 16); }
      // §2.158：base64 必須真的解碼（舊版落到 UTF-8，cd_audio PCM 被弄成垃圾）
      else if (enc === 'base64') { const bin = atob(v.replace(/\s/g, '')); b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); }
      else b = new TextEncoder().encode(v);
      return new Buffer(b.buffer, b.byteOffset, b.length);
    }
    // §2.157：Buffer.from(arrayBuffer, byteOffset, length) 須尊重 offset/length
    // （舊版忽略，回傳整塊 buffer，sharedSync 因此每次都誤判變動、全量複製 172KB）。
    if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer)) return new Buffer(v, enc || 0, len);
    const a = Uint8Array.from(v);
    return new Buffer(a.buffer, a.byteOffset, a.length);
  }
  static alloc(n) { return new Buffer(n); }
  static concat(list) { let n = 0; for (const b of list) n += b.length; const r = new Buffer(n); let o = 0; for (const b of list) { r.set(b, o); o += b.length; } return r; }
  static isBuffer(b) { return b instanceof Buffer; }
  static compare(a, b) { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1); }
  subarray(a, b) { const u = super.subarray(a, b); return new Buffer(u.buffer, u.byteOffset, u.length); }
  slice(a, b) { return this.subarray(a, b); }
  toString(enc, a = 0, b = this.length) {
    const u = Uint8Array.prototype.subarray.call(this, a, b);
    if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return s; }
    if (enc === 'hex') return Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
    // §2.158：base64 必須真的編碼（舊版落到 UTF-8 decode，cd_audio queue 只剩殘片）
    if (enc === 'base64') { let bin = ''; for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(bin); }
    if (enc === 'utf16le' || enc === 'ucs2') { let s = ''; for (let i = 0; i + 1 < u.length; i += 2) s += String.fromCharCode(u[i] | (u[i + 1] << 8)); return s; }
    return new TextDecoder('utf-8').decode(u);
  }
  _dv() { return new DataView(this.buffer, this.byteOffset, this.length); }
  readUInt32LE(o) { return this._dv().getUint32(o, true); }
  readInt32LE(o) { return this._dv().getInt32(o, true); }
  readUInt16LE(o) { return this._dv().getUint16(o, true); }
  readInt16LE(o) { return this._dv().getInt16(o, true); }
  writeUInt32LE(v, o) { this._dv().setUint32(o, v >>> 0, true); return o + 4; }
  writeInt32LE(v, o) { this._dv().setInt32(o, v | 0, true); return o + 4; }
}

// ---- path（posix）----
const path = (() => {
  const normalize = (p) => {
    const abs = p.startsWith('/'); const out = [];
    for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(s); }
    return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
  };
  const join = (...a) => normalize(a.filter((x) => x !== '').join('/'));
  const dirname = (p) => { const n = normalize(p); const i = n.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : n.slice(0, i); };
  const basename = (p, ext) => { let b = p.replace(/\/+$/, ''); b = b.slice(b.lastIndexOf('/') + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
  const resolve = (...a) => { let r = ''; for (let i = a.length - 1; i >= 0 && !r.startsWith('/'); i--) r = a[i] + (r ? '/' + r : ''); return normalize(r.startsWith('/') ? r : '/' + r); };
  const P = { normalize, join, dirname, basename, resolve, sep: '/', extname: (p) => { const b = basename(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; } };
  P.posix = P;
  return P;
})();

// ---- fs：記憶體檔案系統（只實作宿主用到的函式）----
const fs = (() => {
  const files = new Map();   // 絕對路徑 → { data: Uint8Array, size, mtimeMs, ino }
  const dirs = new Set(['/']);
  const fds = new Map(); let nextFd = 100, nextIno = 1;
  const err = (code, msg) => { const e = new Error(code + ': ' + msg); e.code = code; return e; };
  const norm = (p) => path.resolve('/', String(p));
  const dirIno = new Map();   // 目錄也要有各自的 inode：unix 側用 (st_dev, st_ino) 判斷兩條路徑是否同一目錄（磁碟機對映）
  const mkStat = (isDir, f, p) => ({ size: isDir ? 0 : f.size, ino: isDir ? (dirIno.get(p) || (dirIno.set(p, 1000000 + dirIno.size), dirIno.get(p))) : f.ino, dev: 1, mtimeMs: isDir ? Date.now() : f.mtimeMs, isDirectory: () => isDir, isFile: () => !isDir });
  const grow = (f, n) => { if (n > f.data.length) { const d = new Uint8Array(Math.max(n, f.data.length * 2, 64)); d.set(f.data.subarray(0, f.size)); f.data = d; } };
  const api = {
    existsSync: (p) => { p = norm(p); return files.has(p) || dirs.has(p); },
    statSync: (p) => { p = norm(p); if (dirs.has(p)) return mkStat(true, null, p); const f = files.get(p); if (!f) throw err('ENOENT', p); return mkStat(false, f); },
    mkdirSync: (p, o) => {
      p = norm(p);
      if (o && o.recursive) { let cur = ''; for (const s of p.split('/').filter(Boolean)) { cur += '/' + s; dirs.add(cur); } return; }
      if (dirs.has(p) || files.has(p)) throw err('EEXIST', p);
      if (!dirs.has(path.dirname(p))) throw err('ENOENT', p);
      dirs.add(p);
    },
    readdirSync: (p) => {
      p = norm(p); if (!dirs.has(p)) throw err('ENOENT', p);
      const pre = p === '/' ? '/' : p + '/'; const out = new Set();
      for (const k of [...files.keys(), ...dirs]) if (k !== p && k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
      return [...out];
    },
    openSync: (p, mode) => {
      p = norm(p); let f = files.get(p);
      if (dirs.has(p)) throw err('EISDIR', p);
      if (mode === 'r') { if (!f) throw err('ENOENT', p); }
      else {
        if (!dirs.has(path.dirname(p))) throw err('ENOENT', p);
        if (!f || mode === 'w' || mode === 'w+') { f = { data: new Uint8Array(0), size: 0, mtimeMs: Date.now(), ino: nextIno++, ver: 1 }; files.set(p, f); }
      }
      const fd = nextFd++; fds.set(fd, { f, pos: mode[0] === 'a' ? f.size : 0, append: mode[0] === 'a' }); return fd;
    },
    closeSync: (fd) => { fds.delete(fd); },
    fstatSync: (fd) => { const o = fds.get(fd); if (!o) throw err('EBADF', String(fd)); return mkStat(false, o.f); },
    readSync: (fd, buf, off, len, pos) => {
      const o = fds.get(fd); if (!o) throw err('EBADF', String(fd));
      const at = pos === null || pos === undefined ? o.pos : pos;
      const n = Math.max(0, Math.min(len, o.f.size - at));
      buf.set(o.f.data.subarray(at, at + n), off);
      if (pos === null || pos === undefined) o.pos += n;
      return n;
    },
    writeSync: (fd, data, off, len, pos) => {
      const o = fds.get(fd); if (!o) throw err('EBADF', String(fd));
      off = off || 0; len = len === undefined ? data.length - off : len;
      const at = o.append ? o.f.size : (pos === null || pos === undefined ? o.pos : pos);
      grow(o.f, at + len);
      o.f.data.set(data.subarray(off, off + len), at);
      o.f.size = Math.max(o.f.size, at + len); o.f.mtimeMs = Date.now(); o.f.ver = (o.f.ver || 0) + 1;
      if (pos === null || pos === undefined) o.pos = at + len;
      return len;
    },
    ftruncateSync: (fd, n) => { const o = fds.get(fd); grow(o.f, n); if (n > o.f.size) o.f.data.fill(0, o.f.size, n); if (n !== o.f.size) o.f.ver = (o.f.ver || 0) + 1; o.f.size = n; o.f.mtimeMs = Date.now(); },
    renameSync: (a, b) => {   // 檔案或整個資料夾；目的地是檔案時蓋掉
      a = norm(a); b = norm(b); if (a === b) return;
      const f = files.get(a);
      if (!f && !dirs.has(a)) throw err('ENOENT', a);
      if (!dirs.has(path.dirname(b))) throw err('ENOENT', b);
      if (f) { if (dirs.has(b)) throw err('EISDIR', b); files.delete(a); f.ver = (f.ver || 0) + 1; files.set(b, f); return; }
      if (files.has(b) || [...files.keys(), ...dirs].some((k) => k.startsWith(b + '/'))) throw err('ENOTEMPTY', b);
      for (const [k, v] of [...files]) if (k.startsWith(a + '/')) { files.delete(k); v.ver = (v.ver || 0) + 1; files.set(b + k.slice(a.length), v); }
      for (const d of [...dirs]) if (d === a || d.startsWith(a + '/')) { dirs.delete(d); dirs.add(b + d.slice(a.length)); }
    },
    rmdirSync: (p) => { p = norm(p); if (!dirs.has(p)) throw err('ENOENT', p); if (api.readdirSync(p).length) throw err('ENOTEMPTY', p); dirs.delete(p); },
    unlinkSync: (p) => { p = norm(p); if (!files.delete(p)) throw err('ENOENT', p); },
    readFileSync: (p, enc) => {
      const f = files.get(norm(p)); if (!f) throw err('ENOENT', String(p));
      const b = Buffer.from(f.data.subarray(0, f.size)); return enc ? b.toString(enc) : b;
    },
    writeFileSync: (p, data) => {
      p = norm(p); api.mkdirSync(path.dirname(p), { recursive: true });
      // 共享記憶體的大檔（主執行緒整棵載入的遊戲檔）直接使用，不再複製一份
      const d = typeof data === 'string' ? Buffer.from(data) : typeof SharedArrayBuffer !== 'undefined' && data.buffer instanceof SharedArrayBuffer ? data : Uint8Array.from(data);
      files.set(p, { data: d, size: d.length, mtimeMs: Date.now(), ino: nextIno++ });
    },
  };
  api.lstatSync = api.statSync;
  // 即時存檔（savestate.js）用：整個檔案系統的狀態。已刪除但仍開著的檔案只在 fds 裡，要一起存
  api.__state = { get: () => ({ files, dirs, fds, dirIno, nextFd, nextIno }), set(s) {
    for (const [a, b] of [[files, s.files], [fds, s.fds], [dirIno, s.dirIno]]) { a.clear(); for (const [k, v] of b) a.set(k, v); }
    dirs.clear(); for (const d of s.dirs) dirs.add(d); nextFd = s.nextFd; nextIno = s.nextIno;
  } };
  // 擴充（非 Node API）：列出前綴底下所有檔案 { 路徑: Uint8Array }（檔案橋接用：執行結束後找出被寫過的檔案）
  api.__files = (prefix) => { const o = {}; for (const [k, f] of files) if (k.startsWith(prefix)) o[k] = f.data.subarray(0, f.size); return o; };
  // 擴充：列出前綴底下的檔案物件與資料夾（寫回／永久保存用）。f.ver＝寫入過幾次（0／沒有＝種進來後沒動過）
  api.__entries = (prefix) => { const o = []; for (const [k, f] of files) if (k.startsWith(prefix)) o.push([k, f]); return o; };
  api.__dirs = (prefix) => [...dirs].filter((k) => k.startsWith(prefix));
  return api;
})();

const os = { tmpdir: () => '/tmp', homedir: () => '/home/wine', uptime: () => Math.floor((typeof performance !== 'undefined' ? performance.now() : 0) / 1000), totalmem: () => 2 * 1024 ** 3, freemem: () => 1024 ** 3, platform: () => 'linux', EOL: '\n' };

const process_ = {
  env: {}, argv: ['wine-web'], platform: 'linux', versions: {},
  stderr: { write: (b) => { if (process_.onStderr) process_.onStderr(b); } },
  hrtime: { bigint: () => BigInt(Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 1e6)) },
  exitCode: 0, on() {}, cwd: () => '/',
};

const child_process = { execFileSync: () => { const e = new Error('child_process 在網頁版不可用'); e.code = 'ENOSYS'; throw e; }, execSync: () => { throw new Error('child_process 在網頁版不可用'); } };
const crypto = { createHash: () => { throw new Error('crypto.createHash 在網頁版未實作（覆蓋層 manifest 改由資產建置時計算）'); } };
const url = { pathToFileURL: (p) => ({ href: 'file://' + p }) };
const zlib = { deflateSync: () => { throw new Error('zlib 在網頁版未實作（繪圖錄製走記憶體 sink，不壓縮）'); }, inflateSync: () => { throw new Error('zlib 在網頁版未實作'); } };

const MODULES = { fs, path, os, crypto, child_process, url, zlib };
module.exports = { Buffer, process: process_, MODULES };
