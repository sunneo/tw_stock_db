// 安全測試的子行程：每個案例在獨立的 node 行程裡跑（由 safety_test.js 用逾時控制）。
// 用法：node safety_child.js <案例名>。成功印出 "OK <案例名> <說明>" 並以 0 結束；失敗以非 0 結束。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');

const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20;

function load(cpu, bytes) {
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
}
function mk(jit, extra) {
  return new X.X86Cpu(Object.assign({
    memBytes: MEM, jit: !!jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined,
  }, extra || {}));
}
// 兩種後端都要符合
const MODES = [['interp', false], ['jit', true]];

// 預期 fn 丟出 GuestFault，且訊息符合 re
function expectFault(fn, re) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, '應該丟出錯誤，卻正常結束');
  assert.strictEqual(err.name, 'GuestFault', '應為 GuestFault，實際：' + err.name + ' ' + err.message);
  assert.ok(re.test(err.message), '錯誤訊息不符：' + err.message);
  return err.message;
}

const cases = {};

// 1. 無限迴圈：跳到自己（無條件）。額度用完要回報 budget，且 eip 正確。
cases['loop-self'] = () => {
  const a = new W.Asm(PROG); a.label('L'); a.jcc8(-1, 'L'); const { bytes } = a.finish();
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    const t0 = Date.now();
    const r = c.runSlice(PROG, 200000);
    assert.strictEqual(r.reason, 'budget', name + '：無限迴圈應回報 budget');
    assert.strictEqual(r.eip, PROG, name + '：續跑點應是迴圈的起點');
    assert.ok(Date.now() - t0 < 10000, name + '：應在時限內停下');
  }
  return 'budget (interp, jit)';
};

// 2. 無限迴圈：跳到自己（條件，成立時）
cases['cond-self'] = () => {
  const a = new W.Asm(PROG);
  a.label('L'); a.cmpri8('eax', 0); a.jcc8(4, 'L'); const { bytes } = a.finish();   // eax=0 → ZF=1 → 永遠跳回
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    const r = c.runSlice(PROG, 100000);
    assert.strictEqual(r.reason, 'budget', name + '：條件自我迴圈應回報 budget');
  }
  return 'budget';
};

// 3. 兩個區塊互跳（B1 ⇄ B2）
cases['mutual-jump'] = () => {
  const a = new W.Asm(PROG);
  a.label('B1'); a.addri8('eax', 1); a.jcc8(-1, 'B2');
  a.label('B2'); a.addri8('eax', 1); a.jcc8(-1, 'B1');
  const { bytes } = a.finish();
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    const r = c.runSlice(PROG, 100000);
    assert.strictEqual(r.reason, 'budget', name + '：互跳應回報 budget');
    assert.ok(c.S[0] > 1000, name + '：程式確實在跑（eax=' + c.S[0] + '）');
  }
  return 'budget';
};

// 4. 無限遞迴：F: call F。必須是明確的堆疊溢位錯誤，不能讓行程壞掉。
cases['infinite-recursion'] = () => {
  const a = new W.Asm(PROG); a.label('F'); a.call('F'); const { bytes } = a.finish();
  const msgs = [];
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    // 無窮遞迴：堆疊長到 guard（未映射頁）→ SIGSEGV（GuestSignal，sig 11）
    let err = null;
    try { c.run(PROG); } catch (e) { err = e; }
    assert.ok(err && err.sig === 11, name + ': 應為 SIGSEGV，實際：' + (err && err.message));
    msgs.push(name + ': SIGSEGV ' + err.message);
  }
  return msgs.join(' | ');
};

// 5. 翻譯端：中間的區塊含無效指令（0f 0b）。非進入點的區塊應被排除，執行到它時報錯（不是無限迴圈）。
cases['bad-instr-in-middle'] = () => {
  const a = new W.Asm(PROG);
  a.movi('eax', 1); a.jcc8(-1, 'BAD');
  a.label('BAD'); a.put(0x0f, 0x0b);
  const { bytes } = a.finish();
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    let err = null;
    try { c.run(PROG); } catch (e) { err = e; }
    assert.ok(err && /unsupported/.test(err.message), name + '：無效指令應報 unsupported，實際：' + (err && err.message));
  }
  return 'unsupported';
};

// 6. 翻譯端：進入點本身是無效指令。翻譯失敗要退回直譯，直譯時報錯。
cases['bad-instr-at-entry'] = () => {
  const bytes = Uint8Array.from([0x0f, 0x0b]);
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    let err = null;
    try { c.run(PROG); } catch (e) { err = e; }
    assert.ok(err && /unsupported/.test(err.message), name + '：進入點無效應報 unsupported');
  }
  return 'unsupported';
};

// 7. 跳到客體 RAM 之外（間接 call 到 0x7ffff000）：明確的錯誤，不是 wasm 越界把行程弄壞
cases['wild-jump'] = () => {
  const a = new W.Asm(PROG);
  a.movi('ebx', 0x7ffff000); a.put(0xff, 0xd3); a.ret();
  const { bytes } = a.finish();
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes);
    expectFault(() => c.run(PROG), /outside guest RAM/);
  }
  return 'outside guest RAM';
};

// 8. 外部停止（共享記憶體 + Worker 執行緒寫入停止旗標）：無限迴圈要在時限內停下，回報 stopped
cases['stop-from-worker'] = () => new Promise((resolve, reject) => {
  const a = new W.Asm(PROG); a.label('L'); a.jcc8(-1, 'L'); const { bytes } = a.finish();
  const c = mk(true, { shared: true });
  load(c, bytes);
  const off = c.stateBase + 4 * X.FUEL_SLOT;
  const { Worker } = require('worker_threads');
  const w = new Worker(
    "const { workerData } = require('worker_threads');" +
    "setTimeout(() => { const a = new Int32Array(workerData.buf, workerData.off, 1); Atomics.store(a, 0, -0x40000000); }, 150);",
    { eval: true, workerData: { buf: c.buf, off } });
  const t0 = Date.now();
  const r = c.runSlice(PROG, 0x3fffffff);   // 幾乎不會用完的額度：只能靠停止旗標停下來
  const dt = Date.now() - t0;
  w.terminate();
  try {
    assert.strictEqual(r.reason, 'stopped', '應回報 stopped，實際：' + r.reason);
    assert.ok(dt < 8000, '停止應在時限內生效（花了 ' + dt + ' ms）');
    resolve('stopped after ' + dt + ' ms');
  } catch (e) { reject(e); }
});

// 9. 翻譯快取上限：區塊數遠超過 maxCompiled，要清空重來而不是無限成長；結果仍正確
cases['cache-flush'] = () => {
  // 12 個區塊，每個都當成獨立的進入點執行（否則整段會合成一個複合區塊，快取不會滿）
  const a = new W.Asm(PROG);
  for (let i = 0; i < 12; i++) { a.label('B' + i); a.addri8('eax', 1); a.jcc8(-1, 'B' + (i + 1)); }
  a.label('B12'); a.ret();
  const { bytes } = a.finish();
  const c = mk(true, { maxCompiled: 4 });
  load(c, bytes);
  let expect = 0;
  for (let i = 0; i < 12; i++) {
    const entry = a.labels['B' + i];
    c.S[4] = ESP0; c.dv.setUint32(ESP0, X.HALT, true);
    c.run(entry);
    expect += 12 - i;
    assert.ok(c.blocks.size <= 4, '快取大小應受上限約束（第 ' + i + ' 次後實際 ' + c.blocks.size + '）');
  }
  assert.strictEqual(c.S[0], expect, '清空快取後結果仍要正確（' + c.S[0] + ' vs ' + expect + '）');
  assert.ok(c.stats.flushes > 0, '應該發生過清空');
  return 'flushes=' + c.stats.flushes;
};

// 10. 自我修改碼／反覆清空不能造成無限重翻：真正的翻譯次數有上限（嘗試次數本身不計）
cases['bounded-retranslation'] = () => {
  const a = new W.Asm(PROG); a.addri8('eax', 1); a.ret(); const { bytes } = a.finish();
  const realFactory = J.makeFactory();
  let forPROG = 0;   // 真正呼叫翻譯器的次數（進入點 PROG）
  const c = new X.X86Cpu({
    memBytes: MEM, jit: true, threshold: 1, maxCompilesPerEip: 2,
    jitFactory: (cpu, e) => { if (e === PROG) forPROG++; return realFactory(cpu, e); },
  });
  for (let i = 0; i < 6; i++) {
    load(c, bytes);
    c.run(PROG);
    c.flushCache();
  }
  assert.ok(forPROG <= 2, '真正的翻譯次數應有上限（實際 ' + forPROG + '）');
  assert.ok(c.stats.failed.some((f) => /compile limit/.test(f.why)), '超過上限應記錄 compile limit');
  return 'translations=' + forPROG;
};

// 11. 超大區塊：2000 條指令的直線程式，要分段翻譯而不是一次塞進一個函式；結果正確
cases['huge-block'] = () => {
  const a = new W.Asm(PROG);
  for (let i = 0; i < 2000; i++) a.addri8('eax', 1);
  a.ret();
  const { bytes } = a.finish();
  for (const [name, jit] of MODES) {
    const c = mk(jit); load(c, bytes); c.run(PROG);
    assert.strictEqual(c.S[0], 2000, name + '：超大區塊的結果要正確');
  }
  return 'eax=2000';
};

const name = process.argv[2];
if (!name || !cases[name]) { console.error('unknown case: ' + name); process.exit(2); }
Promise.resolve()
  .then(() => cases[name]())
  .then((note) => { console.log('OK ' + name + (note ? ' ' + note : '')); process.exitCode = 0; })
  .catch((e) => { console.error('FAIL ' + name + ': ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
