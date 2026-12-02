'use strict';
// 找出能實際執行的 Python 直譯器：優先 python3（Linux／mac 慣用），python3 不能執行時（例如 Windows 的 Store 別名，exit 9009）退回 python。
// 兩個都不能執行時回傳 'python3'，讓呼叫端照舊失敗並顯示原因（不靜默）。
const cp = require('child_process');

function detectPython() {
  for (const c of ['python3', 'python']) {
    const r = cp.spawnSync(c, ['-I', '-c', 'import sys; sys.exit(0)'], { windowsHide: true, encoding: 'utf8' });
    if (!r.error && r.status === 0) return c;
  }
  return 'python3';
}

module.exports = { PYTHON: detectPython() };
