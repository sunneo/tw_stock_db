'use strict';
/* ddraw 整批繪圖的錄製器（預設不存在）。用 node -r 預載本檔並設 RASTER_REC=<資料夾> 才會掛上 globalThis.__faRasterRec；
 * raster_host.js 在每次繪圖前後呼叫它。
 *   RASTER_REC_EVERY／RASTER_REC_LEN：每隔幾秒錄幾秒（預設 10／1）；RASTER_REC_DENSE="起-迄:EVERY:LEN,…" 指定時段改密度
 *   RASTER_REC_MAX_MB：檔案上限（預設 1500）
 * 檔案 draws.bin：一連串紀錄 [u32 JSON 長度][JSON][JSON.z 個位元組（deflate）]。格式見 replay_core.js。 */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { MAGIC, BATCH_MAGIC, fnv32 } = require('./format.js');

function texHash(buf) {   // 貼圖內容鍵：fnv32 + djb2（字組計），worker 裡沒有 crypto.createHash
  let h = 5381 | 0; const n = buf.length >>> 2;
  if (buf.byteOffset & 3) { for (let i = 0; i < n; i++) h = Math.imul(h, 33) ^ buf.readUInt32LE(i * 4); }
  else { const w = new Uint32Array(buf.buffer, buf.byteOffset, n); for (let i = 0; i < n; i++) h = Math.imul(h, 33) ^ w[i]; }
  h = (Math.imul(h, 33) ^ buf.length) | 0;
  return (fnv32(buf) >>> 0).toString(16).padStart(8, '0') + (h >>> 0).toString(16).padStart(8, '0');
}
function createRecorder(dir, env) {
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(path.join(dir, 'draws.bin'), 'w');
  return createCore(env, (head, payload) => {
    let z = null;
    if (payload) { z = zlib.deflateSync(payload, { level: 1 }); head.z = z.length; head.n = payload.length; }
    const j = Buffer.from(JSON.stringify(head)), l = Buffer.alloc(4); l.writeUInt32LE(j.length);
    fs.writeSync(fd, l); fs.writeSync(fd, j); if (z) fs.writeSync(fd, z);
    return 4 + j.length + (z ? z.length : 0);
  }, () => fs.closeSync(fd));
}
/* 記憶體 sink（wsnap_dev 用）：payload 不壓縮（head.n 原長，replay_core 直接讀），
 * 累積到 8MB 就 onChunk(Uint8Array) 交出去，worker 不必整段留著。close() 沖掉尾巴。 */
function createMemoryRecorder(env, onChunk) {
  let chunks = [], buffered = 0;
  const flush = () => { if (!chunks.length) return; const out = Buffer.concat(chunks); chunks = []; buffered = 0; if (onChunk) onChunk(Uint8Array.from(out)); };
  const rec = createCore(env, (head, payload) => {
    if (payload) head.n = payload.length;
    const j = Buffer.from(JSON.stringify(head)), l = Buffer.alloc(4); l.writeUInt32LE(j.length);
    chunks.push(l, j); let n = 4 + j.length;
    if (payload) { chunks.push(Buffer.from(payload)); n += payload.length; }   // payload 可能是客體記憶體的 view，必須複製
    buffered += n; if (buffered >= 8388608) flush();
    return n;
  }, flush);
  rec.flush = flush;
  return rec;
}
function createCore(env, sink, closeFn) {
  const every = +(env.RASTER_REC_EVERY || 10), len = +(env.RASTER_REC_LEN || 1), maxBytes = +(env.RASTER_REC_MAX_MB || 1500) * 1048576;
  const dense = String(env.RASTER_REC_DENSE || '').split(',').filter(Boolean).map((s) => { const [r, e, l] = s.split(':'); const [a, b] = r.split('-'); return { a: +a, b: +b, every: +e, len: +l }; });
  const t0 = Date.now();
  let bytes = 0, burst = -1, cur = null, curCmd = null, shadows = new Map(), blobs = new Set(), draws = 0, cmds = 0, frames = 0;

  function emit(head, payload) { bytes += sink(head, payload); }
  function burstOf(t) {
    let e = every, l = len, o = 0;
    for (const d of dense) if (t >= d.a && t < d.b) { e = d.every; l = d.len; o = d.a; }
    const k = Math.floor((t - o) / e); return (t - o) - k * e < l ? o * 100000 + k : -1;
  }
  function gate() {   // 回傳 t（秒）或 -1（不在錄製時段／超上限）；新 burst 重置影子
    const t = (Date.now() - t0) / 1000, b = burstOf(t);
    if (b < 0 || bytes > maxBytes) return -1;
    if (b !== burst) { burst = b; shadows = new Map(); emit({ k: 'burst', t: +t.toFixed(2), b }); }
    return t;
  }
  // 與上次繪圖後的影子比對，把客體在兩次繪圖之間寫過的列段記下來（含 Clear、Blt、Lock、客體自己畫的三角形）
  function sync(kind, addr, mem, rowBytes, rows) {
    const key = kind + addr, size = rowBytes * rows;
    let s = shadows.get(key);
    if (!s || s.rowBytes !== rowBytes || s.data.length < size) {
      s = { rowBytes, data: Buffer.from(mem.slice(addr, addr + size)) }; shadows.set(key, s);
      emit({ k: kind, id: addr, row: rowBytes, y: 0, rows, full: 1 }, s.data); return s;
    }
    const now = Buffer.from(mem.buffer, mem.byteOffset + addr, size);
    if (now.equals(s.data.subarray(0, size))) return s;
    let y = 0;
    const same = (r) => now.compare(s.data, r * rowBytes, (r + 1) * rowBytes, r * rowBytes, (r + 1) * rowBytes) === 0;
    while (y < rows) {
      if (same(y)) { y++; continue; }
      let e = y + 1; while (e < rows && !same(e)) e++;
      const part = now.subarray(y * rowBytes, e * rowBytes);
      emit({ k: kind, id: addr, row: rowBytes, y, rows: e - y }, part); part.copy(s.data, y * rowBytes); y = e;
    }
    return s;
  }

  return {
    before(op, buffer, base, ptr) {
      cur = null;
      if (op !== MAGIC && op !== BATCH_MAGIC) return;
      const t = gate(); if (t < 0) return;
      const mem = new Uint8Array(buffer, base), dv = new DataView(buffer, base);
      const words = 77, p = [];   // 72/73 texver、75 iw magic、76 texflags：截斷會讓重播走慢路徑（影子比對）
      for (let i = 0; i < words; i++) p.push(dv.getUint32(ptr + i * 4, true));
      const fb = p[0], pitch = p[1] | 0, zp = p[3], sw = p[42], tex = p[6], tpitch = p[7] | 0, kind = p[8], th = p[10];
      let h;
      if (op === BATCH_MAGIC) h = p[57]; else h = Math.max(p[23] | 0, 0);
      const prev = shadows.get('fb' + fb); if (prev) h = Math.max(h, prev.data.length / prev.rowBytes);
      if (!(h > 0) || !(pitch > 0)) return;
      const c = { op, mem, buffer, base, p, t: +t.toFixed(3), fb, pitch, h, zp, sw };
      c.sfb = sync('fb', fb, mem, pitch, h);
      if (zp) c.sz = sync('z', zp, mem, sw * 4, h);
      if (kind && tex && tpitch > 0) {
        const data = Buffer.from(mem.buffer, mem.byteOffset + tex, tpitch * th);
        c.tex = texHash(data);
        if (!blobs.has(c.tex)) { blobs.add(c.tex); emit({ k: 'tex', h: c.tex }, data); }
      }
      if (op === BATCH_MAGIC) {
        const vp = p[46], st = p[47], nv = p[48], ip = p[49], n = p[50], tl = p[55];
        let nmax = n;
        if (ip) { nmax = 0; for (let i = 0; i < n; i++) { const k = dv.getUint16(ip + i * 2, true); if (k >= nmax) nmax = k + 1; } }
        const parts = [Buffer.from(mem.slice(vp, vp + st * nmax))];
        if (ip) parts.push(Buffer.from(mem.slice(ip, ip + n * 2)));
        if (!tl) for (const m of [p[69], p[70], p[71]]) parts.push(Buffer.from(mem.slice(m, m + 64)));
        c.vb = st * nmax; c.ib = ip ? n * 2 : 0; c.nv = nv; c.payload = Buffer.concat(parts);
      }
      cur = c;
    },
    after(n) {
      const c = cur; cur = null;
      if (!c) return;
      const head = { k: 'draw', op: c.op, t: c.t, p: c.p, h: c.h, px: n >>> 0 };
      if (c.tex) head.tex = c.tex;
      if (c.op === BATCH_MAGIC) { head.vb = c.vb; head.ib = c.ib; }
      // 宿主畫完的結果：雜湊（供重播比對）並更新影子
      const fbNow = Buffer.from(c.buffer, c.base + c.fb, c.pitch * c.h); fbNow.copy(c.sfb.data);
      head.fbh = fnv32(fbNow);
      if (c.zp) { const zNow = Buffer.from(c.buffer, c.base + c.zp, c.sw * 4 * c.h); zNow.copy(c.sz.data); head.zh = fnv32(zNow); }
      emit(head, c.payload); draws++;
    },
    /* 2D/呈現指令（ring kind2/3 與直接敲門共用）：參數原樣 18 字組，種類由 op 魔數分。
     * blit/clear 先 sync 來源/目的表面（客體寫入），做完刪目的影子（GPU 結果不在客體記憶體，
     * 下一筆 draw 的 sync 會整張重錄）；present 另外發 frame 切分。 */
    beforeCommand(op, buffer, base, ptr) {
      curCmd = null;
      const t = gate(); if (t < 0) return;
      const mem = new Uint8Array(buffer, base), dv = new DataView(buffer, base), p = [];
      for (let i = 0; i < 18; i++) p.push(dv.getUint32(ptr + i * 4, true));
      const kind = op === 0x58415253 ? 'blit' : op === 0x43415253 ? 'clear' : op === 0x50415253 ? 'present' : 'cmd';
      if (kind === 'blit') {
        if (p[0] && (p[3] | 0) > 0 && (p[2] | 0) > 0) sync('fb', p[0], mem, p[3] | 0, p[2] | 0);
        if (p[4] && (p[7] | 0) > 0 && (p[6] | 0) > 0) sync('fb', p[4], mem, p[7] | 0, p[6] | 0);
      } else if (kind === 'clear' && p[1] && (p[4] | 0) > 0 && (p[3] | 0) > 0) {
        sync(p[0] === 1 ? 'fb' : 'z', p[1], mem, p[4] | 0, p[3] | 0);
      } else if (kind === 'present' && p[0] && (p[3] | 0) > 0 && (p[2] | 0) > 0) {
        sync('fb', p[0], mem, p[3] | 0, p[2] | 0);
      }
      curCmd = { kind, op, t: +t.toFixed(3), p };
    },
    afterCommand(r) {
      const c = curCmd; curCmd = null;
      if (!c) return;
      emit({ k: c.kind, op: c.op, t: c.t, p: c.p, r: r | 0 }); cmds++;
      if (c.kind === 'blit') shadows.delete('fb' + c.p[4]);
      else if (c.kind === 'clear') shadows.delete((c.p[0] === 1 ? 'fb' : 'z') + c.p[1]);
      else if (c.kind === 'present') { emit({ k: 'frame', i: frames, t: c.t }); frames++; }
    },
    stats: () => ({ draws, cmds, frames, bytes, textures: blobs.size }),
    close: closeFn,
  };
}

if (process.env.RASTER_REC) globalThis.__faRasterRec = createRecorder(process.env.RASTER_REC, process.env);
module.exports = { createRecorder, createMemoryRecorder };
