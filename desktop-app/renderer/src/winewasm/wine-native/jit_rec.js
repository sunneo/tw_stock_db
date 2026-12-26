// 插入式錄製（DESIGN.wine-savestate.md 甲）：開始時丟掉現有翻譯，之後翻出來的區塊都帶記錄碼；停止時丟掉錄製版、換回一般版。
// 記錄碼的加法是改寫翻譯器產生的 wasm：每個記憶體讀寫指令換成「記一筆再做原本那件事」的輔助函式，區塊起點由翻譯器放標記。
// 沒開時翻譯器的產物一個位元組都不變（jit_rec.test.js），也不佔用任何執行時間。
//
// 每筆 16 位元組：u32 種類、u32 位址、u32 值低、u32 值高。種類：1＝區塊（位址＝區塊 eip）、2＝直譯一條指令（位址＝eip）、3＝翻譯碼裡逃回直譯器的一條（已含在區塊次數內）、
//   0xfc0a／0xfc0b＝整段複製／填值（值低＝來源或填入值，值高＝長度），其餘＝wasm 的讀寫指令碼（見 KIND）。
// 注意：記到的是「產生碼實際做的存取」。翻譯器會省掉重複的讀取，成語改寫會把整個迴圈併成一筆；直譯的指令只有 eip，沒有存取。
'use strict';
const E = require('../wasm_emit.js');
const BLOCK = 1, INTERP = 2, ESC = 3, COPY = 0xfc0a, FILL = 0xfc0b, MARK = 0x5245434b;
const T = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };
// 指令碼 → [寫入？, 值的型別, 位元組數, 名稱]
const KIND = { 0x28: [0, 'i32', 4], 0x29: [0, 'i64', 8], 0x2a: [0, 'f32', 4], 0x2b: [0, 'f64', 8], 0x2c: [0, 'i32', 1], 0x2d: [0, 'i32', 1], 0x2e: [0, 'i32', 2], 0x2f: [0, 'i32', 2],
  0x36: [1, 'i32', 4], 0x37: [1, 'i64', 8], 0x38: [1, 'f32', 4], 0x39: [1, 'f64', 8], 0x3a: [1, 'i32', 1], 0x3b: [1, 'i32', 2] };
const cat = (...a) => [].concat(...a);
const vec = (list) => cat(E.uleb(list.length), ...list);

function leb(b, p) { let r = 0, s = 0, c; do { c = b[p++]; r |= (c & 127) << s; s += 7; } while (c & 128); return [r >>> 0, p]; }
const skipLeb = (b, p) => { while (b[p++] & 128); return p; };
function sleb32(b, p) { let r = 0, s = 0, c; do { c = b[p++]; r |= (c & 127) << s; s += 7; } while (c & 128); if (s < 32 && (c & 64)) r |= -1 << s; return [r | 0, p]; }
// 指令長度（只跨過立即值）
function next(b, p) {
  const o = b[p++];
  if (o === 0x02 || o === 0x03 || o === 0x04 || o === 0x0c || o === 0x0d || o === 0x10 || (o >= 0x20 && o <= 0x26) || o === 0x3f || o === 0x40 || o === 0x41 || o === 0x42 || o === 0xd0 || o === 0xd2) return skipLeb(b, p);
  if (o === 0x0e) { let n; [n, p] = leb(b, p); for (let i = 0; i <= n; i++) p = skipLeb(b, p); return p; }
  if (o === 0x11 || (o >= 0x28 && o <= 0x3e)) return skipLeb(b, skipLeb(b, p));
  if (o === 0x43) return p + 4; if (o === 0x44) return p + 8;
  if (o === 0x1c) { let n; [n, p] = leb(b, p); return p + n; }
  if (o === 0xfc) { let k; [k, p] = leb(b, p); return k < 8 ? p : k === 10 ? p + 2 : k === 11 ? p + 1 : k === 9 || k === 13 || k >= 15 ? skipLeb(b, p) : skipLeb(b, skipLeb(b, p)); }
  if (o === 0xfe) { let k; [k, p] = leb(b, p); return k === 3 ? p + 1 : skipLeb(b, skipLeb(b, p)); }
  if (o === 0xfd) throw new Error('錄製：不支援向量指令');
  return p;
}
// 改寫一個區塊模組。ring＝{ idxAddr, base, mask, limit（這個位址以上是狀態區，不記）, mem（要不要記讀寫） }
function instrument(bytes, ring) {
  const b = bytes, secs = []; let p = 8;
  while (p < b.length) { const id = b[p++]; let n; [n, p] = leb(b, p); secs.push([id, p, p + n]); p += n; }
  const sec = (id) => secs.find((s) => s[0] === id);
  let q, nTypes, nImpFn = 0, nFn;
  [nTypes, q] = leb(b, sec(1)[1]); const typeBody = b.subarray(q, sec(1)[2]);
  { let n; [n, q] = leb(b, sec(2)[1]); for (let i = 0; i < n; i++) { for (let k = 0; k < 2; k++) { let l; [l, q] = leb(b, q); q += l; }
    const kind = b[q++]; if (kind === 0) { nImpFn++; q = skipLeb(b, q); } else if (kind === 3) q += 2; else { if (kind === 1) q++; const fl = b[q++]; q = skipLeb(b, q); if (fl & 1) q = skipLeb(b, q); } } }
  [nFn, q] = leb(b, sec(3)[1]); const fnBody = b.subarray(q, sec(3)[2]);
  const types = [], fnTypes = [], codes = [], o = E.op, first = nImpFn + nFn;
  const type = (params, res) => { const t = [0x60, ...vec(params.map((x) => [T[x]])), ...vec(res.map((x) => [T[x]]))], k = t.join(); let i = types.findIndex((x) => x.join() === k); if (i < 0) { i = types.length; types.push(t); } return nTypes + i; };
  const add = (params, res, locals, body) => { fnTypes.push(type(params, res)); const c = cat(vec(locals.map((x) => [1, T[x]])), body, [0x0b]); codes.push(cat(E.uleb(c.length), c)); return first + codes.length - 1; };
  const g = o.local_get;
  // rec(種類, 位址, 值)
  const rec = add(['i32', 'i32', 'i64'], [], ['i32', 'i32'], cat(
    g(0), o.i32_const(BLOCK), o.i32_ne, g(1), o.i32_const(ring.limit | 0), o.i32_ge_u, o.i32_and, o.if_void, o.ret, o.end,
    o.i32_const(ring.idxAddr | 0), o.i32_load(0), o.local_tee(3), o.i32_const(ring.mask | 0), o.i32_and, o.i32_const(ring.base | 0), o.i32_add, o.local_set(4),
    g(4), g(0), o.i32_store(0), g(4), g(1), o.i32_store(4), g(4), g(2), o.i64_store(8),
    o.i32_const(ring.idxAddr | 0), g(3), o.i32_const(16), o.i32_add, o.i32_store(0)));
  const helpers = new Map();
  const to64 = { i32: o.i64_extend_i32_u, i64: [], f32: cat([0xbc], o.i64_extend_i32_u), f64: [0xbd] };
  const helper = (code, off) => {
    const k = code + ':' + off; let f = helpers.get(k); if (f !== undefined) return f;
    if (code === COPY || code === FILL) f = add(['i32', 'i32', 'i32'], [], [], cat(o.i32_const(code), g(0), g(1), o.i64_extend_i32_u, g(2), o.i64_extend_i32_u, o.i64_const(32), o.i64_shl, o.i64_or, o.call(rec), g(0), g(1), g(2), code === COPY ? o.memory_copy : o.memory_fill));
    else {
      const [w, t] = KIND[code], ea = off ? cat(g(0), o.i32_const(off | 0), o.i32_add) : g(0), acc = cat([code, 0], E.uleb(off));
      f = w ? add(['i32', t], [], [], cat(o.i32_const(code), ea, g(1), to64[t], o.call(rec), g(0), g(1), acc))
        : add(['i32'], [t], [t], cat(g(0), acc, o.local_set(1), o.i32_const(code), ea, g(1), to64[t], o.call(rec), g(1)));
    }
    helpers.set(k, f); return f;
  };
  const markBytes = cat(o.i32_const(MARK), o.drop, o.drop), isMark = (at) => markBytes.every((v, i) => b[at + i] === v);
  let n; [n, q] = leb(b, sec(10)[1]); const outCodes = []; const st = { blocks: 0, accesses: 0 };
  for (let fi = 0; fi < n; fi++) {
    let len; [len, q] = leb(b, q); const end = q + len;
    if (fi > 0) { outCodes.push(cat(E.uleb(len), Array.from(b.subarray(q, end)))); q = end; continue; }   // 只改寫區塊本體；共用的檢查函式只讀權限表
    let c = q, ng; [ng, c] = leb(b, c); for (let i = 0; i < ng; i++) c = skipLeb(b, c) + 1;
    const chunks = []; let keep = q, constAddr = null, size = 0;
    const flush = (to) => { if (to > keep) { chunks.push(b.subarray(keep, to)); size += to - keep; } }, put = (x) => { chunks.push(x); size += x.length; };
    while (c < end) {
      const e = next(b, c), op = b[c]; let ca = null;
      if (op === 0x41) {
        const [v] = sleb32(b, c + 1);
        if (isMark(e)) { flush(c); put(cat(o.i32_const(BLOCK), o.i32_const(v), o.i64_const(0), o.call(rec))); keep = c = e + markBytes.length; st.blocks++; constAddr = null; continue; }
        ca = v >>> 0;
      } else if (ring.mem && KIND[op] && !(KIND[op][0] === 0 && constAddr !== null && constAddr >= ring.limit)) {
        const [off] = leb(b, skipLeb(b, c + 1)); flush(c); put(o.call(helper(op, off))); keep = e; st.accesses++;
      } else if (ring.mem && op === 0xfc && (b[c + 1] === 10 || b[c + 1] === 11)) { flush(c); put(o.call(helper(0xfc00 | b[c + 1], 0))); keep = e; st.accesses++; }
      constAddr = ca; c = e;
    }
    flush(end); const body = new Uint8Array(size); let at = 0; for (const x of chunks) { body.set(x, at); at += x.length; }
    outCodes.push([E.uleb(size), body]); q = end;
  }
  const parts = [b.subarray(0, 8)], push = (id, ...xs) => { let l = 0; for (const x of xs) l += x.length; parts.push(Uint8Array.from([id, ...E.uleb(l)]), ...xs.map((x) => (x instanceof Uint8Array ? x : Uint8Array.from(x)))); };
  for (const [id, s, e] of secs) {
    if (id === 1) push(1, E.uleb(nTypes + types.length), typeBody, cat(...types));
    else if (id === 3) push(3, E.uleb(nFn + fnTypes.length), fnBody, cat(...fnTypes.map((x) => E.uleb(x))));
    else if (id === 10) push(10, E.uleb(n + codes.length), ...outCodes[0], ...outCodes.slice(1), cat(...codes));
    else push(id, b.subarray(s, e));
  }
  let l = 0; for (const x of parts) l += x.length; const out = new Uint8Array(l); let at = 0; for (const x of parts) { out.set(x, at); at += x.length; }
  out.recStats = st; return out;
}

// start(cpu, { base, size（2 的次方）, mem, onChunk(Uint32Array) })。drain() 要在緩衝寫滿前呼叫（切片之間、系統呼叫時）；來不及的筆數記在 stats.lost。
function start(cpu, opts) {
  if (cpu.jitRec) throw new Error('已在錄製');
  if (!cpu.jit || !cpu.jitFactory) throw new Error('翻譯器沒開');
  if (cpu.batchCompile) throw new Error('錄製不支援整批編譯');
  const { base, size } = opts, mem = opts.mem !== false; if (size & (size - 1) || size < 4096) throw new Error('緩衝大小要是 2 的次方');
  const IDX = 126, ring = { idxAddr: cpu.stateBase + 4 * IDX, base, mask: size - 1, limit: cpu.cacheBase, mem };
  const u32 = new Uint32Array(cpu.buf), stats = { records: 0, lost: 0, modules: 0, blocks: 0, accesses: 0, interp: 0, esc: 0 };
  let last = 0; cpu.S[IDX] = 0;
  const drain = () => {
    const now = cpu.S[IDX] >>> 0; let n = (now - last) >>> 0; if (!n) return;
    if (n > size) { stats.lost += (n - size) / 16; n = size; }
    let p = (now - n) & (size - 1); stats.records += n / 16;
    while (n) { const k = Math.min(n, size - p); if (opts.onChunk) opts.onChunk(u32.subarray((base + p) >>> 2, (base + p + k) >>> 2)); n -= k; p = 0; }
    last = now;
  };
  const saved = { threshold: cpu.threshold, deferInstr: cpu.deferInstr, compileCount: new Map(cpu.compileCount), badEips: cpu.badEips ? new Set(cpu.badEips) : null };
  const ownStep = Object.prototype.hasOwnProperty.call(cpu, 'step'), step = cpu.step;
  cpu.step = (eip) => { const i = cpu.S[IDX] >>> 0, a = (base + (i & (size - 1))) >>> 2; const esc = cpu.jitRec.esc; cpu.jitRec.esc = false; u32[a] = esc ? ESC : INTERP; u32[a + 1] = eip; u32[a + 2] = u32[a + 3] = 0; cpu.S[IDX] = (i + 16) | 0; stats[esc ? 'esc' : 'interp']++; return step.call(cpu, eip); };
  cpu.jitRec = { key: [base, size, mem ? 1 : 0].join(), stats, drain, instrument(bytes) { const r = instrument(bytes, ring); stats.modules++; stats.blocks += r.recStats.blocks; stats.accesses += r.recStats.accesses; return r; } };
  cpu.threshold = opts.threshold || 1; cpu.flushCache('rec');
  return { stats, drain, stop() {
    drain(); cpu.jitRec = null; delete cpu.jitRec; if (ownStep) cpu.step = step; else delete cpu.step;
    cpu.threshold = saved.threshold; cpu.deferInstr = saved.deferInstr; cpu.compileCount = saved.compileCount; if (saved.badEips) cpu.badEips = saved.badEips;
    cpu.S[IDX] = 0; cpu.flushCache('rec'); u32.fill(0, base >>> 2, (base + size) >>> 2); return stats;
  } };
}
// 統計用的收集器：區塊次數、直譯次數、各種存取的次數與位元組、碰到的頁
function counter() {
  const c = { blocks: new Map(), interp: new Map(), esc: new Map(), reads: 0, readBytes: 0, writes: 0, writeBytes: 0, bulk: 0, bulkBytes: 0, readPages: new Set(), writePages: new Set(), perBlock: new Map() }; let cur = 0;
  c.onChunk = (r) => { for (let i = 0; i < r.length; i += 4) {
    const k = r[i], a = r[i + 1];
    if (k === BLOCK) { cur = a; c.blocks.set(a, (c.blocks.get(a) || 0) + 1); continue; }
    if (k === INTERP) { cur = a; c.interp.set(a, (c.interp.get(a) || 0) + 1); continue; }
    if (k === ESC) { c.esc.set(a, (c.esc.get(a) || 0) + 1); continue; }
    let pb = c.perBlock.get(cur); if (!pb) c.perBlock.set(cur, pb = [0, 0]);
    if (k === COPY || k === FILL) { c.bulk++; c.bulkBytes += r[i + 3]; pb[1] += r[i + 3]; continue; }
    const d = KIND[k]; if (!d) throw new Error('錄製緩衝內容不對：種類 ' + k);
    if (d[0]) { c.writes++; c.writeBytes += d[2]; pb[1] += d[2]; c.writePages.add(a >>> 12); } else { c.reads++; c.readBytes += d[2]; pb[0] += d[2]; c.readPages.add(a >>> 12); }
  } };
  return c;
}
module.exports = { start, instrument, counter, KIND, BLOCK, INTERP, ESC, COPY, FILL };
