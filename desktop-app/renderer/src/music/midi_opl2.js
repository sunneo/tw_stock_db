/* 標準 MIDI（SMF）→ OPL2 離線渲染（UMD，純邏輯，不碰 DOM／網路）。授權：MIT（自寫）。
 *
 * 用途：Doom 等遊戲的音樂改用 OPL2（FM 合成）聲音。音色表 GENMIDI 由使用者的 WAD 在執行時讀入（本檔不內含任何音色資料）。
 * 晶片模擬用 musiclib/musiclib_opl2.js 的 FaOpl2（本檔只寫暫存器，不改它）。
 *
 * 限制（照實）：
 *   - OPL2 只有 9 個旋律聲道；超過時偷走最早開始的音（沒有混音優先權）。
 *   - 打擊樂（MIDI 第 10 聲道）用 GENMIDI 的打擊樂音色（128 + 音符−35），每個音佔一個旋律聲道，不用 OPL 的節奏模式。
 *   - GENMIDI 的「雙聲部」音色只用第一個聲部（第二個聲部與細調 fine tuning 略過）。
 *   - 沒有延音踏板（CC64）、沒有左右聲道（OPL2 是單聲道，輸出兩聲道相同）、沒有顫音／揺擺（只用晶片內建的）。
 *   - 音量：力度 × 聲道音量（CC7）× 表情（CC11）換算成載波的總音量（TL）；衰減近似。
 *   - 音高彎曲以 ±2 半音計。
 *
 * 用法：
 *   var r = FaMidiOpl.renderSmf(smfBytes, genmidiBytes, { rate: 22050, tail: 1 });
 *   // r = { rate, channels: 2, frames, seconds, pcm: Uint8Array（s16le 交錯立體聲） }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaMidiOpl = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CHIP_RATE = 49716;                       // OPL2 的 F-number 換算用時脈（與 musiclib_opl2 的 CHIP_RATE 相同）
  var MOD_OFF = [0, 1, 2, 8, 9, 10, 16, 17, 18];   // 九個旋律聲道的調變器運算元位址（載波 = +3）
  var NCH = 9, NINST = 175;
  var GENMIDI_MAGIC = '#OPL_II#';

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // GENMIDI：8 位元組標頭 + 175 個音色 × 36 位元組（與 Doom 的格式相同；每個音色：旗標 u16、細調 u8、固定音符 u8、兩個聲部 × 16 位元組）
  // 聲部（16 位元組）：調變器 6 位元組（tremolo、attack、sustain、waveform、scale、level）、回授 1、載波 6、未用 1、基準音符偏移 int16
  function parseGenmidi(u8) {
    if (!u8 || u8.length < 8 + NINST * 36) { throw new Error('GENMIDI 太短'); }
    var magic = String.fromCharCode.apply(null, Array.prototype.slice.call(u8, 0, 8));
    if (magic !== GENMIDI_MAGIC) { throw new Error('不是 GENMIDI 音色表（缺 #OPL_II# 標頭）'); }
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [];
    function op(p) { return { trem: u8[p], att: u8[p + 1], sus: u8[p + 2], wave: u8[p + 3], scale: u8[p + 4], level: u8[p + 5] }; }
    for (var i = 0; i < NINST; i++) {
      var o = 8 + i * 36, voices = [];
      for (var v = 0; v < 2; v++) {
        var b = o + 4 + v * 16;
        voices.push({ mod: op(b), fb: u8[b + 6], car: op(b + 7), base: dv.getInt16(b + 14, true) });
      }
      out.push({ flags: dv.getUint16(o, true), fine: u8[o + 2], fixed: u8[o + 3], voices: voices });
    }
    return out;
  }

  // 標準 MIDI：全部軌道合併成一條依刻度排序的事件表；tempo 事件另外記（kind 'tempo'）
  function parseSmf(b) {
    if (b[0] !== 0x4d || b[1] !== 0x54 || b[2] !== 0x68 || b[3] !== 0x64) { throw new Error('不是標準 MIDI 檔（缺 MThd）'); }
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var hl = dv.getUint32(4), ntrk = dv.getUint16(10), div = dv.getUint16(12);
    if (div & 0x8000) { throw new Error('SMPTE 時間碼的 MIDI 不支援'); }
    var ev = [], order = 0, p = 8 + hl;
    for (var k = 0; k < ntrk && p + 8 <= b.length; k++) {
      var id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]), len = dv.getUint32(p + 4);
      p += 8;
      var end = Math.min(b.length, p + len);
      if (id === 'MTrk') {
        var st = { q: p }, t = 0, run = 0;
        var vlq = function () { var v = 0, c; do { c = b[st.q++]; v = v * 128 + (c & 0x7f); } while ((c & 0x80) && st.q < end); return v; };
        while (st.q < end) {
          t += vlq();
          var s = b[st.q];
          if (s === 0xFF) {
            st.q++; var mt = b[st.q++], ml = vlq();
            if (mt === 0x51 && ml >= 3) { ev.push({ tick: t, order: order++, kind: 'tempo', a: (b[st.q] << 16) | (b[st.q + 1] << 8) | b[st.q + 2], b: 0 }); }
            st.q += ml;
            if (mt === 0x2F) { break; }
            continue;
          }
          if (s === 0xF0 || s === 0xF7) { st.q++; var sl = vlq(); st.q += sl; continue; }
          if (s & 0x80) { run = s; st.q++; } else { s = run; }
          var hi = s & 0xF0, ch = s & 0x0F;
          var d1 = b[st.q++];
          var d2 = (hi === 0xC0 || hi === 0xD0) ? 0 : b[st.q++];
          ev.push({ tick: t, order: order++, kind: hi, ch: ch, a: d1, b: d2 });
        }
      }
      p = end;
    }
    ev.sort(function (x, y) { return (x.tick - y.tick) || (x.order - y.order); });
    return { div: div, events: ev };
  }

  // 刻度 → 取樣位置（取樣率 rate）；tempo 事件在它的刻度之後生效
  function toSamples(smf, rate) {
    var tempo = 500000, sec = 0, last = 0, out = [];
    for (var i = 0; i < smf.events.length; i++) {
      var e = smf.events[i];
      sec += (e.tick - last) * tempo / (smf.div * 1e6);
      last = e.tick;
      if (e.kind === 'tempo') { tempo = e.a; continue; }
      e.at = Math.round(sec * rate);
      out.push(e);
    }
    return out;
  }

  // 頻率（Hz）→ 八度 block 與 F-number：fnum = f × 2^(20−block) ÷ CHIP_RATE，取最小的 block 使 fnum < 1024（精度最高）
  function freqToBlockFnum(f) {
    for (var b = 0; b < 8; b++) {
      var fn = Math.round(f * Math.pow(2, 20 - b) / CHIP_RATE);
      if (fn < 1024) { return { block: b, fnum: Math.max(1, fn) }; }
    }
    return { block: 7, fnum: 1023 };
  }

  function getOpl2(opts) {
    if (opts && opts.opl2) { return opts.opl2; }
    if (typeof FaOpl2 !== 'undefined') { return FaOpl2; }
    return require('../musiclib/musiclib_opl2.js');   // Node（測試）用；瀏覽器載入時請用 opts.opl2 或全域 FaOpl2
  }

  function renderSmf(smfBytes, genmidiBytes, opts) {
    opts = opts || {};
    var rate = opts.rate || 22050, tail = opts.tail == null ? 1 : opts.tail;
    var inst = parseGenmidi(genmidiBytes);
    var smf = parseSmf(smfBytes);
    var evs = toSamples(smf, rate);
    var chip = getOpl2(opts).create(rate);
    chip.write(0x01, 0x20);                    // 波形選擇致能

    var voices = [], chans = [], c, m;
    for (c = 0; c < NCH; c++) { voices.push({ on: false, midi: -1, note: -1, inst: -1, t: 0, block: 0, fnum: 0, carBase: 0, fb: 0 }); }
    for (m = 0; m < 16; m++) { chans.push({ prog: 0, vol: 100, expr: 127, bend: 8192 }); }

    function regOp(off, o, tl) {
      chip.write(0x20 + off, o.trem);
      chip.write(0x60 + off, o.att);
      chip.write(0x80 + off, o.sus);
      chip.write(0xE0 + off, o.wave);
      chip.write(0x40 + off, (o.scale & 0xC0) | (tl & 0x3F));
    }
    function instrumentOf(midiCh, note) {
      if (midiCh === 9) { return 128 + clamp(note - 35, 0, NINST - 129); }
      return clamp(chans[midiCh].prog, 0, 127);
    }
    function pitchOf(v) {
      var n = v.note, I = inst[v.inst], vo = I.voices[0];
      if (I.flags & 1) { n = I.fixed; }
      n += vo.base;
      var bend = (chans[v.midi].bend - 8192) / 8192 * 2;
      return 440 * Math.pow(2, (n + bend - 69) / 12);
    }
    function writeFreq(c, keyOn) {
      var v = voices[c], fb = freqToBlockFnum(pitchOf(v));
      v.block = fb.block; v.fnum = fb.fnum;
      chip.write(0xA0 + c, fb.fnum & 0xFF);
      chip.write(0xB0 + c, (keyOn ? 0x20 : 0) | (fb.block << 2) | (fb.fnum >> 8));
    }
    function applyLevel(c) {
      var v = voices[c], car = inst[v.inst].voices[0].car;
      var vm = chans[v.midi].vol / 127 * chans[v.midi].expr / 127 * v.vel / 127;
      var add = vm <= 0.001 ? 63 : Math.round(-20 * Math.log(vm) / Math.LN10 / 0.75);
      chip.write(0x40 + MOD_OFF[c] + 3, (car.scale & 0xC0) | clamp(car.level + add, 0, 63));
    }
    function noteOff(c) {
      var v = voices[c];
      if (!v.on) { return; }
      v.on = false;
      chip.write(0xB0 + c, (v.block << 2) | (v.fnum >> 8));
    }
    function noteOn(midiCh, note, vel) {
      var c, best = -1, bestT = Infinity;
      for (c = 0; c < NCH; c++) { if (!voices[c].on) { best = c; break; } if (voices[c].t < bestT) { bestT = voices[c].t; best = c; } }
      c = best;
      noteOff(c);
      var idx = instrumentOf(midiCh, note), I = inst[idx], vo = I.voices[0];
      var v = voices[c];
      v.midi = midiCh; v.note = note; v.inst = idx; v.vel = vel; v.on = true; v.t = (v.t || 0) + 1;
      v.fb = vo.fb;
      regOp(MOD_OFF[c], vo.mod, vo.mod.level);
      regOp(MOD_OFF[c] + 3, vo.car, vo.car.level);
      chip.write(0xC0 + c, vo.fb);
      applyLevel(c);
      writeFreq(c, true);
    }
    function updateChannel(midiCh) {
      for (var c = 0; c < NCH; c++) {
        if (voices[c].on && voices[c].midi === midiCh) { applyLevel(c); writeFreq(c, true); }
      }
    }
    function handle(e) {
      var m = e.ch;
      if (e.kind === 0x90) { if (e.b > 0) { noteOn(m, e.a, e.b); } else { releaseNote(m, e.a); } return; }
      if (e.kind === 0x80) { releaseNote(m, e.a); return; }
      if (e.kind === 0xC0) { chans[m].prog = e.a; return; }
      if (e.kind === 0xE0) { chans[m].bend = e.a | (e.b << 7); updateChannel(m); return; }
      if (e.kind === 0xB0) {
        if (e.a === 7) { chans[m].vol = e.b; updateChannel(m); }
        else if (e.a === 11) { chans[m].expr = e.b; updateChannel(m); }
        else if (e.a === 120 || e.a === 123) { for (var c = 0; c < NCH; c++) { if (voices[c].midi === m) { noteOff(c); } } }
      }
    }
    function releaseNote(m, note) {
      for (var c = 0; c < NCH; c++) { if (voices[c].on && voices[c].midi === m && voices[c].note === note) { noteOff(c); return; } }
    }

    var last = evs.length ? evs[evs.length - 1].at : 0;
    var total = last + Math.round(tail * rate);
    var out = new Float32Array(total), pos = 0;
    for (var i = 0; i < evs.length; i++) {
      var e = evs[i];
      if (e.at > pos) { chip.render(out, pos, e.at - pos); pos = e.at; }
      handle(e);
    }
    if (total > pos) { chip.render(out, pos, total - pos); }

    var pcm = new Uint8Array(total * 4), dv = new DataView(pcm.buffer);
    for (var k = 0; k < total; k++) {
      var s = Math.round(clamp(out[k], -1, 1) * 0.5 * 32767);
      dv.setInt16(k * 4, s, true); dv.setInt16(k * 4 + 2, s, true);
    }
    return { rate: rate, channels: 2, frames: total, seconds: total / rate, pcm: pcm };
  }

  // AudioBuffer（或同介面的物件）→ {rate, channels: 2, frames, pcm（s16le 立體聲交錯）}；單聲道就兩邊相同
  function pcmS16Stereo(buf) {
    var n = buf.length, nc = buf.numberOfChannels, L = buf.getChannelData(0), R = nc > 1 ? buf.getChannelData(1) : L;
    var pcm = new Uint8Array(n * 4), dv = new DataView(pcm.buffer), i;
    for (i = 0; i < n; i++) {
      dv.setInt16(i * 4, Math.round(clamp(L[i], -1, 1) * 32767), true);
      dv.setInt16(i * 4 + 2, Math.round(clamp(R[i], -1, 1) * 32767), true);
    }
    return { rate: buf.sampleRate, channels: 2, frames: n, pcm: pcm };
  }

  return { parseGenmidi: parseGenmidi, parseSmf: parseSmf, freqToBlockFnum: freqToBlockFnum, renderSmf: renderSmf, NINST: NINST, MOD_OFF: MOD_OFF, pcmS16Stereo: pcmS16Stereo };
}));
