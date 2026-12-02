'use strict';
// 主行程模組閉包與建置檢查的回歸測試（v629 事故：子目錄的 training-service/ipc.js 沒進允許清單）。
// 執行：node scripts/live-patch-closure.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { walkRequireClosure, checkClosure, coveredBy } = require('./live-patch-closure.js');

const ROOT = path.join(__dirname, '..');

function mkRepo(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lpc-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), text);
  }
  return d;
}

test('順著相對 require 走到：有無 .js、子目錄、join(__dirname) 寫法、index.js', () => {
  const d = mkRepo({
    'main.js': 'require("./a"); require("./sub/x.js"); require(join(__dirname, "b.js"));',
    'a.js': 'require("./c.js");',
    'b.js': '',
    'c.js': '',
    'sub/x.js': 'require("../d.js"); require("./pkg");',
    'sub/pkg/index.js': '',
    'd.js': ''
  });
  // join(__dirname, "b.js") 是子行程腳本寫法，走訪也要認
  const c = walkRequireClosure(d, ['main.js']);
  assert.deepEqual(c, ['a.js', 'b.js', 'c.js', 'd.js', 'main.js', 'sub/pkg/index.js', 'sub/x.js']);
});

test('renderer/src 不跟進（不打包的開發退路）', () => {
  const d = mkRepo({ 'main.js': 'try { require("./renderer/src/recipe/judge_core.js"); } catch (e) {}', 'renderer/src/recipe/judge_core.js': '' });
  assert.deepEqual(walkRequireClosure(d, ['main.js']), ['main.js']);
});

test('子目錄模組一定被擋下（v629 事故的再現）', () => {
  const d = mkRepo({ 'main-ext.js': 'require("./training-service/ipc.js");', 'training-service/ipc.js': '' });
  const closure = walkRequireClosure(d, ['main-ext.js']);
  assert.ok(closure.includes('training-service/ipc.js'), 'walker 必須找到子目錄 require');
  const problems = checkClosure(closure, ['*.js']);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /training-service\/ipc\.js：子目錄模組/);
});

test('未被 build.files 涵蓋的扁平模組要擋下；涵蓋的放行', () => {
  assert.deepEqual(checkClosure(['a.js', 'b.js'], ['*.js']), []);
  const p = checkClosure(['a.js', 'b.js'], ['a.js']);
  assert.equal(p.length, 1);
  assert.match(p[0], /^b\.js：沒有被 package\.json build\.files 涵蓋/);
});

test('glob：*.js 只涵蓋根目錄；** 與 ! 排除', () => {
  assert.equal(coveredBy('sub/x.js', ['*.js']), false);
  assert.equal(coveredBy('sub/x.js', ['sub/**/*.js']), true);
  assert.equal(coveredBy('a.test.js', ['*.js', '!*.test.js']), false);
  assert.equal(coveredBy('a.js', ['*.js', '!*.test.js']), true);
});

test('真實專案：主行程閉包含訓練服務三個檔案，且全部通過扁平與打包檢查', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const closure = walkRequireClosure(ROOT, ['main.js', 'main-ext.js', 'preload.js']);
  for (const f of ['training-service.js', 'training-event-log.js', 'training-service-ipc.js']) {
    assert.ok(closure.includes(f), '閉包缺 ' + f);
  }
  assert.deepEqual(checkClosure(closure, pkg.build.files), []);
});
