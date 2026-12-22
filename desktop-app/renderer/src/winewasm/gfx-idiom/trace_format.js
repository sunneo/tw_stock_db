'use strict';
/*
 * trace_format.js — D3D9 指令 trace 解碼（純函式，無相依）。
 *
 * 對應 guest shim：wine-native/tools/d3d9-shim/d3d9_shim.c 的 tr_* 寫入器
 * （§r749）。WINE_GFX_TRACE=1 時寫入 guest 區 0x00f02000，
 * unix_host.js 的 __wineTrace() 以 base64 讀回。
 *
 * 版面（全部 little-endian DWORD）：
 *   檔頭 64B：[0]=magic 0x31525457 [1]=version [2]=cap [3]=pos（已用位元組，含檔頭）
 *            [4]=records [5]=dropped [6]=presents
 *   記錄：type(u32) len(u32) payload(len 位元組)，下一筆起點 = 本筆起點 + 8 + ((len+3)&~3)
 *   type 1 clear   ：flags color zbits stencil w h（24B）
 *   type 2 draw    ：固定狀態快照（見 DRAW_FIXED）＋頂點 blob（nverts*stride）＋索引 blob（nidx*4，可無）
 *   type 3 texture ：stage w h fmt levels bpp hash bytes ＋像素（bytes）
 *   type 4 present ：w h hash frame ＋ h 列 row hash（每列 u32）
 *
 * 誠實邊界：本檔只「解碼」，不做光柵化。像素級重播（與 guest 軟體光柵全等）
 * 尚未實作，見 HANDOFF §2.616 之後的章節。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaGfxTraceFormat = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var MAGIC = 0x31525457;
  var HEADER_BYTES = 64;
  var REC = { CLEAR: 1, DRAW: 2, TEXTURE: 3, PRESENT: 4 };
  // draw 記錄內各區段位元組偏移（與 tr_draw 的寫入順序一致）
  var DRAW = {
    HDR: 0, VP: 40, XF: 64, RS: 384, TSS: 1408, SAMP: 1664, MAT: 1776,
    LIGHT_ON: 1848, LIGHTS: 1880, CLIP: 2712, SCISSOR: 2808, VERTS: 2824,
    FIXED: 2824,
  };

  function fromBase64(b64) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    var s = atob(b64), u = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  function u32(dv, off) { return dv.getUint32(off, true); }

  // 解析檔頭與記錄表。錯誤不丟例外，回 errors 陣列，呼叫端決定是否採用。
  function parse(bytes) {
    var errors = [];
    if (!(bytes instanceof Uint8Array)) return { ok: false, errors: ['bytes-not-uint8array'] };
    if (bytes.length < HEADER_BYTES) return { ok: false, errors: ['short-header'] };
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (u32(dv, 0) !== MAGIC) return { ok: false, errors: ['bad-magic'] };
    var header = {
      version: u32(dv, 4), cap: u32(dv, 8), pos: u32(dv, 12),
      records: u32(dv, 16), dropped: u32(dv, 20), presents: u32(dv, 24),
    };
    if (header.pos < HEADER_BYTES || header.pos > bytes.length) {
      return { ok: false, errors: ['pos-out-of-range'], header: header };
    }
    var recs = [], off = HEADER_BYTES;
    while (off < header.pos) {
      if (off + 8 > header.pos) { errors.push('truncated-record-header@' + off); break; }
      var type = u32(dv, off), len = u32(dv, off + 4);
      var payload = off + 8;
      if (payload + len > header.pos) { errors.push('record-overruns-pos@' + off); break; }
      recs.push({ type: type, len: len, off: payload });
      off = payload + ((len + 3) & ~3);
    }
    if (recs.length !== header.records) errors.push('record-count-mismatch');
    return { ok: errors.length === 0, errors: errors, header: header, records: recs, dv: dv, bytes: bytes };
  }

  // 將 draw 記錄解成可讀欄位。欄位長度不一致回 null（不猜）。
  function decodeDraw(parsed, rec) {
    var dv = parsed.dv, o = rec.off;
    if (rec.len < DRAW.FIXED) return null;
    var prim = u32(dv, o), count = u32(dv, o + 4), stride = u32(dv, o + 8), fvf = u32(dv, o + 12);
    var w = u32(dv, o + 16), h = u32(dv, o + 20), nverts = u32(dv, o + 24), nidx = u32(dv, o + 28);
    var tex0 = u32(dv, o + 32), tex1 = u32(dv, o + 36);
    var need = DRAW.FIXED + nverts * stride + (nidx ? nidx * 4 : 0);
    if (need !== rec.len) return null;
    var rs = new Uint32Array(256), i;
    for (i = 0; i < 256; i++) rs[i] = u32(dv, o + DRAW.RS + i * 4);
    var vOff = o + DRAW.VERTS;
    var verts = parsed.bytes.subarray(vOff, vOff + nverts * stride);
    var idx = null;
    if (nidx) {
      idx = new Uint32Array(nidx);
      for (i = 0; i < nidx; i++) idx[i] = u32(dv, vOff + nverts * stride + i * 4);
    }
    return {
      prim: prim, count: count, stride: stride, fvf: fvf, w: w, h: h,
      nverts: nverts, nidx: nidx, tex: [tex0, tex1], rs: rs, verts: verts, idx: idx,
    };
  }

  function decodeTexture(parsed, rec) {
    var dv = parsed.dv, o = rec.off;
    if (rec.len < 32) return null;
    var bytes = u32(dv, o + 28);
    if (32 + bytes !== rec.len) return null;
    return {
      stage: u32(dv, o), w: u32(dv, o + 4), h: u32(dv, o + 8), fmt: u32(dv, o + 12),
      levels: u32(dv, o + 16), bpp: u32(dv, o + 20), hash: u32(dv, o + 24), bytes: bytes,
      data: parsed.bytes.subarray(o + 32, o + 32 + bytes),
    };
  }

  // 把記錄依 present 切成幀：每幀含其間的 clear/draw/texture，末尾為 present。
  // 最後一幀若沒有 present（未收尾）標 open=true，不計入 closed。
  function frames(parsed) {
    var out = [], cur = [], i, rec;
    for (i = 0; i < parsed.records.length; i++) {
      rec = parsed.records[i];
      if (rec.type === REC.PRESENT) {
        var o = rec.off, dv = parsed.dv, h = u32(dv, o + 4);
        cur.push({ rec: rec, kind: 'present' });
        out.push({ index: out.length, items: cur, present: {
          w: u32(dv, o), h: h, hash: u32(dv, o + 8), frame: u32(dv, o + 12),
          rowHashes: h ? Array.from({ length: h }, function (_, r) { return u32(dv, o + 16 + r * 4); }) : [],
        }, open: false });
        cur = [];
      } else {
        cur.push({ rec: rec, kind: rec.type === REC.CLEAR ? 'clear' : rec.type === REC.DRAW ? 'draw' :
          rec.type === REC.TEXTURE ? 'texture' : 'unknown' });
      }
    }
    if (cur.length) out.push({ index: out.length, items: cur, present: null, open: true });
    return out;
  }

  return { MAGIC: MAGIC, REC: REC, DRAW: DRAW, fromBase64: fromBase64, parse: parse,
    decodeDraw: decodeDraw, decodeTexture: decodeTexture, frames: frames };
});
