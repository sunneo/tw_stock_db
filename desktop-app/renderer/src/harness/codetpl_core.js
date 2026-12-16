/* Code template 化 upgrade／backport（純函式 UMD，不依賴 DOM、不碰檔案）。
 *
 * 逐段移植自 ar-app/.llama-qwen/codetpl.py（參考實作，唯讀）。函式名稱與流程對應：
 *   behavior／parse_nodes／token_nodes／parse_nodes_degraded／to_template／diff_nodes／
 *   match_patch／apply_template_patch／practice → behavior／parseNodes／tokenNodes／parseNodesDegraded／
 *   toTemplate／diffNodes／matchPatch／applyTemplatePatch／practice
 *
 * 管線：
 *   1. 節點化：每個頂層節點含行為描述與 span（patch 錨點）{id, kind, name, behavior, span, source, level}
 *   2. 行為 template：名稱是 slot，行為簽名是身分
 *   3. patch AST 化：diffNodes(舊, 新) → [{op: add|replace|delete, name, template, source, old_template?}]
 *   4. matching：名稱優先，其次行為簽名，未命中就回報 miss（不猜）
 *   5. convert＋patch back：套 rename 表，只換命中節點，其餘原樣保留（由後往前套，行號不互相干擾）
 *
 * 與參考版的差異（誠實標註）：
 *   - 參考版用 Python 的 ast 模組。瀏覽器沒有 ast，這裡的 parseNodes 預設用「頂層縮排切分」的 Python 切分器，
 *     行為描述用文字規則近似（calls／return／for-while／if）。可以用 opts.parse 注入真正的剖析器（例如 tree-sitter），
 *     注入的剖析器若丟出名為 SyntaxError 的錯誤，就會自動退到 L1／L2（與參考版同一套退化階梯）。
 *   - 節點 id 用 FNV-1a 32 位元雜湊（參考版是 sha1 前 8 碼）。id 只在名稱缺席時當 key，不影響結果。
 *   - template_id 同樣用 FNV-1a；signature 字串與參考版逐字相同（matching 用的是 signature 字串本身）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaCodeTpl = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // FNV-1a 32 位元，取 8 位十六進位（代替參考版的 sha1 前 8 碼）
  function hash8(s) {
    var h = 0x811c9dc5;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  var PY_KEYWORDS = ['def', 'class', 'if', 'elif', 'while', 'for', 'return', 'with', 'lambda', 'not', 'and', 'or', 'in', 'yield', 'assert', 'except', 'import', 'from', 'print_if_not'];

  // 節點行為描述（參考版 behavior：calls 排序去重、returns、loops、branches）
  function behavior(segment0) {
    // 參考版用 ast.walk：def／class 的標頭（名稱與參數）不是 Call，所以先拿掉標頭再數
    var segment = String(segment0).replace(/^\s*(?:async\s+def|def|class)\s+\w+\s*(?:\([^)]*\))?\s*(?:->[^:\n]*)?:/, '');
    var calls = {};
    var re = /([A-Za-z_][\w.]*)\s*\(/g, m;
    while ((m = re.exec(segment)) !== null) {
      var name = m[1].split('.').pop();
      if (PY_KEYWORDS.indexOf(name) === -1) calls[name] = true;
    }
    var callList = Object.keys(calls).sort();
    var returns = /\breturn\b/.test(segment);
    var loops = (segment.match(/\b(for|while)\b/g) || []).length;
    var branches = (segment.match(/\b(if|elif)\b/g) || []).length;
    return { calls: callList, returns: returns, loops: loops, branches: branches };
  }

  // 頂層切分（Python 縮排規則）：col-0 且非空白、非註解的行開始一個頂層節點；括號未閉合時不切。
  // 錯誤輸入（例如只剩縮排、括號不閉合到檔尾）丟 SyntaxError，讓退化階梯接手。
  function parseNodesPy(source) {
    var lines = String(source).split('\n');
    var starts = [];
    var depth = 0;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (depth === 0 && /^\S/.test(l) && !/^#/.test(l)) starts.push(i);
      depth += countBrackets(l);
      if (depth < 0) throw new SyntaxError('unmatched bracket at line ' + (i + 1));
    }
    if (depth !== 0) throw new SyntaxError('unclosed bracket at end of input');
    var nodes = [];
    for (var s = 0; s < starts.length; s++) {
      var from = starts[s];
      var to = s + 1 < starts.length ? starts[s + 1] : lines.length;
      while (to > from + 1 && /^\s*$/.test(lines[to - 1])) to--; // 去掉尾端空白行
      var seg = lines.slice(from, to).join('\n');
      var head = lines[from];
      var mm;
      var kind, name = '';
      if ((mm = /^async\s+def\s+(\w+)/.exec(head))) { kind = 'AsyncFunctionDef'; name = mm[1]; }
      else if ((mm = /^def\s+(\w+)/.exec(head))) { kind = 'FunctionDef'; name = mm[1]; }
      else if ((mm = /^class\s+(\w+)/.exec(head))) { kind = 'ClassDef'; name = mm[1]; }
      else if (/^import\s/.test(head)) kind = 'Import';
      else if (/^from\s/.test(head)) kind = 'ImportFrom';
      else kind = 'Assign'; // 參考版對非 def／class 節點的 kind 是 ast 節點類別名，這裡以首行粗分類
      var isDef = kind === 'FunctionDef' || kind === 'AsyncFunctionDef' || kind === 'ClassDef';
      // 參考版：def／class 取整段；其他節點 source 只取首行，span 仍是整段
      var source = isDef ? seg : head;
      nodes.push({
        id: hash8(source), kind: kind, name: name, behavior: behavior(seg),
        span: [from + 1, to], source: source
      });
    }
    return nodes;
  }

  function countBrackets(line) {
    // 忽略字串與註解內的括號（粗略：遇到 # 就停；單雙引號內略過）
    var d = 0, q = null;
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') break;
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
    }
    return d;
  }

  function parseNodes(source, opts) {
    var parse = (opts && opts.parse) || parseNodesPy;
    return parse(String(source));
  }

  // ---------- 不完整 patch 的退化階梯 ----------
  // L0 完整節點；L1 部分：能 parse 的區塊照常，壞掉的區塊降為 token 節點；L2 純 token 節點（永不失敗）
  var TOKEN_RE = /([A-Za-z_]\w*)|(\d+\.?\d*)|('[^']*'|"[^"]*")|(==|!=|<=|>=|->|=>|\S)|(\s+)/g;
  var TOKEN_KINDS = ['name', 'number', 'string', 'op', 'space'];

  function tokenNodes(source) {
    var nodes = [], m;
    var re = new RegExp(TOKEN_RE.source, 'g');
    var s = String(source);
    while ((m = re.exec(s)) !== null) {
      var kind = null;
      for (var g = 1; g <= 5; g++) { if (m[g] !== undefined) { kind = TOKEN_KINDS[g - 1]; break; } }
      if (kind === 'space') continue;
      var before = s.slice(0, m.index), upto = s.slice(0, m.index + m[0].length);
      nodes.push({
        id: hash8(m.index + ':' + m[0]), kind: 'token:' + kind,
        name: kind === 'name' ? m[0] : '',
        behavior: { calls: [], returns: false, loops: 0, branches: 0 },
        span: [count(before, '\n') + 1, count(upto, '\n') + 1],
        source: m[0], level: 2
      });
    }
    return nodes;
  }
  function count(s, ch) { var n = 0; for (var i = 0; i < s.length; i++) if (s[i] === ch) n++; return n; }

  function parseNodesDegraded(source, opts) {
    try {
      var nodes = parseNodes(source, opts);
      nodes.forEach(function (n) { n.level = 0; });
      return nodes;
    } catch (e) {
      if (!(e && e.name === 'SyntaxError')) throw e;
    }
    // L1：以空行切區塊；能 parse 的用節點，不能的用 token
    var out = [], offset = 0;
    String(source).split('\n\n').forEach(function (block) {
      var bn;
      try {
        bn = parseNodes(block, opts);
        bn.forEach(function (n) { n.level = 1; n.span = [n.span[0] + offset, n.span[1] + offset]; out.push(n); });
      } catch (e2) {
        if (!(e2 && e2.name === 'SyntaxError')) throw e2;
        tokenNodes(block).forEach(function (n) { n.level = 1; n.span = [n.span[0] + offset, n.span[1] + offset]; out.push(n); });
      }
      offset += count(block, '\n') + 2;
    });
    return out;
  }

  // 節點 -> 行為 template：名稱是 slot，行為簽名是身分
  function toTemplate(node) {
    var b = node.behavior;
    var signature = node.kind + '|calls=' + b.calls.join(',') + '|ret=' + (b.returns ? 'True' : 'False') + '|loop=' + b.loops + '|branch=' + b.branches;
    return { template_id: hash8(signature), kind: node.kind, signature: signature, slots: { name: node.name }, behavior: b };
  }

  function keyOf(n) { return n.name || n.id; }

  // patch AST 化：新舊節點依名稱（無名稱則依 id）對齊，產生 add／replace／delete
  function diffNodes(oldSource, newSource, opts) {
    var oldMap = {}, newMap = {}, patches = [];
    parseNodes(oldSource, opts).forEach(function (n) { oldMap[keyOf(n)] = n; });
    var newNodes = parseNodes(newSource, opts);
    newNodes.forEach(function (n) { newMap[keyOf(n)] = n; });
    newNodes.forEach(function (node) {
      var k = keyOf(node);
      if (!(k in oldMap)) patches.push({ op: 'add', name: node.name, template: toTemplate(node), source: node.source });
      else if (oldMap[k].source !== node.source) patches.push({ op: 'replace', name: node.name, template: toTemplate(node), old_template: toTemplate(oldMap[k]), source: node.source });
    });
    Object.keys(oldMap).forEach(function (k) {
      if (!(k in newMap)) patches.push({ op: 'delete', name: oldMap[k].name, template: toTemplate(oldMap[k]) });
    });
    return patches;
  }

  // matching：名稱 -> 行為簽名 -> miss（不猜）
  function matchPatch(patch, targetNodes) {
    for (var i = 0; i < targetNodes.length; i++) {
      if (patch.name && targetNodes[i].name === patch.name) return { node: targetNodes[i], method: 'name' };
    }
    var oldSig = patch.old_template && patch.old_template.signature;
    if (oldSig) {
      for (var j = 0; j < targetNodes.length; j++) {
        if (toTemplate(targetNodes[j]).signature === oldSig) return { node: targetNodes[j], method: 'behavior-signature' };
      }
    }
    return { node: null, method: 'miss' };
  }

  // convert＋patch back：只換命中節點，其餘原樣。rename 是 {舊: 新} 的字串取代表（套在 patch 的 source 上）
  function applyTemplatePatch(targetSource, patches, rename, opts) {
    var lines = String(targetSource).split('\n');
    // 參考版用 splitlines：結尾換行不產生空元素
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    var nodes = parseNodes(targetSource, opts);
    var report = [], jobs = [];
    patches.forEach(function (patch) {
      var m = matchPatch(patch, nodes);
      report.push({ patch: patch.name, op: patch.op, method: m.method });
      if (!m.node || patch.op === 'delete') {
        if (m.node && patch.op === 'delete') jobs.push({ span: m.node.span, repl: [] });
        return;
      }
      var newSource = patch.source;
      Object.keys(rename || {}).forEach(function (old) { newSource = newSource.split(old).join(rename[old]); });
      jobs.push({ span: m.node.span, repl: newSource.split('\n') });
    });
    jobs.sort(function (a, b) { return b.span[0] - a.span[0]; }); // 由後往前套
    jobs.forEach(function (j) { lines.splice(j.span[0] - 1, j.span[1] - j.span[0] + 1, ...j.repl); });
    return { text: lines.join('\n') + '\n', report: report };
  }

  // ---------- practice（參考版 OLD／NEW／TARGET_OLD_BRANCH 同樣的案例）----------
  var OLD = 'import os\n\ndef load(path):\n    f = old_api_open(path)\n    return f.read()\n\ndef main():\n    print(load(\'a.txt\'))\n';
  var NEW = 'import os\n\ndef load(path):\n    f = api_open_v2(path, mode=\'r\')\n    data = f.read()\n    f.close()\n    return data\n\ndef main():\n    print(load(\'a.txt\'))\n';
  var TARGET_OLD_BRANCH = 'import sys\n\ndef load(path):\n    f = old_api_open(path)\n    return f.read()\n\ndef helper():\n    return 42\n';

  function practice() {
    var patches = diffNodes(OLD, NEW);
    var r = applyTemplatePatch(TARGET_OLD_BRANCH, patches, { api_open_v2: 'old_api_open' });
    var ok = r.text.indexOf("old_api_open(path, mode='r')") !== -1 && r.text.indexOf('def helper') !== -1 && r.text.indexOf('import sys') !== -1;
    return { ok: ok, text: r.text, report: r.report, patches: patches.map(function (p) { return p.op + ' ' + p.name; }) };
  }

  return {
    hash8: hash8,
    behavior: behavior,
    parseNodesPy: parseNodesPy,
    parseNodes: parseNodes,
    tokenNodes: tokenNodes,
    parseNodesDegraded: parseNodesDegraded,
    toTemplate: toTemplate,
    diffNodes: diffNodes,
    matchPatch: matchPatch,
    applyTemplatePatch: applyTemplatePatch,
    practice: practice,
    OLD: OLD, NEW: NEW, TARGET_OLD_BRANCH: TARGET_OLD_BRANCH
  };
});
