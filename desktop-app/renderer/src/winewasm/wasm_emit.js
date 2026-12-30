// 最小的 WebAssembly 二進位編碼器（純 JS，無相依）：只給 x86→wasm 區塊翻譯器用。
// 只支援本專案翻譯器會用到的：一個匯入的記憶體（env.mem）、一個 () -> i32 的函式、i32 的指令。
// 不做驗證；由 WebAssembly.Module 在編譯時驗證，錯誤會在那裡丟出。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); module.exports.source = factory; } else { root.WineWasmEmit = factory(); root.WineWasmEmit.source = factory; }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function uleb(n) {
    const out = [];
    n = n >>> 0;
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n !== 0) b |= 0x80;
      out.push(b);
    } while (n !== 0);
    return out;
  }

  function sleb(n) {
    const out = [];
    n = n | 0;
    for (;;) {
      const b = n & 0x7f;
      n >>= 7;
      const done = (n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0);
      out.push(done ? b : (b | 0x80));
      if (done) break;
    }
    return out;
  }

  function str(s) {
    const bytes = Array.from(new TextEncoder().encode(s));
    return uleb(bytes.length).concat(bytes);
  }

  function section(id, body) {
    return [id].concat(uleb(body.length), body);
  }

  // 指令構造器：每個函式回傳位元組陣列，方便組合。
  const op = {
    local_get: (i) => [0x20].concat(uleb(i)),
    local_set: (i) => [0x21].concat(uleb(i)),
    local_tee: (i) => [0x22].concat(uleb(i)),   // §2.242 inline guard
    i32_const: (v) => [0x41].concat(sleb(v)),
    // memarg = align（log2，i32 是 2）、offset；位址已在堆疊上
    i32_load: (offset) => [0x28].concat(uleb(2), uleb(offset >>> 0)),
    i32_store: (offset) => [0x36].concat(uleb(2), uleb(offset >>> 0)),
    i32_eqz: [0x45], i32_eq: [0x46], i32_ne: [0x47],
    i32_lt_s: [0x48], i32_lt_u: [0x49],
    i32_add: [0x6a], i32_sub: [0x6b],
    i32_and: [0x71], i32_or: [0x72], i32_xor: [0x73], i32_shl: [0x74],
    select: [0x1b],
    loop: [0x03, 0x40],           // loop（無回傳型別）
    // 原子操作（共享記憶體：燃料／停止旗標＋guest LOCK/cmpxchg/xadd/xchg）。memarg align＝log2（寬度）。
    // opcode 群組（每組 i32/i64/8u/16u/…）：add 0x1e、sub 0x25、and 0x2c、or 0x33、xor 0x3a、xchg 0x41、cmpxchg 0x48。
    // 注意：舊版 i32_atomic_rmw_sub 誤用 0x1e（其實是 rmw.add，燃料在共享模式只增不減）；sub 正確值 0x25。
    i32_atomic_load: (offset) => [0xfe, 0x10].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_load8_u: (offset) => [0xfe, 0x12].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_load16_u: (offset) => [0xfe, 0x13].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw_add: (offset) => [0xfe, 0x1e].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_sub: (offset) => [0xfe, 0x25].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_and: (offset) => [0xfe, 0x2c].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_or: (offset) => [0xfe, 0x33].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_xor: (offset) => [0xfe, 0x3a].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_xchg: (offset) => [0xfe, 0x41].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw_cmpxchg: (offset) => [0xfe, 0x48].concat(uleb(2), uleb(offset >>> 0)),
    i32_atomic_rmw8_add_u: (offset) => [0xfe, 0x20].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_sub_u: (offset) => [0xfe, 0x27].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_and_u: (offset) => [0xfe, 0x2e].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_or_u: (offset) => [0xfe, 0x35].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_xor_u: (offset) => [0xfe, 0x3c].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_xchg_u: (offset) => [0xfe, 0x43].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw8_cmpxchg_u: (offset) => [0xfe, 0x4a].concat(uleb(0), uleb(offset >>> 0)),
    i32_atomic_rmw16_add_u: (offset) => [0xfe, 0x21].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_sub_u: (offset) => [0xfe, 0x28].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_and_u: (offset) => [0xfe, 0x2f].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_or_u: (offset) => [0xfe, 0x36].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_xor_u: (offset) => [0xfe, 0x3d].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_xchg_u: (offset) => [0xfe, 0x44].concat(uleb(1), uleb(offset >>> 0)),
    i32_atomic_rmw16_cmpxchg_u: (offset) => [0xfe, 0x4b].concat(uleb(1), uleb(offset >>> 0)),
    i64_atomic_rmw_cmpxchg: (offset) => [0xfe, 0x49].concat(uleb(3), uleb(offset >>> 0)),
    block: [0x02, 0x40],          // block（無回傳型別）
    if_void: [0x04, 0x40],        // if（無回傳型別）
    end: [0x0b],
    br: (l) => [0x0c].concat(uleb(l)),
    br_if: (l) => [0x0d].concat(uleb(l)),
    ret: [0x0f],
    unreachable: [0x00],
    // 串接用：funcref 表（table 0）
    table_get: [0x25, 0x00],
    ref_is_null: [0xd1],
    call_indirect: [0x11, 0x00, 0x00],   // type 0（() -> i32）、table 0；索引在堆疊頂
    call: (idx) => [0x10].concat(uleb(idx >>> 0)),   // 直接呼叫函式索引 idx
    drop: [0x1a],
    if_i32: [0x04, 0x7f],                // if（結果 i32）
    if_f64: [0x04, 0x7c],                // if（結果 f64，§2.149）
    if_i64: [0x04, 0x7e],                // if（結果 i64，§2.149）
    else: [0x05],
    i32_ge_u: [0x4f], i32_gt_s: [0x4a], i32_le_s: [0x4c],   // §2.208 fist64 exact gate
    // 通用指令（L-M2 以後）用到的運算
    i32_gt_u: [0x4b], i32_le_u: [0x4d], i32_ge_s: [0x4e],
    i32_clz: [0x67], i32_ctz: [0x68], i32_popcnt: [0x69],   // bsf／bsr／tzcnt／lzcnt（0 的 clz／ctz 都是 32，與直譯器相同）；popcnt §2.292 PF 奇偶（低位元組 popcount 偶數＝PF=1）
    i32_mul: [0x6c], i32_shr_s: [0x75], i32_shr_u: [0x76], i32_rotl: [0x77], i32_rotr: [0x78],
    i32_div_s: [0x6d], i32_div_u: [0x6e], i32_rem_s: [0x6f], i32_rem_u: [0x70],
    i32_load8_u: (offset) => [0x2d].concat(uleb(0), uleb(offset >>> 0)),
    i32_load8_s: (offset) => [0x2c].concat(uleb(0), uleb(offset >>> 0)),
    i32_load16_s: (offset) => [0x2e].concat(uleb(0), uleb(offset >>> 0)),
    i32_load16_u: (offset) => [0x2f].concat(uleb(0), uleb(offset >>> 0)),
    i32_store8: (offset) => [0x3a].concat(uleb(0), uleb(offset >>> 0)),
    i32_store16: (offset) => [0x3b].concat(uleb(0), uleb(offset >>> 0)),
    i64_const: (v) => [0x42].concat(sleb(v)),   // 只給 32 位元有號範圍內的常數
    i64_mul: [0x7e], i64_shr_u: [0x88], i64_ne: [0x52],
    i64_add: [0x7c], i64_or: [0x84], i64_shl: [0x86], i64_div_u: [0x80], i64_rem_u: [0x82], i64_le_u: [0x58],
    i64_div_s: [0x7f], i64_rem_s: [0x81], i64_eq: [0x51], i64_lt_s: [0x53], i64_gt_s: [0x55],   // idiv（HANDOFF 2.135）
    i64_sub: [0x7d], i64_and: [0x83], i64_clz: [0x79], i64_eqz: [0x50], i64_lt_u: [0x54], i64_gt_u: [0x56], i64_ge_u: [0x5a],   // x87 PC24 inline（§2.147）；i64_ge_u §2.270 補（sqrt64Emit §2.214 用到但漏加，含 fsqrt 區塊全編譯失敗 fallback 直譯）
    i64_extend_i32_s: [0xac], i64_extend_i32_u: [0xad], i32_wrap_i64: [0xa7],
    // comis／ucomis 用：浮點載入（align 提示 0，客體位址可未對齊）、比較、位元重釋、f32→f64 提升
    f32_load: (offset) => [0x2a].concat(uleb(0), uleb(offset >>> 0)),
    f64_load: (offset) => [0x2b].concat(uleb(0), uleb(offset >>> 0)),
    f64_eq: [0x61], f64_ne: [0x62], f64_lt: [0x63],
    f64_promote_f32: [0xbb], f32_reinterpret_i32: [0xbe], f64_reinterpret_i64: [0xbf],
    // x87 PC53 f64 inline（§2.149）：f64 算術／捨入／轉換、i64 載入儲存、f64 常數
    i64_load: (offset) => [0x29].concat(uleb(0), uleb(offset >>> 0)),
    i64_store: (offset) => [0x37].concat(uleb(0), uleb(offset >>> 0)),
    f64_const: (v) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, v, true); return [0x44].concat(Array.from(new Uint8Array(b.buffer))); },
    f64_abs: [0x99], f64_neg: [0x9a], f64_ceil: [0x9b], f64_floor: [0x9c],
    f64_trunc: [0x9d], f64_nearest: [0x9e], f64_sqrt: [0x9f],
    f64_add: [0xa0], f64_sub: [0xa1], f64_mul: [0xa2], f64_div: [0xa3],
    f64_gt: [0x64], f64_le: [0x65], f64_ge: [0x66],
    f32_demote_f64: [0xb6], i32_trunc_f64_s: [0xaa], i64_trunc_f64_s: [0xb0],
    f64_convert_i32_s: [0xb7], f64_convert_i64_s: [0xb9], i64_reinterpret_f64: [0xbd], i32_reinterpret_f32: [0xbc],   // §2.176 fild m64 inline
    i32_trunc_sat_f64_s: [0xfc, 0x02],   // §2.177 fscale gate：大值/NaN 不 trap、飽和後由 gate 擋下
    memory_copy: [0xfc, 0x0a, 0x00, 0x00],   // §2.240 byte-copy idiom（dst, src, n）
    memory_fill: [0xfc, 0x0b, 0x00],         // §2.240 byte-copy idiom dist=1（dst, byte, n）
  };

  // 參數化構造器 memoize：local 編號、offset、小常數高度重複，每次重新配置陣列＋concat
  // 是 JIT codegen（genMs）的主要成本之一（§2.98 量測）。回傳的陣列是共用的唯讀值：
  // 消費者（x86_jit 的 emit）只能讀、不可修改。快取上限 8192，滿了整批清空（i32_const
  // 的位址常數種類多，避免無界成長）。
  for (const k of Object.keys(op)) {
    if (typeof op[k] !== 'function') continue;
    const f = op[k], cache = new Map();
    op[k] = (a) => {
      let r = cache.get(a);
      if (r === undefined) {
        r = f(a);
        if (cache.size >= 8192) cache.clear();
        cache.set(a, r);
      }
      return r;
    };
  }

  // 組出完整模組：
  //   import env.mem（memory，min 頁數）；func 0: () -> i32，匯出名 "blk"；
  //   locals 先 nLocals 個 i32，之後 nLocalsF64 個 f64（comis 的運算元暫存）。
  // body 是函式本體（不含 locals 宣告與結尾的 end）。
  function buildBlockModule(opts) {
    const minPages = opts.minPages >>> 0;
    const nLocals = opts.nLocals >>> 0;
    const body = opts.body;

    // 型別 0：() -> i32（blk）；型別 1：(i32, i32) -> i32（env.esc 與 env.fault 共用）；
    // 型別 2：(i32, i32, i32) -> i32（guard：addr, need, sz -> addr，見下）
    const guard = opts.guard || null;
    const typeSec = section(0x01, guard
      ? [0x03, 0x60, 0x00, 0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x01, 0x7f]
      : [0x02, 0x60, 0x00, 0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f]);
    // 匯入：env.mem（記憶體）；若 opts.tableMin 有值，再匯入 env.tbl（funcref 表，串接用）；
    // 若 opts.escape，再匯入 env.esc（函式，索引 0；此時 blk 的函式索引是 1）
    // 共享記憶體（opts.shared）：限制旗標 0x03（有上限，且是 shared），上限 = 下限
    const imports = opts.shared
      ? [].concat(str('env'), str('mem'), [0x02, 0x03], uleb(minPages), uleb(minPages))
      : [].concat(str('env'), str('mem'), [0x02, 0x00], uleb(minPages));
    let nImports = 1;
    if (opts.tableMin !== undefined) {
      imports.push(...str('env'), ...str('tbl'), 0x01, 0x70, 0x00, ...uleb(opts.tableMin >>> 0));
      nImports++;
    }
    // 函式匯入（順序即函式索引）：0 ＝ env.fault（每個區塊都有；記憶體檢查失敗時回報位址與需求）；1 ＝ env.esc。
    // 有 guard 時 esc 一律匯入（即使本區塊沒有逃脫），讓 guard 的函式索引固定為 3，
    // x86_jit 在 emit 當下（還不知道本區塊有沒有逃脫）就能寫 call 3。
    imports.push(...str('env'), ...str('fault'), 0x00, ...uleb(1));
    nImports++;
    if (opts.escape || guard) {
      imports.push(...str('env'), ...str('esc'), 0x00, ...uleb(1));
      nImports++;
    }
    const importSec = section(0x02, uleb(nImports).concat(imports));
    const funcSec = section(0x03, guard ? [0x02, 0x00, 0x02] : [0x01, 0x00]);   // blk（型別 0）＋guard（型別 2）
    const blkIdx = (opts.escape || guard) ? 2 : 1;   // 函式匯入之後才是 blk；guard 緊接其後（索引 3）
    const exportSec = section(0x07, [0x01].concat(str('blk'), [0x00], uleb(blkIdx)));

    const nLocalsF64 = opts.nLocalsF64 >>> 0;
    const nLocalsI64 = opts.nLocalsI64 >>> 0;   // §2.147：x87 inline 的 i64 暫存（排在 i32 之後、f64 之前）
    const localGroups = [];
    if (nLocals > 0) localGroups.push(...uleb(nLocals), 0x7f);
    if (nLocalsI64 > 0) localGroups.push(...uleb(nLocalsI64), 0x7e);
    if (nLocalsF64 > 0) localGroups.push(...uleb(nLocalsF64), 0x7c);
    const nGroups = (nLocals > 0) + (nLocalsI64 > 0) + (nLocalsF64 > 0);
    const locals = [nGroups].concat(localGroups);
    // guard 函式本體（§2.101）：原本每個記憶體存取都 inline 一份約 55–75 bytes 的
    // 範圍＋頁權限檢查（nullGuard），占產出 wasm 的大宗、也是 emitMs 的大宗。抽成模組內
    // 函式後每處只剩 i32.const need／sz＋call（約 7 bytes）；檢查邏輯只寫一份。
    // 語意與舊 inline 版相同：addr < 4096 或 addr >= cacheAddr-2-sz（末位元組界線），
    // 或頁權限表（protAddr 起、每頁一 byte）對 need（1 讀／2 寫／3 讀寫）不符（含跨頁的
    // 末位元組頁），就 call env.fault(addr, need) 後 unreachable。範圍檢查合併成
    // (addr-4096) >=u (cacheAddr-2-sz-4096)：addr < 4096 時左邊回繞成大值，一次比完。
    let guardChunk = [];
    if (guard) {
      const PB = guard.protAddr | 0;
      const g = [0x01, 0x01, 0x7f];   // locals：1 個 i32（local 3＝bad 旗標；參數 0=addr、1=need、2=sz）
      const ge = (a) => { for (const b of a) g.push(b); };
      ge(op.local_get(0)); ge(op.i32_const(4096)); ge(op.i32_sub);
      ge(op.i32_const(((guard.cacheAddr | 0) - 2 - 4096) | 0)); ge(op.local_get(2)); ge(op.i32_sub);
      ge(op.i32_ge_u); ge(op.local_set(3));
      if (guard.pageProt) {
        ge(op.local_get(3)); ge(op.i32_eqz); ge(op.if_void); // v861 lazy prot read
        ge(op.local_get(0)); ge(op.i32_const(12)); ge(op.i32_shr_u); ge(op.i32_const(PB)); ge(op.i32_add);
        ge(op.i32_load8_u(0)); ge(op.local_get(1)); ge(op.i32_and); ge(op.local_get(1)); ge(op.i32_ne);
        ge(op.local_get(3)); ge(op.i32_or); ge(op.local_set(3));
        // 跨頁（sz > 1）再查末位元組所在頁
        ge(op.local_get(2)); ge(op.i32_const(1)); ge(op.i32_gt_u); ge(op.if_void);
        ge(op.local_get(0)); ge(op.local_get(2)); ge(op.i32_add); ge(op.i32_const(1)); ge(op.i32_sub);
        ge(op.i32_const(12)); ge(op.i32_shr_u); ge(op.i32_const(PB)); ge(op.i32_add);
        ge(op.i32_load8_u(0)); ge(op.local_get(1)); ge(op.i32_and); ge(op.local_get(1)); ge(op.i32_ne);
        ge(op.local_get(3)); ge(op.i32_or); ge(op.local_set(3));
        ge(op.end);
        ge(op.end); // v861 lazy prot read
      }
      ge(op.local_get(3));
      ge(op.if_void);
      ge(op.local_get(0)); ge(op.local_get(1)); ge(op.call(0)); ge(op.drop);   // env.fault(addr, need)
      ge(op.unreachable);
      ge(op.end);
      ge(op.local_get(0));
      g.push(0x0b);
      guardChunk = uleb(g.length).concat(g);
    }
    // body 可為 Uint8Array（x86_jit 的游標緩衝，§2.100）或一般陣列。只組小的前綴
    // （magic＋各 section＋code section 標頭＋locals），body 以 TypedArray.set 一次複製進
    // 最終緩衝；舊寫法 locals.concat／section／整體 concat／Uint8Array.from 把 body 在
    // JS number[] 裡複製四次。
    const codeLen = locals.length + body.length + 1;   // +1：結尾 end
    const codeLenEnc = uleb(codeLen);
    const nFuncs = guard ? 2 : 1;
    const codeSecBodyLen = 1 + codeLenEnc.length + codeLen + guardChunk.length;   // 函式數＋長度編碼＋code（＋guard）
    const prefix = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
      .concat(typeSec, importSec, funcSec, exportSec,
        [0x0a], uleb(codeSecBodyLen), [nFuncs], codeLenEnc, locals);
    const bytes = new Uint8Array(prefix.length + body.length + 1 + guardChunk.length);
    bytes.set(prefix, 0);
    bytes.set(body, prefix.length);
    bytes[prefix.length + body.length] = 0x0b;
    if (guardChunk.length) bytes.set(guardChunk, prefix.length + body.length + 1);
    return bytes;
  }

  // batch compile（§2.558）：把多個 buildBlockModule 產出的模組合併成單一多函數模組，
  // 省每模組固定成本（d554 量測：小模組約 0.23–0.26ms/份與大小近無關，<4K 占 modMs 58.7%；
  // 合成微測 Module+Instance+首呼合併約分開的 0.20–0.39）。前提：同 cpu session 的模組
  // header（type/import/func section）只差 body，guard chunk 亦同（cpu 級常數）。
  // body 內 call 目標全固定（fault 0／esc 1／guard 3／call_indirect type0 table0），
  // 故宣告順序 blk0(type0)、guard(type2，若有)、blk1..blkN-1(type0) 可讓所有 body
  // 位元組原封不動：函數索引 fault0/esc1/blk0=2/guard=3/blk_i=3+i（無 guard 時
  // blk_i=匯入函數數+i，body 不直接 call blk 本身）。export 改名 blk0..blkN-1。
  // header/guard 不一致、section 形狀非 buildBlockModule 固定形狀一律 throw，
  // 呼叫端 fallback 逐一編譯；tcache 仍逐複合存 bytes，合併只在 Module/Instance 層。
  function mergeBlockModules(bytesList) {
    if (!bytesList || bytesList.length === 0) throw new Error('mergeBlockModules: empty list');
    const readUleb = (b, p, end) => {
      let v = 0, s = 0;
      for (;;) {
        if (p >= end) throw new Error('mergeBlockModules: truncated uleb');
        const x = b[p++];
        v += (x & 0x7f) * Math.pow(2, s);
        if ((x & 0x80) === 0) break;
        s += 7;
        if (s > 28) throw new Error('mergeBlockModules: uleb too long');
      }
      return [v, p];
    };
    const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    const parse = (bytes) => {
      const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
      if (b.length < 8 || b[0] !== 0x00 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d)
        throw new Error('mergeBlockModules: bad magic');
      const secs = {};
      let p = 8, lastId = 0;
      while (p < b.length) {
        const id = b[p++];
        if (id <= lastId || (id !== 1 && id !== 2 && id !== 3 && id !== 7 && id !== 10))
          throw new Error('mergeBlockModules: unexpected section ' + id);
        lastId = id;
        let size; [size, p] = readUleb(b, p, b.length);
        if (p + size > b.length) throw new Error('mergeBlockModules: section overrun');
        secs[id] = b.subarray(p, p + size);
        p += size;
      }
      if (!secs[1] || !secs[2] || !secs[3] || !secs[7] || !secs[10])
        throw new Error('mergeBlockModules: missing section');
      // func section：[0]（無 guard）或 [0,2]（blk+guard）
      let q = 0, nFuncs; [nFuncs, q] = readUleb(secs[3], q, secs[3].length);
      const types = [];
      for (let i = 0; i < nFuncs; i++) { let t; [t, q] = readUleb(secs[3], q, secs[3].length); types.push(t); }
      if (q !== secs[3].length || !(types.length === 1 && types[0] === 0) &&
          !(types.length === 2 && types[0] === 0 && types[1] === 2))
        throw new Error('mergeBlockModules: unexpected func section');
      const guard = types.length === 2;
      // import section：數匯入函數（kind 0），其餘 kind 只跳過描述
      q = 0; let nImports; [nImports, q] = readUleb(secs[2], q, secs[2].length);
      let nFuncImports = 0;
      for (let i = 0; i < nImports; i++) {
        for (let k = 0; k < 2; k++) { let len; [len, q] = readUleb(secs[2], q, secs[2].length); q += len; }
        if (q >= secs[2].length) throw new Error('mergeBlockModules: truncated import');
        const kind = secs[2][q++];
        if (kind === 0) { let t; [t, q] = readUleb(secs[2], q, secs[2].length); nFuncImports++; }
        else if (kind === 1) { q++; let f; [f, q] = readUleb(secs[2], q, secs[2].length); let m; [m, q] = readUleb(secs[2], q, secs[2].length); if (f & 1) { let x; [x, q] = readUleb(secs[2], q, secs[2].length); } }
        else if (kind === 2) { let f; [f, q] = readUleb(secs[2], q, secs[2].length); let m; [m, q] = readUleb(secs[2], q, secs[2].length); if (f & 1) { let x; [x, q] = readUleb(secs[2], q, secs[2].length); } }
        else if (kind === 3) { q += 2; }
        else throw new Error('mergeBlockModules: bad import kind ' + kind);
        if (q > secs[2].length) throw new Error('mergeBlockModules: import overrun');
      }
      if (q !== secs[2].length) throw new Error('mergeBlockModules: import trailing bytes');
      // export section：恰一個 blk 函數匯出，索引＝匯入函數數
      q = 0; let nExports; [nExports, q] = readUleb(secs[7], q, secs[7].length);
      let nameLen; [nameLen, q] = readUleb(secs[7], q, secs[7].length);
      const name = String.fromCharCode(...secs[7].subarray(q, q + nameLen)); q += nameLen;
      const expKind = secs[7][q++];
      let expIdx; [expIdx, q] = readUleb(secs[7], q, secs[7].length);
      if (nExports !== 1 || name !== 'blk' || expKind !== 0 || expIdx !== nFuncImports || q !== secs[7].length)
        throw new Error('mergeBlockModules: unexpected export section');
      if (guard && nFuncImports !== 2) throw new Error('mergeBlockModules: guard without fault+esc imports');
      // code section：函數數須與 func section 一致，chunk（含 size 前綴）原封保留
      q = 0; let nCode; [nCode, q] = readUleb(secs[10], q, secs[10].length);
      if (nCode !== nFuncs) throw new Error('mergeBlockModules: code/func count mismatch');
      const chunks = [];
      for (let i = 0; i < nCode; i++) {
        const start = q; let size; [size, q] = readUleb(secs[10], q, secs[10].length);
        if (q + size > secs[10].length) throw new Error('mergeBlockModules: code overrun');
        chunks.push(secs[10].subarray(start, q + size));
        q += size;
      }
      if (q !== secs[10].length) throw new Error('mergeBlockModules: code trailing bytes');
      return { typeSec: secs[1], importSec: secs[2], guard, nFuncImports, blk: chunks[0], guardChunk: guard ? chunks[1] : null };
    };
    const parts = bytesList.map(parse);
    const head = parts[0];
    for (const pt of parts) {
      if (!eq(pt.typeSec, head.typeSec) || !eq(pt.importSec, head.importSec) || pt.guard !== head.guard ||
          (head.guard && !eq(pt.guardChunk, head.guardChunk)))
        throw new Error('mergeBlockModules: header mismatch');
    }
    const n = parts.length;
    const funcTypes = [0];
    if (head.guard) funcTypes.push(2);
    for (let i = 1; i < n; i++) funcTypes.push(0);
    const funcSec = section(0x03, uleb(funcTypes.length).concat(funcTypes));
    const blkIndex = (i) => head.guard ? (i === 0 ? 2 : 3 + i) : head.nFuncImports + i;
    let exportBody = uleb(n);
    for (let i = 0; i < n; i++) exportBody = exportBody.concat(str('blk' + i), [0x00], uleb(blkIndex(i)));
    const exportSec = section(0x07, exportBody);
    const codeChunks = [parts[0].blk];
    if (head.guard) codeChunks.push(head.guardChunk);
    for (let i = 1; i < n; i++) codeChunks.push(parts[i].blk);
    let codeBodyLen = uleb(codeChunks.length).length;
    for (const c of codeChunks) codeBodyLen += c.length;
    const prefix = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
      .concat(section(0x01, Array.from(head.typeSec)), section(0x02, Array.from(head.importSec)),
        funcSec, exportSec, [0x0a], uleb(codeBodyLen), uleb(codeChunks.length));
    const out = new Uint8Array(prefix.length + codeChunks.reduce((s, c) => s + c.length, 0));
    out.set(prefix, 0);
    let off = prefix.length;
    for (const c of codeChunks) { out.set(c, off); off += c.length; }
    return out;
  }

  return { uleb, sleb, op, buildBlockModule, mergeBlockModules };
}));
