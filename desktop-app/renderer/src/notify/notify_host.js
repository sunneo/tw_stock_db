// notify_host.js — 把通知中心接到宿主（桌面版與網頁版的 bootstrap）。這段是接線膠水，只在 embed-notify.js 嵌入的區塊裡執行，
// 此時 FaNotifyCore／FaNotifyUi／FaNotifyDemo 已經在同一個 scope 裡。
// 宿主呼叫：window.FaNotifyMount(faInstance) -> 通知中心核心（同時設 faInstance.notify 與 window.faNotify）。
// 沒有 DOM 或已掛過就直接回傳，不丟例外到宿主啟動流程。
window.FaNotifyMount = function (host) {
  try {
    if (typeof document === 'undefined' || !document || !document.body) { return null; }
    if (host && host.notify) { return host.notify; }
    if (window.faNotify) { return window.faNotify; }
    var LS_KEY = 'fa_notify_v1';
    var ls = {
      getItem: function (k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
      setItem: function (k, v) { try { localStorage.setItem(k, v); } catch (_) { /* 存不下就算了 */ } }
    };
    var store = {
      load: function () { try { return JSON.parse(ls.getItem(LS_KEY) || 'null'); } catch (_) { return null; } },
      save: function (list) { ls.setItem(LS_KEY, JSON.stringify(list)); }
    };
    var core = FaNotifyCore.create({ store: store, max: 100 });
    var dev = false;
    try { dev = ls.getItem('fa_notify_dev') === '1' || /[?&]notifydemo=1/.test(String(location.search || '')); } catch (_) { dev = false; }
    var ui = FaNotifyUi.mount({
      core: core, doc: document, desktop: window.desktopAPI || null, storage: ls, dev: dev,
      onDemo: function () { FaNotifyDemo.run(core, {}); },
      onAll: function () { var F = window.FaTrainingFeedback; if (F && typeof F.openAllMessages === 'function') { F.openAllMessages(); } }
    });
    ui.bell.setAttribute('data-fa-notify', '1');
    var anchor = document.getElementById('topbar-update-btn');
    if (anchor && anchor.parentNode) { anchor.parentNode.insertBefore(ui.bell, anchor.nextSibling); }
    else { ui.bell.style.position = 'fixed'; ui.bell.style.top = '8px'; ui.bell.style.right = '112px'; ui.bell.style.zIndex = '2147483000'; document.body.appendChild(ui.bell); }
    document.body.appendChild(ui.panel);
    window.faNotify = core;
    window.faNotifyUi = ui;
    window.FaNotifyBatch = FaNotifyBatch;   // 批次共用轉接（runBatchSubAgents、影片報告）用 window.FaNotifyBatch.run   // 面板開關給舊的訊息中心名稱轉接用（見 floating-assistant.js 的 TRAINFB 區塊）
    if (host) { host.notify = core; host.notifyUi = ui; }
    return core;
  } catch (e) {
    try { console.error('[通知中心] 掛載失敗：' + String((e && e.message) || e)); } catch (_) { /* 主控台不可用 */ }
    return null;
  }
};
