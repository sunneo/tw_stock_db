// 存取檢查的速度量測：一段記憶體密集迴圈（讀寫同一頁與跨頁），直譯與 JIT 各跑一次，回報毫秒。
// 用於比較「範圍檢查」與「頁權限表」的成本（見 docs/wine-vma-plan.md 的步驟 A 補充）。
// 用法：node prot_bench.js [iterations]
'use strict';
const { runElf } = require('./linux_abi.js');

const N = parseInt(process.argv[2] || '2000000', 10);
const DATA = 0x11000;   // ELF 的 bss（PT_LOAD memsz 涵蓋），已映射

// ecx = N; loop: mov [DATA], ecx ; mov eax, [DATA+4] ; add [DATA+8], eax ; dec ecx ; jnz loop ; exit(0)
function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
function code() {
  const c = [];
  c.push(0xb9, ...u32(N));                       // mov ecx, N
  const loop = c.length;
  c.push(0x89, 0x0d, ...u32(DATA));              // mov [DATA], ecx
  c.push(0xa1, ...u32(DATA + 4));                // mov eax, [DATA+4]
  c.push(0x01, 0x05, ...u32(DATA + 8));          // add [DATA+8], eax
  c.push(0x49);                                  // dec ecx
  c.push(0x75, (loop - (c.length + 2)) & 0xff);  // jnz loop (rel8)
  c.push(0xb8, 1, 0, 0, 0, 0x31, 0xdb, 0xcd, 0x80);   // exit(0)
  return c;
}
function elf(c) {
  const hdr = 52, phSize = 32, codeOff = hdr + phSize, total = codeOff + c.length;
  const b = Buffer.alloc(total);
  b.write('\x7fELF', 0, 'latin1'); b[4] = 1; b[5] = 1; b[6] = 1;
  b.writeUInt16LE(2, 16); b.writeUInt16LE(3, 18); b.writeUInt32LE(1, 20);
  b.writeUInt32LE(0x10000 + codeOff, 24); b.writeUInt32LE(hdr, 28);
  b.writeUInt16LE(hdr, 40); b.writeUInt16LE(phSize, 42); b.writeUInt16LE(1, 44);
  b.writeUInt16LE(40, 46); b.writeUInt16LE(0, 48); b.writeUInt16LE(0, 50);
  b.writeUInt32LE(1, hdr); b.writeUInt32LE(0, hdr + 4);
  b.writeUInt32LE(0x10000, hdr + 8); b.writeUInt32LE(0x10000, hdr + 12);
  b.writeUInt32LE(total, hdr + 16); b.writeUInt32LE(0x4000, hdr + 20);   // memsz 含 bss（DATA 所在頁）
  b.writeUInt32LE(7, hdr + 24); b.writeUInt32LE(0x1000, hdr + 28);
  Buffer.from(c).copy(b, codeOff);
  return b;
}

const bytes = elf(code());
for (const [label, jit] of [['interp', false], ['jit', true]]) {
  const t0 = process.hrtime.bigint();
  const r = runElf(bytes, { jit, threshold: 2, maxInstructions: 2e9, pageProt: process.env.PAGEPROT !== '0' });   // PAGEPROT=0：關閉頁權限檢查
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(label + ': ' + ms.toFixed(0) + ' ms, exit=' + r.exitCode + (r.error ? ', error=' + r.error : ''));
}
