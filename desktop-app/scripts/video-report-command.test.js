// video-report-command.test.js — /media-transcribe-videos 的接線測試（靜態）：
// 登錄在來源模組、處理函式存在、呼叫的是 video_report 工具、清冊有列、說明寫到用法。
// 執行：node scripts/video-report-command.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'renderer/src/floating-assistant.js'), 'utf8');
const catalog = fs.readFileSync(path.join(root, 'features/ai-features.yaml'), 'utf8');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  通過：' + name); }

test('斜線指令已登錄（來源模組）', function () {
  const m = src.match(/this\.register_slash_command\(\s*'\/media-transcribe-videos'[\s\S]*?\(argsText\) => this\._handleMediaTranscribeVideosCommand\(argsText\)\s*\);/);
  assert.ok(m, '找不到 register_slash_command(\'/media-transcribe-videos\', …)');
});

test('登錄的說明寫明格式判讀、單檔／多檔／資料夾／存取點、續跑、輸出位置', function () {
  const m = src.match(/'\/media-transcribe-videos', '[^']*',\s*'([^']*)'/);
  assert.ok(m, '找不到說明文字');
  const desc = m[1];
  ['格式', '存取點', '資料夾', '續跑', '逐字稿投影片報告'].forEach((w) => assert.ok(desc.indexOf(w) >= 0, '說明缺「' + w + '」'));
  assert.ok(desc.indexOf('pptx') >= 0 && desc.indexOf('docx') >= 0 && desc.indexOf('pdf') >= 0, '說明缺格式名稱');
});

test('處理函式存在，且呼叫 video_report 工具（同一條流程）', function () {
  const start = src.indexOf('async _handleMediaTranscribeVideosCommand(');
  assert.ok(start > 0, '找不到處理函式');
  const body = src.slice(start, start + 4000);
  assert.ok(body.indexOf('this.tools.video_report') >= 0, '處理函式沒有呼叫 video_report 工具');
  assert.ok(body.indexOf('parseNatural') >= 0, '處理函式沒有用共用的自然語言解析');
  assert.ok(body.indexOf('requestUserForm') >= 0, '沒有參數時沒有跳選擇卡片');
});

test('清冊（ai-features.yaml）列了這個斜線指令與 video_report 工具', function () {
  assert.ok(catalog.indexOf('id: media-transcribe-videos') >= 0);
  assert.ok(/slash:\s*\[\s*"\/media-transcribe-videos"\s*\]/.test(catalog), '清冊的 slash 欄位沒有 /media-transcribe-videos');
  assert.ok(/tools:\s*\[\s*video_report\s*\]/.test(catalog), '清冊的 tools 欄位沒有 video_report');
});

test('輸出位置：說明寫到對話／資料夾／卡片，工具參數有 chat 與 output', function () {
  const m = src.match(/'\/media-transcribe-videos', '[^']*',\s*'([^']*)'/);
  ['放到對話', '輸出到', '取消'].forEach((w) => assert.ok(m[1].indexOf(w) >= 0, '說明缺「' + w + '」'));
  const toolStart = src.indexOf("registerOptional('video_report',");
  const toolEnd = src.indexOf("registerOptional('images_to_pdf',");
  assert.ok(toolStart > 0 && toolEnd > toolStart, '找不到 video_report 工具區塊');
  const tool = src.slice(toolStart, toolEnd);
  assert.ok(/chat:\s*\{\s*type:\s*'boolean'/.test(tool), '工具參數缺 chat');
  assert.ok(tool.indexOf('this._videoReportChooseOutput(') >= 0, '工具沒有走共用的輸出位置判讀／卡片');
  assert.ok(tool.indexOf('已取消：沒有選輸出位置') >= 0, '取消時沒有整個不執行的回傳');
  assert.ok(tool.indexOf('decideOutput') >= 0, '工具沒有用純函式判讀');
});

test('卡片：選資料夾時預填輸入資料夾的逐字稿投影片報告，並列出存取點', function () {
  const start = src.indexOf('async _videoReportAskFolder(');
  assert.ok(start > 0);
  const body = src.slice(start, start + 800);
  assert.ok(body.indexOf('defaultOutFor') >= 0 && body.indexOf("'存取點：'") >= 0 && body.indexOf("'取消'") >= 0);
});

test('假完成修正：結束訊息一律由 buildRunResult 產生，舊的「完成（輸出到…）」字串已移除', function () {
  const toolStart = src.indexOf("registerOptional('video_report',");
  const toolEnd = src.indexOf("registerOptional('images_to_pdf',");
  const tool = src.slice(toolStart, toolEnd);
  assert.ok(tool.indexOf('buildRunResult') >= 0, '工具結束訊息沒有用 buildRunResult');
  assert.ok(tool.indexOf("'🎬 影片報告完成（輸出到 '") < 0, '舊的假完成字串還在');
  assert.ok(tool.indexOf('todo === 0') >= 0, '全部已跳過時沒有明講（仍可能印完成）');
  assert.ok(tool.indexOf("'no-videos' : 'error'") >= 0, '0 支影片沒有獨立狀態');
});

test('網頁版：指令與工具一開始就用固定說明結束（不走完流程）', function () {
  const cmdStart = src.indexOf('async _handleMediaTranscribeVideosCommand(');
  const body = src.slice(cmdStart, cmdStart + 800);
  assert.ok(body.indexOf('DESKTOP_REQUIRED') >= 0, '指令沒有桌面版檢查的固定說明');
  assert.ok(body.indexOf("window.desktopAPI") >= 0);
  const toolStart = src.indexOf("registerOptional('video_report',");
  assert.ok(src.slice(toolStart, toolStart + 9000).indexOf("status: 'no-desktop'") >= 0, '工具沒有網頁版的狀態');
});

test('存取點名稱：用資料夾名，重名加序號，結束時說明「已建立存取點 X → Y」', function () {
  const start = src.indexOf('async _videoReportAddRootCard(');
  assert.ok(start > 0);
  const body = src.slice(start, start + 2000);
  assert.ok(body.indexOf('(2)') >= 0 || body.indexOf("' (' + (k++) + ')'") >= 0, '重名沒有加序號');
  assert.ok(body.indexOf('已建立存取點') >= 0, '沒有說明已建立的存取點與指向');
  assert.ok(body.indexOf('Math.random') < 0, '不可以用隨機尾碼');
});

test('加入存取點後原地更新 roots：同一次指令的輸出位置要認得剛加的存取點（不再重跳卡片）', function () {
  const start = src.indexOf('async _videoReportAddRootCard(');
  assert.ok(start > 0);
  const body = src.slice(start, start + 2000);
  assert.ok(body.indexOf('roots.length = 0') >= 0 && body.indexOf('roots.push(') >= 0, '加入後沒有更新呼叫端的 roots');
});

console.log('video-report-command: ' + passed + ' 項通過');
