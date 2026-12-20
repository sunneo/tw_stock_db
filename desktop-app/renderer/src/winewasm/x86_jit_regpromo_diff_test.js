// §2.288 regpromo 功能本體差分測試：EA CSE（RMW 指令 load/store 同形狀 EA 只算
// 一次存 EA local）。guard：guest reg/EA 寫入失效（xadd [esi+16],esi 來源寫回後
// 目的 EA 必須以新 esi 重算）、不跨指令、nullGuard 照跑。預設關 byte-identical
// （skeleton 測試驗證）。直譯 vs JIT 預設關 vs jitEnable=regpromo 全狀態＋記憶體一致。
// node renderer/src/winewasm/x86_jit_regpromo_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;
function program() {
  const b = [];
  b.push(0xbb, 0x00, 0x30, 0x00, 0x00);        // mov ebx,0x3000
  b.push(0xbe, 0x00, 0x31, 0x00, 0x00);        // mov esi,0x3100
  b.push(0xb9, 50, 0, 0, 0);                   // mov ecx,50
  const L = PROG + b.length;
  b.push(0x01, 0xc8);                          // L: add eax,ecx
  b.push(0x01, 0x44, 0x8b, 0x10);              // add [ebx+ecx*4+16],eax
  b.push(0xff, 0x43, 0x10);                    // inc dword [ebx+16]
  b.push(0x49);                                // dec ecx
  b.push(0x75, (L - (PROG + b.length + 2)) & 0xff);   // jne L
  b.push(0xc7, 0x46, 0x10, 0x00, 0x32, 0x00, 0x00);   // mov dword [esi+16],0x3200
  b.push(0x0f, 0xc1, 0x76, 0x10);              // xadd [esi+16],esi（esi 寫回後目的 EA 以新 esi 重算）
  b.push(0x8b, 0x16);                          // mov edx,[esi]
  b.push(0x89, 0x56, 0x08);                    // mov [esi+8],edx
  b.push(0x8b, 0x43, 0x14);                    // mov eax,[ebx+20]
  b.push(0xb9, 0x77, 0x07, 0x00, 0x00);        // mov ecx,0x777
  b.push(0x0f, 0xb1, 0x4b, 0x14);              // cmpxchg [ebx+20],ecx（相等路徑）
  b.push(0x40);                                // inc eax
  b.push(0x0f, 0xb1, 0x4b, 0x14);              // cmpxchg [ebx+20],ecx（不等路徑，eax=mem）
  b.push(0xf7, 0x53, 0x18);                    // not dword [ebx+24]
  b.push(0xb9, 3, 0, 0, 0);                    // mov ecx,3
  b.push(0xd3, 0x63, 0x1c);                    // shl dword [ebx+28],cl
  b.push(0x87, 0x43, 0x20);                    // xchg [ebx+32],eax
  b.push(0x66, 0x01, 0x43, 0x24);              // add word [ebx+36],ax
  b.push(0xc3);                                // ret
  return new Uint8Array(b);
}
const bytes = program();
function run(mode, eax0) {
  const opts = { memBytes: MEM };
  if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  if (mode === 'regpromo') cpu.jitEnable = 'regpromo';
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[0] = eax0; cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  for (let a = 0x3000; a < 0x3300; a += 4) cpu.dv.setUint32(a, (a * 2654435761) >>> 0, true);
  cpu.run(PROG);
  return cpu;
}
for (const eax0 of [0, 7, -12345, 100000000]) {
  const ai = run('interp', eax0);
  for (const mode of ['off', 'regpromo']) {
    const cpu = run(mode, eax0);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(),
      mode + ' eax0=' + eax0 + ' 狀態＝直譯');
    assert.strictEqual(cpu.S[18], ai.S[18], mode + ' PF 一致');
    for (let a = 0x3000; a < 0x3300; a += 4)
      assert.strictEqual(cpu.dv.getUint32(a, true), ai.dv.getUint32(a, true),
        mode + ' eax0=' + eax0 + ' mem[0x' + a.toString(16) + '] 一致');
    if (mode === 'off') assert.ok(!cpu.stats.jitBfs, '預設關不得建立 jitBfs');
    else {
      const c = cpu.stats.jitBfs && cpu.stats.jitBfs.regpromo;
      assert.ok(c && c.eaCse >= 5 && c.saved >= 5, 'regpromo EA CSE 命中 ' + JSON.stringify(c));
      if (eax0 === 0) console.log('regpromo counters', JSON.stringify(c),
        'compiled', cpu.stats.compiled, 'interp', cpu.stats.interp);
    }
  }
}

// §2.296 跨指令 EA CSE：同 block 直線 load→store 同形狀（dest 寫入非 base/index 不失效）、
// base 寫入失效、self-loop block 不跨（第二圈 EA local 是上一圈末端 tee 值）。
function program2() {
  const b = [];
  b.push(0xbb, 0x00, 0x30, 0x00, 0x00);        // mov ebx,0x3000
  b.push(0xb9, 0x05, 0, 0, 0);                 // mov ecx,5
  b.push(0x8b, 0x44, 0x8b, 0x10);              // mov eax,[ebx+ecx*4+16]（tee）
  b.push(0x89, 0x44, 0x8b, 0x10);              // mov [ebx+ecx*4+16],eax（跨指令 hit）
  b.push(0x01, 0x44, 0x8b, 0x10);              // add [ebx+ecx*4+16],eax（hit＋RMW）
  b.push(0x8b, 0x54, 0x8b, 0x14);              // mov edx,[ebx+ecx*4+20]（新形狀 tee）
  b.push(0x83, 0xc3, 0x40);                    // add ebx,0x40（base 寫入失效）
  b.push(0x8b, 0x44, 0x8b, 0x10);              // mov eax,[ebx+ecx*4+16]（必須以新 ebx 重算）
  b.push(0x89, 0x44, 0x8b, 0x10);              // mov [ebx+ecx*4+16],eax
  b.push(0xb9, 0x04, 0, 0, 0);                 // mov ecx,4
  const L = PROG + b.length;
  b.push(0x8b, 0x44, 0x8b, 0x10);              // L: mov eax,[ebx+ecx*4+16]
  b.push(0x89, 0x44, 0x8b, 0x10);              // mov [ebx+ecx*4+16],eax
  b.push(0x8b, 0x54, 0x8b, 0x14);              // mov edx,[ebx+ecx*4+20]（末端 tee 不同形狀）
  b.push(0x49);                                // dec ecx
  b.push(0x75, (L - (PROG + b.length + 2)) & 0xff);   // jne L（self-loop hazard）
  b.push(0xc3);                                // ret
  return new Uint8Array(b);
}
{
  const bytes2 = program2();
  const run2 = (mode) => {
    const opts = { memBytes: MEM };
    if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
    const cpu = new X.X86Cpu(opts);
    if (mode === 'regpromo') cpu.jitEnable = 'regpromo';
    new Uint8Array(cpu.buf).set(bytes2, PROG);
    cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
    for (let a = 0x3000; a < 0x3300; a += 4) cpu.dv.setUint32(a, (a * 2654435761) >>> 0, true);
    cpu.run(PROG);
    return cpu;
  };
  const ai = run2('interp');
  for (const mode of ['off', 'regpromo']) {
    const cpu = run2(mode);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), mode + ' p2 狀態＝直譯');
    for (let a = 0x3000; a < 0x3300; a += 4)
      assert.strictEqual(cpu.dv.getUint32(a, true), ai.dv.getUint32(a, true), mode + ' p2 mem[0x' + a.toString(16) + '] 一致');
    if (mode === 'regpromo') {
      const c = cpu.stats.jitBfs.regpromo;
      assert.ok(c.eaCseCross >= 2, '跨指令命中 ' + JSON.stringify(c));
      console.log('regpromo cross counters', JSON.stringify(c));
    }
  }
}

// §2.296 hazard：loop head 在 block 中段，pre-loop tee 的形狀在圈內被 base 寫入＋
// 不同 disp tee 覆蓋，第二圈 head hit 會用到上一圈末端 EA——loopInto guard 必須擋下。
function program3() {
  const b = [];
  b.push(0xbb, 0x00, 0x30, 0x00, 0x00);        // mov ebx,0x3000
  b.push(0xb9, 0x03, 0, 0, 0);                 // mov ecx,3
  b.push(0x8b, 0x43, 0x10);                    // mov eax,[ebx+16]（tee）
  const L = PROG + b.length;
  b.push(0x89, 0x43, 0x10);                    // L: mov [ebx+16],eax
  b.push(0x83, 0xc3, 0x08);                    // add ebx,8
  b.push(0x8b, 0x53, 0x14);                    // mov edx,[ebx+20]（tee 不同 disp）
  b.push(0x49);                                // dec ecx
  b.push(0x75, (L - (PROG + b.length + 2)) & 0xff);   // jne L
  b.push(0xc3);                                // ret
  return new Uint8Array(b);
}
{
  const bytes3 = program3();
  const run3 = (mode) => {
    const opts = { memBytes: MEM };
    if (mode !== 'interp') Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
    const cpu = new X.X86Cpu(opts);
    if (mode === 'regpromo') cpu.jitEnable = 'regpromo';
    new Uint8Array(cpu.buf).set(bytes3, PROG);
    cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
    for (let a = 0x3000; a < 0x3300; a += 4) cpu.dv.setUint32(a, (a * 2654435761) >>> 0, true);
    cpu.run(PROG);
    return cpu;
  };
  const ai = run3('interp');
  for (const mode of ['off', 'regpromo']) {
    const cpu = run3(mode);
    assert.strictEqual(Array.from(cpu.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), mode + ' p3 狀態＝直譯');
    for (let a = 0x3000; a < 0x3300; a += 4)
      assert.strictEqual(cpu.dv.getUint32(a, true), ai.dv.getUint32(a, true), mode + ' p3 mem[0x' + a.toString(16) + '] 一致');
  }
}
console.log('x86_jit_regpromo_diff_test: ok');
