// Linux ABI 層：最小的靜態 ELF32 載入器＋ int 0x80 系統呼叫（Linux i386 慣例）。
// 核心（x86_subset.js／x86_jit.js）不知道作業系統；這裡只透過 onInt 掛鉤接上來。
//
// 支援範圍（照實寫）：
//   ELF：ELFCLASS32、小端、EM_386(3)、ET_EXEC(2)、只看 PT_LOAD（類型 1）段；動態連結、TLS、重定位一律不支援。
//   系統呼叫（int 0x80，eax＝號碼，ebx／ecx／edx 為參數，結果放 eax，失敗回負的 errno）：
//     1 exit(code)、252 exit_group(code) → 結束，exitCode＝code 的低 8 位元
//     3 read(fd, buf, len)     → 只支援 fd 0（stdin）；讀到的位元組寫進客體記憶體；EOF 回 0
//     4 write(fd, buf, len)    → fd 1、2 寫到 sink；其他 fd 回 -EBADF(9)
//     45 brk(addr)             → brk(0) 回目前位置；範圍內就設定，否則回目前位置（與 Linux 相同）
//   其他號碼回 -ENOSYS(38)。檔案相關呼叫（open 等）尚未支援（L-M3）。
//
// 初始堆疊（與 Linux 的 i386 慣例一致）：[esp]＝argc，之後是 argv 指標、NULL、envp 指標、NULL、auxv（只放 AT_NULL）。
// 字串放在堆疊上方的客體記憶體。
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

  const SYS = { exit: 1, read: 3, write: 4, brk: 45, exit_group: 252 };
  const EBADF = 9, ENOSYS = 38, EFAULT = 14;
  const STACK_TOP_GAP = 0x100;     // 初始字串的最高位址與客體記憶體上限（stateBase）的距離
  const STACK_RESERVE = 0x20000;   // brk 的上限與堆疊之間保留的空間
  const PAGE = 0x1000;
  const DEFAULT_CHUNK = 200000;    // 每個切片的燃料（超過就回來檢查停止與次數上限）
  const DEFAULT_MAX_INSTR = 2000000000;

  function hex(n) { return '0x' + (n >>> 0).toString(16); }
  function hex2(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }

  // 把 ELF32 映像載進 cpu 的客體記憶體，回傳 {entry, brkStart}（brkStart＝所有 PT_LOAD 之後、頁對齊的位址）。格式不合就丟錯。
  function loadElf(cpu, bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.length < 52) throw new Error('ELF: file too small');
    if (dv.getUint32(0, false) !== 0x7f454c46) throw new Error('ELF: bad magic');
    if (u8[4] !== 1) throw new Error('ELF: not ELFCLASS32');
    if (u8[5] !== 1) throw new Error('ELF: not little-endian');
    const type = dv.getUint16(16, true), machine = dv.getUint16(18, true);
    if (type !== 2) throw new Error('ELF: only ET_EXEC (static) is supported, got type ' + type);
    if (machine !== 3) throw new Error('ELF: machine is not EM_386, got ' + machine);
    const entry = dv.getUint32(24, true);
    const phoff = dv.getUint32(28, true), phentsize = dv.getUint16(42, true), phnum = dv.getUint16(44, true);
    const limit = cpu.stateBase;
    let maxEnd = 0;
    for (let i = 0; i < phnum; i++) {
      const p = phoff + i * phentsize;
      if (p + 32 > u8.length) throw new Error('ELF: program header out of range');
      if (dv.getUint32(p, true) !== 1) continue; // 只載 PT_LOAD
      const off = dv.getUint32(p + 4, true), vaddr = dv.getUint32(p + 8, true);
      const filesz = dv.getUint32(p + 16, true), memsz = dv.getUint32(p + 20, true);
      if (off + filesz > u8.length) throw new Error('ELF: segment data out of range');
      if (vaddr + memsz > limit) throw new Error('ELF: segment at ' + X.hex(vaddr) + ' does not fit guest RAM');
      if (filesz > memsz) throw new Error('ELF: filesz larger than memsz');
      new Uint8Array(cpu.buf, vaddr, memsz).fill(0);
      new Uint8Array(cpu.buf, vaddr, filesz).set(u8.subarray(off, off + filesz));
      maxEnd = Math.max(maxEnd, vaddr + memsz);
    }
    const brkStart = Math.ceil(maxEnd / PAGE) * PAGE;
    return { entry: entry >>> 0, brkStart };
  }

  // 建一個 Linux int 0x80 掛鉤。
  //   opts.sink(fd, Uint8Array)：write 的內容（fd 1、2）。
  //   opts.stdin：Uint8Array（read(0) 從這裡讀，讀完回 0）。
  //   opts.brkStart／brkMax：brk 的範圍。
  // 回傳 { onInt, state }：state.exitCode 在 exit 後有值；state.log 記錄每次系統呼叫（號碼、回傳值）。
  function createInt80(opts) {
    opts = opts || {};
    const sink = opts.sink || (() => {});
    const stdin = opts.stdin || new Uint8Array(0);
    const state = { exitCode: null, log: [], stdinPos: 0, brk: opts.brkStart || 0, brkMin: opts.brkStart || 0, brkMax: opts.brkMax || 0 };
    const onInt = (vec, cpu) => {
      if (vec !== 0x80) throw new Error('linux: unsupported interrupt ' + X.hex(vec));
      const S = cpu.S;
      const nr = S[0];
      let ret;
      if (nr === SYS.exit || nr === SYS.exit_group) {
        state.exitCode = S[3] & 0xff;
        state.log.push({ nr, ret: 0 });
        return X.HALT;
      } else if (nr === SYS.read) {
        const fd = S[3], buf = S[1] >>> 0, len = S[2] >>> 0;
        if (fd !== 0) ret = -EBADF;
        else if (buf + len > cpu.stateBase) ret = -EFAULT;
        else {
          const n = Math.min(len, stdin.length - state.stdinPos);
          new Uint8Array(cpu.buf, buf, n).set(stdin.subarray(state.stdinPos, state.stdinPos + n));
          state.stdinPos += n;
          ret = n;
        }
      } else if (nr === SYS.write) {
        const fd = S[3], buf = S[1] >>> 0, len = S[2] >>> 0;
        if (fd !== 1 && fd !== 2) ret = -EBADF;
        else if (buf + len > cpu.stateBase) ret = -EFAULT;
        else { sink(fd, new Uint8Array(cpu.buf, buf, len).slice()); ret = len; }
      } else if (nr === SYS.brk) {
        const addr = S[3] >>> 0;
        if (addr >= state.brkMin && addr <= state.brkMax) state.brk = addr;
        ret = state.brk;
      } else {
        ret = -ENOSYS;
      }
      S[0] = ret;
      state.log.push({ nr, ret });
      return undefined;
    };
    return { onInt, state };
  }

  // 初始堆疊：字串放在上方，指標區在下方。回傳 esp（指向 argc）。
  function buildInitialStack(cpu, argv, envp) {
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
    const argAddrs = argv.map(putStr);
    const envAddrs = envp.map(putStr);
    const words = [argv.length].concat(argAddrs, [0], envAddrs, [0], [0, 0]);   // argc, argv…, NULL, envp…, NULL, AT_NULL(0,0)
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
    cpu.S[4] = (cpu.cacheBase - STACK_TOP_GAP) | 0;
    cpu.dv.setUint32(cpu.S[4] >>> 0, X.HALT, true);
    cpu.run(entry);
    let total = 0; for (const b of out) total += b.length;
    const stdout = new Uint8Array(total); let p = 0; for (const b of out) { stdout.set(b, p); p += b.length; }
    return { exitCode: abi.state.exitCode, stdout, cpu, log: abi.state.log };
  }

  // 新的入口（與頁面無關）。
  //   opts.args：argv[1..] 的字串陣列；argv[0] 是 opts.argv0（預設 'prog'）。
  //   opts.stdin：Uint8Array 或字串（read(0) 的內容）。
  //   opts.onStdout(Uint8Array)、opts.onStderr(Uint8Array)：每次 write 的內容（同時也收進回傳值）。
  //   opts.shouldStop()：回傳 true 就停（每個切片檢查一次）。
  //   opts.maxInstructions：燃料的總上限（近似指令數，預設 2e9）；超過就以錯誤結束，不會卡死。
  //   opts.jit（預設 true）、opts.threshold（熱區塊門檻，預設 50）、opts.memBytes（預設 1 MiB）。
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
    const cpuOpts = {
      memBytes: opts.memBytes || (1 << 20), jit: useJit, threshold: opts.threshold || 50, chain: useJit,
      jitFactory: useJit ? jitModule().makeFactory() : null,
    };
    let cpu = null, abi = null, entry = 0;
    let exitCode = null, error = null;
    try {
      abi = createInt80({ sink, stdin: toBytes(opts.stdin) });
      cpu = new X86(Object.assign(cpuOpts, { onInt: abi.onInt }));
      const loaded = loadElf(cpu, bytes);
      entry = loaded.entry;
      const argv = [opts.argv0 || 'prog'].concat((opts.args || []).map(String));
      cpu.S.fill(0);
      const esp = buildInitialStack(cpu, argv, []);
      cpu.S[4] = esp | 0;
      abi.state.brk = loaded.brkStart;
      abi.state.brkMin = loaded.brkStart;
      abi.state.brkMax = esp - STACK_RESERVE;
      if (abi.state.brkMax <= loaded.brkStart) throw new Error('no room for the heap between the image and the stack');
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
        eip = r.eip;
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

  return { loadElf, createInt80, runElf, buildInitialStack, SYS, ENOSYS, EBADF };
}));
