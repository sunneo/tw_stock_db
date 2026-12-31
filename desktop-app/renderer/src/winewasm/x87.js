// x87 浮點單元（32 位元保護模式）：軟體實作，給直譯器（x86_subset.js）使用；JIT 以直譯器逃脫執行（同一份語意）。
//
// 數值：每個暫存器是 80 位元擴展精度的位元樣式 {se（符號＋15 位元指數）, m（64 位元有效數，bit63 為整數位）}。
// 運算用 BigInt 精確計算，再只捨入一次：加、減、乘、除、開方、餘數都是精確的。
// 捨入：RC（0 最近偶數、1 向下、2 向上、3 向零）。精度控制 PC（24／53／64 位元有效數）只影響
// add、sub、mul、div、sqrt 的結果；載入與儲存的格式轉換用目標格式本身的精度。
// 次常態（denormal）：80 位元的最小 LSB 固定為 2^-16445，不受 PC 影響（見 PLAN 的假設）。
//
// 狀態（cpu.fpu）：cw（控制字）、sw（狀態字，TOP 在 bit 11..13）、tw（標籤字，每個實體暫存器 2 位元）、
// regs（8 個實體暫存器，每個 {se, m}）、fip／fdp（環境用，未模擬真正的指令指標）。ST(i) ＝ regs[(top+i)&7]。
//
// 超越函數用 400 位元定點算（另有雙倍長度快速路徑，結果逐位元相同）。
// 遇到會丟出 unsupported 錯誤（不是靜默錯誤）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.WineX87 = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SW_IE = 1, SW_DE = 2, SW_ZE = 4, SW_OE = 8, SW_UE = 16, SW_PE = 32, SW_SF = 64, SW_ES = 128;
  const SW_C0 = 0x100, SW_C1 = 0x200, SW_C2 = 0x400, SW_C3 = 0x4000;
  const CW_DEFAULT = 0x037f;   // 全部例外遮罩、擴展精度、最近偶數
  const TAG_VALID = 0, TAG_ZERO = 1, TAG_SPECIAL = 2, TAG_EMPTY = 3;
  const NEED_R = 1, NEED_W = 2;   // 與 x86_subset.js 的 NEED_R／NEED_W 同值

  // ---------- BigInt 工具 ----------
  function bitlen(n) { return n === 0n ? 0 : n.toString(2).length; }
  function isqrt(n) {   // floor(sqrt(n))，n ≥ 0
    if (n < 2n) return n;
    // 從大於平方根的起點做牛頓法（序列單調遞減，收斂到 floor(sqrt(n))）；不可用 Number 起點再線性修正（大數會掃描數十億次）
    let x = 1n << BigInt((bitlen(n) >> 1) + 1);
    for (;;) { const y = (x + n / x) >> 1n; if (y >= x) break; x = y; }
    return x;
  }

  // ---------- 內部數值 ----------
  // {k: 'f'（有限，值 ＝ sig × 2^e）| 'i'（無窮）| 'n'（NaN）, neg, sig, e, snan, pay}
  function dec80(se, m) {
    const neg = (se & 0x8000) !== 0, ex = se & 0x7fff;
    if (ex === 0x7fff) {
      if ((m & 0x7fffffffffffffffn) === 0n) return { k: 'i', neg };
      return { k: 'n', neg, snan: (m & 0x4000000000000000n) === 0n, pay: m };
    }
    if (ex === 0) return m === 0n ? { k: 'f', neg, sig: 0n, e: 0 } : { k: 'f', neg, sig: m, e: -16445, dn: true };
    if ((m >> 63n) === 0n) return { k: 'n', neg: true, snan: true, pay: 0n };   // unnormal＝無效運算元：視同 SNaN，運算輸出不定數並設 IE
    return { k: 'f', neg, sig: m, e: ex - 16383 - 63 };
  }
  function dec32(bits) {
    const neg = (bits >>> 31) !== 0, ex = (bits >>> 23) & 0xff, fr = bits & 0x7fffff;
    if (ex === 0xff) return fr === 0 ? { k: 'i', neg } : { k: 'n', neg, snan: (fr & 0x400000) === 0, pay: BigInt(fr) << 40n };
    if (ex === 0) return fr === 0 ? { k: 'f', neg, sig: 0n, e: 0 } : { k: 'f', neg, sig: BigInt(fr), e: -149 };
    return { k: 'f', neg, sig: BigInt(fr | 0x800000), e: ex - 150 };
  }
  function dec64(hi, lo) {
    const neg = (hi >>> 31) !== 0, ex = (hi >>> 20) & 0x7ff;
    const fr = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo >>> 0);
    if (ex === 0x7ff) return fr === 0n ? { k: 'i', neg } : { k: 'n', neg, snan: (fr & (1n << 51n)) === 0n, pay: (fr << 11n) | (1n << 63n) };
    if (ex === 0) return fr === 0n ? { k: 'f', neg, sig: 0n, e: 0 } : { k: 'f', neg, sig: fr, e: -1074 };
    return { k: 'f', neg, sig: fr | (1n << 52n), e: ex - 1075 };
  }
  const DEF_NAN = { se: 0xffff, m: 0xc000000000000000n };   // 不定數（負的 QNaN）
  const INF80 = (neg) => ({ se: (neg ? 0x8000 : 0) | 0x7fff, m: 0x8000000000000000n });
  const ZERO80 = (neg) => ({ se: neg ? 0x8000 : 0, m: 0n });

  // ---------- 捨入核心 ----------
  // 值 ＝ sig × 2^e（另加 sticky：sig 之下還有非零位元）。p：有效數位元數；minE：最小常態的最高位指數；
  // minLSB：次常態的最小 LSB 指數。回傳 {keep, lsbExp, inexact}：keep × 2^lsbExp 即捨入結果。
  function roundCore(neg, sig, e, sticky, p, minE, minLSB, rc) {
    const L = bitlen(sig);
    const E = e + L - 1;
    const pe = E < minE ? E - minLSB + 1 : p;
    const shift = L - pe;
    let keep, rem = 0n, half = 0n;
    if (shift > 0) {
      const sh = BigInt(shift);
      keep = sig >> sh;
      rem = sig & ((1n << sh) - 1n);
      half = 1n << (sh - 1n);
    } else {
      keep = sig << BigInt(-shift);
    }
    const inexact = rem !== 0n || sticky;
    let up = false;
    if (inexact) {
      if (rc === 0) up = rem > half || (rem === half && (sticky || (keep & 1n) === 1n));
      else if (rc === 1) up = neg;
      else if (rc === 2) up = !neg;
    }
    if (up) keep += 1n;
    return { keep, lsbExp: e + shift, inexact, up };
  }
  // 80 位元編碼（keep × 2^lsbExp）；溢位依 RC 決定無窮或最大有限值。
  function encode80(neg, keep, lsbExp, rc, inexact, up, p = 64) {
    const fl = { ov: false, un: false, pe: inexact, up: !!up };
    if (keep === 0n) { fl.un = inexact; return { r: ZERO80(neg), flags: fl }; }
    const bl = bitlen(keep);
    const E = lsbExp + bl - 1;
    if (E > 16383) {
      fl.ov = true; fl.pe = true;
      const toInf = rc === 0 || (rc === 1 && neg) || (rc === 2 && !neg);
      fl.up = toInf;   // 溢位成無窮＝量值增加（C1）；溢位成最大有限值＝未增加
      return { r: toInf ? INF80(neg) : { se: (neg ? 0x8000 : 0) | 0x7ffe, m: ((1n << BigInt(p)) - 1n) << BigInt(64 - p) }, flags: fl };   // 最大有限值（截成 p 位）
    }
    if (E < -16382) {   // 次常態：指數欄 0，m ＝ keep × 2^(lsbExp+16445)
      fl.un = inexact;
      return { r: { se: neg ? 0x8000 : 0, m: keep << BigInt(lsbExp + 16445) }, flags: fl };
    }
    return { r: { se: (neg ? 0x8000 : 0) | (E + 16383), m: keep << BigInt(64 - bl) }, flags: fl };
  }
  // 80 位元運算的結果：以 p 位元精度捨入後編碼
  function packF(neg, sig, e, sticky, p, rc) {
    if (sig === 0n) return { r: ZERO80(neg), flags: { pe: sticky } };
    // 次常態的最小 LSB 隨精度控制縮小：2^(-16382 - p + 1)（p＝64 時即 2^-16445）
    const c = roundCore(neg, sig, e, sticky, p, -16382, -16381 - p, rc);
    return encode80(neg, c.keep, c.lsbExp, rc, c.inexact, c.up, p);
  }

  // ---------- 運算（輸入、輸出都是內部數值／80 位元；回傳 {r, flags}） ----------
  function nanOut(a, b) {
    const n = a.k === 'n' ? a : b;
    const ie = (a.k === 'n' && a.snan) || (b.k === 'n' && b.snan);
    return { r: { se: (n.neg ? 0x8000 : 0) | 0x7fff, m: (n.pay | (1n << 63n) | (1n << 62n)) & 0xffffffffffffffffn }, flags: { ie } };
  }
  function addOp(a, b, p, rc) {
    if (a.k === 'n' || b.k === 'n') return nanOut(a, b);
    if (a.k === 'i' || b.k === 'i') {
      if (a.k === 'i' && b.k === 'i' && a.neg !== b.neg) return { r: DEF_NAN, flags: { ie: true } };
      return { r: INF80(a.k === 'i' ? a.neg : b.neg), flags: {} };
    }
    if (a.sig === 0n && b.sig === 0n) return { r: ZERO80(a.neg === b.neg ? a.neg : rc === 1), flags: {} };
    if (a.sig === 0n) return packF(b.neg, b.sig, b.e, false, p, rc);
    if (b.sig === 0n) return packF(a.neg, a.sig, a.e, false, p, rc);
    const emin = Math.min(a.e, b.e);
    const s = (a.neg ? -1n : 1n) * (a.sig << BigInt(a.e - emin)) + (b.neg ? -1n : 1n) * (b.sig << BigInt(b.e - emin));
    if (s === 0n) return { r: ZERO80(rc === 1), flags: {} };
    return packF(s < 0n, s < 0n ? -s : s, emin, false, p, rc);
  }
  function negate(x) { return x.k === 'n' ? x : Object.assign({}, x, { neg: !x.neg }); }
  function subOp(a, b, p, rc) { return addOp(a, negate(b), p, rc); }
  function mulOp(a, b, p, rc) {
    if (a.k === 'n' || b.k === 'n') return nanOut(a, b);
    const neg = a.neg !== b.neg;
    if (a.k === 'i' || b.k === 'i') {
      if ((a.k === 'f' && a.sig === 0n) || (b.k === 'f' && b.sig === 0n)) return { r: DEF_NAN, flags: { ie: true } };
      return { r: INF80(neg), flags: {} };
    }
    if (a.sig === 0n || b.sig === 0n) return { r: ZERO80(neg), flags: {} };
    return packF(neg, a.sig * b.sig, a.e + b.e, false, p, rc);
  }
  function divOp(a, b, p, rc) {
    if (a.k === 'n' || b.k === 'n') return nanOut(a, b);
    const neg = a.neg !== b.neg;
    if (a.k === 'i') return b.k === 'i' ? { r: DEF_NAN, flags: { ie: true } } : { r: INF80(neg), flags: {} };
    if (b.k === 'i') return { r: ZERO80(neg), flags: {} };
    if (b.sig === 0n) {
      if (a.sig === 0n) return { r: DEF_NAN, flags: { ie: true } };
      return { r: INF80(neg), flags: { ze: true } };
    }
    if (a.sig === 0n) return { r: ZERO80(neg), flags: {} };
    const k = Math.max(0, 70 + bitlen(b.sig) - bitlen(a.sig));
    const num = a.sig << BigInt(k);
    const q = num / b.sig, rem = num % b.sig;
    return packF(neg, q, a.e - b.e - k, rem !== 0n, p, rc);
  }
  function divrOp(a, b, p, rc) { return divOp(b, a, p, rc); }
  function sqrtOp(a, p, rc) {
    if (a.k === 'n') return nanOut(a, a);
    if (a.k === 'i') return a.neg ? { r: DEF_NAN, flags: { ie: true } } : { r: INF80(false), flags: {} };
    if (a.sig === 0n) return { r: ZERO80(a.neg), flags: {} };
    if (a.neg) return { r: DEF_NAN, flags: { ie: true } };
    let sig = a.sig, e = a.e;
    if (e & 1) { sig <<= 1n; e -= 1; }
    const kk = 68;
    const big = sig << BigInt(2 * kk);
    const r = isqrt(big);
    return packF(false, r, (e - 2 * kk) / 2, r * r !== big, p, rc);
  }
  // 有序比較：'gt' | 'lt' | 'eq' | 'un'
  function ordVal(x) {   // 精確的整數刻度（無窮以極大值代表）
    if (x.k === 'i') return x.neg ? -(1n << 40000n) : (1n << 40000n);
    if (x.sig === 0n) return 0n;
    const v = x.sig << BigInt(x.e + 16600);
    return x.neg ? -v : v;
  }
  function cmp(a, b) {
    if (a.k === 'n' || b.k === 'n') return 'un';
    const va = ordVal(a), vb = ordVal(b);
    if (va === vb) return 'eq';
    return va > vb ? 'gt' : 'lt';
  }
  // 以 rc 把有限值捨入成整數（BigInt，有號）
  function roundToInt(x, rc) {
    if (x.sig === 0n) return 0n;
    if (x.e >= 0) return (x.neg ? -1n : 1n) * (x.sig << BigInt(x.e));
    const sh = BigInt(-x.e);
    const keep = x.sig >> sh;
    const rem = x.sig & ((1n << sh) - 1n);
    const half = 1n << (sh - 1n);
    let up = false;
    if (rem !== 0n) {
      if (rc === 0) up = rem > half || (rem === half && (keep & 1n) === 1n);
      else if (rc === 1) up = x.neg;
      else if (rc === 2) up = !x.neg;
    }
    const m = keep + (up ? 1n : 0n);
    return x.neg ? -m : m;
  }
  // 整數 ↔ 80 位元（精確）
  function fromBigInt(v) {
    if (v === 0n) return { se: 0, m: 0n };
    const neg = v < 0n, a = neg ? -v : v;
    return packF(neg, a, 0, false, 64, 0).r;
  }

  // ---------- 浮點格式轉換（數值 → 位元；依目標格式的精度捨入） ----------
  function encFloat(x, p, minE, maxE, minLSB, rc, fl, o) {
    if (x.k === 'n') return o.nan(x);
    if (x.k === 'i') return o.inf(x.neg);
    if (x.sig === 0n) return o.zero(x.neg);
    const c = roundCore(x.neg, x.sig, x.e, false, p, minE, minLSB, rc);
    if (c.inexact) fl.pe = true;
    if (c.keep === 0n) { if (c.inexact) fl.ue = true; return o.zero(x.neg); }
    const bl = bitlen(c.keep);
    const E = c.lsbExp + bl - 1;
    if (E > maxE) {
      fl.oe = true; fl.pe = true;
      const toInf = rc === 0 || (rc === 1 && x.neg) || (rc === 2 && !x.neg);
      return toInf ? o.inf(x.neg) : o.max(x.neg);
    }
    if (E < minE) { if (c.inexact) fl.ue = true; return o.denorm(x.neg, c.keep, c.lsbExp - minLSB); }
    return o.norm(x.neg, c.keep, E, bl);
  }
  // 單精度：回傳 32 位元無號整數
  function toF32(x, rc, fl) {
    return encFloat(x, 24, -126, 127, -149, rc, fl, {
      nan: (n) => ((n.neg ? 0x80000000 : 0) | 0x7fc00000 | (Number((n.pay >> 40n) & 0x3fffffn))) >>> 0,
      inf: (neg) => ((neg ? 0x80000000 : 0) | 0x7f800000) >>> 0,
      zero: (neg) => (neg ? 0x80000000 : 0) >>> 0,
      max: (neg) => ((neg ? 0x80000000 : 0) | 0x7f7fffff) >>> 0,
      denorm: (neg, keep, sh) => ((neg ? 0x80000000 : 0) | Number(keep << BigInt(sh))) >>> 0,
      norm: (neg, keep, E, bl) => ((neg ? 0x80000000 : 0) | ((E + 127) << 23) | Number((keep << BigInt(24 - bl)) & 0x7fffffn)) >>> 0,
    });
  }
  // 倍精度：回傳 {hi, lo}（都是無號 32 位元）
  function toF64(x, rc, fl) {
    return encFloat(x, 53, -1022, 1023, -1074, rc, fl, {
      nan: (n) => ({ hi: ((n.neg ? 0x80000000 : 0) | 0x7ff80000 | Number((n.pay >> 43n) & 0x7ffffn)) >>> 0, lo: 0 }),
      inf: (neg) => ({ hi: ((neg ? 0x80000000 : 0) | 0x7ff00000) >>> 0, lo: 0 }),
      zero: (neg) => ({ hi: (neg ? 0x80000000 : 0) >>> 0, lo: 0 }),
      max: (neg) => ({ hi: ((neg ? 0x80000000 : 0) | 0x7fefffff) >>> 0, lo: 0xffffffff }),
      denorm: (neg, keep, sh) => { const v = keep << BigInt(sh); return { hi: ((neg ? 0x80000000 : 0) | Number(v >> 32n)) >>> 0, lo: Number(v & 0xffffffffn) }; },
      norm: (neg, keep, E, bl) => {
        const f = (keep << BigInt(53 - bl)) & ((1n << 52n) - 1n);
        return { hi: ((neg ? 0x80000000 : 0) | ((E + 1023) << 20) | Number(f >> 32n)) >>> 0, lo: Number(f & 0xffffffffn) };
      },
    });
  }

  // ---------- 狀態 ----------
  function newState() {
    return { cw: CW_DEFAULT, sw: 0, tw: 0xffff, regs: [0, 1, 2, 3, 4, 5, 6, 7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
  }
  function tagOf(se, m) {
    const ex = se & 0x7fff;
    if (ex === 0x7fff) return TAG_SPECIAL;
    if (ex === 0) return m === 0n ? TAG_ZERO : TAG_SPECIAL;
    if ((m >> 63n) === 0n) return TAG_SPECIAL;
    return TAG_VALID;
  }
  function top(f) { return (f.sw >> 11) & 7; }
  function phys(f, i) { return (top(f) + i) & 7; }
  function setTag(f, p, se, m) { f.tw = (f.tw & ~(3 << (2 * p))) | (tagOf(se, m) << (2 * p)); }
  function setRaw(f, p, r) { f.regs[p] = { se: r.se, m: r.m }; setTag(f, p, r.se, r.m); }
  // §2.111：暫存器可帶 mant24 快取（24 位元精確有效數；0＝零、-1＝非精確、undefined＝未知）
  // 與 mStale（m 待由 mant24 物化）。慢路徑讀 m 前先 matReg，熱路徑完全不碰 BigInt。
  function matReg(r) { if (r.mStale) { r.m = BigInt(r.mant24) << 40n; r.mStale = false; } }
  function getRaw(f, i) { const r = f.regs[phys(f, i)]; matReg(r); return { se: r.se, m: r.m }; }
  // 讀 ST(i) 為內部數值；空的暫存器（堆疊下溢）回傳不定數並設 IE＋SF
  function getST(f, i) {
    const p = phys(f, i);
    if (((f.tw >> (2 * p)) & 3) === TAG_EMPTY) { f.sw |= SW_IE | SW_SF; return dec80(DEF_NAN.se, DEF_NAN.m); }
    const r = f.regs[p];
    matReg(r);
    return dec80(r.se, r.m);
  }
  function putST(f, i, r) { setRaw(f, phys(f, i), r); }
  function push(f, r) { f.sw = (f.sw & ~0x3800) | (((top(f) + 7) & 7) << 11); setRaw(f, top(f), r); }
  function pop(f) { const p = top(f); f.tw |= (TAG_EMPTY << (2 * p)); f.sw = (f.sw & ~0x3800) | (((p + 1) & 7) << 11); }
  // 記錄例外；回傳「有未遮罩的例外」（上層要丟 SIGFPE）
  function raise(f, fl) {
    if ('up' in fl) f.sw = (f.sw & ~SW_C1) | (fl.up ? SW_C1 : 0);   // 捨入進位 → C1
    let bits = 0;
    if (fl.ie) bits |= SW_IE;
    if (fl.de) bits |= SW_DE;
    if (fl.ze) bits |= SW_ZE;
    if (fl.oe || fl.ov) bits |= SW_OE;
    if (fl.ue || fl.un) bits |= SW_UE;
    if (fl.pe) bits |= SW_PE;
    f.sw |= bits;
    const unmasked = bits & ~f.cw & 0x3f;
    if (unmasked) f.sw |= SW_ES;
    return unmasked !== 0;
  }
  function precBits(cw) { const pc = (cw >> 8) & 3; return pc === 0 ? 24 : pc === 2 ? 53 : 64; }
  function rcOf(cw) { return (cw >> 10) & 3; }

  // ---------- 指令執行 ----------
  // ins：{ b（0xd8..0xdf）, reg（ModRM 的 reg 欄）, mem（記憶體運算元描述或 null）, sti（暫存器形式的 r/m 欄） }
  // 回傳 next；未遮罩例外時呼叫 mkSig(msg) 取得要丟出的 GuestSignal（SIGFPE）。
  const CONST = {
    0xe8: { se: 0x3fff, m: 0x8000000000000000n },           // fld1
    0xe9: { se: 0x4000, m: 0xd49a784bcd1b8afen },           // fldl2t
    0xea: { se: 0x3fff, m: 0xb8aa3b295c17f0bcn },           // fldl2e
    0xeb: { se: 0x4000, m: 0xc90fdaa22168c235n },           // fldpi
    0xec: { se: 0x3ffd, m: 0x9a209a84fbcff799n },           // fldlg2
    0xed: { se: 0x3ffe, m: 0xb17217f7d1cf79acn },           // fldln2
    0xee: { se: 0, m: 0n },                                  // fldz
  };
  // 算術表：fn(a, b)，a、b 為內部數值。0 add，1 mul，4 sub（a−b），5 subr（b−a），6 div（a/b），7 divr（b/a）
  const ARITH = { 0: addOp, 1: mulOp, 4: subOp, 5: (a, b, p, rc) => subOp(b, a, p, rc), 6: divOp, 7: divrOp };
  // DC／DE 暫存器形式（ST(i) ← ST(i) op ST(0)）的 reg 與 ARITH 鍵的對應（SDM 的 FSUBR 與 FSUB 互換）
  const ARITH_DC = { 0: 0, 1: 1, 4: 5, 5: 4, 6: 7, 7: 6 };

  function setFlagsFromRel(S, rel) {   // fcomi／fucomi：ZF、CF（PF 未模擬）
    S[8] = rel === 'eq' || rel === 'un' ? 1 : 0;
    S[10] = rel === 'lt' || rel === 'un' ? 1 : 0;
    S[9] = 0; S[11] = 0;
    S[18] = rel === 'un' ? 1 : 0;   // PF＝無序（fcomi、fucomi 的 unordered 設 ZF PF CF）
  }
  function setCC(f, rel) {   // fcom 系：C3 C2 C0
    f.sw &= ~(SW_C0 | SW_C2 | SW_C3);
    if (rel === 'lt') f.sw |= SW_C0;
    else if (rel === 'eq') f.sw |= SW_C3;
    else if (rel === 'un') f.sw |= SW_C0 | SW_C2 | SW_C3;
  }
  // fcom／fucom：無效例外（fcom：任何 NaN；fucom：只有 SNaN）
  function compare(f, x, y, quiet) {
    const rel = cmp(x, y);
    if (rel === 'un') {
      const sn = (x.k === 'n' && x.snan) || (y.k === 'n' && y.snan);
      if (!quiet || sn) raise(f, { ie: true });
    }
    return rel;
  }
  function fxam(f, r) {
    const neg = (r.se & 0x8000) !== 0, ex = r.se & 0x7fff;
    let c;   // C3 C2 C0
    if (ex === 0x7fff) c = (r.m & 0x7fffffffffffffffn) === 0n ? 0b011 : 0b001;
    else if (ex === 0) c = r.m === 0n ? 0b100 : 0b110;
    else c = (r.m >> 63n) === 0n ? 0b000 : 0b010;   // 非正規化的有效數（unnormal）＝不支援
    f.sw &= ~(SW_C0 | SW_C1 | SW_C2 | SW_C3);
    if (c & 1) f.sw |= SW_C0;
    if (c & 2) f.sw |= SW_C2;
    if (c & 4) f.sw |= SW_C3;
    if (neg) f.sw |= SW_C1;
  }
  function fprem(f, partial) {   // fprem（截斷）與 fprem1（捨入）：餘數到 ST0
    const a = getST(f, 0), b = getST(f, 1);
    if (a.k !== 'f' || b.k !== 'f' || b.sig === 0n) {
      if (a.k === 'n' || b.k === 'n') { putST(f, 0, nanOut(a, b).r); return; }
      if (a.k === 'f' && b.k === 'i') { return; }   // 有限 mod 無窮＝自身
      raise(f, { ie: true }); putST(f, 0, DEF_NAN); f.sw &= ~(SW_C0 | SW_C1 | SW_C2 | SW_C3); return;
    }
    if (a.sig === 0n) { putST(f, 0, { se: (a.neg ? 0x8000 : 0), m: 0n }); f.sw &= ~(SW_C0 | SW_C1 | SW_C2 | SW_C3); return; }
    // 指數差 ≥ 64 時只做部分歸約（C2＝1），與硬體一致的做法：一次消去 64 位元的商
    const d = (a.e + bitlen(a.sig)) - (b.e + bitlen(b.sig));
    const n = d >= 64 ? d - 63 : 0;
    const A = (a.neg ? -1n : 1n) * (a.sig << BigInt(a.e - Math.min(a.e, b.e - n)));
    const Bv = (b.neg ? -1n : 1n) * (b.sig << BigInt(b.e - Math.min(a.e, b.e - n)));
    const base = Math.min(a.e, b.e - n);
    const bb = Bv << BigInt(n);
    const q0 = A / bb;   // 截斷商
    let q = q0;
    let r = A - q0 * bb;
    // 捨入版（fprem1）：商取最近的整數
    if (partial === 1) {
      const twice = 2n * (r < 0n ? -r : r), absb = bb < 0n ? -bb : bb;
      if (twice > absb || (twice === absb && (q0 & 1n) === 1n)) { q = q0 + (r * bb > 0n ? 1n : -1n); r = A - q * bb; }
    }
    const rneg = r < 0n;
    const ra = rneg ? -r : r;
    const rr = ra === 0n ? { se: a.neg ? 0x8000 : 0, m: 0n } : packF(rneg !== false ? rneg : false, ra, base, false, 64, 0).r;
    const sgn = a.neg ? 0x8000 : 0;
    putST(f, 0, ra === 0n ? { se: sgn, m: 0n } : Object.assign({}, rr, { se: (rneg ? 0x8000 : 0) | (rr.se & 0x7fff) }));
    const qa = q < 0n ? -q : q;
    f.sw &= ~(SW_C0 | SW_C1 | SW_C2 | SW_C3);
    if (n > 0) { f.sw |= SW_C2; }
    if (qa & 4n) f.sw |= SW_C0;     // Q2
    if (qa & 1n) f.sw |= SW_C1;     // Q0
    if (qa & 2n) f.sw |= SW_C3;     // Q1
  }

  // ---------- 超越函數（400 位元定點 BigInt 計算後，正確捨入到 64 位元有效數） ----------
  // 注意：硬體使用自己的範圍縮減與多項式，最後一位元可能與本實作不同；samples/x87 的原生比對會記錄差異。
  const FB = 400n, FX_ONE = 1n << FB;
  function mulF(a, b) { return (a * b) >> FB; }
  function divF(a, b) { return (a << FB) / b; }
  function atanInvF(n) {   // atan(1/n)，定點
    const n2 = n * n; let p = FX_ONE / n, sum = 0n, k = 0n, sg = 1n;
    while (p !== 0n) { sum += sg * (p / (2n * k + 1n)); p = p / n2; k++; sg = -sg; }
    return sum;
  }
  const PI_F = 16n * atanInvF(5n) - 4n * atanInvF(239n);
  const HALF_PI_F = PI_F / 2n;
  function atanhF(t) {
    const t2 = mulF(t, t); let p = t, sum = 0n, k = 0n;
    while (p !== 0n) { sum += p / (2n * k + 1n); p = mulF(p, t2); k++; }
    return sum;
  }
  const LN2_F = 2n * atanhF(FX_ONE / 3n);
  const INV_LN2_F = divF(FX_ONE, LN2_F);
  function expF(y) {   // |y| 不大
    let sum = FX_ONE, term = FX_ONE, n = 1n;
    while (term !== 0n) { term = mulF(term, y) / n; sum += term; n++; }
    return sum;
  }
  function sinCosR(r) {   // |r| ≤ π/4
    const r2 = mulF(r, r);
    let s = r, t = r, n = 1n;
    for (;;) { t = -mulF(t, r2) / ((2n * n) * (2n * n + 1n)); if (t === 0n) break; s += t; n++; }
    let c = FX_ONE, u = FX_ONE; n = 1n;
    for (;;) { u = -mulF(u, r2) / ((2n * n - 1n) * (2n * n)); if (u === 0n) break; c += u; n++; }
    return [s, c];
  }
  function sinCosAbs(A) {   // A ≥ 0，定點；回傳 [sin A, cos A]
    const k = (A + HALF_PI_F / 2n) / HALF_PI_F;
    const r = A - k * HALF_PI_F;
    const [s, c] = sinCosR(r);
    switch (Number(k % 4n)) {
      case 0: return [s, c];
      case 1: return [c, -s];
      case 2: return [-s, -c];
      default: return [-c, s];
    }
  }
  function atanSmallF(z) {   // |z| ≤ 1，定點：四次半角縮減後泰勒展開，最後乘 16
    const neg = z < 0n; let a = neg ? -z : z;
    for (let i = 0; i < 4; i++) { const s = isqrt((FX_ONE + mulF(a, a)) << FB); a = divF(a, FX_ONE + s); }
    const a2 = mulF(a, a); let p = a, sum = a, n = 1n, sg = -1n;
    for (;;) { p = mulF(p, a2); if (p === 0n) break; sum += sg * (p / (2n * n + 1n)); sg = -sg; n++; }
    sum *= 16n;
    return neg ? -sum : sum;
  }
  function fixedAbs(x) { const sh = BigInt(x.e) + FB; return sh >= 0n ? x.sig << sh : x.sig >> -sh; }
  function fixedSigned(x) { const v = fixedAbs(x); return x.neg ? -v : v; }
  function tinyVal(x) { return x.sig !== 0n && x.e + bitlen(x.sig) - 1 < -200; }   // |x| < 2^-200
  function bigVal(x) { return x.e + bitlen(x.sig) - 1 >= 63; }                    // |x| ≥ 2^63
  // 誤差內貼近 64 位元網格的值視為精確（tolBits：容許的誤差位元數，單位同 a）
  function packSnap(neg, a, e, tolBits, rc) {
    const L = bitlen(a), shift = L - 64;
    if (shift > 0) {
      const sh = BigInt(shift), unit = 1n << sh, low = a & (unit - 1n), tol = 1n << BigInt(tolBits);
      if (low < tol) return packF(neg, a - low, e, false, 64, rc);
      if (unit - low < tol) return packF(neg, a - low + unit, e, false, 64, rc);
    }
    return packF(neg, a, e, false, 64, rc);
  }
  function fixedOut(V, rc) {   // 定點 → 80 位元（單次捨入到 64 位元有效數）
    const neg = V < 0n, a = neg ? -V : V;
    if (a === 0n) return { r: ZERO80(false), flags: {} };
    return packSnap(neg, a, -400, 20, rc);
  }
  function lnFromParts(sig, e) {   // ln(sig·2^e)，sig > 0，定點
    const L = BigInt(bitlen(sig)), E = BigInt(e) + L - 1n;
    const M = sig << (FB - (L - 1n));                 // [1, 2) 的定點
    return E * LN2_F + 2n * atanhF(divF(M - FX_ONE, M + FX_ONE));
  }
  function lnFixedPos(Yf) {   // ln(Y)，Y 為正的定點，任意大小（分解成 2^E·M，M∈[1,2)）
    const L = BigInt(bitlen(Yf)), E = L - FB - 1n;
    const M = E >= 0n ? Yf >> E : Yf << -E;
    return E * LN2_F + 2n * atanhF(divF(M - FX_ONE, M + FX_ONE));
  }
  function mulByFixed(y, V, rc) {   // y × V（y 為 80 位元內部數值，V 為定點）
    const vneg = V < 0n, a = vneg ? -V : V, neg = y.neg !== vneg;
    const prod = y.sig * a;
    if (prod === 0n) return { r: ZERO80(neg), flags: {} };
    return packSnap(neg, prod, y.e - 400, 20 + bitlen(y.sig), rc);
  }
  function magGreater(a, b) {   // |a| > |b|，兩者皆為有限非零
    const m = Math.min(a.e, b.e);
    return (a.sig << BigInt(a.e - m)) > (b.sig << BigInt(b.e - m));
  }
  function ratioF(a, b) {   // |a| / |b| 的定點（要求 |a| ≤ |b|）
    const shift = BigInt(a.e - b.e) + FB;
    return shift >= 0n ? (a.sig << shift) / b.sig : a.sig / (b.sig << -shift);
  }
  /* sin、cos 快速路徑：雙倍長度浮點（約 106 位元）算，直接捨入到 64 位元尾數。離任何捨入邊界太近就放棄，由上面 400 位元定點重算，
   * 所以結果與旗標永遠和定點算法逐位元相同（x87_trig_fast_test.js）。直譯器與翻譯碼共用這一份：
   * 翻譯碼經 trigMirror 就地讀寫狀態區的浮點鏡像，全程不用 BigInt。 */
  const P1 = 1.5707963267948966, P2 = 6.123233995736766e-17, P3 = -1.4973849048591698e-33, P4 = 5.562271104316826e-50;   // π/2 分四段
  // 1/3!、1/5!…1/13!（正弦）與 1/2!、1/4!…1/12!（餘弦）的雙倍長度，由高次到低次；尾項用單一 double 就夠（貢獻小於 2^-41）
  const SH = Float64Array.of(1.6059043836821613e-10, -2.505210838544172e-8, 2.7557319223985893e-6, -1.984126984126984e-4, 8.333333333333333e-3, -0.16666666666666666);
  const SL = Float64Array.of(1.2585294588752098e-26, 1.448814070935912e-24, -1.858393274046472e-22, -1.7209558293420705e-22, 1.1564823173178714e-19, -9.25185853854297e-18);
  const CH = Float64Array.of(2.08767569878681e-9, -2.755731922398589e-7, 2.48015873015873e-5, -1.388888888888889e-3, 0.041666666666666664, -0.5);
  const CL = Float64Array.of(-1.20734505911326e-25, -2.3767714622250297e-23, 2.1511947866775882e-23, 5.300543954373577e-20, 2.3129646346357427e-18, 0);
  const VS = new Float64Array(9), TF = new Float64Array(1), TI = new Uint32Array(TF.buffer);
  const pow2 = (n) => { TI[0] = 0; TI[1] = (n + 1023) << 20; return TF[0]; };   // -1022 ≤ n ≤ 1023
  const R = new Float64Array(2);   // 雙倍長度函式的回傳值（高、低）；用型別陣列是因為模組層級的浮點變數每次寫入都要配置記憶體
  function twoProd(a, b) { const h = a * b, c = 134217729 * a, ah = c - (c - a), al = a - ah, d = 134217729 * b, bh = d - (d - b), bl = b - bh; R[0] = h; R[1] = ((ah * bh - h) + ah * bl + al * bh) + al * bl; }
  let DD = false, DH = 0, DL = 0, DNEG = false;   // DD＝只要雙倍長度值（fptan 要相除後才捨入）
  let TOP = 0, THI = 0, TLO = 0, TNEG = false;   // trigCore 的結果：指數、64 位元尾數、正負號
  // |x|＝(hi:lo) × 2^(top-63)，最高位為 1。回 0＝放棄、1＝算好、3＝算好且量值進位（C1）；結果必不精確
  function trigCore(xneg, hi, lo, top, cos, rc) {
    if (top < -100 || top > 12 || hi < 0x80000000) return 0;   // 2^-100 ≤ |x| < 2^13，其餘少見
    const sc = pow2(top - 63), whole = (hi * 4294967296 + ((lo & 0xfffff800) >>> 0)) * sc, part = (lo & 0x7ff) * sc;
    let h = whole + part, l = part - (h - whole), q = 0, k = 0;
    if (h > 0.7853981633974483) {
      k = Math.round(h * 0.6366197723675814); q = k & 3;
      // 三段：前兩段 33 位元，乘 k 都精確、第一次相減也精確。剩下太小（抵銷太多）才用下面四段的完整版
      const a = h - k * 1.5707963267341256, b = k * 6.077100506303966e-11, s1 = a - b, v1 = s1 - a, r1 = (a - (s1 - v1)) - (b + v1) + (l - k * 2.0222662487959506e-21), s2 = s1 + r1;
      if (s2 > 0.002 || s2 < -0.002) { h = s2; l = r1 - (s2 - s1); }
      else {
        twoProd(k, P1); VS[7] = -R[0]; VS[4] = -R[1]; twoProd(k, P2); VS[5] = -R[0]; VS[3] = -R[1]; twoProd(k, P3); VS[2] = -R[0]; VS[1] = -R[1]; VS[0] = -k * P4; VS[6] = l; VS[8] = h;
        for (let pass = 0; pass < 4; pass++) for (let i = 1; i < 9; i++) { const a = VS[i], b = VS[i - 1], s = a + b, v = s - a; VS[i - 1] = (a - (s - v)) + (b - v); VS[i] = s; }
        l = 0; for (let i = 0; i < 8; i++) l += VS[i]; const s = VS[8] + l; l -= s - VS[8]; h = s;
      }
    }
    const useCos = cos ? !(q & 1) : !!(q & 1), mag = Math.abs(h);
    let neg = cos ? (q === 1 || q === 2) : q >= 2, vh, vl, fr = -1; if (!cos && xneg) neg = !neg;
    if (useCos && mag < 1.1641532182693481e-10) { vh = 1; vl = -2.710505431213761e-20 / 8; fr = 0.875; }   // |r|<2^-33：1−r²/2 離 1 不到八分之一個末位，捨入結果與代入 1/8 個末位相同
    else if (k === 0 && mag < 5.820766091346741e-11) {   // DD：x 本身就是答案的那條路，不提供雙倍長度值
      if (DD) return 0;   // sin x ＝ x 少掉不到 1/64 個末位（x 本身是 64 位元整）
      const up = rc === 0 || (rc === 1 && neg) || (rc === 2 && !neg); TNEG = neg; TOP = top; THI = hi; TLO = lo;
      if (!up) { if (lo) TLO = lo - 1; else if (hi === 0x80000000) return 0; else { THI = hi - 1; TLO = 0xffffffff; } }
      return up ? 3 : 1;
    } else {
      if (mag < 1e-22) return 0;
      // z＝r²；霍納法高次尾項用 double，低次六項帶低位。係數比乘積大，所以相加用三步版；z 的分割只算一次
      const c0 = 134217729 * h, h1 = c0 - (c0 - h), h2 = h - h1, zh = h * h, zl = ((h1 * h1 - zh) + 2 * h1 * h2) + h2 * h2 + 2 * h * l, c1 = 134217729 * zh, z1 = c1 - (c1 - zh), z2 = zh - z1;
      const H = useCos ? CH : SH, L = useCos ? CL : SL;
      let ph = useCos ? -1.1470745597729725e-11 + zh * (4.779477332387385e-14 + zh * (-1.5619206968586225e-16 + zh * (4.110317623312165e-19 + zh * (-8.896791392450574e-22 + zh * (1.6117375710961184e-24 - zh * 2.4795962632247976e-27)))))
        : -7.647163731819816e-13 + zh * (2.8114572543455206e-15 + zh * (-8.22063524662433e-18 + zh * (1.9572941063391263e-20 + zh * (-3.868170170630684e-23 + zh * (6.446950284384474e-26 - zh * 9.183689863795546e-29))))), pl = 0;
      for (let i = 0; i < 6; i++) {
        const p = ph * zh, c = 134217729 * ph, a1 = c - (c - ph), a2 = ph - a1, er = ((a1 * z1 - p) + a1 * z2 + a2 * z1) + a2 * z2 + (ph * zl + pl * zh), k0 = H[i], s = k0 + p;
        pl = p - (s - k0) + er + L[i]; ph = s;
      }
      let p = ph * zh, c = 134217729 * ph, a1 = c - (c - ph), a2 = ph - a1, er = ((a1 * z1 - p) + a1 * z2 + a2 * z1) + a2 * z2 + (ph * zl + pl * zh), b0 = 1, b1 = 0;
      if (!useCos) { b0 = h; b1 = l; c = 134217729 * p; a1 = c - (c - p); a2 = p - a1; const w = p * h; er = ((a1 * h1 - w) + a1 * h2 + a2 * h1) + a2 * h2 + (p * l + er * h); p = w; }
      const s = b0 + p; er = p - (s - b0) + er + b1; vh = s + er; vl = er - (vh - s); if (vh < 0) { vh = -vh; vl = -vl; neg = !neg; }
    }
    if (DD) { if (fr >= 0) return 0; DH = vh; DL = vl; DNEG = neg; return 1; }
    return roundDD(vh, vl, neg, rc, fr, 1e-6);
  }
  // 雙倍長度的量值 vh+vl（正）捨入到 64 位元尾數；離捨入邊界不到 margin 個末位就放棄（回 0）
  function roundDD(vh, vl, neg, rc, fr, margin) {
    TF[0] = vh; let e = (TI[1] >>> 20) - 1023; const hi21 = (TI[1] & 0xfffff) | 0x100000, lo32 = TI[0];
    let mh = hi21 * 2048 + (lo32 >>> 21), ml = (lo32 << 11) >>> 0;
    if (ml === 0 && mh === 0x80000000 && vl < 0) { e--; mh = 4294967296; }   // 剛好比 2 的次方少一點：尾數多一位
    const u = vl * pow2(63 - e); let n = Math.floor(u);   // 以 64 位元尾數的末位為 1
    if (fr < 0) { fr = u - n; if (fr < margin || fr > 1 - margin || Math.abs(fr - 0.5) < margin) return 0; }
    const up = rc === 0 ? fr > 0.5 : rc === 1 ? neg : rc === 2 ? !neg : false; if (up) n++;
    ml += n; if (ml < 0) { ml += 4294967296; mh--; } else if (ml >= 4294967296) { ml -= 4294967296; mh++; }
    if (mh >= 4294967296) { if (ml !== 0) return 0; mh = 0x80000000; e++; }
    TNEG = neg; TOP = e; THI = mh; TLO = ml; return up ? 3 : 1;
  }
  // tan＝sin/cos：兩者都取雙倍長度值，相除後只捨入一次；回 0＝放棄、1／3 同 trigCore
  function tanCore(xneg, hi, lo, top, rc) {
    DD = true; let ok = trigCore(xneg, hi, lo, top, false, rc); const sh = DH, sl = DL, sn = DNEG; if (ok) ok = trigCore(xneg, hi, lo, top, true, rc); DD = false;
    if (!ok || !(DH > 1e-22)) return 0;
    const ch = DH, cl = DL, q1 = sh / ch; twoProd(q1, ch); const r = ((sh - R[0]) - R[1]) + sl - q1 * cl, q2 = r / ch, vh = q1 + q2, vl = q2 - (vh - q1);
    if (!(vh > 1e-30 && vh < 1e30)) return 0;
    return roundDD(vh, vl, sn !== DNEG, rc, -1, 4e-6);
  }
  function tanFast(x, rc) {
    const sh = 64 - bitlen(x.sig); if (sh < 0) return null;
    const m = x.sig << BigInt(sh), s = tanCore(x.neg, Number(m >> 32n), Number(m & 0xffffffffn), x.e - sh + 63, rc);
    return s ? { r: { se: (TNEG ? 0x8000 : 0) | (TOP + 16383), m: (BigInt(THI) << 32n) | BigInt(TLO) }, flags: { pe: true, up: s === 3 } } : null;
  }
  function trigFast(x, cos, rc) {   // x＝有限非零的內部數值；回 { r, flags } 或 null
    const sh = 64 - bitlen(x.sig); if (sh < 0) return null;
    const m = x.sig << BigInt(sh), s = trigCore(x.neg, Number(m >> 32n), Number(m & 0xffffffffn), x.e - sh + 63, cos, rc);
    return s ? { r: { se: (TNEG ? 0x8000 : 0) | (TOP + 16383), m: (BigInt(THI) << 32n) | BigInt(TLO) }, flags: { pe: true, up: s === 3 } } : null;
  }
  /* 翻譯碼用：就地把實體暫存器 p 換成 sin 或 cos。鏡像格式見 x86_subset.js 的 STATE_BYTES，寫法和 fpuMirrorOut 相同。
   * 呼叫端已確認鏡像有效、例外全遮罩、p 非空。回 0＝交給直譯器、1＝算好、3＝算好且 C1＝1、5＝精確（輸入為零，不設 PE）。 */
  function trigMirror(S, p, cos, rc, tan) {
    const p2 = 2 * p, se = S[69 + p2], ex = se & 0x7fff, mant = S[68 + p2]; let hi, lo, st;
    if (mant === 0) {
      if (ex) return 0; st = 5; if (!cos) return st;   // sin(±0)、tan(±0) 原值不動
      TNEG = false; TOP = 0; THI = 0x80000000; TLO = 0;
    } else {
      if ((S[100] >> p) & 1) { const b = S[85 + p2], a = S[84 + p2]; hi = (((b & 0xfffff) | 0x100000) << 11 | a >>> 21) >>> 0; lo = (a << 11) >>> 0; }
      else if (mant > 0) { hi = (mant << 8) >>> 0; lo = 0; } else { lo = S[101 + p2] >>> 0; hi = S[102 + p2] >>> 0; }
      if (ex === 0 || ex === 0x7fff) return 0;
      st = tan ? tanCore((se & 0x8000) !== 0, hi, lo, ex - 16383, rc) : trigCore((se & 0x8000) !== 0, hi, lo, ex - 16383, cos, rc); if (st === 0) return 0;
    }
    const bit = 1 << p; S[69 + p2] = (TNEG ? 0x8000 : 0) | (TOP + 16383); S[68 + p2] = TLO === 0 && (THI & 0xff) === 0 ? THI >>> 8 : -1;
    S[101 + p2] = TLO; S[102 + p2] = THI; S[66] &= ~(3 << p2);
    if ((TLO & 0x7ff) === 0) { S[84 + p2] = (THI << 21) | (TLO >>> 11); S[85 + p2] = (TNEG ? 0x80000000 : 0) | ((TOP + 1023) << 20) | ((THI >>> 11) & 0xfffff); S[100] |= bit; } else S[100] &= ~bit;
    return st;
  }
  /* ---- 其餘超越函數的快速路徑：f2xm1、fyl2x、fyl2xp1、fpatan、fsincos ----
   * 和 sin／cos／tan 同一個原則：雙倍長度（約 100 位元）算，捨入到 64 位元尾數；離捨入邊界太近（含結果剛好能整除的
   * 情況）就回 0，交回上面的定點算法，所以結果與旗標逐位元相同（x87_math_fast_test.js）。 */
  const ddAdd = (a, b) => { const s = a[0] + b[0], v = s - a[0], e = (a[0] - (s - v)) + (b[0] - v) + a[1] + b[1], h = s + e; return [h, e - (h - s)]; };
  const ddSub = (a, b) => ddAdd(a, [-b[0], -b[1]]);
  const ddMul = (a, b) => { twoProd(a[0], b[0]); const p = R[0], e = R[1] + a[0] * b[1] + a[1] * b[0], h = p + e; return [h, e - (h - p)]; };
  const ddDiv = (a, b) => { const q1 = a[0] / b[0]; let r = ddSub(a, ddMul(b, [q1, 0])); const q2 = r[0] / b[0]; r = ddSub(r, ddMul(b, [q2, 0])); return ddAdd(ddAdd([q1, 0], [q2, 0]), [r[0] / b[0], 0]); };
  const fixedDD = (V) => { const neg = V < 0n, a = neg ? -V : V, h = Number(a) * pow2(-400), l = Number(a - BigInt(h * pow2(400))) * pow2(-400); return neg ? [-h, -l] : [h, l]; };
  const DD_LN2 = fixedDD(LN2_F), DD_INVLN2 = fixedDD(INV_LN2_F), DD_PI = fixedDD(PI_F), DD_HPI = fixedDD(HALF_PI_F);
  const DD_ODD = []; for (let n = 0; n < 24; n++) DD_ODD.push(ddDiv([1, 0], [2 * n + 1, 0]));
  const DD_FACT = [[1, 0]]; for (let n = 1; n < 20; n++) DD_FACT.push(ddDiv(DD_FACT[n - 1], [n, 0]));
  const DD_ATAN = []; for (let i = 0; i <= 16; i++) DD_ATAN.push(fixedDD(atanSmallF(FX_ONE * BigInt(i) / 16n)));
  // 尾數 (hi:lo)×2^-63（1 ≤ m < 2）→ 雙倍長度
  const mantDD = (hi, lo) => [(hi * 4294967296 + ((lo & 0xfffff800) >>> 0)) * pow2(-63), (lo & 0x7ff) * pow2(-63)];
  // 2·atanh(s)＝ln((1+s)/(1−s))，|s| ≤ 0.172
  function ddAtanh2(s) { const z = ddMul(s, s); let p = DD_ODD[21]; for (let n = 20; n >= 0; n--) p = ddAdd(ddMul(p, z), DD_ODD[n]); const r = ddMul(s, p); return [2 * r[0], 2 * r[1]]; }
  const roundSigned = (v) => { if (!(Math.abs(v[0]) > 1e-250 && Math.abs(v[0]) < 1e250)) return 0; const neg = v[0] < 0; return roundDD(neg ? -v[0] : v[0], neg ? -v[1] : v[1], neg, curRc, -1, 4e-6); };
  let curRc = 0, NOFAST = false;
  // 運算元：{neg, hi, lo, e}＝±(hi:lo)×2^(e−63)，最高位為 1
  function log2Core(x, plus1) {
    let m = mantDD(x.hi, x.lo), k = x.e;
    if (plus1) {   // log2(1+x)，只接小的 |x|
      if (x.e > -2 || x.e < -900) return null; const sc = pow2(x.e), v = x.neg ? [-m[0] * sc, -m[1] * sc] : [m[0] * sc, m[1] * sc];
      return ddMul(ddAtanh2(ddDiv(v, ddAdd([2, 0], v))), DD_INVLN2);
    }
    if (x.neg) return null;
    if (m[0] > 1.4142135623730951) { m = [m[0] / 2, m[1] / 2]; k++; }
    const d = ddSub(m, [1, 0]); if (d[0] === 0) return null;   // 2 的整數次方：結果是整數，交給定點算法
    const ln = ddAtanh2(ddDiv(d, ddAdd(m, [1, 0])));
    return ddAdd([k, 0], ddMul(ln, DD_INVLN2));
  }
  function fyl2xCore(x, y, rc, plus1) {   // y·log2(x) 或 y·log2(x+1)
    const L = log2Core(x, plus1); if (!L || y.e < -600 || y.e > 600) return 0;
    const m = mantDD(y.hi, y.lo), sc = y.neg ? -pow2(y.e) : pow2(y.e);
    curRc = rc; return roundSigned(ddMul(L, [m[0] * sc, m[1] * sc]));
  }
  function f2xm1Core(x, rc) {   // 2^x − 1，|x| < 2
    if (x.e > 0 || x.e < -100) return 0;
    const m = mantDD(x.hi, x.lo), sc = x.neg ? -pow2(x.e) : pow2(x.e), t = ddMul([m[0] * sc, m[1] * sc], DD_LN2), r = [t[0] / 64, t[1] / 64];
    let p = DD_FACT[16]; for (let n = 15; n >= 1; n--) p = ddAdd(ddMul(p, r), DD_FACT[n]);
    let e = ddMul(p, r); for (let i = 0; i < 6; i++) e = ddMul(e, ddAdd([2, 0], e));   // expm1(2r)＝e(2+e)
    curRc = rc; return roundSigned(e);
  }
  function atanCore(x, y, rc) {   // atan2(y, x)
    const yBig = y.e > x.e || (y.e === x.e && (y.hi > x.hi || (y.hi === x.hi && y.lo > x.lo)));
    const s = yBig ? x : y, b = yBig ? y : x, de = s.e - b.e; if (de < -40) return 0;
    const sm = mantDD(s.hi, s.lo), u = ddDiv([sm[0] * pow2(de), sm[1] * pow2(de)], mantDD(b.hi, b.lo));
    const i = Math.round(u[0] * 16), c = i / 16, t = i ? ddDiv(ddSub(u, [c, 0]), ddAdd([1, 0], ddMul(u, [c, 0]))) : u, z = ddMul(t, t);
    let p = [-DD_ODD[13][0], -DD_ODD[13][1]]; for (let n = 12; n >= 0; n--) p = ddAdd(ddMul(p, z), n & 1 ? [-DD_ODD[n][0], -DD_ODD[n][1]] : DD_ODD[n]);
    let a = ddAdd(DD_ATAN[i], ddMul(t, p));
    if (yBig) a = ddSub(DD_HPI, a);
    if (x.neg) a = ddSub(DD_PI, a);
    if (y.neg) a = [-a[0], -a[1]];
    curRc = rc; return roundSigned(a);
  }
  // 內部數值（有限非零）→ 上面的運算元格式
  function opOf(v) { const sh = 64 - bitlen(v.sig); if (sh < 0) return null; const m = v.sig << BigInt(sh); return { neg: v.neg, hi: Number(m >> 32n), lo: Number(m & 0xffffffffn), e: v.e - sh + 63 }; }
  const lastOut = (s) => ({ r: { se: (TNEG ? 0x8000 : 0) | (TOP + 16383), m: (BigInt(THI) << 32n) | BigInt(TLO) }, flags: { pe: true, up: s === 3 } });
  const normal = (v) => v.k === 'f' && v.sig !== 0n;
  /* name：f2xm1／fyl2x／fyl2xp1／fpatan；x＝ST0、y＝ST1。回 { r, flags } 或 null */
  function mathFast(name, x, y, rc) {
    if (NOFAST) return null;
    if (!normal(x) || (y && !normal(y))) return null;
    const a = opOf(x), b = y ? opOf(y) : null; if (!a || (y && !b)) return null;
    const s = name === 'f2xm1' ? f2xm1Core(a, rc) : name === 'fpatan' ? atanCore(a, b, rc) : fyl2xCore(a, b, rc, name === 'fyl2xp1');
    return s ? lastOut(s) : null;
  }
  /* 翻譯碼用：就地在狀態區鏡像上做。fn：0＝f2xm1（改 p）、1＝fyl2x、2＝fyl2xp1、3＝fpatan（讀 p、p+1，寫 p+1，呼叫端彈出）、
   * 4＝fsincos（p 換成 sin，p−1 寫 cos，呼叫端壓入）。回 0＝交給直譯器、1＝算好、3＝算好且 C1＝1 */
  function readMirror(S, p) {
    const p2 = 2 * p, se = S[69 + p2], ex = se & 0x7fff, mant = S[68 + p2]; let hi, lo;
    if (mant === 0 || ex === 0 || ex === 0x7fff || ((S[66] >> p2) & 3) === 3) return null;
    if ((S[100] >> p) & 1) { const b = S[85 + p2], a = S[84 + p2]; hi = (((b & 0xfffff) | 0x100000) << 11 | a >>> 21) >>> 0; lo = (a << 11) >>> 0; }
    else if (mant > 0) { hi = (mant << 8) >>> 0; lo = 0; } else { lo = S[101 + p2] >>> 0; hi = S[102 + p2] >>> 0; }
    if (hi < 0x80000000) return null;
    return { neg: (se & 0x8000) !== 0, hi, lo, e: ex - 16383 };
  }
  function writeMirror(S, p) {   // 把剛捨入好的 TNEG／TOP／THI／TLO 寫進實體暫存器 p
    const p2 = 2 * p, bit = 1 << p;
    S[69 + p2] = (TNEG ? 0x8000 : 0) | (TOP + 16383); S[68 + p2] = TLO === 0 && (THI & 0xff) === 0 ? THI >>> 8 : -1;
    S[101 + p2] = TLO; S[102 + p2] = THI; S[66] &= ~(3 << p2);
    if ((TLO & 0x7ff) === 0) { S[84 + p2] = (THI << 21) | (TLO >>> 11); S[85 + p2] = (TNEG ? 0x80000000 : 0) | ((TOP + 1023) << 20) | ((THI >>> 11) & 0xfffff); S[100] |= bit; } else S[100] &= ~bit;
  }
  function mathMirror(S, p, fn, rc, st1) {
    const a = readMirror(S, p); if (!a) return 0;
    if (fn === 0) { const s = f2xm1Core(a, rc); if (s) writeMirror(S, p); return s; }
    if (fn === 4) {
      const sc = trigCore(a.neg, a.hi, a.lo, a.e, true, rc); if (!sc) return 0; const cn = TNEG, ce = TOP, ch = THI, cl = TLO;
      if (!trigCore(a.neg, a.hi, a.lo, a.e, false, rc)) return 0; writeMirror(S, p);
      TNEG = cn; TOP = ce; THI = ch; TLO = cl; writeMirror(S, (p + 7) & 7);
      return sc;   // C1 跟直譯器一樣取後壓入的餘弦
    }
    const q = st1, b = readMirror(S, q); if (!b) return 0;
    const s = fn === 3 ? atanCore(a, b, rc) : fyl2xCore(a, b, rc, fn === 2); if (s) writeMirror(S, q); return s;
  }
  function trans(f, name) {
    const rc = rcOf(f.cw);
    f.sw &= ~(SW_C1 | SW_C2);
    const put = (res) => { raise(f, res.flags); return res.r; };
    const nan = (x, y) => { const n = nanOut(x, y); raise(f, { ie: !!((x.k === 'n' && x.snan) || (y && y.k === 'n' && y.snan)) }); return n.r; };
    const one = CONST[0xe8];
    const invalid = () => { raise(f, { ie: true }); return { r: DEF_NAN, flags: {} }; };

    if (name === 'fsin' || name === 'fcos' || name === 'fptan' || name === 'fsincos') {
      const x = getST(f, 0);
      if (x.k === 'n') { putST(f, 0, nan(x, x)); return; }
      if (x.k === 'i') { raise(f, { ie: true }); putST(f, 0, DEF_NAN); if (name === 'fptan' || name === 'fsincos') push(f, one); return; }
      if (bigVal(x)) { f.sw |= SW_C2; return; }   // |x| ≥ 2^63：超出範圍，ST 不變
      let sinRes, cosRes, tanRes;
      if (x.sig === 0n) {
        sinRes = { r: ZERO80(x.neg), flags: {} }; cosRes = { r: one, flags: {} }; tanRes = sinRes;
      } else if (tinyVal(x)) {
        sinRes = { r: packF(x.neg, x.sig, x.e, false, 64, rc).r, flags: {} }; cosRes = { r: one, flags: {} }; tanRes = sinRes;
      } else {
        const quick = name === 'fsin' || name === 'fcos' ? trigFast(x, name === 'fcos', rc) : null;
        if (quick) { putST(f, 0, put(quick)); return; }   // C2 在開頭已清
        const qt = name === 'fptan' ? tanFast(x, rc) : null;
        if (qt) { putST(f, 0, put(qt)); push(f, one); return; }
        const [sv, cv] = sinCosAbs(fixedAbs(x));
        const sg = x.neg ? -sv : sv;
        sinRes = fixedOut(sg, rc); cosRes = fixedOut(cv, rc); tanRes = fixedOut(divF(sg, cv), rc);
      }
      if (name === 'fsin') putST(f, 0, put(sinRes));
      else if (name === 'fcos') putST(f, 0, put(cosRes));
      else if (name === 'fptan') { putST(f, 0, put(tanRes)); push(f, one); }
      else { putST(f, 0, put(sinRes)); push(f, put(cosRes)); }
      f.sw &= ~SW_C2;
      return;
    }

    if (name === 'f2xm1') {
      const x = getST(f, 0);
      const q = mathFast(name, x, null, rc); if (q) { putST(f, 0, put(q)); return; }
      if (x.k === 'n') { putST(f, 0, nan(x, x)); return; }
      if (x.k === 'i') { if (x.neg) { putST(f, 0, { se: 0xbfff, m: 0x8000000000000000n }); } else putST(f, 0, INF80(false)); return; }
      if (x.sig === 0n) { putST(f, 0, ZERO80(x.neg)); return; }
      if (tinyVal(x)) { putST(f, 0, put(packF(x.neg, x.sig * LN2_F, x.e - 400, false, 64, rc))); return; }   // 2^x−1 ≈ x·ln2
      if (x.e + bitlen(x.sig) - 1 >= 1) { putST(f, 0, put({ r: packF(x.neg, x.sig, x.e, false, 64, rc).r, flags: { pe: true } })); return; }   // |x| ≥ 2：硬體回傳原值（實測）
      putST(f, 0, put(fixedOut(expF(mulF(fixedSigned(x), LN2_F)) - FX_ONE, rc)));
      return;
    }

    if (name === 'fyl2x' || name === 'fyl2xp1') {
      const x = getST(f, 0), y = getST(f, 1);
      const q = mathFast(name, x, y, rc); if (q) { pop(f); putST(f, 0, put(q)); return; }
      let res;
      const yZero = y.k === 'f' && y.sig === 0n;
      if (x.k === 'n' || y.k === 'n') res = { r: nan(x, y), flags: {} };
      else if (x.k === 'i') {   // 對數的無窮
        if (name === 'fyl2x' ? x.neg : (x.neg || false)) res = { r: DEF_NAN, flags: { ie: true } };
        else if (yZero) res = { r: DEF_NAN, flags: { ie: true } };
        else res = { r: INF80(y.neg), flags: {} };
      } else if (name === 'fyl2x' && x.sig === 0n) {   // log2(±0) = −∞（ZE）
        res = yZero ? { r: DEF_NAN, flags: { ie: true } } : { r: INF80(!y.neg), flags: { ze: true } };
      } else if (name === 'fyl2x' && x.neg) {
        res = { r: DEF_NAN, flags: { ie: true } };
      } else if (name === 'fyl2xp1' && x.neg && x.sig !== 0n && x.e + bitlen(x.sig) - 1 >= 0) {
        res = { r: DEF_NAN, flags: { ie: true } };   // x ≤ −1 無定義
      } else if (name === 'fyl2xp1' && x.sig === 0n) {   // log2(1+0) = 0
        res = y.k === 'i' ? { r: DEF_NAN, flags: { ie: true } } : { r: ZERO80(y.neg), flags: {} };
      } else if (yZero) {
        const logNegZ = name === 'fyl2x' ? (x.e + bitlen(x.sig) - 1 < 0) : x.neg;
        res = { r: ZERO80(y.neg !== logNegZ), flags: {} };
      } else if (y.k === 'i') {
        const logZero = name === 'fyl2x' ? (x.e === -63 && x.sig === (1n << 63n)) : false;
        if (logZero) res = { r: DEF_NAN, flags: { ie: true } };
        else {
          const logNeg = name === 'fyl2x' ? (x.e + bitlen(x.sig) - 1 < 0) : x.neg;
          res = { r: INF80(y.neg !== logNeg), flags: {} };
        }
      } else if (name === 'fyl2x' && x.e === -63 && x.sig === (1n << 63n)) {
        res = { r: ZERO80(y.neg), flags: {} };   // log2(1) = 0
      } else if (name === 'fyl2x') {
        res = mulByFixed(y, divF(lnFromParts(x.sig, x.e), LN2_F), rc);
      } else if (tinyVal(x)) {   // log2(1+x) ≈ x / ln2
        const P = y.sig * x.sig * INV_LN2_F;
        res = { r: packF(y.neg !== x.neg, P < 0n ? -P : P, y.e + x.e - 400, false, 64, rc).r, flags: {} };
        if (P === 0n) res = { r: ZERO80(false), flags: {} };
      } else {
        const Yf = FX_ONE + fixedSigned(x);   // 1+x 的定點
        if (Yf <= 0n) res = { r: DEF_NAN, flags: { ie: true } };
        else res = mulByFixed(y, divF(lnFixedPos(Yf), LN2_F), rc);
      }
      pop(f);
      putST(f, 0, put(res));
      return;
    }

    if (name === 'fpatan') {
      const x = getST(f, 0), y = getST(f, 1);
      if (x.k === 'n' || y.k === 'n') { pop(f); putST(f, 0, put({ r: nan(x, y), flags: {} })); return; }
      const q = mathFast(name, x, y, rc); if (q) { pop(f); putST(f, 0, put(q)); return; }
      const yZero = y.k === 'f' && y.sig === 0n, xZero = x.k === 'f' && x.sig === 0n;
      let V;
      if (yZero) V = x.neg ? PI_F : 0n;
      else if (xZero) V = HALF_PI_F;
      else if (y.k === 'i' && x.k === 'i') V = x.neg ? (3n * PI_F) / 4n : PI_F / 4n;
      else if (y.k === 'i') V = HALF_PI_F;
      else if (x.k === 'i') V = x.neg ? PI_F : 0n;
      else {
        const yBig = magGreater(y, x);
        let a = atanSmallF(yBig ? ratioF(x, y) : ratioF(y, x));
        if (yBig) a = HALF_PI_F - a;
        if (x.neg) a = PI_F - a;
        V = a;
      }
      if (y.neg) V = -V;
      pop(f);
      if (V === 0n) putST(f, 0, ZERO80(y.neg));
      else putST(f, 0, put(fixedOut(V, rc)));
      return;
    }
    throw new Error('x87: unknown transcendental ' + name);
  }

  // ---------- BCD（fbld／fbstp）：10 位元組、18 位數字，每位元組兩位數（低位在低半位元組），byte9 bit7 為符號 ----------
  function bcdLoad(dv, o) {   // 回傳 BigInt（有號）
    let v = 0n;
    for (let i = 8; i >= 0; i--) { const b = dv.getUint8(o + i); v = v * 100n + BigInt((b >> 4) & 0xf) * 10n + BigInt(b & 0xf); }
    return (dv.getUint8(o + 9) & 0x80) ? -v : v;
  }
  function bcdStore(dv, o, v) {   // v 為整數 BigInt，|v| < 1e18；符號位元由呼叫端設定
    let a = v < 0n ? -v : v;
    for (let i = 0; i < 9; i++) {
      const lo = Number(a % 10n); a /= 10n;
      const hi = Number(a % 10n); a /= 10n;
      dv.setUint8(o + i, (hi << 4) | lo);
    }
    dv.setUint8(o + 9, 0);
  }
  const BCD_INDEFINITE = [0, 0, 0, 0, 0, 0, 0, 0xc0, 0xff, 0xff];   // fbstp 的不定值

  // ---------- PC=24（單精度精度控制）fast path（§2.111） ----------
  // WinQuake 以 CW=0x0c3f 執行（PC=24、RC=向零、例外全遮罩），熱迴圈每幀數十萬條 x87 指令
  // 全走 BigInt 精確路徑（每條約 300–900ns）＋JIT escape。運算元若為 24 位元有效數精確值
  // （fld m32 與 PC24 運算結果皆然），加減乘除可用 Number 整數（<2^53）精確算完再捨入到
  // 24 位元，與 BigInt 路徑逐位元相同（指數範圍仍是 80 位元，PC 只限有效數）。
  // 條件：PC=24、例外全遮罩、運算元有限且 24 位元精確、指數在安全範圍；其餘一律回退原路徑。
  // 值表示：[neg, mant, exp]，值 = mant × 2^(exp-23)，mant 為 24 位元（或 0）。
  const F24_LOW40 = (1n << 40n) - 1n;
  const F24A = [0, 0, 0], F24B = [0, 0, 0];   // 暫存（單執行緒、運算中不重入）
  function f24Gate(f) { return ((f.cw >> 8) & 3) === 0 && (f.cw & 0x3f) === 0x3f; }
  function f24FromReg(f, p, out) {
    if (((f.tw >> (2 * p)) & 3) === TAG_EMPTY) return false;
    const r = f.regs[p], ex = r.se & 0x7fff;
    if (r.mant24 === undefined) {   // 首次遇到：由 se/m 算一次並快取（之後熱路徑零 BigInt）
      if (ex === 0) r.mant24 = r.m === 0n ? 0 : -1;
      else if (ex === 0x7fff || (r.m & F24_LOW40) !== 0n) r.mant24 = -1;
      else { const mant = Number(r.m >> 40n); r.mant24 = mant < 0x800000 ? -1 : mant; }
    }
    if (r.mant24 < 0) return false;
    out[0] = (r.se & 0x8000) !== 0;
    if (r.mant24 === 0) { out[1] = 0; out[2] = 0; return true; }
    const exp = ex - 16383;
    if (exp > 1000 || exp < -1000) return false;
    out[1] = r.mant24; out[2] = exp;
    return true;
  }
  // m32 位元 → out；回傳 1 正常、2 次常態（DE）、0 回退（inf/NaN）
  function f24FromF32(bits, out) {
    const ex = (bits >>> 23) & 0xff, fr = bits & 0x7fffff;
    out[0] = (bits >>> 31) !== 0;
    if (ex === 0xff) return 0;
    if (ex === 0) {
      if (fr === 0) { out[1] = 0; out[2] = 0; return 1; }
      let mant = fr, exp = -126;
      while (mant < 0x800000) { mant <<= 1; exp--; }
      out[1] = mant; out[2] = exp;
      return 2;
    }
    out[1] = fr | 0x800000; out[2] = ex - 127;
    return 1;
  }
  function bitlenNum(n) {   // n 為正整數 <2^53
    let bl = 0;
    if (n >= 4294967296) { bl += 32; n = Math.floor(n / 4294967296); }
    return bl + 32 - Math.clz32(n);
  }
  // 把 mant × 2^e2（mant 正整數，另加 sticky 表示其下還有非零位元）依 RC 捨入到 24 位元，
  // 寫入實體暫存器 dstP；de＝運算元次常態（設 DE）。PE/C1 與 BigInt 路徑相同。
  function f24Store(f, dstP, neg, mant, e2, sticky, de) {
    const rc = (f.cw >> 10) & 3;
    const bl = bitlenNum(mant), shift = bl - 24;
    let keep, inexact;
    if (shift > 0) {
      const div = 2 ** shift;
      keep = Math.floor(mant / div);
      const rem = mant - keep * div, half = div / 2;
      inexact = rem > 0 || sticky;
      let up = false;
      if (inexact) {
        if (rc === 0) up = rem > half || (rem === half && (sticky || (keep & 1) === 1));
        else if (rc === 1) up = neg;
        else if (rc === 2) up = !neg;
      }
      if (up) keep++;
      f.sw = (f.sw & ~SW_C1) | (up ? SW_C1 : 0);
    } else {
      keep = mant * (2 ** -shift);
      inexact = sticky;
      const up = inexact && ((rc === 1 && neg) || (rc === 2 && !neg));
      if (up) keep++;
      f.sw = (f.sw & ~SW_C1) | (up ? SW_C1 : 0);
    }
    let E = e2 + bl - 1;
    if (keep >= 0x1000000) { keep >>= 1; E++; }
    if (inexact) f.sw |= SW_PE;
    if (de) f.sw |= SW_DE;
    const r = f.regs[dstP];
    r.se = (neg ? 0x8000 : 0) | (E + 16383);
    r.mant24 = keep; r.mStale = true;
    f.tw = (f.tw & ~(3 << (2 * dstP))) | (TAG_VALID << (2 * dstP));
  }
  function f24StoreZero(f, dstP, neg, de) {
    f.sw &= ~SW_C1;
    if (de) f.sw |= SW_DE;
    const r = f.regs[dstP];
    r.se = neg ? 0x8000 : 0; r.mant24 = 0; r.mStale = true;
    f.tw = (f.tw & ~(3 << (2 * dstP))) | (TAG_ZERO << (2 * dstP));
  }
  // ARITH 鍵：0 add、1 mul、4 sub（a-b）、5 subr（b-a）、6 div（a/b）、7 divr（b/a）
  function f24Arith(f, dstP, op, a, b, de) {
    let an = a[0], am = a[1], ae = a[2], bn = b[0], bm = b[1], be = b[2];
    if (op === 4) bn = !bn;
    else if (op === 5) { const tn = an, tm = am, te = ae; an = bn; am = bm; ae = be; bn = !tn; bm = tm; be = te; }   // subr = b-a
    else if (op === 7) { const tn = an, tm = am, te = ae; an = bn; am = bm; ae = be; bn = tn; bm = tm; be = te; op = 6; }
    if (op === 1) {   // mul
      const neg = an !== bn;
      if (am === 0 || bm === 0) { f24StoreZero(f, dstP, neg, de); return true; }
      f24Store(f, dstP, neg, am * bm, ae + be - 46, false, de);
      return true;
    }
    if (op === 6) {   // div
      if (bm === 0) return false;   // 除以零（ZE/無窮）交給原路徑
      const neg = an !== bn;
      if (am === 0) { f24StoreZero(f, dstP, neg, de); return true; }
      const num = am * 134217728;   // am × 2^27 < 2^51，精確
      let q = Math.floor(num / bm);
      let rem = num - q * bm;
      while (rem < 0) { q--; rem += bm; }
      while (rem >= bm) { q++; rem -= bm; }
      f24Store(f, dstP, neg, q, ae - be - 27, rem !== 0, de);
      return true;
    }
    // add（sub/subr 已轉成帶號加法）
    if (am === 0 && bm === 0) { f24StoreZero(f, dstP, an === bn ? an : ((f.cw >> 10) & 3) === 1, de); return true; }
    if (am === 0) { f24Store(f, dstP, bn, bm, be - 23, false, de); return true; }
    if (bm === 0) { f24Store(f, dstP, an, am, ae - 23, false, de); return true; }
    if (an === bn) {
      if (ae < be) { const tm = am, te = ae; am = bm; ae = be; bm = tm; be = te; }
      const diff = ae - be;
      if (diff > 27) f24Store(f, dstP, an, am, ae - 23, true, de);
      else f24Store(f, dstP, an, am * (2 ** diff) + bm, be - 23, false, de);
      return true;
    }
    // 異號：|a|-|b|，結果符號取量值大者
    let neg = an;
    if (ae < be || (ae === be && am < bm)) {
      const tm = am, te = ae; am = bm; ae = be; bm = tm; be = te; neg = bn;
    }
    if (ae === be && am === bm) { f24StoreZero(f, dstP, ((f.cw >> 10) & 3) === 1, de); return true; }
    const diff = ae - be;
    if (diff > 27) f24Store(f, dstP, neg, am * 8 - 1, ae - 26, true, de);
    else f24Store(f, dstP, neg, am * (2 ** diff) - bm, be - 23, false, de);
    return true;
  }
  // fist/fistp m32（PC24、24 位元精確值）：回傳整數或 null（回退：超範圍/非精確）。
  // 旗標行為與 toIntStore 相同（不設 PE/C1）。
  function f24ToInt32(f, p, truncate) {
    if (!f24FromReg(f, p, F24A)) return null;
    const neg = F24A[0], mant = F24A[1], exp = F24A[2];
    if (mant === 0) return 0;
    if (exp >= 31) return null;   // 可能超範圍，交給原路徑判 IE
    const rc = truncate ? 3 : (f.cw >> 10) & 3;
    let v;
    if (exp >= 23) {
      v = mant * (2 ** (exp - 23));   // exp<31 → v<2^31，精確
    } else {
      const sh = 23 - exp;
      if (sh >= 25) {
        // |x| < 0.5：只有 RC 向下（負）/向上（正）會進到 1
        v = (rc === 1 && neg) || (rc === 2 && !neg) ? 1 : 0;
        return neg ? -v : v;
      }
      const div = 2 ** sh;
      v = Math.floor(mant / div);
      const rem = mant - v * div, half = div / 2;
      let up = false;
      if (rem > 0) {
        if (rc === 0) up = rem > half || (rem === half && (v & 1) === 1);
        else if (rc === 1) up = neg;
        else if (rc === 2) up = !neg;
      }
      if (up) v++;
    }
    if (v > 2147483648 || (v === 2147483648 && !neg)) return null;
    return neg ? -v : v;
  }

  function execX87(cpu, ins, next, mkSig, mkIll) {
    const f = cpu.fpu || (cpu.fpu = newState());
    const S = cpu.S, dv = cpu.dv;
    const b = ins.b, reg = ins.reg;
    const fault = () => { if (f.sw & SW_ES) { f.sw &= ~SW_ES; return mkSig('x87 unmasked exception (sw ' + f.sw.toString(16) + ')'); } return null; };
    const arith = (fn, a, x) => { const res = fn(a, x, precBits(f.cw), rcOf(f.cw)); res.flags.up = !!res.flags.up; if (a.dn || (x && x.dn)) res.flags.de = true; return res; };
    const unsup = () => mkIll('unsupported opcode 0x' + b.toString(16));   // 與其他未支援運算碼同樣回報 SIGILL

    // ---- 記憶體形式 ----
    if (ins.mem) {
      const a = cpu.eaOf(ins.mem);
      const rdRd = (n) => cpu.checkSpan(a >>> 0, n, NEED_R);
      const wrRd = (n) => cpu.checkSpan(a >>> 0, n, NEED_W);
      const rdF64 = () => { const o = rdRd(8); return dec64(dv.getUint32(o + 4, true), dv.getUint32(o, true)); };
      const rdF80 = () => { const o = rdRd(10); return { se: dv.getUint16(o + 8, true), m: (BigInt(dv.getUint32(o + 4, true)) << 32n) | BigInt(dv.getUint32(o, true)) }; };   // 原始形式（push 使用）
      const rdInt = (n) => {
        const o = rdRd(n);
        if (n === 2) return BigInt(dv.getInt16(o, true));
        if (n === 4) return BigInt(dv.getInt32(o, true));
        return (BigInt(dv.getInt32(o + 4, true)) << 32n) | BigInt(dv.getUint32(o, true));
      };
      const wrInt = (v, n) => {
        const o = wrRd(n);
        if (n === 2) dv.setInt16(o, Number(v), true);
        else if (n === 4) dv.setInt32(o, Number(v), true);
        else { const u = BigInt.asUintN(64, v); dv.setUint32(o, Number(u & 0xffffffffn), true); dv.setUint32(o + 4, Number(u >> 32n), true); }
      };
      // 整數存入：NaN／超範圍 → 不定整數（最小值）並設 IE
      const toIntStore = (bits, truncate) => {
        const rc = truncate ? 3 : rcOf(f.cw);
        const lim = 1n << BigInt(bits - 1);
        const x = getST(f, 0);
        if (x.k !== 'f') { raise(f, { ie: true }); return -lim; }
        const v = roundToInt(x, rc);
        if (v >= lim || v < -lim) { raise(f, { ie: true }); return -lim; }
        return v;
      };
      switch (b) {
        case 0xd8: case 0xdc: {   // 單精度／倍精度浮點：ST0 op= m32／m64，或比較
          const o = reg;
          if (b === 0xd8 && ARITH[o] && f24Gate(f)) {   // §2.111 PC24 fast path
            const k = f24FromF32(dv.getUint32(rdRd(4), true), F24B);
            if (k && f24FromReg(f, top(f), F24A) && f24Arith(f, top(f), o, F24A, F24B, false)) break;   // m32 denormal 不設 DE（與 dec32 原路徑一致）
          }
          const x = b === 0xd8 ? dec32(dv.getUint32(rdRd(4), true)) : rdF64();
          if (o === 2 || o === 3) { setCC(f, compare(f, getST(f, 0), x, false)); if (o === 3) pop(f); break; }
          const fn = ARITH[o]; if (!fn) return unsup();
          const res = arith(fn, getST(f, 0), x);
          putST(f, 0, res.r);
          if (raise(f, res.flags)) return mkSig('x87 unmasked exception');
          break;
        }
        case 0xda: case 0xde: {   // 整數 m32／m16 的算術與比較
          const x = dec64bitsInt(rdInt(b === 0xda ? 4 : 2));
          if (reg === 2 || reg === 3) { setCC(f, compare(f, getST(f, 0), x, false)); if (reg === 3) pop(f); break; }
          const fn = ARITH[reg]; if (!fn) return unsup();
          const res = arith(fn, getST(f, 0), x);
          putST(f, 0, res.r); if (raise(f, res.flags)) return mkSig('x87 unmasked exception');
          break;
        }
        case 0xd9: {
          switch (reg) {
            case 0: {   // fld m32（§2.111：精確轉換，不經 BigInt 捨入核心）
              const bits = dv.getUint32(rdRd(4), true);
              if (f24FromF32(bits, F24A)) {
                f.sw = (f.sw & ~0x3800) | (((top(f) + 7) & 7) << 11);
                const p = top(f), r = f.regs[p];
                r.mant24 = F24A[1]; r.mStale = true;
                if (F24A[1] === 0) { r.se = F24A[0] ? 0x8000 : 0; f.tw = (f.tw & ~(3 << (2 * p))) | (TAG_ZERO << (2 * p)); }
                else { r.se = (F24A[0] ? 0x8000 : 0) | (F24A[2] + 16383); f.tw = (f.tw & ~(3 << (2 * p))) | (TAG_VALID << (2 * p)); }
                break;
              }
              push(f, toE80(dec32(bits))); break;
            }
            case 2: case 3: {   // fst/fstp m32：24 位元精確且指數在 m32 範圍內直接寫位元
              if (f24FromReg(f, top(f), F24A) && (F24A[1] === 0 || (F24A[2] >= -126 && F24A[2] <= 127))) {
                const bits = F24A[1] === 0 ? (F24A[0] ? 0x80000000 : 0)
                  : ((F24A[0] ? 0x80000000 : 0) | ((F24A[2] + 127) << 23) | (F24A[1] & 0x7fffff)) >>> 0;
                dv.setUint32(wrRd(4), bits, true);
                if (reg === 3) pop(f);
                break;
              }
              const v = toF32(getST(f, 0), rcOf(f.cw), {}); dv.setUint32(wrRd(4), v, true); if (reg === 3) pop(f); break;
            }
            case 4: fldenv(cpu, f, a, ins.o16); break;
            case 5: f.cw = dv.getUint16(rdRd(2), true); break;
            case 6: fnstenv(cpu, f, a, ins.o16); break;
            case 7: dv.setUint16(wrRd(2), f.cw, true); break;
            default: return unsup();
          }
          break;
        }
        case 0xdb: {
          switch (reg) {
            case 0: push(f, fromBigInt(rdInt(4))); break;
            case 1: { const v = f24ToInt32(f, top(f), true); if (v !== null) { dv.setInt32(wrRd(4), v, true); pop(f); break; } wrInt(toIntStore(32, true), 4); pop(f); break; }
            case 2: { const v = f24ToInt32(f, top(f), false); if (v !== null) { dv.setInt32(wrRd(4), v, true); break; } wrInt(toIntStore(32, false), 4); break; }
            case 3: { const v = f24ToInt32(f, top(f), false); if (v !== null) { dv.setInt32(wrRd(4), v, true); pop(f); break; } wrInt(toIntStore(32, false), 4); pop(f); break; }
            case 5: push(f, rdF80()); break;
            case 7: { const o = wrRd(10); const r = getRaw(f, 0); dv.setUint32(o, Number(r.m & 0xffffffffn), true); dv.setUint32(o + 4, Number(r.m >> 32n), true); dv.setUint16(o + 8, r.se, true); pop(f); break; }
            default: return unsup();
          }
          break;
        }
        case 0xdd: {
          switch (reg) {
            case 0: push(f, toE80(rdF64())); break;
            case 1: { wrInt(toIntStore(64, true), 8); pop(f); break; }
            case 2: case 3: {
              const v = toF64(getST(f, 0), rcOf(f.cw), {}); const o = wrRd(8);
              dv.setUint32(o, v.lo >>> 0, true); dv.setUint32(o + 4, v.hi >>> 0, true);
              if (reg === 3) pop(f); break;
            }
            case 4: frstor(cpu, f, a, ins.o16); break;
            case 6: fnsave(cpu, f, a, ins.o16); break;
            case 7: dv.setUint16(wrRd(2), fswTop(f), true); break;
            default: return unsup();
          }
          break;
        }
        case 0xdf: {
          switch (reg) {
            case 0: push(f, fromBigInt(rdInt(2))); break;
            case 1: { wrInt(toIntStore(16, true), 2); pop(f); break; }
            case 2: { wrInt(toIntStore(16, false), 2); break; }
            case 3: { wrInt(toIntStore(16, false), 2); pop(f); break; }
            case 4: { const o = rdRd(10); const v = bcdLoad(dv, o); push(f, v === 0n && (dv.getUint8(o + 9) & 0x80) ? ZERO80(true) : fromBigInt(v)); break; }   // fbld
            case 6: {   // fbstp：依 RC 捨入到整數；超出 18 位數或非有限值 → IE，寫不定值；彈出
              const x = getST(f, 0), o = wrRd(10);
              const v = x.k === 'f' ? roundToInt(x, rcOf(f.cw)) : null;
              if (v === null || (v < 0n ? -v : v) >= 1000000000000000000n) {
                raise(f, { ie: true });
                for (let k = 0; k < 10; k++) dv.setUint8(o + k, BCD_INDEFINITE[k]);
              } else {
                // 旗標：捨入損失位元 → PE；捨入後的量值大於截斷值 → C1
                const inexact = x.e < 0 && (x.sig & ((1n << BigInt(-x.e)) - 1n)) !== 0n;
                const trunc = x.e >= 0 ? (x.sig << BigInt(x.e)) : (x.sig >> BigInt(-x.e));
                const mag = v < 0n ? -v : v;
                raise(f, { pe: inexact, up: mag > trunc });
                bcdStore(dv, o, v);
                dv.setUint8(o + 9, x.neg ? 0x80 : 0);
              }
              pop(f); break;
            }
            case 5: push(f, fromBigInt(rdInt(8))); break;
            case 7: { wrInt(toIntStore(64, false), 8); pop(f); break; }
            default: return unsup();
          }
          break;
        }
        default: return unsup();
      }
      const sig = fault(); if (sig) return sig;   // 此處只可能是被 raise 的未遮罩例外
      return next;
    }

    // ---- 暫存器形式（ST(i)） ----
    const i = ins.sti;
    switch (b) {
      case 0xd8: {   // ST0 op= ST(i)
        if (reg === 2 || reg === 3) { setCC(f, compare(f, getST(f, 0), getST(f, i), false)); if (reg === 3) pop(f); break; }
        if (ARITH[reg] && f24Gate(f) && f24FromReg(f, top(f), F24A) && f24FromReg(f, phys(f, i), F24B)
            && f24Arith(f, top(f), reg, F24A, F24B, false)) break;   // §2.111
        const fn = ARITH[reg]; if (!fn) return unsup();
        const res = arith(fn, getST(f, 0), getST(f, i)); putST(f, 0, res.r);
        if (raise(f, res.flags)) return mkSig('x87 unmasked exception');
        break;
      }
      case 0xd9: {
        if (reg === 0) {   // fld ST(i)：原地複製 se/m（§2.111，免物件配置）
          const sp = phys(f, i), src = f.regs[sp];
          f.sw = (f.sw & ~0x3800) | (((top(f) + 7) & 7) << 11);
          const p = top(f), r = f.regs[p];
          r.se = src.se; r.m = src.m; r.mant24 = src.mant24; r.mStale = src.mStale;
          const tg = ((f.tw >> (2 * sp)) & 3) === TAG_EMPTY
            ? (src.mStale ? (src.mant24 === 0 ? TAG_ZERO : TAG_VALID) : tagOf(src.se, src.m))
            : (f.tw >> (2 * sp)) & 3;
          f.tw = (f.tw & ~(3 << (2 * p))) | (tg << (2 * p));
          break;
        }
        if (reg === 1) {   // fxch：原地交換（任一為空時回退原路徑，保持 tag 重算行為）
          const p0 = phys(f, 0), pi = phys(f, i);
          if (((f.tw >> (2 * p0)) & 3) !== TAG_EMPTY && ((f.tw >> (2 * pi)) & 3) !== TAG_EMPTY) {
            const r0 = f.regs[p0], ri = f.regs[pi];
            const tse = r0.se, tm = r0.m, t24 = r0.mant24, tst = r0.mStale;
            r0.se = ri.se; r0.m = ri.m; r0.mant24 = ri.mant24; r0.mStale = ri.mStale;
            ri.se = tse; ri.m = tm; ri.mant24 = t24; ri.mStale = tst;
            const t0 = (f.tw >> (2 * p0)) & 3, ti = (f.tw >> (2 * pi)) & 3;
            f.tw = (f.tw & ~(3 << (2 * p0)) & ~(3 << (2 * pi))) | (ti << (2 * p0)) | (t0 << (2 * pi));
            break;
          }
          const x = getRaw(f, 0), y = getRaw(f, i); setRaw(f, phys(f, 0), y); setRaw(f, phys(f, i), x); break;
        }
        if (reg === 2) { if (i === 0) break; return unsup(); }                    // fnop
        if (reg === 4) {
          switch (i) {
            case 0: { f.regs[top(f)].se ^= 0x8000; break; }   // fchs（tag 不受符號影響）
            case 1: { f.regs[top(f)].se &= 0x7fff; break; }   // fabs
            case 4: { setCC(f, compare(f, getST(f, 0), dec80(0, 0n), false)); break; }               // ftst（有序比較）
            case 5: fxam(f, getRaw(f, 0)); break;                                                     // fxam
            default: return unsup();
          }
          break;
        }
        if (reg === 5) { const c = CONST[0xe8 + i]; if (c) { push(f, c); break; } return unsup(); }   // 常數（d9 e8..ee）
        if (reg === 6) {   // f4 fxtract、f5 fprem1、f6 fdecstp、f7 fincstp；其餘為超越函數
          switch (i) {
            case 0: trans(f, 'f2xm1'); break;
            case 1: trans(f, 'fyl2x'); break;
            case 2: trans(f, 'fptan'); break;
            case 3: trans(f, 'fpatan'); break;
            case 4: fxtract(f); break;
            case 5: fprem(f, 1); break;
            case 6: f.sw = (f.sw & ~0x3800) | (((top(f) + 7) & 7) << 11); break;   // fdecstp
            case 7: f.sw = (f.sw & ~0x3800) | (((top(f) + 1) & 7) << 11); break;   // fincstp
            default: return unsup();
          }
          break;
        }
        if (reg === 7) {   // f8 fprem、fa fsqrt、fb fsincos（未實作）、fc frndint、fd fscale；其餘為超越函數
          switch (i) {
            case 0: fprem(f, 0); break;                                                   // fprem（截斷）
            case 2: { const res = sqrtOp(getST(f, 0), precBits(f.cw), rcOf(f.cw)); res.flags.up = !!res.flags.up; putST(f, 0, res.r); if (raise(f, res.flags)) return mkSig('x87 unmasked exception'); break; }
            case 1: trans(f, 'fyl2xp1'); break;
            case 3: trans(f, 'fsincos'); break;
            case 6: trans(f, 'fsin'); break;
            case 7: trans(f, 'fcos'); break;
            case 4: frndint(f); break;
            case 5: fscale(f); break;
            default: return unsup();
          }
          break;
        }
        return unsup();   // fsin fcos（reg 6/7 的其餘）與 f2xm1 等
      }
      case 0xda: {
        if (reg <= 3) {   // fcmovb／e／be／u
          const cond = [S[10] !== 0, S[8] !== 0, S[10] !== 0 || S[8] !== 0, S[18] !== 0][reg];
          if (cond) setRaw(f, phys(f, 0), getRaw(f, i));
          break;
        }
        if (reg === 5 && i === 1) { setCC(f, compare(f, getST(f, 0), getST(f, 1), true)); pop(f); pop(f); break; }   // fucompp
        return unsup();
      }
      case 0xdb: {
        if (reg <= 3) {   // fcmovnb／ne／nbe／nu
          const cond = [S[10] === 0, S[8] === 0, S[10] === 0 && S[8] === 0, S[18] === 0][reg];
          if (cond) setRaw(f, phys(f, 0), getRaw(f, i));
          break;
        }
        if (reg === 4 && (i === 0 || i === 1 || i === 4)) break;   // fneni／fndisi／fnsetpm：8087／287 遺留指令，之後的處理器當作空指令
        if (reg === 4 && i === 2) { f.sw &= ~0x80ff; break; }                    // fnclex
        if (reg === 4 && i === 3) { ninit(f); break; }                          // fninit
        if (reg === 5 || reg === 6) {                                           // fucomi／fcomi
          setFlagsFromRel(S, compare(f, getST(f, 0), getST(f, i), reg === 5));
          break;
        }
        return unsup();
      }
      case 0xdc: {   // ST(i) op= ST0（反向對應見 ARITH_DC）；reg 2/3 = fcom/fcomp ST(i)（§2.149 補齊，原本誤丟 unsupported）
        if (reg === 2 || reg === 3) { setCC(f, compare(f, getST(f, 0), getST(f, i), false)); if (reg === 3) pop(f); break; }
        if (ARITH[ARITH_DC[reg]] && f24Gate(f) && f24FromReg(f, phys(f, i), F24A) && f24FromReg(f, top(f), F24B)
            && f24Arith(f, phys(f, i), ARITH_DC[reg], F24A, F24B, false)) break;   // §2.111
        const fn = ARITH[ARITH_DC[reg]]; if (fn === undefined) return unsup();
        const res = arith(fn, getST(f, i), getST(f, 0)); putST(f, i, res.r);
        if (raise(f, res.flags)) return mkSig('x87 unmasked exception');
        break;
      }
      case 0xdd: {
        if (reg === 0) { const p = phys(f, i); f.tw |= (TAG_EMPTY << (2 * p)); break; }   // ffree
        if (reg === 2 || reg === 3) {   // fst/fstp ST(i)：原地複製（來源空時回退）
          const p0 = top(f), pi = phys(f, i);
          if (((f.tw >> (2 * p0)) & 3) !== TAG_EMPTY) {
            const src = f.regs[p0], r = f.regs[pi];
            r.se = src.se; r.m = src.m; r.mant24 = src.mant24; r.mStale = src.mStale;
            f.tw = (f.tw & ~(3 << (2 * pi))) | (((f.tw >> (2 * p0)) & 3) << (2 * pi));
            if (reg === 3) pop(f);
            break;
          }
          setRaw(f, pi, getRaw(f, 0)); if (reg === 3) pop(f); break;
        }
        if (reg === 4 || reg === 5) { setCC(f, compare(f, getST(f, 0), getST(f, i), true)); if (reg === 5) pop(f); break; }   // fucom／fucomp
        return unsup();
      }
      case 0xde: {   // ST(i) op= ST0，然後彈出
        if (reg === 3 && i === 1) { setCC(f, compare(f, getST(f, 0), getST(f, 1), false)); pop(f); pop(f); break; }   // fcompp
        if (ARITH[ARITH_DC[reg]] && f24Gate(f) && f24FromReg(f, phys(f, i), F24A) && f24FromReg(f, top(f), F24B)
            && f24Arith(f, phys(f, i), ARITH_DC[reg], F24A, F24B, false)) { pop(f); break; }   // §2.111
        const fn = ARITH[ARITH_DC[reg]]; if (fn === undefined) return unsup();
        const res = arith(fn, getST(f, i), getST(f, 0)); putST(f, i, res.r); pop(f);
        if (raise(f, res.flags)) return mkSig('x87 unmasked exception');
        break;
      }
      case 0xdf: {
        if (reg === 4 && i === 0) { S[0] = (S[0] & ~0xffff) | fswTop(f); break; }   // fnstsw ax
        if (reg === 0) { f.tw |= TAG_EMPTY << (2 * phys(f, i)); pop(f); break; }   // ffreep（未列在手冊，部分編譯器會用）
        if (reg === 5 || reg === 6) { setFlagsFromRel(S, compare(f, getST(f, 0), getST(f, i), reg === 5)); pop(f); break; }   // fucomip／fcomip
        return unsup();
      }
      default: return unsup();
    }
    const sig = fault(); if (sig) return sig;
    return next;
  }
  function toE80(x) { return x.k === 'n' ? { se: 0x7fff, m: 0xc000000000000000n } : x.k === 'i' ? INF80(x.neg) : (x.sig === 0n ? ZERO80(x.neg) : packF(x.neg, x.sig, x.e, false, 64, 0).r); }
  function dec64bitsInt(v) { return v === 0n ? { k: 'f', neg: false, sig: 0n, e: 0 } : { k: 'f', neg: v < 0n, sig: v < 0n ? -v : v, e: 0 }; }
  function fscale(f) {   // ST0 × 2^trunc(ST1)
    const x = getST(f, 0), y = getST(f, 1);
    if (x.k !== 'f' || x.sig === 0n) { if (x.k === 'n' || y.k === 'n') putST(f, 0, nanOut(x, y).r); return; }
    if (y.k === 'n') { putST(f, 0, nanOut(x, y).r); return; }
    let n;   // 整數部分（超出範圍時夾住，結果會溢位或下溢）
    if (y.k === 'i') n = y.neg ? -100000 : 100000;
    else if (y.sig === 0n) n = 0;
    else if (y.e >= 0) n = y.neg ? -100000 : 100000;
    else { const t = y.sig >> BigInt(-y.e); n = Math.max(-100000, Math.min(100000, Number(y.neg ? -t : t))); }
    const res = packF(x.neg, x.sig, x.e + n, false, 64, rcOf(f.cw));
    putST(f, 0, res.r);
    raise(f, res.flags);
  }
  function fxtract(f) {
    const x = getST(f, 0);
    if (x.k !== 'f' || x.sig === 0n) { push(f, { se: x.neg ? 0x8000 : 0, m: 0n }); return; }
    const E = x.e + bitlen(x.sig) - 1;
    const sigR = packF(x.neg, x.sig, -(bitlen(x.sig) - 1), false, 64, 0).r;   // 有效數（1 ≤ |v| < 2）
    putST(f, 0, sigR);
    push(f, fromBigInt(BigInt(E)));
  }
  function frndint(f) {
    f.sw &= ~SW_C1;   // 沒有捨入進位時 C1 清為 0
    const x = getST(f, 0);
    if (x.k === 'n') { putST(f, 0, nanOut(x, x).r); raise(f, { ie: !!x.snan }); return; }   // NaN：轉成 QNaN（SNaN 設 IE）
    if (x.k !== 'f' || x.e >= 0) return;                // 無窮、零與已是整數者不變
    const v = roundToInt(x, rcOf(f.cw));
    putST(f, 0, v === 0n ? ZERO80(x.neg) : fromBigInt(v));
    const sh = BigInt(-x.e), tr = x.sig >> sh;   // 截斷值；捨入後量值增加 → C1
    const inexact = (x.sig & ((1n << sh) - 1n)) !== 0n;
    raise(f, { pe: inexact, up: (v < 0n ? -v : v) > tr });
  }
  function fswTop(f) { return f.sw & 0xffff; }
  function ninit(f) { f.cw = CW_DEFAULT; f.sw = 0; f.tw = 0xffff; }
  // 環境（32 位元保護模式，fnstenv 28 位元組）
  function fnstenv(cpu, f, a, o16) {
    const o = cpu.checkSpan(a >>> 0, o16 ? 14 : 28, NEED_W), dv = cpu.dv;
    if (o16) { dv.setUint16(o, f.cw, true); dv.setUint16(o + 2, f.sw & 0xffff, true); dv.setUint16(o + 4, f.tw, true); dv.setUint16(o + 6, f.fip & 0xffff, true); dv.setUint16(o + 8, 0, true); dv.setUint16(o + 10, f.fdp & 0xffff, true); dv.setUint16(o + 12, 0, true); }
    else {
      dv.setUint16(o, f.cw, true); dv.setUint16(o + 4, f.sw & 0xffff, true); dv.setUint16(o + 8, f.tw, true);
      dv.setUint32(o + 12, f.fip >>> 0, true); dv.setUint32(o + 16, 0, true); dv.setUint32(o + 20, f.fdp >>> 0, true); dv.setUint32(o + 24, 0, true);
    }
    f.cw |= 0x3f;   // 存完後遮罩所有例外（FNSTENV 的行為）
  }
  function fldenv(cpu, f, a, o16) {
    const o = cpu.checkSpan(a >>> 0, o16 ? 14 : 28, NEED_R), dv = cpu.dv;
    if (o16) { f.cw = dv.getUint16(o, true); f.sw = dv.getUint16(o + 2, true); f.tw = dv.getUint16(o + 4, true); f.fip = dv.getUint16(o + 6, true); f.fdp = dv.getUint16(o + 10, true); }
    else { f.cw = dv.getUint16(o, true); f.sw = dv.getUint16(o + 4, true); f.tw = dv.getUint16(o + 8, true); f.fip = dv.getUint32(o + 12, true); f.fdp = dv.getUint32(o + 20, true); }
  }
  function fnsave(cpu, f, a, o16) {
    const base = o16 ? 14 : 28;
    fnstenv(cpu, f, a, o16);
    const o = cpu.checkSpan(a >>> 0, base + 80, NEED_W), dv = cpu.dv;
    for (let k = 0; k < 8; k++) {
      const r = getRaw(f, k), p = o + base + 10 * k;
      dv.setUint32(p, Number(r.m & 0xffffffffn), true); dv.setUint32(p + 4, Number(r.m >> 32n), true); dv.setUint16(p + 8, r.se, true);
    }
    ninit(f);
  }
  function frstor(cpu, f, a, o16) {
    const base = o16 ? 14 : 28;
    fldenv(cpu, f, a, o16);
    const o = cpu.checkSpan(a >>> 0, base + 80, NEED_R), dv = cpu.dv;
    for (let k = 0; k < 8; k++) {
      const p = o + base + 10 * k;
      setRaw(f, phys(f, k), { se: dv.getUint16(p + 8, true), m: (BigInt(dv.getUint32(p + 4, true)) << 32n) | BigInt(dv.getUint32(p, true)) });
    }
  }

  // fxsave／fxrstor（512 位元組）：CW SW 摘要標籤、FOP、FIP／FDP（未模擬，寫 0）、MXCSR（狀態區 slot 26）、ST(i) 於 32+16i、XMM 於 160+16i（狀態區 slot 32..63）
  function fxState(cpu, ins, next) {
    const f = cpu.fpu || (cpu.fpu = newState());
    const a = cpu.eaOf(ins.mem) >>> 0, dv = cpu.dv;
    if (ins.save) {
      const o = cpu.checkSpan(a, 512, NEED_W);
      for (let k = 0; k < 512; k++) dv.setUint8(o + k, 0);
      dv.setUint16(o, f.cw, true); dv.setUint16(o + 2, f.sw & 0xffff, true);
      let abr = 0;
      for (let p = 0; p < 8; p++) if (((f.tw >> (2 * p)) & 3) !== TAG_EMPTY) abr |= 1 << p;
      dv.setUint8(o + 4, abr);
      dv.setUint32(o + 8, f.fip >>> 0, true); dv.setUint32(o + 16, f.fdp >>> 0, true);
      dv.setUint32(o + 24, cpu.S[26] >>> 0, true); dv.setUint32(o + 28, 0xffff, true);
      for (let i = 0; i < 8; i++) for (let j = 0; j < 4; j++) dv.setInt32(o + 160 + 16 * i + 4 * j, cpu.S[32 + 4 * i + j], true);
      for (let i = 0; i < 8; i++) {
        const r = getRaw(f, i), p = o + 32 + 16 * i;
        dv.setUint32(p, Number(r.m & 0xffffffffn), true); dv.setUint32(p + 4, Number(r.m >> 32n), true); dv.setUint16(p + 8, r.se, true);
      }
    } else {
      const o = cpu.checkSpan(a, 512, NEED_R);
      f.cw = dv.getUint16(o, true); f.sw = dv.getUint16(o + 2, true);
      cpu.S[26] = dv.getInt32(o + 24, true);
      for (let i = 0; i < 8; i++) for (let j = 0; j < 4; j++) cpu.S[32 + 4 * i + j] = dv.getInt32(o + 160 + 16 * i + 4 * j, true);
      f.fip = dv.getUint32(o + 8, true); f.fdp = dv.getUint32(o + 16, true);
      const abr = dv.getUint8(o + 4);
      const vals = [];
      for (let i = 0; i < 8; i++) {
        const p = o + 32 + 16 * i;
        vals.push({ se: dv.getUint16(p + 8, true), m: (BigInt(dv.getUint32(p + 4, true)) << 32n) | BigInt(dv.getUint32(p, true)) });
      }
      let tw = 0;
      const t = top(f);
      for (let i = 0; i < 8; i++) {
        const phys = (t + i) & 7;
        const v = vals[i];
        f.regs[phys] = { se: v.se, m: v.m };
        const tag = (abr >> phys) & 1 ? tagOf(v.se, v.m) : TAG_EMPTY;
        tw |= tag << (2 * phys);
      }
      f.tw = tw;
    }
    return next;
  }

  return {
    execX87, fxState,
    trigMirror, mathMirror, mathFast, mathExact: (name, x, y, rc) => { const f = newState(); f.cw = 0x037f | (rc << 10); if (y) push(f, y); else push(f, ZERO80(false)); push(f, x); NOFAST = true; try { f.sw &= ~SW_PE; trans(f, name); } finally { NOFAST = false; } return { r: getRaw(f, 0), flags: { pe: !!(f.sw & SW_PE), up: !!(f.sw & SW_C1) } }; }, trigFast, tanFast, tanExact: (x, rc) => { const [sv, cv] = sinCosAbs(fixedAbs(x)); return fixedOut(divF(x.neg ? -sv : sv, cv), rc); }, trigExact: (x, cos, rc) => { const [s, c] = sinCosAbs(fixedAbs(x)); return fixedOut(cos ? c : x.neg ? -s : s, rc); },   // 測試用：兩條算法比對
    newState, dec80, dec32, dec64, roundToInt, toF32, toF64, addOp, mulOp, divOp, sqrtOp, cmp, packF, fromBigInt,
    tagOf, bitlen, isqrt, INF80, ZERO80, DEF_NAN,
    SW_IE, SW_DE, SW_ZE, SW_OE, SW_UE, SW_PE, SW_SF, SW_ES, SW_C0, SW_C1, SW_C2, SW_C3, CW_DEFAULT,
    TAG_VALID, TAG_ZERO, TAG_SPECIAL, TAG_EMPTY,
  };
}));
