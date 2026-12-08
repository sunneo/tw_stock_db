// x86 子集（32 位元）：解碼＋直譯器＋基本區塊掃描。這是 W1 的 L0 原型，不是完整的 x86 模擬器。
//
// 支援的指令（機器碼，全部是 32 位元運算元）：
//   B8+r imm32        mov r32, imm32
//   40+r / 48+r       inc r32 / dec r32（不改 CF）
//   01 /r             add r/m32, r32        （只支援 mod=11 暫存器）
//   39 /r             cmp r/m32, r32        （只支援 mod=11）
//   83 /0 /5 /7 ib    add / sub / cmp r/m32, imm8（符號延伸，只支援 mod=11）
//   89 /r  8B /r      mov r/m32, r32 ／ mov r32, r/m32（mod=11，或 mod=00 且 base 不是 ESP/EBP 的 [reg]）
//   74 cb 75 cb EB cb je / jne / jmp rel8
//   C3                ret（從堆疊彈出返回位址）
// 其他一律丟出 "unsupported"，不猜。
//
// 狀態與記憶體：客體記憶體就是一塊 WebAssembly.Memory（線性記憶體）。最後 64 位元組是 CPU 狀態：
//   slot 0..7 = EAX ECX EDX EBX ESP EBP ESI EDI（Int32）、slot 8..11 = ZF SF CF OF（0/1）。
//   客體位址必須 < stateBase（直譯器會檢查；JIT 不檢查，見 x86_jit.js 的限制）。
// 旗標只實作 ZF SF CF OF，全部在 add／sub／cmp／inc／dec 後更新，不做活性分析（L0）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.WineX86Subset = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATE_BYTES = 64;
  const HALT = 0xdeadbee0 >>> 0;  // 客體的「返回位址」哨兵：eip 到這裡就停
  const MAX_BLOCK = 256;          // 基本區塊最多幾條指令

  function hex(n) { return '0x' + (n >>> 0).toString(16); }

  // 解碼一條指令。dv：客體記憶體的 DataView；回傳 {op, len, ...}
  function decode(dv, eip) {
    let p = eip;
    const u8 = () => dv.getUint8(p++);
    const i8 = () => dv.getInt8(p++);
    const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
    const unsupported = (b) => { throw new Error('unsupported opcode ' + hex(b) + ' at eip ' + hex(eip)); };
    const b = u8();
    if (b >= 0xb8 && b <= 0xbf) return { op: 'movi', d: b - 0xb8, imm: i32(), len: 5 };
    if (b >= 0x40 && b <= 0x47) return { op: 'incdec', d: b - 0x40, delta: 1, len: 1 };
    if (b >= 0x48 && b <= 0x4f) return { op: 'incdec', d: b - 0x48, delta: -1, len: 1 };
    if (b === 0x74) { const r = i8(); return { op: 'jcc', cc: 'e', target: (eip + 2 + r) >>> 0, len: 2 }; }
    if (b === 0x75) { const r = i8(); return { op: 'jcc', cc: 'ne', target: (eip + 2 + r) >>> 0, len: 2 }; }
    if (b === 0xeb) { const r = i8(); return { op: 'jcc', cc: 'jmp', target: (eip + 2 + r) >>> 0, len: 2 }; }
    if (b === 0xc3) return { op: 'ret', len: 1 };
    if (b === 0xcd) return { op: 'int', vec: u8(), len: 2 };
    if (b === 0x01 || b === 0x39 || b === 0x89 || b === 0x8b) {
      const m = u8(); const mod = m >> 6, reg = (m >> 3) & 7, rm = m & 7;
      if (b === 0x01 || b === 0x39) {
        if (mod !== 3) unsupported(b);
        // 01 /r：add rm, reg；39 /r：cmp rm, reg
        return { op: 'alu', alu: b === 0x01 ? 'add' : 'cmp', d: rm, s: reg, imm: null, len: 2 };
      }
      if (mod === 3) {
        return b === 0x89 ? { op: 'movrr', d: rm, s: reg, len: 2 } : { op: 'movrr', d: reg, s: rm, len: 2 };
      }
      if (mod === 0 && rm !== 4 && rm !== 5) {
        return b === 0x89 ? { op: 'store', base: rm, s: reg, len: 2 } : { op: 'load', d: reg, base: rm, len: 2 };
      }
      unsupported(b);
    }
    if (b === 0x83) {
      const m = u8(); const mod = m >> 6, sub = (m >> 3) & 7, rm = m & 7;
      if (mod !== 3) unsupported(b);
      const imm = i8();
      if (sub === 0) return { op: 'alu', alu: 'add', d: rm, s: -1, imm, len: 3 };
      if (sub === 5) return { op: 'alu', alu: 'sub', d: rm, s: -1, imm, len: 3 };
      if (sub === 7) return { op: 'alu', alu: 'cmp', d: rm, s: -1, imm, len: 3 };
      unsupported(b);
    }
    unsupported(b);
    return null;
  }

  // 從 start 掃出一個基本區塊：到第一個控制轉移（je／jne／jmp／ret）為止，或到 MAX_BLOCK。
  // 回傳 {start, instrs, end: 'jcc'|'ret'|'limit', fall}；fall 是區塊結束後順序的下一個 eip（limit 時用）。
  function scanBlock(decodeAt, start) {
    const instrs = [];
    let eip = start >>> 0;
    for (let n = 0; n < MAX_BLOCK; n++) {
      const ins = decodeAt(eip);
      ins.eip = eip;
      instrs.push(ins);
      eip = (eip + ins.len) >>> 0;
      if (ins.op === 'jcc') return { start: start >>> 0, instrs, end: 'jcc', fall: eip };
      if (ins.op === 'ret') return { start: start >>> 0, instrs, end: 'ret', fall: eip };
      if (ins.op === 'int') return { start: start >>> 0, instrs, end: 'int', fall: eip };
    }
    return { start: start >>> 0, instrs, end: 'limit', fall: eip };
  }

  // 旗標：ZF SF CF OF。keepCF：inc／dec 不改 CF。
  // add：r = a + b；sub／cmp：r = a - b。CF 與 OF 的公式與 x86 一致。
  function setFlagsJS(S, a, b, r, isSub, keepCF) {
    S[8] = r === 0 ? 1 : 0;
    S[9] = r < 0 ? 1 : 0;
    if (!keepCF) S[10] = isSub ? ((a >>> 0) < (b >>> 0) ? 1 : 0) : ((r >>> 0) < (a >>> 0) ? 1 : 0);
    S[11] = (isSub ? (((a ^ b) & (a ^ r)) < 0) : (((a ^ r) & (b ^ r)) < 0)) ? 1 : 0;
  }

  class X86Cpu {
    // opts: { memBytes (64KiB 的倍數，預設 1MiB), memory (可選：外部給的 WebAssembly.Memory), jit (預設 false), threshold (預設 50) }
    constructor(opts) {
      opts = opts || {};
      const memBytes = opts.memBytes || (1 << 20);
      if (memBytes % 65536 !== 0 || memBytes < 65536 * 2) throw new Error('memBytes must be a multiple of 64KiB (>= 128KiB)');
      this.memBytes = memBytes;
      this.memory = opts.memory || new WebAssembly.Memory({ initial: memBytes / 65536 });
      this.buf = this.memory.buffer;
      this.dv = new DataView(this.buf);
      this.stateBase = memBytes - STATE_BYTES;
      this.S = new Int32Array(this.buf, this.stateBase, 16); // 0..7 暫存器，8..11 旗標，12 = 待處理的中斷向量（0＝無）
      this.jit = !!opts.jit;
      this.threshold = opts.threshold || 50;
      this.dcache = new Map();   // eip → 解碼結果
      this.hits = new Map();     // eip → 直譯時經過的次數
      this.blocks = new Map();   // eip → 編好的 wasm 函式（null 表示這裡翻不了，之後不再試）
      this.stats = { interp: 0, jitCalls: 0, compiled: 0, compileMs: 0, failed: [] };
      this.jitFactory = opts.jitFactory || null; // 測試用：可換成別的翻譯器
      // 中斷（int n）的掛鉤：核心不知道作業系統。onInt(vec, cpu) 回傳 undefined＝照順序往下，回傳數字＝改成那個 eip。
      this.onInt = opts.onInt || null;
    }

    decodeAt(eip) {
      let ins = this.dcache.get(eip);
      if (ins === undefined) { ins = decode(this.dv, eip); this.dcache.set(eip, ins); }
      return ins;
    }

    reg(i) { return this.S[i]; }

    checkAddr(a) {
      if (a >= this.stateBase - 3 || a < 0) throw new RangeError('guest address ' + hex(a) + ' outside guest RAM');
      return a;
    }

    // 直譯執行一條指令，回傳下一個 eip。
    step(eip) {
      const S = this.S;
      const ins = this.decodeAt(eip);
      this.stats.interp++;
      switch (ins.op) {
        case 'int': S[12] = ins.vec; return (eip + ins.len) >>> 0;
        case 'movi': S[ins.d] = ins.imm; return (eip + ins.len) >>> 0;
        case 'movrr': S[ins.d] = S[ins.s]; return (eip + ins.len) >>> 0;
        case 'load': S[ins.d] = this.dv.getInt32(this.checkAddr(S[ins.base] >>> 0), true); return (eip + ins.len) >>> 0;
        case 'store': this.dv.setInt32(this.checkAddr(S[ins.base] >>> 0), S[ins.s], true); return (eip + ins.len) >>> 0;
        case 'alu': {
          const a = S[ins.d];
          const b = ins.imm !== null ? ins.imm : S[ins.s];
          const isSub = ins.alu !== 'add';
          const r = isSub ? (a - b) | 0 : (a + b) | 0;
          setFlagsJS(S, a, b, r, isSub, false);
          if (ins.alu !== 'cmp') S[ins.d] = r;
          return (eip + ins.len) >>> 0;
        }
        case 'incdec': {
          const a = S[ins.d];
          const r = (a + ins.delta) | 0;
          setFlagsJS(S, a, 1, r, ins.delta < 0, true);
          S[ins.d] = r;
          return (eip + ins.len) >>> 0;
        }
        case 'jcc': {
          const taken = ins.cc === 'jmp' ? true : (ins.cc === 'e' ? S[8] !== 0 : S[8] === 0);
          return taken ? ins.target : (eip + ins.len) >>> 0;
        }
        case 'ret': {
          const esp = S[4] >>> 0;
          const v = this.dv.getInt32(this.checkAddr(esp), true) >>> 0;
          S[4] = (esp + 4) | 0;
          return v;
        }
        default: throw new Error('bad decoded op ' + ins.op);
      }
    }

    // 嘗試把 eip 開頭的區塊翻成 wasm；成功放進 this.blocks，失敗記原因。
    tryCompile(eip) {
      const t0 = Date.now();
      try {
        const factory = this.jitFactory;
        if (!factory) throw new Error('no jit factory');
        const fn = factory(this, eip);
        this.blocks.set(eip, fn);
        this.stats.compiled++;
      } catch (e) {
        this.blocks.set(eip, null);
        this.stats.failed.push({ eip: hex(eip), why: String(e && e.message || e) });
      }
      this.stats.compileMs += Date.now() - t0;
    }

    // 執行到 HALT 為止，回傳最後的 eip。
    run(eip) {
      eip = eip >>> 0;
      while (eip !== HALT) {
        const f = this.blocks.get(eip);
        if (f) {
          this.stats.jitCalls++;
          eip = f() >>> 0;
        } else {
          if (f === undefined && this.jit) {
            const n = (this.hits.get(eip) || 0) + 1;
            this.hits.set(eip, n);
            if (n >= this.threshold) { this.tryCompile(eip); continue; }
          }
          eip = this.step(eip);
        }
        if (this.S[12] !== 0) eip = this.trap(eip);
      }
      return eip;
    }

    trap(eip) {
      const vec = this.S[12];
      this.S[12] = 0;
      if (!this.onInt) throw new Error('int ' + hex(vec) + ' with no handler at ' + hex(eip));
      const r = this.onInt(vec, this);
      return r === undefined ? eip : (r >>> 0);
    }
  }

  return { HALT, STATE_BYTES, MAX_BLOCK, decode, scanBlock, setFlagsJS, X86Cpu, hex };
}));
