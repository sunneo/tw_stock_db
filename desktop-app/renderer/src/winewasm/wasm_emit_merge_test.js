// mergeBlockModules unit test（§2.558 batch compile）：buildBlockModule 多形狀模組合併後
// blk_i 可呼叫且結果＝逐一編譯、guard fault 路徑、esc 路徑、header mismatch 拒絕。
'use strict';
const assert = require('assert');
const E = require('./wasm_emit.js');
const { op } = E;
let cases = 0;
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); cases++; };

function instantiate(bytes, env) {
  const mem = env.mem || new WebAssembly.Memory({ initial: 16 });
  const imports = { env: { mem, fault: env.fault || ((a, n) => { throw new Error('fault ' + a + '/' + n); }),
    esc: env.esc || ((a, n) => a * 1000 + n) } };
  if (env.tbl) imports.env.tbl = env.tbl;
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), imports).exports;
}
// body: 回傳常數 v（可加 padding 拉大 body）
const constBody = (v, pad) => {
  let b = [];
  for (let i = 0; i < (pad || 0); i++) b = b.concat(op.i32_const(i), op.drop);
  return b.concat(op.i32_const(v));
};
const GUARD = { cacheAddr: 0x100000, protAddr: 0x8000, pageProt: true };

// 1) guard+escape（translate 實際形狀）：5 模組、body 大小變化，合併後逐一等值
{
  const mods = [11, 22, 33, 44, 55].map((v, i) =>
    E.buildBlockModule({ minPages: 16, nLocals: 51, nLocalsI64: 7, nLocalsF64: 6, escape: true, guard: GUARD, body: constBody(v, i * 40) }));
  const merged = E.mergeBlockModules(mods);
  const ex = instantiate(merged, {});
  [11, 22, 33, 44, 55].forEach((v, i) => eq(ex['blk' + i](), v, 'guard blk' + i));
  eq(Object.keys(ex).length, 5, 'guard export count');
  // 合併 bytes 小於總和（header+guard 只留一份）
  const sum = mods.reduce((s, m) => s + m.length, 0);
  assert.ok(merged.length < sum - 4 * 100, 'merged smaller: ' + merged.length + ' vs ' + sum); cases++;
}
// 2) guard 路徑：body 經 call 3 檢查位址，合法回傳、非法走 fault
{
  const bodyOk = [].concat(op.i32_const(0x10000), op.i32_const(1), op.i32_const(4), op.call(3));
  const bodyBad = [].concat(op.i32_const(0x100), op.i32_const(1), op.i32_const(4), op.call(3));
  // pageProt 表在 protAddr：先把 0x10000 頁權限設為 1（讀）
  const mem = new WebAssembly.Memory({ initial: 16 });
  new Uint8Array(mem.buffer)[0x8000 + (0x10000 >> 12)] = 1;
  const mods = [bodyOk, constBody(7), bodyBad].map(body =>
    E.buildBlockModule({ minPages: 16, nLocals: 4, escape: true, guard: GUARD, body }));
  const faults = [];
  const ex = instantiate(E.mergeBlockModules(mods), { mem, fault: (a, n) => { faults.push([a, n]); return 0; } });
  eq(ex.blk0(), 0x10000, 'guard ok addr');
  eq(ex.blk1(), 7, 'guard middle blk');
  assert.throws(() => ex.blk2(), WebAssembly.RuntimeError); cases++;
  eq(JSON.stringify(faults), JSON.stringify([[0x100, 1]]), 'guard fault args');
}
// 3) esc 路徑：call 1 在合併後仍指 env.esc
{
  const bodyEsc = (v) => [].concat(op.i32_const(v), op.i32_const(3), op.call(1));
  const mods = [5, 6].map(v => E.buildBlockModule({ minPages: 16, nLocals: 2, escape: true, guard: GUARD, body: bodyEsc(v) }));
  const ex = instantiate(E.mergeBlockModules(mods), {});
  eq(ex.blk0(), 5003, 'esc blk0'); eq(ex.blk1(), 6003, 'esc blk1');
}
// 4) 無 guard、無 escape（只有 fault 匯入，blk 索引 1 起）
{
  const mods = [101, 202, 303].map(v => E.buildBlockModule({ minPages: 16, nLocals: 1, body: constBody(v) }));
  const ex = instantiate(E.mergeBlockModules(mods), {});
  [101, 202, 303].forEach((v, i) => eq(ex['blk' + i](), v, 'noguard blk' + i));
}
// 5) 無 guard、有 escape（blk 索引 2 起）＋ call 1 esc
{
  const mods = [9, 8].map(v => E.buildBlockModule({ minPages: 16, nLocals: 1, escape: true,
    body: [].concat(op.i32_const(v), op.i32_const(1), op.call(1)) }));
  const ex = instantiate(E.mergeBlockModules(mods), {});
  eq(ex.blk0(), 9001, 'esc-only blk0'); eq(ex.blk1(), 8001, 'esc-only blk1');
}
// 6) chain（env.tbl 匯入）＋ call_indirect type0 table0 不變
{
  const tbl = new WebAssembly.Table({ initial: 4, element: 'anyfunc' });
  const mods = [0, 1].map(i => E.buildBlockModule({ minPages: 16, nLocals: 1, escape: true, guard: GUARD, tableMin: 4,
    body: i === 0 ? constBody(777) : [].concat(op.i32_const(0), op.call_indirect) }));
  const ex = instantiate(E.mergeBlockModules(mods), { tbl });
  tbl.set(0, ex.blk0);
  eq(ex.blk1(), 777, 'chain call_indirect to blk0');
}
// 7) shared memory header
{
  const mem = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true });
  const mods = [1, 2].map(v => E.buildBlockModule({ minPages: 16, nLocals: 1, shared: true, escape: true, guard: GUARD, body: constBody(v) }));
  const ex = instantiate(E.mergeBlockModules(mods), { mem });
  eq(ex.blk0(), 1, 'shared blk0'); eq(ex.blk1(), 2, 'shared blk1');
}
// 8) 單一模組合併＝blk0 可呼叫；大批 300 模組（export 名 blk299、索引 uleb 多位元組）
{
  const one = E.buildBlockModule({ minPages: 16, nLocals: 1, escape: true, guard: GUARD, body: constBody(42) });
  eq(instantiate(E.mergeBlockModules([one]), {}).blk0(), 42, 'single');
  const mods = Array.from({ length: 300 }, (_, i) =>
    E.buildBlockModule({ minPages: 16, nLocals: 1, escape: true, guard: GUARD, body: constBody(i) }));
  const ex = instantiate(E.mergeBlockModules(mods), {});
  eq(ex.blk0(), 0, 'batch300 blk0'); eq(ex.blk150(), 150, 'batch300 blk150'); eq(ex.blk299(), 299, 'batch300 blk299');
}
// 9) 拒絕：空清單、header mismatch（minPages/guard 有無/tableMin/guard 常數不同）、壞 magic、截斷
{
  const base = { minPages: 16, nLocals: 1, escape: true, guard: GUARD, body: constBody(1) };
  const m = E.buildBlockModule(base);
  assert.throws(() => E.mergeBlockModules([]), /empty/); cases++;
  assert.throws(() => E.mergeBlockModules([m, E.buildBlockModule({ ...base, minPages: 32 })]), /header mismatch/); cases++;
  assert.throws(() => E.mergeBlockModules([m, E.buildBlockModule({ minPages: 16, nLocals: 1, escape: true, body: constBody(1) })]), /header mismatch/); cases++;
  assert.throws(() => E.mergeBlockModules([m, E.buildBlockModule({ ...base, tableMin: 4 })]), /header mismatch/); cases++;
  assert.throws(() => E.mergeBlockModules([m, E.buildBlockModule({ ...base, guard: { ...GUARD, cacheAddr: 0x200000 } })]), /header mismatch/); cases++;
  assert.throws(() => E.mergeBlockModules([m, E.buildBlockModule({ ...base, guard: { ...GUARD, pageProt: false } })]), /header mismatch/); cases++;
  const bad = Uint8Array.from(m); bad[1] = 0x62;
  assert.throws(() => E.mergeBlockModules([bad]), /bad magic/); cases++;
  assert.throws(() => E.mergeBlockModules([m.subarray(0, m.length - 3)]), /overrun|truncated/); cases++;
}
console.log('wasm_emit_merge_test ok, cases=' + cases);
