// 錄製與離線重播：合成客體程式（計算、寫記憶體、系統呼叫、巢狀回呼、浮點），直譯與翻譯兩種處理器都要逐事件一致；停止後處理器物件復原。
'use strict';
const assert = require('assert');
const X = require('../x86_subset.js'), J = require('../x86_jit.js'), R = require('./call_rec.js');
const MEM = 0x4000000, ZONE = [0x1000000, 0x3000000], CODE = 0x10000, CB = 0x11000, DATA = 0x20000, TRAP = 0x12000;
const RANGES = () => R.normRanges([[0, 0x80000]]);
const jitOpts = () => ({ jit: true, threshold: 3, jitFactory: J.makeFactory(), jitEnable: 'tiered,regpromo,lazyflags' });
const main = [
  0xbe, 0, 0, 2, 0,                    // mov esi, DATA
  0xb9, 40, 0, 0, 0,                   // mov ecx, 40
  /* L */ 0x51,                        // push ecx
  0xb8, 0, 0, 0, 0,                    // mov eax, 0
  /* I */ 0x01, 0x04, 0x86,            // add [esi+eax*4], eax
  0x40,                                // inc eax
  0x3d, 0, 6, 0, 0,                    // cmp eax, 0x600（跨頁）
  0x75, 0xf5,                          // jne I
  0xdb, 0x06,                          // fild dword [esi]
  0xd9, 0x46, 0x10,                    // fld dword [esi+0x10]
  0xde, 0xc1,                          // faddp
  0xdb, 0x5e, 0x20,                    // fistp dword [esi+0x20]
  0x6a, 7,                             // push 7（參數）
  0xe8, 0, 0, 0, 0,                    // call stub（補位址）
  0x83, 0xc4, 4,                       // add esp, 4
  0x59,                                // pop ecx
  0x49,                                // dec ecx
  0x75, 0xd3,                          // jne L（補）
  0xc3,
];
function build(opts) {
  const cpu = new X.X86Cpu(Object.assign({ memory: new WebAssembly.Memory({ initial: MEM / 65536, maximum: MEM / 65536 }), memBytes: MEM }, opts));
  const u8 = new Uint8Array(cpu.buf), m = main.slice();
  const L = 10, call = m.indexOf(0xe8), jl = m.length - 3;
  new DataView(Uint8Array.from(m).buffer);
  const rel = CB + 0x100 - (CODE + call + 5); for (let i = 0; i < 4; i++) m[call + 1 + i] = (rel >> (8 * i)) & 255;
  m[jl + 1] = (L - (jl + 2)) & 255;
  u8.set(m, CODE);
  u8.set([0xff, 0x05, 0, 4, 2, 0, 0xb8, 0x99, 0, 0, 0, 0xba, 0, 0x20, 1, 0, 0xff, 0xd2], CB);   // 回呼：inc [DATA+0x400]；mov eax,0x99；call TRAP
  u8.set([0xb8, 0x42, 0, 0, 0, 0xba, 0, 0x20, 1, 0, 0xff, 0xd2, 0xc3], CB + 0x100);              // 存根：mov eax,0x42；mov edx,TRAP；call edx；ret
  u8.set([0xcd, 0x2e, 0xc3], TRAP);
  const st = 0x7f000; cpu.S[4] = st; cpu.dv.setUint32(st, X.HALT, true);
  let n = 0;
  cpu.onInt = (vec, c) => {
    const num = c.S[0] >>> 0; n++;
    if (num === 0x99) return X.HALT;
    assert.strictEqual(num, 0x42); assert.strictEqual(c.dv.getUint32((c.S[4] >>> 0) + 8, true), 7);
    c.dv.setUint32(DATA + 0x3000 + 8 * n, n * 3, true); c.dv.setFloat32(DATA + 0x10, n * 1.5, true); u8.fill(n, DATA + 0x5000, DATA + 0x5000 + 300);
    if (n % 5 === 0) {   // 巢狀回呼：保存暫存器、跑客體、還原（同 keUserCallback）
      const saved = Int32Array.from(c.S); c.S[4] = (c.S[4] - 64) | 0;
      const r = c.runSlice(CB, 0x3fffffff); assert.strictEqual(r.reason, 'halt'); c.S.set(saved, 0);
      c.dv.setUint32(DATA + 0x2000, n, true);
    }
    c.S[0] = n; return TRAP + 2;
  };
  return cpu;
}
const drive = (cpu, eip) => { for (;;) { const r = cpu.runSlice(eip, 500); if (r.reason === 'halt') return; eip = r.eip; new Uint8Array(cpu.buf)[DATA + 0x6000]++; } };   // 切片之間宿主也寫記憶體
const digest = (cpu) => require('crypto').createHash('sha256').update(Buffer.from(cpu.buf, 0, 0x80000)).digest('hex');

for (const recJit of [false, true]) {
  const cpu = build(recJit ? jitOpts() : {}), own = Object.keys(cpu).includes('runSlice'), int0 = cpu.onInt;
  let eip = CODE; for (let i = 0; i < 4; i++) eip = cpu.runSlice(eip, 500).eip;   // 先跑一段再開始錄
  const rec = R.start(cpu, { ranges: RANGES, zone: ZONE, yieldMs: 0, names: (n) => (n === 0x42 ? 'NtTest' : null) });
  assert.throws(() => R.start(cpu, {}), /已在錄製/);
  drive(cpu, eip);
  const file = rec.stop(), want = digest(cpu);
  assert.strictEqual(Object.keys(cpu).includes('runSlice'), own); assert.strictEqual(cpu.onInt, int0); assert.strictEqual(cpu.callRec, undefined);
  assert(new Uint8Array(cpu.buf, ZONE[0], 0x100000).every((v) => v === 0), '影子區要清乾淨');
  const r = R.unpack(file); assert(r.meta.stats.traps > 30); assert.strictEqual(r.meta.stats.preempts, 0); assert.strictEqual(r.meta.names[0x42], 'NtTest');
  for (const jit of [false, true]) {
    const p = R.createReplay(X, r, { zone: ZONE, cpu: jit ? jitOpts() : {} }), res = p.run();
    assert.deepStrictEqual(res.mismatch, []); assert.strictEqual(res.events, res.total); assert.strictEqual(res.traps, r.meta.stats.traps);
    assert.strictEqual(digest(p.cpu), want, '重播完的記憶體要和原本那輪相同');
    if (jit) assert(p.cpu.stats.jitCalls > 0);
  }
  // 核對真的抓得到差異：改掉客體碼裡的一個常數、改掉一段宿主寫入
  const broken = R.createReplay(X, r, { zone: ZONE, setup: () => {} }); new Uint8Array(broken.cpu.buf)[CODE + 21]--; assert(broken.run().mismatch.length > 0);
  const ev = R.parseEvents(r.events), w = ev.find((e) => e.k === R.EV.ENTER && e.runs.length > 1); w.runs[0][1] = Buffer.from(w.runs[0][1]); w.runs[0][1][0] ^= 1;
  const hurt = R.createReplay(X, r, { zone: ZONE, events: ev }); hurt.run(); assert.notStrictEqual(digest(hurt.cpu), want);
}
{ // 只記呼叫；錄滿就停
  const cpu = build({}); const rec = R.start(cpu, { mem: 'none', maxTraps: 10 }); drive(cpu, CODE);
  const r = R.unpack(rec.stop()), ev = R.parseEvents(r.events); assert.strictEqual(ev.filter((e) => e.k === R.EV.TRAP).length, 10); assert.strictEqual(ev.find((e) => e.k === R.EV.TRAP).args[1], 7);
  assert.throws(() => R.createReplay(X, r), /不能重播/);
}
console.log('call_rec ok');
