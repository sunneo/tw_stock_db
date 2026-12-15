/* 專屬介面的「視窗外殼」（UMD）：讓對話裡的任何一個介面（終端機、檢視器、編輯器、sqlitebrowser、知識庫…）都能
 *   ⤢ 彈出成浮動視窗（拖曳標題列移動、八個邊角把手改大小）、☐ 最大化／❐ 還原（也可以雙擊標題列）、⤓ 收回對話裡。
 * 做法：元素**留在原本的位置**，只改成 position:fixed（原位留一個佔位提示）——不搬動 DOM，所以 iframe、canvas、WebGL、終端機都不會重新載入或掉狀態。
 * 如果祖先元素讓 position:fixed 失效（transform、filter 等會變成新的定位基準），自動改成搬到 document.body（那種情況 iframe 會重新載入）。
 * 彈出的狀態（位置、大小、有沒有最大化）依 id 記在 localStorage；重新整理後介面本身會從對話紀錄回來（停在對話內），要不要再彈出由使用者決定。
 *
 *   FaWin.decorate(el, { id, title, bar, minW, minH, floating, onChange }) → ctl
 *     bar：介面自己的標題列（有的話按鈕加在裡面、拿它當拖曳把手）；沒有就在元素右上角放一排小按鈕（滑過才明顯），彈出時多一條標題列。
 *     floating：true＝一開始就彈出。
 *   ctl: { pop(), dock(), maximize(on), toggleMax(), fullscreen(on), isFullscreen(), isPopped(), isMaximized(), destroy() }（⛶ 全螢幕用瀏覽器的 Fullscreen API，Esc 離開）
 *   FaWin.registry：目前有外殼的元素（除錯與測試用）。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaWin = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // popped windows must sit above the assistant's own panel and button (z-index 999999) or the panel covers them, and below the app's dialogs
  // (1000002 and up). So they live in a small band right above Z0: front() renumbers them densely (Z0 + 1, Z0 + 2, ...) instead of counting up forever.
  var Z0 = 1000000;
  var CSS = '.fwin-tools{position:absolute;top:3px;right:6px;z-index:6;display:flex;gap:3px;opacity:.25;transition:opacity .15s}.fwin-host:hover>.fwin-tools,.fwin-tools:focus-within{opacity:.95}.fwin-tools button,.fwin-title button,.fwin-btn{background:rgba(127,127,127,.18);color:inherit;border:1px solid rgba(127,127,127,.45);border-radius:5px;padding:0 6px;cursor:pointer;font:12px/20px system-ui,"Microsoft JhengHei",sans-serif;height:22px}.fwin-tools button:hover,.fwin-title button:hover,.fwin-btn:hover{border-color:#58a6ff}'
    + '.fwin-host{position:relative}.fwin-ph{border:1px dashed rgba(127,127,127,.6);border-radius:8px;padding:14px;color:#8b949e;font:13px system-ui,"Microsoft JhengHei",sans-serif;display:flex;align-items:center;gap:10px}'
    + '.fwin-host.fwin-pop{position:fixed!important;margin:0!important;box-shadow:0 10px 44px rgba(0,0,0,.5);border-radius:10px!important;overflow:hidden;max-width:none!important;max-height:none!important;box-sizing:border-box}.fwin-host.fwin-pop.fwin-max{border-radius:0!important;box-shadow:none}'
    + '.fwin-host.fwin-pop.fwin-notitle{padding-top:26px!important}.fwin-title{position:absolute;top:0;left:0;right:0;height:26px;z-index:6;display:flex;align-items:center;gap:6px;padding:2px 6px;background:rgba(33,38,45,.96);color:#e6edf3;cursor:move;user-select:none;font:12px system-ui,"Microsoft JhengHei",sans-serif}.fwin-title b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}'
    + '.fwin-pop.fwe,.fwin-pop.fwk,.fwin-pop.fki,.fwin-pop.fdv{display:flex!important;flex-direction:column;max-width:none}.fwin-pop.fwe .main,.fwin-pop.fwk .main{flex:1;min-height:0}.fwin-pop.fwe .side,.fwin-pop.fwk .side,.fwin-pop.fwk .pv{max-height:none}.fwin-pop.fwk .pv svg{max-width:760px}.fwin-pop.fdv .sc{flex:1;height:auto!important;max-height:none!important;resize:none}.fwin-pop.fdv>*{flex:none}.fwin-pop.fdv>.sc,.fwin-pop.fdv>.pane{flex:1;min-height:0}'
    + '.fwd{display:flex;flex-direction:column;background:#0d1117;color:#e5e7eb;border:1px solid #6b7280;border-radius:8px;overflow:hidden;margin:6px 0;height:520px;max-width:100%;box-sizing:border-box}.fwd .fwd-bar{display:flex;align-items:center;gap:8px;padding:4px 8px;background:#1f2937;flex:none;user-select:none;font:13px system-ui,"Microsoft JhengHei",sans-serif}.fwd .fwd-bar .t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fwd .fwd-bar button{background:none;border:none;color:#e5e7eb;cursor:pointer;font-size:14px;padding:0 6px}.fwd iframe{flex:1;width:100%;border:0;background:#fff;min-height:0}'
    + '.fwin-host.fsb:not(.fwin-pop){position:relative!important;left:auto!important;top:auto!important;width:100%!important;height:520px!important;z-index:auto!important;margin:6px 0;max-width:100%}.fwin-host.fsb .rz{display:none}.fwin-pop.fwd,.fwin-pop.fsb{display:flex!important;flex-direction:column}'
    + '.fwin-rz{position:absolute;z-index:7}.fwin-rz.n{top:0;left:8px;right:8px;height:5px;cursor:ns-resize}.fwin-rz.s{bottom:0;left:8px;right:8px;height:5px;cursor:ns-resize}.fwin-rz.e{right:0;top:8px;bottom:8px;width:5px;cursor:ew-resize}.fwin-rz.w{left:0;top:8px;bottom:8px;width:5px;cursor:ew-resize}.fwin-rz.ne{top:0;right:0;width:10px;height:10px;cursor:nesw-resize}.fwin-rz.nw{top:0;left:0;width:10px;height:10px;cursor:nwse-resize}.fwin-rz.se{bottom:0;right:0;width:14px;height:14px;cursor:nwse-resize}.fwin-rz.sw{bottom:0;left:0;width:10px;height:10px;cursor:nesw-resize}';
  CSS += '.fwin-pop.fa-3d-card,.fa-3d-card:fullscreen{display:flex!important;flex-direction:column}.fwin-pop .fa-3d-holder,.fa-3d-card:fullscreen .fa-3d-holder{flex:1;min-height:0}.fwin-pop .fa-3d-holder>div,.fa-3d-card:fullscreen .fa-3d-holder>div{height:100%}.fwin-pop .fa-3d-holder canvas,.fa-3d-card:fullscreen .fa-3d-holder canvas{height:100%!important}';
  CSS += '.fwin-host:fullscreen{border-radius:0!important;max-width:none!important;max-height:none!important;margin:0!important}.fwin-host:fullscreen .fwin-rz{display:none}';
  var registry = [];
  // 終端機帶的疊放計數（視窗化的終端機、終端機開出的 GUI 視窗共用）：高於一般浮動視窗，低於全域對話框（2147483000）。
  // 計數接近上限時，把帶上有 data-fa-tz 標記的元素依目前高低順序重新編號，不會無限往上長到蓋過對話框。
  var TERM_Z0 = 2147482000, TERM_ZMAX = 2147482900;
  function nextTermZ(el) {
    var g = (typeof window !== 'undefined') ? window : (typeof globalThis !== 'undefined' ? globalThis : {});
    if (!g._faTermZ || g._faTermZ < TERM_Z0) g._faTermZ = TERM_Z0;
    if (g._faTermZ >= TERM_ZMAX && g.document && g.document.querySelectorAll) {
      var els = Array.prototype.slice.call(g.document.querySelectorAll('[data-fa-tz]')).filter(function (e) { return e !== el; });
      els.sort(function (a, b) { return (+a.style.zIndex || 0) - (+b.style.zIndex || 0); });
      g._faTermZ = TERM_Z0;
      els.forEach(function (e) { e.style.zIndex = String(++g._faTermZ); });
    }
    if (el && el.setAttribute) el.setAttribute('data-fa-tz', '1');
    return ++g._faTermZ;
  }
  function injectCss() { if (document.getElementById('fwin-css')) return; var s = document.createElement('style'); s.id = 'fwin-css'; s.textContent = CSS; (document.head || document.documentElement).appendChild(s); }
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var isBtn = function (t) { return /^(BUTTON|INPUT|SELECT|TEXTAREA|A|LABEL)$/.test(t.tagName); };
  function load(id) { try { return id ? JSON.parse(localStorage.getItem('fwin:' + id) || 'null') : null; } catch (e) { return null; } }
  function save(id, st) { try { if (id) localStorage.setItem('fwin:' + id, JSON.stringify(st)); } catch (e) { /* 存不了就算了 */ } }
  // 網頁版全螢幕 GUI 頁（fa-gui.js 會在 body 加 fa-gui-mode）：GUI 本身就是整個視窗，不彈出成小窗。
  // 源頭擋住（pop() 直接不動作、⤢ 按鈕收起），不靠 CSS 把彈出副本藏起來——彈出副本會被搬到 body 底下，CSS 容易漏。
  function inFaGuiPage() { return typeof document !== 'undefined' && !!document.body && document.body.classList.contains('fa-gui-mode'); }

  function decorate(el, opts) {
    opts = opts || {}; injectCss(); if (el._fwin) return el._fwin;
    var MINW = opts.minW || 480, MINH = opts.minH || 300, id = opts.id || null, bar = opts.bar || null, titleText = opts.title || '';
    var popped = false, maxed = false, ph = null, saved = null, rect = null, rects = null, mode = null, rzDir = null, sx = 0, sy = 0, reparent = false, homeParent = null, homeNext = null, titleEl = null, handles = [], cleanup = null;
    el.classList.add('fwin-host'); if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    var bMax = h('button', null, '☐'), bPop = h('button', null, '⤢'); bMax.title = '最大化（也可以雙擊標題列）'; bPop.title = '彈出成可以拖曳、改大小的視窗';
    var bFs = h('button', null, '⛶'); bFs.title = '全螢幕（Esc 離開）'; if (typeof document === 'undefined' || !document.fullscreenEnabled) bFs.style.display = 'none';
    if (inFaGuiPage()) bPop.style.display = 'none';   // 全螢幕 GUI 頁不提供彈出（見 inFaGuiPage）
    var tools = null;
    if (bar) { bar.appendChild(bMax); bar.appendChild(bPop); bar.appendChild(bFs); } else { tools = h('div', 'fwin-tools'); tools.appendChild(bMax); tools.appendChild(bPop); tools.appendChild(bFs); el.insertBefore(tools, el.firstChild); }
    function notify() { if (typeof opts.onChange === 'function') { try { opts.onChange({ popped: popped, maximized: maxed }); } catch (e) { /* */ } } }
    function front() {
      // 終端機開出來的視窗（opts.band === 'term'）跟視窗化的終端機共用同一個計數：點到誰，誰就最高（終端機一律在 2147482000 以上，不能留在 Z0 帶）
      if (opts.band === 'term') { el.style.zIndex = String(nextTermZ(el)); return; }
      var others = registry.map(function (c) { return c._el; }).filter(function (e) { return e && e !== el && e.classList && e.classList.contains('fwin-pop') && !(e.hasAttribute && e.hasAttribute('data-fa-tz')); });
      others.sort(function (a, b) { return (+a.style.zIndex || 0) - (+b.style.zIndex || 0); });
      others.push(el);   // this one last = on top
      others.forEach(function (e, i) { e.style.zIndex = String(Z0 + 1 + i); });
    }
    function persist() { if (popped && rect) save(id, { rect: rect, maxed: maxed }); }
    function apply(r) { rect = r; el.style.left = r.left + 'px'; el.style.top = r.top + 'px'; el.style.width = r.width + 'px'; el.style.height = r.height + 'px'; }
    function clamp(r) { var W = window.innerWidth, H = window.innerHeight; var w = Math.max(Math.min(MINW, W), Math.min(r.width, W)), hh = Math.max(Math.min(MINH, H), Math.min(r.height, H)); return { left: Math.max(0, Math.min(W - w, r.left)), top: Math.max(0, Math.min(H - hh, r.top)), width: w, height: hh }; }
    function setMax(on) {
      if (!popped) { if (on) pop(); else return; } if (on === maxed) return; maxed = on;
      if (on) { rects = rect; el.classList.add('fwin-max'); apply({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }); bMax.textContent = '❐'; bMax.title = '還原'; handles.forEach(function (x) { x.style.display = 'none'; }); }
      else { el.classList.remove('fwin-max'); apply(clamp(rects || rect)); bMax.textContent = '☐'; bMax.title = '最大化（也可以雙擊標題列）'; handles.forEach(function (x) { x.style.display = ''; }); }
      persist(); notify();
    }
    function pop() {
      if (inFaGuiPage()) return ctl;   // 全螢幕 GUI 頁不彈出（同上）
      if (popped) { front(); return ctl; }
      var r = el.getBoundingClientRect(), st = load(id), start = clamp(st && st.rect ? st.rect : { left: Math.max(20, r.left), top: Math.max(20, Math.min(r.top, window.innerHeight - 420)), width: Math.max(MINW, Math.min(r.width, 960)), height: Math.max(MINH, Math.min(Math.max(r.height, opts.popH || 520), window.innerHeight - 40)) });
      saved = el.getAttribute('style') || ''; ph = h('div', 'fwin-ph'); ph.style.height = Math.min(Math.max(r.height, 60), 220) + 'px'; ph.appendChild(h('span', null, '📌 ' + (titleText || '這個介面') + ' 已彈出成視窗')); var back = h('button', 'fwin-btn', '⤓ 收回'); back.onclick = function () { dock(); }; ph.appendChild(back);
      if (opts.band === 'term') ph.style.display = 'none';   // 終端機的視窗放在蓋住文字的浮層裡：佔位框只會壓住文字（收回用標題列的 ⤓）；元素仍保留，dock() 靠它找回原位
      homeParent = el.parentNode; homeNext = el.nextSibling; if (homeParent) homeParent.insertBefore(ph, el);
      el.classList.add('fwin-pop'); if (!bar) el.classList.add('fwin-notitle'); el.style.height = ''; popped = true; maxed = false; apply(start); front();
      // position:fixed 被祖先（transform／filter…）改成相對於祖先時，位置會不對：改搬到 document.body
      // 一律搬到 document.body：留在對話裡的話，後面的訊息（下載卡片、圖片）各自的疊放環境會蓋住視窗，z-index 比不過；搬到最外層才能跟其他視窗互相比高低
      reparent = true; (document.fullscreenElement || document.body).appendChild(el); apply(start);   // 全螢幕中彈出的視窗也要放進全螢幕元素裡，否則畫在全螢幕之外、看不到
      // 點到哪個視窗（或裡面的輸入框取得焦點）就把它拉到最上層
      if (!el._faFront) { el._faFront = true; el.addEventListener('mousedown', function () { if (popped) front(); }, true); el.addEventListener('focusin', function () { if (popped) front(); }); }
      if (!bar) { titleEl = h('div', 'fwin-title'); titleEl.appendChild(h('b', null, titleText || '')); titleEl.appendChild(bMax); titleEl.appendChild(bPop); titleEl.appendChild(bFs); el.insertBefore(titleEl, el.firstChild); if (tools) tools.style.display = 'none'; }
      bPop.textContent = '⤓'; bPop.title = '收回對話裡'; var dragEl = bar || titleEl; if (dragEl) { dragEl.style.cursor = 'move'; }
      ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(function (d) { var x = h('div', 'fwin-rz ' + d); x.onmousedown = function (e) { if (maxed) return; mode = 'rz'; rzDir = d; sx = e.clientX; sy = e.clientY; rects = null; el._r0 = { l: rect.left, t: rect.top, w: rect.width, h: rect.height }; front(); e.preventDefault(); e.stopPropagation(); }; el.appendChild(x); handles.push(x); });
      var down = function (e) { if (maxed || isBtn(e.target)) return; mode = 'mv'; sx = e.clientX; sy = e.clientY; el._o = { l: rect.left, t: rect.top }; front(); e.preventDefault(); };
      var dbl = function (e) { if (isBtn(e.target)) return; setMax(!maxed); };
      if (dragEl) { dragEl.addEventListener('mousedown', down); dragEl.addEventListener('dblclick', dbl); }
      var mv = function (e) {
        if (!mode) return; var dx = e.clientX - sx, dy = e.clientY - sy;
        if (mode === 'mv') { apply({ left: Math.max(0, Math.min(window.innerWidth - 120, el._o.l + dx)), top: Math.max(0, Math.min(window.innerHeight - 40, el._o.t + dy)), width: rect.width, height: rect.height }); return; }
        var o = el._r0, L = o.l, T = o.t, W = o.w, H = o.h;
        if (rzDir.indexOf('e') >= 0) W = Math.max(MINW, Math.min(window.innerWidth - L, o.w + dx));
        if (rzDir.indexOf('s') >= 0) H = Math.max(MINH, Math.min(window.innerHeight - T, o.h + dy));
        if (rzDir.indexOf('w') >= 0) { var nw = Math.max(MINW, o.w - dx); L = Math.max(0, o.l + o.w - nw); W = o.l + o.w - L; }
        if (rzDir.indexOf('n') >= 0) { var nh = Math.max(MINH, o.h - dy); T = Math.max(0, o.t + o.h - nh); H = o.t + o.h - T; }
        apply({ left: L, top: T, width: W, height: H });
      };
      var up = function () { if (mode) { mode = null; persist(); } }, rs = function () { if (!popped) return; if (maxed) apply({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }); else apply(clamp(rect)); };
      var onDown = function () { front(); }; el.addEventListener('mousedown', onDown, true);
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up); window.addEventListener('resize', rs);
      cleanup = function () { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); window.removeEventListener('resize', rs); el.removeEventListener('mousedown', onDown, true); if (dragEl) { dragEl.removeEventListener('mousedown', down); dragEl.removeEventListener('dblclick', dbl); dragEl.style.cursor = ''; } };
      if (st && st.maxed) setMax(true);
      notify(); return ctl;
    }
    function dock() {
      if (!popped) return ctl; if (cleanup) cleanup(); cleanup = null; maxed = false; popped = false;
      handles.forEach(function (x) { x.remove(); }); handles = []; if (titleEl) { bMax.remove(); bPop.remove(); bFs.remove(); titleEl.remove(); titleEl = null; if (tools) { tools.style.display = ''; tools.appendChild(bMax); tools.appendChild(bPop); tools.appendChild(bFs); } else if (bar) { bar.appendChild(bMax); bar.appendChild(bPop); bar.appendChild(bFs); } }
      el.classList.remove('fwin-pop', 'fwin-max', 'fwin-notitle'); if (saved) el.setAttribute('style', saved); else el.removeAttribute('style'); if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      if (reparent && ph && ph.parentNode) { ph.parentNode.insertBefore(el, ph); } reparent = false; if (ph) { ph.remove(); ph = null; }
      bMax.textContent = '☐'; bMax.title = '最大化（也可以雙擊標題列）'; bPop.textContent = '⤢'; bPop.title = '彈出成可以拖曳、改大小的視窗'; notify(); return ctl;
    }
    function isFs() { return document.fullscreenElement === el; }
    // 全螢幕只畫出 fullscreenElement 與其子孫：進入時把其他彈出的視窗（對話框）搬進來，才會疊在全螢幕畫面上；離開時搬回原位
    var fsMoved = [];
    function fsSync() {
      if (document.fullscreenElement === el) {
        registry.forEach(function (c) { var x = c._el; if (x && x !== el && x.classList && x.classList.contains('fwin-pop') && !el.contains(x)) { fsMoved.push({ x: x, home: x.parentNode, next: x.nextSibling }); el.appendChild(x); } });
        return;
      }
      var mv = fsMoved; fsMoved = [];
      mv.forEach(function (m) { if (m.x.parentNode !== el) return; var home = m.home && m.home.isConnected ? m.home : document.body; home.insertBefore(m.x, m.next && m.next.parentNode === home ? m.next : null); });
    }
    function setFs(on) { try { if (on === undefined) on = !isFs(); if (on && !isFs() && el.requestFullscreen) { var p = el.requestFullscreen(); if (p && p.catch) p.catch(function () { /* 沒有手勢或被擋就算了 */ }); } else if (!on && isFs()) { document.exitFullscreen(); } } catch (e) { /* 不支援全螢幕 */ } return ctl; }
    bFs.onclick = function () { setFs(); };
    bPop.onclick = function () { if (popped) dock(); else pop(); }; bMax.onclick = function () { setMax(!maxed); };
    var ctl = { front: front, pop: pop, dock: dock, maximize: function (on) { setMax(on === undefined ? !maxed : !!on); return ctl; }, toggleMax: function () { setMax(!maxed); return ctl; }, fullscreen: setFs, isFullscreen: isFs, isPopped: function () { return popped; }, isMaximized: function () { return maxed; }, setTitle: function (t) { titleText = t; if (titleEl && titleEl.firstChild) titleEl.firstChild.textContent = t; }, destroy: function () { if (popped) dock(); if (tools) tools.remove(); try { bMax.remove(); bPop.remove(); bFs.remove(); } catch (e) { /* */ } el.classList.remove('fwin-host'); delete el._fwin; var i = registry.indexOf(ctl); if (i >= 0) registry.splice(i, 1); }, el: el };
    if (!el._fsHook) { el._fsHook = true; document.addEventListener('fullscreenchange', fsSync); }
    ctl._el = el; el._fwin = ctl; registry.push(ctl); if (opts.floating) pop(); return ctl;
  }
  return { decorate: decorate, registry: registry, nextTermZ: nextTermZ };
});
