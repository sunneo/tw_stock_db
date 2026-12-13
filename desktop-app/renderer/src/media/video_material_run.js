// video_material_run.js — 影片教材擷取的流程（依賴注入，無 DOM、無模型呼叫；測試用假的）。
// 流程（每支影片）：探長度 → 每秒取一格影格 → 分頁 → 每頁挑最清楚的一格 → 看圖模型讀成頁面描述（JSON，欄位檢查，不合格重問）
//                  → 自我比對（重畫頁與原影格一起交給看圖模型，缺漏就補一次）→ 向量重畫（經 FaDocOffice）→ 附錄放原始影格。
// deps 介面：probe(video)、captureFrame(video,t)、pixels(jpeg)、segmentFrames(frames)、pickFrame(frames,seg)、
//            ask(imageDataUrls[], prompt)→文字（看圖，由呼叫端接 app 既有的看圖入口）、toDataUrl(bytes)、
//            rasterPage(vectorPage, index)→PNG 位元組（選用；沒有就略過自我比對並註明）、
//            render{pdf|pptx|docx}(model)→位元組、writeOut(base, fmt, bytes)。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_material_core.js'));
  else root.FaVideoMaterialRun = factory(root.FaVideoMaterial);
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  var STEP_SEC = 0.5;    // 每半秒一格：只出現約一秒的頁至少有兩格可判
  var MAX_TRIES = 3;     // 同一頁的描述最多問幾次（欄位不合格就重問）
  var CONTENT_W_PT = 595.28 - 72, CONTENT_H_PT = 841.89 - 72; // 與 docgen_vector 的內容區一致（A4、四邊 36 pt）

  function need(fn, name) {
    if (typeof fn !== 'function') throw new Error('影片教材缺少依賴：' + name + '（沒接上就不假裝完成）');
  }
  function msgOf(e) { return String((e && e.message) || e); }

  // 取樣時間點：0, step, 2*step … 直到影片結束前一格
  function sampleTimes(durationSec, stepSec) {
    var out = [], d = Number(durationSec) || 0, s = Number(stepSec) > 0 ? Number(stepSec) : STEP_SEC;
    for (var t = 0; t < d; t += s) out.push(Math.round(t * 1000) / 1000);
    return out;
  }

  // ── 看圖：提示詞與解析 ──
  // 欄位規格（與 video_material_core.validatePageDesc 一致）。座標 0–1000，原點左上，相對於頁面內容區。
  var SCHEMA_HELP = [
    '只回一個 JSON 物件，不要任何說明文字、不要 Markdown 圍欄。格式：',
    '{"title": "頁面標題或 null", "elements": [ … ]}',
    '元素種類（每個都必須有 "type" 與 "src"）：',
    '  {"type":"text","src":"seen","text":"字","x":0-1000,"y":0-1000（基線）,"size":字級pt,"bold":true|false,"color":[r,g,b],"align":"left|center|right"}',
    '  {"type":"box","src":"seen","x","y","w","h","r":圓角(0-1000),"fill":[r,g,b],"stroke":[r,g,b]}',
    '  {"type":"circle","src":"seen","cx","cy","r":半徑(0-1000),"fill","stroke"}',
    '  {"type":"line","src":"seen","x1","y1","x2","y2","stroke"}',
    '  {"type":"arrow","src":"seen","x1","y1","x2","y2","stroke"}',
    '  {"type":"image","src":"seen","x","y","w","h"}   ← 插圖（圖片、照片、圖示）的位置框：不要自己畫，只給框的位置，程式會從頁面裁下原圖',
    'src 只能是 "seen"（畫面看得到）或 "inferred"（推斷；推斷的元素必須附 "note" 寫出依據，例如「被手擋住，依前後規律推」）。',
    '被手或字幕遮住的內容不要猜：能推斷就標 inferred 並寫依據；推不出來就不要畫。字幕（畫面下方的說明字）不要抄進頁面。'
  ].join('\n');

  function buildPagePrompt(index, extra) {
    var lines = ['這張圖是影片教材的第 ' + index + ' 頁（已挑出最清楚的一格）。請把頁面內容抄成結構化描述，用來重新畫成乾淨的 A4 教材。', SCHEMA_HELP];
    if (extra && extra.length) lines.push('上一版漏掉或畫錯的地方（請補上或修正，仍只回 JSON）：\n- ' + extra.join('\n- '));
    return lines.join('\n');
  }

  // 寬鬆解析：去掉圍欄，取第一個 { 到最後一個 } 之間的 JSON。解析不了回傳 null。
  function parseJsonLoose(text) {
    if (typeof text !== 'string') return null;
    var s = text.replace(/```(?:json)?/gi, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
  }

  // 一頁的描述：欄位不合格就把錯誤告訴模型重問，最多 MAX_TRIES 次。看圖模型本身失敗（沒設定、全部失敗）就直接丟出，不重試。
  async function describeWithRetry(deps, jpeg, index, extra) {
    var errs = [], last = null;
    for (var n = 1; n <= MAX_TRIES; n++) {
      var prompt = buildPagePrompt(index, errs.length ? errs : extra);
      var text = await deps.ask([deps.toDataUrl(jpeg)], prompt);
      var obj = parseJsonLoose(text);
      if (!obj) { errs = ['回覆不是可解析的 JSON（只要 JSON 物件）']; last = text; continue; }
      obj.index = index;
      var v = C.validatePageDesc(obj);
      if (!v.ok) { errs = v.errors.slice(0, 8); last = text; continue; }
      return { desc: obj, tries: n, inferredCount: v.inferredCount, errors: [] };
    }
    return { desc: null, tries: MAX_TRIES, errors: errs, lastReply: last };
  }

  // 自我比對：重畫頁（轉成 PNG）與原影格一起交給看圖模型，列出缺漏。沒有 rasterPage 就不比對，並註明。
  async function selfCheck(deps, jpeg, desc, index) {
    if (typeof deps.rasterPage !== 'function') return { checked: false, ok: true, missing: [], reason: '沒有重畫影像（rasterPage），未做自我比對' };
    var png = await deps.rasterPage(desc, index);
    var prompt = '第一張是原始影格，第二張是我們依描述重畫的頁面。逐項比對：原圖有但重畫沒有的文字、方框、圓圈、連線、箭頭，或位置明顯不同的，列出來。' +
      '只回一個 JSON 物件：{"ok": true 或 false, "missing": ["缺漏的項目…"]}，不要其他文字。';
    var text = await deps.ask([deps.toDataUrl(jpeg), deps.toDataUrl(png)], prompt);
    var obj = parseJsonLoose(text);
    if (!obj) return { checked: true, ok: false, missing: ['自我比對的回覆無法解析'] };
    var missing = Array.isArray(obj.missing) ? obj.missing.map(String) : [];
    return { checked: true, ok: !!obj.ok && missing.length === 0, missing: missing };
  }

  // 一頁的完整流程：描述 →（有重畫影像時）自我比對 → 有缺漏就補一次描述
  async function describePage(deps, jpeg, index) {
    need(deps.ask, 'ask'); need(deps.toDataUrl, 'toDataUrl');
    var first = await describeWithRetry(deps, jpeg, index, null);
    if (!first.desc) return { desc: null, errors: first.errors, check: null };
    var ck = await selfCheck(deps, jpeg, first.desc, index);
    if (ck.checked && !ck.ok && ck.missing.length) {
      var second = await describeWithRetry(deps, jpeg, index, ck.missing);
      if (second.desc) {
        var ck2 = await selfCheck(deps, jpeg, second.desc, index);
        return { desc: second.desc, errors: [], check: { round: 2, before: ck.missing, after: ck2.missing, ok: ck2.ok, checked: ck2.checked, reason: ck2.reason || null } };
      }
    }
    return { desc: first.desc, errors: [], check: { round: 1, before: ck.missing || [], after: ck.missing || [], ok: ck.ok, checked: ck.checked, reason: ck.reason || null } };
  }

  // ── 頁面描述 → 向量頁（docgen_vector 的元素格式）──
  // 描述的 box／r 以 pt 表示，向量頁的 rect／r 以 0–1000 表示，這裡換算。
  // crops：{ 元素序號(0 起) → PNG/JPEG 位元組 }（插圖裁下的原圖）；沒有的插圖不畫，改在附錄寫明。
  function descToVectorPage(desc, crops) {
    var ptToUnit = function (pt) { return (pt * 1000) / CONTENT_W_PT; };
    var els = [];
    (desc.elements || []).forEach(function (el, ei) {
      if (el.type === 'image') { if (crops && crops[ei]) els.push({ type: 'image', x: el.x, y: el.y, w: el.w, h: el.h, data: crops[ei] }); return; }
      if (el.type === 'text') els.push({ type: 'text', x: el.x, y: el.y, text: el.text, size: el.size, bold: el.bold, color: el.color, align: el.align });
      else if (el.type === 'box') els.push({ type: 'rect', x: el.x, y: el.y, w: el.w, h: el.h, r: el.r ? ptToUnit(el.r) : 0, fill: el.fill, stroke: el.stroke, lw: el.lw });
      else if (el.type === 'circle') els.push({ type: 'circle', cx: el.cx, cy: el.cy, r: el.r, fill: el.fill, stroke: el.stroke, lw: el.lw });
      else if (el.type === 'line') els.push({ type: 'line', x1: el.x1, y1: el.y1, x2: el.x2, y2: el.y2, stroke: el.stroke, lw: el.lw });
      else if (el.type === 'arrow') els.push({ type: 'arrow', x1: el.x1, y1: el.y1, x2: el.x2, y2: el.y2, color: el.stroke || [0, 0, 0], lw: el.lw });
    });
    return { elements: els };
  }

  // 附錄：原始影格（每頁一張，4 欄；影格 9:16，換算成 0–1000 單位）
  // 附錄：原始影格（每頁最多 8 張＝2 列×4 欄；影格 9:16，換算成 0–1000 單位）。超過 8 張就另起一頁，
  // 否則第三列的說明字會超出 0–1000（實測：11 段時整份被拒絕）。
  function appendixPages(model) {
    var wUnit = 200, hUnit = Math.round(200 * (960 / 540) * CONTENT_W_PT / CONTENT_H_PT); // 影格寬高比換成版面單位
    var frames = (model.pages || []).filter(function (p) { return p.frameJpeg; });
    var out = [];
    for (var s0 = 0; s0 < frames.length; s0 += 8) {
      var els = [{ type: 'text', x: 40, y: 50, text: '附錄：原始影格與秒數' + (s0 ? '（續）' : ''), size: 16, bold: true }];
      frames.slice(s0, s0 + 8).forEach(function (p, i) {
        var col = i % 4, row = Math.floor(i / 4);
        var x = 30 + col * 235, y = 110 + row * (hUnit + 90);
        els.push({ type: 'image', x: x, y: y, w: wUnit, h: hUnit, data: p.frameJpeg });
        els.push({ type: 'text', x: x, y: y + hUnit + 40, text: p.frameSec + ' 秒 · 第 ' + p.index + ' 頁', size: 9, bold: false });
      });
      out.push({ elements: els });
    }
    return out;
  }

  // 推斷內容清單：每一列＝頁碼、內容、依據（推斷的元素、自我比對補上的項目、讀不成的段落）。沒有就寫明沒有。
  function inferredRows(model) {
    var rows = [];
    if (model.segMode === 'pixels') {
      // 沒有看圖模型：分頁邊界是像素推斷，沒有經過看圖確認，要列出來
      (model.pages || []).forEach(function (p) {
        rows.push({ page: 'p' + p.index, what: '分頁邊界（約第 ' + p.start + '–' + p.end + ' 秒）', note: '沒有看圖模型，只依像素推斷，未經確認' });
      });
    }
    (model.pages || []).forEach(function (p) {
      ((p.desc && p.desc.elements) || []).forEach(function (el) {
        if (el.src !== 'inferred') return;
        var what = el.type === 'text' ? '文字「' + String(el.text || '') + '」' : '圖形（' + el.type + '）';
        rows.push({ page: 'p' + p.index, what: what, note: String(el.note || '（未寫依據）') });
      });
      var ck = p.check || {};
      (ck.before || []).forEach(function (m) {
        rows.push({ page: 'p' + p.index, what: '自我比對補上：' + String(m), note: '重畫與原影格比對後，第二輪描述補上' });
      });
      (p.cropErrors || []).forEach(function (ce) {
        rows.push({ page: 'p' + p.index, what: '插圖未裁下（第 ' + (ce.el + 1) + ' 個元素）', note: String(ce.error || '未知') });
      });
    });
    (model.failures || []).forEach(function (f) {
      rows.push({ page: '第' + f.page + '段', what: '整段沒讀成（約第 ' + f.at + ' 秒）', note: (f.errors || []).join('；') || '看圖失敗' });
    });
    return rows;
  }

  // 附錄：推斷內容（每頁一列或數列；沒有推斷內容就寫明）
  function inferredPages(model) {
    var rows = inferredRows(model), out = [];
    var head = '附錄：推斷內容（頁碼｜內容｜依據）';
    if (!rows.length) return [{ elements: [{ type: 'text', x: 40, y: 50, text: head, size: 16, bold: true }, { type: 'text', x: 40, y: 110, text: '本次沒有推斷內容（所有元素都是畫面上看得到的）。', size: 10 }] }];
    var PER = 34;
    for (var s = 0; s < rows.length; s += PER) {
      var els = [{ type: 'text', x: 40, y: 50, text: head + (s ? '（續）' : ''), size: 16, bold: true }];
      rows.slice(s, s + PER).forEach(function (r, i) {
        var line = r.page + '｜' + r.what + '｜依據：' + r.note;
        if (line.length > 80) line = line.slice(0, 79) + '…';
        els.push({ type: 'text', x: 40, y: 110 + i * 24, text: line, size: 9 });
      });
      out.push({ elements: els });
    }
    return out;
  }

  // 整份模型 → 向量規格（pages 加附錄頁）。pptx、pdf、docx 共用這一份。
  // 讀不成的頁：去手後的頁面影像（不改字）＋說明；沒有影像就只有說明。
  function unreadPage(p) {
    var els = [];
    if (p.pageImg) els.push({ type: 'image', x: 0, y: 0, w: 1000, h: 962, data: p.pageImg }); // 962：頁寬 1000 時，依 120×170 的拉正比例換成高
    els.push({ type: 'text', x: 40, y: 985, text: '第 ' + p.index + ' 頁：未讀字（沒有看圖結果）。下圖是去手後的頁面影像，文字沒有改。', size: 9 });
    return { elements: els };
  }

  function toVectorSpec(model) {
    var pages = (model.pages || []).map(function (p) { return p.desc ? descToVectorPage(p.desc, p.crops) : unreadPage(p); });
    pages = pages.concat(inferredPages(model));
    pages = pages.concat(appendixPages(model));
    return { vector: true, title: String(model.title || 'material'), pages: pages };
  }

  // 標籤路線的問點（不逐格問）：每 labelGrid 格一個 ∪ 最後一格 ∪ 像素換頁候選（deps.candidates，與前後各一格）。
  // 相鄰兩問點標籤不同，就二分找換頁格（每次多問一格，約 log2(間距) 次）；看不清（null）就停止細分。沒問的格標 null（分段時略過）。
  async function labelFrames(frames, deps, o) {
    var n = frames.length, G = Math.max(1, Number(o.labelGrid) || 4), known = {}, calls = 0;
    var labelErrs = [];
    var ask = async function (q) {
      if (!(q in known)) {
        // 單格失敗不中斷整支影片：記成看不清（null），原因寫進結果
        try { known[q] = await deps.pageLabel(frames[q].jpeg, frames[q].t, q); }
        catch (e) { known[q] = null; labelErrs.push(msgOf(e)); }
        calls++;
        if (typeof o.onProgress === 'function') o.onProgress({ kind: 'labels', done: calls, total: n, phase: '標頁' });
      }
      return known[q];
    };
    var pts = {};
    for (var g = 0; g < n; g += G) pts[g] = 1;
    if (n) pts[n - 1] = 1;
    if (typeof deps.candidates === 'function') {
      var cs = (await deps.candidates(frames)) || [];
      cs.forEach(function (c) { [c - 1, c, c + 1].forEach(function (x) { if (x >= 0 && x < n) pts[x] = 1; }); });
    }
    var list = Object.keys(pts).map(Number).sort(function (a, b) { return a - b; });
    for (var i = 0; i < list.length; i++) await ask(list[i]);
    for (var j = 0; j + 1 < list.length; j++) {
      var a = list[j], b = list[j + 1];
      if (known[a] == null || known[b] == null || known[a] === known[b]) continue;
      while (b - a > 1) {
        var m = Math.floor((a + b) / 2), lm = await ask(m);
        if (lm == null) break;
        if (lm === known[a]) a = m; else b = m;
      }
    }
    if (typeof o.onAsks === 'function') o.onAsks(calls, n, labelErrs.slice(0, 3));
    var out = [];
    for (var q2 = 0; q2 < n; q2++) out.push({ idx: q2, label: known[q2] == null ? null : known[q2] });
    return out;
  }

  // 一支影片的流程。回傳 { pages: [{index, start, end, frameSec, frameJpeg, desc, check}], failures: [...] }
  async function analyzeVideo(video, deps, opts) {
    need(deps.probe, 'probe'); need(deps.captureFrame, 'captureFrame'); need(deps.pixels, 'pixels');
    need(deps.segmentFrames, 'segmentFrames'); need(deps.pickFrame, 'pickFrame'); need(deps.ask, 'ask');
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
      if (o.onProgress && (i % 10 === 9 || i === times.length - 1)) o.onProgress({ kind: 'frames', done: i + 1, total: times.length });
    }
    // 分頁：有 pageLabel（看圖模型標每格是哪一頁）就走標籤路線；沒有就走墨跡（像素）路線
    var segs;
    if (typeof deps.pageLabel === 'function') {
      need(deps.segmentByLabels, 'segmentByLabels');
      var labels = await labelFrames(frames, deps, o);
      segs = deps.segmentByLabels(labels);
      if (o.onLabels) o.onLabels(labels);
    } else {
      segs = deps.segmentFrames(frames);
    }
    var pages = [], failures = [];
    for (var k = 0; k < segs.length; k++) {
      var seg = segs[k];
      var pick = deps.pickFrame(frames, seg);
      if (o.onProgress) o.onProgress({ kind: 'page', done: k + 1, total: segs.length, phase: '讀頁' });
      // 看圖用的是「同頁多格拉正後的中位數」（手不會留在上面）；沒有就退回挑出的那一格
      var img = null;
      if (typeof deps.pageImage === 'function') { try { img = await deps.pageImage(frames, seg); } catch (e) { img = null; } }
      var res;
      // 沒有可用的看圖模型（noVision）：不送任何看圖請求（實測會逐頁跑離線模型、耗 CPU 卻不會成功），直接附去手影像
      try { res = deps.noVision ? { desc: null, errors: [deps.noVisionReason || '沒有可用的看圖模型'] } : await describePage(deps, img || pick.jpeg, k + 1); }
      catch (e) { res = { desc: null, errors: ['看圖失敗：' + msgOf(e)] }; }
      var start = frames[seg.startIdx].t, end = frames[seg.endIdx].t;
      if (!res.desc) {
        // 讀不成的頁不丟掉：附去手後的頁面影像（不改字），附錄寫明「未讀字」與原因
        failures.push({ page: k + 1, at: pick.t, errors: res.errors });
        pages.push({ index: k + 1, start: start, end: end, frameSec: pick.t, frameJpeg: pick.jpeg, pageImg: img, desc: null, unread: res.errors, check: null, crops: {}, cropErrors: [] });
        continue;
      }
      // 插圖：從原影格裁下（deps.cropPicture 沒接就不裁，附錄寫明）
      var crops = {}, cropErrors = [];
      for (var ei = 0; ei < res.desc.elements.length; ei++) {
        var el = res.desc.elements[ei];
        if (el.type !== 'image') continue;
        if (typeof deps.cropPicture !== 'function') { cropErrors.push({ el: ei, error: '沒有裁圖功能（cropPicture 未接上）' }); continue; }
        try { crops[ei] = await deps.cropPicture(pick.jpeg, { x: el.x, y: el.y, w: el.w, h: el.h }, k + 1); }
        catch (e2) { cropErrors.push({ el: ei, error: msgOf(e2) }); }
      }
      pages.push({ index: k + 1, start: start, end: end, frameSec: pick.t, frameJpeg: pick.jpeg, pageImg: img, desc: res.desc, check: res.check, readFromMedian: !!img, crops: crops, cropErrors: cropErrors });
    }
    return { duration: duration, pages: pages, failures: failures, segmentCount: segs.length, segMode: typeof deps.pageLabel === 'function' ? 'labels' : 'pixels' };
  }

  // 批次：依序跑每支影片；每種格式經 deps.render 產出位元組，再交給 deps.writeOut 寫出（或交付對話）
  async function runBatch(job, deps) {
    need(deps.videos, 'videos（列出要跑的影片）');
    var list = await deps.videos(job);
    var outs = [], failed = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      try {
        var base = item.name || ('video' + (i + 1));
        var prog = function (ev) { if (job && typeof job.onProgress === 'function') job.onProgress(Object.assign({ video: i + 1, videos: list.length, name: base }, ev)); };
        var res = await analyzeVideo(item.video, deps, { name: base, stepSec: job && job.stepSec, onProgress: prog });
        var model = { title: base, pages: res.pages, failures: res.failures, segMode: res.segMode };
        if (res.failures.length) failed.push({ name: base, error: '第 ' + res.failures.map(function (f) { return f.page; }).join('、') + ' 頁沒讀成（' + res.failures[0].errors.join('；').slice(0, 120) + '）' });
        if (!res.pages.length) throw new Error('沒有任何一頁讀成功');
        var vspec = toVectorSpec(model);
        var deliver = (job && job.deliver) || ['pdf', 'pptx', 'docx'];
        for (var k = 0; k < deliver.length; k++) {
          var fmt = deliver[k];
          need(deps.render && deps.render[fmt], 'render.' + fmt + '（輸出尚未接上）');
          var bytes = await deps.render[fmt](vspec, model);
          outs.push(await deps.writeOut(base, fmt, bytes));
        }
      } catch (e) {
        failed.push({ name: item.name || ('video' + (i + 1)), error: msgOf(e) });
        if (job && typeof job.onProgress === 'function') job.onProgress({ kind: 'video-failed', video: i + 1, videos: list.length, name: item.name || ('video' + (i + 1)), error: msgOf(e) });
      }
    }
    return { outputs: outs, failed: failed, total: list.length };
  }

  return {
    sampleTimes: sampleTimes, buildPagePrompt: buildPagePrompt, parseJsonLoose: parseJsonLoose,
    describePage: describePage, selfCheck: selfCheck, descToVectorPage: descToVectorPage, toVectorSpec: toVectorSpec,
    inferredRows: inferredRows,
    analyzeVideo: analyzeVideo, runBatch: runBatch, STEP_SEC: STEP_SEC, MAX_TRIES: MAX_TRIES
  };
});
