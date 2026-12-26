// 呼叫錄製與離線重播（DESIGN.wine-savestate.md 甲、階段 1.5）。開發工具：產品執行包不含本檔；開始時才包住處理器物件，停止就還原。
//
// 模型：客體與宿主之間的每次切換都是一個事件，依時間排成一條線：
//   ENTER（宿主→客體）：續跑位址、完整處理器狀態、上次離開客體以來宿主改過的記憶體位元組。
//   TRAP （客體→宿主）：中斷向量、暫存器、堆疊上的參數、指令數、「這段客體程式改過的頁」的雜湊。
//   END  （客體→宿主，不是呼叫）：回到哨兵、額度用完或出錯。
// 視窗程序回呼、協作執行緒切換、例外分派都只是 ENTER 的位址與暫存器不同，不必特別處理。
// 所以重播只要一顆處理器：套用 ENTER → 跑到下一個 TRAP → 核對 → 套用下一個 ENTER（不需要 Wine、伺服器、檔案、視窗）。
//
// 記憶體變動用「影子」比對：每次切換掃一遍已使用的頁（mem:'diff'）；mem:'none' 只記呼叫，成本小，不能重播。
'use strict';
const E = require('../wasm_emit.js');
const { accelList, accelRestore } = require('./savestate.js');
const MAGIC = 'WREC1\n';
const EV = { ENTER: 1, TRAP: 2, END: 3 };
const NS = 121;                         // 存狀態區 0..120
const SKIP = new Set([12, 13, 14, 31, 118, 119, 120]);   // 待處理中斷、串接深度、燃料、計數器：不屬於客體狀態
const NARG = 12;
const FULL = 0x3fffffff;

// (起頁, 迄頁, 影子表, 全零頁, 輸出) → 有變動的頁數；影子表每頁一個位址，0＝還沒有影子（和全零頁比）
function scanModule() {
  const o = E.op, g = o.local_get, s = o.local_set, cat = (...a) => [].concat(...a);
  const x = (off) => cat(g(6), o.i64_load(off), g(7), o.i64_load(off), [0x85]);   // i64.xor
  const body = cat(
    o.block, o.loop,
    g(0), g(1), o.i32_ge_u, o.br_if(1),
    g(0), o.i32_const(12), o.i32_shl, s(6),
    g(2), g(0), o.i32_const(2), o.i32_shl, o.i32_add, o.i32_load(0), o.local_tee(7), o.i32_eqz, o.if_void, g(3), s(7), o.end,
    g(6), o.i32_const(4096), o.i32_add, s(8),
    o.block, o.loop,
    x(0), x(8), o.i64_or, x(16), o.i64_or, x(24), o.i64_or, o.i64_eqz, o.i32_eqz,
    o.if_void, g(4), g(5), o.i32_const(2), o.i32_shl, o.i32_add, g(0), o.i32_store(0), g(5), o.i32_const(1), o.i32_add, s(5), o.br(2), o.end,
    g(7), o.i32_const(32), o.i32_add, s(7),
    g(6), o.i32_const(32), o.i32_add, o.local_tee(6), g(8), o.i32_lt_u, o.br_if(0),
    o.end, o.end,
    g(0), o.i32_const(1), o.i32_add, s(0), o.br(0),
    o.end, o.end, g(5));
  const sec = (id, b) => [id].concat(E.uleb(b.length), b), name = (t) => cat(E.uleb(t.length), [...Buffer.from(t)]);
  const code = cat([1, 4, 0x7f], body, [0x0b]);
  return new WebAssembly.Module(Uint8Array.from(cat([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    sec(1, [1, 0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]), sec(2, cat([1], name('env'), name('memory'), [2, 0, 0])),
    sec(3, [1, 0]), sec(7, cat([1], name('scan'), [0, 0])), sec(10, cat([1], E.uleb(code.length), code)))));
}

// 影子：放在客體位址空間裡沒人用的一段（預設 0x40000000..0x60000000，見 unix_host.js 的 arena／fixed；開始時檢查是空的）
class Shadow {
  constructor(memory, zone, ranges) {
    this.u8 = new Uint8Array(memory.buffer); this.u32 = new Uint32Array(memory.buffer);
    this.ranges = ranges; this.npages = this.u8.length >>> 12; [this.base, this.end] = zone;
    const tblBytes = (this.npages * 4 + 4095) & ~4095;
    this.tbl = this.base; this.out = this.tbl + tblBytes; this.zero = this.out + tblBytes; this.next = this.zero + 4096;
    if (this.next >= this.end) throw new Error('影子區太小');
    for (const [a, b] of ranges()) if (a < this.end && b > this.base) throw new Error('影子區 0x' + this.base.toString(16) + ' 已有映射');
    this.u8.fill(0, this.tbl, this.next);
    this.scanFn = new WebAssembly.Instance(scanModule(), { env: { memory } }).exports.scan;
    this.scans = 0; this.scanPages = 0;
  }
  // 有變動的頁（頁號遞增）。每頁呼叫 fn(頁號, 舊內容位址)，之後影子更新成現在的內容
  sync(fn) {
    let total = 0;
    for (const [a, b] of this.ranges()) {
      const p0 = a >>> 12, p1 = Math.ceil(b / 4096); if (p1 <= p0) continue;
      const n = this.scanFn(p0, p1, this.tbl, this.zero, this.out) >>> 0; this.scanPages += p1 - p0;
      for (let i = 0; i < n; i++) {
        const p = this.u32[(this.out >>> 2) + i], t = (this.tbl >>> 2) + p; let old = this.u32[t];
        if (fn) fn(p, old || this.zero);
        if (!old) {
          old = this.next; this.next += 4096; if (this.next > this.end) throw new Error('影子區用完（客體用到的頁太多）');
          this.u32[t] = old;
        }
        this.u8.copyWithin(old, p * 4096, p * 4096 + 4096);
      }
      total += n;
    }
    this.scans++; return total;
  }
  clear() { this.u8.fill(0, this.base, this.next); }
}
const hashPage = (h, p, u32) => { h = Math.imul(h ^ p, 0x01000193); for (let i = p * 1024, e = i + 1024; i < e; i++) h = Math.imul(h ^ u32[i], 0x01000193); return h; };
// 排序並合併重疊的範圍（同一頁不可掃兩次）
function normRanges(list) {
  const r = list.map(([a, b]) => [Math.floor(a / 4096) * 4096, Math.ceil(b / 4096) * 4096]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]), out = [];
  for (const x of r) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push(x); }
  return out;
}
// Wine 實際執行時：低位址區＋Unix 端堆積＋目前所有映射
const wineRanges = (cpu) => { const c = cpu.wineHost().ctx; return normRanges([[0, 0x02000000], [0x02000000, c.heapTop], ...c.arena.used]); };

// 浮點狀態雜湊用的正規形式：只看有值的暫存器（鏡像裡空的格子各執行路徑殘值不同）
function fpuWords(cpu) {
  cpu.fpuMirrorIn(); const f = cpu.fpu; if (!f) return [0x37f, 0, 0xffff];
  const w = [f.cw & 0xffff, f.sw & 0xffff, f.tw & 0xffff];
  for (let p = 0; p < 8; p++) if (((f.tw >> (2 * p)) & 3) !== 3) { const r = f.regs[p], m = r.mStale ? BigInt(r.mant24) << 40n : r.m; w.push(r.se & 0xffff, Number(m & 0xffffffffn), Number(m >> 32n)); }
  return w;
}
function stateHash(cpu) {
  let h = 0x811c9dc5 | 0; const S = cpu.S;
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 20, 21, 22, 23, 24, 25]) h = Math.imul(h ^ S[i], 0x01000193);
  for (let i = 32; i < 64; i++) h = Math.imul(h ^ S[i], 0x01000193);
  for (const v of fpuWords(cpu)) h = Math.imul(h ^ v, 0x01000193);
  return h >>> 0;
}
const instrCount = (cpu) => cpu.stats.interp + (cpu.S[31] >>> 0);

class Buf {   // 可長大的小端位元組緩衝
  constructor() { this.b = Buffer.alloc(1 << 20); this.n = 0; }
  need(k) { if (this.n + k <= this.b.length) return; const c = Buffer.alloc(Math.max(this.b.length * 2, this.n + k)); this.b.copy(c, 0, 0, this.n); this.b = c; }
  u32(v) { this.need(4); this.b.writeUInt32LE(v >>> 0, this.n); this.n += 4; }
  f64(v) { this.need(8); this.b.writeDoubleLE(v, this.n); this.n += 8; }
  bytes(u) { this.need(u.length); this.b.set(u, this.n); this.n += u.length; }
  done() { return this.b.subarray(0, this.n); }
}

// start(cpu, opts) → { stop() }。要在可存檔點呼叫（最外層切片剛返回，eip＝下一次的續跑位址）。
//   mem 'diff'（預設，可重播）｜'none'；ranges(cpu)；zone；yieldMs：主執行緒每隔多久在系統呼叫返回處讓出一次
//   guestMem：客體寫的內容也記（除錯用，檔案大很多）
//   tick：每次最外層切片返回後呼叫，要停就在裡面 stop()
//   maxTraps：錄滿就不再記（stats.full＝true，呼叫者見到就該 stop）；names：呼叫編號 → 名稱
function start(cpu, opts = {}) {
  if (cpu.callRec) throw new Error('已在錄製');
  const diff = opts.mem !== 'none', S = cpu.S, dv = cpu.dv, maxTraps = opts.maxTraps || Infinity, yieldMs = opts.yieldMs === undefined ? 15 : opts.yieldMs;
  const ranges = () => (opts.ranges || wineRanges)(cpu), now = opts.now || (() => performance.now());
  const ev = new Buf(), pages = new Buf(), pageList = [];
  const stats = { enters: 0, traps: 0, ends: 0, preempts: 0, hostBytes: 0, hostPages: 0, guestPages: 0, full: false, ms: 0 };
  const t0 = now(), u8 = new Uint8Array(cpu.buf), u32 = new Uint32Array(cpu.buf);
  let sh = null;
  if (S[67] !== 1) cpu.fpuMirrorOut();   // 之後鏡像就是權威狀態，存狀態區即可
  if (diff) {
    sh = new Shadow(cpu.memory, opts.zone || [0x40000000, 0x60000000], ranges);
    sh.sync((p) => { pageList.push(p); pages.bytes(u8.subarray(p * 4096, p * 4096 + 4096)); });
  }
  const meta = {
    version: 1, mem: diff ? 'diff' : 'none', memBytes: cpu.memBytes, cacheEntries: cpu.cacheEntries, stackFloor: cpu.stackFloor, pageProt: cpu.pageProt,
    ranges: diff ? sh.ranges() : null, instr0: instrCount(cpu), countInstr: !!cpu.countJitInstr,
    smcPages: [...(cpu.smcPages || [])], accel: accelList(cpu), names: {},
  };
  const prot = diff ? Buffer.from(cpu.prot) : Buffer.alloc(0), ro = diff && cpu.smcProt ? Buffer.from(cpu.smcProt.ro) : Buffer.alloc(0);

  // 一頁裡改過的位元組，寫成（位址、長度、內容）；相隔 16 位元組以內的併成一段。回傳段數
  const runsOf = (p, old, out, note) => {
    const a = p * 4096; let runs = 0;
    for (let i = 0; i < 4096;) {
      while (i < 4096 && u8[a + i] === u8[old + i]) i++;
      if (i >= 4096) break;
      let e = i + 1, last = i;
      while (e < 4096 && e - last <= 16) { if (u8[a + e] !== u8[old + e]) last = e; e++; }
      out.u32(a + i); out.u32(last + 1 - i); out.bytes(u8.subarray(a + i, a + last + 1)); runs++; if (note) note(last + 1 - i); i = last + 1;
    }
    return runs;
  };
  const gmem = opts.guestMem ? new Buf() : null; let nEvent = 0;   // 除錯用：客體寫的內容也記，重播走偏時能指出位址

  // 宿主→客體
  const enter = (eip) => {
    if (stats.full) return;
    nEvent++; ev.u32(EV.ENTER); ev.u32(eip); for (let i = 0; i < NS; i++) ev.u32(S[i]);
    const at = ev.n; ev.u32(0); let runs = 0;
    if (diff) stats.hostPages += sh.sync((p, old) => { runs += runsOf(p, old, ev, (n) => { stats.hostBytes += n; }); });
    ev.b.writeUInt32LE(runs, at); stats.enters++; inGuest = true;
  };
  const leave = (kind, a, eip) => {
    inGuest = false; if (stats.full) return;
    let h = 0x811c9dc5 | 0, n = 0; if (diff) { n = sh.sync((p, old) => { h = hashPage(h, p, u32); if (gmem) { gmem.u32(nEvent); const at = gmem.n; gmem.u32(0); gmem.b.writeUInt32LE(runsOf(p, old, gmem), at); } }); stats.guestPages += n; }
    nEvent++;
    ev.u32(kind); ev.u32(a); ev.u32(eip); ev.f64(instrCount(cpu)); ev.u32(n); ev.u32(h); ev.u32(stateHash(cpu));
    ev.u32(depth | (globalThis.__wineCoopRunning || (opts.coop && opts.coop()) ? 0x100 : 0));
  };
  let depth = 0, inGuest = false, lastYield = now(), top = null, stopped = false;
  const ownRun = Object.prototype.hasOwnProperty.call(cpu, 'runSlice'), prevRun = cpu.runSlice, prevInt = cpu.onInt;
  cpu.runSlice = (eip, budget) => {
    const f = { yieldable: budget !== undefined && budget < FULL, up: top };
    depth++; top = f; enter(eip);
    let r;
    // 可讓出的切片改用大額度：固定額度的切點隨翻譯器而變，不能重播；改在系統呼叫返回處讓出
    try { r = prevRun.call(cpu, eip, f.yieldable ? (opts.maxFuel || 50000000) : budget); }
    catch (e) { if (inGuest) { stats.ends++; leave(EV.END, 2, e && e.guestEip !== undefined ? e.guestEip : cpu.lastEip); } throw e; }
    finally { depth--; top = f.up; }
    if (inGuest) {   // 不是在呼叫裡離開的
      const halt = r.reason === 'halt'; stats.ends++; if (!halt) stats.preempts++;
      depth++; leave(EV.END, halt ? 0 : 1, r.eip); depth--;
    }
    if (!depth && opts.tick) opts.tick();   // 最外層：呼叫者可以在這裡 stop()
    return r;
  };
  cpu.onInt = (vec, c) => {
    const s0 = S[0] >>> 0, esp = S[4] >>> 0;
    leave(EV.TRAP, vec, cpu.trapEip);
    if (!stats.full) {
      for (let i = 0; i < 8; i++) ev.u32(S[i]);
      for (let i = 0; i < NARG; i++) ev.u32(esp + 4 * i + 8 < cpu.cacheBase ? dv.getUint32(esp + 4 + 4 * i, true) : 0);   // 第 0 個＝返回位址，之後是參數
      stats.traps++; if (vec === 0x2e && opts.names && !(s0 in meta.names)) { const nm = opts.names(s0); meta.names[s0] = nm || ('0x' + s0.toString(16)); }
      if (stats.traps >= maxTraps) stats.full = true;   // 最後一個事件是呼叫；重播到這裡就停
    }
    const next = prevInt.call(cpu, vec, c), to = next === undefined ? cpu.trapEip : next >>> 0;
    if (to === 0xdeadbee0) return next;   // 結束這個切片（回呼返回、執行緒結束）：宿主繼續
    if (top && top.yieldable && (stats.full || now() - lastYield >= yieldMs)) { lastYield = now(); Atomics.store(S, 14, 0); return next; }   // 讓出；下一個 ENTER 在宿主做完事之後才記
    enter(to); return next;
  };
  const api = {
    stats,
    stop() {
      if (stopped) return null; stopped = true;
      if (depth) throw new Error('要在最外層停止');
      if (ownRun) cpu.runSlice = prevRun; else delete cpu.runSlice;
      cpu.onInt = prevInt; delete cpu.callRec;
      if (sh) { stats.scans = sh.scans; stats.scanPages = sh.scanPages; stats.shadowMB = +((sh.next - sh.base) / 1048576).toFixed(1); sh.clear(); }
      stats.ms = Math.round(now() - t0); delete stats.full;
      return pack(Object.assign(meta, { stats }), pageList, pages.done(), prot, ro, ev.done(), gmem ? gmem.done() : null);
    },
  };
  cpu.callRec = api; return api;
}

// 檔案：魔術字＋u32 表頭長度＋JSON 表頭＋各段（表頭 sections 記長度）
function pack(meta, pageList, pages, prot, ro, events, gmem) {
  const secs = { pageList: Buffer.from(Uint32Array.from(pageList).buffer), pages, prot, ro, events }; if (gmem) secs.gmem = gmem;
  meta.sections = Object.entries(secs).map(([k, b]) => [k, b.length]);
  const h = Buffer.from(JSON.stringify(meta), 'utf8'), n = Buffer.alloc(4); n.writeUInt32LE(h.length, 0);
  return Buffer.concat([Buffer.from(MAGIC, 'latin1'), n, h, ...Object.values(secs)]);
}
function unpack(buf) {
  if (buf.toString('latin1', 0, 6) !== MAGIC) throw new Error('不是錄製檔');
  const n = buf.readUInt32LE(6), meta = JSON.parse(buf.toString('utf8', 10, 10 + n)), out = { meta }; let at = 10 + n;
  for (const [k, len] of meta.sections) { out[k] = buf.subarray(at, at + len); at += len; }
  out.pageList = new Uint32Array(Uint8Array.from(out.pageList).buffer); return out;
}
function parseEvents(b) {
  const list = []; let p = 0; const u = () => { const v = b.readUInt32LE(p); p += 4; return v; };
  while (p < b.length) {
    const k = u();
    if (k === EV.ENTER) {
      const e = { k, eip: u(), S: new Int32Array(NS), runs: [] }; for (let i = 0; i < NS; i++) e.S[i] = u() | 0;
      for (let n = u(); n > 0; n--) { const a = u(), len = u(); e.runs.push([a, b.subarray(p, p + len)]); p += len; }
      list.push(e);
    } else {
      const e = { k, a: u(), eip: u() }; e.instr = b.readDoubleLE(p); p += 8; e.pages = u(); e.hash = u(); e.state = u(); e.depth = u();
      if (k === EV.TRAP) { e.regs = []; for (let i = 0; i < 8; i++) e.regs.push(u()); e.args = []; for (let i = 0; i < NARG; i++) e.args.push(u()); } else if (k !== EV.END) throw new Error('事件格式錯誤 @' + (p - 4));
      list.push(e);
    }
  }
  return list;
}

// 離線重播。X＝x86_subset.js；opts.cpu＝建構選項（jit、jitFactory、jitEnable…）；verify=false 只跑不核對（計時用）；slice／onSlice＝每隔一段呼叫一次（倒出插入式錄製用）
function createReplay(X, rec, opts = {}) {
  const { meta } = rec; if (meta.mem !== 'diff') throw new Error('這份錄製沒有記憶體內容，不能重播');
  const events = opts.events || parseEvents(rec.events), verify = opts.verify !== false;
  const memory = new WebAssembly.Memory({ initial: meta.memBytes / 65536, maximum: meta.memBytes / 65536 });
  const u8 = new Uint8Array(memory.buffer), u32 = new Uint32Array(memory.buffer), res = { traps: 0, mismatch: [], total: events.length };
  let i = 0, cpu = null;
  const bad = (what, e, want, got) => { if (res.mismatch.length < 50) res.mismatch.push({ event: i, what, eip: '0x' + (e.eip >>> 0).toString(16), want, got }); };
  const apply = (e) => {
    for (const [a, b] of e.runs) {
      u8.set(b, a);
      const sp = cpu.smcProt; if (sp) for (let p = a >>> 12, z = (a + b.length - 1) >>> 12; p <= z; p++) if (sp.ro[p]) { sp.ro[p] = 0; sp.epoch++; }   // 宿主改了唯讀頁：之後重新驗證
    }
    for (let s = 0; s < NS; s++) if (!SKIP.has(s)) cpu.S[s] = e.S[s];
    cpu._mirrorSnap = null; if (sh) sh.sync(null);
  };
  let sh = null, instr0 = 0;
  const guestDiff = (n) => {   // 錄製時客體在第 n 個事件前寫的內容，和重播現在的記憶體比，列出不同的位址
    const b = rec.gmem, out = []; let p = 0; if (!b) return '';
    while (p < b.length) { const ev = b.readUInt32LE(p), k = b.readUInt32LE(p + 4); p += 8; for (let r = 0; r < k; r++) { const a = b.readUInt32LE(p), len = b.readUInt32LE(p + 4); p += 8; if (ev === n && out.length < 8) for (let q = 0; q < len; q++) if (u8[a + q] !== b[p + q]) { out.push('0x' + (a + q).toString(16) + ' 錄=' + b.subarray(p + q, p + q + 8).toString('hex') + ' 播=' + Buffer.from(u8.subarray(a + q, a + q + 8)).toString('hex')); break; } p += len; } }
    return ' ' + out.join('；');
  };
  const check = (e) => {
    if (!verify) return;
    let h = 0x811c9dc5 | 0; const n = sh.sync((p) => { h = hashPage(h, p, u32); });
    if (n !== e.pages || (h >>> 0) !== e.hash) bad('客體寫入的記憶體', e, e.pages + '頁 ' + e.hash.toString(16), n + '頁 ' + (h >>> 0).toString(16) + guestDiff(i));
    const s = stateHash(cpu); if (s !== e.state) bad('暫存器', e, e.state.toString(16), s.toString(16));
    if (meta.countInstr && cpu.countJitInstr) { const d = instrCount(cpu) - instr0; if (d !== e.instr - meta.instr0) bad('指令數', e, e.instr - meta.instr0, d); }
  };
  const onInt = (vec) => {
    const e = events[i]; res.traps++;
    if (!e || e.k !== EV.TRAP || e.a !== vec || e.eip !== cpu.trapEip) { bad('呼叫次序', { eip: cpu.trapEip }, e && [e.k, e.a, (e.eip >>> 0).toString(16)].join(' '), vec); return X.HALT; }
    if (verify) for (let r = 0; r < 8; r++) if ((cpu.S[r] >>> 0) !== e.regs[r]) { bad('暫存器 ' + r, e, e.regs[r].toString(16), (cpu.S[r] >>> 0).toString(16)); break; }
    check(e); i++;
    if (opts.onSlice) opts.onSlice();
    const nx = events[i]; if (!nx || (verify && res.mismatch.length && !opts.keepGoing)) return X.HALT;
    apply(nx); i++; return nx.eip;
  };
  cpu = new X.X86Cpu(Object.assign({ memory, memBytes: meta.memBytes, chainEntries: meta.cacheEntries, stackFloor: meta.stackFloor, pageProt: meta.pageProt, onInt }, opts.cpu || {}));
  if (cpu.cacheEntries !== meta.cacheEntries) throw new Error('返回快取槽數不同，客體位址上限會不一樣');
  if (meta.countInstr) cpu.countJitInstr = true;
  if (opts.setup) opts.setup(cpu);
  rec.pageList.forEach((p, n) => u8.set(rec.pages.subarray(n * 4096, n * 4096 + 4096), p * 4096));
  cpu.prot.set(rec.prot); if (meta.smcPages.length) cpu.smcPages = new Set(meta.smcPages);
  if (rec.ro.length) cpu.smcProt = { buf: memory.buffer, epoch: 1, ro: Uint8Array.from(rec.ro) };
  accelRestore(cpu, meta.accel);
  if (verify) { sh = new Shadow(memory, opts.zone || [0x40000000, 0x60000000], () => opts.ranges || coverRanges(rec, events)); sh.sync(null); }
  return {
    cpu, res,
    run() {
      instr0 = instrCount(cpu); const t = performance.now();
      while (i < events.length) {
        const e = events[i]; if (e.k !== EV.ENTER) { bad('事件次序', e, 'ENTER', e.k); break; }
        apply(e); i++;
        const at = i, want = events[i]; if (!want) break;
        let r = cpu.runSlice(e.eip, opts.slice || FULL);
        while (r.reason === 'budget') { if (opts.onSlice) opts.onSlice(); r = cpu.runSlice(r.eip, opts.slice || FULL); }   // 額度用完不影響結果，續跑即可
        if (res.mismatch.length && !opts.keepGoing) break;
        const end = events[i];
        if (r.reason !== 'halt') { bad('切片沒有停在呼叫處', { eip: r.eip }, null, r.reason); break; }
        if (end && end.k === EV.END) { if (end.a !== 0) { res.stoppedAt = '非呼叫處的切換（第 ' + i + ' 個事件），尚未支援重播'; break; } check(end); i++; }
        else if (i === at) break;
      }
      res.events = i; res.ms = +(performance.now() - t).toFixed(1); res.instr = instrCount(cpu) - instr0; res.compileMs = cpu.stats.compileMs; return res;
    },
  };
}
// 重播要掃的範圍：錄製開始時的範圍，加上之後宿主寫到的頁（錄製中才映射的區段）
let covCache = null;
function coverRanges(rec, events) {
  if (covCache && covCache.rec === rec) return covCache.r;
  const extra = []; for (const e of events) if (e.k === EV.ENTER) for (const [a, b] of e.runs) extra.push([a, a + b.length]);
  covCache = { rec, r: normRanges(rec.meta.ranges.concat(extra)) }; return covCache.r;
}

module.exports = { start, pack, unpack, parseEvents, createReplay, EV, NARG, normRanges };
