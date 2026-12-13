// video_material_pages.test.js — 分頁、拉正、墨跡比對、中位數去手、標籤分段（合成影格，不需要影片）。
// 執行：node renderer/src/media/video_material_pages.test.js
'use strict';
var assert = require('assert');
var P = require('./video_material_pages.js');

var passes = 0, fails = 0;
function t(name, fn) {
  try { fn(); passes++; console.log('ok   ' + name); }
  catch (e) { fails++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

var W = 120, H = 200;

// 合成一格：木頭 80、紙 220（x 20..100，y 20..190）、墨跡 25（依 layout 的方塊）、手 140（hand 方塊，會蓋住紙與墨跡）、
// 字幕帶（底部一段純黑 10，y 176..186）。jitter：整張紙平移的像素。
function frame(layout, hand, jitter) {
  var j = jitter || { x: 0, y: 0 }, g = new Uint8Array(W * H);
  for (var i = 0; i < g.length; i++) g[i] = 80;
  for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
    var px = x - j.x, py = y - j.y;
    if (px >= 20 && px < 100 && py >= 20 && py < 190) g[y * W + x] = 220;
  }
  layout.forEach(function (r) {
    for (var y2 = r[1]; y2 < r[3]; y2++) for (var x2 = r[0]; x2 < r[2]; x2++) {
      var xx = x2 + j.x, yy = y2 + j.y;
      if (xx >= 0 && xx < W && yy >= 0 && yy < H) g[yy * W + xx] = 25;
    }
  });
  if (hand) for (var y3 = hand[1]; y3 < hand[3]; y3++) for (var x3 = hand[0]; x3 < hand[2]; x3++) g[y3 * W + x3] = 140;
  for (var y4 = 176; y4 < 186; y4++) for (var x4 = 0; x4 < W; x4++) g[y4 * W + x4] = 10;
  return { gray: g, w: W, h: H };
}

var PAGE_A = [[35, 50, 60, 70], [35, 90, 85, 100], [35, 130, 85, 140]];
var PAGE_B = [[60, 60, 90, 80], [60, 110, 95, 120]];

t('拉正：合格的紙張找得到四角、上緣兩角在紙的上緣', function () {
  var a = P.analyzeFrame(frame(PAGE_A, null).gray, W, H, {});
  assert.ok(a.ok, a.reason);
  assert.ok(a.quad[0].x >= 18 && a.quad[0].x <= 22 && a.quad[0].y >= 18 && a.quad[0].y <= 22);
  assert.ok(a.quad[1].x >= 97 && a.quad[1].x <= 102 && a.quad[1].y >= 18 && a.quad[1].y <= 22);
});

t('字幕帶：自動偵測到底部的純黑帶，不寫死位置', function () {
  var f = frame(PAGE_A, null);
  var band = P.subtitleBand(f.gray, W, H);
  assert.ok(band && band.y0 >= 174 && band.y0 <= 177 && band.y1 >= 184, JSON.stringify(band));
});

t('找不到紙（全木頭）→ 不 ok，並說明原因', function () {
  var g = new Uint8Array(W * H); g.fill(80);
  var a = P.analyzeFrame(g, W, H, {});
  assert.equal(a.ok, false);
  assert.ok(/找不到紙/.test(a.reason));
});

t('手擋住墨跡：手不算墨跡、可見比例降低，但不會被當成新頁', function () {
  var clean = P.analyzeFrame(frame(PAGE_A, null).gray, W, H, {});
  var hand = P.analyzeFrame(frame(PAGE_A, [30, 40, 70, 110]).gray, W, H, {});
  assert.ok(hand.ok);
  assert.ok(P.mismatch(clean, hand) < 0.2, '手不應造成大的不一致：' + P.mismatch(clean, hand));
});

t('中位數去手：多格各擋不同處，合成後墨跡還在、可見像素幾乎全有值', function () {
  var hands = [[30, 40, 70, 110], [60, 80, 100, 130], [30, 120, 70, 170], [45, 60, 90, 100], [20, 100, 50, 150]];
  var list = hands.map(function (hd) { return P.analyzeFrame(frame(PAGE_A, hd).gray, W, H, {}); });
  var med = P.medianOf(list);
  assert.ok(med.knownFrac > 0.9, 'knownFrac=' + med.knownFrac);
  var darkMed = 0; for (var k = 0; k < med.gray.length; k++) if (med.known[k] && med.gray[k] < 120) darkMed++;
  var darkOne = 0; for (var k2 = 0; k2 < list[0].ink.length; k2++) if (list[0].ink[k2]) darkOne++;
  assert.ok(darkMed >= darkOne, '中位數應保留墨跡：' + darkMed + ' < ' + darkOne);
});

t('分頁：A 頁 → B 頁（中間有翻頁、紙不見的格）→ 切成兩段，翻頁格不切頁', function () {
  var frames = [];
  for (var i = 0; i < 12; i++) frames.push(frame(PAGE_A, i % 3 === 0 ? [30, 40, 60, 90] : null));
  // 翻頁：紙被拿起來，整個畫面幾乎沒有紙
  for (var j = 0; j < 2; j++) { var g = new Uint8Array(W * H); g.fill(90); frames.push({ gray: g, w: W, h: H }); }
  for (var m = 0; m < 12; m++) frames.push(frame(PAGE_B, m % 4 === 0 ? [70, 60, 100, 100] : null));
  var segs = P.segmentFrames(frames, {});
  assert.equal(segs.length, 2, JSON.stringify(segs));
  assert.equal(segs[0].startIdx, 0);
  assert.ok(segs[0].endIdx >= 10 && segs[0].endIdx <= 11, '第一段結束在翻頁前：' + segs[0].endIdx);
  assert.ok(segs[1].startIdx >= 14 && segs[1].startIdx <= 15, '第二段從翻頁後開始：' + segs[1].startIdx);
});

t('分頁：相機微抖（整張紙平移 2 像素）不切頁', function () {
  var frames = [];
  for (var i = 0; i < 10; i++) frames.push(frame(PAGE_A, null, { x: i % 2 ? 2 : 0, y: i % 3 ? 2 : 0 }));
  var segs = P.segmentFrames(frames, {});
  assert.equal(segs.length, 1, JSON.stringify(segs));
});

t('分頁：只出現兩格（約一秒）的頁不會被漏掉', function () {
  var frames = [];
  for (var i = 0; i < 6; i++) frames.push(frame(PAGE_A, null));
  for (var j = 0; j < 2; j++) frames.push(frame(PAGE_B, null));
  for (var k = 0; k < 6; k++) frames.push(frame(PAGE_A, null));
  var segs = P.segmentFrames(frames, { minFrames: 2 });
  assert.equal(segs.length, 3, JSON.stringify(segs));
  assert.equal(segs[1].endIdx - segs[1].startIdx + 1, 2);
});

t('標籤分段：相同標籤合併；短於 minRun 的雜訊併入前段；看不清（null）不切段', function () {
  var labels = [
    { idx: 0, label: 'Blending' }, { idx: 1, label: 'Blending' }, { idx: 2, label: null },
    { idx: 3, label: 'blending ' }, { idx: 4, label: 'Pet' }, { idx: 5, label: 'Pet' },
    { idx: 6, label: 'Bet' }, { idx: 7, label: 'Bet' }, { idx: 8, label: 'Bet' }
  ];
  var segs = P.groupByLabels(labels, { minRun: 2 });
  assert.deepEqual(segs.map(function (s) { return s.label; }), ['Blending', 'Pet', 'Bet']);
  assert.equal(segs[0].endIdx, 3);
});

t('標籤分段：單格的雜訊標籤併入前一頁，不會變成一頁', function () {
  var labels = [{ idx: 0, label: 'A' }, { idx: 1, label: 'A' }, { idx: 2, label: 'X' }, { idx: 3, label: 'A' }, { idx: 4, label: 'A' }];
  var segs = P.groupByLabels(labels, { minRun: 2 });
  assert.equal(segs.length, 1);
  assert.equal(segs[0].endIdx, 4);
});

// 合成影格：灰階木頭底、亮白紙、紙上的墨跡方塊（pattern 不同＝不同頁）。
function synthFrame(pattern) {
  var W = 180, H = 320, g = new Uint8Array(W * H);
  for (var i = 0; i < W * H; i++) g[i] = 70;
  for (var y = 40; y < 280; y++) for (var x = 20; x < 160; x++) g[y * W + x] = 225;
  var blocks = pattern === 'A' ? [[40, 70, 50, 30], [100, 150, 40, 40]] : [[40, 70, 50, 30], [100, 200, 60, 20]];
  blocks.forEach(function (b) { for (var yy = b[1]; yy < b[1] + b[3]; yy++) for (var xx = b[0]; xx < b[0] + b[2]; xx++) g[yy * W + xx] = 20; });
  return { gray: g, w: W, h: H };
}

t('換頁候選：同一頁的格不算候選，換頁的那一格要被找到', function () {
  var frames = [];
  for (var i = 0; i < 20; i++) frames.push(synthFrame(i < 10 ? 'A' : 'B'));
  var cs = P.candidateCuts(frames, {});
  assert.ok(cs.some(function (c) { return c >= 9 && c <= 11; }), '候選應含第 10 格附近：' + JSON.stringify(cs));
  assert.ok(cs.every(function (c) { return c >= 9 && c <= 11; }), '不應有同頁的候選：' + JSON.stringify(cs));
});

t('換頁候選：全部相同的影格沒有候選', function () {
  var frames = [];
  for (var i = 0; i < 12; i++) frames.push(synthFrame('A'));
  assert.deepEqual(P.candidateCuts(frames, {}), []);
});

console.log('\nvideo_material_pages: ' + passes + ' passed, ' + fails + ' failed');
if (fails) process.exit(1);
