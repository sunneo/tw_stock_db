/* 語言正規化層（FaHarnessNorm，純函式 UMD，不依賴 DOM）。
 *
 * 目的：同一題型的不同說法，翻成統一目標（canonical form），再交給既有的分解器（FaHarness）。
 * 步驟：全形數字與冒號轉半形 → 同義詞改成標準詞（長變體優先，單次掃描、不連鎖替換）
 *      → 依標點切子句 → 剝除填充與禮貌詞 → 子句以「，」接回成 text。
 * 鐵律：標準詞必須是分類器（領域 frames）已認得的詞；正規化只換說法，不換觸發詞。
 * 表的格式見 normalize.json：{ synonyms: [{ from: [...], to, source }], fillers: [...] }；表可由呼叫者傳入，沒傳就只做切子句。
 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaHarnessNorm = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // 子句切割只看標點；「然後／接著」之類由分解器自己處理
    const CLAUSE_SPLIT = /[，,。；;！!？?\n]+/;

    function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

    // 全形數字、全形冒號、全形空白 → 半形
    function toHalf(s) {
        return String(s).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
            .replace(/：/g, ':').replace(/　/g, ' ');
    }

    // 把表攤平成 { from, to } 並依 from 長度由長到短排序（長變體優先）
    function buildPairs(table) {
        const pairs = [];
        ((table && table.synonyms) || []).forEach(function (e) {
            if (!e || !e.to) { return; }
            ([]).concat(e.from || []).forEach(function (f) {
                if (f && String(f) !== String(e.to)) { pairs.push({ from: String(f), to: String(e.to) }); }
            });
        });
        pairs.sort(function (a, b) { return b.from.length - a.from.length; });
        return pairs;
    }

    // 回傳 { text, clauses, applied }：text 是正規化後的整句（子句以「，」接回），clauses 是子句陣列，applied 是實際替換過的 [{from,to}]
    function normalizeProblem(text, table) {
        const pairs = buildPairs(table);
        const fillers = (((table && table.fillers) || []).filter(Boolean)).map(String).sort(function (a, b) { return b.length - a.length; });
        const map = {};
        pairs.forEach(function (p) { if (!(p.from in map)) { map[p.from] = p.to; } });
        const applied = [];
        const src = toHalf(text == null ? '' : text);
        // 單次掃描：替換後的標準詞不會再被當成變體替換
        const replaced = pairs.length
            ? src.replace(new RegExp(pairs.map(function (p) { return esc(p.from); }).join('|'), 'g'), function (m) { applied.push({ from: m, to: map[m] }); return map[m]; })
            : src;
        const clauses = replaced.split(CLAUSE_SPLIT).map(function (c) {
            fillers.forEach(function (f) { c = c.split(f).join(''); });
            return c.replace(/\s+/g, ' ').trim();
        }).filter(Boolean);
        return { text: clauses.join('，'), clauses: clauses, applied: applied };
    }

    return { normalizeProblem: normalizeProblem, toHalf: toHalf };
});
