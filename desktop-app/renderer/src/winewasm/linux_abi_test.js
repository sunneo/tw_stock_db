// node renderer/src/winewasm/linux_abi_test.js
// Linux ABI（L0）測試：用位元組自己組出靜態 ELF32 小程式（不需要工具鏈），
// 跑 int 0x80 的 write／exit，直譯與 wasm 翻譯兩邊結果必須一致。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const L = require('./linux_abi.js');

let ok = 0;
const check = (cond, msg) => { assert.ok(cond, msg); ok++; };

const VA = 0x1000;          // 載入位址（段的 p_vaddr）
const HDR = 52, PH = 32;    // ELF32 標頭、程式標頭大小

// 組 ELF32：code 與 msg 都放在同一個 PT_LOAD 段；msg 的位址在 code 之後。
// 回傳 { bytes, msgAddr }。code 由呼叫端給位元組（含 int 0x80），msgAddr 由 code 長度算出。
function buildElf(codeFn, msg) {
  const codeOff = HDR + PH;
  // 先算 code 長度（codeFn 接收 msg 位址，回傳位元組陣列）
  const probe = codeFn(0).length;
  const msgAddr = VA + codeOff + probe;
  const code = codeFn(msgAddr);
  const msgBytes = Array.from(new TextEncoder().encode(msg));
  const body = code.concat(msgBytes);
  const total = codeOff + body.length;
  const b = new Uint8Array(total);
  const dv = new DataView(b.buffer);
  b.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0], 0); // magic, ELFCLASS32, LE, version, SYSV
  dv.setUint16(16, 2, true);              // e_type ET_EXEC
  dv.setUint16(18, 3, true);              // e_machine EM_386
  dv.setUint32(20, 1, true);              // e_version
  dv.setUint32(24, VA + codeOff, true);   // e_entry
  dv.setUint32(28, HDR, true);            // e_phoff
  dv.setUint32(36, 0, true);              // e_flags
  dv.setUint16(40, HDR, true);            // e_ehsize
  dv.setUint16(42, PH, true);             // e_phentsize
  dv.setUint16(44, 1, true);              // e_phnum
  dv.setUint16(46, 40, true);             // e_shentsize
  // 程式標頭：PT_LOAD，整個檔案映到 VA，bss 多 0x100
  dv.setUint32(HDR, 1, true);
  dv.setUint32(HDR + 4, 0, true);         // p_offset
  dv.setUint32(HDR + 8, VA, true);        // p_vaddr
  dv.setUint32(HDR + 12, VA, true);       // p_paddr
  dv.setUint32(HDR + 16, total, true);    // p_filesz
  dv.setUint32(HDR + 20, total + 0x100, true); // p_memsz
  dv.setUint32(HDR + 24, 5, true);        // p_flags R+X
  dv.setUint32(HDR + 28, 0x1000, true);   // p_align
  b.set(body, codeOff);
  return { bytes: b, msgAddr };
}

const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
const movEax = (v) => [0xb8].concat(u32(v));
const movEbx = (v) => [0xbb].concat(u32(v));
const movEcx = (v) => [0xb9].concat(u32(v));
const movEdx = (v) => [0xba].concat(u32(v));
const INT80 = [0xcd, 0x80];

// 程式：write(1, msg, 12) ; write(5, msg, 12)（壞的 fd）；未知號碼 998（i386 未分配；99 已是 statfs） ; exit(7)
const MSG = 'hello, wasm\n';
function prog(msgAddr) {
  return [].concat(
    movEax(4), movEbx(1), movEcx(msgAddr), movEdx(12), INT80,
    movEax(4), movEbx(5), movEcx(msgAddr), movEdx(12), INT80,
    movEax(998), INT80,
    movEax(1), movEbx(7), INT80);
}

const { bytes: elf, msgAddr } = buildElf(prog, MSG);
void msgAddr;

function runWith(jit) {
  const opts = { memBytes: 1 << 20, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : null };
  return L.runElf(opts, elf);
}

const a = runWith(false);
const b = runWith(true);

// 1. 輸出與結束碼
const text = new TextDecoder().decode(a.stdout);
check(text === MSG, 'write(1,…) 輸出是 "' + MSG.replace('\n', '\\n') + '"，實際 ' + JSON.stringify(text));
check(a.exitCode === 7, 'exit(7) 的結束碼是 7，實際 ' + a.exitCode);

// 2. 系統呼叫記錄（號碼、回傳值）
const logStr = (log) => log.map((e) => e.nr + '->' + e.ret).join(' ');
check(logStr(a.log) === '4->12 4->-9 998->-38 1->0', '系統呼叫序列 write→12、壞 fd→-9、未知→-38、exit→0；實際 ' + logStr(a.log));

// 3. 翻譯版與直譯版一致
const tb = new TextDecoder().decode(b.stdout);
check(tb === text, 'JIT 的輸出與直譯相同');
check(b.exitCode === a.exitCode, 'JIT 的結束碼與直譯相同');
check(logStr(b.log) === logStr(a.log), 'JIT 的系統呼叫序列與直譯相同');
// 不含燃料槽（slot 14）：它是計數器，直譯與翻譯扣的時機不同
const noFuel = (cpu) => { const x = Array.from(cpu.S); x[14] = 0; return x; };
check(JSON.stringify(noFuel(a.cpu)) === JSON.stringify(noFuel(b.cpu)), 'JIT 的 CPU 狀態與直譯相同');
check(b.cpu.stats.compiled >= 1 && b.cpu.stats.jitCalls >= 1, 'JIT 確實有編譯並被呼叫');

// 4. 錯誤的 ELF 要丟錯，不默默跑
{
  const cpu = new X.X86Cpu({ memBytes: 1 << 20 });
  const bad = elf.slice(); bad[0] = 0;
  assert.throws(() => L.loadElf(cpu, bad), /bad magic/); ok++;
  const rel = elf.slice(); new DataView(rel.buffer).setUint16(16, 1, true);
  assert.throws(() => L.loadElf(cpu, rel), /only ET_EXEC/); ok++;
  const x64 = elf.slice(); new DataView(x64.buffer).setUint16(18, 62, true);
  assert.throws(() => L.loadElf(cpu, x64), /not EM_386/); ok++;
}

console.log('linux_abi: ' + ok + ' assertions passed');
