// video-report-tool-shape.test.js — video_report 的 registerOptional 呼叫形狀測試（讀 renderer/src/floating-assistant.js 原始碼）。
// 形狀必須與同類工具一致：registerOptional(名稱, 說明, callback, 參數 schema)，callback 是函式，schema 有 required 的 inputs。
// 方法：把原始碼裡 registerOptional('video_report', … ); 那段整個取出來，用假的 registerOptional 執行，檢查收到的四個參數。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'renderer', 'src', 'floating-assistant.js');
const text = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
const start = text.indexOf("registerOptional('video_report',");
assert.ok(start >= 0, '找不到 registerOptional(\'video_report\', …)');
// 呼叫結束於同一縮排的 ");"
const endMarker = '\n        );\n';
const end = text.indexOf(endMarker, start);
assert.ok(end > start, '找不到 video_report 呼叫的結尾');
const call = text.slice(start, end + endMarker.length);

const got = [];
const registerOptional = function () { got.push(Array.from(arguments)); };
new Function('registerOptional', call.trim().replace(/;?$/, ';'))(registerOptional);

assert.strictEqual(got.length, 1, '應該只註冊一次');
const [name, desc, cb, schema] = got[0];
assert.strictEqual(name, 'video_report');
assert.strictEqual(typeof desc, 'string', '說明必須是字串');
assert.ok(desc.length > 40, '說明太短（使用說明應併在第二個參數）');
assert.strictEqual(typeof cb, 'function', 'callback 必須是函式（不是字串）');
assert.ok(schema && schema.type === 'object', '第四個參數是參數 schema');
assert.ok(Array.isArray(schema.required) && schema.required.indexOf('inputs') >= 0, 'inputs 必填');
assert.ok(schema.properties && schema.properties.inputs && schema.properties.inputs.type === 'array');
// 接線：回傳「已開始」之前必須先同步做 prepare（錯誤直接回傳），轉換才交給 execute 在背景跑
const iPrep = call.indexOf('FaVideoReportFap.prepare(');
const iExec = call.indexOf('FaVideoReportFap.execute(');
const iStarted = call.indexOf('started: true');
assert.ok(iPrep > 0, '工具必須呼叫 FaVideoReportFap.prepare');
assert.ok(iExec > iPrep, 'execute 必須在 prepare 之後');
assert.ok(iStarted > iPrep, '「已開始」的回傳必須在同步檢查之後');
assert.ok(call.indexOf("return JSON.stringify({ ok: false, error: String((e && e.message) || e) })") > iPrep, '檢查失敗要直接回傳錯誤');
console.log('video_report tool shape: 通過（4 個參數，callback 為函式；同步檢查在「已開始」之前）');
