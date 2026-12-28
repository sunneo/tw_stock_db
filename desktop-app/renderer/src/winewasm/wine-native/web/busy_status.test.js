'use strict';
// Wine 編譯/轉換忙碌狀態（floating-assistant.js 的 _wineBusyStatus）：忙→真正閒置滿 6 秒→就緒→消失、
// 佇列/預編進度標籤、有界量化（已編/程式總量、超量揭露）、本段 busyMs 非累計、更新節流 ≤4Hz、
// fps 階段紀錄（冷啟動編譯期 vs 暖機）。另外驗 worker 端計數來源：tcache_store.busyStats 與 mod_warm.pending，
// 以及 worker_entry 送出的分母/有界欄位。
const assert = require('assert'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const i = src.indexOf('    _wineBusyStatus(o = {}) {'); assert(i > 0, '找不到 _wineBusyStatus');
const make = new Function('return ({' + src.slice(i, src.indexOf('\n    }\n', i) + 6) + '})._wineBusyStatus;')();
function rig(o) { let t = 0; const b = make(Object.assign({ now: () => t }, o)); return { b, at: (ms) => { t = ms; } }; }

{ // 忙→就緒→消失：閒置未滿 6 秒不轉就緒，就緒停留後標籤清空；busyMs 只計本段忙碌（不含寬限）
  const { b, at } = rig();
  at(0); let r = b.sample({ jitQueue: 12, compiled: 10, compileMs: 100 });
  assert.strictEqual(r.phase, 'busy'); assert.strictEqual(r.label, '編譯中 12'); assert.strictEqual(r.emit, true); assert.strictEqual(r.transition, 'busy');
  at(1000); r = b.sample({ jitQueue: 0, compiled: 40, compileMs: 130 });   // 編譯增量 30ms < 門檻、佇列空：開始計閒置
  assert.strictEqual(r.phase, 'busy', '閒置寬限內仍顯示忙');
  at(6500); r = b.tick(); assert.strictEqual(r.phase, 'busy', '閒置 5.5 秒未滿 6 秒寬限');
  at(7100); r = b.tick();
  assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.label, '就緒'); assert.strictEqual(r.transition, 'ready');
  assert.strictEqual(r.busyMs, 0, '本段忙碌只到最後一次忙碌取樣（t=0），不含閒置寬限');
  assert.strictEqual(r.episodes, 1);
  at(10000); r = b.tick(); assert.strictEqual(r.phase, 'ready', '就緒停留 3 秒');
  at(10200); r = b.tick(); assert.strictEqual(r.phase, 'idle'); assert.strictEqual(r.label, ''); assert.strictEqual(r.transition, 'idle');
  const s = b.summary(); assert.strictEqual(s.everBusy, true); assert.strictEqual(s.firstReadyMs, 7100); assert.strictEqual(s.peakQueue, 12);
}
{ // 約 1 秒間隔的編譯爆發（閒置客體的典型型態）：空檔不轉就緒、不重複印結束；真正閒置滿 6 秒才印一次
  const { b, at } = rig();
  let readyTransitions = 0, cm = 0;
  at(0); b.sample({ compiled: 0, compileMs: 0 });
  for (let t = 1000; t <= 60000; t += 1000) {
    cm += 100; at(t);
    const r = b.sample({ compiled: t / 1000, compileMs: cm });   // 每秒一次 >=50ms 編譯爆發
    if (r.transition === 'ready') readyTransitions++;
    assert.strictEqual(r.phase, 'busy', '爆發間隔 1 秒 < 寬限 6 秒，維持忙碌 t=' + t);
    at(t + 500); const r2 = b.tick();   // 空檔 tick 也不轉就緒
    if (r2.transition === 'ready') readyTransitions++;
  }
  assert.strictEqual(readyTransitions, 0, '60 秒爆發期間不印忙碌結束');
  at(61000); b.sample({ compiled: 60, compileMs: cm });   // 之後真正閒置
  at(66400); let r = b.tick(); assert.strictEqual(r.phase, 'busy', '閒置未滿 6 秒寬限（自最後爆發後空檔起算）');
  at(66600); r = b.tick();
  assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.transition, 'ready');
  assert.strictEqual(r.busyMs, 59000, '本段忙碌＝首末爆發間距，非累計、非含寬限');
  assert.strictEqual(r.episodes, 1, '整段爆發合併為一段');
}
{ // 第二段忙碌的 busyMs 是該段時長，不是兩段累計（舊版印累計值、秒數一路增長到 189 秒）
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 5, compileMs: 0 });
  at(10000); b.sample({ jitQueue: 5, compileMs: 500 });
  at(11000); b.sample({ jitQueue: 0, compileMs: 510 });
  at(17100); let r = b.tick(); assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.busyMs, 10000);
  at(21000); b.tick();   // 就緒停留完 → idle
  at(22000); b.sample({ jitQueue: 3, compileMs: 600 });
  at(24000); b.sample({ jitQueue: 3, compileMs: 700 });
  at(25000); b.sample({ jitQueue: 0, compileMs: 710 });
  at(31100); r = b.tick();
  assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.busyMs, 2000, '第二段只計 2 秒');
  assert.strictEqual(r.busyTotalMs, 12000, '累計另欄位');
  assert.strictEqual(r.episodes, 2);
}
{ // 標籤組合：預編進度 + JIT 佇列 + 轉換中 + 載入快取
  const { b, at } = rig();
  at(0); let r = b.sample({ preloading: true, tcEntries: 9112, preRemain: 1234, preSelected: 9112, compileMs: 0 }); assert.strictEqual(r.label, '載入快取中 剩 1234/9112 條');
  at(300); r = b.sample({ preQueue: 680, preActive: 8, preDone: 120, preTotal: 808, jitQueue: 12, warmPending: 3, compileMs: 0 });
  assert.strictEqual(r.label, '預編 120/808 · 編譯中 12 · 轉換中 3'); assert.strictEqual(r.queue, 703);
}
{ // 載入快取標籤 fallback：值缺失/為 0 時顯示已知數量，不空白
  const cases = [
    [{ preloading: true, compileMs: 0 }, '載入快取中（掃描中）'],
    [{ preloading: true, preScanned: 9112, compileMs: 0 }, '載入快取中 已掃 9112 條'],
    [{ preloading: true, preCandidate: 8000, preScanned: 9112, compileMs: 0 }, '載入快取中 候選 8000 條'],
    [{ preloading: true, tcEntries: 42, compileMs: 0 }, '載入快取中 已載 42 條'],
    [{ preloading: true, preRemain: 1234, compileMs: 0 }, '載入快取中 剩 1234 條'],
    [{ preloading: true, preRemain: 0, preSelected: 9112, compileMs: 0 }, '載入快取中 剩 0/9112 條'],
    [{ preloading: true, preRemain: undefined, preSelected: undefined, preScanned: undefined, compileMs: 0 }, '載入快取中（掃描中）'],
  ];
  for (const [m, want] of cases) { const { b, at } = rig(); at(0); assert.strictEqual(b.sample(m).label, want); }
}
{ // 預編完成數以總量－佇列－進行中計：preDone 只計真正填入 mod 者，略過的條目要揭露、分母要到得了
  const { b, at } = rig();
  at(0); let r = b.sample({ preQueue: 100, preActive: 8, preDone: 500, preTotal: 808, compileMs: 0 });
  assert.strictEqual(r.preDone, 700); assert.strictEqual(r.preSkipped, 200);
  assert.strictEqual(r.label, '預編 700/808（略過 200）');
  at(1000); r = b.sample({ preQueue: 0, preActive: 0, preDone: 600, preTotal: 808, compileMs: 0 });
  assert.strictEqual(r.preDone, 808, '佇列清空即完成，不卡在 preDone 的 600');
  assert.strictEqual(b.summary().preSkipped, 208);
}
{ // 有界量化：標籤顯示已編/程式總量與百分比；超過 100% 明示超過程式總量（重複編譯/快取失效/條目膨脹）
  const MB = 1048576, { b, at } = rig();
  at(0); let r = b.sample({ jitQueue: 9, compileMs: 0, progBytes: 20 * MB, scanBytes: 5 * MB });
  assert.strictEqual(r.label, '編譯中 9 · 已編 5/20 MB（25%）'); assert.strictEqual(r.overRatio, 0.25);
  at(1000); r = b.sample({ jitQueue: 9, compileMs: 900, progBytes: 20 * MB, scanBytes: 26 * MB, flushes: 2, evicted: 300, tcHits: 40, tcMiss: 900 });
  assert.strictEqual(r.label, '編譯中 9 · 已編 26/20 MB（130%，超過程式總量）');
  assert.strictEqual(r.overRatio, 1.3); assert.strictEqual(r.flushes, 2); assert.strictEqual(r.tcMiss, 900);
  at(2000); b.sample({ jitQueue: 0, compileMs: 910, progBytes: 20 * MB, scanBytes: 26 * MB, flushes: 2, evicted: 300, tcHits: 40, tcMiss: 900 });
  at(8100); r = b.tick();
  assert.strictEqual(r.phase, 'ready');
  assert.strictEqual(r.label, '就緒（編譯量 130%，超過程式總量）', '就緒標籤仍揭露超量');
  const s = b.summary();
  assert.strictEqual(s.progBytes, 20 * MB); assert.strictEqual(s.peakOverRatio, 1.3); assert.strictEqual(s.evicted, 300);
}
{ // 佇列長時間未進展（batch 佇列等客體重入、客體閒置）：標籤明示未進展秒數
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 7, compiled: 100, compileMs: 500 });
  at(6000); const r = b.sample({ jitQueue: 7, compiled: 100, compileMs: 500 });
  assert.strictEqual(r.phase, 'busy');
  assert.strictEqual(r.label, '編譯中 7 · 佇列未進展 6 秒');
}
{ // 同步 JIT 爆發（無佇列）：編譯毫秒增量達門檻才算忙，暖機小量編譯不閃
  const { b, at } = rig();
  at(0); let r = b.sample({ compiled: 0, compileMs: 0 }); assert.strictEqual(r.phase, 'idle', '第一筆只建基準');
  at(250); r = b.sample({ compiled: 30, compileMs: 200 }); assert.strictEqual(r.phase, 'busy'); assert.strictEqual(r.label, '編譯中');
  at(500); b.sample({ compiled: 31, compileMs: 210 });
  at(6600); r = b.tick(); assert.strictEqual(r.phase, 'ready', '閒置滿 6 秒才就緒');
  at(10000); b.tick();
  at(10250); r = b.sample({ compiled: 32, compileMs: 230 }); assert.strictEqual(r.phase, 'idle', '暖機偶爾編一小段不顯示忙');
}
{ // 節流 ≤4Hz：標籤一直變也最多每 250ms emit 一次
  const { b, at } = rig(); let emits = 0;
  for (let t = 0; t <= 2000; t += 50) { at(t); if (b.sample({ jitQueue: 100 - t / 50, compileMs: 0 }).emit) emits++; }
  assert.ok(emits <= 9, '2 秒內 emit ' + emits + ' 次（≤4Hz 應 ≤9）');
  assert.ok(emits >= 5, '有持續更新');
}
{ // fps 階段紀錄：compile（冷啟動）→ warm（暖機）→ recompile（讀檔後再忙），含編譯量/總量
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 20, compiled: 5, compileMs: 100, progBytes: 10485760, scanBytes: 1048576 }); assert.strictEqual(b.logFps(5).phase, 'compile');
  at(1000); b.sample({ jitQueue: 8, compiled: 60, compileMs: 900, progBytes: 10485760, scanBytes: 5242880 }); const e = b.logFps(6);
  assert.strictEqual(e.fps, 6); assert.strictEqual(e.queue, 8); assert.strictEqual(e.compiled, 60); assert.strictEqual(e.ms, 1000);
  assert.strictEqual(e.overRatio, 0.5); assert.strictEqual(e.progBytes, 10485760);
  at(2000); b.sample({ jitQueue: 0, compiled: 80, compileMs: 940, progBytes: 10485760, scanBytes: 5242880 });
  at(8100); b.tick(); assert.strictEqual(b.logFps(20).phase, 'warm');
  at(20000); b.sample({ jitQueue: 4, compiled: 90, compileMs: 1000, progBytes: 10485760, scanBytes: 5242880 }); assert.strictEqual(b.logFps(12).phase, 'recompile');
  assert.strictEqual(b.summary().samples, 4);
}
{ // worker 長時間無回報（客體阻塞等待）：stale 後視為閒置，再走完 6 秒寬限，標籤不卡在忙
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 9, compileMs: 0 });
  at(3000); let r = b.tick(); assert.strictEqual(r.phase, 'busy', 'stale 門檻內維持忙');
  at(4100); r = b.tick(); assert.strictEqual(r.phase, 'busy', 'stale 後先走閒置寬限');
  at(10100); r = b.tick(); assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.label, '就緒');
}
{ // worker_entry 送出分母與有界欄位（主程式＋DLL＋patch 總量、累計編譯量、flush/淘汰/tcache 命中）
  const we = fs.readFileSync(path.join(__dirname, 'worker_entry.js'), 'utf8');
  for (const k of ['progBytes', 'scanBytes', 'wasmBytes', 'liveBlocks', 'flushes', 'evicted', 'tcHits', 'tcMiss', 'tcEntries', 'tcMaxEntries', 'preBytes', 'preRemain', 'preSelected', 'preScanned', 'preCandidate'])
    assert.ok(we.includes(k), 'worker_entry 缺少忙碌欄位 ' + k);
  assert.ok(/add\(msg\.exe\)/.test(we) && /A\.dlls/.test(we) && /shimInj\.files/.test(we), '分母含主程式＋DLL＋patch');
}
{ // worker 端計數：tcache 預編佇列/進度、preload 旗標
  const { createTcache } = require('../tcache_store.js');
  const tc = createTcache({ version: 1, appId: 'game.exe', modPrecompile: true, modPrecompileConcurrency: 1 });
  assert.deepStrictEqual(tc.busyStats(), { preQueue: 0, preActive: 0, preDone: 0, preTotal: 0, preloading: false, preRemain: 0, preRemainBytes: 0, preSelected: 0, preDropped: 0, preScanned: 0, preCandidate: 0, tcEntries: 0, tcBytes: 0, tcPuts: 0, tcRePuts: 0, tcDeduped: 0, tcPreloaded: 0, tcEvicted: 0, preLoadedBytes: 0, preTotalBytes: 512 * 1024 * 1024, preCandidateBytes: 0, programBytes: 0 });   // 已載/總量分母欄位
  const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);   // 空 wasm 模組
  for (let k = 0; k < 3; k++) tc.put('tc1-k' + k, { bytes, escRecs: [], reexec: false, lastUsed: k, app: 'game.exe' });
  tc.precompileMods();
  const bs = tc.busyStats();
  assert.strictEqual(bs.preTotal, 3); assert.ok(bs.preQueue + bs.preActive >= 1, '預編進行中計數');
  assert.strictEqual(tc.stats().modPrecompileQueue, bs.preQueue);
  return tc.preload().then(async () => {
    assert.strictEqual(tc.busyStats().preloading, false);
    for (let k = 0; k < 100 && tc.busyStats().preQueue + tc.busyStats().preActive > 0; k++) await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(tc.busyStats().preDone, 3, '預編完成計數');
    // 掃描期即時計數（v860）：metadata 掃描未完、尚未選入時 busyStats 已有 preScanned
    const wasm8 = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const tc2 = createTcache({ version: 1, appId: 'game.exe', backend: {
      loadMetaEach: async (fn) => { for (let k = 0; k < 5; k++) fn({ key: 'tc1-s' + k, app: 'game.exe', bytes: 8, lastUsed: k }); await new Promise((r) => setTimeout(r, 60)); },
      loadOne: async () => ({ bytes: wasm8, escRecs: [], reexec: false, lastUsed: 1, app: 'game.exe' }),
      counts: async () => ({ entries: 5, metaEntries: 5 }),
    } });
    const p2 = tc2.preload();
    await new Promise((r) => setTimeout(r, 15));
    const bs2 = tc2.busyStats();
    assert.strictEqual(bs2.preloading, true); assert.strictEqual(bs2.preScanned, 5, '掃描期 preScanned 即時計數'); assert.strictEqual(bs2.preSelected, 0);
    await p2;
    assert.strictEqual(tc2.busyStats().preCandidate, 5); assert.strictEqual(tc2.busyStats().preSelected, 5);
    console.log('busy_status：全部通過');
  });
}
