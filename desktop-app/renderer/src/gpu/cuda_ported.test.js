// CUDA for compiled programs without a guest: PTX through cuda_host.js, and what the checksum saves. node renderer/src/gpu/cuda_ported.test.js
// (the whole way, with nvcc's programs: tools/qemu/gpu/cuda/test.cu, tools/qemu/bench/gpu.js --part=cudac)
const assert = require('assert'), C = require('../gpgpu/opencl/cl_cache.js'), H = require('./cuda_host.js');
const PTX = `.version 7.5
.target sm_60
.address_size 64
.global .align 4 .b32 k[2] = {3, 4};
.global .align 8 .u64 where[1] = {generic(k)};
.visible .entry scale(.param .u64 scale_param_0, .param .u32 scale_param_1) {
  .reg .pred %p<2>; .reg .b32 %r<9>; .reg .b64 %rd<9>; .shared .align 4 .b8 sh[16];
  ld.param.u64 %rd1, [scale_param_0]; ld.param.u32 %r1, [scale_param_1]; cvta.to.global.u64 %rd2, %rd1;
  mov.u32 %r2, %tid.x; mov.u32 %r3, %ctaid.x; mov.u32 %r4, %ntid.x; mad.lo.s32 %r5, %r3, %r4, %r2; setp.ge.s32 %p1, %r5, %r1; @%p1 bra $L1;
  mul.wide.s32 %rd3, %r5, 4; add.s64 %rd4, %rd2, %rd3; ld.global.u32 %r6, [%rd4]; mul.wide.s32 %rd5, %r2, 4; mov.u64 %rd6, sh; add.s64 %rd7, %rd6, %rd5; st.shared.u32 [%rd7], %r6;
  bar.sync 0; xor.b32 %r7, %r2, 3; mul.wide.s32 %rd5, %r7, 4; add.s64 %rd7, %rd6, %rd5; ld.shared.u32 %r6, [%rd7]; ld.global.u32 %r8, [k+4]; mul.lo.s32 %r6, %r6, %r8; st.global.u32 [%rd4], %r6;
$L1: ret;
}
.visible .entry wild() { .reg .b32 %r<2>; .reg .b64 %rd<2>; mov.u64 %rd1, 34359738000; ld.global.u32 %r1, [%rd1]; st.global.u32 [%rd1], %r1; ret; }
.visible .entry tex(.param .u64 t) { .reg .f32 %f<5>; .reg .b64 %rd<2>; .reg .b32 %r<2>; ld.param.u64 %rd1, [t]; mov.u32 %r1, 0; tex.2dms.v4.f32.s32 {%f1, %f2, %f3, %f4}, [%rd1, {%r1, %r1, %r1, %r1}]; ret; }`;
function Reader(b) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); this.at = 0; }
Reader.prototype = { u32() { this.at += 4; return this.v.getUint32(this.at - 4, true); }, u64() { this.at += 8; return Number(this.v.getBigUint64(this.at - 8, true)); }, bytes(n) { this.at += n; return this.b.subarray(this.at - n, this.at); }, str() { return Buffer.from(this.bytes(this.u32())).toString(); }, rest() { return this.b.subarray(this.at); } };
function Writer() { this.p = []; }
Writer.prototype = { add(b) { this.p.push(Buffer.from(b)); return this; }, u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return this.add(b); }, u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(Math.round(v))); return this.add(b); }, str(s) { const b = Buffer.from(s); return this.u32(b.length).add(b); }, bytes() { return new Uint8Array(Buffer.concat(this.p)); } };
const fat = (t) => { const b = Buffer.from(t + '\0'), h = Buffer.alloc(64); h.writeUInt16LE(1, 0); h.writeUInt32LE(64, 4); h.writeBigUInt64LE(BigInt(b.length), 8); h.writeUInt32LE(60, 28); return new Uint8Array(Buffer.concat([h, b])); }, BASE = 0x700000000, W = () => new Writer();
function program(host) {
  let seq = 0, got; const s = host.session((p) => { got = p[0]; });
  return { close: () => s.close(), async call(op, w, quiet) { await s.frame(210 + H.OPS.indexOf(op), new Writer().u32(++seq).u32(quiet ? 0 : 1).add(w.bytes()).bytes()); if (quiet) { return null; } const r = new Reader(got.slice()); r.u32(); assert.strictEqual(r.u32(), seq); return { code: r.u32(), msg: r.str(), said: r.str(), r }; } };
}
const sum = (b) => Buffer.from(C.md5(b), 'hex');
async function use(host, code) {
  const p = program(host); assert.strictEqual((await p.call('hello', W())).code, 0); let a = await p.call('have', W().u32(1).add(sum(code)).u64(code.length)), known = a.r.u32(); if (!known) { a = await p.call('code', W().u32(1).add(code)); assert.strictEqual(a.msg, ''); a.r.u32(); }
  const size = a.r.u64(), g = {}; for (let n = a.r.u32(); n--;) { const name = a.r.str(); g[name] = a.r.u64(); a.r.u64(); } const names = []; for (let n = a.r.u32(); n--;) { names.push(a.r.str()); a.r.u32(); for (let k = a.r.u32(); k--;) { a.r.u32(); a.r.u32(); } } assert.deepStrictEqual(names, ['scale', 'wild', 'tex']); assert.ok(size >= 16);
  const at = 16 << 20, buf = at + 4096, n = 10; await p.call('heap', W().u64(at + 65536)); await p.call('place', W().u32(1).u64(BASE + at)); const v = new Uint32Array(12).map((_, i) => i + 1); await p.call('write', W().u64(buf).add(new Uint8Array(v.buffer)), true);
  const run = (k, params) => p.call('run', W().u32(1).u32(k).u32(3).u32(1).u32(1).u32(4).u32(1).u32(1).u32(0).add(params.bytes()), true); await run(0, W().u64(BASE + buf).u32(12)); void n;
  a = await p.call('read', W().u64(buf).u64(48)); assert.strictEqual(a.msg, ''); assert.deepStrictEqual(Array.from(new Uint32Array(a.r.rest().slice().buffer)), [16, 12, 8, 4, 32, 28, 24, 20, 48, 44, 40, 36]);
  a = await p.call('read', W().u64(at + g.where).u64(8)); assert.strictEqual(a.r.u64(), BASE + at + g.k);          // the address of a variable as another one's value
  return { p, run, known };
}
(async () => {
  const code = fat(PTX), storage = C.memoryAdapter(), one = H.create({ storage, Reader, Writer }); let x = await use(one, code); assert.strictEqual(x.known, 0); assert.strictEqual(one.stats().translated, 1);
  await x.run(1, W()); let a = await x.p.call('sync', W()); assert.strictEqual(a.code, 700, a.msg); a = await x.p.call('sync', W()); assert.strictEqual(a.code, 0);       // said once
  await x.run(2, W().u64(0)); a = await x.p.call('sync', W()); assert.strictEqual(a.code, 801); assert.ok(/tex cannot be translated.*texture/.test(a.msg), a.msg); x.p.close();
  x = await use(one, code); assert.strictEqual(x.known, 1); assert.strictEqual(one.stats().translated, 3); x.p.close();                                          // the next program: nothing sent, nothing translated
  await new Promise((r) => setTimeout(r, 20)); const two = H.create({ storage, Reader, Writer }); x = await use(two, code); assert.strictEqual(x.known, 1); assert.deepStrictEqual([two.stats().sent, two.stats().translated, two.stats().reused], [0, 0, 1]); x.p.close();    // the page opened again
  x = await use(two, fat(PTX + '\n')); assert.strictEqual(x.known, 0); x.p.close();                                                                               // one byte more: another program
  const m = new ArrayBuffer(256), b = Buffer.from(m), d = new DataView(m), f = (fmt, put) => { b.fill(0); b.write(fmt, 0); put(d, 128); return H.format(m, 0, 128); };
  assert.strictEqual(f('%5d|%-5u|%05.1f|%x', (v, o) => { v.setInt32(o, -42, true); v.setUint32(o + 4, 7, true); v.setFloat64(o + 8, 2.25, true); v.setUint32(o + 16, 255, true); }), '  -42|7    |002.3|ff'); assert.strictEqual(f('%g %e %lld%%', (v, o) => { v.setFloat64(o, 0.0001, true); v.setFloat64(o + 8, 12345.678, true); v.setBigInt64(o + 16, -5n, true); }), '0.0001 1.234568e+04 -5%');
  // shfl and vote of old programs, without a mask: odd lanes do one more before, the even ones wait for them where they meet
  const OLD = `.version 6.0
.target sm_50
.address_size 64
.visible .entry old(.param .u64 o) { .reg .pred %p<5>; .reg .b32 %r<9>; .reg .b64 %rd<5>; ld.param.u64 %rd1, [o]; mov.u32 %r1, %tid.x; mov.u32 %r2, %r1; and.b32 %r3, %r1, 1; setp.eq.s32 %p1, %r3, 0; @%p1 bra $E;
  shfl.bfly.b32 %r2|%p2, %r2, 2, 31; add.s32 %r2, %r2, 100;
$E: shfl.bfly.b32 %r4, %r2, 1, 31; setp.lt.s32 %p3, %r1, 6; vote.ballot.b32 %r5, %p3; vote.all.pred %p4, %p3; selp.b32 %r6, 1, 0, %p4; shl.b32 %r5, %r5, 8; add.s32 %r4, %r4, %r5; shl.b32 %r6, %r6, 30; add.s32 %r4, %r4, %r6; mul.wide.s32 %rd2, %r1, 4; add.s64 %rd3, %rd1, %rd2; st.global.u32 [%rd3], %r4; ret; }`;
  const old = (host) => { const p = program(host), c = fat(OLD); return (async () => { await p.call('hello', W()); await p.call('code', W().u32(1).add(c)); const at = 16 << 20; await p.call('heap', W().u64(at + 65536)); await p.call('place', W().u32(1).u64(BASE + at)); await p.call('run', W().u32(1).u32(0).u32(1).u32(1).u32(1).u32(8).u32(1).u32(1).u32(0).add(W().u64(BASE + at + 4096).bytes()), true); const a = await p.call('read', W().u64(at + 4096).u64(32)); assert.strictEqual(a.msg, ''); p.close(); return Array.from(new Uint32Array(a.r.rest().slice().buffer)); })(); };
  const before = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i & 1 ? (i ^ 2) + 100 : i)); assert.deepStrictEqual(await old(one), before.map((_, i) => before[i ^ 1] + (63 << 8)));
  // device code as nvcc 12.8 packs it (made with `zstd -19`)
  let z8 = null; try { z8 = require('child_process').execFileSync('zstd', ['-19', '-c', '-q'], { windowsHide: true, input: Buffer.from(PTX + '\0') }); } catch (e) { /* no zstd program */ }
  if (z8) { const pad = Buffer.concat([z8, Buffer.alloc(-z8.length & 7)]), h = Buffer.alloc(64); h.writeUInt16LE(1, 0); h.writeUInt32LE(64, 4); h.writeBigUInt64LE(BigInt(pad.length), 8); h.writeUInt32LE(z8.length, 16); h.writeUInt32LE(70, 28); h.writeBigUInt64LE(0x8000n, 40); h.writeBigUInt64LE(BigInt(PTX.length + 1), 56); assert.strictEqual(H.ptxOf(new Uint8Array(Buffer.concat([h, pad]))), PTX); x = await use(one, new Uint8Array(Buffer.concat([h, pad]))); x.p.close(); }
  const raw = Buffer.from('abcabcabcabcabcabcXYZ'), z = new Uint8Array([0x3b, 97, 98, 99, 3, 0, 0x30, 88, 89, 90]); z[0] = 0x3b; assert.strictEqual(Buffer.from(H.lz4(z, 21)).toString(), raw.toString());
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
