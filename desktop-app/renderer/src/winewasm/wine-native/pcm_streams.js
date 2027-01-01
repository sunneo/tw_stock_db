'use strict';
/* DirectSound 墊片送來的 PCM → 頁面的串流（cd_audio 訊息）。
 * 每個音效緩衝一條串流，各自有轉換器與排隊上限；頁面把它們混在一起播。
 *   - 結束紀錄（ev.end）：之後不再有資料。送 close，頁面把已排隊的尾音播完才真的關（不截斷）。
 *     沒有這一步的話，每種音效各佔一條、永遠不還，頁面 16 條用完後連背景音樂都開不起來。
 *   - 一次性音效（ev.once）：整段聲音一次送到，不是依時間送，所以不受「最多超前 3 秒」限制，長音效才不會被切掉開頭。
 *   - 同時在響的條數到 MAX_ONCE 時不再開新的一次性音效，留位置給背景音樂這類迴圈緩衝；到 MAX_ALL 才拒絕迴圈緩衝。
 * 每段聲音一行的 PCM_AUDIO 統計（音量、排隊秒數…）預設不算也不印：o.log 為真（WINE_AUDIO_STATS=1）才做。錯誤訊息一律印。
 * 舊墊片沒有結束紀錄：要開新串流而位置不夠時，把早就播完的關掉。 */
const MAX_ONCE = 12, MAX_ALL = 15, AHEAD_SEC = 3, IDLE_MS = 2000, LAG_MS = 300, CHUNK = 196608, BPS = 176400;

function createPcmStreams(o) {
  const { post, Converter, applyGain, toBase64 } = o, now = o.now || (() => Date.now()), gain = o.gain === undefined ? 1 : o.gain, flow = o.flow || (() => null);
  const streams = new Map();   // 緩衝編號 -> { id, opened, once, endAt, queuedSec, startAt, converter, refused }
  const tails = new Map();     // 已送 close、尾音還在響的：串流名 -> 預計播完時間
  const stats = { dropped: 0, trimmed: 0, clipped: 0, opened: 0, closed: 0, refused: 0, peak: 0, bytesIn: 0 };   // bytesIn：guest 產出 PCM 總量，coop spin 偵測的進展訊號（m0_run）
  let warned = false;
  const say = (text) => post({ type: 'stderr', text });
  const sounding = () => { const t = now(); let n = 0; for (const [k, end] of tails) if (end <= t) tails.delete(k); n = tails.size; for (const s of streams.values()) if (s.opened && !tails.has(s.id)) n++; return n; };
  const close = (s) => {
    if (!s.opened) return;
    s.opened = false; stats.closed++; if (s.endAt > now()) tails.set(s.id, s.endAt);
    const m = { type: 'cd_audio', action: 'close', id: s.id, drain: true }, f = flow(); if (f) f.pcmEnd(m); else post(m);
  };
  const open = (s) => {
    let n = sounding();
    if (n >= MAX_ONCE) { for (const x of streams.values()) if (x.opened && x.endAt + IDLE_MS < now()) close(x); n = sounding(); }
    if (n >= (s.once ? MAX_ONCE : MAX_ALL) && !tails.has(s.id)) {
      stats.refused++;
      if (!warned) { warned = true; say('[wine] 同時播放的聲音太多（' + n + ' 個），部分' + (s.once ? '音效' : '聲音') + '沒有播出；背景音樂不受影響。此訊息只顯示一次。\n'); }
      return false;
    }
    tails.delete(s.id); post({ type: 'cd_audio', action: 'open', id: s.id, rate: 44100, channels: 2 }); s.opened = true; stats.opened++; stats.peak = Math.max(stats.peak, sounding());
    return true;
  };
  return {
    /** 即時存檔：每條串流的進度與轉換器內部狀態（接續取樣率轉換的相位）。頁面已排隊、還沒播的聲音不存：讀回後到下一段送來之前是靜音 */
    saveState: () => ({ streams: [...streams].map(([k, s]) => [k, Object.assign({}, s, { converter: Object.assign({}, s.converter) })]), tails: [...tails] }),
    /** 讀回：先把正在響的立刻切掉（不播尾音），再照存檔重新開串流。這裡不查時間，免得推動驗收用的虛擬時鐘 */
    loadState(d) {
      for (const s of streams.values()) if (s.opened) { stats.closed++; const m = { type: 'cd_audio', action: 'close', id: s.id }, f = flow(); if (f) f.pcmEnd(m); else post(m); }
      streams.clear(); tails.clear(); if (!d) return;
      for (const [k, s] of d.streams) {
        streams.set(k, Object.assign({}, s, { converter: Object.assign(new Converter(), s.converter) }));
        if (s.opened) { stats.opened++; post({ type: 'cd_audio', action: 'open', id: s.id, rate: 44100, channels: 2 }); }
      }
      for (const [k, t] of d.tails) tails.set(k, t);
    },
    /** 下游還存著幾毫秒聲音（依時間送的串流裡最多的那條）；一次性音效不算 */
    aheadMs: () => { const t = now(); let a = 0; for (const s of streams.values()) if (s.opened && !s.once) a = Math.max(a, s.endAt - LAG_MS - t); return a; },
    stats: () => Object.assign({ open: [...streams.values()].filter((s) => s.opened).length, held: streams.size, sounding: sounding() }, stats),
    push(ev) {
      try {
        const t = now(), key = ev.stream || 0; let s = streams.get(key);
        if (ev.end === 3) {   // 客體停止／換位置／靜音：已排好的聲音和尾音立刻切掉（不 drain）
          const id = s ? s.id : (key ? 'wine-pcm-' + key : 'wine-pcm');
          if ((s && s.opened) || tails.has(id)) { if (s && s.opened) stats.closed++; const m = { type: 'cd_audio', action: 'close', id }, f = flow(); if (f) f.pcmEnd(m); else post(m); }
          tails.delete(id); streams.delete(key); return;
        }
        if (ev.end) { if (s) { close(s); streams.delete(key); } return; }
        if (!s) { s = { id: key ? 'wine-pcm-' + key : 'wine-pcm', opened: false, once: !!ev.once, endAt: 0, queuedSec: 0, startAt: t, converter: new Converter(), refused: false }; streams.set(key, s);
          /* 沒有結束紀錄的舊墊片／被拒絕的一次性音效不會自己消失：條目只增不減。
             沒開著、且尾音早已播完的在這裡清掉，上限約 64 條＋正在響的。 */
          if (streams.size > 64) for (const [k, x] of streams) if (k !== key && !x.opened && x.endAt + 10000 < t) streams.delete(k); }
        if (s.refused && s.once) return;   // 這一次播放已經拒絕：後面的段落也不播，不要從中間冒出來
        const frameBytes = ev.channels * (ev.bits / 8), byteRate = ev.rate * frameBytes;
        let raw = ev.pcm instanceof Uint8Array ? ev.pcm : new Uint8Array(ev.pcm);
        if (!raw.byteLength) return;
        stats.bytesIn += raw.byteLength;
        if (!s.once) {   // 依時間送的串流：超前即時 3 秒以上時只留最新的尾段（舊程式會重送整塊緩衝）
          const allow = (t - s.startAt) / 1000 + AHEAD_SEC - s.queuedSec;
          if (allow <= 0) { stats.dropped += Math.round(raw.byteLength / byteRate * BPS); return; }
          const max = Math.floor(allow * byteRate / frameBytes) * frameBytes;
          if (raw.byteLength > max) { stats.trimmed += raw.byteLength - max; raw = raw.subarray(raw.byteLength - max); }
        }
        if (!s.opened && !open(s)) { s.refused = true; return; }
        s.queuedSec += raw.byteLength / byteRate; s.endAt = Math.max(s.endAt, t + LAG_MS) + raw.byteLength / byteRate * 1000;
        const conv = s.converter.push(raw, { sampleRate: ev.rate, channels: ev.channels, bitsPerSample: ev.bits }).bytes;
        if (!conv.byteLength) return;
        const g = applyGain(conv, gain), pcm = g.bytes; stats.clipped += g.clipped;
        for (let off = 0; off < pcm.byteLength; off += CHUNK) {
          const part = pcm.subarray(off, Math.min(pcm.byteLength, off + CHUNK)), q = { type: 'cd_audio', action: 'queue', id: s.id, data: o.raw ? part.slice() : toBase64(part) };   // raw：收件人是同一執行緒的混音器，直接給位元組
          if (s.once) q.once = true;
          const f = flow(); if (f) f.pcm(q, part.byteLength); else post(q);
        }
        if (!o.log) return;
        let sumSq = 0, peak = 0, nonzero = 0; const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
        for (let i = 0; i + 1 < pcm.byteLength; i += 2) { const v = dv.getInt16(i, true); sumSq += v * v; const a = Math.abs(v); if (a > peak) peak = a; if (v) nonzero++; }
        // bytes= 是轉換後（44100 立體聲 16 位元）的量；aheadSec＝已排隊秒數減掉這條串流開始後經過的時間
        const samples = Math.floor(pcm.byteLength / 2);
        say('PCM_AUDIO stream=' + key + ' vol=' + (ev.volume == null ? '?' : ev.volume) + ' rate=' + ev.rate + ' ch=' + ev.channels + ' bits=' + ev.bits +
          ' guestBytes=' + raw.byteLength + ' bytes=' + pcm.byteLength + ' audioSec=' + (pcm.byteLength / BPS).toFixed(3) + ' aheadSec=' + (s.queuedSec - (t - s.startAt) / 1000).toFixed(2) +
          ' peak=' + peak + ' rms=' + (samples ? Math.round(Math.sqrt(sumSq / samples) * 10) / 10 : 0) + ' nonzero=' + nonzero + ' dropped=' + stats.dropped + ' trimmed=' + stats.trimmed +
          ' gain=' + gain + ' clipped=' + stats.clipped + ' open=' + sounding() + '\n');
      } catch (e) { say('PCM_AUDIO error ' + String(e && e.message || e) + '\n'); }
    },
  };
}
module.exports = { createPcmStreams, MAX_ONCE, MAX_ALL };
