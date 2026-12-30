// 即時存檔：把整台機器（客體記憶體、伺服端記憶體、宿主端物件）存成一份快照，之後讀回接著跑。設計與盤點見 docs/DESIGN.wine-savestate.md。
// 只能在可存檔點呼叫（最外層切片剛以額度用完返回，cpu.saveReady() 回 null）。平時完全不執行，也不在熱路徑留任何檢查。
//
//   save(cpu, eip, opts) → 快照物件 { meta, pages, data, top, srv, graph, blobs }
//   load(cpu, snap)      → 續跑位址
//   toBytes(snap)／fromBytes(u8)  單一檔案
// 不能存的情形由各模組登記在 cpu.saveParts 的 check（目前沒有模組使用）。
'use strict';
const fs = require('fs');
const { hostState } = require('./wsrv_host.js');
const PAGE = 4096, VERSION = 8;

// ---- 物件圖：保留共用身分（同一個佇列被好幾處引用，讀回後仍是同一個）----
// 值：原始型別直接放；{ r:編號 } 節點、{ b } BigInt、{ x } 外部物件、{ f } 可重建的函式、{ n } 特殊數值。不認得的函式或類別實例直接報錯並指出路徑。
function encode(root, externals) {
  const ids = new Map(), nodes = [], blobs = [];
  const val = (v, at) => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0) ? v : { n: Object.is(v, -0) ? '-0' : String(v) };
    if (v === undefined) return { n: 'undefined' };
    if (typeof v === 'bigint') return { b: v.toString() };
    if (externals.has(v)) return { x: externals.get(v) };
    if (typeof v === 'function') { if (v.saveKey) return { f: v.saveKey }; throw new Error('存檔：不認得的函式 ' + at); }
    if (typeof v !== 'object') throw new Error('存檔：不支援的型別 ' + typeof v + ' ' + at);
    if (ids.has(v)) return { r: ids.get(v) };
    const id = nodes.length; ids.set(v, id); nodes.push(null);
    if (ArrayBuffer.isView(v)) { nodes[id] = ['t', typeof Buffer !== 'undefined' && Buffer.isBuffer(v) ? 'Buffer' : Object.prototype.toString.call(v).slice(8, -1), blobs.length]; blobs.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice()); }
    else if (Array.isArray(v)) nodes[id] = ['a', v.map((x, i) => val(x, at + '[' + i + ']'))];
    else if (v instanceof Map) nodes[id] = ['m', [...v].map(([k, x]) => [val(k, at + '<鍵>'), val(x, at + '<' + String(k) + '>')])];
    else if (v instanceof Set) nodes[id] = ['s', [...v].map((x) => val(x, at + '<集合>'))];
    else if (Object.getPrototypeOf(v) === null || Object.getPrototypeOf(Object.getPrototypeOf(v)) === null) nodes[id] = ['o', Object.keys(v).map((k) => [k, val(v[k], at + '.' + k)])];
    else throw new Error('存檔：不認得的類別實例 ' + (v.constructor && v.constructor.name) + ' ' + at);
    return { r: id };
  };
  return { root: val(root, ''), nodes, blobs };
}
function decode({ root, nodes, blobs }, resolve) {
  const made = new Array(nodes.length);
  const val = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if ('r' in v) return node(v.r); if ('b' in v) return BigInt(v.b); if ('n' in v) return v.n === 'undefined' ? undefined : Number(v.n);
    const x = resolve(v); if (x === undefined) throw new Error('讀檔：找不到外部物件 ' + JSON.stringify(v)); return x;
  };
  const node = (id) => {
    if (made[id] !== undefined) return made[id];
    const [k, a, bi] = nodes[id]; let o;
    if (k === 't') { const b = blobs[bi].slice(); o = a === 'Buffer' ? Buffer.from(b.buffer, b.byteOffset, b.byteLength) : a === 'Uint8Array' ? b : new ({ Int32Array, Uint32Array, Uint16Array, Int16Array, Int8Array, Float32Array, Float64Array, BigUint64Array })[a](b.buffer); return (made[id] = o); }
    made[id] = o = k === 'a' ? [] : k === 'm' ? new Map() : k === 's' ? new Set() : {};
    if (k === 'a') for (const x of a) o.push(val(x)); else if (k === 'm') for (const [q, x] of a) o.set(val(q), val(x)); else if (k === 's') for (const x of a) o.add(val(x)); else for (const [q, x] of a) o[q] = val(x);
    return o;
  };
  return val(root);
}

const WSRV = ['heapTop', 'blocks', 'freeList', 'fds', 'nextFd', 'vcwd', 'errnoPtr', 'stderr', 'delivered', 'envPtr', 'tls', 'nextKey', 'tebValue', 'arena', 'heapLimit', 'symlinks', 'ovlInos', 'callScratch', 'callBusy', 'lastReqCode', 'inputEvents', 'inputLog',
  '__syncSkipped', '__syncLast', '__syncLastFull', '__syncSinceFull', '__cmpLastPtr', '__coopPthreadSeq', '__fakePthreadSeq', 'coopPending', 'guiScreen', 'yieldCount'];
const UNIX = ['reqChunks', 'reqLen', 'pending', 'replyQ', 'handshook', 'serverStarted', 'srvFd', 'mainWaitQ', 'coopWaitQs', 'coopSrvThreads', 'mainSrvThread', 'coopSeen', 'coopKilled', 'coopExitCode', 'threadHandles', 'exitedTids', 'mainWait', 'winClass', 'lastDialog', 'dialogCount', 'dialogOrder', 'tickN'];
const pick = (o, names) => { const r = {}; for (const k of names) if (o[k] !== undefined) r[k] = o[k]; return r; };
const put = (o, names, s) => { for (const k of names) { if (k in s) o[k] = s[k]; else if (o[k] !== undefined) o[k] = undefined; } };
/* 相容規則（state_compat.test.js 會在相關程式或轉接 DLL 改變時失敗，提醒照這裡做）：
 *   新增要存的欄位 → 在 LATE 登記讀舊存檔時的預設值，例如 'run.tick2': () => 0。不能用「現在的值」：同一視窗讀檔時那是玩了一陣子的值。
 *   改名、改意義，或給不出安全的預設值 → VERSION 加一，舊存檔就不能讀。
 *   轉接 DLL（host_shims.js）與宿主之間的指令協定改了 → SHIM_ABI 加一：讀檔後遊戲裡還是舊 DLL，只有 DLL 自己改、協定沒變才可以不加。 */
const SHIM_ABI = 1, LATE = { 'run.aux': () => null };   // aux worker 快照（aux_worker.js）；舊存檔沒有＝沒有 aux 緒
/** 存檔缺的欄位補上登記的預設值；沒登記就丟例外。opts.dev（開發工具）改用現在的值並記進 opts.notes。要在改動任何東西之前呼叫 */
function fillMissing(groups, late = LATE, opts = {}) {
  for (const [name, saved, known, names, cur] of groups) for (const k of names) {
    if (known ? known.includes(k) : k in saved) continue;
    const id = name + '.' + k; if (late[id]) { saved[k] = late[id](); continue; }
    if (!opts.dev) throw new Error('這份存檔是舊版做的，缺少 ' + id + '，這一版不能讀');
    const v = cur[k]; saved[k] = v instanceof Map ? new Map(v) : v instanceof Set ? new Set(v) : v; (opts.notes || (opts.notes = [])).push('警告：存檔缺少 ' + id + '，沿用現在的值');
  }
}

// 用到的範圍：低位址區、Unix 端堆積、目前所有映射（排除頂端的狀態區、權限表、返回快取，另外整段存）
function ranges(cpu, unix) {
  const r = [[0, 0x02000000], [0x02000000, unix.ctx.heapTop], ...unix.ctx.arena.used].map(([a, b]) => [Math.floor(a / PAGE), Math.min(Math.ceil(b / PAGE), Math.floor(cpu.cacheBase / PAGE))]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]), out = [];
  for (const x of r) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push(x); }
  return out;
}
// 非全零的頁：[頁號], 內容（一頁接一頁）
function grab(buffer, list) {
  const u32 = new Uint32Array(buffer, 0, buffer.byteLength >>> 2), hit = [];
  for (const [a, b] of list) for (let p = a; p < b; p++) { let i = p * 1024; const e = i + 1024; while (i < e && u32[i] === 0 && u32[i + 1] === 0 && u32[i + 2] === 0 && u32[i + 3] === 0) i += 4; if (i < e) hit.push(p); }
  const data = new Uint8Array(hit.length * PAGE), u8 = new Uint8Array(buffer);
  hit.forEach((p, i) => data.set(u8.subarray(p * PAGE, p * PAGE + PAGE), i * PAGE)); return { pages: Uint32Array.from(hit), data };
}
function drop(buffer, { pages, data }) { const u8 = new Uint8Array(buffer); for (let i = 0; i < pages.length; i++) u8.set(data.subarray(i * PAGE, i * PAGE + PAGE), pages[i] * PAGE); }

// 量測工具的虛擬時鐘（取樣器設 __wineVclock）直接存回讀數；真時鐘則平移，讓遊戲看不到中間的空檔
const clock = { offD: 0, offP: 0, d: null, p: null };
function shiftClock(d, p) {
  if (!clock.d) { clock.d = Date.now.bind(Date); clock.p = performance.now.bind(performance); Date.now = () => clock.d() + clock.offD; performance.now = () => clock.p() + clock.offP; }
  clock.offD = Math.round(d - clock.d()); clock.offP = p - clock.p();
}

// 只影響快慢、不屬於機器狀態的東西全部清掉。存檔端也清（normalize），兩邊之後的切片切點與翻譯時機才會相同
function normalize(cpu) {
  cpu.runState.dropCaches(); cpu.flushCache('state');
  for (const k of ['dcache', 'deferUntil', 'compileCount', 'badEips', 'scanCache', 'branchProfile', 'indirectProfile', '_warmWait']) if (cpu[k]) cpu[k].clear();
  cpu._mirrorSnap = null;
}
const externalsOf = (unix) => { const m = new Map([[unix.srv, 'srv'], [unix.ctx, 'ctx'], [unix, 'unix']]); (unix.overlays || []).forEach((o) => m.set(o, 'ov:' + o.mount)); return m; };

// 宿主加速（用原生碼代替客體函式的登記表）：存位址與種類，讀檔時依指紋重新登記。執行中的函式是閉包，不能直接存
const accelList = (cpu) => (cpu.accel ? [...cpu.accel.map].map(([eip, h]) => ({ eip, name: h.name, kind: h.kind || null })) : []);
function accelRestore(cpu, list) {
  const X = require('../x86_subset.js'); cpu.accel = null;
  for (const a of [...list].sort((x, y) => (x.kind === 'strcmp') - (y.kind === 'strcmp'))) {   // strcmp 要最後登記：它的 run 會把別種交給前一層，反過來不會
    if (a.kind === 'strcmp') X.installStringCompare(cpu, a.eip, a.name);
    else if (a.kind === 'loop') X.installAlphaLoop(cpu, a.eip - X.ALPHA_LOOP.loopRva);
    else X.installAccel(cpu, { base: 0, sizeOfImage: Infinity, exports: { [a.name]: a.eip } }, [a.name]);
  }
  if (accelList(cpu).length !== list.length) throw new Error('宿主加速項目沒有全部登記回來');
}

// 現在能不能存：回 null 或原因（中文）。可存檔點條件之外，再問各模組（影片播放中、Glide 視窗開著）
function blocked(cpu) {
  const why = cpu.saveReady && cpu.saveReady(); if (why) return why;
  for (const p of cpu.saveParts || []) { const w = p.check && p.check(); if (w) return w; } return null;
}
function save(cpu, eip, opts = {}) {
  const why = blocked(cpu); if (why) throw new Error('現在不能存檔：' + why);
  const parts = cpu.saveParts || [];   // 各模組（顯示卡、影片）自己登記的 { name, check?, save, ready?, load }
  const unix = cpu.wineHost(), v = globalThis.__wineVclock;
  if (opts.normalize !== false) normalize(cpu);
  const time = v ? { v: v.get() } : { d: Date.now(), p: performance.now() };
  if (cpu.S[67] !== 1) cpu.fpuMirrorOut();
  const partData = {}; for (const p of parts) { const d = p.save(); if (d) partData[p.name] = d; }   // 要在取客體記憶體之前：顯示卡上的畫面會先寫回去
  const root = {
    parts: partData,
    unix: pick(unix, UNIX), srv: pick(unix.srv, WSRV), ctx: pick(unix.ctx, WSRV), gui: unix.guiState.get(), libcSrv: unix.srv.libcState.get(), libcCtx: unix.ctx.libcState.get(),
    host: hostState.get(), fs: opts.fs ? opts.fs(fs.__state.get()) : fs.__state.get(), run: cpu.runState.get(), smcPages: cpu.smcPages, smcRo: cpu.smcProt && cpu.smcProt.ro,
    overlays: (unix.overlays || []).map((o) => ({ mount: o.mount, whiteouts: o.whiteouts, patches: o.patches })),
  };
  const g = encode(root, externalsOf(unix)), sp = unix.u.__stack_pointer;
  const snap = {
    meta: { version: VERSION, fields: { unix: UNIX, wsrv: WSRV }, eip: eip >>> 0, fip: cpu.fpu ? cpu.fpu.fip >>> 0 : 0, fdp: cpu.fpu ? cpu.fpu.fdp >>> 0 : 0, memBytes: cpu.memBytes, stateBase: cpu.stateBase, cacheBase: cpu.cacheBase, unixSP: sp ? sp.value : null, srvBytes: unix.srv.mem.buffer.byteLength, time, accel: accelList(cpu) },
    guest: grab(cpu.buf, ranges(cpu, unix)), srv: grab(unix.srv.mem.buffer, [[0, unix.srv.mem.buffer.byteLength / PAGE]]),
    top: new Uint8Array(cpu.buf, cpu.cacheBase, cpu.memBytes - cpu.cacheBase).slice(), graph: { root: g.root, nodes: g.nodes }, blobs: g.blobs,
  };
  if (v) v.set(time.v);   // 虛擬時鐘（只有驗收用）：存檔本身查過的時間不算，接著跑的那段才和讀回的從同一刻開始
  return snap;
}

// opts（產品端 state_slots.js 用）：fs(存檔的檔案系統)→要換上的；keepOverlays＝覆蓋層的刪除紀錄與修補用現在的
function load(cpu, snap, opts = {}) {
  const m = snap.meta, unix = cpu.wineHost();
  if (m.version !== VERSION) throw new Error('存檔格式版本不同');
  if (m.memBytes !== cpu.memBytes || m.stateBase !== cpu.stateBase || m.cacheBase !== cpu.cacheBase) throw new Error('存檔的記憶體配置和現在的執行包不同');
  const why = cpu.saveReady(); if (why) throw new Error('現在不能讀檔：' + why);
  const ext = new Map([...externalsOf(unix)].map(([o, n]) => [n, o]));
  const s = decode({ root: snap.graph.root, nodes: snap.graph.nodes, blobs: snap.blobs }, (v) => (v.x ? ext.get(v.x) : /^captureOut:/.test(v.f) ? unix.captureOut(+v.f.slice(11)) : undefined));   // 先解完，格式有誤就在改動任何東西之前停
  const kn = m.fields || { unix: UNIX, wsrv: WSRV }, st = (name, saved, cur) => [name, saved, null, Object.keys(cur), cur], run = cpu.runState.get();
  fillMissing([['unix', s.unix, kn.unix, UNIX, unix], ['wsrv', s.srv, kn.wsrv, WSRV, unix.srv], ['wsrv', s.ctx, kn.wsrv, WSRV, unix.ctx], st('gui', s.gui, unix.guiState.get()), st('libc', s.libcSrv, unix.srv.libcState.get()), st('libc', s.libcCtx, unix.ctx.libcState.get()),
    st('host', s.host, hostState.get()), st('fs', s.fs, fs.__state.get()), st('run', s.run, run), ...(run.coop && s.run.coop ? [st('coop', s.run.coop, run.coop)] : [])], LATE, opts);
  for (const o of s.overlays) if (!ext.has('ov:' + o.mount)) throw new Error('存檔需要的資料夾沒有掛上：' + o.mount);
  const parts = cpu.saveParts || []; for (const k of Object.keys(s.parts)) if (!parts.some((p) => p.name === k)) throw new Error('存檔需要的模組沒有掛上：' + k);
  for (const p of parts) if (p.ready) p.ready(s.parts[p.name]);
  const u8 = new Uint8Array(cpu.buf); for (const [a, b] of ranges(cpu, unix)) u8.fill(0, a * PAGE, b * PAGE);   // 現在用到、存檔時沒有的頁也要歸零
  drop(cpu.buf, snap.guest); u8.set(snap.top, m.cacheBase);
  const sm = unix.srv.mem; if (sm.buffer.byteLength < m.srvBytes) sm.grow((m.srvBytes - sm.buffer.byteLength) / 65536);
  new Uint8Array(sm.buffer).fill(0); drop(sm.buffer, snap.srv);
  if (unix.u.__stack_pointer && m.unixSP !== null) unix.u.__stack_pointer.value = m.unixSP;
  put(unix, UNIX, s.unix); put(unix.srv, WSRV, s.srv); put(unix.ctx, WSRV, s.ctx); unix.guiState.set(s.gui); unix.srv.libcState.set(s.libcSrv); unix.ctx.libcState.set(s.libcCtx);
  hostState.set(s.host); fs.__state.set(opts.fs ? opts.fs(s.fs) : s.fs); cpu.runState.set(s.run);
  if (!opts.keepOverlays) for (const o of s.overlays) { const t = ext.get('ov:' + o.mount); t.whiteouts = o.whiteouts; t.patches = o.patches; }
  cpu.smcPages = s.smcPages; if (cpu.smcProt && s.smcRo) { cpu.smcProt.ro.set(s.smcRo); cpu.smcProt.epoch++; }
  for (const p of parts) p.load(s.parts[p.name]);
  accelRestore(cpu, m.accel);
  cpu.fpu = null; cpu._mirrorSnap = null; cpu.fpuMirrorIn(); cpu.fpu.fip = m.fip; cpu.fpu.fdp = m.fdp;   // 這兩欄不在鏡像裡（fnstenv、fsave 會寫出）
  normalize(cpu);
  if (m.time.v !== undefined) { if (!globalThis.__wineVclock) throw new Error('這份存檔用虛擬時鐘做的'); globalThis.__wineVclock.set(m.time.v); } else shiftClock(m.time.d, m.time.p);
  return m.eip;
}

// ---- 單一檔案 ----
const MAGIC = 'WSAVE1\n\0';
// 一段一段給（寫檔時不必先接成一大塊）
function toChunks(snap) {
  const secs = [snap.guest.pages, snap.guest.data, snap.srv.pages, snap.srv.data, snap.top, ...snap.blobs].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  const head = new TextEncoder().encode(JSON.stringify({ meta: snap.meta, graph: snap.graph, lens: secs.map((x) => x.length) })), out = new Uint8Array(12 + head.length);
  for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i); new DataView(out.buffer).setUint32(8, head.length, true); out.set(head, 12); return [out, ...secs.filter((x) => x.length)];
}
function toBytes(snap) {
  const c = toChunks(snap), out = new Uint8Array(c.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of c) { out.set(x, at); at += x.length; } return out;
}
const headOf = (b) => { for (let i = 0; i < 8; i++) if (b[i] !== MAGIC.charCodeAt(i)) throw new Error('不是存檔檔案'); const n = new DataView(b.buffer, b.byteOffset).getUint32(8, true); return { n, h: JSON.parse(new TextDecoder().decode(b.subarray(12, 12 + n))) }; };
/** 只看說明（版本、程式），不解內容 */
const peek = (b) => headOf(b).h.meta;
function fromBytes(b) {
  const { n, h } = headOf(b); let at = 12 + n; if (at + h.lens.reduce((q, x) => q + x, 0) !== b.length) throw new Error('存檔檔案不完整');
  const secs = h.lens.map((l) => { const x = b.slice(at, at + l); at += l; return x; }), u32 = (x) => new Uint32Array(Uint8Array.from(x).buffer);
  return { meta: h.meta, graph: h.graph, guest: { pages: u32(secs[0]), data: secs[1] }, srv: { pages: u32(secs[2]), data: secs[3] }, top: secs[4], blobs: secs.slice(5) };
}
module.exports = { VERSION, SHIM_ABI, LATE, fillMissing, blocked, save, load, toBytes, toChunks, fromBytes, peek, encode, decode, ranges, accelList, accelRestore };
