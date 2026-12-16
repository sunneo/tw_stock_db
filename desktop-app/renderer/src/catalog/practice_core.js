/* 練習單元的核心（UMD，純函式，不碰 DOM、不呼叫模型）。
 * 練習單元格式：{id, pattern, keywords, category?, intent, inputs, outputs, skeleton, variations, tool, source}
 *   - keywords：關鍵字（子字串，不分大小寫）；至少一個命中，單元才算匹配。category 是類別詞（可為陣列），同樣算命中。
 *   - intent：只用來在同分時排序（tiebreak），防止「意圖相同但沒有關鍵字」的噪音單元被選中。
 *   - inputs／outputs：標籤陣列，用來接線（output 標籤 → input 標籤）。
 *   - skeleton：步驟文字陣列；variations：{keyword, args} 陣列（由題目關鍵字實例化）。
 *   - tool：對應到實際存在的工具名稱（來源見 source）。
 * 提供：matchPractices（關鍵字或類別命中才匹配）、wireChain（直接接線＋BFS 找鏈）、findGaps（目標標籤沒有任何單元產出＝缺口）、
 * feedback（adopt／reject 回饋，回傳新的排名分數調整）。設計見 DESIGN.offline-harness-gap.md 的 R7。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaPractice = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const VERSION = 1;
    const ADJUST_STEP = 0.5;
    const ADJUST_LIMIT = 2;

    const asArray = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
    const norm = (s) => String(s == null ? '' : s).toLowerCase();

    // 匹配：回傳 [{unit, hits, score, intentMatch, adjust}]，只含至少一個關鍵字或類別命中的單元。
    // 排序：先看命中數（hits 加上回饋調整），同分時意圖相同者在前。
    function matchPractices(text, units, opts) {
        const o = opts || {};
        const t = norm(text);
        const intent = o.intent == null ? null : String(o.intent);
        const adjust = o.adjust || {};
        const out = [];
        for (const u of asArray(units)) {
            if (!u || typeof u !== 'object') continue;
            let hits = 0;
            for (const k of asArray(u.keywords)) {
                const kk = norm(k);
                if (kk && t.indexOf(kk) >= 0) hits++;
            }
            for (const c of asArray(u.category)) {
                const cc = norm(c);
                if (cc && t.indexOf(cc) >= 0) hits++;
            }
            if (hits === 0) continue; // 意圖相同但沒有關鍵字或類別命中 → 不匹配
            const adj = typeof adjust[u.id] === 'number' ? adjust[u.id] : 0;
            out.push({
                unit: u,
                hits,
                adjust: adj,
                score: hits + adj,
                intentMatch: intent != null && u.intent === intent,
            });
        }
        out.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            if (a.intentMatch !== b.intentMatch) return a.intentMatch ? -1 : 1;
            return String(a.unit.id) < String(b.unit.id) ? -1 : String(a.unit.id) > String(b.unit.id) ? 1 : 0;
        });
        return out;
    }

    // 直接接線：a.outputs 與 b.inputs 有交集就連一條邊（a→b），標籤也記下來。
    function directEdges(units) {
        const list = asArray(units).filter((u) => u && typeof u === 'object');
        const edges = [];
        for (const a of list) {
            for (const b of list) {
                if (a === b) continue;
                const labels = asArray(a.outputs).filter((x) => asArray(b.inputs).indexOf(x) >= 0);
                if (labels.length) edges.push({ from: a.id, to: b.id, labels });
            }
        }
        return edges;
    }

    // BFS 找鏈：狀態＝目前已有的標籤集合；單元的 inputs 都在集合內才能執行，執行後加入 outputs。
    // opts.from：起始標籤（預設沒有）；opts.to：目標標籤（字串或陣列，全部都要有）。
    // 回傳 {units: [單元 id 依序], steps} 或 null（找不到）。最短鏈優先，不呼叫模型。
    function wireChain(units, opts) {
        const o = opts || {};
        const list = asArray(units).filter((u) => u && typeof u === 'object');
        const start = asArray(o.from);
        const goal = asArray(o.to);
        const edges = directEdges(list);
        if (!goal.length) return { edges, path: null };
        const key = (set) => Array.from(set).sort().join('|');
        const hasAll = (set, need) => asArray(need).every((x) => set.has(x));
        const startSet = new Set(start);
        const queue = [{ set: startSet, path: [] }];
        const seen = new Set([key(startSet)]);
        while (queue.length) {
            const cur = queue.shift();
            if (hasAll(cur.set, goal)) return { edges, path: cur.path.map((u) => u.id), steps: cur.path };
            for (const u of list) {
                if (cur.path.indexOf(u) >= 0) continue;
                if (!hasAll(cur.set, u.inputs)) continue;
                const next = new Set(cur.set);
                for (const x of asArray(u.outputs)) next.add(x);
                const k = key(next);
                if (seen.has(k)) continue;
                seen.add(k);
                queue.push({ set: next, path: cur.path.concat([u]) });
            }
        }
        return { edges, path: null };
    }

    // 缺口：目標標籤（字串或陣列）沒有任何單元的 outputs 含有它，就回報為缺口（探索方向）。不猜。
    function findGaps(goalLabel, units) {
        const list = asArray(units).filter((u) => u && typeof u === 'object');
        const produced = new Set();
        for (const u of list) for (const x of asArray(u.outputs)) produced.add(x);
        return asArray(goalLabel).filter((g) => !produced.has(g)).map((g) => ({ label: g, reason: 'no unit produces this label' }));
    }

    // 回饋：adopt → 加一步，reject → 減一步；調整值限制在 ±ADJUST_LIMIT；純函式，回傳新的分數調整（數字）。
    function feedback(unit, verdict, prevAdjust) {
        const prev = typeof prevAdjust === 'number' && isFinite(prevAdjust) ? prevAdjust : 0;
        const id = unit && unit.id;
        if (id == null) throw new TypeError('feedback: unit.id is required');
        let next;
        if (verdict === 'adopt') next = prev + ADJUST_STEP;
        else if (verdict === 'reject') next = prev - ADJUST_STEP;
        else throw new TypeError('feedback: verdict must be adopt or reject');
        return Math.max(-ADJUST_LIMIT, Math.min(ADJUST_LIMIT, next));
    }

    return { VERSION, matchPractices, wireChain, directEdges, findGaps, feedback, ADJUST_STEP, ADJUST_LIMIT };
});
