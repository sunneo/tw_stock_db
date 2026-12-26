'use strict';
/* 主控台的位元組 ↔ 文字（WriteFile／printf 寫進來的、ReadFile／scanf 讀走的）。
 * 程式自己設過字碼頁就照它的。沒設過時：能解成 UTF-8 的當 UTF-8（新編的程式多半直接印 UTF-8），否則用預設字碼頁（繁體中文 950 等）。
 * 一個位元組一個位元組寫的程式也要對，所以沒湊完的字先留著。 */
const NAME = { 950: 'big5', 936: 'gbk', 932: 'shift_jis', 949: 'euc-kr', 1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254', 866: 'ibm866', 874: 'windows-874', 65001: 'utf-8' };
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
const DBCS = new Set([950, 936, 932, 949]);
const tables = new Map();
function table(cp) {   // 反查表：字 → 位元組
  let t = tables.get(cp); if (t) return t;
  const enc = new Map(), wide = new Set(); t = { enc, wide };
  if (DBCS.has(cp)) {
    const d = new TextDecoder(NAME[cp], { fatal: true }), b = new Uint8Array(2);
    for (let hi = 0x81; hi < 0xff; hi++) for (let lo = 0x40; lo < 0xff; lo++) { b[0] = hi; b[1] = lo; let s; try { s = d.decode(b); } catch (_) { continue; } if (s.length === 1 && s.charCodeAt(0) >= 128 && !enc.has(s)) { enc.set(s, [hi, lo]); wide.add(s.charCodeAt(0)); } }
    for (let c = 0x80; c < 0x100; c++) { try { const s = d.decode(new Uint8Array([c])); if (s.length === 1 && !enc.has(s)) enc.set(s, [c]); } catch (_) { /* 前導位元組 */ } }
  } else if (NAME[cp]) { const d = new TextDecoder(NAME[cp]); for (let c = 0x80; c < 0x100; c++) enc.set(d.decode(new Uint8Array([c])), [c]); }
  else for (let c = 0x80; c < 0x100; c++) enc.set(CP437[c - 128], [c]);
  tables.set(cp, t); return t;
}
class ConsoleCodec {
  constructor(defaultCp) { this.def = defaultCp; this.inputSet = this.outputSet = false; this.auto = null; this.tail = []; }
  reset() { this.tail = []; this.auto = null; }
  wideSet(core) { const cp = this.outputSet ? core.outputCp : this.auto === 'cp' ? this.def : 0; return DBCS.has(cp) ? table(cp).wide : null; }
  /* 從 b[i] 開始看一個字：{ n } 位元組數、{ wait } 還沒湊完 */
  utf8At(b, i) {
    const c = b[i], n = c >= 0xf0 && c < 0xf5 ? 4 : c >= 0xe0 && c < 0xf0 ? 3 : c >= 0xc2 && c < 0xe0 ? 2 : 0; if (!n) return null;
    for (let k = 1; k < n; k++) { if (i + k >= b.length) return { wait: true, n }; if ((b[i + k] & 0xc0) !== 0x80) return null; }
    return { n };
  }
  decode(core, bytes) {
    const b = this.tail.length ? Uint8Array.from([...this.tail, ...bytes]) : bytes; this.tail = [];
    const cp = this.outputSet ? core.outputCp : this.def; let out = '', i = 0, run = 0;
    const flush = (to) => { for (; run < to; run++) out += String.fromCharCode(b[run]); };
    const utf = (n) => { out += new TextDecoder('utf-8').decode(b.subarray(i, i + n)); i += n; run = i; };
    const legacy = () => {   // 回傳 false＝沒湊完
      if (DBCS.has(cp)) {
        const lead = (b[i] >= 0x81 && b[i] <= 0xfe) && !(cp === 932 && b[i] >= 0xa1 && b[i] <= 0xdf);
        if (lead && i + 1 >= b.length) return false;
        const n = lead && b[i + 1] >= 0x40 ? 2 : 1; out += new TextDecoder(NAME[cp]).decode(b.subarray(i, i + n)); i += n;
      } else if (NAME[cp]) { out += new TextDecoder(NAME[cp]).decode(b.subarray(i, i + 1)); i++; } else { out += CP437[b[i] - 128]; i++; }
      run = i; return true;
    };
    while (i < b.length) {
      if (b[i] < 128) { i++; continue; }
      flush(i);
      const u = this.outputSet && cp !== 65001 ? null : this.utf8At(b, i);
      // 兩個位元組的 UTF-8 會和 Big5 常用字、437 的框線（C9 BB 等）撞在一起，還沒確定是 UTF-8 時不採信
      const trust = u && (this.outputSet || this.auto === 'utf8' || u.n > 2);
      if (trust && u.wait) { this.tail = [...b.subarray(i)]; return out; }
      if (trust) { if (!this.outputSet) this.auto = 'utf8'; utf(u.n); continue; }
      if (cp === 65001) { out += '\ufffd'; i++; run = i; continue; }
      if (!legacy()) { this.tail = [...b.subarray(i)]; return out; }
      if (!this.outputSet) this.auto = 'cp';
    }
    flush(i); return out;
  }
  /* WriteConsoleW 送來的字全都小於 0x100：是 C 執行庫（C 語系的 printf）把每個位元組原樣放大成一個字，還原成位元組再解。
   * 真的只寫西歐字母的 WriteConsoleW 分不出來，會照字碼頁解。 */
  widened(core, text) {
    let hi = this.tail.length > 0; for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c > 255) { const t = String.fromCharCode(...this.tail); this.tail = []; return { text: t + text }; } if (c > 127) hi = true; }
    return hi ? { text: this.decode(core, Uint8Array.from(text, (c) => c.charCodeAt(0))), bytes: true } : { text };
  }
  encode(core, text) {
    let cp = this.inputSet ? core.inputCp : this.auto === 'utf8' ? 65001 : this.def;
    if (/^[\x00-\x7f]*$/.test(text)) return Uint8Array.from(text, (c) => c.charCodeAt(0));
    if (cp === 65001) return new TextEncoder().encode(text);
    const t = table(cp).enc, out = []; for (const c of text) { if (c.charCodeAt(0) < 128) out.push(c.charCodeAt(0)); else out.push(...(t.get(c) || [63])); } return Uint8Array.from(out);
  }
}
module.exports = { ConsoleCodec, DBCS };
