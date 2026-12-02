// 訓練結果 → AI 對話的回饋器（純函式核心，不碰 DOM、不做 I/O；node 與瀏覽器都能跑）。
// 設計見 desktop-app/docs/DESIGN.guided-training-feedback.md。
//
// 四個防護（對應使用者 2026-12-02 的零容忍清單）：
//   1. 訊息爆掉：摘要硬上限 MAX_CHARS 字元（含建議下一步），超過就截斷並寫「還有 N 項」；原始日誌從不進對話，只給路徑。
//   2. 自己中斷：AI 忙碌時只進佇列，絕不呼叫取消；忙碌結束才送（onIdle／flush）。
//   3. 中途工具回應外洩：partial（處理中）事件直接丟棄並計數；摘要只讀白名單欄位，自由文字先遮罩再截短。
//   4. 例外：任何例外被攔下，轉成一行「內部錯誤（已攔下）」，不丟堆疊、不中斷回合。
//
// 事件（已正規化，呼叫端負責把訓練狀態轉成這個形狀；欄位缺了就寫「未量」）：
//   { kind: 'step'|'loss'|'eval'|'done'|'error'|'anomaly', step, total, loss, baseline,
//     evalName, score, passed, message, logPath, partial }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.AiTrainFeedback = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_CHARS = 1500;        // 摘要＋建議下一步合計的硬上限（字元）
  var LINE_MAX = 160;          // 單行上限
  var MSG_HEAD = '[系統訊息·訓練回饋]';
  var NEXT_STEP = '建議的下一步（只回一個字母）：A 繼續訓練｜B 調參後重訓｜C 停止並評量';
  var KINDS = { step: 1, loss: 1, eval: 1, done: 1, error: 1, anomaly: 1 };

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }

  function toStr(v) { return v === null || v === undefined ? '' : String(v); }

  // 去掉控制字元、截短；只用在已遮罩的文字上。
  function clamp(s, n) {
    var t = toStr(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t;
  }

  // 遮罩：金鑰、token、密碼、信箱、使用者家目錄。進對話的任何自由文字都要過這裡。
  function redact(s) {
    var t = toStr(s);
    t = t.replace(/sk-[A-Za-z0-9_\-]{8,}/g, '[遮罩:金鑰]');
    t = t.replace(/(bearer\s+)[A-Za-z0-9._\-]+/gi, '$1[遮罩]');
    t = t.replace(/((?:api[_-]?key|access[_-]?token|token|secret|passwd|password|authorization)\s*[=:]\s*)\S+/gi, '$1[遮罩]');
    t = t.replace(/[A-Za-z]:[\\\/]+Users[\\\/]+[^\\\/\s]+/gi, '[家目錄]');
    t = t.replace(/[\w.+\-]+@[\w\-]+\.[\w.\-]+/g, '[遮罩:信箱]');
    return t;
  }

  function num(v, digits) {
    var n = Number(v);
    if (v === null || v === undefined || v === '' || !isFinite(n)) return '未量';
    return digits === undefined ? String(n) : n.toFixed(digits);
  }

  // 單一事件 → 一行。只讀白名單欄位；不讀 raw、log、stack 等任何其他欄位。
  function lineFor(ev) {
    switch (ev.kind) {
      case 'step':
        return '進度：第 ' + num(ev.step) + '/' + num(ev.total) + ' 步';
      case 'loss':
        return '損失：第 ' + num(ev.step) + ' 步 ' + num(ev.loss, 4) +
          '（基準 ' + num(ev.baseline, 4) + '）';
      case 'eval':
        return '評量 ' + clamp(redact(ev.evalName || '未命名'), 40) + '：' + num(ev.score, 3) +
          (ev.passed === false ? '（未過）' : ev.passed === true ? '（通過）' : '');
      case 'done':
        return '訓練完成' + (isFinite(Number(ev.step)) ? '（' + num(ev.step) + ' 步）' : '');
      case 'error':
        return '失敗：' + clamp(redact(ev.message), 120);
      case 'anomaly':
        return '異常：' + clamp(redact(ev.message), 120);
      default:
        return null;
    }
  }

  // 把一批事件壓成緊湊摘要。回傳 { text, count, dropped }，text 長度 ≤ maxChars。
  // 只保留每種的最後一筆進度／損失，評量與失敗／異常全數列出（各自截短）。
  function summarize(events, opts) {
    var o = opts || {};
    var max = isFinite(o.maxChars) ? o.maxChars : MAX_CHARS;
    var list = Array.isArray(events) ? events : [];
    var lines = [], lastStep = null, lastLoss = null, logPath = '', dropped = 0, n = 0;
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!isObj(ev) || !KINDS[ev.kind]) { dropped++; continue; }
      if (ev.partial === true) { dropped++; continue; }   // 處理中的工具回應：不進對話
      n++;
      if (typeof ev.logPath === 'string' && ev.logPath) logPath = clamp(redact(ev.logPath), 200);
      if (ev.kind === 'step') { lastStep = ev; continue; }
      if (ev.kind === 'loss') { lastLoss = ev; continue; }
      var line = lineFor(ev);
      if (line) lines.push(line);
    }
    var head = [];
    if (lastStep) head.push(lineFor(lastStep));
    if (lastLoss) head.push(lineFor(lastLoss));
    var all = head.concat(lines);
    if (logPath) all.push('完整日誌（不進對話）：' + logPath);
    return { text: fit(all, max), count: n, dropped: dropped };
  }

  // 依序裝行；放不下的整行略過，末尾寫「還有 N 項」。保證 ≤ max。
  var TAIL_RESERVE = 24;   // 留給「…還有 N 項（略）」的字元數
  function fit(lines, max) {
    var out = [], used = 0;
    for (var i = 0; i < lines.length; i++) {
      var cost = lines[i].length + 1;
      if (used + cost > max - TAIL_RESERVE) break;
      out.push(lines[i]); used += cost;
    }
    if (out.length === lines.length) {
      var all = out.join('\n');
      return all.length > max ? all.slice(0, max) : all;
    }
    var s = out.concat(['…還有 ' + (lines.length - out.length) + ' 項（略）']).join('\n');
    return s.length > max ? s.slice(0, max) : s;
  }

  // 組成要送進對話的完整訊息（摘要＋封閉選項），整體 ≤ MAX_CHARS。
  function buildMessage(summary, maxChars) {
    var max = isFinite(maxChars) ? maxChars : MAX_CHARS;
    var budget = max - MSG_HEAD.length - NEXT_STEP.length - 2;
    var body = summary;
    if (body.length > budget) body = fit(body.split('\n'), Math.max(0, budget));
    var msg = MSG_HEAD + '\n' + body + '\n' + NEXT_STEP;
    return msg.length > max ? msg.slice(0, max) : msg;
  }

  // 建立回饋器。
  //   opts.send(text)        送進 AI 對話（僅在 AI 閒置時呼叫）
  //   opts.isBusy()          AI 回合是否進行中（true 只排隊，不呼叫任何取消）
  //   opts.maxPerMinute      每分鐘最多送幾則（預設 6）
  //   opts.now() / opts.schedule(fn, ms)  可注入，測試用
  //   opts.onError(text)     內部錯誤的一行文字（預設忽略）
  function createFeedback(opts) {
    var o = Object.assign({
      send: function () {}, isBusy: function () { return false; }, maxPerMinute: 6,
      windowMs: 60000, maxQueue: 500, dedupeSize: 200, coalesceMs: 1000,
      now: function () { return Date.now(); },
      schedule: function (fn, ms) { return setTimeout(fn, ms); },
      onError: function () {}
    }, opts || {});
    var queue = [], seen = [], seenSet = Object.create(null), sentAt = [];
    var stats = { pushed: 0, deduped: 0, partialDropped: 0, queueDropped: 0, sent: 0, throttled: 0, errors: 0 };
    var timer = null;

    // 只排一個計時器：同一段時間內湧入的事件合併成一次 pump（一則訊息）。
    function arm(ms) {
      if (timer) return;
      timer = o.schedule(function () { timer = null; pump(); }, Math.max(1, ms));
    }

    function internalError(e) {
      stats.errors++;
      // 只取第一行：堆疊（at …）與多行內容不進對話
      var first = toStr(e && e.message ? e.message : e).split(/\r?\n/)[0];
      var t = '[訓練回饋] 內部錯誤（已攔下）：' + clamp(redact(first), 120);
      try { o.onError(t); } catch (_) { /* 連回報都失敗就只計數 */ }
    }

    function keyOf(ev) {
      return [ev.kind, ev.step, ev.total, ev.loss, ev.evalName, ev.score, ev.passed, ev.message, ev.logPath]
        .map(toStr).join('|');
    }

    function remember(k) {
      seen.push(k); seenSet[k] = true;
      if (seen.length > o.dedupeSize) { delete seenSet[seen.shift()]; }
    }

    // 對外：推入一個事件。任何例外都被攔下；不會丟出。
    function push(ev) {
      try {
        stats.pushed++;
        if (!isObj(ev) || !KINDS[ev.kind]) { stats.partialDropped++; return false; }
        if (ev.partial === true) { stats.partialDropped++; return false; }
        var k = keyOf(ev);
        if (seenSet[k]) { stats.deduped++; return false; }   // 重送的相同事件
        remember(k);
        if (queue.length >= o.maxQueue) { queue.shift(); stats.queueDropped++; }
        queue.push({ ev: ev });
        if (!o.isBusy()) arm(o.coalesceMs);   // 忙碌時只排隊，等 onIdle
        return true;
      } catch (e) { internalError(e); return false; }
    }

    // 嘗試送出佇列（合併成一則）。忙碌或超過節流就留在佇列。
    function pump() {
      try {
        if (!queue.length) return false;
        if (o.isBusy()) return false;                           // 不打斷目前回合
        var t = o.now();
        sentAt = sentAt.filter(function (x) { return t - x < o.windowMs; });
        if (sentAt.length >= o.maxPerMinute) {
          stats.throttled++;
          arm(o.windowMs - (t - sentAt[0]));
          return false;
        }
        var batch = queue.splice(0, queue.length).map(function (x) { return x.ev; });
        var msg = buildMessage(summarize(batch).text);
        sentAt.push(t);
        stats.sent++;
        o.send(msg);
        return true;
      } catch (e) { internalError(e); return false; }
    }

    return {
      push: push,
      flush: pump,        // AI 回合結束時呼叫
      onIdle: pump,
      pending: function () { return queue.length; },
      stats: function () { return Object.assign({}, stats); }
    };
  }

  return {
    MAX_CHARS: MAX_CHARS,
    NEXT_STEP: NEXT_STEP,
    redact: redact,
    summarize: summarize,
    buildMessage: buildMessage,
    createFeedback: createFeedback
  };
}));
