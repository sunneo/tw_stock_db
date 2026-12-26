'use strict';
// fsin／fcos 每次呼叫的代價（微基準）：翻譯碼迴圈 fld m32/m64；指令；fstp m64，扣掉沒有指令的空迴圈。取 7 輪最小值。
// 用法：node tools/x87_trig_bench.js [迴圈次數=200000] [加任何字＝也量直譯]
const X = require('../../x86_subset.js'), J = require('../../x86_jit.js');
const N = +process.argv[2] || 200000, le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
function bench(op, cw, wide, jit) {
  const memory = new WebAssembly.Memory({ initial: 64 });
  const c = new X.X86Cpu(Object.assign({ memory, memBytes: 64 * 65536, onInt: () => X.HALT }, jit ? { jit: true, threshold: 1, deferInstr: 0, deferThreshold: 1, jitFactory: J.makeFactory(), jitEnable: 'tiered,regpromo,lazyflags' } : {}));
  const u = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
  for (let i = 0; i < 256; i++) { const v = (i - 128) * 0.0245436926 + 0.0001 * i; dv.setFloat32(0x21000 + 8 * i, v, true); dv.setFloat64(0x22000 + 8 * i, v, true); }
  dv.setUint16(0x20000, cw, true);
  // fninit；fldcw；mov ecx,N；迴圈：movzx eax,cl；fld [表+eax*8]；指令；fstp qword [OUT]；dec ecx；jnz
  const body = [0x0f, 0xb6, 0xc1, wide ? 0xdd : 0xd9, 0x04, 0xc5, ...le(wide ? 0x22000 : 0x21000), ...op, 0xdd, 0x1d, ...le(0x20010), 0x49];
  u.set([0xdb, 0xe3, 0xd9, 0x2d, ...le(0x20000), 0xb9, ...le(jit ? N : N / 10), ...body, 0x75, 256 - body.length - 2, 0xcd, 0x2e], 0x10000);
  let best = 1e9;
  for (let k = 0; k < 7; k++) { c.S[4] = 0x30000; const t = process.hrtime.bigint(); let r = c.runSlice(0x10000, 2e9); best = Math.min(best, Number(process.hrtime.bigint() - t)); if (r === 'budget') throw new Error('沒跑完'); }
  if (jit && !c.stats.compiled) throw new Error('沒有翻譯');
  return best / (jit ? N : N / 10);
}
for (const jit of process.argv[3] ? [true, false] : [true]) for (const [label, cw] of [['精度24', 0x3f], ['精度53', 0x23f], ['精度64', 0x33f]]) for (const wide of [false, true]) {
  const base = bench([], cw, wide, jit);
  console.log(`${jit ? '翻譯' : '直譯'} ${label} 來源${wide ? 'm64' : 'm32'}：空迴圈 ${base.toFixed(0)} 奈秒；` + [['fsin', [0xd9, 0xfe]], ['fcos', [0xd9, 0xff]], ['fchs', [0xd9, 0xe0]]].map(([n, o]) => `${n} +${(bench(o, cw, wide, jit) - base).toFixed(0)}`).join('、'));
}
