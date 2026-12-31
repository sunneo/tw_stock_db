// x86 子集（32 位元）：解碼＋直譯器＋基本區塊掃描。這是 L-M2 的原型，不是完整的 x86 模擬器。
// 作業系統無關：中斷（int n）只經 opts.onInt 掛鉤交給外面（Linux ABI 在 linux_abi.js）。
//
// 支援的指令（運算元寬度 8 或 32；8 位元只支援暫存器的低／高位元組與記憶體）：
//   舊的固定形式（原本的 L-M1 子集，JIT 也保留這些形式）：
//     B8+r imm32            mov r32, imm32
//     40+r / 48+r           inc / dec r32（不改 CF）
//     50+r / 58+r           push / pop r32（pop esp：esp 取得載入的值，不再加 4）
//     01 /r（mod=11）39 /r  add / cmp r/m32, r32
//     83 /0 /5 /7 ib（mod=11）add / sub / cmp r/m32, imm8
//     89 /r  8B /r          mov（mod=11；或 mod=00 且 base 是 [reg]，不含 ESP／EBP）
//     70..7F cb、EB cb、E9 cd、0F 80..8F cd   jcc／jmp（cc 10、11＝PF 不支援）
//     E8 cd                 call rel32
//     FF /2（mod=11）        call r32（動態目標，B3）
//     C3                    ret
//     CD ib                 int ib（交給 onInt）
//   通用的 ModRM／SIB／位移（kind='gx' 的 ins）：
//     00..3D（加減與位元的八種 ALU，全部 Eb/Ev/Gb/Gv/AL/eAX 形式）、80／81／83 群組 1
//     84／85 test、A8／A9 test、86／87 與 91..97 xchg、88..8B mov、B0..B7 mov r8,imm8、C6／C7 mov r/m,imm
//     8D lea、C0／C1／D0／D1／D2／D3 移位（rol ror shl shr sar）、F6／F7 群組 3（test not neg mul imul div idiv）
//     FE／FF /0 /1 inc dec、FF /6 push、8F /0 pop、68／6A push imm、69／6B／0F AF imul
//     0F 40..4F cmovcc、0F 90..9F setcc、0F B6／BE movzx／movsx（8 位元來源）
//     98 cwde、99 cdq、90 nop（含 66 90、0F 1F 多位元組 nop）、F4 hlt（執行時丟錯）
// 其他一律丟出 "unsupported opcode …" 並附上位址與前 8 個位元組。
//
// 狀態區（客體記憶體最後 64 位元組）：slot 0..7 = EAX ECX EDX EBX ESP EBP ESI EDI；8..11 = ZF SF CF OF（0/1）；12 = 待處理的中斷向量（0＝無）。
// 旗標只實作 ZF SF CF OF（沒有 PF／AF）。
//
// 未定義的旗標：mul／imul 的 ZF、SF 由低 32 位元結果算出；8 位元移位不支援；div／idiv 不改旗標。
// 這些選擇直譯器與 JIT 相同，所以比對兩者時不會因為未定義的旗標而分歧。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); module.exports.source = factory; } else { root.WineX86Subset = factory(); root.WineX86Subset.source = factory; }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 狀態區 20 個 slot（80 位元組）：0..7 暫存器、8..11 旗標、12 待處理中斷、13 串接深度、14 燃料、
  // 15 GS 段基底（set_thread_area 設定）、16 GS 選擇子、17 方向旗標 DF（0／1）。18..19 保留。
  const STATE_BYTES = 640;   // slot 0..31 同前；32..63 = XMM0..7；64..67 = x87 mirror cw/sw/tw/valid；68+2p/69+2p = ST 實體暫存器 mant24/se（§2.147）；84+2p/85+2p = f64 bits lo/hi、slot 100 = f64 有效 mask（§2.149）；101+2p/102+2p = 80 位元 mantissa m64 lo/hi（§2.208，mant24=-1 且無 f64 mask 時 fist64 exact 用）；118..120 = dynChain hit/miss/deep 計數（§2.416，opt-in chainStats）；128..159 = MM0..7（每個 4 格）
  const SLOT_GSBASE = 15, SLOT_GSSEL = 16, SLOT_DF = 17;
  // FS（G4）：基底 20、選擇子 21；set_thread_area 的表項目（GDT 6..8）在 22..24，載入 gs／fs 時複製到上面的基底
  const SLOT_FSBASE = 20, SLOT_FSSEL = 21, SLOT_TLS0 = 22;
  const SLOT_RDTSC = 25;   // rdtsc 的計數器（狀態區，直譯器與 JIT 共用同一份）
  const CACHE_ENTRIES = 2048;  // 返回快取（B3）預設槽數：{eip, 表索引} 直接映射，放在狀態區之下；§2.418 chainEntries knob（opts 或 SAMPLER_CHAIN_ENTRIES，64..16384 的 2 次冪）；§2.420 預設 256→1024（WinQuake 兩對 A/B：chain miss -35.6%/-28.6%、hit 率 53–54%→70%、busy 中位 -0.9%、compileMs 持平，代價客體上限 -6KB）；§2.429 預設 1024→2048（WinQuake 兩臂 busy 不輸 1024、chain miss 再 -31% 級；Diablo sanity 進城、chainPublish 2066>1024 槽、hit 率 93.2%，代價客體上限再 -8KB）
  const HALT = 0xdeadbee0 >>> 0;  // 客體的「返回位址」哨兵：eip 到這裡就停
  const MAX_BLOCK = 256;
  // 燃料與停止旗標（狀態區 slot 14）：每個迴圈回邊、每條直譯指令扣 1；≤0 就帶著完整狀態回分派器。
  // 外部要求停止時寫入 STOP_VAL（遠小於 STOP_THRESH），分派器看到就停下來，與用完額度分開回報。
  const FUEL_SLOT = 14;
  const STOP_VAL = -0x40000000;
  const STOP_THRESH = -0x20000000;
  const DEFAULT_STACK_FLOOR = 0x8000;   // 客體堆疊的下限：ESP 不得低於此位址（否則是明確的堆疊溢位錯誤）
  const MAX_CACHE_ENTRIES = 65536;      // 解碼快取與命中計數的上限（超過就清空）

  // 客體層級的錯誤（堆疊溢位、越界、無效位址、被要求停止）。訊息說明原因。
  class GuestFault extends Error {
    constructor(msg) { super(msg); this.name = 'GuestFault'; }
  }
  // 會變成信號的客體錯誤（G3-2）：sig 為 Linux 信號編號，code 為 si_code，addr 為 si_addr（不知道時為 -1）。
  // 名字仍是 GuestFault、訊息不變：沒有處理器時照舊丟出給主機。
  class GuestSignal extends GuestFault {
    constructor(sig, code, addr, msg) { super(msg); this.sig = sig; this.code = code; this.addr = addr; }
  }
  const SIG_ILL = 4, SIG_FPE = 8, SIG_SEGV = 11;
  // x87 語意（x87.js）：node 用 require；瀏覽器載入時為全域 WineX87
  const X87 = (typeof require === 'function') ? require('./x87.js') : (typeof self !== 'undefined' ? self : this).WineX87;
  const PROT_PAGE = 4096, NEED_R = 1, NEED_W = 2, NEED_X = 4;   // 存取需求位元（與 PROT_READ／WRITE／EXEC 同值）
  const PROT_MAPPED = 8;   // 頁權限表的「已映射」位元：區分 SEGV_MAPERR（未映射）與 SEGV_ACCERR（映射了但權限不符，例如 PROT_NONE）
  const SEGV_MAPERR = 1, SEGV_ACCERR = 2;

  function hex(n) { return '0x' + (n >>> 0).toString(16); }
  function hex2(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }

  // jcc 條件碼（x86 的 0..15 編號）。-1 表示 jmp。10、11（PF）不支援。
  // ── SIMD 語意（MMX／SSE～SSE4.2／AES／PCLMUL／SHA／GFNI／3DNow!）─────────────────
  // 暫存器：XMM0..7 在狀態區 slot 32..63；MM0..7 在 slot 128..159（每個 4 格，只用低 8 位元組，高 8 位元組恆 0）。
  // 整數運算以「寬度 n＝8（MMX）或 16（XMM）」通用實作；浮點以位元判斷 NaN（傳遞規則與硬體相同）。
  // 不模擬：MXCSR 例外旗標、DAZ／FTZ、f64 運算的導向捨入（f32 運算與所有轉整數有模擬）。
  const MM_SLOT = 128;
  // 0F 對照表中「無前綴＝MMX 暫存器」的運算碼
  const isMmxOp = (b2, pfx) => pfx === '' && ((b2 >= 0x60 && b2 <= 0x76 && b2 !== 0x6c && b2 !== 0x6d) || b2 === 0x7e || b2 === 0x7f
    || b2 === 0xc4 || b2 === 0xc5 || (b2 >= 0xd1 && b2 <= 0xfe && b2 !== 0xd6 && b2 !== 0xe6 && b2 !== 0xf0));
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const VIEWS = { i8: Int8Array, u8: Uint8Array, i16: Int16Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, i64: BigInt64Array, u64: BigUint64Array, f32: Float32Array, f64: Float64Array };
  const V = (b, t) => new VIEWS[t](b.buffer, 0, 16 / VIEWS[t].BYTES_PER_ELEMENT);
  const vec = () => new Uint8Array(16);
  // 逐元素：n 位元組內的元素個數
  const lanes2 = (t, n, d, s, fn) => { const r = vec(), a = V(d, t), b = V(s, t), o = V(r, t), c = n / VIEWS[t].BYTES_PER_ELEMENT; for (let i = 0; i < c; i++) o[i] = fn(a[i], b[i], i); return r; };
  // 打包：前半取自 d、後半取自 s
  const pack = (from, to, n, d, s, lo, hi) => { const r = vec(), o = V(r, to), a = V(d, from), b = V(s, from), c = n / VIEWS[from].BYTES_PER_ELEMENT; for (let i = 0; i < c; i++) { o[i] = clamp(a[i], lo, hi); o[c + i] = clamp(b[i], lo, hi); } return r; };
  const unpack = (t, n, hi, d, s) => { const r = vec(), o = V(r, t), a = V(d, t), b = V(s, t), h = n / VIEWS[t].BYTES_PER_ELEMENT / 2; for (let i = 0; i < h; i++) { o[2 * i] = a[(hi ? h : 0) + i]; o[2 * i + 1] = b[(hi ? h : 0) + i]; } return r; };
  // 水平相加減
  const horiz = (t, n, d, s, fn) => { const r = vec(), o = V(r, t), a = V(d, t), b = V(s, t), h = n / VIEWS[t].BYTES_PER_ELEMENT / 2; for (let i = 0; i < h; i++) { o[i] = fn(a[2 * i], a[2 * i + 1]); o[h + i] = fn(b[2 * i], b[2 * i + 1]); } return r; };
  // 移位：kind 'l' 左、'r' 邏輯右、'a' 算術右
  const shiftVec = (kind, bits, n, d, count) => {
    const t = bits === 16 ? 'u16' : bits === 32 ? 'u32' : 'u64', r = vec(), a = V(d, t), o = V(r, t), c = n * 8 / bits;
    for (let i = 0; i < c; i++) {
      if (bits === 64) { o[i] = count > 63 ? 0n : kind === 'l' ? BigInt.asUintN(64, a[i] << BigInt(count)) : a[i] >> BigInt(count); continue; }
      if (kind === 'a') { const s = bits === 16 ? (a[i] << 16) >> 16 : a[i] | 0; o[i] = s >> Math.min(count, bits - 1); }
      else o[i] = count >= bits ? 0 : kind === 'l' ? a[i] << count : a[i] >>> count;
    }
    return r;
  };
  const byteShift = (d, n, left) => { const r = vec(); for (let i = 0; i < 16; i++) { const j = left ? i - n : i + n; if (j >= 0 && j < 16) r[i] = d[j]; } return r; };
  // 整數二元運算（MMX／XMM 共用）。回傳 null＝不是整數二元運算。
  const intBinary = (b2, n, d, s) => {
    switch (b2) {
      case 0x60: return unpack('u8', n, false, d, s);
      case 0x61: return unpack('u16', n, false, d, s);
      case 0x62: return unpack('u32', n, false, d, s);
      case 0x68: return unpack('u8', n, true, d, s);
      case 0x69: return unpack('u16', n, true, d, s);
      case 0x6a: return unpack('u32', n, true, d, s);
      case 0x6c: return unpack('u64', n, false, d, s);
      case 0x6d: return unpack('u64', n, true, d, s);
      case 0x63: return pack('i16', 'i8', n, d, s, -128, 127);
      case 0x67: return pack('i16', 'u8', n, d, s, 0, 255);
      case 0x6b: return pack('i32', 'i16', n, d, s, -32768, 32767);
      case 0x64: return lanes2('i8', n, d, s, (a, b) => a > b ? -1 : 0);
      case 0x65: return lanes2('i16', n, d, s, (a, b) => a > b ? -1 : 0);
      case 0x66: return lanes2('i32', n, d, s, (a, b) => a > b ? -1 : 0);
      case 0x74: return lanes2('i8', n, d, s, (a, b) => a === b ? -1 : 0);
      case 0x75: return lanes2('i16', n, d, s, (a, b) => a === b ? -1 : 0);
      case 0x76: return lanes2('i32', n, d, s, (a, b) => a === b ? -1 : 0);
      case 0xd4: return lanes2('u64', n, d, s, (a, b) => a + b);
      case 0xd5: return lanes2('i16', n, d, s, (a, b) => Math.imul(a, b));
      case 0xd8: return lanes2('u8', n, d, s, (a, b) => clamp(a - b, 0, 255));
      case 0xd9: return lanes2('u16', n, d, s, (a, b) => clamp(a - b, 0, 65535));
      case 0xda: return lanes2('u8', n, d, s, (a, b) => Math.min(a, b));
      case 0xdb: return lanes2('u32', n, d, s, (a, b) => a & b);
      case 0xdc: return lanes2('u8', n, d, s, (a, b) => clamp(a + b, 0, 255));
      case 0xdd: return lanes2('u16', n, d, s, (a, b) => clamp(a + b, 0, 65535));
      case 0xde: return lanes2('u8', n, d, s, (a, b) => Math.max(a, b));
      case 0xdf: return lanes2('u32', n, d, s, (a, b) => ~a & b);
      case 0xe0: return lanes2('u8', n, d, s, (a, b) => (a + b + 1) >> 1);
      case 0xe3: return lanes2('u16', n, d, s, (a, b) => (a + b + 1) >> 1);
      case 0xe4: return lanes2('u16', n, d, s, (a, b) => Math.imul(a, b) >>> 16);
      case 0xe5: return lanes2('i16', n, d, s, (a, b) => Math.imul(a, b) >> 16);
      case 0xe8: return lanes2('i8', n, d, s, (a, b) => clamp(a - b, -128, 127));
      case 0xe9: return lanes2('i16', n, d, s, (a, b) => clamp(a - b, -32768, 32767));
      case 0xea: return lanes2('i16', n, d, s, (a, b) => Math.min(a, b));
      case 0xeb: return lanes2('u32', n, d, s, (a, b) => a | b);
      case 0xec: return lanes2('i8', n, d, s, (a, b) => clamp(a + b, -128, 127));
      case 0xed: return lanes2('i16', n, d, s, (a, b) => clamp(a + b, -32768, 32767));
      case 0xee: return lanes2('i16', n, d, s, (a, b) => Math.max(a, b));
      case 0xef: return lanes2('u32', n, d, s, (a, b) => a ^ b);
      case 0xf4: { const r = vec(), o = V(r, 'u64'), a = V(d, 'u32'), b = V(s, 'u32'); for (let i = 0; i < n / 8; i++) o[i] = BigInt(a[2 * i]) * BigInt(b[2 * i]); return r; }
      case 0xf5: { const r = vec(), o = V(r, 'i32'), a = V(d, 'i16'), b = V(s, 'i16'); for (let i = 0; i < n / 4; i++) o[i] = a[2 * i] * b[2 * i] + a[2 * i + 1] * b[2 * i + 1]; return r; }
      case 0xf6: { const r = vec(), o = V(r, 'u16'); for (let q = 0; q < n / 8; q++) { let sum = 0; for (let i = 0; i < 8; i++) sum += Math.abs(d[8 * q + i] - s[8 * q + i]); o[4 * q] = sum; } return r; }
      case 0xf8: return lanes2('u8', n, d, s, (a, b) => a - b);
      case 0xf9: return lanes2('u16', n, d, s, (a, b) => a - b);
      case 0xfa: return lanes2('u32', n, d, s, (a, b) => a - b);
      case 0xfb: return lanes2('u64', n, d, s, (a, b) => a - b);
      case 0xfc: return lanes2('u8', n, d, s, (a, b) => a + b);
      case 0xfd: return lanes2('u16', n, d, s, (a, b) => a + b);
      case 0xfe: return lanes2('u32', n, d, s, (a, b) => a + b);
      default: return null;
    }
  };
  // ── 浮點輔助 ──
  const fsc = new DataView(new ArrayBuffer(8));
  const isNaN32 = (u) => (u & 0x7f800000) === 0x7f800000 && (u & 0x007fffff) !== 0;
  const f32of = (u) => { fsc.setUint32(0, u, true); return fsc.getFloat32(0, true); };
  const u32of = (f) => { fsc.setFloat32(0, f, true); return fsc.getUint32(0, true); };
  const isNaN64 = (u) => (u & 0x7ff0000000000000n) === 0x7ff0000000000000n && (u & 0x000fffffffffffffn) !== 0n;
  const f64of = (u) => { fsc.setBigUint64(0, u, true); return fsc.getFloat64(0, true); };
  const u64of = (f) => { fsc.setFloat64(0, f, true); return fsc.getBigUint64(0, true); };
  const DEF32 = 0xffc00000, DEF64 = 0xfff8000000000000n;
  const step32 = (u, up) => { if ((u & 0x7fffffff) === 0) return up ? 1 : 0x80000001; return ((u & 0x80000000) === 0) === up ? (u + 1) >>> 0 : (u - 1) >>> 0; };
  // 把最近捨入的 f32 結果依 MXCSR.RC 修正；err＝(精確值 − 結果) 的正負號
  const directed32 = (r, err, rc) => {
    if (rc === 0 || err === 0 || err !== err) return u32of(r);
    let u = u32of(r);
    if (r === Infinity || r === -Infinity) {   // 溢位：往零方向時停在最大有限值
      if (rc === 3 || (rc === 1 && r > 0) || (rc === 2 && r < 0)) return r > 0 ? 0x7f7fffff : 0xff7fffff;
      return u;
    }
    if (rc === 1) return err < 0 ? step32(u, false) : u;
    if (rc === 2) return err > 0 ? step32(u, true) : u;
    if (r > 0 && err < 0) return step32(u, false);
    if (r < 0 && err > 0) return step32(u, true);
    if (r === 0) return u;
    return u;
  };
  const ARITH = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b };
  // f32 二元運算（位元進出）。minmax：任一 NaN 或兩個都是零時回傳第二個運算元
  const op32 = (op, ua, ub, rc) => {
    const a = f32of(ua), b = f32of(ub);
    if (op === 'min') return (isNaN32(ua) || isNaN32(ub)) ? ub : a < b ? ua : ub;
    if (op === 'max') return (isNaN32(ua) || isNaN32(ub)) ? ub : a > b ? ua : ub;
    if (isNaN32(ua)) return (ua | 0x400000) >>> 0;
    if (isNaN32(ub)) return (ub | 0x400000) >>> 0;
    const e = ARITH[op](a, b);
    if (e !== e) return DEF32;
    const r = Math.fround(e);
    if (!rc) return u32of(r);
    let err;
    if (op === 'add' || op === 'sub') { const y = op === 'sub' ? -b : b, bv = e - a, tail = (a - (e - bv)) + (y - bv); err = (e - r) !== 0 ? e - r : tail; if (e === 0 && a !== -y) err = 0; }
    else if (op === 'mul') err = e - r;
    else err = (a - r * b) * Math.sign(b);
    if (rc === 1 && e === 0 && (op === 'add' || op === 'sub') && !(a === 0 && b === 0 && ((ua >>> 31) === ((op === 'sub' ? ub ^ 0x80000000 : ub) >>> 31)))) return 0x80000000;
    return directed32(r, err, rc);
  };
  const op64 = (op, ua, ub) => {
    const a = f64of(ua), b = f64of(ub);
    if (op === 'min') return (isNaN64(ua) || isNaN64(ub)) ? ub : a < b ? ua : ub;
    if (op === 'max') return (isNaN64(ua) || isNaN64(ub)) ? ub : a > b ? ua : ub;
    if (isNaN64(ua)) return ua | 0x0008000000000000n;
    if (isNaN64(ub)) return ub | 0x0008000000000000n;
    const e = ARITH[op](a, b);
    return e !== e ? DEF64 : u64of(e);
  };
  const sqrt32 = (u, rc) => { if (isNaN32(u)) return (u | 0x400000) >>> 0; const a = f32of(u), e = Math.sqrt(a); if (e !== e) return DEF32; const r = Math.fround(e); return rc ? directed32(r, a - r * r, rc) : u32of(r); };
  const sqrt64 = (u) => { if (isNaN64(u)) return u | 0x0008000000000000n; const e = Math.sqrt(f64of(u)); return e !== e ? DEF64 : u64of(e); };
  const roundEven = (x) => { const f = Math.floor(x), d = x - f; const r = d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r; };
  const roundRC = (x, rc) => rc === 0 ? roundEven(x) : rc === 1 ? Math.floor(x) : rc === 2 ? Math.ceil(x) : Math.trunc(x);
  const toI32 = (x, rc) => { const r = roundRC(x, rc); return (r >= -2147483648 && r <= 2147483647) ? r | 0 : -2147483648; };
  const i32ToF32 = (i, rc) => { const r = Math.fround(i); return rc ? directed32(r, i - r, rc) : u32of(r); };
  const f64To32 = (u, rc) => {
    if (isNaN64(u)) return (Number((u >> 32n) & 0x80000000n) + 0x7fc00000 + Number((u >> 29n) & 0x3fffffn)) >>> 0;
    const e = f64of(u), r = Math.fround(e); return rc ? directed32(r, e - r, rc) : u32of(r);
  };
  const f32To64 = (u) => isNaN32(u) ? ((BigInt(u >>> 31) << 63n) | 0x7ff8000000000000n | (BigInt(u & 0x3fffff) << 29n)) : u64of(f32of(u));
  // cmpps 的述詞：eq lt le unord neq nlt nle ord
  const fpPred = (p, a, b) => { const un = a !== a || b !== b; return [a === b, a < b, a <= b, un, !(a === b), !(a < b), !(a <= b), !un][p & 7]; };
  // ── AES／SHA／GFNI／PCLMUL ──
  const gmul = (a, b) => { let p = 0; for (let i = 0; i < 8; i++) { if (b & 1) p ^= a; b >>= 1; a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff; } return p; };
  let aesTab = null;
  const aesInit = () => {
    if (aesTab) return aesTab;
    const sbox = new Uint8Array(256), inv = new Uint8Array(256), gi = new Uint8Array(256);
    for (let a = 1; a < 256; a++) for (let b = 1; b < 256; b++) if (gmul(a, b) === 1) { gi[a] = b; break; }
    const rl = (v, n) => ((v << n) | (v >> (8 - n))) & 0xff;
    for (let a = 0; a < 256; a++) { const x = gi[a]; const s = x ^ rl(x, 1) ^ rl(x, 2) ^ rl(x, 3) ^ rl(x, 4) ^ 0x63; sbox[a] = s; inv[s] = a; }
    return (aesTab = { sbox, inv, gi });
  };
  const aesMix = (s, dec) => {
    const r = vec(), m = dec ? [14, 11, 13, 9] : [2, 3, 1, 1];
    for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) { let v = 0; for (let j = 0; j < 4; j++) v ^= gmul(s[4 * c + j], m[(j - i + 4) % 4]); r[4 * c + i] = v; }
    return r;
  };
  const aesRound = (st, key, dec, last) => {
    const { sbox, inv } = aesInit(), t = vec();
    for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) t[4 * c + i] = (dec ? inv : sbox)[st[4 * ((c + (dec ? 4 - i : i)) % 4) + i]];
    const m = last ? t : aesMix(t, dec);
    for (let i = 0; i < 16; i++) m[i] ^= key[i];
    return m;
  };
  const rol32 = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
  const ror32 = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
  const sha1f = (k, b, c, d) => k === 0 ? (b & c) ^ (~b & d) : k === 2 ? (b & c) ^ (b & d) ^ (c & d) : b ^ c ^ d;
  const SHA1K = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
  const clmul = (a, b) => { let r = 0n; for (let i = 0n; i < 64n; i++) if ((b >> i) & 1n) r ^= a << i; return r; };
  const gfAffine = (d, matrix, imm, n, inverse) => {
    const r = vec(), { gi } = aesInit();
    for (let i = 0; i < n; i++) {
      const x = inverse ? gi[d[i]] : d[i], q = i & ~7; let v = 0;
      for (let bit = 0; bit < 8; bit++) { let p = matrix[q + 7 - bit] & x; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1; v |= ((p & 1) ^ ((imm >> bit) & 1)) << bit; }
      r[i] = v;
    }
    return r;
  };
  // PCMPxSTRx：回傳 { res（IntRes2）, n（元素數）, la, lb }
  const strCmp = (a, b, imm, lenA, lenB) => {
    const words = imm & 1, signed = imm & 2, n = words ? 8 : 16, t = words ? (signed ? 'i16' : 'u16') : (signed ? 'i8' : 'u8');
    const x = V(a, t), y = V(b, t);
    const len = (v, l) => { if (l === null) { let i = 0; while (i < n && v[i] !== 0) i++; return i; } return Math.min(Math.abs(l), n); };
    const la = len(x, lenA), lb = len(y, lenB), agg = (imm >> 2) & 3;
    let res = 0;
    for (let j = 0; j < n; j++) {
      let bit = false;
      if (agg === 0) { if (j < lb) for (let i = 0; i < la; i++) if (x[i] === y[j]) { bit = true; break; } }
      else if (agg === 1) { if (j < lb) for (let i = 0; i + 1 < la; i += 2) if (y[j] >= x[i] && y[j] <= x[i + 1]) { bit = true; break; } }
      else if (agg === 2) bit = (j < la && j < lb) ? x[j] === y[j] : (j >= la && j >= lb);
      else { bit = true; for (let i = 0; j + i < n; i++) { if (i >= la) break; if (j + i >= lb || x[i] !== y[j + i]) { bit = false; break; } } }
      if (bit) res |= 1 << j;
    }
    const all = words ? 0xff : 0xffff, pol = (imm >> 4) & 3;
    if (pol === 1) res ^= all;
    else if (pol === 3) res ^= (1 << lb) - 1;
    return { res: res & all, n, la, lb };
  };
  // ── 3DNow!（兩個 f32 或整數的 64 位元運算）。回傳 null＝未知尾碼 ──
  const now3d = (sfx, d, s) => {
    const r = vec(), o = V(r, 'u32'), a = V(d, 'u32'), b = V(s, 'u32'), oi = V(r, 'i32');
    const f = (u) => f32of(u), put = (x, y) => { o[0] = x; o[1] = y; return r; };
    const each = (fn) => put(fn(0), fn(1));
    const sat = (x) => x !== x ? 0x80000000 : x >= 2147483647 ? 0x7fffffff : x <= -2147483648 ? 0x80000000 : Math.trunc(x) >>> 0;
    switch (sfx) {
      case 0x0c: return each((i) => u32of((b[i] << 16) >> 16));                  // pi2fw
      case 0x0d: return each((i) => i32ToF32(b[i] | 0, 3));                      // pi2fd（截斷）
      case 0x1c: return each((i) => clamp(sat(f(b[i])) | 0, -32768, 32767) >>> 0); // pf2iw
      case 0x1d: return each((i) => sat(f(b[i])));                               // pf2id
      case 0x8a: return put(op32('sub', a[0], a[1], 0), op32('sub', b[0], b[1], 0));   // pfnacc
      case 0x8e: return put(op32('sub', a[0], a[1], 0), op32('add', b[0], b[1], 0));   // pfpnacc
      case 0xae: return put(op32('add', a[0], a[1], 0), op32('add', b[0], b[1], 0));   // pfacc
      case 0x90: return each((i) => f(a[i]) >= f(b[i]) ? 0xffffffff : 0);
      case 0xa0: return each((i) => f(a[i]) > f(b[i]) ? 0xffffffff : 0);
      case 0xb0: return each((i) => f(a[i]) === f(b[i]) ? 0xffffffff : 0);
      case 0x94: return each((i) => op32('min', a[i], b[i], 0));
      case 0xa4: return each((i) => op32('max', a[i], b[i], 0));
      case 0x9a: return each((i) => op32('sub', a[i], b[i], 0));
      case 0xaa: return each((i) => op32('sub', b[i], a[i], 0));
      case 0x9e: return each((i) => op32('add', a[i], b[i], 0));
      case 0xb4: return each((i) => op32('mul', a[i], b[i], 0));
      // 倒數與平方根倒數：直接給完整精度；後續的 pfrcpit1／pfrsqit1／pfrcpit2 迭代就只需把來源傳回
      case 0x96: { const v = u32of(1 / f(b[0])); return put(v, v); }
      case 0x97: { const x = f(b[0]), v = u32of(Math.sign(x || (b[0] >>> 31 ? -1 : 1)) / Math.sqrt(Math.abs(x))); return put(v, v); }
      case 0xa6: case 0xa7: case 0xb6: return put(b[0], b[1]);
      case 0xbb: return put(b[1], b[0]);                                          // pswapd
      case 0xb7: return lanes2('i16', 8, d, s, (x, y) => (x * y + 0x8000) >> 16);  // pmulhrw
      case 0xbf: return lanes2('u8', 8, d, s, (x, y) => (x + y + 1) >> 1);         // pavgusb
      default: void oi; return null;
    }
  };
  const CC_UNSUPPORTED = new Set();   // 10、11（PF）已支援：奇偶旗標在 slot 18
  const ALU_NAMES = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
  const SHIFT_NAMES = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'shl', 'sar'];

  // 解碼一條指令。回傳物件含 op 與 len；運算元形式見上面的註解。
  function decode(dv, eip) {
    let p = eip;
    const u8 = () => dv.getUint8(p++);
    const i8 = () => dv.getInt8(p++);
    const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
    const i16 = () => { const v = dv.getInt16(p, true); p += 2; return v; };
    const fail = (msg) => {
      const bytes = [];
      for (let i = 0; i < 8 && eip + i < dv.byteLength; i++) bytes.push(hex2(dv.getUint8(eip + i)));
      // 無法解碼的運算碼 → SIGILL（ILL_ILLOPC＝1）；訊息與原本的 Error 相同
      throw new GuestSignal(SIG_ILL, 1, eip, msg + ' at eip ' + hex(eip) + ' (bytes ' + bytes.join(' ') + ')');
    };
    const unsupported = (b) => fail('unsupported opcode ' + hex(b));
    let gsSeg = false, fsSeg = false, lockPfx = false;   // F0 LOCK：ins.lock（共享記憶體時 RMW 原子化，見 stepGx）   // 本指令有 65（GS）前綴：記憶體運算元的位址要加上 GS 基底（狀態區 slot 15）
    // ModRM（＋SIB、位移）。size：8 或 32，決定 r/m 與 reg 欄是 r8 還是 r32。
    const modrm = (size) => {
      const m = u8(); const mod = m >> 6, reg = (m >> 3) & 7, rmRaw = m & 7;
      let rm;
      if (mod === 3) {
        rm = size === 8 ? { k: 'r8', r: rmRaw } : { k: 'r', r: rmRaw };
      } else {
        let base = -1, index = -1, scale = 1, disp = 0;
        if (rmRaw === 4) {
          const sib = u8(); const ss = sib >> 6, idx = (sib >> 3) & 7, bs = sib & 7;
          scale = 1 << ss;
          if (idx !== 4) index = idx;
          if (bs === 5 && mod === 0) disp = i32(); else base = bs;
        } else if (rmRaw === 5 && mod === 0) {
          disp = i32();   // 絕對位址（沒有 base）
        } else {
          base = rmRaw;
        }
        if (mod === 1) disp = i8(); else if (mod === 2) disp = i32();
        rm = { k: 'm', base, index, scale, disp, gs: gsSeg, fs: fsSeg };
      }
      return { mod, reg, rmRaw, rm, regop: size === 8 ? { k: 'r8', r: reg } : { k: 'r', r: reg } };
    };
    const body = () => {
      let b = u8();
      let pfx = false, rep = null, o16 = false, csP = false;
      for (;;) {
        if (b === 0x66) { pfx = true; o16 = true; b = u8(); continue; }     // 66：16 位元運算元（只有下面允許的指令）
        if (b === 0x2e) { csP = true; b = u8(); continue; }                  // 2E（CS 覆寫）：只接受讀取記憶體的形式（見下）
        if (b === 0x65) { gsSeg = true; b = u8(); continue; }                // GS 段覆寫
        if (b === 0x64) { fsSeg = true; b = u8(); continue; }                // FS 段覆寫（G4：Wine 的 TEB）
        if (b === 0x9b) { const nx = dv.getUint8(p); if (nx >= 0xd8 && nx <= 0xdf) { b = u8(); continue; } return { op: 'nop' }; }   // fwait（9B）：沒有待處理的 x87 例外，忽略；接 x87 時只跳過 9B
        if (b === 0xf0) { lockPfx = true; b = u8(); continue; }             // lock：記錄前綴；單執行緒時語意不變，共享時原子化
        if (b === 0x26 || b === 0x36 || b === 0x3e) { b = u8(); continue; }  // ES、SS、DS（扁平，忽略；3E 也當 notrack）
        if (b === 0xf3 || b === 0xf2) { rep = b === 0xf3 ? 'rep' : 'repne'; b = u8(); continue; }
        break;
      }
      // CS 覆寫：扁平模型下 CS 基底為 0，讀取記憶體照常；寫入 CS 段在使用者模式會 #GP（原生已驗證），所以只接受讀取形式，其餘丟錯
      if (csP && !(b === 0xd7 || b === 0x8a || b === 0x8b || b === 0x8d || b === 0x84 || b === 0x85 || b === 0xff || (b < 0x40 && ((b & 7) === 2 || (b & 7) === 3)))) unsupported(b);   // FF /2 /4 /6 讀取形式（smackw32 跳躍表 CS: jmp [eax*4+disp32]，HANDOFF 2.128）；/0 /1 寫入在 FF 處理處擋
      if (b === 0x90 && !gsSeg) return { op: 'nop' };
      // x87 浮點（D8..DF）：記憶體或 ST(i) 形式，語意在 x87.js
      if (pfx && (b === 0xd9 || b === 0xdd) && rep === null) {   // 16 位元環境格式：fldenv／fnstenv／frstor／fnsave
        const mo = modrm(32);
        if (mo.mod === 3 || (mo.reg !== 4 && mo.reg !== 6)) unsupported(b);
        return { op: 'x87', b, reg: mo.reg, mem: mo.rm, sti: mo.rmRaw, o16: true };
      }
      if (b >= 0xd8 && b <= 0xdf && !pfx && rep === null) { const mo = modrm(32); return { op: 'x87', b, reg: mo.reg, mem: mo.mod === 3 ? null : mo.rm, sti: mo.rmRaw }; }
      if (rep !== null && b !== 0x0f && b !== 0xc3 && !(b >= 0xa4 && b <= 0xaf)) unsupported(b);
      // 66 只允許在「16 位元有意義」的通用形式上（ALU、mov、test、xchg、inc／dec、not／neg 與其立即數形式）
      const ok16 = ((b < 0x40) && ((b & 7) < 4 || (b & 7) === 5)) || b === 0x81 || b === 0x83 || b === 0x85 || b === 0x87 || (b >= 0x88 && b <= 0x8b) || b === 0xc7 || b === 0xf7 || b === 0xff
        || b === 0xc1 || b === 0xd1 || b === 0xd3 || b === 0x98 || b === 0x99 || b === 0x8c || b === 0x8e   // 8C／8E：mov r16 ↔ 段暫存器（66 前綴）
        || (b >= 0xa4 && b <= 0xaf && b !== 0xa8 && b !== 0xa9) || (b >= 0xb8 && b <= 0xbf)
        || b === 0xa1 || b === 0xa3 || b === 0xa9 || b === 0x69 || b === 0x6b
        || (b >= 0xb0 && b <= 0xb7) || b === 0xc6 || b === 0xf6 || b === 0xfe || b === 0xc0 || b === 0xd0 || b === 0xd2 || b === 0x80 || b === 0x84 || b === 0x86 || b === 0xa0 || b === 0xa2 || b === 0xa8   // 66 對 8-bit 形式無效、原生忽略（Diablo Esc 跳過路徑 66 b5 57＝mov ch,imm8，HANDOFF 2.134）   // 66 a1／a3（moffs16）、66 a9（test ax, imm16）、66 69／6b（imul r16）
        || (b >= 0x40 && b <= 0x4f)   // 66 40+r／48+r：inc／dec r16（Notepad++ 打字路徑用到 inc ax）
        || (b >= 0x50 && b <= 0x5f) || (b >= 0x91 && b <= 0x97) || b === 0x68 || b === 0x6a || b === 0x60 || b === 0x61 || b === 0x9c || b === 0x9d
        || b === 0x06 || b === 0x07 || b === 0x0e || b === 0x16 || b === 0x17 || b === 0x1e || b === 0x1f || b === 0x8d || b === 0x8f || b === 0xc8 || b === 0xc9 || b === 0x82
        || b === 0xd9 || b === 0xdd || b === 0xc7;   // 66 push／pop r16、imm、pushaw／popaw、pushfw／popfw（smackw32 push ax，HANDOFF 2.128）
      if (pfx && b !== 0x0f && !(o16 && ok16)) unsupported(b);
      if (b >= 0xa4 && b <= 0xaf && b !== 0xa8 && b !== 0xa9) {   // 字串指令：movs cmps stos lods scas（DF 由狀態區決定）
        const size = (b & 1) ? (o16 ? 16 : 32) : 8;
        const kind = { 0xa4: 'movs', 0xa5: 'movs', 0xa6: 'cmps', 0xa7: 'cmps', 0xaa: 'stos', 0xab: 'stos', 0xac: 'lods', 0xad: 'lods', 0xae: 'scas', 0xaf: 'scas' }[b];
        return { op: 'str', kind, size, rep };
      }
      if (b === 0x60) return { op: 'gx', k: 'pushad', o16 };   // PUSHAD：eax ecx edx ebx 原 esp ebp esi edi（Intel SDM）
      if (b === 0x61) return { op: 'gx', k: 'popad', o16 };    // POPAD：edi esi ebp（略過 esp）ebx edx ecx eax
      if (b === 0x27 || b === 0x2f || b === 0x37 || b === 0x3f) return { op: 'gx', k: 'bcd', which: { 0x27: 'daa', 0x2f: 'das', 0x37: 'aaa', 0x3f: 'aas' }[b] };
      if (b === 0xd4 || b === 0xd5) return { op: 'gx', k: 'bcd', which: b === 0xd4 ? 'aam' : 'aad', base: u8() };
      if (b === 0xcc) return { op: 'int', vec: 3 };
      if (b === 0x9c) return { op: 'gx', k: 'pushf', o16 };
      if (b === 0x9d) return { op: 'gx', k: 'popf', o16 };
      if (b === 0xc9) return { op: 'gx', k: 'leave', o16 };
      if (b === 0xc8) { const sz = i16() & 0xffff; const lvl = u8() & 31; return { op: 'gx', k: 'enter', sz, lvl, o16 }; }   // enter imm16, imm8
      if (b === 0xf5 || b === 0xf8 || b === 0xf9 || b === 0xfa || b === 0xfb || b === 0xfc || b === 0xfd) return { op: 'gx', k: 'flag', which: { 0xf5: 'cmc', 0xf8: 'clc', 0xf9: 'stc', 0xfa: 'cli', 0xfb: 'sti', 0xfc: 'cld', 0xfd: 'std' }[b] };   // cli／sti：IF 未建模，no-op（Diablo 標題路徑，HANDOFF 2.135）
      if (b === 0x8c || b === 0x8e) {   // mov r/m16 ↔ 段暫存器（只有 GS 有意義；其他段是扁平的）
        const mo = modrm(32);
        return { op: 'gx', k: 'movseg', to: b === 0x8e, seg: mo.reg, rm: mo.rm, o16 };
      }
      if (b >= 0xb8 && b <= 0xbf) {
        if (o16) return { op: 'gx', k: 'mov', size: 16, dst: { k: 'r', r: b - 0xb8 }, src: { k: 'i', v: i16() } };   // 66 B8+r：mov r16, imm16
        return { op: 'movi', d: b - 0xb8, imm: i32() };
      }
      if (b >= 0x40 && b <= 0x47) return o16 ? { op: 'gx', k: 'incdec', size: 16, dst: { k: 'r', r: b - 0x40 }, delta: 1 } : { op: 'incdec', d: b - 0x40, delta: 1 };
      if (b >= 0x48 && b <= 0x4f) return o16 ? { op: 'gx', k: 'incdec', size: 16, dst: { k: 'r', r: b - 0x48 }, delta: -1 } : { op: 'incdec', d: b - 0x48, delta: -1 };
      if (b >= 0x50 && b <= 0x57) return o16 ? { op: 'gx', k: 'push16', src: { k: 'r', r: b - 0x50 } } : { op: 'push', s: b - 0x50 };
      if (b >= 0x58 && b <= 0x5f) {
        return o16 ? { op: 'gx', k: 'pop16', dst: { k: 'r', r: b - 0x58 } } : { op: 'pop', d: b - 0x58 };
      }
      if (b >= 0x70 && b <= 0x7f) {
        const cc = b - 0x70;
        if (CC_UNSUPPORTED.has(cc)) unsupported(b);
        const r = i8();
        return { op: 'jcc', cc, target: (p + r) >>> 0 };
      }
      if (b === 0xeb) { const r = i8(); return { op: 'jcc', cc: -1, target: (p + r) >>> 0 }; }
      if (b === 0xe3) { const r = i8(); return { op: 'jcc', cc: -2, target: (p + r) >>> 0 }; }
      if (b >= 0xe0 && b <= 0xe2) { const r = i8(); return { op: 'jcc', cc: -3 - (b - 0xe0), target: (p + r) >>> 0 }; }   // loopne/loope/loop: cc=-3/-4/-5, ECX-- first (Diablo load, HANDOFF 2.165)   // jecxz：cc＝-2 表示 ECX＝0
      if (b === 0xe9) { const r = i32(); return { op: 'jcc', cc: -1, target: (p + r) >>> 0 }; }
      if (b === 0xe8) { const r = i32(); return { op: 'call', target: (p + r) >>> 0 }; }
      if (b === 0xc3) return { op: 'ret', pop: 0 };
      if (b === 0xc2) return { op: 'ret', pop: i16() & 0xffff };   // ret imm16：返回後 esp 再加 imm16
      if (b === 0xcd) return { op: 'int', vec: u8() };
      if (b === 0xf4) return { op: 'hlt' };
      if (b === 0x98) return { op: 'gx', k: 'cwde', o16 };   // 66 98：cbw（AX＝符號延伸的 AL）
      if (b === 0x99) return { op: 'gx', k: 'cdq', o16 };    // 66 99：cwd（DX＝AX 的符號）
      if (b === 0xd7) return { op: 'gx', k: 'xlat', gs: gsSeg, fs: fsSeg };   // XLAT：AL = [EBX + AL]（Diablo 載入後 palette 查表，HANDOFF 2.165）
      if (b === 0x9e || b === 0x9f) return { op: 'gx', k: b === 0x9f ? 'lahf' : 'sahf' };   // lahf／sahf（AH ↔ SF ZF AF PF CF；AF 未追蹤，讀 0、寫忽略）
      if (b >= 0x91 && b <= 0x97) return { op: 'gx', k: 'xchg', size: o16 ? 16 : 32, a: { k: 'r', r: 0 }, b: { k: 'r', r: b - 0x90 } };   // 66 93：xchg ax,bx（smackw32，HANDOFF 2.128）
      if (b === 0x68) return o16 ? { op: 'gx', k: 'push16', src: { k: 'i', v: i16() } } : { op: 'gx', k: 'push', src: { k: 'i', v: i32() } };
      if (b === 0x6a) return o16 ? { op: 'gx', k: 'push16', src: { k: 'i', v: i8() } } : { op: 'gx', k: 'push', src: { k: 'i', v: i8() } };
      if (b >= 0xa0 && b <= 0xa3) {   // mov al／eax ↔ [disp32]（絕對位址）
        const size = (b & 1) ? (o16 ? 16 : 32) : 8;
        const m = { k: 'm', base: -1, index: -1, scale: 1, disp: i32(), gs: gsSeg, fs: fsSeg };
        const reg = size === 8 ? { k: 'r8', r: 0 } : { k: 'r', r: 0 };
        return b < 0xa2 ? { op: 'gx', k: 'mov', size, dst: reg, src: m } : { op: 'gx', k: 'mov', size, dst: m, src: reg };
      }
      if (b >= 0xb0 && b <= 0xb7) return { op: 'gx', k: 'mov', size: 8, dst: { k: 'r8', r: b - 0xb0 }, src: { k: 'i', v: u8() } };
      if (b === 0xa8) return { op: 'gx', k: 'alu', alu: 'test', size: 8, dst: { k: 'r8', r: 0 }, src: { k: 'i', v: u8() }, write: false };
      if (b === 0xa9) return { op: 'gx', k: 'alu', alu: 'test', size: o16 ? 16 : 32, dst: { k: 'r', r: 0 }, src: { k: 'i', v: o16 ? i16() : i32() }, write: false };
      if (o16 && (b === 0x06 || b === 0x0e || b === 0x16 || b === 0x1e)) return { op: 'gx', k: 'push16', src: { k: 'i', v: b === 0x0e ? 0x23 : 0x2b } };
      if (b === 0x06 || b === 0x0e || b === 0x16 || b === 0x1e) return { op: 'gx', k: 'push', src: { k: 'i', v: b === 0x0e ? 0x23 : 0x2b }, seg: true };   // push es／cs／ss／ds：扁平模型，固定選擇子（CS＝0x23，其餘＝0x2b，與 Linux 一致）
      if (b === 0x07 || b === 0x17 || b === 0x1f) return { op: 'gx', k: 'popseg' };   // pop es／ss／ds：只調整 esp（段暫存器扁平，寫入忽略）
      if (b < 0x40 && (b & 7) < 6) {   // 00..3D：八種 ALU 的六種形式
        const alu = ALU_NAMES[b >> 3], form = b & 7;
        if (form === 4) return { op: 'gx', k: 'alu', alu, size: 8, dst: { k: 'r8', r: 0 }, src: { k: 'i', v: u8() }, write: alu !== 'cmp' };
        if (form === 5) return { op: 'gx', k: 'alu', alu, size: o16 ? 16 : 32, dst: { k: 'r', r: 0 }, src: { k: 'i', v: o16 ? i16() : i32() }, write: alu !== 'cmp' };   // 66 3D：cmp ax, imm16
        const size = (form & 1) ? (o16 ? 16 : 32) : 8;
        const mo = modrm(size);
        const dstIsRm = form < 2;
        // 舊的 01（add）與 39（cmp）且 mod=11：保留舊的形式
        if (size === 32 && mo.mod === 3 && form === 1 && (alu === 'add' || alu === 'cmp')) {
          return { op: 'alu', alu, d: mo.rmRaw, s: mo.reg, imm: null };
        }
        return { op: 'gx', k: 'alu', alu, size, dst: dstIsRm ? mo.rm : mo.regop, src: dstIsRm ? mo.regop : mo.rm, write: alu !== 'cmp' };
      }
      if (b === 0x80 || b === 0x81 || b === 0x82 || b === 0x83) {
        const size = (b === 0x80 || b === 0x82) ? 8 : (o16 ? 16 : 32);
        const mo = modrm(size);
        const imm = b === 0x81 ? (o16 ? i16() : i32()) : (b === 0x83 ? i8() : u8());
        const alu = ALU_NAMES[mo.reg];
        if (b === 0x83 && !o16 && mo.mod === 3 && (mo.reg === 0 || mo.reg === 5 || mo.reg === 7)) {
          return { op: 'alu', alu: mo.reg === 0 ? 'add' : (mo.reg === 5 ? 'sub' : 'cmp'), d: mo.rmRaw, s: -1, imm };
        }
        return { op: 'gx', k: 'alu', alu, size, dst: mo.rm, src: { k: 'i', v: imm }, write: alu !== 'cmp' };
      }
      if (b === 0x84 || b === 0x85) {
        const size = b === 0x84 ? 8 : (o16 ? 16 : 32);
        const mo = modrm(size);
        return { op: 'gx', k: 'alu', alu: 'test', size, dst: mo.rm, src: mo.regop, write: false };
      }
      if (b === 0x86 || b === 0x87) {
        const size = b === 0x86 ? 8 : (o16 ? 16 : 32);
        const mo = modrm(size);
        return { op: 'gx', k: 'xchg', size, a: mo.rm, b: mo.regop };
      }
      if (b >= 0x88 && b <= 0x8b) {
        const size = (b & 1) ? (o16 ? 16 : 32) : 8;
        const mo = modrm(size);
        const dstIsRm = b === 0x88 || b === 0x89;
        if (size === 32 && mo.mod === 3) {   // 舊的 movrr
          return dstIsRm ? { op: 'movrr', d: mo.rmRaw, s: mo.reg } : { op: 'movrr', d: mo.reg, s: mo.rmRaw };
        }
        if (size === 32 && mo.mod === 0 && mo.rmRaw !== 4 && mo.rmRaw !== 5 && !gsSeg && !fsSeg) {   // 舊的 store／load
          return dstIsRm ? { op: 'store', base: mo.rmRaw, s: mo.reg } : { op: 'load', d: mo.reg, base: mo.rmRaw };
        }
        return { op: 'gx', k: 'mov', size, dst: dstIsRm ? mo.rm : mo.regop, src: dstIsRm ? mo.regop : mo.rm };
      }
      if (b === 0x8d) {
        const mo = modrm(32);
        if (mo.mod === 3) unsupported(b);
        return { op: 'gx', k: 'lea', d: mo.reg, o16, mem: Object.assign({}, mo.rm, { gs: false, fs: false }) };   // lea 不做段基底
      }
      if (b === 0x8f) {
        const mo = modrm(32);
        if (mo.reg !== 0) unsupported(b);
        return o16 ? { op: 'gx', k: 'pop16', dst: mo.rm } : { op: 'gx', k: 'pop', dst: mo.rm };
      }
      if (b === 0xc6 || b === 0xc7) {
        const size = b === 0xc6 ? 8 : (o16 ? 16 : 32);
        const mo = modrm(size);
        if (mo.reg !== 0) unsupported(b);
        const imm = size === 8 ? u8() : (size === 16 ? i16() : i32());
        return { op: 'gx', k: 'mov', size, dst: mo.rm, src: { k: 'i', v: imm } };
      }
      if (b === 0xc0 || b === 0xc1 || (b >= 0xd0 && b <= 0xd3)) {
        const size = (b & 1) ? (o16 ? 16 : 32) : 8;   // 66 前綴：16 位元（c1／d1／d3 的 16 位元形式）
        const mo = modrm(size);
        const kind = SHIFT_NAMES[mo.reg];
        if (!kind) unsupported(b);
        let cnt;
        if (b === 0xc0 || b === 0xc1) cnt = { imm: u8() };
        else if (b === 0xd0 || b === 0xd1) cnt = { imm: 1 };
        else cnt = { cl: true };
        return { op: 'gx', k: 'shift', kind, size, dst: mo.rm, cnt };
      }
      if (b === 0x69 || b === 0x6b) {
        const sz = o16 ? 16 : 32;
        const mo = modrm(sz);
        const imm = b === 0x69 ? (o16 ? i16() : i32()) : i8();
        return { op: 'gx', k: 'imul', d: mo.reg, src: mo.rm, imm, size: sz };
      }
      if (b === 0xf6 || b === 0xf7) {
        const size = b === 0xf6 ? 8 : (o16 ? 16 : 32);
        const mo = modrm(size);
        const sub = mo.reg;
        if (sub === 0 || sub === 1) {
          const imm = size === 8 ? u8() : (size === 16 ? i16() : i32());
          return { op: 'gx', k: 'alu', alu: 'test', size, dst: mo.rm, src: { k: 'i', v: imm }, write: false };
        }
        if (sub === 2 || sub === 3) return { op: 'gx', k: 'unary', kind: sub === 2 ? 'not' : 'neg', size, dst: mo.rm };
        return { op: 'gx', k: 'muldiv', kind: ['mul', 'mul', 'mul', 'mul', 'mul', 'imul1', 'div', 'idiv'][sub], src: mo.rm, size };
      }
      if (b === 0xfe) {
        const mo = modrm(8);
        if (mo.reg > 1) unsupported(b);
        return { op: 'gx', k: 'incdec', size: 8, dst: mo.rm, delta: mo.reg === 0 ? 1 : -1 };
      }
      if (b === 0xff) {
        const mo = modrm(32);
        if (csP && mo.reg <= 1 && mo.mod !== 3) unsupported(b);   // CS: inc/dec [mem] 寫入 CS 段，原生 #GP
        if (o16 && mo.reg === 6) return { op: 'gx', k: 'push16', src: mo.rm };
        if (o16 && mo.reg > 1) unsupported(b);
        switch (mo.reg) {
          case 0: return { op: 'gx', k: 'incdec', size: o16 ? 16 : 32, dst: mo.rm, delta: 1 };
          case 1: return { op: 'gx', k: 'incdec', size: o16 ? 16 : 32, dst: mo.rm, delta: -1 };
          case 2:
            if (mo.mod === 3) return { op: 'calli', s: mo.rmRaw };          // 舊的形式（暫存器）
            return { op: 'calli', s: -1, mem: mo.rm };                     // 記憶體間接呼叫
          case 4:   // jmp r/m32（間接跳躍，switch 表用；3E 前綴的 notrack 也是這個）
            if (mo.mod === 3) return { op: 'jmpi', s: mo.rmRaw, mem: null };
            return { op: 'jmpi', s: -1, mem: mo.rm };
          case 6: return { op: 'gx', k: 'push', src: mo.rm };
          default: unsupported(b);
        }
      }
      if (b === 0x0f) {
        const b2 = u8();
        if (b2 >= 0x80 && b2 <= 0x8f) {
          const cc = b2 - 0x80;
          if (CC_UNSUPPORTED.has(cc)) fail('unsupported opcode 0x0f ' + hex(b2));
          const r = i32();
          return { op: 'jcc', cc, target: (p + r) >>> 0 };
        }
        if (b2 >= 0x90 && b2 <= 0x9f) {
          const mo = modrm(8);
          return { op: 'gx', k: 'setcc', cc: b2 - 0x90, dst: mo.rm };
        }
        if (b2 >= 0x40 && b2 <= 0x4f) {
          const cc = b2 - 0x40;
          if (CC_UNSUPPORTED.has(cc)) fail('unsupported opcode 0x0f ' + hex(b2));
          const mo = modrm(32);
          return { op: 'gx', k: 'cmov', cc, d: mo.reg, src: mo.rm };
        }
        if (b2 === 0xaf) {
          const mo = modrm(32);
          return { op: 'gx', k: 'imul', d: mo.reg, src: mo.rm, imm: null };
        }
        if (b2 === 0xb6 || b2 === 0xbe) {
          const mo = modrm(8);
          return { op: 'gx', k: 'movx', signed: b2 === 0xbe, d: mo.reg, src: mo.rm };
        }
        if (b2 === 0x1e || (b2 >= 0x18 && b2 <= 0x1f)) { modrm(32); return { op: 'nop' }; }   // endbr32（F3 0F 1E FB）、prefetch、多位元組 nop
        if (b2 === 0xa0 || b2 === 0xa8) return { op: 'gx', k: 'pushseg', seg: b2 === 0xa0 ? 4 : 5, o16 };   // push fs／gs（smackw32 儲存段，HANDOFF 2.128）
        if (b2 === 0xa1 || b2 === 0xa9) return { op: 'gx', k: 'popseg2', seg: b2 === 0xa1 ? 4 : 5, o16 };    // pop fs／gs
        if (b2 === 0xa2) return { op: 'gx', k: 'cpuid' };
        if (b2 === 0x01) { if (u8() !== 0xf9) unsupported(b2); return { op: 'gx', k: 'rdtsc', p: true }; }   // rdtscp
        if (b2 === 0x31) return { op: 'gx', k: 'rdtsc' };   // rdtsc：確定性的計數器（見 stepExt）
        if (b2 === 0xa3 || b2 === 0xab || b2 === 0xb3 || b2 === 0xbb) {   // bt／bts／btr／btc r/m32, r32
          const mo = modrm(32);
          return { op: 'gx', k: 'bt', kind: { 0xa3: 'bt', 0xab: 'bts', 0xb3: 'btr', 0xbb: 'btc' }[b2], dst: mo.rm, src: mo.regop, imm: null };
        }
        if (b2 === 0xba) {   // 群組 8：bt／bts／btr／btc r/m32, imm8（位元位置取模 32，不移動位址）
          const mo = modrm(32);
          if (mo.reg < 4) unsupported(b2);
          const imm = u8() & 31;
          return { op: 'gx', k: 'bt', kind: ['', '', '', '', 'bt', 'bts', 'btr', 'btc'][mo.reg], dst: mo.rm, src: null, imm };
        }
        if (b2 === 0xbc || b2 === 0xbd) {   // bsf／bsr r32, r/m32（F3 0F BC 是 tzcnt，不支援）
          if (rep === 'repne') unsupported(b2);
          const mo = modrm(32);
          // F3 0F BC／BD ＝ tzcnt／lzcnt（BMI1／ABM；現代編譯器產生的 Windows 程式會用到）：來源為 0 時結果 32、CF＝1
          return { op: 'gx', k: 'bitscan', rev: b2 === 0xbd, cnt: rep === 'rep', d: mo.reg, src: mo.rm };
        }
        if (b2 >= 0xc8 && b2 <= 0xcf) return { op: 'gx', k: 'bswap', d: b2 - 0xc8 };
        if (b2 === 0xc0 || b2 === 0xc1) {   // xadd r/m, r（66 前綴＝16 位元）
          const size = b2 === 0xc0 ? 8 : (o16 ? 16 : 32);
          const mo = modrm(size);
          return { op: 'gx', k: 'xadd', size, dst: mo.rm, src: mo.regop };
        }
        if (b2 === 0xc7) {   // cmpxchg8b m64（0F C7 /1）：比較 edx:eax 與 m64，相等就存 ecx:ebx
          const mo = modrm(32);
          if (mo.reg !== 1 || mo.rm.k !== "m") throw new Error("unsupported 0F C7 /" + mo.reg);
          return { op: "gx", k: "cmpxchg8b", dst: mo.rm };
        }
        if (b2 === 0xb0 || b2 === 0xb1) {   // cmpxchg r/m, r（66 前綴＝16 位元）
          const size = b2 === 0xb0 ? 8 : (o16 ? 16 : 32);
          const mo = modrm(size);
          return { op: 'gx', k: 'cmpxchg', size, dst: mo.rm, src: mo.regop };
        }
        if (b2 === 0xa4 || b2 === 0xac) {   // shld／shrd r/m32, r32, imm8
          const mo = modrm(32);
          return { op: 'gx', k: 'shd', left: b2 === 0xa4, dst: mo.rm, src: mo.regop, cnt: { imm: u8() & 31 } };
        }
        if (b2 === 0xa5 || b2 === 0xad) {   // shld／shrd r/m32, r32, cl
          const mo = modrm(32);
          return { op: 'gx', k: 'shd', left: b2 === 0xa5, dst: mo.rm, src: mo.regop, cnt: { cl: true } };
        }
        if (b2 === 0xb7 || b2 === 0xbf) {   // movzx／movsx r32, r/m16
          const mo = modrm(32);
          return { op: 'gx', k: 'movx16', signed: b2 === 0xbf, d: mo.reg, src: mo.rm };
        }
        if (b2 === 0xae) {   // 群組 15：fxsave／fxrstor／ldmxcsr／stmxcsr（記憶體）；mod=3 的 lfence／mfence／sfence 在單一執行緒模型下為 nop
          const mo = modrm(32);
          if (mo.mod !== 3 && (mo.reg === 0 || mo.reg === 1)) return { op: 'x87state', save: mo.reg === 0, mem: mo.rm };
          if (mo.mod !== 3 && (mo.reg === 2 || mo.reg === 3)) return { op: 'gx', k: 'mxcsr', load: mo.reg === 2, mem: mo.rm };
          return { op: 'nop' };
        }
        // SSE／SSE2（現代編譯器產生的 Windows 程式預設就用，如 Notepad++ 的 xorps）：前綴 66／F2／F3 決定形式。
        // 語意在 execSse；JIT 對未知 gx 形式走 escape，由直譯器執行（同一份語意）。
        if ((b2 >= 0x10 && b2 <= 0x17) || (b2 >= 0x28 && b2 <= 0x2f) || (b2 >= 0x50 && b2 <= 0x5f) ||
            (b2 >= 0x60 && b2 <= 0x76) || (b2 >= 0x7c && b2 <= 0x7f) || b2 === 0xc2 || b2 === 0xc4 || b2 === 0xc5 || b2 === 0xc6 ||
            (b2 >= 0xd0 && b2 <= 0xfe)) {
          const mo = modrm(32);
          const imm = (b2 === 0x70 || b2 === 0x71 || b2 === 0x72 || b2 === 0x73 || b2 === 0xc2 || b2 === 0xc4 || b2 === 0xc5 || b2 === 0xc6) ? u8() : null;
          return { op: 'gx', k: 'sse', pfx: pfx ? '66' : rep === 'rep' ? 'f3' : rep === 'repne' ? 'f2' : '', b2, reg: mo.reg, rm: mo.rm, imm };
        }
        if (b2 === 0x77 || b2 === 0x0e) return { op: 'gx', k: 'emms' };   // emms／femms
        if ((b2 === 0x78 || b2 === 0x79) && (pfx || rep === 'repne')) {   // SSE4a：extrq（66）／insertq（F2）
          const mo = modrm(32);
          if (mo.mod !== 3) unsupported(b2);
          return { op: 'gx', k: 'sse', map: '4a', pfx: rep === 'repne' ? 'f2' : '66', b2, reg: mo.reg, rm: mo.rm, imm: b2 === 0x78 ? u8() | (u8() << 8) : null };
        }
        if (b2 === 0x0d) { modrm(32); return { op: 'nop' }; }   // prefetch／prefetchw（3DNow!）
        if (b2 === 0x0f) { const mo = modrm(32), sfx = u8(); return { op: 'gx', k: 'sse', map: '3dn', pfx: '', b2: sfx, reg: mo.reg, rm: mo.rm, imm: null }; }
        if (b2 === 0x38 || b2 === 0x3a) {
          const b3 = u8(), sp = rep === 'repne' ? 'f2' : rep === 'rep' ? 'f3' : pfx ? '66' : '';
          if (b2 === 0x38 && (b3 === 0xf0 || b3 === 0xf1)) {
            if (rep === 'repne') { const mo = modrm(b3 === 0xf0 ? 8 : 32); return { op: 'gx', k: 'crc32', size: b3 === 0xf0 ? 8 : pfx ? 16 : 32, d: mo.reg, src: mo.rm }; }
            const mo = modrm(32); if (mo.mod === 3 || rep) unsupported(b3);
            return { op: 'gx', k: 'movbe', size: pfx ? 16 : 32, store: b3 === 0xf1, d: mo.reg, mem: mo.rm };
          }
          if (b2 === 0x38 && b3 === 0xf6 && sp) { const mo = modrm(32); return { op: 'gx', k: 'adx', of: sp === 'f3', d: mo.reg, src: mo.rm }; }
          const mo = modrm(32);
          return { op: 'gx', k: 'sse', map: b2 === 0x38 ? '38' : '3a', pfx: sp, b2: b3, reg: mo.reg, rm: mo.rm, imm: b2 === 0x3a ? u8() : null };
        }
        if (b2 === 0xc3) { const mo = modrm(32); if (mo.mod === 3) unsupported(b2); return { op: 'gx', k: 'mov', size: 32, dst: mo.rm, src: mo.regop }; }   // movnti
        if (b2 === 0xb8 && rep === 'rep') { const mo = modrm(32); return { op: 'gx', k: 'popcnt', size: pfx ? 16 : 32, d: mo.reg, src: mo.rm }; }
        fail('unsupported opcode 0x0f ' + hex(b2));
      }
      unsupported(b);
      return null;
    };
    const ins = body();
    if (lockPfx) ins.lock = true;
    ins.len = p - eip;
    return ins;
  }

  // 基本區塊：到第一個控制轉移（jcc、call、ret、int、hlt）為止，或到 MAX_BLOCK。
  function scanBlock(decodeAt, start) {
    const instrs = [];
    let eip = start >>> 0;
    for (let n = 0; n < MAX_BLOCK; n++) {
      const ins = decodeAt(eip);
      ins.eip = eip;
      instrs.push(ins);
      eip = (eip + ins.len) >>> 0;
      if (ins.op === 'jcc' || ins.op === 'call' || ins.op === 'calli' || ins.op === 'jmpi' || ins.op === 'ret' || ins.op === 'int' || ins.op === 'hlt') {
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
      case -2: return S[1] === 0;   // jecxz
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
      case 10: return S[18] !== 0;    // jp
      case 11: return S[18] === 0;    // jnp
      case 15: return !(Z || (N !== O));
      default: throw new Error('bad cc ' + cc);
    }
  }

  // 旗標：ZF SF CF OF。keepCF：inc／dec 不改 CF。（舊的 alu 形式使用）
  // 奇偶旗標 PF（slot 18）：結果低 8 位元中 1 的個數為偶數時 PF＝1。JIT 用同樣的 xor 摺疊算。
  function pfOf(r) { let x = r & 0xff; x ^= x >> 4; x ^= x >> 2; x ^= x >> 1; return (~x) & 1; }

  // AF（輔助進位）只有 BCD 調整指令讀；翻譯器不追蹤，所以放在狀態區之外（含 BCD 的翻譯單元整個交給直譯器）
  let auxCarry = 0;
  function setFlagsJS(S, a, b, r, isSub, keepCF) {
    S[18] = pfOf(r);
    auxCarry = ((a ^ b ^ r) >>> 4) & 1;
    S[8] = r === 0 ? 1 : 0;
    S[9] = r < 0 ? 1 : 0;
    if (!keepCF) S[10] = isSub ? ((a >>> 0) < (b >>> 0) ? 1 : 0) : ((r >>> 0) < (a >>> 0) ? 1 : 0);
    S[11] = (isSub ? (((a ^ b) & (a ^ r)) < 0) : (((a ^ r) & (b ^ r)) < 0)) ? 1 : 0;
  }

  // 通用 ALU（寬度 8 或 32）：回傳結果與四個旗標。a、b 可以是有號或無號，內部轉成該寬度的無號值。
  // add／adc／sub／sbb／cmp 算 CF、OF；and／or／xor／test 的 CF、OF 為 0；ZF、SF 由結果算。
  function aluJS(alu, size, a, b, cin) {
    const m1 = size === 8 ? 256 : size === 16 ? 65536 : 4294967296, sh = size - 1;
    a = size === 8 ? (a & 0xff) : size === 16 ? (a & 0xffff) : (a >>> 0);
    b = size === 8 ? (b & 0xff) : size === 16 ? (b & 0xffff) : (b >>> 0);
    cin = cin ? 1 : 0;
    let r, cf = 0, of = 0;
    switch (alu) {
      case 'add': case 'adc': {
        const c = alu === 'adc' ? cin : 0;
        const full = a + b + c;
        r = full % m1;
        cf = full >= m1 ? 1 : 0;
        of = ((((a ^ r) & (b ^ r)) >>> sh) & 1);
        break;
      }
      case 'sub': case 'sbb': case 'cmp': {
        const c = alu === 'sbb' ? cin : 0;
        const bb = b + c;
        r = ((a - bb) % m1 + m1) % m1;
        cf = a < bb ? 1 : 0;
        of = ((((a ^ b) & (a ^ r)) >>> sh) & 1);
        break;
      }
      case 'and': case 'test': r = (a & b) >>> 0; break;
      case 'or': r = (a | b) >>> 0; break;
      case 'xor': r = (a ^ b) >>> 0; break;
      default: throw new Error('bad alu ' + alu);
    }
    const af = (alu === 'add' || alu === 'adc' || alu === 'sub' || alu === 'sbb' || alu === 'cmp') ? ((a ^ b ^ r) >>> 4) & 1 : 0;
    return { r, zf: r === 0 ? 1 : 0, sf: (r >>> sh) & 1, cf, of, af };
  }

  function setAllFlags(S, f) { S[8] = f.zf; S[9] = f.sf; S[10] = f.cf; S[11] = f.of; S[18] = pfOf(f.r); auxCarry = f.af | 0; }

  // 32 位元移位／旋轉（c 為 1..31）。回傳 {r（無號）, cf, of}。
  // 旋轉不改 ZF、SF（由呼叫端決定）。OF 用 c=1 的定義（c>1 時 x86 未定義，這裡與 JIT 一致）。
  function shiftJS(kind, a, c) {
    a = a >>> 0;
    let r, cf, of;
    switch (kind) {
      case 'shl': r = (a << c) >>> 0; cf = (a >>> (32 - c)) & 1; of = ((r >>> 31) ^ cf) & 1; break;
      case 'shr': r = a >>> c; cf = (a >>> (c - 1)) & 1; of = (a >>> 31) & 1; break;
      case 'sar': r = ((a | 0) >> c) >>> 0; cf = ((a | 0) >> (c - 1)) & 1; of = 0; break;
      case 'rol': r = ((a << c) | (a >>> (32 - c))) >>> 0; cf = r & 1; of = ((r >>> 31) ^ cf) & 1; break;
      case 'ror': r = ((a >>> c) | (a << (32 - c))) >>> 0; cf = r >>> 31; of = ((r >>> 31) ^ ((r >>> 30) & 1)) & 1; break;
      default: throw new Error('bad shift ' + kind);
    }
    return { r, cf, of };
  }

  // 8 位元移位／旋轉（與 shiftJS 同樣的旗標定義，寬度是 8）。c 是 1..31。
  function shiftJS8(kind, a, c) {
    a &= 0xff;
    let r, cf, of;
    switch (kind) {
      case 'shl': r = (a << c) & 0xff; cf = c <= 8 ? (a >>> (8 - c)) & 1 : 0; of = ((r >>> 7) ^ cf) & 1; break;
      case 'shr': r = c >= 8 ? 0 : a >>> c; cf = c <= 8 ? (a >>> (c - 1)) & 1 : 0; of = (a >>> 7) & 1; break;
      case 'sar': { const sa = (a << 24) >> 24; r = (sa >> Math.min(c, 7)) & 0xff; cf = (sa >> Math.min(c - 1, 7)) & 1; of = 0; break; }
      case 'rol': { const k = c & 7; r = k ? ((a << k) | (a >>> (8 - k))) & 0xff : a; cf = r & 1; of = ((r >>> 7) ^ cf) & 1; break; }
      case 'ror': { const k = c & 7; r = k ? ((a >>> k) | (a << (8 - k))) & 0xff : a; cf = (r >>> 7) & 1; of = ((r >>> 7) ^ ((r >>> 6) & 1)) & 1; break; }
      default: throw new Error('bad shift ' + kind);
    }
    return { r, cf, of };
  }

  // 16 位元移位／旋轉（與 shiftJS 同樣的旗標定義，寬度是 16）。c 是 1..31。
  function shiftJS16(kind, a, c) {
    a &= 0xffff;
    let r, cf, of;
    switch (kind) {
      case 'shl': r = c >= 16 ? 0 : (a << c) & 0xffff; cf = c <= 16 ? (a >>> (16 - c)) & 1 : 0; of = ((r >>> 15) ^ cf) & 1; break;
      case 'shr': r = c >= 16 ? 0 : a >>> c; cf = c <= 16 ? (a >>> (c - 1)) & 1 : 0; of = (a >>> 15) & 1; break;
      case 'sar': { const sa = (a << 16) >> 16; r = (sa >> Math.min(c, 15)) & 0xffff; cf = (sa >> Math.min(c - 1, 15)) & 1; of = 0; break; }
      case 'rol': { const k = c & 15; r = k ? ((a << k) | (a >>> (16 - k))) & 0xffff : a; cf = r & 1; of = ((r >>> 15) ^ cf) & 1; break; }
      case 'ror': { const k = c & 15; r = k ? ((a >>> k) | (a << (16 - k))) & 0xffff : a; cf = (r >>> 15) & 1; of = ((r >>> 15) ^ ((r >>> 14) & 1)) & 1; break; }
      default: throw new Error('bad shift ' + kind);
    }
    return { r, cf, of };
  }

  function regByte(S, r) { return (S[r & 3] >>> ((r >> 2) ? 8 : 0)) & 0xff; }
  function setRegByte(S, r, v) {
    const idx = r & 3, sh = (r >> 2) ? 8 : 0;
    S[idx] = (S[idx] & ~(0xff << sh)) | ((v & 0xff) << sh);
  }

  class X86Cpu {
    // opts: { memBytes（預設 1MiB）, memory, jit（預設 false）, threshold（預設 50）, jitFactory, onInt }
    constructor(opts) {
      opts = opts || {};
      const memBytes = opts.memBytes || (1 << 20);
      if (memBytes % 65536 !== 0 || memBytes < 65536 * 2) throw new Error('memBytes must be a multiple of 64KiB (>= 128KiB)');
      this.memBytes = memBytes;
      // pageProt（預設開）：未映射／PROT_NONE 的存取 → SIGSEGV（Wine 需要）。關閉：只做位址範圍檢查（快，未映射存取不會 SIGSEGV）。
      this.pageProt = opts.pageProt !== false;
      // shared：記憶體是 SharedArrayBuffer，另一個執行緒（Worker）可以寫停止旗標；需要跨來源隔離的環境。
      this.shared = !!opts.shared;
      this.memory = opts.memory || new WebAssembly.Memory(this.shared
        ? { initial: memBytes / 65536, maximum: memBytes / 65536, shared: true }
        : { initial: memBytes / 65536 });
      // 翻譯快取（複合區塊）上限；超過就清空重來（全清會讓熱區塊重編＋重新累積 threshold，成本很高）。
      // §2.106 量測：Notepad++ 啟動 uniqueEips 約 3,816，2048 上限 flush 2 次、重編 866 次；
      // 8192 則 flush 0、主視窗 31.45→30.27s、compileMs 3,855→3,284。8192 區塊約 41MB wasm bytes，仍有界。
      // Diablo II 站在城鎮裡就超過 8192：淘汰再重翻一直循環，翻譯占約 14%；16384 快約 8%、記憶體峰值多約 35MB，
      // 32768 沒有更快、多吃更多。
      this.maxCompiled = opts.maxCompiled || 16384;
      this.maxCompilesPerEip = opts.maxCompilesPerEip || 4; // 同一進入點最多翻幾次（自我修改碼不會造成無限重翻）
      this.buf = this.memory.buffer;
      // 宿主傳入已共享的 memory 卻沒給 shared 旗標時（m0_run 音訊 worker 地基即如此），以實際 buffer 為準：
      // 否則 JIT 燃料走非原子路徑、guest LOCK/cmpxchg/xadd 也不原子化，aux 緒一進來就競態。
      if (!this.shared && typeof SharedArrayBuffer !== 'undefined' && this.buf instanceof SharedArrayBuffer) this.shared = true;
      this._atomicI32 = null;   // 原子 RMW 的 Int32Array view（lazy，見 atomicRmwMem）
      this._atomicI64 = null;
      this.dv = new DataView(this.buf);
      this.mem8 = new Uint8Array(this.buf);   // SMC 驗證用（decodeAt）
      // 頁權限表：每 4 KiB 一個位元組（bit0 讀、bit1 寫、bit2 執行；0＝未映射）。放在記憶體最頂端（長度 memBytes/4096）。
      // 客體位址不得進入 [cacheBase, memBytes)。
      // aux CPU（音訊 worker）：state/cache 區下移 opts.topOffset，與主 CPU 頂端區分離；prot 表共用同一張（opts.sharedProt）
      const topOffset = opts.topOffset || 0;
      this.protBase = memBytes - memBytes / PROT_PAGE;
      this.stateBase = this.protBase - STATE_BYTES - topOffset;
      const ceRaw = opts.chainEntries !== undefined ? opts.chainEntries
        : (typeof process !== 'undefined' && process.env && process.env.SAMPLER_CHAIN_ENTRIES ? +process.env.SAMPLER_CHAIN_ENTRIES : CACHE_ENTRIES);
      this.cacheEntries = (Number.isInteger(ceRaw) && ceRaw >= 64 && ceRaw <= 16384 && (ceRaw & (ceRaw - 1)) === 0) ? ceRaw : CACHE_ENTRIES;
      // aux CPU 頂端區必須整段在主 CPU cache 之下，否則雙 CPU state/cache 互踩（aux_worker.js auxTopOffset）
      if (topOffset && topOffset < STATE_BYTES + this.cacheEntries * 8)
        throw new Error('topOffset 太小：' + topOffset + ' < STATE_BYTES+cacheEntries*8=' + (STATE_BYTES + this.cacheEntries * 8));
      this.cacheBase = this.stateBase - this.cacheEntries * 8;   // 客體位址不得進入 [cacheBase, memBytes)；擴槽使 cacheBase 下移、客體上限略縮
      this.prot = new Uint8Array(this.buf, this.protBase, memBytes / PROT_PAGE);
      // 堆疊下限（僅供記錄與初始化）：不再用來判斷溢位。溢位＝存取落在未映射／保護頁（SIGSEGV，頁權限表）。
      // stackRlimit（RLIMIT_STACK）：主堆疊的上限，堆疊區＝ [cacheBase−stackRlimit, cacheBase)；其下方未映射，就是 guard。
      this.stackFloor = opts.stackFloor !== undefined ? opts.stackFloor : (opts.stackRlimit ? this.cacheBase - opts.stackRlimit : DEFAULT_STACK_FLOOR);
      // 預設（裸 CPU）：客體 RAM 全部可讀寫執行，與舊的範圍檢查行為相同；linux_abi 會改成實際映射。
      if (!opts.sharedProt) this.prot.fill(15, 0, Math.ceil(this.cacheBase / PROT_PAGE));
      this.S = new Int32Array(this.buf, this.stateBase, STATE_BYTES / 4);
      this.S[19] = this.stackFloor;   // 狀態區 slot 19：堆疊下限（每個執行緒可以不同；JIT 也從這裡讀）
      this.S[26] = 0x1f80;   // MXCSR 預設值（SSE；fxsave／ldmxcsr 用）
      this.jit = !!opts.jit;
      this.threshold = opts.threshold || 50;
      this.deferInstr = opts.deferInstr || 0;   // §2.275 大複合區塊延後編譯門檻（指令數，0=關）
      this.deferThreshold = opts.deferThreshold || 500;
      // §2.737 同步編譯預算：tryCompile 在分派迴圈內同步跑 collect+translate+Module，
      // 先前每幀無上限，閒置輪詢/新場景大量 entry 跨 threshold 就整幀被編譯吃掉
      // （25fps→1-10fps）。compileBudgetMs>0 時每 compileBudgetWindowMs 窗口最多花
      // 這麼多毫秒在編譯（第一份永遠放行保進度，超支記帳擋後續）；超預算走既有
      // deferUntil 延後（tier baseline 由分派器還原續跑、一般 entry 續直譯），
      // 不計 compileCount、不黑名單。裸 CPU 預設 0＝關（差分測試/sampler 不受影響），
      // 產品路徑 m0_run 預設 6ms/33ms。
      this.compileBudgetMs = opts.compileBudgetMs || 0;
      this.compileBudgetWindowMs = opts.compileBudgetWindowMs || 33;
      this._compileWindowStart = 0;
      this._compileWindowMs = 0;
      // §2.435 profile 自動接線：superblock 熱方向拉直（§2.321）需 branchProfile、pgo 間接
      // guard（§2.406）需 indirectProfile，先前只有 sampler 會建立，正式宿主路徑（worker_entry/
      // m0_run）從未建立，兩功能在產品路徑等於沒開。用 setter 攔 jitEnable 設定（建構子 opts
      // 與 sampler probe 建構後覆寫 cpu.jitEnable 兩條路徑都涵蓋）：含對應概念就自動建立計數
      // Map，不含不建立（undefined，byte-identical）。只建不刪：概念後關閉計數續跑但 factory
      // 不傳入，僅多直譯期計數成本。sampler 仍可覆寫成新 Map 量測。
      { let jitEnableVal = '';
        Object.defineProperty(this, 'jitEnable', { enumerable: true, configurable: true,
          get: () => jitEnableVal,
          set: (v) => { jitEnableVal = v || ''; const concepts = jitEnableVal.split(',');
            if (concepts.includes('superblock') && !this.branchProfile) this.branchProfile = new Map();
            if (concepts.includes('pgo') && !this.indirectProfile) this.indirectProfile = new Map(); } }); }
      this.jitEnable = opts.jitEnable || '';   // §2.294 BFS 概念開關（逗號分隔）；產品預設 tiered 由 m0_run 傳入，裸 CPU 預設全關供差分測試 off 對照
      this.deferUntil = new Map();
      this.dcache = new Map();
      this.compileCount = new Map();   // eip → 翻過幾次（只增不減；超過上限就永遠交給直譯）
      this.lastEip = 0;
      this.hits = new Map();
      this.blocks = new Map();   // eip → 編好的 wasm 函式（null＝翻不了）
      this.stats = { interp: 0, jitCalls: 0, compiled: 0, compileMs: 0, failed: [] };
      // 取樣器掛鉤（tools/x86_sampler.js）：只有全域 __wineX86Probe 存在時才呼叫，把新 CPU 交給它；正常執行不受影響
      if (typeof globalThis !== 'undefined' && typeof globalThis.__wineX86Probe === 'function') globalThis.__wineX86Probe(this);
      this.jitFactory = opts.jitFactory || null;
      this.onInt = opts.onInt || null;
      this.mirrorSnap = opts.mirrorSnap !== false;   // §2.248 fpuMirrorIn snapshot 跳過（A/B：opts.mirrorSnap=false）
    this.validateWord = opts.validateWord !== undefined ? !!opts.validateWord : !(typeof process !== 'undefined' && process.env && process.env.WINE_VALIDATE_BYTE);   // §2.253 SMC validate word-wise hash（WINE_VALIDATE_BYTE=1 回舊逐 byte A/B；compile 端 x86_jit 讀同一旗標）
      this._mirrorSnap = null;
      this.onSignal = opts.onSignal || null;   // 客體同步錯誤的處理器（linux_abi 提供；沒有就照舊丟出）
      this.accel = null;   // 宿主加速（installAccel 設定；null＝關閉，正常執行不受影響）
      // 串接表（B1）：所有編好的區塊共用一張 funcref 表；eip → 索引在 slotIdx。未編好的索引為 null。
      this.table = (this.jit && opts.chain !== false) ? new WebAssembly.Table({ element: 'anyfunc', initial: 64 }) : null;
      this.slotIdx = new Map();
      // 返回快取（B3）：[cacheBase + 8*(eip&(cacheEntries-1))] = eip，[+4] = 表索引；0xffffffff 表示空。
      for (let i = 0; i < this.cacheEntries; i++) this.dv.setUint32(this.cacheBase + i * 8, 0xffffffff, true);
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

    // 返回快取的槽位址。預設把高位元混進索引（函式進入點多半對齊 16，只取低位元會擠在少數格子）；
    // jitDisable=chainfix 回到舊行為（只取低位元、不重新發佈），供對照。翻譯器的 dynChain 用同一個算式。
    cacheSlot(eip) {
      const x = eip >>> 0, h = this.chainFix() ? (x ^ (x >>> 11)) : x;
      return this.cacheBase + ((h >>> 0) & (this.cacheEntries - 1)) * 8;
    }
    chainFix() {
      if (this._chainFixSrc !== this.jitDisable) { this._chainFixSrc = this.jitDisable; this._chainFix = !String(this.jitDisable || '').split(',').includes('chainfix'); }
      return this._chainFix !== false;
    }
    // 分派器走到已翻譯的區塊＝返回快取沒中（或被別的進入點蓋掉）：把它放回快取，下次直接串接
    republish(eip, fn) {
      const e = this.cacheSlot(eip);
      if (this.dv.getUint32(e, true) !== (eip >>> 0) || this.dv.getInt32(e + 4, true) !== fn.pubIdx) {
        this.dv.setUint32(e, eip >>> 0, true);
        this.dv.setInt32(e + 4, fn.pubIdx, true);
      }
    }

    setSlot(eip, fn) {
      const idx = this.slotOf(eip);
      this.table.set(idx, fn);
      // 發佈到返回快取（同一個位置後來的會覆蓋；未命中就回分派器，結果仍正確）
      const e = this.cacheSlot(eip);
      if (fn) fn.pubIdx = idx;   // 分派器命中時重新發佈用
      // §2.416 發佈側碰撞計數（僅編譯期、零執行期成本）：publish 總數、evictOther 覆蓋他人入口、republishSame 同入口重發
      const prev = this.dv.getUint32(e, true);
      this.stats.chainPublish = (this.stats.chainPublish || 0) + 1;
      if (prev === (eip >>> 0)) this.stats.chainRepublishSame = (this.stats.chainRepublishSame || 0) + 1;
      else if (prev !== 0xffffffff) this.stats.chainEvictOther = (this.stats.chainEvictOther || 0) + 1;
      this.dv.setUint32(e, eip >>> 0, true);
      this.dv.setInt32(e + 4, idx, true);
    }

    decodeAt(eip) {
      let ins = this.dcache.get(eip);
      if (ins !== undefined) {
        // SMC（自我修改碼）驗證：Storm SVid 生成 blitter 會 in-place patch jmp rel32
        // （寬度改變時 stub 跳轉目標跟著變），dcache 只以 eip 為鍵會拿到舊解碼，
        // 造成 Diablo 影片缺 128 欄寬的 band（HANDOFF 2.133）。逐位元組比對，
        // 不符就重解碼並清掉 JIT 翻譯（已編譯區塊可能含舊指令）。
        const raw = ins.raw, mem = this.mem8;
        let same = true;
        // word-wise SMC 比對（裝置微測 len3/4/7：dvMask 51/106/104 vs byte 82/119/150 ms/5M）：
        // ins.rawWords 為 decode 時預算的 LE word（尾 word 高 byte 補 0），rawLastMask 遮尾 word
        // 超出 ins.len 的 byte；讀到 eip+16<=cacheBase 已由 miss 路徑保證。無 rawWords（舊 ins）走 byte。
        const rw = ins.rawWords;
        if (rw) { const dv = this.dv, lm = ins.rawLastMask, last = rw.length - 1;
          for (let j = 0; j <= last; j++) { const w = dv.getUint32(eip + j * 4, true); if ((j === last ? (w & lm) >>> 0 : w) !== rw[j]) { same = false; break; } }
        } else for (let i = 0; i < raw.length; i++) if (mem[eip + i] !== raw[i]) { same = false; break; }
        if (same) { if (this._inScanStats) this.stats.scanDecodeHits = (this.stats.scanDecodeHits || 0) + 1; return ins; }
        if (this._inScanStats) this.stats.scanDecodeSmc = (this.stats.scanDecodeSmc || 0) + 1;
        this.dcache.delete(eip);
        if (!this.smcPages) this.smcPages = new Set();
        this.smcPages.add((eip >>> 0) >>> 12);
        this.stats.smc = (this.stats.smc || 0) + 1;
        if (this.blocks && this.blocks.size) this.evictSmcPages(new Set([(eip >>> 0) >>> 12]));   // §2.146：只 evict 相交區塊，不再全清
        ins = undefined;
      }
      if (ins === undefined) {
        // 位址必須在客體 RAM 之內（最長一條指令 15 位元組，且不能進到狀態區／快取區）
        if (eip < 0 || eip + 16 > this.cacheBase) throw new GuestSignal(SIG_SEGV, 1, eip >>> 0, 'eip ' + hex(eip) + ' is outside guest RAM');
        if (this._inScanStats) this.stats.scanDecodeMisses = (this.stats.scanDecodeMisses || 0) + 1;
        ins = decode(this.dv, eip);
        ins.raw = this.mem8.slice(eip, eip + ins.len);
        { const r = ins.raw, nw = (r.length + 3) >> 2; ins.rawWords = new Array(nw);
          for (let j = 0; j < nw; j++) ins.rawWords[j] = ((r[j * 4] || 0) | (r[j * 4 + 1] || 0) << 8 | (r[j * 4 + 2] || 0) << 16 | (r[j * 4 + 3] || 0) << 24) >>> 0;
          ins.rawLastMask = r.length % 4 ? (1 << ((r.length % 4) * 8)) - 1 : 0xffffffff; }
        if (this.dcache.size >= MAX_CACHE_ENTRIES) this.dcache.clear();
        this.dcache.set(eip, ins);
      }
      return ins;
    }

    // 檢查一次存取的首位元組（多位元組存取由呼叫者再檢查末位元組：兩者涵蓋至多兩頁）。
    // need：NEED_R（預設）、NEED_W、或 NEED_R|NEED_W。失敗：未映射（SEGV_MAPERR）或權限不符（SEGV_ACCERR）。
    checkAddr(a, need = NEED_R) {
      // 位址以無號 32 位元看待（4 GiB 位址空間的上半部 ≥ 2 GiB 時，有號相加的結果為負，仍是合法位址）
      const u = a >>> 0;
      if (u >= this.cacheBase - 3 || u < 4096) this.segvFault(u, need, 0);   // 空指標頁與快取區之外：永遠不可存取
      if (!this.pageProt) return u;
      const p = this.prot[u >>> 12];
      if ((p & need) !== need) this.segvFault(u, need, p);
      return u;
    }
    // 多位元組存取（n 位元組）：首位元組與末位元組都要檢查（跨頁時末位元組在另一頁）。
    checkSpan(a, n, need = NEED_R) {
      const u = this.checkAddr(a, need);
      if (n > 1) {
        if (this.pageProt) { if ((u & 0xfff) + n - 1 > 0xfff) this.checkAddr(u + n - 1, need); }
        else if (u + n - 1 >= this.cacheBase - 3) this.segvFault(u + n - 1, need, 0);
      }
      return u;
    }
    segvFault(u, need, p) { throw this.segvSignal(u, need, p); }
    segvSignal(u, need, p) {
      if (!(p & PROT_MAPPED)) return new GuestSignal(SIG_SEGV, SEGV_MAPERR, u, 'guest address ' + hex(u) + ' outside guest RAM (unmapped)');
      return new GuestSignal(SIG_SEGV, SEGV_ACCERR, u, 'guest address ' + hex(u) + ' protection violation (prot ' + (p & 7) + ', need ' + need + ')');
    }
    // 頁權限：把 [lo, hi) 所覆蓋的頁設為已映射、權限 perms（1 讀、2 寫、4 執行；0＝PROT_NONE，映射了但不可存取）。
    // 取消執行權限時，清掉所有已翻譯的區塊（串接的區塊不再逐一檢查，靠這裡保證不會執行到無執行權限的頁）。
    setProt(lo, hi, perms) { this.setProtRange(lo, hi, (perms & 7) | PROT_MAPPED); }
    // 取消映射：[lo, hi) 變成未映射（SEGV_MAPERR）。
    unmapProt(lo, hi) { this.setProtRange(lo, hi, 0); }
    setProtRange(lo, hi, v) {
      const a = Math.floor((lo >>> 0) / PROT_PAGE), b = Math.min(Math.ceil((hi >>> 0) / PROT_PAGE), this.prot.length);
      let dropX = false;
      for (let i = a; i < b; i++) { if ((this.prot[i] & NEED_X) && !(v & NEED_X)) dropX = true; this.prot[i] = v; }
      if (dropX && this.blocks) this.flushCache('dropX');
    }
    // 頁權限的值（未映射＝0；超出表範圍也是 0）。
    protOf(addr) { const i = (addr >>> 0) >>> 12; return i < this.prot.length ? this.prot[i] : 0; }

    push32(v) {
      const S = this.S;
      const sp = (S[4] - 4) | 0;
      this.dv.setInt32(this.checkSpan(sp >>> 0, 4, NEED_W), v, true);
      S[4] = sp;
    }

    push16(v) {
      const S = this.S;
      const sp = (S[4] - 2) | 0;
      this.dv.setUint16(this.checkSpan(sp >>> 0, 2, NEED_W), v & 0xffff, true);
      S[4] = sp;
    }

    // 通用運算元的有效位址（base + index*scale + disp，32 位元回繞）
    eaOf(o) {
      const S = this.S;
      let a = o.disp;
      if (o.base >= 0) a += S[o.base];
      if (o.index >= 0) a += S[o.index] * o.scale;
      if (o.gs) a += S[SLOT_GSBASE];   // GS 段覆寫：加上 set_thread_area 設定的基底
      if (o.fs) a += S[SLOT_FSBASE];   // FS 段覆寫（G4）
      return a >>> 0;
    }

    // 8／16 位元的 mul／imul／div／idiv。8 位元：AX 為被除數／乘積（商 AL、餘數 AH）；16 位元：DX:AX（商 AX、餘數 DX）
    muldivSub(ins, eip, next) {
      const S = this.S, sz = ins.size, mask = sz === 8 ? 0xff : 0xffff;
      const signed = ins.kind === 'imul1' || ins.kind === 'idiv';
      const toS = (v) => (sz === 8 ? (v << 24) >> 24 : (v << 16) >> 16);
      const src = this.readOp(ins.src, sz) & mask;
      if (ins.kind === 'mul' || ins.kind === 'imul1') {
        const a = sz === 8 ? (S[0] & 0xff) : (S[0] & 0xffff);
        const P = BigInt(signed ? toS(a) : a) * BigInt(signed ? toS(src) : src);
        const lo = Number(BigInt.asUintN(16, P));
        let fits;
        if (sz === 8) { S[0] = (S[0] & ~0xffff) | lo; fits = signed ? BigInt.asIntN(8, P) === P : (P >> 8n) === 0n; }
        else {
          const hi = Number(BigInt.asUintN(16, P >> 16n));
          S[0] = (S[0] & ~0xffff) | lo; S[2] = (S[2] & ~0xffff) | hi;
          fits = signed ? BigInt.asIntN(16, P) === P : (P >> 16n) === 0n;
        }
        const of = fits ? 0 : 1, half = sz === 8 ? (lo & 0xff) : lo;
        S[8] = half === 0 ? 1 : 0; S[9] = (half >> (sz - 1)) & 1; S[10] = of; S[11] = of; S[18] = pfOf(half & 0xff);
        return next;
      }
      const d = signed ? BigInt(toS(src)) : BigInt(src);
      if (d === 0n) throw new GuestSignal(SIG_FPE, 1, -1, 'divide by zero at eip ' + hex(eip));
      let n;
      if (sz === 8) n = signed ? BigInt((S[0] << 16) >> 16) : BigInt(S[0] & 0xffff);
      else { const u = (((S[2] & 0xffff) << 16) | (S[0] & 0xffff)) >>> 0; n = signed ? BigInt(u | 0) : BigInt(u); }
      const q = n / d, rem = n % d;
      const lim = signed ? (1n << BigInt(sz - 1)) : (1n << BigInt(sz));
      if (q >= lim || (signed && q < -lim)) throw new GuestSignal(SIG_FPE, 2, -1, 'divide overflow at eip ' + hex(eip));
      if (sz === 8) S[0] = (S[0] & ~0xffff) | ((Number(rem) & 0xff) << 8) | (Number(q) & 0xff);
      else { S[0] = (S[0] & ~0xffff) | (Number(q) & 0xffff); S[2] = (S[2] & ~0xffff) | (Number(rem) & 0xffff); }
      return next;
    }

    readOp(o, size) {
      switch (o.k) {
        case 'r': return size === 16 ? (this.S[o.r] & 0xffff) : this.S[o.r];
        case 'r8': return regByte(this.S, o.r);
        case 'i': return size === 8 ? (o.v & 0xff) : size === 16 ? (o.v & 0xffff) : o.v;
        case 'm': {
          const a = this.checkSpan(this.eaOf(o), size === 8 ? 1 : size === 16 ? 2 : 4, NEED_R);
          if (size === 16) return this.dv.getUint16(a, true);
          return size === 8 ? this.dv.getUint8(a) : this.dv.getInt32(a, true);
        }
        default: throw new Error('bad operand kind ' + o.k);
      }
    }

    writeOp(o, size, v) {
      switch (o.k) {
        case 'r':
          if (size === 16) this.S[o.r] = (this.S[o.r] & ~0xffff) | (v & 0xffff);   // 16 位元：只改低 16 位元
          else this.S[o.r] = v | 0;
          return;
        case 'r8': setRegByte(this.S, o.r, v); return;
        case 'm': {
          const a = this.checkSpan(this.eaOf(o), size === 8 ? 1 : size === 16 ? 2 : 4, NEED_W);
          if (size === 16) { this.dv.setUint16(a, v & 0xffff, true); return; }
          if (size === 8) this.dv.setUint8(a, v & 0xff); else this.dv.setInt32(a, v | 0, true);
          return;
        }
        default: throw new Error('bad operand kind ' + o.k + ' as destination');
      }
    }

    // ---- guest 原子語意（LOCK 前綴、cmpxchg／xadd／xchg 記憶體形式、cmpxchg8b）----
    // 共享記憶體（aux 音訊緒與主緒共用 guest RAM）時，RMW 必須是單一原子步驟，否則兩緒交錯會遺失更新
    // （spinlock／Interlocked* 全靠這個）。非共享時 JS／wasm 單執行緒同步執行本來就不可分割，走原 plain 路徑。
    readMemAt(a, size) {
      return size === 8 ? this.dv.getUint8(a) : size === 16 ? this.dv.getUint16(a, true) : (this.dv.getInt32(a, true) >>> 0);
    }
    writeMemAt(a, size, v) {
      if (size === 8) this.dv.setUint8(a, v & 0xff);
      else if (size === 16) this.dv.setUint16(a, v & 0xffff, true);
      else this.dv.setInt32(a, v | 0, true);
    }
    // 原子 RMW：fn(舊值) → 新值，回傳舊值（皆為 size 遮罩後的無號值）。fn 必須是純函數（CAS 重試會重呼叫；
    // 呼叫端用 closure 捕捉旗標時，最後一次呼叫對應成功的那個舊值）。
    // 作法：對包含運算元的對齊 32 位元容器做 Atomics.compareExchange 迴圈——8／16 位元與未對齊但不跨
    // 32 位元邊界的運算元都涵蓋（x86 允許未對齊 LOCK，硬體走 split-lock；這裡容器 CAS 等價）。
    // 跨 32 位元邊界（dword 未對齊、word 在 offset 3）沒有單一容器，退回 plain RMW：與對齊原子操作
    // 重疊並發時不保證原子（已知限制；Interlocked* 與編譯器產生的原子操作都是自然對齊，不受影響）。
    atomicRmwMem(addr, size, fn) {
      const a = this.checkSpan(addr, size >> 3, NEED_R | NEED_W);
      const mask = size === 8 ? 0xff : size === 16 ? 0xffff : 0xffffffff;
      if ((a & 3) + (size >> 3) > 4) { const old = this.readMemAt(a, size); this.writeMemAt(a, size, fn(old) & mask); return old; }
      const i32 = this._atomicI32 || (this._atomicI32 = new Int32Array(this.buf));
      const idx = a >> 2, shift = (a & 3) * 8;
      for (;;) {
        const cur = Atomics.load(i32, idx);
        const old = size === 32 ? (cur >>> 0) : ((cur >>> shift) & mask);   // 無號正規化（& 0xffffffff 會變有號）
        const next = (cur & ~(mask << shift)) | ((fn(old) & mask) << shift);
        if (Atomics.compareExchange(i32, idx, cur, next | 0) === cur) return old;
      }
    }

    // 通用指令（kind='gx'）的直譯。回傳下一個 eip。
    stepGx(ins, eip, next) {
      const S = this.S;
      switch (ins.k) {
        case 'alu': {
          const cin = (ins.alu === 'adc' || ins.alu === 'sbb') ? S[10] : 0;
          if (ins.lock && ins.write && ins.dst.k === 'm' && this.shared) {   // LOCK add/or/adc/sbb/and/sub/xor [mem],r/imm
            const addr = this.eaOf(ins.dst), b = this.readOp(ins.src, ins.size);
            let f; this.atomicRmwMem(addr, ins.size, (old) => { f = aluJS(ins.alu, ins.size, old, b, cin); return f.r; });
            setAllFlags(S, f); return next;
          }
          const a = this.readOp(ins.dst, ins.size);
          const b = this.readOp(ins.src, ins.size);
          const f = aluJS(ins.alu, ins.size, a, b, cin);
          setAllFlags(S, f);
          if (ins.write) this.writeOp(ins.dst, ins.size, f.r);
          return next;
        }
        case 'incdec': {
          if (ins.lock && ins.dst.k === 'm' && this.shared) {   // LOCK inc/dec [mem]（InterlockedIncrement 形狀）
            const cf = S[10]; let f;
            this.atomicRmwMem(this.eaOf(ins.dst), ins.size, (old) => { f = aluJS(ins.delta < 0 ? 'sub' : 'add', ins.size, old, 1, 0); return f.r; });
            setAllFlags(S, f); S[10] = cf; return next;
          }
          const a = this.readOp(ins.dst, ins.size);
          const cf = S[10];
          const f = aluJS(ins.delta < 0 ? 'sub' : 'add', ins.size, a, 1, 0);
          setAllFlags(S, f);
          S[10] = cf;   // inc／dec 不改 CF
          this.writeOp(ins.dst, ins.size, f.r);
          return next;
        }
        case 'mov': this.writeOp(ins.dst, ins.size, this.readOp(ins.src, ins.size)); return next;
        case 'lea': { const ea = this.eaOf(ins.mem) | 0; S[ins.d] = ins.o16 ? (S[ins.d] & ~0xffff) | (ea & 0xffff) : ea; return next; }
        case 'bcd': return this.execBcd(ins, eip, next);
        case 'xchg': {
          if (this.shared && (ins.a.k === 'm' || ins.b.k === 'm')) {   // xchg 記憶體形式隱含 LOCK
            const m = ins.a.k === 'm' ? ins.a : ins.b, r = ins.a.k === 'm' ? ins.b : ins.a;
            const addr = this.eaOf(m), v = this.readOp(r, ins.size);
            const old = this.atomicRmwMem(addr, ins.size, () => v);
            this.writeOp(r, ins.size, old); return next;
          }
          const a = this.readOp(ins.a, ins.size), b = this.readOp(ins.b, ins.size);
          // 先寫記憶體運算元（它的位址要用寫入前的暫存器值），再寫暫存器
          if (ins.a.k === 'm') { this.writeOp(ins.a, ins.size, b); this.writeOp(ins.b, ins.size, a); }
          else { this.writeOp(ins.b, ins.size, a); this.writeOp(ins.a, ins.size, b); }
          return next;
        }
        case 'movx': {
          const v = this.readOp(ins.src, 8);
          S[ins.d] = ins.signed ? ((v << 24) >> 24) : v;
          return next;
        }
        case 'setcc': this.writeOp(ins.dst, 8, condJS(S, ins.cc) ? 1 : 0); return next;
        case 'cmov': if (condJS(S, ins.cc)) S[ins.d] = this.readOp(ins.src, 32) | 0; return next;
        case 'cdq':
          if (ins.o16) { S[2] = (S[2] & ~0xffff) | ((S[0] & 0x8000) ? 0xffff : 0); return next; }   // cwd
          S[2] = S[0] >> 31; return next;
        case 'cwde':
          if (ins.o16) { S[0] = (S[0] & ~0xffff) | (((S[0] << 24) >> 24) & 0xffff); return next; }   // cbw
          S[0] = (S[0] << 16) >> 16; return next;
        case 'push':
          if (ins.seg) {   // 段暫存器的 32 位元 push：只寫低 16 位元，高半保留（本機原生的行為）
            const sp = ((S[4] - 4) | 0) >>> 0;
            this.dv.setUint16(this.checkSpan(sp, 4, NEED_W), this.readOp(ins.src, 16), true);
            S[4] = sp | 0;
            return next;
          }
          this.push32(this.readOp(ins.src, 32) | 0); return next;
        case 'pop': {
          const sp = S[4] >>> 0;
          const v = this.dv.getInt32(this.checkSpan(sp, 4), true);
          S[4] = (sp + 4) | 0;
          this.writeOp(ins.dst, 32, v);   // 目的地是 [esp+...] 時，位址在 esp 增加之後才算（x86 的規定）
          return next;
        }
        case 'pushseg': {   // push fs／gs：推目前選擇子（低 16 位元；32 位元形式高半保留，與 push es 等一致）
          const v = (ins.seg === 5 ? S[SLOT_GSSEL] : S[SLOT_FSSEL]) & 0xffff;
          const sz = ins.o16 ? 2 : 4, sp = ((S[4] - sz) | 0) >>> 0;
          this.dv.setUint16(this.checkSpan(sp, sz, NEED_W), v, true);
          S[4] = sp | 0;
          return next;
        }
        case 'popseg2': {   // pop fs／gs：載入選擇子；表項目命中才換基底，未知選擇子保留原基底（push/pop 配對不 clobber TEB 的 FS base）
          const sz = ins.o16 ? 2 : 4, sp = S[4] >>> 0;
          const v = this.dv.getUint16(this.checkSpan(sp, sz), true);
          S[4] = (sp + sz) | 0;
          const e = (v >> 3) - 6;
          if (ins.seg === 5) { S[SLOT_GSSEL] = v; if (e >= 0 && e <= 2) S[SLOT_GSBASE] = S[SLOT_TLS0 + e]; }
          else { S[SLOT_FSSEL] = v; if (e >= 0 && e <= 2) S[SLOT_FSBASE] = S[SLOT_TLS0 + e]; }
          return next;
        }
        case 'push16': this.push16(this.readOp(ins.src, 16)); return next;
        case 'pop16': {
          const sp = S[4] >>> 0;
          const v = this.dv.getUint16(this.checkSpan(sp, 2), true);
          S[4] = (sp + 2) | 0;
          this.writeOp(ins.dst, 16, v);
          return next;
        }
        case 'popseg': {   // pop es／ss／ds：只調整 esp（扁平段，不寫入）
          const sp = S[4] >>> 0;
          this.checkSpan(sp, 4);
          S[4] = (sp + (ins.o16 ? 2 : 4)) | 0;
          return next;
        }
        case 'shift': {
          const c = ins.cnt.cl ? (S[1] & 31) : (ins.cnt.imm & 31);
          if (ins.kind === 'rcl' || ins.kind === 'rcr') {   // 連進位一起旋轉（寬度＋1 位元）
            const w = BigInt(ins.size), k = BigInt(c % (ins.size + 1));
            if (c === 0) return next;
            const all = (1n << (w + 1n)) - 1n, a = BigInt(this.readOp(ins.dst, ins.size) >>> 0) & ((1n << w) - 1n);
            const x = (BigInt(S[10]) << w) | a, left = ins.kind === 'rcl';
            const y = k === 0n ? x : (left ? (x << k) | (x >> (w + 1n - k)) : (x >> k) | (x << (w + 1n - k))) & all;
            const r = Number(y & ((1n << w) - 1n)), cf = Number(y >> w), top = (r >>> (ins.size - 1)) & 1;
            const of = left ? top ^ cf : top ^ ((r >>> (ins.size - 2)) & 1);
            this.writeOp(ins.dst, ins.size, r); S[10] = cf; S[11] = of;
            return next;
          }
          if (ins.size === 8) {
            if (c === 0) return next;
            const f8 = shiftJS8(ins.kind, this.readOp(ins.dst, 8), c);
            this.writeOp(ins.dst, 8, f8.r);
            if (ins.kind !== 'rol' && ins.kind !== 'ror') { S[8] = f8.r === 0 ? 1 : 0; S[9] = (f8.r >>> 7) & 1; S[18] = pfOf(f8.r); }
            S[10] = f8.cf; S[11] = f8.of;
            return next;
          }
          if (ins.size === 16) {
            if (c === 0) return next;
            const f16 = shiftJS16(ins.kind, this.readOp(ins.dst, 16), c);
            this.writeOp(ins.dst, 16, f16.r);
            if (ins.kind !== 'rol' && ins.kind !== 'ror') { S[8] = f16.r === 0 ? 1 : 0; S[9] = (f16.r >>> 15) & 1; S[18] = pfOf(f16.r); }
            S[10] = f16.cf; S[11] = f16.of;
            return next;
          }
          if (ins.size !== 32) throw new GuestFault('shift of size ' + ins.size + ' is not supported at eip ' + hex(eip));
          if (c === 0) return next;   // 次數為 0：旗標與運算元都不變
          const a = this.readOp(ins.dst, 32);
          const f = shiftJS(ins.kind, a, c);
          this.writeOp(ins.dst, 32, f.r);
          if (ins.kind !== 'rol' && ins.kind !== 'ror') { S[8] = f.r === 0 ? 1 : 0; S[9] = (f.r >>> 31) & 1; S[18] = pfOf(f.r); }
          S[10] = f.cf; S[11] = f.of;
          return next;
        }
        case 'unary': {
          if (ins.lock && ins.dst.k === 'm' && this.shared) {   // LOCK not/neg [mem]
            if (ins.kind === 'not') { this.atomicRmwMem(this.eaOf(ins.dst), ins.size, (old) => ~old); return next; }
            let f; this.atomicRmwMem(this.eaOf(ins.dst), ins.size, (old) => { f = aluJS('sub', ins.size, 0, old, 0); return f.r; });
            setAllFlags(S, f); return next;
          }
          const a = this.readOp(ins.dst, ins.size);
          if (ins.kind === 'not') { this.writeOp(ins.dst, ins.size, ins.size === 8 ? (~a & 0xff) : ~a); return next; }
          const f = aluJS('sub', ins.size, 0, a, 0);   // neg：0 - x
          setAllFlags(S, f);
          this.writeOp(ins.dst, ins.size, f.r);
          return next;
        }
        case 'imul': {
          const sz = ins.size === 16 ? 16 : 32;   // 66 前綴：16 位元乘法（只改低 16 位元，旗標依 16 位元結果）
          const sx = (v) => (sz === 16 ? (v << 16) >> 16 : v | 0);
          const x = ins.imm === null ? sx(S[ins.d]) : sx(this.readOp(ins.src, sz));
          const y = ins.imm === null ? sx(this.readOp(ins.src, sz)) : sx(ins.imm);
          const P = BigInt(x) * BigInt(y);
          const lo = BigInt.asIntN(sz, P);
          const r = Number(lo);
          const of = lo === P ? 0 : 1;
          S[8] = r === 0 ? 1 : 0; S[9] = r < 0 ? 1 : 0; S[10] = of; S[11] = of; S[18] = pfOf(r);
          S[ins.d] = sz === 16 ? ((S[ins.d] & ~0xffff) | (r & 0xffff)) : r;
          return next;
        }
        case 'muldiv': {
          if (ins.size === 8 || ins.size === 16) return this.muldivSub(ins, eip, next);
          const kind = ins.kind;
          if (kind === 'mul') {
            const P = BigInt(S[0] >>> 0) * BigInt(this.readOp(ins.src, 32) >>> 0);
            const lo = Number(P & 0xffffffffn), hi = Number(P >> 32n);
            S[0] = lo | 0; S[2] = hi | 0;
            const of = hi !== 0 ? 1 : 0;
            S[8] = lo === 0 ? 1 : 0; S[9] = (lo >>> 31) & 1; S[10] = of; S[11] = of; S[18] = pfOf(lo);
            return next;
          }
          if (kind === 'imul1') {
            const P = BigInt(S[0] | 0) * BigInt(this.readOp(ins.src, 32) | 0);
            const lo = BigInt.asUintN(32, P), hi = BigInt.asUintN(32, P >> 32n);
            S[0] = Number(lo) | 0; S[2] = Number(hi) | 0;
            const of = BigInt.asIntN(32, P) === P ? 0 : 1;
            S[8] = lo === 0n ? 1 : 0; S[9] = Number((lo >> 31n) & 1n); S[10] = of; S[11] = of; S[18] = pfOf(Number(lo & 0xffn));
            return next;
          }
          const d = this.readOp(ins.src, 32);
          if (kind === 'div') {
            const dv = BigInt(d >>> 0);
            if (dv === 0n) throw new GuestSignal(SIG_FPE, 1, -1, 'divide by zero at eip ' + hex(eip));
            const n = (BigInt(S[2] >>> 0) << 32n) | BigInt(S[0] >>> 0);
            const q = n / dv, rem = n % dv;
            if (q > 0xffffffffn) throw new GuestSignal(SIG_FPE, 2, -1, 'divide overflow at eip ' + hex(eip));
            S[0] = Number(q) | 0; S[2] = Number(rem) | 0;
            return next;
          }
          // idiv
          const dv = BigInt(d | 0);
          if (dv === 0n) {
            // 診斷：除數為零時附暫存器與 ESI/EDI 周邊記憶體，定位是哪個物件欄位未初始化
            let dbg = ' regs=' + Array.from({length:8},(_,i)=>hex(S[i]>>>0)).join(',');
            for (const [nm,base] of [['esi',S[6]>>>0],['edi',S[7]>>>0]]) {
              if (base > 0x10000 && base < 0x7f000000) {
                const words=[]; for (let o=0;o<0x180;o+=4) words.push(hex(this.dv.getUint32(base+o,true)));
                dbg += ' ' + nm + '@' + hex(base) + '=[' + words.join(',') + ']';
              }
            }
            throw new GuestSignal(SIG_FPE, 1, -1, 'divide by zero at eip ' + hex(eip) + dbg);
          }
          const n = (BigInt(S[2] | 0) << 32n) + BigInt(S[0] >>> 0);
          const q = n / dv, rem = n % dv;
          if (q > 2147483647n || q < -2147483648n) throw new GuestSignal(SIG_FPE, 2, -1, 'divide overflow at eip ' + hex(eip));
          S[0] = Number(q) | 0; S[2] = Number(rem) | 0;
          return next;
        }
        default: return this.stepExt(ins, eip, next);
      }
    }


    // SIMD 指令（語意的共用部分在工廠頂端「SIMD 語意」一節）
    // BCD 調整（daa das aaa aas aam aad），語意照 Intel SDM
    execBcd(ins, eip, next) {
      const S = this.S, which = ins.which;
      let al = S[0] & 0xff, ah = (S[0] >>> 8) & 0xff, cf = S[10], af = auxCarry;
      if (which === 'daa' || which === 'das') {
        const sign = which === 'daa' ? 1 : -1, old = al, oldCf = cf;
        cf = 0;
        if ((al & 0x0f) > 9 || af) { const t = al + 6 * sign; cf = oldCf | (t > 0xff || t < 0 ? 1 : 0); al = t & 0xff; af = 1; } else af = 0;
        if (old > 0x99 || oldCf) { al = (al + 0x60 * sign) & 0xff; cf = 1; } else if (which === 'daa') cf = 0;
      } else if (which === 'aaa' || which === 'aas') {
        if ((al & 0x0f) > 9 || af) { const ax = (((ah << 8) | al) + (which === 'aaa' ? 0x106 : -6)) & 0xffff; al = ax & 0xff; ah = ax >>> 8; if (which === 'aas') ah = (ah - 1) & 0xff; af = 1; cf = 1; } else { af = 0; cf = 0; }
        al &= 0x0f;
      } else if (which === 'aam') {
        if (!ins.base) throw new GuestSignal(SIG_FPE, 2, -1, 'divide error (aam 0) at eip ' + hex(eip));
        ah = Math.floor(al / ins.base); al %= ins.base;
      } else { al = (al + ah * ins.base) & 0xff; ah = 0; }
      S[0] = (S[0] & ~0xffff) | (ah << 8) | al;
      S[8] = al === 0 ? 1 : 0; S[9] = al >>> 7; S[18] = pfOf(al); S[10] = cf; auxCarry = af;
      return next;
    }

    execSse(ins, eip, next) {
      const S = this.S, dv = this.dv, map = ins.map || '0f', b2 = ins.b2, pfx = ins.pfx, imm = ins.imm | 0;
      const mmx = map === '3dn' || (map === '0f' ? isMmxOp(b2, pfx) : pfx === '' && (map === '38' ? b2 <= 0x1e : b2 === 0x0f));   // SHA 沒有前綴但用 XMM
      const base = mmx ? MM_SLOT : 32;
      const n = mmx ? 8 : 16;
      const rc = (S[26] >>> 13) & 3;   // MXCSR.RC（狀態區 slot 26）
      const regBytes = (slot) => new Uint8Array(this.buf, this.stateBase + 4 * slot, 16);
      const rd = (b, r) => regBytes(b + 4 * r).slice();
      const wr = (b, r, v, len) => { const t = regBytes(b + 4 * r); if (len === undefined) len = b === MM_SLOT ? 8 : 16; t.set(v.subarray(0, len)); if (b === MM_SLOT) t.fill(0, 8); return next; };
      const memEa = () => this.eaOf(ins.rm) >>> 0;
      // 來源運算元：記憶體只讀 len 位元組，其餘補 0
      const load = (len) => { const r = vec(); if (len) { const a = this.checkSpan(memEa(), len, NEED_R); r.set(new Uint8Array(this.buf, a, len)); } return r; };
      const src = (len = n, b = base) => ins.rm.k === 'r' || ins.rm.k === 'r8' ? rd(b, ins.rm.r) : load(len);
      const store = (v, len) => { const a = this.checkSpan(memEa(), len, NEED_W); new Uint8Array(this.buf, a, len).set(v.subarray(0, len)); return next; };
      const storeRm = (v, len, b = base) => ins.rm.k === 'r' ? wr(b, ins.rm.r, v, len) : store(v, len);
      const dst = () => rd(base, ins.reg);
      const put = (v) => wr(base, ins.reg, v);
      const gprSrc32 = () => ins.rm.k === 'r' ? S[ins.rm.r] : dv.getInt32(this.checkSpan(memEa(), 4, NEED_R), true);
      const flags = (zf, cf, sf, of, pf) => { S[8] = zf; S[9] = sf; S[10] = cf; S[11] = of; S[18] = pf; };

      if (map === '3dn') {
        const r = now3d(b2, dst(), src(8));
        if (!r) throw new GuestSignal(SIG_ILL, 0, -1, 'unsupported 3DNow! suffix ' + hex(b2) + ' at eip ' + hex(eip));
        return put(r);
      }
      if (map === '4a') {   // extrq／insertq：在低 64 位元取出或插入位元欄
        const insert = pfx === 'f2', other = V(rd(32, ins.rm.r), 'u64');
        const target = insert || b2 === 0x79 ? ins.reg : ins.rm.r, ctl = b2 === 0x78 ? ins.imm : Number((insert ? other[1] : other[0]) & 0xffffn);
        const len = BigInt((ctl & 63) || 64), at = BigInt((ctl >> 8) & 63), mask = (1n << len) - 1n;
        const d = rd(32, target), o = V(d, 'u64');
        o[0] = insert ? (o[0] & ~(mask << at)) | ((other[0] & mask) << at) : (o[0] >> at) & mask;
        return wr(32, target, d);
      }
      if (map === '38') return this.execSse38(ins, next, { n, mmx, base, rc, rd, wr, src, dst, put, load, flags, memEa });
      if (map === '3a') return this.execSse3a(ins, next, { n, mmx, base, rc, rd, wr, src, dst, put, load, flags, memEa, storeRm, gprSrc32 });

      // ── 浮點形式：ps（4×f32）／pd（2×f64）／ss（低 f32）／sd（低 f64）
      const form = pfx === '66' ? 'pd' : pfx === 'f3' ? 'ss' : pfx === 'f2' ? 'sd' : 'ps';
      const fsrc = () => src(form === 'ss' ? 4 : form === 'sd' ? 8 : 16);
      const floatMap = (f32fn, f64fn) => {
        const d = dst(), s = fsrc(), r = d.slice();
        if (form === 'ps' || form === 'ss') { const a = V(d, 'u32'), b = V(s, 'u32'), o = V(r, 'u32'); for (let i = 0; i < (form === 'ps' ? 4 : 1); i++) o[i] = f32fn(a[i], b[i]); }
        else { const a = V(d, 'u64'), b = V(s, 'u64'), o = V(r, 'u64'); for (let i = 0; i < (form === 'pd' ? 2 : 1); i++) o[i] = f64fn(a[i], b[i]); }
        return put(r);
      };
      const arith = (op) => floatMap((a, b) => op32(op, a, b, rc), (a, b) => op64(op, a, b));
      const logic = (fn) => { const s = src(16), d = dst(); return put(lanes2('u32', 16, d, s, fn)); };

      switch (b2) {
        case 0x10: case 0x28: {   // movups／movupd／movss／movsd、movaps／movapd
          if (b2 === 0x10 && (pfx === 'f3' || pfx === 'f2')) { const len = pfx === 'f3' ? 4 : 8, s = src(len); return wr(32, ins.reg, s, ins.rm.k === 'r' ? len : 16); }
          return put(src(16));
        }
        case 0x11: case 0x29: case 0x2b: {
          const d = dst();
          if (b2 === 0x11 && (pfx === 'f3' || pfx === 'f2')) return storeRm(d, pfx === 'f3' ? 4 : 8);
          if (b2 === 0x2b && (pfx === 'f3' || pfx === 'f2')) return store(d, pfx === 'f3' ? 4 : 8);   // movntss／movntsd
          return storeRm(d, 16);
        }
        case 0x12: {
          const d = dst();
          if (pfx === 'f3') { const o = V(d, 'u32'), s = V(src(16), 'u32'); o[0] = s[0]; o[1] = s[0]; o[2] = s[2]; o[3] = s[2]; return put(d); }
          if (pfx === 'f2') { const o = V(d, 'u64'), s = V(src(8), 'u64'); o[0] = s[0]; o[1] = s[0]; return put(d); }
          const s = src(8), o = V(d, 'u64'); o[0] = V(s, 'u64')[pfx === '' && ins.rm.k === 'r' ? 1 : 0]; return put(d);   // movlps／movlpd／movhlps
        }
        case 0x13: return store(dst(), 8);
        case 0x16: {
          const d = dst();
          if (pfx === 'f3') { const o = V(d, 'u32'), s = V(src(16), 'u32'); o[0] = s[1]; o[1] = s[1]; o[2] = s[3]; o[3] = s[3]; return put(d); }
          V(d, 'u64')[1] = V(src(8), 'u64')[0]; return put(d);   // movhps／movhpd／movlhps
        }
        case 0x17: return store(dst().subarray(8), 8);
        case 0x14: case 0x15: return put(unpack(pfx === '66' ? 'u64' : 'u32', 16, b2 === 0x15, dst(), src(16)));
        case 0x2a: {   // cvtpi2ps／cvtpi2pd／cvtsi2ss／cvtsi2sd
          const d = rd(32, ins.reg);
          if (pfx === 'f3') { V(d, 'u32')[0] = i32ToF32(gprSrc32(), rc); return wr(32, ins.reg, d); }
          if (pfx === 'f2') { V(d, 'f64')[0] = gprSrc32(); return wr(32, ins.reg, d); }
          const s = V(src(8, MM_SLOT), 'i32');
          if (pfx === '66') { const o = V(d, 'f64'); o[0] = s[0]; o[1] = s[1]; }
          else { const o = V(d, 'u32'); o[0] = i32ToF32(s[0], rc); o[1] = i32ToF32(s[1], rc); }
          return wr(32, ins.reg, d);
        }
        case 0x2c: case 0x2d: {   // cvt(t)ps2pi／cvt(t)pd2pi／cvt(t)ss2si／cvt(t)sd2si
          const mode = b2 === 0x2c ? 3 : rc;
          if (pfx === 'f3') { S[ins.reg] = toI32(f32of(V(src(4, 32), 'u32')[0]), mode); return next; }
          if (pfx === 'f2') { S[ins.reg] = toI32(V(src(8, 32), 'f64')[0], mode); return next; }
          const r = vec(), o = V(r, 'i32');
          if (pfx === '66') { const s = V(src(16, 32), 'f64'); o[0] = toI32(s[0], mode); o[1] = toI32(s[1], mode); }
          else { const s = V(src(8, 32), 'u32'); o[0] = toI32(f32of(s[0]), mode); o[1] = toI32(f32of(s[1]), mode); }
          return wr(MM_SLOT, ins.reg, r);
        }
        case 0x2e: case 0x2f: {   // ucomiss／comiss／ucomisd／comisd
          let a, b;
          if (pfx === '66') { a = V(dst(), 'f64')[0]; b = V(src(8), 'f64')[0]; }
          else { a = f32of(V(dst(), 'u32')[0]); b = f32of(V(src(4), 'u32')[0]); }
          const un = a !== a || b !== b;
          flags(un || a === b ? 1 : 0, un || a < b ? 1 : 0, 0, 0, un ? 1 : 0);
          return next;
        }
        case 0x50: {   // movmskps／movmskpd
          const s = V(src(16), 'u32'); let m = 0;
          if (pfx === '66') m = (s[1] >>> 31) | ((s[3] >>> 31) << 1); else for (let i = 0; i < 4; i++) m |= (s[i] >>> 31) << i;
          S[ins.reg] = m; return next;
        }
        case 0x51: return floatMap((a, b) => sqrt32(b, rc), (a, b) => sqrt64(b));
        case 0x52: case 0x53: {   // rsqrt／rcp（硬體是 12 位元近似，這裡給精確值）
          const f = b2 === 0x52 ? (x) => 1 / Math.sqrt(x) : (x) => 1 / x;
          return floatMap((a, b) => { if (isNaN32(b)) return (b | 0x400000) >>> 0; const x = f32of(b), e = f(x); return e !== e ? DEF32 : u32of(e); }, null);
        }
        case 0x54: return logic((a, b) => a & b);
        case 0x55: return logic((a, b) => ~a & b);
        case 0x56: return logic((a, b) => a | b);
        case 0x57: return logic((a, b) => a ^ b);
        case 0x58: return arith('add');
        case 0x59: return arith('mul');
        case 0x5c: return arith('sub');
        case 0x5d: return arith('min');
        case 0x5e: return arith('div');
        case 0x5f: return arith('max');
        case 0x5a: {   // cvtps2pd／cvtpd2ps／cvtss2sd／cvtsd2ss
          const d = dst();
          if (pfx === '') { const s = V(src(8), 'u32'), o = V(d, 'u64'), a = s[0], b = s[1]; o[0] = f32To64(a); o[1] = f32To64(b); return put(d); }
          if (pfx === 'f3') { V(d, 'u64')[0] = f32To64(V(src(4), 'u32')[0]); return put(d); }
          if (pfx === 'f2') { V(d, 'u32')[0] = f64To32(V(src(8), 'u64')[0], rc); return put(d); }
          const s = V(src(16), 'u64'), r = vec(), o = V(r, 'u32'); o[0] = f64To32(s[0], rc); o[1] = f64To32(s[1], rc); return put(r);
        }
        case 0x5b: {   // cvtdq2ps／cvtps2dq／cvttps2dq
          const s = src(16), r = vec();
          if (pfx === '') { const a = V(s, 'i32'), o = V(r, 'u32'); for (let i = 0; i < 4; i++) o[i] = i32ToF32(a[i], rc); }
          else { const a = V(s, 'u32'), o = V(r, 'i32'); for (let i = 0; i < 4; i++) o[i] = toI32(f32of(a[i]), pfx === 'f3' ? 3 : rc); }
          return put(r);
        }
        case 0xe6: {   // cvtdq2pd（F3）／cvtpd2dq（F2）／cvttpd2dq（66）
          const r = vec();
          if (pfx === 'f3') { const a = V(src(8), 'i32'), o = V(r, 'f64'); o[0] = a[0]; o[1] = a[1]; return put(r); }
          const a = V(src(16), 'f64'), o = V(r, 'i32'); o[0] = toI32(a[0], pfx === 'f2' ? rc : 3); o[1] = toI32(a[1], pfx === 'f2' ? rc : 3); return put(r);
        }
        case 0xc2: {   // cmpps／cmppd／cmpss／cmpsd
          const d = dst(), s = fsrc(), r = d.slice();
          if (form === 'ps' || form === 'ss') { const a = V(d, 'u32'), b = V(s, 'u32'), o = V(r, 'u32'); for (let i = 0; i < (form === 'ps' ? 4 : 1); i++) o[i] = fpPred(imm, f32of(a[i]), f32of(b[i])) ? 0xffffffff : 0; }
          else { const a = V(d, 'f64'), b = V(s, 'f64'), o = V(r, 'u64'); for (let i = 0; i < (form === 'pd' ? 2 : 1); i++) { const v = fpPred(imm, a[i], b[i]); o[i] = v ? 0xffffffffffffffffn : 0n; } }
          return put(r);
        }
        case 0xc6: {   // shufps／shufpd
          const d = dst(), s = src(16), r = vec();
          if (pfx === '66') { const a = V(d, 'u64'), b = V(s, 'u64'), o = V(r, 'u64'); o[0] = a[imm & 1]; o[1] = b[(imm >> 1) & 1]; }
          else { const a = V(d, 'u32'), b = V(s, 'u32'), o = V(r, 'u32'); o[0] = a[imm & 3]; o[1] = a[(imm >> 2) & 3]; o[2] = b[(imm >> 4) & 3]; o[3] = b[(imm >> 6) & 3]; }
          return put(r);
        }
        case 0x7c: case 0x7d: {   // haddps／haddpd／hsubps／hsubpd
          const op = b2 === 0x7d ? 'sub' : 'add';
          return put(pfx === '66' ? horiz('u64', 16, dst(), src(16), (a, b) => op64(op, a, b)) : horiz('u32', 16, dst(), src(16), (a, b) => op32(op, a, b, rc)));
        }
        case 0xd0: {   // addsubps／addsubpd
          const d = dst(), s = src(16), r = vec();
          if (pfx === '66') { const a = V(d, 'u64'), b = V(s, 'u64'), o = V(r, 'u64'); o[0] = op64('sub', a[0], b[0]); o[1] = op64('add', a[1], b[1]); }
          else { const a = V(d, 'u32'), b = V(s, 'u32'), o = V(r, 'u32'); for (let i = 0; i < 4; i++) o[i] = op32(i & 1 ? 'add' : 'sub', a[i], b[i], rc); }
          return put(r);
        }
        // ── 整數搬移與其他形式 ──
        case 0x6e: { const r = vec(); V(r, 'i32')[0] = gprSrc32(); return wr(base, ins.reg, r, mmx ? 8 : 16); }
        case 0x7e: {
          if (pfx === 'f3') { const r = vec(); r.set(src(8, 32).subarray(0, 8)); return wr(32, ins.reg, r); }
          const d = dst();
          if (ins.rm.k === 'r') { S[ins.rm.r] = V(d, 'i32')[0]; return next; }
          return store(d, 4);
        }
        case 0x6f: return put(src(n));
        case 0x7f: return storeRm(dst(), n);
        case 0xd6: {
          if (pfx === 'f2') return wr(MM_SLOT, ins.reg, rd(32, ins.rm.r));                                  // movdq2q
          if (pfx === 'f3') { const r = vec(); r.set(rd(MM_SLOT, ins.rm.r).subarray(0, 8)); return wr(32, ins.reg, r); }   // movq2dq
          const d = dst();
          if (ins.rm.k === 'r') { d.fill(0, 8); return wr(32, ins.rm.r, d); }
          return store(d, 8);
        }
        case 0xe7: return store(dst(), n);       // movntq／movntdq
        case 0xf0: return put(src(16));          // lddqu
        case 0xd7: { const s = src(n); let m = 0; for (let i = 0; i < n; i++) m |= (s[i] >>> 7) << i; S[ins.reg] = m; return next; }
        case 0xf7: {   // maskmovq／maskmovdqu：reg 資料、rm 遮罩 → DS:EDI
          const data = dst(), mask = src(n), a = this.checkSpan(S[7] >>> 0, n, NEED_W);
          for (let i = 0; i < n; i++) if (mask[i] & 0x80) dv.setUint8(a + i, data[i]);
          return next;
        }
        case 0x70: {   // pshufw／pshufd／pshufhw／pshuflw
          const s = src(n), r = s.slice();
          if (pfx === '66') { const a = V(s, 'u32'), o = V(r, 'u32'); for (let i = 0; i < 4; i++) o[i] = a[(imm >> (2 * i)) & 3]; }
          else { const a = V(s, 'u16'), o = V(r, 'u16'), at = pfx === 'f3' ? 4 : 0; for (let i = 0; i < 4; i++) o[at + i] = a[at + ((imm >> (2 * i)) & 3)]; }
          return put(r);
        }
        case 0x71: case 0x72: case 0x73: {   // 移位立即數群組（reg 為子運算碼，rm 是暫存器）
          const d = rd(base, ins.rm.r), sub = ins.reg;
          let r;
          if (b2 === 0x73 && (sub === 3 || sub === 7)) r = byteShift(d, imm, sub === 7);
          else r = shiftVec(sub === 6 ? 'l' : sub === 4 ? 'a' : 'r', b2 === 0x71 ? 16 : b2 === 0x72 ? 32 : 64, n, d, imm);
          return wr(base, ins.rm.r, r);
        }
        case 0xc4: {   // pinsrw
          const d = dst(), v = ins.rm.k === 'r' ? S[ins.rm.r] : dv.getUint16(this.checkSpan(memEa(), 2, NEED_R), true);
          V(d, 'u16')[imm & (n / 2 - 1)] = v; return put(d);
        }
        case 0xc5: { S[ins.reg] = V(rd(base, ins.rm.r), 'u16')[imm & (n / 2 - 1)]; return next; }
        case 0xd1: case 0xd2: case 0xd3: case 0xe1: case 0xe2: case 0xf1: case 0xf2: case 0xf3: {
          const c = V(src(n), 'u64')[0], count = c > 255n ? 255 : Number(c);
          const kind = b2 >= 0xf1 ? 'l' : b2 >= 0xe1 ? 'a' : 'r';
          return put(shiftVec(kind, 8 << (b2 & 3), n, dst(), count));
        }
        default: break;
      }
      // MMX 的低位交錯只讀 32 位元
      const len = mmx && b2 >= 0x60 && b2 <= 0x62 ? 4 : n;
      const r = intBinary(b2, n, dst(), src(len));
      if (!r) throw new GuestSignal(SIG_ILL, 0, -1, 'unsupported opcode 0x0f ' + hex(b2) + ' at eip ' + hex(eip));
      return put(r);
    }

    // 0F 38 xx：SSSE3、SSE4.1、SSE4.2、AES、SHA、GFNI
    execSse38(ins, next, h) {
      const S = this.S, op = ins.b2, { n, rc, src, dst, put, load, flags } = h;
      void rc; void S;
      const xmm0 = () => h.rd(32, 0);
      // pmovsx／pmovzx：來源元素型別、目的型別
      if ((op >= 0x20 && op <= 0x25) || (op >= 0x30 && op <= 0x35)) {
        const z = op >= 0x30, [from, to] = [['8', '16'], ['8', '32'], ['8', '64'], ['16', '32'], ['16', '64'], ['32', '64']][op & 7];
        const count = 128 / Number(to), s = V(src(count * Number(from) / 8), (z ? 'u' : 'i') + from), r = vec(), o = V(r, (z ? 'u' : 'i') + to);
        for (let i = 0; i < count; i++) o[i] = to === '64' ? BigInt(s[i]) : s[i];
        return put(r);
      }
      const d = dst();
      switch (op) {
        case 0x00: { const s = src(), r = vec(); for (let i = 0; i < n; i++) r[i] = s[i] & 0x80 ? 0 : d[s[i] & (n - 1)]; return put(r); }   // pshufb
        case 0x01: return put(horiz('i16', n, d, src(), (a, b) => a + b));
        case 0x02: return put(horiz('i32', n, d, src(), (a, b) => a + b));
        case 0x03: return put(horiz('i16', n, d, src(), (a, b) => clamp(a + b, -32768, 32767)));
        case 0x05: return put(horiz('i16', n, d, src(), (a, b) => a - b));
        case 0x06: return put(horiz('i32', n, d, src(), (a, b) => a - b));
        case 0x07: return put(horiz('i16', n, d, src(), (a, b) => clamp(a - b, -32768, 32767)));
        case 0x04: { const s = src(), r = vec(), o = V(r, 'i16'), b = V(s, 'i8'); for (let i = 0; i < n / 2; i++) o[i] = clamp(d[2 * i] * b[2 * i] + d[2 * i + 1] * b[2 * i + 1], -32768, 32767); return put(r); }   // pmaddubsw
        case 0x08: return put(lanes2('i8', n, d, src(), (a, b) => b < 0 ? -a : b === 0 ? 0 : a));
        case 0x09: return put(lanes2('i16', n, d, src(), (a, b) => b < 0 ? -a : b === 0 ? 0 : a));
        case 0x0a: return put(lanes2('i32', n, d, src(), (a, b) => b < 0 ? -a : b === 0 ? 0 : a));
        case 0x0b: return put(lanes2('i16', n, d, src(), (a, b) => ((a * b >> 14) + 1) >> 1));   // pmulhrsw
        case 0x1c: return put(lanes2('i8', n, d, src(), (a, b) => Math.abs(b)));
        case 0x1d: return put(lanes2('i16', n, d, src(), (a, b) => Math.abs(b)));
        case 0x1e: return put(lanes2('i32', n, d, src(), (a, b) => Math.abs(b)));
        case 0x10: { const s = src(), m = xmm0(); for (let i = 0; i < 16; i++) if (m[i] & 0x80) d[i] = s[i]; return put(d); }   // pblendvb
        case 0x14: { const s = V(src(), 'u32'), m = V(xmm0(), 'i32'), o = V(d, 'u32'); for (let i = 0; i < 4; i++) if (m[i] < 0) o[i] = s[i]; return put(d); }
        case 0x15: { const s = V(src(), 'u64'), m = V(xmm0(), 'i64'), o = V(d, 'u64'); for (let i = 0; i < 2; i++) if (m[i] < 0n) o[i] = s[i]; return put(d); }
        case 0x17: { const a = V(d, 'u32'), b = V(src(), 'u32'); let z = 0, c = 0; for (let i = 0; i < 4; i++) { z |= a[i] & b[i]; c |= ~a[i] & b[i]; } flags(z === 0 ? 1 : 0, c === 0 ? 1 : 0, 0, 0, 0); return next; }   // ptest
        case 0x28: { const a = V(d, 'i32'), b = V(src(), 'i32'), r = vec(), o = V(r, 'i64'); o[0] = BigInt(a[0]) * BigInt(b[0]); o[1] = BigInt(a[2]) * BigInt(b[2]); return put(r); }   // pmuldq
        case 0x29: return put(lanes2('i64', 16, d, src(), (a, b) => a === b ? -1n : 0n));
        case 0x37: return put(lanes2('i64', 16, d, src(), (a, b) => a > b ? -1n : 0n));
        case 0x2a: return put(load(16));   // movntdqa
        case 0x2b: return put(pack('i32', 'u16', 16, d, src(), 0, 65535));   // packusdw
        case 0x38: return put(lanes2('i8', 16, d, src(), (a, b) => Math.min(a, b)));
        case 0x39: return put(lanes2('i32', 16, d, src(), (a, b) => Math.min(a, b)));
        case 0x3a: return put(lanes2('u16', 16, d, src(), (a, b) => Math.min(a, b)));
        case 0x3b: return put(lanes2('u32', 16, d, src(), (a, b) => Math.min(a, b)));
        case 0x3c: return put(lanes2('i8', 16, d, src(), (a, b) => Math.max(a, b)));
        case 0x3d: return put(lanes2('i32', 16, d, src(), (a, b) => Math.max(a, b)));
        case 0x3e: return put(lanes2('u16', 16, d, src(), (a, b) => Math.max(a, b)));
        case 0x3f: return put(lanes2('u32', 16, d, src(), (a, b) => Math.max(a, b)));
        case 0x40: return put(lanes2('i32', 16, d, src(), (a, b) => Math.imul(a, b)));
        case 0x41: { const s = V(src(), 'u16'); let k = 0; for (let i = 1; i < 8; i++) if (s[i] < s[k]) k = i; const r = vec(), o = V(r, 'u16'); o[0] = s[k]; o[1] = k; return put(r); }   // phminposuw
        case 0xcf: { const s = src(); for (let i = 0; i < 16; i++) d[i] = gmul(d[i], s[i]); return put(d); }   // gf2p8mulb
        case 0xdb: return put(aesMix(src(), true));
        case 0xdc: return put(aesRound(d, src(), false, false));
        case 0xdd: return put(aesRound(d, src(), false, true));
        case 0xde: return put(aesRound(d, src(), true, false));
        case 0xdf: return put(aesRound(d, src(), true, true));
        case 0xc8: { const a = V(d, 'u32'), o = V(src(), 'u32').slice(); o[3] = o[3] + rol32(a[3], 30); a.set(o); return put(d); }   // sha1nexte
        case 0xc9: { const a = V(d, 'u32'), b = V(src(), 'u32'), r = vec(), o = V(r, 'u32'); o[3] = a[1] ^ a[3]; o[2] = a[0] ^ a[2]; o[1] = b[3] ^ a[1]; o[0] = b[2] ^ a[0]; return put(r); }   // sha1msg1
        case 0xca: {   // sha1msg2
          const a = V(d, 'u32'), b = V(src(), 'u32'), r = vec(), o = V(r, 'u32');
          const w16 = rol32(a[3] ^ b[2], 1), w17 = rol32(a[2] ^ b[1], 1), w18 = rol32(a[1] ^ b[0], 1), w19 = rol32(a[0] ^ w16, 1);
          o[3] = w16; o[2] = w17; o[1] = w18; o[0] = w19; return put(r);
        }
        case 0xcb: {   // sha256rnds2 xmm1, xmm2/m128, <XMM0>
          const x = V(d, 'u32'), y = V(src(), 'u32'), k = V(xmm0(), 'u32');
          let A = y[3], B = y[2], C = x[3], D = x[2], E = y[1], F = y[0], G = x[1], H = x[0];
          for (let i = 0; i < 2; i++) {
            const t1 = (H + (ror32(E, 6) ^ ror32(E, 11) ^ ror32(E, 25)) + ((E & F) ^ (~E & G)) + k[i]) >>> 0;
            const t2 = ((ror32(A, 2) ^ ror32(A, 13) ^ ror32(A, 22)) + ((A & B) ^ (A & C) ^ (B & C))) >>> 0;
            H = G; G = F; F = E; E = (D + t1) >>> 0; D = C; C = B; B = A; A = (t1 + t2) >>> 0;
          }
          x[3] = A; x[2] = B; x[1] = E; x[0] = F; return put(d);
        }
        case 0xcc: {   // sha256msg1
          const a = V(d, 'u32'), b = V(src(), 'u32'), r = vec(), o = V(r, 'u32');
          const s0 = (w) => (ror32(w, 7) ^ ror32(w, 18) ^ (w >>> 3)) >>> 0;
          o[0] = a[0] + s0(a[1]); o[1] = a[1] + s0(a[2]); o[2] = a[2] + s0(a[3]); o[3] = a[3] + s0(b[0]); return put(r);
        }
        case 0xcd: {   // sha256msg2
          const a = V(d, 'u32'), b = V(src(), 'u32'), r = vec(), o = V(r, 'u32');
          const s1 = (w) => (ror32(w, 17) ^ ror32(w, 19) ^ (w >>> 10)) >>> 0;
          o[0] = a[0] + s1(b[2]); o[1] = a[1] + s1(b[3]); o[2] = a[2] + s1(o[0]); o[3] = a[3] + s1(o[1]); return put(r);
        }
        default: throw new GuestSignal(SIG_ILL, 0, -1, 'unsupported opcode 0x0f 0x38 ' + hex(op));
      }
    }

    // 0F 3A xx ib：SSE4.1、SSE4.2、PCLMUL、AES、SHA、GFNI
    execSse3a(ins, next, h) {
      const S = this.S, dv = this.dv, op = ins.b2, imm = ins.imm | 0, { n, rc, src, dst, put, flags, memEa, gprSrc32 } = h;
      const mode = imm & 4 ? rc : imm & 3;
      const gprOut = (v, len) => {   // pextr*：暫存器目的地補零到 32 位元
        if (ins.rm.k === 'r') { S[ins.rm.r] = v; return next; }
        const a = this.checkSpan(memEa(), len, NEED_W);
        if (len === 1) dv.setUint8(a, v); else if (len === 2) dv.setUint16(a, v, true); else dv.setInt32(a, v, true);
        return next;
      };
      const round32 = (u) => { if (isNaN32(u)) return (u | 0x400000) >>> 0; return u32of(roundRC(f32of(u), mode)); };
      const round64 = (u) => { if (isNaN64(u)) return u | 0x0008000000000000n; return u64of(roundRC(f64of(u), mode)); };
      const d = dst();
      switch (op) {
        case 0x08: case 0x0a: { const s = V(src(op === 0x08 ? 16 : 4), 'u32'), o = V(d, 'u32'); for (let i = 0; i < (op === 0x08 ? 4 : 1); i++) o[i] = round32(s[i]); return put(d); }
        case 0x09: case 0x0b: { const s = V(src(op === 0x09 ? 16 : 8), 'u64'), o = V(d, 'u64'); for (let i = 0; i < (op === 0x09 ? 2 : 1); i++) o[i] = round64(s[i]); return put(d); }
        case 0x0c: case 0x0d: case 0x0e: {   // blendps／blendpd／pblendw
          const t = op === 0x0c ? 'u32' : op === 0x0d ? 'u64' : 'u16', s = V(src(), t), o = V(d, t);
          for (let i = 0; i < o.length; i++) if ((imm >> i) & 1) o[i] = s[i];
          return put(d);
        }
        case 0x0f: { const s = src(), r = vec(); for (let i = 0; i < n; i++) { const j = i + imm; r[i] = j < n ? s[j] : j < 2 * n ? d[j - n] : 0; } return put(r); }   // palignr
        case 0x14: return gprOut(d[imm & 15], 1);
        case 0x15: return gprOut(V(d, 'u16')[imm & 7], 2);
        case 0x16: case 0x17: return gprOut(V(d, 'i32')[imm & 3], 4);
        case 0x20: { d[imm & 15] = ins.rm.k === 'r' ? S[ins.rm.r] : dv.getUint8(this.checkSpan(memEa(), 1, NEED_R)); return put(d); }
        case 0x22: { V(d, 'i32')[imm & 3] = gprSrc32(); return put(d); }
        case 0x21: {   // insertps
          const s = V(src(4), 'u32'), v = s[ins.rm.k === 'r' ? (imm >> 6) & 3 : 0], o = V(d, 'u32');
          o[(imm >> 4) & 3] = v; for (let i = 0; i < 4; i++) if ((imm >> i) & 1) o[i] = 0;
          return put(d);
        }
        case 0x40: {   // dpps
          const a = V(d, 'u32'), b = V(src(), 'u32'), p = [0, 1, 2, 3].map((i) => (imm >> (4 + i)) & 1 ? op32('mul', a[i], b[i], rc) : 0);
          // 相加順序照硬體實測（NaN 時看得出來）：先 p1+p0、p3+p2，低兩格再 A+B、高兩格 B+A
          const hi = op32('add', p[1], p[0], rc), lo = op32('add', p[3], p[2], rc);
          const sum = [0, 1, 2, 3].map((i) => i < 2 ? op32('add', hi, lo, rc) : op32('add', lo, hi, rc));
          const r = vec(), o = V(r, 'u32'); for (let i = 0; i < 4; i++) o[i] = (imm >> i) & 1 ? sum[i] : 0;
          return put(r);
        }
        case 0x41: {   // dppd
          const a = V(d, 'u64'), b = V(src(), 'u64'), p = [0, 1].map((i) => (imm >> (4 + i)) & 1 ? op64('mul', a[i], b[i]) : 0n), sum = [op64('add', p[0], p[1]), op64('add', p[1], p[0])];
          const r = vec(), o = V(r, 'u64'); for (let i = 0; i < 2; i++) o[i] = (imm >> i) & 1 ? sum[i] : 0n;
          return put(r);
        }
        case 0x42: {   // mpsadbw
          const s = src(), r = vec(), o = V(r, 'u16'), ao = ((imm >> 2) & 1) * 4, bo = (imm & 3) * 4;
          for (let i = 0; i < 8; i++) { let sum = 0; for (let k = 0; k < 4; k++) sum += Math.abs(d[ao + i + k] - s[bo + k]); o[i] = sum; }
          return put(r);
        }
        case 0x44: { const a = V(d, 'u64')[imm & 1], b = V(src(), 'u64')[(imm >> 4) & 1], p = clmul(a, b), r = vec(), o = V(r, 'u64'); o[0] = p; o[1] = p >> 64n; return put(r); }   // pclmulqdq
        case 0x60: case 0x61: case 0x62: case 0x63: {   // pcmpestrm／estri／istrm／istri
          const s = src(), explicit = op < 0x62;
          const { res, n: count, la, lb } = strCmp(d, s, imm, explicit ? S[0] : null, explicit ? S[2] : null);
          flags(lb < count ? 1 : 0, res !== 0 ? 1 : 0, la < count ? 1 : 0, res & 1, 0);
          if (op & 1) {   // 索引 → ECX
            let k = count;
            if (res) { if (imm & 0x40) k = 31 - Math.clz32(res); else k = 31 - Math.clz32(res & -res); }
            S[1] = k; return next;
          }
          const r = vec();
          if (imm & 0x40) { if (imm & 1) { const o = V(r, 'u16'); for (let i = 0; i < 8; i++) o[i] = (res >> i) & 1 ? 0xffff : 0; } else for (let i = 0; i < 16; i++) r[i] = (res >> i) & 1 ? 0xff : 0; }
          else V(r, 'u16')[0] = res;
          return h.wr(32, 0, r);
        }
        case 0xcc: {   // sha1rnds4
          const x = V(d, 'u32'), y = V(src(), 'u32'), k = imm & 3;
          let A = x[3], B = x[2], C = x[1], D = x[0], E = 0;
          const w = [y[3], y[2], y[1], y[0]];
          for (let i = 0; i < 4; i++) {
            const t = (rol32(A, 5) + sha1f(k, B, C, D) + w[i] + E + SHA1K[k]) >>> 0;
            E = D; D = C; C = rol32(B, 30); B = A; A = t;
          }
          x[3] = A; x[2] = B; x[1] = C; x[0] = D; return put(d);
        }
        case 0xce: case 0xcf: return put(gfAffine(d, src(), imm, 16, op === 0xcf));
        case 0xdf: {   // aeskeygenassist
          const s = src(), { sbox } = aesInit(), r = vec();
          for (let half = 0; half < 2; half++) {
            const at = 4 + 8 * half, sub = [0, 1, 2, 3].map((i) => sbox[s[at + i]]);
            for (let i = 0; i < 4; i++) { r[8 * half + i] = sub[i]; r[8 * half + 4 + i] = sub[(i + 1) % 4] ^ (i === 0 ? imm : 0); }
          }
          return put(r);
        }
        default: throw new GuestSignal(SIG_ILL, 0, -1, 'unsupported opcode 0x0f 0x3a ' + hex(op));
      }
    }

    // 第二批通用指令（字串以外）：旗標、堆疊旗標、段暫存器、位元運算、交換與比較交換、雙精度移位、16 位元擴充。
    stepExt(ins, eip, next) {
      const S = this.S;
      if (ins.k === 'sse') return this.execSse(ins, eip, next);
      if (ins.k === 'mxcsr') {
        const a = this.checkSpan(this.eaOf(ins.mem), 4, ins.load ? NEED_R : NEED_W);
        if (ins.load) S[26] = this.dv.getInt32(a, true); else this.dv.setInt32(a, S[26], true);
        return next;
      }
      switch (ins.k) {
        case 'leave': {
          S[4] = S[5];
          const sp = S[4] >>> 0;
          if (ins.o16) { S[5] = (S[5] & ~0xffff) | this.dv.getUint16(this.checkSpan(sp, 2), true); S[4] = (sp + 2) | 0; return next; }
          S[5] = this.dv.getInt32(this.checkSpan(sp, 4), true);
          S[4] = (sp + 4) | 0;
          return next;
        }
        case 'enter': {   // enter sz, lvl（含巢狀層級）
          const push = ins.o16 ? (v) => this.push16(v) : (v) => this.push32(v), step = ins.o16 ? 2 : 4;
          push(S[5]);
          const frame = S[4] | 0;
          if (ins.lvl > 0) {
            let bp = S[5] | 0;
            for (let i = 1; i < ins.lvl; i++) { bp = (bp - step) | 0; const at = this.checkSpan(bp >>> 0, step); push(ins.o16 ? this.dv.getUint16(at, true) : this.dv.getInt32(at, true)); }
            push(frame);
          }
          S[5] = ins.o16 ? (S[5] & ~0xffff) | (frame & 0xffff) : frame;
          S[4] = (S[4] - ins.sz) | 0;
          return next;
        }
        case 'pushad': {   // 推入的 esp 是指令執行前的值（Intel SDM）；o16＝pushaw（只推低 16 位元）
          const esp0 = S[4] | 0, push = ins.o16 ? (v) => this.push16(v) : (v) => this.push32(v);
          push(S[0]); push(S[1]); push(S[2]); push(S[3]);
          push(esp0); push(S[5]); push(S[6]); push(S[7]);
          return next;
        }
        case 'popad': {   // esp 的那一格被讀取但不寫回（Intel SDM）；o16＝popaw（合併低 16 位元，esp +16）
          let sp = S[4] >>> 0;
          const sz = ins.o16 ? 2 : 4;
          const rd = () => { const v = sz === 2 ? this.dv.getUint16(this.checkSpan(sp, 2), true) : this.dv.getInt32(this.checkSpan(sp, 4), true); sp = (sp + sz) >>> 0; return v; };
          const wr = (r, v) => { S[r] = sz === 2 ? ((S[r] & ~0xffff) | v) : v; };
          wr(7, rd()); wr(6, rd()); wr(5, rd()); rd(); wr(3, rd()); wr(2, rd()); wr(1, rd()); wr(0, rd());
          S[4] = sp | 0;
          return next;
        }
        case 'pushf': {
          const v = (S[10] & 1) | ((S[18] & 1) << 2) | ((S[8] & 1) << 6) | ((S[9] & 1) << 7) | ((S[11] & 1) << 11) | 0x202;
          if (ins.o16) this.push16(v); else this.push32(v);
          return next;
        }
        case 'popf': {
          const sp = S[4] >>> 0, sz = ins.o16 ? 2 : 4;
          const v = sz === 2 ? this.dv.getUint16(this.checkSpan(sp, 2), true) : this.dv.getInt32(this.checkSpan(sp, 4), true);
          S[4] = (sp + sz) | 0;
          S[10] = v & 1; S[18] = (v >> 2) & 1; S[8] = (v >> 6) & 1; S[9] = (v >> 7) & 1; S[11] = (v >> 11) & 1;
          return next;
        }
        case 'xlat': {
          const a = (S[3] + (S[0] & 0xff) + (ins.gs ? S[SLOT_GSBASE] : 0) + (ins.fs ? S[SLOT_FSBASE] : 0)) >>> 0;
          S[0] = (S[0] & ~0xff) | this.dv.getUint8(this.checkSpan(a, 1));
          return next;
        }
        case 'lahf': {
          const ah = ((S[9] & 1) << 7) | ((S[8] & 1) << 6) | ((S[18] & 1) << 2) | 2 | (S[10] & 1);
          S[0] = (S[0] & ~0xff00) | (ah << 8);
          return next;
        }
        case 'sahf': {
          const ah = (S[0] >> 8) & 0xff;
          S[9] = (ah >> 7) & 1; S[8] = (ah >> 6) & 1; S[18] = (ah >> 2) & 1; S[10] = ah & 1;
          return next;
        }
        case 'flag': {
          switch (ins.which) {
            case 'clc': S[10] = 0; break;
            case 'stc': S[10] = 1; break;
            case 'cmc': S[10] = S[10] ? 0 : 1; break;
            case 'cld': S[SLOT_DF] = 0; break;
            case 'std': S[SLOT_DF] = 1; break;
            case 'cli': case 'sti': break;   // IF 未建模（pushf 固定 IF=1）
            default: throw new Error('bad flag op ' + ins.which);
          }
          return next;
        }
        case 'rdtsc': {
          // 不是真的時脈：每次讀取回傳遞增的計數（確定性，重跑結果一致）。EDX:EAX。
          S[SLOT_RDTSC] = (S[SLOT_RDTSC] + 1) | 0;
          S[0] = S[SLOT_RDTSC]; S[2] = 0; if (ins.p) S[1] = 0;
          return next;
        }
        case 'emms': {   // 清空 x87 堆疊（ffree st0..7）
          const bad = (msg) => new GuestSignal(SIG_FPE, 1, eip >>> 0, msg);
          this.fpuMirrorIn();
          try { for (let i = 0; i < 8; i++) X87.execX87(this, { op: 'x87', b: 0xdd, reg: 0, mem: null, sti: i }, next, bad, (msg) => { throw bad(msg); }); } finally { this.fpuMirrorOut(); }
          return next;
        }
        case 'popcnt': {
          const v = this.readOp(ins.src, ins.size); let c = v >>> 0; c -= (c >>> 1) & 0x55555555; c = (c & 0x33333333) + ((c >>> 2) & 0x33333333); c = Math.imul((c + (c >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
          if (ins.size === 16) S[ins.d] = (S[ins.d] & ~0xffff) | c; else S[ins.d] = c;
          S[8] = v === 0 ? 1 : 0; S[9] = 0; S[10] = 0; S[11] = 0; S[18] = 0;
          return next;
        }
        case 'crc32': {
          let c = S[ins.d] >>> 0; const bytes = ins.size / 8; let v = this.readOp(ins.src, ins.size);
          for (let i = 0; i < bytes; i++) { c = (c ^ ((v >>> (8 * i)) & 0xff)) >>> 0; for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; }
          S[ins.d] = c | 0; return next;
        }
        case 'movbe': {
          const len = ins.size / 8, a = this.checkSpan(this.eaOf(ins.mem) >>> 0, len, ins.store ? NEED_W : NEED_R);
          if (ins.store) { if (len === 2) this.dv.setUint16(a, S[ins.d] & 0xffff, false); else this.dv.setInt32(a, S[ins.d], false); }
          else S[ins.d] = len === 2 ? (S[ins.d] & ~0xffff) | this.dv.getUint16(a, false) : this.dv.getInt32(a, false);
          return next;
        }
        case 'adx': {   // adcx 只用 CF、adox 只用 OF
          const slot = ins.of ? 11 : 10, sum = (S[ins.d] >>> 0) + (this.readOp(ins.src, 32) >>> 0) + S[slot];
          S[ins.d] = sum | 0; S[slot] = sum > 0xffffffff ? 1 : 0;
          return next;
        }
        case 'cpuid': {
          // 只回報最大葉 0、全部為 0：客體（glibc）會選不用 SSE 等擴充的 i686 實作。
          S[0] = 0; S[1] = 0; S[2] = 0; S[3] = 0;
          return next;
        }
        case 'movseg': {
          if (ins.to) {   // mov sreg, r/m16：gs、fs 載入 set_thread_area 表項目的基底；ES、DS、SS 是扁平的，忽略
            const v = ins.rm.k === 'r' ? (S[ins.rm.r] & 0xffff) : this.dv.getUint16(this.checkSpan(this.eaOf(ins.rm), 2), true);
            const e = (v >> 3) - 6, base = (e >= 0 && e <= 2) ? S[SLOT_TLS0 + e] : 0;
            if (ins.seg === 5) { S[SLOT_GSSEL] = v; S[SLOT_GSBASE] = base; }
            else if (ins.seg === 4) { S[SLOT_FSSEL] = v; S[SLOT_FSBASE] = base; }
          } else {        // mov r/m16, sreg
            const v = ins.seg === 5 ? S[SLOT_GSSEL] & 0xffff : ins.seg === 4 ? S[SLOT_FSSEL] & 0xffff : 0;
            // 暫存器目的地：32 位元運算元時高 16 位元補 0（glibc 的 TLS_GET_GS 用 movl %gs，會讀整個 32 位元）；66 前綴才合併低 16 位元
            if (ins.rm.k === 'r') S[ins.rm.r] = ins.o16 ? ((S[ins.rm.r] & ~0xffff) | v) : v;
            else this.dv.setUint16(this.checkSpan(this.eaOf(ins.rm), 2, NEED_W), v, true);
          }
          return next;
        }
        case 'bt': {
          let bit, addr = null, val;   // addr=null 表示尚未算（位元字串位移後可為負，須照樣 fault，不可當未算）
          const bneed = ins.kind === 'bt' ? NEED_R : (NEED_R | NEED_W);   // bts／btr／btc 會寫回
          if (ins.imm !== null) {
            bit = ins.imm;
          } else {
            const off = this.readOp(ins.src, 32) | 0;
            if (ins.dst.k === 'r') bit = off & 31;
            else {   // 記憶體位元字串：位元偏移可以超出運算元，位址要跟著移動（4 位元組為單位，算術右移）
              const base = this.checkAddr(this.eaOf(ins.dst), bneed);
              addr = base + ((off >> 5) << 2);
              bit = off & 31;
            }
          }
          if (addr === null && ins.dst.k === 'r') val = S[ins.dst.r];
          else {
            if (addr === null) addr = this.checkAddr(this.eaOf(ins.dst), bneed);
            this.checkAddr(addr, bneed); this.checkAddr(addr + 3, bneed);
            val = this.dv.getInt32(addr, true);
          }
          if (ins.lock && ins.kind !== 'bt' && addr !== null && this.shared) {   // LOCK bts/btr/btc [mem]（addr 已含位元字串位移）
            const old = this.atomicRmwMem(addr, 32, (o) => ins.kind === 'bts' ? (o | (1 << bit)) : ins.kind === 'btr' ? (o & ~(1 << bit)) : (o ^ (1 << bit)));
            S[10] = (old >>> bit) & 1; return next;
          }
          const cf = (val >>> bit) & 1;
          S[10] = cf;
          let nv = val;
          if (ins.kind === 'bts') nv = val | (1 << bit);
          else if (ins.kind === 'btr') nv = val & ~(1 << bit);
          else if (ins.kind === 'btc') nv = val ^ (1 << bit);
          if (ins.kind !== 'bt') {
            if (addr === null && ins.dst.k === 'r') S[ins.dst.r] = nv;
            else this.dv.setInt32(addr, nv, true);
          }
          return next;
        }
        case 'bitscan': {
          const v = this.readOp(ins.src, 32) >>> 0;
          if (ins.cnt) {   // tzcnt／lzcnt：CF＝來源為 0，ZF＝結果為 0；其餘旗標未定義（固定 0）
            const n = v === 0 ? 32 : (ins.rev ? Math.clz32(v) : 31 - Math.clz32(v & -v));
            S[ins.d] = n; S[10] = v === 0 ? 1 : 0; S[8] = n === 0 ? 1 : 0; S[9] = 0; S[11] = 0; S[18] = 0;
            return next;
          }
          if (v === 0) { S[8] = 1; return next; }   // ZF＝1，目的暫存器不變
          S[8] = 0;
          let i = 0;
          if (ins.rev) { i = 31; while (((v >>> i) & 1) === 0) i--; }
          else { while (((v >>> i) & 1) === 0) i++; }
          S[ins.d] = i;
          S[9] = 0; S[10] = 0; S[11] = 0; S[18] = 0;   // SF、CF、OF、PF 在 bsf／bsr 是未定義的，固定為 0
          return next;
        }
        case 'bswap': {
          const v = S[ins.d] >>> 0;
          S[ins.d] = (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)) | 0;
          return next;
        }
        case 'xadd': {
          // EA 只算一次（x86 語意）：來源暫存器同時是 base/index 時，寫回來源不得改變目的位址
          // （舊版 writeOp 重算 EA，xadd [esi+16],esi 會把和寫到新 esi+16；JIT 同步修正）。
          if (ins.dst.k === 'm') {
            const addr = this.eaOf(ins.dst), b = this.readOp(ins.src, ins.size);
            let f, old;
            if (this.shared) old = this.atomicRmwMem(addr, ins.size, (o) => { f = aluJS('add', ins.size, o, b, 0); return f.r; });
            else {
              const a = this.checkSpan(addr, ins.size >> 3, NEED_R);
              old = this.readMemAt(a, ins.size); f = aluJS('add', ins.size, old, b, 0);
              this.writeOp(ins.src, ins.size, old);   // 先寫來源（舊的目的值），再寫目的（和）；fault 順序同舊版
              this.checkSpan(a, ins.size >> 3, NEED_W);
              this.writeMemAt(a, ins.size, f.r); setAllFlags(S, f); return next;
            }
            this.writeOp(ins.src, ins.size, old); setAllFlags(S, f); return next;
          }
          const a = this.readOp(ins.dst, ins.size), b = this.readOp(ins.src, ins.size);
          const f = aluJS('add', ins.size, a, b, 0);
          this.writeOp(ins.src, ins.size, a);
          this.writeOp(ins.dst, ins.size, f.r);
          setAllFlags(S, f);
          return next;
        }
        case 'cmpxchg8b': {
          const a = this.checkAddr(this.eaOf(ins.dst), NEED_R | NEED_W);
          this.checkAddr(a + 7, NEED_R | NEED_W);
          if (this.shared && (a & 7) === 0 && typeof BigInt64Array !== 'undefined') {   // 8 對齊：單一 i64 CAS
            const i64 = this._atomicI64 || (this._atomicI64 = new BigInt64Array(this.buf));
            const expected = (BigInt(S[2] >>> 0) << 32n) | BigInt(S[0] >>> 0);
            const repl = (BigInt(S[1] >>> 0) << 32n) | BigInt(S[3] >>> 0);
            const old = Atomics.compareExchange(i64, a >> 3, expected, repl);
            if (old === expected) setAllFlags(S, aluJS('cmp', 32, 0, 0, 0));
            else {
              S[0] = Number(old & 0xffffffffn) | 0; S[2] = Number((old >> 32n) & 0xffffffffn) | 0;
              setAllFlags(S, aluJS('cmp', 32, 1, 0, 0));
            }
            return next;
          }
          // 非共享或未 8 對齊：plain（未對齊跨容器，共享時不保證原子，見 atomicRmwMem 限制說明）
          const lo = this.dv.getUint32(a, true), hi = this.dv.getUint32(a + 4, true);
          if (lo === (S[0] >>> 0) && hi === (S[2] >>> 0)) {
            this.dv.setUint32(a, S[3] >>> 0, true); this.dv.setUint32(a + 4, S[1] >>> 0, true);
            setAllFlags(S, aluJS('cmp', 32, 0, 0, 0));   // ZF＝1
          } else {
            S[0] = lo | 0; S[2] = hi | 0;
            setAllFlags(S, aluJS('cmp', 32, 1, 0, 0));   // ZF＝0
          }
          return next;
        }
        case 'cmpxchg': {
          const mask = ins.size === 8 ? 0xff : ins.size === 16 ? 0xffff : 0xffffffff;
          // acc／old 都正規化為無號再比（32 位元時 & mask 會變回有號，負值永遠比不相等）
          const acc = ins.size === 32 ? (S[0] >>> 0) : ((ins.size === 8 ? regByte(S, 0) : S[0]) & mask);
          let old;
          if (ins.dst.k === 'm') {
            const addr = this.eaOf(ins.dst), src = ins.size === 32 ? (this.readOp(ins.src, ins.size) >>> 0) : (this.readOp(ins.src, ins.size) & mask);
            if (this.shared) old = this.atomicRmwMem(addr, ins.size, (o) => (o === acc ? src : o));
            else {
              const a = this.checkSpan(addr, ins.size >> 3, NEED_R | NEED_W);
              old = this.readMemAt(a, ins.size);
              if (old === acc) this.writeMemAt(a, ins.size, src);
              // 不等時不寫目的：舊版寫回同值，單執行緒等價，但共享時會蓋掉另一緒剛寫入的值
            }
          } else {
            old = ins.size === 32 ? (this.readOp(ins.dst, ins.size) >>> 0) : (this.readOp(ins.dst, ins.size) & mask);
            if (old === acc) this.writeOp(ins.dst, ins.size, this.readOp(ins.src, ins.size));
          }
          const f = aluJS('cmp', ins.size, acc, old, 0);
          setAllFlags(S, f);
          if (!f.zf) {
            if (ins.size === 8) setRegByte(S, 0, old);
            else if (ins.size === 16) S[0] = (S[0] & ~0xffff) | old;
            else S[0] = old | 0;
          }
          return next;
        }
        case 'shd': {
          const c = ins.cnt.cl ? (S[1] & 31) : ins.cnt.imm;
          if (c === 0) return next;
          const d = this.readOp(ins.dst, 32) >>> 0, s = this.readOp(ins.src, 32) >>> 0;
          let r, cf;
          if (ins.left) { r = ((d << c) | (s >>> (32 - c))) | 0; cf = (d >>> (32 - c)) & 1; }
          else { r = ((d >>> c) | (s << (32 - c))) | 0; cf = (d >>> (c - 1)) & 1; }
          S[10] = cf; S[8] = r === 0 ? 1 : 0; S[9] = r < 0 ? 1 : 0; S[11] = 0; S[18] = pfOf(r);   // OF 未定義，固定為 0
          this.writeOp(ins.dst, 32, r);
          return next;
        }
        case 'movx16': {
          const v = ins.src.k === 'r' ? (S[ins.src.r] & 0xffff) : this.dv.getUint16(this.checkSpan(this.eaOf(ins.src), 2), true);
          S[ins.d] = ins.signed ? ((v << 16) >> 16) : v;
          return next;
        }
        default: throw new GuestFault('unsupported general op ' + ins.k + ' at eip ' + hex(eip));
      }
    }

    // 字串指令（movs cmps stos lods scas，含 rep／repe／repne）。方向由 DF（slot 17）決定。整個 rep 迴圈在一次直譯內做完，
    // 每次存取都經過位址檢查，所以計數再大也會在越界時以錯誤結束。
    stepStr(ins, next) {
      const S = this.S, dv = this.dv;
      const sz = ins.size >> 3;
      const step = S[SLOT_DF] ? -sz : sz;
      const chk = (a, need = NEED_R) => { a >>>= 0; this.checkAddr(a, need); this.checkAddr(a + sz - 1, need); return a; };
      const ld = (a) => (sz === 1 ? dv.getUint8(a) : sz === 2 ? dv.getUint16(a, true) : dv.getInt32(a, true));
      const st = (a, v) => { if (sz === 1) dv.setUint8(a, v & 0xff); else if (sz === 2) dv.setUint16(a, v & 0xffff, true); else dv.setInt32(a, v | 0, true); };
      const acc = () => (sz === 1 ? regByte(S, 0) : sz === 2 ? (S[0] & 0xffff) : S[0]);
      const once = () => {
        switch (ins.kind) {
          case 'movs': {
            const v = ld(chk(S[6])); st(chk(S[7], NEED_W), v);
            S[6] = (S[6] + step) | 0; S[7] = (S[7] + step) | 0;
            break;
          }
          case 'stos': st(chk(S[7], NEED_W), acc()); S[7] = (S[7] + step) | 0; break;
          case 'lods': {
            const v = ld(chk(S[6]));
            if (sz === 1) setRegByte(S, 0, v); else if (sz === 2) S[0] = (S[0] & ~0xffff) | v; else S[0] = v | 0;
            S[6] = (S[6] + step) | 0;
            break;
          }
          case 'cmps': {
            const f = aluJS('cmp', ins.size, ld(chk(S[6])), ld(chk(S[7])), 0);
            setAllFlags(S, f);
            S[6] = (S[6] + step) | 0; S[7] = (S[7] + step) | 0;
            break;
          }
          case 'scas': {
            const f = aluJS('cmp', ins.size, acc(), ld(chk(S[7])), 0);
            setAllFlags(S, f);
            S[7] = (S[7] + step) | 0;
            break;
          }
          default: throw new Error('bad string op ' + ins.kind);
        }
      };
      if (ins.rep === null) { once(); return next; }
      const conditional = ins.kind === 'cmps' || ins.kind === 'scas';
      while ((S[1] >>> 0) !== 0) {
        once();
        S[1] = (S[1] - 1) | 0;
        if (conditional) {
          if (ins.rep === 'rep' && S[8] === 0) break;      // repe：ZF＝0 就停
          if (ins.rep === 'repne' && S[8] !== 0) break;    // repne：ZF＝1 就停
        }
      }
      return next;
    }

    // pgo 間接目標 profile（opt-in，預設 undefined 不計、零行為差；sampler SAMPLER_INDIRECT_PROFILE=1 開）。
    // 只計直譯 calli/jmpi（JIT 內間接分支不計，量的是直譯期/未編譯段目標集中度）。
    // 每站 distinct target 上限 64，超過記 overflow，避免量測本身無界成長。
    noteIndirect(eip, kind, target) {
      let e = this.indirectProfile.get(eip);
      if (!e) { e = { kind, total: 0, targets: new Map(), overflow: 0 }; this.indirectProfile.set(eip, e); }
      e.total++;
      const n = e.targets.get(target);
      if (n !== undefined) e.targets.set(target, n + 1);
      else if (e.targets.size < 64) e.targets.set(target, 1);
      else e.overflow++;
    }

    // 直譯執行一條指令，回傳下一個 eip。
    step(eip) {
      const S = this.S;
      if (eip >>> 0 < 4096) this.segvFault(eip >>> 0, NEED_X, 0);   // 空指標頁：取指即 SIGSEGV（與原生一致；原先只在 pageProt 模式檢查，eip=0 會直線跑進零區）
      if (this.pageProt) { const p = this.prot[eip >>> 12] | 0; if (!(p & NEED_X)) this.segvFault(eip >>> 0, NEED_X, p); }   // 執行權限（未映射頁的 p＝0）
      const ins = this.decodeAt(eip);
      this.stats.interp++;
      const next = (eip + ins.len) >>> 0;
      switch (ins.op) {
        case 'int': S[12] = ins.vec; return next;
        case 'nop': return next;
        case 'hlt': throw new GuestFault('hlt executed at eip ' + hex(eip));
        case 'gx': return this.stepGx(ins, eip, next);
        case 'x87state': this.fpuMirrorIn(); try { return X87.fxState(this, ins, next); } finally { this.fpuMirrorOut(); }
        case 'x87': this.fpuMirrorIn(); try { return X87.execX87(this, ins, next, (msg) => new GuestSignal(SIG_FPE, 1, eip >>> 0, msg + ' at eip ' + hex(eip)), (msg) => {
          const dvv = this.dv, bytes = []; for (let i = 0; i < 8 && eip + i < dvv.byteLength; i++) bytes.push(hex2(dvv.getUint8(eip + i)));
          throw new GuestSignal(SIG_ILL, 1, eip, msg + ' at eip ' + hex(eip) + ' (bytes ' + bytes.join(' ') + ')');
        }); } finally { this.fpuMirrorOut(); }
        case 'str': return this.stepStr(ins, next);
        case 'jmpi': { const t = (ins.mem ? this.readOp(ins.mem, 32) : S[ins.s]) >>> 0; if (this.indirectProfile) this.noteIndirect(eip, 'jmp', t); return t; }
        case 'movi': S[ins.d] = ins.imm; return next;
        case 'movrr': S[ins.d] = S[ins.s]; return next;
        case 'load': S[ins.d] = this.dv.getInt32(this.checkSpan(S[ins.base] >>> 0, 4), true); return next;
        case 'store': this.dv.setInt32(this.checkSpan(S[ins.base] >>> 0, 4, NEED_W), S[ins.s], true); return next;
        case 'push': this.push32(S[ins.s]); return next;
        case 'pop': {
          const sp = S[4] >>> 0;
          const v = this.dv.getInt32(this.checkSpan(sp, 4), true);
          if (ins.d === 4) S[4] = v;   // pop esp：載入的值覆寫 esp（不加 4）
          else { S[ins.d] = v; S[4] = (sp + 4) | 0; }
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
        case 'jcc': {
          let taken;
          if (ins.cc <= -3) { S[1] = (S[1] - 1) | 0; const nz = S[1] !== 0, zf = S[8] !== 0; taken = nz && (ins.cc === -5 || (ins.cc === -4) === zf); }
          else taken = condJS(S, ins.cc);
          if (this.branchProfile) { const bp = this.branchProfile.get(eip); if (bp) { if (taken) bp.taken++; else bp.fall++; } else this.branchProfile.set(eip, { taken: taken ? 1 : 0, fall: taken ? 0 : 1 }); }   // §2.320 分支方向 profile（opt-in，預設 undefined 不計、零行為差；sampler SAMPLER_BRANCH_PROFILE=1 開）；供 superblock 熱方向拉直門檻
          return taken ? ins.target : next;
        }
        case 'call': this.push32(next | 0); return ins.target;
        case 'calli': {
          const t = ins.mem ? (this.readOp(ins.mem, 32) >>> 0) : (S[ins.s] >>> 0);   // 先讀目標再壓返回位址
          if (this.indirectProfile) this.noteIndirect(eip, 'call', t);
          this.push32(next | 0);
          return t;
        }
        case 'ret': {
          const sp = S[4] >>> 0;
          const v = this.dv.getInt32(this.checkSpan(sp, 4), true) >>> 0;
          S[4] = (sp + 4 + (ins.pop | 0)) | 0;
          return v;
        }
        default: throw new Error('bad decoded op ' + ins.op);
      }
    }

    // §2.147 x87 mirror：JIT inline 的 PC24 x87 直接讀寫狀態區 slot 64..83（cw/sw/tw/valid＋
    // 每實體暫存器 mant24/se，mant24=-1 表示非 24 位元精確）。mirror valid 時它是權威狀態，
    // cpu.fpu 物件只是副本：JS x87 執行前 MirrorIn、執行後 MirrorOut；runSlice 出口與 trap 前
    // MirrorIn，讓宿主／sampler 讀到的 cpu.fpu 是最新的。valid 只在 MirrorOut 後成立，
    // 所以宿主直接改 cpu.fpu 的舊路徑在第一次 JS x87 前不受影響。
    fpuMirrorIn() {
      const S = this.S;
      if (S[67] !== 1) return;
      // §2.248：trap 前後各呼叫一次（270k trap/46 秒），mirror 未變時 8 組 BigInt 物化是純浪費
      // （微基準 0.36us/次）。snapshot 比對 slot 64..117（0.018us）相同就跳過：物件已與 mirror 同步。
      // fpuMirrorOut 會失效 snapshot（物件可能有 mirror 表達不了的低位元變化），保證不漏同步。
      if (this.mirrorSnap && this._mirrorSnap) {
        const sn = this._mirrorSnap; let same = true;
        for (let i = 0; i < 54; i++) if (S[64 + i] !== sn[i]) { same = false; break; }
        if (same) { this.stats.mirrorSkip = (this.stats.mirrorSkip || 0) + 1; return; }
      }
      this.stats.mirrorSync = (this.stats.mirrorSync || 0) + 1;
      const f = this.fpu || (this.fpu = X87.newState());
      f.cw = S[64] & 0xffff; f.sw = S[65] & 0xffff; f.tw = S[66] & 0xffff;
      for (let p = 0; p < 8; p++) {
        const mant = S[68 + 2 * p], se = S[69 + 2 * p] & 0xffff, r = f.regs[p];
        r.se = se;
        if ((S[100] >> p) & 1) {
          // §2.149 f64 mirror 有效：值 53 位元精確（正規或零），由 bits 物化 80 位元 m
          const bits = (BigInt(S[85 + 2 * p] >>> 0) << 32n) | BigInt(S[84 + 2 * p] >>> 0);
          const exp11 = Number((bits >> 52n) & 0x7ffn);
          if (exp11 === 0) { r.m = 0n; r.mant24 = 0; }
          else {
            const mant53 = (bits & ((1n << 52n) - 1n)) | (1n << 52n);
            r.m = mant53 << 11n;
            r.mant24 = (mant53 & 0x1fffffffn) === 0n ? Number(mant53 >> 29n) : -1;
          }
          r.mStale = false;
        } else if (mant >= 0) { r.mant24 = mant; r.m = BigInt(mant) << 40n; r.mStale = false; }
        else {   // §2.208 m64 mirror：exact 80 位元 mantissa（fchs/fabs 只翻 se，m 不變；fxch/fldReg gate 擋 mant<0 無 mask，不會搬移遺失）
          r.m = (BigInt(S[102 + 2 * p] >>> 0) << 32n) | BigInt(S[101 + 2 * p] >>> 0);
          r.mant24 = -1; r.mStale = false;
        }
      }
      if (this.mirrorSnap) { const sn = this._mirrorSnap || (this._mirrorSnap = new Int32Array(54)); for (let i = 0; i < 54; i++) sn[i] = S[64 + i]; }
    }
    fpuMirrorOut() {
      this._mirrorSnap = null;   // §2.248 物件→mirror 後 snapshot 失效，下次 mirrorIn 必同步
      const S = this.S;
      const f = this.fpu || (this.fpu = X87.newState());
      S[64] = f.cw & 0xffff; S[65] = f.sw & 0xffff; S[66] = f.tw & 0xffff;
      let mask = 0;
      for (let p = 0; p < 8; p++) {
        const r = f.regs[p];
        S[69 + 2 * p] = r.se & 0xffff;
        let mant;
        if (r.mStale) mant = r.mant24;
        else {
          const ex = r.se & 0x7fff;
          if (ex === 0) mant = r.m === 0n ? 0 : -1;
          else if (ex === 0x7fff || (r.m & ((1n << 40n) - 1n)) !== 0n) mant = -1;
          else { const m24 = Number(r.m >> 40n); mant = m24 < 0x800000 ? -1 : m24; }
        }
        S[68 + 2 * p] = mant;
        // §2.149 f64 mirror：53 位元精確且指數在 f64 正規範圍（或零）才有效
        const ex = r.se & 0x7fff, sign = (r.se & 0x8000) ? 1n : 0n;
        let bits = null;
        if (mant === 0) bits = sign << 63n;
        else if (r.mStale) {
          const e = ex - 16383;
          if (mant > 0 && e >= -1022 && e <= 1023)
            bits = (sign << 63n) | (BigInt(e + 1023) << 52n) | (BigInt(mant & 0x7fffff) << 29n);
        } else if (ex >= 15361 && ex <= 17406 && (r.m >> 63n) === 1n && (r.m & 0x7ffn) === 0n) {
          bits = (sign << 63n) | (BigInt(ex - 15360) << 52n) | ((r.m >> 11n) & ((1n << 52n) - 1n));
        }
        if (bits !== null) {
          mask |= 1 << p;
          S[84 + 2 * p] = Number(bits & 0xffffffffn) | 0;
          S[85 + 2 * p] = Number(bits >> 32n) | 0;
        }
        // §2.208 m64 mirror：已知 mantissa 全寫（mStale 時 mant24 精確值展開；未知寫 0，fist64 gate 以整數位元擋下）
        const m64 = r.mStale ? (mant > 0 ? BigInt(mant) << 40n : 0n) : (r.m || 0n);
        S[101 + 2 * p] = Number(m64 & 0xffffffffn) | 0;
        S[102 + 2 * p] = Number((m64 >> 32n) & 0xffffffffn) | 0;
      }
      S[100] = mask;
      S[67] = 1;
    }

    tryCompile(eip) {
      const t0 = Date.now();
      if (this.accel !== null && this.accel.map.has(eip)) { this.blocks.set(eip, null); return; }   // 被攔截的進入點不翻譯（否則 JIT 會繞過攔截）
      if (this.pageProt && !(this.protOf(eip) & NEED_X)) { this.blocks.set(eip, null); return; }   // 無執行權限：不翻譯（直譯會 SIGSEGV）
      // §2.159 SMC 頁改為可 JIT：Storm/Smack 生成 blitter 落在 SMC 頁，永遠直譯是 Diablo
      // 載入期最大成本（anon@0x21690000 佔載入 hot 67.7%、直譯 439 萬指令/10.29 秒）。
      // 安全條件在 jit factory：涵蓋 SMC 頁的區塊做全位元組驗證（smcFull，入口每次 hash
      // 全部指令區間，非分支 patch 也抓得到）且不發佈到串接/返回快取（dynChain 繞過
      // 分派器驗證的路徑不存在，進 SMC 區塊必經分派器 validateBlock）。
      // 翻譯失敗的進入點列入黑名單：快取清空（flushCache）不會清掉它，之後一律交給直譯（直譯永遠正確，黑名單只影響速度）。
      if (!this.badEips) this.badEips = new Set();
      if (this.badEips.has(eip)) { this.blocks.set(eip, null); return; }
      // §2.737 編譯預算閘（見建構子）：窗口內已花滿就延後 16 次分派再問，
      // 閒置輪詢 hits 漲得快也只是便宜地重問，不同步編譯。
      if (this.compileBudgetMs > 0) {
        const nowB = Date.now();
        if (nowB - this._compileWindowStart >= this.compileBudgetWindowMs) { this._compileWindowStart = nowB; this._compileWindowMs = 0; }
        if (this._compileWindowMs >= this.compileBudgetMs) {
          this.deferUntil.set(eip, (this.hits.get(eip) || 0) + 16);
          this.stats.compileBudgetDeferred = (this.stats.compileBudgetDeferred || 0) + 1;
          return;
        }
      }
      // 同一進入點翻太多次（例如自我修改碼或反覆清空）就永遠交給直譯，不會無限重翻
      const n = (this.compileCount.get(eip) || 0) + 1;
      const wasCompiled = this.compileCount.has(eip);   // §2.737 容量淘汰退額度後 n 回到 1，仍算重編
      this.compileCount.set(eip, n);
      // SMC 生成碼會以不同變體反覆 patch 同一進入點（寬度/位址 imm），重編上限放寬；
      // 每次重編仍要先累積 threshold 次分派器進入，patch 太頻繁時自然退回直譯節奏。
      const compileCap = (this.smcPages && this.smcPages.has((eip >>> 0) >>> 12)) ? 256 : this.maxCompilesPerEip;
      if (n > compileCap) {
        this.blocks.set(eip, null);
        this.badEips.add(eip);
        this.stats.failed.push({ eip: hex(eip), why: 'compile limit reached (' + compileCap + ')' });
        return;
      }
      if (this.blocks.size >= this.maxCompiled) this.evictCapacity();   // §2.737 部分淘汰取代全清（見 evictCapacity）
      try {
        const factory = this.jitFactory;
        if (!factory) throw new Error('no jit factory');
        const fn = factory(this, eip);
        this.blocks.set(eip, fn);
        this.stats.compiled++;
        // §2.737 累計編譯量（進度分母用：與已載入模組總量比，超過程式總量
        // 多倍＝複合重疊/baseline+optimizing 雙份/重編，recompiled* 分開計）：
        this.stats.compiledBytes = (this.stats.compiledBytes || 0) + (fn.wasmBytes || 0);
        this.stats.compiledGuestBytes = (this.stats.compiledGuestBytes || 0) + (fn.guestBytes || 0);
        if (wasCompiled) { this.stats.recompiled = (this.stats.recompiled || 0) + 1; this.stats.recompiledBytes = (this.stats.recompiledBytes || 0) + (fn.wasmBytes || 0); }
      } catch (e) {
        if (e && e.jitDefer) {   // §2.275 大區塊延後：不黑名單、不計編譯次數，hits 到 deferThreshold 再編
          this.deferUntil.set(eip, e.jitDefer);
          this.compileCount.set(eip, n - 1);
          this.stats.deferred = (this.stats.deferred || 0) + 1;
          this.stats.deferredInstr = (this.stats.deferredInstr || 0) + (e.jitDeferInstr || 0);
          { const _cms = Date.now() - t0; this.stats.compileMs += _cms; this._compileWindowMs += _cms; if (_cms > (this.stats.compileMaxMs || 0)) this.stats.compileMaxMs = _cms; if (this._compileWindowMs > (this.stats.compileWindowMaxMs || 0)) this.stats.compileWindowMaxMs = this._compileWindowMs; }   // §2.737 defer 前的 collect 成本也記帳 v880 compileMaxMs/compileWindowMaxMs peak
          return;
        }
        this.blocks.set(eip, null);
        this.badEips.add(eip);
        this.stats.failed.push({ eip: hex(eip), why: String(e && e.message || e), stack: String(e && e.stack || '').slice(0, 900) });   // §2.270 stack 供定位翻譯器拋錯（451 個 undefined length）
      }
      { const _cms = Date.now() - t0; this.stats.compileMs += _cms; this._compileWindowMs += _cms; if (_cms > (this.stats.compileMaxMs || 0)) this.stats.compileMaxMs = _cms; if (this._compileWindowMs > (this.stats.compileWindowMaxMs || 0)) this.stats.compileWindowMaxMs = this._compileWindowMs; }   // §2.737 v880 compileMaxMs/compileWindowMaxMs peak
    }

    // 把 wasm 的 trap／越界轉成明確的客體錯誤（附近的 eip）。其他錯誤原樣丟出。
    // 行程 fork：把父 CPU 的整個記憶體（含狀態區）複製過來；返回快取裡的表索引屬於父 CPU 的函式表，要清空。
    // ranges（可選）：只複製父行程有用到的 [s, e) 區段（4 GiB 位址空間時不能整段複製）。
    // 子行程的記憶體是新配置的（全零），未列出的區段因此與父行程的全零一致。
    forkFrom(parent, ranges) {
      if (!ranges) {
        new Uint8Array(this.buf).set(new Uint8Array(parent.buf));
      } else {
        const src = new Uint8Array(parent.buf), dst = new Uint8Array(this.buf);
        for (const [s, e] of ranges) {
          const lo = Math.max(0, s >>> 0), hi = Math.min(e, parent.memBytes);
          if (hi > lo) dst.set(src.subarray(lo, hi), lo);
        }
      }
      for (let i = 0; i < this.cacheEntries; i++) this.dv.setUint32(this.cacheBase + i * 8, 0xffffffff, true);
    }
    mapError(e, eip, jf) {
      if (e instanceof GuestFault) return e;
      if (e instanceof WebAssembly.RuntimeError) {
        const m = String(e.message || e);
        if (jf && /unreachable/.test(m)) return this.segvSignal(jf.addr, jf.need, this.protOf(jf.addr));   // 守衛精確回報
        if (/unreachable/.test(m)) return new GuestFault('guest stack overflow in compiled code (near eip ' + hex(eip) + ')');
        // 編譯後的程式碼：wasm 不回報位址，si_addr 不知道（-1）；精確位址只在直譯路徑有
        if (/out of bounds/.test(m)) return new GuestSignal(SIG_SEGV, 1, -1, 'guest memory access out of bounds (near eip ' + hex(eip) + ')');
        return new GuestFault('wasm trap: ' + m + ' (near eip ' + hex(eip) + ')');
      }
      return e;
    }

    // 有燃料的執行：最多用 budget 單位（迴圈回邊、直譯指令），用完或被要求停止就回傳，狀態完整、可以續跑。
    // 回傳 { eip, reason }：reason 為 'halt'（到 HALT）、'budget'（額度用完）、'stopped'（外部要求停止）。
    runSlice(eip, budget) {
      eip = eip >>> 0;
      const S = this.S;
      const b = budget === undefined || budget === Infinity ? 0x3fffffff : Math.min(budget, 0x3fffffff);
      // 設定額度，但不蓋掉另一個執行緒剛寫入的停止要求（CAS）
      for (;;) {
        const cur = Atomics.load(S, FUEL_SLOT);
        if (cur < STOP_THRESH) return { eip, reason: 'stopped' };
        if (Atomics.compareExchange(S, FUEL_SLOT, cur, b) === cur) break;
      }
      S[13] = 0;   // 串接深度（slot 13）：每次切片從 0 開始（分派器層級沒有 wasm 框架）
      for (;;) {
        if (eip === HALT) { this.fpuMirrorIn(); return { eip, reason: 'halt' }; }
        const fuel = Atomics.load(S, FUEL_SLOT);
        if (fuel <= 0) { this.fpuMirrorIn(); return { eip, reason: fuel < STOP_THRESH ? 'stopped' : 'budget' }; }
        this.lastEip = eip;
        if (this.accel !== null && this.accel.map.has(eip)) {
          const ne = this.accel.run(eip);   // 攔截成功：ne 為返回位址；-1＝拒絕，照常執行原函式
          if (ne >= 0) { Atomics.sub(S, FUEL_SLOT, 1); eip = ne; continue; }
        }
        let f = this.blocks.get(eip);
        if (this.entryDiag) { // §2.238/2.239 idiom 熱入口量測（sampler SAMPLER_ENTRYDIAG，預設 null 不計）；exec＝自上次分派以來實際執行指令（JIT slot31＋interp）歸屬前一入口，含串接內迴圈，取代 ninstr×n 高估（分支函數如 RtlEnterCriticalSection）
          if (this._edPrev !== undefined && (this._edPrev >>> 12) !== 0x330) { const pd = this.entryDiag.get(this._edPrev); const dj = ((this.S[31] >>> 0) - (this._edJit >>> 0)) >>> 0, di = this.stats.interp - this._edInterp; if (pd && dj <= 20000000 && di >= 0 && di <= 20000000) pd.exec = (pd.exec || 0) + dj + di; } // TRAP 頁後 delta 含宿主 callback/coop 他執行緒工作不歸屬；slot31 無號差；>20M 為執行緒切換計數器重置假 delta，跳過
          this._edPrev = eip; this._edJit = this.S[31]; this._edInterp = this.stats.interp;
          const ed = this.entryDiag.get(eip); if (ed) { ed.n++; if (f) ed.jit++; } else this.entryDiag.set(eip, { n: 1, jit: f ? 1 : 0, exec: 0 }); }
        if (f && f.smcRanges && !this.validateOff && !this.validateBlock(f)) {   // validateOff＝§2.154 量測 A/B 專用（關 SMC 驗證量成本；正式執行永遠不開）
          // 已編譯區塊的原始位元組被 patch（SMC）：整批丟棄翻譯、該頁列入 SMC，
          // 本次改走直譯。Storm 生成 blitter 的 jmp rel32 patch 是實例（HANDOFF 2.133）。
          if (!this.smcPages) this.smcPages = new Set();
          const vp = new Set();
          for (let ri = 0; ri < f.smcRanges.length; ri += 2) { const pg = (f.smcRanges[ri] >>> 0) >>> 12; this.smcPages.add(pg); vp.add(pg); }
          this.stats.smc = (this.stats.smc || 0) + 1;
          this.evictSmcPages(vp);   // §2.146：局部 evict 取代全清
          f = undefined;
        }
        const d0 = S[13];   // 進入區塊時的串接深度（被串接呼叫時不是 0）
        try {
          if (f && f.tierBaseline) {   // §2.286 tiered baseline：計入口 hits，到 tierUntil 換 optimizing 全複合重編（預設關時無此標記、零行為差）
            const n = (this.hits.get(eip) || 0) + 1;
            if (this.hits.size >= MAX_CACHE_ENTRIES) this.hits.clear();
            this.hits.set(eip, n);
            if (n >= f.tierUntil) {
              this.blocks.delete(eip);
              this.stats.tierUpgrades = (this.stats.tierUpgrades || 0) + 1;
              this.tryCompile(eip);
              const du = this.deferUntil.get(eip);   // 大模組還在背景暖機：小模組留著繼續用，過幾次再問
              if (du !== undefined && du > n && !this.blocks.has(eip)) { f.tierUntil = du; this.blocks.set(eip, f); }
              continue;
            }
          }
          if (f) {
            this.stats.jitCalls++;
            if (f.pubIdx !== undefined && this.chainFix()) this.republish(eip, f);
            eip = f() >>> 0;
          } else {
            if (f === undefined && this.jit) {
              const n = (this.hits.get(eip) || 0) + 1;
              if (this.hits.size >= MAX_CACHE_ENTRIES) this.hits.clear();
              this.hits.set(eip, n);
              if (n >= this.threshold && n >= (this.deferUntil.get(eip) || 0)) { this.tryCompile(eip); continue; }   // §2.275 deferUntil 前走直譯
            }
            Atomics.sub(S, FUEL_SLOT, 1);
            eip = this.step(eip);
          }
        } catch (e) {
          let err = e;
          const jf = this.jitFault; this.jitFault = null;   // 守衛失敗（env.fault）記下的精確位址與需求
          // 直譯器逃脫中出錯（env.esc）：出錯的是那一條指令，eip 改用它（狀態區已寫回該指令之前的暫存器）
          if (this.escFault !== undefined) { eip = this.escFault; this.escFault = undefined; }
          // 編譯區塊越界（wasm 不回報位址）且區塊沒有非堆疊的寫入：從區塊起點在直譯器重跑，直到出錯，取得精確 eip 與 si_addr
          // 注意：S[13]（串接深度）比進入時大，表示越界發生在串接的後繼區塊（f 已寫回結束狀態）：這時不能從 f 的進入點重跑
          if (f && f.reexec && S[13] === d0 && e instanceof WebAssembly.RuntimeError && (/out of bounds/.test(String(e.message || e)) || (jf && /unreachable/.test(String(e.message || e))))) {
            // 測試鉤子：stats.rerun＝進入回退重跑的次數；stats.rerunPrecise＝重跑取得精確錯誤（GuestSignal）的次數
            this.stats.rerun = (this.stats.rerun || 0) + 1;
            try { eip = this.rerunFrom(eip); continue; } catch (e2) {
              err = e2; eip = this.lastEip;
              if (e2 instanceof GuestSignal) this.stats.rerunPrecise = (this.stats.rerunPrecise || 0) + 1;
            }
          }
          if (typeof process !== 'undefined' && process.env && process.env.X86_RAWERR) console.log('X86_RAWERR', err && err.stack);
          const mapped = this.mapError(err, eip, jf);
          // 客體同步錯誤（SIGSEGV／SIGFPE／SIGILL）：若主機有處理器，由它決定從哪裡續行（處理器或信號框架）
          if (mapped instanceof GuestSignal && this.onSignal) {
            const next = this.onSignal(mapped, eip, this);
            if (typeof next === 'number') { eip = next >>> 0; if (eip === HALT) return { eip, reason: 'halt' }; continue; }
          }
          mapped.guestEip = eip >>> 0;   // 出錯的客體指令（重跑後的精確位址；syscall 陷阱以外的同步錯誤用它回報）
          this.fpuMirrorIn();
          throw mapped;
        }
        if (S[12] !== 0) { this.fpuMirrorIn(); eip = this.trap(eip); this.fpuMirrorIn(); }   // §2.147：trap 前後 mirror→物件（宿主 callback 可能 inline 改 mirror，物件不可反寫覆寫）
      }
    }

    // 直譯器重跑（JIT 越界後的精確回報）：從 start 單步執行；出錯時 lastEip 是出錯的指令，錯誤原樣丟出。
    // 最多跑 4096 步，之後回傳目前的 eip 讓外層繼續（直譯器才是參考語意，這裡不會改變結果）。
    rerunFrom(start) {
      let e = start >>> 0;
      for (let i = 0; i < 4096; i++) {
        if (e === HALT) return e;
        this.lastEip = e;
        if (this.accel !== null && this.accel.map.has(e)) { const ne = this.accel.run(e); if (ne >= 0) { e = ne; continue; } }
        e = this.step(e) >>> 0;
      }
      return e;
    }

    // 外部要求停止（例如 Worker 之外的 Ctrl+C）：寫入停止值；正在跑的 wasm 在下一個迴圈回邊就會停。
    requestStop() {
      Atomics.store(this.S, FUEL_SLOT, STOP_VAL);
    }

    // 執行到 HALT 為止，回傳最後的 eip。被要求停止時丟出 GuestFault（不會無限迴圈）。
    run(eip) {
      for (;;) {
        const r = this.runSlice(eip, 0x3fffffff);
        if (r.reason === 'halt') return r.eip;
        if (r.reason === 'stopped') throw new GuestFault('guest stopped by request at eip ' + hex(r.eip));
        eip = r.eip;
      }
    }

    // 已編譯區塊的 SMC 驗證：fn.smcRanges 是 [start,end) 區間、fn.smcHash 是編譯時
    // 那些位元組的 FNV-1a。入口每次重算（區間通常數百位元組；生成 blitter 約 5.7KB
    // 但每幀只進一次），不符表示碼被 patch 過。
    validateBlock(f) {
      // §2.147 量測：SMC verify 成本 counters（呼叫次數／hash 位元組數）
      // §2.155：smcRanges 已攤平（Int32Array 成對 start/end）；validateTiming 開時累計
      // validateMs（sampler SAMPLER_VALIDATE_TIMING，量測專用：performance.now 本身有成本）。
      const st = this.stats; st.validateCalls = (st.validateCalls || 0) + 1;
      st.validateBytes = (st.validateBytes || 0) + (f.smcBytes || 0);
      // 唯讀碼頁快路徑：上次驗證通過時這些頁都不可寫，且之後沒有任何映射／保護變更（世代相同）就不必重算。
      const sp = this.smcProt;
      if (sp !== undefined && f.okEpoch === sp.epoch && !this.validateTiming) { st.validateSkipped = (st.validateSkipped || 0) + 1; return true; }
      const t0 = this.validateTiming ? performance.now() : 0;
      let h = 0x811c9dc5;
      const mem = this.mem8, rg = f.smcRanges;
      if (this.validateWord) {   // §2.253 word-wise：每 4 byte 一次 imul（dv 未對齊讀），尾 byte 補齊；覆蓋 byte 集合與舊版相同、hash 函數不同（compile 端同步）
        const dv = this.dv;
        for (let ri = 0; ri < rg.length; ri += 2) { let i = rg[ri]; const b = rg[ri + 1];
          for (; i + 4 <= b; i += 4) { h ^= dv.getUint32(i, true); h = Math.imul(h, 0x01000193); }
          for (; i < b; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); } }
      } else
      for (let ri = 0; ri < rg.length; ri += 2) { const b = rg[ri + 1]; for (let i = rg[ri]; i < b; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); } }
      if (this.validateTiming) { const dt = performance.now() - t0; st.validateMs = (st.validateMs || 0) + dt;
        st.validateRanges = (st.validateRanges || 0) + (rg.length >> 1);
        if (dt > 0.1) { st.validateSlowCalls = (st.validateSlowCalls || 0) + 1; st.validateSlowMs = (st.validateSlowMs || 0) + dt; }
        if (dt > (st.validateMaxMs || 0)) { st.validateMaxMs = dt; st.validateMaxEip = f.entryEip; st.validateMaxBytes = f.smcBytes; st.validateMaxRanges = rg.length >> 1; } }
      const ok = (h >>> 0) === f.smcHash;
      if (ok && sp !== undefined) {
        let ro = true;
        for (let ri = 0; ro && ri < rg.length; ri += 2) for (let i = rg[ri] >>> 12, e = (rg[ri + 1] - 1) >>> 12; i <= e; i++) if (!sp.ro[i]) { ro = false; break; }
        if (ro) f.okEpoch = sp.epoch;
      }
      return ok;
    }

    // §2.146 SMC 局部失效：只丟掉涵蓋 SMC 頁的已編譯區塊（blocks／串接表／返回快取），
    // 其餘翻譯保留。舊版每次 SMC 偵測都 flushCache 全清，Diablo 54s 內 smcDecode flush 36 次、
    // 重編 634 次、compileMs 2.6s（僅 2 個 SMC 頁）。coverPages 缺失的區塊（舊格式）保守全清。
    evictSmcPages(pages) {
      let evicted = 0;
      for (const [eip, fn] of this.blocks) {
        if (!fn) continue;
        if (!fn.coverPages) { this.flushCache('evictFallback'); return; }
        let hit = false;
        for (const pg of fn.coverPages) if (pages.has(pg)) { hit = true; break; }
        if (!hit) continue;
        this.blocks.delete(eip);
        this.hits.delete(eip);
        if (this.table) { const idx = this.slotIdx.get(eip); if (idx !== undefined) this.table.set(idx, null); }
        const e = this.cacheSlot(eip);
        if (this.dv.getUint32(e, true) === (eip >>> 0)) this.dv.setUint32(e, 0xffffffff, true);
        evicted++;
      }
      this.stats.evicted = (this.stats.evicted || 0) + evicted;
    }

    // §2.737 容量淘汰：先前 blocks 滿 maxCompiled（8192）就 flushCache 全清＋
    // hits 全清，累計 distinct entry 超過上限的長 session（選單→城鎮→新場景）
    // 熱區塊全被丟、重累積 threshold 重編，baseline+optimizing 兩輪就把
    // compileCount 上限 4 用完進黑名單永遠直譯（「就緒後比編譯前慢」）。
    // 改淘汰最舊到 75%（插入序≈場景年齡；被淘汰的熱 entry 重編後排到最新，
    // 自我刷新），即將升級的 baseline（hits>=deferThreshold）第一輪保護；
    // hits 保留（下次分派立即有資格重編，不重累積）、compileCount 退 1
    // （容量淘汰不是 SMC churn，不該耗黑名單額度；重編速率由編譯預算閘限流）。
    evictCapacity() {
      const target = Math.max(1, Math.floor(this.maxCompiled * 0.75));
      let evicted = 0;
      const drop = (eip) => {
        this.blocks.delete(eip);
        const cc = this.compileCount.get(eip) || 0;
        if (cc > 0) this.compileCount.set(eip, cc - 1);
        if (this.table) { const idx = this.slotIdx.get(eip); if (idx !== undefined) this.table.set(idx, null); }
        const e = this.cacheSlot(eip);
        if (this.dv.getUint32(e, true) === (eip >>> 0)) this.dv.setUint32(e, 0xffffffff, true);
        evicted++;
      };
      for (const [eip, fn] of this.blocks) {
        if (this.blocks.size <= target) break;
        if (fn && fn.tierBaseline && (this.hits.get(eip) || 0) >= this.deferThreshold) continue;
        drop(eip);
      }
      for (const eip of [...this.blocks.keys()]) {   // 全是受保護者仍須有界：最舊照淘汰
        if (this.blocks.size <= target) break;
        drop(eip);
      }
      this.stats.capacityEvicted = (this.stats.capacityEvicted || 0) + evicted;
      if (!evicted) this.flushCache('maxCompiled');   // 理論上到不了的保底
    }

    // 丟掉所有翻譯結果（表、快取區、命中計數）。下次遇到熱區塊會重新翻。
    flushCache(why) {
      this.blocks.clear();
      this.hits.clear();
      this.stats.flushes = (this.stats.flushes || 0) + 1;
      const fw = this.stats.flushWhy || (this.stats.flushWhy = {});
      fw[why || '?'] = (fw[why || '?'] || 0) + 1;   // §2.146 量測：flush 來源（smcDecode/dropX/maxCompiled/validate/alpha）
      if (this.table) {
        for (let i = 0; i < this.slotIdx.size; i++) this.table.set(i, null);
        this.slotIdx.clear();
      }
      for (let i = 0; i < this.cacheEntries; i++) this.dv.setUint32(this.cacheBase + i * 8, 0xffffffff, true);
    }

    trap(eip) {
      const vec = this.S[12];
      this.S[12] = 0;
      if (!this.onInt) throw new Error('int ' + hex(vec) + ' with no handler at ' + hex(eip));
      this.trapEip = eip;   // 中斷之後的續行位址（系統呼叫要存的 eip）
      const r = this.onInt(vec, this);
      return r === undefined ? eip : (r >>> 0);
    }
  }

  // ---- 宿主加速（M1_ACCEL／msg.accel，預設關閉）：ntdll 純函式改以 JS 原生實作 ----
  // 攔截條件：客體 eip 等於模組匯出表中的位址，且該位址前 16 位元組與登記的指紋相符（指紋不符就整個不攔截）。
  // 語意：回傳值（eax）、返回位址、esp（cdecl）與 callee-saved 暫存器（ebx esi edi ebp）與原函式一致；記憶體寫入只限原函式會寫的範圍。
  // 不保證：ecx／edx（呼叫者保存，原函式結束時的殘值不重現）與旗標（未定義）。
  // 拒絕（回傳 -1，交給直譯器執行原函式，錯誤由原函式產生）：指標落在未映射／無權限頁、越界、範圍過大；拒絕時不做任何寫入。
  const ACCEL_FP = {
    strcmp: [2, "5589e5538b4d088b550c0fb60184c075"], strlen: [1, "5589e58b5508803a00741589d08d7600"],
    wcslen: [1, "5589e58b550866833a00741489d06690"], wcscmp: [2, "5589e5538b4d088b550c0fb7010fb71a"],
    memcpy: [3, "5589e5578b450c8b4d1056538b5d0889"], memmove: [3, "e9fbfeffff90909090909090909090 90"],
    memset: [3, "55ba0101010189e5570fb6450c8b4d10"], memcmp: [3, "5589e5538b4d108b45088b550c85c974"],
    // §2.283 f64 純函式（double 引數、x87 st(0) 回傳）：floor/ceil 指紋取 48 位元組（含 7f46/7f4a 分歧點，避免互認）
    floor: [2, "5589e557565383e4f883ec088b4d0cdd45088b45088b550cc1e91481e1ff070000dd1c2481e9ff03000083f9337f46"],
    ceil: [2, "5589e557565383e4f883ec088b4d0cdd45088b45088b550cc1e91481e1ff070000dd1c2481e9ff03000083f9337f4a"],
    fabs: [2, "5589e583e4f883ec088b45088904248b450c25ffffff7f89442404dd0424c9c3"],
  };
  const ACCEL_NAMES = Object.keys(ACCEL_FP);
  // installAccel(cpu, mod, names?)：mod＝{ base, sizeOfImage, exports（名稱→客體位址）}；回傳登記表（掛到 cpu.accel）。
  function installAccel(cpu, mod, names) {
    const u8 = new Uint8Array(cpu.buf), dv = cpu.dv, S = cpu.S, prot = cpu.prot, pp = cpu.pageProt;
    const lo = 4096, hi = cpu.cacheBase - 3, DECL = { declined: true };
    const R = 1, W = 2;
    const rb = (x) => { if (x < lo || x >= hi || (pp && !(prot[x >>> 12] & R))) throw DECL; return u8[x]; };
    const rangeOK = (a, n, need) => {
      if (n === 0) return;
      if (a < lo || a + n > hi) throw DECL;
      if (pp) for (let p = a >>> 12, e = (a + n - 1) >>> 12; p <= e; p++) if ((prot[p] & need) !== need) throw DECL;
    };
    const impl = {
      strcmp: { argc: 2, fn: (a, b) => { for (let i = 0; ; i++) { const x = rb(a + i), y = rb(b + i); if (x !== y) return x > y ? 1 : -1; if (x === 0) return 0; } } },
      strlen: { argc: 1, fn: (a) => { for (let n = 0; ; n++) if (rb(a + n) === 0) return n; } },
      wcslen: { argc: 1, fn: (a) => { for (let n = 0; ; n++) if (rb(a + 2 * n) === 0 && rb(a + 2 * n + 1) === 0) return n; } },
      wcscmp: { argc: 2, fn: (a, b) => { for (let i = 0; ; i++) { const x = rb(a + 2 * i) | (rb(a + 2 * i + 1) << 8), y = rb(b + 2 * i) | (rb(b + 2 * i + 1) << 8); if (x !== y) return x - y; if (x === 0) return 0; } } },
      memcpy: { argc: 3, fn: (d, s, n) => { if (n) { rangeOK(s, n, R); rangeOK(d, n, W); u8.copyWithin(d, s, s + n); } return d; } },
      memmove: { argc: 3, fn: (d, s, n) => { if (n) { rangeOK(s, n, R); rangeOK(d, n, W); u8.copyWithin(d, s, s + n); } return d; } },
      memset: { argc: 3, fn: (d, c, n) => { if (n) { rangeOK(d, n, W); u8.fill(c & 0xff, d, d + n); } return d; } },
      memcmp: { argc: 3, fn: (a, b, n) => { if (!n) return 0; rangeOK(a, n, R); rangeOK(b, n, R); for (let i = 0; i < n; i++) { const x = u8[a + i], y = u8[b + i]; if (x !== y) return x > y ? 1 : -1; } return 0; } },
      // §2.283 kind:"f64"：argc＝double 佔的 dword 數；run() 讀 [esp+4] double、結果 push x87 st(0)
      floor: { argc: 2, kind: 'f64', fn: Math.floor },
      ceil: { argc: 2, kind: 'f64', fn: Math.ceil },
      fabs: { argc: 2, kind: 'f64', fn: Math.abs },
    };
    const map = new Map(), stats = { hits: {}, declines: {}, skipped: [] };
    // user32 _create_alpha_bitmap 的內層 premultiply 迴圈（見 ALPHA_LOOP）。以 kind:"loop" 登記，由 run() 處理。
    // 迴圈語意（客體）：i＝edi 自 0 起，total＝[ebp-0x1c]*[ebp-0x20]（有號 32 位元），每個像素 p＝ecx：
    //   a＝p[3]；對 c∈{0,1,2}：p[c]＝floor((p[c]*a+127)*0x80808081／2^39)（客體 mul＋shr 7，無號 64 位元乘積的高 32 位元再右移 7）。
    // 迴圈結束時：edi＝eax＝total、ecx＝p0+4k、ebx＝末像素 a、edx＝末像素 R 通道的結果、esi 不變、ZF＝1 SF＝CF＝OF＝0（cmp eax,edi 結果為 0）。
    // 不保證的項目：PF／AF（不在 x86_subset 的旗標模型中）。
    const alphaLoopRun = (h) => {
      const ebp = S[5] >>> 0, i0 = S[7] | 0;
      rangeOK(ebp - 0x20, 8, R);
      const total = Math.imul(dv.getInt32(ebp - 0x1c, true), dv.getInt32(ebp - 0x20, true)) | 0;
      const k = total - i0;   // 迴圈在第一次進入時 total>i；這裡 k≤0 就拒絕，交給直譯器
      if (k <= 0) throw DECL;
      const p0 = S[1] >>> 0;
      rangeOK(p0, 4 * k, R | W);
      const M = 0x80808081, D = 549755813888;   // 2^39
      let last = p0;
      for (let p = p0, n = 0; n < k; n++, p += 4) {
        const a = u8[p + 3];
        for (let c = 0; c < 3; c++) u8[p + c] = Math.floor((u8[p + c] * a + 127) * M / D) & 0xff;
        last = p;
      }
      S[7] = total; S[0] = total; S[1] = (p0 + 4 * k) | 0;
      S[3] = u8[last + 3]; S[2] = u8[last + 2];
      S[8] = 1; S[9] = 0; S[10] = 0; S[11] = 0;
      stats.hits[h.name]++;
      return h.exitEip;
    };
    for (const name of (names || ACCEL_NAMES)) {
      const fp = ACCEL_FP[name], im = impl[name];
      if (!fp || !im) { stats.skipped.push(name + ":unknown"); continue; }
      const a = mod.exports[name];
      if (a === undefined || a < mod.base || a >= mod.base + mod.sizeOfImage) { stats.skipped.push(name + ":no-export"); continue; }
      const hex = fp[1].replace(/ /g, ""), n = hex.length / 2;
      let ok = true;
      for (let i = 0; i < n && ok; i++) if (dv.getUint8(a + i) !== parseInt(hex.substr(2 * i, 2), 16)) ok = false;
      if (!ok) { stats.skipped.push(name + ":fingerprint"); continue; }
      map.set(a >>> 0, { name, argc: im.argc, kind: im.kind, fn: im.fn });
      stats.hits[name] = 0; stats.declines[name] = 0;
    }
    // 若 cpu 已有登記表（例如 installAlphaLoop 先於此登記），保留舊項目與計數，不被覆蓋
    const prevAccel = cpu.accel || null;
    if (prevAccel) {
      for (const [k, v] of prevAccel.map) map.set(k, v);
      for (const k of Object.keys(prevAccel.stats.hits)) { stats.hits[k] = prevAccel.stats.hits[k]; stats.declines[k] = prevAccel.stats.declines[k]; }
    }
    const accel = {
      map, stats,
      // 攔截 eip：成功回傳返回位址（已依 cdecl 清理堆疊、eax 已設定）；拒絕回傳 -1
      run(eip) {
        const h = map.get(eip);
        if (h.kind === 'loop') {   // 迴圈攔截（installAlphaLoop）：回傳迴圈出口位址；狀態與客體逐位元一致
          try { return alphaLoopRun(h); } catch (e) { if (e !== DECL) throw e; stats.declines[h.name]++; return -1; }
        }
        const esp = S[4] >>> 0;
        try {
          if (h.kind === 'f64') {   // §2.283：double 引數在 [esp+4]，結果 push 到 x87 st(0)；eax 不保證（與原函式殘值可不同）
            rangeOK(esp, 12, R);
            const x = dv.getFloat64(esp + 4, true);
            // 非有限／denormal 交回原函式（NaN payload、IE/DE 旗標由客體產生）；有限正規數與零才攔截
            if (!Number.isFinite(x) || (x !== 0 && Math.abs(x) < 2.2250738585072014e-308)) throw DECL;
            const r = h.fn(x), inexact = r !== x;
            if (typeof cpu.fpuMirrorIn === 'function') cpu.fpuMirrorIn();
            const f = cpu.fpu || (cpu.fpu = X87.newState());
            if (inexact && !(f.cw & 0x20)) throw DECL;   // PE 未遮罩：原函式會陷阱，交回客體
            const np = (((f.sw >> 11) & 7) + 7) & 7;
            if (((f.tw >> (2 * np)) & 3) !== 3) throw DECL;   // x87 堆疊滿：原函式 fld 溢位語意交回客體
            // double 結果精確編碼為 80 位元（r 為整數或 |x|，皆 double 精確值）
            const bits = new DataView(new ArrayBuffer(8)); bits.setFloat64(0, r, true);
            const lo = bits.getUint32(0, true), hi = bits.getUint32(4, true);
            const ex = (hi >>> 20) & 0x7ff;
            const se = (hi & 0x80000000 ? 0x8000 : 0) | (ex === 0 ? 0 : ex - 1023 + 16383);
            const m = ex === 0 ? 0n : ((BigInt(hi & 0xfffff) << 32n | BigInt(lo)) | (1n << 52n)) << 11n;
            f.sw = (f.sw & ~0x3800) | (np << 11);
            if (inexact) f.sw |= 0x20;   // PE（frndint 語意）
            f.regs[np] = { se, m };
            f.tw = (f.tw & ~(3 << (2 * np))) | (X87.tagOf(se, m) << (2 * np));
            if (typeof cpu.fpuMirrorOut === 'function') cpu.fpuMirrorOut();
            const ret = dv.getUint32(esp, true);
            S[4] = (esp + 4) | 0;
            stats.hits[h.name]++;
            return ret;
          }
          rangeOK(esp, 4 * (h.argc + 1), R);
          const args = [];
          for (let i = 0; i < h.argc; i++) args.push(dv.getUint32(esp + 4 + 4 * i, true));
          const ret = dv.getUint32(esp, true);
          const r = impl[h.name].fn(...args);
          S[0] = r | 0; S[4] = (esp + 4) | 0;
          stats.hits[h.name]++;
          return ret;
        } catch (e) {
          if (e !== DECL) throw e;
          stats.declines[h.name]++;
          return -1;
        }
      },
    };
    cpu.accel = accel;
    // §2.283 執行中登記（CRT 模組晚載入）：已編譯區塊可能串接進被攔截入口，丟掉翻譯結果讓派送必經攔截檢查
    // （tcache key 含 collect 區塊集合，accel 登記後 collect 排除該入口、key 不同，不會復活舊串接區塊）
    if (map.size && cpu.blocks && cpu.blocks.size && typeof cpu.flushCache === 'function') cpu.flushCache('accel');
    return accel;
  }

  // ---- kernel 字串比對 lstrcmpiA／lstrcmpA 快速路徑 ----
  // 只回答「結果必然和 Wine 的地區排序相同」的情形，其餘一律交回原函式：
  //   相同（ASCII 忽略大小寫逐位元組相等）→ 0；
  //   第一個不同處兩邊都是英數字 → 依 數字<字母、字母序（主要權重就決定結果）；
  //   一邊結束、另一邊在該處是英數字 → 短的小。
  //   lstrcmpA（分大小寫）：其他都相同、只差大小寫時，第一個大小寫不同處小寫較小。
  // 第一個不同處含標點（'-'、'\'' 有特殊排序）、任何高位元位元組、空指標、不可讀位址、
  // 地區不是 zh／en／ja／ko／de／fr（部分地區有 ASCII 的合併字母規則）都不攔截。
  const CMP_LANGS = new Set([0x04, 0x07, 0x09, 0x0c, 0x11, 0x12]);
  function asciiCompare(u8, readable, a, b, caseSensitive) {   // 回傳 -1／0／1，不能確定回傳 null
    let tie = 0;
    for (let i = 0; i < 65536; i++) {
      if (!readable(a + i) || !readable(b + i)) return null;
      const x = u8[a + i], y = u8[b + i];
      if (x >= 0x80 || y >= 0x80) return null;
      const fx = x >= 0x41 && x <= 0x5a ? x + 32 : x, fy = y >= 0x41 && y <= 0x5a ? y + 32 : y;
      if (fx === fy) {
        if (x === 0) return tie;
        if (caseSensitive && tie === 0 && x !== y) tie = x > y ? -1 : 1;   // 小寫的位元組值較大、排序較小
        continue;
      }
      const ax = (fx >= 0x30 && fx <= 0x39) || (fx >= 0x61 && fx <= 0x7a), ay = (fy >= 0x30 && fy <= 0x39) || (fy >= 0x61 && fy <= 0x7a);
      if (ax && ay) return fx < fy ? -1 : 1;
      if (x === 0 && ay) return -1;
      if (y === 0 && ax) return 1;
      return null;
    }
    return null;
  }
  // installStringCompare(cpu, entry, name)：entry＝kernelbase 匯出的 lstrcmpiA（預設）或 lstrcmpA 位址（stdcall，2 個引數）。
  function installStringCompare(cpu, entry, name) {
    name = name || 'lstrcmpiA';
    const u8 = new Uint8Array(cpu.buf), dv = cpu.dv, S = cpu.S, prot = cpu.prot, pp = cpu.pageProt;
    const lo = 4096, hi = cpu.cacheBase - 3;
    const readable = (x) => x >= lo && x < hi && (!pp || (prot[x >>> 12] & 1) !== 0);
    const word = (x) => readable(x) && readable(x + 3);
    const prev = cpu.accel;
    const map = new Map(prev ? prev.map : []);
    const stats = prev ? prev.stats : { hits: {}, declines: {}, skipped: [] };
    stats.hits[name] = 0; stats.declines[name] = 0;
    map.set(entry >>> 0, { name, kind: 'strcmp', caseSensitive: name === 'lstrcmpA' });
    const run = (eip) => {
      const h = map.get(eip);
      if (h.kind !== 'strcmp') return prev.run(eip);
      const esp = S[4] >>> 0, teb = S[20] >>> 0;
      let r = null;
      if (word(esp) && word(esp + 4) && word(esp + 8) && word(teb + 0xc4) && CMP_LANGS.has(dv.getUint32(teb + 0xc4, true) & 0x3ff)) {
        r = asciiCompare(u8, readable, dv.getUint32(esp + 4, true), dv.getUint32(esp + 8, true), h.caseSensitive);
      }
      if (r === null) { stats.declines[h.name]++; return -1; }
      const ret = dv.getUint32(esp, true);
      S[0] = r; S[4] = (esp + 12) | 0;
      stats.hits[h.name]++;
      return ret;
    };
    cpu.accel = { map, stats, run };
    if (cpu.blocks && cpu.blocks.size && typeof cpu.flushCache === 'function') cpu.flushCache('strcmpi');   // 已翻譯的區塊可能內含原函式
    return cpu.accel;
  }

  // ---- user32 _create_alpha_bitmap 內層迴圈（M1_ACCEL，預設關閉；installAlphaLoop 才會登記）----
  // RVA（user32.dll，wspi-assets-wine 版本）：進入點 0x5cae0、迴圈頭 0x5cc90、迴圈出口 0x5cce0。
  // 指紋：進入點前 16 位元組、迴圈頭前 32 位元組、迴圈末段（cmp/jg）11 位元組；任一不符就整個不登記。
  const ALPHA_LOOP = {
    entryRva: 0x5cae0, loopRva: 0x5cc90, exitRva: 0x5cce0,
    entryFp: "55 89 e5 57 56 89 d6 53 89 c3 8d 45 dc 83 ec 60",
    loopFp: "0f b6 59 03 0f b6 11 83 c7 01 83 c1 04 0f af d3 83 c2 7f 89 d0 f7 e6 c1 ea 07 88 51 fc 0f b6 51",
    tailFp: "8b 45 e0 0f af 45 e4 39 f8 7f b0",
  };
  // installAlphaLoop(cpu, base)：base＝user32 的客體載入位址。指紋相符才登記並回傳登記表；不符回傳 null（不攔截）。
  function installAlphaLoop(cpu, base) {
    const dv = cpu.dv;
    const hexOf = (s) => s.replace(/ /g, "").match(/../g).map((x) => parseInt(x, 16));
    const fpOK = (rva, s) => { const b = hexOf(s); for (let i = 0; i < b.length; i++) if (dv.getUint8(base + rva + i) !== b[i]) return false; return true; };
    if (!fpOK(ALPHA_LOOP.entryRva, ALPHA_LOOP.entryFp) || !fpOK(ALPHA_LOOP.loopRva, ALPHA_LOOP.loopFp) || !fpOK(ALPHA_LOOP.exitRva - 11, ALPHA_LOOP.tailFp)) return null;
    const acc = cpu.accel || installAccel(cpu, { base, sizeOfImage: 0, exports: {} }, []);
    const name = "alpha_loop";
    acc.map.set((base + ALPHA_LOOP.loopRva) >>> 0, { name, kind: "loop", exitEip: (base + ALPHA_LOOP.exitRva) >>> 0 });
    acc.stats.hits[name] = 0; acc.stats.declines[name] = 0;
    // 執行中才登記時，已翻譯的區塊可能跨過迴圈入口；丟掉翻譯結果，讓之後的派送點都經過攔截檢查
    if (cpu.blocks && cpu.blocks.size && typeof cpu.flushCache === "function") cpu.flushCache("alpha");
    return acc;
  }

  return {
    installAlphaLoop, ALPHA_LOOP,
    installStringCompare, asciiCompare,
    installAccel, ACCEL_NAMES,
    HALT, STATE_BYTES, X87
, MAX_BLOCK, FUEL_SLOT, STOP_VAL, STOP_THRESH, DEFAULT_STACK_FLOOR,
    GuestFault, GuestSignal, SIG_ILL, SIG_FPE, SIG_SEGV, decode, scanBlock, condJS, setFlagsJS, aluJS, shiftJS, regByte, X86Cpu, hex,
  };
}));
