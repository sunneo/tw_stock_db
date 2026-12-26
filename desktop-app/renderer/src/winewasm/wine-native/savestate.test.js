// 即時存檔的物件圖與檔案格式：共用身分、循環、各種容器與數值、外部物件、不認得的函式要報出路徑。整機存讀由取樣器 SAMPLER_STATE 驗收。
'use strict';
const assert = require('assert'); const SS = require('./savestate.js');
const q = { buf: [1, 2, 3] }, ov = new (class Overlay {})(), fn = () => 1; fn.saveKey = 'captureOut:7';
const root = { fds: new Map([[3, { t: 'pipe_r', q }], [4, { t: 'pipe_w', q }], [5, { ov, fn }]]), replyQ: q, big: -5n, z: -0, nan: NaN, inf: -Infinity, u: undefined, n: null, set: new Set(['a', q]), i32: Int32Array.from([-1, 7]), buf: Buffer.from('abc'), nested: new Map([[new Map([[1, 2]]).size, [[q]]]]) };
root.self = root;
const ext = new Map([[ov, 'ov:/x']]), res = (v) => (v.x === 'ov:/x' ? ov : v.f ? fn : undefined);
const g = SS.encode(root, ext), d = SS.decode(JSON.parse(JSON.stringify({ root: g.root, nodes: g.nodes })) && { root: JSON.parse(JSON.stringify(g.root)), nodes: JSON.parse(JSON.stringify(g.nodes)), blobs: g.blobs }, res);
assert.strictEqual(d.self, d); assert.strictEqual(d.fds.get(3).q, d.replyQ); assert.strictEqual(d.fds.get(4).q, d.replyQ); assert(d.set.has(d.replyQ)); assert.strictEqual(d.nested.get(1)[0][0], d.replyQ); assert.notStrictEqual(d.replyQ, q);
assert.strictEqual(d.fds.get(5).ov, ov); assert.strictEqual(d.fds.get(5).fn, fn); assert.strictEqual(d.big, -5n); assert(Object.is(d.z, -0)); assert(Number.isNaN(d.nan)); assert.strictEqual(d.inf, -Infinity); assert('u' in d && d.u === undefined);
assert.deepStrictEqual([...d.i32], [-1, 7]); assert(Buffer.isBuffer(d.buf) && d.buf.toString() === 'abc'); d.replyQ.buf.push(9); assert.strictEqual(q.buf.length, 3);
assert.throws(() => SS.encode({ a: { b: [() => 0] } }, new Map()), /不認得的函式 \.a\.b\[0\]/); assert.throws(() => SS.encode({ a: new (class Foo {})() }, new Map()), /Foo \.a/);
const snap = { meta: { version: 1 }, graph: { root: g.root, nodes: g.nodes }, guest: { pages: Uint32Array.from([1, 70000]), data: new Uint8Array(8192).fill(5) }, srv: { pages: Uint32Array.from([0]), data: new Uint8Array(4096).fill(6) }, top: Uint8Array.from([1, 2, 3]), blobs: g.blobs };
const back = SS.fromBytes(SS.toBytes(snap)); assert.deepStrictEqual([...back.guest.pages], [1, 70000]); assert.deepStrictEqual(back.guest.data, snap.guest.data); assert.deepStrictEqual(back.top, snap.top); assert.deepStrictEqual(back.blobs.map((b) => [...b]), g.blobs.map((b) => [...b]));
assert.throws(() => SS.fromBytes(new Uint8Array(64)), /不是存檔檔案/);
// 舊存檔讀進多了欄位的版本：有登記預設值＝用預設值（不是現在的值）；沒登記＝在改動任何東西前拒絕；開發模式沿用現值並記下
{ const old = () => { const g = SS.encode({ run: { tick: 5, gone: undefined, dropped: 1 }, unix: { a: 1 } }, new Map()), d = SS.decode(g); return d; };
  const now = { tick: 900, gone: 3, fresh: new Map([[1, 2]]) }, groups = (s) => [['run', s.run, null, Object.keys(now), now], ['unix', s.unix, ['a', 'b'], ['a', 'b', 'c'], { a: 7, b: 8, c: 9 }]];
  let s = old(); SS.fillMissing(groups(s), { 'run.fresh': () => new Map(), 'unix.c': () => 0 }); assert.strictEqual(s.run.tick, 5); assert.strictEqual(s.run.fresh.size, 0); assert.strictEqual(now.fresh.size, 1); assert.strictEqual(s.run.gone, undefined, '存檔記著 undefined 的欄位不算缺'); assert.strictEqual(s.unix.c, 0); assert(!('b' in s.unix), '當時就有、只是沒有值的欄位不補');
  s = old(); assert.throws(() => SS.fillMissing(groups(s), { 'unix.c': () => 0 }), /缺少 run\.fresh/);
  s = old(); const o = { dev: true }; SS.fillMissing(groups(s), {}, o); assert.strictEqual(o.notes.length, 2); assert(s.run.fresh !== now.fresh && s.run.fresh.get(1) === 2); }
console.log('savestate ok');
