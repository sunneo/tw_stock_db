'use strict';
// Wine 獨立優化層的登錄表（介面見 desktop-app/docs/DESIGN.wine-opt-layer.md）：管有哪些模式、開不開、命中與退回的帳。
// 辨識、前提檢查與替換實作留在各掛點；本檔不依賴翻譯器、轉接層或任何遊戲。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WineOptRegistry = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KINDS = { compute: 'op.', draw: 'draw.' }, SITES = ['entry', 'loop', 'hostcall'];

  // spec＝WINE_OPT 的值：逗號分隔，由左到右套用；-id／+id、all、結尾 * 比前綴
  function parseSpec(spec) {
    return String(spec || '').split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => (s[0] === '-' ? { on: false, pat: s.slice(1) } : { on: true, pat: s[0] === '+' ? s.slice(1) : s }));
  }
  const matches = (pat, id) => pat === 'all' || pat === id || (pat.endsWith('*') && id.startsWith(pat.slice(0, -1)));

  function createRegistry(spec) {
    const rules = parseSpec(spec), map = new Map();
    const reg = {
      frameNo: 0,
      register(e) {
        for (const k of ['id', 'kind', 'site', 'example']) if (!e || !e[k]) throw new Error('優化項目缺 ' + k);
        if (!KINDS[e.kind]) throw new Error(e.id + '：kind 要是 compute 或 draw');
        if (!e.id.startsWith(KINDS[e.kind])) throw new Error(e.id + '：' + e.kind + ' 的 id 要以 ' + KINDS[e.kind] + ' 開頭');
        if (!SITES.includes(e.site)) throw new Error(e.id + '：site 要是 ' + SITES.join('／'));
        if (map.has(e.id)) throw new Error('優化項目重複：' + e.id);
        let on = e.defaultOn !== false;
        for (const r of rules) if (matches(r.pat, e.id)) on = r.on;
        map.set(e.id, { id: e.id, kind: e.kind, site: e.site, example: e.example, kernel: e.kernel || null, on, hits: 0, units: 0, ms: 0, fallbacks: {} });
        return reg;
      },
      // 沒登錄過的 id 一律當關閉：打錯字不會悄悄走加速路徑
      enabled(id) { const x = map.get(id); return !!x && x.on; },
      hit(id, units, ms) { const x = map.get(id); if (x) { x.hits++; x.units += units || 0; x.ms += ms || 0; } },
      fallback(id, reason) { const x = map.get(id); if (x) x.fallbacks[reason] = (x.fallbacks[reason] || 0) + 1; },
      // 會改變產生碼的項目（loop）目前的開關，併入翻譯快取鍵
      loopKey() { let k = ''; for (const x of map.values()) if (x.site === 'loop') k += (x.on ? '+' : '-') + x.id; return k; },
      frame() { return ++reg.frameNo; },
      report() { return [...map.values()].map((x) => ({ id: x.id, kind: x.kind, site: x.site, on: x.on, hits: x.hits, units: x.units, ms: x.ms, fallbacks: Object.assign({}, x.fallbacks) })); },
    };
    return reg;
  }
  // 呼叫 .ll 替換核心前檢查整段客體範圍（核心沒有逐次存取的頁面保護）。回 null＝可做，否則回退回原因。
  // cpu：{ cacheBase, pageProt, prot }（x86_subset.js 的欄位）。write 時另外拒絕可執行頁：裡面可能是翻譯過的程式碼。
  function rangeCheck(cpu, addr, bytes, write) {
    const a = addr >>> 0, n = bytes >>> 0;
    if (!n) return null;
    if (a < 4096 || a + n > cpu.cacheBase - 3) return 'bounds';
    if (cpu.pageProt) {
      const need = write ? 2 : 1;
      for (let p = a >>> 12, last = (a + n - 1) >>> 12; p <= last; p++) {
        const f = cpu.prot[p];
        if ((f & need) !== need) return 'prot';
        if (write && (f & 4)) return 'code';
      }
    }
    return null;
  }
  return { createRegistry, parseSpec, rangeCheck };
});
