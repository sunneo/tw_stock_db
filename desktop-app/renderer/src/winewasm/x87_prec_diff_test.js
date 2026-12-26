'use strict';
// 浮點指令逐位元差分：直譯對翻譯，涵蓋精度控制 24／53／64、四種捨入、各類運算元。比 ST(0..1) 的 80 位元內容與狀態字。
// 起因：fsin／fcos 的翻譯碼曾把結果捨入到精度控制的位數（真正的處理器：精度控制只管 fadd、fsub、fmul、fdiv、fsqrt）。
// 用法：node x87_prec_diff_test.js [每組輸入數，預設 60] [只跑名稱含此字串者]
const X = require('./x86_subset.js'), J = require('./x86_jit.js');
const N = +process.argv[2] || 60, only = process.argv[3];
const CODE = 0x10000, A = 0x20000, B = 0x20010, CW = 0x20020, OUT = 0x20030, M = 0x20060, MEMOUT = 0x20080;
const le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
const mem = (b, reg, at) => [b, (reg << 3) | 5, ...le(at)];
// 名稱 → 指令位元組。ST0＝a、ST1＝b；記憶體運算元在 M
const OPS = {
  fsin: [0xd9, 0xfe], fcos: [0xd9, 0xff], fsincos: [0xd9, 0xfb], fptan: [0xd9, 0xf2], fpatan: [0xd9, 0xf3], f2xm1: [0xd9, 0xf0], fyl2x: [0xd9, 0xf1], fyl2xp1: [0xd9, 0xf9],
  fprem: [0xd9, 0xf8], fprem1: [0xd9, 0xf5], frndint: [0xd9, 0xfc], fscale: [0xd9, 0xfd], fxtract: [0xd9, 0xf4], fsqrt: [0xd9, 0xfa], fchs: [0xd9, 0xe0], fabs: [0xd9, 0xe1], ftst: [0xd9, 0xe4],
  fld1: [0xd9, 0xe8], fldl2t: [0xd9, 0xe9], fldl2e: [0xd9, 0xea], fldpi: [0xd9, 0xeb], fldlg2: [0xd9, 0xec], fldln2: [0xd9, 0xed], fldz: [0xd9, 0xee],
  fadd: [0xd8, 0xc1], fmul: [0xd8, 0xc9], fsub: [0xd8, 0xe1], fsubr: [0xd8, 0xe9], fdiv: [0xd8, 0xf1], fdivr: [0xd8, 0xf9], faddp: [0xde, 0xc1], fmulp: [0xde, 0xc9], fcom: [0xd8, 0xd1], fxch: [0xd9, 0xc9], 'fld st1': [0xd9, 0xc1],
  'fld m32': mem(0xd9, 0, M), 'fld m64': mem(0xdd, 0, M), 'fld m80': mem(0xdb, 5, M), 'fild m16': mem(0xdf, 0, M), 'fild m32': mem(0xdb, 0, M), 'fild m64': mem(0xdf, 5, M),
  'fadd m32': mem(0xd8, 0, M), 'fmul m64': mem(0xdc, 1, M), 'fsub m32': mem(0xd8, 4, M), 'fdiv m64': mem(0xdc, 6, M), 'fiadd m32': mem(0xda, 0, M), 'fimul m16': mem(0xde, 1, M), 'fidiv m32': mem(0xda, 6, M),
  'fst m32': mem(0xd9, 2, MEMOUT), 'fst m64': mem(0xdd, 2, MEMOUT), 'fist m16': mem(0xdf, 2, MEMOUT), 'fist m32': mem(0xdb, 2, MEMOUT), 'fistp m64': mem(0xdf, 7, MEMOUT),
};
const PUSH = /^(fsincos|fptan|fxtract|fld|fild)/;
function machine(jit, op) {
  const memory = new WebAssembly.Memory({ initial: 64 }), errs = [];
  const c = new X.X86Cpu(Object.assign({ memory, memBytes: 64 * 65536, onInt: () => X.HALT }, jit ? { jit: true, threshold: 1, deferInstr: 0, deferThreshold: 1, jitFactory: J.makeFactory(), jitEnable: 'tiered,regpromo,lazyflags' } : {}));
  const u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer), save = [];
  for (let k = 0; k < 3; k++) save.push(...mem(0xdb, 7, OUT + 16 * k));   // 依序彈出三個（空的也照存，兩邊要一樣）
  u8.set([0xdb, 0xe3, ...mem(0xd9, 5, CW), ...mem(0xdb, 5, B), ...mem(0xdb, 5, A), ...op, ...mem(0xdd, 7, MEMOUT + 16), ...save, 0xcd, 0x2e], CODE);   // fninit、fldcw、fld b、fld a、指令、fnstsw、存出
  return { run(a, b, m, cw) { u8.set(a, A); u8.set(b, B); u8.set(m, M); dv.setUint16(CW, cw, true); u8.fill(0, OUT, OUT + 48); u8.fill(0, MEMOUT, MEMOUT + 20); c.S[4] = 0x30000; c.runSlice(CODE, 1000); return Buffer.concat([Buffer.from(u8.slice(OUT, OUT + 48)), Buffer.from(u8.slice(MEMOUT, MEMOUT + 18))]); }, cpu: c, errs };
}
let seed = 12345; const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const f80 = (neg, ex, hi, lo) => { const b = Buffer.alloc(10); b.writeUInt32LE(lo >>> 0, 0); b.writeUInt32LE((hi | 0x80000000) >>> 0, 4); b.writeUInt16LE((neg ? 0x8000 : 0) | ex, 8); return b; };
const val = (cls) => { const neg = rnd() & 1, ex = 16383 + (rnd() % 24) - 12; return cls === 0 ? f80(neg, ex, rnd() & 0xffffff00, 0) : cls === 1 ? f80(neg, ex, rnd(), rnd() & 0xfffff800) : cls === 2 ? f80(neg, ex, rnd(), rnd()) : f80(neg, 16383 + (rnd() % 6), 0x80000000 | ((rnd() & 3) << 29), 0); };
const memVal = (name) => { const b = Buffer.alloc(10); if (/m80/.test(name)) return val(2); if (/^(fild|fi)/.test(name)) { b.writeUInt32LE(rnd(), 0); b.writeUInt32LE(rnd(), 4); if (/m64/.test(name) && rnd() & 1) b.writeInt32LE(b.readInt32LE(0) >> 31, 4); return b; } if (/m32/.test(name)) b.writeFloatLE((rnd() / 65536 - 32768) / 7, 0); else b.writeDoubleLE((rnd() / 65536 - 32768) / 7, 0); return b; };
let bad = 0, total = 0; const t0 = Date.now();
for (const [name, op] of Object.entries(OPS)) {
  if (only && !name.includes(only)) continue;
  const I = machine(false, op), T = machine(true, op), diff = {}; let ex = null, n = 0;
  for (const pc of [0, 2, 3]) for (let rc = 0; rc < 4; rc++) for (let k = 0; k < N; k++) {
    const cls = k % 4, a = val(cls), b = val((k >> 2) % 4), m = memVal(name), cw = 0x3f | (pc << 8) | (rc << 10); total++;
    const x = I.run(a, b, m, cw), y = T.run(a, b, m, cw);
    if (!x.equals(y)) { n++; const key = '精度' + [24, 0, 53, 64][pc]; diff[key] = (diff[key] || 0) + 1; if (!ex) ex = { cw: cw.toString(16), a: Buffer.from(a).reverse().toString('hex'), b: Buffer.from(b).reverse().toString('hex'), m: m.toString('hex'), 直譯: [0, 16, 32].map((o) => Buffer.from(x.subarray(o, o + 10)).reverse().toString('hex')).join(' ') + ' sw=' + x.readUInt16LE(64).toString(16) + ' 記憶體=' + x.toString('hex', 48, 56), 翻譯: [0, 16, 32].map((o) => Buffer.from(y.subarray(o, o + 10)).reverse().toString('hex')).join(' ') + ' sw=' + y.readUInt16LE(64).toString(16) + ' 記憶體=' + y.toString('hex', 48, 56) }; }
  }
  if (!T.cpu.stats.compiled) { console.log(name, '沒有翻譯到'); bad++; }
  if (n) { bad++; console.log('不同 ' + name + ' ' + n + '/' + 12 * N + ' ' + JSON.stringify(diff) + '\n   ' + JSON.stringify(ex)); }
}
console.log((bad ? '失敗 ' + bad + ' 種指令' : 'x87_prec OK') + '：' + total + ' 組，' + (Date.now() - t0) + ' 毫秒'); if (bad) process.exitCode = 1;
