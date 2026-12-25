'use strict';
/* 依程式資源的語言決定 Windows 的「非 Unicode 程式語言」（系統地區 → 字碼頁）。
 * 舊的中日韓程式用 A 系列函式送 Big5／Shift-JIS…位元組，系統字碼頁固定 1252 時對話框的中文會變成 ? 或亂碼。
 * 只看對話框、選單、字串表：全部同一種中日韓語言才換，其他程式維持原樣。終端機 export WINE_LANG=zh_TW（ja_JP、zh_CN、ko_KR、en_US）可指定。 */
const BY_LANG = { 0x0404: 'zh_TW', 0x0c04: 'zh_TW', 0x1404: 'zh_TW', 0x0804: 'zh_CN', 0x1004: 'zh_CN', 0x0411: 'ja_JP', 0x0412: 'ko_KR' };
const KNOWN = new Set(Object.values(BY_LANG));

function resourceLanguages(exe) {   // 對話框（5）、選單（4）、字串表（6）的語言代號
  const out = new Set();
  try {
    const dv = new DataView(exe.buffer, exe.byteOffset, exe.byteLength), pe = dv.getUint32(0x3c, true), nsec = dv.getUint16(pe + 6, true), osz = dv.getUint16(pe + 20, true), opt = pe + 24;
    const rva = dv.getUint32(opt + (dv.getUint16(opt, true) === 0x20b ? 112 : 96) + 16, true); if (!rva) return out;
    let base = -1;
    for (let i = 0; i < nsec; i++) { const s = opt + osz + i * 40, v = dv.getUint32(s + 12, true), n = Math.max(dv.getUint32(s + 8, true), dv.getUint32(s + 16, true)); if (rva >= v && rva < v + n) base = rva - v + dv.getUint32(s + 20, true); }
    if (base < 0) return out;
    const kids = (off) => { const n = dv.getUint16(off + 12, true) + dv.getUint16(off + 14, true), r = []; for (let i = 0; i < n && i < 4096; i++) r.push([dv.getUint32(off + 16 + i * 8, true), dv.getUint32(off + 20 + i * 8, true)]); return r; };
    for (const [type, t] of kids(base)) if ((type === 4 || type === 5 || type === 6) && t >>> 31) for (const [, n] of kids(base + (t & 0x7fffffff))) if (n >>> 31) for (const [lang] of kids(base + (n & 0x7fffffff))) out.add(lang);
  } catch (_) { return new Set(); }   // 資源表不完整：當作沒有
  return out;
}
function exeLocale(exe, forced) {
  const f = String(forced || '').trim().replace(/[.@].*$/, '').replace('-', '_');
  if (f) return KNOWN.has(f) ? f : null;
  const got = new Set([...resourceLanguages(exe)].filter((l) => l !== 0).map((l) => BY_LANG[l] || 'other'));
  return got.size === 1 && !got.has('other') ? [...got][0] : null;
}
module.exports = { exeLocale, resourceLanguages };
