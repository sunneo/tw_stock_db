// 翻譯快取失效測試：程式碼指紋、客體位元組、優化開關任一改變都要查不到舊條目；都沒變就要全命中。
// node renderer/src/winewasm/x86_jit_tcache_key_test.js
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { createRegistry } = require('./opt_registry.js');
const FILES = ['wasm_emit.js', 'x86_subset.js', 'x86_jit.js'];
// 以改過的原始碼載入三個模組（edit：檔名 → 改寫函式）
function load(edit = {}) {
  const got = {};
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8'), out = edit[f] ? edit[f](src) : src;
    if (edit[f]) assert.notStrictEqual(out, src, f + ' 的改寫沒生效');
    const m = { exports: {} };
    new Function('module', 'exports', 'require', out)(m, m.exports, (n) => got[path.basename(n)] || require(n));
    got[f] = m.exports;
  }
  return { X: got['x86_subset.js'], J: got['x86_jit.js'] };
}
// mov ecx,20; L: add eax,imm; dec ecx; jne L; mov [0x3000],eax; ret
const prog = (imm) => new Uint8Array([0xb9, 20, 0, 0, 0, 0x83, 0xc0, imm, 0x49, 0x75, 0xfa, 0xa3, 0, 0x30, 0, 0, 0xc3]);
const store = new Map(), cache = { get: (k) => store.get(k) || null, put: (k, e) => store.set(k, { bytes: e.bytes, escRecs: e.escRecs, reexec: e.reexec }) };
function run({ X, J }, imm, spec) {
  const cpu = new X.X86Cpu({ memBytes: 1 << 20, jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  cpu.translationCache = cache;
  cpu.opt = createRegistry(spec).register({ id: 'op.search', kind: 'compute', site: 'loop', example: 'x' }).register({ id: 'op.later', kind: 'compute', site: 'loop', example: 'x' })
    .register({ id: 'draw.any', kind: 'draw', site: 'hostcall', example: 'x' });
  new Uint8Array(cpu.buf).set(prog(imm), 0x1000);
  cpu.S.fill(0); cpu.S[4] = 0xf000; cpu.dv.setUint32(0xf000, X.HALT, true);
  cpu.run(0x1000);
  assert.strictEqual(cpu.dv.getInt32(0x3000, true), 20 * imm);
  return { hit: cpu.stats.tcacheHits || 0, miss: cpu.stats.tcacheMisses || 0 };
}
const base = load();
assert.strictEqual(base.J.TCACHE_VERSION, base.J.TCACHE_VERSION | 0, '版本要是 32 位元整數（整包格式與字首都用它）');
assert.strictEqual(load().J.TCACHE_VERSION, base.J.TCACHE_VERSION, '同樣的原始碼要得到同樣的版本');
let r = run(base, 3); assert.ok(r.miss > 0 && r.hit === 0, '冷跑');
r = run(load(), 3); assert.ok(r.hit > 0 && r.miss === 0, '重新載入後全命中');
r = run(base, 5); assert.ok(r.miss > 0, '客體位元組改變');
r = run(base, 3, '-op.later'); assert.ok(r.miss > 0 && r.hit === 0, '鍵裡沒有點名的 loop 項目關掉也要失效');
r = run(base, 3, '-draw.any'); assert.ok(r.hit > 0 && r.miss === 0, '不影響產生碼的項目不該讓快取失效');
for (const f of FILES) {
  const alt = load({ [f]: (s) => s.replace("'use strict';", "'use strict'; /* 改動 */") });
  assert.notStrictEqual(alt.J.TCACHE_VERSION, base.J.TCACHE_VERSION, f + ' 改動後版本要變');
  r = run(alt, 3); assert.ok(r.miss > 0 && r.hit === 0, f + ' 改動後不得命中舊條目');
}
console.log('x86_jit_tcache_key_test: ok');
