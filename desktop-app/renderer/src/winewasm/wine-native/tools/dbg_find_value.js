// 差分除錯器腳本（兩段式）：NtUserCallOneParam 回傳可疑值時，掃描客體記憶體找出「仍存放這個值」的位址，印出來。
// 第二段：把印出的位址交給 DBG_WATCH（從頭 watch），就能看到是哪一條指令寫入（eip）。
// 用法（在 renderer/src/winewasm/wine-native）：
//   DBG=1 M1_INIT=1 M1_EXE=<exe> DBG_BP=<入口> DBG_SCRIPT=tools/dbg_find_value.js \
//        DBG_FIND_SM=4 node m0_run.js
//   DBG_FIND_SM：要追的 GetSystemMetrics 索引（預設 4＝SM_CYCAPTION）。
'use strict';
const hex = (v) => '0x' + (v >>> 0).toString(16);
const WANT = parseInt(process.env.DBG_FIND_SM || '4', 10);

module.exports = {
  onBreak(d, info) {
    if (!d.__armed) {
      d.__armed = true;
      d.traceCall('win32u.dll!NtUserCallOneParam', 2, (s) => console.log('TRACE ' + s), {
        onReturn(d2, args) {
          if ((args[0] >>> 0) !== WANT) return;
          const v = d2.cpu.S[0] >>> 0;
          console.log('TRACE SM ' + WANT + ' 回傳 ' + hex(v) + '（' + (v | 0) + '），掃描記憶體…');
          const w32 = d2.modules().find((m) => m.name === 'win32u.dll'); const lo = w32 ? w32.base : 0x00100000, hi = w32 ? w32.base + w32.size : 0x01FD0000;   // 掃 win32u 映像（.data/.bss）；找不到模組才退回低位址範圍
          const dv = d2.cpu.dv;
          const hits = [];
          for (let a = lo; a + 4 <= hi && hits.length < 64; a += 4) { const w = dv.getUint32(a, true); if (w === v || w === ((v - 1) >>> 0)) hits.push(a); }
          console.log('TRACE hits ' + hits.length + ': ' + hits.map(hex).join(' '));
          console.log('TRACE symbol SPI=' + hex(d2.symbol('win32u.dll!NtUserSystemParametersInfo') || 0) + ' SPIForDpi=' + hex(d2.symbol('win32u.dll!NtUserSystemParametersInfoForDpi') || 0));
          const seen = [...new Set(d2.trace.slice(-400).map((t) => t.eip))];
          console.log('TRACE 最近 400 步經過的不同 eip：' + seen.slice(0, 60).map(hex).join(' '));
        },
      });
    }
    return 'continue';
  },
};
