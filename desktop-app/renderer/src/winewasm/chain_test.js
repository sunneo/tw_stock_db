// node renderer/src/winewasm/chain_test.js
// B1 串接測試：兩個互相靜態跳躍的區塊（L1 →jmp→ L2 →jne→ L1）。
// 每次轉移都是靜態目標，應該直接串接；超過深度上限就回分派器。結果必須與直譯一致。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');

let ok = 0;
const check = (c, m) => { assert.ok(c, m); ok++; };
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;

// 程式：mov eax,0 ; mov ecx,N ; L1: add eax,ecx ; dec ecx ; jmp L2 ; L2: cmp ecx,0 ; jne L1 ; ret
function program(N) {
  const a = new W.Asm(PROG);
  a.movi('eax', 0);
  a.movi('ecx', N);
  a.label('L1');
  a.addrr('eax', 'ecx');
  a.dec('ecx');
  a.jcc8(-1, 'L2');
  a.label('L2');
  a.cmpri8('ecx', 0);
  a.jcc8(5, 'L1');     // jne
  a.ret();
  const { bytes } = a.finish();
  return { bytes, L1: a.labels.L1, L2: a.labels.L2 };
}

function run(cpu, bytes) {
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu.run(PROG);
}

for (const N of [1, 2, 37, 1000, 5000]) {
  const { bytes, L1, L2 } = program(N);
  const ai = new X.X86Cpu({ memBytes: MEM });
  // §2.430：複合函式合併（B2）自 §2.287 起由 jitEnable=superblock 閘控，裸 CPU 預設全關
  // 只會把 L2 編成獨立表項（結果仍正確）；本測試驗 B2 合併，故明開 superblock。
  const bj = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitEnable: 'superblock', jitFactory: J.makeFactory() });
  run(ai, bytes);
  run(bj, bytes);
  check(bj.S[0] === (W.refSum(N) | 0), 'N=' + N + ': JIT 結果＝JS 參考');
  check(bj.S[0] === ai.S[0], 'N=' + N + ': JIT 結果＝直譯');
  check(Array.from(bj.S.slice(0, 12)).join() === Array.from(ai.S.slice(0, 12)).join(), 'N=' + N + ': CPU 狀態一致');
  if (N >= 37) {
    // B2：L2 與 L1 合成同一個複合函式，只有進入點 L1 發佈到串接表；L2 沒有獨立的表項
    const s0 = bj.slotIdx.get(0x1000);   // 程式起點 PROG 是唯一的進入點
    check(s0 !== undefined && bj.table.get(s0) !== null, 'N=' + N + ': PROG 已發佈到串接表（複合函式）');
    check(!bj.slotIdx.has(L1) && !bj.slotIdx.has(L2), 'N=' + N + ': L1、L2 併入複合函式，沒有獨立的表項');
    check(bj.stats.compiled >= 1, 'N=' + N + ': 有編譯複合區塊');
  }
}

// 關掉串接（chain:false）時結果也要一樣（對照組）
{
  const { bytes } = program(500);
  const ai = new X.X86Cpu({ memBytes: MEM });
  const bj = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  run(ai, bytes); run(bj, bytes);
  check(bj.table === null && bj.S[0] === ai.S[0], '關閉串接：結果一致');
}

console.log('chain: ' + ok + ' assertions passed');
