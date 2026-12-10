// M1 B3 第二批：宿主層（JS）。載入 wineserver 獨立模組 wsrv.wasm，提供：
//   - libc 墊片（hello 路徑會走到的函式，語意對照 glibc i386）；其餘仍是「具名未實作」存根（呼叫即丟錯，不靜默）
//   - malloc／free／realloc：配置在 wsrv 自己的線性記憶體內（記憶體不足時 memory.grow）
//   - fd 層：檔案用宿主（Node）真實的 fd；回覆用「捕捉 fd」（寫入即收進宿主緩衝，對應 server 的 reply_fd）
//   - 傳輸墊片 call()：把請求結構與變長資料複製進 wsrv 記憶體，呼叫 wsrv_call，讀回 status 與回覆
// 注意：本層只實作 hello 路徑需要的部分；其他請求與函式保持具名存根。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const WASM = process.env.WSRV_WASM || path.join(os.tmpdir(), 'wsrv.wasm');

const ENOENT = 2, EBADF = 9, EACCES = 13, EEXIST = 17, EINVAL = 22;
// glibc i386 的 open 旗標值（Linux）
const O = { WRONLY: 1, RDWR: 2, CREAT: 0o100, EXCL: 0o200, TRUNC: 0o1000, APPEND: 0o2000 };

class Wsrv {
  constructor() {
    this.exp = null;
    this.mem = null;
    this.errnoPtr = 0;
    this.heapTop = 0;
    this.blocks = new Map();   // 指標 → 配置大小（供 realloc 複製）
    this.capture = new Map();  // 捕捉 fd → 寫入的位元組陣列（回覆用）
    this.nextCapture = 100000;
    this.fdOwn = new Set();    // 宿主真實 fd（由 open64 開啟）
    this.stderr = [];          // fputs／fwrite 等寫到 stderr 的內容（宿主）
    this.delivered = [];       // sendmsg 交給 client 的物件：{ handle, fd }（見 L.sendmsg）
  }

  // ---- 記憶體存取 ----
  u8() { return new Uint8Array(this.mem.buffer); }
  dv() { return new DataView(this.mem.buffer); }
  rd32(p) { return this.dv().getUint32(p, true); }
  wr32(p, v) { this.dv().setUint32(p, v >>> 0, true); }
  rd64(p) { return this.dv().getBigUint64(p, true); }
  wr64(p, v) { this.dv().setBigUint64(p, BigInt.asUintN(64, BigInt(v)), true); }
  cstr(p) {
    const u = this.u8(); let e = p;
    while (u[e] !== 0) e++;
    return Buffer.from(u.subarray(p, e)).toString('utf8');
  }
  bytes(p, n) { return Uint8Array.from(this.u8().subarray(p, p + n)); }
  putBytes(p, arr) { this.u8().set(arr, p); }

  // ---- malloc（bump，8 位元組前導存放大小；free 不回收）----
  malloc(n) {
    n = Math.max(1, n >>> 0);
    const need = 8 + ((n + 15) & ~15);
    if (this.heapTop + need > this.mem.buffer.byteLength) {
      const pages = Math.ceil((this.heapTop + need - this.mem.buffer.byteLength) / 65536);
      this.mem.grow(pages);
    }
    const hdr = this.heapTop;
    this.wr32(hdr, n);
    const p = hdr + 8;
    this.heapTop += need;
    this.blocks.set(p, n);
    return p;
  }

  // ---- 載入 ----
  async load() {
    const mod = new WebAssembly.Module(fs.readFileSync(WASM));
    const env = {};
    const self = this;
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.kind !== 'function') continue;
      const impl = LIBC(self)[imp.name];
      env[imp.name] = impl || (() => { throw new Error('wsrv 未實作的匯入：' + imp.name); });
    }
    const inst = await WebAssembly.instantiate(mod, { env });
    this.exp = inst.exports;
    this.mem = inst.exports.memory;
    // 堆積從目前的記憶體尾端開始（資料段與堆疊之後）
    this.heapTop = (this.mem.buffer.byteLength + 15) & ~15;
    this.errnoPtr = this.malloc(4);
    return this;
  }

  // ---- 引導：建立第一個行程與執行緒（fd 為捕捉 fd）----
  boot() {
    const procFd = this.newCapture(), thrFd = this.newCapture();
    const ok = this.exp.wsrv_boot(procFd, thrFd);
    if (!ok) throw new Error('wsrv_boot 失敗');
    this.procFd = procFd; this.thrFd = thrFd;
    return ok;
  }

  newCapture() { const fd = this.nextCapture++; this.capture.set(fd, []); return fd; }

  // ---- 傳輸墊片：處理一個請求 ----
  // reqBytes：固定大小的請求（Uint8Array，長度 ≤ wsrv_request_size()）；varBytes：變長資料（可選）
  call(reqCode, reqBytes, varBytes = null) {
    const RS = this.exp.wsrv_request_size();
    const reqP = this.malloc(RS);
    const buf = new Uint8Array(RS); buf.set(reqBytes.subarray(0, RS));
    this.putBytes(reqP, buf);
    let varP = 0;
    if (varBytes && varBytes.length) { varP = this.malloc(varBytes.length); this.putBytes(varP, varBytes); }
    const repP = this.malloc(this.exp.wsrv_reply_size());
    const status = this.exp.wsrv_call(reqCode, reqP, varP, repP) >>> 0;
    const repSize = this.exp.wsrv_reply_size();
    const reply = this.bytes(repP, repSize);
    const dp = this.exp.wsrv_reply_data_ptr(), dn = this.exp.wsrv_reply_data_size();
    const replyVar = dn ? this.bytes(dp, dn) : new Uint8Array(0);
    return { status, reply, replyVar };
  }
}

// ---- libc 墊片（hello 路徑）----
function LIBC(w) {
  const L = {};
  L.malloc = (n) => w.malloc(n);
  L.free = (p) => { if (p) w.blocks.delete(p); };   // 不回收（見 README）
  L.realloc = (p, n) => {
    const q = w.malloc(n);
    if (p) { const old = w.blocks.get(p) || 0; w.u8().copyWithin(q, p, p + Math.min(old, n)); }
    return q;
  };
  L.strlen = (p) => { const u = w.u8(); let e = p; while (u[e]) e++; return e - p; };
  L.strcmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.strncmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; } return 0; };
  L.strcasecmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { let x = u[a + i], y = u[b + i]; x = (x >= 65 && x <= 90) ? x + 32 : x; y = (y >= 65 && y <= 90) ? y + 32 : y; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.memcmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) { if (u[a + i] !== u[b + i]) return u[a + i] - u[b + i]; } return 0; };
  L.strcpy = (d, s) => { const u = w.u8(); let i = 0; for (;; i++) { u[d + i] = u[s + i]; if (!u[s + i]) break; } return d; };
  L.strcat = (d, s) => { const u = w.u8(); const e = d + L.strlen(d); L.strcpy(e, s); return d; };
  L.strdup = (s) => { const n = L.strlen(s); const q = w.malloc(n + 1); w.u8().copyWithin(q, s, s + n + 1); return q; };
  L.strrchr = (s, c) => { const u = w.u8(); let r = 0; for (let p = s; ; p++) { if (u[p] === (c & 255)) r = p; if (!u[p]) break; } return r; };
  L.tolower = (c) => (c >= 65 && c <= 90) ? c + 32 : c;
  L.getpid = () => 1000;   // 宿主固定的行程號（server 只用於日誌與 unix_pid 比對）
  L.getuid = () => 1000;   // 宿主固定的使用者號（server 用於 token 的預設擁有者）
  L.__errno_location = () => w.errnoPtr;
  const setErr = (e) => w.wr32(w.errnoPtr, e);

  // 檔案（宿主真實 fd）
  // Unix 路徑對映：以 '/' 起頭者落在宿主暫存目錄下（HOST_ROOT），不以宿主路徑直接開啟（見 PLAN §17）
  const HOST_ROOT = process.env.WSRV_ROOT || os.tmpdir();
  L.open64 = (pathP, flags, mode) => {
    let p = w.cstr(pathP);
    if (p.startsWith('/')) p = path.join(HOST_ROOT, p.slice(1));
    const acc = flags & 3;
    let f;
    const creat = (flags & O.CREAT) !== 0, trunc = (flags & O.TRUNC) !== 0, app = (flags & O.APPEND) !== 0, excl = (flags & O.EXCL) !== 0;
    try {
      if (excl && creat && fs.existsSync(p)) { setErr(EEXIST); return -1; }
      if (acc === 0) f = fs.openSync(p, 'r');
      else if (creat || trunc) f = fs.openSync(p, app ? 'a' : (trunc ? 'w' : (fs.existsSync(p) ? 'r+' : 'w')));
      else f = fs.openSync(p, acc === 2 ? 'r+' : 'r+');
    } catch (e) {
      setErr(e.code === 'ENOENT' ? ENOENT : (e.code === 'EACCES' || e.code === 'EPERM' ? EACCES : EINVAL));
      return -1;
    }
    w.fdOwn.add(f);
    return f;
  };
  // realpath：規範化路徑（不存在的檔案僅要求其父目錄存在，與 create 的情況一致）；失敗回 0 並設 ENOENT
  L.realpath = (pathP, resP) => {
    const p = w.cstr(pathP);
    const host = p.startsWith('/') ? path.join(HOST_ROOT, p.slice(1)) : p;
    let ok = fs.existsSync(host) || fs.existsSync(path.dirname(host));
    if (!ok) { setErr(ENOENT); return 0; }
    const out = p.startsWith('/') ? path.posix.normalize(p) : p;
    let dst = resP;
    if (!dst) dst = w.malloc(out.length + 1);
    const b = Buffer.from(out + '\0', 'latin1');
    w.putBytes(dst, b);
    return dst;
  };
  // ftruncate64：覆寫建立時截斷（宿主 fd 實際截斷；捕捉 fd 無內容可截，回 0）
  L.ftruncate64 = (fd, len) => {
    if (w.capture.has(fd)) return 0;
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    try { fs.ftruncateSync(fd, Number(BigInt.asIntN(64, BigInt(len)))); } catch (e) { setErr(EINVAL); return -1; }
    return 0;
  };
  L.close = (fd) => {
    if (w.capture.has(fd)) { w.capture.delete(fd); return 0; }
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    try { fs.closeSync(fd); } catch (e) { setErr(EBADF); return -1; }
    w.fdOwn.delete(fd);
    return 0;
  };
  L.write = (fd, bufP, n) => {
    const data = w.bytes(bufP, n);
    if (w.capture.has(fd)) { w.capture.get(fd).push(...data); return n; }
    if (fd === 1 || fd === 2) { w.stderr.push(Buffer.from(data).toString('latin1')); return n; }
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    return fs.writeSync(fd, data);
  };
  L.writev = (fd, iovP, cnt) => {
    let total = 0;
    for (let i = 0; i < cnt; i++) {
      const base = w.rd32(iovP + 8 * i), len = w.rd32(iovP + 8 * i + 4);
      total += L.write(fd, base, len);
    }
    return total;
  };
  L.read = (fd, bufP, n) => {
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    const tmp = Buffer.alloc(n);
    const got = fs.readSync(fd, tmp, 0, n, null);
    w.putBytes(bufP, tmp.subarray(0, got));
    return got;
  };
  L.pread64 = (fd, bufP, n, off) => {
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    const tmp = Buffer.alloc(n);
    const got = fs.readSync(fd, tmp, 0, n, Number(BigInt.asIntN(64, off)));
    w.putBytes(bufP, tmp.subarray(0, got));
    return got;
  };
  L.pwrite64 = (fd, bufP, n, off) => {
    if (!w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    return fs.writeSync(fd, w.bytes(bufP, n), 0, n, Number(BigInt.asIntN(64, off)));
  };
  // struct stat64 的 wasm32 佈局（由 OFFS=1 量測，見 PLAN §17）：大小 112；
  // st_dev@0 st_ino@8 st_mode@16 st_nlink@20 st_uid@24 st_gid@28 st_rdev@32 st_size@40 st_blksize@48 st_blocks@56
  // st_atim@64 st_mtim@80 st_ctim@96（各為 __timespec64：秒 8 位元組、奈秒 4 位元組、其後 4 位元組填充）
  const fillStat = (st, bufP) => {
    const dv = w.dv();
    w.u8().fill(0, bufP, bufP + 112);
    dv.setBigUint64(bufP + 0, BigInt(st.dev || 0), true);
    dv.setBigUint64(bufP + 8, BigInt(st.ino || 0), true);
    dv.setUint32(bufP + 16, st.mode >>> 0, true);
    dv.setUint32(bufP + 20, st.nlink >>> 0, true);
    dv.setUint32(bufP + 24, st.uid >>> 0, true);
    dv.setUint32(bufP + 28, st.gid >>> 0, true);
    dv.setBigUint64(bufP + 32, BigInt(st.rdev || 0), true);
    dv.setBigUint64(bufP + 40, BigInt(st.size), true);
    dv.setUint32(bufP + 48, 4096, true);
    dv.setBigUint64(bufP + 56, BigInt(Math.ceil(st.size / 512)), true);
    for (const [o, ms] of [[64, st.atimeMs], [80, st.mtimeMs], [96, st.ctimeMs]]) {
      const sec = Math.floor(ms / 1000);
      dv.setBigInt64(bufP + o, BigInt(sec), true);
      dv.setUint32(bufP + o + 8, Math.round((ms - sec * 1000) * 1e6) >>> 0, true);
    }
    return 0;
  };
  L.__fstat64_time64 = (fd, bufP) => {
    try { return fillStat(fs.fstatSync(fd), bufP); } catch (e) { setErr(EBADF); return -1; }
  };
  L.__stat64_time64 = (pathP, bufP) => {
    try { return fillStat(fs.statSync(w.cstr(pathP)), bufP); } catch (e) { setErr(ENOENT); return -1; }
  };
  L.__lstat64_time64 = L.__stat64_time64;

  // 訊號：wineserver 在 hello 路徑只做遮罩設定，宿主沒有非同步訊號；回 0（見 PLAN §16.4）
  L.sigemptyset = (p) => { w.u8().fill(0, p, p + 8); return 0; };
  L.sigaddset = () => 0;
  L.sigprocmask = () => 0;
  L.__clock_gettime64 = (clk, tsP) => {
    const ns = process.hrtime.bigint();
    w.dv().setBigInt64(tsP, ns / 1000000000n, true);
    w.dv().setBigInt64(tsP + 8, ns % 1000000000n, true);
    return 0;
  };
  // fcntl（變長參數，time64 版名稱）：F_GETFD=1 F_SETFD=2 F_GETFL=3 F_SETFL=4；捕捉 fd 與宿主 fd 皆視為成功
  const fcntl = (fd, cmd, arg) => {
    if (!w.capture.has(fd) && !w.fdOwn.has(fd)) { setErr(EBADF); return -1; }
    if (cmd === 3) return 2;   // O_RDWR（與 Wine 建立的匿名 fd 一致）
    return 0;
  };
  L.__fcntl_time64 = fcntl;
  L.fcntl = fcntl;
  L.__fcntl64 = fcntl;
  // sendmsg：伺服端把 fd 交給 client 的唯一途徑（request.c send_client_fd，SCM_RIGHTS）。
  // 宿主不走 socket：從 msghdr 讀出 cmsg 中的 fd 與 iov 中的 handle，記入 w.delivered（物件交接）。
  // wasm32 佈局：msghdr { name@0 namelen@4 iov@8 iovlen@12 control@16 controllen@20 flags@24 }；
  // cmsghdr { len@0 level@4 type@8 data@12 }；iovec { base@0 len@4 }。
  L.sendmsg = (fd, msgP, flags) => {
    if (!w.capture.has(fd)) { setErr(EBADF); return -1; }
    const iov = w.rd32(msgP + 8), iovlen = w.rd32(msgP + 12);
    const ctl = w.rd32(msgP + 16), ctlLen = w.rd32(msgP + 20);
    if (!iovlen || !ctlLen) { setErr(EINVAL); return -1; }
    const cmLen = w.rd32(ctl), level = w.rd32(ctl + 4), type = w.rd32(ctl + 8);
    if (level !== 1 || type !== 1) { setErr(EINVAL); return -1; }   // SOL_SOCKET／SCM_RIGHTS
    const passFd = w.rd32(ctl + 12);
    const handle = w.rd32(w.rd32(iov));
    const len = w.rd32(iov + 4);
    w.delivered.push({ handle, fd: passFd, len, cmLen });
    return len;
  };
  L.__sendmsg64 = L.sendmsg;   // 實際匯入名（_FILE_OFFSET_BITS=64 的別名）
  // 處理器數：宿主報告 1 個 CPU（與單執行緒宿主一致；Wine 只用於決定預設執行緒數）
  L.sched_getaffinity = (pid, size, maskP) => { w.u8().fill(0, maskP, maskP + size); w.u8()[maskP] = 1; return 0; };
  L.sysconf = () => 1;
  L.get_nprocs = () => 1;
  // epoll：引導時 fd 層會建立 epoll 並登記 fd；本批不跑伺服端的請求迴圈，所以 epoll_wait 不回報事件（見 PLAN §17）
  L.epoll_create = () => w.newCapture();
  L.epoll_ctl = (epfd, op, fd) => { if (!w.capture.has(epfd)) { setErr(EBADF); return -1; } return 0; };
  L.epoll_wait = () => 0;
  L.fprintf = undefined;   // 具名存根（變長參數，見 PLAN）
  return L;
}

module.exports = { Wsrv, WASM };

if (require.main === module) {
  (async () => {
    const w = await new Wsrv().load();
    console.log('loaded', WASM, 'request size', w.exp.wsrv_request_size(), 'reply size', w.exp.wsrv_reply_size());
    console.log('boot', w.boot());
  })().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}
