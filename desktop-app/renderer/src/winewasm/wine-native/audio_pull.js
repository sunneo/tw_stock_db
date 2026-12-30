'use strict';
/* audio_pull.js — host 音效 pull 模組（最小可落地版，未接 live 路徑）。
 *
 * 現況是 push 模型：guest 音樂緒產出 PCM 就經 pcm_streams 往頁面送，
 * 頁面 audio_host 排程播放。push 的問題：產出節奏跟著 coop slice 走，
 * 主緒忙時 PCM 忽快忽慢、頁面佇列忽空忽滿。pull 模型把節奏收回 host：
 * 定頻（預設每 10ms）fill-buffer，從混音器取固定 frame 數混音送出，
 * 不足補靜音並計 underrun；guest 只管把 PCM 推進各串流的環形佇列。
 *
 * 邊界（刻意不做）：
 *  - 不搬 guest 執行緒、不解碼：MP3/MSS 解碼成本仍在 guest（見
 *    coop_spin.js 與真搬移評估）。本模組只收斂 host 側節奏與混音，
 *    是之後 guest 緒搬移（SAB+syscall 代理）時 host 側的落點。
 *  - 與 guest 的同步只在存檔時：saveState/loadState 是唯一 pipe 回存
 *    點，平時不回寫 guest（guest 播放位置由 stats().consumedFrames
 *    推導，查詢才取，不逐 tick 同步）。
 *
 * 介面：
 *   const pull = createAudioPull({ rate, channels, tickMs, onData, post,
 *     fx: [fn...], saveSink, scheduler, worker });
 *   pull.push(id, s16leBytes, { once, gain })  // guest/host 餵 PCM
 *   pull.pull(frames) -> Uint8Array             // callback 從混音器取量
 *   pull.start(); pull.stop(); pull.terminate();
 *   pull.saveState(); pull.loadState(d); pull.stats();
 *   installAudioPullWorker(self)                // 在 Worker 內掛訊息協定
 * onData(bytes, {frames, underrunFrames, tick}) 每 tick 呼叫；
 * post 若給，改送 {type:'cd_audio',action:'queue',id:'wine-pull',data}
 * 與既有頁面協定相容（base64 s16le）。saveSink.push(bytes) 收每份輸出
 * （存檔/錄製 sink）。fx 鏈在混音後、編碼前對 Float32 交錯樣本原地加工。
 */
const FRAME_BYTES = 4; // s16 stereo；channels=1 時 2

function toBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function createAudioPull(o) {
  o = o || {};
  const rate = o.rate || 44100, channels = o.channels || 2, tickMs = o.tickMs || 10;
  const frameBytes = channels * 2;
  const framesPerTick = Math.max(1, Math.round(rate * tickMs / 1000));
  const fx = o.fx || [], saveSink = o.saveSink || null, post = o.post || null;
  const onData = o.onData || null;
  const sched = o.scheduler || { setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h), now: () => Date.now() };
  const streams = new Map(); // id -> { chunks:[Uint8Array], bytes, once, gain, consumedFrames, ended }
  const stats = { ticks: 0, underrunFrames: 0, underrunTicks: 0, pushedBytes: 0, droppedAfterTerminate: 0, clipped: 0 };
  let timer = null, startedAt = 0, terminated = false;

  const streamOf = (id, opts) => {
    let s = streams.get(id);
    if (!s) { s = { chunks: [], bytes: 0, once: !!(opts && opts.once), gain: opts && opts.gain !== undefined ? opts.gain : 1, consumedFrames: 0, ended: false }; streams.set(id, s); }
    return s;
  };

  function push(id, bytes, opts) {
    if (terminated) { stats.droppedAfterTerminate += bytes ? bytes.byteLength : 0; return false; }
    if (!bytes || !bytes.byteLength) return true;
    const s = streamOf(id, opts);
    const usable = bytes.byteLength - (bytes.byteLength % frameBytes);
    if (usable <= 0) return true;
    s.chunks.push(bytes.slice(0, usable)); s.bytes += usable; stats.pushedBytes += usable;
    return true;
  }
  function end(id) { const s = streams.get(id); if (s) s.ended = true; }

  /* callback 從混音器取量：取 frames 個 frame 混音（加總＋gain＋fx＋削波），
   * 不足的串流補 0；全部串流都不足的部分計 underrun。once 串流取乾且
   * 已 end（或 once 本身即整段）時自動移除。 */
  function pull(frames) {
    frames = Math.max(0, Math.floor(frames) || 0);
    const mix = new Float32Array(frames * channels);
    let anyData = false;
    for (const [id, s] of streams) {
      let need = frames * frameBytes, off = 0;
      while (need > 0 && s.chunks.length) {
        const head = s.chunks[0], take = Math.min(need, head.byteLength);
        const dv = new DataView(head.buffer, head.byteOffset, take);
        for (let i = 0; i + 1 < take; i += 2) mix[off / 2 + i / 2] += (dv.getInt16(i, true) / 32768) * s.gain;
        off += take; need -= take; s.bytes -= take;
        if (take === head.byteLength) s.chunks.shift(); else s.chunks[0] = head.subarray(take);
      }
      const gotFrames = (frames * frameBytes - need) / frameBytes;
      s.consumedFrames += gotFrames;
      if (gotFrames > 0) anyData = true;
      if (s.bytes === 0 && (s.ended || s.once)) streams.delete(id);
    }
    if (!anyData && frames > 0) { stats.underrunFrames += frames; stats.underrunTicks++; }
    for (const f of fx) f(mix, { rate, channels, frames, tick: stats.ticks });
    const out = new Uint8Array(frames * frameBytes), dv = new DataView(out.buffer);
    for (let i = 0; i < mix.length; i++) {
      let v = mix[i];
      if (v > 1) { v = 1; stats.clipped++; } else if (v < -1) { v = -1; stats.clipped++; }
      dv.setInt16(i * 2, Math.round(v * 32767), true);
    }
    return out;
  }

  function tick() {
    if (terminated) return;
    // 定頻＋漂移校正：依開始時間算應跑 tick 數，落後最多補 5 tick，
    // 再多就跳過（頁面停住恢復時不一次灌爆佇列，同 page_flow 精神）。
    const due = Math.floor((sched.now() - startedAt) / tickMs) + 1;
    let n = Math.min(5, Math.max(1, due - stats.ticks));
    while (n-- > 0) {
      const before = stats.underrunFrames;
      const bytes = pull(framesPerTick);
      stats.ticks++;
      if (saveSink) saveSink.push(bytes);
      if (onData) onData(bytes, { frames: framesPerTick, underrunFrames: stats.underrunFrames - before, tick: stats.ticks });
      if (post) post({ type: 'cd_audio', action: 'queue', id: 'wine-pull', data: toBase64(bytes) });
    }
  }

  return {
    push, end, pull,
    framesPerTick, rate, channels, tickMs,
    start() {
      if (terminated || timer !== null) return false;
      startedAt = sched.now() - stats.ticks * tickMs;
      timer = sched.setInterval(tick, tickMs);
      return true;
    },
    stop() { if (timer !== null) { sched.clearInterval(timer); timer = null; } },
    /* 關閉：停定頻、通知頁面關串流（drain 尾音）、terminate 底層 worker。
     * 冪等；之後 push 丟棄並計數，不丟例外。 */
    terminate() {
      if (terminated) return;
      terminated = true;
      this.stop();
      if (post) post({ type: 'cd_audio', action: 'close', id: 'wine-pull', drain: true });
      if (o.worker && typeof o.worker.terminate === 'function') o.worker.terminate();
      streams.clear();
    },
    /* pipe 回存才同步：唯一與 guest/存檔系統交換狀態的點。 */
    saveState() {
      return {
        rate, channels, tickMs, ticks: stats.ticks,
        streams: [...streams].map(([id, s]) => [id, {
          once: s.once, gain: s.gain, consumedFrames: s.consumedFrames, ended: s.ended,
          data: toBase64(concatChunks(s.chunks)),
        }]),
      };
    },
    loadState(d) {
      streams.clear();
      if (!d) return;
      stats.ticks = d.ticks || 0;
      for (const [id, s] of d.streams || []) {
        const bytes = fromBase64(s.data || '');
        streams.set(id, { chunks: bytes.byteLength ? [bytes] : [], bytes: bytes.byteLength, once: !!s.once, gain: s.gain === undefined ? 1 : s.gain, consumedFrames: s.consumedFrames || 0, ended: !!s.ended });
      }
    },
    stats() {
      const per = {};
      for (const [id, s] of streams) per[id] = { queuedFrames: s.bytes / frameBytes, consumedFrames: s.consumedFrames, once: s.once, ended: s.ended };
      return Object.assign({ streams: per, openStreams: streams.size, terminated, running: timer !== null }, stats);
    },
  };
}
function concatChunks(chunks) {
  let n = 0; for (const c of chunks) n += c.byteLength;
  const out = new Uint8Array(n); let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/* Worker 內掛載：訊息協定 push/end/start/stop/save/load/terminate。
 * 輸出經 scope.postMessage 送 cd_audio queue（與頁面既有協定相容）；
 * save 回 {type:'audio_pull',action:'state',state}。 */
function installAudioPullWorker(scope, opts) {
  const pull = createAudioPull(Object.assign({}, opts, { post: (m) => scope.postMessage(m) }));
  scope.onmessage = (e) => {
    const m = (e && e.data) || {};
    if (m.type !== 'audio_pull') return;
    if (m.action === 'push') pull.push(m.id, fromBase64(m.data || ''), { once: m.once, gain: m.gain });
    else if (m.action === 'end') pull.end(m.id);
    else if (m.action === 'start') pull.start();
    else if (m.action === 'stop') pull.stop();
    else if (m.action === 'save') scope.postMessage({ type: 'audio_pull', action: 'state', state: pull.saveState() });
    else if (m.action === 'load') pull.loadState(m.state);
    else if (m.action === 'terminate') pull.terminate();
  };
  return pull;
}

module.exports = { createAudioPull, installAudioPullWorker };
