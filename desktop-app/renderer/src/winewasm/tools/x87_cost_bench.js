#!/usr/bin/env node
// 浮點翻譯碼的成本分解（node，不開 Wine）：控制字切換、整段版本與逐條版本的差。用法：node x87_cost_bench.js [迴圈次數=2000000]
// 每個形狀是一個 dec ecx / jnz 迴圈，扣掉只有 add eax,1 的空迴圈後除以次數，得到迴圈本體的奈秒數。
'use strict';
const path = require('path');
const W = path.resolve(__dirname, '..');
const X = require(path.join(W, 'x86_subset.js')), J = require(path.join(W, 'x86_jit.js')), X87 = require(path.join(W, 'x87.js'));
const PROG = 0x1000, ESP0 = 0x40000, DATA = 0x2000;
const N = Number(process.argv[2] || 2000000);
const le = (a) => [a & 0xff, (a >>> 8) & 0xff, (a >>> 16) & 0xff, (a >>> 24) & 0xff];
const abs = (op, reg, off) => [op, (reg << 3) | 5, ...le(DATA + off)];
const ADD = [0x83, 0xc0, 0x01];                 // add eax,1
const FLD = abs(0xdd, 0, 0), FMUL = abs(0xdc, 1, 8), FADD = abs(0xdc, 0, 16), FSTP = abs(0xdd, 3, 24);
const DUP = [0xd9, 0xc0], FISTP = abs(0xdb, 3, 32);
const CW_T = abs(0xd9, 5, 40), CW_N = abs(0xd9, 5, 42), FNSTCW = abs(0xd9, 7, 44);
const SHAPES = [
  ['空迴圈', [ADD]],
  ['四條浮點連續', [FLD, FMUL, FADD, FSTP, ADD]],
  ['四條浮點各隔一條整數', [FLD, ADD, FMUL, ADD, FADD, ADD, FSTP, ADD]],
  ['四條整數（扣除用）', [ADD, ADD, ADD, ADD]],
  ['轉整數（不換控制字）', [DUP, FISTP, ADD]],
  ['轉整數（前後各 fldcw）', [DUP, CW_T, FISTP, CW_N, ADD]],
  ['只有兩次 fldcw', [CW_T, CW_N, ADD]],
  ['fnstcw 一次', [FNSTCW, ADD]],
];
function time(body, jitDisable) {
  const factory = J.makeFactory();
  const cpu = new X.X86Cpu({ memBytes: 1 << 20, jit: true, threshold: 1, jitThreshold: 1, chain: true, jitFactory: factory });
  cpu.jitDisable = jitDisable;
  const loop = body.flat();
  const code = [0xb9, ...le(N), ...loop, 0x49, 0x0f, 0x85, ...le((-(loop.length + 7)) >>> 0), 0xc3];
  new Uint8Array(cpu.buf, PROG, code.length).set(code);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  [1.5, 1.000001, 0.25].forEach((v, i) => cpu.dv.setFloat64(DATA + 8 * i, v, true));
  cpu.dv.setUint16(DATA + 40, 0x0e7f, true); cpu.dv.setUint16(DATA + 42, 0x027f, true);
  const f = X87.newState(); f.cw = 0x027f; f.sw = (7 << 11) | 0x20; f.tw = 0xffff & ~(3 << 14);
  f.regs[7] = { se: 0x3fff + 6, m: 0xc8f5c28f5c28f800n }; cpu.fpu = f; cpu.fpuMirrorOut();
  cpu.countJitInstr = false; const t = process.hrtime.bigint(); cpu.run(PROG); const ms = Number(process.hrtime.bigint() - t) / 1e6;
  if (cpu.stats && cpu.stats.failed && cpu.stats.failed.length) throw new Error('翻譯失敗 ' + JSON.stringify(cpu.stats.failed.slice(0, 2)));
  return ms;
}
for (const dis of ['', 'x87run']) {
  console.log('--- jitDisable=' + (dis || '無') + '（N=' + N + '，取三次最小值）');
  const base = {};
  for (const [name, body] of SHAPES) {
    let best = Infinity; for (let r = 0; r < 3; r++) best = Math.min(best, time(body, dis));
    const ns = best * 1e6 / N; base[name] = ns;
    console.log(name.padEnd(16, '　') + ns.toFixed(1) + ' ns/圈' + (name === '空迴圈' ? '' : '（扣空迴圈 ' + (ns - base['空迴圈']).toFixed(1) + '）'));
  }
}
