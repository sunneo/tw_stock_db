// File Access Points mounted in the QEMU guests: the side that answers. ai_chat_qemu_mount.js gives it the network frames the guest sends
// to 192.168.127.9 and passes its frames on; tools/qemu/fapmount/fapmount.c carries the guest kernel's FUSE messages here over TCP.
//   Net     that address: port 5640 for mounted folders, 5641 for OpenCL (passed on to ai_chat_qemu_gpu_worker.js: Gpu), 5642 for the CUDA layer of Python (passed on to the page: Cuda)
//   Session   one mounted folder: FUSE -> the File System Access API
//   Store   what was written and is not in the real file yet: 256 KiB pieces, in memory, then in a file of the browser's storage
// A file's new content goes to the real file when the program closes it or calls fsync(); a file that stays open, every few seconds.
'use strict';
var PIECE = 262144, IN_MEMORY = 256, MAX_IO = 1048576, TTL = 1000, LATE = 5000;
var E = { PERM: 1, NOENT: 2, IO: 5, ACCES: 13, BUSY: 16, EXIST: 17, XDEV: 18, NOTDIR: 20, ISDIR: 21, INVAL: 22, FBIG: 27, NOSPC: 28, ROFS: 30, NAMETOOLONG: 36, NOSYS: 38, NOTEMPTY: 39, STALE: 116 };
var enc = new TextEncoder(), dec = new TextDecoder();
function fail(n) { var e = new Error('errno ' + n); e.errno = n; return e; }
function errnoOf(e) {
  if (e && e.errno) { return e.errno; }
  return { NotFoundError: E.NOENT, TypeMismatchError: E.NOTDIR, NotAllowedError: E.ACCES, SecurityError: E.ACCES, NoModificationAllowedError: E.BUSY, InvalidModificationError: E.NOTEMPTY,
    QuotaExceededError: E.NOSPC, TypeError: E.INVAL }[e && e.name] || E.IO;
}

// ---- pieces
var Store = {
  ram: [], ramFree: [], file: null, end: 0, free: [], tmp: new Uint8Array(PIECE), count: 0,
  open: async function () {
    try {
      var dir = await navigator.storage.getDirectory(), old = [];
      for await (var n of dir.keys()) { if (n.indexOf('qemu-mount-') === 0) { old.push(n); } }
      for (var i = 0; i < old.length; i++) { try { await dir.removeEntry(old[i]); } catch (e) { /* another page's, in use */ } }
      this.dir = dir; this.name = 'qemu-mount-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      this.file = await (await dir.getFileHandle(this.name, { create: true })).createSyncAccessHandle();
    } catch (e) { this.file = null; }
  },
  close: async function () { if (this.file) { try { this.file.close(); await this.dir.removeEntry(this.name); } catch (e) { /* the next one removes it */ } } },
  take: function () {
    var s;
    this.count++;
    if (this.ramFree.length) { s = this.ramFree.pop(); this.ram[s].fill(0); return s; }
    if (this.ram.length < (this.file ? IN_MEMORY : IN_MEMORY * 8)) { this.ram.push(new Uint8Array(PIECE)); return this.ram.length - 1; }
    if (!this.file) { this.count--; throw fail(E.NOSPC); }
    s = this.free.length ? this.free.pop() : this.end++;
    this.tmp.fill(0); this._disk(s, this.tmp, 0);
    return -1 - s;
  },
  give: function (s) { this.count--; if (s >= 0) { this.ramFree.push(s); } else { this.free.push(-1 - s); } },
  _disk: function (s, bytes, at) { if (this.file.write(bytes, { at: s * PIECE + at }) !== bytes.length) { throw fail(E.NOSPC); } },
  write: function (s, at, bytes) { if (s >= 0) { this.ram[s].set(bytes, at); } else { this._disk(-1 - s, bytes, at); } },
  read: function (s, at, out) { if (s >= 0) { out.set(this.ram[s].subarray(at, at + out.length)); } else { this.file.read(out, { at: (-1 - s) * PIECE + at }); } },
  wipe: function (s, from) { this.write(s, from, new Uint8Array(PIECE - from)); }
};

// ---- network: Ethernet, ARP, IPv4 and as much TCP as a link without losses needs (what is lost at a restore is sent again)
var Net = {
  mac: [0x5a, 0x94, 0xef, 0x7f, 0x00, 0x09], ip: [192, 168, 127, 9], conns: {}, id: 1,
  input: function (f) {                 // one Ethernet frame
    var type = f[12] << 8 | f[13];
    if (type === 0x806) {
      if (f[21] !== 1) { return; }
      var a = new Uint8Array(46); a.set(f.subarray(6, 12), 0); a.set(this.mac, 6); a.set([8, 6, 0, 1, 8, 0, 6, 4, 0, 2], 12); a.set(this.mac, 22); a.set(this.ip, 28); a.set(f.subarray(22, 32), 32);
      this.output(a); return;
    }
    if (type !== 0x800 || f[23] !== 6) { return; }
    var t = 14 + (f[14] & 15) * 4, v = new DataView(f.buffer, f.byteOffset), end = 14 + v.getUint16(16), port = v.getUint16(t), local = v.getUint16(t + 2), c = this.conns[local + ':' + port];
    var s = { seq: v.getUint32(t + 4), ack: v.getUint32(t + 8), flags: f[t + 13], win: v.getUint16(t + 14), data: f.subarray(t + (f[t + 12] >> 4) * 4, end), f: f, t: t };
    if (s.flags & 4) { if (c) { c.gone(); } return; }
    if (s.flags & 2 && local >= 5640 && local <= 5642) { if (c) { c.gone(); } c = this.conns[local + ':' + port] = new Conn(local, port, s); return; }
    if (!c) { this.segment({ local: local, port: port, peer: f.slice(6, 12), addr: f.slice(26, 30) }, s.flags & 16 ? 4 : 20, s.flags & 16 ? s.ack : 0, (s.seq + (s.flags & 2 ? 1 : 0) + s.data.length) >>> 0, 0, null); return; }   // unknown: refuse
    c.input(s);
  },
  segment: function (c, flags, seq, ack, win, data, opts) {
    var ol = opts ? opts.length : 0, n = data ? data.length : 0, tl = 20 + ol + n, f = new Uint8Array(34 + tl), v = new DataView(f.buffer);
    f.set(c.peer, 0); f.set(this.mac, 6); f[12] = 8; f[14] = 0x45; v.setUint16(16, 20 + tl); v.setUint16(18, this.id = (this.id + 1) & 65535); f[20] = 0x40; f[22] = 64; f[23] = 6; f.set(this.ip, 26); f.set(c.addr, 30);
    v.setUint16(24, sum(f, 14, 20, 0));
    v.setUint16(34, c.local); v.setUint16(36, c.port); v.setUint32(38, seq >>> 0); v.setUint32(42, ack >>> 0); f[46] = (20 + ol) << 2; f[47] = flags; v.setUint16(48, win);
    if (ol) { f.set(opts, 54); } if (n) { f.set(data, 54 + ol); }
    v.setUint16(50, sum(f, 34, tl, sumPart(f, 26, 8) + 6 + tl));
    this.output(f);
  },
  out: [], outBytes: 0,
  output: function (f) { this.out.push(f); this.outBytes += f.length + 4; if (this.outBytes > 524288) { this.send(); } },
  // as the emulator's stream wants them: length (big endian), frame
  send: function () {
    if (!this.out.length) { return; }
    var b = new Uint8Array(this.outBytes), at = 0;
    this.out.forEach(function (f) { b[at] = f.length >>> 24; b[at + 1] = f.length >>> 16; b[at + 2] = f.length >>> 8; b[at + 3] = f.length; b.set(f, at + 4); at += 4 + f.length; });
    this.out = []; this.outBytes = 0; postMessage({ frames: b.buffer }, [b.buffer]);
  }
};
var words = new Uint16Array(32768), wordBytes = new Uint8Array(words.buffer);
function sumPart(b, at, n) { var s = 0, i, k = n >> 1; wordBytes.set(b.subarray(at, at + n)); if (n & 1) { wordBytes[n] = 0; k++; } for (i = 0; i < k; i++) { s += words[i]; } while (s > 65535) { s = (s & 65535) + Math.floor(s / 65536); } return (s & 255) << 8 | s >> 8; }
function sum(b, at, n, more) { var s = sumPart(b, at, n) + more; while (s > 65535) { s = (s & 65535) + (s >>> 16); } return ~s & 65535; }

function Conn(local, port, syn) {
  this.local = local; this.port = port; this.peer = syn.f.slice(6, 12); this.addr = syn.f.slice(26, 30); this.rcv = (syn.seq + 1) >>> 0; this.iss = (Math.random() * 4294967296) >>> 0;
  this.mss = 536; this.shift = 0; this.una = 0; this.nxt = 0; this.end = 0; this.win = syn.win; this.q = []; this.tries = 0; this.timer = null; this.dead = false; this.ackDue = false;   // una, nxt, end: counted from iss + 1
  var o = syn.f.subarray(syn.t + 20, syn.t + (syn.f[syn.t + 12] >> 4) * 4), scaled = false;
  for (var i = 0; i < o.length && o[i];) { if (o[i] === 1) { i++; continue; } if (o[i] === 2) { this.mss = o[i + 2] << 8 | o[i + 3]; } if (o[i] === 3) { this.shift = o[i + 2]; scaled = true; } i += o[i + 1] || 1; }
  this.mss = Math.min(this.mss, 65460); this.scaled = scaled; this.parts = []; this.have = 0; this.need = 8; this.head = null; this.session = null;
  Net.segment(this, 18, this.iss, this.rcv, 65535, null, [2, 4, 65460 >> 8, 65460 & 255].concat(scaled ? [1, 3, 3, 7] : []));
}
Conn.prototype.window = function () { return this.scaled ? 32768 : 65535; };    // 4 MiB: everything is taken at once
Conn.prototype.gone = function () { if (this.dead) { return; } this.dead = true; clearTimeout(this.timer); delete Net.conns[this.local + ':' + this.port]; if (this.session) { this.session.hungUp(this); } };
Conn.prototype.input = function (s) {
  this.win = s.win << this.shift;
  if (s.flags & 16) {
    var acked = (s.ack - (this.iss + 1 + this.una)) | 0;
    if (acked > 0 && this.una + acked <= this.end) {
      this.una += acked; this.tries = 0; if (this.nxt < this.una) { this.nxt = this.una; }
      while (this.q.length && this.q[0].at + this.q[0].b.length <= this.una) { this.q.shift(); }
      clearTimeout(this.timer); this.timer = null;
    }
  }
  var skip = (this.rcv - s.seq) | 0, n = s.data.length;
  if (n || s.flags & 1) { this.ackDue = true; } else if (skip === 1) { this.ackDue = true; }     // a keep-alive probe
  if (skip >= 0 && skip < n) { var d = s.data.subarray(skip); this.rcv = (this.rcv + d.length) >>> 0; this.take(d); skip = n; }
  if (s.flags & 1 && skip === n) { this.rcv = (this.rcv + 1) >>> 0; this.fin = true; }
  this.pump();
  if (this.fin && !this.dead) { Net.segment(this, 17, this.iss + 1 + this.nxt, this.rcv, this.window(), null); this.gone(); }
};
Conn.prototype.take = function (d) {    // bytes -> frames of fapmount
  while (d.length && !this.dead) {
    var k = Math.min(this.need - this.have, d.length);
    if (this.need > 65536) { if (!this.big) { this.big = new Uint8Array(this.need); } this.big.set(d.subarray(0, k), this.have); } else { this.parts.push(d.subarray(0, k)); }
    this.have += k; d = d.subarray(k);
    if (this.have < this.need) { return; }
    var b;
    if (this.big) { b = this.big; this.big = null; } else if (this.parts.length === 1) { b = this.parts[0]; } else { b = new Uint8Array(this.have); var at = 0; this.parts.forEach(function (p) { b.set(p, at); at += p.length; }); }
    this.parts = []; this.have = 0;
    if (!this.head) { var v = new DataView(b.buffer, b.byteOffset, 8); this.head = { kind: v.getUint32(4, true) }; this.need = v.getUint32(0, true); if (this.need) { continue; } b = new Uint8Array(0); }
    var kind = this.head.kind; this.head = null; this.need = 8;
    if (this.local === 5641) { Gpu.frame(this, kind, b); } else if (this.local === 5642) { Cuda.frame(this, kind, b); } else if (kind === 1) { hello(this, b); } else if (this.session) { this.session.frame(kind, b); }
  }
};
Conn.prototype.write = function (kind, chunks) {
  if (this.dead) { return; }
  var n = 0; chunks.forEach(function (c) { n += c.length; });
  var h = new Uint8Array(8), v = new DataView(h.buffer); v.setUint32(0, n, true); v.setUint32(4, kind, true);
  this.raw([h].concat(chunks));
};
Conn.prototype.raw = function (chunks) {
  chunks.forEach(function (c) { if (c.length) { this.q.push({ at: this.end, b: c }); this.end += c.length; } }, this);
  this.pump();
};
Conn.prototype.pump = function () {
  while (this.nxt < this.end) {
    var n = Math.min(this.mss, this.end - this.nxt, this.una + this.win - this.nxt);
    if (n <= 0 || (n < this.mss && n < this.end - this.nxt && this.nxt > this.una)) { break; }    // no slivers of a window
    this.emit(this.nxt, n); this.nxt += n;
  }
  if (this.ackDue && !this.dead) { this.ackDue = false; Net.segment(this, 16, this.iss + 1 + this.nxt, this.rcv, this.window(), null); }
  if (this.end > this.una && !this.timer) { this.timer = setTimeout(this.late.bind(this), Math.min(1500 << Math.min(this.tries, 4), 15000)); }
};
Conn.prototype.emit = function (at, n) {
  var d = new Uint8Array(n), k = 0;
  for (var i = 0; i < this.q.length && k < n; i++) { var q = this.q[i], from = at + k - q.at; if (from >= q.b.length) { continue; } var p = q.b.subarray(from, from + n - k); d.set(p, k); k += p.length; }
  this.ackDue = false; Net.segment(this, 24, this.iss + 1 + at, this.rcv, this.window(), d);
};
Conn.prototype.late = function () {
  this.timer = null; if (this.dead || this.end === this.una) { return; }
  this.tries++; this.nxt = this.una; var n = Math.min(this.mss, this.end - this.una, Math.max(this.win, 1)); this.emit(this.una, n); this.nxt += n; this.pump(); Net.send();
};

// ---- programs that use OpenCL: their frames go to the worker that computes, which the page starts when the first one comes
var Gpu = {
  port: null, held: [], conns: {}, n: 0,
  frame: function (conn, op, b) {
    if (!conn.session) { conn.session = this; conn.id = ++this.n; this.conns[conn.id] = conn; if (this.n === 1) { postMessage({ gpu: true }); } }
    if (b.length !== b.buffer.byteLength || !(b.buffer instanceof ArrayBuffer)) { b = b.slice(); }
    this.post({ c: conn.id, op: op, b: b }, [b.buffer]);
  },
  post: function (m, give) { if (this.port) { this.port.postMessage(m, give); } else { this.held.push([m, give]); } },
  hungUp: function (conn) { delete this.conns[conn.id]; this.post({ c: conn.id, gone: true }, []); },
  start: function (port) {
    var self = this; this.port = port; this.held.forEach(function (h) { port.postMessage(h[0], h[1]); }); this.held = [];
    port.onmessage = function (ev) {
      var m = ev.data, c = self.conns[m.c || m.close]; if (!c || c.dead) { return; }
      if (m.close) { Net.segment(c, 20, c.iss + 1 + c.nxt, c.rcv, 0, null); c.gone(); } else { c.raw(m.parts); }
      Net.send();
    };
  }
};

var Cuda = {
  conns: {}, n: 0,
  frame: function (conn, kind, b) { if (!conn.session) { conn.session = this; conn.id = ++this.n; this.conns[conn.id] = conn; } b = b.slice(); postMessage({ cuda: conn.id, b: b }, [b.buffer]); },
  hungUp: function (conn) { delete this.conns[conn.id]; postMessage({ cuda: conn.id, gone: true }); },
  answer: function (id, b) { var c = this.conns[id]; if (c) { c.write(0, [b]); Net.send(); } }
};

// ---- one mounted folder
var sessions = {}, refused = {};
function hello(conn, b) {
  var n = new DataView(b.buffer, b.byteOffset).getUint32(0, true), key = dec.decode(b.slice(4, 4 + n)), state = b.length > 4 + n ? JSON.parse(dec.decode(b.slice(4 + n))) : null, s = sessions[key];
  if (!s) { s = sessions[key] = new Session(key, JSON.parse(key)); if (state) { s.load(state); } postMessage({ need: key }); }
  if (s.conn) { s.conn.session = null; s.conn.gone(); }
  s.conn = conn; conn.session = s;
}
function Session(key, spec) {
  this.key = key; this.spec = spec; this.root = null; this.conn = null; this.hold = true; this.held = []; this.active = 0; this.idle = [];
  this.nodes = new Map(); this.next = 2; this.dirty = new Set(); this.lists = new Map(); this.nextFh = 1; this.born = Date.now(); this.nocase = false; this.broken = 0; this.toldAt = 0; this.okUntil = 0; this.busy = new Map();
  this.nodes.set(1, this.node(1, null, '', 'dir'));
}
var S = Session.prototype;
S.node = function (id, parent, name, kind) {
  return { id: id, parent: parent, name: name, kind: kind, looks: 0, opens: 0, handle: null, file: null, seen: 0, kids: kind === 'dir' ? new Map() : null, mtime: this.born, set: null, mode: 0, uid: 0, gid: 0,
    size: 0, base: 0, pieces: null, since: 0, cost: 0, saves: 0, savedAt: 0, failedAt: 0, lone: false, chain: Promise.resolve() };
};
S.keyOf = function (name) { return this.nocase ? name.toLowerCase() : name; };
S.kid = function (dir, name) { return dir.kids.get(this.keyOf(name)); };
S.adopt = function (dir, name, kind) {
  var n = this.kid(dir, name);
  if (n && n.kind === kind) { return n; }
  if (n) { this.detach(n); }
  n = this.node(this.next++, dir, name, kind); this.nodes.set(n.id, n); dir.kids.set(this.keyOf(name), n);
  return n;
};
S.detach = function (n) { if (n.parent && this.kid(n.parent, n.name) === n) { n.parent.kids.delete(this.keyOf(n.name)); } n.lone = true; if (!n.looks) { this.drop(n); } };
// modes, owners and times that were set are kept here as long as the mount lives: the browser cannot store them
S.drop = function (n) { if (!n.lone && (n.mode || n.uid || n.gid || n.set)) { return; } if (n.id === 1 || n.opens || (n.pieces && !n.lone) || (n.kids && n.kids.size)) { return; } this.forgetPieces(n); this.nodes.delete(n.id); if (!n.lone && n.parent && this.kid(n.parent, n.name) === n) { n.parent.kids.delete(this.keyOf(n.name)); if (!n.parent.looks) { this.drop(n.parent); } } };
S.forgetPieces = function (n) { if (n.pieces) { n.pieces.forEach(function (s) { Store.give(s); }); n.pieces = null; } this.dirty.delete(n); };
S.pathOf = function (n) { var p = []; for (; n && n.id !== 1; n = n.parent) { p.unshift(n.name); } return '/' + p.join('/'); };
S.lock = function (n, fn) { var p = n.chain.then(fn, fn); n.chain = p.catch(function () {}); return p; };

// what the page learns
S.tell = function (what, more) { postMessage(Object.assign({ tell: what, key: this.key }, more || {})); };
S.lost = function (why) { if (Date.now() - this.toldAt > 30000) { this.toldAt = Date.now(); this.tell('permission', { why: why }); } };
S.attach = async function (handle) {          // from the page, when it has the folder and the permission to read it
  var h = handle, parts = String(this.spec.path || '').split('/').filter(Boolean);
  for (var i = 0; i < parts.length; i++) { h = await h.getDirectoryHandle(parts[i]); }
  this.top = handle; this.root = h; this.broken = 0; this.toldAt = 0; this.okUntil = 0;
  this.nodes.forEach(function (n) { n.handle = null; n.file = null; }); this.nodes.get(1).handle = h;
  await this.probeCase();
  this.go();
};
S.refuse = function (errno) { this.broken = errno; this.go(); };
S.go = function () { this.hold = false; var h = this.held; this.held = []; h.forEach(this.request, this); Net.send(); };
// does this folder's disk tell "A" from "a"?
S.probeCase = async function () {
  try {
    for await (var e of this.root.entries()) {
      var name = e[0], other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
      if (other === name || other.length !== name.length) { continue; }
      var got = null;
      try { got = await (e[1].kind === 'file' ? this.root.getFileHandle(other) : this.root.getDirectoryHandle(other)); } catch (x) { /* not there: it does */ }
      if (got) { var both = false; for await (var k of this.root.keys()) { both = both || k === other; } if (both) { continue; } }
      var on = !!got;
      if (on !== this.nocase) { this.nocase = on; this.nodes.forEach(function (n) { if (n.kids) { var m = new Map(); n.kids.forEach(function (c) { m.set(this.keyOf(c.name), c); }, this); n.kids = m; } }, this); }
      return;
    }
  } catch (e) { /* unreadable: as it was */ }
};
S.writable = async function () {
  if (this.spec.mode !== 'rw') { throw fail(E.ROFS); }
  if (Date.now() < this.okUntil) { return; }
  if (this.top.queryPermission && (await this.top.queryPermission({ mode: 'readwrite' })) !== 'granted') { this.lost('write'); throw fail(E.ACCES); }
  this.okUntil = Date.now() + 2000;
};

// ---- the real files
S.dirHandle = async function (n) { if (n.lone) { throw fail(E.NOENT); } return n.handle || (n.handle = await (await this.dirHandle(n.parent)).getDirectoryHandle(n.name)); };
S.fileHandle = async function (n) { if (n.lone) { throw fail(E.NOENT); } return n.handle || (n.handle = await (await this.dirHandle(n.parent)).getFileHandle(n.name)); };
S.fresh = async function (n, age) {           // the real file as it is now (at most `age` ms old)
  if (n.file && Date.now() - n.seen < (age === undefined ? TTL : age)) { return n.file; }
  n.file = await (await this.fileHandle(n)).getFile(); n.seen = Date.now(); return n.file;
};
S.readReal = async function (n, from, to) {   // -> bytes, shorter at the end of the file
  for (var again = 0; ; again++) {
    var f = n.file || await this.fresh(n);
    try { return from >= f.size ? new Uint8Array(0) : new Uint8Array(await f.slice(from, Math.min(to, f.size)).arrayBuffer()); }
    catch (e) { if (again || (e.name !== 'NotReadableError' && e.name !== 'NotFoundError')) { throw e; } var was = f.size; n.file = null; f = await this.fresh(n, 0); if (n.pieces && n.base === was) { n.base = f.size; } }   // changed outside meanwhile
  }
};
S.begin = async function (n) {                // from now on the content is in pieces over the real file
  if (n.pieces) { return; }
  var f = await this.fresh(n, 0); if (n.pieces) { return; }
  n.pieces = new Map(); n.size = n.base = f.size; n.since = Date.now(); this.dirty.add(n);
};
S.piece = async function (n, i, whole) {
  var s = n.pieces.get(i); if (s !== undefined) { return s; }
  var b = !whole && i * PIECE < n.base ? await this.readReal(n, i * PIECE, Math.min((i + 1) * PIECE, n.base)) : null;
  s = Store.take(); if (b && b.length) { Store.write(s, 0, b); }
  n.pieces.set(i, s); return s;
};
S.write = async function (n, at, data) {
  await this.begin(n);
  for (var done = 0; done < data.length;) {
    var p = at + done, i = Math.floor(p / PIECE), o = p - i * PIECE, k = Math.min(PIECE - o, data.length - done);
    Store.write(await this.piece(n, i, o === 0 && (k === PIECE || p + k >= n.size)), o, data.subarray(done, done + k)); done += k;
    if (p + k > n.size) { n.size = p + k; }
  }
  n.set = null;
};
S.truncate = async function (n, size) {
  await this.begin(n); if (size === n.size) { return; }
  if (size < n.size) {
    n.pieces.forEach(function (s, i) { if (i * PIECE >= size) { Store.give(s); n.pieces.delete(i); } else if ((i + 1) * PIECE > size) { Store.wipe(s, size - i * PIECE); } });
    n.base = Math.min(n.base, size);
  }
  n.size = size; n.set = null;
};
S.read = async function (n, from, len) {
  if (!n.pieces) { return this.readReal(n, from, from + len); }
  var to = Math.min(from + len, n.size), out = new Uint8Array(Math.max(0, to - from));
  for (var p = from; p < to;) {
    var i = Math.floor(p / PIECE), o = p - i * PIECE, k = Math.min(PIECE - o, to - p), s = n.pieces.get(i);
    if (s !== undefined) { Store.read(s, o, out.subarray(p - from, p - from + k)); } else if (p < n.base) { out.set(await this.readReal(n, p, Math.min(p + k, n.base)), p - from); }
    p += k;
  }
  return out;
};
// the pieces -> the real file. The browser writes a new file beside it and puts that in its place at the end: never half a file.
S.save = async function (n) {
  if (!n.pieces || n.lone) { return; }
  var t = Date.now(), w = null, keep = false, busy = this.keyOf(n.name) + '.crswap';
  for (var i = 0; i * PIECE < n.base; i++) { if (!n.pieces.has(i)) { keep = true; break; } }
  try {
    await this.writable();
    var h = await this.fileHandle(n); this.busy.set(busy, n.parent);
    w = await h.createWritable({ keepExistingData: keep });
    if (keep) { await w.truncate(n.base); }
    var list = Array.from(n.pieces.keys()).sort(function (a, b) { return a - b; });
    for (var a = 0; a < list.length;) {
      var z = a + 1; while (z < list.length && z - a < 16 && list[z] === list[z - 1] + 1) { z++; }
      var from = list[a] * PIECE, buf = new Uint8Array(Math.min(n.size, (list[z - 1] + 1) * PIECE) - from);
      for (var j = a; j < z; j++) { var o = (j - a) * PIECE; Store.read(n.pieces.get(list[j]), 0, buf.subarray(o, Math.min(buf.length, o + PIECE))); }
      await w.write({ type: 'write', position: from, data: buf }); a = z;
    }
    await w.truncate(n.size); var c = w; w = null; await c.close();
    var set = n.set; this.forgetPieces(n); n.file = null; await this.fresh(n, 0); if (set) { n.set = { mtime: set.mtime, of: n.file.lastModified }; }
    n.saves++; n.failedAt = 0;
  } catch (e) {
    if (w) { try { await w.abort(); } catch (x) { /* gone */ } }
    n.failedAt = Date.now(); if (errnoOf(e) === E.ACCES) { this.okUntil = 0; this.lost('write'); } else { this.tell('unsaved', { path: this.pathOf(n), why: String((e && e.message) || e) }); }
    throw e;
  } finally { this.busy.delete(busy); n.savedAt = Date.now(); n.cost = n.savedAt - t; }
};
S.saveSoon = function () {                    // files that stay open, and those that failed
  var self = this, now = Date.now();
  if (this.hold || this.broken) { return; }
  this.dirty.forEach(function (n) {
    if (n.lone || now - Math.max(n.since, n.savedAt) < Math.max(LATE, n.cost * 20) || (n.failedAt && now - n.failedAt < 15000)) { return; }
    self.lock(n, function () { return self.save(n); }).catch(function () { /* told */ });
  });
};
S.saveAll = async function () {
  var bad = [], list = Array.from(this.dirty).filter(function (n) { return !n.lone; });
  for (var i = 0; i < list.length; i++) { try { await this.lock(list[i], this.save.bind(this, list[i])); } catch (e) { bad.push(this.pathOf(list[i])); } }
  return bad;
};
// a file that is removed or replaced while a program has it open stays readable for that program
S.keepOpen = async function (n) { if (!n.opens) { return; } await this.begin(n); for (var i = 0; i * PIECE < n.base; i++) { await this.piece(n, i); } };

// ---- hibernate: nothing under way, everything in the real files, the kernel's numbers for files kept in the guest
S.still = function () { var self = this; return this.active ? new Promise(function (r) { self.idle.push(r); }) : Promise.resolve(); };
S.pause = async function () {
  this.hold = true; await this.still();
  var bad = this.broken ? [] : await this.saveAll();
  if (bad.length) { this.go(); return { bad: bad }; }
  if (!this.conn) { return { bad: [] }; }
  var self = this, list = [];
  this.nodes.forEach(function (n) { if (!n.lone && n.id !== 1) { list.push([n.id, n.parent.id, n.name, n.kind === 'dir' ? 1 : 0, n.looks, n.opens, n.mode, n.uid, n.gid, n.set ? n.set.mtime : 0, n.set ? n.set.of : 0]); } });
  var kept = new Promise(function (ok) { self.kept = ok; setTimeout(function () { ok(false); }, 20000); });
  this.conn.write(4, [enc.encode(JSON.stringify({ next: this.next, nocase: this.nocase, nodes: list }))]); Net.send();
  return { bad: [], kept: await kept };
};
S.load = function (state) {
  var self = this; this.next = state.next; this.nocase = !!state.nocase;
  state.nodes.forEach(function (a) { var n = self.node(a[0], null, a[2], a[3] ? 'dir' : 'file'); n.looks = a[4]; n.opens = a[5]; n.mode = a[6]; n.uid = a[7]; n.gid = a[8]; if (a[9]) { n.set = { mtime: a[9], of: a[10] }; } self.nodes.set(n.id, n); });
  state.nodes.forEach(function (a) { var n = self.nodes.get(a[0]), p = self.nodes.get(a[1]); n.parent = p || self.nodes.get(1); n.parent.kids.set(self.keyOf(n.name), n); });
};
S.hungUp = function (conn) { if (this.conn === conn) { this.conn = null; } };
S.end = async function () {                    // unmounted in the guest
  await this.still(); var bad = this.broken ? [] : await this.saveAll();
  this.hold = true; if (!bad.length) { delete sessions[this.key]; }
  this.tell('unmounted', { bad: bad });
};
S.frame = function (kind, b) {
  if (kind === 2) { this.request(b.byteOffset % 8 || b.length < 200000 ? b.slice() : b); }
  else if (kind === 3) { this.end(); } else if (kind === 6 && this.kept) { this.kept(true); this.kept = null; }
  else if (kind === 8) { this.tell('busy', { errno: b[0] }); }
};

// ---- FUSE
S.request = function (b) {
  if (this.hold) { this.held.push(b); return; }
  var v = new DataView(b.buffer, b.byteOffset, b.byteLength), op = v.getUint32(4, true), q = { v: v, b: b, op: op, id: Number(v.getBigUint64(16, true)), body: 40, self: this };
  if (op === 2) { this.forget(q.id, Number(v.getBigUint64(40, true))); return; }
  if (op === 42) { for (var i = 0, c = v.getUint32(40, true); i < c; i++) { this.forget(Number(v.getBigUint64(48 + i * 16, true)), Number(v.getBigUint64(56 + i * 16, true))); } return; }
  if (op === 36) { return; }                  // INTERRUPT: everything ends soon
  var self = this, fn = OPS[op]; this.active++;
  (fn ? (async function () { if (self.broken && op !== 26 && !(op === 3 && q.id === 1) && op !== 18 && op !== 29 && op !== 25) { throw fail(self.broken); } return fn.call(self, q); })() : Promise.reject(fail(E.NOSYS))).then(function (out) { self.answer(b, 0, out); }, function (e) {
    var n = errnoOf(e);
    if (e && !e.errno && n === E.ACCES) { self.okUntil = 0; self.lost('read'); }
    if (e && !e.errno && n === E.IO) { console.warn('[qemu mount] operation ' + op + ': ' + ((e && e.stack) || e)); }
    self.answer(b, n, null);
  }).then(function () { if (!--self.active) { self.idle.splice(0).forEach(function (r) { r(); }); } Net.send(); });
};
S.answer = function (b, errno, out) {
  var chunks = out ? (Array.isArray(out) ? out : [out]) : [], n = 16, h = new Uint8Array(16), v = new DataView(h.buffer);
  chunks.forEach(function (c) { n += c.length; }); v.setUint32(0, n, true); v.setInt32(4, -errno, true); h.set(b.subarray(8, 16), 8);
  if (this.conn) { this.conn.write(2, [h].concat(chunks)); }
};
S.forget = function (id, k) { var n = this.nodes.get(id); if (!n || id === 1) { return; } n.looks = Math.max(0, n.looks - k); if (!n.looks) { this.drop(n); } };
S.get = function (id, kind) { var n = this.nodes.get(id); if (!n) { throw fail(E.STALE); } if (kind && n.kind !== kind) { throw fail(kind === 'dir' ? E.NOTDIR : E.ISDIR); } return n; };
S.names = function (q, at) { var out = [], b = q.b; while (at < b.length) { var z = b.indexOf(0, at); if (z < 0) { z = b.length; } out.push(dec.decode(b.slice(at, z))); at = z + 1; } return out; };
S.putAttr = function (v, at, n) {             // n.file is current or the content is in pieces
  var dir = n.kind === 'dir', size = dir ? 4096 : n.pieces ? n.size : n.file ? n.file.size : 0;
  var m = dir ? n.mtime : n.set && (n.pieces || (n.file && n.set.of === n.file.lastModified)) ? n.set.mtime : n.pieces ? n.since : n.file ? n.file.lastModified : 0;
  v.setBigUint64(at, BigInt(n.id), true); v.setBigUint64(at + 8, BigInt(size), true); v.setBigUint64(at + 16, BigInt(Math.ceil(size / 512)), true);
  var s = BigInt(Math.floor(m / 1000)), ns = Math.round(m - Math.floor(m / 1000) * 1000) * 1000000;
  for (var i = 0; i < 3; i++) { v.setBigInt64(at + 24 + i * 8, s, true); v.setUint32(at + 48 + i * 4, ns, true); }
  v.setUint32(at + 60, (dir ? 0o40000 : 0o100000) | (n.mode || 0o755), true); v.setUint32(at + 64, 1, true); v.setUint32(at + 68, n.uid, true); v.setUint32(at + 72, n.gid, true); v.setUint32(at + 80, 4096, true);
};
S.attr = async function (n) { if (n.kind === 'file' && !n.pieces && !n.lone) { await this.fresh(n); } var o = new Uint8Array(104), v = new DataView(o.buffer); v.setBigUint64(0, 1n, true); this.putAttr(v, 16, n); return o; };
S.putEntry = function (v, at, n) { v.setBigUint64(at, BigInt(n.id), true); v.setBigUint64(at + 16, 1n, true); v.setBigUint64(at + 24, 1n, true); this.putAttr(v, at + 40, n); n.looks++; };
S.entry = function (n, more) { var o = new Uint8Array(128 + (more || 0)); this.putEntry(new DataView(o.buffer), 0, n); return o; };
S.find = async function (dir, name) {         // the node of a name, looked up in the real folder; null: not there
  if (enc.encode(name).length > 255) { throw fail(E.NAMETOOLONG); }
  var n = this.kid(dir, name), h = await this.dirHandle(dir);
  if (n && n.pieces) { return n; }
  if (n && n.kind === 'file' && n.file && Date.now() - n.seen < TTL) { return n; }
  var kinds = n && n.kind === 'dir' ? ['dir', 'file'] : ['file', 'dir'];
  for (var i = 0; i < 2; i++) {
    try {
      var file = kinds[i] === 'file', c = await (file ? h.getFileHandle(name) : h.getDirectoryHandle(name)), f = file ? await c.getFile() : null;
      if (this.nocase && !n) { for await (var k of h.keys()) { if (k.toLowerCase() === name.toLowerCase()) { name = k; break; } } }
      n = this.adopt(dir, name, kinds[i]); if (n.pieces) { return n; }
      n.handle = c; if (file) { n.file = f; n.seen = Date.now(); } return n;
    } catch (e) { if (e.name === 'TypeMismatchError') { continue; } if (e.name !== 'NotFoundError' && e.name !== 'TypeError') { throw e; } break; }   // TypeError: a name the browser never allows
  }
  if (n) { this.detach(n); }
  return null;
};
S.touched = function (dir) { dir.mtime = Date.now(); };
S.make = async function (dir, name, kind) {
  await this.writable(); var h = await this.dirHandle(dir);
  if (await this.find(dir, name)) { throw fail(E.EXIST); }
  var c = await (kind === 'dir' ? h.getDirectoryHandle(name, { create: true }) : h.getFileHandle(name, { create: true })), n = this.adopt(dir, name, kind);
  n.handle = c; if (kind === 'file') { await this.fresh(n, 0); } else { n.mtime = Date.now(); }
  this.touched(dir); return n;
};
S.remove = async function (dir, name, kind) {
  await this.writable(); var n = await this.find(dir, name); if (!n) { throw fail(E.NOENT); }
  if (n.kind !== kind) { throw fail(kind === 'dir' ? E.NOTDIR : E.ISDIR); }
  await this.lock(n, async function () { if (kind === 'file') { await this.keepOpen(n); } await (await this.dirHandle(dir)).removeEntry(n.name); this.touched(dir); this.detach(n); if (!n.opens) { this.forgetPieces(n); } }.bind(this));
};
S.reset = function (n) { n.handle = null; n.file = null; if (n.kids) { n.kids.forEach(this.reset, this); } };
async function copyTree(from, to, budget) {   // folders are not moved by every browser
  for await (var e of from.entries()) {
    if (--budget.n < 0) { throw fail(E.XDEV); }
    if (e[1].kind === 'directory') { await copyTree(e[1], await to.getDirectoryHandle(e[0], { create: true }), budget); continue; }
    var f = await e[1].getFile(); if ((budget.bytes -= f.size) < 0) { throw fail(E.XDEV); }
    var w = await (await to.getFileHandle(e[0], { create: true })).createWritable(); await w.write(f); await w.close();
  }
}
S.rename = async function (dir, name, to, name2, flags) {
  await this.writable(); if (flags & ~1) { throw fail(E.INVAL); }
  var n = await this.find(dir, name); if (!n) { throw fail(E.NOENT); }
  var t = await this.find(to, name2), h2 = await this.dirHandle(to), h1 = await this.dirHandle(dir); if (t === n && n.name === name2) { return; }
  if (t && t !== n) {
    if (flags & 1) { throw fail(E.EXIST); }
    if (t.kind !== n.kind) { throw fail(t.kind === 'dir' ? E.ISDIR : E.NOTDIR); }
    if (t.kind === 'dir') { await h2.removeEntry(t.name); } else { await this.lock(t, this.keepOpen.bind(this, t)); }
  }
  for (var d of Array.from(this.dirty)) { for (var u = d; u; u = u.parent) { if (u === n) { await this.lock(d, this.save.bind(this, d)); break; } } }
  var self = this;
  await this.lock(n, async function () {
    var h = await (n.kind === 'dir' ? self.dirHandle(n) : self.fileHandle(n)), set = n.set, moved = false;
    if (h.move) {
      try { await h.move(h2, name2); moved = true; } catch (e) { if (errnoOf(e) === E.ACCES && e.name === 'NotAllowedError') { throw e; } }   // not for this kind of folder: copy
      if (!moved) { h = await (n.kind === 'dir' ? h1.getDirectoryHandle(n.name) : h1.getFileHandle(n.name)); }
    }
    if (!moved && n.kind === 'file') {
      var f = await h.getFile(); set = set || { mtime: f.lastModified };
      if (t === n) { throw fail(E.INVAL); }   // only the case of letters changes: needs move()
      var w = await (await h2.getFileHandle(name2, { create: true })).createWritable(); await w.write(f); await w.close(); await h1.removeEntry(n.name);
    } else if (!moved) {
      if (t === n) { throw fail(E.INVAL); }
      var made = await h2.getDirectoryHandle(name2, { create: true });
      try { await copyTree(h, made, { n: 2000, bytes: 268435456 }); } catch (e) { await h2.removeEntry(name2, { recursive: true }); throw e; }   // too much: mv does it by itself after EXDEV
      await h1.removeEntry(n.name, { recursive: true });
    }
    if (t && t !== n) { self.detach(t); if (!t.opens) { self.forgetPieces(t); } }
    dir.kids.delete(self.keyOf(n.name)); n.parent = to; n.name = name2; to.kids.set(self.keyOf(name2), n); self.reset(n);
    if (n.kind === 'file') { await self.fresh(n, 0); n.set = set ? { mtime: set.mtime, of: n.file.lastModified } : null; }
    self.touched(dir); self.touched(to);
  });
};
S.list = async function (dir) {
  var out = [], self = this, h = await this.dirHandle(dir);
  for await (var e of h.entries()) { if (!(self.busy.get(self.keyOf(e[0])) === dir)) { out.push([e[0], e[1].kind === 'directory' ? 'dir' : 'file', e[1]]); } }
  return out;
};
S.readdir = async function (q, plus) {
  var v = q.v, fh = Number(v.getBigUint64(40, true)), at = Number(v.getBigUint64(48, true)), room = v.getUint32(56, true), dir = this.get(q.id, 'dir'), l = this.lists.get(fh);
  if (!l || !at) { l = [['.', 'dir'], ['..', 'dir']].concat(await this.list(dir)); this.lists.set(fh, l); }
  var pick = [], used = 0, self = this;
  for (; at < l.length; at++) { var name = enc.encode(l[at][0]), n = (plus ? 128 : 0) + ((24 + name.length + 7) & ~7); if (used + n > room) { break; } pick.push({ e: l[at], name: name, off: at + 1, at: used }); used += n; }
  if (plus) {
    var turn = 0, one = async function () {
      while (turn < pick.length) {
        var p = pick[turn++]; if (p.off <= 2) { continue; }
        try {
          var c = self.kid(dir, p.e[0]), f = p.e[1] === 'file' && !(c && c.pieces) ? await p.e[2].getFile() : null;
          c = self.adopt(dir, p.e[0], p.e[1]); if (!c.pieces) { c.handle = p.e[2]; if (f) { c.file = f; c.seen = Date.now(); } } p.node = c;
        } catch (e) { /* only its name */ }
      }
    };
    await Promise.all(Array.from({ length: 32 }, one));
  }
  var out = new Uint8Array(used), o = new DataView(out.buffer);
  pick.forEach(function (p) {
    var a = p.at; if (plus) { if (p.node) { self.putEntry(o, a, p.node); } a += 128; }
    o.setBigUint64(a, p.node ? BigInt(p.node.id) : 0xffffffffn, true); o.setBigUint64(a + 8, BigInt(p.off), true); o.setUint32(a + 16, p.name.length, true); o.setUint32(a + 20, p.e[1] === 'dir' ? 4 : 8, true); out.set(p.name, a + 24);
  });
  return out;
};
S.opened = function (n) { if (!n.opens++) { n.saves = 0; } var o = new Uint8Array(16), v = new DataView(o.buffer), now = n.file && !n.pieces ? n.file.size + ':' + n.file.lastModified : '';
  v.setBigUint64(0, BigInt(this.nextFh++), true); if (now && now === n.known) { v.setUint32(8, 2, true); } n.known = now; return o;   // KEEP_CACHE: what the guest has of it is still right
};
function setOf(ms, n) { return { mtime: ms, of: n.file ? n.file.lastModified : 0 }; }

var OPS = {
  26: async function (q) {                    // INIT
    var v = q.v, o = new Uint8Array(64), r = new DataView(o.buffer), can = v.getUint32(52, true), want = 1 | 8 | 32 | 4096 | 8192 | 16384 | 32768 | 1 << 18 | 1 << 22;
    r.setUint32(0, 7, true); r.setUint32(4, Math.min(38, v.getUint32(44, true)), true); r.setUint32(8, 8 << 20, true); r.setUint32(12, (can & want) >>> 0, true);
    r.setUint16(16, 24, true); r.setUint16(18, 20, true); r.setUint32(20, MAX_IO, true); r.setUint32(24, 1000000, true); r.setUint16(28, MAX_IO / 4096, true);
    this.tell('mounted'); return o;
  },
  1: async function (q) { var n = await this.find(this.get(q.id, 'dir'), this.names(q, 40)[0]); if (n) { return this.entry(n); } var o = new Uint8Array(128); new DataView(o.buffer).setBigUint64(16, 1n, true); return o; },
  3: async function (q) { return this.attr(this.get(q.id)); },
  4: async function (q) {                     // SETATTR
    var n = this.get(q.id), v = q.v, valid = v.getUint32(40, true), self = this;
    await this.writable();
    return this.lock(n, async function () {
      if (valid & 8) { if (n.kind === 'dir') { throw fail(E.ISDIR); } await self.truncate(n, Number(v.getBigUint64(56, true))); if (!n.opens) { await self.save(n); } }
      if (valid & 1) { n.mode = v.getUint32(108, true) & 0o7777; } if (valid & 2) { n.uid = v.getUint32(116, true); } if (valid & 4) { n.gid = v.getUint32(120, true); }
      if (valid & 32) { var ms = valid & 256 ? Date.now() : Number(v.getBigInt64(80, true)) * 1000 + Math.floor(v.getUint32(100, true) / 1000000); if (n.kind === 'dir') { n.mtime = ms; } else { if (!n.pieces && !n.lone) { await self.fresh(n); } n.set = setOf(ms, n); } }
      return self.attr(n);
    });
  },
  5: async function () { throw fail(E.INVAL); }, 6: async function () { throw fail(E.PERM); }, 13: async function () { throw fail(E.PERM); },   // READLINK, SYMLINK, LINK
  8: async function (q) { var m = q.v.getUint32(40, true); if ((m & 0o170000) !== 0o100000 && m & 0o170000) { throw fail(E.PERM); } return this.entry(await this.make(this.get(q.id, 'dir'), this.names(q, 56)[0], 'file')); },
  9: async function (q) { return this.entry(await this.make(this.get(q.id, 'dir'), this.names(q, 48)[0], 'dir')); },
  10: async function (q) { await this.remove(this.get(q.id, 'dir'), this.names(q, 40)[0], 'file'); },
  11: async function (q) { await this.remove(this.get(q.id, 'dir'), this.names(q, 40)[0], 'dir'); },
  12: async function (q) { var n = this.names(q, 48); await this.rename(this.get(q.id, 'dir'), n[0], this.get(Number(q.v.getBigUint64(40, true)), 'dir'), n[1], 0); },
  45: async function (q) { var n = this.names(q, 56); await this.rename(this.get(q.id, 'dir'), n[0], this.get(Number(q.v.getBigUint64(40, true)), 'dir'), n[1], q.v.getUint32(48, true)); },
  14: async function (q) {                    // OPEN
    var n = this.get(q.id, 'file'), fl = q.v.getUint32(40, true), self = this;
    if (fl & 3) { await this.writable(); }
    if (!n.pieces && !n.lone) { await this.fresh(n, 0); }
    if (fl & 0o1000) { await this.lock(n, function () { return self.truncate(n, 0); }); }
    return this.opened(n);
  },
  35: async function (q) { var n = await this.make(this.get(q.id, 'dir'), this.names(q, 56)[0], 'file'), o = this.entry(n, 16); o.set(this.opened(n), 128); return o; },
  15: async function (q) {                    // READ
    var n = this.get(q.id, 'file'), at = Number(q.v.getBigUint64(48, true)), len = q.v.getUint32(56, true), self = this;
    if (n.lone && !n.pieces) { throw fail(E.STALE); }
    return n.pieces ? this.lock(n, function () { return self.read(n, at, len); }) : this.read(n, at, len);
  },
  16: async function (q) {                    // WRITE
    var n = this.get(q.id, 'file'), v = q.v, at = Number(v.getBigUint64(48, true)), len = v.getUint32(56, true), self = this;
    await this.lock(n, function () { return self.write(n, at, q.b.subarray(80, 80 + len)); });
    var o = new Uint8Array(8); new DataView(o.buffer).setUint32(0, len, true); return o;
  },
  17: async function () { var o = new Uint8Array(80), v = new DataView(o.buffer); [0, 1, 2].forEach(function (i) { v.setBigUint64(i * 8, BigInt(i ? 1 << 27 : 1 << 28), true); }); v.setBigUint64(24, 1000000n, true); v.setBigUint64(32, 1000000n, true); v.setUint32(40, 4096, true); v.setUint32(44, 255, true); v.setUint32(48, 4096, true); return o; },
  18: async function (q) {                    // RELEASE: the last one of this open file
    var n = this.nodes.get(q.id), self = this; if (!n) { return; }
    n.opens = Math.max(0, n.opens - 1);
    if (n.opens) { return; }
    if (n.lone) { this.forgetPieces(n); if (!n.looks) { this.drop(n); } } else if (n.pieces && !n.failedAt) { this.lock(n, function () { return self.save(n); }).catch(function () { /* told */ }); }
  },
  // FLUSH: a descriptor is closed. While others of the same open file remain (children of a shell), not at each of them
  25: async function (q) { var n = this.get(q.id), self = this; if (n.pieces && !n.lone && !(n.saves && Date.now() - n.savedAt < Math.max(300, n.cost * 10))) { await this.lock(n, function () { return self.save(n); }); } },
  20: async function (q) { var n = this.get(q.id), self = this; if (n.pieces && !n.lone) { await this.lock(n, function () { return self.save(n); }); } },
  27: async function (q) { var n = this.get(q.id, 'dir'); await this.dirHandle(n); var o = new Uint8Array(16); new DataView(o.buffer).setBigUint64(0, BigInt(this.nextFh++), true); return o; },
  28: async function (q) { return this.readdir(q, false); }, 44: async function (q) { return this.readdir(q, true); },
  29: async function (q) { this.lists.delete(Number(q.v.getBigUint64(40, true))); }, 30: async function () {}, 38: async function () {}
};

// ---- the page
var ready = Store.open();
setInterval(function () { Object.keys(sessions).forEach(function (k) { sessions[k].saveSoon(); }); }, 1000);
onmessage = async function (ev) {
  var m = ev.data, s = m.key && sessions[m.key], r = {};
  if (m.frames) { for (var i = 0; i < m.frames.length; i++) { Net.input(m.frames[i]); } Net.send(); return; }
  if (m.op === 'gpu') { Gpu.start(m.port); return; }
  if (m.op === 'cuda') { Cuda.answer(m.c, m.b); return; }
  try {
    await ready;
    if (m.op === 'attach') { if (s) { await s.attach(m.handle); } else { throw new Error('not mounted'); } }
    else if (m.op === 'refuse') { if (s) { s.refuse(E.IO); } }
    else if (m.op === 'unmount') { if (s && s.conn) { s.conn.write(5, []); Net.send(); } else { throw new Error('the guest is not connected'); } }
    else if (m.op === 'sync') { r.bad = []; for (var k in sessions) { (await sessions[k].saveAll()).forEach(function (p) { r.bad.push(sessions[k].spec.at + p); }); } }
    else if (m.op === 'pause') { r.bad = []; r.lost = []; for (var j in sessions) { var x = await sessions[j].pause(); x.bad.forEach(function (p) { r.bad.push(sessions[j].spec.at + p); }); if (x.kept === false) { r.lost.push(sessions[j].spec.at); } } }
    else if (m.op === 'resume') { for (var l in sessions) { if (sessions[l].root || sessions[l].broken) { sessions[l].go(); } } }
    else if (m.op === 'close') { await Store.close(); }
    else if (m.op === 'list') { r.list = Object.keys(sessions).map(function (k) { var s = sessions[k]; return { key: k, connected: !!s.conn, broken: !!s.broken, waits: s.hold, unsaved: Array.from(s.dirty).filter(function (n) { return !n.lone; }).map(function (n) { return s.pathOf(n); }), nocase: s.nocase }; }); }
  } catch (e) { r.error = String((e && e.message) || e); r.name = e && e.name; }
  postMessage({ re: m.n, r: r });
};
