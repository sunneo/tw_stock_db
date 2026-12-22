'use strict';
/*
 * host_consumer.js — 宿主端消費 trace 的決策層（純函式，無相依）。
 *
 * 輸入：guest 的 trace 位元組（__wineTrace().b64 解出，或 Uint8Array）。
 * 輸出：每幀的決定。'ring' 表示整幀已原子寫入 ring（可走快路徑）；
 *       'fallback' 表示該幀交回 guest 軟體光柵（correctness baseline），附具體原因。
 *
 * 開關：opts.enabled 預設 false。關閉時 pump() 不讀位元組、不寫 ring，
 * 行為與不接線完全相同。
 *
 * 誠實邊界：本模組尚未被 unix_host.js 呼叫（需 guest 轉發與 bundle 實測）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./trace_format.js'), require('./classifier.js'));
  else root.FaGfxHostConsumer = factory(root.FaGfxTraceFormat, root.FaGfxClassifier);
})(typeof self !== 'undefined' ? self : this, function (TF, CL) {

  var REASON = {
    DISABLED: 'disabled', PARSE: 'parse-error', OPEN: 'open-frame-not-presented',
    NO_DRAW: 'no-draw-in-frame', RING_FULL: 'ring-full', RING_TOO_BIG: 'ring-frame-too-big',
  };

  function createConsumer(opts) {
    opts = opts || {};
    var enabled = opts.enabled === true;
    var ring = opts.ring || null;
    var stats = { frames: 0, ring: 0, fallback: 0, reasons: {} };

    function note(reason) { stats.reasons[reason] = (stats.reasons[reason] || 0) + 1; }

    // 一幀的原始位元組（含每筆記錄的 8B 標頭），從第一筆記錄起到 present 結尾。
    function frameSlice(parsed, frame) {
      var first = frame.items[0].rec, last = frame.items[frame.items.length - 1].rec;
      var start = first.off - 8, end = last.off + ((last.len + 3) & ~3);
      return parsed.bytes.slice(start, end);
    }

    function classifyFrame(parsed, frame) {
      var hasDraw = false;
      for (var i = 0; i < frame.items.length; i++) {
        var it = frame.items[i];
        if (it.kind !== 'draw') continue;
        hasDraw = true;
        var d = TF.decodeDraw(parsed, it.rec);
        var r = CL.classifyDraw(d);
        if (!r.supported) return { ok: false, reason: r.reason };
      }
      if (!hasDraw) return { ok: false, reason: REASON.NO_DRAW };
      return { ok: true, reason: null };
    }

    // bytes：Uint8Array。回傳 {enabled, parseErrors, decisions:[{index, decision, reason}]}。
    function pump(bytes) {
      if (!enabled) return { enabled: false, parseErrors: [], decisions: [] };
      var parsed = TF.parse(bytes);
      // 任何解析錯誤都整包不採用（保守：不轉發可能錯位的幀）
      if (!parsed.ok) return { enabled: true, parseErrors: parsed.errors, decisions: [] };
      var frames = TF.frames(parsed), decisions = [];
      for (var f = 0; f < frames.length; f++) {
        var fr = frames[f];
        stats.frames++;
        if (fr.open) { decisions.push({ index: fr.index, decision: 'fallback', reason: REASON.OPEN }); note(REASON.OPEN); stats.fallback++; continue; }
        var c = classifyFrame(parsed, fr);
        if (!c.ok) { decisions.push({ index: fr.index, decision: 'fallback', reason: c.reason }); note(c.reason); stats.fallback++; continue; }
        if (!ring) { decisions.push({ index: fr.index, decision: 'fallback', reason: 'no-ring' }); note('no-ring'); stats.fallback++; continue; }
        var slice = frameSlice(parsed, fr);
        var res = ring.push(slice);
        if (res.ok) { decisions.push({ index: fr.index, decision: 'ring', reason: null }); stats.ring++; }
        else {
          var rr = res.reason === 'too-big' ? REASON.RING_TOO_BIG : REASON.RING_FULL;
          decisions.push({ index: fr.index, decision: 'fallback', reason: rr }); note(rr); stats.fallback++;
        }
      }
      return { enabled: true, parseErrors: parsed.errors, decisions: decisions };
    }

    return { pump: pump, stats: function () { return JSON.parse(JSON.stringify(stats)); }, enabled: enabled };
  }

  return { createConsumer: createConsumer, REASON: REASON };
});
