'use strict';
// wasm 的反組譯與動態計數（開發工具，見 README.md）。
// instrument(bytes, o)：在每個直線段開頭插一個計數器（寫在模組自己的線性記憶體 o.base 起、每段 4 位元組），回傳新的 bytes；段的靜態組成記在 o.segs。
// 段的次數 × 靜態組成 ＝ 精確的動態指令數。計數碼本身不算在內，翻譯器放的區塊記號也不算。
const NM = { 0: 'unreachable', 1: 'nop', 2: 'block', 3: 'loop', 4: 'if', 5: 'else', 0x0b: 'end', 0x0c: 'br', 0x0d: 'br_if', 0x0e: 'br_table', 0x0f: 'return', 0x10: 'call', 0x11: 'call_indirect', 0x12: 'return_call', 0x13: 'return_call_indirect', 0x1a: 'drop', 0x1b: 'select', 0x1c: 'select_t', 0x20: 'local.get', 0x21: 'local.set', 0x22: 'local.tee', 0x23: 'global.get', 0x24: 'global.set', 0x3f: 'memory.size', 0x40: 'memory.grow', 0x41: 'i32.const', 0x42: 'i64.const', 0x43: 'f32.const', 0x44: 'f64.const' };
'i32.load i64.load f32.load f64.load i32.load8_s i32.load8_u i32.load16_s i32.load16_u i64.load8_s i64.load8_u i64.load16_s i64.load16_u i64.load32_s i64.load32_u i32.store i64.store f32.store f64.store i32.store8 i32.store16 i64.store8 i64.store16 i64.store32'.split(' ').forEach((n, i) => { NM[0x28 + i] = n; });
('i32.eqz i32.eq i32.ne i32.lt_s i32.lt_u i32.gt_s i32.gt_u i32.le_s i32.le_u i32.ge_s i32.ge_u i64.eqz i64.eq i64.ne i64.lt_s i64.lt_u i64.gt_s i64.gt_u i64.le_s i64.le_u i64.ge_s i64.ge_u f32.eq f32.ne f32.lt f32.gt f32.le f32.ge f64.eq f64.ne f64.lt f64.gt f64.le f64.ge '
+ 'i32.clz i32.ctz i32.popcnt i32.add i32.sub i32.mul i32.div_s i32.div_u i32.rem_s i32.rem_u i32.and i32.or i32.xor i32.shl i32.shr_s i32.shr_u i32.rotl i32.rotr i64.clz i64.ctz i64.popcnt i64.add i64.sub i64.mul i64.div_s i64.div_u i64.rem_s i64.rem_u i64.and i64.or i64.xor i64.shl i64.shr_s i64.shr_u i64.rotl i64.rotr '
+ 'f32.abs f32.neg f32.ceil f32.floor f32.trunc f32.nearest f32.sqrt f32.add f32.sub f32.mul f32.div f32.min f32.max f32.copysign f64.abs f64.neg f64.ceil f64.floor f64.trunc f64.nearest f64.sqrt f64.add f64.sub f64.mul f64.div f64.min f64.max f64.copysign '
+ 'i32.wrap i32.trunc_f32_s i32.trunc_f32_u i32.trunc_f64_s i32.trunc_f64_u i64.extend_s i64.extend_u i64.trunc_f32_s i64.trunc_f32_u i64.trunc_f64_s i64.trunc_f64_u f32.convert_i32_s f32.convert_i32_u f32.convert_i64_s f32.convert_i64_u f32.demote f64.convert_i32_s f64.convert_i32_u f64.convert_i64_s f64.convert_i64_u f64.promote i32.reinterpret i64.reinterpret f32.reinterpret f64.reinterpret i32.extend8_s i32.extend16_s i64.extend8_s i64.extend16_s i64.extend32_s').split(' ').forEach((n, i) => { NM[0x45 + i] = n; });
const MARK = 0x5245434b;
function leb(b, p) { let r = 0, s = 0, c; do { c = b[p++]; r += (c & 127) * 2 ** s; s += 7; } while (c & 128); return [r, p]; }
function sleb(b, p) { let r = 0n, s = 0n, c; do { c = b[p++]; r |= BigInt(c & 127) << s; s += 7n; } while (c & 128); if (c & 64) r -= 1n << s; return [r, p]; }
const uleb = (v) => { const o = []; do { let c = v % 128; v = Math.floor(v / 128); if (v) c |= 128; o.push(c); } while (v); return o; };
const slebE = (v) => { const o = []; v |= 0; for (;;) { const c = v & 127; v >>= 7; if ((v === 0 && !(c & 64)) || (v === -1 && (c & 64))) { o.push(c); return o; } o.push(c | 128); } };
/** 解一條：{ op, name, a（立即值）, off, next } */
function decode(b, p) {
  const op = b[p++], r = { op, name: NM[op] || 'op_' + op.toString(16) };
  if (op === 2 || op === 3 || op === 4) { if (b[p] === 0x40 || b[p] >= 0x6f) p++; else [r.a, p] = leb(b, p); }
  else if (op === 0x0c || op === 0x0d || op === 0x10 || op === 0x12 || (op >= 0x20 && op <= 0x26) || op === 0xd2) [r.a, p] = leb(b, p);
  else if (op === 0x0e) { let n; [n, p] = leb(b, p); r.a = []; for (let i = 0; i <= n; i++) { let v; [v, p] = leb(b, p); r.a.push(v); } }
  else if (op === 0x11 || op === 0x13) { [r.a, p] = leb(b, p); let t; [t, p] = leb(b, p); }
  else if (op >= 0x28 && op <= 0x3e) { [r.al, p] = leb(b, p); [r.off, p] = leb(b, p); }
  else if (op === 0x3f || op === 0x40 || op === 0xd0) p++;
  else if (op === 0x41) { let v; [v, p] = sleb(b, p); r.a = Number(v); } else if (op === 0x42) [r.a, p] = sleb(b, p);
  else if (op === 0x43) { r.a = new DataView(b.buffer, b.byteOffset + p).getFloat32(0, true); p += 4; } else if (op === 0x44) { r.a = new DataView(b.buffer, b.byteOffset + p).getFloat64(0, true); p += 8; }
  else if (op === 0x1c) { let n; [n, p] = leb(b, p); p += n; }
  else if (op === 0xfc) { let k; [k, p] = leb(b, p); r.name = k < 8 ? 'trunc_sat' : k === 10 ? 'memory.copy' : k === 11 ? 'memory.fill' : 'fc_' + k; if (k === 10) p += 2; else if (k === 11) p++; else if (k >= 8) throw new Error('沒支援 fc ' + k); }
  else if (op === 0xfe) { let k; [k, p] = leb(b, p); r.name = 'atomic_' + k.toString(16); if (k === 3) p++; else { [r.al, p] = leb(b, p); [r.off, p] = leb(b, p); } r.atomic = true; }
  else if (op === 0xfd) { let k; [k, p] = leb(b, p); r.name = 'simd_' + k; r.simd = k; if (k <= 11 || k === 92 || k === 93) { [r.al, p] = leb(b, p); [r.off, p] = leb(b, p); } else if (k === 12 || k === 13) p += 16; else if (k >= 21 && k <= 34) p++; else if (k >= 84 && k <= 91) { [r.al, p] = leb(b, p); [r.off, p] = leb(b, p); p++; } }
  r.next = p; return r;
}
// 種類。「工作」＝機器真的要做事的；搬區域變數、常數、結構標記另計（最佳化編譯器會消掉大半）
function kindOf(o) {
  const n = o.name, c = o.op;
  if (n === 'block' || n === 'loop' || n === 'end' || n === 'else' || n === 'nop') return '結構標記';
  if (n.startsWith('local.')) return '區域變數'; if (n.endsWith('.const')) return '常數'; if (n === 'drop') return '結構標記';
  if (c === 0xfd) return o.simd <= 11 || (o.simd >= 84 && o.simd <= 93) ? '記憶體' : '向量';
  if ((c >= 0x28 && c <= 0x3e) || o.atomic) return '記憶體'; if (n.startsWith('memory.')) return '整段複製填值';
  if (/^(br|br_if|br_table|if|return)$/.test(n)) return '分支'; if (/call/.test(n)) return '呼叫';
  if (n === 'select' || n === 'select_t') return '選擇';
  if (/reinterpret/.test(n)) return '位元轉型'; if (/trunc_f|convert|demote|promote|trunc_sat/.test(n)) return '浮點轉換';
  if (/^f(32|64)\.(eq|ne|lt|gt|le|ge)$/.test(n)) return '浮點比較'; if (/^f(32|64)/.test(n)) return '浮點運算';
  if (/^i(32|64)\.(eqz|eq|ne|lt|gt|le|ge)/.test(n)) return '整數比較'; if (/^i(32|64)/.test(n)) return '整數運算'; return '其他';
}
const WORK = new Set(['記憶體', '整段複製填值', '分支', '呼叫', '選擇', '位元轉型', '浮點轉換', '浮點比較', '浮點運算', '整數比較', '整數運算', '向量', '其他']);
const isStore = (o) => (o.op >= 0x36 && o.op <= 0x3e) || (o.op === 0xfd && (o.simd === 11 || (o.simd >= 88 && o.simd <= 91)));
function sections(b) { const l = []; let p = 8; while (p < b.length) { const id = b[p++]; let n; [n, p] = leb(b, p); l.push([id, p, p + n]); p += n; } return l; }
function parse(b) {   // 函式本體的範圍與名稱
  const secs = sections(b), code = secs.find((s) => s[0] === 10); let [n, q] = leb(b, code[1]), nImp = 0; const imp = [], fns = [], types = []; const t = secs.find((s) => s[0] === 1), im = secs.find((s) => s[0] === 2), fs = secs.find((s) => s[0] === 3), fnT = [];
  { let [k, p] = leb(b, t[1]); while (k--) { p++; const v = []; for (let j = 0; j < 2; j++) { let c; [c, p] = leb(b, p); v.push(c); p += c; } types.push(v); } }
  if (im) { let [k, p] = leb(b, im[1]); while (k--) { const s = []; for (let j = 0; j < 2; j++) { let l; [l, p] = leb(b, p); s.push(Buffer.from(b.subarray(p, p + l)).toString()); p += l; } const kd = b[p++]; if (kd === 0) { let ty; [ty, p] = leb(b, p); fnT.push(ty); imp.push(s.join('.')); nImp++; } else if (kd === 3) p += 2; else { if (kd === 1) p++; const fl = b[p++]; let x; [x, p] = leb(b, p); if (fl & 1) [x, p] = leb(b, p); } } }
  { let [k, p] = leb(b, fs[1]); while (k--) { let ty; [ty, p] = leb(b, p); fnT.push(ty); } }
  while (n--) { let len; [len, q] = leb(b, q); const start = q, end = q + len; let [g, c] = leb(b, q), nl = 0; const loc = []; while (g--) { let k; [k, c] = leb(b, c); nl += k; loc.push([k, b[c++]]); } fns.push({ start, body: c, end, nLocals: nl, loc }); q = end; }
  return { secs, code, imp, nImp, fns, types, fnT };
}
/* 翻譯碼每條指令的用途。以「敘述」為單位（到寫區域變數、寫記憶體、分支為止），看它寫到哪個區域變數、碰哪一格狀態。
 * 區域變數編號見 x86_jit.js 檔頭：0–7 暫存器、8–11 旗標、18 目前區塊、20 燃料、23/24 奇偶旗標、29–49 浮點鏡像暫存、50 權限檢查的位址 */
function purposes(ops, o) {
  const lab = new Array(ops.length).fill(null); let from = 0;
  for (let i = 0; i < ops.length; i++) {   // 權限檢查：從算頁號起，到越界呼叫（或併入 15 號旗標）為止
    if (ops[i].op === 0x20 && ops[i].a === 50 && ops[i + 1] && ops[i + 1].op === 0x41 && ops[i + 2].op === 0x6b) {
      let j = i; while (j < ops.length && !(ops[j].name === 'unreachable' && ops[j + 1].name === 'end') && !(ops[j].op === 0x21 && ops[j].a === 15)) j++;
      if (ops[j].name === 'unreachable') j++; for (let k = i; k <= j; k++) lab[k] = '權限檢查'; i = j;
    }
  }
  const stop = (x) => x.op === 0x21 || x.op === 0x22 || isStore(x) || /^(if|else|end|br|br_if|br_table|return|unreachable|drop|block|loop|call|call_indirect|return_call|return_call_indirect)$/.test(x.name) || x.name.startsWith('memory.');
  for (let i = 0; i < ops.length; i++) {
    if (lab[i]) { from = i + 1; continue; } if (!stop(ops[i])) continue;
    const q = ops.slice(from, i + 1), e = ops[i], tgt = e.op === 0x21 || e.op === 0x22 ? e.a : -1, uses = (a, b) => q.some((x) => x.op === 0x20 && x.a >= a && x.a <= b), has = (re) => q.some((x) => re.test(x.name));
    const slots = q.filter((x) => x.op === 0x41 && (x.a >>> 0) >= o.cacheBase && (x.a >>> 0) < o.top).map((x) => (x.a >>> 0) >= o.protBase ? -2 : (x.a >>> 0) >= o.stateBase ? ((x.a >>> 0) - o.stateBase) >> 2 : -1);
    let l = '指令本體';
    if (slots.some((s) => s >= 64 && s < 118)) l = '浮點鏡像'; else if (slots.some((s) => s === 14) || tgt === 20 || (uses(20, 20) && !uses(0, 7))) l = '燃料'; else if (slots.some((s) => s === 12 || s === 13 || s === -1)) l = '換模組';
    else if (slots.some((s) => (s >= 0 && s <= 11) || s === 18)) l = '進出模組搬暫存器'; else if (slots.some((s) => s === -2)) l = '權限檢查';
    else if (tgt === 18 || tgt === 16 || uses(18, 18) || uses(16, 16) || e.name === 'br_table' || /call_indirect/.test(e.name)) l = '換區塊';
    else if ((tgt >= 8 && tgt <= 11) || tgt === 23 || tgt === 24 || uses(8, 11) || uses(23, 24)) l = '旗標';
    else if (has(/^f(32|64)\.(abs|eq|ne|lt|gt|le|ge)|reinterpret/)) l = '浮點範圍檢查'; else if (has(/^f(32|64)\./)) l = '浮點本體';
    else if ((tgt >= 29 && tgt <= 49) || tgt === 51 || uses(29, 49) || uses(51, 51) || (tgt === 15 && uses(15, 15)) || (uses(15, 15) && e.name === 'if')) l = '浮點鏡像';
    for (let k = from; k <= i; k++) lab[k] = l; from = i + 1;
  }
  return lab;
}
/** o：{ base, segs:[], stateBase, protBase, cacheBase, top（記憶體總長）, tag, purpose }。位址分類：小小的符號堆疊追常數，≥cacheBase 的就是翻譯器自己的資料 */
function instrument(b, o) {
  const m = parse(b), bodies = [];
  m.fns.forEach((f, fi) => {
    const ops = []; for (let q = f.body; q < f.end;) { const x = decode(b, q); ops.push(x); q = x.next; } const lab = o.purpose ? (fi > 0 ? ops.map(() => '共用檢查函式') : purposes(ops, o)) : null; let oi = -1;
    const out = []; let keep = f.body, p = f.body, seg = null, eip = null, st = []; const pop = () => (st.length ? st.pop() : null);
    const open = () => { seg = { id: o.segs.length, tag: o.tag, fn: fi, get eip() { return this._e; }, _e: eip, k: {}, mem: {}, names: {}, use: {}, useM: {} }; o.segs.push(seg); const a = slebE(o.base + 4 * seg.id); out.push(b.subarray(keep, p)); keep = p; out.push(Uint8Array.from([0x41, ...a, 0x41, ...a, 0x28, 2, 0, 0x41, 1, 0x6a, 0x36, 2, 0])); };
    out.push(b.subarray(f.start, f.body)); let need = true;
    while (p < f.end) {
      const i = ops[++oi];
      if (i.op === 0x41) { const j = decode(b, i.next); if (j.op === 0x41 && j.a === MARK) { eip = i.a >>> 0; out.push(b.subarray(keep, p)); p = decode(b, decode(b, j.next).next).next; keep = p; need = true; oi += 3; continue; } }
      if (need && !(i.op === 0x0b || i.op === 5)) { open(); need = false; st = []; }
      if (seg && !need) {
        const k = kindOf(i); seg.k[k] = (seg.k[k] || 0) + 1; seg.names[i.name] = (seg.names[i.name] || 0) + 1; if (lab && WORK.has(k)) { const u = lab[oi] || '其他'; seg.use[u] = (seg.use[u] || 0) + 1; if (k === '記憶體') seg.useM[u] = (seg.useM[u] || 0) + 1; }
        if (k === '記憶體') { const s = isStore(i); if (s) pop(); const a = pop(), ea = (a || 0) + (i.off || 0) >>> 0; const w = ea >= o.top ? '遊戲' : ea >= o.protBase ? '權限表' : ea >= o.stateBase ? '狀態區' : ea >= o.cacheBase ? '返回快取' : '遊戲'; const key = w + (s ? '寫' : '讀'); seg.mem[key] = (seg.mem[key] || 0) + 1; if (w === '狀態區') { const sl = 's' + ((ea - o.stateBase) >> 2) + (s ? 'w' : 'r'); (seg.slots = seg.slots || {})[sl] = (seg.slots[sl] || 0) + 1; } if (!s) st.push(null); }
        else if (i.op === 0x41) st.push(i.a >>> 0); else if (i.op === 0x20 || i.op === 0x23) st.push(null); else if (i.op === 0x21 || i.op === 0x24 || i.op === 0x1a || i.op === 0x0d || i.op === 4) pop(); else if (i.op === 0x22) { /* 不變 */ } else if (i.op === 0x6a) { const x = pop(), y = pop(); { const v = x !== null && y !== null ? (x + y) >>> 0 : x || y; st.push(v !== null && v >= o.top ? null : v); } }
        else if (i.op === 0x1b) { pop(); pop(); pop(); st.push(null); } else if (k === '常數') st.push(null);
        else if (i.op === 0x45 || i.op === 0x50 || (i.op >= 0x67 && i.op <= 0x69) || (i.op >= 0x79 && i.op <= 0x7b) || (i.op >= 0x8b && i.op <= 0x91) || (i.op >= 0x99 && i.op <= 0x9f) || (i.op >= 0xa7 && i.op <= 0xc4)) { pop(); st.push(null); }
        else if (i.op >= 0x46 && i.op <= 0xa6) { pop(); pop(); st.push(null); } else if (k === '呼叫' || k === '整段複製填值') st = [];
      }
      p = i.next; if (/^(block|loop|if|else|end|br|br_if|br_table|return|unreachable)$/.test(i.name)) need = true;
      if (i.name === 'block') need = seg === null;   // block 開頭不是分支目標，不必另開一段
    }
    out.push(b.subarray(keep, f.end)); let n = 0; for (const x of out) n += x.length; const r = new Uint8Array(n); let at = 0; for (const x of out) { r.set(x, at); at += x.length; } bodies.push(r);
  });
  const parts = [b.subarray(0, 8)], sz = (l) => l.reduce((n, x) => n + x.length, 0);
  for (const [id, s, e] of m.secs) { if (id !== 10) { parts.push(Uint8Array.from([id, ...uleb(e - s)]), b.subarray(s, e)); continue; } const c = [Uint8Array.from(uleb(bodies.length))]; for (const x of bodies) c.push(Uint8Array.from(uleb(x.length)), x); parts.push(Uint8Array.from([10, ...uleb(sz(c))]), ...c); }
  const r = new Uint8Array(sz(parts)); let at = 0; for (const x of parts) { r.set(x, at); at += x.length; } return r;
}
/** 把計數（u32 陣列，從 base 起）乘上靜態組成。回傳 { k, mem, names, work, total, slots } */
function tally(segs, u32, base, filter) {
  const r = { k: {}, mem: {}, names: {}, slots: {}, use: {}, useM: {}, work: 0, total: 0 };
  for (const s of segs) { const n = u32[(base >>> 2) + s.id]; if (!n || (filter && !filter(s))) continue; for (const f of ['k', 'mem', 'names', 'slots', 'use', 'useM']) for (const x in s[f] || {}) r[f][x] = (r[f][x] || 0) + n * s[f][x]; for (const x in s.k) { if (x === '結構標記') continue; r.total += n * s.k[x]; if (WORK.has(x)) r.work += n * s.k[x]; } }
  return r;
}
function text(b, note) {   // 反組譯成文字
  const m = parse(b), L = []; m.fns.forEach((f, i) => { L.push(`;; 函式 ${m.nImp + i}，區域變數 ${f.nLocals}，${f.end - f.start} 位元組`); let d = 1; for (let p = f.body; p < f.end;) { const o = decode(b, p); if (o.op === 0x0b || o.op === 5) d--; const nt = note && o.op === 0x41 ? note(o.a >>> 0) : ''; L.push('  '.repeat(Math.max(0, d)) + o.name + (o.a !== undefined ? ' ' + (o.op === 0x41 && (o.a >>> 0) > 65536 ? '0x' + (o.a >>> 0).toString(16) : o.a) : '') + (o.off ? ' +0x' + o.off.toString(16) : '') + (nt ? '   ;; ' + nt : '')); if (o.op === 5 || (o.op >= 2 && o.op <= 4)) d++; p = o.next; } }); return L.join('\n');
}
module.exports = { decode, parse, instrument, tally, text, kindOf, WORK, MARK, leb, uleb, sections };
