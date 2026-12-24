// op.x87_span（浮點區段跨過整數指令）差分測試：浮點序列中穿插 mov／lea／add／inc／記憶體讀寫（含改寫位址暫存器與旗標），
// 直譯器、翻譯（開）、翻譯（關）的浮點狀態、八個暫存器、旗標與記憶體須逐位元相同。
// 用法：node x87_span_diff_test.js [案例數=4000] [亂數種子=1]
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const X87 = require('./x87.js');

const PROG = 0x1000, ESP0 = 0x40000, DATA = 0x2000, DATA_N = 256;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); const c = new X.X86Cpu(o); if (jit) c.countJitInstr = true; return c; };
const interp = mk(false), jit = mk(true), off = mk(true);
off.jitDisable = 'x87span';

let seed = Number(process.argv[3] || 1) >>> 0;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
const pick = (a) => a[(rnd() >>> 8) % a.length];
const chance = (p) => (rnd() >>> 8) % 1000 < p * 1000;

const tmp = new DataView(new ArrayBuffer(8));
const f32bits = (v) => { tmp.setFloat32(0, v, true); return tmp.getUint32(0, true); };
const f64pair = (v) => { tmp.setFloat64(0, v, true); return [tmp.getUint32(0, true), tmp.getUint32(4, true)]; };
const bits64 = (lo, hi) => { tmp.setUint32(0, lo >>> 0, true); tmp.setUint32(4, hi >>> 0, true); return tmp.getFloat64(0, true); };

const PLAIN = [0, -0, 1, -1, 1.5, 2, 3, 0.1, -0.3, 100.49, 1234.5, -32767.6, 65536, 1e-3, 1e10, 1 / 3, 16777216, 16777217, 8388608.5];
const ODD = [1e30, -1e38, 3.4028234663852886e38, 1.1754943508222875e-38, 1.2e-38, 1e-45, 5e-324, 1e-310, 1e300, -1e300, 1e-300, Infinity, -Infinity, NaN, 2 ** 450, 2 ** 451, 2 ** -450, 2 ** -451];
// 一半的案例用「溫和」值與不會溢位／下溢的堆疊，讓區段版本真的跑到；另一半什麼都來
let tame = false;
function value() {
  if (tame) return chance(0.6) ? pick(PLAIN) : Math.fround((rnd() | 0) / 65536);
  const k = (rnd() >>> 8) % 10;
  if (k < 4) return pick(PLAIN);
  if (k < 6) return Math.fround(((rnd() | 0) / 65536) * pick([1, 1e-6, 1e6]));
  if (k < 7) return (rnd() | 0) / 997;
  if (k < 8) return bits64(rnd(), (rnd() & 0x800fffff) | (((1023 + ((rnd() >>> 8) % 41) - 20)) << 20));
  // 單精度中點附近：雙重捨入的危險值
  if (k < 9) return 1 + ((rnd() >>> 8) % 16) * 2 ** -24;
  return chance(0.5) ? pick(ODD) : pick(PLAIN);
}

// ---- 指令產生 ----
const disp32 = (a) => [a & 0xff, (a >>> 8) & 0xff, (a >>> 16) & 0xff, (a >>> 24) & 0xff];
// 記憶體形式：絕對位址，或 [esi+disp32]
function memOp(b, reg, off) {
  if (chance(0.3)) return [b, 0x80 | (reg << 3) | 6].concat(disp32(off));
  return [b, (reg << 3) | 5].concat(disp32(DATA + off));
}
const slot = () => ((rnd() >>> 8) % (DATA_N / 8)) * 8;
const sti = () => (tame || chance(0.7) ? (rnd() >>> 8) % 3 : (rnd() >>> 8) % 8);
const GEN = [
  () => memOp(0xd9, 0, slot()), () => memOp(0xdd, 0, slot()), () => memOp(0xdb, 0, slot()), () => memOp(0xdf, 0, slot()),
  () => memOp(0xd9, pick([2, 3]), slot()), () => memOp(0xdd, pick([2, 3]), slot()), () => memOp(0xdb, pick([2, 3]), slot()), () => memOp(0xdf, pick([2, 3]), slot()),
  () => memOp(pick([0xd8, 0xdc, 0xda, 0xde]), pick([0, 1, 4, 5, 6, 7]), slot()),
  () => memOp(pick([0xd8, 0xdc, 0xda, 0xde]), pick([2, 3]), slot()),
  () => [0xd8, 0xc0 | (pick([0, 1, 4, 5, 6, 7]) << 3) | sti()],
  () => [0xdc, 0xc0 | (pick([0, 1, 4, 5, 6, 7]) << 3) | sti()],
  () => [0xde, 0xc0 | (pick([0, 1, 4, 5, 6, 7]) << 3) | sti()],
  () => [0xd8, 0xc0 | (pick([2, 3]) << 3) | sti()], () => [0xdc, 0xc0 | (pick([2, 3]) << 3) | sti()],
  () => [0xdd, 0xc0 | (pick([2, 3]) << 3) | sti()], () => [0xdd, 0xc0 | (pick([4, 5]) << 3) | sti()],
  () => [0xd9, 0xc0 | sti()], () => [0xd9, 0xc8 | sti()],
  () => [0xd9, pick([0xe0, 0xe1, 0xe4, 0xe8, 0xee, 0xfa])],
  () => [0xde, 0xd9], () => [0xda, 0xe9],
];
const d8 = () => (rnd() >>> 8) % 100;
const INT = [
  () => [0xb9].concat(disp32(rnd() % 1000)), () => [0x89, 0xca], () => [0x83, 0xc1, d8()], () => [0x42], () => [0x8d, 0x56, d8()],
  () => [0x8d, 0x76, 8], () => [0x8b, 0x4e, d8()], () => [0x89, 0x4e, d8()], () => [0x01, 0xc8], () => [0x39, 0xd1], () => [0x88, 0x4e, d8()],
  () => [0x0f, 0xb6, 0x56, d8()], () => [0x29, 0xca],
];
function sequence() {
  const len = 2 + (rnd() >>> 8) % (tame ? 7 : 18);
  let code = [];
  for (let k = 0; k < len; k++) { code = code.concat(pick(GEN)()); while (chance(0.35)) code = code.concat(pick(INT)()); }
  code = code.concat([0x0f, 0x94, 0xc3, 0x0f, 0x92, 0xc7]);   // sete bl、setc bh：旗標也要一致
  if (chance(0.3)) code = code.concat([0xdf, 0xe0]);   // fnstsw ax
  return code;
}

const CWS = [0x007f, 0x007f, 0x007f, 0x027f, 0x027f, 0x027f, 0x037f, 0x047f, 0x0a7f, 0x0c7f, 0x007e, 0x027b];

function makeState() {
  const depth = tame ? 3 + (rnd() >>> 8) % 3 : (rnd() >>> 8) % 9, top = (rnd() >>> 8) % 8;
  const vals = [];
  for (let k = 0; k < depth; k++) vals.push(chance(0.5) ? Math.fround(value()) : value());
  const mem = [];
  for (let k = 0; k < DATA_N / 8; k++) {
    const t = (rnd() >>> 8) % 5;
    if (t === 0) mem.push([f32bits(value()), f32bits(value())]);
    else if (t === 1) mem.push(f64pair(value()));
    else if (t === 2) mem.push([rnd(), rnd()]);
    else if (t === 3) mem.push([(rnd() >>> 8) % 2000 - 1000, 0]);
    else mem.push([f32bits(value()), 0]);
  }
  return { cw: tame ? pick([0x007f, 0x027f]) : pick(CWS), pe: tame || chance(0.85), cc: rnd() & 0x4700, top, vals, mem };
}

function setup(cpu, st, code) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, code.length + 1).set(code.concat([0xc3]));
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.S[6] = DATA; cpu.S[0] = 0x12345678;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  st.mem.forEach((w, k) => { cpu.dv.setUint32(DATA + 8 * k, w[0] >>> 0, true); cpu.dv.setUint32(DATA + 8 * k + 4, w[1] >>> 0, true); });
  const f = X87.newState();
  f.cw = st.cw; f.sw = (st.pe ? 0x20 : 0) | st.cc | (st.top << 11); f.tw = 0xffff;
  st.vals.forEach((v, i) => {
    const p = (st.top + i) & 7, [lo, hi] = f64pair(v), ex = (hi >>> 20) & 0x7ff, neg = hi >>> 31;
    const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo >>> 0);
    let se, m;
    if (ex === 0x7ff) { se = 0x7fff; m = (1n << 63n) | (frac << 11n); }
    else if (ex === 0) {
      if (frac === 0n) { se = 0; m = 0n; }
      else { let sig = frac << 11n, e = -1022; while (!(sig >> 63n)) { sig <<= 1n; e--; } se = e + 16383; m = sig; }
    } else { se = ex - 1023 + 16383; m = (1n << 63n) | (frac << 11n); }
    se |= neg << 15;
    f.regs[p] = { se, m };
    const tag = ex === 0x7ff ? 2 : (m === 0n ? 1 : 0);
    f.tw = (f.tw & ~(3 << (2 * p))) | (tag << (2 * p));
  });
  cpu.fpu = f;
  cpu.fpuMirrorOut();
}
function snapshot(cpu, err) {
  cpu.fpuMirrorIn();
  const f = cpu.fpu;
  return {
    err, sw: f.sw, tw: f.tw, cw: f.cw, regs8: Array.from(cpu.S.subarray(0, 8), (v) => v >>> 0),
    regs: f.regs.map((r) => (r.se & 0xffff).toString(16) + ':' + (r.mStale ? BigInt(r.mant24) << 40n : r.m).toString(16)),
    mem: Buffer.from(cpu.buf.slice(DATA, DATA + 1024)).toString('hex'),
  };
}
function runOnce(cpu, st, code) {
  setup(cpu, st, code);
  let err = null;
  try { if (cpu !== interp) cpu.tryCompile(PROG); cpu.run(PROG); } catch (e) { err = String(e.message).replace(/0x[0-9a-f]+/gi, ''); }
  return snapshot(cpu, err);
}

const N = Number(process.argv[2] || 4000);
let runs = 0, fast = 0, errs = 0;
for (let n = 0; n < N; n++) {
  tame = (n & 1) === 0;
  const at = seed, st = makeState(), code = sequence();
  const a = runOnce(interp, st, code), b = runOnce(jit, st, code), c = runOnce(off, st, code);
  c.err = !!c.err;
  if (jit.S[125] > 0) fast++;
  if (a.err) errs++;
  // 未支援或故障時兩邊停下的訊息可能不同字樣；只要求同樣有無錯誤
  a.err = !!a.err; b.err = !!b.err;
  try { assert.deepStrictEqual(b, a); assert.deepStrictEqual(c, a); } catch (e) {
    console.log('不一致：案例', n, '種子狀態', at, 'cw', st.cw.toString(16), 'pe', st.pe, 'top', st.top, 'vals', st.vals, 'code', code.map((x) => x.toString(16)).join(' '));
    for (const k of Object.keys(a)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log(' ', k, '直譯', JSON.stringify(a[k]).slice(0, 400), '翻譯', JSON.stringify(b[k]).slice(0, 400));
    process.exit(1);
  }
  assert.strictEqual(jit.stats.failed.length, 0, '區塊翻譯失敗：' + JSON.stringify(jit.stats.failed.slice(0, 2)));
  runs++;
}
assert.ok(fast > N * 0.2, '區段版本執行次數太少（' + fast + '），「兩邊一致」沒有意義');
assert.ok((jit.stats.x87Span || 0) > N * 0.15, '跨整數指令的區段太少（' + jit.stats.x87Span + '）');
assert.strictEqual(off.stats.x87Span || 0, 0);
console.log('跨整數指令的區段 ' + jit.stats.x87Span);
console.log('x87_span_diff: ' + runs + ' cases, interp == jit；區段版本有執行 ' + fast + ' 案、直譯拋錯 ' + errs + ' 案');
process.exit(0);
