'use strict';
// fsin／fcos：雙倍長度快速路徑與 400 位元定點算法逐位元比對（結果、旗標）。node x87_trig_fast_test.js [N=20000]
const X = require('./x87.js');
const N = +process.argv[2] || 20000;
let seed = 0x1234567; const r32 = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const r64 = () => (BigInt(r32()) << 32n) | BigInt(r32());
const PI2 = 0x3243f6a8885a308d313198a2e03707344a4093822299f31d008n;   // π × 2^200
const groups = {
  '任意 64 位元尾數': () => [r32() & 1, 16383 - 41 + r32() % 55, r64() | (1n << 63n)],
  '單精度': () => [r32() & 1, 16383 - 10 + r32() % 22, (BigInt(r32() >>> 8) | 0x800000n) << 40n],
  '整數與角度': () => { const v = BigInt(1 + r32() % 8000); const L = v.toString(2).length; return [r32() & 1, 16383 + L - 1, v << BigInt(64 - L)]; },
  'π/2 倍數附近': () => { const v = PI2 * BigInt(1 + r32() % 5000) / 2n; const L = v.toString(2).length; let m = v >> BigInt(L - 64); const d = BigInt(r32() % 5) << BigInt(r32() % 44); m = r32() & 1 ? m + d : m - d; if (m >> 64n || !(m >> 63n)) m = 1n << 63n; return [r32() & 1, 16383 + L - 1 - 200, m]; },
};
let bad = 0; const same = (a, b) => a.r.se === b.r.se && a.r.m === b.r.m && !!a.flags.pe === !!b.flags.pe && !!a.flags.up === !!b.flags.up;
for (const [name, gen] of Object.entries(groups)) {
  let hit = 0, n = 0, b = 0;
  for (let i = 0; i < N; i++) {
    const [neg, ex, m] = gen(), x = X.dec80((neg ? 0x8000 : 0) | ex, m);
    for (const cos of [false, true]) { const rc = i & 3; n++; const q = X.trigFast(x, cos, rc); if (!q) continue; hit++;
      const e = X.trigExact(x, cos, rc); if (!same(q, e)) { if (b++ < 5) console.log('不同', name, cos ? 'fcos' : 'fsin', 'rc', rc, ex, m.toString(16), q, e); } }
  }
  let th = 0, tn = 0, tb = 0;
  for (let i = 0; i < N; i++) {
    const [neg, ex, m] = gen(), x = X.dec80((neg ? 0x8000 : 0) | ex, m), rc = i & 3; tn++; const q = X.tanFast(x, rc); if (!q) continue; th++;
    const e = X.tanExact(x, rc); if (!same(q, e)) { if (tb++ < 5) console.log('不同', name, 'fptan', 'rc', rc, ex, m.toString(16), q, e); }
  }
  bad += tb; console.log(`${name}（fptan）：${tn} 筆，快速路徑接手 ${(th / tn * 100).toFixed(1)}%，不同 ${tb}`);
  bad += b; console.log(`${name}：${n} 筆，快速路徑接手 ${(hit / n * 100).toFixed(1)}%，不同 ${b}`);
}
console.log(bad ? 'FAIL' : 'ok'); process.exit(bad ? 1 : 0);
