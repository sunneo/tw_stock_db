// x86 子集（32 位元）：解碼＋直譯器＋基本區塊掃描。這是 L-M2 的原型，不是完整的 x86 模擬器。
// 作業系統無關：中斷（int n）只經 opts.onInt 掛鉤交給外面（Linux ABI 在 linux_abi.js）。
//
// 支援的指令（全部 32 位元運算元）：
//   B8+r imm32            mov r32, imm32
//   40+r / 48+r           inc / dec r32（不改 CF）
//   50+r / 58+r           push / pop r32（pop esp 不支援）
//   01 /r  39 /r          add / cmp r/m32, r32（mod=11）
//   83 /0 /5 /7 ib        add / sub / cmp r/m32, imm8（mod=11）
//   89 /r  8B /r          mov 存取（mod=11，或 mod=00 且 base 不是 ESP／EBP 的 [reg]）
//   70..7F cb             jcc rel8（全部條件，除了 PF 相關的 7A／7B）
//   EB cb                 jmp rel8
//   E8 cd                 call rel32
//   FF /2（mod=11）        call r32（動態目標，B3）
//   C3                    ret
//   CD ib                 int ib（交給 onInt）
// 其他一律丟出 "unsupported"。
//
// 狀態區（客體記憶體最後 64 位元組）：slot 0..7 = EAX ECX EDX EBX ESP EBP ESI EDI；8..11 = ZF SF CF OF（0/1）；12 = 待處理的中斷向量（0＝無）。
// 旗標只實作 ZF SF CF OF（沒有 PF／AF）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.WineX86Subset = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATE_BYTES = 64;
  const CACHE_ENTRIES = 256, CACHE_BYTES = CACHE_ENTRIES * 8;  // 返回快取（B3）：{eip, 表索引} 直接映射，放在狀態區之下
  const HALT = 0xdeadbee0 >>> 0;  // 客體的「返回位址」哨兵：eip 到這裡就停
  const MAX_BLOCK = 256;

  function hex(n) { return '0x' + (n >>> 0).toString(16); }

  // jcc 條件碼（x86 的 0..15 編號）。-1 表示 jmp。10、11（PF）不支援。
  const CC_UNSUPPORTED = new Set([10, 11]);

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
    if (b >= 0x50 && b <= 0x57) return { op: 'push', s: b - 0x50, len: 1 };
    if (b >= 0x58 && b <= 0x5f) {
      if (b - 0x58 === 4) unsupported(b);
      return { op: 'pop', d: b - 0x58, len: 1 };
    }
    if (b >= 0x70 && b <= 0x7f) {
      const cc = b - 0x70;
      if (CC_UNSUPPORTED.has(cc)) unsupported(b);
      const r = i8();
      return { op: 'jcc', cc, target: (eip + 2 + r) >>> 0, len: 2 };
    }
    if (b === 0xeb) { const r = i8(); return { op: 'jcc', cc: -1, target: (eip + 2 + r) >>> 0, len: 2 }; }
    if (b === 0xe8) { const r = i32(); return { op: 'call', target: (eip + 5 + r) >>> 0, len: 5 }; }
    if (b === 0xc3) return { op: 'ret', len: 1 };
    if (b === 0xcd) return { op: 'int', vec: u8(), len: 2 };
    if (b === 0xff) {                       // FF /2 call r/m32（只支援 mod=11 暫存器）
      const m = u8(); const mod = m >> 6, sub = (m >> 3) & 7, rm = m & 7;
      if (mod === 3 && sub === 2) return { op: 'calli', s: rm, len: 2 };
      unsupported(b);
    }
    if (b === 0x01 || b === 0x39 || b === 0x89 || b === 0x8b) {
      const m = u8(); const mod = m >> 6, reg = (m >> 3) & 7, rm = m & 7;
      if (b === 0x01 || b === 0x39) {
        if (mod !== 3) unsupported(b);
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

  // 基本區塊：到第一個控制轉移（jcc、call、ret、int）為止，或到 MAX_BLOCK。
  function scanBlock(decodeAt, start) {
    const instrs = [];
    let eip = start >>> 0;
    for (let n = 0; n < MAX_BLOCK; n++) {
      const ins = decodeAt(eip);
      ins.eip = eip;
      instrs.push(ins);
      eip = (eip + ins.len) >>> 0;
      if (ins.op === 'jcc' || ins.op === 'call' || ins.op === 'calli' || ins.op === 'ret' || ins.op === 'int') {
        return { start: start >>> 0, instrs, end: ins.op, fall: eip };
      }
    }
    return { start: start >>> 0, instrs, end: 'limit', fall: eip };
  }

  // 條件是否成立（cc 同 x86 編號；-1＝無條件）
  function condJS(S, cc) {
    const Z = S[8] !== 0, N = S[9] !== 0, C = S[10] !== 0, O = S[11] !== 0;
    switch (cc) {
      case -1: return true;
      case 0: return O;
      case 1: return !O;
      case 2: return C;
      case 3: return !C;
      case 4: return Z;
      case 5: return !Z;
      case 6: return C || Z;
      case 7: return !(C || Z);
      case 8: return N;
      case 9: return !N;
      case 12: return N !== O;
      case 13: return N === O;
      case 14: return Z || (N !== O);
      case 15: return !(Z || (N !== O));
      default: throw new Error('bad cc ' + cc);
    }
  }

  // 旗標：ZF SF CF OF。keepCF：inc／dec 不改 CF。
  function setFlagsJS(S, a, b, r, isSub, keepCF) {
    S[8] = r === 0 ? 1 : 0;
    S[9] = r < 0 ? 1 : 0;
    if (!keepCF) S[10] = isSub ? ((a >>> 0) < (b >>> 0) ? 1 : 0) : ((r >>> 0) < (a >>> 0) ? 1 : 0);
    S[11] = (isSub ? (((a ^ b) & (a ^ r)) < 0) : (((a ^ r) & (b ^ r)) < 0)) ? 1 : 0;
  }

  class X86Cpu {
    // opts: { memBytes（預設 1MiB）, memory, jit（預設 false）, threshold（預設 50）, jitFactory, onInt }
    constructor(opts) {
      opts = opts || {};
      const memBytes = opts.memBytes || (1 << 20);
      if (memBytes % 65536 !== 0 || memBytes < 65536 * 2) throw new Error('memBytes must be a multiple of 64KiB (>= 128KiB)');
      this.memBytes = memBytes;
      this.memory = opts.memory || new WebAssembly.Memory({ initial: memBytes / 65536 });
      this.buf = this.memory.buffer;
      this.dv = new DataView(this.buf);
      this.stateBase = memBytes - STATE_BYTES;
      this.cacheBase = this.stateBase - CACHE_BYTES;   // 客體位址不得進入 [cacheBase, memBytes)
      this.S = new Int32Array(this.buf, this.stateBase, 16);
      this.jit = !!opts.jit;
      this.threshold = opts.threshold || 50;
      this.dcache = new Map();
      this.hits = new Map();
      this.blocks = new Map();   // eip → 編好的 wasm 函式（null＝翻不了）
      this.stats = { interp: 0, jitCalls: 0, compiled: 0, compileMs: 0, failed: [] };
      this.jitFactory = opts.jitFactory || null;
      this.onInt = opts.onInt || null;
      // 串接表（B1）：所有編好的區塊共用一張 funcref 表；eip → 索引在 slotIdx。未編好的索引為 null。
      this.table = (this.jit && opts.chain !== false) ? new WebAssembly.Table({ element: 'anyfunc', initial: 64 }) : null;
      this.slotIdx = new Map();
      // 返回快取（B3）：[cacheBase + 8*(eip&255)] = eip，[+4] = 表索引；0xffffffff 表示空。
      for (let i = 0; i < CACHE_ENTRIES; i++) this.dv.setUint32(this.cacheBase + i * 8, 0xffffffff, true);
    }

    // 取得 eip 對應的表索引；表不夠大就長大（只長不縮）。
    slotOf(eip) {
      let idx = this.slotIdx.get(eip);
      if (idx === undefined) {
        idx = this.slotIdx.size;
        this.slotIdx.set(eip, idx);
        if (idx >= this.table.length) this.table.grow(Math.max(64, idx + 1 - this.table.length));
      }
      return idx;
    }

    setSlot(eip, fn) {
      const idx = this.slotOf(eip);
      this.table.set(idx, fn);
      // 發佈到返回快取（同一個位置後來的會覆蓋；未命中就回分派器，結果仍正確）
      const e = this.cacheBase + ((eip >>> 0) & (CACHE_ENTRIES - 1)) * 8;
      this.dv.setUint32(e, eip >>> 0, true);
      this.dv.setInt32(e + 4, idx, true);
    }

    decodeAt(eip) {
      let ins = this.dcache.get(eip);
      if (ins === undefined) { ins = decode(this.dv, eip); this.dcache.set(eip, ins); }
      return ins;
    }

    checkAddr(a) {
      if (a >= this.cacheBase - 3 || a < 0) throw new RangeError('guest address ' + hex(a) + ' outside guest RAM');
      return a;
    }

    push32(v) {
      const S = this.S;
      const sp = (S[4] - 4) | 0;
      this.dv.setInt32(this.checkAddr(sp >>> 0), v, true);
      S[4] = sp;
    }

    // 直譯執行一條指令，回傳下一個 eip。
    step(eip) {
      const S = this.S;
      const ins = this.decodeAt(eip);
      this.stats.interp++;
      const next = (eip + ins.len) >>> 0;
      switch (ins.op) {
        case 'int': S[12] = ins.vec; return next;
        case 'movi': S[ins.d] = ins.imm; return next;
        case 'movrr': S[ins.d] = S[ins.s]; return next;
        case 'load': S[ins.d] = this.dv.getInt32(this.checkAddr(S[ins.base] >>> 0), true); return next;
        case 'store': this.dv.setInt32(this.checkAddr(S[ins.base] >>> 0), S[ins.s], true); return next;
        case 'push': this.push32(S[ins.s]); return next;
        case 'pop': {
          const sp = S[4] >>> 0;
          S[ins.d] = this.dv.getInt32(this.checkAddr(sp), true);
          S[4] = (sp + 4) | 0;
          return next;
        }
        case 'alu': {
          const a = S[ins.d];
          const b = ins.imm !== null ? ins.imm : S[ins.s];
          const isSub = ins.alu !== 'add';
          const r = isSub ? (a - b) | 0 : (a + b) | 0;
          setFlagsJS(S, a, b, r, isSub, false);
          if (ins.alu !== 'cmp') S[ins.d] = r;
          return next;
        }
        case 'incdec': {
          const a = S[ins.d];
          const r = (a + ins.delta) | 0;
          setFlagsJS(S, a, 1, r, ins.delta < 0, true);
          S[ins.d] = r;
          return next;
        }
        case 'jcc': return condJS(S, ins.cc) ? ins.target : next;
        case 'call': this.push32(next | 0); return ins.target;
        case 'calli': { const t = S[ins.s] >>> 0; this.push32(next | 0); return t; }   // 先讀目標再壓返回位址
        case 'ret': {
          const sp = S[4] >>> 0;
          const v = this.dv.getInt32(this.checkAddr(sp), true) >>> 0;
          S[4] = (sp + 4) | 0;
          return v;
        }
        default: throw new Error('bad decoded op ' + ins.op);
      }
    }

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
      this.S[13] = 0;   // 串接深度（slot 13）：每次執行從 0 開始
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

  return { HALT, STATE_BYTES, MAX_BLOCK, decode, scanBlock, condJS, setFlagsJS, X86Cpu, hex };
}));
