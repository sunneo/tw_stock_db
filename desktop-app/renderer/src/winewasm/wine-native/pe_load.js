// PE32（i386）載入器（M0）：解析標頭、映射節、套用基底重定位、解析匯入（依 DLL 名稱與函式名稱對到已載入模組的匯出）。
// 只處理 M0 需要的部分：沒有 TLS、沒有延遲匯入、沒有綁定匯入。內容一律寫進 x86 客體記憶體（cpu.buf）。
'use strict';

function parsePE(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
  if (u16(0) !== 0x5a4d) throw new Error('PE：不是 MZ 檔');
  const pe = u32(0x3c);
  if (u32(pe) !== 0x4550) throw new Error('PE：缺少 PE 簽章');
  const nsec = u16(pe + 6), optSize = u16(pe + 20), opt = pe + 24;
  if (u16(opt) !== 0x10b) throw new Error('PE：只支援 PE32（i386）');
  const dir = (i) => ({ rva: u32(opt + 96 + i * 8), size: u32(opt + 96 + i * 8 + 4) });
  const info = {
    entryRva: u32(opt + 16), imageBase: u32(opt + 28), sizeOfImage: u32(opt + 56), sizeOfHeaders: u32(opt + 60),
    exportDir: dir(0), importDir: dir(1), relocDir: dir(5), sections: [], buf,
  };
  for (let i = 0; i < nsec; i++) {
    const s = opt + optSize + i * 40;
    info.sections.push({ va: u32(s + 12), vsize: u32(s + 8), raw: u32(s + 20), rawSize: u32(s + 16) });
  }
  return info;
}

// 把 PE 映射到客體記憶體 base；回傳 { base, entry, exports（名稱 → 客體位址）, imageBase }
// modules：已載入的模組（小寫 DLL 名稱 → { exports }）；匯入缺項時丟錯（不默默略過）。
function loadImage(cpu, buf, base, modules, opts = {}) {
  // opts.mapped：映像已由別處（Unix 側 virtual.c 的真映射）放進記憶體並重定位、綁定好；只解析匯出表，不寫記憶體
  const info = parsePE(buf);
  const mem = new Uint8Array(cpu.buf);
  const dv = cpu.dv;
  const u32 = (a) => dv.getUint32(a, true);
  const cstr = (a) => { let e = a; while (mem[e]) e++; return Buffer.from(mem.subarray(a, e)).toString('latin1'); };
  if (base + info.sizeOfImage > mem.length) throw new Error('PE：客體記憶體不足，無法映射 ' + info.sizeOfImage.toString(16) + ' 位元組');
  if (!opts.mapped) {
  mem.set(buf.subarray(0, Math.min(info.sizeOfHeaders, buf.length)), base);
  for (const s of info.sections) {
    const n = Math.min(s.rawSize, buf.length - s.raw);
    if (n > 0) mem.set(buf.subarray(s.raw, s.raw + n), base + s.va);
  }
  }
  // 基底重定位（HIGHLOW，type 3）
  const delta = (base - info.imageBase) >>> 0;
  if (!opts.mapped && delta !== 0 && info.relocDir.size) {
    for (let p = base + info.relocDir.rva, end = p + info.relocDir.size; p < end;) {
      const page = u32(p), blk = u32(p + 4);
      for (let e = p + 8; e < p + blk; e += 2) {
        const v = dv.getUint16(e, true), typ = v >>> 12;
        if (typ === 3) { const a = base + page + (v & 0xfff); dv.setUint32(a, (u32(a) + delta) >>> 0, true); }
      }
      p += blk;
    }
  }
  // 匯出表
  const exports = {};
  const ed = info.exportDir;
  if (ed.size) {
    const e = base + ed.rva;
    const nNames = u32(e + 24), aof = base + u32(e + 28), aon = base + u32(e + 32), aono = base + u32(e + 36);
    for (let i = 0; i < nNames; i++) {
      const name = cstr(base + u32(aon + 4 * i));
      const ord = dv.getUint16(aono + 2 * i, true);
      exports[name] = base + u32(aof + 4 * ord);
    }
  }
  // 匯入表（只支援名稱匯入；IAT 寫成客體位址）
  const id = info.importDir;
  if (id.size && !opts.mapped) {
    for (let d = base + id.rva; u32(d + 12) !== 0; d += 20) {
      const dll = cstr(base + u32(d + 12)).toLowerCase();
      const mod = modules[dll];
      if (!mod) throw new Error('PE：缺少 DLL ' + dll);
      const oft = u32(d) || u32(d + 16), ft = base + u32(d + 16);
      for (let i = 0; ; i++) {
        const th = u32(base + oft + 4 * i);
        if (th === 0) break;
        if (th & 0x80000000) throw new Error('PE：不支援以序號匯入');
        const name = cstr(base + (th & 0x7fffffff) + 2);
        // 與原生一致：名稱必須完全相同（不剝 stdcall 的 @N）；對不到就丟錯，不寬鬆綁定
        const target = mod.exports[name];
        if (target === undefined) throw new Error('PE：無法解析匯入 ' + dll + '!' + name);
        dv.setUint32(ft + 4 * i, target, true);
      }
    }
  }
  return { base, entry: base + info.entryRva, exports, imageBase: info.imageBase, sizeOfImage: info.sizeOfImage };
}

module.exports = { parsePE, loadImage };
