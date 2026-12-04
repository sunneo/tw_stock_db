// node renderer/src/chat/fallback_domain.test.js
'use strict';
const assert = require('assert');
const F = require('./fallback_domain.js');

let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

const domains = {
  general: { enabled: true, _virtual: true },
  coding: { enabled: true, label: '程式設計' },
  desktop_ops: { enabled: true, label: '本機檔案' },
  off_dom: { enabled: false, label: '停用的領域' },
};

it('有預設領域：沒配到時走預設領域（不走最簡領域）', () => {
  const r = F.pickFallbackDomainKey({ domains, preference: 'coding' });
  assert.deepStrictEqual(r, { key: 'coding', why: 'preference' });
});

it('沒設預設領域：沒配到時走最簡領域 general', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: '' }), { key: 'general', why: 'minimal' });
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains }), { key: 'general', why: 'minimal' });
});

it('預設領域已不存在：視同沒設定，退回最簡領域', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'gone' }), { key: 'general', why: 'preference-missing' });
});

it('預設領域被停用：退回最簡領域', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'off_dom' }), { key: 'general', why: 'preference-missing' });
});

it('預設領域已在這次委派被排除：退回最簡領域（避免重複委派同一個）', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'coding', exclude: ['coding'] }), { key: 'general', why: 'preference-missing' });
});

it('最簡領域也被排除或不存在：沒有退路（呼叫端維持原本行為）', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: '', exclude: ['general'] }), { key: null, why: 'none' });
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains: { coding: domains.coding }, preference: '' }), { key: null, why: 'none' });
});

it('空白的預設值視同沒設定', () => {
  assert.strictEqual(F.pickFallbackDomainKey({ domains, preference: '   ' }).key, 'general');
});

it('路由沒配到（失敗、空陣列、缺欄位）才算要退路；配到了不算', () => {
  assert.strictEqual(F.needsFallback({ ok: true, domains: [] }), true);
  assert.strictEqual(F.needsFallback({ ok: false, error: 'x' }), true);
  assert.strictEqual(F.needsFallback({ ok: true }), true);
  assert.strictEqual(F.needsFallback(null), true);
  assert.strictEqual(F.needsFallback({ ok: true, domains: ['coding'] }), false);
});

it('最簡領域的鍵是 general', () => {
  assert.strictEqual(F.MINIMAL, 'general');
});

console.log('ALL ' + n + ' PASS');
