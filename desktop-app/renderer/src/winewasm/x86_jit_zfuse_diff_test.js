// §2.379 lazyflags Z 融合差分測試：producer need=FZ 緊接 je/jne 且 deadPast 時
// 跳過 ZF 物化、jcc 直接看結果 R。涵蓋 test/cmp/add（舊 alu 與 gx）、dec 自我迴圈、
// 8-bit test、16-bit cmp、記憶體 cmp/dec、livePast（jcc 後 setz 讀 ZF，不得融合）。
// 直譯 vs JIT 關 vs lazyflags vs lazyflags+blocklto vs lazyflags+superblock 全狀態一致；
// 每條融合路徑的兩臂皆以 or esi,imm 覆寫旗標（死旗標不變量），結尾 test esi,esi 定版旗標。
// node renderer/src/winewasm/x86_jit_zfuse_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;

function program(imm) {
  const b = [], fix = [];
  const emit = (...xs) => b.push(...xs);
  const imm32 = (v) => emit(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255);
  const jcc = (op, label) => { emit(op, 0); fix.push([b.length - 1, label]); };
  const labels = {};
  const label = (n) => { labels[n] = b.length; };
  emit(0x31, 0xf6);                       // xor esi,esi（路徑累積器）
  emit(0x31, 0xd2);                       // xor edx,edx
  emit(0xb8); imm32(imm);                 // mov eax,imm
  emit(0x85, 0xc0);                       // test eax,eax
  jcc(0x74, 'L1');                        // je L1
  emit(0x83, 0xce, 0x01); jcc(0xeb, 'L2'); // or esi,1; jmp L2
  label('L1'); emit(0x83, 0xce, 0x02);    // or esi,2
  label('L2');
  emit(0x83, 0xf8, 0x00);                 // cmp eax,0
  jcc(0x75, 'L3');                        // jne L3
  emit(0x83, 0xce, 0x04); jcc(0xeb, 'L4');
  label('L3'); emit(0x83, 0xce, 0x08);
  label('L4');
  emit(0x83, 0xc0, 0x01);                 // add eax,1（write producer）
  jcc(0x74, 'L5');                        // je L5（eax=-1 時成立）
  emit(0x83, 0xce, 0x10); jcc(0xeb, 'L6');
  label('L5'); emit(0x83, 0xce, 0x20);
  label('L6');
  emit(0x84, 0xc0);                       // test al,al（8-bit gx）
  jcc(0x75, 'L7');                        // jne L7
  emit(0x81, 0xce); imm32(0x40); jcc(0xeb, 'L8');   // or esi,0x40
  label('L7'); emit(0x81, 0xce); imm32(0x80);
  label('L8');
  emit(0x66, 0x83, 0xf8, 0x00);           // cmp ax,0（16-bit gx）
  jcc(0x74, 'L9');                        // je L9
  emit(0x81, 0xce); imm32(0x100); jcc(0xeb, 'L10');
  label('L9'); emit(0x81, 0xce); imm32(0x200);
  label('L10');
  emit(0xbb); imm32(0x2000);              // mov ebx,0x2000
  emit(0x89, 0x03);                       // mov [ebx],eax
  emit(0x83, 0x3b, 0x00);                 // cmp dword [ebx],0（記憶體 producer）
  jcc(0x75, 'L11');                       // jne L11
  emit(0x81, 0xce); imm32(0x400); jcc(0xeb, 'L12');
  label('L11'); emit(0x81, 0xce); imm32(0x800);
  label('L12');
  emit(0xff, 0x0b);                       // dec dword [ebx]（gx incdec 記憶體 write）
  jcc(0x74, 'L13');                       // je L13（[ebx] 原為 1 時成立）
  emit(0x81, 0xce); imm32(0x1000); jcc(0xeb, 'L14');
  label('L13'); emit(0x81, 0xce); imm32(0x2000);
  label('L14');
  emit(0xb9); imm32(3);                   // mov ecx,3
  label('L15'); emit(0x49);               // dec ecx
  jcc(0x75, 'L15');                       // jne L15（自我迴圈融合）
  emit(0x81, 0xce); imm32(0x4000);        // or esi,0x4000（覆寫旗標）
  emit(0x85, 0xc0);                       // test eax,eax
  jcc(0x74, 'L16');                       // je L16（livePast：兩臂皆 setz 讀 ZF）
  label('L16'); emit(0x0f, 0x94, 0xc2);   // setz dl
  emit(0x09, 0xd6);                       // or esi,edx（覆寫旗標）
  emit(0x85, 0xf6);                       // test esi,esi（定版旗標）
  emit(0xc3);                             // ret
  for (const [at, name] of fix) b[at] = (labels[name] - (at + 1)) & 255;
  return Uint8Array.from(b);
}

function run(bytes, mode) {
  const cpu = mode === 'interp'
    ? new X.X86Cpu({ memBytes: MEM })
    : new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  if (mode !== 'interp' && mode !== 'off') cpu.jitEnable = mode;
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
const vals = [0, 1, 2, 0xff, 0x100, 0x10000, 0xffffffff, 0x80000000, 0x12345678, 0xffffff00];
for (const v of vals) {
  const bytes = program(v >>> 0);
  const ai = run(bytes, 'interp');
  for (const mode of ['off', 'lazyflags', 'lazyflags,blocklto', 'lazyflags,superblock']) {
    const c = run(bytes, mode);
    assert.strictEqual(Array.from(c.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
      `v=${v.toString(16)} ${mode} regs/flags != interp`);
    assert.strictEqual(c.S[18], ai.S[18], `v=${v.toString(16)} ${mode} PF slot != interp`);
    assert.strictEqual(c.dv.getUint32(0x2000, true), ai.dv.getUint32(0x2000, true),
      `v=${v.toString(16)} ${mode} mem cell != interp`);
    if (mode.startsWith('lazyflags')) {
      assert.ok(c.stats.jitBfs && c.stats.jitBfs.lazyflags.zFused > 0,
        `v=${v.toString(16)} ${mode} zFused 應 >0`);
    }
  }
}
console.log('x86_jit_zfuse_diff_test: ok', vals.length, 'values x interp/off/lazy/lazy+blocklto/lazy+superblock');
