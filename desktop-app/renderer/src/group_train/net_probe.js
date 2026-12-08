'use strict';
// G0 量測：兩台機器之間的往返延遲，以及單向／雙向頻寬。純 node、零相依。
//
// 用法（兩台各一個行程，兩邊 --token 必須相同）：
//   node net_probe.js serve   --port 7788 [--host 127.0.0.1] --token <字串> [--once]
//   node net_probe.js connect <主機> --port 7788 --token <字串> [--pings 300] [--mb 64] [--reps 3] [--json out.json]
//
// 安全：serve 預設只綁 127.0.0.1；要跨機必須明確給 --host（例如 --host 0.0.0.0）。
//       token 不符或沒給就立刻斷線，不回任何資料。
//
// 協定：每個訊息 = 1 位元組型別 + 4 位元組長度（大端序）+ 內容（二進位）。
//       PING/PONG 量延遲；START 之後雙方各送 DATA 區塊（每塊 64 KB），送完送 BULK_END；
//       收到對方的 BULK_END 才算這個階段結束，接著 server 回 RESULT（它自己收到與送出的位元組數與耗時）。
//
// 注意：同一台機器上（loopback）量到的數字只代表行程與協定開銷，不代表網路。

const net = require('net');
const crypto = require('crypto');
const fs = require('fs');

const T_HELLO = 1, T_HELLO_OK = 2, T_REJECT = 3, T_PING = 4, T_PONG = 5;
const T_START = 6, T_DATA = 7, T_BULK_END = 8, T_RESULT = 9;
const HDR = 5;
const CHUNK = 64 * 1024;
const MIB = 1024 * 1024;
const FILL = Buffer.alloc(CHUNK, 0x5a);
const EMPTY = Buffer.alloc(0);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

function hrMs(t0) { return Number(process.hrtime.bigint() - t0) / 1e6; }

function sha(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest(); }
function tokenOk(got, expected) {
  // 先雜湊再比對，固定長度，避免長度與時序側信道
  return crypto.timingSafeEqual(sha(got), sha(expected));
}

// 位元組流解析器：DATA 的內容不緩存（只計長度），其他訊息完整緩存（都很小）
class Parser {
  constructor(cb) {
    this.cb = cb; this.hdr = Buffer.alloc(HDR); this.hn = 0;
    this.type = 0; this.len = 0; this.left = 0; this.pos = 0; this.acc = null;
  }
  push(chunk) {
    let i = 0;
    while (i < chunk.length) {
      if (this.hn < HDR) {
        const take = Math.min(HDR - this.hn, chunk.length - i);
        chunk.copy(this.hdr, this.hn, i, i + take);
        this.hn += take; i += take;
        if (this.hn === HDR) {
          this.type = this.hdr[0];
          this.len = this.hdr.readUInt32BE(1);
          this.left = this.len; this.pos = 0;
          this.acc = this.type === T_DATA ? null : Buffer.alloc(this.len);
          if (this.left === 0) this._done();
        }
      } else {
        const take = Math.min(this.left, chunk.length - i);
        if (this.acc) chunk.copy(this.acc, this.pos, i, i + take);
        this.pos += take; this.left -= take; i += take;
        if (this.left === 0) this._done();
      }
    }
  }
  _done() {
    const type = this.type, payload = this.acc || EMPTY, len = this.len;
    this.hn = 0; this.acc = null;
    this.cb(type, payload, len);
  }
}

function encodeFrame(type, payload) {
  const p = payload || EMPTY;
  const h = Buffer.alloc(HDR);
  h[0] = type; h.writeUInt32BE(p.length, 1);
  return p.length ? Buffer.concat([h, p]) : h;
}

// 連線包裝：非同步讀下一個訊息、帶背壓的送出
class Conn {
  constructor(sock) {
    this.sock = sock; this.frames = []; this.waiters = []; this.closed = null; this.paused = false;
    this.parser = new Parser((type, payload, len) => {
      const f = { type, payload, len };
      if (this.waiters.length) { this.waiters.shift().resolve(f); return; }
      this.frames.push(f);
      if (this.frames.length >= 256 && !this.paused) { this.paused = true; sock.pause(); }
    });
    sock.on('data', (c) => this.parser.push(c));
    sock.on('error', (e) => this._fail(e));
    sock.on('close', () => this._fail(new Error('連線已關閉')));
  }
  _fail(e) {
    if (this.closed) return;
    this.closed = e;
    for (const w of this.waiters.splice(0)) w.reject(e);
  }
  next() {
    if (this.frames.length) {
      const f = this.frames.shift();
      if (this.paused && this.frames.length < 64) { this.paused = false; this.sock.resume(); }
      return Promise.resolve(f);
    }
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }
  async send(type, payload) {
    const buf = encodeFrame(type, payload);
    if (!this.sock.write(buf)) {
      await new Promise((r) => {
        const done = () => { this.sock.removeListener('drain', done); this.sock.removeListener('close', done); r(); };
        this.sock.once('drain', done); this.sock.once('close', done);
      });
    }
  }
}

// 一個批次階段（client 與 server 共用）：同時送與收，雙方都會送 BULK_END
async function bulkExchange(c, mode, bytes, role) {
  const sendBytes = (role === 'client' ? mode !== 'down' : mode !== 'up') ? bytes : 0;
  const t0 = process.hrtime.bigint();
  const sendP = (async () => {
    let left = sendBytes;
    while (left > 0) {
      const n = Math.min(CHUNK, left);
      await c.send(T_DATA, n === CHUNK ? FILL : FILL.subarray(0, n));
      left -= n;
    }
    await c.send(T_BULK_END);
    return sendBytes;
  })();
  const recvP = (async () => {
    let got = 0;
    for (;;) {
      const f = await c.next();
      if (f.type === T_DATA) got += f.len;
      else if (f.type === T_BULK_END) return got;
      else throw new Error('協定錯誤：批次階段收到非預期的訊息型別 ' + f.type);
    }
  })();
  const [sent, recv] = await Promise.all([sendP, recvP]);
  return { sent, recv, ms: hrMs(t0) };
}

// ---- server ----
function serve(opts) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((sock) => handleConn(sock, opts, server));
    server.on('error', reject);
    server.listen(opts.port, opts.host || '127.0.0.1', () => resolve(server));
  });
}

async function handleConn(sock, opts, server) {
  const log = opts.log || ((s) => console.log(s));
  const who = sock.remoteAddress + ':' + sock.remotePort;
  const c = new Conn(sock);
  sock.setNoDelay(true);
  let authed = false;
  try {
    const hello = await c.next();
    if (hello.type !== T_HELLO || !tokenOk(hello.payload, opts.token)) {
      log('[serve] 拒絕 ' + who + '：token 不符或未提供，已斷線');
      sock.end(encodeFrame(T_REJECT));
      return;
    }
    authed = true;
    await c.send(T_HELLO_OK);
    log('[serve] 已連線 ' + who);
    for (;;) {
      const f = await c.next();
      if (f.type === T_PING) await c.send(T_PONG, f.payload);
      else if (f.type === T_START) {
        const req = JSON.parse(f.payload.toString('utf8'));
        if (!['up', 'down', 'both'].includes(req.mode) || !(req.bytes >= 0 && req.bytes <= 1 << 30)) {
          throw new Error('START 參數不合法');
        }
        const r = await bulkExchange(c, req.mode, req.bytes, 'server');
        await c.send(T_RESULT, Buffer.from(JSON.stringify({ sent: r.sent, recv: r.recv, ms: r.ms })));
      } else throw new Error('協定錯誤：未知訊息 ' + f.type);
    }
  } catch (e) {
    log('[serve] ' + who + ' 結束：' + e.message);
  } finally {
    sock.destroy();
    // --once：只有通過 token 的完整session 結束後才關閉監聽（錯誤 token 的探測不算）
    if (authed && opts.once && server) server.close();
  }
}

// ---- client ----
function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}
function median(arr) { return percentile([...arr].sort((a, b) => a - b), 50); }

async function connect(host, opts) {
  const sock = net.connect({ host, port: opts.port });
  sock.setNoDelay(true);
  await new Promise((resolve, reject) => {
    const to = setTimeout(() => { sock.destroy(); reject(new Error('連線逾時（10 秒）')); }, 10000);
    sock.once('connect', () => { clearTimeout(to); resolve(); });
    sock.once('error', (e) => { clearTimeout(to); reject(e); });
  });
  const c = new Conn(sock);
  await c.send(T_HELLO, Buffer.from(String(opts.token), 'utf8'));
  const ack = await c.next();
  if (ack.type !== T_HELLO_OK) { sock.destroy(); throw new Error('連線被拒絕：token 不符或伺服器未接受'); }
  return { sock, c };
}

async function measure(host, opts) {
  const pings = opts.pings || 300, warm = 20, mb = opts.mb || 64, reps = opts.reps || 3;
  const { sock, c } = await connect(host, opts);
  const out = { host, port: opts.port, pings, mb, reps, loopback: LOOPBACK.has(host) };
  try {
    // 延遲：小封包（64 bytes）往返，前 20 次預熱不計
    const lat = [];
    const payload = Buffer.alloc(64, 0x11);
    for (let i = 0; i < pings + warm; i++) {
      payload.writeUInt32BE(i, 0);
      const t0 = process.hrtime.bigint();
      await c.send(T_PING, payload);
      const f = await c.next();
      if (f.type !== T_PONG) throw new Error('預期 PONG');
      if (i >= warm) lat.push(hrMs(t0));
    }
    const sorted = [...lat].sort((a, b) => a - b);
    out.latency = { n: lat.length, median_ms: percentile(sorted, 50), p95_ms: percentile(sorted, 95), min_ms: sorted[0], max_ms: sorted[sorted.length - 1] };

    // 頻寬：三種模式各跑 reps 次，每次 mb MiB
    out.bw = {};
    for (const mode of ['up', 'down', 'both']) {
      const runs = [];
      for (let r = 0; r < reps; r++) {
        const bytes = mb * MIB;
        const t0 = process.hrtime.bigint();
        await c.send(T_START, Buffer.from(JSON.stringify({ mode, bytes }), 'utf8'));
        const mine = await bulkExchange(c, mode, bytes, 'client');
        const res = await c.next();
        if (res.type !== T_RESULT) throw new Error('預期 RESULT');
        const server = JSON.parse(res.payload.toString('utf8'));
        const ms = hrMs(t0);
        // 位元組數必須對得上，否則量測無效
        const expectSent = mode !== 'down' ? bytes : 0, expectRecv = mode !== 'up' ? bytes : 0;
        if (mine.sent !== expectSent || server.recv !== expectSent || mine.recv !== expectRecv || server.sent !== expectRecv) {
          throw new Error('位元組數不符（' + mode + '）：送 ' + mine.sent + ' 收 ' + mine.recv + '，server 收 ' + server.recv + ' 送 ' + server.sent);
        }
        runs.push({ ms, sentMB: mine.sent / MIB, recvMB: mine.recv / MIB });
      }
      const ms = median(runs.map((x) => x.ms));
      const sec = ms / 1000;
      const sendMB = runs[0].sentMB, recvMB = runs[0].recvMB;
      out.bw[mode] = {
        runs_ms: runs.map((x) => +x.ms.toFixed(1)),
        median_ms: +ms.toFixed(1),
        // 量測方向：client 送出量（up）與 client 收到量（down）；both 為合計
        sent_MBps: +(sendMB / sec).toFixed(2),
        recv_MBps: +(recvMB / sec).toFixed(2),
        total_MBps: +((sendMB + recvMB) / sec).toFixed(2),
        total_Mbps: +(((sendMB + recvMB) * 8) / sec).toFixed(1),
      };
    }
  } finally {
    sock.destroy();
  }
  return out;
}

function formatReport(r) {
  const L = [];
  L.push('== net_probe 結果 ==');
  L.push('對象: ' + r.host + ':' + r.port + (r.loopback ? '   [loopback：同一台機器，不代表網路]' : '   [跨機]'));
  L.push('延遲（64 bytes 往返，n=' + r.latency.n + '）: 中位數 ' + r.latency.median_ms.toFixed(3) + ' ms，p95 ' + r.latency.p95_ms.toFixed(3) + ' ms，min ' + r.latency.min_ms.toFixed(3) + '，max ' + r.latency.max_ms.toFixed(3));
  L.push('頻寬（每種 ' + r.reps + ' 次，每次 ' + r.mb + ' MiB，取中位數時間）:');
  const b = r.bw;
  L.push('  上傳 client→server : ' + b.up.total_MBps + ' MB/s (' + b.up.total_Mbps + ' Mbit/s)  耗時 ' + b.up.median_ms + ' ms');
  L.push('  下傳 server→client : ' + b.down.total_MBps + ' MB/s (' + b.down.total_Mbps + ' Mbit/s)  耗時 ' + b.down.median_ms + ' ms');
  L.push('  雙向同時（合計）  : ' + b.both.total_MBps + ' MB/s (' + b.both.total_Mbps + ' Mbit/s)  耗時 ' + b.both.median_ms + ' ms');
  return L.join('\n');
}

// ---- CLI ----
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k === 'once') args.once = true;
      else { args[k] = argv[++i]; }
    } else args._.push(a);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const port = parseInt(args.port, 10);
  if (!args.token) { console.error('缺少 --token（兩邊必須相同）'); process.exit(2); }
  if (!(port > 0 && port < 65536)) { console.error('缺少或不合法的 --port'); process.exit(2); }
  if (cmd === 'serve') {
    const host = args.host || '127.0.0.1';
    const server = await serve({ port, host, token: args.token, once: !!args.once });
    const a = server.address();
    console.log('[serve] 監聽 ' + a.address + ':' + a.port + (host === '127.0.0.1' ? '（只限本機）' : '（已明確指定 --host，對外可連）'));
    server.on('close', () => { console.log('[serve] 已結束'); });
  } else if (cmd === 'connect') {
    const host = args._[1];
    if (!host) { console.error('用法：node net_probe.js connect <主機> --port N --token T'); process.exit(2); }
    const r = await measure(host, { port, token: args.token, pings: parseInt(args.pings, 10) || 300, mb: parseInt(args.mb, 10) || 64, reps: parseInt(args.reps, 10) || 3 });
    console.log(formatReport(r));
    if (args.json) fs.writeFileSync(args.json, JSON.stringify(r, null, 2));
  } else {
    console.error('用法：node net_probe.js serve|connect ...');
    process.exit(2);
  }
}

module.exports = { serve, connect, measure, percentile, encodeFrame, Parser, tokenOk, formatReport, T_HELLO, T_REJECT };

if (require.main === module) {
  main().catch((e) => { console.error('錯誤：' + e.message); process.exit(1); });
}
