// §2.459 collect scanCache 差分測試：scanBlock 結果跨 collect 共享，
// 命中整段位元組比對、guest patch 後重 collect 拿到新解碼（SMC evict 語意不變）、
// knob cpu.scanCacheOff 關閉時行為不變且不計 hits。
// node renderer/src/winewasm/x86_jit_scancache_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
// main1: mov ecx,20; L: call F; dec ecx; jne L; mov [0x3000],eax; ret
// main2: call F; mov [0x3004],eax; ret   （collect 會掃到 F，驗 patch 後重掃）
// F: add eax,IMM; ret
function program(imm) {
  const b = []; const at = () => PROG + b.length;
  b.push(0xb9, 20, 0, 0, 0);
  const L = at(); b.push(0xe8, 0, 0, 0, 0); const callFix1 = b.length - 4;
  b.push(0x49); b.push(0x75, (L - (at() + 2)) & 0xff);
  b.push(0xa3, 0x00, 0x30, 0x00, 0x00); b.push(0xc3);
  const main2 = at();
  b.push(0xe8, 0, 0, 0, 0); const callFix2 = b.length - 4;
  b.push(0xa3, 0x04, 0x30, 0x00, 0x00); b.push(0xc3);
  const F = at();
  b.push(0x83, 0xc0, imm); const immAt = at() - 1;
  b.push(0xc3);
  const entryA = at(); b.push(0xeb, 0x00); const jmpFixA = b.length - 1;  // A: jmp S
  const entryB = at(); b.push(0xeb, 0x00); const jmpFixB = b.length - 1;  // B: jmp S
  const S = at(); b.push(0x83, 0xc2, 0x07); b.push(0xc3);                 // S: add edx,7; ret
  b[jmpFixA] = (S - (PROG + jmpFixA + 1)) & 0xff;
  b[jmpFixB] = (S - (PROG + jmpFixB + 1)) & 0xff;
  for (const fix of [callFix1, callFix2]) {
    const rel = F - (PROG + fix + 4);
    b[fix] = rel & 0xff; b[fix + 1] = (rel >> 8) & 0xff;
    b[fix + 2] = (rel >> 16) & 0xff; b[fix + 3] = (rel >> 24) & 0xff;
  }
  return { bytes: new Uint8Array(b), main2, F, immAt, entryA, entryB };
}
function mkCpu(mode) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'off') cpu.scanCacheOff = 1;
  return cpu;
}
function runMain(cpu, entry, bytes) {
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(entry);
}
const p3 = program(3);
for (const mode of ['interp', 'on', 'off']) {
  const cpu = mkCpu(mode);
  runMain(cpu, PROG, p3.bytes);
  assert.strictEqual(cpu.dv.getInt32(0x3000, true), 60, mode + ' eax=20*3');
  if (mode === 'on') {
    // A/B 兩入口 collect 都掃共享後繼 S，第二次應命中 scanCache
    for (const entry of [p3.entryA, p3.entryB]) {
      cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
      cpu.run(entry);
      assert.strictEqual(cpu.S[2], 7, 'shared S edx=7');
    }
    assert.ok((cpu.stats.scanCacheHits || 0) > 0, 'scanCache 應有命中 ' + JSON.stringify(cpu.stats.scanCacheHits));
    assert.ok((cpu.stats.scanCacheMisses || 0) > 0, 'scanCache 應有 miss');
    console.log('on hits/misses', cpu.stats.scanCacheHits, cpu.stats.scanCacheMisses, 'cache size', cpu.scanCache.size);
  }
  if (mode === 'off') assert.strictEqual(cpu.stats.scanCacheHits, undefined, 'knob 關不計 hits');
}
// patch：同 cpu 先跑 imm=3（F 掃描入快取），改 imm=10 後跑 main2，
// collect(main2) 掃 F 時位元組不符 -> 重掃 -> decodeAt SMC evict -> 新解碼生效。
{
  const cpu = mkCpu('on');
  runMain(cpu, PROG, p3.bytes);
  assert.strictEqual(cpu.dv.getInt32(0x3000, true), 60, 'patch 前');
  const hitsBefore = cpu.stats.scanCacheHits || 0;
  new Uint8Array(cpu.buf)[p3.immAt] = 10;
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(p3.main2);
  assert.strictEqual(cpu.dv.getInt32(0x3004, true), 10, 'patch 後 main2 應拿到新 imm');
  console.log('patch ok, hits before/after', hitsBefore, cpu.stats.scanCacheHits, 'smc', cpu.stats.smc);
}
// §2.466 tcacheKey per-block hash 等價：同 bytes 同 key、改 1 byte 不同 key、
// scanCacheOff fallback 現算 bh 與快取路徑同 key（key 值不依賴快取狀態）。
{
  const keysOf = (mode, bytes, entry) => {
    const cpu = mkCpu(mode); const keys = [];
    cpu.translationCache = { get: (k) => { keys.push(k); return null; }, put: () => {} };
    runMain(cpu, entry, bytes);
    return keys;
  };
  const kOn = keysOf('on', p3.bytes, PROG);
  const kOn2 = keysOf('on', p3.bytes, PROG);
  const kOff = keysOf('off', p3.bytes, PROG);
  assert.ok(kOn.length > 0, 'tcache key 應被查詢');
  assert.deepStrictEqual(kOn2, kOn, '同 bytes 同 key');
  assert.deepStrictEqual(kOff, kOn, 'scanCacheOff fallback 同 key');
  const p10 = program(10);
  const kPatch = keysOf('on', p10.bytes, PROG);
  assert.notDeepStrictEqual(kPatch, kOn, '改 imm 後 key 應不同');
  console.log('tcacheKey bh equivalence ok', kOn[0]);
}
console.log('scancache diff test OK');
