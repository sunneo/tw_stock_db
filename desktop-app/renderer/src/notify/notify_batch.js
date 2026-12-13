// notify_batch.js — 批次工作的共用轉接（純函式，不碰 DOM；node 與瀏覽器都能跑）。
// 規則（使用者 2026-12-07 原話）：批次的進度與結果一律走通知卡片（fa.notify），不用狀態列、不只印在對話日誌。
// 用法：
//   var r = FaNotifyBatch.run({
//     notify: fa.notify,                 // 必須有 start／update／setItem／finish／fail／cancel
//     id: 'batch-analyze-1', source: '批次分析', title: '批次分析（5 項）',
//     items: [{ key: '2330', label: '2330 台積電' }, ...],   // 也可以只給字串陣列，字串同時當 key 與 label
//     run: function (item, ctx) { return Promise<結果>; },   // 單項失敗（throw）只記錄，不影響其他項
//     skip: function (item) { return '已完成' | null; },     // 可省；回傳原因字串就列為跳過
//     describe: function (result, item) { return '文字'; },  // 可省；成功項目在卡片上的說明
//     concurrency: 1,                    // 可省；同時跑幾項（1～8）
//     isStopped: function () { return false; },              // 可省；外部要求停止（例如使用者按停止）
//     actionId: 'cancel'                 // 卡片上的取消按鈕（預設 cancel）
//   }) -> Promise<{ ok:[{key,label,result}], failed:[{key,label,error}], skipped:[{key,label,reason}], cancelled:boolean, id }>
//
// 行為：
//   - 開始：一張卡片，所有項目 queued；每項開始 running，結束 ok／failed（附原因）／skipped。
//   - 進度：每完成一項 update(progress:{current,total}) 與 stage 文字（第幾項／總數）。
//   - 取消：卡片的取消按鈕（或 isStopped）→ 不再認領新項目；已在跑的項目自然結束；未跑的標為跳過（已取消）；卡片狀態 canceled。
//   - 結束：全部失敗（沒有任何成功）→ fail(id, 原因)；否則 finish(id, 成功／失敗／跳過統計）。
//   - 沒有 notify 或必要方法不存在就丟錯（不退回狀態列）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaNotifyBatch = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MAX_CONCURRENCY = 8;

  function str(v) { return v == null ? '' : String(v); }
  function normItems(list) {
    return (Array.isArray(list) ? list : []).map(function (it, i) {
      if (it && typeof it === 'object') {
        var key = str(it.key != null ? it.key : (it.label != null ? it.label : i));
        return { key: key, label: str(it.label != null ? it.label : key), raw: it };
      }
      var s = str(it);
      return { key: s, label: s, raw: it };
    });
  }
  function checkNotify(n) {
    var need = ['start', 'update', 'setItem', 'finish', 'fail', 'cancel'];
    if (!n) { throw new Error('通知中心未掛載（fa.notify 不存在），批次無法顯示進度卡片'); }
    need.forEach(function (m) { if (typeof n[m] !== 'function') { throw new Error('通知中心缺少 ' + m + '，批次無法顯示進度卡片'); } });
  }

  function run(opts) {
    var o = opts || {};
    var n = o.notify;
    checkNotify(n);
    var items = normItems(o.items);
    var total = items.length;
    var id = str(o.id) || ('batch-' + Date.now());
    var actionId = str(o.actionId) || 'cancel';
    var concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(Number(o.concurrency) || 1)));
    var cancelled = false;
    var summary = { ok: [], failed: [], skipped: [], cancelled: false, id: id };
    var stopped = function () { return cancelled || !!(typeof o.isStopped === 'function' && o.isStopped()); };

    n.start({
      id: id, source: str(o.source) || '批次', title: str(o.title) || '批次工作',
      stage: total ? '準備中…' : '沒有項目', progress: { current: 0, total: total },
      items: items.map(function (x) { return { key: x.key, label: x.label }; }),
      actions: [{ id: actionId, label: '取消', run: function () {
        if (cancelled) { return { ok: true, already: true }; }
        cancelled = true;
        n.start({ id: id, actions: [], message: '取消中：不再開始新的項目，已在執行的項目結束後停止' });
        return { ok: true };
      } }]
    });

    var next = 0, doneCount = 0;
    function finishedCount() { return summary.ok.length + summary.failed.length + summary.skipped.length; }
    function markRunning(x) { n.setItem(id, x.key, { status: 'running' }); n.update(id, { stage: '第 ' + (next) + '/' + total + ' 項：' + x.label }); }

    async function worker() {
      while (next < total && !stopped()) {
        var idx = next++;
        var x = items[idx];
        var reason = typeof o.skip === 'function' ? o.skip(x.raw) : null;
        if (reason) {
          summary.skipped.push({ key: x.key, label: x.label, reason: str(reason) });
          n.setItem(id, x.key, { status: 'skipped', detail: str(reason) });
          continue;
        }
        markRunning(x);
        try {
          var ctxRun = { key: x.key, label: x.label, index: idx + 1, total: total, setStage: function (t) { n.update(id, { stage: '第 ' + (idx + 1) + '/' + total + ' 項：' + x.label + '｜' + str(t) }); } };
          var result = await o.run(x.raw, ctxRun);
          var text = typeof o.describe === 'function' ? o.describe(result, x.raw) : '';
          summary.ok.push({ key: x.key, label: x.label, result: result });
          n.setItem(id, x.key, { status: 'ok', detail: str(text) });
        } catch (err) {
          var msg = str((err && err.message) || err) || '失敗（原因未知）';
          summary.failed.push({ key: x.key, label: x.label, error: msg });
          n.setItem(id, x.key, { status: 'failed', detail: msg });
        }
        doneCount++;
        n.update(id, { progress: { current: finishedCount(), total: total } });
      }
    }

    return (async function () {
      var workers = [];
      for (var w = 0; w < Math.min(concurrency, total || 1); w++) { workers.push(worker()); }
      await Promise.all(workers);
      // 沒有被認領到的項目（取消或停止）：標為跳過
      for (var k = next; k < total; k++) {
        var rest = items[k];
        summary.skipped.push({ key: rest.key, label: rest.label, reason: '已取消，未執行' });
        n.setItem(id, rest.key, { status: 'skipped', detail: '已取消，未執行' });
      }
      summary.cancelled = cancelled || (!!(typeof o.isStopped === 'function' && o.isStopped()) && next < total);
      var counts = '成功 ' + summary.ok.length + '、失敗 ' + summary.failed.length + '、跳過 ' + summary.skipped.length;
      if (summary.cancelled) {
        n.cancel(id, '已取消（' + counts + '）');
      } else if (total > 0 && summary.ok.length === 0 && summary.failed.length > 0) {
        var first = summary.failed[0];
        n.fail(id, '全部失敗（' + counts + '）。第一個原因：' + first.label + '：' + first.error);
      } else {
        n.finish(id, { message: '完成：' + counts });
      }
      return summary;
    })();
  }

  return { run: run, MAX_CONCURRENCY: MAX_CONCURRENCY };
}));
