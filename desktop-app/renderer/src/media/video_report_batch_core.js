// video_report_batch_core.js — 「影片→逐字稿投影片報告」批次工具的純函式部分（無 I/O，node 可測）。
// 與 I/O 無關的決定都在這裡：影片副檔名、輸入列舉的過濾、輸出格式判讀（關鍵字規則）、續跑判斷、逐檔獨立的批次迴圈。
// 實際讀寫由呼叫端的 adapter 做（命令列用本機檔案；桌面版用存取點的 handle）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaVideoReportBatch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VIDEO_EXT = ['mp4', 'mkv', 'mov', 'webm', 'avi'];
  // 列舉時略過的資料夾（與 fap_list_files 的 FaFapOverview.shouldSkip 同方向；這裡給命令列用）
  var SKIP_DIRS = ['.git', 'node_modules', '.venv', '__pycache__'];
  var DEFAULT_OUT_NAME = '逐字稿投影片報告';
  var ALL_FORMATS = ['pptx', 'docx', 'pdf'];

  function extOf(name) { var b = String(name).split(/[\\\/]/).pop(); var i = b.lastIndexOf('.'); return i > 0 ? b.slice(i + 1).toLowerCase() : ''; }
  function isVideoName(name) { return VIDEO_EXT.indexOf(extOf(name)) >= 0; }
  function baseName(name) { var b = String(name).split(/[\\\/]/).pop(); var i = b.lastIndexOf('.'); return i > 0 ? b.slice(0, i) : b; }

  // 格式判讀（程式關鍵字規則，不靠模型）。回傳 {formats:[...], explicit:boolean}。
  // pptx：pptx／ppt／簡報／投影片／slides／powerpoint；docx：docx／word／文件；pdf：pdf。
  // 沒有任何一個關鍵字 → 三個都產（explicit:false）。
  var FORMAT_RULES = [
    { fmt: 'pptx', re: /pptx|powerpoint|\bppt\b|簡報|投影片|slides?/i },
    { fmt: 'docx', re: /docx|\bword\b|文件|文檔|文稿/i },
    { fmt: 'pdf', re: /\bpdf\b/i }
  ];
  function parseFormats(prompt) {
    var text = String(prompt || ''), got = [];
    FORMAT_RULES.forEach(function (r) { if (r.re.test(text)) got.push(r.fmt); });
    if (!got.length) return { formats: ALL_FORMATS.slice(), explicit: false };
    return { formats: ALL_FORMATS.filter(function (f) { return got.indexOf(f) >= 0; }), explicit: true };
  }

  // 版面判讀（程式關鍵字＋參數，不靠模型）。回傳 {mode:'default'|'fullbleed', fit:'cover'|'contain', caption:'auto'|'bottom', explicit}
  //   參數（可直接寫在 prompt 裡）：layout=fullbleed|default、fit=cover|contain、caption=auto|bottom；參數優先於關鍵字。
  //   滿版關鍵字：滿版、全版、整張圖（填滿）、字幕疊在畫面上、full-bleed。完整顯示（不裁切）→ fit=contain；放下方 → caption=bottom。
  //   沒有任何關鍵字與參數 → 預設版面（與舊行為相同）。
  var LAYOUT_KV_RE = /\b(layout|fit|caption)\s*[=:＝]\s*([A-Za-z一-鿿-]+)/gi;
  function parseLayout(prompt) {
    var text = String(prompt || ''), kv = {};
    text.replace(LAYOUT_KV_RE, function (m, k, v) { kv[k.toLowerCase()] = v.toLowerCase(); return m; });
    var mode = null;
    if (kv.layout) mode = /^(fullbleed|full-bleed|滿版)$/.test(kv.layout) ? 'fullbleed' : (/^(default|standard|預設|標準)$/.test(kv.layout) ? 'default' : null);
    if (!mode && /滿版|全版|整張圖|整張影格|填滿(畫面|投影片|整張|整個)|字幕疊在|疊在(畫面|影格|圖)上|full-?bleed/i.test(text)) mode = 'fullbleed';
    if (mode !== 'fullbleed') return { mode: 'default', fit: 'cover', caption: 'auto', explicit: !!Object.keys(kv).length };
    var fit = kv.fit === 'contain' || kv.fit === 'cover' ? kv.fit : (/完整顯示|不裁切|不要裁|不裁掉|contain/i.test(text) ? 'contain' : 'cover');
    var cap = kv.caption === 'bottom' || kv.caption === 'auto' ? kv.caption : (/放(在)?(下方|底部|下面)|字幕在下|bottom/i.test(text) ? 'bottom' : 'auto');
    return { mode: 'fullbleed', fit: fit, caption: cap, explicit: true };
  }

  // 要真的產出哪些檔：pdf 一律由 pptx 轉出，所以要 pdf 就必須先產 pptx。
  // keepIntermediate（預設 true）：只為了 pdf 而產的 pptx 是否保留在輸出資料夾。
  // 回傳 {build:{pptx,docx,pdf} 要產的, deliver:[輸出資料夾裡要有的格式], pptxOnlyForPdf, pptxKept}
  function planOutputs(formats, keepIntermediate) {
    var keep = keepIntermediate !== false;
    var wantPptx = formats.indexOf('pptx') >= 0, wantDocx = formats.indexOf('docx') >= 0, wantPdf = formats.indexOf('pdf') >= 0;
    var pptxOnlyForPdf = wantPdf && !wantPptx;
    var build = { pptx: wantPptx || wantPdf, docx: wantDocx, pdf: wantPdf };
    var deliver = ALL_FORMATS.filter(function (f) {
      if (f === 'pptx') return wantPptx || (pptxOnlyForPdf && keep);
      return formats.indexOf(f) >= 0;
    });
    return { build: build, deliver: deliver, pptxOnlyForPdf: pptxOnlyForPdf, pptxKept: pptxOnlyForPdf && keep };
  }

  // 列舉結果過濾：entries = [{ rel:'相對路徑', name, type:'file'|'directory' }]。
  // recursive=false 只看第一層；略過 SKIP_DIRS；略過輸出資料夾本身（outRel 是相對路徑，例如 '逐字稿投影片報告'）。
  function selectVideos(entries, opts) {
    var o = opts || {}, recursive = !!o.recursive, outRel = o.outRel ? String(o.outRel).replace(/\\/g, '/') : '';
    var out = [];
    (entries || []).forEach(function (e) {
      var rel = String(e.rel || e.name).replace(/\\/g, '/');
      var parts = rel.split('/');
      if (parts.some(function (p) { return SKIP_DIRS.indexOf(p) >= 0; })) return;
      if (outRel && (rel === outRel || rel.indexOf(outRel + '/') === 0)) return;
      if (e.type !== 'file') return;
      if (!recursive && parts.length > 1) return;
      if (!isVideoName(e.name)) return;
      out.push({ rel: rel, name: e.name });
    });
    out.sort(function (a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
    return out;
  }

  // 續跑判斷：needed 是要交付的檔名清單（例如 ['X.pptx','X.docx','X.pdf']）；
  // sizes 是 {檔名: 位元組數}（不存在就不給或給 undefined）。全部都在且大於 0 才算完成。
  function isComplete(baseName, neededFormats, sizes) {
    var s = sizes || {};
    var ok = neededFormats.length > 0;
    neededFormats.forEach(function (f) { if (!(s[baseName + '.' + f] > 0)) ok = false; });
    return ok;
  }

  // 批次迴圈：逐檔獨立。run(item) 回傳 Promise；單檔失敗只記錄，不影響其他檔。
  // items = [{ rel, name, skipReason? }]；skipReason 有值＝直接列為跳過（例如已完成）。
  // shouldStop()（可省）：為真就不再開始新的一檔（卡片的取消）；之後的檔案列為跳過「已取消，未執行」。
  async function runBatch(items, run, onProgress, shouldStop) {
    var summary = { ok: [], failed: [], skipped: [] }, total = (items || []).length;
    for (var i = 0; i < total; i++) {
      var it = items[i], tag = '[' + (i + 1) + '/' + total + ']';
      if (shouldStop && shouldStop()) { summary.skipped.push({ name: it.name, reason: '已取消，未執行' }); if (onProgress) onProgress(tag + ' 已取消，未執行 ' + it.name); continue; }
      if (it.skipReason) { summary.skipped.push({ name: it.name, reason: it.skipReason }); if (onProgress) onProgress(tag + ' 跳過 ' + it.name + '：' + it.skipReason); continue; }
      if (onProgress) onProgress(tag + ' 開始 ' + it.name);
      try {
        var r = await run(it);
        summary.ok.push({ name: it.name, result: r });
        if (onProgress) onProgress(tag + ' 完成 ' + it.name);
      } catch (e) {
        var msg = String((e && e.message) || e);
        summary.failed.push({ name: it.name, error: msg });
        if (onProgress) onProgress(tag + ' 失敗 ' + it.name + '：' + msg);
      }
    }
    return summary;
  }

  // 名稱範圍篩選：--only "2-*" / --skip "0-*,1-*"。比對的是「不含副檔名的檔名」（例如 "2-1 黃_字卡操作…"），
  // 萬用字元只有 * 與 ?，大小寫不分。多個樣式用逗號或全形逗號分開。
  function globToRegExp(pat) {
    var esc = String(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + esc + '$', 'i');
  }
  function parsePatterns(text) {
    return String(text || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function matchesAny(name, patterns) {
    var base = baseName(name);
    return patterns.some(function (p) { return globToRegExp(p).test(base); });
  }
  // 回傳 {keep:[項目], dropped:[{name, reason}]}：only 有給就只留符合的；skip 符合的一律略過（skip 優先）
  function filterByNames(items, opts) {
    var o = opts || {}, only = parsePatterns(o.only), skip = parsePatterns(o.skip), keep = [], dropped = [];
    (items || []).forEach(function (it) {
      var nm = it.name || it.rel;
      if (skip.length && matchesAny(nm, skip)) { dropped.push({ name: nm, reason: '名稱符合 --skip' }); return; }
      if (only.length && !matchesAny(nm, only)) { dropped.push({ name: nm, reason: '名稱不在 --only 範圍' }); return; }
      keep.push(it);
    });
    return { keep: keep, dropped: dropped };
  }

  // 結束結果（結構化，之後交給通知中心也用這份）。輸入：
  //   {scan:{location, recursive, exts, found, entries, sample}, summary:{ok:[{name}], failed:[{name,error}], skipped:[{name,reason}]},
  //    outputs:[{name, size, where}] (只放「寫入後驗證存在且 >0」的檔案), outputDir}
  // 回傳 {status, title, counts:{found, ok, failed, skipped, files}, failures, skipped, outputs, outputDir, scan, lines:[…], text}
  //   status：'no-videos'（找不到影片）／'failed'（全部失敗或寫入驗證失敗）／'partial'（有成功也有失敗）／
  //           'all-skipped'（全部已完成跳過，沒有新產出）／'done'（有成功、沒有失敗）
  //   只有 'done' 與 'partial' 才算「完成」；其餘一律不印「完成」。
  function buildRunResult(input) {
    var i = input || {}, scan = i.scan || {}, sm = i.summary || { ok: [], failed: [], skipped: [] };
    var outs = (i.outputs || []).filter(function (o) { return o && o.size > 0; });
    var ok = sm.ok || [], failed = sm.failed || [], skipped = sm.skipped || [];
    var found = Number(scan.found) || 0;
    var status;
    if (found === 0 && !ok.length && !failed.length && !skipped.length) status = 'no-videos';
    else if (!ok.length && failed.length) status = 'failed';
    else if (!ok.length && !failed.length && skipped.length) status = 'all-skipped';
    else if (failed.length) status = 'partial';
    else status = 'done';
    // 有成功的項目卻沒有任何驗證過的檔案，也不算成功
    if ((status === 'done' || status === 'partial') && !outs.length) status = 'failed';
    var counts = { found: found, ok: ok.length, failed: failed.length, skipped: skipped.length, files: outs.length };
    var title = {
      'no-videos': '⚠️ 沒有找到影片，沒有產生任何檔案',
      'failed': '❌ 影片報告失敗，沒有產生任何檔案',
      'partial': '⚠️ 影片報告部分完成（有失敗）',
      'all-skipped': '✔ 沒有新的影片需要處理（全部已完成跳過）',
      'done': '🎬 影片報告完成'
    }[status];
    var lines = [title];
    if (scan.location) lines.push('掃描位置：' + scan.location + '（' + (scan.recursive ? '遞迴，含子資料夾' : '只掃第一層') + '）');
    lines.push('副檔名：' + (scan.exts ? scan.exts.join(' ') : 'mp4 mkv mov webm avi') + '；找到 ' + found + ' 支影片' + (scan.entries != null ? '（共 ' + scan.entries + ' 個項目）' : ''));
    if (status === 'no-videos') {
      lines.push('建議：確認存取點指到正確的資料夾；影片若在子資料夾，請說「資料夾內所有」（遞迴）；確認檔案副檔名是 mp4、mkv、mov、webm 或 avi。');
      if (scan.sample && scan.sample.length) lines.push('資料夾裡的項目（前幾個）：' + scan.sample.join('、'));
    }
    if (status !== 'no-videos') lines.push('成功 ' + ok.length + '、失敗 ' + failed.length + '、跳過 ' + skipped.length);
    failed.forEach(function (x) { lines.push('  ✘ ' + x.name + '：' + x.error); });
    skipped.forEach(function (x) { lines.push('  ⏭ ' + x.name + '（' + x.reason + '）'); });
    if (outs.length) {
      lines.push('實際寫出的檔案（' + outs.length + ' 個，已確認存在）：');
      outs.forEach(function (o) { lines.push('  📄 ' + o.name + '（' + formatBytes(o.size) + '）'); });
    }
    if (i.outputDir) lines.push('輸出位置：' + i.outputDir);
    if (i.outputRealPath) lines.push('輸出的真實路徑：' + i.outputRealPath);
    // 診斷資訊：每一次結束（成功、失敗、零產出）都附上，讓下一次失敗一眼看到真因
    diagLines(i).forEach(function (x) { lines.push(x); });
    return {
      status: status, title: title, counts: counts, diag: i.diag || null,
      failures: failed.map(function (x) { return { name: x.name, error: x.error }; }),
      skipped: skipped.map(function (x) { return { name: x.name, reason: x.reason }; }),
      outputs: outs.map(function (o) { return { name: o.name, size: o.size, where: o.where || null }; }),
      outputDir: i.outputDir || null, scan: scan, lines: lines, text: lines.join('\n'),
      completed: status === 'done' || status === 'partial'
    };
  }
  // 診斷行（純函式，沒有資料就回傳空陣列）
  var STAGE_LABEL = { probe: '探測（ffprobe 讀長度）', scene: '場景變化（ffmpeg）', transcribe: '轉錄（Python）', keyframes: '取影格（ffmpeg）', plan: '整理計畫', build: '產生檔案（build_report.py）', pptx: 'pptx', docx: 'docx', pdf: 'pdf（LibreOffice）' };
  function stageLabel(name) { return STAGE_LABEL[name] || String(name || '?'); }
  // 工具：找到就寫路徑與版本；找不到寫「找不到」＋原因
  function toolText(t) {
    if (!t) return '未檢查';
    if (t.found === false || (!t.path && !t.cmd)) return '找不到：' + (t.reason || '未知原因');
    if (t.found === false) return '找不到：' + (t.reason || '');
    return (t.path || t.cmd) + '（' + (t.version || '版本未知') + '）';
  }
  function diagLines(i) {
    var d = i.diag, out = [];
    if (!d && !(i.scan && i.scan.inputs)) return out;
    out.push('【診斷資訊】');
    out.push('版本：' + (d && d.kind === 'web' ? '網頁版' : '桌面版'));
    var env = d && d.env;
    if (env) {
      out.push('作業系統：' + env.platform + ' ' + env.arch + '（' + (env.osRelease || '?') + '），Node ' + (env.node || '?'));
      // 工具路徑只在「實際執行失敗之後」才補上（失敗原因的補充，不是執行前的條件）
      var af = env.afterFailure;
      if (af) {
        out.push('失敗後補充的工具狀態：');
        out.push('  Python：' + toolText(af.python));
        out.push('  ffmpeg：' + toolText(af.ffmpeg));
        out.push('  ffprobe：' + toolText(af.ffprobe));
        out.push('  LibreOffice（soffice）：' + toolText(af.soffice));
      }
    }
    ((i.scan && i.scan.inputs) || []).forEach(function (x) {
      out.push('輸入：' + (x.ref || '') + '（' + (x.kind || '') + '，存取點 ' + (x.label || '-') + '）；真實路徑：' + (x.realPathKnown ? x.realPath : '未知（存取點沒有記錄真實路徑，或瀏覽器看不到）') + '；磁碟上' + (x.existsOnDisk === true ? '存在' : x.existsOnDisk === false ? '不存在' : '未確認') + '；找到 ' + x.videosFound + ' 支影片');
    });
    ((d && d.items) || []).forEach(function (it) {
      out.push('影片 ' + it.name + '：' + (it.ok ? '成功' : '失敗'));
      if (it.videoPath) out.push('  來源（本機）：' + it.videoPath);
      var st = (it.diag && it.diag.stages) || [];
      st.forEach(function (s) {
        out.push('  ' + (s.ok ? '✔' : '✘') + ' ' + stageLabel(s.name) + '（' + (s.ms != null ? s.ms + ' ms' : '耗時未知') + '）' + (!s.ok && s.error ? '：' + s.error : '') + (s.exitCode != null ? '，退出碼 ' + s.exitCode : ''));
      });
      if (!it.ok) {
        out.push('  原始錯誤：' + it.error);
        if (it.diag && it.diag.failedStage) out.push('  失敗階段：' + stageLabel(it.diag.failedStage) + (it.diag.exitCode != null ? '，退出碼 ' + it.diag.exitCode : ''));
        if (it.diag && it.diag.stderr) out.push('  stderr（尾段）：' + it.diag.stderr);
      }
    });
    return out;
  }
  function formatBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function formatSummary(summary) {
    var lines = ['成功 ' + summary.ok.length + '、失敗 ' + summary.failed.length + '、跳過 ' + summary.skipped.length];
    summary.ok.forEach(function (x) { lines.push('  ✔ ' + x.name); });
    summary.skipped.forEach(function (x) { lines.push('  ⏭ ' + x.name + '（' + x.reason + '）'); });
    summary.failed.forEach(function (x) { lines.push('  ✘ ' + x.name + '：' + x.error); });
    return lines.join('\n');
  }

  // 斜線指令 /media-transcribe-videos 的參數：fap:存取點/路徑 可以有多個（路徑有空白就用引號包起來）；
  // 其他字詞串成「格式話」（原話交給 parseFormats 判讀）。本機絕對路徑不收，列進 rejected 讓使用者知道。
  // 回傳 {inputs:[fap:…], prompt:'…', rejected:['…']}
  // --chat：輸出到對話；--out <fap:…>：輸出到存取點（路徑有空白就用引號）。
  function parseSlashArgs(text) {
    var src = String(text || '');
    var toks = (src.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []).map(function (raw) {
      return { raw: raw, t: raw.replace(/["']/g, '') };
    });
    var inputs = [], words = [], rejected = [], chat = false, out = null;
    for (var i = 0; i < toks.length; i++) {
      var raw = toks[i].raw, t = toks[i].t;
      if (t === '--chat') { chat = true; continue; }
      if (t === '--out') {
        var nxt = toks[i + 1];
        if (nxt && /^fap:/i.test(nxt.t) && nxt.t.length > 4) { out = nxt.t; i++; }
        else { rejected.push(nxt ? nxt.raw : '--out'); if (nxt) i++; }
        continue;
      }
      if (/^fap:/i.test(t)) { if (t.length > 4) inputs.push(t); else rejected.push(raw); continue; }
      if (/^[a-zA-Z]:[\\\/]/.test(t) || /^[\\\/]/.test(t) || /\\/.test(t) || isVideoName(t)) { rejected.push(raw); continue; }
      words.push(raw.replace(/^["']|["']$/g, ''));
    }
    return { inputs: inputs, prompt: words.join(' '), rejected: rejected, chat: chat, out: out };
  }

  // 自然語言的指令輸入（純函式）。使用者會直接打一段話，例如：
  //   幫我把fap "課程_2-4" (C:\影片\課程_2-4\) 的mp4轉成逐字稿投影片，要輸出pptx, docx, pdf
  //   全部一起輸出到C:\影片\課程_2-4\逐字稿投影片報告
  // 規則：先抽出明確的東西（fap:…、fap "名稱"、存取點 "名稱"、完整路徑、輸出位置），剩下的整段當說明（格式關鍵字在裡面）。
  // 回傳 {accessName, inputRefs:[fap:…], inputPaths:[絕對路徑], outputRef:'fap:…'|null, outputPath:'絕對路徑'|null,
  //       outputName:'名稱'|null, chat, recursive, prompt, errors:[]}
  // errors 只在「真的找不到任何輸入」時才有；其他字句一律當說明，不判錯誤。
  var PATH_CHARS_END = '\\s"\'“”‘’「」『』（）()，。；、,;!?！？\\n\\r';
  var WIN_PATH_RE = new RegExp('[A-Za-z]:[\\\\/][^' + PATH_CHARS_END + ']*', 'g');
  var UNC_PATH_RE = new RegExp('\\\\\\\\[^' + PATH_CHARS_END + ']+', 'g');
  // POSIX 絕對路徑（/home/…）與 ~/ 路徑（Linux／Mac）。前面不能是英數或路徑字元（避免 and/or、pptx/docx 誤判）；
  // 路徑內遇到「的mp4」「的影片」就停（「/home/…/課程/的mp4轉換…」）。
  var PATH_BODY = '(?:(?!的(?:mp4|mkv|mov|webm|avi|影片|影像))[^' + PATH_CHARS_END + '])';
  var POSIX_RE = new RegExp('(?<![A-Za-z0-9._\\-~\\/\\\\])(?:~\\/|\\/)' + PATH_BODY + '*', 'g');
  var QUOTED_RE = /「([^」]*)」|“([^”]*)”|"([^"]*)"|‘([^’]*)’|'([^']*)'|『([^』]*)』/g;
  // 只有「~/…」或「/某/…」（至少兩段）才算 POSIX 路徑；單獨的 /media-transcribe-videos 不算
  function isPosixPath(t) { return /^~\/./.test(t) || /^\/[^\/]+\//.test(t); }
  function isPathLike(t) { return /^[A-Za-z]:[\\\/]/.test(t) || /^\\\\[^\\]/.test(t) || isPosixPath(t); }
  // 「基底資料夾」＋「子資料夾名」。基底是影片檔就取它的上一層；基底可以是 fap:名稱/路徑 或本機路徑。
  function joinSubfolder(base, sub) {
    var b = String(base || '').replace(/[\\\/]+$/, '');
    var last = b.split(/[\\\/]/).pop();
    if (isVideoName(last)) b = b.slice(0, b.length - last.length).replace(/[\\\/]+$/, '');
    var sep = (/\\/.test(b) && !/\//.test(b)) ? '\\' : '/';
    return b + sep + String(sub || '').replace(/^[\\\/]+|[\\\/]+$/g, '');
  }
  function cleanTail(t) { return String(t || '').replace(/[\s。，；、,;!?！？]+$/, ''); }

  // fap:名稱 的名稱邊界（純函式）：引號內的名稱照抓；有已知存取點清單（opts.labels）就取「最長的已知名稱」當前綴；
  // 沒有清單就取到空白、全形標點、或中文助詞（的、把、從、到、是…）為止。回傳 {name, len}（len 含引號）。
  var FAP_BARE_RE = new RegExp('^[^\\s的把將從到是在和與及請幫要用轉並或，。、；：！？,;!?（）()「」“”"\'‘’]+');
  // 名稱後面緊接「/路徑」時，路徑一起取（到空白或全形標點為止；遇到影片副檔名就在副檔名後截斷，
  // 讓「fap:cvc/a.mp4轉逐字稿」只取到 a.mp4）。沒有副檔名、路徑後面直接接中文時，中文會一起被當成路徑（無法分辨）。
  var PATH_TAIL_RE = /^\/[^\s。，；、,;!?！？（）()「」“”"'‘’\n\r]*/;
  var VIDEO_EXT_RE = /\.(mp4|mkv|mov|webm|avi)(?![A-Za-z0-9])/i;
  function takePathTail(str) {
    var m = PATH_TAIL_RE.exec(str);
    if (!m || m[0] === '/') return '';
    var t = m[0], e = VIDEO_EXT_RE.exec(t);
    if (e) t = t.slice(0, e.index + e[0].length);
    return t;
  }
  function takeFapToken(str, labels) {
    var q = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)'|『([^』]+)』)/.exec(str);
    if (q) {
      var qn = q[1] || q[2] || q[3] || q[4] || q[5] || q[6], qt = takePathTail(str.slice(q[0].length));
      return { name: qn + qt, len: q[0].length + qt.length };
    }
    var known = (labels || []).filter(function (l) { return l && str.indexOf(l) === 0; })
      .sort(function (a, b) { return b.length - a.length; });
    if (known.length) {
      var kt = takePathTail(str.slice(known[0].length));
      return { name: known[0] + kt, len: known[0].length + kt.length };
    }
    var b = FAP_BARE_RE.exec(str);
    if (!b) return { name: '', len: 0 };
    var bn = b[0], e2 = VIDEO_EXT_RE.exec(bn);
    if (e2) bn = bn.slice(0, e2.index + e2[0].length);
    return { name: bn, len: bn.length };
  }
  // 掃過所有 fap:…，把每個名稱交給 onRef，回傳去掉它們之後的字串
  function scanFapRefs(s, labels, onRef) {
    var out = '', i = 0, re = /fap:/gi, m;
    while ((m = re.exec(s)) !== null) {
      var start = m.index, t = takeFapToken(s.slice(start + 4), labels);
      if (!t.name) continue;
      out += s.slice(i, start) + ' ';
      i = start + 4 + t.len; re.lastIndex = i;
      onRef(t.name);
    }
    return out + s.slice(i);
  }

  // opts.labels：目前已有的存取點名稱（用來判斷 fap:名稱 的邊界）；沒給就用字元規則
  function parseNatural(text, opts) {
    var labels = (opts && opts.labels) || [];
    var s = String(text || '');
    var res = { accessName: null, inputRefs: [], inputPaths: [], outputRef: null, outputPath: null, outputName: null, outputSubfolder: null, chat: false, recursive: false, prompt: '', errors: [], detail: null, maxChars: null, maxSec: null };
    // 0) 精細度旗標（優先於說明文字）：--detail sentence|normal|summary、--max-chars N、--max-sec N
    var DETAIL_FLAG = /(^|\s)--detail\s+(\S+)/.exec(s);
    if (DETAIL_FLAG) {
      s = s.replace(DETAIL_FLAG[0], ' ');
      if (['sentence', 'normal', 'summary'].indexOf(DETAIL_FLAG[2]) >= 0) res.detail = DETAIL_FLAG[2];
      else res.errors.push('--detail 只能是 sentence（逐句）、normal（標準）或 summary（概要）。');
    }
    var MC_FLAG = /(^|\s)--max-chars\s+(\d+)/.exec(s);
    if (MC_FLAG) { s = s.replace(MC_FLAG[0], ' '); if (Number(MC_FLAG[2]) > 0) res.maxChars = Number(MC_FLAG[2]); }
    var MS_FLAG = /(^|\s)--max-sec\s+(\d+)/.exec(s);
    if (MS_FLAG) { s = s.replace(MS_FLAG[0], ' '); if (Number(MS_FLAG[2]) > 0) res.maxSec = Number(MS_FLAG[2]); }
    // 1) --chat／--recursive／--out fap:…（旗標）
    if (/(^|\s)--chat(\s|$)/.test(s)) { res.chat = true; s = s.replace(/(^|\s)--chat(?=\s|$)/g, ' '); }
    if (/(^|\s)--recursive(\s|$)/.test(s)) { res.recursive = true; s = s.replace(/(^|\s)--recursive(?=\s|$)/g, ' '); }
    s = s.replace(/--out\s+(fap:(?:「[^」]+」|“[^”]+”|"[^"]+"|\S+))/g, function (m, ref) {
      if (res.outputRef == null) res.outputRef = normFapRef(ref);
      return ' ';
    });
    // 2) 輸出位置的話：「輸出到／放到／存到／全部一起輸出到 X」
    var outRe = /(?:全部一起|一起|全部)?(?:輸出|放|存|儲存|寫)(?:到|至|在)\s*/;
    var om = outRe.exec(s);
    if (om) {
      var before = s.slice(0, om.index), rest = s.slice(om.index + om[0].length);
      var taken = null, consumed = 0, mq;
      // 「該資料夾底下的 X」「輸入資料夾底下的 X」→ X 是輸入資料夾底下的子資料夾（引號內或裸名都抓）
      var sf = /^(?:該|此|這個|這)?(?:輸入|來源|影片)?(?:資料夾|夾)?(?:底下|裡面|裡|內)的?\s*/.exec(rest);
      var sn = sf ? /^(?:「([^」]*)」|“([^”]*)”|"([^"]*)"|‘([^’]*)’|'([^']*)'|『([^』]*)』|([^\s「」“”"'‘’（）()，。；、,;!?！？\n\r]+))/.exec(rest.slice(sf[0].length)) : null;
      var subName = sn ? cleanTail(sn[1] || sn[2] || sn[3] || sn[4] || sn[5] || sn[6] || sn[7] || '') : '';
      if (sf && sn && subName) {
        res.outputSubfolder = res.outputSubfolder || subName;
        s = before + ' ' + rest.slice(sf[0].length + sn[0].length);
      } else if ((mq = /^(?:「([^」]*)」|“([^”]*)”|"([^"]*)"|‘([^’]*)’|'([^']*)'|『([^』]*)』)/.exec(rest))) {
        taken = mq[1] || mq[2] || mq[3] || mq[4] || mq[5] || mq[6] || ''; consumed = mq[0].length;
      } else if ((mq = /^(?:[A-Za-z]:[\\\/]|\\\\|~\/|\/)[^\s"'“”‘’「」『』（）()，。；、,;!?！？\n\r]*/.exec(rest))) {
        taken = mq[0]; consumed = mq[0].length;
      } else if (/^fap:/i.test(rest)) {
        var ft = takeFapToken(rest.slice(4), labels);
        taken = 'fap:' + ft.name; consumed = 4 + ft.len;
      } else if ((mq = /^(?:fap|存取點)\s*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)'|『([^』]+)』|([^\s（()「」“”"'‘’、，。,;；!?！？\n\r]+))/i.exec(rest))) {
        taken = 'fap:' + (mq[1] || mq[2] || mq[3] || mq[4] || mq[5] || mq[6] || mq[7] || ''); consumed = mq[0].length;
      } else if ((mq = /^([^\s（()「」“”"'‘’、，。,;；!?！？\n\r]+)/.exec(rest))) {
        taken = mq[1]; consumed = mq[0].length;
      }
      if (taken != null) {
        // 吃掉後面可能接的「資料夾」「夾」
        var tail = rest.slice(consumed).replace(/^\s*(資料夾|夾)/, function (m0) { consumed += m0.length; return ''; });
        s = before + ' ' + rest.slice(consumed);
        var tk = cleanTail(taken);
        if (tk === '對話') res.chat = true;
        else if (/^fap:/i.test(tk)) res.outputRef = res.outputRef || normFapRef(tk);
        else if (isPathLike(tk)) res.outputPath = res.outputPath || normPathText(tk);
        else res.outputName = res.outputName || tk.replace(/^fap:/i, '');
      }
    }
    // 3) 存取點的名稱：fap:名稱/路徑（整個參數）、fap "名稱"、存取點 "名稱"
    s = scanFapRefs(s, labels, function (name) { res.inputRefs.push('fap:' + name); });
    var nm = /(?:^|[\s把將從請把幫我])(?:fap|存取點)\s*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)'|『([^』]+)』|([^\s（()「」“”"'‘’、，。,;；!?！？\n\r]+))/i.exec(s);
    if (nm) {
      res.accessName = cleanTail(nm[1] || nm[2] || nm[3] || nm[4] || nm[5] || nm[6] || nm[7] || '') || null;
      s = s.slice(0, nm.index) + ' ' + s.slice(nm.index + nm[0].length);
    }
    // 4) 完整路徑：括號內的、引號內的、其餘裸路徑（括號內或引號內的路徑可含空格）
    s = s.replace(/[（(]\s*((?:[A-Za-z]:[\\\/]|\\\\|~\/|\/(?=[^\/\s]+\/))[^）)\n\r]*?)\s*[）)]/g, function (m, p) { res.inputPaths.push(normPathText(p)); return ' '; });
    s = s.replace(QUOTED_RE, function (m, a, b, c, d, e, f) {
      var v = a || b || c || d || e || f || '';
      if (isPathLike(v.trim())) { res.inputPaths.push(normPathText(v)); return ' '; }
      return m;
    });
    s = s.replace(WIN_PATH_RE, function (m) { res.inputPaths.push(normPathText(m)); return ' '; });
    s = s.replace(UNC_PATH_RE, function (m) { res.inputPaths.push(normPathText(m)); return ' '; });
    s = s.replace(POSIX_RE, function (m) { if (!isPosixPath(m)) return m; res.inputPaths.push(normPathText(m)); return ' '; });
    // 5) 遞迴關鍵字（不影響其他解析）
    if (/資料夾內所有|資料夾裡所有|子資料夾|遞迴|包含子資料夾|全部資料夾/.test(String(text || ''))) res.recursive = true;
    // 精細度的說法（沒有旗標才用）：逐句／最細／詳細／每一句／細一點 → sentence；概要／簡短／粗一點 → summary；標準 → normal
    // 「每頁大約N個字」→ maxChars；「每N秒一頁」→ maxSec
    if (!res.detail) {
      var raw = String(text || '');
      if (/逐句|最細|詳細|每一句|每句一頁|細一點/.test(raw)) res.detail = 'sentence';
      else if (/概要|簡短|粗一點|精簡|大意/.test(raw)) res.detail = 'summary';
      else if (/標準|一般|預設/.test(raw)) res.detail = 'normal';
    }
    if (res.maxChars == null) { var mcw = /每頁(?:大約|約|大概)?\s*(\d+)\s*個?字/.exec(String(text || '')); if (mcw && Number(mcw[1]) > 0) res.maxChars = Number(mcw[1]); }
    if (res.maxSec == null) { var msw = /每\s*(\d+)\s*秒(?:一頁|換一頁|一張|換頁)?/.exec(String(text || '')); if (msw && Number(msw[1]) > 0) res.maxSec = Number(msw[1]); }
    res.prompt = s.replace(/\s+/g, ' ').trim();
    // 6) 「該資料夾底下的 X」：輸入是完整路徑就直接算出輸出路徑；輸入是存取點的，由呼叫端接在輸入後面（outputSubfolder）
    if (res.outputSubfolder && !res.outputRef && !res.outputPath && res.inputPaths.length) {
      res.outputPath = joinSubfolder(res.inputPaths[0], res.outputSubfolder);
    }
    if (!res.inputRefs.length && !res.accessName && !res.inputPaths.length) {
      res.errors.push('找不到要轉的輸入：請給存取點（例如 fap "名稱"），或影片資料夾的完整路徑（Windows 例如 C:\\影片\\課程；Linux／Mac 例如 /home/你的帳號/Videos/課程，有空白就用引號）。');
    }
    return res;
  }

  function normFapRef(t) {
    var v = String(t || '').replace(/^fap:/i, '').replace(/^[「“"‘'『](.*)[」”"’'』]$/, '$1').replace(/[，。；、,;]+$/, '');
    return 'fap:' + v;
  }
  function normPathText(t) {
    return String(t || '').trim().replace(/^[「“"‘'『（(]+|[」”"’'』）)]+$/g, '').replace(/[\s]+$/, '');
  }
  // 完整路徑對應到存取點：找最長的一個存取點根路徑（不分大小寫、斜線不分）。回傳 {label, rel} 或 null。
  function normWin(p) { return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(); }
  function resolveToAccess(absPath, roots) {
    var a = normWin(absPath), best = null;
    (roots || []).forEach(function (r) {
      var rp = normWin((r && (r.rootPath || r.path)) || '');
      if (!rp) return;
      if (a === rp || a.indexOf(rp + '\\') === 0) {
        if (!best || rp.length > best.len) best = { label: r.label, len: rp.length, orig: String(absPath).replace(/\//g, '\\').replace(/\\+$/, ''), rootLen: rp.length };
      }
    });
    if (!best) return null;
    var rel = best.orig.length > best.rootLen ? best.orig.slice(best.rootLen + 1).split('\\').join('/') : '';
    return { label: best.label, rel: rel };
  }

  // 輸出位置判讀（純函式）。p = {prompt, chat, out}（parseSlashArgs 的結果，或工具參數）。
  // 回傳 {mode:'chat'|'folder'|'both'|'ask', out?:'fap:…', outHint?:'名稱', reason?}
  //   mode 'ask'：沒有指定輸出位置（或只說了資料夾卻沒說是哪個），呼叫端要跳選擇卡片；不可以自己預設。
  //   reason：'no-choice'＝什麼都沒說；'folder-path'＝說了資料夾但沒有路徑（卡片預填輸入所在的「逐字稿投影片報告」）
  function decideOutput(p) {
    var o = p || {}, text = String(o.prompt || '');
    var hintM = text.match(/放到\s*([^\s資料夾夾對話]+)\s*(?:資料夾|夾)/) || text.match(/輸出到\s*存取點\s*([^\s，,。]+)/);
    var outHint = hintM && hintM[1] !== '對話' ? hintM[1] : null;
    var wantsChat = !!o.chat || /對話|貼到|給我檔案|給我下載|丟到對話|聊天/.test(text);
    var out = o.out ? String(o.out) : null;
    var wantsFolder = !!out || !!outHint || /資料夾|存取點/.test(text);
    if (wantsChat && wantsFolder) {
      if (out) return { mode: 'both', out: out };
      if (outHint) return { mode: 'both', outHint: outHint };
      return { mode: 'ask', reason: 'folder-path' };
    }
    if (wantsChat) return { mode: 'chat' };
    if (wantsFolder) {
      if (out) return { mode: 'folder', out: out };
      if (outHint) return { mode: 'folder', outHint: outHint };
      return { mode: 'ask', reason: 'folder-path' };
    }
    return { mode: 'ask', reason: 'no-choice' };
  }

  // 「輸入所在資料夾的逐字稿投影片報告」的預設路徑（給卡片預填）：輸入是影片檔 → 它的上一層；否則就是資料夾本身。
  function defaultOutFor(ref) {
    var s = String(ref || '').replace(/\/+$/, '');
    if (!s) return null;
    var last = s.split('/').pop();
    var parent = isVideoName(last) ? s.slice(0, s.length - last.length).replace(/\/+$/, '') : s;
    return parent + '/' + DEFAULT_OUT_NAME;
  }

  return {
    parseSlashArgs: parseSlashArgs, parseNatural: parseNatural, resolveToAccess: resolveToAccess, normFapRef: normFapRef,
    buildRunResult: buildRunResult, formatBytes: formatBytes,
    // 網頁版不能跑（需要本機的 Python、ffmpeg、LibreOffice）：指令與工具一開始就用這句話結束，不走完流程
    DESKTOP_REQUIRED: '影片轉逐字稿報告需要桌面版（要用本機的 Python、ffmpeg、LibreOffice）。網頁版無法執行這個指令，請在桌面版開這個指令。',
    decideOutput: decideOutput, defaultOutFor: defaultOutFor, joinSubfolder: joinSubfolder,
    VIDEO_EXT: VIDEO_EXT, SKIP_DIRS: SKIP_DIRS, DEFAULT_OUT_NAME: DEFAULT_OUT_NAME, ALL_FORMATS: ALL_FORMATS,
    isVideoName: isVideoName, baseName: baseName, extOf: extOf,
    parseFormats: parseFormats, parseLayout: parseLayout, planOutputs: planOutputs, selectVideos: selectVideos,
    isComplete: isComplete, runBatch: runBatch, formatSummary: formatSummary,
    globToRegExp: globToRegExp, parsePatterns: parsePatterns, matchesAny: matchesAny, filterByNames: filterByNames
  };
});
