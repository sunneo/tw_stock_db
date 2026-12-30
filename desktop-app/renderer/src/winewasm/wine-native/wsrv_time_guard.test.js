'use strict';
const assert = require('assert');
const { LIBC } = require('./wsrv_host.js');
const mem = { buffer: new ArrayBuffer(4096) };
const w = { mem, errnoPtr: 4000, dv: () => new DataView(mem.buffer), u8: () => new Uint8Array(mem.buffer),
  cstr: () => 'x', wr32: (p, v) => new DataView(mem.buffer).setUint32(p, v >>> 0, true), malloc: () => 1024, blocks: new Map(), fds: new Map(), envPtr: new Map(), tls: new Map(), stderr: [] };
const L = LIBC(w);
assert.strictEqual(L.__gettimeofday64(100), 0);
assert.ok(new DataView(mem.buffer).getBigInt64(100, true) > 0n);
assert.strictEqual(L.__gettimeofday64(4090), -1, '越界回 EFAULT 不丟 RangeError');
assert.strictEqual(L.__gettimeofday64(-16), -1);
assert.strictEqual(L.__clock_gettime64(0, 999999), -1);
assert.strictEqual(L.__clock_getres64(0, 999999), -1);
assert.ok(L.__time64(999999) > 0n, 'time64 越界跳過寫入仍回時間');
const fs = require('fs');
const fa = fs.readFileSync(__dirname + '/../../floating-assistant.js', 'utf8');
for (const k of ['wineJitProfile', 'wineCoopSliceMs', 'wineRecordLevel', 'wineDesktop'])
  assert.ok((fa.match(new RegExp(k, 'g')) || []).length >= 4, k + ' 應在 defaults+normalize+winecfg+讀取處出現');
const m0 = fs.readFileSync(__dirname + '/m0_run.js', 'utf8');
assert.ok(m0.includes('force ? 16 : 3'), 'coop 非 force 公平預算 3ms');
assert.doesNotThrow(() => L.__assert_fail(0, 0, 1612));
console.log('wsrv_time_guard + winecfg persistence + coop budget tests OK');
