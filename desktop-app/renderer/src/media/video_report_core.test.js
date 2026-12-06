// video_report_core.test.js — 關鍵影格規則與投影片切分的單元測試（純函式，node 直接跑）。
'use strict';
const assert = require('assert');
const C = require('./video_report_core.js');

let n = 0;
function check(name, fn) { fn(); n++; }

check('parseSceneTimes 取出 showinfo 的 pts_time', function () {
  const s = '[Parsed_showinfo_1 @ 0x1] n:0 pts:12 pts_time:12.5 pos:1\nfoo\n[Parsed_showinfo_1 @ 0x1] n:1 pts_time:40\n';
  assert.deepStrictEqual(C.parseSceneTimes(s), [12.5, 40]);
  assert.deepStrictEqual(C.parseSceneTimes(''), []);
  assert.deepStrictEqual(C.parseSceneTimes(undefined), []);
});

check('chooseKeyframes 第一張必為 0，最短間隔 5 秒內的候選略過', function () {
  assert.deepStrictEqual(C.chooseKeyframes([10, 11, 40], 100), [0, 10, 40, 70]);
});

check('超過 30 秒沒有候選就每 30 秒補一張，短影片不補', function () {
  assert.deepStrictEqual(C.chooseKeyframes([], 35.67), [0, 30]);
  assert.deepStrictEqual(C.chooseKeyframes([], 29), [0]);
  assert.deepStrictEqual(C.chooseKeyframes([], 90), [0, 30, 60]);
});

check('場景候選 0 或等於長度以上的時間被丟掉', function () {
  assert.deepStrictEqual(C.chooseKeyframes([0, 50, 200], 60), [0, 30, 50]);
});

check('maxSlides 上限：等距取樣並保留第一張', function () {
  const many = []; for (let i = 1; i < 500; i++) many.push(i * 6);
  const k = C.chooseKeyframes(many, 3000, { maxSlides: 20 });
  assert.strictEqual(k.length, 20);
  assert.strictEqual(k[0], 0);
  assert.ok(k.every((v, i) => i === 0 || v > k[i - 1]));
});

check('assignSegments 依開始時間分到投影片，最後一張延伸到影片結尾', function () {
  const segs = [{ start: 1, end: 2, text: 'a' }, { start: 31, end: 32, text: 'b' }, { start: 33, end: 34, text: 'c' }, { start: 70, end: 71, text: '' }];
  const sl = C.assignSegments([0, 30], segs, 60);
  assert.strictEqual(sl.length, 2);
  assert.strictEqual(sl[0].text, 'a');
  assert.strictEqual(sl[1].text, 'b c');
  assert.strictEqual(sl[1].end, 60);
  assert.strictEqual(sl[1].index, 2);
});

check('fmtTime 分秒與時', function () {
  assert.strictEqual(C.fmtTime(0), '00:00');
  assert.strictEqual(C.fmtTime(65.9), '01:05');
  assert.strictEqual(C.fmtTime(3725), '1:02:05');
});

check('transcriptLines 帶時間戳，過短的雜訊行略過', function () {
  const L = C.transcriptLines([{ start: 5, text: ' 嗨 大家好今天要分享的' }, { start: 9, text: 'ok' }]);
  assert.strictEqual(L.length, 1);
  assert.ok(L[0].startsWith('[00:05] '));
});

check('buildPlan 把三件事串起來', function () {
  const p = C.buildPlan([], 35.67, [{ start: 1, end: 2, text: '一段很長的逐字稿內容測試用文字' }]);
  assert.deepStrictEqual(p.keyTimes, [0, 30]);
  assert.strictEqual(p.slides.length, 2);
  assert.strictEqual(p.transcript.length, 1);
});

console.log('video_report_core: ' + n + ' 項通過');
