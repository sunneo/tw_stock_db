'use strict';
/* 內建主控台的本體：文字格、游標、顏色、輸入佇列、整行編輯。純資料與計算，不碰伺服端也不畫圖（接線在 console_host.js，畫圖在 console_view.js）。
 * 行為照 Wine 10.0 programs/conhost/conhost.c；不同處：全形字佔兩格（字元屬性 LEADING 0x100／TRAILING 0x200，和中文版 Windows 相同）、
 * 支援常用的 ANSI 顏色與游標控制碼（程式開啟 ENABLE_VIRTUAL_TERMINAL_PROCESSING 時）。 */
const ctl = (fn, access) => ((0x50 << 16) | (access << 14) | (fn << 2)) >>> 0;   // CTL_CODE(FILE_DEVICE_CONSOLE, fn, METHOD_BUFFERED, access)；1＝讀、2＝寫
const IO = {
  GET_MODE: ctl(0, 1), SET_MODE: ctl(1, 2), IS_UNIX: ctl(2, 0), READ_CONSOLE: ctl(10, 1), READ_FILE: ctl(11, 1), READ_INPUT: ctl(12, 1), WRITE_INPUT: ctl(13, 2), PEEK: ctl(14, 1),
  GET_INPUT_INFO: ctl(15, 1), SET_INPUT_INFO: ctl(16, 2), GET_TITLE: ctl(17, 1), SET_TITLE: ctl(18, 2), CTRL_EVENT: ctl(19, 0), BEEP: ctl(20, 0), FLUSH: ctl(21, 0), GET_WINDOW: ctl(22, 0),
  GET_PROCESS_LIST: ctl(23, 0), READ_CONSOLE_CONTROL: ctl(24, 1), GET_INPUT_COUNT: ctl(25, 1), WRITE_CONSOLE: ctl(30, 2), WRITE_FILE: ctl(31, 2), READ_OUTPUT: ctl(32, 1), WRITE_OUTPUT: ctl(33, 2),
  GET_OUTPUT_INFO: ctl(34, 1), SET_OUTPUT_INFO: ctl(35, 2), ACTIVATE: ctl(36, 2), FILL_OUTPUT: ctl(37, 2), SCROLL: ctl(38, 2), BIND_PID: ctl(51, 0), SETUP_INPUT: ctl(60, 0), INIT_OUTPUT: ctl(90, 0), CLOSE_OUTPUT: ctl(91, 0),
};
const IO_NAME = {}; for (const k of Object.keys(IO)) IO_NAME[IO[k]] = k;
const OK = 0, PENDING = 0x103, BAD_PARAM = 0xC000000D, BAD_HANDLE = 0xC0000008, NOT_SUPPORTED = 0xC00000BB;
const LEAD = 0x100, TRAIL = 0x200;
const REC = 20;   // sizeof(INPUT_RECORD)
// 輸入模式與輸出模式
const M_PROCESSED = 1, M_LINE = 2, M_ECHO = 4, M_INSERT = 0x20, M_EXTENDED = 0x80;
const O_PROCESSED = 1, O_WRAP = 2, O_VT = 4;
const SHIFT = 0x10, CTRL = 8 | 4, ALT = 1 | 2, ENHANCED = 0x100;
// COLORREF（0x00BBGGRR），與 conhost 預設相同
const COLORS = [0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080, 0x008080, 0xC0C0C0, 0x808080, 0xFF0000, 0x00FF00, 0xFFFF00, 0x0000FF, 0xFF00FF, 0x00FFFF, 0xFFFFFF];
const VT2WIN = [0, 4, 2, 6, 1, 5, 3, 7];   // ANSI 的紅在位元 0，Windows 的藍在位元 0

const isWide = (c) => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0x303e) || (c >= 0x3041 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6));

class Screen {
  constructor(id, w, h, vw, vh) {
    Object.assign(this, { id, w, h, attr: 7, popup: 0xf5, cx: 0, cy: 0, cursorSize: 25, cursorVisible: 1, mode: O_PROCESSED | O_WRAP, maxW: 0, maxH: 0, colors: COLORS.slice(), save: [0, 0], esc: '' });
    this.win = { l: 0, t: 0, r: vw - 1, b: vh - 1 };
    this.ch = new Uint16Array(w * h).fill(32); this.at = new Uint16Array(w * h).fill(7);
  }
}

class ConsoleCore {
  // o：oemCp 預設字碼頁、codec（console_codec.js）、onRead(status, data, code)＝先前擱著的讀取有結果了、onInterrupt(code)＝按了 Ctrl+C、onTitle(text)
  constructor(o) {
    Object.assign(this, { o, screens: new Map(), active: null, mode: M_PROCESSED | M_LINE | M_ECHO | M_INSERT | M_EXTENDED | 0x40, records: [], read: null, edit: null, buffered: [], history: [], title: o.title || '', titleOrig: o.title || '' });
    this.codec = o.codec; this.inputCp = this.outputCp = o.oemCp; this.gen = 1; this.dirty = null;
  }
  // ---- 變動範圍（畫圖用）：[左, 上, 右, 下]，文字格座標 ----
  mark(s, l, t, r, b) {
    if (s !== this.active) return;
    const d = this.dirty; this.gen++;
    this.dirty = d ? [Math.min(d[0], l), Math.min(d[1], t), Math.max(d[2], r), Math.max(d[3], b)] : [l, t, r, b];
  }
  markAll() { const s = this.active; if (s) this.mark(s, 0, 0, s.w - 1, s.h - 1); }

  // ---- 輸出 ----
  scrollUp(s) {
    const w = s.w, last = w * (s.h - 1);
    s.ch.copyWithin(0, w); s.at.copyWithin(0, w); s.ch.fill(32, last); s.at.fill(s.attr, last);
    this.mark(s, 0, 0, w - 1, s.h - 1);
  }
  nextLine(s) { s.cx = 0; if (++s.cy >= s.h) { s.cy = s.h - 1; this.scrollUp(s); if (this.edit) this.edit.hy--; } }
  putChar(s, c, wide) {
    if (s.cx >= s.w) this.nextLine(s);
    if (wide && s.cx === s.w - 1) { this.cell(s, 32, s.attr); this.nextLine(s); }
    if (wide && s.w > 1) { this.cell(s, c, s.attr | LEAD); this.cell(s, c, s.attr | TRAIL); } else this.cell(s, c, s.attr);
  }
  cell(s, c, a) {
    const i = s.cy * s.w + s.cx;
    // 蓋掉全形字的半邊時，另一半變成空白
    if ((s.at[i] & TRAIL) && s.cx > 0 && !(a & TRAIL)) { s.ch[i - 1] = 32; s.at[i - 1] &= ~LEAD; }
    if ((s.at[i] & LEAD) && s.cx < s.w - 1 && !(a & LEAD)) { s.ch[i + 1] = 32; s.at[i + 1] &= ~TRAIL; }
    s.ch[i] = c; s.at[i] = a; this.mark(s, Math.max(0, s.cx - 1), s.cy, Math.min(s.w - 1, s.cx + 1), s.cy); s.cx++;
  }
  write(s, text, bytes) {   // bytes＝經字碼頁寫入：東亞字碼頁裡兩個位元組的符號（─ ■ ○…）也佔兩格
    const amb = bytes ? this.codec.wideSet(this) : null;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (s.esc) { this.vt(s, c); continue; }
      if (c === 27 && (s.mode & O_VT)) { s.esc = '\x1b'; continue; }
      if (s.mode & O_PROCESSED) {
        if (c === 8) { if (s.cx > s.w - 1) s.cx = s.w - 1; if (s.cx) { s.cx--; if (s.cx && (s.at[s.cy * s.w + s.cx] & TRAIL)) s.cx--; } continue; }
        if (c === 9) { let n = Math.min(s.w - s.cx, 8 - s.cx % 8) || 8; while (n--) this.putChar(s, 32, false); continue; }
        if (c === 10) { this.nextLine(s); continue; }
        if (c === 13) { s.cx = 0; continue; }
        if (c === 7) continue;
      }
      const wide = isWide(c) || (amb && amb.has(c));
      if (s.cx >= s.w && !(s.mode & O_WRAP)) s.cx = s.w - (wide ? 2 : 1);
      this.putChar(s, c, wide);
    }
    if (s.cx >= s.w) { if (!(s.mode & O_WRAP)) s.cx = s.w - 1; else if (!(s.mode & O_VT)) this.nextLine(s); }
    this.follow(s); this.moved(s);
  }
  vt(s, c) {
    s.esc += String.fromCharCode(c); const e = s.esc;
    if (e.length === 2) { if (c === 0x5b || c === 0x5d) return; if (c === 0x37) s.save = [s.cx, s.cy]; else if (c === 0x38) [s.cx, s.cy] = s.save; s.esc = ''; return; }
    if (e[1] === ']') { if (c === 7 || (c === 0x5c && e.charCodeAt(e.length - 2) === 27)) { const m = /^\x1b\][02];([^\x07\x1b]*)/.exec(e); if (m) this.setTitle(m[1]); s.esc = ''; } else if (e.length > 1024) s.esc = ''; return; }
    if (c < 0x40) { if (e.length > 64) s.esc = ''; return; }
    s.esc = '';
    const priv = e[2] === '?', a = e.slice(priv ? 3 : 2, -1).split(';').map((x) => (x === '' ? -1 : +x || 0)), n = Math.max(1, a[0]), W = s.win, H = W.b - W.t + 1;
    const cur = (x, y) => { s.cx = Math.max(0, Math.min(s.w - 1, x)); s.cy = Math.max(W.t, Math.min(W.b, y)); };
    const wipe = (from, to) => { s.ch.fill(32, from, to); s.at.fill(s.attr, from, to); this.markAll(); };
    const at = s.cy * s.w + Math.min(s.cx, s.w - 1), line = s.cy * s.w;
    switch (String.fromCharCode(c)) {
      case 'm': this.sgr(s, a.map((v) => Math.max(0, v))); break;
      case 'A': cur(s.cx, s.cy - n); break; case 'B': cur(s.cx, s.cy + n); break; case 'C': cur(s.cx + n, s.cy); break; case 'D': cur(s.cx - n, s.cy); break;
      case 'E': cur(0, s.cy + n); break; case 'F': cur(0, s.cy - n); break; case 'G': cur(n - 1, s.cy); break; case 'd': cur(s.cx, W.t + n - 1); break;
      case 'H': case 'f': cur(Math.max(1, a[1] || 1) - 1, W.t + n - 1); break;
      case 'J': if (a[0] <= 0) wipe(at, (W.t + H) * s.w); else if (a[0] === 1) wipe(W.t * s.w, at + 1); else wipe(W.t * s.w, (W.t + H) * s.w); break;
      case 'K': if (a[0] <= 0) wipe(at, line + s.w); else if (a[0] === 1) wipe(line, at + 1); else wipe(line, line + s.w); break;
      case 's': s.save = [s.cx, s.cy]; break; case 'u': [s.cx, s.cy] = s.save; break;
      case 'h': case 'l': if (priv && a[0] === 25) s.cursorVisible = c === 0x68 ? 1 : 0; break;
      default: break;   // 其他控制碼：吃掉不顯示
    }
  }
  sgr(s, a) {
    let f = s.attr & 15, b = (s.attr >> 4) & 15, rev = s.attr & 0x4000;
    const near = (r, g, bl) => { let best = 0, bd = 1e9; s.colors.forEach((c, i) => { const d = ((c & 255) - r) ** 2 + (((c >> 8) & 255) - g) ** 2 + ((c >> 16) - bl) ** 2; if (d < bd) { bd = d; best = i; } }); return best; };
    const idx = (n) => { if (n < 16) return VT2WIN[n & 7] | (n & 8); if (n > 231) { const g = 8 + (n - 232) * 10; return near(g, g, g); } n -= 16; const l = (v) => (v ? 55 + v * 40 : 0); return near(l(Math.floor(n / 36)), l(Math.floor(n / 6) % 6), l(n % 6)); };
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (v === 0) { f = 7; b = 0; rev = 0; } else if (v === 1) f |= 8; else if (v === 22) f &= 7; else if (v === 7) rev = 0x4000; else if (v === 27) rev = 0;
      else if (v >= 30 && v <= 37) f = VT2WIN[v - 30] | (f & 8); else if (v === 39) f = 7; else if (v >= 40 && v <= 47) b = VT2WIN[v - 40]; else if (v === 49) b = 0;
      else if (v >= 90 && v <= 97) f = VT2WIN[v - 90] | 8; else if (v >= 100 && v <= 107) b = VT2WIN[v - 100] | 8;
      else if (v === 38 || v === 48) { let c = 7; if (a[i + 1] === 5) { c = idx(a[i + 2] | 0); i += 2; } else if (a[i + 1] === 2) { c = near(a[i + 2] | 0, a[i + 3] | 0, a[i + 4] | 0); i += 4; } if (v === 38) f = c; else b = c; }
    }
    s.attr = f | (b << 4) | rev;
  }
  moved(s) { if (s === this.active) this.gen++; }
  follow(s) {   // 顯示範圍跟著游標
    const W = s.win, w = W.r - W.l, h = W.b - W.t, x = Math.min(s.cx, s.w - 1); let l = W.l, t = W.t;
    if (x < l) l = Math.min(x, s.w - w - 1); else if (x > W.r) l = x - w;
    if (s.cy < t) t = Math.min(s.cy, s.h - h - 1); else if (s.cy > W.b) t = s.cy - h;
    this.view(s, l, t);
  }
  view(s, l, t) { const W = s.win, w = W.r - W.l, h = W.b - W.t; if (l === W.l && t === W.t) return; s.win = { l, t, r: l + w, b: t + h }; this.markAll(); }
  wheel(lines) { const s = this.active; if (s) this.view(s, s.win.l, Math.max(0, Math.min(s.h - (s.win.b - s.win.t) - 1, s.win.t + lines))); }
  setTitle(t) { this.title = t; if (this.o.onTitle) this.o.onTitle(t); }

  // ---- 按鍵 ----
  // 一筆 INPUT_RECORD（KEY_EVENT）
  static key(ch, vk, scan, down, state) { const b = new Uint8Array(REC), d = new DataView(b.buffer); d.setUint16(0, 1, true); d.setInt32(4, down ? 1 : 0, true); d.setUint16(8, 1, true); d.setUint16(10, vk, true); d.setUint16(12, scan, true); d.setUint16(14, ch, true); d.setUint32(16, state, true); return b; }
  input(recs) {
    const s = this.active; if (s) this.follow(s);   // 捲上去看的時候一按鍵就回到游標
    for (const r of recs) {
      const d = new DataView(r.buffer, r.byteOffset, REC);
      if ((this.mode & M_PROCESSED) && d.getUint16(0, true) === 1) {
        const ch = d.getUint16(14, true), st = d.getUint32(16, true);
        if ((ch === 3 && !(st & ENHANCED)) || (!ch && d.getUint16(10, true) === 3 && (st & CTRL))) { if (d.getInt32(4, true)) this.o.onInterrupt(0xC000013A); continue; }
      }
      this.records.push(r);
    }
    this.serve();
  }
  readDone(status, data) { const c = this.read.code; this.read = null; this.o.onRead(status, data, c); }
  serve() {   // 有人在等輸入：能給就給
    const r = this.read; if (!r) return;
    if (r.code === IO.READ_INPUT) { if (this.records.length) this.giveRecords(r.size); return; }
    const E = this.edit; let i = 0, done = false, ctrlCh = 0;
    for (; i < this.records.length && !done; i++) {
      const d = new DataView(this.records[i].buffer, this.records[i].byteOffset, REC);
      if (d.getUint16(0, true) !== 1 || !d.getInt32(4, true)) continue;
      const vk = d.getUint16(10, true), ch = d.getUint16(14, true), st = d.getUint32(16, true);
      if (!(this.mode & M_LINE)) { if (ch) { E.buf.push(ch); if (this.sizeOf(E.buf, r.code) >= r.size) done = true; } continue; }
      if (r.mask && ch && ch < 32) { if (r.mask & (1 << ch)) { ctrlCh = ch; r.key = st; done = true; continue; } if (ch === 10) continue; }
      done = this.editKey(E, vk, ch, st);
    }
    this.records.splice(0, i);
    const line = !!(this.mode & M_LINE); if (!line && E.buf.length) done = true;
    if (line && (this.mode & M_ECHO)) this.echo(E, done && !ctrlCh);
    if (!done) return;
    if (line) { if (ctrlCh) E.buf.splice(E.pos, 0, ctrlCh); else { if (E.buf.length) { const t = String.fromCharCode(...E.buf); if (this.history[this.history.length - 1] !== t) this.history.push(t); if (this.history.length > 50) this.history.shift(); } E.buf.push(13, 10); } }
    this.buffered = E.buf; this.edit = null; this.giveBuffered();
  }
  sizeOf(buf, code) { return code === IO.READ_FILE ? this.codec.encode(this, String.fromCharCode(...buf)).length : buf.length * 2; }
  giveRecords(size) {
    const n = Math.min(Math.floor(size / REC), this.records.length), out = new Uint8Array(n * REC);
    this.records.splice(0, n).forEach((r, i) => out.set(r, i * REC)); this.readDone(OK, out);
  }
  giveBuffered() {
    const r = this.read, b = this.buffered; let out, n = 0;
    if (r.code === IO.READ_FILE) {
      const parts = []; let len = 0;
      while (n < b.length && len < r.size) { const k = (b[n] & 0xfc00) === 0xd800 && n + 1 < b.length ? 2 : 1, e = this.codec.encode(this, String.fromCharCode(...b.slice(n, n + k))); parts.push(e); len += e.length; n += k; }
      out = new Uint8Array(len); let p = 0; for (const e of parts) { out.set(e, p); p += e.length; } out = out.subarray(0, r.size);
    } else {
      n = Math.min(b.length, r.size >> 1); const ctlRead = r.code === IO.READ_CONSOLE_CONTROL ? 4 : 0; out = new Uint8Array(ctlRead + n * 2); const d = new DataView(out.buffer);
      if (ctlRead) d.setUint32(0, r.key || 0, true); for (let i = 0; i < n; i++) d.setUint16(ctlRead + i * 2, b[i], true);
    }
    this.buffered = b.slice(n); this.readDone(OK, out);
  }
  startRead(code, size, initial, mask) {
    this.read = { code, size, mask: mask || 0 };
    if (!size || this.buffered.length) { this.giveBuffered(); return; }
    const s = this.active, E = this.edit = { buf: initial ? Array.from(initial, (c) => c.charCodeAt(0)) : [], pos: initial ? initial.length : 0, hx: s ? s.cx : 0, hy: s ? s.cy : 0, end: 0, hist: this.history.length, draft: null, insert: true, shown: false };
    if (initial) { const n = E.buf.reduce((t, c) => t + this.widthOf(c), 0); const back = E.hy * s.w + E.hx - n; if (back >= 0) { E.hx = back % s.w; E.hy = Math.floor(back / s.w); E.end = n; } }
    this.serve();
  }
  widthOf(c) { return c < 32 ? 2 : isWide(c) ? 2 : 1; }
  editKey(E, vk, ch, st) {   // 回傳 true＝按了 Enter
    const ctrl = !!(st & CTRL) && !(st & ALT), B = E.buf, word = (c) => c !== undefined && c !== 32;
    const astral = (i) => (B[i] & 0xfc00) === 0xdc00;   // 代理字組的後半：左右移動與刪除要一次走兩個
    const left = (p) => (p > 0 ? p - (p > 1 && astral(p - 1) ? 2 : 1) : 0), right = (p) => (p < B.length ? p + (astral(p + 1) ? 2 : 1) : p);
    const recall = (i) => { if (i < 0 || i > this.history.length) return; if (E.hist === this.history.length) E.draft = B.slice(); E.hist = i; const t = i === this.history.length ? E.draft || [] : Array.from({ length: this.history[i].length }, (_, k) => this.history[i].charCodeAt(k)); E.buf = t.slice(); E.pos = E.buf.length; };
    if (ctrl) {
      if (vk === 0x25) { while (E.pos && !word(B[E.pos - 1])) E.pos--; while (E.pos && word(B[E.pos - 1])) E.pos--; return false; }
      if (vk === 0x27) { while (E.pos < B.length && word(B[E.pos])) E.pos++; while (E.pos < B.length && !word(B[E.pos])) E.pos++; return false; }
      if (vk === 0x23) { B.length = E.pos; return false; }
      if (vk === 0x24) { B.splice(0, E.pos); E.pos = 0; return false; }
      if (vk === 0x4d || vk === 13) return true;
    }
    switch (vk) {
      case 13: return true;
      case 8: { const p = left(E.pos); B.splice(p, E.pos - p); E.pos = p; return false; }
      case 0x2e: B.splice(E.pos, right(E.pos) - E.pos); return false;
      case 0x25: E.pos = left(E.pos); return false;
      case 0x27: E.pos = right(E.pos); return false;
      case 0x24: E.pos = 0; return false;
      case 0x23: E.pos = B.length; return false;
      case 0x26: recall(E.hist - 1); return false;
      case 0x28: recall(E.hist + 1); return false;
      case 0x2d: E.insert = !E.insert; return false;
      case 27: B.length = 0; E.pos = 0; return false;
      default: break;
    }
    if (ch) { B.splice(E.pos, E.insert ? 0 : 1, ch); E.pos++; }
    return false;
  }
  echo(E, newline) {   // 從起點重畫整行；捲動時 nextLine 會把起點往上帶
    const s = this.active; if (!s) return;
    const same = E.drawn && E.drawn === String.fromCharCode(...E.buf) + '\n' + E.pos; if (same && !newline) return;
    E.drawn = String.fromCharCode(...E.buf) + '\n' + E.pos;
    s.cx = E.hx; s.cy = Math.max(0, E.hy); let px = s.cx, py = s.cy;
    const lin = () => s.cy * s.w + s.cx - (E.hy * s.w + E.hx);
    for (let i = 0; i <= E.buf.length; i++) {
      if (i === E.pos) { if (s.cx >= s.w) this.nextLine(s); px = s.cx; py = s.cy - E.hy; }
      if (i === E.buf.length) break;
      const c = E.buf[i]; if (c < 32) { this.putChar(s, 94, false); this.putChar(s, 64 + c, false); } else this.putChar(s, c, isWide(c));
    }
    const end = lin(), tx = s.cx, ty = s.cy - E.hy;
    while (lin() < E.end) this.putChar(s, 32, false);
    E.end = end;
    if (newline) { s.cx = tx; s.cy = ty + E.hy; if (s.cx >= s.w) this.nextLine(s); this.nextLine(s); } else { s.cx = px; s.cy = Math.max(0, py + E.hy); }
    this.follow(s); this.moved(s);
  }

  // ---- 請求 ----
  // 回傳 { status, data } 或 null（讀取擱著，之後由 onRead 回報；讀取類一律走 onRead）
  ioctl(code, output, inp, outSize) {
    if (code === IO.INIT_OUTPUT) { const a = this.active; const s = new Screen(output, a ? a.w : 80, a ? a.h : 300, a ? a.win.r - a.win.l + 1 : 80, a ? a.win.b - a.win.t + 1 : 25); this.screens.set(output, s); if (!a) { this.active = s; this.markAll(); } return { status: OK }; }
    const dv = new DataView(inp.buffer, inp.byteOffset, inp.length), n = inp.length;
    const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return { status: OK, data: b }; };
    const bad = { status: BAD_PARAM }, ok = { status: OK };
    const wtext = (from) => { let t = ''; for (let i = from; i + 1 < n; i += 2) t += String.fromCharCode(dv.getUint16(i, true)); return t; };
    if (!output) switch (code) {
      case IO.GET_MODE: return outSize === 4 ? u32(this.mode) : bad;
      case IO.SET_MODE: if (n !== 4) return bad; this.mode = dv.getUint32(0, true); return ok;
      case IO.IS_UNIX: return { status: NOT_SUPPORTED };
      case IO.READ_CONSOLE: if (n || outSize % 2) { return bad; } this.startRead(code, outSize); return null;
      case IO.READ_FILE: this.startRead(code, outSize); return null;
      case IO.READ_CONSOLE_CONTROL: if (n < 4 || outSize < 4) return bad; this.startRead(code, outSize - 4, wtext(4), dv.getUint32(0, true)); return null;
      case IO.READ_INPUT: this.read = { code, size: outSize }; if (this.records.length || !outSize) this.giveRecords(outSize); return null;
      case IO.WRITE_INPUT: { if (n % REC || outSize) return bad; const r = []; for (let i = 0; i < n; i += REC) r.push(inp.slice(i, i + REC)); this.input(r); return ok; }
      case IO.PEEK: { const k = Math.min(Math.floor(outSize / REC), this.records.length), b = new Uint8Array(k * REC); for (let i = 0; i < k; i++) b.set(this.records[i], i * REC); return { status: OK, data: b }; }
      case IO.GET_INPUT_INFO: { const b = new Uint8Array(8), d = new DataView(b.buffer); d.setUint32(0, this.inputCp, true); d.setUint32(4, this.outputCp, true); return { status: OK, data: b }; }
      case IO.SET_INPUT_INFO: if (n !== 12) return bad; { const m = dv.getUint32(0, true); if (m & 1) { this.inputCp = dv.getUint32(4, true); this.codec.inputSet = true; } if (m & 2) { this.outputCp = dv.getUint32(8, true); this.codec.outputSet = true; this.codec.reset(); } } return ok;
      case IO.GET_INPUT_COUNT: return u32(this.records.length);
      case IO.GET_WINDOW: return u32(0);   // 這個視窗不是客體的視窗，沒有代號可給
      case IO.GET_TITLE: { if (n !== 4) return bad; const t = dv.getUint32(0, true) ? this.title : this.titleOrig, k = Math.max(0, Math.min((outSize - 8) >> 1, t.length)), b = new Uint8Array(8 + k * 2), d = new DataView(b.buffer); d.setUint32(0, t.length, true); for (let i = 0; i < k; i++) d.setUint16(4 + i * 2, t.charCodeAt(i), true); return { status: OK, data: b }; }
      case IO.SET_TITLE: this.setTitle(wtext(0)); return ok;
      case IO.BEEP: return ok;
      case IO.FLUSH: this.records.length = 0; return ok;
      default: return { status: BAD_HANDLE };
    }
    const s = this.screens.get(output); if (!s) return { status: BAD_HANDLE };
    switch (code) {
      case IO.CLOSE_OUTPUT: this.screens.delete(output); if (this.active === s) { this.active = [...this.screens.values()][0] || null; this.markAll(); } return ok;
      case IO.ACTIVATE: this.active = s; this.markAll(); return ok;
      case IO.GET_MODE: return outSize === 4 ? u32(s.mode) : bad;
      case IO.SET_MODE: if (n !== 4) return bad; s.mode = dv.getUint32(0, true); return ok;
      case IO.IS_UNIX: return { status: NOT_SUPPORTED };
      case IO.WRITE_CONSOLE: { const t = this.codec.widened(this, wtext(0)); this.write(s, t.text, !!t.bytes); return ok; }
      case IO.WRITE_FILE: this.write(s, this.codec.decode(this, inp), true); return ok;
      case IO.WRITE_OUTPUT: return this.writeOutput(s, dv, n, outSize);
      case IO.READ_OUTPUT: return n === 16 ? this.readOutput(s, dv, outSize) : bad;
      case IO.GET_OUTPUT_INFO: return this.getInfo(s, outSize);
      case IO.SET_OUTPUT_INFO: return n < 104 ? bad : { status: this.setInfo(s, dv) };
      case IO.FILL_OUTPUT: { if (n !== 24) return bad; const from = Math.min(dv.getInt32(4, true) * s.w + dv.getInt32(0, true), s.w * s.h), mode = dv.getInt32(8, true), to = Math.min(s.w * s.h, from + dv.getUint32(12, true)); if (from < 0 || mode > 2) return bad; if (mode !== 1) { s.ch.fill(dv.getUint16(20, true), from, to); if (mode === 0) for (let i = from; i < to; i++) s.at[i] &= ~(LEAD | TRAIL); } if (mode === 2) s.at.fill(dv.getUint16(22, true), from, to); else if (mode === 1) for (let i = from; i < to; i++) s.at[i] = (dv.getUint16(22, true) & ~(LEAD | TRAIL)) | (s.at[i] & (LEAD | TRAIL)); this.mark(s, 0, Math.floor(from / s.w), s.w - 1, Math.min(s.h - 1, Math.floor(to / s.w))); return u32(to - from); }
      case IO.SCROLL: return n === 24 ? { status: this.scroll(s, dv) } : bad;
      default: return { status: BAD_HANDLE };
    }
  }
  writeOutput(s, dv, n, outSize) {
    const x0 = dv.getUint32(0, true), y0 = dv.getUint32(4, true), mode = dv.getUint32(8, true), width = dv.getUint32(12, true);
    if (outSize === 8 && !width) return { status: BAD_PARAM }; if (mode > 2) return { status: BAD_PARAM };
    const es = mode === 2 ? 4 : 2, cnt = Math.floor((n - 16) / es); if (x0 >= s.w) return { status: OK, data: new Uint8Array(0) };
    let i = 0, pos = y0 * s.w + x0; const cells = s.w * s.h;
    if (!width) for (; i < cnt; i++) {   // 連續寫入：全形字佔兩格
      if (pos >= cells) break; const v = dv.getUint16(16 + i * es, true);
      if (mode === 1) { s.at[pos] = (v & ~(LEAD | TRAIL)) | (s.at[pos] & (LEAD | TRAIL)); pos++; continue; }
      const a = mode === 2 ? dv.getUint16(18 + i * es, true) : s.at[pos] & ~(LEAD | TRAIL);
      if (mode === 0 && isWide(v) && pos + 1 < cells) { const b = s.at[pos + 1] & ~(LEAD | TRAIL); s.ch[pos] = s.ch[pos + 1] = v; s.at[pos] = a | LEAD; s.at[pos + 1] = b | TRAIL; pos += 2; } else { s.ch[pos] = v; s.at[pos] = a; pos++; }
    } else for (; i < cnt; i++) {
      const x = x0 + i % width, y = y0 + Math.floor(i / width); if (x >= s.w) continue; if (y >= s.h) break;
      const p = y * s.w + x, v = dv.getUint16(16 + i * es, true); if (mode === 1) s.at[p] = (v & ~(LEAD | TRAIL)) | (s.at[p] & (LEAD | TRAIL)); else { s.ch[p] = v; if (mode === 2) s.at[p] = dv.getUint16(18 + i * es, true); }
    }
    const rows = width ? Math.ceil(cnt / width) : 1, y1 = width ? Math.min(y0 + rows, s.h) - 1 : Math.min(s.h - 1, Math.floor(pos / s.w)); if (i) this.mark(s, 0, y0, s.w - 1, y1);
    if (outSize !== 8) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, i, true); return { status: OK, data: b }; }
    const b = new Uint8Array(8), d = new DataView(b.buffer); d.setInt16(0, x0, true); d.setInt16(2, y0, true); d.setInt16(4, Math.min(x0 + width, s.w) - 1, true); d.setInt16(6, y1, true); return { status: OK, data: b };
  }
  readOutput(s, dv, outSize) {
    const x = dv.getUint32(0, true), y = dv.getUint32(4, true), mode = dv.getUint32(8, true); let width = dv.getUint32(12, true);
    if (mode < 2) {
      if (x >= s.w || y >= s.h) return { status: OK, data: new Uint8Array(0) };
      const from = y * s.w + x, k = Math.min(s.w * s.h - from, outSize >> 1), src = mode ? s.at : s.ch, b = new Uint8Array(k * 2), d = new DataView(b.buffer); for (let i = 0; i < k; i++) d.setUint16(i * 2, src[from + i], true); return { status: OK, data: b };
    }
    if (mode !== 2 || !width || outSize < 8 || x >= s.w || y >= s.h) return { status: BAD_PARAM };
    const rows = Math.min(Math.floor((outSize - 8) / (width * 4)), s.h - y); width = Math.min(width, s.w - x);
    const b = new Uint8Array(8 + width * rows * 4), d = new DataView(b.buffer); d.setInt16(0, x, true); d.setInt16(2, y, true); d.setInt16(4, x + width - 1, true); d.setInt16(6, y + rows - 1, true);
    for (let r = 0; r < rows; r++) for (let c = 0; c < width; c++) { const p = (y + r) * s.w + x + c, o = 8 + (r * width + c) * 4; d.setUint16(o, s.ch[p], true); d.setUint16(o + 2, s.at[p], true); }
    return { status: OK, data: b };
  }
  getInfo(s, outSize) {   // struct condrv_output_info（100 位元組）＋字型名
    if (outSize < 100) return { status: BAD_PARAM };
    const face = 'Consolas', k = Math.min(face.length * 2, outSize - 100), b = new Uint8Array(100 + k), d = new DataView(b.buffer), W = s.win;
    [s.cursorSize, s.cursorVisible, Math.min(s.cx, s.w - 1), s.cy, s.w, s.h, s.attr, s.popup, W.l, W.t, W.r, W.b, s.maxW || Math.min(s.w, 160), s.maxH || Math.min(s.h, 60), 8, 16, 400, 0x36].forEach((v, i) => d.setInt16(i * 2, v, true));
    s.colors.forEach((c, i) => d.setUint32(36 + i * 4, c, true)); for (let i = 0; i < k; i += 2) d.setUint16(100 + i, face.charCodeAt(i / 2), true);
    return { status: OK, data: b };
  }
  setInfo(s, dv) {   // struct condrv_output_info_params：mask 之後是 output_info
    const mask = dv.getUint32(0, true), g = (i) => dv.getInt16(4 + i * 2, true), W = s.win;
    if (mask & 1) { if (g(0) < 1 || g(0) > 100) return BAD_PARAM; s.cursorSize = g(0); s.cursorVisible = g(1) ? 1 : 0; this.moved(s); }
    if (mask & 2) { if (g(2) < 0 || g(2) >= s.w || g(3) < 0 || g(3) >= s.h) return BAD_PARAM; s.cx = g(2); s.cy = g(3); this.follow(s); this.moved(s); }
    if (mask & 4) { const w = g(4), h = g(5); if (w < W.r - W.l + 1 || h < W.b - W.t + 1) return BAD_PARAM; this.resize(s, w, h); }
    if (mask & 8) s.attr = g(6) & 0xffff & ~(LEAD | TRAIL);
    if (mask & 0x40) s.popup = g(7);
    if (mask & 0x10) { const [l, t, r, b] = [g(8), g(9), g(10), g(11)]; if (l < 0 || l > r || r >= s.w || t < 0 || t > b || b >= s.h) return BAD_PARAM; s.win = { l, t, r, b }; this.markAll(); }
    if (mask & 0x20) { s.maxW = g(12); s.maxH = g(13); }
    return OK;
  }
  resize(s, w, h) {
    const ch = new Uint16Array(w * h).fill(32), at = new Uint16Array(w * h).fill(s.attr), mw = Math.min(w, s.w);
    for (let y = 0; y < Math.min(h, s.h); y++) { ch.set(s.ch.subarray(y * s.w, y * s.w + mw), y * w); at.set(s.at.subarray(y * s.w, y * s.w + mw), y * w); }
    Object.assign(s, { w, h, ch, at }); const W = s.win;
    if (W.r >= w) { W.r -= W.l; W.l = 0; } if (W.b >= h) { W.b -= W.t; W.t = 0; }
    s.cx = Math.min(s.cx, w - 1); s.cy = Math.min(s.cy, h - 1); this.markAll();
  }
  scroll(s, dv) {
    const g = (i) => dv.getInt16(i * 2, true), L = g(0), T = g(1), R = g(2), B = g(3), ox = g(4), oy = g(5), cl = Math.max(g(6), 0), ct = Math.max(g(7), 0), cr = Math.min(g(8), s.w - 1), cb = Math.min(g(9), s.h - 1), fc = dv.getUint16(20, true), fa = dv.getUint16(22, true);
    if (cl > cr || ct > cb || L < 0 || T < 0 || R >= s.w || B >= s.h || R < L || T > B || ox < 0 || ox >= s.w || oy < 0 || oy >= s.h) return BAD_PARAM;
    const w = R - L + 1, h = B - T + 1, ch = new Uint16Array(w * h), at = new Uint16Array(w * h), inC = (x, y) => x >= cl && x <= cr && y >= ct && y <= cb;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = (T + y) * s.w + L + x; ch[y * w + x] = s.ch[p]; at[y * w + x] = s.at[p]; if (inC(L + x, T + y)) { s.ch[p] = fc; s.at[p] = fa; } }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inC(ox + x, oy + y)) { const p = (oy + y) * s.w + ox + x; s.ch[p] = ch[y * w + x]; s.at[p] = at[y * w + x]; }
    this.mark(s, 0, Math.min(T, oy), s.w - 1, Math.min(s.h - 1, Math.max(B, oy + h - 1))); return OK;
  }
  // 顯示範圍的文字（驗收與除錯用）
  text(full) { const s = this.active; if (!s) return ''; const o = []; for (let y = full ? 0 : s.win.t; y <= (full ? s.cy : s.win.b); y++) { let l = ''; for (let x = 0; x < s.w; x++) { const p = y * s.w + x; if (!(s.at[p] & TRAIL)) l += String.fromCharCode(s.ch[p] || 32); } o.push(l.replace(/\s+$/, '')); } return o.join('\n').replace(/\n+$/, ''); }
}
module.exports = { ConsoleCore, Screen, IO, IO_NAME, isWide, LEAD, TRAIL, SHIFT, CTRL, ALT, ENHANCED, PENDING, REC };
