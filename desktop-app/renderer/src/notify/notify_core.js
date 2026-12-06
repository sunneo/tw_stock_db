// notify_core.js — 通知中心的純函式核心（不碰 DOM、不做 I/O；node 與瀏覽器都能跑）。
// 設計與查證結果見 desktop-app/docs/REPORT.notify-center.md。
//
// 一筆通知 = 一個長時間工作（例如「影片報告」批次）。同一個工作用同一個 id 反覆更新，不會一直新增。
//   var n = FaNotifyCore.create({ now?, store?, max? })   // store = { load() -> array|null, save(array) }（可省）
//   n.start({ id, source, title, progress?:{current,total}, message?, items?:[{key,label}], actions?:[{id,label,run}] }) -> id
//   n.update(id, { message?, progress?, items? })          // items: 只更新有給 key 的子項（不存在就新增）
//   n.setItem(id, key, { status, detail? })               // status: ok | failed | skipped | running | queued
//   n.finish(id, { message? })    n.fail(id, reason)    n.cancel(id, message?)
//   n.markRead(id) / n.markRead()   n.clear({ finishedOnly? })   n.remove(id)
//   n.list() -> 最新在前的複本    n.get(id)    n.unreadCount()    n.summary(id)    n.estimateRemainingMs(id)
//   n.invokeAction(id, actionId) -> 呼叫來源提供的 run（重新載入後 run 不在了，回 {ok:false}）
//   n.subscribe(fn) -> 取消訂閱函式（每次變動都同步通知；畫面端自己節流）
//
// 狀態：queued -> running -> done | failed | canceled ；重新載入時仍是 queued／running 的會變成 interrupted（不自動續跑）。
// 保留上限 max（預設 100）：超過時先丟最舊的「已結束」項目，進行中的永遠不丟。
// 子項統計：summary() 回傳 {total, ok, failed, skipped, running, queued}。
// 預估剩餘時間：只看已結束子項的實際耗時平均；樣本數 < MIN_SAMPLES（3）就回 null，不猜。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaNotifyCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var DEFAULT_MAX = 100, MIN_SAMPLES = 3;
  var FINAL = { done: 1, failed: 1, canceled: 1, interrupted: 1 };
  var SUB_STATUS = { queued: 1, running: 1, ok: 1, failed: 1, skipped: 1 };
  var NOT_RUNNING = { queued: 1, running: 1 };

  function str(v) { return v == null ? '' : String(v); }
  function copyItem(it) {
    return JSON.parse(JSON.stringify(it, function (k, v) { return k === 'run' ? undefined : v; }));
  }

  function create(opts) {
    var o = opts || {};
    var now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
    var store = o.store || null;
    var max = o.max > 0 ? Math.floor(o.max) : DEFAULT_MAX;
    var items = [];           // 最舊在前；list() 會反過來
    var handlers = Object.create(null);  // itemId -> { actionId -> run }（不存進 store）
    var listeners = [];

    function find(id) { for (var i = 0; i < items.length; i++) { if (items[i].id === id) { return items[i]; } } return null; }
    function emit() {
      if (store && typeof store.save === 'function') { try { store.save(items.map(copyItem)); } catch (e) { /* 存不下就算了，記憶體中仍可用 */ } }
      listeners.slice().forEach(function (fn) { try { fn(); } catch (e) { /* 監聽者自己的錯誤不影響核心 */ } });
    }
    function trim() {
      while (items.length > max) {
        var idx = -1;
        for (var i = 0; i < items.length; i++) { if (FINAL[items[i].status]) { idx = i; break; } }
        if (idx < 0) { break; }  // 全部都還在進行中：不丟任何一筆
        handlers[items[idx].id] = undefined; items.splice(idx, 1);
      }
    }
    function touch(it) { it.updatedAt = now(); }
    function mkSub(s) {
      var st = SUB_STATUS[s.status] ? s.status : 'queued';
      return { key: str(s.key), label: str(s.label), status: st, detail: str(s.detail), startedAt: null, endedAt: null };
    }
    function setSubStatus(sub, status, detail) {
      var t = now();
      if (status === 'running' && sub.startedAt == null) { sub.startedAt = t; }
      if (status === 'ok' || status === 'failed' || status === 'skipped') {
        if (sub.startedAt == null) { sub.startedAt = t; }
        sub.endedAt = t;
      }
      if (status === 'queued' || status === 'running') { sub.endedAt = null; }
      sub.status = status;
      if (detail !== undefined) { sub.detail = str(detail); }
    }
    function applyProgress(it, p) {
      if (!p || typeof p !== 'object') { return; }
      if (p.current != null) { it.progress.current = Math.max(0, +p.current || 0); }
      if (p.total != null) { it.progress.total = Math.max(0, +p.total || 0); }
    }
    function mergeItems(it, list) {
      (Array.isArray(list) ? list : []).forEach(function (s) {
        if (!s || typeof s !== 'object') { return; }
        var key = str(s.key);
        var sub = it.items.filter(function (x) { return x.key === key; })[0];
        if (!sub) { sub = mkSub({ key: key, label: s.label != null ? s.label : key }); it.items.push(sub); }
        if (s.label != null) { sub.label = str(s.label); }
        if (s.status) { setSubStatus(sub, SUB_STATUS[s.status] ? s.status : sub.status, s.detail); }
        else if (s.detail !== undefined) { sub.detail = str(s.detail); }
      });
      if (it.items.length && it.progress.total === 0) { it.progress.total = it.items.length; }
    }

    // 重新載入：進行中的變成中斷（不續跑）
    function restore(list) {
      items = [];
      (Array.isArray(list) ? list : []).forEach(function (raw) {
        if (!raw || typeof raw !== 'object' || !raw.id) { return; }
        var it = copyItem(raw);
        it.items = Array.isArray(it.items) ? it.items : [];
        it.progress = it.progress || { current: 0, total: 0 };
        it.actions = Array.isArray(it.actions) ? it.actions : [];
        it.read = !!it.read;
        if (NOT_RUNNING[it.status]) {
          it.status = 'interrupted'; it.message = '中斷（頁面重新載入，未續跑）'; it.endedAt = it.endedAt || now();
          it.items.forEach(function (s) { if (s.status === 'running' || s.status === 'queued') { s.status = 'failed'; s.detail = s.detail || '中斷'; s.endedAt = s.endedAt || now(); } });
          it.read = false;
        }
        items.push(it);
      });
      trim();
    }
    if (store && typeof store.load === 'function') {
      var loaded = null;
      try { loaded = store.load(); } catch (e) { loaded = null; }
      restore(loaded);
    }

    function start(spec) {
      var s = spec || {};
      var id = str(s.id) || ('n' + Math.random().toString(36).slice(2, 10));
      var existing = find(id);
      if (existing) {  // 同一個工作：更新同一筆
        if (s.title != null) { existing.title = str(s.title); }
        if (s.message != null) { existing.message = str(s.message); }
        if (s.stage != null) { existing.stage = str(s.stage); }
        if (!FINAL[existing.status] && existing.status !== 'running') { existing.status = 'running'; }
        applyProgress(existing, s.progress);
        mergeItems(existing, s.items);
        if (Array.isArray(s.actions)) { setActions(existing, s.actions); }
        touch(existing); emit(); return id;
      }
      var it = {
        id: id, source: str(s.source), title: str(s.title), status: s.queued ? 'queued' : 'running',
        message: str(s.message), stage: str(s.stage), progress: { current: 0, total: 0 }, items: [], actions: [],
        createdAt: now(), startedAt: now(), endedAt: null, updatedAt: now(), read: false
      };
      applyProgress(it, s.progress);
      mergeItems(it, s.items);
      setActions(it, s.actions);
      items.push(it); trim(); emit(); return id;
    }
    function setActions(it, list) {
      handlers[it.id] = Object.create(null);
      it.actions = (Array.isArray(list) ? list : []).filter(function (a) { return a && a.id; }).map(function (a) {
        if (typeof a.run === 'function') { handlers[it.id][str(a.id)] = a.run; }
        return { id: str(a.id), label: str(a.label || a.id) };
      });
    }
    function update(id, p) {
      var it = find(id); if (!it || FINAL[it.status]) { return false; }
      var s = p || {};
      if (s.message != null) { it.message = str(s.message); }
      if (s.stage != null) { it.stage = str(s.stage); }
      if (s.title != null) { it.title = str(s.title); }
      if (it.status === 'queued' && (s.progress || s.items)) { it.status = 'running'; it.startedAt = it.startedAt || now(); }
      applyProgress(it, s.progress); mergeItems(it, s.items);
      touch(it); emit(); return true;
    }
    function setItem(id, key, p) {
      var it = find(id); if (!it || FINAL[it.status]) { return false; }
      mergeItems(it, [{ key: key, status: p && p.status, detail: p && p.detail, label: p && p.label }]);
      touch(it); emit(); return true;
    }
    function settle(id, status, message) {
      var it = find(id); if (!it || FINAL[it.status]) { return false; }
      it.status = status; it.endedAt = now(); touch(it);
      if (message != null) { it.message = str(message); }
      it.progress.current = status === 'done' ? Math.max(it.progress.current, it.progress.total) : it.progress.current;
      it.items.forEach(function (s) { if (s.status === 'running' || s.status === 'queued') { setSubStatus(s, 'skipped', s.detail || '工作結束時未執行'); } });
      it.read = false;
      trim(); emit(); return true;
    }
    function finish(id, p) { return settle(id, 'done', p && p.message); }
    function fail(id, reason) { return settle(id, 'failed', str(reason) || '失敗（原因未知）'); }
    function cancel(id, message) { return settle(id, 'canceled', message != null ? message : '已取消'); }

    function markRead(id) {
      if (id == null) { items.forEach(function (it) { it.read = true; }); emit(); return true; }
      var it = find(id); if (!it) { return false; }
      it.read = true; emit(); return true;
    }
    function remove(id) {
      var it = find(id); if (!it || NOT_RUNNING[it.status]) { return false; }
      items = items.filter(function (x) { return x !== it; }); delete handlers[id]; emit(); return true;
    }
    function clear(p) {
      var finishedOnly = !p || p.finishedOnly !== false;
      items = items.filter(function (it) {
        var drop = finishedOnly ? !!FINAL[it.status] : !NOT_RUNNING[it.status] || !!FINAL[it.status];
        if (drop) { delete handlers[it.id]; }
        return !drop;
      });
      emit();
    }
    function invokeAction(id, actionId) {
      var it = find(id); if (!it) { return { ok: false, error: '找不到這筆通知' }; }
      var run = handlers[id] && handlers[id][str(actionId)];
      if (typeof run !== 'function') { return { ok: false, error: '這個動作在本次執行中已不可用（重新載入後來源需重新提供）' }; }
      try { return { ok: true, result: run(copyItem(it)) }; } catch (e) { return { ok: false, error: str((e && e.message) || e) }; }
    }

    function summary(id) {
      var it = find(id); if (!it) { return null; }
      var out = { total: it.items.length, ok: 0, failed: 0, skipped: 0, running: 0, queued: 0 };
      it.items.forEach(function (s) { out[s.status] = (out[s.status] || 0) + 1; });
      return out;
    }
    function percent(it) {
      if (!it.progress.total) { return null; }
      return Math.min(100, Math.round((it.progress.current / it.progress.total) * 100));
    }
    // 只用已結束子項的實際耗時；樣本數不足回 null（畫面就不顯示）
    function estimateRemainingMs(id) {
      var it = find(id); if (!it || FINAL[it.status]) { return null; }
      var samples = [];
      items.forEach(function (x) {
        x.items.forEach(function (s) {
          if ((s.status === 'ok' || s.status === 'failed') && s.startedAt != null && s.endedAt != null && s.endedAt >= s.startedAt) {
            samples.push(s.endedAt - s.startedAt);
          }
        });
      });
      if (samples.length < MIN_SAMPLES) { return null; }
      var avg = samples.reduce(function (a, b) { return a + b; }, 0) / samples.length;
      var left = it.progress.total ? Math.max(0, it.progress.total - it.progress.current) : it.items.filter(function (s) { return s.status === 'queued' || s.status === 'running'; }).length;
      return Math.round(avg * left);
    }
    function unreadCount() { return items.filter(function (it) { return FINAL[it.status] && !it.read; }).length; }
    function list() { return items.slice().reverse().map(copyItem); }
    function get(id) { var it = find(id); return it ? copyItem(it) : null; }
    function subscribe(fn) {
      if (typeof fn !== 'function') { return function () {}; }
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
    }

    return {
      start: start, update: update, setItem: setItem, finish: finish, fail: fail, cancel: cancel,
      markRead: markRead, remove: remove, clear: clear, list: list, get: get,
      unreadCount: unreadCount, summary: summary, percent: function (id) { var it = find(id); return it ? percent(it) : null; },
      estimateRemainingMs: estimateRemainingMs, invokeAction: invokeAction, subscribe: subscribe,
      restore: restore, MAX: max
    };
  }

  return { create: create, DEFAULT_MAX: DEFAULT_MAX, MIN_SAMPLES: MIN_SAMPLES };
}));
