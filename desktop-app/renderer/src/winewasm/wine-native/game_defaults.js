'use strict';
/* 有些遊戲靠安裝程式或顯示卡檢測程式先寫好登錄檔才肯用 Direct3D；這裡補上同樣的預設值。
 * 只補缺的值；使用者自己改過的（保存的 C 槽變更）在這之後才套上，永遠優先。 */
const esc = (s) => s.replace(/\\/g, '\\\\');
const DEVICE = 'WebGL2 Display Adapter';   // 和 ddraw 轉接層 GetDeviceIdentifier 的 szDescription 一致
/* Diablo II：D2Direct3D.dll 讀不到 DeviceName 或 dwFlags 就當作不能用，-d3d 一啟動就退出（原本由遊戲附的檢測程式寫）。
 * dwFlags 位元 0＝用主要顯示卡（不必再給 GUID 值），位元 4＝用伽瑪控制（不開會偏暗約三成）。 */
const USER = [['Software\\Blizzard Entertainment\\Diablo II\\VideoConfig', { DeviceName: '"' + DEVICE + '"', dwFlags: 'dword:00000011' }]];
function addGameDefaults(reg) {
  for (const [key, vals] of USER) {
    const m = new RegExp('^\\[' + esc(esc(key)) + '\\][^\\n]*\\n(?:#[^\\n]*\\n)*', 'im').exec(reg);
    const at = m ? m.index + m[0].length : -1, end = m ? reg.indexOf('\n[', at - 1) : -1, body = m ? reg.slice(at, end < 0 ? reg.length : end + 1).toLowerCase() : '';
    const add = Object.entries(vals).filter(([k]) => !('\n' + body).includes('\n"' + k.toLowerCase() + '"=')).map(([k, v]) => '"' + k + '"=' + v + '\n').join('');
    if (!add) continue;
    reg = m ? reg.slice(0, at) + add + reg.slice(at) : reg.replace(/\n?$/, '\n') + '\n[' + esc(key) + '] 1796898808\n' + add;
  }
  return reg;
}
module.exports = { addGameDefaults, DEVICE };
