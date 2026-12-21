// §2.406 pgo 間接 guard 差分測試：collect 擴收熱目標＋calli/jmpi guard inline。
// 命中/未命中/esp 目標/記憶體目標/迴圈多呼叫，interp vs off vs pgo(無 profile)
// vs pgo+profile vs indGuard=0 全狀態一致；無 profile/indGuard=0 bytes identical。
// node renderer/src/winewasm/x86_jit_indguard_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, STUB = 0x2000, OTHER = 0x2100, DONE = 0x2200, ESP0 = 0xf000, MEM = 1 << 20;
const SLOT = 0x8000;
// PROG: mov eax,[SLOT]; call eax; mov ecx,[SLOT]; jmp ecx   (ecx=STUB2/DONE2 由 SLOT2 決定)
// STUB: inc ebx x3; ret   OTHER: inc edx; ret
// jmp 目標: STUBJ inc ebx; jmp DONE ; DONE: ret
const STUBJ = 0x2300;
function bytes() {
  const m = new Map();
  const put = (a, arr) => m.set(a, arr);
  put(PROG, [0xa1, SLOT & 255, (SLOT >> 8) & 255, 0, 0,        // mov eax,[SLOT]
             0xff, 0xd0,                                       // call eax      @PROG+5
             0x8b, 0x0d, (SLOT + 4) & 255, ((SLOT + 4) >> 8) & 255, 0, 0, // mov ecx,[SLOT+4]
             0xff, 0xe1]);                                     // jmp ecx       @PROG+13
  put(STUB, [0x43, 0x43, 0x43, 0xc3]);
  put(OTHER, [0x42, 0xc3]);
  put(STUBJ, [0x43, 0xe9, 0, 0, 0, 0]); // inc ebx; jmp DONE (rel patched below)
  const rel = DONE - (STUBJ + 6);
  m.get(STUBJ)[2] = rel & 255; m.get(STUBJ)[3] = (rel >> 8) & 255;
  m.get(STUBJ)[4] = (rel >> 16) & 255; m.get(STUBJ)[5] = (rel >> 24) & 255;
  put(DONE, [0xc3]);
  return m;
}
const progBytes = bytes();
function mkCpu(mode, callTgt, jmpTgt) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode.startsWith('pgo')) {
    cpu.jitEnable = 'pgo';
    if (mode !== 'pgo-noprof') cpu.indirectProfile = new Map([
      [PROG + 5, { kind: 'call', total: 100, targets: new Map([[STUB, 95], [OTHER, 5]]) }],
      [PROG + 13, { kind: 'jmp', total: 100, targets: new Map([[STUBJ, 92], [DONE, 8]]) }],
    ]);
    if (mode === 'pgo-off') cpu.indGuard = 0;
  }
  const mem = new Uint8Array(cpu.buf);
  for (const [a, arr] of progBytes) mem.set(arr, a);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.dv.setUint32(SLOT, callTgt, true);
  cpu.dv.setUint32(SLOT + 4, jmpTgt, true);
  return cpu;
}
for (const [callTgt, jmpTgt, label] of [
  [STUB, STUBJ, 'hit/hit'], [OTHER, DONE, 'miss/miss'], [STUB, DONE, 'hit/miss'], [OTHER, STUBJ, 'miss/hit'],
]) {
  const ai = mkCpu('interp', callTgt, jmpTgt); ai.run(PROG);
  for (const mode of ['off', 'pgo-noprof', 'pgo', 'pgo-off']) {
    const cpu = mkCpu(mode, callTgt, jmpTgt); cpu.run(PROG);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
      label + ' ' + mode + ' 狀態＝直譯 ebx=' + cpu.S[3] + '/' + ai.S[3] + ' edx=' + cpu.S[2] + '/' + ai.S[2]);
    if (mode === 'pgo') {
      const c = cpu.stats.jitBfs.pgo;
      assert.ok(c.indGuardInlinedCall >= 1 && c.indGuardInlinedJmp >= 1, label + ' guard inline 計數 ' + JSON.stringify(c));
      assert.ok(c.indCollectedBlocks >= 2, label + ' collect 擴收 ' + JSON.stringify(c));
    }
  }
  console.log(label, 'ebx', ai.S[3], 'edx', ai.S[2], 'ok');
}
// call [esp]：push STUB; call [esp]; ret —— 目標讀取須在 push 返回位址之前
{
  const P2 = 0x3000;
  const code = [0x68, STUB & 255, (STUB >> 8) & 255, 0, 0, 0xff, 0x14, 0x24, 0x83, 0xc4, 0x04, 0xc3];
  const mk = (mode) => {
    const opts = { memBytes: MEM };
    if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
    const cpu = new X.X86Cpu(opts);
    if (mode === 'pgo') {
      cpu.jitEnable = 'pgo';
      cpu.indirectProfile = new Map([[P2 + 5, { kind: 'call', total: 50, targets: new Map([[STUB, 50]]) }]]);
    }
    const mem = new Uint8Array(cpu.buf);
    for (const [a, arr] of progBytes) mem.set(arr, a);
    mem.set(code, P2);
    cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
    return cpu;
  };
  const ai = mk('interp'); ai.run(P2);
  for (const mode of ['off', 'pgo']) {
    const cpu = mk(mode); cpu.run(P2);
    assert.strictEqual(cpu.S[3], ai.S[3], 'call [esp] ' + mode + ' ebx');
    assert.strictEqual(cpu.S[4], ai.S[4], 'call [esp] ' + mode + ' esp');
  }
  console.log('call [esp] ebx', ai.S[3], 'ok');
}
// bytes identical：pgo 無 profile ＝ pgo+profile+indGuard=0（同 collect 集合時）
{
  const cpu = mkCpu('pgo-noprof', STUB, STUBJ);
  const blocks = J.collect(cpu, PROG);
  assert.ok(!blocks.has(STUB), '無 profile 不擴收');
  const base = { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared, stackFloor: cpu.stackFloor, chain: false, escRecs: [] };
  const prof = mkCpu('pgo', STUB, STUBJ).indirectProfile;
  const a = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'pgo', bfsStats: {} });
  const b = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'pgo', bfsStats: {}, indirectProfile: prof, indGuard: 0 });
  assert.ok(Buffer.from(a).equals(Buffer.from(b)), 'indGuard=0 bytes identical');
  const cpu2 = mkCpu('pgo', STUB, STUBJ);
  const blocks2 = J.collect(cpu2, PROG);
  assert.ok(blocks2.has(STUB) && blocks2.has(STUBJ), '有 profile 擴收熱目標');
  console.log('collect/bytes ok, blocks', blocks.size, '->', blocks2.size);
}

// §2.411 indRootMax：56 指令 root stub。預設 48：整包可收但 guard Size decline
// （case A）／partial root 不收（case B，整包 77>64）；indRootMax=64：兩者皆 inline。
{
  const P3 = 0x4000, BIG = 0x5000, BIG2 = 0x5100, TAIL = 0x5200;
  const prog3 = [0xa1, SLOT & 255, (SLOT >> 8) & 255, 0, 0, 0xff, 0xd0, 0xc3]; // mov eax,[SLOT]; call eax; ret
  const big = [...Array(55).fill(0x43), 0xc3];                                // 55 inc ebx; ret（56 指令）
  const rel = TAIL - (BIG2 + 55 + 5);
  const big2 = [...Array(55).fill(0x43), 0xe9, rel & 255, (rel >> 8) & 255, (rel >> 16) & 255, (rel >> 24) & 255]; // 56 指令 root -> TAIL
  const tail = [...Array(20).fill(0x42), 0xc3];                               // 20 inc edx; ret
  const mk = (mode, tgt, rootMax) => {
    const opts = { memBytes: MEM };
    if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
    const cpu = new X.X86Cpu(opts);
    if (mode === 'pgo') {
      cpu.jitEnable = 'pgo';
      cpu.indirectProfile = new Map([[P3 + 5, { kind: 'call', total: 100, targets: new Map([[tgt, 100]]) }]]);
      if (rootMax !== undefined) cpu.indRootMax = rootMax;
    }
    const mem = new Uint8Array(cpu.buf);
    mem.set(prog3, P3); mem.set(big, BIG); mem.set(big2, BIG2); mem.set(tail, TAIL);
    cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
    cpu.dv.setUint32(SLOT, tgt, true);
    return cpu;
  };
  for (const [tgt, label, expEdx] of [[BIG, 'big-ret', 0], [BIG2, 'big-partial', 20]]) {
    const ai = mk('interp', tgt); ai.run(P3);
    assert.strictEqual(ai.S[3], 55, label + ' interp ebx'); assert.strictEqual(ai.S[2], expEdx, label + ' interp edx');
    // 預設 48：不 inline（A=Size decline、B=partial 不收 External），狀態仍＝直譯
    const c48 = mk('pgo', tgt);
    const blocks48 = J.collect(c48, P3);
    if (label === 'big-partial') assert.ok(!blocks48.has(BIG2), 'rootMax48 partial root 56 不收');
    c48.run(P3);
    assert.strictEqual(c48.S[3], 55, label + ' rootMax48 ebx'); assert.strictEqual(c48.S[2], expEdx, label + ' rootMax48 edx');
    assert.ok(!c48.stats.jitBfs.pgo.indGuardInlinedCall, label + ' rootMax48 不 inline ' + JSON.stringify(c48.stats.jitBfs.pgo));
    // indRootMax=64：partial 收 root＋guard inline，狀態＝直譯
    const c64 = mk('pgo', tgt, 64);
    assert.ok(J.collect(c64, P3).has(tgt), label + ' rootMax64 collect 收 root');
    c64.run(P3);
    assert.strictEqual(c64.S[3], 55, label + ' rootMax64 ebx'); assert.strictEqual(c64.S[2], expEdx, label + ' rootMax64 edx');
    assert.ok(c64.stats.jitBfs.pgo.indGuardInlinedCall >= 1, label + ' rootMax64 inline ' + JSON.stringify(c64.stats.jitBfs.pgo));
    console.log('indRootMax', label, '48 decline / 64 inline ok');
  }
}

console.log('x86_jit_indguard_diff_test: ok');
