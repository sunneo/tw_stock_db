// docview_xml.js — 文件檢視器用的最小 XML 解析器（純函式，無 DOM，瀏覽器與 node 都能跑）。
// 為什麼不用 DOMParser：node 測試沒有 DOM；而且我們只需要 OOXML 的元素樹與屬性，這樣行為在兩邊一致。
// 結構：元素 = { n: 完整名稱（例如 "a:off"）, a: { 屬性 }, c: [子元素或字串] }。
// 只處理 OOXML 會用到的部分：標籤、屬性、註解、CDATA、處理指令、常用實體與數字實體。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaDocXml = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  function unescapeXml(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, function (m, e) {
      if (e.charAt(0) === '#') {
        var code = e.charAt(1) === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return Object.prototype.hasOwnProperty.call(ENT, e) ? ENT[e] : m;
    });
  }

  function parseAttrs(src) {
    var a = {}, re = /([^\s=\/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g, m;
    while ((m = re.exec(src)) !== null) a[m[1]] = unescapeXml(m[3] !== undefined ? m[3] : m[4]);
    return a;
  }

  // 解析成元素樹；回傳根元素（找不到根時回傳 null）。
  function parse(xml) {
    var s = String(xml || '');
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    var root = { n: '#root', a: {}, c: [] }, stack = [root], i = 0, len = s.length;
    while (i < len) {
      var lt = s.indexOf('<', i);
      if (lt < 0) { appendText(stack, s.slice(i)); break; }
      if (lt > i) appendText(stack, s.slice(i, lt));
      if (s.startsWith('<!--', lt)) { var ce = s.indexOf('-->', lt + 4); i = ce < 0 ? len : ce + 3; continue; }
      if (s.startsWith('<![CDATA[', lt)) { var cd = s.indexOf(']]>', lt + 9); appendText(stack, s.slice(lt + 9, cd < 0 ? len : cd)); i = cd < 0 ? len : cd + 3; continue; }
      if (s.startsWith('<?', lt) || s.startsWith('<!', lt)) { var pe = s.indexOf('>', lt); i = pe < 0 ? len : pe + 1; continue; }
      if (s.charAt(lt + 1) === '/') {
        var ge = s.indexOf('>', lt);
        if (stack.length > 1) stack.pop();
        i = ge < 0 ? len : ge + 1;
        continue;
      }
      var gt = findTagEnd(s, lt);
      if (gt < 0) { appendText(stack, s.slice(lt)); break; }
      var inner = s.slice(lt + 1, gt), selfClose = inner.charAt(inner.length - 1) === '/';
      if (selfClose) inner = inner.slice(0, -1);
      var sp = inner.search(/\s/);
      var name = sp < 0 ? inner : inner.slice(0, sp);
      var el = { n: name, a: sp < 0 ? {} : parseAttrs(inner.slice(sp)), c: [] };
      stack[stack.length - 1].c.push(el);
      if (!selfClose) stack.push(el);
      i = gt + 1;
    }
    var first = null;
    for (var k = 0; k < root.c.length; k++) if (typeof root.c[k] !== 'string') { first = root.c[k]; break; }
    return first;
  }

  // 標籤結尾的 >，略過屬性值裡的 >（屬性用引號包住）。
  function findTagEnd(s, from) {
    var q = null;
    for (var j = from + 1; j < s.length; j++) {
      var ch = s.charAt(j);
      if (q) { if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '>') return j;
    }
    return -1;
  }

  function appendText(stack, raw) {
    var t = unescapeXml(raw);
    if (!t) return;
    stack[stack.length - 1].c.push(t);
  }

  function local(n) { var i = String(n || '').indexOf(':'); return i < 0 ? String(n || '') : String(n).slice(i + 1); }

  // 子元素（依本地名稱比對，忽略命名空間前綴）。
  function kids(el, name) {
    var out = [];
    if (!el || !el.c) return out;
    for (var i = 0; i < el.c.length; i++) {
      var k = el.c[i];
      if (typeof k !== 'string' && (!name || local(k.n) === name)) out.push(k);
    }
    return out;
  }
  function kid(el, name) { return kids(el, name)[0] || null; }

  // 取屬性（先試完整名稱，再試本地名稱）。
  function attr(el, name, def) {
    if (!el || !el.a) return def;
    if (Object.prototype.hasOwnProperty.call(el.a, name)) return el.a[name];
    for (var k in el.a) if (local(k) === name) return el.a[k];
    return def;
  }
  function num(el, name, def) {
    var v = attr(el, name, undefined);
    if (v === undefined || v === '') return def;
    var f = parseFloat(v);
    return isFinite(f) ? f : def;
  }

  // 元素底下所有文字（依文件順序，不加空白）。
  function textOf(el) {
    if (!el) return '';
    if (typeof el === 'string') return el;
    var out = '';
    for (var i = 0; i < el.c.length; i++) out += textOf(el.c[i]);
    return out;
  }

  // 沿路徑找第一個元素，例如 path(el, ['p:spPr','a:xfrm'])。
  function path(el, names) {
    var cur = el;
    for (var i = 0; i < names.length && cur; i++) cur = kid(cur, names[i]);
    return cur || null;
  }

  return { parse: parse, local: local, kids: kids, kid: kid, attr: attr, num: num, textOf: textOf, path: path, unescapeXml: unescapeXml };
}));
