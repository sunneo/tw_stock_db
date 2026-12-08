// Linux ABI 層（L0）：最小的靜態 ELF32 載入器＋ int 0x80 系統呼叫（Linux i386 慣例）。
// 核心（x86_subset.js／x86_jit.js）不知道作業系統；這裡只透過 onInt 掛鉤接上來。
//
// 支援範圍（照實寫）：
//   ELF：ELFCLASS32、小端、EM_386(3)、ET_EXEC(2)、只看 PT_LOAD（類型 1）段；動態連結、TLS、重定位一律不支援。
//   系統呼叫（int 0x80，eax＝號碼，ebx／ecx／edx 為參數，結果放 eax，失敗回負的 errno）：
//     1 exit(code)             → 結束，exitCode＝code
//     4 write(fd, buf, len)    → fd 1、2 寫到 sink；其他 fd 回 -EBADF(9)
//   其他號碼回 -ENOSYS(38)。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./x86_subset.js'));
  } else {
    root.WineLinuxAbi = factory(root.WineX86Subset);
  }
}(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  const SYS = { exit: 1, write: 4 };
  const EBADF = 9, ENOSYS = 38, EFAULT = 14;
  const STACK_TOP_GAP = 0x1000; // 堆疊頂離客體記憶體上限（stateBase）的距離

  // 把 ELF32 映像載進 cpu 的客體記憶體，回傳 {entry}。格式不合就丟錯。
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
    for (let i = 0; i < phnum; i++) {
      const p = phoff + i * phentsize;
      if (p + 32 > u8.length) throw new Error('ELF: program header out of range');
      if (dv.getUint32(p, true) !== 1) continue; // 只載 PT_LOAD
      const off = dv.getUint32(p + 4, true), vaddr = dv.getUint32(p + 8, true);
      const filesz = dv.getUint32(p + 16, true), memsz = dv.getUint32(p + 20, true);
      if (off + filesz > u8.length) throw new Error('ELF: segment data out of range');
      if (vaddr + memsz > limit) throw new Error('ELF: segment at ' + X.hex(vaddr) + ' does not fit guest RAM');
      new Uint8Array(cpu.buf, vaddr, memsz).fill(0);
      new Uint8Array(cpu.buf, vaddr, filesz).set(u8.subarray(off, off + filesz));
    }
    return { entry: entry >>> 0 };
  }

  // 建一個 Linux int 0x80 掛鉤。opts.sink(fd, Uint8Array) 收到 write 的內容（回傳值忽略）。
  // 回傳 { onInt, state }：state.exitCode 在 exit 後有值；state.log 記錄每次系統呼叫（號碼、回傳值）。
  function createInt80(opts) {
    opts = opts || {};
    const sink = opts.sink || (() => {});
    const state = { exitCode: null, log: [] };
    const onInt = (vec, cpu) => {
      if (vec !== 0x80) throw new Error('linux: unsupported interrupt ' + X.hex(vec));
      const S = cpu.S;
      const nr = S[0];
      let ret;
      if (nr === SYS.exit) {
        state.exitCode = S[3];
        state.log.push({ nr, ret: 0 });
        return X.HALT;
      } else if (nr === SYS.write) {
        const fd = S[3], buf = S[1] >>> 0, len = S[2] >>> 0;
        if (fd !== 1 && fd !== 2) ret = -EBADF;
        else if (buf + len > cpu.stateBase) ret = -EFAULT;
        else { sink(fd, new Uint8Array(cpu.buf, buf, len).slice()); ret = len; }
      } else {
        ret = -ENOSYS;
      }
      S[0] = ret;
      state.log.push({ nr, ret });
      return undefined;
    };
    return { onInt, state };
  }

  // 一站式：建 CPU（或用給的）、載 ELF、設堆疊、執行到 exit。回傳 {exitCode, stdout(Uint8Array 串接), cpu, log}。
  function runElf(cpuOpts, elfBytes) {
    const X86 = X.X86Cpu;
    const out = [];
    const abi = createInt80({ sink: (fd, b) => { if (fd === 1) out.push(b); } });
    const cpu = new X86(Object.assign({}, cpuOpts, { onInt: abi.onInt }));
    const { entry } = loadElf(cpu, elfBytes);
    cpu.S.fill(0);
    cpu.S[4] = (cpu.stateBase - STACK_TOP_GAP) | 0;
    cpu.dv.setUint32(cpu.S[4] >>> 0, X.HALT, true);
    cpu.run(entry);
    let total = 0; for (const b of out) total += b.length;
    const stdout = new Uint8Array(total); let p = 0; for (const b of out) { stdout.set(b, p); p += b.length; }
    return { exitCode: abi.state.exitCode, stdout, cpu, log: abi.state.log };
  }

  return { loadElf, createInt80, runElf, SYS, ENOSYS, EBADF };
}));
