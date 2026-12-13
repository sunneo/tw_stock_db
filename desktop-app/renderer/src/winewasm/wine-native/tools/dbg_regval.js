// 差分除錯器腳本：追蹤 NtQueryValueKey 的值名稱與返回資料（REG_SZ／DWORD 等），用來查登錄值的讀取結果是否與原生一致。
// 名稱篩選：DBG_REGNAME（子字串，預設 Caption）。
// 用法（在 renderer/src/winewasm/wine-native）：
//   DBG=1 M1_INIT=1 M1_EXE=<exe> DBG_BP=<入口> DBG_SCRIPT=tools/dbg_regval.js DBG_REGNAME=Caption node m0_run.js
'use strict';
const hex = (v) => '0x' + (v >>> 0).toString(16);
const FILTER = process.env.DBG_REGNAME ?? 'Caption';

function ustr(d, p) {
  const len = d.cpu.dv.getUint16(p, true), buf = d.read32(p + 4);
  let s = '';
  for (let i = 0; i < len; i += 2) s += String.fromCharCode(d.cpu.dv.getUint16(buf + i, true));
  return s;
}

module.exports = {
  onBreak(d, info) {
    if (!d.__armed) {
      d.__armed = true;
      d.traceCall('ntdll.dll!NtQueryValueKey', 6, (s) => console.log('TRACE ' + s), {
        onReturn(d2, args) {
          const name = ustr(d2, args[1] >>> 0);
          if (!name.includes(FILTER)) return;
          const status = d2.cpu.S[0] >>> 0;
          const infoP = args[3] >>> 0;
          // KEY_VALUE_PARTIAL_INFORMATION：TitleIndex(0) Type(4) DataLength(8) Data(12)
          const type = d2.read32(infoP + 4), dlen = d2.read32(infoP + 8);
          let data = '';
          if (type === 1 || type === 2) { for (let i = 0; i + 1 < dlen; i += 2) data += String.fromCharCode(d2.cpu.dv.getUint16(infoP + 12 + i, true)); }
          else data = hex(d2.read32(infoP + 12));
          console.log('TRACE value "' + name + '" status=' + hex(status) + ' type=' + type + ' len=' + dlen + ' data=' + JSON.stringify(data));
        },
      });
    }
    return 'continue';
  },
};
