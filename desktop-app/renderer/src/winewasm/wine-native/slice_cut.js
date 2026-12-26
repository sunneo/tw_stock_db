'use strict';
/* 主執行緒的切片該停在哪裡（即時執行時約每 1 毫秒停一次，跑其他執行緒、讓出事件迴圈、推進時間）。
 * 每次都停在同一段空轉迴圈的同一處的話，客體可能永遠看不到時間經過：Diablo II 選單一圈取兩次 GetTickCount，
 * 停點剛好固定在兩次之間，算出來的經過時間都是 0，畫面不再更新。所以：
 *   有系統呼叫的程式：到時間後，下一次系統呼叫一返回就停（時間的跳動落在系統呼叫裡，和真機相近）。
 *   已經 WAIT_MS 沒有系統呼叫（純運算、只讀共用記憶體裡的時間）：切片用完就停，切片長短每次不同，避免固定停在同一處。
 *   CUT_MS 要小：其他執行緒（音樂補料）滿 40 毫秒才輪到，停點太疏會讓它們一再晚幾毫秒，緩衝變薄。
 *   無論如何 MAX_MS 內一定停（例如系統呼叫都發生在不能停的巢狀回呼裡）。 */
const CUT_MS = 1, WAIT_MS = 10, MAX_MS = 40;
function createSliceCut(now = Date.now) {
  let last = now(), lastSys = 0, armed = true, hit = false, instr = 0, k = 0;
  return {
    /** 即時存檔用：停點規則的全部狀態（時間是 now() 的讀數，讀檔會把時鐘平移回來） */
    getState: () => ({ last, lastSys, armed, hit, instr, k }), setState(s) { ({ last, lastSys, armed, hit, instr, k } = s); },
    /** 主執行緒每次系統呼叫（最外層）呼叫一次；回傳 true＝請把切片額度歸零，這次系統呼叫返回後就停 */
    sys() { const t = now(); lastSys = t; if (!armed || t - last < CUT_MS) return false; armed = false; return hit = true; },
    /** 這次切片的指令額度 */
    budget(base) { k = (k + 73) % 199; return base + k; },
    /** 一段切片跑完（n＝額度）；回傳 0＝接著跑，否則是可以停的地方，回傳上次停下以來累計的指令數 */
    end(n) {
      instr += n; const t = now(), h = hit; hit = false;
      if (!h && (t - last < CUT_MS || (t - lastSys < WAIT_MS && t - last < MAX_MS))) { armed = true; return 0; }
      const r = instr; instr = 0; last = t; armed = true; return r;
    },
  };
}
module.exports = { createSliceCut, CUT_MS, WAIT_MS, MAX_MS };
