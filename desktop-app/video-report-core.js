// 自動產生：由 build-assistant.js 從 renderer/video-report/ 產生（video_report_core.js），請改原檔，不要手改這個副本。
// video_report_core.js — 影片→逐字稿＋關鍵影格→投影片／文件的純函式核心（無 I/O，node 可測）。
// 規則（寫死在這裡，也寫在 docs/DESIGN.video-report.md）：
//  1. 關鍵影格候選：ffmpeg 場景變化分數 > SCENE_THRESHOLD 的時間點（由呼叫端用 ffmpeg 取得，這裡只解析）。
//  2. 0 秒一定是第一張。相鄰兩張間隔 < MIN_GAP_SEC 的候選略過（取較早的），避免一閃就換頁。
//  3. 任兩張之間若超過 MAX_GAP_SEC（30 秒）沒有任何候選，補一張固定間隔的影格（每 MAX_GAP_SEC 補一張）。
//     這是「場景變化」與「固定間隔」兩者的聯集：場景變化稀少的講課影片（實測 4-2 號影片 0.3 門檻零個變化）仍會每 30 秒有一張。
//     （使用者原話「取較少者」的解讀：不取兩者交集、不取其中較少的一種，而是「每 30 秒一張為底線、場景變化加上去」。）
//  4. 每張投影片 = 一個關鍵影格；投影片涵蓋 [該影格時間, 下一張時間)，逐字稿取「開始時間落在此區間」的段落。
//  5. 上限：最多 MAX_SLIDES 張；超過時保留等距取樣後的結果（不丟掉尾段）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCENE_THRESHOLD = 0.3;
  var MIN_GAP_SEC = 5;
  var MAX_GAP_SEC = 30;
  var MAX_SLIDES = 300;

  // 解析 ffmpeg `-vf "select='gt(scene,T)',showinfo"` 的 stderr，取出每行 pts_time。
  function parseSceneTimes(stderr) {
    var out = [], re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g, m;
    while ((m = re.exec(String(stderr || ''))) !== null) {
      var t = parseFloat(m[1]);
      if (isFinite(t) && t >= 0) out.push(t);
    }
    return out;
  }

  // 依上面規則從場景時間點決定關鍵影格時間（升冪、去重、第一張必為 0）。
  function chooseKeyframes(sceneTimes, durationSec, opts) {
    var o = opts || {};
    var minGap = o.minGap != null ? o.minGap : MIN_GAP_SEC;
    var maxGap = o.maxGap != null ? o.maxGap : MAX_GAP_SEC;
    var maxSlides = o.maxSlides != null ? o.maxSlides : MAX_SLIDES;
    var dur = Math.max(0, Number(durationSec) || 0);
    var cand = [0].concat((sceneTimes || []).filter(function (t) { return t > 0 && t < dur; })).sort(function (a, b) { return a - b; });
    var picked = [];
    cand.forEach(function (t) {
      if (!picked.length || t - picked[picked.length - 1] >= minGap) picked.push(t);
    });
    // 補固定間隔影格：相鄰兩張超過 maxGap 就每 maxGap 補一張
    var filled = [];
    for (var i = 0; i < picked.length; i++) {
      filled.push(picked[i]);
      var end = i + 1 < picked.length ? picked[i + 1] : dur;
      for (var t2 = picked[i] + maxGap; end - t2 >= minGap && t2 < end; t2 += maxGap) filled.push(t2);
    }
    filled = filled.map(function (t) { return Math.round(t * 1000) / 1000; });
    if (filled.length > maxSlides) {
      // 等距取樣到上限，第一張仍是 0
      var step = (filled.length - 1) / (maxSlides - 1), keep = [];
      for (var k = 0; k < maxSlides; k++) keep.push(filled[Math.round(k * step)]);
      filled = keep.filter(function (v, idx, arr) { return idx === 0 || v !== arr[idx - 1]; });
    }
    return filled;
  }

  // 把 whisper 段落（{start,end,text}）依關鍵影格切成投影片。
  function assignSegments(keyTimes, segments, durationSec) {
    var dur = Number(durationSec) || 0;
    var segs = (segments || []).slice().sort(function (a, b) { return a.start - b.start; });
    return (keyTimes || []).map(function (start, i, arr) {
      var end = i + 1 < arr.length ? arr[i + 1] : dur;
      var text = segs.filter(function (s) { return s.start >= start && s.start < end; })
        .map(function (s) { return String(s.text || '').trim(); }).filter(Boolean).join(' ');
      return { index: i + 1, start: start, end: end, text: text };
    });
  }

  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(r) : p(m) + ':' + p(r);
  }

  // 逐字稿全文（docx 用）：每段一行，帶時間戳。
  function transcriptLines(segments) {
    return (segments || []).map(function (s) { return '[' + fmtTime(s.start) + '] ' + String(s.text || '').trim(); }).filter(function (l) { return l.length > 12; });
  }

  // 交給 python 端的計畫（JSON 可序列化）。
  function buildPlan(sceneTimes, durationSec, segments, opts) {
    var keys = chooseKeyframes(sceneTimes, durationSec, opts);
    return { durationSec: durationSec, keyTimes: keys, slides: assignSegments(keys, segments, durationSec), transcript: transcriptLines(segments) };
  }

  return {
    SCENE_THRESHOLD: SCENE_THRESHOLD, MIN_GAP_SEC: MIN_GAP_SEC, MAX_GAP_SEC: MAX_GAP_SEC, MAX_SLIDES: MAX_SLIDES,
    parseSceneTimes: parseSceneTimes, chooseKeyframes: chooseKeyframes, assignSegments: assignSegments,
    fmtTime: fmtTime, transcriptLines: transcriptLines, buildPlan: buildPlan
  };
});
