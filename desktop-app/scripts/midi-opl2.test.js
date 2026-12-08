'use strict';
// renderer/src/music/midi_opl2.js 的測試：只用自造的 GENMIDI 與 SMF（不讀任何 WAD、不下載）。
// 執行：node scripts/midi-opl2.test.js
const assert = require('assert');
const path = require('path');
const O = require(path.join(__dirname, '..', 'renderer', 'src', 'music', 'midi_opl2.js'));

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }

// 自造的 GENMIDI：每個音色都是「單聲部、基準偏移 0、載波倍頻 1」的簡單正弦（音色 0 用來測音高）
function fakeGenmidi() {
  const u = new Uint8Array(8 + 175 * 36);
  u.set(Buffer.from('#OPL_II#', 'latin1'), 0);
  for (let i = 0; i < 175; i++) {
    const o = 8 + i * 36;
    u[o] = 0; u[o + 1] = 0;                         // 旗標 0（非固定音、非雙聲部）
    for (let v = 0; v < 2; v++) {
      const b = o + 4 + v * 16;
      u[b] = 0x01; u[b + 1] = 0xF0; u[b + 2] = 0x20; u[b + 3] = 0x00; u[b + 4] = 0x00; u[b + 5] = 0x3F;   // 調變器：倍頻 1、總音量 63（幾乎不出聲；連接 1 時只聽載波）
      u[b + 6] = 0x01;                                                                                     // 回授 0、連接 1（加成）
      u[b + 7] = 0x01; u[b + 8] = 0xF0; u[b + 9] = 0x07; u[b + 10] = 0x00; u[b + 11] = 0x00; u[b + 12] = 0x00; // 載波：倍頻 1、總音量 0（最大）
      new DataView(u.buffer).setInt16(b + 14, 0, true);                                                    // 基準音符偏移 0
    }
  }
  return u;
}
const GM = fakeGenmidi();

// 最小 SMF 寫入（格式 0、單軌、division 96、tempo 120 BPM）
function vlq(v) { const g = [v & 0x7f]; v >>>= 7; while (v) { g.unshift((v & 0x7f) | 0x80); v >>>= 7; } return g; }
function smf(events, div) {
  const tr = [];
  for (const [dt, bytes] of events) tr.push(...vlq(dt), ...bytes);
  tr.push(0, 0xFF, 0x2F, 0);
  const b = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (div >> 8) & 255, div & 255, 0x4d, 0x54, 0x72, 0x6b];
  const n = tr.length;
  return new Uint8Array([...b, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...tr]);
}
const TEMPO = [0, [0xFF, 0x51, 3, 0x07, 0xA1, 0x20]];   // 500000 μs ＝ 120 BPM

function rms(a, s, e) { let q = 0; for (let i = s; i < e; i++) q += a[i] * a[i]; return Math.sqrt(q / Math.max(1, e - s)); }
function mono(pcm) { const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), n = pcm.length / 4, o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = dv.getInt16(i * 4, true) / 32768; return o; }
function zcFreq(a, s, e, rate) { let z = 0; for (let i = s + 1; i < e; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) z++; return z / 2 / ((e - s) / rate); }

test('GENMIDI：175 個音色、表頭檢查', () => {
  const g = O.parseGenmidi(GM);
  assert.strictEqual(g.length, 175);
  assert.strictEqual(g[0].voices[0].car.trem & 15, 1);
  assert.throws(() => O.parseGenmidi(new Uint8Array(100)), /太短/);
  const bad = fakeGenmidi(); bad[0] = 0x58;
  assert.throws(() => O.parseGenmidi(bad), /#OPL_II#/);
});

test('SMF：不是 MThd 就拒絕；執行狀態（running status）正確展開', () => {
  assert.throws(() => O.parseSmf(new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0])), /MThd/);
  const f = smf([TEMPO, [0, [0x90, 60, 100]], [10, [64, 90]], [10, [0x80, 60, 0]]], 96);   // 第二個音符沿用 0x90 狀態
  const s = O.parseSmf(f);
  const on = s.events.filter((e) => e.kind === 0x90);
  assert.strictEqual(on.length, 2);
  assert.strictEqual(on[1].a, 64);
  assert.strictEqual(on[1].tick, 10);
  assert.strictEqual(s.events.filter((e) => e.kind === 0x80).length, 1);
});

test('F-number 換算：55 Hz～5 kHz 誤差 < 1%', () => {
  for (const f of [55, 110, 220, 440, 880, 1000, 1760, 3000, 5000]) {
    const { block, fnum } = O.freqToBlockFnum(f);
    const back = fnum * 49716 / Math.pow(2, 20 - block);
    assert.ok(Math.abs(back - f) / f < 0.01, 'f=' + f);
  }
});

test('單音：A4（440 Hz）按住有聲、音高正確、放開後衰減', () => {
  const f = smf([TEMPO, [0, [0x90, 69, 100]], [192, [0x80, 69, 64]]], 96);   // 1 秒
  const r = O.renderSmf(f, GM, { rate: 22050, tail: 0.5 });
  assert.strictEqual(r.channels, 2);
  assert.ok(Math.abs(r.seconds - 1.5) < 0.01);
  const m = mono(r.pcm);
  const hold = rms(m, Math.round(0.2 * 22050), Math.round(0.8 * 22050));
  const tail = rms(m, Math.round(1.35 * 22050), Math.round(1.5 * 22050));
  assert.ok(hold > 0.002, 'hold=' + hold);
  assert.ok(tail < hold / 2, 'tail=' + tail);
  const hz = zcFreq(m, Math.round(0.3 * 22050), Math.round(0.7 * 22050), 22050);
  assert.ok(Math.abs(hz - 440) / 440 < 0.03, 'hz=' + hz);
});

test('音高彎曲：最大向上彎 ＝ +2 半音（約 493.9 Hz）', () => {
  const f = smf([TEMPO, [0, [0x90, 69, 100]], [0, [0xE0, 0x7F, 0x7F]], [192, [0x80, 69, 64]]], 96);
  const m = mono(O.renderSmf(f, GM, { rate: 22050, tail: 0.2 }).pcm);
  const hz = zcFreq(m, Math.round(0.3 * 22050), Math.round(0.7 * 22050), 22050);
  const want = 440 * Math.pow(2, 2 / 12);
  assert.ok(Math.abs(hz - want) / want < 0.03, 'hz=' + hz + ' want=' + want.toFixed(1));
});

test('力度：127 比 32 大（RMS 比 > 2）', () => {
  const loud = mono(O.renderSmf(smf([TEMPO, [0, [0x90, 69, 127]], [192, [0x80, 69, 0]]], 96), GM, { rate: 22050, tail: 0 }).pcm);
  const soft = mono(O.renderSmf(smf([TEMPO, [0, [0x90, 69, 32]], [192, [0x80, 69, 0]]], 96), GM, { rate: 22050, tail: 0 }).pcm);
  const a = rms(loud, Math.round(0.2 * 22050), Math.round(0.8 * 22050)), b = rms(soft, Math.round(0.2 * 22050), Math.round(0.8 * 22050));
  assert.ok(a / b > 2, 'ratio=' + (a / b).toFixed(2));
});

test('超過 9 個旋律聲道：不丟錯、有聲（偷音）', () => {
  const ev = [TEMPO];
  for (let n = 0; n < 12; n++) ev.push([0, [0x90, 60 + n, 100]]);
  ev.push([192, [0x80, 60, 0]]);
  const r = O.renderSmf(smf(ev, 96), GM, { rate: 22050, tail: 0.2 });
  assert.ok(rms(mono(r.pcm), 0, r.frames) > 0.002);
});

test('打擊樂（第 10 聲道）與換音色不丟錯', () => {
  const r = O.renderSmf(smf([TEMPO, [0, [0xC0, 5]], [0, [0x99, 36, 110]], [96, [0x89, 36, 0]]], 96), GM, { rate: 22050, tail: 0.2 });
  assert.ok(rms(mono(r.pcm), 0, r.frames) > 0.001);
});

test('pcmS16Stereo：浮點轉 s16 交錯立體聲、超出範圍夾住、單聲道複製到左右', () => {
  const st = { length: 3, numberOfChannels: 2, sampleRate: 22050, getChannelData: (c) => (c === 0 ? new Float32Array([1, -1, 0.5]) : new Float32Array([0, 2, -2])) };
  const out = O.pcmS16Stereo(st);
  assert.strictEqual(out.rate, 22050);
  assert.strictEqual(out.channels, 2);
  assert.strictEqual(out.frames, 3);
  assert.strictEqual(out.pcm.length, 3 * 4);
  const dv = new DataView(out.pcm.buffer, out.pcm.byteOffset, out.pcm.byteLength);
  assert.strictEqual(dv.getInt16(0, true), 32767);      // L[0]=1
  assert.strictEqual(dv.getInt16(2, true), 0);          // R[0]=0
  assert.strictEqual(dv.getInt16(4, true), -32767);     // L[1]=-1
  assert.strictEqual(dv.getInt16(6, true), 32767);      // R[1]=2 → 夾到 1
  assert.strictEqual(dv.getInt16(8, true), 16384);      // L[2]=0.5 → round(16383.5)
  assert.strictEqual(dv.getInt16(10, true), -32767);    // R[2]=-2 → 夾到 -1
  const mono = { length: 2, numberOfChannels: 1, sampleRate: 44100, getChannelData: () => new Float32Array([0.25, -0.25]) };
  const m = O.pcmS16Stereo(mono);
  const md = new DataView(m.pcm.buffer, m.pcm.byteOffset, m.pcm.byteLength);
  assert.strictEqual(md.getInt16(0, true), md.getInt16(2, true));
  assert.strictEqual(md.getInt16(4, true), md.getInt16(6, true));
  assert.strictEqual(m.rate, 44100);
});

console.log('\n' + passed + ' 項通過');
