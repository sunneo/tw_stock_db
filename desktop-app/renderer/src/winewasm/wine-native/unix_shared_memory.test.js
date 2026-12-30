"use strict";
const assert = require("assert");
const { patchSharedMemoryImport } = require("./unix_host.js");
// 合成模組：只 import env.memory（flags=0、initial=1），其餘皆空
const enc = (v) => { const o = []; do { let x = v & 0x7f; v >>>= 7; if (v) x |= 0x80; o.push(x); } while (v); return o; };
const name = (s) => [s.length, ...Buffer.from(s)];
const impBody = [1, ...name("env"), ...name("memory"), 2, 0, 1];
const plain = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, impBody.length, ...impBody]);
const patched = patchSharedMemoryImport(plain, 256);
assert.notStrictEqual(patched, plain);
assert.strictEqual(patchSharedMemoryImport(patched, 256), patched);   // 已 shared 不再動
(async () => {
  const shared = () => new WebAssembly.Memory({ initial: 256, maximum: 256, shared: true });
  const plainMem = () => new WebAssembly.Memory({ initial: 256, maximum: 256 });
  await assert.rejects(WebAssembly.instantiate(plain, { env: { memory: shared() } }), /mismatch in shared state/);
  await WebAssembly.instantiate(plain, { env: { memory: plainMem() } });
  await WebAssembly.instantiate(patched, { env: { memory: shared() } });
  await assert.rejects(WebAssembly.instantiate(patched, { env: { memory: plainMem() } }), /mismatch in shared state/);
  console.log("unix_shared_memory.test.js OK");
})();
