'use strict';
/*
 * pcm_bridge.js — Wine 客體音訊到宿主 Web Audio 的 PCM 橋接核心
 * （DESIGN.TODO.wine-audio.md 路線 2/3/4 的共用出口，cdaudio 見
 * DESIGN.TODO.virtual-media.md 音訊層）。
 *
 * 這一層只做可獨立驗證的純 JS 工作，不假裝 waveOut/DirectSound/mcicda
 * 已接上：
 *   1. 格式正規化：客體常見 8-bit unsigned / 16-bit signed、mono/stereo、
 *      11025/22050/44100/48000 Hz，統一轉 canonical s16le（預設
 *      44100 Hz stereo，與 CD audio 及 audio_host stream 相同）。
 *   2. PcmCaptureSink：累積轉換後 PCM、增量統計 RMS/peak/nonzero、
 *      匯出 WAV（sampler 驗證用）、切 base64 chunk 餵 audio_host
 *      stream_queue。靜音明確標 silent，不冒充有聲。
 *   3. CdAudioPlayer：MCI cdaudio 語意核心（play/pause/resume/stop/
 *      seek/position/track 長度），pump() 拉 PCM；mcicda 接線時只剩
 *      把 MCI 命令對映到這裡、把 pump 結果送 sink。
 *
 * 取樣率轉換用線性內插：夠驗證與 2D 遊戲音效；高品質 sinc 之後再換，
 * 介面不變。
 */

const CANONICAL = { sampleRate: 44100, channels: 2, bitsPerSample: 16, frameBytes: 4 };

function asBytes(value, what = 'bytes') {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`${what} must be Uint8Array/ArrayBuffer`);
}

function normalizeFormat(format = {}) {
  const sampleRate = format.sampleRate === undefined ? CANONICAL.sampleRate : Number(format.sampleRate);
  const channels = format.channels === undefined ? CANONICAL.channels : Number(format.channels);
  const bitsPerSample = format.bitsPerSample === undefined ? 16 : Number(format.bitsPerSample);
  if (!Number.isInteger(sampleRate) || sampleRate < 3000 || sampleRate > 192000) {
    throw new RangeError(`invalid sampleRate: ${format.sampleRate}`);
  }
  if (channels !== 1 && channels !== 2) throw new RangeError(`invalid channels: ${format.channels}`);
  if (bitsPerSample !== 8 && bitsPerSample !== 16) {
    throw new RangeError(`invalid bitsPerSample: ${format.bitsPerSample} (only 8 unsigned / 16 signed)`);
  }
  return { sampleRate, channels, bitsPerSample, frameBytes: channels * (bitsPerSample / 8) };
}

/* 解碼成 Float32 交錯樣本，範圍 [-1, 1)。尾端不足一 frame 的 byte 丟棄並回報。 */
function decodePcm(bytes, format) {
  const fmt = normalizeFormat(format);
  const pcm = asBytes(bytes, 'PCM bytes');
  const frames = Math.floor(pcm.byteLength / fmt.frameBytes);
  const out = new Float32Array(frames * fmt.channels);
  if (fmt.bitsPerSample === 16) {
    const view = new DataView(pcm.buffer, pcm.byteOffset, frames * fmt.frameBytes);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  } else {
    for (let i = 0; i < out.length; i++) out[i] = (pcm[i] - 128) / 128;
  }
  return { samples: out, frames, droppedBytes: pcm.byteLength - frames * fmt.frameBytes, format: fmt };
}

function encodeS16(samples) {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i];
    if (v > 1) { v = 1; clipped++; } else if (v < -1) { v = -1; clipped++; }
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  return { bytes: out, clippedSamples: clipped };
}

/*
 * 任意客體格式 -> canonical（或指定）s16le：聲道對映（mono 複製、
 * stereo 降 mono 取平均）＋線性內插取樣率轉換。同格式輸入走快速路徑
 * 原樣回傳（仍複製一份，避免呼叫端之後改 buffer）。
 */
function convertPcm(bytes, fromFormat, toFormat = CANONICAL) {
  const from = normalizeFormat(fromFormat);
  const to = normalizeFormat({ ...toFormat, bitsPerSample: 16 });
  const pcm = asBytes(bytes, 'PCM bytes');
  if (from.sampleRate === to.sampleRate && from.channels === to.channels && from.bitsPerSample === 16) {
    const frames = Math.floor(pcm.byteLength / from.frameBytes);
    return {
      bytes: pcm.slice(0, frames * from.frameBytes),
      frames,
      droppedBytes: pcm.byteLength - frames * from.frameBytes,
      clippedSamples: 0,
      format: to,
    };
  }
  const decoded = decodePcm(pcm, from);
  const inFrames = decoded.frames;
  const outFrames = inFrames === 0 ? 0 : Math.round(inFrames * to.sampleRate / from.sampleRate);
  const out = new Float32Array(outFrames * to.channels);
  const ratio = from.sampleRate / to.sampleRate;
  for (let f = 0; f < outFrames; f++) {
    const pos = f * ratio;
    const i0 = Math.min(Math.floor(pos), inFrames - 1);
    const i1 = Math.min(i0 + 1, inFrames - 1);
    const frac = pos - Math.floor(pos);
    for (let c = 0; c < to.channels; c++) {
      const pick = (frame) => {
        if (from.channels === to.channels) return decoded.samples[frame * from.channels + c];
        if (from.channels === 1) return decoded.samples[frame];
        return (decoded.samples[frame * 2] + decoded.samples[frame * 2 + 1]) / 2;
      };
      out[f * to.channels + c] = pick(i0) * (1 - frac) + pick(i1) * frac;
    }
  }
  const encoded = encodeS16(out);
  return { bytes: encoded.bytes, frames: outFrames, droppedBytes: decoded.droppedBytes, clippedSamples: encoded.clippedSamples, format: to };
}

function encodeWav(s16Bytes, format = CANONICAL) {
  const fmt = normalizeFormat({ ...format, bitsPerSample: 16 });
  const pcm = asBytes(s16Bytes, 'WAV PCM bytes');
  const dataBytes = pcm.byteLength - (pcm.byteLength % fmt.frameBytes);
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const tag = (offset, text) => { for (let i = 0; i < 4; i++) out[offset + i] = text.charCodeAt(i); };
  tag(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, fmt.channels, true);
  view.setUint32(24, fmt.sampleRate, true);
  view.setUint32(28, fmt.sampleRate * fmt.frameBytes, true);
  view.setUint16(32, fmt.frameBytes, true);
  view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, dataBytes, true);
  out.set(pcm.subarray(0, dataBytes), 44);
  return out;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}


/*
 * 串流轉換器（HANDOFF 2.191）：dsound shim 的 record 邊界任意，
 * 每段獨立 convertPcm 會 (a) 尾端不足 frame 的 byte 被丟棄累積漂移，
 * 起點 %4=2 時整段左右互換；(b) 11025->44100 線性內插相位每段重置，
 * 段邊界 click/跳變。此類保留 leftover byte 與 resample 相位
 * （含最後一 frame 供內插），切塊方式不影響輸出串流。
 */
class PcmStreamConverter {
  constructor({ format = CANONICAL } = {}) {
    this.format = normalizeFormat({ ...format, bitsPerSample: 16 });
    this.from = null;
    this.leftover = new Uint8Array(0);
    this.buf = new Float32Array(0); // 已解碼未消耗 frame（交錯，from.channels）
    this.pos = 0; // 下一個輸出 frame 在 buf 中的輸入位置（float）
    this.droppedBytes = 0;
    this.formatResets = 0;
  }
  reset() {
    this.leftover = new Uint8Array(0);
    this.buf = new Float32Array(0);
    this.pos = 0;
  }
  push(bytes, fromFormat) {
    const from = normalizeFormat(fromFormat);
    if (!this.from || from.sampleRate !== this.from.sampleRate ||
        from.channels !== this.from.channels || from.bitsPerSample !== this.from.bitsPerSample) {
      if (this.from) this.formatResets++;
      this.from = from;
      this.reset();
    }
    let pcm = asBytes(bytes, 'PCM bytes');
    // canonical 快路徑：44100/stereo/s16 且無 leftover/相位殘留時原樣通過，
    // 不做 float 解碼+內插+重編碼（合成量測約 0.95ms/100ms 音訊，純浪費）。
    if (!this.leftover.byteLength && this.buf.length === 0 && this.pos === 0 &&
        from.sampleRate === this.format.sampleRate && from.channels === this.format.channels && from.bitsPerSample === 16) {
      const frames = Math.floor(pcm.byteLength / from.frameBytes);
      this.leftover = pcm.slice(frames * from.frameBytes);
      return { bytes: pcm.slice(0, frames * from.frameBytes), frames, droppedBytes: 0, clippedSamples: 0, leftoverBytes: this.leftover.byteLength, format: this.format };
    }
    if (this.leftover.byteLength) {
      const joined = new Uint8Array(this.leftover.byteLength + pcm.byteLength);
      joined.set(this.leftover, 0); joined.set(pcm, this.leftover.byteLength);
      pcm = joined;
    }
    const frames = Math.floor(pcm.byteLength / from.frameBytes);
    this.leftover = pcm.slice(frames * from.frameBytes);
    // 這段每個聲音封包都走（遊戲裡每秒約 170 次），直接用型別陣列寫：不建立中間陣列、不逐取樣呼叫函式。
    // 尚未消耗的輸入與新輸入接成一塊 Float32（交錯，from.channels）。
    const inCh = from.channels, outCh = this.format.channels;
    if (frames > 0) {
      const n = frames * inCh, old = this.buf.length, merged = new Float32Array(old + n);
      merged.set(this.buf, 0);
      if (from.bitsPerSample === 16) {
        const s16 = (pcm.byteOffset & 1) ? new Int16Array(pcm.slice(0, n * 2).buffer) : new Int16Array(pcm.buffer, pcm.byteOffset, n);   // 客體端與宿主端都是小端
        for (let i = 0; i < n; i++) merged[old + i] = s16[i] / 32768;
      } else {
        for (let i = 0; i < n; i++) merged[old + i] = (pcm[i] - 128) / 128;
      }
      this.buf = merged;
    }
    const buf = this.buf, inFrames = buf.length / inCh;
    const ratio = from.sampleRate / this.format.sampleRate;
    let pos = this.pos, k = 0;
    const out = new Int16Array(Math.max(0, Math.ceil((inFrames - 1 - pos) / ratio) + 2) * outCh);
    const f = Math.fround;
    // 需 pos+1 frame 才能內插；最後一 frame 留到下一段（相位連續）。內插結果在 [-1,1) 內，不會削波。
    while (pos + 1 < inFrames) {
      const i0 = pos | 0, frac = pos - i0, keep = 1 - frac;
      if (inCh === outCh) {
        for (let c = 0; c < outCh; c++) { const j = i0 * inCh + c; out[k++] = Math.round(f(buf[j] * keep + buf[j + inCh] * frac) * 32767); }
      } else if (inCh === 1) {
        const v = Math.round(f(buf[i0] * keep + buf[i0 + 1] * frac) * 32767);
        for (let c = 0; c < outCh; c++) out[k++] = v;
      } else {
        out[k++] = Math.round(f((buf[i0 * 2] + buf[i0 * 2 + 1]) / 2 * keep + (buf[i0 * 2 + 2] + buf[i0 * 2 + 3]) / 2 * frac) * 32767);
      }
      pos += ratio;
    }
    const consumed = Math.min(Math.floor(pos), Math.max(0, inFrames - 1));
    if (consumed > 0) {
      this.buf = buf.slice(consumed * inCh);
      pos -= consumed;
    }
    this.pos = pos;
    return {
      bytes: new Uint8Array(out.buffer, 0, k * 2),
      frames: k / outCh,
      droppedBytes: 0,
      clippedSamples: 0,
      leftoverBytes: this.leftover.byteLength,
      format: this.format,
    };
  }
}

/*
 * 擷取 sink：waveOutWrite / dsound buffer / cdaudio pump 的 PCM 都先進
 * 這裡轉 canonical、統計、留 WAV 證據，再以 base64 chunk 餵 audio_host
 * stream_queue（data 欄位就是 base64 s16le）。drain 之後統計保留，
 * 已 drain 的 byte 不再占記憶體；wav() 只含尚未 drain 的部分，
 * 要完整 WAV 就在 drain 前取。
 */
class PcmCaptureSink {
  constructor({ format = CANONICAL } = {}) {
    this.format = normalizeFormat({ ...format, bitsPerSample: 16 });
    this.chunks = [];
    this.queuedBytes = 0;
    this.totalFrames = 0;
    this.totalSamples = 0;
    this.nonzeroSamples = 0;
    this.sumSquares = 0;
    this.peak = 0;
    this.clippedSamples = 0;
    this.droppedBytes = 0;
    this.pushes = 0;
  }
  push(bytes, fromFormat = this.format) {
    const converted = convertPcm(bytes, fromFormat, this.format);
    this.pushes++;
    this.droppedBytes += converted.droppedBytes;
    this.clippedSamples += converted.clippedSamples;
    if (converted.frames > 0) {
      const view = new DataView(converted.bytes.buffer, converted.bytes.byteOffset, converted.bytes.byteLength);
      const samples = converted.frames * this.format.channels;
      for (let i = 0; i < samples; i++) {
        const v = view.getInt16(i * 2, true);
        const normalized = v / 32768;
        this.sumSquares += normalized * normalized;
        if (v !== 0) this.nonzeroSamples++;
        const abs = Math.abs(normalized);
        if (abs > this.peak) this.peak = abs;
      }
      this.totalFrames += converted.frames;
      this.totalSamples += samples;
      this.chunks.push(converted.bytes);
      this.queuedBytes += converted.bytes.byteLength;
    }
    return { frames: converted.frames, queuedBytes: this.queuedBytes };
  }
  stats() {
    return {
      format: { sampleRate: this.format.sampleRate, channels: this.format.channels, bitsPerSample: 16 },
      pushes: this.pushes,
      frames: this.totalFrames,
      samples: this.totalSamples,
      durationSeconds: this.totalFrames / this.format.sampleRate,
      nonzeroSamples: this.nonzeroSamples,
      rms: this.totalSamples ? Math.sqrt(this.sumSquares / this.totalSamples) : 0,
      peak: this.peak,
      clippedSamples: this.clippedSamples,
      droppedBytes: this.droppedBytes,
      queuedBytes: this.queuedBytes,
      silent: this.nonzeroSamples === 0,
    };
  }
  pcm() {
    const out = new Uint8Array(this.queuedBytes);
    let offset = 0;
    for (const chunk of this.chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
  }
  wav() { return encodeWav(this.pcm(), this.format); }
  /* 切出至多 maxBytes 的 base64 payload（frame 對齊），供 stream_queue。 */
  drainBase64(maxBytes = 64 * 1024) {
    const limit = Math.max(this.format.frameBytes, Math.floor(maxBytes / this.format.frameBytes) * this.format.frameBytes);
    const take = Math.min(limit, this.queuedBytes - (this.queuedBytes % this.format.frameBytes));
    if (take <= 0) return null;
    const all = this.pcm();
    const head = all.slice(0, take);
    const rest = all.slice(take);
    this.chunks = rest.byteLength ? [rest] : [];
    this.queuedBytes = rest.byteLength;
    return { data: bytesToBase64(head), bytes: take, frames: take / this.format.frameBytes, remainingBytes: this.queuedBytes };
  }
  clear() { this.chunks = []; this.queuedBytes = 0; }
}

/*
 * MCI cdaudio 語意核心。tracks: [{number?, title?, pcm}]，pcm 為
 * 44100/16/stereo s16le（virtual_media createVirtualCdrom 的 audioTracks
 * 直接可用）。時間單位 frame 與 ms 互換；play 可指定 from/to（MCI
 * play from/to），播完 mode 回 stopped 且 position 停在結尾。
 */
class CdAudioPlayer {
  constructor(tracks = []) {
    this.tracks = tracks.map((track, index) => {
      const pcm = asBytes(track.pcm || track.bytes || track, `audio track ${index + 1}`);
      const frames = Math.floor(pcm.byteLength / CANONICAL.frameBytes);
      return {
        number: track.number === undefined ? index + 1 : track.number,
        title: track.title || '',
        pcm: pcm.slice(0, frames * 4),
        frames,
      };
    });
    this.mode = 'stopped'; // stopped | playing | paused
    this.trackIndex = this.tracks.length ? 0 : -1;
    this.positionFrames = 0;
    this.endFrames = null;
  }
  _track() { return this.trackIndex >= 0 ? this.tracks[this.trackIndex] : null; }
  trackCount() { return this.tracks.length; }
  trackLengthFrames(number) {
    const track = this.tracks.find((t) => t.number === number);
    if (!track) throw new RangeError(`audio track out of bounds: ${number}`);
    return track.frames;
  }
  status() {
    const track = this._track();
    return {
      mode: this.mode,
      track: track ? track.number : 0,
      positionFrames: this.positionFrames,
      positionMs: Math.round(this.positionFrames * 1000 / CANONICAL.sampleRate),
      trackFrames: track ? track.frames : 0,
      trackMs: track ? Math.round(track.frames * 1000 / CANONICAL.sampleRate) : 0,
    };
  }
  play({ track = null, fromFrames = null, toFrames = null } = {}) {
    if (track !== null) {
      const index = this.tracks.findIndex((t) => t.number === track);
      if (index < 0) throw new RangeError(`audio track out of bounds: ${track}`);
      if (index !== this.trackIndex) { this.trackIndex = index; this.positionFrames = 0; }
    }
    const current = this._track();
    if (!current) throw new RangeError('no audio tracks');
    if (fromFrames !== null) this.positionFrames = Math.max(0, Math.min(fromFrames, current.frames));
    this.endFrames = toFrames === null ? current.frames : Math.max(this.positionFrames, Math.min(toFrames, current.frames));
    this.mode = this.positionFrames >= this.endFrames ? 'stopped' : 'playing';
    return this.status();
  }
  pause() { if (this.mode === 'playing') this.mode = 'paused'; return this.status(); }
  resume() {
    const current = this._track();
    if (this.mode === 'paused' && current && this.positionFrames < (this.endFrames === null ? current.frames : this.endFrames)) {
      this.mode = 'playing';
    }
    return this.status();
  }
  stop() { this.mode = 'stopped'; this.endFrames = null; return this.status(); }
  seekFrames(frames) {
    const current = this._track();
    if (!current) throw new RangeError('no audio tracks');
    this.positionFrames = Math.max(0, Math.min(frames, current.frames));
    if (this.mode === 'playing' && this.endFrames !== null && this.positionFrames >= this.endFrames) this.mode = 'stopped';
    return this.status();
  }
  seekMs(ms) { return this.seekFrames(Math.round(ms * CANONICAL.sampleRate / 1000)); }
  /* playing 時拉至多 maxFrames 的 PCM；paused/stopped 回空。ended 表示播到 end。 */
  pump(maxFrames = 4096) {
    const current = this._track();
    if (this.mode !== 'playing' || !current) {
      return { pcm: new Uint8Array(0), frames: 0, ended: false, ...this.status() };
    }
    const end = this.endFrames === null ? current.frames : this.endFrames;
    const frames = Math.max(0, Math.min(maxFrames, end - this.positionFrames));
    const pcm = current.pcm.slice(this.positionFrames * 4, (this.positionFrames + frames) * 4);
    this.positionFrames += frames;
    const ended = this.positionFrames >= end;
    if (ended) this.mode = 'stopped';
    return { pcm, frames, ended, ...this.status() };
  }
}

/* §2.338 host 音訊增益（winecfg AUDIO_GAIN，Gage 2026-12-21 決策）：
 * 對 canonical s16le 套用增益並削波（clamp -32768..32767，不得溢位
 * 回繞）。gain 已由 winecfg_profiles.normalizeAudioGain 正規化
 * （0..16、預設 1）；這裡再防禦性夾限，壞輸入視為 1（零行為差）。
 * gain===1 原樣複製回傳。回傳 { bytes, clipped }，clipped 為被削波
 * 的樣本數，供出口統計判讀增益是否過頭。 */
function applyAudioGainS16(bytes, gain) {
  const src = asBytes(bytes, 'PCM bytes');
  let g = Number(gain);
  if (!Number.isFinite(g)) g = 1;
  g = Math.min(16, Math.max(0, g));
  const out = new Uint8Array(src.byteLength);
  if (g === 1) { out.set(src); return { bytes: out, clipped: 0 }; }
  const dvIn = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const dvOut = new DataView(out.buffer);
  let clipped = 0;
  for (let i = 0; i + 1 < src.byteLength; i += 2) {
    let v = Math.round(dvIn.getInt16(i, true) * g);
    if (v > 32767) { v = 32767; clipped++; }
    else if (v < -32768) { v = -32768; clipped++; }
    dvOut.setInt16(i, v, true);
  }
  if (src.byteLength % 2) out[src.byteLength - 1] = src[src.byteLength - 1];
  return { bytes: out, clipped };
}

module.exports = {
  CANONICAL,
  normalizeFormat,
  decodePcm,
  convertPcm,
  applyAudioGainS16,
  encodeWav,
  bytesToBase64,
  PcmCaptureSink,
  PcmStreamConverter,
  CdAudioPlayer,
};
