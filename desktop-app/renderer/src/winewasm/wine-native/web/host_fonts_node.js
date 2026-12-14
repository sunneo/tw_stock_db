// Node／Electron 主行程用：從 Windows 字型資料夾讀出 host_fonts.js 列出的檔案（只讀這幾個檔名，不列舉其他檔案）。
// 字型內容只回傳給呼叫端放進記憶體，不寫入資產、repo 或暫存檔。
'use strict';
const fs = require('fs');
const path = require('path');
const { HOST_FONT_FILES } = require('./host_fonts.js');

// dir 預設 %WINDIR%\Fonts。回傳 { 檔名: Uint8Array }，讀不到的檔案略過（回傳的 missing 陣列列出名稱）。
function readHostFonts(dir) {
  const base = dir || path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const files = {}, missing = [];
  for (const f of HOST_FONT_FILES) {
    try { files[f] = new Uint8Array(fs.readFileSync(path.join(base, f))); }
    catch (_) { missing.push(f); }
  }
  return { files, missing };
}

module.exports = { readHostFonts };
