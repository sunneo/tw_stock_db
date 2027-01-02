// AiChatWindow: ONE way for every dedicated viewer (keeplookup, sqlite browser, AIDoc / design / HTML viewers, terminal, presentation player) to be
//   docked   in the conversation, where it lives as a message (the normal place, also after a page refresh),
//   window   a floating popup: movable by its title bar, resizable from every edge and corner, brought to front when clicked,
//   max      maximized over the whole page,
// and to go back ("回到對話") from either of the last two. The viewer element is NEVER moved in the DOM -- floating is `position: fixed` on the same element, with a placeholder left in the conversation --
// so an iframe does not reload and a terminal / canvas keeps its state. The mode and the window geometry are remembered per viewer key while the page is loaded (memory only): after a page refresh no window is open, and each one is back as its bubble in the conversation (restore below), opened by a click.
//
//   var w = AiChatWindow.attach(el, { key, title, bar?, body?, initial?, defaultMode?, onChange?, minW?, minH?, defaultSize?, floatOnly?, fixedSize?, noMaximize? })
//     floatOnly: always a floating window (no docking); fixedSize: no edge handles; noMaximize: no maximizing (not even by double-click)
//   w.mode()  w.popOut()  w.maximize()  w.restore()  w.dock()  w.toggleMax()  w.front()  w.detach()
//   el receives class ai-win-docked | ai-win-float | ai-win-max, fires a bubbling "aiwin" CustomEvent { mode } on every change, and a "resize" on window.
(function (root) {
  'use strict';
  function KT(zh) { var L = root && root.AiChatKLText; return L ? L.t(zh) : zh; }

  var Z0 = 2000, zTop = Z0, MIN_W = 360, MIN_H = 240;
  // The window state (mode, place, size) is kept in MEMORY only: it is remembered while this page is loaded, and a page refresh starts with no window open.
  // After a refresh a window is back only as its bubble in the conversation (restore below), and opens again when the user clicks it.
  var MEM = {};
  function read() { return MEM; }
  function write(key, patch) { MEM[key] = Object.assign(MEM[key] || {}, patch); }
  function css() {
    if (root.document.getElementById('ai-win-css')) { return; }
    var s = root.document.createElement('style'); s.id = 'ai-win-css';
    s.textContent = '' +
      '.ai-win-float,.ai-win-max{position:fixed!important;display:flex!important;flex-direction:column;box-sizing:border-box;background:var(--ai-win-bg,#fff);color:var(--ai-win-fg,inherit);border:1px solid #7a7a7a;border-radius:8px;box-shadow:0 12px 44px rgba(0,0,0,.4);overflow:hidden;margin:0!important;max-width:none!important}' +
      '.ai-win-max{left:0!important;top:0!important;width:100vw!important;height:100vh!important;border-radius:0}' +
      '.ai-win-float>.ai-win-body,.ai-win-max>.ai-win-body{flex:1 1 auto!important;min-height:0!important;height:auto!important;max-height:none!important}' +
      '.ai-win-float .ai-win-bar,.ai-win-max .ai-win-bar{cursor:grab}.ai-win-max .ai-win-bar{cursor:default}' +
      '.ai-win-btns{display:inline-flex;gap:.15em;margin-left:auto;flex:0 0 auto}.ai-win-btn{border:0;background:transparent;font-size:1.05em;cursor:pointer;padding:.1em .4em;border-radius:4px;color:inherit}.ai-win-btn:hover{background:rgba(120,120,120,.25)}' +
      '.ai-win-bubble{border:1px dashed #aab;border-radius:8px;padding:.4em .6em;margin:.4em 0;background:rgba(120,140,200,.06)}.ai-win-bubble-head{display:flex;align-items:center;gap:.5em;flex-wrap:wrap}.ai-win-bubble-open{border:1px solid #aab;border-radius:6px;padding:.1em .6em}.ai-win-bubble-open:disabled{opacity:.6;cursor:default}.ai-win-inline{margin:.4em 0;border-left:3px solid #8aa;padding-left:.5em}.ai-win-inline-head{font-size:.9em;color:#667;margin-bottom:.2em}.ai-win-inline-preview{white-space:pre-wrap;font-size:.85em;margin:.2em 0}.ai-win-inline-img{display:block;max-width:100%;max-height:240px;border-radius:4px}.ai-win-bubble-img{display:block;max-width:100%;max-height:160px;margin:.3em 0;border-radius:4px}.ai-win-bubble-preview{margin:.3em 0 0;padding:.3em .5em;max-height:7.5em;overflow:hidden;white-space:pre-wrap;font-size:.85em;background:rgba(0,0,0,.05);border-radius:4px;font-family:ui-monospace,monospace}' +
      '.ai-win-ph{border:2px dashed #aab;border-radius:6px;display:flex;align-items:center;justify-content:center;gap:.6em;color:#667;font-size:.9em;margin:.4em 0;min-height:56px}' +
      '.ai-win-rs{position:absolute;z-index:3}.ai-win-max .ai-win-rs,.ai-win-docked .ai-win-rs{display:none}' +
      '.ai-win-rs-n{top:-3px;left:10px;right:10px;height:8px;cursor:ns-resize}.ai-win-rs-s{bottom:-3px;left:10px;right:10px;height:8px;cursor:ns-resize}.ai-win-rs-e{right:-3px;top:10px;bottom:10px;width:8px;cursor:ew-resize}.ai-win-rs-w{left:-3px;top:10px;bottom:10px;width:8px;cursor:ew-resize}' +
      '.ai-win-rs-ne{top:-3px;right:-3px;width:14px;height:14px;cursor:nesw-resize}.ai-win-rs-nw{top:-3px;left:-3px;width:14px;height:14px;cursor:nwse-resize}.ai-win-rs-se{bottom:-3px;right:-3px;width:14px;height:14px;cursor:nwse-resize}.ai-win-rs-sw{bottom:-3px;left:-3px;width:14px;height:14px;cursor:nesw-resize}' +
      'body.ai-win-dragging{user-select:none;cursor:grabbing}body.ai-win-dragging iframe{pointer-events:none}' +
      '@media (prefers-color-scheme: dark){.ai-win-float,.ai-win-max{--ai-win-bg:#1e2127;--ai-win-fg:#e6e6e6}.ai-win-ph{color:#99a}}';
    root.document.head.appendChild(s);
  }
  function el(tag, cls, text) { var e = root.document.createElement(tag); if (cls) { e.className = cls; } if (text != null) { e.textContent = text; } return e; }

  function attach(node, opts) {
    opts = opts || {};
    css();
    if (node._aiWin) { return node._aiWin; }
    var key = opts.key || ('win-' + Math.random().toString(36).slice(2)), minW = opts.minW || MIN_W, minH = opts.minH || MIN_H, saved = read()[key] || {};
    var bar = opts.bar || null, body = opts.body || null, mode = 'docked', ph = null, orig = null, handles = [];
    if (!bar) { bar = el('div', 'ai-win-bar'); bar.style.cssText = 'display:flex;align-items:center;gap:.5em;padding:.3em .6em;border-bottom:1px solid #ccc;background:rgba(120,140,200,.10)'; bar.appendChild(el('strong', '', opts.title || '')); node.insertBefore(bar, node.firstChild); }
    bar.classList.add('ai-win-bar');
    if (!body) { body = Array.prototype.filter.call(node.children, function (c) { return c !== bar && !c.classList.contains('ai-win-rs'); }).pop() || null; }
    if (body) { body.classList.add('ai-win-body'); }
    node.classList.add('ai-win-docked');

    var btns = el('span', 'ai-win-btns'), bPop = el('button', 'ai-win-btn', '⬈'), bMax = el('button', 'ai-win-btn', '▢'), bDock = el('button', 'ai-win-btn', '⤓');
    [bPop, bMax, bDock].forEach(function (b) { b.type = 'button'; });
    bPop.title = KT('彈出成視窗'); bPop.setAttribute('data-win', 'pop'); bMax.setAttribute('data-win', 'max'); bDock.setAttribute('data-win', 'dock'); bDock.title = KT('回到對話');
    btns.appendChild(bPop); btns.appendChild(bMax); btns.appendChild(bDock);
    // the buttons always end up at the far right of the title bar: use the bar's slot if it has one, else add a right-pushed slot as its last child
    var slot = bar.querySelector('.ai-win-btns-slot');
    if (!slot) { slot = el('span', 'ai-win-btns-slot'); slot.style.cssText = 'margin-left:auto;display:inline-flex;flex-shrink:0;gap:.4em;align-items:center'; bar.appendChild(slot); }
    slot.appendChild(btns);

    function vw() { return root.innerWidth; } function vh() { return root.innerHeight; }
    function geo() { var r = node.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }
    function setGeo(l, t, w, h) {
      w = Math.max(minW, Math.min(w, vw())); h = Math.max(minH, Math.min(h, vh()));
      l = Math.max(-w + 120, Math.min(l, vw() - 120)); t = Math.max(0, Math.min(t, vh() - 40));
      node.style.left = l + 'px'; node.style.top = t + 'px'; node.style.width = w + 'px'; node.style.height = h + 'px';
    }
    function front() { node.style.zIndex = String(++zTop); }
    function emit() {
      node.classList.toggle('ai-win-docked', mode === 'docked'); node.classList.toggle('ai-win-float', mode === 'window'); node.classList.toggle('ai-win-max', mode === 'max');
      bPop.style.display = mode === 'docked' ? '' : 'none'; bDock.style.display = (mode === 'docked' || opts.floatOnly) ? 'none' : ''; bMax.textContent = mode === 'max' ? '❐' : '▢'; bMax.title = mode === 'max' ? KT('還原視窗') : KT('最大化');
      node.dispatchEvent(new root.CustomEvent('aiwin', { bubbles: true, detail: { mode: mode, key: key } }));
      try { root.dispatchEvent(new root.Event('resize')); } catch (e) { /* old browser */ }
      if (opts.onChange) { try { opts.onChange(mode); } catch (e) { /* viewer's problem */ } }
    }
    function keepOriginal() { if (!orig) { orig = {}; ['left', 'top', 'width', 'height', 'zIndex'].forEach(function (p) { orig[p] = node.style[p]; }); } }
    function makePlaceholder() {
      if (ph || opts.floatOnly) { return; }
      keepOriginal();
      ph = el('div', 'ai-win-ph'); ph.style.height = Math.max(56, Math.min(node.offsetHeight || 0, 160)) + 'px';
      var back = el('button', 'ai-win-btn', KT('⤓ 回到對話')); back.type = 'button'; back.setAttribute('data-win', 'ph-dock'); back.addEventListener('click', dock);
      ph.appendChild(el('span', '', (opts.title || '') + KT(' — 已彈出為視窗'))); ph.appendChild(back);
      node.parentNode.insertBefore(ph, node);
    }
    function addHandles() {
      if (handles.length || opts.fixedSize) { return; }   // fixedSize: no edge handles (a window whose size is fixed by its content)
      ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(function (d) {
        var hd = el('div', 'ai-win-rs ai-win-rs-' + d); hd.setAttribute('data-dir', d);
        hd.addEventListener('pointerdown', function (e) {
          if (mode !== 'window') { return; }
          var g = geo(), sx = e.clientX, sy = e.clientY;
          drag(e, function (m) {
            var dx = m.clientX - sx, dy = m.clientY - sy, l = g.l, t = g.t, w = g.w, h = g.h;
            if (d.indexOf('e') !== -1) { w = g.w + dx; } if (d.indexOf('s') !== -1) { h = g.h + dy; }
            if (d.indexOf('w') !== -1) { w = g.w - dx; l = g.l + dx; if (w < minW) { l = g.l + g.w - minW; } }
            if (d.indexOf('n') !== -1) { h = g.h - dy; t = g.t + dy; if (h < minH) { t = g.t + g.h - minH; } }
            setGeo(l, t, w, h);
          }, function () { write(key, { geo: geo() }); emitResizeOnly(); });
        });
        node.appendChild(hd); handles.push(hd);
      });
    }
    function emitResizeOnly() { try { root.dispatchEvent(new root.Event('resize')); } catch (e) { /* old browser */ } }
    function removeHandles() { handles.forEach(function (x) { x.remove(); }); handles = []; }
    function drag(start, onMove, onEnd) {
      start.preventDefault();
      var mv = function (e) { onMove(e); }, up = function (e) { root.document.removeEventListener('pointermove', mv); root.document.removeEventListener('pointerup', up); root.document.body.classList.remove('ai-win-dragging'); if (onEnd) { onEnd(e); } };
      root.document.body.classList.add('ai-win-dragging'); root.document.addEventListener('pointermove', mv); root.document.addEventListener('pointerup', up);
    }

    function popOut(g0) {
      if (mode === 'window') { front(); return; }
      var wasDocked = mode === 'docked'; if (wasDocked) { makePlaceholder(); }
      var g = g0 || saved.geo || opts.defaultSize || {}, w = g.w || Math.round(vw() * 0.7), h = g.h || Math.round(vh() * 0.75);
      mode = 'window'; emitClasses(); setGeo(g.l != null ? g.l : Math.round((vw() - w) / 2), g.t != null ? g.t : Math.round((vh() - h) / 2), w, h); addHandles(); front();
      write(key, { mode: 'window' }); emit();
    }
    function emitClasses() { node.classList.toggle('ai-win-docked', mode === 'docked'); node.classList.toggle('ai-win-float', mode === 'window'); node.classList.toggle('ai-win-max', mode === 'max'); }
    function maximize() {
      if (mode === 'max' || opts.noMaximize) { return; }
      if (mode === 'docked') { makePlaceholder(); }
      // the place and size of a floating window as they are now: restore goes back there, not to the default place
      var g0 = mode === 'window' ? geo() : null;
      var cameFrom = mode; mode = 'max'; emitClasses(); removeHandles(); front();
      var rec = { mode: 'max', from: (cameFrom === 'window' || opts.floatOnly) ? 'window' : 'docked' };
      if (g0) { rec.geo = g0; }
      write(key, rec); emit();
    }
    function restore() { if (mode !== 'max') { return; } var from = read()[key] && read()[key].from; if (from === 'window') { mode = 'window'; emitClasses(); var g = read()[key].geo || saved.geo || {}; setGeo(g.l != null ? g.l : 60, g.t != null ? g.t : 40, g.w || Math.round(vw() * 0.7), g.h || Math.round(vh() * 0.75)); addHandles(); front(); write(key, { mode: 'window' }); emit(); } else { dock(); } }
    function dock() {
      if (mode === 'docked') { return; }
      if (opts.floatOnly) { if (mode === 'max') { restore(); } return; }
      mode = 'docked'; emitClasses(); removeHandles();
      ['left', 'top', 'width', 'height', 'zIndex'].forEach(function (p) { node.style[p] = orig ? orig[p] : ''; }); orig = null;     // the viewer's own inline size comes back as it was
      if (ph) { ph.remove(); ph = null; }
      write(key, { mode: 'docked' }); emit();
    }
    function toggleMax() { if (mode === 'max') { restore(); } else { maximize(); } }

    bPop.addEventListener('click', function () { popOut(); }); bMax.addEventListener('click', toggleMax); bDock.addEventListener('click', dock);
    bar.addEventListener('dblclick', function (e) { if (!e.target.closest('button') && mode !== 'docked') { toggleMax(); } });
    bar.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button') || e.target.closest('input,select,textarea,a') || mode !== 'window') { return; }
      // dragging moves the window with a transform (composited, no layout or paint of the page per pointer move); the geometry is read once
      // here, moves are coalesced to one update per animation frame, and left/top/width/height are written once on pointerup
      var g = geo(), sx = e.clientX, sy = e.clientY, dx = 0, dy = 0, frame = null;
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* not supported: the document listeners still get the moves */ }
      node.style.willChange = 'transform'; node.style.contain = 'layout paint';
      drag(e, function (m) {
        dx = m.clientX - sx; dy = m.clientY - sy;
        if (frame === null) {
          frame = root.requestAnimationFrame(function () { frame = null; node.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)'; });
        }
      }, function () {
        if (frame !== null) { root.cancelAnimationFrame(frame); frame = null; }
        node.style.transform = ''; node.style.willChange = ''; node.style.contain = '';
        setGeo(g.l + dx, g.t + dy, g.w, g.h);
        write(key, { geo: geo() });
      });
    });
    node.addEventListener('pointerdown', function () { if (mode !== 'docked') { front(); } }, true);
    function onWinResize() { if (mode === 'window') { var g = geo(); setGeo(g.l, g.t, g.w, g.h); } }
    root.addEventListener('resize', onWinResize);

    var api = { mode: function () { return mode; }, popOut: popOut, maximize: maximize, restore: restore, dock: dock, toggleMax: toggleMax, front: front, geometry: geo, key: key, bar: bar, buttons: btns,
      detach: function () { root.removeEventListener('resize', onWinResize); removeHandles(); if (ph) { ph.remove(); } btns.remove(); node.classList.remove('ai-win-docked', 'ai-win-float', 'ai-win-max'); delete node._aiWin; } };
    node._aiWin = api;
    emit();
    // restore the last state of this viewer (after a page refresh it is back where it was: in the conversation, floating, or maximized)
    var want = opts.floatOnly ? (saved.mode === 'max' ? 'max' : 'window') : (opts.initial || saved.mode || opts.defaultMode);   // initial: always; defaultMode: only when nothing is remembered for this viewer yet
    if (want === 'max') { if (opts.floatOnly && mode === 'docked') { popOut(); } saved.from = opts.floatOnly ? 'window' : (saved.from || 'docked'); maximize(); } else if (want === 'window') { popOut(); }
    return api;
  }

  // ---- the conversation side: a viewer opened by a command lives in a MESSAGE of the conversation. The chat page (ai_chat.js) installs how a message is made and how an exchange is recorded on the server;
  // a viewer calls  AiChatWindow.host()  for its container and  AiChatWindow.record(kind, id, title, userText)  so that after a refresh  AiChatWindow.restore(kind, rootEl, build)  puts it back.
  var hostFn = null, recordFn = null;
  function host() { var c = hostFn ? hostFn() : null; if (!c) { c = root.document.createElement('div'); c.className = 'ai-win-standalone-host'; root.document.body.appendChild(c); } return c; }
  function record(kind, id, title, userText) { return recordFn ? recordFn(kind, id, title, userText) : Promise.resolve(null); }
  // scan the rendered message for the saved links <kind>/<id>. NOTHING opens by itself on a page load: every link becomes a bubble in the
  // conversation (its title, the kind, and an "open" button). The user's click calls build(host, id) and the live viewer appears inside that bubble
  // (the editor then loads its saved project; if that is gone, build's error is shown in the bubble).
  // previews: the inline summary a bubble shows, read from the current content when the conversation is restored. previewOf(kind, id) -> Promise<string|null>
  var previews = {};
  function setPreview(kind, fn) { previews[kind] = fn; }
  function previewOf(kind, id) {
    try { return Promise.resolve(previews[kind] ? previews[kind](id) : null).then(function (t) { return t && typeof t === 'object' ? t : (t ? String(t) : null); }, function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }
  // the first lines of a text document (the text editor's own serialization of the saved spec)
  function firstLines(text, n) { return String(text || '').split(/\r?\n/).filter(function (l) { return l.trim() !== ''; }).slice(0, n).join('\n'); }
  // a terminal's screen text, kept in localStorage per terminal id by ai_chat_terminal.js (saveSnapshot): its last lines
  function lastLines(text, n) { var L = String(text || '').replace(/\s+$/, '').split(/\r?\n/); return L.slice(Math.max(0, L.length - n)).join('\n'); }
  // the editor core loads lazily (ai_chat_edit_text.js ensureCore), so the preview loads it first
  // a Python GUI window: its title, the command that opened it and its last frame (kept by ai_chat_terminal.js; the program itself is gone after a refresh)
  setPreview('gui', function (id) {
    var info = {}; try { info = JSON.parse(root.localStorage.getItem('redmine_ai_chat_gui_snap_' + id) || '{}') || {}; } catch (e) { info = {}; }
    var zh = /^zh/i.test(root.document.documentElement.lang || '');
    var lines = [(info.title || 'Python window'), zh ? '程式已經不在了' : 'the program is gone'];
    if (info.cmd) { lines.push('python ' + info.cmd); }
    return { text: lines.join('\n'), img: info.img || null };
  });
  function textPreview(kind) { return function (id) { var core = root.AiChatEditText && root.AiChatEditText.ensureCore ? root.AiChatEditText.ensureCore() : Promise.resolve(); return core.then(function () { return root.TwEditStore.loadProject(kind, id); }).then(function (p) { return p && p.spec ? firstLines(root.TwEditText.serialize(p.spec), 3) : null; }); }; }
  setPreview('edit-text', textPreview('edit-text'));
  setPreview('edit-markdown', textPreview('edit-markdown'));
  // the first stored image of a saved spec (TwEditStore.putImage refs look like img<base36>): a small JPEG data URL, or null
  function firstImageRef(spec) {
    var found = null, n = 0;
    (function walk(v, d) { if (found || d > 8 || n++ > 2000) { return; } if (typeof v === 'string') { if (/^img[a-z0-9]{8,}$/.test(v)) { found = v; } return; } if (v && typeof v === 'object') { Object.keys(v).forEach(function (k) { walk(v[k], d + 1); }); } })(spec, 0);
    return found;
  }
  function thumbOf(blob) {
    return new Promise(function (resolve) {
      try {
        var url = URL.createObjectURL(blob), im = new Image();
        im.onload = function () { try { var sc = Math.min(1, 240 / im.naturalWidth), c = root.document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * sc)); c.height = Math.max(1, Math.round(im.naturalHeight * sc)); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.75)); } catch (e) { resolve(null); } };
        im.onerror = function () { URL.revokeObjectURL(url); resolve(null); };
        im.src = url;
      } catch (e) { resolve(null); }
    });
  }
  // every other editor kind: its title and the first short text values of the saved project (a generic summary; not a thumbnail)
  function textValues(spec) {
    var out = [], seen = 0;
    (function walk(v, depth) {
      if (out.length >= 3 || depth > 6 || seen++ > 400) { return; }
      if (typeof v === 'string') { if (v.length && v.length <= 160 && !/^data:|^[A-Za-z0-9+\/=]{60,}$/.test(v)) { out.push(v); } return; }
      if (v && typeof v === 'object') { Object.keys(v).forEach(function (k) { if (out.length < 3) { walk(v[k], depth + 1); } }); }
    })(spec, 0);
    return out;
  }
  function genericPreview(kind) { return function (id) { var core = root.AiChatEditText && root.AiChatEditText.ensureCore ? root.AiChatEditText.ensureCore() : Promise.resolve(); return core.then(function () { return root.TwEditStore.loadProject(kind, id); }).then(function (p) {
    if (!p || !p.spec) { return null; }
    var title = p.spec.title ? String(p.spec.title) : '';
    var lines = textValues(p.spec).filter(function (x) { return x !== title; });
    var text = [title].concat(lines.slice(0, 2)).filter(Boolean).join('\n');
    var ref = firstImageRef(p.spec);
    if (!ref) { return text || null; }
    return root.TwEditStore.getImage(ref).then(thumbOf).then(function (img) { return img ? { text: text, img: img } : (text || null); }, function () { return text || null; });
  }); }; }
  ['edit-csv', 'edit-xlsx', 'edit-docx', 'edit-svg', 'edit-picture', 'edit-video', 'edit-3d', 'edit-web', 'edit-media-presentation'].forEach(function (k) { setPreview(k, genericPreview(k)); });
  setPreview('terminal', function (id) { try { var t = root.localStorage.getItem('redmine_ai_chat_terminal_snapshot_' + id); return t ? lastLines(t, 4) : null; } catch (e) { return null; } });

  // The conversation's saved viewers (kind/id links) come back INLINE: each one is built right away into its place in the message, at normal size,
  // visible without a click. Nothing is ever a floating window here: the viewer is built docked (no defaultMode for a restored viewer).
  // build(host, id) makes the viewer; if it throws, the last known preview of the kind is shown instead.
  function restore(kind, rootEl, build) {
    css();
    var links = [].slice.call(rootEl.querySelectorAll('a[href^="' + kind + '/"]')).filter(function (a) { return /^[A-Za-z0-9_-]{1,64}$/.test(a.getAttribute('href').slice(kind.length + 1)); });
    links.forEach(function (a) {
      var id = a.getAttribute('href').slice(kind.length + 1), title = a.textContent || kind, d = root.document;
      var box = d.createElement('div'); box.className = 'ai-win-inline'; box.setAttribute('data-win-kind', kind);
      var head = d.createElement('div'); head.className = 'ai-win-inline-head';
      head.appendChild(el('strong', '', title)); head.appendChild(el('small', '', ' · ' + kind));
      box.appendChild(head);
      var h = el('div', 'ai-win-restored-host'); box.appendChild(h);
      a.parentNode.replaceChild(box, a);
      try { build(h, id); } catch (e) {
        h.textContent = '';
        previewOf(kind, id).then(function (t) {
          var txt = t && typeof t === 'object' ? (t.text || '') : (t || '');
          var pv = el('pre', 'ai-win-inline-preview', txt || (title + ' — ' + (e && e.message || e))); h.appendChild(pv);
          if (t && typeof t === 'object' && t.img) { var im = el('img', 'ai-win-inline-img'); im.src = t.img; im.alt = ''; h.insertBefore(im, pv); }
        });
      }
    });
  }

  root.AiChatWindow = { host: host, record: record, restore: restore, setPreview: setPreview, setHost: function (f) { hostFn = f; }, setRecorder: function (f) { recordFn = f; }, attach: attach, zTop: function () { return zTop; }, forget: function (key) { delete MEM[key]; } };
})(typeof window !== 'undefined' ? window : globalThis);
