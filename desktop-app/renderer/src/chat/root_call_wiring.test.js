// node renderer/src/chat/root_call_wiring.test.js
// 接線檢查：原生與文字模式的根層級工具執行都要先過 _rootCallAction（規則本身的測試在 fallback_domain.test.js）。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');
let n = 0;
const it = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

it('原生工具迴圈先過 rootCallAction', () => {
  const i = src.indexOf('const rootAct = this._rootCallAction(fnName);');
  const j = src.indexOf('const toolDefinition = this._getToolDefinition(fnName);', i);
  assert.ok(i > 0 && j > i, '原生路徑的攔截應在取得工具定義之前');
});

it('文字模式工具迴圈先過 rootCallAction', () => {
  const i = src.indexOf('const txtAct = this._rootCallAction(task.fnName);');
  const j = src.indexOf('const toolDefinition = this._getToolDefinition(task.fnName);', i);
  assert.ok(i > 0 && j > i, '文字路徑的攔截應在取得工具定義之前');
});

it('兩條路徑都用同一個 _rootCallRedirect 執行改道', () => {
  assert.strictEqual((src.match(/this\._rootCallRedirect\(/g) || []).length, 2, '原生與文字兩處呼叫');
});

it('路由門檻改用 route_deadline 的訊息，不再寫死「路由逾時」', () => {
  assert.ok(!src.includes("error: '路由逾時'"), '舊的寫死訊息應已移除');
  assert.ok(src.includes('RD.timeoutMessage(ROUTE_DEADLINE_MS)'));
});

it('路由器請求關掉推理（enable_thinking: false），否則推理會把 max_tokens 用完', () => {
  assert.ok(src.includes('chat_template_kwargs: { enable_thinking: false }'));
});

it('路由器解析失敗不整輪重問（舊的 jsonRetryUsed 重問已移除）', () => {
  assert.ok(!src.includes('let jsonRetryUsed') && !src.includes('jsonRetryUsed = true'));
});

it('路由門檻是設定 routerDeadlineMs，預設 12000', () => {
  assert.ok(src.includes('routerDeadlineMs: 12000'));
  assert.ok(src.includes('Number(this.advancedSettings.routerDeadlineMs) || 12000'));
});

it('字詞比對失敗時的領域線索有接上（domainsByCue）', () => {
  assert.ok(src.includes('domainsByCue(t, index.domains, 2)'));
});

it('根層級工具框不受「顯示內部過程」開關影響而不畫（開關只傳進框裡決定細節）', () => {
  assert.ok(src.includes('build: (el) => this._renderToolRunFrame(msgs, el, isLive, palette, showTrace)'));
  assert.ok(src.includes("(showTrace ? '+' : '-')"), '開關切換要改 sig，不然快取會留舊框');
});

it('fap_find_file 列全部（query 留空或 *）改回樹狀摘要，不回大筆清單', () => {
  assert.ok(src.includes('if (FaFapOverview.isMatchAll(parsed.query)) {'));
  assert.ok(src.includes('const tree = await this._fapListFiles(ref, { depth: 2'));
});

it('根層級不直接跑工具：路由配到領域也走委派（rootCallAction 回 delegate，不再 run）', () => {
  const F = require('./fallback_domain.js');
  assert.strictEqual(F.rootCallAction({ fnName: 'fap_find_file', routeHasDomain: true, hasFallback: true, turnFallback: null }), 'delegate');
});

it('精簡領域 lean 是退路：每回合同步、不進路由候選、帶基本讀取工具', () => {
  assert.ok(src.includes('this._syncLeanDomain();'));
  assert.ok(src.includes("this.domains.lean = {"));
  assert.ok(src.includes("toolNames: ['list_file_access_points', 'fap_read_file', 'fap_list_files', 'fap_find_file', 'fs_read_file'"));
  assert.ok(src.includes('_virtual: true, _lean: true'));
});

it('配到領域的委派目標：_routedDomainFor 優先挑能用這個工具的領域', () => {
  assert.ok(src.includes('_routedDomainFor(fnName) {'));
  assert.ok(src.includes("const fb = routedKey ? { key: routedKey, why: 'routed' }"));
});

it('委派的那一則呼叫與結果標記 _domainFolded：根層級不畫、不匯出', () => {
  assert.ok(src.includes('if (msg._domainFolded) return;'));
  assert.ok(src.includes('!(m && m._domainFolded)'));
  assert.ok(src.includes('this._foldRootMsg(roundMsg, false);'));
});

console.log('ALL ' + n + ' PASS');
