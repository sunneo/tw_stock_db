// node renderer/src/chat/fallback_domain.test.js
'use strict';
const assert = require('assert');
const F = require('./fallback_domain.js');

let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

const domains = {
  lean: { enabled: true, _virtual: true },
  general: { enabled: true, _virtual: true },
  coding: { enabled: true, label: '程式設計' },
  desktop_ops: { enabled: true, label: '本機檔案' },
  off_dom: { enabled: false, label: '停用的領域' },
};

it('有預設領域：沒配到時走預設領域（不走精簡領域）', () => {
  const r = F.pickFallbackDomainKey({ domains, preference: 'coding' });
  assert.deepStrictEqual(r, { key: 'coding', why: 'preference' });
});

it('沒設預設領域：沒配到時走精簡領域 lean', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: '' }), { key: 'lean', why: 'minimal' });
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains }), { key: 'lean', why: 'minimal' });
});

it('預設領域已不存在：視同沒設定，退回精簡領域', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'gone' }), { key: 'lean', why: 'preference-missing' });
});

it('預設領域被停用：退回精簡領域', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'off_dom' }), { key: 'lean', why: 'preference-missing' });
});

it('預設領域已在這次委派被排除：退回精簡領域（避免重複委派同一個）', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: 'coding', exclude: ['coding'] }), { key: 'lean', why: 'preference-missing' });
});

it('精簡領域也被排除或不存在：沒有退路（呼叫端維持原本行為）', () => {
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains, preference: '', exclude: ['lean'] }), { key: null, why: 'none' });
  assert.deepStrictEqual(F.pickFallbackDomainKey({ domains: { coding: domains.coding }, preference: '' }), { key: null, why: 'none' });
});

it('general 保持原用途，不是退路（退路鍵是 lean）', () => {
  assert.strictEqual(F.MINIMAL, 'lean');
  assert.notStrictEqual(F.pickFallbackDomainKey({ domains: { general: domains.general }, preference: '' }).key, 'general');
});

it('空白的預設值視同沒設定', () => {
  assert.strictEqual(F.pickFallbackDomainKey({ domains, preference: '   ' }).key, 'lean');
});

it('路由沒配到（失敗、空陣列、缺欄位）才算要退路；配到了不算', () => {
  assert.strictEqual(F.needsFallback({ ok: true, domains: [] }), true);
  assert.strictEqual(F.needsFallback({ ok: false, error: 'x' }), true);
  assert.strictEqual(F.needsFallback({ ok: true }), true);
  assert.strictEqual(F.needsFallback(null), true);
  assert.strictEqual(F.needsFallback({ ok: true, domains: ['coding'] }), false);
});

it('根層級工具呼叫：路由配到領域 → 委派給配到的領域（不再直接執行）', () => {
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_find_file', routeHasDomain: true, hasFallback: true, turnFallback: null }), 'delegate');
});

it('根層級工具呼叫：沒配到、有預設或精簡領域 → 委派退路', () => {
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_find_file', routeHasDomain: false, hasFallback: true, turnFallback: null }), 'delegate');
});

it('根層級工具呼叫：申請與委派類不攔', () => {
  for (const n of ['delegate_to_subagent', 'request_additional_tools', 'get_tool_details']) {
    assert.strictEqual(F.rootCallAction({ fnName: n, routeHasDomain: true, hasFallback: true, turnFallback: null }), 'run', n);
    assert.strictEqual(F.rootCallAction({ fnName: n, routeHasDomain: false, hasFallback: true, turnFallback: null }), 'run', n);
  }
});

it('根層級工具呼叫：這回合委派成功後，不再直接用工具（blocked），配到或沒配到都一樣', () => {
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_read_file', routeHasDomain: true, hasFallback: true, turnFallback: { ok: true } }), 'blocked');
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_read_file', routeHasDomain: false, hasFallback: true, turnFallback: { ok: true } }), 'blocked');
});

it('根層級工具呼叫：委派試過但失敗 → 根層級直接執行（安全網），不重複委派', () => {
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_read_file', routeHasDomain: true, hasFallback: true, turnFallback: { ok: false } }), 'run');
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_read_file', routeHasDomain: false, hasFallback: true, turnFallback: { ok: false } }), 'run');
});

it('根層級工具呼叫：沒有任何退路 → 照舊', () => {
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_find_file', routeHasDomain: false, hasFallback: false, turnFallback: null }), 'run');
});

console.log('ALL ' + n + ' PASS');
