// FamiTracker / NSF 匯出純函式 FaFamiTracker(node 與瀏覽器都能跑;設計見 DESIGN.music-famitracker.md)。
// 輸入是 FaMidi 的 song 物件 {ppq,tempos,timesig,title,tracks:[{name,channel,program,drum,notes:[{t,d,n,v}]}]}。
// fromSong 先量化到 row 網格並映射到 NES 2A03 五聲道:2 pulse、triangle、noise、DPCM(無取樣,僅占位)。
// 輸出:(a) FamiTracker .txt 文字格式(0.4.2 text export) (b) .ftm 二進位(0.4.6,FILE_VER 0x0440,block 結構)
//      (c) .nsf(NESM header + 自組 6502 play routine 直接寫 APU register)。
// parseText / parseFtm / parseNsf 可讀回驗證 round-trip。壞輸入夾進合法範圍,不丟例外(格式完全不對才丟)。
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaFamiTracker = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const CH = ['pulse1', 'pulse2', 'triangle', 'noise', 'dpcm'];
  const clampI = (v, lo, hi, d) => { v = Math.round(Number(v)); return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  const NOTE_NAMES = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];

  // ── song → module ──────────────────────────────────────────────
  // module = {title, author, copyright, speed, tempo, rowsPerPattern, rowsPerBeat,
  //           frames: [[patIdx x5]...], patterns: [ [ [cell...rows] x5 ] ...per pattern index space per channel ],
  //           channels: [{patterns:[rows...]} x5], instruments:[{name,duty}]}
  // cell = null | {note:midi, inst, vol:0-15} | {cut:true}
  function fromSong(song, opts) {
    opts = opts || {};
    const ppq = clampI(song && song.ppq, 24, 9600, 480);
    const rowsPerBeat = clampI(opts.rowsPerBeat, 1, 16, 4);
    const rowsPerPattern = clampI(opts.rowsPerPattern, 1, 256, 64);
    const bpm0 = (song && song.tempos && song.tempos[0] && song.tempos[0].bpm) || 120;
    let speed = 6, tempo = Math.round(bpm0 * (4 / rowsPerBeat));
    while (tempo > 255 && speed > 1) { speed = Math.max(1, speed >> 1); tempo = Math.round(tempo / 2); }
    tempo = clampI(tempo, 32, 255, 150);
    const ticksPerRow = ppq / rowsPerBeat;
    const tracks = ((song && song.tracks) || []).filter(t => t && t.notes && t.notes.length);
    const drums = tracks.filter(t => t.drum || t.channel === 9);
    const melodic = tracks.filter(t => !(t.drum || t.channel === 9));
    // 聲道指派:旋律軌依序 pulse1、pulse2、triangle,多出的併入 pulse2(同 row 取高音);鼓軌→noise。
    const assign = melodic.map((t, i) => i === 0 ? 0 : i === 1 ? 1 : i === 2 ? 2 : 1);
    let maxRow = 0;
    const rowNotes = [new Map(), new Map(), new Map(), new Map(), new Map()]; // ch -> row -> {note,vol,end}
    const put = (ch, row, note, vol, endRow) => {
      const m = rowNotes[ch], cur = m.get(row);
      const better = !cur || (ch === 2 ? note < cur.note : note > cur.note) || (note === cur.note && vol > cur.vol);
      if (better) m.set(row, { note, vol, end: endRow });
      if (endRow > maxRow) maxRow = endRow;
    };
    melodic.forEach((t, i) => {
      const ch = assign[i];
      for (const nt of t.notes) {
        const row = Math.max(0, Math.round(nt.t / ticksPerRow));
        const end = Math.max(row + 1, Math.round((nt.t + Math.max(1, nt.d)) / ticksPerRow));
        put(ch, row, clampI(nt.n, 24, 119, 60), clampI(Math.round((nt.v || 100) / 127 * 15), 1, 15, 12), end);
      }
    });
    for (const t of drums) for (const nt of t.notes) {
      const row = Math.max(0, Math.round(nt.t / ticksPerRow));
      // 鼓音高→noise period index(0=最高頻);kick 低、hat 高的粗映射
      const idx = clampI(Math.round((60 - nt.n) / 3) + 8, 0, 15, 8);
      put(3, row, idx, clampI(Math.round((nt.v || 100) / 127 * 15), 1, 15, 12), row + 1);
    }
    const totalRows = Math.max(rowsPerPattern, Math.ceil((maxRow + 1) / rowsPerPattern) * rowsPerPattern);
    const nFrames = totalRows / rowsPerPattern;
    // 每聲道 pattern 去重
    const channels = CH.map((name, ch) => {
      const pats = [], seen = new Map(), order = [];
      for (let f = 0; f < nFrames; f++) {
        const rows = [];
        for (let r = 0; r < rowsPerPattern; r++) {
          const gr = f * rowsPerPattern + r, hit = rowNotes[ch].get(gr);
          if (hit) rows.push({ note: hit.note, inst: ch, vol: hit.vol });
          else {
            // 前一音結束於此 row → cut(只在同 pattern 內或 pattern 首 row 都寫,確保不拖音)
            let cut = false;
            for (const [sr, v] of rowNotes[ch]) if (v.end === gr && sr < gr) { cut = true; break; }
            rows.push(cut ? { cut: true } : null);
          }
        }
        const key = JSON.stringify(rows);
        if (!seen.has(key)) { seen.set(key, pats.length); pats.push(rows); }
        order.push(seen.get(key));
      }
      return { name, patterns: pats, order };
    });
    return {
      title: String((song && song.title) || 'song').slice(0, 31), author: String(opts.author || '').slice(0, 31),
      copyright: String(opts.copyright || '').slice(0, 31), speed, tempo, rowsPerPattern, rowsPerBeat,
      bpm: bpm0, channels,
      instruments: [{ name: 'Pulse 1', duty: 2 }, { name: 'Pulse 2', duty: 1 }, { name: 'Triangle', duty: 0 }, { name: 'Noise', duty: 0 }, { name: 'DPCM', duty: 0 }],
    };
  }
  const framesOf = (mod) => mod.channels[0].order.map((_, f) => mod.channels.map(c => c.order[f]));
  const totalRowsOf = (mod) => mod.channels[0].order.length * mod.rowsPerPattern;
  function cellAt(mod, ch, globalRow) {
    const f = Math.floor(globalRow / mod.rowsPerPattern), r = globalRow % mod.rowsPerPattern;
    const c = mod.channels[ch]; if (!c || f >= c.order.length) return null;
    return c.patterns[c.order[f]][r];
  }

  // ── .txt 文字格式 ──────────────────────────────────────────────
  const q = (s) => '"' + String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const hex2 = (v) => ('0' + (v & 255).toString(16).toUpperCase()).slice(-2);
  function noteText(ch, cell) {
    if (!cell) return '... .. . ...';
    if (cell.cut) return '--- .. . ...';
    const vol = cell.vol == null ? '.' : cell.vol.toString(16).toUpperCase();
    let n;
    if (ch === 3) n = (cell.note & 15).toString(16).toUpperCase() + '-#';
    else n = NOTE_NAMES[cell.note % 12] + (Math.floor(cell.note / 12) - 1);
    return n + ' ' + hex2(cell.inst || 0) + ' ' + vol + ' ...';
  }
  function toText(mod) {
    const L = [];
    L.push('# FamiTracker text export 0.4.2');
    L.push('', 'TITLE ' + q(mod.title), 'AUTHOR ' + q(mod.author), 'COPYRIGHT ' + q(mod.copyright), '');
    L.push('COMMENT ' + q('Exported by FloatingAssistant musiclib'));
    L.push('MACHINE 0', 'FRAMERATE 0', 'EXPANSION 0', 'VIBRATO 1', 'SPLIT 32', 'N163CHANNELS 0', '');
    L.push('MACRO 0 0 -1 -1 0 : 15');
    L.push('MACRO 4 0 -1 -1 0 : 2');
    L.push('MACRO 4 1 -1 -1 0 : 1', '');
    mod.instruments.forEach((ins, i) => {
      const dutyMacro = i === 0 ? 0 : i === 1 ? 1 : -1;
      L.push('INST2A03 ' + i + ' 0 -1 -1 -1 ' + dutyMacro + ' ' + q(ins.name));
    });
    L.push('', 'TRACK ' + mod.rowsPerPattern + ' ' + mod.speed + ' ' + mod.tempo + ' ' + q(mod.title || 'Track 1'));
    L.push('COLUMNS : 1 1 1 1 1');
    framesOf(mod).forEach((fr, i) => L.push('ORDER ' + hex2(i) + ' : ' + fr.map(hex2).join(' ')));
    const maxPat = Math.max.apply(null, mod.channels.map(c => c.patterns.length));
    for (let p = 0; p < maxPat; p++) {
      L.push('', 'PATTERN ' + hex2(p));
      for (let r = 0; r < mod.rowsPerPattern; r++) {
        const cells = mod.channels.map((c, ch) => noteText(ch, c.patterns[p] ? c.patterns[p][r] : null));
        L.push('ROW ' + hex2(r) + ' : ' + cells.join(' : '));
      }
    }
    return L.join('\n') + '\n';
  }
  function parseText(text) {
    const mod = { title: '', author: '', copyright: '', speed: 6, tempo: 150, rowsPerPattern: 64, rowsPerBeat: 4, instruments: [], channels: CH.map(name => ({ name, patterns: [], order: [] })) };
    const unq = (s) => { const m = /"((?:\\.|[^"\\])*)"/.exec(s); return m ? m[1].replace(/\\(.)/g, '$1') : ''; };
    let pat = -1;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim(); if (!line || line[0] === '#') continue;
      let m;
      if ((m = /^TITLE\s+(.*)/.exec(line))) mod.title = unq(m[1]);
      else if ((m = /^AUTHOR\s+(.*)/.exec(line))) mod.author = unq(m[1]);
      else if ((m = /^COPYRIGHT\s+(.*)/.exec(line))) mod.copyright = unq(m[1]);
      else if ((m = /^INST2A03\s+(\d+)\s+.*?\s(".*")\s*$/.exec(line))) mod.instruments[+m[1]] = { name: unq(m[2]), duty: 0 };
      else if ((m = /^TRACK\s+(\d+)\s+(\d+)\s+(\d+)/.exec(line))) { mod.rowsPerPattern = +m[1]; mod.speed = +m[2]; mod.tempo = +m[3]; }
      else if ((m = /^ORDER\s+[0-9A-Fa-f]+\s*:\s*([0-9A-Fa-f ]+)/.exec(line))) {
        const idx = m[1].trim().split(/\s+/).map(x => parseInt(x, 16));
        idx.forEach((v, ch) => { if (mod.channels[ch]) mod.channels[ch].order.push(v); });
      } else if ((m = /^PATTERN\s+([0-9A-Fa-f]+)/.exec(line))) {
        pat = parseInt(m[1], 16);
        mod.channels.forEach(c => { while (c.patterns.length <= pat) c.patterns.push(new Array(mod.rowsPerPattern).fill(null)); });
      } else if ((m = /^ROW\s+([0-9A-Fa-f]+)\s*:\s*(.*)$/.exec(line)) && pat >= 0) {
        const r = parseInt(m[1], 16), cells = m[2].split(':').map(s => s.trim());
        cells.forEach((cs, ch) => {
          if (!mod.channels[ch] || r >= mod.rowsPerPattern) return;
          const parts = cs.split(/\s+/), n = parts[0];
          if (!n || n === '...') return;
          if (n === '---') { mod.channels[ch].patterns[pat][r] = { cut: true }; return; }
          const inst = parts[1] && parts[1] !== '..' ? parseInt(parts[1], 16) : 0;
          const vol = parts[2] && parts[2] !== '.' ? parseInt(parts[2], 16) : null;
          let note;
          if (ch === 3) note = parseInt(n[0], 16);
          else { const nm = NOTE_NAMES.indexOf(n.slice(0, 2)); note = (parseInt(n[2], 10) + 1) * 12 + nm; }
          mod.channels[ch].patterns[pat][r] = { note, inst, vol };
        });
      }
    }
    mod.instruments = mod.instruments.filter(Boolean);
    return mod;
  }

  // ── .ftm 二進位(0.4.6) ────────────────────────────────────────
  function byteWriter() {
    const a = [];
    return {
      u8: v => a.push(v & 255), i8: v => a.push(v & 255),
      u32: v => { a.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255); },
      i32: function (v) { this.u32(v >>> 0); },
      str: s => { for (let i = 0; i < s.length; i++) a.push(s.charCodeAt(i) & 255); },
      fixed: (s, n) => { for (let i = 0; i < n; i++) a.push(i < s.length ? s.charCodeAt(i) & 255 : 0); },
      cstr: function (s) { this.str(s); a.push(0); },
      bytes: () => new Uint8Array(a), length: () => a.length,
    };
  }
  function block(name, version, payload) {
    const w = byteWriter(); w.fixed(name, 16); w.i32(version); w.i32(payload.length);
    const head = w.bytes(), out = new Uint8Array(head.length + payload.length);
    out.set(head); out.set(payload, head.length); return out;
  }
  function writeFtm(mod) {
    const blocks = [];
    { const w = byteWriter(); w.u8(0); w.i32(5); w.i32(0); w.i32(0); w.i32(1); w.i32(4); w.i32(16); w.i32(32); blocks.push(block('PARAMS', 6, w.bytes())); }
    { const w = byteWriter(); w.fixed(mod.title, 32); w.fixed(mod.author, 32); w.fixed(mod.copyright, 32); blocks.push(block('INFO', 1, w.bytes())); }
    { const w = byteWriter(); w.u8(0); w.cstr(mod.title || 'Track 1');
      for (let ch = 0; ch < 5; ch++) { w.u8(ch); w.u8(0); } blocks.push(block('HEADER', 3, w.bytes())); }
    { const w = byteWriter(); w.i32(mod.instruments.length);
      mod.instruments.forEach((ins, i) => {
        w.i32(i); w.u8(1); w.i32(5);
        // 5 sequences: volume enabled idx0; duty enabled for pulse (idx = ins index), rest disabled
        w.u8(1); w.u8(0); w.u8(0); w.u8(0); w.u8(0); w.u8(0); w.u8(0); w.u8(0);
        if (i < 2) { w.u8(1); w.u8(i); } else { w.u8(0); w.u8(0); }
        for (let n = 0; n < 96 * 3; n++) w.u8(0); // DPCM assignments (sample,pitch,delta) x96, empty
        w.u32(ins.name.length); w.str(ins.name);
      });
      blocks.push(block('INSTRUMENTS', 6, w.bytes())); }
    { const w = byteWriter();
      const seqs = [ { idx: 0, type: 0, items: [15] }, { idx: 0, type: 4, items: [2] }, { idx: 1, type: 4, items: [1] } ];
      w.i32(seqs.length);
      for (const s of seqs) { w.i32(s.idx); w.i32(s.type); w.u8(s.items.length); w.i32(-1); s.items.forEach(v => w.i8(v)); }
      for (const s of seqs) { w.i32(-1); w.i32(0); } // pass2: release, setting
      blocks.push(block('SEQUENCES', 6, w.bytes())); }
    { const w = byteWriter(); const frames = framesOf(mod);
      w.i32(frames.length); w.i32(mod.speed); w.i32(mod.tempo); w.i32(mod.rowsPerPattern);
      frames.forEach(fr => fr.forEach(v => w.u8(v)));
      blocks.push(block('FRAMES', 3, w.bytes())); }
    { const w = byteWriter();
      mod.channels.forEach((c, ch) => c.patterns.forEach((rows, p) => {
        const items = [];
        rows.forEach((cell, r) => { if (cell) items.push([r, cell]); });
        if (!items.length) return;
        w.i32(0); w.i32(ch); w.i32(p); w.i32(items.length);
        for (const [r, cell] of items) {
          w.i32(r);
          if (cell.cut) { w.i8(14); w.i8(0); }
          else if (ch === 3) { w.i8((cell.note & 15) % 12 + 1); w.i8(Math.floor((cell.note & 15) / 12)); }
          else { w.i8(cell.note % 12 + 1); w.i8(Math.floor(cell.note / 12) - 2); }
          w.i8(cell.inst == null ? 0x40 : cell.inst);
          w.i8(cell.vol == null ? 0x10 : cell.vol);
          w.i8(0); w.u8(0); // 1 effect column
        }
      }));
      blocks.push(block('PATTERNS', 5, w.bytes())); }
    { const w = byteWriter(); w.u8(0); blocks.push(block('DPCM SAMPLES', 1, w.bytes())); }
    { const w = byteWriter(); w.i32(0); w.cstr('Exported by FloatingAssistant musiclib'); blocks.push(block('COMMENTS', 1, w.bytes())); }
    const head = byteWriter(); head.str('FamiTracker Module'); head.u32(0x0440);
    const parts = [head.bytes()].concat(blocks, [new Uint8Array([0x45, 0x4e, 0x44])]); // END
    const total = parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(total);
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function parseFtm(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const magic = String.fromCharCode.apply(null, Array.from(b.slice(0, 18)));
    if (magic !== 'FamiTracker Module') throw new Error('不是 FamiTracker Module 檔');
    const u32 = o => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    const i32 = o => u32(o) | 0;
    const mod = { title: '', author: '', copyright: '', speed: 6, tempo: 150, rowsPerPattern: 64, rowsPerBeat: 4,
      instruments: [], channels: CH.map(name => ({ name, patterns: [], order: [] })), fileVersion: u32(18), blocks: [] };
    let pos = 22;
    const fixedStr = (o, n) => { let s = ''; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s; };
    while (pos + 3 <= b.length) {
      if (b[pos] === 0x45 && b[pos + 1] === 0x4e && b[pos + 2] === 0x44) { mod.blocks.push('END'); break; }
      const name = fixedStr(pos, 16), ver = i32(pos + 16), size = i32(pos + 20), p = pos + 24;
      mod.blocks.push(name + ' v' + ver);
      if (name === 'INFO') { mod.title = fixedStr(p, 32); mod.author = fixedStr(p + 32, 32); mod.copyright = fixedStr(p + 64, 32); }
      else if (name === 'FRAMES') {
        const nF = i32(p); mod.speed = i32(p + 4); mod.tempo = i32(p + 8); mod.rowsPerPattern = i32(p + 12);
        for (let f = 0; f < nF; f++) for (let ch = 0; ch < 5; ch++) mod.channels[ch].order.push(b[p + 16 + f * 5 + ch]);
      } else if (name === 'INSTRUMENTS') {
        let o = p; const count = i32(o); o += 4;
        for (let i = 0; i < count; i++) {
          o += 4; o += 1; const seqCount = i32(o); o += 4 + seqCount * 2 + 96 * 3;
          const nl = u32(o); o += 4; const nm = fixedStr(o, nl); o += nl;
          mod.instruments.push({ name: nm, duty: 0 });
        }
      } else if (name === 'PATTERNS') {
        let o = p; const end = p + size;
        while (o + 16 <= end) {
          o += 4; const ch = i32(o); o += 4; const pat = i32(o); o += 4; const items = i32(o); o += 4;
          const c = mod.channels[ch];
          if (c) while (c.patterns.length <= pat) c.patterns.push(new Array(mod.rowsPerPattern).fill(null));
          for (let k = 0; k < items; k++) {
            const r = i32(o); o += 4;
            const note = b[o] > 127 ? b[o] - 256 : b[o], oct = b[o + 1] > 127 ? b[o + 1] - 256 : b[o + 1];
            const inst = b[o + 2], vol = b[o + 3]; o += 6;
            if (!c || r < 0 || r >= mod.rowsPerPattern) continue;
            if (note === 14) c.patterns[pat][r] = { cut: true };
            else if (note >= 1 && note <= 12) c.patterns[pat][r] = {
              note: ch === 3 ? (oct * 12 + note - 1) & 15 : (oct + 2) * 12 + note - 1,
              inst: inst === 0x40 ? null : inst, vol: vol === 0x10 ? null : vol };
          }
        }
      }
      pos = p + size;
    }
    // 補齊 order 引到但 PATTERNS 沒寫的空 pattern
    mod.channels.forEach(c => { const mx = Math.max(-1, Math.max.apply(null, c.order.concat([-1]))); while (c.patterns.length <= mx) c.patterns.push(new Array(mod.rowsPerPattern).fill(null)); });
    return mod;
  }

  // ── NSF ────────────────────────────────────────────────────────
  // APU period: pulse timer = CPU/(16f)-1, triangle = CPU/(32f)-1 (NTSC CPU 1789773)
  function periodTable(div) {
    const lo = [], hi = [];
    for (let n = 0; n < 128; n++) {
      const f = 440 * Math.pow(2, (n - 69) / 12);
      let p = Math.round(1789773 / (div * f)) - 1; p = Math.max(0, Math.min(0x7ff, p));
      lo.push(p & 255); hi.push((p >> 8) & 7);
    }
    return { lo, hi };
  }
  function writeNsf(mod, opts) {
    opts = opts || {};
    const rows = totalRowsOf(mod);
    // 資料流:每 row 每聲道 2 bytes [note(0=無,1=cut,else midi/noise idx+2), vol|duty<<4]
    const data = [];
    for (let r = 0; r < rows; r++) for (let ch = 0; ch < 5; ch++) {
      const cell = cellAt(mod, ch, r);
      if (!cell) data.push(0, 0);
      else if (cell.cut) data.push(1, 0);
      else data.push((cell.note & 127) + 2, (cell.vol == null ? 12 : cell.vol) | ((mod.instruments[ch] ? mod.instruments[ch].duty : 0) << 4));
    }
    data.push(0xff); // loop marker handled by row counter wrap
    const pulse = periodTable(16), tri = periodTable(32);
    // 6502 組譯(小 assembler:bytes + label fixup)
    const code = [], labels = {}, fix = [];
    const org = 0x8000;
    const emit = (...bs) => bs.forEach(x => code.push(x & 255));
    const label = n => { labels[n] = org + code.length; };
    const abs = (op, addr) => emit(op, addr & 255, (addr >> 8) & 255);
    const absL = (op, n) => { emit(op); fix.push({ at: code.length, label: n }); emit(0, 0); };
    const imm = (op, v) => emit(op, v & 255);
    const branch = (op, n) => { emit(op); fix.push({ at: code.length, label: n, rel: true }); emit(0); };
    const INV = { 0xf0: 0xd0, 0xd0: 0xf0, 0x90: 0xb0, 0xb0: 0x90 };
    const branchFar = (op, n) => { emit(INV[op], 3); absL(0x4c, n); }; // 超出 ±127 的跳轉
    // zero page: $00/$01 data ptr, $02 row lo, $03 row hi, $04 ch, $05 note, $06 vol
    // init:
    label('init');
    imm(0xa9, 0x0f); abs(0x8d, 0x4015);            // LDA #$0F; STA $4015 (enable pulse1/2,tri,noise)
    imm(0xa9, 0x30); abs(0x8d, 0x4000); abs(0x8d, 0x4004); abs(0x8d, 0x400c); // duty/const vol 0
    imm(0xa9, 0x80); abs(0x8d, 0x4008);            // triangle linear counter halt
    imm(0xa9, 0); emit(0x85, 0x02, 0x85, 0x03);    // row=0
    imm(0xa9, 0); fix.push({ at: code.length - 1, label: 'data', lo: true }); emit(0x85, 0x00);
    imm(0xa9, 0); fix.push({ at: code.length - 1, label: 'data', hi: true }); emit(0x85, 0x01);
    imm(0xa9, 0); emit(0x85, 0x08, 0x85, 0x09); // tick accumulator=0
    emit(0x60); // RTS
    // play: 60Hz tick, fractional accumulator (8.8) -> advance row at rowsPerSec
    const rowsPerSec0 = (mod.tempo / 150) * (60 / mod.speed);
    const step = Math.max(1, Math.round(rowsPerSec0 * 256 / 60));
    label('play');
    emit(0x18); emit(0xa5, 0x08); imm(0x69, step & 255); emit(0x85, 0x08);
    emit(0xa5, 0x09); imm(0x69, (step >> 8) & 255); emit(0x85, 0x09);
    branchFar(0xf0, 'done'); // acc hi==0 -> no row yet (BEQ after LDA/STA? STA keeps flags from ADC... use LDA)
    // NOTE flags: ADC set Z from result hi; STA does not change flags, so BEQ works.
    emit(0xc6, 0x09); // DEC acc hi (subtract 1.0)
    imm(0xa2, 0); emit(0x86, 0x04);                // LDX #0; STX ch
    label('chloop');
    imm(0xa0, 0); emit(0xb1, 0x00);                // LDY #0; LDA ($00),Y
    branchFar(0xf0, 'next');                       // BEQ next (no note)
    imm(0xc9, 1); branchFar(0xf0, 'cut');             // CMP #1; BEQ cut
    emit(0x85, 0x05);                              // STA note
    imm(0xa0, 1); emit(0xb1, 0x00, 0x85, 0x06);    // LDA ($00),Y; STA vol
    // dispatch by channel: ch 0,1 pulse; 2 triangle; 3 noise; 4 dpcm(delta click)
    emit(0xa5, 0x04); imm(0xc9, 2); branch(0x90, 'pulse'); // LDA ch; CMP #2; BCC pulse
    imm(0xc9, 3); branch(0xf0, 'noise');
    imm(0xc9, 4); branch(0xf0, 'dpcm');
    // triangle: $4008=$FF(linear), $400A=lo, $400B=hi|F8
    label('tri');
    emit(0xa6, 0x05); emit(0xca, 0xca); absL(0xbd, 'trilo'); abs(0x8d, 0x400a);
    absL(0xbd, 'trihi'); imm(0x09, 0xf8); abs(0x8d, 0x400b);
    imm(0xa9, 0xff); abs(0x8d, 0x4008);
    absL(0x4c, 'next');
    label('noise');
    emit(0xa5, 0x06); imm(0x29, 0x0f); imm(0x09, 0x30); abs(0x8d, 0x400c); // vol
    emit(0xa5, 0x05); emit(0x38); imm(0xe9, 2); imm(0x29, 0x0f); abs(0x8d, 0x400e); // period idx
    imm(0xa9, 0xf8); abs(0x8d, 0x400f);
    absL(0x4c, 'next');
    label('dpcm');
    imm(0xa9, 0x40); abs(0x8d, 0x4011);            // delta counter (no sample bank)
    absL(0x4c, 'next');
    label('pulse');
    // base = ch==0 ? $4000 : $4004 ; use X=ch*4 via table of regs: write both via indexed STA $4000,X with X=ch*4
    emit(0xa5, 0x04); emit(0x0a, 0x0a, 0xaa);      // LDA ch; ASL; ASL; TAX
    emit(0xa5, 0x06); imm(0x29, 0x0f); emit(0x85, 0x07);
    emit(0xa5, 0x06); imm(0x29, 0x30); emit(0x0a, 0x0a); imm(0x09, 0x30); emit(0x05, 0x07); // duty<<6 | $30 | vol
    abs(0x9d, 0x4000);                             // STA $4000,X
    emit(0xa6, 0x05); emit(0xca, 0xca); absL(0xbd, 'pulselo');       // LDX note; LDA pulselo,X
    emit(0x48);                                    // PHA
    emit(0xa5, 0x04); emit(0x0a, 0x0a, 0xaa); emit(0x68); abs(0x9d, 0x4002); // STA $4002,X
    emit(0xa6, 0x05); emit(0xca, 0xca); absL(0xbd, 'pulsehi'); imm(0x09, 0xf8); emit(0x48);
    emit(0xa5, 0x04); emit(0x0a, 0x0a, 0xaa); emit(0x68); abs(0x9d, 0x4003); // STA $4003,X
    absL(0x4c, 'next');
    label('cut');
    emit(0xa5, 0x04); imm(0xc9, 2); branch(0x90, 'cutpulse');
    imm(0xc9, 3); branch(0xf0, 'cutnoise');
    imm(0xa9, 0x80); abs(0x8d, 0x4008);            // triangle off
    absL(0x4c, 'next');
    label('cutnoise'); imm(0xa9, 0x30); abs(0x8d, 0x400c); absL(0x4c, 'next');
    label('cutpulse');
    emit(0xa5, 0x04); emit(0x0a, 0x0a, 0xaa); imm(0xa9, 0x30); abs(0x9d, 0x4000);
    label('next');
    // ptr += 2
    emit(0xa5, 0x00); emit(0x18); imm(0x69, 2); emit(0x85, 0x00);
    branch(0x90, 'noinc'); emit(0xe6, 0x01); label('noinc');
    emit(0xe6, 0x04); emit(0xa5, 0x04); imm(0xc9, 5); branchFar(0xd0, 'chloop'); // ch++; CMP #5; BNE chloop
    // row++; if row>=rows reset ptr+row
    emit(0xe6, 0x02); branch(0xd0, 'chk'); emit(0xe6, 0x03); label('chk');
    emit(0xa5, 0x03); imm(0xc9, (rows >> 8) & 255); branch(0xd0, 'done');
    emit(0xa5, 0x02); imm(0xc9, rows & 255); branch(0xd0, 'done');
    absL(0x20, 'init');                            // JSR init (loop)
    label('done'); emit(0x60);                     // RTS
    label('pulselo'); pulse.lo.forEach(v => emit(v));
    label('pulsehi'); pulse.hi.forEach(v => emit(v));
    label('trilo'); tri.lo.forEach(v => emit(v));
    label('trihi'); tri.hi.forEach(v => emit(v));
    label('data'); data.forEach(v => emit(v));
    for (const f of fix) {
      const addr = labels[f.label];
      if (f.rel) code[f.at] = (addr - (org + f.at + 1)) & 255;
      else if (f.lo) code[f.at] = addr & 255;
      else if (f.hi) code[f.at] = (addr >> 8) & 255;
      else { code[f.at] = addr & 255; code[f.at + 1] = (addr >> 8) & 255; }
    }
    const rowsPerSec = (mod.tempo / 150) * (60 / mod.speed);
    const periodUs = 16639; // 60Hz tick; row rate via accumulator in play routine
    const head = new Uint8Array(128);
    const putStr = (o, s, n) => { for (let i = 0; i < n && i < s.length; i++) head[o + i] = s.charCodeAt(i) & 127; };
    putStr(0, 'NESM', 4); head[4] = 0x1a; head[5] = 1; head[6] = 1; head[7] = 1;
    const put16 = (o, v) => { head[o] = v & 255; head[o + 1] = (v >> 8) & 255; };
    put16(8, org); put16(10, labels.init); put16(12, labels.play);
    putStr(14, mod.title || 'song', 31); putStr(46, mod.author || 'FloatingAssistant', 31); putStr(78, mod.copyright || '', 31);
    put16(0x6e, periodUs); put16(0x78, 19997); head[0x7a] = 2; head[0x7b] = 0;
    const out = new Uint8Array(128 + code.length); out.set(head); out.set(code, 128);
    return out;
  }
  function parseNsf(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length < 128 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'NESM' || b[4] !== 0x1a) throw new Error('不是 NSF 檔(NESM)');
    const u16 = o => b[o] | (b[o + 1] << 8);
    const str = (o, n) => { let s = ''; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s; };
    return { version: b[5], songs: b[6], startSong: b[7], load: u16(8), init: u16(10), play: u16(12),
      title: str(14, 32), author: str(46, 32), copyright: str(78, 32),
      ntscSpeed: u16(0x6e), bankswitch: Array.from(b.slice(0x70, 0x78)), palSpeed: u16(0x78),
      region: b[0x7a], expansion: b[0x7b], dataLength: b.length - 128 };
  }

  return { CH, fromSong, framesOf, totalRowsOf, cellAt, toText, parseText, writeFtm, parseFtm, writeNsf, parseNsf, periodTable };
});
