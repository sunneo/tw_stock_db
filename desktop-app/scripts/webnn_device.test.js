// node scripts/webnn_device.test.js
'use strict';
const assert = require('assert');
const D = require('../renderer/src/offline/webnn_device.js');

let n = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { n++; console.log('ok  ' + name); }, (e) => { console.error('FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; }); }

(async () => {
  await ok('預設值是 off', () => { assert.strictEqual(D.DEFAULT_CHOICE, 'off'); assert.strictEqual(D.choiceFromSettings({}), 'off'); assert.strictEqual(D.choiceFromSettings(null), 'off'); });
  await ok('不認得的值 → off', () => { assert.strictEqual(D.normalizeChoice('tpu'), 'off'); assert.strictEqual(D.normalizeChoice(undefined), 'off'); assert.strictEqual(D.normalizeChoice(42), 'off'); });
  await ok('大小寫與空白容錯', () => { assert.strictEqual(D.normalizeChoice(' NPU '), 'npu'); assert.strictEqual(D.choiceFromSettings({ webnnInfer: 'Gpu' }), 'gpu'); });
  await ok('transformers.js device 字串', () => {
    assert.strictEqual(D.transformersDevice('off'), null);
    assert.strictEqual(D.transformersDevice('npu'), 'webnn-npu');
    assert.strictEqual(D.transformersDevice('gpu'), 'webnn-gpu');
    assert.strictEqual(D.transformersDevice('cpu'), 'webnn-cpu');
  });
  await ok('ORT execution providers：off 與原本完全相同', () => {
    assert.deepStrictEqual(D.ortExecutionProviders('off', 'wasm'), ['wasm']);
    assert.deepStrictEqual(D.ortExecutionProviders('off', 'webgpu'), ['webgpu']);
    assert.deepStrictEqual(D.ortExecutionProviders(undefined, undefined), ['wasm']);
  });
  await ok('ORT execution providers：webnn 在前，原路徑當後備', () => {
    assert.deepStrictEqual(D.ortExecutionProviders('npu', 'wasm'), [{ name: 'webnn', deviceType: 'npu' }, 'wasm']);
    assert.deepStrictEqual(D.ortExecutionProviders('cpu', 'webgpu'), [{ name: 'webnn', deviceType: 'cpu' }, 'webgpu']);
  });
  await ok('webnnAvailable', () => {
    assert.strictEqual(D.webnnAvailable(undefined), false);
    assert.strictEqual(D.webnnAvailable({}), false);
    assert.strictEqual(D.webnnAvailable({ ml: null }), false);
    assert.strictEqual(D.webnnAvailable({ ml: {} }), false);
    assert.strictEqual(D.webnnAvailable({ ml: { createContext() {} } }), true);
  });
  await ok('tryWithFallback：off 不呼叫 webnn', async () => {
    let w = 0, f = 0;
    const r = await D.tryWithFallback(async () => { w++; return 'W'; }, async () => { f++; return 'F'; }, { choice: 'off' });
    assert.deepStrictEqual([r.value, r.device, r.reason], ['F', 'fallback', null]);
    assert.deepStrictEqual([w, f], [0, 1]);
  });
  await ok('tryWithFallback：webnn 成功', async () => {
    let got = null;
    const r = await D.tryWithFallback(async (c) => { got = c; return 'W'; }, async () => 'F', { choice: 'npu', available: true });
    assert.deepStrictEqual([r.value, r.device, r.reason, got], ['W', 'webnn', null, 'npu']);
  });
  await ok('tryWithFallback：navigator.ml 不存在 → 退回並給原因', async () => {
    const reasons = [];
    const r = await D.tryWithFallback(async () => 'W', async () => 'F', { choice: 'gpu', available: false, onFallback: (x) => reasons.push(x) });
    assert.strictEqual(r.value, 'F'); assert.strictEqual(r.device, 'fallback');
    assert.strictEqual(reasons.length, 1); assert.ok(reasons[0].indexOf('不可用') >= 0 && reasons[0].indexOf('\n') < 0);
  });
  await ok('tryWithFallback：webnn 丟例外（如算子不支援）→ 退回，原因一行且不超過上限', async () => {
    const reasons = [];
    const long = 'Unsupported operator ' + 'X'.repeat(400) + '\nsecond line';
    const r = await D.tryWithFallback(async () => { throw new Error(long); }, async () => 'F', { choice: 'npu', available: true, onFallback: (x) => reasons.push(x) });
    assert.strictEqual(r.value, 'F'); assert.strictEqual(r.device, 'fallback');
    assert.strictEqual(reasons.length, 1); assert.ok(r.reason.indexOf('\n') < 0); assert.ok(r.reason.length <= 'WebNN(npu)失敗，改用原路徑：'.length + 161);
    assert.ok(r.reason.indexOf('Unsupported operator') >= 0);
  });
  await ok('tryWithFallback：fallback 也丟例外 → 讓錯誤往外（不吞掉）', async () => {
    await assert.rejects(D.tryWithFallback(async () => { throw new Error('a'); }, async () => { throw new Error('b'); }, { choice: 'cpu', available: true }), /b/);
  });
  console.log('webnn_device: ' + n + ' 項通過');
})();
