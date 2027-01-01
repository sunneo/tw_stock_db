/* 把 codemeaning 的模組（vendor 是從 WebServices 同步來的，見 scripts/sync-code-meaning.js）收成一份，第一次用到才執行。
 *   load(sources, ext, globals) → req(名稱)      sources：{ 檔名（不含 .js）: 原始碼 }；ext：{ 檔名: 已經載入的模組 }，給本專案自己有的那幾份（程式合併、語法修復）
 * 每個模組拿到的 self 是同一個物件（只有 globals 給的東西），不是頁面的 window：這裡的 IR 是另一份比較新的版本，不可以跟 FaIrBundle 互相蓋掉。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaCodeMeaningBundle = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    function load(sources, ext, globals) {
        const done = Object.create(null), own = Object.assign({}, globals);
        return function req(p) {
            const n = String(p).replace(/^.*\//, '').replace(/\.js$/, ''); if (ext && ext[n]) return ext[n]; if (done[n]) return done[n].exports;
            if (typeof sources[n] !== 'string') throw new Error('codemeaning：沒有模組 ' + n);
            const m = done[n] = { exports: {} }; try { new Function('module', 'exports', 'require', 'self', sources[n] + '\n//# sourceURL=fa-codemeaning-' + n + '.js').call(own, m, m.exports, req, own); } catch (e) { delete done[n]; throw e; }
            return m.exports;
        };
    }
    return { load };
});
