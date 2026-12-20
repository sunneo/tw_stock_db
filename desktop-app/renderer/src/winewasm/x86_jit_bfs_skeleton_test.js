// §2.284 BFS 骨架差分測試：jitEnable 預設關＝byte-identical；開啟（analysis-only counters）
// 產出 bytes 與關閉時逐 byte 相同、執行結果與直譯一致、counters 有計數。
// node renderer/src/winewasm/x86_jit_bfs_skeleton_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
assert.deepStrictEqual(J.JIT_BFS, ['lazyflags', 'regpromo', 'superblock', 'tiered', 'pgo', 'heuristic']);

// 程式：mov eax,0; mov ecx,N; L1: add eax,ecx; dec ecx; cmp ecx,0; jne L1; ret
function program(N) {
  const a = new W.Asm(PROG);
  a.movi('eax', 0); a.movi('ecx', N);
  a.label('L1'); a.addrr('eax', 'ecx'); a.dec('ecx'); a.cmpri8('ecx', 0); a.jcc8(5, 'L1'); a.ret();
  return a.finish().bytes;
}
const bytes = program(1000);
function mkCpu() {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu;
}
// 1) translate byte-identical：關 / 開全概念 / 開單一概念，bytes 逐 byte 相同
{
  const cpu = mkCpu();
  const blocks = J.collect(cpu, PROG);
  const base = { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared, stackFloor: cpu.stackFloor, chain: !!cpu.table, tableLength: () => (cpu.table ? cpu.table.length : 0), escRecs: [] };
  const off = J.translate(blocks, PROG, { ...base, escRecs: [] });
  const bfs = {};
  const on = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: J.JIT_BFS.join(','), bfsStats: bfs });
  assert.strictEqual(on.length, off.length, 'jitEnable 開啟不得改變 bytes 長度');
  assert.ok(Buffer.from(on).equals(Buffer.from(off)), 'jitEnable 開啟（骨架）bytes 必須 byte-identical');
  for (const g of J.JIT_BFS) {
    assert.ok(bfs[g] && bfs[g].composites === 1 && bfs[g].instrs > 0, g + ' counters 應有計數');
    assert.strictEqual(bfs[g].saved, 0, g + ' 骨架期 saved 恆 0');
  }
  assert.ok(bfs.lazyflags.flagWrites > 0 && bfs.pgo.hit > 0 && bfs.superblock.hit > 0, '機會量應 >0');
  const bfs2 = {};
  const one = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'lazyflags', bfsStats: bfs2 });
  assert.ok(Buffer.from(one).equals(Buffer.from(off)), '單一概念開啟亦 byte-identical');
  assert.deepStrictEqual(Object.keys(bfs2), ['lazyflags'], '只開 lazyflags 只計該概念');
  const bfs3 = {};
  J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: '', bfsStats: bfs3 });
  assert.deepStrictEqual(bfs3, {}, 'jitEnable 空字串不得計數');
  console.log('bfs counters sample', JSON.stringify(bfs));
}
// 2) 執行差分：直譯 vs JIT 預設 vs JIT 全概念開啟
for (const enable of [null, J.JIT_BFS.join(',')]) {
  const ai = new X.X86Cpu({ memBytes: MEM });
  new Uint8Array(ai.buf).set(bytes, PROG); ai.S.fill(0); ai.S[4] = ESP0; ai.dv.setUint32(ESP0, X.HALT, true);
  ai.run(PROG);
  const bj = mkCpu();
  if (enable) bj.jitEnable = enable;
  bj.run(PROG);
  assert.strictEqual(bj.S[0], ai.S[0], 'enable=' + enable + ' 結果＝直譯');
  assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'enable=' + enable + ' 狀態一致');
  if (enable) assert.ok(bj.stats.jitBfs && bj.stats.jitBfs.lazyflags.composites >= 1, 'factory 應累計 jitBfs');
  else assert.ok(!bj.stats.jitBfs, '預設關不得建立 jitBfs');
}
console.log('x86_jit_bfs_skeleton_test: ok');
