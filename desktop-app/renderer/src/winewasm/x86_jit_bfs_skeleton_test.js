// §2.284 BFS 骨架差分測試（§2.285 lazyflags、§2.287 superblock、§2.288 regpromo、§2.289 pgo、§2.290 heuristic、§2.291 blocklto 真 codegen；§2.286 tiered 功能本體在
// factory/分派器層、translate 層仍 byte-identical，七概念功能本體齊）：
// jitEnable 預設關＝byte-identical；只開 translate 層未實作概念
// bytes 逐 byte 相同；開 lazyflags bytes 不同且 saved>0；執行結果與直譯一致。
// node renderer/src/winewasm/x86_jit_bfs_skeleton_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
assert.deepStrictEqual(J.JIT_BFS, ['lazyflags', 'regpromo', 'superblock', 'tiered', 'pgo', 'heuristic', 'blocklto']);

// 程式：mov eax,0; mov ecx,N; L1: add eax,ecx; dec ecx; cmp ecx,0; jne L1; ret
function program(N) {
  const a = new W.Asm(PROG);
  a.movi('eax', 0); a.movi('ecx', N);
  a.label('L1'); a.addrr('eax', 'ecx'); a.dec('ecx'); a.cmpri8('ecx', 0); a.jcc8(5, 'L1'); a.jcc8(-1, 'DONE'); a.label('DONE'); a.ret();   // §2.287 無條件邊供 superblock 拉直
  return a.finish().bytes;
}
const bytes = program(1000);
function mkCpu() {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu;
}
// 1) translate：關 vs 開全概念（lazyflags 真 codegen，bytes 不同、saved>0）；
//    只開其餘六概念逐 byte 相同、saved=0（tiered 本體在 factory，見 tiered 差分測試）
{
  const cpu = mkCpu();
  const blocks = J.collect(cpu, PROG);
  const base = { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared, stackFloor: cpu.stackFloor, chain: !!cpu.table, tableLength: () => (cpu.table ? cpu.table.length : 0), escRecs: [] };
  const off = J.translate(blocks, PROG, { ...base, escRecs: [] });
  const bfs = {};
  const on = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: J.JIT_BFS.join(','), bfsStats: bfs });
  assert.ok(!Buffer.from(on).equals(Buffer.from(off)), 'lazyflags 真 codegen 後全開 bytes 應不同');
  for (const g of J.JIT_BFS) {
    assert.ok(bfs[g] && bfs[g].composites === 1 && bfs[g].instrs > 0, g + ' counters 應有計數');
    if (g === 'lazyflags') assert.ok(bfs[g].saved > 0 && bfs[g].pfDeferred > 0, 'lazyflags saved/pfDeferred 應 >0');
    else if (g === 'superblock') assert.ok(bfs[g].saved > 0 && bfs[g].straightened > 0, 'superblock saved/straightened 應 >0');
    else if (g === 'pgo') assert.ok(bfs[g].saved > 0 && (bfs[g].layoutLinear >= 1 || bfs[g].layoutTrees >= 1), 'pgo saved/layout 應 >0');
    else assert.strictEqual(bfs[g].saved, 0, g + ' 骨架期 saved 恆 0');
  }
  assert.ok(bfs.lazyflags.flagWrites > 0 && bfs.pgo.hit > 0 && bfs.superblock.hit > 0, '機會量應 >0');
  for (const g of J.JIT_BFS.filter((x) => x !== 'lazyflags' && x !== 'superblock' && x !== 'regpromo' && x !== 'pgo' && x !== 'heuristic')) {
    const b1 = {};
    const one = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: g, bfsStats: b1 });
    assert.ok(Buffer.from(one).equals(Buffer.from(off)), '只開 ' + g + '（骨架）byte-identical');
    assert.deepStrictEqual(Object.keys(b1), [g], '只開 ' + g + ' 只計該概念');
  }
  const bfsSb = {};
  const sb = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'superblock', bfsStats: bfsSb });
  assert.ok(!Buffer.from(sb).equals(Buffer.from(off)), '只開 superblock bytes 應不同（真 codegen）');
  assert.ok(bfsSb.superblock.straightened >= 1, 'superblock 應拉直 entry->loop 邊');
  assert.deepStrictEqual(Object.keys(bfsSb), ['superblock'], '只開 superblock 只計該概念');
  // §2.288 regpromo 真 codegen：RMW 程式（add [ebx+16],eax 迴圈）只開 regpromo bytes 不同、eaCse>0
  {
    const cpu2 = mkCpu();
    const rmw = new Uint8Array([0xbb, 0x00, 0x30, 0x00, 0x00, 0xb9, 10, 0, 0, 0,
      0x01, 0x43, 0x10, 0x49, 0x75, 0xfa, 0xc3]);   // mov ebx,0x3000; mov ecx,10; L: add [ebx+16],eax; dec ecx; jne L; ret
    new Uint8Array(cpu2.buf).set(rmw, PROG);
    const blocks2 = J.collect(cpu2, PROG);
    const off2 = J.translate(blocks2, PROG, { ...base, escRecs: [] });
    const bfsRp = {};
    const rp = J.translate(blocks2, PROG, { ...base, escRecs: [], jitEnable: 'regpromo', bfsStats: bfsRp });
    assert.ok(!Buffer.from(rp).equals(Buffer.from(off2)), '只開 regpromo bytes 應不同（真 codegen）');
    assert.ok(bfsRp.regpromo.eaCse >= 1 && bfsRp.regpromo.saved >= 1, 'regpromo eaCse/saved 應 >0');
    assert.deepStrictEqual(Object.keys(bfsRp), ['regpromo'], '只開 regpromo 只計該概念');
  }
  // §2.289 pgo 真 codegen：只開 pgo（in-edge 結構權重）bytes 不同、saved>0
  {
    const bfsPgo = {};
    const pg = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'pgo', bfsStats: bfsPgo });
    assert.ok(!Buffer.from(pg).equals(Buffer.from(off)), '只開 pgo bytes 應不同（真 layout）');
    assert.ok(bfsPgo.pgo.saved > 0, 'pgo saved 應 >0');
    assert.deepStrictEqual(Object.keys(bfsPgo), ['pgo'], '只開 pgo 只計該概念');
  }
  // §2.290 heuristic 真 codegen：fill 形狀程式只開 heuristic bytes 不同、matched/saved>0；本程式非 fill 形狀故上方 byte-identical
  {
    const cpu3 = mkCpu();
    const fill = new Uint8Array([0x88, 0x07, 0x47, 0x49, 0x75, 0xfa, 0xc3]);   // mov [edi],al; inc edi; dec ecx; jne; ret
    new Uint8Array(cpu3.buf).set(fill, PROG);
    const blocks3 = J.collect(cpu3, PROG);
    const off3 = J.translate(blocks3, PROG, { ...base, escRecs: [] });
    const bfsHe = {};
    const he = J.translate(blocks3, PROG, { ...base, escRecs: [], jitEnable: 'heuristic', bfsStats: bfsHe });
    assert.ok(!Buffer.from(he).equals(Buffer.from(off3)), '只開 heuristic（fill 形狀）bytes 應不同（真 codegen）');
    assert.ok(bfsHe.heuristic.matched >= 1 && bfsHe.heuristic.saved >= 1, 'heuristic matched/saved 應 >0');
    assert.deepStrictEqual(Object.keys(bfsHe), ['heuristic'], '只開 heuristic 只計該概念');
  }
  // §2.291 blocklto 真 codegen：call 小 callee 程式只開 blocklto bytes 不同、inlinedCalls/saved>0；本程式無 call 故上方 byte-identical
  {
    const cpu4 = mkCpu();
    const a4 = new W.Asm(PROG);
    a4.movi('ecx', 10); a4.label('L4'); a4.call('F4'); a4.dec('ecx'); a4.jcc8(5, 'L4'); a4.ret();
    a4.label('F4'); a4.addrr('eax', 'ecx'); a4.ret();
    new Uint8Array(cpu4.buf).set(a4.finish().bytes, PROG);
    const blocks4 = J.collect(cpu4, PROG);
    const off4 = J.translate(blocks4, PROG, { ...base, escRecs: [] });
    const bfsLto = {};
    const lto = J.translate(blocks4, PROG, { ...base, escRecs: [], jitEnable: 'blocklto', bfsStats: bfsLto });
    assert.ok(!Buffer.from(lto).equals(Buffer.from(off4)), '只開 blocklto（call 小 callee）bytes 應不同（真 codegen）');
    assert.ok(bfsLto.blocklto.inlinedCalls >= 1 && bfsLto.blocklto.saved >= 1, 'blocklto inlinedCalls/saved 應 >0');
    assert.deepStrictEqual(Object.keys(bfsLto), ['blocklto'], '只開 blocklto 只計該概念');
  }
  const bfs2 = {};
  const lz = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'lazyflags', bfsStats: bfs2 });
  assert.ok(!Buffer.from(lz).equals(Buffer.from(off)), '只開 lazyflags bytes 應不同（真 codegen）');
  assert.deepStrictEqual(Object.keys(bfs2), ['lazyflags'], '只開 lazyflags 只計該概念');
  const bfs3 = {};
  J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: '', bfsStats: bfs3 });
  assert.deepStrictEqual(bfs3, {}, 'jitEnable 空字串不得計數');
  console.log('bfs counters sample', JSON.stringify(bfs), 'bytes off/on', off.length, on.length);
}
// 2) 執行差分：直譯 vs JIT 預設 vs JIT 全概念開啟（含 PF slot 18）
for (const enable of [null, J.JIT_BFS.join(',')]) {
  const ai = new X.X86Cpu({ memBytes: MEM });
  new Uint8Array(ai.buf).set(bytes, PROG); ai.S.fill(0); ai.S[4] = ESP0; ai.dv.setUint32(ESP0, X.HALT, true);
  ai.run(PROG);
  const bj = mkCpu();
  if (enable) bj.jitEnable = enable;
  bj.run(PROG);
  assert.strictEqual(bj.S[0], ai.S[0], 'enable=' + enable + ' 結果＝直譯');
  assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'enable=' + enable + ' 狀態一致');
  assert.strictEqual(bj.S[18], ai.S[18], 'enable=' + enable + ' PF 一致');
  if (enable) assert.ok(bj.stats.jitBfs && bj.stats.jitBfs.lazyflags.composites >= 1, 'factory 應累計 jitBfs');
  else assert.ok(!bj.stats.jitBfs, '預設關不得建立 jitBfs');
}
console.log('x86_jit_bfs_skeleton_test: ok');
