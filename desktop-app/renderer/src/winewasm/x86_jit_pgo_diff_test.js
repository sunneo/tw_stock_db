// §2.289 pgo 功能本體差分測試：profile 加權分派 layout（線性熱區塊前排／二元樹
// 依累計權重切分）。guard：profile 只是佈局提示，任何權重（含極端偏斜、錯誤
// profile）下執行結果與直譯一致；成本未改善不套用。預設關 byte-identical
// （skeleton 測試驗證）。直譯 vs JIT 預設關 vs jitEnable=pgo 全狀態一致。
// node renderer/src/winewasm/x86_jit_pgo_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
function program() {
  const b = [];
  b.push(0xb9, 200, 0, 0, 0);                 // mov ecx,200
  b.push(0x31, 0xc0);                         // xor eax,eax
  b.push(0x31, 0xd2);                         // xor edx,edx
  const L = PROG + b.length;
  b.push(0x40);                               // L: inc eax
  for (let k = 0; k < 12; k++) {
    b.push(0x83, 0xf8, k * 17);               // cmp eax,k*17
    b.push(0x75, 0x03);                       // jne +3
    b.push(0x83, 0xc2, 0x01);                 // add edx,1
  }
  b.push(0x49);                               // dec ecx
  b.push(0x75, (L - (PROG + b.length + 2)) & 0xff);  // jne L
  b.push(0xc3);                               // ret
  return new Uint8Array(b);
}
const bytes = program();
function mkCpu(mode) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'pgo') {
    cpu.jitEnable = 'pgo';
    // 極端偏斜 profile：入口與迴圈頭權重壓倒性高（錯誤/過期 profile 也必須正確）
    cpu.pgoProfile = new Map([[PROG, 100000], [PROG + 9, 50000]]);
  }
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu;
}
// translate 層：偏斜權重 bytes 不同、saved>0、layoutTrees>=1
{
  const cpu = mkCpu('off');
  const blocks = J.collect(cpu, PROG);
  assert.ok(blocks.size > 8, '複合區塊 >8 走二元樹，實際 ' + blocks.size);
  const base = { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared, stackFloor: cpu.stackFloor, chain: false, escRecs: [] };
  const off = J.translate(blocks, PROG, { ...base, escRecs: [] });
  const bfs = {};
  const weights = new Map([[PROG, 100000]]);
  const on = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'pgo', bfsStats: bfs, pgoWeights: weights });
  assert.ok(!Buffer.from(on).equals(Buffer.from(off)), '只開 pgo（偏斜權重）bytes 應不同（真 layout）');
  assert.ok(bfs.pgo.saved > 0 && bfs.pgo.layoutTrees >= 1, 'pgo saved/layoutTrees 應 >0 ' + JSON.stringify(bfs.pgo));
  assert.deepStrictEqual(Object.keys(bfs), ['pgo'], '只開 pgo 只計該概念');
  // §2.297 hot-first：偏斜權重下最熱入口先比；pgoHot=0 回 §2.289 加權樹（bytes 不同）
  assert.ok(bfs.pgo.layoutHot >= 1, 'hot-first 應套用 ' + JSON.stringify(bfs.pgo));
  const bfsNoHot = {};
  const noHot = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'pgo', bfsStats: bfsNoHot, pgoWeights: weights, pgoHot: 0 });
  assert.ok(!bfsNoHot.pgo.layoutHot, 'pgoHot=0 不得 hot-first');
  assert.ok(!Buffer.from(on).equals(Buffer.from(noHot)), 'hot-first 與加權樹 bytes 應不同');
  console.log('pgo translate counters', JSON.stringify(bfs.pgo), 'blocks', blocks.size);
}
// 執行差分
const ai = mkCpu('interp'); ai.run(PROG);
for (const mode of ['off', 'pgo']) {
  const cpu = mkCpu(mode); cpu.run(PROG);
  assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
    mode + ' 狀態＝直譯');
  assert.strictEqual(cpu.S[18], ai.S[18], mode + ' PF 一致');
  if (mode === 'off') assert.ok(!cpu.stats.jitBfs, '預設關不得建立 jitBfs');
  else {
    const c = cpu.stats.jitBfs && cpu.stats.jitBfs.pgo;
    assert.ok(c && c.saved > 0, 'pgo saved 應 >0 ' + JSON.stringify(c));
    console.log('pgo exec counters', JSON.stringify(c), 'compiled', cpu.stats.compiled, 'interp', cpu.stats.interp);
  }
}
console.log('x86_jit_pgo_diff_test: ok');
