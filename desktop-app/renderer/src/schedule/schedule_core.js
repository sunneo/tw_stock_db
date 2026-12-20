// schedule_core.js — 排程器的純函式核心（不碰 DOM、不做 I/O、不呼叫模型；node 與瀏覽器都能跑）。
//
// 一個排程 = 一個任務（title＋prompt）＋一個時間規則（spec）。到點時由外層（floating-assistant.js）開一個獨立對話、
// 把 prompt 丟進去執行；這裡只負責「什麼時候該跑、要不要跳過、下一次／上一次是什麼時候、存檔」。
//
// 時間規則 spec（時間用本機時區）：
//   { kind: 'once', at: ms }
//   { kind: 'interval', everyMinutes: n>=1, startAt: ms }          // 從 startAt 起每 n 分鐘一次
//   { kind: 'daily', time: 'HH:MM' }                              // 每天
//   { kind: 'weekly', days: [0..6]（0＝週日）, time: 'HH:MM' }     // 每週指定幾天
// 結束條件（都可省，省略＝沒有結束時間，無限重複）：
//   endAt: ms|null（超過就不再觸發）、 maxRuns: 正整數|null（觸發滿這麼多次就結束）
//
// 重疊策略 overlap（每個任務各自設定）：
//   'skip'     （預設）前一次還在跑、又到點 → 這次跳過，留下一筆「已跳過」紀錄（不排隊、不補跑）
//   'parallel' 不管前一次，照跑（會有兩個獨立對話同時在跑）
//
// 錯過的時間（App 關著、睡眠）不補跑：到點檢查時只觸發一次，下一次從「現在」往後算。
//
// 用法：
//   var S = FaScheduleCore.create({ now?: () => ms, store?: { load() -> obj|null, save(obj) }, newId?: () => string, maxLog? })
//   S.add({ title, prompt, spec, overlap?, endAt?, maxRuns? }) -> { ok, job } | { ok:false, error }
//   S.update(id, patch) -> { ok, job } | { ok:false, error }    // patch 可含 title、prompt、spec、overlap、endAt、maxRuns、enabled
//   S.cancel(id) -> { ok }                                       // 取消：不再觸發，紀錄保留
//   S.setEnabled(id, bool) -> { ok, job }                        // 暫停／恢復（暫停時 nextRunAt 為 null）
//   S.list({ includeCancelled? }) -> 任務複本陣列（含 status 與下一次、上一次時間）
//   S.get(id) -> 任務複本 | null
//   S.due(nowMs?) -> [{ jobId, action:'run'|'skip', scheduledFor, reason? }]   // 會更新狀態（開始、跳過、推進下一次）
//   S.finish(jobId, { ok, summary?, at? }) -> { ok }             // 一次執行結束（清掉「執行中」）
//   S.log({ jobId?, limit? }) -> 紀錄（最新在前）
//   S.nextRunAfter(spec, afterMs) -> ms | null                   // 純函式：下一次觸發時間（嚴格大於 afterMs）
//   S.validate(spec, opts?) -> { ok, spec, error? }              // 純函式：檢查並正規化時間規則
//
// status：active（會再觸發）｜paused（已暫停）｜ended（已達結束條件）｜cancelled（已取消）

(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaScheduleCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_MAX_LOG = 300;
  var OVERLAPS = { skip: 1, parallel: 1 };
  var MAX_SEARCH_DAYS = 8;

  function str(v) { return v == null ? '' : String(v); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function parseHHMM(s) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(str(s).trim());
    if (!m) return null;
    var h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    return { h: h, m: mi, text: pad2(h) + ':' + pad2(mi) };
  }

  function localAt(y, mo, d, h, mi) { return new Date(y, mo, d, h, mi, 0, 0).getTime(); }

  // 檢查並正規化時間規則。回傳新物件，不改傳入的 spec。
  function validate(spec) {
    if (!spec || typeof spec !== 'object') return { ok: false, error: '缺少時間規則' };
    var out = { kind: spec.kind };
    if (spec.kind === 'once') {
      var at = Number(spec.at);
      if (!isFinite(at) || at <= 0) return { ok: false, error: '單次排程需要有效的觸發時間（at）' };
      out.at = at;
    } else if (spec.kind === 'interval') {
      var every = Number(spec.everyMinutes);
      if (!isFinite(every) || every < 1 || Math.floor(every) !== every) return { ok: false, error: '間隔排程的分鐘數必須是 1 以上的整數' };
      out.everyMinutes = every;
      var anchor = spec.startAt == null ? NaN : Number(spec.startAt);
      if (!isFinite(anchor) || anchor <= 0) return { ok: false, error: '間隔排程需要起算時間（startAt）' };
      out.startAt = anchor;
    } else if (spec.kind === 'daily' || spec.kind === 'weekly') {
      var t = parseHHMM(spec.time);
      if (!t) return { ok: false, error: '時間格式必須是 HH:MM（24 小時制）' };
      out.time = t.text;
      if (spec.kind === 'weekly') {
        if (!Array.isArray(spec.days) || !spec.days.length) return { ok: false, error: '每週排程至少要選一天' };
        var seen = {}, days = [];
        for (var i = 0; i < spec.days.length; i++) {
          var d = Number(spec.days[i]);
          if (Math.floor(d) !== d || d < 0 || d > 6) return { ok: false, error: '星期必須是 0（週日）到 6（週六）' };
          if (!seen[d]) { seen[d] = 1; days.push(d); }
        }
        days.sort(function (a, b) { return a - b; });
        out.days = days;
      }
    } else {
      return { ok: false, error: '不認得的時間規則：' + str(spec.kind) + '（可用 once／interval／daily／weekly）' };
    }
    return { ok: true, spec: out };
  }

  // 下一次觸發時間（嚴格大於 afterMs）。回傳 null 表示不會再觸發（單次已過、或超過 endAt）。
  function nextRunAfter(spec, afterMs) {
    var v = validate(spec);
    if (!v.ok) return null;
    var s = v.spec, after = Number(afterMs), next = null;
    // validate 只保留時間規則本身；結束時間從原始 spec 取（spec.endAt 可省）
    if (spec.endAt != null && spec.endAt !== '') s.endAt = Number(spec.endAt);
    if (s.kind === 'once') {
      next = s.at > after ? s.at : null;
    } else if (s.kind === 'interval') {
      var step = s.everyMinutes * 60000;
      if (s.startAt > after) next = s.startAt;
      else next = s.startAt + (Math.floor((after - s.startAt) / step) + 1) * step;
    } else {
      var tp = parseHHMM(s.time), base = new Date(after);
      var allowed = null;
      if (s.kind === 'weekly') { allowed = {}; s.days.forEach(function (d) { allowed[d] = 1; }); }
      for (var k = 0; k < MAX_SEARCH_DAYS && next == null; k++) {
        var day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + k, tp.h, tp.m, 0, 0);
        if (allowed && !allowed[day.getDay()]) continue;
        var cand = day.getTime();
        if (cand > after) next = cand;
      }
    }
    if (next != null && s.endAt != null && next > s.endAt) return null;
    return next;
  }

  function copyJob(j) { return JSON.parse(JSON.stringify(j)); }

  // 任務來源：由遠端任務（別台機器交來的需求）建立的排程才有 origin；本機建立的是 null。
  function normalizeOrigin(o) {
    if (!o || typeof o !== 'object') return null;
    var fromId = str(o.fromId).trim();
    if (!fromId) return null;
    return { fromId: fromId, fromName: str(o.fromName).trim() || fromId };
  }

  // 由「正在執行 schedule_add 的對話」推出來源：對話本身是遠端來的（entry.remote），或它是某個排程的執行對話且該排程來自遠端。
  // getJob(jobId) -> 任務（含 origin）或 null。找不到來源就回傳 null（＝本機）。
  function originFromEntry(entry, getJob) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.remote && entry.remote.fromId) return normalizeOrigin({ fromId: entry.remote.fromId, fromName: entry.remote.fromName });
    if (entry.scheduled && entry.scheduled.jobId && typeof getJob === 'function') {
      var j = getJob(entry.scheduled.jobId);
      if (j && j.origin) return normalizeOrigin(j.origin);
    }
    return null;
  }

  // 排程執行產生的對話要不要分享給群組：只有來源是遠端的排程才分享（沿用既有的對話分享機制）。
  function shouldShareRun(job) { return !!(job && job.origin && job.origin.fromId); }

  function create(opts) {
    opts = opts || {};
    var nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var store = opts.store || null;
    var maxLog = opts.maxLog > 0 ? opts.maxLog : DEFAULT_MAX_LOG;
    var seq = 0;
    var newId = typeof opts.newId === 'function' ? opts.newId : function () {
      seq += 1; return 'sch_' + nowFn().toString(36) + '_' + seq.toString(36) + Math.random().toString(36).slice(2, 6);
    };

    var state = { jobs: {}, order: [], log: [] };
    if (store && typeof store.load === 'function') {
      var loaded = null;
      try { loaded = store.load(); } catch (_) { loaded = null; }
      if (loaded && typeof loaded === 'object') {
        if (loaded.jobs && typeof loaded.jobs === 'object') state.jobs = loaded.jobs;
        if (Array.isArray(loaded.order)) state.order = loaded.order.filter(function (id) { return state.jobs[id]; });
        if (Array.isArray(loaded.log)) state.log = loaded.log.slice(0, maxLog);
        // 重新載入時仍標成執行中的，代表上次還沒結束（App 關掉了）：清掉執行中，留下紀錄
        Object.keys(state.jobs).forEach(function (id) {
          var j = state.jobs[id];
          if (j.running) { j.running = false; j.lastStatus = 'interrupted'; pushLog(state, { type: 'interrupted', jobId: id, at: nowFn(), reason: '上次執行時 App 關閉，未完成' }); }
        });
        Object.keys(state.jobs).forEach(function (id) { if (state.order.indexOf(id) < 0) state.order.push(id); });
      }
    }

    function save() {
      if (store && typeof store.save === 'function') {
        try { store.save(JSON.parse(JSON.stringify(state))); } catch (_) { /* 存檔失敗不影響排程本身 */ }
      }
    }

    function pushLog(st, entry) {
      st.log.unshift(entry);
      if (st.log.length > maxLog) st.log.length = maxLog;
    }

    function statusOf(j, now) {
      if (j.cancelled) return 'cancelled';
      if (!j.enabled) return 'paused';
      if (j.nextRunAt == null) return 'ended';
      return 'active';
    }

    function view(j) {
      var c = copyJob(j);
      c.status = statusOf(j, nowFn());
      return c;
    }

    function specWithEnds(j) {
      var s = copyJob(j.spec);
      if (j.endAt != null) s.endAt = j.endAt;
      if (j.maxRuns != null) s.maxRuns = j.maxRuns;
      return s;
    }

    function computeNext(j, afterMs) {
      if (j.cancelled || !j.enabled) return null;
      if (j.maxRuns != null && j.runs >= j.maxRuns) return null;
      return nextRunAfter(specWithEnds(j), afterMs);
    }

    function normalizeEnds(input, errOut) {
      var endAt = null, maxRuns = null;
      if (input.endAt != null && input.endAt !== '') {
        endAt = Number(input.endAt);
        if (!isFinite(endAt) || endAt <= 0) { errOut.error = '結束時間格式不對'; return null; }
      }
      if (input.maxRuns != null && input.maxRuns !== '') {
        maxRuns = Number(input.maxRuns);
        if (Math.floor(maxRuns) !== maxRuns || maxRuns < 1) { errOut.error = '最多執行次數必須是 1 以上的整數'; return null; }
      }
      return { endAt: endAt, maxRuns: maxRuns };
    }

    function add(input) {
      input = input || {};
      var title = str(input.title).trim(), prompt = str(input.prompt).trim();
      if (!title) return { ok: false, error: '缺少排程名稱' };
      if (!prompt) return { ok: false, error: '缺少要執行的內容（prompt）' };
      var v = validate(input.spec);
      if (!v.ok) return { ok: false, error: v.error };
      var overlap = input.overlap == null ? 'skip' : str(input.overlap);
      if (!OVERLAPS[overlap]) return { ok: false, error: '重疊策略只能是 skip 或 parallel' };
      var err = {};
      var ends = normalizeEnds(input, err);
      if (!ends) return { ok: false, error: err.error };
      var now = nowFn();
      var s = v.spec;
      if (s.kind === 'interval' && s.startAt == null) s.startAt = now;
      var j = {
        id: newId(), title: title, prompt: prompt, spec: s, overlap: overlap, origin: normalizeOrigin(input.origin),
        endAt: ends.endAt, maxRuns: ends.maxRuns, enabled: input.enabled === false ? false : true, cancelled: false,
        runs: 0, running: false, runningSince: null, lastStartedAt: null, lastRunAt: null, lastStatus: null, lastSummary: null,
        createdAt: now, updatedAt: now, nextRunAt: null,
      };
      j.nextRunAt = computeNext(j, now);
      state.jobs[j.id] = j; state.order.push(j.id);
      pushLog(state, { type: 'added', jobId: j.id, at: now, reason: title });
      save();
      return { ok: true, job: view(j) };
    }

    function update(id, patch) {
      var j = state.jobs[id];
      if (!j) return { ok: false, error: '找不到這個排程' };
      if (j.cancelled) return { ok: false, error: '這個排程已取消，不能修改' };
      patch = patch || {};
      var next = copyJob(j), now = nowFn(), scheduleChanged = false;
      if (patch.title != null) { next.title = str(patch.title).trim(); if (!next.title) return { ok: false, error: '排程名稱不能是空的' }; }
      if (patch.prompt != null) { next.prompt = str(patch.prompt).trim(); if (!next.prompt) return { ok: false, error: '內容不能是空的' }; }
      if (patch.overlap != null) { if (!OVERLAPS[str(patch.overlap)]) return { ok: false, error: '重疊策略只能是 skip 或 parallel' }; next.overlap = str(patch.overlap); }
      if (patch.spec != null) {
        var v = validate(patch.spec);
        if (!v.ok) return { ok: false, error: v.error };
        next.spec = v.spec; if (v.spec.kind === 'interval' && patch.spec.startAt == null) next.spec.startAt = now;
        scheduleChanged = true;
      }
      if (patch.endAt !== undefined || patch.maxRuns !== undefined) {
        var err = {};
        var ends = normalizeEnds({ endAt: patch.endAt !== undefined ? patch.endAt : next.endAt, maxRuns: patch.maxRuns !== undefined ? patch.maxRuns : next.maxRuns }, err);
        if (!ends) return { ok: false, error: err.error };
        next.endAt = ends.endAt; next.maxRuns = ends.maxRuns; scheduleChanged = true;
      }
      if (patch.enabled !== undefined) { next.enabled = !!patch.enabled; scheduleChanged = true; }
      next.updatedAt = now;
      if (scheduleChanged) next.nextRunAt = computeNext(next, now);
      // 只有 spec 相關欄位改變時才重算；執行中的不影響（finish 時不動 nextRunAt）
      state.jobs[id] = next;
      pushLog(state, { type: 'updated', jobId: id, at: now, reason: Object.keys(patch).join(',') });
      save();
      return { ok: true, job: view(next) };
    }

    function setEnabled(id, on) { return update(id, { enabled: !!on }); }

    function cancel(id) {
      var j = state.jobs[id];
      if (!j) return { ok: false, error: '找不到這個排程' };
      if (j.cancelled) return { ok: true };
      j.cancelled = true; j.enabled = false; j.nextRunAt = null; j.updatedAt = nowFn();
      pushLog(state, { type: 'cancelled', jobId: id, at: j.updatedAt, reason: j.title });
      save();
      return { ok: true };
    }

    function list(opts2) {
      var includeCancelled = !!(opts2 && opts2.includeCancelled);
      var now = nowFn();
      return state.order.map(function (id) { return state.jobs[id]; })
        .filter(function (j) { return j && (includeCancelled || !j.cancelled); })
        .map(function (j) { var c = view(j); c.status = statusOf(j, now); return c; });
    }

    function get(id) { var j = state.jobs[id]; return j ? view(j) : null; }

    function due(nowArg) {
      var now = nowArg == null ? nowFn() : Number(nowArg), out = [], changed = false;
      state.order.forEach(function (id) {
        var j = state.jobs[id];
        if (!j || j.cancelled || !j.enabled || j.nextRunAt == null || j.nextRunAt > now) return;
        var scheduledFor = j.nextRunAt;
        if (j.running && j.overlap === 'skip') {
          out.push({ jobId: id, action: 'skip', scheduledFor: scheduledFor, reason: '前一次還在執行，這次跳過' });
          pushLog(state, { type: 'skipped', jobId: id, at: now, scheduledFor: scheduledFor, reason: '前一次還在執行（' + j.lastStartedAt + '起），這次跳過' });
        } else {
          j.runs += 1; j.running = true; j.runningSince = now; j.lastStartedAt = now;
          out.push({ jobId: id, action: 'run', scheduledFor: scheduledFor });
          pushLog(state, { type: 'started', jobId: id, at: now, scheduledFor: scheduledFor, reason: '第 ' + j.runs + ' 次' });
        }
        // 錯過的不補跑：下一次一律從「現在」往後算
        j.nextRunAt = computeNext(j, now);
        if (j.nextRunAt == null) j.endedAt = now;
        changed = true;
      });
      if (changed) save();
      return out;
    }

    function finish(id, res) {
      var j = state.jobs[id];
      if (!j) return { ok: false, error: '找不到這個排程' };
      res = res || {};
      var at = res.at == null ? nowFn() : Number(res.at);
      j.running = false; j.runningSince = null; j.lastRunAt = at;
      j.lastStatus = res.ok === false ? 'failed' : 'done';
      j.lastSummary = res.summary == null ? null : str(res.summary).slice(0, 300);
      pushLog(state, { type: res.ok === false ? 'failed' : 'finished', jobId: id, at: at, reason: j.lastSummary || '' });
      save();
      return { ok: true };
    }

    function log(opts2) {
      var limit = opts2 && opts2.limit > 0 ? opts2.limit : maxLog;
      var jobId = opts2 && opts2.jobId;
      return state.log.filter(function (e) { return !jobId || e.jobId === jobId; }).slice(0, limit).map(function (e) { return JSON.parse(JSON.stringify(e)); });
    }

    function exportState() { return JSON.parse(JSON.stringify(state)); }

    return {
      add: add, update: update, setEnabled: setEnabled, cancel: cancel, list: list, get: get,
      due: due, finish: finish, log: log, exportState: exportState,
      nextRunAfter: nextRunAfter, validate: validate,
    };
  }

  return { create: create, nextRunAfter: nextRunAfter, validate: validate, parseHHMM: parseHHMM, localAt: localAt, normalizeOrigin: normalizeOrigin, originFromEntry: originFromEntry, shouldShareRun: shouldShareRun };
}));
