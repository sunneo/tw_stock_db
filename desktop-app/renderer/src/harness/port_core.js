/* 升版／回移植（patch porting，純函式 UMD，不依賴 DOM、不碰檔案）。
 *
 * 移植自 ar-app/.llama-qwen/port.py（參考實作，唯讀）。行為與參考版逐題對應：
 *   1. 套用順序：精確 -> 模糊（忽略行首尾與行內空白差）-> 唯一被刪除行 -> 錨點（只認空白差異）。
 *   2. 已套用偵測：added 與 context 相鄰即視為已套用（idempotent）；純刪除看 context 相鄰。
 *   3. 歧義一律拒絕（ambiguous），不猜位置；失敗回傳 failed，不改動目標。
 *   4. 版本閘門：requires 的 API 最低版本不滿足（或不知道目標版本）標 gated，不硬套。
 *   5. 改名翻譯：字邊界（前後不可是字母、數字、底線，含中文）；只改程式碼，不改字串、註解、raw 字串、
 *      三引號字串、f-string 的字面文字與 format spec；f-string 的 {…} 表達式內才改名。
 *   6. 驗證：added 行必須存在，純刪除時 removed 行數必須確實減少；序列套用全有或全無（rollback）。
 *
 * 公開 API：
 *   translatePatch(lines, direction)                     -> string[]
 *   applyPatch(target, before, removed, added, after)    -> { lines, method }
 *   port(target, patch, direction, targetVersion)        -> { lines, method, verified }
 *   portSequence(target, patches, direction, targetVersion) -> { lines, methods, verified }
 *   verTuple(v) / verKey(v, n) / cmpKey(a, b)            -> 版本比較工具（與 _ver_tuple／_ver_key 對應）
 *   RENAMES                                              -> 改名表（upgrade 方向）
 *
 * 已知限制（與參考版的微小差異）：
 *   - Python 的 \w 與 str.strip 對少數控制字元判定可能不同；JS 以 \p{L}\p{N}_ 與 \s 近似。
 *     一般文字（含中文、空白、tab、CJK 字元）結果相同。
 *   - 版本號數字段以 JS number 解析（超大整數精度與 Python 任意精度不同，實務上不會碰到）。
 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaPort = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // API 改名表（upgrade 方向；backport 用反向）
  var RENAMES = { old_api_open: 'api_open_v2', legacy_init: 'init_runtime', getConfig: 'get_config' };

  // 字串字面值（單引號或雙引號，支援跳脫）；與 port.py 的 re.split 規則相同
  var STR_RE = /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/;
  var WORD_CLASS = '\\p{L}\\p{N}_';

  // ---------- 小工具 ----------
  function pyStrip(s) { return s.replace(/^\s+|\s+$/g, ''); }
  function normWs(s) { return pyStrip(s).replace(/\s+/g, ' '); }
  function identity(x) { return x; }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function eqList(a, b) {
    if (a.length !== b.length) { return false; }
    for (var k = 0; k < a.length; k++) { if (a[k] !== b[k]) { return false; } }
    return true;
  }
  function indentOf(x) { return x.length - x.replace(/^ +/, '').length; }

  // 碼點順序比較（與 Python 字串比較一致）
  function cmpStr(a, b) {
    if (a === b) { return 0; }
    var A = Array.from(a), B = Array.from(b), n = Math.min(A.length, B.length);
    for (var k = 0; k < n; k++) {
      var x = A[k].codePointAt(0), y = B[k].codePointAt(0);
      if (x !== y) { return x < y ? -1 : 1; }
    }
    return A.length === B.length ? 0 : (A.length < B.length ? -1 : 1);
  }

  // ---------- 改名翻譯 ----------
  // f-string 的 {…}：只改表達式內的呼叫；字面文字（含 {{ }}）與 format spec（:之後）不動
  function subFstring(token, subOut) {
    var quote = token.charAt(0), body = token.slice(1, -1), out = '', i = 0;
    while (i < body.length) {
      if (body.startsWith('{{', i) || body.startsWith('}}', i)) { out += body.substr(i, 2); i += 2; continue; }
      if (body.charAt(i) !== '{') { out += body.charAt(i); i += 1; continue; }
      var depth = 1, j = i + 1, q = null;
      while (j < body.length && depth) {
        var c = body.charAt(j);
        if (q) {
          if (c === '\\') { j += 1; }
          else if (c === q) { q = null; }
        } else if (c === '\'' || c === '"') { q = c; }
        else if (c === '{') { depth += 1; }
        else if (c === '}') { depth -= 1; }
        j += 1;
      }
      var expr = body.slice(i + 1, j - 1);
      var depth2 = 0, q2 = null, cut = expr.length;
      for (var k = 0; k < expr.length; k++) {
        var c2 = expr.charAt(k);
        if (q2) { if (c2 === q2) { q2 = null; } }
        else if (c2 === '\'' || c2 === '"') { q2 = c2; }
        else if ('([{'.indexOf(c2) >= 0) { depth2 += 1; }
        else if (')]}'.indexOf(c2) >= 0) { depth2 -= 1; }
        else if (c2 === ':' && !depth2 && expr.charAt(k + 1) !== '=') { cut = k; break; }
      }
      out += '{' + subOut(expr.slice(0, cut)) + expr.slice(cut) + '}';
      i = j;
    }
    return quote + out + quote;
  }

  function invert(map) {
    var out = {};
    Object.keys(map).forEach(function (k) { out[map[k]] = k; });
    return out;
  }

  // 單行改名：跳過 # 之後的註解；字串外才改名；f-string 只改 {…}
  function translateLine(line, rename, fRename) {
    var hashAt = -1, q = null;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) {
        if (c === q && line.charAt(i - 1) !== '\\') { q = null; }
      } else if (c === '\'' || c === '"') { q = c; }
      else if (c === '#') { hashAt = i; break; }
    }
    if (hashAt >= 0) { return translateLine(line.slice(0, hashAt), rename, fRename) + line.slice(hashAt); }
    var parts = line.split(STR_RE), out = [];
    for (var p = 0; p < parts.length; p++) {
      if (p % 2 === 0) { out.push(rename(parts[p])); }
      else if (/(?<![A-Za-z0-9_])[fFrRbB]*[fF][fFrRbB]*$/.test(parts[p - 1])) {
        out.push(subFstring(parts[p], function (s) { return translateLine(s, rename, fRename); }));
      } else { out.push(parts[p]); }
    }
    return out.join('');
  }

  function translatePatch(lines, direction) {
    var mapping = direction === 'upgrade' ? RENAMES : invert(RENAMES);
    var names = Object.keys(mapping);
    if (!names.length) { return lines.slice(); }
    // 字邊界：前後不可是字母、數字、底線（與 Python \b 對 Unicode 字元的判定一致，中文視為字母）
    var pattern = new RegExp('(?<![' + WORD_CLASS + '])(' + names.map(escapeRe).join('|') + ')(?![' + WORD_CLASS + '])', 'gu');
    var rename = function (s) { return s.replace(pattern, function (m, g1) { return mapping[g1]; }); };
    return lines.map(function (line) { return translateLine(line, rename, rename); });
  }

  // ---------- 縮排對齊（fuzzy 命中時） ----------
  function reindent(added, removed, targetRemoved) {
    if (!removed.length || !targetRemoved.length) { return added; }
    var delta = indentOf(targetRemoved[0]) - indentOf(removed[0]);
    if (delta === 0) { return added; }
    var out = [];
    for (var k = 0; k < added.length; k++) {
      var line = added[k];
      if (!pyStrip(line)) { out.push(line); }
      else if (delta > 0) { out.push(' '.repeat(delta) + line); }
      else { out.push(line.slice(Math.min(-delta, indentOf(line)))); }
    }
    return out;
  }

  // ---------- 定位 ----------
  // 回傳所有命中起點（seq 為空回傳空陣列；fuzzy 忽略行首尾與行內空白差）
  function findAll(target, seq, fuzzy) {
    var hits = [];
    if (!seq.length) { return hits; }
    var norm = fuzzy ? normWs : identity;
    var seqN = seq.map(norm);
    for (var i = 0; i <= target.length - seq.length; i++) {
      var ok = true;
      for (var k = 0; k < seq.length; k++) {
        if (norm(target[i + k]) !== seqN[k]) { ok = false; break; }
      }
      if (ok) { hits.push(i); }
    }
    return hits;
  }

  // 套用單一 patch 的文字區塊。回傳 { lines, method }
  // method: exact / fuzzy / anchor / unique-removed / already-applied / ambiguous / failed
  function applyPatch(target, before, removed, added, after) {
    var none = !before.length && !removed.length && !after.length;
    if (none && !added.length) { return { lines: target, method: 'already-applied' }; } // 空 patch 是 no-op
    if (none) { // 無錨點純插入：空檔位置唯一，非空檔不猜位置
      if (!target.length) { return { lines: added.slice(), method: 'exact' }; }
      if (eqList(target, added)) { return { lines: target, method: 'already-applied' }; }
      return { lines: target, method: 'ambiguous' };
    }
    var full = before.concat(removed, after);
    var passes = [[false, 'exact'], [true, 'fuzzy']];
    for (var p = 0; p < passes.length; p++) {
      var fuzzy = passes[p][0], method = passes[p][1];
      var hits = findAll(target, full, fuzzy);
      if (hits.length > 1) { return { lines: target, method: 'ambiguous' }; }
      if (hits.length === 1) {
        var start = hits[0] + before.length;
        var newAdded = fuzzy ? reindent(added, removed, target.slice(start, start + removed.length)) : added;
        return { lines: target.slice(0, start).concat(newAdded, target.slice(start + removed.length)), method: method };
      }
    }
    // 已套用過：added 與任一邊 context 相鄰（exact 或 fuzzy）即認定已套用，不重套。
    // added 單獨出現在檔內別處不算（可能是無關的相同行）。
    var has = function (seq, fz) { return findAll(target, seq, fz).length > 0; };
    var adjacent = has(before.concat(added, after), false) || has(before.concat(added, after), true) ||
      (before.length > 0 && has(before.slice(-1).concat(added), true)) ||
      (after.length > 0 && has(added.concat(after.slice(0, 1)), true)) ||
      (!before.length && !after.length && has(added, true));
    if (added.length && adjacent) { return { lines: target, method: 'already-applied' }; }
    // 純刪除已套用：context 已相鄰；別處同名行不可重套去刪
    if (!added.length && removed.length && (before.length || after.length) &&
        (has(before.concat(after), false) || has(before.concat(after), true))) {
      return { lines: target, method: 'already-applied' };
    }
    // context 漂移但 removed 區塊在檔內唯一 -> 安全定位
    if (removed.length) {
      var uh = findAll(target, removed, false);
      if (uh.length > 1) { return { lines: target, method: 'ambiguous' }; }
      if (uh.length === 1) {
        var j0 = uh[0];
        return { lines: target.slice(0, j0).concat(added, target.slice(j0 + removed.length)), method: 'unique-removed' };
      }
    }
    // 錨點：context 最後一行模糊命中後，向下 5 行內找到只差空白的 removed 區塊
    if (before.length && removed.length) {
      var ah = findAll(target, before.slice(-1), true);
      if (ah.length === 1) {
        var pos = ah[0];
        for (var jj = pos + 1; jj < Math.min(target.length, pos + 6); jj++) {
          if (jj + removed.length <= target.length) {
            var same = true;
            for (var kk = 0; kk < removed.length; kk++) {
              if (normWs(target[jj + kk]) !== normWs(removed[kk])) { same = false; break; }
            }
            if (same) {
              return { lines: target.slice(0, jj).concat(added, target.slice(jj + removed.length)), method: 'anchor' };
            }
          }
        }
      }
    }
    return { lines: target, method: 'failed' };
  }

  // ---------- 版本 ----------
  // "v2.0" / "2.0rc1" / "1:2.0" (epoch) / "2.0+build" (metadata 忽略)：每段取開頭數字；
  // prerelease < release，label 先比再比數字
  function verTuple(v) {
    var text = String(v).trim().replace(/^[vV]+/, '').split('+')[0];
    var epoch = 0;
    var ci = text.indexOf(':');
    if (ci >= 0) {
      var head = text.slice(0, ci);
      text = text.slice(ci + 1);
      epoch = /^\d+$/.test(head) ? parseInt(head, 10) : 0;
    }
    var parts = [], pre = null;
    var segs = text.replace(/-/g, '.').split('.');
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s];
      var m = /^(\d+)(.*)$/.exec(seg);
      parts.push(m ? parseInt(m[1], 10) : 0);
      var rest = m ? m[2] : seg;
      if (rest) {
        var num = /\d+/.exec(rest);
        var label = rest.replace(/\d+/g, '').replace(/^\.+|\.+$/g, '');
        pre = [label, num ? parseInt(num[0], 10) : 0];
      }
    }
    return { parts: parts, pre: pre, epoch: epoch };
  }

  // 比較鍵：(epoch, 補零到 n 位的數字段, prerelease 鍵)；無 prerelease 的 release 最大
  function verKey(v, n) {
    var t = verTuple(v);
    var padded = t.parts.slice();
    while (padded.length < n) { padded.push(0); }
    return { epoch: t.epoch, parts: padded, pre: t.pre === null ? [1, '', 0] : [0, t.pre[0], t.pre[1]] };
  }

  function cmpKey(a, b) {
    if (a.epoch !== b.epoch) { return a.epoch < b.epoch ? -1 : 1; }
    var n = Math.min(a.parts.length, b.parts.length);
    for (var k = 0; k < n; k++) {
      if (a.parts[k] !== b.parts[k]) { return a.parts[k] < b.parts[k] ? -1 : 1; }
    }
    if (a.parts.length !== b.parts.length) { return a.parts.length < b.parts.length ? -1 : 1; }
    if (a.pre[0] !== b.pre[0]) { return a.pre[0] < b.pre[0] ? -1 : 1; }
    var c = cmpStr(String(a.pre[1]), String(b.pre[1]));
    if (c !== 0) { return c; }
    if (a.pre[2] !== b.pre[2]) { return a.pre[2] < b.pre[2] ? -1 : 1; }
    return 0;
  }

  // ---------- 單一 patch ----------
  // patch: { context_before, removed, added, context_after, requires?: { api: minVersion } }
  // 回傳 { lines, method, verified }。verified 為 false 時 lines 不應被採用。
  function port(target, patch, direction, targetVersion) {
    direction = direction || 'upgrade';
    var requires = patch.requires || {};
    var reqKeys = Object.keys(requires);
    if (reqKeys.length && (targetVersion === undefined || targetVersion === null)) {
      return { lines: target, method: 'gated', verified: false }; // 不知道目標版本就不硬套
    }
    for (var r = 0; r < reqKeys.length; r++) {
      var minVer = requires[reqKeys[r]];
      var n = Math.max(verTuple(targetVersion).parts.length, verTuple(minVer).parts.length); // "2" == "2.0"，補零再比
      if (cmpKey(verKey(targetVersion, n), verKey(minVer, n)) < 0) {
        return { lines: target, method: 'gated', verified: false };
      }
    }
    var tr = {};
    ['context_before', 'removed', 'added', 'context_after'].forEach(function (k) {
      tr[k] = translatePatch(patch[k] || [], direction);
    });
    var res = applyPatch(target, tr.context_before, tr.removed, tr.added, tr.context_after);
    var lines = res.lines, method = res.method, verified;
    if (method === 'failed' || method === 'ambiguous' || method === 'gated') {
      return { lines: lines, method: method, verified: false };
    }
    if (tr.added.length) {
      verified = tr.added.every(function (a) {
        return !pyStrip(a) || lines.some(function (x) { return pyStrip(a) === pyStrip(x); });
      });
    } else if (method === 'already-applied') {
      verified = true; // context 相鄰已證明，別處同名行不否定
    } else { // 純刪除：removed 行數必須確實減少（別處同名行可留）
      var count = function (arr) {
        var m = new Map();
        arr.forEach(function (x) { var k = pyStrip(x); m.set(k, (m.get(k) || 0) + 1); });
        return m;
      };
      var before = count(target), after = count(lines), want = new Map();
      tr.removed.forEach(function (x) { if (pyStrip(x)) { var k = pyStrip(x); want.set(k, (want.get(k) || 0) + 1); } });
      verified = true;
      want.forEach(function (c, k) {
        if (!((after.get(k) || 0) <= (before.get(k) || 0) - c)) { verified = false; }
      });
    }
    return { lines: lines, method: method, verified: verified };
  }

  // ---------- 相依序列 ----------
  // 任一失敗即停並 rollback 到原始 target（全有或全無）
  function portSequence(target, patches, direction, targetVersion) {
    var lines = target.slice(), methods = [];
    for (var p = 0; p < patches.length; p++) {
      var r = port(lines, patches[p], direction, targetVersion);
      lines = r.lines;
      methods.push(r.method);
      if (!r.verified) { return { lines: target.slice(), methods: methods, verified: false }; }
    }
    return { lines: lines, methods: methods, verified: true };
  }

  return {
    RENAMES: RENAMES,
    translatePatch: translatePatch,
    applyPatch: applyPatch,
    port: port,
    portSequence: portSequence,
    verTuple: verTuple,
    verKey: verKey,
    cmpKey: cmpKey
  };
});
