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

// 聲音段：每個聲音段開始都有影格（即使畫面沒變化）
check('voiceBlockStarts：停頓 ≥ 3 秒才開新段；連續講話只取段首', function () {
  const segs = [{ start: 10, end: 12 }, { start: 12.5, end: 14 }, { start: 20, end: 22 }, { start: 22.5, end: 23 }, { start: 40, end: 41 }];
  assert.deepStrictEqual(C.voiceBlockStarts(segs), [10, 20, 40]);
  assert.deepStrictEqual(C.voiceBlockStarts([]), []);
});

check('沒有任何場景變化的講課影片：每個聲音段開始都有影格（不超過 5 秒的誤差）', function () {
  const segs = [];
  for (let t = 0; t < 600; t += 20) segs.push({ start: t + 1, end: t + 10, text: 'x' });  // 每 20 秒一段講話，段間停頓 10 秒
  const p = C.buildPlan([], 600, segs);
  const keys = p.keyTimes;
  segs.forEach(function (s) {
    const near = keys.some(function (k) { return k <= s.start && s.start - k < C.MIN_GAP_SEC + 1e-9; });
    assert.ok(near, '聲音段 ' + s.start + ' 秒附近沒有影格');
  });
  assert.strictEqual(p.voiceBlocks, 30);
  assert.strictEqual(p.capped, false);
});

check('聲音段密集時影格間隔仍 ≥ 5 秒（較早的保留），段首都在 5 秒內有影格', function () {
  const segs = [];
  for (let t = 0; t < 100; t += 4) segs.push({ start: t, end: t + 1, text: 'y' }); // 每 4 秒就停頓不到 3 秒→同一段
  const p = C.buildPlan([], 100, segs);
  const diffs = p.keyTimes.slice(1).map(function (t, i) { return t - p.keyTimes[i]; });
  diffs.forEach(function (d) { assert.ok(d >= C.MIN_GAP_SEC - 1e-9, '間隔太近：' + d); });
});

check('影格上限：聲音段很多時不超過 MAX_SLIDES，並標 capped', function () {
  const segs = [];
  for (let t = 0; t < 4000; t += 8) segs.push({ start: t, end: t + 1, text: 'z' }); // 500 個聲音段（段間停頓 7 秒）
  const p = C.buildPlan([], 4000, segs);
  assert.ok(p.keyTimes.length <= C.MAX_SLIDES);
  assert.strictEqual(p.capped, true);
  assert.strictEqual(p.keyTimes[0], 0);
});

check('沒有逐字稿（靜音或失敗）時仍照舊：每 30 秒補一張', function () {
  const p = C.buildPlan([], 100, []);
  assert.deepStrictEqual(p.keyTimes, [0, 30, 60, 90]);
});

// ===== 逐字稿優先（buildTranscriptPlan）=====
const TLen = function (s) { return String(s).replace(/\s+/g, '').length; };

check('逐字稿優先：一段不拆到兩頁，換頁只在段落邊界', function () {
  const segs = [{ start: 0, end: 4, text: '甲'.repeat(100) }, { start: 4, end: 8, text: '乙'.repeat(100) }, { start: 8, end: 12, text: '丙'.repeat(30) }];
  const p = C.buildTranscriptPlan(segs, 12);
  // 100+100 > 160：第二段另起一頁；每頁文字都是完整段落
  assert.deepStrictEqual(p.slides.map(function (s) { return s.text; }), ['甲'.repeat(100), '乙'.repeat(100) + ' ' + '丙'.repeat(30)]);
  const joined = p.slides.map(function (s) { return s.text; }).join(' ');
  assert.strictEqual(joined, segs.map(function (s) { return s.text; }).join(' '));
});

check('逐字稿優先：太短的段落（一兩個字）併入相鄰，不單獨成頁', function () {
  const segs = [{ start: 0, end: 3, text: '今天天氣很好我們開始上課吧' }, { start: 3, end: 4, text: '嗯' }, { start: 4, end: 20, text: '甲'.repeat(150) }];
  const p = C.buildTranscriptPlan(segs, 30);
  assert.strictEqual(p.slides.length, 2);
  assert.ok(p.slides[0].text.indexOf('嗯') >= 0, '「嗯」應併入第一頁');
  assert.strictEqual(p.slides[1].text, '甲'.repeat(150));
});

check('逐字稿優先：影格時間＝該頁第一段的起點', function () {
  const segs = [{ start: 3.2, end: 5, text: '第一段內容比較長一些' }, { start: 5.5, end: 9, text: '第二段' }, { start: 40, end: 44, text: '甲'.repeat(170) }, { start: 44, end: 50, text: '乙乙乙乙乙乙乙乙乙' }];
  const p = C.buildTranscriptPlan(segs, 60);
  assert.strictEqual(p.slides[0].start, 3.2);
  // 9 秒到 40 秒之間無聲 31 秒 → 補一張無字影格於 39 秒（不是段落）
  assert.strictEqual(p.slides[1].start, 39);
  assert.strictEqual(p.slides[1].frameOnly, true);
  assert.strictEqual(p.slides[2].start, 40);
  assert.strictEqual(p.slides[2].text, '甲'.repeat(170));
  assert.strictEqual(p.slides[0].end, 39);
});

check('逐字稿優先：無一字頁（大量隨機長度段落，每張文字頁至少 minChars 字）', function () {
  const segs = []; let t = 0;
  for (let i = 0; i < 300; i++) {
    const len = (i * 37) % 23 + 1; // 1～23 字
    segs.push({ start: t, end: t + 1.5, text: '字'.repeat(len) }); t += 2;
  }
  const p = C.buildTranscriptPlan(segs, t);
  assert.ok(p.slides.length > 1);
  p.slides.forEach(function (s) { if (!s.frameOnly) assert.ok(TLen(s.text) >= C.SLIDE_MIN_CHARS, '頁 ' + s.index + ' 只有 ' + TLen(s.text) + ' 字'); });
  // 所有段落都在、順序不變
  assert.strictEqual(p.slides.map(function (s) { return s.text; }).filter(Boolean).join(' '), segs.map(function (s) { return s.text; }).join(' '));
});

check('逐字稿優先：無聲超過 30 秒才補影格（每 30 秒一張）；場景變化可挑時間點', function () {
  const segs = [{ start: 0, end: 5, text: '甲'.repeat(10) }, { start: 100, end: 105, text: '乙'.repeat(10) }];
  const p = C.buildTranscriptPlan(segs, 110);
  assert.deepStrictEqual(p.slides.map(function (s) { return s.start; }), [0, 35, 65, 95, 100]);
  assert.deepStrictEqual(p.slides.map(function (s) { return s.frameOnly; }), [false, true, true, true, false]);
  const q = C.buildTranscriptPlan(segs, 110, { sceneTimes: [50] });
  assert.deepStrictEqual(q.slides.map(function (s) { return s.start; }), [0, 50, 65, 95, 100]);
  // 沒有任何段落：仍每 30 秒一張（不假裝沒畫面）
  const e = C.buildTranscriptPlan([], 65);
  assert.deepStrictEqual(e.slides.map(function (s) { return s.start; }), [0, 30, 60]);
});

check('逐字稿優先：無聲間隔 ≤ 30 秒不補影格；段落數與逐字稿行數不變', function () {
  const segs = [{ start: 0, end: 4, text: '甲'.repeat(20) }, { start: 20, end: 24, text: '乙'.repeat(20) }];
  const p = C.buildTranscriptPlan(segs, 30);
  assert.strictEqual(p.frameOnlySlides, 0);
  assert.strictEqual(p.transcript.length, 2);
});

console.log('video_report_core: ' + n + ' 項通過');
