// §2.285 lazyflags PF 延遲物化差分測試：jp/jnp/setcc/cmov/pushf/lahf/sahf/popf/
// bitscan/shift8/16-bit alu/cpuid escape 後 PF、覆寫前不讀、離開 PF slot，
// 直譯 vs JIT 預設關 vs JIT jitEnable=lazyflags 全狀態一致（多個邊界值）。
// node renderer/src/winewasm/x86_jit_lazyflags_diff_test.js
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
  emit(0x31, 0xf6);                       // xor esi,esi（路徑累積器，cpuid 不碰 esi）
  emit(0xb8); imm32(imm);                 // mov eax,imm
  emit(0x85, 0xc0);                       // test eax,eax（PF=parity(low byte)）
  jcc(0x7a, 'L1');                        // jp L1
  jcc(0xeb, 'L2');                        // jmp L2
  label('L1'); emit(0x83, 0xce, 0x01);    // or esi,1
  label('L2');
  emit(0x9c, 0x5a);                       // pushf; pop edx
  emit(0x9f);                             // lahf
  emit(0x89, 0xc1);                       // mov ecx,eax
  emit(0xc1, 0xe0, 0x03);                 // shl eax,3（PF 未 need-gate 的寫入）
  jcc(0x7b, 'L3');                        // jnp L3
  emit(0x83, 0xce, 0x02);                 // or esi,2
  label('L3');
  emit(0xd0, 0xe0);                       // shl al,1（8-bit shift PF）
  emit(0x66, 0x83, 0xc0, 0x01);           // add ax,1（16-bit PF）
  emit(0x40);                             // inc eax
  emit(0x83, 0xf8, 0x55);                 // cmp eax,0x55
  emit(0xf5);                             // cmc（只翻 CF，PF pending 須存活）
  emit(0x0f, 0xa2);                       // cpuid（escape：寫回時物化 PF）
  emit(0x0f, 0x9a, 0xc0);                 // setp al
  emit(0x0f, 0x9b, 0xc2);                 // setnp dl
  jcc(0x7a, 'L4');                        // jp L4
  emit(0x83, 0xce, 0x04);                 // or esi,4
  label('L4');
  emit(0x39, 0xc0);                       // cmp eax,eax（結果 0，PF=1）
  emit(0x0f, 0x4a, 0xd1);                 // cmovp edx,ecx
  emit(0x0f, 0x4b, 0xd6);                 // cmovnp edx,esi（不應執行）
  emit(0x0f, 0xbc, 0xd0);                 // bsf edx,eax（PF 具體寫 0 或來源 0 不動）
  jcc(0x7a, 'L5');                        // jp L5
  emit(0x83, 0xce, 0x08);                 // or esi,8
  label('L5');
  emit(0x68); imm32(0x206);               // push 0x206（PF=1,ZF=1）
  emit(0x9d);                             // popf（PF 具體值，清 pending）
  jcc(0x7a, 'L6');                        // jp L6（應跳）
  emit(0x83, 0xce, 0x10);                 // or esi,16（不應執行）
  label('L6');
  emit(0xb8); imm32(0x0000);              // mov eax,0（AH=0）
  emit(0x9e);                             // sahf（PF=0，清 pending）
  jcc(0x7b, 'L7');                        // jnp L7（應跳）
  emit(0x83, 0xce, 0x20);                 // or esi,32（不應執行）
  label('L7');
  emit(0x83, 0xf8, 0x03);                 // cmp eax,3（PF=parity(0xfd)=0，離開時 slot18 須正確）
  emit(0xc3);                             // ret
  for (const [at, name] of fix) b[at] = (labels[name] - (at + 1)) & 255;
  return Uint8Array.from(b);
}

function run(bytes, mode) {
  const cpu = mode === 'interp'
    ? new X.X86Cpu({ memBytes: MEM })
    : new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  if (mode === 'lazy') cpu.jitEnable = 'lazyflags';
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return cpu;
}
const vals = [...Array(256).keys(), 0x100, 0x101, 0x80000000, 0xffffffff, 0x12345678];   // §2.292 popcnt PF：低位元組 256 值全窮舉
for (const v of vals) {
  const bytes = program(v >>> 0);
  const ai = run(bytes, 'interp'), off = run(bytes, 'off'), lz = run(bytes, 'lazy');
  for (const [name, c] of [['off', off], ['lazy', lz]]) {
    assert.strictEqual(Array.from(c.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
      `v=${v.toString(16)} ${name} regs/flags != interp`);
    assert.strictEqual(c.S[18], ai.S[18], `v=${v.toString(16)} ${name} PF slot != interp`);
  }
  assert.ok(lz.stats.jitBfs && lz.stats.jitBfs.lazyflags.saved > 0, 'lazy saved 應 >0');
}
console.log('x86_jit_lazyflags_diff_test: ok', vals.length, 'values x interp/off/lazy');
