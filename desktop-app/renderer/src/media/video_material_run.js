// video_material_run.js — 影片教材擷取的流程（依賴注入，無 DOM、無模型呼叫；測試用假的）。
// 流程（每支影片）：探長度 → 每秒取一格影格 → 分頁 → 每頁挑最清楚的一格 → 看圖模型讀成頁面描述（欄位檢查、不合格重問）
//                  → 向量重畫（經 FaDocOffice）→ 輸出 pptx／docx／pdf。
// 每一段都從 deps 注入；缺哪個依賴就丟錯並寫出名字（不假裝完成）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_material_core.js'));
  else root.FaVideoMaterialRun = factory(root.FaVideoMaterial);
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  var STEP_SEC = 1; // 每秒一格（整支影片找頁用）

  function need(fn, name) {
    if (typeof fn !== 'function') throw new Error('影片教材缺少依賴：' + name + '（沒接上就不假裝完成）');
  }

  // 取樣時間點：0, step, 2*step … 直到影片結束前一格
  function sampleTimes(durationSec, stepSec) {
    var out = [], d = Number(durationSec) || 0, s = Number(stepSec) > 0 ? Number(stepSec) : STEP_SEC;
    for (var t = 0; t < d; t += s) out.push(Math.round(t * 1000) / 1000);
    return out;
  }

  // 一支影片的流程。回傳 { pages: [{index, start, end, desc, frameSec}], failures: [...] }
  // deps: probe(video)→{durationSec}; captureFrame(video,t)→jpeg bytes; pixels(jpeg)→{w,h,gray}
  //       segmentFrames(frames)→[{startIdx,endIdx}] （分頁；item 3 換成墨跡遮罩比對）
  //       pickFrame(frames, seg)→frame（每頁最清楚的一格；item 5 換成多格中位數去手）
  //       describePage(jpeg, pageIndex)→{desc, errors}（看圖模型＋欄位檢查＋重問；item 1）
  //       render: {pdf|pptx|docx: (model)→bytes}（經 FaDocOffice；item 4）
  async function analyzeVideo(video, deps, opts) {
    need(deps.probe, 'probe'); need(deps.captureFrame, 'captureFrame'); need(deps.pixels, 'pixels');
    need(deps.segmentFrames, 'segmentFrames'); need(deps.pickFrame, 'pickFrame'); need(deps.describePage, 'describePage');
    var o = opts || {};
    var pr = await deps.probe(video);
    var duration = Number(pr && pr.durationSec) || 0;
    if (!(duration > 0)) throw new Error('讀不到影片長度：' + (o.name || ''));
    var times = sampleTimes(duration, o.stepSec);
    var frames = [];
    for (var i = 0; i < times.length; i++) {
      var jpeg = await deps.captureFrame(video, times[i]);
      if (!jpeg || !jpeg.length) throw new Error('第 ' + times[i] + ' 秒影格擷取失敗');
      var px = await deps.pixels(jpeg);
      frames.push({ t: times[i], jpeg: jpeg, w: px.w, h: px.h, gray: px.gray });
    }
    var segs = deps.segmentFrames(frames);
    var pages = [], failures = [];
    for (var k = 0; k < segs.length; k++) {
      var seg = segs[k];
      var pick = deps.pickFrame(frames, seg);
      var res = await deps.describePage(pick.jpeg, k + 1);
      if (!res || !res.desc) { failures.push({ page: k + 1, at: pick.t, errors: (res && res.errors) || ['看圖失敗'] }); continue; }
      pages.push({ index: k + 1, start: frames[seg.startIdx].t, end: frames[seg.endIdx].t, frameSec: pick.t, desc: res.desc });
    }
    return { duration: duration, pages: pages, failures: failures, segmentCount: segs.length };
  }

  // 批次：依序跑每支影片；產檔交給 deps.render＋deps.writeOut（寫到本機或交付對話）
  async function runBatch(job, deps) {
    need(deps.videos, 'videos（列出要跑的影片）');
    var list = await deps.videos(job);
    var outs = [], failed = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      try {
        var res = await analyzeVideo(item.video, deps, { name: item.name, stepSec: job && job.stepSec });
        var base = item.name || ('video' + (i + 1));
        var model = { title: base, pages: res.pages, failures: res.failures };
        var deliver = (job && job.deliver) || ['pdf', 'pptx', 'docx'];
        for (var k = 0; k < deliver.length; k++) {
          var fmt = deliver[k];
          need(deps.render && deps.render[fmt], 'render.' + fmt + '（輸出尚未接上）');
          var bytes = await deps.render[fmt](model);
          outs.push(await deps.writeOut(base, fmt, bytes));
        }
      } catch (e) {
        failed.push({ name: item.name || ('video' + (i + 1)), error: String((e && e.message) || e) });
      }
    }
    return { outputs: outs, failed: failed, total: list.length };
  }

  return { sampleTimes: sampleTimes, analyzeVideo: analyzeVideo, runBatch: runBatch, STEP_SEC: STEP_SEC };
});
