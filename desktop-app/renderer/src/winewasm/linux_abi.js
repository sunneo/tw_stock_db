// Linux ABI 層：靜態 ELF32 載入器＋ int 0x80 系統呼叫（Linux i386 慣例）。
// 核心（x86_subset.js／x86_jit.js）不知道作業系統；這裡只透過 onInt 掛鉤接上來。
//
// 支援範圍（照實寫）：
//   ELF：ELFCLASS32、小端、EM_386(3)、ET_EXEC(2)、只看 PT_LOAD（類型 1）段；動態連結、TLS、重定位一律不支援。
//   系統呼叫（int 0x80，eax＝號碼，ebx／ecx／edx／esi／edi／ebp 為參數，結果放 eax，失敗回負的 errno）：
//     行程： 1 exit、252 exit_group（結束時把未關閉的可寫檔案交給 fs.write）、20 getpid（固定 4242）
//     stdio：3 read（fd 0＝stdin；檔案）、4 write（fd 1、2＝sink；檔案）
//     檔案： 5 open、295 openat（dirfd 只接受 AT_FDCWD 或絕對路徑）、6 close、19 lseek、
//            106 stat、108 fstat（舊的 struct stat）、195 stat64、197 fstat64、183 getcwd
//     記憶體：45 brk、90 mmap（舊式，參數在記憶體結構裡）、192 mmap2、91 munmap（只接受匿名、固定區段）
//     時間： 78 gettimeofday、265 clock_gettime、162 nanosleep（只記錄，不真的睡；虛擬時鐘會前進）
//     其他： 122 uname（固定值）、54 ioctl（fd 0／1／2 回 -ENOTTY，其他 -EBADF）
//   其他號碼回 -ENOSYS。
//
// 檔案系統：runElf(bytes, { fs, cwd }) 注入介面，和終端機的 llFs 同形：
//   fs.read(path) → Uint8Array|null、fs.write(path, Uint8Array)、fs.exists(path) → boolean。
//   path 一律是解析過的絕對路徑（相對路徑已用 cwd 接上、消去 . 與 ..）。沒有注入 fs 時，讀不到任何檔案，寫入回 -EROFS。
//   寫入的檔案在 close 或 exit 時一次交給 fs.write（整個內容，不是逐次）。
//
// 記憶體配置（runElf 新介面，預設 8 MiB 客體記憶體）：
//   [0x10000, brk 上限)  ELF 與 brk 堆積區（brk 上限 = MMAP_BASE − 4 KiB）
//   [MMAP_BASE, MMAP_BASE + MMAP_CAP) = [4 MiB, 6 MiB)  mmap 區段（頁為單位、固定 2 MiB，匿名、零填）
//   [6 MiB, 快取區)  堆疊（向下長，底線 stackFloor）
// 舊的 runElfCpu 路徑（linux_abi_test 用）維持原來的 1 MiB 配置。
//
// 兩個入口：
//   runElf(bytes, opts)        → {exitCode, error, stdout, stderr, log, stats}（給終端機接線用，與頁面無關）
//   runElf(cpuOpts, bytes)     → 舊的介面（linux_abi_test 使用）：回傳 {exitCode, stdout, cpu, log}
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./x86_subset.js'));
  } else {
    root.WineLinuxAbi = factory(root.WineX86Subset);
  }
}(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  const SYS = {
    exit: 1, read: 3, write: 4, open: 5, close: 6, lseek: 19, getpid: 20, ioctl: 54, brk: 45,
    stat: 106, fstat: 108, uname: 122, gettimeofday: 78, mmap: 90, munmap: 91, nanosleep: 162,
    getcwd: 183, mmap2: 192, stat64: 195, fstat64: 197, clock_gettime: 265, exit_group: 252, openat: 295,
    // 第二批（glibc 靜態啟動與 stdio 用到的）：
    time: 13, access: 33, readlink: 85, getrlimit: 76, mprotect: 125, writev: 146, rt_sigaction: 174, rt_sigprocmask: 175,
    sigaltstack: 186, madvise: 219, getdents64: 220, gettid: 224, getuid32: 199, getgid32: 200, geteuid32: 201, getegid32: 202,
    set_thread_area: 243, set_tid_address: 258, prlimit64: 340, set_robust_list: 311, fstatat64: 300, clock_gettime64: 403, clone: 120, futex: 240, tkill: 238, tgkill: 270,
  };
  const E = { PERM: 1, NOENT: 2, BADF: 9, NOMEM: 12, FAULT: 14, EXIST: 17, NOTDIR: 20, INVAL: 22, MFILE: 24, NOTTY: 25, SPIPE: 29, ROFS: 30, FBIG: 27, RANGE: 34, NOSYS: 38, AGAIN: 11, SRCH: 3, TIMEDOUT: 110 };
  const PAGE = 0x1000;
  const STACK_TOP_GAP = 0x100;     // 初始字串的最高位址與快取區的距離
  const STACK_RESERVE = 0x20000;   // 舊路徑的 brk 上限與堆疊之間保留的空間
  const MEM_DEFAULT = 8 << 20;     // runElf 新介面的客體記憶體
  const MMAP_BASE = 4 << 20, MMAP_CAP = 2 << 20;   // mmap 固定區段（靜態程式）
  // 動態連結（G2）：ld.so＋libc.so 要更大的 mmap 區段與客體記憶體（見 runProgram）
  const DYN_MEM = 32 << 20, DYN_MMAP_CAP = 16 << 20;
  const MAX_FILE = 64 << 20;       // 單一檔案的上限（超過回 -EFBIG）
  const DEFAULT_CHUNK = 200000;    // 每個切片的燃料（超過就回來檢查停止與次數上限）
  const DEFAULT_MAX_INSTR = 2000000000;
  const NO_FS = { read: () => null, write: null, exists: () => false };

  function hex(n) { return '0x' + (n >>> 0).toString(16); }

  // 把 ELF32 映像載進 cpu 的客體記憶體，回傳 {entry, brkStart}（brkStart＝所有 PT_LOAD 之後、頁對齊的位址）。格式不合就丟錯。
  // 解析 ELF 表頭（只接受 ELF32、小端、EM_386；ET_EXEC 或 ET_DYN）。回傳 {type, entry, phoff, phentsize, phnum}。
  function parseElfHeader(u8) {
    if (u8.length < 52) throw new Error('ELF: file too small');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint32(0, false) !== 0x7f454c46) throw new Error('ELF: bad magic');
    if (u8[4] !== 1) throw new Error('ELF: not ELFCLASS32');
    if (u8[5] !== 1) throw new Error('ELF: not little-endian');
    const type = dv.getUint16(16, true), machine = dv.getUint16(18, true);
    if (type !== 2 && type !== 3) throw new Error('ELF: only ET_EXEC or ET_DYN is supported, got type ' + type);
    if (machine !== 3) throw new Error('ELF: machine is not EM_386, got ' + machine);
    return { type, entry: dv.getUint32(24, true), phoff: dv.getUint32(28, true), phentsize: dv.getUint16(42, true), phnum: dv.getUint16(44, true) };
  }
  // 程式表頭的讀取（越界就丟錯）。
  function phdrsOf(u8, h) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [];
    for (let i = 0; i < h.phnum; i++) {
      const p = h.phoff + i * h.phentsize;
      if (p + 32 > u8.length) throw new Error('ELF: program header out of range');
      out.push({ type: dv.getUint32(p, true), off: dv.getUint32(p + 4, true), vaddr: dv.getUint32(p + 8, true),
        filesz: dv.getUint32(p + 16, true), memsz: dv.getUint32(p + 20, true), pOff: p });
    }
    return out;
  }
  // PT_INTERP 的路徑（沒有就回 null）。
  function elfInterp(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const h = parseElfHeader(u8);
    const ph = phdrsOf(u8, h).find((p) => p.type === 3);
    if (!ph) return null;
    return new TextDecoder().decode(u8.subarray(ph.off, ph.off + ph.filesz)).replace(/\0+$/, '');
  }
  // ET_DYN 要放多大：PT_LOAD 的範圍（頁對齊）。回傳 {minV, bytes}。
  function dynSpan(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const h = parseElfHeader(u8);
    let lo = Infinity, hi = 0;
    for (const p of phdrsOf(u8, h)) {
      if (p.type !== 1) continue;
      lo = Math.min(lo, Math.floor(p.vaddr / PAGE) * PAGE);
      hi = Math.max(hi, Math.ceil((p.vaddr + p.memsz) / PAGE) * PAGE);
    }
    if (lo === Infinity) throw new Error('ELF: no PT_LOAD');
    return { minV: lo, bytes: hi - lo };
  }
  // 把 PT_LOAD 段載進客體記憶體：位址 = base + vaddr（ET_EXEC 的 base 必須是 0）。
  function loadElf(cpu, bytes, base) {
    const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const h = parseElfHeader(u8);
    base = (base || 0) >>> 0;
    if (h.type === 2 && base !== 0) throw new Error('ELF: ET_EXEC must be loaded at its own addresses');
    const limit = cpu.cacheBase;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let maxEnd = 0, phAddr = 0, interp = null;
    for (const p of phdrsOf(u8, h)) {
      if (p.type === 3) { interp = new TextDecoder().decode(u8.subarray(p.off, p.off + p.filesz)).replace(/\0+$/, ''); continue; }
      if (p.type !== 1) continue;   // 只載 PT_LOAD
      const a = (base + p.vaddr) >>> 0;
      if (p.off + p.filesz > u8.length) throw new Error('ELF: segment data out of range');
      if (a + p.memsz > limit) throw new Error('ELF: segment at ' + X.hex(a) + ' does not fit guest RAM');
      if (p.filesz > p.memsz) throw new Error('ELF: filesz larger than memsz');
      new Uint8Array(cpu.buf, a, p.memsz).fill(0);
      new Uint8Array(cpu.buf, a, p.filesz).set(u8.subarray(p.off, p.off + p.filesz));
      maxEnd = Math.max(maxEnd, a + p.memsz);
      if (h.phoff >= p.off && h.phoff < p.off + p.filesz) phAddr = a + (h.phoff - p.off);   // 程式表頭在記憶體中的位址（AT_PHDR）
    }
    const brkStart = Math.ceil(maxEnd / PAGE) * PAGE;
    return { entry: (base + h.entry) >>> 0, brkStart, phdr: phAddr >>> 0, phnum: h.phnum, phent: h.phentsize, interp };
  }

  // 客體記憶體的範圍檢查（上限是快取區，不是狀態區：快取區不能被客體寫）。回傳 Uint8Array 視窗或 null。
  function guestView(cpu, addr, len) {
    addr = addr >>> 0;
    if (len < 0 || addr + len > cpu.cacheBase) return null;
    return new Uint8Array(cpu.buf, addr, len);
  }

  // 讀客體的 NUL 結尾字串（上限 4096）。失敗回 null。
  function readCStr(cpu, addr) {
    const out = [];
    for (let i = 0; i < 4096; i++) {
      const a = (addr + i) >>> 0;
      if (a >= cpu.cacheBase) return null;
      const c = cpu.dv.getUint8(a);
      if (c === 0) return new TextDecoder().decode(Uint8Array.from(out));
      out.push(c);
    }
    return null;
  }

  // 解析路徑：相對路徑接上 cwd，消去 . 與 ..，回傳絕對路徑。
  function resolvePath(cwd, p) {
    const full = p.startsWith('/') ? p : (cwd.replace(/\/+$/, '') + '/' + p);
    const parts = [];
    for (const seg of full.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return '/' + parts.join('/');
  }

  // 建一個 Linux int 0x80 掛鉤。
  //   opts.sink(fd, Uint8Array)：write 到 fd 1、2 的內容。
  //   opts.stdin：Uint8Array（read(0) 從這裡讀，讀完回 0）。
  //   opts.brkStart／brkMax：brk 的範圍。
  //   opts.fs、opts.cwd：檔案系統（見檔頭）。opts.clock()：毫秒（預設 Date.now）。
  // 回傳 { onInt, state }：state.exitCode 在 exit 後有值；state.log 記錄每次系統呼叫（號碼、回傳值）。
  function createInt80(opts) {
    opts = opts || {};
    const sink = opts.sink || (() => {});
    const stdin = opts.stdin || new Uint8Array(0);
    const fs = opts.fs || NO_FS;
    const cwd = opts.cwd || '/';
    const clock = opts.clock || (() => Date.now());
    const mmapCap = opts.mmapCap || MMAP_CAP;
    const state = {
      exitCode: null, log: [], stdinPos: 0,
      brk: opts.brkStart || 0, brkMin: opts.brkStart || 0, brkMax: opts.brkMax || 0,
      fds: new Map(), inos: new Map(), mmapCap, mmapUsed: new Uint8Array(mmapCap / PAGE), sleptMs: 0, sleeps: [],
    };
    const now = () => clock() + state.sleptMs;

    // ---- 檔案 ----
    // 開啟的檔案：{ path, data（可長大的 Uint8Array）, len, pos, readable, writable, append, dirty }
    const flushFile = (f) => {
      if (f.writable && f.dirty) { fs.write(f.path, f.data.slice(0, f.len)); f.dirty = false; }
    };
    const flushAll = () => { for (const f of state.fds.values()) flushFile(f); };
    const ensure = (f, n) => {
      if (n > MAX_FILE) return false;
      if (n > f.data.length) {
        const grown = new Uint8Array(Math.max(n, f.data.length * 2, 4096));
        grown.set(f.data.subarray(0, f.len));
        f.data = grown;
      }
      return true;
    };
    const allocFd = () => { let fd = 3; while (state.fds.has(fd)) fd++; return fd; };
    const sysOpen = (cpu, path, flags) => {
      const p = resolvePath(cwd, path);
      const acc = flags & 3;
      const readable = acc !== 1, writable = acc !== 0;
      if (writable && !fs.write) return -E.ROFS;
      if (state.fds.size >= 256) return -E.MFILE;
      const existing = fs.read(p);
      const f = { path: p, data: new Uint8Array(0), len: 0, pos: 0, readable, writable, append: !!(flags & 0x400), dirty: false };
      if (existing === null || existing === undefined) {
        if (!(flags & 0x40)) return -E.NOENT;   // O_CREAT
        if (writable) f.dirty = true;           // 建立空檔：關閉時寫出
      } else {
        if ((flags & 0x40) && (flags & 0x80)) return -E.EXIST;   // O_CREAT|O_EXCL
        if (existing.length > MAX_FILE) return -E.FBIG;
        f.data = Uint8Array.from(existing); f.len = existing.length;
        if ((flags & 0x200) && writable) { f.len = 0; f.dirty = true; }   // O_TRUNC
      }
      if (!f.readable && !f.writable) return -E.INVAL;
      const fd = allocFd();
      state.fds.set(fd, f);
      return fd;
    };
    const sysRead = (cpu, fd, buf, len) => {
      if (fd === 0) {
        if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
        const n = Math.min(len, stdin.length - state.stdinPos);
        if (n > 0) guestView(cpu, buf, n).set(stdin.subarray(state.stdinPos, state.stdinPos + n));
        state.stdinPos += Math.max(n, 0);
        return Math.max(n, 0);
      }
      const f = state.fds.get(fd);
      if (!f || !f.readable) return -E.BADF;
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      const n = Math.max(0, Math.min(len, f.len - f.pos));
      if (n > 0) guestView(cpu, buf, n).set(f.data.subarray(f.pos, f.pos + n));
      f.pos += n;
      return n;
    };
    const sysWrite = (cpu, fd, buf, len) => {
      if (fd === 1 || fd === 2) {
        if (!guestView(cpu, buf, len)) return -E.FAULT;
        sink(fd, guestView(cpu, buf, len).slice());
        return len;
      }
      const f = state.fds.get(fd);
      if (!f || !f.writable) return -E.BADF;
      if (!guestView(cpu, buf, len)) return -E.FAULT;
      if (f.append) f.pos = f.len;
      if (!ensure(f, f.pos + len)) return -E.FBIG;
      f.data.set(guestView(cpu, buf, len), f.pos);
      f.pos += len;
      if (f.pos > f.len) f.len = f.pos;
      f.dirty = true;
      return len;
    };
    const sysLseek = (fd, off, whence) => {
      if (fd >= 0 && fd <= 2) return -E.SPIPE;
      const f = state.fds.get(fd);
      if (!f) return -E.BADF;
      const base = whence === 0 ? 0 : whence === 1 ? f.pos : whence === 2 ? f.len : -1;
      if (base < 0) return -E.INVAL;
      const np = base + off;
      if (np < 0 || np > MAX_FILE) return -E.INVAL;
      f.pos = np;
      return np;
    };
    // pread：從 off 讀，不動 f.pos。
    const sysPread = (cpu, fd, buf, len, off) => {
      if (fd >= 0 && fd <= 2) return -E.SPIPE;
      const f = state.fds.get(fd);
      if (!f || !f.readable) return -E.BADF;
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      if (off < 0) return -E.INVAL;
      const n = Math.max(0, Math.min(len, f.len - off));
      if (n > 0) guestView(cpu, buf, n).set(f.data.subarray(off, off + n));
      return n;
    };
    // 檔案狀態：fd 0..2 是字元裝置；檔案是一般檔（沒有目錄）。
    // 每個路徑一個固定的 inode（ld.so 用 st_dev／st_ino 判斷「這個 .so 是否已經載入」，不能撞號）。
    const inodeOf = (p) => {
      if (!state.inos.has(p)) state.inos.set(p, 1000 + state.inos.size);
      return state.inos.get(p);
    };
    const fileStat = (fd, path) => {
      if (fd !== undefined) {
        if (fd >= 0 && fd <= 2) return { mode: 0o20620, size: 0, ino: 1 + fd };
        const f = state.fds.get(fd);
        if (!f) return -E.BADF;
        return { mode: 0o100644, size: f.len, ino: inodeOf(f.path) };
      }
      const p = resolvePath(cwd, path);
      const data = fs.read(p);
      if (data === null || data === undefined) return -E.NOENT;
      return { mode: 0o100644, size: data.length, ino: inodeOf(p) };
    };
    const writeStatOld = (cpu, addr, st) => {   // i386 的 struct stat（64 位元組）
      const v = guestView(cpu, addr, 64);
      if (!v) return -E.FAULT;
      const dv = new DataView(v.buffer, v.byteOffset, 64);
      dv.setUint16(0, 1, true); dv.setUint32(4, st.ino >>> 0, true);
      dv.setUint16(8, st.mode, true); dv.setUint16(10, 1, true);
      dv.setUint32(20, st.size >>> 0, true); dv.setUint32(24, 4096, true); dv.setUint32(28, Math.ceil(st.size / 512), true);
      return 0;
    };
    const writeStat64 = (cpu, addr, st) => {   // i386 的 struct stat64（96 位元組）
      const v = guestView(cpu, addr, 96);
      if (!v) return -E.FAULT;
      v.fill(0);
      const dv = new DataView(v.buffer, v.byteOffset, 96);
      dv.setUint32(12, st.ino >>> 0, true);          // __st_ino
      dv.setUint32(16, st.mode, true); dv.setUint32(20, 1, true);
      dv.setUint32(44, st.size >>> 0, true); dv.setUint32(48, Math.floor(st.size / 4294967296), true);   // st_size（i64）
      dv.setUint32(52, 4096, true);
      dv.setUint32(56, Math.ceil(st.size / 512), true);   // st_blocks（u64）
      dv.setUint32(88, st.ino >>> 0, true);          // st_ino（u64）
      return 0;
    };
    const sysGetcwd = (cpu, buf, size) => {
      const bytes = new TextEncoder().encode(cwd);
      if (size < bytes.length + 1) return -E.RANGE;
      const v = guestView(cpu, buf, bytes.length + 1);
      if (!v) return -E.FAULT;
      v.set(bytes); v[bytes.length] = 0;
      return bytes.length + 1;
    };

    // ---- 記憶體（mmap 區段、brk）----
    // 在 mmap 區段找 n 個連續空頁；找不到回 -1。
    const findFree = (n) => {
      const used = state.mmapUsed, total = used.length;
      for (let i = 0; i + n <= total; i++) {
        let j = 0;
        while (j < n && !used[i + j]) j++;
        if (j === n) return i;
        i += j;
      }
      return -1;
    };
    // 匿名或檔案對應（MAP_PRIVATE 語意：檔案內容複製進來；MAP_SHARED 的寫入不會回寫檔案）。
    // addr：MAP_FIXED 時必須是頁對齊、位於區段內；否則 addr 只是提示，忽略。off：檔案位移（位元組）。
    const mmapAlloc = (cpu, len, flags, fd, addr, off) => {
      if (len <= 0) return -E.INVAL;
      const n = Math.ceil(len / PAGE);
      const isAnon = (flags & 0x20) !== 0;
      let f = null;
      if (!isAnon) {
        f = state.fds.get(fd);
        if (!f || !f.readable) return -E.BADF;
        if (off % PAGE !== 0) return -E.INVAL;
      }
      let start;
      if (flags & 0x10) {                                // MAP_FIXED
        if (addr % PAGE !== 0 || addr < MMAP_BASE || addr + n * PAGE > MMAP_BASE + state.mmapCap) return -E.NOMEM;
        start = (addr - MMAP_BASE) / PAGE;
      } else {
        start = findFree(n);
        if (start < 0) return -E.NOMEM;
      }
      state.mmapUsed.fill(1, start, start + n);
      const a = MMAP_BASE + start * PAGE;
      const view = guestView(cpu, a, n * PAGE);
      view.fill(0);
      if (f) {
        const avail = Math.max(0, Math.min(n * PAGE, f.len - off));
        if (avail > 0) view.set(f.data.subarray(off, off + avail));
      }
      return a;
    };
    const mmapFree = (addr, len) => {
      if (addr % PAGE !== 0 || addr < MMAP_BASE || addr + len > MMAP_BASE + state.mmapCap || len <= 0) return -E.INVAL;
      const i = (addr - MMAP_BASE) / PAGE, n = Math.ceil(len / PAGE);
      state.mmapUsed.fill(0, i, i + n);
      return 0;
    };

    // ---- 執行緒（G3-1）：單一 Worker 內的協作式排程 ----
    // 每個執行緒的上下文：暫存器 0..7、旗標 8..11、GS 基底／選擇子、DF、PF（CTX_SLOTS），加上 eip。
    // 切換只在「阻塞的系統呼叫」「執行緒結束」與「時間片結束（preempt）」發生；狀態全在 cpu.S 裡，所以切換安全。
    const CTX_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16, 17, 18, 19];
    const MAIN_TID = 4242;
    state.threads = [{ tid: MAIN_TID, status: 'run', ctx: null, clearTid: 0, waitAddr: 0, timed: false }];
    state.cur = 0;
    state.nextTid = MAIN_TID + 1;
    const curThread = () => state.threads[state.cur];
    const captureCtx = (cpu, eip) => {
      const v = new Int32Array(CTX_SLOTS.length);
      for (let i = 0; i < CTX_SLOTS.length; i++) v[i] = cpu.S[CTX_SLOTS[i]];
      return { v, eip: eip >>> 0 };
    };
    const restoreCtx = (cpu, c) => {
      for (let i = 0; i < CTX_SLOTS.length; i++) cpu.S[CTX_SLOTS[i]] = c.v[i];
    };
    const saveCur = (cpu, eip) => { curThread().ctx = captureCtx(cpu, eip); };
    const liveCount = () => state.threads.filter((t) => t.status !== 'dead').length;
    // 從目前執行緒往後（環狀、確定性）找下一個可執行的；找不到回 -1
    const pickNext = () => {
      const n = state.threads.length;
      for (let k = 1; k <= n; k++) {
        const i = (state.cur + k) % n;
        if (state.threads[i].status === 'run') return i;
      }
      return -1;
    };
    // 切到第 idx 個執行緒（呼叫前，目前執行緒的上下文必須已存好）；回傳它的 eip
    const switchTo = (cpu, idx) => {
      const t = state.threads[idx];
      restoreCtx(cpu, t.ctx);
      state.cur = idx;
      return t.ctx.eip;
    };
    // 目前執行緒阻塞或結束後，切到下一個可執行的；沒有就展開最早的定時等待（虛擬時間）；都沒有就是死結
    const blockSwitch = (cpu) => {
      let i = pickNext();
      if (i < 0) {
        const j = state.threads.findIndex((t) => t.status === 'futex' && t.timed);
        if (j >= 0) {
          const t = state.threads[j];
          t.status = 'run'; t.timed = false; t.ctx.v[0] = -E.TIMEDOUT;
          i = j;
        }
      }
      if (i < 0) {
        const waiting = state.threads.filter((t) => t.status === 'futex').map((t) => t.tid);
        throw new Error('deadlock: no runnable thread (futex waiters ' + waiting.join(',') + ')');
      }
      return switchTo(cpu, i);
    };
    // 叫醒等在 addr 上的執行緒（最多 n 個，依執行緒表順序）；回傳叫醒的數目
    const wakeN = (addr, n) => {
      let k = 0;
      for (const t of state.threads) {
        if (k >= n) break;
        if (t.status === 'futex' && t.waitAddr === addr) { t.status = 'run'; t.timed = false; t.ctx.v[0] = 0; k++; }
      }
      return k;
    };
    const readU32 = (cpu, addr) => {
      const v = guestView(cpu, addr, 4);
      return v ? new DataView(v.buffer, v.byteOffset, 4).getUint32(0, true) : null;
    };
    const writeU32 = (cpu, addr, val) => {
      const v = guestView(cpu, addr, 4);
      if (!v) return false;
      new DataView(v.buffer, v.byteOffset, 4).setUint32(0, val >>> 0, true);
      return true;
    };
    // 執行緒結束：清 CLONE_CHILD_CLEARTID 指定的位址並叫醒等它的人（glibc 的 pthread_join 靠這個）
    const threadExit = (cpu) => {
      const t = curThread();
      t.status = 'dead';
      if (t.clearTid) { writeU32(cpu, t.clearTid, 0); wakeN(t.clearTid, 1); }
    };
    // clone：只支援執行緒（CLONE_VM＋CLONE_THREAD）；行程（fork）在 G3-4
    const CLONE_VM = 0x100, CLONE_THREAD = 0x10000, CLONE_SETTLS = 0x80000;
    const CLONE_PARENT_SETTID = 0x100000, CLONE_CHILD_SETTID = 0x1000000, CLONE_CHILD_CLEARTID = 0x200000;
    const doClone = (cpu, flags, stack, ptid, tls, ctid) => {
      if ((flags & CLONE_VM) === 0 || (flags & CLONE_THREAD) === 0) return -E.NOSYS;
      if (stack === 0) return -E.INVAL;
      const tid = state.nextTid++;
      const c = captureCtx(cpu, cpu.trapEip);
      c.v[0] = 0;                 // 子執行緒從 clone 返回：eax＝0
      c.v[4] = stack | 0;         // 子執行緒的 esp＝子堆疊
      c.v[CTX_SLOTS.indexOf(19)] = MMAP_BASE;   // 子堆疊在 mmap 區段裡：下限只到 mmap 區段底（沒有每執行緒的保護頁）
      if (flags & CLONE_SETTLS) {  // tls：struct user_desc（與 set_thread_area 相同的格式）
        const v = guestView(cpu, tls >>> 0, 16);
        if (!v) return -E.FAULT;
        const d = new DataView(v.buffer, v.byteOffset, 16);
        let entry = d.getInt32(0, true);
        if (entry === -1) { entry = 6; d.setInt32(0, entry, true); }
        if (entry < 6 || entry > 8) return -E.INVAL;
        c.v[CTX_SLOTS.indexOf(15)] = d.getInt32(4, true);
        c.v[CTX_SLOTS.indexOf(16)] = (entry << 3) | 3;
      }
      if ((flags & CLONE_PARENT_SETTID) && !writeU32(cpu, ptid >>> 0, tid)) return -E.FAULT;
      if ((flags & CLONE_CHILD_SETTID) && !writeU32(cpu, ctid >>> 0, tid)) return -E.FAULT;
      const th = { tid, status: 'run', ctx: c, clearTid: (flags & CLONE_CHILD_CLEARTID) ? ctid >>> 0 : 0, waitAddr: 0, timed: false };
      state.threads.push(th);
      return tid;
    };
    // 時間片結束（runProgram 呼叫）：有其他可執行的執行緒就輪轉；否則繼續同一個
    const preempt = (cpu, eip) => {
      if (state.threads.length < 2) return eip;
      const i = pickNext();
      if (i < 0 || i === state.cur) return eip;
      saveCur(cpu, eip);
      return switchTo(cpu, i);
    };

    // ---- 系統呼叫 ----
    const onInt = (vec, cpu) => {
      if (vec !== 0x80) throw new Error('linux: unsupported interrupt ' + X.hex(vec));
      const S = cpu.S;
      const nr = S[0];
      const a1 = S[3], a2 = S[1], a3 = S[2];   // ebx ecx edx
      let ret;
      switch (nr) {
        case SYS.exit:
        case SYS.exit_group:
          if (nr === SYS.exit && liveCount() > 1) { threadExit(cpu); state.log.push({ nr, ret: 0 }); return blockSwitch(cpu); }
          flushAll();
          state.exitCode = S[3] & 0xff;
          state.log.push({ nr, ret: 0 });
          return X.HALT;
        case SYS.getpid: ret = 4242; break;
        case SYS.read: ret = sysRead(cpu, a1, a2 >>> 0, a3 >>> 0); break;
        case SYS.write: ret = sysWrite(cpu, a1, a2 >>> 0, a3 >>> 0); break;
        case SYS.open: {
          const path = readCStr(cpu, a1 >>> 0);
          ret = path === null ? -E.FAULT : sysOpen(cpu, path, a2);
          break;
        }
        case SYS.openat: {
          const path = readCStr(cpu, a2 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          if (a1 !== -100 && !path.startsWith('/')) { ret = -E.NOSYS; break; }   // dirfd 只支援 AT_FDCWD
          ret = sysOpen(cpu, path, a3);
          break;
        }
        case SYS.close: {
          const f = state.fds.get(a1);
          if (a1 >= 0 && a1 <= 2) ret = 0;
          else if (!f) ret = -E.BADF;
          else { flushFile(f); state.fds.delete(a1); ret = 0; }
          break;
        }
        case SYS.lseek: ret = sysLseek(a1, a2, a3); break;
        case 140: {   // _llseek(fd, off_hi=ecx, off_lo=edx, result*=esi, whence=edi)：glibc i386 的 64 位元 lseek
          const off = (S[1] | 0) * 4294967296 + (S[2] >>> 0);
          const pos = sysLseek(a1, off, S[7]);
          if (pos < 0) { ret = pos; break; }
          const v = guestView(cpu, S[6] >>> 0, 8);
          if (!v) { ret = -E.FAULT; break; }
          const dv = new DataView(v.buffer, v.byteOffset, 8);
          dv.setUint32(0, pos >>> 0, true); dv.setUint32(4, Math.floor(pos / 4294967296), true);
          ret = 0;
          break;
        }
        case SYS.stat: case SYS.stat64: {
          const path = readCStr(cpu, a1 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          const st = fileStat(undefined, path);
          ret = typeof st === 'number' ? st : (nr === SYS.stat ? writeStatOld(cpu, a2 >>> 0, st) : writeStat64(cpu, a2 >>> 0, st));
          break;
        }
        case SYS.fstat: case SYS.fstat64: {
          const st = fileStat(a1, undefined);
          ret = typeof st === 'number' ? st : (nr === SYS.fstat ? writeStatOld(cpu, a2 >>> 0, st) : writeStat64(cpu, a2 >>> 0, st));
          break;
        }
        case SYS.getcwd: ret = sysGetcwd(cpu, a1 >>> 0, a2 >>> 0); break;
        case SYS.brk: {
          const addr = a1 >>> 0;
          if (addr >= state.brkMin && addr <= state.brkMax) state.brk = addr;
          ret = state.brk;
          break;
        }
        case SYS.mmap2:   // ebx=addr ecx=len esi=flags edi=fd ebp=pgoff（頁為單位）
          ret = mmapAlloc(cpu, a2 >>> 0, S[6], S[7], a1 >>> 0, (S[5] >>> 0) * PAGE);
          break;
        case SYS.mmap: {   // 舊式：ebx 指向 6 個 u32：addr, len, prot, flags, fd, offset（位元組）
          const v = guestView(cpu, a1 >>> 0, 24);
          if (!v) { ret = -E.FAULT; break; }
          const d = new DataView(v.buffer, v.byteOffset, 24);
          ret = mmapAlloc(cpu, d.getUint32(4, true), d.getUint32(12, true), d.getInt32(16, true), d.getUint32(0, true), d.getUint32(20, true));
          break;
        }
        case 180: {   // pread64(fd, buf, count, offset_lo=esi, offset_hi=edi)：不動檔案位置
          const off = (S[6] >>> 0) + (S[7] >>> 0) * 4294967296;
          ret = sysPread(cpu, a1, a2 >>> 0, a3 >>> 0, off);
          break;
        }
        case SYS.munmap: ret = mmapFree(a1 >>> 0, a2 >>> 0); break;
        case SYS.gettimeofday: {
          const v = guestView(cpu, a1 >>> 0, 8);
          if (!v) { ret = -E.FAULT; break; }
          const ms = now();
          const d = new DataView(v.buffer, v.byteOffset, 8);
          d.setUint32(0, Math.floor(ms / 1000) >>> 0, true);
          d.setUint32(4, Math.floor((ms % 1000) * 1000) >>> 0, true);
          ret = 0;
          break;
        }
        case SYS.clock_gettime: {
          const v = guestView(cpu, a2 >>> 0, 8);
          if (!v) { ret = -E.FAULT; break; }
          const ms = now();
          const d = new DataView(v.buffer, v.byteOffset, 8);
          d.setUint32(0, Math.floor(ms / 1000) >>> 0, true);
          d.setUint32(4, Math.floor((ms % 1000) * 1e6) >>> 0, true);
          ret = 0;
          break;
        }
        case SYS.nanosleep: {   // 不真的睡：記錄時間，虛擬時鐘前進
          const v = guestView(cpu, a1 >>> 0, 8);
          if (!v) { ret = -E.FAULT; break; }
          const d = new DataView(v.buffer, v.byteOffset, 8);
          const ms = d.getUint32(0, true) * 1000 + d.getUint32(4, true) / 1e6;
          state.sleeps.push(ms);
          state.sleptMs += ms;
          ret = 0;
          break;
        }
        case SYS.uname: {
          const v = guestView(cpu, a1 >>> 0, 390);
          if (!v) { ret = -E.FAULT; break; }
          v.fill(0);
          const fields = ['Linux', 'wasm-wine', '6.1.0', '#1', 'i686', '(none)'];
          fields.forEach((s, i) => { const b = new TextEncoder().encode(s); v.set(b.subarray(0, 64), i * 65); });
          ret = 0;
          break;
        }
        case SYS.ioctl: ret = (a1 >= 0 && a1 <= 2) ? -E.NOTTY : -E.BADF; break;
        case SYS.set_thread_area: {   // struct user_desc：entry_number、base_addr、limit、flags（16 位元組）
          const v = guestView(cpu, a1 >>> 0, 16);
          if (!v) { ret = -E.FAULT; break; }
          const d = new DataView(v.buffer, v.byteOffset, 16);
          let entry = d.getInt32(0, true);
          if (entry === -1) { entry = 6; d.setInt32(0, entry, true); }   // 由核心挑選：GDT 的 TLS 項目是 6..8
          if (entry < 6 || entry > 8) { ret = -E.INVAL; break; }
          S[15] = d.getInt32(4, true);          // GS 段基底（狀態區 slot 15）
          S[16] = (entry << 3) | 3;             // GS 選擇子（狀態區 slot 16）
          ret = 0;
          break;
        }
        case SYS.set_tid_address: curThread().clearTid = a1 >>> 0; ret = curThread().tid; break;
        case SYS.gettid: ret = curThread().tid; break;
        case SYS.clone: ret = doClone(cpu, a1 >>> 0, a2 >>> 0, a3 >>> 0, S[6] >>> 0, S[7] >>> 0); break;
        case SYS.futex: {   // futex(uaddr=ebx, op=ecx, val=edx, timeout|val2=esi, uaddr2=edi, val3=ebp)；私有旗標（128）忽略
          const cmd = a2 & 0x7f, uaddr = a1 >>> 0;
          if (cmd === 0 || cmd === 9) {   // FUTEX_WAIT／WAIT_BITSET（位元遮罩視為全 1）
            const now0 = readU32(cpu, uaddr);
            if (now0 === null) { ret = -E.FAULT; break; }
            if (now0 !== (a3 >>> 0)) { ret = -E.AGAIN; break; }
            const t = curThread();
            t.status = 'futex'; t.waitAddr = uaddr; t.timed = (S[6] >>> 0) !== 0;
            saveCur(cpu, cpu.trapEip);
            curThread().ctx.v[0] = 0;
            state.log.push({ nr, ret: 0 });
            return blockSwitch(cpu);
          }
          if (cmd === 1 || cmd === 10) { ret = wakeN(uaddr, a3 | 0); break; }   // FUTEX_WAKE(_BITSET)
          if (cmd === 3 || cmd === 4) {   // FUTEX_REQUEUE／CMP_REQUEUE：叫醒 val 個，其餘最多 esi 個移到 edi
            if (cmd === 4) {
              const cv = readU32(cpu, uaddr);
              if (cv === null) { ret = -E.FAULT; break; }
              if (cv !== (S[5] >>> 0)) { ret = -E.AGAIN; break; }
            }
            const woke = wakeN(uaddr, a3 | 0);
            const to = S[7] >>> 0, maxMove = S[6] | 0;
            let moved = 0;
            for (const t of state.threads) {
              if (moved >= maxMove) break;
              if (t.status === 'futex' && t.waitAddr === uaddr) { t.waitAddr = to; moved++; }
            }
            ret = woke; break;
          }
          ret = -E.NOSYS; break;
        }
        case SYS.tkill: case SYS.tgkill: {   // tkill(tid, sig)／tgkill(tgid, tid, sig)：信號投遞在 G3-2；這裡只檢查目標與 sig 0
          const tid = nr === SYS.tgkill ? a2 : a1, sig = nr === SYS.tgkill ? a3 : a2;
          if (!state.threads.some((t) => t.tid === tid && t.status !== 'dead')) { ret = -E.SRCH; break; }
          ret = sig === 0 ? 0 : -E.NOSYS; break;
        }
        case SYS.set_robust_list: case SYS.rt_sigaction: case SYS.rt_sigprocmask: case SYS.mprotect:
        case SYS.madvise: case SYS.sigaltstack: ret = 0; break;   // 沒有信號與記憶體保護：接受並忽略
        case SYS.getuid32: case SYS.geteuid32: case SYS.getgid32: case SYS.getegid32: ret = 0; break;
        case SYS.getrlimit: {   // 所有資源都是「無限制」（0xffffffff）
          const v = guestView(cpu, a2 >>> 0, 8);
          if (!v) { ret = -E.FAULT; break; }
          new DataView(v.buffer, v.byteOffset, 8).setUint32(0, 0xffffffff, true);
          new DataView(v.buffer, v.byteOffset, 8).setUint32(4, 0xffffffff, true);
          ret = 0;
          break;
        }
        case SYS.prlimit64: {   // old_limit＝esi：16 位元組，cur 與 max 都是無限制
          if (S[6] !== 0) {
            const v = guestView(cpu, S[6] >>> 0, 16);
            if (!v) { ret = -E.FAULT; break; }
            v.fill(0xff);
          }
          ret = 0;
          break;
        }
        case SYS.readlink: {
          const path = readCStr(cpu, a1 >>> 0);
          ret = path === null ? -E.FAULT : -E.NOENT;   // 沒有 /proc：找不到
          break;
        }
        case SYS.access: {
          const path = readCStr(cpu, a1 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          const p = resolvePath(cwd, path);
          ret = (fs.exists && fs.exists(p)) ? 0 : -E.NOENT;
          break;
        }
        case SYS.time: {
          const sec = Math.floor(now() / 1000);
          if (a1 !== 0) {
            const v = guestView(cpu, a1 >>> 0, 4);
            if (!v) { ret = -E.FAULT; break; }
            new DataView(v.buffer, v.byteOffset, 4).setUint32(0, sec >>> 0, true);
          }
          ret = sec;
          break;
        }
        case SYS.writev: {   // writev(fd, iov, iovcnt)：iovec＝{base, len}（各 4 位元組）
          const cnt = a3 | 0;
          const iov = a2 >>> 0;
          if (cnt < 0 || !guestView(cpu, iov, cnt * 8)) { ret = -E.FAULT; break; }
          let total = 0, err = null;
          for (let i = 0; i < cnt; i++) {
            const base = cpu.dv.getUint32(iov + i * 8, true), len = cpu.dv.getUint32(iov + i * 8 + 4, true);
            const r = sysWrite(cpu, a1, base, len);
            if (r < 0) { err = r; break; }
            total += r;
          }
          ret = err !== null ? err : total;
          break;
        }
        case SYS.getdents64: ret = -E.NOTDIR; break;   // 沒有目錄
        case SYS.fstatat64: {   // fstatat64(dirfd, path, buf, flags)：只支援 AT_FDCWD 與絕對路徑；AT_EMPTY_PATH 才用 dirfd
          const path = readCStr(cpu, a2 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          let st;
          if (path === '' && (a1 >>> 0) !== 0 && (S[6] & 0x1000)) st = fileStat(a1, undefined);
          else if (a1 !== -100 && !path.startsWith('/')) { ret = -E.NOSYS; break; }
          else st = fileStat(undefined, path);
          ret = typeof st === 'number' ? st : writeStat64(cpu, a3 >>> 0, st);
          break;
        }
        case SYS.clock_gettime64: {   // struct timespec64：sec（i64）、nsec（i64）
          const v = guestView(cpu, a2 >>> 0, 16);
          if (!v) { ret = -E.FAULT; break; }
          const ms = now();
          const d = new DataView(v.buffer, v.byteOffset, 16);
          d.setUint32(0, Math.floor(ms / 1000) >>> 0, true); d.setUint32(4, 0, true);
          d.setUint32(8, Math.floor((ms % 1000) * 1e6) >>> 0, true); d.setUint32(12, 0, true);
          ret = 0;
          break;
        }
        default: ret = -E.NOSYS;
      }
      S[0] = ret;
      state.log.push({ nr, ret });
      return undefined;
    };
    // 載入器用：在 mmap 區段配 len 位元組的匿名零填記憶體，回傳位址（失敗回負的 errno）。
    const mapAnon = (cpu, len) => mmapAlloc(cpu, len, 0x22, -1, 0, 0);
    return { onInt, state, flushAll, mapAnon, preempt };
  }

  // 初始堆疊：字串放在上方，指標區在下方。回傳 esp（指向 argc）。
  // aux：[[type, value], …] 的輔助向量（AT_PHDR 等）。AT_RANDOM 由這裡補上（16 位元組，固定內容）。
  function buildInitialStack(cpu, argv, envp, aux) {
    const enc = new TextEncoder();
    let p = (cpu.cacheBase - STACK_TOP_GAP) >>> 0;   // 字串與堆疊都在快取區之下（客體位址不得進入 [cacheBase, memBytes)）
    const putStr = (s) => {
      const b = enc.encode(s);
      p -= b.length + 1;
      const dst = new Uint8Array(cpu.buf, p, b.length + 1);
      dst.set(b);
      dst[b.length] = 0;   // NUL 結尾
      return p;
    };
    p -= 16;
    const randomAddr = p;
    for (let i = 0; i < 16; i++) cpu.dv.setUint8(randomAddr + i, (i * 73 + 41) & 0xff);   // AT_RANDOM：glibc 用來設定堆疊保護（非真亂數）
    const argAddrs = argv.map(putStr);
    const envAddrs = envp.map(putStr);
    const auxFlat = [].concat(...(aux || []).map((pr) => [pr[0], pr[1]]), [25, randomAddr]);   // AT_RANDOM＝25
    const words = [argv.length].concat(argAddrs, [0], envAddrs, [0], auxFlat, [0, 0]);   // argc, argv…, NULL, envp…, NULL, aux…, AT_NULL(0,0)
    p = (p - words.length * 4) & ~15;
    if (p < cpu.stackFloor + 0x1000) throw new Error('initial stack does not fit in guest RAM');
    for (let i = 0; i < words.length; i++) cpu.dv.setUint32(p + i * 4, words[i] >>> 0, true);
    return p;
  }

  // 舊的介面：建 CPU（或用給的）、載 ELF、設堆疊、執行到 exit。回傳 {exitCode, stdout(Uint8Array 串接), cpu, log}。
  function runElfCpu(cpuOpts, elfBytes) {
    const X86 = X.X86Cpu;
    const out = [];
    const abi = createInt80({ sink: (fd, b) => { if (fd === 1) out.push(b); } });
    const cpu = new X86(Object.assign({}, cpuOpts, { onInt: abi.onInt }));
    const { entry } = loadElf(cpu, elfBytes);
    cpu.S.fill(0);
    cpu.S[19] = cpu.stackFloor;
    cpu.S[4] = (cpu.cacheBase - STACK_TOP_GAP) | 0;
    cpu.dv.setUint32(cpu.S[4] >>> 0, X.HALT, true);
    cpu.run(entry);
    return { exitCode: abi.state.exitCode, stdout: concat(out), cpu, log: abi.state.log };
  }

  // 新的入口（與頁面無關）。
  //   opts.args：argv[1..] 的字串陣列；argv[0] 是 opts.argv0（預設 'prog'）。
  //   opts.stdin：Uint8Array 或字串（read(0) 的內容）。
  //   opts.onStdout(Uint8Array)、opts.onStderr(Uint8Array)：每次 write 的內容（同時也收進回傳值）。
  //   opts.fs：{ read(path), write(path, bytes), exists(path) }；opts.cwd：目前目錄（預設 '/'）。
  //   opts.shouldStop()：回傳 true 就停（每個切片檢查一次）。
  //   opts.maxInstructions：燃料的總上限（近似指令數，預設 2e9）；超過就以錯誤結束，不會卡死。
  //   opts.jit（預設 true）、opts.threshold（熱區塊門檻，預設 50）、opts.memBytes（預設 8 MiB，最小 8 MiB：mmap 區段要放得下）。
  //   opts.clock()：毫秒（預設 Date.now）。
  // 回傳 {exitCode（正常結束才有值）, error（字串；null 表示正常）, stdout, stderr, log, stats}。
  function runElf(a, b) {
    if (a instanceof Uint8Array || Array.isArray(a)) return runProgram(a, b || {});
    return runElfCpu(a, b);
  }

  function jitModule() {
    if (typeof module === 'object' && module.exports) return require('./x86_jit.js');
    return (typeof self !== 'undefined' ? self : globalThis).WineX86Jit;
  }

  function runProgram(bytes, opts) {
    const outs = [], errs = [];
    const toBytes = (s) => (typeof s === 'string' ? new TextEncoder().encode(s) : (s || new Uint8Array(0)));
    const sink = (fd, bs) => {
      if (fd === 1) { outs.push(bs); if (opts.onStdout) opts.onStdout(bs); }
      else { errs.push(bs); if (opts.onStderr) opts.onStderr(bs); }
    };
    const useJit = opts.jit !== false;
    const X86 = X.X86Cpu;
    // 有 PT_INTERP 的程式是動態連結：要更大的客體記憶體與 mmap 區段（放 ld.so＋libc.so）。
    let dynamic = false;
    try { dynamic = elfInterp(bytes) !== null; } catch (e) { dynamic = false; }   // 錯誤的表頭由下面的 loadElf 報告
    const memBytes = opts.memBytes || (dynamic ? DYN_MEM : MEM_DEFAULT);
    const mmapCap = opts.mmapCap || (dynamic ? DYN_MMAP_CAP : MMAP_CAP);
    // 堆疊不得長進 mmap 區段：堆疊底線設在 mmap 區段之上。
    const cpuOpts = {
      memBytes, jit: useJit, threshold: opts.threshold || 50, stackFloor: MMAP_BASE + mmapCap,
      jitFactory: useJit ? jitModule().makeFactory() : null,
    };
    let cpu = null, abi = null, entry = 0;
    let exitCode = null, error = null;
    try {
      if (memBytes < MMAP_BASE + mmapCap + 0x20000) throw new Error('memBytes ' + memBytes + ' is too small for the mmap layout (need at least ' + (MMAP_BASE + mmapCap + 0x20000) + ')');
      abi = createInt80({ sink, stdin: toBytes(opts.stdin), fs: opts.fs, cwd: opts.cwd, clock: opts.clock, mmapCap });
      cpu = new X86(Object.assign(cpuOpts, { onInt: abi.onInt }));
      const loaded = loadElf(cpu, bytes, 0);
      entry = loaded.entry;
      if (loaded.brkStart >= MMAP_BASE - PAGE) throw new Error('program image is too large (overlaps the mmap region)');
      // 動態連結：把直譯器（PT_INTERP，例如 /lib/ld-linux.so.2）放進 mmap 區段，執行從它的入口開始（AT_BASE＝它的位址）。
      let interpBase = 0;
      if (loaded.interp) {
        const ib = opts.fs && typeof opts.fs.read === 'function' ? opts.fs.read(loaded.interp) : null;
        if (!ib) throw new Error('interpreter not found: ' + loaded.interp);
        const span = dynSpan(ib);
        const a = abi.mapAnon(cpu, span.bytes);
        if (a < 0) throw new Error('no room in the mmap region for the interpreter (errno ' + (-a) + ')');
        interpBase = (a - span.minV) >>> 0;
        entry = loadElf(cpu, ib, interpBase).entry;
      }
      const argv = [opts.argv0 || 'prog'].concat((opts.args || []).map(String));
      cpu.S.fill(0);
      cpu.S[19] = cpu.stackFloor;
      // 輔助向量（glibc 要讀）：程式表頭位址與格式、頁面大小、直譯器基底（AT_BASE）、程式入口、時脈、安全模式（否）、uid／gid 等。
      const aux = [[3, loaded.phdr], [4, loaded.phent], [5, loaded.phnum], [6, PAGE], [7, interpBase], [9, loaded.entry], [8, 0],
        [11, 0], [12, 0], [13, 0], [14, 0], [16, 0], [17, 100], [23, 0]];
      const esp = buildInitialStack(cpu, argv, (opts.env || []).map(String), aux);
      if (esp < MMAP_BASE + mmapCap) throw new Error('initial stack overlaps the mmap region');
      cpu.S[4] = esp | 0;
      abi.state.brk = loaded.brkStart;
      abi.state.brkMin = loaded.brkStart;
      abi.state.brkMax = MMAP_BASE - PAGE;
    } catch (e) {
      return { exitCode: null, error: 'load: ' + (e && e.message || e), stdout: concat(outs), stderr: concat(errs), log: [], stats: null };
    }
    const chunk = opts.chunk || DEFAULT_CHUNK;
    const maxSlices = Math.ceil((opts.maxInstructions || DEFAULT_MAX_INSTR) / chunk);
    let eip = entry, slices = 0;
    try {
      for (;;) {
        if (opts.shouldStop && opts.shouldStop()) { error = 'stopped by request at eip ' + hex(cpu.lastEip); break; }
        if (++slices > maxSlices) { error = 'instruction limit reached (' + (maxSlices * chunk) + ' units) near eip ' + hex(cpu.lastEip); break; }
        const r = cpu.runSlice(eip, chunk);
        if (r.reason === 'halt') break;
        if (r.reason === 'stopped') { error = 'stopped at eip ' + hex(r.eip); break; }
        eip = r.reason === 'budget' ? abi.preempt(cpu, r.eip) : r.eip;
      }
    } catch (e) {
      error = String(e && e.message || e);
      if (!/eip/.test(error)) error += ' (near eip ' + hex(cpu.lastEip) + ')';
    }
    if (error === null) {
      exitCode = abi.state.exitCode;
      if (exitCode === null) error = 'program stopped without calling exit';
    }
    return { exitCode: error === null ? exitCode : null, error, stdout: concat(outs), stderr: concat(errs), log: abi.state.log, stats: cpu.stats };
  }

  function concat(list) {
    let total = 0; for (const b of list) total += b.length;
    const out = new Uint8Array(total); let p = 0;
    for (const b of list) { out.set(b, p); p += b.length; }
    return out;
  }

  return {
    loadElf, createInt80, runElf, buildInitialStack, resolvePath,
    SYS, E, MEM_DEFAULT, MMAP_BASE, MMAP_CAP,
    ENOSYS: E.NOSYS, EBADF: E.BADF,
  };
}));
