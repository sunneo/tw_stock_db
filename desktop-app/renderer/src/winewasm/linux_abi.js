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
    module.exports = factory(require('./x86_subset.js'), require('./vma.js').VmaTable);
  } else {
    root.WineLinuxAbi = factory(root.WineX86Subset, root.VmaTable);
  }
}(typeof self !== 'undefined' ? self : this, function (X, VmaTable) {
  'use strict';

  const SYS = {
    exit: 1, read: 3, write: 4, open: 5, close: 6, lseek: 19, getpid: 20, ioctl: 54, brk: 45,
    stat: 106, fstat: 108, uname: 122, gettimeofday: 78, mmap: 90, munmap: 91, nanosleep: 162,
    getcwd: 183, mmap2: 192, stat64: 195, fstat64: 197, clock_gettime: 265, exit_group: 252, openat: 295,
    // 第二批（glibc 靜態啟動與 stdio 用到的）：
    time: 13, access: 33, readlink: 85, getrlimit: 76, mprotect: 125, writev: 146, rt_sigaction: 174, rt_sigprocmask: 175,
    sigaltstack: 186, madvise: 219, getdents64: 220, gettid: 224, getuid32: 199, getgid32: 200, geteuid32: 201, getegid32: 202,
    set_thread_area: 243, set_tid_address: 258, prlimit64: 340, set_robust_list: 311, fstatat64: 300, clock_gettime64: 403, clone: 120, futex: 240, tkill: 238, tgkill: 270,
    // 信號（G3-2）：
    kill: 37, alarm: 27, pause: 29, setitimer: 104, getitimer: 105, sigreturn: 119, rt_sigreturn: 173, rt_sigpending: 176, rt_sigsuspend: 179,
    // I/O（G3-3）：
    rt_sigtimedwait: 177, select: 142, pselect6: 308, eventfd2: 328, epoll_create1: 329, epoll_ctl: 255, epoll_wait: 256, epoll_pwait: 319,
    pipe: 42, pipe2: 331, dup: 41, dup2: 63, dup3: 330, fcntl: 55, fcntl64: 221, poll: 168, ppoll: 309,     socketcall: 102, sched_yield: 158,
    // 行程（G3-4）：
    fork: 2, vfork: 190, wait4: 114, getppid: 64, execve: 11,
    // 檔案系統與目錄（wineserver 里程碑 3）：
    chdir: 12, fchdir: 133, mkdir: 39, mkdirat: 296, rmdir: 40, unlink: 10, unlinkat: 301, rename: 38, renameat: 302,
    chmod: 15, fchmod: 94, fchmodat: 306, umask: 60, ftruncate: 93, ftruncate64: 194, pwrite64: 181,
    statfs: 99, fstatfs: 100, statfs64: 268, fstatfs64: 269, statx: 383, faccessat: 307, faccessat2: 439,
    flock: 143, fsync: 118, fdatasync: 148,
    // 雜項（wineserver 里程碑 3）：
    getrandom: 355, ugetrlimit: 191, sched_getaffinity: 242, sched_setaffinity: 241, setsid: 66, epoll_create: 254, getrusage: 77,
  };
  const E = { ISDIR: 21, NOTEMPTY: 39, CHILD: 10, NOEXEC: 8, PERM: 1, NOENT: 2, BADF: 9, NOMEM: 12, FAULT: 14, EXIST: 17, NOTDIR: 20, INVAL: 22, MFILE: 24, NOTTY: 25, SPIPE: 29, ROFS: 30, FBIG: 27, RANGE: 34, NOSYS: 38, AGAIN: 11, SRCH: 3, INTR: 4, TIMEDOUT: 110, PIPE: 32, SOCKTNOSUPPORT: 94, AFNOSUPPORT: 97, PROTOTYPE: 91, MSGSIZE: 90, ADDRINUSE: 98, ISCONN: 106, NOTCONN: 107, CONNREFUSED: 111, OPNOTSUPP: 95 };
  const PAGE = 0x1000;
  const STACK_TOP_GAP = 0x100;     // 初始字串的最高位址與快取區的距離
  const STACK_RLIMIT = 8 << 20;     // 主堆疊的 RLIMIT_STACK（Linux 預設 8 MiB）
  const STACK_RESERVE = 0x20000;   // 舊路徑的 brk 上限與堆疊之間保留的空間
  const MEM_DEFAULT = 8 << 20;     // runElf 新介面的客體記憶體
  const MMAP_BASE = 4 << 20, MMAP_CAP = 2 << 20;   // mmap 固定區段（靜態程式）
  const MMAP_MIN_ADDR = 0x10000;   // Linux 預設 mmap_min_addr（64 KiB）：提示／NOREPLACE 可落在這之上的任何空閒位址
  // 動態連結（G2）：ld.so＋libc.so 要更大的 mmap 區段與客體記憶體（見 runProgram）
  const DYN_MEM = 32 << 20, DYN_MMAP_CAP = 16 << 20;
  // 4 GiB 位址空間（步驟 A）：客體線性記憶體即位址空間；mmap 區段到 TASK_SIZE（3 GiB，同 Linux i386）為止。
  // memBytes（或預設 8 MiB／32 MiB）改為「提交上限」：可寫入的匿名映射總量超過它就 ENOMEM（PROT_NONE 保留不計）。
  // 使用者位址上限與原生（64 位元核心上的 32 位元行程）相同：0xFFFFE000。原生的保留可以結束在 0xC0F00000 以上（已由 strace 證實）。
  // mmap 視窗的上限 MMAP_TOP 低於堆疊：堆疊位於快取區之下（cacheBase − 堆疊 rlimit），mmap 由 MMAP_TOP 往下配置，不與堆疊重疊。
  const ADDR_SPACE = 4 * 1024 * 1024 * 1024, TASK_SIZE = 0xffffe000, MMAP_TOP = 0xff000000;   // 注意：4 << 30 在 JS 會溢位成 0
  // ET_DYN（PIE）主程式的載入基底：和 ET_EXEC 同一段 [0x10000, …)，不放在 NULL 頁。
  // 基底 0 時 AT_PHDR＝0x34、主程式映像在 0 起，ld.so 的 dynamic 段掃描會崩潰（G4 里程碑 4 的現象）。
  const ET_DYN_BASE = 0x10000;
  const MAX_FILE = 64 << 20;       // 單一檔案的上限（超過回 -EFBIG）
  const DEFAULT_CHUNK = 200000;    // 每個切片的燃料（超過就回來檢查停止與次數上限）
  const UNIT_MS = 1e-6;            // 虛擬時鐘：一個指令單位＝1 奈秒（毫秒為單位）。wineserver 的 16 毫秒計時器因此約每 1600 萬單位才觸發一次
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
    let maxEnd = 0, minStart = 0xffffffff, phAddr = 0, interp = null;
    const segs = [];
    for (const p of phdrsOf(u8, h)) {
      if (p.type === 3) { interp = new TextDecoder().decode(u8.subarray(p.off, p.off + p.filesz)).replace(/\0+$/, ''); continue; }
      if (p.type !== 1) continue;   // 只載 PT_LOAD
      const a = (base + p.vaddr) >>> 0;
      if (p.off + p.filesz > u8.length) throw new Error('ELF: segment data out of range');
      if (a + p.memsz > limit) throw new Error('ELF: segment at ' + X.hex(a) + ' does not fit guest RAM');
      if (p.filesz > p.memsz) throw new Error('ELF: filesz larger than memsz');
      new Uint8Array(cpu.buf, a, p.memsz).fill(0);
      new Uint8Array(cpu.buf, a, p.filesz).set(u8.subarray(p.off, p.off + p.filesz));
      cpu.setProt(a, a + p.memsz, 7);   // 頁權限：段以 RWX 映射（未依 p_flags 細分，見 PLAN）
      maxEnd = Math.max(maxEnd, a + p.memsz);
      segs.push([Math.floor(a / PAGE) * PAGE, Math.ceil((a + p.memsz) / PAGE) * PAGE]);
      minStart = Math.min(minStart, a);
      if (h.phoff >= p.off && h.phoff < p.off + p.filesz) phAddr = a + (h.phoff - p.off);   // 程式表頭在記憶體中的位址（AT_PHDR）
    }
    const brkStart = Math.ceil(maxEnd / PAGE) * PAGE;
    return { entry: (base + h.entry) >>> 0, brkStart, segs, minStart: minStart >>> 0, phdr: phAddr >>> 0, phnum: h.phnum, phent: h.phentsize, interp };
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
  // 規範化路徑（去 "." 與 ".."）。
  function normSegs(full) {
    const parts = [];
    for (const seg of full.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return parts;
  }
  // 路徑解析：中間各段若是符號連結（fs.readlink 有回值），就照 Linux 展開（最多 40 次，與 ELOOP 的上限相同）。
  // 最後一段不展開（lstat／readlink 語意）。例：/home/user/wineprefix/dosdevices/c:/windows/x → …/drive_c/windows/x。
  function resolvePath(cwd, p, fsImpl) {
    let full = p.startsWith('/') ? p : (cwd.replace(/\/+$/, '') + '/' + p);
    for (let hop = 0; hop < 40; hop++) {
      const parts = normSegs(full);
      let next = null;
      if (fsImpl && typeof fsImpl.readlink === 'function') {
        for (let i = 1; i < parts.length; i++) {
          const pre = '/' + parts.slice(0, i).join('/');
          const t = fsImpl.readlink(pre);
          if (t != null) { next = (t.startsWith('/') ? t : parentOf(pre) + '/' + t) + '/' + parts.slice(i).join('/'); break; }
        }
      }
      if (next === null) return '/' + parts.join('/');
      full = next;
    }
    return '/' + normSegs(full).join('/');
  }
  // 絕對路徑的父目錄（'/a/b' → '/a'，'/a' → '/'）。
  function parentOf(p) {
    const i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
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
    const exe = opts.exe || null;   // /proc/self/exe 的映像路徑（客體路徑；沒有就是 null）
    let cwd = opts.cwd || '/';           // chdir／fchdir 會改它（每個行程各自一份）
    let umaskVal = 0o22;
    const clock = opts.clock || (() => Date.now());
    const mmapCap = opts.mmapCap || MMAP_CAP;
    const vt = opts.vt || { ms: 0, units: 0 };   // 虛擬時間：同一組行程共用（子行程看到的時鐘與父行程相同）。units：已執行的指令單位（見 UNIT_MS）
    const host = opts.host || null;    // 行程主機（runProgram）：fork、wait 需要行程表時才有；沒有＝單一行程（舊介面）
    const PID = opts.pid || 4242, PPID = opts.ppid || 1;
    // stdin 的讀取位置在同一組行程之間共用（與 Linux 相同：它們共用同一個開啟的描述）
    const sin = opts.stdinShared || { data: stdin, pos: 0 };
    const state = {
      exitCode: null, log: [], stdinPos: 0,
      brk: opts.brkStart || 0, brkMin: opts.brkStart || 0, brkMax: opts.brkMax || 0,
      fds: new Map(), inos: new Map(), mmapCap, commitLimit: opts.commitLimit || Infinity, vma: new VmaTable(MMAP_MIN_ADDR, MMAP_TOP), sleptMs: 0, sleeps: [],
      // 信號（G3-2）：處理器表（行程共用）、行程導向的待處理集合與其資訊、計時器（虛擬時間）、被信號結束的編號
      sigact: new Map(), pendingProc: 0n, infos: new Map(), alarm: null, killedBy: 0,
      cloexec: new Set(),   // 設了 FD_CLOEXEC 的 fd（每個 fd 各自一份，不是 desc 共用）
    };
    // 時鐘（毫秒）：預設為虛擬時鐘＝已執行的指令單位×UNIT_MS＋睡眠偏移，與真實時間無關（決定性、單調）；
    // 有 opts.clock（測試注入）時沿用注入的時鐘。clock_gettime 與 deadline 都用這個 now()。
    const now = () => (opts.clock ? clock() : vt.units * UNIT_MS) + state.sleptMs;
    // 虛擬時間的偏移量存在 vt（同一組行程共用）；idle：行程內所有執行緒都在等待（由主機排程）
    Object.defineProperty(state, 'sleptMs', { get: () => vt.ms, set: (v) => { vt.ms = v; }, enumerable: true, configurable: true });
    state.idle = false;

    // ---- 檔案 ----
    // 開啟的檔案：{ path, data（可長大的 Uint8Array）, len, pos, readable, writable, append, dirty }
    const flushFile = (f) => {
      if (f.writable && f.dirty) { if (!f.unlinked) fs.write(f.path, f.data.slice(0, f.len)); f.dirty = false; }   // 已 unlink 的檔案不再寫回（內容仍由仍開啟的描述物件保留）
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
      const p = resolvePath(cwd, path, fs);
      const acc = flags & 3;
      const readable = acc !== 1, writable = acc !== 0;
      if (writable && !fs.write) return -E.ROFS;
      if (state.fds.size >= 256) return -E.MFILE;
      if (fs.isDir && fs.isDir(p)) {   // 目錄：只能唯讀開啟（給 getdents、fchdir 用）
        if (writable) return -E.ISDIR;
        const fdd = allocFd();
        state.fds.set(fdd, { dir: true, path: p, data: new Uint8Array(0), len: 0, pos: 0, readable: true, writable: false, append: false, dirty: false, refs: 1, nonblock: false });
        return fdd;
      }
      if (fs.isDir && (flags & 0x40) && !fs.isDir(parentOf(p))) return -E.NOENT;   // 父目錄不存在
      const existing = fs.read(p);
      const f = { path: p, data: new Uint8Array(0), len: 0, pos: 0, readable, writable, append: !!(flags & 0x400), dirty: false, refs: 1, nonblock: false };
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
    const stdRead = (cpu, fd, buf, len) => {
      if (fd === 0) {
        if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
        const n = Math.min(len, sin.data.length - sin.pos);
        if (n > 0) guestView(cpu, buf, n).set(sin.data.subarray(sin.pos, sin.pos + n));
        sin.pos += Math.max(n, 0);
        return Math.max(n, 0);
      }
      return -E.BADF;
    };
    const sysRead = (cpu, fd, buf, len) => {
      const f = state.fds.get(fd);
      if (f && f.dir) return -E.ISDIR;
      if (f && f.kind === 'stdio') return stdRead(cpu, f.n, buf, len);
      if (f && f.kind) return kindRead(cpu, f, buf, len);
      if (!f && fd === 0) return stdRead(cpu, 0, buf, len);
      if (!f || !f.readable) return -E.BADF;
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      const n = Math.max(0, Math.min(len, f.len - f.pos));
      if (n > 0) guestView(cpu, buf, n).set(f.data.subarray(f.pos, f.pos + n));
      f.pos += n;
      return n;
    };
    const stdWrite = (cpu, fd, buf, len) => {
      if (fd === 1 || fd === 2) {
        if (!guestView(cpu, buf, len)) return -E.FAULT;
        sink(fd, guestView(cpu, buf, len).slice());
        return len;
      }
      return -E.BADF;
    };
    const sysWrite = (cpu, fd, buf, len) => {
      const f = state.fds.get(fd);
      if (f && f.kind === 'stdio') return stdWrite(cpu, f.n, buf, len);
      if (f && f.kind) return kindWrite(cpu, f, buf, len);
      if (!f && (fd === 1 || fd === 2)) return stdWrite(cpu, fd, buf, len);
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
    // fd 0..2 是否仍是「標準輸出入」：表裡沒有項目，或項目就是 stdio。dup 可能把 0..2 空出的號碼配給真檔案。
    const stdioFd = (fd) => { const d = state.fds.get(fd); return !d || d.kind === 'stdio'; };
    const sysLseek = (fd, off, whence) => {
      if (fd >= 0 && fd <= 2 && stdioFd(fd)) return -E.SPIPE;
      const f = state.fds.get(fd);
      if (!f) return -E.BADF;
      if (f.kind) return -E.SPIPE;
      const base = whence === 0 ? 0 : whence === 1 ? f.pos : whence === 2 ? f.len : -1;
      if (base < 0) return -E.INVAL;
      const np = base + off;
      if (np < 0 || np > MAX_FILE) return -E.INVAL;
      f.pos = np;
      return np;
    };
    // pread：從 off 讀，不動 f.pos。
    const sysPread = (cpu, fd, buf, len, off) => {
      if (fd >= 0 && fd <= 2 && stdioFd(fd)) return -E.SPIPE;
      const f = state.fds.get(fd);
      if (!f || !f.readable) return -E.BADF;
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      if (off < 0) return -E.INVAL;
      const n = Math.max(0, Math.min(len, f.len - off));
      if (n > 0) guestView(cpu, buf, n).set(f.data.subarray(off, off + n));
      return n;
    };
    // ---- 管道、socketpair、阻塞 I/O（G3-3）----
    // 管道是環狀緩衝區；readers／writers 是還開著的端點數。fd 指向「開啟的描述」（desc，refs 計數）：
    // 管道讀端 {rx}、寫端 {tx}；socketpair 端點 {rx, tx}（rx 讀 peer 寫的管道、tx 寫給 peer）。
    // dup 的 fd 共用同一個 desc，O_NONBLOCK 與檔案位置都在 desc 上（與 Linux 相同）。
    const PIPE_CAP = 65536;
    let anonSeq = 0;
    // fdq：SCM_RIGHTS 的 fd 批次（串流，依位元組順序交付）；msgs／dgram：資料報（每筆保留邊界）
    const newPipe = () => ({ buf: new Uint8Array(PIPE_CAP), head: 0, count: 0, readers: 1, writers: 1, fdq: [], msgs: [], dgram: false });
    const unixNames = opts.unixNames || new Map();   // AF_UNIX 位址名稱 → 綁定它的 socket desc
    const fileLocks = opts.fileLocks || new Map();   // 記錄鎖：路徑 → {type（0 讀、1 寫）, pid}（行程之間共用；整個檔案範圍）
    const pipeTake = (P, n) => {
      const k = Math.min(n, P.count);
      const out = new Uint8Array(k);
      for (let i = 0; i < k; i++) out[i] = P.buf[(P.head + i) % PIPE_CAP];
      P.head = (P.head + k) % PIPE_CAP; P.count -= k;
      return out;
    };
    const pipePut = (P, bytes) => {
      const k = Math.min(bytes.length, PIPE_CAP - P.count);
      for (let i = 0; i < k; i++) P.buf[(P.head + P.count + i) % PIPE_CAP] = bytes[i];
      P.count += k;
      return k;
    };
    // 阻塞：回傳這個物件，onInt 看到後讓執行緒等到 ready() 成立（或 deadline 到了）再重跑系統呼叫
    const blockFor = (ready, deadline = null) => ({ block: true, ready, deadline });
    const pipeRead = (cpu, d, buf, len) => {
      const P = d.rx;
      if (!P || !d.readable) return -E.BADF;
      if (len === 0) return 0;
      if (!guestView(cpu, buf, len)) return -E.FAULT;
      if (P.count === 0) {
        if (P.writers === 0) return 0;
        if (d.nonblock) return -E.AGAIN;
        return blockFor(() => P.count > 0 || P.writers === 0);
      }
      const out = pipeTake(P, len);
      guestView(cpu, buf, out.length).set(out);
      return out.length;
    };
    const pipeWrite = (cpu, d, buf, len) => {
      const P = d.tx;
      if (!P || !d.writable) return -E.BADF;
      if (len === 0) return 0;
      if (!guestView(cpu, buf, len)) return -E.FAULT;
      if (P.readers === 0) {   // 寫入已沒有讀者：先送 SIGPIPE（預設致命、忽略時只回 EPIPE）
        raiseThread(curThread(), SG.PIPE, { code: SI_USER, pid: PID });
        return -E.PIPE;
      }
      if (P.count >= PIPE_CAP) {
        if (d.nonblock) return -E.AGAIN;
        return blockFor(() => P.count < PIPE_CAP || P.readers === 0);
      }
      return pipePut(P, guestView(cpu, buf, len).slice(0, len));
    };
    // 關閉一個描述：釋放端點（讀端減 readers、寫端減 writers）；檔案在最後一個 fd 關閉時寫出
    const closeDesc = (d) => {
      if (d.kind === 'sock') {
        if (d.path && unixNames.get(d.path) === d) unixNames.delete(d.path);
        if (d.listening) for (const s of d.backlog) closeDesc(s);   // 還沒 accept 的連線一起關掉
        d.backlog = [];
      }
      if (d.kind) { if (d.rx && !d.shutR) d.rx.readers--; if (d.tx && !d.shutW) d.tx.writers--; }
      else flushFile(d);
    };
    const closeFd = (n) => {
      const d = state.fds.get(n);
      if (!d) return false;
      state.fds.delete(n); state.cloexec.delete(n);
      if (--d.refs === 0) closeDesc(d);
      return true;
    };
    const dupFrom = (fd, min, cloexec) => {
      const d = srcDesc(fd);
      if (!d) return -E.BADF;
      if (state.fds.size >= 256) return -E.MFILE;
      let n = Math.max(min, 0);
      while (state.fds.has(n)) n++;
      state.fds.set(n, d); d.refs++;
      if (cloexec) state.cloexec.add(n); else state.cloexec.delete(n);
      return n;
    };
    const dupTo = (fd, nfd, cloexec) => {
      const d = srcDesc(fd);
      if (!d) return -E.BADF;
      if (nfd < 0 || nfd >= 256) return -E.BADF;
      if (fd === nfd) return fd;
      closeFd(nfd);
      state.fds.set(nfd, d); d.refs++;
      if (cloexec) state.cloexec.add(nfd); else state.cloexec.delete(nfd);
      return nfd;
    };
    const sysPipe = (cpu, ptr, flags) => {
      if (!guestView(cpu, ptr, 8)) return -E.FAULT;
      if (state.fds.size > 254) return -E.MFILE;
      const P = newPipe(), nb = (flags & 0x800) !== 0;
      const fr = allocFd(); state.fds.set(fr, { kind: 'pipe', rx: P, tx: null, readable: true, writable: false, nonblock: nb, refs: 1 });
      const fw = allocFd(); state.fds.set(fw, { kind: 'pipe', rx: null, tx: P, readable: false, writable: true, nonblock: nb, refs: 1 });
      if (flags & 0x80000) { state.cloexec.add(fr); state.cloexec.add(fw); }
      const v = guestView(cpu, ptr, 8);
      const dv = new DataView(v.buffer, v.byteOffset, 8);
      dv.setInt32(0, fr, true); dv.setInt32(4, fw, true);
      return 0;
    };
    // socketpair（AF_UNIX＋SOCK_STREAM）；SOCK_DGRAM 與其他位址族尚未支援
    const sysSocketpair = (cpu, domain, type, ptr) => {
      if (domain !== 1) return -E.AFNOSUPPORT;
      const base = type & 0xff;
      if (base !== 1 && base !== 2) return -E.SOCKTNOSUPPORT;
      if (!guestView(cpu, ptr, 8)) return -E.FAULT;
      if (state.fds.size > 254) return -E.MFILE;
      const A = newPipe(), B = newPipe(), nb = (type & 0x800) !== 0;
      A.dgram = B.dgram = base === 2;
      const x = allocFd(); state.fds.set(x, { kind: 'sock', stype: base, rx: A, tx: B, readable: true, writable: true, nonblock: nb, refs: 1 });
      const y = allocFd(); state.fds.set(y, { kind: 'sock', stype: base, rx: B, tx: A, readable: true, writable: true, nonblock: nb, refs: 1 });
      if (type & 0x80000) { state.cloexec.add(x); state.cloexec.add(y); }
      const v = guestView(cpu, ptr, 8);
      const dv = new DataView(v.buffer, v.byteOffset, 8);
      dv.setInt32(0, x, true); dv.setInt32(4, y, true);
      return 0;
    };
    // send／recv（sendto／recvfrom 忽略位址，AF_UNIX stream 用不到）：MSG_DONTWAIT（0x40）只對這一次呼叫生效
    const sockIo = (cpu, fd, buf, len, flags, isSend) => {
      const d = state.fds.get(fd);
      if (!d) return -E.BADF;
      if (!d.kind || d.kind !== 'sock') return -88;   // ENOTSOCK
      const save = d.nonblock;
      if (flags & 0x40) d.nonblock = true;
      const r = isSend ? sockSendBuf(cpu, d, buf, len, d.nonblock) : sockRecvBuf(cpu, d, buf, len, d.nonblock);
      d.nonblock = save;
      return r;
    };
    // 記錄鎖（F_GETLK 5／F_SETLK 6／F_SETLKW 7；fcntl64 的 12／13／14）。struct flock（32 位元）：type、whence、start、len、pid；
    // flock64（i386 的封裝）：start、len 為 8 位元組，pid 在 20。鎖的範圍一律視為整個檔案；衝突時 SETLKW 也不等，直接 EAGAIN。
    const sysLock = (cpu, fd, cmd, ptr, is64) => {
      const d = state.fds.get(fd);
      if (!d) return -E.BADF;
      if (!d.path || d.kind || d.dir) return -E.INVAL;
      const size = is64 ? 24 : 16, pidOff = is64 ? 20 : 12;
      const v = guestView(cpu, ptr, size);
      if (!v) return -E.FAULT;
      const dv = new DataView(v.buffer, v.byteOffset, size);
      const type = dv.getInt16(0, true);
      const key = d.path;
      const owner = fileLocks.get(key);
      const conflict = !!owner && owner.pid !== PID && (type === 1 || owner.type === 1);
      if (cmd === 5 || cmd === 12) {   // F_GETLK
        if (!conflict) dv.setInt16(0, 2, true);   // F_UNLCK
        else { dv.setInt16(0, owner.type === 1 ? 1 : 0, true); dv.setInt32(pidOff, owner.pid, true); }
        return 0;
      }
      if (type === 2) {   // F_UNLCK
        if (owner && owner.pid === PID) fileLocks.delete(key);
        return 0;
      }
      if (type !== 0 && type !== 1) return -E.INVAL;
      if (conflict) return -E.AGAIN;
      fileLocks.set(key, { type: type === 1 ? 1 : 0, pid: PID });
      return 0;
    };
    const sysFcntl = (fd, cmd, arg) => {
      const d = srcDesc(fd);
      if (!d) return -E.BADF;
      switch (cmd) {
        case 0: return dupFrom(fd, arg, false);                 // F_DUPFD
        case 1030: return dupFrom(fd, arg, true);               // F_DUPFD_CLOEXEC
        case 1: return state.cloexec.has(fd) ? 1 : 0;           // F_GETFD
        case 2: if (arg & 1) state.cloexec.add(fd); else state.cloexec.delete(fd); return 0;   // F_SETFD
        case 3: return (d.readable && d.writable ? 2 : d.writable ? 1 : 0) | (d.nonblock ? 0x800 : 0) | (d.append ? 0x400 : 0);   // F_GETFL
        case 4: d.nonblock = (arg & 0x800) !== 0; if (!d.kind) d.append = (arg & 0x400) !== 0; return 0;   // F_SETFL
        default: return -E.INVAL;
      }
    };
    // poll 的單一 fd 就緒遮罩（POLLIN 1、POLLOUT 4、POLLERR 8、POLLHUP 0x10、POLLNVAL 0x20）
    const pollMask = (fd, ev) => {
      if (fd < 0) return 0;
      if (fd <= 2 && stdioFd(fd)) return (fd === 0 ? 1 : 4) & ev;
      const d = state.fds.get(fd);
      if (!d) return 0x20;
      let r = 0;
      if (d.kind === 'efd') { if (d.cnt > 0) r |= 1; r |= 4; }
      else if (d.kind === 'stdio') { if (d.readable) r |= 1; if (d.writable) r |= 4; }
      else if (d.listening) { if (d.backlog.length > 0) r |= 1; }
      else if (d.kind) {
        if (d.rx && d.rx.count > 0) r |= 1;
        if (d.rx && d.rx.writers === 0) r |= 0x10;
        if (d.tx && d.tx.readers === 0) r |= 0x8;
        if (d.tx && d.tx.readers > 0 && d.tx.count < PIPE_CAP) r |= 4;
      } else {
        if (d.readable) r |= 1;
        if (d.writable) r |= 4;
      }
      return r & (ev | 0x18);
    };
    // poll／ppoll：timeout 用虛擬時間的 deadline；重跑時沿用第一次算的 deadline（t.ioWait）
    const sysPoll = (cpu, nr, ptr, nfds, timeoutMs) => {
      const t = curThread();
      const len = (nfds >>> 0) * 8;
      if (len > 0 && !guestView(cpu, ptr, len)) return -E.FAULT;
      const scan = (write) => {
        if (len === 0) return 0;
        const v = guestView(cpu, ptr, len);
        const dv = new DataView(v.buffer, v.byteOffset, len);
        let n = 0;
        for (let i = 0; i < nfds; i++) {
          const fd = dv.getInt32(8 * i, true), ev = dv.getInt16(8 * i + 4, true);
          const rev = fd < 0 ? 0 : pollMask(fd, ev);
          if (write) dv.setInt16(8 * i + 6, rev, true);
          if (rev) n++;
        }
        return n;
      };
      const w = t.ioWait && t.ioWait.nr === nr ? t.ioWait : null;
      const deadline = w ? w.deadline : (timeoutMs < 0 ? null : now() + timeoutMs);
      const n = scan(true);
      if (n > 0 || (deadline !== null && now() >= deadline)) return n;
      return blockFor(() => scan(false) > 0, deadline);
    };
    // ---- 3b：eventfd、epoll、select、rt_sigtimedwait ----
    // fd 0..2 沒有在表裡時是標準輸入輸出；被 dup 過就放進表（kind 'stdio'，n 是原本的 fd）
    const srcDesc = (fd) => {
      let d = state.fds.get(fd);
      if (!d && fd >= 0 && fd <= 2) { d = { kind: 'stdio', n: fd, readable: fd === 0, writable: fd !== 0, nonblock: false, refs: 1 }; state.fds.set(fd, d); }
      return d;
    };
    const kindRead = (cpu, d, buf, len) => (d.kind === 'efd' ? eventRead(cpu, d, buf, len) : d.kind === 'sock' ? sockRecvBuf(cpu, d, buf, len, d.nonblock) : pipeRead(cpu, d, buf, len));
    const kindWrite = (cpu, d, buf, len) => (d.kind === 'efd' ? eventWrite(cpu, d, buf, len) : d.kind === 'sock' ? sockSendBuf(cpu, d, buf, len, d.nonblock) : pipeWrite(cpu, d, buf, len));
    const EFD_MAX = 2 ** 53 - 2;
    const eventRead = (cpu, d, buf, len) => {
      if (len < 8) return -E.INVAL;
      if (!guestView(cpu, buf, 8)) return -E.FAULT;
      if (d.cnt === 0) {
        if (d.nonblock) return -E.AGAIN;
        return blockFor(() => d.cnt > 0);
      }
      const v = d.sem ? 1 : d.cnt;
      d.cnt -= v;
      const bv = guestView(cpu, buf, 8), dv = new DataView(bv.buffer, bv.byteOffset, 8);
      dv.setUint32(0, v % 4294967296, true); dv.setUint32(4, Math.floor(v / 4294967296), true);
      return 8;
    };
    const eventWrite = (cpu, d, buf, len) => {
      if (len < 8) return -E.INVAL;
      if (!guestView(cpu, buf, 8)) return -E.FAULT;
      const bv = guestView(cpu, buf, 8), dv = new DataView(bv.buffer, bv.byteOffset, 8);
      const v = dv.getUint32(4, true) * 4294967296 + dv.getUint32(0, true);
      if (v === 0xffffffffffffffff) return -E.INVAL;
      if (d.cnt + v > EFD_MAX) {
        if (d.nonblock) return -E.AGAIN;
        return blockFor(() => d.cnt + v <= EFD_MAX);
      }
      d.cnt += v;
      return 8;
    };
    // rt_sigtimedwait：取走 set 裡第一個待處理信號（不管遮罩）；沒有就等（timeout 用虛擬時間）
    const sigWaitTake = (t, set) => {
      const p = (t.pending | state.pendingProc) & set;
      if (p === 0n) return null;
      let s = 1;
      while (((p >> BigInt(s - 1)) & 1n) === 0n) s++;
      const bit = sigbit(s);
      if (t.pending & bit) t.pending &= ~bit; else state.pendingProc &= ~bit;
      const info = t.infos.get(s) || state.infos.get(s) || { code: SI_USER, pid: PID };
      t.infos.delete(s); state.infos.delete(s);
      return { s, info };
    };
    // select／pselect6：fd_set 是位元組陣列（bit fd 在 byte fd>>3）；回傳的遮罩寫回客體記憶體
    const fdBit = (bytes, fd) => (bytes[fd >> 3] >> (fd & 7)) & 1;
    const sysSelect = (cpu, nfds, rp, wp, ep, tmoPtr, isPselect) => {
      const t = curThread();
      if (nfds < 0 || nfds > 1024) return -E.INVAL;
      const nb = (nfds + 7) >> 3;
      const readSet = (p) => {
        if (p === 0 || nb === 0) return null;
        const v = guestView(cpu, p, nb);
        return v ? Uint8Array.from(v) : undefined;
      };
      const rIn = readSet(rp), wIn = readSet(wp), eIn = readSet(ep);
      if (rIn === undefined || wIn === undefined || eIn === undefined) return -E.FAULT;
      let deadline = null, tmo = -1;
      if (tmoPtr !== 0) {
        const tv = guestView(cpu, tmoPtr, 8);
        if (!tv) return -E.FAULT;
        const td = new DataView(tv.buffer, tv.byteOffset, 8);
        const sec = td.getInt32(0, true), frac = td.getInt32(4, true);
        tmo = sec * 1000 + Math.ceil(frac / (isPselect ? 1e6 : 1000));
      }
      const w = t.ioWait && t.ioWait.nr === cpu.S[0] ? t.ioWait : null;
      deadline = w ? w.deadline : (tmo < 0 ? null : now() + tmo);
      const scan = () => {
        const rO = new Uint8Array(nb), wO = new Uint8Array(nb), eO = new Uint8Array(nb);
        let count = 0;
        for (let fd = 0; fd < nfds; fd++) {
          const inR = rIn && fdBit(rIn, fd), inW = wIn && fdBit(wIn, fd);
          if (!inR && !inW && !(eIn && fdBit(eIn, fd))) continue;
          if (!(fd <= 2) && !state.fds.get(fd)) return { bad: true };
          if (inR && (pollMask(fd, 1) & 0x19)) { rO[fd >> 3] |= 1 << (fd & 7); count++; }
          if (inW && (pollMask(fd, 4) & 0x0c)) { wO[fd >> 3] |= 1 << (fd & 7); count++; }
        }
        return { rO, wO, eO, count };
      };
      const first = scan();
      if (first.bad) return -E.BADF;
      if (first.count > 0 || (deadline !== null && now() >= deadline)) {
        scanOut(cpu, rp, nb, first.rO);
        scanOut(cpu, wp, nb, first.wO);
        scanOut(cpu, ep, nb, first.eO);
        return first.count;
      }
      return blockFor(() => { const x = scan(); return x.bad || x.count > 0; }, deadline);
    };
    // 寫回 select 的結果遮罩（客體的 fd_set 只保留就緒的位元）
    const scanOut = (cpu, p, nb, out) => {
      if (p === 0 || nb === 0) return;
      const v = guestView(cpu, p, nb);
      if (v) v.set(out);
    };
    // epoll：interest 是 fd → {events, lo, hi}；水平觸發，就緒的依加入順序回傳
    const sysEpollCtl = (cpu, epfd, op, fd, evPtr) => {
      const ep = state.fds.get(epfd);
      if (!ep || ep.kind !== 'epoll') return -E.INVAL;
      if (!srcDesc(fd) && !(fd >= 0 && fd <= 2)) return -E.BADF;
      let events = 0, lo = 0, hi = 0;
      if (op !== 2) {
        const v = guestView(cpu, evPtr, 12);
        if (!v) return -E.FAULT;
        const dv = new DataView(v.buffer, v.byteOffset, 12);
        events = dv.getUint32(0, true); lo = dv.getUint32(4, true); hi = dv.getUint32(8, true);
      }
      const has = ep.interest.has(fd);
      if (op === 1) { if (has) return -E.EXIST; ep.interest.set(fd, { events, lo, hi }); return 0; }
      if (op === 3) { if (!has) return -E.NOENT; ep.interest.set(fd, { events, lo, hi }); return 0; }
      if (op === 2) { if (!has) return -E.NOENT; ep.interest.delete(fd); return 0; }
      return -E.INVAL;
    };
    const sysEpollWait = (cpu, epfd, evPtr, maxev, tmo) => {
      const ep = state.fds.get(epfd);
      if (!ep || ep.kind !== 'epoll') return -E.INVAL;
      if (maxev <= 0) return -E.INVAL;
      const t = curThread();
      const w = t.ioWait && t.ioWait.nr === cpu.S[0] ? t.ioWait : null;
      const deadline = w ? w.deadline : (tmo < 0 ? null : now() + tmo);
      const collect = () => {
        const hits = [];
        for (const [fd, it] of ep.interest) {
          const m = pollMask(fd, it.events | 0x18 | 1 | 4) & (it.events | 0x18);
          if (m) hits.push({ rev: m, lo: it.lo, hi: it.hi });
          if (hits.length >= maxev) break;
        }
        return hits;
      };
      const hits = collect();
      if (hits.length > 0 || (deadline !== null && now() >= deadline)) {
        const v = hits.length ? guestView(cpu, evPtr, hits.length * 12) : null;
        if (hits.length && !v) return -E.FAULT;
        if (v) {
          const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
          hits.forEach((h, i) => { dv.setUint32(12 * i, h.rev, true); dv.setUint32(12 * i + 4, h.lo, true); dv.setUint32(12 * i + 8, h.hi, true); });
        }
        return hits.length;
      }
      return blockFor(() => collect().length > 0, deadline);
    };
    // ---- 3b-2：AF_UNIX socket（socket／bind／listen／accept／connect）、dgram、SCM_RIGHTS ----
    // 名稱來自 sockaddr_un（family=1，路徑是 NUL 結尾；以 NUL 開頭的是 abstract 名稱）。
    const nameOf = (cpu, addr, alen) => {
      if (alen < 2 || alen > 110) return -E.INVAL;
      const v = guestView(cpu, addr, alen);
      if (!v) return -E.FAULT;
      const b = v.slice(0, alen);
      if (b[0] !== 1 || b[1] !== 0) return -E.AFNOSUPPORT;
      const abstract = alen > 2 && b[2] === 0;
      let end = alen;
      if (!abstract) { end = 2; while (end < alen && b[end] !== 0) end++; }
      if (end === 2) return -E.INVAL;
      let s = '';
      for (let i = 2; i < end; i++) s += String.fromCharCode(b[i]);
      return abstract ? s : resolvePath(cwd, s, fs);   // 路徑名稱相對於行程的 cwd（與 Linux 相同）；abstract 名稱原樣
    };
    const writeUnixAddr = (cpu, addrPtr, lenPtr, name) => {
      const lv = guestView(cpu, lenPtr, 4);
      if (!lv) return -E.FAULT;
      const ldv = new DataView(lv.buffer, lv.byteOffset, 4);
      const bytes = [];
      if (name) { for (let i = 0; i < name.length; i++) bytes.push(name.charCodeAt(i)); if (name[0] !== '\0') bytes.push(0); }
      const total = 2 + bytes.length;
      const avail = ldv.getUint32(0, true);
      if (addrPtr !== 0 && avail > 0) {
        const k = Math.min(avail, total);
        const av = guestView(cpu, addrPtr, k);
        if (!av) return -E.FAULT;
        const full = new Uint8Array(total);
        full[0] = 1; full.set(bytes, 2);
        av.set(full.subarray(0, k));
      }
      ldv.setUint32(0, total, true);
      return 0;
    };
    const sysSocket = (domain, type, proto) => {
      if (domain !== 1) return -E.AFNOSUPPORT;
      const base = type & 0xff;
      if (base !== 1 && base !== 2) return -E.SOCKTNOSUPPORT;
      if (state.fds.size > 254) return -E.MFILE;
      const n = allocFd();
      state.fds.set(n, { kind: 'sock', stype: base, rx: null, tx: null, path: null, peerPath: null, listening: false, backlog: [], readable: true, writable: true, nonblock: (type & 0x800) !== 0, refs: 1 });
      if (type & 0x80000) state.cloexec.add(n);
      return n;
    };
    const sockOf = (fd) => {
      const d = state.fds.get(fd);
      if (!d) return -E.BADF;
      return d.kind === 'sock' ? d : -88;   // ENOTSOCK
    };
    const sysBind = (cpu, fd, addr, alen) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (d.path) return -E.INVAL;
      const name = nameOf(cpu, addr, alen);
      if (typeof name === 'number') return name;
      if (unixNames.has(name)) return -E.ADDRINUSE;
      // 路徑型名稱：在檔案系統建立 socket 檔（stat 會是 S_IFSOCK；chmod、unlink 對它有效）。abstract 名稱（以 NUL 開頭）不建檔。
      if (name.charCodeAt(0) !== 0 && fs.mkSock) {
        const r = fs.mkSock(name);
        if (r === -E.EXIST) return -E.ADDRINUSE;
        if (r < 0) return r;
      }
      d.path = name; unixNames.set(name, d);
      return 0;
    };
    const sysListen = (fd) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (d.stype !== 1) return -E.OPNOTSUPP;
      if (!d.path) return -E.INVAL;
      d.listening = true;
      return 0;
    };
    const sysConnect = (cpu, fd, addr, alen) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (d.rx) return -E.ISCONN;
      const name = nameOf(cpu, addr, alen);
      if (typeof name === 'number') return name;
      const target = unixNames.get(name);
      if (!target || !target.listening) return -E.CONNREFUSED;
      if (target.stype !== d.stype) return -E.PROTOTYPE;
      if (target.backlog.length >= 16) return -E.AGAIN;
      const A = newPipe(), B = newPipe();
      A.dgram = B.dgram = d.stype === 2;
      d.rx = A; d.tx = B; d.peerPath = name;
      target.backlog.push({ kind: 'sock', stype: target.stype, rx: B, tx: A, path: name, peerPath: d.path || null, listening: false, backlog: [], readable: true, writable: true, nonblock: false, refs: 1 });
      return 0;
    };
    const sysAccept = (cpu, fd, addrPtr, lenPtr, flags) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (!d.listening) return -E.INVAL;
      if (d.backlog.length === 0) {
        if (d.nonblock || (flags & 0x800) !== 0) return -E.AGAIN;
        return blockFor(() => d.backlog.length > 0);
      }
      if (state.fds.size > 254) return -E.MFILE;
      const s = d.backlog[0];
      if (addrPtr !== 0 && lenPtr !== 0) {
        const r = writeUnixAddr(cpu, addrPtr, lenPtr, s.peerPath);
        if (r < 0) return r;
      }
      d.backlog.shift();
      const n = allocFd();
      s.nonblock = (flags & 0x800) !== 0;
      state.fds.set(n, s);
      if (flags & 0x80000) state.cloexec.add(n);
      return n;
    };
    const sysNames = (cpu, fd, addr, lenPtr, peer) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (peer) { if (!d.rx) return -E.NOTCONN; return writeUnixAddr(cpu, addr, lenPtr, d.peerPath); }
      return writeUnixAddr(cpu, addr, lenPtr, d.path);
    };
    const sysShutdown = (fd, how) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      if (!d.rx) return -E.NOTCONN;
      if ((how === 0 || how === 2) && !d.shutR) { d.shutR = true; d.rx.readers--; }
      if ((how === 1 || how === 2) && !d.shutW) { d.shutW = true; d.tx.writers--; }
      return 0;
    };
    // 收送核心：回傳 {data, fds}、負的 errno，或 blockFor 物件（呼叫端原樣回傳）
    const sockRecvRaw = (d, len, nb) => {
      const P = d.rx;
      if (!P) return -E.NOTCONN;
      if (d.shutR || len === 0) return { data: new Uint8Array(0), fds: null };
      if (P.dgram) {
        if (P.msgs.length === 0) {
          if (P.writers === 0) return { data: new Uint8Array(0), fds: null };
          if (nb) return -E.AGAIN;
          return blockFor(() => P.msgs.length > 0 || P.writers === 0);
        }
        const m = P.msgs.shift();
        P.count -= m.data.length;
        return { data: m.data.subarray(0, Math.min(len, m.data.length)), fds: m.fds };
      }
      if (P.count === 0) {
        if (P.writers === 0) return { data: new Uint8Array(0), fds: null };
        if (nb) return -E.AGAIN;
        return blockFor(() => P.count > 0 || P.writers === 0);
      }
      const data = pipeTake(P, len);
      const batch = P.fdq.length > 0 ? P.fdq.shift() : null;
      return { data, fds: batch ? batch.fds : null };
    };
    const sockSendRaw = (d, data, fds, nb) => {
      const P = d.tx;
      if (!P) return -E.NOTCONN;
      if (d.shutW || P.readers === 0) {
        raiseThread(curThread(), SG.PIPE, { code: SI_USER, pid: PID });
        return -E.PIPE;
      }
      if (P.dgram) {
        if (data.length > PIPE_CAP) return -E.MSGSIZE;
        if (P.count + data.length > PIPE_CAP) {
          if (nb) return -E.AGAIN;
          return blockFor(() => P.count + data.length <= PIPE_CAP || P.readers === 0);
        }
        P.msgs.push({ data: data.slice(), fds });
        P.count += data.length;
        return data.length;
      }
      if (P.count >= PIPE_CAP) {
        if (nb) return -E.AGAIN;
        return blockFor(() => P.count < PIPE_CAP || P.readers === 0);
      }
      const n = pipePut(P, data);
      if (fds && n > 0) P.fdq.push({ fds });
      return n;
    };
    const sockSendBuf = (cpu, d, buf, len, nb) => {
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      return sockSendRaw(d, len > 0 ? guestView(cpu, buf, len).slice(0, len) : new Uint8Array(0), null, nb);
    };
    const sockRecvBuf = (cpu, d, buf, len, nb) => {
      if (len > 0 && !guestView(cpu, buf, len)) return -E.FAULT;
      const r = sockRecvRaw(d, len, nb);
      if (typeof r === 'number' || r.block) return r;
      if (r.data.length > 0) guestView(cpu, buf, r.data.length).set(r.data);
      return r.data.length;
    };
    // sendmsg／recvmsg：msghdr＝{name, namelen, iov, iovlen, control, controllen, flags}（28 位元組）；SCM_RIGHTS 的 fd 依序傳遞
    const readIov = (cpu, mh) => {
      const mv = guestView(cpu, mh, 28);
      if (!mv) return null;
      const md = new DataView(mv.buffer, mv.byteOffset, 28);
      const iov = md.getUint32(8, true), iovlen = md.getUint32(12, true);
      const segs = [];
      for (let i = 0; i < iovlen; i++) {
        const iv = guestView(cpu, iov + 8 * i, 8);
        if (!iv) return null;
        const id = new DataView(iv.buffer, iv.byteOffset, 8);
        segs.push([id.getUint32(0, true), id.getUint32(4, true)]);
      }
      return { md, mh, segs, ctl: md.getUint32(16, true), ctlLen: md.getUint32(20, true) };
    };
    const sysSendmsg = (cpu, fd, mh, flags) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      const io = readIov(cpu, mh);
      if (!io) return -E.FAULT;
      const parts = [];
      let total = 0;
      for (const [b, l] of io.segs) {
        if (l === 0) continue;
        const v = guestView(cpu, b, l);
        if (!v) return -E.FAULT;
        parts.push(v.slice(0, l)); total += l;
      }
      const data = new Uint8Array(total);
      let o = 0;
      for (const p of parts) { data.set(p, o); o += p.length; }
      let fds = null;
      if (io.ctlLen >= 12) {
        const cv = guestView(cpu, io.ctl, io.ctlLen);
        if (!cv) return -E.FAULT;
        const cd = new DataView(cv.buffer, cv.byteOffset, io.ctlLen);
        let off = 0;
        while (off + 12 <= io.ctlLen) {
          const clen = cd.getUint32(off, true), level = cd.getInt32(off + 4, true), type = cd.getInt32(off + 8, true);
          if (clen < 12 || off + clen > io.ctlLen) break;
          if (level === 1 && type === 1) {
            fds = fds || [];
            for (let j = off + 12; j + 4 <= off + clen; j += 4) {
              const sfd = cd.getInt32(j, true);
              let dd = state.fds.get(sfd);
              if (!dd && sfd >= 0 && sfd <= 2) { dd = { kind: 'stdio', n: sfd, readable: sfd === 0, writable: sfd !== 0, nonblock: false, refs: 1 }; state.fds.set(sfd, dd); }   // 0–2 是隱含的 stdio，按需要具體化（同 dup 的做法）
              if (!dd) return -E.BADF;
              fds.push(dd);
            }
          }
          off += (clen + 3) & ~3;
        }
      }
      const r = sockSendRaw(d, data, fds, d.nonblock || (flags & 0x40) !== 0);
      if (typeof r === 'number' && r >= 0 && fds) for (const dd of fds) dd.refs++;   // 傳送中的參照（接收端安裝時轉交）
      return r;
    };
    const sysRecvmsg = (cpu, fd, mh, flags) => {
      const d = sockOf(fd);
      if (typeof d === 'number') return d;
      const io = readIov(cpu, mh);
      if (!io) return -E.FAULT;
      let cap = 0;
      for (const [, l] of io.segs) cap += l;
      const r = sockRecvRaw(d, cap, d.nonblock || (flags & 0x40) !== 0);
      if (typeof r === 'number' || r.block) return r;
      let o = 0;
      for (const [b, l] of io.segs) {
        if (o >= r.data.length) break;
        const k = Math.min(l, r.data.length - o);
        if (k > 0) { const v = guestView(cpu, b, k); if (!v) return -E.FAULT; v.set(r.data.subarray(o, o + k)); }
        o += k;
      }
      const incoming = r.fds || [];
      const fit = io.ctlLen >= 12 ? Math.min(incoming.length, (io.ctlLen - 12) >> 2) : 0;
      for (let i = fit; i < incoming.length; i++) if (--incoming[i].refs === 0) closeDesc(incoming[i]);   // 放不下的直接關掉
      let used = 0;
      if (fit > 0) {
        const nums = [];
        for (let i = 0; i < fit; i++) { const n = allocFd(); state.fds.set(n, incoming[i]); nums.push(n); }
        used = 12 + 4 * fit;
        const cv = guestView(cpu, io.ctl, used);
        if (!cv) return -E.FAULT;
        const cd = new DataView(cv.buffer, cv.byteOffset, used);
        cd.setUint32(0, used, true); cd.setInt32(4, 1, true); cd.setInt32(8, 1, true);
        nums.forEach((n, i) => cd.setInt32(12 + 4 * i, n, true));
      }
      io.md.setUint32(4, 0, true);
      io.md.setUint32(20, used, true);
      io.md.setInt32(24, 0, true);
      return r.data.length;
    };
    // 檔案狀態：fd 0..2 是字元裝置；檔案是一般檔（沒有目錄）。
    // 每個路徑一個固定的 inode（ld.so 用 st_dev／st_ino 判斷「這個 .so 是否已經載入」，不能撞號）。
    const inodeOf = (p) => {
      if (!state.inos.has(p)) state.inos.set(p, 1000 + state.inos.size);
      return state.inos.get(p);
    };
    const fileStat = (fd, path) => {
      if (fd !== undefined) {
        if (fd >= 0 && fd <= 2 && stdioFd(fd)) return { mode: 0o20620, size: 0, ino: 1 + fd };
        const f = state.fds.get(fd);
        if (!f) return -E.BADF;
        if (f.dir) return fsStatPath(f.path);
        if (f.kind) {
          if (f.ino === undefined) f.ino = 0x100000 + (++anonSeq);
          return { mode: f.kind === 'sock' ? 0o140777 : 0o10600, size: 0, ino: f.ino };
        }
        return { mode: 0o100644, size: f.len, ino: inodeOf(f.path) };
      }
      return fsStatPath(resolvePath(cwd, path, fs));
    };
    // 路徑的狀態：fs 有 stat（guest_fs）就用它（目錄、socket、權限都對）；否則退回「只有檔案」的舊行為。
    const fsStatPath = (p) => {
      if (fs.stat) {
        const s = fs.stat(p);
        if (typeof s === 'number') return s;
        return { mode: s.mode, size: s.size, ino: s.ino, dev: s.dev, nlink: s.nlink };
      }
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
      dv.setUint32(0, (st.dev || 1) >>> 0, true);    // st_dev（u64 的低 32 位）
      dv.setUint32(12, st.ino >>> 0, true);          // __st_ino
      dv.setUint32(16, st.mode, true); dv.setUint32(20, st.nlink || 1, true);
      dv.setUint32(44, st.size >>> 0, true); dv.setUint32(48, Math.floor(st.size / 4294967296), true);   // st_size（i64）
      dv.setUint32(52, 4096, true);
      dv.setUint32(56, Math.ceil(st.size / 512), true);   // st_blocks（u64）
      dv.setUint32(88, st.ino >>> 0, true);          // st_ino（u64）
      return 0;
    };
    // readlink(path, buf, bufsiz)：/proc/self/exe 回程式的映像路徑（wine 用它找 ntdll.so，見 loader/main.c 的 load_ntdll）。
    // 其他路徑一律回 -EINVAL（「不是符號連結」）：客體檔案系統沒有符號連結，glibc 的 realpath 才能逐段走完。
    const sysReadlink = (cpu, path, buf, size, cwd) => {
      let target;
      if (path === '/proc/self/exe') {
        if (!exe) return -E.NOENT;
        target = exe;
      } else {
        // 其他路徑交給 fs 介面的 readlink(p)（例如 wine 前綴的 dosdevices/c: → ../drive_c）。
        // 沒有 readlink 介面或回 null：一律 EINVAL（與原本行為相同；wine 的 dlopen 路徑依賴這個回傳）。
        const p = resolvePath(cwd, path, fs);
        target = fs.readlink ? fs.readlink(p) : null;
        if (target == null) return -E.INVAL;
      }
      if (size <= 0) return -E.INVAL;
      const bytes = new TextEncoder().encode(target).subarray(0, size);
      const v = guestView(cpu, buf, bytes.length);
      if (!v) return -E.FAULT;
      v.set(bytes);
      return bytes.length;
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
    // 匿名或檔案對應（MAP_PRIVATE 語意：檔案內容複製進來；MAP_SHARED 的寫入不會回寫檔案）。
    // addr：MAP_FIXED 時必須是頁對齊、位於區段內；否則 addr 只是提示，忽略。off：檔案位移（位元組）。
    // ---- MAP_SHARED（階段 1）：切換點同步 ----
    // 共享映射記錄 {lo, hi, obj, off}：obj 是共享物件（匿名映射為新建物件；檔案映射為 fd 的描述物件，dup／SCM_RIGHTS 傳遞後共用）。
    // 一次只有一個行程在跑：切離時把它的共享區寫回物件（copy-out），切入時把物件拷進它的記憶體（copy-in），順序一致。
    // 只有可寫（w）的共享映射同步；唯讀的保持私有（建立時的內容即是快照）。
    // 匿名物件有版本號 ver：copy-out 時遞增，copy-in 若自己的 seen 已等於 ver 就略過（沒有其他行程寫過）。
    // 檔案物件沒有版本號（一般 write() 不會遞增），每次都 copy-in。
    const syncRecOut = (cpu, r) => {
      if (!r.w) return;
      const view = guestView(cpu, r.lo, r.hi - r.lo);
      if (!view) return;
      const n = Math.max(0, Math.min(r.hi - r.lo, r.obj.len - r.off));
      if (n > 0) r.obj.data.set(view.subarray(0, n), r.off);
      if (r.obj.anon) { r.obj.ver = (r.obj.ver || 0) + 1; r.seen = r.obj.ver; }
      else if (n > 0) r.obj.dirty = true;
    };
    const syncRecIn = (cpu, r) => {
      if (!r.w) return;
      if (r.obj.anon) { if (r.seen === (r.obj.ver || 0)) return; r.seen = r.obj.ver || 0; }
      const view = guestView(cpu, r.lo, r.hi - r.lo);
      if (!view) return;
      const n = Math.max(0, Math.min(r.hi - r.lo, r.obj.len - r.off));
      view.fill(0);
      if (n > 0) view.set(r.obj.data.subarray(r.off, r.off + n));
    };
    const syncAllOut = (cpu) => { for (const r of state.sharedMaps || []) syncRecOut(cpu, r); };
    const syncAllIn = (cpu) => { for (const r of state.sharedMaps || []) syncRecIn(cpu, r); };
    // 拆除 [lo, hi) 內的共享映射：先寫回（記憶體仍有效），再移除（部分重疊以整筆移除，階段 1 的限制）
    const dropShared = (cpu, lo, hi) => {
      if (!state.sharedMaps || state.sharedMaps.length === 0) return;
      const keep = [];
      for (const r of state.sharedMaps) { if (r.lo < hi && r.hi > lo) syncRecOut(cpu, r); else keep.push(r); }
      state.sharedMaps = keep;
    };
    const mmapAlloc = (cpu, len, flags, fd, addr, off, prot = 3) => {
      if (len <= 0) return -E.INVAL;
      const n = Math.ceil(len / PAGE);
      const isAnon = (flags & 0x20) !== 0;
      let f = null;
      if (!isAnon) {
        f = state.fds.get(fd);
        if (!f || !f.readable) return -E.BADF;
        if (off % PAGE !== 0) return -E.INVAL;
      }
      let a;
      const MAP_FIXED_NOREPLACE = 0x100000;
      const vma = state.vma;
      // 提交上限（memBytes）：可寫入（prot≠0）的映射總量不得超過；PROT_NONE 保留不計。檢查在任何切割之前做。
      const nc = (prot & 7) === 0;
      const committedAfter = (replacedLo, replacedHi) => vma.committedBytes() - (replacedHi > replacedLo ? vma.committedIn(replacedLo, replacedHi) : 0) + (nc ? 0 : n * PAGE);
      if (flags & 0x10) {                                // MAP_FIXED：覆蓋既有區間（切割）
        if (addr % PAGE !== 0 || addr < MMAP_MIN_ADDR || addr + n * PAGE > MMAP_TOP) return -E.NOMEM;
        if (committedAfter(addr, addr + n * PAGE) > state.commitLimit) return -E.NOMEM;
        dropShared(cpu, addr, addr + n * PAGE);
        vma.unmap(addr, addr + n * PAGE);
        a = addr >>> 0;
      } else {
        // 提示位址（G4）：落在 mmap 區段內且整段空閒就照提示配置（Linux 的行為；wine 的 reserve_area
        // 依賴這點）。MAP_FIXED_NOREPLACE 不接受別處：提示不可用就回 -EEXIST，讓呼叫者自己退讓。
        // 空閒區間（VMA 表與頁權限表都沒有）即接受，不限於 mmap 區段；wine-preloader 的低位址保留（0x10000 起）依賴這點，否則無限重試 EEXIST。
        const hintOk = (addr >>> 0) >= MMAP_MIN_ADDR && addr % PAGE === 0 && (addr >>> 0) + n * PAGE <= MMAP_TOP
          && !vma.overlaps(addr >>> 0, (addr >>> 0) + n * PAGE);
        if (hintOk) a = addr >>> 0;
        else if (flags & MAP_FIXED_NOREPLACE) return -E.EXIST;   // 只有真的與既有區間重疊（或超出範圍）才拒絕
        else {
          if (committedAfter(0, 0) > state.commitLimit) return -E.NOMEM;
          a = vma.findTopDown(n * PAGE);
          if (a < 0) return -E.NOMEM;
        }
      }
      vma.insert(a, a + n * PAGE, nc);
      cpu.setProt(a, a + n * PAGE, prot & 7);   // 頁權限表
      const view = guestView(cpu, a, n * PAGE);
      view.fill(0);
      if (f) {
        const avail = Math.max(0, Math.min(n * PAGE, f.len - off));
        if (avail > 0) view.set(f.data.subarray(off, off + avail));
        // 檔案映射登錄（符號化用）：路徑、映射起點、檔案偏移；探針以 eip − lo + off 換算為檔案內位址
        if (f.path) { if (!state.fileMaps) state.fileMaps = []; state.fileMaps.push({ path: f.path, lo: a, hi: a + n * PAGE, off }); }
      }
      if ((flags & 0x01) !== 0) {   // MAP_SHARED：登錄共享記錄（匿名＝新物件；檔案＝描述物件）
        if (!state.sharedMaps) state.sharedMaps = [];
        const w = (prot & 2) !== 0;
        state.sharedMaps.push(isAnon ? { lo: a, hi: a + n * PAGE, obj: { data: new Uint8Array(n * PAGE), len: n * PAGE, anon: true, ver: 0 }, off: 0, w, seen: 0 } : { lo: a, hi: a + n * PAGE, obj: f, off, w, seen: 0 });
      }
      return a;
    };
    const mmapFree = (cpu, addr, len) => {
      if (addr % PAGE !== 0 || addr < MMAP_BASE || addr + len > MMAP_BASE + state.mmapCap || len <= 0) return -E.INVAL;
      dropShared(cpu, addr, addr + Math.ceil(len / PAGE) * PAGE);
      state.vma.unmap(addr, addr + Math.ceil(len / PAGE) * PAGE);
      cpu.unmapProt(addr, addr + Math.ceil(len / PAGE) * PAGE);   // 頁權限：拆除後未映射
      return 0;
    };

    // ---- 執行緒（G3-1）：單一 Worker 內的協作式排程 ----
    // 每個執行緒的上下文：暫存器 0..7、旗標 8..11、GS 基底／選擇子、DF、PF（CTX_SLOTS），加上 eip。
    // 切換只在「阻塞的系統呼叫」「執行緒結束」與「時間片結束（preempt）」發生；狀態全在 cpu.S 裡，所以切換安全。
    const CTX_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];
    const MAIN_TID = PID;
    // 每個執行緒的信號狀態：mask（阻塞集合）、pending（指定給它的待處理）、infos（待處理信號的 siginfo）、
    // alt（替代堆疊；flags＝2 表示停用）、savedMask（rt_sigsuspend 時要在 sigreturn 還原的遮罩）
    state.threads = [{ tid: MAIN_TID, tlsUsed: new Set(), status: 'run', ctx: null, clearTid: 0, waitAddr: 0, timed: false,
      mask: 0n, pending: 0n, infos: new Map(), alt: { sp: 0, size: 0, flags: 2 }, savedMask: null }];
    state.cur = 0;
    state.nextTid = MAIN_TID + 1;
    const curThread = () => state.threads[state.cur];
    // TLS 表的項目配置：最小的空閒 6..8；都用完回 -1（Linux 回 ESRCH）
    const allocTls = (set) => { for (let e = 6; e <= 8; e++) if (!set.has(e)) return e; return -1; };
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
    // I/O 等待（G3-3）：status 'io' 的執行緒在 ready() 成立或 deadline（虛擬時間）到了就變回 'run'
    const wakeIO = () => {
      const ms = now();
      for (const t of state.threads) {
        if (t.status === 'io' && (t.ready() || (t.ioDeadline !== null && ms >= t.ioDeadline))) t.status = 'run';
      }
    };
    // 目前執行緒等待 I/O：ctx 的 eip 指回 int 0x80，醒來後整個系統呼叫重跑；被信號打斷則改成 -EINTR（見 wakeForSignal）
    const blockOn = (cpu, ready, deadline, sigWait = false) => {
      const t = curThread();
      t.status = 'io'; t.ready = ready; t.ioDeadline = deadline; t.sigWait = sigWait;
      t.ioWait = { nr: cpu.S[0] | 0, deadline };
      t.ioEip = cpu.trapEip;
      saveCur(cpu, cpu.trapEip - 2);
      return blockSwitch(cpu);
    };
    const pickNext = () => {
      wakeIO();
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
      state.cur = idx;
      // 切入前先投遞它的待處理信號（會改寫 t.ctx）；沒有信號時，rt_sigsuspend 留下的遮罩在這裡還原
      const s = nextDeliverable(t);
      if (s !== 0) { if (deliver(cpu, t, s) === 'fatal') return fatalExit(s); }
      else if (t.savedMask !== null) { t.mask = t.savedMask; t.savedMask = null; }
      restoreCtx(cpu, t.ctx);
      return t.ctx.eip;
    };
    // 目前執行緒阻塞或結束後，切到下一個可執行的；沒有就先讓計時器（虛擬時間）走到期，再展開最早的定時等待；都沒有就是死結
    const blockSwitch = (cpu) => {
      let i = pickNext();
      // 多行程（有主機排程）：本行程沒有可執行的執行緒就交給主機。虛擬時間只由主機在「全系統都沒有可執行的」時推進，
      // 不能在這裡推進——否則一個行程的睡眠會把其他行程的時鐘一起往前拉（時序錯亂）。
      if (i < 0 && host) { state.idle = true; return X.HALT; }
      if (i < 0 && state.alarm !== null) {
        state.sleptMs += Math.max(0, state.alarm.deadline - now());
        checkTimers();
        i = pickNext();
      }
      if (i < 0) {   // I/O 等待的 deadline（poll、ppoll 的 timeout）：讓虛擬時間走到最早的一個（單行程）
        let best = null;
        for (const t of state.threads) if (t.status === 'io' && t.ioDeadline !== null && (best === null || t.ioDeadline < best)) best = t.ioDeadline;
        if (best !== null) { state.sleptMs += Math.max(0, best - now()); i = pickNext(); }
      }
      if (i < 0) {
        const j = state.threads.findIndex((t) => t.status === 'futex' && t.timed);
        if (j >= 0) {
          const t = state.threads[j];
          t.status = 'run'; t.timed = false; t.ctx.v[0] = -E.TIMEDOUT;
          i = j;
        }
      }
      if (i < 0 && host) { state.idle = true; return X.HALT; }   // 行程內沒有可執行的：交給主機（它會先推進其他行程或虛擬時間）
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
    const CLONE_VFORK = 0x4000;
    const doClone = (cpu, flags, stack, ptid, tls, ctid) => {
      const vfork = (flags & CLONE_VFORK) !== 0;
      if ((flags & (CLONE_VM | CLONE_THREAD)) === 0) return doFork(cpu, stack >>> 0, vfork);   // 沒有 CLONE_VM／CLONE_THREAD：行程（fork）
      // CLONE_VM＋CLONE_VFORK（不含 CLONE_THREAD）：glibc 的 posix_spawn。以 vfork 語意處理（見 doFork）
      if ((flags & CLONE_VM) && (flags & CLONE_THREAD) === 0 && vfork) return doFork(cpu, stack >>> 0, true);
      if ((flags & CLONE_VM) === 0 || (flags & CLONE_THREAD) === 0) return -E.NOSYS;
      if (stack === 0) return -E.INVAL;
      const tid = state.nextTid++;
      const c = captureCtx(cpu, cpu.trapEip);
      c.v[0] = 0;                 // 子執行緒從 clone 返回：eax＝0
      c.v[4] = stack | 0;         // 子執行緒的 esp＝子堆疊
      c.v[CTX_SLOTS.indexOf(19)] = MMAP_BASE;   // 子堆疊在 mmap 區段裡：下限只到 mmap 區段底（沒有每執行緒的保護頁）
      const childTls = new Set(curThread().tlsUsed);   // TLS 表是每個執行緒的：子執行緒複製父執行緒的（與 Linux 相同）
      if (flags & CLONE_SETTLS) {  // tls：struct user_desc（與 set_thread_area 相同的格式）
        const v = guestView(cpu, tls >>> 0, 16);
        if (!v) return -E.FAULT;
        const d = new DataView(v.buffer, v.byteOffset, 16);
        let entry = d.getInt32(0, true);
        if (entry === -1) { entry = allocTls(childTls); if (entry < 0) return -E.SRCH; d.setInt32(0, entry, true); }
        if (entry < 6 || entry > 8) return -E.INVAL;
        childTls.add(entry);
        c.v[CTX_SLOTS.indexOf(15)] = d.getInt32(4, true);
        c.v[CTX_SLOTS.indexOf(22 + entry - 6)] = d.getInt32(4, true);
        c.v[CTX_SLOTS.indexOf(16)] = (entry << 3) | 3;
      }
      if ((flags & CLONE_PARENT_SETTID) && !writeU32(cpu, ptid >>> 0, tid)) return -E.FAULT;
      if ((flags & CLONE_CHILD_SETTID) && !writeU32(cpu, ctid >>> 0, tid)) return -E.FAULT;
      // 子執行緒繼承建立者的信號遮罩（與 Linux 相同），待處理與替代堆疊都從空開始
      const th = { tid, status: 'run', ctx: c, tlsUsed: childTls, clearTid: (flags & CLONE_CHILD_CLEARTID) ? ctid >>> 0 : 0, waitAddr: 0, timed: false,
        mask: curThread().mask, pending: 0n, infos: new Map(), alt: { sp: 0, size: 0, flags: 2 }, savedMask: null };
      state.threads.push(th);
      return tid;
    };
    // 時間片結束（runProgram 呼叫）：有其他可執行的執行緒就輪轉；否則繼續同一個
    const preempt = (cpu, eip) => {
      checkTimers();
      if (state.threads.length < 2) return withSignals(cpu, eip);
      const i = pickNext();
      if (i < 0 || i === state.cur) return withSignals(cpu, eip);
      saveCur(cpu, eip);
      return switchTo(cpu, i);
    };

    // ---- 信號（G3-2）----
    // 信號集合用 BigInt：第 n 號信號是 bit n-1。同步錯誤（SIGSEGV／SIGFPE／SIGILL）在出錯的執行緒上立刻投遞；
    // 其餘信號指定執行緒（tgkill）或行程（kill、計時器）。預設動作：忽略類丟棄，其餘視為致命（行程以 128+sig 結束）。
    const SG = { ILL: 4, FPE: 8, KILL: 9, USR1: 10, SEGV: 11, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15, CHLD: 17, CONT: 18, STOP: 19, TSTP: 20, TTIN: 21, TTOU: 22, URG: 23, WINCH: 28 };
    const MASK64 = (1n << 64n) - 1n;
    const sigbit = (s) => 1n << BigInt(s - 1);
    const UNBLOCKABLE = sigbit(SG.KILL) | sigbit(SG.STOP);
    // 預設為忽略的信號（停止類也視為忽略：沒有工作控制）
    const DEFAULT_IGNORE = sigbit(SG.CHLD) | sigbit(SG.CONT) | sigbit(SG.URG) | sigbit(SG.WINCH) | sigbit(SG.TSTP) | sigbit(SG.TTIN) | sigbit(SG.TTOU) | sigbit(SG.STOP);
    const SA_SIGINFO = 4, SA_RESTORER = 0x04000000, SA_ONSTACK = 0x08000000, SA_NODEFER = 0x40000000, SA_RESETHAND = 0x80000000;
    const SS_ONSTACK = 1, SS_DISABLE = 2, MINSIGSTKSZ = 2048;
    const SI_USER = 0, SI_KERNEL = 0x80, SI_TKILL = -6, SEGV_MAPERR = 1, FPE_INTDIV = 1, FPE_INTOVF = 2, ILL_ILLOPC = 1;
    // 信號框架（仿 Linux i386 的 rt_sigframe，偏移量相對於框架起點 F）：
    //   F+0 pretcode（回傳位址＝restorer）、F+4 sig、F+8 &info、F+12 &uc、F+16 siginfo（128）、F+144 ucontext（236）、F+380 retcode（8）
    //   ucontext：+0 uc_flags、+4 uc_link、+8 uc_stack（sp、flags、size）、+20 gregs（19 個 int）、+96 fpregs 指標（0：不存浮點）、
    //   +100 oldmask、+104 cr2、+108 uc_sigmask（8 位元組有效，其餘補 0）
    const FRAME = 392, INFO_OFF = 16, UC_OFF = 144, UC_SIZE = 236, RETCODE_OFF = 380;
    const RETCODE = [0xb8, 0xad, 0, 0, 0, 0xcd, 0x80];   // mov $173, %eax; int $0x80（rt_sigreturn）
    // 舊式框架（沒有 SA_SIGINFO，glibc 用 __restore＝pop 後 sigreturn）：pretcode、sig、sigcontext（+8，與 gregs 同順序，22 欄）、
    // extramask（+96）、retcode（+104）。sigcontext 的 oldmask 在 +88、cr2 在 +92。
    const RETCODE_OLD = [0xb8, 0x77, 0, 0, 0, 0xcd, 0x80];   // mov $119, %eax; int $0x80（sigreturn）
    const RETCODE_OLD_OFF = 104;
    const actOf = (s) => state.sigact.get(s) || { handler: 0, flags: 0, restorer: 0, mask: 0n };
    const ignoredNow = (s) => { const h = actOf(s).handler; return h === 1 || (h === 0 && (DEFAULT_IGNORE & sigbit(s)) !== 0n); };
    const lowestSig = (bits) => { for (let s = 1; s <= 64; s++) if (bits & sigbit(s)) return s; return 0; };
    const sigSaneSet = (set) => set & MASK64 & ~UNBLOCKABLE;
    const readSigSet = (cpu, addr) => {
      const v = guestView(cpu, addr >>> 0, 8);
      if (!v) return null;
      const d = new DataView(v.buffer, v.byteOffset, 8);
      return (BigInt(d.getUint32(4, true)) << 32n) | BigInt(d.getUint32(0, true));
    };
    const writeSigSet = (cpu, addr, set) => {
      const v = guestView(cpu, addr >>> 0, 8);
      if (!v) return false;
      const d = new DataView(v.buffer, v.byteOffset, 8);
      d.setUint32(0, Number(set & 0xffffffffn), true);
      d.setUint32(4, Number((set >> 32n) & 0xffffffffn), true);
      return true;
    };
    const onAltStack = (t, sp) => t.alt.flags !== SS_DISABLE && t.alt.size > 0 && sp >= t.alt.sp && sp < t.alt.sp + t.alt.size;
    // 被信號叫醒的執行緒：離開阻塞狀態，系統呼叫的結果是 -EINTR
    const wakeForSignal = (t) => {
      if (t.status === 'futex' || t.status === 'sig') { t.status = 'run'; t.timed = false; t.ctx.v[0] = -E.INTR; }
      else if (t.status === 'io' && !t.sigWait) {   // 被信號打斷：系統呼叫以 -EINTR 結束（不重跑；sigtimedwait 例外，它自己取信號）
        t.status = 'run'; t.ready = null; t.ioDeadline = null; t.ioWait = null;
        t.ctx.eip = t.ioEip >>> 0; t.ctx.v[0] = -E.INTR;
      }
    };
    // 指定給執行緒的信號（tgkill、同步錯誤不經這裡）
    const raiseThread = (t, s, info) => {
      if (ignoredNow(s)) return;
      t.pending |= sigbit(s); t.infos.set(s, info);
      if (!(t.mask & sigbit(s))) wakeForSignal(t);
    };
    // 行程導向（kill、計時器）：給目前執行緒（若沒阻塞），否則給第一個沒阻塞的；全部阻塞就留在行程的待處理集合
    const raiseProc = (s, info) => {
      if (ignoredNow(s)) return;
      const n = state.threads.length;
      for (let k = 0; k < n; k++) {
        const t = state.threads[(state.cur + k) % n];
        if (t.status !== 'dead' && !(t.mask & sigbit(s))) { raiseThread(t, s, info); return; }
      }
      state.pendingProc |= sigbit(s); state.infos.set(s, info);
    };
    // 下一個可投遞的信號（沒有回 0）；被忽略的待處理信號在這裡丟掉
    const nextDeliverable = (t) => {
      let bits = (t.pending | state.pendingProc) & ~t.mask & MASK64;
      while (bits !== 0n) {
        const s = lowestSig(bits);
        if (!ignoredNow(s)) return s;
        t.pending &= ~sigbit(s); state.pendingProc &= ~sigbit(s); bits &= ~sigbit(s);
      }
      return 0;
    };
    // 把 ctx 的旗標打包成 EFLAGS（保留位元 1，IF＝1）
    const ctxEflags = (v) => ((v[10] & 1) | ((v[15] & 1) << 2) | ((v[8] & 1) << 6) | ((v[9] & 1) << 7) | ((v[14] & 1) << 10) | ((v[11] & 1) << 11) | 0x202);
    // 在 t 的堆疊（或替代堆疊）上建立信號框架，並把 t.ctx 改成處理器入口（t.ctx 必須已擷取、eip 為續行位址）。
    // 框架寫不進客體記憶體時回 false。
    const setupFrame = (cpu, t, s, info) => {
      const act = actOf(s);
      const c = t.ctx, v = c.v;
      const esp = v[4] >>> 0;
      const useAlt = (act.flags & SA_ONSTACK) !== 0 && t.alt.flags !== SS_DISABLE && t.alt.size > 0 && !onAltStack(t, esp);
      const base = useAlt ? t.alt.sp + t.alt.size : esp;
      if (base < FRAME + 64) return false;
      const F = ((((base - FRAME) & ~15) >>> 0) - 4) >>> 0;   // 讓 F+4 是 16 的倍數（ABI：進入函式時的對齊）
      const oldMask = t.savedMask !== null ? t.savedMask : t.mask;
      const buf = new Uint8Array(FRAME), d = new DataView(buf.buffer);
      const classic = (act.flags & SA_SIGINFO) === 0;
      const hasRestorer = (act.flags & SA_RESTORER) !== 0 && act.restorer !== 0;
      const retOff = classic ? RETCODE_OLD_OFF : RETCODE_OFF;
      if (!hasRestorer) buf.set(classic ? RETCODE_OLD : RETCODE, retOff);
      d.setUint32(0, (hasRestorer ? act.restorer : F + retOff) >>> 0, true);
      d.setUint32(4, s, true);
      // gregs：GS FS ES DS EDI ESI EBP ESP EBX EDX ECX EAX TRAPNO ERR EIP CS EFL UESP SS（sigcontext 的前 19 欄順序相同）
      const gregs = [v[13] & 0xffff, 0, 0x2b, 0x2b, v[7], v[6], v[5], esp, v[3], v[2], v[1], v[0], 0, 0, c.eip, 0x23, ctxEflags(v), esp, 0x2b];
      const addrV = info.addr !== undefined ? info.addr : 0;
      if (classic) {
        for (let i = 0; i < gregs.length; i++) d.setInt32(8 + 4 * i, gregs[i] | 0, true);   // sigcontext
        d.setUint32(88, Number(oldMask & 0xffffffffn), true);     // sigcontext.oldmask
        d.setUint32(92, addrV >>> 0, true);                       // sigcontext.cr2
        d.setUint32(96, Number((oldMask >> 32n) & 0xffffffffn), true);   // extramask
      } else {
        d.setUint32(8, (F + INFO_OFF) >>> 0, true);
        d.setUint32(12, (F + UC_OFF) >>> 0, true);
        // siginfo：si_signo、si_errno、si_code；同步錯誤是 si_addr，其餘是 si_pid／si_uid
        d.setInt32(INFO_OFF, s, true); d.setInt32(INFO_OFF + 4, 0, true); d.setInt32(INFO_OFF + 8, info.code | 0, true);
        if (info.addr !== undefined) d.setUint32(INFO_OFF + 12, info.addr >>> 0, true);
        else { d.setUint32(INFO_OFF + 12, info.pid >>> 0, true); d.setUint32(INFO_OFF + 16, 0, true); }
        // ucontext
        const U = UC_OFF;
        d.setUint32(U, 0, true); d.setUint32(U + 4, 0, true);
        const onAlt = onAltStack(t, esp);
        d.setUint32(U + 8, t.alt.sp >>> 0, true);
        d.setInt32(U + 12, onAlt ? SS_ONSTACK : (t.alt.flags & SS_DISABLE), true);
        d.setUint32(U + 16, t.alt.size >>> 0, true);
        for (let i = 0; i < gregs.length; i++) d.setInt32(U + 20 + 4 * i, gregs[i] | 0, true);
        d.setUint32(U + 96, 0, true);
        d.setUint32(U + 100, Number(oldMask & 0xffffffffn), true);
        d.setUint32(U + 104, addrV >>> 0, true);
        d.setUint32(U + 108, Number(oldMask & 0xffffffffn), true);
        d.setUint32(U + 112, Number((oldMask >> 32n) & 0xffffffffn), true);
      }
      const view = guestView(cpu, F, FRAME);
      if (!view) return false;
      view.set(buf);
      // 處理器入口：esp 指向框架（pretcode），eip＝handler，DF 清掉
      v[4] = F | 0;
      v[14] = 0;
      // 在替代堆疊上執行時，堆疊下限（slot 19）改成替代堆疊的底；sigreturn 時用 altFrames 還原
      if (useAlt) { (t.altFrames || (t.altFrames = [])).push({ F, floor: v[16] }); v[16] = t.alt.sp | 0; }
      c.eip = act.handler >>> 0;
      t.mask = sigSaneSet(oldMask | act.mask | ((act.flags & SA_NODEFER) !== 0 ? 0n : sigbit(s)));
      t.savedMask = null;
      if ((act.flags & SA_RESETHAND) !== 0) state.sigact.set(s, { handler: 0, flags: 0, restorer: 0, mask: 0n });
      return true;
    };
    // 投遞一個信號到 t（t.ctx 已擷取）：有處理器就建框架；預設致命 → 'fatal'；否則 'handled'
    const deliver = (cpu, t, s) => {
      const act = actOf(s);
      const info = t.infos.get(s) || state.infos.get(s) || { code: SI_USER, pid: PID };
      t.pending &= ~sigbit(s); state.pendingProc &= ~sigbit(s);
      t.infos.delete(s); state.infos.delete(s);
      if (act.handler === 0) return 'fatal';
      return setupFrame(cpu, t, s, info) ? 'handled' : 'fatal';
    };
    // 致命信號：行程以 128+sig 結束（與 shell 的慣例相同；這不是真的被信號殺死）
    const fatalExit = (s) => { flushAll(); state.killedBy = s; state.exitCode = 128 + s; return X.HALT; };
    // 系統呼叫或時間片結束後：如果目前執行緒有可投遞的信號，建框架並回傳處理器入口；否則回傳 eip
    const withSignals = (cpu, eip) => {
      checkTimers();
      const t = curThread();
      const s = nextDeliverable(t);
      if (s === 0) return eip;
      t.ctx = captureCtx(cpu, eip);
      if (deliver(cpu, t, s) === 'fatal') return fatalExit(s);
      restoreCtx(cpu, t.ctx);
      return t.ctx.eip;
    };
    // sigreturn：從 esp-4 的框架還原暫存器與遮罩，回傳續行 eip；框架讀不到回 null
    const restoreFrame = (cpu, classic) => {
      // 框架位置：rt 的 restorer 只剩 pretcode 被 ret 取走（esp-4）；舊式 __restore 還多一個 pop（sig），所以是 esp-8
      const F = (cpu.S[4] - (classic ? 8 : 4)) >>> 0;
      const v = guestView(cpu, F, FRAME);
      if (!v) return null;
      const d = new DataView(v.buffer, v.byteOffset, FRAME);
      const gb = classic ? 8 : UC_OFF + 20;   // gregs（相對於 F）：舊式是 sigcontext，rt 是 ucontext.uc_mcontext
      const G = (i) => d.getInt32(gb + 4 * i, true);
      const S = cpu.S;
      S[7] = G(4); S[6] = G(5); S[5] = G(6); S[4] = G(7); S[3] = G(8); S[2] = G(9); S[1] = G(10); S[0] = G(11);
      const efl = G(16);
      S[8] = (efl >> 6) & 1; S[9] = (efl >> 7) & 1; S[10] = efl & 1; S[11] = (efl >> 11) & 1;
      S[17] = (efl >> 10) & 1; S[18] = (efl >> 2) & 1;
      const th = curThread();
      const top = th.altFrames && th.altFrames.length > 0 ? th.altFrames[th.altFrames.length - 1] : null;
      if (top !== null && top.F === F) { th.altFrames.pop(); S[19] = top.floor; }
      let mask;
      if (classic) mask = (BigInt(d.getUint32(96, true)) << 32n) | BigInt(d.getUint32(88, true));
      else {
        mask = readSigSet(cpu, F + UC_OFF + 108);
        if (mask === null) return null;
      }
      curThread().mask = sigSaneSet(mask);
      return G(14) >>> 0;
    };
    // 計時器（虛擬時間）：到期就產生行程導向的 SIGALRM，週期計時器重新裝上
    const checkTimers = () => {
      const a = state.alarm;
      if (a === null || now() < a.deadline) return;
      if (a.interval > 0) { while (a.deadline <= now()) a.deadline += a.interval; }
      else state.alarm = null;
      raiseProc(SG.ALRM, { code: SI_KERNEL, pid: 0 });
    };
    // rt_sigsuspend／pause：暫時換掉遮罩並等信號。已有可投遞的信號就直接進處理器（-EINTR）。
    const suspendWith = (cpu, mask) => {
      const t = curThread();
      t.savedMask = t.mask;
      t.mask = sigSaneSet(mask);
      if (nextDeliverable(t) !== 0) { cpu.S[0] = -E.INTR; return withSignals(cpu, cpu.trapEip); }
      t.status = 'sig';
      saveCur(cpu, cpu.trapEip);
      return blockSwitch(cpu);
    };
    // 同步錯誤（由 runSlice 呼叫）：在出錯的執行緒上立刻投遞（被阻塞時強制解除，與 Linux 相同）。
    // 沒有處理器或預設動作 → 回 undefined，由主機看到原本的錯誤（與之前相同）。
    const onSignal = (ge, eip, cpu) => {
      const s = ge.sig;
      const act = actOf(s);
      // 預設動作（或忽略）：同步錯誤（SIGSEGV 等）殺死行程，與 Linux 相同（不會變成主機錯誤）
      if (act.handler === 0 || act.handler === 1) {
        // 記下致命錯誤的位置（除錯用：執行結果的 fault 欄位）
        state.lastFault = { sig: s, eip: eip >>> 0, addr: (ge.addr === undefined ? 0 : ge.addr) >>> 0, code: ge.code | 0 };
        return s === SG.ILL ? undefined : fatalExit(s);   // SIGILL 預設動作保留為主機錯誤（模擬器未支援的指令）
      }
      const t = curThread();
      t.mask &= ~sigbit(s);
      t.ctx = captureCtx(cpu, eip);
      if (!setupFrame(cpu, t, s, { code: ge.code, addr: ge.addr })) return undefined;
      restoreCtx(cpu, t.ctx);
      return t.ctx.eip;
    };

    // ---- 行程（G3-4）----
    // fork：子行程的記憶體與暫存器由主機複製（x86_subset 的 forkFrom）；這裡只交出行程狀態。
    // 子行程拿到與父行程相同的檔案描述（參照計數加一），管道與檔案位置因此在兩者之間共用，與 Linux 相同。
    // vfork（含 posix_spawn 的 CLONE_VM＋CLONE_VFORK）：父行程在子行程 exec 或結束前暫停（主機排程）。
    // 記憶體仍是複製（不共享）；子行程結束或 exec 時，主機把父行程堆疊窗口 [espLo, 堆疊頂) 的內容寫回父行程，
    // 讓 glibc 的 posix_spawn 能經由共享的堆疊（args.err）收到 exec 失敗的 errno。
    const doFork = (cpu, stack, vfork) => {
      if (!host) return -E.NOSYS;
      const c = captureCtx(cpu, cpu.trapEip);
      const espLo = c.v[4] >>> 0;
      c.v[0] = 0;   // 子行程從 fork 返回：eax＝0
      if (stack) {
        c.v[4] = stack | 0;
        c.v[CTX_SLOTS.indexOf(19)] = MMAP_BASE;   // 給定的子堆疊在 mmap 區段裡（posix_spawn）：下限同執行緒，只到 mmap 區段底
      }
      syncAllOut(cpu);   // 父行程的共享區先寫回，子行程第一次切入時 copy-in
      const st = { sharedMaps: (state.sharedMaps || []).map((r) => Object.assign({}, r)), fds: state.fds, cloexec: state.cloexec, sigact: state.sigact, brk: state.brk, brkMin: state.brkMin, brkMax: state.brkMax,
        vma: state.vma.clone(), inos: state.inos, mask: curThread().mask, ctx: c, tlsUsed: curThread().tlsUsed, cwd };
      if (vfork) st.vfork = { espLo };
      const r = host.fork(st);
      if (vfork && r > 0) state.vforkHalt = true;   // 父行程在這個系統呼叫之後交給主機暫停（見 onInt 的返回）
      return r;
    };
    // 子行程的初始化（主機建好子行程的記憶體後呼叫）：複製父行程的狀態；唯一的執行緒從 fork 返回的位置續跑。回傳續行 eip。
    const installFork = (cpu, st) => {
      state.sharedMaps = st.sharedMaps || [];
      for (const [fd, d] of st.fds) { d.refs++; state.fds.set(fd, d); }
      for (const fd of st.cloexec) state.cloexec.add(fd);
      for (const [sg, a] of st.sigact) state.sigact.set(sg, a);
      state.brk = st.brk; state.brkMin = st.brkMin; state.brkMax = st.brkMax;
      state.vma = st.vma.clone();
      for (const [k, v] of st.inos) state.inos.set(k, v);
      state.threads[0].tlsUsed = new Set(st.tlsUsed);
      cwd = st.cwd;   // 工作目錄由父行程繼承（fork 之後 exec 的 wineserver 靠它）
      const t = state.threads[0];
      t.mask = st.mask; t.ctx = st.ctx;
      state.cur = 0;
      restoreCtx(cpu, st.ctx);
      return st.ctx.eip >>> 0;
    };
    // 主機排程用：行程內所有執行緒都在等待時，等到有可執行的就回傳續行 eip；還是沒有就回 null
    const resume = (cpu) => {
      if (!state.idle) return null;
      const i = pickNext();
      if (i < 0) return null;
      state.idle = false;
      return switchTo(cpu, i);
    };
    // 最早的定時等待（alarm、I/O 的 timeout）的虛擬時間；沒有就回 null
    const nextDeadline = () => {
      let best = null;
      const cand = (v) => { if (v !== null && (best === null || v < best)) best = v; };
      if (state.alarm !== null) cand(state.alarm.deadline);
      for (const t of state.threads) if (t.status === 'io' && t.ioDeadline !== null && t.ioDeadline !== undefined) cand(t.ioDeadline);
      return best;
    };
    // 行程結束：關掉所有 fd（管道的另一端因此會看到 EOF）
    const releaseAll = () => { flushAll(); for (const fd of [...state.fds.keys()]) closeFd(fd); };

    // execve（G3-4）：主機負責載入新映像（新的 CPU）；這裡只讀參數、檢查檔案，成功就讓 CPU 停下，由主機換上新的 CPU。
    const readStrArr = (cpu, addr) => {
      const out = [];
      if (addr === 0) return out;
      for (let i = 0; i < 4096; i++) {
        const v = readU32(cpu, addr + 4 * i);
        if (v === null) return null;
        if (v === 0) return out;
        const str = readCStr(cpu, v);
        if (str === null) return null;
        out.push(str);
      }
      return out;
    };
    // exec 前：關掉 close-on-exec 的 fd、自訂的信號處理器改回預設、記憶體區段清空、只留一個執行緒（遮罩保留）
    const execPrepare = () => {
      const mask = curThread().mask;
      for (const fd of [...state.cloexec]) closeFd(fd);
      state.cloexec.clear();
      for (const [sg, a] of [...state.sigact]) if (a.handler > 1) state.sigact.delete(sg);
      state.vma.reset();
      state.sharedMaps = [];
      state.execPending = false; state.idle = false;
      state.threads = [{ tid: PID, tlsUsed: new Set(), status: 'run', ctx: null, clearTid: 0, waitAddr: 0, timed: false, mask, pending: 0n, infos: new Map(), alt: { sp: 0, size: 0, flags: 2 }, savedMask: null }];
      state.cur = 0;
      state.nextTid = PID + 1;
    };
    // 新映像載好後：主執行緒從入口開始（暫存器已由主機設好）
    const startMain = (cpu, entry) => { state.threads[0].ctx = captureCtx(cpu, entry); };

    // ---- 目錄與檔案系統（wineserver 里程碑 3）----
    // fs 沒有該操作（例如舊的注入介面）就回 -EROFS。
    const fsCall = (name, ...args) => (typeof fs[name] === 'function' ? fs[name](...args) : -E.ROFS);
    // getdents64：目錄項目是 {d_ino u64, d_off i64, d_reclen u16, d_type u8, name…NUL}，每筆 8 位元組對齊。
    // f.pos 是目前的項目索引；d_off 記成「下一筆的索引」。項目清單在第一次讀取時取一次（. 與 .. 在前）。
    const sysGetdents = (cpu, fd, buf, count) => {
      const f = state.fds.get(fd);
      if (!f) return -E.BADF;
      if (!f.dir) return -E.NOTDIR;
      const out = guestView(cpu, buf, count);
      if (!out) return -E.FAULT;
      if (!f.dents) {
        const names = fs.list ? fs.list(f.path) : [];
        f.dents = ['.', '..'].concat(Array.isArray(names) ? names : []);
      }
      const dv = new DataView(out.buffer, out.byteOffset, count);
      let off = 0;
      while (f.pos < f.dents.length) {
        const name = f.dents[f.pos];
        const nb = new TextEncoder().encode(name);
        const reclen = (19 + nb.length + 1 + 7) & ~7;
        if (off + reclen > count) { if (off === 0) return -E.INVAL; break; }
        const child = name === '.' ? f.path : name === '..' ? parentOf(f.path) : (f.path === '/' ? '/' : f.path + '/') + name;
        const st = fs.stat ? fs.stat(child) : null;
        const ok = st && typeof st === 'object';
        f.pos++;
        dv.setUint32(off, (ok ? st.ino : 1) >>> 0, true); dv.setUint32(off + 4, 0, true);
        dv.setUint32(off + 8, f.pos, true); dv.setUint32(off + 12, 0, true);
        dv.setUint16(off + 16, reclen, true);
        dv.setUint8(off + 18, ok && (st.mode & 0o170000) === 0o040000 ? 4 : 8);   // DT_DIR／DT_REG
        out.set(nb, off + 19);
        for (let k = off + 19 + nb.length; k < off + reclen; k++) out[k] = 0;
        off += reclen;
      }
      return off;
    };
    // getrandom 用的決定性 xorshift（模擬用；不是密碼學亂數）
    let rngState = 0x9e3779b9 | 0;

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
        case SYS.getpid: ret = PID; break;
        case SYS.getppid: ret = PPID; break;
        case SYS.execve: {
          if (!host) { ret = -E.NOSYS; break; }
          const path = readCStr(cpu, a1 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          const argv = readStrArr(cpu, a2 >>> 0), envp = readStrArr(cpu, a3 >>> 0);
          if (argv === null || envp === null) { ret = -E.FAULT; break; }
          const image = fs.read(resolvePath(cwd, path, fs));
          if (!image) { ret = -E.NOENT; break; }
          const r = host.exec(image, argv, envp);
          if (r < 0) { ret = r; break; }
          state.execPending = true;   // 主機換上新的 CPU 後從新入口續跑
          return X.HALT;
        }
        case SYS.fork: ret = doFork(cpu, 0, false); break;
        case SYS.vfork: ret = doFork(cpu, 0, true); break;
        case SYS.wait4: {
          if (!host) { ret = -E.CHILD; break; }
          const w = host.waitFind(a1 | 0);
          if (w === undefined) { ret = -E.CHILD; break; }   // 沒有符合的子行程
          if (w === false) {                                // 有子行程，但都還沒結束
            if (a3 & 1) { ret = 0; break; }                 // WNOHANG
            ret = blockFor(() => { const r = host.waitFind(a1 | 0); return r !== false && r !== undefined; });
            break;
          }
          host.reap(w);
          if ((a2 >>> 0) !== 0 && !writeU32(cpu, a2 >>> 0, w.status)) { ret = -E.FAULT; break; }
          if ((S[6] >>> 0) !== 0) { const v = guestView(cpu, S[6] >>> 0, 72); if (!v) { ret = -E.FAULT; break; } v.fill(0); }
          ret = w.pid;
          break;
        }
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
        case SYS.close:
          ret = state.fds.has(a1) ? (closeFd(a1), 0) : ((a1 >= 0 && a1 <= 2) ? 0 : -E.BADF);
          break;
        case SYS.pipe: ret = sysPipe(cpu, a1 >>> 0, 0); break;
        case SYS.pipe2: ret = sysPipe(cpu, a1 >>> 0, a2 | 0); break;
        case SYS.dup: ret = dupFrom(a1, 0, false); break;
        case SYS.dup2: ret = a1 === a2 ? (state.fds.has(a1) ? a1 : -E.BADF) : dupTo(a1, a2, false); break;
        case SYS.dup3: ret = a1 === a2 ? -E.INVAL : dupTo(a1, a2, (a3 & 0x80000) !== 0); break;
        case SYS.fcntl: case SYS.fcntl64:
          ret = ((a2 >= 5 && a2 <= 7) || (a2 >= 12 && a2 <= 14)) ? sysLock(cpu, a1, a2, a3 >>> 0, a2 >= 12) : sysFcntl(a1, a2, a3);
          break;
        case SYS.poll: ret = sysPoll(cpu, SYS.poll, a1 >>> 0, a2 >>> 0, a3 | 0); break;
        case SYS.ppoll: {   // ppoll(fds, nfds, timespec*, sigmask, sigsetsize)：timespec 為 null 就是無限等待
          const tsp = a3 >>> 0;
          let tms = -1;
          if (tsp !== 0) {
            const tv = guestView(cpu, tsp, 8);
            if (!tv) { ret = -E.FAULT; break; }
            const td = new DataView(tv.buffer, tv.byteOffset, 8);
            tms = td.getInt32(0, true) * 1000 + Math.ceil(td.getInt32(4, true) / 1e6);
          }
          ret = sysPoll(cpu, SYS.ppoll, a1 >>> 0, a2 >>> 0, tms);
          break;
        }
        case SYS.socketcall: {   // socketcall(call=ebx, args=ecx)：socketpair（8）、send（9）、recv（10）、sendto（11）、recvfrom（12）
          const av = guestView(cpu, a2 >>> 0, 20);
          if (!av) { ret = -E.FAULT; break; }
          const ad = new DataView(av.buffer, av.byteOffset, 20);
          const w = (i) => ad.getInt32(4 * i, true);
          if (a1 === 8) { ret = sysSocketpair(cpu, w(0), w(1), ad.getUint32(12, true)); break; }
          if (a1 === 9 || a1 === 11) { ret = sockIo(cpu, w(0), ad.getUint32(4, true), ad.getUint32(8, true), w(3), true); break; }
          if (a1 === 10 || a1 === 12) { ret = sockIo(cpu, w(0), ad.getUint32(4, true), ad.getUint32(8, true), w(3), false); break; }
          if (a1 === 1) { ret = sysSocket(w(0), w(1), w(2)); break; }
          if (a1 === 2) { ret = sysBind(cpu, w(0), ad.getUint32(4, true), w(2)); break; }
          if (a1 === 3) { ret = sysConnect(cpu, w(0), ad.getUint32(4, true), w(2)); break; }
          if (a1 === 4) { ret = sysListen(w(0)); break; }
          if (a1 === 5 || a1 === 18) { ret = sysAccept(cpu, w(0), ad.getUint32(4, true), ad.getUint32(8, true), a1 === 18 ? w(3) : 0); break; }
          if (a1 === 6 || a1 === 7) { ret = sysNames(cpu, w(0), ad.getUint32(4, true), ad.getUint32(8, true), a1 === 7); break; }
          if (a1 === 13) { ret = sysShutdown(w(0), w(1)); break; }
          if (a1 === 16) { ret = sysSendmsg(cpu, w(0), ad.getUint32(4, true), w(2)); break; }
          if (a1 === 17) { ret = sysRecvmsg(cpu, w(0), ad.getUint32(4, true), w(2)); break; }
          if (a1 === 14 || a1 === 15) {   // setsockopt／getsockopt：基本項（SOL_SOCKET 的 SO_TYPE／SO_ERROR／緩衝大小）
            const sd = state.fds.get(w(0));
            if (!sd || sd.kind !== 'sock') { ret = -88; break; }   // ENOTSOCK
            if (a1 === 14) { ret = 0; break; }
            const ov = guestView(cpu, ad.getUint32(12, true), 4), lv = guestView(cpu, ad.getUint32(16, true), 4);
            if (!ov || !lv) { ret = -E.FAULT; break; }
            const optv = w(2) === 3 ? (sd.stype || 1) : w(2) === 8 || w(2) === 7 ? 65536 : 0;   // SO_TYPE、SO_RCVBUF／SO_SNDBUF；其餘（含 SO_ERROR）為 0
            new DataView(ov.buffer, ov.byteOffset, 4).setInt32(0, optv, true);
            new DataView(lv.buffer, lv.byteOffset, 4).setInt32(0, 4, true);
            ret = 0; break;
          }
          ret = -E.NOSYS;
          break;
        }
        case SYS.rt_sigtimedwait: {   // rt_sigtimedwait(set, info*, timeout*, sigsetsize)
          const set = readSigSet(cpu, a1 >>> 0);
          if (set === null) { ret = -E.FAULT; break; }
          const t = curThread();
          const got = sigWaitTake(t, set);
          if (got) {
            if (a2 !== 0) {
              const iv = guestView(cpu, a2 >>> 0, 128);
              if (!iv) { ret = -E.FAULT; break; }
              const id = new DataView(iv.buffer, iv.byteOffset, 128);
              id.setInt32(0, got.s, true); id.setInt32(4, 0, true); id.setInt32(8, got.info.code | 0, true);
              id.setUint32(12, (got.info.addr !== undefined ? got.info.addr : got.info.pid) >>> 0, true);
            }
            ret = got.s;
            break;
          }
          let dl = null;
          const w2 = t.ioWait && t.ioWait.nr === SYS.rt_sigtimedwait ? t.ioWait : null;
          if (w2) dl = w2.deadline;
          else if (a3 !== 0) {
            const tv = guestView(cpu, a3 >>> 0, 8);
            if (!tv) { ret = -E.FAULT; break; }
            const td = new DataView(tv.buffer, tv.byteOffset, 8);
            const ms = td.getInt32(0, true) * 1000 + Math.ceil(td.getInt32(4, true) / 1e6);
            if (ms <= 0) { ret = -E.AGAIN; break; }
            dl = now() + ms;
          }
          if (dl !== null && now() >= dl) { ret = -E.AGAIN; break; }
          const wob = blockFor(() => ((t.pending | state.pendingProc) & set) !== 0n, dl);
          wob.sigWait = true;
          ret = wob;
          break;
        }
        case SYS.select: case SYS.pselect6: {   // _newselect(n, r, w, e, timeval*)；pselect6(n, r, w, e, timespec*, sigmask)
          ret = sysSelect(cpu, a1 | 0, a2 >>> 0, S[2] >>> 0, S[6] >>> 0, S[7] >>> 0, nr === SYS.pselect6);
          break;
        }
        case SYS.eventfd2: {
          if (state.fds.size > 254) { ret = -E.MFILE; break; }
          const nfd = allocFd();
          state.fds.set(nfd, { kind: 'efd', cnt: a1 >>> 0, sem: (a2 & 1) !== 0, readable: true, writable: true, nonblock: (a2 & 0x800) !== 0, refs: 1 });
          if (a2 & 0x80000) state.cloexec.add(nfd);
          ret = nfd;
          break;
        }
        case SYS.epoll_create1: case SYS.epoll_create: {
          if (state.fds.size > 254) { ret = -E.MFILE; break; }
          const nfd = allocFd();
          state.fds.set(nfd, { kind: 'epoll', interest: new Map(), readable: false, writable: false, nonblock: false, refs: 1 });
          if (a1 & 0x80000) state.cloexec.add(nfd);
          ret = nfd;
          break;
        }
        case SYS.epoll_ctl: ret = sysEpollCtl(cpu, a1, a2, a3, S[6] >>> 0); break;
        case SYS.epoll_wait: ret = sysEpollWait(cpu, a1, a2 >>> 0, a3 | 0, S[6] | 0); break;
        case SYS.epoll_pwait: ret = sysEpollWait(cpu, a1, a2 >>> 0, a3 | 0, S[6] | 0); break;
        case SYS.sched_yield:
          S[0] = 0;
          return preempt(cpu, cpu.trapEip);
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
          if (addr >= state.brkMin && addr <= state.brkMax) {
            const old = state.brk;
            state.brk = addr;
            if (cpu && addr > old) cpu.setProt(old, addr, 3); else if (cpu && addr < old) cpu.unmapProt(addr, old);   // 頁權限表
          }
          ret = state.brk;
          break;
        }
        case SYS.mmap2:   // ebx=addr ecx=len esi=flags edi=fd ebp=pgoff（頁為單位）
          ret = mmapAlloc(cpu, a2 >>> 0, S[6], S[7], a1 >>> 0, (S[5] >>> 0) * PAGE, S[2] | 0);
          break;
        case SYS.mmap: {   // 舊式：ebx 指向 6 個 u32：addr, len, prot, flags, fd, offset（位元組）
          const v = guestView(cpu, a1 >>> 0, 24);
          if (!v) { ret = -E.FAULT; break; }
          const d = new DataView(v.buffer, v.byteOffset, 24);
          ret = mmapAlloc(cpu, d.getUint32(4, true), d.getUint32(12, true), d.getInt32(16, true), d.getUint32(0, true), d.getUint32(20, true), d.getUint32(8, true));
          break;
        }
        case 180: {   // pread64(fd, buf, count, offset_lo=esi, offset_hi=edi)：不動檔案位置
          const off = (S[6] >>> 0) + (S[7] >>> 0) * 4294967296;
          ret = sysPread(cpu, a1, a2 >>> 0, a3 >>> 0, off);
          break;
        }
        case SYS.munmap: ret = mmapFree(cpu, a1 >>> 0, a2 >>> 0); break;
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
        case SYS.nanosleep: {   // 阻塞到虛擬時間的 deadline（與 epoll_wait 相同機制）：其他行程照常執行，醒來時重跑系統呼叫
          const t = curThread();
          const resumed = t.ioWait && t.ioWait.nr === cpu.S[0];
          let end = resumed ? t.nanoEnd : null;
          if (!resumed) {
            const v = guestView(cpu, a1 >>> 0, 8);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 8);
            const ms = d.getUint32(0, true) * 1000 + d.getUint32(4, true) / 1e6;
            end = now() + ms;
            t.nanoEnd = end;
            state.sleeps.push(ms);
          }
          if (state.alarm !== null && state.alarm.deadline <= now()) {   // 計時器已到：信號打斷 nanosleep
            checkTimers(); t.nanoEnd = null; ret = -E.INTR; break;
          }
          if (now() >= end) { t.nanoEnd = null; ret = 0; break; }
          const stop = state.alarm !== null ? Math.min(end, state.alarm.deadline) : end;   // 計時器可能比睡眠先到：在它到期時醒來
          ret = blockFor(() => false, stop);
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
        case SYS.ioctl: {
          if (a1 >= 0 && a1 <= 2 && stdioFd(a1)) { ret = -E.NOTTY; break; }
          const d = state.fds.get(a1);
          if (!d) { ret = -E.BADF; break; }
          if (a2 === 0x541b || a2 === 0x5421) {   // FIONREAD（可讀位元組）／FIONBIO（非阻塞旗標）
            const iv = guestView(cpu, a3 >>> 0, 4);
            if (!iv) { ret = -E.FAULT; break; }
            const id = new DataView(iv.buffer, iv.byteOffset, 4);
            if (a2 === 0x541b) id.setInt32(0, d.kind ? (d.rx ? d.rx.count : 0) : Math.max(0, d.len - d.pos), true);
            else d.nonblock = id.getInt32(0, true) !== 0;
            ret = 0;
            break;
          }
          ret = -E.NOTTY;
          break;
        }
        case SYS.set_thread_area: {   // struct user_desc：entry_number、base_addr、limit、flags（16 位元組）
          const v = guestView(cpu, a1 >>> 0, 16);
          if (!v) { ret = -E.FAULT; break; }
          const d = new DataView(v.buffer, v.byteOffset, 16);
          let entry = d.getInt32(0, true);
          if (entry === -1) { entry = allocTls(curThread().tlsUsed); if (entry < 0) { ret = -E.SRCH; break; } d.setInt32(0, entry, true); }   // 由核心挑選：最小的空閒 TLS 項目（GDT 6..8）
          if (entry < 6 || entry > 8) { ret = -E.INVAL; break; }
          curThread().tlsUsed.add(entry);
          S[22 + entry - 6] = d.getInt32(4, true);   // 表項目（狀態區 slot 22..24）；mov gs／fs 載入時才生效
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
        case SYS.tkill: case SYS.tgkill: {   // tkill(tid, sig)／tgkill(tgid, tid, sig)：指定執行緒的信號
          const isTg = nr === SYS.tgkill;
          const tid = isTg ? a2 | 0 : a1 | 0, sg = isTg ? a3 | 0 : a2 | 0;
          if (isTg && (a1 | 0) !== PID) { ret = -E.SRCH; break; }
          const t = state.threads.find((x) => x.tid === tid && x.status !== 'dead');
          if (!t) { ret = -E.SRCH; break; }
          if (sg < 0 || sg > 64) { ret = -E.INVAL; break; }
          if (sg !== 0) raiseThread(t, sg, { code: SI_TKILL, pid: PID });
          ret = 0; break;
        }
        case SYS.kill: {   // kill(pid, sig)：本行程的 pid 是 4242；0、-1、-4242 也指向它
          const pid = a1 | 0, sg = a2 | 0;
          if (sg < 0 || sg > 64) { ret = -E.INVAL; break; }
          if (!(pid === PID || pid === 0 || pid === -1 || pid === -PID)) { ret = -E.SRCH; break; }
          if (sg !== 0) raiseProc(sg, { code: SI_USER, pid: PID });
          ret = 0; break;
        }
        case SYS.rt_sigaction: {   // rt_sigaction(sig, act, oact, sigsetsize)；kernel_sigaction＝{handler, flags, restorer, mask}（20 位元組）
          const sg = a1 | 0;
          if ((S[6] >>> 0) !== 8 || sg < 1 || sg > 64 || ((sg === SG.KILL || sg === SG.STOP) && (a2 >>> 0) !== 0)) { ret = -E.INVAL; break; }
          const old = actOf(sg);
          if ((a2 >>> 0) !== 0) {
            const v = guestView(cpu, a2 >>> 0, 20);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 20);
            const mask = readSigSet(cpu, (a2 >>> 0) + 12);
            if (mask === null) { ret = -E.FAULT; break; }
            state.sigact.set(sg, { handler: d.getUint32(0, true), flags: d.getUint32(4, true), restorer: d.getUint32(8, true), mask: sigSaneSet(mask) });
          }
          if ((a3 >>> 0) !== 0) {
            const v = guestView(cpu, a3 >>> 0, 20);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 20);
            d.setUint32(0, old.handler >>> 0, true); d.setUint32(4, old.flags >>> 0, true); d.setUint32(8, old.restorer >>> 0, true);
            if (!writeSigSet(cpu, (a3 >>> 0) + 12, old.mask)) { ret = -E.FAULT; break; }
          }
          ret = 0; break;
        }
        case SYS.rt_sigprocmask: {   // rt_sigprocmask(how, set, oset, sigsetsize)：SIG_BLOCK＝0、SIG_UNBLOCK＝1、SIG_SETMASK＝2
          if ((S[6] >>> 0) !== 8) { ret = -E.INVAL; break; }
          const t = curThread();
          const cur = t.mask;
          if ((a2 >>> 0) !== 0) {
            const set = readSigSet(cpu, a2 >>> 0);
            if (set === null) { ret = -E.FAULT; break; }
            const how = a1 | 0;
            let next;
            if (how === 0) next = cur | set;
            else if (how === 1) next = cur & ~set;
            else if (how === 2) next = set;
            else { ret = -E.INVAL; break; }
            t.mask = sigSaneSet(next);
          }
          if ((a3 >>> 0) !== 0 && !writeSigSet(cpu, a3 >>> 0, cur)) { ret = -E.FAULT; break; }
          ret = 0; break;   // 解除阻塞的待處理信號在 withSignals 投遞（在系統呼叫返回前）
        }
        case SYS.rt_sigpending: {   // rt_sigpending(set, sigsetsize)：待處理且被阻塞的信號
          if ((a2 >>> 0) !== 8) { ret = -E.INVAL; break; }
          const t = curThread();
          if (!writeSigSet(cpu, a1 >>> 0, (t.pending | state.pendingProc) & t.mask & MASK64)) { ret = -E.FAULT; break; }
          ret = 0; break;
        }
        case SYS.rt_sigsuspend: {   // rt_sigsuspend(mask, sigsetsize)
          if ((a2 >>> 0) !== 8) { ret = -E.INVAL; break; }
          const set = readSigSet(cpu, a1 >>> 0);
          if (set === null) { ret = -E.FAULT; break; }
          return suspendWith(cpu, set);
        }
        case SYS.pause: return suspendWith(cpu, curThread().mask);
        case SYS.sigreturn: case SYS.rt_sigreturn: {   // 從信號框架還原；框架壞掉就對自己送 SIGSEGV
          const back = restoreFrame(cpu, nr === SYS.sigreturn);
          if (back === null) { raiseThread(curThread(), SG.SEGV, { code: SEGV_MAPERR, addr: S[4] >>> 0 }); return withSignals(cpu, cpu.trapEip); }
          return withSignals(cpu, back);
        }
        case SYS.sigaltstack: {   // sigaltstack(ss, oss)：stack_t＝{sp, flags, size}（12 位元組）
          const t = curThread();
          const onAlt = onAltStack(t, S[4] >>> 0);
          if ((a2 >>> 0) !== 0) {
            const v = guestView(cpu, a2 >>> 0, 12);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 12);
            d.setUint32(0, t.alt.sp >>> 0, true);
            d.setInt32(4, onAlt ? SS_ONSTACK : (t.alt.flags & SS_DISABLE), true);
            d.setUint32(8, t.alt.size >>> 0, true);
          }
          if ((a1 >>> 0) !== 0) {
            const v = guestView(cpu, a1 >>> 0, 12);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 12);
            const sp = d.getUint32(0, true), flags = d.getInt32(4, true), size = d.getUint32(8, true);
            if (onAlt) { ret = -E.PERM; break; }
            if ((flags & ~SS_DISABLE) !== 0) { ret = -E.INVAL; break; }
            if ((flags & SS_DISABLE) !== 0) t.alt = { sp: 0, size: 0, flags: SS_DISABLE };
            else if (size < MINSIGSTKSZ) { ret = -E.NOMEM; break; }
            else t.alt = { sp, size, flags: 0 };
          }
          ret = 0; break;
        }
        case SYS.alarm: {   // alarm(sec)：虛擬時間的 SIGALRM；回傳前一次剩餘秒數
          const prev = state.alarm !== null ? Math.max(0, Math.ceil((state.alarm.deadline - now()) / 1000)) : 0;
          state.alarm = (a1 >>> 0) > 0 ? { deadline: now() + (a1 >>> 0) * 1000, interval: 0 } : null;
          ret = prev; break;
        }
        case SYS.setitimer: case SYS.getitimer: {   // 只支援 ITIMER_REAL（0）；itimerval＝{interval{sec,usec}, value{sec,usec}}（各 4 位元組）
          if ((a1 | 0) !== 0) { ret = -E.INVAL; break; }
          const outAddr = nr === SYS.setitimer ? a3 >>> 0 : a2 >>> 0;
          const cur = state.alarm;
          const remain = cur !== null ? Math.max(0, cur.deadline - now()) : 0;
          const ivl = cur !== null ? cur.interval : 0;
          if (outAddr !== 0) {
            const v = guestView(cpu, outAddr, 16);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 16);
            d.setUint32(0, Math.floor(ivl / 1000) >>> 0, true); d.setUint32(4, Math.floor((ivl % 1000) * 1000) >>> 0, true);
            d.setUint32(8, Math.floor(remain / 1000) >>> 0, true); d.setUint32(12, Math.floor((remain % 1000) * 1000) >>> 0, true);
          }
          if (nr === SYS.setitimer && (a2 >>> 0) !== 0) {
            const v = guestView(cpu, a2 >>> 0, 16);
            if (!v) { ret = -E.FAULT; break; }
            const d = new DataView(v.buffer, v.byteOffset, 16);
            const ivNew = d.getUint32(0, true) * 1000 + d.getUint32(4, true) / 1000;
            const valNew = d.getUint32(8, true) * 1000 + d.getUint32(12, true) / 1000;
            state.alarm = valNew > 0 ? { deadline: now() + valNew, interval: ivNew } : null;
          }
          ret = 0; break;
        }
        case SYS.mprotect: {
          // 沒有記憶體保護（只接受並忽略 prot）。但在 mmap 視窗內，VMA 表是權威：
          // 未對齊 → EINVAL；範圍內有未映射的頁 → ENOMEM（與 Linux 相同）。視窗外（ELF 段、brk）不在表內，維持接受。
          const lo = a1 >>> 0, len = a2 >>> 0, end = lo + Math.ceil(len / PAGE) * PAGE;
          if (lo % PAGE !== 0) { ret = -E.INVAL; break; }
          if (lo >= MMAP_BASE && end <= MMAP_BASE + state.mmapCap) {
            ret = state.vma.coveredFully(lo, end) ? 0 : -E.NOMEM;
          } else ret = 0;
          if (ret === 0) cpu.setProt(lo, end, a3 & 7);   // 頁權限表：PROT_NONE 之後存取會 SIGSEGV（SEGV_ACCERR／MAPERR）
          if (ret === 0 && state.sharedMaps) for (const r of state.sharedMaps) if (r.lo < end && r.hi > lo) r.w = (a3 & 2) !== 0;   // 共享映射的可寫性跟著改（部分重疊以整筆為準）
          break;
        }
        case SYS.set_robust_list: case SYS.madvise: ret = 0; break;   // 沒有記憶體保護：接受並忽略
        case SYS.getuid32: case SYS.geteuid32: case SYS.getgid32: case SYS.getegid32: ret = 0; break;
        case SYS.getrlimit: case SYS.ugetrlimit: {   // 所有資源都是「無限制」（0xffffffff）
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
          ret = path === null ? -E.FAULT : sysReadlink(cpu, path, a2 >>> 0, a3 | 0, cwd);
          break;
        }
        case SYS.access: {
          const path = readCStr(cpu, a1 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          const p = resolvePath(cwd, path, fs);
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
        case SYS.getdents64: ret = sysGetdents(cpu, a1, a2 >>> 0, a3 >>> 0); break;
        case SYS.chdir: {
          const path = readCStr(cpu, a1 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          const p = resolvePath(cwd, path, fs);
          if (fs.isDir && fs.isDir(p)) { cwd = p; ret = 0; break; }
          ret = (fs.exists && fs.exists(p)) ? -E.NOTDIR : -E.NOENT;
          break;
        }
        case SYS.fchdir: {
          const f = state.fds.get(a1);
          if (!f) { ret = -E.BADF; break; }
          if (!f.dir) { ret = -E.NOTDIR; break; }
          cwd = f.path; ret = 0; break;
        }
        case SYS.mkdir: case SYS.mkdirat: case SYS.rmdir: case SYS.unlink: case SYS.unlinkat: case SYS.chmod: case SYS.fchmodat: {
          const isAt = nr === SYS.mkdirat || nr === SYS.unlinkat || nr === SYS.fchmodat;
          const path = readCStr(cpu, (isAt ? a2 : a1) >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          if (isAt && a1 !== -100 && !path.startsWith('/')) { ret = -E.NOSYS; break; }   // dirfd 只支援 AT_FDCWD
          const p = resolvePath(cwd, path, fs);
          if (nr === SYS.mkdir || nr === SYS.mkdirat) ret = typeof fsStatPath(p) === 'object' ? -E.EXIST : fsCall('mkdir', p, (isAt ? a3 : a2) & ~umaskVal & 0o7777);   // 已存在就是 EEXIST（不管 fs 有沒有 mkdir）
          else if (nr === SYS.rmdir || (nr === SYS.unlinkat && (a3 & 0x200) !== 0)) ret = fsCall('rmdir', p);   // AT_REMOVEDIR
          else if (nr === SYS.unlink || nr === SYS.unlinkat) { ret = fsCall('unlink', p); if (ret === 0) for (const d of state.fds.values()) if (d.path === p) d.unlinked = true; }
          else ret = fsCall('chmod', p, (isAt ? a3 : a2) & 0o7777);
          break;
        }
        case SYS.rename: case SYS.renameat: {   // renameat(olddirfd, old, newdirfd, new)：new 在 esi
          const isAt = nr === SYS.renameat;
          const pa = readCStr(cpu, (isAt ? a2 : a1) >>> 0);
          const pb = readCStr(cpu, (isAt ? S[6] : a2) >>> 0);
          if (pa === null || pb === null) { ret = -E.FAULT; break; }
          if (isAt && a1 !== -100) { ret = -E.NOSYS; break; }
          ret = fsCall('rename', resolvePath(cwd, pa, fs), resolvePath(cwd, pb, fs));
          break;
        }
        case SYS.fchmod: {
          const f = state.fds.get(a1);
          if (!f) { ret = -E.BADF; break; }
          ret = fsCall('chmod', f.path, a2 & 0o7777);
          break;
        }
        case SYS.umask: { ret = umaskVal; umaskVal = a1 & 0o777; break; }
        case SYS.ftruncate: case SYS.ftruncate64: {
          const f = state.fds.get(a1);
          if (!f) { ret = -E.BADF; break; }
          if (f.dir) { ret = -E.ISDIR; break; }
          if (!f.writable || f.kind) { ret = -E.INVAL; break; }
          const len = nr === SYS.ftruncate ? (a2 >>> 0) : (a2 >>> 0) + (a3 >>> 0) * 4294967296;
          if (len > MAX_FILE) { ret = -E.FBIG; break; }
          const old = f.len;
          ensure(f, len);
          if (len > old) f.data.fill(0, old, len);
          f.len = len; f.dirty = true;
          ret = 0; break;
        }
        case SYS.pwrite64: {   // pwrite64(fd, buf, count, off_lo=esi, off_hi=edi)：不動檔案位置
          const f = state.fds.get(a1);
          if (!f) { ret = -E.BADF; break; }
          if (f.kind || f.dir) { ret = -E.SPIPE; break; }
          const off = (S[6] >>> 0) + (S[7] >>> 0) * 4294967296;
          const saved = f.pos;
          f.pos = off;
          ret = sysWrite(cpu, a1, a2 >>> 0, a3 >>> 0);
          f.pos = saved;
          break;
        }
        case SYS.statfs: case SYS.statfs64: case SYS.fstatfs: case SYS.fstatfs64: {
          const isFd = nr === SYS.fstatfs || nr === SYS.fstatfs64;
          if (isFd ? !(state.fds.has(a1) || (a1 >= 0 && a1 <= 2)) : readCStr(cpu, a1 >>> 0) === null) { ret = isFd ? -E.BADF : -E.FAULT; break; }
          const is64 = nr === SYS.statfs64 || nr === SYS.fstatfs64;
          const bufArg = is64 ? a3 : a2;
          const size = is64 ? 84 : 64;   // i386 的 struct statfs（64）與 statfs64（84）；寫超過就會蓋到呼叫者的堆疊
          const v = guestView(cpu, bufArg >>> 0, size);
          if (!v) { ret = -E.FAULT; break; }
          v.fill(0);
          const dv = new DataView(v.buffer, v.byteOffset, size);
          dv.setUint32(0, 0xEF53, true);    // f_type：ext2／3／4
          dv.setUint32(4, 4096, true);      // f_bsize
          dv.setUint32(8, 1 << 20, true);   // f_blocks（低 32 位）
          dv.setUint32(12, 1 << 19, true); dv.setUint32(16, 1 << 19, true);   // f_bfree、f_bavail
          dv.setUint32(20, 1 << 16, true); dv.setUint32(24, 1 << 15, true);   // f_files、f_ffree
          ret = 0; break;
        }
        case SYS.statx: {   // statx(dirfd, path, flags, mask, buf)：buf 在 edi
          const flags = a3 | 0;
          const path = readCStr(cpu, a2 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          let st;
          if (path === '' && (flags & 0x1000) !== 0) st = fileStat(a1, undefined);   // AT_EMPTY_PATH
          else if (a1 !== -100 && !path.startsWith('/')) { ret = -E.NOSYS; break; }
          else st = fileStat(undefined, path);
          if (typeof st === 'number') { ret = st; break; }
          const v = guestView(cpu, S[7] >>> 0, 256);
          if (!v) { ret = -E.FAULT; break; }
          v.fill(0);
          const dv = new DataView(v.buffer, v.byteOffset, 256);
          dv.setUint32(0, 0x7ff, true);                          // stx_mask（STATX_BASIC_STATS）
          dv.setUint32(4, 4096, true);                           // stx_blksize
          dv.setUint32(16, st.nlink || 1, true);                 // stx_nlink
          dv.setUint16(28, st.mode, true);                       // stx_mode
          dv.setUint32(32, st.ino >>> 0, true);                  // stx_ino（u64）
          dv.setUint32(40, st.size >>> 0, true); dv.setUint32(44, Math.floor(st.size / 4294967296), true);   // stx_size
          dv.setUint32(48, Math.ceil(st.size / 512), true);      // stx_blocks
          dv.setUint32(136, 0, true); dv.setUint32(140, (st.dev || 1) >>> 0, true);   // stx_rdev／dev（主、次）
          ret = 0; break;
        }
        case SYS.faccessat: case SYS.faccessat2: {   // faccessat(dirfd, path, mode, flags)：只支援 AT_FDCWD 與絕對路徑
          const path = readCStr(cpu, a2 >>> 0);
          if (path === null) { ret = -E.FAULT; break; }
          if (a1 !== -100 && !path.startsWith('/')) { ret = -E.NOSYS; break; }
          ret = (fs.exists && fs.exists(resolvePath(cwd, path, fs))) ? 0 : -E.NOENT;
          break;
        }
        case SYS.flock: ret = state.fds.has(a1) ? 0 : -E.BADF; break;   // 單一主機：沒有真的鎖（只要 fd 有效就成功）
        case SYS.fsync: case SYS.fdatasync: {
          const f = state.fds.get(a1);
          if (!f) { ret = -E.BADF; break; }
          flushFile(f); ret = 0; break;
        }
        case SYS.getrandom: {   // getrandom(buf, len, flags)：決定性亂數（模擬用）
          const len = a2 >>> 0;
          const v = len > 0 ? guestView(cpu, a1 >>> 0, len) : null;
          if (len > 0 && !v) { ret = -E.FAULT; break; }
          if (v) for (let k = 0; k < len; k++) { rngState ^= rngState << 13; rngState ^= rngState >>> 17; rngState ^= rngState << 5; v[k] = rngState & 0xff; }
          ret = len; break;
        }
        case SYS.sched_getaffinity: {   // sched_getaffinity(pid, len, mask)：只有 cpu 0
          const len = a2 >>> 0;
          if (len === 0) { ret = -E.INVAL; break; }
          const v = guestView(cpu, a3 >>> 0, len);
          if (!v) { ret = -E.FAULT; break; }
          v.fill(0); v[0] = 1;
          ret = Math.min(len, 8); break;
        }
        case SYS.sched_setaffinity: ret = 0; break;
        case SYS.setsid: ret = PID; break;
        case SYS.getrusage: {   // getrusage(who, buf)：全部填零（struct rusage 72 位元組）
          const v = guestView(cpu, a2 >>> 0, 72);
          if (!v) { ret = -E.FAULT; break; }
          v.fill(0); ret = 0; break;
        }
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
      if (ret !== null && typeof ret === 'object' && ret.block) return blockOn(cpu, ret.ready, ret.deadline, !!ret.sigWait);
      curThread().ioWait = null;
      S[0] = ret;
      state.log.push({ nr, ret });
      // vfork：父行程在這裡交給主機暫停（續行位址是 vforkStop，由主機記下）
      if (state.vforkHalt) { state.vforkHalt = false; return X.HALT; }
      // 系統呼叫返回前：有可投遞的信號就先進處理器（框架記下的 eax 是 ret）
      return withSignals(cpu, cpu.trapEip);
    };
    // 載入器用：在 mmap 區段配 len 位元組的匿名零填記憶體，回傳位址（失敗回負的 errno）。
    const mapAnon = (cpu, len) => mmapAlloc(cpu, len, 0x22, -1, 0, 0);
    return { onInt, onSignal, state, flushAll, mapAnon, preempt, installFork, resume, nextDeadline, tick: () => checkTimers(), releaseAll, raiseProc, now, execPrepare, startMain, syncOut: (cpu) => syncAllOut(cpu), syncIn: (cpu) => syncAllIn(cpu) };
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
    p = ((p - words.length * 4) & ~15) >>> 0;   // 無號：堆疊在 2 GiB 以上時不得變成負數
    if (p < cpu.stackFloor + 0x1000) throw new Error('initial stack does not fit in guest RAM');
    for (let i = 0; i < words.length; i++) cpu.dv.setUint32(p + i * 4, words[i] >>> 0, true);
    return p;
  }

  // 舊的介面：建 CPU（或用給的）、載 ELF、設堆疊、執行到 exit。回傳 {exitCode, stdout(Uint8Array 串接), cpu, log}。
  function runElfCpu(cpuOpts, elfBytes) {
    const X86 = X.X86Cpu;
    const out = [];
    const abi = createInt80({ sink: (fd, b) => { if (fd === 1) out.push(b); } });
    const cpu = new X86(Object.assign({}, cpuOpts, { onInt: abi.onInt, onSignal: abi.onSignal }));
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
  //   opts.pageProt（預設 true）：關閉則只做位址範圍檢查，未映射／PROT_NONE 存取不產生 SIGSEGV（較快；Wine 與依賴保護頁的程式需要開啟）。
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
    const addrSpace = opts.addrSpace || ADDR_SPACE;
    const commitLimit = opts.memBytes || (dynamic ? DYN_MEM : MEM_DEFAULT);
    const mmapCap = opts.mmapCap || (MMAP_TOP - MMAP_BASE);
    // 堆疊不得長進 mmap 區段：堆疊底線設在 mmap 區段之上。
    const cpuOpts = {
      memBytes: addrSpace, jit: useJit, threshold: opts.threshold || 50, stackRlimit: opts.stackRlimit || STACK_RLIMIT,   // 主堆疊上限（RLIMIT_STACK，預設 8 MiB）；其下方未映射即 guard
      pageProt: opts.pageProt !== false,   // 頁權限檢查（預設開；關閉見 x86_subset.js）
      jitFactory: useJit ? jitModule().makeFactory() : null,
    };
    // 行程表（G3-4）：每個行程有自己的 CPU（記憶體）與 abi 狀態；虛擬時間、stdin、AF_UNIX 名稱登錄表在它們之間共用。
    const vt = { ms: 0, units: 0 };
    const sharedIn = { data: toBytes(opts.stdin), pos: 0 };
    const unixNames = new Map();
    const fileLocks = new Map();
    const procs = [];
    // 統計加總：所有行程（根與 fork／exec 的子行程）的數值欄位相加；JIT 的 escapes 等結構不加總（見 x86_jit.report）
    const aggregateStats = (ps) => { let out = null; for (const p of ps) { const st = p.cpu && p.cpu.stats; if (!st) continue; if (out === null) { out = Object.assign({}, st); continue; } for (const k of Object.keys(st)) if (typeof st[k] === "number") out[k] = (out[k] || 0) + st[k]; } return out; };
    let nextPid = 4243;
    // 程式的映像路徑：opts.exe，或 argv0 是絕對路徑時就用它（與 Linux 的 /proc/self/exe 同義）。
    const exeGuest = opts.exe || (opts.argv0 && String(opts.argv0).startsWith('/') ? String(opts.argv0) : null);
    const root = { pid: 4242, parent: null, exe: exeGuest, zombie: false, reaped: false, cpu: null, abi: null, eip: 0, status: 0, exitCode: null, killedBy: 0 };
    const mkHost = (p) => ({
      fork: (st) => forkChild(p, st),
      waitFind: (pidArg) => waitFind(p, pidArg),
      reap: (c) => { c.reaped = true; },
      exec: (image, argv, envp) => execProc(p, image, argv, envp),
    });
    const mkAbi = (p) => createInt80({ sink, stdinShared: sharedIn, fs: opts.fs, cwd: opts.cwd, clock: opts.clock, mmapCap, vt, exe: p.exe,
      pid: p.pid, ppid: p.parent ? p.parent.pid : 1, host: mkHost(p), unixNames, fileLocks, commitLimit });
    // 父行程用到的記憶體區段：低段（ELF＋brk）、VMA 區間（mmap）、堆疊（esp 以下 1 MiB 到快取區）。
    const usedRanges = (proc) => {
      const stt = proc.abi.state, cpu = proc.cpu, R = [[0x10000, Math.max(0x10000, (stt.brk || 0) >>> 0) + PAGE]];
      for (const v of stt.vma.iv) R.push([v.s, v.e]);
      R.push([cpu.protBase, cpu.memBytes]);   // 頁權限表（在客體記憶體的頂端）
      const esp = cpu.S[4] >>> 0;
      R.push([Math.max(0, esp - (1 << 20)), cpu.cacheBase + 0x1000]);
      return R;
    };
    const forkChild = (parent, st) => {
      const pid = nextPid++;
      const child = { pid, parent, exe: parent.exe, zombie: false, reaped: false, cpu: null, abi: null, eip: 0, status: 0, exitCode: null, killedBy: 0 };
      child.abi = mkAbi(child);
      child.cpu = new X86(Object.assign({}, cpuOpts, { onInt: child.abi.onInt, onSignal: child.abi.onSignal }));
      child.cpu.forkFrom(parent.cpu, usedRanges(parent));
      child.eip = child.abi.installFork(child.cpu, st);
      if (st.vfork) {   // vfork：父行程暫停到子行程 exec 或結束；堆疊窗口在那時寫回（見 releaseVfork）
        const hi = (parent.cpu.cacheBase - STACK_TOP_GAP) >>> 0;
        child.vforkParent = parent;
        child.vforkLo = st.vfork.espLo >>> 0;
        child.vforkHi = hi > child.vforkLo ? hi : child.vforkLo;
        parent.vforkWait = true;
        parent.vforkStop = st.ctx.eip >>> 0;   // 父行程被暫停時的續行位址（int 0x80 之後）
      }
      procs.push(child);
      return pid;
    };
    // vfork 的釋放：把子行程堆疊窗口的內容寫回父行程，父行程可以再排程。子行程結束或 exec 成功時呼叫。
    const releaseVfork = (c) => {
      const par = c.vforkParent;
      if (!par) return;
      c.vforkParent = null;
      const n = c.vforkHi - c.vforkLo;
      if (n > 0 && c.cpu && par.cpu) new Uint8Array(par.cpu.buf, c.vforkLo, n).set(new Uint8Array(c.cpu.buf, c.vforkLo, n));
      par.vforkWait = false;
    };
    // wait4 的查詢：沒有符合的子行程回 undefined；有但都還沒結束回 false；否則回第一個已結束（殭屍）的子行程
    const waitFind = (parent, pidArg) => {
      const kids = procs.filter((c) => c.parent === parent && !c.reaped && (pidArg <= 0 || c.pid === pidArg));
      if (kids.length === 0) return undefined;
      const z = kids.find((c) => c.zombie);
      return z === undefined ? false : z;
    };
    // 行程結束：記下結束狀態（wait 的編碼）、關掉它的 fd，並通知父行程 SIGCHLD
    const finish = (p) => {
      releaseVfork(p);
      const s = p.abi.state;
      p.exitCode = s.exitCode; p.killedBy = s.killedBy;
      p.status = s.killedBy ? (s.killedBy & 0x7f) : ((s.exitCode & 0xff) << 8);
      p.abi.releaseAll();
      p.zombie = true;
      if (p !== root) {
        p.cpu = null;   // 記憶體交給垃圾回收
        if (!p.parent.zombie) p.parent.abi.raiseProc(17, { code: s.killedBy ? 2 : 1, pid: p.pid, status: p.status });
      }
    };
    // 載入一個 ELF 映像到 cpu：（動態連結時）直譯器放進 mmap 區段、堆疊與輔助向量、brk。回傳入口位址。
    const loadImage = (cpu, abi, image, argv, envp) => {
      // ET_DYN 主程式載到 ET_DYN_BASE（核心的 load bias 作法）；ET_EXEC 必須在自己的位址（基底 0）。
      const imgU8 = image instanceof Uint8Array ? image : Uint8Array.from(image);
      const mainBase = parseElfHeader(imgU8).type === 3 ? (ET_DYN_BASE - dynSpan(imgU8).minV) >>> 0 : 0;
      const loaded = loadElf(cpu, imgU8, mainBase);
      for (const [sa, sb] of loaded.segs) abi.state.vma.insert(sa, sb, true);
      // 低位址映像（段從 MMAP_BASE 以下開始）不得延伸進靜態 mmap 區段；段從 MMAP_BASE 以上開始的固定位址映像（如 wine-preloader 的 0x7d400000）合法
      if (loaded.minStart < MMAP_BASE && loaded.brkStart >= MMAP_BASE - PAGE) throw new Error('program image is too large (overlaps the mmap region)');
      if (loaded.brkStart > TASK_SIZE) throw new Error('program image is above the task size');
      let entry = loaded.entry, interpBase = 0;
      // 模組表（給 eip 取樣與符號查找）：主程式與直譯器各記 {name, base, lo, hi}（客體位址）。
      const mainSpan = dynSpan(imgU8);
      abi.state.modules = [{ name: 'main', base: mainBase, lo: (mainBase + mainSpan.minV) >>> 0, hi: (mainBase + mainSpan.minV + mainSpan.bytes) >>> 0 }];
      if (loaded.interp) {
        const ib = opts.fs && typeof opts.fs.read === 'function' ? opts.fs.read(loaded.interp) : null;
        if (!ib) throw new Error('interpreter not found: ' + loaded.interp);
        const span = dynSpan(ib);
        const a = abi.mapAnon(cpu, span.bytes);
        if (a < 0) throw new Error('no room in the mmap region for the interpreter (errno ' + (-a) + ')');
        interpBase = (a - span.minV) >>> 0;
        const li = loadElf(cpu, ib, interpBase);
        for (const [sa, sb] of li.segs) abi.state.vma.insert(sa, sb, true);
        entry = li.entry;
        abi.state.modules.push({ name: 'interp:' + loaded.interp, base: interpBase, lo: (interpBase + span.minV) >>> 0, hi: (interpBase + span.minV + span.bytes) >>> 0 });
      }
      cpu.S.fill(0);
      cpu.setProt(cpu.stackFloor, cpu.cacheBase, 3);   // 頁權限：堆疊區讀寫
      cpu.S[19] = cpu.stackFloor;
      // 輔助向量（glibc 要讀）：程式表頭位址與格式、頁面大小、直譯器基底（AT_BASE）、程式入口、時脈、安全模式（否）、uid／gid 等。
      const aux = [[3, loaded.phdr], [4, loaded.phent], [5, loaded.phnum], [6, PAGE], [7, interpBase], [9, loaded.entry], [8, 0],
        [11, 0], [12, 0], [13, 0], [14, 0], [16, 0], [17, 100], [23, 0]];
      const esp = buildInitialStack(cpu, argv, envp, aux);
      if (esp < MMAP_BASE + mmapCap) throw new Error('initial stack overlaps the mmap region');
      cpu.S[4] = esp | 0;
      abi.state.brk = loaded.brkStart;
      abi.state.brkMin = loaded.brkStart;
      abi.state.brkMax = MMAP_BASE - PAGE;
      return entry;
    };
    // execve：驗證表頭（不合格回 -ENOEXEC，行程不變）；通過後建新的 CPU 載入新映像，由排程器換上（見 halt 分支）
    const execProc = (p, image, argv, envp) => {
      try { parseElfHeader(image); } catch (e) { return -E.NOEXEC; }
      const cpu2 = new X86(Object.assign({}, cpuOpts, { onInt: p.abi.onInt, onSignal: p.abi.onSignal }));
      cpu2.unmapProt(0, cpu2.cacheBase);   // 頁權限：新映像由 loadImage 重新映射
      p.abi.syncOut(p.cpu);   // 舊映像的共享區先寫回（execPrepare 會清空記錄）
      p.abi.execPrepare();
      const entry = loadImage(cpu2, p.abi, image, argv, envp);
      releaseVfork(p);   // vfork 子行程 exec 成功：父行程的堆疊窗口在舊記憶體被丟掉前寫回
      p.abi.startMain(cpu2, entry);
      p.name = argv && argv.length ? String(argv[0]) : p.name;   // 行程名（execve 的 argv[0]），供探針的每 pid 摘要
      p.pendingExec = { cpu: cpu2, entry };
      return 0;
    };
    let exitCode = null, error = null;
    const chunk = opts.chunk || DEFAULT_CHUNK;
    const maxSlices = Math.ceil((opts.maxInstructions || DEFAULT_MAX_INSTR) / chunk);
    let slices = 0, rr = 0, idleStreak = 0, lastRun = null, lastWrote = false;
    const IDLE_STREAK_LIMIT = 1000000;
    try {
      if (addrSpace < MMAP_BASE + mmapCap + 0x20000) throw new Error('address space ' + addrSpace + ' is too small for the mmap layout (need at least ' + (MMAP_BASE + mmapCap + 0x20000) + ')');
      root.abi = mkAbi(root);
      root.cpu = new X86(Object.assign({}, cpuOpts, { onInt: root.abi.onInt, onSignal: root.abi.onSignal }));
      root.cpu.unmapProt(0, root.cpu.cacheBase);   // 頁權限：先全部未映射
      procs.push(root);
      root.eip = loadImage(root.cpu, root.abi, bytes, [opts.argv0 || 'prog'].concat((opts.args || []).map(String)), (opts.env || []).map(String));
      const cpu = root.cpu, abi = root.abi;
      // 排程：輪流執行可執行的行程；全部都在等待時推進虛擬時間（alarm、I/O 的 timeout）；都沒有就是死結。
      for (;;) {
        if (opts.shouldStop && opts.shouldStop()) { error = 'stopped by request at eip ' + hex(root.cpu.lastEip); break; }
        if (++slices > maxSlices) { error = 'instruction limit reached (' + (maxSlices * chunk) + ' units) near eip ' + hex(root.cpu.lastEip); break; }
        let q = null;
        for (let k = 0; k < procs.length; k++) {
          const c = procs[(rr + k) % procs.length];
          if (c.zombie || c.vforkWait) continue;   // vfork 的父行程等子行程 exec 或結束
          if (c.abi.state.idle) { const e = c.abi.resume(c.cpu); if (e === null) continue; c.eip = e; }
          q = c; rr = (rr + k + 1) % procs.length;
          break;
        }
        if (q === null) {
          let best = null;
          for (const c of procs) if (!c.zombie && !c.vforkWait) { const d = c.abi.nextDeadline(); if (d !== null && (best === null || d < best)) best = d; }
          if (best === null) { error = 'deadlock: no runnable thread'; break; }
          vt.ms += Math.max(0, best - root.abi.now());
          for (const c of procs) if (!c.zombie) c.abi.tick();
          continue;
        }
        if (lastRun !== q) { if (lastRun && lastRun.abi && lastRun.cpu && lastWrote) lastRun.abi.syncOut(lastRun.cpu); q.abi.syncIn(q.cpu); lastRun = q; }
        const r = q.cpu.runSlice(q.eip, chunk);
        // 虛擬時鐘前進：本片實際執行的指令單位（燃料用掉的部分；阻塞的片幾乎不耗燃料）
        { const left = q.cpu.S[14] | 0; vt.units += Math.max(0, chunk - Math.max(0, left)); }
        if (!q.zombie) q.abi.tick();   // 計時器（alarm）在虛擬時間到期時投遞（其他行程執行中也要照常到期）
        lastWrote = true;   // 每個執行過的片都可能寫過共享區（阻塞的 int 0x80 之前的指令也會執行）：切離時一律寫回
        // 每個行程的 eip 取樣（每切片記一次）：供探針找熱點
        { const ek = (q.cpu.lastEip >>> 0).toString(16); if (!q.eipHist) q.eipHist = new Map(); q.eipHist.set(ek, (q.eipHist.get(ek) || 0) + 1); }
        if (r.reason === 'halt') {
          // 阻塞（idle：等 I/O、futex、wait4）的片沒有執行任何指令：不計入預算（slices 退回），避免空轉耗盡單位。
          // 連續多次沒有實際進展就是死結，報錯而不是無限循環。
          if (q.abi.state.idle && q.abi.state.exitCode === null) { slices--; if (++idleStreak > IDLE_STREAK_LIMIT) { error = 'deadlock: blocked threads make no progress (eip ' + hex(q.eip) + ')'; break; } continue; }
          idleStreak = 0;
          if (q.abi.state.exitCode !== null) { q.abi.syncOut(q.cpu); lastRun = null; finish(q); if (q === root) break; }
          else if (q.pendingExec) { q.cpu = q.pendingExec.cpu; q.eip = q.pendingExec.entry; q.pendingExec = null; q.abi.state.execPending = false; }
          else if (q.vforkStop !== undefined && q.vforkStop !== null) { q.eip = q.vforkStop; q.vforkStop = null; }   // vfork 的父行程：停在 fork 之後，等子行程釋放
          continue;
        }
        if (r.reason === 'stopped') { error = 'stopped at eip ' + hex(r.eip); break; }
        q.eip = r.reason === 'budget' ? q.abi.preempt(q.cpu, r.eip) : r.eip;
      }
    } catch (e) {
      error = String(e && e.message || e);
      if (!/eip/.test(error)) error += ' (near eip ' + hex(root.cpu ? root.cpu.lastEip : 0) + ')';
    }
    if (error === null) {
      exitCode = root.abi.state.exitCode;
      if (exitCode === null) error = 'program stopped without calling exit';
    }
    if (!root.abi) return { exitCode: null, error, stdout: concat(outs), stderr: concat(errs), log: [], stats: null };
    return { exitCode: error === null ? exitCode : null, error, stdout: concat(outs), stderr: concat(errs), log: root.abi.state.log, stats: aggregateStats(procs),  modules: root.abi.state.modules || [], procs: procs.map((p) => ({ fileMaps: (function chain(q) { const arr = []; for (let x = q; x; x = x.parent) if (x.abi && x.abi.state.fileMaps) arr.push(...x.abi.state.fileMaps); return arr.reverse(); })(p), pid: p.pid, name: p.name || (p === root ? (opts.argv0 || "prog") : (p.parent && p.parent.name) || null), zombie: !!p.zombie, cpu: p.cpu || null, modules: (function m(q) { while (q && !(q.abi && q.abi.state.modules && q.abi.state.modules.length)) q = q.parent; return q ? q.abi.state.modules : []; })(p), eip: p.cpu ? (p.cpu.lastEip >>> 0).toString(16) : null, eipHist: p.eipHist ? Array.from(p.eipHist.entries()) : [] })), jitCpu: root.cpu || null, fault: root.abi.state.lastFault || null };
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
