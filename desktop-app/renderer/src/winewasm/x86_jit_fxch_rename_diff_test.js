// §2.326 fxch rename（heuristic 家族）差分測試骨架：fxch 後接讀 st 的 x87 運算、
// push/pop 跨 permutation、gate-fail escape、區塊出口、滿堆疊、finit、fnstsw、pop2。
// rename 實作前 heuristic 開＝現行實體交換行為，本測試須全綠；實作後驗 perm 路徑
// （邏輯→實體映射＋出口物化還原）全狀態（S 全槽含 x87 mirror 64..117）＋記憶體＝直譯。
// node renderer/src/winewasm/x86_jit_fxch_rename_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
const IN = 0x3000, OUT = 0x3100;
const a32 = (a) => [a & 0xff, (a >> 8) & 0xff, (a >> 16) & 0xff, (a >> 24) & 0xff];
const fldM = (a) => [0xd9, 0x05, ...a32(a)];        // fld dword [a]
const fstM = (a) => [0xd9, 0x15, ...a32(a)];        // fst dword [a]
const fstpM = (a) => [0xd9, 0x1d, ...a32(a)];       // fstp dword [a]
const faddM = (a) => [0xd8, 0x05, ...a32(a)];       // fadd dword [a]
const fmulM = (a) => [0xd8, 0x0d, ...a32(a)];       // fmul dword [a]
const fistpM = (a) => [0xdb, 0x1d, ...a32(a)];      // fistp dword [a]
const fldSt = (i) => [0xd9, 0xc0 + i];              // fld st(i)
const fxch = (i) => [0xd9, 0xc8 + i];               // fxch st(i)
const faddSt = (i) => [0xd8, 0xc0 + i];             // fadd st, st(i)
const fmulSt = (i) => [0xd8, 0xc8 + i];             // fmul st, st(i)
const fcomSt = (i) => [0xd8, 0xd0 + i];             // fcom st(i)
const faddp = (i) => [0xde, 0xc0 + i];              // faddp st(i), st
const fmulp = (i) => [0xde, 0xc8 + i];              // fmulp st(i), st
const fstpSt = (i) => [0xdd, 0xd8 + i];              // fstp st(i)
const RET = [0xc3];
const drain = (n) => Array.from({ length: n }, (_, k) => fstpM(OUT + 4 * k)).flat();

const CASES = [
  // fxch1 後 faddp（WinQuake fxchNext 最大宗 de.0s 形狀的同族）
  ['fxch1+faddp', [...fldM(IN), ...fldM(IN + 4), ...fldM(IN + 8), ...fxch(1), ...faddp(1), ...drain(2), ...RET]],
  // fxch2 後 fmul st(2)＋fstp 記憶體
  ['fxch2+fmulSt2', [...fldM(IN), ...fldM(IN + 4), ...fldM(IN + 8), ...fxch(2), ...fmulSt(2), ...drain(3), ...RET]],
  // fxch1 後 fmul/fadd 記憶體運算元
  ['fxch1+fmulM+faddM', [...fldM(IN), ...fldM(IN + 4), ...fxch(1), ...fmulM(IN + 8), ...faddM(IN + 12), ...drain(2), ...RET]],
  // fxch1 後 fld st(1)（push 跨 perm rebase）再 faddp
  ['fxch1+fldSt1', [...fldM(IN), ...fldM(IN + 4), ...fxch(1), ...fldSt(1), ...faddp(1), ...drain(2), ...RET]],
  // fxch1 後 fstp st(2)（store＋pop 跨 perm）
  ['fxch1+fstpSt2', [...fldM(IN), ...fldM(IN + 4), ...fldM(IN + 8), ...fxch(1), ...fstpSt(2), ...drain(2), ...RET]],
  // fxch1 後 fistp 記憶體（db.3m 形狀）
  ['fxch1+fistpM', [...fldM(IN), ...fldM(IN + 4), ...fxch(1), ...fistpM(OUT), ...drain(1), ...RET]],
  // fxch 後 gate fail（Inf mant24=-1）走 escape，物化還原後結果仍精確
  ['fxch1+gateFailInf', [...fldM(IN + 16), ...fldM(IN + 4), ...fxch(1), ...faddSt(1), ...drain(2), ...RET]],
  // fxch 後條件分支區塊出口，兩臂各 fstp（eax0 決定臂）
  ['fxch1+branchExit', [...fldM(IN), ...fldM(IN + 4), ...fxch(1),
    0x83, 0xf8, 0x00,          // cmp eax,0
    0x74, 0x06,                // je +6 -> fstpM(OUT+8) 臂
    ...fstpM(OUT),             // fall 臂（6 bytes）
    0xeb, 0x06,                // jmp +6 跳過 je 臂
    ...fstpM(OUT + 8),         // je 臂（6 bytes）
    ...drain(1), ...RET]],
  // 迴圈內每圈 fxch1＋fmulp（perm 跨 back-edge 出口/入口）
  ['loopFxch', [...fldM(IN), ...fldM(IN + 4),
    0xb9, 30, 0, 0, 0,         // mov ecx,30
    ...fxch(1), ...fldSt(1), ...fmulp(1),   // L: st0*=st1（經 fxch 換位）
    0x49,                      // dec ecx
    0x75, 0xf7,                // jne L (-9)
    ...drain(2), ...RET]],
  // 滿堆疊 8 槽 fxch7＋fxch1 後逐一 fstp
  ['fullStackFxch7', [...Array.from({ length: 8 }, (_, k) => fldM(IN + 4 * (k % 4))).flat(),
    ...fxch(7), ...fxch(1), ...fxch(3), ...drain(8), ...RET]],
  // fxch 後 finit（非 inline，走 escape 前須物化）
  ['fxch1+finit', [...fldM(IN), ...fldM(IN + 4), ...fxch(1), 0xdb, 0xe3, ...fldM(IN + 8), ...drain(1), ...RET]],
  // fxch1 後 fcom st(1)＋fnstsw ax（CC 經 perm 讀正確槽）
  ['fxch1+fcom+fnstsw', [...fldM(IN), ...fldM(IN + 4), ...fxch(1), ...fcomSt(1),
    0xdf, 0xe0,                // fnstsw ax
    0xa3, ...a32(OUT),         // mov [OUT],eax
    ...drain(2), ...RET]],
  // fxch1 後 fucompp（pop2 跨 perm）
  ['fxch1+fucompp', [...fldM(IN), ...fldM(IN + 4), ...fldM(IN + 8), ...fxch(1),
    0xda, 0xe9,                // fucompp
    0xdf, 0xe0, 0xa3, ...a32(OUT), ...drain(1), ...RET]],
];

function run(mode, bytes, eax0) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'heuristic') cpu.jitEnable = 'heuristic';
  new Uint8Array(cpu.buf).set(bytes, PROG);
  const dv = cpu.dv;
  [1.5, -2.25, 3.125, 0.75].forEach((v, k) => dv.setFloat32(IN + 4 * k, v, true));
  dv.setUint32(IN + 16, 0x7f800000, true);   // +Inf（gate fail 案）
  cpu.S.fill(0); cpu.S[0] = eax0; cpu.S[4] = ESP0; dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
let fxchSeen = 0;
for (const [name, bytes] of CASES) {
  for (const eax0 of [0, 1]) {
    const ai = run('interp', bytes, eax0);
    // 語意槽：排除燃料(14)與 f64/m64 mirror(84..116，直譯/JIT 對空槽殘值維護既有差異）；
    // heuristic 對 off 另比全槽（除燃料），rename 漏換 mirror/mask/tag 會被抓到。
    const sem = (c) => Array.from(c.S).filter((_, i) => i !== 14 && (i < 84 || i > 116)).join();
    const full = (c) => Array.from(c.S).filter((_, i) => i !== 14).join();
    let offCpu = null;
    for (const mode of ['off', 'heuristic']) {
      const cpu = run(mode, bytes, eax0);
      if (mode === 'off') offCpu = cpu;
      assert.strictEqual(sem(cpu), sem(ai),
        name + ' ' + mode + ' eax0=' + eax0 + ' S 語意槽（含 x87 cw/sw/tw/mant/se）＝直譯');
      if (mode === 'heuristic')
        assert.strictEqual(full(cpu), full(offCpu),
          name + ' eax0=' + eax0 + ' heuristic S 全槽（含 m64）＝off');
      const mem = (c) => Array.from(new Uint8Array(c.buf, OUT, 0x40)).join();
      assert.strictEqual(mem(cpu), mem(ai), name + ' ' + mode + ' eax0=' + eax0 + ' OUT 記憶體＝直譯');
      if (mode === 'heuristic') {
        const h = cpu.stats.jitBfs && cpu.stats.jitBfs.heuristic;
        assert.ok(h, name + ' heuristic jitBfs 存在');
        fxchSeen += Object.values(h.fxchI || {}).reduce((s, v) => s + v, 0);
        if (h.fxchRenamed !== undefined)
          assert.ok(h.fxchRenamed > 0, name + ' rename 已實作時須有 fxchRenamed 計數');
      }
    }
  }
  console.log('case ok', name);
}
assert.ok(fxchSeen >= CASES.length, 'heuristic 靜態掃描確有 fxch 被編譯 ' + fxchSeen);
console.log('x86_jit_fxch_rename_diff_test: ok, cases', CASES.length, 'fxchSeen', fxchSeen);
