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
        o.send(msg, { view: text, count: rep ? rep.items : sum.count, reportId: rep ? rep.reportId : null, messageId: rep ? rep.messageId : null });   // view＝給 UI 的摘要；msg＝給模型的完整訊息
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
    b.setAttribute('aria-label', unread > 0 ? '訓練回報，未讀 ' + unread + ' 則，點開訊息中心' : '訓練回報，已讀，點開訊息中心');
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
      var summaryText = summaryFor(id, N, M);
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
      return { reportId: id, messageId: m.id, summaryText: summaryText, pages: N, items: lines.length, perPage: M };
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
        var footer = '完整內容代號：' + id + '；共 ' + N + ' 頁、' + lines.length + ' 項，每頁最多 ' + M + ' 項（末頁可能較少）。' + NL +
          '尚未讀取：還有 ' + N + ' 頁未讀（用 read_training_page("' + id + '", 頁碼) 讀取第 1 到 ' + N + ' 頁）。';
        var sum = summarize(list, { maxChars: SUMMARY_BUDGET - footer.length - 1, tail: '（其餘見下方完整內容）' }).text;
        var text = (sum ? sum + NL : '') + footer;
        return text.length > SUMMARY_BUDGET ? text.slice(0, SUMMARY_BUDGET) : text;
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
      var text = redact(toStr(o2.text)).slice(0, SUMMARY_BUDGET);   // 保留換行，只截長度
      if (!text) return null;
      var source = normSource(o2.source || { kind: 'ai', name: 'AI' });
      return commitMessage([text], function () { return text; }, {
        type: o2.type === 'decision' || !o2.type ? 'decision' : toStr(o2.type),
        status: 'done', source: source, replyTo: typeof o2.replyTo === 'string' ? o2.replyTo : null
      });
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
    return { addReport: addReport, addNote: addNote, readPage: readPage, listMessages: listMessages, unreadCount: unreadCount,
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
    container.appendChild(inner);
    function setTotal(n) { total = Math.max(0, Number(n) || 0); if (inner.style) inner.style.height = (total * o.rowH) + 'px'; }
    function refresh(scrollTop) {
      var r = visibleRange({ total: total, rowH: o.rowH, viewportH: o.viewportH, scrollTop: scrollTop, overscan: o.overscan });
      Object.keys(pool).forEach(function (k) {
        var i = Number(k);
        if (i < r.start || i >= r.end) { inner.removeChild(pool[k]); delete pool[k]; }
      });
      for (var i = r.start; i < r.end; i++) {
        var node = pool[i];
        if (!node) {
          node = doc.createElement('div');
          if (node.style) node.style.top = (i * o.rowH) + 'px';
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
    el.setAttribute('aria-label', '訊息中心，未讀 0 則');
    return { el: el, badge: badge };
  }
  function updateBell(bell, unread) {
    var n = Number(unread) || 0;
    var text = badgeText(n);
    bell.badge.textContent = text;
    if (bell.badge.style) bell.badge.style.display = text ? '' : 'none';
    bell.el.setAttribute('aria-label', '訊息中心，未讀 ' + n + ' 則');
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
  function createTaskSource(service) {
    var inFlight = Object.create(null);
    var NL2 = String.fromCharCode(10);
    function call(fn) { return Promise.resolve().then(fn); }
    function oneLine(v, n) { return clamp(redact(toStr(v).split(NL2)[0]), n); }
    function errText(r, fallback) {
      var code = r && typeof r.code === 'string' && r.code ? r.code : fallback;
      return oneLine(code + '：' + toStr(r && r.message ? r.message : ''), 200);
    }
    function list() {
      return call(function () { return service.list(); }).then(function (r) {
        if (!r || r.ok !== true || !Array.isArray(r.jobs)) {
          return [normalizeTask({ id: '', state: 'unknown', reason: errText(r, 'LIST_FAILED') })];
        }
        return r.jobs.slice(0, 50).map(normalizeTask);   // 服務最多回 100 筆；面板只畫 50 筆
      }, function (e) {
        return [normalizeTask({ id: '', state: 'unknown', reason: oneLine((e && e.message) || e, 200) })];
      });
    }
    function status(id) {
      return call(function () { return service.status(id); }).then(function (r) {
        if (r && r.ok === true && isObj(r.job)) return normalizeTask(r.job);
        return normalizeTask({ id: toStr(id), state: 'unknown', reason: errText(r, 'STATUS_FAILED') });
      }, function (e) {
        return normalizeTask({ id: toStr(id), state: 'unknown', reason: oneLine((e && e.message) || e, 200) });
      });
    }
    function cancel(id) {
      var key = toStr(id);
      if (inFlight[key]) return Promise.resolve({ ok: false, code: 'IN_FLIGHT', message: '取消已送出，等待回覆' });
      inFlight[key] = true;
      return call(function () { return service.cancel(key); }).then(function (r) {
        delete inFlight[key];
        if (r && r.ok === true) {
          return { ok: true, id: key, state: toStr(r.state), alreadyFinished: r.alreadyFinished === true, processLeft: r.processLeft !== false };
        }
        return { ok: false, code: (r && r.code) || 'CANCEL_FAILED', message: errText(r, 'CANCEL_FAILED').replace(/^[^：]*：/, '') };
      }, function (e) {
        delete inFlight[key];
        return { ok: false, code: 'CANCEL_FAILED', message: oneLine((e && e.message) || e, 200) };
      });
    }
    return { list: list, status: status, cancel: cancel };
  }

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
    return s.name ? base + '：' + clamp(s.name, 40) : base;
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

  // 訊息中心面板：兩區——「訊息」（虛擬列表＋詳情分頁）與「背景工作」（進度條、失敗原因一行、取消）。
  //   opts.store：訊息庫；opts.taskSource：createTaskSource 的結果；opts.rowH／viewportH；opts.setInterval／clearInterval（測試可注入）
  //   重繪：訊息庫變動與輪詢都經過節流（每秒至多一次）；列表節點原地重用。
  function createMessageCenter(doc, opts) {
    var o = Object.assign({ store: null, taskSource: null, now: function () { return Date.now(); },
      rowH: 44, viewportH: 320, pollMs: 2000, throttleMs: 1000,
      setInterval: function (f, ms) { return setInterval(f, ms); }, clearInterval: function (h) { clearInterval(h); } }, opts || {});
    var NL = String.fromCharCode(10);
    var root = doc.createElement('div');
    root.className = 'fa-msgc';
    if (root.style) root.style.display = 'none';
    var head = doc.createElement('div'); head.className = 'fa-msgc-head';
    var title = doc.createElement('span'); title.textContent = '訊息中心';
    var markAll = doc.createElement('button'); markAll.className = 'fa-msgc-markall'; markAll.textContent = '全部已讀';
    head.appendChild(title); head.appendChild(markAll);
    var listBox = doc.createElement('div'); listBox.className = 'fa-msgc-list';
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
    function note(t) { emptyNote.textContent = t; if (emptyNote.style) emptyNote.style.display = t ? '' : 'none'; }
    var toast = doc.createElement('div'); toast.className = 'fa-msgc-toast';
    [head, listBox, detail, nav, tasksTitle, tasksBox, toast].forEach(function (n) { root.appendChild(n); });

    var msgs = [], openId = null, openPage = 1, taskRows = Object.create(null), pollHandle = null, isOpen = false;
    var view = createListView(doc, listBox, { rowH: o.rowH, viewportH: o.viewportH, overscan: 3, render: renderRow });

    function firstLine(s) { return toStr(s).split(NL)[0]; }
    function renderRow(node, i) {
      var m = msgs[i];
      if (!m) return;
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

    function refreshTasks() {
      if (!o.taskSource) { note('背景服務未連線'); return; }
      o.taskSource.list().then(function (list) {
        var seen = Object.create(null);
        note(list.length ? '' : '目前沒有背景工作');
        list.forEach(function (t) {
          seen[t.id] = true;
          var row = taskRows[t.id];   // 列依服務回傳順序（最新在前）重新排好：同一節點 appendChild 會移到最後

          if (!row) {
            var el = doc.createElement('div'); el.className = 'fa-msgc-task';
            var bar = doc.createElement('div'); bar.className = 'fa-msgc-bar';
            var text = doc.createElement('div'); text.className = 'fa-msgc-tasktext';
            var btn = doc.createElement('button'); btn.textContent = '取消';
            el.appendChild(bar); el.appendChild(text); el.appendChild(btn);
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
          tasksBox.appendChild(row.el);
          row.bar.style.width = t.percent + '%';
          row.text.textContent = taskLine(t, o.now());
          row.lastCancelable = t.state === 'running' || t.state === 'queued';
          row.btn.disabled = row.inFlight || !row.lastCancelable;
        });
        Object.keys(taskRows).forEach(function (id) {
          if (!seen[id]) { tasksBox.removeChild(taskRows[id].el); delete taskRows[id]; }
        });
      }, function () { note('背景服務暫時讀不到'); });
    }

    // ── 查看所有訊息（完整列表視圖）：與面板共用同一份訊息庫與已讀狀態 ──
    // 面板只留最近 RECENT_N 則；完整視圖列出全部（時間倒序），可篩選、搜尋、看全文與分頁、跳到被回應的那則。
    var RECENT_N = o.recentN > 0 ? Math.floor(o.recentN) : 20;
    var TYPE_LABEL = { training: '訓練', error: '錯誤', anomaly: '異常', decision: '決定' };
    var allBtn = doc.createElement('button');
    allBtn.className = 'fa-msgc-all';
    allBtn.textContent = '查看所有訊息';
    if (allBtn.style) allBtn.style.cssText = 'position:sticky; bottom:0; width:100%; margin-top:8px; padding:8px; cursor:pointer;';
    var fullBox = doc.createElement('div');
    fullBox.className = 'fa-msgc-full';
    if (fullBox.style) fullBox.style.display = 'none';
    var fullBack = doc.createElement('button');
    fullBack.className = 'fa-msgc-full-back';
    fullBack.textContent = '返回';
    function mkSelect(cls, options) {
      var sel = doc.createElement('select');
      sel.className = cls;
      options.forEach(function (pair) {
        var op = doc.createElement('option');
        op.value = pair[0];
        op.textContent = pair[1];
        sel.appendChild(op);
      });
      return sel;
    }
    var fType = mkSelect('fa-msgc-f-type', [['all', '全部類型'], ['training', '訓練'], ['error', '錯誤'], ['anomaly', '異常'], ['decision', '決定']]);
    var fSource = mkSelect('fa-msgc-f-source', [['all', '全部來源'], ['training-service', '訓練服務'], ['ai', 'AI'], ['user', '使用者'], ['system', '系統']]);
    var fStatus = mkSelect('fa-msgc-f-status', [['all', '全部狀態'], ['running', '進行中'], ['done', '完成'], ['failed', '失敗']]);
    var fRead = mkSelect('fa-msgc-f-read', [['all', '全部'], ['unread', '未讀'], ['read', '已讀']]);
    var fSearch = doc.createElement('input');
    fSearch.className = 'fa-msgc-f-search';
    fSearch.placeholder = '搜尋摘要';
    var fCount = doc.createElement('div');
    fCount.className = 'fa-msgc-f-count';
    var fHeadRow = doc.createElement('div');
    fHeadRow.className = 'fa-msgc-f-head';
    fHeadRow.textContent = '時間｜來源｜類型｜狀態｜摘要';
    var fListBox = doc.createElement('div');
    fListBox.className = 'fa-msgc-f-list';
    var fMeta = doc.createElement('div');
    fMeta.className = 'fa-msgc-f-meta';
    var fJump = doc.createElement('button');
    fJump.className = 'fa-msgc-f-jump';
    if (fJump.style) fJump.style.display = 'none';
    var fDetail = doc.createElement('div');
    fDetail.className = 'fa-msgc-f-detail';
    var fNav = doc.createElement('div');
    fNav.className = 'fa-msgc-f-nav';
    var fPrev = doc.createElement('button'); fPrev.textContent = '上一頁';
    var fNext = doc.createElement('button'); fNext.textContent = '下一頁';
    var fLabel = doc.createElement('span');
    fNav.appendChild(fPrev); fNav.appendChild(fLabel); fNav.appendChild(fNext);
    [fullBack, fType, fSource, fStatus, fRead, fSearch, fCount, fHeadRow, fListBox, fMeta, fJump, fDetail, fNav]
      .forEach(function (n) { fullBox.appendChild(n); });
    root.appendChild(allBtn);
    root.appendChild(fullBox);

    var fRows = [], fOpenId = null, fOpenPage = 1;
    var fview = createListView(doc, fListBox, { rowH: o.rowH, viewportH: 360, overscan: 3, render: renderFullRow });
    function fFind(mid) { for (var i = 0; i < fRows.length; i++) { if (fRows[i].id === mid) return fRows[i]; } return null; }
    function allMsgs() { return o.store ? o.store.listMessages() : []; }
    function renderFullRow(node, i) {
      var m = fRows[i];
      if (!m) return;
      node.className = 'fa-msgc-frow' + (m.read ? '' : ' unread') + (m.status === 'failed' ? ' failed' : '');
      node.textContent = (m.read ? '' : '● ') + formatLocalTime(m.time) + '｜' + sourceLabel(m.source) + '｜' +
        (TYPE_LABEL[m.type] || m.type) + '｜' + (STATE_LABEL[m.status] || m.status) + '｜' + clamp(firstLine(m.summary), 80);
      node.onclick = function () { fSelect(m.id); };
    }
    function refreshFull() {
      var all = allMsgs();
      fRows = filterMessages(all, { type: fType.value, status: fStatus.value, read: fRead.value, source: fSource.value, query: fSearch.value });
      fview.setTotal(fRows.length);
      fview.refresh(fListBox.scrollTop || 0);
      fCount.textContent = '符合 ' + fRows.length + ' 則（全部 ' + all.length + ' 則）';
    }
    function showFullDetail() {
      var all = allMsgs();
      var m = all.filter(function (x) { return x.id === fOpenId; })[0];
      if (!m || !o.store) { fDetail.textContent = ''; fLabel.textContent = ''; fMeta.textContent = ''; fJump.style.display = 'none'; return; }
      var replies = all.filter(function (x) { return x.replyTo === m.id; }).length;
      var parts = ['時間：' + formatLocalTime(m.time), '來源：' + sourceLabel(m.source), '類型：' + (TYPE_LABEL[m.type] || m.type)];
      if (replies) parts.push('已有 ' + replies + ' 則回應');
      fMeta.textContent = parts.join('｜');
      if (m.replyTo) {
        fJump.textContent = '↩ 回應的是：' + m.replyTo;
        if (fJump.style) fJump.style.display = '';
      } else if (fJump.style) fJump.style.display = 'none';
      var r = o.store.readPage(m.reportId, fOpenPage);
      fDetail.textContent = r.ok ? r.text : '讀取失敗：' + r.error.message;
      fLabel.textContent = r.ok ? '第 ' + r.page + ' / ' + r.pages + ' 頁' : '';
    }
    function fSelect(mid) {
      if (!o.store) return;
      o.store.markRead(mid);
      fOpenId = mid; fOpenPage = 1;
      showFullDetail();
      refreshAll();
    }
    // 跳到被回應的那則：清掉篩選、捲到它、打開它
    function fJumpTo(mid) {
      if (!allMsgs().some(function (x) { return x.id === mid; })) {
        fMeta.textContent = '原訊息已丟棄或不存在：' + mid;
        if (fJump.style) fJump.style.display = 'none';
        return;
      }
      fType.value = 'all'; fSource.value = 'all'; fStatus.value = 'all'; fRead.value = 'all'; fSearch.value = '';
      refreshFull();
      var idx = -1;
      for (var i = 0; i < fRows.length; i++) { if (fRows[i].id === mid) { idx = i; break; } }
      if (idx >= 0) { fListBox.scrollTop = idx * o.rowH; fview.refresh(fListBox.scrollTop); }
      fSelect(mid);
    }
    function fGo(delta) {
      var m = allMsgs().filter(function (x) { return x.id === fOpenId; })[0];
      if (!m) return;
      var target = fOpenPage + delta;
      if (target < 1 || target > m.pages) return;
      fOpenPage = target; showFullDetail();
    }
    fPrev.onclick = function () { fGo(-1); };
    fNext.onclick = function () { fGo(1); };
    fJump.onclick = function () { var m = allMsgs().filter(function (x) { return x.id === fOpenId; })[0]; if (m && m.replyTo) fJumpTo(m.replyTo); };
    fType.onchange = refreshFull;
    fSource.onchange = refreshFull;
    fStatus.onchange = refreshFull;
    fRead.onchange = refreshFull;
    fSearch.oninput = refreshFull;
    var bodyParts = [listBox, detail, nav, tasksTitle, tasksBox, toast, allBtn];
    var fullOpen = false;
    function setFullOpen(on) {
      fullOpen = on;
      bodyParts.forEach(function (n) { if (n.style) n.style.display = on ? 'none' : ''; });
      if (fullBox.style) fullBox.style.display = on ? '' : 'none';
    }
    function openAll() { setFullOpen(true); refreshFull(); }
    function closeAll() { setFullOpen(false); refreshMessages(); }
    allBtn.onclick = openAll;
    fullBack.onclick = closeAll;
    // 面板與完整視圖共用資料；變動時兩處都重讀（節流由呼叫端負責）
    function refreshAll() {
      if (!isOpen) return;
      refreshMessages();
      if (fullOpen) refreshFull();
    }
    var throttledMessages = createThrottle(function () { refreshAll(); }, o.throttleMs, { now: o.now, schedule: function (f, ms) { return setTimeout(f, ms); } });
    var throttledTasks = createThrottle(function () { if (isOpen) refreshTasks(); }, o.throttleMs, { now: o.now, schedule: function (f, ms) { return setTimeout(f, ms); } });
    var offStore = o.store && o.store.onChange ? o.store.onChange(function () { throttledMessages(); }) : function () {};

    return {
      el: root,
      open: function () {
        isOpen = true; if (root.style) root.style.display = '';
        refreshMessages(); refreshTasks();
        if (!pollHandle && o.taskSource) pollHandle = o.setInterval(function () { throttledTasks(); }, o.pollMs);
      },
      close: function () {
        isOpen = false; if (root.style) root.style.display = 'none';
        if (pollHandle) { o.clearInterval(pollHandle); pollHandle = null; }
      },
      isOpen: function () { return isOpen; },
      refreshMessages: refreshMessages,
      refreshTasks: refreshTasks,
      select: select,
      dispose: function () { offStore(); if (pollHandle) o.clearInterval(pollHandle); },
      _taskRows: function () { return Object.keys(taskRows).length; },
      openAll: openAll,
      closeAll: closeAll,
      isFullOpen: function () { return fullOpen; },
      _full: { refresh: refreshFull, jump: fJumpTo, select: fSelect, rows: function () { return fRows; }, view: fview,
        controls: { type: fType, source: fSource, status: fStatus, read: fRead, search: fSearch },
        meta: fMeta, detail: fDetail, jumpBtn: fJump, label: fLabel, next: fNext, prev: fPrev },
      _view: view
    };
  }

  return {
    MAX_CHARS: MAX_CHARS,
    NEXT_STEP: NEXT_STEP,
    PAGE_MAX: PAGE_MAX,
    createMessageCenter: createMessageCenter,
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
