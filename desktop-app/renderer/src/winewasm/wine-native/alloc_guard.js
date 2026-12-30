'use strict';
// NtAllocateVirtualMemory 預檢：異常參數回 NTSTATUS，不進 unix create_view（VPROT_SYSTEM assert/unreachable trap）。
// MEM_RESERVE-only 在平坦客體記憶體以 JS 配置區承接；未知/未配置讀取維持既有內容/零，不 trap。
const MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000;
const STATUS_SUCCESS = 0, STATUS_INVALID_PARAMETER = 0xC000000D, STATUS_NO_MEMORY = 0xC0000017, STATUS_CONFLICTING_ADDRESSES = 0xC0000018;
const KNOWN_PROTECT = 0x01|0x02|0x04|0x08|0x10|0x20|0x40|0x80|0x100|0x200|0x400;
function allocGuard(o) {
  const { base, size, type, protect, memBytes, nextAlloc } = o;
  if (!size || size > memBytes) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  if (!(type & (MEM_COMMIT | MEM_RESERVE))) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  if (protect & ~KNOWN_PROTECT) return { action: 'error', status: STATUS_INVALID_PARAMETER };
  const rounded = Math.ceil(size / 0x1000) * 0x1000;
  if ((type & MEM_RESERVE) && !(type & MEM_COMMIT)) {
    let b = base >>> 0;
    if (!b) { b = nextAlloc; if (b + rounded > memBytes) return { action: 'error', status: STATUS_NO_MEMORY }; }
    else if (b % 0x10000 !== 0 || b + rounded > memBytes) return { action: 'error', status: STATUS_CONFLICTING_ADDRESSES };
    return { action: 'js', status: STATUS_SUCCESS, base: b, size: rounded, nextAlloc: base ? nextAlloc : b + rounded };
  }
  if ((type & MEM_COMMIT) && base && o.jsReserved && o.jsReserved.some((r) => base >= r.base && base < r.base + r.size)) {
    return { action: 'js', status: STATUS_SUCCESS, base: base & ~0xfff, size: rounded, nextAlloc };
  }
  // 高位址（system view 區）commit+reserve 進 unix 會撞 VPROT_SYSTEM：JS 承接
  if (base && (base >>> 0) >= 0x70000000 && (base >>> 0) + rounded <= memBytes) {
    return { action: 'js', status: STATUS_SUCCESS, base: (base >>> 0) & ~0xfff, size: rounded, nextAlloc };
  }
  return { action: 'unix' };
}
module.exports = { allocGuard, MEM_COMMIT, MEM_RESERVE };
