// 差分除錯器腳本：追蹤 NtUserSystemParametersInfo(SPI_GETNONCLIENTMETRICS) 的返回值，印出 NONCLIENTMETRICSW 的關鍵欄位。
// 用法（在 renderer/src/winewasm/wine-native）：
//   DBG=1 M1_INIT=1 M1_EXE=<exe> DBG_BP=<入口位址，見 "DBG start entry="> DBG_SCRIPT=tools/dbg_sysmetrics.js node m0_run.js
'use strict';
const SPI_GETNONCLIENTMETRICS = 0x29;
const hex = (v) => '0x' + (v >>> 0).toString(16);
const i32 = (d, a) => d.read32(a) | 0;

module.exports = {
  onBreak(d, info) {
    if (!d.__armed) {
      d.__armed = true;
      d.traceCall('win32u.dll!NtUserSystemParametersInfo', 4, (s) => console.log('TRACE ' + s), {
        onReturn(d2, args) {
          if ((args[0] >>> 0) !== SPI_GETNONCLIENTMETRICS) return;
          const p = args[2] >>> 0;
          console.log('TRACE nonclient @' + hex(p) + ' cbSize=' + i32(d2, p) + ' iBorderWidth=' + i32(d2, p + 4) +
            ' iCaptionWidth=' + i32(d2, p + 16) + ' iCaptionHeight=' + i32(d2, p + 20));
        },
      });
    }
    return 'continue';
  },
};
