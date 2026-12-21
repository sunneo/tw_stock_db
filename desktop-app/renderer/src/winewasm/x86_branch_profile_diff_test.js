// §2.320 分支方向 profile（cpu.branchProfile，opt-in）差分測試：
// 開計數與預設關執行結果全狀態一致；taken/fall 計數精確（含 loop cc<=-3 路徑）。
// node renderer/src/winewasm/x86_branch_profile_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
function program() {
  const b = [];
  b.push(0xb9, 50, 0, 0, 0);                  // mov ecx,50
  b.push(0x31, 0xc0);                         // xor eax,eax
  const L = PROG + b.length;
  b.push(0x40);                               // L: inc eax
  b.push(0x83, 0xf8, 25);                     // cmp eax,25
  const jeAt = PROG + b.length;
  b.push(0x74, 0x03);                         // je +3（只在 eax=25 taken 一次）
  b.push(0x83, 0xc2, 0x01);                   // add edx,1
  const loopAt = PROG + b.length;
  b.push(0xe2, (L - (PROG + b.length + 2)) & 0xff);  // loop L（ecx 遞減，49 taken / 1 fall）
  b.push(0xc3);                               // ret
  return { bytes: new Uint8Array(b), jeAt, loopAt };
}
const { bytes, jeAt, loopAt } = program();
function mkCpu(profile) {
  const cpu = new X.X86Cpu({ memBytes: MEM });
  if (profile) cpu.branchProfile = new Map();
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu;
}
const off = mkCpu(false); off.run(PROG);
assert.strictEqual(off.branchProfile, undefined, '預設關不得建立 branchProfile');
const on = mkCpu(true); on.run(PROG);
assert.strictEqual(Array.from(on.S.slice(0, 20)).join(), Array.from(off.S.slice(0, 20)).join(),
  '開計數狀態＝預設關');
assert.deepStrictEqual(on.branchProfile.get(jeAt), { taken: 1, fall: 49 }, 'je taken/fall');
assert.deepStrictEqual(on.branchProfile.get(loopAt), { taken: 49, fall: 1 }, 'loop taken/fall');
assert.strictEqual(on.branchProfile.size, 2, '只計 jcc 站點');
console.log('branchProfile', JSON.stringify([...on.branchProfile.entries()]));
// §2.435 自動接線：jitEnable 含 superblock 自動建立 branchProfile（正式路徑不再靠 sampler），
// 不含（產品預設 tiered,regpromo）不建立；pgo 自動建立 indirectProfile、superblock 不連帶。
{
  const auto = new X.X86Cpu({ memBytes: MEM, jitEnable: 'tiered,regpromo,superblock,pgo' });
  assert.ok(auto.branchProfile instanceof Map, 'superblock 自動建立 branchProfile');
  assert.ok(auto.indirectProfile instanceof Map, 'pgo 自動建立 indirectProfile');
  new Uint8Array(auto.buf).set(bytes, PROG);
  auto.S.fill(0); auto.S[4] = ESP0; auto.dv.setUint32(ESP0, X.HALT, true);
  auto.run(PROG);
  assert.deepStrictEqual(auto.branchProfile.get(jeAt), { taken: 1, fall: 49 }, '自動計數 je');
  assert.deepStrictEqual(auto.branchProfile.get(loopAt), { taken: 49, fall: 1 }, '自動計數 loop');
  const prod = new X.X86Cpu({ memBytes: MEM, jitEnable: 'tiered,regpromo' });
  assert.strictEqual(prod.branchProfile, undefined, '預設檔位不建立 branchProfile');
  assert.strictEqual(prod.indirectProfile, undefined, '預設檔位不建立 indirectProfile');
  const sbOnly = new X.X86Cpu({ memBytes: MEM, jitEnable: 'superblock' });
  assert.ok(sbOnly.branchProfile instanceof Map && sbOnly.indirectProfile === undefined,
    'superblock 只建 branchProfile');
  const late = new X.X86Cpu({ memBytes: MEM, jitEnable: 'tiered,regpromo' });
  late.jitEnable = 'tiered,regpromo,superblock';   // sampler probe 路徑：建構後覆寫
  assert.ok(late.branchProfile instanceof Map, '建構後設定 superblock 也自動建立');
  assert.strictEqual(late.jitEnable, 'tiered,regpromo,superblock', 'getter 回讀');
  console.log('auto-wiring §2.435 ok');
}
console.log('x86_branch_profile_diff_test: ok');
