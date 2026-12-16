/* 三方合併接線（純函式 UMD，不碰檔案、不碰 DOM）。
 *
 * 把 merge3_core.js 的 verifyStable／isGenerated 包成各分岔點共用的判斷：
 *   - 對現有程式套用 AI 生成的修改（coding-workspace.js 的 deploy）
 *   - 合併外部 patch（code_patch_core.js 的 hunk 衝突點，經 opts.merge3Fn 注入）
 *   - 套用 git patch 失敗時的退路（git_merge3.js；網頁版 _codingApplyPatch）
 *   - 解合併衝突（含 <<<<<<< 標記的檔案：安全的自動解，語意衝突回報位置與雙方內容，等選擇）
 *   - 套用 hunk 失敗時的 port 退路（port_core.js 的 applyPatch，只接受唯一且已驗證的結果）
 *
 * 只自動採用 merge3 判定安全、且 idempotent＋symmetric 都成立的結果；
 * 語意衝突不猜：保留標記、回報位置與雙方內容，由使用者或模型選。生成檔走「重新產生」，不合併。
 *
 * 公開 API：
 *   safeMerge(path, base, ours, theirs) -> { status, text, conflicts, marked, note }
 *       status: 'merged' | 'conflict' | 'generated-regenerate'
 *   makeLineMerger() -> (baseLines, ours, theirs) => { clean, lines, conflicts }
 *   split(text) -> string[]
 *   resolveConflicts(text, picks?) -> { status, text, autoCount, choices, note }
 *       status: 'resolved'（全部解開）| 'needs-choice'（還有語意衝突，choices 列出位置與雙方內容）
 *       picks：可選，{ "衝突序號": "ours" | "theirs" | "both" }，給了就照選擇填入（序號從 0 起）
 *   portHunks(lines, hunks) -> { ok, lines, methods, failedAt }
 *       依序套用 hunk（hunks 格式同 code_patch_core.parseDiff）；只接受 exact／fuzzy／anchor／unique-removed／already-applied，
 *       ambiguous 與 failed 一律拒絕（ok:false），不改動輸入。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./merge3_core.js'), require('./port_core.js'));
  else root.FaMergeWire = factory(root.FaMerge3, root.FaPort);
})(typeof self !== 'undefined' ? self : this, function (M3, Port) {
  'use strict';

  function split(text) {
    if (!text) { return []; }
    var parts = String(text).split('\n');
    if (parts.length && parts[parts.length - 1] === '') { parts.pop(); }
    return parts.map(function (l) { return l.replace(/\r$/, ''); });
  }

  function safeMerge(path, base, ours, theirs) {
    base = base || ''; ours = ours || ''; theirs = theirs || '';
    if (M3.isGenerated(path, ours) || M3.isGenerated(path, theirs)) {
      return { status: 'generated-regenerate', text: null, conflicts: [{ kind: 'generated-regenerate', path: path }], marked: null, note: '生成檔不合併，請用產生器重新產生' };
    }
    var r = M3.verifyStable(split(base), split(ours), split(theirs));
    if (r.conflicts.length) {
      return { status: 'conflict', text: null, conflicts: r.conflicts, marked: r.merged.join('\n'), note: r.conflicts.length + ' 處語意衝突，保留標記、不自動解' };
    }
    if (!(r.idempotent && r.symmetric)) {
      return { status: 'conflict', text: null, conflicts: [{ kind: 'unstable' }], marked: null, note: '合併結果不穩定（再合併或交換兩邊後結果不同），不採用' };
    }
    var eol = ours.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
    var endNl = /\n$/.test(ours) || /\n$/.test(theirs);
    var text = r.merged.join(eol) + (r.merged.length && endNl ? eol : '');
    return { status: 'merged', text: text, conflicts: [], marked: null, note: r.note };
  }

  function makeLineMerger() {
    return function (baseL, ours, theirs) {
      var r = M3.verifyStable(baseL, ours, theirs);
      if (r.conflicts.length || !r.idempotent || !r.symmetric) {
        return { clean: false, lines: null, conflicts: r.conflicts.length };
      }
      return { clean: true, lines: r.merged, conflicts: 0 };
    };
  }

  // 單一檔案的三方合併（git 合併路徑用）：merged＝可直接寫入；conflict＝marked 是含標記的文字、choices 是要人選的位置
  function mergeFileTexts(path, base, ours, theirs) {
    var r = safeMerge(path, base, ours, theirs);
    if (r.status === 'merged') { return { status: 'merged', text: r.text, marked: null, choices: [] }; }
    if (r.status === 'generated-regenerate') { return { status: 'generated-regenerate', text: null, marked: null, choices: [] }; }
    var marked = r.marked == null ? '' : r.marked;
    return { status: 'conflict', text: null, marked: marked, choices: resolveConflicts(marked).choices };
  }

  // ---------- 解合併衝突 ----------
  var OPEN = /^<{7}(?:\s|$)/, BASE = /^\|{7}(?:\s|$)/, MID = /^={7}\s*$/, CLOSE = /^>{7}(?:\s|$)/;

  function allBlank(arr) { return arr.every(function (x) { return /^\s*$/.test(x); }); }
  function eqArr(a, b) { if (a.length !== b.length) { return false; } for (var i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return false; } } return true; }

  // 單一衝突區塊的安全自動解：回傳 { lines } 表示可自動解；回傳 null 表示語意衝突，要人選
  function autoBlock(ours, theirs, base) {
    if (eqArr(ours, theirs)) { return { lines: ours.slice(), how: 'same' }; }
    if (base) {
      var m = M3.verifyStable(base, ours, theirs);
      if (!m.conflicts.length && m.idempotent && m.symmetric) { return { lines: m.merged, how: 'three-way' }; }
      return null;
    }
    if (allBlank(ours) && !allBlank(theirs)) { return { lines: theirs.slice(), how: 'blank-side' }; }
    if (allBlank(theirs) && !allBlank(ours)) { return { lines: ours.slice(), how: 'blank-side' }; }
    return null;
  }

  function resolveConflicts(text, picks) {
    var s = String(text == null ? '' : text);
    var eol = s.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
    var endNl = /\n$/.test(s);
    var lines = split(s);
    var out = [], choices = [], autoCount = 0, i = 0;
    var P = picks || {};
    while (i < lines.length) {
      if (!OPEN.test(lines[i])) { out.push(lines[i]); i++; continue; }
      var start = i, j = i + 1, ours = [], base = null, theirs = [], part = 'ours', ok = false;
      var baseBuf = [];
      for (; j < lines.length; j++) {
        var l = lines[j];
        if (part === 'ours' && BASE.test(l)) { part = 'base'; base = []; continue; }
        if ((part === 'ours' || part === 'base') && MID.test(l)) { part = 'theirs'; continue; }
        if (part === 'theirs' && CLOSE.test(l)) { ok = true; break; }
        if (part === 'ours') ours.push(l); else if (part === 'base') base.push(l); else theirs.push(l);
      }
      if (!ok) { // 標記不完整：整段當普通文字保留，並回報
        choices.push({ index: choices.length, line: start + 1, kind: 'incomplete-markers', ours: ours, theirs: theirs, base: base, note: '衝突標記不完整（找不到 >>>>>>>），不自動處理' });
        for (var k = start; k < lines.length; k++) out.push(lines[k]);
        break;
      }
      var a = autoBlock(ours, theirs, base);
      if (a) { out.push.apply(out, a.lines); autoCount++; i = j + 1; continue; }
      var idx = choices.length;
      var pick = P[String(idx)];
      if (pick === 'ours') { out.push.apply(out, ours); autoCount++; }
      else if (pick === 'theirs') { out.push.apply(out, theirs); autoCount++; }
      else if (pick === 'both') { out.push.apply(out, ours); out.push.apply(out, theirs); autoCount++; }
      else { // 等選擇：保留原本的標記
        choices.push({ index: idx, line: start + 1, kind: base ? 'both-modified-diff3' : 'both-modified', ours: ours, theirs: theirs, base: base });
        for (var q = start; q <= j; q++) out.push(lines[q]);
      }
      i = j + 1;
    }
    var unresolved = choices.length;
    var outText = out.join(eol) + (out.length && endNl ? eol : '');
    return {
      status: unresolved ? 'needs-choice' : 'resolved',
      text: outText,
      autoCount: autoCount,
      choices: choices,
      note: unresolved ? unresolved + ' 處語意衝突，請選 ours（目前的）、theirs（修補的）或 both（兩者都保留）' : (autoCount ? '自動解開 ' + autoCount + ' 處衝突' : '沒有衝突標記')
    };
  }

  // ---------- port 退路（套用 hunk）----------
  var PORT_OK = { exact: 1, fuzzy: 1, anchor: 1, 'unique-removed': 1, 'already-applied': 1 };
  function portHunks(lines, hunks) {
    var cur = (lines || []).slice(), methods = [];
    for (var h = 0; h < (hunks || []).length; h++) {
      var ops = hunks[h].ops || [];
      var before = [], removed = [], added = [], after = [], seenChange = false, lastChange = -1;
      ops.forEach(function (o, idx) { if (o.t !== ' ') { lastChange = idx; } });
      ops.forEach(function (o, idx) {
        if (o.t === ' ') { if (!seenChange) before.push(o.s); else if (idx > lastChange) after.push(o.s); else { /* 夾在中間的脈絡：併入 removed 與 added 的對照 */ removed.push(o.s); added.push(o.s); } }
        else { seenChange = true; if (o.t === '-') removed.push(o.s); else added.push(o.s); }
      });
      if (!Port) { return { ok: false, lines: null, methods: methods, failedAt: h, note: 'port_core 未載入' }; }
      var r = Port.applyPatch(cur, before, removed, added, after);
      if (!PORT_OK[r.method]) { return { ok: false, lines: null, methods: methods.concat([r.method]), failedAt: h, note: '第 ' + (h + 1) + ' 個 hunk：' + r.method }; }
      cur = r.lines; methods.push(r.method);
    }
    return { ok: true, lines: cur, methods: methods, failedAt: null, note: '' };
  }

  return {
    safeMerge: safeMerge,
    makeLineMerger: makeLineMerger,
    split: split,
    resolveConflicts: resolveConflicts,
    mergeFileTexts: mergeFileTexts,
    portHunks: portHunks
  };
});
