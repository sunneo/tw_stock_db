'use strict';
/* audio_pull.js — host 音效 pull 模組（已接 live：worker_entry.js 在
 * pcm_streams 之後、頁面 cdAudio 之前以 createAudioPullLive 串接）。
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
 * live 串接（createAudioPullLive）：吃 pcm_streams／CD audio 出口的
 * cd_audio open/queue/close/pause/resume/stop 訊息，混成單一
 * 'wine-pull' 串流定頻送頁面 cdAudio；不再經 page_flow 的 PCM hold
 * （雙緩衝），頁面只剩一條串流。fx 鏈與 saveSink 原樣透傳給混音器；
 * 與 guest 的同步只在 saveState/loadState（存檔 pipe）發生；
 * terminate 停定頻、送 close(drain) 並 terminate 底層 worker（若有）。
 *
 * 介面：
 *   const pull = createAudioPull({ rate, channels, tickMs, onData, post,
 *     fx: [fn...], saveSink, scheduler, worker });
 *   const live = createAudioPullLive({ post, tickMs, fx, saveSink, worker });
 *   live.handle(cdAudioMsg, { replace })  // pcm_streams 後、cdAudio 前
 *   live.terminate(); live.saveState(); live.loadState(d); live.stats();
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
const MAX_QUEUE_SEC = 5; // 每條串流最多排幾秒

function toBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64) {
  if (typeof b64 !== 'string') return b64;   // 同一執行緒的來源直接給位元組，不繞 base64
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
  // 延遲緩衝：latencyMs 有給時，下游只保持這麼長的預存量——不足才取，取到多少算多少；沒取到不補、不展開
  const latencyMs = o.latencyMs || 0; let playAhead = 0;   // playAhead＝已交給下游的聲音播到哪個時刻
  const fx = o.fx || [], saveSink = o.saveSink || null, post = o.post || null;
  const onData = o.onData || null;
  const sched = o.scheduler || { setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h), now: () => Date.now() };
  const streams = new Map(); // id -> { chunks:[Uint8Array], bytes, once, gain, consumedFrames, ended }
  const stats = { ticks: 0, underrunFrames: 0, underrunTicks: 0, pushedBytes: 0, droppedAfterTerminate: 0, clipped: 0 };
  let timer = null, startedAt = 0, terminated = false;

  const streamOf = (id, opts) => {
    let s = streams.get(id);
    if (!s) { s = { chunks: [], bytes: 0, once: !!(opts && opts.once), gain: opts && opts.gain !== undefined ? opts.gain : 1, consumedFrames: 0, ended: false, paused: false }; streams.set(id, s); }
    return s;
  };

  function push(id, bytes, opts) {
    if (terminated) { stats.droppedAfterTerminate += bytes ? bytes.byteLength : 0; return false; }
    if (!bytes || !bytes.byteLength) return true;
    const s = streamOf(id, opts);
    s.ended = false;   // 同 id 尾音還在播就重開：新資料接在尾音後，不被 end 截斷
    if (opts && opts.gain !== undefined) s.gain = opts.gain;
    const usable = bytes.byteLength - (bytes.byteLength % frameBytes);
    if (usable <= 0) return true;
    s.chunks.push(bytes.slice(0, usable)); s.bytes += usable; stats.pushedBytes += usable;
    // 硬上限：取用端停住時（客體同步迴圈裡計時器不觸發）佇列不能一直長大；超過就丟最舊的（一次性音效整段送到，不裁）
    const cap = rate * frameBytes * MAX_QUEUE_SEC;
    while (!s.once && s.bytes > cap && s.chunks.length > 1) { const old = s.chunks.shift(); s.bytes -= old.byteLength; stats.overflowBytes = (stats.overflowBytes || 0) + old.byteLength; }
    return true;
  }
  function end(id) { const s = streams.get(id); if (s) s.ended = true; }
  /* 暫停的串流不取量（CD pause：位置停住、其他串流照混）；clear 立刻丟棄
   * 佇列（CD stop／close 不 drain／讀檔切掉正在響的聲音）。 */
  function pause(id, on) { const s = streams.get(id); if (s) s.paused = !!on; }
  function clear(id) { streams.delete(id); }

  let lastGot = 0;
  /* callback 從混音器取量：取 frames 個 frame 混音（加總＋gain＋fx＋削波），
   * 不足的串流補 0；全部串流都不足的部分計 underrun。once 串流取乾且
   * 已 end（或 once 本身即整段）時自動移除。 */
  function pull(frames) {
    frames = Math.max(0, Math.floor(frames) || 0);
    const mix = new Float32Array(frames * channels);
    let anyData = false;
    lastGot = 0;   // 這次實際拿到的長度（所有串流裡最長的）
    for (const [id, s] of streams) {
      if (s.paused) continue;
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
      if (gotFrames > lastGot) lastGot = gotFrames;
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
    let n = Math.min(5, Math.max(1, due - stats.ticks)), want = framesPerTick;
    if (latencyMs) {
      const t = sched.now(); if (playAhead < t) playAhead = t;
      want = Math.round((t + latencyMs - playAhead) * rate / 1000); n = want > 0 ? 1 : 0;
    }
    while (n-- > 0) {
      const before = stats.underrunFrames;
      const bytes = pull(want), got = lastGot;
      stats.ticks++; if (latencyMs) playAhead += got * 1000 / rate;
      if (saveSink) saveSink.push(bytes);
      if (onData) onData(bytes, { frames: want, gotFrames: got, underrunFrames: stats.underrunFrames - before, tick: stats.ticks });
      if (post) post({ type: 'cd_audio', action: 'queue', id: 'wine-pull', data: toBase64(bytes) });
    }
  }

  return {
    push, end, pause, clear, pull,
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
          once: s.once, gain: s.gain, consumedFrames: s.consumedFrames, ended: s.ended, paused: s.paused,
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
        streams.set(id, { chunks: bytes.byteLength ? [bytes] : [], bytes: bytes.byteLength, once: !!s.once, gain: s.gain === undefined ? 1 : s.gain, consumedFrames: s.consumedFrames || 0, ended: !!s.ended, paused: !!s.paused });
      }
    },
    stats() {
      const per = {};
      for (const [id, s] of streams) per[id] = { queuedFrames: s.bytes / frameBytes, consumedFrames: s.consumedFrames, once: s.once, ended: s.ended, paused: s.paused };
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
    else if (m.action === 'pause') pull.pause(m.id, true);
    else if (m.action === 'resume') pull.pause(m.id, false);
    else if (m.action === 'clear') pull.clear(m.id);
    else if (m.action === 'start') pull.start();
    else if (m.action === 'stop') pull.stop();
    else if (m.action === 'save') scope.postMessage({ type: 'audio_pull', action: 'state', state: pull.saveState() });
    else if (m.action === 'load') pull.loadState(m.state);
    else if (m.action === 'terminate') pull.terminate();
  };
  return pull;
}

/* live 串接層：pcm_streams／CD audio 的 cd_audio 訊息 → 混音器 → 單一
 * 'wine-pull' cd_audio 串流給頁面。定頻 fill-buffer（預設 20ms，對齊
 * wine worker 的事件迴圈讓出節奏）；連續 idleTicks 個 tick 都取不到
 * 資料（全靜音／全暫停）就停定頻，下一次 queue/resume 再啟動，閒置
 * 不空送靜音訊息。page_flow 不再 hold 這條路（單緩衝）；頁面停住的
 * 背壓改由 ack 計數：expectAck 時輸出帶 due/ms（once 讓頁面只做
 * 過時裁切、不逐則查 stream_queued），未 ack 超過 maxUnacked 就丟
 * 該 tick（混音器照常取量、時間軸照走），恢復後不播一整段落後聲音。 */
function createAudioPullLive(o) {
  o = o || {};
  const post = o.post;
  if (typeof post !== 'function') throw new Error('createAudioPullLive 需要 post');
  const idleLimit = o.idleTicks === undefined ? 50 : o.idleTicks;
  const ackCtl = o.ackCtl || null, expectAck = !!o.expectAck || !!ackCtl;
  const maxUnacked = o.maxUnacked || 100, nowMs = o.now || (() => Date.now());
  let opened = false, terminated = false, idleTicks = 0;
  let sent = 0, droppedTicks = 0, ackedMsg = 0, silentBytes = 0;
  const ackBase = ackCtl ? Atomics.load(ackCtl, 2) : 0;
  const unacked = () => sent - ((ackCtl ? Atomics.load(ackCtl, 2) - ackBase : 0) + ackedMsg);
  const scheduler = o.scheduler || {
    setInterval: (f, ms) => { const h = setInterval(f, ms); if (h && h.unref) h.unref(); return h; },   // Node 取樣器不被計時器拖住不結束
    clearInterval: (h) => clearInterval(h), now: () => Date.now(),
  };
  const pull = createAudioPull({
    rate: o.rate, channels: o.channels, tickMs: o.tickMs || 20, latencyMs: o.latencyMs || o.tickMs || 20,
    fx: o.fx, saveSink: o.saveSink, scheduler, worker: o.worker,
    onData(bytes, meta) {
      if (terminated) return;
      // 定期取量，客體沒給資料就什麼都不送（不送整段靜音）；閒置太久才停計時器
      if (meta.underrunFrames >= meta.frames) { if (++idleTicks >= idleLimit) pull.stop(); return; }
      idleTicks = 0;
      if (expectAck && unacked() > maxUnacked) { droppedTicks++; return; }   // 頁面停住：丟 tick 不堆積（取代 page_flow hold）
      ensureOpen(); sent++;
      // 只送實際拿到的長度：來源還沒長出聲音（例如音樂還在解碼）不是靜音，不補零拉長
      const n = Math.min(meta.gotFrames, meta.frames), part = bytes.subarray(0, n * pull.channels * 2);
      const m = { type: 'cd_audio', action: 'queue', id: 'wine-pull', data: toBase64(part) };
      if (expectAck) { m.due = nowMs(); m.ms = n / pull.rate * 1000; m.once = true; }
      post(m);
    },
  });
  function ensureOpen() {
    if (!opened) { opened = true; post({ type: 'cd_audio', action: 'open', id: 'wine-pull', rate: pull.rate, channels: pull.channels }); }
  }
  function start() { if (terminated) return false; idleTicks = 0; ensureOpen(); return pull.start(); }
  return {
    pull, start,   // pull＝混音器本體（callback 取量 pull.pull(frames)）
    /* 回 true＝已收下（cd_audio）；false＝不是音訊訊息，呼叫端原樣 post。
     * opts.replace：新播放取代同 id 舊佇列（CD play 從頭播）；pcm 串流
     * 重開不 replace，尾音與新資料在混音器裡接續。 */
    handle(m, opts) {
      if (!m || m.type !== 'cd_audio' || terminated) return false;
      const id = m.id || 'wine-cdaudio';
      switch (m.action) {
        case 'open': if (opts && opts.replace) pull.clear(id); pull.pause(id, false); start(); break;
        case 'queue': if (m.data) {
          const bytes = fromBase64(m.data), q = pull.stats().streams[id];
          // 靜音不排隊：佇列空著時收到整段靜音，不存也不傳（頁面本來就沒聲音）
          if ((!q || !q.queuedFrames) && bytes.every((v) => v === 0)) { silentBytes += bytes.byteLength; return true; }
          pull.push(id, bytes, { once: !!m.once });
        } start(); break;
        case 'close': if (m.drain) pull.end(id); else pull.clear(id); break;   // drain：尾音在混音器播完才消失，不截斷
        case 'pause': pull.pause(id, true); break;
        case 'resume': pull.pause(id, false); start(); break;
        case 'stop': pull.clear(id); pull.pause(id, true); break;   // 同頁面 cdAudio stop：clear＋pause
        case 'clear': pull.clear(id); break;
        default: return false;
      }
      return true;
    },
    /* pipe 回存才同步：存檔時才把佇列／位置交給 savestate，平時不回寫 guest。 */
    saveState: () => pull.saveState(),
    loadState(d) { pull.loadState(d); if (pull.stats().openStreams) start(); },
    ack(n) { ackedMsg += n | 0; },   // 無 SharedArrayBuffer 時 flow_ack 訊息進來
    stats: () => Object.assign({ opened, terminated, sent, droppedTicks, unacked: expectAck ? unacked() : 0 }, pull.stats()),
    /* 關閉：停定頻、close(drain) 讓頁面播完已排隊尾音、terminate 底層
     * worker。冪等；之後 handle 回 false（呼叫端可原樣 post 或丟棄）。 */
    terminate() {
      if (terminated) return;
      terminated = true;
      pull.terminate();   // 停 timer＋worker.terminate＋清佇列（post 未給混音器，不重複 close）
      if (opened) { opened = false; post({ type: 'cd_audio', action: 'close', id: 'wine-pull', drain: true }); }
    },
  };
}

module.exports = { createAudioPull, createAudioPullLive, installAudioPullWorker };
