// 字詞比對（lexical）選領域的實測（真實 Electron，真實索引）：不經過路由器，只看字詞比對本身選到什麼。
// 用法：見 memory「桌面版實機驗證做法」——FA_DEBUG_EVAL_FILE=<本檔絕對路徑>，獨立 --user-data-dir，換埠。
const fa = window.fa;
const R = {};
const index = fa._compactIndex({ all: true });
for (const text of ['看一下某個存取點有什麼', '接手這個專案', '看一下WebServices有什麼檔案']) {
  const sel = FaCompactIndex.select(index, text, { exclude: [] });
  R[text] = {
    confident: !!sel.confident,
    candidates: sel.candidates.slice(0, 4).map((c) => ({ name: c.name, domain: c.domain, score: c.score, hit: c.hit })),
    domainsByCue: fa._routerReplyModule().domainsByCue(text, index.domains, 2),
    domainsByRule: fa._routerReplyModule().lexicalDomains(sel.candidates, index.domains, 2),
    domainsHitAll: sel.domainsHit || null,
  };
}
R.domainKeys = Object.keys(index.domains).slice(0, 40);
return R;
