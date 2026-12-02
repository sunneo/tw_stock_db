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
  var KINDS = { start: 1, step: 1, loss: 1, eval: 1, done: 1, error: 1, anomaly: 1 };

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
      case 'start':
        return '開始訓練：共 ' + num(ev.total) + ' 步' +
          (ev.lr !== undefined ? '（學習率 ' + num(ev.lr) + '）' : '');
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
    var lines = [], lastStep = null, losses = [], logPath = '', dropped = 0, n = 0;
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!isObj(ev) || !KINDS[ev.kind]) { dropped++; continue; }
      if (ev.partial === true) { dropped++; continue; }   // 處理中的工具回應：不進對話
      n++;
      if (typeof ev.logPath === 'string' && ev.logPath) logPath = clamp(redact(ev.logPath), 200);
      if (ev.kind === 'step') { lastStep = ev; continue; }
      if (ev.kind === 'loss') { losses.push(ev); continue; }
      var line = lineFor(ev);
      if (line) lines.push(line);
    }
    // 損失只留「第一筆（基準）、最低、最後一筆」與總筆數，長訓練不會把摘要灌滿
    var head = [];
    if (lastStep) head.push(lineFor(lastStep));
    if (losses.length) {
      var first = losses[0], last = losses[losses.length - 1], min = null;
      losses.forEach(function (l) {
        if (isFinite(Number(l.loss)) && (min === null || Number(l.loss) < Number(min.loss))) min = l;
      });
      head.push(lineFor(first));
      if (min && min !== first && min !== last) head.push('最低損失：第 ' + num(min.step) + ' 步 ' + num(min.loss, 4));
      if (last !== first) head.push(lineFor(last));
      if (losses.length > 2) head.push('（損失紀錄共 ' + losses.length + ' 筆）');
    }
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
        var sum = summarize(batch);
        var msg = buildMessage(sum.text);
        sentAt.push(t);
        stats.sent++;
        o.send(msg, { view: sum.text, count: sum.count });   // view＝給 UI 折疊區看的摘要；msg＝給模型的完整訊息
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

  // 包住訓練迴圈（runCudaweb 這類：runFn(o) 回傳 Promise，o.onStep(rec) 每步回呼，rec={step,loss,ms}）。
  // 只「觀察」，不改變訓練：使用者原本的 onStep 先呼叫、它丟的例外照常往外丟；push 的例外一律吞掉。
  // 校準試跑（o.saveCheckpoint === false，例如 FA 的 TRIAL）不回報，避免把測速也當成訓練。
  //   opts.everySteps：每 N 步回報一次損失（預設 100；第 1 步一定回報）
  function instrumentRun(runFn, push, opts) {
    var every = opts && isFinite(opts.everySteps) && opts.everySteps > 0 ? Math.floor(opts.everySteps) : 100;
    var safe = function (ev) { try { push(ev); } catch (_) { /* 回饋失敗不影響訓練 */ } };
    return function (o) {
      if (!o || o.saveCheckpoint === false) return runFn(o);
      var job = isObj(o.job) ? o.job : {};
      var total = Number(job.steps);
      var first = null, userOnStep = o.onStep;
      safe({ kind: 'start', total: total, lr: job.lr });
      var wrapped = Object.assign({}, o, {
        onStep: function (rec) {
          if (typeof userOnStep === 'function') userOnStep(rec);   // 使用者的錯誤照常丟出
          try {
            if (!isObj(rec)) return;
            if (!isFinite(rec.loss)) { safe({ kind: 'anomaly', message: '第 ' + num(rec.step) + ' 步損失不是有限數值' }); return; }
            if (first === null) first = rec.loss;
            if (rec.step === 1 || rec.step % every === 0) {
              safe({ kind: 'loss', step: rec.step, total: total, loss: rec.loss, baseline: first });
            }
          } catch (_) { /* 回饋失敗不影響訓練 */ }
        }
      });
      var p;
      try { p = Promise.resolve(runFn(wrapped)); }
      catch (e) { safe({ kind: 'error', message: (e && e.message) || e }); throw e; }
      return p.then(function (res) {
        safe({ kind: 'done', step: res && res.step });
        return res;
      }, function (e) {
        safe({ kind: 'error', message: (e && e.message) || e });
        throw e;
      });
    };
  }

  // 在 UI 上畫折疊的一行「訓練回報（N 項）」，點開才看摘要。doc 可注入（測試用假 DOM）。
  function renderNode(doc, msg) {
    if (!doc || !isObj(msg) || msg._trainFeedback !== true) return null;
    var d = doc.createElement('details');
    d.className = 'fa-train-feedback';
    if (d.style) d.style.cssText = 'margin:6px 0 12px; max-width:95%; font-size:12px; opacity:0.85;';
    var s = doc.createElement('summary');
    s.textContent = '訓練回報（' + Number(msg._trainFeedbackN || 0) + ' 項）';
    var p = doc.createElement('pre');
    if (p.style) p.style.cssText = 'white-space:pre-wrap; margin:6px 0 0; font-size:12px;';
    p.textContent = toStr(msg._trainFeedbackView).slice(0, MAX_CHARS);   // 保留換行
    d.appendChild(s);
    d.appendChild(p);
    return d;
  }

  return {
    MAX_CHARS: MAX_CHARS,
    NEXT_STEP: NEXT_STEP,
    redact: redact,
    summarize: summarize,
    buildMessage: buildMessage,
    createFeedback: createFeedback,
    instrumentRun: instrumentRun,
    renderNode: renderNode
  };
}));
