'use strict';
// 擷取檔（capture.js 的輸出）→ 一顆只跑那個函式的處理器。每次 run() 都從錄到的進入狀態開始，跑到離開處停；可用直譯器或翻譯器。
const fs = require('fs'), X = require('../../../x86_subset.js'), J = require('../../../x86_jit.js'), R = require('../../../opt_registry.js');
const NS = 121, SKIP = new Set([12, 13, 14, 31, 118, 119, 120]);
function load(file) {
  const b = fs.readFileSync(file), n = b.readUInt32LE(0), h = JSON.parse(b.toString('utf8', 8, 8 + n)); h.page = (i) => b.subarray(8 + n + i * 4096, 8 + n + i * 4096 + 4096); return h;
}
function machine(h, c, o = {}) {
  const memory = new WebAssembly.Memory({ initial: h.meta.memBytes / 65536, maximum: h.meta.memBytes / 65536 }), u8 = new Uint8Array(memory.buffer);
  const cpu = new X.X86Cpu(Object.assign({ memory, memBytes: h.meta.memBytes, chainEntries: h.meta.cacheEntries, stackFloor: h.meta.stackFloor, pageProt: h.meta.pageProt, onInt: () => X.HALT },
    o.jit === false ? {} : { jit: true, threshold: 2, deferInstr: 0, deferThreshold: 2, jitFactory: (o.J || J).makeFactory(), jitEnable: o.enable || 'tiered,regpromo,lazyflags' }));
  cpu.opt = R.createRegistry(''); for (const id of ['op.search', 'op.guard_merge', 'op.x87_span']) cpu.opt.register({ id, kind: 'compute', site: 'loop', example: '-' });
  cpu.prot.set(Buffer.from(h.prot, 'base64'));
  const image = (m) => { for (let i = 0; i < m.length; i += 2) u8.set(h.page(m[i + 1]), m[i] * 4096); };
  image(c.in.mem); u8[c.end] = 0xcd; u8[c.end + 1] = 3;   // 離開處放中斷指令（只在這份複本裡）
  // 之後每次重跑只還原這個函式寫過的頁
  const inPage = new Map(); for (let i = 0; i < c.in.mem.length; i += 2) inPage.set(c.in.mem[i], c.in.mem[i + 1]); const outPage = new Map(); for (let i = 0; i < c.out.mem.length; i += 2) outPage.set(c.out.mem[i], c.out.mem[i + 1]);
  const dirty = [...new Set([...inPage.keys(), ...outPage.keys()])].filter((p) => inPage.get(p) !== outPage.get(p)), zero = Buffer.alloc(4096);
  const page = (map, p) => (map.has(p) ? h.page(map.get(p)) : zero);
  return {
    cpu, u8, dirty, entry: c.at,
    reset() { for (const p of dirty) u8.set(page(inPage, p), p * 4096); for (let i = 0; i < NS; i++) if (!SKIP.has(i)) cpu.S[i] = c.in.S[i]; cpu._mirrorSnap = null; if (cpu.fpuMirrorIn) cpu.fpuMirrorIn(); },
    run() { this.reset(); const r = cpu.runSlice(c.at, 0x3fffffff); if (r.reason !== 'halt') throw new Error('沒有停在離開處：' + r.reason + ' 0x' + (r.eip >>> 0).toString(16)); return r; },
    /** 和錄到的離開狀態比：回傳不同的位元組 [位址, 應為, 得到]，離開處的中斷指令除外 */
    diff(skipStackBelow) { const l = []; for (const p of dirty) { const w = page(outPage, p); for (let i = 0; i < 4096; i++) if (u8[p * 4096 + i] !== w[i] && p * 4096 + i !== c.end && p * 4096 + i !== c.end + 1 && !(skipStackBelow && p * 4096 + i < skipStackBelow && p * 4096 + i > skipStackBelow - 65536)) l.push([p * 4096 + i, w[i], u8[p * 4096 + i]]); } return l; },
    regs() { const l = []; for (let i = 0; i < 8; i++) if ((cpu.S[i] >>> 0) !== (c.out.S[i] >>> 0)) l.push([i, c.out.S[i] >>> 0, cpu.S[i] >>> 0]); return l; },
  };
}
module.exports = { load, machine, X, J };
