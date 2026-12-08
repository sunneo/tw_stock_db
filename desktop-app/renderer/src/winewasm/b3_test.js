// node renderer/src/winewasm/b3_test.js
// B3 測試：動態返回（返回快取＋call_indirect）與間接 call（FF /2）。
// 每個程式都要：直譯＝翻譯（有串接）＝預期值；返回位址被客體改寫、深遞迴、互遞迴、間接 call 都要過。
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

// 直譯與翻譯各跑一次（翻譯門檻 1，所有區塊都會編譯）
function both(bytes, chain = true) {
  const interp = run(new X.X86Cpu({ memBytes: MEM }), bytes);
  const jit = run(new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, chain, jitFactory: J.makeFactory() }), bytes);
  return { interp, jit };
}

// 兩趟組譯：第一趟取得標籤位址（指令長度與立即數無關），第二趟把位址寫進 movi。
function twoPass(make) {
  const p1 = make(0);
  p1.finish();
  return make(p1.labels);
}

// ---- 1. 返回位址被客體改寫 ----
// F 把 [esp]（返回位址）改成 ALT；ret 應該去 ALT，而不是正常的 RET_SITE（那裡會把 eax 多加 1000）。
// 迴圈 300 次，讓 F、ALT 都被翻譯並發佈，之後的 ret 走快取路徑。預期 eax＝300。
function rewriteProg(labels) {
  const alt = labels ? labels.ALT : 0;
  const a = new W.Asm(PROG);
  a.movi('edi', 300); a.movi('eax', 0);
  a.label('LOOP'); a.call('F');
  a.label('RET_SITE'); a.movi('ebx', 1000); a.addrr('eax', 'ebx'); a.ret();
  a.label('ALT'); a.addri8('eax', 1); a.dec('edi'); a.jcc8(5, 'LOOP'); a.ret();
  a.label('F'); a.movi('ecx', alt); a.movrr('ebx', 'esp'); a.store('ebx', 'ecx'); a.ret();
  return a;
}
{
  const a = twoPass(rewriteProg);
  const { bytes } = a.finish();
  const altAddr = a.labels.ALT;
  const { interp, jit } = both(bytes);
  check(interp.S[0] === 300, '改寫返回位址：直譯 eax＝300（實際 ' + interp.S[0] + '）');
  check(jit.S[0] === 300, '改寫返回位址：翻譯 eax＝300（實際 ' + jit.S[0] + '）');
  check(jit.S[1] === interp.S[1] && jit.S[3] === interp.S[3] && jit.S[4] === interp.S[4], '改寫返回位址：ecx／ebx／esp 與直譯一致');
  const e = jit.cacheBase + (altAddr & 255) * 8;
  check(jit.dv.getUint32(e, true) === altAddr, '返回快取：ALT 已發佈到快取');
  const nc = both(bytes, false);
  check(nc.jit.S[0] === 300, '改寫返回位址（不串接）：翻譯 eax＝300');
}

// ---- 2. 深遞迴：sum(n) = n + sum(n-1)，N=3000（遠超串接上限 200） ----
function sumProg(N) {
  const a = new W.Asm(PROG);
  a.movi('eax', N); a.call('F'); a.ret();
  a.label('F');
  a.cmpri8('eax', 0); a.jcc8(4, 'BASE');
  a.push('eax'); a.dec('eax'); a.call('F');
  a.pop('ebx'); a.addrr('eax', 'ebx'); a.ret();
  a.label('BASE'); a.ret();
  return a.finish().bytes;
}
{
  const N = 3000;
  const { interp, jit } = both(sumProg(N));
  const want = (N * (N + 1) / 2) | 0;
  check(interp.S[0] === want, '深遞迴：直譯 sum(' + N + ')＝' + want);
  check(jit.S[0] === want, '深遞迴：翻譯 sum(' + N + ')＝' + want + '（沒有溢位或無聲出錯）');
  check(jit.S[4] === ESP0 + 4, '深遞迴：堆疊回到 ESP0+4');
}

// ---- 3. 互遞迴：E(n)／O(n) 互相呼叫 ----
function mutualProg(N) {
  const a = new W.Asm(PROG);
  a.movi('eax', N); a.call('E'); a.ret();
  a.label('E');
  a.cmpri8('eax', 0); a.jcc8(4, 'EB0');
  a.dec('eax'); a.call('O'); a.ret();
  a.label('EB0'); a.movi('eax', 1); a.ret();
  a.label('O');
  a.cmpri8('eax', 0); a.jcc8(4, 'OB0');
  a.dec('eax'); a.call('E'); a.ret();
  a.label('OB0'); a.movi('eax', 0); a.ret();
  return a.finish().bytes;
}
for (const N of [1000, 1001, 777]) {
  const { interp, jit } = both(mutualProg(N));
  const want = N % 2 === 0 ? 1 : 0;
  check(interp.S[0] === want, '互遞迴 N=' + N + '：直譯＝' + want);
  check(jit.S[0] === want, '互遞迴 N=' + N + '：翻譯＝' + want);
}

// ---- 4. 間接 call（FF D3 ＝ call ebx）：目標從暫存器讀，迴圈 300 次 ----
function indirectProg(labels) {
  const a = new W.Asm(PROG);
  a.movi('edi', 300); a.movi('eax', 0);
  a.label('L');
  a.movi('ebx', labels ? labels.F1 : 0);
  a.put(0xff, 0xd3);                      // call ebx
  a.dec('edi'); a.jcc8(5, 'L');
  a.ret();
  a.label('F1'); a.addri8('eax', 7); a.ret();
  return a;
}
{
  const a = twoPass(indirectProg);
  const { bytes } = a.finish();
  const { interp, jit } = both(bytes);
  check(interp.S[0] === 2100, '間接 call：直譯 eax＝2100（實際 ' + interp.S[0] + '）');
  check(jit.S[0] === 2100, '間接 call：翻譯 eax＝2100（實際 ' + jit.S[0] + '）');
  check(jit.S[4] === ESP0 + 4, '間接 call：堆疊平衡');
}

console.log('b3: ' + ok + ' assertions passed');
