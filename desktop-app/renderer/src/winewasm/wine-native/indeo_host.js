'use strict';
/*
 * Indeo 3／5 影像解碼的宿主端。客體的影像驅動（tools/vidc-indeo，vidcindeo.dll）以 int 0xfa 把壓縮資料交過來，
 * 這裡用獨立的解碼器 wasm（FFmpeg 的 indeo3／indeo5，LGPL 2.1+，不在本程式內，用到才下載並驗 SHA-256）解碼並寫回 RGB。
 *
 * 隨機定位與快取：Wine 的 avifil32 往回跳時從前一個關鍵格重送壓縮資料。每個畫格以「從關鍵格起的壓縮資料雜湊鏈」識別，
 * 看過的畫格直接取快取的 RGB，不動解碼器；之後若遇到沒看過的畫格，再從關鍵格把還沒解的壓縮資料補解一次。
 */
const MAGIC = 0x44495646;            // 'FVID'
const FLAG_ADDR = 0x00f011a4;        // 宿主有這項功能時寫入 MAGIC（與 raster_host.js、glide_forward.js 的旗標同一頁）
const DEFAULT_BASE = 'https://raw.githubusercontent.com/sunneo/tw_stock_db/vendor-assets/vendor/wine-indeo/';
const ASSET = { file: 'indeo-1429e77ea2bd.wasm', size: 104897, sha256: '1429e77ea2bdbf6efd5e95065d3ff8fef9dbe583afcd5ba2df908b1faa3741d1' };
const CACHE_NAME = 'fa-wine-indeo-v1';
const FRAME_CACHE_BYTES = 48 << 20;  // 循環段 95 格 320x240x32 位元約 28 MB
const CODEC = { iv31: 3, iv32: 3, iv50: 5 };
const OP = { OPEN: 1, CLOSE: 2, DECODE: 3 };

/** 同步 SHA-256：客體開啟解碼器時整個執行緒停在這裡，不能用非同步的 crypto.subtle。 */
function sha256Hex(b) {
  const K = [], H = []; const frac = (x) => ((x - Math.floor(x)) * 4294967296) | 0;
  for (let n = 2; K.length < 64; n++) { let p = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) { if (H.length < 8) H.push(frac(Math.sqrt(n))); K.push(frac(Math.cbrt(n))); } }
  const len = b.length, m = new Uint8Array(((len + 72) >> 6) << 6); m.set(b); m[len] = 128;
  const dv = new DataView(m.buffer); dv.setUint32(m.length - 8, Math.floor(len / 536870912)); dv.setUint32(m.length - 4, (len << 3) >>> 0);
  const w = new Int32Array(64), r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < m.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getInt32(o + 4 * i);
    for (let i = 16; i < 64; i++) { const x = w[i - 15], y = w[i - 2]; w[i] = (w[i - 16] + (r(x, 7) ^ r(x, 18) ^ (x >>> 3)) + w[i - 7] + (r(y, 17) ^ r(y, 19) ^ (y >>> 10))) | 0; }
    let [a, c1, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & c1) ^ (a & c) ^ (c1 & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = c1; c1 = a; a = (t1 + t2) | 0;
    }
    [a, c1, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) | 0; });
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
const good = (b) => !!b && b.length === ASSET.size && sha256Hex(b) === ASSET.sha256;

/** 解碼器 wasm 的取得：preload() 只看本機快取（不連網路）；get() 在第一次開啟 Indeo 影片時才同步下載。 */
function createIndeoSource(opts = {}) {
  // opts.url：使用者自己編的解碼器（終端機 export WINE_INDEO_URL=網址）；LGPL 要求能換成修改過的版本，所以不比對檢查碼、也不進快取
  const custom = opts.url || '', url = custom || (opts.base || DEFAULT_BASE) + ASSET.file, ok = (b) => !!custom || good(b);
  let mod = null, failed = null; const id = custom || (opts.bytes ? sha256Hex(opts.bytes) : ASSET.sha256);
  const accept = (b) => { mod = new WebAssembly.Module(b); return mod; };
  const store = async (b) => { try { await (await caches.open(CACHE_NAME)).put(url, new Response(b)); } catch (_) { /* 沒有快取空間就每次下載 */ } };
  return {
    id,   // 即時存檔用：解碼器的狀態只能給同一份 wasm 讀回
    async preload() {
      if (opts.bytes || custom || mod) return;
      try { const hit = typeof caches !== 'undefined' && await (await caches.open(CACHE_NAME)).match(url); if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if (good(b)) accept(b); } } catch (_) { /* 讀不到快取，用到時再下載 */ }
    },
    get() {   // 失敗丟例外（訊息給使用者看）；同一次執行只試一次
      if (mod) return mod;
      if (failed) throw failed;
      try {
        let b = opts.bytes;
        if (!b) {
          if (typeof XMLHttpRequest === 'undefined') throw new Error('這個環境不能下載');
          const x = new XMLHttpRequest(); x.open('GET', url, false); x.responseType = 'arraybuffer'; x.timeout = 20000;
          try { x.send(); } catch (_) { throw new Error('連不上 ' + url); }
          if (x.status !== 200) throw new Error('HTTP ' + x.status + ' ' + url);
          b = new Uint8Array(x.response);
        }
        if (!ok(b)) throw new Error('檔案檢查碼不符');
        accept(b); if (!opts.bytes && !custom) store(b);
        return mod;
      } catch (e) { failed = e; throw e; }
    },
  };
}

/** 從壓縮資料本身判斷關鍵格（avifil32 不把索引的旗標傳給驅動）。Indeo 5：圖頭同步碼 0x1f 後 3 位元的種類為 0；Indeo 3：第 18 位元組旗標的第 2 位元。 */
function isKeyFrame(fcc, b) {
  return CODEC[String(fcc).toLowerCase()] === 5 ? b.length > 0 && b[0] === 0x1f : b.length > 19 && (b[18] & 4) !== 0;
}

/** 單一解碼器（只包 wasm 介面，不管快取）。 */
function createIndeoDecoder(mod, fcc, w, h, saved) {
  const codec = CODEC[String(fcc).toLowerCase()];
  if (!codec) throw new Error('不支援的影片格式 ' + fcc);
  const x = new WebAssembly.Instance(mod, {}).exports; let d;
  if (saved) {   // 即時存檔：每個解碼器各有一份執行個體，兩次呼叫之間的狀態全在線性記憶體裡
    const n = saved.mem.length - x.memory.buffer.byteLength; if (n > 0) x.memory.grow(n / 65536); new Uint8Array(x.memory.buffer).set(saved.mem); d = saved.d;
  } else d = x.iv_open(codec, w, h);
  if (!d) throw new Error('解碼器開啟失敗（' + fcc + ' ' + w + 'x' + h + '）');
  return {
    decode(b) { const p = x.iv_input(d, b.length); if (!p) return -12; new Uint8Array(x.memory.buffer, p, b.length).set(b); return x.iv_decode(d, b.length); },
    plane: (i) => ({ mem: new Uint8Array(x.memory.buffer), at: x.iv_plane(d, i), stride: x.iv_stride(d, i) }),
    size: () => [x.iv_width(d), x.iv_height(d)],
    /** bpp：15／16／24／32；bottomUp＝DIB 一般的由下往上。回傳 wasm 記憶體上的檢視（下次呼叫前有效）。 */
    convert(bpp, bottomUp) { const p = x.iv_convert(d, bpp, bottomUp ? 1 : 0); if (!p) return null; const [fw, fh] = [x.iv_width(d), x.iv_height(d)]; return new Uint8Array(x.memory.buffer, p, ((fw * (bpp === 15 ? 16 : bpp) / 8 + 3) & ~3) * fh); },
    save: () => ({ d, mem: new Uint8Array(x.memory.buffer).slice() }),
    close() { x.iv_close(d); },
  };
}

/** 兩路 32 位元雜湊（53 位元以上的識別度）；prev 為上一格的識別，關鍵格從零開始。 */
function chainHash(b, prev) {
  let a = 0x811c9dc5 ^ (prev ? prev[0] : 0), c = 0x9e3779b9 ^ (prev ? prev[1] : 0), i = 0;
  for (; i + 4 <= b.length; i += 4) { const v = b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24; a = Math.imul(a ^ v, 0x01000193); a ^= a >>> 15; c = Math.imul(c ^ v, 0x85ebca6b); c = (c << 13) | (c >>> 19); }
  for (; i < b.length; i++) { a = Math.imul(a ^ b[i], 0x01000193); c = Math.imul(c ^ b[i], 0x85ebca6b); }
  return [a ^ b.length, c];
}

/** 一支影片的解碼流程：快取命中就不碰解碼器，需要時才補解。 */
function createIndeoStream(mod, fcc, w, h, stats, cacheBytes = FRAME_CACHE_BYTES, saved = null) {
  const dec = createIndeoDecoder(mod, fcc, w, h, saved && saved.dec), cache = new Map(); let used = 0, id = null, pending = [], broken = true;
  if (saved) { id = saved.id && [...saved.id]; pending = saved.pending.map((p) => p.slice()); broken = saved.broken; }
  return {
    save: () => ({ fcc, w, h, id: id && [...id], pending: pending.map((p) => p.slice()), broken, dec: dec.save() }),   // 畫格快取不存，讀檔後要用再解
    /** 回傳 RGB 位元組（列寬 4 位元組對齊）；沒有可顯示的畫格回傳 null。 */
    frame(b, bpp, bottomUp) {
      if (isKeyFrame(fcc, b)) { pending = []; broken = false; id = null; }
      if (broken) return null;                       // 還沒看過關鍵格
      id = chainHash(b, id); pending.push(b.slice());
      const k = id[0] + ',' + id[1] + ',' + bpp + (bottomUp ? 'b' : 't'), hit = cache.get(k);
      if (hit) { cache.delete(k); cache.set(k, hit); stats.hits++; return hit; }
      for (const p of pending) { stats.decoded++; if (dec.decode(p) < 0) stats.badFrames++; }
      pending = [];
      const [fw, fh] = dec.size(); if (fw !== w || fh !== h) return null;
      const out = dec.convert(bpp, bottomUp); if (!out) return null;
      const copy = out.slice(); cache.set(k, copy); used += copy.length;
      while (used > cacheBytes && cache.size > 1) { const [k0, v0] = cache.entries().next().value; cache.delete(k0); used -= v0.length; }
      return copy;
    },
    close() { dec.close(); cache.clear(); },
  };
}

/** 產品端：source＝createIndeoSource()；notify(文字) 顯示在終端機。回傳 { attach(cpu), stats }。 */
function createIndeoHost(source, notify) {
  const streams = new Map(); let next = 1; const told = new Set();
  const stats = { opens: 0, frames: 0, hits: 0, decoded: 0, badFrames: 0, errors: 0, ms: 0, maxMs: 0 };
  const tell = (t) => { if (!told.has(t)) { told.add(t); notify(t); } };
  const text4 = (v) => String.fromCharCode(v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24);
  function call(dv, p) {
    const u = (i) => dv.getUint32(p + 4 * i, true), op = u(0);
    if (op === OP.OPEN) {
      const fcc = text4(u(1)), w = u(2), h = u(3);
      try { streams.set(next, createIndeoStream(source.get(), fcc, w, h, stats)); stats.opens++; return next++; } catch (e) { stats.errors++; tell('影片（' + fcc + '）無法播放：' + e.message + '。程式照常執行，影片畫面會是空的。'); return 0; }
    }
    const s = streams.get(u(1)); if (!s) return 1;
    if (op === OP.CLOSE) { s.close(); streams.delete(u(1)); return 0; }
    if (op !== OP.DECODE) return 1;
    const t0 = performance.now();   // [op, 代號, 輸入, 長度, 輸出, 位元數, 由下往上, 輸出長度]
    const out = s.frame(new Uint8Array(dv.buffer, dv.byteOffset + u(2), u(3)), u(5), u(6) !== 0);
    if (!out || out.length > u(7)) return 1;
    new Uint8Array(dv.buffer, dv.byteOffset + u(4), out.length).set(out);
    const ms = performance.now() - t0; stats.frames++; stats.ms += ms; if (ms > stats.maxMs) stats.maxMs = ms;
    return 0;
  }
  function install(cpu) {
    if (cpu.dv && cpu.dv.byteLength > FLAG_ADDR + 4) cpu.dv.setUint32(FLAG_ADDR, MAGIC, true);
    if (cpu.faIndeoWrapped || !cpu.onInt) return;
    cpu.faIndeoWrapped = true;
    const oi = cpu.onInt;
    cpu.onInt = (vec, c) => {
      if (vec !== 0xfa || (cpu.S[0] >>> 0) !== MAGIC) return oi(vec, c);
      let rc; const p = cpu.S[3] >>> 0;
      try { rc = call(cpu.dv, p); } catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); rc = cpu.dv.getUint32(p, true) === OP.OPEN ? 0 : 1; }
      cpu.S[0] = rc;
      return undefined;
    };
  }
  const saveState = () => (streams.size ? { source: source.id, next, streams: [...streams].map(([k, s]) => [k, s.save()]) } : null);
  function loadState(d) {
    for (const s of streams.values()) s.close(); streams.clear(); if (!d) return;
    next = d.next; for (const [k, s] of d.streams) streams.set(k, createIndeoStream(source.get(), s.fcc, s.w, s.h, stats, undefined, s));
  }
  function attach(cpu) {
    (cpu.saveParts || (cpu.saveParts = [])).push({ name: 'indeo', save: saveState, load: loadState,
      ready(d) { if (!d) return; if (d.source !== source.id) throw new Error('這份存檔用的影片解碼器和現在的不同'); source.get(); } });
    install(cpu);
    const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
    if (rs) cpu.runSlice = (eip, budget) => { install(cpu); return rs(eip, budget); };
  }
  return { attach, install, call, stats, saveState, loadState };
}

// 影像驅動登錄（Drivers32）：Wine 前綴這一段是空的。Indeo 指向自製驅動；其餘三個是資產包本來就有的 Wine 內建驅動（對應 wine.inf）。
const DRIVERS32 = { 'vidc.iv31': 'vidcindeo.dll', 'vidc.iv32': 'vidcindeo.dll', 'vidc.iv50': 'vidcindeo.dll', 'vidc.cvid': 'iccvid.dll', 'vidc.mrle': 'msrle32.dll', 'vidc.msvc': 'msvidc32.dll' };
function addVideoDrivers(reg) {
  const head = '[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\Drivers32]', at = reg.indexOf(head);
  const lines = (body) => Object.entries(DRIVERS32).filter(([k]) => !body.toLowerCase().includes('"' + k + '"=')).map(([k, v]) => '"' + k + '"="' + v + '"\n').join('');
  if (at < 0) return reg + '\n' + head + ' 0\n' + lines('');
  const end = reg.indexOf('\n[', at), stop = end < 0 ? reg.length : end;
  let ins = reg.indexOf('\n', at) + 1; if (reg.startsWith('#time', ins)) ins = reg.indexOf('\n', ins) + 1;   // 標頭與 #time 之後
  return reg.slice(0, ins) + lines(reg.slice(ins, stop)) + reg.slice(ins);
}

module.exports = { isKeyFrame, createIndeoSource, createIndeoDecoder, createIndeoStream, createIndeoHost, addVideoDrivers, sha256Hex, ASSET, DEFAULT_BASE, MAGIC, FLAG_ADDR, parseWasm: (b) => new WebAssembly.Module(b) };
