// notify_ui.js — 通知中心的畫面（鈴鐺＋面板）與系統通知橋接。依賴 FaNotifyCore（notify_core.js）。
// 設計見 desktop-app/docs/REPORT.notify-center.md。
//   var ui = FaNotifyUi.mount({ core: n, doc: document, desktop: window.desktopAPI, hostEl: 頂列元素（可省，省略就固定在右上角）, dev: false })
//   ui.bell（DOM）、ui.panel（DOM）、ui.open()、ui.close()、ui.isOpen()、ui.destroy()
// 畫面更新節流：每 250 毫秒最多重畫一次（進度一直來也不會卡住頁面）。
// 子項清單：一次只建 SUB_PAGE（50）筆，按「載入更多」才加，850 項也不會一次建立全部節點。
// 系統通知：只在視窗不在前景時、工作完成或失敗才送。桌面版走 desktopAPI.notify（主行程，見 main-ext.js）；
//   網頁版退路是瀏覽器 Notification API，且只在使用者已經授權時才用，本程式不主動要求授權。
//   使用者可在面板底部關掉「系統通知」（存在 localStorage，預設開）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaNotifyUi = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var SUB_PAGE = 50, THROTTLE_MS = 250, KEY_SYS = 'fa_notify_system';
  var STATE_TXT = { queued: '排隊中', running: '進行中', done: '完成', failed: '失敗', canceled: '已取消', interrupted: '中斷' };
  var SUB_ICON = { queued: '○', running: '◐', ok: '✓', failed: '✗', skipped: '–' };

  function fmtMs(ms) {
    if (ms == null) { return ''; }
    var s = Math.max(1, Math.round(ms / 1000));
    if (s < 60) { return s + ' 秒'; }
    var m = Math.floor(s / 60); s = s % 60;
    if (m < 60) { return m + ' 分 ' + s + ' 秒'; }
    return Math.floor(m / 60) + ' 小時 ' + (m % 60) + ' 分';
  }
  function el(doc, tag, text, css) {
    var x = doc.createElement(tag);
    if (text != null) { x.textContent = String(text); }
    if (css) { x.style.cssText = css; }
    return x;
  }
  function systemOn(storage) {
    try { return !storage || storage.getItem(KEY_SYS) !== '0'; } catch (_) { return true; }
  }

  function mount(opts) {
    var o = opts || {};
    var core = o.core, doc = o.doc || (typeof document !== 'undefined' ? document : null);
    if (!core || !doc) { throw new Error('FaNotifyUi.mount 需要 core 與 doc'); }
    var desktop = o.desktop || null, storage = o.storage || null;
    var open = false, pending = false, lastRender = 0, timer = null, subLimit = Object.create(null);
    var expanded = Object.create(null);
    var bell = el(doc, 'button', '通知');
    bell.type = 'button'; bell.title = '通知中心';
    bell.setAttribute('aria-label', '通知中心');
    bell.style.cssText = 'position:relative; flex:0 0 auto; white-space:nowrap; min-width:38px; height:32px; box-sizing:border-box; padding:0 8px; cursor:pointer;';
    var badge = el(doc, 'span', '', 'position:absolute; top:-6px; right:-6px; min-width:16px; height:16px; line-height:16px; padding:0 4px; border-radius:8px; background:#d93025; color:#fff; font:11px sans-serif; text-align:center; display:none;');
    bell.appendChild(badge);
    var panel = el(doc, 'div', null, 'display:none; position:fixed; width:min(480px, 94vw); max-height:72vh; overflow:auto; z-index:2147483000; background:#fff; color:#111; border:1px solid #bbb; border-radius:8px; box-shadow:0 6px 20px rgba(0,0,0,.25); padding:10px; font:13px/1.45 sans-serif;');
    panel.setAttribute('role', 'dialog');
    var bodyEl = el(doc, 'div');
    panel.appendChild(bodyEl);

    function bellText() {
      var active = core.list().filter(function (x) { return x.status === 'running' || x.status === 'queued'; });
      var unread = core.unreadCount();
      if (active.length) {
        var it = active[0], pct = core.percent(it.id);
        badge.style.display = 'inline-block'; badge.style.background = '#1a73e8';
        badge.textContent = active.length > 1 ? String(active.length) : (pct == null ? '…' : pct + '%');
        bell.title = '進行中：' + it.title + (pct == null ? '' : '（' + pct + '%）') + '；點開看詳情';
        return;
      }
      bell.title = unread ? '有 ' + unread + ' 則未讀通知' : '通知中心';
      if (unread) { badge.style.display = 'inline-block'; badge.style.background = '#d93025'; badge.textContent = unread > 99 ? '99+' : String(unread); }
      else { badge.style.display = 'none'; }
    }

    function renderItem(it) {
      var card = el(doc, 'div', null, 'border:1px solid #ddd; border-radius:6px; padding:8px; margin:6px 0;' + (it.read || it.status === 'running' || it.status === 'queued' ? '' : 'background:#f4f8ff;'));
      var head = el(doc, 'div', null, 'display:flex; gap:6px; align-items:baseline;');
      head.appendChild(el(doc, 'span', it.title || '（未命名）', 'font-weight:600; flex:1 1 auto;'));
      head.appendChild(el(doc, 'span', (STATE_TXT[it.status] || it.status), 'color:#555; font-size:12px;'));
      card.appendChild(head);
      if (it.source) { card.appendChild(el(doc, 'div', '來源：' + it.source, 'color:#777; font-size:12px;')); }
      var pct = core.percent(it.id);
      if (it.progress && it.progress.total) {
        card.appendChild(el(doc, 'div', '第 ' + Math.min(it.progress.current + (it.status === 'running' ? 1 : 0), it.progress.total) + ' / ' + it.progress.total + ' 個' + (pct == null ? '' : '（' + pct + '%）'), 'margin-top:4px;'));
      }
      if (pct != null) {
        var bar = el(doc, 'div', null, 'height:6px; background:#eee; border-radius:3px; overflow:hidden; margin-top:4px;');
        bar.appendChild(el(doc, 'div', null, 'height:100%; width:' + pct + '%; background:' + (it.status === 'failed' ? '#d93025' : '#1a73e8') + ';'));
        card.appendChild(bar);
      }
      if (it.status === 'running') {
        var eta = core.estimateRemainingMs(it.id);
        card.appendChild(el(doc, 'div', eta == null ? '預估剩餘時間：樣本不足，暫不顯示' : '預估剩餘約 ' + fmtMs(eta), 'color:#555; font-size:12px; margin-top:4px;'));
      }
      if (it.stage && (it.status === 'running' || it.status === 'queued')) { card.appendChild(el(doc, 'div', '階段：' + it.stage, 'margin-top:4px; color:#333;')); }
      if (it.message) { card.appendChild(el(doc, 'div', it.message, 'margin-top:4px;' + (it.status === 'failed' ? 'color:#b00020;' : ''))); }
      var sum = core.summary(it.id);
      if (sum && sum.total) {
        var line = '共 ' + sum.total + ' 項：成功 ' + sum.ok + '、失敗 ' + sum.failed + '、略過 ' + sum.skipped;
        var toggle = el(doc, 'button', (expanded[it.id] ? '收起細項' : '展開細項（' + line + '）'), 'margin-top:6px; font-size:12px; cursor:pointer; background:none; border:none; color:#1a73e8; padding:0; text-align:left;');
        toggle.type = 'button';
        toggle.onclick = function () { expanded[it.id] = !expanded[it.id]; schedule(true); };
        card.appendChild(toggle);
        if (expanded[it.id]) { card.appendChild(renderSubs(it)); }
      }
      var btns = el(doc, 'div', null, 'display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; margin-top:6px;');
      (it.actions || []).forEach(function (a) {
        var b = el(doc, 'button', a.label);
        b.type = 'button';
        b.onclick = function () { var r = core.invokeAction(it.id, a.id); if (!r.ok) { flash(r.error); } };
        btns.appendChild(b);
      });
      // 進行中：只有來源提供的動作（例如「取消」）；已結束：可移除
      if (it.status !== 'running' && it.status !== 'queued') {
        var rm = el(doc, 'button', '移除'); rm.type = 'button';
        rm.onclick = function () { core.remove(it.id); };
        btns.appendChild(rm);
      }
      if (btns.childNodes.length) { card.appendChild(btns); }
      return card;
    }
    function renderSubs(it) {
      var wrap = el(doc, 'div', null, 'margin-top:4px; max-height:260px; overflow:auto; border-top:1px dashed #ddd;');
      var all = it.items || [];
      var limit = subLimit[it.id] || SUB_PAGE;
      all.slice(0, limit).forEach(function (s) {
        var t = (SUB_ICON[s.status] || '') + ' ' + s.label + (s.detail ? '　' + s.detail : '');
        wrap.appendChild(el(doc, 'div', t, 'padding:2px 0; font-size:12px;' + (s.status === 'failed' ? 'color:#b00020;' : '')));
      });
      if (all.length > limit) {
        var more = el(doc, 'button', '載入更多（還有 ' + (all.length - limit) + ' 項）');
        more.type = 'button';
        more.onclick = function () { subLimit[it.id] = limit + SUB_PAGE; schedule(true); };
        wrap.appendChild(more);
      }
      return wrap;
    }
    function flash(msg) { bodyEl.insertBefore(el(doc, 'div', msg, 'color:#b00020; margin-bottom:6px;'), bodyEl.firstChild); }

    function paint() {
      pending = false; lastRender = Date.now();
      bodyEl.replaceChildren();
      var head = el(doc, 'div', null, 'display:flex; gap:6px; align-items:center; justify-content:space-between; margin-bottom:6px;');
      head.appendChild(el(doc, 'b', '通知中心'));
      var btnRow = el(doc, 'div', null, 'display:flex; gap:6px;');
      var mr = el(doc, 'button', '全部標為已讀'); mr.type = 'button'; mr.onclick = function () { core.markRead(); };
      var cl = el(doc, 'button', '清除已完成'); cl.type = 'button'; cl.onclick = function () { core.clear({ finishedOnly: true }); };
      var btns = [mr, cl];
      if (typeof o.onAll === 'function') {   // 固定的「全部訊息」入口（每次重畫都有，空通知時也有）
        var al = el(doc, 'button', '全部訊息'); al.type = 'button';
        al.onclick = function () { try { o.onAll(); } catch (_) { /* 開不了就算了，不影響面板 */ } };
        btns.unshift(al);
      }
      btnRow.append.apply(btnRow, btns); head.appendChild(btnRow); bodyEl.appendChild(head);
      var list = core.list();
      if (!list.length) { bodyEl.appendChild(el(doc, 'div', '目前沒有通知。', 'color:#777; padding:12px 0;')); }
      var active = list.filter(function (x) { return x.status === 'running' || x.status === 'queued'; });
      var rest = list.filter(function (x) { return !(x.status === 'running' || x.status === 'queued'); });
      active.concat(rest).forEach(function (it) { bodyEl.appendChild(renderItem(it)); });
      var sys = el(doc, 'label', null, 'display:block; margin-top:8px; color:#555; font-size:12px;');
      var cb = el(doc, 'input'); cb.type = 'checkbox'; cb.checked = systemOn(storage);
      cb.onchange = function () { try { if (storage) { storage.setItem(KEY_SYS, cb.checked ? '1' : '0'); } } catch (_) {} };
      sys.append(cb, doc.createTextNode(' 工作完成或失敗時，視窗不在前景就顯示系統通知'));
      bodyEl.appendChild(sys);
      if (o.dev && typeof o.onDemo === 'function') {
        var demo = el(doc, 'button', '工程用：示範工作（10 項）'); demo.type = 'button';
        demo.style.cssText = 'margin-top:8px;'; demo.onclick = function () { o.onDemo(); };
        bodyEl.appendChild(demo);
      }
      bellText();
    }
    function schedule(force) {
      if (!open && !force) { bellText(); return; }
      if (pending) { return; }
      var wait = Math.max(0, THROTTLE_MS - (Date.now() - lastRender));
      pending = true;
      timer = setTimeout(function () { timer = null; if (open) { paint(); } else { pending = false; bellText(); } }, wait);
    }

    function place() {
      var r = bell.getBoundingClientRect ? bell.getBoundingClientRect() : null;
      var vw = (doc.defaultView && doc.defaultView.innerWidth) || 1024;
      panel.style.top = (r ? r.bottom + 6 : 40) + 'px';
      panel.style.right = Math.max(4, vw - (r ? r.right : vw - 12)) + 'px';
    }
    function openPanel() { open = true; panel.style.display = 'block'; place(); paint(); }
    function closePanel() { open = false; panel.style.display = 'none'; }
    bell.onclick = function () { if (open) { closePanel(); } else { openPanel(); core.markRead(); } };

    // 系統通知：只在視窗不在前景時送
    function inForeground() { return !!(doc.hasFocus && doc.hasFocus()) && doc.visibilityState !== 'hidden'; }
    function sysNotify(it) {
      if (!systemOn(storage) || inForeground()) { return; }
      var title = (it.status === 'done' ? '完成：' : '失敗：') + it.title;
      var sum = core.summary(it.id);
      var body = sum && sum.total ? '成功 ' + sum.ok + '、失敗 ' + sum.failed + '、略過 ' + sum.skipped : (it.message || '');
      if (desktop && typeof desktop.notify === 'function') {
        try { desktop.notify({ title: title, body: body, tag: it.id, itemId: it.id }); } catch (_) {}
        return;
      }
      var N = root.Notification || (doc.defaultView && doc.defaultView.Notification);
      if (N && N.permission === 'granted') {
        try { var n = new N(title, { body: body, tag: it.id }); n.onclick = function () { try { if (doc.defaultView) { doc.defaultView.focus(); } } catch (_) {} openPanel(); }; } catch (_) {}
      }
    }
    var seen = Object.create(null);
    core.list().forEach(function (it) { seen[it.id] = it.status; });
    var unsub = core.subscribe(function () {
      core.list().forEach(function (it) {
        var prev = seen[it.id];
        seen[it.id] = it.status;
        if (prev !== it.status && (it.status === 'done' || it.status === 'failed')) { sysNotify(it); }
      });
      schedule(false);
    });
    if (desktop && typeof desktop.onNotifyClick === 'function') {
      try { desktop.onNotifyClick(function () { openPanel(); }); } catch (_) {}
    }
    bellText();
    return {
      bell: bell, panel: panel,
      open: openPanel, close: closePanel, isOpen: function () { return open; },
      refresh: function () { schedule(true); },
      destroy: function () { unsub(); if (timer) { clearTimeout(timer); } bell.remove(); panel.remove(); }
    };
  }

  return { mount: mount, fmtMs: fmtMs, SUB_PAGE: SUB_PAGE, THROTTLE_MS: THROTTLE_MS, KEY_SYS: KEY_SYS };
}));
