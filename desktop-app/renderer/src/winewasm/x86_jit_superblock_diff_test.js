// §2.287 superblock 功能本體差分測試：無條件邊（call/jmp/limit）後繼拉直 inline，
// 燃料扣次與分派語意不變；預設關 byte-identical（skeleton 測試驗證）。
// 直譯 vs JIT 預設關 vs JIT jitEnable=superblock，多組初值全狀態＋記憶體一致。
// node renderer/src/winewasm/x86_jit_superblock_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
// main: mov ecx,50; L: call F; dec ecx; jne L; ret
// F: add eax,3; jmp G
// G: add eax,5; cmp eax,200; jae H; jmp I
// H: add eax,1000; mov [0x3000],eax
// I: ret
function program() {
  const b = [];
  const at = () => PROG + b.length;
  b.push(0xb9, 50, 0, 0, 0);                    // mov ecx,50
  const L = at(); b.push(0xe8, 0, 0, 0, 0);     // L: call F (rel32 fixup)
  const callFix = b.length - 4;
  b.push(0x49);                                 // dec ecx
  b.push(0x75, (L - (at() + 2)) & 0xff);        // jne L
  b.push(0xc3);                                 // ret
  const F = at();
  b.push(0x83, 0xc0, 0x03);                     // F: add eax,3
  b.push(0xeb, 0x00);                           // jmp G (fixup)
  const jmpFix = b.length - 1;
  const G = at(); b[jmpFix] = (G - (PROG + jmpFix + 1)) & 0xff;
  b.push(0x83, 0xc0, 0x05);                     // G: add eax,5
  b.push(0x3d, 200, 0, 0, 0);                   // cmp eax,200
  b.push(0x73, 0x02);                           // jae H (+2 over jmp I)
  b.push(0xeb, 0x0a);                           // jmp I (+10 over H)
  b.push(0x05, 0xe8, 0x03, 0x00, 0x00);         // H: add eax,1000
  b.push(0xa3, 0x00, 0x30, 0x00, 0x00);         // mov [0x3000],eax
  b.push(0xc3);                                 // I: ret
  const rel = F - (PROG + callFix + 4);
  b[callFix] = rel & 0xff; b[callFix + 1] = (rel >> 8) & 0xff;
  b[callFix + 2] = (rel >> 16) & 0xff; b[callFix + 3] = (rel >> 24) & 0xff;
  return new Uint8Array(b);
}
const bytes = program();
function run(mode, eax0) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'superblock') cpu.jitEnable = 'superblock';
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[0] = eax0; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
for (const eax0 of [0, 7, 190, 100000, -50]) {
  const ai = run('interp', eax0);
  for (const mode of ['off', 'superblock']) {
    const cpu = run(mode, eax0);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
      mode + ' eax0=' + eax0 + ' 狀態＝直譯');
    assert.strictEqual(cpu.S[18], ai.S[18], mode + ' PF 一致');
    assert.strictEqual(cpu.dv.getUint32(0x3000, true), ai.dv.getUint32(0x3000, true), mode + ' 記憶體一致');
    if (mode === 'off') assert.ok(!cpu.stats.jitBfs, '預設關不得建立 jitBfs');
    else {
      const c = cpu.stats.jitBfs && cpu.stats.jitBfs.superblock;
      assert.ok(c && c.straightened >= 2 && c.saved >= 2, 'superblock 拉直 call+jmp 邊 ' + JSON.stringify(c));
      assert.ok(c.declineCond >= 1, '條件邊 decline 計數');
      if (eax0 === 0) console.log('superblock counters', JSON.stringify(c),
        'compiled', cpu.stats.compiled, 'interp', cpu.stats.interp);
    }
  }
}
// 循環 guard：jmp $ 自我無條件邊不得無限 inline（translate 應完成且 declineCycle>0 或 selfLoop 路徑）
{
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  new Uint8Array(cpu.buf).set([0xeb, 0xfe], PROG);   // jmp $
  cpu.S.fill(0); cpu.S[4] = ESP0;
  const blocks = J.collect(cpu, PROG);
  const bfs = {};
  const out = J.translate(blocks, PROG, {
    stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase,
    protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared,
    stackFloor: cpu.stackFloor, chain: false, escRecs: [], jitEnable: 'superblock', bfsStats: bfs,
  });
  assert.ok(out.length > 0, 'jmp $ translate 完成');
  console.log('jmp-self counters', JSON.stringify(bfs.superblock));
}
console.log('x86_jit_superblock_diff_test: ok');
