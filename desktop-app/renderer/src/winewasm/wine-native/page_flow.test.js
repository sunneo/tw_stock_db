'use strict';
// 頁面停住時的未處理量上限：隨機畫面（髒矩形＋整格）經過停住與恢復，最後畫面必須與「全部照順序畫」完全相同，未處理量有上限；聲音過時的丟掉
const assert = require('assert'); const { createPageFlow, trimPcm, kbOf } = require('./page_flow.js');
const W = 64, H = 48; let seed = 7; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed % n; };
function draw(c, m) {   // 頁面端的畫法：putImageData（全蓋）、over（只蓋不透明處）、bitmap（整塊蓋）
  if (m.type === 'gui_bitmap') { assert(!m.bitmap.closed, '不可送出已關閉的畫面'); for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) c[(m.y + y) * W + m.x + x] = m.bitmap.v; return; }
  const p = new Uint32Array(m.rgba.buffer, m.rgba.byteOffset, m.w * m.h);
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) { const v = p[y * m.w + x]; if (!m.over || v) c[(m.y + y) * W + m.x + x] = v; }
}
let live = 0; const bmp = (v) => { live++; return { v, closed: false, close() { assert(!this.closed); this.closed = true; live--; } }; };
let mergedRuns = 0;
for (let run = 0; run < 300; run++) {
  const ctl = new Int32Array(new SharedArrayBuffer(16)), q = []; let t = 1000, peak = 0, posted = 0; ctl[0] = run % 3 ? 0 : 0x7fffff00;   // 計數接近溢位也要對
  const flow = createPageFlow({ ctl, now: () => t, limitKB: 60, limitN: 40, post: (m) => { q.push(m); posted++; } });
  const want = { 1: new Uint32Array(W * H), 2: new Uint32Array(W * H) }, got = { 1: new Uint32Array(W * H), 2: new Uint32Array(W * H) };
  const page = (n) => { while (n-- > 0 && q.length) { const m = q.shift(); if (m.type === 'page_flow') { mergedRuns++; continue; } draw(got[m.hwnd], m); if (m.bitmap) m.bitmap.close(); Atomics.add(ctl, 0, kbOf(m.w, m.h)); Atomics.add(ctl, 1, 1); } };
  let stalled = false, sentKB = 0;
  for (let i = 0; i < 400; i++) {
    t += 30; if (rnd(40) === 0) stalled = !stalled; const hwnd = 1 + (rnd(5) === 0 ? 1 : 0), v = (0xff000000 | (rnd(0xffffff))) >>> 0;
    if (hwnd === 1 && rnd(4) === 0) { const m = { type: 'gui_bitmap', hwnd, x: 4, y: 6, w: 50, h: 40, bitmap: bmp(v) }; draw(want[hwnd], m); flow.bitmap(m); }
    else { const full = rnd(6) === 0, x = full ? 0 : rnd(W - 1), y = full ? 0 : rnd(H - 1), w = full ? W : 1 + rnd(W - x), h = full ? H : 1 + rnd(H - y), px = new Uint32Array(w * h).fill(v); px[0] = 0xff000000;
      const m = { type: 'gui_frame', hwnd, x, y, w, h, sw: W, sh: H, rgba: new Uint8Array(px.buffer) }; draw(want[hwnd], m); flow.frame(m); }
    peak = Math.max(peak, q.reduce((a, m) => a + (m.w ? kbOf(m.w, m.h) : 0), 0));
    if (!stalled) page(rnd(4)); flow.pump();
  }
  if (run & 1) { page(1e9); t += 30; flow.pump(); page(1e9); } else { flow.finish(); page(1e9); }   // 停止繪圖後靠 pump 補送；或程式結束時補送
  assert.deepStrictEqual(got[1], want[1]); assert.deepStrictEqual(got[2], want[2]); assert(!flow.busy()); assert(peak <= 60 + 12 + 6 * 12, '未處理量 ' + peak);
}
assert(mergedRuns > 100); assert.strictEqual(live, 0, '整格畫面都要關閉');
{ // 沒超過上限：照原樣送出同一個物件，不多不少
  const out = [], flow = createPageFlow({ post: (m) => out.push(m) }), ms = [0, 1, 2].map((i) => ({ type: 'gui_frame', hwnd: 1, x: 0, y: i, w: 4, h: 1, sw: 4, sh: 4, rgba: new Uint8Array(16).fill(255) }));
  ms.forEach((m) => flow.frame(m)); assert.strictEqual(out.length, 3); ms.forEach((m, i) => { assert.strictEqual(out[i], m); assert(!m.over); });
}
{ // 視窗在停住期間銷毀：留著的畫面作廢，不會把視窗重開
  const out = [], flow = createPageFlow({ limitKB: 1, post: (m) => out.push(m) }), f = () => ({ type: 'gui_frame', hwnd: 9, x: 0, y: 0, w: 32, h: 16, sw: 32, sh: 16, rgba: new Uint8Array(2048).fill(255) });
  flow.frame(f()); flow.frame(f()); assert(flow.busy()); flow.gone(9); flow.finish(); assert.strictEqual(out.filter((m) => m.type === 'gui_frame').length, 1);
}
{ // 聲音：停 60 秒，期間每 100 毫秒一段；工作端留下的不超過約 0.4 秒，恢復後送出的都還沒過時
  let t = 0; const out = [], ctl = new Int32Array(4), flow = createPageFlow({ ctl, now: () => t, post: (m) => out.push(m) }), seg = Buffer.alloc(17640).toString('base64'), put = () => flow.pcm({ type: 'cd_audio', id: 'a', data: seg }, 17640);
  for (; t < 5000; t += 100) { put(); ctl[2]++; } assert.strictEqual(out.length, 50); const n0 = out.length;
  for (; t < 65000; t += 100) put(); const during = out.length - n0; assert(during <= 22, '停住期間送出 ' + during);
  ctl[2] += during; const n1 = out.length; flow.pump(); for (const m of out.slice(n1)) if (m.type === 'cd_audio') assert(m.due + m.ms > t && t - m.due <= 100, '過時');
  const s = out.find((m) => m.type === 'page_flow'); assert(s && s.audioDroppedMs > 55000 && s.audioDroppedMs < 60000, JSON.stringify(s));
  const n2 = out.length; for (let i = 0; i < 20; i++, t += 100) { put(); ctl[2] = out.filter((m) => m.type === 'cd_audio').length; } assert.strictEqual(out.length - n2, 20);
}
{ // 工作執行緒也一起停住 58 秒，恢復後程式一次補送 1.5 秒：排隊量不可一直多出 1.5 秒
  let t = 0; const out = [], ctl = new Int32Array(4), flow = createPageFlow({ ctl, now: () => t, post: (m) => { if (m.type === 'cd_audio') { out.push(m); ctl[2]++; } } }), seg = Buffer.alloc(17640).toString('base64'), put = () => flow.pcm({ type: 'cd_audio', id: 'a', data: seg }, 17640);
  for (; t < 3000; t += 100) put(); t += 58000; for (let i = 0; i < 15; i++) put(); for (let i = 0; i < 100; i++) { t += 100; put(); }
  const last = out[out.length - 1]; assert(last.due - t <= 450, '落後 ' + (last.due - t)); assert(out.length > 120);
}
{ const b = Buffer.from(Array.from({ length: 1200 }, (_, i) => i & 255)), cut = Buffer.from(trimPcm(b.toString('base64'), 1000 * 600 / 176400), 'base64'); assert.strictEqual(Buffer.compare(cut, b.subarray(1200 - cut.length)), 0); assert.strictEqual(cut.length % 4, 0); assert(cut.length === 600 || cut.length === 612); assert.strictEqual(trimPcm(b.toString('base64'), 1e6), ''); }
console.log('page_flow OK：300 組隨機畫面、停住 60 秒的聲音');
