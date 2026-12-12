// M1 B3／B4：宿主層（JS）——伺服端（wsrv.wasm）與 Unix 側（unix_min.wasm）共用的 libc 墊片與 fd 表。
// 兩個模組同在宿主程序內：伺服端有自己的線性記憶體；Unix 側與客體共用記憶體（--import-memory）。
// - Wsrv：一個模組的上下文（記憶體、堆積、fd 表、虛擬 cwd、傳輸掛鉤）。
// - LIBC(w)：以上下文 w 實作的 libc 墊片（語意對照 glibc i386／wasm32）。未列出的匯入由呼叫端以具名存根處理，不靜默。
// - fd 表 w.fds：t 為 capture | host | dir | pipe_r | pipe_w | req | sock | srv；模組只持有代號。
// - 路徑：Unix 絕對路徑對映到 HOST_ROOT（宿主暫存目錄）之下；相對路徑以虛擬 cwd 解析；不改宿主行程的 cwd。
// - stat：Windows 無 uid 與 Unix 權限位，一律報告擁有者為目前使用者、模式為 owner-only（見 PLAN §18）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const WASM = process.env.WSRV_WASM || path.join(os.tmpdir(), 'wsrv.wasm');
const HOST_ROOT = process.env.WSRV_ROOT || os.tmpdir();
const UID = 1000;

const ENOENT = 2, EBADF = 9, ENOMEM = 12, EACCES = 13, EEXIST = 17, EINVAL = 22, ENOSYS = 38;
const O = { WRONLY: 1, RDWR: 2, CREAT: 0o100, EXCL: 0o200, TRUNC: 0o1000, APPEND: 0o2000 };
const ENV = { HOME: '/home/user', USER: 'user', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };   // 與原生 WSL（Ubuntu-22.04 登入 shell）相同

class Wsrv {
  constructor() {
    this.exp = null;
    this.mem = null;
    this.heapTop = 0;
    this.blocks = new Map();     // 指標 → 配置大小（供 realloc）
    this.fds = new Map();        // fd → 物件（見檔首）
    this.nextFd = 3;
    this.vcwd = '/';
    this.errnoPtr = 0;
    this.stderr = [];            // 寫到 stdout／stderr 的內容（宿主，供檢查）
    this.delivered = [];         // sendmsg 交出的 fd（物件交接）：{ handle, fd, len, cmLen }
    this.envPtr = new Map();
    this.tls = new Map();
    this.nextKey = 1;
    this.tebValue = 0;
    // 傳輸掛鉤（由 unix_host.js 設定；伺服端單獨使用時為 null）
    this.onRequest = null;       // (bytes) 寫入請求 fd
    this.onRecvmsg = null;       // (fd, msgP) → 伺服端通道的 recvmsg（握手）
    this.onConnect = null;       // (fd) → connect
    this.onSendmsg = null;       // (fd, msgP) 通道 sendmsg 之後（登記 inflight）
    this.statOverride = null;    // (absPath, bufP) → 結果或 undefined
    this.accessOverride = null;  // (absPath) → 結果或 undefined
    this.mkdirOnChdir = null;    // (absPath) → true 表示 chdir 前建立該目錄
    // Unix 側與客體共用記憶體時：匿名／檔案映射只從 arena（{base,end,used}）配置，堆積上限 heapLimit（見 unix_host.js）。
    // 未設定（伺服端單獨使用，自己的記憶體）時維持舊行為。
    this.arena = null;
    this.heapLimit = 0;
  }

  // ---- 記憶體 ----
  u8() { return new Uint8Array(this.mem.buffer); }
  dv() { return new DataView(this.mem.buffer); }
  rd32(p) { return this.dv().getUint32(p, true); }
  wr32(p, v) { this.dv().setUint32(p, v >>> 0, true); }
  cstr(p) {
    if (!p) return '';
    const u = this.u8(); let e = p;
    while (u[e] !== 0) e++;
    return Buffer.from(u.subarray(p, e)).toString('latin1');
  }
  bytes(p, n) { return Uint8Array.from(this.u8().subarray(p, p + n)); }
  putBytes(p, arr) { this.u8().set(arr, p); }

  malloc(n) {
    n = Math.max(1, n >>> 0);
    const need = 8 + ((n + 15) & ~15);
    if (this.heapLimit && this.heapTop + need > this.heapLimit) throw new Error('堆積超出上限 0x' + this.heapLimit.toString(16) + '（與客體區段重疊）');
    if (this.heapTop + need > this.mem.buffer.byteLength) {
      this.mem.grow(Math.ceil((this.heapTop + need - this.mem.buffer.byteLength) / 65536));
    }
    const hdr = this.heapTop;
    this.wr32(hdr, n);
    this.heapTop += need;
    this.blocks.set(hdr + 8, n);
    return hdr + 8;
  }

  // ---- 載入（伺服端）----
  async load() {
    const mod = new WebAssembly.Module(fs.readFileSync(WASM));
    const L = LIBC(this);
    const env = {};
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.kind !== 'function') continue;
      env[imp.name] = L[imp.name] || (() => { throw new Error('wsrv 未實作的匯入：' + imp.name); });
    }
    const inst = await WebAssembly.instantiate(mod, { env });
    this.exp = inst.exports;
    this.mem = inst.exports.memory;
    this.heapTop = (this.mem.buffer.byteLength + 15) & ~15;
    this.errnoPtr = this.malloc(4);
    return this;
  }

  // 伺服端的登錄初始化與第一個行程／執行緒（對應 main.c 的 init_registry，以及 create_process／create_thread）
  boot(cfgDir = '/wineprefix', srvDir = null) {
    // 設定目錄 fd（request.c create_server_dir 的 open(".")）：登錄初始化需要 fchdir(config_dir_fd)
    const pp = this.malloc(cfgDir.length + 1);
    this.putBytes(pp, Buffer.from(cfgDir + '\0', 'latin1'));
    const cfgFd = LIBC(this).open64(pp, 0);
    if (cfgFd < 0) throw new Error('設定目錄無法開啟：' + cfgDir);
    this.exp.wsrv_set_config_dir_fd(cfgFd);
    // 伺服端目錄 fd（request.c create_server_dir 的 open(".")）：連線時 unix 側已位於 server-<dev>-<ino>
    if (srvDir) {
      const sp = this.malloc(srvDir.length + 1);
      this.putBytes(sp, Buffer.from(srvDir + '\0', 'latin1'));
      const srvFd = LIBC(this).open64(sp, 0);
      if (srvFd < 0) throw new Error('伺服端目錄無法開啟：' + srvDir);
      this.exp.wsrv_set_server_dir_fd(srvFd);
    }
    if (!this.exp.wsrv_init()) throw new Error('wsrv_init 失敗');
    // 前綴已啟動（wineboot 已完成）：預設開啟；PREFIX_BOOTED=0 時不提供（讓 run_wineboot 走 new_process 路徑，目前尚未支援）
    if (process.env.PREFIX_BOOTED !== '0' && !this.exp.wsrv_prefix_booted()) throw new Error('wsrv_prefix_booted 失敗');
    const procFd = this.newCapture(), thrFd = this.newCapture();
    if (!this.exp.wsrv_boot(procFd, thrFd)) throw new Error('wsrv_boot 失敗');
    return 1;
  }

  newCapture() { const fd = this.nextFd++; this.fds.set(fd, { t: 'capture', buf: [] }); return fd; }

  // ---- 傳輸墊片：處理一個請求 ----
  call(reqCode, reqBytes, varBytes = null) {
    const RS = this.exp.wsrv_request_size();
    const reqP = this.malloc(RS);
    const buf = new Uint8Array(RS); buf.set(reqBytes.subarray(0, RS));
    this.putBytes(reqP, buf);
    let varP = 0;
    if (varBytes && varBytes.length) { varP = this.malloc(varBytes.length); this.putBytes(varP, varBytes); }
    const repSize = this.exp.wsrv_reply_size();
    const repP = this.malloc(repSize);
    const status = this.exp.wsrv_call(reqCode, reqP, varP, repP) >>> 0;
    const reply = this.bytes(repP, repSize);
    const dp = this.exp.wsrv_reply_data_ptr(), dn = this.exp.wsrv_reply_data_size();
    const replyVar = dn ? this.bytes(dp, dn) : new Uint8Array(0);
    return { status, reply, replyVar };
  }
}

// ---- 共用 libc ----
function LIBC(w) {
  const L = {};
  const setErr = (e) => { if (w.errnoPtr) w.wr32(w.errnoPtr, e); };

  // 路徑：絕對路徑規範化；相對路徑以虛擬 cwd 解析；宿主路徑一律在 HOST_ROOT 之下
  // 規範化：去除結尾的 '/'（根目錄除外），使符號連結表以無結尾斜線的路徑查找
  const absOf = (p) => {
    const r = p.startsWith('/') ? path.posix.normalize(p) : path.posix.join(w.vcwd, p);
    return r.length > 1 && r.endsWith('/') ? r.slice(0, -1) : r;
  };
  // 解析中間元件的符號連結（最後一個元件不跟隨，lstat 語意）：例如 /wineprefix/dosdevices/c:/windows → /wineprefix/drive_c/windows
  const resolveDirs = (abs, depth = 0) => {
    if (!w.symlinks || depth > 16) return abs;
    const parts = abs.split('/').filter(Boolean);
    let cur = '/';
    for (let i = 0; i < parts.length; i++) {
      const next = path.posix.join(cur, parts[i]);
      if (i < parts.length - 1 && w.symlinks.has(next)) {
        const target = path.posix.resolve(path.posix.dirname(next), w.symlinks.get(next));
        return resolveDirs(path.posix.join(target, ...parts.slice(i + 1)), depth + 1);
      }
      cur = next;
    }
    return cur;
  };
  const hostOf = (absPath) => path.join(HOST_ROOT, resolveDirs(absPath).slice(1));
  // 宿主檔案覆蓋層（host_overlay.js）：虛擬路徑 w.overlay.mount 以下的檔案由 provider 提供（唯讀）；回傳相對路徑，否則 null
  const ovlRel = (abs) => {
    const r = resolveDirs(abs);
    for (const ov of (w.overlays || [])) {
      if (r === ov.mount) return { ov, rel: '' };
      if (r.startsWith(ov.mount + '/')) return { ov, rel: r.slice(ov.mount.length + 1) };
    }
    return null;
  };
  // open／opendir 跟隨最後一個元件的符號連結（與 open(2) 相同）
  const followAll = (abs, depth = 0) => {
    const p = resolveDirs(abs);
    if (w.symlinks && w.symlinks.has(p) && depth < 16) {
      return followAll(path.posix.resolve(path.posix.dirname(p), w.symlinks.get(p)), depth + 1);
    }
    return p;
  };

  // stat64 的 wasm32 佈局（OFFS=1 量測：大小 112；st_dev 0 st_ino 8 st_mode 16 st_nlink 20 st_uid 24 st_gid 28
  // st_rdev 32 st_size 40 st_blksize 48 st_blocks 56 st_atim 64 st_mtim 80 st_ctim 96；時間為 __timespec64）
  const fillStat = (st, bufP, modeOverride) => {
    const dv = w.dv();
    w.u8().fill(0, bufP, bufP + 112);
    const isDir = typeof st.isDirectory === 'function' ? st.isDirectory() : false;
    const mode = modeOverride !== undefined ? modeOverride : (isDir ? 0o40700 : 0o100600);
    dv.setBigUint64(bufP + 8, BigInt(st.ino || 0), true);
    dv.setUint32(bufP + 16, mode, true);
    dv.setUint32(bufP + 20, 1, true);
    dv.setUint32(bufP + 24, UID, true);
    dv.setUint32(bufP + 28, UID, true);
    dv.setBigUint64(bufP + 40, BigInt(st.size || 0), true);
    dv.setUint32(bufP + 48, 4096, true);
    dv.setBigUint64(bufP + 56, BigInt(Math.ceil((st.size || 0) / 512)), true);
    const now = Date.now();
    for (const [o, ms] of [[64, st.atimeMs ?? now], [80, st.mtimeMs ?? now], [96, st.ctimeMs ?? now]]) {
      const sec = Math.floor(ms / 1000);
      dv.setBigInt64(bufP + o, BigInt(sec), true);
      dv.setUint32(bufP + o + 8, Math.round((ms - sec * 1000) * 1e6) >>> 0, true);
    }
    return 0;
  };
  L.__fstat64_time64 = (fd, bufP) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'dir') return fillStat({ isDirectory: () => true, size: 0 }, bufP);
    if (o.t === 'ovl') return fillStat({ size: o.size, isDirectory: () => false }, bufP);
    if (o.t === 'host') return fillStat(fs.fstatSync(o.hfd), bufP);
    return fillStat({ size: 0 }, bufP, 0o10600);     // 管線／捕捉：FIFO 型
  };
  // stat：符號連結（虛擬表 w.symlinks）：lstat 報告 S_IFLNK，stat 跟隨到目標
  const statAbs = (abs, follow, bufP) => {
    if (w.statOverride) { const r = w.statOverride(abs, bufP); if (r !== undefined) return r; }
    const oh = ovlRel(abs);
    if (oh !== null) {
      const st = oh.ov.stat(oh.rel);
      if (!st) { setErr(ENOENT); return -1; }
      return fillStat({ size: st.size, isDirectory: () => st.isDirectory }, bufP);
    }
    if (w.symlinks && w.symlinks.has(abs)) {
      const target = w.symlinks.get(abs);
      if (!follow) return fillStat({ size: target.length }, bufP, 0o120777);
      return statAbs(path.posix.resolve(path.posix.dirname(abs), target), true, bufP);
    }
    try { return fillStat(follow ? fs.statSync(hostOf(abs)) : fs.lstatSync(hostOf(abs)), bufP); }
    catch (e) { setErr(ENOENT); return -1; }
  };
  const statPath = (follow) => (pathP, bufP) => statAbs(absOf(w.cstr(pathP)), follow, bufP);
  L.__stat64_time64 = statPath(true);
  L.__lstat64_time64 = statPath(false);
  L.stat = L.__stat64_time64; L.lstat = L.__lstat64_time64;

  // ---- 開啟／目錄 ----
  // 覆蓋層的開啟：唯讀；目錄回 dir fd；檔案回 ovl fd（含位置，read 依 provider 按需讀取）
  const ovlOpen = (abs, oh, flags) => {
    if ((flags & 3) !== 0 || (flags & O.CREAT)) { setErr(EACCES); return -1; }
    const st = oh.ov.stat(oh.rel);
    if (!st) { setErr(ENOENT); return -1; }
    const fd = w.nextFd++;
    w.fds.set(fd, st.isDirectory ? { t: 'dir', path: abs } : { t: 'ovl', rel: oh.rel, size: st.size, pos: 0, ov: oh.ov });
    return fd;
  };
  L.open64 = (pathP, flags) => {
    const abs = followAll(absOf(w.cstr(pathP)));
    const oh = ovlRel(abs);
    if (oh !== null) return ovlOpen(abs, oh, flags);
    const hp = hostOf(abs);
    if (fs.existsSync(hp) && fs.statSync(hp).isDirectory()) { const fd = w.nextFd++; w.fds.set(fd, { t: 'dir', path: abs }); return fd; }
    const acc = flags & 3;
    const creat = (flags & O.CREAT) !== 0, trunc = (flags & O.TRUNC) !== 0, app = (flags & O.APPEND) !== 0, excl = (flags & O.EXCL) !== 0;
    try {
      if (excl && creat && fs.existsSync(hp)) { setErr(EEXIST); return -1; }
      if (!creat && !fs.existsSync(hp)) { setErr(ENOENT); return -1; }
      // O_RDWR 等可讀寫開啟需保留讀取能力（mmap64 會讀取）：使用 r+／w+／a+，而非僅寫入的 w／a
      let mode;
      if (acc === 0) mode = 'r';
      else if (app) mode = 'a+';
      else if (trunc || !fs.existsSync(hp)) mode = 'w+';
      else mode = 'r+';
      const hfd = fs.openSync(hp, mode);
      const fd = w.nextFd++; w.fds.set(fd, { t: 'host', hfd });
      return fd;
    } catch (e) { setErr(e.code === 'EACCES' || e.code === 'EPERM' ? EACCES : EINVAL); return -1; }
  };
  L.open = L.open64;
  L.chdir = (pathP) => {
    const abs = absOf(w.cstr(pathP));
    const hp = hostOf(abs);
    if (!fs.existsSync(hp) && w.mkdirOnChdir && w.mkdirOnChdir(abs)) fs.mkdirSync(hp, { recursive: true });
    if (!fs.existsSync(hp) || !fs.statSync(hp).isDirectory()) { setErr(ENOENT); return -1; }
    w.vcwd = abs; return 0;
  };
  L.fchdir = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'dir') { setErr(EBADF); return -1; }
    w.vcwd = o.path; return 0;
  };
  L.getcwd = (bufP, size) => {
    const s = Buffer.from(w.vcwd + '\0', 'latin1');
    if (s.length > size) { setErr(34); return 0; }
    w.putBytes(bufP, s); return bufP;
  };
  L.mkdir = (pathP) => {
    try { fs.mkdirSync(hostOf(absOf(w.cstr(pathP)))); return 0; }
    catch (e) { setErr(e.code === 'EEXIST' ? EEXIST : ENOENT); return -1; }
  };
  L.access = (pathP) => {
    const abs = absOf(w.cstr(pathP));
    if (w.accessOverride) { const r = w.accessOverride(abs); if (r !== undefined) return r; }
    const ah = ovlRel(abs);
    if (ah !== null) { if (ah.ov.stat(ah.rel)) return 0; setErr(ENOENT); return -1; }
    if (fs.existsSync(hostOf(abs))) return 0;
    setErr(ENOENT); return -1;
  };
  L.realpath = (pathP, resP) => {
    const abs = absOf(w.cstr(pathP));
    const hp = hostOf(abs);
    if (!fs.existsSync(hp) && !fs.existsSync(path.dirname(hp))) { setErr(ENOENT); return 0; }
    const dst = resP || w.malloc(abs.length + 1);
    w.putBytes(dst, Buffer.from(abs + '\0', 'latin1'));
    return dst;
  };
  // symlink：Windows 上建立符號連結需要權限；記入虛擬表並回 0（路徑解析尚未跟隨此表，見 PLAN §18）
  w.symlinks = w.symlinks || new Map();
  L.symlink = (targetP, linkP) => {
    const link = absOf(w.cstr(linkP));
    if (w.symlinks.has(link)) { setErr(EEXIST); return -1; }
    w.symlinks.set(link, w.cstr(targetP)); return 0;
  };
  L.readlink = (pathP, buf, size) => {
    const t = w.symlinks && w.symlinks.get(absOf(w.cstr(pathP)));
    if (t === undefined) { setErr(ENOENT); return -1; }
    const b = Buffer.from(t, 'latin1'); const n = Math.min(b.length, size);
    w.putBytes(buf, Uint8Array.from(b.subarray(0, n))); return n;
  };
  L.unlink = (pathP) => { try { fs.unlinkSync(hostOf(absOf(w.cstr(pathP)))); return 0; } catch (e) { setErr(ENOENT); return -1; } };

  // ---- fd 操作（統一表）----
  L.close = (fd) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'host') fs.closeSync(o.hfd);
    w.fds.delete(fd); return 0;
  };
  L.write = (fd, bufP, n) => {
    const data = w.bytes(bufP, n);
    const o = w.fds.get(fd);
    if (o) {
      if (o.t === 'capture') { for (const b of data) o.buf.push(b); return n; }
      if (o.t === 'pipe_w') { for (const b of data) o.q.buf.push(b); return n; }
      if (o.t === 'host') return fs.writeSync(o.hfd, data);
      if (o.t === 'req') { if (!w.onRequest) throw new Error('寫入請求 fd 但未設定傳輸'); w.onRequest(data); return n; }
      setErr(EBADF); return -1;
    }
    if (fd === 1 || fd === 2) { w.stderr.push(Buffer.from(data).toString('latin1')); if (fd === 2) process.stderr.write(Buffer.from(data)); return n; }
    setErr(EBADF); return -1;
  };
  L.writev = (fd, iovP, cnt) => {
    let t = 0;
    for (let i = 0; i < cnt; i++) t += L.write(fd, w.rd32(iovP + 8 * i), w.rd32(iovP + 8 * i + 4));
    return t;
  };
  L.read = (fd, bufP, n) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'host') {
      const tmp = Buffer.alloc(n);
      const got = fs.readSync(o.hfd, tmp, 0, n, null);
      w.putBytes(bufP, tmp.subarray(0, got)); return got;
    }
    if (o.t === 'ovl') { const b = o.ov.read(o.rel, o.pos, n); o.pos += b.length; w.putBytes(bufP, b); return b.length; }
    if (o.t === 'pipe_r') {
      if (o.q.buf.length === 0) throw new Error('read 於空的管線：伺服端未回覆（協定不一致）');
      const take = o.q.buf.splice(0, Math.min(n, o.q.buf.length));
      w.putBytes(bufP, Uint8Array.from(take)); return take.length;
    }
    if (o.t === 'capture') return 0;
    setErr(EBADF); return -1;
  };
  L.pread64 = (fd, bufP, n, off) => {
    const o = w.fds.get(fd);
    if (o && o.t === 'ovl') { const b = o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), n); w.putBytes(bufP, b); return b.length; }
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    const tmp = Buffer.alloc(n);
    const got = fs.readSync(o.hfd, tmp, 0, n, Number(BigInt.asIntN(64, BigInt(off))));
    w.putBytes(bufP, tmp.subarray(0, got)); return got;
  };
  L.pwrite64 = (fd, bufP, n, off) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    return fs.writeSync(o.hfd, w.bytes(bufP, n), 0, n, Number(BigInt.asIntN(64, BigInt(off))));
  };
  L.ftruncate64 = (fd, len) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t !== 'host') return 0;
    try { fs.ftruncateSync(o.hfd, Number(BigInt.asIntN(64, BigInt(len)))); return 0; }
    catch (e) { setErr(EINVAL); return -1; }
  };
  // fcntl（time64 版名稱）：F_GETFL=3 回 O_RDWR；其餘旗標設定視為成功
  L.fcntl = (fd, cmd) => {
    if (!w.fds.has(fd)) { setErr(EBADF); return -1; }
    if (cmd === 3) return 2;
    return 0;
  };
  L.__fcntl_time64 = L.fcntl; L.__fcntl64 = L.fcntl;
  L.dup = (fd) => { const o = w.fds.get(fd); if (!o) { setErr(EBADF); return -1; } const n = w.nextFd++; w.fds.set(n, o); return n; };

  // ---- 管線與套接字（統一表）----
  L.pipe = (arrP) => {
    const q = { buf: [] };
    const rd = w.nextFd++, wr = w.nextFd++;
    w.fds.set(rd, { t: 'pipe_r', q }); w.fds.set(wr, { t: 'pipe_w', q });
    w.wr32(arrP, rd); w.wr32(arrP + 4, wr); return 0;
  };
  L.pipe2 = (arrP) => L.pipe(arrP);
  L.socket = () => { const fd = w.nextFd++; w.fds.set(fd, { t: 'sock' }); return fd; };
  L.setsockopt = () => 0; L.__setsockopt64 = L.setsockopt;
  L.getsockopt = () => 0; L.__getsockopt64 = L.getsockopt;
  L.connect = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'sock') { setErr(EBADF); return -1; }
    if (!w.onConnect) { setErr(ENOSYS); return -1; }
    return w.onConnect(fd);
  };
  L.recvmsg = (fd, msgP) => {
    if (!w.onRecvmsg) { setErr(ENOSYS); return -1; }
    return w.onRecvmsg(fd, msgP);
  };
  L.__recvmsg64 = L.recvmsg;
  // sendmsg：SCM_RIGHTS 的 fd 交給對端（記入 delivered；物件交接）。wasm32 佈局：
  // msghdr { name@0 namelen@4 iov@8 iovlen@12 control@16 controllen@20 flags@24 }；cmsghdr { len@0 level@4 type@8 data@12 }；iovec { base@0 len@4 }
  const sendmsg = (fd, msgP) => {
    if (!w.fds.has(fd)) { setErr(EBADF); return -1; }
    const iov = w.rd32(msgP + 8), iovlen = w.rd32(msgP + 12);
    const ctl = w.rd32(msgP + 16), ctlLen = w.rd32(msgP + 20);
    if (!iovlen) { setErr(EINVAL); return -1; }
    const len = w.rd32(iov + 4);
    const handle = len >= 4 ? w.rd32(w.rd32(iov)) : 0;
    if (ctlLen >= 16 && w.rd32(ctl + 4) === 1 && w.rd32(ctl + 8) === 1) {
      w.delivered.push({ handle, fd: w.rd32(ctl + 12), len, cmLen: w.rd32(ctl) });
    }
    if (w.onSendmsg) w.onSendmsg(fd, msgP);
    return len;
  };
  L.sendmsg = sendmsg; L.__sendmsg64 = sendmsg;
  // __cmsg_nxthdr（glibc CMSG_NXTHDR；wasm32 的 CMSG_ALIGN 為 4）
  L.__cmsg_nxthdr = (msgP, cmsgP) => {
    const ctl = w.rd32(msgP + 16), ctlLen = w.rd32(msgP + 20);
    if (ctlLen < 12) return 0;
    if (!cmsgP) return ctl;
    const len = w.rd32(cmsgP);
    if (len < 12) return 0;
    const next = cmsgP + ((len + 3) & ~3);
    if (next + 12 > ctl + ctlLen) return 0;
    return next;
  };

  // ---- 記憶體與字串 ----
  L.malloc = (n) => w.malloc(n);
  L.calloc = (n, m) => { const p = w.malloc(n * m); w.u8().fill(0, p, p + n * m); return p; };
  L.free = (p) => { if (p) w.blocks.delete(p); };
  L.realloc = (p, n) => {
    const q = w.malloc(n);
    if (p) { const old = w.blocks.get(p) || 0; w.u8().copyWithin(q, p, p + Math.min(old, n)); }
    return q;
  };
  L.strlen = (p) => { const u = w.u8(); let e = p; while (u[e]) e++; return e - p; };
  L.strcmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.strncmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; } return 0; };
  L.strcasecmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { let x = u[a + i], y = u[b + i]; x = (x >= 65 && x <= 90) ? x + 32 : x; y = (y >= 65 && y <= 90) ? y + 32 : y; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.memcmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) if (u[a + i] !== u[b + i]) return u[a + i] - u[b + i]; return 0; };
  L.strcpy = (d, s) => { const u = w.u8(); let i = 0; for (;; i++) { u[d + i] = u[s + i]; if (!u[s + i]) break; } return d; };
  L.strcat = (d, s) => { L.strcpy(d + L.strlen(d), s); return d; };
  L.strdup = (s) => { const n = L.strlen(s); const q = w.malloc(n + 1); w.u8().copyWithin(q, s, s + n + 1); return q; };
  L.strrchr = (s, c) => { const u = w.u8(); let r = 0; for (let p = s; ; p++) { if (u[p] === (c & 255)) r = p; if (!u[p]) break; } return r; };
  L.strchr = (s, c) => { const u = w.u8(); for (let p = s; ; p++) { if (u[p] === (c & 255)) return p; if (!u[p]) return 0; } };
  L.strpbrk = (s, acc) => { const u = w.u8(); const set = new Set(w.bytes(acc, L.strlen(acc))); for (let p = s; u[p]; p++) if (set.has(u[p])) return p; return 0; };
  L.strcspn = (s, rej) => { const u = w.u8(); const set = new Set(w.bytes(rej, L.strlen(rej))); let i = 0; while (u[s + i] && !set.has(u[s + i])) i++; return i; };
  L.strerror = (e) => { const m = Buffer.from('errno ' + e + '\0', 'latin1'); const p = w.malloc(m.length); w.putBytes(p, m); return p; };
  L.atoi = (p) => parseInt(w.cstr(p), 10) | 0;
  L.tolower = (c) => (c >= 65 && c <= 90) ? c + 32 : c;
  // umask：與 glibc 相同，回傳前一個遮罩（行程初值 022）；init_files 先設 0777 再還原（file.c:3091）。
  let umaskVal = 0o022;
  L.umask = (m) => { const old = umaskVal; umaskVal = m & 0o777; return old; };
  // prctl：只實作 Wine 用到的兩個——PR_SET_NAME（15，行程名，env.c set_process_name）與 PR_SET_PTRACER（0x59616d61，server.c）；
  // 兩者在宿主都沒有可觀察的效果，成功回 0。其他選項無資料，回 -1／EINVAL（不默默成功）。
  L.prctl = L.__prctl_time64 = (opt) => {
    if (opt === 15 || opt === 0x59616d61) return 0;
    setErr(22); return -1;
  };
  // isatty：宿主的標準輸入輸出不是終端機（與原生軌跡擷取時相同：stdout／stderr 接到管線）→ 0，errno＝ENOTTY(25)。
  L.isatty = () => { setErr(25); return 0; };
  // __time64（glibc，time_t 為 64 位元）：回傳 i64（BigInt），非 NULL 的 tP 同時寫入。
  L.__time64 = (tP) => { const t = BigInt(Math.floor(Date.now() / 1000)); if (tP) w.dv().setBigInt64(tP, t, true); return t; };
  L.getpid = () => 1000;   // 宿主固定的行程號
  L.getuid = () => UID;
  L.getgid = () => UID;
  L.geteuid = () => UID;
  L.__errno_location = () => w.errnoPtr;

  // 環境變數（固定表）
  L.getenv = (nameP) => {
    const k = w.cstr(nameP);
    if (!(k in ENV)) return 0;
    if (!w.envPtr.has(k)) { const s = Buffer.from(ENV[k] + '\0', 'latin1'); const p = w.malloc(s.length); w.putBytes(p, s); w.envPtr.set(k, p); }
    return w.envPtr.get(k);
  };
  L.unsetenv = () => 0;

  // printf 族：wasm32 的變長參數以指向緩衝區的指標傳入；依型別大小（4／8）對齊讀取
  const vaReader = (va) => {
    let p = va;
    return {
      i32: () => { const v = w.rd32(p); p += 4; return v; },
      i64: () => { p = (p + 7) & ~7; const v = w.dv().getBigInt64(p, true); p += 8; return v; },
      f64: () => { p = (p + 7) & ~7; const v = w.dv().getFloat64(p, true); p += 8; return v; },
    };
  };
  const format = (fmtP, va) => {
    const f = w.cstr(fmtP);
    const ar = vaReader(va);
    let out = '';
    for (let i = 0; i < f.length; i++) {
      const c = f[i];
      if (c !== '%') { out += c; continue; }
      let j = i + 1;
      while (j < f.length && /[-+ #0]/.test(f[j])) j++;
      while (j < f.length && /[0-9.]/.test(f[j])) j++;
      let len = '';
      while (j < f.length && /[hlLqjzt]/.test(f[j])) len += f[j++];
      const conv = f[j]; i = j;
      if (conv === '%') { out += '%'; continue; }
      const wide = /[ljzqtL]/.test(len);
      switch (conv) {
        case 's': { const p = ar.i32(); out += p ? w.cstr(p) : '(null)'; break; }
        case 'c': out += String.fromCharCode(ar.i32() & 255); break;
        case 'd': case 'i': out += (wide ? ar.i64() : BigInt(ar.i32() | 0)).toString(); break;
        case 'u': out += (wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0)).toString(); break;
        case 'x': case 'X': { const v = wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0); const s = v.toString(16); out += conv === 'X' ? s.toUpperCase() : s; break; }
        case 'o': out += (wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0)).toString(8); break;
        case 'p': out += '0x' + (ar.i32() >>> 0).toString(16); break;
        case 'f': case 'g': case 'e': out += String(ar.f64()); break;
        default: throw new Error('printf：未支援的轉換 %' + conv);
      }
    }
    return Buffer.from(out, 'latin1');
  };
  const emit = (fp, b) => { if (fp === 2) process.stderr.write(b); else w.stderr.push(b.toString('latin1')); };
  L.fprintf = (fp, fmtP, va) => { const b = format(fmtP, va); emit(fp, b); return b.length; };
  L.vfprintf = L.fprintf;
  L.printf = (fmtP, va) => { const b = format(fmtP, va); emit(1, b); return b.length; };
  L.snprintf = (buf, size, fmtP, va) => {
    const b = format(fmtP, va);
    if (size) { const n = Math.min(b.length, size - 1); w.putBytes(buf, Uint8Array.from(b.subarray(0, n))); w.u8()[buf + n] = 0; }
    return b.length;
  };
  L.vsnprintf = L.snprintf;
  L.asprintf = (retP, fmtP, va) => {
    const b = format(fmtP, va);
    const p = w.malloc(b.length + 1); w.putBytes(p, Uint8Array.from(b)); w.u8()[p + b.length] = 0;
    w.wr32(retP, p); return b.length;
  };
  L.perror = (msgP) => { const e = w.rd32(w.errnoPtr); process.stderr.write((msgP ? w.cstr(msgP) + ': ' : '') + 'errno ' + e + '\n'); };
  L.exit = (code) => { throw new Error('exit(' + code + ')'); };
  L._exit = L.exit;
  L.abort = () => { throw new Error('abort()'); };
  L.__assert_fail = (a, f, l) => { throw new Error('assert: ' + w.cstr(a) + ' (' + w.cstr(f) + ':' + l + ')'); };

  // 時間
  L.__clock_gettime64 = (clk, tsP) => {
    const ns = process.hrtime.bigint();
    w.dv().setBigInt64(tsP, ns / 1000000000n, true);
    w.dv().setBigInt64(tsP + 8, ns % 1000000000n, true);
    return 0;
  };
  L.__gettimeofday64 = (tvP) => {
    const ms = Date.now();
    w.dv().setBigInt64(tvP, BigInt(Math.floor(ms / 1000)), true);
    w.dv().setBigInt64(tvP + 8, BigInt((ms % 1000) * 1000), true);
    return 0;
  };
  L.usleep = () => 0;
  L.sched_yield = () => 0;

  // 訊號與處理器（in-process：不投遞非同步訊號，已知限制見 PLAN §18）
  L.sigemptyset = (p) => { w.u8().fill(0, p, p + 8); return 0; };
  L.sigaddset = () => 0;
  L.sigprocmask = () => 0;
  L.pthread_sigmask = () => 0;
  L.sigaction = () => 0;
  L.sigaltstack = () => 0;
  L.sched_getaffinity = (pid, size, maskP) => { w.u8().fill(0, maskP, maskP + size); w.u8()[maskP] = 1; return 0; };
  // sysconf：以 glibc 數值回報伺服端與 Unix 側實際查詢的名稱（server/mapping.c init_memory 依 _SC_PAGESIZE 設 page_mask；
  // 曾全部回 1，使 page_mask = 0，map_view 的頁取整檢查把 locale.nls 的 0xBC616 誤判為超出 0xBD000）。未知名稱依 POSIX 回 -1／EINVAL。
  const SC_CLK_TCK = 2, SC_PAGESIZE = 30, SC_NPROCESSORS_ONLN = 84, SC_PHYS_PAGES = 85;
  // setlocale／nl_langinfo：與 glibc 相同。初始為 "C"；名稱 ""＝取 ENV.LANG（與原生 WSL 相同的 C.UTF-8）；
  // 只支援 C／POSIX／C.UTF-8（WSL 的 locale -a 內的 C.utf8）；其他名稱沒有資料，回 NULL（失敗），不默默接受。
  // nl_langinfo(CODESET=14)：C → ANSI_X3.4-1968，C.UTF-8 → UTF-8。回傳字串為宿主配置、與程式生命期相同。
  const LOCALE_CANON = { 'C': 'C', 'POSIX': 'C', 'C.UTF-8': 'C.UTF-8', 'C.utf8': 'C.UTF-8' };
  const curLocale = new Map(), localeStr = new Map();
  const localeCstr = (s) => {
    if (!localeStr.has(s)) { const p = w.malloc(s.length + 1); w.putBytes(p, Buffer.from(s + '\0', 'latin1')); localeStr.set(s, p); }
    return localeStr.get(s);
  };
  L.setlocale = (cat, namep) => {
    if (!namep) return localeCstr(curLocale.get(cat) || 'C');
    let name = w.cstr(namep);
    if (name === '') name = ENV.LANG;
    const canon = LOCALE_CANON[name];
    if (canon === undefined) return 0;
    curLocale.set(cat, canon);
    return localeCstr(canon);
  };
  L.nl_langinfo = (item) => {
    const CODESET = 14, LC_CTYPE = 0;
    if (item !== CODESET) { setErr(EINVAL); return 0; }
    return localeCstr((curLocale.get(LC_CTYPE) || 'C') === 'C.UTF-8' ? 'UTF-8' : 'ANSI_X3.4-1968');
  };
  L.sysconf = (name) => {
    switch (name) {
      case SC_CLK_TCK: return 100;                                  // USER_HZ
      case SC_PAGESIZE: return 4096;                                // 與 w.mem 的頁單位一致（頁權限表以 4096 為單位）
      case SC_NPROCESSORS_ONLN: return 1;
      case SC_PHYS_PAGES: return Math.floor(w.u8().length / 4096); // 線性記憶體的頁數
      default: setErr(EINVAL); return -1;
    }
  };
  L.get_nprocs = () => 1;

  // epoll（伺服端引導時登記 fd；不回報事件，見 PLAN §17）
  L.epoll_create = () => { const fd = w.nextFd++; w.fds.set(fd, { t: 'capture', buf: [] }); return fd; };
  L.epoll_create1 = L.epoll_create;
  L.epoll_ctl = (epfd) => { if (!w.fds.has(epfd)) { setErr(EBADF); return -1; } return 0; };
  L.epoll_wait = () => 0;

  // 目錄列舉（dirent64 的 wasm32 佈局：d_ino@0 d_off@8 d_reclen@16(u16) d_type@18(u8) d_name@19）
  const dirs = new Map();
  const DT = { file: 8, dir: 4 };
  const openDir = (pathP) => {
    const abs = followAll(absOf(w.cstr(pathP)));
    try {
      const names = fs.readdirSync(hostOf(abs));
      const dp = w.malloc(16);
      dirs.set(dp, { names: ['.', '..', ...names], i: 0, buf: w.malloc(280) });
      return dp;
    } catch (e) { setErr(e.code === 'ENOENT' ? ENOENT : ENOTDIR); return 0; }
  };
  L.opendir = openDir;
  L.fdopendir = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'dir') { setErr(ENOTDIR); return 0; }
    const p = Buffer.from(o.path + '\0', 'latin1'); const q = w.malloc(p.length); w.putBytes(q, p);
    return openDir(q);
  };
  const readdir = (dp) => {
    const d = dirs.get(dp); if (!d) { setErr(EBADF); return 0; }
    if (d.i >= d.names.length) return 0;
    const nm = Buffer.from(d.names[d.i++], 'latin1');
    const b = d.buf, dv = w.dv();
    w.u8().fill(0, b, b + 280);
    dv.setBigUint64(b, BigInt(d.i), true);
    dv.setUint16(b + 16, 280, true);
    w.u8()[b + 18] = DT.dir;
    w.putBytes(b + 19, Uint8Array.from(nm));
    return b;
  };
  L.readdir64 = readdir; L.readdir = readdir;
  L.closedir = (dp) => { dirs.delete(dp); return 0; };

  // stdio（FILE* 為本模組內的代號；底層為上方的 fd 表）。模式對映 glibc 的 fopen
  const files = new Map();
  const modeFlags = (m) => ({ 'r': 0, 'r+': 2, 'w': 0o1101, 'w+': 0o1102, 'a': 0o2101, 'a+': 0o2102 })[m.replace('b', '')];
  const newFile = (fd) => { const fp = w.malloc(16); files.set(fp, { fd, eof: false }); return fp; };
  L.fopen64 = (pathP, modeP) => {
    const fl = modeFlags(w.cstr(modeP));
    if (fl === undefined) { setErr(EINVAL); return 0; }
    const fd = L.open64(pathP, fl);
    return fd < 0 ? 0 : newFile(fd);
  };
  L.fopen = L.fopen64;
  L.fdopen = (fd) => (w.fds.has(fd) ? newFile(fd) : (setErr(EBADF), 0));
  L.fclose = (fp) => { const f = files.get(fp); if (!f) { setErr(EBADF); return -1; } files.delete(fp); return L.close(f.fd); };
  L.fgets = (buf, n, fp) => {
    const f = files.get(fp); if (!f) return 0;
    const one = w.malloc(1); let i = 0;
    while (i < n - 1) {
      if (L.read(f.fd, one, 1) <= 0) { f.eof = true; break; }
      const c = w.u8()[one]; w.u8()[buf + i++] = c;
      if (c === 10) break;
    }
    if (i === 0) return 0;
    w.u8()[buf + i] = 0; return buf;
  };
  L.fputs = (sP, fp) => { const f = files.get(fp); if (!f) return -1; const n = L.strlen(sP); return L.write(f.fd, sP, n) === n ? 0 : -1; };
  L.fputc = (c, fp) => { const f = files.get(fp); if (!f) return -1; const one = w.malloc(1); w.u8()[one] = c; return L.write(f.fd, one, 1) === 1 ? (c & 255) : -1; };
  L.fwrite = (ptr, size, nmemb, fp) => { const f = files.get(fp); if (!f) return 0; const n = size * nmemb; return L.write(f.fd, ptr, n) === n ? nmemb : 0; };
  L.strtoul = (sP, endP, base) => {
    const s = w.cstr(sP); const m = /^\s*([+-]?(0[xX])?[0-9a-fA-F]+)/.exec(s);
    const v = m ? parseInt(m[1], base || 10) >>> 0 : 0;
    if (endP) w.wr32(endP, sP + (m ? m[0].length : 0));
    return v;
  };

  // mmap64：唯讀檔案映射以複製實作（伺服端載入 l_intl.nls 等）；匿名映射為零填充。MAP_FAILED＝-1
  // Unix 側（w.arena 已設定）：映射只配置在 arena 內，地址提示與 MAP_FIXED／MAP_FIXED_NOREPLACE 依 Linux 語意處理；
  // 區外（客體映像、堆疊、TEB 等）一律視為已占用，不默默成功。munmap 真正釋放 arena 區段。
  const MAP_FIXED = 0x10, MAP_FIXED_NOREPLACE = 0x100000, PG = 4096;
  // 可供固定位址映射的範圍：arena 之外，由宿主登記（A.fixed，見 unix_host.js：KUSER_SHARED_DATA 0x7ffe0000）。
  const inFixedRange = (s, size) => (w.arena.fixed || []).some(([fb, fe]) => s >= fb && s + size <= fe);
  const arenaTake = (s, size) => {
    const A = w.arena;
    if (!((s >= A.base && s + size <= A.end) || inFixedRange(s, size))) return false;
    for (const [us, ue] of A.used) if (s < ue && us < s + size) return false;
    return true;
  };
  const arenaCarve = (s, e) => {
    const out = [];
    for (const [us, ue] of w.arena.used) {
      if (ue <= s || us >= e) { out.push([us, ue]); continue; }
      if (us < s) out.push([us, s]);
      if (ue > e) out.push([e, ue]);
    }
    w.arena.used = out;
  };
  const arenaMap = (addr, len, flags, fd, off) => {
    const A = w.arena;
    const size = Math.max(PG, Math.ceil(len / PG) * PG);
    let at = -1;
    if (flags & MAP_FIXED) {
      // 固定位址（Linux 語意：覆蓋既有映射）：只要求範圍在 arena 或登記的固定範圍內，重疊區段由 arenaCarve 取代。
      if (!addr || !((addr >= A.base && addr + size <= A.end) || inFixedRange(addr, size))) { setErr(ENOMEM); return -1; }
      arenaCarve(addr, addr + size); at = addr;
    } else if (addr && arenaTake(addr, size)) {
      at = addr;
    } else if (addr && (flags & MAP_FIXED_NOREPLACE)) {
      setErr(EEXIST); return -1;
    } else {
      let cur = A.base;
      for (const [us, ue] of [...A.used].sort((x, y) => x[0] - y[0])) {
        if (cur + size <= us) break;
        if (ue > cur) cur = ue;
      }
      if (cur + size <= A.end) at = cur;
    }
    if (at < 0) { setErr(ENOMEM); return -1; }
    const data = fd >= 0 ? (() => {
      const o = w.fds.get(fd);
      if (o && o.t === 'ovl') return o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), len);
      if (!o || o.t !== 'host') return undefined;
      const buf = Buffer.alloc(len);
      const got = fs.readSync(o.hfd, buf, 0, len, Number(BigInt.asIntN(64, BigInt(off))));
      return Uint8Array.from(buf.subarray(0, got));
    })() : null;
    if (fd >= 0 && data === undefined) { setErr(EBADF); return -1; }
    if (process.env.UNIX_TRACE) console.log('MMAPDBG at=0x' + at.toString(16) + ' len=' + len + ' fd=' + fd + ' kind=' + (w.fds.get(fd) || {}).t + ' off=' + off + ' copied=' + (data ? data.length : 'none'));
    w.arena.used.push([at, at + size]); w.arena.used.sort((x, y) => x[0] - y[0]);
    w.u8().fill(0, at, at + size);
    if (data) w.putBytes(at, data);
    return at;
  };
  L.mmap64 = (addr, len, prot, flags, fd, off) => {
    if (w.arena) return arenaMap(addr, len, flags, fd, off);
    if (fd < 0) { const p = w.malloc(len); w.u8().fill(0, p, p + len); return p; }
    const o = w.fds.get(fd);
    if (o && o.t === 'ovl') { const p = w.malloc(len); w.u8().fill(0, p, p + len); w.putBytes(p, o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), len)); return p; }
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    const buf = Buffer.alloc(len);
    const got = fs.readSync(o.hfd, buf, 0, len, Number(BigInt.asIntN(64, BigInt(off))));
    const p = w.malloc(len); w.u8().fill(0, p, p + len); w.putBytes(p, Uint8Array.from(buf.subarray(0, got)));
    return p;
  };
  // sscanf（C locale）：支援空白、字面字元、%d %i %u %x %o %s %c %n，長度修飾 h/l/ll（wasm32 的 long 為 4 位元組）
  const scanf = (strP, fmtP, va) => {
    const s = w.cstr(strP), f = w.cstr(fmtP), ar = vaReader(va);
    let si = 0, count = 0;
    for (let fi = 0; fi < f.length; fi++) {
      const c = f[fi];
      if (/\s/.test(c)) { while (si < s.length && /\s/.test(s[si])) si++; continue; }
      if (c !== '%') { if (s[si] !== c) break; si++; continue; }
      fi++;
      let len = '';
      while (fi < f.length && /[hlLqjzt]/.test(f[fi])) len += f[fi++];
      const conv = f[fi];
      if (conv === '%') { if (s[si] !== '%') break; si++; continue; }
      if (conv === 'n') { const p = ar.i32(); if (p) w.wr32(p, si); continue; }
      if (conv !== 'c') while (si < s.length && /\s/.test(s[si])) si++;
      if (si >= s.length && conv !== 'n') break;
      if ('diuxXo'.includes(conv)) {
        const rest = s.slice(si);
        const re = conv === 'x' || conv === 'X' ? /^[+-]?(0[xX])?[0-9a-fA-F]+/
          : conv === 'o' ? /^[+-]?[0-7]+/
          : conv === 'i' ? /^[+-]?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/
          : /^[+-]?[0-9]+/;
        const m = re.exec(rest);
        if (!m) break;
        const text = m[0];
        const neg = text[0] === '-';
        let body = text.replace(/^[+-]/, '');
        let radix = conv === 'x' || conv === 'X' ? 16 : conv === 'o' ? 8 : 10;
        if (conv === 'i') {
          if (/^0[xX]/.test(body)) { radix = 16; body = body.slice(2); }
          else if (/^0/.test(body)) radix = 8;
        } else if (radix === 16 && /^0[xX]/.test(body)) body = body.slice(2);
        let v = parseInt(body, radix) >>> 0;
        if (neg) v = (-v) >>> 0;
        const p = ar.i32();
        if (len === 'll' || len === 'j' || len === 'q') { w.wr32(p, v); w.wr32(p + 4, 0); }
        else if (len === 'h') { w.u8()[p] = v & 0xff; w.u8()[p + 1] = (v >> 8) & 0xff; }
        else w.wr32(p, v);
        si += text.length; count++;
      } else if (conv === 's') {
        const m = /^\S+/.exec(s.slice(si));
        if (!m) break;
        const p = ar.i32();
        w.putBytes(p, Buffer.from(m[0] + '\0', 'latin1'));
        si += m[0].length; count++;
      } else if (conv === 'c') {
        const p = ar.i32();
        w.u8()[p] = s.charCodeAt(si) & 0xff; si++; count++;
      } else break;
    }
    return count;
  };
  L.__isoc99_sscanf = (strP, fmtP, va) => scanf(strP, fmtP, va);
  L.sscanf = L.__isoc99_sscanf;
  // munmap：arena 內的區段真正釋放（可被之後的映射重用）；區外（客體區段）為無動作，記入偏離清單
  L.munmap = (addr, len) => {
    if (w.arena && addr >= w.arena.base && addr < w.arena.end) arenaCarve(addr, addr + Math.ceil(len / PG) * PG);
    return 0;
  };
  // mprotect：平坦記憶體沒有頁保護位元（PLAN §12），保護變更以成功回報，不改變內容
  L.mprotect = () => 0;
  // uname：struct utsname（6 欄位，各 65 位元組）；報告與 WSL 的 Linux i686 宿主相同的欄位值
  // glibc ctype 表（C locale，ASCII）：索引可到 -128..255；位元值與 glibc 小端序的 _IS* 相同
  let ctypeB = 0, ctypeLow = 0, ctypeUp = 0;
  const ctypeTables = () => {
    if (ctypeB) return;
    const bits = { upper: 0x100, lower: 0x200, alpha: 0x400, digit: 0x800, xdigit: 0x1000, space: 0x2000,
      print: 0x4000, graph: 0x8000, blank: 0x1, cntrl: 0x2, punct: 0x4, alnum: 0x8 };
    const tb = w.malloc(384 * 2), base = tb + 128 * 2;
    const tl = w.malloc(384 * 4), baseL = tl + 128 * 4;
    const tu = w.malloc(384 * 4), baseU = tu + 128 * 4;
    const u8 = w.u8();
    for (let i = -128; i < 256; i++) {
      let v = 0;
      if (i >= 0 && i < 128) {
        const ch = String.fromCharCode(i);
        if (/[A-Z]/.test(ch)) v |= bits.upper | bits.alpha | bits.alnum | bits.print | bits.graph;
        if (/[a-z]/.test(ch)) v |= bits.lower | bits.alpha | bits.alnum | bits.print | bits.graph;
        if (/[0-9]/.test(ch)) v |= bits.digit | bits.alnum | bits.print | bits.graph;
        if (/[0-9a-fA-F]/.test(ch)) v |= bits.xdigit;
        if (/[ \t\n\v\f\r]/.test(ch)) v |= bits.space;
        if (ch === ' ' || ch === '\t') v |= bits.blank;
        if (i < 32 || i === 127) v |= bits.cntrl;
        if (i >= 32 && i < 127 && !/[A-Za-z0-9 ]/.test(ch)) v |= bits.punct | bits.print | bits.graph;
        if (ch === ' ') v |= bits.print;
        w.wr32(baseL + i * 4, ch.toLowerCase().charCodeAt(0));
        w.wr32(baseU + i * 4, ch.toUpperCase().charCodeAt(0));
      } else {
        w.wr32(baseL + i * 4, i & 0xffffffff);
        w.wr32(baseU + i * 4, i & 0xffffffff);
      }
      u8[base + i * 2] = v & 0xff;
      u8[base + i * 2 + 1] = (v >> 8) & 0xff;
    }
    ctypeB = w.malloc(4); w.wr32(ctypeB, base);
    ctypeLow = w.malloc(4); w.wr32(ctypeLow, baseL);
    ctypeUp = w.malloc(4); w.wr32(ctypeUp, baseU);
  };
  L.__ctype_b_loc = () => { ctypeTables(); return ctypeB; };
  L.__ctype_tolower_loc = () => { ctypeTables(); return ctypeLow; };
  L.__ctype_toupper_loc = () => { ctypeTables(); return ctypeUp; };
  L.uname = (bufP) => {
    const fields = ['Linux', 'localhost', '5.15.0', '#1 SMP', 'i686', ''];
    w.u8().fill(0, bufP, bufP + 6 * 65);
    fields.forEach((f, i) => w.putBytes(bufP + i * 65, Buffer.from(f + '\0', 'latin1')));
    return 0;
  };

  // pthread TLS（單執行緒）：NtCurrentTeb 以 teb_key 取值；未設定者回傳 w.tebValue
  L.pthread_key_create = (keyP) => { const k = w.nextKey++; w.wr32(keyP, k); return 0; };
  L.pthread_setspecific = (k, v) => { w.tls.set(k, v); return 0; };
  L.pthread_getspecific = (k) => (w.tls.has(k) ? w.tls.get(k) : w.tebValue);
  L.pthread_self = () => 1;
  L.pthread_mutex_lock = () => 0;
  L.pthread_mutex_unlock = () => 0;

  return L;
}

module.exports = { Wsrv, WASM, LIBC, HOST_ROOT, UID };

if (require.main === module) {
  (async () => {
    const w = await new Wsrv().load();
    console.log('loaded', WASM, 'request size', w.exp.wsrv_request_size(), 'reply size', w.exp.wsrv_reply_size());
    console.log('boot', w.boot());
  })().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}
