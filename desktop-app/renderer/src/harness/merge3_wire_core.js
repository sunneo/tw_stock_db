/* 三方合併接線（純函式 UMD，不碰檔案、不碰 DOM）。
 *
 * 把 merge3_core.js 的 verifyStable／isGenerated 包成三個分岔點共用的判斷：
 *   - 對現有程式套用 AI 生成的修改（coding-workspace.js 的 deploy）
 *   - 合併外部 patch（code_patch_core.js 的 hunk 衝突點，經 opts.merge3Fn 注入）
 *   - 套用 git patch 失敗時的退路（git_merge3.js，由 main.js 的 fa:git:applyPatch 呼叫）
 *
 * 只自動採用 merge3 判定安全、且 idempotent＋symmetric 都成立的結果；
 * 語意衝突保留標記（merged 文字放在 marked 欄位，只回報、不寫入）；生成檔走「重新產生」，不合併。
 *
 * 公開 API：
 *   safeMerge(path, base, ours, theirs) -> { status, text, conflicts, marked, note }
 *       status: 'merged' | 'conflict' | 'generated-regenerate'
 *       text:   merged 時為完整檔案內容（沿用 ours 的換行格式與結尾換行），否則 null
 *   makeLineMerger() -> (baseLines, ours, theirs) => { clean, lines, conflicts }
 *       給 code_patch_core 的 opts.merge3Fn 用（行陣列進、行陣列出）
 *   split(text) -> string[]   依 \n 切行並去掉每行尾端的 \r
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./merge3_core.js'));
  else root.FaMergeWire = factory(root.FaMerge3);
})(typeof self !== 'undefined' ? self : this, function (M3) {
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

  return { safeMerge: safeMerge, makeLineMerger: makeLineMerger, split: split };
});
