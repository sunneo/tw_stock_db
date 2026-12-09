// 客體記憶體內的檔案系統（給 linux_abi 用）：檔案與目錄的記憶體模型。
// 介面與 linux_abi 既有的 fs 相容：read(path) → Uint8Array|null、write(path, Uint8Array)、exists(path)。
// 另外提供目錄操作（wineserver 等程式需要）：isDir、mkdir、rmdir、unlink、rename、list、stat、chmod。
// 錯誤以負的 errno 回傳（與系統呼叫一致）。路徑一律是解析過的絕對路徑（linux_abi 先做 resolvePath）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WineGuestFs = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const E_EXIST = -17, E_NOENT = -2, E_NOTDIR = -20, E_ISDIR = -21, E_NOTEMPTY = -39, E_INVAL = -22;

  function norm(p) {
    const parts = [];
    for (const seg of String(p).split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return '/' + parts.join('/');
  }
  function parentOf(p) {
    const i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }

  // files：Map<path, Uint8Array>；dirs：Set<path>（根目錄 '/' 永遠存在）。
  // opts.files：{ path: Uint8Array|string } 初始檔案；opts.dirs：[path] 初始目錄（會連同上層一起建立）。
  function createGuestFs(opts) {
    opts = opts || {};
    const files = new Map();
    const dirs = new Set(['/']);
    const modes = new Map();      // path → 權限位元（不含型別）
    const sockets = new Set();    // bind 建立的 socket 檔（stat 回 S_IFSOCK）
    const inos = new Map();       // path → inode（每個路徑固定一個，ld.so 與 wineserver 用 dev／ino 判斷身分）
    let nextIno = 2000;
    const inoOf = (p) => { if (!inos.has(p)) inos.set(p, nextIno++); return inos.get(p); };
    const enc = (s) => (typeof s === 'string' ? new TextEncoder().encode(s) : s);

    const mkdirAll = (p) => {
      p = norm(p);
      if (p === '/' || dirs.has(p)) return;
      mkdirAll(parentOf(p));
      dirs.add(p);
    };

    const fs = {
      // ---- 既有介面 ----
      read(path) {
        const p = norm(path);
        return files.has(p) ? files.get(p) : null;
      },
      write(path, data) {
        const p = norm(path);
        if (dirs.has(p)) return E_ISDIR;
        if (!dirs.has(parentOf(p))) return E_NOENT;
        files.set(p, Uint8Array.from(enc(data)));
        return 0;
      },
      exists(path) {
        const p = norm(path);
        return files.has(p) || dirs.has(p);
      },
      // ---- 目錄與中繼資料 ----
      isDir(path) { return dirs.has(norm(path)); },
      isFile(path) { return files.has(norm(path)); },
      mkdir(path, mode) {
        const p = norm(path);
        if (files.has(p) || dirs.has(p)) return E_EXIST;
        if (!dirs.has(parentOf(p))) return E_NOENT;
        dirs.add(p);
        if (mode !== undefined) modes.set(p, mode & 0o7777);
        return 0;
      },
      rmdir(path) {
        const p = norm(path);
        if (p === '/') return E_INVAL;
        if (!dirs.has(p)) return files.has(p) ? E_NOTDIR : E_NOENT;
        const pre = p + '/';
        for (const k of files.keys()) if (k.startsWith(pre)) return E_NOTEMPTY;
        for (const k of dirs) if (k !== p && k.startsWith(pre)) return E_NOTEMPTY;
        dirs.delete(p);
        return 0;
      },
      unlink(path) {
        const p = norm(path);
        if (dirs.has(p)) return E_ISDIR;
        if (!files.has(p)) return E_NOENT;
        files.delete(p); modes.delete(p); sockets.delete(p);
        return 0;
      },
      // AF_UNIX bind 用：建立 socket 檔（內容空白）。已存在回 E_EXIST。
      mkSock(path) {
        const p = norm(path);
        if (files.has(p) || dirs.has(p)) return E_EXIST;
        if (!dirs.has(parentOf(p))) return E_NOENT;
        files.set(p, new Uint8Array(0));
        sockets.add(p);
        return 0;
      },
      rename(from, to) {
        const a = norm(from), b = norm(to);
        if (a === b) return (files.has(a) || dirs.has(a)) ? 0 : E_NOENT;
        if (!files.has(a) && !dirs.has(a)) return E_NOENT;
        if (!dirs.has(parentOf(b))) return E_NOENT;
        if (files.has(a)) {
          if (dirs.has(b)) return E_ISDIR;
          files.set(b, files.get(a)); files.delete(a);
          if (modes.has(a)) { modes.set(b, modes.get(a)); modes.delete(a); }
          return 0;
        }
        // 目錄：搬移整棵子樹
        if (files.has(b)) return E_NOTDIR;
        if (dirs.has(b)) return E_EXIST;
        const pre = a + '/';
        for (const k of [...dirs]) if (k === a || k.startsWith(pre)) { dirs.delete(k); dirs.add(b + k.slice(a.length)); }
        for (const k of [...files.keys()]) if (k.startsWith(pre)) { files.set(b + k.slice(a.length), files.get(k)); files.delete(k); }
        return 0;
      },
      list(path) {
        const p = norm(path);
        if (!dirs.has(p)) return files.has(p) ? E_NOTDIR : E_NOENT;
        const pre = p === '/' ? '/' : p + '/';
        const names = new Set();
        const take = (k) => {
          if (k === p || !k.startsWith(pre)) return;
          const rest = k.slice(pre.length);
          names.add(rest.split('/')[0]);
        };
        for (const k of dirs) take(k);
        for (const k of files.keys()) take(k);
        return [...names].sort();
      },
      // 回傳 {mode（含型別）, size, ino, dev, nlink}；不存在回 E_NOENT。
      stat(path) {
        const p = norm(path);
        if (dirs.has(p)) return { mode: 0o40000 | (modes.get(p) !== undefined ? modes.get(p) : 0o755), size: 4096, ino: inoOf(p), dev: 0x801, nlink: 2 };
        if (files.has(p)) {
          const type = sockets.has(p) ? 0o140000 : 0o100000;
          return { mode: type | (modes.get(p) !== undefined ? modes.get(p) : (sockets.has(p) ? 0o777 : 0o644)), size: files.get(p).length, ino: inoOf(p), dev: 0x801, nlink: 1 };
        }
        return E_NOENT;
      },
      chmod(path, mode) {
        const p = norm(path);
        if (!dirs.has(p) && !files.has(p)) return E_NOENT;
        modes.set(p, mode & 0o7777);
        return 0;
      },
      // 截斷或延長（以零填充）：回傳新的內容。
      truncate(path, len) {
        const p = norm(path);
        if (!files.has(p)) return E_NOENT;
        const old = files.get(p);
        const next = new Uint8Array(len);
        next.set(old.subarray(0, Math.min(len, old.length)));
        files.set(p, next);
        return 0;
      },
    };

    // 初始內容
    if (opts.dirs) for (const d of opts.dirs) mkdirAll(d);
    if (opts.files) for (const k of Object.keys(opts.files)) {
      const p = norm(k);
      mkdirAll(parentOf(p));
      files.set(p, Uint8Array.from(enc(opts.files[k])));
    }
    return fs;
  }

  return { createGuestFs };
}));
