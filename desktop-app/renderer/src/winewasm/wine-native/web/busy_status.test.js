'use strict';
// Wine 編譯/轉換忙碌狀態（floating-assistant.js 的 _wineBusyStatus）：忙→閒置寬限→就緒→消失、
// 佇列/預編進度標籤、更新節流 ≤4Hz、fps 階段紀錄（冷啟動編譯期 vs 暖機）。
// 另外驗 worker 端計數來源：tcache_store.busyStats 與 mod_warm.pending。
const assert = require('assert'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const i = src.indexOf('    _wineBusyStatus(o = {}) {'); assert(i > 0, '找不到 _wineBusyStatus');
const make = new Function('return ({' + src.slice(i, src.indexOf('\n    }\n', i) + 6) + '})._wineBusyStatus;')();
function rig(o) { let t = 0; const b = make(Object.assign({ now: () => t }, o)); return { b, at: (ms) => { t = ms; } }; }

{ // 忙→就緒→消失：閒置寬限內不閃爍，就緒停留後標籤清空
  const { b, at } = rig();
  at(0); let r = b.sample({ jitQueue: 12, compiled: 10, compileMs: 100 });
  assert.strictEqual(r.phase, 'busy'); assert.strictEqual(r.label, '編譯中 12'); assert.strictEqual(r.emit, true); assert.strictEqual(r.transition, 'busy');
  at(1000); r = b.sample({ jitQueue: 0, compiled: 40, compileMs: 130 });   // 編譯增量 30ms < 門檻、佇列空：開始寬限
  assert.strictEqual(r.phase, 'busy', '寬限內仍顯示忙');
  at(1500); r = b.tick(); assert.strictEqual(r.phase, 'busy', '寬限 750ms 未滿');
  at(1800); r = b.tick();
  assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.label, '就緒'); assert.strictEqual(r.transition, 'ready'); assert.ok(r.busyMs >= 1800);
  at(4700); r = b.tick(); assert.strictEqual(r.phase, 'ready', '就緒停留 3 秒');
  at(4900); r = b.tick(); assert.strictEqual(r.phase, 'idle'); assert.strictEqual(r.label, ''); assert.strictEqual(r.transition, 'idle');
  const s = b.summary(); assert.strictEqual(s.everBusy, true); assert.strictEqual(s.firstReadyMs, 1800); assert.strictEqual(s.peakQueue, 12);
}
{ // 寬限內又忙：不轉就緒（批次之間不閃爍）
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 5, compileMs: 0 });
  at(500); b.sample({ jitQueue: 0, compileMs: 10 });
  at(900); let r = b.sample({ jitQueue: 3, compileMs: 20 }); assert.strictEqual(r.phase, 'busy');
  at(1000); b.sample({ jitQueue: 0, compileMs: 25 });
  at(1700); r = b.tick(); assert.strictEqual(r.phase, 'busy', '寬限從最後一次閒置起算');
  at(1800); r = b.tick(); assert.strictEqual(r.phase, 'ready');
}
{ // 標籤組合：預編進度 + JIT 佇列 + 轉換中 + 載入快取
  const { b, at } = rig();
  at(0); let r = b.sample({ preloading: true, compileMs: 0 }); assert.strictEqual(r.label, '載入快取中');
  at(300); r = b.sample({ preQueue: 680, preActive: 8, preDone: 120, preTotal: 808, jitQueue: 12, warmPending: 3, compileMs: 0 });
  assert.strictEqual(r.label, '預編 120/808 · 編譯中 12 · 轉換中 3'); assert.strictEqual(r.queue, 703);
}
{ // 同步 JIT 爆發（無佇列）：編譯毫秒增量達門檻才算忙，暖機小量編譯不閃
  const { b, at } = rig();
  at(0); let r = b.sample({ compiled: 0, compileMs: 0 }); assert.strictEqual(r.phase, 'idle', '第一筆只建基準');
  at(250); r = b.sample({ compiled: 30, compileMs: 200 }); assert.strictEqual(r.phase, 'busy'); assert.strictEqual(r.label, '編譯中');
  at(500); b.sample({ compiled: 31, compileMs: 210 });
  at(1300); r = b.tick(); assert.strictEqual(r.phase, 'ready');
  at(5000); b.tick();
  at(5250); r = b.sample({ compiled: 32, compileMs: 230 }); assert.strictEqual(r.phase, 'idle', '暖機偶爾編一小段不顯示忙');
}
{ // 節流 ≤4Hz：標籤一直變也最多每 250ms emit 一次
  const { b, at } = rig(); let emits = 0;
  for (let t = 0; t <= 2000; t += 50) { at(t); if (b.sample({ jitQueue: 100 - t / 50, compileMs: 0 }).emit) emits++; }
  assert.ok(emits <= 9, '2 秒內 emit ' + emits + ' 次（≤4Hz 應 ≤9）');
  assert.ok(emits >= 5, '有持續更新');
}
{ // fps 階段紀錄：compile（冷啟動）→ warm（暖機）→ recompile（讀檔後再忙）
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 20, compiled: 5, compileMs: 100 }); assert.strictEqual(b.logFps(5).phase, 'compile');
  at(1000); b.sample({ jitQueue: 8, compiled: 60, compileMs: 900 }); const e = b.logFps(6);
  assert.strictEqual(e.fps, 6); assert.strictEqual(e.queue, 8); assert.strictEqual(e.compiled, 60); assert.strictEqual(e.ms, 1000);
  at(2000); b.sample({ jitQueue: 0, compiled: 80, compileMs: 940 });
  at(2800); b.tick(); assert.strictEqual(b.logFps(20).phase, 'warm');
  at(10000); b.sample({ jitQueue: 4, compiled: 90, compileMs: 1000 }); assert.strictEqual(b.logFps(12).phase, 'recompile');
  assert.strictEqual(b.summary().samples, 4);
}
{ // worker 長時間無回報（客體阻塞等待）：stale 後視為閒置，標籤不卡在忙
  const { b, at } = rig();
  at(0); b.sample({ jitQueue: 9, compileMs: 0 });
  at(3000); let r = b.tick(); assert.strictEqual(r.phase, 'busy', 'stale 門檻內維持忙');
  at(4100); r = b.tick(); assert.strictEqual(r.phase, 'busy', 'stale 後先走閒置寬限');
  at(4900); r = b.tick(); assert.strictEqual(r.phase, 'ready'); assert.strictEqual(r.label, '就緒');
}
{ // worker 端計數：tcache 預編佇列/進度、preload 旗標
  const { createTcache } = require('../tcache_store.js');
  const tc = createTcache({ version: 1, appId: 'game.exe', modPrecompile: true, modPrecompileConcurrency: 1 });
  assert.deepStrictEqual(tc.busyStats(), { preQueue: 0, preActive: 0, preDone: 0, preTotal: 0, preloading: false });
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
    console.log('busy_status：全部通過');
  });
}
