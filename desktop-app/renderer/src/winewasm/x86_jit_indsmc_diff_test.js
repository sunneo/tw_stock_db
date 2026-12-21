// §2.455 ind collect SMC seed 放行（cpu.indSmcCollect）差分測試。
// STUB 在 SMC 頁：knob 關＝seed 排除（indDeclineExcludedSeed_Smc）、
// knob 開＝collect＋guard inline；patch STUB 後再入 PROG，入口 validateBlock
// 須 evict 且結果＝直譯（新位元組生效）。全狀態比對 interp。
// node renderer/src/winewasm/x86_jit_indsmc_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, STUB = 0x2000, OTHER = 0x3100, STUBJ = 0x4000, DONE = 0x4100, ESP0 = 0xf000, MEM = 1 << 20;
const SLOT = 0x8000;
function putAll(mem) {
  mem.set([0xa1, SLOT & 255, (SLOT >> 8) & 255, 0, 0, 0xff, 0xd0,
           0x8b, 0x0d, (SLOT + 4) & 255, ((SLOT + 4) >> 8) & 255, 0, 0, 0xff, 0xe1], PROG);
  mem.set([0x43, 0x43, 0x43, 0xc3], STUB);          // inc ebx x3; ret（SMC 頁）
  mem.set([0x42, 0xc3], OTHER);                     // inc edx; ret
  const rel = DONE - (STUBJ + 6);
  mem.set([0x43, 0xe9, rel & 255, (rel >> 8) & 255, (rel >> 16) & 255, (rel >> 24) & 255], STUBJ);
  mem.set([0xc3], DONE);
}
function mkCpu(mode) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode !== 'interp') {
    cpu.jitEnable = 'pgo';
    cpu.indirectProfile = new Map([
      [PROG + 5, { kind: 'call', total: 100, targets: new Map([[STUB, 95], [OTHER, 5]]) }],
      [PROG + 13, { kind: 'jmp', total: 100, targets: new Map([[STUBJ, 92], [DONE, 8]]) }],
    ]);
    if (mode === 'pgo-smc') cpu.indSmcCollect = 1;
  }
  const mem = new Uint8Array(cpu.buf);
  putAll(mem);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint32(SLOT, STUB, true);
  cpu.dv.setUint32(SLOT + 4, STUBJ, true);
  cpu.smcPages = new Set([STUB >>> 12]);
  return cpu;
}
function runSeq(mode) {
  const cpu = mkCpu(mode);
  cpu.run(PROG);
  const ebx1 = cpu.S[3];
  // patch SMC 頁：inc ebx x3 -> inc edx x2; nop; ret
  new Uint8Array(cpu.buf).set([0x42, 0x42, 0x90, 0xc3], STUB);
  cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  return { cpu, ebx1 };
}
const ref = runSeq('interp');
console.log('interp ebx1', ref.ebx1, 'ebx', ref.cpu.S[3], 'edx', ref.cpu.S[2]);
assert.strictEqual(ref.ebx1, 4);            // call STUB +3、jmp STUBJ +1
assert.strictEqual(ref.cpu.S[3], 5);        // patch 後只剩 STUBJ +1
assert.strictEqual(ref.cpu.S[2], 2);        // patch 後 inc edx x2
for (const mode of ['pgo', 'pgo-smc']) {
  const r = runSeq(mode);
  assert.strictEqual(Array.from(r.cpu.S.slice(0, 12)).join(), Array.from(ref.cpu.S.slice(0, 12)).join(),
    mode + ' 全狀態＝直譯（含 patch 後）ebx=' + r.cpu.S[3] + '/' + ref.cpu.S[3] + ' edx=' + r.cpu.S[2] + '/' + ref.cpu.S[2]);
  const c = r.cpu.stats.jitBfs.pgo;
  console.log(mode, JSON.stringify(c));
  if (mode === 'pgo') assert.ok((c.indDeclineExcludedSeed_Smc || 0) >= 1, 'knob 關 SMC seed 應排除');
  if (mode === 'pgo-smc') {
    assert.ok((c.indCollectedSmcSeed || 0) >= 1, 'knob 開 SMC seed 應回收');
    assert.ok(!c.indDeclineExcludedSeed_Smc, 'knob 開不應再排除 SMC seed');
  }
}
console.log('indsmc diff ok');
