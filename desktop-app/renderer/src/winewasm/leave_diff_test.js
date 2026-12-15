// leave（C9）的差分測試：直譯器 vs. wasm 翻譯，同一組初始狀態，比對暫存器、旗標、記憶體與錯誤。
// 兩種形式：(a) 標準函式序言 push ebp／mov ebp,esp／sub esp,n，中間隨機幾條指令，再 leave；
//          (b) mov ebp,imm（指向掃描區內）再 leave：esp 隨機，leave 的 pop 從 [ebp] 讀。
// 另外檢查：翻譯版的 leave 不應該逃脫給直譯器（cpu.escInfo 裡不能有 leave）。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, SCRATCH = 0x2000, SCRATCH_LEN = 0x80;
const ITER = 3000;
let seed = 20261215;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

function genCode() {
  if (ri(2) === 0) {
    const code = [0x55, 0x89, 0xe5, 0x83, 0xec, pick([0, 4, 8, 16, 32])];   // push ebp; mov ebp,esp; sub esp,n
    const body = ri(4);
    for (let i = 0; i < body; i++) {
      switch (ri(3)) {
        case 0: code.push(0x89, 0x45, 0xfc); break;                 // mov [ebp-4], eax
        case 1: code.push(0x51); break;                              // push ecx
        default: code.push(0x58); break;                             // pop eax
      }
    }
    code.push(0xc9);                                                 // leave
    return code;
  }
  // mov ebp, imm32（指向掃描區內的 4 位元組對齊位址）；esp 隨機不改
  const target = SCRATCH + 4 * ri((SCRATCH_LEN - 8) / 4);
  return [0xbd, ...le32(target), 0xc9];
}
const pick = (a) => a[ri(a.length)];

function mk(jit) {
  const opts = { memBytes: 1 << 20, jit, threshold: 1, chain: jit };
  if (jit) opts.jitFactory = J.makeFactory();
  return new X.X86Cpu(opts);
}

function runOnce(cpu, code, init) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear();
  const bytes = code.concat([0xc3]);
  new Uint8Array(cpu.buf, PROG, bytes.length).set(bytes);
  cpu.S.fill(0);
  for (let i = 0; i < 8; i++) cpu.S[i] = init.regs[i];
  for (let i = 0; i < 4; i++) cpu.S[8 + i] = init.flags[i];
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN).set(init.mem);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e); }
  return { err, regs: Array.from(cpu.S.slice(0, 8)), flags: Array.from(cpu.S.slice(8, 12)), mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)) };
}

const interp = mk(false), jit = mk(true);
let compiledLeave = 0, escapedLeave = 0, errs = 0;
for (let it = 0; it < ITER; it++) {
  const code = genCode();
  const init = {
    regs: Array.from({ length: 8 }, () => (ri(2) ? (ri(2) ? ESP0 - 0x100 : SCRATCH + 4 * ri(16)) : (ri(2 ** 32) >>> 0))),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  init.regs[4] = ESP0;   // esp 先給合法值（形式 b 的 leave 也要能 pop）
  const a = runOnce(interp, code, init);
  const b = runOnce(jit, code, init);
  const label = 'iter ' + it + ' code ' + code.map((x) => x.toString(16)).join(' ');
  assert.ok(a.err === b.err || (a.err && b.err), label + ': error presence differs (interp ' + a.err + ' / jit ' + b.err + ')');
  assert.strictEqual(b.err, a.err, label + ': error differs');
  assert.deepStrictEqual(b.regs, a.regs, label + ': registers differ');
  assert.deepStrictEqual(b.flags, a.flags, label + ': flags differ');
  assert.deepStrictEqual(b.mem, a.mem, label + ': scratch memory differs');
  if (a.err) errs++;
}
for (const r of jit.escInfo.values()) if (/leave/.test(r.desc) || /leave/.test(r.reason)) escapedLeave++;
compiledLeave = jit.stats.compiled;
assert.strictEqual(escapedLeave, 0, 'leave escapes to the interpreter in the JIT build');
console.log('leave_diff: ' + ITER + ' random leave sequences, interp == jit (registers, flags, scratch memory, errors); ' +
  'leave escapes in jit build: ' + escapedLeave + '; blocks compiled: ' + compiledLeave + '; runs with a guest fault: ' + errs);
