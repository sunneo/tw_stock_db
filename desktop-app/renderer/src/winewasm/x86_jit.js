// 複合區塊 → WebAssembly 函式（B2）。
//
// 一個進入點（eip）對應一個 wasm 函式。從進入點出發，沿著靜態可達的基本區塊（jcc／jmp 的目標與 fall-through、
// call 的目標與返回點）合成同一個函式，最多 MAX_CBLOCKS 個區塊；超過的目標視為「區域外」。
//
// 形狀：
//   進入：8 個暫存器與 4 個旗標從狀態區讀進 wasm 區域變數；CUR = 進入點。
//   block（離開）
//     loop（分派）：對每個內部區塊 `if (CUR == start) { 本體 ; 設定 CUR ; br 回 loop }`。
//       區塊內的跳躍（jcc／jmp／call／ret／間接 call）只是改 CUR 再回 loop：不寫回狀態、不做 wasm 呼叫。
//       CUR 不是內部區塊的起點 → 離開 loop，RES = CUR，離開 block。
//   寫回：暫存器與旗標寫回狀態區。
//   離開點：若是系統呼叫（S[12] ≠ 0）直接回傳 RES，讓分派器去處理中斷；否則用 B3 的返回快取（dynChain）
//     查 RES：命中就 call_indirect 到對應的複合函式，未命中或太深才回分派器。
//
// 返回與遞迴：call 把返回位址壓進客體堆疊、改 CUR；ret 從堆疊讀出位址、改 CUR。返回點若也在本複合函式內，
// 就直接在 loop 裡接續（fib 的整段遞迴因此都不離開 wasm 函式）；返回點不在本函式內，才離開，交給 B3 返回表。
// 間接 call（FF /2）的目標是動態的：同樣先在 loop 裡比對，比對不到就離開。
//
// 旗標活性分析：先在指令圖上做反向資料流（離開點與不確定的目標視為「所有旗標都活」），每個算術指令只計算
// 之後真的會被讀到（或離開時需要）的旗標。通用指令（kind='gx'）一律算出四個旗標，活性只用來決定「讀」。
//
// 通用指令（L-M2）：運算元可以是暫存器、8 位元暫存器（低／高位元組）、記憶體（base+index*scale+disp）、立即數。
// 不翻譯的（丟出 translate 錯誤，整個進入點改由直譯執行）：8 位元移位、div／idiv、hlt、xchg 以外的 8 位元 mul。
//
// 限制（照實寫）：
//   - 客體記憶體只用 wasm 線性記憶體的邊界檢查（越界會 trap），沒有直譯器那種 checkAddr 檢查。
//   - 不處理自我修改碼：解碼快取與翻譯結果都不會失效。
//   - 同步 WebAssembly.Module 在瀏覽器主執行緒有大小限制；node 測試用同步版本，正式接到瀏覽器要改成 WebAssembly.compile。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wasm_emit.js'), require('./x86_subset.js'), factory);
  } else {
    root.WineX86Jit = factory(root.WineWasmEmit, root.WineX86Subset, factory);
  }
}(typeof self !== 'undefined' ? self : this, function (E, X, self) {
  'use strict';
  const op = E.op;

  // 旗標位元（活性分析用）
  const FZ = 1, FS = 2, FC = 4, FO = 8, FP = 16, FALL = 31;
  // 區域變數編號：0..7 是 EAX..EDI，8..11 是 ZF SF CF OF，之後是暫存。
  const ZF = 8, SF = 9, CF = 10, OF = 11;
  const A = 12, B = 13, R = 14, TK = 15, NEXT = 16, EA = 17, CUR = 18, RES = 19, FL = 20;   // FL：燃料（非共享記憶體時放在區域變數）
  const T1 = 21, T2 = 22;   // 通用指令的暫存（值、高位元）
  const PFL = 23;           // 奇偶旗標 PF（狀態區 slot 18）
  const PFT = 24;           // PF 計算專用的暫存（不與 T1 共用：T1 可能正裝著要寫回的結果）
  const X0 = 25;   // SSE 來源 lane 快照（X0..X3）；dst 快照借用 A、B、R、T1
  const NLOCALS = 51;   // i32 locals 個數（29..49 為 x87 inline 暫存，§2.147/§2.149；50=NG inline guard 位址，§2.242）
  const F0 = 58, F1 = 59;   // f64 locals（i32 51 個＋i64 7 個之後；comis 的兩個運算元、x87 PC53 暫存 F2..F5=60..63）
  const ESP = 4;
  const MAX_CBLOCKS = 48;   // §2.136：32 時 Storm PKWARE 解壓迴圈頭（2c54a）被擠出複合區塊，每圈回分派；96 時進遊戲後每個新入口重複收集、翻譯大量重疊區塊（Diablo II D3D 四組配對 48 比 96 快 22～59%，進遊戲不變慢）
  const MAX_CINSTR = 4096;   // 一個複合區塊最多的指令數（超過的區塊視為區域外）
  const CHAIN_LIMIT = 200;
  const nowMs = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

  // 條件讀取哪些旗標（jcc 的 cc）
  function condFlags(cc) {
    switch (cc) {
      case -1: case -2: case -5: return 0;
      case -3: case -4: return FZ;   // loopne/loope read ZF; loop reads no flags   // jecxz 讀 ECX，不讀旗標
      case 0: case 1: return FO;
      case 2: case 3: return FC;
      case 4: case 5: return FZ;
      case 6: case 7: return FC | FZ;
      case 8: case 9: return FS;
      case 10: case 11: return FP;
      case 12: case 13: return FS | FO;
      case 14: case 15: return FZ | FS | FO;
      default: throw new Error('translate: bad cc ' + cc);
    }
  }

  // 通用指令讀寫哪些旗標（活性分析用）
  function gxFlagUse(ins) {
    switch (ins.k) {
      case 'alu': return { reads: (ins.alu === 'adc' || ins.alu === 'sbb') ? FC : 0, writes: FALL };
      case 'incdec': return { reads: 0, writes: FZ | FS | FO | FP };
      case 'shift': {
        if (ins.kind === 'rcl' || ins.kind === 'rcr') return { reads: FC | FO, writes: FC | FO };   // 連 CF 一起旋轉（翻譯時交給直譯器）
        const rot = ins.kind === 'rol' || ins.kind === 'ror';
        const w = rot ? (FC | FO) : FALL;
        if (ins.cnt.cl) return { reads: w, writes: w };   // 次數可能是 0：旗標保持原樣，所以也算「讀」
        if ((ins.cnt.imm & 31) === 0) return { reads: 0, writes: 0 };
        return { reads: 0, writes: w };
      }
      case 'shd':
        // 次數是 CL 時可能為 0：旗標保持原樣，所以也算「讀」（與 shift 相同的道理）
        if (ins.cnt.cl) return { reads: FALL, writes: FALL };
        if ((ins.cnt.imm & 31) === 0) return { reads: 0, writes: 0 };
        return { reads: 0, writes: FALL };
      case 'unary': return { reads: 0, writes: ins.kind === 'neg' ? FALL : 0 };
      case 'muldiv': return { reads: 0, writes: (ins.kind === 'mul' || ins.kind === 'imul1') ? FALL : 0 };
      case 'imul': return { reads: 0, writes: FALL };
      case 'setcc': case 'cmov': return { reads: condFlags(ins.cc), writes: 0 };
      case 'bt': return { reads: 0, writes: FC };                   // 只寫 CF（bts／btr／btc 也只寫 CF）
      case 'sse':   // comis／ucomis 寫 ZF、PF、CF 並清 SF、OF；其餘 SSE 保守讀全部旗標（可能逃脫）
        if (!ins.map && (ins.b2 === 0x2e || ins.b2 === 0x2f)) return { reads: 0, writes: FALL };
        return { reads: FALL, writes: 0 };
      case 'xadd': case 'cmpxchg': case 'cmpxchg8b': return { reads: 0, writes: FALL };   // 等同 add／cmp 的全部旗標
      case 'pushf': return { reads: FALL, writes: 0 };   // 讀全部旗標（PF 也要是最新的）
      case 'xlat': return { reads: 0, writes: 0 };   // §2.175 AL=[EBX+AL]，不碰旗標
      case 'lahf': return { reads: FS | FZ | FP | FC, writes: 0 };   // §2.175 AH←SF ZF PF CF
      case 'sahf': return { reads: 0, writes: FS | FZ | FP | FC };   // §2.175 SF ZF PF CF←AH（OF 不動）
      case 'popf': return { reads: 0, writes: FALL };    // 寫 CF、PF、ZF、SF、OF（DF 不是旗標位元）
      case 'flag':   // clc／stc 寫 CF；cmc 讀寫 CF；cld／std 只改 DF（不是旗標位元）
        if (ins.which === 'cmc') return { reads: FC, writes: FC };
        if (ins.which === 'clc' || ins.which === 'stc') return { reads: 0, writes: FC };
        return { reads: 0, writes: 0 };
      // 不讀旗標的通用指令（翻譯後不碰旗標）；其餘未知種類保守地讀全部旗標（可能逃脫給直譯器）
      // bsf／bsr（來源為 0 時只寫 ZF；否則寫 ZF、SF、CF、OF、PF）；tzcnt／lzcnt 寫全部旗標
      case 'bitscan': return ins.cnt ? { reads: 0, writes: FALL } : { reads: 0, writes: FZ };
      case 'bswap': case 'cdq': case 'cwde': case 'cpuid':
      case 'enter': case 'lea': case 'leave': case 'movseg': case 'movx': case 'movx16': case 'mov':
      case 'pop': case 'push': case 'rdtsc': case 'xchg':
        return { reads: 0, writes: 0 };
      default: return { reads: FALL, writes: 0 };
    }
  }

  // 區塊的靜態後繼（進入點的候選）。call 的返回點也收進來，讓 ret 能在本函式內接續。
  function successorsOf(sc) {
    const last = sc.instrs[sc.instrs.length - 1];
    switch (sc.end) {
      case 'jcc': return last.cc === -1 ? [last.target] : [last.target, sc.fall];
      case 'call': return [last.target, sc.fall];
      case 'calli': case 'jmpi': case 'limit': return [sc.fall];
      default: return [];   // ret、int、hlt
    }
  }

  // 從進入點收集內部區塊（BFS，進入點在最前）。非進入點的區塊若解碼失敗就排除（視為區域外）。
  // 指令的文字描述（給逃脫登記與黑名單檢討）：opcode、子種類、運算元大小、16 位元前綴、各運算元的形式（暫存器／記憶體／立即數、段覆寫）
  function describeIns(ins) {
    const opd = (x) => {
      if (!x) return '-';
      if (x.k === 'm') return 'm' + (x.gs ? '(gs)' : x.fs ? '(fs)' : '');
      return x.k;
    };
    const parts = [ins.op + (ins.k ? '.' + ins.k : '')];
    if (ins.size !== undefined) parts.push('size' + ins.size);
    if (ins.o16) parts.push('o16');
    if (ins.alu) parts.push(ins.alu);
    if (ins.kind) parts.push(ins.kind);
    if (ins.op === 'x87') parts.push('b=' + (ins.b || 0).toString(16) + ' reg=' + ins.reg + ' sti=' + ins.sti + (ins.mem ? ' mem' : ''));
    if (ins.k === 'sse') parts.push((ins.pfx ? ins.pfx + ' ' : '') + '0f' + ins.b2.toString(16));
    if (ins.dst) parts.push('dst=' + opd(ins.dst));
    if (ins.src) parts.push('src=' + opd(ins.src));
    if (ins.mem) parts.push('mem' + (ins.mem.gs ? '(gs)' : ins.mem.fs ? '(fs)' : ''));
    if (ins.a) parts.push('a=' + opd(ins.a));
    if (ins.b) parts.push('b=' + opd(ins.b));
    return parts.join(' ');
  }

  // §2.406 pgo 間接 guard 熱目標判定（collect 擴收與 translate guard 共用）：
  // profile 站 total>=10 且首目標 >=90% 才算熱；profile 只是佈局提示，
  // guard 未命中完整 side-exit，正確性不依賴預測。
  function indTop(profile, eip) {
    const pr = profile && profile.get(eip);
    if (!pr || pr.total < 10) return null;
    let top = -1, topN = 0;
    for (const [t, n] of pr.targets) if (n > topN) { topN = n; top = t >>> 0; }
    return topN >= 0.9 * pr.total ? { top, total: pr.total } : null;
  }

  // §2.459 collect scanCache：scanBlock 結果（sc＋instrs）跨 collect 共享。
  // sc/instrs 在 x86_jit.js 內無任何改寫（審計 sc.*=／instrs 變異皆 0），ins 本就經
  // dcache 共享。命中先整段位元組比對 [start,fall)，取代逐指令 decodeAt 的 Map 查＋
  // SMC 比對；不符刪除並走原 scanBlock（decodeAt 自行觸發 SMC evict，語意不變）。
  // knob cpu.scanCacheOff 供 A/B（sampler SAMPLER_SCAN_CACHE_OFF=1）；容量比照 dcache。
  function scanCached(cpu, e) {
    // §2.463 collectMs 分拆（analysis-only，cpu.scanTiming opt-in、預設關零行為差）：
    // scanHitMs=命中 byte 比對、scanMissMs=miss 全 scan；collectMs-scan 合計＝BFS/queue/successors/extWhy，
    // 決定 tcache 快路徑（跳 BFS、仍付 scan）收益上限。sampler SAMPLER_SCAN_TIMING=1。
    const _st = cpu.scanTiming && cpu.stats ? nowMs() : 0;
    if (cpu.scanCacheOff) { const _r = X.scanBlock((a) => cpu.decodeAt(a), e); if (_st) cpu.stats.scanMissMs = (cpu.stats.scanMissMs || 0) + (nowMs() - _st); return _r; }
    let cache = cpu.scanCache;
    if (!cache) cache = cpu.scanCache = new Map();
    const hit = cache.get(e);
    if (hit) {
      const raw = hit.raw, mem = cpu.mem8;
      let same = true;
      // word-wise 比對（裝置微測 len21/32/12：dvWord 46.8/69.2/42.8 vs byte 91.1/164.1/78.8 ms/2M，約省半）；
      // rawDv 存入時預建，無 dv/rawDv（測試 fake cpu）走 byte。
      if (hit.rawDv && cpu.dv) { const dv = cpu.dv, rdv = hit.rawDv; let i = 0;
        for (; i + 4 <= raw.length; i += 4) if (dv.getUint32(e + i, true) !== rdv.getUint32(i, true)) { same = false; break; }
        if (same) for (; i < raw.length; i++) if (mem[e + i] !== raw[i]) { same = false; break; }
      } else for (let i = 0; i < raw.length; i++) if (mem[e + i] !== raw[i]) { same = false; break; }
      if (same) { if (cpu.stats) cpu.stats.scanCacheHits = (cpu.stats.scanCacheHits || 0) + 1; if (_st) cpu.stats.scanHitMs = (cpu.stats.scanHitMs || 0) + (nowMs() - _st); return hit.sc; }
      cache.delete(e);
    }
    if (cpu.stats) cpu.stats.scanCacheMisses = (cpu.stats.scanCacheMisses || 0) + 1;
    if (_st) cpu._inScanStats = 1;   // scan miss sizing: decodeAt dcache hit/miss/smc split (analysis-only, scanTiming opt-in)
    let sc;
    try { sc = X.scanBlock((a) => cpu.decodeAt(a), e); } finally { if (_st) cpu._inScanStats = 0; }
    if (_st) { cpu.stats.scanInstrs = (cpu.stats.scanInstrs || 0) + sc.instrs.length; cpu.stats.scanBytes = (cpu.stats.scanBytes || 0) + Math.max(0, (sc.fall >>> 0) - (e >>> 0)); }
    const len = (sc.fall >>> 0) - (e >>> 0);
    if (len > 0 && len <= 4096) {
      if (cache.size >= 65536) cache.clear();
      const raw = cpu.mem8.slice(e, e + len);
      // §2.466 per-block hash 快取：存入時對 raw 算雙 hash，tcacheKey 命中 scanCache
      // 的區塊只 mix bh1/bh2 跳逐 byte 迴圈（d544collb tcacheKeyMs 131.3/5001 複合）。
      let bh1 = 0x811c9dc5, bh2 = 0x9e3779b9;
      for (let i = 0; i < raw.length; i++) { const v = raw[i];
        bh1 = Math.imul(bh1 ^ v, 0x01000193); bh2 = Math.imul(bh2 ^ v, 0x85ebca6b); bh2 ^= bh2 >>> 13; }
      sc._bh1 = bh1; sc._bh2 = bh2; sc._bhA = e >>> 0; sc._bhB = (e >>> 0) + len;   // §2.551 bh 掛 sc：tcacheKey 免 scanCache Map 查（key 值不變）
      cache.set(e, { sc, raw, rawDv: new DataView(raw.buffer, raw.byteOffset, raw.byteLength), bh1, bh2, bhA: e >>> 0, bhB: (e >>> 0) + len });
    }
    if (_st) cpu.stats.scanMissMs = (cpu.stats.scanMissMs || 0) + (nowMs() - _st);
    return sc;
  }

  const _collectQueue = [];   // §2.552 collect queue 物件池：collect 單一呼叫點（5664）、scanCached 不編譯故不可重入，每次開頭 reset
  function collect(cpu, entry) {
    const blocks = new Map();
    // §2.390 collect 排除原因表（analysis-only）：熱邊目標不在複合時，分辨 CapBlocks（MAX_CBLOCKS=96）/
    // CapInstr（MAX_CINSTR=4096）/Accel/Smc/Decode，供 declineCondGuardExternal 分桶；零 codegen 行為差。
    const _je = ',' + (cpu.jitEnable || '') + ',';   // §2.552 免 split：padded includes 與 split(',').includes 語意等價
    const extWhy = _je.includes(',superblock,') ? new Map() : null; blocks.extWhy = extWhy;   // §2.465 extWhy 僅 superblock 分桶用，關時不建 Map（零 codegen 差）
    const queue = _collectQueue; queue.length = 0; queue.push(entry); let qi = 0;
    const _ct = cpu.scanTiming && cpu.stats ? cpu.stats : null;   // collect 非 scan 份額 sizing（analysis-only，scanTiming 開才計）
    const _accelMap = cpu.accel ? cpu.accel.map : null, _smcPages = cpu.smcPages || null;   // §2.552 hoist：collect 期間 accel/smcPages 不變（scanCached 只 decode）
    const _maxCb = cpu.maxCblocks == null ? MAX_CBLOCKS : cpu.maxCblocks;
    const pushSucc = (s) => { if (blocks.has(s)) return;
      if (_accelMap && _accelMap.has(s)) { if (extWhy && !extWhy.has(s)) extWhy.set(s, 'Accel'); return; }
      if (_smcPages && _smcPages.has((s >>> 0) >>> 12)) { if (extWhy && !extWhy.has(s)) extWhy.set(s, 'Smc'); return; }
      if (_ct) _ct.collectPush = (_ct.collectPush || 0) + 1; queue.push(s); };   // §2.465 successors inline（被攔截/SMC 進入點不併入複合區塊）   // §2.464 queue.shift() O(n) 搬移改 index 指標（順序/語意不變，collectMs BFS 份額削減）
    let ninstr = 0;
    while (qi < queue.length) {
      const e = queue[qi++];
      if (blocks.has(e)) { if (_ct) _ct.collectDup = (_ct.collectDup || 0) + 1; continue; }
      // §2.431 collect 上限 tune knob（預設 96 byte-identical；guard External CapBlocks Q517/D1626 回收評估）
      if (blocks.size >= _maxCb) { for (const q of [e, ...queue.slice(qi)]) if (extWhy && !blocks.has(q) && !extWhy.has(q)) extWhy.set(q, 'CapBlocks'); break; }
      let sc;
      try { sc = scanCached(cpu, e); }
      catch (err) { if (e === entry) throw err; if (extWhy) extWhy.set(e, 'Decode'); continue; }
      if (blocks.size > 0 && ninstr + sc.instrs.length > MAX_CINSTR) { if (_ct) _ct.collectCapInstr = (_ct.collectCapInstr || 0) + 1; if (extWhy) extWhy.set(e, 'CapInstr'); continue; }   // 位元組／指令上限：超過就視為區域外
      ninstr += sc.instrs.length;
      blocks.set(e, sc);
      { const li = sc.instrs[sc.instrs.length - 1];   // §2.465 successorsOf 陣列 inline，BFS 序/tcache key 不變
        if (sc.end === 'jcc') { pushSucc(li.target); if (li.cc !== -1) pushSucc(sc.fall); }
        else if (sc.end === 'call') { pushSucc(li.target); pushSucc(sc.fall); }
        else if (sc.end === 'calli' || sc.end === 'jmpi' || sc.end === 'limit') pushSucc(sc.fall); }
    }
    // §2.305 blocklto external on-demand collect（jitEnable=blocklto，預設關＝
    // 原 BFS byte-identical）：§2.304 後 decline 最大頭是 External+ChainExternal
    // （WinQuake 2275／Diablo 2980）——callee 或其 CFG 臂被 MAX_CBLOCKS=96／
    // MAX_CINSTR BFS 廣度擠出複合，inline 無從下手。collect 階段（tcache key
    // 含區塊集合、SMC ranges 涵蓋新增區塊，translate 內 collect 會漏 hash
    // callee bytes 故不可）第二階段：種子＝複合內缺席的 call target（優先）
    // 與缺席的 jcc/limit 後繼（補 chainExternal 臂）；每種子先有界 probe
    // 整包 CFG（<=12 區塊／<=64 指令，jcc 雙臂＋limit fall＋call target，
    // call fall 先跟、超限改不跟＝leaf-exit 仍可 inline inner），probe 完整
    // 才整包併入（每複合新增 <=8 區塊／<=64 指令、probe 掃描總量 <=160
    // 區塊 bound compile 成本）；accel/SMC/decode 失敗種子照 BFS 規則排除。
    // budget 初版 24/192 實測併入量過大（WinQuake extBlocks 24086、複合
    // 指令近倍增、compileMs 上升且 tiered defer 判定被推高），收緊為 8/64
    // 讓 call 種子優先 claim、succ 只用剩餘。
    // 新增區塊是一般分派入口，語意與 BFS 上限較大時相同；codegen 未變、
    // 區塊集合入 tcache key，不 bump TCACHE_VERSION（同 §2.286 tiered 理由）。
    if (_je.includes(',blocklto,')) {
      const ctr = cpu.stats ? ((cpu.stats.jitBfs || (cpu.stats.jitBfs = {})).blocklto
        || (cpu.stats.jitBfs.blocklto = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
      const bump = (k, n) => { if (ctr) ctr[k] = (ctr[k] || 0) + (n || 1); };
      const seeds = [], seedSeen = new Set();
      const addSeed = (addr, kind) => { if (!blocks.has(addr) && !seedSeen.has(addr)) { seedSeen.add(addr); seeds.push([addr, kind]); } };
      for (const sc of blocks.values()) if (sc.end === 'call') addSeed(sc.instrs[sc.instrs.length - 1].target, 'call');
      for (const sc of blocks.values()) {
        const last = sc.instrs[sc.instrs.length - 1];
        if (sc.end === 'jcc') { addSeed(last.target, 'succ'); if (last.cc !== -1) addSeed(sc.fall, 'succ'); }
        else if (sc.end === 'limit') addSeed(sc.fall, 'succ');
      }
      let addedBlocks = 0, addedInstr = 0, probed = 0;
      // §2.308 ext budget tune knob（cpu.ltoExtBlocks/ltoExtInstrs，sampler
      // SAMPLER_LTO_EXT_BLOCKS/_INSTRS；預設 8/64＝§2.305 收緊值 byte-identical，
      // knob 入 tcache key 故 A/B 不串味）：§2.307 extDeclineBudget
      // WinQuake 5276／Diablo 6513 為最大 decline 類，放寬與否以同溫度
      // 交替 A/B 的 compileMs vs 秒數/覆蓋定案，不憑靜態覆蓋翻預設。
      // §2.309 probe cap tune knob（cpu.ltoProbeBlocks/ltoProbeInstrs/
      // ltoProbeScan，sampler SAMPLER_LTO_PROBE_BLOCKS/_INSTRS/_SCAN；
      // 預設 12/64/160＝§2.305 值 byte-identical，knob 入 tcache key）：
      // §2.308 budget 加倍 inlined 比例不升、瓶頸轉 per-seed probe cap
      // （extDeclineBig 4.3-4.8k）；probe 單放會被 cumulative budget
      // 8/64 擋（probe 區塊上限本就寬於 budget），故 A/B 以 probe＋
      // budget 同步加倍對照，counters 分辨 decline 轉移去向。
      const probe = (seed, followCallFall) => {
        const got = new Map(); let instr = 0; const q = [seed]; let qi = 0;   // §2.464 同上
        while (qi < q.length) {
          const e = q[qi++];
          if (blocks.has(e) || got.has(e)) continue;
          if (cpu.accel && cpu.accel.map.has(e)) return 'extDeclineAccel';
          if (cpu.smcPages && cpu.smcPages.has((e >>> 0) >>> 12)) return 'extDeclineSmc';
          if (++probed > (cpu.ltoProbeScan == null ? 160 : cpu.ltoProbeScan)) return 'extDeclineProbeBudget';
          let sc;
          try { sc = scanCached(cpu, e); }
          catch (err) { return 'extDeclineDecode'; }
          got.set(e, sc); instr += sc.instrs.length;
          if (got.size > (cpu.ltoProbeBlocks == null ? 12 : cpu.ltoProbeBlocks)
            || instr > (cpu.ltoProbeInstrs == null ? 64 : cpu.ltoProbeInstrs)) return 'extDeclineBig';
          const last = sc.instrs[sc.instrs.length - 1];
          let succ = [];
          if (sc.end === 'jcc') succ = last.cc === -1 ? [last.target] : [last.target, sc.fall];
          else if (sc.end === 'call') succ = followCallFall ? [last.target, sc.fall] : [last.target];
          else if (sc.end === 'limit') succ = [sc.fall];
          for (const s of succ) if (!blocks.has(s) && !got.has(s)) q.push(s);
        }
        return { got, instr };
      };
      // §2.312 partial collect root（decline 審計批次二，External 上界 851）：
      // 整包 probe/budget decline 時只併 root 單區塊，條件臂/jmp 後繼不在
      // 複合走 §2.311 side-exit 回分派，root 本身 inline 不再 declineExternal。
      // 約束：root 非 accel/SMC、decode 成功、root 指令 <= probeInstrs 上限
      // （單區塊大 callee 不藉 partial 繞 cap）、且併入量仍受 ext budget
      // （budget=0 不併）；ProbeBudget（scan 耗盡）不 partial 免繞 scan 上限。
      // knob cpu.ltoPartialCollect=0 回舊 all-or-nothing 供 A/B，入 tcache key。
      const tryPartial = (seed, kind, reason) => {
        if (cpu.ltoPartialCollect === 0 || reason === 'extDeclineProbeBudget') return false;
        if (cpu.accel && cpu.accel.map.has(seed)) return false;
        if (cpu.smcPages && cpu.smcPages.has((seed >>> 0) >>> 12)) return false;
        let sc;
        bump('extPartialScans');   // §2.319 partial 重掃 root 計數（probe 已掃過，量化重複掃描）
        try { sc = scanCached(cpu, seed); }
        catch (err) { return false; }
        const n = sc.instrs.length;
        if (n > (cpu.ltoProbeInstrs == null ? 64 : cpu.ltoProbeInstrs)) return false;
        if (addedBlocks + 1 > (cpu.ltoExtBlocks == null ? 8 : cpu.ltoExtBlocks)
          || addedInstr + n > (cpu.ltoExtInstrs == null ? 64 : cpu.ltoExtInstrs)) return false;
        blocks.set(seed, sc);
        addedBlocks += 1; addedInstr += n;
        bump('extPartialCollected'); bump('extPartialFrom' + reason.slice(10));
        bump(kind === 'call' ? 'extPartialCall' : 'extPartialSucc');
        bump('extBlocks', 1); bump('extInstrs', n);
        return true;
      };
      // §2.313 partial claim 順序（§2.312 extDeclineBudget 反升
      // 5758/5911→7718/7847：partial root 先到先 claim 排擠後面整包
      // 種子，整包能開 cond 臂/chain、partial root 只能 side-exit，
      // 同 budget 整包價值高）。四段 claim：call-whole → call-partial
      // → succ-whole → succ-partial（whole>partial，但 call>succ 優先
      // 不變——succ 整包不搶 call root，VM budget=1 案暴露此序）。
      // knob cpu.ltoPartialDefer=0 回 §2.312 立即 claim 供 A/B，入
      // tcache key，TCACHE v39。counters extPartialDeferred/Claimed/
      // Declined/Covered（Covered＝延後期間已被整包帶入）。
      // ProbeBudget（scan 耗盡）停後續 probe，已排隊 partial 照 claim。
      const deferPartial = cpu.ltoPartialDefer !== 0;
      let probeBudgetHit = false;
      const runSeeds = (kindWanted) => {
        const deferred = [];
        const claimPartial = (seed, kind, reason) => {
          if (deferPartial) { deferred.push([seed, kind, reason]); bump('extPartialDeferred'); }
          else tryPartial(seed, kind, reason);
        };
        for (const [seed, kind] of seeds) {
          if (kind !== kindWanted || probeBudgetHit) continue;
          if (blocks.has(seed)) continue;   // 已被先前種子整包帶入
          // §2.319 seed hits 分桶＋門檻 knob（cpu.ltoSeedHitsMin，sampler
          // SAMPLER_LTO_SEED_HITS；預設 0＝原行為、extSeeds 不變，knob 入
          // tcache key）：§2.316/§2.318 證成本在 collect/probe 掃描側，
          // 先量種子 hits 分布（call/succ×0/1-9/10-49/50-499/500+）與
          // extProbedBlocks 總掃描量，再 A/B 門檻是否省 compileMs 而不傷覆蓋。
          const seedHits = (cpu.hits && cpu.hits.get(seed)) || 0;
          bump('extSeedHits_' + kind + '_' + (seedHits === 0 ? '0' : seedHits < 10 ? '1to9' : seedHits < 50 ? '10to49' : seedHits < 500 ? '50to499' : '500plus'));
          if (cpu.ltoSeedHitsMin > 0 && seedHits < cpu.ltoSeedHitsMin) { bump('extSeedHitsSkip'); bump('extSeedHitsSkip_' + kind); continue; }
          bump('extSeeds');
          let r = probe(seed, true);
          if (r === 'extDeclineBig') { const r2 = probe(seed, false); if (typeof r2 !== 'string') { r = r2; bump('extLeafProbe'); } }
          if (typeof r === 'string') { bump(r); if (r === 'extDeclineProbeBudget') { probeBudgetHit = true; break; } claimPartial(seed, kind, r); continue; }
          if (addedBlocks + r.got.size > (cpu.ltoExtBlocks == null ? 8 : cpu.ltoExtBlocks)
            || addedInstr + r.instr > (cpu.ltoExtInstrs == null ? 64 : cpu.ltoExtInstrs)) { bump('extDeclineBudget'); claimPartial(seed, kind, 'extDeclineBudget'); continue; }
          for (const [be, sc] of r.got) blocks.set(be, sc);
          addedBlocks += r.got.size; addedInstr += r.instr;
          bump(kind === 'call' ? 'extCallCollected' : 'extSuccCollected');
          bump('extBlocks', r.got.size); bump('extInstrs', r.instr);
        }
        for (const [seed, kind, reason] of deferred) {
          if (blocks.has(seed)) { bump('extPartialDeferredCovered'); continue; }
          if (tryPartial(seed, kind, reason)) bump('extPartialDeferredClaimed');
          else bump('extPartialDeferredDeclined');
        }
      };
      runSeeds('call');
      runSeeds('succ');
      bump('extProbedBlocks', probed);   // §2.319 probe 總掃描區塊數（collect 成本分母）
    }
    // §2.406 pgo 間接 guard collect 擴收（jitEnable=pgo＋cpu.indirectProfile，
    // cpu.indGuard=0 關；無 profile 零行為差）：§2.404/§2.405 量測熱目標從不在
    // 複合內（hotIn=0）、call hotOut 目標 entry 2-4 指令占 78%、end=ret 76%，
    // guard 無落點。種子＝複合內 calli/jmpi 的熱目標（indTop），依樣本降序；
    // 每種子有界 probe 整包 CFG（<=12 區塊/<=64 指令、scan<=160），整包併入
    // 受每複合 <=8 區塊/<=64 指令預算（比照 blocklto ext）；整包不下改 partial
    // root（<=48 指令，guard inline 上限）side-exit 其餘邊。accel/SMC/decode
    // 排除同 BFS。新增區塊是一般分派入口、入 tcache key；guard 目標選擇另入
    // key（見 tcacheKey），TCACHE v43。
    if ((cpu.jitEnable || '').split(',').includes('pgo') && cpu.indirectProfile && cpu.indGuard !== 0) {
      const indRootMax = cpu.indRootMax == null ? 48 : cpu.indRootMax;   // §2.411 partial root/guard Size 同步上限 knob（預設 48 零行為差）
      const indCollectMaxInstr = cpu.indCollectMaxInstr == null ? 64 : cpu.indCollectMaxInstr;   // §2.451 每複合 collect 總指令預算 knob（預設 64 零行為差；單包 probe 上限不變）
      const indCollectMaxBlocks = cpu.indCollectMaxBlocks == null ? 8 : cpu.indCollectMaxBlocks;   // §2.453 每複合 collect 區塊上限 knob（預設 8 零行為差；§2.452 early 擋 98% 為此上限）
      const ctr = cpu.stats ? ((cpu.stats.jitBfs || (cpu.stats.jitBfs = {})).pgo
        || (cpu.stats.jitBfs.pgo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
      const bump = (k, n) => { if (ctr) ctr[k] = (ctr[k] || 0) + (n || 1); };
      const seeds = [], seedSeen = new Set();
      for (const sc of blocks.values()) {
        if (sc.end !== 'calli' && sc.end !== 'jmpi') continue;
        const hot = indTop(cpu.indirectProfile, sc.instrs[sc.instrs.length - 1].eip);
        if (hot && !blocks.has(hot.top) && !seedSeen.has(hot.top)) { seedSeen.add(hot.top); seeds.push(hot); }
      }
      seeds.sort((a, b) => b.total - a.total);
      let addedBlocks = 0, addedInstr = 0, probed = 0;
      for (const { top: seed, total: seedTotal } of seeds) {
        if (blocks.has(seed)) continue;
        if (addedBlocks >= indCollectMaxBlocks || addedInstr >= indCollectMaxInstr) { bump('indCollectDeclineBudget'); bump('indDeclineBudget_early'); bump('indDeclineBudget_earlySamples', seedTotal); const eb = addedBlocks >= indCollectMaxBlocks, ei = addedInstr >= indCollectMaxInstr; const ek = eb && ei ? 'earlyBoth' : eb ? 'earlyBlocks' : 'earlyInstr'; bump('indDeclineBudget_' + ek); bump('indDeclineBudget_' + ek + 'Samples', seedTotal); continue; }   // §2.452 early 擋成因分拆（analysis-only：blocks 上限 8 vs instr 預算，決定是否試 addedBlocks 放寬）
        if ((cpu.accel && cpu.accel.map.has(seed)) || (!cpu.indSmcCollect && cpu.smcPages && cpu.smcPages.has(seed >>> 12))) { bump('indCollectDeclineExcluded'); const xk = (cpu.accel && cpu.accel.map.has(seed)) ? 'Accel' : 'Smc'; bump('indDeclineExcludedSeed_' + xk); bump('indDeclineExcludedSeed_' + xk + 'Samples', seedTotal); continue; }   // §2.455 cpu.indSmcCollect=1 放行 SMC seed（coverPages 涵蓋 collect 區塊、入口 validateBlock 全 hash＋evict，§2.159 條件；accel 排除保留；預設關零行為差）
        const got = new Map(); let instr = 0, bad = null; const q = [seed]; let qi = 0;   // §2.464 同上
        while (qi < q.length && !bad) {
          const e = q[qi++];
          if (blocks.has(e) || got.has(e)) continue;
          if ((cpu.accel && cpu.accel.map.has(e)) || (!cpu.indSmcCollect && cpu.smcPages && cpu.smcPages.has((e >>> 0) >>> 12))) { bad = 'Excluded'; break; }   // §2.455 後繼 SMC 區塊同 seed 放行條件
          if (++probed > 160) { bad = 'ProbeBudget'; break; }
          let sc;
          try { sc = scanCached(cpu, e); } catch (err) { bad = 'Decode'; break; }
          got.set(e, sc); instr += sc.instrs.length;
          if (got.size > 12 || instr > 64) { bad = 'Big'; break; }
          { const li = sc.instrs[sc.instrs.length - 1];   // §2.465 同上 inline
            if ((sc.end === 'jcc' || sc.end === 'call') && !blocks.has(li.target) && !got.has(li.target)) q.push(li.target);
            if ((sc.end === 'call' || sc.end === 'calli' || sc.end === 'jmpi' || sc.end === 'limit' || (sc.end === 'jcc' && li.cc !== -1)) && !blocks.has(sc.fall) && !got.has(sc.fall)) q.push(sc.fall); }
        }
        if (!bad && addedBlocks + got.size <= indCollectMaxBlocks && addedInstr + instr <= indCollectMaxInstr) {
          for (const [be, sc] of got) blocks.set(be, sc);
          addedBlocks += got.size; addedInstr += instr;
          bump('indCollected'); bump('indCollectedBlocks', got.size); bump('indCollectedInstrs', instr); if (cpu.indSmcCollect && cpu.smcPages && cpu.smcPages.has(seed >>> 12)) { bump('indCollectedSmcSeed'); bump('indCollectedSmcSeedSamples', seedTotal); }   // §2.455 SMC seed 回收量
          continue;
        }
        // partial root：整包不下/超預算時只收 root，guard 仍可 inline、其餘邊 side-exit
        const root = got.get(seed);
        if (bad !== 'ProbeBudget' && root && root.instrs.length <= indRootMax
            && addedBlocks + 1 <= indCollectMaxBlocks && addedInstr + root.instrs.length <= indCollectMaxInstr) {
          blocks.set(seed, root);
          addedBlocks += 1; addedInstr += root.instrs.length;
          bump('indCollectedPartial'); bump('indCollectedBlocks', 1); bump('indCollectedInstrs', root.instrs.length); if (cpu.indSmcCollect && cpu.smcPages && cpu.smcPages.has(seed >>> 12)) { bump('indCollectedSmcSeed'); bump('indCollectedSmcSeedSamples', seedTotal); }   // §2.455 SMC seed partial 回收量
        } else {
          // §2.410 decline root 大小分桶（analysis-only）：le48=大小可收但預算擋、
          // 49to64=partial root 與 guard Size 上限同步放寬到 64 才有用、gt64=不值得。
          const why = bad || 'Budget';
          bump('indCollectDecline' + why);
          const rs = root ? root.instrs.length : -1;
          const rb = rs < 0 ? 'noroot' : rs <= 48 ? 'root_le48' : rs <= 64 ? 'root_49to64' : rs <= 96 ? 'root_65to96' : 'root_gt96';
          bump('indDecline' + why + '_' + rb);
          bump('indDecline' + why + '_' + rb + 'Samples', seedTotal);
        }
      }
      bump('indProbedBlocks', probed);
    }
    return blocks;
  }

  // 條件（x86 編號 0..15）→ 0/1 放在堆疊上。與 X.condJS 一致。
  function condEmit(emit, cc) {
    if (cc === -2) { emit(op.local_get(1)); emit(op.i32_eqz); return; }
    if (cc <= -3) {   // loopne/loope/loop: ECX-- first, then ECX!=0 (and ZF for -3/-4)
      emit(op.local_get(1)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(1));
      emit(op.local_get(1)); emit(op.i32_eqz); emit(op.i32_eqz);
      if (cc !== -5) { emit(op.local_get(ZF)); if (cc === -3) emit(op.i32_eqz); emit(op.i32_and); }
      return;
    }   // jecxz：ECX（區域變數 1）＝0
    const Zg = () => emit(op.local_get(ZF)), Sg = () => emit(op.local_get(SF));
    const Cg = () => emit(op.local_get(CF)), Og = () => emit(op.local_get(OF));
    const SxO = () => { Sg(); Og(); emit(op.i32_xor); };
    switch (cc) {
      case 0: Og(); return;
      case 1: Og(); emit(op.i32_eqz); return;
      case 2: Cg(); return;
      case 3: Cg(); emit(op.i32_eqz); return;
      case 4: Zg(); return;
      case 5: Zg(); emit(op.i32_eqz); return;
      case 6: Cg(); Zg(); emit(op.i32_or); return;
      case 7: Cg(); Zg(); emit(op.i32_or); emit(op.i32_eqz); return;
      case 8: Sg(); return;
      case 9: Sg(); emit(op.i32_eqz); return;
      case 10: emit(op.local_get(PFL)); return;                 // jp
      case 11: emit(op.local_get(PFL)); emit(op.i32_eqz); return;   // jnp
      case 12: SxO(); return;
      case 13: SxO(); emit(op.i32_eqz); return;
      case 14: SxO(); Zg(); emit(op.i32_or); return;
      case 15: SxO(); Zg(); emit(op.i32_or); emit(op.i32_eqz); return;
      default: throw new Error('translate: bad cc ' + cc);
    }
  }

  // 最近一次 translate 是否「沒有非堆疊的記憶體寫入」：這種區塊越界時可以在直譯器從頭重跑，取得精確的 eip 與 si_addr
  let lastReexec = false;
  function translate(blocks, entry, o) {
    const tm = o.timing || null;   // genMs 分段（§2.101）：setup＝閉包定義，live＝節點圖＋活性，emit＝其餘 codegen
    const tTr0 = tm ? nowMs() : 0;
    // body 用預配置 Uint8Array＋寫入游標（§2.100）：原本 number[] 逐位元組 push，
    // 之後 buildBlockModule 又 concat 複製數次；一輪啟動產出約 41MB wasm，JS 陣列複製是 genMs 大項。
    // emit 逐元素寫入游標（微基準：buf.set(一般陣列) 反而比迴圈慢，V8 對 plain array
    // 的 set 走慢路徑）；容量不足時倍增（攤提 O(1)）。
    let buf = new Uint8Array(8192), blen = 0;
    let memWrite = false;
    // §2.288 regpromo EA CSE 快取鍵（jitEnable=regpromo，預設關）：addrEmit 同形狀
    // （base/index/scale/disp/seg）重算時改 local_get(EA)。失效條件在 emit 攔截：
    // 任一 guest 暫存器（local 0..7）或 EA 本身被 local_set/local_tee 寫入即失效
    // （xadd [ebx],ebx 這類來源寫回後重算 EA 的語意因此不變）；emitSafe/emitBody
    // 每條客體指令邊界重置，不跨指令、不跨控制流。eaCacheKey 只在 regpromo 開時設定。
    let eaCacheKey = null;   // §2.296 {key,base,index,at}：失效只看 base/index/EA 被寫（無關暫存器寫入不失效，跨指令命中前提）
    let eaArmed = false;   // §2.288 只在預期重算 EA 的 RMW 指令內 arm（emitSafe 依 ins.k 判定），一般 mem 存取不付 local.tee 成本（q350b1 eaComputed 53937 vs eaCse 902 靜態比 60:1）
    let eaCross = false;   // §2.296 regpromo tune：跨指令 EA CSE（emitBody 依 selfLoop 設定；self-loop 排除——迴圈第二圈 EA local 是上一圈末端 tee 的值，早期 hit 會用到錯形狀）
    let eaInstrSeq = 0;
    const emit = (arr) => {
      if (eaCacheKey !== null && arr.length === 2 && (arr[0] === 0x21 || arr[0] === 0x22) && (arr[1] === EA || arr[1] === eaCacheKey.base || arr[1] === eaCacheKey.index)) eaCacheKey = null;
      const n = arr.length;
      if (blen + n > buf.length) {
        let cap = buf.length * 2;
        while (cap < blen + n) cap *= 2;
        const nb = new Uint8Array(cap);
        nb.set(buf.subarray(0, blen));
        buf = nb;
      }
      for (let i = 0; i < n; i++) buf[blen++] = arr[i];
    };
    let hasEsc = false;   // 本區塊是否含有直譯器逃脫（escape）：有的話模組要匯入 env.esc，且不能從進入點重跑
    const countInstr = !!o.countInstr;
    const recMark = o.recMark ? (eip) => { emit(op.i32_const(eip | 0)); emit(op.i32_const(0x5245434b)); emit(op.drop); emit(op.drop); } : null;   // 插入式錄製（wine-native/jit_rec.js）：區塊起點標記，只在錄製時產生
    const x87Inline = o.x87Inline !== false;   // §2.148 量測開關：false 時 x87 全走 escape（inline on/off A/B）
    const x87Pc53 = o.x87Pc53 !== false;       // §2.149 量測開關：false 時 PC53 arith 走 escape（A/B）
    const x87Pc64As53 = o.x87Pc64As53 === true;   // §2.204 量測開關（預設關）：PC64 arith 以 f64 路徑 inline（53 位元捨入，非 80 位元精確；WinQuake cw=0x33f PC64 全 escape 的 A/B）
    const x87Disable = o.x87Disable || '';
    const jitDisable = o.jitDisable || '';   // §2.192 bisect：str175/misc175/x87new/strall 逗號分隔，命中群組 throw 走 escape（選單雜訊 A/B）
    const jitOff = (g) => jitDisable.split(',').includes(g);
    // §2.284 BFS 骨架開關（使用者 2026-12-20 定調）：新概念一律 jitEnable 逗號分隔、預設全關；
    // 關閉時不跑分析、不改 codegen（byte-identical，差分測試驗證）；開啟時骨架階段只做
    // analysis-only counters（o.bfsStats，命中/decline/機會量），不改產出 bytes，tune 階段
    // 才逐項把 counters 換成真 codegen 並以秒數 A/B 驗收後翻預設。概念清單見 JIT_BFS。
    const jitEnable = o.jitEnable || '';
    const jitOn = (g) => jitEnable.split(',').includes(g);
    const lazyPf = jitOn('lazyflags');
    // §2.379 lazyflags Z 融合（jitEnable=lazyflags，預設關 byte-identical）：producer
    // need=FZ、緊接 je/jne、且 Z 在 jcc 後不再活（deadPast，§2.376 兩場景 99.97%/100%）
    // 時跳過 ZF 物化（producer need 清 FZ），jcc 直接看結果 local R（cc4 eqz、cc5 非零
    // truthiness，TK 消費者 select/br_if/if/eqz 皆可）。ZF local 保持舊值，屬既有
    // need-gating 死旗標不變量（deadPast 保證覆寫前不讀、離開點 FALL 活性保護）。
    // producer 逃脫（emitSafe catch）清 pending，jcc 回讀 ZF（直譯器已物化）。
    let zFusedPending = false;
    const condEmitZ = (cc) => {
      const fused = zFusedPending && (cc === 4 || cc === 5);
      zFusedPending = false;
      if (fused) { emit(op.local_get(R)); if (cc === 4) emit(op.i32_eqz); return; }
      condEmit(emit, cc);
    };
    const regPromo = jitOn('regpromo');   // §2.288 regpromo 功能本體：EA CSE（預設關 byte-identical；RMW 指令 load/store 同形狀 EA 只算一次存 EA local，guard 見 eaCacheKey 失效規則，nullGuard 每次存取照跑不省）   // §2.285 lazyflags 功能本體：PF 延遲物化（預設關 byte-identical；開時 pfEmit 只存 snapshot，讀取點/離開/escape 才物化）     // §2.149 bisect 開關：逗號分隔群組 conv/fcom53/maskpath/fld64/dcfcom   // 量測用：計數 JIT 內執行的指令（見 emit 迴圈）
    const escRecs = o.escRecs || [];   // 逃脫登記：{eip, desc, reason}，由工廠併入 cpu.escInfo
    const PP = o.pageProt !== false;
    // 記憶體守衛（§2.101）：檢查本體抽到模組內的 guard 函式（wasm_emit buildBlockModule
    // 的 opts.guard，函式索引固定 3），這裡只推 need／sz 再 call。進來時位址在堆疊頂，
    // 出去時仍是位址；失敗時 guard 呼叫 env.fault(addr, need) 後 unreachable，
    // 與舊 inline 版（每處約 55–75 bytes）語意相同。
    // §2.242 inline guard：§2.101 把檢查抽成 call 3 省 code size，但量測顯示 V8 不 inline
    // 該呼叫（8M 次存取 call 版 58-61ms、inline 版 24.5-25.4ms、無 guard 6.4-7.0ms），
    // 每存取多付約 4.2ns。改回 inline 並特化 sz/need 常數：末位元組頁只在跨頁時查
    // （舊 guard sz>1 一律查），need=1/2 用 eqz。語意與 guard 函式逐項相同（範圍界線
    // cacheAddr-2-sz、首頁權限、跨頁末頁權限、失敗 env.fault(addr,need)+unreachable）；
    // 位址先存專用 local NG（不借 EA/T1，呼叫點可能有活值）。jitDisable=inlineguard
    // 走舊 call 3 路徑 A/B（字串已入 tcache key）。guard 函式仍由 buildBlockModule 發射。
    const NG = 50;
    const nullGuard = (sz = 4, need = 1) => {
      if (jitOff('inlineguard')) { emit(op.i32_const(need)); emit(op.i32_const(sz)); emit(op.call(3)); return; }
      const PB = o.protAddr | 0;
      // op.guard_merge：本指令屬於已整段檢查過的群組 → MG（local FPATH，整數段內沒人用）成立就整個跳過；不成立照原樣逐條檢查（例外仍落在原指令）
      if (mgMember) { emit(op.local_set(NG)); emit(op.local_get(FPATH)); emit(op.i32_eqz); emit(op.if_void); emit(op.local_get(NG)); }
      const needBad = () => {   // 堆疊頂是 prot byte → bad 布林
        if (need === 3) { emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_const(3)); emit(op.i32_ne); }
        else { emit(op.i32_const(need)); emit(op.i32_and); emit(op.i32_eqz); }
      };
      const protBad = (off) => {
        emit(op.local_get(NG)); if (off) { emit(op.i32_const(off)); emit(op.i32_add); }
        emit(op.i32_const(12)); emit(op.i32_shr_u); emit(op.i32_const(PB)); emit(op.i32_add);
        emit(op.i32_load8_u(0)); needBad();
      };
      nullBad(PB, sz, need, needBad, protBad, true); // v861 always lazy: wild addr faults with exact si_addr
      emit(op.if_void);
      emit(op.local_get(NG)); emit(op.i32_const(need)); emit(op.call(0)); emit(op.drop); emit(op.unreachable);
      emit(op.end);
      if (mgMember) emit(op.end);
      emit(op.local_get(NG));
    };
    // 堆疊頂的客體位址收進 NG，推出「不可存取」布林（不 trap）。nullGuard 與 x87 區段閘門共用。
    // lazy：位址超界就不讀 prot 表（整段預檢用；超界位址的頁號可能超出表尾而讓 wasm 自己 trap）
    const nullBad = (PB, sz, need, needBad, protBad, lazy) => {
      emit(op.local_set(NG));
      emit(op.local_get(NG)); emit(op.i32_const(4096)); emit(op.i32_sub);
      emit(op.i32_const(((o.cacheAddr | 0) - 2 - 4096 - sz) | 0)); emit(op.i32_ge_u);
      if (PP) {
        if (lazy) { emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); protBad(0); } else { protBad(0); emit(op.i32_or); }
        if (sz > 1) {
          emit(op.local_get(NG)); emit(op.i32_const(0xfff)); emit(op.i32_and);
          emit(op.i32_const(4096 - sz)); emit(op.i32_gt_u);
          emit(op.if_i32); protBad(sz - 1); emit(op.else); emit(op.i32_const(0)); emit(op.end);
          emit(op.i32_or);
        }
        if (lazy) emit(op.end);
      }
    };
    const guardBad = (sz, need, lazy) => {
      const PB = o.protAddr | 0;
      const needBad = () => {
        if (need === 3) { emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_const(3)); emit(op.i32_ne); }
        else { emit(op.i32_const(need)); emit(op.i32_and); emit(op.i32_eqz); }
      };
      const protBad = (off) => {
        emit(op.local_get(NG)); if (off) { emit(op.i32_const(off)); emit(op.i32_add); }
        emit(op.i32_const(12)); emit(op.i32_shr_u); emit(op.i32_const(PB)); emit(op.i32_add);
        emit(op.i32_load8_u(0)); needBad();
      };
      nullBad(PB, sz, need, needBad, protBad, lazy);
    };
    // op.guard_merge：同一直線段裡的多次存取，合併成每個基底暫存器一次範圍檢查。
    // 只認白名單指令（load／store／push／pop／movi／movrr／gx mov／movx），其他一律結束該段；任一個範圍檢查用的暫存器被改寫就結束。
    // 查表（[基底+索引]，例如調色盤／亮度表）：其中一個暫存器在段內已由零擴充的位元組載入設定（值 0..255，之後只寫低位元組），
    // 存取一定落在另一個暫存器起的 256+長度-1 個位元組內，一次檢查整張表。
    const mergeOn = !jitOff('guardmerge') && !jitOff('inlineguard') && (!o.opt || o.opt.enabled('op.guard_merge'));
    const mergeTable = mergeOn && !jitOff('guardmergeidx');
    let mgMember = false, mgRun = null;
    const MG_SPAN = 256, MG_MIN = 3, MG_RANGES = 4;
    // 回傳 {acc: null|{base,index,disp,sz,need}, wr: 被寫的暫存器|-1, esp, byteZx: 寫入值確定 0..255, low8: 只寫最低位元組}；不認得的指令回 null
    const mgInfo = (ins) => {
      const mem = (m) => m && m.k === 'm' && !m.gs && !m.fs && m.base >= 0 && (m.index < 0 || (mergeTable && (m.scale | 0) === 1));
      const acc = (m, sz, need) => ({ base: m.base, index: m.index < 0 ? -1 : m.index, disp: m.disp | 0, sz, need });
      switch (ins.op) {
        case 'load': return { acc: { base: ins.base, index: -1, disp: 0, sz: 4, need: 1 }, wr: ins.d };
        case 'store': return { acc: { base: ins.base, index: -1, disp: 0, sz: 4, need: 2 }, wr: -1 };
        case 'push': return { acc: { base: 4, index: -1, disp: -4, sz: 4, need: 2 }, wr: -1, esp: -4 };
        case 'pop': return { acc: null, wr: ins.d, esp: 4 };
        case 'movi': case 'movrr': return { acc: null, wr: ins.d };
        case 'gx': break;
        default: return null;
      }
      if (ins.k === 'movx') {
        const m = ins.src, wr = ins.d, byteZx = !ins.signed;   // k='movx' 只有位元組來源（16 位元來源是 movx16）
        if (m && m.k === 'm') return mem(m) && ins.size !== 16 ? { acc: acc(m, 1, 1), wr, byteZx } : null;
        return { acc: null, wr };
      }
      if (ins.k !== 'mov' || ins.size === 16) return null;
      const d = ins.dst, src = ins.src, sz = ins.size === 8 ? 1 : 4;
      if (d.k === 'm') return mem(d) && src.k !== 'm' ? { acc: acc(d, sz, 2), wr: -1 } : null;
      const wr = d.k === 'r' ? d.r : d.k === 'r8' ? d.r & 3 : -2;
      if (wr === -2) return null;
      const low8 = d.k === 'r8' && d.r < 4;
      if (src.k === 'm') return mem(src) ? { acc: acc(src, sz, 1), wr, low8 } : null;
      return { acc: null, wr, low8 };
    };
    const mgPlan = (instrs, p, end) => {
      const first = mgInfo(instrs[p]);
      if (!first || !first.acc) return null;
      const members = new Set(), ranges = new Map(), bytes = new Set(), written = new Set();   // ranges: 暫存器 -> {lo, hi, need}；bytes: 值確定 0..255 的暫存器；written: 段內改寫過的暫存器（預檢在段頭讀值，不能拿它們當範圍基底）
      let esp = 0;
      for (let q = p; q < end; q++) {
        const f = mgInfo(instrs[q]);
        if (!f) break;
        const a = f.acc;
        if (a) {
          let reg = a.base, width = a.sz;
          if (a.index >= 0) {
            reg = bytes.has(a.index) ? a.base : bytes.has(a.base) ? a.index : -1;
            width = a.sz + 255;
          }
          if (reg >= 0 && !(a.index >= 0 && (reg === 4 || bytes.has(reg)))) {
            const at = (reg === 4 ? esp : 0) + a.disp, r = ranges.get(reg);
            const lo = r ? Math.min(r.lo, at) : at, hi = r ? Math.max(r.hi, at + width) : at + width;
            if (hi - lo > (a.index >= 0 ? 2 * MG_SPAN : MG_SPAN) && !(r && r.hi - r.lo >= hi - lo)) break;
            if (!r && (ranges.size >= MG_RANGES || written.has(reg))) break;
            ranges.set(reg, { lo, hi, need: (r ? r.need : 0) | a.need }); members.add(q);
          } else if (a.index >= 0) break;
        }
        if (f.esp) esp += f.esp;
        if (f.wr >= 0) {
          written.add(f.wr);
          if (f.byteZx) bytes.add(f.wr); else if (!(f.low8 && bytes.has(f.wr))) bytes.delete(f.wr);
          if (ranges.has(f.wr)) break;   // pop／push 只以位移追蹤 esp；直接改寫範圍用的暫存器（含 pop esp）就停
        }
      }
      return members.size >= MG_MIN && members.size >= 2 * ranges.size ? { ranges, members, start: p, last: Math.max(...members) } : null;
    };
    // 在每條指令翻譯前呼叫：需要時開一段（吐整段預檢），並標記本指令是否是段內成員
    const mgStep = (instrs, q, end) => {
      mgMember = false;
      if (!mergeOn) return;
      if (mgRun && (mgRun.instrs !== instrs || q < mgRun.plan.start || q > mgRun.plan.last)) mgRun = null;
      if (!mgRun) {
        const plan = mgPlan(instrs, q, end);
        if (!plan) return;
        mgRun = { instrs, plan };
        let n = 0;
        for (const [reg, r] of plan.ranges) {
          emit(op.local_get(reg)); if (r.lo) { emit(op.i32_const(r.lo)); emit(op.i32_add); }
          guardBad(r.hi - r.lo, r.need, true);
          if (n++) emit(op.i32_or);
        }
        emit(op.i32_eqz); emit(op.local_set(FPATH));
        if (o.stats) { o.stats.guardMerge = (o.stats.guardMerge || 0) + 1; o.stats.guardMerged = (o.stats.guardMerged || 0) + plan.members.size; }
        if (o.opt) o.opt.hit('op.guard_merge', 1, 0);
      }
      mgMember = mgRun.plan.members.has(q);
    };
    const S = o.stateAddr;
    const chain = !!o.chain;
    const DEPTH = S + 52;   // 狀態區 slot 13：串接深度
    const FUEL = S + 56;    // 狀態區 slot 14：燃料／停止旗標（與 x86_subset.js 的 FUEL_SLOT 相同）
    const shared = !!o.shared;

    // 燃料：每次回邊扣 1；扣完（≤0）或被要求停止，就把 resume 寫進 RES 並跳出到分派器。
    // 狀態全部在區域變數裡，離開前會寫回，所以分派器拿到的是完整、可續跑的狀態。
    // brDepth：在 if 本體裡要跳到 block 的深度。共享記憶體用原子的 rmw.sub（停止值不會被覆蓋）。
    const fuelCheck = (resume, brDepth) => {
      if (shared) {
        emit(op.i32_const(FUEL)); emit(op.i32_const(1)); emit(op.i32_atomic_rmw_sub(0));   // 回傳舊值
        emit(op.i32_const(2)); emit(op.i32_lt_s);                                          // 舊值 < 2 ⇔ 新值 < 1（即 ≤ 0）
      } else {
        // 非共享：燃料在區域變數 FL 裡扣（沒有其他執行緒會寫它），離開時才寫回狀態區
        emit(op.local_get(FL)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FL));
        emit(op.local_get(FL)); emit(op.i32_const(1)); emit(op.i32_lt_s);   // 新值 < 1
      }
      emit(op.if_void);
      resume();
      emit(op.br(brDepth));
      emit(op.end);
    };
    // 讀燃料（給 epilogue 判斷是否要停）
    const loadFuel = () => { emit(op.i32_const(FUEL)); emit(shared ? op.i32_atomic_load(0) : op.i32_load(0)); };


    let dispDepth = 0;   // §2.241 二元分派樹深度（emitBlock 設定；copy idiom 的 br 深度要加它）
    // §2.240 byte-copy idiom recompile：自我跳躍區塊恰為
    //   mov r8,[SRC]; inc SRC; mov [DST],r8; inc DST; dec dword [CB+disp]; jne head
    // （LZ77/PKWARE 解壓的 match copy 形狀，Storm loading 段 exec 第一名）時，
    // 入口先做範圍/頁權限/重疊檢查，成立就一次 bulk copy（memory.copy／dist=1 用
    // memory.fill／0<dist<n 用 pattern doubling，語意與逐 byte 前向複製相同），
    // 不成立（n 太小/為 0、範圍越界、頁權限不符、count cell 落在 src/dst 區間）
    // 就落回原本的逐 byte 自我跳躍迴圈，fault 語意不變。jitDisable=copyidiom 可關（A/B）。
    const matchCopyLoop = (sc, eip) => {
      const I = sc.instrs;
      if (I.length !== 6 || sc.end !== 'jcc') return null;
      const a = I[0], b = I[1], c = I[2], d = I[3], e2 = I[4], f = I[5];
      const plainM = (m) => m && m.k === 'm' && m.index === -1 && !m.gs && !m.fs;
      if (!(a.op === 'gx' && a.k === 'mov' && a.size === 8 && a.dst.k === 'r8' && plainM(a.src) && a.src.disp === 0)) return null;
      const SRC = a.src.base; if (SRC < 0) return null;
      if (!(b.op === 'incdec' && b.d === SRC && b.delta === 1)) return null;
      if (!(c.op === 'gx' && c.k === 'mov' && c.size === 8 && plainM(c.dst) && c.dst.disp === 0 && c.src.k === 'r8' && c.src.r === a.dst.r)) return null;
      const DST = c.dst.base; if (DST < 0 || DST === SRC) return null;
      if (!(d.op === 'incdec' && d.d === DST && d.delta === 1)) return null;
      if (!(e2.op === 'gx' && e2.k === 'incdec' && e2.size === 32 && e2.delta === -1 && plainM(e2.dst))) return null;
      const CB = e2.dst.base; if (CB < 0 || CB === SRC || CB === DST) return null;
      const R8 = a.dst.r, RR = R8 & 3;
      if (RR === SRC || RR === DST || RR === CB) return null;
      if (!(f.op === 'jcc' && f.cc === 5 && f.target === eip)) return null;
      return { SRC, DST, CB, disp: e2.dst.disp | 0, R8, RR, fall: sc.fall };
    };
    const emitCopyIdiom = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // NEXT = count cell 位址，A = n，T2 = ok
      lg(m.CB); if (m.disp) { k32(m.disp); emit(op.i32_add); } ls(NEXT);
      k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(NEXT, 4096, op.i32_ge_u); cmpOk(NEXT, LIM - 4, op.i32_le_u);   // count cell 先驗範圍才載入（wild 位址走原迴圈 fault 語意）
      k32(0); ls(A);
      lg(T2); emit(op.if_void); lg(NEXT); emit(op.i32_load(0)); ls(A); emit(op.end);
      // n 門檻短路（§2.240 量測：declines 218k 多為短 match，檢查成本不能全付）：n<4 直接走原迴圈
      lg(T2); lg(A); k32(4); emit(op.i32_ge_u); emit(op.i32_and); lg(A); k32(0x100000); emit(op.i32_le_u); emit(op.i32_and); emit(op.if_void);
      cmpOk(m.SRC, 4096, op.i32_ge_u); cmpOk(m.DST, 4096, op.i32_ge_u);
      for (const baseReg of [m.SRC, m.DST]) {                              // EA = base+n（不回繞、<= LIM）
        lg(baseReg); lg(A); emit(op.i32_add); ls(EA);
        lg(EA); lg(baseReg); emit(op.i32_ge_u); andOk();
        cmpOk(EA, LIM, op.i32_le_u);
        lg(NEXT); k32(4); emit(op.i32_add); lg(baseReg); emit(op.i32_le_u);   // count cell 與 [base, base+n) 不重疊
        lg(NEXT); lg(EA); emit(op.i32_ge_u); emit(op.i32_or); andOk();
      }
      if (PP) {
        const protPage = (addrLocal, off, need) => {                       // 單頁權限檢查（不 fault，失敗走原迴圈）
          lg(addrLocal); if (off) { k32(off); emit(op.i32_add); }
          k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
        };
        protPage(NEXT, 0, 3); protPage(NEXT, 3, 3);
        for (const [baseReg, need] of [[m.SRC, 1], [m.DST, 2]]) {          // 逐頁檢查 src 讀 / dst 寫
          lg(baseReg); lg(A); emit(op.i32_add); ls(EA);
          lg(baseReg); k32(-4096); emit(op.i32_and); ls(T1);
          emit(op.block); emit(op.loop);
          lg(T1); lg(EA); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
          lg(T1); k32(4096); emit(op.i32_add); ls(T1);
          emit(op.br(0)); emit(op.end); emit(op.end);
        }
      }
      emit(op.else); k32(0); ls(T2); emit(op.end);
      lg(T2); emit(op.i32_eqz); emit(op.if_void);   // §2.240 計數：slot 27 hits、28 bytes、29 declines、30 declinesBig(n>=16)
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); emit(op.i32_add); emit(op.i32_store(0));
      // 燃料扣 n（排程語意近似原逐圈扣 1；bulk 完成後下個分派點檢查）
      if (shared) { k32(FUEL); lg(A); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(6); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      lg(m.DST); lg(m.SRC); emit(op.i32_sub); ls(B);                       // B = dist
      lg(B); k32(1); emit(op.i32_eq); emit(op.if_void);
      lg(m.DST); lg(m.SRC); emit(op.i32_load8_u(0)); lg(A); emit(op.memory_fill);
      emit(op.else);
      lg(B); k32(1); emit(op.i32_gt_u); lg(B); lg(A); emit(op.i32_lt_u); emit(op.i32_and); emit(op.if_void);
      // 0<dist<n：pattern doubling（先複製 dist bytes，再以已寫區間倍增）
      lg(m.DST); lg(m.SRC); lg(B); emit(op.memory_copy);
      lg(B); ls(R);
      emit(op.block); emit(op.loop);
      lg(R); lg(A); emit(op.i32_ge_u); emit(op.br_if(1));
      lg(A); lg(R); emit(op.i32_sub); ls(TK);
      lg(TK); lg(R); emit(op.i32_gt_u); emit(op.if_void); lg(R); ls(TK); emit(op.end);
      lg(m.DST); lg(R); emit(op.i32_add); lg(m.DST); lg(TK); emit(op.memory_copy);
      lg(R); lg(TK); emit(op.i32_add); ls(R);
      emit(op.br(0)); emit(op.end); emit(op.end);
      emit(op.else);
      lg(m.DST); lg(m.SRC); lg(A); emit(op.memory_copy);
      emit(op.end); emit(op.end);
      // 結尾狀態：r8 = 最後複製的 byte、count cell = 0、SRC/DST += n、旗標＝最後 dec 的 0（CF 不動）
      lg(m.DST); lg(A); emit(op.i32_add); k32(1); emit(op.i32_sub); emit(op.i32_load8_u(0)); ls(T1);
      const sh = m.R8 >= 4 ? 8 : 0;
      lg(m.RR); k32(~(0xff << sh)); emit(op.i32_and);
      lg(T1); if (sh) { k32(8); emit(op.i32_shl); }
      emit(op.i32_or); ls(m.RR);
      lg(NEXT); k32(0); emit(op.i32_store(0));
      lg(m.SRC); lg(A); emit(op.i32_add); ls(m.SRC);
      lg(m.DST); lg(A); emit(op.i32_add); ls(m.DST);
      k32(1); ls(ZF); k32(0); ls(SF); k32(0); ls(OF); k32(1); ls(PFL); pfClear();
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));                    // idiom if、dispatch if、（分派樹 if×dispDepth）、outer loop
      emit(op.end);
    };

    // §2.271 byte-xor80 idiom recompile：自我跳躍區塊恰為
    //   mov r8,[IDX+SRC+d0]; inc IDX; sub/xor/add r8,0x80; cmp LIM,IDX;
    //   mov [IDX+DST+d1],r8; jg head
    // （WinQuake SNDDMA paint 轉換迴圈 0x4105b6，entryDiag exec 第一名 20%；
    // sub/add/xor 0x80 對 byte 等價）時，入口檢查 n=LIM-IDX（有號）、範圍、
    // 頁權限與重疊（dst<=src 或不重疊，前向 word 迴圈語意與逐 byte 相同），
    // 成立就以 i32 word 迴圈一次轉換（load32^0x80808080），尾 byte 補齊；
    // 不成立落回原逐 byte 迴圈，fault 語意不變。jitDisable=xoridiom 可關（A/B）。
    const matchXorLoop = (sc, eip) => {
      const I = sc.instrs;
      if (I.length !== 6 || sc.end !== 'jcc') return null;
      const a = I[0], b = I[1], c = I[2], d = I[3], e2 = I[4], f = I[5];
      const plainM = (m) => m && m.k === 'm' && m.scale === 1 && m.base >= 0 && m.index >= 0 && !m.gs && !m.fs;
      if (!(b.op === 'incdec' && b.delta === 1)) return null;
      const IDX = b.d;
      if (!(a.op === 'gx' && a.k === 'mov' && a.size === 8 && a.dst.k === 'r8' && plainM(a.src))) return null;
      const SRC = a.src.base === IDX ? a.src.index : (a.src.index === IDX ? a.src.base : -1);
      if (SRC < 0 || SRC === IDX) return null;
      if (!(c.op === 'gx' && c.k === 'alu' && (c.alu === 'sub' || c.alu === 'xor' || c.alu === 'add') && c.size === 8 && c.write && c.dst.k === 'r8' && c.dst.r === a.dst.r && c.src.k === 'i' && (c.src.v & 0xff) === 0x80)) return null;
      if (!(d.op === 'gx' && d.k === 'alu' && d.alu === 'cmp' && d.size === 32 && !d.write && d.dst.k === 'r' && d.src.k === 'r' && d.src.r === IDX)) return null;
      const LIMR = d.dst.r;
      if (!(e2.op === 'gx' && e2.k === 'mov' && e2.size === 8 && plainM(e2.dst) && e2.src.k === 'r8' && e2.src.r === a.dst.r)) return null;
      const DST = e2.dst.base === IDX ? e2.dst.index : (e2.dst.index === IDX ? e2.dst.base : -1);
      if (DST < 0 || DST === IDX) return null;
      const R8 = a.dst.r, RR = R8 & 3;
      const regs = [IDX, SRC, DST, LIMR, RR];
      if (new Set(regs).size !== regs.length) return null;
      if (!(f.op === 'jcc' && f.cc === 15 && f.target === eip)) return null;
      return { IDX, SRC, DST, LIMR, d0: a.src.disp | 0, d1: e2.dst.disp | 0, R8, RR, fall: sc.fall };
    };
    const emitXorIdiom = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // A = n = LIMR-IDX（有號差），NEXT = src0，EA = dst0，T2 = ok
      lg(m.LIMR); lg(m.IDX); emit(op.i32_sub); ls(A);
      lg(m.SRC); lg(m.IDX); emit(op.i32_add); if (m.d0) { k32(m.d0); emit(op.i32_add); } ls(NEXT);
      lg(m.DST); lg(m.IDX); emit(op.i32_add); k32(m.d1 + 1); emit(op.i32_add); ls(EA);
      k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      lg(m.LIMR); lg(m.IDX); emit(op.i32_gt_s); andOk();            // 有號 LIMR>IDX（防差值回繞假陽性）
      cmpOk(A, 16, op.i32_ge_s); cmpOk(A, 0x100000, op.i32_le_s);   // n 門檻短路：小 n 走原迴圈
      cmpOk(NEXT, 4096, op.i32_ge_u); cmpOk(EA, 4096, op.i32_ge_u);
      for (const baseLocal of [NEXT, EA]) {                          // end = base+n 不回繞、<= LIM
        lg(baseLocal); lg(A); emit(op.i32_add); ls(B);
        lg(B); lg(baseLocal); emit(op.i32_ge_u); andOk();
        cmpOk(B, LIM, op.i32_le_u);
      }
      lg(EA); lg(NEXT); emit(op.i32_le_u);                          // dst<=src 或 dst>=src+n（前向 word 安全）
      lg(EA); lg(NEXT); lg(A); emit(op.i32_add); emit(op.i32_ge_u); emit(op.i32_or); andOk();
      if (PP) {
        for (const [baseLocal, need] of [[NEXT, 1], [EA, 2]]) {     // 逐頁檢查 src 讀 / dst 寫
          lg(baseLocal); lg(A); emit(op.i32_add); ls(B);
          lg(baseLocal); k32(-4096); emit(op.i32_and); ls(T1);
          emit(op.block); emit(op.loop);
          lg(T1); lg(B); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
          lg(T1); k32(4096); emit(op.i32_add); ls(T1);
          emit(op.br(0)); emit(op.end); emit(op.end);
        }
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);   // 計數共用 slot 27 hits、28 bytes、29 declines、30 declinesBig
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_s); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); emit(op.i32_add); emit(op.i32_store(0));
      if (shared) { k32(FUEL); lg(A); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(6); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      // word 迴圈：R = i；while i+4<=n store32(dst+i, load32(src+i)^0x80808080)
      k32(0); ls(R);
      emit(op.block); emit(op.loop);
      lg(R); k32(4); emit(op.i32_add); lg(A); emit(op.i32_gt_u); emit(op.br_if(1));
      lg(EA); lg(R); emit(op.i32_add);
      lg(NEXT); lg(R); emit(op.i32_add); emit(op.i32_load(0)); k32(0x80808080); emit(op.i32_xor);
      emit(op.i32_store(0));
      lg(R); k32(4); emit(op.i32_add); ls(R);
      emit(op.br(0)); emit(op.end); emit(op.end);
      // tail byte 迴圈
      emit(op.block); emit(op.loop);
      lg(R); lg(A); emit(op.i32_ge_u); emit(op.br_if(1));
      lg(EA); lg(R); emit(op.i32_add);
      lg(NEXT); lg(R); emit(op.i32_add); emit(op.i32_load8_u(0)); k32(0x80); emit(op.i32_xor);
      emit(op.i32_store8(0));
      lg(R); k32(1); emit(op.i32_add); ls(R);
      emit(op.br(0)); emit(op.end); emit(op.end);
      // 結尾狀態：r8 = 最後轉換 byte、IDX = LIMR、旗標＝cmp LIMR,IDX（相等：ZF/PF=1，其餘 0）
      lg(EA); lg(A); emit(op.i32_add); k32(1); emit(op.i32_sub); emit(op.i32_load8_u(0)); ls(T1);
      const sh = m.R8 >= 4 ? 8 : 0;
      lg(m.RR); k32(~(0xff << sh)); emit(op.i32_and);
      lg(T1); if (sh) { k32(8); emit(op.i32_shl); }
      emit(op.i32_or); ls(m.RR);
      lg(m.LIMR); ls(m.IDX);
      k32(1); ls(ZF); k32(0); ls(SF); k32(0); ls(CF); k32(0); ls(OF); k32(1); ls(PFL); pfClear();
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));
      emit(op.end);
    };

    // §2.272 z-span fill idiom recompile：自我跳躍區塊恰為 WinQuake
    // D_DrawZSpans 內圈（0x440194，demo 本體 entryDiag exec 第一名）：
    //   mov T1,CUR; add CUR,STEP; shr T1,16; mov TMP,CUR; add CUR,STEP;
    //   and TMP,0xffff0000; or T1,TMP; mov T2,CUR; mov [DST],T1; add CUR,STEP;
    //   shr T2,16; mov TMP,CUR; add CUR,STEP; and TMP,0xffff0000; or T2,TMP;
    //   mov [DST+4],T2; add DST,8; dec CNT; jne head
    // 每圈寫 4 個 16-bit z 值（16.16 定點 CUR 逐步進 STEP 打包兩 dword）。
    // 入口驗 CNT>=2、dst 範圍/逐頁寫權限，成立以精簡 wasm 迴圈重算
    // （每圈約 12 ops 取代 19 指令＋旗標），結尾暫存器/旗標精確還原；
    // 不成立落回原迴圈。jitDisable=zspanidiom 可關（A/B）。
    const matchZSpanLoop = (sc, eip) => {
      const I = sc.instrs;
      if (I.length !== 19 || sc.end !== 'jcc') return null;
      const movrr = (x) => x.op === 'movrr';
      const addRR = (x, d, s) => x.op === 'gx' && x.k === 'alu' && x.alu === 'add' && x.size === 32 && x.write && x.dst.k === 'r' && x.dst.r === d && x.src.k === 'r' && x.src.r === s;
      const shr16 = (x, d) => x.op === 'gx' && x.k === 'shift' && x.kind === 'shr' && x.size === 32 && x.dst.k === 'r' && x.dst.r === d && x.cnt && x.cnt.imm === 16;
      const andMask = (x, d) => x.op === 'gx' && x.k === 'alu' && x.alu === 'and' && x.size === 32 && x.write && x.dst.k === 'r' && x.dst.r === d && x.src.k === 'i' && (x.src.v >>> 0) === 0xffff0000;
      const orRR = (x, d, s) => x.op === 'gx' && x.k === 'alu' && x.alu === 'or' && x.size === 32 && x.write && x.dst.k === 'r' && x.dst.r === d && x.src.k === 'r' && x.src.r === s;
      if (!movrr(I[0]) || !movrr(I[3]) || !movrr(I[7]) || !movrr(I[11])) return null;
      const T1 = I[0].d, CUR = I[0].s, TMP = I[3].d, T2 = I[7].d;
      if (I[3].s !== CUR || I[7].s !== CUR || I[11].d !== TMP || I[11].s !== CUR) return null;
      if (!(I[1].op === 'gx' && I[1].k === 'alu' && I[1].alu === 'add' && I[1].size === 32 && I[1].write && I[1].dst.k === 'r' && I[1].dst.r === CUR && I[1].src.k === 'r')) return null;
      const STEP = I[1].src.r;
      if (!addRR(I[4], CUR, STEP) || !addRR(I[9], CUR, STEP) || !addRR(I[12], CUR, STEP)) return null;
      if (!shr16(I[2], T1) || !shr16(I[10], T2)) return null;
      if (!andMask(I[5], TMP) || !andMask(I[13], TMP)) return null;
      if (!orRR(I[6], T1, TMP) || !orRR(I[14], T2, TMP)) return null;
      if (!(I[8].op === 'store' && I[8].s === T1)) return null;
      const DST = I[8].base;
      if (!(I[15].op === 'gx' && I[15].k === 'mov' && I[15].size === 32 && I[15].dst.k === 'm' && I[15].dst.base === DST && I[15].dst.index === -1 && I[15].dst.disp === 4 && !I[15].dst.gs && !I[15].dst.fs && I[15].src.k === 'r' && I[15].src.r === T2)) return null;
      if (!(I[16].op === 'alu' && I[16].alu === 'add' && I[16].d === DST && I[16].s === -1 && I[16].imm === 8)) return null;
      if (!(I[17].op === 'incdec' && I[17].delta === -1)) return null;
      const CNT = I[17].d;
      const regs = [T1, CUR, TMP, T2, STEP, DST, CNT];
      if (new Set(regs).size !== regs.length) return null;
      if (!(I[18].op === 'jcc' && I[18].cc === 5 && I[18].target === eip)) return null;
      return { T1, CUR, TMP, T2, STEP, DST, CNT, fall: sc.fall };
    };
    const emitZSpanIdiom = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // A = cnt，NEXT = dst0，EA = dstEnd，T2 = ok（注意 T2 亦為客體暫存器 local，僅檢查期借用，結尾重算）
      lg(m.CNT); ls(A); lg(m.DST); ls(NEXT);
      k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(A, 2, op.i32_ge_u); cmpOk(A, 0x40000, op.i32_le_u);   // cnt 門檻：小 cnt 走原迴圈（cnt=0 原語意為大迴圈，不碰）
      cmpOk(NEXT, 4096, op.i32_ge_u);
      lg(NEXT); lg(A); k32(3); emit(op.i32_shl); emit(op.i32_add); ls(EA);
      lg(EA); lg(NEXT); emit(op.i32_ge_u); andOk();
      cmpOk(EA, LIM, op.i32_le_u);
      if (PP) {   // 逐頁寫權限（不 fault，失敗走原迴圈）
        lg(NEXT); k32(-4096); emit(op.i32_and); ls(T1);
        emit(op.block); emit(op.loop);
        lg(T1); lg(EA); emit(op.i32_ge_u); emit(op.br_if(1));
        lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
        k32(2); emit(op.i32_and); k32(2); emit(op.i32_eq); andOk();
        lg(T1); k32(4096); emit(op.i32_add); ls(T1);
        emit(op.br(0)); emit(op.end); emit(op.end);
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);   // 計數共用 slot 27 hits、28 bytes、29 declines、30 declinesBig
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); k32(3); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_store(0));
      if (shared) { k32(FUEL); lg(A); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(19); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      // pack(cur,cur+step) = (cur>>>16) | ((cur+step)&0xffff0000)；B = step*2 快取
      lg(m.STEP); lg(m.STEP); emit(op.i32_add); ls(B);
      k32(0); ls(R);
      emit(op.block); emit(op.loop);
      lg(R); lg(A); emit(op.i32_ge_u); emit(op.br_if(1));
      lg(NEXT); lg(R); k32(3); emit(op.i32_shl); emit(op.i32_add);   // addr
      lg(m.CUR); k32(16); emit(op.i32_shr_u);
      lg(m.CUR); lg(m.STEP); emit(op.i32_add); k32(-65536); emit(op.i32_and);
      emit(op.i32_or); emit(op.i32_store(0));
      lg(NEXT); lg(R); k32(3); emit(op.i32_shl); emit(op.i32_add); k32(4); emit(op.i32_add);
      lg(m.CUR); lg(B); emit(op.i32_add); k32(16); emit(op.i32_shr_u);
      lg(m.CUR); lg(B); emit(op.i32_add); lg(m.STEP); emit(op.i32_add); k32(-65536); emit(op.i32_and);
      emit(op.i32_or); emit(op.i32_store(0));
      lg(m.CUR); lg(B); emit(op.i32_add); lg(B); emit(op.i32_add); ls(m.CUR);
      lg(R); k32(1); emit(op.i32_add); ls(R);
      emit(op.br(0)); emit(op.end); emit(op.end);
      // 結尾狀態：T1/T2/TMP 為最後一圈值（以 final CUR 回推）、DST=EA、CNT=0、
      // 旗標＝dec CNT 至 0（ZF/PF=1、SF/OF=0；CF 為 add DST,8 之進位，範圍檢查保證無回繞故 0）
      lg(m.CUR); lg(B); emit(op.i32_sub); lg(B); emit(op.i32_sub); ls(TK);   // TK = 最後一圈起點 cur0
      lg(TK); k32(16); emit(op.i32_shr_u);
      lg(TK); lg(m.STEP); emit(op.i32_add); k32(-65536); emit(op.i32_and);
      emit(op.i32_or); ls(m.T1);
      lg(TK); lg(B); emit(op.i32_add); k32(16); emit(op.i32_shr_u);
      lg(TK); lg(B); emit(op.i32_add); lg(m.STEP); emit(op.i32_add); k32(-65536); emit(op.i32_and);
      emit(op.i32_or); ls(m.T2);
      lg(m.CUR); lg(m.STEP); emit(op.i32_sub); k32(-65536); emit(op.i32_and); ls(m.TMP);
      lg(EA); ls(m.DST); k32(0); ls(m.CNT);
      k32(1); ls(ZF); k32(0); ls(SF); k32(0); ls(CF); k32(0); ls(OF); k32(1); ls(PFL); pfClear();
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));
      emit(op.end);
    };

    // §2.290 heuristic 功能本體（jitEnable=heuristic，預設關 byte-identical）：通用形狀
    // 評分辨識 fill 迴圈家族——不比對固定指令序列，而是抽特徵評分：self-loop(2)＋
    // 單一記憶體 store(3)＋induction advance 且 stride＝store 寬度(3)＋count dec(2)＋
    // 值來源 loop-invariant(2)＋disp 與 store/advance 順序一致(2)，滿分 14、門檻 12。
    // 涵蓋 byte/word/dword、inc/add advance、store/advance 兩種順序、imm/r8/r 值來源；
    // count dec 必須是最後旗標寫者（結尾旗標可精確還原）。guard 全過（n 門檻、範圍、
    // 逐頁寫權限、word/dword 值須 uniform-byte 才可用 memory.fill）才 bulk，任一不過
    // 落回原迴圈、fault 語意不變。形狀為通用 span/fill 語意（pitch/stride/format/bounds
    // guard），不寫死任何程式位址/函式/常數。counters：heuristicScore 近失分數、
    // matched/declineShape（靜態，emitBody 計）、saved＝matched 數。
    const heuristicFill = (sc, eip) => {
      const I = sc.instrs;
      let score = 0;
      if (sc.end !== 'jcc' || I.length !== 4) return { score, match: null };
      const last = I[3];
      if (last.op === 'jcc' && last.cc === 5 && last.target === eip) score += 2; else return { score, match: null };
      let store = null, adv = null, cnt = null, storePos = -1, advPos = -1;
      for (let i = 0; i < 3; i++) {
        const x = I[i];
        if (x.op === 'store') { if (store) return { score, match: null }; store = { size: 32, base: x.base, disp: 0, src: { k: 'r', r: x.s } }; storePos = i; }
        else if (x.op === 'gx' && x.k === 'mov' && x.dst.k === 'm' && x.dst.index === -1 && !x.dst.gs && !x.dst.fs) {
          if (store) return { score, match: null };
          store = { size: x.size, base: x.dst.base, disp: x.dst.disp | 0, src: x.src }; storePos = i;
        } else if (x.op === 'incdec' && x.delta === 1) { if (adv) return { score, match: null }; adv = { reg: x.d, stride: 1, alu: false }; advPos = i; }
        else if (x.op === 'alu' && x.alu === 'add' && x.s === -1 && x.imm > 0) { if (adv) return { score, match: null }; adv = { reg: x.d, stride: x.imm, alu: true }; advPos = i; }
        else if (x.op === 'incdec' && x.delta === -1 && i === 2) { cnt = { reg: x.d }; }
        else return { score, match: null };
      }
      if (store) score += 3;
      if (!store || !adv || !cnt) return { score, match: null };
      const sz = store.size / 8, PTR = store.base;
      if (PTR < 0 || adv.reg !== PTR) return { score, match: null };
      if (adv.stride === sz) score += 3;
      score += 2;   // count dec 為最後旗標寫者
      const src = store.src;
      const srcReg = src.k === 'r' ? src.r : src.k === 'r8' ? (src.r & 3) : -1;
      if (src.k === 'i' || (srcReg >= 0 && srcReg !== PTR && srcReg !== cnt.reg)) score += 2;
      const wantDisp = advPos < storePos ? -sz : 0;
      if (store.disp === wantDisp) score += 2;
      if (cnt.reg === PTR || score < 12) return { score, match: null };
      return { score, match: { PTR, CNT: cnt.reg, sz, src, advAlu: adv.alu, fall: sc.fall } };
    };
    const emitHeuristicFill = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // A = n，NEXT = ptr0，EA = end，B = fill byte，T1 = 值，T2 = ok
      lg(m.CNT); ls(A); lg(m.PTR); ls(NEXT);
      if (m.src.k === 'i') k32(m.src.v);
      else if (m.src.k === 'r8') { lg(m.src.r & 3); if (m.src.r >= 4) { k32(8); emit(op.i32_shr_u); } }
      else lg(m.src.r);
      ls(T1);
      lg(T1); k32(0xff); emit(op.i32_and); ls(B);
      k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(A, 8, op.i32_ge_u); cmpOk(A, 0x40000, op.i32_le_u);   // n 門檻：小 n/0（原語意大迴圈）走原迴圈
      cmpOk(NEXT, 4096, op.i32_ge_u);
      lg(NEXT); lg(A); if (m.sz > 1) { k32(m.sz === 2 ? 1 : 2); emit(op.i32_shl); } emit(op.i32_add); ls(EA);
      lg(EA); lg(NEXT); emit(op.i32_ge_u); andOk();
      cmpOk(EA, LIM, op.i32_le_u);
      if (m.sz > 1) {   // uniform-byte guard：memory.fill 只填重複 byte
        lg(B); k32(m.sz === 2 ? 0x0101 : 0x01010101); emit(op.i32_mul);
        lg(T1); if (m.sz === 2) { k32(0xffff); emit(op.i32_and); }
        emit(op.i32_eq); andOk();
      }
      if (PP) {
        lg(NEXT); k32(-4096); emit(op.i32_and); ls(T1);
        emit(op.block); emit(op.loop);
        lg(T1); lg(EA); emit(op.i32_ge_u); emit(op.br_if(1));
        lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
        k32(2); emit(op.i32_and); k32(2); emit(op.i32_eq); andOk();
        lg(T1); k32(4096); emit(op.i32_add); ls(T1);
        emit(op.br(0)); emit(op.end); emit(op.end);
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);   // 計數共用 slot 27 hits、28 bytes、29 declines、30 declinesBig
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(EA); lg(NEXT); emit(op.i32_sub); emit(op.i32_add); emit(op.i32_store(0));
      if (shared) { k32(FUEL); lg(A); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(4); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      lg(NEXT); lg(B); lg(EA); lg(NEXT); emit(op.i32_sub); emit(op.memory_fill);
      // 結尾狀態：PTR=end、CNT=0、旗標＝dec CNT 至 0（ZF/PF=1、SF/OF=0；CF：alu advance
      // 最後一次 add 無回繞故 0，inc advance 不動 CF 故保留）
      lg(EA); ls(m.PTR); k32(0); ls(m.CNT);
      k32(1); ls(ZF); k32(0); ls(SF); k32(0); ls(OF); k32(1); ls(PFL); pfClear();
      if (m.advAlu) { k32(0); ls(CF); }
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));
      emit(op.end);
    };

    // heuristic 2D 家族第一刀（jitEnable=heuristic，預設關 byte-identical）：palette16
    // 查表迴圈——通用形狀評分，不認遊戲/位址：self-loop loop 指令(2)＋lods16(3)＋
    // 表查表 mov ax,[BASE+eax*2](4)＋stos16(3)＋BASE 與 eax/ecx/esi/edi 相異(2)，
    // 滿分 14、門檻 12。guard 全過（n 門檻、DF=0、src/dst/table 範圍、逐頁讀寫權限、
    // dst 與 src/table 不重疊）才以緊湊 wasm 迴圈一次跑完，任一不過落回原迴圈，
    // fault/重疊語意不變。旗標不動（lods/mov/stos/loop 皆不寫旗標）；EAX 只改低 16 位。
    const heuristicPalette16 = (sc, eip) => {
      const I = sc.instrs;
      let score = 0;
      if (sc.end !== 'jcc' || I.length !== 4) return { score, match: null };
      const last = I[3];
      if (last.op === 'jcc' && last.cc === -5 && last.target === eip) score += 2; else return { score, match: null };
      const a = I[0], c = I[1], d = I[2];
      if (a.op === 'str' && a.kind === 'lods' && a.size === 16 && !a.rep) score += 3; else return { score, match: null };
      let BASE = -1;
      if (c.op === 'gx' && c.k === 'mov' && c.size === 16 && c.dst.k === 'r' && c.dst.r === 0 &&
          c.src.k === 'm' && c.src.index === 0 && c.src.scale === 2 && (c.src.disp | 0) === 0 && !c.src.gs && !c.src.fs) {
        score += 4; BASE = c.src.base;
      } else return { score, match: null };
      if (d.op === 'str' && d.kind === 'stos' && d.size === 16 && !d.rep) score += 3; else return { score, match: null };
      if (BASE >= 0 && BASE !== 0 && BASE !== 1 && BASE !== 6 && BASE !== 7) score += 2;
      if (score < 12 || BASE < 0) return { score, match: null };
      return { score, match: { BASE, fall: sc.fall } };
    };
    const emitHeuristicPalette16 = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // A = n（ECX），NEXT = srcEnd，EA = dstEnd，B = tableEnd，T2 = ok
      lg(1); ls(A); k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(A, 16, op.i32_ge_u); cmpOk(A, 0x40000, op.i32_le_u);
      cmpOk(0, 65535, op.i32_le_u);   // 首圈索引是完整 EAX：高位非零時表位址不在 span 內，落回原迴圈
      k32(S + 4 * 17); emit(op.i32_load(0)); emit(op.i32_eqz); andOk();   // DF=0
      cmpOk(6, 4096, op.i32_ge_u); cmpOk(7, 4096, op.i32_ge_u); cmpOk(m.BASE, 4096, op.i32_ge_u);
      lg(6); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(NEXT);
      lg(NEXT); lg(6); emit(op.i32_ge_u); andOk(); cmpOk(NEXT, LIM, op.i32_le_u);
      lg(7); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(EA);
      lg(EA); lg(7); emit(op.i32_ge_u); andOk(); cmpOk(EA, LIM, op.i32_le_u);
      lg(m.BASE); k32(131072); emit(op.i32_add); ls(B);   // 索引 ax 全域：表 span 64K*2
      lg(B); lg(m.BASE); emit(op.i32_ge_u); andOk(); cmpOk(B, LIM, op.i32_le_u);
      // dst 與 src/table 不重疊（重疊時逐元素語意不同，落回原迴圈）
      const noOverlap = (s0, s1) => { lg(EA); lg(s0); emit(op.i32_le_u); lg(s1); lg(7); emit(op.i32_le_u); emit(op.i32_or); andOk(); };
      noOverlap(6, NEXT); noOverlap(m.BASE, B);
      if (PP) {
        const protRange = (startLocal, endLocal, need) => {
          lg(startLocal); k32(-4096); emit(op.i32_and); ls(T1);
          emit(op.block); emit(op.loop);
          lg(T1); lg(endLocal); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
          lg(T1); k32(4096); emit(op.i32_add); ls(T1);
          emit(op.br(0)); emit(op.end); emit(op.end);
        };
        protRange(6, NEXT, 1); protRange(7, EA, 2); protRange(m.BASE, B, 1);
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);   // 計數共用 slot 27 hits、28 bytes、29 declines、30 declinesBig
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_store(0));
      if (shared) { k32(FUEL); lg(A); k32(4); emit(op.i32_mul); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); k32(4); emit(op.i32_mul); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(4); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      // R = srcPtr，TK = dstPtr，B = 最後查到的值；A 遞減至 0
      lg(6); ls(R); lg(7); ls(TK);
      emit(op.block); emit(op.loop);
      lg(A); emit(op.i32_eqz); emit(op.br_if(1));
      lg(TK); lg(m.BASE); lg(R); emit(op.i32_load16_u(0)); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_load16_u(0)); ls(B);
      lg(B); emit(op.i32_store16(0));
      lg(R); k32(2); emit(op.i32_add); ls(R);
      lg(TK); k32(2); emit(op.i32_add); ls(TK);
      lg(A); k32(1); emit(op.i32_sub); ls(A);
      emit(op.br(0)); emit(op.end); emit(op.end);
      // 結尾狀態：ESI/EDI 前進 2n、ECX=0、EAX 低 16 位＝最後值（高位保留）、旗標不動
      lg(R); ls(6); lg(TK); ls(7); k32(0); ls(1);
      lg(0); k32(-65536); emit(op.i32_and); lg(B); emit(op.i32_or); ls(0);
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));
      emit(op.end);
    };


    // heuristic 2D 家族第二刀：alpha50 雙表查表相加＋飽和（跨 block，clamp 的 je 把迴圈切成多塊）。
    // 通用形狀評分，不認遊戲/位址/常數（mask 全從指令讀）：
    //   A: lodsw; mov ax,[TA+eax*2]; mov [ebp+disp],eax; mov ax,[edi]; mov ax,[TB+eax*2]; add eax,[ebp+disp]; clamp; stosw; loop
    //   B: mov ax,[edi]; mov ax,[TB+eax*2]; add eax,ADDREG; clamp; stosw; loop（常數色 alpha span）
    //   clamp: test eax,m1/je; or eax,v1; test eax,m2/je; or eax,v2; test eax,m3/je; and eax,maskA; or eax,v3
    // guard 全過（n、EAX/ADDREG 高位、DF=0、src/dst/雙表/temp 範圍與頁權限、dst 不重疊）才 bulk，
    // 任一不過落回原迴圈。結尾旗標＝最後一圈 test/or 的精確旗標。
    const heuristicAlpha = (sc, eip) => {
      const I = sc.instrs; let score = 0;
      const isMovAxMem = (x, base, index, scale) => x && x.op === 'gx' && x.k === 'mov' && x.size === 16 && x.dst.k === 'r' && x.dst.r === 0 &&
        x.src.k === 'm' && x.src.base === base && x.src.index === index && x.src.scale === scale && (x.src.disp | 0) === 0 && !x.src.gs && !x.src.fs;
      const isAluImm = (x, alu) => x && x.op === 'gx' && x.k === 'alu' && x.alu === alu && x.size === 32 && x.dst.k === 'r' && x.dst.r === 0 && x.src.k === 'i';
      const isJe = (x) => x && x.op === 'jcc' && x.cc === 4;
      let variant = null, TA = -1, TB = -1, ADDREG = -1, tempDisp = 0, headTest = null, headJe = null;
      if (I.length === 8 && I[0].op === 'str' && I[0].kind === 'lods' && I[0].size === 16 && !I[0].rep &&
          I[1].op === 'gx' && I[1].src && I[1].src.k === 'm' && isMovAxMem(I[1], I[1].src.base, 0, 2) &&
          I[2].op === 'gx' && I[2].k === 'mov' && I[2].size === 32 && I[2].dst.k === 'm' && I[2].dst.base === 5 && I[2].dst.index === -1 && I[2].src.k === 'r' && I[2].src.r === 0 &&
          isMovAxMem(I[3], 7, -1, 1) &&
          I[4].op === 'gx' && I[4].src && I[4].src.k === 'm' && isMovAxMem(I[4], I[4].src.base, 0, 2) &&
          I[5].op === 'gx' && I[5].k === 'alu' && I[5].alu === 'add' && I[5].size === 32 && I[5].dst.k === 'r' && I[5].dst.r === 0 &&
            I[5].src.k === 'm' && I[5].src.base === 5 && I[5].src.index === -1 && (I[5].src.disp | 0) === (I[2].dst.disp | 0) &&
          isAluImm(I[6], 'test') && isJe(I[7])) {
        variant = 'A'; TA = I[1].src.base; TB = I[4].src.base; tempDisp = I[2].dst.disp | 0; headTest = I[6]; headJe = I[7]; score += 8;
      } else if (I.length === 5 && isMovAxMem(I[0], 7, -1, 1) &&
          I[1].op === 'gx' && I[1].src && I[1].src.k === 'm' && isMovAxMem(I[1], I[1].src.base, 0, 2) &&
          I[2].op === 'gx' && I[2].k === 'alu' && I[2].alu === 'add' && I[2].size === 32 && I[2].dst.k === 'r' && I[2].dst.r === 0 && I[2].src.k === 'r' &&
          isAluImm(I[3], 'test') && isJe(I[4])) {
        variant = 'B'; TB = I[1].src.base; ADDREG = I[2].src.r; headTest = I[3]; headJe = I[4]; score += 8;
      } else return { score, match: null };
      if (TB < 0 || TB === 0 || TB === 1 || TB === 6 || TB === 7) return { score, match: null };
      if (variant === 'A' && (TA < 0 || TA === 0 || TA === 1 || TA === 5 || TA === 6 || TA === 7)) return { score, match: null };
      if (variant === 'B' && (ADDREG === 0 || ADDREG === 1 || ADDREG === 6 || ADDREG === 7)) return { score, match: null };
      score += 2;
      // clamp 鏈：fall=or/test/je、target=test/je，逐段對齊
      const blk = (e) => blocks.get(e);
      const parseStage = (fallE, targetE, mPrev) => {
        const bf = blk(fallE), bt = blk(targetE);
        if (!bf || !bt || bf.instrs.length !== 3 || bt.instrs.length !== 2) return null;
        if (!isAluImm(bf.instrs[0], 'or') || !isAluImm(bf.instrs[1], 'test') || !isJe(bf.instrs[2])) return null;
        if (!isAluImm(bt.instrs[0], 'test') || !isJe(bt.instrs[1])) return null;
        if ((bf.instrs[1].src.v | 0) !== (bt.instrs[0].src.v | 0)) return null;
        if (bf.instrs[2].target !== bt.instrs[1].target) return null;
        return { v: bf.instrs[0].src.v | 0, mNext: bf.instrs[1].src.v | 0, fall: bf.fall, target: bt.instrs[1].target };
      };
      const s1 = parseStage(sc.fall, headJe.target);
      if (!s1) return { score, match: null };
      const s2 = parseStage(s1.fall, s1.target);
      if (!s2) return { score, match: null };
      score += 4;
      const bf3 = blk(s2.fall), bt3 = blk(s2.target);
      const isStosLoop = (x, y) => x && x.op === 'str' && x.kind === 'stos' && x.size === 16 && !x.rep && y && y.op === 'jcc' && y.cc === -5 && y.target === eip;
      if (!bf3 || !bt3 || bf3.instrs.length !== 4 || bt3.instrs.length !== 2) return { score, match: null };
      if (!isAluImm(bf3.instrs[0], 'and') || !isAluImm(bf3.instrs[1], 'or') || !isStosLoop(bf3.instrs[2], bf3.instrs[3])) return { score, match: null };
      if (!isStosLoop(bt3.instrs[0], bt3.instrs[1])) return { score, match: null };
      if (bf3.fall !== bt3.fall) return { score, match: null };
      score += 2;
      if (score < 14) return { score, match: null };
      return { score, match: { variant, TA, TB, ADDREG, tempDisp, m1: headTest.src.v | 0, v1: s1.v, m2: s1.mNext, v2: s2.v, m3: s2.mNext,
        maskA: bf3.instrs[0].src.v | 0, v3: bf3.instrs[1].src.v | 0, fall: bt3.fall } };
    };
    const emitHeuristicAlpha = (m, eip) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      // A=n，NEXT=srcEnd（迴圈中改放最後 src 表值），EA=dstEnd，B=最後 x，T1=x，T2=ok，RES=最後一圈走 and/or 路徑
      lg(1); ls(A); k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(A, 16, op.i32_ge_u); cmpOk(A, 0x40000, op.i32_le_u);
      cmpOk(0, 65535, op.i32_le_u);   // EAX 高位：不變量 eax<=0xffff 才與逐圈語意等價
      k32(S + 4 * 17); emit(op.i32_load(0)); emit(op.i32_eqz); andOk();   // DF=0
      cmpOk(7, 4096, op.i32_ge_u); cmpOk(m.TB, 4096, op.i32_ge_u);
      lg(7); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(EA);
      lg(EA); lg(7); emit(op.i32_ge_u); andOk(); cmpOk(EA, LIM, op.i32_le_u);
      const tableEndOk = (base) => { lg(base); k32(131072); emit(op.i32_add); lg(base); emit(op.i32_ge_u); andOk();
        lg(base); k32(131072); emit(op.i32_add); k32(LIM); emit(op.i32_le_u); andOk(); };
      tableEndOk(m.TB);
      const noOverlapDst = (s0, s1Local) => { lg(EA); lg(s0); emit(op.i32_le_u); lg(s1Local); lg(7); emit(op.i32_le_u); emit(op.i32_or); andOk(); };
      if (m.variant === 'A') {
        cmpOk(6, 4096, op.i32_ge_u); cmpOk(m.TA, 4096, op.i32_ge_u);
        lg(6); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(NEXT);
        lg(NEXT); lg(6); emit(op.i32_ge_u); andOk(); cmpOk(NEXT, LIM, op.i32_le_u);
        tableEndOk(m.TA);
        noOverlapDst(6, NEXT);
        // temp [ebp+disp] 範圍＋不落在 dst 內（逐圈寫入，bulk 結尾寫回最後值）
        lg(5); if (m.tempDisp) { k32(m.tempDisp); emit(op.i32_add); } ls(RES);
        cmpOk(RES, 4096, op.i32_ge_u); cmpOk(RES, LIM - 4, op.i32_le_u);
        lg(RES); k32(4); emit(op.i32_add); lg(7); emit(op.i32_le_u); lg(RES); lg(EA); emit(op.i32_ge_u); emit(op.i32_or); andOk();
      }
      // dst 與表不重疊（表 span 64K*2；用 EA/T1 暫存表尾）
      for (const base of m.variant === 'A' ? [m.TA, m.TB] : [m.TB]) {
        lg(base); k32(131072); emit(op.i32_add); ls(T1); noOverlapDst(base, T1);
      }
      if (PP) {
        const protRange = (startLocal, endLocal, need) => {
          lg(startLocal); k32(-4096); emit(op.i32_and); ls(T1);
          emit(op.block); emit(op.loop);
          lg(T1); lg(endLocal); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
          lg(T1); k32(4096); emit(op.i32_add); ls(T1);
          emit(op.br(0)); emit(op.end); emit(op.end);
        };
        const protTable = (base) => { lg(base); k32(131072); emit(op.i32_add); ls(T1);
          lg(base); k32(-4096); emit(op.i32_and); ls(RES);
          emit(op.block); emit(op.loop);
          lg(RES); lg(T1); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(RES); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(1); emit(op.i32_and); k32(1); emit(op.i32_eq); andOk();
          lg(RES); k32(4096); emit(op.i32_add); ls(RES);
          emit(op.br(0)); emit(op.end); emit(op.end); };
        protRange(7, EA, 3);   // dst 讀＋寫
        if (m.variant === 'A') { protRange(6, NEXT, 1); protTable(m.TA); }
        protTable(m.TB);
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_store(0));
      const per = m.variant === 'A' ? 14 : 11;
      if (shared) { k32(FUEL); lg(A); k32(per); emit(op.i32_mul); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); k32(per); emit(op.i32_mul); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(per); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      lg(6); ls(R); lg(7); ls(TK); lg(0); ls(B); k32(2); ls(RES);
      if (m.variant === 'A') { lg(5); if (m.tempDisp) { k32(m.tempDisp); emit(op.i32_add); } emit(op.i32_load(0)); ls(NEXT); }
      emit(op.block); emit(op.loop);
      lg(A); emit(op.i32_eqz); emit(op.br_if(1));
      // x = TB[dst[i]] + (A ? TA[src[i]] : ADDREG)
      lg(m.TB); lg(TK); emit(op.i32_load16_u(0)); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_load16_u(0));
      lg(B); k32(-65536); emit(op.i32_and); emit(op.i32_or); ls(T1);
      if (m.variant === 'A') {
        lg(m.TA); lg(R); emit(op.i32_load16_u(0)); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_load16_u(0));
        lg(B); k32(-65536); emit(op.i32_and); emit(op.i32_or); ls(T2);
        lg(T1); lg(T2); emit(op.i32_add); ls(T1);
      } else { lg(T1); lg(m.ADDREG); emit(op.i32_add); ls(T1); }
      const clampStage = (mask, v) => { lg(T1); lg(T1); k32(mask); emit(op.i32_and); emit(op.i32_eqz); emit(op.i32_eqz);
        k32(v); emit(op.i32_mul); emit(op.i32_or); ls(T1); };
      clampStage(m.m1, m.v1); clampStage(m.m2, m.v2);
      lg(T1); k32(m.m3); emit(op.i32_and); emit(op.if_void);
      lg(T1); k32(m.maskA); emit(op.i32_and); k32(m.v3); emit(op.i32_or); ls(T1); k32(1); ls(EA);
      emit(op.else); k32(0); ls(EA); emit(op.end);
      lg(T1); k32(65535); emit(op.i32_gt_u); emit(op.br_if(1));
      lg(EA); ls(RES); if (m.variant === 'A') { lg(T2); ls(NEXT); }
      lg(T1); ls(B);
      lg(TK); lg(T1); emit(op.i32_store16(0));
      if (m.variant === 'A') { lg(R); k32(2); emit(op.i32_add); ls(R); }
      lg(TK); k32(2); emit(op.i32_add); ls(TK);
      lg(A); k32(1); emit(op.i32_sub); ls(A);
      emit(op.br(0)); emit(op.end); emit(op.end);
      // 結尾狀態
      if (m.variant === 'A') {
        lg(R); ls(6);
        lg(5); if (m.tempDisp) { k32(m.tempDisp); emit(op.i32_add); } lg(NEXT); emit(op.i32_store(0));   // temp＝最後 src 表值
      }
      lg(TK); ls(7); lg(A); ls(1); lg(B); ls(0);
      // 旗標：RES=1 為 or 結果 B；RES=0 為 test B,m3；RES=2 尚未跑任何一圈不動旗標
      lg(RES); k32(2); emit(op.i32_ne); emit(op.if_void);
      lg(RES); emit(op.if_void);
      lg(B); emit(op.i32_eqz); ls(ZF); lg(B); k32(31); emit(op.i32_shr_s); ls(SF);
      emit(op.else);
      lg(B); k32(m.m3); emit(op.i32_and); emit(op.i32_eqz); ls(ZF);
      lg(B); k32(m.m3); emit(op.i32_and); k32(31); emit(op.i32_shr_s); ls(SF);
      emit(op.end);
      k32(0); ls(CF); k32(0); ls(OF);
      // PF：B 低 byte 偶同位（or 路徑看結果、test 路徑看 B&m3；RES 區分）
      lg(RES); emit(op.i32_eqz); emit(op.if_void); lg(B); k32(m.m3); emit(op.i32_and); ls(T1); emit(op.else); lg(B); ls(T1); emit(op.end);
      lg(T1); lg(T1); k32(4); emit(op.i32_shr_u); emit(op.i32_xor); ls(T1);
      lg(T1); lg(T1); k32(2); emit(op.i32_shr_u); emit(op.i32_xor); ls(T1);
      lg(T1); lg(T1); k32(1); emit(op.i32_shr_u); emit(op.i32_xor); k32(1); emit(op.i32_and); emit(op.i32_eqz); ls(PFL); pfClear();
      emit(op.end);
      lg(A); emit(op.if_void); k32(eip); ls(CUR); emit(op.else); k32(m.fall); ls(CUR); emit(op.end);
      emit(op.br(2 + dispDepth));
      emit(op.end);
    };


    // heuristic 2D 家族第三刀：colorkey skip（透明色跳過寫入，跨 block）。
    //   lodsw; cmp ax,K; je skip; mov [edi],ax; skip: add edi,2; loop head
    // K 從指令讀（不寫死顏色）。guard 全過才 bulk，否則落回原迴圈；結尾旗標＝最後 cmp ax,K。
    const heuristicColorkey = (sc, eip) => {
      const I = sc.instrs; let score = 0;
      if (I.length !== 3) return { score, match: null };
      if (!(I[0].op === 'str' && I[0].kind === 'lods' && I[0].size === 16 && !I[0].rep)) return { score, match: null };
      score += 3;
      if (!(I[1].op === 'gx' && I[1].k === 'alu' && I[1].alu === 'cmp' && I[1].size === 16 && !I[1].write &&
            I[1].dst.k === 'r' && I[1].dst.r === 0 && I[1].src.k === 'i')) return { score, match: null };
      score += 3;
      if (!(I[2].op === 'jcc' && I[2].cc === 4)) return { score, match: null };
      score += 2;
      const bf = blocks.get(sc.fall), bt = blocks.get(I[2].target);
      const isAddEdiLoop = (x, y) => x && x.op === 'alu' && x.alu === 'add' && x.d === 7 && x.s === -1 && x.imm === 2 &&
        y && y.op === 'jcc' && y.cc === -5 && y.target === eip;
      if (!bf || !bt || bf.instrs.length !== 3 || bt.instrs.length !== 2) return { score, match: null };
      const mv = bf.instrs[0];
      if (!(mv.op === 'gx' && mv.k === 'mov' && mv.size === 16 && mv.dst.k === 'm' && mv.dst.base === 7 && mv.dst.index === -1 &&
            (mv.dst.disp | 0) === 0 && mv.src.k === 'r' && mv.src.r === 0)) return { score, match: null };
      if (!isAddEdiLoop(bf.instrs[1], bf.instrs[2]) || !isAddEdiLoop(bt.instrs[0], bt.instrs[1])) return { score, match: null };
      if (bf.fall !== bt.fall) return { score, match: null };
      score += 4;
      return { score, match: { K: I[1].src.v & 0xffff, fall: bt.fall } };
    };
    const emitHeuristicColorkey = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0;
      const PB = o.protAddr | 0;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      lg(1); ls(A); k32(1); ls(T2);
      const andOk = () => { lg(T2); emit(op.i32_and); ls(T2); };
      const cmpOk = (x, v, cmp) => { lg(x); k32(v); emit(cmp); andOk(); };
      cmpOk(A, 16, op.i32_ge_u); cmpOk(A, 0x40000, op.i32_le_u);
      k32(S + 4 * 17); emit(op.i32_load(0)); emit(op.i32_eqz); andOk();
      cmpOk(6, 4096, op.i32_ge_u); cmpOk(7, 4096, op.i32_ge_u);
      lg(6); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(NEXT);
      lg(NEXT); lg(6); emit(op.i32_ge_u); andOk(); cmpOk(NEXT, LIM, op.i32_le_u);
      lg(7); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); ls(EA);
      lg(EA); lg(7); emit(op.i32_ge_u); andOk(); cmpOk(EA, LIM, op.i32_le_u);
      lg(EA); lg(6); emit(op.i32_le_u); lg(NEXT); lg(7); emit(op.i32_le_u); emit(op.i32_or); andOk();   // dst/src 不重疊
      if (PP) {
        const protRange = (startLocal, endLocal, need) => {
          lg(startLocal); k32(-4096); emit(op.i32_and); ls(T1);
          emit(op.block); emit(op.loop);
          lg(T1); lg(endLocal); emit(op.i32_ge_u); emit(op.br_if(1));
          lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0));
          k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); andOk();
          lg(T1); k32(4096); emit(op.i32_add); ls(T1);
          emit(op.br(0)); emit(op.end); emit(op.end);
        };
        protRange(6, NEXT, 1); protRange(7, EA, 2);
      }
      lg(T2); emit(op.i32_eqz); emit(op.if_void);
      k32(S + 4 * 29); k32(S + 4 * 29); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      lg(A); k32(16); emit(op.i32_ge_u); emit(op.if_void);
      k32(S + 4 * 30); k32(S + 4 * 30); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.end); emit(op.end);
      lg(T2); emit(op.if_void);
      k32(S + 4 * 27); k32(S + 4 * 27); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      k32(S + 4 * 28); k32(S + 4 * 28); emit(op.i32_load(0)); lg(A); k32(1); emit(op.i32_shl); emit(op.i32_add); emit(op.i32_store(0));
      if (shared) { k32(FUEL); lg(A); k32(6); emit(op.i32_mul); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(A); k32(6); emit(op.i32_mul); emit(op.i32_sub); ls(FL); }
      if (countInstr) { k32(S + 4 * 31); k32(S + 4 * 31); emit(op.i32_load(0)); lg(A); k32(6); emit(op.i32_mul); emit(op.i32_add); emit(op.i32_store(0)); }
      lg(6); ls(R); lg(7); ls(TK);
      emit(op.block); emit(op.loop);
      lg(A); emit(op.i32_eqz); emit(op.br_if(1));
      lg(R); emit(op.i32_load16_u(0)); ls(B);
      lg(B); k32(m.K); emit(op.i32_ne); emit(op.if_void);
      lg(TK); lg(B); emit(op.i32_store16(0));
      emit(op.end);
      lg(R); k32(2); emit(op.i32_add); ls(R);
      lg(TK); k32(2); emit(op.i32_add); ls(TK);
      lg(A); k32(1); emit(op.i32_sub); ls(A);
      emit(op.br(0)); emit(op.end); emit(op.end);
      lg(R); ls(6); lg(TK); ls(7); k32(0); ls(1);
      lg(0); k32(-65536); emit(op.i32_and); lg(B); emit(op.i32_or); ls(0);
      // 旗標＝最後一圈 add edi,2（在 cmp 之後）：T1=edi 結果，CF=回繞，OF=有號溢位
      lg(TK); ls(T1);
      lg(T1); emit(op.i32_eqz); ls(ZF);
      lg(T1); k32(31); emit(op.i32_shr_s); ls(SF);
      lg(T1); k32(2); emit(op.i32_lt_u); ls(CF);
      lg(T1); k32(0x80000000); emit(op.i32_eq); ls(OF);
      lg(T1); lg(T1); k32(4); emit(op.i32_shr_u); emit(op.i32_xor); ls(T1);
      lg(T1); lg(T1); k32(2); emit(op.i32_shr_u); emit(op.i32_xor); ls(T1);
      lg(T1); lg(T1); k32(1); emit(op.i32_shr_u); emit(op.i32_xor); k32(1); emit(op.i32_and); emit(op.i32_eqz); ls(PFL); pfClear();
      k32(m.fall); ls(CUR); emit(op.br(2 + dispDepth));
      emit(op.end);
    };

    const tLive0 = tm ? nowMs() : 0;
    if (tm) tm.setupMs += tLive0 - tTr0;
    // ---- 節點：每條指令一個；startOf：區塊起點 eip → 第一個節點 ----
    const nodes = [];
    const startOf = new Map();
    for (const [eip, sc] of blocks) {
      startOf.set(eip, nodes.length);
      sc.instrs.forEach((ins, p) => nodes.push({ ins, sc, last: p === sc.instrs.length - 1 }));
    }
    const nodeOf = (eip) => (startOf.has(eip) ? startOf.get(eip) : -1);   // -1 = 離開

    const retPoints = [];
    for (const sc of blocks.values()) {
      if (sc.end === 'call' || sc.end === 'calli') { const r = nodeOf(sc.fall); if (r >= 0) retPoints.push(r); }
    }
    const allStarts = [...startOf.values()];
    const n = nodes.length;
    const succ = new Array(n), reads = new Array(n).fill(0), writes = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const { ins, sc, last } = nodes[i];
      if (ins.op === 'alu') writes[i] = FZ | FS | FC | FO | FP;
      else if (ins.op === 'incdec') writes[i] = FZ | FS | FO | FP;      // inc／dec 不改 CF
      else if (ins.op === 'gx') { const u = gxFlagUse(ins); reads[i] = u.reads; writes[i] = u.writes; }
      else if (ins.op === 'str' && (ins.kind === 'cmps' || ins.kind === 'scas')) { reads[i] = FALL; writes[i] = FALL; }   // §2.175 cmp 旗標；rep 且 ECX=0 時旗標不變，故也算讀
      if (!last || sc.end === 'limit') { succ[i] = [last ? nodeOf(sc.fall) : i + 1]; continue; }
      switch (sc.end) {
        case 'jcc':
          if (ins.cc === -1) succ[i] = [nodeOf(ins.target)];
          else { reads[i] = condFlags(ins.cc); succ[i] = [nodeOf(ins.target), nodeOf(sc.fall)]; }
          break;
        case 'call': succ[i] = [nodeOf(ins.target)]; break;
        case 'calli': case 'jmpi': succ[i] = allStarts.concat([-1]); break;   // 目標是動態的
        case 'ret': succ[i] = retPoints.concat([-1]); break;      // 返回位址是動態的
        case 'int': succ[i] = [-1]; break;
        default: throw new Error('translate: end ' + sc.end);
      }
    }

    // ---- 活性分析（反向資料流，直到不動為止）----
    const liveIn = new Array(n).fill(0), liveOut = new Array(n).fill(0);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = n - 1; i >= 0; i--) {
        let out = 0;
        for (const s of succ[i]) out |= (s < 0 ? FALL : liveIn[s]);
        const inn = reads[i] | (out & ~writes[i]);
        if (out !== liveOut[i] || inn !== liveIn[i]) { changed = true; liveOut[i] = out; liveIn[i] = inn; }
      }
    }
    // §2.379 Z 融合候選集合（node index）：producer 限 need-gated 路徑（舊 alu/incdec、
    // gx alu/incdec 含 8/16-bit，R 已遮罩至運算元寬度）；16-bit adc/sbb 未翻譯會逃脫，排除。
    const zFuseSet = new Set();
    if (lazyPf) for (let i = 0; i + 1 < n; i++) {
      if ((liveOut[i] & writes[i]) !== FZ) continue;
      const ins = nodes[i].ins;
      const elig = ins.op === 'alu' || ins.op === 'incdec'
        || (ins.op === 'gx' && (ins.k === 'alu' || ins.k === 'incdec')
          && !(ins.size === 16 && (ins.alu === 'adc' || ins.alu === 'sbb')));
      if (!elig) continue;
      const j = nodes[i + 1];
      if (j.sc !== nodes[i].sc || !j.last || j.sc.end !== 'jcc') continue;
      if (j.ins.cc !== 4 && j.ins.cc !== 5) continue;
      if (liveOut[i + 1] & FZ) continue;   // livePast：ZF 物化不可跳過
      zFuseSet.add(i);
    }
    const tEmit0 = tm ? nowMs() : 0;
    if (tm) tm.liveMs += tEmit0 - tLive0;

    // §2.284 BFS 骨架 counters（analysis-only）：只在 jitEnable 非空且宿主給了 bfsStats 時跑，
    // 讀 nodes/reads/writes/liveOut/succ 統計各概念的機會量（hit）與不適用量（decline），
    // saved 恆 0 直到 tune 階段接上真 codegen。靜態計數以複合區塊為單位（未以執行次數加權，
    // 排名訊號；動態加權留待 PGO/tiered 骨架接 profile）。不 emit 任何 bytes。
    if (jitEnable && o.bfsStats) {
      const B = o.bfsStats;
      const ctr = (g) => B[g] || (B[g] = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 });
      let flagWrites = 0, deadFlagWrites = 0, partialNeed = 0, flagReads = 0;
      // §2.371 lazyflags need mask sizing (analysis-only)：partialNeed 的 need
      // 組合分桶（Z/S/C/O/P 字母組合）＋全部 need!=0 的組合，量 lazy 條件碼
      // 延遲物化可覆蓋範圍；只計數、零 codegen 行為差。
      const needMasks = {}, partialMasks = {};
      // §2.373 lazyflags partialNext sizing (analysis-only)：Z/C 單旗標 partialNeed
      // 寫入後同區塊內下一個旗標事件（jcc/read/overwrite/blockEnd＋距離桶）。
      // Z 直接算 3 ops、C 4 ops，snapshot 延遲物化反更貴（§2.292 PF 前例）；真正可省的是
      // 緊接 jcc 融合與被覆蓋免算，先量這兩者占比再決定 lazy CC 範圍。只計數、零 codegen 行為差。
      const partialNext = {};
      // §2.376 lazyflags Z-fuse sizing (analysis-only)：Z 單旗標 partialNeed 緊接 jcc 的
      // producer 形狀（op/k/alu/size/write）、cc 類、Z 在 jcc 後是否仍活（livePast 則不能跳過 ZF 物化）、
      // self-loop 與否。融合可行性＝producer 經 setFlags need-gating 且 deadPast 的占比。只計數、零 codegen 行為差。
      const zFuse = {};
      const maskKey = (m) => (m & FZ ? 'Z' : '') + (m & FS ? 'S' : '') + (m & FC ? 'C' : '') + (m & FO ? 'O' : '') + (m & FP ? 'P' : '');
      let memInstr = 0, exits = 0, internalEdges = 0, branches = 0, calls = 0, indirect = 0;
      let selfLoops = 0, jccBlocks = 0, callBlocks = 0, retBlocks = 0;
      // §2.404 pgo 間接 guard sizing (analysis-only)：編譯期 calli/jmpi 站點以
      // o.indirectProfile（§2.401 直譯期目標分布）分桶——noProfile/lowSamples(<10)/
      // diffuse(top<90%)/hotIn(熱目標已在複合內，guard+tryStraighten 即可)/
      // hotOut(熱目標在複合外，須擴 collect 收熱目標)；kind 分拆、樣本加權另計。
      // 只計數、零 codegen 行為差；無 profile 不計。
      const indGuard = {}, indGuardSamples = {};
      // §2.405 collect 擴收 sizing (analysis-only)：hotOut 熱目標 entry 區塊
      // 大小/end/hits 分桶＋複合餘量，決定擴收預算（比照 blocklto ext 8/64）。
      // 目標掃描經 o.indTarget（factory 傳入，pgo 開才有）；只計數、零 codegen 差。
      const indTgtSize = {}, indTgtSizeSamples = {}, indTgtEnd = {}, indTgtHits = {}, indCompSize = {};
      const indScanCache = new Map();
      let spanChain = 0, x87Instr = 0, movInstr = 0, prevAlu = null;
      // §2.323 heuristic 家族形狀分桶（analysis-only）：mov 含舊形式 movrr/load/store/movi
      // 與 gx mov/movx（dst_k_src_k_size）；x87 以 opcode byte.reg+mem/sti 分桶。
      const movShapes = {}, x87Shapes = {}, heurOnBfs = jitOn('heuristic');
      const bumpShape = (o, k) => { o[k] = (o[k] || 0) + 1; };
      // §2.324 fxch rename sizing（analysis-only）：sti 分布、相鄰 fxch 同 i 抵消/
      // 異 i、fxch 下一指令形狀。rename 收益上限＝fxch 總數，抵消對與 next 形狀
      // 決定物化點密度；只計 heuristic 開時，零 codegen 行為差。
      const fxchI = {}, fxchNext = {};
      let fxchAdjSame = 0, fxchAdjDiff = 0, prevFxchI = -1, fxchPending = false;
      // §2.329 span 配對率 sizing（analysis-only）：adc/sbb link 的 prev op（含
      // sub→sbb，原 spanChain 漏計）、size、dst/src kind 配對、i64 融合可行性
      // （雙 32-bit write、dst rr 相異或 mm 同 EA disp+4、src rr/mm/ii 配對）。
      const spanPairs = {}, spanDst = {}, spanSrc = {}, spanFuse = {};
      let prevNorm = null;
      const spanNorm = (ins) => ins.op === 'gx' && ins.k === 'alu' ? ins
        : ins.op === 'alu' ? { alu: ins.alu, size: 32, write: ins.alu !== 'cmp',
            dst: { k: 'r', r: ins.d },
            src: ins.imm !== null && ins.imm !== undefined ? { k: 'i', v: ins.imm } : { k: 'r', r: ins.s } }
        : null;
      const shapeKey = (ins) => ins.op === 'x87' ? ins.b.toString(16) + '.' + ins.reg + (ins.mem ? 'm' : 's') : ins.op;
      for (let i = 0; i < n; i++) {
        const ins = nodes[i].ins, need = liveOut[i] & writes[i];
        if (writes[i]) { flagWrites++; if (!need) deadFlagWrites++; else { needMasks[maskKey(need)] = (needMasks[maskKey(need)] || 0) + 1; if (need !== writes[i]) { partialNeed++; partialMasks[maskKey(need)] = (partialMasks[maskKey(need)] || 0) + 1; } } }
        if (reads[i]) flagReads++;
        if ((need === FZ || need === FC) && need !== writes[i]) {
          const fk = need === FZ ? 'Z' : 'C'; let ev = null, jIdx = -1;
          for (let j = i + 1; j < n && nodes[j].sc === nodes[i].sc; j++) {
            const dist = j - i === 1 ? '1' : j - i <= 3 ? '2_3' : '4p';
            if (reads[j] & need) { ev = (nodes[j].last && nodes[j].sc.end === 'jcc' ? 'jcc' : 'read') + dist; jIdx = j; break; }
            if (writes[j] & need) { ev = 'overwrite' + dist; break; }
            if (nodes[j].last) break;
          }
          if (!ev) ev = 'blockEnd_' + nodes[i].sc.end;
          partialNext[fk + ':' + ev] = (partialNext[fk + ':' + ev] || 0) + 1;
          if (fk === 'Z' && ev === 'jcc1' && jIdx >= 0) {
            const pk = ins.op + ':' + (ins.k || '') + ':' + (ins.alu || ins.kind || '') + ':' + (ins.size || '') + ':w' + (ins.write ? 1 : 0)
              + ':cc' + nodes[jIdx].ins.cc + ':' + ((liveOut[jIdx] & FZ) ? 'livePast' : 'deadPast')
              + (nodes[jIdx].ins.target === nodes[jIdx].sc.instrs[0].eip ? ':self' : '');
            zFuse[pk] = (zFuse[pk] || 0) + 1;
          }
        }
        const hasMem = [ins.dst, ins.src, ins.a, ins.b, ins.mem].some((x) => x && x.k === 'm');
        if (hasMem) memInstr++;
        for (const s of succ[i]) { if (s < 0) exits++; else internalEdges++; }
        if (ins.op === 'x87') { x87Instr++; if (heurOnBfs) bumpShape(x87Shapes, ins.b.toString(16) + '.' + ins.reg + (ins.mem ? 'm' : 's')); }
        if (heurOnBfs) {
          const isFxch = ins.op === 'x87' && ins.b === 0xd9 && ins.reg === 1 && !ins.mem;
          if (fxchPending) bumpShape(fxchNext, shapeKey(ins));
          fxchPending = isFxch;
          if (isFxch) {
            bumpShape(fxchI, String(ins.sti));
            if (prevFxchI >= 0) { if (prevFxchI === ins.sti) fxchAdjSame++; else fxchAdjDiff++; }
            prevFxchI = ins.sti;
          } else prevFxchI = -1;
        }
        if (ins.op === 'gx' && ins.k === 'mov') movInstr++;
        if (heurOnBfs) {
          if (ins.op === 'movrr') bumpShape(movShapes, 'rr32');
          else if (ins.op === 'load') bumpShape(movShapes, 'mr32s');
          else if (ins.op === 'store') bumpShape(movShapes, 'rm32s');
          else if (ins.op === 'movi') bumpShape(movShapes, 'ir32');
          else if (ins.op === 'gx' && ins.k === 'mov') bumpShape(movShapes, ins.dst.k + '_' + ins.src.k + '_' + ins.size);
          else if (ins.op === 'gx' && (ins.k === 'movx' || ins.k === 'movx16')) bumpShape(movShapes, ins.k);
        }
        const aluName = ins.op === 'gx' && ins.k === 'alu' ? ins.alu : null;
        if (aluName && (aluName === 'adc' || aluName === 'sbb') && (prevAlu === 'add' || prevAlu === 'adc' || prevAlu === 'sbb')) spanChain++;
        const spanCur = heurOnBfs ? spanNorm(ins) : null;
        if (spanCur && (spanCur.alu === 'adc' || spanCur.alu === 'sbb') && prevNorm &&
            (prevNorm.alu === 'add' || prevNorm.alu === 'sub' || prevNorm.alu === 'adc' || prevNorm.alu === 'sbb')) {
          bumpShape(spanPairs, prevNorm.alu + '>' + spanCur.alu + '_' + spanCur.size);
          bumpShape(spanDst, prevNorm.dst.k + spanCur.dst.k);
          bumpShape(spanSrc, prevNorm.src.k + spanCur.src.k);
          const memPair = (x, y) => x.k === 'm' && y.k === 'm' && x.base === y.base && x.index === y.index && (x.scale || 1) === (y.scale || 1) && y.disp === x.disp + 4 && !x.gs && !x.fs && !y.gs && !y.fs;
          const dstOk = (prevNorm.dst.k === 'r' && spanCur.dst.k === 'r' && prevNorm.dst.r !== spanCur.dst.r) || memPair(prevNorm.dst, spanCur.dst);
          const srcOk = (prevNorm.src.k === 'r' && spanCur.src.k === 'r' && prevNorm.src.r !== spanCur.src.r) || memPair(prevNorm.src, spanCur.src) || (prevNorm.src.k === 'i' && spanCur.src.k === 'i');
          bumpShape(spanFuse, prevNorm.size !== 32 || spanCur.size !== 32 ? 'size' : !prevNorm.write || !spanCur.write ? 'nowrite' : !dstOk ? 'dst' : !srcOk ? 'src' : 'fusable');
        }
        prevNorm = spanCur;
        prevAlu = aluName;
      }
      for (const [eip, sc] of blocks) {
        const last = sc.instrs[sc.instrs.length - 1];
        if (sc.end === 'jcc') { jccBlocks++; if (last.cc !== -1) branches++; if (last.target === eip) selfLoops++; }
        else if (sc.end === 'call') { callBlocks++; calls++; }
        else if (sc.end === 'calli' || sc.end === 'jmpi') {
          indirect++;
          if (o.indirectProfile) {
            const kind = sc.end === 'calli' ? 'call' : 'jmp';
            const rec = o.indirectProfile.get(last.eip >>> 0);
            let bucket, samples = 0, topT = -1;
            if (!rec) bucket = 'noProfile';
            else {
              samples = rec.total;
              let topN = 0;
              for (const [t, c] of rec.targets) if (c > topN) { topN = c; topT = t; }
              bucket = rec.total < 10 ? 'lowSamples'
                : topN / rec.total < 0.9 ? 'diffuse'
                : blocks.has(topT >>> 0) ? 'hotIn' : 'hotOut';
              if (rec.overflow) bucket += '+ovf';
            }
            const k = kind + ':' + bucket;
            indGuard[k] = (indGuard[k] || 0) + 1;
            indGuardSamples[k] = (indGuardSamples[k] || 0) + samples;
            if (bucket.startsWith('hotOut') && o.indTarget) {
              const t = topT >>> 0;
              let info = indScanCache.get(t);
              if (!info) {
                info = { size: 'decodeFail', end: 'decodeFail' };
                if (o.indTarget.accel && o.indTarget.accel.has(t)) info = { size: 'accel', end: 'accel' };
                else if (o.indTarget.smc && o.indTarget.smc.has(t >>> 12)) info = { size: 'smc', end: 'smc' };
                else {
                  try {
                    const tsc = o.indTarget.scan(t), m = tsc.instrs.length;
                    info = { size: m === 1 ? '1' : m <= 4 ? '2to4' : m <= 8 ? '5to8' : m <= 16 ? '9to16' : m <= 32 ? '17to32' : m <= 64 ? '33to64' : '65plus', end: tsc.end };
                  } catch (_) { /* decodeFail */ }
                }
                indScanCache.set(t, info);
              }
              const bumpT = (o2, kk, w) => { o2[kk] = (o2[kk] || 0) + w; };
              bumpT(indTgtSize, kind + ':' + info.size, 1);
              bumpT(indTgtSizeSamples, kind + ':' + info.size, samples);
              bumpT(indTgtEnd, kind + ':' + info.end, 1);
              const th = (o.indTarget.hits && o.indTarget.hits.get(t)) || 0;
              bumpT(indTgtHits, kind + ':' + (th === 0 ? '0' : th < 10 ? '1to9' : th < 50 ? '10to49' : th < 500 ? '50to499' : '500plus'), 1);
              bumpT(indCompSize, kind + ':' + (n < 256 ? 'lt256' : n < 1024 ? '256to1023' : '1024plus') + ':b' + (blocks.size < 32 ? 'lt32' : blocks.size < 96 ? '32to95' : '96'), 1);
            }
          }
        }
        else if (sc.end === 'ret') retBlocks++;
      }
      const base = (g) => { const c = ctr(g); c.composites++; c.blocks += blocks.size; c.instrs += n; return c; };
      if (jitOn('lazyflags')) { const c = base('lazyflags'); c.hit += deadFlagWrites; c.decline += flagWrites - deadFlagWrites; c.flagWrites = (c.flagWrites || 0) + flagWrites; c.partialNeed = (c.partialNeed || 0) + partialNeed; c.flagReads = (c.flagReads || 0) + flagReads; c.zFused = (c.zFused || 0) + zFuseSet.size; for (const [nm, src] of [['needMasks', needMasks], ['partialMasks', partialMasks], ['partialNext', partialNext], ['zFuse', zFuse]]) { c[nm] = c[nm] || {}; for (const k in src) c[nm][k] = (c[nm][k] || 0) + src[k]; } }
      if (jitOn('regpromo')) { const c = base('regpromo'); c.hit += n - memInstr; c.decline += memInstr; c.exits = (c.exits || 0) + exits; }
      if (jitOn('superblock')) { const c = base('superblock'); c.hit += internalEdges; c.decline += exits; c.selfLoops = (c.selfLoops || 0) + selfLoops; c.jccBlocks = (c.jccBlocks || 0) + jccBlocks; c.callBlocks = (c.callBlocks || 0) + callBlocks; c.retBlocks = (c.retBlocks || 0) + retBlocks; }
      if (jitOn('tiered')) { const c = base('tiered'); const big = n >= 256 ? 1 : 0; c.hit += big; c.decline += 1 - big; c.small = (c.small || 0) + (n < 32 ? 1 : 0); c.med = (c.med || 0) + (n >= 32 && n < 256 ? 1 : 0); c.large = (c.large || 0) + big; }
      if (jitOn('pgo')) { const c = base('pgo'); c.hit += branches; c.decline += n - branches; c.calls = (c.calls || 0) + calls; c.indirect = (c.indirect || 0) + indirect; for (const [nm, src2] of [['indGuard', indGuard], ['indGuardSamples', indGuardSamples], ['indTgtSize', indTgtSize], ['indTgtSizeSamples', indTgtSizeSamples], ['indTgtEnd', indTgtEnd], ['indTgtHits', indTgtHits], ['indCompSize', indCompSize]]) { c[nm] = c[nm] || {}; for (const k in src2) c[nm][k] = (c[nm][k] || 0) + src2[k]; } }
      if (jitOn('heuristic')) { const c = base('heuristic'); c.hit += spanChain; c.decline += n - spanChain; c.x87Instr = (c.x87Instr || 0) + x87Instr; c.movInstr = (c.movInstr || 0) + movInstr; c.selfLoops = (c.selfLoops || 0) + selfLoops; c.movShapes = c.movShapes || {}; for (const k in movShapes) c.movShapes[k] = (c.movShapes[k] || 0) + movShapes[k]; c.x87Shapes = c.x87Shapes || {}; for (const k in x87Shapes) c.x87Shapes[k] = (c.x87Shapes[k] || 0) + x87Shapes[k]; c.fxchI = c.fxchI || {}; for (const k in fxchI) c.fxchI[k] = (c.fxchI[k] || 0) + fxchI[k]; c.fxchNext = c.fxchNext || {}; for (const k in fxchNext) c.fxchNext[k] = (c.fxchNext[k] || 0) + fxchNext[k]; if (fxchPending) c.fxchNext.end = (c.fxchNext.end || 0) + 1; c.fxchAdjSame = (c.fxchAdjSame || 0) + fxchAdjSame; c.fxchAdjDiff = (c.fxchAdjDiff || 0) + fxchAdjDiff; for (const [nm, src] of [['spanPairs', spanPairs], ['spanDst', spanDst], ['spanSrc', spanSrc], ['spanFuse', spanFuse]]) { c[nm] = c[nm] || {}; for (const k in src) c[nm][k] = (c[nm][k] || 0) + src[k]; } }
      // §2.286 block-lto 骨架（第七概念，DESIGN.TODO.block-lto.md）：analysis-only，
      // hit＝複合內跨 block 邊（linkable object 間可 LTO 的邊），decline＝出口邊。
      if (jitOn('blocklto')) { const c = base('blocklto'); c.hit += internalEdges; c.decline += exits; c.callBlocks = (c.callBlocks || 0) + callBlocks; c.selfLoops = (c.selfLoops || 0) + selfLoops; }
    }

    // ---- 指令（舊的固定形式：與 B1 之前的語意相同；旗標只算 need 指定的）----
    const alu = (isSub, write, d, src, keepCF, need) => {
      emit(op.local_get(d)); emit(op.local_set(A));
      if (src.imm !== undefined) emit(op.i32_const(src.imm)); else emit(op.local_get(src.reg));
      emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(isSub ? op.i32_sub : op.i32_add); emit(op.local_set(R));
      if (need & FZ) { emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); }
      if (need & FP) pfEmit();
      if (need & FS) { emit(op.local_get(R)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(SF)); }
      if ((need & FC) && !keepCF) {
        if (isSub) { emit(op.local_get(A)); emit(op.local_get(B)); }
        else { emit(op.local_get(R)); emit(op.local_get(A)); }
        emit(op.i32_lt_u); emit(op.local_set(CF));
      }
      if (need & FO) {
        if (isSub) {
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor);   // (A^B)
          emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
        } else {
          emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
          emit(op.local_get(B)); emit(op.local_get(R)); emit(op.i32_xor);   // (B^R)
        }
        emit(op.i32_and); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(OF));
      }
      if (write) { emit(op.local_get(R)); emit(op.local_set(d)); }
    };

    // ---- 通用運算元 ----
    // 有效位址（推到堆疊上）：base + index*scale + disp，32 位元回繞
    const addrEmit = (m) => {
      // §2.288 regpromo EA CSE：同形狀且期間無 guest reg/EA 寫入（emit 攔截失效）
      // 就重用 EA local；簡單形狀（單一運算元，如 [ebx]／[disp]）不快取（tee 反而多一 op）。
      let eaKey = null;
      if (regPromo && eaArmed && !m.gs && !m.fs) {   // §2.296 段形狀不快取：段基底在記憶體 slot，跨指令 store alias 無法排除
        const parts = (m.gs || m.fs ? 1 : 0) + (m.base >= 0 ? 1 : 0) + (m.index >= 0 ? (m.scale !== 1 ? 2 : 1) : 0) + (m.disp !== 0 ? 1 : 0);
        if (parts >= 2) {
          eaKey = [m.base, m.index, m.scale, m.disp].join(',');
          if (eaCacheKey !== null && eaKey === eaCacheKey.key) {
            emit(op.local_get(EA));
            if (o.bfsStats) { const c = o.bfsStats.regpromo || (o.bfsStats.regpromo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 }); c.saved++; c.eaCse = (c.eaCse || 0) + 1; if (eaCacheKey.at < eaInstrSeq) c.eaCseCross = (c.eaCseCross || 0) + 1; }
            return;
          }
        } else if (o.bfsStats) { const c = o.bfsStats.regpromo || (o.bfsStats.regpromo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 }); c.eaSimple = (c.eaSimple || 0) + 1; }
      }
      // GS／FS 段覆寫：基底在狀態區 slot 15（GS）或 20（FS），與直譯器相同，最後加上去（位址 32 位元回繞）。
      let have = false;
      if (m.gs || m.fs) { emit(op.i32_const(S + 4 * (m.gs ? 15 : 20))); emit(op.i32_load(0)); have = true; }
      if (m.base >= 0) { emit(op.local_get(m.base)); if (have) emit(op.i32_add); have = true; }
      if (m.index >= 0) {
        emit(op.local_get(m.index));
        if (m.scale !== 1) { emit(op.i32_const(m.scale)); emit(op.i32_mul); }
        if (have) emit(op.i32_add);
        have = true;
      }
      if (m.disp !== 0 || !have) {
        emit(op.i32_const(m.disp));
        if (have) emit(op.i32_add);
      }
      if (eaKey !== null) {
        emit(op.local_tee(EA)); eaCacheKey = { key: eaKey, base: m.base, index: m.index, at: eaInstrSeq };
        if (o.bfsStats) { const c = o.bfsStats.regpromo || (o.bfsStats.regpromo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 }); c.eaComputed = (c.eaComputed || 0) + 1; }
      }
    };
    // 讀值（推到堆疊上）：8 位元是 0..255，32 位元是原值
    const loadOp = (o2, size) => {
      switch (o2.k) {
        case 'r': emit(op.local_get(o2.r)); return;
        case 'r8':
          emit(op.local_get(o2.r & 3));
          if (o2.r >= 4) { emit(op.i32_const(8)); emit(op.i32_shr_u); }
          emit(op.i32_const(255)); emit(op.i32_and);
          return;
        case 'i': emit(op.i32_const(size === 8 ? (o2.v & 0xff) : o2.v)); return;
        case 'm': addrEmit(o2); nullGuard(size === 8 ? 1 : 4, 1); emit(size === 8 ? op.i32_load8_u(0) : op.i32_load(0)); return;
        default: throw new Error('translate: bad operand ' + o2.k);
      }
    };
    // 寫值：valueFn 推入值。記憶體的位址先推，所以 valueFn 可以再讀記憶體。
    const storeOp = (o2, size, valueFn) => {
      switch (o2.k) {
        case 'r': valueFn(); emit(op.local_set(o2.r)); return;
        case 'r8': {
          valueFn(); emit(op.local_set(T1));
          const idx = o2.r & 3, sh = o2.r >= 4 ? 8 : 0;
          emit(op.local_get(idx)); emit(op.i32_const(~(0xff << sh))); emit(op.i32_and);
          emit(op.local_get(T1)); emit(op.i32_const(255)); emit(op.i32_and);
          if (sh) { emit(op.i32_const(8)); emit(op.i32_shl); }
          emit(op.i32_or); emit(op.local_set(idx));
          return;
        }
        case 'm':
          addrEmit(o2); nullGuard(size === 8 ? 1 : 4, 2); memWrite = true; valueFn();
          emit(size === 8 ? op.i32_store8(0) : op.i32_store(0));
          return;
        default: throw new Error('translate: bad destination ' + o2.k);
      }
    };
    // ---- guest 原子語意（shared 時）：LOCK RMW／cmpxchg／xadd／xchg 記憶體形式 → wasm atomic RMW ----
    // 非 shared 時不走這裡（單執行緒 plain 路徑 byte-identical）。wasm atomic 未對齊會 trap，所以執行期
    // 對齊檢查：未對齊 escape 給直譯器（容器 CAS 處理不跨 32 位元邊界者；跨邊界限制見 x86_subset）。
    // 舊值一律放 A；afterFn 只在原子路徑 emit（escape 路徑直譯器已完成整條指令，不可再跑 afterFn）。
    const atomicRmwOp = (kind, size) => op['i32_atomic_rmw' + (size === 32 ? '' : size) + '_' + kind + (size === 32 ? '' : '_u')](0);
    const atomicLoadOp = (size) => size === 8 ? op.i32_atomic_load8_u(0) : size === 16 ? op.i32_atomic_load16_u(0) : op.i32_atomic_load(0);
    const loadOperand = (o2, size) => size === 16 ? loadOp16(o2) : loadOp(o2, size);
    const storeOperand = (o2, size, fn) => size === 16 ? storeOp16(o2, fn) : storeOp(o2, size, fn);
    const maskOf = (size) => size === 8 ? 0xff : size === 16 ? 0xffff : -1;
    // EA 已在 EA local 且已 guard（need=3）：valueFn 推 RMW 運算元（cmpxchg 推 expected、replacement 兩值）
    const atomicRmwAtEa = (ins, size, kind, valueFn, afterFn) => {
      memWrite = true; eaCacheKey = null;
      const alignMask = (size >> 3) - 1;
      const doAtomic = () => { emit(op.local_get(EA)); valueFn(); emit(atomicRmwOp(kind, size)); emit(op.local_set(A)); afterFn(); };
      if (!alignMask) { doAtomic(); return; }
      emit(op.local_get(EA)); emit(op.i32_const(alignMask)); emit(op.i32_and); emit(op.if_void);
      escapeEmit(ins, 'atomic: unaligned guest atomic 交給直譯器');
      emit(op.else); doAtomic(); emit(op.end);
    };
    const atomicRmwEmit = (ins, memOp, size, kind, valueFn, afterFn) => {
      addrEmit(memOp); nullGuard(size >> 3, 3); emit(op.local_set(EA));
      atomicRmwAtEa(ins, size, kind, valueFn, afterFn);
    };
    // CAS 迴圈（adc/sbb/neg 無單一 rmw op）：A=舊值，computeFn 由 A/B/CF 算新值→R（已遮罩）；
    // cmpxchg 成功才進 afterFn（A=舊、R=新），失敗重讀重算。B/CF 迴圈中不變，lock-free 保證進展。
    const atomicCasEmit = (ins, memOp, size, computeFn, afterFn) => {
      addrEmit(memOp); nullGuard(size >> 3, 3); emit(op.local_set(EA));
      memWrite = true; eaCacheKey = null;
      const alignMask = (size >> 3) - 1;
      const doCas = () => {
        emit(op.block); emit(op.loop);
        emit(op.local_get(EA)); emit(atomicLoadOp(size)); emit(op.local_set(A));
        computeFn();
        emit(op.local_get(EA)); emit(op.local_get(A)); emit(op.local_get(R));
        emit(atomicRmwOp('cmpxchg', size)); emit(op.local_set(T1));
        emit(op.local_get(T1)); emit(op.local_get(A)); emit(op.i32_eq); emit(op.br_if(1));
        emit(op.br(0)); emit(op.end); emit(op.end);
        afterFn();
      };
      if (!alignMask) { doCas(); return; }
      emit(op.local_get(EA)); emit(op.i32_const(alignMask)); emit(op.i32_and); emit(op.if_void);
      escapeEmit(ins, 'atomic: unaligned guest atomic 交給直譯器');
      emit(op.else); doCas(); emit(op.end);
    };
    // 直接 rmw 後算 R 與旗標：A=舊、B=來源（與 aluGx 相同的 A/B/R 約定）
    const atomicResultAfter = (alu, size, need, withCarry = false, skipCF = false) => () => {
      emit(op.local_get(A)); emit(op.local_get(B));
      emit(alu === 'sub' || alu === 'sbb' || alu === 'cmp' ? op.i32_sub
        : alu === 'and' || alu === 'test' ? op.i32_and : alu === 'or' ? op.i32_or : alu === 'xor' ? op.i32_xor : op.i32_add);
      if (withCarry) { emit(op.local_get(CF)); emit(alu === 'sbb' ? op.i32_sub : op.i32_add); }
      if (size < 32) { emit(op.i32_const(maskOf(size))); emit(op.i32_and); }
      emit(op.local_set(R)); setFlags(alu, size, withCarry, skipCF, need);
    };
    // LOCK alu 共用（8/16/32）：B 已載入來源；add/sub/and/or/xor 直接 rmw，adc/sbb 走 CAS
    const atomicAluEmit = (ins, size, need) => {
      const kind = { add: 'add', sub: 'sub', and: 'and', or: 'or', xor: 'xor' }[ins.alu];
      if (kind) { atomicRmwEmit(ins, ins.dst, size, kind, () => emit(op.local_get(B)), atomicResultAfter(ins.alu, size, need)); return; }
      atomicCasEmit(ins, ins.dst, size, () => {
        emit(op.local_get(A)); emit(op.local_get(B)); emit(ins.alu === 'sbb' ? op.i32_sub : op.i32_add);
        emit(op.local_get(CF)); emit(ins.alu === 'sbb' ? op.i32_sub : op.i32_add);
        if (size < 32) { emit(op.i32_const(maskOf(size))); emit(op.i32_and); }
        emit(op.local_set(R));
      }, () => setFlags(ins.alu, size, true, false, need));
    };

    // 旗標（A、B 是運算元，R 是結果，都已在區域變數裡）。withCarry：adc／sbb 讀舊的 CF。skipCF：inc／dec 不改 CF。
    // 奇偶旗標 PF：R 低 8 位元 popcount 為偶數時 PF=1（與 X.pfOf 相同；§2.292 起 popcnt，PFT 為 lazy snapshot 暫存）。
    const pfEmit = () => {
      if (lazyPf) {   // §2.285：只存結果低位元組 snapshot＋pending 位元（PFT bit8，5 ops 取代 17 ops 摺疊）；被下一個旗標寫覆寫就永不物化
        emit(op.local_get(R)); emit(op.i32_const(255)); emit(op.i32_and); emit(op.i32_const(256)); emit(op.i32_or); emit(op.local_set(PFT));
        if (o.bfsStats) { const c = o.bfsStats.lazyflags || (o.bfsStats.lazyflags = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 }); c.saved++; c.pfDeferred = (c.pfDeferred || 0) + 1; }
        return;
      }
      // §2.292 tune：PF 改 popcnt（7 ops 取代 xor 摺疊 17 ops；微基準 PF 成本 +1.03→+0.30 ns/次）。
      // need-gating 已擋 dead PF，lazy 延遲的 PF 終究物化（snapshot+branch+摺疊 +1.43 ns 比摺疊還貴），
      // 故 popcnt 落預設路徑全員受益，lazyflags 延遲本身不翻預設（見 DESIGN.TODO.lazy-flags §2.292）。
      emit(op.local_get(R)); emit(op.i32_const(255)); emit(op.i32_and); emit(op.i32_popcnt);
      emit(op.i32_const(1)); emit(op.i32_and); emit(op.i32_eqz); emit(op.local_set(PFL));
    };
    // §2.285 PF 物化：pending 時由 snapshot 摺疊出 PF 寫回 PFL 並清 pending；非 lazy 時 no-op（不 emit，byte-identical）。
    // 物化點：jp/jnp（jcc/setcc/cmov）、pushf、lahf、escape 寫回、離開寫回。PFL 被寫成具體值處（sahf/popf/comis/bitscan/idiom/reload）呼叫 pfClear 清 pending。
    const pfMaterialize = () => {
      if (!lazyPf) return;
      emit(op.local_get(PFT)); emit(op.i32_const(256)); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(PFT)); emit(op.i32_const(255)); emit(op.i32_and); emit(op.i32_popcnt);
      emit(op.i32_const(1)); emit(op.i32_and); emit(op.i32_eqz); emit(op.local_set(PFL));
      emit(op.i32_const(0)); emit(op.local_set(PFT));
      emit(op.end);
    };
    const pfClear = () => { if (lazyPf) { emit(op.i32_const(0)); emit(op.local_set(PFT)); } };
    const setFlags = (alu2, size, withCarry, skipCF, need = FALL) => {   // §2.273 need=liveOut&writes，只算活旗標（舊 alu 路徑早已如此，gx 路徑漏接）
      const sh = size - 1;
      const isAdd = alu2 === 'add' || alu2 === 'adc';
      const isSub = alu2 === 'sub' || alu2 === 'sbb' || alu2 === 'cmp';
      const isLogic = !isAdd && !isSub;
      if (need & FZ) { emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); }
      if (need & FP) pfEmit();
      if (need & FS) { emit(op.local_get(R)); emit(op.i32_const(sh)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(SF)); }
      if (!(need & FO)) { /* OF dead */ }
      else if (isLogic) { emit(op.i32_const(0)); emit(op.local_set(OF)); }
      else {
        if (isAdd) {
          emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
          emit(op.local_get(B)); emit(op.local_get(R)); emit(op.i32_xor);   // (B^R)
        } else {
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor);   // (A^B)
          emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
        }
        emit(op.i32_and); emit(op.i32_const(sh)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
      }
      if (skipCF || !(need & FC)) return;
      // CF 最後算（adc／sbb 要先讀舊的 CF）
      if (isLogic) { emit(op.i32_const(0)); emit(op.local_set(CF)); return; }
      if (isAdd) {   // 進位 = (R <u A) | (cin & R==A)
        emit(op.local_get(R)); emit(op.local_get(A)); emit(op.i32_lt_u);
        if (withCarry) { emit(op.local_get(CF)); emit(op.local_get(R)); emit(op.local_get(A)); emit(op.i32_eq); emit(op.i32_and); emit(op.i32_or); }
      } else {       // 借位 = (A <u B) | (cin & A==B)
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_lt_u);
        if (withCarry) { emit(op.local_get(CF)); emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_eq); emit(op.i32_and); emit(op.i32_or); }
      }
      emit(op.local_set(CF));
    };

    const aluGx = (ins, need = FALL) => {
      const size = ins.size;
      if (shared && ins.lock && ins.write && ins.dst.k === 'm') {
        loadOp(ins.src, size); emit(op.local_set(B)); atomicAluEmit(ins, size, need); return;
      }
      loadOp(ins.dst, size); emit(op.local_set(A));
      loadOp(ins.src, size); emit(op.local_set(B));
      const withCarry = ins.alu === 'adc' || ins.alu === 'sbb';
      switch (ins.alu) {
        case 'add': case 'adc':
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_add);
          if (withCarry) { emit(op.local_get(CF)); emit(op.i32_add); }
          break;
        case 'sub': case 'sbb': case 'cmp':
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub);
          if (withCarry) { emit(op.local_get(CF)); emit(op.i32_sub); }
          break;
        case 'and': case 'test': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_and); break;
        case 'or': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_or); break;
        case 'xor': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor); break;
        default: throw new Error('translate: bad alu ' + ins.alu);
      }
      if (size === 8 && (ins.alu === 'add' || ins.alu === 'adc' || ins.alu === 'sub' || ins.alu === 'sbb' || ins.alu === 'cmp')) {
        emit(op.i32_const(255)); emit(op.i32_and);
      }
      emit(op.local_set(R));
      setFlags(ins.alu, size, withCarry, false, need);
      if (ins.write) storeOp(ins.dst, size, () => emit(op.local_get(R)));
    };

    const incdecGx = (ins, need = FALL) => {
      const size = ins.size;
      if (shared && ins.lock && ins.dst.k === 'm') {
        emit(op.i32_const(1)); emit(op.local_set(B));
        atomicRmwEmit(ins, ins.dst, size, ins.delta < 0 ? 'sub' : 'add', () => emit(op.local_get(B)),
          atomicResultAfter(ins.delta < 0 ? 'sub' : 'add', size, need, false, true));
        return;
      }
      loadOp(ins.dst, size); emit(op.local_set(A));
      emit(op.i32_const(1)); emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(ins.delta < 0 ? op.i32_sub : op.i32_add);
      if (size === 8) { emit(op.i32_const(255)); emit(op.i32_and); }
      emit(op.local_set(R));
      setFlags(ins.delta < 0 ? 'sub' : 'add', size, false, true, need);
      storeOp(ins.dst, size, () => emit(op.local_get(R)));
    };

    const unaryGx = (ins) => {
      const size = ins.size;
      if (shared && ins.lock && ins.dst.k === 'm') {
        if (ins.kind === 'not') { atomicRmwEmit(ins, ins.dst, size, 'xor', () => emit(op.i32_const(maskOf(size))), () => {}); return; }
        atomicCasEmit(ins, ins.dst, size, () => {   // neg：R = -A
          emit(op.i32_const(0)); emit(op.local_get(A)); emit(op.i32_sub);
          if (size < 32) { emit(op.i32_const(maskOf(size))); emit(op.i32_and); }
          emit(op.local_set(R));
        }, () => { emit(op.local_get(A)); emit(op.local_set(B)); emit(op.i32_const(0)); emit(op.local_set(A)); setFlags('sub', size, false, false); });
        return;
      }
      if (ins.kind === 'not') {
        storeOp(ins.dst, size, () => {
          loadOp(ins.dst, size); emit(op.i32_const(-1)); emit(op.i32_xor);
          if (size === 8) { emit(op.i32_const(255)); emit(op.i32_and); }
        });
        return;
      }
      // neg：0 − x，旗標同 sub（A＝0）
      emit(op.i32_const(0)); emit(op.local_set(A));
      loadOp(ins.dst, size); emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub);
      if (size === 8) { emit(op.i32_const(255)); emit(op.i32_and); }
      emit(op.local_set(R));
      setFlags('sub', size, false, false);
      storeOp(ins.dst, size, () => emit(op.local_get(R)));
    };

    // 移位／旋轉（只支援 32 位元）。次數為變數（cl）時，次數為 0 就什麼都不做（用 if 包起來）。
    // 8 位元移位／旋轉（與 x86_subset.js 的 shiftJS8 同一組公式；計數已遮成 0..31）。
    // rol／ror 只改 CF／OF（ZF／SF／PF 不動）；計數為 0 時整個指令不做事。
    const shiftGx8 = (ins) => {
      const variable = !!ins.cnt.cl;
      if (!variable && (ins.cnt.imm & 31) === 0) return;
      if (variable) { emit(op.local_get(1)); emit(op.i32_const(31)); emit(op.i32_and); }
      else emit(op.i32_const(ins.cnt.imm & 31));
      emit(op.local_set(B));
      loadOp(ins.dst, 8); emit(op.local_set(A));
      if (variable) { emit(op.local_get(B)); emit(op.if_void); }
      const kEmit = () => { emit(op.local_get(B)); emit(op.i32_const(7)); emit(op.i32_and); };
      switch (ins.kind) {
        case 'shl':
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.i32_const(255)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.local_get(CF)); emit(op.i32_xor); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        case 'shr':
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shr_u); emit(op.local_set(R));
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(A)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        case 'sar':
          emit(op.local_get(A)); emit(op.i32_const(24)); emit(op.i32_shl); emit(op.i32_const(24)); emit(op.i32_shr_s); emit(op.local_set(T2));
          emit(op.local_get(T2)); emit(op.local_get(B)); emit(op.i32_shr_s); emit(op.i32_const(255)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(T2)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_s); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.i32_const(0)); emit(op.local_set(OF));
          break;
        case 'rol':
          emit(op.local_get(A)); kEmit(); emit(op.i32_shl);
          emit(op.local_get(A)); emit(op.i32_const(8)); kEmit(); emit(op.i32_sub); emit(op.i32_shr_u);
          emit(op.i32_or); emit(op.i32_const(255)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(R)); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.local_get(CF)); emit(op.i32_xor); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        case 'ror':
          emit(op.local_get(A)); kEmit(); emit(op.i32_shr_u);
          emit(op.local_get(A)); emit(op.i32_const(8)); kEmit(); emit(op.i32_sub); emit(op.i32_shl);
          emit(op.i32_or); emit(op.i32_const(255)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(R)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.local_get(R)); emit(op.i32_const(6)); emit(op.i32_shr_u); emit(op.i32_xor); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        default: throw new Error('translate: bad shift ' + ins.kind);
      }
      if (ins.kind !== 'rol' && ins.kind !== 'ror') {
        emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); pfEmit();
        emit(op.local_get(R)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.local_set(SF));
      }
      storeOp(ins.dst, 8, () => emit(op.local_get(R)));
      if (variable) emit(op.end);
    };

    const shiftGx = (ins) => {
      if (ins.size === 8) return shiftGx8(ins);
      const variable = !!ins.cnt.cl;
      if (!variable && (ins.cnt.imm & 31) === 0) return;   // 次數為 0：什麼都不做
      if (variable) { emit(op.local_get(1)); emit(op.i32_const(31)); emit(op.i32_and); }
      else emit(op.i32_const(ins.cnt.imm & 31));
      emit(op.local_set(B));
      loadOp(ins.dst, 32); emit(op.local_set(A));
      if (variable) { emit(op.local_get(B)); emit(op.if_void); }
      switch (ins.kind) {
        case 'shl': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shl); break;
        case 'shr': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shr_u); break;
        case 'sar': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shr_s); break;
        case 'rol': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_rotl); break;
        case 'ror': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_rotr); break;
        default: throw new Error('translate: bad shift ' + ins.kind);
      }
      emit(op.local_set(R));
      // CF
      switch (ins.kind) {
        case 'shl': emit(op.local_get(A)); emit(op.i32_const(32)); emit(op.local_get(B)); emit(op.i32_sub); emit(op.i32_shr_u); break;
        case 'shr': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_u); break;
        case 'sar': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_s); break;
        case 'rol': emit(op.local_get(R)); break;
        case 'ror': emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); break;
      }
      if (ins.kind === 'rol' || ins.kind === 'ror') {
        if (ins.kind === 'rol') { emit(op.i32_const(1)); emit(op.i32_and); }
        emit(op.local_set(CF));
        // OF（rol：msb(R)^CF；ror：msb(R)^bit30(R)）
        if (ins.kind === 'rol') { emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_get(CF)); emit(op.i32_xor); }
        else { emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_get(R)); emit(op.i32_const(30)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.i32_xor); }
        emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
      } else {
        emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
        // OF（count=1 的定義）：shl：msb(R)^CF；shr：msb(A)；sar：0
        if (ins.kind === 'shl') { emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_get(CF)); emit(op.i32_xor); }
        else if (ins.kind === 'shr') { emit(op.local_get(A)); emit(op.i32_const(31)); emit(op.i32_shr_u); }
        else emit(op.i32_const(0));
        emit(op.local_set(OF));
        emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); pfEmit();
        emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(SF));
      }
      storeOp(ins.dst, 32, () => emit(op.local_get(R)));
      if (variable) emit(op.end);
    };

    // 2／3 運算元的 imul：d = x × y（低 32 位元）。溢位時 CF＝OF＝1。
    const imulGx = (ins) => {
      if (ins.imm === null) { emit(op.local_get(ins.d)); emit(op.local_set(A)); loadOp(ins.src, 32); emit(op.local_set(B)); }
      else { loadOp(ins.src, 32); emit(op.local_set(A)); emit(op.i32_const(ins.imm)); emit(op.local_set(B)); }
      emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_mul); emit(op.local_set(R));
      emit(op.local_get(A)); emit(op.i64_extend_i32_s); emit(op.local_get(B)); emit(op.i64_extend_i32_s); emit(op.i64_mul);
      emit(op.local_get(R)); emit(op.i64_extend_i32_s); emit(op.i64_ne);
      emit(op.local_set(OF)); emit(op.local_get(OF)); emit(op.local_set(CF));
      emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); pfEmit();
      emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(SF));
      emit(op.local_get(R)); emit(op.local_set(ins.d));
    };

    // 一運算元的 mul／imul（EDX:EAX ← EAX × src）。div／idiv 不翻譯。
    const mulGx = (ins) => {
      if (ins.kind !== 'mul' && ins.kind !== 'imul1') throw new Error('translate: ' + ins.kind + ' not supported');
      const ext = ins.kind === 'mul' ? op.i64_extend_i32_u : op.i64_extend_i32_s;
      loadOp(ins.src, 32); emit(op.local_set(T1));
      // 高 32 位元先算（要用到舊的 EAX）
      emit(op.local_get(0)); emit(ext); emit(op.local_get(T1)); emit(ext); emit(op.i64_mul);
      emit(op.i64_const(32)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.local_set(T2));
      emit(op.local_get(0)); emit(ext); emit(op.local_get(T1)); emit(ext); emit(op.i64_mul);
      emit(op.i32_wrap_i64); emit(op.local_set(R));
      emit(op.local_get(R)); emit(op.local_set(0));
      emit(op.local_get(T2)); emit(op.local_set(2));
      // CF＝OF：mul 是高位元 ≠ 0；imul1 是高位元 ≠ 低位元的符號延伸
      if (ins.kind === 'mul') { emit(op.local_get(T2)); emit(op.i32_const(0)); emit(op.i32_ne); }
      else { emit(op.local_get(T2)); emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_s); emit(op.i32_ne); }
      emit(op.local_set(OF)); emit(op.local_get(OF)); emit(op.local_set(CF));
      emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); pfEmit();
      emit(op.local_get(R)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(SF));
    };

    // 8／16 位元 mul／imul／div／idiv：與直譯器 muldivSub 相同；除零、商溢位交給直譯器丟 SIGFPE（此時還沒改任何暫存器）。
    const muldivSubGx = (ins) => {
      const sz = ins.size, signed = ins.kind === 'imul1' || ins.kind === 'idiv';
      const mask = sz === 8 ? 0xff : 0xffff, sh = 32 - sz;
      const sext = () => { emit(op.i32_const(sh)); emit(op.i32_shl); emit(op.i32_const(sh)); emit(op.i32_shr_s); };
      if (sz === 8) loadOp(ins.src, 8); else loadOp16(ins.src);
      emit(op.i32_const(mask)); emit(op.i32_and); if (signed) sext(); emit(op.local_set(T1));
      const merge16 = (reg, valueFn) => { emit(op.local_get(reg)); emit(op.i32_const(-65536)); emit(op.i32_and); valueFn(); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.i32_or); emit(op.local_set(reg)); };
      if (ins.kind === 'mul' || ins.kind === 'imul1') {
        emit(op.local_get(0)); emit(op.i32_const(mask)); emit(op.i32_and); if (signed) sext();
        emit(op.local_get(T1)); emit(op.i32_mul); emit(op.local_set(T2));   // 乘積（32 位元裝得下）
        merge16(0, () => emit(op.local_get(T2)));
        if (sz === 16) merge16(2, () => { emit(op.local_get(T2)); emit(op.i32_const(16)); emit(op.i32_shr_u); });
        emit(op.local_get(T2)); emit(op.i32_const(mask)); emit(op.i32_and); emit(op.local_set(R));
        if (signed) { emit(op.local_get(T2)); sext(); emit(op.local_get(T2)); emit(op.i32_ne); }
        else { emit(op.local_get(T2)); emit(op.i32_const(sz)); emit(op.i32_shr_u); emit(op.i32_const(0)); emit(op.i32_ne); }
        emit(op.local_set(OF)); emit(op.local_get(OF)); emit(op.local_set(CF));
        emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); pfEmit();
        emit(op.local_get(R)); emit(op.i32_const(sz - 1)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(SF));
        return;
      }
      const why = 'div: 8/16-bit 除零或商溢位（直譯器丟 SIGFPE）';
      const dividend = () => {
        if (sz === 8) { emit(op.local_get(0)); if (signed) { emit(op.i32_const(16)); emit(op.i32_shl); emit(op.i32_const(16)); emit(op.i32_shr_s); } else { emit(op.i32_const(0xffff)); emit(op.i32_and); } }
        else { emit(op.local_get(2)); emit(op.i32_const(16)); emit(op.i32_shl); emit(op.local_get(0)); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.i32_or); }
      };
      dividend(); emit(op.local_set(T2));
      // 先擋除零與 INT_MIN / -1（wasm 除法會 trap）
      emit(op.local_get(T1)); emit(op.i32_eqz);
      if (signed) { emit(op.local_get(T1)); emit(op.i32_const(-1)); emit(op.i32_eq); emit(op.local_get(T2)); emit(op.i32_const(-2147483648)); emit(op.i32_eq); emit(op.i32_and); emit(op.i32_or); }
      emit(op.if_void); escapeEmit(ins, why); emit(op.else);
      emit(op.local_get(T2)); emit(op.local_get(T1)); emit(signed ? op.i32_div_s : op.i32_div_u); emit(op.local_set(R));
      // 商超出運算元寬度
      if (signed) { emit(op.local_get(R)); sext(); emit(op.local_get(R)); emit(op.i32_ne); }
      else { emit(op.local_get(R)); emit(op.i32_const(sz)); emit(op.i32_shr_u); emit(op.i32_const(0)); emit(op.i32_ne); }
      emit(op.if_void); escapeEmit(ins, why); emit(op.else);
      emit(op.local_get(T2)); emit(op.local_get(T1)); emit(signed ? op.i32_rem_s : op.i32_rem_u); emit(op.local_set(T2));
      if (sz === 8) merge16(0, () => { emit(op.local_get(T2)); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_const(8)); emit(op.i32_shl); emit(op.local_get(R)); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_or); });
      else { merge16(0, () => emit(op.local_get(R))); merge16(2, () => emit(op.local_get(T2))); }
      emit(op.end); emit(op.end);
    };

    // shld／shrd（0F A4／A5／AC／AD）：與直譯器相同；計數為 0 時什麼都不做（不寫目的地、不改旗標）；OF 固定為 0。
    // 計數是立即數時直接展開；是 CL 時在執行時判斷（c＝ECX&31，為 0 就跳過）。
    const shdGx = (ins) => {
      const compute = () => {   // 前提：B＝c（1..31）、T1＝目的地的值、T2＝來源的值
        if (ins.left) {
          emit(op.local_get(T1)); emit(op.local_get(B)); emit(op.i32_shl);
          emit(op.local_get(T2)); emit(op.i32_const(32)); emit(op.local_get(B)); emit(op.i32_sub); emit(op.i32_shr_u);
          emit(op.i32_or); emit(op.local_set(R));
          emit(op.local_get(T1)); emit(op.i32_const(32)); emit(op.local_get(B)); emit(op.i32_sub); emit(op.i32_shr_u);
          emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
        } else {
          emit(op.local_get(T1)); emit(op.local_get(B)); emit(op.i32_shr_u);
          emit(op.local_get(T2)); emit(op.i32_const(32)); emit(op.local_get(B)); emit(op.i32_sub); emit(op.i32_shl);
          emit(op.i32_or); emit(op.local_set(R));
          emit(op.local_get(T1)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_u);
          emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
        }
        emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF));
        emit(op.local_get(R)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(SF));
        emit(op.i32_const(0)); emit(op.local_set(OF));
        pfEmit();
        storeOp(ins.dst, 32, () => emit(op.local_get(R)));
      };
      if (ins.cnt.cl) {
        emit(op.local_get(1)); emit(op.i32_const(31)); emit(op.i32_and); emit(op.local_set(B));
        emit(op.local_get(B)); emit(op.if_void);
        loadOp(ins.dst, 32); emit(op.local_set(T1));
        loadOp(ins.src, 32); emit(op.local_set(T2));
        compute();
        emit(op.end);
        return;
      }
      const c = ins.cnt.imm & 31;
      if (c === 0) return;
      emit(op.i32_const(c)); emit(op.local_set(B));
      loadOp(ins.dst, 32); emit(op.local_set(T1));
      loadOp(ins.src, 32); emit(op.local_set(T2));
      compute();
    };

    // ---- 16 位元運算元（66 前綴）：只改低 16 位元；旗標用 16 位元的寬度（SF 看第 15 位元、CF／OF 用 16 位元）----
    const loadOp16 = (o2) => {
      switch (o2.k) {
        case 'r': emit(op.local_get(o2.r)); emit(op.i32_const(0xffff)); emit(op.i32_and); return;
        case 'i': emit(op.i32_const(o2.v & 0xffff)); return;
        case 'm': addrEmit(o2); nullGuard(2, 1); emit(op.i32_load16_u(0)); return;
        default: throw new Error('translate: 16-bit bad operand ' + o2.k);
      }
    };
    const storeOp16 = (o2, valueFn) => {
      switch (o2.k) {
        case 'r':
          emit(op.local_get(o2.r)); emit(op.i32_const(~0xffff)); emit(op.i32_and);
          valueFn(); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.i32_or);
          emit(op.local_set(o2.r));
          return;
        case 'm':
          addrEmit(o2); nullGuard(2, 2); memWrite = true; valueFn(); emit(op.i32_store16(0));
          return;
        default: throw new Error('translate: 16-bit bad destination ' + o2.k);
      }
    };
    const alu16Gx = (ins, need = FALL) => {
      if (shared && ins.lock && ins.write && ins.dst.k === 'm') {
        loadOp16(ins.src); emit(op.local_set(B)); atomicAluEmit(ins, 16, need); return;
      }
      // 前提：A＝目的地（16 位元）、B＝來源（16 位元）、R＝結果（16 位元）
      loadOp16(ins.dst); emit(op.local_set(A));
      loadOp16(ins.src); emit(op.local_set(B));
      const isSub = ins.alu === 'sub' || ins.alu === 'cmp' || ins.alu === 'sbb', carry = ins.alu === 'adc' || ins.alu === 'sbb';
      switch (ins.alu) {
        case 'add': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_add); break;
        case 'sub': case 'cmp': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub); break;
        case 'adc': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_add); emit(op.local_get(CF)); emit(op.i32_add); break;
        case 'sbb': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub); emit(op.local_get(CF)); emit(op.i32_sub); break;
        case 'and': case 'test': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_and); break;
        case 'or': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_or); break;
        case 'xor': emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor); break;
        default: throw new Error('translate: 16-bit alu ' + ins.alu + ' not translated');
      }
      // adc／sbb：遮罩前的結果第 16 位元就是進位／借位（含進位輸入時不能用 R<A 判斷）
      if (carry) { emit(op.local_tee(T1)); }
      emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
      if (need & FZ) { emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF)); }
      if (need & FS) { emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(SF)); }
      if (need & FP) pfEmit();
      if (!(need & (FC | FO))) { /* CF/OF dead */ }
      else if (carry) {
        if (need & FO) { emit(op.local_get(A)); emit(op.local_get(B)); if (!isSub) { emit(op.drop); emit(op.local_get(R)); } emit(op.i32_xor); emit(op.local_get(isSub ? A : B)); emit(op.local_get(R)); emit(op.i32_xor); emit(op.i32_and); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF)); }
        emit(op.local_get(T1)); emit(op.i32_const(16)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
      }
      else if (isSub) {
        // CF＝A<B（無號）；OF＝((A^B)&(A^R)) 的第 15 位元
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_lt_u); if (need & FC) emit(op.local_set(CF)); else emit(op.drop);
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor);
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);
        emit(op.i32_and); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); if (need & FO) emit(op.local_set(OF)); else emit(op.drop);
      } else if (ins.alu === 'add') {
        // CF＝R<A（無號，16 位元進位）；OF＝((A^R)&(B^R)) 的第 15 位元
        emit(op.local_get(R)); emit(op.local_get(A)); emit(op.i32_lt_u); if (need & FC) emit(op.local_set(CF)); else emit(op.drop);
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);
        emit(op.local_get(B)); emit(op.local_get(R)); emit(op.i32_xor);
        emit(op.i32_and); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); if (need & FO) emit(op.local_set(OF)); else emit(op.drop);
      } else {
        // and／or／xor／test：CF＝OF＝0
        if (need & FC) { emit(op.i32_const(0)); emit(op.local_set(CF)); } if (need & FO) { emit(op.i32_const(0)); emit(op.local_set(OF)); }
      }
      if (ins.write) storeOp16(ins.dst, () => emit(op.local_get(R)));
    };

    // 16 位元移位／旋轉（與直譯器的 shiftJS16 同一組公式；計數已遮成 0..31，含 CL、計數 >=16、ror）。
    // rol／ror 只改 CF／OF（ZF／SF／PF 不動）；計數為 0 時整個指令不做事（§2.206 補 CL，WinQuake 660 次 escape）。
    const shift16Gx = (ins) => {
      const variable = !!ins.cnt.cl;
      if (!variable && (ins.cnt.imm & 31) === 0) return;
      if (variable) { emit(op.local_get(1)); emit(op.i32_const(31)); emit(op.i32_and); }
      else emit(op.i32_const(ins.cnt.imm & 31));
      emit(op.local_set(B));
      loadOp16(ins.dst); emit(op.local_set(A));
      if (variable) { emit(op.local_get(B)); emit(op.if_void); }
      const kEmit = () => { emit(op.local_get(B)); emit(op.i32_const(15)); emit(op.i32_and); };
      switch (ins.kind) {
        case 'shl':   // R=(A<<c)&0xffff（c>=16 時 0）；CF=(A<<c)>>16&1（c>16 時 0）；OF=msb(R)^CF
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.i32_const(16)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and);
          emit(op.local_get(CF)); emit(op.i32_xor); emit(op.local_set(OF));
          break;
        case 'shr':   // R=A>>c（c>=16 時 0）；CF=A 的第 c-1 位元（c>16 時 0）；OF=msb(A)
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shr_u); emit(op.local_set(R));
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(A)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        case 'sar':   // sa=符號延伸 A（T2）；R=(sa>>c)&0xffff（c>=15 飽和）；CF=sa 第 c-1 位元；OF=0
          emit(op.local_get(A)); emit(op.i32_const(16)); emit(op.i32_shl); emit(op.i32_const(16)); emit(op.i32_shr_s); emit(op.local_set(T2));
          emit(op.local_get(T2)); emit(op.local_get(B)); emit(op.i32_shr_s); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(T2)); emit(op.local_get(B)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shr_s); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.i32_const(0)); emit(op.local_set(OF));
          break;
        case 'rol':   // k=c&15（k=0 時 R=A、CF/OF 仍依公式寫）
          emit(op.local_get(A)); kEmit(); emit(op.i32_shl);
          emit(op.local_get(A)); emit(op.i32_const(16)); kEmit(); emit(op.i32_sub); emit(op.i32_shr_u);
          emit(op.i32_or); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(R)); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and);
          emit(op.local_get(CF)); emit(op.i32_xor); emit(op.local_set(OF));
          break;
        case 'ror':
          emit(op.local_get(A)); kEmit(); emit(op.i32_shr_u);
          emit(op.local_get(A)); emit(op.i32_const(16)); kEmit(); emit(op.i32_sub); emit(op.i32_shl);
          emit(op.i32_or); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
          emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
          emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.local_get(R)); emit(op.i32_const(14)); emit(op.i32_shr_u); emit(op.i32_xor); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(OF));
          break;
        default: throw new Error('translate: bad 16-bit shift ' + ins.kind);
      }
      if (ins.kind !== 'rol' && ins.kind !== 'ror') {
        emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF));
        emit(op.local_get(R)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(SF));
        pfEmit();
      }
      storeOp16(ins.dst, () => emit(op.local_get(R)));
      if (variable) emit(op.end);
    };

    // 無號除法（F7 /6，32 位元）：除數為 0 或商超過 32 位元時，交給直譯器（它會丟出 SIGFPE 或溢位錯誤；此時還沒改任何暫存器）。
    // 否則商 → EAX、餘數 → EDX（64 位元運算；直譯器的語意相同，除法不影響旗標）。
    const divGx = (ins) => {
      loadOp(ins.src, 32); emit(op.local_set(T1));
      const n64 = () => {   // ((EDX<<32)|EAX)，無號 64 位元
        emit(op.local_get(2)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(0)); emit(op.i64_extend_i32_u); emit(op.i64_or);
      };
      const d64 = () => { emit(op.local_get(T1)); emit(op.i64_extend_i32_u); };
      emit(op.local_get(T1)); emit(op.i32_eqz); emit(op.if_void);
      escapeEmit(ins, 'div: divide by zero（直譯器丟 SIGFPE）');
      emit(op.else);
      n64(); d64(); emit(op.i64_div_u); emit(op.i64_const(32)); emit(op.i64_shr_u); emit(op.i32_wrap_i64);
      emit(op.if_void);
      escapeEmit(ins, 'div: quotient overflow（直譯器丟 SIGFPE）');
      emit(op.else);
      // 商與餘數都由原始的 EDX:EAX 算出，先放進暫存（R、T2），最後才寫回 EAX、EDX
      n64(); d64(); emit(op.i64_div_u); emit(op.i32_wrap_i64); emit(op.local_set(T2));
      n64(); d64(); emit(op.i64_rem_u); emit(op.i32_wrap_i64); emit(op.local_set(R));
      emit(op.local_get(T2)); emit(op.local_set(0));
      emit(op.local_get(R)); emit(op.local_set(2));
      emit(op.end);
      emit(op.end);
    };

    // 有號除法（F7 /7，32 位元）：被除數 EDX:EAX（有號 64 位元）、除數有號 32 位元，商 → EAX、餘數 → EDX（餘數與被除數同號）。
    // 除數為 0、商超出有號 32 位元、或 INT64_MIN/-1（wasm i64_div_s 會 trap）時交給直譯器（它丟 SIGFPE；此時還沒改任何暫存器）。
    // Diablo 標題透明表（diabloui idiv 三處，diablo138 escape 7533 次）靠這條路徑（HANDOFF 2.135）。
    const idivGx = (ins) => {
      loadOp(ins.src, 32); emit(op.local_set(T1));
      const n64 = () => {   // ((i64)(i32)EDX<<32) | (u32)EAX
        emit(op.local_get(2)); emit(op.i64_extend_i32_s); emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(0)); emit(op.i64_extend_i32_u); emit(op.i64_or);
      };
      const d64 = () => { emit(op.local_get(T1)); emit(op.i64_extend_i32_s); };
      emit(op.local_get(T1)); emit(op.i32_eqz); emit(op.if_void);
      escapeEmit(ins, 'idiv: divide by zero（直譯器丟 SIGFPE）');
      emit(op.else);
      // INT64_MIN / -1：EDX=0x80000000、EAX=0、除數=-1
      emit(op.local_get(2)); emit(op.i32_const(-2147483648)); emit(op.i32_eq);
      emit(op.local_get(0)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(T1)); emit(op.i32_const(-1)); emit(op.i32_eq); emit(op.i32_and);
      emit(op.if_void);
      escapeEmit(ins, 'idiv: quotient overflow（直譯器丟 SIGFPE）');
      emit(op.else);
      // 商是否超出有號 32 位元（先算商檢查，暫存器未改）
      n64(); d64(); emit(op.i64_div_s); emit(op.i64_const(2147483647)); emit(op.i64_gt_s);
      n64(); d64(); emit(op.i64_div_s); emit(op.i64_const(-2147483648)); emit(op.i64_lt_s);
      emit(op.i32_or); emit(op.if_void);
      escapeEmit(ins, 'idiv: quotient overflow（直譯器丟 SIGFPE）');
      emit(op.else);
      n64(); d64(); emit(op.i64_div_s); emit(op.i32_wrap_i64); emit(op.local_set(T2));
      n64(); d64(); emit(op.i64_rem_s); emit(op.i32_wrap_i64); emit(op.local_set(R));
      emit(op.local_get(T2)); emit(op.local_set(0));
      emit(op.local_get(R)); emit(op.local_set(2));
      emit(op.end);
      emit(op.end);
      emit(op.end);
    };

    // 16 位元 inc／dec：只改低 16 位元、高 16 位元保留；旗標依 16 位元、CF 不動（與直譯器相同）。
    // Smacker 音訊迴圈 inc r16（diablo138 escape 7384 次）靠這條路徑（HANDOFF 2.135）。
    // 16 位元 not／neg（WinQuake +0x5d410 每場約 43k escapes）：not 不動旗標；
    // neg＝0-x，旗標同 16 位元 sub（A=0、B=x、R 遮 16 位元後 setFlags）。
    const unary16Gx = (ins) => {
      if (shared && ins.lock && ins.dst.k === 'm') {
        if (ins.kind === 'not') { atomicRmwEmit(ins, ins.dst, 16, 'xor', () => emit(op.i32_const(0xffff)), () => {}); return; }
        atomicCasEmit(ins, ins.dst, 16, () => {
          emit(op.i32_const(0)); emit(op.local_get(A)); emit(op.i32_sub);
          emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
        }, () => { emit(op.local_get(A)); emit(op.local_set(B)); emit(op.i32_const(0)); emit(op.local_set(A)); setFlags('sub', 16, false, false); });
        return;
      }
      if (ins.kind === 'not') {
        storeOp16(ins.dst, () => { loadOp16(ins.dst); emit(op.i32_const(0xffff)); emit(op.i32_xor); });
        return;
      }
      emit(op.i32_const(0)); emit(op.local_set(A));
      loadOp16(ins.dst); emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub);
      emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
      setFlags('sub', 16, false, false);
      storeOp16(ins.dst, () => emit(op.local_get(R)));
    };

    const incdec16Gx = (ins, need = FALL) => {
      if (shared && ins.lock && ins.dst.k === 'm') {
        emit(op.i32_const(1)); emit(op.local_set(B));
        atomicRmwEmit(ins, ins.dst, 16, ins.delta < 0 ? 'sub' : 'add', () => emit(op.local_get(B)),
          atomicResultAfter(ins.delta < 0 ? 'sub' : 'add', 16, need, false, true));
        return;
      }
      loadOp16(ins.dst); emit(op.local_set(A));
      emit(op.i32_const(1)); emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(ins.delta < 0 ? op.i32_sub : op.i32_add);
      emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(R));
      setFlags(ins.delta < 0 ? 'sub' : 'add', 16, false, true, need);   // skipCF
      storeOp16(ins.dst, () => emit(op.local_get(R)));
    };

    // bsf／bsr（ins.cnt＝false）與 tzcnt／lzcnt（ins.cnt＝true）。語意與直譯器相同（見 x86_subset.js 的 bitscan）：
    //   bsf/bsr：來源為 0 → 只寫 ZF＝1，目的不變，其他旗標不動；否則 ZF＝0、目的＝位元索引、SF＝CF＝OF＝PF＝0。
    //   tzcnt/lzcnt：目的＝計數（來源為 0 時 32）；CF＝來源為 0；ZF＝結果為 0；SF＝OF＝PF＝0。
    // wasm 的 ctz／clz 在 0 時都是 32，所以計數可以直接用。
    const bitscanGx = (ins) => {
      loadOp(ins.src, 32); emit(op.local_set(T1));
      if (ins.cnt) {
        emit(op.local_get(T1)); emit(op.i32_eqz); emit(op.local_set(CF));   // CF＝來源為 0
        if (ins.rev) { emit(op.local_get(T1)); emit(op.i32_clz); }
        else { emit(op.local_get(T1)); emit(op.i32_ctz); }
        emit(op.local_set(ins.d));
        emit(op.local_get(ins.d)); emit(op.i32_eqz); emit(op.local_set(ZF));
        emit(op.i32_const(0)); emit(op.local_set(SF)); emit(op.i32_const(0)); emit(op.local_set(OF)); emit(op.i32_const(0)); emit(op.local_set(PFL)); pfClear();
        return;
      }
      emit(op.local_get(T1)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.i32_const(1)); emit(op.local_set(ZF));   // 來源為 0：只寫 ZF，目的不變
      emit(op.else);
      emit(op.i32_const(0)); emit(op.local_set(ZF));
      if (ins.rev) { emit(op.i32_const(31)); emit(op.local_get(T1)); emit(op.i32_clz); emit(op.i32_sub); }
      else { emit(op.local_get(T1)); emit(op.i32_ctz); }
      emit(op.local_set(ins.d));
      emit(op.i32_const(0)); emit(op.local_set(SF)); emit(op.i32_const(0)); emit(op.local_set(CF));
      emit(op.i32_const(0)); emit(op.local_set(OF)); emit(op.i32_const(0)); emit(op.local_set(PFL)); pfClear();
      emit(op.end);
    };

    // 旗標指令：clc／stc／cmc（CF）、cld／std（DF 在狀態區 slot 17）。
    const flagGx = (ins) => {
      switch (ins.which) {
        case 'clc': emit(op.i32_const(0)); emit(op.local_set(CF)); return;
        case 'stc': emit(op.i32_const(1)); emit(op.local_set(CF)); return;
        case 'cmc': emit(op.local_get(CF)); emit(op.i32_eqz); emit(op.local_set(CF)); return;
        case 'cld': emit(op.i32_const(S + 4 * 17)); emit(op.i32_const(0)); emit(op.i32_store(0)); return;
        case 'std': emit(op.i32_const(S + 4 * 17)); emit(op.i32_const(1)); emit(op.i32_store(0)); return;
        case 'cli': case 'sti': return;   // IF 未建模，no-op（HANDOFF 2.135）
        default: throw new Error('translate: flag op ' + ins.which + ' not translated');
      }
    };

    // 字串指令 movs／stos／lods／scas／cmps（8／16／32 位元；rep 與單次）。快速路徑條件（執行時判斷）：DF＝0、來源與目的的整段範圍都在客體 RAM 內
    // （位址 ≥4096、結束位址 ≤ cacheAddr−4，與直譯器的 checkAddr 一致）。條件不成立就逃脫給直譯器（它會在正確的元素丟出錯誤）。
    // 快速路徑是逐元素的迴圈，順序與直譯器相同（重疊時同樣的結果）；快速路徑不會出錯，所以不需要中途寫回狀態。
    // §2.175：lods／scas／cmps 原本在翻譯期 throw、整條指令逃脫直譯（Diablo 50 秒 lods 逃脫 236410 次、scas 91 次）；
    // scas／cmps 的旗標＝cmp（A＝acc／[ESI]、B＝[EDI]，R 遮罩到運算元大小後 setFlags），repe／repne 在 ECX-- 後看 ZF 停。
    const strOp = (ins) => {
      if (jitOff('strall') || (jitOff('str175') && (ins.kind === 'lods' || ins.kind === 'scas' || ins.kind === 'cmps')))
        throw new Error('translate: string op jitDisable');   // §2.192
      if (ins.kind !== 'movs' && ins.kind !== 'stos' && ins.kind !== 'lods' && ins.kind !== 'scas' && ins.kind !== 'cmps') throw new Error('translate: string op ' + ins.kind + ' not translated');
      if (ins.size !== 8 && ins.size !== 16 && ins.size !== 32) throw new Error('translate: string op size ' + ins.size + ' not translated');
      const sz = ins.size >> 3;
      const rep = ins.rep !== null && ins.rep !== undefined;
      const LIM = o.cacheAddr - 4;
      // 次數 n（rep＝ECX；單次＝1）→ T1
      if (rep) emit(op.local_get(1)); else emit(op.i32_const(1));
      emit(op.local_set(T1));
      // 整段範圍（i64）：start + n*sz ≤ LIM
      const rangeOk = (reg) => {
        emit(op.local_get(reg)); emit(op.i64_extend_i32_u);
        emit(op.local_get(T1)); emit(op.i64_extend_i32_u); emit(op.i64_const(sz)); emit(op.i64_mul); emit(op.i64_add);
        emit(op.i64_const(LIM)); emit(op.i64_le_u);
      };
      const floorOk = (reg) => { emit(op.local_get(reg)); emit(op.i32_const(4096)); emit(op.i32_ge_u); };
      const useSrc = ins.kind === 'movs' || ins.kind === 'lods' || ins.kind === 'cmps';
      const useDst = ins.kind !== 'lods';
      if (useSrc) { rangeOk(6); floorOk(6); emit(op.i32_and); }
      if (useDst) { rangeOk(7); if (useSrc) emit(op.i32_and); floorOk(7); emit(op.i32_and); }
      emit(op.i32_const(S + 4 * 17)); emit(op.i32_load(0)); emit(op.i32_eqz); emit(op.i32_and);   // DF＝0
      emit(op.if_void);
      if (ins.kind === 'movs' || ins.kind === 'stos') memWrite = true;
      const ldAt = (reg) => { emit(op.local_get(reg)); nullGuard(sz, 1); emit(sz === 1 ? op.i32_load8_u(0) : sz === 2 ? op.i32_load16_u(0) : op.i32_load(0)); };
      const accMasked = () => { emit(op.local_get(0)); if (sz < 4) { emit(op.i32_const(sz === 1 ? 0xff : 0xffff)); emit(op.i32_and); } };
      const body = () => {
        if (ins.kind === 'movs') {
          emit(op.local_get(7)); nullGuard(sz, 2);
          ldAt(6);
          emit(sz === 1 ? op.i32_store8(0) : sz === 2 ? op.i32_store16(0) : op.i32_store(0));
          emit(op.local_get(6)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(6));
          emit(op.local_get(7)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(7));
        } else if (ins.kind === 'stos') {
          emit(op.local_get(7)); nullGuard(sz, 2); emit(op.local_get(0));
          emit(sz === 1 ? op.i32_store8(0) : sz === 2 ? op.i32_store16(0) : op.i32_store(0));
          emit(op.local_get(7)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(7));
        } else if (ins.kind === 'lods') {
          ldAt(6); emit(op.local_set(A));
          if (sz === 4) { emit(op.local_get(A)); }
          else { emit(op.local_get(0)); emit(op.i32_const(sz === 1 ? -256 : -65536)); emit(op.i32_and); emit(op.local_get(A)); emit(op.i32_or); }
          emit(op.local_set(0));
          emit(op.local_get(6)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(6));
        } else {   // scas／cmps：cmp A,B 後推進指標（與直譯器 stepStr 相同順序）
          if (ins.kind === 'scas') accMasked(); else ldAt(6);
          emit(op.local_set(A));
          ldAt(7); emit(op.local_set(B));
          emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub);
          if (sz < 4) { emit(op.i32_const(sz === 1 ? 0xff : 0xffff)); emit(op.i32_and); }
          emit(op.local_set(R));
          setFlags('cmp', ins.size, false, false);
          if (ins.kind === 'cmps') { emit(op.local_get(6)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(6)); }
          emit(op.local_get(7)); emit(op.i32_const(sz)); emit(op.i32_add); emit(op.local_set(7));
        }
      };
      if (rep) {
        emit(op.block); emit(op.loop);
        emit(op.local_get(1)); emit(op.i32_eqz); emit(op.br_if(1));
        body();
        emit(op.local_get(1)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(1));
        if (ins.kind === 'cmps' || ins.kind === 'scas') {   // repe（rep）ZF=0 停、repne ZF=1 停（直譯器 stepStr）
          emit(op.local_get(ZF)); if (ins.rep !== 'repne') emit(op.i32_eqz);
          emit(op.br_if(1));
        }
        emit(op.br(0));
        emit(op.end); emit(op.end);
      } else {
        body();
      }
      emit(op.else);
      escapeEmit(ins, 'string op: 範圍或 DF 不在快速路徑，交給直譯器');
      emit(op.end);
    };

    // xadd r/m, r（8/16/32）：A＝舊目的、B＝來源；R＝和；來源寫回舊值；旗標同 add。
    // EA 只算一次（來源同時是 base/index 時寫回不得改變目的位址，與直譯器同步修正）。
    const xaddGx = (ins) => {
      const size = ins.size;
      loadOperand(ins.src, size); emit(op.local_set(B));
      if (ins.dst.k === 'm' && shared) {
        atomicRmwEmit(ins, ins.dst, size, 'add', () => emit(op.local_get(B)), () => {
          atomicResultAfter('add', size, FALL)();
          storeOperand(ins.src, size, () => emit(op.local_get(A)));
        });
        return;
      }
      if (ins.dst.k === 'm') {
        addrEmit(ins.dst); nullGuard(size >> 3, 1); emit(op.local_set(EA)); eaCacheKey = null;
        emit(op.local_get(EA)); emit(size === 8 ? op.i32_load8_u(0) : size === 16 ? op.i32_load16_u(0) : op.i32_load(0));
        emit(op.local_set(A));
        atomicResultAfter('add', size, FALL)();
        storeOperand(ins.src, size, () => emit(op.local_get(A)));
        emit(op.local_get(EA)); nullGuard(size >> 3, 2); memWrite = true; emit(op.local_get(R));
        emit(size === 8 ? op.i32_store8(0) : size === 16 ? op.i32_store16(0) : op.i32_store(0));
        return;
      }
      loadOperand(ins.dst, size); emit(op.local_set(A));
      atomicResultAfter('add', size, FALL)();
      storeOperand(ins.src, size, () => emit(op.local_get(A)));
      storeOperand(ins.dst, size, () => emit(op.local_get(R)));
    };
    // cmpxchg r/m, r（8/16/32）：比較累加器（AL/AX/EAX）與目的；相等（ZF）→ 目的＝來源；
    // 不等 → 累加器＝舊目的，且不寫目的（舊版寫回同值，共享時會蓋掉另一緒的值，與直譯器同步修正）。
    const cmpxchgGx = (ins) => {
      const size = ins.size;
      emit(op.local_get(0)); if (size < 32) { emit(op.i32_const(maskOf(size))); emit(op.i32_and); } emit(op.local_set(T2));   // T2＝累加器
      loadOperand(ins.src, size); emit(op.local_set(B));   // B＝來源
      const finish = () => {   // A＝舊目的；算旗標（A/B/R 約定：A=累加器、B=舊目的），不等時累加器寫回舊值
        emit(op.local_get(A)); emit(op.local_set(T1));
        emit(op.local_get(T2)); emit(op.local_set(A));
        emit(op.local_get(T1)); emit(op.local_set(B));
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_sub);
        if (size < 32) { emit(op.i32_const(maskOf(size))); emit(op.i32_and); }
        emit(op.local_set(R)); setFlags('cmp', size, false, false);
        emit(op.local_get(ZF)); emit(op.if_void); emit(op.else);
        storeOperand({ k: size === 8 ? 'r8' : 'r', r: 0 }, size, () => emit(op.local_get(T1)));
        emit(op.end);
      };
      if (ins.dst.k === 'm' && shared) {
        atomicRmwEmit(ins, ins.dst, size, 'cmpxchg',
          () => { emit(op.local_get(T2)); emit(op.local_get(B)); }, finish);
        return;
      }
      if (ins.dst.k === 'm') {   // EA 只算一次；guard need=3 與直譯器 checkSpan(RW) 一致
        addrEmit(ins.dst); nullGuard(size >> 3, 3); emit(op.local_set(EA)); eaCacheKey = null;
        emit(op.local_get(EA));
        emit(size === 8 ? op.i32_load8_u(0) : size === 16 ? op.i32_load16_u(0) : op.i32_load(0));
        emit(op.local_set(A));   // A＝舊目的
        emit(op.local_get(A)); emit(op.local_get(T2)); emit(op.i32_eq); emit(op.if_void);
        memWrite = true;
        emit(op.local_get(EA)); emit(op.local_get(B));
        emit(size === 8 ? op.i32_store8(0) : size === 16 ? op.i32_store16(0) : op.i32_store(0));
        emit(op.end);
      } else {
        loadOperand(ins.dst, size); emit(op.local_set(A));
        emit(op.local_get(A)); emit(op.local_get(T2)); emit(op.i32_eq); emit(op.if_void);
        storeOperand(ins.dst, size, () => emit(op.local_get(B)));
        emit(op.end);
      }
      finish();
    };
    // bt／bts／btr／btc：CF＝被測位元，修改形式再寫回（只寫 CF，其餘旗標不動，與直譯器相同）。
    // 暫存器目的：位元號＝立即數或來源暫存器的低 5 位元。
    // 記憶體目的（位元字串）：立即數形式位址不移動；暫存器形式位元偏移可超出運算元，
    // 位址 += (off >> 5) << 2（算術右移，負偏移往低位址），bit＝off & 31。
    // 守衛與直譯器相同：先查基底位址，再查移動後的位址（含末位元組）。
    const btGx = (ins) => {
      if (ins.kind !== 'bt' && ins.kind !== 'bts' && ins.kind !== 'btr' && ins.kind !== 'btc') {
        throw new Error('translate: bt kind ' + ins.kind + ' not translated');
      }
      if (ins.dst.k === 'm') {
        const need = ins.kind === 'bt' ? 1 : 3;   // 修改形式讀寫都要有權限
        if (ins.imm !== null) {
          emit(op.i32_const(ins.imm & 31)); emit(op.local_set(B));
          addrEmit(ins.dst); nullGuard(4, need); emit(op.local_set(EA));
        } else {
          loadOp(ins.src, 32); emit(op.local_set(A));   // off（有號）；先存起來，位址計算可能用到同一個暫存器
          addrEmit(ins.dst); nullGuard(4, need);
          emit(op.local_get(A)); emit(op.i32_const(5)); emit(op.i32_shr_s);
          emit(op.i32_const(2)); emit(op.i32_shl); emit(op.i32_add);
          nullGuard(4, need); emit(op.local_set(EA));
          emit(op.local_get(A)); emit(op.i32_const(31)); emit(op.i32_and); emit(op.local_set(B));
        }
        if (shared && ins.lock && ins.kind !== 'bt') {   // LOCK bts/btr/btc [mem]：EA 已含位元字串位移
          emit(op.i32_const(1)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.local_set(T1));   // 位元遮罩
          const kind = ins.kind === 'bts' ? 'or' : ins.kind === 'btr' ? 'and' : 'xor';
          atomicRmwAtEa(ins, 32, kind,
            () => { emit(op.local_get(T1)); if (ins.kind === 'btr') { emit(op.i32_const(-1)); emit(op.i32_xor); } },
            () => { emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF)); });
          return;
        }
        emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_set(R));   // 被測的 32 位元字
        emit(op.local_get(R)); emit(op.local_get(B)); emit(op.i32_shr_u);
        emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
        if (ins.kind === 'bt') return;
        memWrite = true;
        emit(op.i32_const(1)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.local_set(T1));   // 位元遮罩
        emit(op.local_get(EA)); emit(op.local_get(R));
        if (ins.kind === 'bts') { emit(op.local_get(T1)); emit(op.i32_or); }
        else if (ins.kind === 'btr') { emit(op.local_get(T1)); emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and); }
        else { emit(op.local_get(T1)); emit(op.i32_xor); }   // btc
        emit(op.i32_store(0));
        return;
      }
      if (ins.dst.k !== 'r') throw new Error('translate: bt dst ' + ins.dst.k + ' not translated');
      if (ins.imm !== null) emit(op.i32_const(ins.imm & 31));
      else { loadOp(ins.src, 32); emit(op.i32_const(31)); emit(op.i32_and); }
      emit(op.local_set(B));
      emit(op.local_get(ins.dst.r)); emit(op.local_get(B)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(CF));
      if (ins.kind === 'bt') return;
      emit(op.i32_const(1)); emit(op.local_get(B)); emit(op.i32_shl); emit(op.local_set(T1));   // 位元遮罩
      emit(op.local_get(ins.dst.r));
      switch (ins.kind) {
        case 'bts': emit(op.local_get(T1)); emit(op.i32_or); break;
        case 'btr': emit(op.local_get(T1)); emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and); break;
        case 'btc': emit(op.local_get(T1)); emit(op.i32_xor); break;
        default: throw new Error('translate: bt kind ' + ins.kind + ' not translated');
      }
      emit(op.local_set(ins.dst.r));
    };
    // cmpxchg8b m64：比較 EDX:EAX 與記憶體的 64 位元；相等 → 記憶體＝ECX:EBX、ZF＝1；不等 → EDX:EAX＝記憶體、ZF＝0（旗標為直譯器的常數結果）。
    const cmpxchg8bGx = (ins) => {
      addrEmit(ins.dst); nullGuard(8, 3); emit(op.local_set(T2));
      if (shared) {   // 8 對齊：單一 i64 atomic cmpxchg；未對齊 escape 直譯器（plain，限制見 x86_subset）
        memWrite = true; eaCacheKey = null;
        emit(op.local_get(T2)); emit(op.i32_const(7)); emit(op.i32_and); emit(op.if_void);
        escapeEmit(ins, 'atomic: unaligned cmpxchg8b 交給直譯器');
        emit(op.else);
        const push64 = (hi, lo) => {
          emit(op.local_get(hi)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
          emit(op.local_get(lo)); emit(op.i64_extend_i32_u); emit(op.i64_or);
        };
        emit(op.local_get(T2)); push64(2, 0); push64(1, 3);   // expected=EDX:EAX，replacement=ECX:EBX
        emit(op.i64_atomic_rmw_cmpxchg(0)); emit(op.local_set(NLOCALS));   // 舊值（i64 local 51）
        emit(op.local_get(NLOCALS)); push64(2, 0); emit(op.i64_eq); emit(op.local_set(R));   // R＝成功？
        emit(op.local_get(R)); emit(op.if_void);
        emit(op.i32_const(0)); emit(op.local_set(A)); emit(op.i32_const(0)); emit(op.local_set(B)); emit(op.i32_const(0)); emit(op.local_set(R));
        setFlags('cmp', 32, false, false);
        emit(op.else);
        emit(op.local_get(NLOCALS)); emit(op.i32_wrap_i64); emit(op.local_set(0));
        emit(op.local_get(NLOCALS)); emit(op.i64_const(32)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.local_set(2));
        emit(op.i32_const(1)); emit(op.local_set(A)); emit(op.i32_const(0)); emit(op.local_set(B)); emit(op.i32_const(1)); emit(op.local_set(R));
        setFlags('cmp', 32, false, false);
        emit(op.end); emit(op.end);
        return;
      }
      emit(op.local_get(T2)); emit(op.i32_load(0)); emit(op.local_set(A));
      emit(op.local_get(T2)); emit(op.i32_load(4)); emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(0)); emit(op.i32_eq);
      emit(op.local_get(B)); emit(op.local_get(2)); emit(op.i32_eq); emit(op.i32_and); emit(op.local_set(R));
      emit(op.local_get(R)); emit(op.if_void);
      memWrite = true;
      emit(op.local_get(T2)); emit(op.local_get(3)); emit(op.i32_store(0));
      emit(op.local_get(T2)); emit(op.local_get(1)); emit(op.i32_store(4));
      emit(op.i32_const(0)); emit(op.local_set(A)); emit(op.i32_const(0)); emit(op.local_set(B)); emit(op.i32_const(0)); emit(op.local_set(R));
      setFlags('cmp', 32, false, false);
      emit(op.else);
      emit(op.local_get(A)); emit(op.local_set(0)); emit(op.local_get(B)); emit(op.local_set(2));
      emit(op.i32_const(1)); emit(op.local_set(A)); emit(op.i32_const(0)); emit(op.local_set(B)); emit(op.i32_const(1)); emit(op.local_set(R));
      setFlags('cmp', 32, false, false);
      emit(op.end);
    };
    // rdtsc：計數器在狀態區 slot 25（與直譯器共用）：先加一再讀，EDX＝0
    const rdtscGx = (ins) => {
      const RS = S + 4 * 25;
      emit(op.i32_const(RS)); emit(op.i32_const(RS)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.i32_const(RS)); emit(op.i32_load(0)); emit(op.local_set(0));
      emit(op.i32_const(0)); emit(op.local_set(2));
    };

    // SSE／SSE2 整數 lane 與搬移類 inline（語意與 x86_subset.js execSse 相同；浮點運算、打包 byte/word
    // 運算與移位仍逃脫）。XMM0..7 在狀態區 slot 32..63，直接讀寫狀態區；來源先快照到 X0..X3、
    // dst 快照到 A/B/R/T1，所以 dst＝src（xorps xmm0,xmm0、unpck 自我交錯）也正確。
    // 寫 XMM 是寫狀態區記憶體：memWrite=true，避免越界重跑時 paddd／pxor 這類非冪等指令被執行兩次。
    const sseGx = (ins) => {
      const b2 = ins.b2, pfx = ins.pfx, reg = ins.reg, rm = ins.rm;
      // 0F 38／0F 3A／3DNow! 與用到 MM 暫存器的形式交給直譯器（這裡只翻譯 XMM 形式）
      const usesMm = (pfx === '' && ((b2 >= 0x60 && b2 <= 0x7f) || b2 === 0xc4 || b2 === 0xc5 || b2 >= 0xd1))
        || ((b2 === 0x2a || b2 === 0x2c || b2 === 0x2d) && (pfx === '' || pfx === '66')) || (b2 === 0xd6 && pfx !== '66');
      // MMX 的四種搬移（movq 6f／7f、movd 6e／7e）照樣翻譯，只是暫存器換到 MM0..7（slot 128 起）
      const mmMove = pfx === '' && (b2 === 0x6f || b2 === 0x7f || b2 === 0x6e || b2 === 0x7e);
      if (ins.map || (usesMm && !mmMove)) throw new Error('translate: unsupported general op sse');
      const xA = (r, i) => S + 4 * ((usesMm ? 128 : 32) + 4 * r + i);
      const loadX = (r, i) => { emit(op.i32_const(xA(r, i))); emit(op.i32_load(0)); };
      const storeX = (r, i, valFn) => { emit(op.i32_const(xA(r, i))); valFn(); emit(op.i32_store(0)); };
      const zero = () => emit(op.i32_const(0));
      const ea = (sz, need) => { addrEmit(rm); nullGuard(sz, need); emit(op.local_set(EA)); };
      // 來源快照到 X0..X3：rm 是 xmm 時讀狀態區；記憶體時只讀 sz 位元組，其餘 lane 清零
      const snapSrc = (sz) => {
        if (rm.k === 'r') { for (let i = 0; i < 4; i++) { loadX(rm.r, i); emit(op.local_set(X0 + i)); } return; }
        ea(sz, 1);
        for (let i = 0; i < 4; i++) {
          if (4 * i < sz) { emit(op.local_get(EA)); emit(op.i32_load(4 * i)); } else zero();
          emit(op.local_set(X0 + i));
        }
      };
      const DSTL = [A, B, R, T1];
      const snapDst = () => { for (let i = 0; i < 4; i++) { loadX(reg, i); emit(op.local_set(DSTL[i])); } };
      // lanes：每 lane 一個 valFn（null＝不動該 lane）
      const putLanes = (lanes) => { lanes.forEach((fn, i) => { if (fn) storeX(reg, i, fn); }); };
      const srcLane = (i) => () => emit(op.local_get(X0 + i));
      const storeMem = (sz, lane0) => {   // dst 的 lane0.. 存到記憶體（sz 位元組）
        ea(sz, 2); memWrite = true;
        for (let i = 0; i < sz / 4; i++) { emit(op.local_get(EA)); loadX(reg, lane0 + i); emit(op.i32_store(4 * i)); }
      };
      memWrite = true;
      const is = (list, pfxs) => list.includes(b2) && pfxs.includes(pfx);
      if (is([0x10, 0x28], ['', '66']) || is([0x6f], ['66', 'f3']) || is([0xf0], ['f2'])) {
        snapSrc(16); putLanes([0, 1, 2, 3].map(srcLane)); return;   // movups/movaps/movdqa/movdqu/lddqu
      }
      if (is([0x11, 0x29, 0x2b], ['', '66']) || is([0x7f], ['66', 'f3']) || is([0xe7], ['66'])) {
        if (rm.k === 'r') { for (let i = 0; i < 4; i++) storeX(rm.r, i, () => loadX(reg, i)); }
        else storeMem(16, 0);
        return;   // movups/movaps/movntps/movdqa/movdqu/movntdq 存出
      }
      if (b2 === 0x10 && pfx === 'f3') {   // movss 載入：rm=xmm 只換 lane0；記憶體形式高 lane 清零
        if (rm.k === 'r') storeX(reg, 0, () => loadX(rm.r, 0));
        else { snapSrc(4); putLanes([srcLane(0), zero, zero, zero]); }
        return;
      }
      if (b2 === 0x10 && pfx === 'f2') {   // movsd 載入：同上，64 位元
        if (rm.k === 'r') { storeX(reg, 0, () => loadX(rm.r, 0)); storeX(reg, 1, () => loadX(rm.r, 1)); }
        else { snapSrc(8); putLanes([srcLane(0), srcLane(1), zero, zero]); }
        return;
      }
      if (b2 === 0x11 && (pfx === 'f3' || pfx === 'f2')) {   // movss／movsd 存出（低 32／64 位元）
        const sz = pfx === 'f3' ? 4 : 8;
        if (rm.k === 'r') { for (let i = 0; i < sz / 4; i++) storeX(rm.r, i, () => loadX(reg, i)); }
        else storeMem(sz, 0);
        return;
      }
      if ((b2 === 0x6f && pfx === '') || (b2 === 0x7e && pfx === 'f3') || (b2 === 0xd6 && pfx === 'f2')) {
        snapSrc(8); putLanes([srcLane(0), srcLane(1), zero, zero]); return;   // movq 載入（高 64 位元清零）
      }
      if ((b2 === 0x7f && pfx === '') || (b2 === 0xd6 && pfx === '66')) {   // movq 存出
        if (rm.k === 'r') { storeX(rm.r, 0, () => loadX(reg, 0)); storeX(rm.r, 1, () => loadX(reg, 1)); storeX(rm.r, 2, zero); storeX(rm.r, 3, zero); }
        else storeMem(8, 0);
        return;
      }
      if (b2 === 0x6e && (pfx === '' || pfx === '66')) {   // movd xmm, r/m32（rm 是 GPR／記憶體）
        if (rm.k === 'r') putLanes([() => emit(op.local_get(rm.r)), zero, zero, zero]);
        else { snapSrc(4); putLanes([srcLane(0), zero, zero, zero]); }
        return;
      }
      if (b2 === 0x7e && (pfx === '' || pfx === '66')) {   // movd r/m32, xmm
        if (rm.k === 'r') { loadX(reg, 0); emit(op.local_set(rm.r)); }
        else storeMem(4, 0);
        return;
      }
      // lane32 二元運算：and/andn/or/xor（ps/pd 與 pand 系）、paddd/psubd/pcmpgtd/pcmpeqd
      const laneOp = { 0x54: 'and', 0xdb: 'and', 0x55: 'andn', 0xdf: 'andn', 0x56: 'or', 0xeb: 'or',
        0x57: 'xor', 0xef: 'xor', 0xfe: 'add', 0xfa: 'sub', 0x66: 'cmpgt', 0x76: 'cmpeq' }[b2];
      if (laneOp && (b2 < 0x60 ? (pfx === '' || pfx === '66') : pfx === '66')) {
        snapSrc(16); snapDst();
        putLanes([0, 1, 2, 3].map((i) => () => {
          if (laneOp === 'cmpgt' || laneOp === 'cmpeq') {
            emit(op.i32_const(-1)); emit(op.i32_const(0));
            if (laneOp === 'cmpgt') { emit(op.local_get(X0 + i)); emit(op.local_get(DSTL[i])); emit(op.i32_lt_s); }
            else { emit(op.local_get(DSTL[i])); emit(op.local_get(X0 + i)); emit(op.i32_eq); }
            emit(op.select); return;
          }
          emit(op.local_get(DSTL[i]));
          if (laneOp === 'andn') { emit(op.i32_const(-1)); emit(op.i32_xor); }
          emit(op.local_get(X0 + i));
          emit({ and: op.i32_and, andn: op.i32_and, or: op.i32_or, xor: op.i32_xor, add: op.i32_add, sub: op.i32_sub }[laneOp]);
        }));
        return;
      }
      // lane 重排（unpck／punpckdq／shuf／dup）：lanes 描述每 lane 取 dst 或 src 的哪一 lane
      let lanes = null, srcSz = 16;
      const imm = ins.imm | 0;
      if (b2 === 0x14 && pfx === '') lanes = [['d', 0], ['s', 0], ['d', 1], ['s', 1]];
      else if (b2 === 0x15 && pfx === '') lanes = [['d', 2], ['s', 2], ['d', 3], ['s', 3]];
      else if ((b2 === 0x14 || b2 === 0x6c) && pfx === '66') lanes = [['d', 0], ['d', 1], ['s', 0], ['s', 1]];
      else if ((b2 === 0x15 || b2 === 0x6d) && pfx === '66') lanes = [['d', 2], ['d', 3], ['s', 2], ['s', 3]];
      else if (b2 === 0x62 && pfx === '66') lanes = [['d', 0], ['s', 0], ['d', 1], ['s', 1]];
      else if (b2 === 0x6a && pfx === '66') lanes = [['d', 2], ['s', 2], ['d', 3], ['s', 3]];
      else if (b2 === 0xc6 && pfx === '') lanes = [['d', imm & 3], ['d', (imm >> 2) & 3], ['s', (imm >> 4) & 3], ['s', (imm >> 6) & 3]];
      else if (b2 === 0xc6 && pfx === '66') lanes = [['d', 2 * (imm & 1)], ['d', 2 * (imm & 1) + 1], ['s', 2 * ((imm >> 1) & 1)], ['s', 2 * ((imm >> 1) & 1) + 1]];
      else if (b2 === 0x70 && pfx === '66') lanes = [['s', imm & 3], ['s', (imm >> 2) & 3], ['s', (imm >> 4) & 3], ['s', (imm >> 6) & 3]];
      else if (b2 === 0x12 && pfx === 'f3') lanes = [['s', 0], ['s', 0], ['s', 2], ['s', 2]];
      else if (b2 === 0x16 && pfx === 'f3') lanes = [['s', 1], ['s', 1], ['s', 3], ['s', 3]];
      else if (b2 === 0x12 && pfx === 'f2') { lanes = [['s', 0], ['s', 1], ['s', 0], ['s', 1]]; srcSz = 8; }   // movddup
      else if (b2 === 0x12 && pfx === '66') { lanes = [['s', 0], ['s', 1], ['d', 2], ['d', 3]]; srcSz = 8; }   // movlpd：高半不動
      else if (b2 === 0x12 && pfx === '') { lanes = rm.k === 'r' ? [['s', 2], ['s', 3], ['d', 2], ['d', 3]] : [['s', 0], ['s', 1], ['d', 2], ['d', 3]]; srcSz = 8; }
      else if (b2 === 0x16 && pfx === '') { lanes = [['d', 0], ['d', 1], ['s', 0], ['s', 1]]; srcSz = 8; }
      if (lanes) {
        snapSrc(srcSz); snapDst();
        putLanes(lanes.map(([w, i]) => () => emit(op.local_get(w === 'd' ? DSTL[i] : X0 + i))));
        return;
      }
      if ((b2 === 0x13 || b2 === 0x17) && pfx === '' && rm.k === 'm') {   // movlps／movhps 存出
        storeMem(8, b2 === 0x13 ? 0 : 2); return;
      }
      if (b2 === 0x50 && (pfx === '' || pfx === '66')) {   // movmskps／movmskpd → GPR
        snapSrc(16);
        const terms = pfx === '66' ? [[1, 0], [3, 1]] : [[0, 0], [1, 1], [2, 2], [3, 3]];
        terms.forEach(([lane, bit], n) => {
          emit(op.local_get(X0 + lane)); emit(op.i32_const(31)); emit(op.i32_shr_u);
          if (bit) { emit(op.i32_const(bit)); emit(op.i32_shl); }
          if (n) emit(op.i32_or);
        });
        emit(op.local_set(reg)); return;
      }
      if (b2 === 0xd7 && pfx === '66') {   // pmovmskb → GPR（16 個 byte 的符號位元）
        snapSrc(16);
        for (let i = 0; i < 16; i++) {
          emit(op.local_get(X0 + (i >> 2))); emit(op.i32_const(8 * (i & 3) + 7)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and);
          if (i) { emit(op.i32_const(i)); emit(op.i32_shl); emit(op.i32_or); }
        }
        emit(op.local_set(reg)); return;
      }
      if (b2 === 0x2e || b2 === 0x2f) {
        // ucomiss／comiss（無前綴）、ucomisd／comisd（66）：ZF／PF／CF，SF、OF 清零（與直譯器相同）。
        // f32 先提升到 f64 再比（提升保序、保相等、保 NaN）；NaN 參與時 unordered：ZF＝PF＝CF＝1。
        const sd = pfx === '66';
        const loadF = (r) => {   // xmm r 的低 32／64 位元 → f64 推到堆疊
          if (sd) {
            loadX(r, 0); emit(op.i64_extend_i32_u);
            loadX(r, 1); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl); emit(op.i64_or);
            emit(op.f64_reinterpret_i64);
          } else { loadX(r, 0); emit(op.f32_reinterpret_i32); emit(op.f64_promote_f32); }
        };
        loadF(reg); emit(op.local_set(F0));
        if (rm.k === 'r') loadF(rm.r);
        else {
          addrEmit(rm); nullGuard(sd ? 8 : 4, 1);
          emit(sd ? op.f64_load(0) : op.f32_load(0));
          if (!sd) emit(op.f64_promote_f32);
        }
        emit(op.local_set(F1));
        emit(op.local_get(F0)); emit(op.local_get(F0)); emit(op.f64_ne);   // a 是 NaN
        emit(op.local_get(F1)); emit(op.local_get(F1)); emit(op.f64_ne);   // b 是 NaN
        emit(op.i32_or); emit(op.local_set(PFL)); pfClear();               // PF＝unordered
        emit(op.local_get(PFL));
        emit(op.local_get(F0)); emit(op.local_get(F1)); emit(op.f64_eq); emit(op.i32_or);
        emit(op.local_set(ZF));
        emit(op.local_get(PFL));
        emit(op.local_get(F0)); emit(op.local_get(F1)); emit(op.f64_lt); emit(op.i32_or);
        emit(op.local_set(CF));
        emit(op.i32_const(0)); emit(op.local_set(SF));
        emit(op.i32_const(0)); emit(op.local_set(OF));
        return;
      }
      throw new Error('translate: unsupported general op sse ' + (pfx ? pfx + ' ' : '') + '0f' + b2.toString(16));
    };
    const emitGx = (ins, needIn = FALL) => {
      const need = jitOff('gxflags') ? FALL : needIn;   // §2.273 jitDisable=gxflags 回全旗標（A/B）
      // 16 位元的 ALU、mov、立即數移位已翻譯；其餘 16 位元形式丟出翻譯錯誤，單一指令改走逃脫。
      if (ins.size === 16 && ins.k === 'shift') { shift16Gx(ins); return; }
      if (ins.size === 16 && ins.k === 'alu') { alu16Gx(ins, need); return; }
      if (ins.size === 16 && ins.k === 'mov') { storeOp16(ins.dst, () => loadOp16(ins.src)); return; }
      if (ins.size === 16 && ins.k === 'incdec') { incdec16Gx(ins, need); return; }
      if (ins.size === 16 && ins.k === 'unary') { unary16Gx(ins); return; }
      if (ins.size === 16 && ins.k === 'xchg') {
        if (shared && (ins.a.k === 'm' || ins.b.k === 'm')) {   // xchg 記憶體形式隱含 LOCK
          const m = ins.a.k === 'm' ? ins.a : ins.b, r = ins.a.k === 'm' ? ins.b : ins.a;
          loadOp16(r); emit(op.local_set(B));
          atomicRmwEmit(ins, m, 16, 'xchg', () => emit(op.local_get(B)),
            () => storeOp16(r, () => emit(op.local_get(A))));
          return;
        }
        loadOp16(ins.a); emit(op.local_set(A));
        loadOp16(ins.b); emit(op.local_set(B));
        if (ins.a.k === 'm') {
          storeOp16(ins.a, () => emit(op.local_get(B)));
          storeOp16(ins.b, () => emit(op.local_get(A)));
        } else {
          storeOp16(ins.b, () => emit(op.local_get(A)));
          storeOp16(ins.a, () => emit(op.local_get(B)));
        }
        return;
      }
      if ((ins.size === 16 || ins.o16) && ins.k !== 'movseg' && ins.k !== 'muldiv') throw new Error('translate: 16-bit operand not translated');   // movseg 自行處理 66 前綴
      switch (ins.k) {
        case 'alu': aluGx(ins, need); return;
        case 'incdec': incdecGx(ins, need); return;
        case 'mov': storeOp(ins.dst, ins.size, () => loadOp(ins.src, ins.size)); return;
        case 'lea': addrEmit(ins.mem); emit(op.local_set(ins.d)); return;
        case 'xchg':
          if (shared && (ins.a.k === 'm' || ins.b.k === 'm')) {   // xchg 記憶體形式隱含 LOCK
            const m = ins.a.k === 'm' ? ins.a : ins.b, r = ins.a.k === 'm' ? ins.b : ins.a;
            loadOp(r, ins.size); emit(op.local_set(B));
            atomicRmwEmit(ins, m, ins.size, 'xchg', () => emit(op.local_get(B)),
              () => storeOp(r, ins.size, () => emit(op.local_get(A))));
            return;
          }
          loadOp(ins.a, ins.size); emit(op.local_set(A));
          loadOp(ins.b, ins.size); emit(op.local_set(B));
          // 先寫記憶體運算元（位址用寫入前的暫存器值），再寫暫存器
          if (ins.a.k === 'm') {
            storeOp(ins.a, ins.size, () => emit(op.local_get(B)));
            storeOp(ins.b, ins.size, () => emit(op.local_get(A)));
          } else {
            storeOp(ins.b, ins.size, () => emit(op.local_get(A)));
            storeOp(ins.a, ins.size, () => emit(op.local_get(B)));
          }
          return;
        case 'movx':
          storeOp({ k: 'r', r: ins.d }, 32, () => {
            loadOp(ins.src, 8);
            if (ins.signed) { emit(op.i32_const(24)); emit(op.i32_shl); emit(op.i32_const(24)); emit(op.i32_shr_s); }
          });
          return;
        case 'movseg': {
          // 讀取：mov r/m16, sreg（gs 選擇子在狀態區 slot 16、fs 在 21；ES／CS／SS／DS 為 0）；暫存器與記憶體目的地都翻譯
          if (ins.to) {
            // 寫入 ES／DS／SS 只是扁平段（直譯器忽略）；暫存器來源沒有副作用，直接省略。
            if (ins.rm.k === 'r' && ins.seg !== 4 && ins.seg !== 5) return;
            // 寫入 ES／DS／SS 的記憶體來源仍逃脫（讀取仍要做位址檢查，留給直譯器）
            if (ins.seg !== 4 && ins.seg !== 5) throw new Error('translate: unsupported general op movseg (write ES/DS/SS from memory)');
            // 寫入 fs／gs：選擇子存入槽（gs＝16、fs＝21）；段基底＝TLS 表項目 (v>>3)−6（0..2 有效，否則 0）→ 基底槽（gs＝15、fs＝20）。
            // 無分支：m＝−(t <u 3)，索引 t&m（無效時讀槽 22 再與 0 相與）。
            const selSlot = ins.seg === 5 ? 16 : 21, baseSlot = ins.seg === 5 ? 15 : 20;
            if (ins.rm.k === 'r') { emit(op.local_get(ins.rm.r)); emit(op.i32_const(0xffff)); emit(op.i32_and); }
            else loadOp16(ins.rm);
            emit(op.local_set(T1));   // v（16 位元）
            emit(op.i32_const(S + 4 * selSlot)); emit(op.local_get(T1)); emit(op.i32_store(0));
            emit(op.local_get(T1)); emit(op.i32_const(3)); emit(op.i32_shr_u); emit(op.i32_const(6)); emit(op.i32_sub); emit(op.local_set(T2));   // t＝(v>>3)−6
            emit(op.i32_const(0)); emit(op.local_get(T2)); emit(op.i32_const(3)); emit(op.i32_lt_u); emit(op.i32_sub); emit(op.local_set(T1));   // m＝−(t <u 3)
            emit(op.local_get(T2)); emit(op.local_get(T1)); emit(op.i32_and); emit(op.local_set(T2));   // 索引＝t&m
            emit(op.i32_const(S + 4 * baseSlot));
            emit(op.local_get(T2)); emit(op.i32_const(2)); emit(op.i32_shl); emit(op.i32_const(S + 4 * 22)); emit(op.i32_add); emit(op.i32_load(0));   // S[TLS0 + idx]（SLOT_TLS0＝22）
            emit(op.local_get(T1)); emit(op.i32_and);
            emit(op.i32_store(0));
            return;
          }
          const sel = ins.seg === 5 ? 16 : ins.seg === 4 ? 21 : -1;
          const valueFn = () => {
            if (sel < 0) { emit(op.i32_const(0)); return; }
            emit(op.i32_const(S + 4 * sel)); emit(op.i32_load(0)); emit(op.i32_const(0xffff)); emit(op.i32_and);
          };
          if (ins.rm.k === 'r') {
            storeOp({ k: 'r', r: ins.rm.r }, 32, () => {
              if (ins.o16) { emit(op.local_get(ins.rm.r)); emit(op.i32_const(-65536)); emit(op.i32_and); }   // 66 前綴：保留高 16 位元
              valueFn();
              if (ins.o16) emit(op.i32_or);
            });
          } else {
            storeOp16(ins.rm, valueFn);   // 記憶體目的地：16 位元寫入（與直譯器的 setUint16 相同）
          }
          return;
        }
        case 'movx16':   // movzx／movsx r32, r/m16：暫存器來源取低 16 位元；記憶體來源用 16 位元載入
          storeOp({ k: 'r', r: ins.d }, 32, () => {
            if (ins.src.k === 'r') {
              emit(op.local_get(ins.src.r));
              if (ins.signed) { emit(op.i32_const(16)); emit(op.i32_shl); emit(op.i32_const(16)); emit(op.i32_shr_s); }
              else { emit(op.i32_const(0xffff)); emit(op.i32_and); }
            } else {
              addrEmit(ins.src); nullGuard();
              emit(ins.signed ? op.i32_load16_s(0) : op.i32_load16_u(0));
            }
          });
          return;
        case 'setcc': if (ins.cc === 10 || ins.cc === 11) pfMaterialize(); storeOp(ins.dst, 8, () => condEmit(emit, ins.cc)); return;
        case 'cmov':
          if (ins.cc === 10 || ins.cc === 11) pfMaterialize();
          condEmit(emit, ins.cc); emit(op.if_void);
          loadOp(ins.src, 32); emit(op.local_set(ins.d));
          emit(op.end);
          return;
        case 'leave':   // leave：esp ← ebp；ebp ← [esp]；esp += 4（與直譯器相同；EBP 是區域變數 5）
          emit(op.local_get(5)); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(4, 1); emit(op.i32_load(0)); emit(op.local_set(5));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
          return;
        case 'cdq': emit(op.local_get(0)); emit(op.i32_const(31)); emit(op.i32_shr_s); emit(op.local_set(2)); return;
        case 'cwde':
          emit(op.local_get(0)); emit(op.i32_const(16)); emit(op.i32_shl); emit(op.i32_const(16)); emit(op.i32_shr_s); emit(op.local_set(0));
          return;
        case 'push':
          if (ins.seg) throw new Error('translate: 段暫存器 push（交給直譯器）');
          loadOp(ins.src, 32); emit(op.local_set(T1));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.local_get(T1)); emit(op.i32_store(0));
          return;
        case 'pushad': {   // pushad：esp-=32 後依序存 edi..eax（推入的 esp 是原值）；o16 形式被 16 位元閘門擋下走逃脫（HANDOFF 2.135）
          emit(op.local_get(ESP)); emit(op.local_set(T1));   // esp0
          emit(op.local_get(ESP)); emit(op.i32_const(32)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(32, 2); emit(op.drop); memWrite = true;
          const st = (off, reg) => { emit(op.local_get(ESP)); emit(op.local_get(reg)); emit(op.i32_store(off)); };
          st(0, 7); st(4, 6); st(8, 5);
          emit(op.local_get(ESP)); emit(op.local_get(T1)); emit(op.i32_store(12));
          st(16, 3); st(20, 2); st(24, 1); st(28, 0);
          return;
        }
        case 'popad': {   // popad：edi..eax 依序讀回，esp 那格略過，esp+=32
          emit(op.local_get(ESP)); nullGuard(32, 1); emit(op.drop);
          const ld = (off, reg) => { emit(op.local_get(ESP)); emit(op.i32_load(off)); emit(op.local_set(reg)); };
          ld(0, 7); ld(4, 6); ld(8, 5); ld(16, 3); ld(20, 2); ld(24, 1); ld(28, 0);
          emit(op.local_get(ESP)); emit(op.i32_const(32)); emit(op.i32_add); emit(op.local_set(ESP));
          return;
        }
        case 'pushf': {
          pfMaterialize();
          // EFLAGS＝0x202 | CF | PF<<2 | ZF<<6 | SF<<7 | OF<<11（與直譯器相同）
          emit(op.i32_const(0x202));
          const bit = (reg, sh) => { emit(op.local_get(reg)); emit(op.i32_const(1)); emit(op.i32_and); if (sh) { emit(op.i32_const(sh)); emit(op.i32_shl); } emit(op.i32_or); };
          bit(CF, 0); bit(PFL, 2); bit(ZF, 6); bit(SF, 7); bit(OF, 11);
          emit(op.local_set(T1));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.local_get(T1)); emit(op.i32_store(0));
          memWrite = true;
          return;
        }
        case 'popf': {
          emit(op.local_get(ESP)); nullGuard(); emit(op.i32_load(0)); emit(op.local_set(T1));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
          const bit = (reg, sh) => { emit(op.local_get(T1)); if (sh) { emit(op.i32_const(sh)); emit(op.i32_shr_u); } emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(reg)); };
          bit(CF, 0); bit(PFL, 2); bit(ZF, 6); bit(SF, 7); bit(OF, 11); pfClear();
          return;
        }
        case 'pop':
          emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(T1));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
          storeOp(ins.dst, 32, () => emit(op.local_get(T1)));   // 位址在 esp 增加之後才算
          return;
        case 'shift': shiftGx(ins); return;
        case 'shd': shdGx(ins); return;
        case 'unary': unaryGx(ins); return;
        case 'imul': if (ins.size === 16) throw new Error('translate: 16-bit imul（交給直譯器）'); imulGx(ins); return;
        case 'muldiv':
          if (ins.size === 8 || ins.size === 16) { muldivSubGx(ins); return; }
          if (ins.kind === 'div' && (!ins.size || ins.size === 32)) divGx(ins);
          else if (ins.kind === 'idiv' && (!ins.size || ins.size === 32)) idivGx(ins);
          else mulGx(ins);
          return;
        case 'flag': flagGx(ins); return;
        case 'bitscan': bitscanGx(ins); return;
        case 'xadd': xaddGx(ins); return;
        case 'cmpxchg': cmpxchgGx(ins); return;
        case 'bt': btGx(ins); return;
        case 'cmpxchg8b': cmpxchg8bGx(ins); return;
        case 'rdtsc': rdtscGx(ins); return;
        case 'sse': sseGx(ins); return;
        case 'bswap': {   // bswap r32：位元組反轉（與直譯器相同的運算式）
          const d = ins.d;
          emit(op.local_get(d)); emit(op.i32_const(24)); emit(op.i32_shl);
          emit(op.local_get(d)); emit(op.i32_const(0xff00)); emit(op.i32_and); emit(op.i32_const(8)); emit(op.i32_shl); emit(op.i32_or);
          emit(op.local_get(d)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(0xff00)); emit(op.i32_and); emit(op.i32_or);
          emit(op.local_get(d)); emit(op.i32_const(24)); emit(op.i32_shr_u); emit(op.i32_or);
          emit(op.local_set(d));
          return;
        }
        case 'xlat': {   // §2.175 AL = [EBX + AL (+GS/FS base)]（Diablo palette 查表；原翻譯 throw 逃脫 25385 次/50 秒）
          if (jitOff('misc175')) throw new Error('translate: misc175 jitDisable');   // §2.192
          emit(op.local_get(3)); emit(op.local_get(0)); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_add);
          if (ins.gs || ins.fs) { emit(op.i32_const(S + 4 * (ins.gs ? 15 : 20))); emit(op.i32_load(0)); emit(op.i32_add); }
          nullGuard(1, 1); emit(op.i32_load8_u(0)); emit(op.local_set(T1));
          emit(op.local_get(0)); emit(op.i32_const(-256)); emit(op.i32_and); emit(op.local_get(T1)); emit(op.i32_or);
          emit(op.local_set(0));
          return;
        }
        case 'lahf': {   // §2.175 AH = SF ZF 0 AF(0) 0 PF 1 CF（與直譯器相同，AF 未追蹤讀 0）
          if (jitOff('misc175')) throw new Error('translate: misc175 jitDisable');   // §2.192
          pfMaterialize();
          const bit = (reg, sh) => { emit(op.local_get(reg)); emit(op.i32_const(1)); emit(op.i32_and); emit(op.i32_const(sh)); emit(op.i32_shl); emit(op.i32_or); };
          emit(op.i32_const(2)); bit(SF, 7); bit(ZF, 6); bit(PFL, 2); bit(CF, 0);
          emit(op.i32_const(8)); emit(op.i32_shl); emit(op.local_set(T1));
          emit(op.local_get(0)); emit(op.i32_const(-65281)); emit(op.i32_and); emit(op.local_get(T1)); emit(op.i32_or);
          emit(op.local_set(0));
          return;
        }
        case 'sahf': {   // §2.175 SF ZF PF CF ← AH（OF 不動；原翻譯 throw 逃脫 16425 次/50 秒）
          if (jitOff('misc175')) throw new Error('translate: misc175 jitDisable');   // §2.192
          emit(op.local_get(0)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.local_set(T1));
          const bit = (reg, sh) => { emit(op.local_get(T1)); if (sh) { emit(op.i32_const(sh)); emit(op.i32_shr_u); } emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(reg)); };
          bit(SF, 7); bit(ZF, 6); bit(PFL, 2); bit(CF, 0); pfClear();
          return;
        }
        default: throw new Error('translate: unsupported general op ' + ins.k);
      }
    };

    // ---- x87 PC24 inline（§2.147）----
    // WinQuake 熱迴圈每幀約 12 萬條 x87 全走 env.esc（寫回/重載 13 個暫存器＋JS 直譯一條）。
    // 這裡把 PC=24、例外全遮罩、運算元 24 位元精確的常用子集直接翻成 wasm 整數運算，
    // 逐位元複製 x87.js f24Arith/f24Store 語意（mant24＋se mirror 在狀態區 slot 64..83，
    // 同步見 x86_subset fpuMirrorIn/Out）。gate 不過（非 PC24、未遮罩、空暫存器、mant24=-1、
    // 指數超出 ±1000、除以零、m32 inf/NaN 等）就走原 escape，直譯器是權威語意。
    // gate 全部在任何狀態變更之前檢查；記憶體運算元先載入（guard fault 與直譯器相同）。
    const FPD = 29, FQS = 30, FSW = 31, FCW = 32, FTW = 33;          // phys dst/src、sw、cw、tw
    const FAN = 34, FAM = 35, FAE = 36, FBN = 37, FBM = 38, FBE = 39;   // 運算元 a/b：neg/mant/exp
    const FRN = 40, FE2 = 41, FSTK = 42, FTMP = 43, FBITS = 44;    // 結果 neg、e2、sticky、暫存、m32 bits
    const FBL = 45, FSH = 46, FUP = 47, FRC = 48;                  // roundStore：bitlen、shift、up、rc
    const FPATH = 49;                                              // x87 路徑選擇：0=PC24 整數、1=PC53 f64（§2.149）
    const FM = 51, FK64 = 52, FH64 = 53;                           // i64：結果 mantissa、keep、half/rem
    const FA64 = 54, FB64 = 55, FC64 = 56, FD64 = 57;              // i64：§2.210 exact PC64 運算元 m64／128 位元對齊 hi/lo
    const F2 = 60, F3 = 61, F4 = 62, F5 = 63;                      // f64 暫存（結果／運算元／誤差）
    const slotLoad = (n, dst) => { emit(op.i32_const(S + 4 * n)); emit(op.i32_load(0)); emit(op.local_set(dst)); };
    const slotStore = (n, src) => { emit(op.i32_const(S + 4 * n)); emit(op.local_get(src)); emit(op.i32_store(0)); };
    // 實體暫存器 p（local）的 mant/se 位址推到堆疊：mant 在 S+272+8p、se 在 S+276+8p
    const regAddr = (p, isSe) => { emit(op.i32_const(S + (isSe ? 276 : 272))); emit(op.local_get(p)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add); };
    const regLoad = (p, isSe, dst) => { regAddr(p, isSe); emit(op.i32_load(0)); emit(op.local_set(dst)); };
    const regStore = (p, isSe, src) => { regAddr(p, isSe); emit(op.local_get(src)); emit(op.i32_store(0)); };
    // §2.327 fxch rename（jitEnable=heuristic，預設關 byte-identical）：編譯期
    // permutation fxPerm[邏輯 offset]=實體 delta（相對 TOP）。fxch 只交換
    // fxPerm[0]/fxPerm[i] 不 emit 實體交換（gate 照跑：空槽/無 mirror 時 gate
    // 失敗走 flush+escape+re-permute，例外語意由直譯器執行）；其餘 x87 指令
    // 經 topTo 映射讀寫實體槽（mant/se/tag/f64/m64 mirror/mask 全在實體槽，
    // 映射只改索引故一致性自動保持）。物化點：非 x87 指令前、區塊末端/
    // 分派/fuel 出口前、push 形狀前（delta7 槽可能放活邏輯暫存器，push 會
    // 覆寫）、gate-fail escape 前（escape 後 re-permute 回 fxPermAfter）。
    // pop 以 rebase 更新 fxPerm（popEmit 的 tag-empty 打 fxPerm[0] 槽）。
    const fxRename = jitOn('heuristic');
    let fxPerm = [0, 1, 2, 3, 4, 5, 6, 7];
    const fxIdentity = (pm) => pm.every((v, k) => v === k);
    const topTo = (dst, delta) => {   // dst = (top + delta) & 7（rename 開時 delta 經 fxPerm 映射）
      const d = fxRename ? fxPerm[delta] : delta;
      emit(op.local_get(FSW)); emit(op.i32_const(11)); emit(op.i32_shr_u); emit(op.i32_const(d)); emit(op.i32_add);
      emit(op.i32_const(7)); emit(op.i32_and); emit(op.local_set(dst));
    };
    const tagOf = (p) => { emit(op.local_get(FTW)); emit(op.local_get(p)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); };
    const setTag = (p, tag) => {
      emit(op.local_get(FTW)); emit(op.i32_const(3)); emit(op.local_get(p)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shl);
      emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and);
      emit(op.i32_const(tag)); emit(op.local_get(p)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shl);
      emit(op.i32_or); emit(op.local_set(FTW));
    };
    const popEmit = () => {   // pop ST0：tag=empty、top+1（x87.js pop）
      topTo(FTMP, 0);
      emit(op.local_get(FTW)); emit(op.i32_const(3)); emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shl);
      emit(op.i32_or); emit(op.local_set(FTW));
      emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
      // §2.327 新 TOP=舊 TOP+1（rename 時被 pop 實體槽 FTMP=TOP+fxPerm[0]，不可用 FTMP+1；關時原 bytes）
      if (fxRename) { emit(op.local_get(FSW)); emit(op.i32_const(11)); emit(op.i32_shr_u); }
      else emit(op.local_get(FTMP));
      emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_const(7)); emit(op.i32_and);
      emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
    };
    // §2.327 實體槽 delta a/b 全交換（mant/se/tag/f64 mirror/m64 mirror/mask，
    // 同原 fxch 本體）；FSW/FTW locals 須已載入，FTW 變更由呼叫端 slotStore。
    const fxSwapDelta = (a, b) => {
      const phys = (dst, delta) => {
        emit(op.local_get(FSW)); emit(op.i32_const(11)); emit(op.i32_shr_u); emit(op.i32_const(delta)); emit(op.i32_add);
        emit(op.i32_const(7)); emit(op.i32_and); emit(op.local_set(dst));
      };
      phys(FPD, a); phys(FQS, b);
      regLoad(FPD, false, FTMP); regLoad(FQS, false, FBITS); regStore(FPD, false, FBITS); regStore(FQS, false, FTMP);
      regLoad(FPD, true, FTMP); regLoad(FQS, true, FBITS); regStore(FPD, true, FBITS); regStore(FQS, true, FTMP);
      tagOf(FPD); emit(op.local_set(FTMP)); tagOf(FQS); emit(op.local_set(FBITS));
      setTagDyn(FPD, FBITS); setTagDyn(FQS, FTMP);
      f64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
      f64Addr(FPD); f64Addr(FQS); emit(op.i64_load(0)); emit(op.i64_store(0));
      f64Addr(FQS); emit(op.local_get(FM)); emit(op.i64_store(0));
      m64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
      m64Addr(FPD); m64Addr(FQS); emit(op.i64_load(0)); emit(op.i64_store(0));
      m64Addr(FQS); emit(op.local_get(FM)); emit(op.i64_store(0));
      maskBit(FPD); maskBit(FQS); emit(op.i32_xor); emit(op.local_set(FTMP));
      emit(op.i32_const(S + 400)); emit(op.i32_const(S + 400)); emit(op.i32_load(0));
      emit(op.local_get(FTMP)); emit(op.local_get(FPD)); emit(op.i32_shl);
      emit(op.local_get(FTMP)); emit(op.local_get(FQS)); emit(op.i32_shl);
      emit(op.i32_or); emit(op.i32_xor); emit(op.i32_store(0));
    };
    // §2.327 把實體排列從 cur（邏輯 k 在 delta cur[k]）變成 target，emit 交換序列；
    // 自行 slotLoad/Store FSW/FTW（TOP 不變、tag 隨值移動）。
    const fxPermuteTo = (cur, target) => {
      if (cur.every((v, k) => v === target[k])) return;
      slotLoad(65, FSW); slotLoad(66, FTW);
      const at = cur.slice();   // at[k]=邏輯 k 目前 delta
      for (let k = 0; k < 8; k++) {
        while (at[k] !== target[k]) {
          const j = at.indexOf(target[k]);   // 目前佔 target[k] 的邏輯暫存器
          fxSwapDelta(at[k], target[k]);
          at[j] = at[k]; at[k] = target[k];
        }
      }
      slotStore(65, FSW); slotStore(66, FTW);
    };
    const fxFlush = () => {   // 物化回 identity（非 x87/出口/push 前）
      if (!fxRename || fxIdentity(fxPerm)) return;
      fxPermuteTo(fxPerm, [0, 1, 2, 3, 4, 5, 6, 7]);
      fxPerm = [0, 1, 2, 3, 4, 5, 6, 7];
    };
    const loadRegOp = (p, nL, mL, eL) => {
      // se 暫存用 FUP 不用 FTMP：mem64 運算元 hi word 在 FTMP，loadRegOp 在其載入後呼叫，
      // 用 FTMP 會把 hi 覆寫成 ST 的 se（§2.149 fcom/arith m64 誤判根因，FloorDivMod 對話框）
      regLoad(p, false, mL); regLoad(p, true, FUP);
      emit(op.local_get(FUP)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(nL));
      emit(op.local_get(FUP)); emit(op.i32_const(0x7fff)); emit(op.i32_and); emit(op.i32_const(16383)); emit(op.i32_sub); emit(op.local_set(eL));
    };
    // m32 bits（FBITS）解為運算元 b（f24FromF32）；呼叫端已 gate exp8 != 0xff
    const loadF32Op = () => {
      emit(op.local_get(FBITS)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(FBN));
      emit(op.local_get(FBITS)); emit(op.i32_const(23)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.local_set(FTMP));
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FBITS)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.local_set(FBM));
      emit(op.i32_const(-126)); emit(op.local_set(FBE));
      emit(op.local_get(FBM)); emit(op.if_void);
      emit(op.loop);
      emit(op.local_get(FBM)); emit(op.i32_const(0x800000)); emit(op.i32_lt_u); emit(op.if_void);
      emit(op.local_get(FBM)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.local_set(FBM));
      emit(op.local_get(FBE)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FBE));
      emit(op.br(1));
      emit(op.end); emit(op.end);
      emit(op.else);
      emit(op.i32_const(0)); emit(op.local_set(FBE));
      emit(op.end);
      emit(op.else);
      emit(op.local_get(FBITS)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i32_const(0x800000)); emit(op.i32_or); emit(op.local_set(FBM));
      emit(op.local_get(FTMP)); emit(op.i32_const(127)); emit(op.i32_sub); emit(op.local_set(FBE));
      emit(op.end);
    };
    const gateInit = () => { emit(op.i32_const(1)); emit(op.local_set(TK)); };
    const gateAnd = (condFn) => { emit(op.local_get(TK)); condFn(); emit(op.i32_and); emit(op.local_set(TK)); };
    // mirror valid＋例外全遮罩；PC24 只對 arith 需要（§2.148：WinQuake 熱迴圈 cw=0x23f PC53，
    // fld/fst/fcom/fxch/fchs/fabs/fnstsw 與精度控制無關，運算元 24 精確即可 inline）
    const gateCommon = (pcMatters) => {
      gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
      gateAnd(() => { emit(op.local_get(FCW)); emit(op.i32_const(0x3f)); emit(op.i32_and); emit(op.i32_const(0x3f)); emit(op.i32_eq); });
      if (pcMatters) gateAnd(() => { emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); });
    };
    const gateRegOp = (p, mL, eL) => {   // tag 非空、mant>=0、指數 ±1000 內（f24FromReg）
      gateAnd(() => { tagOf(p); emit(op.i32_const(3)); emit(op.i32_ne); });
      gateAnd(() => { emit(op.local_get(mL)); emit(op.i32_const(0)); emit(op.i32_ge_s); });
      gateAnd(() => {
        emit(op.local_get(mL)); emit(op.i32_eqz);
        emit(op.local_get(eL)); emit(op.i32_const(1000)); emit(op.i32_add); emit(op.i32_const(2000)); emit(op.i32_le_u);
        emit(op.i32_or);
      });
    };
    // ---- x87 PC53 f64 inline（§2.149）----
    // WinQuake 熱迴圈 cw=0x23f（PC53、RC 最近）：53 位元精確值以 f64 bits 存在狀態區
    // slot 84+2p/85+2p、slot 100 mask 標有效（同步見 x86_subset fpuMirrorIn/Out）。
    // wasm f64 算術本身就是 53 位元最近捨入；PE/C1 以 TwoSum/Dekker 誤差項精確判定，
    // 與 x87.js BigInt 路徑（packF p=53）逐位元相同。gate：PC53＋RC0＋例外全遮罩＋
    // 運算元 53 精確（mask 或 mant24）＋|指數|<=450（乘除結果與 Dekker 分割不溢位、
    // 加減消去不進 f64 次常態）；不過就 escape，直譯器是權威語意。
    const maskBit = (pp) => { emit(op.i32_const(S + 400)); emit(op.i32_load(0)); emit(op.local_get(pp)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); };
    const setMask = (pp, on) => {
      emit(op.i32_const(S + 400)); emit(op.i32_const(S + 400)); emit(op.i32_load(0));
      emit(op.i32_const(1)); emit(op.local_get(pp)); emit(op.i32_shl);
      if (on) emit(op.i32_or); else { emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and); }
      emit(op.i32_store(0));
    };
    const f64Addr = (pp) => { emit(op.i32_const(S + 336)); emit(op.local_get(pp)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add); };
    const m64Addr = (pp) => { emit(op.i32_const(S + 404)); emit(op.local_get(pp)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add); };   // §2.208 m64 mirror slot 101+2p
    const m64Known = (pp) => { m64Addr(pp); emit(op.i64_load(0)); emit(op.i64_const(0)); emit(op.i64_lt_s); };   // 整數位元=1：exact-80 mantissa 已知（未知 mirrorOut 寫 0）
    const pc53Gate = (opKey) => {   // FPATH = (PC==2 && RC==0)；§2.204 x87Pc64As53 時 PC==3 亦可（f64 捨入）；§2.210/2.212/2.213 PC==1/3 的 add/sub/mul/div 改走 FPATH=3 exact 64 位元（優先於 as53 近似）
      if (!x87Pc53) { emit(op.i32_const(0)); emit(op.local_set(FPATH)); }
      else {
        emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
        if (x87Pc64As53) { emit(op.i32_const(2)); emit(op.i32_ge_u); } else { emit(op.i32_const(2)); emit(op.i32_eq); }
        emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
        emit(op.i32_eqz); emit(op.i32_and); emit(op.local_set(FPATH));
      }
      if (opKey === 0 || opKey === 1 || opKey === 4 || opKey === 5 || opKey === 6 || opKey === 7) {
        emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FUP));
        emit(op.local_get(FUP)); emit(op.i32_const(1)); emit(op.i32_eq);
        emit(op.local_get(FUP)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.i32_or); emit(op.if_void);
        emit(op.i32_const(3)); emit(op.local_set(FPATH)); emit(op.end);
      }
    };
    // 暫存器運算元可 f64 載入且指數在 [lo,hi]（或零）：tag 非空＋（mask 或 mant24 正）
    const gateRegF64 = (pp, mL, eL, lo, hi) => {
      gateAnd(() => { tagOf(pp); emit(op.i32_const(3)); emit(op.i32_ne); });
      gateAnd(() => {
        emit(op.local_get(mL)); emit(op.i32_eqz);
        maskBit(pp); emit(op.local_get(mL)); emit(op.i32_const(0)); emit(op.i32_gt_s); emit(op.i32_or);
        emit(op.local_get(eL)); emit(op.i32_const(-lo)); emit(op.i32_add);
        emit(op.i32_const(hi - lo)); emit(op.i32_le_u); emit(op.i32_and);
        emit(op.i32_or);
      });
    };
    const loadRegF64 = (pp, nL, mL, eL, dst) => {
      maskBit(pp); emit(op.if_void);
      f64Addr(pp); emit(op.i64_load(0)); emit(op.f64_reinterpret_i64); emit(op.local_set(dst));
      emit(op.else);
      emit(op.local_get(mL)); emit(op.i32_eqz); emit(op.if_i64);
      emit(op.local_get(nL)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.else);
      emit(op.local_get(nL)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.local_get(eL)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
      emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.local_get(mL)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i64_extend_i32_u);
      emit(op.i64_const(29)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.end);
      emit(op.f64_reinterpret_i64); emit(op.local_set(dst));
      emit(op.end);
    };
    // f64 結果寫回 FPD 形式暫存器 pp：bits/mask/se/mant24/tag 一併維護
    const storeF64Result = (pp, src) => {
      f64Addr(pp);
      emit(op.local_get(src)); emit(op.i64_reinterpret_f64); emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.i64_store(0));
      emit(op.local_get(FM)); emit(op.i64_const(52)); emit(op.i64_shr_u);
      emit(op.i64_const(0x7ff)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.local_set(FRC));   // exp11
      emit(op.local_get(FM)); emit(op.i64_const(63)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.local_set(FBITS));   // sign
      emit(op.local_get(FBITS)); emit(op.i32_const(15)); emit(op.i32_shl);
      emit(op.local_get(FRC)); emit(op.if_i32);
      emit(op.local_get(FRC)); emit(op.i32_const(15360)); emit(op.i32_add);
      emit(op.else); emit(op.i32_const(0)); emit(op.end);
      emit(op.i32_or); emit(op.local_set(FTMP)); regStore(pp, true, FTMP);
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_i32); emit(op.i32_const(0));
      emit(op.else);
      emit(op.local_get(FM)); emit(op.i64_const(0x1fffffff)); emit(op.i64_and); emit(op.i64_eqz); emit(op.if_i32);
      emit(op.i32_const(0x800000));
      emit(op.local_get(FM)); emit(op.i64_const(29)); emit(op.i64_shr_u);
      emit(op.i64_const(0x7fffff)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.i32_or);
      emit(op.else); emit(op.i32_const(-1)); emit(op.end);
      emit(op.end); emit(op.local_set(FTMP)); regStore(pp, false, FTMP);
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_i32);
      emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(0)); emit(op.end);
      emit(op.local_set(FTMP)); setTagDyn(pp, FTMP);
      setMask(pp, 1);
    };
    // PE/C1：inexactFn/upFn 各推一個 i32（raise 語意：C1=up、PE|=inexact）
    const flags53 = (inexactFn, upFn) => {
      emit(op.local_get(FSW)); emit(op.i32_const(~0x200)); emit(op.i32_and);
      upFn(); emit(op.i32_const(9)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      inexactFn(); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x20)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
    };
    const split53 = (src, hi) => {   // Dekker 分割：hi = 高 26 位元部分
      emit(op.local_get(src)); emit(op.f64_const(134217729)); emit(op.f64_mul); emit(op.local_set(hi));
      emit(op.local_get(hi)); emit(op.local_get(hi)); emit(op.local_get(src)); emit(op.f64_sub);
      emit(op.f64_sub); emit(op.local_set(hi));
    };
    // Dekker 乘積誤差：p 已在 pL，xHi/xLo/yHi/yLo 已備，誤差存 dst（exact = p + err）
    const prodErr53 = (pL, xHi, xLo, yHi, yLo, dst) => {
      emit(op.local_get(xHi)); emit(op.local_get(yHi)); emit(op.f64_mul);
      emit(op.local_get(pL)); emit(op.f64_sub);
      emit(op.local_get(xHi)); emit(op.local_get(yLo)); emit(op.f64_mul); emit(op.f64_add);
      emit(op.local_get(xLo)); emit(op.local_get(yHi)); emit(op.f64_mul); emit(op.f64_add);
      emit(op.local_get(xLo)); emit(op.local_get(yLo)); emit(op.f64_mul); emit(op.f64_add);
      emit(op.local_set(dst));
    };
    // 依 RC 捨入到整數（fist/frndint 共用）：src -> dst；truncOnly 時固定向零
    const roundMode53 = (src, dst, truncOnly) => {
      if (truncOnly) { emit(op.local_get(src)); emit(op.f64_trunc); emit(op.local_set(dst)); return; }
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u);
      emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC));
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_f64);
      emit(op.local_get(src)); emit(op.f64_nearest);
      emit(op.else);
      emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_f64);
      emit(op.local_get(src)); emit(op.f64_floor);
      emit(op.else);
      emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_f64);
      emit(op.local_get(src)); emit(op.f64_ceil);
      emit(op.else); emit(op.local_get(src)); emit(op.f64_trunc);
      emit(op.end); emit(op.end); emit(op.end);
      emit(op.local_set(dst));
    };
    const zeroStore = (keepC1) => {   // f24StoreZero（de=false）：FRN=neg，寫入 FPD
      if (!keepC1) { emit(op.local_get(FSW)); emit(op.i32_const(~0x200)); emit(op.i32_and); emit(op.local_set(FSW)); }   // arith 零結果 C1=0（raise up=false）；fld 零直譯器保留 C1
      emit(op.local_get(FRN)); emit(op.i32_const(15)); emit(op.i32_shl); emit(op.local_set(FTMP));
      regStore(FPD, true, FTMP);
      emit(op.i32_const(0)); emit(op.local_set(FTMP)); regStore(FPD, false, FTMP);
      setTag(FPD, 1);
      f64Addr(FPD); emit(op.local_get(FRN)); emit(op.i64_extend_i32_u);
      emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_store(0));
      setMask(FPD, 1);
      m64Addr(FPD); emit(op.i64_const(0)); emit(op.i64_store(0));   // §2.210 m64 一併清零（免 stale 整數位元誤判 known）
    };
    // FM（i64 正整數）× 2^FE2、sticky FSTK、neg FRN，依 RC 捨入 24 位元寫入 FPD（f24Store）
    const roundStore = () => {
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC));
      emit(op.i64_const(64)); emit(op.local_get(FM)); emit(op.i64_clz); emit(op.i64_sub); emit(op.i32_wrap_i64); emit(op.local_set(FBL));
      emit(op.local_get(FBL)); emit(op.i32_const(24)); emit(op.i32_sub); emit(op.local_set(FSH));
      emit(op.i32_const(0)); emit(op.local_set(FUP));
      emit(op.local_get(FSH)); emit(op.i32_const(0)); emit(op.i32_gt_s); emit(op.if_void);
      // keep = FM >> shift；rem = FM - (keep << shift) -> FH64；half = 1 << (shift-1) 比較用
      emit(op.local_get(FM)); emit(op.local_get(FSH)); emit(op.i64_extend_i32_u); emit(op.i64_shr_u); emit(op.local_set(FK64));
      emit(op.local_get(FM)); emit(op.local_get(FK64)); emit(op.local_get(FSH)); emit(op.i64_extend_i32_u); emit(op.i64_shl); emit(op.i64_sub); emit(op.local_set(FH64));
      // RC=0 的 up（此時 FSTK 仍是 stickyOrig）：rem>half || (rem==half && (stickyOrig || keep&1))
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.i64_const(1)); emit(op.local_get(FSH)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i64_extend_i32_u); emit(op.i64_shl); emit(op.local_set(FM));
      emit(op.local_get(FH64)); emit(op.local_get(FM)); emit(op.i64_gt_u);
      emit(op.local_get(FH64)); emit(op.local_get(FM)); emit(op.i64_eq);
      emit(op.local_get(FSTK)); emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.i32_or);
      emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FUP));
      emit(op.end);
      // inexact -> FSTK（rem!=0 || stickyOrig）
      emit(op.local_get(FH64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.local_get(FSTK)); emit(op.i32_or); emit(op.local_set(FSTK));
      emit(op.else);
      // shift<=0：keep = FM << -shift；inexact = sticky
      emit(op.local_get(FM)); emit(op.i32_const(0)); emit(op.local_get(FSH)); emit(op.i32_sub); emit(op.i64_extend_i32_u); emit(op.i64_shl); emit(op.local_set(FK64));
      emit(op.end);
      // directed RC 的 up（RC=0 已在上面分支處理時另行設定，見 roundStoreUp）
      emit(op.local_get(FSTK)); emit(op.if_void);
      emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_get(FRN)); emit(op.i32_and);
      emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.local_get(FRN)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.i32_or); emit(op.local_get(FUP)); emit(op.i32_or); emit(op.local_set(FUP));
      emit(op.end);
      // keep += up；C1=up；PE|=inexact
      emit(op.local_get(FK64)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add); emit(op.local_set(FK64));
      emit(op.local_get(FSW)); emit(op.i32_const(~0x200)); emit(op.i32_and);
      emit(op.local_get(FUP)); emit(op.i32_const(9)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.local_get(FSTK)); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x20)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
      // E = FE2 + FBL - 1 -> FTMP；keep>=2^24 則 keep>>=1、E++
      emit(op.local_get(FE2)); emit(op.local_get(FBL)); emit(op.i32_add); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FTMP));
      emit(op.local_get(FK64)); emit(op.i64_const(0x1000000)); emit(op.i64_lt_u); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_shr_u); emit(op.local_set(FK64));
      emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FTMP));
      emit(op.end);
      // se = (neg<<15) | (E+16383)；mant = keep
      emit(op.local_get(FRN)); emit(op.i32_const(15)); emit(op.i32_shl);
      emit(op.local_get(FTMP)); emit(op.i32_const(16383)); emit(op.i32_add); emit(op.i32_or); emit(op.local_set(FTMP));
      regStore(FPD, true, FTMP);
      emit(op.local_get(FK64)); emit(op.i32_wrap_i64); emit(op.local_set(FTMP));
      regStore(FPD, false, FTMP);
      setTag(FPD, 0);
      // §2.149 canonical mirror：24 精確結果同時寫 f64 bits（指數在 f64 範圍才有效）
      regLoad(FPD, true, FTMP);
      emit(op.local_get(FTMP)); emit(op.i32_const(0x7fff)); emit(op.i32_and);
      emit(op.i32_const(16383)); emit(op.i32_sub); emit(op.local_set(FBN));
      emit(op.local_get(FBN)); emit(op.i32_const(1022)); emit(op.i32_add);
      emit(op.i32_const(2045)); emit(op.i32_le_u); emit(op.if_void);
      f64Addr(FPD);
      emit(op.local_get(FRN)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.local_get(FBN)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
      emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.local_get(FK64)); emit(op.i64_const(0x7fffff)); emit(op.i64_and);
      emit(op.i64_const(29)); emit(op.i64_shl); emit(op.i64_or); emit(op.i64_store(0));
      setMask(FPD, 1);
      emit(op.else); setMask(FPD, 0); emit(op.end);
    };
    const swapAB = () => {
      for (const [x, y] of [[FAN, FBN], [FAM, FBM], [FAE, FBE]]) {
        emit(op.local_get(x)); emit(op.local_set(FTMP));
        emit(op.local_get(y)); emit(op.local_set(x));
        emit(op.local_get(FTMP)); emit(op.local_set(y));
      }
    };
    // f24Arith：opKey 0 add、1 mul、4 sub、5 subr、6 div、7 divr；結果寫 FPD（呼叫端已 gate，div 已 gate bm!=0）
    const arithEmit = (opKey) => {
      let op2 = opKey;
      if (opKey === 4) { emit(op.local_get(FBN)); emit(op.i32_const(1)); emit(op.i32_xor); emit(op.local_set(FBN)); op2 = 0; }
      else if (opKey === 5) { swapAB(); emit(op.local_get(FBN)); emit(op.i32_const(1)); emit(op.i32_xor); emit(op.local_set(FBN)); op2 = 0; }
      else if (opKey === 7) { swapAB(); op2 = 6; }
      if (op2 === 1) {   // mul
        emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_xor); emit(op.local_set(FRN));
        emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.i32_or); emit(op.if_void);
        zeroStore();
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_mul); emit(op.local_set(FM));
        emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_add); emit(op.i32_const(46)); emit(op.i32_sub); emit(op.local_set(FE2));
        emit(op.i32_const(0)); emit(op.local_set(FSTK));
        roundStore();
        emit(op.end);
        return;
      }
      if (op2 === 6) {   // div（bm!=0 已 gate）
        emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_xor); emit(op.local_set(FRN));
        emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.if_void);
        zeroStore();
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.i64_const(27)); emit(op.i64_shl);
        emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_div_u); emit(op.local_set(FM));
        emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.i64_const(27)); emit(op.i64_shl);
        emit(op.local_get(FM)); emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_mul); emit(op.i64_sub);
        emit(op.i64_eqz); emit(op.i32_eqz); emit(op.local_set(FSTK));
        emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); emit(op.i32_const(27)); emit(op.i32_sub); emit(op.local_set(FE2));
        roundStore();
        emit(op.end);
        return;
      }
      // add（sub/subr 已轉帶號）
      emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.i32_and); emit(op.if_void);
      // 雙零：neg = an==bn ? an : rc==1
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_eq); emit(op.if_i32);
      emit(op.local_get(FAN));
      emit(op.else);
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_const(1)); emit(op.i32_eq);
      emit(op.end); emit(op.local_set(FRN));
      zeroStore();
      emit(op.else);
      emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FBN)); emit(op.local_set(FRN));
      emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.local_set(FM));
      emit(op.local_get(FBE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(0)); emit(op.local_set(FSTK));
      roundStore();
      emit(op.else);
      emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.local_set(FRN));
      emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.local_set(FM));
      emit(op.local_get(FAE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(0)); emit(op.local_set(FSTK));
      roundStore();
      emit(op.else);
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_eq); emit(op.if_void);
      // 同號：確保 ae>=be
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_lt_s); emit(op.if_void); swapAB(); emit(op.end);
      emit(op.local_get(FAN)); emit(op.local_set(FRN));
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); emit(op.local_set(FTMP));   // diff
      emit(op.local_get(FTMP)); emit(op.i32_const(27)); emit(op.i32_gt_s); emit(op.if_void);
      emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.local_set(FM));
      emit(op.local_get(FAE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(1)); emit(op.local_set(FSTK));
      emit(op.else);
      emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_shl);
      emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_add); emit(op.local_set(FM));
      emit(op.local_get(FBE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(0)); emit(op.local_set(FSTK));
      emit(op.end);
      roundStore();
      emit(op.else);
      // 異號：確保 |a|>=|b|（ae<be 或 ae==be&&am<bm 則交換），neg=an
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_lt_s);
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_eq);
      emit(op.local_get(FAM)); emit(op.local_get(FBM)); emit(op.i32_lt_u); emit(op.i32_and);
      emit(op.i32_or); emit(op.if_void); swapAB(); emit(op.end);
      emit(op.local_get(FAN)); emit(op.local_set(FRN));
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_eq);
      emit(op.local_get(FAM)); emit(op.local_get(FBM)); emit(op.i32_eq); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_set(FRN));
      zeroStore();
      emit(op.else);
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); emit(op.local_set(FTMP));
      emit(op.local_get(FTMP)); emit(op.i32_const(27)); emit(op.i32_gt_s); emit(op.if_void);
      emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.i64_const(8)); emit(op.i64_mul); emit(op.i64_const(1)); emit(op.i64_sub); emit(op.local_set(FM));
      emit(op.local_get(FAE)); emit(op.i32_const(26)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(1)); emit(op.local_set(FSTK));
      emit(op.else);
      emit(op.local_get(FAM)); emit(op.i64_extend_i32_u); emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_shl);
      emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_sub); emit(op.local_set(FM));
      emit(op.local_get(FBE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.i32_const(0)); emit(op.local_set(FSTK));
      emit(op.end);
      roundStore();
      emit(op.end);
      emit(op.end);
      emit(op.end);
      emit(op.end);
      emit(op.end);
    };
    // fcom：a/b 已載入，設 sw C3/C2/C0（有限值，無 IE）
    const fcomEmit = () => {
      emit(op.i32_const(0)); emit(op.local_set(FTMP));   // rel: 0 eq、1 lt、2 gt
      // 零運算元先處理（零的 exp 欄位無意義，不能進量值比較）
      emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ne); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(FBN)); emit(op.if_i32); emit(op.i32_const(2)); emit(op.else); emit(op.i32_const(1)); emit(op.end); emit(op.local_set(FTMP));
      emit(op.end);
      emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end); emit(op.local_set(FTMP));
      emit(op.end);
      emit(op.local_get(FAM)); emit(op.local_get(FBM)); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_ne); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end); emit(op.local_set(FTMP));
      emit(op.else);
      // 同號比量值：ae/be、am/bm
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_ne); emit(op.if_void);
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_lt_s); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end); emit(op.local_set(FTMP));
      emit(op.else);
      emit(op.local_get(FAM)); emit(op.local_get(FBM)); emit(op.i32_ne); emit(op.if_void);
      emit(op.local_get(FAM)); emit(op.local_get(FBM)); emit(op.i32_lt_u); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end); emit(op.local_set(FTMP));
      emit(op.end);
      emit(op.end);
      emit(op.local_get(FAN)); emit(op.if_void);   // 負數反轉 lt/gt
      emit(op.local_get(FTMP)); emit(op.if_void);
      emit(op.i32_const(3)); emit(op.local_get(FTMP)); emit(op.i32_sub); emit(op.local_set(FTMP));
      emit(op.end);
      emit(op.end);
      emit(op.end);
      emit(op.end);
      emit(op.local_get(FSW)); emit(op.i32_const(~0x4500)); emit(op.i32_and); emit(op.local_set(FSW));
      emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x100)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x4000)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
    };
    const copyReg = (dst, src) => {   // mant/se/tag/f64 bits/mask 複製
      regLoad(src, false, FTMP); regStore(dst, false, FTMP);
      regLoad(src, true, FTMP); regStore(dst, true, FTMP);
      tagOf(src); emit(op.local_set(FBITS)); setTagDyn(dst, FBITS);
      f64Addr(dst); f64Addr(src); emit(op.i64_load(0)); emit(op.i64_store(0));
      m64Addr(dst); m64Addr(src); emit(op.i64_load(0)); emit(op.i64_store(0));   // §2.209 exact-80 搬移不遺失 m64
      emit(op.i32_const(S + 400)); emit(op.i32_const(S + 400)); emit(op.i32_load(0));
      emit(op.i32_const(1)); emit(op.local_get(dst)); emit(op.i32_shl);
      emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and);
      maskBit(src); emit(op.local_get(dst)); emit(op.i32_shl); emit(op.i32_or);
      emit(op.i32_store(0));
    };
    const setTagDyn = (p, tagLocal) => {
      emit(op.local_get(FTW)); emit(op.i32_const(3)); emit(op.local_get(p)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shl);
      emit(op.i32_const(-1)); emit(op.i32_xor); emit(op.i32_and);
      emit(op.local_get(tagLocal)); emit(op.local_get(p)); emit(op.i32_const(1)); emit(op.i32_shl); emit(op.i32_shl);
      emit(op.i32_or); emit(op.local_set(FTW));
    };
    // PC53 arith 本體：A=FPD、B=mem m32/m64 或 FQS；opKey 同 f24Arith。呼叫端已 gate。
    // PC24 mem64 arith（§2.152，FPATH=2）：f64 算出 F2＋精確誤差項 err（exact=F2+err，
    // div 為 resid/Y 的符號），再依 RC 把 exact 捨入 24 位元。rem=F2 的低 29 位元，
    // 粒度 ulp53、|err|<=ulp53/2，故 rem 與 midpoint 的比較只需 err 符號破 tie；
    // rem=0 且 err 與 F2 異號時 exact 量值略小於 trunc24（chop/ceil 需退一格）。
    // RC1（floor）零號規則不同（雙零/消去零為 -0），gate 不放行、走 escape。
    const round24Flags = (errL, errFlipL) => {
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC));
      emit(op.local_get(F2)); emit(op.i64_reinterpret_f64); emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.i64_const(0x1fffffff)); emit(op.i64_and); emit(op.local_set(FK64));   // low29
      emit(op.local_get(FM)); emit(op.i64_const(-0x20000000)); emit(op.i64_and); emit(op.local_set(FH64));   // trunc24 bits
      emit(op.local_get(errL)); emit(op.f64_const(0)); emit(op.f64_eq); emit(op.local_set(FBN));   // errZero
      emit(op.local_get(errL)); emit(op.f64_const(0)); emit(op.f64_lt);
      if (errFlipL !== null) { emit(op.local_get(errFlipL)); emit(op.i32_xor); }
      emit(op.local_set(FBM));   // errNeg
      emit(op.local_get(FM)); emit(op.i64_const(63)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.local_set(FBE));   // sign
      emit(op.local_get(FK64)); emit(op.i64_eqz); emit(op.local_set(FTMP));   // remZero
      // inexact = rem!=0 || err!=0 -> FSTK
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.local_get(FBN)); emit(op.i32_eqz); emit(op.i32_or); emit(op.local_set(FSTK));
      // sPos = exact>trunc24；sNeg = exact<trunc24
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.local_get(FBE)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(FTMP)); emit(op.local_get(FBN)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FAN));
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.local_get(FBE)); emit(op.i32_and);
      emit(op.local_get(FTMP)); emit(op.local_get(FBN)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(FBM)); emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FAM));
      emit(op.i32_const(0)); emit(op.local_set(FBL));   // incMag
      emit(op.i32_const(0)); emit(op.local_set(FSH));   // decMag
      emit(op.i32_const(0)); emit(op.local_set(FRN));   // up(C1)
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);   // RC0 nearest even
      emit(op.local_get(FK64)); emit(op.i64_const(0x10000000)); emit(op.i64_gt_u);
      emit(op.local_get(FK64)); emit(op.i64_const(0x10000000)); emit(op.i64_eq);
      emit(op.local_get(FBN)); emit(op.i32_eqz);
      emit(op.local_get(FBM)); emit(op.local_get(FBE)); emit(op.i32_eq); emit(op.i32_and);
      emit(op.local_get(FBN));
      emit(op.local_get(FM)); emit(op.i64_const(29)); emit(op.i64_shr_u); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
      emit(op.i32_and); emit(op.i32_or); emit(op.i32_and); emit(op.i32_or);
      emit(op.local_set(FBL));
      // C1：exact 量值略小於 trunc24（rem=0、err 異號）時直譯器以低一格為 base、
      // rem≈u>half，up=1（結果仍是 trunc24，incMag=0）
      emit(op.local_get(FBL));
      emit(op.local_get(FTMP)); emit(op.local_get(FBN)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(FBM)); emit(op.local_get(FBE)); emit(op.i32_ne); emit(op.i32_and);
      emit(op.i32_or); emit(op.local_set(FRN));
      emit(op.else);
      emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);   // RC2 ceil
      emit(op.local_get(FAN)); emit(op.if_void);
      emit(op.local_get(FBE)); emit(op.if_void);
      emit(op.i32_const(1)); emit(op.local_set(FSH));
      emit(op.else);
      emit(op.i32_const(1)); emit(op.local_set(FBL));
      emit(op.end); emit(op.end);
      // RC2 正數：inexact 就 up=1（含 exact 略小於 trunc24、ceil 回 trunc24 的情形）
      emit(op.local_get(FBE)); emit(op.i32_eqz); emit(op.local_get(FSTK)); emit(op.i32_and); emit(op.local_set(FRN));
      emit(op.else);   // RC3 chop（RC1 gate 不放行）
      emit(op.local_get(FTMP)); emit(op.local_get(FBN)); emit(op.i32_eqz); emit(op.i32_and);
      emit(op.local_get(FBM)); emit(op.local_get(FBE)); emit(op.i32_ne); emit(op.i32_and);
      emit(op.local_set(FSH));
      emit(op.end); emit(op.end);
      emit(op.local_get(FBL)); emit(op.if_void);
      emit(op.local_get(FH64)); emit(op.i64_const(0x20000000)); emit(op.i64_add); emit(op.local_set(FH64));
      emit(op.end);
      emit(op.local_get(FSH)); emit(op.if_void);
      emit(op.local_get(FH64)); emit(op.i64_const(0x20000000)); emit(op.i64_sub); emit(op.local_set(FH64));
      emit(op.end);
      emit(op.local_get(FH64)); emit(op.f64_reinterpret_i64); emit(op.local_set(F2));
      flags53(() => emit(op.local_get(FSTK)), () => emit(op.local_get(FRN)));
    };
    const arith53Emit = (opKey, isMem, mem64, round24, intMem) => {
      loadRegF64(FPD, FAN, FAM, FAE, F0);
      if (isMem) {
        if (intMem) {   // §2.153 DA/DE 整數運算元：FBITS 已 sign-extend，f64 精確
          emit(op.local_get(FBITS)); emit(op.f64_convert_i32_s); emit(op.local_set(F1));
        } else if (mem64) {
          emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
          emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or);
          emit(op.f64_reinterpret_i64); emit(op.local_set(F1));
        } else {
          emit(op.local_get(FBITS)); emit(op.f32_reinterpret_i32); emit(op.f64_promote_f32); emit(op.local_set(F1));
        }
      } else loadRegF64(FQS, FBN, FBM, FBE, F1);
      const setXY = (x, y, negY) => {
        emit(op.local_get(x)); emit(op.local_set(F3));
        emit(op.local_get(y)); if (negY) emit(op.f64_neg); emit(op.local_set(F4));
      };
      if (opKey === 0 || opKey === 1 || opKey === 6) setXY(F0, F1, false);
      else if (opKey === 4) setXY(F0, F1, true);
      else if (opKey === 5) setXY(F1, F0, true);
      else setXY(F1, F0, false);   // divr
      const inexactOf = (eL) => () => { emit(op.local_get(eL)); emit(op.f64_const(0)); emit(op.f64_ne); };
      const upOf = (eL, rL) => () => {   // up = inexact && result!=0 && sign(err)!=sign(result)
        emit(op.local_get(eL)); emit(op.f64_const(0)); emit(op.f64_ne);
        emit(op.local_get(rL)); emit(op.f64_const(0)); emit(op.f64_ne); emit(op.i32_and);
        emit(op.local_get(eL)); emit(op.f64_const(0)); emit(op.f64_lt);
        emit(op.local_get(rL)); emit(op.f64_const(0)); emit(op.f64_lt);
        emit(op.i32_xor); emit(op.i32_and);
      };
      if (opKey === 0 || opKey === 4 || opKey === 5) {   // add（TwoSum）
        emit(op.local_get(F3)); emit(op.local_get(F4)); emit(op.f64_add); emit(op.local_set(F2));
        emit(op.local_get(F2)); emit(op.local_get(F3)); emit(op.f64_sub); emit(op.local_set(F0));   // bb
        emit(op.local_get(F3)); emit(op.local_get(F2)); emit(op.local_get(F0)); emit(op.f64_sub); emit(op.f64_sub);
        emit(op.local_get(F4)); emit(op.local_get(F0)); emit(op.f64_sub); emit(op.f64_add); emit(op.local_set(F1));   // err
        if (round24) round24Flags(F1, null); else flags53(inexactOf(F1), upOf(F1, F2));
      } else if (opKey === 1) {   // mul（Dekker）
        emit(op.local_get(F3)); emit(op.local_get(F4)); emit(op.f64_mul); emit(op.local_set(F2));
        split53(F3, F0); emit(op.local_get(F3)); emit(op.local_get(F0)); emit(op.f64_sub); emit(op.local_set(F1));
        split53(F4, F5); emit(op.local_get(F4)); emit(op.local_get(F5)); emit(op.f64_sub); emit(op.local_set(F3));
        prodErr53(F2, F0, F1, F5, F3, F4);
        if (round24) round24Flags(F4, null); else flags53(inexactOf(F4), upOf(F4, F2));
      } else {   // div：resid = X - q*Y（Dekker 精確乘積），up = resid 與 X 異號
        if (round24) { emit(op.local_get(F4)); emit(op.f64_const(0)); emit(op.f64_lt); emit(op.local_set(FTMP)); }
        emit(op.local_get(F3)); emit(op.local_get(F4)); emit(op.f64_div); emit(op.local_set(F2));
        split53(F2, F0); emit(op.local_get(F2)); emit(op.local_get(F0)); emit(op.f64_sub); emit(op.local_set(F1));
        split53(F4, F5); emit(op.local_get(F4)); emit(op.local_get(F5)); emit(op.f64_sub); emit(op.local_set(F4));
        const p2 = () => { emit(op.local_get(F2)); emit(op.local_get(F5)); emit(op.local_get(F4)); emit(op.f64_add); emit(op.f64_mul); };
        emit(op.local_get(F0)); emit(op.local_get(F5)); emit(op.f64_mul); p2(); emit(op.f64_sub);
        emit(op.local_get(F0)); emit(op.local_get(F4)); emit(op.f64_mul); emit(op.f64_add);
        emit(op.local_get(F1)); emit(op.local_get(F5)); emit(op.f64_mul); emit(op.f64_add);
        emit(op.local_get(F1)); emit(op.local_get(F4)); emit(op.f64_mul); emit(op.f64_add);
        emit(op.local_set(F0));   // errP
        emit(op.local_get(F3)); p2(); emit(op.f64_sub); emit(op.local_get(F0)); emit(op.f64_sub);
        emit(op.local_set(F5));   // resid
        if (round24) round24Flags(F5, FTMP);
        else flags53(inexactOf(F5), () => {
          emit(op.local_get(F5)); emit(op.f64_const(0)); emit(op.f64_ne);
          emit(op.local_get(F3)); emit(op.f64_const(0)); emit(op.f64_ne); emit(op.i32_and);
          emit(op.local_get(F5)); emit(op.f64_const(0)); emit(op.f64_lt);
          emit(op.local_get(F3)); emit(op.f64_const(0)); emit(op.f64_lt);
          emit(op.i32_xor); emit(op.i32_and);
        });
      }
      storeF64Result(FPD, F2);
    };

    // ---- x87 PC64 exact add/sub inline（§2.210，FPATH=3）----
    // 運算元 exact m64 三來源：mant24（<<40）、f64 mirror mask（mant53<<11）、
    // m64 mirror（mant<0 無 mask 時整數位元=1 才已知）。128 位元對齊：大運算元
    // hi=m64/lo=0，小運算元依指數差 d 移入 hi/lo，d>64 的掉出位元收 sticky
    // （sticky 只在 d>64 出現，此時結果量值接近大運算元、正規化 shift<=1，
    // rem=lo 與 half 的比較＋sticky 破 tie 即 exact）。gate 限指數
    // [-16319,16381]：結果必常態或零（消去最小 2^-16382、進位捨入不溢位），
    // inf/nan/denormal/unnormal/空暫存器 escape，直譯器 addOp/packF 為權威。
    const gateRegExact = (pp, mL, eL) => {
      gateAnd(() => { tagOf(pp); emit(op.i32_const(3)); emit(op.i32_ne); });
      gateAnd(() => {
        emit(op.local_get(mL)); emit(op.i32_eqz);
        emit(op.local_get(eL)); emit(op.i32_const(16319)); emit(op.i32_add);
        emit(op.i32_const(32700)); emit(op.i32_le_u);
        emit(op.local_get(mL)); emit(op.i32_const(0)); emit(op.i32_gt_s);
        maskBit(pp); emit(op.i32_or); m64Known(pp); emit(op.i32_or);
        emit(op.i32_and); emit(op.i32_or);
      });
    };
    const loadRegExact = (pp, mL, dst) => {
      emit(op.local_get(mL)); emit(op.i32_eqz); emit(op.if_i64); emit(op.i64_const(0));
      emit(op.else); emit(op.local_get(mL)); emit(op.i32_const(0)); emit(op.i32_gt_s); emit(op.if_i64);
      emit(op.local_get(mL)); emit(op.i64_extend_i32_u); emit(op.i64_const(40)); emit(op.i64_shl);
      emit(op.else); maskBit(pp); emit(op.if_i64);
      f64Addr(pp); emit(op.i64_load(0));
      emit(op.i64_const(-1)); emit(op.i64_const(12)); emit(op.i64_shr_u); emit(op.i64_and);
      emit(op.i64_const(11)); emit(op.i64_shl);
      emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.else); m64Addr(pp); emit(op.i64_load(0));
      emit(op.end); emit(op.end); emit(op.end); emit(op.local_set(dst));
    };
    // §2.215 整數運算元 FBITS（i16/i32 sign-extend）-> FBN/FBE/FB64 exact-80：
    // abs64 clz 即左移量（abs=1 clz63、E=0；abs=0 clz64 移位 mod64=0、FB64=0、E=-1 未用）
    const loadIntExact = () => {
      emit(op.local_get(FBITS)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(FBN));
      emit(op.local_get(FBITS)); emit(op.i64_extend_i32_s); emit(op.local_set(FH64));
      emit(op.local_get(FH64)); emit(op.i64_const(0)); emit(op.i64_lt_s); emit(op.if_i64);
      emit(op.i64_const(0)); emit(op.local_get(FH64)); emit(op.i64_sub);
      emit(op.else); emit(op.local_get(FH64)); emit(op.end); emit(op.local_set(FH64));   // abs（INT_MIN=2^31）
      emit(op.local_get(FH64)); emit(op.i64_clz); emit(op.local_set(FC64));
      emit(op.i32_const(63)); emit(op.local_get(FC64)); emit(op.i32_wrap_i64); emit(op.i32_sub); emit(op.local_set(FBE));
      emit(op.local_get(FH64)); emit(op.local_get(FC64)); emit(op.i64_shl); emit(op.local_set(FB64));
    };
    // 非零 exact-80 結果寫入 FPD：se/mant24/tag/m64 一併維護，低 11 位元零且
    // 指數在 f64 範圍才寫 f64 mirror＋mask（同 mirrorOut 條件）
    const storeExact64 = (negL, eL, m64L) => {
      emit(op.local_get(negL)); emit(op.i32_const(15)); emit(op.i32_shl);
      emit(op.local_get(eL)); emit(op.i32_const(16383)); emit(op.i32_add); emit(op.i32_or);
      emit(op.local_set(FTMP)); regStore(FPD, true, FTMP);
      emit(op.local_get(m64L)); emit(op.i64_const(24)); emit(op.i64_shl); emit(op.i64_eqz); emit(op.if_i32);
      emit(op.local_get(m64L)); emit(op.i64_const(40)); emit(op.i64_shr_u); emit(op.i32_wrap_i64);
      emit(op.else); emit(op.i32_const(-1)); emit(op.end);
      emit(op.local_set(FTMP)); regStore(FPD, false, FTMP);
      setTag(FPD, 0);
      m64Addr(FPD); emit(op.local_get(m64L)); emit(op.i64_store(0));
      emit(op.local_get(m64L)); emit(op.i64_const(0x7ff)); emit(op.i64_and); emit(op.i64_eqz);
      emit(op.local_get(eL)); emit(op.i32_const(1022)); emit(op.i32_add);
      emit(op.i32_const(2045)); emit(op.i32_le_u); emit(op.i32_and); emit(op.if_void);
      f64Addr(FPD);
      emit(op.local_get(negL)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.local_get(eL)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
      emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.local_get(m64L)); emit(op.i64_const(11)); emit(op.i64_shr_u);
      emit(op.i64_const(-1)); emit(op.i64_const(12)); emit(op.i64_shr_u); emit(op.i64_and);
      emit(op.i64_or); emit(op.i64_store(0));
      setMask(FPD, 1);
      emit(op.else); setMask(FPD, 0); emit(op.end);
    };
    const sqrt64Emit = () => {   // §2.214 exact PC64 fsqrt：128 位元 restoring 整數平方根（64 步）
      // radicand FA64:FB64 = M<<63（E 偶）/ M<<64（E 奇），root FM in [2^63,2^64)，
      // FE2=floor(E/2)；rem FC64:FD64 = radicand-root^2。RC0 捨入 up iff rem>root
      // （(root+0.5)^2=root^2+root+0.25、rem 整數無 tie）；RC2 inexact 即 up；RC1/3 不 up。
      loadRegExact(FPD, FAM, FA64);
      emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.local_set(FRN));
      zeroStore(false);   // sqrt(+-0)=+-0、C1=0、PE 不變（同直譯器 sqrtOp flags {}）
      emit(op.else);
      emit(op.local_get(FAE)); emit(op.i32_const(1)); emit(op.i32_shr_s); emit(op.local_set(FE2));
      emit(op.local_get(FAE)); emit(op.i32_const(1)); emit(op.i32_and); emit(op.if_void);
      emit(op.i64_const(0)); emit(op.local_set(FB64));   // E 奇：hi=M（FA64 不變）、lo=0
      emit(op.else);
      emit(op.local_get(FA64)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FB64));
      emit(op.local_get(FA64)); emit(op.i64_const(1)); emit(op.i64_shr_u); emit(op.local_set(FA64));
      emit(op.end);
      emit(op.i64_const(0)); emit(op.local_set(FC64));
      emit(op.i64_const(0)); emit(op.local_set(FD64));
      emit(op.i64_const(0)); emit(op.local_set(FM));
      emit(op.i32_const(64)); emit(op.local_set(FBL));
      emit(op.block); emit(op.loop);
      emit(op.local_get(FBL)); emit(op.i32_eqz); emit(op.br_if(1));
      emit(op.local_get(FD64)); emit(op.i64_const(62)); emit(op.i64_shr_u); emit(op.local_set(FK64));
      emit(op.local_get(FA64)); emit(op.i64_const(62)); emit(op.i64_shr_u); emit(op.local_set(FH64));
      emit(op.local_get(FC64)); emit(op.i64_const(2)); emit(op.i64_shl); emit(op.local_get(FK64)); emit(op.i64_or); emit(op.local_set(FC64));
      emit(op.local_get(FD64)); emit(op.i64_const(2)); emit(op.i64_shl); emit(op.local_get(FH64)); emit(op.i64_or); emit(op.local_set(FD64));
      emit(op.local_get(FB64)); emit(op.i64_const(62)); emit(op.i64_shr_u); emit(op.local_set(FK64));
      emit(op.local_get(FA64)); emit(op.i64_const(2)); emit(op.i64_shl); emit(op.local_get(FK64)); emit(op.i64_or); emit(op.local_set(FA64));
      emit(op.local_get(FB64)); emit(op.i64_const(2)); emit(op.i64_shl); emit(op.local_set(FB64));
      emit(op.local_get(FM)); emit(op.i64_const(62)); emit(op.i64_shr_u); emit(op.local_set(FK64));   // trial hi
      emit(op.local_get(FM)); emit(op.i64_const(2)); emit(op.i64_shl); emit(op.i64_const(1)); emit(op.i64_or); emit(op.local_set(FH64));   // trial lo
      emit(op.local_get(FC64)); emit(op.local_get(FK64)); emit(op.i64_gt_u);
      emit(op.local_get(FC64)); emit(op.local_get(FK64)); emit(op.i64_eq);
      emit(op.local_get(FD64)); emit(op.local_get(FH64)); emit(op.i64_ge_u); emit(op.i32_and);
      emit(op.i32_or); emit(op.if_void);   // rem >= trial
      emit(op.local_get(FD64)); emit(op.local_get(FH64)); emit(op.i64_lt_u); emit(op.if_void);
      emit(op.local_get(FC64)); emit(op.i64_const(1)); emit(op.i64_sub); emit(op.local_set(FC64));
      emit(op.end);
      emit(op.local_get(FD64)); emit(op.local_get(FH64)); emit(op.i64_sub); emit(op.local_set(FD64));
      emit(op.local_get(FC64)); emit(op.local_get(FK64)); emit(op.i64_sub); emit(op.local_set(FC64));
      emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.i64_const(1)); emit(op.i64_or); emit(op.local_set(FM));
      emit(op.else);
      emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.local_set(FM));
      emit(op.end);
      emit(op.local_get(FBL)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FBL));
      emit(op.br(0));
      emit(op.end); emit(op.end);
      emit(op.local_get(FC64)); emit(op.local_get(FD64)); emit(op.i64_or); emit(op.i64_eqz); emit(op.i32_eqz);
      emit(op.local_set(FBITS));   // inexact = rem != 0
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.local_set(FRC));
      emit(op.i32_const(0)); emit(op.local_set(FUP));
      emit(op.local_get(FBITS)); emit(op.if_void);
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FC64)); emit(op.i64_eqz); emit(op.i32_eqz);
      emit(op.local_get(FD64)); emit(op.local_get(FM)); emit(op.i64_gt_u);
      emit(op.i32_or); emit(op.local_set(FUP));
      emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
      emit(op.i32_const(1)); emit(op.local_set(FUP));
      emit(op.end); emit(op.end);
      emit(op.end);
      flags53(() => emit(op.local_get(FBITS)), () => emit(op.local_get(FUP)));
      emit(op.local_get(FM)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add);
      emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.if_void);   // 捨入進位溢出 root
      emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FM));
      emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
      emit(op.end);
      emit(op.i32_const(0)); emit(op.local_set(FRN));
      storeExact64(FRN, FE2, FM);
      emit(op.end);
    };
    // ---- §2.211 exact 結果下游：fst m32/m64、fcom exact 比較 ----
    // §2.210 exact add/sub 結果 mant<0 無 mask，後續 fstp m32/fcom m64/fstp m64
    // 原 gate 只認 mask/mant24 而 escape（WinQuake esc 86）。這裡以 m64 mirror
    // exact 轉換/比較。fst 旗標：直譯器 toF32/toF64 的 fl 被丟棄（不 raise
    // PE/OE/UE），既有 mask/mant24 路徑亦不設旗標，exact 路徑照此。gate 限
    // 結果常態（m32 E in [-126,126]、m64 E in [-1022,1022]，捨入進位不溢位、
    // 不進 denormal），其餘 escape。
    const fstExactEmit = (p) => {   // p=24 存 m32、p=53 存 m64；FPD/FAN/FAE 已載入
      const sh = 64 - p;
      m64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.i64_const(sh)); emit(op.i64_shr_u); emit(op.local_set(FK64));   // keep
      emit(op.local_get(FM)); emit(op.local_get(FK64)); emit(op.i64_const(sh)); emit(op.i64_shl);
      emit(op.i64_sub); emit(op.local_set(FH64));   // rem
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.local_set(FRC));
      emit(op.i32_const(0)); emit(op.local_set(FUP));
      emit(op.local_get(FH64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.if_void);   // inexact
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FH64)); emit(op.i64_const(1)); emit(op.i64_const(sh - 1)); emit(op.i64_shl); emit(op.i64_gt_u);
      emit(op.local_get(FH64)); emit(op.i64_const(1)); emit(op.i64_const(sh - 1)); emit(op.i64_shl); emit(op.i64_eq);
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
      emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FUP));
      emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.local_set(FUP));
      emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.i32_eqz); emit(op.local_set(FUP));
      emit(op.end); emit(op.end); emit(op.end);
      emit(op.end);
      emit(op.local_get(FK64)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add); emit(op.local_set(FK64));
      emit(op.local_get(FK64)); emit(op.i64_const(p)); emit(op.i64_shr_u); emit(op.i64_eqz); emit(op.i32_eqz);   // keep==2^p
      emit(op.if_void);   // 捨入進位 keep=2^p：右移、E+1
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_shr_u); emit(op.local_set(FK64));
      emit(op.local_get(FAE)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FAE));
      emit(op.end);
      if (p === 24) {
        emit(op.local_get(EA));
        emit(op.local_get(FAN)); emit(op.i32_const(31)); emit(op.i32_shl);
        emit(op.local_get(FAE)); emit(op.i32_const(127)); emit(op.i32_add); emit(op.i32_const(23)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_get(FK64)); emit(op.i32_wrap_i64); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i32_or);
        emit(op.i32_store(0));
      } else {
        emit(op.local_get(EA));
        emit(op.local_get(FAN)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
        emit(op.local_get(FAE)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
        emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_sub);   // 清整數位元（wasm_emit 無 i64_xor）
        emit(op.i64_or); emit(op.i64_store(0));
      }
    };
    const swapAB64 = () => {
      for (const [x, y] of [[FAN, FBN], [FAE, FBE]]) {
        emit(op.local_get(x)); emit(op.local_set(FTMP));
        emit(op.local_get(y)); emit(op.local_set(x));
        emit(op.local_get(FTMP)); emit(op.local_set(y));
      }
      emit(op.local_get(FA64)); emit(op.local_set(FC64));
      emit(op.local_get(FB64)); emit(op.local_set(FA64));
      emit(op.local_get(FC64)); emit(op.local_set(FB64));
    };
    const arith64Emit = (opKey, isMem, mem64, intMem) => {
      loadRegExact(FPD, FAM, FA64);
      if (intMem) loadIntExact();   // §2.215 fiArith 整數運算元
      else if (isMem && mem64) {
        emit(op.local_get(FTMP)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(FBN));
        emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u);
        emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.i32_const(1023)); emit(op.i32_sub);
        emit(op.local_set(FBE));
        emit(op.local_get(FBE)); emit(op.i32_const(-1023)); emit(op.i32_ne); emit(op.if_i64);
        emit(op.local_get(FTMP)); emit(op.i32_const(0xfffff)); emit(op.i32_and); emit(op.i64_extend_i32_u);
        emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or);
        emit(op.i64_const(11)); emit(op.i64_shl);
        emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.else); emit(op.i64_const(0)); emit(op.end); emit(op.local_set(FB64));
      } else if (isMem) {
        emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_const(40)); emit(op.i64_shl);
        emit(op.local_set(FB64));
      } else loadRegExact(FQS, FBM, FB64);
      if (opKey === 1) {   // §2.212 exact PC64 fmul：128 位元乘積（32 位元 limb）正規化＋依 RC 捨入 64 位元
        emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_xor); emit(op.local_set(FRN));
        emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.local_get(FB64)); emit(op.i64_eqz);
        emit(op.i32_or); emit(op.if_void);
        zeroStore(false);   // 零乘積：號=xor、C1=0、PE 不變（同 add/sub 零路徑）
        emit(op.else);
        const lo32 = (x) => { emit(op.local_get(x)); emit(op.i64_const(32)); emit(op.i64_shl); emit(op.i64_const(32)); emit(op.i64_shr_u); };
        const hi32 = (x) => { emit(op.local_get(x)); emit(op.i64_const(32)); emit(op.i64_shr_u); };
        lo32(FA64); lo32(FB64); emit(op.i64_mul); emit(op.local_set(FC64));   // p0=a0*b0
        lo32(FA64); hi32(FB64); emit(op.i64_mul); emit(op.local_set(FD64));   // p1=a0*b1
        hi32(FA64); lo32(FB64); emit(op.i64_mul); emit(op.local_set(FH64));   // p2=a1*b0
        hi32(FA64); hi32(FB64); emit(op.i64_mul); emit(op.local_set(FM));     // p3=a1*b1
        lo32(FC64); emit(op.local_set(FK64));                                 // 乘積 lo 低 32
        hi32(FC64); lo32(FD64); emit(op.i64_add); lo32(FH64); emit(op.i64_add); emit(op.local_set(FC64));   // t=中段係數
        emit(op.local_get(FK64)); emit(op.local_get(FC64)); emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.i64_or); emit(op.local_set(FK64));                            // 乘積 lo
        emit(op.local_get(FM)); hi32(FD64); emit(op.i64_add); hi32(FH64); emit(op.i64_add);
        hi32(FC64); emit(op.i64_add); emit(op.local_set(FM));                 // 乘積 hi
        emit(op.local_get(FM)); emit(op.i64_const(0)); emit(op.i64_lt_s); emit(op.if_void);
        emit(op.local_get(FK64)); emit(op.local_set(FH64));                   // P>=2^127：keep=hi、rem=lo、E=EA+EB+1
        emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_add); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
        emit(op.else);
        emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.local_set(FH64));   // rem=lo<<1（exact，無 sticky）
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_shl);
        emit(op.local_get(FK64)); emit(op.i64_const(63)); emit(op.i64_shr_u); emit(op.i64_or); emit(op.local_set(FM));   // keep=(hi<<1)|(lo>>63)、E=EA+EB
        emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_add); emit(op.local_set(FE2));
        emit(op.end);
        // keep=FM、rem=FH64，依 RC 捨入 64 位元（同 §2.210 尾段，sticky=0）
        emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
        emit(op.local_set(FRC));
        emit(op.local_get(FH64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.local_set(FBITS));   // inexact
        emit(op.i32_const(0)); emit(op.local_set(FUP));
        emit(op.local_get(FBITS)); emit(op.if_void);
        emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
        emit(op.local_get(FH64)); emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl);
        emit(op.i64_gt_u);
        emit(op.local_get(FH64)); emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl);
        emit(op.i64_eq);
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
        emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FUP));
        emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
        emit(op.local_get(FRN)); emit(op.local_set(FUP));
        emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        emit(op.local_get(FRN)); emit(op.i32_eqz); emit(op.local_set(FUP));
        emit(op.end); emit(op.end); emit(op.end);
        emit(op.end);
        flags53(() => emit(op.local_get(FBITS)), () => emit(op.local_get(FUP)));
        emit(op.local_get(FM)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add);
        emit(op.local_set(FM));
        emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.if_void);   // 捨入進位溢出 keep
        emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FM));
        emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
        emit(op.end);
        storeExact64(FRN, FE2, FM);
        emit(op.end);
        return;
      }
      if (opKey === 6 || opKey === 7) {   // §2.213 exact PC64 fdiv/fdivr：64 步長除法，rem<除數判捨入
        if (opKey === 7) swapAB64();   // divr：被除數=B、除數=A（swap 後 A=被除數）
        emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_xor); emit(op.local_set(FRN));
        emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.if_void);
        zeroStore(false);   // 零被除數：號=xor、C1=0、PE 不變（除數非零由 gate 保證）
        emit(op.else);
        emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); emit(op.local_set(FE2));
        emit(op.local_get(FA64)); emit(op.local_get(FB64)); emit(op.i64_lt_u); emit(op.if_void);
        emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FE2));
        emit(op.local_get(FA64)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.local_set(FH64));
        emit(op.i32_const(1)); emit(op.local_set(FSTK));   // rem65 高位（FA64>=2^63）
        emit(op.else);
        emit(op.local_get(FA64)); emit(op.local_set(FH64));
        emit(op.i32_const(0)); emit(op.local_set(FSTK));
        emit(op.end);
        emit(op.i64_const(0)); emit(op.local_set(FM));   // K 商 mantissa
        emit(op.i32_const(64)); emit(op.local_set(FBL));
        emit(op.block); emit(op.loop);
        emit(op.local_get(FBL)); emit(op.i32_eqz); emit(op.br_if(1));
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.local_set(FM));
        emit(op.local_get(FSTK));
        emit(op.local_get(FH64)); emit(op.local_get(FB64)); emit(op.i64_lt_u); emit(op.i32_eqz);
        emit(op.i32_or); emit(op.if_void);   // rem65 >= 除數
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_or); emit(op.local_set(FM));
        emit(op.local_get(FH64)); emit(op.local_get(FB64)); emit(op.i64_sub); emit(op.local_set(FH64));
        emit(op.i32_const(0)); emit(op.local_set(FSTK));   // 減後 rem<除數
        emit(op.end);
        emit(op.local_get(FBL)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.local_set(FBL));
        emit(op.local_get(FBL)); emit(op.if_void);   // 非末位：rem 左移一位
        emit(op.local_get(FH64)); emit(op.i64_const(63)); emit(op.i64_shr_u);
        emit(op.i32_wrap_i64); emit(op.local_set(FSTK));
        emit(op.local_get(FH64)); emit(op.i64_const(1)); emit(op.i64_shl); emit(op.local_set(FH64));
        emit(op.end);
        emit(op.br(0));
        emit(op.end); emit(op.end);
        // keep=FM、rem=FH64（<除數 FB64）：2*rem vs 除數 以 rem vs 除數-rem 判（免溢位）
        emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
        emit(op.local_set(FRC));
        emit(op.local_get(FH64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.local_set(FBITS));   // inexact
        emit(op.i32_const(0)); emit(op.local_set(FUP));
        emit(op.local_get(FBITS)); emit(op.if_void);
        emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
        emit(op.local_get(FH64));
        emit(op.local_get(FB64)); emit(op.local_get(FH64)); emit(op.i64_sub);
        emit(op.i64_gt_u);
        emit(op.local_get(FH64));
        emit(op.local_get(FB64)); emit(op.local_get(FH64)); emit(op.i64_sub);
        emit(op.i64_eq);
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
        emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FUP));
        emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
        emit(op.local_get(FRN)); emit(op.local_set(FUP));
        emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        emit(op.local_get(FRN)); emit(op.i32_eqz); emit(op.local_set(FUP));
        emit(op.end); emit(op.end); emit(op.end);
        emit(op.end);
        flags53(() => emit(op.local_get(FBITS)), () => emit(op.local_get(FUP)));
        emit(op.local_get(FM)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add);
        emit(op.local_set(FM));
        emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.if_void);   // 捨入進位溢出 keep
        emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FM));
        emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
        emit(op.end);
        storeExact64(FRN, FE2, FM);
        emit(op.end);
        return;
      }
      if (opKey === 5) swapAB64();
      if (opKey !== 0) { emit(op.local_get(FBN)); emit(op.i32_const(1)); emit(op.i32_xor); emit(op.local_set(FBN)); }
      const clearC1 = () => { emit(op.local_get(FSW)); emit(op.i32_const(~0x200)); emit(op.i32_and); emit(op.local_set(FSW)); };
      emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.local_get(FB64)); emit(op.i64_eqz); emit(op.i32_and); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_eq); emit(op.if_i32);
      emit(op.local_get(FAN));
      emit(op.else);
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.i32_const(1)); emit(op.i32_eq);
      emit(op.end); emit(op.local_set(FRN));
      zeroStore(false);
      emit(op.else); emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.if_void);
      clearC1(); storeExact64(FBN, FBE, FB64);
      emit(op.else); emit(op.local_get(FB64)); emit(op.i64_eqz); emit(op.if_void);
      clearC1(); storeExact64(FAN, FAE, FA64);
      emit(op.else);
      // A 換成量值大者；FRN=大者符號（同號相加亦同），FSH=有效相減
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_lt_s);
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_eq);
      emit(op.local_get(FA64)); emit(op.local_get(FB64)); emit(op.i64_lt_u); emit(op.i32_and);
      emit(op.i32_or); emit(op.if_void); swapAB64(); emit(op.end);
      emit(op.local_get(FAN)); emit(op.local_set(FRN));
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_xor); emit(op.local_set(FSH));
      emit(op.local_get(FAE)); emit(op.local_set(FE2));
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); emit(op.local_set(FBL));   // d>=0
      emit(op.local_get(FBL)); emit(op.i32_const(64)); emit(op.i32_lt_s); emit(op.if_void);
      emit(op.local_get(FB64)); emit(op.local_get(FBL)); emit(op.i64_extend_i32_u); emit(op.i64_shr_u);
      emit(op.local_set(FC64));
      emit(op.local_get(FBL)); emit(op.i32_eqz); emit(op.if_i64); emit(op.i64_const(0));
      emit(op.else);
      emit(op.local_get(FB64)); emit(op.i32_const(64)); emit(op.local_get(FBL)); emit(op.i32_sub);
      emit(op.i64_extend_i32_u); emit(op.i64_shl);
      emit(op.end); emit(op.local_set(FD64));
      emit(op.i32_const(0)); emit(op.local_set(FSTK));
      emit(op.else); emit(op.local_get(FBL)); emit(op.i32_const(128)); emit(op.i32_lt_s); emit(op.if_void);
      emit(op.i64_const(0)); emit(op.local_set(FC64));
      emit(op.local_get(FB64)); emit(op.local_get(FBL)); emit(op.i32_const(64)); emit(op.i32_sub);
      emit(op.i64_extend_i32_u); emit(op.i64_shr_u); emit(op.local_set(FD64));
      emit(op.local_get(FBL)); emit(op.i32_const(64)); emit(op.i32_gt_s);
      emit(op.local_get(FB64)); emit(op.i32_const(128)); emit(op.local_get(FBL)); emit(op.i32_sub);
      emit(op.i64_extend_i32_u); emit(op.i64_shl); emit(op.i64_eqz); emit(op.i32_eqz);
      emit(op.i32_and); emit(op.local_set(FSTK));
      emit(op.else);
      emit(op.i64_const(0)); emit(op.local_set(FC64));
      emit(op.i64_const(0)); emit(op.local_set(FD64));
      emit(op.i32_const(1)); emit(op.local_set(FSTK));
      emit(op.end); emit(op.end);
      emit(op.local_get(FSH)); emit(op.if_void);
      emit(op.i64_const(0)); emit(op.local_get(FD64)); emit(op.i64_sub); emit(op.local_set(FK64));
      emit(op.local_get(FA64)); emit(op.local_get(FC64)); emit(op.i64_sub);
      emit(op.local_get(FD64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.i64_extend_i32_u);
      emit(op.i64_sub); emit(op.local_set(FM));
      emit(op.local_get(FSTK)); emit(op.if_void);   // 真值 = M128-delta，改寫成 (M128-1)+sticky
      emit(op.local_get(FK64)); emit(op.i64_eqz); emit(op.if_void);
      emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_sub); emit(op.local_set(FM));
      emit(op.end);
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_sub); emit(op.local_set(FK64));
      emit(op.end);
      emit(op.else);
      emit(op.local_get(FD64)); emit(op.local_set(FK64));
      emit(op.local_get(FA64)); emit(op.local_get(FC64)); emit(op.i64_add); emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.local_get(FA64)); emit(op.i64_lt_u); emit(op.if_void);   // 128 位元進位：右移 1、E+1
      emit(op.local_get(FSTK));
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
      emit(op.i32_or); emit(op.local_set(FSTK));
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_shr_u);
      emit(op.local_get(FM)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.local_set(FK64));
      emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_shr_u);
      emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_or);
      emit(op.local_set(FM));
      emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
      emit(op.end);
      emit(op.end);
      emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.local_get(FK64)); emit(op.i64_eqz);
      emit(op.i32_and); emit(op.if_void);   // exact 消去零：號依 RC1
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_set(FRN));
      zeroStore(false);
      emit(op.else);
      emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.if_i32);
      emit(op.i32_const(64)); emit(op.local_get(FK64)); emit(op.i64_clz); emit(op.i32_wrap_i64); emit(op.i32_add);
      emit(op.else); emit(op.local_get(FM)); emit(op.i64_clz); emit(op.i32_wrap_i64); emit(op.end);
      emit(op.local_set(FBL));   // 正規化左移量
      emit(op.local_get(FE2)); emit(op.local_get(FBL)); emit(op.i32_sub); emit(op.local_set(FE2));
      emit(op.local_get(FBL)); emit(op.i32_eqz); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FBL)); emit(op.i32_const(64)); emit(op.i32_lt_s); emit(op.if_void);
      emit(op.local_get(FM)); emit(op.local_get(FBL)); emit(op.i64_extend_i32_u); emit(op.i64_shl);
      emit(op.local_get(FK64)); emit(op.i32_const(64)); emit(op.local_get(FBL)); emit(op.i32_sub);
      emit(op.i64_extend_i32_u); emit(op.i64_shr_u); emit(op.i64_or); emit(op.local_set(FM));
      emit(op.local_get(FK64)); emit(op.local_get(FBL)); emit(op.i64_extend_i32_u); emit(op.i64_shl);
      emit(op.local_set(FK64));
      emit(op.else);
      emit(op.local_get(FK64)); emit(op.local_get(FBL)); emit(op.i32_const(64)); emit(op.i32_sub);
      emit(op.i64_extend_i32_u); emit(op.i64_shl); emit(op.local_set(FM));
      emit(op.i64_const(0)); emit(op.local_set(FK64));
      emit(op.end); emit(op.end);
      // keep=FM、rem=FK64、sticky=FSTK，依 RC 捨入 64 位元
      emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
      emit(op.local_set(FRC));
      emit(op.local_get(FK64)); emit(op.i64_eqz); emit(op.i32_eqz); emit(op.local_get(FSTK));
      emit(op.i32_or); emit(op.local_set(FBITS));   // inexact
      emit(op.i32_const(0)); emit(op.local_set(FUP));
      emit(op.local_get(FBITS)); emit(op.if_void);
      emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.i64_gt_u);
      emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl);
      emit(op.i64_eq);
      emit(op.local_get(FSTK));
      emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
      emit(op.i32_or); emit(op.i32_and); emit(op.i32_or); emit(op.local_set(FUP));
      emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FRN)); emit(op.local_set(FUP));
      emit(op.else); emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FRN)); emit(op.i32_eqz); emit(op.local_set(FUP));
      emit(op.end); emit(op.end); emit(op.end);
      emit(op.end);
      flags53(() => emit(op.local_get(FBITS)), () => emit(op.local_get(FUP)));
      emit(op.local_get(FM)); emit(op.local_get(FUP)); emit(op.i64_extend_i32_u); emit(op.i64_add);
      emit(op.local_set(FM));
      emit(op.local_get(FM)); emit(op.i64_eqz); emit(op.if_void);   // 捨入進位溢出 keep
      emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FM));
      emit(op.local_get(FE2)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.local_set(FE2));
      emit(op.end);
      storeExact64(FRN, FE2, FM);
      emit(op.end);
      emit(op.end); emit(op.end); emit(op.end);
    };
    // §2.211 fcom exact（FPATH=3）：運算元 exact 已知（mant24/mask/m64/零）時
    // 以 sign/exp/m64 直接比較。gate：gateRegExact＋mem 常態/零（m32 denormal
    // 經 loadF32Op 正規化為 mant24+指數，亦 exact）；C3/C2/C0 同 fcomEmit、無 IE。
    const fcomExactEmit = (isMem, mem64, intMem) => {
      loadRegExact(FPD, FAM, FA64);
      if (intMem) loadIntExact();   // §2.215 ficom 整數運算元
      else if (isMem && mem64) {
        emit(op.local_get(FTMP)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(FBN));
        emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u);
        emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.i32_const(1023)); emit(op.i32_sub);
        emit(op.local_set(FBE));
        emit(op.local_get(FBE)); emit(op.i32_const(-1023)); emit(op.i32_ne); emit(op.if_i64);
        emit(op.local_get(FTMP)); emit(op.i32_const(0xfffff)); emit(op.i32_and); emit(op.i64_extend_i32_u);
        emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or);
        emit(op.i64_const(11)); emit(op.i64_shl);
        emit(op.i64_const(1)); emit(op.i64_const(63)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.else); emit(op.i64_const(0)); emit(op.end); emit(op.local_set(FB64));
      } else if (isMem) {
        emit(op.local_get(FBM)); emit(op.i64_extend_i32_u); emit(op.i64_const(40)); emit(op.i64_shl);
        emit(op.local_set(FB64));
      } else loadRegExact(FQS, FBM, FB64);
      emit(op.i32_const(0)); emit(op.local_set(FTMP));   // rel：0 eq、1 lt、2 gt
      emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.local_get(FB64)); emit(op.i64_eqz);
      emit(op.i32_and); emit(op.if_void);   // 雙零 eq（號無關）
      emit(op.else);
      emit(op.local_get(FA64)); emit(op.i64_eqz); emit(op.if_void);
      emit(op.local_get(FBN)); emit(op.if_i32); emit(op.i32_const(2)); emit(op.else); emit(op.i32_const(1)); emit(op.end);
      emit(op.local_set(FTMP));
      emit(op.else); emit(op.local_get(FB64)); emit(op.i64_eqz); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end);
      emit(op.local_set(FTMP));
      emit(op.else);
      emit(op.local_get(FAN)); emit(op.local_get(FBN)); emit(op.i32_ne); emit(op.if_void);
      emit(op.local_get(FAN)); emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end);
      emit(op.local_set(FTMP));
      emit(op.else);   // 同號比量值
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_ne); emit(op.if_void);
      emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_lt_s);
      emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end);
      emit(op.local_set(FTMP));
      emit(op.else);
      emit(op.local_get(FA64)); emit(op.local_get(FB64)); emit(op.i64_ne); emit(op.if_void);
      emit(op.local_get(FA64)); emit(op.local_get(FB64)); emit(op.i64_lt_u);
      emit(op.if_i32); emit(op.i32_const(1)); emit(op.else); emit(op.i32_const(2)); emit(op.end);
      emit(op.local_set(FTMP));
      emit(op.end); emit(op.end);   // mant / exp
      emit(op.local_get(FAN)); emit(op.if_void);   // 負數反轉 lt/gt
      emit(op.local_get(FTMP)); emit(op.if_void);
      emit(op.i32_const(3)); emit(op.local_get(FTMP)); emit(op.i32_sub); emit(op.local_set(FTMP));
      emit(op.end); emit(op.end);
      emit(op.end);   // sign
      emit(op.end);   // B 零
      emit(op.end);   // A 零
      emit(op.end);   // 雙零
      emit(op.local_get(FSW)); emit(op.i32_const(~0x4500)); emit(op.i32_and); emit(op.local_set(FSW));
      emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x100)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
      emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x4000)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
    };
    const fcom53Emit = (isMem, mem64, intMem) => {
      loadRegF64(FPD, FAN, FAM, FAE, F0);
      if (isMem) {
        if (intMem) {
          emit(op.local_get(FBITS)); emit(op.f64_convert_i32_s); emit(op.local_set(F1));
        } else if (mem64) {
          emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
          emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or);
          emit(op.f64_reinterpret_i64); emit(op.local_set(F1));
        } else {
          emit(op.local_get(FBITS)); emit(op.f32_reinterpret_i32); emit(op.f64_promote_f32); emit(op.local_set(F1));
        }
      } else loadRegF64(FQS, FBN, FBM, FBE, F1);
      emit(op.local_get(FSW)); emit(op.i32_const(~0x4500)); emit(op.i32_and); emit(op.local_set(FSW));
      emit(op.local_get(F0)); emit(op.local_get(F1)); emit(op.f64_lt); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x100)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
      emit(op.local_get(F0)); emit(op.local_get(F1)); emit(op.f64_eq); emit(op.if_void);
      emit(op.local_get(FSW)); emit(op.i32_const(0x4000)); emit(op.i32_or); emit(op.local_set(FSW));
      emit(op.end);
    };
    // 主入口：ins.op==='x87'。不支援的形狀丟 translate 錯誤走 escape（emitSafe）。
    const x87Emit = (ins) => {
      if (!x87Inline) throw new Error('translate: unknown op x87');
      const b = ins.b, reg = ins.reg, i = ins.sti;
      const ARITH_DC = { 0: 0, 1: 1, 4: 5, 5: 4, 6: 7, 7: 6 };
      // 決定形狀；不支援直接丟出（在任何 emit 之前）
      let kind = null, opKey = -1, popAfter = false, pop2 = false, mem64 = false, trunc64 = false;   // pop2：fcompp 連彈兩次（§2.176）
      let int16 = false, constK = 0, comi = false;   // int16：DF /0..3 的 m16 整數讀寫；constK：D9 E9..ED 的常數載入
      if (ins.mem) {
        if ((b === 0xd8 || b === 0xdc) && (reg === 0 || reg === 1 || reg === 4 || reg === 5 || reg === 6 || reg === 7)) { kind = 'arithMem'; opKey = reg; mem64 = b === 0xdc; }
        else if ((b === 0xd8 || b === 0xdc) && (reg === 2 || reg === 3)) { kind = 'fcomMem'; popAfter = reg === 3; mem64 = b === 0xdc; }
        else if (b === 0xdb && reg === 0) kind = 'fild32';
        else if (b === 0xdf && reg === 0) { kind = 'fild32'; int16 = true; }
        else if (b === 0xdf && reg <= 3) { kind = 'fist32'; popAfter = reg !== 2; int16 = true; }
        else if (b === 0xdb && reg === 5) kind = 'fld80';   // §2.177 fld tbyte（Diablo 數學庫 1393 次逃脫）
        else if (b === 0xdb && reg === 7) { kind = 'fst80'; popAfter = true; }   // §2.177 fstp tbyte
        else if (b === 0xdf && reg === 5) kind = 'fild64';   // §2.176 fild m64（Diablo 50 秒逃脫 16335 次）
        else if (b === 0xdd && reg === 7) kind = 'fnstswMem';   // §2.176 fnstsw m16（19309 次）
        else if ((b === 0xdf && reg === 7) || (b === 0xdd && reg === 1)) { kind = 'fist64'; popAfter = true; trunc64 = b === 0xdd; }
        else if (b === 0xd9 && reg === 0) kind = 'fldMem';
        else if (b === 0xd9 && (reg === 2 || reg === 3)) { kind = 'fstMem'; popAfter = reg === 3; }
        else if (b === 0xd9 && reg === 5) kind = 'fldcw';
        else if (b === 0xd9 && reg === 7) kind = 'fnstcw';
        else if (b === 0xdb && (reg === 1 || reg === 2 || reg === 3)) { kind = 'fist32'; popAfter = reg !== 2; }
        else if (b === 0xdd && reg === 0) kind = 'fld64';
        else if (b === 0xdd && (reg === 2 || reg === 3)) { kind = 'fst64'; popAfter = reg === 3; }
        else if ((b === 0xda || b === 0xde) && (reg === 0 || reg === 1 || reg === 4 || reg === 5 || reg === 6 || reg === 7)) { kind = 'fiArith'; opKey = reg; }
        else if ((b === 0xda || b === 0xde) && (reg === 2 || reg === 3)) { kind = 'fiCom'; popAfter = reg === 3; }
      } else {
        if (b === 0xd8 && (reg === 0 || reg === 1 || reg === 4 || reg === 5 || reg === 6 || reg === 7)) { kind = 'arithReg'; opKey = reg; }
        else if (b === 0xd8 && (reg === 2 || reg === 3)) { kind = 'fcomReg'; popAfter = reg === 3; }
        else if (b === 0xd9 && reg === 0) kind = 'fldReg';
        else if (b === 0xd9 && reg === 1) kind = 'fxch';
        else if (b === 0xd9 && reg === 2 && i === 0) kind = 'fnop';
        else if (b === 0xd9 && reg === 4 && (i === 0 || i === 1)) kind = i === 0 ? 'fchs' : 'fabs';
        else if (b === 0xd9 && reg === 4 && i === 5) kind = 'fxam';   // §2.176 fxam（19309 次）
        else if (b === 0xd9 && reg === 4 && i === 4) kind = 'ftst';   // §2.177 ftst（1393 次）
        else if (b === 0xd9 && reg === 7 && i === 5) kind = 'fscale';   // §2.177 fscale（1393 次）
        else if (b === 0xde && reg === 3 && i === 1) { kind = 'fcomReg'; popAfter = true; pop2 = true; }   // §2.176 fcompp（1393 次）
        else if (b === 0xda && reg === 5 && i === 1) { kind = 'fcomReg'; popAfter = true; pop2 = true; }   // fucompp（DA E9）：同 fcompp；非數值由 gate 擋給直譯器
        else if ((b === 0xdb || b === 0xdf) && (reg === 5 || reg === 6)) { kind = 'fcomReg'; comi = true; popAfter = b === 0xdf; }   // fucomi／fcomi（p）：結果寫 EFLAGS
        else if ((b === 0xda || b === 0xdb) && reg <= 3) kind = 'fcmov';   // fcmovb／e／be／u 與反條件
        else if (b === 0xdc && ARITH_DC[reg] !== undefined) { kind = 'arithRegRev'; opKey = ARITH_DC[reg]; }
        else if (b === 0xde && ARITH_DC[reg] !== undefined && !(reg === 3 && i === 1)) { kind = 'arithRegRev'; opKey = ARITH_DC[reg]; popAfter = true; }
        else if (b === 0xdd && (reg === 2 || reg === 3)) { kind = 'fstReg'; popAfter = reg === 3; }
        else if (b === 0xdd && (reg === 4 || reg === 5)) { kind = 'fcomReg'; popAfter = reg === 5; }
        else if (b === 0xdc && (reg === 2 || reg === 3)) { kind = 'fcomReg'; popAfter = reg === 3; }
        else if (b === 0xd9 && reg === 7 && i === 2) kind = 'fsqrt';
        else if (b === 0xd9 && reg === 7 && (i === 6 || i === 7)) kind = i === 6 ? 'fsin' : 'fcos';   // 就地呼叫 trigMirror（見 gate 段）
        else if (b === 0xd9 && reg === 6 && i === 2) kind = 'fptan';
        else if (b === 0xd9 && reg === 6 && (i === 0 || i === 1 || i === 3)) { kind = 'fmath'; opKey = i === 0 ? 0 : i === 1 ? 1 : 3; popAfter = i !== 0; }   // f2xm1／fyl2x／fpatan
        else if (b === 0xd9 && reg === 7 && i === 1) { kind = 'fmath'; opKey = 2; popAfter = true; }   // fyl2xp1
        else if (b === 0xd9 && reg === 7 && i === 3) { kind = 'fmath'; opKey = 4; }   // fsincos
        else if (b === 0xd9 && reg === 6 && (i === 6 || i === 7)) { kind = 'fstp_top'; opKey = i === 6 ? 7 : 1; }   // fdecstp／fincstp
        else if (b === 0xdd && reg === 0) kind = 'ffree';
        else if (b === 0xdf && reg === 0) { kind = 'ffree'; popAfter = true; }   // ffreep
        else if (b === 0xdb && reg === 4 && i === 2) kind = 'fnclex';   // 音訊解碼的內層迴圈（MP3）：就地算 tan 再壓入 1
        else if (b === 0xd9 && reg === 7 && i === 4) kind = 'frndint';
        else if (b === 0xdf && reg === 4 && i === 0) kind = 'fnstsw';
        else if (b === 0xd9 && reg === 5 && i >= 1 && i <= 5) { kind = 'fld80'; constK = i; }   // fldl2t/l2e/pi/lg2/ln2：64 位元尾數，走 exact-80 路徑
        else if (b === 0xd9 && reg === 5 && (i === 0 || i === 6)) kind = 'fldConst';   // fld1/fldz（其餘常數非 24/53 精確，mirror 存不下 64 位元 m，走 escape）
      }
      if (!kind) throw new Error('translate: unknown op x87');
      if (jitOff('x87new') && (pop2 || kind === 'fild64' || kind === 'fnstswMem' || kind === 'fxam' || kind === 'fld80' || kind === 'fst80' || kind === 'ftst' || kind === 'fscale'))
        throw new Error('translate: unknown op x87');   // §2.192 §2.176/177 新 inline 群組
      if (x87Disable) {
        const dis = x87Disable.split(',');
        if (dis.includes('conv') && (kind === 'fild32' || kind === 'fist64' || kind === 'frndint' || kind === 'fsqrt'))
          throw new Error('translate: unknown op x87');
        if (dis.includes('dcfcom') && kind === 'fcomReg' && b === 0xdc)
          throw new Error('translate: unknown op x87');
        if (dis.includes('fi153') && (kind === 'fiArith' || kind === 'fiCom' || kind === 'fldConst'))
          throw new Error('translate: unknown op x87');   // §2.153 A/B 開關
      }
      if (kind === 'fnop') return;
      // §2.327 push 形狀先物化（delta7 槽可能放活邏輯暫存器）；fxch/pop 更新
      // fxPermAfter 供 gate-fail escape 後 re-permute，本體路徑在下方逐步套用。
      const fxPush = kind === 'fldMem' || kind === 'fldReg' || kind === 'fld64' || kind === 'fld80'
        || kind === 'fild32' || kind === 'fild64' || kind === 'fldConst' || kind === 'fptan' || kind === 'fstp_top' || (kind === 'fmath' && opKey === 4);
      if (fxRename && fxPush) fxFlush();
      const fxPermBefore = fxPerm.slice();
      let fxPermAfter = fxPermBefore.slice();
      if (fxRename && kind === 'fxch') { const t = fxPermAfter[0]; fxPermAfter[0] = fxPermAfter[i]; fxPermAfter[i] = t; }
      if (fxRename && popAfter) {
        const popOnce = (pm) => { const q = []; for (let k = 0; k < 7; k++) q[k] = (pm[k + 1] + 7) & 7; q[7] = (pm[0] + 7) & 7; return q; };
        fxPermAfter = popOnce(fxPermAfter); if (pop2) fxPermAfter = popOnce(fxPermAfter);
      }
      memWrite = true;   // x87 可能寫記憶體/狀態：越界不重跑（與 escape 相同保守）
      slotLoad(64, FCW); slotLoad(65, FSW); slotLoad(66, FTW);
      if (countInstr) {   // 量測用：x87 指令依精度控制分桶（狀態區 slot 121..124 = cw.PC 0..3）
        const addr = () => { emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_const(2)); emit(op.i32_shl); emit(op.i32_const(S + 4 * 121)); emit(op.i32_add); };
        addr(); addr(); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0));
      }
      gateInit();
      // 記憶體運算元先載入 FBITS（fstMem 只算 EA，存入在 gate 後）
      if (ins.mem) {
        addrEmit(ins.mem);
        const msz = (kind === 'fld80' || kind === 'fst80') ? 10 : (kind === 'fldcw' || kind === 'fnstcw' || kind === 'fnstswMem' || ((kind === 'fiArith' || kind === 'fiCom') && b === 0xde) || int16) ? 2 : (kind === 'fld64' || kind === 'fst64' || kind === 'fist64' || kind === 'fild64' || mem64) ? 8 : 4;
        const mwr = kind === 'fstMem' || kind === 'fnstcw' || kind === 'fnstswMem' || kind === 'fist32' || kind === 'fst64' || kind === 'fist64' || kind === 'fst80';
        nullGuard(msz, mwr ? 2 : 1); emit(op.local_set(EA));
        if (kind === 'fldcw') { emit(op.local_get(EA)); emit(op.i32_load16_u(0)); emit(op.local_set(FBITS)); }
        else if (((kind === 'fiArith' || kind === 'fiCom') && b === 0xde) || (int16 && kind === 'fild32')) { emit(op.local_get(EA)); emit(op.i32_load16_s(0)); emit(op.local_set(FBITS)); }
        else if (kind === 'fld80') {   // §2.177：FBITS=m lo32、FTMP=m hi32、FBN=se16
          emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_set(FBITS));
          emit(op.local_get(EA)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.i32_load(0)); emit(op.local_set(FTMP));
          emit(op.local_get(EA)); emit(op.i32_const(8)); emit(op.i32_add); emit(op.i32_load16_u(0)); emit(op.local_set(FBN));
        } else if (kind === 'fld64' || kind === 'fild64' || mem64) {
          emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_set(FBITS));       // lo
          emit(op.local_get(EA)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.i32_load(0)); emit(op.local_set(FTMP));   // hi
        } else if (kind !== 'fstMem' && kind !== 'fnstcw' && kind !== 'fnstswMem' && kind !== 'fist32' && kind !== 'fst64' && kind !== 'fist64' && kind !== 'fst80') {
          emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_set(FBITS));
        }
      }
      if (constK) {   // 常數值與直譯器 x87.js 相同（不隨捨入控制改變）
        const K = [[0x4000, 0xd49a784b, 0xcd1b8afe], [0x3fff, 0xb8aa3b29, 0x5c17f0bc], [0x4000, 0xc90fdaa2, 0x2168c235], [0x3ffd, 0x9a209a84, 0xfbcff799], [0x3ffe, 0xb17217f7, 0xd1cf79ac]][constK - 1];
        emit(op.i32_const(K[2] | 0)); emit(op.local_set(FBITS)); emit(op.i32_const(K[1] | 0)); emit(op.local_set(FTMP)); emit(op.i32_const(K[0])); emit(op.local_set(FBN));
      }
      // 依形狀載入運算元＋gate
      if (kind === 'arithMem' || kind === 'fcomMem') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        if (!mem64) loadF32Op();
        gateCommon(false);
        if (kind === 'arithMem') {
          pc53Gate(opKey);
          if (x87Pc53 && (mem64 || !x87Disable.includes('fi153'))) {   // §2.152 PC24 mem64、§2.153 PC24 mem32 -> FPATH=2（RC1 除外，見 round24Flags）
            emit(op.local_get(FPATH)); emit(op.i32_eqz);
            emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); emit(op.i32_and);
            emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
            emit(op.i32_const(1)); emit(op.i32_ne); emit(op.i32_and);
            emit(op.if_void); emit(op.i32_const(2)); emit(op.local_set(FPATH)); emit(op.end);
          }
        }
        else {   // §2.211 fcomMem：A exact 已知（mant24/mask/m64/零）走 FPATH=3 exact 比較
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s);
          maskBit(FPD); emit(op.i32_or); m64Known(FPD); emit(op.i32_or);
          emit(op.if_i32); emit(op.i32_const(3)); emit(op.else); emit(op.i32_const(1)); emit(op.end);
          emit(op.local_set(FPATH));
        }
        emit(op.local_get(FPATH)); emit(op.i32_const(1)); emit(op.i32_eq);
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.i32_or); emit(op.if_void);
        gateRegF64(FPD, FAM, FAE, -450, 450);
        if (mem64) gateAnd(() => {   // m64：exp11!=0x7ff 且（真零或 |exp|<=450）；exp11 借 FBN
          emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u);
          emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.local_set(FBN));
          emit(op.local_get(FBN)); emit(op.i32_const(0x7ff)); emit(op.i32_ne);
          emit(op.local_get(FBN)); emit(op.i32_eqz);
          emit(op.local_get(FTMP)); emit(op.i32_const(0xfffff)); emit(op.i32_and);
          emit(op.local_get(FBITS)); emit(op.i32_or); emit(op.i32_eqz); emit(op.i32_and);
          emit(op.local_get(FBN)); emit(op.i32_const(573)); emit(op.i32_sub);
          emit(op.i32_const(900)); emit(op.i32_le_u); emit(op.i32_or); emit(op.i32_and);
        });
        else gateAnd(() => { emit(op.local_get(FBITS)); emit(op.i32_const(23)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_const(0xff)); emit(op.i32_ne); });
        if (opKey === 6) gateAnd(() => {
          if (mem64) { emit(op.local_get(FBITS)); emit(op.local_get(FTMP)); emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i32_or); }
          else emit(op.local_get(FBM));
          emit(op.i32_const(0)); emit(op.i32_ne);
        });
        if (opKey === 7) gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        emit(op.else); emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        gateRegExact(FPD, FAM, FAE);   // §2.210 exact PC64 add/sub
        if (mem64) gateAnd(() => {   // m64：exp11!=0x7ff 且（真零或常態；denormal escape）
          emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u);
          emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.local_set(FRC));
          emit(op.local_get(FRC)); emit(op.i32_const(0x7ff)); emit(op.i32_ne);
          emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.i32_eqz);
          emit(op.local_get(FTMP)); emit(op.i32_const(0xfffff)); emit(op.i32_and);
          emit(op.local_get(FBITS)); emit(op.i32_or); emit(op.i32_eqz); emit(op.i32_or); emit(op.i32_and);
        });
        else gateAnd(() => { emit(op.local_get(FBITS)); emit(op.i32_const(23)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_const(0xff)); emit(op.i32_ne); });
        if (opKey === 1) gateAnd(() => {   // §2.212 fmul：指數和限 [-16380,16381]（正規化/捨入進位不溢位、不進 denormal）；零運算元免
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          if (mem64) { emit(op.local_get(FBITS)); emit(op.local_get(FTMP)); emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i32_or); emit(op.i32_eqz); }
          else { emit(op.local_get(FBM)); emit(op.i32_eqz); }
          emit(op.i32_or);
          emit(op.local_get(FAE));
          if (mem64) { emit(op.local_get(FRC)); emit(op.i32_const(1023)); emit(op.i32_sub); emit(op.i32_add); }
          else { emit(op.local_get(FBE)); emit(op.i32_add); }
          emit(op.i32_const(16380)); emit(op.i32_add); emit(op.i32_const(32761)); emit(op.i32_le_u);
          emit(op.i32_or);
        });
        if (opKey === 6 || opKey === 7) gateAnd(() => {   // §2.213 fdiv：除數非零；指數差（被除數-除數）限 [-16381,16382]，零被除數免
          const memZero = () => { if (mem64) { emit(op.local_get(FBITS)); emit(op.local_get(FTMP)); emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i32_or); emit(op.i32_eqz); } else { emit(op.local_get(FBM)); emit(op.i32_eqz); } };
          const memNonZero = () => { if (mem64) { emit(op.local_get(FBITS)); emit(op.local_get(FTMP)); emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i32_or); } else { emit(op.local_get(FBM)); } emit(op.i32_const(0)); emit(op.i32_ne); };
          if (opKey === 6) { memNonZero(); emit(op.local_get(FAM)); emit(op.i32_eqz); }
          else { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); memZero(); }
          if (opKey === 6) { emit(op.local_get(FAE)); if (mem64) { emit(op.local_get(FRC)); emit(op.i32_const(1023)); emit(op.i32_sub); } else { emit(op.local_get(FBE)); } emit(op.i32_sub); }
          else { if (mem64) { emit(op.local_get(FRC)); emit(op.i32_const(1023)); emit(op.i32_sub); } else { emit(op.local_get(FBE)); } emit(op.local_get(FAE)); emit(op.i32_sub); }
          emit(op.i32_const(16381)); emit(op.i32_add); emit(op.i32_const(32763)); emit(op.i32_le_u);
          emit(op.i32_or); emit(op.i32_and);
        });
        emit(op.else);
        if (kind === 'arithMem') gateAnd(() => { emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); });
        if (mem64) gateAnd(() => { emit(op.i32_const(0)); });   // mem64 只走 FPATH1/2；FPATH0（PC24 RC1）escape
        gateRegOp(FPD, FAM, FAE);
        if (!mem64) gateAnd(() => { emit(op.local_get(FBITS)); emit(op.i32_const(23)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_const(0xff)); emit(op.i32_ne); });
        if (opKey === 6) gateAnd(() => { emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        if (opKey === 7) gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        emit(op.end); emit(op.end);
      } else if (kind === 'fldMem') {
        gateCommon(false);
        gateAnd(() => { emit(op.local_get(FBITS)); emit(op.i32_const(23)); emit(op.i32_shr_u); emit(op.i32_const(0xff)); emit(op.i32_and); emit(op.i32_const(0xff)); emit(op.i32_ne); });
        loadF32Op();
      } else if (kind === 'fstMem') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s);
        maskBit(FPD); emit(op.i32_eqz); emit(op.i32_and); m64Known(FPD); emit(op.i32_and);
        emit(op.if_i32); emit(op.i32_const(2));   // §2.211 exact m64 -> m32
        emit(op.else); emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.end);
        emit(op.local_set(FPATH));
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { emit(op.local_get(FAE)); emit(op.i32_const(126)); emit(op.i32_add); emit(op.i32_const(252)); emit(op.i32_le_u); });   // E in [-126,126]
        emit(op.else); emit(op.local_get(FPATH)); emit(op.if_void);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { maskBit(FPD); });
        gateAnd(() => { emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); });
        gateAnd(() => { emit(op.local_get(FAE)); emit(op.i32_const(126)); emit(op.i32_add); emit(op.i32_const(253)); emit(op.i32_le_u); });
        emit(op.else);
        gateRegOp(FPD, FAM, FAE);
        gateAnd(() => {
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FAE)); emit(op.i32_const(126)); emit(op.i32_add); emit(op.i32_const(253)); emit(op.i32_le_u);
          emit(op.i32_or);
        });
        emit(op.end); emit(op.end);
      } else if (kind === 'arithReg' || kind === 'fcomReg' || kind === 'arithRegRev') {
        if (kind === 'arithRegRev') { topTo(FQS, 0); topTo(FPD, i); }
        else { topTo(FPD, 0); topTo(FQS, i); }
        loadRegOp(FPD, FAN, FAM, FAE); loadRegOp(FQS, FBN, FBM, FBE);
        gateCommon(false);
        if (kind === 'fcomReg') {   // §2.211 雙邊 exact 已知走 FPATH=3
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s);
          maskBit(FPD); emit(op.i32_or); m64Known(FPD); emit(op.i32_or);
          emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ge_s);
          maskBit(FQS); emit(op.i32_or); m64Known(FQS); emit(op.i32_or);
          emit(op.i32_and); emit(op.if_i32); emit(op.i32_const(3));
          emit(op.else);
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s);
          emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_lt_s);
          emit(op.i32_or); emit(op.end); emit(op.local_set(FPATH));
        } else {
          pc53Gate(opKey);
          if (x87Pc53 && !x87Disable.includes('fi153')) {   // §2.153 PC24 reg arith -> FPATH=2 f64 round24（RC1 除外）
            emit(op.local_get(FPATH)); emit(op.i32_eqz);
            emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); emit(op.i32_and);
            emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
            emit(op.i32_const(1)); emit(op.i32_ne); emit(op.i32_and);
            emit(op.if_void); emit(op.i32_const(2)); emit(op.local_set(FPATH)); emit(op.end);
          }
        }
        emit(op.local_get(FPATH)); emit(op.i32_const(1)); emit(op.i32_eq);
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.i32_or); emit(op.if_void);
        gateRegF64(FPD, FAM, FAE, -450, 450); gateRegF64(FQS, FBM, FBE, -450, 450);
        if (opKey === 6) gateAnd(() => { emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        if (opKey === 7) gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        emit(op.else); emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        gateRegExact(FPD, FAM, FAE); gateRegExact(FQS, FBM, FBE);   // §2.210 exact PC64 add/sub
        if (opKey === 1) gateAnd(() => {   // §2.212 fmul 指數和限 [-16380,16381]；零運算元免
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.i32_or);
          emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_add);
          emit(op.i32_const(16380)); emit(op.i32_add); emit(op.i32_const(32761)); emit(op.i32_le_u);
          emit(op.i32_or);
        });
        if (opKey === 6 || opKey === 7) gateAnd(() => {   // §2.213 fdiv：除數非零；指數差限 [-16381,16382]，零被除數免
          if (opKey === 6) { emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ne); emit(op.local_get(FAM)); emit(op.i32_eqz); }
          else { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); emit(op.local_get(FBM)); emit(op.i32_eqz); }
          if (opKey === 6) { emit(op.local_get(FAE)); emit(op.local_get(FBE)); emit(op.i32_sub); }
          else { emit(op.local_get(FBE)); emit(op.local_get(FAE)); emit(op.i32_sub); }
          emit(op.i32_const(16381)); emit(op.i32_add); emit(op.i32_const(32763)); emit(op.i32_le_u);
          emit(op.i32_or); emit(op.i32_and);
        });
        emit(op.else);
        if (kind !== 'fcomReg') gateAnd(() => { emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); });
        gateRegOp(FPD, FAM, FAE); gateRegOp(FQS, FBM, FBE);
        if (opKey === 6) gateAnd(() => { emit(op.local_get(FBM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        if (opKey === 7) gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); });
        emit(op.end); emit(op.end);
      } else if (kind === 'fldReg') {
        topTo(FQS, i); topTo(FPD, 7);
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
        gateAnd(() => { tagOf(FQS); emit(op.i32_const(3)); emit(op.i32_ne); });
        // 非 24 精確值須有 f64 mirror（mask）才可搬移，否則 64 位元 m 只在 JS 物件裡、
        // mirror 搬移會遺失且讓物件 mant24 stale（§2.147 Bad surface extents 根因）
        regLoad(FQS, false, FTMP);
        gateAnd(() => { emit(op.local_get(FTMP)); emit(op.i32_const(0)); emit(op.i32_ge_s); maskBit(FQS); emit(op.i32_or); m64Known(FQS); emit(op.i32_or); });   // §2.209 m64 已知亦可搬
      } else if (kind === 'fxch' || kind === 'fstReg') {
        topTo(FPD, 0); topTo(FQS, i);
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        regLoad(FPD, false, FTMP);
        gateAnd(() => { emit(op.local_get(FTMP)); emit(op.i32_const(0)); emit(op.i32_ge_s); maskBit(FPD); emit(op.i32_or); m64Known(FPD); emit(op.i32_or); });   // §2.209
        if (kind === 'fxch') { gateAnd(() => { tagOf(FQS); emit(op.i32_const(3)); emit(op.i32_ne); });
          regLoad(FQS, false, FTMP);
          gateAnd(() => { emit(op.local_get(FTMP)); emit(op.i32_const(0)); emit(op.i32_ge_s); maskBit(FQS); emit(op.i32_or); m64Known(FQS); emit(op.i32_or); }); }
      } else if (kind === 'fcmov') {
        topTo(FPD, 0); topTo(FQS, i);
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { tagOf(FQS); emit(op.i32_const(3)); emit(op.i32_ne); });
        regLoad(FQS, false, FTMP);
        gateAnd(() => { emit(op.local_get(FTMP)); emit(op.i32_const(0)); emit(op.i32_ge_s); maskBit(FQS); emit(op.i32_or); m64Known(FQS); emit(op.i32_or); });
      } else if (kind === 'fchs' || kind === 'fabs') {
        topTo(FPD, 0);
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
      } else if (kind === 'fldcw' || kind === 'fnstcw') {
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
      } else if (kind === 'fist32') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(FPATH));
        emit(op.local_get(FPATH)); emit(op.if_void);
        gateRegF64(FPD, FAM, FAE, -1022, 30);
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        roundMode53(F0, F1, reg === 1);
        gateAnd(() => {
          emit(op.local_get(F1)); emit(op.f64_const(int16 ? -32768 : -2147483648)); emit(op.f64_ge);
          emit(op.f64_const(int16 ? 32768 : 2147483648)); emit(op.local_get(F1)); emit(op.f64_gt);
          emit(op.i32_and);
        });
        emit(op.else);
        gateRegOp(FPD, FAM, FAE);
        gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FAE)); emit(op.i32_const(int16 ? 14 : 31)); emit(op.i32_lt_s); emit(op.i32_or); });   // m16：指數 <14 保證捨入後不溢位
        emit(op.end);
      } else if (kind === 'fld64') {
        gateCommon(false);
        gateAnd(() => { emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u);
          emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.i32_const(0x7ff)); emit(op.i32_ne); });
        gateAnd(() => {   // exp11=0 只准真零（denormal 交直譯器）；cond 必須正規化成 0/1，
          // 否則 gateAnd 的 TK & exp11 在 exp11 偶數時歸零（§2.152：fld m64 一半指數全 escape）
          emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u); emit(op.i32_const(0x7ff)); emit(op.i32_and);
          emit(op.i32_eqz); emit(op.i32_eqz);
          emit(op.local_get(FTMP)); emit(op.i32_const(0xfffff)); emit(op.i32_and); emit(op.local_get(FBITS)); emit(op.i32_or);
          emit(op.i32_eqz); emit(op.i32_or);
        });
      } else if (kind === 'fst64') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s);
        maskBit(FPD); emit(op.i32_eqz); emit(op.i32_and); m64Known(FPD); emit(op.i32_and);
        emit(op.if_i32); emit(op.i32_const(2));   // §2.211 exact m64 -> m64(f64)
        emit(op.else); emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.end);
        emit(op.local_set(FPATH));
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { emit(op.local_get(FAE)); emit(op.i32_const(1022)); emit(op.i32_add); emit(op.i32_const(2044)); emit(op.i32_le_u); });   // E in [-1022,1022]
        emit(op.else); emit(op.local_get(FPATH)); emit(op.if_void);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { maskBit(FPD); });
        emit(op.else);
        gateRegOp(FPD, FAM, FAE);
        gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FAE)); emit(op.i32_const(1022)); emit(op.i32_add); emit(op.i32_const(2045)); emit(op.i32_le_u);
          emit(op.i32_or); });
        emit(op.end); emit(op.end);
      } else if (kind === 'fild32') {
        gateCommon(false);
      } else if (kind === 'fild64') {   // §2.176：|v|<=2^53 才 f64 精確（直譯器 pack64 全精確）；超出 escape
        gateCommon(false);
        gateAnd(() => {
          emit(op.local_get(FTMP)); emit(op.i32_const(-2097152)); emit(op.i32_and); emit(op.i32_eqz);
          emit(op.local_get(FTMP)); emit(op.i32_const(-2097152)); emit(op.i32_and);
          emit(op.i32_const(-2097152)); emit(op.i32_eq); emit(op.i32_or);
          emit(op.local_get(FTMP)); emit(op.i32_const(2097152)); emit(op.i32_eq);
          emit(op.local_get(FBITS)); emit(op.i32_eqz); emit(op.i32_and); emit(op.i32_or);   // +2^53 本身精確
        });
      } else if (kind === 'fnstswMem') {
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
      } else if (kind === 'fxam') {   // §2.176：f64 mirror（mask）或 24 精確真零/正常指數才 inline（unnormal/無 mirror 的 inf/nan escape）
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        gateAnd(() => {
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s);
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FAE)); emit(op.i32_const(-16383)); emit(op.i32_eq); emit(op.i32_and);
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne);
          emit(op.local_get(FAE)); emit(op.i32_const(16382)); emit(op.i32_add);
          emit(op.i32_const(32765)); emit(op.i32_le_u); emit(op.i32_and); emit(op.i32_or);
          emit(op.i32_and);
          maskBit(FPD); emit(op.i32_or);
        });
      } else if (kind === 'fist64') {   // §2.208：mant<0 無 mask（exact 80 位元，如 _ftol cw=0x0f3f 運算元）走 m64 mirror exact 整數路徑 FPATH=1
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        emit(op.i32_const(S + 404)); emit(op.local_get(FPD)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add);
        emit(op.i64_load(0)); emit(op.local_set(FM));   // m64（slot 101+2p）
        emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_lt_s);
        maskBit(FPD); emit(op.i32_eqz); emit(op.i32_and);
        emit(op.local_get(FM)); emit(op.i64_const(0)); emit(op.i64_lt_s); emit(op.i32_and);   // 整數位元=1（unnormal/零/未知 escape）
        emit(op.local_get(FAE)); emit(op.i32_const(63)); emit(op.i32_add); emit(op.i32_const(125)); emit(op.i32_le_u); emit(op.i32_and);   // e in [-63,62]
        emit(op.local_get(FAN)); emit(op.local_get(FAE)); emit(op.i32_const(61)); emit(op.i32_le_s); emit(op.i32_or); emit(op.i32_and);   // 正值 e<=61 防 mag 溢位 2^63
        emit(op.local_set(FPATH));
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => {
          emit(op.local_get(FPATH));
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          maskBit(FPD); emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_gt_s); emit(op.i32_or);
          emit(op.local_get(FAE)); emit(op.i32_const(1022)); emit(op.i32_add);
          emit(op.i32_const(1084)); emit(op.i32_le_u); emit(op.i32_and);
          emit(op.i32_or); emit(op.i32_or);
        });
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        roundMode53(F0, F1, trunc64);
        gateAnd(() => {
          emit(op.local_get(FPATH));
          emit(op.local_get(F1)); emit(op.f64_const(-9223372036854775808)); emit(op.f64_ge);
          emit(op.f64_const(9223372036854775808)); emit(op.local_get(F1)); emit(op.f64_gt);
          emit(op.i32_and); emit(op.i32_or);
        });
      } else if (kind === 'frndint') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false); gateRegF64(FPD, FAM, FAE, -450, 450);
      } else if (kind === 'fsqrt') {
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        if (!x87Pc53) { emit(op.i32_const(0)); emit(op.local_set(FPATH)); }
        else {   // §2.214 PC1/3 走 FPATH=3 exact、PC2+RC0 走 FPATH=1 f64（as53 不再影響 fsqrt）
          emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC));
          emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq);
          emit(op.local_get(FRC)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.i32_or);
          emit(op.if_i32); emit(op.i32_const(3));
          emit(op.else);
          emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq);
          emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz);
          emit(op.i32_and);
          emit(op.end); emit(op.local_set(FPATH));
        }
        gateAnd(() => { emit(op.local_get(FPATH)); });
        emit(op.local_get(FPATH)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
        gateRegF64(FPD, FAM, FAE, -450, 450);
        emit(op.else);
        gateRegExact(FPD, FAM, FAE);
        emit(op.end);
        gateAnd(() => { emit(op.local_get(FAN)); emit(op.i32_eqz); emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.i32_or); });
      } else if (kind === 'fsin' || kind === 'fcos' || kind === 'fptan') {   // 不受精度控制（結果一律 64 位元尾數）。就地呼叫 x87.js 的 trigMirror（和直譯器同一套算法，逐位元相同），算不了才走逃脫
        topTo(FPD, 0); gateCommon(false);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        emit(op.local_get(TK)); emit(op.if_void);
        // 借用 fault 匯入（need＝-1 為三角函數）：不增匯入、不動其他模組的位元組。參數＝暫存器｜捨入<<3｜餘弦<<5
        emit(op.local_get(FPD)); emit(op.local_get(FCW)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.i32_const(0x18)); emit(op.i32_and); emit(op.i32_or);
        if (kind === 'fcos') { emit(op.i32_const(0x20)); emit(op.i32_or); }
        if (kind === 'fptan') { emit(op.i32_const(0x40)); emit(op.i32_or); }
        emit(op.i32_const(-1)); emit(op.call(0)); emit(op.local_set(TK));
        emit(op.end);
        emit(op.local_get(TK)); emit(op.local_set(FBN));
      } else if (kind === 'fmath') {   // 同 fsin：就地呼叫 x87.js 的 mathMirror（和直譯器逐位元相同），算不了才走逃脫。參數＝ST0｜捨入<<3｜ST1<<5｜函數<<8
        topTo(FPD, 0); topTo(FQS, 1); gateCommon(false);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        emit(op.local_get(TK)); emit(op.if_void);
        emit(op.local_get(FPD)); emit(op.local_get(FCW)); emit(op.i32_const(7)); emit(op.i32_shr_u); emit(op.i32_const(0x18)); emit(op.i32_and); emit(op.i32_or);
        emit(op.local_get(FQS)); emit(op.i32_const(5)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.i32_const(opKey << 8)); emit(op.i32_or);
        emit(op.i32_const(-2)); emit(op.call(0)); emit(op.local_set(TK));
        emit(op.end);
        emit(op.local_get(TK)); emit(op.local_set(FBN));
      } else if (kind === 'fstp_top' || kind === 'ffree' || kind === 'fnclex') {
        if (kind === 'ffree') topTo(FQS, i);
        gateCommon(false);
      } else if (kind === 'fnstsw') {
        gateAnd(() => { emit(op.i32_const(S + 4 * 67)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_eq); });
      } else if (kind === 'fiArith' || kind === 'fiCom') {   // §2.153 整數 arith/com；§2.215 PC1/3 fiArith 與 A-exact ficom 走 FPATH=3 exact
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        if (kind === 'fiCom') {   // A exact 已知（mant24/mask/m64/零）走 exact 比較，否則 f64（同 fcomMem）
          emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s);
          maskBit(FPD); emit(op.i32_or); m64Known(FPD); emit(op.i32_or);
          emit(op.if_i32); emit(op.i32_const(3)); emit(op.else); emit(op.i32_const(1)); emit(op.end);
          emit(op.local_set(FPATH));
        } else {
          pc53Gate(opKey);   // PC1/3 -> FPATH=3 exact（優先於 as53 近似，as53 不再影響 fiArith）
          if (x87Pc53) {
            emit(op.local_get(FPATH)); emit(op.i32_eqz);
            emit(op.local_get(FCW)); emit(op.i32_const(8)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.i32_eqz); emit(op.i32_and);
            emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and);
            emit(op.i32_const(1)); emit(op.i32_ne); emit(op.i32_and);
            emit(op.if_void); emit(op.i32_const(2)); emit(op.local_set(FPATH)); emit(op.end);
          }
          gateAnd(() => { emit(op.local_get(FPATH)); emit(op.i32_eqz); emit(op.i32_eqz); });   // 正規化 0/1（FPATH=2 時 TK&2 後續 gateAnd 會歸零）；PC64/PC53+RC!=0/PC24+RC1 escape
        }
        emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        gateRegExact(FPD, FAM, FAE);
        if (kind === 'fiArith' && opKey === 1) gateAnd(() => {   // fimul 指數和：int 指數<=31，FAE<=16350 保證和<=16381（下限 gateRegExact 已保）；零運算元免
          emit(op.local_get(FAM)); emit(op.i32_eqz);
          emit(op.local_get(FBITS)); emit(op.i32_eqz); emit(op.i32_or);
          emit(op.local_get(FAE)); emit(op.i32_const(16350)); emit(op.i32_le_s); emit(op.i32_or);
        });
        emit(op.else);
        gateRegF64(FPD, FAM, FAE, -450, 450);
        emit(op.end);
        if (opKey === 6) gateAnd(() => { emit(op.local_get(FBITS)); emit(op.i32_const(0)); emit(op.i32_ne); });
        if (opKey === 7) gateAnd(() => { emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ne); });
      } else if (kind === 'ftst') {   // §2.177：f64 可載入（inf/nan 指數 1024 被 gateRegF64 擋下走 escape，IE 位元不分歧）
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false); gateRegF64(FPD, FAM, FAE, -1022, 1023);
      } else if (kind === 'fscale') {   // §2.177：ST0 有限非零、ST1 有限、結果仍 f64 正規才 inline（尾數不變、精確、無旗標）
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        topTo(FQS, 1); loadRegOp(FQS, FBN, FBM, FBE);
        gateCommon(false);
        gateRegF64(FPD, FAM, FAE, -1022, 1023); gateRegF64(FQS, FBM, FBE, -1022, 30);
        loadRegF64(FPD, FAN, FAM, FAE, F0); loadRegF64(FQS, FBN, FBM, FBE, F1);
        gateAnd(() => {
          emit(op.local_get(F0)); emit(op.i64_reinterpret_f64); emit(op.i64_const(52)); emit(op.i64_shr_u);
          emit(op.i64_const(0x7ff)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.local_set(FTMP));   // exp11(ST0)
          emit(op.local_get(F1)); emit(op.f64_trunc); emit(op.i32_trunc_sat_f64_s); emit(op.local_set(FRC));   // n=trunc(ST1)
          emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_const(2045)); emit(op.i32_le_u);
          emit(op.local_get(FRC)); emit(op.i32_const(1022)); emit(op.i32_add); emit(op.i32_const(2045)); emit(op.i32_le_u); emit(op.i32_and);
          emit(op.local_get(FTMP)); emit(op.local_get(FRC)); emit(op.i32_add);
          emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_const(2045)); emit(op.i32_le_u); emit(op.i32_and);
        });
      } else if (kind === 'fld80') {   // §2.209：正規 exact-80（exp15 1..0x7ffe、整數位元 1）或真零皆 inline；inf/nan/denormal/unnormal escape
        gateCommon(false);
        gateAnd(() => {
          emit(op.local_get(FBN)); emit(op.i32_const(0x7fff)); emit(op.i32_and); emit(op.local_set(FBE));   // exp15
          emit(op.local_get(FBE)); emit(op.i32_eqz);
          emit(op.local_get(FBITS)); emit(op.local_get(FTMP)); emit(op.i32_or); emit(op.i32_eqz); emit(op.i32_and);
          emit(op.local_get(FBE)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_const(0x7ffd)); emit(op.i32_le_u);
          emit(op.local_get(FTMP)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.i32_and);
          emit(op.i32_or);
        });
      } else if (kind === 'fst80') {   // §2.209：mask（53 精確）、mant24（含零）或 m64 已知 exact-80 皆 inline，se 原樣寫出
        topTo(FPD, 0); loadRegOp(FPD, FAN, FAM, FAE);
        gateCommon(false);
        gateAnd(() => { tagOf(FPD); emit(op.i32_const(3)); emit(op.i32_ne); });
        gateAnd(() => { maskBit(FPD); emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s); emit(op.i32_or); m64Known(FPD); emit(op.i32_or); });
      } else if (kind === 'fldConst') {
        gateCommon(false);
      }
      if (x87Disable) {
        const dis = x87Disable.split(',');
        if ((dis.includes('fcom53') && (kind === 'fcomMem' || kind === 'fcomReg')) ||
            (dis.includes('maskpath') && (kind === 'fstMem' || kind === 'fist32' || kind === 'fst64'))) {
          // gate 已依 FPATH 計算，停用時直接讓 gate 失敗走 escape（語意不變）
          emit(op.i32_const(0)); emit(op.local_set(TK));
        }
        if (dis.includes('fld64') && kind === 'fld64') {
          emit(op.local_get(FBITS)); emit(op.i32_const(0x1fffffff)); emit(op.i32_and); emit(op.i32_eqz);
          emit(op.local_get(TK)); emit(op.i32_and); emit(op.local_set(TK));
        }
      }
      emit(op.local_get(TK)); emit(op.if_void);
      // ---- inline 本體 ----
      if (kind === 'arithMem' || kind === 'arithReg' || kind === 'arithRegRev') {
        emit(op.local_get(FPATH)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_void);
        arith53Emit(opKey, kind === 'arithMem', mem64, false);
        emit(op.else);
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        arith53Emit(opKey, kind === 'arithMem', mem64, true);
        emit(op.else); emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        arith64Emit(opKey, kind === 'arithMem', mem64);   // §2.210
        emit(op.else); arithEmit(opKey); emit(op.end);
        emit(op.end); emit(op.end);
      }
      else if (kind === 'fcomMem' || kind === 'fcomReg') {
        emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        fcomExactEmit(kind === 'fcomMem', mem64);   // §2.211
        emit(op.else); emit(op.local_get(FPATH)); emit(op.if_void);
        fcom53Emit(kind === 'fcomMem', mem64);
        emit(op.else); fcomEmit(); emit(op.end); emit(op.end);
      }
      else if (kind === 'fiArith') {
        emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        arith64Emit(opKey, true, false, true);   // §2.215 exact PC64 整數 arith
        emit(op.else); emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        arith53Emit(opKey, true, false, true, true);
        emit(op.else); arith53Emit(opKey, true, false, false, true); emit(op.end); emit(op.end);
      }
      else if (kind === 'fiCom') {
        emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        fcomExactEmit(true, false, true);   // §2.215 exact ficom
        emit(op.else); fcom53Emit(true, false, true); emit(op.end);
      }
      else if (kind === 'fldConst') {
        topTo(FPD, 7);
        if (i === 6) { emit(op.i32_const(0)); emit(op.local_set(FRN)); zeroStore(true); }   // fldz +0，C1 保留（push 語意）
        else { emit(op.f64_const(1)); emit(op.local_set(F0)); storeF64Result(FPD, F0); }   // fld1
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      }
      else if (kind === 'fldMem') {
        topTo(FPD, 7);
        emit(op.local_get(FBN)); emit(op.local_set(FRN));
        emit(op.local_get(FBM)); emit(op.i32_eqz); emit(op.if_void);
        zeroStore(true);
        emit(op.else);
        emit(op.local_get(FBN)); emit(op.i32_const(15)); emit(op.i32_shl);
        emit(op.local_get(FBE)); emit(op.i32_const(16383)); emit(op.i32_add); emit(op.i32_or); emit(op.local_set(FTMP));
        regStore(FPD, true, FTMP); regStore(FPD, false, FBM); setTag(FPD, 0);
        f64Addr(FPD);
        emit(op.local_get(FBN)); emit(op.i64_extend_i32_u); emit(op.i64_const(63)); emit(op.i64_shl);
        emit(op.local_get(FBE)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
        emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.local_get(FBM)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i64_extend_i32_u);
        emit(op.i64_const(29)); emit(op.i64_shl); emit(op.i64_or); emit(op.i64_store(0));
        setMask(FPD, 1);
        emit(op.end);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'fstMem') {
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        fstExactEmit(24);   // §2.211
        emit(op.else); emit(op.local_get(FPATH)); emit(op.if_void);
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        emit(op.local_get(EA)); emit(op.local_get(F0)); emit(op.f32_demote_f64);
        emit(op.i32_reinterpret_f32); emit(op.i32_store(0));
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.if_i32);
        emit(op.local_get(FAN)); emit(op.i32_const(31)); emit(op.i32_shl);
        emit(op.else);
        emit(op.local_get(FAN)); emit(op.i32_const(31)); emit(op.i32_shl);
        emit(op.local_get(FAE)); emit(op.i32_const(127)); emit(op.i32_add); emit(op.i32_const(23)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_get(FAM)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i32_or);
        emit(op.end); emit(op.local_set(FBITS));
        emit(op.local_get(EA)); emit(op.local_get(FBITS)); emit(op.i32_store(0));
        emit(op.end); emit(op.end);
      } else if (kind === 'fldReg') {
        copyReg(FPD, FQS);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'fxch' && fxRename) {
        // §2.327 rename：本體不 emit（gate 已驗兩槽有效＋mirror 已知）；邏輯交換
        // 由 fxPerm 在本指令結束時套用，後續 x87 經 topTo 映射。
        if (heurCtr) heurCtr.fxchRenamed = (heurCtr.fxchRenamed || 0) + 1;
      } else if (kind === 'fxch') {
        regLoad(FPD, false, FTMP); regLoad(FQS, false, FBITS); regStore(FPD, false, FBITS); regStore(FQS, false, FTMP);
        regLoad(FPD, true, FTMP); regLoad(FQS, true, FBITS); regStore(FPD, true, FBITS); regStore(FQS, true, FTMP);
        tagOf(FPD); emit(op.local_set(FTMP)); tagOf(FQS); emit(op.local_set(FBITS));
        setTagDyn(FPD, FBITS); setTagDyn(FQS, FTMP);
        f64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
        f64Addr(FPD); f64Addr(FQS); emit(op.i64_load(0)); emit(op.i64_store(0));
        f64Addr(FQS); emit(op.local_get(FM)); emit(op.i64_store(0));
        m64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));   // §2.209 m64 一併交換
        m64Addr(FPD); m64Addr(FQS); emit(op.i64_load(0)); emit(op.i64_store(0));
        m64Addr(FQS); emit(op.local_get(FM)); emit(op.i64_store(0));
        maskBit(FPD); maskBit(FQS); emit(op.i32_xor); emit(op.local_set(FTMP));
        emit(op.i32_const(S + 400)); emit(op.i32_const(S + 400)); emit(op.i32_load(0));
        emit(op.local_get(FTMP)); emit(op.local_get(FPD)); emit(op.i32_shl);
        emit(op.local_get(FTMP)); emit(op.local_get(FQS)); emit(op.i32_shl);
        emit(op.i32_or); emit(op.i32_xor); emit(op.i32_store(0));
      } else if (kind === 'fstReg') {
        copyReg(FQS, FPD);
      } else if (kind === 'fcmov') {
        // 條件：DA＝B／E／BE／U，DB＝其反條件；ZF、CF、PF 取自 EFLAGS
        pfMaterialize();
        if (reg === 0) emit(op.local_get(CF));
        else if (reg === 1) emit(op.local_get(ZF));
        else if (reg === 2) { emit(op.local_get(CF)); emit(op.local_get(ZF)); emit(op.i32_or); }
        else emit(op.local_get(PFL));
        emit(op.i32_eqz); if (b === 0xda) emit(op.i32_eqz);
        emit(op.if_void); copyReg(FPD, FQS); emit(op.end);
      } else if (kind === 'fchs') {
        regLoad(FPD, true, FTMP);
        emit(op.local_get(FTMP)); emit(op.i32_const(0x8000)); emit(op.i32_xor); emit(op.local_set(FTMP));
        regStore(FPD, true, FTMP);
        emit(op.i32_const(S + 340)); emit(op.local_get(FPD)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add); emit(op.local_set(FTMP));
        emit(op.local_get(FTMP)); emit(op.local_get(FTMP)); emit(op.i32_load(0));
        emit(op.i32_const(-2147483648)); emit(op.i32_xor); emit(op.i32_store(0));
      } else if (kind === 'fabs') {
        regLoad(FPD, true, FTMP);
        emit(op.local_get(FTMP)); emit(op.i32_const(0x7fff)); emit(op.i32_and); emit(op.local_set(FTMP));
        regStore(FPD, true, FTMP);
        emit(op.i32_const(S + 340)); emit(op.local_get(FPD)); emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_add); emit(op.local_set(FTMP));
        emit(op.local_get(FTMP)); emit(op.local_get(FTMP)); emit(op.i32_load(0));
        emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i32_store(0));
      } else if (kind === 'fldcw') {
        emit(op.local_get(FBITS)); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.local_set(FCW));
        slotStore(64, FCW);
      } else if (kind === 'fnstcw') {
        emit(op.local_get(EA)); emit(op.local_get(FCW)); emit(op.i32_store16(0));
      } else if (kind === 'fist32') {
        emit(op.local_get(FPATH)); emit(op.if_void);
        emit(op.local_get(EA)); emit(op.local_get(F1)); emit(op.i32_trunc_f64_s); emit(int16 ? op.i32_store16(0) : op.i32_store(0));
        emit(op.else);
        // f24ToInt32 語意（不設 PE/C1）；exp<=30 已 gate，量值 <2^31
        if (reg === 1) { emit(op.i32_const(3)); emit(op.local_set(FRC)); }
        else { emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC)); }
        emit(op.i32_const(0)); emit(op.local_set(FBN));   // 量值 v
        emit(op.local_get(FAM)); emit(op.if_void);
        emit(op.local_get(FAE)); emit(op.i32_const(23)); emit(op.i32_ge_s); emit(op.if_void);
        emit(op.local_get(FAM)); emit(op.local_get(FAE)); emit(op.i32_const(23)); emit(op.i32_sub); emit(op.i32_shl); emit(op.local_set(FBN));
        emit(op.else);
        emit(op.i32_const(23)); emit(op.local_get(FAE)); emit(op.i32_sub); emit(op.local_set(FSH));   // sh>=1
        emit(op.local_get(FSH)); emit(op.i32_const(25)); emit(op.i32_ge_s); emit(op.if_void);
        emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_and);
        emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_eqz); emit(op.i32_and);
        emit(op.i32_or); emit(op.local_set(FBN));
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.local_get(FSH)); emit(op.i32_shr_u); emit(op.local_set(FBN));   // keep
        emit(op.local_get(FAM)); emit(op.i32_const(1)); emit(op.local_get(FSH)); emit(op.i32_shl); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_and); emit(op.local_set(FBM));   // rem
        emit(op.i32_const(0)); emit(op.local_set(FUP));
        emit(op.local_get(FBM)); emit(op.if_void);
        emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.if_void);
        emit(op.i32_const(1)); emit(op.local_get(FSH)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_shl); emit(op.local_set(FTMP));   // half
        emit(op.local_get(FBM)); emit(op.local_get(FTMP)); emit(op.i32_gt_u);
        emit(op.local_get(FBM)); emit(op.local_get(FTMP)); emit(op.i32_eq); emit(op.local_get(FBN)); emit(op.i32_const(1)); emit(op.i32_and); emit(op.i32_and);
        emit(op.i32_or); emit(op.local_set(FUP));
        emit(op.else);
        emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_and);
        emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_eqz); emit(op.i32_and);
        emit(op.i32_or); emit(op.local_set(FUP));
        emit(op.end); emit(op.end);
        emit(op.local_get(FBN)); emit(op.local_get(FUP)); emit(op.i32_add); emit(op.local_set(FBN));
        emit(op.end); emit(op.end); emit(op.end);
        emit(op.local_get(FAN)); emit(op.if_void);
        emit(op.i32_const(0)); emit(op.local_get(FBN)); emit(op.i32_sub); emit(op.local_set(FBN));
        emit(op.end);
        emit(op.local_get(EA)); emit(op.local_get(FBN)); emit(int16 ? op.i32_store16(0) : op.i32_store(0));
        emit(op.end);
      } else if (kind === 'fld64') {
        topTo(FPD, 7);
        emit(op.local_get(FTMP)); emit(op.local_set(FBN));   // hi 保存（FTMP 之後被覆寫）
        emit(op.local_get(FTMP)); emit(op.i32_const(31)); emit(op.i32_shr_u); emit(op.local_set(FRN));
        emit(op.local_get(FTMP)); emit(op.i32_const(20)); emit(op.i32_shr_u); emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.local_set(FBE));
        emit(op.local_get(FBE)); emit(op.i32_eqz); emit(op.if_void);
        zeroStore(true);
        emit(op.else);
        emit(op.local_get(FBITS)); emit(op.i32_const(0x1fffffff)); emit(op.i32_and); emit(op.i32_eqz); emit(op.if_i32);
        emit(op.i32_const(0x800000)); emit(op.local_get(FBN)); emit(op.i32_const(0xfffff)); emit(op.i32_and);
        emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_get(FBITS)); emit(op.i32_const(29)); emit(op.i32_shr_u); emit(op.i32_or);
        emit(op.else); emit(op.i32_const(-1)); emit(op.end);
        emit(op.local_set(FBM));
        emit(op.local_get(FRN)); emit(op.i32_const(15)); emit(op.i32_shl);
        emit(op.local_get(FBE)); emit(op.i32_const(15360)); emit(op.i32_add); emit(op.i32_or); emit(op.local_set(FTMP));
        regStore(FPD, true, FTMP); regStore(FPD, false, FBM); setTag(FPD, 0);
        f64Addr(FPD);
        emit(op.local_get(FBN)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or); emit(op.i64_store(0));
        setMask(FPD, 1);
        emit(op.end);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'fst64') {
        emit(op.local_get(FPATH)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.if_void);
        fstExactEmit(53);   // §2.211
        emit(op.else); emit(op.local_get(FPATH)); emit(op.if_void);
        emit(op.local_get(EA)); f64Addr(FPD); emit(op.i64_load(0)); emit(op.i64_store(0));
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.if_void);
        emit(op.local_get(EA)); emit(op.i32_const(0)); emit(op.i32_store(0));
        emit(op.local_get(EA)); emit(op.i32_const(4)); emit(op.i32_add);
        emit(op.local_get(FAN)); emit(op.i32_const(31)); emit(op.i32_shl); emit(op.i32_store(0));
        emit(op.else);
        emit(op.local_get(EA)); emit(op.local_get(FAM)); emit(op.i32_const(7)); emit(op.i32_and);
        emit(op.i32_const(29)); emit(op.i32_shl); emit(op.i32_store(0));
        emit(op.local_get(EA)); emit(op.i32_const(4)); emit(op.i32_add);
        emit(op.local_get(FAN)); emit(op.i32_const(31)); emit(op.i32_shl);
        emit(op.local_get(FAE)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i32_const(20)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_get(FAM)); emit(op.i32_const(0x7fffff)); emit(op.i32_and); emit(op.i32_const(3)); emit(op.i32_shr_u); emit(op.i32_or);
        emit(op.i32_store(0));
        emit(op.end);
        emit(op.end); emit(op.end);
      } else if (kind === 'fild32' || kind === 'fild64') {
        topTo(FPD, 7);
        if (kind === 'fild64') {
          emit(op.local_get(FTMP)); emit(op.i64_extend_i32_s); emit(op.i64_const(32)); emit(op.i64_shl);
          emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or);
          emit(op.f64_convert_i64_s); emit(op.local_set(F0));
        } else { emit(op.local_get(FBITS)); emit(op.f64_convert_i32_s); emit(op.local_set(F0)); }
        storeF64Result(FPD, F0);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'fnstswMem') {
        emit(op.local_get(EA)); emit(op.local_get(FSW)); emit(op.i32_store16(0));
      } else if (kind === 'fxam') {   // C3C2C0 分類＋C1=符號（x87.js fxam；mask 走 f64 bits，否則 mant24 真零/正常）
        emit(op.local_get(FSW)); emit(op.i32_const(~0x4700)); emit(op.i32_and); emit(op.local_set(FSW));
        maskBit(FPD); emit(op.if_void);
        f64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
        emit(op.local_get(FM)); emit(op.i64_const(52)); emit(op.i64_shr_u);
        emit(op.i64_const(0x7ff)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.local_set(FTMP));   // exp11
        emit(op.local_get(FM)); emit(op.i64_const(-1)); emit(op.i64_const(12)); emit(op.i64_shr_u); emit(op.i64_and);   // §2.177 修 fxam mask（i64_const 32 位元截斷）
        emit(op.i64_eqz); emit(op.local_set(FBITS));   // mantissa==0
        emit(op.local_get(FTMP)); emit(op.i32_const(0x7ff)); emit(op.i32_eq); emit(op.if_void);
        emit(op.local_get(FSW)); emit(op.i32_const(0x100)); emit(op.i32_or);
        emit(op.local_get(FBITS)); emit(op.i32_const(10)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));   // inf=011、nan=001
        emit(op.else);
        emit(op.local_get(FTMP)); emit(op.i32_eqz); emit(op.if_void);
        emit(op.local_get(FSW)); emit(op.i32_const(0x4000)); emit(op.i32_or);
        emit(op.local_get(FBITS)); emit(op.i32_eqz); emit(op.i32_const(10)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_set(FSW));   // 零=100、denormal=110
        emit(op.else);
        emit(op.local_get(FSW)); emit(op.i32_const(0x400)); emit(op.i32_or); emit(op.local_set(FSW));   // 正常=010
        emit(op.end); emit(op.end);
        emit(op.else);
        emit(op.local_get(FSW));
        emit(op.local_get(FAM)); emit(op.i32_eqz); emit(op.if_i32);
        emit(op.i32_const(0x4000)); emit(op.else); emit(op.i32_const(0x400)); emit(op.end);
        emit(op.i32_or); emit(op.local_set(FSW));
        emit(op.end);
        emit(op.local_get(FSW));
        emit(op.local_get(FAN)); emit(op.i32_const(9)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.local_set(FSW));
      } else if (kind === 'fist64') {
        emit(op.local_get(FPATH)); emit(op.if_void);   // §2.208 exact：mag = round(m64 >> sh)，sh=63-e in [1,126]；旗標與直譯器 toIntStore 一致（不設 PE/C1）
        emit(op.i32_const(63)); emit(op.local_get(FAE)); emit(op.i32_sub); emit(op.local_set(FTMP));   // sh
        emit(op.local_get(FTMP)); emit(op.i32_const(64)); emit(op.i32_ge_u); emit(op.if_i64);
        emit(op.i64_const(0)); emit(op.else);
        emit(op.local_get(FM)); emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_shr_u);
        emit(op.end); emit(op.local_set(FK64));   // keep
        emit(op.local_get(FTMP)); emit(op.i32_const(65)); emit(op.i32_ge_u); emit(op.if_i32);   // guard=bit(sh-1)
        emit(op.i32_const(0)); emit(op.else);
        emit(op.local_get(FM)); emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i64_extend_i32_u); emit(op.i64_shr_u);
        emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64);
        emit(op.end); emit(op.local_set(FBITS));
        emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.if_i32);   // sticky=bits below guard
        emit(op.i32_const(0)); emit(op.else);
        emit(op.local_get(FTMP)); emit(op.i32_const(65)); emit(op.i32_ge_u); emit(op.if_i32);
        emit(op.local_get(FM)); emit(op.i64_const(0)); emit(op.i64_ne);
        emit(op.else);
        emit(op.local_get(FM)); emit(op.i64_const(1)); emit(op.local_get(FTMP)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i64_extend_i32_u); emit(op.i64_shl);
        emit(op.i64_const(1)); emit(op.i64_sub); emit(op.i64_and); emit(op.i64_const(0)); emit(op.i64_ne);
        emit(op.end); emit(op.end); emit(op.local_set(FBN));   // sticky 存 FBN
        emit(op.local_get(FBITS)); emit(op.local_get(FBN)); emit(op.i32_or); emit(op.local_set(FUP));   // rem!=0 存 FUP
        if (trunc64) { emit(op.i32_const(3)); emit(op.local_set(FRC)); }
        else { emit(op.local_get(FCW)); emit(op.i32_const(10)); emit(op.i32_shr_u); emit(op.i32_const(3)); emit(op.i32_and); emit(op.local_set(FRC)); }
        emit(op.local_get(FUP));
        emit(op.local_get(FRC)); emit(op.i32_const(1)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_and);
        emit(op.local_get(FRC)); emit(op.i32_const(2)); emit(op.i32_eq); emit(op.local_get(FAN)); emit(op.i32_eqz); emit(op.i32_and); emit(op.i32_or);
        emit(op.local_get(FRC)); emit(op.i32_eqz); emit(op.local_get(FBITS));
        emit(op.local_get(FBN));
        emit(op.local_get(FK64)); emit(op.i64_const(1)); emit(op.i64_and); emit(op.i32_wrap_i64); emit(op.i32_or); emit(op.i32_and); emit(op.i32_and);
        emit(op.i32_or); emit(op.i32_and);   // up
        emit(op.i64_extend_i32_u); emit(op.local_get(FK64)); emit(op.i64_add); emit(op.local_set(FK64));   // mag
        emit(op.local_get(EA));
        emit(op.local_get(FAN)); emit(op.if_i64);
        emit(op.i64_const(0)); emit(op.local_get(FK64)); emit(op.i64_sub);
        emit(op.else); emit(op.local_get(FK64)); emit(op.end);
        emit(op.i64_store(0));
        emit(op.else);
        emit(op.local_get(EA)); emit(op.local_get(F1)); emit(op.i64_trunc_f64_s); emit(op.i64_store(0));
        emit(op.end);
      } else if (kind === 'frndint') {
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        roundMode53(F0, F1, false);
        emit(op.local_get(F0)); emit(op.f64_trunc); emit(op.local_set(F2));
        flags53(
          () => { emit(op.local_get(F1)); emit(op.local_get(F0)); emit(op.f64_ne); },
          () => { emit(op.local_get(F1)); emit(op.f64_abs); emit(op.local_get(F2)); emit(op.f64_abs); emit(op.f64_gt); });
        storeF64Result(FPD, F1);
      } else if (kind === 'fsqrt') {
        emit(op.local_get(FPATH)); emit(op.i32_const(3)); emit(op.i32_eq); emit(op.if_void);
        sqrt64Emit();
        emit(op.else);
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        emit(op.local_get(F0)); emit(op.f64_sqrt); emit(op.local_set(F2));
        split53(F2, F3);
        emit(op.local_get(F2)); emit(op.local_get(F3)); emit(op.f64_sub); emit(op.local_set(F4));
        emit(op.local_get(F2)); emit(op.local_get(F2)); emit(op.f64_mul); emit(op.local_set(F5));
        prodErr53(F5, F3, F4, F3, F4, F1);
        emit(op.local_get(F5)); emit(op.local_get(F0)); emit(op.f64_sub);
        emit(op.local_get(F1)); emit(op.f64_add); emit(op.local_set(F3));   // resid = r*r - a
        flags53(
          () => { emit(op.local_get(F3)); emit(op.f64_const(0)); emit(op.f64_ne); },
          () => { emit(op.local_get(F3)); emit(op.f64_const(0)); emit(op.f64_gt); });
        storeF64Result(FPD, F2);
        emit(op.end);
      } else if (kind === 'fsin' || kind === 'fcos' || kind === 'fptan') {   // 值已由 trigMirror 寫好；FBN 位元 1＝C1、位元 2＝精確（不設 PE）。C2＝0
        slotLoad(66, FTW);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x600)); emit(op.i32_and);
        emit(op.local_get(FBN)); emit(op.i32_const(2)); emit(op.i32_and); emit(op.i32_const(8)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.i32_const(0x20)); emit(op.i32_const(0)); emit(op.local_get(FBN)); emit(op.i32_const(4)); emit(op.i32_and); emit(op.i32_eqz); emit(op.select); emit(op.i32_or); emit(op.local_set(FSW));
        if (kind === 'fptan') { topTo(FPD, 7); emit(op.f64_const(1)); emit(op.local_set(F0)); storeF64Result(FPD, F0); emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and); emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW)); }
      } else if (kind === 'fmath') {   // 值與標籤已由 mathMirror 寫好；FBN 位元 1＝C1
        slotLoad(66, FTW);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x600)); emit(op.i32_and);
        emit(op.local_get(FBN)); emit(op.i32_const(2)); emit(op.i32_and); emit(op.i32_const(8)); emit(op.i32_shl); emit(op.i32_or);
        emit(op.i32_const(0x20)); emit(op.i32_or); emit(op.local_set(FSW));
        if (opKey === 4) { topTo(FPD, 7); emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and); emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW)); }
      } else if (kind === 'fstp_top') {
        topTo(FPD, opKey); emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and); emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'ffree') {
        setTag(FQS, 3);
      } else if (kind === 'fnclex') {
        emit(op.local_get(FSW)); emit(op.i32_const(~0x80ff)); emit(op.i32_and); emit(op.local_set(FSW));
      } else if (kind === 'ftst') {   // §2.177：setCC（C3C2C0），C1 不動
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x4500)); emit(op.i32_and); emit(op.local_set(FSW));
        emit(op.local_get(F0)); emit(op.f64_const(0)); emit(op.f64_lt); emit(op.if_void);
        emit(op.local_get(FSW)); emit(op.i32_const(0x100)); emit(op.i32_or); emit(op.local_set(FSW));
        emit(op.end);
        emit(op.local_get(F0)); emit(op.f64_const(0)); emit(op.f64_eq); emit(op.if_void);
        emit(op.local_get(FSW)); emit(op.i32_const(0x4000)); emit(op.i32_or); emit(op.local_set(FSW));
        emit(op.end);
      } else if (kind === 'fscale') {   // §2.177：F0/F1/n 已在 gate 段載入（FRC=n）；乘 2^n 精確
        emit(op.local_get(FRC)); emit(op.i32_const(1023)); emit(op.i32_add); emit(op.i64_extend_i32_u);
        emit(op.i64_const(52)); emit(op.i64_shl); emit(op.f64_reinterpret_i64); emit(op.local_set(F2));
        emit(op.local_get(F0)); emit(op.local_get(F2)); emit(op.f64_mul); emit(op.local_set(F0));
        storeF64Result(FPD, F0);
      } else if (kind === 'fld80') {   // §2.209：f64 精確走 storeF64Result 維護 f64 mirror；其餘正規 exact-80 直接寫 mant=-1/mask=0/m64/se
        topTo(FPD, 7);
        emit(op.local_get(FBE)); emit(op.i32_const(15361)); emit(op.i32_sub); emit(op.i32_const(2045)); emit(op.i32_le_u);
        emit(op.local_get(FBITS)); emit(op.i32_const(0x7ff)); emit(op.i32_and); emit(op.i32_eqz); emit(op.i32_and);
        emit(op.local_get(FBE)); emit(op.i32_eqz); emit(op.i32_or); emit(op.local_set(FRC));   // FRC=f64 路徑（含真零）
        emit(op.local_get(FRC)); emit(op.if_void);
        emit(op.local_get(FBN)); emit(op.i32_const(15)); emit(op.i32_shr_u); emit(op.i64_extend_i32_u);
        emit(op.i64_const(63)); emit(op.i64_shl); emit(op.local_set(FM));
        emit(op.local_get(FBE)); emit(op.if_void);
        emit(op.local_get(FM));
        emit(op.local_get(FBE)); emit(op.i32_const(15360)); emit(op.i32_sub); emit(op.i64_extend_i32_u);
        emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.local_get(FTMP)); emit(op.i32_const(0x7fffffff)); emit(op.i32_and); emit(op.i64_extend_i32_u);
        emit(op.i64_const(21)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.local_get(FBITS)); emit(op.i32_const(11)); emit(op.i32_shr_u); emit(op.i64_extend_i32_u);
        emit(op.i64_or); emit(op.local_set(FM));
        emit(op.end);
        emit(op.local_get(FM)); emit(op.f64_reinterpret_i64); emit(op.local_set(F0));
        storeF64Result(FPD, F0);
        emit(op.else);
        emit(op.local_get(FTMP)); emit(op.i64_extend_i32_u); emit(op.i64_const(32)); emit(op.i64_shl);
        emit(op.local_get(FBITS)); emit(op.i64_extend_i32_u); emit(op.i64_or); emit(op.local_set(FH64));   // m64
        m64Addr(FPD); emit(op.local_get(FH64)); emit(op.i64_store(0));
        regStore(FPD, true, FBN);   // se 原樣
        emit(op.local_get(FH64)); emit(op.i64_const(24)); emit(op.i64_shl); emit(op.i64_eqz); emit(op.if_i32);   // §2.210 低 40 位元零 -> mant24 精確值（i64_const 只編 32 位元常數，舊 mask 0xffffffffff 被截成 -1）
        emit(op.local_get(FH64)); emit(op.i64_const(40)); emit(op.i64_shr_u); emit(op.i32_wrap_i64);
        emit(op.else); emit(op.i32_const(-1)); emit(op.end); emit(op.local_set(FTMP)); regStore(FPD, false, FTMP);
        setTag(FPD, 0); setMask(FPD, 0);
        emit(op.end);
        emit(op.local_get(FSW)); emit(op.i32_const(~0x3800)); emit(op.i32_and);
        emit(op.local_get(FPD)); emit(op.i32_const(11)); emit(op.i32_shl); emit(op.i32_or); emit(op.local_set(FSW));
      } else if (kind === 'fst80') {   // §2.177：m64=(mant53<<11) 或 mant24<<40；se 原樣
        maskBit(FPD); emit(op.if_void);
        loadRegF64(FPD, FAN, FAM, FAE, F0);
        emit(op.local_get(F0)); emit(op.i64_reinterpret_f64); emit(op.local_set(FM));
        emit(op.local_get(FM)); emit(op.i64_const(52)); emit(op.i64_shr_u);
        emit(op.i64_const(0x7ff)); emit(op.i64_and); emit(op.i64_eqz); emit(op.if_i64);
        emit(op.i64_const(0));
        emit(op.else);
        emit(op.local_get(FM)); emit(op.i64_const(-1)); emit(op.i64_const(12)); emit(op.i64_shr_u); emit(op.i64_and);
        emit(op.i64_const(1)); emit(op.i64_const(52)); emit(op.i64_shl); emit(op.i64_or);
        emit(op.i64_const(11)); emit(op.i64_shl);
        emit(op.end); emit(op.local_set(FM));
        emit(op.else);
        emit(op.local_get(FAM)); emit(op.i32_const(0)); emit(op.i32_ge_s); emit(op.if_void);
        emit(op.local_get(FAM)); emit(op.i64_extend_i32_u);
        emit(op.i64_const(40)); emit(op.i64_shl); emit(op.local_set(FM));
        emit(op.else);   // §2.209 exact-80：m64 原樣寫出
        m64Addr(FPD); emit(op.i64_load(0)); emit(op.local_set(FM));
        emit(op.end);
        emit(op.end);
        emit(op.local_get(EA)); emit(op.local_get(FM)); emit(op.i32_wrap_i64); emit(op.i32_store(0));
        emit(op.local_get(EA)); emit(op.i32_const(4)); emit(op.i32_add);
        emit(op.local_get(FM)); emit(op.i64_const(32)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.i32_store(0));
        regLoad(FPD, true, FTMP);
        emit(op.local_get(EA)); emit(op.i32_const(8)); emit(op.i32_add);
        emit(op.local_get(FTMP)); emit(op.i32_store16(0));
      } else if (kind === 'fnstsw') {
        emit(op.local_get(0)); emit(op.i32_const(~0xffff)); emit(op.i32_and);
        emit(op.local_get(FSW)); emit(op.i32_const(0xffff)); emit(op.i32_and); emit(op.i32_or); emit(op.local_set(0));
      }
      if (comi) {   // fcomi 系：比較結果（本體算在 FSW 的 C3 C2 C0）搬到 ZF PF CF，SF OF 清零，FSW 還原
        const bit = (flag, sh) => { emit(op.local_get(FSW)); emit(op.i32_const(sh)); emit(op.i32_shr_u); emit(op.i32_const(1)); emit(op.i32_and); emit(op.local_set(flag)); };
        bit(ZF, 14); bit(PFL, 10); bit(CF, 8); pfClear();
        emit(op.i32_const(0)); emit(op.local_set(SF)); emit(op.i32_const(0)); emit(op.local_set(OF));
        slotLoad(65, FSW);
      }
      if (popAfter) {   // fcompp 連彈兩次（§2.176）；§2.327 popEmit 前 fxPerm 須為該次 pop 前映射
        popEmit();
        if (fxRename) { const pm = fxPerm; const q = []; for (let k = 0; k < 7; k++) q[k] = (pm[k + 1] + 7) & 7; q[7] = (pm[0] + 7) & 7; fxPerm = q; }
        if (pop2) { popEmit(); if (fxRename) { const pm = fxPerm; const q = []; for (let k = 0; k < 7; k++) q[k] = (pm[k + 1] + 7) & 7; q[7] = (pm[0] + 7) & 7; fxPerm = q; } }
      }
      slotStore(65, FSW); slotStore(66, FTW);
      emit(op.else);
      if (fxRename && (!fxIdentity(fxPermBefore) || !fxIdentity(fxPermAfter))) {
        // §2.327 gate 失敗：先物化 fxPermBefore、直譯器執行本指令、再 re-permute
        // 回 fxPermAfter（相對新 TOP），後續編譯期映射在兩條路徑一致。
        fxPermuteTo(fxPermBefore, [0, 1, 2, 3, 4, 5, 6, 7]);
        escapeEmit(ins, 'x87 inline gate fallback');
        fxPermuteTo([0, 1, 2, 3, 4, 5, 6, 7], fxPermAfter);
      } else escapeEmit(ins, 'x87 inline gate fallback');
      emit(op.end);
      if (fxRename) fxPerm = fxPermAfter;
    };
    // ---- x87 區段版本：連續的 x87 指令整段只檢查一次 ----
    // 進段時檢查控制字（例外全遮罩、最近偶數、24 或 53 位元）、狀態字 PE 已設、堆疊用到的槽與所有記憶體位址；
    // 數值放 f64 區域變數（依「相對進段時 TOP 的槽號」編號），fxch 只交換區域變數。離開段或中途失敗才寫回
    // 狀態區（mirror slot）。中途失敗（非常規輸入、結果超出範圍、雙重捨入中點）就寫回該指令之前的狀態，
    // 接到原本的逐條翻譯繼續執行，所以結果與逐條路徑逐位元相同。C1 只在寫回時用最後一次運算的
    // 運算元算一次。PE 是黏著位元，進段時已為 1 就不必再算。
    const RUN_V = 64, RUN_CA = 72, RUN_CB = 73, RUN_CR = 74, RUN_TV = 75, RUN_TW = 76;
    const RUN_DM = 34, RUN_EM = 35, RUN_TD = 36, RUN_K = 37, RUN_CK = 38, RUN_PC = 39;
    const x87RunOn = x87Inline && x87Pc53 && !jitOff('x87run') && !jitOff('inlineguard') && !x87Disable && !jitOn('heuristic');
    // 解出區段版本支援的指令；不支援回 null
    const x87Desc = (ins) => {
      if (ins.op !== 'x87') return null;
      const b = ins.b, reg = ins.reg, i = ins.sti;
      const DC = [0, 1, -1, -1, 5, 4, 7, 6];
      if (ins.mem) {
        if (b === 0xd8 || b === 0xdc || b === 0xda || b === 0xde) {
          const ty = b === 0xd8 ? 'f32' : b === 0xdc ? 'f64' : b === 0xda ? 'i32' : 'i16';
          if (reg === 2 || reg === 3) return { t: 'cmp', ty, pop: reg === 3 ? 1 : 0 };
          return { t: 'arith', key: reg, ty };
        }
        if (b === 0xd9) return reg === 0 ? { t: 'ldm', ty: 'f32' } : (reg === 2 || reg === 3) ? { t: 'stm', ty: 'f32', pop: reg === 3 } : null;
        if (b === 0xdd) return reg === 0 ? { t: 'ldm', ty: 'f64' } : (reg === 2 || reg === 3) ? { t: 'stm', ty: 'f64', pop: reg === 3 } : null;
        if (b === 0xdb || b === 0xdf) {
          const ty = b === 0xdb ? 'i32' : 'i16';
          return reg === 0 ? { t: 'ldm', ty } : (reg === 2 || reg === 3) ? { t: 'stm', ty, pop: reg === 3 } : null;
        }
        return null;
      }
      switch (b) {
        case 0xd8: return (reg === 2 || reg === 3) ? { t: 'cmp', i, pop: reg === 3 ? 1 : 0 } : { t: 'arith', key: reg, dst: 0, src: i };
        case 0xd9:
          if (reg === 0) return { t: 'ldst', i };
          if (reg === 1) return { t: 'xch', i };
          if (reg === 4) return i === 0 ? { t: 'chs' } : i === 1 ? { t: 'abs' } : i === 4 ? { t: 'cmp', zero: true, pop: 0 } : null;
          if (reg === 5) return i === 0 ? { t: 'const', v: 1 } : i === 6 ? { t: 'const', v: 0 } : null;
          if (reg === 7 && i === 2) return { t: 'sqrt' };
          return null;
        case 0xda: return (reg === 5 && i === 1) ? { t: 'cmp', i: 1, pop: 2 } : null;
        case 0xdc: return (reg === 2 || reg === 3) ? { t: 'cmp', i, pop: reg === 3 ? 1 : 0 } : { t: 'arith', key: DC[reg], dst: i, src: 0 };
        case 0xdd:
          if (reg === 2 || reg === 3) return { t: 'stst', i, pop: reg === 3 };
          return (reg === 4 || reg === 5) ? { t: 'cmp', i, pop: reg === 5 ? 1 : 0 } : null;
        case 0xde:
          if (reg === 3) return i === 1 ? { t: 'cmp', i: 1, pop: 2 } : null;
          if (reg === 2) return null;
          return { t: 'arith', key: DC[reg], dst: i, src: 0, pop: true };
        case 0xdf: return (reg === 4 && i === 0) ? { t: 'fnstsw' } : null;
        default: return null;
      }
    };
    const TYSZ = { f32: 4, f64: 8, i32: 4, i16: 2 };
    // 靜態模擬堆疊：回傳可走區段版本的計畫（指令數 n），不足 2 條回 null
    // op.x87_span：區段版本可以跨過不會出錯的整數指令（mov／lea／add…）。它們與浮點運算元的記憶體位址都在進段時一次檢查，
    // 所以段內被寫過的暫存器不能再拿來當位址（遇到就在那裡結束）。浮點值因此一直留在 wasm 區域變數裡。
    const spanOn = !jitOff('x87span') && (!o.opt || o.opt.enabled('op.x87_span'));
    const spanInfo = (ins) => {
      const plain = (m) => m && m.k === 'm' && !m.gs && !m.fs;
      const reg = (x) => (x.k === 'r' ? x.r : x.k === 'r8' ? x.r & 3 : -2);
      switch (ins.op) {
        case 'movi': case 'movrr': case 'incdec': return { wr: ins.d };
        case 'alu': return { wr: ins.alu === 'cmp' ? -1 : ins.d };
        case 'load': return { wr: ins.d, mem: { k: 'm', base: ins.base, index: -1, scale: 1, disp: 0 }, sz: 4, store: false };
        case 'store': return { wr: -1, mem: { k: 'm', base: ins.base, index: -1, scale: 1, disp: 0 }, sz: 4, store: true };
        case 'gx': break;
        default: return null;
      }
      if (ins.k === 'lea') return { wr: ins.d };
      if (ins.k === 'movx') return ins.src.k !== 'm' ? { wr: ins.d } : plain(ins.src) ? { wr: ins.d, mem: ins.src, sz: 1, store: false } : null;
      if (ins.size === 16) return null;
      if (ins.k === 'incdec') return reg(ins.dst) >= 0 ? { wr: reg(ins.dst) } : null;
      if (ins.k === 'alu') return (ins.dst.k === 'r' && (ins.src.k === 'r' || ins.src.k === 'i') && ins.alu !== 'adc' && ins.alu !== 'sbb') ? { wr: ins.write === false ? -1 : ins.dst.r } : null;
      if (ins.k !== 'mov') return null;
      const sz = ins.size === 8 ? 1 : 4;
      if (ins.dst.k === 'm') return plain(ins.dst) && ins.src.k !== 'm' ? { wr: -1, mem: ins.dst, sz, store: true } : null;
      if (reg(ins.dst) < 0) return null;
      if (ins.src.k === 'm') return plain(ins.src) ? { wr: reg(ins.dst), mem: ins.src, sz, store: false } : null;
      return { wr: reg(ins.dst) };
    };
    const x87Plan = (instrs, start, end, flagsOf) => {
      const steps = [], needLoad = [], needEmpty = [], mems = [];
      const st = new Array(8).fill('u');
      let d = 0, dm = 0, em = 0;
      const written = new Set();
      const stale = (m) => m && (written.has(m.base) || written.has(m.index));
      let fpuSteps = 0, keep = 0, keepMems = 0;   // 段尾的整數指令不留在段裡
      for (let q = start; q < end && steps.length < 48; q++) {
        const ins = instrs[q], x = x87Desc(ins);
        if (!x) {
          const f = spanOn && flagsOf ? spanInfo(ins) : null, fl = f ? flagsOf(q) : null;
          if (!f || fl === null || stale(f.mem)) break;
          if (f.wr >= 0) written.add(f.wr);
          if (f.mem) mems.push({ mem: f.mem, sz: f.sz, wr: f.store });
          steps.push({ ins, x: { t: 'int' }, dm, em, td: d, need: fl });
          continue;
        }
        if (ins.mem && stale(ins.mem)) break;
        const save = st.slice(), sd = d, sdm = dm, sem = em, nl = needLoad.length, ne = needEmpty.length;
        let ok = true;
        const at = (i) => (d + i) & 7;
        const read = (i) => { const s = at(i); if (st[s] === 'u') { needLoad.push(s); st[s] = 'v'; } else if (st[s] === 'e') ok = false; return s; };
        const write = (i) => { const s = at(i); st[s] = 'v'; dm |= 1 << s; em &= ~(1 << s); return s; };
        const push = () => { d = (d + 7) & 7; const s = d; if (st[s] === 'u') needEmpty.push(s); else if (st[s] === 'v') ok = false; st[s] = 'v'; dm |= 1 << s; em &= ~(1 << s); return s; };
        const pop = () => { const s = d; st[s] = 'e'; dm |= 1 << s; em |= 1 << s; d = (d + 1) & 7; };
        const step = { ins, x, dm: sdm, em: sem, td: sd };
        switch (x.t) {
          case 'ldm': step.d = push(); break;
          case 'const': step.d = push(); break;
          case 'ldst': step.s = read(x.i); step.d = push(); break;
          case 'stm': step.s = read(0); if (x.pop) pop(); break;
          case 'stst': step.s = read(0); step.d = write(x.i); if (x.pop) pop(); break;
          case 'xch': step.s = read(0); step.d = read(x.i); write(0); write(x.i); break;
          case 'chs': case 'abs': case 'sqrt': step.s = read(0); step.d = write(0); break;
          case 'arith':
            if (x.ty) { step.a = read(0); step.d = write(0); }
            else { step.a = read(x.dst); step.b = read(x.src); step.d = write(x.dst); if (x.pop) pop(); }
            break;
          case 'cmp':
            step.a = read(0); if (!x.ty && !x.zero) step.b = read(x.i);
            for (let k = 0; k < x.pop; k++) pop();
            break;
          case 'fnstsw': break;
        }
        if (!ok) { st.splice(0, 8, ...save); d = sd; dm = sdm; em = sem; needLoad.length = nl; needEmpty.length = ne; break; }
        if (ins.mem) mems.push({ mem: ins.mem, sz: TYSZ[x.ty], wr: x.t === 'stm' });
        steps.push(step);
        fpuSteps++; keep = steps.length; keepMems = mems.length;
        if (x.t === 'fnstsw') break;   // 改 EAX：之後的位址可能依賴它，區段到此為止
      }
      steps.length = keep; mems.length = keepMems;
      if (fpuSteps < 2) return null;
      return { steps, needLoad, needEmpty, mems, dm, em, td: d };
    };
    const f64Exp = (l) => { emit(op.local_get(l)); emit(op.i64_reinterpret_f64); emit(op.i64_const(52)); emit(op.i64_shr_u); emit(op.i32_wrap_i64); emit(op.i32_const(0x7ff)); emit(op.i32_and); };
    const lg64 = (l) => emit(op.local_get(l)), ls64 = (l) => emit(op.local_set(l));
    const k64 = (v) => emit(op.f64_const(v));
    const isZero = (l) => { lg64(l); k64(0); emit(op.f64_eq); };
    const expIn = (l, lo, hi) => { f64Exp(l); emit(op.i32_const(lo)); emit(op.i32_sub); emit(op.i32_const(hi - lo)); emit(op.i32_le_u); };
    // Dekker 乘法誤差：err = a*b - p（p 已是捨入後的乘積），結果留在堆疊
    const dekkerErr = (a, b, p) => {
      const split = (v, hi, lo) => {
        lg64(v); k64(134217729); emit(op.f64_mul); ls64(F5);
        lg64(F5); lg64(F5); lg64(v); emit(op.f64_sub); emit(op.f64_sub); ls64(hi);
        lg64(v); lg64(hi); emit(op.f64_sub); ls64(lo);
      };
      split(a, F0, F1); split(b, F2, F3);
      lg64(F0); lg64(F2); emit(op.f64_mul); lg64(p); emit(op.f64_sub);
      lg64(F0); lg64(F3); emit(op.f64_mul); emit(op.f64_add);
      lg64(F1); lg64(F2); emit(op.f64_mul); emit(op.f64_add);
      lg64(F1); lg64(F3); emit(op.f64_mul); emit(op.f64_add);
    };
    // 寫回時算 C1（量值是否被進位）：kind 1 加、2 減、3 乘、4 除、5 開方；A/B 運算元、R 結果。推出 i32
    const emitUp = (kind) => {
      const RR = F4;
      lg64(RUN_CA);
      if (kind !== 5) lg64(RUN_CB);
      emit(kind === 1 ? op.f64_add : kind === 2 ? op.f64_sub : kind === 3 ? op.f64_mul : kind === 4 ? op.f64_div : op.f64_sqrt); ls64(RR);
      lg64(RUN_CR); lg64(RR); emit(op.f64_ne); emit(op.if_i32);
      lg64(RUN_CR); emit(op.f64_abs); lg64(RR); emit(op.f64_abs); emit(op.f64_gt);
      emit(op.else);
      // exact − r 的值（除法、開方為同號的殘差）放 RUN_TW
      if (kind === 1 || kind === 2) {
        const nb = () => { lg64(RUN_CB); if (kind === 2) emit(op.f64_neg); };
        lg64(RR); lg64(RUN_CA); emit(op.f64_sub); ls64(F0);   // bv
        lg64(RR); lg64(F0); emit(op.f64_sub); ls64(F1);       // av
        lg64(RUN_CA); lg64(F1); emit(op.f64_sub); nb(); lg64(F0); emit(op.f64_sub); emit(op.f64_add); ls64(RUN_TW);
      } else if (kind === 3) {
        dekkerErr(RUN_CA, RUN_CB, RR); ls64(RUN_TW);
      } else {
        const m = kind === 4 ? RUN_CB : RR;
        lg64(RR); lg64(m); emit(op.f64_mul); ls64(RUN_TV);
        dekkerErr(RR, m, RUN_TV); ls64(RUN_TW);
        lg64(RUN_CA); lg64(RUN_TV); emit(op.f64_sub); lg64(RUN_TW); emit(op.f64_sub); ls64(RUN_TW);
        if (kind === 4) { lg64(RUN_CB); k64(0); emit(op.f64_lt); emit(op.if_void); lg64(RUN_TW); emit(op.f64_neg); ls64(RUN_TW); emit(op.end); }
      }
      lg64(RUN_TW); k64(0); emit(op.f64_ne);
      lg64(RUN_TW); k64(0); emit(op.f64_lt); lg64(RR); k64(0); emit(op.f64_lt); emit(op.i32_ne); emit(op.i32_and);
      emit(op.end);
    };
    const x87RunEmit = (plan) => {
      const { steps, needLoad, needEmpty, mems } = plan, n = steps.length;
      const k32 = (v) => emit(op.i32_const(v)), lg = (l) => emit(op.local_get(l)), ls = (l) => emit(op.local_set(l));
      memWrite = true;
      const phys = (dst, s) => { lg(FSW); k32(11); emit(op.i32_shr_u); k32(s); emit(op.i32_add); k32(7); emit(op.i32_and); ls(dst); };
      let nest = 0;   // X 區塊內目前開著的 if 層數
      const IF = () => { emit(op.if_void); nest++; };
      const END = () => { emit(op.end); nest--; };
      // 堆疊頂布林為真就寫回到第 k 條之前的狀態，改走逐條路徑
      const bailIf = (k) => {
        IF();
        const t = steps[k];
        k32(t.dm); ls(RUN_DM); k32(t.em); ls(RUN_EM); k32(t.td); ls(RUN_TD); k32(k); ls(RUN_K);
        emit(op.br(nest));   // → X 區塊結尾
        END();
      };
      emit(op.block);                                       // D
      for (let k = n - 1; k >= 0; k--) emit(op.block);      // S[k]
      emit(op.block);                                       // X
      slotLoad(64, FCW); slotLoad(65, FSW); slotLoad(66, FTW);
      k32(0); ls(RUN_CK);
      lg(FCW); k32(8); emit(op.i32_shr_u); k32(3); emit(op.i32_and); ls(RUN_PC);
      // ---- 進段閘門 ----
      // 控制字不合（例如 64 位元精度）就不做其他檢查，直接逐條
      lg(FCW); k32(0x0c3f); emit(op.i32_and); k32(0x3f); emit(op.i32_ne); lg(RUN_PC); k32(1); emit(op.i32_and); emit(op.i32_or); emit(op.br_if(1));
      gateInit();
      gateAnd(() => { k32(S + 4 * 67); emit(op.i32_load(0)); k32(1); emit(op.i32_eq); });
      gateAnd(() => { lg(FSW); k32(5); emit(op.i32_shr_u); k32(1); emit(op.i32_and); });
      for (const s of needEmpty) { phys(FPD, s); gateAnd(() => { tagOf(FPD); k32(3); emit(op.i32_eq); }); }
      for (const s of needLoad) {
        phys(FPD, s); loadRegOp(FPD, 45, FAM, FAE);
        gateRegF64(FPD, FAM, FAE, -450, 450);
        loadRegF64(FPD, 45, FAM, FAE, RUN_V + s);
        gateAnd(() => { expIn(RUN_V + s, 573, 1473); isZero(RUN_V + s); emit(op.i32_or); });
      }
      for (const m of mems) { addrEmit(m.mem); guardBad(m.sz, m.wr ? 2 : 1); emit(op.i32_eqz); ls(FTMP); gateAnd(() => lg(FTMP)); }
      lg(TK); emit(op.i32_eqz); IF(); emit(op.br(nest + 1)); END();   // 閘門失敗：S[0] 之後從第一條逐條跑
      if (countInstr) {
        const addr = () => { lg(RUN_PC); k32(2); emit(op.i32_shl); k32(S + 4 * 121); emit(op.i32_add); };
        addr(); addr(); emit(op.i32_load(0)); k32(n); emit(op.i32_add); emit(op.i32_store(0));
        k32(S + 4 * 125); k32(S + 4 * 125); emit(op.i32_load(0)); k32(1); emit(op.i32_add); emit(op.i32_store(0));
      }
      // ---- 本體 ----
      // 讀記憶體運算元到 f64 區域變數 dst；浮點輸入非有限、次常態或超出範圍就離段
      const loadMem = (t, k, dst) => {
        addrEmit(t.ins.mem);
        const ty = t.x.ty;
        if (ty === 'f32') { emit(op.f32_load(0)); emit(op.f64_promote_f32); ls64(dst); expIn(dst, 897, 1150); isZero(dst); emit(op.i32_or); emit(op.i32_eqz); bailIf(k); }
        else if (ty === 'f64') { emit(op.f64_load(0)); ls64(dst); expIn(dst, 573, 1473); isZero(dst); emit(op.i32_or); emit(op.i32_eqz); bailIf(k); }
        else { emit(ty === 'i16' ? op.i32_load16_s(0) : op.i32_load(0)); emit(op.f64_convert_i32_s); ls64(dst); }
      };
      // RUN_TV 是雙精度結果（A、B 運算元區域變數）：捨入到目前精度並檢查範圍，通過才提交
      const finish = (k, kind, a, b, d) => {
        lg(RUN_PC); emit(op.i32_eqz); IF();
        // 24 位元：落在兩個單精度數正中間時雙重捨入可能錯，交回原路
        lg64(RUN_TV); emit(op.i64_reinterpret_f64); emit(op.i32_wrap_i64); k32(0x1fffffff); emit(op.i32_and); k32(0x10000000); emit(op.i32_eq); bailIf(k);
        lg64(RUN_TV); emit(op.f32_demote_f64); emit(op.f64_promote_f32); ls64(RUN_TW);
        lg64(RUN_TV); emit(op.f64_abs); k64(1.1754943508222875e-38); emit(op.f64_ge);
        lg64(RUN_TW); emit(op.f64_abs); k64(3.4028234663852886e38); emit(op.f64_le); emit(op.i32_and);
        isZero(RUN_TV); emit(op.i32_or); emit(op.i32_eqz); bailIf(k);
        emit(op.else);
        expIn(RUN_TV, 573, 1473);
        if (kind === 1 || kind === 2) isZero(RUN_TV);
        else if (kind === 3) { isZero(RUN_TV); isZero(a); isZero(b); emit(op.i32_or); emit(op.i32_and); }
        else if (kind === 4) { isZero(RUN_TV); isZero(a); emit(op.i32_and); }
        else isZero(RUN_TV);
        emit(op.i32_or); emit(op.i32_eqz); bailIf(k);
        lg64(RUN_TV); ls64(RUN_TW);
        END();
        lg64(a); ls64(RUN_CA); if (b !== null) { lg64(b); ls64(RUN_CB); }
        lg64(RUN_TW); ls64(RUN_CR); k32(kind); ls(RUN_CK);
        lg64(RUN_TW); ls64(d);
      };
      for (let k = 0; k < n; k++) {
        const t = steps[k], x = t.x;
        switch (x.t) {
          case 'ldm': loadMem(t, k, F4); lg64(F4); ls64(RUN_V + t.d); break;
          case 'const': k64(x.v); ls64(RUN_V + t.d); break;
          case 'ldst': lg64(RUN_V + t.s); ls64(RUN_V + t.d); break;
          case 'stst': lg64(RUN_V + t.s); ls64(RUN_V + t.d); break;
          case 'xch':
            if (t.s !== t.d) { lg64(RUN_V + t.s); ls64(RUN_TV); lg64(RUN_V + t.d); ls64(RUN_V + t.s); lg64(RUN_TV); ls64(RUN_V + t.d); }
            break;
          case 'chs': lg64(RUN_V + t.s); emit(op.f64_neg); ls64(RUN_V + t.d); break;
          case 'abs': lg64(RUN_V + t.s); emit(op.f64_abs); ls64(RUN_V + t.d); break;
          case 'sqrt':
            lg64(RUN_V + t.s); ls64(F4);
            lg64(F4); k64(0); emit(op.f64_lt); bailIf(k);
            lg64(F4); emit(op.f64_sqrt); ls64(RUN_TV);
            finish(k, 5, F4, null, RUN_V + t.d);
            break;
          case 'arith': {
            let a, b;
            if (x.ty) { loadMem(t, k, F4); a = RUN_V + t.a; b = F4; }
            else { a = RUN_V + t.a; b = RUN_V + t.b; }
            const key = x.key;
            if (key === 5 || key === 7) { const tmp = a; a = b; b = tmp; }
            const kind = key === 0 ? 1 : (key === 4 || key === 5) ? 2 : key === 1 ? 3 : 4;
            if (kind === 4) { isZero(b); bailIf(k); }
            lg64(a); lg64(b); emit(kind === 1 ? op.f64_add : kind === 2 ? op.f64_sub : kind === 3 ? op.f64_mul : op.f64_div); ls64(RUN_TV);
            finish(k, kind, a, b, RUN_V + t.d);
            break;
          }
          case 'cmp': {
            let b = null;
            if (x.ty) { loadMem(t, k, F4); b = F4; } else if (!x.zero) b = RUN_V + t.b;
            const rhs = () => { if (b === null) k64(0); else lg64(b); };
            lg(FSW); k32(~0x4500); emit(op.i32_and);
            lg64(RUN_V + t.a); rhs(); emit(op.f64_lt); k32(8); emit(op.i32_shl); emit(op.i32_or);
            lg64(RUN_V + t.a); rhs(); emit(op.f64_eq); k32(14); emit(op.i32_shl); emit(op.i32_or);
            ls(FSW);
            break;
          }
          case 'stm': {
            const v = RUN_V + t.s, ty = x.ty;
            if (ty === 'f32') {
              lg64(v); emit(op.f64_abs); k64(1.1754943508222875e-38); emit(op.f64_ge);
              lg64(v); emit(op.f32_demote_f64); emit(op.f64_promote_f32); emit(op.f64_abs); k64(3.4028234663852886e38); emit(op.f64_le); emit(op.i32_and);
              isZero(v); emit(op.i32_or); emit(op.i32_eqz); bailIf(k);
              addrEmit(t.ins.mem); lg64(v); emit(op.f32_demote_f64); emit(op.i32_reinterpret_f32); emit(op.i32_store(0));
            } else if (ty === 'f64') {
              addrEmit(t.ins.mem); lg64(v); emit(op.i64_reinterpret_f64); emit(op.i64_store(0));
            } else {
              lg64(v); emit(op.f64_nearest); ls64(F4);
              lg64(F4); k64(ty === 'i16' ? -32768 : -2147483648); emit(op.f64_ge);
              lg64(F4); k64(ty === 'i16' ? 32767 : 2147483647); emit(op.f64_le); emit(op.i32_and); emit(op.i32_eqz); bailIf(k);
              addrEmit(t.ins.mem); lg64(F4); emit(op.i32_trunc_sat_f64_s); emit(ty === 'i16' ? op.i32_store16(0) : op.i32_store(0));
            }
            break;
          }
          case 'fnstsw': break;   // 寫回之後做
          case 'int': eaCacheKey = null; emitSafe(t.ins, t.need); eaCacheKey = null; break;
        }
      }
      k32(plan.dm); ls(RUN_DM); k32(plan.em); ls(RUN_EM); k32(plan.td); ls(RUN_TD); k32(n); ls(RUN_K);
      emit(op.end);                                          // X
      // ---- 寫回 ----
      let allDm = plan.dm; for (const t of steps) allDm |= t.dm;
      for (let s = 0; s < 8; s++) {
        if (!(allDm & (1 << s))) continue;
        lg(RUN_DM); k32(1 << s); emit(op.i32_and); emit(op.if_void);
        phys(FPD, s); storeF64Result(FPD, RUN_V + s);
        lg(RUN_EM); k32(1 << s); emit(op.i32_and); emit(op.if_void); setTag(FPD, 3); emit(op.end);
        emit(op.end);
      }
      const kinds = new Set(steps.map((t) => t.x.t === 'sqrt' ? 5 : t.x.t !== 'arith' ? 0 : (t.x.key === 0 ? 1 : (t.x.key === 4 || t.x.key === 5) ? 2 : t.x.key === 1 ? 3 : 4)));
      for (const kind of kinds) {
        if (!kind) continue;
        lg(RUN_CK); k32(kind); emit(op.i32_eq); emit(op.if_void);
        lg(FSW); k32(~0x200); emit(op.i32_and); emitUp(kind); k32(9); emit(op.i32_shl); emit(op.i32_or); ls(FSW);
        emit(op.end);
      }
      // TOP = 進段 TOP + TD
      lg(FSW); k32(~0x3800); emit(op.i32_and);
      lg(FSW); k32(11); emit(op.i32_shr_u); lg(RUN_TD); emit(op.i32_add); k32(7); emit(op.i32_and); k32(11); emit(op.i32_shl); emit(op.i32_or); ls(FSW);
      slotStore(65, FSW); slotStore(66, FTW);
      if (steps[n - 1].x.t === 'fnstsw') {
        lg(RUN_K); k32(n); emit(op.i32_eq); emit(op.if_void);
        lg(0); k32(0xffff0000 | 0); emit(op.i32_and); lg(FSW); k32(0xffff); emit(op.i32_and); emit(op.i32_or); ls(0);
        emit(op.end);
      }
      for (let k = 0; k < n; k++) { lg(RUN_K); k32(k); emit(op.i32_eq); emit(op.br_if(k)); }
      emit(op.br(n));                                        // D
      // ---- 逐條路徑（第 k 條起）----
      for (let k = 0; k < n; k++) { emit(op.end); eaCacheKey = null; emitSafe(steps[k].ins, steps[k].need || 0); }
      emit(op.end);                                          // D
      eaCacheKey = null;
    };
    // 在 instrs[start..end) 開頭嘗試區段版本；回傳處理掉的指令數（0＝沒有）
    const x87Run = (instrs, start, end, flagsOf) => {
      if (!x87RunOn || instrs[start].op !== 'x87') return 0;
      const plan = x87Plan(instrs, start, end, flagsOf);
      if (!plan) return 0;
      if (plan.steps.some((t) => t.x.t === 'int')) { if (o.stats) o.stats.x87Span = (o.stats.x87Span || 0) + 1; if (o.opt) o.opt.hit('op.x87_span', 1, 0); }
      x87RunEmit(plan);
      return plan.steps.length;
    };
    const emitInstr = (ins, need) => {
      switch (ins.op) {
        case 'nop': return;
        case 'movi': emit(op.i32_const(ins.imm)); emit(op.local_set(ins.d)); return;
        case 'movrr': emit(op.local_get(ins.s)); emit(op.local_set(ins.d)); return;
        case 'load': emit(op.local_get(ins.base)); nullGuard(); emit(op.i32_load(0)); emit(op.local_set(ins.d)); return;
        case 'store': emit(op.local_get(ins.base)); nullGuard(4, 2); memWrite = true; emit(op.local_get(ins.s)); emit(op.i32_store(0)); return;
        case 'push':
          // 先存來源值再遞減 esp：push esp 要存遞減前的值（WinQuake 以 push esp 傳遞迴中點指標，§2.110）
          emit(op.local_get(ins.s)); emit(op.local_set(T1));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.local_get(T1)); emit(op.i32_store(0));
          return;
        case 'pop':
          emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(ins.d));
          if (ins.d !== 4) { emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP)); }   // pop esp：不加 4（載入值即新 esp）
          return;
        case 'alu':
          alu(ins.alu !== 'add', ins.alu !== 'cmp', ins.d,
            ins.imm !== null ? { imm: ins.imm } : { reg: ins.s }, false, need);
          return;
        case 'incdec':
          alu(ins.delta < 0, true, ins.d, { imm: 1 }, true, need);
          return;
        case 'gx': emitGx(ins, need); return;
        case 'x87': x87Emit(ins); return;
        case 'str': strOp(ins); return;
        default: throw new Error('translate: unknown op ' + ins.op);
      }
    };

    // 動態目標的快取分派（B3）：NEXT 是目標位址；命中且深度未超過上限就 call_indirect，否則回 NEXT。
    const CA = o.cacheAddr;
    const dynChain = () => {
      // §2.416 chainStats（opt-in，預設關 byte-identical）：S slot 118=hit（命中且未超深、實際串接）、119=miss（不在快取回分派器）、120=deep（命中但深度上限）
      const bump = (slot) => { if (!o.chainStats) return; const a = S + 4 * slot; emit(op.i32_const(a)); emit(op.i32_const(a)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0)); };
      emit(op.local_get(NEXT));
      if (!jitOff('chainfix')) { emit(op.local_get(NEXT)); emit(op.i32_const(11)); emit(op.i32_shr_u); emit(op.i32_xor); }   // 與 x86_subset cacheSlot 同一算式
      emit(op.i32_const(o.chainMask == null ? 255 : o.chainMask)); emit(op.i32_and);   // §2.418 chainEntries mask（預設 255 byte-identical）
      emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_const(CA)); emit(op.i32_add); emit(op.local_set(EA));
      emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_get(NEXT)); emit(op.i32_eq);
      emit(op.if_i32);
      emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(CHAIN_LIMIT)); emit(op.i32_ge_u);
      emit(op.if_i32);
      bump(120);
      emit(op.local_get(NEXT));                                // 太深：回分派器
      emit(op.else);
      bump(118);
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.local_get(EA)); emit(op.i32_load(4)); emit(op.call_indirect);
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_store(0));
      emit(op.end);
      emit(op.else);
      bump(119);
      emit(op.local_get(NEXT));                                // 不在快取：回分派器（它會編譯並發佈）
      emit(op.end);
    };

    // ---- 直譯器逃脫（escape）：翻譯器沒有能力 inline 的指令，改由 JS 的直譯器執行一條（同一份語意）。
    // 先把區域變數寫回狀態區，呼叫 env.esc(eip, 下一個 eip)，再從狀態區載回來；直譯器可能改了任何暫存器或旗標。
    const writeBackRegs = () => {
      pfMaterialize();
      for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.local_get(i)); emit(op.i32_store(0)); }
      emit(op.i32_const(S + 4 * 18)); emit(op.local_get(PFL)); emit(op.i32_store(0));
    };
    const reloadRegs = () => {
      for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.i32_load(0)); emit(op.local_set(i)); }
      emit(op.i32_const(S + 4 * 18)); emit(op.i32_load(0)); emit(op.local_set(PFL)); pfClear();
    };
    const escapeEmit = (ins, reason) => {
      hasEsc = true; memWrite = true;   // 直譯器可能寫記憶體，且有副作用：不能從進入點重跑
      escRecs.push({ eip: ins.eip, desc: describeIns(ins), reason: String(reason || 'end ' + ins.op) });
      writeBackRegs();
      emit(op.i32_const(ins.eip)); emit(op.i32_const((ins.eip + ins.len) >>> 0)); emit(op.call(1)); emit(op.drop);
      reloadRegs();
    };
    // 翻譯失敗（結構性的 translate: 錯誤，在輸出寫入前就丟出）的指令改走逃脫；寫入到一半的輸出要截斷回原長度。
    // 含 BCD 調整指令的翻譯單元整個交給直譯器：它們讀 AF，只有直譯器追蹤
    let bcdUnit = false;
    for (const sc of blocks.values()) if (sc.instrs.some((i) => i.op === 'gx' && i.k === 'bcd')) bcdUnit = true;
    const emitSafe = (ins, need) => {
      eaInstrSeq++;
      if (eaCross) eaArmed = true;   // §2.296 跨指令：全 arm、不重置（失效靠 base/index/EA 寫入攔截＋下方白名單 carry）
      else {
        eaCacheKey = null;   // §2.288 EA CSE 不跨客體指令（rpCross=0 舊行為／self-loop block）
        eaArmed = ins.op === 'gx' && ['alu', 'incdec', 'unary', 'shift', 'shd', 'xadd', 'cmpxchg', 'xchg'].includes(ins.k)
          && !(ins.k === 'alu' && ins.write === false);   // cmp/test 只讀不寫、bt/cmpxchg8b 已用 EA/T2 local，皆不 arm
      }
      if (ins.op !== 'x87') fxFlush();   // §2.327 非 x87 前物化（gx/str/escape/fault 出口皆 identity）
      const mark = blen;
      try { if (bcdUnit && ins.op !== 'jcc' && ins.op !== 'call' && ins.op !== 'calli' && ins.op !== 'jmpi' && ins.op !== 'ret' && ins.op !== 'int' && ins.op !== 'hlt') throw new Error('translate: bcd unit'); emitInstr(ins, need); }
      catch (e) {
        if (!/^translate:/.test(String(e && e.message))) throw e;
        blen = mark; eaCacheKey = null; zFusedPending = false;   // §2.379 producer 逃脫：ZF 由直譯器物化，jcc 回讀 ZF   // 截斷寫到一半的輸出（buf 內容不需清，游標退回即可）
        if (ins.op === 'x87' && fxRename && !fxIdentity(fxPerm)) {
          // §2.327 非 inline x87（finit/frstor 等）：物化後 escape，再 re-permute
          // 回同一 fxPerm（相對可能已變的 TOP），後續映射不變。
          fxPermuteTo(fxPerm, [0, 1, 2, 3, 4, 5, 6, 7]);
          escapeEmit(ins, e.message);
          fxPermuteTo([0, 1, 2, 3, 4, 5, 6, 7], fxPerm);
        } else escapeEmit(ins, e.message);
      }
      // §2.296 跨指令 carry 白名單：條件路徑/內部迴圈指令的 tee 可能沒執行，之後 hit 會用到舊 EA——非白名單一律斷 cache
      if (eaCross && !(ins.op === 'nop' || ins.op === 'movi' || ins.op === 'movrr' || ins.op === 'load' || ins.op === 'store' || ins.op === 'alu' || ins.op === 'incdec'
        || (ins.op === 'gx' && ['mov', 'alu', 'incdec', 'unary', 'shift', 'shd', 'imul', 'bitscan', 'bt', 'setcc', 'cmov', 'movx', 'movx16', 'lea', 'xchg', 'xadd', 'flag'].includes(ins.k)))) eaCacheKey = null;
    };

    // ---- 進入 ----
    reloadRegs();
    if (!shared) { emit(op.i32_const(FUEL)); emit(op.i32_load(0)); emit(op.local_set(FL)); }
    emit(op.i32_const(entry)); emit(op.local_set(CUR));
    emit(op.block);
    emit(op.loop);
    // 外層迴圈頭（每次分派）：燃料；離開時 CUR 就是還沒開始執行的下一個區塊，可以續跑
    fuelCheck(() => { emit(op.local_get(CUR)); emit(op.local_set(RES)); }, 2);

    // ---- 分派 §2.241：區塊數 >8 時用二元搜尋樹（CUR 無號比較）取代線性 if 鏈掃描
    // （複合區塊上限 96、每轉移平均掃約半數；Storm Huffman 每 symbol 多次轉移）。
    // depth＝包住 leaf if 的分派樹 if 層數，本體 br 深度一律加 depth。jitDisable=lindispatch 回舊線性（A/B）。
    // §2.287 superblock 功能本體（jitEnable=superblock，預設關 byte-identical）：
    // 無條件邊（jmp／limit fall／call 目標）指向複合內區塊時，把後繼本體直接拉直
    // inline 在前驅末端，省 CUR 二元分派樹比對＋br 回 loop；分派表中的原區塊仍保留
    // （動態入口 ret/jmpi/chain 照常）。guard：後繼須在複合內（accel/SMC 已被 collect
    // 排除）、trace 深 <=4、後繼 <=48 指令、trace 累計 inline <=96 指令、visited 防
    // 循環、多前驅後繼只准 <=6 指令（防複製爆炸；單前驅拉直不增加邏輯副本）。
    // 燃料語意不變：inline 前原地 fuelCheck（扣 1、耗盡 RES=後繼起點離開），與原
    // 「br 回 loop 頭扣燃料再分派」逐次等價。條件 jcc 熱方向拉直見 §2.321（jcc 末端）。
    // counters：saved/straightened＝拉直邊數
    // （靜態，inline 副本重計）、inlinedInstrs、decline* 分因。
    const sbOn = jitOn('superblock');
    const sbPred = new Map();
    if (sbOn) for (const [be, bsc] of blocks) {
      const bl = bsc.instrs[bsc.instrs.length - 1];
      const edges = bsc.end === 'jcc' ? (bl.cc === -1 ? [bl.target] : [bl.target, bsc.fall])
        : bsc.end === 'call' ? [bl.target] : bsc.end === 'limit' ? [bsc.fall] : [];
      for (const t of edges) sbPred.set(t, (sbPred.get(t) || 0) + 1);
    }
    const sbCtr = (sbOn && o.bfsStats)
      ? (o.bfsStats.superblock || (o.bfsStats.superblock = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
    const sbDecline = (k) => { if (sbCtr) sbCtr[k] = (sbCtr[k] || 0) + 1; };
  const sbAdd = (k, v) => { if (sbCtr) sbCtr[k] = (sbCtr[k] || 0) + v; };   // §2.450 樣本加權計數
    const heurOn = jitOn('heuristic');
    const heurCtr = (heurOn && o.bfsStats)
      ? (o.bfsStats.heuristic || (o.bfsStats.heuristic = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
    const canStraighten = (target, trace) => {   // §2.321 抽出純檢查（不 emit），jcc 熱邊先驗 guard 再 emit
      if (!sbOn) return 'declineOff';
      const tsc = blocks.get(target);
      if (!tsc) return 'declineExternal';
      if (trace.seen.has(target)) return 'declineCycle';
      if (trace.d >= (o.sbMaxDepth == null ? 8 : o.sbMaxDepth)) return 'declineDepth';   // §2.449 深度上限預設 6→8（Diablo cond 83.2→88.7%、WinQuake 83.8→85.3%，busy/compile 皆未退化；§2.448 原註：4→6（Diablo cond 74.8→83.2%、WinQuake 76.4→83.8%，busy/compile 無退化）
      if (tsc.instrs.length > 48) return 'declineSize';
      if ((sbPred.get(target) || 0) > 1 && tsc.instrs.length > (o.sbMultiMax == null ? 24 : o.sbMultiMax)) return 'declineMultiPred';   // §2.295 tune knob sbMultiMax（§2.423 預設 6→24：WinQuake 兩臂覆蓋 +11% 級、Diablo condStraightened 75.3% jcc、declineMultiPred 3398→151；0＝只拉直單前驅、不複製）
      if (trace.budget < tsc.instrs.length) return 'declineBudget';
      return null;
    };
    const tryStraighten = (target, depth, trace) => {
      const why = canStraighten(target, trace);
      if (why) { if (sbOn) sbDecline(why); return false; }
      const tsc = blocks.get(target);
      if (sbCtr) { sbCtr.saved++; sbCtr.straightened = (sbCtr.straightened || 0) + 1; sbCtr.inlinedInstrs = (sbCtr.inlinedInstrs || 0) + tsc.instrs.length; }
      fuelCheck(() => { emit(op.i32_const(target)); emit(op.local_set(RES)); }, 3 + depth);
      emitBody(target, tsc, depth, { d: trace.d + 1, seen: new Set([...trace.seen, target]), budget: trace.budget - tsc.instrs.length });
      return true;
    };
    // §2.406 pgo 間接 guard（jitEnable=pgo＋o.indirectProfile，o.indGuard=0 關）：
    // calli/jmpi 目標已讀入 NEXT（calli 返回位址已壓棧）時，目標==熱目標且該
    // 區塊在複合內（collect §2.406 擴收）就 inline 其本體（同 tryStraighten
    // 燃料/深度/budget 規則，但不要求 superblock 開），未命中 CUR=NEXT 回分派
    // （side-exit 語意完整）。熱區塊 ret/jcc 等末端照常 emit（ret 彈返回位址
    // 回分派接 fall）。counters indGuardInlined{Call,Jmp} 靜態 inline 站數。
    const indCtr = (jitOn('pgo') && o.bfsStats)
      ? (o.bfsStats.pgo || (o.bfsStats.pgo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
    const tryIndGuard = (kind, ins, depth, trace, loadTarget) => {
      if (!jitOn('pgo') || !o.indirectProfile || o.indGuard === 0) return false;
      const hot = indTop(o.indirectProfile, ins.eip);
      if (!hot) return false;
      const tsc = blocks.get(hot.top);
      // §2.409 decline 子因分桶（analysis-only）：External=熱目標未收進複合
      // （collect decline/種子去重後未收）、Cycle/Depth/Size/Budget=已收但
      // straighten 規則擋下；emit 副本重計，總數保留供與 §2.406 對照。
      const why = !tsc ? 'External' : trace.seen.has(hot.top) ? 'Cycle'
        : trace.d >= 4 ? 'Depth' : tsc.instrs.length > (o.indRootMax == null ? 48 : o.indRootMax) ? 'Size'   // §2.411 與 partial root 上限同步
        : trace.budget < tsc.instrs.length ? 'Budget' : null;
      if (why) {
        if (indCtr) for (const k of ['indGuardDecline' + (kind === 'call' ? 'Call' : 'Jmp'),
          'indGuardDecline' + (kind === 'call' ? 'Call' : 'Jmp') + '_' + why])
          indCtr[k] = (indCtr[k] || 0) + 1;
        return false;
      }
      if (loadTarget) { loadTarget(); emit(op.local_set(NEXT)); }
      emit(op.local_get(NEXT)); emit(op.i32_const(hot.top)); emit(op.i32_ne);
      emit(op.if_void);
      emit(op.local_get(NEXT)); emit(op.local_set(CUR));
      emit(op.br(2 + depth));
      emit(op.end);
      if (indCtr) { const k = 'indGuardInlined' + (kind === 'call' ? 'Call' : 'Jmp'); indCtr[k] = (indCtr[k] || 0) + 1; indCtr.saved++; }
      fuelCheck(() => { emit(op.i32_const(hot.top)); emit(op.local_set(RES)); }, 3 + depth);
      emitBody(hot.top, tsc, depth, { d: trace.d + 1, seen: new Set([...trace.seen, hot.top]), budget: trace.budget - tsc.instrs.length });
      return true;
    };
    // §2.291 blocklto 功能本體＋§2.299 chain tune（jitEnable=blocklto，預設關
    // byte-identical）：跨 block call-ret inline——call 目標在複合內、沿無條件邊
    // （jmp/limit）追到 ret 的 chain 總指令 <=24（chain <=4 block）、
    // 本體全為不碰 esp 的簡單指令（白名單 op/gx 子類、運算元無 esp/段暫存器）時，
    // 把 callee 本體 inline 在 call 點，省 callee 與 ret 後 fall 兩次 CUR 分派。
    // 與 superblock 分工：superblock 拉直無條件邊（call 目標拉直後 ret 仍回分派）；
    // blocklto 是 link 期 inline，連 ret 一起消。語意精確：返回位址照常壓棧寫入，
    // inline 後仍載入 [esp] 與 fall 比對——callee 若以 alias 指標改寫返回位址，
    // 走原 CUR 分派（不假設 fall）；esp 只在結尾 +4 還原。燃料：callee 前原地
    // fuelCheck（RES=target，棧已壓好可續跑）、fall inline 前同理（RES=fall）。
    // guard：trace 深 <=3、累計 inline <=96、visited 防遞迴循環、多 call-site
    // （>2）只准 <=8 指令 callee（防複製爆炸）；任一不過 decline 落回原 call 分派。
    // 跨複合（跨入口）relink/const-prop/guard-hoist 未做，DESIGN.TODO.block-lto 維持 TODO。
    // counters：saved/inlinedCalls＝inline 的 call 邊數（靜態）、inlinedInstrs、decline* 分因。
    const ltoOn = jitOn('blocklto');
    const ltoSites = new Map();
    if (ltoOn) for (const [be, bsc] of blocks) {
      if (bsc.end !== 'call') continue;
      const tg = bsc.instrs[bsc.instrs.length - 1].target;
      ltoSites.set(tg, (ltoSites.get(tg) || 0) + 1);
    }
    const ltoCtr = (ltoOn && o.bfsStats)
      ? (o.bfsStats.blocklto || (o.bfsStats.blocklto = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
    const ltoDecline = (k) => { if (ltoCtr) ltoCtr[k] = (ltoCtr[k] || 0) + 1; };
    // §2.303 esp delta 追蹤：delta＝esp 相對 call 入口（[esp]=返回位址）的靜態
    // 偏移，ebpDelta＝ebp 相對同基準（未知 null）。push/pop/sub/add esp,imm/
    // pushad/popad/enter/leave/mov ebp,esp/mov esp,ebp/lea esp,ebp 形狀可靜態
    // 追蹤就放行（callee prologue 是 declineEsp 最大頭）；未知 esp 寫入
    // （mov/pop/xchg/alu reg/and 對齊/lea 任意）回 null 整體 decline。
    // [esp+x]/[ebp+x] 讀寫照常 emit（esp/ebp local 是真值，返回位址槽被 alias
    // 改寫由 ret 葉 [esp-delta] 比對攔截）；段暫存器記憶體仍 decline。
    // §2.306 declineEsp 子因分桶＋esp-neutral 白名單擴充：原 ltoStep 對白名單外
    // 形狀一律回 null 計 declineEsp，x87/str/sse/muldiv 等不碰 esp 的形狀被誤歸
    // 「esp 未知寫入」遮住真因（declineEsp 850/1135、declineCondTree 2280 同理被
    // cond 計數遮住）。改回傳子因字串（declineEsp:<reason>），並放行 esp-neutral
    // 形狀：x87（FPU 暫存器/記憶體、escape 續跑語意同一般區塊）、str（esi/edi/
    // ecx/eax）、gx muldiv/cmpxchg/cmpxchg8b/rdtsc/sse/bswap/xlat/lahf/sahf/
    // cdq/cwde（dst=esp 時仍 decline）、pushf/popf（delta -/+4 靜態可追）。
    // ebpDelta：dst=ebp 的形狀重置未知，其餘保持。第三回傳值=neutral 計數旗標。
    // §2.307 seg 形狀放行（declineEsp 最大子因 seg 182/110）：fs/gs 記憶體
    // emit EA 每次從 state slot 載段基底（gs S+60、fs S+80），inline emit
    // 每指令重置 eaCacheKey（regpromo EA CSE 本就排除段形狀 §2.296），
    // movseg（改段基底）仍 decline、escape 改基底後下一個 EA 重載仍精確，
    // seg 寫入 alias 返回位址由 ret 葉 [esp-delta] 比對攔截。ltoHasSeg 計數。
    const ltoHasSeg = (ins) => {
      const scan = (x) => {
        if (!x || typeof x !== 'object') return false;
        if (x.k === 'm' && (x.fs || x.gs)) return true;
        return Object.values(x).some(scan);
      };
      return [ins.dst, ins.src, ins.a, ins.b, ins.mem].some(scan);
    };
    const ltoStep = (ins, delta, ebpDelta) => {
      const EBP = 5;
      const dstR = ins.dst && ins.dst.k === 'r' ? ins.dst.r : -1;
      if (ins.op === 'push') return [delta - 4, ebpDelta];
      if (ins.op === 'pop') return ins.d === ESP ? 'popEsp' : [delta + 4, ins.d === EBP ? null : ebpDelta];
      if (ins.op === 'movrr') {
        if (ins.d === ESP) return (ins.s === EBP && ebpDelta != null) ? [ebpDelta, ebpDelta] : 'movEsp';
        if (ins.d === EBP) return [delta, ins.s === ESP ? delta : null];
        return [delta, ebpDelta];
      }
      if (ins.op === 'movi' || ins.op === 'load') {
        if (ins.d === ESP) return 'loadEsp';
        return [delta, ins.d === EBP ? null : ebpDelta];
      }
      if (ins.op === 'store' || ins.op === 'nop') return [delta, ebpDelta];
      if (ins.op === 'incdec') {
        if (ins.d === ESP) return [delta + ins.delta, ebpDelta];
        return [delta, ins.d === EBP && ebpDelta != null ? ebpDelta + ins.delta : (ins.d === EBP ? null : ebpDelta)];
      }
      if (ins.op === 'alu') {
        if (ins.d === ESP) {
          if (ins.imm == null || (ins.alu !== 'add' && ins.alu !== 'sub')) return ins.imm == null ? 'aluEspReg' : 'aluEspAlign';
          return [delta + (ins.alu === 'add' ? ins.imm : -ins.imm), ebpDelta];
        }
        return [delta, ins.d === EBP ? null : ebpDelta];
      }
      if (ins.op === 'x87' || ins.op === 'str') return [delta, ebpDelta, 1];   // §2.306 esp-neutral
      if (ins.op !== 'gx') return 'unknownOp_' + ins.op;
      switch (ins.k) {
        case 'push': return ins.seg ? 'pushSeg' : [delta - 4, ebpDelta];
        case 'pop': {
          if (dstR === ESP) return 'popEsp';
          if (ins.dst && ins.dst.k === 'm' && (ins.dst.base === ESP || ins.dst.index === ESP)) return 'popMemEspEa';   // EA 在 esp 增加後算，語意易錯先 decline
          return [delta + 4, dstR === EBP ? null : ebpDelta];
        }
        case 'pushad': return ins.o16 ? 'pushad16' : [delta - 32, ebpDelta];
        case 'popad': return ins.o16 ? 'popad16' : [delta + 32, null];
        case 'leave': return ebpDelta == null ? 'leaveEbpUnknown' : [ebpDelta + 4, null];
        case 'enter': return ins.lvl === 0 ? [delta - 4 - ins.sz, delta - 4] : 'enterLvl';
        case 'mov': {
          if (dstR === ESP) return (ins.src && ins.src.k === 'r' && ins.src.r === EBP && ebpDelta != null) ? [ebpDelta, ebpDelta] : 'movEsp';
          if (dstR === EBP) return [delta, ins.src && ins.src.k === 'r' && ins.src.r === ESP ? delta : null];
          return [delta, ebpDelta];
        }
        case 'alu': {
          if (dstR === ESP) {
            if (ins.write === false) return [delta, ebpDelta];   // cmp/test esp,imm 只讀
            if (!ins.src || ins.src.k !== 'i' || ins.size !== 32 || (ins.alu !== 'add' && ins.alu !== 'sub')) return ins.src && ins.src.k === 'i' ? 'aluEspAlign' : 'aluEspReg';
            return [delta + (ins.alu === 'add' ? ins.src.v : -ins.src.v), ebpDelta];
          }
          return [delta, dstR === EBP && ins.write !== false ? null : ebpDelta];
        }
        case 'lea': {
          const m = ins.mem;
          if (ins.d === ESP) {
            if (!m || m.index !== -1) return 'leaEsp';
            if (m.base === ESP) return [delta + m.disp, ebpDelta];
            if (m.base === EBP && ebpDelta != null) return [ebpDelta + m.disp, ebpDelta];
            return 'leaEsp';
          }
          if (ins.d === EBP) return [delta, m && m.base === ESP && m.index === -1 ? delta + m.disp : null];
          return [delta, ebpDelta];
        }
        case 'incdec': case 'unary': case 'shift': case 'shd': case 'imul':
        case 'bitscan': case 'bt': case 'setcc': case 'cmov': case 'movx': case 'movx16': case 'flag': {
          if (dstR === ESP) return 'gxEsp_' + ins.k;
          return [delta, dstR === EBP ? null : ebpDelta];
        }
        case 'xchg': case 'xadd': {
          if (dstR === ESP || (ins.src && ins.src.k === 'r' && ins.src.r === ESP)) return 'xchgEsp';
          return [delta, dstR === EBP || (ins.src && ins.src.k === 'r' && ins.src.r === EBP) ? null : ebpDelta];
        }
        case 'pushf': return [delta - 4, ebpDelta, 1];   // §2.306 delta 靜態可追
        case 'popf': return [delta + 4, ebpDelta, 1];
        case 'muldiv': case 'cmpxchg8b': case 'rdtsc': case 'xlat': case 'lahf': case 'sahf':
        case 'cdq': case 'cwde': return [delta, ebpDelta, 1];   // §2.306 esp/ebp-neutral（eax/edx/flags）
        case 'cmpxchg': case 'sse': {
          if (dstR === ESP || (ins.src && ins.src.k === 'r' && ins.src.r === ESP)) return 'gxEsp_' + ins.k;
          return [delta, dstR === EBP ? null : ebpDelta, 1];
        }
        case 'bswap': {
          if (ins.d === ESP) return 'gxEsp_bswap';
          return [delta, ins.d === EBP ? null : ebpDelta, 1];
        }
        default: return 'unknownGx_' + ins.k;
      }
    };
    const tryBlockLto = (target, fall, depth, trace) => {
      if (!ltoOn) return false;
      if (trace.d >= 3) { ltoDecline('declineDepth'); return false; }
      // §2.303 tune：條件邊多出口 inline——callee CFG 樹探索（diamond／early-ret
      // 形狀）：limit/jmp 無條件邊單子、jcc 條件邊雙子（target/fall 皆追到 ret，
      // merge 區塊在兩臂各複製一份）、ret 為出口葉（ret imm 每葉各自 pop）。
      // guard：展開後總指令 <=32、展開區塊 <=8、條件節點 <=3、路徑無 cycle
      // （callee 內迴圈先 decline）、全程 esp-free、任一臂 external/call/int/
      // indirect/esp 一律整體 decline 落回原分派（不做單臂 inline，語意不分叉）。
      // emit：join block 包住整棵樹，每 ret 葉載入 [esp] 與 fall 比對——alias
      // 改寫走原 CUR 分派（br loop），相同 br join 收斂後只 inline 一份 fall，
      // 多出口不複製 fall 本體。燃料：每區塊入口 fuelCheck（RES=該區塊起點，
      // 棧上返回位址未動可續跑）；br 深度＝條件 nest＋join＋leaf＋分派 depth。
      // §2.304 巢狀 call inline（declineNotRetCall 是 §2.303 後最大頭 28-40%）：
      // callee 內 call 遞迴 build inner 樹（baseDelta=delta-4、retFall=inner fall），
      // inner ret 葉以 [esp-(delta-base)] 比對 inner fall（alias 改寫走分派），
      // 之後續接 cont＝call 的 fall 區塊（delta+pop、ebpDelta 未知重置）。
      // inner 多出口 pop 不一致 decline（cont delta 無法靜態定）；call 深度 <=2、
      // 路徑 cycle decline（遞迴/互遞迴不 inline）；展開上限放寬 total<=48、
      // blocks<=12、conds<=4（巢狀樹本來就大，trace budget 仍把關複製量）。
      // §2.310 cycle loop inline＋展開/MultiSite knob：§2.309 後真門在展開側
      // （ChainExternal 約 1.5k、declineCycle 460-509、declineSize 312-349、
      // MultiSite 約 416）。(1) callee 內迴圈：back-edge 回到路徑祖先區塊時
      // 不再 decline，改 loopBack 葉——emit 以 wasm loop 包住 loop-head 子樹、
      // 葉 br 回 loop（燃料在 head 每圈檢查，RES=head 可續跑）。guard：back
      // edge 的 esp delta 須等於 head 入口 delta（每圈棧形狀一致，ret 葉
      // rel 才精確）、ebpDelta 須等於 head（head 未知 null 則保守放行——
      // 出口臂本就不假設 ebp）、baseDelta/retFall/callDepth 須同 frame
      // （跨巢狀 call 的 back-edge 要跳出 inner join，先 decline）；子因
      // declineCycle_trace/delta/ebp/frame 分桶量天花板。SMC ranges 由
      // acc.uniq 涵蓋 loop 區塊，alias 返回位址仍由 ret 葉比對攔截。
      // (2) 展開上限 knob cpu.ltoMaxTotal/ltoMaxBlocks/ltoMaxConds（預設
      // 64/16/5＝原值）與 MultiSite knob cpu.ltoMultiSites/ltoMultiMinTotal
      // （預設 2/8＝原值），sampler env 對應、入 tcache key，A/B 定案。
      const acc = { total: 0, blocks: 0, conds: 0, rets: 0, espFrame: 0, nested: 0, leafExit: 0, neutral: 0, seg: 0, loops: 0, sideExits: 0, uniq: new Set() };
      const build = (cur, pathSeen, delta, ebpDelta, baseDelta, retFall, callDepth) => {
        if (trace.seen.has(cur)) throw 'declineCycle:trace';
        if (pathSeen.has(cur)) {
          const head = pathSeen.get(cur);
          if (head.baseDelta !== baseDelta || head.retFall !== retFall || head.callDepth !== callDepth) throw 'declineCycle:frame';
          if (delta !== head.delta) throw 'declineCycle:delta';
          if (head.ebpDelta != null && ebpDelta !== head.ebpDelta) throw 'declineCycle:ebp';
          acc.loops++;
          return { loopBack: cur };
        }
        const csc = blocks.get(cur);
        // §2.311 decline 一次審計批次一：ChainExternal 是 guard 未完成非本質限制——
        // callee 臂後繼不在複合（collect budget/probe/accel/SMC 排除）時整棵 decline，
        // 但該臂 guest 狀態（esp/flags/regs local 皆真值、返回位址在棧上）本就可
        // side-exit：CUR=外部 eip br 回分派，外部區塊由分派器照常編譯/攔截/直譯，
        // 與 alias/leaf-exit 同形。root 本身 external（acc.blocks=0）仍 decline
        // （本體不在手上）。knob cpu.ltoSideExit=0 回舊 decline 供 A/B，入 tcache key。
        if (!csc) {
          if (acc.blocks && o.ltoSideExit !== 0) { acc.sideExits++; return { exitEip: cur }; }
          throw acc.blocks ? 'declineChainExternal' : 'declineExternal';
        }
        acc.blocks++; acc.total += csc.instrs.length; acc.uniq.add(cur);
        if (acc.blocks > (o.ltoMaxBlocks == null ? 16 : o.ltoMaxBlocks)) throw 'declineChainDepth';
        if (acc.total > (o.ltoMaxTotal == null ? 64 : o.ltoMaxTotal)) throw 'declineSize';
        const entryDelta = delta, entryEbpDelta = ebpDelta;
        const upto = csc.end === 'limit' ? csc.instrs.length : csc.instrs.length - 1;
        for (let q = 0; q < upto; q++) {
          // leave/mov esp,ebp 在巢狀 call 後 ebpDelta 未知：緊接 ret 時 ret 本來就
          // pop [esp] 當返回位址，delta 設 base（rel=0）語意精確；中間有其他指令
          // 則 delta 假設不成立，照常 declineEsp。
          const insQ = csc.instrs[q];
          if (ebpDelta == null && q === upto - 1 && csc.end === 'ret'
            && ((insQ.op === 'gx' && insQ.k === 'leave') || (insQ.op === 'movrr' && insQ.d === ESP && insQ.s === 5))) {
            delta = baseDelta; acc.espFrame = 1; continue;
          }
          const st = ltoStep(csc.instrs[q], delta, ebpDelta);
          if (typeof st === 'string') throw 'declineEsp:' + st;
          if (st[0] !== delta) acc.espFrame = 1;
          if (st[2]) acc.neutral++;
          if (ltoHasSeg(csc.instrs[q])) acc.seg++;   // §2.307
          delta = st[0]; ebpDelta = st[1];
          if (delta < -65536 || delta > 65536) throw 'declineEsp:deltaRange';
        }
        const lastI = csc.instrs[csc.instrs.length - 1];
        const seen2 = new Map(pathSeen); seen2.set(cur, { delta: entryDelta, ebpDelta: entryEbpDelta, baseDelta, retFall, callDepth });
        if (csc.end === 'ret') { acc.rets++; return { eip: cur, sc: csc, pop: lastI.pop | 0, delta, base: baseDelta, retFall }; }
        if (csc.end === 'limit') return { eip: cur, sc: csc, child: build(csc.fall, seen2, delta, ebpDelta, baseDelta, retFall, callDepth) };
        if (csc.end === 'jcc' && lastI.cc === -1) return { eip: cur, sc: csc, child: build(lastI.target, seen2, delta, ebpDelta, baseDelta, retFall, callDepth) };
        if (csc.end === 'jcc') {
          acc.conds++;
          if (acc.conds > (o.ltoMaxConds == null ? 5 : o.ltoMaxConds)) throw 'declineCondDepth';
          if (lastI.target === csc.fall) return { eip: cur, sc: csc, child: build(csc.fall, seen2, delta, ebpDelta, baseDelta, retFall, callDepth) };
          return { eip: cur, sc: csc, cc: lastI.cc, tChild: build(lastI.target, seen2, delta, ebpDelta, baseDelta, retFall, callDepth), fChild: build(csc.fall, seen2, delta, ebpDelta, baseDelta, retFall, callDepth) };
        }
        if (csc.end === 'call') {
          if (callDepth >= 2) throw 'declineNestedDepth';
          acc.nested++;
          const inner = build(lastI.target, seen2, delta - 4, null, delta - 4, csc.fall, callDepth + 1);
          const pops = new Set();
          const collectPops = (n) => {
            if (n.loopBack != null || n.exitEip != null) return;   // §2.310 loopBack／§2.311 side-exit 葉無出口 pop（exit 路徑 br 分派不續 cont）
            if (n.pop != null) { pops.add(n.pop); return; }
            if (n.cc != null) { collectPops(n.tChild); collectPops(n.fChild); return; }
            if (n.call) { if (n.call.cont) collectPops(n.call.cont); else pops.add(n.call.pop); return; }
            collectPops(n.child);
          };
          collectPops(inner);
          if (pops.size > 1) throw 'declineNestedMultiPop';
          const pop = pops.size ? [...pops][0] : 0;   // §2.311 inner 全 side-exit：cont 不可達，pop 任意
          // cont 整段追到 ret 優先（fall 只 inline 一份）；追不到（cont 太大/迴圈/
          // external/esp）改 leaf-exit：inner inline 後 CUR=innerFall 回分派，
          // cont 由分派器照常處理——真實 callee 多半 call 後還有大段本體，
          // 要求整段入樹會讓巢狀 inline 幾乎全滅（q368bw nested 成功 0）。
          const snap = { total: acc.total, blocks: acc.blocks, conds: acc.conds, rets: acc.rets, espFrame: acc.espFrame, nested: acc.nested, leafExit: acc.leafExit, neutral: acc.neutral, seg: acc.seg, loops: acc.loops, sideExits: acc.sideExits, uniq: new Set(acc.uniq) };
          let cont = null;
          try { cont = build(csc.fall, seen2, delta + pop, null, baseDelta, retFall, callDepth); }
          catch (e) {
            if (typeof e !== 'string') throw e;
            Object.assign(acc, snap); acc.leafExit++;
          }
          return { eip: cur, sc: csc, call: { inner, cont, innerFall: csc.fall, pop } };
        }
        ltoDecline('declineNotRet');
        throw csc.end === 'calli' ? 'declineNotRetCall' : 'declineNotRetOther';
      };
      let root;
      try { root = build(target, new Map(), 0, null, 0, fall, 0); }
      catch (e) { if (typeof e !== 'string') throw e; const ci = e.indexOf(':'); const base = ci < 0 ? e : e.slice(0, ci), subR = ci < 0 ? '' : e.slice(ci + 1); ltoDecline(base); if (subR) ltoDecline(base + '_' + subR); if (acc.conds) { ltoDecline('declineCondTree'); ltoDecline('declineCondTree_' + base + (subR ? '_' + subR : '')); } return false; }
      // §2.314 MultiSite 成本模型：§2.313 分桶顯示 WinQuake decline
      // 671-706 中 total<=16 約 54%（小複製被 sites>2 一刀切誤殺），
      // Diablo 437 中 total>32 242（大複製才是 bloat 源）。放行條件
      // 改成本上限 sites×total<=cpu.ltoMultiCostCap（預設 128：total16
      // 至多 8 站、total32 至多 4 站、total64 仍 2 站）；knob=0 回
      // §2.313 sites 一刀切供 A/B，sampler SAMPLER_LTO_MULTI_COST、
      // 入 tcache key。成本放行計 multiCostInlined，decline 分桶保留。
      const ltoSiteN = ltoSites.get(target) || 0;
      const ltoCostCap = o.ltoMultiCostCap == null ? 128 : o.ltoMultiCostCap;
      const ltoMultiCost = ltoSiteN > (o.ltoMultiSites == null ? 2 : o.ltoMultiSites)
        && acc.total > (o.ltoMultiMinTotal == null ? 8 : o.ltoMultiMinTotal)
        && ltoCostCap > 0 && ltoSiteN * acc.total <= ltoCostCap;
      if (ltoSiteN > (o.ltoMultiSites == null ? 2 : o.ltoMultiSites)
        && acc.total > (o.ltoMultiMinTotal == null ? 8 : o.ltoMultiMinTotal)
        && !ltoMultiCost) {
        ltoDecline('declineMultiSite');
        ltoDecline('declineMultiSite_' + (acc.total <= 16 ? 'totalLe16' : acc.total <= 32 ? 'totalLe32' : 'totalGt32'));
        ltoDecline('declineMultiSite_' + (ltoSiteN <= 4 ? 'sitesLe4' : 'sitesGt4'));
        return false;
      }
      if (trace.budget < acc.total) { ltoDecline('declineBudget'); return false; }
      if (ltoCtr) {
        ltoCtr.saved++; ltoCtr.inlinedCalls = (ltoCtr.inlinedCalls || 0) + 1;
        ltoCtr.inlinedInstrs = (ltoCtr.inlinedInstrs || 0) + acc.total;
        ltoCtr.inlinedBlocks = (ltoCtr.inlinedBlocks || 0) + acc.blocks;
        if (acc.blocks > 1) ltoCtr.chainInlined = (ltoCtr.chainInlined || 0) + 1;
        if (acc.conds) ltoCtr.condInlined = (ltoCtr.condInlined || 0) + 1;
        if (acc.rets > 1) ltoCtr.multiExitInlined = (ltoCtr.multiExitInlined || 0) + 1;
        ltoCtr.retExits = (ltoCtr.retExits || 0) + acc.rets;
        if (acc.espFrame) ltoCtr.espFrameInlined = (ltoCtr.espFrameInlined || 0) + 1;
        if (acc.nested) { ltoCtr.nestedInlined = (ltoCtr.nestedInlined || 0) + 1; ltoCtr.nestedCalls = (ltoCtr.nestedCalls || 0) + acc.nested; }
        if (acc.leafExit) ltoCtr.leafExitInlined = (ltoCtr.leafExitInlined || 0) + 1;
        if (acc.neutral) { ltoCtr.neutralInlined = (ltoCtr.neutralInlined || 0) + 1; ltoCtr.neutralInstrs = (ltoCtr.neutralInstrs || 0) + acc.neutral; }
        if (acc.seg) { ltoCtr.segInlined = (ltoCtr.segInlined || 0) + 1; ltoCtr.segInstrs = (ltoCtr.segInstrs || 0) + acc.seg; }   // §2.307
        if (acc.loops) { ltoCtr.loopInlined = (ltoCtr.loopInlined || 0) + 1; ltoCtr.loopBacks = (ltoCtr.loopBacks || 0) + acc.loops; }   // §2.310
        if (acc.sideExits) { ltoCtr.sideExitInlined = (ltoCtr.sideExitInlined || 0) + 1; ltoCtr.sideExits = (ltoCtr.sideExits || 0) + acc.sideExits; ltoCtr['sideExitInlined_' + (acc.sideExits === 1 ? '1' : acc.sideExits === 2 ? '2' : '3plus')] = (ltoCtr['sideExitInlined_' + (acc.sideExits === 1 ? '1' : acc.sideExits === 2 ? '2' : '3plus')] || 0) + 1; }   // §2.311＋§2.319 side-exit 數分桶
        if (ltoMultiCost) ltoCtr.multiCostInlined = (ltoCtr.multiCostInlined || 0) + 1;   // §2.314
      }
      // §2.310 loopTargets：有 loopBack 指向的 head 區塊，emit 時以 wasm
      // loop 包住其子樹。loops 堆疊記 {eip,nest}（nest＝head 的 cond nest），
      // loopBack 葉 br 深度＝nest 差（中間 cond if 數，loop 本身在 if 之外）；
      // ret 葉 br 須跨 loopsInJoin 層 loop 才到 join（巢狀 call inner join
      // 重置 loopsInJoin，ret 只出 inner join）；fuel/alias/leaf-exit 的
      // br 回分派須跨全部 totalLoops 層。
      const loopTargets = new Set();
      { const walk = (n) => { if (!n) return; if (n.loopBack != null) { loopTargets.add(n.loopBack); return; }
          if (n.cc != null) { walk(n.tChild); walk(n.fChild); return; }
          if (n.call) { walk(n.call.inner); walk(n.call.cont); return; }
          walk(n.child); };
        walk(root); }
      const emitNode = (node, nest, joins, loops, loopsInJoin, baseNest) => {   // §2.311 baseNest=外層 cond nest 累計（dispatch br 深度）
        zFusedPending = false;   // §2.379 pending 只跨同 node 的 producer→cond
        fxFlush();   // §2.327 node 邊界物化（fuel/side-exit/loopBack 出口 identity；blocklto 內不跨 node 保留 perm）
        if (node.exitEip != null) {
          // §2.311 side-exit 葉：CUR=外部 eip br 回分派 loop（跳出 cond nest＋
          // join 層＋分派 if＋loop 層），與 call leaf-exit 同深度公式
          emit(op.i32_const(node.exitEip)); emit(op.local_set(CUR));
          emit(op.br(nest + baseNest + joins + depth + 2 + loops.length));
          return;
        }
        if (node.loopBack != null) {
          const head = loops[loops.length - 1];
          emit(op.br(nest - head.nest));
          return;
        }
        const wrapLoop = loopTargets.has(node.eip) && !loops.some((l) => l.eip === node.eip);
        if (wrapLoop) { emit(op.loop); loops = [...loops, { eip: node.eip, nest }]; loopsInJoin++; }
        const csc = node.sc;
        fuelCheck(() => { emit(op.i32_const(node.eip)); emit(op.local_set(RES)); }, nest + baseNest + joins + depth + 4 + loops.length);
        const s0 = startOf.get(node.eip);
        if (recMark) recMark(node.eip);
        const upto = csc.end === 'limit' ? csc.instrs.length : csc.instrs.length - 1;
        let x87Skip = 0;
        for (let q = 0; q < upto; q++) {
          eaCacheKey = null;
          if (countInstr) { emit(op.i32_const(S + 4 * 31)); emit(op.i32_const(S + 4 * 31)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0)); }
          if (x87Skip > 0) { x87Skip--; continue; }
          const rn = x87Run(csc.instrs, q, upto, (k) => (zFuseSet.has(s0 + k) ? null : liveOut[s0 + k] & writes[s0 + k]));
          if (rn) { x87Skip = rn - 1; continue; }
          const zf = zFuseSet.has(s0 + q); if (zf) zFusedPending = true;
          mgStep(csc.instrs, q, upto);
          emitSafe(csc.instrs[q], zf ? 0 : liveOut[s0 + q] & writes[s0 + q]);
          mgMember = false;
        }
        mgRun = null;
        fxFlush();   // §2.327 node 末端葉（ret/cond/call）前物化
        if (node.pop != null) {
          // ret 葉：[esp-(delta-base)] alias 比對 retFall，相同 br 本層 join，
          // 不同 CUR=NEXT br loop 走原分派（esp 已還原 4+pop-(delta-base)）
          if (node.pop && ltoCtr) ltoCtr.retImmInlined = (ltoCtr.retImmInlined || 0) + 1;
          const rel = node.delta - node.base;
          emit(op.local_get(ESP));
          if (rel) { emit(op.i32_const(-rel)); emit(op.i32_add); }
          emit(op.i32_load(0)); emit(op.local_set(NEXT));
          emit(op.local_get(ESP)); emit(op.i32_const(4 + node.pop - rel)); emit(op.i32_add); emit(op.local_set(ESP));
          emit(op.local_get(NEXT)); emit(op.i32_const(node.retFall)); emit(op.i32_ne); emit(op.if_void);
          emit(op.local_get(NEXT)); emit(op.local_set(CUR));
          emit(op.br(nest + baseNest + joins + depth + 3 + loops.length));
          emit(op.end);
          emit(op.br(nest + loopsInJoin));
          if (wrapLoop) emit(op.end);
          return;
        }
        if (node.cc != null) {
          if (node.cc === 10 || node.cc === 11) pfMaterialize();
          condEmitZ(node.cc); emit(op.local_set(TK));
          emit(op.local_get(TK)); emit(op.if_void);
          emitNode(node.tChild, nest + 1, joins, loops, loopsInJoin, baseNest);
          emit(op.else);
          emitNode(node.fChild, nest + 1, joins, loops, loopsInJoin, baseNest);
          emit(op.end);
          if (wrapLoop) emit(op.end);
          return;
        }
        if (node.call) {
          // §2.304 巢狀 call：照常壓 inner 返回位址，inner 樹包自己的 join，
          // ret 葉收斂後續接 cont（同層 nest/joins）；eaCache 不跨 inner join
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.i32_const(node.call.innerFall)); emit(op.i32_store(0));
          emit(op.block);
          emitNode(node.call.inner, 0, joins + 1, loops, 0, baseNest + nest);
          emit(op.end);
          eaCacheKey = null;
          if (node.call.cont) { emitNode(node.call.cont, nest, joins, loops, loopsInJoin, baseNest); if (wrapLoop) emit(op.end); return; }
          // leaf-exit：CUR=innerFall br 回分派 loop（跳出 cond nest＋join 層＋分派 if）
          emit(op.i32_const(node.call.innerFall)); emit(op.local_set(CUR));
          emit(op.br(nest + baseNest + joins + depth + 2 + loops.length));
          if (wrapLoop) emit(op.end);
          return;
        }
        emitNode(node.child, nest, joins, loops, loopsInJoin, baseNest);
        if (wrapLoop) emit(op.end);
      };
      emit(op.block);   // join：多出口 ret 葉收斂點，之後 fall 只 inline 一份
      emitNode(root, 0, 0, [], 0, 0);
      emit(op.end);
      eaCacheKey = null;   // 條件臂 tee 不得跨 join 被 fall 命中
      const fsc = blocks.get(fall);
      const budget2 = trace.budget - acc.total;
      if (fsc && !trace.seen.has(fall) && !acc.uniq.has(fall) && budget2 >= fsc.instrs.length) {
        fuelCheck(() => { emit(op.i32_const(fall)); emit(op.local_set(RES)); }, 3 + depth);
        emitBody(fall, fsc, depth, { d: trace.d + 1, seen: new Set([...trace.seen, ...acc.uniq, fall]), budget: budget2 });
      } else {
        emit(op.i32_const(fall)); emit(op.local_set(CUR));
        emit(op.br(1 + depth));
      }
      return true;
    };
    // 線性搜尋迴圈（計數器放在記憶體，未最佳化編譯的 for(i…;i<N;i++) if(tbl[i]==v)）：
    //   H: i=[CB]+1; [CB]=i; cmp [CB],N; jae/jge 出口        （mov/add/mov 或 inc dword）
    //   P: r=[CB]; x=tbl[r]（dword，或 byte 的 movzx/movsx）; cmp x,[V]|imm 或 test x,x; jne S
    //   S: jmp H（或 jne 直接回 H）
    // 只在 H 入口把計數器往前推到「下一個相符元素的前一圈」，最後一圈仍由原指令執行，
    // 所以暫存器、旗標、記憶體與原迴圈完全相同（跳過的各圈只寫過 [CB]）。
    // 範圍、頁權限、重疊任一不成立就什麼都不做（原迴圈照原語意 fault）。jitDisable=searchidiom 可關。
    const matchSearchLoop = (sc, eip) => {
      const I = sc.instrs;
      if (sc.end !== 'jcc' || (I.length !== 5 && I.length !== 3)) return null;
      const plain = (m) => m && m.k === 'm' && m.index === -1 && m.base >= 0 && !m.gs && !m.fs;
      const same = (a, b) => plain(a) && plain(b) && a.base === b.base && (a.disp | 0) === (b.disp | 0);
      const isMov32 = (x) => x.op === 'gx' && x.k === 'mov' && x.size === 32;
      const br = I[I.length - 1], cmp = I[I.length - 2];
      if (!(br.op === 'jcc' && (br.cc === 3 || br.cc === 13))) return null;
      if (!(cmp.op === 'gx' && cmp.k === 'alu' && cmp.alu === 'cmp' && cmp.size === 32 && plain(cmp.dst) && cmp.src.k === 'i')) return null;
      const CB = cmp.dst, N = cmp.src.v | 0;
      if (N < 3 || N > 0x100000) return null;
      let R1 = -1;
      if (I.length === 5) {
        const a = I[0], b = I[1], c = I[2];
        if (!(isMov32(a) && a.dst.k === 'r' && same(a.src, CB))) return null;
        R1 = a.dst.r;
        const inc = (b.op === 'incdec' && b.d === R1 && b.delta === 1) || (b.op === 'alu' && b.alu === 'add' && b.d === R1 && b.s === -1 && b.imm === 1);
        if (!inc || !(isMov32(c) && same(c.dst, CB) && c.src.k === 'r' && c.src.r === R1)) return null;
      } else {
        const a = I[0];
        if (!(a.op === 'gx' && a.k === 'incdec' && a.size === 32 && a.delta === 1 && same(a.dst, CB))) return null;
      }
      const P = blocks.get(sc.fall);
      if (!P || P.end !== 'jcc' || P.instrs.length !== 4) return null;
      const [ld, el, t, j] = P.instrs;
      if (!(j.op === 'jcc' && j.cc === 5)) return null;
      if (j.target !== eip) {
        const K = blocks.get(j.target);
        if (!K || K.instrs.length !== 1 || !(K.instrs[0].op === 'jcc' && K.instrs[0].cc === -1 && K.instrs[0].target === eip)) return null;
      }
      if (!(isMov32(ld) && ld.dst.k === 'r' && same(ld.src, CB))) return null;
      const R2 = ld.dst.r;
      const tm = el.src;
      if (!(el.op === 'gx' && tm && tm.k === 'm' && !tm.gs && !tm.fs && ((tm.base === -1 && tm.index === R2) || (tm.base === R2 && tm.index === -1)))) return null;
      const scale = tm.base === -1 ? tm.scale : 1;
      let R3, size, signed = false;
      if (el.k === 'mov' && el.size === 32 && el.dst.k === 'r' && scale === 4) { R3 = el.dst.r; size = 4; }
      else if (el.k === 'movx' && el.src.k === 'm' && scale === 1) { R3 = el.d; size = 1; signed = !!el.signed; }
      else return null;
      let V = null, imm = 0;
      if (!(t.op === 'gx' && t.k === 'alu' && t.size === 32 && t.dst.k === 'r' && t.dst.r === R3)) return null;
      if (t.alu === 'test') { if (!(t.src.k === 'r' && t.src.r === R3)) return null; }
      else if (t.alu === 'cmp' && t.src.k === 'i') imm = t.src.v | 0;
      else if (t.alu === 'cmp' && plain(t.src)) V = t.src;
      else return null;
      const regs = [R1, R2, R3];
      if (regs.includes(CB.base) || (V && regs.includes(V.base))) return null;
      const T = tm.disp >>> 0, end = T + N * size;
      if (T < 4096 || end > (((o.cacheAddr | 0) - 4) >>> 0)) return null;
      return { CB, V, imm, N, T, size, signed };
    };
    const emitSearchSkip = (m) => {
      memWrite = true;
      const LIM = ((o.cacheAddr | 0) - 4) >>> 0, PB = o.protAddr | 0, end = m.T + m.N * m.size;
      const lg = (i) => emit(op.local_get(i)), ls = (i) => emit(op.local_set(i)), k32 = (v) => emit(op.i32_const(v | 0));
      const addr = (mm, dst) => { lg(mm.base); if (mm.disp) { k32(mm.disp); emit(op.i32_add); } ls(dst); };
      const bail = (label) => { emit(op.i32_eqz); emit(op.br_if(label)); };   // 條件不成立就跳出整段
      const inRange = (l) => { lg(l); k32(4096); emit(op.i32_ge_u); bail(0); lg(l); k32(LIM - 4); emit(op.i32_le_u); bail(0); };
      const page = (l, off, need) => { if (!PP) return; lg(l); if (off) { k32(off); emit(op.i32_add); } k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0)); k32(need); emit(op.i32_and); k32(need); emit(op.i32_eq); bail(0); };
      emit(op.block);
      addr(m.CB, NEXT); inRange(NEXT); page(NEXT, 0, 3); page(NEXT, 3, 3);
      lg(NEXT); k32(4); emit(op.i32_add); k32(m.T); emit(op.i32_le_u); lg(NEXT); k32(end); emit(op.i32_ge_u); emit(op.i32_or); bail(0);   // 計數器不在表內
      lg(NEXT); emit(op.i32_load(0)); ls(A);
      lg(A); k32(m.N - 2); emit(op.i32_lt_u); bail(0);
      if (m.V) {
        addr(m.V, EA); inRange(EA); page(EA, 0, 1); page(EA, 3, 1);
        lg(EA); k32(4); emit(op.i32_add); lg(NEXT); emit(op.i32_le_u); lg(EA); lg(NEXT); k32(4); emit(op.i32_add); emit(op.i32_ge_u); emit(op.i32_or); bail(0);
        lg(EA); emit(op.i32_load(0)); ls(B);
      } else { k32(m.imm); ls(B); }
      if (PP) {   // 表的剩餘範圍逐頁可讀
        lg(A); k32(1); emit(op.i32_add); k32(m.size); emit(op.i32_mul); k32(m.T); emit(op.i32_add); k32(-4096); emit(op.i32_and); ls(T1);
        emit(op.block); emit(op.loop);
        lg(T1); k32(end); emit(op.i32_ge_u); emit(op.br_if(1));
        lg(T1); k32(12); emit(op.i32_shr_u); k32(PB); emit(op.i32_add); emit(op.i32_load8_u(0)); k32(1); emit(op.i32_and); emit(op.i32_eqz); emit(op.br_if(2));
        lg(T1); k32(4096); emit(op.i32_add); ls(T1); emit(op.br(0)); emit(op.end); emit(op.end);
      }
      // T1 = 第一個相符的索引 k（從 i+1 起），找不到 k=N
      lg(A); k32(1); emit(op.i32_add); ls(T1);
      emit(op.block); emit(op.loop);
      lg(T1); k32(m.N); emit(op.i32_ge_u); emit(op.br_if(1));
      lg(T1); k32(m.size); emit(op.i32_mul); k32(m.T); emit(op.i32_add);
      emit(m.size === 4 ? op.i32_load(0) : m.signed ? op.i32_load8_s(0) : op.i32_load8_u(0));
      lg(B); emit(op.i32_eq); emit(op.br_if(1));
      lg(T1); k32(1); emit(op.i32_add); ls(T1); emit(op.br(0)); emit(op.end); emit(op.end);
      // 新計數器：找到 → k-1；沒找到 → N-2（讓最後一圈比較 N-1 照原指令跑完）
      k32(m.N - 2); lg(T1); k32(1); emit(op.i32_sub); lg(T1); k32(m.N); emit(op.i32_ge_u); emit(op.select); ls(T2);
      lg(NEXT); lg(T2); emit(op.i32_store(0));
      lg(T2); lg(A); emit(op.i32_sub); ls(T2);   // 跳過的圈數，扣燃料
      if (shared) { k32(FUEL); lg(T2); emit(op.i32_atomic_rmw_sub(0)); emit(op.drop); }
      else { lg(FL); lg(T2); emit(op.i32_sub); ls(FL); }
      emit(op.end);
    };
    const emitBody = (eip, sc, depth, trace) => {
      zFusedPending = false;   // §2.379 pending 只跨同 block 的 producer→jcc
      fxFlush();   // §2.327 block 入口物化（分派/straighten/inline 入口 identity；selfLoop 第二圈靠末端 flush）
      dispDepth = depth;
      const s0 = startOf.get(eip);
      const last = sc.instrs.length - 1;
      // 自我跳躍（跳回本區塊起點）：在本區塊的 if 裡再包一層 loop，直接 br 0 重跑本體，不經過分派
      const selfLoop = sc.end === 'jcc' && sc.instrs[last].target === eip;
      eaCacheKey = null;   // §2.296 block 入口（分派/straighten/inline）不繼承前一 block 的 EA 快取
      eaCross = regPromo && o.rpCross !== 0;   // §2.296 self-loop/loopInto 不關 cross：loop head 處重置 cache（下方 forEach），圈內 hit 的 tee 必在本圈 body 先執行
      if (!selfLoop && !jitOff('searchidiom') && (!o.opt || o.opt.enabled('op.search'))) { const sm = matchSearchLoop(sc, eip); if (sm) { emitSearchSkip(sm); if (o.stats) o.stats.searchIdiom = (o.stats.searchIdiom || 0) + 1; if (o.opt) o.opt.hit('op.search', 1, 0); } }
      if (selfLoop && !jitOff('copyidiom')) { const cm = matchCopyLoop(sc, eip); if (cm) emitCopyIdiom(cm); }   // §2.240 bulk 路徑成立時直接 br 回分派，否則落回下方原迴圈
      if (selfLoop && !jitOff('xoridiom')) { const xm = matchXorLoop(sc, eip); if (xm) emitXorIdiom(xm); }
      if (selfLoop && !jitOff('zspanidiom')) { const zm = matchZSpanLoop(sc, eip); if (zm) emitZSpanIdiom(zm); }
      if (selfLoop && heurOn) {   // §2.290 heuristic 形狀評分 fill＋palette16（預設關；成立 bulk、guard 不過落回原迴圈）
        const h = heuristicFill(sc, eip);
        if (heurCtr) { heurCtr.heuristicScore = (heurCtr.heuristicScore || 0) + h.score; if (h.match) { heurCtr.matched = (heurCtr.matched || 0) + 1; heurCtr.saved++; } else if (h.score >= 6) heurCtr.declineShape = (heurCtr.declineShape || 0) + 1; }
        if (h.match) emitHeuristicFill(h.match);
        else {
          const hp = heuristicPalette16(sc, eip);
          if (heurCtr) { heurCtr.heuristicScore = (heurCtr.heuristicScore || 0) + hp.score; if (hp.match) { heurCtr.matchedPalette16 = (heurCtr.matchedPalette16 || 0) + 1; heurCtr.saved++; } else if (hp.score >= 6) heurCtr.declinePalette16 = (heurCtr.declinePalette16 || 0) + 1; }
          if (hp.match) emitHeuristicPalette16(hp.match);
        }
      }   // §2.272 z-span fill bulk, fallback original loop   // §2.271 byte-xor80 bulk（SNDDMA paint），不成立落回原迴圈
      if (!selfLoop && heurOn) {   // alpha50 跨 block 家族（head block 入口匹配，guard 不過落回原迴圈）
        const ha = heuristicAlpha(sc, eip);
        if (heurCtr) { heurCtr.heuristicScore = (heurCtr.heuristicScore || 0) + ha.score; if (ha.match) { heurCtr.matchedAlpha = (heurCtr.matchedAlpha || 0) + 1; heurCtr.saved++; } else if (ha.score >= 8) heurCtr.declineAlpha = (heurCtr.declineAlpha || 0) + 1; }
        if (ha.match) emitHeuristicAlpha(ha.match, eip);
        else {
          const hc = heuristicColorkey(sc, eip);
          if (heurCtr) { heurCtr.heuristicScore = (heurCtr.heuristicScore || 0) + hc.score; if (hc.match) { heurCtr.matchedColorkey = (heurCtr.matchedColorkey || 0) + 1; heurCtr.saved++; } else if (hc.score >= 6) heurCtr.declineColorkey = (heurCtr.declineColorkey || 0) + 1; }
          if (hc.match) emitHeuristicColorkey(hc.match);
        }
      }
      if (selfLoop) {
        emit(op.loop);
        // 自我跳躍的迴圈頭：燃料；離開時續跑點是本區塊起點（CUR 還是 eip）。深度：if、內層 loop、分派 if、外層 loop、block
        fuelCheck(() => { emit(op.i32_const(eip)); emit(op.local_set(RES)); }, 4 + depth);
      }
      let x87Skip = 0;
      sc.instrs.forEach((ins, p) => {
        if (sc.end === 'jcc' && ins.eip === sc.instrs[last].target) eaCacheKey = null;   // §2.296 loop head 重置：第二圈起 EA local 是上一圈末端 tee 值，head 前的 cache 不得跨圈 hit
        if (!eaCross) eaCacheKey = null;   // §2.288/§2.296 非跨指令模式每條重置；跨指令模式只在末端前斷（下方 p===last 處理靠 emitSafe 白名單）
        const i = s0 + p;
        // 量測用（預設關閉）：每條客體指令執行前把計數器（狀態區 slot 31）加一，得到 JIT 內實際執行的指令數
        if (recMark && p === 0) recMark(eip);
        if (countInstr) { emit(op.i32_const(S + 4 * 31)); emit(op.i32_const(S + 4 * 31)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0)); }
        const need = liveOut[i] & writes[i];
        if (x87Skip > 0) { x87Skip--; return; }
        if (p < last || sc.end === 'limit') {
          const rn = x87Run(sc.instrs, p, sc.end === 'limit' ? sc.instrs.length : last, (k) => (zFuseSet.has(s0 + k) ? null : liveOut[s0 + k] & writes[s0 + k]));
          if (rn) { x87Skip = rn - 1; return; }
        }
        if (p < last || sc.end === 'limit') {
          const zf = zFuseSet.has(i); if (zf) zFusedPending = true;
          mgStep(sc.instrs, p, sc.end === 'limit' ? sc.instrs.length : last);
          emitSafe(ins, zf ? 0 : need); mgMember = false; return;
        }
        mgRun = null;
        fxFlush();   // §2.327 區塊末端（ret/call/jcc/int/hlt/straighten 出口）前物化
        // 末端
        switch (sc.end) {
          case 'ret':
            emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(NEXT));
            emit(op.local_get(ESP)); emit(op.i32_const(4 + (ins.pop | 0))); emit(op.i32_add); emit(op.local_set(ESP));
            emit(op.local_get(NEXT)); emit(op.local_set(CUR));
            emit(op.br(1 + depth));
            return;
          case 'call':
            emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
            emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.i32_const(sc.fall)); emit(op.i32_store(0));
            if (!tryBlockLto(ins.target, sc.fall, depth, trace) && !tryStraighten(ins.target, depth, trace)) {
              emit(op.i32_const(ins.target)); emit(op.local_set(CUR));
              emit(op.br(1 + depth));
            }
            return;
          case 'jmpi':   // 間接跳躍：目標是動態的，沒有返回位址
            if (!tryIndGuard('jmp', ins, depth, trace,
                () => { if (ins.mem) loadOp(ins.mem, 32); else emit(op.local_get(ins.s)); })) {
              if (ins.mem) loadOp(ins.mem, 32); else emit(op.local_get(ins.s));
              emit(op.local_set(CUR));
              emit(op.br(1 + depth));
            }
            return;
          case 'calli':
            if (ins.mem) loadOp(ins.mem, 32); else emit(op.local_get(ins.s));   // 先讀目標（暫存器或記憶體可能就是 esp）
            emit(op.local_set(NEXT));
            emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
            emit(op.local_get(ESP)); nullGuard(4, 2); emit(op.i32_const(sc.fall)); emit(op.i32_store(0));
            if (!tryIndGuard('call', ins, depth, trace)) {   // §2.406 返回位址已壓棧，guard inline 後 ret 照常彈
              emit(op.local_get(NEXT)); emit(op.local_set(CUR));
              emit(op.br(1 + depth));
            }
            return;
          case 'jcc':
            if (selfLoop) {
              // 自我跳躍：成立就 br_if 0 重跑（loop 內），不成立就離開到外層分派
              if (ins.cc === -1) { emit(op.br(0)); return; }
              if (ins.cc === 10 || ins.cc === 11) pfMaterialize(); condEmitZ(ins.cc); emit(op.local_set(TK));
              emit(op.local_get(TK)); emit(op.br_if(0));
              emit(op.i32_const(sc.fall)); emit(op.local_set(CUR));
              emit(op.br(2 + depth));
              return;
            }
            if (ins.cc === -1) {
              if (tryStraighten(ins.target, depth, trace)) return;
              emit(op.i32_const(ins.target)); emit(op.local_set(CUR));
              emit(op.br(1 + depth));   // 一定要跳回分派迴圈：二元樹分派沒有「往下落到下一個區塊」，漏了就整個離開模組再進來
            } else {
              // §2.321 superblock 熱方向拉直（jitEnable=superblock＋o.branchProfile，預設無
              // profile 時 byte-identical）：§2.320 分支方向計數顯示兩場景約 1/3 站點
              // >=90% 單向、承載約 3/4 樣本。樣本 >= sbCondMin（預設 16，編譯門檻 50 下
              // 單站上限約 98）且偏斜 >= sbCondSkew（預設 0.9）時，熱邊走 tryStraighten
              // inline（guard 同無條件邊），冷邊 side-exit：guard if 內 CUR=冷邊 br 回分派
              // （燃料由分派 loop 頭扣，同原 jcc）；熱路徑燃料由 straighten 的 fuelCheck 扣。
              // profile 只是佈局提示：冷邊完整、熱邊本體精確，正確性不依賴預測。
              // counters：condStraightened/condTakenHot/condFallHot、declineCond（無 profile
              // 或未達門檻）、declineCondGuard（偏斜達標但 straighten guard 不過）。
              const bp = sbOn && o.branchProfile ? o.branchProfile.get(ins.eip) : null;
              const bpTot = bp ? bp.taken + bp.fall : 0;
              let condDone = false;
              if (bp && bpTot >= (o.sbCondMin == null ? 16 : o.sbCondMin)
                  && Math.max(bp.taken, bp.fall) >= (o.sbCondSkew == null ? 0.9 : o.sbCondSkew) * bpTot) {
                const hotTaken = bp.taken >= bp.fall;
                const hot = hotTaken ? ins.target : sc.fall;
                const cold = hotTaken ? sc.fall : ins.target;
                // §2.382 declineCondGuard 子分桶（analysis-only，零 codegen 差）：
                // 熱邊偏斜達標但 guard 不過的原因分開計（External/Cycle/Depth/
                // Size/MultiPred/Budget/same），決定 sbMultiMax/collect 範圍/深度
                // 哪個 guard 值得放寬；原 declineCondGuard 總數保留可比。
                const guardWhy = hot === cold ? 'same' : canStraighten(hot, trace);
                if (!guardWhy) {
                  if (ins.cc === 10 || ins.cc === 11) pfMaterialize(); condEmitZ(ins.cc); emit(op.local_set(TK));
                  emit(op.local_get(TK)); if (hotTaken) emit(op.i32_eqz);   // 冷邊條件
                  emit(op.if_void);
                  emit(op.i32_const(cold)); emit(op.local_set(CUR));
                  emit(op.br(2 + depth));
                  emit(op.end);
                  if (sbCtr) { sbCtr.condStraightened = (sbCtr.condStraightened || 0) + 1; const hk = hotTaken ? 'condTakenHot' : 'condFallHot'; sbCtr[hk] = (sbCtr[hk] || 0) + 1; sbAdd('condStraightenedHotSamples', hotTaken ? bp.taken : bp.fall); }   // §2.450 已拉直熱邊樣本加權（Cycle 回收對照分母）
                  tryStraighten(hot, depth, trace);
                  condDone = true;
                } else { sbDecline('declineCondGuard'); sbDecline('declineCondGuard_' + guardWhy);
                  // §2.385 declineCondGuard_declineMultiPred 大小/前驅分桶（analysis-only，零 codegen 差）：
                  // sbMultiMax 現值 6，放寬到 12/24 各回收多少、複製成本多大，先量分布再 A/B；
                  // External 為熱邊目標不在 collect 集合（96 區塊/4096 指令上限或 accel/SMC 排除），
                  // 放寬 collect 影響所有複合編譯成本，排 MultiPred 之後。
                  if (guardWhy === 'declineMultiPred') { const hn = blocks.get(hot).instrs.length;
                    sbDecline('declineCondGuardMultiPred_' + (hn <= 12 ? 'sz7to12' : hn <= 24 ? 'sz13to24' : 'sz25to48'));
                    sbDecline('declineCondGuardMultiPred_' + ((sbPred.get(hot) || 0) >= 3 ? 'pred3plus' : 'pred2')); }
                  // §2.390 declineCondGuard_declineExternal 成因分桶（analysis-only）：Other=從未排入 collect
                  // （前驅被 CapInstr 跳過、blocklto partial 等）；CapTier=tiered baseline 截斷。
                  if (guardWhy === 'declineExternal') sbDecline('declineCondGuardExternal_' + ((blocks.extWhy && blocks.extWhy.get(hot)) || 'Other'));
                  // §2.445 Depth/Cycle 回收分桶（analysis-only，零 codegen 差）：Depth 分
                  // 熱目標大小與 budget 是否足夠（budget 不足者放寬深度仍被 96 預算擋）；
                  // Cycle 分祖先位置（entry=回入口、inner=回內部祖先）與大小，決定
                  // loop 形成（wasm loop+燃料）是否值得做。guard 順序 Cycle>Depth>Size>
                  // MultiPred>Budget，故 Depth 桶仍可能被後段 guard 擋，回收為上限。
                  if (guardWhy === 'declineDepth') { const hn = blocks.get(hot).instrs.length;
                    sbDecline('declineCondGuardDepth_' + (hn <= 8 ? 'szLe8' : hn <= 24 ? 'sz9to24' : hn <= 48 ? 'sz25to48' : 'sz49plus'));
                    sbDecline('declineCondGuardDepth_' + (trace.budget >= hn ? 'budgetOk' : 'budgetLow')); }
                  if (guardWhy === 'declineCycle') { const hn = blocks.get(hot).instrs.length;
                    const cycPos = [...trace.seen][0] === hot ? 'entry' : 'inner';
                    sbDecline('declineCondGuardCycle_' + cycPos);
                    sbDecline('declineCondGuardCycle_' + (hn <= 8 ? 'szLe8' : hn <= 24 ? 'sz9to24' : hn <= 48 ? 'sz25to48' : 'sz49plus'));
                    // §2.450 Cycle 熱邊樣本加權（analysis-only）：bp 為編譯前 interp 樣本
                    // （單站上限約 98），熱邊樣本 entry/inner 分開加總，與
                    // condStraightenedHotSamples 比回收材料；樣本小＝冷 back-edge 不值得 loop 形成。
                    sbAdd('declineCondGuardCycleHotSamples_' + cycPos, hotTaken ? bp.taken : bp.fall);
                    sbAdd('declineCondGuardCycleBpTot_' + cycPos, bpTot); } }
              } else if (sbOn) {
                // §2.354 declineCond 子分桶（analysis-only，零 codegen 差）：決定
                // sbCondMin/sbCondSkew 下修是否有材料——無 profile／樣本不足／
                // 偏斜不足分開計，偏斜不足再分 0.8/0.7/0.6 桶看下修一階的回收量。
                sbDecline('declineCond');
                // §2.355 NoProfile/LowSamples 再分入口(trace.d=0)/內部拉直區塊(trace.d>0)：
                // 入口 jcc 編譯前已被 interp 執行約 threshold 次應有 profile；內部區塊是
                // 靜態拉直進來的後繼，可能從未 interp 執行過或早已 JIT 化不再計數。
                if (!bp) {
                  sbDecline('declineCondNoProfile'); sbDecline(trace.d ? 'declineCondNoProfileInner' : 'declineCondNoProfileEntry');
                  // §2.436 NoProfile/LowSamples 站點集合（analysis-only，零 codegen 差）：編譯時無
                  // profile 的 jcc eip 記入 sbCtr._npSites，sampler 結尾與 branchProfile 交叉，
                  // 量「之後長出 >=sbCondMin 樣本且偏斜>=0.9」的站點占比＝入口重編譯回收上限。
                  if (sbCtr) (sbCtr._npSites || (sbCtr._npSites = new Set())).add(ins.eip >>> 0);
                  // §2.359 NoProfile 靜態方向 sizing（analysis-only，零 codegen 差）：
                  // 經典靜態預測 backward-taken／forward-not-taken 能回收多少 NoProfile，
                  // 先分方向（target<eip 為 backward）與 cc 類（loop 家族 cc<=-3、
                  // jecxz cc=-2、一般 cc 0..15）；back 占比高才值得實作靜態拉直，
                  // 且須先驗證靜態預測方向與 branchProfile 實測偏斜一致率。
                  const npBack = (ins.target >>> 0) < (ins.eip >>> 0);
                  sbDecline(npBack ? 'declineCondNoProfileBack' : 'declineCondNoProfileFwd');
                  sbDecline(ins.cc <= -3 ? 'declineCondNoProfileLoop' : ins.cc === -2 ? 'declineCondNoProfileJecxz' : 'declineCondNoProfileCc');
                  if (npBack && ins.cc >= 0) sbDecline('declineCondNoProfileBackCc');
                }
                else if (bpTot < (o.sbCondMin == null ? 16 : o.sbCondMin)) { sbDecline('declineCondLowSamples'); sbDecline(trace.d ? 'declineCondLowSamplesInner' : 'declineCondLowSamplesEntry'); if (sbCtr) (sbCtr._lsSites || (sbCtr._lsSites = new Set())).add(ins.eip >>> 0); }
                else {
                  const sk = Math.max(bp.taken, bp.fall) / bpTot;
                  sbDecline(sk >= 0.8 ? 'declineCondSkew80' : sk >= 0.7 ? 'declineCondSkew70' : sk >= 0.6 ? 'declineCondSkew60' : 'declineCondSkewLow');
                }
              }
              if (!condDone) {
                if (ins.cc === 10 || ins.cc === 11) pfMaterialize(); condEmitZ(ins.cc); emit(op.local_set(TK));
                emit(op.i32_const(ins.target)); emit(op.i32_const(sc.fall)); emit(op.local_get(TK)); emit(op.select);
                emit(op.local_set(CUR));
                emit(op.br(1 + depth));
              }
            }
            return;
          case 'int':
            // 系統呼叫：S[12] = 向量，RES = 返回後的 eip，直接離開 block（br 2：if、loop、block）
            emit(op.i32_const(sc.fall)); emit(op.local_set(RES));
            emit(op.i32_const(S + 48)); emit(op.i32_const(ins.vec)); emit(op.i32_store(0));
            emit(op.br(2 + depth));
            return;
          case 'hlt':
            // hlt 由直譯器執行（它會丟出錯誤）；不能回分派器，否則會在同一個 eip 無限回圈
            escapeEmit(ins, 'end hlt');
            emit(op.i32_const(sc.fall)); emit(op.local_set(RES));
            emit(op.br(2 + depth));
            return;
          default: throw new Error('translate: end ' + sc.end);
        }
      });
      if (sc.end === 'limit') fxFlush();   // §2.327 limit fall/straighten 前物化
      if (sc.end === 'limit' && !tryStraighten(sc.fall, depth, trace)) {
        emit(op.i32_const(sc.fall)); emit(op.local_set(CUR));
        emit(op.br(1 + depth));
      }
      if (selfLoop) emit(op.end);   // 結束自我跳躍的 loop
    };
    const emitBlock = (eip, sc, depth) => {
      emit(op.local_get(CUR)); emit(op.i32_const(eip)); emit(op.i32_eq); emit(op.if_void);
      emitBody(eip, sc, depth, { d: 0, seen: new Set([eip]), budget: 96 });
      emit(op.end);   // 結束 if
    };
    const dispEntries = [...blocks.entries()];
    // §2.289 pgo 功能本體（jitEnable=pgo，預設關 byte-identical）：profile 加權分派
    // layout。權重＝1＋profile hits（o.pgoWeights：factory 由 cpu.hits 入口計數＋宿主
    // cpu.pgoProfile 持久 profile 合併傳入）＋8×複合內 in-edge 數（結構熱度代理）。
    // layout 兩式：線性分派（<=8 區塊）熱區塊前排；二元樹（>8）依累計權重切分取代
    // §2.241 純數量中點，熱區塊深度較淺。guard：profile 只是佈局提示，任何權重下
    // 每個區塊仍以 CUR 全等比對命中、side-exit 完整，正確性不依賴預測；預期比較
    // 成本（Σw·cost/Σw）未改善就不套用（decline）。counters：saved＝每分派預期省下
    // 比較次數×100 累計、layoutTrees/layoutLinear、profileWeight。分支方向與間接
    // 目標分佈 profile 尚未收集（DESIGN.TODO.pgo-layout 部分完成）。
    const pgoOn = jitOn('pgo');
    const pgoCtr = (pgoOn && o.bfsStats)
      ? (o.bfsStats.pgo || (o.bfsStats.pgo = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 })) : null;
    let pgoW = null;   // eip -> weight（pgoOn 才建）
    if (pgoOn) {
      const inE = new Map();
      for (const [be, bsc] of blocks) {
        const bl = bsc.instrs[bsc.instrs.length - 1];
        const edges = bsc.end === 'jcc' ? (bl.cc === -1 ? [bl.target] : [bl.target, bsc.fall])
          : bsc.end === 'call' ? [bl.target] : bsc.end === 'limit' ? [bsc.fall] : [];
        for (const tg of edges) if (blocks.has(tg)) inE.set(tg, (inE.get(tg) || 0) + 1);
      }
      pgoW = new Map();
      for (const [eip] of dispEntries) {
        let w = 1 + 8 * (inE.get(eip) || 0);
        const pw = o.pgoWeights;
        if (pw) { const v = pw instanceof Map ? pw.get(eip) : pw[eip]; if (v > 0) w += v; }
        pgoW.set(eip, w);
      }
      if (pgoCtr) { let tw = 0; for (const w of pgoW.values()) tw += w; pgoCtr.profileWeight = (pgoCtr.profileWeight || 0) + tw; }
    }
    const pgoApply = (baseCost, pgoCost, kind, quietDecline) => {
      // 回傳是否套用 pgo layout（成本改善才套）；counters 在此記
      if (!pgoOn) return false;
      if (!(pgoCost < baseCost - 1e-9)) { if (pgoCtr && !quietDecline) pgoCtr.declineLayout = (pgoCtr.declineLayout || 0) + 1; return false; }
      if (pgoCtr) {
        pgoCtr.saved += Math.round((baseCost - pgoCost) * 100);
        pgoCtr[kind] = (pgoCtr[kind] || 0) + 1;
      }
      return true;
    };
    if (jitOff('lindispatch') || dispEntries.length <= 8) {
      let ents = dispEntries;
      if (pgoOn && dispEntries.length > 1) {
        const cost = (arr) => { let s = 0, tw = 0; arr.forEach(([eip], i) => { const w = pgoW.get(eip); s += w * (i + 1); tw += w; }); return s / tw; };
        const sorted = [...dispEntries].sort((a, b) => pgoW.get(b[0]) - pgoW.get(a[0]));
        if (pgoApply(cost(dispEntries), cost(sorted), 'layoutLinear')) ents = sorted;
      }
      for (const [eip, sc] of ents) emitBlock(eip, sc, 0);
    } else {
      dispEntries.sort((a, b) => (a[0] >>> 0) - (b[0] >>> 0));
      // 加權切分：累計權重最接近一半處切（兩側至少一區塊）；成本＝Σw·(depth+1)/Σw
      const wSplit = (ents) => {
        let tw = 0; for (const [eip] of ents) tw += pgoW.get(eip);
        let acc = 0, best = 1, bestDiff = Infinity;
        for (let i = 1; i < ents.length; i++) {
          acc += pgoW.get(ents[i - 1][0]);
          const diff = Math.abs(tw - 2 * acc);
          if (diff < bestDiff) { bestDiff = diff; best = i; }
        }
        return best;
      };
      const treeCost = (ents, depth, weighted) => {
        if (ents.length === 1) return pgoW.get(ents[0][0]) * (depth + 1);
        const mid = weighted ? wSplit(ents) : ents.length >> 1;
        return treeCost(ents.slice(0, mid), depth + 1, weighted) + treeCost(ents.slice(mid), depth + 1, weighted);
      };
      let weighted = false;
      let hotEnt = null;   // §2.297 pgo tune hot-first：最熱入口先比（1 次比較命中），其餘走加權樹
      if (pgoOn) {
        let tw = 0; for (const [eip] of dispEntries) tw += pgoW.get(eip);
        const treeW = treeCost(dispEntries, 0, true) / tw;
        weighted = pgoApply(treeCost(dispEntries, 0, false) / tw, treeW, 'layoutTrees');
        if (o.pgoHot !== 0) {
          let top = dispEntries[0];
          for (const e of dispEntries) if (pgoW.get(e[0]) > pgoW.get(top[0])) top = e;
          const rest = dispEntries.filter((e) => e !== top);
          // hot 成本：top 1 次；其餘先付 hot 比較 1 次＋加權樹深度（treeCost depth+1 起算含葉比對）
          const hotCost = (pgoW.get(top[0]) + (tw - pgoW.get(top[0])) + treeCost(rest, 0, true)) / tw;
          if (pgoApply(weighted ? treeW : treeCost(dispEntries, 0, false) / tw, hotCost, 'layoutHot', true)) { hotEnt = top; weighted = true; }
        }
      }
      const emitDispatch = (ents, depth) => {
        if (ents.length === 1) { emitBlock(ents[0][0], ents[0][1], depth); return; }
        const mid = weighted ? wSplit(ents) : ents.length >> 1;
        emit(op.local_get(CUR)); emit(op.i32_const(ents[mid][0])); emit(op.i32_lt_u); emit(op.if_void);
        emitDispatch(ents.slice(0, mid), depth + 1);
        emit(op.else);
        emitDispatch(ents.slice(mid), depth + 1);
        emit(op.end);
      };
      if (hotEnt) { emitBlock(hotEnt[0], hotEnt[1], 0); emitDispatch(dispEntries.filter((e) => e !== hotEnt), 0); }
      else emitDispatch(dispEntries, 0);
    }

    // 沒有任何內部區塊符合 CUR：離開
    emit(op.local_get(CUR)); emit(op.local_set(RES));
    emit(op.br(1));
    emit(op.end);   // 結束 loop
    emit(op.end);   // 結束 block

    // ---- 寫回狀態區 ----
    pfMaterialize();
    for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.local_get(i)); emit(op.i32_store(0)); } emit(op.i32_const(S + 4 * 18)); emit(op.local_get(PFL)); emit(op.i32_store(0));
    if (!shared) { emit(op.i32_const(FUEL)); emit(op.local_get(FL)); emit(op.i32_store(0)); }

    // ---- 離開：系統呼叫直接回分派器；其他走返回快取 ----
    emit(op.local_get(RES)); emit(op.local_set(NEXT));
    if (chain) {
      // 系統呼叫、或燃料已用完／被要求停止：直接回分派器（不再往下串接）
      emit(op.i32_const(S + 48)); emit(op.i32_load(0));
      loadFuel(); emit(op.i32_const(1)); emit(op.i32_lt_s); emit(op.i32_or);
      emit(op.if_i32);
      emit(op.local_get(RES));
      emit(op.else);
      dynChain();
      emit(op.end);
    } else {
      emit(op.local_get(RES));
    }
    emit(op.ret);
    lastReexec = !memWrite;
    const bytes = E.buildBlockModule({
      minPages: o.minPages, nLocals: NLOCALS, nLocalsI64: 7, nLocalsF64: 19, body: buf.subarray(0, blen), shared,
      tableMin: chain ? 0 : undefined,   // §2.154 正規化：表最小值不隨編譯時機變，bytes 才可進翻譯快取（實際表長 ≥0 恆成立）
      escape: hasEsc,
      guard: { cacheAddr: o.cacheAddr, protAddr: o.protAddr, pageProt: PP },
    });
    if (tm) tm.emitMs += nowMs() - tEmit0;
    // 量測用（預設關）：name section 把模組函數取名為 blk_<客體進入點>，V8 取樣器才對得回客體位址
    if (o.profileName) {
      const nm = 'blk_' + (entry >>> 0).toString(16);
      const fn = [1, 2, nm.length].concat(Array.from(nm, (c) => c.charCodeAt(0)));   // 1 個函數、索引 2（兩個匯入之後）
      const sec = [4, 0x6e, 0x61, 0x6d, 0x65, 1, fn.length].concat(fn);
      const out = new Uint8Array(bytes.length + 2 + sec.length);
      out.set(bytes, 0); out.set([0, sec.length].concat(sec), bytes.length);
      return out;
    }
    return bytes;
  }

  // §2.154 翻譯快取（AOT 方向第一步）：cpu.translationCache＝同步 {get(key),put(key,ent)}，
  // ent＝{bytes,escRecs,reexec}。key＝雙 32 位元 hash（FNV-1a＋Jenkins）over 版本、進入點、
  // 影響 codegen 的全部選項、複合區塊每條指令的 eip＋原始位元組（binary hash 的區塊級版本：
  // 同 binary 同位址同 bytes 命中；SMC patch／不同 binary 自然 miss）。後端由宿主注入
  // （sampler 檔案目錄；瀏覽器 IndexedDB 需先非同步預載進記憶體 Map 再注入）。
  // codegen 語意變更時必須 bump TCACHE_VERSION，否則舊 bytes 會被誤用。
  const TCACHE_CODEGEN = 52;   // v52 MMX 用獨立暫存器（不再翻譯，交給直譯器）、狀態區 640 位元組；v51 超越函數與堆疊指令 inline；v50 fptan inline；v49 fsin／fcos 改用與直譯器相同的正確捨入；v48 版本併入程式碼指紋、登錄表的 loop 項目全數入鍵；   // v47 返回快取索引混高位元；v46 x87 區段版本；v45 線性搜尋迴圈改寫；v44 v44 §2.466 tcacheKey per-block hash 快取（key 值變更，舊條目不誤用）；v43 §2.406 pgo 間接 guard codegen（jitEnable=pgo＋indirectProfile）；   // v42 §2.379 lazyflags Z 融合 codegen（jitEnable=lazyflags）；v41 §2.327 fxch rename codegen（jitEnable=heuristic）；v40   // v40 §2.314 blocklto MultiSite 成本模型 sites×total<=128（jitEnable=blocklto）；v39 §2.313 blocklto partial defer claim 順序（jitEnable=blocklto）；v38 §2.312 blocklto partial collect root（jitEnable=blocklto）；v37 §2.311 blocklto chain-external side-exit codegen（jitEnable=blocklto）；v36 §2.310 blocklto cycle loop inline＋展開/MultiSite knob codegen（jitEnable=blocklto）；v35 §2.307 blocklto seg mem 放行 codegen（jitEnable=blocklto）；v34 §2.306 blocklto esp-neutral 白名單（x87/str/sse/muldiv 等）codegen（jitEnable=blocklto）；v33 §2.304 blocklto 巢狀 call inline codegen（jitEnable=blocklto）；   // v32 §2.303 blocklto cond multi-exit inline codegen (jitEnable=blocklto); v31 §2.302 blocklto ret-imm inline codegen（jitEnable=blocklto）；   // v30 §2.299 blocklto multi-block chain inline codegen（jitEnable=blocklto）；v29 §2.297 pgo hot-first codegen（jitEnable=pgo）；   // v28 §2.292 PF popcnt codegen（預設路徑＋lazy 物化）；v27 §2.291 blocklto call-ret inline codegen（jitEnable=blocklto）；v26 §2.290 heuristic 形狀評分 fill codegen（jitEnable=heuristic）；v25 §2.289 pgo 加權分派 layout codegen（jitEnable=pgo）；v24 §2.288 regpromo EA CSE codegen（jitEnable=regpromo）；v23 §2.287 superblock 拉直 codegen（jitEnable=superblock）；v22 §2.285 lazyflags PF 延遲物化（jitEnable=lazyflags codegen 變更，骨架期快取不得誤用）；v21 §2.273 gx flags need-gating（jitDisable=gxflags 入 key）；v20 was:   // v20 z-span idiom; v19 was:   // v19：§2.271 byte-xor80 idiom codegen（jitDisable=xoridiom 字串已入 key，A/B 不串味）   // v18：§2.242 inline guard codegen（jitDisable=inlineguard 字串已入 key，A/B 不串味）；v17：§2.241 二元分派樹 codegen（jitDisable=lindispatch 字串已入 key，A/B 不串味）   // v14：§2.240 byte-copy idiom codegen（jitDisable 字串已入 key，copyidiom A/B 不串味）   // v13：§2.215 exact PC64 fiArith/ficom（FPATH=3）gate/body codegen 變更（v12 exact fsqrt；舊條目不誤用）
  // 版本＝手動代號（高 8 位）＋翻譯器三個模組原始碼的雜湊（低 24 位）：產生碼的程式一改，版本就變，
  // 舊條目查不到，預載時也會被刪；不靠人記得改代號。代價是改註解也會讓快取整批重來。
  const TCACHE_VERSION = (() => {
    let h = 0x811c9dc5;
    for (const f of [E.source, X.source, self]) { const t = String(f); for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193); h ^= h >>> 15; }
    return TCACHE_CODEGEN * 0x1000000 + ((h ^ (h >>> 24)) & 0xffffff);
  })();
  // 暖機要靠翻譯快取保住同一份 Module；共享記憶體的模組有上限宣告，給不了 1 頁
  const warmOf = (cpu) => (cpu.modWarm && !cpu.modWarm.dead && !cpu.shared && cpu.translationCache && !cpu.modCacheOff && !cpu.jitRec && !cpu.batchCompile ? cpu.modWarm : null);
  const WARM_DEFER = { jitDefer: 0 }, warmDefer = (cpu, eip, step) => { WARM_DEFER.jitDefer = (cpu.hits.get(eip >>> 0) || 0) + step; return WARM_DEFER; };   // 不建 Error：重試次數多，堆疊追蹤很貴
  function tcacheKey(cpu, entry, blocks, chain) {
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    const mix = (v) => { v = v | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13; };
    const mixStr = (s) => { for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i)); mix(0x2f); };
    mix(TCACHE_VERSION); mix(entry >>> 0); mix(cpu.memBytes); mix(cpu.stateBase); mix(cpu.cacheBase); mix(cpu.protBase);
    if (warmOf(cpu)) mix(0x5741524d);   // 記憶體下限不同，位元組不同
    mix(cpu.pageProt ? 1 : 0); mix(cpu.shared ? 1 : 0); mix(cpu.stackFloor | 0); mix(chain ? 1 : 0);
    mix(cpu.countJitInstr ? 1 : 0); mix(cpu.x87Inline !== false ? 1 : 0); mix(cpu.x87Pc53 !== false ? 1 : 0); mix(cpu.x87Pc64As53 === true ? 1 : 0);
    mixStr(cpu.x87Disable || ''); mixStr(cpu.jitDisable || ''); mixStr(cpu.opt ? cpu.opt.loopKey() : 'noopt');   // §2.192
    if (cpu.jitRec) mixStr('rec:' + cpu.jitRec.key);   // 錄製版與一般版不可共用快取；沒開時 key 不變
    mixStr(cpu.jitEnable || '');   // §2.284 BFS 開關入 key：tune 後 codegen 不同不得串味（骨架期 bytes 相同亦分開）
    mix(cpu.sbMultiMax == null ? 24 : cpu.sbMultiMax);   // §2.295 superblock tune knob 入 key
    mix(cpu.sbMaxDepth == null ? 8 : cpu.sbMaxDepth);   // §2.449 superblock 深度上限預設 8 入 key
    mix(cpu.maxCblocks == null ? MAX_CBLOCKS : cpu.maxCblocks);   // §2.431 collect 上限 knob 入 key（collect 集合不同不得串味）
    mix(cpu.optCapInstr == null ? 512 : cpu.optCapInstr | 0);   // S2.732/736 optimizing instr cap knob in key (default 512)
    mix(cpu.sbCondMin == null ? 16 : cpu.sbCondMin);   // §2.321 熱方向拉直門檻 knob 入 key（profile 內容不入 key：正確性不依賴預測，同 pgoWeights）
    mix(Math.round((cpu.sbCondSkew == null ? 0.9 : cpu.sbCondSkew) * 1000));
    mix(cpu.rpCross === 0 ? 0 : 1);   // §2.296 regpromo 跨指令 EA CSE knob 入 key
    mix(cpu.pgoHot === 0 ? 0 : 1);   // §2.297 pgo hot-first knob 入 key
    mix(cpu.ltoExtBlocks == null ? 8 : cpu.ltoExtBlocks);   // §2.308 blocklto ext budget knob 入 key（collect 集合不同不得串味）
    mix(cpu.ltoExtInstrs == null ? 64 : cpu.ltoExtInstrs);
    mix(cpu.ltoProbeBlocks == null ? 12 : cpu.ltoProbeBlocks);   // §2.309 blocklto probe cap knob 入 key（collect 集合不同不得串味）
    mix(cpu.ltoProbeInstrs == null ? 64 : cpu.ltoProbeInstrs);
    mix(cpu.ltoProbeScan == null ? 160 : cpu.ltoProbeScan);
    mix(cpu.ltoMaxTotal == null ? 64 : cpu.ltoMaxTotal);   // §2.310 blocklto 展開上限 knob 入 key（inline 樹不同不得串味）
    mix(cpu.ltoMaxBlocks == null ? 16 : cpu.ltoMaxBlocks);
    mix(cpu.ltoMaxConds == null ? 5 : cpu.ltoMaxConds);
    mix(cpu.ltoMultiSites == null ? 2 : cpu.ltoMultiSites);
    mix(cpu.ltoMultiMinTotal == null ? 8 : cpu.ltoMultiMinTotal);
    mix(cpu.ltoSideExit === 0 ? 0 : 1);   // §2.311 blocklto side-exit knob 入 key
    mix(cpu.ltoPartialCollect === 0 ? 0 : 1);   // §2.312 blocklto partial collect knob 入 key
    mix(cpu.ltoPartialDefer === 0 ? 0 : 1);   // §2.313 blocklto partial defer knob 入 key
    mix(cpu.ltoMultiCostCap == null ? 128 : cpu.ltoMultiCostCap);   // §2.314 blocklto MultiSite 成本上限 knob 入 key
    mix(cpu.ltoSeedHitsMin || 0);   // §2.319 blocklto seed hits 門檻 knob 入 key（collect 集合不同不得串味）
    mix(cpu.indGuard === 0 ? 0 : 1);   // §2.406 間接 guard knob 入 key
    mix(cpu.indRootMax == null ? 48 : cpu.indRootMax);   // §2.411 indRootMax knob 入 key（collect/inline 集合不同不得串味）
    mix(cpu.indCollectMaxInstr == null ? 64 : cpu.indCollectMaxInstr);   // §2.451 indCollect 預算 knob 入 key（collect 集合不同不得串味）
    mix(cpu.indCollectMaxBlocks == null ? 8 : cpu.indCollectMaxBlocks);   // §2.453 indCollect 區塊上限 knob 入 key（collect 集合不同不得串味）
    mix(cpu.indSmcCollect ? 1 : 0);   // §2.455 indSmcCollect knob 入 key（collect 集合不同不得串味）
    mix(cpu.chainStats ? 1 : 0);   // §2.416 chainStats 計數 emit 入 key
    mix(cpu.cacheEntries || 256);   // §2.418 chainEntries 槽數入 key（cacheBase 已入 key，明寫防串味）
    // §2.406 guard 熱目標選擇入 key：同區塊集合、不同 profile 熱目標 bytes 不同不得串味
    if ((cpu.jitEnable || '').split(',').includes('pgo') && cpu.indirectProfile && cpu.indGuard !== 0)
      for (const sc of blocks.values()) {
        if (sc.end !== 'calli' && sc.end !== 'jmpi') continue;
        const hot = indTop(cpu.indirectProfile, sc.instrs[sc.instrs.length - 1].eip);
        mix(sc.instrs[sc.instrs.length - 1].eip >>> 0); mix(hot ? hot.top : 0);
      }
    // 基本區塊內指令連續：整段 [首 eip, 末 eip+len) 直接 hash guest bytes，
    // 不逐指令 mix（v1 keyMs：Diablo 668ms、Quake 約 1.2s；整段迴圈接近 FNV 微基準速率）
    const mem = cpu.mem8;
    // §2.468 簿記削減：block 迴圈 mix inline 化（免 closure 呼叫）＋stats 本地累加後一次寫回；
    // 算術順序與 mix 完全相同，key 值不變、不 bump TCACHE_VERSION（VM 微測 inline 約 -20%）。
    let keyBytes = 0, keyBlkN = 0, keyHitN = 0, keyMissN = 0;
    const keyScache = !cpu.scanCacheOff && cpu.scanCache ? cpu.scanCache : null, keyTiming = !!cpu.scanTiming; let ent = null;   // §2.551
    for (const [be, sc] of blocks) {
      const ins = sc.instrs, first = ins[0], last = ins[ins.length - 1];
      const a = first.eip >>> 0, b = (last.eip >>> 0) + last.len;
      let v = be | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
      v = a | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
      v = b | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
      v = ins.length | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
      keyBytes += b - a;
      // §2.466 per-block hash：scanCache entry 的 sc 身分＋span 相符才用快取 bh
      // （collect 已整段比對 raw==mem、collect 與 key 間無 guest 執行，bytes 保證相同）；
      // scanCacheOff／未快取（len>4096）／entry 已被清掉走 fallback 現算 bh，兩路徑 key 相同。
      if (keyTiming) keyBlkN++;   // §2.467 key 快取命中 sizing（analysis-only，scanTiming opt-in）
      // §2.551 sc._bh 快路徑：sc 來自 scanCached（命中已整段比對 raw==mem、miss 剛掃完），
      // _bhA/_bhB 與 [a,b) 相符即 bh 對應現行 bytes；scanCacheOff 的 sc 無 _bh 走 fallback。
      // 算術順序與 ent 路徑完全相同，key 值不變、不 bump TCACHE_VERSION。
      if (sc._bhA === a && sc._bhB === b) { if (keyTiming) keyHitN++;
        v = sc._bh1 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
        v = sc._bh2 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13; }
      else if (keyScache && (ent = keyScache.get(be)) && ent.sc === sc && ent.bhA === a && ent.bhB === b) { if (keyTiming) keyHitN++;
        v = ent.bh1 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
        v = ent.bh2 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13; }
      else { if (keyTiming) keyMissN++;
        let bh1 = 0x811c9dc5, bh2 = 0x9e3779b9;
        for (let i = a; i < b; i++) { const bv = mem[i];
          bh1 = Math.imul(bh1 ^ bv, 0x01000193); bh2 = Math.imul(bh2 ^ bv, 0x85ebca6b); bh2 ^= bh2 >>> 13; }
        v = bh1 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
        v = bh2 | 0; h1 = Math.imul(h1 ^ v, 0x01000193); h2 = Math.imul(h2 ^ v, 0x85ebca6b); h2 ^= h2 >>> 13;
      }
    }
    cpu.stats.tcacheKeyBytes = (cpu.stats.tcacheKeyBytes || 0) + keyBytes;
    if (keyTiming) { cpu.stats.keyBlocks = (cpu.stats.keyBlocks || 0) + keyBlkN;
      cpu.stats.keyCacheHit = (cpu.stats.keyCacheHit || 0) + keyHitN;
      cpu.stats.keyCacheMiss = (cpu.stats.keyCacheMiss || 0) + keyMissN; }
    return 'tc' + TCACHE_VERSION + '-' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  // 工廠：給 X86Cpu.jitFactory 用。回傳 wasm 的 blk 函式（一個進入點 = 一個複合區塊）。
  function makeFactory() {
    // §2.560 batch compile（opt-in cpu.batchCompile、預設關＝原路徑 byte-identical）：
    // fresh compile 湊批後 mergeBlockModules（§2.558）合併成單一 Module+Instance，
    // 省每模組固定成本（§2.554/§2.555 sizing 約 0.22ms/份）。湊批期間 throw jitDefer
    // 續直譯（Δ=16，嚴禁 +1 忙迴圈）；flush 觸發：批滿 64／bytes>=512KB／重試時
    // 佇列>=8 或該 entry 已等>=4 次（尾端防餓死）。tcache hit 的 cachedMod 不走合併；
    // 合併模組不寫 tcPutEnt.mod（exports 是 blk_i、cachedMod 路徑取 blk 會拿錯）。
    function makeEnv(cpu, chain) {
      const env = { mem: cpu.memory };
      if (chain) env.tbl = cpu.table;
      // 直譯器逃脫：執行 eip 那一條指令（與直譯器完全相同的語意），回傳下一個 eip；必須等於順序的下一條（fall）。
      // cpu.escFault 記下出錯的 eip：若直譯器丟出例外（例如客體錯誤），執行迴圈用它當精確的出錯位置。
      env.fault = (addr, need) => { if (need === -2) return X.X87.mathMirror(cpu.S, addr & 7, addr >>> 8, (addr >> 3) & 3, (addr >> 5) & 7); if (need === -1) return X.X87.trigMirror(cpu.S, addr & 7, (addr & 0x20) !== 0, (addr >> 3) & 3, (addr & 0x40) !== 0); cpu.jitFault = { addr: addr >>> 0, need: need | 0 }; return 0; };   // 守衛失敗的精確位址（見 mapError）
      env.esc = (eip, fall) => {
        cpu.escFault = eip >>> 0;
        const rec = cpu.escInfo && cpu.escInfo.get(eip >>> 0);
        if (rec) rec.hits++;
        // §2.148 gate fallback 原因分桶（cpu.gateDiag 才開，預設零成本）。
        // §2.152 加實值：mirror valid（S[67]）、例外遮罩、mem 運算元 exp（m64 exp11／m32 exp8，
        // 含 denormal 判定）——fld64 gate 不查 PC/RC，舊 cw 分桶會誤標 floor/ceil helper 的 fld。
        if (cpu.gateDiag && rec && rec.reason === 'x87 inline gate fallback') {
          const gw = cpu.stats.gateWhy || (cpu.stats.gateWhy = {});
          cpu.fpuMirrorIn();
          const f = cpu.fpu, top = (f.sw >> 11) & 7;
          const ea0 = eip >>> 0, b0 = cpu.mem8[ea0], modrm = cpu.mem8[ea0 + 1];
          const reg = (modrm >> 3) & 7, mod = modrm >> 6, rm = modrm & 7;
          const sti = mod === 3 ? rm : 0;
          const phys = [top, (top + sti) & 7];
          // mem 運算元 EA 解碼（常見 modrm/SIB 形狀；解不出就 exp=null）
          let exp = null, denorm = false;
          if (mod !== 3) {
            let addr = null, p = ea0 + 2;
            const disp = (n) => { let v = 0; for (let k = n - 1; k >= 0; k--) v = (v << 8) | cpu.mem8[p + k]; p += n; return n === 1 ? (v << 24) >> 24 : v | 0; };
            if (rm === 4) {
              const sib = cpu.mem8[p++], scale = sib >> 6, index = (sib >> 3) & 7, base = sib & 7;
              addr = 0;
              if (!(base === 5 && mod === 0)) addr += cpu.S[base] | 0;
              if (index !== 4) addr += (cpu.S[index] | 0) << scale;
              if (mod === 1) addr += disp(1); else if (mod === 2 || base === 5) addr += disp(4);
            } else if (rm === 5 && mod === 0) addr = disp(4);
            else { addr = cpu.S[rm] | 0; if (mod === 1) addr += disp(1); else if (mod === 2) addr += disp(4); }
            addr = addr >>> 0;
            const dv = cpu.dv;
            if (b0 === 0xdc || (b0 === 0xdd && reg <= 3)) {   // m64 load 形狀
              const hi = dv.getUint32(addr + 4, true), lo = dv.getUint32(addr, true);
              exp = (hi >> 20) & 0x7ff;
              denorm = exp === 0 && ((hi & 0xfffff) !== 0 || lo !== 0);
            } else if (b0 === 0xd8 || (b0 === 0xd9 && reg === 0)) {   // m32 load 形狀
              const bits = dv.getUint32(addr, true);
              exp = (bits >> 23) & 0xff;
              denorm = exp === 0 && (bits & 0x7fffff) !== 0;
            }
          }
          let why = 'other';
          if (cpu.S[67] !== 1) why = 'mirrorInvalid';
          else if ((f.cw & 0x3f) !== 0x3f) why = 'excMask';
          else if (exp === 0x7ff || exp === 0xff) why = 'expInfNan';
          else if (denorm) why = 'denormal';
          else if (((f.tw >> (2 * top)) & 3) === 3) why = 'tagEmptyTop';
          else if (cpu.S[68 + 2 * top] < 0 && !((cpu.S[100] >> top) & 1)) why = 'mantNegNoMask';
          else if (((f.cw >> 8) & 3) === 1) why = 'cwPC1';
          else if ((f.cw & 0xc00) !== 0) why = 'cwRC';
          gw[why] = (gw[why] || 0) + 1;
          const kk = why + '@cw=' + f.cw.toString(16) + ' ' + b0.toString(16) + '/' + reg +
            ' mir=' + cpu.S[67] + ' topMant=' + cpu.S[68 + 2 * top] + ' mask=' + cpu.S[100].toString(16) +
            (exp !== null ? ' exp=' + exp : '');
          gw[kk] = (gw[kk] || 0) + 1;
        }
        if (cpu.jitRec) cpu.jitRec.esc = true;   // 錄製時分辨「區塊裡逃回直譯的一條」與「整段直譯」
        const nx = cpu.step(eip >>> 0) >>> 0;
        cpu.escFault = undefined;
        if (nx !== (fall >>> 0)) throw new Error('escape: next eip ' + nx.toString(16) + ' != fall ' + (fall >>> 0).toString(16));
        cpu.stats.escape = (cpu.stats.escape || 0) + 1;
        return nx;
      };
      return env;
    }
    // fn metadata（reexec/SMC ranges+hash/coverPages/tier/patternDiag）：佇列時就算好，
    // flush 時才算會把 SMC 後的新 bytes hash 蓋在舊 fn 上、validate 誤放行。
    function computeMeta(cpu, eip, blocks, bytes, tier, reexec) {
      const meta = {};
      meta.reexec = reexec;   // 區塊沒有非堆疊的記憶體寫入：越界時可以在直譯器重跑（精確 eip／si_addr）
      // SMC 驗證資料：複合區塊涵蓋的指令位元組區間（合併相鄰）＋ FNV-1a，
      // 分派器入口重算比對（x86_subset validateBlock，HANDOFF 2.133）。
      { const ranges = [];
        // §2.159：涵蓋 SMC 頁的區塊（生成 blitter）驗證全部指令區間——patch 可能改
        // 非分支指令的 imm（寬度/位址），分支-only 驗證會漏；且不發佈串接（見下）。
        const smcCover = !!(cpu.smcPages && cpu.smcPages.size && Array.from(blocks.values()).some((sc) => sc.instrs.some((ins) => cpu.smcPages.has((ins.eip >>> 0) >>> 12))));
        if (smcCover) {
          for (const sc of blocks.values()) {
            const first = sc.instrs[0], last = sc.instrs[sc.instrs.length - 1];
            ranges.push([first.eip >>> 0, (last.eip >>> 0) + last.len]);
          }
          meta.smcFull = true;
          cpu.stats.smcJitCompiles = (cpu.stats.smcJitCompiles || 0) + 1;
        } else
        // 只驗證分支指令（jmp/jcc/call 的 rel 運算元是 SMC patch 的典型目標，
        // Storm 生成 blitter patch 的正是 jmp rel32）＋每區塊首指令；
        // 全區間 hash 在熱區塊入口太貴（guiFrames 61->19 實測）。
        for (const sc of blocks.values()) sc.instrs.forEach((ins, idx) => {
          if (idx !== 0 && ins.op !== 'jcc' && ins.op !== 'call') return;
          ranges.push([ins.eip >>> 0, (ins.eip >>> 0) + ins.len]);
        });
        // §2.146：複合區塊涵蓋的所有指令頁（SMC 局部 evict 用；smcRanges 只含分支/首指令，不足以判斷相交）
        { const cp = new Set(); for (const sc of blocks.values()) for (const ins of sc.instrs) cp.add((ins.eip >>> 0) >>> 12); meta.coverPages = cp; }
        // §2.253：ranges 排序合併相鄰/重疊（同區塊分支指令常相鄰），validate 迴圈次數與 word 讀取都變長段；
        // hash 改 word-wise（與 x86_subset validateBlock 同步，cpu.validateWord 旗標；WINE_VALIDATE_BYTE=1 回舊逐 byte）。
        // 合併只改區間表示、不改覆蓋 byte 集合；smcHash 不入 tcache（每次載入重算），免 TCACHE bump。
        ranges.sort((x, y) => x[0] - y[0]);
        const merged = [];
        for (const r of ranges) { const last = merged[merged.length - 1];
          if (last && r[0] <= last[1]) { if (r[1] > last[1]) last[1] = r[1]; } else merged.push([r[0], r[1]]); }
        ranges.length = 0; for (const r of merged) ranges.push(r);
        let h = 0x811c9dc5; const mem = cpu.mem8;
        if (cpu.validateWord !== false) { const dv = cpu.dv;
          for (const [a, b] of ranges) { let i = a;
            for (; i + 4 <= b; i += 4) { h ^= dv.getUint32(i, true); h = Math.imul(h, 0x01000193); }
            for (; i < b; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); } }
        } else
        for (const [a, b] of ranges) for (let i = a; i < b; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); }
        // §2.155：ranges 攤平成 Int32Array（validate 熱路徑免 iterator/解構，微基準 0.226->0.183 秒/284k 次）；
        // smcBytes 預算讓 validate 的 stats 只加一次。hash 語意不變（同一 FNV-1a 逐位元組）。
        const flat = new Int32Array(ranges.length * 2); let sb = 0;
        ranges.forEach(([a, b], i) => { flat[i * 2] = a; flat[i * 2 + 1] = b; sb += b - a; });
        meta.smcRanges = flat; meta.smcHash = h >>> 0; meta.smcBytes = sb; meta.entryEip = eip >>> 0; }
      meta.wasmBytes = bytes.length;
      // §2.737 複合涵蓋的 guest 位元組（區塊 span 合計，含跨 entry 重疊）：
      // wasmBytes/guestBytes＝膨脹倍率，累計 compiledGuestBytes 與程式總量比
      // 可看出重疊/重編程度（x86_subset stats）。
      meta.guestBytes = 0;
      for (const sc of blocks.values()) meta.guestBytes += (sc.instrs[sc.instrs.length - 1].eip >>> 0) + sc.instrs[sc.instrs.length - 1].len - (sc.instrs[0].eip >>> 0);
      meta.nblocks = blocks.size;
      { let ni = 0; for (const sc of blocks.values()) ni += sc.instrs.length; meta.ninstr = ni; }
      // §2.154 pattern 量測（cpu.patternDiag 才開）：記錄複合區塊指令序列（op/kind/alu 正規化），
      // sampler 以進入點 jit 次數加權算 n-gram 頻率（macro/inline 與 idiom 抽取的依據）。
      if (cpu.patternDiag) {
        if (!cpu.blockPatterns) cpu.blockPatterns = new Map();
        const seq = [];
        for (const sc of blocks.values()) for (const ins of sc.instrs)
          seq.push(ins.op + (ins.k ? '.' + ins.k : '') + (ins.alu ? ':' + ins.alu : ''));
        cpu.blockPatterns.set(eip >>> 0, { seq, ninstr: meta.ninstr, nblocks: blocks.size, wasmBytes: bytes.length });
      }
      // §2.159：SMC 區塊不發佈串接/返回快取——dynChain call_indirect 不經分派器，
      // 會繞過入口全位元組驗證；未發佈時進 SMC 區塊必回分派器 validateBlock。
      if (tier) {
        meta.tier = tier;
        if (tier === 'baseline') { meta.tierBaseline = true; meta.tierUntil = cpu.deferThreshold || 500; }
        if (!cpu.stats.jitBfs) cpu.stats.jitBfs = {};
        const c = cpu.stats.jitBfs.tiered || (cpu.stats.jitBfs.tiered = { composites: 0, blocks: 0, instrs: 0, hit: 0, decline: 0, saved: 0 });
        if (tier === 'baseline') { c.baseline = (c.baseline || 0) + 1; c.baselineBytes = (c.baselineBytes || 0) + bytes.length; c.saved++; }
        else { c.optimizing = (c.optimizing || 0) + 1; c.optimizingBytes = (c.optimizingBytes || 0) + bytes.length; const oh = c.optHist || (c.optHist = {}); const ob = bytes.length < 16384 ? '<16K' : bytes.length < 65536 ? '16-64K' : bytes.length < 262144 ? '64-256K' : bytes.length < 1048576 ? '256K-1M' : '>=1M'; const oe = oh[ob] || (oh[ob] = { n: 0, bytes: 0, instrs: 0 }); oe.n++; oe.bytes += bytes.length; oe.instrs += meta.ninstr || 0; if (bytes.length > (c.optMaxBytes || 0)) { c.optMaxBytes = bytes.length; c.optMaxInstrs = meta.ninstr || 0; c.optMaxBlocks = blocks.size; } } // S2.730 opt size hist (stats only)
      }
      // §2.286 baseline 不發佈串接（分派器要計 hits 觸發升級）；optimizing 照常發佈覆蓋同 slot。
      return meta;
    }
    function applyMeta(cpu, eip, fn, meta, chain) {
      Object.assign(fn, meta);
      if (chain && !fn.smcFull && meta.tier !== 'baseline') cpu.setSlot(eip, fn);   // 發佈到串接表與返回快取（§2.159/§2.286）
      return fn;
    }
    function batchHashOk(cpu, meta) {
      let h = 0x811c9dc5; const mem = cpu.mem8, rg = meta.smcRanges;
      if (cpu.validateWord !== false) { const dv = cpu.dv;
        for (let ri = 0; ri < rg.length; ri += 2) { let i = rg[ri]; const bb = rg[ri + 1];
          for (; i + 4 <= bb; i += 4) { h ^= dv.getUint32(i, true); h = Math.imul(h, 0x01000193); }
          for (; i < bb; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); } }
      } else
      for (let ri = 0; ri < rg.length; ri += 2) { const bb = rg[ri + 1]; for (let i = rg[ri]; i < bb; i++) { h ^= mem[i]; h = Math.imul(h, 0x01000193); } }
      return (h >>> 0) === meta.smcHash;
    }
    function flushBatch(cpu, ownEip) {
      const q = cpu._batchQ, out = new Map();
      if (!q || !q.size) return out;
      const entries = Array.from(q.values()); q.clear(); cpu._batchBytes = 0;
      const live = [];
      for (const ent of entries) {
        let drop = !batchHashOk(cpu, ent.meta);
        if (!drop && cpu.smcPages && cpu.smcPages.size)
          for (const pg of ent.meta.coverPages) if (cpu.smcPages.has(pg)) { drop = true; break; }
        if (drop) cpu.stats.batchDropped = (cpu.stats.batchDropped || 0) + 1;
        else live.push(ent);
      }
      if (!live.length) return out;
      if (cpu.blocks && cpu.blocks.size >= (cpu.maxCompiled || 16384)) cpu.evictCapacity();   // 和單段路徑一樣只淘汰最舊的，不整個清空
      const cp = cpu.stats.compileParts || (cpu.stats.compileParts = { genMs: 0, modMs: 0, instMs: 0, bytes: 0, cblocks: 0, collectMs: 0, setupMs: 0, liveMs: 0, emitMs: 0 });
      const publish = (ent, fn) => {
        applyMeta(cpu, ent.eip, fn, ent.meta, ent.chain);
        if (cpu.blocks) cpu.blocks.set(ent.eip, fn);
        out.set(ent.eip, fn);
        if (ent.eip !== ownEip) {   // own 由 tryCompile 計數（compileCount 本次已加、compiled 回傳後加）
          cpu.stats.compiled++;
          cpu.stats.compiledBytes = (cpu.stats.compiledBytes || 0) + (ent.meta.wasmBytes || 0);   // §2.737 與 tryCompile 同口徑
          cpu.stats.compiledGuestBytes = (cpu.stats.compiledGuestBytes || 0) + (ent.meta.guestBytes || 0);
          if (cpu.compileCount) cpu.compileCount.set(ent.eip, (cpu.compileCount.get(ent.eip) || 0) + 1);
        }
      };
      let fns = null; const tf0 = nowMs();
      try {
        const merged = E.mergeBlockModules(live.map((e) => e.bytes));
        const mod = new WebAssembly.Module(merged); const t2 = nowMs();
        const inst = new WebAssembly.Instance(mod, { env: makeEnv(cpu, live[0].chain) });
        cp.modMs += t2 - tf0; cp.instMs += nowMs() - t2;
        cpu.stats.batchFlushes = (cpu.stats.batchFlushes || 0) + 1;
        cpu.stats.batchMerged = (cpu.stats.batchMerged || 0) + live.length;
        fns = live.map((e, i) => inst.exports['blk' + i]);
      } catch (_) { fns = null; }
      if (fns) { live.forEach((ent, i) => publish(ent, fns[i])); return out; }
      // merge 失敗（header 不一致等）逐一 fallback 現行路徑；own 最後、失敗照丟給 tryCompile 黑名單
      cpu.stats.batchFallback = (cpu.stats.batchFallback || 0) + 1;
      const ordered = live.filter((e) => e.eip !== ownEip).concat(live.filter((e) => e.eip === ownEip));
      for (const ent of ordered) {
        try {
          const ts0 = nowMs();
          const mod = new WebAssembly.Module(ent.bytes); const t2 = nowMs();
          const inst = new WebAssembly.Instance(mod, { env: makeEnv(cpu, ent.chain) });
          cp.modMs += t2 - ts0; cp.instMs += nowMs() - t2;
          publish(ent, inst.exports.blk);
        } catch (e) {
          if (ent.eip === ownEip) throw e;
          cpu.stats.batchFallbackFail = (cpu.stats.batchFallbackFail || 0) + 1;
        }
      }
      return out;
    }
    return function (cpu, eip) {
      const t0 = nowMs();
      // §2.560 已佇列 entry 重試：達 flush 條件整批發佈並回自己 fn；未達續 defer；
      // 自己被 SMC/hash 丟棄則 noBatch 單獨編譯，保證進度不餓死。
      let noBatch = false;
      if (cpu.batchCompile && cpu._batchQ && cpu._batchQ.has(eip >>> 0)) {
        const ent = cpu._batchQ.get(eip >>> 0); ent.retries++;
        if (cpu._batchQ.size >= (cpu.batchMinFlush || 8) || ent.retries >= (cpu.batchMaxRetries || 4)) {
          const m = flushBatch(cpu, eip >>> 0);
          if (m.has(eip >>> 0)) return m.get(eip >>> 0);
          noBatch = true;
        } else {
          const e = new Error('jit batch defer'); e.jitDefer = (cpu.hits.get(eip >>> 0) || 0) + (cpu.batchDeferDelta || 16); throw e;
        }
      }
      // 背景暖機（wine-native/mod_warm.js，cpu.modWarm 有設才走）：大模組先交給背景執行緒叫引擎編好，這裡回「延後」，
      // 主執行緒繼續直譯或用小模組；暖好或等太久才往下走，那時從翻譯快取拿同一份 Module。
      const mw = warmOf(cpu), ww = mw && cpu._warmWait ? cpu._warmWait.get(eip >>> 0) : undefined;
      if (ww !== undefined) {
        if (ww.ticket === 0) ww.ticket = mw.start(ww.mod, ww.bytes);
        const dt = nowMs() - ww.t0, ok = mw.ready(ww.ticket); if (!ok && dt < mw.maxWait) { ww.step = dt - ww.last < 1 ? Math.min(ww.step * 2, 16) : 2; ww.last = dt; throw warmDefer(cpu, eip, ww.step); }   // 一格只跑一兩次的區塊下一次就要問到（最少 2：延後後 continue 自己會加一次）；很熱的才拉開
        cpu._warmWait.delete(eip >>> 0); ww.late = !ok; mw.done(dt, !ok);
      } else if (mw && cpu._warmWait && cpu._warmWait.size) {   // 等待中的大區塊裡的指令正在被直譯：不要各自翻一份，等整塊好
        const now = nowMs(); for (const [k, p] of cpu._warmWait) { if (now - p.t0 > 4 * mw.maxWait) cpu._warmWait.delete(k); else if (p.cover.has(eip >>> 0)) throw warmDefer(cpu, eip, 16); }
      }
      let blocks = collect(cpu, eip);
      // §2.275 自適應門檻：複合指令數大的區塊編譯費高（WinQuake 平均約 70KB/條 vs Diablo 約 12KB/條），
      // hits 未到 deferThreshold 先延後（throw jitDefer，tryCompile 不黑名單）；小區塊照 threshold 50 編。
      // §2.286 tiered 功能本體（jitEnable=tiered，預設關＝§2.275 原行為）：大複合 hits 未到
      // deferThreshold 不再純直譯延後，先編 baseline＝capped composite 小模組（collect
      // BFS 前綴、指令預算 deferInstr/8；只編 entry block 會讓每個後繼各自成為入口重複
      // 編譯，q348b0 實測 compiled 974→3077、bytes 27→67MB，故加預算），先離開直譯器；
      // 未涵蓋後繼出口回分派器各自驗證/解碼。分派器計
      // baseline 入口 hits（x86_subset），到 deferThreshold 刪 baseline 重編 optimizing＝
      // 完整複合區塊換表。baseline 不發佈 chain/return cache（同 SMC 理由：串接繞過分派
      // 計數永不升級）。tcache key 含區塊集合，baseline（1 block）與 optimizing（全複合）
      // 自然分 key、bytes 語意未變，不 bump TCACHE_VERSION。
      let tier = null;
      if (cpu.deferInstr) {
        let ni = 0; for (const sc of blocks.values()) ni += sc.instrs.length;
        if (ni >= cpu.deferInstr) {
          const tieredOn = (cpu.jitEnable || '').split(',').includes('tiered');
          if ((cpu.hits.get(eip) || 0) < (cpu.deferThreshold || 500)) {
            if (!tieredOn) {
              const e = new Error('jit defer large composite'); e.jitDefer = cpu.deferThreshold || 500; e.jitDeferInstr = ni; throw e;
            }
            tier = 'baseline';
            const cap = Math.max(24, cpu.deferInstr >> (cpu.tierCapShift == null ? 3 : cpu.tierCapShift));   // §2.293 tune knob（sampler SAMPLER_TIER_CAP_SHIFT，預設 3＝原行為）
            const capped = new Map(); let cum = 0;
            for (const [be, sc] of blocks) {
              if (capped.size && cum >= cap) break;
              capped.set(be, sc); cum += sc.instrs.length;
            }
            capped.extWhy = blocks.extWhy ? new Map(blocks.extWhy) : null;
            if (capped.extWhy) for (const be of blocks.keys()) if (!capped.has(be)) capped.extWhy.set(be, 'CapTier');
            blocks = capped;
          } else if (tieredOn) {
            tier = 'optimizing';
            // S2.732 optCapInstr (S2.736 default 512, explicit 0=off): r731 optHist showed
            // 91/233 optimizing composites >256K bytes = 77.7% of output, bytes/instr grows
            // superlinearly; truncate collect BFS prefix to cap instr (baseline capped shape,
            // much larger budget), uncovered successors dispatch/compile on their own, chain
            // still published. extWhy CapOpt; stats optCapTrunc/optCapDroppedInstr.
            const ocap = cpu.optCapInstr == null ? 512 : cpu.optCapInstr | 0;   // S2.736 default 512 (WinQuake busy -3~6%/optBytes -18~20% r732-733, cap768 worse r734, Diablo neutral r735); explicit 0=off
            if (ocap > 0 && ni > ocap) {
              const capped = new Map(); let cum = 0;
              for (const [be, sc] of blocks) {
                if (capped.size && cum >= ocap) break;
                capped.set(be, sc); cum += sc.instrs.length;
              }
              capped.extWhy = blocks.extWhy ? new Map(blocks.extWhy) : null;
              if (capped.extWhy) for (const be of blocks.keys()) if (!capped.has(be)) capped.extWhy.set(be, 'CapOpt');
              if (cpu.stats) { cpu.stats.optCapTrunc = (cpu.stats.optCapTrunc || 0) + 1; cpu.stats.optCapDroppedInstr = (cpu.stats.optCapDroppedInstr || 0) + (ni - cum); cpu.stats.optCapKeptInstr = (cpu.stats.optCapKeptInstr || 0) + cum; }
              blocks = capped;
            }
          }
        }
      }
      const tCollect = nowMs();
      const tm = { setupMs: 0, liveMs: 0, emitMs: 0 };
      const chain = !!cpu.table;
      let escRecs = [];
      // §2.154 翻譯快取查詢：命中跳過 translate（emit 是 compileMs 大項）；collect 仍要跑（key 需要區塊集合）。
      // 快取任何錯誤都當 miss，正確性不依賴快取。modMs（V8 編 wasm bytes）命中後仍在。
      let bytes = null, cachedReexec = null, cachedMod = null, tcHitEnt = null, tcPutEnt = null;   // §2.460 modMs：tcache ent.mod 預編 Module
      const tc = cpu.translationCache || null;
      let tcKey = null; const tcT0 = tc ? nowMs() : 0; let tcMs = 0;
      if (tc) {
        try {
          tcKey = tcacheKey(cpu, eip, blocks, chain);
          cpu.stats.tcacheKeyMs = (cpu.stats.tcacheKeyMs || 0) + (nowMs() - tcT0);
          const hit = tc.get(tcKey);
          const released = !!hit && !hit.bytes && hit.size > 0 && !cpu.modCacheOff && hit.mod instanceof WebAssembly.Module;   // bytes 已放掉，只剩編好的 Module
          if (hit && (released || (hit.bytes && hit.bytes.length))) {
            bytes = released ? { length: hit.size } : hit.bytes instanceof Uint8Array ? hit.bytes : new Uint8Array(hit.bytes);   // released 時下游只讀 length
            escRecs = hit.escRecs || []; cachedReexec = !!hit.reexec;
            tcHitEnt = hit;
            if (!cpu.modCacheOff && hit.mod instanceof WebAssembly.Module) cachedMod = hit.mod;   // §2.460 背景預編命中，跳過同步 Module
            cpu.stats.tcacheHits = (cpu.stats.tcacheHits || 0) + 1;
            cpu.stats.tcacheHitBytes = (cpu.stats.tcacheHitBytes || 0) + bytes.length;
          } else cpu.stats.tcacheMisses = (cpu.stats.tcacheMisses || 0) + 1;
        } catch (_) { bytes = null; }
        tcMs += nowMs() - tcT0;
      }
      if (!bytes) {
        if (cpu.jitEnable && !cpu.stats.jitBfs) cpu.stats.jitBfs = {};
        bytes = translate(blocks, eip, {
          stateAddr: cpu.stateBase, minPages: mw ? 1 : cpu.memBytes / 65536,   // 暖機的執行緒只給 1 頁記憶體
          cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt,
          shared: cpu.shared, stackFloor: cpu.stackFloor,
          chain, tableLength: () => (chain ? cpu.table.length : 0),
          escRecs, recMark: !!cpu.jitRec, profileName: !!cpu.jitNames, countInstr: !!cpu.countJitInstr, timing: tm, x87Inline: cpu.x87Inline !== false, x87Pc53: cpu.x87Pc53 !== false, x87Pc64As53: cpu.x87Pc64As53 === true, x87Disable: cpu.x87Disable || '', jitDisable: cpu.jitDisable || '', opt: cpu.opt || null, jitEnable: cpu.jitEnable || '', sbMultiMax: cpu.sbMultiMax, sbMaxDepth: cpu.sbMaxDepth, rpCross: cpu.rpCross, pgoHot: cpu.pgoHot, ltoMaxTotal: cpu.ltoMaxTotal, ltoMaxBlocks: cpu.ltoMaxBlocks, ltoMaxConds: cpu.ltoMaxConds, ltoMultiSites: cpu.ltoMultiSites, ltoMultiMinTotal: cpu.ltoMultiMinTotal, ltoSideExit: cpu.ltoSideExit, ltoPartialCollect: cpu.ltoPartialCollect, ltoPartialDefer: cpu.ltoPartialDefer, ltoMultiCostCap: cpu.ltoMultiCostCap, bfsStats: cpu.stats.jitBfs || null, stats: cpu.stats,
          // §2.289 pgo profile：入口 hits（編譯前計數）＋宿主持久 profile（cpu.pgoProfile
          // Map eip->weight，可由前一跑/前一 session 帶入）；只影響 layout，tcache 命中
          // 沿用舊 layout 仍正確（guard 見 translate pgo 段）。
          pgoWeights: (() => {
            if (!(cpu.jitEnable || '').split(',').includes('pgo')) return null;
            const m = new Map();
            for (const be of blocks.keys()) {
              const w = (cpu.hits.get(be) || 0) + ((cpu.pgoProfile && cpu.pgoProfile.get(be)) || 0);
              if (w > 0) m.set(be, w);
            }
            return m;
          })(),
          // §2.321 分支方向 profile（§2.320 cpu.branchProfile Map eip->{taken,fall}）：
          // 只在 superblock 開時傳入供熱方向拉直；無 profile 時行為不變。
          branchProfile: (cpu.jitEnable || '').split(',').includes('superblock') ? (cpu.branchProfile || null) : null,
          // §2.404 間接目標 profile（§2.401 cpu.indirectProfile）：只在 pgo 開時傳入
          // 供 guard sizing 計數；profile 內容不入 tcache key、正確性不依賴預測。
          indirectProfile: (cpu.jitEnable || '').split(',').includes('pgo') ? (cpu.indirectProfile || null) : null,
          // §2.405 hotOut 目標 sizing 掃描入口（analysis-only，pgo 開才傳）
          indTarget: (cpu.jitEnable || '').split(',').includes('pgo') && cpu.indirectProfile
            ? { scan: (a) => X.scanBlock((x) => cpu.decodeAt(x), a), hits: cpu.hits,
                accel: cpu.accel ? cpu.accel.map : null, smc: cpu.smcPages || null } : null,
          sbCondMin: cpu.sbCondMin, sbCondSkew: cpu.sbCondSkew, indGuard: cpu.indGuard, indRootMax: cpu.indRootMax, chainStats: !!cpu.chainStats, chainMask: (cpu.cacheEntries || 256) - 1 });   // §2.418
        if (cpu.jitRec) bytes = cpu.jitRec.instrument(bytes);
        if (tc && tcKey) { const tp0 = nowMs(); try { tcPutEnt = { bytes, escRecs, reexec: lastReexec, entry: eip >>> 0, tier: tier || '' }; tc.put(tcKey, tcPutEnt);
          // §2.737 tcache_store.put 把欄位複製進內部 rec，之後 tcPutEnt.mod=mod
          // 只寫到副本、rec.mod 永遠 null，下次命中（flush/淘汰後重編）必同步
          // new WebAssembly.Module。取回 rec 本體再掛 mod（get 順帶 touch LRU）。
          const rec = tc.get && tc.get(tcKey); if (rec && rec.bytes) tcPutEnt = rec;
        } catch (_) { /* 快取寫入失敗不影響執行 */ } tcMs += nowMs() - tp0; }
      }
      if (tc) cpu.stats.tcacheMs = (cpu.stats.tcacheMs || 0) + tcMs;
      // 逃脫登記（黑名單）：同一個 eip 只登記一次；命中次數在執行時累加（見 env.esc）
      if (!cpu.escInfo) cpu.escInfo = new Map();
      for (const r of escRecs) if (!cpu.escInfo.has(r.eip)) cpu.escInfo.set(r.eip, { eip: r.eip, desc: r.desc, reason: r.reason, hits: 0 });
      // §2.560 湊批：fresh compile（無 cachedMod）先入佇列，批滿立即 flush 回自己 fn，
      // 未滿 throw jitDefer 續直譯。gen/collect 成本佇列時計，mod/inst 成本 flush 時計。
      if (cpu.batchCompile && !noBatch && !cachedMod) {
        if (!cpu._batchQ) { cpu._batchQ = new Map(); cpu._batchBytes = 0; }
        const meta = computeMeta(cpu, eip, blocks, bytes, tier, cachedReexec !== null ? cachedReexec : lastReexec);
        cpu._batchQ.set(eip >>> 0, { eip: eip >>> 0, bytes, meta, chain, retries: 0 });
        cpu._batchBytes += bytes.length;
        const cpq = cpu.stats.compileParts || (cpu.stats.compileParts = { genMs: 0, modMs: 0, instMs: 0, bytes: 0, cblocks: 0, collectMs: 0, setupMs: 0, liveMs: 0, emitMs: 0 });
        cpq.genMs += nowMs() - t0; cpq.bytes += bytes.length; cpq.cblocks += blocks.size;
        cpq.collectMs += tCollect - t0; cpq.setupMs += tm.setupMs; cpq.liveMs += tm.liveMs; cpq.emitMs += tm.emitMs;
        cpu.stats.batchQueued = (cpu.stats.batchQueued || 0) + 1;
        if (cpu._batchQ.size >= (cpu.batchSize || 64) || cpu._batchBytes >= (cpu.batchBytesMax || 524288)) {
          const m = flushBatch(cpu, eip >>> 0);
          if (m.has(eip >>> 0)) return m.get(eip >>> 0);
          // 自己被丟棄（collect 期間 bytes 已變）：落回下方單獨編譯路徑
        } else {
          const e = new Error('jit batch defer'); e.jitDefer = (cpu.hits.get(eip >>> 0) || 0) + (cpu.batchDeferDelta || 16); throw e;
        }
      }
      const t1 = nowMs();
      const mod = cachedMod || new WebAssembly.Module(bytes);   // §2.460
      if (cachedMod) cpu.stats.modCacheHits = (cpu.stats.modCacheHits || 0) + 1;
      else {
        if (tcHitEnt && !cpu.modCacheOff) cpu.stats.modCacheMisses = (cpu.stats.modCacheMisses || 0) + 1;
        if (!cpu.modCacheOff) { try { if (tcHitEnt) tcHitEnt.mod = mod; if (tcPutEnt) tcPutEnt.mod = mod; if (tc && tc.release) { tc.release(tcHitEnt); tc.release(tcPutEnt); } } catch (_) {} }
      }
      const t2 = nowMs();
      if (mw && !(ww && ww.late) && bytes.length >= mw.min && (tcHitEnt || tcPutEnt) && !mw.seen(mod)) {
        const cover = new Set(); for (const sc of blocks.values()) for (const ins of sc.instrs) cover.add(ins.eip >>> 0);
        (cpu._warmWait || (cpu._warmWait = new Map())).set(eip >>> 0, { ticket: mw.start(mod, bytes.length), mod, bytes: bytes.length, t0: t2, cover, last: 0, step: 2 });
        if (!mw.dead) throw warmDefer(cpu, eip, 2); cpu._warmWait.delete(eip >>> 0);
      }
      // mod bytes dedup sizing (analysis-only, opt-in cpu.modDedupStats Map, default off = zero change):
      // hash fresh Module bytes (cachedMod skips excluded) after t2 so modMs stays unpolluted.
      if (!cachedMod && cpu.modDedupStats) {
        let h1 = 0x811c9dc5, h2 = 5381;
        const n4 = bytes.length >> 2;
        const dv = new DataView(bytes.buffer, bytes.byteOffset, n4 * 4);
        for (let i = 0; i < n4; i++) { const w = dv.getUint32(i * 4, true); h1 = Math.imul(h1 ^ w, 0x01000193); h2 = (Math.imul(h2, 33) ^ w) | 0; }
        for (let i = n4 * 4; i < bytes.length; i++) { h1 = Math.imul(h1 ^ bytes[i], 0x01000193); h2 = (Math.imul(h2, 33) ^ bytes[i]) | 0; }
        const k = bytes.length + ':' + (h1 >>> 0) + ':' + (h2 >>> 0);
        const e = cpu.modDedupStats.get(k);
        if (e) e.n++; else cpu.modDedupStats.set(k, { n: 1, bytes: bytes.length });
        // mod size histogram (analysis-only, same opt-in): fresh Module bytes bucket -> n/bytes/modMs(t2-t1)
        const mh = cpu.stats.modHist || (cpu.stats.modHist = {});
        const bk = bytes.length < 1024 ? '<1K' : bytes.length < 2048 ? '1-2K' : bytes.length < 4096 ? '2-4K' : bytes.length < 8192 ? '4-8K' : bytes.length < 16384 ? '8-16K' : bytes.length < 32768 ? '16-32K' : '32K+';
        const he = mh[bk] || (mh[bk] = { n: 0, bytes: 0, ms: 0 });
        he.n++; he.bytes += bytes.length; he.ms += t2 - t1;
      }
      const env = makeEnv(cpu, chain);
      const inst = new WebAssembly.Instance(mod, { env });
      // 編譯成本分段（stats.compileParts）：JS 產生 bytes／V8 編譯 Module／Instance，附 bytes 與複合區塊數，
      // 用來判斷 compileMs 該優化 codegen、wasm 大小還是區塊數量。只計成功路徑。
      const cp = cpu.stats.compileParts || (cpu.stats.compileParts = { genMs: 0, modMs: 0, instMs: 0, bytes: 0, cblocks: 0, collectMs: 0, setupMs: 0, liveMs: 0, emitMs: 0 });
      cp.genMs += t1 - t0; cp.modMs += t2 - t1; cp.instMs += nowMs() - t2; cp.bytes += bytes.length; cp.cblocks += blocks.size;
      cp.collectMs += tCollect - t0; cp.setupMs += tm.setupMs; cp.liveMs += tm.liveMs; cp.emitMs += tm.emitMs;
      const fn = inst.exports.blk;
      applyMeta(cpu, eip, fn, computeMeta(cpu, eip, blocks, bytes, tier, cachedReexec !== null ? cachedReexec : lastReexec), chain);
      // 編譯事件紀錄（cpu.compileLog 為陣列才記；預設不記）：查「在編什麼、為什麼、快取有沒有命中」。
      // set／code＝區塊集合與指令位元組各自的雜湊，兩次執行對照可分出沒命中是因為集合不同、位元組不同還是設定不同。
      if (cpu.compileLog) {
        let set = 0x811c9dc5, code = 0x811c9dc5, ni = 0;
        for (const [be, sc] of blocks) { set = Math.imul(set ^ be, 0x01000193); ni += sc.instrs.length;
          const l = sc.instrs[sc.instrs.length - 1], z = (l.eip >>> 0) + l.len;
          for (let i = sc.instrs[0].eip >>> 0; i < z; i++) code = Math.imul(code ^ cpu.mem8[i], 0x01000193); }
        cpu.compileLog.push([t0, eip >>> 0, tier || '', cpu.compileCount ? cpu.compileCount.get(eip >>> 0) || 0 : 0, tc ? (tcHitEnt ? 'hit' : 'miss') : 'none',
          cachedMod ? 1 : 0, tcKey, set >>> 0, code >>> 0, blocks.size, ni, bytes.length, t1 - t0, t2 - t1, nowMs() - t2, cpu.stats.evicted || 0, cpu.stats.flushes || 0]);
      }
      return fn;
    };
  }

  // 黑名單檢討報告（給收斂時的檢討用）：
  //   escapes：每個被逃脫（esc）的指令，依命中次數由多到少：{eip, hex, desc, reason, hits}
  //   failed：編譯整個區塊失敗的進入點（應為空；有的話也要列出），{eip, why, hits（進入次數無法統計，固定 1）}
  // 只讀，不改變執行；cpu 沒有執行過 JIT 時回傳空表。
  function report(cpu) {
    const esc = [];
    if (cpu.escInfo) for (const r of cpu.escInfo.values()) esc.push({ eip: r.eip, hex: '0x' + (r.eip >>> 0).toString(16), desc: r.desc, reason: r.reason, hits: r.hits });
    esc.sort((a, b) => b.hits - a.hits || a.eip - b.eip);
    const failed = ((cpu.stats && cpu.stats.failed) || []).map((f) => ({ eip: f.eip, why: f.why }));
    return { escapes: esc, failed, totalEscHits: esc.reduce((s, r) => s + r.hits, 0) };
  }

  // §2.284 BFS 概念清單（jitEnable 群組名；DESIGN.TODO.<topic>.md 各一份，驗收後改 DESIGN.<topic>.md）
  const JIT_BFS = ['lazyflags', 'regpromo', 'superblock', 'tiered', 'pgo', 'heuristic', 'blocklto'];   // §2.286 blocklto 第七概念骨架（DESIGN.TODO.block-lto.md）
  return { translate, collect, makeFactory, report, NLOCALS, TCACHE_VERSION, JIT_BFS };   // §2.154 宿主預載只讀現行版 key，舊版條目不浪費預載秒數
}));
