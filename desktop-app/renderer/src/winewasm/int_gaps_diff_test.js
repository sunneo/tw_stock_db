// 翻譯器補齊的整數指令差分測試：直譯器 vs. wasm 翻譯，比對暫存器、旗標、記憶體與例外；一般值不得退回直譯。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0x40000, D = 0x2000;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), jit = mk(true);
const OPS = [];
for (const [nm, r] of [['mul', 4], ['imul', 5], ['div', 6], ['idiv', 7]]) {
  OPS.push([nm + ' bl', [0xf6, 0xc0 | (r << 3) | 3]], [nm + ' bh', [0xf6, 0xc0 | (r << 3) | 7]], [nm + ' m8', [0xf6, (r << 3) | 5, 0, 0x20, 0, 0]]);
  OPS.push([nm + ' bx', [0x66, 0xf7, 0xc0 | (r << 3) | 3]], [nm + ' m16', [0x66, 0xf7, (r << 3) | 5, 0, 0x20, 0, 0]]);
}
OPS.push(['adc ax,bx', [0x66, 0x11, 0xd8]], ['sbb ax,bx', [0x66, 0x19, 0xd8]], ['adc ax,m16', [0x66, 0x13, 0x05, 0, 0x20, 0, 0]],
  ['sbb m16,ax', [0x66, 0x19, 0x05, 0, 0x20, 0, 0]], ['adc bx,imm8', [0x66, 0x83, 0xd3, 0xff]], ['sbb bx,imm16', [0x66, 0x81, 0xdb, 0x00, 0x80]]);

let seed = 20261223;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed; };
const EDGE = [0, 1, 2, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff, 0x00ff00ff];
const val = () => (rnd() % 3 ? EDGE[rnd() % EDGE.length] : ((rnd() ^ (rnd() << 13)) >>> 0));

function runOnce(cpu, code, init) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, code.length + 1).set(code.concat([0xc3]));
  cpu.S.fill(0);
  for (let i = 0; i < 8; i++) cpu.S[i] = init.regs[i];
  for (let i = 0; i < 4; i++) cpu.S[8 + i] = init.flags[i];
  cpu.S[18] = init.pf; cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true); cpu.dv.setUint32(D, init.mem, true);
  if (cpu === jit) cpu.tryCompile(PROG);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = String(e && e.message || e).replace(/ at eip.*$/, ''); }
  return err ? { err } : { regs: Array.from(cpu.S.slice(0, 8)), flags: Array.from(cpu.S.slice(8, 12)), pf: cpu.S[18], mem: cpu.dv.getUint32(D, true) };
}
let n = 0;
const escaped = [];
for (const [name, code] of OPS) {
  for (let it = 0; it < 600; it++) {
    const init = { regs: Array.from({ length: 8 }, () => val() | 0), flags: [rnd() & 1, rnd() & 1, rnd() & 1, rnd() & 1], pf: rnd() & 1, mem: val() };
    if (name.startsWith('div') || name.startsWith('idiv')) if (it % 2) { init.regs[0] = (rnd() % 200) | 0; init.regs[2] = 0; }
    assert.deepStrictEqual(runOnce(jit, code, init), runOnce(interp, code, init), name + ' iter ' + it + ' ' + JSON.stringify(init));
    n++;
  }
  assert.strictEqual(jit.stats.failed.length, 0, name + '：' + JSON.stringify(jit.stats.failed[0]));
  if (jit.escInfo) jit.escInfo.clear();
  runOnce(jit, code, { regs: [7, 0, 0, 3 | (5 << 8), ESP0, 0, 0, 0], flags: [1, 0, 1, 0], pf: 0, mem: 3 });
  if ([...(jit.escInfo || new Map()).values()].some((r) => r.hits)) escaped.push(name);
}
assert.deepStrictEqual(escaped, [], '一般值仍退回直譯');
console.log('int_gaps_diff: ' + n + ' cases, interp == jit; ' + OPS.length + ' forms inline');
