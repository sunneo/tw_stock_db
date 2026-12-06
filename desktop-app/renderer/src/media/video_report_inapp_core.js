// video_report_inapp_core.js — 影片報告「應用程式內建後端」的純函式層（無 DOM、無 I/O，node 可測）。
// 來源規則：字級與續頁移植自 renderer/video-report/build_report.py（text_units／block_height_pt／fit_size／split_pages）。
// 這裡只決定：後端選擇、投影片文字如何切頁、批次結果結構、進度訊息、長影片上限判斷、通知轉接。
// 實際的 Whisper 轉錄、瀏覽器取影格、pptx／docx／pdf 產檔都在呼叫端（floating-assistant.js）接線，這裡不碰。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReportInapp = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BACKEND_INAPP = 'inapp';
  var BACKEND_PYTHON = 'python';
  var BACKENDS = [BACKEND_INAPP, BACKEND_PYTHON];
  var STAGES = ['transcribe', 'frames', 'pptx', 'docx', 'pdf'];
  var STAGE_LABEL = {
    transcribe: '轉錄', frames: '取影格', pptx: '產 pptx', docx: '產 docx', pdf: '產 pdf'
  };

  // 字級與版面：與 build_report.py 一致（吋換算成 pt，逐字稿框 4.0 吋寬、6.7 吋高，扣掉 0.2 吋內距）
  var MAX_SIZE = 18;
  var MIN_SIZE = 12;
  var LINE_SPACING = 1.15;
  var BOX_W_PT = (4.0 - 0.2) * 72;
  var BOX_H_PT = (6.7 - 0.2) * 72;

  // 後端選擇：預設 inapp。只有明確指定 python（參數）或設定為 python 才走 python。
  // 無法辨識的值一律退回 inapp（不假裝選了 python）。
  function resolveBackend(explicit, setting) {
    var pick = explicit != null && explicit !== '' ? explicit : setting;
    var v = String(pick == null ? '' : pick).trim().toLowerCase();
    return v === BACKEND_PYTHON ? BACKEND_PYTHON : BACKEND_INAPP;
  }

  // CJK 字寬約一個字級；拉丁字母與數字約 0.55 個字級；空白不算（同 build_report.py）
  function textUnits(s) {
    var u = 0, str = String(s || '');
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (/\s/.test(ch)) continue;
      u += str.charCodeAt(i) < 0x2E80 ? 0.55 : 1.0;
    }
    return u;
  }

  function blockHeightPt(paragraphs, size, widthPt) {
    var w = widthPt == null ? BOX_W_PT : widthPt;
    var lineH = size * 1.2 * LINE_SPACING;
    var perLine = Math.max(1, w / size);
    var lines = 0;
    (paragraphs || []).forEach(function (para) {
      var u = para ? textUnits(para) : 0.5;
      lines += Math.max(1, Math.ceil(u / perLine));
    });
    return lines * lineH;
  }

  // 能放下的最大字級；都放不下回 null
  function fitSize(paragraphs, maxSize, minSize, heightPt) {
    var mx = maxSize == null ? MAX_SIZE : maxSize, mn = minSize == null ? MIN_SIZE : minSize;
    var h = heightPt == null ? BOX_H_PT : heightPt;
    for (var size = mx; size >= mn; size--) {
      if (blockHeightPt(paragraphs, size) <= h) return size;
    }
    return null;
  }

  // 切頁：回傳 [{size, text}]。先以最小字級切，每頁盡量塞滿，字級取該頁放得下的最大值。
  // 單段超長時逐字切（與 build_report.py 相同）。
  function splitPages(text, maxSize, minSize, heightPt) {
    var mx = maxSize == null ? MAX_SIZE : maxSize, mn = minSize == null ? MIN_SIZE : minSize;
    var h = heightPt == null ? BOX_H_PT : heightPt;
    var paragraphs = String(text == null ? '' : text).trim().split(/\n+/).filter(function (p) { return p; });
    if (!paragraphs.length) paragraphs = [''];
    var pages = [], cur = [];
    paragraphs.forEach(function (para) {
      var pieces = [para];
      if (fitSize([para], mx, mn, h) == null) {
        pieces = [];
        var buf = '';
        for (var i = 0; i < para.length; i++) {
          var ch = para.charAt(i);
          if (fitSize([buf + ch], mx, mn, h) == null) { pieces.push(buf); buf = ch; } else { buf += ch; }
        }
        if (buf) pieces.push(buf);
      }
      pieces.forEach(function (piece) {
        var trial = cur.concat([piece]);
        if (fitSize(trial, mx, mn, h) == null) { pages.push(cur); cur = [piece]; } else { cur = trial; }
      });
    });
    if (cur.length) pages.push(cur);
    return pages.map(function (pg) {
      return { size: fitSize(pg, mx, mn, h) || mn, text: pg.join('\n') };
    });
  }

  // 投影片展開：每張投影片依文字切頁；沒有文字的投影片仍保留一張（只有影格）。
  // 輸入 slides 來自 video_report_core.assignSegments：[{index,start,end,text}]。
  // 輸出：pptx 與 pdf 共用的同一份資料，頁數 = 輸出陣列長度（pptx 投影片數與 pdf 頁數必定相等）。
  function expandSlides(slides) {
    var out = [];
    (slides || []).forEach(function (s) {
      var pages = s.text ? splitPages(s.text) : [{ size: MAX_SIZE, text: '' }];
      pages.forEach(function (pg, k) {
        out.push(Object.assign({}, s, {
          text: pg.text,
          size: pg.size,
          cont: pages.length > 1 ? [k + 1, pages.length] : null
        }));
      });
    });
    return out;
  }

  // 批次結果：items = [{name, status:'ok'|'failed'|'skipped', reason, files:[{name,bytes}], slides, durationSec}]
  function summarizeBatch(items, outDir) {
    var list = items || [];
    var res = { total: list.length, ok: 0, failed: [], skipped: [], files: [], outDir: outDir || null, totalBytes: 0 };
    list.forEach(function (it) {
      if (it.status === 'ok') {
        res.ok++;
        (it.files || []).forEach(function (f) {
          res.files.push({ name: f.name, bytes: Number(f.bytes) || 0 });
          res.totalBytes += Number(f.bytes) || 0;
        });
      } else if (it.status === 'skipped') {
        res.skipped.push({ name: it.name, reason: it.reason || '' });
      } else {
        res.failed.push({ name: it.name, reason: it.reason || '未知錯誤' });
      }
    });
    return res;
  }

  // 進度文字：每支影片一次更新，格式「第 i/總數 支 · 階段」
  function progressMessage(index, total, stage) {
    var label = STAGE_LABEL[stage] || String(stage || '');
    return '第 ' + index + '/' + total + ' 支 · ' + label;
  }

  // 長影片上限：超過就明確報錯，不卡死也不假成功。limitSec 由呼叫端傳入（尚未實測，不在這裡寫死）。
  function checkDurationLimit(durationSec, limitSec) {
    var d = Number(durationSec) || 0;
    if (limitSec == null || !(Number(limitSec) > 0)) return { ok: true, reason: '' };
    if (d > Number(limitSec)) {
      return {
        ok: false,
        reason: '影片長度 ' + Math.round(d / 60) + ' 分鐘，超過應用程式內建後端的上限 ' + Math.round(Number(limitSec) / 60) +
          ' 分鐘；請改用命令列版（--backend python）或遠端強主機處理'
      };
    }
    return { ok: true, reason: '' };
  }

  // 通知卡片轉接（介面依 claude/notify-center-6bece5 的 REPORT.notify-center.md 第二節）：
  //   fa.notify.start({ id, source, title, stage?, progress?:{current,total}, items?:[{key,label}], message? })
  //   fa.notify.update(id, { stage?, message?, progress? })
  //   fa.notify.setItem(id, key, { status:'queued'|'running'|'ok'|'failed'|'skipped', detail? })
  //   fa.notify.finish(id, { message? })   fa.notify.fail(id, reason)
  // 沒有 fa.notify 就丟錯，不退回狀態列或對話日誌（使用者明確要求：進度一律走通知卡片）。
  // 每支影片一次階段更新（第幾支／總數／階段），結束附成功／失敗／跳過清單。
  function makeRunNotifier(fa, opts) {
    var n = fa && fa.notify;
    if (!n || typeof n.start !== 'function' || typeof n.update !== 'function' || typeof n.setItem !== 'function' ||
        typeof n.finish !== 'function' || typeof n.fail !== 'function') {
      throw new Error('通知中心未掛載（fa.notify 不存在），影片報告無法顯示進度卡片');
    }
    var o = opts || {};
    var id = o.id || ('video-report-' + Date.now());
    var total = Math.max(0, Number(o.total) || 0);
    var items = (o.items || []).map(function (it) { return { key: it.key, label: it.label }; });
    return {
      id: id,
      begin: function () {
        n.start({ id: id, source: 'video-report', title: o.title || '影片報告', progress: { current: 0, total: total }, items: items });
        return id;
      },
      // index：第幾支（從 1 起）；stage：STAGES 之一；key：該支影片的子項 key
      stage: function (index, stage, key) {
        n.update(id, { stage: progressMessage(index, total, stage), progress: { current: index - 1, total: total } });
        if (key != null) n.setItem(id, key, { status: 'running', detail: STAGE_LABEL[stage] || stage });
      },
      itemDone: function (key, status, detail) { n.setItem(id, key, { status: status, detail: detail || '' }); },
      finish: function (batch) {
        var s = batch || { total: 0, ok: 0, failed: [], skipped: [], files: [] };
        var msg = '完成：成功 ' + s.ok + '，失敗 ' + s.failed.length + '，跳過 ' + s.skipped.length +
          '，檔案 ' + s.files.length + ' 個' + (s.outDir ? '，輸出：' + s.outDir : '');
        n.finish(id, { message: msg });
      },
      fail: function (reason) { n.fail(id, String(reason || '未知錯誤')); }
    };
  }

  return {
    BACKEND_INAPP: BACKEND_INAPP, BACKEND_PYTHON: BACKEND_PYTHON, BACKENDS: BACKENDS, STAGES: STAGES,
    MAX_SIZE: MAX_SIZE, MIN_SIZE: MIN_SIZE, BOX_W_PT: BOX_W_PT, BOX_H_PT: BOX_H_PT,
    resolveBackend: resolveBackend, textUnits: textUnits, blockHeightPt: blockHeightPt, fitSize: fitSize,
    splitPages: splitPages, expandSlides: expandSlides, summarizeBatch: summarizeBatch,
    progressMessage: progressMessage, checkDurationLimit: checkDurationLimit, makeRunNotifier: makeRunNotifier
  };
});
