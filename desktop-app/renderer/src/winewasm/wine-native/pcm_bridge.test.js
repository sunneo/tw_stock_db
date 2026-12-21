'use strict';
const assert = require('assert');
const {
  CANONICAL,
  normalizeFormat,
  convertPcm,
  encodeWav,
  PcmCaptureSink,
  PcmStreamConverter,
  CdAudioPlayer,
  applyAudioGainS16,
} = require('./pcm_bridge.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

function sineS16({ rate = 44100, channels = 2, seconds = 0.1, freq = 440, amp = 0.5 }) {
  const frames = Math.round(rate * seconds);
  const buf = Buffer.alloc(frames * channels * 2);
  for (let f = 0; f < frames; f++) {
    const v = Math.round(Math.sin(2 * Math.PI * freq * f / rate) * amp * 32767);
    for (let c = 0; c < channels; c++) buf.writeInt16LE(v, (f * channels + c) * 2);
  }
  return buf;
}

test('normalizeFormat validates guest formats', () => {
  assert.deepStrictEqual(normalizeFormat({ sampleRate: 22050, channels: 1, bitsPerSample: 8 }),
    { sampleRate: 22050, channels: 1, bitsPerSample: 8, frameBytes: 1 });
  assert.throws(() => normalizeFormat({ sampleRate: 100 }), /sampleRate/);
  assert.throws(() => normalizeFormat({ channels: 6 }), /channels/);
  assert.throws(() => normalizeFormat({ bitsPerSample: 24 }), /bitsPerSample/);
});

test('canonical passthrough is byte-identical and drops partial frame', () => {
  const pcm = sineS16({});
  const withTail = Buffer.concat([pcm, Buffer.from([1, 2, 3])]);
  const out = convertPcm(withTail, CANONICAL);
  assert.deepStrictEqual(Buffer.from(out.bytes), pcm);
  assert.strictEqual(out.droppedBytes, 3);
  assert.strictEqual(out.frames, 4410);
});

test('8-bit unsigned mono 22050 converts to stereo 44100 s16', () => {
  const frames = 2205; // 0.1s
  const pcm = Buffer.alloc(frames);
  for (let f = 0; f < frames; f++) {
    pcm[f] = 128 + Math.round(Math.sin(2 * Math.PI * 440 * f / 22050) * 64);
  }
  const out = convertPcm(pcm, { sampleRate: 22050, channels: 1, bitsPerSample: 8 });
  assert.strictEqual(out.frames, 4410);
  const view = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength);
  for (let f = 0; f < out.frames; f += 97) {
    assert.strictEqual(view.getInt16(f * 4, true), view.getInt16(f * 4 + 2, true), 'mono duplicated to both channels');
  }
  const sink = new PcmCaptureSink();
  sink.push(pcm, { sampleRate: 22050, channels: 1, bitsPerSample: 8 });
  const stats = sink.stats();
  assert.ok(Math.abs(stats.rms - 0.5 / Math.SQRT2) < 0.01, `rms ${stats.rms}`);
  assert.strictEqual(stats.silent, false);
});

test('sink stats: sine RMS/peak, silence is explicit', () => {
  const sink = new PcmCaptureSink();
  sink.push(sineS16({ amp: 0.5 }), CANONICAL);
  let stats = sink.stats();
  assert.strictEqual(stats.frames, 4410);
  assert.ok(Math.abs(stats.durationSeconds - 0.1) < 1e-9);
  assert.ok(Math.abs(stats.rms - 0.5 / Math.SQRT2) < 0.002, `rms ${stats.rms}`);
  assert.ok(Math.abs(stats.peak - 0.5) < 0.002, `peak ${stats.peak}`);
  assert.ok(stats.nonzeroSamples > stats.samples * 0.99);

  const quiet = new PcmCaptureSink();
  quiet.push(Buffer.alloc(44100 * 4), CANONICAL);
  stats = quiet.stats();
  assert.strictEqual(stats.rms, 0);
  assert.strictEqual(stats.silent, true);
  assert.strictEqual(stats.nonzeroSamples, 0);
});

test('WAV encode has a parseable RIFF header and exact data', () => {
  const pcm = sineS16({ seconds: 0.05 });
  const wav = Buffer.from(encodeWav(pcm, CANONICAL));
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(wav.readUInt32LE(4), 36 + pcm.length);
  assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE');
  assert.strictEqual(wav.readUInt16LE(20), 1);
  assert.strictEqual(wav.readUInt16LE(22), 2);
  assert.strictEqual(wav.readUInt32LE(24), 44100);
  assert.strictEqual(wav.readUInt32LE(28), 44100 * 4);
  assert.strictEqual(wav.readUInt16LE(34), 16);
  assert.strictEqual(wav.toString('ascii', 36, 40), 'data');
  assert.strictEqual(wav.readUInt32LE(40), pcm.length);
  assert.deepStrictEqual(wav.subarray(44), pcm);
});

test('drainBase64 is frame-aligned and round-trips for stream_queue', () => {
  const sink = new PcmCaptureSink();
  const pcm = sineS16({ seconds: 0.1 });
  sink.push(pcm, CANONICAL);
  const first = sink.drainBase64(4097); // not frame aligned on purpose
  assert.strictEqual(first.bytes % 4, 0);
  assert.deepStrictEqual(Buffer.from(first.data, 'base64'), pcm.subarray(0, first.bytes));
  const rest = sink.drainBase64(1 << 20);
  assert.deepStrictEqual(Buffer.from(rest.data, 'base64'), pcm.subarray(first.bytes));
  assert.strictEqual(sink.drainBase64(), null);
  assert.strictEqual(sink.stats().queuedBytes, 0);
  assert.strictEqual(sink.stats().frames, 4410, 'stats survive drain');
});

test('CdAudioPlayer MCI semantics: play/pump/pause/seek/end', () => {
  const track1 = sineS16({ seconds: 0.2, freq: 440 });
  const track2 = sineS16({ seconds: 0.1, freq: 880 });
  const player = new CdAudioPlayer([{ title: 'a', pcm: track1 }, { title: 'b', pcm: track2 }]);
  assert.strictEqual(player.trackCount(), 2);
  assert.strictEqual(player.trackLengthFrames(1), 8820);
  assert.strictEqual(player.status().mode, 'stopped');
  assert.strictEqual(player.pump(100).frames, 0, 'stopped pumps nothing');

  player.play({ track: 1 });
  let chunk = player.pump(4410);
  assert.strictEqual(chunk.frames, 4410);
  assert.strictEqual(chunk.ended, false);
  assert.deepStrictEqual(Buffer.from(chunk.pcm), track1.subarray(0, 4410 * 4));

  player.pause();
  assert.strictEqual(player.status().mode, 'paused');
  assert.strictEqual(player.pump(4410).frames, 0, 'paused pumps nothing');
  assert.strictEqual(player.status().positionFrames, 4410);

  player.resume();
  chunk = player.pump(999999);
  assert.strictEqual(chunk.frames, 4410);
  assert.strictEqual(chunk.ended, true);
  assert.strictEqual(player.status().mode, 'stopped');
  assert.strictEqual(player.status().positionMs, 200);

  // MCI play from/to on track 2, then seek while paused.
  player.play({ track: 2, fromFrames: 1000, toFrames: 2000 });
  chunk = player.pump(999999);
  assert.strictEqual(chunk.frames, 1000);
  assert.deepStrictEqual(Buffer.from(chunk.pcm), track2.subarray(1000 * 4, 2000 * 4));
  player.play({ track: 2 });
  player.pause();
  player.seekMs(50);
  assert.strictEqual(player.status().positionFrames, 2205);
  player.stop();
  assert.strictEqual(player.status().mode, 'stopped');
  assert.throws(() => player.play({ track: 9 }), /out of bounds/);
});

test('player PCM through sink yields verifiable non-silent stats', () => {
  const player = new CdAudioPlayer([{ pcm: sineS16({ seconds: 0.25, amp: 0.25 }) }]);
  const sink = new PcmCaptureSink();
  player.play({});
  for (;;) {
    const chunk = player.pump(2048);
    if (chunk.frames) sink.push(chunk.pcm, CANONICAL);
    if (chunk.ended || chunk.frames === 0) break;
  }
  const stats = sink.stats();
  assert.strictEqual(stats.frames, 11025);
  assert.ok(Math.abs(stats.rms - 0.25 / Math.SQRT2) < 0.002, `rms ${stats.rms}`);
  assert.strictEqual(stats.silent, false);
  assert.strictEqual(Buffer.from(sink.wav()).readUInt32LE(40), 11025 * 4);
});

test('stream converter: chunk splits (incl. odd bytes) do not swap L/R or reset phase', () => {
  const frames = 11025;
  const buf = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * f / 11025) * 16000), f * 4);
    buf.writeInt16LE(Math.round(Math.cos(2 * Math.PI * 440 * f / 11025) * 16000), f * 4 + 2);
  }
  const fmt = { sampleRate: 11025, channels: 2, bitsPerSample: 16 };
  const run = (cuts) => {
    const c = new PcmStreamConverter(); const outs = []; let off = 0;
    for (const n of cuts) { outs.push(Buffer.from(c.push(buf.subarray(off, off + n), fmt).bytes)); off += n; }
    outs.push(Buffer.from(c.push(buf.subarray(off), fmt).bytes));
    return Buffer.concat(outs);
  };
  const whole = run([]);
  for (const cuts of [[2], [1, 3, 5, 7, 11], [4410, 2, 999], [4, 4, 4, 12345]]) {
    assert.deepStrictEqual(run(cuts), whole, `cuts ${cuts}`);
  }
  assert.ok(Math.abs(whole.length - convertPcm(buf, fmt).bytes.byteLength) <= 16);
  assert.ok(whole.readInt16LE(2) > 15000 && Math.abs(whole.readInt16LE(0)) < 1000, 'L/R not swapped');
});

test('applyAudioGainS16: gain 1 identity, x8 scales, clipping clamps without wraparound', () => {
  const src = Buffer.alloc(8);
  [0, 1000, -1000, 1297].forEach((v, i) => src.writeInt16LE(v, i * 2));
  const id = applyAudioGainS16(src, 1);
  assert.deepStrictEqual(Buffer.from(id.bytes), src);
  assert.strictEqual(id.clipped, 0);
  const g8 = applyAudioGainS16(src, 8);
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => Buffer.from(g8.bytes).readInt16LE(i * 2)), [0, 8000, -8000, 10376]);
  assert.strictEqual(g8.clipped, 0);
  const hot = Buffer.alloc(4);
  hot.writeInt16LE(20000, 0); hot.writeInt16LE(-20000, 2);
  const clipped = applyAudioGainS16(hot, 8);
  assert.strictEqual(Buffer.from(clipped.bytes).readInt16LE(0), 32767);
  assert.strictEqual(Buffer.from(clipped.bytes).readInt16LE(2), -32768);
  assert.strictEqual(clipped.clipped, 2);
  // 壞輸入視為 1、超上限夾到 16、0 全靜音
  assert.deepStrictEqual(Buffer.from(applyAudioGainS16(src, NaN).bytes), src);
  assert.strictEqual(Buffer.from(applyAudioGainS16(src, 100).bytes).readInt16LE(2), 16000);
  assert.ok(Buffer.from(applyAudioGainS16(src, 0).bytes).every((b) => b === 0));
});

console.log(`pcm_bridge.test: ${passed} passed`);
