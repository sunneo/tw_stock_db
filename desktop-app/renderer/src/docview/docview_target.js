// docview_target.js — /view 的對象解析與類型分派（純函式，無 DOM、無 I/O，node 與瀏覽器都能跑）。
// 規則沿用 /edit-file（floating-assistant.js 的 _editFileSlash）：
//   1. 這次指令帶的附件（📎、拖進來、貼上）→ 全部用上（最多 5 個）。
//   2. 沒有附件但有檔名（/view 檔名）→ 用快取裡同名或 id 相同的檔案；同名多筆就問使用者。
//   3. 都沒有 → 最近一次回應裡的檔案卡片（最後一則使用者訊息之後的助理卡片）；卡片有好幾張就問使用者。
//   4. 都沒有 → 快取裡最近一個「可以檢視」的檔案（按最近使用排序，跳過不能檢視的格式）。
//   5. 還是沒有 → 沒有對象（回傳 source:'none'，由呼叫端顯示用法）。
// 類型分派（viewerKind）：docx → /view-docx；pptx → /view-pptx；pdf → 既有 pdf 檢視器；
// 資料類（xlsx、csv、tsv、json、yaml、toml）→ 既有資料檢視器；其他 → kind:null（不能檢視，呼叫端說明）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaDocTarget = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_ATTACH = 5;
  var DATA_RE = /\.(xlsx|csv|tsv|json|jsonc|ya?ml|toml)$/i;
  var IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
  // 純文字與程式碼（唯讀顯示成等寬文字）。刻意不含 html／htm：不能在檢視器裡執行網頁。
  var TEXT_RE = /\.(txt|log|ini|cfg|conf|env|properties|xml|js|mjs|cjs|ts|jsx|tsx|py|java|kt|c|h|cc|cpp|hpp|cs|go|rs|rb|php|sh|bash|ps1|bat|cmd|sql|css|scss|vue|svelte|r|swift|lua|pl|gradle|diff|patch)$/i;

  // 檔名 → 檢視器種類：docx／pptx／pdf（文件）、data（表格與結構化資料）、svg、image（點陣圖）、md、txt（純文字與程式碼）；其他 null
  function viewerKind(name) {
    var n = String(name || '');
    if (/\.docx$/i.test(n)) return 'docx';
    if (/\.pptx$/i.test(n)) return 'pptx';
    if (/\.pdf$/i.test(n)) return 'pdf';
    if (DATA_RE.test(n)) return 'data';
    if (/\.svg$/i.test(n)) return 'svg';
    if (IMAGE_RE.test(n)) return 'image';
    if (/\.(md|markdown)$/i.test(n)) return 'md';
    if (TEXT_RE.test(n)) return 'txt';
    return null;
  }
  // 各類型的檢視器說明（指令說明與「不能檢視」訊息共用）
  var KIND_LABEL = 'docx、pptx、pdf、xlsx、csv、tsv、json、yaml、toml、svg、png、jpg、gif、webp、bmp、md、txt（含常見程式碼檔）';
  var ACCEPT = '.docx,.pptx,.pdf,.xlsx,.csv,.tsv,.json,.yaml,.yml,.toml,.svg,.png,.jpg,.jpeg,.gif,.webp,.bmp,.md,.markdown,.txt,.log,.ini,.xml,.js,.ts,.py,.java,.c,.cpp,.cs,.go,.rs,.rb,.php,.sh,.ps1,.sql,.css';

  function sortRecent(recs) {
    return recs.slice().sort(function (a, b) {
      return (b.createdAt || b.lastAccessedAt || 0) - (a.createdAt || a.lastAccessedAt || 0);
    });
  }

  function uniqById(list) {
    var seen = {}, out = [];
    list.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = true; out.push(x); } });
    return out;
  }

  // 回應裡的檔案卡片：從最後一則使用者訊息之後往前收集（卡片順序保留原本的先後）。
  function responseCards(messages) {
    var msgs = Array.isArray(messages) ? messages : [], cards = [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      if (!m) continue;
      if (m.role === 'user') break;
      if (m._downloadFile && m._downloadFile.id) cards.unshift({ id: m._downloadFile.id, name: m._downloadFile.filename });
    }
    return uniqById(cards.map(function (c) { return { id: c.id, name: c.name }; }));
  }

  // 主要函式。
  // input: { attachments: [{id, filename}], nameArg: '檔名' 或 '', messages: [...], cacheRecs: [{id, filename, createdAt?, lastAccessedAt?}] }
  // 回傳: { source: 'attachment'|'name'|'response'|'recent'|'none', candidates: [{id, name, kind}], ask: boolean, reason: '說明' }
  function resolveViewTarget(input) {
    var inp = input || {};
    var atts = (inp.attachments || []).filter(function (a) { return a && a.id; });
    var recs = (inp.cacheRecs || []).filter(function (r) { return r && r.filename; });
    var nameArg = String(inp.nameArg || '').trim().replace(/^["「]|["」]$/g, '');
    function cand(list) {
      return list.map(function (x) { return { id: x.id, name: x.name || x.filename, kind: viewerKind(x.name || x.filename) }; });
    }

    // 1. 這次帶的附件
    if (atts.length) {
      return { source: 'attachment', candidates: cand(atts.slice(0, MAX_ATTACH).map(function (a) { return { id: a.id, name: a.filename }; })), ask: false, reason: '使用這次指令帶的附件' };
    }

    // 2. 檔名
    if (nameArg) {
      var low = nameArg.toLowerCase();
      var hit = recs.filter(function (r) { return r.id === nameArg || String(r.filename).toLowerCase() === low; });
      if (!hit.length) hit = recs.filter(function (r) { return String(r.filename).toLowerCase().indexOf(low) >= 0; });
      hit = sortRecent(hit);
      if (hit.length) {
        var nc = cand(hit.map(function (r) { return { id: r.id, name: r.filename }; }));
        return { source: 'name', candidates: nc.slice(0, MAX_ATTACH), ask: hit.length > 1, reason: '依檔名「' + nameArg + '」找到 ' + hit.length + ' 個' };
      }
      return { source: 'none', candidates: [], ask: false, reason: '沒有叫「' + nameArg + '」的檔案' };
    }

    // 3. 最近回應裡的檔案卡片
    var cards = responseCards(inp.messages);
    if (cards.length) {
      var cc = cand(cards);
      return { source: 'response', candidates: cc, ask: cc.length > 1, reason: '最近一次回應的檔案卡片' + (cc.length > 1 ? '（有 ' + cc.length + ' 張）' : '') };
    }

    // 4. 快取裡最近一個可以檢視的檔案
    var recent = sortRecent(recs).filter(function (r) { return viewerKind(r.filename); });
    if (recent.length) {
      return { source: 'recent', candidates: cand([{ id: recent[0].id, name: recent[0].filename }]), ask: false, reason: '最近一個可以檢視的檔案' };
    }

    // 5. 沒有對象
    return { source: 'none', candidates: [], ask: false, reason: '沒有可以檢視的檔案' };
  }

  return { viewerKind: viewerKind, responseCards: responseCards, resolveViewTarget: resolveViewTarget, MAX_ATTACH: MAX_ATTACH, KIND_LABEL: KIND_LABEL, ACCEPT: ACCEPT };
}));
