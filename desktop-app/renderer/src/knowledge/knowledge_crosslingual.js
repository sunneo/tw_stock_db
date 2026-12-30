/* 藏書閣跨語言查詢（純函式 UMD）：中文先查、結果太少才翻英文再查合併。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaKiCross = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  function hasZh(s) { return /[\u3400-\u9fff]/.test(String(s || '')); }
  function needsEnglish(q, hits, limit) { return hasZh(q) && (hits || []).length < Math.min(3, Math.max(1, limit || 5)); }
  function keyOf(h) { return [h.source_id || h.source || '', h.line_start || '', h.line_end || '', String(h.quote || '').slice(0, 80)].join('|'); }
  function mergeHits(zhHits, enHits, limit) {
    var seen = {}, out = [];
    (zhHits || []).forEach(function (h) { seen[keyOf(h)] = 1; out.push(h); });
    (enHits || []).forEach(function (h) { var k = keyOf(h); if (seen[k]) return; seen[k] = 1; var c = Object.assign({}, h); c.found_by = (c.found_by ? c.found_by + '＋' : '') + '英文查詢'; out.push(c); });
    return out.slice(0, Math.max(1, limit || 5));
  }
  var ASK_TITLE = '你的我查不到，要不要用英文資料查一下？';
  var ASK_DESC = '中文查詢結果太少。可以把問題翻成英文，用英文向量與關鍵字再查一次，兩邊結果合併，並註明實際用的英文查詢句。翻譯優先用線上 AI 節點；連不上時改用瀏覽器裡的 OPUS-MT，要的話會需要下載一下模型（約 118MB，只下載一次）。';
  return { hasZh: hasZh, needsEnglish: needsEnglish, mergeHits: mergeHits, ASK_TITLE: ASK_TITLE, ASK_DESC: ASK_DESC };
});
