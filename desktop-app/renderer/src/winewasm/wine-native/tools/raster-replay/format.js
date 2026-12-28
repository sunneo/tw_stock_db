'use strict';
/* 錄製與重播共用。紀錄種類：
 *  {k:'burst',t,b}                      一段連續錄製的開始（影子重置，之後的 fb／z 第一筆是整張）
 *  {k:'fb'|'z',id,row,y,rows,full?}+資料  客體寫進畫面／深度緩衝的列段（id＝客體位址，row＝一列位元組數）
 *  {k:'tex',h}+資料                      貼圖內容（內容相同只存一次）
 *  {k:'draw',op,t,p(77字組),h,px,tex?,vb,ib,fbh,zh}+頂點‖索引‖矩陣   一次繪圖；fbh／zh＝當時畫完的雜湊
 *  {k:'blit'|'clear'|'present'|'cmd',op,t,p(18字組),r}   2D/呈現指令（ring 與直接敲門）；{k:'frame',i,t} present 後的幀切分 */
const MAGIC = 0x46415253, BATCH_MAGIC = 0x42415253;
function fnv32(buf) {   // 以字組計的 FNV-1a
  const n = buf.length >>> 2;
  let h = 0x811c9dc5 | 0;
  if (buf.byteOffset & 3) { for (let i = 0; i < n; i++) h = Math.imul(h ^ buf.readUInt32LE(i * 4), 16777619); }
  else { const w = new Uint32Array(buf.buffer, buf.byteOffset, n); for (let i = 0; i < n; i++) h = Math.imul(h ^ w[i], 16777619); }
  return h >>> 0;
}
module.exports = { MAGIC, BATCH_MAGIC, fnv32 };
