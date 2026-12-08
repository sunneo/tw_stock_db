// node renderer/src/winewasm/bench_l0.js — L0 量測：直譯器、wasm 翻譯區塊、等價 JS 的時間（同一段求和迴圈）。
// 沒有量「原生 x86」：這台沒有建好的原生對照程式，所以報告只寫相對「等價 JS」的倍數。
// 結果寫到 docs/BENCH.wasm-wine-l0.json（機器與設定一併寫入）。
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000;
const MEM = 1 << 20;
const N_INTERP = 2000000;    // 直譯慢，少跑
const N_JIT = 100000000;     // 1e8 圈；每圈 4 條客體指令
const REPS = 5;

function sumBytes(n) {
  const bytes = [0xb8, 0, 0, 0, 0, 0xb9, n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const loopStart = PROG + bytes.length;
  bytes.push(0x01, 0xc8, 0x49, 0x83, 0xf9, 0x00);
  const jneAt = PROG + bytes.length;
  bytes.push(0x75, (loopStart - (jneAt + 2)) & 255, 0xc3);
  return bytes;
}
function refSum(n) {
  let eax = 0, ecx = n | 0;
  do { eax = (eax + ecx) | 0; ecx = (ecx - 1) | 0; } while (ecx !== 0);
  return eax;
}
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s[s.length >> 1]; };

function timeIt(fn) { const t0 = process.hrtime.bigint(); const r = fn(); return { ms: Number(process.hrtime.bigint() - t0) / 1e6, r }; }

function runCpu(jit, n, threshold) {
  const c = new X.X86Cpu({ memBytes: MEM, jit, threshold, jitFactory: jit ? J.makeFactory() : null });
  new Uint8Array(c.buf).set(sumBytes(n), PROG);
  return c;
}
function prep(c) { c.S[4] = 0x8000; for (let i = 0; i < 8; i++) if (i !== 4) c.S[i] = 0; for (let i = 8; i < 12; i++) c.S[i] = 0; c.dv.setUint32(0x8000, X.HALT, true); }

const out = {
  date: new Date().toISOString(),
  machine: { cpu: os.cpus()[0] && os.cpus()[0].model, cores: os.cpus().length, node: process.version, platform: os.platform() + ' ' + os.arch() },
  program: 'mov eax,0; mov ecx,N; loop: add eax,ecx; dec ecx; cmp ecx,0; jne loop; ret（每圈 4 條客體指令）',
  reps: REPS, nInterp: N_INTERP, nJit: N_JIT,
};

// 等價 JS
{
  refSum(1000);                                  // 預熱
  const ts = [];
  let r = 0;
  for (let k = 0; k < REPS; k++) { const t = timeIt(() => refSum(N_JIT)); ts.push(t.ms); r = t.r; }
  out.js = { medianMs: median(ts), nsPerGuestInstr: median(ts) * 1e6 / (N_JIT * 4), result: r, expected: refSum(N_JIT) };
}

// 直譯器（只跑 N_INTERP）
{
  const ts = [];
  let last = null;
  for (let k = 0; k < REPS; k++) {
    const c = runCpu(false, N_INTERP);
    prep(c);
    const t = timeIt(() => c.run(PROG));
    ts.push(t.ms); last = c;
  }
  out.interp = { medianMs: median(ts), nsPerGuestInstr: median(ts) * 1e6 / (N_INTERP * 4), eax: last.S[0], expected: refSum(N_INTERP) };
}

// wasm 翻譯（threshold 50；第一次之後整個迴圈在 wasm 裡）
{
  const ts = [];
  let last = null;
  const c = runCpu(true, N_JIT, 50);
  // 第一次：包含編譯時間
  prep(c);
  const first = timeIt(() => c.run(PROG));
  const compileMs = c.stats.compileMs;
  const failed = c.stats.failed.length;
  const wasmBytes = c.blocks.size ? Array.from(c.blocks.values()).filter(Boolean).map((f) => f.wasmBytes) : [];
  last = c;
  ts.push(first.ms);
  for (let k = 1; k < REPS; k++) {
    prep(c);
    const t = timeIt(() => c.run(PROG));
    ts.push(t.ms); last = c;
  }
  out.jit = {
    medianMs: median(ts), firstRunMs: first.ms, compileMs, failed, wasmBytes,
    nsPerGuestInstr: median(ts) * 1e6 / (N_JIT * 4), eax: last.S[0], expected: refSum(N_JIT),
    jitCalls: c.stats.jitCalls, interpSteps: c.stats.interp,
  };
}

out.ratio = {
  interpOverJs: out.interp.nsPerGuestInstr / out.js.nsPerGuestInstr,
  jitOverJs: out.jit.nsPerGuestInstr / out.js.nsPerGuestInstr,
  jitOverInterp: out.interp.nsPerGuestInstr / out.jit.nsPerGuestInstr,
};
out.correct = out.js.result === out.js.expected && out.interp.eax === out.interp.expected && out.jit.eax === out.jit.expected;

const dst = path.join(__dirname, '..', '..', '..', 'docs', 'BENCH.wasm-wine-l0.json');
fs.writeFileSync(dst, JSON.stringify(out, null, 2) + '\n');
const r2 = (x) => Math.round(x * 100) / 100;
console.log('等價 JS       ' + r2(out.js.nsPerGuestInstr) + ' ns/客體指令');
console.log('直譯器        ' + r2(out.interp.nsPerGuestInstr) + ' ns/客體指令（' + r2(out.ratio.interpOverJs) + '× JS）');
console.log('wasm 翻譯     ' + r2(out.jit.nsPerGuestInstr) + ' ns/客體指令（' + r2(out.ratio.jitOverJs) + '× JS，' + r2(out.ratio.jitOverInterp) + '× 快於直譯）');
console.log('編譯 ' + r2(compileMsOf(out)) + ' ms，失敗 ' + out.jit.failed + '，wasm 位元組 ' + JSON.stringify(out.jit.wasmBytes));
console.log('結果正確：' + out.correct + '；寫入 ' + dst);
function compileMsOf(o) { return o.jit.compileMs; }
