// 使用者本機字型（Windows 內建的 Consolas、微軟正黑體、新細明體）的覆蓋層與 Wine 字型替換（純函式，無 Node 依賴；會被打包進 Worker）。
// 授權與散布：這些是 Microsoft 字型，不進資產、不進 repo、不上傳。字型檔由宿主在執行期讀取（桌面版＝主行程讀使用者自己的 %WINDIR%\Fonts），
// 只放在記憶體的覆蓋層裡；讀不到就不掛，行為與只有開源字型時相同。
'use strict';

// 要讀的檔案（Windows 字型資料夾內的檔名）。粗體變體未載入（Wine 會合成粗體），以控制記憶體與載入時間。
const HOST_FONT_FILES = ['consola.ttf', 'msjh.ttc', 'mingliu.ttc'];

// 家族名 → 檔名（家族名需與字型檔內的名稱一致；由 probe_font_enum 實測確認）
const FAMILY_FILE = { 'Consolas': 'consola.ttf', 'Microsoft JhengHei': 'msjh.ttc', 'PMingLiU': 'mingliu.ttc' };

// Wine 的 FontSubstitutes（HKLM\Software\Microsoft\Windows NT\CurrentVersion\FontSubstitutes）：要替換的名稱 → 家族名
const SUBST = {
  'System': 'Microsoft JhengHei',                    // DC 預設字型（GDI stock 的 System；g0 的 TextOut 用它）
  'MS Shell Dlg': 'Microsoft JhengHei',          // 預設 UI（對話框、功能表；原本經 Tahoma 再替換）
  'MS Shell Dlg 2': 'Microsoft JhengHei',
  'Tahoma': 'Microsoft JhengHei',
  'Microsoft Sans Serif': 'Microsoft JhengHei',
  'Courier New': 'Consolas',                     // 等寬
  'Lucida Console': 'Consolas',
  'Fixedsys': 'Consolas',
  'Terminal': 'Consolas',
  'Times New Roman': 'PMingLiU',                 // 襯線
  'Times': 'PMingLiU',
};
const SUBST_KEY = 'Software\\Microsoft\\Windows NT\\CurrentVersion\\FontSubstitutes';

// files：{ 檔名: Uint8Array }。回傳要掛到 /usr/share/fonts 的樹（只含實際有讀到的檔案）。
function hostFontTree(files) {
  const out = {};
  for (const f of HOST_FONT_FILES) if (files && files[f]) out[f] = files[f];
  return out;
}

// 只替換「對應檔案已讀到」的家族；已存在的值名就改值，不存在的值名插在該鍵的最後一個值之後（避免重複鍵）。
// text：system.reg 的文字內容。回傳修改後的文字。
function patchFontSubstitutes(text, files) {
  const have = (fam) => !!(files && files[FAMILY_FILE[fam]]);
  const map = {};
  for (const [name, fam] of Object.entries(SUBST)) if (have(fam)) map[name] = fam;
  if (!Object.keys(map).length) return text;
  const lines = text.split('\n');
  const header = '[' + SUBST_KEY.replace(/\\/g, '\\\\') + ']';
  const i = lines.findIndex((l) => l.startsWith(header));
  const val = (n) => '"' + n + '"="' + map[n] + '"';
  if (i < 0) {
    lines.push('', header + ' 0', ...Object.keys(map).map(val), '');
    return lines.join('\n');
  }
  let end = i + 1;
  while (end < lines.length && !lines[end].startsWith('[')) end++;
  const seen = new Set();
  let last = i;
  for (let j = i + 1; j < end; j++) {
    if (lines[j].trim() !== '') last = j;
    const m = /^"([^"]+)"=/.exec(lines[j]);
    if (m && Object.prototype.hasOwnProperty.call(map, m[1])) { lines[j] = val(m[1]); seen.add(m[1]); }
  }
  const add = Object.keys(map).filter((n) => !seen.has(n)).map(val);
  lines.splice(last + 1, 0, ...add);
  return lines.join('\n');
}

// 內附字型裡與 Windows 字型同寬同高的對應（Liberation 就是照這三套的字寬做的）。沒有這組替換時，Wine 找不到 Times New Roman 會落到
// 中日韓字型，字高多三成：對話框是用字型尺寸換算大小的，Diablo 分享版的標題因此變成 704×634（應為 640×482），storm.dll 的跳躍表只做到 640 寬，
// 讀到表外就當掉。登錄檔已有指定、或那套字型真的存在時不動。
const OPEN_SUBST = { 'Times New Roman': ['Liberation Serif', 'LiberationSerif-Regular.ttf'], 'Arial': ['Liberation Sans', 'LiberationSans-Regular.ttf'], 'Courier New': ['Liberation Mono', 'LiberationMono-Regular.ttf'] };
// text：system.reg；fontTree：會掛到 /usr/share/fonts 的檔案
function addOpenSubstitutes(text, fontTree) {
  const lines = text.split('\n'), i = lines.findIndex((l) => l.startsWith('[' + SUBST_KEY.replace(/\\/g, '\\\\') + ']')); if (i < 0) return text;
  let end = i + 1, last = i; for (; end < lines.length && !lines[end].startsWith('['); end++) if (lines[end].trim() !== '') last = end;
  const body = lines.slice(i + 1, end), add = [];
  for (const [name, [fam, file]] of Object.entries(OPEN_SUBST)) if (fontTree && fontTree[file] && !body.some((l) => l.toLowerCase().startsWith('"' + name.toLowerCase() + '"='))) add.push('"' + name + '"="' + fam + '"');
  lines.splice(last + 1, 0, ...add); return lines.join('\n');
}

module.exports = { OPEN_SUBST, addOpenSubstitutes, HOST_FONT_FILES, FAMILY_FILE, SUBST, hostFontTree, patchFontSubstitutes };
