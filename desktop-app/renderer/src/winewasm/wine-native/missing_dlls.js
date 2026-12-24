'use strict';
/* 缺 DLL 的提示：Wine 的錯誤輸出預設全關，缺一個 DLL 程式就安靜結束（結束碼 0）。
 *   missingDlls：啟動前沿著匯入表往下找，列出找不到的 DLL 與需要它的模組。
 *   DllWatch：記下執行中找過、哪裡都沒有的 DLL（LoadLibrary 之類，匯入表看不到）。 */

/** PE32 匯入表裡的 DLL 名稱（延遲載入不算：少了不會擋住啟動）；格式不對回空陣列 */
function importedDlls(b) {
  try {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), pe = v.getUint32(0x3c, true);
    if (v.getUint16(0, true) !== 0x5a4d || v.getUint32(pe, true) !== 0x4550 || v.getUint16(pe + 24, true) !== 0x10b) return [];
    const n = v.getUint16(pe + 6, true), sec = pe + 24 + v.getUint16(pe + 20, true), hdr = v.getUint32(pe + 24 + 60, true);
    if (v.getUint32(pe + 24 + 92, true) < 2) return [];
    const off = (rva) => { if (rva < hdr) return rva; for (let i = 0; i < n; i++) { const s = sec + 40 * i, va = v.getUint32(s + 12, true), raw = v.getUint32(s + 16, true); if (rva >= va && rva < va + raw) return rva - va + v.getUint32(s + 20, true); } throw new Error('rva'); };
    const dir = v.getUint32(pe + 24 + 104, true), out = []; if (!dir) return out;
    for (let p = off(dir); out.length < 512; p += 20) { const name = v.getUint32(p + 12, true); if (!name) break; let s = ''; for (let q = off(name); b[q] && s.length < 260; q++) s += String.fromCharCode(b[q]); out.push(s.toLowerCase()); }
    return out;
  } catch (_) { return []; }
}
const withExt = (n) => (/\.[^.\\/]+$/.test(n) ? n : n + '.dll');
const virtual = (n) => /^(api|ext)-ms-/.test(n);   // API set：由 ntdll 轉到真正的 DLL

/** get(小寫檔名) → Uint8Array｜true（有，但不往下看）｜null；回 [{ dll, by }] */
function missingDlls(exeName, exeBytes, get) {
  const seen = new Set(), out = [], q = [[exeName, exeBytes]];
  while (q.length) {
    const [by, bytes] = q.shift();
    for (const raw of importedDlls(bytes)) {
      const d = withExt(raw); if (seen.has(d) || virtual(d)) continue; seen.add(d);
      const b = get(d); if (!b) out.push({ dll: d, by }); else if (b !== true) q.push([d, b]);
    }
  }
  return out;
}

class DllWatch {
  /** 包住 system32 覆蓋層的 stat；has(小寫檔名)＝別處有沒有 */
  constructor(overlay, has) {
    this.names = new Set(); this.has = has; const stat = overlay.stat;
    overlay.stat = (rel) => { const r = stat.call(overlay, rel); if (!r && this.names.size < 64 && /^[^/]+\.dll$/i.test(rel) && !virtual(rel.toLowerCase())) this.names.add(rel.toLowerCase()); return r; };
  }
  list() { return [...this.names].filter((n) => !this.has(n)).sort(); }
}

module.exports = { importedDlls, missingDlls, DllWatch };
