// 靜默執行測試（2026-12-10 使用者要求：備援／pybridge／code template 路徑預設不開 bash 模擬終端機）。
// 用 node 直接跑：node renderer/src/pyfallback/silent.test.js
// 1) 核心：show_terminal 預設 false；只有布林 true 才要求開終端機。
// 2) 靜態：floating-assistant.js 裡 python_fallback 的註冊與 _pyFallbackRun 本體，不得呼叫任何開終端機的函式。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FP = require('./pyfallback_core.js');

let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log('ok   ' + name); }
    catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

// ---- 1. 核心 ----
t('resolveShowTerminal：沒給參數 → false', () => {
    assert.strictEqual(FP.resolveShowTerminal({ need: '計算 1+1' }), false);
    assert.strictEqual(FP.resolveShowTerminal(undefined), false);
});
t('resolveShowTerminal：字串 "true"、數字 1 不算要求（不猜）', () => {
    assert.strictEqual(FP.resolveShowTerminal({ show_terminal: 'true' }), false);
    assert.strictEqual(FP.resolveShowTerminal({ show_terminal: 1 }), false);
});
t('resolveShowTerminal：布林 true 才要求', () => {
    assert.strictEqual(FP.resolveShowTerminal({ show_terminal: true }), true);
    assert.strictEqual(FP.resolveShowTerminal({ show_terminal: false }), false);
});
t('runPlan：預設不開終端機，路徑為對話回顯', () => {
    const p = FP.runPlan({ need: '畫長條圖' });
    assert.strictEqual(p.opensTerminal, false); assert.strictEqual(p.showTerminal, false); assert.strictEqual(p.path, 'chat_echo');
});
t('runPlan：show_terminal=true 才 opensTerminal=true（同一 runner，只多顯示）', () => {
    const p = FP.runPlan({ show_terminal: true });
    assert.strictEqual(p.showTerminal, true); assert.strictEqual(p.opensTerminal, true);
});

// ---- 2. 靜態：FA 原始碼 ----
const FA = path.join(__dirname, '..', 'floating-assistant.js');
const src = fs.readFileSync(FA, 'utf8');

function sliceBetween(text, startMarker, endMarker) {
    const a = text.indexOf(startMarker);
    if (a < 0) throw new Error('找不到起點：' + startMarker);
    const b = text.indexOf(endMarker, a + startMarker.length);
    if (b < 0) throw new Error('找不到終點：' + endMarker);
    return text.slice(a, b);
}
// python_fallback 的註冊區塊：從註冊名稱到下一個 registerOptional('python_execute'
const toolBlock = sliceBetween(src, "registerOptional('python_fallback',", "registerOptional('python_execute',");
// _pyFallbackRun 方法本體：到下一個 _pyBridgeEnabled 方法
const methodBlock = sliceBetween(src, '    async _pyFallbackRun(a) {', '    _pyFallbackEcho(text) {');
const showBlock = sliceBetween(src, '    async _pyFallbackTerminalRun(', '    _pyBridgeEnabled() {');

const TERMINAL_CALLS = ['_createTerminalForAI', '_runTerminalCommand', '_ensureBashWasmLoaded', '_resolveTerminalSession', '_getMountedTerminalSessions', '_ensureTerminalFsStore', "registerOptional('terminal_create'"];

t('靜態：python_fallback 註冊區塊不呼叫任何終端機函式', () => {
    for (const k of TERMINAL_CALLS) assert.ok(toolBlock.indexOf(k) < 0, '註冊區塊含 ' + k);
});
t('靜態：_pyFallbackRun 本體不呼叫任何終端機函式', () => {
    for (const k of TERMINAL_CALLS) assert.ok(methodBlock.indexOf(k) < 0, '方法本體含 ' + k);
});
t('靜態：_pyFallbackRun 走 _runPyodideIsolated（Worker，無終端機）', () => {
    assert.ok(methodBlock.indexOf('this._runPyodideIsolated(') >= 0);
});
t('靜態：show_terminal 在工具 schema 中；未給時 resolveShowTerminal 視為 false', () => {
    assert.ok(toolBlock.indexOf('show_terminal: { type: \'boolean\'') >= 0);
    assert.ok(methodBlock.indexOf('FaPyFallback.resolveShowTerminal(a)') >= 0);
});

t('靜態：只有 _pyFallbackTerminalRun（show_terminal=true 才會走）碰終端機；回顯路徑不碰', () => {
    assert.ok(showBlock.indexOf('_createTerminalForAI') >= 0);
    const echoBlock = sliceBetween(src, '    _pyFallbackEcho(text) {', '    async _pyFallbackTerminalRun(');
    for (const k of TERMINAL_CALLS) assert.ok(echoBlock.indexOf(k) < 0, '回顯路徑含 ' + k);
    assert.ok(/if \(typeof o\.sink === "function"\)/.test(fs.readFileSync(path.join(__dirname, 'pyfallback_core.js'), 'utf8')), 'runTemplate 在有 sink 時才顯示');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
