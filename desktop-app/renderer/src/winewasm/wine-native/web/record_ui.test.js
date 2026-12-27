'use strict';
const assert = require('assert'), R = require('./record_ui.js');
// 瀏覽器實際寫出的檔頭（沒有長度）：EBML、Segment（長度不明）、Info、之後是 Tracks
const head = Uint8Array.from(Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d42878104428581021853806701ffffffffffffff1549a966992ad7b1830f42404d80864368726f6d655741864368726f6d651654ae6bfd', 'hex')), all = new Uint8Array(200); all.set(head);
const out = R.fixDuration(all, 5432), dv = new DataView(out.buffer), at = Buffer.from(out).indexOf(Buffer.from('448988', 'hex'));
assert.ok(at > 0); assert.strictEqual(dv.getFloat64(at + 3), 5432); assert.strictEqual(out.length, 200 + 11 + 7); assert.strictEqual(dv.getUint32(48), 0x1549a966); assert.strictEqual(dv.getUint8(52), 1); assert.strictEqual(dv.getUint32(56), 0x19 + 11);
assert.ok(Buffer.from(out).indexOf(Buffer.from('1654ae6b', 'hex')) === at + 11, '後面的內容要接得上');
assert.strictEqual(R.fixDuration(out, 1), out, '已有長度就不動'); assert.strictEqual(R.fixDuration(all.slice(0, 60), 1).length, 60, '檔頭不完整就不動'); assert.strictEqual(R.fixDuration(new Uint8Array(50), 1).length, 50);
assert.deepStrictEqual(R.fit(640, 480, 800, 600), [0, 0, 800, 600]); assert.deepStrictEqual(R.fit(640, 320, 640, 480), [0, 80, 640, 320]);
assert.ok(/^a_b-\d{8}-\d{6}\.webm$/.test(R.fileName('a b.exe', Date.now(), 'webm')));
assert.strictEqual(R.MAX_BYTES, 512 * 1024 * 1024, '錄影上限 512 MiB（分段全留記憶體）');
console.log('record_ui.test.js OK');
