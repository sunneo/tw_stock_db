'use strict';
/* gfx-idiom 單元測試（trace 解碼／分類器＋突變／ring）：node gfx_idiom.test.js（無相依）
 * 測試用的 trace 編碼器依 d3d9_shim.c 的 tr_* 版面獨立重寫，與解碼器互為對照。 */
const assert = require('assert');
const TF = require('./trace_format.js');
const CL = require('./classifier.js');
const RG = require('./ring.js');
const HC = require('./host_consumer.js');

let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok -', m); };

// ---- 獨立編碼器（對照 d3d9_shim.c tr_*） ----
function putU32(arr, v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); arr.push(...b); }
function buildRecord(type, payload) {
  const pad = (payload.length + 3) & ~3;
  const out = []; putU32(out, type); putU32(out, payload.length);
  const body = new Uint8Array(pad); body.set(payload); out.push(...body);
  return out;
}
function encodeTrace(recs, dropped = 0) {
  let body = []; for (const r of recs) body = body.concat(buildRecord(r.type, r.payload));
  const hdr = []; putU32(hdr, TF.MAGIC); putU32(hdr, 1); putU32(hdr, 0x80000);
  putU32(hdr, 64 + body.length); putU32(hdr, recs.length); putU32(hdr, dropped);
  putU32(hdr, recs.filter(r => r.type === 4).length);
  while (hdr.length < 64) hdr.push(0);
  return Uint8Array.from(hdr.concat(body));
}
function u32arr(vals) { const a = []; for (const v of vals) putU32(a, v); return Uint8Array.from(a); }
function clearRec() { return { type: 1, payload: u32arr([1, 0xff000000, 0x3f800000, 0, 640, 480]) }; }
function presentRec(frame) {
  const rows = [1, 2, 3, 4];
  return { type: 4, payload: u32arr([640, 4, 0xabcdef, frame, ...rows]) };
}
function textureRec() {
  const px = new Uint8Array(16); px.fill(7);
  return { type: 3, payload: Uint8Array.from([...u32arr([0, 2, 2, 21, 1, 4, 0x1234, 16]), ...px]) };
}
// 依 tr_draw 寫入順序組 draw 記錄；opts 覆寫欄位（rs 由 rsSet 指定）
function drawRec(opts = {}) {
  const prim = opts.prim ?? 4, fvf = opts.fvf ?? (0x4 | 0x100 | 0x40), stride = 28;
  const nverts = opts.nverts ?? 3, nidx = opts.nidx ?? 0;
  const parts = [];
  parts.push(u32arr([prim, nidx ? nidx / 3 : nverts / 3, stride, fvf, 640, 480, nverts, nidx,
    opts.tex0 ?? 0, opts.tex1 ?? 0]));
  parts.push(new Uint8Array(24)); // vp
  parts.push(new Uint8Array(5 * 64)); // xf
  const rs = new Uint32Array(256); for (const [k, v] of Object.entries(opts.rs || {})) rs[+k] = v;
  parts.push(u32arr(Array.from(rs)));
  parts.push(new Uint8Array(256 + 112 + 68)); // tss samp mat
  parts.push(new Uint8Array(4)); // mat 尾 u32 0
  parts.push(new Uint8Array(32)); // lightOn
  parts.push(new Uint8Array(832 + 96 + 16)); // lights clip scissor
  parts.push(new Uint8Array(nverts * stride));
  if (nidx) parts.push(u32arr(opts.idx || Array.from({ length: nidx }, (_, i) => i % nverts)));
  let total = 0; for (const p of parts) total += p.length;
  const payload = new Uint8Array(total); let o = 0; for (const p of parts) { payload.set(p, o); o += p.length; }
  return { type: 2, payload };
}

// ---- 1. 解碼：檔頭、記錄表、幀切分 ----
{
  const bytes = encodeTrace([clearRec(), drawRec(), textureRec(), presentRec(1), clearRec(), drawRec()], 2);
  const p = TF.parse(bytes);
  ok(p.ok && p.errors.length === 0, 'parse 無錯誤（有效 trace）');
  ok(p.header.records === 6 && p.header.dropped === 2 && p.header.presents === 1, '檔頭計數正確');
  ok(p.records.map(r => r.type).join(',') === '1,2,3,4,1,2', '記錄順序與型別正確');
  const fr = TF.frames(p);
  ok(fr.length === 2 && fr[0].open === false && fr[1].open === true, '幀切分：第一幀已收尾、最後一幀未收尾');
  ok(fr[0].present.frame === 1 && fr[0].present.rowHashes.join(',') === '1,2,3,4', 'present 解出 frame 與列雜湊');
  const d = TF.decodeDraw(p, p.records[1]);
  ok(d && d.prim === 4 && d.nverts === 3 && d.stride === 28 && d.fvf === 0x144, 'draw 解碼欄位正確');
  const t = TF.decodeTexture(p, p.records[2]);
  ok(t && t.w === 2 && t.bytes === 16 && t.hash === 0x1234 && t.data[0] === 7, 'texture 解碼正確');
}

// ---- 2. 解碼失敗路徑：不猜、回錯誤 ----
{
  ok(TF.parse(new Uint8Array(10)).ok === false, '過短檔頭拒收');
  const bad = encodeTrace([clearRec()]); bad[0] = 0;
  ok(TF.parse(bad).errors.includes('bad-magic'), 'magic 錯誤拒收');
  const trunc = encodeTrace([drawRec()]);
  const dv = new DataView(trunc.buffer); dv.setUint32(12, 70, true); // pos 指進記錄中間
  ok(TF.parse(trunc).ok === false, 'pos 截斷造成記錄越界時回報錯誤');
  const cut = encodeTrace([drawRec()]);
  const p = TF.parse(cut); const bad2 = new DataView(cut.buffer);
  bad2.setUint32(p.records[0].off - 8 + 4, 9999, true); // 長度欄位錯
  ok(TF.parse(cut).ok === false, '記錄長度錯誤回報錯誤');
  const badDraw = drawRec(); badDraw.payload = badDraw.payload.subarray(0, 2824 + 10);
  const p2 = TF.parse(encodeTrace([badDraw]));
  ok(TF.decodeDraw(p2, p2.records[0]) === null, 'draw 長度不一致回 null（不猜）');
}

// ---- 3. 分類器：支援案例與原因 ----
{
  const p = TF.parse(encodeTrace([drawRec()]));
  const d = TF.decodeDraw(p, p.records[0]);
  const r = CL.classifyDraw(d);
  ok(r.supported === true && r.reason === null, '基本 XYZRHW+TEX1 三角形列表：支援');
  const pIdx = TF.parse(encodeTrace([drawRec({ nverts: 4, nidx: 6, idx: [0, 1, 2, 0, 2, 3] })]));
  ok(CL.classifyDraw(TF.decodeDraw(pIdx, pIdx.records[0])).supported === true, '索引三角形：支援');
}

// ---- 4. 突變測試：每個條件改一次，必須得到對應的具體原因 ----
{
  const base = { prim: 4, fvf: 0x144, tex: [0, 0], rs: new Uint32Array(256), nverts: 3, nidx: 0 };
  // f 可改寫 d（回 undefined）或直接回傳新值（例如 null 表示無法解碼）
  const mut = (f) => { const d = JSON.parse(JSON.stringify(base)); d.rs = new Uint32Array(256); const r = f(d); return r === undefined ? d : r; };
  const cases = [
    [d => { d.prim = 5; }, CL.REASON.PRIM, 'prim 改成三角形帶'],
    [d => { d.fvf = 0x002 | 0x4 | 0x100; }, CL.REASON.FVF, 'fvf 含 XYZ（非預轉換）'],
    [d => { d.fvf = 0x040 | 0x100; }, CL.REASON.FVF, 'fvf 缺 XYZRHW'],
    [d => { d.fvf = 0x004 | 0x040; }, CL.REASON.FVF, 'fvf 缺 TEX1'],
    [d => { d.tex = [0, 9]; }, CL.REASON.STAGE1, '第二貼圖階段被綁'],
    [d => { d.rs[CL.RS.LIGHTING] = 1; }, CL.REASON.LIGHTING, '光照開'],
    [d => { d.rs[CL.RS.ALPHABLENDENABLE] = 1; }, CL.REASON.ALPHA_BLEND, 'alpha 混合開'],
    [d => { d.rs[CL.RS.ALPHATESTENABLE] = 1; }, CL.REASON.ALPHA_TEST, 'alpha 測試開'],
    [d => { d.rs[CL.RS.ZENABLE] = 1; }, CL.REASON.DEPTH, '深度測試開'],
    [d => { d.rs[CL.RS.STENCILENABLE] = 1; }, CL.REASON.STENCIL, '模板測試開'],
    [d => { d.rs[CL.RS.FOGENABLE] = 1; }, CL.REASON.FOG, '霧開'],
    [d => { d.nidx = 4; }, CL.REASON.INDEX_COUNT, '索引數不是 3 的倍數'],
    [d => { d.nverts = 2; }, CL.REASON.VERTEX_COUNT, '頂點不足一個三角形'],
    [d => null, CL.REASON.NULL_DRAW, '無法解碼的 draw'],
  ];
  for (const [f, reason, label] of cases) {
    const r = CL.classifyDraw(mut(f));
    ok(r.supported === false && r.reason === reason, '突變：' + label + ' → ' + reason);
  }
  // 基準仍支援（突變案例確實只改一項）
  ok(CL.classifyDraw(mut(() => {})).supported === true, '突變基準：未改動時仍支援');
}

// ---- 5. ring：整幀原子、順序、環繞、滿載拒收、損毀偵測 ----
{
  const r = RG.createRing(64);
  const f = (len, v) => new Uint8Array(len).fill(v);
  ok(r.push(f(20, 1)).ok && r.push(f(20, 2)).ok, '兩幀寫入（40/64）');
  const before = r.used();
  const res = r.push(f(30, 3));
  ok(res.ok === false && res.reason === 'full' && r.used() === before, '滿載：整幀拒收且狀態不變（不寫半幀）');
  ok(r.pop()[0] === 1 && r.pop()[0] === 2, '依序取出');
  ok(r.push(f(30, 3)).ok, '取出後放得下（環繞寫入）');
  const got = r.pop(); ok(got.length === 30 && got.every(b => b === 3), '環繞後內容正確');
  ok(r.pop() === null && r.used() === 0, '空佇列回 null');
  ok(r.push(f(64, 9)).reason === 'too-big', '超過容量的單幀拒收');
  const st = r.stats();
  ok(st.pushed === 3 && st.popped === 3 && st.rejectedFull === 1 && st.rejectedTooBig === 1, '統計計數正確');
}
{
  const r = RG.createRing(256 * 1024);
  ok(r.cap === 256 * 1024 && r.free() === 256 * 1024, '預設容量 256KB');
  let frames = 0; for (let i = 0; i < 8; i++) { if (r.push(new Uint8Array(30000).fill(i)).ok) frames++; }
  ok(frames === 8 && r.used() === 8 * 30004, '8 幀 30000B 全部放得下');
  ok(r.push(new Uint8Array(30000)).reason === 'full', '第 9 幀放不下 → full');
  for (let i = 0; i < 8; i++) { const f = r.pop(); if (f[0] !== i) throw new Error('order'); }
  ok(r.used() === 0, '全部取出後 used=0');
}

// ---- 6. host_consumer：開關、整幀原子、原因、整包解析錯誤不採用 ----
{
  const okFrame = () => [clearRec(), drawRec(), presentRec(1)];
  // 6a 開關預設關：不讀位元組、不寫 ring
  const ring0 = RG.createRing(1 << 20);
  const off = HC.createConsumer({ ring: ring0 });
  const r0 = off.pump(encodeTrace(okFrame()));
  ok(r0.enabled === false && r0.decisions.length === 0 && ring0.used() === 0, '開關預設關：pump 不讀、不寫 ring');
  // 6b 開啟、支援幀 → ring；pop 回來的位元組首筆為 clear 記錄
  const ring1 = RG.createRing(1 << 20);
  const on = HC.createConsumer({ enabled: true, ring: ring1 });
  const r1 = on.pump(encodeTrace(okFrame()));
  ok(r1.decisions.length === 1 && r1.decisions[0].decision === 'ring', '支援幀原子寫入 ring');
  const fb = ring1.pop();
  ok(new DataView(fb.buffer).getUint32(0, true) === 1, 'ring 內容首筆為 clear 記錄（整幀原樣）');
  // 6c 不支援的 draw（光照開）→ 整幀 fallback 且附原因
  const litDraw = drawRec({ rs: { [CL.RS.LIGHTING]: 1 } });
  const r2 = on.pump(encodeTrace([clearRec(), litDraw, presentRec(2)]));
  ok(r2.decisions[0].decision === 'fallback' && r2.decisions[0].reason === 'lighting-on', '不支援：整幀 fallback 並給原因');
  ok(ring1.used() === 0, '不支援幀未寫入 ring');
  // 6d 未收尾的最後幀 → fallback（open）
  const r3 = on.pump(encodeTrace([clearRec(), drawRec()]));
  ok(r3.decisions[0].reason === 'open-frame-not-presented', '未 present 的尾幀不轉發');
  // 6e ring 滿：後續幀 fallback，先前幀不被破壞
  // 一幀約 2992B（4 長度 ＋ clear 32 ＋ draw 2916 ＋ present 40）；容量 3000 只放得下一幀
  const small = RG.createRing(3000);
  const c2 = HC.createConsumer({ enabled: true, ring: small });
  const t = encodeTrace([clearRec(), drawRec(), presentRec(1), clearRec(), drawRec(), presentRec(2)]);
  const r4 = c2.pump(t);
  const kinds = r4.decisions.map(d => d.decision + ':' + (d.reason || 'ok'));
  ok(kinds.join(',') === 'ring:ok,fallback:ring-full', '滿載：第二幀 fallback（ring-full），第一幀已原子寫入');
  const kept = small.pop();
  ok(kept !== null && new DataView(kept.buffer).getUint32(0, true) === 1 && small.pop() === null,
    '滿載後第一幀完整保留（首筆 clear），且只有一幀在 ring');
  // 6f 解析錯誤：整包不採用
  const bad = encodeTrace(okFrame()); bad[0] = 0;
  const r5 = on.pump(bad);
  ok(r5.parseErrors.includes('bad-magic') && r5.decisions.length === 0, '解析錯誤：整包不採用（不轉發任何幀）');
}

console.log('gfx-idiom: ' + n + ' passed');
