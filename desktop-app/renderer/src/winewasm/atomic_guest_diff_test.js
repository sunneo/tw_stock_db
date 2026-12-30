// guest 原子語意差分＋並發測試：LOCK 前綴 RMW、cmpxchg／xadd／xchg 記憶體形式、cmpxchg8b。
// 四種模式（直譯/JIT × 非共享/共享）結果必須一致；共享模式另以兩個 Worker 真並發驗證不遺失更新。
// node renderer/src/winewasm/atomic_guest_diff_test.js
'use strict';
const assert = require('assert');
const path = require('path');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20, DATA = 0x3000, SCRATCH = 0x2f00, SCRATCH_LEN = 0x400;

function mkCpu(jit, shared) {
  const opts = { memBytes: MEM };
  if (shared) opts.memory = new WebAssembly.Memory({ initial: MEM / 65536, maximum: MEM / 65536, shared: true });
  // 故意不給 shared 旗標：cpu 應由實際 SAB buffer 偵測（m0_run 音訊 worker 地基的形狀）
  if (jit) Object.assign(opts, { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() });
  const cpu = new X.X86Cpu(opts);
  assert.strictEqual(cpu.shared, shared, 'cpu.shared 偵測');
  return cpu;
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
  return {
    err,
    regs: Array.from(cpu.S.slice(0, 8)),
    flags: Array.from(cpu.S.slice(8, 12)),
    pf: cpu.S[18],
    mem: Array.from(new Uint8Array(cpu.buf, SCRATCH, SCRATCH_LEN)),
  };
}

let seed = 913;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];

// 指令模板：[ebx]／[ebx+disp] 記憶體運算元，ebx=DATA（對齊）或 DATA+off（未對齊案例另給）
function genInstr() {
  const lock = [0xf0];
  const disp = pick([0, 4, 8, 16, 32]);
  const rm = (sel) => disp === 0 ? [sel << 3 | 3] : [0x40 | (sel << 3) | 3, disp];
  const alu = pick([0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30]);   // add or adc sbb and sub xor（Eb/Ev 形式基底）
  switch (ri(14)) {
    case 0: return [...lock, alu + 1, ...rm(pick([1, 2, 6, 7]))];                    // lock alu [ebx],r32
    case 1: return [...lock, alu, ...rm(pick([1, 2, 6, 7]))];                        // lock alu byte [ebx],r8
    case 2: return [...lock, 0x66, alu + 1, ...rm(pick([1, 2, 6, 7]))];              // lock alu word [ebx],r16
    case 3: return [...lock, 0x83, ...rm(pick([0, 1, 4, 5, 6, 7])), ri(256)];         // lock alu [ebx],imm8
    case 4: return [...lock, 0xff, ...rm(pick([0, 1]))];                             // lock inc/dec dword [ebx]
    case 5: return [...lock, 0xfe, ...rm(pick([0, 1]))];                             // lock inc/dec byte [ebx]
    case 6: return [...lock, 0x66, 0xff, ...rm(pick([0, 1]))];                       // lock inc/dec word [ebx]
    case 7: return [...lock, 0xf7, ...rm(pick([2, 3]))];                             // lock not/neg dword [ebx]
    case 8: return [...lock, 0x0f, pick([0xab, 0xb3, 0xbb]), ...rm(pick([1, 2, 6]))]; // lock bts/btr/btc [ebx],r32
    case 9: return [...lock, 0x0f, 0xba, ...rm(pick([5, 6, 7])), ri(32)];             // lock bts/btr/btc [ebx],imm8
    case 10: return [pick([0xf0, 0x90]), 0x0f, pick([0xc0, 0xc1]), ...rm(pick([1, 2, 6, 7]))]; // xadd byte/dword（偶帶 lock）
    case 11: return [0x66, 0x0f, 0xc1, ...rm(pick([1, 2, 6, 7]))];                   // xadd word
    case 12: return [pick([0xf0, 0x90]), 0x0f, pick([0xb0, 0xb1]), ...rm(pick([1, 2, 6, 7]))]; // cmpxchg byte/dword
    default: return pick([
      [0x66, 0x0f, 0xb1, ...rm(pick([1, 2, 6, 7]))],                                 // cmpxchg word
      [0x87, ...rm(pick([1, 2, 6, 7]))],                                             // xchg [ebx],r32
      [0x86, ...rm(pick([1, 2, 6, 7]))],                                             // xchg byte [ebx],r8
      [0x66, 0x87, ...rm(pick([1, 2, 6, 7]))],                                       // xchg word [ebx],r16
      [0xf0, 0x0f, 0xc7, ...rm(1)],                                                  // lock cmpxchg8b [ebx]
    ]);
  }
}

const cpus = {
  interp: mkCpu(false, false), jit: mkCpu(true, false),
  interpShared: mkCpu(false, true), jitShared: mkCpu(true, true),
};
const ITER = Number(process.env.ITER || 1200);
let ok = 0;
for (let it = 0; it < ITER; it++) {
  const code = genInstr();
  const init = {
    regs: [0, 1, 2, 3, 4, 5, 6, 7].map(() => ri(0x100000000) | 0),
    flags: [ri(2), ri(2), ri(2), ri(2)],
    mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
  };
  init.regs[3] = DATA;
  // cmpxchg 有時讓 EAX 等於記憶體值（成功路徑）：把 [DATA..] 抄進 eax 的低位元組/字/雙字
  if (ri(3) === 0) {
    const off = DATA - SCRATCH;
    init.regs[0] = (init.mem[off] | (init.mem[off + 1] << 8) | (init.mem[off + 2] << 16) | (init.mem[off + 3] << 24)) | 0;
    init.regs[2] = (init.mem[off + 4] | (init.mem[off + 5] << 8) | (init.mem[off + 6] << 16) | (init.mem[off + 7] << 24)) | 0;
  }
  const label = 'iter ' + it + ' code ' + code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  const ref = runOnce(cpus.interp, code, init);
  for (const name of ['jit', 'interpShared', 'jitShared']) {
    const got = runOnce(cpus[name], code, init);
    if (ref.err) { assert.ok(got.err, label + ' mode=' + name + ' 應同樣 fault'); continue; }
    assert.deepStrictEqual(got, ref, label + ' mode=' + name);
  }
  ok++;
}
console.log('atomic diff: ' + ok + ' cases interp == jit == interpShared == jitShared');

// cmpxchg 成功路徑（EAX 為負值時 acc/old 無號比較回歸）＋失敗不寫目的
{
  const code = [0x8b, 0x03, 0xb9, 0x77, 0x07, 0x00, 0x00, 0x0f, 0xb1, 0x0b,   // mov eax,[ebx]; mov ecx,0x777; cmpxchg [ebx],ecx
    0x40, 0x0f, 0xb1, 0x0b];                                                // inc eax; cmpxchg [ebx],ecx（不等）
  const init = { regs: [0, 0, 0, DATA, 0, 0, 0, 0], flags: [0, 0, 0, 0], mem: new Array(SCRATCH_LEN).fill(0) };
  init.mem[DATA - SCRATCH] = 0xd4; init.mem[DATA - SCRATCH + 1] = 0xb1;
  init.mem[DATA - SCRATCH + 2] = 0x26; init.mem[DATA - SCRATCH + 3] = 0xc3;   // 0xc326b1d4（負值）
  for (const name of Object.keys(cpus)) {
    const r = runOnce(cpus[name], code, init);
    const at = r.mem[DATA - SCRATCH] | (r.mem[DATA - SCRATCH + 1] << 8) | (r.mem[DATA - SCRATCH + 2] << 16) | (r.mem[DATA - SCRATCH + 3] << 24);
    assert.strictEqual(at, 0x777, name + ' cmpxchg 成功寫入');
    assert.strictEqual(r.regs[0], 0x777, name + ' 不等時 eax=舊目的');
    assert.strictEqual(r.flags[0], 0, name + ' ZF=0');
  }
  console.log('atomic cmpxchg success/fail: ok');
}

// 未對齊運算元（容器內：直譯 CAS／JIT escape；跨邊界：plain fallback，四模式仍須一致）
const unaligned = [
  [0xf0, 0xff, 0x43, 0x01],              // lock inc dword [ebx+1]（跨邊界）
  [0xf0, 0xff, 0x43, 0x02],              // lock inc dword [ebx+2]（跨邊界）
  [0xf0, 0x66, 0xff, 0x43, 0x01],        // lock inc word [ebx+1]（容器內）
  [0xf0, 0x66, 0xff, 0x43, 0x03],        // lock inc word [ebx+3]（跨邊界）
  [0x0f, 0xc1, 0x4b, 0x02],              // xadd [ebx+2],ecx
  [0x0f, 0xb1, 0x4b, 0x01],              // cmpxchg [ebx+1],ecx
  [0x66, 0x0f, 0xb1, 0x4b, 0x01],        // cmpxchg word [ebx+1],cx
  [0xf0, 0x0f, 0xc7, 0x4b, 0x04],        // lock cmpxchg8b [ebx+4]（未 8 對齊）
  [0x87, 0x4b, 0x02],                    // xchg [ebx+2],ecx
  [0xf0, 0x01, 0x4b, 0x01],              // lock add [ebx+1],ecx
];
for (const code of unaligned) {
  for (let trial = 0; trial < 20; trial++) {
    const init = {
      regs: [ri(0x100000000) | 0, ri(0x100000000) | 0, ri(0x100000000) | 0, DATA, 0, 0, ri(0x100000000) | 0, ri(0x100000000) | 0],
      flags: [ri(2), ri(2), ri(2), ri(2)],
      mem: Array.from({ length: SCRATCH_LEN }, () => ri(256)),
    };
    const ref = runOnce(cpus.interp, code, init);
    for (const name of ['jit', 'interpShared', 'jitShared'])
      assert.deepStrictEqual(runOnce(cpus[name], code, init), ref, 'unaligned ' + code.map((x) => x.toString(16)).join(' ') + ' ' + name);
  }
}
console.log('atomic unaligned: ' + unaligned.length + ' shapes x20 four modes equal');

// xadd EA 只算一次：來源同時是 base
{
  const code = [0xbe, 0x00, 0x31, 0x00, 0x00,       // mov esi,0x3100
    0xc7, 0x46, 0x10, 0x00, 0x32, 0x00, 0x00,       // mov dword [esi+16],0x3200
    0x0f, 0xc1, 0x76, 0x10];                        // xadd [esi+16],esi
  const init = { regs: [0, 0, 0, DATA, 0, 0, 0, 0], flags: [0, 0, 0, 0], mem: new Array(SCRATCH_LEN).fill(0) };
  for (const name of Object.keys(cpus)) {
    const r = runOnce(cpus[name], code, init);
    assert.strictEqual(r.regs[6], 0x3200, name + ' esi=舊值');
    const at = (a) => r.mem[a - SCRATCH] | (r.mem[a - SCRATCH + 1] << 8) | (r.mem[a - SCRATCH + 2] << 16) | (r.mem[a - SCRATCH + 3] << 24);
    assert.strictEqual(at(0x3110), (0x3200 + 0x3100) | 0, name + ' 和寫在原 EA');
    assert.strictEqual(at(0x3210), 0, name + ' 新 esi+16 不被寫');
  }
  console.log('atomic xadd EA-once: ok');
}

// 共享 JIT 燃料必須真的遞減（rmw_sub opcode 回歸：舊 0x1e 是 rmw.add，預算永不耗盡）
{
  const cpu = mkCpu(true, true);
  new Uint8Array(cpu.buf, PROG, 2).set([0xeb, 0xfe]);   // jmp $
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  const r = cpu.runSlice(PROG, 1000);
  assert.strictEqual(r.reason, 'budget', 'shared JIT 燃料耗盡應回 budget，實際 ' + r.reason);
  console.log('atomic shared fuel: budget exhausted as expected');
}

// 真並發：主緒 JIT + Worker 直譯（及反之由同程式覆蓋 lock inc 與 cmpxchg spinlock）共用 guest RAM。
// 每緒各跑 N 次 lock inc 與 N 次 spinlock 保護的 plain inc，總數必須精確（遺失更新即失敗）。
async function concurrency() {
  const { Worker } = require('worker_threads');
  const N = 20000, CTR = DATA, LOCK = DATA + 8, CTR2 = DATA + 16, DONE = DATA + 24;
  // mov ecx,N; L1: lock inc [ebx]; dec ecx; jne L1
  // mov ecx,N; L2: xor eax,eax; mov edx,1; lock cmpxchg [esi],edx; jne L2acq... 用 esi=LOCK, edi=CTR2
  const prog = [];
  const emit = (...b) => prog.push(...b);
  emit(0xbb, CTR & 255, (CTR >> 8) & 255, 0, 0);                    // mov ebx,CTR
  emit(0xbe, LOCK & 255, (LOCK >> 8) & 255, 0, 0);                  // mov esi,LOCK
  emit(0xbf, CTR2 & 255, (CTR2 >> 8) & 255, 0, 0);                  // mov edi,CTR2
  emit(0xb9, N & 255, (N >> 8) & 255, (N >> 16) & 255, 0);          // mov ecx,N
  const L1 = PROG + prog.length;
  emit(0xf0, 0xff, 0x03);                                           // lock inc dword [ebx]
  emit(0x49);                                                       // dec ecx
  emit(0x75, (L1 - (PROG + prog.length + 2)) & 255);                // jne L1
  emit(0xb9, N & 255, (N >> 8) & 255, (N >> 16) & 255, 0);          // mov ecx,N
  const L2 = PROG + prog.length;
  emit(0x31, 0xc0);                                                 // xor eax,eax
  emit(0xba, 1, 0, 0, 0);                                           // mov edx,1
  emit(0xf0, 0x0f, 0xb1, 0x16);                                     // lock cmpxchg [esi],edx
  emit(0x75, (L2 - (PROG + prog.length + 2)) & 255);                // jne L2（沒搶到重試）
  emit(0xff, 0x07);                                                 // inc dword [edi]（臨界區內 plain）
  emit(0xc7, 0x06, 0, 0, 0, 0);                                     // mov dword [esi],0（釋放）
  emit(0x49);                                                       // dec ecx
  emit(0x75, (L2 - (PROG + prog.length + 2)) & 255);                // jne L2
  emit(0xc3);                                                       // ret

  for (const [mainJit, workerJit] of [[true, false], [false, true], [true, true]]) {
    const memory = new WebAssembly.Memory({ initial: MEM / 65536, maximum: MEM / 65536, shared: true });
    const cpu = new X.X86Cpu(Object.assign({ memory, memBytes: MEM },
      mainJit ? { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() } : {}));
    new Uint8Array(cpu.buf, PROG, prog.length).set(prog);
    cpu.dv.setUint32(CTR, 0, true); cpu.dv.setUint32(LOCK, 0, true);
    cpu.dv.setUint32(CTR2, 0, true); cpu.dv.setUint32(DONE, 0, true);
    const workerSrc = `
      const { workerData } = require('worker_threads');
      const X = require(workerData.subset), J = require(workerData.jitModule);
      const cpu = new X.X86Cpu(Object.assign(
        { memory: workerData.memory, memBytes: workerData.mem, topOffset: 0x10000, sharedProt: true },
        workerData.jit ? { jit: true, threshold: 1, chain: false, jitFactory: J.makeFactory() } : {}));
      cpu.S.fill(0); cpu.S[4] = 0xe000; cpu.dv.setUint32(0xe000, X.HALT, true);
      cpu.run(workerData.prog);
      Atomics.store(new Int32Array(cpu.buf), workerData.done >> 2, 1);`;
    const w2 = new Worker(workerSrc, {
      eval: true,
      workerData: {
        memory, mem: MEM, prog: PROG, done: DONE, jit: workerJit,
        subset: path.join(__dirname, 'x86_subset.js'),
        jitModule: path.join(__dirname, 'x86_jit.js'),
      },
    });
    cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
    cpu.run(PROG);
    const i32 = new Int32Array(cpu.buf);
    const t0 = Date.now();
    while (Atomics.load(i32, DONE >> 2) === 0) {
      if (Date.now() - t0 > 60000) throw new Error('worker timeout');
      Atomics.wait(i32, DONE >> 2, 0, 100);
    }
    await w2.terminate();
    assert.strictEqual(cpu.dv.getUint32(CTR, true), 2 * N, `lock inc 總數 mainJit=${mainJit} workerJit=${workerJit}`);
    assert.strictEqual(cpu.dv.getUint32(CTR2, true), 2 * N, `spinlock 臨界區總數 mainJit=${mainJit} workerJit=${workerJit}`);
    assert.strictEqual(cpu.dv.getUint32(LOCK, true), 0, 'lock 已釋放');
    console.log(`atomic concurrency mainJit=${mainJit} workerJit=${workerJit}: lock-inc=${2 * N} spinlock=${2 * N} exact`);
  }
}

concurrency().then(() => console.log('atomic_guest_diff_test: ALL OK'),
  (e) => { console.error(e); process.exit(1); });
