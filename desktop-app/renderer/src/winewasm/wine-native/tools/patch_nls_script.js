// DBG_SCRIPT 範例（修補 API 的執行期驗證）：在入口斷點把覆蓋層中的 locale.nls 換成修補內容，之後照常續跑。
//   PATCH_MODE=same（預設）：換成與原檔相同的內容 → 應與未修補時一樣通過（證明修補路徑本身不改行為）。
//   PATCH_MODE=flip：翻轉第 0 個位元組（ntdll 可能不讀它，未必失敗）。
//   PATCH_MODE=trunc：截成 100 位元組 → 應失敗（證明修補確實被讀到）。
//
// 用法（在 wine-native 目錄）：
//   DBG=1 M1_INIT=1 DBG_BP=0x1011ac0 DBG_SCRIPT=tools/patch_nls_script.js node m0_run.js
//   （入口位址由 `DBG start entry=` 行取得；0x1011ac0 為目前 LdrInitializeThunk）
'use strict';

const fs = require('fs');
const path = require('path');
const { WSL_NLS_TREE } = require('../host_overlay.js');

module.exports = {
  onBreak(dbg, info) {
    if (dbg.__patchedOnce) return 'continue';   // 只在第一次斷點修補
    dbg.__patchedOnce = true;
    const mode = process.env.PATCH_MODE || 'same';
    let bytes = fs.readFileSync(path.join(WSL_NLS_TREE, 'locale.nls'));
    if (mode === 'flip') { bytes = Buffer.from(bytes); bytes[0] ^= 0xff; }
    if (mode === 'trunc') bytes = bytes.subarray(0, 100);
    dbg.ctx.patchFile('/usr/share/wine/nls/locale.nls', bytes);
    console.log('PATCH locale.nls mode=' + mode + ' size=' + bytes.length + ' 於 eip ' + '0x' + info.eip.toString(16));
    return 'continue';
  },
};
