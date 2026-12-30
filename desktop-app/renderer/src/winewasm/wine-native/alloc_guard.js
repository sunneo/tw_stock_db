'use strict';
// NtAllocateVirtualMemory 預檢：異常參數回 NTSTATUS，不進 unix create_view（VPROT_SYSTEM assert/unreachable trap）。
// MEM_RESERVE-only 在平坦客體記憶體以 JS 配置區承接；未知/未配置讀取維持既有內容/零，不 trap。
// 清零語意（Windows）：只有「確定新 commit」的頁面是零；對已 commit 頁面重複 MEM_COMMIT 不得清零，
// 否則 heap segment / mss32 緩衝等活資料被抹成 0，後續讀到 NULL 指標崩潰（v912 全段 fill 的回歸）。
// 故 jsReserved 每筆帶 committed 子區表，allocGuard 回 zeroRanges＝本次真正新 commit 的範圍，
// 呼叫端只清零 zeroRanges。MEM_DECOMMIT 後再 commit 視為新頁、重新清零。
// 三洞修復（v914 zeroRanges 不完整）：
//  1. trap 降級首次 commit 不得無條件新建 entry 全段清零（commitJsRange 須查 mappedRanges）；
//  2. 高位址首次 commit 只擋模組重疊不夠，非模組活映射（unix heap/section/KUSER 等）也不可清；
//  3. base=0 reserve 不得在 mappedRanges 未傳時從 0x60000000 盲配、bump 逼近 win32u。
// 原則：mappedRanges 永遠由呼叫端傳（模組＋非模組活區＋固定區）；未傳＝不確定，
// 不確定活區不清零、reserve 類回 CONFLICTING；JS 承接區避開已映射且不越 0x70000000。
const MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_DECOMMIT = 0x4000, MEM_RELEASE = 0x8000;
const STATUS_SUCCESS = 0, STATUS_INVALID_PARAMETER = 0xC000000D, STATUS_NO_MEMORY = 0xC0000017, STATUS_CONFLICTING_ADDRESSES = 0xC0000018;
const KNOWN_PROTECT = 0x01|0x02|0x04|0x08|0x10|0x20|0x40|0x80|0x100|0x200|0x400;
const JS_CEILING = 0x70000000; // JS 承接區上限：system view / DLL 偏好基址 / KUSER 區不配
const overlaps = (a, as, b, bs) => a < b + bs && b < a + as;
const align64k = (x) => Math.ceil(x / 0x10000) * 0x10000;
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
// zeroRanges 再扣掉 mappedRanges：即使 JS entry 內部與活映射重疊，活區也絕不清零
function subtractMapped(zero, mapped) {
  const cuts = (mapped || []).map((r) => [r.base, r.size]);
  return zero.flatMap(([b, s]) => newRanges(b, s, cuts));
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
// 非模組活區追蹤（unix 配置/section view 成功後登記，free/unmap 移除）：
// mappedRanges 只含模組時，高位址/trap 首次 commit 仍會清掉 heap/section 活資料。
function addLiveRange(live, base, size) {
  if (!live || !base || !size) return live;
  live.push({ base: base >>> 0, size });
  live.sort((x, y) => x.base - y.base);
  const merged = [];
  for (const r of live) {
    const last = merged[merged.length - 1];
    if (last && r.base <= last.base + last.size) last.size = Math.max(last.size, r.base + r.size - last.base);
    else merged.push({ base: r.base, size: r.size });
  }
  live.length = 0; live.push(...merged);
  return live;
}
function removeLiveRange(live, base, size) {
  if (!live || !base) return live;
  const kept = [];
  for (const r of live) {
    // RELEASE/unmap 通常 size=0 且 base 為區間起點：移除包含 base 的整筆；
    // 有 size 時只扣掉該段（其餘仍是活區，不可誤放行清零）。
    if (!size) { if (!(base >= r.base && base < r.base + r.size)) kept.push(r); continue; }
    for (const [b, s] of newRanges(r.base, r.size, [[base, size]])) kept.push({ base: b, size: s });
  }
  live.length = 0; live.push(...kept);
  return live;
}
// JS 承接區選址：64KiB 對齊、跳過 reserved+mapped、不越 JS_CEILING/memBytes；
// nextAlloc 已 bump 到高位址（如 0x7a804000 逼近 win32u）時 wrap 回 floor 找已釋放空洞重用，
// 而不是繼續往 system 區配。找不到回 null（呼叫端回 NO_MEMORY，不盲配活區）。
function pickJsBase(nextAlloc, size, reserved, mapped, memBytes, floor) {
  const ceiling = Math.min(memBytes || JS_CEILING, JS_CEILING);
  const lo = floor !== undefined ? floor : Math.min(nextAlloc || 0, 0x60000000);
  const scan = (start) => {
    let b = align64k(Math.max(start || 0, lo));
    for (let guard = 0; guard < 4096; guard++) {
      if (b + size > ceiling) return null;
      const hit = [...(reserved || []), ...(mapped || [])].find((r) => r && r.size && overlaps(b, size, r.base, r.size));
      if (!hit) return b;
      b = align64k(hit.base + hit.size);
    }
    return null;
  };
  return scan(nextAlloc) ?? (nextAlloc > lo ? scan(lo) : null);
}
// commit 一段 JS 承接區：回傳需清零的新頁範圍並更新 committed 表（trap 降級路徑共用）。
// opts.mappedRanges 必須傳（模組＋非模組活區）；opts.reserve 表示本次含 MEM_RESERVE
// （或 base=0 新配區）。回傳 null＝與活區衝突，呼叫端回 STATUS_CONFLICTING_ADDRESSES 且不清零。
function commitJsRange(jsReserved, base, size, commit = true, opts = {}) {
  const mappedKnown = Array.isArray(opts.mappedRanges);
  const mapped = mappedKnown ? opts.mappedRanges : [];
  const reserve = !!opts.reserve;
  const entry = (jsReserved || []).find((r) => base >= r.base && base < r.base + r.size);
  if (entry) {
    const end = Math.min(base + size, entry.base + entry.size);
    if (!commit || end <= base) return [];
    // mapped 未傳＝不確定 entry 內是否混有活區：不清零（只登記 committed，之後也不誤清）
    const zero = mappedKnown ? subtractMapped(newRanges(base, end - base, entry.committed), mapped) : [];
    addCommitted(entry, base, end - base);
    return zero;
  }
  // base 不在任何 entry 內但與既有 JS reserve 重疊：不可新建重疊 entry 後全段清零
  if ((jsReserved || []).some((r) => overlaps(base, size, r.base, r.size))) return null;
  const hitMapped = mapped.some((r) => r && r.size && overlaps(base, size, r.base, r.size));
  if (hitMapped) {
    // reserve（含 commit+reserve）撞活區：Windows 回 CONFLICTING，絕不清零活資料。
    // commit-only 撞活區＝對既有映射重複 commit：成功但不清零，且不收編（所有權仍在 unix，
    // 之後 free/unmap 照常進 unix，不被 JS 表攔截）。
    return reserve ? null : (commit ? [] : null);
  }
  if (!mappedKnown) return null; // 不確定是否活區：不清零、不假裝新配，回 CONFLICTING
  if (commit && !reserve) {
    // commit-only 且無 JS entry、未撞已知活區：所有權不確定（可能是 unix reserve 的
    // heap segment 首次/重複 commit）。成功不清零並收編為已 commit，之後重複 commit
    // 也不會被誤判新頁清零；寧可新頁留舊值，也不可抹掉活資料。
    jsReserved.push({ base, size, committed: [[base, size]] });
    return [];
  }
  if (!reserve) return null; // 既非 reserve 也非 commit：不承接
  // 確定新區：mapped 已知且無重疊，才新建 entry；commit 時全段為新頁清零
  const fresh = { base, size, committed: [] };
  jsReserved.push(fresh);
  if (!commit) return [];
  addCommitted(fresh, base, size);
  return [[base, size]];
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
  const mappedKnown = Array.isArray(o.mappedRanges);
  const mapped = mappedKnown ? o.mappedRanges : [];
  if ((type & MEM_RESERVE) && !(type & MEM_COMMIT)) {
    let b = base >>> 0;
    if (!b) {
      // base=0 也必須有 mappedRanges 才能避開已映射區；未傳不盲配（洞 3）
      if (!mappedKnown) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
      b = pickJsBase(nextAlloc, rounded, reserved, mapped, memBytes, o.jsFloor);
      // JS 區放不下（超大 reserve/空洞耗盡）：交回 unix 配置並由活區追蹤登記，不硬配進 system 區
      if (b === null) return { action: 'unix' };
    } else if (b % 0x10000 !== 0 || b + rounded > memBytes) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
    else if (!mappedKnown || [...reserved, ...mapped].some((r) => overlaps(b, rounded, r.base, r.size))) {
      // 指定位址已 reserve/已映射（DLL/heap/section 等）或 mapped 未知：回 CONFLICTING，
      // 不可假裝成功後再清零活資料
      return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
    }
    return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc: base ? nextAlloc : b + rounded, reserve: true, committed: [], zeroRanges: [] };
  }
  if ((type & MEM_COMMIT) && base) {
    const b = (base >>> 0) & ~0xfff;
    const entry = reserved.find((r) => b >= r.base && b < r.base + r.size);
    if (entry) {
      const zeroRanges = commitJsRange(reserved, b, rounded, true, { mappedRanges: o.mappedRanges, reserve: !!(type & MEM_RESERVE) });
      if (zeroRanges === null) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
      return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc, reserve: false, zeroRanges };
    }
    // 高位址（system view 區）commit+reserve 進 unix 會撞 VPROT_SYSTEM：JS 承接。
    // 但與已映射區重疊時（模組 kernel32/kernelbase/ntdll 偏好基址、非模組 heap/section/KUSER
    // 皆在 mappedRanges 內）reserve 類回 CONFLICTING，絕不清零活資料（洞 2）。
    if (b >= JS_CEILING && b + rounded <= memBytes) {
      const hitMapped = mapped.some((r) => r && r.size && overlaps(b, rounded, r.base, r.size));
      if (type & MEM_RESERVE) {
        if (!mappedKnown || hitMapped) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
        // mapped 已知且無重疊＝確定新區，才全段清零
        return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc, reserve: true, committed: [[b, rounded]], zeroRanges: [[b, rounded]] };
      }
      // commit-only 高位址無 JS entry：所有權不確定（unix reserve 的 heap segment 等），
      // 成功但不清零、不收編；重複 commit 亦不清零。
      return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc, reserve: false, committed: [], zeroRanges: [] };
    }
  }
  return { action: 'unix' };
}
module.exports = { allocGuard, commitJsRange, freeJsReserved, pickJsBase, addLiveRange, removeLiveRange, JS_CEILING, MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE };
