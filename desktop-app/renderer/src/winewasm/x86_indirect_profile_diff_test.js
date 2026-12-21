'use strict';
const assert = require('assert');
const { X86Cpu } = require('./x86_subset.js');

function run(profile) {
  const cpu = new X86Cpu({ memBytes: 1 << 20 });
  if (profile) cpu.indirectProfile = new Map();
  const mem = new Uint8Array(cpu.buf);
  // 0x1000 call eax (FF D0); 0x1002 jmp ecx (FF E1); 0x1004 call [edx] (FF 12)
  mem.set([0xff, 0xd0, 0xff, 0xe1, 0xff, 0x12], 0x1000);
  cpu.dv.setUint32(0x3000, 0x5000, true);
  cpu.S[0] = 0x4000; cpu.S[1] = 0x4100; cpu.S[2] = 0x3000; cpu.S[4] = 0x8000;
  const seq = [];
  seq.push(cpu.step(0x1000));            // call eax -> 0x4000, push 0x1002
  cpu.S[0] = 0x4000; seq.push(cpu.step(0x1000)); // same target again
  cpu.S[0] = 0x4200; seq.push(cpu.step(0x1000)); // second target
  seq.push(cpu.step(0x1002));            // jmp ecx -> 0x4100
  seq.push(cpu.step(0x1004));            // call [edx] -> 0x5000, push 0x1006
  return { cpu, seq };
}
const off = run(false), on = run(true);
assert.deepStrictEqual(on.seq, [0x4000, 0x4000, 0x4200, 0x4100, 0x5000]);
assert.deepStrictEqual(on.seq, off.seq);
assert.deepStrictEqual(Array.from(on.cpu.S), Array.from(off.cpu.S), 'state identical on/off');
assert.strictEqual(on.cpu.dv.getUint32(0x7ff4, true), off.cpu.dv.getUint32(0x7ff4, true));
const p = on.cpu.indirectProfile;
assert.strictEqual(p.size, 3);
assert.strictEqual(p.get(0x1000).kind, 'call');
assert.strictEqual(p.get(0x1000).total, 3);
assert.strictEqual(p.get(0x1000).targets.get(0x4000), 2);
assert.strictEqual(p.get(0x1000).targets.get(0x4200), 1);
assert.strictEqual(p.get(0x1002).kind, 'jmp');
assert.strictEqual(p.get(0x1004).targets.get(0x5000), 1);

// distinct-target cap: 70 distinct targets at one site -> 64 kept, 6 overflow, total exact
const cpu = new X86Cpu({ memBytes: 1 << 20 });
cpu.indirectProfile = new Map();
new Uint8Array(cpu.buf).set([0xff, 0xe1], 0x1000); // jmp ecx
for (let i = 0; i < 70; i++) { cpu.S[1] = 0x4000 + i * 16; cpu.step(0x1000); }
const e = cpu.indirectProfile.get(0x1000);
assert.strictEqual(e.total, 70);
assert.strictEqual(e.targets.size, 64);
assert.strictEqual(e.overflow, 6);
console.log('indirect profile test ok: sites=3 call/jmp/mem forms, on/off state identical, cap 64+overflow6');

// extra forms: jmp [edx] counted; direct call/jmp not counted;
// calli mem operand overwritten by the return-address push still records pre-push target
{
  const c = new X86Cpu({ memBytes: 1 << 20 });
  c.indirectProfile = new Map();
  const m = new Uint8Array(c.buf);
  m.set([0xff, 0x22], 0x1000);                 // jmp [edx]
  m.set([0xe8, 0x00, 0x10, 0x00, 0x00], 0x1010); // call +0x1000 direct
  m.set([0xe9, 0x00, 0x10, 0x00, 0x00], 0x1020); // jmp +0x1000 direct
  m.set([0xff, 0x12], 0x1030);                 // call [edx]
  c.dv.setUint32(0x3000, 0x6000, true);
  c.S[2] = 0x3000; c.S[4] = 0x8000;
  assert.strictEqual(c.step(0x1000), 0x6000);
  c.step(0x1010); c.step(0x1020);
  assert.strictEqual(c.indirectProfile.size, 1, 'direct branches not counted');
  // edx points at the slot the push will overwrite
  c.dv.setUint32(0x7ffc, 0x5000, true);
  c.S[2] = 0x7ffc; c.S[4] = 0x8000;
  assert.strictEqual(c.step(0x1030), 0x5000);
  assert.strictEqual(c.indirectProfile.get(0x1030).targets.get(0x5000), 1);
  assert.strictEqual(c.dv.getUint32(0x7ffc, true), 0x1032, 'push overwrote operand slot after read');
  console.log('extra: jmp-mem counted, direct not counted, calli push-overlap target pre-read ok');
}
