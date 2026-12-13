// 類 gdb 的客體除錯器（JS 端）。
// 以單步直譯（cpu.step，不走 JIT 區塊）執行，因此每條指令都可觀察、每個位址都能設斷點。
// 停在斷點時，回呼（onBreak）可讀寫暫存器、旗標、記憶體（客體位址＝wasm 線性記憶體位址），並可改 eip（改流程），
// 回傳 'continue' 後續跑。watch 範圍以「每條指令前後比對位元組」偵測寫入，報告是哪一條指令（eip）改了哪個位址。
// 狀態槽位（x86_subset.js）：S[0..7] = eax ecx edx ebx esp ebp esi edi；S[8..11] = ZF SF CF OF；S[18] = PF；
// S[20] = FS 基底，S[21] = FS 選擇子（見 x86_subset.js 的 SLOT_FSBASE／SLOT_FSSEL）。
'use strict';

const REG_NAMES = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
const hex = (v) => '0x' + (v >>> 0).toString(16);

class GuestDebugger {
  constructor(cpu, { halt, traceLimit = 4096 } = {}) {
    this.cpu = cpu;
    this.halt = halt >>> 0;
    this.bps = new Map();          // eip → { hits }
    this.watches = [];             // { addr, len, label, snap: Uint8Array }
    this.events = [];              // 寫入事件（watch 觸發）：{ step, eip, addr, label, old, new }
    this.trace = [];               // 最近的指令軌跡（環狀，長度 traceLimit）：{ step, eip, op, eax, esp }
    this.traceLimit = traceLimit;
    this.steps = 0;
    this.eip = 0;
    this.resumeOnce = false;       // 續跑時先跨過目前位址的斷點
  }

  // ---- 斷點與 watch ----
  setBreak(addr) { const a = addr >>> 0; if (!this.bps.has(a)) this.bps.set(a, { hits: 0 }); return this; }
  clearBreak(addr) { this.bps.delete(addr >>> 0); return this; }
  watch(addr, len, label = '') {
    const w = { addr: addr >>> 0, len: len >>> 0, label, snap: this.readMem(addr, len) };
    this.watches.push(w);
    return this;
  }

  // ---- 模組與符號（讀客體自己的 PEB_LDR_DATA，與原生載入器同一份資料；不讀宿主檔案）----
  // 回傳 [{ name（BaseDllName，小寫）, base, size }]。FS 基底 → PEB（+0x30）→ Ldr（+0xc）→ InLoadOrderModuleList（+0xc）。
  modules() {
    const out = [];
    const peb = this.read32((this.cpu.S[20] >>> 0) + 0x30);
    if (!peb) return out;
    const ldr = this.read32(peb + 0x0c);
    const head = ldr + 0x0c;
    let e = this.read32(head);
    for (let guard = 0; e !== head && guard < 512; guard++) {
      const base = this.read32(e + 0x18), size = this.read32(e + 0x20);
      const nlen = this.cpu.dv.getUint16(e + 0x2c, true), nbuf = this.read32(e + 0x30);
      let name = '';
      for (let i = 0; i < nlen; i += 2) name += String.fromCharCode(this.cpu.dv.getUint16(nbuf + i, true));
      if (base) out.push({ name: name.toLowerCase(), base, size });
      e = this.read32(e);
    }
    return out;
  }
  // 解析 "dll!符號" 為客體位址（匯出名稱或 #序號 皆不支援，只認名稱）；找不到回 null。
  symbol(spec) {
    const [dll, fn] = spec.split('!');
    const mod = this.modules().find((m) => m.name === dll.toLowerCase());
    if (!mod) return null;
    const dv = this.cpu.dv, b = mod.base;
    const e_lfanew = dv.getUint32(b + 0x3c, true);
    const optOff = b + e_lfanew + 24;
    const expRva = dv.getUint32(optOff + 96, true);   // DataDirectory[0]（PE32）
    if (!expRva) return null;
    const ex = b + expRva;
    const nNames = dv.getUint32(ex + 24, true), aFuncs = b + dv.getUint32(ex + 28, true);
    const aNames = b + dv.getUint32(ex + 32, true), aOrd = b + dv.getUint32(ex + 36, true);
    for (let i = 0; i < nNames; i++) {
      const np = b + dv.getUint32(aNames + 4 * i, true);
      let s = ''; for (let c = np; this.cpu.dv.getUint8(c); c++) s += String.fromCharCode(this.cpu.dv.getUint8(c));
      if (s === fn) return (b + dv.getUint32(aFuncs + 4 * dv.getUint16(aOrd + 2 * i, true), true)) >>> 0;
    }
    return null;
  }
  // 函式呼叫追蹤（stdcall／cdecl 皆可）：進入時記下參數與返回位址，在返回位址設一次性斷點，記下 eax（回傳值）。
  // 符號可能還沒載入：先登記，每 4096 步重試解析（見 run）。log(字串) 收到每一筆。
  // opts.onReturn(d, args)：返回時呼叫（可讀客體記憶體，例如指向的結構），args 為進入時的參數（數字陣列）。
  traceCall(spec, nargs, log = (s) => console.log(s), opts = {}) {
    this.pendingTraces = this.pendingTraces || [];
    this.pendingTraces.push({ spec, nargs, log, opts });
    this.resolveTraces();
    return this;
  }
  resolveTraces() {
    if (!this.pendingTraces || !this.pendingTraces.length) return;
    this.pendingTraces = this.pendingTraces.filter((t) => {
      const a = this.symbol(t.spec);
      if (a === null) return true;
      this.setBreak(a);
      this.hooks = this.hooks || new Map();
      this.hooks.set(a, (d) => {
        const esp = d.cpu.S[4] >>> 0, ret = d.read32(esp), args = [];
        for (let i = 0; i < t.nargs; i++) args.push(d.read32(esp + 4 + 4 * i) >>> 0);
        t.log('CALL ' + t.spec + '(' + args.map(hex).join(', ') + ') ret=' + hex(ret) + ' step ' + d.steps, d);
        d.setBreak(ret);
        d.hooks.set(ret, (d2) => {
          t.log('RET  ' + t.spec + ' eax=' + hex(d2.cpu.S[0] >>> 0) + ' step ' + d2.steps, d2);
          if (t.opts.onReturn) t.opts.onReturn(d2, args);
          d2.hooks.delete(ret); d2.clearBreak(ret);
          return 'continue';
        });
        return 'continue';
      });
      return false;
    });
  }

  // ---- 暫存器 ----
  regs() {
    const S = this.cpu.S;
    const r = {};
    REG_NAMES.forEach((n, i) => { r[n] = S[i] >>> 0; });
    r.eflags = ((S[8] ? 0x40 : 0) | (S[9] ? 0x80 : 0) | (S[10] ? 0x1 : 0) | (S[11] ? 0x800 : 0) | (S[18] ? 0x4 : 0)) >>> 0;
    r.fsBase = S[20] >>> 0;
    r.fsSel = S[21] >>> 0;
    r.eip = this.eip >>> 0;
    return r;
  }
  setReg(name, value) {
    const S = this.cpu.S, v = value | 0;
    const i = REG_NAMES.indexOf(name);
    if (i >= 0) { S[i] = v; return this; }
    if (name === 'eip') { this.eip = value >>> 0; return this; }
    if (name === 'fsBase') { S[20] = v; return this; }
    if (name === 'fsSel') { S[21] = v; return this; }
    throw new Error('未知暫存器：' + name);
  }

  // ---- 記憶體（客體位址） ----
  readMem(addr, len) { return Uint8Array.from(new Uint8Array(this.cpu.dv.buffer, addr >>> 0, len >>> 0)); }
  read32(addr) { return this.cpu.dv.getUint32(addr >>> 0, true); }
  write32(addr, v) { this.cpu.dv.setUint32(addr >>> 0, v >>> 0, true); return this; }
  writeMem(addr, bytes) { new Uint8Array(this.cpu.dv.buffer).set(bytes, addr >>> 0); return this; }

  // ---- 執行 ----
  // 單步一條指令（含系統呼叫陷阱）。回傳 { eip, reason }：reason 'step'、'halt'，或 'fault'（附 error）。
  stepOne() {
    const cpu = this.cpu, S = cpu.S;
    const at = this.eip >>> 0;
    if (at === this.halt) return { eip: at, reason: 'halt' };
    let ins = null;
    try { ins = cpu.decodeAt(at); } catch (e) { ins = null; }
    cpu.lastEip = at;
    let next;
    try {
      next = cpu.step(at) >>> 0;
      if (S[12] !== 0) next = cpu.trap(next) >>> 0;   // 中斷／系統呼叫（與 runSlice 相同的路徑）
    } catch (error) {
      error.guestEip = at;
      return { eip: at, reason: 'fault', error };
    }
    this.steps++;
    this.trace.push({ step: this.steps, eip: at, op: ins ? ins.op : '?', eax: S[0] >>> 0, esp: S[4] >>> 0 });
    if (this.trace.length > this.traceLimit) this.trace.splice(0, this.trace.length - this.traceLimit);
    // 寫入偵測：比對 watch 範圍在本指令前後的內容
    for (const w of this.watches) {
      const now = this.readMem(w.addr, w.len);
      let diff = false;
      for (let i = 0; i < w.len; i++) if (now[i] !== w.snap[i]) { diff = true; break; }
      if (diff) {
        this.events.push({ step: this.steps, eip: at, addr: w.addr, label: w.label, old: w.snap, new: now });
        w.snap = now;
      }
    }
    this.eip = next;
    return { eip: next, reason: next === this.halt ? 'halt' : 'step' };
  }

  // 續跑：直到斷點、停機、錯誤，或 maxSteps。onBreak(dbg, info) 回傳 'continue' 則續跑，其他值（或沒有回呼）則停下。
  run(entry, { maxSteps = Infinity, onBreak = null } = {}) {
    this.eip = entry >>> 0;
    let budget = maxSteps;
    this.resumeOnce = false;
    for (;;) {
      if (this.eip === this.halt) return { reason: 'halt', eip: this.eip };
      if (!this.resumeOnce && this.bps.has(this.eip)) {
        const b = this.bps.get(this.eip);
        b.hits++;
        const info = { reason: 'break', eip: this.eip, hits: b.hits, step: this.steps };
        // 內建掛鉤（traceCall）先處理；回傳 'continue' 就不再交給使用者回呼
        const hk = this.hooks && this.hooks.get(this.eip);
        let action = hk ? hk(this, info) : undefined;
        if (action !== 'continue') action = onBreak ? onBreak(this, info) : action;
        if (action !== 'continue') return info;
        this.resumeOnce = true;   // 跨過目前斷點，執行這條指令
        continue;
      }
      this.resumeOnce = false;
      if (budget-- <= 0) return { reason: 'steps', eip: this.eip, step: this.steps };
      if (this.pendingTraces && this.pendingTraces.length && this.steps % 4096 === 0) this.resolveTraces();
      const r = this.stepOne();
      if (r.reason === 'halt') return { reason: 'halt', eip: r.eip };
      if (r.reason === 'fault') return { reason: 'fault', eip: r.eip, error: r.error };
    }
  }

  // 人類可讀的目前狀態（暫存器＋目前指令＋最近軌跡）。
  dump(traceN = 8) {
    const r = this.regs();
    const lines = [
      'eip=' + hex(r.eip) + '  ' + REG_NAMES.map((n) => n + '=' + hex(r[n])).join(' ') +
      '  fs=' + hex(r.fsBase) + '/' + hex(r.fsSel) + '  flags=' + hex(r.eflags),
    ];
    for (const t of this.trace.slice(-traceN)) lines.push('  #' + t.step + ' ' + hex(t.eip) + ' ' + t.op + ' eax=' + hex(t.eax) + ' esp=' + hex(t.esp));
    return lines.join('\n');
  }
}

module.exports = { GuestDebugger, REG_NAMES };
