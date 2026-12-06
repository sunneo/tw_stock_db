// pipeline.test.js — 診斷與工具探測的測試（node 直接跑）。
// 不依賴本機真的裝了什麼：找不到的情況用不存在的名稱驗證「寫找不到＋原因」，不啟動 LibreOffice。
'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const P = require('./pipeline.js');

let n = 0;
function check(name, fn) { fn(); n++; }

check('Python 候選：給的名稱之後依序試 python3、python，不重複', function () {
  assert.deepStrictEqual(P.pythonCandidates('python'), ['python', 'python3']);
  assert.deepStrictEqual(P.pythonCandidates('C:/Py/python.exe'), ['C:/Py/python.exe', 'python3', 'python']);
  assert.deepStrictEqual(P.pythonCandidates('python3'), ['python3', 'python']);
});

check('LibreOffice 候選：給的路徑排第一；Linux 含 libreoffice 與常見路徑（不啟動它）', function () {
  const c = P.sofficeCandidates('/opt/x/soffice');
  assert.strictEqual(c[0], '/opt/x/soffice');
  assert.ok(c.indexOf('soffice') >= 0 && c.indexOf('libreoffice') >= 0);
});

check('探測不存在的指令：回傳找不到＋原因，不丟例外', function () {
  const r = P.probeCmd('fa-no-such-command-zz9', ['--version']);
  assert.strictEqual(r.found, false);
  assert.ok(r.reason && r.reason.indexOf('找不到') >= 0, '原因要寫找不到');
});

check('LibreOffice 找不到：寫出試過哪些名稱與原因（不啟動任何程式）', function () {
  const r = P.locateSoffice('/fa-no-such-dir/soffice');
  if (r.found) return; // 這台機器真的有 LibreOffice 時略過（測試只保證找不到時的寫法）
  assert.ok(r.reason.indexOf('找不到 LibreOffice') >= 0 && r.reason.indexOf('試過') >= 0);
  assert.ok(r.tried.length >= 2);
});

check('Python 找到時要回報找到（回歸：先前 py.found 永遠是 undefined，會誤判成找不到）', function () {
  // 用目前跑測試的 node 執行檔當 Python：一定找得到
  const env = P.diagnoseEnv({ python: process.execPath, soffice: '/fa-no-such-dir/soffice' });
  assert.strictEqual(env.python.cmd, process.execPath, '找到的 Python 要回報路徑');
  assert.ok(env.python.version, '找到的 Python 要有版本');
});

check('診斷環境：一定有平台、架構、Node 版本，工具欄位都有值（找到或找不到原因）', function () {
  const env = P.diagnoseEnv({ python: 'fa-no-such-python-zz9', soffice: '/fa-no-such-dir/soffice' });
  assert.strictEqual(env.platform, process.platform);
  assert.strictEqual(env.arch, process.arch);
  assert.ok(env.node && env.osRelease);
  ['ffmpeg', 'ffprobe'].forEach(function (k) { assert.ok(env[k] && (env[k].found === true || env[k].reason), k + ' 要有結果或原因'); });
  assert.ok(env.python && (env.python.cmd || env.python.reason), 'Python 要有結果或原因');
  assert.ok(env.soffice && (env.soffice.found === true || env.soffice.reason));
});

(async function () {
  // 失敗時一定帶 diag（環境＋失敗階段），讓上層能顯示真因；不會只丟一個無頭無尾的錯誤
  const work = path.join(os.tmpdir(), 'fa-vr-pipeline-test');
  let err = null;
  try {
    await P.processVideo(path.join(work, 'no-such-video.mp4'), path.join(work, 'out'), 'x', {
      python: 'fa-no-such-python-zz9', soffice: '/fa-no-such-dir/soffice', work: work, pyDir: __dirname, deliver: ['pptx'], build: { pptx: true, docx: false, pdf: false },
    });
  } catch (e) { err = e; }
  check('失敗：錯誤帶診斷（環境＋失敗階段或「找不到 Python」）', function () {
    assert.ok(err, '應該失敗');
    assert.ok(err.diag && err.diag.env, '失敗要帶 diag.env');
    assert.ok(err.diag.failedStage === 'probe' || err.diag.failedStage === null || err.diag.failedStage === undefined, '失敗階段要是 probe 或還沒開始');
    assert.ok(typeof err.diag.env.python === 'object');
  });
  console.log('pipeline: ' + n + ' 項通過');
})().catch(function (e) { console.error(e); process.exit(1); });
