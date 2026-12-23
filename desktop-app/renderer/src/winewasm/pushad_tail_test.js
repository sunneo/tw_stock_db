// pushad／popad 之後以跳躍等方式結束的區塊必須翻譯成功（曾因多留一個堆疊值而整段編譯失敗）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
let n = 0;
for (const code of [[0x60, 0xeb, 0x10], [0x60, 0x40, 0xeb, 0x10], [0x61, 0xeb, 0x10], [0x60, 0x61, 0xeb, 0x10], [0x60, 0x90, 0x90], [0x60]]) {
  const c = new X.X86Cpu({ memBytes: 1 << 20, jitThreshold: 1, jitFactory: J.makeFactory() });
  const bytes = code.concat([0xc3]);
  new Uint8Array(c.buf, 0x1000, bytes.length).set(bytes);
  c.S[4] = 0x40000; c.tryCompile(0x1000);
  assert.ok(c.blocks.get(0x1000), code.map((x) => x.toString(16)).join(' ') + '：' + JSON.stringify((c.stats.failed[0] || {}).why));
  n++;
}
console.log('pushad_tail: ' + n + ' blocks translated');
