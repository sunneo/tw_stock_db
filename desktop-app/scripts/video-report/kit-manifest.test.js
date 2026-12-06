// kit-manifest.test.js — 遠端套件清單：每個檔案都存在、require 關係都帶齊、產生的套件內容正確。
// 執行：node scripts/video-report/kit-manifest.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const manifest = require('./kit-manifest.js');
const { makeKit } = require('./make-remote-kit.js');

const DESKTOP_ROOT = path.resolve(__dirname, '..', '..');
const files = manifest.kitFiles();
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  通過：' + name); }

test('清單裡每個來源檔都存在', function () {
  for (const f of files) assert.ok(fs.existsSync(path.join(DESKTOP_ROOT, f.src)), '缺檔：' + f.src);
});

test('清單沒有重複的套件路徑', function () {
  const dsts = files.map((f) => f.dst);
  assert.strictEqual(new Set(dsts).size, dsts.length);
});

test('清單裡的 require 都帶齊（實際 repo 內容）', function () {
  const missing = manifest.findMissingRequires(files.map((f) => f.dst), (dst) => {
    const hit = files.find((f) => f.dst === dst);
    return fs.readFileSync(path.join(DESKTOP_ROOT, hit.src), 'utf8');
  });
  assert.deepStrictEqual(missing, []);
});

test('找得出漏帶的 require（合成案例）', function () {
  const fake = { 'a/main.js': "const x = require('./helper.js');", 'a/ok.js': "require('../b/index.js')", 'b/index.js': '' };
  const missing = manifest.findMissingRequires(['a/main.js', 'a/ok.js', 'b/index.js'], (d) => fake[d]);
  assert.deepStrictEqual(missing, [{ from: 'a/main.js', spec: './helper.js' }]);
});

test('run-batch.ps1 存在、有 UTF-8 BOM、含兩階段參數', function () {
  const p = path.join(DESKTOP_ROOT, 'scripts/video-report/kit/run-batch.ps1');
  const buf = fs.readFileSync(p);
  assert.deepStrictEqual([buf[0], buf[1], buf[2]], [0xef, 0xbb, 0xbf]);
  const text = buf.toString('utf8');
  assert.ok(text.indexOf("'--only'") >= 0 && text.indexOf("'--skip'") >= 0);
});

test('產生套件：檔案齊全、有清單，已有內容時拒絕覆寫', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-kit-test-'));
  const out = path.join(dir, 'kit');
  const r = makeKit(out, {});
  assert.ok(r.ok, r.problems.join('; '));
  for (const f of files) assert.ok(fs.existsSync(path.join(out, f.dst)), '套件缺：' + f.dst);
  assert.ok(fs.existsSync(path.join(out, 'KIT-FILES.txt')));
  const again = makeKit(out, {});
  assert.strictEqual(again.ok, false);
  const forced = makeKit(out, { force: true });
  assert.ok(forced.ok);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('doctor 不啟動 LibreOffice（避免留下 soffice.bin）', function () {
  const doctorSrc = fs.readFileSync(path.join(__dirname, 'doctor.js'), 'utf8');
  assert.ok(!/probe\(\s*soffice\s*,/.test(doctorSrc), 'doctor.js 不可以用 probe 啟動 soffice');
  const doctor = require('./doctor.js');
  assert.strictEqual(doctor.locateSoffice(path.join(os.tmpdir(), 'no-such-soffice-xyz.exe')), null);
  const self = doctor.locateSoffice(process.execPath);
  assert.strictEqual(self, process.execPath, '找得到的絕對路徑應回傳該路徑（只看檔案，不執行）');
});

console.log('kit-manifest: ' + passed + ' 項通過');
