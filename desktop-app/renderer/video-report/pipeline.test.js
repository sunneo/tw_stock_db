// pipeline.test.js — 診斷的測試（node 直接跑）。
// 原則：執行前不探測環境（不找 Python、不找 ffmpeg、不找 LibreOffice）；環境探測只在失敗之後當補充。
'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const P = require('./pipeline.js');

let n = 0;
function check(name, fn) { fn(); n++; }

check('執行前的環境事實只有平台、架構、作業系統版本、Node（純讀取，不啟動任何程式）', function () {
  const e = P.baseEnv();
  assert.strictEqual(e.platform, process.platform);
  assert.strictEqual(e.arch, process.arch);
  assert.ok(e.osRelease && e.node);
  assert.ok(e.python === undefined && e.ffmpeg === undefined && e.soffice === undefined, '執行前不可帶工具探測結果');
});

check('探測不存在的指令：回傳找不到＋原因，不丟例外（只在失敗之後用）', function () {
  const r = P.probeCmd('fa-no-such-command-zz9', ['--version']);
  assert.strictEqual(r.found, false);
  assert.ok(r.reason && r.reason.indexOf('找不到') >= 0, '原因要寫找不到');
});

check('LibreOffice 找不到：寫出試過哪些名稱（不啟動任何程式）', function () {
  const r = P.locateSoffice('/fa-no-such-dir/soffice');
  if (r.found) return; // 這台機器真的有 LibreOffice 時略過
  assert.ok(r.reason.indexOf('找不到 LibreOffice') >= 0 && r.tried.length >= 2);
});

(async function () {
  // 失敗時：錯誤帶 diag；環境探測只在失敗之後補上（env.afterFailure），不是執行前的前置條件
  const work = path.join(os.tmpdir(), 'fa-vr-pipeline-test');
  let err = null;
  try {
    await P.processVideo(path.join(work, 'no-such-video.mp4'), path.join(work, 'out'), 'x', {
      python: 'fa-no-such-python-zz9', soffice: '/fa-no-such-dir/soffice', work: work, pyDir: __dirname, deliver: ['pptx'], build: { pptx: true, docx: false, pdf: false },
    });
  } catch (e) { err = e; }
  check('失敗：有 diag、執行前的 env 沒有工具欄位、失敗後才有 afterFailure', function () {
    assert.ok(err, '應該失敗');
    assert.ok(err.diag && err.diag.env, '失敗要帶 diag.env');
    assert.ok(err.diag.env.python === undefined, '執行前不可探測 Python');
    assert.ok(err.diag.env.afterFailure && typeof err.diag.env.afterFailure === 'object', '失敗之後要補上 afterFailure');
    assert.ok(err.diag.failedStage === 'probe' || err.diag.failedStage === null || err.diag.failedStage === undefined);
  });
  console.log('pipeline: ' + n + ' 項通過');
})().catch(function (e) { console.error(e); process.exit(1); });
