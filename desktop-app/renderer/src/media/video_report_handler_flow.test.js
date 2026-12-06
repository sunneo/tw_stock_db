// video_report_handler_flow.test.js — 用真實的處理器原始碼跑完整流程：
// 從 renderer/src/floating-assistant.js 抽出 _handleMediaTranscribeVideosCommand、輸入／輸出／卡片輔助方法，
// 以及 video_report 工具的真實 callback（registerOptional('video_report', …) 裡的 async function）。
// 卡片回答、桌面 API、fap 執行器都是假的。目的：證明「問完輸出位置」之後一定走到執行，失敗與取消一定有可見的對話訊息。
// node 直接跑。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const B = require('./video_report_batch_core.js');

const SRC = path.join(__dirname, '..', 'floating-assistant.js');
const full = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n'); // 原始碼有混用 CRLF，抽取前統一成 LF

// 1) 處理器與輔助方法（class 方法區塊，用 class 包起來取得 prototype）
const START = '    async _videoReportChooseOutput(inputs, decision, labels) {';
const END = '    // /media-burn-subtitles [<影片id或檔名>] [<字幕檔id或檔名>] [zh|en]';
const i0 = full.indexOf(START), i1 = full.indexOf(END);
if (i0 < 0 || i1 < 0 || i1 < i0) throw new Error('抽不到處理器原始碼（標記對不上）');
const FaFlow = new Function('window', 'class FaFlow {\n' + full.slice(i0, i1) + '\n}\nreturn FaFlow;');

// 2) video_report 工具的真實 callback：registerOptional('video_report', …) 內的 async function (rawArgs) {…}
const VR_MARK = "        registerOptional('video_report',";
const v0 = full.indexOf(VR_MARK);
if (v0 < 0) throw new Error('找不到 video_report 工具註冊');
const fnStart = full.indexOf('            async function (rawArgs) {', v0);
const fnEnd = full.indexOf("\n            },\n            { type: 'object', properties: {", fnStart);
if (fnStart < 0 || fnEnd < 0) throw new Error('抽不到 video_report callback');
const cbSrc = full.slice(fnStart, fnEnd + '\n            }'.length).replace(/^            /, '');

const RAW_USER = '/media-transcribe-videos 幫我把fap:StepIntoEnglish_mxc3hu44的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"\n\n逐字稿是中英文混合';
const LINUX_PATH_USER = '幫我把/home/hungfu.lee/Videos/StepIntoEnglish/ 的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"';
const LABEL = 'StepIntoEnglish_mxc3hu44';
const SENTENCE_USER = RAW_USER.replace('要輸出pptx, docx, pdf', '要輸出pptx, docx, pdf，逐句');

// o: labels、answers(form)→答案、desktop、roots、prepareError、chatFiles
function makeEnv(o) {
  const calls = { toolRuns: 0, executed: 0, logs: [], msgs: [], forms: [], deliveredChat: 0 };
  const roots = (o.roots || []).slice();
  const win = { FaVideoReportBatch: B, FaVideoReportInapp: { ok: true } };
  win.FaVideoReportFap = {
    prepare: async function (deps, opts) {
      calls.planSeen = opts.plan || null;
      if (o.prepareError) throw new Error(o.prepareError);
      return { queue: [{ name: 'lesson01.mp4' }], scan: {}, plan: { deliver: ['pptx', 'docx', 'pdf'] }, outRef: opts.output, outRealPath: null };
    },
    execute: async function (deps, prep) {
      calls.executed++;
      if (o.executeThrows) throw new Error(o.executeThrows);
      return { ok: [{ name: 'lesson01.mp4' }], failed: [], skipped: [], outputs: [{ name: 'lesson01.pptx', size: 1234, where: prep.outRef }], scan: {}, outputDir: prep.outRef, diag: null };
    },
  };
  if (o.desktop) {
    win.desktopAPI = {
      roots: {
        list: async () => roots.slice(),
        addByPath: async (p, label) => { const r = { label: label, rootPath: p }; roots.push(r); return r; },
      },
      videoReport: { tempRoot: async () => '/tmp/vr-work' },
    };
  }
  const fake = {
    messages: [],
    _log: function (m) { calls.logs.push(String(m)); },
    _pushAssistantMessage: function (c) { calls.msgs.push(String(c)); },
    _persistChatHistory: function () {}, _renderMessageHistory: function () {},
    _videoReportLabels: async function () { return (o.labels || []).slice(); },
    _videoReportDesktop: function () { return !!o.desktop; },
    _videoReportFapDeps: function () { return {}; },
    _videoReportDeliverChat: async function () { calls.deliveredChat++; return { delivered: [], tooBig: [] }; },
    repairJsonPayload: async function (s) { return JSON.parse(s); },
    notify: null,
    requestUserForm: async function (form) {
      calls.forms.push(form.title);
      const ans = o.answers ? o.answers(form) : null;
      return ans == null ? { confirmed: false } : { confirmed: true, answer: ans };
    },
  };
  return { win: win, fake: fake, calls: calls, roots: roots };
}

// 跑處理器（真的 _handleMedia…，真的 tool callback）。回傳 env；會等背景執行結束。
async function run(text, o) {
  const env = makeEnv(o || {});
  const C = FaFlow(env.win);
  // 假的 this 繼承處理器的原型：輔助方法用真的，依賴用上面給的假函式
  Object.setPrototypeOf(env.fake, C.prototype);
  // 真實 callback（this＝對話實例；register_openai_tool 會這樣呼叫）
  const cb = new Function('window', 'return (' + cbSrc + ');')(env.win);
  env.fake.tools = { video_report: { callback: function (json) { env.calls.toolRuns++; return cb.call(env.fake, json); } } };
  await C.prototype._handleMediaTranscribeVideosCommand.call(env.fake, text);
  await new Promise((r) => setTimeout(r, 30)); // 背景執行（execute）的 then 讓它跑完
  return env;
}

const allVisible = (env) => env.calls.msgs.concat(env.calls.logs).join('｜');
let n = 0, pending = [];
t('精細度：說「逐句」或 --max-chars 會經由處理器與真實 callback 傳到執行器的 prepare（plan 欄位）', async function () {
  const env = await run(SENTENCE_USER, { labels: [LABEL], desktop: true });
  assert.ok(env.calls.planSeen && env.calls.planSeen.detail === 'sentence', 'plan：' + JSON.stringify(env.calls.planSeen));
  const env2 = await run('/media-transcribe-videos fap:' + LABEL + ' 的mp4轉成逐字稿 pdf --max-chars 90', { labels: [LABEL], desktop: true, answers: function (f) { return /輸出到哪裡/.test(f.title) ? '放到資料夾' : '存取點：' + LABEL; } });
  assert.ok(env2.calls.planSeen && env2.calls.planSeen.maxChars === 90, 'plan2：' + JSON.stringify(env2.calls.planSeen));
});

function t(name, fn) { pending.push(async function () { await fn(); n++; console.log('ok - ' + name); }); }

t('原文（fap: 直接接中文）＋「該資料夾底下的 "X"」：不跳卡片，直接執行；輸入、輸出、格式正確，結果顯示在對話', async function () {
  const env = await run(RAW_USER, { labels: [LABEL], desktop: true });
  assert.strictEqual(env.calls.forms.length, 0, '不該跳卡片：' + env.calls.forms.join('｜'));
  assert.strictEqual(env.calls.toolRuns, 1, '一定要走到 tool callback：' + allVisible(env));
  assert.strictEqual(env.calls.executed, 1, '一定要走到執行器：' + allVisible(env));
  assert.ok(env.calls.msgs.some(function (m) { return /已開始影片報告/.test(m) || /lesson01/.test(m); }), '對話要有可見回覆：' + env.calls.msgs.join('｜'));
  assert.ok(env.calls.msgs.some(function (m) { return /成功 1/.test(m) && /lesson01/.test(m); }) || env.calls.msgs.some(function (m) { return /lesson01/.test(m); }), '完成結果要顯示在對話：' + env.calls.msgs.join('｜'));
  const userMsg = env.fake.messages.map(function (m) { return m.content; }).join('｜');
  assert.ok(/fap:StepIntoEnglish_mxc3hu44\/逐字稿投影片報告/.test(userMsg), '輸出應是輸入資料夾底下的子資料夾：' + userMsg);
});

t('原文（不給存取點名稱，只給 Linux 路徑）：路徑不在存取點 → 加入存取點卡片 → 選讀寫 → 走到執行器，輸出＝子資料夾', async function () {
  const env = await run('/media-transcribe-videos ' + LINUX_PATH_USER, {
    desktop: true, roots: [],
    answers: function (form) { return /加成存取點|加入存取點/.test(form.title) ? '加入（讀寫）' : null; },
  });
  assert.strictEqual(env.calls.executed, 1, '一定要走到執行器：' + allVisible(env) + ' 卡片：' + env.calls.forms.join('｜'));
  assert.ok(env.calls.msgs.some(function (m) { return /已建立存取點/.test(m); }), '建立存取點要在對話可見');
});

t('網頁版＋Linux 路徑：不能直接讀本機路徑 → 對話明講「加入存取點」，不執行，不靜默', async function () {
  const env = await run('/media-transcribe-videos ' + LINUX_PATH_USER, { desktop: false, roots: [] });
  assert.strictEqual(env.calls.executed, 0);
  assert.ok(env.calls.msgs.some(function (m) { return /網頁版瀏覽器不能直接讀本機路徑/.test(m) && /加入存取點/.test(m); }), '訊息：' + env.calls.msgs.join('｜'));
});

t('輸出位置沒說 → 「放到哪」卡片 → 放到資料夾 → 選存取點 → 走到執行器（修正前卡在這裡沒反應）', async function () {
  const env = await run('/media-transcribe-videos fap:' + LABEL + '的mp4轉換出逐字稿的投影片，要輸出pptx, docx, pdf', {
    labels: [LABEL], desktop: true,
    answers: function (form) {
      if (/輸出到哪裡/.test(form.title)) return '放到資料夾';
      if (/放到哪個資料夾/.test(form.title)) return '存取點：' + LABEL;
      return null;
    },
  });
  assert.strictEqual(env.calls.forms.length, 2, '應依序跳兩張卡片：' + env.calls.forms.join('｜'));
  assert.strictEqual(env.calls.executed, 1, '問完輸出位置後一定要走到執行器：' + allVisible(env));
});

t('輸出卡片取消 → 對話有「已取消」，不執行', async function () {
  const env = await run('/media-transcribe-videos fap:' + LABEL + '的mp4轉換出逐字稿，要輸出pptx', {
    labels: [LABEL], desktop: true, answers: function () { return '取消'; },
  });
  assert.strictEqual(env.calls.executed, 0);
  assert.ok(env.calls.msgs.some(function (m) { return /已取消/.test(m); }), '訊息：' + env.calls.msgs.join('｜'));
});

t('執行器的同步檢查失敗（prepare 丟錯）→ 對話顯示錯誤原因', async function () {
  const env = await run('/media-transcribe-videos ' + RAW_USER.replace('/media-transcribe-videos ', ''), {
    labels: [LABEL], desktop: true, prepareError: '輸出資料夾不可寫',
  });
  assert.ok(env.calls.msgs.some(function (m) { return /輸出資料夾不可寫/.test(m); }), '訊息：' + allVisible(env));
});

t('背景執行丟例外 → 對話顯示失敗（不是只寫日誌）', async function () {
  const env = await run('/media-transcribe-videos ' + RAW_USER.replace('/media-transcribe-videos ', ''), {
    labels: [LABEL], desktop: true, executeThrows: '磁碟滿了',
  });
  assert.ok(env.calls.msgs.some(function (m) { return /影片報告失敗：磁碟滿了/.test(m); }), '訊息：' + allVisible(env));
});

t('解析錯誤（沒有任何輸入）→ 對話顯示錯誤並附 Linux 路徑寫法的下一步，不執行', async function () {
  const env = await run('/media-transcribe-videos 把 轉成逐字稿', { labels: [LABEL], desktop: true });
  assert.strictEqual(env.calls.toolRuns, 0);
  assert.ok(env.calls.msgs.some(function (m) { return /找不到要轉的輸入/.test(m) && /下一步/.test(m) && /\/home/.test(m); }), '訊息：' + env.calls.msgs.join('｜'));
});

(async function () {
  for (const fn of pending) { try { await fn(); } catch (e) { console.error('not ok - ' + (e && e.stack || e)); process.exitCode = 1; } }
  console.log('video_report_handler_flow: ' + n + ' 項通過');
})();
