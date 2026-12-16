/* 留出閘（FaHoldout，純函式 UMD，不依賴 DOM、不碰檔案，只做計數）。
 *
 * 目的：新範式（新句型模式）不能靠「看過的題目」驗收。規則：
 *   1. 同一類別（cls）要累積「兩次乾淨留出失敗」才准新增一個範式（cleanFailures，預設 2）。
 *      乾淨留出 = 沒看過的題目（!seen）且確實失敗；同一題重複失敗只算一次（以 id 去重）。
 *   2. 每類新範式有上限（cap，預設 3）。到上限就不再新增。
 *   3. 已看過的題目標記 seen（markSeen 或 observe 的 seen 欄位）：seen 題只算回歸（regression），
 *      不算泛化證據，不會湊成乾淨失敗，也不會讓範式閘放行。
 *   4. 新增一個範式後，該類的乾淨失敗計數歸零：下一個範式要重新累積兩次乾淨失敗。
 *
 * 用法：
 *   const g = newPatternGate({ cleanFailures: 2, cap: 3 });
 *   g.observe('time', { id: 'q1', pass: false });          // 乾淨留出失敗
 *   g.observe('time', { id: 'q2', pass: false });          // 第二次，可以新增
 *   g.allowPattern('time');                                 // { ok: true, reason: 'ok' }
 *   g.addPattern('time');                                   // 記下新增，計數歸零
 *   g.markSeen('q1'); g.observe('time', { id: 'q1', pass: false }); // 只記回歸，不算泛化
 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaHoldout = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function posInt(v, name, def) {
    if (v === undefined || v === null) { return def; }
    if (typeof v !== 'number' || !isFinite(v) || v < 1 || Math.floor(v) !== v) { throw new Error('holdout ' + name + ' must be a positive integer'); }
    return v;
  }
  function newPatternGate(opts) {
    opts = opts || {};
    var need = posInt(opts.cleanFailures, 'cleanFailures', 2), cap = posInt(opts.cap, 'cap', 3);
    var classes = {}, seenIds = {};
    function cls(name) {
      var k = String(name || '*');
      if (!classes[k]) { classes[k] = { cleanFailIds: {}, cleanFailures: 0, seenRegressions: 0, seenRegressionIds: {}, added: 0 }; }
      return classes[k];
    }
    // 標記已看過的題目（之後以它做的觀察只算回歸）
    function markSeen(id) { if (id !== undefined && id !== null) { seenIds[String(id)] = true; } }
    // 記一次留出結果。cls 類別；r = { id, pass, seen? }
    //   seen 題（r.seen 或 markSeen 過）：失敗只累計 seenRegressions；通過不影響任何計數。
    //   乾淨題（沒看過）：失敗且 id 沒記過才累計 cleanFailures；通過不計入。
    function observe(name, r) {
      r = r || {}; var c = cls(name), id = String(r.id === undefined || r.id === null ? '' : r.id);
      var seen = !!r.seen || !!seenIds[id];
      if (r.pass) { return snapshot(name); }
      if (seen) {
        if (!c.seenRegressionIds[id]) { c.seenRegressionIds[id] = true; c.seenRegressions++; }
        return snapshot(name);
      }
      if (!c.cleanFailIds[id]) { c.cleanFailIds[id] = true; c.cleanFailures++; }
      return snapshot(name);
    }
    // 是否准新增一個範式：回傳 { ok, reason }
    function allowPattern(name) {
      var c = cls(name);
      if (c.added >= cap) { return { ok: false, reason: 'cap: ' + c.added + '/' + cap + ' 已達上限' }; }
      if (c.cleanFailures < need) { return { ok: false, reason: 'need: 乾淨留出失敗 ' + c.cleanFailures + '/' + need }; }
      return { ok: true, reason: 'ok' };
    }
    // 真的新增一個範式：不允許時丟錯（不靜默放行）；成功後該類乾淨失敗歸零
    function addPattern(name) {
      var a = allowPattern(name); if (!a.ok) { throw new Error('holdout gate: ' + a.reason); }
      var c = cls(name); c.added++; c.cleanFailures = 0; c.cleanFailIds = {};
      return snapshot(name);
    }
    function snapshot(name) {
      var c = cls(name); return { cls: String(name || '*'), cleanFailures: c.cleanFailures, need: need, seenRegressions: c.seenRegressions, added: c.added, cap: cap };
    }
    return { observe: observe, markSeen: markSeen, allowPattern: allowPattern, addPattern: addPattern, snapshot: snapshot };
  }
  return { newPatternGate: newPatternGate };
});
