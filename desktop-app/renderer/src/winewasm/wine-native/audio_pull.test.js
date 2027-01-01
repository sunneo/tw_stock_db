'use strict';
const assert = require('assert');
const { createAudioPull, createAudioPullLive, installAudioPullWorker } = require('./audio_pull.js');
let n = 0;
const test = (name, f) => { f(); n++; };
const s16 = (vals) => { const b = new Uint8Array(vals.length * 2), dv = new DataView(b.buffer); vals.forEach((v, i) => dv.setInt16(i * 2, v, true)); return b; };
const read = (b) => { const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = []; for (let i = 0; i < b.byteLength; i += 2) out.push(dv.getInt16(i, true)); return out; };

test('pull 混音兩串流＋gain＋削波', () => {
  const p = createAudioPull({});
  p.push('a', s16([16384, 16384, 16384, 16384]));
  p.push('b', s16([16384, -16384, 32767, 0]), { gain: 1 });
  const out = read(p.pull(2));
  assert.strictEqual(out[0], 32767); // 0.5+0.5=1.0 削波邊界
  assert.strictEqual(out[1], 0);
  assert.ok(out[2] > 32760);
  assert.strictEqual(p.stats().clipped >= 1, true);
});
test('underrun 補靜音並計數', () => {
  const p = createAudioPull({});
  const out = p.pull(441);
  assert.strictEqual(out.byteLength, 441 * 4);
  assert.ok(out.every((x) => x === 0));
  assert.strictEqual(p.stats().underrunFrames, 441);
  assert.strictEqual(p.stats().underrunTicks, 1);
});
test('部分資料不算 underrun，consumedFrames 推導位置', () => {
  const p = createAudioPull({});
  p.push('m', s16(new Array(200).fill(1000))); // 100 frames
  p.pull(441);
  assert.strictEqual(p.stats().underrunFrames, 0);
  assert.strictEqual(p.stats().streams.m.consumedFrames, 100);
});
test('once 串流取乾自動移除，loop 串流保留', () => {
  const p = createAudioPull({});
  p.push('fx', s16([1, 2]), { once: true });
  p.push('bgm', s16([1, 2]));
  p.pull(1);
  assert.strictEqual(p.stats().streams.fx, undefined);
  assert.ok(p.stats().streams.bgm);
});
test('fx 鏈與 save sink 收到每份輸出', () => {
  const saved = [];
  const p = createAudioPull({ fx: [(mix) => { for (let i = 0; i < mix.length; i++) mix[i] *= 0.5; }], saveSink: { push: (b) => saved.push(b) } });
  p.push('a', s16([32767, 32767]));
  const out = read(p.pull(1));
  assert.ok(Math.abs(out[0] - 16384) <= 1);
  // saveSink 只在 tick 路徑收（pull 直接取量不經 sink）
  assert.strictEqual(saved.length, 0);
});
test('定頻 tick：假 scheduler 漂移校正、落後上限 5', () => {
  let now = 0, fn = null;
  const sched = { setInterval: (f) => { fn = f; return 1; }, clearInterval: () => { fn = null; }, now: () => now };
  const got = [];
  const p = createAudioPull({ tickMs: 10, scheduler: sched, onData: (b, m) => got.push(m) });
  assert.strictEqual(p.framesPerTick, 441);
  p.start();
  now = 10; fn();
  assert.strictEqual(got.length, 2); // t=0 與 t=10 兩 tick
  now = 10000; fn();
  assert.strictEqual(got.length, 7); // 補上限 5，不灌爆
  p.stop();
  assert.strictEqual(fn, null);
});
test('post 協定與既有 cd_audio 相容，terminate 冪等＋worker.terminate', () => {
  const msgs = []; let terminated = 0;
  let now = 0, fn = null;
  const sched = { setInterval: (f) => { fn = f; return 1; }, clearInterval: () => {}, now: () => now };
  const p = createAudioPull({ post: (m) => msgs.push(m), scheduler: sched, worker: { terminate: () => terminated++ } });
  p.push('a', s16(new Array(882).fill(500)));
  p.start(); fn();
  assert.strictEqual(msgs[0].type, 'cd_audio');
  assert.strictEqual(msgs[0].action, 'queue');
  assert.strictEqual(Buffer.from(msgs[0].data, 'base64').byteLength, 441 * 4);
  p.terminate(); p.terminate();
  assert.strictEqual(terminated, 1);
  assert.strictEqual(msgs[msgs.length - 1].action, 'close');
  assert.strictEqual(p.push('a', s16([1, 2])), false);
  assert.strictEqual(p.stats().droppedAfterTerminate, 4);
});
test('save/load 是同步點：佇列與 consumedFrames 還原', () => {
  const p = createAudioPull({});
  p.push('bgm', s16(new Array(400).fill(777)));
  p.pull(50);
  const st = p.saveState();
  const q = createAudioPull({});
  q.loadState(JSON.parse(JSON.stringify(st)));
  assert.strictEqual(q.stats().streams.bgm.queuedFrames, 150);
  assert.strictEqual(q.stats().streams.bgm.consumedFrames, 50);
  assert.deepStrictEqual(read(q.pull(2)), [777, 777, 777, 777]);
});
test('worker 掛載協定 push/save/terminate', () => {
  const sent = [];
  const scope = { postMessage: (m) => sent.push(m), onmessage: null };
  installAudioPullWorker(scope, {});
  const data = Buffer.from(s16(new Array(882).fill(300))).toString('base64');
  scope.onmessage({ data: { type: 'audio_pull', action: 'push', id: 'bgm', data } });
  scope.onmessage({ data: { type: 'audio_pull', action: 'save' } });
  assert.strictEqual(sent[0].action, 'state');
  assert.strictEqual(sent[0].state.streams[0][0], 'bgm');
  scope.onmessage({ data: { type: 'audio_pull', action: 'terminate' } });
  assert.strictEqual(sent[sent.length - 1].action, 'close');
  scope.onmessage({ data: { type: 'other', action: 'push' } }); // 不理無關訊息
});
test('非 frame 對齊尾巴丟棄', () => {
  const p = createAudioPull({});
  p.push('a', new Uint8Array(7));
  assert.strictEqual(p.stats().streams.a.queuedFrames, 1);
});

// ---- live 串接（pcm_streams 後、頁面 cdAudio 前）----
const b64 = (vals) => Buffer.from(s16(vals)).toString('base64');
function liveRig(opts) {
  const r = { msgs: [], now: 0, fn: null, saved: [], terminated: 0 };
  const sched = { setInterval: (f) => { r.fn = f; return 1; }, clearInterval: () => { r.fn = null; }, now: () => r.now };
  r.live = createAudioPullLive(Object.assign({ post: (m) => r.msgs.push(m), scheduler: sched, tickMs: 20,
    saveSink: { push: (b) => r.saved.push(b) }, worker: { terminate: () => r.terminated++ } }, opts || {}));
  r.tick = () => { if (r.fn) r.fn(); r.now += 20; };
  r.queues = () => r.msgs.filter((m) => m.action === 'queue');
  r.lastSamples = () => read(Buffer.from(r.queues()[r.queues().length - 1].data, 'base64'));
  return r;
}
test('live：cd_audio 進混音器，定頻 fill-buffer 混成單一 wine-pull，fx＋save sink 串接', () => {
  const r = liveRig({ fx: [(mix) => { for (let i = 0; i < mix.length; i++) mix[i] *= 0.5; }] });
  assert.strictEqual(r.live.handle({ type: 'stderr', text: 'x' }), false);   // 非音訊原樣交回呼叫端 post
  r.live.handle({ type: 'cd_audio', action: 'open', id: 'wine-pcm-1', rate: 44100, channels: 2 });
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'wine-pcm-1', data: b64(new Array(1764).fill(16384)) });   // 882 frames
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'wine-pcm-2', data: b64(new Array(1764).fill(16384)) });
  r.tick();
  assert.deepStrictEqual(r.msgs.map((m) => m.action + ':' + m.id), ['open:wine-pull', 'queue:wine-pull']);   // 頁面只開一條
  assert.strictEqual(Buffer.from(r.queues()[0].data, 'base64').byteLength, 882 * 4);   // 20ms 定頻取量
  assert.ok(Math.abs(r.lastSamples()[0] - 16384) <= 1);   // (0.5+0.5) 經 fx 減半
  assert.strictEqual(r.saved.length, 1);   // save sink 收到每份輸出
  assert.strictEqual(r.queues()[0].due, undefined);   // 無 flow 時不帶 due（取樣器路徑）
});
test('live：pause 停取量、resume 續播、stop 清佇列、close drain 尾音不截斷、replace 取代舊佇列', () => {
  const r = liveRig();
  const q = (id, v, frames) => r.live.handle({ type: 'cd_audio', action: 'queue', id, data: b64(new Array(frames * 2).fill(v)) });
  q('wine-cdaudio', 1000, 882 * 3); r.tick(); assert.strictEqual(r.lastSamples()[0], 1000);
  r.live.handle({ type: 'cd_audio', action: 'pause', id: 'wine-cdaudio' }); const sentBefore = r.queues().length; r.tick();
  assert.strictEqual(r.queues().length, sentBefore);   // 暫停時沒東西可取：不送靜音 assert.strictEqual(r.live.stats().streams['wine-cdaudio'].queuedFrames, 882 * 2);
  r.live.handle({ type: 'cd_audio', action: 'resume', id: 'wine-cdaudio' }); r.tick(); assert.strictEqual(r.lastSamples()[0], 1000);
  r.live.handle({ type: 'cd_audio', action: 'stop', id: 'wine-cdaudio' }); assert.strictEqual(r.live.stats().streams['wine-cdaudio'], undefined);
  q('wine-pcm-9', 2000, 100); r.live.handle({ type: 'cd_audio', action: 'close', id: 'wine-pcm-9', drain: true }); r.tick();
  assert.strictEqual(r.lastSamples()[0], 2000); assert.strictEqual(r.live.stats().streams['wine-pcm-9'], undefined);   // 尾音播完才消失
  q('wine-cdaudio', 3000, 882); r.live.handle({ type: 'cd_audio', action: 'open', id: 'wine-cdaudio' }, { replace: true }); q('wine-cdaudio', 4000, 882); r.tick();
  assert.strictEqual(r.lastSamples()[0], 4000);   // CD play 從頭：舊佇列不混進來
});
test('live：閒置停定頻不空送靜音，queue 再啟動；terminate 冪等＋worker.terminate', () => {
  const r = liveRig({ idleTicks: 3 });
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64([500, 500]) });
  for (let i = 0; i < 6 && r.fn; i++) r.tick();
  assert.strictEqual(r.fn, null);   // 全靜音 3 tick 後停
  const n0 = r.msgs.length;
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64(new Array(1764).fill(700)) });
  assert.ok(r.fn); r.tick(); assert.strictEqual(r.lastSamples()[0], 700);
  assert.strictEqual(r.msgs.filter((m) => m.action === 'open').length, 1);   // 重啟不重開頁面串流
  assert.ok(r.msgs.length > n0);
  r.live.terminate(); r.live.terminate();
  assert.strictEqual(r.terminated, 1); assert.strictEqual(r.fn, null);
  assert.deepStrictEqual(r.msgs[r.msgs.length - 1], { type: 'cd_audio', action: 'close', id: 'wine-pull', drain: true });
  assert.strictEqual(r.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64([1, 2]) }), false);
});
test('live：save/load 是唯一同步點（佇列＋paused 還原）', () => {
  const r = liveRig();
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'bgm', data: b64(new Array(1764).fill(900)) });
  r.live.handle({ type: 'cd_audio', action: 'pause', id: 'bgm' });
  const st = JSON.parse(JSON.stringify(r.live.saveState()));
  const r2 = liveRig(); r2.live.loadState(st);
  assert.strictEqual(r2.live.stats().streams.bgm.queuedFrames, 882);
  assert.strictEqual(r2.live.stats().streams.bgm.paused, true);
  r2.tick(); assert.strictEqual(r2.queues().length, 0);   // 暫停中：沒東西可取，不送靜音
  r2.live.handle({ type: 'cd_audio', action: 'resume', id: 'bgm' }); r2.tick(); assert.strictEqual(r2.lastSamples()[0], 900);
  r2.live.loadState(null); assert.strictEqual(r2.live.stats().openStreams, 0);   // 舊存檔無 pull 狀態：切掉正在響的
});
test('live 整合：pcm_streams → pull → 單一串流，不經 page_flow PCM hold', () => {
  const { createPcmStreams } = require('./pcm_streams.js'); const { createPageFlow } = require('./page_flow.js');
  const { PcmStreamConverter, applyAudioGainS16 } = require('./pcm_bridge.js');
  const r = liveRig(); const flowOut = [];
  const flow = createPageFlow({ ctl: new Int32Array(3), now: () => r.now, post: (m) => flowOut.push(m) });
  // 與 worker_entry 相同接法：post 進混音器、flow 回 null（停 PCM hold 雙緩衝）
  const S = createPcmStreams({ post: (m) => { if (!r.live.handle(m)) flowOut.push(m); }, now: () => r.now,
    Converter: PcmStreamConverter, applyGain: applyAudioGainS16, toBase64: (b) => Buffer.from(b).toString('base64'), flow: () => null });
  S.push({ stream: 1, rate: 22050, channels: 2, bits: 16, volume: 0, pcm: Buffer.alloc(22050 * 4 / 10, 5) });   // 0.1 秒背景音樂
  S.push({ stream: 2, rate: 22050, channels: 1, bits: 16, volume: 0, once: true, pcm: Buffer.alloc(2205 * 2, 9) });
  S.push({ end: 1, stream: 2 });
  for (let i = 0; i < 6; i++) r.tick();
  assert.ok(r.queues().length >= 5); assert.ok(r.msgs.every((m) => m.id === 'wine-pull'));
  assert.ok(r.queues().some((m) => read(Buffer.from(m.data, 'base64')).some((v) => v !== 0)));
  assert.strictEqual(flow.pcmIds(), 0); assert.strictEqual(flow.busy(), false); assert.strictEqual(flowOut.length, 0);
  assert.strictEqual(S.stats().open, 1);   // once 音效已 close、背景音樂仍開
});

test('live 背壓：頁面停住未 ack 超限就丟 tick 不堆積，ack 後恢復', () => {
  const ctl = new Int32Array(3);
  const r = liveRig({ ackCtl: ctl, maxUnacked: 3 });
  r.live.handle({ type: 'cd_audio', action: 'queue', id: 'bgm', data: b64(new Array(1764 * 20).fill(600)) });
  for (let i = 0; i < 10; i++) r.tick();
  assert.strictEqual(r.queues().length, 4);   // sent 4 後 unacked>3 開始丟
  assert.ok(r.live.stats().droppedTicks >= 5);
  assert.strictEqual(r.queues()[0].once, true); assert.strictEqual(r.queues()[0].ms, 20); assert.ok(r.queues()[0].due !== undefined);
  Atomics.add(ctl, 2, 4); r.tick(); assert.strictEqual(r.queues().length, 5);   // 頁面恢復 ack 後再送
});
console.log('audio_pull.test.js OK', n);

test('live：靜音不排隊、沒資料不送 queue，切斷（close 不 drain）後不再送', () => {
  const sent = []; let tick = null, t = 1000;
  const live = createAudioPullLive({ post: (m) => sent.push(m), scheduler: { setInterval: (f) => { tick = f; return 1; }, clearInterval: () => {}, now: () => t } });
  const b64 = (v) => Buffer.from(s16(new Array(1764 * 4).fill(v))).toString('base64');
  live.handle({ type: 'cd_audio', action: 'open', id: 'a', rate: 44100, channels: 2 });
  live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64(0) });
  assert.strictEqual(live.pull.stats().streams.a, undefined);
  live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64(500) });
  t += 20; tick(); const n = sent.filter((m) => m.action === 'queue').length; assert.ok(n >= 1);
  live.handle({ type: 'cd_audio', action: 'close', id: 'a' });
  for (let i = 0; i < 20; i++) { t += 20; tick(); }
  assert.strictEqual(sent.filter((m) => m.action === 'queue').length, n);
});

test('live：延遲緩衝——只補到目標量；來源斷糧不送、不拉長；恢復後補回目標量', () => {
  const r = liveRig({ latencyMs: 60 });
  const q = (frames) => r.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: b64(new Array(frames * 2).fill(900)) });
  const sentFrames = () => r.queues().reduce((n, m) => n + Buffer.from(m.data, 'base64').byteLength / 4, 0);
  q(44100); r.tick(); assert.strictEqual(sentFrames(), 2646);        // 第一次補到 60ms
  r.tick(); assert.strictEqual(sentFrames(), 2646 + 882);            // 之後每拍只補用掉的 20ms
  r.live.handle({ type: 'cd_audio', action: 'stop', id: 'a' });
  const n = r.queues().length; for (let i = 0; i < 10; i++) r.tick(); assert.strictEqual(r.queues().length, n);
  q(100); r.tick(); assert.strictEqual(sentFrames(), 2646 + 882 + 100);   // 只拿到 100 就送 100
});

test('live：同一執行緒的來源直接給位元組，混出的結果和 base64 相同', () => {
  const a = liveRig({ latencyMs: 60 }), b = liveRig({ latencyMs: 60 });
  const bytes = s16(new Array(882 * 2).fill(900));
  a.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: Buffer.from(bytes).toString('base64') });
  b.live.handle({ type: 'cd_audio', action: 'queue', id: 'a', data: bytes });
  a.tick(); b.tick();
  assert.deepStrictEqual(b.queues().map((m) => m.data), a.queues().map((m) => m.data));
});
