// node renderer/src/winewasm/b2_test.js
// B2 測試：複合區塊（多個基本區塊合成一個 wasm 函式）。
// 重點：離開複合區塊時（區域外、系統呼叫、動態目標）暫存器與旗標要正確；直譯＝翻譯。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');

let ok = 0;
const check = (c, m) => { assert.ok(c, m); ok++; };
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;

function run(cpu, bytes) {
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}

// 直譯與翻譯各跑一次（翻譯門檻 1）；onInt 兩邊相同
function both(bytes, onInt) {
  const interp = run(new X.X86Cpu({ memBytes: MEM, onInt }), bytes);
  const jit = run(new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, onInt, jitFactory: J.makeFactory() }), bytes);
  return { interp, jit };
}

function sameRegsFlags(a, b, label) {
  for (let r = 0; r < 12; r++) check(a.S[r] === b.S[r], label + '：S[' + r + '] 一致（' + a.S[r] + ' vs ' + b.S[r] + '）');
}

// 兩趟組譯（標籤位址要寫進 movi）
function twoPass(make) {
  const p1 = make(0); p1.finish();
  return make(p1.labels);
}

// ---- 1. 複合區塊中途離開（區域外）：128 個區塊，前 96 個（上限）在複合函式內，之後離開 ----
// 區塊數要超過上限。以前用 40 個也會通過，是因為無條件跳躍漏了跳回分派，每個區塊都離開一次（編譯 34 次），不是真的超過上限。
// B_i：add eax,1; cmp eax,K_i（只有 B95 的 cmp 有意義）；jmp B_{i+1}。B96 之後不寫旗標。
// 末端 je 讀的旗標必須是 B95 的 cmp 留下來的，且要跨過離開點才正確。
function chainProg(K) {
  return () => {
    const a = new W.Asm(PROG);
    for (let i = 0; i < 128; i++) {
      a.label('B' + i);
      if (i < 96) { a.addri8('eax', 1); a.cmpri8('eax', i === 95 ? K : 0); }
      else a.movi('ecx', i);
      a.jcc8(-1, 'B' + (i + 1));
    }
    a.label('B128');
    a.jcc8(4, 'YES');            // je：讀 ZF（來自 B95 的 cmp）
    a.movi('ebx', 1); a.ret();
    a.label('YES'); a.movi('ebx', 2); a.ret();
    return a;
  };
}
for (const [K, wantEbx] of [[96, 2], [97, 1]]) {
  const a = chainProg(K)();
  const { bytes } = a.finish();
  const { interp, jit } = both(bytes);
  check(interp.S[3] === wantEbx, '中途離開 K=' + K + '：直譯 ebx＝' + wantEbx);
  check(jit.S[3] === wantEbx, '中途離開 K=' + K + '：翻譯 ebx＝' + wantEbx + '（旗標跨過離開點）');
  sameRegsFlags(interp, jit, '中途離開 K=' + K);
  check(jit.stats.compiled === 2, '中途離開 K=' + K + '：離開後另外編譯了第二個複合區塊，而且只多這一個（' + jit.stats.compiled + '）');
}

// ---- 2. 複合區塊中的系統呼叫：B0 設旗標 → B1 int（handler 改 eax）→ B2 讀旗標 ----
{
  const a = new W.Asm(PROG);
  a.movi('eax', 5); a.cmpri8('eax', 5);   // ZF=1
  a.jcc8(-1, 'B1');
  a.label('B1');
  a.put(0xcd, 0x80);                       // int 0x80：handler 把 eax 加 100
  a.jcc8(4, 'YES');                        // B2：je，旗標必須還是 B0 的
  a.movi('ebx', 1); a.ret();
  a.label('YES'); a.movi('ebx', 2); a.ret();
  const { bytes } = a.finish();
  const onInt = (vec, c) => { if (vec !== 0x80) throw new Error('vec'); c.S[0] = (c.S[0] + 100) | 0; };
  const { interp, jit } = both(bytes, onInt);
  check(interp.S[0] === 105 && interp.S[3] === 2, '系統呼叫：直譯 eax＝105、ebx＝2');
  check(jit.S[0] === 105 && jit.S[3] === 2, '系統呼叫：翻譯 eax＝105（寫回後 handler 看得到）、ebx＝2（旗標保留）');
  sameRegsFlags(interp, jit, '系統呼叫');
}

// ---- 3. 間接 call 的目標在複合區塊內：call ebx 跳到內部的 F，F 的 ret 回到內部的返回點 ----
function indirectInner(labels) {
  const a = new W.Asm(PROG);
  // 一次靜態的 call F 讓 F 進入複合區塊（間接 call 的目標本身不會被靜態收集）
  a.movi('eax', 0);
  a.call('F');
  a.movi('edi', 200);
  a.label('L');
  a.movi('ebx', labels ? labels.F : 0);
  a.put(0xff, 0xd3);                        // call ebx（目標 F 也在複合區塊內）
  a.dec('edi'); a.jcc8(5, 'L');
  a.ret();
  a.label('F'); a.addri8('eax', 3); a.ret();
  return a;
}
{
  const a = twoPass(indirectInner);
  const { bytes } = a.finish();
  const { interp, jit } = both(bytes);
  // 靜態 call F 一次（+3），然後 200 次間接 call（每次 +3）：3 + 600 = 603
  check(interp.S[0] === 603, '間接 call（內部）：直譯 eax＝603');
  check(jit.S[0] === 603, '間接 call（內部）：翻譯 eax＝603');
  sameRegsFlags(interp, jit, '間接 call（內部）');
  check(jit.stats.jitCalls <= 3, '間接 call（內部）：整段在少數幾次複合呼叫內完成（jitCalls=' + jit.stats.jitCalls + '）');
}

// ---- 4. 差分模糊測試：隨機多區塊程式（隨機算術、隨機條件跳躍），直譯＝翻譯（暫存器＋旗標） ----
// 每個區塊開頭 dec edi 並在歸零時跳到 END，所以一定會結束。種子固定，結果可重現。
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s >>> 8; }; }
const CCS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15];
const REGS = ['eax', 'ebx', 'ecx'];
function randomProg(seed) {
  const R = rng(seed);
  const pick = (xs) => xs[R() % xs.length];
  const a = new W.Asm(PROG);
  a.movi('edi', 60);
  for (const r of REGS) a.movi(r, R() & 0xffff);
  const NB = 6;
  for (let i = 0; i < NB; i++) {
    a.label('B' + i);
    a.dec('edi'); a.jcc8(4, 'END');
    const nops = 1 + (R() % 3);
    for (let k = 0; k < nops; k++) {
      switch (R() % 6) {
        case 0: a.addrr(pick(REGS), pick(REGS)); break;
        case 1: a.addri8(pick(REGS), (R() % 256) - 128); break;
        case 2: a.subri8(pick(REGS), (R() % 256) - 128); break;
        case 3: a.cmpri8(pick(REGS), (R() % 256) - 128); break;
        case 4: a.movrr(pick(REGS), pick(REGS)); break;
        default: a.dec(pick(REGS)); break;
      }
    }
    if (R() % 2) a.jcc8(pick(CCS), 'B' + (R() % NB));   // 條件跳躍（不成立就往下）
    a.jcc8(-1, 'B' + ((i + 1) % NB));                   // 然後跳到下一個區塊
  }
  a.label('END'); a.ret();
  return a.finish().bytes;
}
{
  let nprog = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const bytes = randomProg(seed);
    const { interp, jit } = both(bytes);
    for (let r = 0; r < 12; r++) {
      if (interp.S[r] !== jit.S[r]) throw new assert.AssertionError({ message: 'fuzz seed ' + seed + ' S[' + r + ']: 直譯 ' + interp.S[r] + ' vs 翻譯 ' + jit.S[r] });
    }
    nprog++;
  }
  check(nprog === 200, '差分模糊：200 個隨機程式，暫存器與旗標全部一致');
}

console.log('b2: ' + ok + ' assertions passed');
