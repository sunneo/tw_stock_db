'use strict';
const assert = require('assert');
const { createSpinState, observeSpin } = require('./coop_spin.js');
let n = 0;
const test = (name, f) => { f(); n++; };

// 有 PCM 產出：永不 park
{
  const st = createSpinState();
  for (let i = 0; i < 20; i++) assert.deepStrictEqual(observeSpin(st, { sliceMs: 6, pcmDelta: 4096 }), { spin: false, parkMs: 0 });
  assert.strictEqual(st.parks, 0);
}
// 無產出但未達門檻（累計 <30ms）：不 park
{
  const st = createSpinState();
  for (let i = 0; i < 4; i++) assert.strictEqual(observeSpin(st, { sliceMs: 6, pcmDelta: 0 }).spin, false);
}
// 達門檻：park 4ms，之後重新累計、升級翻倍、上限 16ms
{
  const st = createSpinState();
  const parks = [];
  for (let round = 0; round < 5; round++) {
    let r = { spin: false };
    for (let i = 0; i < 10 && !r.spin; i++) r = observeSpin(st, { sliceMs: 6, pcmDelta: 0 });
    assert.strictEqual(r.spin, true, 'round ' + round);
    parks.push(r.parkMs);
  }
  assert.deepStrictEqual(parks, [4, 8, 16, 16, 16]);
  assert.strictEqual(st.parks, 5);
  assert.strictEqual(st.parkedMs, 60);
}
// 單一長 slice 不誤判（minSlices）
{
  const st = createSpinState();
  assert.strictEqual(observeSpin(st, { sliceMs: 100, pcmDelta: 0 }).spin, false);
}
// PCM 進展重置等級：下次判定回到 4ms
{
  const st = createSpinState();
  for (let i = 0; i < 5; i++) observeSpin(st, { sliceMs: 6, pcmDelta: 0 });
  assert.strictEqual(st.level, 1);
  observeSpin(st, { sliceMs: 3, pcmDelta: 8192 });
  assert.strictEqual(st.level, 0);
  let r;
  for (let i = 0; i < 5; i++) r = observeSpin(st, { sliceMs: 6, pcmDelta: 0 });
  assert.deepStrictEqual(r, { spin: true, parkMs: 4 });
}
// 壞輸入視為 0，不丟例外
{
  const st = createSpinState();
  assert.deepStrictEqual(observeSpin(st, {}), { spin: false, parkMs: 0 });
  assert.deepStrictEqual(observeSpin(st, { sliceMs: -5, pcmDelta: NaN }), { spin: false, parkMs: 0 });
}
// 自訂門檻
{
  const st = createSpinState();
  const o = { thresholdMs: 10, minSlices: 2, baseParkMs: 2, maxParkMs: 5 };
  assert.strictEqual(observeSpin(st, { sliceMs: 6, pcmDelta: 0 }, o).spin, false);
  assert.deepStrictEqual(observeSpin(st, { sliceMs: 6, pcmDelta: 0 }, o), { spin: true, parkMs: 2 });
}
console.log('coop_spin.test.js OK', n + 7);
