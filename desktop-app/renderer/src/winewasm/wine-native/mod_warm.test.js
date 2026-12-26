'use strict';
// 背景暖機：用真的背景執行緒跑同一段客體程式，開與不開結果逐位元相同；一直沒暖好會逾時照用；執行緒壞掉就回到原樣；關著時產物位元組不變。
const assert = require('assert'), wt = require('worker_threads'), { createModWarm, SOURCE } = require('./mod_warm.js'), X = require('../x86_subset.js'), J = require('../x86_jit.js');
class W { constructor() { this.w = new wt.Worker("const { parentPort } = require('worker_threads'); const self = { postMessage: (m) => parentPort.postMessage(m) }; parentPort.on('message', (data) => self.onmessage({ data }));" + SOURCE, { eval: true }); this.w.on('message', (data) => this.onmessage && this.onmessage({ data })); this.w.on('error', (e) => this.onerror && this.onerror(e)); this.w.unref(); } postMessage(m) { this.w.postMessage(m); } terminate() { this.w.terminate(); } }
const le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24], CODE = 0x10000;
const prog = () => {   // 兩層迴圈，內圈 300 道以上的加法與記憶體讀寫：小模組先上，之後換大模組
  const body = []; for (let i = 0; i < 160; i++) body.push(0x01, 0xc8, 0x35, ...le(i * 0x1234567), 0x89, 0x04, 0x8d, ...le(0x20000 + 4 * i));   // add eax,ecx；xor eax,imm；mov [ecx*4+表],eax
  const b = [0xb8, 1, 0, 0, 0, 0xb9, ...le(6000), ...body, 0x49]; const rel = 10 - (b.length + 6); return [...b, 0x0f, 0x85, ...le(rel), 0xcd, 0x2e];
};
const run = (warm, extra) => {
  const memory = new WebAssembly.Memory({ initial: 64 }), m = new Map(), c = new X.X86Cpu(Object.assign({ memory, memBytes: 64 * 65536, onInt: () => X.HALT }, warm === null ? {} : { jit: true, threshold: 20, deferInstr: 250, deferThreshold: 100, jitFactory: J.makeFactory(), jitEnable: 'tiered,regpromo,lazyflags' }));
  c.translationCache = { get: (k) => m.get(k) || null, put: (k, e) => m.set(k, e) }; if (warm) c.modWarm = warm; Object.assign(c, extra);
  new Uint8Array(memory.buffer).set(prog(), CODE); c.S[4] = 0x30000; let e = CODE; for (;;) { const r = c.runSlice(e, 5000); e = r.eip; if (r.reason === 'halt') break; }
  return { c, m, sum: require('crypto').createHash('sha1').update(new Uint8Array(memory.buffer, 0x20000, 0x10000)).digest('hex') + c.S[0] };
};
const ref = run(null), off = run(undefined); assert.strictEqual(off.sum, ref.sum); assert(!off.c._warmWait);
const w = createModWarm({ Worker: W, url: 'x', min: 1, maxWait: 5000 }), on = run(w);
assert.strictEqual(on.sum, ref.sum); assert(w.stats.sent >= 2 && w.stats.waits >= 1, JSON.stringify(w.stats)); assert.strictEqual(w.stats.timeouts, 0); assert(on.c.stats.compiled >= 1 && on.c.stats.failed.length === 0);
const again = run(w); assert.strictEqual(again.sum, ref.sum);
const never = { min: 1, maxWait: 5, dead: false, seen: () => false, start: () => 0, ready: () => false, n: 0, late: 0, done(ms, late) { this.n++; if (late) this.late++; } }, late = run(never);   // 佇列一直滿
assert.strictEqual(late.sum, ref.sum); assert(never.late >= 1 && late.c.stats.compiled >= 1, '逾時要照用：' + never.late);
const bad = createModWarm({ Worker: class { postMessage() { throw new Error('傳不過去'); } terminate() { } }, url: 'x', min: 1 }), b = run(bad); assert(bad.dead); assert.strictEqual(b.sum, ref.sum); assert(b.c.stats.compiled >= 1);
assert.strictEqual(createModWarm({ Worker: class { constructor() { throw new Error('不准開'); } }, url: 'x' }), null);
w.close(); console.log('mod_warm OK：送出 ' + w.stats.sent + ' 份、等待 ' + w.stats.waits + ' 次、最久 ' + w.stats.maxWaitMs.toFixed(1) + ' 毫秒');
