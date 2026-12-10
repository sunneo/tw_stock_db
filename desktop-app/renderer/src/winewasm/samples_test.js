// 樣本測試：samples/ 裡的三支 i386 靜態 ELF（intcalc、strproc、sort）各跑三組輸入，
// 直譯與 wasm 翻譯的 stdout、結束碼都必須與 WSL 原生執行的結果（expected/）逐位元組一致。
// 用法：node samples_test.js   （ELF 先用 samples/build.sh 在 WSL 編好；expected 用 samples/record_wsl.js 錄製）
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');

const SAMPLES = path.join(__dirname, 'samples');
const cases = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'cases.json'), 'utf8'));
const MAX_INSTR = 500000000;   // 上限：有迴圈 bug 時以錯誤結束，不會卡住

function readExpected(name) {
  const out = fs.readFileSync(path.join(SAMPLES, 'expected', name + '.out'));
  const code = parseInt(fs.readFileSync(path.join(SAMPLES, 'expected', name + '.code'), 'utf8'), 10);
  return { out, code };
}

let ok = 0;
const report = {};
for (const c of cases) {
  const elf = fs.readFileSync(path.join(SAMPLES, c.prog + '.elf'));
  const stdin = c.stdin ? fs.readFileSync(path.join(SAMPLES, c.stdin)) : new Uint8Array(0);
  const exp = readExpected(c.name);
  for (const jit of [false, true]) {
    const label = c.name + (jit ? ' [jit]' : ' [interp]');
    const r = runElf(elf, { args: c.args || [], stdin, jit, threshold: 2, maxInstructions: MAX_INSTR, argv0: c.prog });
    assert.strictEqual(r.error, null, label + ': ' + r.error);
    assert.strictEqual(r.exitCode, exp.code, label + ': exit code');
    assert.ok(Buffer.from(r.stdout).equals(Buffer.from(exp.out)),
      label + ': stdout differs\n--- expected\n' + exp.out.toString('latin1') + '\n--- got\n' + Buffer.from(r.stdout).toString('latin1'));
    if (jit) {
      report[c.name] = { compiled: r.stats.compiled, failed: r.stats.failed.length, interp: r.stats.interp, jitCalls: r.stats.jitCalls };
    }
    ok++;
  }
}
// ---- 失敗路徑：不支援的指令、無窮迴圈、無窮遞迴、外部要求停止。每個案例都要在限定的步數內結束（不卡死）。----
// 用位元組組出一個只有一個 PT_LOAD 段的 ELF32（入口在 code 的開頭）。
function makeElf(code) {
  const hdr = 52, phSize = 32, codeOff = hdr + phSize, total = codeOff + code.length;
  const b = Buffer.alloc(total);
  b.write('\x7fELF', 0, 'latin1'); b[4] = 1; b[5] = 1; b[6] = 1;
  b.writeUInt16LE(2, 16); b.writeUInt16LE(3, 18); b.writeUInt32LE(1, 20);
  b.writeUInt32LE(0x10000 + codeOff, 24); b.writeUInt32LE(hdr, 28);
  b.writeUInt16LE(hdr, 40); b.writeUInt16LE(phSize, 42); b.writeUInt16LE(1, 44);
  b.writeUInt32LE(1, hdr); b.writeUInt32LE(0, hdr + 4); b.writeUInt32LE(0x10000, hdr + 8); b.writeUInt32LE(0x10000, hdr + 12);
  b.writeUInt32LE(total, hdr + 16); b.writeUInt32LE(total, hdr + 20); b.writeUInt32LE(5, hdr + 24); b.writeUInt32LE(0x1000, hdr + 28);
  Buffer.from(code).copy(b, codeOff);
  return new Uint8Array(b);
}
const LIMIT_CASES = [
  { name: 'unsupported-x87', code: [0xdf, 0x20, 0xc3], expect: /unsupported opcode 0xdf at eip 0x1[0-9a-f]+ \(bytes df 20 c3/ },   // fbld 尚未實作（BCD；其餘 x87 已支援）
  { name: 'infinite-loop', code: [0xeb, 0xfe], expect: /instruction limit reached/, opts: { maxInstructions: 2000000 } },
  // 無窮遞迴：堆疊一路長到 guard（未映射頁）→ SIGSEGV（Linux 語意；不再是固定下限的「堆疊溢位」錯誤）
  { name: 'infinite-recursion', code: [0xe8, 0xfb, 0xff, 0xff, 0xff], expectSig: 11 },
];
for (const lc of LIMIT_CASES) {
  for (const jit of [false, true]) {
    const r = runElf(makeElf(lc.code), Object.assign({ jit, threshold: 2, maxInstructions: 50000000 }, lc.opts || {}));
    const label = 'limit ' + lc.name + (jit ? ' [jit]' : ' [interp]');
    if (lc.expectSig) {
      assert.ok(r.fault && r.fault.sig === lc.expectSig, label + ': expected SIGSEGV fault, got ' + JSON.stringify(r));
    } else {
      assert.ok(r.error && lc.expect.test(r.error), label + ': got error ' + JSON.stringify(r.error));
    }
    // 信號結束：exitCode 為 128+信號（Linux shell 慣例）；其他錯誤 exitCode 為 null
    assert.strictEqual(r.exitCode, lc.expectSig ? 128 + lc.expectSig : null, label + ': exitCode');
    ok++;
  }
}
for (const jit of [false, true]) {
  let calls = 0;
  const r = runElf(makeElf([0xeb, 0xfe]), { jit, threshold: 2, shouldStop: () => ++calls > 3, maxInstructions: 50000000 });
  assert.ok(r.error && /stopped/.test(r.error), 'stop request: got ' + JSON.stringify(r.error));
  ok++;
}

for (const [k, v] of Object.entries(report)) {
  console.log('  ' + k + ': compiled=' + v.compiled + ' jitCalls=' + v.jitCalls + ' interpSteps=' + v.interp + ' failedCompiles=' + v.failed);
}
console.log('samples: ' + ok + ' runs passed (' + cases.length + ' cases x interp/jit, byte-equal to WSL-native expected/)');
