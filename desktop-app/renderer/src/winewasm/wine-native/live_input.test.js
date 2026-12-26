'use strict';
/* node live_input.test.js：即時輸入裡連續的滑鼠移動要合併，按鍵、點擊、關閉視窗不能排在幾百筆移動後面；順序與最後位置不變。腳本輸入（測試用）逐筆照送。 */
const assert = require('assert'), fs = require('fs'), src = fs.readFileSync(__dirname + '/wsrv_host.js', 'utf8').replace(/\r\n/g, '\n');
const body = src.slice(src.indexOf('  setInput(events)'), src.indexOf('  call(reqCode, reqBytes, varBytes = null)'));
const C = new Function('SEND_MESSAGE_REQ', 'SEND_HARDWARE_MESSAGE_REQ', 'postMessageRequest', 'hwInputRequest', 'return class {\n' + body + '}')(1, 2, (e) => e, (e) => e);
const run = (live, evs) => { const h = new C(), got = []; h.live = live; h.setInput(evs); h.call = (code, e) => { got.push(e.t + (e.x === undefined ? '' : e.x)); return { status: 0 }; }; while (h.feedInput()); return got; };
const many = Array.from({ length: 500 }, (_, i) => ({ t: 'move', x: i, y: 0 }));
assert.deepStrictEqual(run({}, [...many, { t: 'post' }]), ['move499', 'post']);
assert.deepStrictEqual(run({}, [...many.slice(0, 3), { t: 'ldown' }, ...many.slice(3, 9), { t: 'lup' }, { t: 'key' }, many[9]]), ['move2', 'ldown', 'move8', 'lup', 'key', 'move9']);
assert.strictEqual(run(undefined, many).length, 500);
// 不必等客體來取訊息：一次全部送完；腳本輸入不受影響
{ const h = new C(), got = []; h.setInput([many[0], many[1], { t: 'ldown' }, { t: 'post' }]); h.call = (c, e) => { got.push(e.t); return { status: 0 }; };
  assert.strictEqual(h.feedLive(), 0); assert.strictEqual(got.length, 0); h.live = {}; assert.strictEqual(h.feedLive(), 3); assert.deepStrictEqual(got, ['move', 'ldown', 'post']); assert(!h.inputPending()); }
console.log('live_input ok');
