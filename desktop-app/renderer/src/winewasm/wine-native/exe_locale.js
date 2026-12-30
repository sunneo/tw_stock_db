'use strict';
/* 依程式資源的語言決定 Windows 的「非 Unicode 程式語言」（系統地區 → 字碼頁）。
 * 舊的中日韓程式用 A 系列函式送 Big5／Shift-JIS…位元組，系統字碼頁固定 1252 時對話框的中文會變成 ? 或亂碼。
 * 只看對話框、選單、字串表：全部同一種中日韓語言才換，其他程式維持原樣。終端機 export WINE_LANG=zh_TW（ja_JP、zh_CN、ko_KR、en_US）可指定。 */
const BY_LANG = { 0x0404: 'zh_TW', 0x0c04: 'zh_TW', 0x1404: 'zh_TW', 0x0804: 'zh_CN', 0x1004: 'zh_CN', 0x0411: 'ja_JP', 0x0412: 'ko_KR' };
const KNOWN = new Set(Object.values(BY_LANG));

function resourceLanguages(exe, types = [4, 5, 6]) {   // 預設看對話框（5）、選單（4）、字串表（6）的語言代號
  const out = new Set();
  try {
    const dv = new DataView(exe.buffer, exe.byteOffset, exe.byteLength), pe = dv.getUint32(0x3c, true), nsec = dv.getUint16(pe + 6, true), osz = dv.getUint16(pe + 20, true), opt = pe + 24;
    const rva = dv.getUint32(opt + (dv.getUint16(opt, true) === 0x20b ? 112 : 96) + 16, true); if (!rva) return out;
    let base = -1;
    for (let i = 0; i < nsec; i++) { const s = opt + osz + i * 40, v = dv.getUint32(s + 12, true), n = Math.max(dv.getUint32(s + 8, true), dv.getUint32(s + 16, true)); if (rva >= v && rva < v + n) base = rva - v + dv.getUint32(s + 20, true); }
    if (base < 0) return out;
    const kids = (off) => { const n = dv.getUint16(off + 12, true) + dv.getUint16(off + 14, true), r = []; for (let i = 0; i < n && i < 4096; i++) r.push([dv.getUint32(off + 16 + i * 8, true), dv.getUint32(off + 20 + i * 8, true)]); return r; };
    for (const [type, t] of kids(base)) if (types.includes(type) && t >>> 31) for (const [, n] of kids(base + (t & 0x7fffffff))) if (n >>> 31) for (const [lang] of kids(base + (n & 0x7fffffff))) out.add(lang);
  } catch (_) { return new Set(); }   // 資源表不完整：當作沒有
  return out;
}
function exeLocale(exe, forced, hint) {
  const f = String(forced || '').trim().replace(/[.@].*$/, '').replace('-', '_');
  if (f) return KNOWN.has(f) ? f : null;
  const pick = (langs) => { const got = new Set([...langs].filter((l) => l !== 0).map((l) => BY_LANG[l] || 'other')); return got.size === 1 && !got.has('other') ? [...got][0] : null; };
  const ui = resourceLanguages(exe);
  if (ui.size) { const r = pick(ui); if (r) return r; }
  // 資源是英文（如 WinZip 自解壓）但路徑/參數有中文：ANSI 路徑轉換需要 Big5，否則 C:\Program Files\漢堂資訊\天地劫 變 ????。
  // 依路徑文字判：假名→ja_JP、諺文→ko_KR、漢字→zh_TW（WINE_LANG 可覆蓋）。
  const h = String(hint || '');
  if (/[\u3040-\u30ff]/.test(h)) return 'ja_JP';
  if (/[\uac00-\ud7af]/.test(h)) return 'ko_KR';
  if (/[\u3400-\u9fff]/.test(h)) return 'zh_TW';
  if (ui.size) return null;
  // 沒有 UI 資源的舊程式（對話框文字寫死在程式碼裡）：退看版本資訊（16）的語言，那是作者宣告的。
  // 圖示（3）不算，語言常是工具預設值。
  return pick(resourceLanguages(exe, [16]));
}
const CODEPAGE = { zh_TW: 950, zh_CN: 936, ja_JP: 932, ko_KR: 949 };
/* user.reg 的 Software\\Wine\\Fonts「Codepages」記著上次的字碼頁；和這次不同時 win32u（update_codepage）會重寫 FontLink\\SystemLink，
 * 把內附中文字型的補字設定蓋掉，所有中文變成方框。所以換字碼頁時這裡一起換，讓它認為已經設定好。 */
function patchCodepages(text, locale) { const cp = CODEPAGE[locale]; return cp ? text.replace(/^"Codepages"="[^"\n]*"/m, '"Codepages"="' + cp + ',' + cp + '"') : text; }
/* 日本遊戲的繁體中文版常留下 Shift-JIS 的全形空白 0x8140（例：魔法少年對話每行開頭）。Big5 裡這一碼是造字區（U+EEB8），沒有字形就畫成方框；
 * 載入 c_950.nls 時把這一碼改對到 U+3000（只改記憶體裡的複本、只改位元組→Unicode 方向）。表格格式見 RtlInitCodePageTable。 */
function patchBig5Space(nls) {
  if (!nls || nls.byteLength < 1024) return nls;
  const out = Uint8Array.from(nls), dv = new DataView(out.buffer), w = (i) => dv.getUint16(i * 2, true);
  try {
    let p = w(0) + 1 + 256; p += 1 + (w(p) ? 256 : 0);   // 單位元組表、可省的字形表
    if (w(1) !== 950 || !w(p)) return nls;
    const off = p + 1, at = off + w(off + 0x81) + 0x40;
    if (w(at) !== 0xeeb8) return nls;
    dv.setUint16(at * 2, 0x3000, true); return out;
  } catch (_) { return nls; }
}
module.exports = { CODEPAGE, patchBig5Space, patchCodepages, exeLocale, resourceLanguages };
