'use strict';
/* 讀 recorder.js 的 draws.bin，在一塊自己的記憶體上重建客體的畫面／深度／貼圖／頂點（node 與 Electron 畫面端共用）。 */
const fs = require('fs'), zlib = require('zlib');
const { MAGIC, BATCH_MAGIC, fnv32 } = require('./format.js');

/** 逐筆讀檔（不整檔載入）。回傳 {head, data}；檔尾被截斷（模擬被中止）就停。 */
function* records(file) {
  const fd = fs.openSync(file, 'r'), l = Buffer.alloc(4);
  try {
    let pos = 0;
    const read = (buf) => { const n = fs.readSync(fd, buf, 0, buf.length, pos); pos += n; return n === buf.length; };
    for (;;) {
      if (!read(l)) return;
      const j = Buffer.alloc(l.readUInt32LE(0)); if (!read(j)) return;
      const head = JSON.parse(j);
      let data = null;
      if (head.z) { const z = Buffer.alloc(head.z); if (!read(z)) return; data = zlib.inflateSync(z); }
      else if (head.n) { data = Buffer.alloc(head.n); if (!read(data)) return; }   // 記憶體 sink 的未壓縮 payload
      yield { head, data };
    }
  } finally { fs.closeSync(fd); }
}

const SCRATCH = 64 * 1024, SCRATCH_SIZE = 24 << 20, MAX_ROWS = 1200;

class Space {
  constructor(mb = 256) {
    this.memory = new WebAssembly.Memory({ initial: mb * 16, maximum: mb * 16 });
    this.buffer = this.memory.buffer; this.u8 = Buffer.from(this.buffer);
    this.dv = new DataView(this.buffer);
    this.surf = new Map(); this.tex = new Map(); this.next = SCRATCH + SCRATCH_SIZE;
  }
  alloc(size) { const a = this.next; this.next = (a + size + 63) & ~63; if (this.next > this.buffer.byteLength) throw new Error('重播記憶體不夠'); return a; }
  surface(kind, id, row) {
    const key = kind + id + '/' + row;
    let s = this.surf.get(key);
    if (!s) { s = { addr: this.alloc(row * MAX_ROWS), row }; this.surf.set(key, s); }
    return s;
  }
  /** 套用非繪圖紀錄；回傳被寫的表面（給需要上傳的後端）。 */
  apply(head, data) {
    if (head.k === 'fb' || head.k === 'z') { const s = this.surface(head.k, head.id, head.row); data.copy(this.u8, s.addr + head.y * head.row); return s; }
    if (head.k === 'tex') { const a = this.alloc(data.length); data.copy(this.u8, a); this.tex.set(head.h, a); }
    return null;
  }
  /** 把一筆繪圖放進暫存區並改寫指標，回傳 {ptr, fb, z, tex}（位址都在本空間內）。 */
  place(head, data) {
    const p = head.p.slice(), batch = head.op === BATCH_MAGIC;
    const fb = this.surface('fb', p[0], p[1]); p[0] = fb.addr;
    let z = null; if (p[3]) { z = this.surface('z', p[3], p[42] * 4); p[3] = z.addr; }
    let tex = 0; if (head.tex) { tex = this.tex.get(head.tex); if (tex === undefined) throw new Error('缺貼圖 ' + head.tex); p[6] = tex; }
    const words = Math.min(p.length, 77), ptr = SCRATCH;   // 舊檔 72/46 字組照讀，新檔帶 texver/texflags
    if (batch) {
      let o = SCRATCH + 1024, off = 0;
      const put = (len) => { const a = o; data.copy(this.u8, a, off, off + len); off += len; o = (a + len + 15) & ~15; return a; };
      p[46] = put(head.vb); p[49] = head.ib ? put(head.ib) : 0;
      if (!p[55]) { p[69] = put(64); p[70] = put(64); p[71] = put(64); }
      if (o > SCRATCH + SCRATCH_SIZE) throw new Error('暫存區不夠');
    }
    for (let i = 0; i < words; i++) this.dv.setUint32(ptr + i * 4, p[i], true);
    return { ptr, fb, z, tex, p, batch };
  }
  hash(s, rows) { return fnv32(this.u8.subarray(s.addr, s.addr + s.row * rows)); }
}

module.exports = { records, Space, MAGIC, BATCH_MAGIC };
