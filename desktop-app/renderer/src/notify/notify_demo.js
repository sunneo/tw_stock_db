// notify_demo.js — 工程用示範來源：模擬一個有 10 個子項（成功、失敗附原因、略過）的長時間工作，驗證通知中心整條路。
// 只給工程用／測試用入口（見 notify_ui.js 的 dev 旗標）使用，不給一般使用者看到。
// 用法：FaNotifyDemo.run(core, { step: 400, schedule: setTimeout 相容函式（可省） }) -> { id, stop() }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaNotifyDemo = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var ID = 'notify-demo';
  var PLAN = [
    { label: 'demo-01.mp4', result: 'ok' },
    { label: 'demo-02.mp4', result: 'ok' },
    { label: 'demo-03.mp4', result: 'failed', detail: '沒有音軌，無法轉逐字稿' },
    { label: 'demo-04.mp4', result: 'ok' },
    { label: 'demo-05.mp4', result: 'skipped', detail: '已有輸出，續跑時略過' },
    { label: 'demo-06.mp4', result: 'ok' },
    { label: 'demo-07.mp4', result: 'ok' },
    { label: 'demo-08.mp4', result: 'failed', detail: '影片檔損毀（解碼失敗）' },
    { label: 'demo-09.mp4', result: 'ok' },
    { label: 'demo-10.mp4', result: 'ok' }
  ];

  function run(core, opts) {
    var o = opts || {};
    var step = o.step > 0 ? o.step : 400;
    var sched = o.schedule || (typeof setTimeout === 'function' ? setTimeout : null);
    var stopped = false, i = 0, ok = 0, failed = 0, skipped = 0;
    var items = PLAN.map(function (p) { return { key: p.label, label: p.label, status: 'queued' }; });
    core.start({ id: ID, source: '示範', title: '示範批次（10 支影片）', progress: { current: 0, total: PLAN.length }, items: items, message: '準備中…',
      actions: [{ id: 'copy', label: '複製摘要', run: function () { return core.summary(ID); } }] });
    function next() {
      if (stopped) { return; }
      if (i >= PLAN.length) {
        var msg = '成功 ' + ok + '、失敗 ' + failed + '、略過 ' + skipped;
        core.finish(ID, { message: msg });
        return;
      }
      var p = PLAN[i];
      core.update(ID, { message: '正在處理 ' + p.label });
      core.setItem(ID, p.label, { status: 'running' });
      sched(function () {
        if (stopped) { return; }
        core.setItem(ID, p.label, { status: p.result === 'failed' ? 'failed' : p.result, detail: p.detail || '' });
        if (p.result === 'ok') { ok++; } else if (p.result === 'failed') { failed++; } else { skipped++; }
        i++;
        core.update(ID, { progress: { current: i } });
        sched(next, step);
      }, step);
    }
    if (sched) { sched(next, 50); }
    return { id: ID, stop: function () { stopped = true; try { core.cancel(ID, '示範已停止'); } catch (_) {} } };
  }

  return { run: run, ID: ID, PLAN: PLAN };
}));
