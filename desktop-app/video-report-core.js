// 自動產生：由 build-assistant.js 從 renderer/video-report/ 產生（video_report_core.js），請改原檔，不要手改這個副本。
// video_report_core.js — 影片→逐字稿＋關鍵影格→投影片／文件的純函式核心（無 I/O，node 可測）。
// 規則（寫死在這裡，也寫在 docs/DESIGN.video-report.md）：
//  1. 關鍵影格候選：ffmpeg 場景變化分數 > SCENE_THRESHOLD 的時間點（由呼叫端用 ffmpeg 取得，這裡只解析）。
//  2. 0 秒一定是第一張。相鄰兩張間隔 < MIN_GAP_SEC 的候選略過（取較早的），避免一閃就換頁。
//  3. 任兩張之間若超過 MAX_GAP_SEC（30 秒）沒有任何候選，補一張固定間隔的影格（每 MAX_GAP_SEC 補一張）。
//     這是「場景變化」與「固定間隔」兩者的聯集：場景變化稀少的講課影片（實測 4-2 號影片 0.3 門檻零個變化）仍會每 30 秒有一張。
//     （使用者原話「取較少者」的解讀：不取兩者交集、不取其中較少的一種，而是「每 30 秒一張為底線、場景變化加上去」。）
//  4. 每張投影片 = 一個關鍵影格；投影片涵蓋 [該影格時間, 下一張時間)，逐字稿取「開始時間落在此區間」的段落。
//  5. 上限：最多 MAX_SLIDES 張；超過時保留等距取樣後的結果（不丟掉尾段），buildPlan 會標 capped:true。
//  6. 聲音段（2026-12-06 新增）：逐字稿段落中，停頓 ≥ VOICE_BLOCK_GAP_SEC（3 秒）開始的那一段，它的段首也是候選影格。
//     所以每個聲音段開始時，離它不超過 MIN_GAP_SEC（5 秒）一定有一張影格（較早的候選會先保留），講課畫面沒變化也會有投影片。
//     候選仍受第 2、3 條的間隔與上限約束。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCENE_THRESHOLD = 0.3;
  var MIN_GAP_SEC = 5;
  var MAX_GAP_SEC = 30;
  var MAX_SLIDES = 300;
  // 聲音段：段與段之間停頓 ≥ 這個秒數才算新的聲音段（段首才是候選影格）
  var VOICE_BLOCK_GAP_SEC = 3;

  // 解析 ffmpeg `-vf "select='gt(scene,T)',showinfo"` 的 stderr，取出每行 pts_time。
  function parseSceneTimes(stderr) {
    var out = [], re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g, m;
    while ((m = re.exec(String(stderr || ''))) !== null) {
      var t = parseFloat(m[1]);
      if (isFinite(t) && t >= 0) out.push(t);
    }
    return out;
  }

  // 聲音段開始：逐字稿段落中，與前一段的間隔 ≥ VOICE_BLOCK_GAP_SEC（或第一段）的那一段開始時間。
  // 連續講話（段與段之間停頓不到 VOICE_BLOCK_GAP_SEC）算同一個聲音段，只取段首。
  function voiceBlockStarts(segments, gapSec) {
    var gap = gapSec != null ? gapSec : VOICE_BLOCK_GAP_SEC;
    var segs = (segments || []).filter(function (s) { return isFinite(Number(s.start)); })
      .slice().sort(function (a, b) { return a.start - b.start; });
    var starts = [], lastEnd = null;
    segs.forEach(function (s) {
      var st = Number(s.start), en = isFinite(Number(s.end)) ? Number(s.end) : st;
      if (lastEnd === null || st - lastEnd >= gap) starts.push(st);
      lastEnd = Math.max(lastEnd === null ? en : lastEnd, en);
    });
    return starts;
  }

  // 依上面規則＋聲音段開始時間，決定關鍵影格時間（升冪、去重、第一張必為 0）。
  // 候選 ＝ 0 ∪ 場景變化 ∪ 聲音段開始。候選之間至少 MIN_GAP_SEC（較早的保留），超過 MAX_GAP_SEC 的空檔每 MAX_GAP_SEC 補一張。
  // 上限 MAX_SLIDES：超過時等距取樣到上限（這時部分聲音段可能沒有自己的影格；回傳值會附 capped:true）。
  function chooseKeyframes(sceneTimes, durationSec, opts) {
    var o = opts || {};
    var minGap = o.minGap != null ? o.minGap : MIN_GAP_SEC;
    var maxGap = o.maxGap != null ? o.maxGap : MAX_GAP_SEC;
    var maxSlides = o.maxSlides != null ? o.maxSlides : MAX_SLIDES;
    var dur = Math.max(0, Number(durationSec) || 0);
    var voice = (o.voiceStarts || []).filter(function (t) { return t > 0 && t < dur; });
    var cand = [0].concat((sceneTimes || []).filter(function (t) { return t > 0 && t < dur; })).concat(voice).sort(function (a, b) { return a - b; });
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

  // ===== 逐字稿優先（2026-12-07，內建與命令列共用同一個函式）=====
  // 投影片邊界由逐字稿段落決定，場景偵測只當無聲間隔的補充：
  //  a. 一個逐字稿段落（whisper 段）絕不拆到兩張投影片；換頁只發生在段落邊界。
  //  b. 一張投影片 = 一或多個完整段落；字數未超過 maxChars 就併入下一段，超過才換頁（不在句中切）。
  //  c. 太短的段落（字數 < minChars，例如只有一兩個字）不單獨成頁：併入目前這頁（它不會開新頁）。
  //  d. 投影片影格時間 ＝ 該頁第一個段落的起點（聲音開始的畫面）。
  //  e. 兩段之間（或段前、段尾）沒有聲音超過 maxGap（30 秒）就補無字影格，每 maxGap 一張；
  //     這種無聲間隔本身也是段落邊界（換頁）；
  //     傳入 sceneTimes 時，補的影格改用 ±maxGap/2 內最近的場景變化時間（清晰度較佳）。
  var SLIDE_MAX_CHARS = 160;
  var SLIDE_MIN_CHARS = 8;

  function textLen(s) { return String(s == null ? '' : s).replace(/\s+/g, '').length; }

  // 精細度三檔（使用者可選）：逐句＝每段一頁、不併短段；標準＝預設（SLIDE_MAX/MIN）；概要＝段落併大、頁數最少。
  // maxSec：每頁最多幾秒（預設值依真實逐字稿的實測決定，見 docs/REPORT.vr-regression.md）
  var DETAIL = {
    sentence: { maxChars: 160, minChars: 0, perUnit: true, maxSec: 30 },
    normal: { maxChars: SLIDE_MAX_CHARS, minChars: SLIDE_MIN_CHARS, perUnit: false, maxSec: 60 },
    summary: { maxChars: 400, minChars: 20, perUnit: false, maxSec: 120 }
  };

  // 把一段很長的文字切成每片 ≤ target 字：先按句（。！？!?；;.），句還太長就按空白（英文詞），再不行才按字硬切。
  // 只在「段落超過 2×maxChars 或超過 maxSec」時才用，所以正常的一句話不會被切。
  function splitPieces(text, target) {
    var sents = String(text).match(/[^。！？!?；;.]+[。！？!?；;.]*/g) || [String(text)];
    var pieces = [], cur = '';
    function push(x) { x = String(x || '').trim(); if (x) pieces.push(x); }
    sents.forEach(function (raw) {
      var sn = raw.trim();
      if (!sn) return;
      if (textLen(sn) > target) {
        push(cur); cur = '';
        var wc = '';
        sn.split(/\s+/).forEach(function (w) {
          if (textLen(w) > target) {
            push(wc); wc = '';
            for (var i = 0; i < w.length; i += target) push(w.slice(i, i + target));
            return;
          }
          var trial = wc ? wc + ' ' + w : w;
          if (textLen(trial) > target) { push(wc); wc = w; } else { wc = trial; }
        });
        push(wc);
        return;
      }
      var t2 = cur ? cur + ' ' + sn : sn;
      if (textLen(t2) > target) { push(cur); cur = sn; } else { cur = t2; }
    });
    push(cur);
    return pieces;
  }

  // 過長的段落（字數 > 2×maxChars，或時間 > maxSec）切成片段，時間依字數比例內插（片段時間仍首尾相接）
  function expandUnits(units, maxChars, maxSec) {
    var out = [];
    units.forEach(function (u) {
      var len = textLen(u.text), dur = u.end - u.start;
      var nChars = len > 2 * maxChars ? Math.ceil(len / maxChars) : 1;
      var nTime = maxSec !== null && dur > maxSec ? Math.ceil(dur / maxSec) : 1;
      var n = Math.max(nChars, nTime);
      if (n <= 1) { out.push(u); return; }
      var target = Math.max(1, Math.min(maxChars, Math.ceil(len / n)));
      var pieces = splitPieces(u.text, target);
      var total = pieces.reduce(function (a, x) { return a + textLen(x); }, 0) || 1, acc = 0;
      pieces.forEach(function (x) {
        var s0 = u.start + (u.end - u.start) * (acc / total);
        acc += textLen(x);
        var e0 = u.start + (u.end - u.start) * (acc / total);
        out.push({ start: s0, end: e0, text: x });
      });
    });
    return out;
  }

  var DETAIL_NAMES = ['sentence', 'normal', 'summary'];

  // opts：detail（sentence|normal|summary，沒給或不認得就 normal）、maxChars（每頁最多幾字，>0 才生效）、
  // maxSec（每頁最多幾秒，>0 才生效）、minChars／perUnit 可直接覆寫檔位的數字。
  function buildTranscriptPlan(segments, durationSec, opts) {
    var o = opts || {};
    var dur = Math.max(0, Number(durationSec) || 0);
    var det = DETAIL[o.detail] || DETAIL.normal;
    var maxChars = Number(o.maxChars) > 0 ? Number(o.maxChars) : det.maxChars;
    var minChars = o.minChars != null ? o.minChars : det.minChars;
    var perUnit = o.perUnit != null ? !!o.perUnit : det.perUnit;
    var maxSec = Number(o.maxSec) > 0 ? Number(o.maxSec) : (det.maxSec || null);
    var maxGap = o.maxGap != null ? o.maxGap : MAX_GAP_SEC;
    var scenes = (o.sceneTimes || []).map(Number).filter(function (t) { return isFinite(t) && t > 0 && (!dur || t < dur); })
      .sort(function (a, b) { return a - b; });
    var units = (segments || []).map(function (s) {
      var st = Number(s.start), en = isFinite(Number(s.end)) ? Number(s.end) : st;
      return { start: st, end: en, text: String(s.text == null ? '' : s.text).trim() };
    }).filter(function (u) { return isFinite(u.start) && u.start >= 0 && u.text && (!dur || u.start < dur); })
      .sort(function (a, b) { return a.start - b.start; });
    units = expandUnits(units, maxChars, maxSec);

    // 1) 段落分組：只在段落邊界換頁；超過 maxChars 且目前這頁與這段都不短才換頁
    var groups = [], cur = null;
    units.forEach(function (u) {
      var len = textLen(u.text);
      // 無聲超過 maxGap 也在段落邊界換頁（間隔裡補無字影格，見下）
      var silent = cur && u.start - cur.end > maxGap;
      var tooLong = maxSec !== null && cur && u.end - cur.start > maxSec;
      // 短段（< minChars）可以超出 maxChars，但最多到 maxChars + minChars（不會無限併）；頁首短於 minChars 一律接下一段（不留一字頁）
      var overflow = cur && !(cur.chars + len <= maxChars || cur.chars < minChars || (len < minChars && cur.chars + len <= maxChars + minChars));
      if (cur && (silent || perUnit || tooLong || overflow)) { groups.push(cur); cur = null; }
      if (!cur) cur = { start: u.start, end: u.end, chars: 0, parts: [] };
      cur.parts.push(u.text); cur.chars += len; cur.end = Math.max(cur.end, u.end);
    });
    if (cur) groups.push(cur);
    // 結尾的短頁（整支影片只有一段很短的話例外）併回前一頁，不留一字頁
    // 但併進去後若超過 maxSec 就不併（秒數上限是硬限制；這種情況會留下短尾頁）
    if (groups.length > 1 && groups[groups.length - 1].chars < minChars &&
        !(maxSec !== null && groups[groups.length - 1].end - groups[groups.length - 2].start > maxSec)) {
      var tailG = groups.pop(), prevG = groups[groups.length - 1];
      prevG.parts = prevG.parts.concat(tailG.parts); prevG.chars += tailG.chars; prevG.end = Math.max(prevG.end, tailG.end);
    }

    // 2) 無聲間隔補影格（from～to 之間每 maxGap 一張；有場景變化在 ±maxGap/2 內則改用它）
    var fills = [];
    var fill = function (from, to, atFrom) {
      var last = from;
      for (var t = atFrom ? from : from + maxGap; t < to; t += maxGap) {
        var pick = t, best = null;
        // 場景變化只能用一次且要在上一張補影格之後（不會重複同一時間點）
        scenes.forEach(function (s) {
          if (s > Math.max(from, last) && s < to && Math.abs(s - t) <= maxGap / 2 && (best === null || Math.abs(s - t) < Math.abs(best - t))) best = s;
        });
        if (best !== null) pick = best;
        pick = Math.round(pick * 1000) / 1000;
        fills.push(pick); last = pick;
      }
    };
    if (!groups.length) fill(0, dur, true);
    else {
      if (groups[0].start > maxGap) fill(0, groups[0].start, true);
      for (var i = 1; i < groups.length; i++) {
        if (groups[i].start - groups[i - 1].end > maxGap) fill(groups[i - 1].end, groups[i].start, false);
      }
      var lastEnd = groups[groups.length - 1].end;
      if (dur - lastEnd > maxGap) fill(lastEnd, dur, false);
    }

    // 3) 合併排序，算每頁區間 [起點, 下一頁起點)
    var items = groups.map(function (g) {
      return { start: Math.round(g.start * 1000) / 1000, end: g.end, text: g.parts.join(' '), frameOnly: false, units: g.parts.length };
    }).concat(fills.map(function (t) { return { start: t, end: t, text: '', frameOnly: true }; }));
    items.sort(function (a, b) { return a.start - b.start; });
    var slides = items.map(function (it, k, arr) {
      // 投影片時間範圍＝該頁實際段落的起點到終點（不是整段到下一頁）；無字影格與下一頁之間沒有段落，就到下一頁起點
      var nextStart = k + 1 < arr.length ? arr[k + 1].start : dur;
      var end = it.frameOnly ? nextStart : Math.max(it.start, Math.min(it.end, nextStart));
      return { index: k + 1, start: it.start, end: end, text: it.text, frameOnly: it.frameOnly, units: it.units || 0 };
    });
    return {
      durationSec: dur, keyTimes: slides.map(function (s) { return s.start; }), slides: slides,
      transcript: transcriptLines(segments), frameOnlySlides: fills.length, maxChars: maxChars, minChars: minChars, maxSec: maxSec, detail: DETAIL[o.detail] ? o.detail : 'normal'
    };
  }

  // 交給 python 端的計畫（JSON 可序列化）。聲音段開始一律當候選（見 chooseKeyframes）。
  function buildPlan(sceneTimes, durationSec, segments, opts) {
    var o = Object.assign({}, opts || {});
    if (!o.voiceStarts) o.voiceStarts = voiceBlockStarts(segments, o.voiceGapSec);
    var keys = chooseKeyframes(sceneTimes, durationSec, o);
    var maxSlides = o.maxSlides != null ? o.maxSlides : MAX_SLIDES;
    var voiceInRange = o.voiceStarts.filter(function (t) { return t > 0 && t < Number(durationSec || 0); }).length;
    return {
      durationSec: durationSec, keyTimes: keys, slides: assignSegments(keys, segments, durationSec), transcript: transcriptLines(segments),
      voiceBlocks: o.voiceStarts.length, capped: keys.length >= maxSlides && voiceInRange + 1 > maxSlides
    };
  }

  return {
    SCENE_THRESHOLD: SCENE_THRESHOLD, MIN_GAP_SEC: MIN_GAP_SEC, MAX_GAP_SEC: MAX_GAP_SEC, MAX_SLIDES: MAX_SLIDES, VOICE_BLOCK_GAP_SEC: VOICE_BLOCK_GAP_SEC,
    parseSceneTimes: parseSceneTimes, chooseKeyframes: chooseKeyframes, assignSegments: assignSegments, voiceBlockStarts: voiceBlockStarts,
    fmtTime: fmtTime, transcriptLines: transcriptLines, buildPlan: buildPlan, buildTranscriptPlan: buildTranscriptPlan,
    SLIDE_MAX_CHARS: SLIDE_MAX_CHARS, SLIDE_MIN_CHARS: SLIDE_MIN_CHARS, DETAIL_NAMES: DETAIL_NAMES, DETAIL: DETAIL
  };
});
