// node renderer/src/winewasm/workloads_test.js
// L-M2 正確性：三種負載（sum／mem／fib）與 int 分支條件、call／ret、push／pop 的直譯＝翻譯＝JS 參考。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');

let ok = 0;
const check = (c, m) => { assert.ok(c, m); ok++; };
const PROG = 0x1000, D = 0x4000, ESP0 = 0xf000, MEM = 1 << 20;

function patch(bytes, patches, value) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const p of patches) dv.setUint32(p, value >>> 0, true);
  return bytes;
}
function cpuFor(jit, threshold) {
  return new X.X86Cpu({ memBytes: MEM, jit, threshold, jitFactory: jit ? J.makeFactory() : null, pageProt: process.env.PAGEPROT !== '0' });
}
function runGuest(cpu, bytes) {
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  const end = cpu.run(PROG);
  return { end, eax: cpu.S[0], state: Array.from(cpu.S.slice(0, 12)), data: Array.from(new Uint8Array(cpu.buf, D, 4096 * 4)) };
}

// 1. 三種負載，直譯與翻譯都等於 JS 參考
for (const w of W.makeWorkloads('test')) {
  const { bytes, patches } = w.build(PROG);
  patch(bytes, patches, D);
  const a = runGuest(cpuFor(false), bytes);
  const b = cpuFor(true, 2);
  const rb = runGuest(b, bytes);
  check(a.end === X.HALT, w.name + ': 直譯正常返回');
  check(a.eax === (w.expect | 0), w.name + ': 直譯結果＝JS 參考（' + w.expect + '）實際 ' + a.eax);
  check(rb.eax === a.eax, w.name + ': JIT 結果＝直譯');
  check(JSON.stringify(rb.state) === JSON.stringify(a.state), w.name + ': CPU 狀態 JIT＝直譯');
  check(JSON.stringify(rb.data) === JSON.stringify(a.data), w.name + ': 資料區 JIT＝直譯');
  check(b.stats.compiled > 0 && b.stats.failed.length === 0, w.name + ': JIT 編譯成功（失敗 ' + b.stats.failed.length + '）');
}

// 2. 全部 14 種條件（x86 0..15 去掉 PF）：隨機 cmp 後分支，直譯＝JIT
{
  const r = (() => { let s = 0x2545f491; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; }; })();
  const SPECIAL = [0, 1, -1, 0x7fffffff, -0x80000000, 2];
  for (let cc = 0; cc < 16; cc++) {
    if (cc === 10 || cc === 11) continue;
    // cmp eax,ebx ; jcc +5 ; mov ecx,1 ; ret ; ret
    const bytes = Uint8Array.from([0x39, 0xd8, 0x70 + cc, 0x05, 0xb9, 1, 0, 0, 0, 0xc3, 0xc3]);
    const ai = cpuFor(false), bj = cpuFor(true, 1);
    new Uint8Array(ai.buf).set(bytes, PROG); new Uint8Array(bj.buf).set(bytes, PROG);
    for (let i = 0; i < 150; i++) {
      const pick = () => ((r() & 1) ? SPECIAL[r() % SPECIAL.length] : (r() | 0));
      const regs = [pick(), 0, 0, pick()];
      for (const c of [ai, bj]) {
        c.S.fill(0); c.S[0] = regs[0]; c.S[3] = regs[3]; c.S[4] = ESP0;
        c.dv.setUint32(ESP0, X.HALT, true);
        c.S[1] = 0;
        c.run(PROG);
      }
      assert.deepStrictEqual(Array.from(bj.S.slice(0, 12)), Array.from(ai.S.slice(0, 12)), 'cc ' + cc + ' regs ' + regs);
      ok++;
    }
    check(bj.stats.compiled > 0, 'cc ' + cc + ': JIT 有編譯');
  }
}

// 3. push／pop 與 call／ret 的小情況（直譯）：push ebx; pop ecx 應把值搬過去、esp 復原
{
  const bytes = Uint8Array.from([0x53, 0x59, 0xc3]); // push ebx ; pop ecx ; ret
  const c = cpuFor(false);
  new Uint8Array(c.buf).set(bytes, PROG);
  c.S.fill(0); c.S[3] = 0x1234abcd; c.S[4] = ESP0; c.dv.setUint32(ESP0, X.HALT, true);
  c.run(PROG);
  // 最後的 ret 會彈出 HALT，所以 esp 應該是 ESP0+4
  check(c.S[1] === 0x1234abcd && c.S[4] === ESP0 + 4, 'push ebx／pop ecx 搬值，ret 後 esp＝ESP0+4');
}

console.log('workloads: ' + ok + ' assertions passed');
