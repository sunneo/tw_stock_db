// 插入式錄製：(1) 沒開時翻譯器產物逐位元組不變；(2) 開著時客體結果不變；(3) 區塊次數與寫入內容和直譯器逐條對照；(4) 快取鍵分開；(5) 停止後回到原產物。
'use strict';
const assert = require('assert'), crypto = require('crypto');
const X = require('../x86_subset.js'), J = require('../x86_jit.js'), JR = require('./jit_rec.js');
const MEM = 0x1000000, CODE = 0x10000, DATA = 0x20000, RING = 0x400000, SIZE = 0x400000;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const prog = [
  0xb9, 200, 0, 0, 0,              // 10000 mov ecx,200
  0xbe, 0, 0, 2, 0,                // 10005 mov esi,DATA
  0x89, 0x0c, 0x8e,                // 1000a L: mov [esi+ecx*4],ecx
  0x8b, 0x04, 0x8e,                // 1000d mov eax,[esi+ecx*4]
  0xf6, 0xc1, 1,                   // 10010 test cl,1
  0x74, 4,                         // 10013 je E
  0x66, 0x89, 0x46, 0x08,          // 10015 mov [esi+8],ax
  0xe8, 8, 0, 0, 0,                // 10019 E: call F
  0x49,                            // 1001e dec ecx
  0x75, 0xe9,                      // 1001f jne L
  0xc3, 0x90, 0x90, 0x90, 0x90,    // 10021 ret
  0xdd, 0x86, 0, 0x18, 0, 0, 0xdc, 0x86, 0, 0x18, 0, 0, 0xdd, 0x9e, 0, 0x18, 0, 0,   // 10026 F: fld/fadd/fstp qword [esi+0x1800]
  0x88, 0x8e, 0, 0x10, 0, 0,       // mov [esi+0x1000],cl
  0xc3,
];
function make(jit, cache) {
  const cpu = new X.X86Cpu(Object.assign({ memory: new WebAssembly.Memory({ initial: MEM / 65536, maximum: MEM / 65536 }), memBytes: MEM }, jit ? { jit: true, threshold: 1, jitFactory: J.makeFactory(), jitEnable: 'tiered,regpromo,lazyflags' } : {}));
  if (cache) cpu.translationCache = cache;
  new Uint8Array(cpu.buf).set(prog, CODE); return cpu;
}
const run = (cpu) => { cpu.S.fill(0, 0, 12); cpu.S[4] = 0x7f000; cpu.dv.setUint32(0x7f000, X.HALT, true); new Uint8Array(cpu.buf).fill(0, DATA, DATA + 0x8000); cpu.dv.setFloat64(DATA + 0x1800, 1e-60, true); cpu.run(CODE); return sha(Buffer.from(cpu.buf, 0, 0x80000)) + [...cpu.S.subarray(0, 8)]; };
const mkCache = () => { const m = new Map(); return { m, get: (k) => m.get(k) || null, put: (k, e) => m.set(k, { bytes: Uint8Array.from(e.bytes), escRecs: e.escRecs, reexec: e.reexec }) }; };
const digest = (c) => [...c.m].map(([k, e]) => k + ' ' + sha(e.bytes)).sort();

const ref = run(make(false));
const c0 = mkCache(), a = make(true, c0); assert.strictEqual(run(a), ref); const off0 = digest(c0); assert(off0.length > 0);
for (const mem of [true, false]) {
  const c1 = mkCache(), b = make(true, c1); run(b); assert.deepStrictEqual(digest(c1), off0);
  const cnt = JR.counter(), raw = [], r = JR.start(b, { base: RING, size: SIZE, mem, onChunk: (x) => { cnt.onChunk(x); raw.push(...x); } });
  assert.throws(() => JR.start(b, {}), /已在錄製/);
  assert.strictEqual(run(b), ref, '錄製不可改變客體結果'); r.drain();
  assert.strictEqual(r.stats.lost, 0); assert(b.jitRec);
  const n = (e) => (cnt.blocks.get(e) || 0) + (cnt.interp.get(e) || 0);
  assert.strictEqual(n(0x1000a) + n(CODE), 200);   // 第一圈含在起始區塊裡
  assert.strictEqual(n(0x10015), 100); assert.strictEqual(n(0x10019), 100); assert.strictEqual(n(0x10026), 200);
  if (mem) {   // 寫入序列：mov [esi+ecx*4],ecx 共 200 次、內容正確；16 位元 100 次；8 位元 200 次
    const w4 = [], w2 = [], w1 = []; let fst = 0;
    for (let i = 0; i < raw.length; i += 4) { const [k, at, v] = raw.slice(i, i + 3); if (at < DATA || at > DATA + 0x2000 || !JR.KIND[k] || !JR.KIND[k][0]) continue;
      if (at >= DATA + 0x1800) fst += JR.KIND[k][2]; else if (k === 0x36) w4.push([at, v]); else if (k === 0x3b) w2.push([at, v]); else if (k === 0x3a) w1.push([at, v & 255]); }
    assert.strictEqual(w4.length, 200); w4.forEach(([at, v], i) => { assert.strictEqual(v, 200 - i); assert.strictEqual(at, DATA + 4 * (200 - i)); });
    assert.strictEqual(w2.length, 100); assert(w2.every(([at]) => at === DATA + 8)); assert.deepStrictEqual(w1.map((x) => x[1]), Array.from({ length: 200 }, (_, i) => 200 - i)); assert(fst >= 8 * (200 - r.stats.esc) && fst <= 8 * 200);   // 兩個 32 位元或一個 64 位元都算；逃回直譯的那幾次不記存取
  } else assert.strictEqual(cnt.writes, 0);
  const keysOn = [...c1.m.keys()].filter((k) => !c0.m.has(k)); assert(keysOn.length > 0, '錄製版要用不同的快取鍵');
  r.stop(); assert(!('jitRec' in b)); assert(!Object.keys(b).includes('step')); assert.strictEqual(b.threshold, 1);
  assert(new Uint8Array(b.buf, RING, SIZE).every((v) => v === 0));
  for (const k of [...c1.m.keys()]) c1.m.delete(k);
  assert.strictEqual(run(b), ref); assert.deepStrictEqual(digest(c1), off0, '停止後的產物要和沒錄過相同');
}
{ // 緩衝太小：回報漏記筆數，不可默默少記
  const b = make(true), r = JR.start(b, { base: RING, size: 4096, onChunk() {} }); run(b); r.drain(); assert(r.stats.lost > 0); r.stop();
}
console.log('jit_rec ok');
