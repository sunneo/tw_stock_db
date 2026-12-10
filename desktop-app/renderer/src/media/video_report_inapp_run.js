// video_report_inapp_run.js — 影片報告「應用程式內建後端」的單支影片流程 runOne（依賴注入，無 DOM、無 Python、無 LibreOffice）。
// 流程：探長度（上限檢查）→ 內建 Whisper 轉逐字稿 → 逐字稿優先規劃（video_report_core.buildTranscriptPlan）
//      → 每張投影片擷取關鍵影格 → 同一份投影片資料交給 pptx／docx／pdf 產生器 → 寫到 outDir。
// 所有 I/O 都從 deps 注入（瀏覽器端接 video＋canvas、Whisper、pptxgenjs、docgen、pdfmake；測試用假的）。
// 失敗一律丟錯（不假成功）；進度每階段經 job.onStage 回報，由呼叫端轉成通知卡片。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_report_inapp_core.js'), require('./video_report_layout_core.js'));
  else root.FaVideoReportInappRun = factory(root.FaVideoReportInapp, root.FaVideoReportLayout);
})(typeof self !== 'undefined' ? self : this, function (C, LAY) {
  'use strict';

  // 固定取樣間隔（秒）。場景偵測在瀏覽器內沒有 ffmpeg 等價物，先用固定網格當候選點，再由 chooseKeyframes 套 MIN/MAX_GAP。
  // 數字尚未實測，只是起點；實測後再調。
  var SAMPLE_STEP_SEC = 10;

  function sampleGrid(durationSec, stepSec) {
    var out = [], d = Number(durationSec) || 0, s = Number(stepSec) > 0 ? Number(stepSec) : SAMPLE_STEP_SEC;
    for (var t = 0; t < d; t += s) out.push(Math.round(t * 1000) / 1000);
    return out;
  }

  function need(fn, name) {
    if (typeof fn !== 'function') throw new Error('內建後端缺少依賴：' + name + '（沒接上就不假裝完成）');
  }

  // job: { video, outDir, base, deliver:['pptx'|'docx'|'pdf'], limitSec?, onStage?(stage, detail) }
  // deps: { probe(video)→{durationSec}, transcribe(video, onMsg)→{segments:[{start,end,text}]},
  //         captureFrame(video, tSec)→Uint8Array, reportCore(video_report_core：fmtTime／buildPlan),
  //         render:{ pptx(model)→Uint8Array, docx(model)→Uint8Array, pdf(model)→Uint8Array },
  //         join(dir, name)→path, writeLocal(path, Uint8Array)→Promise }
  // 回傳 { files:{fmt: 本機路徑}, slides: 投影片頁數（pptx 投影片數＝pdf 頁數＝docx 段落區塊數）, durationSec }
  async function runOne(job, deps) {
    var o = job || {}, d = deps || {};
    need(d.probe, 'probe'); need(d.transcribe, 'transcribe'); need(d.captureFrame, 'captureFrame');
    need(d.join, 'join'); need(d.writeLocal, 'writeLocal'); need(d.reportCore && d.reportCore.buildTranscriptPlan, 'reportCore.buildTranscriptPlan');
    var render = d.render || {};
    var deliver = (o.deliver && o.deliver.length ? o.deliver : ['pptx', 'docx', 'pdf']).slice();
    deliver.forEach(function (f) { need(render[f], 'render.' + f); });
    var stage = function (s, detail) { if (typeof o.onStage === 'function') o.onStage(s, detail || ''); };

    // 1. 探長度；超過上限就明確報錯（不卡死、不假成功）
    stage('probe');
    var pr = await d.probe(o.video);
    var duration = Number(pr && pr.durationSec) || 0;
    if (!(duration > 0)) throw new Error('讀不到影片長度：' + o.video);
    var lim = C.checkDurationLimit(duration, o.limitSec);
    if (!lim.ok) throw new Error(lim.reason);

    // 2. 內建 Whisper 轉逐字稿（每段一次進度；失敗直接丟出）
    stage('transcribe');
    var tr = await d.transcribe(o.video, function (msg) { stage('transcribe', msg); });
    var segments = (tr && tr.segments) || [];

    // 3. 逐字稿優先：投影片邊界由逐字稿段落決定（與 Python 流程共用 video_report_core.buildTranscriptPlan）。
    // 一段不拆到兩頁、短段併入相鄰、影格取該頁第一段起點；無聲超過 30 秒才補無字影格。
    stage('frames');
    var plan = d.reportCore.buildTranscriptPlan(segments, duration, o.plan || {});
    var slides = [];
    for (var i = 0; i < plan.slides.length; i++) {
      var s = plan.slides[i];
      var img = await d.captureFrame(o.video, s.start);
      if (!img || !img.length) throw new Error('第 ' + s.index + ' 張投影片影格擷取失敗（' + s.start + ' 秒）');
      var band = null;
      if (o.layout && o.layout.mode === 'fullbleed') {
        // 滿版：偵測這張影格的空白文字帶（與 build_report.py 同一套規則；灰階矩陣由 deps.grayGrid 或瀏覽器 canvas 取得）
        var gray = d.grayGrid ? await d.grayGrid(img, LAY.SAMPLE_W, LAY.SAMPLE_H, o.layout.fit) : await LAY.grayGridFromBytes(img, LAY.SAMPLE_W, LAY.SAMPLE_H, o.layout.fit);
        band = LAY.chooseCaptionBand(LAY.edgeDensity(gray), o.layout.caption);
      }
      slides.push(Object.assign({}, s, { image: img, band: band }));
    }

    // 4. 同一份投影片資料交給各產生器（pptx 與 pdf 頁數必定相同）
    var model = {
      title: o.base || 'report',
      durationLabel: d.reportCore.fmtTime(duration),
      // 不在這裡續頁：字級縮小與溢出續頁交給統一入口 FaDocOffice（避免核心與入口重複續頁）。
      // 因此 pdf／pptx 的頁數可能比關鍵影格多（溢出的投影片會續頁）；核心的 expandSlides 仍保留給其他用途。
      slides: slides,
      transcript: plan.transcript
    };
    if (o.layout && o.layout.mode === 'fullbleed') model.layout = { mode: 'fullbleed', fit: o.layout.fit, caption: o.layout.caption };

    // 5. 逐格式產檔並寫到 outDir
    // files：寫到本機的路徑（桌面版；網頁版 writeLocal 回傳 null）；bytes：記憶體內的位元組（一律回傳，網頁版靠這個交付）
    var files = {}, bytesOut = {};
    for (var k = 0; k < deliver.length; k++) {
      var fmt = deliver[k];
      stage(fmt);
      var bytes = await render[fmt](model);
      if (!bytes || !bytes.length) throw new Error('產生 ' + fmt + ' 失敗（產生器回傳空內容）');
      var local = d.join(o.outDir, (o.base || 'report') + '.' + fmt);
      var wrote = await d.writeLocal(local, bytes);
      files[fmt] = wrote || null;
      bytesOut[fmt] = bytes;
    }
    return { files: files, bytes: bytesOut, slides: model.slides.length, durationSec: duration };
  }

  return { runOne: runOne, sampleGrid: sampleGrid, SAMPLE_STEP_SEC: SAMPLE_STEP_SEC };
});
