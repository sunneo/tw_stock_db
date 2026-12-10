// video_report_layout_core.test.js — 滿版版面純函式的測試；黃金測資與 scripts/video-report/test_fullbleed.py 共用。
'use strict';
const assert = require('assert');
const path = require('path');
const L = require('./video_report_layout_core.js');
const golden = require(path.join(__dirname, '..', '..', '..', 'scripts', 'video-report', 'fullbleed_golden.json'));

let n = 0;
function check(name, fn) { fn(); n++; }

check('黃金：空白帶判讀與 Python 一致', function () {
  golden.cases.forEach(function (c) {
    const b = L.chooseCaptionBand(c.density, c.caption);
    assert.deepStrictEqual({ r0: b.r0, r1: b.r1, zone: b.zone }, c.expect, c.name);
  });
});

check('黃金：edgeDensity 與 Python 一致', function () {
  const e = golden.edgeDensity;
  const got = L.edgeDensity(e.gray, e.cols, e.rows);
  e.expect.forEach(function (row, r) {
    row.forEach(function (v, c) { assert.ok(Math.abs(got[r][c] - v) < 1e-9, 'cell ' + r + ',' + c); });
  });
});

check('黃金：文字分頁與字級與 Python split_pages 一致', function () {
  golden.fitCases.forEach(function (c) {
    const got = L.splitPages(c.text, c.widthPt, c.heightPt);
    assert.deepStrictEqual(got, c.expect, c.text.slice(0, 20));
  });
});

check('cover 裁切：4:3 影格上下裁成 16:9', function () {
  const b = L.coverCropBox(400, 300, 16 / 9);
  assert.strictEqual(b[0], 0); assert.strictEqual(b[2], 400);
  assert.ok(Math.abs((b[3] - b[1]) / 400 - 9 / 16) < 0.01);
});

check('文字帶在投影片內', function () {
  [[0, 4], [5, 9], [3, 6]].forEach(function (p) {
    const b = L.captionBoxInches({ r0: p[0], r1: p[1] });
    assert.ok(b[0] >= 0 && b[1] >= 0 && b[0] + b[2] <= 13.333 + 1e-9 && b[1] + b[3] <= 7.5 + 1e-9);
  });
});

console.log('video_report_layout_core: ' + n + ' 項通過');
