'use strict';
/*
 * ring.js — 指令 ring（純 JS，無相依）。guest 端生產、宿主端消費的整幀佇列。
 *
 * 規格（HANDOFF §2.614）：容量 256KB；整幀原子（一幀整筆寫入或整筆拒絕，
 * 絕不寫入一半）；滿載時回傳 'full' 讓呼叫端走 fallback，本 ring 不覆寫未消費資料。
 *
 * 版面：每幀 = u32 長度（little-endian）＋ 幀位元組。head/tail 為單調遞增的
 * 絕對位元組位置，實體位置取模 cap，支援環繞。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaGfxRing = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var DEFAULT_CAP = 256 * 1024;

  function createRing(cap) {
    cap = cap || DEFAULT_CAP;
    var buf = new Uint8Array(cap);
    var dv = new DataView(buf.buffer);
    var head = 0, tail = 0;           // 絕對位置；used = tail - head
    var stats = { pushed: 0, popped: 0, rejectedFull: 0, rejectedTooBig: 0 };

    function writeBytes(pos, src) {
      var p = pos % cap, n = src.length;
      var first = Math.min(n, cap - p);
      buf.set(src.subarray(0, first), p);
      if (first < n) buf.set(src.subarray(first), 0);
    }
    function readBytes(pos, n) {
      var out = new Uint8Array(n), p = pos % cap;
      var first = Math.min(n, cap - p);
      out.set(buf.subarray(p, p + first), 0);
      if (first < n) out.set(buf.subarray(0, n - first), first);
      return out;
    }

    // frame：Uint8Array。回傳 {ok, reason}；ok=false 時 ring 狀態完全不變。
    function push(frame) {
      if (!(frame instanceof Uint8Array)) throw new TypeError('frame must be Uint8Array');
      var need = 4 + frame.length;
      if (need > cap) { stats.rejectedTooBig++; return { ok: false, reason: 'too-big' }; }
      if (cap - (tail - head) < need) { stats.rejectedFull++; return { ok: false, reason: 'full' }; }
      var hdr = new Uint8Array(4);
      new DataView(hdr.buffer).setUint32(0, frame.length, true);
      writeBytes(tail, hdr);
      writeBytes(tail + 4, frame);
      tail += need;                    // 單一提交點：只有到這行，幀才對消費端可見
      stats.pushed++;
      return { ok: true, reason: null };
    }

    // 取出最舊的一幀；空則 null。長度欄位損毀拋錯（不靜默回傳錯位資料）。
    function pop() {
      var used = tail - head;
      if (used === 0) return null;
      if (used < 4) throw new Error('ring-corrupt: partial header');
      var lenBytes = readBytes(head, 4);
      var len = new DataView(lenBytes.buffer).getUint32(0, true);
      if (4 + len > used) throw new Error('ring-corrupt: frame overruns tail');
      var frame = readBytes(head + 4, len);
      head += 4 + len;
      stats.popped++;
      return frame;
    }

    return {
      push: push, pop: pop,
      used: function () { return tail - head; },
      free: function () { return cap - (tail - head); },
      cap: cap,
      stats: function () { return Object.assign({}, stats); },
    };
  }

  return { createRing: createRing, DEFAULT_CAP: DEFAULT_CAP };
});
