// The windows of programs: what a program asks for with the gui operations (gui.open, gui.add, gui.draw, gui.wait, gui.audio ...) as windows of the page, for the
// terminals, the projects of the shared documents and exported programs. Needs ai_chat_gui_bridge.js and ai_chat_gui_render.js; with ai_chat_window.js the windows
// can be moved and sized, with ai_chat_audio_host.js there is sound.
//   session = {}; session.guiHost = AiChatGuiHost.make(session); r = AiChatGuiHost.run(session, AiChatGuiHost.op); r.gui('gui.open', { id: 'a', title: 'A' }) -> promise ... r.finish() closes what the run opened
//   AiChatGuiHost.hooks: { abort(session, stop) -> function that takes it back, opened(session, id), changed(session, id, entry), closing(session, id, entry), from: [x, y] new windows open that much further in, where there is room }, set by the terminal
(function () {
  'use strict';
  var hooks = { abort: function () { return function () {}; }, opened: function () {}, changed: function () {}, closing: function () {} };
  var GUI_QUEUE_MAX = 50; // events of a window that wait for the program
  var GUI_HOST_MAX = 4;   // windows at a time

  // the page's one audio host (ai_chat_audio_host.js = upstream gui/audio_host.js): python's fa_audio and node's audio global share it
  function audioHostShared() {
    var H = window.AiChatAudioHost;
    if (!H) { throw new Error('the audio host is not loaded on this page'); }
    if (!H.shared) { H.shared = H.create({}); }
    return H.shared;
  }

  function guiNextEvent(session, win, ms) {
    session.guiQueues = session.guiQueues || {};
    session.guiWaiters = session.guiWaiters || {};
    var queued = session.guiQueues[win];
    if (queued && queued.length) { return Promise.resolve(queued.shift()); }
    return new Promise(function (resolve) {
      var waiters = session.guiWaiters[win] = session.guiWaiters[win] || [];
      var entry = { resolve: function (line) { if (timer) { clearTimeout(timer); } unregAbort(); resolve(line); } };
      var timer = ms > 0 ? setTimeout(function () {
        var i = waiters.indexOf(entry);
        if (i !== -1) { waiters.splice(i, 1); }
        unregAbort();
        resolve(null);
      }, ms) : null;
      // Ctrl+C: the wait ends with null (no event); the caller decides what that means (zenity stops, gui.wait returns null)
      var unregAbort = hooks.abort(session, function () {
        var i = waiters.indexOf(entry);
        if (i !== -1) { waiters.splice(i, 1); }
        if (timer) { clearTimeout(timer); }
        resolve(null);
      });
      waiters.push(entry);
    });
  }

  // Called by the window host when the user acts in a skill window (the line is an eventLine from AiChatGuiBridge): hands it to the
  // oldest waiter for that window, or queues it for the next gui wait.
  function guiDeliverEvent(session, win, line) {
    session.guiWaiters = session.guiWaiters || {};
    session.guiQueues = session.guiQueues || {};
    var waiters = session.guiWaiters[win];
    if (waiters && waiters.length) { waiters.shift().resolve(line); return; }
    var q = session.guiQueues[win] = session.guiQueues[win] || [];
    // a frame event replaces the frame still waiting: a slow program reads the newest tick, and key presses are not pushed out of the queue
    if (line.indexOf('"event":"frame"') >= 0) {
      for (var i = q.length - 1; i >= 0; i--) { if (q[i].indexOf('"event":"frame"') >= 0) { q.splice(i, 1); } }
    }
    // a pointer move replaces the moves still waiting, so a fast mouse never pushes key presses out of the queue
    if (line.indexOf('"event":"mouse"') >= 0 && line.indexOf('"kind":"move"') >= 0) {
      for (var j = q.length - 1; j >= 0; j--) { if (q[j].indexOf('"event":"mouse"') >= 0 && q[j].indexOf('"kind":"move"') >= 0) { q.splice(j, 1); } }
    }
    q.push(line);
    if (q.length > GUI_QUEUE_MAX) { q.shift(); }
  }

  // Where a GUI window opens (pure; tested by test/gui_bridge/gui_lines.test.js): in viewport pixels, cascaded from below the page's header so the windows
  // do not stack exactly, and kept on screen. h 0 = as high as its content (not resizable and no height given); a resizable window with no height is 78%
  // of the page's height, at most 820 px.
  function guiWindowPlace(index, snap, vw, vh) {
    var step = 24, base = 64;
    var w = Math.max(160, Math.min(snap.width || 480, Math.max(160, vw - 24)));
    var h = snap.height ? snap.height : (snap.resizable ? Math.min(Math.round(vh * 0.78), 820) : 0);
    var l = Math.max(0, Math.min(base + index * step, vw - 120));
    var t = Math.max(0, Math.min(base + index * step, vh - 40));
    return { l: l, t: t, w: w, h: h };
  }

  var guiAudio = null;
  function guiPlayTone(freq, ms, wave) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { return; }
      guiAudio = guiAudio || new Ctx();
      var osc = guiAudio.createOscillator(), gain = guiAudio.createGain();
      osc.type = wave; osc.frequency.value = freq;
      gain.gain.value = 0.15;
      osc.connect(gain); gain.connect(guiAudio.destination);
      osc.start(); osc.stop(guiAudio.currentTime + ms / 1000);
    } catch (e) { /* silent */ }
  }

  // A file chosen in a window's file dialog is kept as a client file of this browser; the program reads it by the returned reference (client-file/<id>)
  function guiSaveFile(file) {
    if (!window.AiChatFileSink) { return Promise.reject(new Error('file storage is not available on this page')); }
    return window.AiChatFileSink.save(file, 'client').then(function (r) { return 'client-file/' + r.id; });
  }

  // The decoded picture cache key: window / canvas / picture name (ids cannot contain a slash)
  function guiPictureKey(winId, nodeId, name) { return String(winId) + '/' + String(nodeId) + '/' + String(name); }

  // The lookup paintFrame and the window renderer use: the decoded picture of one canvas by name, or null
  function guiPicturesOf(session, winId) {
    return function (nodeId, name) { return (session.guiImages || {})[guiPictureKey(winId, nodeId, name)] || null; };
  }

  function terminalGuiHost(session) {
    var windows = {}; // window id -> {el, win (the AiChatWindow api, or null), key, maxBtn}
    var sweepTimer = null;
    function winKey(winId) { return 'gui-' + (session.id || 'page') + '-' + winId; }
    // the place and size of an open window as they are now (null when it is maximized: then the window keeps its own remembered place)
    function geometryOf(entry) {
      if (entry.win && entry.win.mode() === 'max') { return null; }
      var r = entry.el.getBoundingClientRect();
      return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    // Draws one window and puts it on the page (old: the window it replaces, a redraw keeps its z-order). place: { l, t, w, h } or null for the cascade
    function drawWindow(winId, place, index, old) {
      var G = window.AiChatGuiBridge, R = window.AiChatGuiRender;
      var snap = G.snapshot(session.guiBridge, winId);
      if (!snap || !R) { return null; }
      var entry = { el: null, win: null, key: winKey(winId), maxBtn: null };
      var el = R.renderWindow(document, snap, function (name, nodeId, value) {
        var line = G.eventLine(session.guiBridge, winId, nodeId, name, value);
        if (line) { guiDeliverEvent(session, winId, line); }
      }, function () {
        guiDeliverEvent(session, winId, JSON.stringify({ v: G.VERSION, event: 'close', id: winId, node: 'root' }));
        G.apply(session.guiBridge, { op: 'close', id: winId }); // the × button frees the window slot in the bridge state too
        hide(session, winId);
      }, { image: guiPicturesOf(session, winId), saveFile: guiSaveFile, onMaximize: function () { if (entry.win) { entry.win.toggleMax(); } } });
      entry.el = el;
      var zOld = old && old.el.style.zIndex;
      if (old) {
        if (old.win) { old.win.detach(); }
        if (old.el.parentNode) { old.el.parentNode.replaceChild(el, old.el); } else { document.body.appendChild(el); }
      } else {
        document.body.appendChild(el);
      }
      var at = place || guiWindowPlace(index, snap, window.innerWidth, window.innerHeight);
      if (!place && hooks.from) { at.l = Math.max(at.l, Math.min(at.l + hooks.from[0], window.innerWidth - at.w - 12)); at.t = Math.max(at.t, Math.min(at.t + hooks.from[1], window.innerHeight - (at.h || 200) - 12)); }
      var bar = el.querySelector('.gui-titlebar'), body = el.querySelector('.gui-body');
      entry.maxBtn = el.querySelector('.gui-maximize');
      if (window.AiChatScrollFocus) { window.AiChatScrollFocus.attach(el, { hint: false }); } // "click, then wheel": the window's own canvas takes the wheel after a click
      if (window.AiChatWindow && bar && body) {
        entry.win = window.AiChatWindow.attach(el, {
          key: entry.key, title: snap.title, bar: bar, body: body, floatOnly: true, fixedSize: !snap.resizable, noMaximize: !snap.maximizable,
          minW: 160, minH: 80, defaultSize: { l: at.l, t: at.t, w: at.w, h: at.h || Math.round(window.innerHeight * 0.6) },
          onChange: function (mode) { if (entry.maxBtn) { entry.maxBtn.textContent = mode === 'max' ? '❐' : '□'; } }
        });
        if (entry.win.buttons) { entry.win.buttons.remove(); } // AiChatWindow's own ⬈ ▢ ⤓ row: the window has its × and □ already
      } else {
        el.style.cssText += ';position:fixed;left:' + at.l + 'px;top:' + at.t + 'px;width:' + at.w + 'px;' + (at.h ? 'height:' + at.h + 'px;' : '');
      }
      // a window whose size comes from its content is as high as the content, also after a redraw
      if (!snap.height && !snap.resizable) { el.style.height = ''; }
      if (zOld) { el.style.zIndex = zOld; }
      hooks.changed(session, winId, entry);
      return entry;
    }
    function show(sess, winId) {
      var old = windows[winId];
      if (!old && Object.keys(windows).length >= GUI_HOST_MAX) { return false; }
      // an open window opened again keeps the place and size it has (dragged or first placed); a new one cascades after the others
      var entry = drawWindow(winId, old ? geometryOf(old) : null, Object.keys(windows).length, old || null);
      if (!entry) { return false; }
      windows[winId] = entry;
      if (!old) { hooks.opened(session, winId); }
      startSweep();
      return true;
    }
    // One node drawn again in place (an add under a container, a set): the rest of the window keeps its scroll positions, focus and typed text. Falls back to the
    // whole window when the node cannot be found (the root, a node the renderer has not drawn).
    function update(sess, winId, nodeId) {
      var entry = windows[winId], G = window.AiChatGuiBridge, R = window.AiChatGuiRender;
      if (!entry || !G || !R || !R.renderNode || nodeId === 'root') { return refresh(sess, winId); }
      var snap = G.snapshot(session.guiBridge, winId);
      var found = null;
      (function walk(n) { if (n.id === nodeId) { found = n; return; } (n.children || []).forEach(function (c) { if (!found) { walk(c); } }); })(snap ? snap.root : { id: '', children: [] });
      var old = entry.el.querySelector('[data-node="' + String(nodeId).replace(/"/g, '') + '"]');
      if (!found || !old || !old.parentNode) { return refresh(sess, winId); }
      var el = R.renderNode(document, found, function (name, nid, value) {
        var line = G.eventLine(session.guiBridge, winId, nid, name, value);
        if (line) { guiDeliverEvent(session, winId, line); }
      }, { image: guiPicturesOf(session, winId), resizable: !!snap.resizable, saveFile: guiSaveFile });
      old.parentNode.replaceChild(el, old);
    }
    // a set of plain props changes the one element in place (the user keeps focus, caret and scroll); false = the caller draws the node again
    function patch(sess, winId, nodeId, props) {
      var entry = windows[winId], G = window.AiChatGuiBridge, R = window.AiChatGuiRender;
      var win = G && session.guiBridge && session.guiBridge.windows[winId], node = win && win.nodes[nodeId];
      if (!entry || !R || !R.patchNode || !node) { return false; }
      var el = entry.el.querySelector('[data-node="' + String(nodeId).replace(/"/g, '') + '"]');
      try { return !!(el && R.patchNode(el, node, props)); } catch (e) { return false; }
    }
    function refresh(sess, winId) {
      var entry = windows[winId];
      if (!entry) { return; }
      var fresh = drawWindow(winId, geometryOf(entry), Object.keys(windows).length, entry);
      if (fresh) { windows[winId] = fresh; }
    }
    function hide(sess, winId) {
      var entry = windows[winId];
      if (!entry) { return; }
      hooks.closing(session, winId, entry);
      delete windows[winId];
      if (entry.win) { entry.win.detach(); }
      if (entry.el.parentNode) { entry.el.parentNode.removeChild(entry.el); }
      if (window.AiChatWindow && window.AiChatWindow.forget) { window.AiChatWindow.forget(entry.key); }
      if (!Object.keys(windows).length) { stopSweep(); }
    }
    // a terminal's windows close with the terminal: once its container has left the page, nothing is left behind on the page
    function sweep() {
      var c = session.container, d = c && c.ownerDocument; if (!c || (d && d !== document ? d.defaultView : document.body.contains(c))) { return; } // the terminal of a project is in a frame, its windows are on the page around it
      Object.keys(windows).forEach(function (id) { hide(session, id); });
    }
    function startSweep() {
      if (sweepTimer || !session.container) { return; }
      sweepTimer = setInterval(sweep, 1000);
      if (sweepTimer && sweepTimer.unref) { sweepTimer.unref(); }
    }
    function stopSweep() { if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; } }
    // A new frame for one canvas: painted in place, so the window (and the canvas's focus, for key presses) stays as it is
    function paint(sess, winId, nodeId) {
      var entry = windows[winId], win = sess.guiBridge && sess.guiBridge.windows[winId];
      var node = win && win.nodes[nodeId];
      var cv = entry && entry.el.querySelector('[data-node="' + nodeId + '"]');
      if (!cv || !node || node.kind !== 'canvas' || !window.AiChatGuiRender) { return; }
      if (node.gl) {
        // upstream's paintGl (gui_render.js): the canvas's own WebGL2 context, painted from the buffers and programs the bridge kept. A shader
        // error or a missing WebGL2 is a "glerror" event on the canvas, as upstream's host reports it (the program reads it with poll / wait).
        if (!window.AiChatGuiRender.paintGl) { return; }
        window.AiChatGuiRender.paintGl(cv, node, function (msg) {
          var line = window.AiChatGuiBridge.eventLine(sess.guiBridge, winId, nodeId, 'glerror', msg);
          if (line) { guiDeliverEvent(sess, winId, line); }
        }, null);
        return;
      }
      window.AiChatGuiRender.paintFrame(cv.getContext('2d'), node.frame || [], cv.width, cv.height, function (name) { return guiPicturesOf(sess, winId)(nodeId, name); }, !!node.transparent);
    }
    // a zero-copy frame from the window's program (gl3d's ImageBitmap, see the worker's present): drawn into the window's 2D canvas.
    // A canvas that is not 2D gets no bitmap (the frame is closed and dropped); the next frame is sent as usual.
    function presentFrame(sess, winId, nodeId, bmp) {
      var entry = windows[winId];
      var cv = entry && entry.el.querySelector('[data-node="' + nodeId + '"]');
      var ctx = cv && cv.getContext ? cv.getContext('2d') : null;
      if (!ctx) { try { bmp.close(); } catch (e) { /* */ } return false; }
      ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
      try { bmp.close(); } catch (e) { /* */ }
      return true;
    }
    return { show: show, hide: hide, refresh: refresh, update: update, paint: paint, patch: patch, presentFrame: presentFrame };
  }

  // The gui calls of one program run (`node` / `python`): guiOp is terminalGuiOp. The windows the run opens are hidden (and closed) when it
  // finishes, success or error. A window already open when the run starts (the user's own @gui lines) is left alone, even when the program
  // opens an id with that name. sounds: they end with the run too.
  function terminalGuiRun(session, guiOp, sounds) {
    var before = {}, mine = {}, owner = {};
    Object.keys((session.guiBridge && session.guiBridge.windows) || {}).forEach(function (id) { before[id] = true; });
    return {
      gui: function (op, a) {
        return guiOp(session, op, a, sounds ? owner : null).then(function (r) {
          if (op === 'gui.open' && a && !before[String(a.id)]) { mine[String(a.id)] = true; }
          return r;
        });
      },
      finish: function () {
        try { if (window.AiChatAudioHost && window.AiChatAudioHost.shared) { window.AiChatAudioHost.shared.stopOwner(owner); } } catch (e) { /* no sound yet */ }
        Object.keys(mine).forEach(function (id) {
          if (session.guiBridge) { window.AiChatGuiBridge.apply(session.guiBridge, { op: 'close', id: id }); }
          if (session.guiHost) { session.guiHost.hide(session, id); }
        });
      }
    };
  }

  // Next event line for one skill window, or null on timeout (ms 0 = no timeout). Shared by gui wait and the zenity dialogs.
  // One gui.* op on a terminal's window host (Python skill windows, and the JavaScript programs run by `node`). gui.wait resolves with the
  // window's next event (click / input / close) as an object, or null when the timeout (seconds) passes first.
  function terminalGuiOp(session, op, a, owner) {
    var G = window.AiChatGuiBridge;
    if (!session.guiHost) { return Promise.reject(new Error('the window host is not available in this terminal yet')); }
    session.guiBridge = session.guiBridge || G.createSession();
    a = a || {};
    function applied(msg) { var m = G.apply(session.guiBridge, msg); return m.ok ? Promise.resolve(null) : Promise.reject(new Error(m.error)); }
    if (op === 'gui.open') {
      return applied({ op: 'open', id: a.id, title: a.title || '', width: a.width, height: a.height, resizable: a.resizable, maximizable: a.maximizable }).then(function () {
        if (!session.guiHost.show(session, a.id)) { G.apply(session.guiBridge, { op: 'close', id: a.id }); throw new Error('too many windows open (at most ' + GUI_HOST_MAX + ')'); }
        return null;
      });
    }
    if (op === 'gui.add') {
      return applied({ op: 'add', id: a.id, parent: a.parent || 'root', node: a.node }).then(function () {
        session.guiHost.update(session, String(a.id), String(a.parent || 'root')); // only the container that got the new node is drawn again (a whole-window redraw for the root)
        return null;
      });
    }
    // gui.set / gui.remove: change a node's props (text, rows, items ...) or take a node out; the window is drawn again like after an add
    if (op === 'gui.set') {
      return applied({ op: 'set', id: a.id, node: a.node, props: a.props }).then(function () {
        // plain props (text, value, enabled, checked ...) change the one element in place (focus, caret and scroll stay); anything else draws the node again
        if (!session.guiHost.patch || !session.guiHost.patch(session, String(a.id), String(a.node), a.props)) { session.guiHost.update(session, String(a.id), String(a.node)); }
        return null;
      });
    }
    // gui.theme / gui.shortcut: window-level look and keys (the window is drawn again with them); gui.tone: a short beep played by the page
    if (op === 'gui.theme') {
      return applied({ op: 'theme', id: a.id, palette: a.palette, font: a.font, size: a.size, radius: a.radius, density: a.density }).then(function () { session.guiHost.refresh(session, String(a.id)); return null; });
    }
    if (op === 'gui.shortcut') {
      return applied({ op: 'shortcut', id: a.id, keys: a.keys, name: a.name }).then(function () { session.guiHost.refresh(session, String(a.id)); return null; });
    }
    if (op === 'gui.tone') {
      return applied({ op: 'tone', id: a.id, freq: a.freq, ms: a.ms, wave: a.wave }).then(function () { guiPlayTone(Number(a.freq), Number(a.ms), a.wave || 'sine'); return null; });
    }
    // gui.pickfile (no window needed) and gui.usertpl (My templates): both live in the page, see ai_chat_guitpl.js
    if (op === 'gui.pickfile') {
      if (!window.AiChatGuiTpl) { return Promise.reject(new Error('the template module is not loaded on this page')); }
      return window.AiChatGuiTpl.pickFile(a);
    }
    if (op === 'gui.pickmany') {   // upstream's gui.pick_files: several files, or a folder; the reply carries each file's bytes (see ai_chat_guitpl.js)
      if (!window.AiChatGuiTpl) { return Promise.reject(new Error('the template module is not loaded on this page')); }
      return window.AiChatGuiTpl.pickMany(a);
    }
    if (op === 'gui.usertpl') {
      if (!window.AiChatGuiTpl) { return Promise.reject(new Error('the template module is not loaded on this page')); }
      try { return Promise.resolve(window.AiChatGuiTpl.userOp(a)); } catch (e) { return Promise.reject(e); }
    }
    if (op === 'gui.remove') {
      return applied({ op: 'remove', id: a.id, node: a.node }).then(function () { session.guiHost.refresh(session, String(a.id)); return null; });
    }
    if (op === 'gui.wait') {
      // upstream: the timeout is the caller's; 0 = take a queued event now (no 1 s floor)
      var waitMs = Math.max(0, Number(a.timeout) || 0) * 1000;
      if (waitMs <= 0) { var q0 = (session.guiQueues || {})[a.id]; if (q0 && q0.length) { try { return Promise.resolve(JSON.parse(q0.shift())); } catch (e) { return Promise.resolve(null); } } return Promise.resolve(null); }
      return guiNextEvent(session, a.id, waitMs).then(function (line) {
        if (line === null) { return null; }
        try { return JSON.parse(line); } catch (e) { return null; }
      });
    }
    // gui.audio: the sound layer (fa_audio.py, node's audio): the page's audio host plays it through Web Audio
    if (op === 'gui.audio') { return Promise.resolve().then(function () { return audioHostShared().handle(a, owner || null); }); }
    // gui.poll: the next queued event now, or null (never waits; pygame's event.get calls it in its loop)
    if (op === 'gui.poll') {
      var queued = (session.guiQueues || {})[a.id] || [];
      if (!queued.length) { return Promise.resolve(null); }
      try { return Promise.resolve(JSON.parse(queued.shift())); } catch (e) { return Promise.resolve(null); }
    }
    // gui.draw: one frame of a canvas (the ops are checked by the bridge, then painted in place)
    if (op === 'gui.draw') {
      return applied({ op: 'draw', id: a.id, node: a.node, ops: a.ops }).then(function () {
        if (session.guiHost) { session.guiHost.paint(session, String(a.id), String(a.node)); }
        return null;
      });
    }
    // gui.glbuf / gui.glprog / gui.glframe (upstream protocol, gui.py Window.glbuf / glprog / glframe): named buffers and programs are kept
    // on the canvas by the bridge; glframe paints it in place. A frame the page cannot draw (no WebGL2, a GL error) fails the call.
    if (op === 'gui.glbuf' || op === 'gui.glprog' || op === 'gui.glframe') {
      var glMsg = op === 'gui.glbuf' ? { op: 'glbuf', id: a.id, node: a.node, name: a.name, type: a.type, data: a.data }
        : op === 'gui.glprog' ? { op: 'glprog', id: a.id, node: a.node, name: a.name, vs: a.vs, fs: a.fs }
        : { op: 'glframe', id: a.id, node: a.node, cmds: a.cmds };
      return applied(glMsg).then(function () {
        if (op === 'gui.glbuf' || op === 'gui.glprog') { return null; }
        // a shader error or a missing WebGL2 comes back as a "glerror" event on the canvas (the program reads it with poll / wait), not as a failed call
        if (session.guiHost) { session.guiHost.paint(session, String(a.id), String(a.node)); }
        return null;
      });
    }
    // gui.image: a picture of a canvas. The bridge checks the data URL, the page decodes it (a broken picture is removed again and the
    // call fails), and the answer is the picture's size {w, h}. The decoded Image is kept for the frames that draw it by name.
    if (op === 'gui.image') {
      var key = guiPictureKey(a.id, a.node, a.name);
      return applied({ op: 'image', id: a.id, node: a.node, name: a.name, data: a.data }).then(function () {
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () {
            session.guiImages = session.guiImages || {};
            session.guiImages[key] = img;
            if (session.guiHost) { session.guiHost.paint(session, String(a.id), String(a.node)); }
            resolve({ w: img.naturalWidth, h: img.naturalHeight });
          };
          img.onerror = function () {
            G.apply(session.guiBridge, { op: 'image', id: a.id, node: a.node, name: a.name, data: null });
            reject(new Error('the picture "' + a.name + '" cannot be decoded (PNG, JPEG, GIF or WebP expected)'));
          };
          img.src = a.data;
        });
      });
    }
    if (op === 'gui.close') {
      G.apply(session.guiBridge, { op: 'close', id: a.id });
      session.guiHost.hide(session, a.id);
      Object.keys(session.guiImages || {}).forEach(function (k) { if (k.indexOf(String(a.id) + '/') === 0) { delete session.guiImages[k]; } });
      return Promise.resolve(null);
    }
    return Promise.reject(new Error('unknown gui operation ' + op));
  }

  window.AiChatGuiHost = { MAX: GUI_HOST_MAX, make: terminalGuiHost, op: terminalGuiOp, run: terminalGuiRun, next: guiNextEvent, deliver: guiDeliverEvent, place: guiWindowPlace, audio: audioHostShared, hooks: hooks };
})();
