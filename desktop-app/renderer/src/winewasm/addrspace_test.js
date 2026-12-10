// 4 GiB 位址空間（步驟 A）測試：memBytes = 4 GiB 時，客體可以存取 ≥ 2 GiB 的位址（有號相加為負的區段），
// interp 與 jit 結果相同；超出 4 GiB 之外的位址仍是 SIGSEGV。
// 用法：node addrspace_test.js
'use strict';
const assert = require('assert');
const { runElf } = require('./linux_abi.js');

const MEM_4G = 4 * 1024 * 1024 * 1024;
const MAX_INSTR = 500000000;

function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
function makeElfBytes(code) {
  const hdr = 52, phSize = 32, codeOff = hdr + phSize, total = codeOff + code.length;
  const b = Buffer.alloc(total);
  b.write('\x7fELF', 0, 'latin1'); b[4] = 1; b[5] = 1; b[6] = 1;
  b.writeUInt16LE(2, 16); b.writeUInt16LE(3, 18); b.writeUInt32LE(1, 20);
  b.writeUInt32LE(0x10000 + codeOff, 24); b.writeUInt32LE(hdr, 28);
  b.writeUInt16LE(hdr, 40); b.writeUInt16LE(phSize, 42); b.writeUInt16LE(1, 44);
  b.writeUInt16LE(40, 46); b.writeUInt16LE(0, 48); b.writeUInt16LE(0, 50);
  const ph = hdr;
  b.writeUInt32LE(1, ph); b.writeUInt32LE(0, ph + 4);
  b.writeUInt32LE(0x10000, ph + 8); b.writeUInt32LE(0x10000, ph + 12);
  b.writeUInt32LE(total, ph + 16); b.writeUInt32LE(total, ph + 20);
  b.writeUInt32LE(7, ph + 24); b.writeUInt32LE(0x1000, ph + 28);
  Buffer.from(code).copy(b, codeOff);
  return b;
}

// mov dword [addr], imm32 ; mov eax, [addr] ; mov ebx, eax ; exit(ebx)
// mmap2(addr, 4096, RW, MAP_PRIVATE|MAP_ANONYMOUS|MAP_FIXED, -1, 0)：先映射（頁權限表：未映射的存取會 SIGSEGV）
function mapFirst(addr) {
  return [0xb8, 192, 0, 0, 0, 0xbb, ...u32(addr), 0xb9, 0, 0x10, 0, 0, 0xba, 3, 0, 0, 0, 0xbe, 0x32, 0, 0, 0, 0xbf, 0xff, 0xff, 0xff, 0xff, 0x31, 0xed, 0xcd, 0x80];
}
function program(addr, val) {
  return [...mapFirst(addr), 0xc7, 0x05, ...u32(addr), ...u32(val), 0xa1, ...u32(addr), 0x89, 0xc3, 0xb8, 1, 0, 0, 0, 0xcd, 0x80];
}

for (const jit of [false, true]) {
  const label = (jit ? '[jit]' : '[interp]');
  // 1) 2 GiB 以上的位址（0x90000000）讀寫
  const r = runElf(makeElfBytes(program(0x90000000, 0x5a5a1234)), { jit, threshold: 2, maxInstructions: MAX_INSTR, memBytes: MEM_4G });
  assert.strictEqual(r.error, null, 'high write/read ' + label + ': ' + r.error);
  assert.strictEqual(r.exitCode, 0x34, 'high write/read ' + label + ': exit code (low byte of 0x5a5a1234)');
  // 2) 未映射的位址（0xFFFFFFF0）應為 SIGSEGV，不是靜默寫入
  const r2 = runElf(makeElfBytes(program(0xfffffff0, 1)), { jit, threshold: 2, maxInstructions: MAX_INSTR, memBytes: MEM_4G });
  assert.ok(r2.error || r2.fault, 'past-state access must fault ' + label + ' (got exit ' + r2.exitCode + ')');
}
console.log('addrspace: 4 GiB guest reads/writes above 2 GiB (0x90000000) equal on interp and jit; top-of-space access faults');
