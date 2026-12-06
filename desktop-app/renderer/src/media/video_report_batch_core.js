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
  async function runBatch(items, run, onProgress) {
    var summary = { ok: [], failed: [], skipped: [] }, total = (items || []).length;
    for (var i = 0; i < total; i++) {
      var it = items[i], tag = '[' + (i + 1) + '/' + total + ']';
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
    parseSlashArgs: parseSlashArgs, decideOutput: decideOutput, defaultOutFor: defaultOutFor,
    VIDEO_EXT: VIDEO_EXT, SKIP_DIRS: SKIP_DIRS, DEFAULT_OUT_NAME: DEFAULT_OUT_NAME, ALL_FORMATS: ALL_FORMATS,
    isVideoName: isVideoName, baseName: baseName, extOf: extOf,
    parseFormats: parseFormats, planOutputs: planOutputs, selectVideos: selectVideos,
    isComplete: isComplete, runBatch: runBatch, formatSummary: formatSummary,
    globToRegExp: globToRegExp, parsePatterns: parsePatterns, matchesAny: matchesAny, filterByNames: filterByNames
  };
});
