// VMA 語意差異測試：同一組 mmap2／munmap 序列，比對客體（linux_abi）與 WSL 原生 Linux 的「結果類別」
// （OK／EEXIST／ENOMEM）。位址不比對：原生與客體的位址空間不同，只比對語意。
// 原生參考：WSL gcc 編譯 vma_seq.c（同序列，記錄於 docs/wine-vma-plan.md 步驟 2）。
// 用法：node vma_diff_test.js
'use strict';
const assert = require('assert');
const { runElf } = require('./linux_abi.js');

const MMAP_BASE = 4 << 20;   // 與 linux_abi 的 mmap 區段起點相同
const PAGE = 4096;
const MAX_INSTR = 500000000;

// 原生 Linux 對同一序列的類別（與 vma_seq.c 的 ops 一一對應）。
const NATIVE = [
  'OK', 'EEXIST', 'OK', 'OK', 'OK', 'OK', 'OK', 'OK',
  'EEXIST', 'OK', 'EEXIST', 'OK', 'OK', 'OK', 'EEXIST', 'OK',
  'OK', 'ENOMEM', 'OK', 'OK',
];

// 與 vma_seq.c 同一組操作：kind 1＝MAP_FIXED_NOREPLACE、2＝MAP_FIXED、0＝munmap。
const OPS = [
  { kind: 1, off: 0x0000, len: 0x2000 }, { kind: 1, off: 0x1000, len: 0x1000 },
  { kind: 1, off: 0x2000, len: 0x1000 }, { kind: 2, off: 0x0000, len: 0x1000 },
  { kind: 0, off: 0x1000, len: 0x1000 }, { kind: 1, off: 0x1000, len: 0x1000 },
  { kind: 0, off: 0x0000, len: 0x3000 }, { kind: 1, off: 0x0000, len: 0x1000 },
  { kind: 1, off: 0x0000, len: 0x1000 }, { kind: 2, off: 0x1000, len: 0x2000 },
  { kind: 1, off: 0x2000, len: 0x1000 }, { kind: 1, off: 0x3000, len: 0x1000 },
  { kind: 0, off: 0x1000, len: 0x1000 }, { kind: 1, off: 0x1000, len: 0x1000 },
  { kind: 1, off: 0x3000, len: 0x1000 }, { kind: 0, off: 0x10000, len: 0x1000 },
  { kind: 3, off: 0x3000, len: 0x1000 }, { kind: 3, off: 0x3000, len: 0x2000 },
  { kind: 3, off: 0x2000, len: 0x1000 }, { kind: 3, off: 0x0000, len: 0x1000 },
];

const REG_OP = { eax: 0xb8, ebx: 0xbb, ecx: 0xb9, edx: 0xba, esi: 0xbe, edi: 0xbf };
function imm32(op, v) { return [op, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
function callBytes(args) {
  const names = ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi'];
  let out = [];
  args.forEach((v, i) => { if (v !== undefined) out = out.concat(imm32(REG_OP[names[i]], v)); });
  return out.concat([0xcd, 0x80]);
}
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

// 程式：依序 mmap2（syscall 192）／munmap（91），結束時 exit(0)。
// mmap2 參數：ebx＝addr、ecx＝len、edx＝prot、esi＝flags、edi＝fd（-1）；pgoff（ebp）為 0。
function buildProgram() {
  let code = [];
  for (const o of OPS) {
    const addr = MMAP_BASE + o.off;
    if (o.kind === 0) {
      code = code.concat(callBytes([91, addr, o.len]));
    } else if (o.kind === 3) {
      code = code.concat(callBytes([125, addr, o.len, 1]));   // mprotect(addr, len, PROT_READ)
    } else {
      const flags = 0x22 | (o.kind === 1 ? 0x100000 : 0x10);   // MAP_PRIVATE|MAP_ANONYMOUS（+ NOREPLACE 或 FIXED）
      code = code.concat(callBytes([192, addr, o.len, 3, flags, -1]));
    }
  }
  code = code.concat([0xb8, 1, 0, 0, 0], [0xbb, 0, 0, 0, 0], [0xcd, 0x80]);   // exit(0)
  return code;
}

function classOf(ret) {
  if (ret >= 0) return 'OK';
  if (ret === -17) return 'EEXIST';
  if (ret === -12) return 'ENOMEM';
  if (ret === -22) return 'EINVAL';
  return 'OTHER(' + ret + ')';
}

const elf = makeElfBytes(buildProgram());
for (const jit of [false, true]) {
  const label = 'vma-diff' + (jit ? ' [jit]' : ' [interp]');
  const r = runElf(elf, { jit, threshold: 2, maxInstructions: MAX_INSTR });
  assert.strictEqual(r.error, null, label + ': ' + r.error);
  assert.strictEqual(r.exitCode, 0, label + ': exit code');
  const rets = r.log.filter((e) => e.nr === 192 || e.nr === 91 || e.nr === 125).map((e) => e.ret);
  assert.strictEqual(rets.length, OPS.length, label + ': syscall count');
  const got = rets.map((v) => (v === 0 ? 'OK' : classOf(v)));
  assert.deepStrictEqual(got, NATIVE, label + ': result classes differ from WSL native');
}
console.log('vma_diff: ' + OPS.length + ' mmap/munmap calls, result classes equal to WSL native (interp and jit)');
