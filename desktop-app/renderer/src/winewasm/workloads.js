// L-M2 的三種負載：機器碼（自己組，不用工具鏈）＋等價 JS 參考＋等價 C（給原生對照用）。
//   W1 sum     ：整數迴圈（加、減、比較、分支）
//   W2 mem     ：記憶體讀寫（K 輪，每輪寫入 N 個 int、再讀回加總）
//   W3 fib     ：遞迴呼叫（call／ret／push／pop、分支，fib(n)）
// 三支都包在同一個序言：push ebx／edi，結尾 pop 後 ret（符合 cdecl，原生執行時可直接當 C 函式呼叫）。
// 資料區的絕對位址用 D 佔位（imm32）；記錄 patch 位移，原生執行時換成真實緩衝區位址。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.WineWorkloads = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const REG = { eax: 0, ecx: 1, edx: 2, ebx: 3, esp: 4, ebp: 5, esi: 6, edi: 7 };
  const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

  // 極簡組譯器：標籤、rel8／rel32 修補、imm32 佔位（回傳 patch 位移）。
  class Asm {
    constructor(base) {
      this.base = base >>> 0;
      this.bytes = [];
      this.labels = {};
      this.fix = [];        // {at, label, size, end}
      this.patches = [];    // 需要被替換成資料位址的 imm32 位移
    }
    here() { return this.base + this.bytes.length; }
    label(name) { this.labels[name] = this.here(); }
    put(...xs) { for (const x of xs) this.bytes.push(x & 255); }
    movi(r, imm) {                       // B8+r imm32；imm 可為字串 'D'（資料位址佔位）
      this.put(0xb8 + REG[r]);
      if (imm === 'D') { this.patches.push(this.bytes.length); this.put(0, 0, 0, 0); }
      else this.bytes.push(...u32(imm));
    }
    push(r) { this.put(0x50 + REG[r]); }
    pop(r) { this.put(0x58 + REG[r]); }
    addrr(d, s) { this.put(0x01, 0xc0 | (REG[s] << 3) | REG[d]); }      // add d, s
    subri8(r, i) { this.put(0x83, 0xe8 | REG[r], i); }                  // sub r, imm8
    addri8(r, i) { this.put(0x83, 0xc0 | REG[r], i); }                  // add r, imm8
    cmpri8(r, i) { this.put(0x83, 0xf8 | REG[r], i); }                  // cmp r, imm8
    dec(r) { this.put(0x48 + REG[r]); }
    movrr(d, s) { this.put(0x89, 0xc0 | (REG[s] << 3) | REG[d]); }     // mov d, s
    store(base, s) { this.put(0x89, (REG[s] << 3) | REG[base]); }       // mov [base], s
    load(d, base) { this.put(0x8b, (REG[d] << 3) | REG[base]); }        // mov d, [base]
    ret() { this.put(0xc3); }
    jcc8(cc, label) {                    // 70+cc rel8；cc=-1 表示 jmp（EB）
      if (cc < 0) this.put(0xeb); else this.put(0x70 + cc);
      this.fix.push({ at: this.bytes.length, label, size: 1, end: this.here() + 1 });
      this.put(0);
    }
    call(label) {                        // E8 rel32
      this.put(0xe8);
      this.fix.push({ at: this.bytes.length, label, size: 4, end: this.here() + 4 });
      this.put(0, 0, 0, 0);
    }
    finish() {
      for (const f of this.fix) {
        const tgt = this.labels[f.label];
        if (tgt === undefined) throw new Error('undefined label ' + f.label);
        const rel = (tgt - f.end) | 0;
        if (f.size === 1) {
          if (rel < -128 || rel > 127) throw new Error('rel8 out of range for ' + f.label);
          this.bytes[f.at] = rel & 255;
        } else {
          const v = u32(rel);
          for (let i = 0; i < 4; i++) this.bytes[f.at + i] = v[i];
        }
      }
      return { bytes: Uint8Array.from(this.bytes), patches: this.patches };
    }
  }

  const CC = { jl: 12, jge: 13, jle: 14, jg: 15, jne: 5, je: 4, jb: 2, jae: 3 };
  const PROLOGUE = (a) => { a.push('ebx'); a.push('edi'); };
  const EPILOGUE = (a) => { a.pop('edi'); a.pop('ebx'); a.ret(); };

  // W1：sum(N) = N + (N-1) + … + 1（mod 2^32）
  function buildSum(base, N) {
    const a = new Asm(base);
    PROLOGUE(a);
    a.movi('eax', 0);
    a.movi('ecx', N);
    a.label('loop');
    a.addrr('eax', 'ecx');
    a.dec('ecx');
    a.cmpri8('ecx', 0);
    a.jcc8(CC.jne, 'loop');
    EPILOGUE(a);
    return a.finish();
  }

  // W2：K 輪；每輪 p1 寫 [D+4i]=N-i，p2 讀回加總到 eax。
  function buildMem(base, N, K) {
    const a = new Asm(base);
    PROLOGUE(a);
    a.movi('eax', 0);
    a.movi('edi', K);
    a.label('outer');
    a.movi('ebx', 'D');
    a.movi('ecx', N);
    a.label('p1');
    a.store('ebx', 'ecx');
    a.addri8('ebx', 4);
    a.dec('ecx');
    a.jcc8(CC.jne, 'p1');
    a.movi('ebx', 'D');
    a.movi('ecx', N);
    a.label('p2');
    a.load('edx', 'ebx');
    a.addrr('eax', 'edx');
    a.addri8('ebx', 4);
    a.dec('ecx');
    a.jcc8(CC.jne, 'p2');
    a.dec('edi');
    a.jcc8(CC.jne, 'outer');
    EPILOGUE(a);
    return a.finish();
  }

  // W3：fib(n) 遞迴（n<2 回 n）。入口 eax＝n。
  function buildFib(base, n) {
    const a = new Asm(base);
    PROLOGUE(a);
    a.movi('eax', n);
    a.call('fib');
    EPILOGUE(a);
    a.label('fib');
    a.cmpri8('eax', 2);
    a.jcc8(CC.jl, 'base');
    a.push('ebx');
    a.push('eax');
    a.subri8('eax', 1);
    a.call('fib');
    a.movrr('ebx', 'eax');
    a.pop('eax');
    a.subri8('eax', 2);
    a.call('fib');
    a.addrr('eax', 'ebx');
    a.pop('ebx');
    a.ret();
    a.label('base');
    a.ret();
    return a.finish();
  }

  // 參考實作（等價 JS，做同樣的工作）
  function refSum(N) {
    let eax = 0, ecx = N | 0;
    do { eax = (eax + ecx) | 0; ecx = (ecx - 1) | 0; } while (ecx !== 0);
    return eax;
  }
  function refMem(N, K) {
    const mem = new Int32Array(N);
    let eax = 0;
    for (let k = 0; k < K; k++) {
      for (let i = 0; i < N; i++) mem[i] = (N - i) | 0;
      for (let i = 0; i < N; i++) eax = (eax + mem[i]) | 0;
    }
    return eax;
  }
  function refFib(n) { return n < 2 ? n : (refFib(n - 1) + refFib(n - 2)) | 0; }

  // 固定的參數（W1、W2、W3 都用這一組；測試可用小參數）
  const SIZES = {
    bench: { sum: { N: 2000000 }, mem: { N: 4096, K: 50 }, fib: { n: 22 } },
    test: { sum: { N: 1000 }, mem: { N: 64, K: 3 }, fib: { n: 10 } },
  };

  // 回傳三個負載：{name, build(base) → {bytes, patches}, expect, jsRun(), cArgs}
  function makeWorkloads(size) {
    const S = SIZES[size || 'bench'];
    return [
      {
        name: 'sum', params: S.sum,
        build: (base) => buildSum(base, S.sum.N),
        expect: refSum(S.sum.N),
        jsRun: () => refSum(S.sum.N),
        cArgs: [S.sum.N],
      },
      {
        name: 'mem', params: S.mem,
        build: (base) => buildMem(base, S.mem.N, S.mem.K),
        expect: refMem(S.mem.N, S.mem.K),
        jsRun: () => refMem(S.mem.N, S.mem.K),
        cArgs: [S.mem.N, S.mem.K],
        usesData: true,
      },
      {
        name: 'fib', params: S.fib,
        build: (base) => buildFib(base, S.fib.n),
        expect: refFib(S.fib.n),
        jsRun: () => refFib(S.fib.n),
        cArgs: [S.fib.n],
      },
    ];
  }

  return { Asm, buildSum, buildMem, buildFib, refSum, refMem, refFib, makeWorkloads, SIZES, REG };
}));
