#!/usr/bin/env node
'use strict';
// Synthetic seed corpus：用四支 heuristic diff test 的形狀變體各跑一次（cnt=1000，
// jitEnable=heuristic），收集 cpu.stats.jitBfs.heuristic counters，輸出 JSON 餵
// matrix_coverage.js。這是形狀覆蓋的種子證據，不是遊戲 corpus——遊戲證據要靠
// run_log pattern 錄製檔餵同一個產生器，兩者不可混稱。
//   node matrix_seed_corpus.js > seed.json && node matrix_coverage.js seed.json
const X = require('../../x86_subset.js');
const J = require('../../x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x80000;
const mk = (body) => [...body, 0x75, (-(body.length + 2)) & 0xff, 0xc3];
const clamp = [0xa9,0x20,0,0,0,0x74,3,0x83,0xc8,0x1f,0xa9,0,4,0,0,0x74,5,0x0d,0xe0,3,0,0,0xa9,0,0x80,0,0,0x74,10,0x25,0xff,0x7f,0,0,0x0d,0,0x7c,0,0];
// 變體與暫存器設定抄自 x86_jit_heuristic_*_diff_test.js（形狀定義的權威來源）
const CASES = [
  // fill 家族（含 2 個 decline 形狀）
  ...Object.entries({
    byteAl: mk([0x88,0x07,0x47,0x49]), byteAh: mk([0x88,0x27,0x47,0x49]),
    byteImm: mk([0xc6,0x07,0x5a,0x47,0x49]), byteAdvFirst: mk([0x47,0x88,0x47,0xff,0x49]),
    dwordEax: mk([0x89,0x07,0x83,0xc7,0x04,0x49]), dwordAdvFirst: mk([0x83,0xc7,0x04,0x89,0x47,0xfc,0x49]),
    wordAx: mk([0x66,0x89,0x07,0x83,0xc7,0x02,0x49]),
    declineStride: mk([0x89,0x07,0x83,0xc7,0x08,0x49]), declineSrcPtr: mk([0x89,0x3f,0x83,0xc7,0x04,0x49]),
  }).map(([n, b]) => ['fill/' + n, b, (S) => { S[0] = 0x5a5a5a5a; S[7] = DATA + 0x8000; S[8] = 0; S[9] = 1; S[11] = 1; }]),
  // palette16（含 declineScale1）
  ...Object.entries({
    baseEbx: [0x66,0xad,0x66,0x8b,0x04,0x43,0x66,0xab,0xe2,0xf6,0xc3],
    baseEdx: [0x66,0xad,0x66,0x8b,0x04,0x42,0x66,0xab,0xe2,0xf6,0xc3],
    declineScale1: [0x66,0xad,0x66,0x8b,0x04,0x03,0x66,0xab,0xe2,0xf6,0xc3],
  }).map(([n, b]) => ['palette16/' + n, b, (S) => { S[2] = S[3] = DATA + 0x10000; S[6] = DATA; S[7] = DATA + 0x30000; }]),
  // alpha50 A/B
  ['alpha50/A', [0x66,0xad,0x66,0x8b,0x04,0x43,0x89,0x45,0xf4,0x66,0x8b,0x07,0x66,0x8b,0x04,0x42,0x03,0x45,0xf4,...clamp,0x66,0xab,0xe2,0xc2,0xc3],
    (S) => { S[2] = DATA + 0x30000; S[3] = DATA + 0x10000; S[5] = DATA + 0x5f000; S[6] = DATA; S[7] = DATA + 0x60000; }],
  ['alpha50/B', [0x66,0x8b,0x07,0x66,0x8b,0x04,0x42,0x03,0xc3,...clamp,0x66,0xab,0xe2,0xcc,0xc3],
    (S) => { S[2] = DATA + 0x30000; S[3] = 0x3def; S[5] = DATA + 0x5f000; S[6] = DATA; S[7] = DATA + 0x60000; }],
  // colorkey k0/kF81F
  ...[['k0', 0], ['kF81F', 0xf81f]].map(([n, k]) =>
    ['colorkey/' + n, [0x66,0xad,0x66,0x3d,k & 255,k >> 8,0x74,0x03,0x66,0x89,0x07,0x83,0xc7,0x02,0xe2,0xf0,0xc3],
     (S) => { S[6] = DATA; S[7] = DATA + 0x20000; }]),
];
function runOne(bytes, setup) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() });
  cpu.jitEnable = 'heuristic';
  const u8 = new Uint8Array(cpu.buf);
  u8.set(bytes, PROG);
  for (let i = 0; i < DLEN; i++) u8[DATA + i] = (i * 37 + 11) & 255;
  for (let i = 0x10000; i < 0x50000; i += 2) { u8[DATA + i] &= 0xde; u8[DATA + i + 1] &= 0x7b; } // alpha 表形狀
  cpu.S.fill(0); cpu.S[1] = 1000; cpu.S[4] = ESP0;
  cpu.S[8] = 1; cpu.S[9] = 0; cpu.S[10] = 1; cpu.S[11] = 0; cpu.S[17] = 0; cpu.S[18] = 0;
  setup(cpu.S);
  cpu.dv.setUint32(ESP0, X.HALT, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, heuristic: (cpu.stats.jitBfs && cpu.stats.jitBfs.heuristic) || {} };
}
const variants = {}, total = {};
for (const [name, bytes, setup] of CASES) {
  const r = runOne(bytes, setup);
  variants[name] = r;
  for (const [k, v] of Object.entries(r.heuristic)) if (typeof v === 'number') total[k] = (total[k] || 0) + v;
}
console.log(JSON.stringify({
  source: 'synthetic-seed: heuristic diff-test variant shapes, cnt=1000 each, compile-time counters; NOT game corpus',
  heuristic: total, variants,
}, null, 2));
