/* 老師迴圈的卡關分類（M12／R6）：一次失敗的 harness 執行紀錄，歸到六類之一，並附證據欄位。
 * 純函式 UMD，不呼叫模型、不改任何狀態。
 *   classifyStuck(trace) → {class, evidence}
 *   class：route | intent | match | wiring | depth | leaf | unknown
 *
 * 輸入的形狀以 renderer/src/harness/harness_host.js 的 _harnessRun 實際回傳為準：
 *   { ok, error?, calls:[{i, op, tool, args, by, wired, missing:[]}], gaps:[string], derived, via, wired, total, uml?, semantic? }
 *   - decompose 失敗（沒有意圖）時 uml 不存在，calls 為空。
 *   - calls[].by：CoLU 接上的單元（'wired' 或 step.by）、接不上退回領域工具（'fallback'）。
 *   - calls[].missing：單元的必填參數沒有從意圖拿到的名單。
 *   - gaps 內含「沒有單元可以做「op」」與「op 缺少:參數」兩種字串。
 * 注意：目前的 harness 沒有 trace.depth（UML 樹深度）這個欄位，所以 depth 規則只在上游有提供
 * trace.depth = {reached, max} 時才會成立；沒有就不會判成 depth（不猜）。
 *
 * 判定順序（依管線由前往後，上游失敗先歸上游）：
 *   route   → 找不到領域（error 含「no such harness domain」）
 *   intent  → 沒有任何意圖（ok 為假、沒有 uml、沒有 error）
 *   match   → 有意圖、有 uml，但沒有單元可以做任何一步（calls 為空、gaps 含「沒有單元」）
 *   wiring  → 有步驟退回領域工具（by === 'fallback'）
 *   depth   → trace.depth.reached >= trace.depth.max（上游提供時才有）
 *   leaf    → 有步驟的必填參數填不出來（missing 非空）
 *   unknown → 以上都不成立；不猜 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaTeacherStuck = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const CLASSES = ['route', 'intent', 'match', 'wiring', 'depth', 'leaf', 'unknown'];
    const clip = (s, n) => String(s == null ? '' : s).slice(0, n || 120);

    function classifyStuck(trace) {
        if (!trace || typeof trace !== 'object') return { class: 'unknown', evidence: { reason: '沒有紀錄' } };
        const calls = Array.isArray(trace.calls) ? trace.calls : [];
        const gaps = Array.isArray(trace.gaps) ? trace.gaps : [];

        if (typeof trace.error === 'string' && /no such harness domain/.test(trace.error)) {
            return { class: 'route', evidence: { error: clip(trace.error) } };
        }
        if (trace.ok === false && trace.uml === undefined && !trace.error && calls.length === 0) {
            return { class: 'intent', evidence: { gaps: gaps.length, derived: Array.isArray(trace.derived) ? trace.derived.length : 0, via: Array.isArray(trace.via) ? trace.via.slice() : [] } };
        }
        if (trace.ok === false && typeof trace.uml === 'string' && calls.length === 0 && gaps.some((g) => /沒有單元可以做/.test(String(g)))) {
            return { class: 'match', evidence: { gaps: gaps.filter((g) => /沒有單元可以做/.test(String(g))).map((g) => clip(g)) } };
        }
        const fallback = calls.filter((c) => c && c.by === 'fallback');
        if (fallback.length) {
            return { class: 'wiring', evidence: { fallbackOps: fallback.map((c) => c.op), wired: trace.wired | 0, total: trace.total | 0 } };
        }
        if (trace.depth && Number.isFinite(trace.depth.reached) && Number.isFinite(trace.depth.max) && trace.depth.reached >= trace.depth.max) {
            return { class: 'depth', evidence: { reached: trace.depth.reached, max: trace.depth.max } };
        }
        const missing = calls.filter((c) => c && Array.isArray(c.missing) && c.missing.length);
        if (missing.length) {
            return { class: 'leaf', evidence: { ops: missing.map((c) => c.op), missing: missing.map((c) => c.missing.slice()) } };
        }
        return { class: 'unknown', evidence: { ok: trace.ok, calls: calls.length, gaps: gaps.length } };
    }

    return { classifyStuck, CLASSES };
});
