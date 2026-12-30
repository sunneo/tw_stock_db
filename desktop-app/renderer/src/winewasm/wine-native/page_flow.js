'use strict';
/* 頁面跟不上或停住時，畫面與聲音訊息不可無上限堆積（工作執行緒一直送，頁面的訊息佇列會長到數 GB）。
 * 頁面每處理完一則就回覆（共享記憶體 ctl；沒有 SharedArrayBuffer 時用 flow_ack 訊息）：
 *   ctl[0] 已處理的畫面量（KB 累計）　ctl[1] 已處理的畫面則數　ctl[2] 已處理的 PCM 則數
 * 未處理量在上限內：照原樣送出，內容與順序都不變。
 * 超過上限：不再送，改在這裡把每個視窗合併成一份最新畫面（只記真正更新過的像素，沒更新的地方透明），
 *   頁面消化到上限的四分之一以下才送出合併結果；程式不再畫時由 pump()（輸入輪詢、等待中）補送。
 * 停住剛結束的 3 秒內，程式會一次補送停住期間欠的聲音；超前 0.35 秒以上的不送，否則之後聲音會一直落後那麼多。
 * 聲音：最舊一則超過 2 秒沒處理就先留在這裡；每段記著「原本該播的時間」due，過了時間的丟掉，恢復後只播還沒過時間的。
 * （live 音訊已改走 audio_pull 混音器單緩衝，不經這裡的 PCM hold；本段只剩 WINE_AUDIO_PULL=0 舊路與畫面合併。） */
const LIMIT_KB = 128 * 1024, LIMIT_N = 1000, AUDIO_LATE_MS = 2000, PCM_BPS = 176400, SETTLE_MS = 3000, SETTLE_AHEAD_MS = 350;
const kbOf = (w, h) => Math.ceil(w * h * 4 / 1024);

/* 從 base64 的 44100 Hz 立體聲 16 位元 PCM 前面切掉 ms 毫秒（切在 12 的倍數位元組，剛好是取樣框與 base64 的邊界）；全部過時回 '' */
function trimPcm(b64, ms) {
  if (ms <= 0) return b64;
  return b64.slice(Math.floor(ms / 1000 * PCM_BPS / 12) * 16);
}

function createPageFlow(o) {
  const post = o.post, ctl = o.ctl || new Int32Array(3), now = o.now || Date.now, limitKB = o.limitKB || LIMIT_KB, limitN = o.limitN || LIMIT_N;
  let sentKB = Atomics.load(ctl, 0), sentN = Atomics.load(ctl, 1);
  const held = new Map();   // hwnd -> { sw, sh, base, bmp, top }；base／top＝{ px:Uint32Array(sw*sh), x0,y0,x1,y1 }，bmp 蓋在 base 上、top 蓋在 bmp 上
  const outKB = () => (sentKB - Atomics.load(ctl, 0)) | 0, outN = () => (sentN - Atomics.load(ctl, 1)) | 0;
  let st = null;   // 這一次堆積的紀錄
  const note = () => st || (st = { from: now(), merged: 0, peakKB: 0, audioDroppedMs: 0, workerGapMs: 0, last: now() });
  const tick = () => { if (st) { const t = now(); st.workerGapMs = Math.max(st.workerGapMs, t - st.last); st.last = t; st.peakKB = Math.max(st.peakKB, outKB()); } };
  const send = (m, tr) => { sentKB = (sentKB + kbOf(m.w, m.h)) | 0; sentN = (sentN + 1) | 0; m.flow = 1; post(m, tr); };
  const layer = (sw, sh) => ({ px: new Uint32Array(sw * sh), sw, sh, x0: sw, y0: sh, x1: 0, y1: 0 });
  const grow = (l, x, y, w, h) => { l.x0 = Math.min(l.x0, x); l.y0 = Math.min(l.y0, y); l.x1 = Math.max(l.x1, x + w); l.y1 = Math.max(l.y1, y + h); };
  const over = (dst, src) => {   // src 蓋到 dst（只蓋更新過的像素）
    const x1 = Math.min(src.x1, dst.sw), y1 = Math.min(src.y1, dst.sh);
    for (let y = src.y0; y < y1; y++) for (let x = src.x0; x < x1; x++) { const v = src.px[y * src.sw + x]; if (v) dst.px[y * dst.sw + x] = v; }   // 更新過的像素 alpha 一定是 255，不會是 0
    if (src.x0 < x1 && src.y0 < y1) grow(dst, src.x0, src.y0, x1 - src.x0, y1 - src.y0);
  };
  const slot = (hwnd) => { let s = held.get(hwnd); if (!s) held.set(hwnd, s = { base: null, bmp: null, top: null }); return s; };
  const holding = () => held.size > 0 || outKB() >= limitKB || outN() >= limitN;
  const sendLayer = (hwnd, l) => {
    const w = l.x1 - l.x0, h = l.y1 - l.y0; if (w <= 0 || h <= 0) return;
    const px = new Uint32Array(w * h); for (let y = 0; y < h; y++) px.set(l.px.subarray((l.y0 + y) * l.sw + l.x0, (l.y0 + y) * l.sw + l.x0 + w), y * w);
    const rgba = new Uint8Array(px.buffer);
    send({ type: 'gui_frame', hwnd, x: l.x0, y: l.y0, w, h, sw: l.sw, sh: l.sh, rgba, over: true }, [rgba.buffer]);   // over：透明處保留原畫面
  };
  const flush = () => {
    for (const [hwnd, s] of held) { if (s.base) sendLayer(hwnd, s.base); if (s.bmp) send(s.bmp, [s.bmp.bitmap]); if (s.top) sendLayer(hwnd, s.top); }
    held.clear();
  };
  // ---- 聲音
  const sentPcm = []; let ackedPcm = Atomics.load(ctl, 2), heldPcm = []; const ends = new Map();
  const pcmLate = () => {
    const a = Atomics.load(ctl, 2); let n = (a - ackedPcm) | 0; ackedPcm = a;
    while (n-- > 0) sentPcm.shift();
    return sentPcm.length > 0 && now() - sentPcm[0] > AUDIO_LATE_MS;
  };
  const sendPcm = (m) => { sentPcm.push(now()); post(m); };
  const prune = () => {   // 播放時間已過的丟掉
    const t = now(); heldPcm = heldPcm.filter((m) => { if (m.action === 'close' || m.due + m.ms > t) return true; note().audioDroppedMs += m.ms; return false; });
  };
  const flushPcm = () => {
    prune(); const t = now();
    for (const m of heldPcm) { if (m.action === 'close') { post(m); continue; } const late = t - m.due; if (late > 0) { note().audioDroppedMs += late; m.data = trimPcm(m.data, late); m.due = t; m.ms -= late; } if (m.data) sendPcm(m); }
    heldPcm = [];
  };
  const closeNote = () => {
    if (!st || held.size || heldPcm.length) return;
    const s = st; st = null; post({ type: 'page_flow', from: s.from, to: now(), merged: s.merged, peakKB: s.peakKB, audioDroppedMs: Math.round(s.audioDroppedMs), workerGapMs: s.workerGapMs });
  };
  let seen = now(), settle = 0;   // 工作執行緒自己也會停（讀掛載的檔案要等頁面回應）：兩次進來隔 2 秒以上就算
  const pump = () => {
    const t = now(); if (t - seen > AUDIO_LATE_MS) { settle = t + SETTLE_MS; if (!st) st = { from: seen, merged: 0, peakKB: outKB(), audioDroppedMs: 0, workerGapMs: t - seen, last: t }; } seen = t;
    if (!st && !held.size && !heldPcm.length) return;
    tick();
    if (held.size && outKB() <= limitKB / 4 && outN() <= limitN / 4) flush();
    if (heldPcm.length) { if (pcmLate()) prune(); else { flushPcm(); settle = t + SETTLE_MS; } }
    if (!held.size && !pcmLate()) closeNote();
  };
  return {
    pump, busy: () => held.size > 0 || heldPcm.length > 0,
    frame(m) {   // m：gui_frame（rgba 已是 RGBA、alpha 255）
      pump();
      if (!holding()) { send(m, [m.rgba.buffer]); return; }
      note().merged++; tick();
      const s = slot(m.hwnd), key = s.bmp ? 'top' : 'base', src = new Uint32Array(m.rgba.buffer, m.rgba.byteOffset, m.w * m.h);
      let l = s[key];
      if (m.w === m.sw && m.h === m.sh) { s[key] = { px: src, sw: m.sw, sh: m.sh, x0: 0, y0: 0, x1: m.sw, y1: m.sh }; return; }   // 整面更新：直接換掉
      if (!l || l.sw !== m.sw || l.sh !== m.sh) { const n = layer(m.sw, m.sh); if (l) over(n, l); s[key] = l = n; }
      for (let y = 0; y < m.h; y++) l.px.set(src.subarray(y * m.w, (y + 1) * m.w), (m.y + y) * m.sw + m.x);
      grow(l, m.x, m.y, m.w, m.h);
    },
    bitmap(m) {   // m：gui_bitmap（顯示卡整格）
      pump();
      if (!holding()) { send(m, [m.bitmap]); return; }
      note().merged++; tick();
      const s = slot(m.hwnd);
      if (s.bmp) { s.bmp.bitmap.close(); if (s.top) { if (!s.base || s.base.sw !== s.top.sw || s.base.sh !== s.top.sh) { const n = layer(s.top.sw, s.top.sh); if (s.base) over(n, s.base); s.base = n; } over(s.base, s.top); s.top = null; } }
      s.bmp = m;
    },
    gone(hwnd) { const s = held.get(hwnd); if (s) { if (s.bmp) s.bmp.bitmap.close(); held.delete(hwnd); } },   // 視窗已銷毀：留著的畫面作廢
    pcm(m, bytes) {   // m：cd_audio queue；bytes＝PCM 位元組數
      pump();
      const t = now(), ms = bytes / PCM_BPS * 1000; m.due = Math.max(t, ends.get(m.id) || 0); m.ms = ms;
      if (t < settle && !m.once && m.due - t > SETTLE_AHEAD_MS) { note().audioDroppedMs += ms; return; }
      ends.set(m.id, m.due + ms);
      if (heldPcm.length || pcmLate()) { note(); heldPcm.push(m); prune(); return; }
      sendPcm(m);
    },
    pcmEnd(m) { ends.delete(m.id); if (!m.drain) heldPcm = heldPcm.filter((x) => x.id !== m.id); if (heldPcm.length) heldPcm.push(m); else post(m); },   // 串流結束：排在留著的聲音後面，計時紀錄一併清掉
    pcmIds: () => ends.size,
    finish() { flush(); flushPcm(); closeNote(); },
    ack(kb, n, pcm) { Atomics.add(ctl, 0, kb); Atomics.add(ctl, 1, n); Atomics.add(ctl, 2, pcm); },   // 沒有共享記憶體時由 flow_ack 訊息進來
  };
}
module.exports = { createPageFlow, trimPcm, kbOf };
