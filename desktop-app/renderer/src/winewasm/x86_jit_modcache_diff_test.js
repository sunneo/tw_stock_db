// §2.460 modCache diff test: tcache ent.mod precompiled Module skips sync
// WebAssembly.Module; no-mod / bogus-mod fallback; cpu.modCacheOff disables.
// node renderer/src/winewasm/x86_jit_modcache_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
// mov ecx,20; L: add eax,3; dec ecx; jne L; mov [0x3000],eax; ret
const bytes = new Uint8Array([0xb9,20,0,0,0, 0x83,0xc0,3, 0x49, 0x75,0xfa,
  0xa3,0x00,0x30,0x00,0x00, 0xc3]);
function mkCache() { const m = new Map(); return { m, get: (k) => m.get(k) || null, put: (k, e) => m.set(k, e) }; }
function run(cache, off) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  cpu.translationCache = cache;
  if (off) cpu.modCacheOff = 1;
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG);
  assert.strictEqual(cpu.dv.getInt32(0x3000, true), 60, 'eax=60');
  return cpu;
}
const cache = mkCache();
const c1 = run(cache, false);
assert.ok(cache.m.size > 0, 'cache populated');
const ents = [...cache.m.values()];
assert.ok(ents.some((e) => e.mod instanceof WebAssembly.Module), 'mod stored back on put ent');
console.log('c1 puts', cache.m.size, 'modHits', c1.stats.modCacheHits, 'tcHits', c1.stats.tcacheHits);
const c2 = run(cache, false);
assert.ok((c2.stats.tcacheHits || 0) > 0, 'c2 tcache hit');
assert.ok((c2.stats.modCacheHits || 0) > 0, 'c2 modCache hit ' + JSON.stringify(c2.stats.modCacheHits));
console.log('c2 modHits', c2.stats.modCacheHits, 'modMisses', c2.stats.modCacheMisses, 'modMs', c2.stats.compileParts && c2.stats.compileParts.modMs);
const c3 = run(cache, true);
assert.strictEqual(c3.stats.modCacheHits, undefined, 'knob off: no mod hits');
console.log('c3 knob off ok');
// bogus mod -> fallback sync compile, overwritten with real Module
for (const e of cache.m.values()) e.mod = { bogus: 1 };
const c4 = run(cache, false);
assert.ok((c4.stats.modCacheMisses || 0) > 0, 'bogus mod counts miss');
assert.ok([...cache.m.values()].some((e) => e.mod instanceof WebAssembly.Module), 'bogus mod overwritten');
console.log('c4 bogus fallback ok, modMisses', c4.stats.modCacheMisses);
console.log('modcache diff test OK');

// releaseCompiledBytes：模組編好後快取放掉自己那份 bytes，第二個 CPU 仍命中並得到相同結果
{
  const { createTcache } = require('./wine-native/tcache_store.js');
  const tc = createTcache({ version: J.TCACHE_VERSION, releaseCompiledBytes: true, appId: 't.exe' });
  run(tc, false);
  const s1 = tc.stats();
  assert.ok(s1.released > 0 && s1.released === s1.entries, '每條都放掉 bytes: ' + s1.released + '/' + s1.entries);
  assert.strictEqual(s1.releasedBytes, s1.bytes, '大小記帳不變');
  const c = run(tc, false);
  assert.ok((c.stats.tcacheHits || 0) > 0 && !(c.stats.tcacheMisses > 0) && (c.stats.modCacheHits || 0) > 0, '放掉後仍命中、不重翻');
  assert.strictEqual(tc.exportBundle().length > 0, true);
  const keep = createTcache({ version: J.TCACHE_VERSION });
  run(keep, false);
  assert.strictEqual(keep.stats().released, 0, '預設不放（匯出需要 bytes）');
  console.log('release ok', s1.released, 'bytes', s1.releasedBytes);
}
