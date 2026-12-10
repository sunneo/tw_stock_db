// 客體位址空間的虛擬記憶體區間表（VMA 簿記）。
// 區間為位元組位址的半開區間 [s, e)，依 s 排序、彼此不重疊，相鄰且同屬的區間不另合併（只保留單一區間）。
// 本模組只管「哪些位址已被佔用」，不碰實體記憶體；實體配置與填零由呼叫者處理。
// 語意對齊 Linux：
//   overlaps：區間是否與既有區間真的重疊（MAP_FIXED_NOREPLACE 的 EEXIST 依此判斷）
//   findTopDown：由高往低找第一個放得下的空洞（非 FIXED 的 mmap 選址，mmap_base 在上方往下長）
//   unmap：切割被覆蓋的部分（MAP_FIXED 覆蓋與 munmap 共用）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VmaTable = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 同一區間的殘段（保留 nc 旗標）。
  function piece(v, s, e) { return v.nc ? { s, e, nc: true } : { s, e }; }

  class VmaTable {
    // lo／hi：可配置的位址範圍（半開）。所有區間都落在此範圍內。
    constructor(lo, hi) {
      if (!(hi > lo)) throw new Error('VmaTable: hi must be greater than lo');
      this.lo = lo;
      this.hi = hi;
      this.iv = [];   // 排序的 {s, e}
    }

    // 與既有區間真的重疊？（區間不含 e 端點：相接不算重疊）
    overlaps(s, e) {
      const iv = this.iv;
      // 二分：找第一個 e_i > s 的區間
      let lo = 0, hi = iv.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (iv[mid].e > s) hi = mid; else lo = mid + 1; }
      return lo < iv.length && iv[lo].s < e;
    }

    // 由高往低找第一個長度 len（位元組，須為頁的倍數）放得下的空洞；回傳起點，沒有則 -1。
    // 只考慮 [lo, hi) 之內的空洞；同一空洞內取最高可放位置（top-down）。
    findTopDown(len) {
      if (!(len > 0)) return -1;
      let gapEnd = this.hi;
      for (let i = this.iv.length - 1; i >= -1; i--) {
        const gapStart = i >= 0 ? this.iv[i].e : this.lo;
        if (gapEnd - gapStart >= len) return gapEnd - len;
        if (i >= 0) gapEnd = this.iv[i].s;
      }
      return -1;
    }

    // 插入區間（呼叫者需先確認不重疊，或先 unmap）。
    // nc（noCommit）：PROT_NONE 保留；不計入提交量（只有 nc 為假的區間才佔提交上限）。
    insert(s, e, nc) {
      if (!(e > s)) return;
      const iv = this.iv;
      let lo = 0, hi = iv.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (iv[mid].s < s) lo = mid + 1; else hi = mid; }
      iv.splice(lo, 0, nc ? { s, e, nc: true } : { s, e });
    }

    // 移除 [s, e) 範圍內的所有佔用（切割與者：左右殘段保留）。
    unmap(s, e) {
      if (!(e > s)) return;
      const out = [];
      for (const v of this.iv) {
        if (v.e <= s || v.s >= e) { out.push(v); continue; }      // 無交集
        if (v.s < s) out.push(piece(v, v.s, s));                  // 左殘段
        if (v.e > e) out.push(piece(v, e, v.e));                  // 右殘段
      }
      this.iv = out;
    }

    // 某位址是否已被佔用（用於 mprotect／madvise 等的範圍檢查）。
    isMapped(addr) {
      return this.overlaps(addr, addr + 1);
    }

    // 範圍是否整段都在已佔用區間內（mprotect 要求整段有映射，否則 ENOMEM）。
    coveredFully(s, e) {
      let pos = s;
      for (const v of this.iv) {
        if (v.e <= pos) continue;
        if (v.s > pos) return false;
        pos = v.e;
        if (pos >= e) return true;
      }
      return pos >= e;
    }

    // [s,e) 內已提交的位元組數（與 committedBytes 同口徑）。
    committedIn(s, e) {
      let n = 0;
      for (const v of this.iv) if (!v.nc && v.e > s && v.s < e) n += Math.min(v.e, e) - Math.max(v.s, s);
      return n;
    }

    // 已提交的位元組數（不含 PROT_NONE 保留）：mmap 的提交上限依此判斷。
    committedBytes() {
      let n = 0;
      for (const v of this.iv) if (!v.nc) n += v.e - v.s;
      return n;
    }

    // 目前佔用的總位元組數（簿記用）。
    usedBytes() {
      let n = 0;
      for (const v of this.iv) n += v.e - v.s;
      return n;
    }

    clone() {
      const t = new VmaTable(this.lo, this.hi);
      t.iv = this.iv.map((v) => piece(v, v.s, v.e));
      return t;
    }

    // 清空（exec 時整個位址空間重建）。
    reset() { this.iv = []; }
  }

  return { VmaTable };
}));
