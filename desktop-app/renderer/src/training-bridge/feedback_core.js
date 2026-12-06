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
  var NEXT_STEP = '建議的下一步（只回一個字母）：A 繼續訓練｜B 調參後重訓｜C 停止並評量。回覆使用者時不要提內部 id（rpt_ 開頭的代號），改說「第幾次訓練」「剛才那次」。';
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
    var lines = [], pre = [], lastStep = null, losses = [], logPath = '', dropped = 0, n = 0;
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!isObj(ev) || !KINDS[ev.kind]) { dropped++; continue; }
      if (ev.partial === true) { dropped++; continue; }   // 處理中的工具回應：不進對話
      n++;
      if (typeof ev.logPath === 'string' && ev.logPath) logPath = clamp(redact(ev.logPath), 200);
      if (ev.kind === 'step') { lastStep = ev; continue; }
      if (ev.kind === 'loss') { losses.push(ev); continue; }
      var line = lineFor(ev);
      if (ev.kind === 'start' && line) pre.push(line);
      else if (line) lines.push(line);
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
    var all = pre.concat(head, lines);
    if (logPath) all.push('完整日誌（不進對話）：' + logPath);
    return { text: fit(all, max, o.tail), count: n, dropped: dropped };
  }

  // 依序裝行；放不下的整行略過，末尾寫「還有 N 項」。保證 ≤ max。
  var TAIL_RESERVE = 24;   // 留給「…還有 N 項（略）」的字元數
  function fit(lines, max, tail) {
    var word = tail || '（略）';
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
    var s = out.concat(['…還有 ' + (lines.length - out.length) + ' 項' + word]).join('\n');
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
      return [ev.job, ev.kind, ev.step, ev.total, ev.loss, ev.evalName, ev.score, ev.passed, ev.message, ev.logPath]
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
        // 有 report（訊息庫）就由它產生摘要＋分頁；失敗或沒有就退回單純摘要。
        var rep = null;
        if (typeof o.report === 'function') { try { rep = o.report(batch) || null; } catch (_) { rep = null; } }
        var sum = summarize(batch);
        var text = rep && typeof rep.summaryText === 'string' ? rep.summaryText : sum.text;
        var msg = buildMessage(text);
        sentAt.push(t);
        stats.sent++;
        o.send(msg, { view: rep && typeof rep.viewText === 'string' ? rep.viewText : text, count: rep ? rep.items : sum.count, reportId: rep ? rep.reportId : null, messageId: rep ? rep.messageId : null });   // view＝給 UI 的摘要；msg＝給模型的完整訊息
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
  function renderNode(doc, msg, opts) {
    if (!doc || !isObj(msg) || msg._trainFeedback !== true) return null;
    var o = opts || {};
    var unread = Number(o.unread) || 0;
    var b = doc.createElement('button');
    b.className = 'fa-train-feedback';
    b.textContent = unread > 0 ? '訓練回報：' + unread + ' 則新訊息' : '訓練回報（已讀）';
    b.setAttribute('aria-label', unread > 0 ? '訓練回報，未讀 ' + unread + ' 則，點開通知中心' : '訓練回報，已讀，點開通知中心');
    b.onclick = function () { if (typeof o.onOpen === 'function') o.onOpen(); };
    return b;
  }

  // ── 分頁（第 5 項）：完整內容不截掉，切成每頁 ≤ PAGE_MAX 的頁，AI 用 readPage 逐頁讀 ──
  var PAGE_MAX = 1500;          // 每一頁（含頁首）的硬上限（字元）
  var PAGE_HEAD_ROOM = 60;      // 頁首預留："[第 999999/999999 頁；還有 999999 頁未讀]\n"
  var BODY_MAX = PAGE_MAX - PAGE_HEAD_ROOM;
  var FULL_LINE_MAX = 4000;     // 單一事件在完整內容裡的上限（超過只在完整內容截，並在行尾註明）
  var SUMMARY_BUDGET = MAX_CHARS - MSG_HEAD.length - NEXT_STEP.length - 2;

  // 完整（不壓縮）的一行：只讀白名單欄位；自由文字先遮罩。
  function lineFull(ev) {
    if (!isObj(ev) || !KINDS[ev.kind] || ev.partial === true) return null;
    if (ev.kind === 'error' || ev.kind === 'anomaly') {
      var first = toStr(ev.message).split(String.fromCharCode(10))[0];
      var body = redact(first);
      var cut = body.length > FULL_LINE_MAX;
      return (ev.kind === 'error' ? '失敗：' : '異常：') + body.slice(0, FULL_LINE_MAX) + (cut ? '…（已截，原文見日誌）' : '');
    }
    if (ev.kind === 'eval') {
      return '評量 ' + redact(toStr(ev.evalName || '未命名')).slice(0, 300) + '：' + num(ev.score, 4) +
        (ev.passed === false ? '（未過）' : ev.passed === true ? '（通過）' : '');
    }
    return lineFor(ev);
  }

  // 行 → 項目（超過 budget 的一行切成多段，段 k>0 的 cont=true：與前一段直接相接、中間沒有換行）。
  function paginate(lines, budget) {
    var b = budget > 0 ? budget : BODY_MAX;
    var items = [];
    for (var i = 0; i < lines.length; i++) {
      var s = toStr(lines[i]);
      if (s.length <= b) { items.push({ text: s, cont: false }); continue; }
      for (var k = 0; k < s.length; k += b) items.push({ text: s.slice(k, k + b), cont: k > 0 });
    }
    return items;
  }

  // 項目 → 頁（每頁正文 ≤ budget；不拆項目，除非單一段本身就超過）。
  function packPages(items, budget) {
    var b = budget > 0 ? budget : BODY_MAX;
    var pages = [], cur = [], used = 0;
    items.forEach(function (it) {
      var sep = cur.length && !it.cont ? 1 : 0;
      if (cur.length && used + sep + it.text.length > b) { pages.push(cur); cur = []; used = 0; sep = 0; }
      used += sep + it.text.length;
      cur.push(it);
    });
    if (cur.length) pages.push(cur);
    return pages;
  }

  // 一頁的正文（項目之間用換行，cont 段不加換行）。
  function bodyOf(items) {
    var out = '';
    for (var i = 0; i < items.length; i++) {
      if (i > 0 && !items[i].cont) out += String.fromCharCode(10);
      out += items[i].text;
    }
    return out;
  }

  // 整頁文字：頁首（第幾頁、還有幾頁未讀）＋正文；保證 ≤ PAGE_MAX。
  function renderPage(items, p, n, unread) {
    var head = '[第 ' + p + '/' + n + ' 頁' + (unread > 0 ? '；還有 ' + unread + ' 頁未讀' : '；已全部讀過') + ']' + String.fromCharCode(10);
    var text = head + bodyOf(items);
    return text.length > PAGE_MAX ? text.slice(0, PAGE_MAX) : text;
  }

  // 由項目還原完整文字（測試與核對用）。
  function rebuildFromPages(pages) {
    var all = [];
    pages.forEach(function (pg) { pg.forEach(function (it) { all.push(it); }); });
    return bodyOf(all);
  }

  function fail(code, message, pages) {
    return { ok: false, error: { code: code, message: message, pages: pages === undefined ? null : pages } };
  }

  // ── 訊息庫（第 6 項）：訓練事件的落點；完整內容的分頁與 AI 的 readPage 共用同一份資料 ──
  //   opts.max：保留則數（預設 200）；超過就丟掉最舊的「已讀」，沒有已讀才丟最舊的，並計數 dropped。
  //   opts.io：選用的磁碟介面 { write(id,str), read(id)→str|null, remove(id) }；沒有就放記憶體。
  function createStore(opts) {
    var o = Object.assign({ max: 200, io: null, now: function () { return Date.now(); }, idPrefix: 'rpt' }, opts || {});
    var seq = 0, dropped = 0, msgs = [], reports = Object.create(null), seen = Object.create(null), listeners = [];
    function notify() { listeners.slice().forEach(function (fn) { try { fn(); } catch (_) { /* 監聽者出錯不影響資料 */ } }); }
    function getRec(id) {
      if (typeof id !== 'string') return null;
      if (reports[id]) return reports[id];
      if (o.io) { try { var raw = o.io.read(id); if (raw) return JSON.parse(raw); } catch (_) { /* 讀不到就當不存在 */ } }
      return null;
    }
    function putRec(id, rec) {
      if (o.io) o.io.write(id, JSON.stringify(rec));
      else reports[id] = rec;
    }
    function dropRec(id) {
      delete reports[id]; delete seen[id];
      if (o.io && typeof o.io.remove === 'function') { try { o.io.remove(id); } catch (_) { /* 刪不掉就留著 */ } }
    }
    function evict() {
      while (msgs.length > o.max) {
        var idx = -1;
        for (var i = 0; i < msgs.length; i++) { if (msgs[i].read) { idx = i; break; } }
        if (idx < 0) idx = 0;
        var gone = msgs.splice(idx, 1)[0];
        dropRec(gone.reportId);
        dropped++;
      }
    }

    // 一批事件 → 一則訊息＋一份完整內容。回傳 { reportId, messageId, summaryText, pages, items, perPage }；沒有可顯示的項目回傳 null。
    // 來源：{kind:'training-service'|'ai'|'user'|'system', name, jobId?}
    var SOURCE_KINDS = { 'training-service': 1, ai: 1, user: 1, system: 1 };
    function normSource(s) {
      var src = isObj(s) ? s : {};
      var kind = SOURCE_KINDS[src.kind] ? src.kind : 'system';
      var out = { kind: kind, name: clamp(redact(toStr(src.name)), 80) };
      if (src.jobId) out.jobId = clamp(redact(toStr(src.jobId)), 64);
      return out;
    }
    // 沒有指定來源時，從事件的工作代號推出「訓練服務：工作名稱」
    function sourceFromEvents(list) {
      for (var i = 0; i < list.length; i++) {
        var ev = list[i];
        if (isObj(ev) && typeof ev.job === 'string' && ev.job) return normSource({ kind: 'training-service', name: ev.job, jobId: ev.job });
      }
      return normSource({ kind: 'system', name: '訓練回報' });
    }
    // 共用的寫入路徑：分頁、摘要、訊息一則。summaryFor(id, N, M) 回傳這則的摘要文字。
    function commitMessage(lines, summaryFor, meta) {
      seq++;
      var id = o.idPrefix + '_' + seq.toString(36) + '_' + (Number(o.now()) % 1000000).toString(36);
      var items = paginate(lines, BODY_MAX);
      var pages = packPages(items, BODY_MAX);
      var N = pages.length, M = 0;
      pages.forEach(function (pg) { if (pg.length > M) M = pg.length; });
      var sums = summaryFor(id, N, M);
      var summaryText = typeof sums === 'string' ? sums : sums.view;   // 使用者看到的（不含內部代號）
      var modelText = typeof sums === 'string' ? sums : sums.model;   // 給模型的（含完整內容代號）
      putRec(id, { pages: pages, n: lines.length, N: N, M: M });
      var m = {
        id: 'msg_' + seq, reportId: id, time: Number(o.now()),
        type: meta.type, status: meta.status, source: meta.source, replyTo: meta.replyTo || null,
        read: false, summary: summaryText, pages: N, items: lines.length,
        errors: meta.errors || 0, anomalies: meta.anomalies || 0
      };
      msgs.push(m);
      evict();
      notify();
      return { reportId: id, messageId: m.id, summaryText: modelText, viewText: summaryText, pages: N, items: lines.length, perPage: M };
    }

    // 一批訓練事件 → 一則訊息＋一份完整內容。meta 可帶 {source, replyTo}。沒有可顯示的項目回傳 null。
    function addReport(events, meta) {
      var list = Array.isArray(events) ? events : [];
      var lines = [], errs = 0, anomalies = 0, done = false;
      list.forEach(function (ev) {
        var l = lineFull(ev);
        if (l === null) return;
        lines.push(l);
        if (ev.kind === 'error') errs++;
        if (ev.kind === 'anomaly') anomalies++;
        if (ev.kind === 'done') done = true;
      });
      if (!lines.length) return null;
      var m0 = isObj(meta) ? meta : {};
      var source = m0.source ? normSource(m0.source) : sourceFromEvents(list);
      return commitMessage(lines, function (id, N, M) {
        var NL = String.fromCharCode(10);
        // 給模型：含完整內容代號（模型要用 read_training_page 讀）
        var footerModel = '完整內容代號：' + id + '；共 ' + N + ' 頁、' + lines.length + ' 項，每頁最多 ' + M + ' 項（末頁可能較少）。' + NL +
          '尚未讀取：還有 ' + N + ' 頁未讀（用 read_training_page("' + id + '", 頁碼) 讀取第 1 到 ' + N + ' 頁）。';
        // 給使用者看：不含內部代號
        var footerView = '共 ' + N + ' 頁、' + lines.length + ' 項（每頁最多 ' + M + ' 項，末頁可能較少）。' + NL +
          '尚未讀取：還有 ' + N + ' 頁未讀（點開後可逐頁閱讀）。';
        var sumM = summarize(list, { maxChars: SUMMARY_BUDGET - footerModel.length - 1, tail: '（其餘見下方完整內容）' }).text;
        var sumV = summarize(list, { maxChars: SUMMARY_BUDGET - footerView.length - 1, tail: '（其餘見完整內容）' }).text;
        var model = (sumM ? sumM + NL : '') + footerModel;
        var view = (sumV ? sumV + NL : '') + footerView;
        return { model: model.slice(0, SUMMARY_BUDGET), view: view.slice(0, SUMMARY_BUDGET) };
      }, {
        type: errs ? 'error' : anomalies ? 'anomaly' : 'training',
        status: errs ? 'failed' : done ? 'done' : 'running',
        source: source, replyTo: typeof m0.replyTo === 'string' ? m0.replyTo : null,
        errors: errs, anomalies: anomalies
      });
    }

    // 一則「摘要與決定」（AI 的下一步、使用者的回覆）。只收文字，不收工具的原始回應；上限同摘要。
    // opts：{source:{kind:'ai'|'user',name}, replyTo, text, type?}
    function addNote(opts) {
      var o2 = isObj(opts) ? opts : {};
      var text = redact(toStr(o2.text)).replace(/rpt_[0-9a-z_]+/g, '（內部代號）').slice(0, SUMMARY_BUDGET);   // 保留換行，只截長度；內部代號不給使用者看
      if (!text) return null;
      var source = normSource(o2.source || { kind: 'ai', name: 'AI' });
      return commitMessage([text], function () { return text; }, {
        type: o2.type === 'decision' || !o2.type ? 'decision' : toStr(o2.type),
        status: o2.status === 'failed' ? 'failed' : 'done', source: source, replyTo: typeof o2.replyTo === 'string' ? o2.replyTo : null
      });
    }

    // 大段文字（例如 10 MB 的日誌或輸出）：不截每一行，只分頁；摘要與提示只放開頭一小段。上限 MAX_TEXT 字元。
    var MAX_TEXT = 12 * 1024 * 1024;
    function addText(text, meta) {
      var m0 = isObj(meta) ? meta : {};
      var full = toStr(text);
      var truncated = full.length > MAX_TEXT;
      if (truncated) full = full.slice(0, MAX_TEXT);
      var NL2 = String.fromCharCode(10);
      var lines = full.split(NL2);
      if (truncated) lines.push('（已截到 ' + MAX_TEXT + ' 字元，其餘未保存）');
      if (!lines.length || !full) return null;
      var source = m0.source ? normSource(m0.source) : normSource({ kind: 'system', name: '長文字' });
      var head = redact(full.slice(0, 200).replace(/s+/g, ' '));
      return commitMessage(lines, function (id, N, M) {
        var footerModel = '完整內容代號：' + id + '；共 ' + N + ' 頁。' + NL2 + '尚未讀取：還有 ' + N + ' 頁未讀（用 read_training_page("' + id + '", 頁碼) 讀取第 1 到 ' + N + ' 頁）。';
        var footerView = '共 ' + N + ' 頁（點開後可逐頁閱讀）。' + NL2 + '尚未讀取：還有 ' + N + ' 頁未讀。';
        var model = head + (full.length > 200 ? '…' : '') + NL2 + footerModel;
        var view = head + (full.length > 200 ? '…' : '') + NL2 + footerView;
        return { model: model.slice(0, SUMMARY_BUDGET), view: view.slice(0, SUMMARY_BUDGET) };
      }, { type: toStr(m0.type) || 'training', status: 'done', source: source, replyTo: typeof m0.replyTo === 'string' ? m0.replyTo : null });
    }

    // AI 與使用者共用：讀一頁。永遠回傳結構化結果，不拋出。
    function readPage(id, p) {
      try {
        var rec = getRec(id);
        if (!rec) return fail('UNKNOWN_REPORT', '沒有這份完整內容代號：' + toStr(id).slice(0, 80), null);
        var N = rec.pages.length;
        if (typeof p !== 'number' || !isFinite(p) || Math.floor(p) !== p) return fail('BAD_PAGE', '頁碼要是整數（1 到 ' + N + '）', N);
        if (p < 1 || p > N) return fail('PAGE_OUT_OF_RANGE', '頁碼 ' + p + ' 超出範圍（1 到 ' + N + '）', N);
        var s = seen[id] || (seen[id] = Object.create(null));
        s[p] = true;
        var unread = N - Object.keys(s).length;
        var items = rec.pages[p - 1];
        return { ok: true, id: id, page: p, pages: N, unreadPages: unread, items: items, text: renderPage(items, p, N, unread) };
      } catch (e) {
        return fail('INTERNAL', '讀取失敗（已攔下）', null);
      }
    }

    // 持久化（與 FA 聊天紀錄相同：存進 localStorage）。withPages=false：只存訊息，給超過容量時的退路。
    function snapshot(opts2) {
      var withPages = !(opts2 && opts2.withPages === false);
      var reps = {}, sn = {};
      if (withPages) Object.keys(reports).forEach(function (id) { reps[id] = reports[id]; });
      Object.keys(seen).forEach(function (id) { sn[id] = Object.keys(seen[id]); });
      return { v: 1, seq: seq, dropped: dropped, withPages: withPages,
        messages: msgs.map(function (m) { return Object.assign({}, m); }), reports: reps, seen: sn };
    }
    // 還原：格式不對就回傳 false 且不動現有資料；不拋出。
    function restore(snap) {
      try {
        if (!isObj(snap) || snap.v !== 1 || !Array.isArray(snap.messages)) return false;
        var ms = snap.messages.filter(function (m) { return isObj(m) && typeof m.id === 'string' && typeof m.reportId === 'string'; }).slice(-o.max);
        var next = ms.map(function (m) {
          return { id: m.id, reportId: m.reportId, time: Number(m.time) || 0, type: toStr(m.type), status: toStr(m.status),
            read: m.read === true, summary: toStr(m.summary), pages: Number(m.pages) || 0, items: Number(m.items) || 0,
            errors: Number(m.errors) || 0, anomalies: Number(m.anomalies) || 0,
            source: normSource(m.source), replyTo: typeof m.replyTo === 'string' ? m.replyTo : null };
        });
        var maxId = next.reduce(function (mx, m) { var k = Number(String(m.id).slice(4)); return isFinite(k) && k > mx ? k : mx; }, 0);
        var nextReports = Object.create(null), nextSeen = Object.create(null);
        var reps = isObj(snap.reports) ? snap.reports : {};
        next.forEach(function (m) { var rec = reps[m.reportId]; if (isObj(rec) && Array.isArray(rec.pages)) nextReports[m.reportId] = rec; });
        var sn = isObj(snap.seen) ? snap.seen : {};
        Object.keys(sn).forEach(function (id) {
          if (nextReports[id] && Array.isArray(sn[id])) { nextSeen[id] = Object.create(null); sn[id].forEach(function (p) { nextSeen[id][p] = true; }); }
        });
        msgs = next; reports = nextReports; seen = nextSeen;
        seq = Math.max(Number(snap.seq) || 0, maxId);
        dropped = Number(snap.dropped) || 0;
        notify();
        return true;
      } catch (e) { return false; }
    }
    function listMessages() { return msgs.slice().reverse().map(function (m) { return Object.assign({}, m); }); }
    function unreadCount() { var n = 0; msgs.forEach(function (m) { if (!m.read) n++; }); return n; }
    function markRead(mid) {
      var hit = false;
      msgs.forEach(function (m) { if (m.id === mid && !m.read) { m.read = true; hit = true; } });
      if (hit) notify();
      return hit;
    }
    function markAllRead() {
      var n = 0;
      msgs.forEach(function (m) { if (!m.read) { m.read = true; n++; } });
      if (n) notify();
      return n;
    }
    function onChange(fn) {
      listeners.push(fn);
      return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    }
    function stats() { return { count: msgs.length, unread: unreadCount(), dropped: dropped, reports: Object.keys(reports).length }; }
    return { addReport: addReport, addNote: addNote, addText: addText, readPage: readPage, listMessages: listMessages, unreadCount: unreadCount,
      markRead: markRead, markAllRead: markAllRead, onChange: onChange, stats: stats,
      snapshot: snapshot, restore: restore };
  }

  // 未讀數顯示：0→空（隱藏）；1..99→數字；>99→「99+」。
  function badgeText(n) {
    var k = Number(n) || 0;
    if (k <= 0) return '';
    return k > 99 ? '99+' : String(k);
  }

  // 虛擬捲動：算出要畫的 [start, end) 範圍（上下各多畫 overscan 列）。
  function visibleRange(o) {
    var total = Math.max(0, Number(o.total) || 0);
    var rowH = Math.max(1, Number(o.rowH) || 1);
    var vh = Math.max(0, Number(o.viewportH) || 0);
    var st = Math.max(0, Number(o.scrollTop) || 0);
    var ov = o.overscan === undefined ? 3 : Math.max(0, Number(o.overscan) || 0);
    var start = Math.min(total, Math.max(0, Math.floor(st / rowH) - ov));
    var end = Math.min(total, Math.ceil((st + vh) / rowH) + ov);
    return { start: start, end: Math.max(start, end) };
  }

  // 節流：minMs 內最多執行一次；被擋下的呼叫合併成一次尾端執行。
  function createThrottle(fn, minMs, opts) {
    var o = Object.assign({ now: function () { return Date.now(); }, schedule: function (f, ms) { return setTimeout(f, ms); } }, opts || {});
    var last = -Infinity, pending = false;   // 用旗標記住「已排一次尾端」，不依賴排程函式的回傳值
    function run() { last = o.now(); fn(); }
    return function () {
      var t = o.now();
      if (t - last >= minMs) { run(); return; }
      if (pending) return;
      pending = true;
      o.schedule(function () { pending = false; run(); }, Math.max(1, minMs - (t - last)));
    };
  }

  // 列表檢視：只建立可視範圍的列；同一個索引的節點重複使用（同位置重繪，不整個重建）。
  function createListView(doc, container, opts) {
    var o = Object.assign({ rowH: 40, viewportH: 300, overscan: 3, render: function () {} }, opts || {});
    var inner = doc.createElement('div');
    var pool = Object.create(null), total = 0, created = 0;
    if (inner.style) { inner.style.position = 'relative'; inner.style.width = '100%'; }
    container.appendChild(inner);
    function setTotal(n) { total = Math.max(0, Number(n) || 0); if (inner.style) inner.style.height = (total * o.rowH) + 'px'; }
    // refresh(scrollTop, viewportH)：viewportH 省略時用建立時的值；列以絕對定位排在自己的位置上
    function refresh(scrollTop, viewportH) {
      var vh = typeof viewportH === 'number' && viewportH > 0 ? viewportH : o.viewportH;
      var r = visibleRange({ total: total, rowH: o.rowH, viewportH: vh, scrollTop: scrollTop, overscan: o.overscan });
      Object.keys(pool).forEach(function (k) {
        var i = Number(k);
        if (i < r.start || i >= r.end) { inner.removeChild(pool[k]); delete pool[k]; }
      });
      for (var i = r.start; i < r.end; i++) {
        var node = pool[i];
        if (!node) {
          node = doc.createElement('div');
          if (node.style) {
            node.style.position = 'absolute'; node.style.left = '0'; node.style.right = '0';
            node.style.height = o.rowH + 'px'; node.style.top = (i * o.rowH) + 'px';
          }
          pool[i] = node; created++;
          inner.appendChild(node);
        }
        o.render(node, i);
      }
      return r;
    }
    return { setTotal: setTotal, refresh: refresh, rendered: function () { return Object.keys(pool).length; }, created: function () { return created; } };
  }

  // 小鈴鐺：未讀數只更新徽章文字與 aria-label，不重建按鈕。
  function renderBell(doc) {
    var el = doc.createElement('button');
    el.className = 'fa-msg-bell';
    var icon = doc.createElement('span');
    icon.textContent = '🔔';
    var badge = doc.createElement('span');
    badge.className = 'fa-msg-badge';
    if (badge.style) badge.style.display = 'none';
    el.appendChild(icon);
    el.appendChild(badge);
    el.setAttribute('aria-label', '通知中心，未讀 0 則');
    return { el: el, badge: badge };
  }
  function updateBell(bell, unread) {
    var n = Number(unread) || 0;
    var text = badgeText(n);
    bell.badge.textContent = text;
    if (bell.badge.style) bell.badge.style.display = text ? '' : 'none';
    bell.el.setAttribute('aria-label', '通知中心，未讀 ' + n + ' 則');
  }

  // ── 背景工作（第 6 項）：轉接層。服務介面：list()／status(id)／cancel(id)，回傳值或 Promise 皆可。
  var TASK_STATES = { queued: 1, running: 1, done: 1, failed: 1, cancelled: 1, lost: 1 };   // lost＝程序遺失（w3 的狀態）
  var STATE_LABEL = { queued: '排隊中', running: '進行中', done: '完成', failed: '失敗', cancelled: '已取消', lost: '程序遺失', unknown: '未知' };
  function normalizeTask(raw) {
    var r = isObj(raw) ? raw : {};
    var total = Number(r.totalSteps), step = Number(r.step);
    var okT = r.totalSteps !== null && r.totalSteps !== undefined && isFinite(total) && total > 0;
    var okS = r.step !== null && r.step !== undefined && isFinite(step) && step >= 0;
    var state = TASK_STATES[r.state] ? r.state : 'unknown';
    var loss = Number(r.lastLoss);
    var started = Number(r.startedAt), updated = Number(r.updatedAt);
    var percent = state === 'done' ? 100 : (okT && okS ? Math.min(100, Math.floor(step * 100 / total)) : 0);
    return {
      id: clamp(redact(toStr(r.id)), 64), state: state,
      step: okS ? step : 0, totalSteps: okT ? total : 0, percent: percent,
      lastLoss: r.lastLoss !== null && r.lastLoss !== undefined && r.lastLoss !== '' && isFinite(loss) ? loss : null,
      startedAt: r.startedAt !== null && r.startedAt !== undefined && isFinite(started) ? started : null,
      updatedAt: r.updatedAt !== null && r.updatedAt !== undefined && isFinite(updated) ? updated : null,
      reason: state === 'failed' || state === 'cancelled' || state === 'lost' || state === 'unknown' ? clamp(redact(toStr(r.reason !== undefined && r.reason !== null && r.reason !== '' ? r.reason : r.error).split(String.fromCharCode(10))[0]), 200) : ''   // w3 用 error，這裡兩個欄位都收
    };
  }
  // 一行狀態文字（失敗原因也在這一行）。
  function taskLine(t, nowMs) {
    var parts = [STATE_LABEL[t.state] || '未知', '步 ' + t.step + '/' + t.totalSteps + '（' + t.percent + '%）'];
    if (t.lastLoss !== null) parts.push('損失 ' + t.lastLoss.toFixed(4));
    if (t.startedAt !== null && nowMs) parts.push('已跑 ' + Math.max(0, Math.floor((nowMs - t.startedAt) / 1000)) + ' 秒');
    if (t.reason) parts.push(t.reason);
    return parts.join('｜');
  }
  // 轉接層（對接 desktopAPI.trainingService，契約見 desktop-app/docs/DESIGN.training-service.md §2.1）：
  //   status(id) → {ok, job}；list() → {ok, jobs, total, truncated}；cancel(id) → {ok, id, state, processLeft?, alreadyFinished?}
  //   錯誤一律 {ok:false, code, message}；這裡把它們轉成安全的 unknown 狀態與一行原因，不拋出。
  //   取消同一個工作時，送出中的第二次點擊不會再呼叫服務（冪等＋單飛）。
  // ── 背景服務的呼叫包裝：任何例外或 {ok:false} 都轉成一行人話；原始錯誤只交給 opts.diag（記主控台與診斷訊息），不給畫面。
  var SERVICE_NOT_READY_MSG = '背景服務尚未就緒，重新啟動 app 後再試';
  var SERVICE_UNAVAILABLE_MSG = '背景服務暫時無法使用，稍後再試';
  var SERVICE_RAW_PATTERN = /No handler registered|Error invoking remote method|fa:trainsvc|is not a function|is not defined|Cannot read propert|undefined/i;
  function humanServiceMessage(code, raw) {
    if (code === 'NO_PYTHON') return '背景服務尚未設定執行環境，請聯絡開發者';
    if (code === 'SCRIPT_MISSING') return '背景服務元件不完整，更新後再試';
    if (code === 'NOT_FOUND') return '找不到這個背景工作';
    if (code === 'BAD_SPEC' || code === 'BAD_KIND' || code === 'BAD_PATH') return '背景工作的設定有誤，請檢查後再送出';
    return SERVICE_RAW_PATTERN.test(String(raw || '')) ? SERVICE_NOT_READY_MSG : SERVICE_UNAVAILABLE_MSG;
  }
  function serviceRawText(v) {
    var s = v && typeof v === 'object' ? (v.message || '') : v;
    return String(s == null ? '' : s).split(String.fromCharCode(10))[0].slice(0, 300);
  }
  function createTaskSource(service, opts) {
    var o = Object.assign({ diag: function () {} }, opts || {});
    var inFlight = Object.create(null);
    var health = { ok: true, message: '' };
    function setOk() { health = { ok: true, message: '' }; }
    function fail(code, raw) {
      var human = humanServiceMessage(code, raw);
      health = { ok: false, message: human };
      try { o.diag(serviceRawText(raw) || code || 'unknown', human); } catch (_) { /* 診斷失敗不影響畫面 */ }
      return human;
    }
    // 統一呼叫：回傳 Promise，永遠 resolve 成 {ok, value|code, raw}
    function callSvc(fn) {
      return Promise.resolve().then(fn).then(function (r) {
        if (r && r.ok === true) return { ok: true, value: r };
        return { ok: false, code: r && typeof r.code === 'string' ? r.code : 'SERVICE_ERROR', raw: r && r.message ? r.message : (r && r.code) || 'unknown' };
      }, function (e) {
        return { ok: false, code: 'THREW', raw: (e && e.message) || String(e) };
      });
    }
    function list() {
      return callSvc(function () { return service.list(); }).then(function (res) {
        if (!res.ok || !Array.isArray(res.value.jobs)) {
          fail(res.code === 'THREW' ? 'THREW' : res.code, res.raw);
          return [];   // 不產生假資料；畫面改顯示「背景服務未載入」
        }
        setOk();
        return res.value.jobs.slice(0, 50).map(normalizeTask);   // 服務最多回 100 筆；面板只畫 50 筆
      });
    }
    function status(id) {
      return callSvc(function () { return service.status(id); }).then(function (res) {
        if (res.ok && isObj(res.value.job)) { setOk(); return normalizeTask(res.value.job); }
        var human = res.ok ? SERVICE_UNAVAILABLE_MSG : fail(res.code, res.raw);
        return normalizeTask({ id: toStr(id), state: 'unknown', reason: human });
      });
    }
    function cancel(id) {
      var key = toStr(id);
      if (inFlight[key]) return Promise.resolve({ ok: false, code: 'IN_FLIGHT', message: '取消已送出，等待回覆' });
      inFlight[key] = true;
      return callSvc(function () { return service.cancel(key); }).then(function (res) {
        delete inFlight[key];
        if (res.ok) return { ok: true, id: key, state: toStr(res.value.state), alreadyFinished: res.value.alreadyFinished === true, processLeft: res.value.processLeft !== false };
        var human = fail(res.code, res.raw);
        return { ok: false, code: res.code === 'THREW' ? 'CANCEL_FAILED' : res.code, message: human };
      });
    }
    function start(spec) {
      return callSvc(function () { return service.start(spec); }).then(function (res) {
        if (res.ok) { setOk(); return res.value; }
        return { ok: false, code: res.code, message: fail(res.code, res.raw) };
      });
    }
    function readEvents(id, fromSeq, limit) {
      return callSvc(function () { return service.readEvents(id, fromSeq, limit); }).then(function (res) {
        if (res.ok) return res.value;
        return { ok: false, code: res.code, message: fail(res.code, res.raw), events: [] };
      });
    }
    return { list: list, status: status, cancel: cancel, start: start, readEvents: readEvents,
      health: function () { return { ok: health.ok, message: health.message }; } };
  }

  function firstLine(s) { return toStr(s).split(String.fromCharCode(10))[0]; }
  // 完整時間：本地時區，日期＋時分秒（YYYY-MM-DD HH:MM:SS）。無效時間回傳「—」。
  function formatLocalTime(ms) {
    var d = new Date(Number(ms));
    if (!isFinite(d.getTime())) return '—';
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' +
      p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
  }
  var SOURCE_LABEL = { 'training-service': '訓練服務', ai: 'AI', user: '使用者', system: '系統' };
  // 來源的顯示文字：「訓練服務：工作名稱」「AI：模型名稱」「使用者」「系統」。
  function sourceLabel(src) {
    var s = isObj(src) ? src : {};
    var base = SOURCE_LABEL[s.kind] || '未知';
    var name = s.name ? clamp(s.name, 40) : '';
    return name && name !== base ? base + '：' + name : base;   // 名稱與類別相同時不重複（例如「使用者：使用者」）
  }
  // 篩選＋排序（時間倒序，同一時間以編號倒序）。f：{type, status, read('all'|'unread'|'read'), source, query}
  function filterMessages(list, f) {
    var ff = isObj(f) ? f : {};
    var q = toStr(ff.query).trim().toLowerCase();
    var type = ff.type && ff.type !== 'all' ? ff.type : null;
    var status = ff.status && ff.status !== 'all' ? ff.status : null;
    var source = ff.source && ff.source !== 'all' ? ff.source : null;
    var read = ff.read === 'unread' ? false : ff.read === 'read' ? true : null;
    function num(id) { var k = Number(String(id).slice(4)); return isFinite(k) ? k : 0; }
    return (Array.isArray(list) ? list : []).filter(function (m) {
      if (!isObj(m)) return false;
      if (type && m.type !== type) return false;
      if (status && m.status !== status) return false;
      if (source && !(isObj(m.source) && m.source.kind === source)) return false;
      if (read !== null && (m.read === true) !== read) return false;
      if (q && toStr(m.summary).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) {
      return (Number(b.time) || 0) - (Number(a.time) || 0) || num(b.id) - num(a.id);
    });
  }

  // ── 查看所有訊息：編輯器式的模態對話框 ──
  //   左：訊息列表（虛擬捲動，未讀粗體）；右：所選訊息的完整內容（唯讀、等寬、行號、分頁虛擬渲染）；
  //   頂部：搜尋與篩選；底部：狀態列。鍵盤：↑↓ 切換、Enter 開啟、Esc 關閉、Ctrl+F 搜尋、Home／End 首尾、
  //   PageUp／PageDown 換頁（內容區）、Alt+←／→ 換頁。拖曳分隔線調寬（記住寬度）；標題列可拖曳移動。
  //   新事件進來只更新變動的列；不重設捲動、選取與搜尋。
  function createMessageDialog(doc, opts) {
    var o = Object.assign({ store: null, now: function () { return Date.now(); }, rowH: 30, detailLineH: 18,
      storage: null, onClose: function () {}, minListW: 220, minDetailW: 320, defaultListW: 380,
      storageKey: 'fa.msgDialog.listW', throttleMs: 300,
      setTimeout: function (f, ms) { return setTimeout(f, ms); } }, opts || {});
    var NL = String.fromCharCode(10);
    var TYPE_LBL = { training: '訓練', error: '錯誤', anomaly: '異常', decision: '決定' };
    var st = { open: false, sel: null, page: 1, rows: [], listW: null, cache: null, dx: 0, dy: 0, dragging: null, splitting: null };
    function css(el, text) { if (el && el.style) el.style.cssText = text; }
    function mk(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
    function mkSelect(cls, options) {
      var sel = mk('select', cls);
      options.forEach(function (pair) { var op = mk('option'); op.value = pair[0]; op.textContent = pair[1]; sel.appendChild(op); });
      return sel;
    }
    function fmt(ms) { return formatLocalTime(ms); }
    function allMsgs() { return o.store ? o.store.listMessages() : []; }
    function findMsg(mid) { var all = allMsgs(); for (var i = 0; i < all.length; i++) { if (all[i].id === mid) return all[i]; } return null; }

    // ── 外框與標題列 ──
    var overlay = mk('div', 'fa-msgd-overlay');
    css(overlay, 'position:fixed; left:0; top:0; right:0; bottom:0; display:none; align-items:center; justify-content:center; z-index:2147483200;');
    var dlg = mk('div', 'fa-msgd');
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-label', '訓練回報：全部訊息'); dlg.tabIndex = -1;
    css(dlg, 'position:relative; width:min(1100px, 92vw); height:min(720px, 86vh); min-width:640px; min-height:420px; display:flex; flex-direction:column; overflow:hidden; resize:both; border-radius:10px;');
    var title = mk('div', 'fa-msgd-title');
    var titleText = mk('span', null, '訓練回報：全部訊息');
    var closeBtn = mk('button', 'fa-msgd-close', '×');
    closeBtn.setAttribute('aria-label', '關閉');
    title.appendChild(titleText); title.appendChild(closeBtn);

    // ── 頂部工具列 ──
    var tools = mk('div', 'fa-msgd-tools');
    var search = mk('input', 'fa-msgd-search');
    search.placeholder = '搜尋摘要（Ctrl+F）'; search.setAttribute('aria-label', '搜尋摘要');
    var fSource = mkSelect('fa-msgd-f-source', [['all', '全部來源'], ['training-service', '訓練服務'], ['ai', 'AI'], ['user', '使用者'], ['system', '系統']]);
    var fType = mkSelect('fa-msgd-f-type', [['all', '全部類型'], ['training', '訓練'], ['error', '錯誤'], ['anomaly', '異常'], ['decision', '決定']]);
    var fStatus = mkSelect('fa-msgd-f-status', [['all', '全部狀態'], ['running', '進行中'], ['done', '完成'], ['failed', '失敗']]);
    var fRead = mkSelect('fa-msgd-f-read', [['all', '全部'], ['unread', '未讀'], ['read', '已讀']]);
    var markAll = mk('button', 'fa-msgd-markall', '全部標已讀');
    [search, fSource, fType, fStatus, fRead, markAll].forEach(function (n) { tools.appendChild(n); });

    // ── 主體：左列表、分隔線、右詳情 ──
    var body = mk('div', 'fa-msgd-body');
    var left = mk('div', 'fa-msgd-left');
    var listHead = mk('div', 'fa-msgd-listhead', '時間｜來源｜類型｜狀態｜摘要');
    var listBox = mk('div', 'fa-msgd-list');
    listBox.setAttribute('role', 'listbox'); listBox.setAttribute('aria-label', '訊息列表'); listBox.tabIndex = 0;
    left.appendChild(listHead); left.appendChild(listBox);
    var split = mk('div', 'fa-msgd-split');
    split.setAttribute('role', 'separator'); split.setAttribute('aria-orientation', 'vertical'); split.setAttribute('aria-label', '拖曳調整列表寬度');
    var right = mk('div', 'fa-msgd-right');
    var meta = mk('div', 'fa-msgd-meta');
    var jumpBtn = mk('button', 'fa-msgd-jump', '跳到被回應的那則');
    css(jumpBtn, 'display:none;');
    var nav = mk('div', 'fa-msgd-nav');
    var prevBtn = mk('button', 'fa-msgd-prev', '上一頁');
    var nextBtn = mk('button', 'fa-msgd-next', '下一頁');
    var goInput = mk('input', 'fa-msgd-goinput'); goInput.type = 'number'; goInput.min = '1'; goInput.setAttribute('aria-label', '跳到第幾頁');
    var goBtn = mk('button', 'fa-msgd-go', '跳到第 N 頁');
    var pageLabel = mk('span', 'fa-msgd-pagelabel', '');
    [prevBtn, nextBtn, goInput, goBtn, pageLabel].forEach(function (n) { nav.appendChild(n); });
    var content = mk('div', 'fa-msgd-content');
    content.tabIndex = 0; content.setAttribute('aria-label', '訊息內容（唯讀）');
    right.appendChild(meta); right.appendChild(jumpBtn); right.appendChild(nav); right.appendChild(content);
    body.appendChild(left); body.appendChild(split); body.appendChild(right);

    // ── 底部狀態列 ──
    var statusBar = mk('div', 'fa-msgd-status');

    dlg.appendChild(title); dlg.appendChild(tools); dlg.appendChild(body); dlg.appendChild(statusBar);
    overlay.appendChild(dlg);

    // ── 虛擬列表（列表與內容都只建立可視範圍的節點）──
    function vhOf(el) { return el && el.clientHeight ? el.clientHeight : 420; }
    function renderRow(node, i) {
      var m = st.rows[i];
      if (!m) return;
      var selected = st.sel === m.id;
      var key = [m.id, m.read, m.status, selected, firstLine(m.summary)].join('|');
      if (node._k === key) return;
      node._k = key;
      node.className = 'fa-msgd-row' + (m.read ? '' : ' unread') + (selected ? ' sel' : '') + (m.status === 'failed' ? ' failed' : '');
      node.setAttribute('role', 'option'); node.setAttribute('aria-selected', selected ? 'true' : 'false');
      node.textContent = fmt(m.time) + '｜' + sourceLabel(m.source) + '｜' + (TYPE_LBL[m.type] || m.type) + '｜' +
        (STATE_LABEL[m.status] || m.status) + '｜' + clamp(firstLine(m.summary), 90);
      node.onclick = function () { select(m.id); };
    }
    var listView = createListView(doc, listBox, { rowH: o.rowH, viewportH: 420, overscan: 4, render: renderRow });
    function pageLines() {
      var m = findMsg(st.sel);
      if (!m || !o.store) return [];
      var key = m.id + '#' + st.page;
      if (st.cache && st.cache.key === key) return st.cache.lines;
      var r = o.store.readPage(m.reportId, st.page);
      var lines = r.ok ? r.text.split(NL) : ['讀取失敗：' + r.error.message];
      st.cache = { key: key, lines: lines, pages: r.ok ? r.pages : 0 };
      return lines;
    }
    function renderLine(node, n) {
      var lines = pageLines();
      if (n >= lines.length) return;
      if (!node._built) {
        node.num = mk('span', 'fa-msgd-ln'); node.txt = mk('span', 'fa-msgd-tx');
        node.appendChild(node.num); node.appendChild(node.txt); node._built = true;
      }
      node.className = 'fa-msgd-line';
      node.num.textContent = String(n + 1);
      node.txt.textContent = lines[n];
    }
    var lineView = createListView(doc, content, { rowH: o.detailLineH, viewportH: 420, overscan: 8, render: renderLine });

    // ── 列表與詳情的刷新（都只動變動的部分）──
    function refreshList() {
      var all = allMsgs();
      st.rows = filterMessages(all, { type: fType.value, status: fStatus.value, read: fRead.value, source: fSource.value, query: search.value });
      listView.setTotal(st.rows.length);
      listView.refresh(listBox.scrollTop || 0, vhOf(listBox));
      updateStatus();
    }
    function showMeta() {
      var m = findMsg(st.sel);
      if (!m) { meta.textContent = allMsgs().length ? '請選取一則訊息' : '目前沒有訊息'; css(jumpBtn, 'display:none;'); return; }
      var replies = allMsgs().filter(function (x) { return x.replyTo === m.id; }).length;
      var parts = ['時間：' + fmt(m.time), '來源：' + sourceLabel(m.source), '類型：' + (TYPE_LBL[m.type] || m.type)];
      if (replies) parts.push('已有 ' + replies + ' 則回應');
      meta.textContent = parts.join('｜');
      css(jumpBtn, m.replyTo ? '' : 'display:none;');
    }
    function showPage() {
      var m = findMsg(st.sel);
      var lines = pageLines();
      var pages = st.cache && st.cache.pages ? st.cache.pages : 0;
      lineView.setTotal(lines.length);
      lineView.refresh(content.scrollTop || 0, vhOf(content));
      pageLabel.textContent = m && pages ? '第 ' + st.page + ' / ' + pages + ' 頁' : '';
      if (prevBtn.disabled !== undefined) { prevBtn.disabled = st.page <= 1; nextBtn.disabled = !pages || st.page >= pages; }
      if (goInput.value !== undefined) goInput.value = String(st.page);
      updateStatus();
    }
    function updateStatus() {
      var all = allMsgs();
      var unread = all.filter(function (x) { return !x.read; }).length;
      if (!all.length) { statusBar.textContent = '目前沒有訊息（訓練回報與 AI 的備註會出現在這裡）'; return; }
      var parts = ['共 ' + all.length + ' 則', '未讀 ' + unread, '符合 ' + st.rows.length + ' 則'];
      var m = findMsg(st.sel);
      if (m) parts.push('選取：' + fmt(m.time) + '（' + sourceLabel(m.source) + '）', '第 ' + st.page + ' / ' + (st.cache && st.cache.pages ? st.cache.pages : 0) + ' 頁');
      statusBar.textContent = parts.join('｜');
    }

    // ── 選取、換頁、跳轉 ──
    function select(mid) {
      var m = findMsg(mid);
      if (!m) return false;
      st.sel = mid; st.page = 1; st.cache = null;
      if (o.store) o.store.markRead(mid);   // 會觸發 onChange；這裡直接刷新，不等節流
      refreshList(); showMeta(); content.scrollTop = 0; showPage();
      return true;
    }
    function ensureVisible(idx) {
      var vh = vhOf(listBox), top = idx * o.rowH, cur = listBox.scrollTop || 0;
      if (top < cur) listBox.scrollTop = top;
      else if (top + o.rowH > cur + vh) listBox.scrollTop = top + o.rowH - vh;
      listView.refresh(listBox.scrollTop || 0, vh);
    }
    function move(delta) {
      if (!st.rows.length) return false;
      var idx = -1;
      for (var i = 0; i < st.rows.length; i++) { if (st.rows[i].id === st.sel) { idx = i; break; } }
      var target = idx < 0 ? (delta > 0 ? 0 : st.rows.length - 1) : Math.max(0, Math.min(st.rows.length - 1, idx + delta));
      if (target === idx) return false;
      select(st.rows[target].id);
      ensureVisible(target);
      return true;
    }
    function moveTo(which) { if (!st.rows.length) return false; var t = which === 'first' ? 0 : st.rows.length - 1; select(st.rows[t].id); ensureVisible(t); return true; }
    function goPage(p) {
      var m = findMsg(st.sel);
      if (!m) return false;
      var pages = st.cache && st.cache.pages ? st.cache.pages : 0;
      if (typeof p !== 'number' || !isFinite(p) || Math.floor(p) !== p || p < 1 || p > pages) return false;
      st.page = p; content.scrollTop = 0; st.cache = st.cache && st.cache.pages ? st.cache : null;
      pageLines(); showPage();
      return true;
    }
    function jumpTo(mid) {
      if (!findMsg(mid)) { meta.textContent = '原訊息已丟棄或不存在'; css(jumpBtn, 'display:none;'); return false; }
      fSource.value = 'all'; fType.value = 'all'; fStatus.value = 'all'; fRead.value = 'all'; search.value = '';
      st.filter = null;
      refreshList();
      var idx = -1;
      for (var i = 0; i < st.rows.length; i++) { if (st.rows[i].id === mid) { idx = i; break; } }
      select(mid);
      if (idx >= 0) ensureVisible(idx);
      return true;
    }

    // ── 事件 ──
    function onFilterChange() { listBox.scrollTop = 0; refreshList(); }
    search.oninput = onFilterChange;
    fSource.onchange = onFilterChange; fType.onchange = onFilterChange; fStatus.onchange = onFilterChange; fRead.onchange = onFilterChange;
    markAll.onclick = function () { if (o.store) { o.store.markAllRead(); refreshList(); showMeta(); showPage(); } };
    prevBtn.onclick = function () { goPage(st.page - 1); };
    nextBtn.onclick = function () { goPage(st.page + 1); };
    goBtn.onclick = function () { goPage(Number(goInput.value)); };
    jumpBtn.onclick = function () { var m = findMsg(st.sel); if (m && m.replyTo) jumpTo(m.replyTo); };
    closeBtn.onclick = function () { close(); };
    listBox.onscroll = function () { listView.refresh(listBox.scrollTop || 0, vhOf(listBox)); };
    content.onscroll = function () { lineView.refresh(content.scrollTop || 0, vhOf(content)); };
    overlay.onclick = function (e) { if (e && e.target === overlay) close(); };

    // 鍵盤（焦點在對話框內時）
    function handleKey(ev) {
      var k = ev.key, ctrl = ev.ctrlKey || ev.metaKey;
      if (ctrl && (k === 'f' || k === 'F')) { search.focus(); return 'search'; }
      if (k === 'Escape') { close(); return 'close'; }
      var inSearch = ev.target === search;
      if (inSearch && k !== 'Enter' && k !== 'ArrowDown' && k !== 'ArrowUp') return null;
      if (k === 'ArrowDown') return move(1) ? 'move' : null;
      if (k === 'ArrowUp') return move(-1) ? 'move' : null;
      if (k === 'Home') return moveTo('first') ? 'first' : null;
      if (k === 'End') return moveTo('last') ? 'last' : null;
      if (k === 'Enter') { if (st.sel) { select(st.sel); return 'open'; } return null; }
      if (k === 'PageDown' && ev.target === content) return goPage(st.page + 1) ? 'page' : null;
      if (k === 'PageUp' && ev.target === content) return goPage(st.page - 1) ? 'page' : null;
      if (ev.altKey && k === 'ArrowRight') return goPage(st.page + 1) ? 'page' : null;
      if (ev.altKey && k === 'ArrowLeft') return goPage(st.page - 1) ? 'page' : null;
      return null;
    }
    dlg.onkeydown = function (ev) { var r = handleKey(ev); if (r && ev.preventDefault) ev.preventDefault(); };

    // 分隔線：拖曳調整列表寬度（記住寬度）
    function clampListW(px) {
      var total = dlg.clientWidth || 1100;
      return Math.max(o.minListW, Math.min(total - o.minDetailW - 6, Math.round(px)));
    }
    function setListWidth(px, save) {
      var w = clampListW(px);
      st.listW = w;
      css(left, 'width:' + w + 'px; flex: 0 0 auto;');
      if (save && o.storage) { try { o.storage.setItem(o.storageKey, String(w)); } catch (_) { /* 存不下就算了 */ } }
      listView.refresh(listBox.scrollTop || 0, vhOf(listBox));
      return w;
    }
    split.onmousedown = function (e) { st.splitting = { x0: e && e.clientX || 0, w0: left.clientWidth || st.listW || o.defaultListW }; };
    if (doc.addEventListener) {
      doc.addEventListener('mousemove', function (e) {
        if (st.splitting) setListWidth(st.splitting.w0 + ((e && e.clientX || 0) - st.splitting.x0), false);
        if (st.dragging) dragBy(e && e.clientX || 0, e && e.clientY || 0, true);
      });
      doc.addEventListener('mouseup', function () {
        if (st.splitting) { var w = st.listW || o.defaultListW; st.splitting = null; setListWidth(w, true); }
        st.dragging = null;
      });
    }
    // 標題列拖曳移動（只移動，不超出視窗）
    title.onmousedown = function (e) { st.dragging = { x0: e && e.clientX || 0, y0: e && e.clientY || 0, dx0: st.dx, dy0: st.dy }; };
    function dragBy(x, y, fromMouse) {
      if (fromMouse && st.dragging) { st.dx = st.dragging.dx0 + (x - st.dragging.x0); st.dy = st.dragging.dy0 + (y - st.dragging.y0); }
      else { st.dx += x; st.dy += y; }
      var base = dlg.style && dlg.style.cssText ? dlg.style.cssText : '';
      css(dlg, base.replace(/transform:[^;]*;?/g, '') + ' transform: translate(' + Math.round(st.dx) + 'px, ' + Math.round(st.dy) + 'px);');
      return { dx: st.dx, dy: st.dy };
    }
    function restoreWidth() {
      var saved = null;
      try { saved = o.storage ? Number(o.storage.getItem(o.storageKey)) : null; } catch (_) { saved = null; }
      setListWidth(saved && isFinite(saved) && saved > 0 ? saved : o.defaultListW, false);
    }

    // ── 開關 ──
    function open() {
      st.open = true;
      css(overlay, 'position:fixed; left:0; top:0; right:0; bottom:0; display:flex; align-items:center; justify-content:center; z-index:2147483200;');
      restoreWidth();
      refreshList();
      if (!st.sel && st.rows.length) select(st.rows[0].id);
      else { showMeta(); showPage(); }
      if (dlg.focus) dlg.focus();
      if (listBox.focus) listBox.focus();
      return true;
    }
    function close() {
      if (!st.open) return false;
      st.open = false;
      css(overlay, 'display:none;');
      try { o.onClose(); } catch (_) { /* 還原焦點失敗不影響關閉 */ }
      return true;
    }
    // 訊息庫變動：節流刷新；保留選取、捲動與搜尋
    var pendingRefresh = false;
    var throttled = createThrottle(function () {
      if (!st.open) return;
      refreshList(); showMeta(); showPage();
    }, o.throttleMs, { now: o.now, schedule: function (f, ms) { return o.setTimeout(f, ms); } });
    var offStore = o.store && o.store.onChange ? o.store.onChange(function () { throttled(); }) : function () {};

    return {
      el: overlay,
      open: open, close: close, isOpen: function () { return st.open; },
      // 開啟並選到指定訊息（找不到就只開啟，回傳 false）
      openAt: function (mid) { open(); return jumpTo(mid); },
      select: select, move: move, goPage: goPage, jump: jumpTo, handleKey: handleKey,
      setFilter: function (name, value) {
        var map = { source: fSource, type: fType, status: fStatus, read: fRead };
        if (!map[name]) return false;
        map[name].value = value; onFilterChange(); return true;
      },
      setQuery: function (q) { search.value = String(q || ''); onFilterChange(); },
      markAllRead: function () { if (o.store) { var n = o.store.markAllRead(); refreshList(); return n; } return 0; },
      dragBy: dragBy, setListWidth: setListWidth,
      state: function () { return { open: st.open, sel: st.sel, page: st.page, rows: st.rows.length, listW: st.listW, dx: st.dx, dy: st.dy, pages: st.cache && st.cache.pages ? st.cache.pages : 0 }; },
      dispose: function () { offStore(); },
      _views: { list: listView, line: lineView },
      _ctl: { search: search, source: fSource, type: fType, status: fStatus, read: fRead, markAll: markAll, prev: prevBtn, next: nextBtn,
        goInput: goInput, goBtn: goBtn, jump: jumpBtn, close: closeBtn, listBox: listBox, content: content, status: statusBar,
        meta: meta, pageLabel: pageLabel, title: title, split: split, left: left, dialog: dlg, overlay: overlay, body: body }
    };
  }

  // ── 主題：訊息中心的顏色全部來自 CSS 自訂屬性（var(--fa-msg-*)）。數值由 FA 的主題調色盤（_getThemePalette）映射而來，
  //    切換深色／淺色時只改 <html> 上這些屬性，面板與已畫好的元件即時跟著變，不重建任何節點。
  //    樣式字串裡不得有寫死的顏色（測試會檢查）。
  var MSG_CSS = [
    '.fa-msgc{background:var(--fa-msg-bg);color:var(--fa-msg-fg);border:1px solid var(--fa-msg-border);box-shadow:var(--fa-msg-shadow);font-size:13px;font-family:inherit;color-scheme:var(--fa-msg-scheme);}',
    '.fa-msgc-head{background:var(--fa-msg-head-bg);color:var(--fa-msg-head-fg);font-weight:600;}',
    '.fa-msgc-row,.fa-msgc-frow{color:var(--fa-msg-fg);border-bottom:1px solid var(--fa-msg-border);padding:4px 6px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.fa-msgc-row.unread,.fa-msgc-frow.unread{font-weight:600;}',
    '.fa-msgc-row.failed,.fa-msgc-frow.failed{color:var(--fa-msg-danger);}',
    '.fa-msgc-detail,.fa-msgc-f-detail{background:var(--fa-msg-detail-bg);color:var(--fa-msg-detail-fg);border:1px solid var(--fa-msg-border);border-radius:8px;padding:8px;white-space:pre-wrap;font-size:12px;}',
    '.fa-msgc-f-meta,.fa-msgc-f-count,.fa-msgc-f-head,.fa-msgc-tasks-title,.fa-msgc-tasktext,.fa-msgc-toast,.fa-msgc-empty,.fa-msgc-tasks{color:var(--fa-msg-detail-fg);font-size:12px;}',
    '.fa-msgc-task{padding:6px 0;border-bottom:1px solid var(--fa-msg-border);}',
    '.fa-msgc-unavail{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--fa-msg-detail-fg);padding:6px 0;}',
    '.fa-msgc-unavail-text{flex:1 1 auto;}',
    '.fa-msgc-track{height:6px;border-radius:3px;background:var(--fa-msg-status-bg);overflow:hidden;margin-bottom:4px;}',
    '.fa-msgc-bar{height:6px;border-radius:3px;background:var(--fa-msg-acc);}',
    '.fa-msgc button,.fa-msgc select,.fa-msgc input,.fa-train-feedback{background:var(--fa-msg-chip-bg);color:var(--fa-msg-chip-fg);border:1px solid var(--fa-msg-chip-border);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;font-family:inherit;}',
    '.fa-msgc select,.fa-msgc input{background:var(--fa-msg-input-bg);color:var(--fa-msg-input-fg);border:1px solid var(--fa-msg-input-border);border-radius:6px;}',
    '.fa-msgc button:disabled{opacity:0.5;cursor:default;}',
    '.fa-msg-badge{background:var(--fa-msg-danger);color:var(--fa-msg-on-danger);font-size:11px;line-height:18px;min-width:18px;height:18px;padding:0 4px;border-radius:9px;text-align:center;font-weight:600;box-sizing:border-box;}',
    '.fa-msg-bell:focus,.fa-train-feedback:focus{outline:none;}',
    '.fa-msg-bell:focus-visible,.fa-train-feedback:focus-visible{outline:2px solid var(--fa-msg-acc);outline-offset:2px;}',
    '.fa-msgd-overlay{background:var(--fa-msg-overlay);}',
    '.fa-msgd{background:var(--fa-msg-bg);color:var(--fa-msg-fg);border:1px solid var(--fa-msg-border);box-shadow:var(--fa-msg-shadow);color-scheme:var(--fa-msg-scheme);font-size:13px;}',
    '.fa-msgd-title{display:flex;align-items:center;justify-content:space-between;background:var(--fa-msg-head-bg);color:var(--fa-msg-head-fg);padding:8px 12px;font-weight:600;cursor:move;user-select:none;border-bottom:1px solid var(--fa-msg-border);border-radius:10px 10px 0 0;}',
    '.fa-msgd-tools{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--fa-msg-border);}',
    '.fa-msgd-body{display:flex;flex:1 1 auto;min-height:0;}',
    '.fa-msgd-left{display:flex;flex-direction:column;min-width:0;}',
    '.fa-msgd-listhead{flex:0 0 auto;padding:4px 8px;font-size:12px;color:var(--fa-msg-detail-fg);border-bottom:1px solid var(--fa-msg-border);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.fa-msgd-list{position:relative;flex:1 1 auto;overflow-y:auto;min-height:0;outline:none;}',
    '.fa-msgd-row{box-sizing:border-box;line-height:30px;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border-bottom:1px solid var(--fa-msg-border);color:var(--fa-msg-fg);}',
    '.fa-msgd-row.unread{font-weight:600;}',
    '.fa-msgd-row.sel{background:var(--fa-msg-status-bg);box-shadow:inset 3px 0 0 var(--fa-msg-acc);}',
    '.fa-msgd-row.failed{color:var(--fa-msg-danger);}',
    '.fa-msgd-split{flex:0 0 6px;cursor:col-resize;background:var(--fa-msg-border);}',
    '.fa-msgd-right{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;}',
    '.fa-msgd-meta{padding:6px 12px;font-size:12px;color:var(--fa-msg-detail-fg);border-bottom:1px solid var(--fa-msg-border);}',
    '.fa-msgd-nav{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--fa-msg-border);font-size:12px;}',
    '.fa-msgd-goinput{width:72px;}',
    '.fa-msgd-content{position:relative;flex:1 1 auto;min-height:0;overflow-y:auto;background:var(--fa-msg-detail-bg);color:var(--fa-msg-detail-fg);font-family:ui-monospace,Consolas,"Cascadia Mono",monospace;font-size:12px;outline:none;}',
    '.fa-msgd-line{box-sizing:border-box;line-height:18px;white-space:pre;overflow:hidden;}',
    '.fa-msgd-ln{display:inline-block;width:4em;text-align:right;padding-right:10px;opacity:0.55;user-select:none;}',
    '.fa-msgd-status{display:flex;gap:14px;flex-wrap:wrap;padding:5px 12px;font-size:12px;color:var(--fa-msg-detail-fg);border-top:1px solid var(--fa-msg-border);}',
    '.fa-msgd button,.fa-msgd select,.fa-msgd input{background:var(--fa-msg-chip-bg);color:var(--fa-msg-chip-fg);border:1px solid var(--fa-msg-chip-border);border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;font-family:inherit;}',
    '.fa-msgd select,.fa-msgd input{background:var(--fa-msg-input-bg);color:var(--fa-msg-input-fg);border:1px solid var(--fa-msg-input-border);border-radius:6px;}',
    '.fa-msgd-search{flex:1 1 220px;min-width:180px;}',
    '.fa-msgd-close{padding:0 8px;font-size:16px;line-height:20px;}',
    '.fa-msgd button:disabled{opacity:0.5;cursor:default;}',
    '.fa-msgd-row:focus-visible,.fa-msgd-list:focus-visible,.fa-msgd-content:focus-visible{outline:2px solid var(--fa-msg-acc);outline-offset:-2px;}',
    '.fa-msgd input:focus-visible,.fa-msgd select:focus-visible,.fa-msgd button:focus-visible{outline:2px solid var(--fa-msg-acc);outline-offset:1px;}'
  ].join('\n');

  // 調色盤 → CSS 自訂屬性。palette 為 FA 的 _getThemePalette() 回傳值；light 為是否淺色主題。
  function themeVars(palette, light) {
    var p = isObj(palette) ? palette : {};
    function pick(k, dark) { return typeof p[k] === 'string' && p[k] ? p[k] : dark; }
    return {
      '--fa-msg-bg': pick('windowBg', '#1b1f24'),
      '--fa-msg-border': pick('windowBorder', '#30363d'),
      '--fa-msg-fg': pick('chatText', '#e6edf3'),
      '--fa-msg-head-bg': pick('headerBg', '#161b22'),
      '--fa-msg-head-fg': pick('headerText', '#f0f6fc'),
      '--fa-msg-detail-bg': pick('detailBg', '#161b22'),
      '--fa-msg-detail-fg': pick('detailText', '#c9d1d9'),
      '--fa-msg-input-bg': pick('inputBg', '#0d1117'),
      '--fa-msg-input-fg': pick('inputText', '#e6edf3'),
      '--fa-msg-input-border': pick('inputBorder', '#30363d'),
      '--fa-msg-status-bg': pick('statusBg', '#21262d'),
      '--fa-msg-chip-bg': pick('detailBg', '#161b22'),
      '--fa-msg-chip-fg': pick('detailText', '#c9d1d9'),
      '--fa-msg-chip-border': pick('inputBorder', '#30363d'),
      '--fa-msg-danger': light ? '#cf222e' : '#f85149',
      '--fa-msg-on-danger': '#ffffff',
      '--fa-msg-acc': light ? '#0969da' : '#2f81f7',
      '--fa-msg-scheme': light ? 'light' : 'dark',
      '--fa-msg-overlay': light ? 'rgba(31, 35, 40, 0.35)' : 'rgba(1, 4, 9, 0.6)',
      '--fa-msg-shadow': '0 8px 24px rgba(0, 0, 0, 0.25)'
    };
  }

  // 訊息中心面板：兩區——「訊息」（虛擬列表＋詳情分頁）與「背景工作」（進度條、失敗原因一行、取消）。
  //   opts.store：訊息庫；opts.taskSource：createTaskSource 的結果；opts.rowH／viewportH；opts.setInterval／clearInterval（測試可注入）
  //   重繪：訊息庫變動與輪詢都經過節流（每秒至多一次）；列表節點原地重用。
  function createMessageCenter(doc, opts) {
    var o = Object.assign({ store: null, taskSource: null, now: function () { return Date.now(); },
      rowH: 44, viewportH: 320, pollMs: 2000, throttleMs: 1000,
      setTimeout: function (f, ms) { return setTimeout(f, ms); }, clearTimeout: function (h) { clearTimeout(h); }, maxBackoffMs: 60000 }, opts || {});
    var NL = String.fromCharCode(10);
    var root = doc.createElement('div');
    root.className = 'fa-msgc';
    if (root.style) root.style.display = 'none';
    var head = doc.createElement('div'); head.className = 'fa-msgc-head';
    var title = doc.createElement('span'); title.textContent = '訓練回報';
    var markAll = doc.createElement('button'); markAll.className = 'fa-msgc-markall'; markAll.textContent = '全部已讀';
    head.appendChild(title); head.appendChild(markAll);
    var listBox = doc.createElement('div'); listBox.className = 'fa-msgc-list';
    if (listBox.style) { listBox.style.height = o.viewportH + 'px'; listBox.style.overflowY = 'auto'; }
    var detail = doc.createElement('div'); detail.className = 'fa-msgc-detail';
    var nav = doc.createElement('div'); nav.className = 'fa-msgc-nav';
    var prev = doc.createElement('button'); prev.textContent = '上一頁';
    var next = doc.createElement('button'); next.textContent = '下一頁';
    var pageLabel = doc.createElement('span');
    nav.appendChild(prev); nav.appendChild(pageLabel); nav.appendChild(next);
    var tasksTitle = doc.createElement('div'); tasksTitle.className = 'fa-msgc-tasks-title'; tasksTitle.textContent = '背景工作';
    var tasksBox = doc.createElement('div'); tasksBox.className = 'fa-msgc-tasks';
    var emptyNote = doc.createElement('div'); emptyNote.className = 'fa-msgc-empty';
    tasksBox.appendChild(emptyNote);
    var lastPlaced = null;
    function placeRow(el) {
      var kids = Array.prototype.slice.call(tasksBox.children || []);
      var prev = lastPlaced || emptyNote;
      var want = kids.indexOf(prev) + 1;
      if (kids[want] !== el) tasksBox.insertBefore(el, kids[want] || null);
      lastPlaced = el;
    }
    function note(t) { emptyNote.textContent = t; if (emptyNote.style) emptyNote.style.display = t ? '' : 'none'; }
    var toast = doc.createElement('div'); toast.className = 'fa-msgc-toast';
    var unavailRow = doc.createElement('div'); unavailRow.className = 'fa-msgc-unavail';
    if (unavailRow.style) unavailRow.style.display = 'none';
    var unavailText = doc.createElement('span'); unavailText.className = 'fa-msgc-unavail-text';
    var retryBtn = doc.createElement('button'); retryBtn.className = 'fa-msgc-retry'; retryBtn.textContent = '重試';
    unavailRow.appendChild(unavailText); unavailRow.appendChild(retryBtn);
    [head, listBox, detail, nav, tasksTitle, unavailRow, tasksBox, toast].forEach(function (n) { root.appendChild(n); });

    var RECENT_N = o.recentN > 0 ? Math.floor(o.recentN) : 20;   // 面板只留最近 RECENT_N 則；完整列表在對話框裡
    var msgs = [], openId = null, openPage = 1, taskRows = Object.create(null), isOpen = false;
    var view = createListView(doc, listBox, { rowH: o.rowH, viewportH: o.viewportH, overscan: 3, render: renderRow });

    function firstLine(s) { return toStr(s).split(NL)[0]; }
    function renderRow(node, i) {
      var m = msgs[i];
      if (!m) return;
      var rk = m.id + '|' + m.read + '|' + m.status + '|' + firstLine(m.summary).slice(0, 80);
      if (node._k === rk) return;
      node._k = rk;
      node.className = 'fa-msgc-row' + (m.read ? '' : ' unread') + (m.status === 'failed' ? ' failed' : '');
      node.textContent = (m.read ? '' : '● ') + '[' + (STATE_LABEL[m.status] || m.status) + '] ' + clamp(firstLine(m.summary), 80);
      node.onclick = function () { select(m.id); };
    }
    function findMsg(mid) { for (var i = 0; i < msgs.length; i++) { if (msgs[i].id === mid) return msgs[i]; } return null; }
    function select(mid) {
      if (!o.store || !findMsg(mid)) return;
      o.store.markRead(mid);
      openId = mid; openPage = 1;
      showDetail();
      refreshMessages();
    }
    function showDetail() {
      var m = findMsg(openId);
      if (!m || !o.store) { detail.textContent = ''; pageLabel.textContent = ''; return; }
      var r = o.store.readPage(m.reportId, openPage);   // 與 AI 共用同一份分頁內容
      detail.textContent = r.ok ? r.text : '讀取失敗：' + r.error.message;
      pageLabel.textContent = r.ok ? '第 ' + r.page + ' / ' + r.pages + ' 頁' : '';
    }
    function go(delta) {
      var m = findMsg(openId);
      if (!m || !o.store) return;
      var target = openPage + delta;
      if (target < 1 || target > m.pages) return;
      openPage = target; showDetail();
    }
    prev.onclick = function () { go(-1); };
    next.onclick = function () { go(1); };
    markAll.onclick = function () { if (o.store) { o.store.markAllRead(); refreshMessages(); } };

    function refreshMessages() {
      msgs = o.store ? o.store.listMessages().slice(0, RECENT_N) : [];   // 面板只留最近 RECENT_N 則
      view.setTotal(msgs.length);
      view.refresh(listBox.scrollTop || 0);
      var unread = o.store ? o.store.unreadCount() : 0;
      var badge = badgeText(unread);
      markAll.textContent = badge ? '全部已讀（' + badge + '）' : '全部已讀';
    }
    function showToast(t) { toast.textContent = clamp(t, 200); }

    // ── 背景工作：服務不可用時只顯示一行狀態＋重試，不顯示假資料；輪詢失敗時指數退避，恢復後自動回到正常 ──
    function showUnavailable(show, msg) {
      if (unavailRow.style) unavailRow.style.display = show ? '' : 'none';
      unavailText.textContent = show ? '背景服務未載入（' + String(msg || '').replace(/^背景服務/, '') + '）' : '';
    }
    function setRowsVisible(on) {
      Object.keys(taskRows).forEach(function (id) { if (taskRows[id].el.style) taskRows[id].el.style.display = on ? '' : 'none'; });
    }
    function refreshTasks() {
      if (!o.taskSource) { note('背景服務未連線'); showUnavailable(false); return Promise.resolve(false); }
      return o.taskSource.list().then(function (list) {
        var h = o.taskSource.health();
        if (!h.ok) { showUnavailable(true, h.message); setRowsVisible(false); note(''); return false; }
        showUnavailable(false); setRowsVisible(true);
        var seen = Object.create(null);
        lastPlaced = null;
        note(list.length ? '' : '目前沒有背景工作');
        list.forEach(function (t) {
          seen[t.id] = true;
          var row = taskRows[t.id];   // 列依服務回傳順序（最新在前）重新排好
          if (!row) {
            var el = doc.createElement('div'); el.className = 'fa-msgc-task';
            var bar = doc.createElement('div'); bar.className = 'fa-msgc-bar';
            var text = doc.createElement('div'); text.className = 'fa-msgc-tasktext';
            var btn = doc.createElement('button'); btn.textContent = '取消';
            var track = doc.createElement('div'); track.className = 'fa-msgc-track';
            track.appendChild(bar);
            el.appendChild(track); el.appendChild(text); el.appendChild(btn);
            tasksBox.appendChild(el);
            el._jobId = t.id;
            row = taskRows[t.id] = { el: el, bar: bar, text: text, btn: btn, id: t.id };
            btn.onclick = function () {
              if (row.inFlight) return;   // 送出中再點：不重複送出
              row.inFlight = true; btn.disabled = true;
              o.taskSource.cancel(row.id).then(function (res) {
                row.inFlight = false;
                showToast(res.ok ? '已送出取消：' + row.id : res.message);
                btn.disabled = !row.lastCancelable;
              });
            };
          }
          placeRow(row.el);
          row.bar.style.width = t.percent + '%';
          row.text.textContent = taskLine(t, o.now());
          row.lastCancelable = t.state === 'running' || t.state === 'queued';
          row.btn.disabled = row.inFlight || !row.lastCancelable;
        });
        Object.keys(taskRows).forEach(function (id) {
          if (!seen[id]) { tasksBox.removeChild(taskRows[id].el); delete taskRows[id]; }
        });
        return true;
      }, function () { showUnavailable(true, SERVICE_UNAVAILABLE_MSG); setRowsVisible(false); note(''); return false; });
    }
    // 輪詢：成功時固定間隔；失敗時 pollMs × 2^次數，上限 maxBackoffMs；重試鈕按下或恢復後立即重設
    var pollTimer = null, taskFails = 0;
    function pollDelay() { return taskFails > 0 ? Math.min(o.maxBackoffMs, o.pollMs * Math.pow(2, Math.min(taskFails, 16))) : o.pollMs; }
    function schedulePoll() {
      if (!isOpen || !o.taskSource) return;
      if (pollTimer != null) o.clearTimeout(pollTimer);
      pollTimer = o.setTimeout(function () { pollTimer = null; refreshAndPoll(); }, pollDelay());
    }
    function refreshAndPoll() {
      if (!isOpen || !o.taskSource) return Promise.resolve(false);
      return refreshTasks().then(function (ok) { taskFails = ok ? 0 : taskFails + 1; schedulePoll(); return ok; },
        function () { taskFails++; schedulePoll(); return false; });
    }
    retryBtn.onclick = function () {
      taskFails = 0;
      if (pollTimer != null) { o.clearTimeout(pollTimer); pollTimer = null; }
      refreshAndPoll();
    };

    // 最近列表捲動：只重繪可視範圍
    listBox.onscroll = function () { view.refresh(listBox.scrollTop || 0, listBox.clientHeight || o.viewportH); };
    // ── 查看所有訊息：編輯器式的模態對話框（掛在 body，不是面板延伸）──
    var allBtn = doc.createElement('button');
    allBtn.className = 'fa-msgc-all';
    allBtn.textContent = '查看所有訊息';
    if (allBtn.style) allBtn.style.cssText = 'position:sticky; bottom:0; width:100%; margin-top:8px; padding:8px; cursor:pointer;';
    root.appendChild(allBtn);
    var dialog = createMessageDialog(doc, { store: o.store, now: o.now, rowH: 30, detailLineH: 18, storage: o.storage,
      onClose: o.onDialogClose, throttleMs: 300, setTimeout: function (f, ms) { return setTimeout(f, ms); } });
    allBtn.onclick = function () { dialog.open(); };
    function refreshAll() { if (!isOpen) return; refreshMessages(); }
    var throttledMessages = createThrottle(function () { refreshAll(); }, o.throttleMs, { now: o.now, schedule: function (f, ms) { return setTimeout(f, ms); } });
    var offStore = o.store && o.store.onChange ? o.store.onChange(function () { throttledMessages(); }) : function () {};

    return {
      el: root,
      dialog: dialog,
      open: function () {
        isOpen = true; if (root.style) root.style.display = '';
        refreshMessages(); refreshAndPoll();
      },
      close: function () {
        isOpen = false; if (root.style) root.style.display = 'none';
        if (pollTimer != null) { o.clearTimeout(pollTimer); pollTimer = null; }
      },
      isOpen: function () { return isOpen; },
      refreshMessages: refreshMessages,
      refreshTasks: refreshTasks,
      select: select,
      dispose: function () { offStore(); dialog.dispose(); if (pollTimer != null) o.clearTimeout(pollTimer); },
      _taskRows: function () { return Object.keys(taskRows).length; },
      _view: view,
      _lists: { recent: listBox }
    };
  }

  return {
    MAX_CHARS: MAX_CHARS,
    NEXT_STEP: NEXT_STEP,
    PAGE_MAX: PAGE_MAX,
    createMessageCenter: createMessageCenter,
    createMessageDialog: createMessageDialog,
    MSG_CSS: MSG_CSS,
    themeVars: themeVars,
    formatLocalTime: formatLocalTime,
    sourceLabel: sourceLabel,
    filterMessages: filterMessages,
    createStore: createStore,
    badgeText: badgeText,
    visibleRange: visibleRange,
    createThrottle: createThrottle,
    createListView: createListView,
    renderBell: renderBell,
    updateBell: updateBell,
    normalizeTask: normalizeTask,
    taskLine: taskLine,
    createTaskSource: createTaskSource,
    BODY_MAX: BODY_MAX,
    SUMMARY_BUDGET: SUMMARY_BUDGET,
    redact: redact,
    summarize: summarize,
    buildMessage: buildMessage,
    createFeedback: createFeedback,
    instrumentRun: instrumentRun,
    renderNode: renderNode,
    lineFull: lineFull,
    paginate: paginate,
    packPages: packPages,
    bodyOf: bodyOf,
    renderPage: renderPage,
    rebuildFromPages: rebuildFromPages
  };
}));
