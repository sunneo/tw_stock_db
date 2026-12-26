'use strict';
/* 內建主控台視窗：代替 conhost 行程。伺服端的主控台物件是真的（等待、複製代碼、關閉都由它處理），
 * 這裡只扮演 conhost：用 get_next_console_request 把客體的主控台請求取出來、由 console_core.js 回答，再把結果交回去。
 * 掛上的時機：客體要啟動 conhost.exe 時（kernelbase alloc_console），宿主攔下 NtCreateUserProcess，留一份伺服端代碼。 */
const { ConsoleCore, IO, IO_NAME, SHIFT, ENHANCED } = require('./console_core.js');
const { ConsoleCodec } = require('./console_codec.js');
const { createView } = require('./console_view.js');
const HWND = 0x7fff0010, PENDING = 0x103, OVERFLOW = 0x80000005;
// 會讓主控台有事可做的伺服端請求
const WATCH = ['ioctl', 'read', 'write', 'flush', 'create_file', 'open_file_object', 'close_handle', 'select', 'dup_handle'];
const SCAN = { 8: 14, 9: 15, 13: 28, 16: 42, 17: 29, 18: 56, 20: 58, 27: 1, 32: 57, 33: 73, 34: 81, 35: 79, 36: 71, 37: 75, 38: 72, 39: 77, 40: 80, 45: 82, 46: 83, 122: 87, 123: 88, 186: 39, 187: 13, 188: 51, 189: 12, 190: 52, 191: 53, 192: 41, 219: 26, 220: 43, 221: 27, 222: 40 };
'QWERTYUIOP'.split('').forEach((c, i) => { SCAN[c.charCodeAt(0)] = 16 + i; }); 'ASDFGHJKL'.split('').forEach((c, i) => { SCAN[c.charCodeAt(0)] = 30 + i; }); 'ZXCVBNM'.split('').forEach((c, i) => { SCAN[c.charCodeAt(0)] = 44 + i; });
'1234567890'.split('').forEach((c, i) => { SCAN[c.charCodeAt(0)] = 2 + i; }); for (let i = 0; i < 10; i++) SCAN[112 + i] = 59 + i;
const PUNCT = { ';': 186, ':': [186], '=': 187, '+': [187], ',': 188, '<': [188], '-': 189, _: [189], '.': 190, '>': [190], '/': 191, '?': [191], '`': 192, '~': [192], '[': 219, '{': [219], '\\': 220, '|': [220], ']': 221, '}': [221], "'": 222, '"': [222], '!': [49], '@': [50], '#': [51], $: [52], '%': [53], '^': [54], '&': [55], '*': [56], '(': [57], ')': [48] };
const EXT = new Set([33, 34, 35, 36, 37, 38, 39, 40, 45, 46]);

const READS = new Set([IO.READ_CONSOLE, IO.READ_FILE, IO.READ_INPUT, IO.READ_CONSOLE_CONTROL]);

class ConsoleHost {
  // o：defaultCp、frame(f)、open(hwnd, w, h)、now()、log(text)（列出請求，除錯用）
  constructor(unix, handle, o, title) {
    Object.assign(this, { hwnd: HWND, unix, srv: unix.srv, codes: unix.codes, handle, o, drawnGen: 0, drawnAt: 0, busy: false, opened: false, gone: false });
    this.watch = new Set(WATCH.map((n) => this.codes[n])); this.view = createView();
    this.core = new ConsoleCore({ title, oemCp: o.defaultCp || 437, codec: new ConsoleCodec(o.defaultCp || 437),
      onRead: (st, data) => { this.call(1, st, data); }, onInterrupt: (code) => { if (this.core.active) this.core.write(this.core.active, '^C\n'); this.kill(code); } });
    this.core.ioctl(IO.INIT_OUTPUT, 1, new Uint8Array(0), 0);   // 第一個畫面緩衝固定是 1 號，conhost 啟動時自己建
  }
  static dup(unix, src) {   // 複製代碼（來源與目的都是目前行程）
    const q = Buffer.alloc(64); q.writeUInt32LE(0xffffffff, 12); q.writeUInt32LE(src >>> 0, 16); q.writeUInt32LE(0xffffffff, 20); q.writeUInt32LE(2, 32);   // DUPLICATE_SAME_ACCESS
    const r = unix.srv.call(unix.codes.dup_handle, q, null); return r.status ? 0 : Buffer.from(r.reply).readUInt32LE(8);
  }
  call(read, status, data) {
    const q = Buffer.alloc(64), n = data ? data.length : 0; if (!this.max) this.max = 4096;
    q.writeInt32LE(this.codes.get_next_console_request, 0); q.writeUInt32LE(n, 4); q.writeUInt32LE(read ? 0 : this.max, 8);
    q.writeUInt32LE(this.handle, 12); q.writeInt32LE(this.core.records.length ? 1 : 0, 16); q.writeInt32LE(read ? 1 : 0, 20); q.writeUInt32LE(status >>> 0, 24);
    const r = this.srv.call(this.codes.get_next_console_request, q, n ? data : null), p = Buffer.from(r.reply);
    return { status: r.status >>> 0, code: p.readUInt32LE(8), output: p.readUInt32LE(12), size: p.readUInt32LE(16), data: Uint8Array.from(r.replyVar) };
  }
  // 取出並回答所有排隊的請求
  pump() {
    if (this.busy || this.gone) return; this.busy = true;
    try {
      let status = 0, data = null;
      for (;;) {
        const r = this.call(0, status, data); status = 0; data = null;
        if (r.status === PENDING) break;
        if (r.status === OVERFLOW) { this.max = Math.max(r.size, this.max * 2); continue; }
        if (r.status) { this.gone = true; break; }   // 程式放掉主控台（FreeConsole）
        const a = this.core.ioctl(r.code >>> 0, r.output, r.data, r.size);
        if (this.o.log) this.o.log((IO_NAME[r.code >>> 0] || '0x' + (r.code >>> 0).toString(16)) + ' output=' + r.output + ' in=' + r.data.length + ' out=' + r.size + ' -> ' + (a ? '0x' + (a.status >>> 0).toString(16) : '讀取'));
        if (a && READS.has(r.code >>> 0)) { this.call(1, a.status, null); continue; }   // 讀取類的結果要另外交
        if (a) { status = a.status; data = a.status ? null : a.data || null; }
      }
    } finally { this.busy = false; }
    this.draw(false);
  }
  // 伺服端每處理完一個請求呼叫一次（unix_host.js dispatch）；回覆是共用的暫存區，要先抄走
  after(code, r) {
    if (!this.watch.has(code)) return r;
    const c = { status: r.status, reply: Buffer.from(r.reply), replyVar: Uint8Array.from(r.replyVar) }; this.pump(); return c;
  }
  draw(force) {
    if (!this.view || !this.core.active) return; const now = this.o.now(); if (!force && (this.core.gen === this.drawnGen || now - this.drawnAt < 16)) return;
    if (this.core.gen === this.drawnGen && this.opened) return;
    const [w, h] = this.view.size(this.core.active); if (this.w !== w || this.h !== h) { Object.assign(this, { opened: true, w, h }); this.o.open(HWND, w, h); }   // 第一次畫，或程式改了視窗大小
    this.drawnGen = this.core.gen; this.drawnAt = now; const f = this.view.draw(this.core); if (f) this.o.frame(Object.assign({ hwnd: HWND }, f));
  }
  tick() { this.draw(true); }
  kill(code) { this.draw(true); throw new Error('exit(' + (code | 0) + ')'); }
  finish(code) {   // 程式結束：畫面留著，最後一行寫結束碼
    const s = this.core.active; if (!s || !this.opened || !this.o.window || this.closing) return false;   // 使用者按了關閉、或視窗程式自己開的主控台：跟著程式一起關
    this.core.ended = true; const a = s.attr; s.mode = 3; this.core.codec.auto = null; if (s.cx) this.core.write(s, '\n'); s.attr = 8; this.core.write(s, '\n[程式已結束，結束碼 ' + (code | 0) + '。按任意鍵或關閉視窗]'); s.attr = a; this.core.markAll(); this.draw(true); return true;
  }
  /* 頁面送來的輸入：kind 0 按鍵 {vk, ch, st, up}、1 滾輪 {vk: 行數}、2 關閉視窗、3 一個字元（貼上、輸入法、標點） */
  event(e) { if (this.o.log) this.o.log('輸入 ' + JSON.stringify(e));
    if (e.kind === 2) { this.closing = true; this.kill(0xC000013A); }
    if (e.kind === 1) { this.core.wheel(e.vk | 0); this.draw(true); return; }
    const K = ConsoleCore.key; let recs;
    if (e.kind === 3) {
      const c = e.ch, t = String.fromCharCode(c); let vk = PUNCT[t], st = 0; if (Array.isArray(vk)) { vk = vk[0]; st = SHIFT; }
      if (!vk) { const u = t.toUpperCase().charCodeAt(0); vk = c === 13 || c === 10 ? 13 : /[A-Z0-9 ]/.test(String.fromCharCode(u)) && u < 128 ? u : c === 9 ? 9 : 0; }
      const ch = c === 10 ? 13 : c; recs = [K(ch, vk, SCAN[vk] || 0, true, st), K(ch, vk, SCAN[vk] || 0, false, st)];
    } else recs = [K(e.ch, e.vk, SCAN[e.vk] || 0, !e.up, e.st | (EXT.has(e.vk) ? ENHANCED : 0))];
    this.core.input(recs); this.pump(); this.draw(true);
  }
}
/* 客體要啟動 conhost.exe：掛上主控台並回報成功；不是 conhost 回 null（照舊處理） */
function takeConhost(unix, opt, dv, buf, args) {
  const params = args[8] >>> 0, us = (off) => { const n = dv.getUint16(params + off, true), p = dv.getUint32(params + off + 4, true); return Buffer.from(new Uint8Array(buf, p, n)).toString('utf16le'); };
  const cmd = us(0x40), m = /conhost\.exe"?.*--server\s+0x([0-9a-f]+)/i.exec(cmd); if (!m || /--headless|--unix/.test(cmd)) return null;
  const handle = ConsoleHost.dup(unix, parseInt(m[1], 16)); if (!handle) return null;
  if (unix.con && !unix.con.gone) return null;
  unix.con = new ConsoleHost(unix, handle, opt, us(0x70));
  // 行程與執行緒代碼：呼叫者只拿來關掉或恢復執行，給目前行程／執行緒的複本
  dv.setUint32(args[0] >>> 0, ConsoleHost.dup(unix, 0xffffffff), true); dv.setUint32(args[1] >>> 0, ConsoleHost.dup(unix, 0xfffffffe), true);
  return { status: 0 };
}
module.exports = { ConsoleHost, takeConhost, HWND };
