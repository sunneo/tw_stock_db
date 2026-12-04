// node renderer/src/chat/route_deadline.test.js
'use strict';
const assert = require('assert');
const D = require('./route_deadline.js');
let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

it('門檻訊息寫清楚是路由器沒回應，不再寫「路由逾時」', () => {
  const m = D.timeoutMessage(12000);
  assert.ok(m.includes('路由器 12 秒內沒有回應'), m);
  assert.ok(!m.includes('路由逾時'), m);
  assert.ok(m.includes('字詞比對'), m);
});

it('門檻秒數跟著參數變', () => {
  assert.ok(D.timeoutMessage(30000).includes('30 秒'));
});

it('晚回的解析失敗要記下真正原因', () => {
  const l = D.lateResultLog({ ok: false, error: '無法解析路由子任務的回應: Tokenizer 無法修復 JSON' });
  assert.ok(l.includes('無法解析路由子任務的回應'), l);
  assert.ok(l.includes('已改用字詞比對'), l);
});

it('晚回有結果時也只記錄、不採用', () => {
  const l = D.lateResultLog({ ok: true, parsed: { domains: ['coding'] } });
  assert.ok(l.includes('沒有採用'), l);
});

it('沒有結果也不會丟例外', () => {
  assert.ok(D.lateResultLog(undefined).includes('沒有結果'));
  assert.ok(D.lateResultLog(null).length > 0);
});

console.log('ALL ' + n + ' PASS');
