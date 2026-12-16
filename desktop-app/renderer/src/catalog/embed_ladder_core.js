/* 字典優先的嵌入階梯（FaEmbedLadder，UMD，純函式，不碰模型、DOM、網路、檔案）。對應 DESIGN.offline-harness-gap.md 的 R4（M7）。
 *
 * 規則（參考 ar-app DESIGN.harness.md 第 7 章）：
 *   1. 字典命中 → 直接用字典結果，嵌入呼叫數為 0。字典命中有兩種：
 *      a. 正規化後的查詢文字在詞典裡（opts.dict，鍵是 normKey 後的字串，值是單元 id）；
 *      b. BM25 已有足夠明確的結果：第一名分數 > 0，且（只有一名，或第一名分數 ≥ margin × 第二名），
 *         並且（如有提供 opts.contractOk）第一名通過型別合約。
 *   2. 未命中 → 才呼叫嵌入器（opts.embed），同一句查詢只嵌入一次（去重）。
 *   3. opts.dictFirst 預設 false：關閉時每個（去重後的）查詢都嵌入，與舊行為（呼叫端先全部嵌入）逐項相同，
 *      不做任何字典判斷。預設值不改。
 *   4. 嵌入排名只當「建議」：suggestRecord() 把建議記成一筆紀錄（含相似度、來源、門檻），written 固定為 false。
 *      本模組不寫回字典；寫回必須另有人工或確認步驟。
 *
 * 門檻（threshold，預設 0.55）與 margin（預設 1.5）都是參數，由使用者決定是否調整。
 * 真機命中率：未量（本模組只有假嵌入器的計數測試，沒有跑真 Electron 評估）。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaEmbedLadder = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const DEFAULTS = { dictFirst: false, threshold: 0.55, margin: 1.5 };

    // 查詢正規化：NFKC、小寫、底線／連字號／點換成空白、連續空白收成一個
    function normKey(q) {
        return String(q == null ? '' : q).normalize('NFKC').toLowerCase().replace(/[\s_.\-]+/g, ' ').trim();
    }

    function dictLookup(dict, key) {
        if (!dict) return undefined;
        if (dict instanceof Map) return dict.has(key) ? dict.get(key) : undefined;
        return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
    }

    // 判定一句查詢是否字典命中。hits 是 BM25 排名：[{ id, score }]，已依分數由高到低。
    // 回傳 { hit, source: 'dict' | 'bm25' | null, unitId }
    function dictDecision(query, hits, opts) {
        const o = Object.assign({}, DEFAULTS, opts || {});
        const key = normKey(query);
        const fromDict = dictLookup(o.dict, key);
        if (fromDict !== undefined) return { hit: true, source: 'dict', unitId: fromDict };
        const list = Array.isArray(hits) ? hits : [];
        if (!list.length) return { hit: false, source: null, unitId: null };
        const top = list[0];
        if (!(top.score > 0)) return { hit: false, source: null, unitId: null };
        const second = list.length > 1 ? list[1].score : 0;
        const clear = list.length === 1 || top.score >= o.margin * second;
        if (!clear) return { hit: false, source: null, unitId: null };
        if (typeof o.contractOk === 'function' && !o.contractOk(top.id)) return { hit: false, source: null, unitId: null };
        return { hit: true, source: 'bm25', unitId: top.id };
    }

    // 跑階梯。queries：查詢文字陣列；opts.bm25：查詢 → BM25 hits（Map 或物件）；opts.embed：(query) → 向量。
    // 回傳 { vecs: Map 查詢 → 向量, decisions: [...], embedCalls: 數字 }。
    // vecs 只含真的被嵌入的查詢；字典命中的查詢不在 vecs 裡（呼叫端就走既有的 BM25 路徑）。
    function runLadder(queries, opts) {
        const o = Object.assign({}, DEFAULTS, opts || {});
        const bm25 = o.bm25 || {};
        const hitsOf = (q) => (bm25 instanceof Map ? bm25.get(q) : bm25[q]) || [];
        const seen = new Set();
        const vecs = new Map();
        const decisions = [];
        let embedCalls = 0;
        for (const q of queries || []) {
            if (seen.has(q)) continue;
            seen.add(q);
            if (o.dictFirst) {
                const d = dictDecision(q, hitsOf(q), o);
                if (d.hit) { decisions.push({ query: q, source: d.source, unitId: d.unitId, embedCalls: 0 }); continue; }
            }
            if (typeof o.embed !== 'function') throw new Error('runLadder: 需要 opts.embed（嵌入器）');
            vecs.set(q, o.embed(q));
            embedCalls++;
            decisions.push({ query: q, source: 'embed', unitId: null, embedCalls: 1 });
        }
        return { vecs, decisions, embedCalls };
    }

    // 嵌入建議紀錄：rankedUnits 是 [{ id, score }]（例如 embed_core.rankDense 的輸出，score 是餘弦）。
    // 相似度沒過門檻回 null。回傳的紀錄 written 固定為 false，不寫字典。
    function suggestRecord(query, rankedUnits, opts) {
        const o = Object.assign({}, DEFAULTS, opts || {});
        const top = Array.isArray(rankedUnits) && rankedUnits.length ? rankedUnits[0] : null;
        if (!top || !(top.score >= o.threshold)) return null;
        return {
            kind: 'embed-suggestion',
            query: String(query == null ? '' : query),
            unitId: top.id,
            similarity: Math.round(top.score * 10000) / 10000,
            source: 'embed',
            threshold: o.threshold,
            written: false,
        };
    }

    // 把建議紀錄加進清單（不改原清單，回傳新陣列）。null 紀錄不加。
    function appendSuggestion(list, record) {
        const base = Array.isArray(list) ? list.slice() : [];
        if (record) base.push(record);
        return base;
    }

    return { DEFAULTS, normKey, dictDecision, runLadder, suggestRecord, appendSuggestion };
});
