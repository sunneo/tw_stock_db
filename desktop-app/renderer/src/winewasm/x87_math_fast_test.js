'use strict';
// f2xm1／fyl2x／fyl2xp1／fpatan：雙倍長度快速路徑與 400 位元定點算法逐位元比對（結果、C1、PE）。
// node x87_math_fast_test.js [N=3000] [函數名]
const X = require('./x87.js');
const N = +process.argv[2] || 3000, only = process.argv[3];
let seed = 0x7654321; const r32 = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const r64 = () => (BigInt(r32()) << 32n) | BigInt(r32());
const num = (lo, hi, neg, shape) => { const ex = 16383 + lo + r32() % (hi - lo + 1); const m = shape === 0 ? r64() | (1n << 63n) : shape === 1 ? (BigInt(r32() >>> 8) | 0x800000n) << 40n : BigInt(1 + r32() % 9) << 60n | (1n << 63n); return [neg ? r32() & 1 : 0, ex, m & ((1n << 64n) - 1n)]; };
const raw = ([n, e, m]) => ({ se: (n ? 0x8000 : 0) | e, m });
const dec = (v) => X.dec80(v.se, v.m);
const RANGE = { f2xm1: [() => num(-30, -1, true, r32() % 3), null], fyl2x: [() => num(-40, 40, false, r32() % 3), () => num(-20, 20, true, r32() % 3)], fyl2xp1: [() => num(-30, -3, true, r32() % 3), () => num(-20, 20, true, r32() % 3)], fpatan: [() => num(-12, 12, true, r32() % 3), () => num(-12, 12, true, r32() % 3)] };
const OPC = { f2xm1: [0xf0, 0], fyl2x: [0xf1, 1], fyl2xp1: [0xf9, 2], fpatan: [0xf3, 3] };
let bad = 0;
for (const [name, [gx, gy]] of Object.entries(RANGE)) {
  if (only && name !== only) continue;
  let hit = 0, b = 0;
  for (let i = 0; i < N; i++) {
    const x = raw(gx()), y = gy ? raw(gy()) : null, rc = i & 3;
    const q = X.mathFast(name, dec(x), y ? dec(y) : null, rc); if (!q) continue; hit++;
    const e = X.mathExact(name, x, y, rc);
    if (q.r.se !== e.r.se || q.r.m !== e.r.m || !!q.flags.up !== !!e.flags.up || !!q.flags.pe !== !!e.flags.pe) { if (b++ < 3) console.log('不同', name, 'rc', rc, x, y, q, e); }
  }
  bad += b; console.log(`${name}：${N} 筆，快速路徑接手 ${(hit / N * 100).toFixed(1)}%，不同 ${b}`);
}
console.log(bad ? 'FAIL' : 'ok'); process.exit(bad ? 1 : 0);
