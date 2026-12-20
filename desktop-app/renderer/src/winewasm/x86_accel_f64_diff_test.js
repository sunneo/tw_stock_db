// §2.283 f64 宿主加速（floor/ceil/fabs）差分測試：直譯原 ntdll 函式 vs 攔截版。
// 比對：x87 st(0) 80 位元 se/m、TOP、tag、esp、callee-saved（ebx esi edi ebp）。
// 不比：eax/ecx/edx（呼叫者保存殘值）、x87 例外旗標、esp 以下 scratch（原函式會寫）。
// 非有限/denormal 應 decline 交回客體，結果仍須與直譯一致（hits 不增、declines 增）。
// 需要 ntdll.dll：%TEMP%/m0/ntdll.dll 或環境變數 ACCEL_NTDLL。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const X = require('./x86_subset.js');
const { loadImage } = require('./wine-native/pe_load.js');

const NTDLL = process.env.ACCEL_NTDLL || path.join(os.tmpdir(), 'm0', 'ntdll.dll');
if (!fs.existsSync(NTDLL)) { console.error('找不到 ' + NTDLL); process.exit(2); }
const BASE = 0x01000000, MEM = 1 << 25, ESP0 = 0x280000;
const ITER = +(process.env.ACCEL_ITER || 3000);
let seed = 20261220;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const buf = fs.readFileSync(NTDLL);
function mkCpu() { const cpu = new X.X86Cpu({ memBytes: MEM }); return { cpu, nd: loadImage(cpu, buf, BASE, {}) }; }
const A = mkCpu();

function genX() {
  const k = rnd();
  if (k < 0.02) return [0, -0, Infinity, -Infinity, NaN, 5e-324, -5e-324, 1e-310][Math.floor(rnd() * 8)];
  if (k < 0.06) return (rnd() - 0.5) * 4;                       // 小數、負數、近零
  if (k < 0.10) return Math.floor((rnd() - 0.5) * 2e6) + [0, 0.5, -0.5, 0.9999999999][Math.floor(rnd() * 4)];
  if (k < 0.14) return (rnd() - 0.5) * Math.pow(2, 40 + Math.floor(rnd() * 25));  // 大數（已整數區間）
  return (rnd() - 0.5) * Math.pow(10, Math.floor(rnd() * 12) - 4);
}
function runOn(env, addr, x, regs) {
  const { cpu } = env, S = cpu.S, dv = cpu.dv;
  // x87 狀態歸零：物件權威（mirror invalid），TOP=0、全空
  cpu.fpu = { cw: 0x037f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
  S[67] = 0;
  dv.setUint32(ESP0, X.HALT, true);
  dv.setFloat64(ESP0 + 4, x, true);
  S[0] = regs.eax; S[1] = regs.ecx; S[2] = regs.edx; S[3] = regs.ebx; S[4] = ESP0; S[5] = regs.ebp; S[6] = regs.esi; S[7] = regs.edi;
  let err = null;
  try { cpu.run(addr); } catch (e) { err = e; }
  if (typeof cpu.fpuMirrorIn === 'function') cpu.fpuMirrorIn();
  const f = cpu.fpu, top = (f.sw >> 11) & 7, r = f.regs[top];
  return { err, S: Array.from(S.slice(0, 8)), top, tw: f.tw, se: r.se, m: r.m };
}
let failures = 0;
for (const name of ['floor', 'ceil', 'fabs']) {
  const addr = A.nd.exports[name];
  assert(addr !== undefined, 'no export ' + name);
  const B = mkCpu();
  const acc = X.installAccel(B.cpu, B.nd, [name]);
  if (!acc.map.has(addr)) { console.log(name, '未登記：', JSON.stringify(acc.stats.skipped)); failures++; continue; }
  for (let it = 0; it < ITER; it++) {
    const x = genX();
    const regs = { eax: 111, ecx: 222, edx: 333, ebx: 444, ebp: 555, esi: 666, edi: 777 };
    const ra = runOn(A, addr, x, regs), rb = runOn(B, addr, x, regs);
    const ctx = name + ' #' + it + ' x=' + x;
    const ea = ra.err ? ra.err.constructor.name + ':' + ra.err.message : 'none';
    const eb = rb.err ? rb.err.constructor.name + ':' + rb.err.message : 'none';
    if (ea !== eb) { failures++; if (failures <= 4) console.log('ERR MISMATCH', ctx, ea, eb); continue; }
    if (ra.err) continue;
    for (const k of [3, 4, 5, 6, 7]) if (ra.S[k] !== rb.S[k]) { failures++; console.log('REG MISMATCH', ctx, k, ra.S[k], rb.S[k]); break; }
    if (ra.top !== rb.top || ra.tw !== rb.tw || ra.se !== rb.se || ra.m !== rb.m) {
      failures++; if (failures <= 4) console.log('FPU MISMATCH', ctx, 'interp', ra.top, ra.tw.toString(16), ra.se.toString(16), ra.m.toString(16), 'accel', rb.top, rb.tw.toString(16), rb.se.toString(16), rb.m.toString(16));
    }
  }
  console.log(name, 'hits', acc.stats.hits[name], 'declines', acc.stats.declines[name]);
  if (!acc.stats.hits[name]) { failures++; console.log(name, 'hits=0，指紋或攔截未生效'); }
}
if (failures) { console.log('FAIL 不一致 ' + failures); process.exit(1); }
console.log('accel f64 diff ok (' + ITER + ' per function)');
