'use strict';
// 客體音效 → 執行器串流 → 頁面流量控制 → 音訊主機，整條路用假的時鐘跑：開關後歸零、尾音完整、音效太多時背景音樂不中斷
const assert = require('assert'); const { createPcmStreams, MAX_ONCE } = require('./pcm_streams.js'); const { createPageFlow } = require('./page_flow.js');
const { PcmStreamConverter, applyAudioGainS16 } = require('./pcm_bridge.js'); const A = require('../../gui/audio_host.js');
function rig() {
  const r = { t: 1000, log: [], stats: null, queued: {}, refused: 0 }, srcs = [];
  class Ctx { constructor() { this.state = 'running'; this.destination = {}; } get currentTime() { return r.t / 1000; } resume() { return Promise.resolve(); } createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    createBuffer(c, n, rate) { const d = [0, 1].map(() => new Float32Array(n)); return { duration: n / rate, getChannelData: (k) => d[k] }; }
    createBufferSource() { const s = { connect() {}, start(t) { s.t0 = t; s.t1 = t + s.buffer.duration; srcs.push(s); }, stop() { if (!s.done) { s.cut = true; s.done = true; } } }; return s; } }
  const H = A.create({ AudioContext: Ctx }), ctl = new Int32Array(new SharedArrayBuffer(16)), open = new Set();
  const page = (m) => {   // 和 floating-assistant 的 cdAudio 相同的規則
    if (m.type !== 'cd_audio') { r.log.push(m.text || ''); return; }
    const start = () => { try { H.handle({ cmd: 'stream_open', id: m.id, rate: 44100, channels: 2 }); open.add(m.id); return true; } catch (_) { r.refused++; return false; } };
    if (m.action === 'open') start(); else if (m.action === 'close') { if (open.delete(m.id)) H.handle({ cmd: 'stream_close', id: m.id, drain: m.drain }); }
    else if (m.action === 'queue') { if (open.has(m.id) || start()) { H.handle({ cmd: 'stream_queue', id: m.id, data: m.data }); r.queued[m.id] = (r.queued[m.id] || 0) + Buffer.from(m.data, 'base64').length / 176400; } Atomics.add(ctl, 2, 1); }
  };
  const flow = r.flow = createPageFlow({ ctl, now: () => r.t, post: page });
  r.S = createPcmStreams({ post: page, now: () => r.t, flow: () => flow, Converter: PcmStreamConverter, applyGain: applyAudioGainS16, toBase64: (b) => Buffer.from(b).toString('base64') });
  r.step = (ms) => { r.t += ms; for (const s of srcs) if (!s.done && s.t1 * 1000 <= r.t) { s.done = true; if (s.onended) s.onended(); } flow.pump(); };
  r.srcs = srcs; r.host = () => H.stats().streams;
  r.once = (stream, sec, rate = 22050) => { let left = Math.round(sec * rate) * 2; const pcm = Buffer.alloc(65536, 3); while (left > 0) { const n = Math.min(left, 65536); r.S.push({ stream, rate, channels: 1, bits: 16, volume: 0, once: true, pcm: pcm.subarray(0, n) }); left -= n; } r.S.push({ end: 1, stream }); };
  r.loop = (stream, sec) => r.S.push({ stream, rate: 22050, channels: 2, bits: 16, volume: 0, pcm: Buffer.alloc(Math.round(sec * 22050) * 4, 5) });
  return r;
}
{ // 200 個不同的音效緩衝＋一直在播的背景音樂
  const r = rig(); let peak = 0;
  for (let i = 0; i < 200; i++) { r.once(100 + i, 0.6); for (let k = 0; k < 2; k++) { r.loop(1, 0.1); r.step(100); } peak = Math.max(peak, r.host()); }
  assert(peak <= 8, '同時 ' + peak); assert.strictEqual(r.refused, 0); assert.strictEqual(r.S.stats().refused, 0);
  for (let i = 0; i < 200; i++) assert(Math.abs(r.queued['wine-pcm-' + (100 + i)] - 0.6) < 0.001, '尾音不完整 ' + r.queued['wine-pcm-' + (100 + i)]);
  assert(!r.srcs.some((s) => s.cut), '有聲音被切斷'); assert(Math.abs(r.queued['wine-pcm-1'] - 40) < 0.01);
  r.S.push({ end: 2, stream: 1 }); r.step(5000); assert.strictEqual(r.host(), 0); assert.strictEqual(r.S.stats().held, 0); assert.strictEqual(r.flow.pcmIds(), 0, '計時紀錄要清掉');
}
{ // 同時放 40 個長音效：多的不播、只講一次，背景音樂照播；空出來後又能播
  const r = rig(); r.loop(1, 0.1);
  for (let i = 0; i < 40; i++) r.once(10 + i, 5); r.step(100); r.loop(1, 0.1); r.loop(2, 0.1);   // 第二首迴圈音樂在滿的時候才開
  assert(r.host() <= 16 && r.refused === 0); assert.strictEqual(r.S.stats().refused, 40 - (MAX_ONCE - 1)); assert(r.queued['wine-pcm-2'] > 0.09, '音樂被音效擠掉');
  assert.strictEqual(r.log.filter((x) => x.startsWith('[wine]')).length, 1); r.step(6000); r.once(99, 1); assert(r.queued['wine-pcm-99'] > 0.99);
}
{ // 8 秒的一次性音效整段都要送到；依時間送的串流仍受 3 秒上限
  const r = rig(); r.once(5, 8); assert(Math.abs(r.queued['wine-pcm-5'] - 8) < 0.001, String(r.queued['wine-pcm-5'])); r.loop(6, 5); assert(r.queued['wine-pcm-6'] <= 3.01);
}
{ // 舊墊片沒有結束紀錄：播完的會讓位
  const r = rig(); for (let i = 0; i < 60; i++) { r.loop(20 + i, 0.2); r.step(500); } assert.strictEqual(r.refused, 0); assert(r.queued['wine-pcm-79'] > 0.19); assert(r.host() <= 15);
}
{ // 頁面停住時送出的結束紀錄排在聲音後面；沒播完就停住也會收乾淨
  const r = rig(); const ctl = r.flow; r.once(1, 0.3); r.step(5000); assert.strictEqual(r.host(), 0); assert.strictEqual(ctl.pcmIds(), 0);
}
{ // 即時存檔讀回：正在響的切掉，下一段聲音重新開
  const r = rig(); r.loop(1, 0.5); r.once(2, 1); r.S.loadState(null); assert.strictEqual(r.S.stats().open, 0); assert.strictEqual(r.S.stats().sounding, 0); r.loop(1, 0.5); assert.strictEqual(r.S.stats().open, 1); assert.strictEqual(r.refused, 0);
}
{ // 即時存檔：中途存、讀回到另一份，之後送出的聲音逐位元組相同（含取樣率轉換的相位），串流也重新開好
  let t = 1000; const mk = () => { const out = [], S = createPcmStreams({ post: (m) => out.push(m), now: () => t, Converter: PcmStreamConverter, applyGain: applyAudioGainS16, toBase64: (b) => Buffer.from(b).toString('base64') }); return { out, S }; };
  const part = (i, n) => Buffer.from(Array.from({ length: n * 4 }, (_, k) => (k * 37 + i * 11) & 255)), send = (x, i) => { x.S.push({ stream: 1, rate: 22050, channels: 2, bits: 16, volume: 0, pcm: part(i, 701 + i) }); x.S.push({ stream: 2, rate: 11025, channels: 1, bits: 16, volume: 0, once: true, pcm: part(i + 3, 333) }); };
  const a = mk(), b = mk(); for (let i = 0; i < 5; i++) { send(a, i); t += 20; }
  send(b, 9); b.S.loadState(a.S.saveState()); assert.strictEqual(b.S.stats().open, 2); assert.deepStrictEqual(b.out.slice(-4).map((m) => m.action), ['close', 'close', 'open', 'open']);
  a.out.length = b.out.length = 0; const t0 = t; for (let i = 5; i < 12; i++) { send(a, i); t += 20; } t = t0; for (let i = 5; i < 12; i++) { send(b, i); t += 20; }
  assert(a.out.length > 10); assert.deepStrictEqual(b.out, a.out);
}
{ // 每段聲音一行的統計預設不印；開了才印；錯誤一律印
  const mk = (log, bad) => { const out = [], S = createPcmStreams({ post: (m) => out.push(m), log, Converter: bad ? class { push() { throw new Error('壞'); } } : PcmStreamConverter, applyGain: applyAudioGainS16, toBase64: (b) => Buffer.from(b).toString('base64') });
    S.push({ stream: 1, rate: 22050, channels: 2, bits: 16, volume: 0, pcm: Buffer.alloc(8820, 5) }); return out; };
  const text = (o) => o.filter((m) => m.type === 'stderr').map((m) => m.text), pcm = (o) => o.filter((m) => m.action === 'queue').map((m) => m.data).join();
  assert.deepStrictEqual(text(mk(false)), []); assert.match(text(mk(true))[0], /^PCM_AUDIO stream=1 .*peak=1285 .*nonzero=\d/); assert.strictEqual(pcm(mk(false)), pcm(mk(true))); assert.match(text(mk(false, true))[0], /^PCM_AUDIO error 壞/);
}
console.log('pcm_streams OK：200 個音效開關歸零、尾音完整、滿載時背景音樂不中斷');
