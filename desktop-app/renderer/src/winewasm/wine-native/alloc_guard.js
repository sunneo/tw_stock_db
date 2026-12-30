'use strict';
// NtAllocateVirtualMemory 預檢：異常參數回 NTSTATUS，不進 unix create_view（VPROT_SYSTEM assert/unreachable trap）。
// MEM_RESERVE-only 在平坦客體記憶體以 JS 配置區承接；未知/未配置讀取維持既有內容/零，不 trap。
// 清零語意（Windows）：只有「新 commit」的頁面是零；對已 commit 頁面重複 MEM_COMMIT 不得清零，
// 否則 heap segment / mss32 緩衝等活資料被抹成 0，後續讀到 NULL 指標崩潰（v912 全段 fill 的回歸）。
// 故 jsReserved 每筆帶 committed 子區表，allocGuard 回 zeroRanges＝本次真正新 commit 的範圍，
// 呼叫端只清零 zeroRanges。MEM_DECOMMIT 後再 commit 視為新頁、重新清零。
const MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_DECOMMIT = 0x4000, MEM_RELEASE = 0x8000;
const STATUS_SUCCESS = 0, STATUS_INVALID_PARAMETER = 0xC000000D, STATUS_NO_MEMORY = 0xC0000017, STATUS_CONFLICTING_ADDRESSES = 0xC0000018;
const KNOWN_PROTECT = 0x01|0x02|0x04|0x08|0x10|0x20|0x40|0x80|0x100|0x200|0x400;
const overlaps = (a, as, b, bs) => a < b + bs && b < a + as;
// [base, base+size) 扣掉 committed 子區後剩下的新頁範圍
function newRanges(base, size, committed) {
  let ranges = [[base, size]];
  for (const [cb, cs] of committed || []) {
    const out = [];
    for (const [b, s] of ranges) {
      if (!overlaps(b, s, cb, cs)) { out.push([b, s]); continue; }
      if (b < cb) out.push([b, cb - b]);
      if (b + s > cb + cs) out.push([cb + cs, b + s - (cb + cs)]);
    }
    ranges = out;
  }
  return ranges.filter(([, s]) => s > 0);
}
function addCommitted(entry, base, size) {
  entry.committed = entry.committed || [];
  entry.committed.push([base, size]);
  entry.committed.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of entry.committed) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[0] + last[1]) last[1] = Math.max(last[1], r[0] + r[1] - last[0]);
    else merged.push([r[0], r[1]]);
  }
  entry.committed = merged;
}
// commit 一段 JS 承接區：回傳需清零的新頁範圍並更新 committed 表（trap 降級路徑共用）
function commitJsRange(jsReserved, base, size, commit = true) {
  let entry = (jsReserved || []).find((r) => base >= r.base && base < r.base + r.size);
  if (!entry) { entry = { base, size, committed: [] }; jsReserved.push(entry); }
  const end = Math.min(base + size, entry.base + entry.size);
  if (!commit || end <= base) return [];
  const zero = newRanges(base, end - base, entry.committed);
  addCommitted(entry, base, end - base);
  return zero;
}
// NtFreeVirtualMemory 對 JS 承接區：RELEASE 整筆移除（之後 unix 重用該址不再被誤攔截清零）、
// DECOMMIT 只移除 committed 子區。回傳 true＝已處理、呼叫端直接回 SUCCESS 不進 unix。
function freeJsReserved(jsReserved, base, size, freeType) {
  if (!jsReserved || !base) return false;
  const i = jsReserved.findIndex((r) => base >= r.base && base < r.base + r.size);
  if (i < 0) return false;
  const entry = jsReserved[i];
  if (freeType & MEM_RELEASE) { jsReserved.splice(i, 1); return true; }
  if (freeType & MEM_DECOMMIT) {
    const end = size ? base + Math.ceil(size / 0x1000) * 0x1000 : entry.base + entry.size;
    // committed 表扣掉 decommit 範圍；之後再 commit 該段視為新頁、重新清零
    entry.committed = (entry.committed || []).flatMap(([b, s]) => newRanges(b, s, [[base, end - base]]));
    return true;
  }
  return false;
}
function allocGuard(o) {
  const { base, size, type, protect, memBytes, nextAlloc } = o;
  if (!size || size > memBytes) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  if (!(type & (MEM_COMMIT | MEM_RESERVE))) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  if (protect & ~KNOWN_PROTECT) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  const rounded = Math.ceil(size / 0x1000) * 0x1000;
  const reserved = o.jsReserved || [];
  const mapped = o.mappedRanges || [];
  if ((type & MEM_RESERVE) && !(type & MEM_COMMIT)) {
    let b = base >>> 0;
    if (!b) {
      b = nextAlloc;
      // JS 承接區若已被模組/既有 reserve 佔用，跳過重疊段，不配出與活映射重疊的位址
      for (let guard = 0; guard < 1024; guard++) {
        const hit = [...reserved, ...mapped].find((r) => overlaps(b, rounded, r.base, r.size));
        if (!hit) break;
        b = Math.ceil((hit.base + hit.size) / 0x10000) * 0x10000;
      }
      if (b + rounded > memBytes) return { action: 'error', status: STATUS_NO_MEMORY };
    } else if (b % 0x10000 !== 0 || b + rounded > memBytes) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
    else if ([...reserved, ...mapped].some((r) => overlaps(b, rounded, r.base, r.size))) {
      // 指定位址已 reserve/已映射（DLL 等）：Windows 回 CONFLICTING，不可假裝成功後再清零活資料
      return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
    }
    return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc: base ? nextAlloc : b + rounded, reserve: true, committed: [], zeroRanges: [] };
  }
  if ((type & MEM_COMMIT) && base) {
    const b = (base >>> 0) & ~0xfff;
    const entry = reserved.find((r) => b >= r.base && b < r.base + r.size);
    if (entry) {
      const zeroRanges = commitJsRange(reserved, b, rounded, true);
      return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc, reserve: false, zeroRanges };
    }
    // 高位址（system view 區）commit+reserve 進 unix 會撞 VPROT_SYSTEM：JS 承接。
    // 但與已映射模組（kernel32/kernelbase/ntdll 偏好基址在此區）重疊時回 CONFLICTING，絕不清零 DLL。
    if (b >= 0x70000000 && b + rounded <= memBytes) {
      if (mapped.some((r) => overlaps(b, rounded, r.base, r.size))) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
      return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc, reserve: true, committed: [[b, rounded]], zeroRanges: [[b, rounded]] };
    }
  }
  return { action: 'unix' };
}
module.exports = { allocGuard, commitJsRange, freeJsReserved, MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE };
