// 系統呼叫表（M1）：從 ntdll 的 Nt／Zw 匯出存根推出「號碼 ↔ 名稱」與分派點（__wine_syscall 的 jmp slot），不硬寫。
// ntdll 的 Nt 存根形式（Wine 10，i386）：b8 <num>（mov eax,num）；ba <dispatcher>（mov edx,dispatcher）；ff d2（call *edx）。
// 分派點本身是 ff 25 <slot>（jmp *slot）；slot 在載入後由我們寫成陷阱位址。
'use strict';

function deriveSyscalls(cpu, ntdll) {
  const dv = cpu.dv;
  const byNum = new Map(), byName = {};
  let dispatcher = null;
  for (const [name, addr] of Object.entries(ntdll.exports)) {
    if (!/^(Nt|Zw)[A-Z]/.test(name)) continue;
    if (dv.getUint8(addr) !== 0xb8 || dv.getUint8(addr + 5) !== 0xba || dv.getUint8(addr + 10) !== 0xff || dv.getUint8(addr + 11) !== 0xd2) continue;
    const num = dv.getUint32(addr + 1, true), disp = dv.getUint32(addr + 6, true);
    if (dispatcher === null) dispatcher = disp;
    else if (dispatcher !== disp) throw new Error('系統呼叫表：存根的分派點不一致（' + name + '）');
    const nt = name.replace(/^Zw/, 'Nt');
    if (!byNum.has(num)) byNum.set(num, nt);
    byName[nt] = num;
  }
  if (dispatcher === null) throw new Error('系統呼叫表：ntdll 沒有可推導的 Nt 存根');
  if (dv.getUint8(dispatcher) !== 0xff || dv.getUint8(dispatcher + 1) !== 0x25)
    throw new Error('系統呼叫表：分派點不是 jmp *slot');
  return { dispatcher, slot: dv.getUint32(dispatcher + 2, true), byNum, byName };
}

module.exports = { deriveSyscalls };
