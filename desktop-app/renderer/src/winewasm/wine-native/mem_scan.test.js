'use strict';
/* mem_scan：wasm 版與 JavaScript 版逐一相同（亂數長度與對齊、頭尾差一個位元組、跨頁、4 GB 以下的高位址、重用副本） */
const assert = require('assert'), { forMemory, jsSame, jsHash } = require('./mem_scan.js');
const PAGES = +process.env.PAGES || 64, memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES }), m = forMemory(memory);
if (!m) { console.log('mem_scan：這個引擎不支援多重記憶體，略過 wasm 部分'); process.exit(process.env.NEED ? 1 : 0); }
let seed = 12345; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed >>> 8) / 16777216 * n); };
const g = new Uint8Array(memory.buffer), LOW = Math.min(g.length, 1 << 22), pat = new Uint8Array(1 << 18); for (let i = 0; i < pat.length; i++) pat[i] = rnd(256);
const oldHash = (u, off, len) => { let h1 = 0x811c9dc5; for (let i = 0; i < len; i += 4) { h1 ^= u[off + i] | (u[off + i + 1] << 8) | (u[off + i + 2] << 16); h1 = Math.imul(h1, 0x01000193); } return h1 >>> 0; };   // 改動前的原文
let n = 0;
for (let k = 0; k < 4000; k++) {
  const words = k < 80 ? k : rnd(k % 10 ? 300 : 20000), len = words * 4, room = g.length - len;
  let ga = (k % 5 === 0 ? room - rnd(40) * 4 : k % 5 === 1 ? 65536 * (1 + rnd(LOW / 65536 - 6)) - Math.min(len, rnd(20) * 4) : rnd((LOW - len) >>> 2) * 4); ga = Math.floor(ga / 4) * 4;
  g.set(pat.subarray(rnd(1000), rnd(1000) + 1000 + len).subarray(0, len), ga);
  const at = m.alloc(len); assert(at && at % 16 === 0); m.copy(at, ga, len);
  const cur = new Uint32Array(memory.buffer, ga, words), sh = () => { const v = m.view(at, len); return new Uint32Array(v.buffer, v.byteOffset, words); };
  const both = (want) => { assert.strictEqual(!!m.same(ga, at, len), want); assert.strictEqual(jsSame(cur, sh()), want); n++; };
  both(true); assert.deepStrictEqual(Buffer.from(m.view(at, len)).equals(Buffer.from(memory.buffer, ga, len)), true);
  const h = m.hash(ga, len) >>> 0; assert.strictEqual(h, oldHash(g, ga, len)); assert.strictEqual(jsHash(g, ga, len), h);
  if (len) for (const p of [0, 1, 2, 3, len - 1, len - 4, len >> 1, rnd(len)]) { g[ga + p] ^= 1 << rnd(8); both(false); assert.strictEqual(m.hash(ga, len) >>> 0, oldHash(g, ga, len)); g.set(m.view(at + p, 1), ga + p); }
  both(true);
  if (ga >= 4 && ga + len < g.length) { g[ga - 1] ^= 1; g[ga + len] ^= 1; both(true); }   // 範圍外的差異不可以算
  if (k % 3) m.free(at, len);
}
assert.throws(() => m.hash(g.length - 4, 8)); assert.throws(() => m.same(g.length - 32, 16, 64));   // 越界要拋出，不可以默默回傳
assert.strictEqual(m.alloc(300 * 1048576), 0); assert.strictEqual(forMemory(memory), m); assert.strictEqual(forMemory(null), null);
console.log('mem_scan OK：比對 ' + n + ' 次，記憶體 ' + PAGES + ' 頁');
