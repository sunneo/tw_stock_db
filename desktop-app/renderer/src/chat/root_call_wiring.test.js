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

console.log('ALL ' + n + ' PASS');
