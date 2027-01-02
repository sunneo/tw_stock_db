// WASM sandbox terminal (busybox ash, compiled to wasm32-wasi via the
// vendored `wasi-sh` package) -- a faithful port of ref-ai/floating-
// assistant.js's "/run-terminal" feature. The user's own words: "這是要做
// 在ai chat裡面，提供虛擬終端機" (build this into AI Chat, a virtual
// terminal) and "我希望要完全一致" (I want it completely identical [to the
// reference]) -- so the actual shell dispatch/session/cd logic here mirrors
// the reference's own _runTerminalCommand/_terminalCd/etc. as closely as
// this plugin's own architecture allows.
//
// PHASE 1 of a multi-phase port (see redmine_ai_chat/TODO.md's "虛擬終端機
// 子系統" section for the reference's own full DESIGN.md this was built
// from, and exactly what's deferred to later phases): the core engine +
// terminal_create/list/run/get_text. Deliberately NOT yet ported:
// terminal_cp_to/cp_from, File Access Point /mnt integration,
// ask-floating-ai-assistant, Python/Pyodide (SANDBOX_COMMAND_REGISTRY),
// sync, the file-transfer GUI, PPTX/PDF export, and the full Advance
// Settings "Terminal" tab (sensible hardcoded defaults are used instead).
//
// Real, deliberate architecture differences from the reference (confirmed
// with the user before porting):
// - Every WASM/JS asset (wasi-sh's src/*.mjs + dist/busybox.wasm, xterm.js
//   + xterm.css) is a VENDORED plugin asset (assets/javascripts/vendor/),
//   served same-origin by Redmine itself -- never a CDN. This plugin runs
//   on internal/enterprise Redmine instances that often can't reach a
//   public CDN at all, and the user explicitly asked for this ("套件包要
//   直接放到plugins assets上讓使用者可以透過redmine動態下載"). This means
//   NONE of the reference's own dual-CDN-backup/Blob-URL-nosniff-workaround
//   complexity is needed here at all -- a plain fetch()/import() always
//   works.
// - The AI-tool bridge is this plugin's own established pending_browser_action
//   suspend/resume mechanism (see PdfTools/MediaTools/TtsTools's own class
//   comments) instead of the reference's direct synchronous tool-callback
//   shape -- terminal_tools.rb emits a pending action, ai_chat.js's
//   renderPendingAction dispatches into the *ForAI functions below.
// - A terminal widget created via the AI tool (terminal_create) is
//   immediately mounted as its own permanent message in the chat (not
//   deferred until the model's eventual reply text renders) so later
//   terminal_run/terminal_get_text calls in the SAME turn can find it --
//   the model is instructed (see chat_turn.rb's system prompt) to also
//   embed a "[🖥️ Terminal "NAME"](terminal/ID)" link in its own reply,
//   which is what makes the terminal reachable again after a page reload
//   (mountAll below recognizes that link and, if no live session with that
//   id exists yet, mounts a fresh one).
// - Session screen-snapshot persistence (so a reload shows the last
//   screen's text, per the reference's own "no real process restore
//   needed" design) uses per-browser localStorage keyed by terminal id --
//   entirely client-side, never round-tripped to the server at all (the
//   user's own framing: "因為這裡面不涉及server, redmine操作").
(function ($) {
  'use strict';

  // ============================================================
  // Constants -- ported verbatim from TERMINAL_BUSYBOX_APPLETS/
  // TERMINAL_SHELL_BUILTINS/TERMINAL_PROGRAM_BUNDLES (ref-ai/floating-
  // assistant.js ~4620-4662). SANDBOX_COMMAND_REGISTRY's python/jq/xq are
  // deliberately NOT ported yet (Pyodide bridge is a later phase) --
  // asking for "python" here just gets busybox's own honest "not found",
  // which is an accurate, non-misleading answer for this phase.
  // ============================================================
  var TERMINAL_BUSYBOX_APPLETS = [
    'cat', 'ls', 'stat', 'touch', 'mkdir', 'rmdir', 'rm', 'cp', 'mv', 'find', 'du', 'mktemp',
    'grep', 'sed', 'awk', 'sort', 'uniq', 'cut', 'tr', 'head', 'tail', 'wc', 'seq', 'paste',
    'fold', 'tac', 'expr', 'hexdump', 'xxd',
    'md5sum', 'sha1sum', 'sha256sum', 'cksum', 'crc32',
    'date', 'env', 'printenv', 'basename', 'dirname', 'realpath', 'test', 'printf', 'getopt',
    'uname', 'nproc', 'stty'
  ];

  // 'sync'/'ask-floating-ai-assistant' kept in this list (matching which/
  // tab-complete/help text discoverability) even though their real
  // handlers are deferred to a later phase -- see _runTerminalCommand's
  // own dispatch for the "not yet available" message this produces.
  var TERMINAL_SHELL_BUILTINS = [
    'cd', 'pwd', 'clear', 'exit', 'help', 'which', 'chmod', 'time', 'sh', 'bash', 'sync', 'ask-ai-chat',
    'curl', 'wget', 'httping', 'sleep', 'ssh', 'scp'
  ];

  var TERMINAL_PROGRAM_BUNDLES = {
    less: 'pager.mjs', more: 'pager.mjs', vi: 'editor.mjs', vim: 'editor.mjs', top: 'top.mjs'
  };

  // make, ninja, ar, ... : assets/toolwire/build_*.js, the same files that the project page of the shared documents uses (see terminalBuild)
  var TERMINAL_BUILD_FILES = ['build_sh', 'build_make', 'build_ninja', 'build_ar', 'build_cmake_lang', 'build_cmake', 'build_fs', 'build_host'];
  // bison, flex and dtc are part of the shared documents plugin, which draws and tries grammars and device trees with the same files; loaded when one of them is typed
  var TERMINAL_PARSER_FILES = ['spe_minic', 'spe_flex', 'spe_lalr', 'spe_bison_c', 'spe_flex_c', 'spe_dtc'];

  var TERMINAL_THEME_PRESETS = {
    ubuntu: { background: '#300a24', foreground: '#eeeeec', cursor: '#eeeeec' },
    powershell: { background: '#012456', foreground: '#eeedf0', cursor: '#eeedf0' },
    'black-white': { background: '#000000', foreground: '#ffffff', cursor: '#ffffff' },
    'white-black': { background: '#ffffff', foreground: '#000000', cursor: '#000000' }
  };

  var MAX_CAPTURE_LINES = 500;
  var LOCALSTORAGE_SNAPSHOT_PREFIX = 'redmine_ai_chat_terminal_snapshot_';

  // ============================================================
  // §16 Advance Settings -> "終端機/xterm 終端機" pane -- per the reference's
  // own explicit design, EVERYTHING here lives in persistent localStorage,
  // never round-tripped to the server (matching this whole terminal
  // subsystem's own established "因為這裡面不涉及server, redmine操作" rule).
  // Only takes effect for a terminal opened AFTER a change (an already-open
  // one keeps its own already-built xterm.js instance) -- same as the
  // reference's own stated behavior ("已開啟的既有終端機都不會即時變更外觀").
  // ============================================================
  var TERMINAL_SETTINGS_KEY = 'redmine_ai_chat_terminal_settings';
  var TERMINAL_SETTINGS_DEFAULTS = {
    fontFamily: 'monospace, monospace', fontSize: 13, cols: 0, scrollback: 1000, theme: 'black-white'
  };

  function loadTerminalSettings() {
    try {
      var raw = window.localStorage.getItem(TERMINAL_SETTINGS_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      var merged = {};
      Object.keys(TERMINAL_SETTINGS_DEFAULTS).forEach(function (k) { merged[k] = (parsed[k] != null) ? parsed[k] : TERMINAL_SETTINGS_DEFAULTS[k]; });
      return merged;
    } catch (e) { return Object.assign({}, TERMINAL_SETTINGS_DEFAULTS); }
  }

  function saveTerminalSettings(settings) {
    try { window.localStorage.setItem(TERMINAL_SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* storage full/unavailable -- best-effort only */ }
  }

  var terminalNameCounter = 0;
  var terminalProgramModules = {};

  // ============================================================
  // §3 WASM bash/busybox loading -- see _ensureBashWasmLoaded's own
  // comment in the reference for why command-interception (not the real
  // interactive spawn() API) is used: spawn() needs crossOriginIsolated
  // (COOP/COEP), which an ordinary Redmine page load does not have.
  // ============================================================
  var bashWasmRuntime = null;
  var bashWasmLoadPromise = null;

  // The page's content version (window.AiChatAssetVersion) on a URL the terminal loads by itself (a module, a wasm, a program bundle): a
  // deploy must reach a normal refresh, and the browser's cache would otherwise keep the old copy. Without a version the URL is unchanged.
  function assetVersionQuery(url) {
    var v = window.AiChatAssetVersion;
    return v ? url + (url.indexOf('?') < 0 ? '?' : '&') + 'v=' + encodeURIComponent(v) : url;
  }

  function ensureBashWasmLoaded() {
    if (bashWasmRuntime) { return Promise.resolve(bashWasmRuntime); }
    if (bashWasmLoadPromise) { return bashWasmLoadPromise; }
    var urls = window.AiChatTerminalAssetUrls || {};
    if (!urls.wasiShIndex || !urls.wasiShFs || !urls.busyboxWasm) {
      return Promise.reject(new Error('Terminal assets are not configured (window.AiChatTerminalAssetUrls missing).'));
    }
    bashWasmLoadPromise = Promise.all([
      import(/* webpackIgnore: true */ assetVersionQuery(urls.wasiShIndex)),
      import(/* webpackIgnore: true */ assetVersionQuery(urls.wasiShFs))
    ]).then(function (mods) {
      return fetch(assetVersionQuery(urls.busyboxWasm)).then(function (resp) {
        if (!resp.ok) { throw new Error('failed to fetch busybox.wasm (HTTP ' + resp.status + ')'); }
        return resp.arrayBuffer();
      }).then(function (wasmBuffer) {
        bashWasmRuntime = { run: mods[0].run, memoryFs: mods[1].memoryFs, wasmBytes: new Uint8Array(wasmBuffer) };
        return bashWasmRuntime;
      });
    }).catch(function (err) {
      bashWasmLoadPromise = null;
      throw err;
    });
    return bashWasmLoadPromise;
  }

  var xtermLoaded = false;
  var xtermLoadPromise = null;

  function loadScriptOnce(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = function () { reject(new Error('failed to load ' + src)); };
      document.head.appendChild(script);
    });
  }

  function loadStyleOnce(href, id) {
    if (id && document.getElementById(id)) { return; }
    var link = document.createElement('link');
    if (id) { link.id = id; }
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }

  // Renders the terminal's current on-screen plain text (captureScreenText,
  // already used elsewhere for snapshotting) onto a fresh black-background/
  // light-text canvas -- for PDF/PPTX export, so the terminal shows up as
  // a real image matching its on-screen black-terminal look, instead of
  // plain unstyled Courier text on a white page (a real user request).
  //
  // NOT html2canvas (or any other generic DOM-screenshot library): tried
  // first, but confirmed live (via direct DOM inspection) that this
  // xterm.js build's DOM renderer paints every glyph via CSS
  // background-position against a font-atlas sprite image on otherwise
  // EMPTY elements -- .xterm-rows' own textContent is empty even though
  // its innerHTML is not, and a real html2canvas capture came back 100%
  // solid background color, 0% non-background pixels, confirmed by
  // sampling every pixel of the captured canvas. That rendering technique
  // is exactly the class of content generic DOM-to-canvas screenshot tools
  // are known to miss. Drawing the plain text ourselves sidesteps that
  // entirely -- real, reliable, and not dependent on which internal
  // rendering path xterm.js happens to use.
  function renderTerminalTextToCanvas(text) {
    var lines = String(text || '').replace(/\r/g, '').split('\n');
    // Trailing all-blank lines are just unused rows at the bottom of the
    // terminal's own fixed row count -- drop them so the image isn't mostly
    // empty black space under the last real line of output.
    while (lines.length > 1 && lines[lines.length - 1].trim() === '') { lines.pop(); }

    var fontSize = 16;
    var lineHeight = Math.round(fontSize * 1.35);
    var charWidth = fontSize * 0.6; // monospace cell width approximation
    var paddingX = 16, paddingY = 16;
    var maxLineLen = lines.reduce(function (m, l) { return Math.max(m, l.length); }, 1);
    var width = Math.max(200, Math.ceil(maxLineLen * charWidth) + paddingX * 2);
    var height = Math.max(60, lines.length * lineHeight + paddingY * 2);

    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#f0f0f0';
    ctx.font = fontSize + 'px "Courier New", monospace';
    ctx.textBaseline = 'top';
    lines.forEach(function (line, i) {
      ctx.fillText(line, paddingX, paddingY + i * lineHeight);
    });
    return canvas;
  }

  function ensureXtermLoaded() {
    if (xtermLoaded) { return Promise.resolve(); }
    if (xtermLoadPromise) { return xtermLoadPromise; }
    var urls = window.AiChatTerminalAssetUrls || {};
    if (!urls.xtermJs || !urls.xtermCss) {
      return Promise.reject(new Error('Terminal assets are not configured (window.AiChatTerminalAssetUrls missing).'));
    }
    // xterm.js has no idea how tall/wide its own container actually is --
    // without the official FitAddon, it silently defaults to a fixed
    // 80x24 grid regardless of .ai-chat-terminal-container's real CSS
    // size, leaving a real, reported visual bug: a chunk of dead black
    // space below the last rendered row (24 rows' worth of pixels is
    // shorter than the container's own 520px height) with a native
    // scrollbar that only reflects that undersized content area, looking
    // like it "doesn't fill" the widget. `fit()` (called once right after
    // `term.open()` in mountTerminal below) measures the container's
    // REAL pixel size against the actual rendered character cell size
    // and recomputes cols/rows to match exactly.
    var fitAddonPromise = (urls.xtermAddonFitJs && typeof window.FitAddon === 'undefined') ? loadScriptOnce(urls.xtermAddonFitJs) : Promise.resolve();
    xtermLoadPromise = (typeof window.Terminal === 'undefined' ? loadScriptOnce(urls.xtermJs) : Promise.resolve()).then(function () {
      return fitAddonPromise;
    }).then(function () {
      loadStyleOnce(urls.xtermCss, 'ai-chat-xterm-style');
      xtermLoaded = true;
    }).catch(function (err) {
      xtermLoadPromise = null;
      throw err;
    });
    return xtermLoadPromise;
  }

  // ============================================================
  // §7 Program bundles (less/vi/top) -- plain relative import() against
  // the vendored terminal-programs/*.mjs files (same origin, no CDN
  // fallback needed at all, unlike the reference's desktop-vs-web split).
  // ============================================================
  function ensureTerminalProgramLoaded(name) {
    if (terminalProgramModules[name]) { return Promise.resolve(terminalProgramModules[name]); }
    var relFile = TERMINAL_PROGRAM_BUNDLES[name];
    if (!relFile) { return Promise.resolve(null); }
    var urls = window.AiChatTerminalAssetUrls || {};
    var url = assetVersionQuery((urls.terminalProgramsBase || '') + relFile);
    return import(/* webpackIgnore: true */ url).then(function (mod) {
      if (typeof mod.run !== 'function') { throw new Error('terminal program bundle "' + name + '" has no exported run(ctx)'); }
      terminalProgramModules[name] = mod;
      return mod;
    });
  }

  // ============================================================
  // Small pure-JS helpers -- ported verbatim (_terminalResolvePath/
  // _shQuote/_fnv1a-equivalent not needed yet since FAP sync is deferred).
  // ============================================================
  function shQuote(str) {
    return "'" + String(str).replace(/'/g, "'\\''") + "'";
  }

  function resolvePath(cwd, target) {
    var raw = target.charAt(0) === '/' ? target : cwd + '/' + target;
    var parts = raw.split('/').filter(function (x) { return x && x !== '.'; });
    var stack = [];
    parts.forEach(function (part) { if (part === '..') { stack.pop(); } else { stack.push(part); } });
    return '/' + stack.join('/');
  }

  function isDirFs(fsStore, abs) {
    try { return (fsStore.statSync(abs).mode & 0o170000) === 0o040000; } catch (e) { return false; }
  }

  function sandboxFileBytes(fsStore, abs) {
    var stat = fsStore.statSync(abs);
    var buf = new Uint8Array(stat.size);
    fsStore.readSync(abs, buf, 0, stat.size);
    return buf;
  }

  function writeBytesToFs(fsStore, absPath, bytes) {
    try { fsStore.unlinkSync(absPath); } catch (e) { /* doesn't exist yet -- fine */ }
    fsStore.createFileSync(absPath);
    fsStore.writeSync(absPath, bytes, 0);
  }

  // ============================================================
  // §11 File Access Point (/mnt) -- reuses this plugin's OWN existing FAP
  // system (window.AiChatFapStore for the raw IndexedDB record, and
  // window.AiChatApp.resolveFapAccessPoint/checkFapPermission for
  // resolution + the existing per-folder permission dialog -- see
  // ai_chat.js's own exposure of window.AiChatApp), NOT a parallel one --
  // per this plugin's own established rule (TODO.md's own note on why FAP
  // is deliberately its own system, reused as-is here). "hydrate-and-
  // flush": only a `/mnt/<label>/.keep` placeholder is seeded up front (so
  // `ls /mnt` can discover what's authorized at all); a label's real
  // content is only read in the first time a command actually references
  // it (see hydrateReferencedFapMounts below) -- ported verbatim from the
  // reference's own explicit design choice (reading every authorized
  // folder's full tree on every terminal open would be slow for a large
  // folder). Every currently-authorized FAP is listed here regardless of
  // whether its permission is currently granted (2026-09-23 correction in
  // the reference, ported as-is) -- a permission that's lapsed is
  // re-requested the moment a command actually touches that label,
  // rather than the label silently vanishing from /mnt.
  // ============================================================
  function fnv1a(bytes) {
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16) + ':' + bytes.length;
  }

  // One-level (non-recursive) directory listing -- FileSystemDirectoryHandle
  // .entries() is an async iterator, drained into a plain array the same way
  // terminalPullFap's own `walk` already does, factored out here since the
  // transfer GUI (§12) needs the identical single-level drain but recurses
  // only on user navigation (clicking into a folder), never up front.
  function drainDirHandleEntries(dirHandle) {
    var entries = [];
    var iterator = dirHandle.entries();
    function drain() {
      return iterator.next().then(function (step) {
        if (step.done) { return entries; }
        entries.push(step.value);
        return drain();
      });
    }
    return drain();
  }

  // ============================================================
  // §4 Sandbox filesystem -- /work, /bin, /usr/bin placeholders, plus one
  // /mnt/<label>/.keep placeholder per currently-authorized FAP (see §11
  // above). Async (unlike the reference's own JS class method, matches it
  // exactly in spirit -- window.AiChatFapStore.getAll() is IndexedDB, a
  // real async read) -- every call site below awaits this.
  // ============================================================
  // The example programs in every terminal: /work/examples/python/{gui,game,gpgpu}/*.py (plugin assets examples/python, listed in manifest.json).
  // Written once per terminal; a new manifest version rewrites them (copy an example before editing it: cp -r examples mine). A failed fetch leaves the terminal as it was.
  var EXAMPLES_DIR = '/work/examples/python';
  function seedLlcExamples(fsStore) {
    var LLC_EXAMPLES_DIR = '/work/examples/llc';   // the llc examples (LLVM IR, lli): assets/examples/llc, manifest by script/build_llc_examples_manifest.py
    var P = window.AiChatPython, base = P && P.assetBase ? P.assetBase() : '';
    if (!base || typeof fetch !== 'function') { return Promise.resolve(); }
    return fetch(base + 'examples/llc/manifest.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); }).then(function (m) {
      var files = (m && m.files) || [], version = String((m && m.version) || '1');
      var stamp = LLC_EXAMPLES_DIR + '/.version', have = '';
      try { var st = fsStore.statSync(stamp), buf = new Uint8Array(st.size); fsStore.readSync(stamp, buf, 0, st.size); have = new TextDecoder().decode(buf); } catch (e) { have = ''; }
      if (have === version) { return null; }
      function mk(dir) { var cur = ''; dir.split('/').filter(Boolean).forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } }); }
      return Promise.all(files.map(function (f) {
        return fetch(base + 'examples/llc/' + f, { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error(f + ': HTTP ' + r.status); } return r.arrayBuffer(); }).then(function (buf) { return { f: f, bytes: new Uint8Array(buf) }; });
      })).then(function (got) {
        got.forEach(function (g) { var abs = LLC_EXAMPLES_DIR + '/' + g.f; mk(abs.replace(/\/[^/]*$/, '')); writeBytesToFs(fsStore, abs, g.bytes); });
        mk(LLC_EXAMPLES_DIR); writeBytesToFs(fsStore, stamp, new TextEncoder().encode(version));
      });
    }).catch(function (e) { try { console.warn('terminal: the llc examples could not be loaded: ' + ((e && e.message) || e)); } catch (_) { /* no console */ } });
  }
  function seedExamples(fsStore) {
    var P = window.AiChatPython, base = P && P.assetBase ? P.assetBase() : '';
    if (!base || typeof fetch !== 'function') { return Promise.resolve(); }
    return fetch(base + 'examples/python/manifest.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); }).then(function (m) {
      var files = (m && m.files) || [], version = String((m && m.version) || '1');
      var stamp = EXAMPLES_DIR + '/.version', have = '';
      try { var st = fsStore.statSync(stamp), buf = new Uint8Array(st.size); fsStore.readSync(stamp, buf, 0, st.size); have = new TextDecoder().decode(buf); } catch (e) { have = ''; }
      if (have === version) { return null; }
      function mk(dir) { var cur = ''; dir.split('/').filter(Boolean).forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } }); }
      return Promise.all(files.map(function (f) {
        return fetch(base + 'examples/python/' + f, { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error(f + ': HTTP ' + r.status); } return r.arrayBuffer(); }).then(function (buf) { return { f: f, bytes: new Uint8Array(buf) }; });
      })).then(function (got) {
        got.forEach(function (g) { var abs = EXAMPLES_DIR + '/' + g.f; mk(abs.replace(/\/[^/]*$/, '')); writeBytesToFs(fsStore, abs, g.bytes); });
        mk(EXAMPLES_DIR); writeBytesToFs(fsStore, stamp, new TextEncoder().encode(version));
      });
    }).catch(function (e) { try { console.warn('terminal: the python examples could not be loaded: ' + ((e && e.message) || e)); } catch (_) { /* no console */ } });
  }

  // The node examples (plugin assets examples/node, listed in examples/node/manifest.json): /work/examples/node/{game,gui}/*.js, same rules as the python ones
  var NODE_EXAMPLES_DIR = '/work/examples/node';
  function seedNodeExamples(fsStore) {
    var P = window.AiChatPython, base = P && P.assetBase ? P.assetBase() : '';
    if (!base || typeof fetch !== 'function') { return Promise.resolve(); }
    return fetch(base + 'examples/node/manifest.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); }).then(function (m) {
      var files = (m && m.files) || [], version = String((m && m.version) || '1');
      var stamp = NODE_EXAMPLES_DIR + '/.version', have = '';
      try { var st = fsStore.statSync(stamp), buf = new Uint8Array(st.size); fsStore.readSync(stamp, buf, 0, st.size); have = new TextDecoder().decode(buf); } catch (e) { have = ''; }
      if (have === version) { return null; }
      function mk(dir) { var cur = ''; dir.split('/').filter(Boolean).forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } }); }
      return Promise.all(files.map(function (f) {
        return fetch(base + 'examples/node/' + f, { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error(f + ': HTTP ' + r.status); } return r.arrayBuffer(); }).then(function (buf) { return { f: f, bytes: new Uint8Array(buf) }; });
      })).then(function (got) {
        got.forEach(function (g) { var abs = NODE_EXAMPLES_DIR + '/' + g.f; mk(abs.replace(/\/[^/]*$/, '')); writeBytesToFs(fsStore, abs, g.bytes); });
        mk(NODE_EXAMPLES_DIR); writeBytesToFs(fsStore, stamp, new TextEncoder().encode(version));
      });
    }).catch(function (e) { try { console.warn('terminal: the node examples could not be loaded: ' + ((e && e.message) || e)); } catch (_) { /* no console */ } });
  }

  function ensureTerminalFsStore(session, runtime) {
    if (session.kind === 'qemu') { return Promise.resolve(qemuShareFsStore(session)); } // the guest's shared folder, not the busybox sandbox
    if (session.fsStore) { return Promise.resolve(session.fsStore); }
    var seedFiles = { '/work/.keep': '', '/mnt/.keep': '', '/redmine-workspace/.keep': '' };
    var discoverable = {};
    TERMINAL_SHELL_BUILTINS.concat(TERMINAL_BUSYBOX_APPLETS).concat(Object.keys(TERMINAL_PROGRAM_BUNDLES)).concat(Object.keys(SANDBOX_COMMAND_REGISTRY)).concat(['python', 'python3', 'lli', 'clang', 'clang++', 'cc', 'c++', 'assets']).concat(TERMINAL_BUILD_COMMANDS).forEach(function (n) { discoverable[n] = true; });
    Object.keys(discoverable).forEach(function (name) {
      seedFiles['/bin/' + name] = '';
      seedFiles['/usr/bin/' + name] = '';
    });
    session.fapLabels = [];
    session.fapHydrated = {};
    session.fapManifest = {};
    session.fapPullAt = {};
    session.fapPullCost = {};
    session.redmineWorkspaceHydrated = false;
    session.redmineWorkspaceManifest = {};
    var listPromise = (window.AiChatFapStore ? window.AiChatFapStore.getAll() : Promise.resolve([])).catch(function () { return []; });
    return listPromise.then(function (points) {
      (points || []).forEach(function (p) {
        session.fapLabels.push(p.label);
        seedFiles['/mnt/' + p.label + '/.keep'] = '';
      });
      var plainFs = runtime.memoryFs(seedFiles);
      return seedExamples(plainFs).then(function () { return seedLlcExamples(plainFs); }).then(function () { return seedNodeExamples(plainFs); }).then(function () { return seedCppExamples(plainFs); }).then(function () { return plainFs; });
    }).then(function (plainFs) {
      session.fsStore = plainFs;
      // /mnt/<label> is a LIVE view of the real folder (ai_chat_fapfs.js) when the page can wait synchronously on a worker (cross-origin isolated); otherwise the old copy-in mirror
      if (window.AiChatFapFs && window.AiChatFapFs.available()) { session.fapLive = true; session.fsStore = new window.AiChatFapFs.FapMountFs(session.fsStore, window.AiChatFapFs.lazyTransport()); }
      return session.fsStore;
    });
  }

  // Re-scans authorized FAPs (a newly-authorized/renamed one should show
  // up in /mnt without needing to reopen the terminal) -- throttled to
  // once every 2s per session, same as the reference's own
  // _refreshTerminalFapLabels.
  function refreshTerminalFapLabels(session, fsStore) {
    if (session.fapLabelsAt && (Date.now() - session.fapLabelsAt) < 2000) { return Promise.resolve(); }
    session.fapLabelsAt = Date.now();
    if (!window.AiChatFapStore) { return Promise.resolve(); }
    return window.AiChatFapStore.getAll().then(function (points) {
      var known = {};
      (session.fapLabels || []).forEach(function (l) { known[l] = true; });
      (points || []).forEach(function (p) {
        if (known[p.label]) { return; }
        session.fapLabels.push(p.label);
        try { fsStore.mkdirSync('/mnt/' + p.label); } catch (e) { /* already exists */ }
        try { writeBytesToFs(fsStore, '/mnt/' + p.label + '/.keep', new Uint8Array(0)); } catch (e) { /* best-effort */ }
      });
    }).catch(function () { /* FAP store may not be ready yet -- keep the existing list */ });
  }

  // Real folder -> sandbox: new files/folders copied in, changed real
  // files (sandbox copy untouched) updated, deleted real files (sandbox
  // copy untouched) removed. Returns {added, updated, removed, conflicts}.
  // Ported verbatim from the reference's own _terminalPullFap.
  var FAP_PULL_MAX_FILE_BYTES = 100 * 1024 * 1024;
  var FAP_PULL_MAX_TOTAL_BYTES = 768 * 1024 * 1024;
  function terminalPullFap(session, fsStore, label) {
    return window.AiChatApp.resolveFapAccessPoint(label).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named/id "' + label + '"'); }
      return window.AiChatApp.checkFapPermission(rec, 'read').then(function (granted) {
        if (!granted) { throw new Error('access to "' + rec.label + '" was not authorized'); }
        var manifest = session.fapManifest[label] || (session.fapManifest[label] = {});
        var res = { added: 0, updated: 0, removed: 0, conflicts: [] };
        var seen = {};
        function walk(dirHandle, relPath) {
          var entries = [];
          // FileSystemDirectoryHandle.entries() is an async iterator --
          // drain it into a plain array first so the rest of this function
          // can stay in plain Promise-chain style (no for-await, to match
          // this file's existing ES5-ish style throughout).
          var iterator = dirHandle.entries();
          function drain() {
            return iterator.next().then(function (step) {
              if (step.done) { return; }
              entries.push(step.value);
              return drain();
            });
          }
          return drain().then(function () {
            return entries.reduce(function (chain, entry) {
              return chain.then(function () {
                var name = entry[0], handle = entry[1];
                var rel = relPath ? relPath + '/' + name : name;
                var abs = '/mnt/' + label + '/' + rel;
                if (handle.kind === 'directory') {
                  // the tool-generated folder (project index: a SQLite file of hundreds of MB, notes) is never copied into the in-memory sandbox; use sqlite3 / sqlitebrowser with fap:<label>/... on it
                  if (!relPath && name === '.redmine-ai-chat') { res.skipped = (res.skipped || 0) + 1; return; }
                  if (!isDirFs(fsStore, abs)) { try { fsStore.mkdirSync(abs); } catch (e) { /* exists */ } }
                  return walk(handle, rel);
                }
                seen[rel] = true;
                return handle.getFile().then(function (file) {
                  if (!manifest[rel] && (file.size > FAP_PULL_MAX_FILE_BYTES || (res.bytes || 0) + file.size > FAP_PULL_MAX_TOTAL_BYTES)) { res.skipped = (res.skipped || 0) + 1; return; }      // too big to hold in memory (one file, or the total of this first copy)
                  res.bytes = (res.bytes || 0) + (manifest[rel] ? 0 : file.size);
                  var m = manifest[rel];
                  var sandboxHash = null;
                  try { sandboxHash = fnv1a(sandboxFileBytes(fsStore, abs)); } catch (e) { /* not present yet */ }
                  if (!m) {
                    return file.arrayBuffer().then(function (buf) {
                      var bytes = new Uint8Array(buf);
                      var h = fnv1a(bytes);
                      if (sandboxHash !== null && sandboxHash !== h) {
                        res.conflicts.push(rel + ' (sandbox and the real folder each added a different file with this name)');
                        return;
                      }
                      if (sandboxHash === null) { writeBytesToFs(fsStore, abs, bytes); res.added++; }
                      manifest[rel] = { size: file.size, mtime: file.lastModified, hash: h };
                    });
                  }
                  if (file.size !== m.size || file.lastModified !== m.mtime) {
                    if (sandboxHash !== null && sandboxHash !== m.hash) {
                      res.conflicts.push(rel + ' (both the sandbox and the real folder changed this file)');
                      return;
                    }
                    return file.arrayBuffer().then(function (buf) {
                      var bytes = new Uint8Array(buf);
                      writeBytesToFs(fsStore, abs, bytes);
                      manifest[rel] = { size: file.size, mtime: file.lastModified, hash: fnv1a(bytes) };
                      res.updated++;
                    });
                  }
                });
              });
            }, Promise.resolve());
          });
        }
        return walk(rec.handle, '').then(function () {
          Object.keys(manifest).forEach(function (rel) {
            if (seen[rel]) { return; }
            var abs = '/mnt/' + label + '/' + rel;
            var sandboxHash = null;
            try { sandboxHash = fnv1a(sandboxFileBytes(fsStore, abs)); } catch (e) { /* already gone */ }
            if (sandboxHash === null) { delete manifest[rel]; return; }
            if (sandboxHash === manifest[rel].hash) {
              try { fsStore.unlinkSync(abs); } catch (e) { /* already gone */ }
              delete manifest[rel];
              res.removed++;
            } else {
              res.conflicts.push(rel + ' (deleted in the real folder, but the sandbox has changes -- kept)');
            }
          });
          session.fapPullAt[label] = Date.now();
          return res;
        });
      });
    });
  }

  // Sandbox -> real folder: only files whose content actually changed
  // since the last sync, plus new files; detects and skips a real file
  // that was ALSO changed in the meantime (conflict, never silently
  // overwritten). propagateDelete=true also deletes a real file whose
  // sandbox copy was removed (default false -- never delete real data
  // without being asked). Ported verbatim from the reference's own
  // _terminalPushFap.
  function terminalPushFap(session, fsStore, label, propagateDelete) {
    return window.AiChatApp.resolveFapAccessPoint(label).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named/id "' + label + '"'); }
      return window.AiChatApp.checkFapPermission(rec, 'readwrite').then(function (granted) {
        if (!granted) { throw new Error('write access to "' + rec.label + '" was not authorized'); }
        var manifest = session.fapManifest[label] || (session.fapManifest[label] = {});
        var res = { written: 0, deleted: 0, conflicts: [], errors: [], not_propagated_deletes: 0 };
        var present = {};
        function walk(dirHandle, relPath, absDir) {
          var names;
          try { names = fsStore.readdirSync(absDir); } catch (e) { return Promise.resolve(); }
          return names.reduce(function (chain, name) {
            return chain.then(function () {
              if (name === '.keep') { return; }
              var rel = relPath ? relPath + '/' + name : name;
              var abs = absDir + '/' + name;
              if (isDirFs(fsStore, abs)) {
                return dirHandle.getDirectoryHandle(name, { create: true }).then(function (sub) {
                  return walk(sub, rel, abs);
                }).catch(function (err) { res.errors.push(rel + ': ' + String((err && err.message) || err)); });
              }
              present[rel] = true;
              var bytes, h, m;
              try {
                bytes = sandboxFileBytes(fsStore, abs);
                h = fnv1a(bytes);
                m = manifest[rel];
                if (m && m.hash === h) { return; }
              } catch (err) { res.errors.push(rel + ': ' + String((err && err.message) || err)); return; }
              var curFileHandle;
              return dirHandle.getFileHandle(name).then(function (fh) { curFileHandle = fh; return fh.getFile(); }, function () { return null; }).then(function (cur) {
                var needsConflictCheck = cur && (!m || cur.size !== m.size || cur.lastModified !== m.mtime);
                if (needsConflictCheck) {
                  return cur.arrayBuffer().then(function (buf) {
                    var curHash = fnv1a(new Uint8Array(buf));
                    if (curHash === h) { manifest[rel] = { size: cur.size, mtime: cur.lastModified, hash: h }; return; }
                    res.conflicts.push(rel + ' (the real file also changed -- not overwritten)');
                  });
                }
                return dirHandle.getFileHandle(name, { create: true }).then(function (fh) {
                  var writable;
                  return fh.createWritable().then(function (w) { writable = w; return w.write(bytes); }).then(function () { return writable.close(); }).then(function () { return fh.getFile(); }).then(function (after) {
                    manifest[rel] = { size: after.size, mtime: after.lastModified, hash: h };
                    res.written++;
                  });
                });
              }).catch(function (err) { res.errors.push(rel + ': ' + String((err && err.message) || err)); });
            });
          }, Promise.resolve());
        }
        return walk(rec.handle, '', '/mnt/' + label).then(function () {
          var deleteChain = Promise.resolve();
          Object.keys(manifest).forEach(function (rel) {
            if (present[rel]) { return; }
            if (!propagateDelete) { res.not_propagated_deletes++; return; }
            deleteChain = deleteChain.then(function () {
              var parts = rel.split('/');
              var fname = parts.pop();
              var d = Promise.resolve(rec.handle);
              parts.forEach(function (p) { d = d.then(function (dh) { return dh.getDirectoryHandle(p); }); });
              return d.then(function (dh) { return dh.removeEntry(fname); }).then(function () {
                delete manifest[rel];
                res.deleted++;
              }, function (err) { res.errors.push(rel + ': ' + String((err && err.message) || err)); });
            });
          });
          return deleteChain.then(function () { return res; });
        });
      });
    });
  }

  // ============================================================
  // /redmine-workspace -- a second, parallel mount alongside /mnt/<FAP>,
  // per the user's own explicit follow-up ask (queued earlier in TODO.md as
  // "之後看有沒有機會追加"). Backed by this same user's own already-stored
  // AI Chat attachments (RedmineAiChat::WorkspaceFiles server-side -- see
  // that class's own comment for exactly which Redmine issues that covers)
  // instead of a FileSystemDirectoryHandle, so the actual I/O is real
  // HTTP (list via workspaceFilesUrl, read via each attachment's own
  // download url, write via the SAME uploadsUrl the "+" button already
  // uses, delete via workspace_files/:id) rather than the File System
  // Access API -- a deliberately SEPARATE, parallel implementation from
  // terminalPullFap/terminalPushFap above, not a shared abstraction, since
  // the transport is fundamentally different (matching this codebase's own
  // "small duplication over fragile shared abstraction" convention).
  // Unlike a FAP, there is no per-mount authorization step -- these are
  // always this same logged-in user's own already-visible attachments.
  // ============================================================
  function listRedmineWorkspaceFiles() {
    var url = (window.AiChatTerminalAssetUrls || {}).workspaceFilesUrl;
    if (!url) { return Promise.resolve([]); }
    // Promise.resolve(...) here, not a bare jQuery-Deferred chain -- $.getJSON
    // returns a jQuery Deferred, which implements .then() but NOT .catch(),
    // so a native .catch() chained further up this call (in
    // hydrateReferencedFapMounts) would fail with "not a function" once this
    // promise-like value got returned up through terminalPullRedmineWorkspace's
    // own .then() chain -- a real bug caught live. Wrapping normalizes it into
    // a genuine native Promise before any further chaining happens.
    return Promise.resolve($.getJSON(url)).then(function (data) { return data.files || []; }, function () { return []; });
  }

  // Real Redmine attachments -> sandbox. There's no local mtime for a
  // server attachment (unlike a real folder's FileSystemHandle), so
  // "changed since last pull" is judged by (size) alone -- a cheap, honest
  // proxy that only under-detects a same-size content edit, an accepted gap
  // (nothing else in this plugin lets a user hand-edit an existing
  // attachment's bytes in place, so this case is rare in practice).
  function terminalPullRedmineWorkspace(session, fsStore) {
    return listRedmineWorkspaceFiles().then(function (files) {
      var res = { added: 0, updated: 0, removed: 0, conflicts: [] };
      var seen = {};
      return files.reduce(function (chain, file) {
        return chain.then(function () {
          seen[file.filename] = true;
          var abs = '/redmine-workspace/' + file.filename;
          var m = session.redmineWorkspaceManifest[file.filename];
          if (m && m.size === file.size) { return; }
          return fetch(file.url, { credentials: 'same-origin' }).then(function (resp) {
            if (!resp.ok) { throw new Error('HTTP ' + resp.status); }
            return resp.arrayBuffer();
          }).then(function (buf) {
            writeBytesToFs(fsStore, abs, new Uint8Array(buf));
            var wasKnown = !!m;
            session.redmineWorkspaceManifest[file.filename] = { id: file.id, size: file.size };
            if (wasKnown) { res.updated++; } else { res.added++; }
          }).catch(function (err) { res.conflicts.push(file.filename + ': ' + String((err && err.message) || err)); });
        });
      }, Promise.resolve()).then(function () {
        Object.keys(session.redmineWorkspaceManifest).forEach(function (name) {
          if (seen[name]) { return; }
          try { fsStore.unlinkSync('/redmine-workspace/' + name); } catch (e) { /* already gone */ }
          delete session.redmineWorkspaceManifest[name];
          res.removed++;
        });
        return res;
      });
    });
  }

  // Sandbox -> real Redmine attachments. A NEW sandbox file (no manifest
  // entry, or a changed size) is POSTed to uploadsUrl (the exact same
  // endpoint the chat's own "+" button already uses -- real quota/size
  // checks apply, same as any other upload). A sandbox-side deletion is
  // only propagated to a real DELETE when propagateDelete is true (matches
  // FAP push's own --delete opt-in default). /redmine-workspace is
  // deliberately flat (no real subfolder concept for a Redmine Attachment
  // container) -- a directory created under it is simply skipped, not an
  // error, since there's nothing meaningful to push for it.
  function terminalPushRedmineWorkspace(session, fsStore, propagateDelete) {
    var res = { written: 0, deleted: 0, conflicts: [], errors: [], not_propagated_deletes: 0 };
    var uploadUrl = window.AiChatApp && window.AiChatApp.uploadsUrl;
    var names;
    try { names = fsStore.readdirSync('/redmine-workspace').filter(function (n) { return n !== '.' && n !== '..' && n !== '.keep'; }); } catch (e) { names = []; }
    var currentSet = {};
    return names.reduce(function (chain, name) {
      return chain.then(function () {
        var abs = '/redmine-workspace/' + name;
        if (isDirFs(fsStore, abs)) { return; }
        currentSet[name] = true;
        var bytes = sandboxFileBytes(fsStore, abs);
        var m = session.redmineWorkspaceManifest[name];
        if (m && m.size === bytes.length) { return; }
        if (!uploadUrl) { res.errors.push(name + ': upload endpoint not available'); return; }
        var file = new File([bytes], name, { type: 'application/octet-stream' });
        var formData = new FormData();
        formData.append('file', file, name);
        return $.ajax({ url: uploadUrl, method: 'POST', data: formData, processData: false, contentType: false, dataType: 'json' }).then(function (result) {
          if (result && result.error) { res.errors.push(name + ': ' + result.error); return; }
          session.redmineWorkspaceManifest[name] = { id: result.attachment_id, size: bytes.length };
          res.written++;
        }, function (xhr) {
          res.errors.push(name + ': ' + ((xhr.responseJSON && xhr.responseJSON.error) || 'upload failed'));
        });
      });
    }, Promise.resolve()).then(function () {
      var deletions = Object.keys(session.redmineWorkspaceManifest).filter(function (name) { return !currentSet[name]; });
      if (!deletions.length) { return res; }
      if (!propagateDelete) { res.not_propagated_deletes = deletions.length; return res; }
      var deleteUrlBase = (window.AiChatTerminalAssetUrls || {}).workspaceFilesUrl;
      return deletions.reduce(function (chain, name) {
        return chain.then(function () {
          var m = session.redmineWorkspaceManifest[name];
          delete session.redmineWorkspaceManifest[name];
          if (!m || !deleteUrlBase) { return; }
          return $.ajax({ url: deleteUrlBase + '/' + m.id, method: 'DELETE', dataType: 'json' }).then(function () { res.deleted++; }, function () { res.errors.push(name + ': delete failed'); });
        });
      }, Promise.resolve()).then(function () { return res; });
    });
  }

  // Called before every real command execution -- scans the command text
  // AND the current cwd for a "/mnt/<label>" reference; hydrates it the
  // first time, or pulls fresh content on later references (throttled:
  // max(4s, 10x the last pull's own real duration), so a large folder
  // doesn't get rescanned on every single command). Ported verbatim from
  // the reference's own _hydrateReferencedFapMounts.
  // a label becomes live the first time a command mentions it: read permission is checked, the folder handle goes to the I/O worker, writes need the readwrite permission
  function mountLive(session, fsStore, label) {
    return window.AiChatApp.resolveFapAccessPoint(label).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named/id "' + label + '"'); }
      return window.AiChatApp.checkFapPermission(rec, 'read').then(function (granted) {
        if (!granted) { throw new Error('access to "' + rec.label + '" was not authorized'); }
        return Promise.resolve(rec.handle.queryPermission ? rec.handle.queryPermission({ mode: 'readwrite' }) : 'denied').then(function (state) {
          return window.AiChatFapFs.transport().mount(label, rec.handle).then(function () { fsStore.addMount(label, { writable: state === 'granted' }); });
        });
      });
    });
  }
  // after every command: write the cache back, show what could not be written
  function flushLive(session) {
    var st = session.fsStore;
    if (!session.fapLive || !st || typeof st.flush !== 'function' || !Object.keys(st.mounts).length) { return; }
    var r = st.flush(), msgs = r.errors.concat(st.drainNotices());
    msgs.forEach(function (m) { try { session.term.write('\x1b[33m[fap] ' + m + '\x1b[0m\r\n'); } catch (e) { /* no terminal */ } });
  }
  function hydrateLive(session, fsStore, candidates) {
    fsStore.newEpoch();
    return refreshTerminalFapLabels(session, fsStore).then(function () {
      return (session.fapLabels || []).reduce(function (chain, label) {
        return chain.then(function () {
          var prefix = '/mnt/' + label;
          var hit = candidates.some(function (c) { return c === prefix || c.indexOf(prefix + '/') === 0 || c.indexOf(prefix) !== -1; });
          if (!hit || fsStore.isMounted(label)) { return; }
          return mountLive(session, fsStore, label).catch(function (e) { try { session.term.write('\x1b[31m[fap] ' + String((e && e.message) || e) + '\x1b[0m\r\n'); } catch (x) { /* none */ } });
        });
      }, Promise.resolve());
    });
  }

  function hydrateReferencedFapMounts(session, fsStore, text) {
    var candidates = [String(text || ''), session.cwd || '/'];
    String(text || '').split(/\s+/).forEach(function (tok) {
      var t = tok.replace(/^["']|["']$/g, '');
      if (!t || t.charAt(0) === '-') { return; }
      candidates.push(resolvePath(session.cwd, t));
    });

    // /redmine-workspace has no per-item authorization the way a FAP does --
    // it's always this same user's own already-visible attachments -- so
    // there's no equivalent of refreshTerminalFapLabels needed here, just a
    // one-time pull the first time a command actually references it (same
    // "hydrate-and-flush" idea as FAP, folded into this same function so
    // every one of its 5 call sites gets this for free).
    if (session.fapLive) { return hydrateLive(session, fsStore, candidates).then(function () { return hydrateWorkspaceOnly(session, fsStore, candidates); }); }
    return hydrateWorkspaceOnly(session, fsStore, candidates, true);
  }
  function hydrateWorkspaceOnly(session, fsStore, candidates, withFap) {
    var workspaceHit = candidates.some(function (c) { return c === '/redmine-workspace' || c.indexOf('/redmine-workspace/') === 0 || c.indexOf('/redmine-workspace') !== -1; });
    var workspacePromise = (workspaceHit && !session.redmineWorkspaceHydrated) ?
      (session.redmineWorkspaceHydrated = true, terminalPullRedmineWorkspace(session, fsStore).catch(function () { /* keep sandbox as-is on failure */ })) :
      Promise.resolve();

    return workspacePromise.then(function () { return withFap ? refreshTerminalFapLabels(session, fsStore) : undefined; }).then(function () {
      if (!withFap || !session.fapLabels || !session.fapLabels.length) { return; }
      return session.fapLabels.reduce(function (chain, label) {
        return chain.then(function () {
          var prefix = '/mnt/' + label;
          var hit = candidates.some(function (c) { return c === prefix || c.indexOf(prefix + '/') === 0 || c.indexOf(prefix) !== -1; });
          if (!hit) { return; }
          if (!session.fapHydrated[label]) {
            session.fapHydrated[label] = true;
            try { session.term.write('\x1b[90m[copying /mnt/' + label + ' from the real folder into the sandbox -- a big folder takes a while; the .redmine-ai-chat folder and files over 100 MB are left out]\x1b[0m\r\n'); } catch (e) { /* no terminal to write to */ }
            return terminalPullFap(session, fsStore, label).catch(function () { /* couldn't hydrate -- keep whatever the sandbox already has */ });
          }
          var cost = session.fapPullCost[label] || 0;
          var minGap = Math.max(4000, cost * 10);
          if ((Date.now() - (session.fapPullAt[label] || 0)) < minGap) { return; }
          var t0 = Date.now();
          return terminalPullFap(session, fsStore, label).catch(function () { /* keep sandbox as-is on failure */ }).then(function () {
            session.fapPullCost[label] = Date.now() - t0;
          });
        });
      }, Promise.resolve());
    });
  }

  // `sync` command -- bidirectional. No args = pull-then-push every
  // already-hydrated mount (also hydrating any newly-authorized one first,
  // so "re-authorized, now sync it" works without a fresh command
  // referencing it first); `sync <label>` targets one. --pull/--push
  // restrict to one direction; --delete propagates a sandbox-side delete
  // to the real folder (off by default). Ported verbatim from the
  // reference's own _terminalSync.
  // /mnt is live: `sync` writes the cache back (also --force over a file changed outside), --push asks for write permission, --pull drops the caches so the next access re-reads
  function terminalSyncLive(session, fsStore, tokens, label) {
    var flags = {}; tokens.forEach(function (t) { if (t.indexOf('--') === 0) { flags[t] = true; } });
    var labels = label ? [label] : Object.keys(fsStore.mounts);
    if (label && (session.fapLabels || []).indexOf(label) === -1) { session.term.write('\x1b[31msync: no authorized File Access Point named "' + label + '"\x1b[0m\r\n'); return Promise.resolve(); }
    if (!labels.length) { session.term.write('sync: /mnt is live -- nothing is mounted yet (use a folder under /mnt/<name> first); there is nothing to copy\r\n'); return Promise.resolve(); }
    return labels.reduce(function (chain, l) {
      return chain.then(function () {
        var ready = fsStore.isMounted(l) ? Promise.resolve() : mountLive(session, fsStore, l);
        return ready.then(function () {
          if (!flags['--pull']) {
            if (flags['--push'] && !fsStore.mounts[l].writable) {
              return window.AiChatApp.resolveFapAccessPoint(l).then(function (rec) { return window.AiChatApp.checkFapPermission(rec, 'readwrite'); }).then(function (ok) {
                if (ok) { fsStore.setWritable(l, true); session.term.write('sync ' + l + ': write access granted\r\n'); } else { session.term.write('\x1b[31msync ' + l + ': write access was not granted\x1b[0m\r\n'); }
              });
            }
          }
          var parts = [];
          if (!flags['--pull']) { var r = fsStore.flush({ force: !!flags['--force'] }); parts.push('wrote back ' + r.written + ' file(s)' + (r.deleted ? ', deleted ' + r.deleted : '')); r.errors.forEach(function (e) { parts.push('  \u26a0 ' + e); }); }
          if (!flags['--push']) { fsStore.dropCaches(); parts.push('caches dropped (the next access reads the real folder again)'); }
          session.term.write('sync ' + l + ' (live):\r\n  ' + parts.join('\r\n  ') + '\r\n');
        }, function (e) { session.term.write('\x1b[31msync ' + l + ': ' + String((e && e.message) || e) + '\x1b[0m\r\n'); });
      });
    }, Promise.resolve());
  }
  function terminalSync(session, argsText) {
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime).then(function (fsStore) {
        session.fapLabelsAt = 0;
        return refreshTerminalFapLabels(session, fsStore).then(function () {
          var liveTokens = String(argsText || '').trim().split(/\s+/).filter(Boolean), liveArg = (liveTokens.filter(function (t) { return t.indexOf('--') !== 0; })[0] || '').replace(/^\/mnt\//, '').split('/')[0];
          if (session.fapLive && liveArg !== 'redmine-workspace') { return terminalSyncLive(session, fsStore, liveTokens, liveArg); }
          var tokens = String(argsText || '').trim().split(/\s+/).filter(Boolean);
          var flags = {};
          tokens.forEach(function (t) { if (t.indexOf('--') === 0) { flags[t] = true; } });
          var arg = tokens.filter(function (t) { return t.indexOf('--') !== 0; })[0] || '';
          var doPull = !flags['--push'];
          var doPush = !flags['--pull'];

          function withTargets(targets) {
            return targets.reduce(function (chain, label) {
              return chain.then(function () {
                var parts = [];
                var step = Promise.resolve();
                var isWorkspace = label === 'redmine-workspace';
                var pullFn = isWorkspace ? function () { return terminalPullRedmineWorkspace(session, fsStore); } : function () { return terminalPullFap(session, fsStore, label); };
                var pushFn = isWorkspace ? function () { return terminalPushRedmineWorkspace(session, fsStore, !!flags['--delete']); } : function () { return terminalPushFap(session, fsStore, label, !!flags['--delete']); };
                if (doPull) {
                  step = step.then(pullFn).then(function (r) {
                    parts.push('pulled from real ' + (isWorkspace ? 'Redmine attachments' : 'folder') + ': added ' + r.added + ', updated ' + r.updated + ', removed ' + r.removed + (r.skipped ? ', NOT copied: ' + r.skipped + ' (the .redmine-ai-chat folder, files over 100 MB, or beyond the 768 MB in-memory budget)' : ''));
                    r.conflicts.forEach(function (c) { parts.push('  ⚠ conflict: ' + c); });
                  }, function (err) { parts.push(String((err && err.message) || err)); });
                }
                if (doPush) {
                  step = step.then(pushFn).then(function (r) {
                    parts.push('pushed to real ' + (isWorkspace ? 'Redmine attachments' : 'folder') + ': wrote ' + r.written + (flags['--delete'] ? ', deleted ' + r.deleted : ''));
                    if (r.not_propagated_deletes && !flags['--delete']) { parts.push('  ℹ ' + r.not_propagated_deletes + ' file(s) deleted in the sandbox were NOT deleted from the real ' + (isWorkspace ? 'attachment' : 'folder') + ' (use sync --delete to do that)'); }
                    r.conflicts.forEach(function (c) { parts.push('  ⚠ conflict: ' + c); });
                    r.errors.forEach(function (e) { parts.push('  ✗ failed: ' + e); });
                  }, function (err) { parts.push(String((err && err.message) || err)); });
                }
                return step.then(function () {
                  session.term.write('sync ' + label + ':\r\n  ' + parts.join('\r\n  ') + '\r\n');
                });
              });
            }, Promise.resolve());
          }

          if (!arg) {
            var toHydrate = (session.fapLabels || []).filter(function (l) { return !session.fapHydrated[l]; });
            return toHydrate.reduce(function (chain, label) {
              return chain.then(function () { return terminalPullFap(session, fsStore, label).then(function () { session.fapHydrated[label] = true; }, function () {}); });
            }, Promise.resolve()).then(function () {
              var targets = Object.keys(session.fapHydrated).filter(function (l) { return session.fapHydrated[l]; });
              if (session.redmineWorkspaceHydrated) { targets.push('redmine-workspace'); }
              if (!targets.length) { session.term.write('sync: no authorized File Access Points to sync yet\r\n'); return; }
              return withTargets(targets);
            });
          }
          var label = arg.replace(/^\/mnt\//, '').split('/')[0];
          if (label === 'redmine-workspace') {
            var ensureWorkspaceHydrated = session.redmineWorkspaceHydrated ? Promise.resolve() :
              terminalPullRedmineWorkspace(session, fsStore).then(function () { session.redmineWorkspaceHydrated = true; });
            return ensureWorkspaceHydrated.then(function () { return withTargets(['redmine-workspace']); }, function (err) {
              session.term.write('\x1b[31msync redmine-workspace: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
            });
          }
          if ((session.fapLabels || []).indexOf(label) === -1) {
            session.term.write('\x1b[31msync: no authorized File Access Point named "' + label + '"\x1b[0m\r\n');
            return;
          }
          var ensureHydrated = session.fapHydrated[label] ? Promise.resolve() :
            terminalPullFap(session, fsStore, label).then(function () { session.fapHydrated[label] = true; });
          return ensureHydrated.then(function () { return withTargets([label]); }, function (err) {
            session.term.write('\x1b[31msync ' + label + ': ' + String((err && err.message) || err) + '\x1b[0m\r\n');
          });
        });
      });
    }, function (err) { session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n'); });
  }

  // ============================================================
  // §14 Client-only screen-snapshot persistence (localStorage, per the
  // reference's own "refresh restores the screen text, never the real
  // process state" design -- see the header comment above for why this
  // stays entirely client-side rather than round-tripping to the server).
  // ============================================================
  function saveSnapshot(id, text) {
    try { window.localStorage.setItem(LOCALSTORAGE_SNAPSHOT_PREFIX + id, text); } catch (e) { /* storage full/unavailable -- best-effort only */ }
  }
  function loadSnapshot(id) {
    try { return window.localStorage.getItem(LOCALSTORAGE_SNAPSHOT_PREFIX + id); } catch (e) { return null; }
  }

  function captureScreenText(session) {
    var term = session.term;
    var buf = term.buffer.active;
    var total = buf.length;
    var start = Math.max(0, total - MAX_CAPTURE_LINES);
    var lines = [];
    for (var i = start; i < total; i++) {
      var line = buf.getLine(i);
      if (line) { lines.push(line.translateToString(true)); }
    }
    while (lines.length && !lines[lines.length - 1].trim()) { lines.pop(); }
    return lines.join('\n');
  }

  // Same shape as captureScreenText, but only the rows CURRENTLY VISIBLE in
  // the terminal's own viewport (buf.viewportY .. +term.rows) -- used for
  // the PDF/PPTX "screenshot" export specifically (see
  // buildTerminalExportFooter), which should show only what's actually on
  // screen right now, not the entire accumulated scrollback the way
  // captureScreenText's own snapshot/Markdown-export use deliberately does
  // (a real, confirmed user correction: the first version of this feature
  // dumped the whole scrollback into one very tall image).
  function captureViewportText(session) {
    var term = session.term;
    var buf = term.buffer.active;
    var start = buf.viewportY;
    var end = Math.min(buf.length, start + term.rows);
    var lines = [];
    for (var i = start; i < end; i++) {
      var line = buf.getLine(i);
      lines.push(line ? line.translateToString(true) : '');
    }
    while (lines.length && !lines[lines.length - 1].trim()) { lines.pop(); }
    return lines.join('\n');
  }

  // ------------------------------------------------------------------
  // "Shared across Redmine" mode: the same screen text (plus the command
  // history) is ALSO kept on the Redmine server under the user's own
  // account, so another browser/device/project page shows it again. Which
  // mode is active is one per-user preference (window.AiChatTerminalShare,
  // changed by the toolbar button / Configure > Terminal checkbox via
  // setTerminalShare below). Local-only keeps nothing on the server.
  // ------------------------------------------------------------------
  function isTerminalShared() { return window.AiChatTerminalShare === true; }

  function snapshotUrl(id) {
    var base = (window.AiChatTerminalAssetUrls || {}).terminalSnapshotsUrl;
    return base ? base + '/' + encodeURIComponent(id) : null;
  }

  // Debounced -- persistSnapshot runs after every command, but one server
  // write per burst is plenty.
  function scheduleRemoteSnapshotSave(session) {
    var url = snapshotUrl(session.id);
    if (!url) { return; }
    if (session._remoteSaveTimer) { clearTimeout(session._remoteSaveTimer); }
    session._remoteSaveTimer = setTimeout(function () {
      session._remoteSaveTimer = null;
      if (!isTerminalShared()) { return; }
      $.ajax({
        url: url, method: 'PUT', contentType: 'application/json', dataType: 'json',
        data: JSON.stringify({ text: captureScreenText(session), history: (session.history || []).slice(-200) })
      }); // best effort -- a failed save just leaves the previous server copy (the local one is already written)
    }, 1500);
  }

  // Resolves {text, history} for a terminal being (re)mounted: the server's
  // copy when shared mode is on and one exists, else this browser's own.
  function loadSnapshotAny(id) {
    var localText = loadSnapshot(id);
    var url = snapshotUrl(id);
    if (!isTerminalShared() || !url) { return Promise.resolve({ text: localText, history: null }); }
    return new Promise(function (resolve) {
      $.getJSON(url).done(function (data) {
        var snap = data && data.snapshot;
        resolve(snap && snap.text != null ? { text: snap.text, history: snap.history || null } : { text: localText, history: null });
      }).fail(function () { resolve({ text: localText, history: null }); });
    });
  }

  function persistSnapshot(session) {
    flushLive(session);
    // a terminal embedded in a /media-presentation slide (mountEmbedded) is throw-away: nothing of it is kept in localStorage or on the server
    if (!session.id || String(session.id).indexOf('deck_') === 0) { return Promise.resolve(); }
    return new Promise(function (resolve) { session.term.write('', resolve); }).then(function () {
      saveSnapshot(session.id, captureScreenText(session));
      if (isTerminalShared()) { scheduleRemoteSnapshotSave(session); }
    });
  }

  function refreshTerminalShareUi() {
    var shared = isTerminalShared();
    $('.ai-terminal-share-btn').text(shared ? tlabel('share_on', '☁ Shared across Redmine') : tlabel('share_off', '💾 Local only'))
      .toggleClass('ai-terminal-share-on', shared);
    $('#ai-chat-terminal-share-checkbox').prop('checked', shared);
  }

  // Switches the per-user preference. Going to local-only deletes whatever
  // was stored on the server (after a confirm); going to shared uploads the
  // terminals that are open right now.
  function setTerminalShare(next) {
    var url = (window.AiChatTerminalAssetUrls || {}).generalSettingsUrl;
    if (!url) { return Promise.resolve(false); }
    var confirmed = next ? Promise.resolve(true) : window.AiChatDialog.confirm(tlabel('share_off_confirm', 'Switch to local-only? The terminal history stored on the Redmine server will be deleted.'));
    return confirmed.then(function (ok) {
      if (!ok) { refreshTerminalShareUi(); return false; }
      return new Promise(function (resolve) {
      $.ajax({ url: url, method: 'PUT', dataType: 'json', data: { terminal_share: next ? 'true' : 'false' } }).done(function (data) {
        window.AiChatTerminalShare = !!(data && data.terminal_share);
        refreshTerminalShareUi();
        if (isTerminalShared()) { getMountedSessions().forEach(function (sess) { persistSnapshot(sess); }); }
        resolve(true);
      }).fail(function (xhr) {
        window.AiChatDialog.notify((xhr.responseJSON && xhr.responseJSON.error) || 'could not change the terminal history setting');
        refreshTerminalShareUi();
        resolve(false);
      });
      });
    });
  }

  $(function () {
    refreshTerminalShareUi();
    $(document).on('change', '#ai-chat-terminal-share-checkbox', function () { setTerminalShare(this.checked); });
    $(document).on('click', '#ai-chat-terminal-apply-all', function () {
      var n = applyTerminalAppearanceToAll();
      $('#ai-chat-terminal-apply-all-result').text(tlabelFmt('apply_all_done', 'Applied to {n} open terminal(s).', { n: n }));
    });
  });

  // ============================================================
  // Session discovery -- same "query the live DOM, no separate registry"
  // approach as the reference's own _getMountedTerminalSessions (see that
  // method's own comment on why: DOM lifecycle already matches session
  // lifecycle exactly, nothing extra to clean up).
  // ============================================================
  function getMountedSessions() {
    return Array.prototype.slice.call(document.querySelectorAll('.ai-terminal-embed'))
      .map(function (el) { return el._terminalSession; })
      .filter(Boolean);
  }

  function resolveSession(idOrName) {
    var key = String(idOrName || '').trim();
    if (!key) { return { error: 'missing terminal id or name (use terminal_list to see active terminals)' }; }
    var sessions = getMountedSessions();
    var byId = sessions.filter(function (s) { return s.id === key; })[0];
    if (byId) { return { session: byId }; }
    var byName = sessions.filter(function (s) { return s.name === key; });
    if (byName.length === 1) { return { session: byName[0] }; }
    if (byName.length > 1) {
      return { error: 'name "' + key + '" matches ' + byName.length + ' terminals -- use the id instead (terminal_list): ' + byName.map(function (s) { return s.id; }).join(', ') };
    }
    return { error: 'no terminal with id or name "' + key + '" (use terminal_list -- it may have been closed, or old history pruned)' };
  }

  // A real "user@host:cwd $" look (a user request) instead of a bare cwd --
  // login comes from window.AiChatCurrentUserLogin (this Redmine account's
  // own login, set once by index.html.erb), host is a fixed, made-up label
  // ("redmine.bash-emu") since this sandbox has no real hostname of its own.
  function promptText(session) {
    if (session.repl) { return session.repl.promptText(); }
    if (session.heredocBuf) { return '> '; }
    // Default PS1 (ported from floating-assistant.js ee5fc0303): \u@\h:\w\$ with /work shown as ~,
    // user@host in bold green, the path in bold blue. The user part keeps this account's login.
    var login = window.AiChatCurrentUserLogin || 'user';
    var home = '/work', cwd = String(session.cwd || '/');
    var shown = cwd === home ? '~' : (cwd.indexOf(home + '/') === 0 ? '~' + cwd.slice(home.length) : cwd);
    return '\x1b[01;32m' + login + '@wasm\x1b[00m:\x1b[01;34m' + shown + '\x1b[00m$ ';
  }

  function writePrompt(session) {
    if (session.ended) { return; }
    session.drawnRow = 0;
    if (session.repl) { session.term.write(promptText(session)); return; }
    session.term.write('\r\n' + promptText(session));
  }

  function writeOutput(session, text) {
    if (session._mute) { return; }                                   // the front part of a pipe
    session.term.write(text);
    if (typeof session.term.scrollToBottom === 'function') { session.term.scrollToBottom(); }
  }

  // ============================================================
  // §6 cd -- see the reference's own extensive comment on WHY this needs
  // JS-side tracking (every runtime.run() call is a brand-new, stateless
  // WASM instance; busybox's own cd only ever affects that one call).
  // Ported verbatim: runs a REAL "cd <old> ; cd <target> && pwd" inside the
  // sandbox (busybox's own path/".." resolution is the authority), reads
  // the printed absolute path back into session.cwd.
  // ============================================================
  function terminalCd(session, target) {
    target = terminalExpandTilde(target);
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime).then(function (fsStore) {
        return hydrateReferencedFapMounts(session, fsStore, target).then(function () { return fsStore; });
      });
    }).then(function (fsStore) {
      var script = 'cd ' + shQuote(session.cwd) + ' 2>/dev/null; cd ' + shQuote(target) + ' && pwd';
      return ensureBashWasmLoaded().then(function (runtime) {
        return runtime.run({ command: script, fs: fsStore, wasm: runtime.wasmBytes.slice(0), inline: true, env: getSandboxTzEnv() });
      }).then(function (result) {
        if (result.exitCode === 0 && result.stdout.trim()) {
          session.cwd = result.stdout.trim();
          return { ok: true, cwd: session.cwd };
        }
        var msg = 'cd: ' + target + ': no such directory';
        session.term.write('\x1b[31m' + msg + '\x1b[0m\r\n');
        return { ok: false, error: msg };
      });
    }, function (err) {
      var msg = String((err && err.message) || err);
      session.term.write('\x1b[31m' + msg + '\x1b[0m\r\n');
      return { ok: false, error: msg };
    });
  }

  function terminalWhich(session, argsText) {
    var names = String(argsText || '').trim().split(/\s+/).filter(Boolean);
    if (!names.length) { session.term.write('usage: which <command...>\r\n'); return; }
    names.forEach(function (name) {
      if (TERMINAL_SHELL_BUILTINS.indexOf(name) !== -1) {
        session.term.write(name + ': shell builtin (intercepted in JS)\r\n');
      } else if (TERMINAL_PROGRAM_BUNDLES[name]) {
        session.term.write(name + ': terminal program bundle\r\n');
      } else if (TERMINAL_BUILD_COMMANDS.indexOf(name) !== -1) {
        session.term.write(name + ': build tool (toolwire/build_host.js)\r\n');
      } else if (TERMINAL_BUSYBOX_APPLETS.indexOf(name) !== -1) {
        session.term.write(name + ': busybox applet\r\n');
      } else if (SANDBOX_COMMAND_REGISTRY[name]) {
        session.term.write(name + ': sandbox engine (' + SANDBOX_COMMAND_REGISTRY[name] + ', downloaded on first use)\r\n');
      } else {
        session.term.write(name + ': not found\r\n');
      }
    });
  }

  function terminalChmod(session, argsText) {
    var parts = String(argsText || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) { session.term.write('usage: chmod <mode> <file...>\r\n'); return Promise.resolve(); }
    var mode = parts[0];
    var targets = parts.slice(1);
    var grants = /^\+?x$/.test(mode) || /^[augo]*\+.*x/.test(mode) ||
      (/^[0-7]{3,4}$/.test(mode) && mode.split('').some(function (d) { return Number(d) % 2 === 1; }));
    var revokes = /^-x$/.test(mode) || /^[augo]*-.*x/.test(mode);
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime);
    }).then(function (fsStore) {
      session.execMarks = session.execMarks || {};
      // chmod is ours, not the shell's: * and ? in the last part of a name are filled in here (no match: the pattern itself, as a shell does)
      targets = targets.reduce(function (all, target) {
        var m = /^(.*\/)?([^\/]*[*?][^\/]*)$/.exec(target), names = [];
        if (!m) { return all.concat(target); }
        var like = new RegExp('^' + m[2].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
        try { names = fsStore.readdirSync(resolvePath(session.cwd, m[1] || '.')); } catch (e) { /* no such folder: told below */ }
        names = names.map(function (n) { return typeof n === 'string' ? n : n.name; }).filter(function (n) { return like.test(n) && (n[0] !== '.' || m[2][0] === '.'); }).sort();
        return all.concat(names.length ? names.map(function (n) { return (m[1] || '') + n; }) : target);
      }, []);
      targets.forEach(function (target) {
        var abs = resolvePath(session.cwd, target);
        try { fsStore.statSync(abs); } catch (e) { session.term.write('\x1b[31mchmod: ' + target + ': no such file\x1b[0m\r\n'); return; }
        if (revokes) { delete session.execMarks[abs]; } else if (grants) { session.execMarks[abs] = true; }
      });
    }, function (err) { session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n'); });
  }

  // ============================================================
  // §5.4 Real WASM shell execution -- both leaves below delegate to the
  // real shell control-flow parser + async executor (§18, defined later
  // in this file but callable here via normal JS function hoisting)
  // instead of each doing their own one-shot runtime.run() call, so a
  // for/while/until/if construct (or a virtual command like `sleep`
  // buried inside one) works correctly whether typed directly at the
  // prompt or executed from a script file's own text.
  // ============================================================
  function runTerminalShellLine(session, line) {
    return terminalRunShellText(session, line, {}, 'keyboard');
  }

  function terminalRunScriptFile(session, filename, argsText) {
    var fsStoreRef;
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime);
    }).then(function (fsStore) {
      fsStoreRef = fsStore;
      return hydrateReferencedFapMounts(session, fsStore, filename);
    }).then(function () {
      var abs = resolvePath(session.cwd, filename);
      if (terminalIsWasmAt(fsStoreRef, abs)) { return terminalRunWasmProgram(session, fsStoreRef, abs, argsText, null); }
      var text;
      try {
        var stat = fsStoreRef.statSync(abs);
        var buf = new Uint8Array(stat.size);
        fsStoreRef.readSync(abs, buf, 0, stat.size);
        text = new TextDecoder('utf-8').decode(buf);
      } catch (e) {
        session.term.write('\x1b[31mbash: ' + filename + ': no such file\x1b[0m\r\n');
        return;
      }
      return hydrateReferencedFapMounts(session, fsStoreRef, text).then(function () {
        var args = String(argsText || '').trim().split(/\s+/).filter(Boolean);
        var setArgs = args.length ? 'set -- ' + args.map(shQuote).join(' ') + '; ' : '';
        return terminalRunShellText(session, setArgs + text, {});
      });
    }, function (err) { session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n'); });
  }

  // ============================================================
  // §17 Python (Pyodide) -- registered as a REAL wasi-sh host builtin (per
  // the user's own suggested architecture: "讓bash emulator可以註冊bin
  // 資料夾的檔案，讓該檔案可以被外面js engine handle"), not a whole-line
  // JS-intercepted virtual command like ask-ai-chat below. This matters:
  // busybox's own shell parser calls back into a registered builtin by
  // name wherever it appears, so "echo hi; python foo.py; echo done"
  // composes correctly with real ;-chaining/pipes/redirects for free --
  // no separate compound-line-splitting logic needed for THIS command
  // (unlike ask-ai-chat, which genuinely cannot be a host builtin -- see
  // that section's own comment on why).
  //
  // pyodide.js itself is loaded from its own official CDN rather than
  // vendored -- this plugin's usual "never a CDN, everything vendored"
  // rule is for actual JS LIBRARY code (xterm.js, wasi-sh); a multi-
  // hundred-MB language runtime + stdlib is closer to Whisper/Kokoro's own
  // already-established pattern (ai_chat_whisper_worker.js/
  // ai_chat_tts_worker.js pull their models from HuggingFace on demand,
  // never committed to this git repo) -- same reasoning applied here.
  // Live-verified this exact CDN URL + loadPyodide()/runPython()/FS/
  // setStdout API shape actually works in a real browser before writing
  // any of the code below (same "prove the risky part first" discipline
  // this session already used for the pdf.js/Whisper worker fixes).
  // ============================================================
  var PYODIDE_VERSION = '0.26.4';
  var PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v' + PYODIDE_VERSION + '/full/';
  var pyodideInstance = null;
  var pyodideLoadPromise = null;

  // Pyodide has no sockets (and ships without ssl), so Python's own
  // urllib/http.client cannot reach the network -- `urllib.request.urlopen(
  // 'https://...')` raises "unknown url type: https". This patch routes every
  // http.client connection through the same server-side proxy curl/wget use
  // (window.AiChatTerminalNetSync, a synchronous call, since runPython itself
  // is synchronous), so ordinary urllib code works unchanged. `requests` is a
  // separate package and is not covered.
  var PY_NETWORK_PATCH = [
    "import io, json, base64, http, http.client as _hc",
    "try:",
    "    import ssl as _ssl",
    "except Exception:",
    "    _ssl = None",
    "import urllib.request",
    "import js",
    "",
    "class _AiChatSock:",
    "    def __init__(self, data=b''):",
    "        self._f = io.BytesIO(data)",
    "    def makefile(self, *a, **k):",
    "        return self._f",
    "    def close(self):",
    "        pass",
    "    def settimeout(self, t):",
    "        pass",
    "    def sendall(self, d):",
    "        pass",
    "",
    "def _aichat_insecure(conn):",
    "    ctx = getattr(conn, '_context', None)",
    "    try:",
    "        return bool(ctx is not None and _ssl is not None and ctx.verify_mode == _ssl.CERT_NONE)",
    "    except Exception:",
    "        return False",
    "",
    "def _aichat_connect(self):",
    "    self.sock = None",
    "",
    "def _aichat_send(self, data):",
    "    buf = getattr(self, '_aichat_buf', None)",
    "    if buf is None:",
    "        buf = self._aichat_buf = []",
    "    if hasattr(data, 'read'):",
    "        data = data.read()",
    "    elif not isinstance(data, (bytes, bytearray)):",
    "        data = b''.join(bytes(c) for c in data)",
    "    buf.append(bytes(data))",
    "",
    "def _aichat_getresponse(self):",
    "    raw = b''.join(getattr(self, '_aichat_buf', None) or [])",
    "    self._aichat_buf = []",
    "    head, _, body = raw.partition(b'\\r\\n\\r\\n')",
    "    lines = head.decode('iso-8859-1').split('\\r\\n')",
    "    method, target, _v = lines[0].split(' ', 2)",
    "    headers = {}",
    "    for ln in lines[1:]:",
    "        k, _, v = ln.partition(':')",
    "        if k.strip():",
    "            headers[k.strip()] = v.strip()",
    "    https = _ssl is not None and isinstance(self, getattr(_hc, 'HTTPSConnection', ()))",
    "    default_port = 443 if https else 80",
    "    netloc = self.host if self.port == default_port else '%s:%s' % (self.host, self.port)",
    "    url = '%s://%s%s' % ('https' if https else 'http', netloc, target)",
    "    req = {'url': url, 'method': method, 'headers': headers, 'follow': False, 'insecure': _aichat_insecure(self)}",
    "    if body:",
    "        req['body_base64'] = base64.b64encode(body).decode('ascii')",
    "    if getattr(self, 'timeout', None) and isinstance(self.timeout, (int, float)):",
    "        req['timeout'] = int(self.timeout)",
    "    res = json.loads(js.AiChatTerminalNetSync(json.dumps(req)))",
    "    if not res.get('ok'):",
    "        err = str(res.get('error') or 'request failed')",
    "        if 'SSL' in err or 'certificate' in err.lower():",
    "            err += ' (the server-side proxy could not verify the TLS certificate; pass context=ssl._create_unverified_context() to skip verification)'",
    "        raise OSError(err)",
    "    status = int(res['status'])",
    "    try:",
    "        reason = http.HTTPStatus(status).phrase",
    "    except ValueError:",
    "        reason = ''",
    "    out = ['HTTP/1.1 %d %s' % (status, reason)]",
    "    for k, v in (res.get('headers') or {}).items():",
    "        if k.lower() in ('transfer-encoding', 'content-length', 'content-encoding', 'connection'):",
    "            continue",
    "        out.append('%s: %s' % (k, v))",
    "    payload = base64.b64decode(res.get('body_base64') or '')",
    "    out.append('Content-Length: %d' % len(payload))",
    "    out.append('Connection: close')",
    "    data = ('\\r\\n'.join(out) + '\\r\\n\\r\\n').encode('iso-8859-1') + payload",
    "    resp = _hc.HTTPResponse(_AiChatSock(data), method=method)",
    "    resp.begin()",
    "    return resp",
    "",
    "for _cls in [_hc.HTTPConnection] + ([_hc.HTTPSConnection] if hasattr(_hc, 'HTTPSConnection') else []):",
    "    _cls.connect = _aichat_connect",
    "    _cls.send = _aichat_send",
    "    _cls.getresponse = _aichat_getresponse"
  ].join('\n');

  // Pyodide ships without _multiprocessing (and cannot start threads), so
  // multiprocessing.Pool / Process / Queue and concurrent.futures' process and
  // thread executors would all raise at construction. This replaces them with
  // serial stand-ins that run every task in order in the same interpreter --
  // correct results, no speedup (as HELP_TEXT says).
  var PY_PARALLEL_PATCH = [
    "import sys, types, queue, os",
    "import multiprocessing as _mp",
    "import multiprocessing.pool as _mpp",
    "import multiprocessing.context as _mpc",
    "import concurrent.futures as _cf",
    "",
    "class _SerialAsyncResult:",
    "    def __init__(self, func, args, kwds, callback=None, error_callback=None):",
    "        self._exc = None",
    "        self._value = None",
    "        try:",
    "            self._value = func(*args, **(kwds or {}))",
    "            if callback:",
    "                callback(self._value)",
    "        except BaseException as e:",
    "            self._exc = e",
    "            if error_callback:",
    "                error_callback(e)",
    "    def get(self, timeout=None):",
    "        if self._exc is not None:",
    "            raise self._exc",
    "        return self._value",
    "    def wait(self, timeout=None):",
    "        pass",
    "    def ready(self):",
    "        return True",
    "    def successful(self):",
    "        return self._exc is None",
    "",
    "class _SerialPool:",
    "    \"\"\"multiprocessing.Pool stand-in: Pyodide has no processes/_multiprocessing,",
    "    so every task runs one after another in this same interpreter.\"\"\"",
    "    def __init__(self, processes=None, initializer=None, initargs=(), maxtasksperchild=None, context=None):",
    "        self._processes = processes or 1",
    "        if initializer:",
    "            initializer(*initargs)",
    "    def apply(self, func, args=(), kwds=None):",
    "        return func(*args, **(kwds or {}))",
    "    def apply_async(self, func, args=(), kwds=None, callback=None, error_callback=None):",
    "        return _SerialAsyncResult(func, args, kwds, callback, error_callback)",
    "    def map(self, func, iterable, chunksize=None):",
    "        return [func(x) for x in iterable]",
    "    def map_async(self, func, iterable, chunksize=None, callback=None, error_callback=None):",
    "        return _SerialAsyncResult(lambda: [func(x) for x in iterable], (), None, callback, error_callback)",
    "    def starmap(self, func, iterable, chunksize=None):",
    "        return [func(*a) for a in iterable]",
    "    def starmap_async(self, func, iterable, chunksize=None, callback=None, error_callback=None):",
    "        return _SerialAsyncResult(lambda: [func(*a) for a in iterable], (), None, callback, error_callback)",
    "    def imap(self, func, iterable, chunksize=1):",
    "        return (func(x) for x in iterable)",
    "    imap_unordered = imap",
    "    def close(self):",
    "        pass",
    "    def terminate(self):",
    "        pass",
    "    def join(self):",
    "        pass",
    "    def __enter__(self):",
    "        return self",
    "    def __exit__(self, *exc):",
    "        self.terminate()",
    "",
    "class _SerialProcess:",
    "    def __init__(self, group=None, target=None, name=None, args=(), kwargs=None, *, daemon=None):",
    "        self._target = target",
    "        self._args = args",
    "        self._kwargs = kwargs or {}",
    "        self.name = name or 'SerialProcess'",
    "        self.daemon = daemon",
    "        self.exitcode = None",
    "        self.pid = os.getpid()",
    "    def run(self):",
    "        if self._target:",
    "            self._target(*self._args, **self._kwargs)",
    "    def start(self):",
    "        try:",
    "            self.run()",
    "            self.exitcode = 0",
    "        except SystemExit as e:",
    "            self.exitcode = e.code or 0",
    "        except BaseException:",
    "            import traceback",
    "            traceback.print_exc()",
    "            self.exitcode = 1",
    "    def join(self, timeout=None):",
    "        pass",
    "    def is_alive(self):",
    "        return False",
    "    def terminate(self):",
    "        pass",
    "    def kill(self):",
    "        pass",
    "",
    "class _SerialExecutor(_cf.Executor):",
    "    \"\"\"Process/ThreadPoolExecutor stand-in: submit() runs the call immediately.\"\"\"",
    "    def __init__(self, max_workers=None, *a, **k):",
    "        self._max_workers = max_workers or 1",
    "    def submit(self, fn, /, *args, **kwargs):",
    "        f = _cf.Future()",
    "        try:",
    "            f.set_result(fn(*args, **kwargs))",
    "        except BaseException as e:",
    "            f.set_exception(e)",
    "        return f",
    "    def shutdown(self, wait=True, *, cancel_futures=False):",
    "        pass",
    "",
    "def _serial_pool_factory(*a, **k):",
    "    return _SerialPool(*a, **k)",
    "",
    "_mp.Pool = _serial_pool_factory",
    "_mpp.Pool = _SerialPool",
    "_mpp.ThreadPool = _SerialPool",
    "_mpc.BaseContext.Pool = lambda self, *a, **k: _SerialPool(*a, **k)",
    "_mp.Process = _SerialProcess",
    "_mpc.BaseContext.Process = _SerialProcess",
    "_mp.Queue = queue.Queue",
    "_mp.SimpleQueue = queue.Queue",
    "_mp.cpu_count = lambda: os.cpu_count() or 1",
    "_cf.ProcessPoolExecutor = _SerialExecutor",
    "_cf.ThreadPoolExecutor = _SerialExecutor"
  ].join('\n');

  // desktop-app 的 multiprocessing 工作者池（照抄 floating-assistant.js 的 MP-METHODS，外掛版見 ai_chat_mp_bridge.js）：
  // 依序載入 mp_core、faMpWorkerMain、bridge；取得 pybridge/fa_mp_worker.py 與 fa_mp_shim.py 原文後裝進這個 Pyodide。
  // 任一步失敗就 reject，呼叫端退回序列版（PY_PARALLEL_PATCH）。
  function installMultiprocessingPool(py) {
    var P = window.AiChatPython, base = P && P.assetBase ? P.assetBase() : '';
    if (!base) { return Promise.reject(new Error(/^zh/i.test(document.documentElement.lang || '') ? '外掛資產路徑不可用' : 'Plugin asset path is not available')); }
    function fetchText(rel) {
      return fetch(base + rel, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) { throw new Error('HTTP ' + r.status + ' ' + rel); }
        return r.text();
      });
    }
    return loadScriptOnce(base + 'javascripts/ai_chat_gpu_mp_core.js')
      .then(function () { return loadScriptOnce(base + 'javascripts/ai_chat_mp_pool.js'); })
      .then(function () { return loadScriptOnce(base + 'javascripts/ai_chat_mp_bridge.js'); })
      .then(function () { return Promise.all([fetchText('pybridge/fa_mp_worker.py'), fetchText('pybridge/fa_mp_shim.py')]); })
      .then(function (src) {
        if (!window.AiChatMpBridge) { throw new Error(/^zh/i.test(document.documentElement.lang || '') ? 'AiChatMpBridge 未載入' : 'AiChatMpBridge is not loaded'); }
        window.AiChatMpBridge.create({ indexURL: PYODIDE_INDEX_URL, workerPy: src[0], shimPy: src[1], maxWorkers: 8 }).install(py);
      });
  }

  // The browser's copy of the large files (spe_assets.js of redmine_sharepoint_editors, when that plugin is there); null without it
  var assetsCachePromise = null;
  function assetsHome() {
    // the terminal of a project (redmine_sharepoint_editors) knows the addresses of the programs only
    var P = window.AiChatPython, base = (P && P.assetBase ? P.assetBase() : '') || (window.AiChatTerminalAssetUrls || {}).xtermJs || '', i = base.indexOf('plugin_assets/');
    return i < 0 ? '' : new URL(base.slice(0, i), window.location.href).href;
  }
  function assetsCache() {
    if (window.SpeAssets) { return Promise.resolve(window.SpeAssets); }
    var home = assetsHome(), none = function () { return window.SpeAssets || null; };
    return assetsCachePromise || (assetsCachePromise = home ? loadScriptOnce(home + 'plugin_assets/redmine_sharepoint_editors/javascripts/spe_assets.js').then(none, none) : Promise.resolve(null));
  }
  // `assets status | fetch | pull | log | gc`: the browser's copy of compilers, headers and libraries, compared with the server like a git clone
  function terminalAssets(session, argsText) {
    var ac = typeof AbortController !== 'undefined' ? new AbortController() : { signal: undefined, abort: function () {} };
    var work = assetsCache().then(function (A) {
      if (!A) { return { exit_code: 1, stdout: '', stderr: 'assets: not available on this server (it comes with the plugin redmine_sharepoint_editors)\n' }; }
      return A.command(assetsHome(), shellSplitWords(argsText || ''), { signal: ac.signal, progress: function (t) { session.term.write('\r\x1b[2K\x1b[2m' + t + '\x1b[0m'); } }).then(function (r) { session.term.write('\r\x1b[2K'); return r; });
    });
    return terminalAbortable(session, work, function () { ac.abort(); });
  }

  function ensurePyodideLoaded() {
    if (pyodideInstance) { return Promise.resolve(pyodideInstance); }
    if (pyodideLoadPromise) { return pyodideLoadPromise; }
    pyodideLoadPromise = assetsCache().then(function (A) { if (A) { A.shim(window); } return loadScriptOnce(PYODIDE_INDEX_URL + 'pyodide.js'); }).then(function () {
      return window.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
    }).then(function (py) {
      // `ssl` first, so urllib.request builds its HTTPSHandler when the patch
      // below imports it; best-effort -- plain http still works without it.
      return py.loadPackage('ssl').catch(function () { /* https just stays unavailable */ }).then(function () { return py; });
    }).then(function (py) {
      try { py.runPython(PY_NETWORK_PATCH); } catch (e) { if (window.console) { console.warn('python network patch failed', e); } }
      // 先裝 desktop-app 的 multiprocessing 工作者池（ai_chat_mp_bridge.js）；裝不上才退回序列版 PY_PARALLEL_PATCH
      return installMultiprocessingPool(py).then(function () { return py; }, function (err) {
        if (window.console) { console.warn('multiprocessing worker pool unavailable, using the serial shim', err); }
        try { py.runPython(PY_PARALLEL_PATCH); } catch (e) { if (window.console) { console.warn('python parallel patch failed', e); } }
        return py;
      });
    }).then(function (py) {
      pyodideInstance = py;
      return py;
    }, function (err) {
      pyodideLoadPromise = null;
      throw err;
    });
    return pyodideLoadPromise;
  }

  // Ported from the reference's own FA_PY_RUN_PRELUDE/POSTLUDE: makes
  // `python script.py` behave like a real interpreter invocation
  // (cwd=/work, the script's own directory added to sys.path so a sibling
  // `import calc` resolves), and clears any /work-sourced module from
  // sys.modules on every call so re-running a script after editing it
  // never shows stale cached behavior -- a real bug the reference's own
  // comment documents hitting once.
  var PY_RUN_PRELUDE = [
    'import sys, os, importlib, json',
    'sys.argv = json.loads(__fa_argv_json)',
    "os.makedirs('/work', exist_ok=True)",
    "os.chdir('/work')",
    "_d = os.path.dirname(__fa_script_abs) or '/work'",
    "for _p in (_d, '/work'):",
    "    if _p not in sys.path:",
    '        sys.path.insert(0, _p)',
    'for _n, _m in list(sys.modules.items()):',
    "    _f = getattr(_m, '__file__', None) or ''",
    "    if _f.startswith('/work/'):",
    '        del sys.modules[_n]',
    'importlib.invalidate_caches()',
    '__file__ = __fa_script_abs'
  ].join('\n');

  var PY_RUN_POSTLUDE = [
    'import sys, importlib',
    "sys.argv = ['']",
    'for _n, _m in list(sys.modules.items()):',
    "    _f = getattr(_m, '__file__', None) or ''",
    "    if _f.startswith('/work/'):",
    '        del sys.modules[_n]',
    'importlib.invalidate_caches()'
  ].join('\n');

  // A flat, /work-only bridge between the sandbox's own memoryFs (ctx.fs,
  // scoped read/write per wasi-sh's hostFs contract) and pyodide.FS
  // (Emscripten MEMFS) -- deliberately NOT a recursive whole-tree sync.
  // /work is this whole terminal subsystem's own conventional single
  // scratch directory; a script importing a SIBLING module in /work works,
  // one nested in a subdirectory does not -- a documented scope limit for
  // this first pass, not an oversight. Runs before AND after every call:
  // the terminal `python` builtin and the separate (not yet built)
  // `python_execute` AI tool share ONE Pyodide instance/pyodide.FS, so
  // each call must not see the other's leftover /work files, matching the
  // reference's own explicit warning about this exact hazard.
  function pyBridgeCopyIn(ctx, py) {
    py.FS.mkdirTree('/work');
    (ctx.fs.list('/work') || []).forEach(function (name) {
      var st = ctx.fs.stat('/work/' + name);
      if (!st || st.type === 'dir') { return; }
      var bytes = ctx.fs.read('/work/' + name);
      if (bytes) { py.FS.writeFile('/work/' + name, bytes); }
    });
  }

  function pyBridgeCopyOutAndClear(ctx, py) {
    var names = py.FS.readdir('/work').filter(function (n) { return n !== '.' && n !== '..'; });
    names.forEach(function (name) {
      var st = py.FS.stat('/work/' + name);
      if (py.FS.isDir(st.mode)) { return; }
      var bytes = py.FS.readFile('/work/' + name);
      ctx.fs.write('/work/' + name, bytes);
      py.FS.unlink('/work/' + name);
    });
  }

  // The actual host builtin -- MUST be synchronous (wasi-sh's own
  // documented constraint: its return value becomes $? directly, no
  // await possible), which is exactly why this calls py.runPython (sync)
  // and never py.runPythonAsync. Supports `python script.py [args...]`
  // and `python -c "code" [args...]`; anything else is a usage error.
  // ---- packages for the terminal's python / pip --------------------------------------------------------------------------------------------------------
  // runPython is synchronous, so packages are installed HERE, before the command runs (this step is asynchronous): `pip install X` / `python -m pip install X` -> micropip, and the imports of the
  // script a `python file.py` line is about to run (and of the .py files beside it) -> python-docx etc. by micropip, the Pyodide-built ones (numpy, lxml, Pillow ...) by loadPackagesFromImports.
  var PYPI_FOR_IMPORT = { docx: 'python-docx', pptx: 'python-pptx', openpyxl: 'openpyxl', fpdf: 'fpdf2', reportlab: 'reportlab' };
  var pipReport = [];
  // every package pip installed in this page (kept across runs): `python` passes them to its worker, which installs them with micropip
  var terminalInstalledPackages = [];
  // our own modules (fa_tools, fa_redmine, ...) are in every Python here already; PyPI is never asked for these names, somebody else could own them there (same rule: ai_chat_python_worker.js)
  var OWN_MODULE = /^(fa[_-][a-z0-9_-]+|gl3d|gui|guitpl[a-z0-9_]*|gerrit|python-gerrit(-api)?|pygerrit2|(python-)?jenkins|testlink(-api-python-client)?|redminelib|python-redmine|mwclient)$/i;
  function micropipInstall(py, names) {
    names = names.filter(function (n) { var own = OWN_MODULE.test(String(n).split(/[<>=!~\[; ]/)[0]); if (own) { pipReport.push({ name: n, ok: true }); } return !own; });
    var todo = names.filter(function (n, i) { return n && names.indexOf(n) === i; });
    if (!todo.length) { return Promise.resolve(); }
    return py.loadPackage('micropip').then(function () {
      var mp = py.pyimport('micropip');
      return todo.reduce(function (chain, n) {
        return chain.then(function () {
          return mp.install(n).then(function () {
            pipReport.push({ name: n, ok: true });
            if (terminalInstalledPackages.indexOf(n) < 0) { terminalInstalledPackages.push(n); }
          }, function (e) { pipReport.push({ name: n, ok: false, error: String((e && e.message) || e).split('\n').slice(-1)[0] }); });
        });
      }, Promise.resolve());
    });
  }
  var gpuPrepLines = [];
  function preparePythonPackages(text, prep) {
    var py = pyodideInstance, want = [], sources = [String(text || '')].concat((prep && prep.session && prep.session.heredocBodies) || []);
    pipReport = [];
    var re = /(?:^|[\s;&|(])(?:pip3?|python3?\s+-m\s+pip)\s+install\s+([^;&|\n)]*)/g, m;
    while ((m = re.exec(text))) { m[1].split(/\s+/).forEach(function (a) { if (a && a.charAt(0) !== '-') { want.push(a.replace(/^["']|["']$/g, '')); } }); }
    var reading = Promise.resolve();
    if (prep && prep.session && prep.fsStore) {
      var rp = /(?:^|[\s;&|(])python3?\s+(?!-)([^\s;&|)]+\.py)\b/g;
      while ((m = rp.exec(text))) {
        (function (rel) {
          reading = reading.then(function () {
            var abs = resolvePath(prep.session.cwd, rel), dir = abs.replace(/\/[^/]*$/, '') || '/';
            try { sources.push(new TextDecoder().decode(sandboxFileBytes(prep.fsStore, abs))); } catch (e) { return; }
            try { prep.fsStore.readdirSync(dir).forEach(function (n) { if (/\.py$/.test(n) && dir + '/' + n !== abs) { try { sources.push(new TextDecoder().decode(sandboxFileBytes(prep.fsStore, dir + '/' + n))); } catch (e2) { /* skip */ } } }); } catch (e3) { /* no listing */ }
          });
        })(m[1]);
      }
    }
    return reading.then(function () {
      var all = sources.join('\n');
      Object.keys(PYPI_FOR_IMPORT).forEach(function (mod) { if (new RegExp('^\\s*(?:from|import)\\s+' + mod + '\\b', 'm').test(all)) { want.push(PYPI_FOR_IMPORT[mod]); } });
      var native = py.loadPackagesFromImports(all).catch(function () { /* not a Pyodide package */ });
      native = native.then(function () {
        // CUDA compatibility shims (numba / cupy / torch / pycuda): only a script that imports one pays for it (assets/pybridge/gpu, ai_chat_gpu_py.js). The visible lines go to this run's stderr.
        gpuPrepLines = [];
        if (!window.AiChatGpuPy) { return null; }
        return window.AiChatGpuPy.prepare(py, all, { base: (window.AiChatTerminalAssetUrls || {}).gpuPyBase || '' }).then(function (r) { gpuPrepLines = (r && r.lines) || []; }, function (e) { gpuPrepLines = [(/^zh/i.test(document.documentElement.lang || '') ? '[fa-bridge] CUDA 相容層：執行前準備失敗（' + String((e && e.message) || e) + '）' : '[fa-bridge] CUDA compatibility layer: preparation before the run failed (' + String((e && e.message) || e) + ')')]; });
      });
      return native.then(function () { return want.some(function (n) { return /python-docx|python-pptx/.test(n); }) ? py.loadPackage('lxml').catch(function () {}) : null; }).then(function () { return micropipInstall(py, want); });
    });
  }
  function runPipBuiltin(ctx) {
    var enc = function (t) { return new TextEncoder().encode(t); };
    var argv = ctx.argv.slice(1);
    if (argv[0] !== 'install') {
      ctx.stderr(enc('pip: only "pip install <package>" exists here (Python runs in the browser; packages come from PyPI through micropip)\n'));
      return argv[0] === 'list' || argv[0] === 'show' ? 0 : 2;
    }
    var names = argv.slice(1).filter(function (a) { return a.charAt(0) !== '-'; });
    var code = 0;
    names.forEach(function (n) {
      var r = pipReport.filter(function (x) { return x.name === n.replace(/^["']|["']$/g, ''); })[0];
      if (r && r.ok) { ctx.stdout(enc('Successfully installed ' + n + '\n')); } else { ctx.stderr(enc('ERROR: could not install ' + n + (r && r.error ? ': ' + r.error : '') + ' (only pure-Python packages and the ones built for Pyodide can be installed in the browser)\n')); code = 1; }
    });
    return code;
  }

  function runPythonBuiltin(ctx) {
    if (!pyodideInstance) {
      ctx.stderr(new TextEncoder().encode(ctx.argv[0] + ': interpreter not loaded (internal error)\n'));
      return 1;
    }
    var py = pyodideInstance;
    var argv = ctx.argv;
    var isDashC = argv[1] === '-c';
    var code, scriptAbs, pyArgv;
    if (argv[1] === '-') {
      code = new TextDecoder('utf-8').decode(ctx.stdin());
      scriptAbs = '/work/<stdin>';
      pyArgv = ['-'].concat(argv.slice(2));
    } else if (isDashC) {
      code = argv[2] || '';
      scriptAbs = '/work/<stdin>';
      pyArgv = ['-c'].concat(argv.slice(3));
    } else {
      var scriptArg = argv[1];
      if (!scriptArg) {
        ctx.stderr(new TextEncoder().encode('usage: ' + argv[0] + ' <script.py> [args...]  or  ' + argv[0] + ' -c "<code>" [args...]\n'));
        return 2;
      }
      scriptAbs = ctx.fs.resolve(scriptArg);
      var bytes = ctx.fs.read(scriptAbs);
      if (!bytes) {
        ctx.stderr(new TextEncoder().encode(argv[0] + ': ' + scriptArg + ': No such file\n'));
        return 127;
      }
      code = new TextDecoder('utf-8').decode(bytes);
      pyArgv = [scriptAbs].concat(argv.slice(2));
    }

    pyBridgeCopyIn(ctx, py);
    var outChunks = [], errChunks = [];
    py.setStdout({ batched: function (s) { outChunks.push(s); } });
    py.setStderr({ batched: function (s) { errChunks.push(s); } });
    if (gpuPrepLines.length) { gpuPrepLines.forEach(function (l) { errChunks.push(l); }); gpuPrepLines = []; }
    if (window.AiChatGpuPy && window.AiChatGpuPy.isReady(py)) { window.AiChatGpuPy.registerScript(py, code); }   // @cuda.jit needs the script text (a string has no file)
    var exitCode = 0;
    try {
      py.globals.set('__fa_argv_json', JSON.stringify(pyArgv));
      py.globals.set('__fa_script_abs', scriptAbs);
      py.globals.set('__fa_src', code);
      py.runPython(PY_RUN_PRELUDE);
      // Same shape as the worker's wrapper (ai_chat_python_worker.js): SystemExit gives the script's real exit code
      // (None or 0 -> 0, int n -> n, anything else is printed to stderr and exits 1); any other exception still
      // reaches the catch below and exits 1.
      py.runPython(
        "__fa_exit = 0\n" +
        "try:\n" +
        "    exec(compile(__fa_src, __fa_script_abs, 'exec'), globals())\n" +
        "except SystemExit as _e:\n" +
        "    _c = _e.code\n" +
        "    __fa_exit = 0 if _c is None else (_c if isinstance(_c, int) else 1)\n" +
        "    if not isinstance(_c, int) and _c is not None: print(_c, file=sys.stderr)\n");
      exitCode = Number(py.globals.get('__fa_exit') || 0);
    } catch (e) {
      errChunks.push(String((e && e.message) || e) + '\n');
      exitCode = 1;
    } finally {
      try { py.runPython(PY_RUN_POSTLUDE); } catch (e) { /* best-effort restore, never masks the real error/exit code above */ }
      pyBridgeCopyOutAndClear(ctx, py);
      py.setStdout({});
      py.setStderr({});
    }
    // setStdout/setStderr's "batched" mode calls back once per completed
    // LINE with the newline already stripped (confirmed live -- a real,
    // observed bug otherwise: "hi"+"4"+"hi2" ran together with no
    // separator when python's own print() output landed mid ;-chained
    // line) -- join with '\n' and restore the trailing one so this reads
    // exactly like real captured stdout/stderr.
    if (outChunks.length) { ctx.stdout(new TextEncoder().encode(outChunks.join('\n') + '\n')); }
    if (errChunks.length) { ctx.stderr(new TextEncoder().encode(errChunks.join('\n') + '\n')); }
    return exitCode;
  }

  // jq-wasm -- a real jq 1.8.2 compiled to wasm (not a semantically-similar
  // JS reimplementation), ESM build, single-file (unlike pyodide.js/
  // fast-xml-parser below, no separate chunk/wasm files to resolve
  // relative to a Blob URL -- so a plain dynamic import() against the CDN
  // url works directly, no loadScriptOnce/global-attach dance needed).
  // `loadJq()` (the module's own export) is async (one-time init); the
  // resulting instance's own `.json(input, filter)` is synchronous, which
  // is exactly why only the ASYNC load is awaited ahead of time in
  // buildTerminalSandboxBuiltins below -- runJqBuiltin/runXqBuiltin
  // themselves must stay synchronous (same wasi-sh host-builtin
  // constraint as runPythonBuiltin above).
  var JQ_WASM_INDEX_URL = 'https://cdn.jsdelivr.net/npm/jq-wasm@3.0.0-jq-1.8.2/dist/browser.mjs';
  var jqInstance = null;
  var jqLoadPromise = null;

  function ensureJqLoaded() {
    if (jqInstance) { return Promise.resolve(jqInstance); }
    if (jqLoadPromise) { return jqLoadPromise; }
    jqLoadPromise = import(/* webpackIgnore: true */ JQ_WASM_INDEX_URL).then(function (mod) {
      return mod.loadJq();
    }).then(function (instance) {
      jqInstance = instance;
      return instance;
    }, function (err) {
      jqLoadPromise = null;
      throw err;
    });
    return jqLoadPromise;
  }

  // fast-xml-parser -- a plain, synchronous, pure-JS UMD build (classic
  // <script>, not ESM), same loadScriptOnce/global-attach pattern as
  // pyodide.js above. `xq` needs BOTH this AND jq-wasm (XML -> plain
  // object via this parser, then the SAME jq filter engine applies to the
  // result) -- buildTerminalSandboxBuiltins below awaits both before
  // registering the `xq` builtin.
  var XML_PARSER_JS_URL = 'https://cdn.jsdelivr.net/npm/fast-xml-parser@5.11.1/lib/fxparser.min.js';
  var xqXmlParserCtor = null;
  var xqXmlParserLoadPromise = null;

  function ensureXqXmlParserLoaded() {
    if (xqXmlParserCtor) { return Promise.resolve(xqXmlParserCtor); }
    if (xqXmlParserLoadPromise) { return xqXmlParserLoadPromise; }
    xqXmlParserLoadPromise = (typeof window.XMLParser === 'function' ? Promise.resolve() : loadScriptOnce(XML_PARSER_JS_URL)).then(function () {
      // A UMD build loaded via a classic <script> tag can still land as an
      // ESM-interop-shaped `{default: ctor}` wrapper rather than a bare
      // global function, depending on how the browser treats the script --
      // same defensive unwrap the reference's own port already needed.
      var ctor = (typeof window.XMLParser === 'function') ? window.XMLParser : (window.XMLParser && window.XMLParser.default);
      if (typeof ctor !== 'function') { throw new Error('XMLParser loaded with an unexpected shape'); }
      xqXmlParserCtor = ctor;
      return ctor;
    }, function (err) {
      xqXmlParserLoadPromise = null;
      throw err;
    });
    return xqXmlParserLoadPromise;
  }

  // Shared by runJqBuiltin/runXqBuiltin: parse input JSON text, apply the
  // filter, format the output per flags. xq's own input is XML text that's
  // already been converted to a plain object and re-JSON.stringify'd by
  // the caller before reaching here, so this one function is the only
  // place either command's actual filter/output-formatting logic lives.
  function applyJqFilterAndWriteOutput(jqInst, inputText, filter, flags, ctx) {
    var parsedInput;
    try {
      parsedInput = flags.slurp
        ? inputText.trim().split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); })
        : JSON.parse(inputText);
    } catch (err) {
      ctx.stderr(new TextEncoder().encode('jq: input is not valid JSON: ' + String((err && err.message) || err) + '\n'));
      return 2;
    }
    var results;
    try {
      results = jqInst.json(parsedInput, filter);
    } catch (err) {
      ctx.stderr(new TextEncoder().encode('jq: ' + String((err && err.message) || err) + '\n'));
      return 3;
    }
    var lines = (Array.isArray(results) ? results : [results]).map(function (v) {
      if (flags.raw && typeof v === 'string') { return v; }
      return flags.compact ? JSON.stringify(v) : JSON.stringify(v, null, 2);
    });
    ctx.stdout(new TextEncoder().encode(lines.length ? lines.join('\n') + '\n' : ''));
    return 0;
  }

  function parseJqStyleArgs(ctx) {
    var argv = ctx.argv.slice(1);
    var flags = { raw: false, compact: false, slurp: false };
    var positional = [];
    argv.forEach(function (a) {
      if (a === '-r' || a === '--raw-output') { flags.raw = true; } else if (a === '-c' || a === '--compact-output') { flags.compact = true; } else if (a === '-s' || a === '--slurp') { flags.slurp = true; } else { positional.push(a); }
    });
    return { flags: flags, positional: positional };
  }

  // jq [-r] [-c] [-s] <filter> [file] -- reads a file argument via ctx.fs,
  // or stdin (e.g. piped from a real busybox command) when no file is
  // given. Only the 3 most common flags are supported (matches the
  // reference's own explicitly-scoped-down first pass); anything else is
  // simply ignored, not rejected.
  function runJqBuiltin(ctx) {
    if (!jqInstance) {
      ctx.stderr(new TextEncoder().encode(ctx.argv[0] + ': interpreter not loaded (internal error)\n'));
      return 1;
    }
    var parsed = parseJqStyleArgs(ctx);
    var filter = parsed.positional[0];
    if (!filter) { ctx.stderr(new TextEncoder().encode('jq: missing filter expression\n')); return 2; }
    var inputText;
    if (parsed.positional[1]) {
      var bytes = ctx.fs.read(parsed.positional[1]);
      if (!bytes) { ctx.stderr(new TextEncoder().encode('jq: ' + parsed.positional[1] + ': No such file\n')); return 2; }
      inputText = new TextDecoder('utf-8').decode(bytes);
    } else {
      inputText = new TextDecoder('utf-8').decode(ctx.stdin());
    }
    return applyJqFilterAndWriteOutput(jqInstance, inputText, filter, parsed.flags, ctx);
  }

  // xq [-r] [-c] [-s] <filter> [file] -- same argument shape as jq, but the
  // input is XML (converted to a plain object via fast-xml-parser first),
  // then reuses jq's own filter/output-formatting logic verbatim -- the
  // only difference from runJqBuiltin is what produces `inputText`.
  function runXqBuiltin(ctx) {
    if (!jqInstance || !xqXmlParserCtor) {
      ctx.stderr(new TextEncoder().encode(ctx.argv[0] + ': interpreter not loaded (internal error)\n'));
      return 1;
    }
    var parsed = parseJqStyleArgs(ctx);
    var filter = parsed.positional[0];
    if (!filter) { ctx.stderr(new TextEncoder().encode('xq: missing filter expression\n')); return 2; }
    var xmlText;
    if (parsed.positional[1]) {
      var bytes = ctx.fs.read(parsed.positional[1]);
      if (!bytes) { ctx.stderr(new TextEncoder().encode('xq: ' + parsed.positional[1] + ': No such file\n')); return 2; }
      xmlText = new TextDecoder('utf-8').decode(bytes);
    } else {
      xmlText = new TextDecoder('utf-8').decode(ctx.stdin());
    }
    var dataObj;
    try {
      var parser = new xqXmlParserCtor();
      dataObj = parser.parse(xmlText);
    } catch (err) {
      ctx.stderr(new TextEncoder().encode('xq: XML parse failed: ' + String((err && err.message) || err) + '\n'));
      return 1;
    }
    return applyJqFilterAndWriteOutput(jqInstance, JSON.stringify(dataObj), filter, parsed.flags, ctx);
  }

  // `date` cannot be a normal SANDBOX_COMMAND_REGISTRY entry -- confirmed
  // live (matching the reference's own identical finding, DESIGN.run-
  // terminal.md §19.9): a host builtin registered under a name busybox
  // ALREADY has a real applet for is simply never consulted, the real
  // applet always wins. `date`/`date -u`/`date -I` all kept printing
  // busybox's own UTC-only output (confirmed: this vendored busybox
  // build's `date` applet ignores $TZ entirely) even with a host builtin
  // registered as plain 'date'. Fix: register the real implementation
  // under an internal alias no busybox applet could ever collide with,
  // and rewrite bare `date` occurrences (in COMMAND-NAME position only --
  // `echo date`/a quoted "date" string must never be touched) to that
  // alias in the text handed to runtime.run().
  var DATE_BUILTIN_ALIAS = '__ai_chat_date';
  var STRFTIME_DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var STRFTIME_DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var STRFTIME_MON_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var STRFTIME_MON_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function terminalDatePad(n, len) {
    len = len || 2;
    var s = String(Math.abs(n));
    while (s.length < len) { s = '0' + s; }
    return (n < 0 ? '-' : '') + s;
  }

  // JS Date#getTimezoneOffset() is UTC-minus-local in minutes (POSIX-
  // inverted from the +HHMM a human/date(1) expects to read) -- negate it.
  function terminalDateTzOffsetString(d, colon) {
    var mins = -d.getTimezoneOffset();
    var sign = mins < 0 ? '-' : '+';
    var abs = Math.abs(mins);
    return sign + terminalDatePad(Math.floor(abs / 60)) + (colon ? ':' : '') + terminalDatePad(abs % 60);
  }

  function terminalDateDayOfYear(d, utc) {
    var year = utc ? d.getUTCFullYear() : d.getFullYear();
    var mon = utc ? d.getUTCMonth() : d.getMonth();
    var day = utc ? d.getUTCDate() : d.getDate();
    var start = utc ? Date.UTC(year, 0, 1) : new Date(year, 0, 1).getTime();
    var now = utc ? Date.UTC(year, mon, day) : new Date(year, mon, day).getTime();
    return Math.floor((now - start) / 86400000) + 1;
  }

  // Small strftime-subset formatter -- ported from the reference's own
  // equally-scoped _runDateBuiltin (%Y%m%d%H%M%S%a%A%b%B%p%j%n%%%z), using
  // plain JS Date getters -- which are ALREADY in the browser's own local
  // timezone by default (utc=true swaps to the UTC getters instead). This
  // IS the whole fix: no tzdata/IANA database needed at all, the browser
  // already knows its own timezone.
  function terminalFormatStrftime(d, fmt, utc) {
    function get(part) { return utc ? d['getUTC' + part]() : d['get' + part](); }
    var Y = get('FullYear'), Mo = get('Month'), Da = get('Date'), H = get('Hours'), Mi = get('Minutes'), Se = get('Seconds'), Dow = get('Day');
    var out = '';
    for (var i = 0; i < fmt.length; i++) {
      if (fmt.charAt(i) !== '%') { out += fmt.charAt(i); continue; }
      var c = fmt.charAt(++i);
      if (c === 'Y') { out += Y; }
      else if (c === 'm') { out += terminalDatePad(Mo + 1); }
      else if (c === 'd') { out += terminalDatePad(Da); }
      else if (c === 'H') { out += terminalDatePad(H); }
      else if (c === 'M') { out += terminalDatePad(Mi); }
      else if (c === 'S') { out += terminalDatePad(Se); }
      else if (c === 'a') { out += STRFTIME_DAY_ABBR[Dow]; }
      else if (c === 'A') { out += STRFTIME_DAY_FULL[Dow]; }
      else if (c === 'b') { out += STRFTIME_MON_ABBR[Mo]; }
      else if (c === 'B') { out += STRFTIME_MON_FULL[Mo]; }
      else if (c === 'p') { out += H < 12 ? 'AM' : 'PM'; }
      else if (c === 'j') { out += terminalDatePad(terminalDateDayOfYear(d, utc), 3); }
      else if (c === 'n') { out += '\n'; }
      else if (c === '%') { out += '%'; }
      else if (c === 'z') { out += utc ? '+0000' : terminalDateTzOffsetString(d, false); }
      else { out += (c === undefined ? '%' : '%' + c); }
    }
    return out;
  }

  function terminalDateDefaultFormat(d, utc) {
    var offset = terminalDateTzOffsetString(d, false);
    var gmt = utc ? 'GMT' : 'GMT' + offset.replace(/^([+-])0?(\d+)00$/, '$1$2').replace(/^([+-])0?(\d+)(\d{2})$/, '$1$2:$3');
    return terminalFormatStrftime(d, '%a %b %d %H:%M:%S', utc) + ' ' + gmt + ' ' + (utc ? d.getUTCFullYear() : d.getFullYear());
  }

  // usage: date [-u|--utc] [-d|--date <string>] [+FORMAT] [-I|--iso-8601]
  // -- deliberately NOT supported (matches the reference's own equally
  // scoped implementation): -s (set system time, meaningless in a
  // sandbox), -r (file mtime -- this fs has none), the full GNU strftime
  // spec beyond the subset above.
  function runDateBuiltin(ctx) {
    var argv = ctx.argv.slice(1);
    var utc = false, dateArg = null, fmt = null, iso = false;
    for (var i = 0; i < argv.length; i++) {
      var a = argv[i];
      if (a === '-u' || a === '--utc') { utc = true; }
      else if (a === '-I' || a === '--iso-8601') { iso = true; }
      else if (a === '-d' || a === '--date') { dateArg = argv[++i]; }
      else if (a.indexOf('--date=') === 0) { dateArg = a.slice('--date='.length); }
      else if (a.charAt(0) === '+') { fmt = a.slice(1); }
      else {
        ctx.stderr(new TextEncoder().encode('date: unrecognized option \'' + a + '\'\n'));
        return 1;
      }
    }
    var d = dateArg ? new Date(dateArg) : new Date();
    if (isNaN(d.getTime())) {
      ctx.stderr(new TextEncoder().encode('date: invalid date \'' + dateArg + '\'\n'));
      return 1;
    }
    var out;
    if (iso) {
      out = terminalFormatStrftime(d, '%Y-%m-%d', utc) + 'T' + terminalFormatStrftime(d, '%H:%M:%S', utc) + (utc ? '+00:00' : terminalDateTzOffsetString(d, true));
    } else if (fmt !== null) {
      out = terminalFormatStrftime(d, fmt, utc);
    } else {
      out = terminalDateDefaultFormat(d, utc);
    }
    ctx.stdout(new TextEncoder().encode(out + '\n'));
    return 0;
  }

  // Quote/backtick/paren-aware rewrite of bare `date` (command-NAME
  // position only, via the shared scanner's wasCommandStart flag -- so
  // `echo date`/a quoted "date" string is never touched, same "echo
  // done" class of bug this scanner already had to fix once for control
  // keywords) to the alias runDateBuiltin is actually registered under.
  function terminalRewriteDateCommandName(text) {
    var ranges = [];
    terminalScanShellTopLevel(text, function (kind, value, idx, idxEnd, ctrlDepthAfter, wasCommandStart) {
      if (kind === 'word' && wasCommandStart && value === 'date') { ranges.push([idx, idxEnd]); }
    });
    if (!ranges.length) { return text; }
    var out = '';
    var cursor = 0;
    ranges.forEach(function (r) {
      out += text.slice(cursor, r[0]) + DATE_BUILTIN_ALIAS;
      cursor = r[1];
    });
    out += text.slice(cursor);
    return out;
  }

  // Fixed allow-list, matching the reference's own SANDBOX_COMMAND_REGISTRY.
  // Scanned with a word-boundary regex against the ABOUT-TO-RUN script text
  // before every real runtime.run() call, so only engines actually
  // referenced get (asynchronously) loaded -- then a purely SYNCHRONOUS
  // builtins map is handed to run({builtins}), because wasi-sh's
  // host-builtin API refuses an async handler outright (see run.mjs's own
  // resolveBuiltins/hostBuiltins -- a builtin's run() return value is used
  // directly, un-awaited).
  // python / python3 are not here any more: they are virtual commands (terminalPython), the same engine as the AI chat's python_execute
  var SANDBOX_COMMAND_REGISTRY = { pip: 'pyodide', pip3: 'pyodide', jq: 'jq', xq: 'xq', sqlite3: 'sqlite', sqlite: 'sqlite', llc: 'llvm', llink: 'llvm', llcheck: 'llvm', wasmrun: 'llvm' }; // ToolWire: lli / llc / llink / llcheck / wasmrun = ai_chat_llvm.js

  function buildTerminalSandboxBuiltins(scriptText, prep) {
    var text = String(scriptText || '');
    // The date-alias needs no async loading at all (plain JS Date/strftime
    // subset, no CDN engine) -- checked independent of neededKinds below,
    // which only tracks engines that DO need an async load.
    var needsDateAlias = text.indexOf(DATE_BUILTIN_ALIAS) !== -1;
    var needsRc = text.indexOf('_fa_rc ') !== -1;   // restores an exact exit status ($?) after a virtual command, see terminalRunShellBatch
    var neededKinds = {};
    Object.keys(SANDBOX_COMMAND_REGISTRY).forEach(function (name) {
      var re = new RegExp('(^|[\\s;&|()])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)');
      if (re.test(text)) { neededKinds[SANDBOX_COMMAND_REGISTRY[name]] = true; }
    });
    if (!needsDateAlias && !needsRc && !Object.keys(neededKinds).length) { return Promise.resolve(undefined); }
    var loaders = [];
    if (neededKinds.pyodide) { loaders.push(ensurePyodideLoaded().catch(function () { /* engine unavailable -- the builtin below just won't be registered, busybox reports "not found" honestly */ })); }
    // xq needs both engines -- if either fails to load, xq simply won't be
    // registered below (jq can still register independently of xq).
    if (neededKinds.jq || neededKinds.xq) { loaders.push(ensureJqLoaded().catch(function () { /* engine unavailable -- see pyodide's own comment above */ })); }
    if (neededKinds.llvm) { loaders.push(((window.AiChatLlvm && window.AiChatLlvm.ensure) ? window.AiChatLlvm.ensure() : Promise.reject(new Error('ai_chat_llvm.js is not loaded'))).catch(function () { /* engine unavailable -- the llvm builtins below just won't be registered */ })); }
    if (neededKinds.sqlite) { loaders.push(ensureSqliteShellLoaded().catch(function () { /* engine unavailable -- the builtin below just won't be registered */ })); }
    if (neededKinds.xq) { loaders.push(ensureXqXmlParserLoaded().catch(function () { /* engine unavailable -- see pyodide's own comment above */ })); }
    return Promise.all(loaders).then(function () {
      return neededKinds.pyodide && pyodideInstance ? preparePythonPackages(text, prep).catch(function () { /* the command itself reports a missing module */ }) : null;
    }).then(function () {
      var builtins = {};
      if (needsDateAlias) { builtins[DATE_BUILTIN_ALIAS] = runDateBuiltin; }
      if (needsRc) { builtins._fa_rc = function (ctx) { var n = parseInt(ctx.argv[1], 10); return isFinite(n) ? n & 255 : 0; }; }
      Object.keys(SANDBOX_COMMAND_REGISTRY).forEach(function (name) {
        var kind = SANDBOX_COMMAND_REGISTRY[name];
        if (kind === 'pyodide' && pyodideInstance) { builtins[name] = /^pip3?$/.test(name) ? runPipBuiltin : runPythonBuiltin; }
        if (kind === 'jq' && jqInstance) { builtins[name] = runJqBuiltin; }
        if (kind === 'xq' && jqInstance && xqXmlParserCtor) { builtins[name] = runXqBuiltin; }
        if (kind === 'sqlite' && sqliteShellMod) { builtins[name] = runSqliteBuiltin; }
        if (kind === 'llvm' && window.TwLlvm && window.AiChatLlvm) { builtins[name] = window.AiChatLlvm.runBuiltin; }
      });
      return Object.keys(builtins).length ? builtins : undefined;
    });
  }


  // ============================================================
  // sqlite3 -- the real command line shell's behaviour (ai_chat_sqlite_shell.mjs, checked against sqlite3 3.37) on the engine of ai_chat_sqlite.js.
  //   * a database file in the terminal's own file system (/work, /mnt/<label> mirror -- "in memory") is opened as an in-memory database and written back to
  //     that file when the command ends (a builtin like python/jq: synchronous, so it works in pipes and redirects: `echo ".tables" | sqlite3 x.db`)
  //   * an explicit  fap:<label>/<path>  database is opened through the write-back VFS in the engine worker (a plain command or the interactive prompt,
  //     not inside a pipe); the file in the folder is updated when the command ends
  //   * `sqlite3 [options] [file]` with no SQL starts the interactive prompt
  // ============================================================
  var sqliteShellMod = null;
  var sqliteShellPromise = null;

  function ensureSqliteShellLoaded() {
    if (sqliteShellMod) { return Promise.resolve(sqliteShellMod); }
    if (sqliteShellPromise) { return sqliteShellPromise; }
    var Q = window.AiChatSqlite;
    if (!Q || !Q.assetUrl || !window.AiChatSqliteFormat) { return Promise.reject(new Error('the SQLite engine is not loaded')); }
    sqliteShellPromise = Promise.all([
      import(/* webpackIgnore: true */ Q.assetUrl('vendor/sqlite-wasm/index.mjs')),
      import(/* webpackIgnore: true */ Q.assetUrl('ai_chat_sqlite_cells.mjs')),
      import(/* webpackIgnore: true */ Q.assetUrl('ai_chat_sqlite_shell.mjs'))
    ]).then(function (m) {
      return m[0].default({ print: function () {}, printErr: function () {} }).then(function (S) {
        sqliteShellMod = { S: S, cells: m[1], shell: m[2] };
        return sqliteShellMod;
      });
    }, function (err) { sqliteShellPromise = null; throw err; });
    return sqliteShellPromise;
  }

  function sqliteBytesEqual(a, b) {
    if (a.length !== b.length) { return false; }
    for (var i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return false; } }
    return true;
  }

  // fsApi: {resolve(name) -> abs, read(abs) -> Uint8Array|null, write(abs, bytes)}
  function sqliteMemoryEnv(M, fsApi) {
    return {
      openDb: function (name, o) {
        if (/^fap:/i.test(name)) { throw new Error('a "fap:" database cannot be used here (pipes and redirects); run the sqlite3 command on its own'); }
        var isMem = !name || name === ':memory:', abs = isMem ? '' : fsApi.resolve(name), bytes = isMem ? null : fsApi.read(abs);
        var db = M.shell.openMemoryDb(M.S, bytes && bytes.length ? bytes : null, o.readonly);
        var sv = db.selectValue('PRAGMA schema_version'), uv = db.selectValue('PRAGMA user_version'), ai = db.selectValue('PRAGMA application_id');
        if (!isMem && !bytes && !o.readonly) { fsApi.write(abs, new Uint8Array(0)); }       // like the real shell, the file exists as soon as it is opened
        return {
          db: db, path: abs,
          save: function () {
            if (isMem || o.readonly) { return; }
            var changed = M.S.capi.sqlite3_total_changes(db.pointer) > 0 || db.selectValue('PRAGMA schema_version') !== sv || db.selectValue('PRAGMA user_version') !== uv || db.selectValue('PRAGMA application_id') !== ai;
            if (!changed) { return; }
            var out = M.shell.exportDb(M.S, db);
            if (!bytes || !sqliteBytesEqual(out, bytes)) { fsApi.write(abs, out); }
          }
        };
      },
      readFile: function (n) { return fsApi.read(fsApi.resolve(n)); },
      writeFile: function (n, b) { fsApi.write(fsApi.resolve(n), b); }
    };
  }
  function sqliteShellFor(M, env) { return M.shell.createShell({ S: M.S, runCells: M.cells.runCells, format: window.AiChatSqliteFormat.format, env: env }); }

  // the host builtin (synchronous): works for in-memory files, in pipes and redirects
  function runSqliteBuiltin(ctx) {
    var M = sqliteShellMod, enc = new TextEncoder();
    if (!M) { ctx.stderr(enc.encode(ctx.argv[0] + ': engine not loaded (internal error)\n')); return 1; }
    var argv = ctx.argv.slice(1), stdin = ctx.stdin();
    var env = sqliteMemoryEnv(M, { resolve: function (n) { return ctx.fs.resolve(n); }, read: function (abs) { return ctx.fs.read(abs) || null; }, write: function (abs, b) { ctx.fs.write(abs, b); } });
    var text = stdin && stdin.length ? new TextDecoder('utf-8').decode(stdin) : null;
    var r = sqliteShellFor(M, env).run({ argv: argv, stdin: text });
    if (r.stdout) { ctx.stdout(enc.encode(r.stdout)); }
    if (r.stderr) { ctx.stderr(enc.encode(r.stderr)); }
    return r.code;
  }

  function sqliteWriteOut(session, r) {
    if (r.stdout) { session.term.write(r.stdout.replace(/\r?\n/g, '\r\n')); }
    if (r.stderr) { session.term.write('\x1b[31m' + r.stderr.replace(/\r?\n/g, '\r\n') + '\x1b[0m'); }
  }

  // the words of "sqlite3 ..." split like a shell would -> {argv, ref (the fap: word or null), hasSql, readonly}
  function sqliteScanWords(words) {
    var withValue = { '-cmd': 1, '-init': 1, '-separator': 1, '-newline': 1, '-nullvalue': 1, '--cmd': 1, '--init': 1, '--separator': 1, '--newline': 1, '--nullvalue': 1 };
    var positional = [], ref = null, readonly = false;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (withValue[w]) { i++; continue; }
      if (/^--?readonly$/.test(w)) { readonly = true; }
      if (w.charAt(0) === '-' && w.length > 1) { continue; }
      positional.push(w);
    }
    if (positional.length && /^fap:/i.test(positional[0])) { ref = positional[0]; }
    return { positional: positional, ref: ref, hasSql: positional.length > 1, readonly: readonly };
  }

  // One run of `sqlite3 ...` typed on its own line: a fap: database (batch), or the interactive prompt. -> Promise (resolves when a batch ends; for the prompt, once it has started)
  function terminalSqlite(session, words) {
    var scan = sqliteScanWords(words), interactive = !scan.hasSql;
    return ensureSqliteShellLoaded().then(function (M) {
      if (scan.ref) { return sqliteStartFap(session, M, words, scan, interactive); }
      return getSessionFsStore(session).then(function (fsStore) {
        var env = sqliteMemoryEnv(M, {
          resolve: function (n) { return resolvePath(session.cwd, n); },
          read: function (abs) { try { return isDirFs(fsStore, abs) ? null : sandboxFileBytes(fsStore, abs); } catch (e) { return null; } },
          write: function (abs, b) { writeBytesToFs(fsStore, abs, b); }
        });
        var sh = sqliteShellFor(M, env).session(), wantInput = sh.start(words);
        var backend = {
          line: function (l) { sh.line(l); return Promise.resolve(Object.assign(sh.flush(), { quit: sh.quit, pending: sh.pending })); },
          end: function () { if (!sh.quit) { sh.end(); } sh.finish(); return Promise.resolve(sh.flush()); },
          cancel: function () { sh.cancel && sh.cancel(); }
        };
        var first = sh.flush();
        if (!interactive || !wantInput || sh.quit) { sh.finish(); var last = sh.flush(); sqliteWriteOut(session, { stdout: first.stdout + last.stdout, stderr: first.stderr + last.stderr }); return; }
        return sqliteStartRepl(session, backend, first, M.S.capi.sqlite3_libversion() + ' ' + M.S.capi.sqlite3_sourceid(), !scan.positional.length || scan.positional[0] === ':memory:');
      });
    }).then(null, function (err) { session.term.write('\x1b[31msqlite3: ' + String((err && err.message) || err) + '\x1b[0m\r\n'); });
  }

  // one non-interactive run on a fap: database -> {exit_code, stdout, stderr}; the file in the folder is up to date when it resolves
  // the files a shell on a fap: database may read / write (.read .import .output .save): the terminal's own file system
  function sqliteTerminalFs(session) {
    return getSessionFsStore(session).then(function (fsStore) {
      return {
        read: function (name) { var abs = resolvePath(session.cwd, name); try { return isDirFs(fsStore, abs) ? null : sandboxFileBytes(fsStore, abs); } catch (e) { return null; } },
        write: function (name, bytes) { writeBytesToFs(fsStore, resolvePath(session.cwd, name), bytes); return persistSnapshot(session); }
      };
    });
  }

  function sqliteFapBatch(words, session) {
    var scan = sqliteScanWords(words);
    if (!scan.ref) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'sqlite3: a fap: database must be named first (fap:<label>/<path>)\n' }); }
    if (!window.AiChatSqlite) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'sqlite3: the SQLite engine is not loaded\n' }); }
    return Promise.all([window.AiChatSqlite.open(scan.ref, { mode: scan.readonly ? 'ro' : 'new' }), session ? sqliteTerminalFs(session) : null]).then(function (both) {
      var db = both[0];
      return db.shell(words, null, both[1]).then(function (r) {
        return db.close({ sync: true }).then(function (c) {
          return { exit_code: r.code, stdout: r.stdout, stderr: r.stderr + (c && c.closed === false ? 'sqlite3: could not write the file back: ' + (c.error || 'unknown error') + '\n' : '') };
        });
      }, function (e) { return db.close({ sync: false, discard: true }).then(function () { throw e; }); });
    }).then(null, function (e) { return { exit_code: 1, stdout: '', stderr: 'sqlite3: ' + String((e && e.message) || e) + '\n' }; });
  }

  function sqliteStartFap(session, M, words, scan, interactive) {
    if (!interactive) { return sqliteFapBatch(words, session).then(function (r) { sqliteWriteOut(session, r); }); }
    return Promise.all([window.AiChatSqlite.open(scan.ref, { mode: scan.readonly ? 'ro' : 'new' }), sqliteTerminalFs(session)]).then(function (both) {
      var db = both[0];
      return db.shellOpen(words, both[1]).then(function (o) {
        var backend = {
          line: function (l) { return db.shellLine(o.sid, l); },
          end: function () { return db.shellEnd(o.sid).then(function (r) { return db.close({ sync: true }).then(function (c) { if (c && c.closed === false) { r.stderr = (r.stderr || '') + 'could not write the file back: ' + (c.error || 'unknown error') + '\n'; } return r; }); }); }
        };
        if (o.quit) { return backend.end().then(function (r) { sqliteWriteOut(session, { stdout: o.stdout + r.stdout, stderr: o.stderr + r.stderr }); }); }
        return sqliteStartRepl(session, backend, o, o.version + ' ' + M.S.capi.sqlite3_sourceid(), false);
      });
    });
  }

  // the interactive prompt: lines typed in the terminal go to backend.line(); .quit / Ctrl-D ends it
  function sqliteStartRepl(session, backend, first, versionText, transient) {
    var pending = false;
    var repl = {
      promptText: function () { return pending ? '   ...> ' : 'sqlite> '; },
      line: function (text) {
        return backend.line(text).then(function (r) {
          pending = !!r.pending; sqliteWriteOut(session, r);
          if (r.quit) { return repl.end(); }
          return undefined;
        }, function (e) { session.term.write('\x1b[31m' + String((e && e.message) || e) + '\x1b[0m\r\n'); });
      },
      cancel: function () { pending = false; if (backend.cancel) { backend.cancel(); } },
      end: function () {
        session.repl = null;
        return backend.end().then(function (r) { sqliteWriteOut(session, r); }, function (e) { session.term.write('\x1b[31m' + String((e && e.message) || e) + '\x1b[0m\r\n'); });
      }
    };
    session.term.write('SQLite version ' + String(versionText).replace(/\s+\S*$/, '').replace(/ ([0-9a-f]{8,})$/, '') + '\r\nEnter ".help" for usage hints.\r\n' + (transient ? 'Connected to a transient in-memory database.\r\nUse ".open FILENAME" to reopen on a persistent database.\r\n' : ''));
    sqliteWriteOut(session, first);
    session.repl = repl;
    return Promise.resolve();
  }


  // sqlitebrowser [-r] <file>: the floating database window. The file is looked up in this order: a file in the terminal's own file system (in memory: it is
  // opened from those bytes and written back to that file on Write Changes / close), a persistentStorage reference (client-file/<id>), an explicit fap:<label>/<path>.
  function terminalSqliteBrowser(session, words) {
    var readonly = false, target = null;
    words.forEach(function (w) { if (/^--?(r|ro|readonly)$/.test(w)) { readonly = true; } else if (!target) { target = w; } });
    if (!target) { session.term.write('usage: sqlitebrowser [-r] <database file | client-file/<id> | fap:<label>/<path>>\r\n'); return Promise.resolve(); }
    var done = function (p) { return p.then(function (r) { session.term.write('opened ' + target + (r.win && r.win.readonly ? ' (read-only)' : '') + ' in the SQLite browser window\r\n'); }, function (e) { session.term.write('\x1b[31msqlitebrowser: ' + String((e && e.message) || e) + '\x1b[0m\r\n'); }); };
    if (/^fap:/i.test(target) || /^client-file\//.test(target)) { return done(window.AiChatSqliteBrowser.open(target, { readonly: readonly })); }
    return getSessionFsStore(session).then(function (fsStore) {
      var abs = resolvePath(session.cwd, target), bytes = null;
      try { if (!isDirFs(fsStore, abs)) { bytes = sandboxFileBytes(fsStore, abs); } else { throw new Error(target + ' is a directory'); } } catch (e) { if (/directory/.test(String(e.message))) { throw e; } bytes = null; }
      var source = {
        bytes: bytes || new Uint8Array(0), key: 'term:' + session.id + ':' + abs, source: 'memory',
        commit: function (b) { writeBytesToFs(fsStore, abs, b); return persistSnapshot(session); }
      };
      return done(window.AiChatSqliteBrowser.open(abs, { readonly: readonly, source: source }));
    }, function (e) { session.term.write('\x1b[31msqlitebrowser: ' + String((e && e.message) || e) + '\x1b[0m\r\n'); });
  }

  var HELP_TEXT = [
    'Built-in: cd/pwd/clear/exit/help (handled in JS, track cwd across commands)',
    'which <command...>: is a name a shell builtin / program bundle / busybox applet, or unknown',
    'chmod <mode> <file...>: mark/unmark a file executable (session-only, no real filesystem permissions)',
    'sh/bash <script file> [args...]: run a shell script file; or chmod +x then run ./script.sh directly',
    'time <command...>: measure wall-clock time (no real per-process CPU time in this sandbox)',
    'ls /bin, ls /usr/bin: see which built-in commands this sandbox has',
    'date [-u|--utc] [-d|--date <string>] [+FORMAT] [-I|--iso-8601]: shows YOUR BROWSER\'s own local time/timezone (not UTC -- the vendored busybox date applet has no real tzdata and always reports UTC, so this is a JS-side replacement wired in under the hood).',
    'Everything else runs in a real busybox ash (ls/cat/grep/sed/awk/find/pipes/redirects all work)',
    'less/more/vi/vim/top: simplified full-screen programs (own limitations -- see each one\'s own help)',
    '/mnt/<name>: an authorized File Access Point (real folder) -- reading/cd-ing into it loads its content',
    '/redmine-workspace: this user\'s own AI Chat attachments in Redmine -- reading/cd-ing into it loads its content',
    'sync [name|redmine-workspace] [--pull|--push] [--delete]: sync /mnt or /redmine-workspace with the real source (bidirectional by default)',
    'python/python3 <script.py> [args...]  or  python -c "<code>"  -- real CPython (Pyodide), downloaded on first use.',
    '  No subprocess/top-level await, and multiprocessing/concurrent.futures silently falls back to single-threaded here (no real parallel speedup) -- this is a synchronous execution path.',
    'ask-ai-chat [--format text|json] <question>: delegate to a real, unrestricted agentic loop (same tools/system prompt as a normal conversation turn) -- no memory across calls, does not touch the main chat.',
    'curl [-sSkLfiI] [-X method] [-H "K: V"] [-d data | --data-binary @file] [-u user:pass] [-o file | -O] [-w fmt] [-m secs] <url>...  and  wget [-q] [-O file|-] [-P dir] [--no-check-certificate] [--header=H] [--post-data=D] <url>: standard command lines, run as real HTTP requests through a server-side proxy (dodges the browser\'s CORS). Like real curl, redirects are only followed with -L and an HTTP error still prints its body unless -f is given. A trailing pipe/redirect works (curl -s URL | tail -50, curl URL > file, 2>/dev/null). They are virtual commands, so they must start their own pipeline stage. python\'s urllib.request/http.client also work (https included) through the same proxy.',
    'git clone [--depth N] [--branch B] [--cors-proxy=URL] <http(s) url> <fap:label/dir>  |  git ls-remote <url>  |  git -C <fap:label/dir> log [-n N] | status | branch: real git in the browser (isomorphic-git), the repository is written to the granted folder. The browser\'s CORS rules apply: a git server without Access-Control-Allow-Origin fails unless --cors-proxy is given (no proxy is built in). No ssh://, no push.',
    'gpu [info] | gpu reprobe | gpu release | gpu set <float64|compat|budget|idle|adapters> <value>: the CUDA compatibility layer (numba/cupy/torch/pycuda, offline models, training): WebGPU / WebGL2 / CPU chosen by itself, capability check cached 1 h; this terminal\'s python is synchronous, so numba/cupy/torch fall back to numpy here and say why',
    'yocto-why <recipe|package> --sdk fap:<label>/<dir> [--e <bitbake -e file>] [--apply-patches] [--jobs N] [--reload]  |  yocto-parse --sdk fap:<label>/<dir> [--jobs N] [--bg] [--reload]: bitbake\'s own recipe parser in this browser (Pyodide workers), then yocto-why uses it (依 bitbake 解析)  |  concurrency [N|auto]  |  yocto-vars <bitbake -e file> [VAR...|PREFIX*]: why a Yocto/OpenBMC recipe is in the build / CVE report (static parsing + a bitbake -e output you put in the folder; same answer as /aidoc why; bitbake is NOT run)',
    'sleep <seconds>: a real, non-blocking wait (max 300s) -- also a virtual command, same limitation as curl/wget/httping above.',
    'ssh <user>@<host>: real INTERACTIVE session on another internal server via the aichat-ssh bridge (same ssh -J/tmux mechanism as ConnectLab) -- every keystroke forwarded live, real colours/full-screen programs mirrored back. Type "~." at the start of a line to disconnect (like real ssh), "~~" for a literal tilde.',
    'ssh <user>@<host> <command...>: run ONE command instead (non-interactive, like `ssh host cmd`). ssh -K <user>@<host> closes an already-open session early. Key-based auth targets only (no password prompts -- BatchMode=yes fails fast instead of hanging).',
    'scp <local-file> <user>@<host>:<remote-path>  OR  scp <user>@<host>:<remote-path> <local-file>: file transfer to/from another internal server over the same bridge as ssh -- exactly one side must be a real user@host:path, the other a file in this sandbox. If the target needs a password, a real prompt appears right here and you can type it, same as interactive ssh. No directories, no remote-to-remote.',
    'sqlite3 [options] [file] [SQL...]: the real sqlite3 shell (json/csv/column/box/... modes, dot commands, .dump/.import/.read). A file in /work or /mnt works anywhere incl. pipes; fap:<label>/<path> opens a database in a File Access folder; with no SQL it starts an interactive prompt.',
    'sqlitebrowser [-r] <file>: open a SQLite database in a floating window (tables, browse/filter/edit rows, SQL, pragmas); changes are written on Write Changes / close.',
    'lli <file.ll> [args...] | lli --version: run LLVM IR (e.g. examples/llc) in this browser (LLVM, llc worker). Chrome/Edge (JSPI, page path) and Firefox (SAB worker path) are tested; the path is chosen by the browser itself. Safari is not tested yet. lli --version prints the mode (page/jspi, worker/sab, or none). ESC ends a GUI program with exit 0; closing its window with x makes the next call fail with exit 134, as upstream does.',
    'jq [-r] [-c] [-s] <filter> [file]: real jq 1.8.2 (wasm), downloaded on first use. Reads a file arg or stdin (e.g. piped from a real command); -r prints raw strings, -c compacts output, -s slurps line-delimited JSON into an array first.',
    'xq [-r] [-c] [-s] <filter> [file]: XML converted to an object, then the same jq filter engine applies -- same flags/semantics as jq above.'
  ].join('\r\n');

  // ============================================================
  // §5.3 Dispatch chain -- ported line-for-line from _runTerminalCommand.
  // ============================================================
  // ============================================================
  // ask-ai-chat -- a REAL, unrestricted root-level agentic-loop delegation
  // (DESIGN.md §9), backed server-side by RedmineAiChat::AskAiChatAgent.
  // This is genuinely NOT a wasi-sh host builtin like python above --
  // host builtins must be synchronous, and this needs a real async HTTP
  // round trip to the server (the whole point: it sees every tool this
  // conversation would). That's exactly why it stays a whole-line
  // JS-intercepted virtual command instead -- see runTerminalCommand's own
  // dispatch, which checks for it before ever reaching the real shell.
  // Writes directly into the terminal; no cross-call memory, does not
  // touch the main conversation/chat UI at all (DESIGN.md §9.4/§9.5).
  // ============================================================
  // The actual server round trip, shared by both entry points that can
  // invoke ask-ai-chat -- the keyboard path (terminalAskAI below, which
  // writes straight to the terminal) and window.AiChatTerminal.runForAI
  // (the AI's own terminal_run tool, which needs the raw answer text back
  // as a plain return value instead). Rejects with a real Error on
  // failure; never writes anything itself.
  function askAiChatCall(prompt) {
    return askAiChatStream(prompt, function () {}, function () {});
  }

  // Streams one ask-ai-chat answer: POSTs the question (the server starts a background job), then reads the job back with
  // pollAskAiChat. onPiece(text) gets each new piece as it is written; onReplace(text) gets the whole answer again when the
  // final answer differs from what was streamed (see RedmineAiChat::AskAiChatJob). Resolves with the final answer; rejects
  // with a real Error on failure. Never writes anything itself.
  function askAiChatStream(prompt, onPiece, onReplace) {
    var urls = window.AiChatTerminalAssetUrls || {};
    if (!urls.terminalAskUrl || !urls.terminalAskPollUrl) { return Promise.reject(new Error('not configured on this page')); }
    return Promise.resolve($.ajax({
      url: urls.terminalAskUrl, method: 'POST', dataType: 'json', data: { prompt: prompt }
    })).then(function (started) {
      if (!started || !started.ok) { throw new Error((started && started.error) || 'request failed'); }
      return pollAskAiChat(urls.terminalAskPollUrl, started.job, onPiece, onReplace);
    }, function (xhr) {
      throw new Error((xhr.responseJSON && xhr.responseJSON.error) || (xhr.statusText || 'request failed'));
    }).then(function (answer) {
      return String(answer || '').trim();
    });
  }

  // Reads the job every half second from the last offset on, until the server says it is done. Five failed polls in a row
  // end it with an error; a single failure is retried after a second. Any exception in the handlers rejects too (the last
  // then), so a failing onPiece cannot stop the polling silently.
  function pollAskAiChat(pollUrl, job, onPiece, onReplace) {
    return new Promise(function (resolve, reject) {
      var offset = 0, text = '', failures = 0;
      function step() {
        Promise.resolve($.ajax({ url: pollUrl, method: 'GET', dataType: 'json', data: { job: job, offset: offset } })).then(function (state) {
          failures = 0;
          offset = state.offset;
          if (state.text) { text += state.text; onPiece(state.text); }
          if (!state.done) { setTimeout(step, 500); return; }
          if (state.error) { reject(new Error(state.error)); return; }
          if (state.replace !== undefined) { text = state.replace; onReplace(state.replace); }
          resolve(text);
        }, function (xhr) {
          failures += 1;
          if (failures >= 5) { reject(new Error((xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText || 'poll failed')); return; }
          setTimeout(step, 1000);
        }).then(null, reject);
      }
      step();
    });
  }

  // Splits "[--format text|json] <question>" the same way for both
  // entry points -- returns {format, text} or {error} for a bad/missing
  // format or an empty question (caller decides how to report either).
  function parseAskAiChatArgs(argsText) {
    var text = String(argsText || '').trim();
    var format = 'text';
    var formatMatch = /^--format\s+(\S+)\s*/.exec(text);
    if (formatMatch) {
      format = formatMatch[1];
      text = text.slice(formatMatch[0].length).trim();
      if (format !== 'text' && format !== 'json') { return { error: 'unsupported --format "' + format + '" (use text or json)' }; }
    }
    if (!text) { return { error: 'usage: ask-ai-chat [--format text|json] <question>' }; }
    return { format: format, text: text };
  }

  function terminalAskAI(session, argsText) {
    var parsed = parseAskAiChatArgs(argsText);
    if (parsed.error) {
      session.term.write((parsed.error.indexOf('usage:') === 0 ? '' : '\x1b[31mask-ai-chat: ') + parsed.error + (parsed.error.indexOf('usage:') === 0 ? '' : '\x1b[0m') + '\r\n');
      return Promise.resolve();
    }
    var startedAt = Date.now();
    var heartbeat = setInterval(function () {
      session.term.write('\x1b[90m[ask-ai-chat] still working... (' + Math.round((Date.now() - startedAt) / 1000) + 's)\x1b[0m\r\n');
    }, 5000);
    // The heartbeat stops at the first piece of text; from then on the answer itself shows the progress.
    var started = false;
    var endsLine = false;
    return askAiChatStream(parsed.text, function (piece) {
      if (!started) { started = true; clearInterval(heartbeat); }
      if (parsed.format !== 'json') { session.term.write(piece.replace(/\n/g, '\r\n')); endsLine = piece.charAt(piece.length - 1) === '\n'; }
    }, function (whole) {
      session.term.write('\r\n\x1b[90m[ask-ai-chat] the answer was revised:\x1b[0m\r\n' + whole.replace(/\n/g, '\r\n'));
      endsLine = false;
    }).then(function (answer) {
      clearInterval(heartbeat);
      if (parsed.format === 'json') {
        session.term.write(JSON.stringify({ ok: true, prompt: parsed.text, response: answer, elapsed_ms: Date.now() - startedAt }) + '\r\n');
      } else {
        session.term.write(endsLine ? '' : '\r\n');
      }
    }, function (err) {
      clearInterval(heartbeat);
      session.term.write('\x1b[31mask-ai-chat: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
    });
  }

  // ============================================================
  // curl/wget/httping -- like ask-ai-chat, these need a real ASYNC HTTP
  // round trip, so they're whole-line JS-intercepted virtual commands,
  // never wasi-sh host builtins (which must be synchronous). Unlike
  // ask-ai-chat, the round trip itself is a plain URL fetch -- but it
  // goes through the SERVER (RedmineAiChat::TerminalNetworkTools), not a
  // client-side fetch(), specifically to dodge the browser's own CORS
  // restrictions for an arbitrary target url (this plugin's own
  // established PdfTools#fetch_url/MediaTools url-fetch precedent already
  // solves parse_pdf/transcribe_media's "or give me a URL" case the exact
  // same way, for the exact same reason). Every one of these three shares
  // ONE server call (terminalNetworkFetch) and returns a plain
  // {stdout, stderr, exit_code} object -- the SAME shape runForAI/
  // terminalCd's own results already use, so both the keyboard path
  // (which writes it to the terminal) and runForAI (which returns it
  // directly to the AI's own tool call) can share these functions as-is.
  // ============================================================
  // One server round trip (RedmineAiChat::TerminalNetworkTools). `opts`:
  // method, headers {name:value}, body (Uint8Array), insecure, follow
  // (default true here -- curl passes false unless -L), timeout (seconds),
  // basicAuth ("user:pass").
  function networkRequestData(url, method, opts) {
    opts = opts || {};
    var data = { url: url, method: method || opts.method || 'GET' };
    if (opts.headers && Object.keys(opts.headers).length) { data.headers = opts.headers; }
    if (opts.body && opts.body.length) { data.body_base64 = bytesToBase64Sync(opts.body); }
    if (opts.insecure) { data.insecure = 'true'; }
    if (opts.follow === false) { data.follow = 'false'; }
    if (opts.timeout) { data.timeout = opts.timeout; }
    if (opts.basicAuth) { data.basic_auth = opts.basicAuth; }
    return data;
  }

  function terminalNetworkFetch(url, method, opts) {
    var networkUrl = (window.AiChatTerminalAssetUrls || {}).terminalNetworkUrl;
    if (!networkUrl) { return Promise.reject(new Error('not configured on this page')); }
    return Promise.resolve($.ajax({
      url: networkUrl, method: 'POST', dataType: 'json', data: networkRequestData(url, method, opts)
    })).then(function (data) { return data; }, function (xhr) {
      throw new Error((xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText || 'request failed');
    });
  }

  // SYNCHRONOUS variant for the Pyodide sandbox, whose runPython call is
  // itself synchronous (see runPythonBuiltin) so Python's urllib/http.client
  // cannot await anything. Exposed as window.AiChatTerminalNetSync(jsonText)
  // -> jsonText ({ok,status,headers,body_base64,final_url} or {ok:false,error}).
  // A same-origin synchronous XHR on the main thread is deprecated but still
  // works, and it is the only way to hand a blocking Python call a result.
  window.AiChatTerminalNetSync = function (requestJson) {
    var networkUrl = (window.AiChatTerminalAssetUrls || {}).terminalNetworkUrl;
    if (!networkUrl) { return JSON.stringify({ ok: false, error: 'network proxy is not configured on this page' }); }
    var req;
    try { req = JSON.parse(requestJson); } catch (e) { return JSON.stringify({ ok: false, error: 'bad request' }); }
    var body = req.body_base64 ? base64ToBytes(req.body_base64) : null;
    var out = null;
    $.ajax({
      url: networkUrl, method: 'POST', dataType: 'json', async: false,
      data: networkRequestData(req.url, req.method, {
        headers: req.headers, body: body, insecure: !!req.insecure, follow: req.follow !== false, timeout: req.timeout
      }),
      success: function (data) { out = data; },
      error: function (xhr) { out = { ok: false, error: (xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText || 'request failed' }; }
    });
    return JSON.stringify(out || { ok: false, error: 'no response' });
  };

  function bytesToBase64Sync(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) { bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    var bin = atob(b64 || '');
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
    return bytes;
  }

  function getSessionFsStore(session) {
    if (session.kind === 'qemu') { return Promise.resolve(qemuShareFsStore(session)); }
    return ensureBashWasmLoaded().then(function (runtime) { return ensureTerminalFsStore(session, runtime); });
  }

  // POSIX-shell-style word splitting for a virtual command's argument text:
  // single quotes are literal, double quotes honor \" \\ \$ \`, an unquoted
  // backslash escapes the next character (backslash-newline is a line
  // continuation and vanishes). No variable/command expansion happens here --
  // terminalExecVirtualCommand already expanded simple $VARs upstream.
  function shellSplitWords(text) {
    var words = [];
    var cur = '';
    var inWord = false;
    var i = 0;
    var s = String(text || '');
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === "'") {
        inWord = true;
        var end = s.indexOf("'", i + 1);
        if (end === -1) { cur += s.slice(i + 1); i = s.length; } else { cur += s.slice(i + 1, end); i = end + 1; }
      } else if (ch === '"') {
        inWord = true;
        i++;
        while (i < s.length && s.charAt(i) !== '"') {
          if (s.charAt(i) === '\\' && i + 1 < s.length && '"\\$`\n'.indexOf(s.charAt(i + 1)) !== -1) {
            if (s.charAt(i + 1) !== '\n') { cur += s.charAt(i + 1); }
            i += 2;
          } else { cur += s.charAt(i); i++; }
        }
        i++;
      } else if (ch === '\\') {
        inWord = true;
        if (i + 1 < s.length) { if (s.charAt(i + 1) !== '\n') { cur += s.charAt(i + 1); } }
        i += 2;
      } else if (/\s/.test(ch)) {
        if (inWord) { words.push(cur); cur = ''; inWord = false; }
        i++;
      } else { cur += ch; inWord = true; i++; }
    }
    if (inWord) { words.push(cur); }
    return words;
  }

  function percentEncode(text) {
    return encodeURIComponent(text).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
  }

  function filenameFromUrl(url) {
    try {
      var parts = new URL(url).pathname.split('/').filter(Boolean);
      return parts.length ? decodeURIComponent(parts[parts.length - 1]) : 'index.html';
    } catch (e) { return 'index.html'; }
  }

  function readSandboxBytes(session, path) {
    return getSessionFsStore(session).then(function (fsStore) {
      return sandboxFileBytes(fsStore, resolvePath(session.cwd, path));
    });
  }

  function concatBytes(chunks) {
    var total = chunks.reduce(function (n, c) { return n + c.length; }, 0);
    var out = new Uint8Array(total);
    var off = 0;
    chunks.forEach(function (c) { out.set(c, off); off += c.length; });
    return out;
  }

  var HTTP_REASONS = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

  function responseHeaderBlock(data) {
    return 'HTTP/1.1 ' + data.status + ' ' + (HTTP_REASONS[data.status] || '') + '\r\n' +
      Object.keys(data.headers || {}).map(function (k) { return k + ': ' + data.headers[k] + '\r\n'; }).join('') + '\r\n';
  }

  // curl -w format: the commonly used %{...} variables plus \n \t \r escapes.
  function curlWriteOut(format, data, bytes, elapsedMs) {
    var vars = {
      http_code: String(data.status), response_code: String(data.status), size_download: String(bytes.length),
      url_effective: data.final_url || '', time_total: (elapsedMs / 1000).toFixed(6), num_redirects: String(data.redirects || 0),
      content_type: (data.headers && (data.headers['content-type'] || data.headers['Content-Type'])) || ''
    };
    return format.replace(/%\{([a-z_]+)\}/g, function (m, name) { return vars.hasOwnProperty(name) ? vars[name] : ''; })
      .replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');
  }

  var CURL_NOOP_FLAGS = 'svSgN#:'; // handled/ignored single-letter flags that take no argument (s/S handled explicitly below)
  var CURL_SHORT_WITH_ARG = 'oXHdAeubmwFTxDKcrz';
  var CURL_NOOP_LONG = ['--compressed', '--http1.1', '--http2', '--no-keepalive', '--no-buffer', '--progress-bar', '--globoff', '--verbose', '--show-error', '--no-progress-meter', '--tlsv1.2', '--tlsv1.3', '--ipv4', '--ipv6', '--fail-early', '--post301', '--post302', '--post303', '--path-as-is'];
  var CURL_LONG_WITH_ARG = { '--max-time': 'm', '--connect-timeout': '-ct', '--retry': '-ignore', '--retry-delay': '-ignore', '--retry-max-time': '-ignore', '--proxy': '-ignore', '--cacert': '-ignore', '--cert': '-ignore', '--key': '-ignore', '--resolve': '-ignore', '--interface': '-ignore', '--max-redirs': '-maxredirs', '--request': 'X', '--header': 'H', '--data': 'd', '--data-ascii': 'd', '--data-raw': '-raw', '--data-binary': '-binary', '--data-urlencode': '-urlenc', '--user': 'u', '--user-agent': 'A', '--referer': 'e', '--cookie': 'b', '--output': 'o', '--write-out': 'w', '--url': '-url', '--form': 'F', '--upload-file': 'T', '--dump-header': 'D', '--range': 'r' };

  // Standard curl command line -> a request description (or an {error}).
  function parseCurlArgs(argsText) {
    var words = shellSplitWords(argsText);
    var o = { urls: [], method: null, headers: {}, dataParts: [], headOnly: false, includeHeaders: false, silent: false, showError: false, insecure: false, follow: false, fail: false, outFile: null, remoteName: false, timeout: 0, user: null, writeOut: null, getMode: false, maxRedirs: 5 };
    var pendingFiles = [];
    function setHeader(text) {
      var idx = text.indexOf(':');
      if (idx < 1) { return; }
      o.headers[text.slice(0, idx).trim()] = text.slice(idx + 1).trim();
    }
    function optionArg(key, value) {
      switch (key) {
        case 'o': o.outFile = value; break;
        case 'X': o.method = value.toUpperCase(); break;
        case 'H': setHeader(value); break;
        case 'd': o.dataParts.push({ kind: 'text', value: value }); break;
        case '-raw': o.dataParts.push({ kind: 'raw', value: value }); break;
        case '-binary': o.dataParts.push({ kind: 'binary', value: value }); break;
        case '-urlenc': o.dataParts.push({ kind: 'urlenc', value: value }); break;
        case 'A': o.headers['User-Agent'] = value; break;
        case 'e': o.headers['Referer'] = value; break;
        case 'b': o.headers['Cookie'] = value; break;
        case 'u': o.user = value; break;
        case 'm': o.timeout = Math.ceil(parseFloat(value) || 0); break;
        case 'w': o.writeOut = value; break;
        case 'r': o.headers['Range'] = 'bytes=' + value.replace(/^bytes=/, ''); break;
        case '-url': o.urls.push(value); break;
        case '-maxredirs': o.maxRedirs = parseInt(value, 10) || 5; break;
        case 'F': o.error = 'multipart -F/--form uploads are not supported in this sandbox curl (use -d, or --data-binary @file)'; break;
        case 'T': o.error = '-T/--upload-file is not supported in this sandbox curl (use -X PUT --data-binary @file)'; break;
        default: break; // accepted and ignored (proxy/retry/cert options etc.)
      }
    }
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w === '--') { o.urls = o.urls.concat(words.slice(i + 1)); break; }
      if (w.indexOf('--') === 0) {
        var eq = w.indexOf('=');
        var name = eq === -1 ? w : w.slice(0, eq);
        if (name === '--silent') { o.silent = true; } else if (name === '--show-error') { o.showError = true; } else if (name === '--insecure') { o.insecure = true; } else if (name === '--location' || name === '--location-trusted') { o.follow = true; } else if (name === '--fail' || name === '--fail-with-body') { o.fail = true; } else if (name === '--head') { o.headOnly = true; } else if (name === '--include') { o.includeHeaders = true; } else if (name === '--remote-name') { o.remoteName = true; } else if (name === '--get') { o.getMode = true; } else if (name === '--basic' || name === '--anyauth') { /* basic is the only scheme supported */ } else if (CURL_NOOP_LONG.indexOf(name) !== -1) { /* ignored */ } else if (CURL_LONG_WITH_ARG.hasOwnProperty(name)) {
          var val = eq === -1 ? words[++i] : w.slice(eq + 1);
          if (val === undefined) { return { error: 'option ' + name + ': requires parameter' }; }
          optionArg(CURL_LONG_WITH_ARG[name], val);
        } else { return { error: 'option ' + name + ': is unknown' }; }
        continue;
      }
      if (w.charAt(0) === '-' && w.length > 1) {
        for (var c = 1; c < w.length; c++) {
          var f = w.charAt(c);
          if (CURL_SHORT_WITH_ARG.indexOf(f) !== -1) {
            var value = w.slice(c + 1);
            if (!value) { value = words[++i]; }
            if (value === undefined) { return { error: 'option -' + f + ': requires parameter' }; }
            optionArg(f, value);
            break;
          }
          if (f === 's') { o.silent = true; } else if (f === 'S') { o.showError = true; } else if (f === 'k') { o.insecure = true; } else if (f === 'L') { o.follow = true; } else if (f === 'f') { o.fail = true; } else if (f === 'I') { o.headOnly = true; } else if (f === 'i') { o.includeHeaders = true; } else if (f === 'O') { o.remoteName = true; } else if (f === 'G') { o.getMode = true; } else if (CURL_NOOP_FLAGS.indexOf(f) !== -1 || 'vgN#'.indexOf(f) !== -1) { /* ignored */ } else { return { error: 'option -' + f + ': is unknown' }; }
        }
        continue;
      }
      o.urls.push(w);
    }
    if (o.error) { return { error: o.error }; }
    return o;
  }

  function buildCurlBody(session, o) {
    // -d pieces are joined with "&"; @file reads the sandbox file (-d strips
    // CR/LF from it, --data-binary keeps it verbatim), @- (stdin) is not available.
    var chain = Promise.resolve([]);
    o.dataParts.forEach(function (part) {
      chain = chain.then(function (acc) {
        var v = part.value;
        var enc = new TextEncoder();
        if (part.kind === 'urlenc') {
          var eqIdx = v.indexOf('=');
          if (eqIdx === -1) { acc.push(enc.encode(percentEncode(v))); return acc; }
          var nameText = v.slice(0, eqIdx);
          var valueText = v.slice(eqIdx + 1);
          if (valueText.charAt(0) === '@' && nameText === '') { return readSandboxBytes(session, valueText.slice(1)).then(function (b) { acc.push(enc.encode(percentEncode(new TextDecoder().decode(b)))); return acc; }); }
          acc.push(enc.encode((nameText ? nameText + '=' : '') + percentEncode(valueText)));
          return acc;
        }
        if (part.kind !== 'raw' && v.charAt(0) === '@') {
          return readSandboxBytes(session, v.slice(1)).then(function (b) {
            acc.push(part.kind === 'binary' ? b : enc.encode(new TextDecoder().decode(b).replace(/[\r\n]/g, '')));
            return acc;
          });
        }
        acc.push(enc.encode(v));
        return acc;
      });
    });
    return chain.then(function (chunks) {
      var joined = [];
      chunks.forEach(function (c, idx) { if (idx) { joined.push(new TextEncoder().encode('&')); } joined.push(c); });
      return concatBytes(joined);
    });
  }

  function saveBytesToSandbox(session, filename, bytes, append) {
    return getSessionFsStore(session).then(function (fsStore) {
      var abs = resolvePath(session.cwd, filename);
      var data = bytes;
      if (append) { try { data = concatBytes([sandboxFileBytes(fsStore, abs), bytes]); } catch (e) { data = bytes; } }
      writeBytesToFs(fsStore, abs, data);
      return persistSnapshot(session);
    });
  }

  // curl -- real curl command line semantics on top of the server proxy:
  // -s -S -k -L -f -i -I -o -O -X -H -d/--data* -u -A -e -b -m -w -G --url,
  // clustered short flags (-sSLk), 'quoted' and "quoted" words, several URLs.
  // Like real curl: redirects are NOT followed without -L, an HTTP error
  // status still prints the body and exits 0 unless -f is given, and the
  // body goes to stdout unless -o/-O says otherwise (binary-safe for files).
  function runCurl(session, argsText) {
    var o = parseCurlArgs(argsText);
    if (o.error) { return Promise.resolve({ stdout: '', stderr: 'curl: ' + o.error + '\n', exit_code: 2 }); }
    if (!o.urls.length) { return Promise.resolve({ stdout: '', stderr: 'curl: no URL specified\ncurl: try \'curl --help\' for more information\n', exit_code: 2 }); }
    var stdoutChunks = [];
    var stderrText = '';
    var exitCode = 0;

    return buildCurlBody(session, o).then(function (bodyBytes) {
      var chain = Promise.resolve();
      o.urls.forEach(function (rawUrl) {
        chain = chain.then(function () {
          var url = rawUrl;
          if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) { url = 'http://' + url; }
          var method = o.headOnly ? 'HEAD' : (o.method || (bodyBytes.length && !o.getMode ? 'POST' : 'GET'));
          var headers = Object.assign({}, o.headers);
          var body = bodyBytes;
          if (o.getMode && bodyBytes.length) { url += (url.indexOf('?') === -1 ? '?' : '&') + new TextDecoder().decode(bodyBytes); body = null; }
          if (body && body.length && !Object.keys(headers).some(function (k) { return k.toLowerCase() === 'content-type'; })) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
          var startedAt = Date.now();
          return terminalNetworkFetch(url, method, { headers: headers, body: body, insecure: o.insecure, follow: o.follow, timeout: o.timeout || 0, basicAuth: o.user }).then(function (data) {
            var elapsed = Date.now() - startedAt;
            var bytes = base64ToBytes(data.body_base64);
            var failed = o.fail && data.status >= 400;
            if (failed) {
              if (!o.silent || o.showError) { stderrText += 'curl: (22) The requested URL returned error: ' + data.status + '\n'; }
              exitCode = 22;
            } else {
              var headerBytes = (o.includeHeaders || o.headOnly) ? new TextEncoder().encode(responseHeaderBlock(data)) : null;
              var target = o.outFile || (o.remoteName ? filenameFromUrl(url) : null);
              if (target === '/dev/null') {
                if (o.writeOut) { stdoutChunks.push(new TextEncoder().encode(curlWriteOut(o.writeOut, data, bytes, elapsed))); }
                return null;
              }
              if (target && target !== '-') {
                var saved = headerBytes ? concatBytes([headerBytes, bytes]) : bytes;
                return saveBytesToSandbox(session, target, saved, false).then(function () {
                  if (o.writeOut) { stdoutChunks.push(new TextEncoder().encode(curlWriteOut(o.writeOut, data, bytes, elapsed))); }
                });
              }
              if (headerBytes) { stdoutChunks.push(headerBytes); }
              if (!o.headOnly) { stdoutChunks.push(bytes); }
            }
            if (o.writeOut) { stdoutChunks.push(new TextEncoder().encode(curlWriteOut(o.writeOut, data, bytes, elapsed))); }
            return null;
          }, function (err) {
            var msg = String((err && err.message) || err);
            var code = /timeout/i.test(msg) ? 28 : (/SSLError|certificate/i.test(msg) ? 60 : (/ECONNREFUSED/.test(msg) ? 7 : 6));
            if (!o.silent || o.showError) {
              stderrText += 'curl: (' + code + ') ' + (code === 60 ? 'SSL certificate problem (use -k to skip verification): ' : (code === 7 ? 'Failed to connect: ' : (code === 6 ? 'Could not resolve host or request failed: ' : ''))) + msg + '\n';
            }
            exitCode = code;
          });
        });
      });
      return chain;
    }).then(function () {
      return { stdout: new TextDecoder('utf-8', { fatal: false }).decode(concatBytes(stdoutChunks)), stderr: stderrText, exit_code: exitCode };
    }, function (err) {
      return { stdout: '', stderr: 'curl: ' + String((err && err.message) || err) + '\n', exit_code: 26 };
    });
  }

  // Standard wget command line: -q/-nv -O file|- -P dir --no-check-certificate
  // --header=K:V --post-data= --post-file= --method= -U --user/--password
  // (and --http-user/--http-password) -T -t -c -N -S etc. Default: follow
  // redirects, save to a file named after the URL, never print the body.
  function parseWgetArgs(argsText) {
    var words = shellSplitWords(argsText);
    var o = { urls: [], headers: {}, quiet: false, outFile: null, dir: null, insecure: false, method: null, postData: null, postFile: null, timeout: 0, user: null, password: null, serverResponse: false };
    var withArg = { '-O': 'outFile', '-P': 'dir', '-U': 'ua', '-T': 'timeout', '-t': 'ignore', '-e': 'ignore', '-w': 'ignore', '-o': 'ignore', '-i': 'ignore', '-l': 'ignore', '-Q': 'ignore' };
    var longWithArg = { '--output-document': 'outFile', '--directory-prefix': 'dir', '--user-agent': 'ua', '--timeout': 'timeout', '--read-timeout': 'timeout', '--connect-timeout': 'ignore', '--tries': 'ignore', '--header': 'header', '--post-data': 'postData', '--post-file': 'postFile', '--body-data': 'postData', '--method': 'method', '--user': 'user', '--password': 'password', '--http-user': 'user', '--http-password': 'password', '--referer': 'referer', '--load-cookies': 'ignore', '--save-cookies': 'ignore', '--max-redirect': 'ignore', '--wait': 'ignore', '--limit-rate': 'ignore', '--bind-address': 'ignore', '--ca-certificate': 'ignore', '--certificate': 'ignore', '--private-key': 'ignore', '--execute': 'ignore', '--output-file': 'ignore' };
    var noArgLong = ['--quiet', '--no-verbose', '--no-check-certificate', '--continue', '--timestamping', '--no-clobber', '--server-response', '--no-cache', '--no-cookies', '--no-proxy', '--content-disposition', '--progress', '--show-progress', '--inet4-only', '--inet6-only', '--spider', '--debug', '--verbose', '--no-http-keep-alive', '--trust-server-names', '--no-hsts', '--retry-connrefused', '--auth-no-challenge'];
    function apply(kind, value) {
      if (kind === 'outFile') { o.outFile = value; } else if (kind === 'dir') { o.dir = value; } else if (kind === 'ua') { o.headers['User-Agent'] = value; } else if (kind === 'timeout') { o.timeout = Math.ceil(parseFloat(value) || 0); } else if (kind === 'header') {
        var idx = value.indexOf(':');
        if (idx > 0) { o.headers[value.slice(0, idx).trim()] = value.slice(idx + 1).trim(); }
      } else if (kind === 'postData') { o.postData = value; } else if (kind === 'postFile') { o.postFile = value; } else if (kind === 'method') { o.method = value.toUpperCase(); } else if (kind === 'user') { o.user = value; } else if (kind === 'password') { o.password = value; } else if (kind === 'referer') { o.headers['Referer'] = value; }
    }
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w === '--') { o.urls = o.urls.concat(words.slice(i + 1)); break; }
      if (w.indexOf('--') === 0) {
        var eq = w.indexOf('=');
        var name = eq === -1 ? w : w.slice(0, eq);
        if (name === '--quiet' || name === '--no-verbose') { o.quiet = true; } else if (name === '--no-check-certificate') { o.insecure = true; } else if (name === '--server-response') { o.serverResponse = true; } else if (noArgLong.indexOf(name) !== -1) { /* ignored */ } else if (longWithArg.hasOwnProperty(name)) {
          var val = eq === -1 ? words[++i] : w.slice(eq + 1);
          if (val === undefined) { return { error: 'option requires an argument -- \'' + name + '\'' }; }
          apply(longWithArg[name], val);
        } else { return { error: 'unrecognized option \'' + name + '\'' }; }
        continue;
      }
      if (w.charAt(0) === '-' && w.length > 1) {
        if (w === '-nv' || w === '-nc' || w === '-nH' || w === '-nd') { if (w === '-nv') { o.quiet = true; } continue; }
        for (var c = 1; c < w.length; c++) {
          var f = '-' + w.charAt(c);
          if (withArg.hasOwnProperty(f)) {
            var value = w.slice(c + 1);
            if (!value) { value = words[++i]; }
            if (value === undefined) { return { error: 'option requires an argument -- \'' + f.charAt(1) + '\'' }; }
            apply(withArg[f], value);
            break;
          }
          if (f === '-q') { o.quiet = true; } else if (f === '-S') { o.serverResponse = true; } else if ('cNrkxvdFbm4 6'.indexOf(f.charAt(1)) !== -1) { /* ignored */ } else { return { error: 'invalid option -- \'' + f.charAt(1) + '\'' }; }
        }
        continue;
      }
      o.urls.push(w);
    }
    return o;
  }

  function runWget(session, argsText) {
    var o = parseWgetArgs(argsText);
    if (o.error) { return Promise.resolve({ stdout: '', stderr: 'wget: ' + o.error + '\n', exit_code: 2 }); }
    if (!o.urls.length) { return Promise.resolve({ stdout: '', stderr: 'wget: missing URL\nUsage: wget [OPTION]... [URL]...\n', exit_code: 1 }); }
    var stdoutText = '';
    var stderrText = '';
    var exitCode = 0;
    var bodyPromise = o.postFile ? readSandboxBytes(session, o.postFile) : Promise.resolve(o.postData != null ? new TextEncoder().encode(o.postData) : null);

    return bodyPromise.then(function (body) {
      var chain = Promise.resolve();
      o.urls.forEach(function (rawUrl) {
        chain = chain.then(function () {
          var url = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : 'http://' + rawUrl;
          var headers = Object.assign({}, o.headers);
          var method = o.method || (body ? 'POST' : 'GET');
          if (body && !Object.keys(headers).some(function (k) { return k.toLowerCase() === 'content-type'; })) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
          var auth = o.user ? o.user + ':' + (o.password || '') : null;
          return terminalNetworkFetch(url, method, { headers: headers, body: body, insecure: o.insecure, follow: true, timeout: o.timeout || 0, basicAuth: auth }).then(function (data) {
            if (o.serverResponse) { stderrText += responseHeaderBlock(data).replace(/\r\n/g, '\n').replace(/^/gm, '  '); }
            if (data.status >= 400) {
              stderrText += (o.quiet ? '' : 'wget: ') + 'server returned error: HTTP/1.1 ' + data.status + ' ' + (HTTP_REASONS[data.status] || '') + '\n';
              exitCode = 8;
              return null;
            }
            var bytes = base64ToBytes(data.body_base64);
            if (o.outFile === '-') { stdoutText += new TextDecoder('utf-8', { fatal: false }).decode(bytes); return null; }
            if (o.outFile === '/dev/null') { return null; }
            var filename = o.outFile || filenameFromUrl(data.final_url || url);
            if (o.dir && !o.outFile) { filename = o.dir.replace(/\/+$/, '') + '/' + filename; }
            return saveBytesToSandbox(session, filename, bytes, false).then(function () {
              if (!o.quiet) { stdoutText += "saved '" + filename + "' (" + bytes.length + ' bytes)\n'; }
            });
          }, function (err) {
            var msg = String((err && err.message) || err);
            stderrText += 'wget: ' + (/SSLError|certificate/i.test(msg) ? 'cannot verify certificate (use --no-check-certificate to skip verification): ' : '') + msg + '\n';
            exitCode = /SSLError|certificate/i.test(msg) ? 5 : 4;
          });
        });
      });
      return chain;
    }).then(function () {
      return { stdout: stdoutText, stderr: stderrText, exit_code: exitCode };
    }, function (err) {
      return { stdout: '', stderr: 'wget: ' + String((err && err.message) || err) + '\n', exit_code: 3 };
    });
  }

  // httping [-c <count>] <url> -- a simplified real-world equivalent (the
  // real namesake tool measures raw TCP+TLS handshake time; here it's
  // "how long did a real HEAD request through the server proxy take", a
  // coarser but honest substitute given there's no way to reach lower
  // than HTTP from a browser tab at all).
  function runHttping(session, argsText) {
    var tokens = String(argsText || '').trim().split(/\s+/).filter(Boolean);
    var url = null, count = 3;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t === '-c') { count = Math.max(1, Math.min(20, parseInt(tokens[++i], 10) || 3)); } else if (!url) { url = t; }
    }
    if (!url) { return Promise.resolve({ stdout: '', stderr: 'usage: httping [-c count] <url>\n', exit_code: 2 }); }
    var lines = [];
    var times = [];
    var seq = 0;
    function nextPing() {
      if (seq >= count) { return Promise.resolve(); }
      seq++;
      return terminalNetworkFetch(url, 'HEAD').then(function (data) {
        times.push(data.elapsed_ms);
        lines.push('seq=' + seq + ' status=' + data.status + ' time=' + data.elapsed_ms + 'ms');
        return nextPing();
      }, function (err) {
        lines.push('seq=' + seq + ' error: ' + String((err && err.message) || err));
        return nextPing();
      });
    }
    return nextPing().then(function () {
      if (times.length) {
        var min = Math.min.apply(null, times), max = Math.max.apply(null, times);
        var avg = Math.round(times.reduce(function (a, b) { return a + b; }, 0) / times.length);
        lines.push('--- ' + url + ' httping statistics ---');
        lines.push(times.length + '/' + count + ' responses, min/avg/max = ' + min + '/' + avg + '/' + max + ' ms');
      }
      return { stdout: lines.join('\n') + '\n', stderr: '', exit_code: times.length ? 0 : 1 };
    });
  }

  // Shared by both entry points -- writes a {stdout, stderr, exit_code}
  // result straight to the terminal (keyboard path); runForAI's own
  // dispatch (below) just returns the same object directly instead.
  function writeNetworkResultToTerminal(session, result) {
    if (result.stdout) { session.term.write(result.stdout.replace(/\n/g, '\r\n')); }
    if (result.stderr) { session.term.write('\x1b[31m' + result.stderr.replace(/\n/g, '\r\n') + '\x1b[0m'); }
  }

  // Ctrl+C while a command runs: every wait that can be cut short registers an abort function on the session (sleep, gui wait,
  // python, node, zenity). terminalRegisterAbort returns its unregister function; terminalInterrupt sets session._sigint (the
  // statement runner stops at the next statement, exit code 130) and calls the registered aborts once, then clears them.
  // _sigint is reset where a command starts (handleTerminalInput, runForAISingleLine).
  function terminalRegisterAbort(session, fn) {
    session._aborts = session._aborts || [];
    session._aborts.push(fn);
    return function () {
      var i = session._aborts ? session._aborts.indexOf(fn) : -1;
      if (i !== -1) { session._aborts.splice(i, 1); }
    };
  }
  function terminalInterrupt(session) {
    session._sigint = true;
    var fns = session._aborts || [];
    session._aborts = [];
    fns.forEach(function (fn) { try { fn(); } catch (e) { /* one failing abort must not stop the others */ } });
  }
  // A wait promise that Ctrl+C ends at once with exit code 130 (the wait itself is dropped by its own abort function, onAbort, when it has one)
  function terminalAbortable(session, promise, onAbort) {
    return new Promise(function (resolve, reject) {
      var unreg = terminalRegisterAbort(session, function () {
        if (onAbort) { try { onAbort(); } catch (e) { /* ignore */ } }
        resolve({ exit_code: 130, stdout: '', stderr: '' });
      });
      promise.then(function (r) { unreg(); resolve(r); }, function (e) { unreg(); reject(e); });
    });
  }

  var SLEEP_MAX_SECONDS = 300; // 5 minutes -- generous but not unbounded; a real command mistake here shouldn't be able to wedge a session indefinitely

  // sleep <seconds> -- a REAL non-blocking wait (setTimeout), unlike the
  // synchronous host-builtin busy-wait this could have been instead: a
  // synchronous wasi-sh builtin cannot yield to the event loop at all
  // (see python's own builtin above for why), so a "real" sleep as a
  // host builtin would have frozen this entire browser tab -- every other
  // tab-level thing (the AI chat's own polling, any other open terminal,
  // just scrolling the page) -- for the sleep's whole duration. This
  // virtual-command version costs the SAME compound-line limitation every
  // other entry in VIRTUAL_ASYNC_COMMANDS already has (cannot sit inside a
  // real pipe/redirect), which is a far smaller price than a real UI
  // freeze.
  function runSleep(session, argsText) {
    var seconds = parseFloat(String(argsText || '').trim());
    if (!isFinite(seconds) || seconds < 0) {
      return Promise.resolve({ stdout: '', stderr: "sleep: invalid time interval '" + (argsText || '') + "'\n", exit_code: 1 });
    }
    seconds = Math.min(seconds, SLEEP_MAX_SECONDS);
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { unregAbort(); resolve({ stdout: '', stderr: '', exit_code: 0 }); }, seconds * 1000);
      var unregAbort = terminalRegisterAbort(session, function () { clearTimeout(timer); resolve({ stdout: '', stderr: '', exit_code: 130 }); });
    });
  }

  // gui wait <window-id> [VAR] -- the next event of a skill window, as a REAL non-blocking wait: the same virtual-async mechanism as
  // sleep above (a Promise the shell engine awaits), so no SharedArrayBuffer and no COOP/COEP, and the tab stays responsive.
  // Events that arrive before the wait are queued per window, so a click is not lost between two waits. The event
  // JSON goes into the shell variable VAR (session.shellVars, read back as $VAR); without VAR it is printed to stdout.
  // Design: redmine_ai_chat/DESIGN.skill-gui-bridge.md section 5 (decision D).
  var GUI_WAIT_MAX_SECONDS = 300; // same ceiling as SLEEP_MAX_SECONDS

  function guiEventResult(session, varName, line) {
    if (varName) {
      session.shellVars = session.shellVars || {};
      session.shellVars[varName] = line;
      return { exit_code: 0, stdout: '', stderr: '' };
    }
    return { exit_code: 0, stdout: line + '\n', stderr: '' };
  }

  function terminalGuiWait(session, argsText) {
    var parsed = window.AiChatGuiBridge ? window.AiChatGuiBridge.parseWait(argsText) : { ok: false, error: 'the GUI bridge is not loaded on this page' };
    if (!parsed.ok) { return Promise.resolve({ exit_code: 2, stdout: '', stderr: 'gui: ' + parsed.error + '\n' }); }
    if (parsed.varName && BUILTIN_VAR_NAMES.hasOwnProperty(parsed.varName)) { return Promise.resolve({ exit_code: 2, stdout: '', stderr: 'gui: ' + parsed.varName + ' is a read-only shell variable\n' }); }
    var win = parsed.win;
    session.guiQueues = session.guiQueues || {};
    session.guiWaiters = session.guiWaiters || {};
    var queued = session.guiQueues[win];
    if (queued && queued.length) { return Promise.resolve(guiEventResult(session, parsed.varName, queued.shift())); }
    return new Promise(function (resolve) {
      var waiters = session.guiWaiters[win] = session.guiWaiters[win] || [];
      var entry = {
        resolve: function (line) { clearTimeout(timer); unregAbort(); resolve(guiEventResult(session, parsed.varName, line)); }
      };
      var timer = setTimeout(function () {
        var i = waiters.indexOf(entry);
        if (i !== -1) { waiters.splice(i, 1); }
        unregAbort();
        resolve({ exit_code: 124, stdout: '', stderr: 'gui wait: no event for window "' + win + '" within ' + GUI_WAIT_MAX_SECONDS + ' seconds\n' });
      }, GUI_WAIT_MAX_SECONDS * 1000);
      var unregAbort = terminalRegisterAbort(session, function () {
        var i = waiters.indexOf(entry);
        if (i !== -1) { waiters.splice(i, 1); }
        clearTimeout(timer);
        resolve({ exit_code: 130, stdout: '', stderr: '' });
      });
      waiters.push(entry);
    });
  }

  // The first top-level single pipe in a statement: {head, rest}, or null. Quotes and || are respected.
  function terminalSplitPipeHead(text) {
    var s = String(text || ''), quote = null;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) { if (ch === '\\' && quote === '"') { i++; continue; } if (ch === quote) { quote = null; } continue; }
      if (ch === "'" || ch === '"') { quote = ch; continue; }
      if (ch === '\\') { i++; continue; }
      if (ch === '|') {
        if (s.charAt(i + 1) === '|') { i++; continue; }
        var head = s.slice(0, i).trim(), rest = s.slice(i + 1).trim();
        return head && rest ? { head: head, rest: rest } : null;
      }
    }
    return null;
  }
  function firstWordOf(text) { return (String(text || '').trim().match(/^\S+/) || [''])[0]; }

  // `head | virtual ...`: the head runs first in busybox, its stdout is handed to the virtual command as its stdin (pre-fed, not live).
  function terminalExecPipedVirtual(session, pipedIn, env, capture) {
    var headCap = { stdout: '', stderr: '', exitCode: 0 };
    return terminalExecPipeHead(session, pipedIn.head, env, headCap).then(function () {
      capture.stderr += headCap.stderr || '';
      return terminalExecVirtualCommand(session, pipedIn.rest, firstWordOf(pipedIn.rest), env, capture, headCap.stdout || '');
    });
  }
  // the part in front of the pipe: its output is only for the command behind it. Compiled programs and the build tools need the other shell.
  function terminalExecPipeHead(session, head, env, headCap) {
    var word = firstWordOf(head);
    if (word.indexOf('/') === -1 && VIRTUAL_ASYNC_COMMANDS.indexOf(word) === -1 && !terminalPipesIntoProgram(session, terminalSplitPipeHead(head))) { return terminalRunShellBatch(session, [head], env, headCap, true); }
    session._mute = (session._mute || 0) + 1;
    return (word.indexOf('/') !== -1 || TERMINAL_BUILD_COMMANDS.indexOf(word) !== -1 ? terminalBuildStatement(session, head, env, headCap) : terminalExecStatements(session, [{ text: head, sep: '' }], env, headCap))
      .then(function () { session._mute--; }, function (e) { session._mute--; throw e; });
  }
  // `a | b | python x`: split in front of the first command that reads the pipe in the page
  function terminalSplitPipeAtReader(text) {
    for (var p = terminalSplitPipeHead(text), at = p; at; at = terminalSplitPipeHead(at.rest)) {
      if (VIRTUAL_STDIN_COMMANDS.indexOf(firstWordOf(at.rest)) !== -1) { return { head: String(text).trim().slice(0, String(text).trim().length - at.rest.length).replace(/\|\s*$/, '').trim(), rest: at.rest }; }
    }
    return p;
  }


  // A short beep (gui tone). A page that cannot play (no audio, blocked until a click) stays silent: a tone never fails the program.




  // `node <file.js>`: the program runs in a sandboxed iframe (ai_chat_js_program.js); its gui calls go to this terminal's window host.
  // Only the file is read (process.argv is not supported); stdout and stderr come back the way any other command's do.
  // require('./x.js') and require('./window.ui') of a program: the files it names are read and go along (a .js file as a module,
  // anything else as its text). Only literal relative names are followed; the program's own lines keep their numbers.
  function nodeBundle(session, file, code) {
    var found = {}, order = [], pattern = /\brequire\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
    function join(from, name) {
      var parts = from.split('/').slice(0, -1);
      name.split('/').forEach(function (x) { if (x === '..') { if (parts.length && parts[parts.length - 1] !== '..') { parts.pop(); } else { parts.push(x); } } else if (x !== '.' && x !== '') { parts.push(x); } });
      return (from.charAt(0) === '/' && parts[0] !== '' ? '/' : '') + parts.join('/');
    }
    function scan(from, text) {
      var wanted = [], m, p = new RegExp(pattern.source, 'g');
      while ((m = p.exec(text))) { wanted.push(m[2]); }
      return wanted.reduce(function (chain, name) {
        var path = join(from, name);
        return chain.then(function () {
          if (order.indexOf(path) >= 0 || order.length >= 50) { return null; }
          order.push(path);
          return readSandboxBytes(session, path).then(function (bytes) { found[path] = new TextDecoder('utf-8', { fatal: false }).decode(bytes); return /\.m?js$/.test(path) ? scan(path, found[path]) : null; });
        });
      }, Promise.resolve());
    }
    return scan(file, code).then(function () {
      if (!order.length) { return code; }
      // a function declaration at the end is known from the first line on
      return code + '\nfunction require(name, from) { if (!/^\\.\\.?\\//.test(name)) { return window.require(name); } var F = require.files || (require.files = ' + JSON.stringify(found).replace(/</g, '\\u003c') + '), M = require.made || (require.made = {}), join = ' + join.toString() +
        ', path = join(from || ' + JSON.stringify(file) + ', name); if (!(path in F)) { throw new Error("Cannot find module " + name); } if (!/\\.m?js$/.test(path)) { return F[path]; }' +
        ' if (!M[path]) { M[path] = { exports: {} }; new Function("module", "exports", "require", F[path])(M[path], M[path].exports, function (n) { return require(n, path); }); } return M[path].exports; }';
    });
  }

  function terminalNode(session, argsText) {
    var words = shellSplitWords(argsText); // argsText is the command after "node" (terminalExecVirtualCommand strips the name)
    if (words.length < 1) { return Promise.resolve({ exit_code: 2, stdout: '', stderr: 'usage: node <file.js>\n' }); }
    if (!window.AiChatJsProgram) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'node: the JavaScript runner is not loaded on this page\n' }); }
    var stopped = false, run = null, swapSpaces = {}, audioOwner = {};
    var closeSwapSpaces = function () {
      Object.keys(swapSpaces).forEach(function (s) { if (window.AiChatSwap) { window.AiChatSwap.close(s).catch(function () {}); } });
      // the program's sounds stop when it ends (upstream: stopOwner)
      try { if (window.AiChatAudioHost && window.AiChatAudioHost.shared) { window.AiChatAudioHost.shared.stopOwner(audioOwner); } } catch (e) { /* no audio yet */ }
    };
    var work = readSandboxBytes(session, words[0]).then(function (bytes) {
      if (stopped) { return { exit_code: 130, stdout: '', stderr: '' }; }
      return nodeBundle(session, words[0], new TextDecoder('utf-8', { fatal: false }).decode(bytes)).then(function (code) {
      run = terminalGuiRun(session, terminalGuiOp);
      // after Ctrl+C the program's own window calls fail at once; the iframe itself is not reachable from here, so it ends at its own timeout
      // swap.* ops go to the page's swap core (ai_chat_swap.js): the program's pages live in IndexedDB, not in the iframe
      var onGui = function (op, a) {
        if (stopped) { return Promise.reject(new Error('interrupted')); }
        if (String(op).indexOf('swap.') === 0) {
          if (!window.AiChatSwap) { return Promise.reject(new Error('the swap core is not loaded on this page')); }
          if (a && a.space) { swapSpaces[String(a.space)] = true; }
          return window.AiChatSwap.op(op, a);
        }
        // fs.promises of the program: the files of this terminal only, not the user's folders under /mnt
        if (String(op) === 'fs.read' || String(op) === 'fs.write') {
          var at = resolvePath(session.cwd, String(a && a.path || ''));
          if (/^\/mnt(\/|$)/.test(at)) { return Promise.reject(new Error('a program does not reach /mnt')); }
          return getSessionFsStore(session).then(function (fsStore) {
            if (String(op) === 'fs.write') { var bin = atob(a.b64), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) { u[i] = bin.charCodeAt(i); } writeBytesToFs(fsStore, at, u); return true; }
            var bytes = sandboxFileBytes(fsStore, at), s = ''; for (var k = 0; k < bytes.length; k += 0x8000) { s += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000)); } return { b64: btoa(s) };
          });
        }
        if (String(op) === 'gui.audio') { return Promise.resolve().then(function () { return audioHostShared().handle(a, audioOwner); }); }
        return run.gui(op, a);
      };
      return window.AiChatJsProgram.run(code, { onGui: onGui, policy: window.SPE_NODE_POLICY, argv: words }).then(function (r) { closeSwapSpaces(); run.finish(); return r; }, function (e) { closeSwapSpaces(); run.finish(); throw e; });
      });
    }, function (e) {
      return { exit_code: 1, stdout: '', stderr: 'node: ' + ((e && e.message) || e) + '\n' };
    });
    return terminalAbortable(session, work, function () { stopped = true; closeSwapSpaces(); if (run) { run.finish(); } });
  }

  // `python <file.py> [args]` and `python -c "<code>" [args]`: the same engine as the AI chat's python_execute (AiChatPython, which runs
  // the Python worker with the API bridge). The terminal is its place: its working directory is Python's /work, its gui calls draw in this
  // terminal's window host (terminalGuiOp), and the files it writes come back into the working directory. input() and sys.stdin read the
  // keyboard only when the line was typed at the prompt (capture.stdin 'keyboard', see terminalRunShellText); a terminal_run call gets EOF.
  //
  // The line editor of input() in a terminal python run: pure, no DOM or timers. st = {buf: the line typed so far}; data = the keystrokes
  // (a paste may hold several characters). Returns {buf, echo, line?, rest?, eof?, abort?}: echo is what the terminal shows; line is the
  // finished line with its "\n" (rest = the keystrokes typed after the Enter, for the next read); eof on Ctrl+D at an empty line; abort on
  // Ctrl+C (the caller ends the wait). Backspace edits; escape sequences (arrow keys, Delete) are skipped, not edited.
  // st.hidden: a password, nothing of it is shown, not even the end of the line (the program writes that itself).
  function terminalStdinLine(st, data) {
    if (st.hidden) { var h = terminalStdinLine({ buf: st.buf }, data); h.echo = ''; return h; }
    var buf = st.buf || '', echo = '', s = String(data || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\x1b') { var esc = /^\x1b\[[0-9;]*[A-Za-z~]/.exec(s.slice(i)); if (esc) { i += esc[0].length - 1; } continue; }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && s.charAt(i + 1) === '\n') { i++; }
        return { buf: '', echo: echo + '\r\n', line: buf + '\n', rest: s.slice(i + 1) };
      }
      if (ch === '\x03') { return { buf: buf, echo: echo, abort: true }; }
      if (ch === '\x04') { if (buf === '') { return { buf: '', echo: echo + '\r\n', eof: true }; } continue; }
      if (ch === '\x7f' || ch === '\b') { if (buf.length) { buf = buf.slice(0, -1); echo += '\b \b'; } continue; }
      if (ch >= ' ') { buf += ch; echo += ch; }
    }
    return { buf: buf, echo: echo };
  }
  // The page side of the stdin.readline bridge op (input() / sys.stdin in a terminal run): prints the prompt, then collects one line from the
  // keystrokes. handleTerminalInput sends the keys to session._stdinWait while the read waits (they are not dropped as "busy"). Resolves
  // {line} (with its "\n") or {eof: true}. Ctrl+C ends the wait with eof; the python command itself ends with 130 (terminalPython's abort).
  // Keys typed after the Enter of this line are kept in session._stdinRest for the next read (cleared when the python command ends).
  function terminalStdinReadline(session, a) {
    session.term.write(String((a && a.prompt) || '').replace(/\r?\n/g, '\r\n'));
    return new Promise(function (resolve) {
      var hidden = !!(a && a.hidden), st = { buf: '', hidden: hidden }, done = false, unregAbort = null;
      function finish(result) {
        if (done) { return; }
        done = true;
        if (unregAbort) { unregAbort(); }
        session._stdinWait = null;
        resolve(result);
      }
      unregAbort = terminalRegisterAbort(session, function () { finish({ eof: true }); });
      session._stdinWait = {
        feed: function (data) {
          var r = terminalStdinLine(st, data);
          st = { buf: r.buf, hidden: hidden };
          if (r.echo) { session.term.write(r.echo); }
          if (r.abort) { session.term.write('^C\r\n'); terminalInterrupt(session); return; }
          if (r.eof) { finish({ eof: true }); return; }
          if (r.line !== undefined) { session._stdinRest = r.rest || ''; finish({ line: r.line }); }
        }
      };
      var pending = session._stdinRest || '';
      session._stdinRest = '';
      if (pending) { session._stdinWait.feed(pending); }
    });
  }
  // piped: the output goes on into a pipe or a file, so it is not written while the program runs
  function terminalPython(session, argsText, capture, piped, env, stdinText) {
    var given = typeof stdinText === 'string' ? stdinText.match(/[^\n]*\n|[^\n]+$/g) || [] : null; // text from a pipe
    session.pyCmd = String(argsText || '').replace(/\s+/g, ' ').trim();
    var P = window.AiChatPython, T = window.AiChatTerminal;
    var keyboard = !given && !!(capture && capture.stdin === 'keyboard');
    if (!P || !T || !T.snapshotTreeForPython) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'python: the Python runner is not loaded on this page\n' }); }
    var words = shellSplitWords(argsText);
    var usage = { exit_code: 2, stdout: '', stderr: 'usage: python <script.py> [args...]  or  python -c "<code>" [args...]\n' };
    if (!words.length || (words[0] === '-c' && words.length < 2)) { return Promise.resolve(usage); }
    var job = words[0] === '-c' ? { code: words[1], argv: words.slice(2) } : { script: words[0], argv: words.slice(1) };
    var unavailable = function (what) { return function () { return Promise.reject(new Error(what + ' is not available from the terminal python')); }; };
    var stopped = false;
    if (keyboard) { session._stdinActive = true; session._stdinRest = ''; }
    var work = T.snapshotTreeForPython(session.id).then(function (tree) {
      if (stopped) { return { exit_code: 130, stdout: '', stderr: '' }; }
      var run = terminalGuiRun(session, terminalGuiOp);
      // a script that imports numba / cupy / torch / pycuda gets the GPU compatibility layer (P.run only looks at `code`, so a script FILE is looked at here)
      var gpuNeeded = false;
      try {
        var Pre = window.AiChatGpuPreload, text = job.code;
        if (Pre && job.script) {
          var want = String(job.script).replace(/^\.\//, ''), ent = (tree.files || []).filter(function (f) { return f.path === want; })[0];
          if (ent) { text = new TextDecoder('utf-8').decode(Uint8Array.from(atob(ent.b64), function (c) { return c.charCodeAt(0); })); }
        }
        gpuNeeded = !!(Pre && typeof text === 'string' && Pre.scriptNeedsShim(text));
      } catch (e) { gpuNeeded = false; }
      // the same bridges as python_execute (our tools, Redmine, services, the model); no slash command here, so writes are refused
      var app = window.AiChatApp, bridges = app && app.pythonBridges ? app.pythonBridges() : {};
      return P.run(Object.assign({
        code: job.code, script: job.script, argv: job.argv, files: tree.files, cwd: tree.cwd, env: env || {}, readsKeyboard: keyboard, packages: terminalInstalledPackages.slice(), bridge: true, timeoutMs: 300000, gpu: gpuNeeded,
        gui: run.gui, onOutput: piped ? undefined : function (t, bad) { writeOutput(session, (bad ? '\x1b[31m' : '') + String(t).replace(/\r?\n/g, '\r\n') + (bad ? '\x1b[0m' : '')); },
        present: function (win, node, bmp) { if (session.guiHost && session.guiHost.presentFrame) { return session.guiHost.presentFrame(session, String(win), String(node), bmp); } try { bmp.close(); } catch (e) { /* */ } return false; },
        stdinText: given ? stdinText : undefined,
        stdin: keyboard ? function (a) { return terminalStdinReadline(session, a); } : given ? function (a) { if (a && a.prompt) { writeOutput(session, String(a.prompt).replace(/\r?\n/g, '\r\n')); } return Promise.resolve(given.length ? { line: given.shift() } : { eof: true }); } : undefined,
        browser: unavailable('browser control'), fapEnsure: unavailable('file access'), llm: unavailable('the python LLM endpoint'),
        llmHttp: unavailable('the LLM HTTP bridge'), visionDescribe: unavailable('vision')
      }, bridges)).then(function (r) { run.finish(); session._stdinRest = ''; session._stdinActive = false; return r; }, function (e) { run.finish(); session._stdinRest = ''; session._stdinActive = false; throw e; });
    }).then(function (r) {
      if (r.streamed && capture) { capture.stdout += r.streamed.stdout; capture.stderr += r.streamed.stderr; }
      var written = (r.files && r.files.length) ? T.importFilesFromPython(session.id, r.files).then(function () { return ''; }, function (e) {
        return 'python: could not write its files into the terminal: ' + ((e && e.message) || e) + '\n';
      }) : Promise.resolve('');
      return written.then(function (note) { return { exit_code: r.exit_code, stdout: r.stdout || '', stderr: (r.stderr || '') + note }; });
    }, function (e) {
      session._stdinActive = false;
      return { exit_code: 1, stdout: '', stderr: 'python: ' + ((e && e.message) || e) + '\n' };
    });
    // Ctrl+C: the worker is terminated (P.abort), the run's windows are closed when its own run ends, the command ends with 130
    return terminalAbortable(session, work, function () { stopped = true; session._stdinActive = false; session._stdinRest = ''; P.abort(); });
  }

  // `lli file.ll [args]`: a program whose IR calls the host library (SDL2, OpenGL, GTK3, printf, OpenCL) runs in the llc worker
  // (AiChatLlvm.lliHost: ai_chat_llvm_worker.js, no JSPI). Its windows are this terminal's window host, the same gui.* ops python uses.
  // Its files are the working directory (snapshot), and the files it writes come back into it. Any other program runs as before, with the
  // sync builtin (AiChatLlvm.runBuiltin), on the same files.
  function terminalLli(session, argsText, stdinText) {
    var L = window.AiChatLlvm, T = window.AiChatTerminal;
    if (!L || !L.lliHost || !L.runBuiltin || !T || !T.snapshotTreeForPython) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'lli: the llvm runner is not loaded on this page\n' }); }
    var enc = new TextEncoder(), dec = new TextDecoder('utf-8'), argv = ['lli'].concat(shellSplitWords(argsText));
    var stdinBytes = enc.encode(String(stdinText || '')), abortBox = {}, stopped = false;
    var run = terminalGuiRun(session, terminalGuiOp);
    var work = L.ensure().then(function () { return T.snapshotTreeForPython(session.id); }).then(function (tree) {
      var inTree = {}, overlay = {};
      (tree.files || []).forEach(function (f) { inTree[f.path] = f.b64; });
      var readFile = function (p) {
        var k = String(p).replace(/^\.\//, '');
        if (Object.prototype.hasOwnProperty.call(overlay, k)) { return overlay[k]; }
        if (!Object.prototype.hasOwnProperty.call(inTree, k)) { return null; }
        var bin = atob(inTree[k]), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
        return bytes;
      };
      var writeFile = function (p, bytes) { overlay[String(p).replace(/^\.\//, '')] = bytes; };
      var written = function () { return Object.keys(overlay).map(function (k) { return { path: k, bytes: overlay[k] }; }); };
      var warn = function (t) { session.term.write('\x1b[33m' + String(t).replace(/\r?\n/g, '\r\n') + '\x1b[0m'); };
      // dim status lines written as they happen (upstream: the ICD banner before the run)
      var info = function (t) { session.term.write('\x1b[2m' + String(t).replace(/\r?\n/g, '\r\n') + '\x1b[0m\r\n'); };
      return L.lliHost({ argv: argv, readFile: readFile, writeFile: writeFile, stdin: stdinBytes, env: {}, gui: run.gui, warn: warn, info: info, abortBox: abortBox }).then(function (r) {
        if (r.handled) { return { r: r, files: written() }; }
        // not a host program (or no SharedArrayBuffer here): the sync builtin, reading and writing the same snapshot
        var out = [], errs = [];
        var code = L.runBuiltin({ argv: argv, stdin: function () { return stdinBytes; }, stdout: function (b) { out.push(b); }, stderr: function (b) { errs.push(b); },
          fs: { read: readFile, write: writeFile }, env: {} });
        var join = function (list) { var n = 0, i; for (i = 0; i < list.length; i++) { n += list[i].length; } var all = new Uint8Array(n), o = 0; for (i = 0; i < list.length; i++) { all.set(list[i], o); o += list[i].length; } return dec.decode(all); };
        return { r: { handled: true, exit_code: code, stdout: join(out), stderr: join(errs) }, files: written() };
      });
    }).then(function (x) {
      run.finish();
      var r = x.r, files = x.files;
      if (!files.length) { return { exit_code: r.exit_code, stdout: r.stdout || '', stderr: r.stderr || '' }; }
      var b64 = function (bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) { s += String.fromCharCode(bytes[i]); } return btoa(s); };
      return T.importFilesFromPython(session.id, files.map(function (f) { return { path: f.path, b64: b64(f.bytes) }; })).then(function () { return ''; }, function (e) {
        return 'lli: could not write its files into the terminal: ' + ((e && e.message) || e) + '\n';
      }).then(function (note) { return { exit_code: r.exit_code, stdout: r.stdout || '', stderr: (r.stderr || '') + note }; });
    }, function (e) {
      run.finish();
      return { exit_code: 1, stdout: '', stderr: 'lli: ' + ((e && e.message) || e) + '\n' };
    });
    // Ctrl+C: the worker is terminated (lliHost's abort), the command ends with 130
    return terminalAbortable(session, work, function () { stopped = true; if (abortBox.abort) { abortBox.abort(); } run.finish(); });
  }
  // ============================================================
  // clang / clang++ / cc / c++ (assets/javascripts/ai_chat_clang.js: the compiler, its download and the arguments) and the wasm
  // programs it makes (run by the WASI runner the lli/wasmrun commands use). Port of upstream floating-assistant's clang route.
  // ============================================================
  function mkdirpFs(fsStore, dir) {
    var cur = '';
    dir.split('/').filter(Boolean).forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } });
  }
  // The file access ai_chat_clang.js needs, on this session's sandbox filesystem. Progress lines are written in place (transient).
  function clangIo(session, fsStore, signal) {
    return {
      cwd: session.cwd,
      signal: signal || undefined,
      readFile: function (abs) { return sandboxFileBytes(fsStore, abs); },
      writeFile: function (abs, bytes) { mkdirpFs(fsStore, abs.slice(0, abs.lastIndexOf('/')) || '/'); writeBytesToFs(fsStore, abs, bytes); },
      isDir: function (abs) { return isDirFs(fsStore, abs); },
      listDir: function (abs) { return fsStore.readdirSync(abs); },
      removeFile: function (abs) { fsStore.unlinkSync(abs); },
      markExecutable: function (abs) { session.execMarks = session.execMarks || {}; session.execMarks[abs] = true; },
      status: function (text, transient) { session.term.write('\r\x1b[2K\x1b[2m' + String(text).replace(/\r?\n/g, '\r\n') + '\x1b[0m' + (transient ? '' : '\r\n')); }
    };
  }
  // clang / clang++ / cc / c++ as a virtual command: resolves {exit_code, stdout, stderr}; Ctrl+C stops the download or the compile.
  function terminalClang(session, name, argsText) {
    var C = window.AiChatClang;
    if (!C) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: name + ': ai_chat_clang.js is not loaded on this page\n' }); }
    var ac = typeof AbortController !== 'undefined' ? new AbortController() : { signal: undefined, abort: function () {} };
    var work = ensureBashWasmLoaded().then(function (runtime) { return ensureTerminalFsStore(session, runtime); }).then(function (fsStore) {
      return C.command(name, shellSplitWords(argsText || ''), clangIo(session, fsStore, ac.signal));
    });
    return terminalAbortable(session, work, function () { ac.abort(); });
  }
  // true when the file starts with the wasm magic (\0asm): a compiled program, run by terminalRunWasmProgram
  function terminalIsWasmAt(fsStore, abs) {
    try {
      var st = fsStore.statSync(abs);
      if (st.size < 4 || (st.mode & 0o170000) === 0o040000) { return false; }
      var head = new Uint8Array(4); fsStore.readSync(abs, head, 0, 4);
      return head[0] === 0 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d || head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46; // a WebAssembly program, or one for Linux (toolwire/elf_run.js)
    } catch (e) { return false; }
  }
  // ./prog that is a wasm module: runs it (WASI, and the lli host's imports: gui, files, OpenCL) with the gui bridge of this terminal.
  // Output goes to the terminal, and to capture when one is given. Ctrl+C stops it (the abort box of the host run).
  function terminalRunWasmProgram(session, fsStore, abs, argsText, capture) {
    var C = window.AiChatClang;
    if (!C) { session.term.write('\x1b[31mwasm: ai_chat_clang.js is not loaded on this page\x1b[0m\r\n'); return Promise.resolve(); }
    var stop = { on: false }, keyboard = !capture || capture.stdin === 'keyboard', hostedStop = null;
    function say(kind, t) { if (stop.on) { return; } if (capture) { capture[kind] += t; } t = String(t).replace(/\r?\n/g, '\r\n'); writeOutput(session, kind === 'stderr' ? '\x1b[31m' + t + '\x1b[0m' : t); }
    var live = terminalWasi(sandboxFileBytes(fsStore, abs)).then(function (W) {
      if (stop.on) { return null; }
      if (!W) { var h = terminalHostedWasm(session, fsStore, abs, argsText, capture); hostedStop = h.stop; return h.work; }
      var run = terminalGuiRun(session, terminalGuiOp, true); if (keyboard) { session._stdinActive = true; session._stdinRest = ''; }
      function idle() { if (keyboard) { session._stdinActive = false; session._stdinRest = ''; } }
      return ensureTerminalBuildLoaded().then(function () {
        return W.command(abs, shellSplitWords(argsText || ''), { cwd: session.cwd, env: Object.assign({ HOME: '/work', PATH: '/usr/bin:/bin' }, session.shellVars), keys: keyboard ? function (k) { return terminalStdinReadline(session, k); } : null, out: function (t) { say('stdout', t); }, err: function (t) { say('stderr', t); }, stop: stop, gui: run.gui }, terminalBuildFs(session));
      }).then(function (code) { idle(); run.finish(); if (capture) { capture.exitCode = code; } }, function (e) { idle(); run.finish(); say('stderr', String((e && e.message) || e) + '\n'); if (capture) { capture.exitCode = 126; } });
    });
    return terminalAbortable(session, live, function () { stop.on = true; if (keyboard) { session._stdinActive = false; session._stdinRest = ''; } if (hostedStop) { hostedStop(); } });
  }
  function terminalHostedWasm(session, fsStore, abs, argsText, capture) {
    var C = window.AiChatClang, run = terminalGuiRun(session, terminalGuiOp), io = clangIo(session, fsStore, null), abortBox = {};
    io.gui = run.gui; io.abortBox = abortBox;
    io.warn = function (t) { session.term.write('\x1b[33m' + String(t).replace(/\r?\n/g, '\r\n') + '\x1b[0m'); };
    var work = C.runWasm(io, abs, shellSplitWords(argsText || ''), new Uint8Array(0)).then(function (r) {
      run.finish();
      if (r.stdout) { writeOutput(session, String(r.stdout).replace(/\r?\n/g, '\r\n')); }
      if (r.stderr) { writeOutput(session, '\x1b[31m' + String(r.stderr).replace(/\r?\n/g, '\r\n') + '\x1b[0m'); }
      if (capture) { capture.stdout += r.stdout || ''; capture.stderr += r.stderr || ''; capture.exitCode = r.exit_code; }
    }, function (e) { run.finish(); session.term.write('\x1b[31m' + String((e && e.message) || e) + '\x1b[0m\r\n'); });
    return { work: work, stop: function () { if (abortBox.abort) { abortBox.abort(); } run.finish(); } };
  }
  // make / ninja / ar / gcc ... : the whole statement (with its pipes and redirections) runs in the shell of toolwire/build_host.js on this session's
  // files. clang is the one of this page, busybox answers what that shell does not know, and everything else goes the way of a typed command.
  var terminalBuildLoading = null;
  function ensureTerminalBuildLoaded() {
    if (window.TwBuild && window.TwBuildFs) { return Promise.resolve(); }
    var base = (window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/';
    if (!terminalBuildLoading) {
      terminalBuildLoading = TERMINAL_BUILD_FILES.reduce(function (before, f) { return before.then(function () { return loadScriptOnce(assetVersionQuery(base + 'toolwire/' + f + '.js')); }); }, Promise.resolve());
      terminalBuildLoading.catch(function () { terminalBuildLoading = null; });
    }
    return terminalBuildLoading;
  }
  // a compiled program runs in a worker (toolwire/wasi_run.js), also one with windows, OpenGL or OpenCL: its output is seen at once and it can read the keyboard. null when the browser cannot wait inside WebAssembly
  var terminalWasiLoading = null;
  function terminalWasi(bytes) {
    var elf = bytes[0] === 0x7f && bytes[1] === 0x45; if (typeof Worker !== 'function' || !elf && typeof WebAssembly.Suspending !== 'function') { return Promise.resolve(null); }
    if (!terminalWasiLoading) { terminalWasiLoading = loadScriptOnce(assetVersionQuery(((window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/') + 'toolwire/wasi_run.js')).then(function () { return window.TwWasiRun; }).catch(function () { terminalWasiLoading = null; return null; }); }
    return terminalWasiLoading.then(function (W) { if (!W) { return null; } if (elf) { return terminalSockets().then(function () { return W; }); } return WebAssembly.compile(bytes).then(function (m) { return WebAssembly.Module.imports(m).every(function (x) { return W.OURS.test(x.module); }) ? WebAssembly.Module.imports(m).some(function (x) { return x.module === 'spe_net'; }) ? terminalSockets().then(function () { return W; }) : W : null; }, function () { return null; }); });
  }
  // sockets of C programs are on the network of the shared documents plugin, which also leads to the services outside
  function terminalSockets() {
    var base = ((window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/').replace(/redmine_ai_chat\/$/, 'redmine_sharepoint_editors/javascripts/');
    if (!window.SPE_NET_BASE) { window.SPE_NET_BASE = new URL(assetVersionQuery(base + '*.js'), document.baseURI).href; } return Promise.resolve(terminalOutside(base));
  }
  var terminalParsersLoading = null;
  function terminalParsers() {
    if (!terminalParsersLoading) {
      var base = ((window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/').replace(/redmine_ai_chat\/$/, 'redmine_sharepoint_editors/javascripts/');
      terminalParsersLoading = TERMINAL_PARSER_FILES.reduce(function (before, f) { return before.then(function () { return loadScriptOnce(assetVersionQuery(base + f + '.js')); }); }, Promise.resolve())
        .then(function () { return { bison: window.SpeBisonC.command, flex: window.SpeFlexC.command, dtc: window.SpeDtc.command }; }).catch(function () { terminalParsersLoading = null; return null; });
    }
    return terminalParsersLoading;
  }
  // what Java programs ask of services outside goes the same way as from Python: through this page's bridge. In a project's page (shared documents) that page has set SPE_OUTSIDE itself, or null
  function terminalOutside(base) {
    var at = document.querySelector('[data-python-llm-url]'), url = at && at.getAttribute('data-python-llm-url');
    if (!url || window.SPE_OUTSIDE !== undefined) { return null; }
    return loadScriptOnce(assetVersionQuery(base + 'spe_services.js')).then(function () {
      window.SPE_OUTSIDE = window.SpeServices.make({ base: url.replace(/python_llm\/?$/, ''), csrf: function () { var m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; } });
    }).catch(function () { window.SPE_OUTSIDE = null; });
  }
  // java, javac, jar, javap: the Java machine of the shared documents plugin, loaded with the first command
  var terminalJavaLoading = null;
  function terminalJava() {
    if (!terminalJavaLoading) {
      var base = ((window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/').replace(/redmine_ai_chat\/$/, 'redmine_sharepoint_editors/javascripts/');
      terminalJavaLoading = loadScriptOnce(assetVersionQuery(base + 'spe_jvm_host.js')).then(function () { return terminalOutside(base); }).then(function () { return window.SpeJava; }).catch(function () { terminalJavaLoading = null; return null; });
    }
    return terminalJavaLoading;
  }
  // csc, mono, dotnet: the C# runtime of the same plugin
  var terminalCsLoading = null;
  function terminalCs() {
    if (!terminalCsLoading) {
      var base = ((window.AiChatTerminalAssetUrls || {}).gpuPyBase || '/plugin_assets/redmine_ai_chat/').replace(/redmine_ai_chat\/$/, 'redmine_sharepoint_editors/javascripts/');
      terminalCsLoading = loadScriptOnce(assetVersionQuery(base + 'spe_cs_host.js')).then(function () { return window.SpeCs; }).catch(function () { terminalCsLoading = null; return null; });
    }
    return terminalCsLoading;
  }
  // one view per terminal: it remembers the order of changes made within one millisecond
  function terminalBuildFs(session) {
    var store = session.fsStore; session.execMarks = session.execMarks || {};
    if (!session.buildFs || session.buildFs.store !== store) { session.buildFs = window.TwBuildFs.over(store, { readFile: sandboxFileBytes, writeFile: writeBytesToFs, runs: function (p) { return !!session.execMarks[p]; }, mark: function (p) { session.execMarks[p] = true; } }); }
    return session.buildFs;
  }
  function terminalBuild(session, text, env, capture) {
    var C = window.AiChatClang, stop = { on: false }, ac = typeof AbortController !== 'undefined' ? new AbortController() : { signal: undefined, abort: function () {} }, abortBox = {}, runtime, store;
    function say(kind, t) {
      if (stop.on) { return; } t = String(t); capture[kind] += t; t = t.replace(/\r?\n/g, '\r\n');
      writeOutput(session, kind === 'stderr' ? '\x1b[31m' + t + '\x1b[0m' : t);
    }
    function ioAt(cwd) { var io = clangIo(session, store, ac.signal); io.cwd = cwd; return io; }
    function told(c) { return function (r) { if (r.stdout) { c.out(String(r.stdout)); } if (r.stderr) { c.err(String(r.stderr)); } return r.exit_code || 0; }; }
    function program(path, a, c) {
      if (!terminalIsWasmAt(store, path)) { return sh.run(new TextDecoder().decode(sandboxFileBytes(store, path)), { cwd: c.cwd, env: c.env, args: a.slice(1), out: c.out, err: c.err, input: c.input, keys: c.keys, stop: stop }); }
      if (!C) { c.err(a[0] + ': ai_chat_clang.js is not loaded on this page\n'); return 126; }
      return terminalWasi(sandboxFileBytes(store, path)).then(function (W) {
        if (!W) { return hosted(path, a, c); } var run = terminalGuiRun(session, terminalGuiOp, true); function done(code) { run.finish(); return code; }
        return W.command(path, a.slice(1), { cwd: c.cwd, env: c.env, input: c.input, keys: c.keys, out: c.out, err: c.err, stop: stop, gui: run.gui }, terminalBuildFs(session)).then(done, function (e) { done(); throw e; });
      });
    }
    function hosted(path, a, c) {
      var run = terminalGuiRun(session, terminalGuiOp), io = ioAt(c.cwd); io.gui = run.gui; io.abortBox = abortBox; io.env = c.env;
      io.warn = function (t) { session.term.write('\x1b[33m' + String(t).replace(/\r?\n/g, '\r\n') + '\x1b[0m'); };
      return C.runWasm(io, path, a.slice(1), new TextEncoder().encode(c.input || '')).then(told(c)).then(function (code) { run.finish(); return code; }, function (e) { run.finish(); throw e; });
    }
    function other(a, c) {
      var line = a.map(shQuote).join(' ');
      if (TERMINAL_BUSYBOX_APPLETS.indexOf(a[0]) !== -1) {
        return runtime.run({ command: 'cd ' + shQuote(c.cwd) + '; ' + line, stdin: c.input || '', fs: store, wasm: runtime.wasmBytes.slice(0), inline: true, env: Object.assign({}, c.env, getSandboxTzEnv()) })
          .then(function (r) { return told(c)({ stdout: r.stdout, stderr: r.stderr, exit_code: r.exitCode }); });
      }
      var known = VIRTUAL_ASYNC_COMMANDS.indexOf(a[0]) !== -1 || a[0] === 'git' || SANDBOX_COMMAND_REGISTRY.hasOwnProperty(a[0]); if (!known) { c.err('sh: ' + a[0] + ': command not found\n'); return 127; }
      var was = session.cwd; session.cwd = c.cwd; function back() { session.cwd = was; }
      return runShellForProgram(session, line).then(function (r) { back(); return r.exit_code; }, function (e) { back(); throw e; });
    }
    // a line typed at the prompt: a Java program reads the keyboard; the AI's own commands get the end of input
    var keyboard = !!(capture && capture.stdin === 'keyboard'); if (keyboard) { session._stdinActive = true; session._stdinRest = ''; }
    function idle(r) { if (keyboard) { session._stdinActive = false; session._stdinRest = ''; } return r; }
    var sh;
    var work = Promise.all([ensureBashWasmLoaded(), ensureTerminalBuildLoaded()]).then(function (x) { runtime = x[0]; return ensureTerminalFsStore(session, runtime); }).then(function (fsStore) {
      store = fsStore; session.execMarks = session.execMarks || {};
      sh = window.TwBuild.shell(terminalBuildFs(session), {
        compile: function (name, a, c) { if (!C) { c.err(name + ': ai_chat_clang.js is not loaded on this page\n'); return 1; } return C.command(name, a, ioAt(c.cwd)).then(told(c)); }, program: program, other: other, parsers: terminalParsers, java: terminalJava, cs: terminalCs
      });
      return sh.run(text, { cwd: session.cwd, env: Object.assign({ HOME: '/work', PATH: '/usr/bin:/bin' }, session.shellVars, env), out: function (t) { say('stdout', t); }, err: function (t) { say('stderr', t); }, stop: stop, keys: keyboard ? function (a) { return terminalStdinReadline(session, a); } : null });
    }).then(function (code) { return idle({ exit_code: code, stdout: '', stderr: '' }); }, function (e) { return idle({ exit_code: 1, stdout: '', stderr: String((e && e.message) || e) + '\n' }); });
    return terminalAbortable(session, work, function () { idle(); stop.on = true; ac.abort(); if (abortBox.abort) { abortBox.abort(); } });
  }
  // ctx.runShell for program bundles (make's recipe lines): one line through the same path as a typed command. Resolves {exit_code}.
  function runShellForProgram(session, line) {
    return terminalRunShellText(session, line, {}, 'keyboard').then(function (cap) {
      return { exit_code: cap && typeof cap.exitCode === 'number' ? cap.exitCode : 0 };
    });
  }
  // The C++ examples (plugin assets examples/cpp, listed in its manifest.json): /work/examples/cpp/{common,game,gpgpu,gui}/...
  var CPP_EXAMPLES_DIR = '/work/examples/cpp';
  function seedCppExamples(fsStore) {
    var P = window.AiChatPython, base = P && P.assetBase ? P.assetBase() : '';
    if (!base || typeof fetch !== 'function') { return Promise.resolve(); }
    return fetch(base + 'examples/cpp/manifest.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); }).then(function (m) {
      var files = (m && m.files) || [], version = String((m && m.version) || '1');
      var stamp = CPP_EXAMPLES_DIR + '/.version', have = '';
      try { var st = fsStore.statSync(stamp), buf = new Uint8Array(st.size); fsStore.readSync(stamp, buf, 0, st.size); have = new TextDecoder().decode(buf); } catch (e) { have = ''; }
      if (have === version) { return null; }
      function mk(dir) { var cur = ''; dir.split('/').filter(Boolean).forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } }); }
      return Promise.all(files.map(function (f) {
        return fetch(base + 'examples/cpp/' + f, { cache: 'no-cache' }).then(function (r) { if (!r.ok) { throw new Error(f + ': HTTP ' + r.status); } return r.arrayBuffer(); }).then(function (buf) { return { f: f, bytes: new Uint8Array(buf) }; });
      })).then(function (got) {
        got.forEach(function (g) { var abs = CPP_EXAMPLES_DIR + '/' + g.f; mk(abs.replace(/\/[^/]*$/, '')); writeBytesToFs(fsStore, abs, g.bytes); });
        mk(CPP_EXAMPLES_DIR); writeBytesToFs(fsStore, stamp, new TextEncoder().encode(version));
      });
    }).catch(function (e) { try { console.warn('terminal: the C++ examples could not be loaded: ' + ((e && e.message) || e)); } catch (_) { /* no console */ } });
  }


  var zenityCounter = 0;
  // zenity ...: a dialog is a skill window. Messages from AiChatZenity.build go into the session's bridge state; session.guiHost draws it
  // (the window host, a later batch); the answer comes from the user's events and is printed the way zenity prints it.
  function terminalZenity(session, argsText, stdinText) {
    if (!window.AiChatZenity || !window.AiChatGuiBridge) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'zenity: the dialog modules are not loaded on this page\n' }); }
    var parsed = window.AiChatZenity.parse(shellSplitWords(argsText));
    if (!parsed.ok) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'zenity: ' + parsed.error + '\n' }); }
    if (!session.guiHost) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'zenity: the window host is not available in this terminal yet\n' }); }
    var G = window.AiChatGuiBridge, Z = window.AiChatZenity;
    session.guiBridge = session.guiBridge || G.createSession();
    if (parsed.mode === 'progress') {
      // --progress reads its lines from stdin (`printf '#Working\n40\n' | zenity --progress`): the last '#text' and number win, the bar opens at that state
      String(stdinText || '').split('\n').forEach(function (line) {
        var t = line.trim();
        if (t.charAt(0) === '#') { parsed.opts.text = t.slice(1); } else if (/^\d+(\.\d+)?$/.test(t)) { parsed.percentage = Math.min(100, parseFloat(t)); }
      });
    }
    var win = 'z' + (zenityCounter++);
    var msgs = Z.build(parsed, win);
    for (var i = 0; i < msgs.length; i++) {
      var r = G.apply(session.guiBridge, msgs[i]);
      if (!r.ok) { return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'zenity: ' + r.error + '\n' }); }
    }
    if (!session.guiHost.show(session, win)) {
      G.apply(session.guiBridge, { op: 'close', id: win });
      return Promise.resolve({ exit_code: 1, stdout: '', stderr: 'zenity: too many windows open (at most ' + GUI_HOST_MAX + ')\n' });
    }
    var immediate = Z.immediate(parsed);
    if (immediate) { return Promise.resolve(immediate); }
    var st = Z.start(parsed);
    function close() { G.apply(session.guiBridge, { op: 'close', id: win }); session.guiHost.hide(session, win); }
    function loop() {
      return guiNextEvent(session, win, parsed.timeout * 1000).then(function (line) {
        if (line === null) { close(); return { exit_code: 5, stdout: '', stderr: '' }; }
        var ev = null;
        try { ev = JSON.parse(line); } catch (e) { ev = null; }
        var done = Z.onEvent(parsed, st, ev);
        if (done) { close(); return done; }
        return loop();
      });
    }
    // Ctrl+C: the dialog closes and the command ends with 130 (the pending event wait is dropped by guiNextEvent's own abort)
    return terminalAbortable(session, loop(), close);
  }


  // ============================================================
  // The GUI window host (todo 4): the skill windows of one terminal (or of the page, when a program names no terminal). Each window is a free-standing
  // floating window of the page: appended to document.body and moved / sized by AiChatWindow (ai_chat_window.js), like every other floating window. It is
  // NOT drawn inside the terminal, so a small, popped-out or moved terminal neither clips it nor moves it, and its place and size are its own. At most
  // GUI_HOST_MAX at a time. Windows are drawn from the bridge state by AiChatGuiRender; a click or a key goes back through guiDeliverEvent, as the line
  // AiChatGuiBridge.eventLine builds.
  // ============================================================
  var GUI_HOST_MAX = 4; // as in ai_chat_gui_host.js


  // ---- a Python GUI window in the conversation: its bubble keeps the title, the command that opened it and the last frame. A program
  // does not survive a page refresh (the bubble says so); its window is never restored as a window.
  function guiBubbleKey(session, winId) { return ('gui-' + String(session.id || 'page') + '-' + String(winId)).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64); }
  function guiInfoSet(key, patch) {
    try {
      var k = 'redmine_ai_chat_gui_snap_' + key, cur = {};
      try { cur = JSON.parse(window.localStorage.getItem(k) || '{}') || {}; } catch (e0) { cur = {}; }
      Object.keys(patch).forEach(function (p) { cur[p] = patch[p]; });
      window.localStorage.setItem(k, JSON.stringify(cur));
    } catch (e) { /* storage full or blocked: the bubble has no frame or command */ }
  }
  // the window's largest canvas, drawn at most 240 px wide (a JPEG data URL), or null
  function guiFrameOf(el) {
    var cv = [].slice.call(el.querySelectorAll('canvas')).filter(function (c) { return c.width > 0 && c.height > 0; }).sort(function (a, b) { return b.width * b.height - a.width * a.height; })[0];
    if (!cv) { return null; }
    var sc = Math.min(1, 240 / cv.width), t = document.createElement('canvas');
    t.width = Math.max(1, Math.round(cv.width * sc)); t.height = Math.max(1, Math.round(cv.height * sc));
    try { t.getContext('2d').drawImage(cv, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.7); } catch (e) { return null; }
  }
  function guiSnapSoon(session, winId, entry) { clearTimeout(entry.snapTimer); entry.snapTimer = setTimeout(function () { guiSnapNow(session, winId, entry); }, 700); }
  function guiSnapNow(session, winId, entry) { try { if (entry && entry.el) { var img = guiFrameOf(entry.el); if (img) { guiInfoSet(guiBubbleKey(session, winId), { img: img }); } } } catch (e) { /* no frame */ } }
  // a new Python window: its title and command are kept, and the conversation gets its bubble (kind gui)
  function guiRecordWindow(session, winId) {
    var key = guiBubbleKey(session, winId), cmd = String(session.pyCmd || '').slice(0, 260);
    var snap = window.AiChatGuiBridge && session.guiBridge ? window.AiChatGuiBridge.snapshot(session.guiBridge, winId) : null;
    var title = (snap && snap.title) || String(winId);
    guiInfoSet(key, { title: title, cmd: cmd });
    if (window.AiChatWindow && window.AiChatWindow.record) {
      window.AiChatWindow.record('gui', key, 'Python: ' + title, '/python' + (cmd ? ' ' + cmd : '')).then(null, function () { /* the window works without the record */ });
    }
  }
  // a bubble of a Python window after a refresh: the frame it had, and what the program was. The program is gone; "run again" only puts the command into the compose box.
  function guiBubbleBuild(host, id) {
    var info = {};
    try { info = JSON.parse(window.localStorage.getItem('redmine_ai_chat_gui_snap_' + id) || '{}') || {}; } catch (e) { info = {}; }
    var zh = /^zh/i.test(document.documentElement.lang || '');
    host.textContent = '';
    var note = document.createElement('div');
    note.textContent = zh ? '程式已經不在了（頁面重新整理後程式不會保留，視窗不會接回）。' : 'The program is gone (a refresh does not keep a Python program; its window is not restored).';
    host.appendChild(note);
    if (info.img) { var im = document.createElement('img'); im.src = info.img; im.alt = ''; im.style.cssText = 'max-width:100%;max-height:240px;border:1px solid #ccc;border-radius:4px;margin:.4em 0;display:block'; host.appendChild(im); }
    if (info.cmd) {
      var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ai-win-btn';
      btn.textContent = zh ? '再執行' : 'Run again';
      btn.title = zh ? '把指令放進輸入框（按送出才會執行）' : 'Puts the command in the compose box (send it to run)';
      btn.addEventListener('click', function () { var box = document.getElementById('ai-chat-input'); if (box) { box.value = '/python ' + info.cmd; box.focus(); } });
      var cmdLine = document.createElement('code'); cmdLine.textContent = 'python ' + info.cmd; cmdLine.style.marginRight = '.6em';
      host.appendChild(cmdLine); host.appendChild(btn);
    }
  }


  // The window host of a script run that names no terminal: skill windows (gui.py) are free-standing windows of the page (no layer of their own), so a skill with a
  // window (TestCaseViewer) does not need a /run-terminal. It is a session in the sense of terminalGuiOp: a bridge state, event queues and a window host.
  var pageGuiSessionObj = null;
  function pageGuiSession() {
    if (pageGuiSessionObj) { return pageGuiSessionObj; }
    var sess = { container: null, guiBridge: null, pageHost: true };
    sess.guiHost = terminalGuiHost(sess);
    pageGuiSessionObj = sess;
    return sess;
  }


  // The windows themselves are in ai_chat_gui_host.js. What the terminal adds: Ctrl+C ends a wait, and the conversation keeps a bubble with the last picture of a window.
  function guiHostModule() {
    var H = window.AiChatGuiHost; if (!H) { throw new Error('the window host is not loaded on this page'); }
    H.hooks.abort = terminalRegisterAbort; H.hooks.opened = guiRecordWindow; H.hooks.changed = guiSnapSoon; H.hooks.closing = guiSnapNow; return H;
  }
  function terminalGuiHost(session) { return guiHostModule().make(session); }
  function terminalGuiOp(session, op, a, owner) { return guiHostModule().op(session, op, a, owner); }
  function terminalGuiRun(session, guiOp, sounds) { return guiHostModule().run(session, guiOp, sounds); }
  function guiNextEvent(session, win, ms) { return guiHostModule().next(session, win, ms); }
  function audioHostShared() { return guiHostModule().audio(); }

  // One GUI message from program output, applied to the session's bridge state; the window host follows it: open shows the window
  // (and undoes the open when the host is full), close hides it, the other ops redraw it when it is shown.
  function terminalGuiApply(session, msg) {
    var G = window.AiChatGuiBridge;
    session.guiBridge = session.guiBridge || G.createSession();
    // pictures are not sent as program output: the line is too short for one, and the Python / JavaScript route (terminalGuiOp) decodes them
    if (msg.op === 'image') { return { ok: false, error: 'pictures are not sent as program output (use the pygame or gui route)' }; }
    var r = G.apply(session.guiBridge, msg);
    if (!r.ok) { return r; }
    var winId = String(msg.id);
    if (msg.op === 'open') {
      if (session.guiHost && session.guiHost.show(session, winId)) { return r; }
      G.apply(session.guiBridge, { op: 'close', id: winId });
      return { ok: false, error: 'the window cannot be shown (at most ' + GUI_HOST_MAX + ' windows at a time)' };
    }
    if (msg.op === 'close') { if (session.guiHost) { session.guiHost.hide(session, winId); } return r; }
    if (msg.op === 'draw') { if (session.guiHost) { session.guiHost.paint(session, winId, String(msg.node)); } return r; }
    if (msg.op === 'glframe') { return r; }   // painted by the gui.glframe call itself (no window refresh per frame)
    if (session.guiHost) { session.guiHost.refresh(session, winId); }
    return r;
  }

  // Program output may carry GUI messages: a complete line that starts with "@gui " is applied with terminalGuiApply and not shown.
  // The unfinished last part waits in session.guiPartial only when it could still become such a line; every other text is shown at once.
  function terminalGuiLines(session, text) {
    var G = window.AiChatGuiBridge;
    if (!G) { return text; }
    var parts = ((session.guiPartial || '') + text).split('\n');
    var rest = parts.pop(); // the text after the last newline
    var held = rest.length > 0 && (G.PREFIX.indexOf(rest) === 0 || rest.indexOf(G.PREFIX) === 0);
    session.guiPartial = held ? rest : '';
    var out = '';
    parts.forEach(function (line) {
      var parsed = G.parseLine(line.replace(/\r$/, ''));
      if (!parsed) { out += line + '\n'; return; }
      var r = parsed.error ? { ok: false, error: parsed.error } : terminalGuiApply(session, parsed.msg);
      if (!r.ok) { out += '\x1b[31m@gui: ' + r.error + '\x1b[0m\n'; }
    });
    return out + (held ? '' : rest);
  }

  // One output chunk of a shell batch. Returns the text to show; capture gets the same visible text (stdout), so the AI result never carries
  // the raw @gui protocol lines. silent output (the for-loop's LIST expansion) is captured as it is, never shown.
  function terminalShellOutputChunk(session, capture, text, channel, silent) {
    if (silent) { if (channel === 'stderr') { capture.stderr += text; } else { capture.stdout += text; } return ''; }
    if (channel === 'stderr') { capture.stderr += text; return terminalGuiLines(session, text); }   // stderr is shown as before; only stdout is stripped for the AI result
    var visible = terminalGuiLines(session, text);
    capture.stdout += visible;
    return visible;
  }

  // ============================================================
  // ssh -- one-shot remote command execution via the "aichat-ssh" bridge
  // (a small PHP+tmux service on the bare host, NOT this Docker
  // container -- see RedmineAiChat.ssh_bridge_base_url's own Ruby-side
  // comment). Ported from the same real-world mechanism ConnectLab
  // already uses in production (tmux + `ssh -J automation@<jump-host-
  // pool>`), driven here as an "expect"-style automation instead of a
  // human-facing live view: open a session once per (remote_user,
  // remote_host) pair, prime a distinctive PS1 sentinel so we can tell
  // "the shell is idle at its prompt" from "a command is still running"
  // without guessing at whatever prompt format the target itself uses,
  // then for each command append a second, unique sentinel + exit code
  // and poll tmux's own capture-pane until that sentinel comes back.
  //
  // Deliberate v1 scope: ONE-SHOT commands only (same shape as curl/
  // wget/httping) -- no live/interactive nested pty passthrough. Typing
  // `ssh user@host` with no command is a usage error, not a mode switch.
  // Sessions stay open (reused across multiple `ssh` calls to the same
  // host) until explicitly closed with `ssh -K user@host`, or until the
  // page/terminal session ends.
  // ============================================================
  var SSH_POLL_INTERVAL_MS = 300;
  var SSH_OPEN_TIMEOUT_MS = 15000;
  var SSH_COMMAND_TIMEOUT_MS = 60000;
  var SSH_MARKER_PREFIX = '___AICHAT_SSH_';

  function sshStripAnsi(text) {
    return String(text || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\r/g, '');
  }

  function sshCountOccurrences(haystack, needle) {
    if (!needle) { return 0; }
    var count = 0, idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) !== -1) { count++; idx += needle.length; }
    return count;
  }

  function sshSleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function sshBridgeCall(sshAction, remoteUser, remoteHost, extra) {
    var url = (window.AiChatTerminalAssetUrls || {}).terminalSshUrl;
    if (!url) { return Promise.reject(new Error('SSH bridge is not configured on this page')); }
    var data = Object.assign({ ssh_action: sshAction, remote_user: remoteUser, remote_host: remoteHost }, extra || {});
    // global:false -- this fires every 200ms while attached (plus once per
    // keystroke), and Redmine's own site-wide #ajax-indicator listens for
    // ANY jQuery ajax call by default; without this it never gets a chance
    // to turn back off and ends up covering the whole page continuously.
    return Promise.resolve($.ajax({ url: url, method: 'POST', dataType: 'json', data: data, global: false })).then(function (res) {
      if (res && res.success === false) { throw new Error(res.error || 'ssh bridge error'); }
      return res;
    }, function (xhr) {
      throw new Error((xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText || 'ssh bridge request failed');
    });
  }

  // A handful of known SSH/tmux failure phrases -- checked BEFORE treating
  // any non-empty capture as "we're at a live shell prompt", so a failed
  // login never gets mistaken for a ready session. These are ALWAYS
  // fatal, regardless of one-shot vs interactive mode -- unlike a plain
  // password prompt (see sshDetectPasswordPrompt below), which is a
  // perfectly normal, answerable state in interactive mode.
  function sshDetectFatalFailure(content) {
    var patterns = [
      { re: /permission denied/i, msg: 'permission denied (check the remote username / password, or that its authorized_keys trusts the automation jump account)' },
      { re: /host key verification failed/i, msg: 'host key verification failed on the target' },
      { re: /(connection refused|no route to host|could not resolve hostname|connection timed out|network is unreachable)/i, msg: 'could not reach the target host' },
      { re: /no reachable jump host in the pool/i, msg: 'no jump host in the pool was reachable' }
    ];
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].re.test(content)) { return patterns[i].msg; }
    }
    return null;
  }

  // A real, many targets here have no centralized key auth at all, so a
  // password prompt is only a PROBLEM for the unattended one-shot/AI path
  // (nobody there could ever answer it) -- in interactive mode a human is
  // watching the mirrored screen and can just type the password, exactly
  // like a real ssh session.
  function sshDetectPasswordPrompt(content) {
    return /password:\s*$/im.test(content);
  }

  function sshPollUntil(remoteUser, remoteHost, timeoutMs, predicate) {
    var deadline = Date.now() + timeoutMs;
    function attempt() {
      return sshBridgeCall('capture', remoteUser, remoteHost).then(function (res) {
        var content = sshStripAnsi(res.content || '');
        if (predicate(content)) { return content; }
        if (Date.now() > deadline) { throw new Error('timed out waiting for the remote shell'); }
        return sshSleep(SSH_POLL_INTERVAL_MS).then(attempt);
      });
    }
    return attempt();
  }

  // Waits for the session to either produce real (non-error) output, or
  // fail outright -- including the case where the bridge/tmux session has
  // ALREADY torn itself down (a target with no session left at all makes
  // even tmux's own SERVER exit, so a plain "session not found" can
  // actually show up as "no server running on <socket>" instead -- both
  // are treated the same way here). When treatPasswordAsFatal is true
  // (the one-shot/AI path), a bare password prompt is ALSO treated as a
  // failure -- see sshDetectPasswordPrompt's own comment for why.
  function sshWaitForConnectResult(remoteUser, remoteHost, timeoutMs, treatPasswordAsFatal) {
    var deadline = Date.now() + timeoutMs;
    var lastContent = '';
    function attempt() {
      return sshBridgeCall('capture', remoteUser, remoteHost).then(function (res) {
        var content = sshStripAnsi(res.content || '');
        lastContent = content;
        var failure = sshDetectFatalFailure(content);
        if (failure) { throw new Error(failure); }
        if (treatPasswordAsFatal && sshDetectPasswordPrompt(content)) {
          throw new Error('the target (or jump host) asked for a password -- this one-shot command bridge only supports key-based auth; open an interactive session instead (ssh ' + remoteUser + '@' + remoteHost + ', no trailing command) where you can type the password yourself');
        }
        if (content.trim().length > 0) { return content; }
        if (Date.now() > deadline) { throw new Error('timed out waiting for the remote session to start'); }
        return sshSleep(SSH_POLL_INTERVAL_MS).then(attempt);
      }, function (err) {
        var detail = lastContent ? (' -- last seen: ' + lastContent.trim().slice(-300)) : '';
        throw new Error('ssh connection failed' + detail + ' (' + ((err && err.message) || err) + ')');
      });
    }
    return attempt();
  }

  // Marker text appears TWICE in the pane once real: once as the pty's own
  // local echo of what we just typed (immediate, before anything runs),
  // and again when it's actually PRINTED as real output/prompt -- waiting
  // for just one occurrence would resolve the instant we send the text,
  // long before the command (or PS1 change) has actually taken effect.
  function sshWaitForMarkerTwice(remoteUser, remoteHost, marker, timeoutMs) {
    return sshPollUntil(remoteUser, remoteHost, timeoutMs, function (content) {
      var failure = sshDetectFatalFailure(content);
      if (failure) { throw new Error(failure); }
      return sshCountOccurrences(content, marker) >= 2;
    });
  }

  // Opens (or reuses) a session for one (remoteUser, remoteHost) pair,
  // priming a unique PS1 sentinel so later commands can reliably detect
  // "the shell is idle again" regardless of the target's own prompt.
  function sshEnsureSession(session, remoteUser, remoteHost) {
    if (session.remotePty && session.remotePty.remoteUser === remoteUser && session.remotePty.remoteHost === remoteHost) {
      return Promise.reject(new Error('an interactive ssh session to ' + remoteUser + '@' + remoteHost + ' is already attached in this terminal -- disconnect it first (~.) before running a one-shot command against the same host'));
    }
    session.sshBridge = session.sshBridge || {};
    var key = remoteUser + '@' + remoteHost;
    var entry = session.sshBridge[key];
    if (entry && entry.ready) { return Promise.resolve(entry); }
    if (entry && entry.opening) { return entry.opening; }

    entry = session.sshBridge[key] = { ready: false, opening: null };
    entry.opening = sshBridgeCall('open', remoteUser, remoteHost).then(function () {
      return sshWaitForConnectResult(remoteUser, remoteHost, SSH_OPEN_TIMEOUT_MS, true);
    }).then(function () {
      var readyMarker = SSH_MARKER_PREFIX + 'READY_' + Date.now() + '_' + Math.floor(Math.random() * 1e6) + '___';
      return sshBridgeCall('send_text', remoteUser, remoteHost, { text: "PS1='" + readyMarker + " '\n" }).then(function () {
        return sshWaitForMarkerTwice(remoteUser, remoteHost, readyMarker, SSH_OPEN_TIMEOUT_MS);
      });
    }).then(function () {
      entry.ready = true;
      entry.opening = null;
      return entry;
    }, function (err) {
      delete session.sshBridge[key];
      // Nothing will ever answer an unattended password prompt (or the
      // target may otherwise be sitting there half-connected) -- kill the
      // bridge/tmux session rather than leaving it lingering on the host.
      sshBridgeCall('close', remoteUser, remoteHost).catch(function () {});
      throw err;
    });
    return entry.opening;
  }

  // Runs exactly one command against an already-open (or freshly opened)
  // session, returning the same {stdout, stderr, exit_code} shape every
  // other virtual command already uses.
  function sshRunCommand(session, remoteUser, remoteHost, command) {
    return sshEnsureSession(session, remoteUser, remoteHost).then(function () {
      var token = Date.now() + '_' + Math.floor(Math.random() * 1e6);
      var doneMarker = SSH_MARKER_PREFIX + 'DONE_' + token + '_';
      var sentLine = command + '; echo "' + doneMarker + '$?"';
      return sshBridgeCall('send_text', remoteUser, remoteHost, { text: sentLine + '\n' }).then(function () {
        return sshPollUntil(remoteUser, remoteHost, SSH_COMMAND_TIMEOUT_MS, function (content) {
          return sshCountOccurrences(content, doneMarker) >= 2;
        });
      }).then(function (content) {
        var idx = content.lastIndexOf(doneMarker);
        var afterMarker = content.slice(idx + doneMarker.length);
        var exitMatch = afterMarker.match(/^(\d+)/);
        var exitCode = exitMatch ? parseInt(exitMatch[1], 10) : 0;
        var beforeMarker = content.slice(0, idx);
        var echoIdx = beforeMarker.lastIndexOf(sentLine);
        var output = echoIdx !== -1 ? beforeMarker.slice(echoIdx + sentLine.length) : beforeMarker;
        output = output.replace(/^\r?\n+/, '').replace(/\r?\n?$/, '');
        return { stdout: output ? output + '\n' : '', stderr: '', exit_code: exitCode };
      });
    }, function (err) {
      return { stdout: '', stderr: 'ssh: ' + String((err && err.message) || err) + '\n', exit_code: 255 };
    });
  }

  function parseSshArgs(argsText) {
    var text = String(argsText || '').trim();
    var m = /^([^\s@]+)@([^\s@]+)\s*/.exec(text);
    if (!m) { return null; }
    return { remoteUser: m[1], remoteHost: m[2], command: text.slice(m[0].length).trim() };
  }

  // ============================================================
  // Interactive passthrough -- entered by typing `ssh user@host` with NO
  // trailing command, exactly like real ssh usage. Every keystroke is
  // forwarded live (tmux send-keys -l -- literal bytes, including control
  // characters/escape sequences, no interpretation), and a fast poll loop
  // mirrors tmux's own capture-pane output WITH its real ANSI codes
  // (unlike the one-shot command path's stripped/parsed output) straight
  // onto this same xterm instance, so colours/cursor movement/full-screen
  // programs on the remote side render for real. `~.` at the start of a
  // line closes the connection, matching real ssh's own escape-sequence
  // convention (and its exact "Connection to host closed." message);
  // `~~` sends one literal `~`. Known limitation: the remote pty stays a
  // fixed 220x50 (whatever aichat_ssh's tmux window was sized to) --
  // no SIGWINCH/resize forwarding in this v1.
  // ============================================================
  var SSH_INTERACTIVE_POLL_MS = 200;

  function sshLeaveInteractive(session, entry, message) {
    entry.stopped = true;
    if (session.remotePty === entry) { session.remotePty = null; }
    if (session.sshBridge) { delete session.sshBridge[entry.remoteUser + '@' + entry.remoteHost]; }
    session.term.write('\r\n\x1b[32m[' + message + ']\x1b[0m\r\n');
    writePrompt(session);
  }

  // Shared by the ssh interactive session AND scp's own live-attached
  // transfer (entry.bridgeExtra picks which tmux session -- ssh or scp --
  // this polls/writes to). Two optional per-entry hooks let scp reuse this
  // exact same poll/mirror/forward loop instead of duplicating it:
  //   - entry.doneMarker: a literal string to look for in the captured
  //     content (scp's own runner script echoes "___AICHAT_SCP_DONE_N___"
  //     right before its tmux session tears itself down) -- once seen,
  //     entry.onDone(exitCode, null) fires instead of continuing to poll.
  //   - entry.failOnPassword: if true, a bare password prompt is treated
  //     as a hard failure (entry.onDone(null, err)) instead of something
  //     a human could answer -- used for the unattended/AI-driven scp
  //     path, which has nobody to type a password.
  //   - entry.onDone, when set, is ALSO what fires (with (null, null)) if
  //     the bridge/tmux session disappears, instead of ssh's own default
  //     "Connection to host closed." messaging.
  function sshPollRemoteScreen(session, entry) {
    if (entry.stopped || session.remotePty !== entry) { return; }
    sshBridgeCall('capture', entry.remoteUser, entry.remoteHost, entry.bridgeExtra).then(function (res) {
      if (entry.stopped || session.remotePty !== entry) { return; }
      var content = res.content || '';
      if (content !== entry.lastContent) {
        // capture-pane -S -3000 returns up to 3000 lines of SCROLLBACK
        // ahead of the pane's own current screen -- the tmux window itself
        // is a fixed 50 rows (aichat_ssh's own resize-window), which is
        // usually taller than this xterm's own visible rows. Writing the
        // WHOLE thing with \r\n would let xterm's own natural line-wrap
        // scrolling push the real (tail) content up and off-screen the
        // moment total lines > this terminal's own row count -- exactly
        // the "nothing shown, just a blank screen + cursor" bug this
        // replaces. Instead: take only the LAST N lines (N = this
        // terminal's own row count -- that slice IS the pane's real
        // current visible screen), and redraw ONLY the rows that actually
        // changed via absolute cursor positioning (never relative
        // newlines), so nothing can ever scroll based on this write.
        var rows = (session.term && session.term.rows) || 24;
        var newLines = content.split('\n').slice(-rows);
        var oldLines = entry.lastLines || [];
        var out = '';
        for (var i = 0; i < newLines.length; i++) {
          if (newLines[i] !== oldLines[i]) {
            out += '\x1b[' + (i + 1) + ';1H\x1b[2K' + newLines[i];
          }
        }
        if (out) { session.term.write(out); }
        entry.lastLines = newLines;
        entry.lastContent = content;
      }
      if (entry.failOnPassword && sshDetectPasswordPrompt(sshStripAnsi(content))) {
        entry.stopped = true;
        if (session.remotePty === entry) { session.remotePty = null; }
        entry.onDone(null, new Error('the target (or jump host) asked for a password -- not supported for an unattended/AI-driven transfer; run this interactively instead'));
        return;
      }
      if (entry.doneMarker) {
        var idx = content.indexOf(entry.doneMarker);
        if (idx !== -1) {
          var exitMatch = content.slice(idx + entry.doneMarker.length).match(/^(\d+)/);
          entry.stopped = true;
          if (session.remotePty === entry) { session.remotePty = null; }
          entry.onDone(exitMatch ? parseInt(exitMatch[1], 10) : null, null);
          return;
        }
      }
      setTimeout(function () { sshPollRemoteScreen(session, entry); }, SSH_INTERACTIVE_POLL_MS);
    }, function () {
      // Bridge/tmux session is gone -- the remote shell exited (or the
      // connection otherwise died).
      if (entry.stopped || session.remotePty !== entry) { return; }
      if (entry.onDone) {
        entry.stopped = true;
        if (session.remotePty === entry) { session.remotePty = null; }
        entry.onDone(null, null); // caller (scp_finish) determines what this actually means
        return;
      }
      // Same message real ssh itself prints when the far end hangs up.
      sshLeaveInteractive(session, entry, 'Connection to ' + entry.remoteHost + ' closed.');
    });
  }

  function sshEnterInteractive(session, remoteUser, remoteHost) {
    var key = remoteUser + '@' + remoteHost;
    var existing = session.sshBridge && session.sshBridge[key];
    var openPromise = (existing && existing.ready) ? Promise.resolve() : (function () {
      session.term.write('\x1b[90mconnecting to ' + remoteUser + '@' + remoteHost + ' ...\x1b[0m\r\n');
      // Size the remote tmux pane to match THIS terminal exactly -- see
      // sshPollRemoteScreen's own comment for why a mismatched pane size
      // breaks rendering (not just cosmetics).
      var dims = { cols: (session.term && session.term.cols) || 220, rows: (session.term && session.term.rows) || 50 };
      return sshBridgeCall('open', remoteUser, remoteHost, dims).then(function () {
        return sshWaitForConnectResult(remoteUser, remoteHost, SSH_OPEN_TIMEOUT_MS, false);
      });
    })();
    return openPromise.then(function () {
      var entry = { remoteUser: remoteUser, remoteHost: remoteHost, atLineStart: true, pendingTilde: false, lastContent: null, stopped: false };
      session.remotePty = entry;
      session.term.write('\x1b[32m[connected -- type "~." at the start of a line to disconnect]\x1b[0m\r\n');
      sshPollRemoteScreen(session, entry);
      return { interactive: true };
    }, function (err) {
      return { stdout: '', stderr: 'ssh: ' + String((err && err.message) || err) + '\n', exit_code: 255 };
    });
  }

  // Called from handleTerminalInput for every raw keystroke/paste chunk
  // while session.remotePty is set.
  function forwardToRemotePty(session, data) {
    var entry = session.remotePty;
    if (!entry) { return; }
    var out = '';
    for (var i = 0; i < data.length; i++) {
      var ch = data[i];
      if (entry.pendingTilde) {
        entry.pendingTilde = false;
        if (ch === '.') {
          if (out) { sshBridgeCall('send_text', entry.remoteUser, entry.remoteHost, Object.assign({ text: out }, entry.bridgeExtra)).catch(function () {}); }
          sshBridgeCall('close', entry.remoteUser, entry.remoteHost, entry.bridgeExtra).catch(function () {});
          if (entry.onDone) {
            // scp's own promise (awaiting entry.onDone) would otherwise
            // hang forever -- a manual disconnect mid-transfer is a real,
            // legitimate way for this to end, not just ssh's own "type
            // ~. to leave a shell" convention.
            entry.stopped = true;
            if (session.remotePty === entry) { session.remotePty = null; }
            entry.onDone(null, new Error('transfer aborted by user (~.)'));
          } else {
            sshLeaveInteractive(session, entry, 'Connection to ' + entry.remoteHost + ' closed.');
          }
          return;
        }
        if (ch !== '~') { out += '~'; }
        out += ch;
        entry.atLineStart = false;
        continue;
      }
      if (entry.atLineStart && ch === '~') {
        entry.pendingTilde = true;
        continue;
      }
      out += ch;
      entry.atLineStart = (ch === '\r' || ch === '\n');
    }
    if (out) { sshBridgeCall('send_text', entry.remoteUser, entry.remoteHost, Object.assign({ text: out }, entry.bridgeExtra)).catch(function () {}); }
  }

  // ssh <user>@<host>                -- interactive live session (keyboard only).
  // ssh <user>@<host> <command...>   -- runs one remote command, one-shot.
  // ssh -K <user>@<host>             -- closes an already-open session.
  function runSsh(session, argsText, allowInteractive) {
    var trimmed = String(argsText || '').trim();
    var closeMatch = /^-K\s+([^\s@]+)@([^\s@]+)\s*$/.exec(trimmed);
    if (closeMatch) {
      var closeKey = closeMatch[1] + '@' + closeMatch[2];
      return sshBridgeCall('close', closeMatch[1], closeMatch[2]).then(function () {
        if (session.sshBridge) { delete session.sshBridge[closeKey]; }
        return { stdout: 'ssh: closed session for ' + closeKey + '\n', stderr: '', exit_code: 0 };
      }, function (err) {
        return { stdout: '', stderr: 'ssh: ' + String((err && err.message) || err) + '\n', exit_code: 1 };
      });
    }
    var parsed = parseSshArgs(trimmed);
    if (!parsed) {
      return Promise.resolve({ stdout: '', exit_code: 2, stderr: 'usage: ssh <user>@<host> [command]\n' });
    }
    if (!parsed.command) {
      if (!allowInteractive) {
        return Promise.resolve({
          stdout: '', exit_code: 2,
          stderr: 'usage: ssh <user>@<host> <command>   (a bare "ssh user@host" with no command starts an interactive session -- only available typed directly into the terminal, not from an AI/script call)\n'
        });
      }
      return sshEnterInteractive(session, parsed.remoteUser, parsed.remoteHost);
    }
    return sshRunCommand(session, parsed.remoteUser, parsed.remoteHost, parsed.command);
  }

  // ============================================================
  // scp -- file transfer to/from another internal server, via the SAME
  // automation jump-host pool and the SAME live-attach mechanism as the
  // interactive ssh command (aichat_scp runs inside tmux too, so a real
  // password prompt can appear and be answered exactly like a real
  // terminal -- a one-shot/non-pty scp has no way to do that at all).
  // Real scp syntax: exactly one of the two arguments is a
  // <user>@<host>:<path> remote endpoint, the other is a plain path in
  // THIS sandbox's own virtual filesystem. No remote-to-remote, no
  // directories (-r) in this v1 -- one file at a time, matching curl/
  // wget's own one-thing-at-a-time scope. When driven by the AI/script
  // engine (allowInteractive=false) a password prompt is treated as a
  // hard failure instead -- same reasoning as the one-shot ssh command:
  // nobody is watching to type it.
  // ============================================================
  function parseScpEndpoint(token) {
    var m = /^([^\s@:]+)@([^\s@:]+):(.+)$/.exec(token);
    if (!m) { return null; }
    return { remoteUser: m[1], remoteHost: m[2], remotePath: m[3] };
  }

  function bytesToBase64(bytes) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var dataUrl = String(reader.result || '');
        var idx = dataUrl.indexOf(',');
        resolve(idx !== -1 ? dataUrl.slice(idx + 1) : '');
      };
      reader.onerror = function () { reject(reader.error || new Error('failed to encode file')); };
      reader.readAsDataURL(new Blob([bytes]));
    });
  }

  // Polls the scp bridge session's OWN capture with no screen mirroring
  // and no session.remotePty involvement at all -- used only for the
  // unattended/AI-driven path, so a background transfer can never steal
  // keystrokes a human is typing into their own, separate local prompt.
  function scpWaitDoneHeadless(remoteUser, remoteHost, timeoutMs) {
    var deadline = Date.now() + timeoutMs;
    function attempt() {
      return sshBridgeCall('capture', remoteUser, remoteHost, { kind: 'scp' }).then(function (res) {
        var content = res.content || '';
        if (sshDetectPasswordPrompt(sshStripAnsi(content))) {
          throw new Error('the target (or jump host) asked for a password -- not supported for an unattended/AI-driven transfer; run this interactively instead');
        }
        var idx = content.indexOf('___AICHAT_SCP_DONE_');
        if (idx !== -1) {
          var m = content.slice(idx + '___AICHAT_SCP_DONE_'.length).match(/^(\d+)/);
          return { exitCode: m ? parseInt(m[1], 10) : null };
        }
        if (Date.now() > deadline) { throw new Error('timed out waiting for the transfer to finish'); }
        return sshSleep(SSH_POLL_INTERVAL_MS).then(attempt);
      });
    }
    return attempt();
  }

  function scpTransfer(session, direction, remoteUser, remoteHost, remotePath, openExtra, allowInteractive) {
    if (allowInteractive && session.remotePty) {
      return Promise.reject(new Error('already attached to a live remote session in this terminal -- disconnect (~.) first'));
    }
    var dims = { cols: (session.term && session.term.cols) || 220, rows: (session.term && session.term.rows) || 50 };
    var openParams = Object.assign({ kind: 'scp', direction: direction, remote_path: remotePath }, dims, openExtra || {});
    return sshBridgeCall('open', remoteUser, remoteHost, openParams).then(function (openRes) {
      if (openRes.success === false) { throw new Error(openRes.error || 'failed to start transfer'); }
      var localTmp = openRes.local_tmp;
      var waitPromise = allowInteractive
        ? new Promise(function (resolve, reject) {
          var entry = {
            remoteUser: remoteUser, remoteHost: remoteHost, atLineStart: true, pendingTilde: false, lastContent: null, stopped: false,
            bridgeExtra: { kind: 'scp' }, doneMarker: '___AICHAT_SCP_DONE_', failOnPassword: false,
            onDone: function (exitCode, err) { if (err) { reject(err); } else { resolve({ exitCode: exitCode }); } }
          };
          session.remotePty = entry;
          session.term.write('\x1b[90mtransferring (type your password here if the target asks for one) ...\x1b[0m\r\n');
          sshPollRemoteScreen(session, entry);
        })
        : scpWaitDoneHeadless(remoteUser, remoteHost, SSH_COMMAND_TIMEOUT_MS);
      return waitPromise.then(function (result) {
        return sshBridgeCall('scp_finish', remoteUser, remoteHost, { kind: 'scp', direction: direction, local_tmp: localTmp }).then(function (finishRes) {
          if (finishRes.success === false) { throw new Error(finishRes.error || 'transfer failed'); }
          if (result.exitCode != null && result.exitCode !== 0) { throw new Error('scp exited with code ' + result.exitCode); }
          // A download's own success already gets verified independently
          // (scp_finish's own is_file() check -- no file means it failed,
          // regardless of whether we ever saw an exit code). An upload has
          // no equivalent local proof, so if the session vanished WITHOUT
          // us ever actually seeing its real exit code, treat that as a
          // failure rather than silently assuming success -- exactly the
          // scenario the aichat_scp `sleep 2` is there to make rare, not
          // to make impossible.
          if (direction === 'upload' && result.exitCode == null) {
            throw new Error('lost the connection before the transfer reported a result -- try again');
          }
          return finishRes;
        });
      }, function (err) {
        // Clean up the temp file / any lingering session even on failure
        // (e.g. a rejected password prompt) before re-raising.
        return sshBridgeCall('scp_finish', remoteUser, remoteHost, { kind: 'scp', direction: direction, local_tmp: localTmp }).catch(function () {}).then(function () { throw err; });
      });
    });
  }

  function runScp(session, argsText, allowInteractive) {
    var tokens = String(argsText || '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length !== 2) {
      return Promise.resolve({
        stdout: '', exit_code: 2,
        stderr: 'usage: scp <local-file> <user>@<host>:<remote-path>   OR   scp <user>@<host>:<remote-path> <local-file>\n'
      });
    }
    var srcRemote = parseScpEndpoint(tokens[0]);
    var dstRemote = parseScpEndpoint(tokens[1]);
    if (srcRemote && dstRemote) {
      return Promise.resolve({ stdout: '', stderr: 'scp: remote-to-remote transfer is not supported here -- one side must be a local sandbox file\n', exit_code: 2 });
    }
    if (!srcRemote && !dstRemote) {
      return Promise.resolve({ stdout: '', stderr: 'scp: neither argument looks like <user>@<host>:<path> -- nothing to transfer over the bridge\n', exit_code: 2 });
    }
    if (dstRemote) {
      var localSrc = tokens[0];
      // Real scp preserves the SOURCE's own basename when the destination
      // is a bare directory (trailing '/') -- but our actual scp source
      // on the wire is a staging temp file (aichat_scp_up_<hash>), not
      // localSrc itself, so scp would otherwise name the remote file
      // after the STAGING file instead of the real one. Resolve the
      // final remote filename here, client-side, before it ever reaches
      // the bridge.
      var localBasename = localSrc.split('/').pop() || 'file';
      var remotePath = dstRemote.remotePath.charAt(dstRemote.remotePath.length - 1) === '/'
        ? dstRemote.remotePath + localBasename : dstRemote.remotePath;
      return getSessionFsStore(session).then(function (fsStore) {
        var abs = resolvePath(session.cwd, localSrc);
        var bytes;
        try { bytes = sandboxFileBytes(fsStore, abs); } catch (e) {
          throw new Error("no such local file '" + localSrc + "'");
        }
        return bytesToBase64(bytes);
      }).then(function (b64) {
        return scpTransfer(session, 'upload', dstRemote.remoteUser, dstRemote.remoteHost, remotePath, { content_base64: b64 }, allowInteractive);
      }).then(function () {
        return { stdout: "uploaded '" + localSrc + "' to " + dstRemote.remoteUser + '@' + dstRemote.remoteHost + ':' + remotePath + '\n', stderr: '', exit_code: 0 };
      }, function (err) {
        return { stdout: '', stderr: 'scp: ' + String((err && err.message) || err) + '\n', exit_code: 1 };
      });
    }
    // Same directory-destination convention in reverse: a bare directory
    // as the LOCAL side keeps the remote file's own basename.
    var remoteBasename = srcRemote.remotePath.split('/').pop() || 'file';
    return scpTransfer(session, 'download', srcRemote.remoteUser, srcRemote.remoteHost, srcRemote.remotePath, {}, allowInteractive).then(function (finishRes) {
      var bytes = base64ToBytes(finishRes.content_base64);
      return getSessionFsStore(session).then(function (fsStore) {
        // Real scp decides "directory vs literal file path" by actually
        // checking whether the destination exists and is a directory --
        // not by pattern-matching a trailing '/'. That check alone missed
        // the extremely common case of a bare '.' (this directory), which
        // resolves to the cwd itself: writing a FILE there directly (the
        // old behaviour) collided with the cwd's own directory entry and
        // failed with EEXIST.
        var destAbs = resolvePath(session.cwd, tokens[1]);
        var finalAbs = isDirFs(fsStore, destAbs) ? resolvePath(destAbs, remoteBasename) : destAbs;
        writeBytesToFs(fsStore, finalAbs, bytes);
        return persistSnapshot(session).then(function () { return finalAbs; });
      }).then(function (finalAbs) {
        return { stdout: 'downloaded ' + srcRemote.remoteUser + '@' + srcRemote.remoteHost + ':' + srcRemote.remotePath + " -> '" + finalAbs + "' (" + bytes.length + ' bytes)\n', stderr: '', exit_code: 0 };
      });
    }, function (err) {
      return { stdout: '', stderr: 'scp: ' + String((err && err.message) || err) + '\n', exit_code: 1 };
    });
  }

  // Virtual, JS-intercepted commands that genuinely CANNOT be a wasi-sh
  // host builtin (they need a real async round trip -- unlike python,
  // which became a real synchronous host builtin above specifically
  // because it could).
  var TERMINAL_BUILD_COMMANDS = ['make', 'gmake', 'ninja', 'cmake', 'ctest', 'ar', 'ranlib', 'gcc', 'g++', 'bison', 'yacc', 'flex', 'lex', 'dtc', 'java', 'javac', 'jar', 'javap', 'java8', 'java11', 'java14', 'java17', 'javac8', 'javac11', 'javac14', 'javac17', 'csc', 'mono', 'dotnet'];
  var VIRTUAL_ASYNC_COMMANDS = ['assets', 'ask-ai-chat', 'curl', 'wget', 'httping', 'sleep', 'ssh', 'scp', 'gui', 'zenity', 'node', 'python', 'python3', 'lli', 'clang', 'clang++', 'cc', 'c++'].concat(TERMINAL_BUILD_COMMANDS);
  // Virtual commands whose stdout can feed a pipeline tail (`zenity --entry | tr a-z A-Z`), via terminalSplitVirtualPipeline.
  var VIRTUAL_PIPE_OUT_COMMANDS = ['ask-ai-chat', 'gui', 'zenity', 'python', 'python3'];
  // Virtual commands that read stdin when a real command feeds them (`printf 'a\n' | zenity --progress`): the head runs first, its output is the stdin.
  var VIRTUAL_STDIN_COMMANDS = ['zenity', 'python', 'python3'];

  // ============================================================
  // §18 Real shell control-flow parser + async executor.
  //
  // Ported from the reference implementation's own real bug history
  // (DESIGN.run-terminal.md sections 19.6-19.11, imported into this repo
  // at desktop-app/DESIGN.run-terminal.md):
  // a naive top-level ';'-splitter (this file's own earlier
  // splitShellLineOnSemicolons/runCompoundTerminalLine, now replaced)
  // breaks as soon as a for/while/until/if body uses ';' as GRAMMAR
  // rather than a separator (`for i in 1 2 3; do sleep 1; done` splits
  // "sleep 1" clean out of its own loop body, leaving two syntax-error
  // fragments behind) -- and even fixing that split-boundary problem
  // isn't enough, because a virtual command sitting inside a loop body
  // or a script file's own text is never "the first word of the
  // physical line", so pre-interception (the cmdName-based dispatch in
  // runTerminalCommand/runForAISingleLine below) never sees it at all,
  // and busybox itself has no applet named e.g. "sleep". The reference's
  // own first attempt at a fix -- registering these as
  // SANDBOX_COMMAND_REGISTRY host builtins with a synchronous busy-wait
  // body -- was verified, live, to FREEZE THE ENTIRE BROWSER TAB (not
  // just the terminal widget) for the command's whole duration, because
  // wasi-sh's host-builtin handler API is documented to refuse an async
  // handler outright (busybox itself is a single WASM stack frame with
  // nothing to suspend into). The only real fix: parse for/while/until/if
  // into a real (if deliberately scoped-down) AST and walk it with an
  // async executor that AWAITS each virtual command's own existing async
  // JS implementation directly -- never touching wasi-sh's synchronous
  // path for these -- while still batching consecutive ORDINARY commands
  // into one real runtime.run() call, preserving shared WASM-instance
  // state (export, $?) within a batch exactly like the old splitter did.
  //
  // Deliberately NOT supported (falls back to a single Opaque span sent
  // verbatim to the real WASM shell, matching this file's own
  // pre-existing behavior for anything unrecognized -- zero regression
  // for syntax neither the old nor the new mechanism understood):
  // multi-stage pipelines (`cmd1 | cmd2`), subshells `(...)`, `case`,
  // shell function definitions, background jobs (`cmd &`), and command
  // substitution containing a virtual command (`$(sleep 1)`). A
  // virtual command appearing on either side of a `|` keeps this file's
  // pre-existing, disclosed limitation ("cannot appear mid-pipe") -- not
  // a new regression, the old splitter had the identical limitation.
  // ============================================================

  var SHELL_OPEN_KEYWORDS = { 'for': true, 'while': true, 'until': true, 'if': true };
  var SHELL_MID_KEYWORDS = { 'do': true, 'then': true, 'else': true, 'elif': true, 'in': true };
  var SHELL_LOOP_MAX_ITERATIONS = 1000; // a real async loop never freezes the tab the way busy-wait would have, but an unbounded while/until could still hang a terminal_run tool call forever without some cap

  // Low-level, single-pass, quote/backtick/paren-aware scanner shared by
  // both statement-splitting (across a whole script/line) and
  // header/body-divider finding (within one already-isolated for/while/
  // until/if span) -- keeping the tricky character-level tracking in
  // exactly one place rather than two drifting copies. Reports every
  // top-level word and every top-level separator via onEvent as it scans
  // left to right; a "closer" keyword (done/fi) inside an unclosed
  // for/while/until/if is recognized regardless of nesting depth (each
  // close pops exactly one level -- a simplified depth count, not full
  // keyword-pairing validation, matching the reference's own explicitly
  // accepted scope for this: "good enough for well-formed shell text").
  // Keyword recognition only ever happens for a word in "command start"
  // position (right after start-of-text/a separator/a mid-keyword) --
  // this is the direct fix for the reference's own documented bug where
  // a naive version misread `echo done`'s "done" as a real closer.
  function terminalScanShellTopLevel(text, onEvent) {
    var n = text.length;
    var i = 0;
    var quote = null;
    var backtick = false;
    var parenDepth = 0;
    var braceDepth = 0;
    var ctrlDepth = 0;
    var commandStart = true;
    var wordStart = -1;

    function isCloser(word) { return word === 'done' || word === 'fi'; }

    function completeWord(endIdx) {
      if (wordStart === -1) { return; }
      var word = text.slice(wordStart, endIdx);
      var startIdx = wordStart;
      wordStart = -1;
      var wasCommandStart = commandStart;
      if (commandStart) {
        if (SHELL_OPEN_KEYWORDS.hasOwnProperty(word)) {
          ctrlDepth++;
          commandStart = true;
        } else if (SHELL_MID_KEYWORDS.hasOwnProperty(word)) {
          commandStart = true;
        } else if (ctrlDepth > 0 && isCloser(word)) {
          ctrlDepth--;
          commandStart = true;
        } else {
          commandStart = false; // first word of a SimpleCommand -- every later word in THIS statement is plain argv, never re-checked as a keyword
        }
      }
      // wasCommandStart is a 6th, additive arg -- existing callers that
      // only declare 5 params (kind, value, idx, idxEnd, ctrlDepthAfter)
      // are unaffected; new callers (the `date` alias rewrite below) use
      // it to know whether this word is genuinely IN COMMAND-NAME
      // position, not just textually equal to "date" (e.g. `echo date`
      // must never be rewritten -- same "echo done" class of bug this
      // scanner already had to fix once for control keywords).
      onEvent('word', word, startIdx, endIdx, ctrlDepth, wasCommandStart);
    }

    while (i < n) {
      var ch = text.charAt(i);
      if (quote) {
        if (wordStart === -1) { wordStart = i; }
        if (ch === quote && text.charAt(i - 1) !== '\\') { quote = null; }
        i++; continue;
      }
      if (backtick) {
        if (wordStart === -1) { wordStart = i; }
        if (ch === '`' && text.charAt(i - 1) !== '\\') { backtick = false; }
        i++; continue;
      }
      if (parenDepth > 0) {
        if (wordStart === -1) { wordStart = i; }
        if (ch === '(') { parenDepth++; } else if (ch === ')') { parenDepth--; }
        i++; continue;
      }
      // Brace blocks (`name() { ...; }` -- real POSIX function definitions
      // busybox ash DOES support, or a bare `{ ...; }` group) are tracked
      // the exact same "opaque until its own matching close" way parens
      // are just above -- a real, reported bug otherwise: with no brace
      // tracking at all, a multi-line function body's own internal `;`/
      // newlines looked like ordinary TOP-LEVEL statement separators to
      // this scanner, shredding one function definition into several
      // independent fragments (the closing `}` on its own line became its
      // own bogus "statement", and a virtual command like `sleep` sitting
      // inside the body got dispatched with the wrong/empty argument
      // context since it was never really "inside" anything as far as this
      // scanner could tell). `${VAR}` parameter expansion is unaffected --
      // it already worked (and keeps working) because it never contains a
      // real separator character inside it, so entering "opaque brace
      // mode" for its own `{`/`}` and exiting again a few characters later
      // is a no-op either way.
      if (braceDepth > 0) {
        if (wordStart === -1) { wordStart = i; }
        if (ch === '{') { braceDepth++; } else if (ch === '}') { braceDepth--; }
        i++; continue;
      }
      if (ch === "'" || ch === '"') { if (wordStart === -1) { wordStart = i; } quote = ch; i++; continue; }
      if (ch === '`') { if (wordStart === -1) { wordStart = i; } backtick = true; i++; continue; }
      if (ch === '(') { if (wordStart === -1) { wordStart = i; } parenDepth = 1; i++; continue; }
      if (ch === '{') { if (wordStart === -1) { wordStart = i; } braceDepth = 1; i++; continue; }
      if (ch === '\\' && i + 1 < n) { if (wordStart === -1) { wordStart = i; } i += 2; continue; }
      if (ch === '#' && commandStart) {
        // A comment consumes its own text ENTIRELY (never becomes part of
        // any statement's reconstructed text -- a real, reported bug
        // otherwise: a shebang line like `#!/bin/bash` was being silently
        // folded into the NEXT statement boundary's raw text, verbatim
        // "#!/bin/bash" included, which this engine's own SimpleCommand
        // dispatch then misread as a real command name containing '/' and
        // tried to execute as a script file ("no such file"). Reported via
        // its own 'comment' event so terminalSplitShellStatements can
        // excise exactly this range from whatever statement text it ends
        // up bordering, rather than just being skipped from THIS scanner's
        // own word/keyword bookkeeping (which was never the actual bug --
        // the raw text reconstruction downstream was).
        var commentStart = i;
        while (i < n && text.charAt(i) !== '\n') { i++; }
        onEvent('comment', null, commentStart, i, ctrlDepth, false);
        continue;
      }
      if (ch === ';') {
        completeWord(i);
        if (ctrlDepth === 0) { onEvent('sep', ';', i, i + 1); }
        commandStart = true;
        i++; continue;
      }
      if (ch === '\n') {
        completeWord(i);
        if (ctrlDepth === 0) { onEvent('sep', '\n', i, i + 1); }
        commandStart = true;
        i++; continue;
      }
      if (ch === '&' && text.charAt(i + 1) === '&') {
        completeWord(i);
        if (ctrlDepth === 0) { onEvent('sep', '&&', i, i + 2); }
        commandStart = true;
        i += 2; continue;
      }
      if (ch === '|' && text.charAt(i + 1) === '|') {
        completeWord(i);
        if (ctrlDepth === 0) { onEvent('sep', '||', i, i + 2); }
        commandStart = true;
        i += 2; continue;
      }
      if (/\s/.test(ch)) { completeWord(i); i++; continue; }
      if (wordStart === -1) { wordStart = i; }
      i++;
    }
    completeWord(n);
  }

  // Splits `text` into an ordered array of {text, sep} top-level
  // statements -- sep is the separator that ended this statement (';',
  // '\n', '&&', '||', or null for the last one). Deliberately does NOT
  // split on a bare single '|' or '&' -- pipelines/backgrounding stay
  // exactly as unsplit/unsupported as they always were (see this
  // section's own header comment), avoiding any regression for a plain
  // `cmd1 | cmd2` that worked fine before this port (sent verbatim to
  // real busybox, which parses pipes correctly on its own).
  // Reconstructs one statement's real text from `text.slice(start, end)`,
  // minus any '#comment' ranges the scanner reported falling inside that
  // span (a comment can share a statement's span with real content when
  // it sits inside an unclosed for/while/until/if/brace body -- e.g. a
  // commented-out line in the middle of a loop). Plain slice+trim alone
  // would otherwise leave the literal "#..." text embedded in the
  // reconstructed statement, which is exactly the shebang-line bug this
  // exists to fix (see terminalScanShellTopLevel's own 'comment' event
  // comment for the full failure mode).
  function terminalExtractStatementText(text, start, end, commentRanges) {
    if (!commentRanges.length) { return text.slice(start, end); }
    var out = '';
    var cursor = start;
    commentRanges.forEach(function (r) {
      out += text.slice(cursor, r[0]);
      cursor = r[1];
    });
    out += text.slice(cursor, end);
    return out;
  }

  function terminalSplitShellStatements(text) {
    var statements = [];
    var curStart = 0;
    var commentRanges = [];
    terminalScanShellTopLevel(text, function (kind, value, idx, idxEnd) {
      if (kind === 'comment') { commentRanges.push([idx, idxEnd]); return; }
      if (kind !== 'sep') { return; }
      var trimmed = terminalExtractStatementText(text, curStart, idx, commentRanges).trim();
      if (trimmed) { statements.push({ text: trimmed, sep: value }); }
      curStart = idxEnd;
      commentRanges = [];
    });
    var tail = terminalExtractStatementText(text, curStart, text.length, commentRanges).trim();
    if (tail) { statements.push({ text: tail, sep: null }); }
    return statements;
  }

  // Given a source span already known (via terminalSplitShellStatements)
  // to be exactly one for/while/until/if ... done/fi statement, finds the
  // divider between its header and its body -- the FIRST do/then seen
  // while only this statement's own opener is on the (implicit) depth
  // stack, i.e. ctrlDepth===1, so a nested for/while/if's own do/then
  // doesn't get mistaken for this statement's own divider.
  function terminalSplitShellControlStatement(stmtText) {
    var openMatch = /^(for|while|until|if)\b/.exec(stmtText);
    if (!openMatch) { return null; }
    var keyword = openMatch[1];
    var headerStart = openMatch[0].length;
    var doThenStart = -1, doThenEnd = -1, closerStart = -1;
    terminalScanShellTopLevel(stmtText, function (kind, value, idx, idxEnd, ctrlDepthAfter) {
      if (kind !== 'word') { return; }
      if (doThenStart === -1 && ctrlDepthAfter === 1 && (value === 'do' || value === 'then')) {
        doThenStart = idx; doThenEnd = idxEnd;
      }
      if (closerStart === -1 && ctrlDepthAfter === 0 && (value === 'done' || value === 'fi')) {
        closerStart = idx;
      }
    });
    if (doThenStart === -1 || closerStart === -1) { return null; } // malformed / outside our supported subset -- caller falls back to Opaque
    return { keyword: keyword, header: stmtText.slice(headerStart, doThenStart).trim(), body: stmtText.slice(doThenEnd, closerStart).trim() };
  }

  // `if COND; then A; elif COND2; then B; else C; fi` -> an ordered array
  // of {cond, body} branches (cond===null for the trailing else, which
  // has no condition of its own -- always runs if reached).
  function terminalParseIfStatement(stmtText) {
    var markers = [];
    terminalScanShellTopLevel(stmtText, function (kind, value, idx, idxEnd, ctrlDepthAfter) {
      if (kind !== 'word') { return; }
      if (ctrlDepthAfter === 1 && (value === 'then' || value === 'elif' || value === 'else')) { markers.push({ type: value, idx: idx, idxEnd: idxEnd }); }
      if (ctrlDepthAfter === 0 && value === 'fi') { markers.push({ type: 'fi', idx: idx, idxEnd: idxEnd }); }
    });
    var branches = [];
    var condStart = 2; // length of 'if'
    var i = 0;
    while (i < markers.length) {
      var m = markers[i];
      if (m.type === 'then') {
        var cond = stmtText.slice(condStart, m.idx).trim();
        var bodyStart = m.idxEnd;
        var next = markers[i + 1];
        var bodyEnd = next ? next.idx : stmtText.length;
        branches.push({ cond: cond, body: stmtText.slice(bodyStart, bodyEnd).trim() });
        i++;
        if (next && next.type === 'elif') { condStart = next.idxEnd; i++; }
        continue;
      }
      if (m.type === 'else') {
        var elseBodyStart = m.idxEnd;
        var elseNext = markers[i + 1];
        var elseBodyEnd = elseNext ? elseNext.idx : stmtText.length;
        branches.push({ cond: null, body: stmtText.slice(elseBodyStart, elseBodyEnd).trim() });
        i++;
        continue;
      }
      i++;
    }
    return branches;
  }

  // Minimal $VAR/${VAR} expansion for a virtual command's own argument
  // text (e.g. a for-loop's own iteration variable) -- deliberately NOT
  // full shell expansion (no command substitution, no arithmetic, no
  // globbing): matches this whole port's disclosed scope limit, same as
  // the reference's own equally-scoped _terminalExpandWord.
  function terminalExpandSimpleVars(text, env) {
    return String(text || '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, a, b) {
      var name = a || b;
      return Object.prototype.hasOwnProperty.call(env, name) ? String(env[name]) : '';
    });
  }

  // Runs an array of already-isolated statement source texts as ONE real
  // WASM call (joined back with '; ') -- always writes live to the
  // terminal AND accumulates into `capture`, so both the interactive path
  // (which only cares about the terminal) and the AI tool-call path
  // (which needs the structured result) share this one implementation.
  // busybox's ls has no --color (it prints "ls: unrecognized option: -"): on the statement path the colour option is dropped, the
  // listing is still correct; the plain `ls` typed alone is coloured by terminalLs.
  function terminalStripLsColor(text) {
    return String(text).replace(/(^|[;&|(]\s*)ls((?:\s+[^;&|()]*)?)/g, function (m, pre, rest) {
      return pre + 'ls' + rest.replace(/\s+--color(?:=\S+)?(?=\s|$)/g, '');
    });
  }
  function terminalRunShellBatch(session, texts, env, capture, silent) {
    texts = texts.map(terminalStripLsColor);
    var joined = texts.join('; ');
    var runtimeRef, fsStoreRef;
    return ensureBashWasmLoaded().then(function (runtime) {
      runtimeRef = runtime;
      return ensureTerminalFsStore(session, runtime);
    }).then(function (fsStore) {
      fsStoreRef = fsStore;
      return hydrateReferencedFapMounts(session, fsStore, joined);
    }).then(function () {
      // Every batch starts a fresh busybox instance with $? = 0. A virtual command (sleep, zenity, gui, ask-ai-chat...) never runs in
      // busybox, so the status it left is only in capture.exitCode: restore it with the host builtin `_fa_rc N` (this build cannot set $?
      // to another code from the shell: `return N` and `(exit N)` both give 0 / "can't fork"; a host builtin returns its code as is).
      var lastStatus = capture && capture.exitCode ? '_fa_rc ' + (Number(capture.exitCode) & 255) + '; ' : '';
      var script = terminalRewriteDateCommandName('cd ' + shQuote(session.cwd) + ' 2>/dev/null; ' + lastStatus + joined);
      return buildTerminalSandboxBuiltins(script, { session: session, fsStore: fsStoreRef }).then(function (builtins) {
        // session.shellVars (see terminalParseSimpleVarAssignment) is
        // injected here as a REAL environment variable for THIS batch's
        // own fresh WASM instance -- session.shellVars alone only ever
        // helped a VIRTUAL command's own argument expansion
        // (terminalExpandSimpleVars, in terminalExecVirtualCommand); a
        // PLAIN busybox command (e.g. `echo $GREETING`) has no idea about
        // it at all unless it's ALSO a real env var busybox's own `ash`
        // inherits at process start -- a real, confirmed gap found
        // testing a function body split across multiple batches by a
        // virtual command in the middle (an `export`ed variable set in an
        // earlier batch, read by a plain command in a later one, printed
        // empty without this).
        // terminalComputeBuiltinVars goes LAST -- always authoritative
        // over anything else that happened to define the same name (an
        // ordinary script has no reason to shadow SECONDS/RANDOM/... with
        // its own for-loop variable of the same name; if it somehow did,
        // the real computed value still wins here, matching real bash
        // treating these as genuinely special).
        var mergedEnv = Object.assign({}, getSandboxTzEnv(), session.shellVars, env || {}, terminalComputeBuiltinVars(session));
        return runtimeRef.run({
          command: script, fs: fsStoreRef, wasm: runtimeRef.wasmBytes.slice(0), inline: true, builtins: builtins, env: mergedEnv,
          onOutput: function (bytes, channel) {
            var text = new TextDecoder().decode(bytes);
            // `silent` is used for the for-loop's own internal `echo LIST`
            // expansion call below -- an implementation detail with no
            // real shell equivalent, never meant to appear on screen.
            var visible = terminalShellOutputChunk(session, capture, text, channel, silent);
            if (visible) { writeOutput(session, visible.replace(/\n/g, '\r\n')); }
          }
        });
      });
    }).then(function (result) {
      capture.exitCode = (result && result.exitCode) || 0;
    }, function (err) {
      var msg = String((err && err.message) || err) + '\n';
      capture.stderr += msg;
      capture.exitCode = 1;
      writeOutput(session, '\x1b[31m' + msg.replace(/\n/g, '\r\n') + '\x1b[0m');
    });
  }

  // A virtual network command (curl/wget/httping) is run by THIS engine, not
  // by busybox, so its shell plumbing has to be honoured here too: a trailing
  // `> file` / `>> file`, `2>/dev/null` / `2>&1`, and a `| rest of pipeline`
  // (e.g. `curl -s URL | tail -50`, by far the most common way to read a CI
  // console log). Quote-aware; returns {cmd, stdoutFile, append, stderrMode,
  // pipeRest} where cmd is the argument text with the plumbing removed.
  function terminalSplitVirtualPipeline(text) {
    var s = String(text || '');
    var quote = null;
    var cmd = '';
    var out = { cmd: '', stdoutFile: null, append: false, stderrMode: null, pipeRest: null };
    var i = 0;
    function readTarget() {
      while (i < s.length && /\s/.test(s.charAt(i))) { i++; }
      var start = i;
      var q = null;
      while (i < s.length) {
        var c = s.charAt(i);
        if (q) { if (c === q) { q = null; } } else if (c === "'" || c === '"') { q = c; } else if (/\s/.test(c) || c === '|') { break; }
        i++;
      }
      return shellSplitWords(s.slice(start, i))[0] || '';
    }
    while (i < s.length) {
      var ch = s.charAt(i);
      if (quote) {
        cmd += ch;
        if (ch === '\\' && quote === '"' && i + 1 < s.length) { cmd += s.charAt(i + 1); i += 2; continue; }
        if (ch === quote) { quote = null; }
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') { quote = ch; cmd += ch; i++; continue; }
      if (ch === '\\' && i + 1 < s.length) { cmd += ch + s.charAt(i + 1); i += 2; continue; }
      if (ch === '|' && s.charAt(i + 1) !== '|') { out.pipeRest = s.slice(i + 1).trim(); break; }
      var prevIsWordChar = cmd.length > 0 && !/\s$/.test(cmd);
      var m = /^(2>&1|&>\/dev\/null|2>\/dev\/null|>>|>|2>>|2>)/.exec(s.slice(i));
      if (m && (!prevIsWordChar || m[1].charAt(0) === '2' || m[1].charAt(0) === '&' || /\s$/.test(cmd))) {
        i += m[1].length;
        if (m[1] === '2>&1') { out.stderrMode = 'stdout'; } else if (m[1] === '&>/dev/null') { out.stderrMode = 'null'; out.stdoutFile = '/dev/null'; } else if (m[1] === '2>/dev/null') { out.stderrMode = 'null'; } else if (m[1] === '2>' || m[1] === '2>>') { readTarget(); out.stderrMode = 'null'; } else {
          out.stdoutFile = readTarget();
          out.append = m[1] === '>>';
        }
        continue;
      }
      cmd += ch;
      i++;
    }
    out.cmd = cmd.trim();
    return out;
  }

  var virtualPipeCounter = 0;

  // Exit code of a stream-filter tail: grep's is 1 when nothing was selected (as busybox's is), every other tail's is 0.
  function terminalStreamTailExit(pipeRest, out) {
    return /^grep\b/.test(pipeRest) && out === '' ? 1 : 0;
  }

  // The JS stream filter for a pipeline tail (`tr a-z A-Z`, `grep -i x`, `head -n 5`, `wc -l`, `cat`), or null when the tail
  // is longer than one command or has words the filter does not understand: the caller then keeps the busybox path.
  function terminalStreamFilterFor(pipeRest) {
    if (!window.AiChatStreamFilter || pipeRest.indexOf('|') !== -1) { return null; }
    return window.AiChatStreamFilter.create(shellSplitWords(pipeRest));
  }

  // Applies the plumbing terminalSplitVirtualPipeline found to one finished
  // virtual-command result. Returns a {stdout, stderr, exit_code} object for
  // the caller to print; when there is a pipeline tail it is run by real
  // busybox here (fed through a short-lived sandbox file, since there is no
  // way to hand busybox a live stdin) and its own exit code is returned.
  function terminalApplyVirtualPipeline(session, result, pl, env, capture) {
    var stdout = result.stdout || '';
    var stderr = result.stderr || '';
    if (pl.stderrMode === 'stdout') { stdout += stderr; stderr = ''; } else if (pl.stderrMode === 'null') { stderr = ''; }
    var exitCode = result.exit_code || 0;

    if (pl.stdoutFile) {
      if (pl.stdoutFile === '/dev/null') { return Promise.resolve({ stdout: '', stderr: stderr, exit_code: exitCode }); }
      return saveBytesToSandbox(session, pl.stdoutFile, new TextEncoder().encode(stdout), pl.append).then(function () {
        return { stdout: '', stderr: stderr, exit_code: exitCode };
      });
    }
    if (pl.pipeRest) {
      var streamTail = terminalStreamFilterFor(pl.pipeRest);
      if (streamTail) {
        // The tail runs in JS (ai_chat_stream_filter.js), no busybox round trip. grep's exit code is 1 when nothing was selected, as busybox's is.
        var streamOut = streamTail.push(stdout) + streamTail.end();
        var streamExit = terminalStreamTailExit(pl.pipeRest, streamOut);
        return Promise.resolve({ stdout: streamOut, stderr: stderr, exit_code: streamExit });
      }
      var tmp = '/work/.vpipe_' + Date.now().toString(36) + '_' + (virtualPipeCounter++);
      return saveBytesToSandbox(session, tmp, new TextEncoder().encode(stdout), false).then(function () {
        var pipeCapture = { stdout: '', stderr: '', exitCode: 0 };
        return terminalRunShellBatch(session, ['cat ' + shQuote(tmp) + ' | ' + pl.pipeRest], env, pipeCapture).then(function () {
          capture.stdout += pipeCapture.stdout;
          capture.stderr += pipeCapture.stderr;
          return terminalRunShellBatch(session, ['rm -f ' + shQuote(tmp)], env, { stdout: '', stderr: '', exitCode: 0 }, true).then(function () {
            return { stdout: '', stderr: stderr, exit_code: pipeCapture.exitCode };
          });
        });
      });
    }
    return Promise.resolve({ stdout: stdout, stderr: stderr, exit_code: exitCode });
  }

  // Runs one virtual command's own already-existing async JS
  // implementation directly -- this is the whole point of this section:
  // no wasi-sh host builtin, no busy-wait, a real await all the way
  // through, regardless of whether this command sits alone, inside a
  // compound line, or inside a for/while/if body.
  function terminalExecVirtualCommand(session, stmtText, firstWord, env, capture, stdinText) {
    var rest = stmtText.slice(firstWord.length).trim();
    // `env` alone only ever carries THIS call's own for-loop iteration
    // variables -- session.shellVars (see terminalParseSimpleVarAssignment)
    // is the session-durable fallback for a plain `VAR=value`/`export
    // VAR=value` assignment seen anywhere earlier, needed specifically for
    // a virtual command replayed from inside a function body (a real,
    // separate runtime.run() call by the time it gets here, so it can
    // never see whatever busybox's OWN environment had at that point --
    // env takes precedence when both define the same name, matching a
    // for-loop's own variable naturally shadowing an outer export).
    // terminalComputeBuiltinVars goes last -- see its own call site in
    // terminalRunShellBatch for why it's always authoritative.
    var mergedEnv = Object.assign({}, session.shellVars, env, terminalComputeBuiltinVars(session));
    var expanded = terminalExpandSimpleVars(rest, mergedEnv);
    // ask-ai-chat / gui / zenity may sit at the head of a pipeline: the part after the first pipe is applied to their stdout (see the end of this function)
    var outPipe = VIRTUAL_PIPE_OUT_COMMANDS.indexOf(firstWord) !== -1 ? terminalSplitVirtualPipeline(expanded) : null;
    if (outPipe) { expanded = outPipe.cmd; }
    var promise;
    var streamedPipe = false;
    if (firstWord === 'ask-ai-chat') {
      var parsedAsk = parseAskAiChatArgs(expanded);
      // `ask-ai-chat ... | tail` with a tail the stream filter runs: each piece of the answer goes through it as it is written.
      var askTail = outPipe && outPipe.pipeRest && !outPipe.stdoutFile && !parsedAsk.error && parsedAsk.format === 'text' ? terminalStreamFilterFor(outPipe.pipeRest) : null;
      if (askTail) {
        streamedPipe = true;
        var pipedOut = '';
        var revisedNote = '';
        promise = askAiChatStream(parsedAsk.text, function (piece) {
          pipedOut += askTail.push(piece);
        }, function () {
          revisedNote = 'ask-ai-chat: the answer was revised after streaming; the output above is its first version\n';
        }).then(function () {
          pipedOut += askTail.end();
          return { exit_code: terminalStreamTailExit(outPipe.pipeRest, pipedOut), stdout: pipedOut, stderr: revisedNote };
        }, function (err) {
          return { exit_code: 1, stdout: '', stderr: String((err && err.message) || err) + '\n' };
        });
      } else {
        promise = parsedAsk.error
          ? Promise.resolve({ exit_code: 2, stdout: '', stderr: parsedAsk.error + '\n' })
          : askAiChatCall(parsedAsk.text).then(function (answer) {
            var out = parsedAsk.format === 'json' ? JSON.stringify({ ok: true, prompt: parsedAsk.text, response: answer }) : answer;
            return { exit_code: 0, stdout: out + '\n', stderr: '' };
          }, function (err) {
            return { exit_code: 1, stdout: '', stderr: String((err && err.message) || err) + '\n' };
          });
      }
    } else if (firstWord === 'git' && window.AiChatTerminalGit) {
      var gitPlumbing = terminalSplitVirtualPipeline(expanded), gitWords = shellSplitWords(gitPlumbing.cmd);
      if (gitWords[0] === 'git') { gitWords.shift(); }
      promise = window.AiChatTerminalGit.run(gitWords, terminalGitHost()).then(function (r) { return terminalApplyVirtualPipeline(session, r, gitPlumbing, env, capture); });
    } else if (isYoctoCommand(firstWord)) {
      var yoctoPlumbing = terminalSplitVirtualPipeline(expanded), yoctoWords = shellSplitWords(yoctoPlumbing.cmd);
      yoctoWords.shift();
      promise = window.AiChatTerminalYocto.run(firstWord, yoctoWords, terminalGitHost()).then(function (r) { return terminalApplyVirtualPipeline(session, r, yoctoPlumbing, env, capture); });
    } else if (firstWord === 'sqlite3' || firstWord === 'sqlite') {
      var sqlitePlumbing = terminalSplitVirtualPipeline(expanded);
      promise = sqliteFapBatch(shellSplitWords(sqlitePlumbing.cmd), session).then(function (r) { return terminalApplyVirtualPipeline(session, r, sqlitePlumbing, env, capture); });
    } else if (firstWord === 'ssh') {
      promise = runSsh(session, expanded, false); // never interactive when driven by the AI/script engine
    } else if (firstWord === 'scp') {
      promise = runScp(session, expanded, false); // never interactive when driven by the AI/script engine
    } else if (firstWord === 'assets') {
      promise = terminalAssets(session, expanded);
    } else if (firstWord === 'zenity') {
      promise = terminalZenity(session, expanded, stdinText);
    } else if (firstWord === 'node') {
      promise = terminalNode(session, expanded);
    } else if (firstWord === 'lli') {
      promise = terminalLli(session, expanded, stdinText || '');
    } else if (firstWord === 'clang' || firstWord === 'clang++' || firstWord === 'cc' || firstWord === 'c++') {
      if (/[|<>]/.test(rest)) { return terminalBuildStatement(session, stmtText, env, capture); }
      promise = terminalClang(session, firstWord, expanded);
    } else if (TERMINAL_BUILD_COMMANDS.indexOf(firstWord) !== -1) {
      promise = terminalBuild(session, stmtText, mergedEnv, capture);
    } else if (firstWord === 'python' || firstWord === 'python3') {
      promise = terminalPython(session, expanded, capture, !!outPipe && !!(outPipe.pipeRest || outPipe.stdoutFile || outPipe.stderrMode), mergedEnv, stdinText);
    } else if (firstWord === 'gui') {
      promise = terminalGuiWait(session, expanded);
    } else {
      var fn = firstWord === 'curl' ? runCurl : firstWord === 'wget' ? runWget : firstWord === 'httping' ? runHttping : runSleep;
      if (firstWord === 'curl' || firstWord === 'wget' || firstWord === 'httping') {
        var plumbing = terminalSplitVirtualPipeline(expanded);
        promise = fn(session, plumbing.cmd).then(function (r) { return terminalApplyVirtualPipeline(session, r, plumbing, env, capture); });
      } else {
        promise = fn(session, expanded);
      }
    }
    if (outPipe && !streamedPipe) { promise = promise.then(function (r) { return terminalApplyVirtualPipeline(session, r, outPipe, env, capture); }); }
    return promise.then(function (r) {
      if (r.stdout) { writeOutput(session, r.stdout.replace(/\n/g, '\r\n')); }
      if (r.stderr) { writeOutput(session, '\x1b[31m' + r.stderr.replace(/\n/g, '\r\n') + '\x1b[0m'); }
      capture.stdout += r.stdout || '';
      capture.stderr += r.stderr || '';
      capture.exitCode = r.exit_code || 0;
    });
  }

  // Walks an ordered statement list, batching consecutive ordinary
  // (non-control, non-virtual) statements into one real WASM call each,
  // running each control-structure or virtual-command statement on its
  // own via its dedicated handler -- in order, never in parallel (a
  // later statement/iteration may depend on an earlier one's exit
  // code/output).
  // `sh`/`bash <file> [args...]` needs the SAME JS-side interception as a
  // virtual command, for a different reason: busybox DOES have a native
  // `sh` builtin that would otherwise happily run the script file's
  // content itself -- but then a virtual command (sleep/curl/...)
  // appearing inside that file's text is invisible to this engine
  // entirely (busybox's own internal sh has no idea what "sleep" means
  // either), reproducing the exact "not found" bug this whole section
  // exists to fix, just one level removed (inside a FILE's text instead
  // of directly in the line). Reads the file via the shared fsStore and
  // recursively feeds its content back through terminalExecStatements
  // instead of ever letting busybox's own `sh` touch it.
  // Shared by terminalExecScriptCommand (sh/bash <file>) and
  // terminalExecSlashCommand (./script.sh) below -- reads `filename` from
  // the shared fsStore and recursively feeds its content back through
  // terminalExecStatements, so a virtual command inside the file's own
  // text (sleep/curl/.../a nested for loop) is never handed to busybox's
  // own native `sh`, which has no idea what any of those are.
  function terminalRunScriptFileThroughEngine(session, filename, scriptArgs, env, capture) {
    return getSessionFsStore(session).then(function (fsStore) {
      return hydrateReferencedFapMounts(session, fsStore, filename).then(function () { return fsStore; });
    }).then(function (fsStore) {
      var abs = resolvePath(session.cwd, filename);
      if (terminalIsWasmAt(fsStore, abs)) { return terminalRunWasmProgram(session, fsStore, abs, (scriptArgs || []).join(' '), capture); }
      var text;
      try {
        var stat = fsStore.statSync(abs);
        var buf = new Uint8Array(stat.size);
        fsStore.readSync(abs, buf, 0, stat.size);
        text = new TextDecoder('utf-8').decode(buf);
      } catch (e) {
        var msg = 'bash: ' + filename + ': no such file\n';
        capture.stderr += msg; capture.exitCode = 127;
        writeOutput(session, '\x1b[31m' + msg.replace(/\n/g, '\r\n') + '\x1b[0m');
        return;
      }
      return hydrateReferencedFapMounts(session, fsStore, text).then(function () {
        var setArgs = scriptArgs.length ? 'set -- ' + scriptArgs.map(shQuote).join(' ') + '; ' : '';
        return terminalExecStatements(session, terminalSplitShellStatements(setArgs + text), env, capture);
      });
    });
  }

  function terminalExecScriptCommand(session, stmtText, env, capture) {
    var firstSp = stmtText.indexOf(' ');
    var rest = firstSp === -1 ? '' : stmtText.slice(firstSp + 1).trim();
    var parts = rest.split(/\s+/).filter(Boolean);
    var filename = parts[0];
    if (!filename) {
      var usage = 'usage: sh|bash <script file> [args...]\n';
      capture.stderr += usage; capture.exitCode = 2;
      writeOutput(session, '\x1b[31m' + usage.replace(/\n/g, '\r\n') + '\x1b[0m');
      return Promise.resolve();
    }
    return terminalRunScriptFileThroughEngine(session, filename, parts.slice(1), env, capture);
  }

  var FUNCTION_DEF_POSIX_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{([\s\S]*)\}$/;
  var FUNCTION_DEF_BASH_RE = /^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*)\}$/;

  // Recognizes a POSIX `name() { ... }` or bash `function name { ... }`
  // definition against an already-isolated statement's own text (which,
  // thanks to the brace-depth fix, is guaranteed to be the WHOLE
  // definition as one string, body included, if it really is one of
  // these forms) -- returns {name, body} (body still raw, re-split by the
  // caller when the function is actually invoked) or null for anything
  // else, including a malformed/partial match (e.g. a stray trailing `;`
  // after the closing brace) -- callers fall back to treating it as an
  // ordinary opaque statement, same as before this feature existed.
  function terminalParseFunctionDefinition(stmtText) {
    var m = FUNCTION_DEF_POSIX_RE.exec(stmtText) || FUNCTION_DEF_BASH_RE.exec(stmtText);
    if (!m) { return null; }
    return { name: m[1], body: m[2].trim() };
  }

  // Invokes a session-registered shell function (see terminalParseFunctionDefinition's
  // own comment on why this exists) by replaying its body through this
  // SAME engine's own dispatch -- exactly like terminalRunScriptFileThroughEngine
  // replays a real script file's content -- so a virtual command (sleep/
  // curl/date/...) or a nested control structure/function call INSIDE the
  // body is fully reachable, unlike a call busybox itself would have
  // handled opaquely. Arguments become the body's own $1/$2/... via the
  // identical `set --` prefix convention every other script-argument path
  // in this file already uses.
  function terminalExecFunctionCall(session, stmtText, firstWord, env, capture) {
    var rest = stmtText.slice(firstWord.length).trim();
    var args = rest ? rest.split(/\s+/).filter(Boolean) : [];
    var setArgs = args.length ? 'set -- ' + args.map(shQuote).join(' ') + '; ' : '';
    var body = session.shellFunctions[firstWord];
    return terminalExecStatements(session, terminalSplitShellStatements(setArgs + body), env, capture);
  }

  // Real shell "special" variables computed fresh on every read, rather
  // than stored as static text like session.shellVars -- this vendored
  // busybox's own versions of these (confirmed via testing) are either
  // missing entirely or, for $SECONDS specifically, an ordinary variable
  // that never auto-increments -- a real, reported gap ("一般的shell應該
  // 有這類的內建變數"). Kept to a small, genuinely computable, non-
  // fabricated set: SECONDS (elapsed wall-clock time since the session
  // started or was last reset), RANDOM (a real random 0-32767 each call --
  // one fixed value per BATCH, not per individual reference within one
  // batch, since it's injected once as a real env var for that whole
  // runtime.run() call; good enough for the common case, a known,
  // accepted simplification), EPOCHSECONDS/EPOCHREALTIME (real Unix time,
  // bash 5.x). Deliberately excludes PID/HOSTNAME-style variables -- this
  // sandbox has no real OS process to report, and making up a number
  // would just be fabricated data with no real meaning.
  function terminalComputeBuiltinVars(session) {
    if (session.secondsResetAt == null) { session.secondsResetAt = session.startedAt || Date.now(); }
    var elapsedSeconds = Math.max(0, Math.floor((Date.now() - session.secondsResetAt) / 1000));
    var nowMs = Date.now();
    return {
      SECONDS: String(elapsedSeconds),
      RANDOM: String(Math.floor(Math.random() * 32768)),
      EPOCHSECONDS: String(Math.floor(nowMs / 1000)),
      EPOCHREALTIME: (nowMs / 1000).toFixed(6)
    };
  }

  var BUILTIN_VAR_NAMES = { SECONDS: true, RANDOM: true, EPOCHSECONDS: true, EPOCHREALTIME: true };

  function terminalUnquoteSimpleValue(raw) {
    var v = raw.trim();
    if (v.length >= 2 && ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') || (v.charAt(0) === "'" && v.charAt(v.length - 1) === "'"))) {
      return v.slice(1, -1);
    }
    return v;
  }

  // A plain `VAR=value`/`export VAR=value` assignment, tracked in
  // session.shellVars (persists for the session's lifetime, like
  // shellFunctions) purely so a virtual command's OWN argument expansion
  // (terminalExpandSimpleVars, which has no way to ask real busybox "what
  // is $VAR right now") can still resolve a variable that was exported in
  // an EARLIER, separate batch/runtime.run() call -- the exact gap that
  // showed up once function bodies started being replayed through this
  // engine's own dispatch instead of busybox's (e.g. `export
  // SLEEP_DURATION=1` then a function body doing `sleep ${SLEEP_DURATION}`).
  // Deliberately simple: only a literal or already-known-variable RHS is
  // understood (whatever terminalExpandSimpleVars itself can expand) --
  // `VAR=$(real command)` isn't evaluated, it's stored as that literal
  // text, same documented scope limit as terminalExpandSimpleVars itself.
  // Still left in the batch unchanged below either way, so real busybox
  // also gets the real assignment for anything relying on ITS OWN
  // environment within the same batch.
  // `A=1 B="x y" command args`: the assignments in front and the command they are for ('' when there is none). null without an
  // assignment in front. With a command the values are for that command only.
  function terminalParseSimpleVarAssignment(stmtText) {
    var m = /^(?:export\s+|local\s+)/.exec(stmtText), rest = m ? stmtText.slice(m[0].length) : stmtText, vars = [], a;
    while ((a = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(rest))) {
      var i = a[0].length, q = '', depth = 0;
      for (; i < rest.length; i++) {
        var c = rest.charAt(i);
        if (c === '\\' && q !== "'") { i++; continue; }
        if (q) { if (c === q) { q = ''; } continue; }
        if (c === '"' || c === "'" || c === '`') { q = c; } else if (c === '(' || c === '{') { depth++; } else if (c === ')' || c === '}') { depth--; } else if (depth <= 0 && /[\s|<>&]/.test(c)) { break; }
      }
      vars.push({ name: a[1], value: terminalUnquoteSimpleValue(rest.slice(a[0].length, i)) });
      rest = rest.slice(i).replace(/^\s+/, '');
    }
    return vars.length ? { vars: vars, rest: m ? '' : rest } : null;
  }

  // Is this command run by the page instead of the shell program? (the shell program sets variables in front of its own commands itself)
  function terminalRunsInPage(session, word) {
    return word.indexOf('/') !== -1 || word === 'sh' || word === 'bash' || VIRTUAL_ASYNC_COMMANDS.indexOf(word) !== -1 || isYoctoCommand(word) || word === 'git' ||
      !!(session.shellFunctions && Object.prototype.hasOwnProperty.call(session.shellFunctions, word));
  }

  // `chmod`/a slash-containing executable path (`./script.sh`) are, like
  // `sh`/`bash` above, JS-only mechanisms this engine's SimpleCommand
  // dispatch must intercept itself rather than letting them fall into a
  // WASM batch -- `chmod` has no real busybox applet at all (it only
  // marks session.execMarks, a purely in-memory JS concept busybox can
  // never see), and `./script.sh` needs the same execMarks permission
  // check plus the same "read this file's text through the engine, not
  // busybox's native sh" treatment as terminalExecScriptCommand. Matches
  // the reference's own documented finding that these needed the exact
  // same class of fix as sh/bash for its own terminal_run tool-call path.
  function terminalExecChmodStatement(session, stmtText, capture) {
    var firstSp = stmtText.indexOf(' ');
    var argsText = firstSp === -1 ? '' : stmtText.slice(firstSp + 1).trim();
    return terminalChmod(session, argsText).then(function () { capture.exitCode = 0; });
  }

  // `time <command...>` inside a script/compound line/loop body -- same
  // class of gap as sh/bash/chmod/./script.sh above (previously only
  // worked as runTerminalCommand's own top-of-function special case for a
  // single bare typed line, "not found" anywhere else, including inside a
  // script file -- confirmed via a real user test script that used
  // `time main`). Recurses back into terminalExecStatements for the timed
  // command itself, so `time` composes correctly with anything else this
  // engine understands (a virtual command, a for loop, a nested `time`,
  // ...). Matches runTerminalCommand's own interactive `time` builtin:
  // real wall-clock elapsed time, fake 0m0.000s user/sys (this sandbox has
  // no real per-process CPU time to report), written straight to the
  // terminal rather than folded into `capture.stdout` -- same as that
  // existing implementation's own behavior.
  function terminalExecTimeStatement(session, stmtText, env, capture) {
    var firstSp = stmtText.indexOf(' ');
    var rest = firstSp === -1 ? '' : stmtText.slice(firstSp + 1).trim();
    if (!rest) {
      var usage = 'usage: time <command...>\n';
      capture.stderr += usage; capture.exitCode = 2;
      writeOutput(session, '\x1b[31m' + usage.replace(/\n/g, '\r\n') + '\x1b[0m');
      return Promise.resolve();
    }
    var startedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return terminalExecStatements(session, terminalSplitShellStatements(rest), env, capture).then(function () {
      var elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      var totalSeconds = elapsedMs / 1000;
      var mins = Math.floor(totalSeconds / 60);
      var secs = (totalSeconds - mins * 60).toFixed(3);
      writeOutput(session, '\x1b[90mreal\t' + mins + 'm' + secs + 's\r\nuser\t0m0.000s\r\nsys\t0m0.000s\x1b[0m\r\n');
    });
  }

  // A whole statement in the shell of the build tools: it runs compiled programs with pipes, redirection and variables.
  function terminalBuildStatement(session, text, env, capture) {
    return terminalBuild(session, text, Object.assign({}, session.shellVars, env, terminalComputeBuiltinVars(session)), capture).then(function (r) {
      if (r.stderr) { capture.stderr += r.stderr; writeOutput(session, '\x1b[31m' + r.stderr.replace(/\n/g, '\r\n') + '\x1b[0m'); }
      capture.exitCode = r.exit_code || 0;
    });
  }
  // `cat list | ./program`, `clang -E a.dts | dtc -`: is a compiled program or a build command one of the later parts of the pipe?
  function terminalPipesIntoProgram(session, pipedIn) {
    for (var p = pipedIn; p; p = terminalSplitPipeHead(p.rest)) {
      var word = firstWordOf(p.rest);
      if (TERMINAL_BUILD_COMMANDS.indexOf(word) !== -1 || /^(clang|cc|c\+\+|clang\+\+)$/.test(word)) { return true; }
      if (word.indexOf('/') !== -1 && session.fsStore && terminalIsWasmAt(session.fsStore, resolvePath(session.cwd, word))) { return true; }
    }
    return false;
  }
  function terminalExecSlashCommand(session, stmtText, firstWord, env, capture) {
    var firstSp = stmtText.indexOf(' ');
    var restArgs = firstSp === -1 ? '' : stmtText.slice(firstSp + 1).trim();
    return getSessionFsStore(session).then(function (fsStore) {
      var abs = resolvePath(session.cwd, firstWord);
      var exists = true;
      try { fsStore.statSync(abs); } catch (e) { exists = false; }
      if (!exists) {
        var msg1 = 'bash: ' + firstWord + ': no such file\n';
        capture.stderr += msg1; capture.exitCode = 127;
        writeOutput(session, '\x1b[31m' + msg1.replace(/\n/g, '\r\n') + '\x1b[0m');
        return;
      }
      if (!session.execMarks || !session.execMarks[abs]) {
        var msg2 = 'bash: ' + firstWord + ': permission denied (chmod +x first)\n';
        capture.stderr += msg2; capture.exitCode = 126;
        writeOutput(session, '\x1b[31m' + msg2.replace(/\n/g, '\r\n') + '\x1b[0m');
        return;
      }
      if (terminalIsWasmAt(fsStore, abs)) { return terminalBuildStatement(session, stmtText, env, capture); }
      return terminalRunScriptFileThroughEngine(session, firstWord, restArgs.split(/\s+/).filter(Boolean), env, capture);
    });
  }

  // `a && b` / `a || b`: whether statement i runs, given the separator in front of it (after && only on success, after || only on failure).
  // Judged on the status the statements before it left: a busybox batch is flushed before a statement that starts a new batch.
  function terminalStatementShouldRun(statements, i, capture) {
    var prev = i > 0 ? statements[i - 1].sep : null;
    var failed = !!(capture && capture.exitCode);
    if (prev === '&&') { return !failed; }
    if (prev === '||') { return failed; }
    return true;
  }
  // Adds a plain statement to a busybox batch. A && or || in front of it stays in the batch text, so busybox runs that chain itself.
  function terminalPushBatch(batch, statements, i, text) {
    var conn = i > 0 && batch.length ? statements[i - 1].sep : null;
    if (conn === '&&' || conn === '||') { batch[batch.length - 1] += ' ' + conn + ' ' + text; } else { batch.push(text); }
  }
  // `cd` as its own statement (inside a compound line): changes session.cwd at once, so the statements after it (make, clang, ./prog, ls) run there.
  // HOME is /work; `~` and `~/` expand as in terminalCd. `cd -` (OLDPWD) is left to busybox.
  function terminalExecCdStatement(session, stmtText, env, capture) {
    var rest = stmtText.slice(2).trim();
    var mergedEnv = Object.assign({ HOME: '/work' }, session.shellVars, env, terminalComputeBuiltinVars(session));
    var words = shellSplitWords(terminalExpandSimpleVars(rest, mergedEnv));
    if (words.length > 1) { writeOutput(session, '\x1b[31mcd: too many arguments\x1b[0m\r\n'); capture.exitCode = 1; return Promise.resolve(); }
    var target = words.length ? words[0] : mergedEnv.HOME;
    if (target === '-') { return terminalRunShellBatch(session, [stmtText], env, capture); }
    return terminalCd(session, target).then(function (r) { capture.exitCode = r && r.ok ? 0 : 1; });
  }

  function terminalExecStatements(session, statements, env, capture) {
    var i = 0;
    function step() {
      if (i >= statements.length) { return Promise.resolve(); }
      // Ctrl+C: the statements after the one that was running are not started (`sleep 9; echo x` stops at the sleep, `a && b` too)
      if (session._sigint) { capture.exitCode = 130; return Promise.resolve(); }
      var batch = [];
      var batchNeedsTiming = false;
      while (i < statements.length) {
        var s = statements[i];
        // A statement the && / || in front of it rules out is skipped (only when no batch is pending: a pending batch is flushed first).
        if (!batch.length && !terminalStatementShouldRun(statements, i, capture)) { i++; continue; }
        var firstWord = (s.text.match(/^\S+/) || [''])[0];
        // `$CC main.c`, `java$v Main`: a command name made from variables. Busybox does not know the commands that
        // run in the page, so the name is worked out here when it gives one of them.
        if (/^[\w.+-]*\$(\w+|\{\w+\})[\w.+-]*$/.test(firstWord)) {
          var namedByVar = terminalExpandSimpleVars(firstWord, Object.assign({}, session.shellVars, env, terminalComputeBuiltinVars(session))).trim();
          if (/^[\w.+ =/-]+$/.test(namedByVar) && terminalRunsInPage(session, firstWordOf(namedByVar))) {
            s = { text: namedByVar + s.text.slice(firstWord.length), sep: s.sep };
            firstWord = firstWordOf(namedByVar);
          }
        }
        // `/bin/sleep`/`/usr/bin/curl` (a full path to a name this engine
        // already knows, not a real disk file) rewrite back to the bare
        // name -- same precedent as runTerminalCommand's own binPathMatch
        // rewrite -- so it's recognized as the virtual/builtin command it
        // actually is, rather than falling into the exec-permission check
        // below (which would wrongly demand chmod +x on a placeholder
        // file that was never meant to be a real script).
        var binPathMatch = /^\/(?:usr\/)?bin\/([^/]+)$/.exec(firstWord);
        if (binPathMatch && (SHELL_OPEN_KEYWORDS.hasOwnProperty(binPathMatch[1]) || VIRTUAL_ASYNC_COMMANDS.indexOf(binPathMatch[1]) !== -1 || binPathMatch[1] === 'sh' || binPathMatch[1] === 'bash' || binPathMatch[1] === 'chmod')) {
          s = { text: binPathMatch[1] + s.text.slice(firstWord.length), sep: s.sep };
          firstWord = binPathMatch[1];
        }
        // A `name() { ... }`/`function name { ... }` definition -- now
        // reconstructed as ONE whole statement thanks to the brace-depth
        // fix above -- gets registered in this SESSION's own function
        // table (persists for the session's lifetime, like a real
        // interactive shell) so a later BARE call to `name` can be
        // recognized below and replayed through this engine's own
        // dispatch instead of being sent to busybox as an opaque call --
        // this is what actually lets sleep/curl/date/etc. work INSIDE a
        // function body (previously impossible: the body was fully
        // opaque content as far as this engine could tell, the same
        // "virtual commands can't reach inside a brace block" limitation
        // documented when brace tracking was first added). Still left in
        // the batch unchanged below (not intercepted/skipped) so busybox
        // ALSO gets the real definition, for anything calling it in a way
        // this engine doesn't specially recognize (nested inside a pipe
        // or command substitution) -- no regression for those.
        var funcDef = terminalParseFunctionDefinition(s.text);
        if (funcDef) {
          session.shellFunctions = session.shellFunctions || {};
          session.shellFunctions[funcDef.name] = funcDef.body;
        }
        // Same "register but still let it fall into the batch too" shape
        // as the function-definition check just above -- see
        // terminalParseSimpleVarAssignment's own comment for why this is
        // needed now that a function body can be replayed in a separate
        // runtime.run() call.
        var assigned = terminalParseSimpleVarAssignment(s.text);
        if (assigned && assigned.rest && terminalRunsInPage(session, firstWordOf(assigned.rest))) {
          if (batch.length) { break; }
          i++;
          var onlyFor = Object.assign({}, env);
          assigned.vars.forEach(function (v) { onlyFor[v.name] = terminalExpandSimpleVars(v.value, Object.assign({}, session.shellVars, onlyFor, terminalComputeBuiltinVars(session))); });
          return terminalExecStatements(session, [{ text: assigned.rest, sep: '' }], onlyFor, capture).then(step);
        }
        (assigned && !assigned.rest ? assigned.vars : []).forEach(function (varAssign) {
          // The RHS may itself reference $SECONDS/$RANDOM/... (the user's
          // own script does exactly this: `local origSeconds=$SECONDS`) --
          // resolve against the CURRENT computed values, not just
          // session.shellVars, so that capture is accurate.
          var expandedAssignValue = terminalExpandSimpleVars(varAssign.value, Object.assign({}, session.shellVars, terminalComputeBuiltinVars(session)));
          if (varAssign.name === 'SECONDS') {
            // Real bash semantics: assigning to SECONDS resets its own
            // elapsed-time clock so it reads back as exactly this value
            // from now on, not a plain stored string.
            var secondsNum = parseFloat(expandedAssignValue);
            session.secondsResetAt = Date.now() - (isFinite(secondsNum) ? secondsNum : 0) * 1000;
          } else if (!BUILTIN_VAR_NAMES.hasOwnProperty(varAssign.name)) {
            // RANDOM/EPOCHSECONDS/EPOCHREALTIME are always-computed and
            // read-only here (matching real bash treating them as
            // special) -- an assignment to one of those is simply a
            // silent no-op rather than shadowing the computed value with
            // a stale stored one.
            session.shellVars = session.shellVars || {};
            session.shellVars[varAssign.name] = expandedAssignValue;
          }
        });
        var isControl = SHELL_OPEN_KEYWORDS.hasOwnProperty(firstWord);
        var isVirtual = VIRTUAL_ASYNC_COMMANDS.indexOf(firstWord) !== -1 && (s.text.indexOf('|') === -1 || TERMINAL_BUILD_COMMANDS.indexOf(firstWord) !== -1 || /^(clang|cc|c\+\+)/.test(firstWord) || firstWord === 'curl' || firstWord === 'wget' || firstWord === 'httping' || VIRTUAL_PIPE_OUT_COMMANDS.indexOf(firstWord) !== -1);
        var pipedIn = isControl ? null : terminalSplitPipeAtReader(s.text);
        if (pipedIn && VIRTUAL_ASYNC_COMMANDS.indexOf(firstWord) !== -1 && VIRTUAL_STDIN_COMMANDS.indexOf(firstWordOf(pipedIn.rest)) === -1) { pipedIn = null; }
        var isPipedVirtual = !!pipedIn && VIRTUAL_STDIN_COMMANDS.indexOf(firstWordOf(pipedIn.rest)) !== -1;
        if (!isVirtual && isYoctoCommand(firstWord)) { isVirtual = true; }      // yocto-why / yocto-vars: async browser work on a fap: folder
        if (!isVirtual && firstWord === 'git' && window.AiChatTerminalGit) { isVirtual = true; }      // git clone / log on a fap: folder is async browser work
        if (!isVirtual && (firstWord === 'sqlite3' || firstWord === 'sqlite') && window.AiChatSqlite && /(^|\s)['"]?fap:/i.test(s.text)) { isVirtual = true; }      // a fap: database needs the async engine
        var isProgramPipe = !!pipedIn && !isPipedVirtual && firstWord.indexOf('/') === -1 && terminalPipesIntoProgram(session, pipedIn);
        var isScript = firstWord === 'sh' || firstWord === 'bash';
        var isChmod = firstWord === 'chmod';
        // Only intercept `time` when what follows is something this
        // engine can uniquely improve on its own: a control structure, a
        // virtual command, or (now that function calls are replayed via
        // this session's own shellFunctions registry rather than relying
        // on busybox's own WASM-instance-local function table) a
        // REGISTERED function call -- isolating one of THOSE into its own
        // separate runtime.run() no longer loses anything, since the
        // function's own body lives in session.shellFunctions, not in
        // whatever busybox instance defined it. A plain, UNREGISTERED
        // command name is still left alone (falls through to the ordinary
        // batch below, exactly as before) -- isolating that would still
        // lose real busybox-side state (e.g. an `export`ed shell variable
        // that isn't ALSO tracked in session.shellVars) with nothing
        // gained, since busybox itself never understood `time` as a
        // keyword regardless.
        var timeRestFirstWord = firstWord === 'time' ? (s.text.slice(4).trim().match(/^\S+/) || [''])[0] : '';
        var isTime = firstWord === 'time' && (
          SHELL_OPEN_KEYWORDS.hasOwnProperty(timeRestFirstWord) ||
          VIRTUAL_ASYNC_COMMANDS.indexOf(timeRestFirstWord) !== -1 ||
          !!(session.shellFunctions && Object.prototype.hasOwnProperty.call(session.shellFunctions, timeRestFirstWord))
        );
        var isSlashExec = firstWord.indexOf('/') !== -1;
        var isCd = firstWord === 'cd' && !/[|<>]/.test(s.text);
        // Checked AFTER every real keyword/virtual-command/builtin check
        // above -- a user naming their own function the same as one of
        // those (e.g. a function literally called "date") is an extreme
        // edge case that isn't worth the complexity of real shell
        // function-vs-builtin precedence rules; this engine's own
        // built-in meanings simply win.
        var isFunctionCall = !!(session.shellFunctions && Object.prototype.hasOwnProperty.call(session.shellFunctions, firstWord));
        if (isControl || isVirtual || isPipedVirtual || isProgramPipe || isScript || isChmod || isTime || isFunctionCall || isSlashExec || isCd) {
          if (batch.length) { break; }
          i++;
          var special = isProgramPipe
            ? terminalBuildStatement(session, s.text, env, capture)
            : isPipedVirtual
            ? terminalExecPipedVirtual(session, pipedIn, env, capture)
            : isControl
            ? terminalExecControlStatement(session, s.text, firstWord, env, capture)
            : isVirtual
              ? terminalExecVirtualCommand(session, s.text, firstWord, env, capture)
              : isScript
                ? terminalExecScriptCommand(session, s.text, env, capture)
                : isChmod
                  ? terminalExecChmodStatement(session, s.text, capture)
                  : isTime
                    ? terminalExecTimeStatement(session, s.text, env, capture)
                    : isFunctionCall
                      ? terminalExecFunctionCall(session, s.text, firstWord, env, capture)
                      : isCd
                        ? terminalExecCdStatement(session, s.text, env, capture)
                        : terminalExecSlashCommand(session, s.text, firstWord, env, capture);
          return special.then(step);
        }
        // `time`'d target is a plain command/shell-function call (not
        // handled above -- see that branch's own comment on why isolating
        // it would lose earlier function/export state batched together
        // with it). Can't be run standalone, but CAN still get a real
        // timing report: strip the keyword itself (busybox doesn't
        // understand it either way, confirmed) so the underlying command
        // still runs normally as part of THIS batch, and time the whole
        // batch's own execution in JS instead -- accurate for the common
        // case (fast setup, then one `time`'d call at the end); multiple
        // `time` directives batched together collapse into one combined
        // report, an accepted, documented simplification rather than a
        // per-command breakdown.
        if (firstWord === 'time') {
          var timeRest = s.text.slice(4).trim();
          if (timeRest) {
            terminalPushBatch(batch, statements, i, timeRest);
            batchNeedsTiming = true;
            i++;
            continue;
          }
        }
        terminalPushBatch(batch, statements, i, s.text);
        i++;
      }
      if (!batch.length) { return Promise.resolve(); }
      if (!batchNeedsTiming) { return terminalRunShellBatch(session, batch, env, capture).then(step); }
      var timingStartedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      return terminalRunShellBatch(session, batch, env, capture).then(function () {
        var elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - timingStartedAt;
        var totalSeconds = elapsedMs / 1000;
        var mins = Math.floor(totalSeconds / 60);
        var secs = (totalSeconds - mins * 60).toFixed(3);
        writeOutput(session, '\x1b[90mreal\t' + mins + 'm' + secs + 's\r\nuser\t0m0.000s\r\nsys\t0m0.000s\x1b[0m\r\n');
      }).then(step);
    }
    return step();
  }

  function terminalExecIfBranches(session, branches, env, capture) {
    var i = 0;
    function step() {
      if (i >= branches.length) { return Promise.resolve(); }
      if (session._sigint) { capture.exitCode = 130; return Promise.resolve(); }
      var b = branches[i];
      i++;
      if (b.cond === null) { return terminalExecStatements(session, terminalSplitShellStatements(b.body), env, capture); }
      var condCapture = { stdout: '', stderr: '', exitCode: 0 };
      return terminalExecStatements(session, terminalSplitShellStatements(b.cond), env, condCapture).then(function () {
        if (condCapture.exitCode === 0) { return terminalExecStatements(session, terminalSplitShellStatements(b.body), env, capture); }
        return step();
      });
    }
    return step();
  }

  function terminalExecControlStatement(session, stmtText, keyword, env, capture) {
    var parts = terminalSplitShellControlStatement(stmtText);
    if (!parts) {
      // Malformed, or outside our supported subset (e.g. C-style
      // `for ((...))`) -- fall back to sending the whole span verbatim
      // to real WASM, exactly like this file's pre-existing behavior for
      // anything the old naive splitter didn't understand either.
      return terminalRunShellBatch(session, [stmtText], env, capture);
    }
    if (keyword === 'if') {
      return terminalExecIfBranches(session, terminalParseIfStatement(stmtText), env, capture);
    }
    if (keyword === 'for') {
      var m = /^(\S+)\s+in\s+([\s\S]*)$/.exec(parts.header);
      if (!m) { return terminalRunShellBatch(session, [stmtText], env, capture); }
      var varName = m[1], listExpr = m[2];
      var bodyStatements = terminalSplitShellStatements(parts.body);
      var listCapture = { stdout: '', stderr: '', exitCode: 0 };
      // Let real busybox do the actual list expansion (word splitting,
      // globbing, `seq`/command substitution, etc) via a plain `echo` --
      // this file never reimplements shell expansion semantics itself.
      return terminalRunShellBatch(session, ['echo ' + listExpr], env, listCapture, true).then(function () {
        var items = listCapture.stdout.split(/\s+/).filter(Boolean);
        var idx = 0;
        function nextIter() {
          if (idx >= items.length) { return Promise.resolve(); }
          if (session._sigint) { capture.exitCode = 130; return Promise.resolve(); }
          var iterEnv = Object.assign({}, env);
          iterEnv[varName] = items[idx];
          idx++;
          return terminalExecStatements(session, bodyStatements, iterEnv, capture).then(nextIter);
        }
        return nextIter();
      });
    }
    // while / until
    var condStatements = terminalSplitShellStatements(parts.header);
    var loopBodyStatements = terminalSplitShellStatements(parts.body);
    var iterations = 0;
    function loop() {
      // checked before the condition: an `until` loop whose condition is cut short would otherwise run its body up to the iteration cap
      if (session._sigint) { capture.exitCode = 130; return Promise.resolve(); }
      if (++iterations > SHELL_LOOP_MAX_ITERATIONS) {
        var msg = 'sh: ' + keyword + ' loop exceeded ' + SHELL_LOOP_MAX_ITERATIONS + ' iterations, stopping\n';
        capture.stderr += msg;
        writeOutput(session, '\x1b[31m' + msg.replace(/\n/g, '\r\n') + '\x1b[0m');
        return Promise.resolve();
      }
      var condCapture = { stdout: '', stderr: '', exitCode: 0 };
      return terminalExecStatements(session, condStatements, env, condCapture).then(function () {
        var shouldRun = keyword === 'while' ? condCapture.exitCode === 0 : condCapture.exitCode !== 0;
        if (!shouldRun) { return Promise.resolve(); }
        return terminalExecStatements(session, loopBodyStatements, env, capture).then(loop);
      });
    }
    return loop();
  }

  // Unified entry point -- replaces every direct runtime.run() call site
  // this file used to have for "a chunk of real shell text" (the
  // interactive leaf, the terminal_run AI-tool leaf, and script-file
  // execution all funnel through here now instead of each doing their
  // own single one-shot WASM call).
  // ---- here-documents ------------------------------------------------------------------------------------------------------------------------------------
  // The shell engine underneath has no here-document: `cat <<EOF ... EOF` ran the body lines as commands. They are handled HERE, before the text is split into statements: every body
  // goes to a temporary file in the sandbox and `<<TAG` becomes `< file` (so `python3 - <<'PY'`, `cat > f <<EOF`, `cmd <<'EOF' | wc -l` work). A quoted tag keeps the body literal;
  // an unquoted one gets $VAR / ${VAR} filled in from the shell variables (no command substitution). `<<-` strips leading tabs; `<<<` (here-string) is left alone.
  var HEREDOC_START = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][A-Za-z0-9_]*))/g;
  function lineHeredocs(line) {
    var out = [], m; HEREDOC_START.lastIndex = 0;
    while ((m = HEREDOC_START.exec(line))) { out.push({ whole: m[0], strip: m[1] === '-', tag: m[2] || m[3] || m[4], quoted: !!(m[2] || m[3]) || /\\/.test(m[0]) }); }
    return out;
  }
  function textHasHeredoc(text) { return lineHeredocs(String(text || '')).length > 0 && /\n/.test(String(text)); }
  // -> { text, files:[{path, body}] }
  function terminalRewriteHeredocs(session, text) {
    var lines = String(text).split('\n'), out = [], files = [], n = 0, stamp = Date.now().toString(36);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i], starts = lineHeredocs(line);
      if (!starts.length) { out.push(line); continue; }
      starts.forEach(function (st) {
        var body = [], closed = false;
        while (i + 1 < lines.length) {
          var l = lines[++i], cmp = st.strip ? l.replace(/^\t+/, '') : l;
          if (cmp.replace(/\r$/, '') === st.tag) { closed = true; break; }
          body.push(st.strip ? l.replace(/^\t+/, '') : l);
        }
        var path = '/tmp/.heredoc_' + stamp + '_' + (n++), content = body.join('\n') + (body.length ? '\n' : '');
        if (!st.quoted) { content = terminalExpandSimpleVars(content, session.shellVars || {}); }
        files.push({ path: path, body: content });
        line = line.replace(st.whole, '< ' + path);
        if (!closed && window.console) { console.warn('here-document delimited by end-of-input (wanted ' + st.tag + ')'); }
      });
      out.push(line);
    }
    return { text: out.join('\n'), files: files };
  }
  // mode says who runs the text: 'keyboard' (a line typed at the prompt; python's input() reads the keyboard) or 'ai' (terminal_run; input() gets EOF)
  function terminalRunShellText(session, text, envOverrides, mode) {
    if (!textHasHeredoc(text)) { return terminalRunShellTextPlain(session, text, envOverrides, mode); }
    var rw = terminalRewriteHeredocs(session, text), fsRef;
    return getSessionFsStore(session).then(function (fsStore) {
      fsRef = fsStore;
      try { fsStore.mkdirSync('/tmp'); } catch (e) { /* exists */ }
      var enc = new TextEncoder();
      rw.files.forEach(function (f) { writeBytesToFs(fsStore, f.path, enc.encode(f.body)); });
      session.heredocBodies = rw.files.map(function (f) { return f.body; });
      return terminalRunShellTextPlain(session, rw.text, envOverrides, mode);
    }).then(function (cap) {
      rw.files.forEach(function (f) { try { fsRef.unlinkSync(f.path); } catch (e) { /* gone */ } });
      session.heredocBodies = null;
      return cap;
    }, function (err) {
      session.heredocBodies = null;
      throw err;
    });
  }
  function terminalRunShellTextPlain(session, text, envOverrides, mode) {
    var capture = session.lastCapture = { stdout: '', stderr: '', exitCode: 0, stdin: mode || '' }; // stdin: the mode, read by terminalPython (see terminalStdinReadline)
    var statements = terminalSplitShellStatements(text);
    return terminalExecStatements(session, statements, envOverrides || {}, capture).then(function () { return capture; });
  }

  // True when `line` needs the real shell engine above INSTEAD OF the
  // plain cmdName-based dispatch (runTerminalCommand/runForAISingleLine
  // both check this before their own per-word special cases) -- a
  // for/while/until/if construct, or more than one top-level statement
  // (';'/'&&'/'||'/newline-separated). Without this check, a compound
  // line whose FIRST word happens to match a special-cased command name
  // (e.g. `sleep 1; echo done`) would wrongly hand the special case its
  // own handler the ENTIRE REMAINING TEXT as if it were all its own
  // arguments (`runSleep(session, "1; echo done")`) -- this is exactly
  // the class of bug this whole section exists to fix, so this check
  // must run BEFORE any cmdName-based special case, not after.
  function lineNeedsShellEngine(line) {
    var firstWord = (line.match(/^\S+/) || [''])[0];
    if (SHELL_OPEN_KEYWORDS.hasOwnProperty(firstWord)) { return true; }
    if (textHasHeredoc(line)) { return true; }
    // curl/wget/httping with a pipe or redirect need the statement engine,
    // which strips that plumbing off before the virtual command sees it (see
    // terminalSplitVirtualPipeline) -- the standalone fast path would hand
    // `| tail -50` to curl as if it were part of its own arguments.
    if ((firstWord === 'curl' || firstWord === 'wget' || firstWord === 'httping') && /[|>]/.test(line)) { return true; }
    // variables in front of a command, compiled programs and clang with a pipe or redirection
    if (/^[A-Za-z_]\w*=/.test(firstWord) || ((firstWord.indexOf('/') !== -1 || /^(clang|cc|c\+\+)/.test(firstWord)) && /[|<>]/.test(line)) || /\|\s*\.{0,2}\//.test(line)) { return true; }
    return terminalSplitShellStatements(line).length > 1;
  }

  // The time limit of one AI terminal_run call, in seconds: params.timeout_sec from the tool (max 600), default 120. It is per call and
  // is never kept on the session: a session-wide limit would also cut the user's own typing short.
  function terminalAiTimeLimitSec(params) {
    var n = Math.floor(Number(params && params.timeout_sec));
    return n >= 1 ? Math.min(n, 600) : 120;
  }
  // Runs one AI command (start() returns its promise) under a time limit. When the limit passes, terminalInterrupt(session) ends the
  // command's waits (a zenity window closes, sleep / gui wait / python end) and the call resolves at once with exit 124; the command's
  // own late result is ignored. Resolves with the capture shape {stdout, stderr, exitCode}.
  function terminalRunWithTimeLimit(session, start, seconds) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) { return; }
        done = true;
        terminalInterrupt(session);
        resolve({ stdout: '', stderr: 'terminal_run: time limit of ' + seconds + ' seconds reached; the command was stopped\n', exitCode: 124 });
      }, seconds * 1000);
      function finish(settle, value) { if (done) { return; } done = true; clearTimeout(timer); settle(value); }
      start().then(function (capture) { finish(resolve, capture); }, function (err) { finish(reject, err); });
    });
  }

  // The terminal_run tool-call equivalent of a single line -- `cd` stays
  // specially handled here (it has a session.cwd side effect the shared
  // engine below doesn't know about, same pre-existing, documented
  // "compound cd doesn't persist" limitation as before); everything else
  // -- a plain command, a compound `;`/`&&`/`||` line, or a for/while/
  // until/if construct -- goes through the same terminalRunShellText
  // engine runTerminalCommand's own fallthrough uses, so ask-ai-chat/
  // curl/wget/httping/sleep work correctly here too, alone or nested
  // inside a loop/script, without a separate special-cased branch per
  // command (that per-command duplication is exactly what used to drift
  // out of sync between this function and the keyboard path).
  function runForAISingleLine(session, params, line) {
    session._sigint = false; // the AI's own command never inherits a Ctrl+C from an earlier keyboard command
    var firstSp = line.indexOf(' ');
    var cmdNameOnly = firstSp === -1 ? line : line.slice(0, firstSp);
    if (cmdNameOnly === 'cd' && !lineNeedsShellEngine(line)) {
      var target = firstSp === -1 ? '/work' : (line.slice(firstSp + 1).trim() || '/work');
      return terminalCd(session, target).then(function (r) {
        return r.ok ? { ok: true, exit_code: 0, stdout: r.cwd + '\n', stderr: '' } : { ok: true, exit_code: 1, stdout: '', stderr: r.error + '\n' };
      });
    }
    return terminalRunWithTimeLimit(session, function () { return terminalRunShellText(session, line, {}, 'ai'); }, terminalAiTimeLimitSec(params)).then(function (capture) {
      if ((params && params.output_file) || (params && params.stderr_file)) {
        return getSessionFsStore(session).then(function (fsStore) {
          if (params.output_file) { writeBytesToFs(fsStore, resolvePath(session.cwd, params.output_file), new TextEncoder().encode(capture.stdout)); }
          if (params.stderr_file) { writeBytesToFs(fsStore, resolvePath(session.cwd, params.stderr_file), new TextEncoder().encode(capture.stderr)); }
        }).then(function () { return capture; });
      }
      return capture;
    }).then(function (capture) {
      return persistSnapshot(session).then(function () {
        return { ok: true, exit_code: capture.exitCode, stdout: capture.stdout, stderr: capture.stderr };
      });
    }, function (err) { return { ok: false, error: String((err && err.message) || err) }; });
  }

  // A page that embeds a terminal (mountEmbedded with opts.hooks) can bring files in before a command and look at the result after it:
  // hooks.before(line) and hooks.after(line, { exitCode, stdout, stderr }), both may return a promise. An error in them does not stop the command.
  function withHooks(session, line, run) {
    var h = session.hooks; if (!h) { return run(); }
    var tell = function (name, x) { return Promise.resolve().then(function () { return h[name] ? h[name](line, x) : null; }).catch(function (e) { session.term.write('\x1b[33m' + String((e && e.message) || e) + '\x1b[0m\r\n'); }); };
    return tell('before').then(function () { session.lastCapture = null; return run(); }).then(function (r) { var c = session.lastCapture || {}; return tell('after', r && r.exit_code !== undefined ? { exitCode: r.exit_code, stdout: r.stdout || '', stderr: r.stderr || '' } : { exitCode: c.exitCode || 0, stdout: c.stdout || '', stderr: c.stderr || '' }).then(function () { return r; }); });
  }

  function runTerminalCommand(session, rawLine) {
    var trimmed = String(rawLine || '').trim();
    if (!trimmed) { return Promise.resolve(); }
    // A genuinely compound/control-flow line skips every per-word special
    // case below entirely and goes straight to the real shell engine --
    // otherwise a line like `sleep 1; echo done` would wrongly match the
    // `cmdName === 'sleep'` special case with restArgs="1; echo done" (the
    // ENTIRE remaining text treated as sleep's own argument), exactly the
    // class of bug this whole section exists to fix. A single, genuinely
    // standalone command (the overwhelming majority of real usage) is
    // completely unaffected -- falls through to the exact same dispatch
    // as before.
    if (lineNeedsShellEngine(trimmed)) {
      return terminalRunShellText(session, trimmed, {}, 'keyboard').then(function () {}, function (err) {
        session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n');
      });
    }
    var firstSpace = trimmed.indexOf(' ');
    var cmdName = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
    var restArgs = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

    if (cmdName === 'ls' || cmdName === 'll' || cmdName === 'la' || cmdName === 'l') {
      // ll='ls -alF', la='ls -A', l='ls -CF' (the Ubuntu ~/.bashrc aliases); ls colours its own output.
      // Options the JS ls does not know go to busybox's ls, which prints without colour.
      var lsFlags = { ll: ' -alF', la: ' -A', l: ' -CF' }[cmdName] || '';
      var lsArgs = lsFlags + (restArgs ? ' ' + restArgs : '');
      var lsParsed = terminalLsParse(lsArgs);
      if (lsParsed) { return terminalLs(session, lsParsed); }
      if (cmdName !== 'ls') { return runTerminalCommand(session, 'ls' + lsArgs); }
    }
    if (cmdName === 'clear') { session.term.clear(); return Promise.resolve(); }
    if (cmdName === 'exit') {
      session.ended = true;
      session.term.write('\r\n\x1b[90m[session ended]\x1b[0m');
      return Promise.resolve();
    }
    if (cmdName === 'pwd') { session.term.write(session.cwd + '\r\n'); return Promise.resolve(); }
    if (cmdName === 'help') { session.term.write(HELP_TEXT + '\r\n'); return Promise.resolve(); }
    if (cmdName === 'cd') { return terminalCd(session, restArgs || '/work'); }
    if (cmdName === 'which') { terminalWhich(session, restArgs); return Promise.resolve(); }
    if (cmdName === 'chmod') { return terminalChmod(session, restArgs); }
    if (cmdName === 'sync') { return terminalSync(session, restArgs); }
    if (cmdName === 'ask-ai-chat') { return terminalAskAI(session, restArgs); }
    if ((cmdName === 'sqlitebrowser' || cmdName === 'sqlite-browser') && window.AiChatSqliteBrowser) { return terminalSqliteBrowser(session, shellSplitWords(restArgs)); }
    if (isYoctoCommand(cmdName)) { return window.AiChatTerminalYocto.run(cmdName, shellSplitWords(restArgs), terminalGitHost()).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'git' && window.AiChatTerminalGit) { return window.AiChatTerminalGit.run(shellSplitWords(restArgs), terminalGitHost()).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if ((cmdName === 'sqlite3' || cmdName === 'sqlite') && window.AiChatSqlite) {
      var sqliteWords = shellSplitWords(restArgs), sqliteScan = sqliteScanWords(sqliteWords);
      if (sqliteScan.ref || !sqliteScan.hasSql) { return terminalSqlite(session, sqliteWords); }
    }
    if (cmdName === 'curl') { return runCurl(session, restArgs).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'wget') { return runWget(session, restArgs).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'httping') { return runHttping(session, restArgs).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'sleep') { return runSleep(session, restArgs).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'gui') { return terminalGuiWait(session, restArgs).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'ssh') { return runSsh(session, restArgs, true).then(function (r) { if (!r.interactive) { writeNetworkResultToTerminal(session, r); } }); }
    if (cmdName === 'scp') { return runScp(session, restArgs, true).then(function (r) { writeNetworkResultToTerminal(session, r); }); }
    if (cmdName === 'sh' || cmdName === 'bash') {
      var scriptParts = restArgs.split(/\s+/).filter(Boolean);
      var scriptFile = scriptParts[0];
      if (!scriptFile) { session.term.write('usage: ' + cmdName + ' <script file> [args...]\r\n'); return Promise.resolve(); }
      return terminalRunScriptFile(session, scriptFile, scriptParts.slice(1).join(' '));
    }
    var binPathMatch = /^\/(?:usr\/)?bin\/([^/]+)$/.exec(cmdName);
    if (binPathMatch) {
      var knownName = binPathMatch[1];
      var isKnown = TERMINAL_SHELL_BUILTINS.indexOf(knownName) !== -1 || TERMINAL_BUSYBOX_APPLETS.indexOf(knownName) !== -1 || !!TERMINAL_PROGRAM_BUNDLES[knownName];
      if (isKnown) { return runTerminalCommand(session, knownName + (restArgs ? ' ' + restArgs : '')); }
    }
    if (cmdName.indexOf('/') !== -1) {
      return ensureBashWasmLoaded().then(function (runtime) {
        return ensureTerminalFsStore(session, runtime);
      }).then(function (fsStore) {
        var abs = resolvePath(session.cwd, cmdName);
        var exists = true;
        try { fsStore.statSync(abs); } catch (e) { exists = false; }
        if (!exists) { session.term.write('\x1b[31mbash: ' + cmdName + ': no such file\x1b[0m\r\n'); return; }
        if (!session.execMarks || !session.execMarks[abs]) {
          session.term.write('\x1b[31mbash: ' + cmdName + ': permission denied (chmod +x first)\x1b[0m\r\n');
          return;
        }
        return terminalRunScriptFile(session, cmdName, restArgs);
      }, function (err) { session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n'); });
    }
    if (cmdName === 'time') {
      if (!restArgs) { session.term.write('usage: time <command...>\r\n'); return Promise.resolve(); }
      var startedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      return runTerminalCommand(session, restArgs).then(function () {
        var elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
        var totalSeconds = elapsedMs / 1000;
        var mins = Math.floor(totalSeconds / 60);
        var secs = (totalSeconds - mins * 60).toFixed(3);
        session.term.write('\r\n\x1b[90mreal\t' + mins + 'm' + secs + 's\r\nuser\t0m0.000s\r\nsys\t0m0.000s\x1b[0m\r\n');
      });
    }

    return ensureTerminalProgramLoaded(cmdName).then(function (bundleMod) {
      if (bundleMod) { return runTerminalProgramBundle(session, bundleMod, cmdName, restArgs); }
      return runTerminalShellLine(session, trimmed);
    }, function (err) {
      session.term.write('\x1b[31m' + cmdName + ': bundle failed to load: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
    });
  }

  // ============================================================
  // §7.3 Program bundle execution -- ported ctx contract verbatim.
  // ============================================================
  function runTerminalProgramBundle(session, mod, name, argsText) {
    var keyQueue = [];
    var keyWaiters = [];
    var program = {
      feed: function (data) {
        if (keyWaiters.length) { keyWaiters.shift()(data); } else { keyQueue.push(data); }
      }
    };
    session.activeProgram = program;
    var ctx = {
      write: function (text) { session.term.write(String(text).replace(/\n/g, '\r\n')); },
      readKey: function () {
        return new Promise(function (resolve) {
          if (keyQueue.length) { resolve(keyQueue.shift()); } else { keyWaiters.push(resolve); }
        });
      },
      fs: function () { return ensureBashWasmLoaded().then(function (runtime) { return ensureTerminalFsStore(session, runtime); }); },
      cwd: session.cwd,
      args: String(argsText || '').trim().split(/\s+/).filter(Boolean),
      cols: session.term.cols, rows: session.term.rows,
      name: name,
      runShell: function (line) { return runShellForProgram(session, line); }
    };
    return Promise.resolve(mod.run(ctx)).catch(function (err) {
      session.term.write('\x1b[31m' + name + ': ' + String((err && err.message) || err) + '\x1b[0m\r\n');
    }).then(function () { session.activeProgram = null; });
  }

  // ============================================================
  // §5.2 / keyboard input -- ported verbatim (line editing, history, tab
  // complete, all control-key handling).
  // ============================================================
  // where the cursor is after `text` was written from column 0 of a terminal `cols` wide: a full last column
  // keeps the cursor on its row until the next character, and a wide character never splits over two rows
  function terminalLineEnd(text, cols) {
    var row = 0, col = 0;
    var chars = Array.from(String(text).replace(/\x1b\[[0-9;]*m/g, ''));
    for (var i = 0; i < chars.length; i++) {
      var c = chars[i].codePointAt(0), w = 1;
      if ((c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0xfe00 && c <= 0xfe0f)) { w = 0; }
      else if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)) { w = 2; }
      if (col + w > cols) { row++; col = 0; }
      col += w;
    }
    return { row: row, col: col };
  }

  // the input line may be longer than one row: go back up to the row the prompt starts on, clear from there and
  // write it again. session.drawnRow is how far below that row the cursor was left.
  function redrawLine(session) {
    var line = session.line;
    var cursorPos = Math.max(0, Math.min(line.length, session.cursorPos));
    var cols = (session.term && session.term.cols) || 80;
    var prompt = promptText(session);
    var out = (session.drawnRow > 0 ? '\x1b[' + session.drawnRow + 'A' : '') + '\r\x1b[J' + prompt + line;
    var end = terminalLineEnd(prompt + line, cols);
    if (end.col >= cols) { out += '\r\n'; end = { row: end.row + 1, col: 0 }; }
    var at = terminalLineEnd(prompt + line.slice(0, cursorPos), cols);
    if (at.col >= cols) { at = { row: at.row + 1, col: 0 }; }
    if (cursorPos < line.length) {
      if (end.row > at.row) { out += '\x1b[' + (end.row - at.row) + 'A'; }
      out += '\r' + (at.col ? '\x1b[' + at.col + 'C' : '');
    }
    session.drawnRow = at.row;
    session.term.write(out);
  }

  // before something is printed under the input line: take the cursor past its last row
  function leaveLine(session) {
    if (session.cursorPos < session.line.length) { session.cursorPos = session.line.length; redrawLine(session); }
    session.drawnRow = 0;
  }

  function setLine(session, newLine) {
    session.line = newLine;
    session.cursorPos = newLine.length;
    redrawLine(session);
  }

  function longestCommonPrefix(strings) {
    if (!strings.length) { return ''; }
    var prefix = strings[0];
    strings.slice(1).forEach(function (s) {
      while (prefix && s.indexOf(prefix) !== 0) { prefix = prefix.slice(0, -1); }
    });
    return prefix;
  }

  // ============================================================
  // Colours, ls and Tab completion (ported from floating-assistant.js ee5fc0303 /
  // df70eb462): ls colours (dirs blue, executables green, archives red), ll/la/l,
  // `~` and `~/` meaning /work, and Tab completion of any file.
  // ============================================================

  // `~` and `~/...` mean the sandbox home (/work), like bash with HOME=/work.
  function terminalExpandTilde(word) {
    var w = String(word || '');
    if (w === '~' || w === '~/') { return '/work/'; }
    if (w.indexOf('~/') === 0) { return '/work/' + w.slice(2); }
    return w;
  }

  // Name colours, the same as Ubuntu's dircolors defaults: directories bold blue,
  // executables bold green, archives bold red, images/audio/video bold magenta.
  function terminalNameColor(name, isDir, isExec) {
    if (isDir) { return '01;34'; }
    if (isExec) { return '01;32'; }
    if (/\.(tar|tgz|gz|bz2|xz|zip|7z|rar|zst|lz4|deb|rpm|jar)$/i.test(name)) { return '01;31'; }
    if (/\.(jpe?g|png|gif|bmp|svg|webp|ico|mp3|wav|ogg|flac|mid|midi|mp4|mkv|webm|avi|mov)$/i.test(name)) { return '01;35'; }
    return '';
  }
  function terminalLpad(text, n, ch) { var t = String(text); while (t.length < n) { t = ch + t; } return t; }
  function terminalPaint(name, color) { return color ? '\x1b[' + color + 'm' + name + '\x1b[0m' : name; }

  // Display width: CJK and other wide characters count as 2 columns.
  function terminalDispWidth(str) {
    var w = 0, chars = Array.from(String(str));
    for (var i = 0; i < chars.length; i++) {
      var c = chars[i].codePointAt(0);
      w += (c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x20000)) ? 2 : 1;
    }
    return w;
  }

  // Lays items out in columns, top to bottom then left to right, like ls in a terminal.
  // items: [{plain, shown}] where plain is the text without colour codes.
  function terminalFormatColumns(items, width) {
    if (!items.length) { return ''; }
    var w = items.map(function (i) { return terminalDispWidth(i.plain); });
    var best = 1, colW = [Math.max.apply(null, w)];
    for (var c = Math.min(items.length, Math.max(1, Math.floor(width / 3))); c >= 1; c--) {
      var rows = Math.ceil(items.length / c), cw = [];
      for (var k = 0; k < c; k++) {
        var m = 0;
        for (var r = 0; r < rows; r++) { var idx = k * rows + r; if (idx < items.length) { m = Math.max(m, w[idx]); } }
        cw.push(m);
      }
      if (cw.reduce(function (x, y) { return x + y; }, 0) + 2 * (c - 1) <= width) { best = c; colW = cw; break; }
    }
    var nrows = Math.ceil(items.length / best), out = [];
    for (var row = 0; row < nrows; row++) {
      var ln = '';
      for (var col = 0; col < best; col++) {
        var at = col * nrows + row;
        if (at >= items.length) { break; }
        var last = (col + 1) * nrows + row >= items.length;
        ln += items[at].shown + (last ? '' : new Array(colW[col] - w[at] + 3).join(' '));
      }
      out.push(ln);
    }
    return out.join('\r\n');
  }

  // Escapes a completed name for the command line. Inside quotes only the quote's own
  // specials are escaped; outside, anything that is not a plain name character gets a backslash.
  // A leading ~ is kept, so the typed home shorthand stays typed.
  function terminalEscapeWord(t, quote) {
    if (quote === "'") { return t.replace(/'/g, "'\\''"); }
    if (quote === '"') { return t.replace(/(["$`\\])/g, '\\$1'); }
    return t.replace(/[^A-Za-z0-9_\-.\/~:@%+,=\u0080-￿]/g, '\\$&');
  }

  // The word before the cursor: where it starts, its text with quotes and escapes removed,
  // whether it sits inside a quote, whether it is in command-name position, and the command
  // it belongs to (for cd, which completes directories only).
  function terminalCompleteContext(line, pos) {
    var quote = null, wordStart = -1, buf = '', cmdPos = true, cmdWord = '', afterRedirect = false;
    var PREFIX_CMDS = { sudo: 1, time: 1, env: 1, exec: 1, nohup: 1, then: 1, 'do': 1, 'else': 1, elif: 1, 'if': 1, 'while': 1, until: 1, '!': 1, xargs: 1 };
    function finish() {
      if (wordStart < 0) { return; }
      if (afterRedirect) { afterRedirect = false; }
      else if (cmdPos) { if (!PREFIX_CMDS.hasOwnProperty(buf)) { cmdPos = false; cmdWord = buf; } }
      wordStart = -1; buf = '';
    }
    for (var i = 0; i < pos; i++) {
      var c = line.charAt(i);
      if (quote) {
        if (c === quote) { quote = null; continue; }
        if (quote === '"' && c === '\\' && i + 1 < pos) { buf += line.charAt(++i); continue; }
        buf += c; continue;
      }
      if (c === '\\') { if (wordStart < 0) { wordStart = i; } if (i + 1 < pos) { buf += line.charAt(++i); } continue; }
      if (c === "'" || c === '"') { if (wordStart < 0) { wordStart = i; } quote = c; continue; }
      if (/\s/.test(c)) { finish(); continue; }
      if (c === '|' || c === ';' || c === '&' || c === '(' || c === '`') { finish(); cmdPos = true; cmdWord = ''; afterRedirect = false; continue; }
      if (c === '<' || c === '>') { finish(); afterRedirect = true; continue; }
      if (wordStart < 0) { wordStart = i; }
      buf += c;
    }
    var start = wordStart < 0 ? pos : wordStart;
    return {
      start: start, text: buf, quote: quote, cmdPos: cmdPos && !afterRedirect,
      dirsOnly: !cmdPos && /^(cd|pushd|rmdir)$/.test(cmdWord)
    };
  }

  // Program-ness of a file. The sandbox fs keeps no exec bits, so a file counts as
  // executable when: chmod +x marked it (session.execMarks, set by chmod), the fs reports
  // a mode with any x bit, or its first bytes are a program magic (\x7fELF, or \0asm for the
  // wasm that clang and lli produce). The magic read is cached per path, size and mtime.
  var terminalMagicCache = {};
  function terminalLooksExecutable(fsStore, abs, st) {
    if (!st || !(st.size >= 4)) { return false; }
    var key = abs + '\u0000' + st.size + '\u0000' + (st.mtimeMs || 0);
    if (terminalMagicCache.hasOwnProperty(key)) { return terminalMagicCache[key]; }
    var head = new Uint8Array(4), hit = false;
    try {
      fsStore.readSync(abs, head, 0, 4);
      hit = (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) ||
            (head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d);
    } catch (e) { hit = false; }
    terminalMagicCache[key] = hit;
    return hit;
  }

  // One path's facts for ls and completion, or null when the path does not exist.
  function terminalEntryInfo(session, fsStore, abs) {
    var st;
    try { st = fsStore.statSync(abs); } catch (e) { return null; }
    var mode = st.mode || 0;
    var isDir = (mode & 0o170000) === 0o040000;
    var isExec = !isDir && !!((session.execMarks && session.execMarks[abs]) || (mode & 0o111) || terminalLooksExecutable(fsStore, abs, st));
    return { isDir: isDir, isExec: isExec, mode: mode, size: st.size || 0, mtime: st.mtimeMs || 0 };
  }

  // Parses ls arguments. ls supports -a -A -l -F -1 -C -h -d -p and --color/--all/--human-readable.
  // Anything else (-R, -t, -S, shell operators...) returns null, and the caller runs busybox's ls as before.
  function terminalLsParse(argsText) {
    var s = String(argsText || '');
    if (/[|;&<>`$()]/.test(s)) { return null; }
    var o = { a: false, A: false, l: false, F: false, one: false, C: false, h: false, d: false, p: false, color: true };
    var paths = [], endOpts = false, words = shellSplitWords(s);
    for (var i = 0; i < words.length; i++) {
      var a = words[i];
      if (!endOpts && a === '--') { endOpts = true; continue; }
      if (!endOpts && a.indexOf('--') === 0) {
        if (/^--color(=(auto|always|tty|yes|force|if-tty))?$/.test(a)) { o.color = true; }
        else if (/^--color=(never|no|none)$/.test(a)) { o.color = false; }
        else if (a === '--all') { o.a = true; }
        else if (a === '--almost-all') { o.A = true; }
        else if (a === '--human-readable') { o.h = true; }
        else { return null; }
        continue;
      }
      if (!endOpts && a.length > 1 && a.charAt(0) === '-') {
        for (var k = 1; k < a.length; k++) {
          var ch = a.charAt(k);
          if (ch === '1') { o.one = true; } else if ('aAlFChdp'.indexOf(ch) !== -1) { o[ch] = true; } else { return null; }
        }
        continue;
      }
      paths.push(a);
    }
    if (o.l) { o.C = false; }
    return { o: o, paths: paths };
  }

  // Runs ls itself (colours, columns, -l, -F, -d ...) on the sandbox fs.
  // Resolves to nothing; prints the listing or the error to the terminal.
  function terminalLs(session, parsed) {
    var o = parsed.o;
    var targets = parsed.paths.length ? parsed.paths : ['.'];
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime);
    }).then(function (fsStore) {
      var cols = (session.term && session.term.cols) || 80;
      var paint = function (n, info) { return o.color ? terminalPaint(n, terminalNameColor(n, info.isDir, info.isExec)) : n; };
      var mark = function (info) { return o.F ? (info.isDir ? '/' : (info.isExec ? '*' : '')) : (o.p && info.isDir ? '/' : ''); };
      var sizeText = function (n) {
        if (!o.h || n < 1024) { return String(n); }
        var u = 'KMGT', v = n, idx = -1;
        do { v /= 1024; idx++; } while (v >= 1024 && idx < 3);
        return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + u.charAt(idx);
      };
      var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      var dateText = function (ms) {
        var d = new Date(ms || Date.now());
        return MON[d.getMonth()] + ' ' + terminalLpad(String(d.getDate()), 2, ' ') + ' ' + terminalLpad(String(d.getHours()), 2, '0') + ':' + terminalLpad(String(d.getMinutes()), 2, '0');
      };
      var perm = function (info) { return (info.isDir ? 'd' : '-') + (info.isDir || info.isExec ? 'rwxr-xr-x' : 'rw-r--r--'); };
      var render = function (rows) {   // rows: [{name, info}]
        if (!rows.length) { return ''; }
        if (o.l) {
          var sw = Math.max.apply(null, rows.map(function (r) { return sizeText(r.info.size).length; }));
          return rows.map(function (r) {
            return perm(r.info) + ' 1 user user ' + terminalLpad(sizeText(r.info.size), sw, ' ') + ' ' + dateText(r.info.mtime) + ' ' + paint(r.name, r.info) + mark(r.info);
          }).join('\r\n');
        }
        if (o.one) {   // -1: one name per line, no columns
          return rows.map(function (r) { return paint(r.name, r.info) + mark(r.info); }).join('\r\n');
        }
        return terminalFormatColumns(rows.map(function (r) {
          return { plain: r.name + mark(r.info), shown: paint(r.name, r.info) + mark(r.info) };
        }), cols);
      };
      var byName = function (x, y) {
        var a = x.name.replace(/^\./, '').toLowerCase(), b = y.name.replace(/^\./, '').toLowerCase();
        if (a !== b) { return a < b ? -1 : 1; }
        return x.name < y.name ? -1 : (x.name > y.name ? 1 : 0);
      };
      var files = [], dirs = [];
      targets.forEach(function (t) {
        var abs = resolvePath(session.cwd, terminalExpandTilde(t));
        var info = terminalEntryInfo(session, fsStore, abs);
        if (!info) { session.term.write('\x1b[31mls: ' + t + ': No such file or directory\x1b[0m\r\n'); return; }
        if (info.isDir && !o.d) { dirs.push({ t: t, abs: abs }); } else { files.push({ name: t, info: info }); }
      });
      var blocks = [];
      if (files.length) { blocks.push(render(files.sort(byName))); }
      dirs.sort(function (x, y) { return byName({ name: x.t }, { name: y.t }); }).forEach(function (d) {
        var names;
        try { names = fsStore.readdirSync(d.abs); } catch (e) { session.term.write('\x1b[31mls: ' + d.t + ': cannot open directory\x1b[0m\r\n'); return; }
        if (!(o.a || o.A)) { names = names.filter(function (n) { return n.charAt(0) !== '.'; }); }
        names = names.slice();
        if (o.a) { names.push('.', '..'); }
        var rows = names.map(function (name) {
          var p = name === '.' ? d.abs : (name === '..' ? resolvePath(d.abs, '..') : (d.abs === '/' ? '' : d.abs) + '/' + name);
          return { name: name, info: terminalEntryInfo(session, fsStore, p) || { isDir: false, isExec: false, size: 0, mtime: 0 } };
        }).sort(byName);
        var body = render(rows);
        blocks.push((targets.length > 1 ? d.t + ':' + (body ? '\r\n' : '') : '') + body);
      });
      var text = blocks.filter(function (b) { return b !== ''; }).join('\r\n\r\n');
      if (text) { session.term.write(text + '\r\n'); }
    }, function (err) {
      session.term.write('\x1b[31m' + String((err && err.message) || err) + '\x1b[0m\r\n');
    });
  }

  // Tab: completes the word before the cursor. Command names at the start of a command
  // (builtins, busybox applets, program bundles incl. clang and make, sandbox commands, ll/la/l);
  // any file in the directory otherwise (./ ~ / and absolute paths, quotes and escapes,
  // cd/pushd/rmdir only directories, dotfiles only when the word starts with a dot).
  // One match completes it in full; several complete the common prefix, or list them
  // (directories blue, executables green) when nothing more can be completed.
  function handleTabComplete(session) {
    var line = session.line;
    var pos = Math.max(0, Math.min(line.length, session.cursorPos));
    var cx = terminalCompleteContext(line, pos);
    var text = cx.text;
    var typedDir = '', namePrefix = text, namesPromise;
    if (cx.cmdPos && text.indexOf('/') === -1 && text.charAt(0) !== '~') {
      var candidates = TERMINAL_SHELL_BUILTINS.concat(TERMINAL_BUSYBOX_APPLETS, ['ll', 'la', 'l'],
        Object.keys(TERMINAL_PROGRAM_BUNDLES), Object.keys(SANDBOX_COMMAND_REGISTRY));
      var uniq = candidates.filter(function (c, i) { return candidates.indexOf(c) === i && c.indexOf(text) === 0; }).sort();
      namesPromise = Promise.resolve(uniq.map(function (name) { return { name: name, isDir: false, isExec: true, cmd: true }; }));
    } else if (text === '~') {
      namePrefix = '~';
      namesPromise = Promise.resolve([{ name: '~', isDir: true, isExec: false }]);
    } else {
      var slash = text.lastIndexOf('/');
      typedDir = slash === -1 ? '' : text.slice(0, slash + 1);
      namePrefix = slash === -1 ? text : text.slice(slash + 1);
      var absDir = resolvePath(session.cwd, terminalExpandTilde(typedDir) || '.');
      var wantDot = namePrefix.charAt(0) === '.';
      namesPromise = ensureBashWasmLoaded().then(function (runtime) {
        return ensureTerminalFsStore(session, runtime);
      }).then(function (fsStore) {
        var entries;
        try { entries = fsStore.readdirSync(absDir); } catch (e) { entries = []; }
        var base = absDir === '/' ? '' : absDir;
        var names = entries.filter(function (n) { return n.indexOf(namePrefix) === 0 && (wantDot || n.charAt(0) !== '.'); }).sort().map(function (name) {
          var info = terminalEntryInfo(session, fsStore, base + '/' + name) || { isDir: false, isExec: false };
          return { name: name, isDir: info.isDir, isExec: info.isExec };
        });
        return cx.dirsOnly ? names.filter(function (n) { return n.isDir; }) : names;
      }, function () { return []; });
    }
    return namesPromise.then(function (names) {
      if (!names.length) { return; }
      var common = longestCommonPrefix(names.map(function (n) { return n.name; }));
      var single = names.length === 1 ? names[0] : null;
      var advance = common.length > namePrefix.length || (single && single.name === common);
      if (!advance) {
        var items = names.map(function (n) {
          return {
            plain: n.name + (n.isDir ? '/' : ''),
            shown: terminalPaint(n.name, n.cmd ? '' : terminalNameColor(n.name, n.isDir, n.isExec)) + (n.isDir ? '/' : '')
          };
        });
        var was = session.cursorPos;
        leaveLine(session);
        session.cursorPos = was;
        session.term.write('\r\n' + terminalFormatColumns(items, (session.term && session.term.cols) || 80) + '\r\n');
        redrawLine(session);
        return;
      }
      var tail = line.slice(pos);
      var suffix = '';
      if (single) { suffix = single.isDir ? '/' : (cx.quote || '') + (tail.charAt(0) === ' ' ? '' : ' '); }
      var head = line.slice(0, cx.start) + (cx.quote || '');
      var inserted = head + terminalEscapeWord(typedDir + common, cx.quote) + suffix;
      session.line = inserted + tail;
      session.cursorPos = inserted.length;
      redrawLine(session);
    });
  }

  function handleTerminalInput(session, data) {
    session.lastActiveAt = Date.now();
    if (session.remotePty) { forwardToRemotePty(session, data); return; }
    if (session.activeProgram) { session.activeProgram.feed(data); return; }
    if (session._stdinWait) { session._stdinWait.feed(data); return; } // python's input() is reading a line: the keys go to it, even while busy
    if (session._stdinActive && data !== '\x03') { session._stdinRest = (session._stdinRest || '') + data; return; } // typed between two reads of a keyboard python run: kept for the next read
    if (session.busy && data !== '\x03') { return; }
    if (session.cursorPos == null) { session.cursorPos = session.line.length; }
    // a paste of several lines is typed line by line (so a pasted here-document or script block behaves like typing it)
    if (data.length > 1 && /[\r\n]/.test(data) && data.charAt(0) !== '\x1b') {
      var pieces = data.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n'), trailing = pieces[pieces.length - 1] === '';
      if (trailing) { pieces.pop(); }
      var feed = function (k) {
        if (k >= pieces.length) { return; }
        if (session.busy) { setTimeout(function () { feed(k); }, 40); return; }
        if (k < pieces.length - 1 || trailing) { handleTerminalInput(session, pieces[k]); handleTerminalInput(session, '\r'); } else { handleTerminalInput(session, pieces[k]); return; }
        feed(k + 1);
      };
      feed(0);
      return;
    }
    if (data === '\r') {
      leaveLine(session);
      session.term.write('\r\n');
      var line = session.line;
      session.line = ''; session.cursorPos = 0;
      // a here-document being typed: lines are collected up to its delimiter, then the whole block runs at once
      if (session.heredocBuf) {
        session.heredocBuf.lines.push(line);
        var want = session.heredocBuf.tags, first = want[0];
        var done = (first.strip ? line.replace(/^\t+/, '') : line) === first.tag;
        if (done) { want.shift(); }
        if (want.length) { session.term.write('> '); return; }
        line = session.heredocBuf.lines.join('\n'); session.heredocBuf = null;
      } else if (line.indexOf('<<') >= 0) {
        var hs = lineHeredocs(line);
        if (hs.length) { session.heredocBuf = { lines: [line], tags: hs.map(function (h) { return { tag: h.tag, strip: h.strip }; }) }; session.heredocBuf.tags.forEach(function (t) { t.strip = !!t.strip; }); session.term.write('> '); session.history.push(line); return; }
      }
      if (line.trim()) { session.history.push(line); }
      session.historyIndex = session.history.length;
      session._sigint = false; // a Ctrl+C of an earlier command does not reach this one
      session.busy = true;
      if (session.repl) {
        session.repl.line(line).then(function () { session.busy = false; writePrompt(session); return persistSnapshot(session); });
        return;
      }
      withHooks(session, line, function () { return runTerminalCommand(session, line); }).catch(function (err) {
        session.term.write('\x1b[31mcommand failed: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
      }).then(function () {
        session.busy = false;
        if (!session.activeProgram && !session.remotePty) { writePrompt(session); }
        return persistSnapshot(session);
      });
      return;
    }
    if (data === '\x7f' || data === '\b') {
      if (session.cursorPos > 0) {
        session.line = session.line.slice(0, session.cursorPos - 1) + session.line.slice(session.cursorPos);
        session.cursorPos--;
        redrawLine(session);
      }
      return;
    }
    if (data === '\x1b[3~') {
      if (session.cursorPos < session.line.length) {
        session.line = session.line.slice(0, session.cursorPos) + session.line.slice(session.cursorPos + 1);
        redrawLine(session);
      }
      return;
    }
    if (data === '\x04' && session.repl && !session.line) {      // Ctrl-D at an empty interactive sqlite3 prompt: end of input
      session.busy = true;
      session.repl.end().then(function () { session.busy = false; session.term.write('\r\n'); writePrompt(session); return persistSnapshot(session); });
      return;
    }
    if (data === '\x03') {
      if (!session.busy) { leaveLine(session); }
      session.drawnRow = 0;
      session.term.write('^C');
      session.line = ''; session.cursorPos = 0;
      if (session.repl) { session.repl.cancel(); session.term.write('\r\n'); }
      if (session.busy) { // the running command's waits end with 130 (see terminalRegisterAbort); its end writes the prompt, so only a newline now
        terminalInterrupt(session);
        session.term.write(session.repl ? '' : '\r\n');
        if (session.repl) { writePrompt(session); }
        return;
      }
      writePrompt(session);
      return;
    }
    if (data === '\x1b[A') {
      if (session.historyIndex > 0) { session.historyIndex--; setLine(session, session.history[session.historyIndex]); }
      return;
    }
    if (data === '\x1b[B') {
      if (session.historyIndex < session.history.length) {
        session.historyIndex++;
        setLine(session, session.historyIndex === session.history.length ? '' : session.history[session.historyIndex]);
      }
      return;
    }
    if (data === '\x1b[D') { if (session.cursorPos > 0) { session.cursorPos--; redrawLine(session); } return; }
    if (data === '\x1b[C') { if (session.cursorPos < session.line.length) { session.cursorPos++; redrawLine(session); } return; }
    if (data === '\x1b[H' || data === '\x1b[1~') { session.cursorPos = 0; redrawLine(session); return; }
    if (data === '\x1b[F' || data === '\x1b[4~') { session.cursorPos = session.line.length; redrawLine(session); return; }
    if (data === '\t') { handleTabComplete(session); return; }
    if (data.length && data.charCodeAt(0) < 32) { return; }
    session.line = session.line.slice(0, session.cursorPos) + data + session.line.slice(session.cursorPos);
    session.cursorPos += data.length;
    redrawLine(session);
  }

  // ============================================================
  // §15 Resource management policy -- ported verbatim. No Advance
  // Settings UI for this yet (phase 1) -- 'focus' is always used, matching
  // the reference's own default.
  // ============================================================
  function terminalSessionIsLive(session) {
    return session.hasFocus === true;
  }

  // ============================================================
  // §2.2 Mount -- builds the xterm.js Terminal + session object and wires
  // keyboard input. `savedText`, when given, is a localStorage-restored
  // screen snapshot replayed on top of a brand-new session (see the
  // reference's own explicit "no real process restore" design).
  // ============================================================
  // ============================================================
  // Separate (floating) terminal window -- a "⧉" button in the terminal's
  // top-right corner lifts the live terminal out of the conversation into
  // its own movable, resizable window that can also go real full screen
  // (the browser Fullscreen API); closing it puts the terminal back exactly
  // where it was. The SAME xterm instance and shell session are simply
  // re-parented (nothing is restarted), then re-fit to the new size.
  // ============================================================
  function refitTerminal(session) {
    try {
      if (!session || !session.fitAddon) { return; }
      session.fitAddon.fit();
      var cols = loadTerminalSettings().cols;
      if (cols > 0 && session.term.cols !== cols) { session.term.resize(cols, session.term.rows); }
    } catch (e) { /* best-effort -- a failed fit just keeps the previous grid */ }
  }

  // ============================================================
  // Appearance on already-open terminals. Configure > Terminal and the
  // right-click menu both reuse this: font family/size, scrollback, colour
  // theme and (if set) the fixed column count are pushed into the live
  // xterm instance, then the grid is re-fit.
  // ============================================================
  function applyTerminalAppearance(session, settings) {
    settings = settings || loadTerminalSettings();
    var term = session && session.term;
    if (!term) { return; }
    try {
      var theme = TERMINAL_THEME_PRESETS[settings.theme] || TERMINAL_THEME_PRESETS['black-white'];
      term.options.fontFamily = settings.fontFamily;
      term.options.fontSize = settings.fontSize;
      term.options.scrollback = settings.scrollback;
      term.options.theme = theme;
      if (session.container && theme.background) { session.container.style.background = theme.background; }
      refitTerminal(session);
    } catch (e) { /* a failed live update leaves the terminal as it was */ }
  }

  function applyTerminalAppearanceToAll(settings) {
    var sessions = getMountedSessions();
    sessions.forEach(function (sess) { applyTerminalAppearance(sess, settings); });
    return sessions.length;
  }

  // Copy text to the clipboard from a user gesture. navigator.clipboard is
  // missing on a non-secure origin (plain http, an address that is not
  // localhost) and it can refuse the write; then the copy used to vanish
  // without a word. Fallback: a hidden textarea + execCommand('copy'), which
  // still works there and runs inside the click. Resolves true when the text
  // reached the clipboard.
  function copyTextToClipboard(text) {
    function viaExecCommand() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
    // Non-secure context (window.isSecureContext false): skip the Clipboard
    // API even where the object exists, and go straight to the fallback.
    if (window.isSecureContext !== false && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return viaExecCommand(); });
    }
    return Promise.resolve(viaExecCommand());
  }

  // Short message at the bottom of the page (copy/paste failures; they used
  // to vanish silently). On <body>, so it shows in full screen and in the
  // floating window alike.
  function showTerminalToast(message) {
    var old = document.querySelector('.ai-terminal-toast');
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
    var el = document.createElement('div');
    el.className = 'ai-terminal-toast';
    el.setAttribute('role', 'status');
    el.textContent = message;
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:3300;max-width:80vw;padding:8px 14px;border-radius:4px;background:#333;color:#fff;font:13px/1.4 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35);pointer-events:none;';
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) { el.parentNode.removeChild(el); } }, 2500);
  }

  function copyTerminalSelection(text) {
    if (!text) { return; }
    copyTextToClipboard(text).then(function (ok) {
      if (!ok) { showTerminalToast(tlabel('copy_failed', 'Copy failed: the browser blocked writing to the clipboard')); }
    });
  }

  function closeTerminalContextMenu() {
    var old = document.querySelector('.ai-terminal-context-menu');
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
  }

  // Right-click menu on the terminal itself (Shift+right-click still opens
  // the browser's own menu): copy/paste, apply the saved appearance to this
  // terminal or to all of them, or pick a colour theme for this terminal.
  function openTerminalContextMenu(event, session) {
    event.preventDefault();
    closeTerminalContextMenu();
    var menu = document.createElement('div');
    menu.className = 'ai-terminal-context-menu';

    function addItem(label, handler, opts) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'ai-terminal-context-item' + (opts && opts.header ? ' ai-terminal-context-header' : '');
      item.textContent = label;
      if (opts && opts.disabled) { item.disabled = true; }
      item.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        closeTerminalContextMenu();
        if (handler) { handler(); }
      });
      menu.appendChild(item);
    }
    function addSeparator() {
      var hr = document.createElement('div');
      hr.className = 'ai-terminal-context-sep';
      menu.appendChild(hr);
    }

    var selection = session.term.getSelection ? session.term.getSelection() : '';
    addItem(tlabel('ctx_copy', 'Copy'), function () { copyTerminalSelection(selection); }, { disabled: !selection });
    addItem(tlabel('ctx_paste', 'Paste'), function () {
      // Reading the clipboard needs a secure context (https or localhost).
      // Where it is not available, focus the terminal and tell the user to
      // press Ctrl+V: the browser's own paste event reaches xterm there.
      var pasteHint = tlabel('paste_hint', 'Reading the clipboard is blocked on this page (it needs https or localhost). Click the terminal and press Ctrl+V.');
      function focusAndHint() {
        try { session.term.focus(); } catch (e) { /* no focus */ }
        showTerminalToast(pasteHint);
      }
      if (window.isSecureContext !== false && navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function (text) { if (text) { session.term.paste(text); } }, focusAndHint);
      } else {
        focusAndHint();
      }
    });
    addSeparator();
    addItem(tlabel('ctx_apply_saved', 'Apply saved appearance to this terminal'), function () { applyTerminalAppearance(session); });
    addItem(tlabel('ctx_apply_all', 'Apply saved appearance to all terminals'), function () { applyTerminalAppearanceToAll(); });
    addSeparator();
    addItem(tlabel('ctx_theme_heading', 'Apply theme to this terminal'), null, { header: true, disabled: true });
    [
      ['black-white', tlabel('theme_black_white', 'Black on white text')],
      ['white-black', tlabel('theme_white_black', 'White on black text')],
      ['ubuntu', tlabel('theme_ubuntu', 'Ubuntu')],
      ['powershell', tlabel('theme_powershell', 'PowerShell')]
    ].forEach(function (t) {
      addItem('   ' + t[1], function () {
        applyTerminalAppearance(session, Object.assign({}, loadTerminalSettings(), { theme: t[0] }));
      });
    });

    // Inside the floating window when there is one (full screen only shows
    // that element's subtree).
    var host = session.windowEl || document.body;
    host.appendChild(menu);
    var hostRect = host === document.body ? { left: 0, top: 0 } : host.getBoundingClientRect();
    var x = event.clientX - hostRect.left, y = event.clientY - hostRect.top;
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    var mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth) { menu.style.left = Math.max(0, x - (mr.right - window.innerWidth) - 4) + 'px'; }
    if (mr.bottom > window.innerHeight) { menu.style.top = Math.max(0, y - (mr.bottom - window.innerHeight) - 4) + 'px'; }

    setTimeout(function () {
      document.addEventListener('click', closeTerminalContextMenu, { once: true });
      document.addEventListener('keydown', function onKey(e) {
        if (e.key === 'Escape') { closeTerminalContextMenu(); }
        document.removeEventListener('keydown', onKey);
      });
    }, 0);
  }

  // A slim toolbar directly above the terminal (not overlaid on it -- a
  // button inside the terminal covered xterm's own scrollbar): file
  // transfer on the left, "open in a separate window" on the right.
  function addTerminalToolbar(container, session, name) {
    var bar = document.createElement('div');
    bar.className = 'ai-terminal-toolbar';

    var transferBtn = document.createElement('button');
    transferBtn.type = 'button';
    transferBtn.className = 'ai-terminal-toolbar-btn';
    transferBtn.textContent = tlabel('transfer_link', '🔀 Transfer files');
    transferBtn.addEventListener('click', function (e) {
      e.preventDefault();
      openTerminalTransferDialog(session);
    });

    var shareBtn = document.createElement('button');
    shareBtn.type = 'button';
    shareBtn.className = 'ai-terminal-toolbar-btn ai-terminal-share-btn';
    shareBtn.title = tlabel('share_title', 'Click to switch where terminal history is kept');
    shareBtn.addEventListener('click', function (e) {
      e.preventDefault();
      setTerminalShare(!isTerminalShared());
    });

    var spacer = document.createElement('span');
    spacer.className = 'ai-terminal-toolbar-spacer';

    var qemuConf = session.kind === 'qemu' ? window.AiChatQemuConf : null;   // its menu bar holds Transfer and Hibernate
    if (!qemuConf) { bar.appendChild(transferBtn); }
    if (session.kind !== 'qemu') { bar.appendChild(shareBtn); }
    bar.appendChild(spacer);
    if (session.kind === 'qemu' && !qemuConf) { bar.appendChild(buildQemuHibernateMenu(session)); }
    bar.appendChild(buildTerminalExportMenu(container, name, 'ai-terminal-toolbar-btn'));
    if (container.parentNode) { container.parentNode.insertBefore(bar, container); }
    session.toolbarEl = bar;
    attachTerminalWindow(container, bar, session, name);
    if (qemuConf && container.parentNode) { container.parentNode.insertBefore(qemuConf.menuBar(session), container); }
    refreshTerminalShareUi();
    return bar;
  }

  // The terminal is a viewer like the others (AiChatWindow, ai_chat_window.js): it lives in the conversation, "⬈" pops it out as a movable / resizable window (the SAME element, so the shell and xterm
  // keep running), "▢" maximizes, "⤓" docks it back; the mode and the window geometry are remembered per terminal and restored after a refresh. The toolbar and the xterm host are wrapped in one root.
  function attachTerminalWindow(container, bar, session, name) {
    if (!window.AiChatWindow || !container.parentNode) { return; }
    var parent = container.parentNode, root = document.createElement('div');
    root.className = 'ai-terminal-root';
    parent.insertBefore(root, bar);
    root.appendChild(bar);
    root.appendChild(container);
    var refitTimer = null;
    function scheduleRefit() { if (refitTimer) { clearTimeout(refitTimer); } refitTimer = setTimeout(function () { refitTimer = null; refitTerminal(session); }, 60); }
    session.win = window.AiChatWindow.attach(root, {
      key: 'terminal-' + (session.id || name), title: '🖥 ' + name, bar: bar, body: container, minW: 420, minH: 260,
      onChange: function (mode) {
        session.windowEl = mode === 'docked' ? null : root;      // dialogs and the context menu open INSIDE the window (a fixed element shows only its own subtree)
        scheduleRefit();
        if (mode !== 'docked') { setTimeout(function () { try { session.term.focus(); } catch (e) { /* ignore */ } }, 80); }
      }
    });
    if (window.ResizeObserver) { new ResizeObserver(scheduleRefit).observe(container); }
  }

  // ============================================================
  // QEMU terminal -- a real emulated machine (qemu-wasm: QEMU compiled to
  // WebAssembly) whose serial console IS this terminal. The ENTIRE
  // emulation runs in this browser tab (wasm + pthread workers); the server
  // only hands out the static .wasm/.js/.data files, it executes nothing.
  // Needs a cross-origin-isolated page (SharedArrayBuffer), which the AI
  // Chat page is (see AiChatController#set_cross_origin_isolation_headers).
  //
  // qemu-wasm's emscripten Module is a page-global, so only ONE QEMU machine
  // can run per page load; a second request is refused with a clear message.
  // Reloading the page starts a fresh boot (hibernate/restore comes later).
  // ============================================================
  var QEMU_GUESTS = {
    'x86': {
      label: 'x86_64 Linux (Debian 12)', imageTag: 'debian-12-x86-9p-net-rng-d1g', tagShort: '9pnrd', net: true, dataDisk: true,
      packs: ['load-rom', 'load-kernel', 'load-initramfs', 'load-debian'],
      wasm: 'qemu-system-x86_64.wasm', tcache: 'tcache-terminal.bin',
      args: [
        // -cpu max: everything the emulator has (SSE4, AVX2, FMA, AES, SHA, GFNI, AVX-VNNI ...); hibernate images taken without it restore fine
        // family/model of qemu64: plain "max" says AMD family 6 (a 32-bit Athlon) and LLVM, so llvmpipe too, then refuses to make 64-bit code
        '-nographic', '-M', 'pc', '-cpu', 'max,family=15,model=107,stepping=1', '-m', '1G', '-smp', '2', '-accel', 'tcg,tb-size=500',
        '-L', '/pack-rom/',
        // Entropy: without it the guest's getrandom() blocks (TLS handshakes hang) -- see qemuGuestNetSetupCmd
        '-object', 'rng-builtin,id=rng0', '-device', 'virtio-rng-pci,rng=rng0',
        // Network: a virtio NIC whose other end is the in-browser c2w-net-proxy (HTTP/HTTPS through fetch()), see startQemuNet
        '-netdev', 'socket,id=vmnic,connect=localhost:8888', '-device', 'virtio-net-pci,netdev=vmnic',
        '-kernel', '/pack-kernel/vmlinuz-virt', '-initrd', '/pack-initramfs/initramfs-virt',
        // tsc=reliable: a late timer on a busy page made the kernel distrust the TSC and read the time from the emulated HPET, which is slow
        // mitigations ... stack_erasing: work against attackers inside the guest, which is the user's own. acpi=noirq: interrupt routing by
        // ACPI's byte code takes 1.5 s. nokaslr: the kernel's code is the same at each start
        '-append', 'console=ttyS0 noautodetect hostname=qemu tsc=reliable mitigations=off init_on_alloc=0 init_on_free=0 randomize_kstack_offset=off nowatchdog audit=0 sysctl.kernel.stack_erasing=0 acpi=noirq nokaslr',
        '-drive', 'id=root,file=/pack-debian/disk-rootfs.img,format=raw,if=none',
        '-device', 'virtio-blk-pci,drive=root',
        // 1 GiB writable data disk (guest /dev/vdb): the overlay's upper layer, see createQemuDataDisk
        '-drive', 'id=data,file=/disk/data.img,format=raw,if=none',
        '-device', 'virtio-blk-pci,drive=data',
        // Transfer area: the emscripten /share directory (the Transfer dialog reads/writes it from JS);
        // the guest mounts it on demand at /mnt/share (see qemuGuestShare*).
        '-virtfs', 'local,path=/share,mount_tag=share0,security_model=none,id=share0'
      ]
    }
  };

  // The same machine with a screen: XFCE and Mesa (llvmpipe) are a third disk over the Debian image (tools/qemu/desktop-img), the
  // picture is read out of the emulator's memory (ai_chat_qemu_desktop.js); the serial console stays a shell in the terminal.
  QEMU_GUESTS.desktop = (function (g) {
    var args = g.args.slice(), at = args.indexOf('-append') + 1;
    args.splice(args.indexOf('-nographic'), 1, '-display', 'none', '-serial', 'mon:stdio', '-vga', 'none', '-device', 'VGA,edid=on,xres=1280,yres=800', '-device', 'virtio-tablet-pci');
    at = args.indexOf('-append') + 1; args[at] += ' desktop';
    args[args.indexOf('-kernel') + 1] = '/pack-desktop/vmlinuz-desktop'; args[args.indexOf('-initrd') + 1] = '/pack-desktop/initrd-desktop';
    args.push('-drive', 'id=desk,file=/pack-desktop/desktop.img,format=raw,if=none', '-device', 'virtio-blk-pci,drive=desk');
    return { label: 'x86_64 Linux desktop (Debian 12, XFCE)', imageTag: 'debian-12-x86-desktop-1', tagShort: 'desk1', net: true, dataDisk: true, desktop: true,
      packs: ['load-rom', 'load-debian', 'load-desktop'], wasm: g.wasm, tcache: 'tcache-desktop.bin', args: args };
  })(QEMU_GUESTS.x86);

  // The one QEMU machine of this page (qemu-wasm's emscripten Module is a
  // page global). Every QEMU terminal window is a VIEW onto it: output is
  // mirrored to all of them, keystrokes go in from whichever one you type
  // in. After a hibernate the machine is gone (state 'hibernated') and a
  // Restore boots a new one from the saved state into the same views.
  var qemuMachine = null;
  window.__aiChatQemu = function () { return qemuMachine; }; // debugging handle
  var QEMU_STATES_KEY = 'redmine_ai_chat_qemu_states';
  var QEMU_FAP_DIR = 'qemu-hibernate';

  function qemuGuestFromName(name) {
    var m = /^qemu-(x86|desktop|aarch64|arm)(?:\b|-)/.exec(String(name || ''));
    return m ? m[1] : null;
  }

  function loadClassicScript(src) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement('script');
      el.src = src;
      el.onload = resolve;
      el.onerror = function () { reject(new Error('failed to load ' + src)); };
      document.head.appendChild(el);
    });
  }

  function qemuSay(machineOrViews, text, color) {
    var views = machineOrViews.views || machineOrViews;
    views.forEach(function (v) { v.term.write('\r\n\x1b[' + (color || '90') + 'm' + text + '\x1b[0m\r\n'); });
  }

  // Anything typed into the machine (also used to drive the QEMU monitor:
  // Ctrl-A c switches the serial console to the monitor and back).
  function qemuSend(machine, text) {
    // A window that joins while the machine is still booting has no pty yet.
    if (!machine || !machine.pty) { return; }
    machine.pty.master.ldisc.writeFromLower(text);
  }

  // Resolves when the monitor/console output (since `fromNow`) matches re.
  function qemuWaitFor(machine, re, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { drop(); reject(new Error('timed out waiting for ' + re)); }, timeoutMs || 20000);
      function check(tail) { if (re.test(tail)) { clearTimeout(timer); drop(); resolve(tail); } }
      function drop() { machine.listeners = machine.listeners.filter(function (f) { return f !== check; }); }
      machine.listeners.push(check);
      check(machine.tail);
    });
  }

  // ------------------------------------------------------------------
  // Compressed asset cache. The big static files (the .data packs and the
  // .wasm) are served gzip-compressed (<name>.gz, ~4x smaller), described by
  // qemu-assets.json ({files: {name: {size, gzSize, sha}}}). They are kept
  // COMPRESSED in this browser's IndexedDB (own database, so the LRU quota of
  // AiChatPersistentStorage never evicts them) and only decompressed in
  // memory right before boot, then handed to emscripten through
  // Module.getPreloadedPackage / Module.wasmBinary. If anything on that path
  // fails the file simply falls back to emscripten's normal download of the
  // uncompressed original.
  // ------------------------------------------------------------------
  var QEMU_ASSET_DB = 'AiChatQemuAssets';

  function qemuAssetDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(QEMU_ASSET_DB, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains('assets')) { req.result.createObjectStore('assets', { keyPath: 'name' }); }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('could not open IndexedDB')); };
    });
  }
  function qemuAssetGet(name) {
    return qemuAssetDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var r = db.transaction('assets', 'readonly').objectStore('assets').get(name);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }
  function qemuAssetPut(rec) {
    return qemuAssetDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('assets', 'readwrite');
        tx.objectStore('assets').put(rec);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error || new Error('could not store ' + rec.name)); };
        tx.onabort = tx.onerror;
      });
    });
  }

  // fetch() into one pre-sized buffer (no 2x concat peak), with progress.
  function fetchToBuffer(url, expectedSize, onProgress) {
    return fetch(url, { credentials: 'same-origin' }).then(function (resp) {
      if (!resp.ok) { throw new Error('HTTP ' + resp.status + ' for ' + url); }
      var total = expectedSize || Number(resp.headers.get('Content-Length')) || 0;
      var reader = resp.body.getReader();
      var buf = total ? new Uint8Array(total) : null, chunks = [], got = 0;
      function pump() {
        return reader.read().then(function (step) {
          if (step.done) {
            if (buf) { return got === total ? buf : buf.subarray(0, got); }
            var out = new Uint8Array(got), o = 0;
            chunks.forEach(function (c) { out.set(c, o); o += c.length; });
            return out;
          }
          if (buf && got + step.value.length <= total) { buf.set(step.value, got); } else {
            if (buf) { chunks = [buf.subarray(0, got)]; buf = null; }
            chunks.push(step.value);
          }
          got += step.value.length;
          if (onProgress) { onProgress(got, total); }
          return pump();
        });
      }
      return pump();
    });
  }

  // A large file in parts of 8 MB, three at a time, each tried up to four times: a proxy in front of Redmine may collect a whole
  // answer before it passes it on and give up on 100 MB. A server that does not know ranges answers 200: then the file in one piece.
  var QEMU_PART = 8 * 1048576;
  function fetchInParts(url, total, onProgress) {
    if (!total || total <= QEMU_PART) { return fetchToBuffer(url, total, onProgress); }
    var buf = new Uint8Array(total), parts = Math.ceil(total / QEMU_PART), next = 1, got = 0;
    function part(i, tries) {
      var from = i * QEMU_PART, to = Math.min(total, from + QEMU_PART), stop = new AbortController();
      return fetch(url, { credentials: 'same-origin', headers: { Range: 'bytes=' + from + '-' + (to - 1) }, signal: stop.signal }).then(function (resp) {
        if (resp.status === 200 && i === 0) { stop.abort(); return 'whole'; }
        if (resp.status !== 206) { throw new Error('HTTP ' + resp.status + ' for ' + url); }
        return resp.arrayBuffer().then(function (b) {
          if (b.byteLength !== to - from) { throw new Error('part ' + i + ' of ' + url + ' has ' + b.byteLength + ' bytes instead of ' + (to - from)); }
          buf.set(new Uint8Array(b), from); got += b.byteLength; if (onProgress) { onProgress(got, total); }
        });
      }).catch(function (e) {
        if (tries >= 4) { throw e; }
        return new Promise(function (r) { setTimeout(r, 700 * tries); }).then(function () { return part(i, tries + 1); });
      });
    }
    function line() { if (next >= parts) { return Promise.resolve(); } return part(next++, 1).then(line); }
    return part(0, 1).then(function (r) {
      if (r === 'whole') { return fetchToBuffer(url, total, onProgress); }
      return Promise.all([line(), line(), line()]).then(function () { return buf; });
    });
  }

  // Decompress gzip bytes into a buffer of the known raw size.
  function gunzipToBuffer(gzBytes, rawSize) {
    var reader = new Blob([gzBytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    var buf = rawSize ? new Uint8Array(rawSize) : null, chunks = [], got = 0;
    function pump() {
      return reader.read().then(function (step) {
        if (step.done) {
          if (buf) { return got === rawSize ? buf : buf.subarray(0, got); }
          var out = new Uint8Array(got), o = 0;
          chunks.forEach(function (c) { out.set(c, o); o += c.length; });
          return out;
        }
        if (buf && got + step.value.length <= rawSize) { buf.set(step.value, got); } else {
          if (buf) { chunks = [buf.subarray(0, got)]; buf = null; }
          chunks.push(step.value);
        }
        got += step.value.length;
        return pump();
      });
    }
    return pump();
  }

  function mb(n) { return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB'; }

  // -> Promise<ArrayBuffer-backed Uint8Array of the DECOMPRESSED file>, or rejects.
  function loadQemuAsset(base, name, entry, say) {
    var sig = entry ? entry.sha || (entry.size + ':' + entry.gzSize) : null;
    return qemuAssetGet(name).catch(function () { return null; }).then(function (rec) {
      if (rec && sig && rec.sig === sig) {
        say('unpacking ' + name + ' from browser storage (' + mb(rec.gz.byteLength) + ' compressed) ...');
        return gunzipToBuffer(new Uint8Array(rec.gz), rec.size);
      }
      var lastPct = -1;
      function progress(got, total) {
        var pct = total ? Math.floor(got * 10 / total) : -1;
        if (pct !== lastPct) { lastPct = pct; say('downloading ' + name + (entry ? '.gz' : '') + ' ' + (total ? Math.round(got * 100 / total) + '% of ' + mb(total) : mb(got)) + ' ...'); }
      }
      var gzPromise;
      if (entry) {
        gzPromise = fetchInParts(base + name + '.gz' + (entry.sha ? '?v=' + entry.sha : ''), entry.gzSize, progress).then(function (gz) {
          return gunzipToBuffer(gz, entry.size).then(function (raw) { return { gz: gz, raw: raw }; });
        });
      } else {
        // No compressed copy on the server: fetch the original and compress it here, once.
        gzPromise = fetchToBuffer(base + name, 0, progress).then(function (raw) {
          return gzipBytes(raw).then(function (gz) { return { gz: gz, raw: raw }; });
        });
      }
      return gzPromise.then(function (both) {
        var stored = { name: name, sig: sig || ('raw:' + both.raw.length), size: both.raw.length, gz: both.gz.buffer.slice(both.gz.byteOffset, both.gz.byteOffset + both.gz.byteLength), at: Date.now() };
        return (window.FaQemuLocal ? Promise.resolve() : qemuAssetPut(stored)).catch(function (e) {
          say('(could not keep ' + name + ' in browser storage: ' + String((e && e.message) || e) + ')', '33');
        }).then(function () { return both.raw; });
      });
    });
  }

  // -> Promise<{fileName: Uint8Array}> (a file that fails is left out so emscripten downloads the original).
  function loadQemuAssets(base, names, say) {
    var out = {};
    if (!window.indexedDB || typeof DecompressionStream === 'undefined') { return Promise.resolve(out); }
    try { if (navigator.storage && navigator.storage.persist) { navigator.storage.persist(); } } catch (e) { /* best effort */ }
    return fetch(base + 'qemu-assets.json', { cache: 'no-cache', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      .then(function (manifest) {
        var files = (manifest && manifest.files) || {};
        if (manifest && manifest.version) { out['@version'] = String(manifest.version); }
        out['@files'] = files;
        var chain = Promise.resolve();
        names.forEach(function (name) {
          chain = chain.then(function () {
            // translations made for another build of the emulator are of no use
            var tcache = /^tcache-/.test(name);
            if (tcache && !(files[name] && files[name].qemu === manifest.version)) { return null; }
            return loadQemuAsset(base, name, files[name] || null, say).then(function (raw) { out[name] = raw; }, function (err) {
              // four tries were not enough: the larger original would fail the same way, and the machine then waits for ever without a word
              if (files[name] && /\.data$/.test(name)) { throw new Error('downloading ' + name + ' failed (' + String((err && err.message) || err) + '). Check the connection and try again; what is complete is kept.'); }
              if (tcache) { say('could not load ' + name + ' (' + String((err && err.message) || err) + ') -- the machine starts without it, more slowly', '33'); return; }
              say('could not prepare ' + name + ' (' + String((err && err.message) || err) + ') -- downloading the original instead', '33');
            });
          });
        });
        return chain;
      }).then(function () { return out; });
  }

  // ------------------------------------------------------------------
  // The guest's 1 GiB data disk. It lives in the emscripten MEMFS as one
  // 1 GiB file that is only really committed where the guest writes (a fresh
  // zero-filled ArrayBuffer is lazily backed by the OS). It starts from a
  // pre-formatted empty ext4 (assets/qemu/disk-data-base.bin) and is saved /
  // restored as a *sparse blob* -- only the non-zero 64 KiB chunks:
  //   'AQDK' | u32 chunk | u32 disk bytes | u32 count | u32 index[count] | chunk data
  // ------------------------------------------------------------------
  var QEMU_DISK_PATH = '/disk/data.img';
  var QEMU_DISK_CHUNK = 65536;

  function createQemuDataDisk(FS, blob) {
    try { FS.mkdir('/disk'); } catch (e) { /* exists */ }
    var dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    if (String.fromCharCode(blob[0], blob[1], blob[2], blob[3]) !== 'AQDK') { throw new Error('the data disk image is not valid'); }
    var chunk = dv.getUint32(4, true), size = dv.getUint32(8, true), count = dv.getUint32(12, true);
    FS.writeFile(QEMU_DISK_PATH, new Uint8Array(0));
    if (size <= 1073741824) { FS.truncate(QEMU_DISK_PATH, size); } else {
      var node = FS.lookupPath(QEMU_DISK_PATH).node;   // an ArrayBuffer of its own ends below 2 GB, a wasm memory (pages of 64 KiB) does not
      node.contents = new Uint8Array(new WebAssembly.Memory({ initial: size / 65536 }).buffer); node.usedBytes = size;
    }
    var stream = FS.open(QEMU_DISK_PATH, 'r+');
    var dataAt = 16 + count * 4;
    for (var i = 0; i < count; i++) {
      var idx = dv.getUint32(16 + i * 4, true);
      FS.write(stream, blob, dataAt + i * chunk, chunk, idx * chunk);
    }
    FS.close(stream);
  }

  function encodeQemuDataDisk(FS) {
    var contents = FS.lookupPath(QEMU_DISK_PATH).node.contents;
    var chunk = QEMU_DISK_CHUNK, total = Math.floor(contents.length / chunk), words = chunk / 4;
    var u32 = new Uint32Array(contents.buffer, contents.byteOffset, contents.length / 4);
    var used = [];
    for (var c = 0; c < total; c++) {
      var base = c * words;
      for (var w = 0; w < words; w++) { if (u32[base + w] !== 0) { used.push(c); break; } }
    }
    var out = new Uint8Array(16 + used.length * 4 + used.length * chunk);
    var dv = new DataView(out.buffer);
    out.set([65, 81, 68, 75], 0); // AQDK
    dv.setUint32(4, chunk, true); dv.setUint32(8, contents.length, true); dv.setUint32(12, used.length, true);
    for (var i = 0; i < used.length; i++) {
      dv.setUint32(16 + i * 4, used[i], true);
      out.set(contents.subarray(used[i] * chunk, (used[i] + 1) * chunk), 16 + used.length * 4 + i * chunk);
    }
    return out;
  }

  // Hibernate image = 'AQS1' | u32 disk blob length | disk blob | machine state
  //   or, of a machine with swap, 'AQS2' | u32 disk blob length | u32 swap MiB | u32 swap blob length | disk blob | swap blob | machine state.
  function wrapQemuHibernate(diskBlob, stateParts, swapBytes, swapBlob) {
    var head = new Uint8Array(swapBytes ? 16 : 8), dv = new DataView(head.buffer);
    head.set([65, 81, 83, swapBytes ? 50 : 49], 0);
    dv.setUint32(4, diskBlob.length, true);
    if (!swapBytes) { return [head, diskBlob].concat(stateParts); }
    dv.setUint32(8, swapBytes / 1048576, true); dv.setUint32(12, swapBlob.length, true);
    return [head, diskBlob, swapBlob].concat(stateParts);
  }
  function unwrapQemuHibernate(raw) {
    var v = raw.length > 16 && raw[0] === 65 && raw[1] === 81 && raw[2] === 83 ? raw[3] - 48 : 0;
    if (v !== 1 && v !== 2) { return { disk: null, vm: raw, swap: null }; }
    var dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), at = v === 2 ? 16 : 8, disk = dv.getUint32(4, true), swap = v === 2 ? dv.getUint32(12, true) : 0;
    return { disk: raw.subarray(at, at + disk), vm: raw.subarray(at + disk + swap),
      swap: v === 2 ? { size: dv.getUint32(8, true) * 1048576, blob: raw.subarray(at + disk, at + disk + swap) } : null };
  }

  // ------------------------------------------------------------------
  // Swap: a disk in the browser's storage (ai_chat_qemu_swap.js, block/wasm-swap.c). "swap=2G" or "swap=off" on the command is
  // remembered in this browser; "swap=default" goes back to QEMU_SWAP_DEFAULT. A restored machine has the swap it was saved with.
  // ------------------------------------------------------------------
  var QEMU_SWAP_KEY = 'redmine_ai_chat_qemu_swap', QEMU_SWAP_DEFAULT = '4G', QEMU_SWAP_SAVE_MAX = 700 * 1048576;
  var qemuSwapChoice = null;

  function readQemuSwapChoice() {
    var t = qemuSwapChoice;
    if (t === null) { try { t = window.localStorage.getItem(QEMU_SWAP_KEY); } catch (e) { t = null; } }
    var n = window.AiChatQemuSwap ? window.AiChatQemuSwap.parseSize(t) : 0;
    return n === null || isNaN(n) ? window.AiChatQemuSwap.parseSize(QEMU_SWAP_DEFAULT) : n;
  }
  // '' or what is wrong with it
  function setQemuSwapChoice(text) {
    if (/^default$/i.test(text)) { text = ''; }
    if (text && window.AiChatQemuSwap && isNaN(window.AiChatQemuSwap.parseSize(text))) { return 'swap=' + text + ' is not understood: use a size from 64M to 64G (swap=2G), swap=off or swap=default'; }
    qemuSwapChoice = text;
    try { if (text) { window.localStorage.setItem(QEMU_SWAP_KEY, text); } else { window.localStorage.removeItem(QEMU_SWAP_KEY); } } catch (e) { /* this page only */ }
    return '';
  }
  function qemuSwapText(bytes) { return bytes % 1073741824 ? Math.round(bytes / 1048576) + ' MB' : bytes / 1073741824 + ' GB'; }

  function openQemuSwap(machine, saved, restoring, say) {
    var S = window.AiChatQemuSwap;
    function trouble(t) { qemuSay(machine, '[swap: ' + t + ']', '31'); }
    if (restoring) {
      if (!saved) { return Promise.resolve(); }
      if (!S) { return Promise.reject(new Error('the saved machine has swap, which this page cannot open')); }
      return S.open(saved.size, saved.blob, trouble).then(function (w) { machine.swap = w; });
    }
    var want = S ? readQemuSwapChoice() : 0;
    if (!want) { return Promise.resolve(); }
    return S.fit(want).then(function (n) {
      if (!n) { say('no swap: the browser has no storage left for it', '33'); return; }
      return S.open(n, null, trouble).then(function (w) {
        machine.swap = w;
        say('swap: up to ' + qemuSwapText(n) + ' in the browser\'s storage' + (n < want ? ' (' + qemuSwapText(want) + ' do not fit)' : '') + ', taken only as it is used (swap=2G or swap=off on the command changes it)');
      });
    }).catch(function (e) { say('no swap: ' + String((e && e.message) || e), '33'); });
  }

  function qemuGuestSwapSetup(machine) {
    if (!machine.swap || machine.restored) { return Promise.resolve(); }
    return qemuGuestExec(machine, 'S=; for d in /sys/block/vd*; do [ "$(cat $d/serial 2>/dev/null)" = aiswap ] && S=/dev/${d##*/}; done; [ -n "$S" ] && mkswap $S >/dev/null 2>&1 && ' +
      '{ swapon -d $S 2>/dev/null || swapon $S; } && echo 20 > /proc/sys/vm/swappiness', 60000).then(function (r) {
      qemuSay(machine, r.ok ? '[swap ready -- ' + qemuSwapText(machine.swap.size) + ']' : '[swap: the guest could not turn it on]', r.ok ? '90' : '31');
    });
  }

  // /save/vm.state is NOT a MEMFS file but a device whose reads/writes go
  // straight to JS. The wasm heap is already at its maximum (~2.3 GB: guest
  // RAM + the 374 MB disk image + QEMU itself), so a state file living in
  // MEMFS ran out of memory part-way through `migrate` (the monitor then
  // never answered). Writes are collected (and compressed afterwards) in
  // machine.stateChunks; reads (for -incoming) are served from restoreBytes.
  function installQemuStateDevice(FS, machine, restoreBytes) {
    machine.stateChunks = [];
    machine.stateBytes = 0;
    var dev = FS.makedev(64, 0);
    FS.registerDevice(dev, {
      open: function (stream) { stream.statePos = 0; },
      close: function () {},
      llseek: function (stream, offset, whence) {
        var size = restoreBytes ? restoreBytes.length : machine.stateBytes;
        var pos = whence === 1 ? stream.statePos + offset : (whence === 2 ? size + offset : offset);
        if (pos < 0) { throw new FS.ErrnoError(28); }
        stream.statePos = pos;
        return pos;
      },
      read: function (stream, buffer, offset, length) {
        if (!restoreBytes) { return 0; }
        var n = Math.max(0, Math.min(length, restoreBytes.length - stream.statePos));
        if (n) { buffer.set(restoreBytes.subarray(stream.statePos, stream.statePos + n), offset); stream.statePos += n; }
        return n;
      },
      write: function (stream, buffer, offset, length) {
        // buffer is a view of the wasm heap -- copy it out.
        machine.stateChunks.push(new Uint8Array(buffer.subarray(offset, offset + length)));
        machine.stateBytes += length;
        stream.statePos += length;
        return length;
      }
    });
    FS.mkdev('/save/vm.state', 0x1b6, dev);
  }

  // ------------------------------------------------------------------
  // Network: QEMU's virtio NIC is connected (netdev socket) to a WebSocket
  // that never leaves the page -- QemuNetStack (vendor/qemu-net) swaps in an
  // in-page socket wired to a Worker running container2wasm's
  // c2w-net-proxy.wasm, a small TCP/IP stack (DHCP/DNS/NAT) that turns the
  // guest's HTTP and HTTPS requests into the browser's fetch(). So: HTTP(S)
  // only, subject to the browser's CORS rules, nothing runs on the server.
  // HTTPS is intercepted by the proxy, whose (per-start) CA certificate the
  // guest has to trust -- qemuGuestNetSetup installs it.
  // ------------------------------------------------------------------
  var QEMU_NET_WS_URL = 'ws://localhost:9999/qemu-net';
  var QEMU_NET_IP = '192.168.127.3', QEMU_NET_GW = '192.168.127.1', QEMU_NET_DNS = '192.168.127.253', QEMU_NET_PROXY = 'http://192.168.127.253:80';

  function startQemuNet(urls, proxyWasm) {
    if (!proxyWasm) { return Promise.reject(new Error('the network proxy (c2w-net-proxy.wasm) is not available')); }
    if (!urls.qemuNetStackJs || !urls.qemuNetWorkerJs) { return Promise.reject(new Error('network stack scripts are not configured on this page')); }
    return (window.QemuNetStack ? Promise.resolve() : loadClassicScript(urls.qemuNetStackJs)).then(function () {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error('the network stack did not start within 60 s')); }, 60000);
        window.QemuNetStack.Start(QEMU_NET_WS_URL, urls.qemuNetWorkerJs, proxyWasm, function (cert) { clearTimeout(timer); resolve(cert); },
          // browser fetch first; if the administrator enabled the server relay, requests the browser refuses (CORS, mixed content) go there
          { relayUrl: urls.qemuNetRelayUrl, relayMaxMb: urls.qemuNetRelayMaxMb });
      });
    });
  }

  function stopQemuNet(machine) {
    if (machine && machine.netCert !== undefined && window.QemuNetStack && !machine.netStopped) {
      machine.netStopped = true;
      try { window.QemuNetStack.Stop(); } catch (e) { /* ignore */ }
    }
  }

  // Runs inside the guest (silently, at a shell prompt): address, route, DNS, and trust the proxy's CA.
  function qemuGuestNetSetupCmd(keepShareMounted) {
    // The proxy is an explicit HTTP proxy (CONNECT for HTTPS): the guest only needs its address plus the proxy
    // variables -- target host names are resolved by the browser, so DNS is not needed (and answers "refused" at once).
    // update-ca-certificates takes >1 minute under wasm TCG, so the CA is added the quick way: appended to the system
    // bundle (curl/wget/apt) and to the hashed certs directory (OpenSSL/Python). Idempotent: an older copy is removed first.
    var px = QEMU_NET_PROXY;
    var vars = 'http_proxy=' + px + ' https_proxy=' + px + ' HTTP_PROXY=' + px + ' HTTPS_PROXY=' + px + ' no_proxy=localhost,127.0.0.1 NO_PROXY=localhost,127.0.0.1';
    return 'IF=$(ls /sys/class/net | grep -v "^lo$" | head -1); ip link set $IF up; ip addr replace ' + QEMU_NET_IP + '/24 dev $IF; ' +
      'ip route replace default via ' + QEMU_NET_GW + '; printf "nameserver ' + QEMU_NET_DNS + '\\n" > /etc/resolv.conf; ' +
      'export ' + vars + '; ' +
      "printf 'export %s\\n' " + vars.split(' ').map(function (v) { return "'" + v + "'"; }).join(' ') + ' > /etc/profile.d/qemu-proxy.sh; ' +
      "mkdir -p /etc/apt/apt.conf.d; printf 'Acquire::http::Proxy \"" + px + "/\";\\nAcquire::https::Proxy \"" + px + "/\";\\n' > /etc/apt/apt.conf.d/99qemu-proxy; " +
      QEMU_SHARE_MOUNT_CMD + ' && { B=/etc/ssl/certs/ca-certificates.crt; sed -i "/^# C2W-PROXY-BEGIN/,/^# C2W-PROXY-END/d" $B; ' +
      '{ echo "# C2W-PROXY-BEGIN"; cat /mnt/share/c2w-proxy.crt; echo "# C2W-PROXY-END"; } >> $B; ' +
      'cp /mnt/share/c2w-proxy.crt /etc/ssl/certs/c2w-proxy.pem; H=$(openssl x509 -hash -noout -in /etc/ssl/certs/c2w-proxy.pem); ' +
      'ln -sf c2w-proxy.pem /etc/ssl/certs/$H.0; }' +
      (keepShareMounted ? '' : '; umount /mnt/share || { cd /; umount /mnt/share; }'); // the user's directory stays
  }

  function qemuGuestNetSetup(machine) {
    var keep = !!machine.shareMounted;
    return qemuGuestExec(machine, qemuGuestNetSetupCmd(keep), 60000).then(function (r) {
      if (r.ok) { machine.shareMounted = keep; qemuSay(machine, '[network ready -- ' + QEMU_NET_IP + ' via your browser; HTTP and HTTPS only (curl, wget, apt, python) through the proxy variables -- no ping/UDP]', '90'); }
      return r.ok;
    });
  }

  // Wait for the first shell prompt, then do the network setup (also after a restore, since the proxy's CA changes).
  function qemuAfterBootNetSetup(machine) {
    if (!machine.netCert && !machine.swap && !machine.disk && !QEMU_GUESTS[machine.guestKey].desktop) { return; }
    var started = Date.now();
    (function wait() {
      if (machine.state !== 'running') { return; }
      // a restored guest has printed nothing yet: poke it for a prompt
      if (machine.restored && !machine.nudged && !qemuGuestAtPrompt(machine)) { machine.nudged = true; qemuSend(machine, '\n'); }
      if (qemuGuestAtPrompt(machine) && !machine.execBusy) {
        (window.AiChatQemuConf ? window.AiChatQemuConf.guestSetup(machine) : Promise.resolve()).catch(function () { /* tried again at the next start */ })
          .then(function () { return qemuGuestSwapSetup(machine); }).catch(function (e) { qemuSay(machine, '[swap setup failed: ' + String((e && e.message) || e) + ']', '31'); })
          .then(function () { return machine.netCert ? qemuGuestNetSetup(machine) : null; }).catch(function (e) { qemuSay(machine, '[network setup failed: ' + String((e && e.message) || e) + ']', '31'); })
          .then(function () { return QEMU_GUESTS[machine.guestKey].desktop ? qemuGuestDesktopWatch(machine) : null; }).catch(function () { /* the window then stays after a logout */ })
          .then(function () { return machine.mounts ? window.AiChatQemuMount.ready(machine) : null; });
      } else if (Date.now() - started < 180000) { setTimeout(wait, 700); }
    })();
  }

  // A hibernate image is taken with the machine stopped, so it comes back
  // paused (and, while the state is still loading, as 'inmigrate'): wait for
  // the load to finish, `cont`, and hand the console back to the serial port.
  function resumeRestoredQemu(machine, say) {
    // QEMU switches its console pty to raw mode (echo off) once its chardev is
    // up; anything typed before that is swallowed by the line discipline.
    var ready = new Promise(function (resolve, reject) {
      var started = Date.now();
      (function poll() {
        var t = machine.pty && machine.pty.master.ldisc.termios;
        if (t && !t.ECHO_P) { resolve(); } else if (Date.now() - started > 90000) { reject(new Error('QEMU did not take over the console')); } else { setTimeout(poll, 200); }
      })();
    });
    return ready.then(function () { return resumeRestoredQemuNow(machine, say); }).catch(function (err) {
      qemuSay(machine, 'Restored, but resuming the machine failed: ' + String((err && err.message) || err), '31');
    });
  }

  function resumeRestoredQemuNow(machine, say) {
    machine.tail = '';
    qemuSend(machine, '\x01c');
    function check(triesLeft) {
      machine.tail = '';
      qemuSend(machine, 'info status\n');
      return qemuWaitFor(machine, /VM status: ([^\r\n]+)\r?\n/, 20000).then(function (tail) {
        var st = /VM status: ([^\r\n]+)/.exec(tail)[1];
        if (/inmigrate/.test(st) && triesLeft > 0) {
          return new Promise(function (r) { setTimeout(r, 1000); }).then(function () { return check(triesLeft - 1); });
        }
        if (/paused/.test(st)) {
          machine.tail = '';
          qemuSend(machine, 'cont\n');
          return qemuWaitFor(machine, /\(qemu\)\s*$/, 10000);
        }
      });
    }
    return qemuWaitFor(machine, /\(qemu\)\s*$/, 20000).then(function () { return check(120); }).then(function () {
      qemuSend(machine, '\x01c'); // monitor -> serial console
      machine.restored = true;
      qemuSay(machine, '[restored -- the machine is running again; press Enter for a prompt]', '33');
    }).catch(function (err) {
      qemuSay(machine, 'Restored, but resuming the machine failed: ' + String((err && err.message) || err) + ' -- try Ctrl-A c, then "cont" in the QEMU monitor.', '31');
    });
  }

  // What every QEMU thread waits for (util/wasm-diag.c writes it into shared memory), as text. Works while the machine stands still.
  function qemuThreadReport(M) {
    var at = M._qemu_wasm_diag && M._qemu_wasm_diag() >>> 2;
    if (!at) { return null; }
    var buf = M.wasmMemory ? M.wasmMemory.buffer : M.HEAP32.buffer, W = new Int32Array(buf), B = new Uint8Array(buf);
    var text = function (p) { var s = ''; p = p >>> 0; if (!p) { return '?'; } while (B[p] && s.length < 80) { s += String.fromCharCode(B[p++]); } return s.replace(/^.*\//, ''); };
    var now = Math.floor(performance.timeOrigin + performance.now()) | 0;
    var self = M._pthread_self() >>> 2, q = W[self + 30] >>> 2; // em_task_queue of this thread: calls from the workers
    var r = { epoch: W[at], checks: W[at + 1], checking: W[at + 2], polls: W[at + 3], queued: W[q + 11] !== W[q + 12], head: W[q + 11], notified: W[q], threads: [] };
    for (var i = 0; i < 32; i++) {
      var s = at + 8 + i * 8;
      if (!W[s]) { continue; }
      var kind = ['runs', 'mutex', 'cond', 'poll', 'event'][W[s + 1]] || W[s + 1];
      r.threads.push((W[s] >>> 0).toString(16) + ' ' + kind +
        (W[s + 1] ? ' ' + (W[s + 2] >>> 0).toString(16) + (W[s + 1] === 3 ? '' : ' ' + text(W[s + 3]) + ':' + W[s + 4]) + ' for ' + ((now - W[s + 5]) | 0) + ' ms' : '') +
        (W[s + 6] ? ' [big lock from ' + text(W[s + 6]) + ':' + W[s + 7] + ']' : ''));
    }
    return r;
  }

  // QEMU's main loop looks at its descriptors at least once a second. When it does not: write down what the threads wait
  // for, and run the calls they have queued for this thread, in case the browser lost the message that announces them.
  function watchQemuMachine(machine) {
    var M = machine.module, last = null, still = 0, told = false;
    machine.revived = 0;
    machine.report = function () { return qemuThreadReport(M); };
    // a thread that ends with an error leaves its locks taken: nothing can go on after that
    function onError(ev) {
      if (!(ev.error instanceof ErrorEvent) && !/\/qemu\/(out\.js|qemu-system)/.test(ev.filename || '')) { return; }
      window.removeEventListener('error', onError);
      if (machine.exited || machine.state !== 'running') { return; }
      var text = String((ev.error && ev.error.message) || ev.message || 'error').slice(0, 200);
      machine.threadError = text;
      qemuSay(machine, '[the emulator failed: ' + text + ' -- this machine cannot go on; reload the page and start it again]', '31');
    }
    window.addEventListener('error', onError);
    var timer = setInterval(function () {
      if (machine.exited || machine.state === 'stopped' || machine.state === 'hibernated') { clearInterval(timer); window.removeEventListener('error', onError); return; }
      var r = qemuThreadReport(M);
      if (!r) { clearInterval(timer); return; }
      var same = last && r.checks === last.checks && r.polls === last.polls;
      if (same && r.queued && last.queued && r.head === last.head && M.checkMailbox) {
        machine.revived++;
        console.warn('[qemu] a call from a QEMU thread was waiting without a message; running it now (' + machine.revived + ')', JSON.stringify(r));
        M.checkMailbox();
      }
      still = same ? still + 1 : 0;
      if (still >= 5 && !told) { told = true; console.warn('[qemu] the machine stands still: ' + JSON.stringify(r)); machine.stillReport = r; qemuSay(machine, '[the machine has not moved for 10 s; details are in the browser\'s console (F12)]', '33'); }
      if (!still && told) { told = false; console.warn('[qemu] the machine goes on'); }
      last = r;
    }, 2000);
  }

  // The translations made beforehand of the code this guest is known to run (tools/qemu/tcache; include/tcg/wasm-aot.h in the emulator):
  // tcache-<guest>.bin is for the emulator's memory, tcache-<guest>.wasm holds the functions. The latter is fetched as a file of its
  // own, since a browser keeps the machine code only of modules that it compiled from an HTTP response. Without them, or when they
  // do not fit, everything is translated while it runs.
  // A proxy in front of Redmine may be unable to pass that answer on (it unpacks the whole module in its memory): then the file comes in
  // parts like the images and is kept compressed, and for a week the other way is not tried again.
  function loadQemuTcacheModule(urls, assets, name, say) {
    var file = name.replace(/\.bin$/, '.wasm'), entry = (assets['@files'] || {})[file], KEY = 'redmine_ai_chat_qemu_tcache_parts', parts = false;
    if (!assets[name] || !entry) { assets[name] = null; return Promise.resolve(); }
    try { parts = Number(localStorage.getItem(KEY)) > Date.now(); } catch (e) { /* no storage: try */ }
    function inParts() {
      return loadQemuAsset(urls.qemuBase, file, entry, say).then(function (raw) { return WebAssembly.compile(raw); });
    }
    say('loading prepared code (' + mb(entry.gzSize) + ' the first time) ...');
    return (parts || !urls.qemuTcache || !WebAssembly.compileStreaming ? inParts()
      : WebAssembly.compileStreaming(fetch(urls.qemuTcache.replace('{guest}', file.replace(/^tcache-|\.wasm$/g, '')) + '?v=' + entry.sha, { credentials: 'same-origin' })).catch(function () {
        return inParts().then(function (m) { try { localStorage.setItem(KEY, String(Date.now() + 7 * 864e5)); } catch (e) { /* tries again next time */ } return m; });
      })).then(function (m) { assets['@tcache'] = m; }, function (e) { assets[name] = null; say('could not load prepared code (' + String((e && e.message) || e) + ') -- the machine starts without it, more slowly', '33'); });
  }
  function useQemuTcache(mod, area) {
    if (!mod._wasm_aot_ctl) { return; }
    new Uint8Array(mod.wasmMemory.buffer).set(area, mod._wasm_aot_ctl(0, 0) >>> 0);
    if (!mod._wasm_aot_ctl(4, 0)) { console.warn('[qemu] the prepared code does not fit this emulator'); }
  }

  function bootQemuMachine(guestKey, views, restoreBytes, restoreDisk, restoreSwap) {
    var guest = QEMU_GUESTS[guestKey];
    var urls = window.AiChatTerminalAssetUrls || {};
    var base = urls.qemuBase;
    function say(t, c) { qemuSay(views, t, c); }
    if (!guest) { say('QEMU guest "' + guestKey + '" is not available (only x86).', '31'); return Promise.resolve(null); }
    if (!base) { say('QEMU assets are not configured on this page.', '31'); return Promise.resolve(null); }
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
      say('QEMU needs a cross-origin-isolated page (SharedArrayBuffer). An administrator can enable "Cross-origin isolate the AI Chat page" in the plugin settings, then reload.', '31');
      return Promise.resolve(null);
    }

    var machine = { guestKey: guestKey, views: views, state: 'booting', listeners: [], tail: '', pty: null, log: [] };
    if (guest.desktop) { machine.onDisplay = function (d) { openQemuDesktop(machine, d); }; }
    qemuMachine = machine;
    if (window.AiChatQemuMount) { window.AiChatQemuMount.prepare(guestKey); } // folders of the user's PC in the guest (ai_chat_qemu_mount.js)
    say(restoreBytes
      ? 'Restoring ' + guest.label + ' from a hibernate image ...'
      : 'Starting ' + guest.label + ' in your browser (first run downloads ~140 MB compressed, then it is kept in browser storage) ...');

    var pending = urls.xtermPtyJs && typeof window.openpty !== 'function' ? loadClassicScript(urls.xtermPtyJs) : Promise.resolve();
    var assets = {};
    return pending.then(function () {
      var names = guest.packs.map(function (p) { return p + '.data'; }).concat(guest.wasm ? [guest.wasm] : []).concat(guest.tcache ? [guest.tcache] : []).concat(guest.net ? ['c2w-net-proxy.wasm'] : []).concat(guest.dataDisk && !restoreDisk ? ['disk-data-base.bin'] : []);
      return loadQemuAssets(base, names, function (t, c) { say(t, c); });
    }).then(function (loaded) {
      assets = loaded;
      return guest.tcache ? loadQemuTcacheModule(urls, assets, guest.tcache, say) : null;
    }).then(function () {
      if (!guest.net) { return null; }
      say('starting the in-browser network stack (HTTP/HTTPS only) ...');
      return startQemuNet(urls, assets['c2w-net-proxy.wasm']);
    }).then(function (netCert) {
      machine.netCert = netCert;
      if (guest.net && window.AiChatQemuMount) {
        window.AiChatQemuMount.attach(machine, { guest: guestKey, wsUrl: QEMU_NET_WS_URL, shareCmd: QEMU_SHARE_MOUNT_CMD, initrd: guest.args[guest.args.indexOf('-initrd') + 1],
          exec: function (cmd, ms) { return qemuGuestExec(machine, cmd, ms); }, say: function (t, c) { qemuSay(machine, t, c); } });
      }
      return openQemuSwap(machine, restoreSwap, !!restoreBytes, say);
    }).then(function () {
      // where the system's changes go (ai_chat_qemu_conf.js): null is in memory; a restored machine has the disk of its image
      return !restoreBytes && guest.dataDisk && window.AiChatQemuConf ? window.AiChatQemuConf.openDisk(guestKey, assets['disk-data-base.bin'], say) : null;
    }).then(function (disk) {
      machine.disk = disk;
      var pty = window.openpty();
      machine.pty = pty;
      // Output: every view shows it; the first one carries the flow-control
      // callback xterm-pty needs. A decoded copy feeds qemuWaitFor.
      var decoder = new TextDecoder('utf-8');
      pty.master.onWrite(function (args) {
        var data = args[0], cb = args[1];
        try {
          var decoded = decoder.decode(data, { stream: true });
          machine.tail = (machine.tail + decoded).slice(-6000);
          machine.recent = ((machine.recent || '') + decoded).slice(-400); // never cleared: "is the guest at a prompt?"
          if (guest.desktop) { qemuDesktopSignal(machine, decoded); }
        } catch (e) { /* ignore */ }
        if (machine.muted) { cb(); } else if (machine.views.length) {
          machine.views.forEach(function (v, i) { if (i === 0) { v.term.write(data, cb); } else { v.term.write(data); } });
        } else { cb(); }
        machine.listeners.slice().forEach(function (f) { f(machine.tail); });
      });
      var args = guest.args.slice();
      if (machine.swap) {
        args.push('-drive', 'id=swap,if=none,format=raw,discard=unmap,werror=report,rerror=report,file.driver=wasm-swap,file.size=' + machine.swap.size, '-device', 'virtio-blk-pci,drive=swap,serial=aiswap');
      }
      if (restoreBytes) { args.push('-incoming', 'file:/save/vm.state'); }
      window.Module = {
        preRun: [function (mod) {
          try { mod.FS.mkdir('/save'); } catch (e) { /* exists */ }
          try { mod.FS.mkdir('/share'); } catch (e) { /* exists */ }
          // the HTTPS-intercepting proxy's CA certificate, for the guest to trust (see qemuGuestNetSetup)
          if (machine.netCert) { mod.FS.writeFile('/share/c2w-proxy.crt', machine.netCert); }
          installQemuStateDevice(mod.FS, machine, restoreBytes);
          if (guest.dataDisk) {
            var diskBlob = restoreDisk || assets['disk-data-base.bin'];
            if (!diskBlob) { throw new Error('the data disk image is missing (disk-data-base.bin)'); }
            if (!machine.disk) { createQemuDataDisk(mod.FS, diskBlob); }
            if (window.AiChatQemuConf) { window.AiChatQemuConf.track(machine, mod.FS); }
          }
        }],
        // not in preRun: the emulator's malloc() does not work before
        onRuntimeInitialized: function () { if (assets['@tcache']) { useQemuTcache(window.Module, assets[guest.tcache]); assets[guest.tcache] = null; } },
        arguments: args,
        pty: pty.slave,
        websocket: guest.net ? { url: QEMU_NET_WS_URL } : undefined,
        // QEMU's own stdout/stderr (warnings, migration errors) -- kept for diagnosis.
        print: function (t) { machine.log.push(String(t)); if (machine.log.length > 300) { machine.log.shift(); } console.log(t); },
        printErr: function (t) { machine.log.push(String(t)); if (machine.log.length > 300) { machine.log.shift(); } console.warn(t); },
        // The glue (out.js / *.worker.js) must match the wasm: key it by the manifest version so a cached older copy is never reused.
        locateFile: function (path) { return base + path + (assets['@version'] && /\.worker\.js$/.test(path) ? '?v=' + assets['@version'] : ''); },
        // Packs prepared from the compressed browser-storage copies; a pack
        // missing here (null) is downloaded by emscripten as before.
        getPreloadedPackage: function (name) {
          var raw = assets[String(name).replace(/^.*\//, '')];
          if (!raw) { return null; }
          return raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength ? raw.buffer : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
        },
        mainScriptUrlOrBlob: base + 'out.js' + (assets['@version'] ? '?v=' + assets['@version'] : ''),
        // ui/wasm-display.c: the screen is there (shared memory, address)
        onDisplay: function (buffer, address) { machine.display = { buffer: buffer, address: address }; if (machine.onDisplay) { machine.onDisplay(machine.display); } },
        // block/wasm-swap.c: where the requests for the swap disk are
        onSwap: function (buffer, address) { machine.swap.attach(buffer, address); },
        // QEMU's main() is over (Ctrl+A X, "quit", the guest switched itself off). The build keeps its runtime then, and onExit is not called.
        // Called at the start too, when main() has been handed to its thread: the state is "booting" then.
        quit: function (status, exit) {
          if (!machine.exited && machine.state !== 'booting') {
            try { machine.module.PThread.terminateAllThreads(); } catch (e) { /* ignore */ }
            machine.module.onExit();
          }
          throw exit;
        },
        onExit: function () {
          var saved = machine.state === 'hibernating' || machine.state === 'hibernated';
          machine.exited = true;
          if (machine.swap && !saved) { machine.swap.close(); }
          if (machine.disk && !saved) { machine.disk.close(); }
          if (machine.mounts) { window.AiChatQemuMount.stop(machine); }
          stopQemuNet(machine);
          closeQemuDesktop(machine);
          if (!saved) {
            machine.state = 'stopped';
            qemuSay(machine, '[the QEMU machine stopped]', '33');
          }
        }
      };
      if (guest.wasm && assets[guest.wasm]) {
        var w = assets[guest.wasm];
        window.Module.wasmBinary = w.byteOffset === 0 && w.byteLength === w.buffer.byteLength ? w.buffer : w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength);
      }
      if (assets['@tcache']) { window.Module.tcacheModule = assets['@tcache']; }
      machine.module = window.Module;
      var chain = Promise.resolve();
      guest.packs.forEach(function (pack) {
        chain = chain.then(function () { say('loading ' + pack + ' ...'); return loadClassicScript(base + pack + '.js'); });
      });
      return chain;
    }).then(function () {
      say('starting QEMU ...');
      return import(/* webpackIgnore: true */ base + 'out.js' + (assets['@version'] ? '?v=' + assets['@version'] : ''));
    }).then(function (mod) {
      return mod.default(window.Module);
    }).then(function () {
      watchQemuMachine(machine);
      machine.state = 'running';
      views.forEach(function (v) { v.qemuMachine = machine; });
      if (!restoreBytes) { qemuAfterBootNetSetup(machine); }
      return restoreBytes ? resumeRestoredQemu(machine, say).then(function () { qemuAfterBootNetSetup(machine); return machine; }) : machine;
    }).catch(function (err) {
      machine.state = 'stopped';
      if (machine.swap) { machine.swap.close(); }
      if (machine.disk) { machine.disk.close(); }
      if (machine.mounts) { window.AiChatQemuMount.stop(machine); }
      say('QEMU failed to start: ' + String((err && err.message) || err), '31');
      return null;
    });
  }

  // The desktop guest's screen: a floating window (or docked above its terminal). A restored machine draws into the same window.
  function openQemuDesktop(machine, display) {
    if (!window.AiChatQemuDesktop) { qemuSay(machine, 'the desktop module is not loaded on this page (ai_chat_qemu_desktop.js)', '31'); return; }
    var session = machine.views[0], ui = session.qemuDesktop;
    if (!ui) {
      var zh = /^zh/i.test(document.documentElement.lang || '');
      var box = document.createElement('div'), body = document.createElement('div');
      box.className = 'ai-qemu-desktop'; box.style.cssText = 'background:#eef1f6;color:#222;border:1px solid #888;display:flex;flex-direction:column';
      body.style.cssText = 'flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#000';
      box.appendChild(body); session.container.parentNode.insertBefore(box, session.container);
      var title = '🖥️ ' + (session.name || 'desktop');
      ui = session.qemuDesktop = { box: box, body: body };
      if (window.AiChatWindow) { ui.win = window.AiChatWindow.attach(box, { key: 'qemu-desktop', title: title, body: body, minW: 480, minH: 330, defaultMode: 'window', defaultSize: { w: 1060, h: 700 } }); }
      var full = document.createElement('button'); full.type = 'button'; full.className = 'ai-win-btn'; full.textContent = zh ? '全螢幕' : 'Full screen';
      full.title = zh ? '全螢幕時，瀏覽器允許的話會把 Alt+Tab、Esc 等按鍵也送進桌面（長按 Esc 離開）' : 'In full screen, keys such as Alt+Tab and Esc go to the desktop where the browser allows it (hold Esc to leave)';
      full.addEventListener('click', function () {
        if (document.fullscreenElement) { document.exitFullscreen(); return; }
        body.requestFullscreen().then(function () { if (navigator.keyboard && navigator.keyboard.lock) { navigator.keyboard.lock().catch(function () {}); } if (ui.screen) { ui.screen.canvas.focus(); } }, function () { /* refused */ });
      });
      var slot = box.querySelector('.ai-win-btns-slot'); if (slot) { slot.insertBefore(full, slot.firstChild); }
      if (window.AiChatQemuConf) { box.insertBefore(window.AiChatQemuConf.menuBar(session), body); }
    }
    if (ui.screen) { ui.screen.detach(); }
    ui.screen = window.AiChatQemuDesktop.attach(ui.body, display.buffer, display.address);
  }
  // The window goes when the desktop session or the machine has ended.
  function closeQemuDesktop(machine) {
    machine.views.forEach(function (v) {
      var ui = v.qemuDesktop;
      if (!ui) { return; }
      v.qemuDesktop = null;
      if (document.fullscreenElement && ui.box.contains(document.fullscreenElement)) { document.exitFullscreen().catch(function () { /* already left */ }); }
      if (ui.screen) { ui.screen.detach(); }
      if (ui.win) { ui.win.detach(); }
      ui.box.remove();
    });
  }
  // X stays when somebody logs out, so nothing tells QEMU: a loop in the guest looks for the session and writes to the console, in a form that terminals do not show.
  function qemuGuestDesktopWatch(machine) {
    return qemuGuestExec(machine, '[ -e /run/ai-desktop-watch ] || { : >/run/ai-desktop-watch; (setsid bash -c \'say() { printf "\\033]7741;desktop=$1\\007" >/dev/ttyS0; }; ' +
      'while :; do until P=$(pgrep -o -x xfce4-session); do sleep 3; done; say on; tail --pid=$P -s 2 -f /dev/null; say off; done\' </dev/null >/dev/null 2>&1 &); }', 30000);
  }
  function qemuDesktopSignal(machine, text) {
    var all = (machine.signal || '') + text, re = /\x1b\]7741;desktop=(on|off)\x07/g, m, end = 0;
    while ((m = re.exec(all))) {
      end = re.lastIndex;
      if (m[1] === 'off') {
        closeQemuDesktop(machine);
        qemuSay(machine, '[the desktop session ended, its window is closed. The machine still runs; "start-desktop &" opens the desktop again]', '33');
      } else if (machine.display && !machine.views[0].qemuDesktop) { openQemuDesktop(machine, machine.display); }
    }
    machine.signal = all.slice(Math.max(end, all.length - 30));
  }

  // Keystrokes and size changes of one view go to the machine.
  function attachQemuView(session, machine) {
    var term = session.term;
    session.kind = 'qemu';
    session.qemuMachine = machine;
    if (machine.views.indexOf(session) === -1) { machine.views.push(session); }
    // Re-attached after a restore: the listeners are already in place and
    // follow session.qemuMachine, so registering them again would double every keystroke.
    if (session.qemuInputHooked) { return; }
    session.qemuInputHooked = true;
    term.onData(function (data) {
      var m = session.qemuMachine;
      if (m && (m.state === 'running' || m.state === 'booting')) { qemuSend(m, data); }
    });
    term.onResize(function (size) {
      var m = session.qemuMachine;
      if (m && m.pty && document.activeElement === term.textarea) { m.pty.master.notifyResize(size.rows, size.cols); }
    });
  }

  function startQemuGuest(session, guestKey) {
    session.kind = 'qemu';
    session.qemuGuest = guestKey;
    if (qemuMachine && qemuMachine.state !== 'stopped' && qemuMachine.state !== 'hibernated') {
      // Another window already has the machine -- this one is simply a second view of it.
      if (qemuMachine.guestKey !== guestKey) {
        qemuSay([session], 'A different QEMU machine (' + qemuMachine.guestKey + ') is running on this page; only one machine can run per page load.', '31');
        return Promise.resolve(false);
      }
      attachQemuView(session, qemuMachine);
      qemuSay([session], '[attached to the running QEMU machine -- all QEMU windows show the same machine]', '33');
      if (qemuMachine.state === 'running') {
        // Nudge the guest so this window shows a fresh prompt.
        qemuMachine.tail = '';
        qemuSend(qemuMachine, '\n');
      }
      return Promise.resolve(true);
    }
    var views = [session];
    attachQemuView(session, { views: views, state: 'booting', pty: null }); // placeholder until boot
    return bootQemuMachine(guestKey, views, null).then(function (machine) {
      if (!machine) { return false; }
      attachQemuView(session, machine);
      return true;
    });
  }

  // ------------------------------------------------------------------
  // Hibernate / restore. Hibernate = QEMU's own `migrate file:` of the
  // running machine (RAM, CPU, devices -- which includes the Alpine
  // overlay upper layer, since it lives in guest RAM, so installed
  // packages and files survive), gzip-compressed, then stored in
  // persistentStorage (browser) or a File Access Point folder. The disk
  // image underneath is read-only, so it is not part of the state.
  // ------------------------------------------------------------------
  function gzipBytes(bytes) {
    return new Response(new Blob(Array.isArray(bytes) ? bytes : [bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  function gunzipBytes(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  // ------------------------------------------------------------------
  // Shared folder ("Transfer"). The QEMU machine exports the emscripten
  // directory /share through virtio-9p (tag share0); the Transfer dialog
  // reads/writes it from JS (qemuShareFsStore) and the guest mounts it at
  // /mnt/share ON DEMAND -- a mounted virtio-9p share blocks QEMU migration,
  // so it is unmounted again before every Hibernate.
  // ------------------------------------------------------------------
  var QEMU_SHARE_MOUNT_CMD = 'mountpoint -q /mnt/share || mount -t 9p -o trans=virtio,version=9p2000.L,msize=262144 share0 /mnt/share';

  function qemuGuestAtPrompt(machine) {
    var plain = String(machine.recent || '').replace(/\x1b\][^\x07\x1b]*\x07/g, '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b[()][A-Za-z0-9]/g, '');
    return /[#$] ?$/.test(plain);
  }

  // Runs one shell command in the guest's console without showing it, and
  // resolves {ok, code}. Only when the guest is sitting at a shell prompt.
  function qemuGuestExec(machine, cmd, timeoutMs) {
    if (!machine || machine.state !== 'running' || !machine.pty) { return Promise.reject(new Error('the QEMU machine is not running')); }
    if (!qemuGuestAtPrompt(machine)) { return Promise.reject(new Error('the guest is not at a shell prompt')); }
    if (machine.execBusy) { return Promise.reject(new Error('another guest command is still running')); }
    machine.execBusy = true;
    machine.muted = true;
    machine.tail = '';
    // Ctrl-U clears whatever is half-typed; the leading space keeps it out of the shell history.
    qemuSend(machine, '\x15 ' + cmd + '; echo __QX$?__\n');
    return qemuWaitFor(machine, /__QX(\d+)__/, timeoutMs || 20000).then(function (tail) {
      var code = Number(/__QX(\d+)__/.exec(tail)[1]);
      // The shell prints its next prompt just after the marker: wait for it so
      // an immediately following command (or the user) finds a ready prompt.
      return new Promise(function (resolve) {
        var started = Date.now();
        (function poll() {
          if (qemuGuestAtPrompt(machine) || Date.now() - started > 5000) { resolve({ ok: code === 0, code: code }); } else { setTimeout(poll, 50); }
        })();
      });
    }).then(function (r) { machine.muted = false; machine.execBusy = false; return r; },
      function (e) { machine.muted = false; machine.execBusy = false; throw e; });
  }

  function qemuEnsureShareMounted(machine) {
    if (machine.shareMounted) { return Promise.resolve(true); }
    return qemuGuestExec(machine, QEMU_SHARE_MOUNT_CMD).then(function (r) { machine.shareMounted = r.ok; return r.ok; });
  }

  function qemuEnsureShareUnmounted(machine) {
    if (!machine.shareMounted) { return Promise.resolve(true); }
    return qemuGuestExec(machine, 'umount /mnt/share || { cd /; umount /mnt/share; }').then(function (r) { if (r.ok) { machine.shareMounted = false; } return r.ok; });
  }

  // A fsStore-shaped view of /share, so the existing Transfer dialog (and
  // cp_to/cp_from) work on the guest unchanged. Paths are relative to /share.
  function qemuShareFsStore(session) {
    if (session.qemuShareFs) { return session.qemuShareFs; }
    function FS() {
      var m = session.qemuMachine;
      if (!m || !m.module || !m.module.FS || m.state === 'stopped' || m.state === 'hibernated') { throw new Error('the QEMU machine is not running'); }
      return m.module.FS;
    }
    function real(p) { var t = String(p || '/').replace(/\/+$/, ''); return '/share' + (t.charAt(0) === '/' ? t : '/' + t); }
    function rmrf(fs, path) {
      var st = fs.stat(path);
      if ((st.mode & 0o170000) === 0o040000) {
        fs.readdir(path).forEach(function (n) { if (n !== '.' && n !== '..') { rmrf(fs, path + '/' + n); } });
        fs.rmdir(path);
      } else { fs.unlink(path); }
    }
    session.qemuShareFs = {
      statSync: function (p) { var st = FS().stat(real(p)); return { mode: st.mode, size: st.size, mtimeMs: st.mtime ? +st.mtime : 0 }; },
      readdirSync: function (p) { return FS().readdir(real(p)); },
      readSync: function (p, buf, off, len) { var d = FS().readFile(real(p)); buf.set(d.subarray(0, len), off); return Math.min(len, d.length); },
      createFileSync: function (p) { FS().writeFile(real(p), new Uint8Array(0)); },
      writeSync: function (p, bytes) { FS().writeFile(real(p), bytes); return bytes.length; },
      unlinkSync: function (p) { rmrf(FS(), real(p)); },
      mkdirSync: function (p) { FS().mkdir(real(p)); }
    };
    return session.qemuShareFs;
  }

  // True when the collected migration stream ends with its complete
  // QEMU_VM_VMDESCRIPTION section.
  function qemuStateStreamComplete(machine) {
    var chunks = machine.stateChunks, want = 1048576, got = 0, i = chunks.length;
    while (i > 0 && got < want) { got += chunks[--i].length; }
    var tail = new Uint8Array(got), o = 0;
    for (var k = i; k < chunks.length; k++) { tail.set(chunks[k], o); o += chunks[k].length; }
    var needle = '{"configuration"', at = -1;
    outer: for (var p = tail.length - needle.length; p >= 5; p--) {
      for (var j = 0; j < needle.length; j++) { if (tail[p + j] !== needle.charCodeAt(j)) { continue outer; } }
      at = p; break;
    }
    if (at < 5 || tail[at - 5] !== 6) { return false; }
    var len = ((tail[at - 4] << 24) | (tail[at - 3] << 16) | (tail[at - 2] << 8) | tail[at - 1]) >>> 0;
    return len === tail.length - at;
  }

  function waitForQemuStateStream(machine, say) {
    return new Promise(function (resolve, reject) {
      var lastBytes = -1, lastChange = Date.now(), started = Date.now();
      var timer = setInterval(function () {
        if (machine.stateBytes !== lastBytes) { lastBytes = machine.stateBytes; lastChange = Date.now(); return; }
        if (machine.stateBytes > 0 && Date.now() - lastChange > 1500 && qemuStateStreamComplete(machine)) {
          clearInterval(timer); resolve();
        } else if (Date.now() - lastChange > 120000 || Date.now() - started > 900000) {
          clearInterval(timer); reject(new Error('the machine state stopped growing before it was complete (' + Math.round(machine.stateBytes / 1048576) + ' MB written)'));
        }
      }, 500);
    });
  }

  // The machine is finished once its state is saved: ask nicely, then make sure.
  function stopQemuMachine(machine) {
    if (machine.mounts) { window.AiChatQemuMount.stop(machine); }
    stopQemuNet(machine);
    qemuSend(machine, 'quit\n');
    setTimeout(function () {
      if (machine.exited) { return; }
      try { machine.module.PThread.terminateAllThreads(); } catch (e) { /* ignore */ }
    }, 2500);
  }

  function hibernateQemuToBytes(machine, status) {
    if (!machine || machine.state !== 'running') { return Promise.reject(new Error('there is no running QEMU machine to hibernate')); }
    function say(t) { status(t); }
    var tooMuch = window.AiChatQemuConf ? window.AiChatQemuConf.full(machine) : '';
    if (tooMuch) { return Promise.reject(new Error(tooMuch)); }
    if (machine.swap && machine.swap.usedBytes() > QEMU_SWAP_SAVE_MAX) {
      return Promise.reject(new Error(Math.round(machine.swap.usedBytes() / 1048576) + ' MB of swap are in use, more than an image can hold (' + QEMU_SWAP_SAVE_MAX / 1048576 + ' MB): end some programs in the guest, run  D=$(swapon --noheadings --show=NAME); swapoff -a && swapon -d $D  and hibernate again'));
    }
    var swapHeld = false, unmount = machine.shareMounted ? qemuEnsureShareUnmounted(machine).then(function (ok) {
      if (!ok) { say('(could not unmount /mnt/share in the guest -- Hibernate may be refused while the shared folder is mounted)'); }
    }, function (e) {
      say('(the shared folder /mnt/share is still mounted: ' + String((e && e.message) || e) + ' -- run "umount /mnt/share" in the guest, then Hibernate again)');
    }) : Promise.resolve();
    var syncing = unmount.then(function () {
      // Everything the guest wrote must be on the data disk before it is read back.
      return qemuGuestExec(machine, 'sync', 30000).catch(function () { /* best effort */ });
    }).then(function () { return machine.mounts ? window.AiChatQemuMount.pause(machine) : null; });
    return syncing.then(function () {
    machine.state = 'hibernating';
    say('switching to the QEMU monitor ...');
    machine.tail = '';
    qemuSend(machine, '\x01c');
    return qemuWaitFor(machine, /\(qemu\)\s*$/, 20000);
    }).then(function () {
      say('pausing the machine ...');
      machine.tail = '';
      qemuSend(machine, 'stop\n');
      return qemuWaitFor(machine, /\(qemu\)\s*$/, 20000);
    }).then(function () {
      say('saving machine state (this can take a minute) ...');
      machine.tail = '';
      machine.stateChunks = [];
      machine.stateBytes = 0;
      qemuSend(machine, 'migrate -d file:/save/vm.state\n');
      // QEMU's main loop wedges once the migration thread finishes (the
      // monitor stops answering, even `info migrate`), so completion is read
      // from the stream itself: it ends with a VMDESCRIPTION section
      // (0x06, be32 length, JSON) that is the very last thing written.
      return waitForQemuStateStream(machine, say);
    }).then(function () {
      if (!machine.swap) { return null; }
      say('collecting the swap ...');
      swapHeld = true;
      return machine.swap.save(QEMU_SWAP_SAVE_MAX).then(function (b) { if (!b) { throw new Error('too much swap in use for an image'); } return b; });
    }).then(function (swapBlob) {
      var parts = machine.stateChunks;
      machine.stateChunks = [];
      var guestDef = QEMU_GUESTS[machine.guestKey];
      if (guestDef && guestDef.dataDisk) {
        say('collecting the data disk ...');
        var disk = encodeQemuDataDisk(machine.module.FS);
        parts = wrapQemuHibernate(disk, parts, machine.swap ? machine.swap.size : 0, swapBlob);
        say('compressing ' + Math.round((machine.stateBytes + disk.length) / 1048576) + ' MB (machine ' + Math.round(machine.stateBytes / 1048576) + ' MB + data disk ' + Math.round(disk.length / 1048576) + ' MB) ...');
      } else {
        say('compressing ' + Math.round(machine.stateBytes / 1048576) + ' MB ...');
      }
      return gzipBytes(parts);
    }).then(function (gz) {
      closeQemuDesktop(machine);
      if (machine.swap) { machine.swap.close(); }
      if (machine.disk) { machine.disk.close(); }
      stopQemuMachine(machine);
      machine.state = 'hibernated';
      return gz;
    }, function (err) {
      // Put the machine back the way it was.
      machine.state = 'running';
      if (swapHeld) { machine.swap.resume(); }
      if (machine.mounts) { window.AiChatQemuMount.resume(machine); }
      machine.tail = '';
      qemuSend(machine, 'cont\n');
      return new Promise(function (r) { setTimeout(r, 500); }).then(function () { qemuSend(machine, '\x01c'); throw err; });
    });
  }

  function readQemuStatesIndex() {
    try { return JSON.parse(window.localStorage.getItem(QEMU_STATES_KEY) || '[]'); } catch (e) { return []; }
  }
  function writeQemuStatesIndex(list) {
    try { window.localStorage.setItem(QEMU_STATES_KEY, JSON.stringify(list)); } catch (e) { /* best effort */ }
  }

  // The "-t<tag>" suffix names the machine layout the image was taken with; an image only restores onto the same layout.
  function qemuStateFilename(guestKey) {
    var tag = (QEMU_GUESTS[guestKey] || {}).tagShort;
    return 'qemu-' + guestKey + '-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + (tag ? '-t' + tag : '') + '.qemu.gz';
  }

  // "qemu-x86-2026-10-01T09-52-32-t9p.qemu.gz" -> epoch ms (the stamp is UTC), or 0.
  function qemuPointTimeFromName(name) {
    var m = /^qemu-[a-z0-9]+-(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)/.exec(String(name || ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
  }
  function qemuPointTimeText(ms) {
    if (!ms) { return '?'; }
    var d = new Date(ms);
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }
  function qemuPointSizeText(bytes) { return bytes ? (bytes >= 10485760 ? Math.round(bytes / 1048576) : (bytes / 1048576).toFixed(1)) + ' MB' : '?'; }
  function qemuPointCompatible(item, guestKey) {
    var guest = QEMU_GUESTS[guestKey] || {};
    if (item.source === 'browser') { return item.image === guest.imageTag; }
    return !!guest.tagShort && item.name.indexOf('-t' + guest.tagShort + '.') !== -1;
  }
  function qemuPointWhere(item) { return item.source === 'browser' ? 'browser' : 'FAP: ' + item.fap; }
  // One short line for menus: "2026-10-01 17:52 · 43 MB · browser" (or the name the user gave it).
  function qemuPointLine(item) {
    return (item.custom ? item.custom + ' — ' : '') + qemuPointTimeText(item.at) + ' · ' + qemuPointSizeText(item.size) + ' · ' + qemuPointWhere(item);
  }

  function saveQemuStateToBrowser(guestKey, gz) {
    var name = qemuStateFilename(guestKey);
    var file = new File([gz], name, { type: 'application/gzip' });
    return window.AiChatFileSink.save(file, 'client').then(function (saved) {
      var list = readQemuStatesIndex();
      list.push({ id: saved.id, name: name, guest: guestKey, size: gz.length, at: Date.now(), image: QEMU_GUESTS[guestKey].imageTag, label: '' });
      writeQemuStatesIndex(list);
      return name;
    });
  }

  function fapDirFor(label, mode, create) {
    return window.AiChatApp.resolveFapAccessPoint(label).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named "' + label + '"'); }
      return window.AiChatApp.checkFapPermission(rec, mode).then(function (granted) {
        if (!granted) { throw new Error('access to "' + rec.label + '" was not authorized'); }
        return rec.handle.getDirectoryHandle(QEMU_FAP_DIR, { create: !!create });
      });
    });
  }

  function saveQemuStateToFap(guestKey, gz, label) {
    var name = qemuStateFilename(guestKey);
    return fapDirFor(label, 'readwrite', true).then(function (dir) {
      return dir.getFileHandle(name, { create: true });
    }).then(function (fh) {
      return fh.createWritable().then(function (w) { return w.write(gz).then(function () { return w.close(); }); });
    }).then(function () { return name; });
  }

  function listQemuStates(guestKey, browserOnly) {
    var items = readQemuStatesIndex().filter(function (e) { return e.guest === guestKey; }).map(function (e) {
      var it = { source: 'browser', id: e.id, name: e.name, image: e.image, custom: e.label || '', size: e.size, at: e.at || qemuPointTimeFromName(e.name) };
      it.label = qemuPointLine(it);
      it.compatible = qemuPointCompatible(it, guestKey);
      return it;
    });
    var fapPromise = !browserOnly && window.AiChatFapStore ? window.AiChatFapStore.getAll().catch(function () { return []; }) : Promise.resolve([]);
    return fapPromise.then(function (points) {
      var chain = Promise.resolve();
      points.forEach(function (pt) {
        chain = chain.then(function () {
          return window.AiChatApp.resolveFapAccessPoint(pt.label).then(function (rec) {
            if (!rec || !rec.handle) { return; }
            // Listing needs read permission; do not pop a permission prompt just to open a menu.
            return rec.handle.queryPermission({ mode: 'read' }).then(function (perm) {
              if (perm !== 'granted') { return; }
              return rec.handle.getDirectoryHandle(QEMU_FAP_DIR).then(function (dir) {
                var it = dir.entries();
                function drain() {
                  return it.next().then(function (step) {
                    if (step.done) { return; }
                    var nm = step.value[0], handle = step.value[1];
                    if (handle.kind === 'file' && nm.indexOf('qemu-' + guestKey + '-') === 0 && /\.qemu\.gz$/.test(nm)) {
                      return handle.getFile().then(function (f) { return f; }, function () { return null; }).then(function (f) {
                        var it = { source: 'fap', fap: pt.label, name: nm, custom: '', size: f ? f.size : 0, at: qemuPointTimeFromName(nm) || (f ? f.lastModified : 0), dirHandle: dir, fileHandle: handle };
                        it.label = qemuPointLine(it);
                        it.compatible = qemuPointCompatible(it, guestKey);
                        items.push(it);
                        return drain();
                      });
                    }
                    return drain();
                  });
                }
                return drain();
              }, function () { /* no qemu-hibernate folder here */ });
            });
          }).catch(function () { /* unavailable access point */ });
        });
      });
      return chain;
    }).then(function () { return items; });
  }

  function loadQemuStateBytes(item) {
    if (item.source === 'browser') {
      return window.AiChatPersistentStorage.get(item.id).then(function (rec) {
        if (!rec) { throw new Error('that hibernate image is no longer in this browser\'s storage'); }
        return new Uint8Array(rec.arrayBuffer);
      });
    }
    if (item.fileHandle) { return item.fileHandle.getFile().then(function (f) { return f.arrayBuffer(); }).then(function (b) { return new Uint8Array(b); }); }
    return fapDirFor(item.fap, 'read', false).then(function (dir) { return dir.getFileHandle(item.name); })
      .then(function (fh) { return fh.getFile(); }).then(function (f) { return f.arrayBuffer(); })
      .then(function (b) { return new Uint8Array(b); });
  }

  function restoreQemuState(session, item) {
    var guestKey = session.qemuGuest || (session.qemuMachine && session.qemuMachine.guestKey);
    if (qemuMachine && qemuMachine.state !== 'stopped' && qemuMachine.state !== 'hibernated') {
      qemuSay([session], 'A QEMU machine is running -- hibernate it first, or reload the page, before restoring another state.', '31');
      return Promise.resolve(false);
    }
    var views = qemuMachine ? qemuMachine.views.slice() : [session];
    if (views.indexOf(session) === -1) { views.push(session); }
    qemuSay(views, 'Reading the hibernate image ...');
    return loadQemuStateBytes(item).then(function (gz) { return gunzipBytes(gz); }).then(function (raw) {
      var parts = unwrapQemuHibernate(raw);
      return bootQemuMachine(guestKey, views, parts.vm, parts.disk, parts.swap);
    }).then(function (machine) {
      if (!machine) { return false; }
      views.forEach(function (v) { attachQemuView(v, machine); });
      return true;
    }, function (err) { qemuSay(views, 'Restore failed: ' + String((err && err.message) || err), '31'); return false; });
  }

  // "/run-qemu-terminal-x86-restore-from-hibernate [from=<part of the image name>]":
  // restore the newest saved image (browser storage or a readable FAP folder).
  // Images under an explicit FAP path ("fap:<name>/<path>"): the path may be one
  // image file, or a folder (then its newest image, looking in a "qemu-hibernate"
  // sub-folder too -- where the Hibernate menu saves them).
  function listQemuStatesAtFapPath(guestKey, fapRef) {
    var ref = parseFapRef(fapRef);
    return window.AiChatApp.resolveFapAccessPoint(ref.nameOrId).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named "' + ref.nameOrId + '"'); }
      return window.AiChatApp.checkFapPermission(rec, 'read').then(function (granted) {
        if (!granted) { throw new Error('access to "' + rec.label + '" was not authorized'); }
        var parts = ref.path.split('/').filter(Boolean);
        function walk(dir, i) {
          if (i >= parts.length) { return Promise.resolve({ dir: dir }); }
          return dir.getDirectoryHandle(parts[i]).then(function (d) { return walk(d, i + 1); }, function (dirErr) {
            if (i !== parts.length - 1) { throw dirErr; }
            return dir.getFileHandle(parts[i]).then(function (fh) { return { file: fh }; }); // last segment is a file
          });
        }
        function fromDir(dir) {
          var found = [], it = dir.entries();
          function drain() {
            return it.next().then(function (step) {
              if (step.done) { return found; }
              var nm = step.value[0], h = step.value[1];
              if (h.kind === 'file' && nm.indexOf('qemu-' + guestKey + '-') === 0 && /\.qemu\.gz$/.test(nm)) {
                found.push({ source: 'fap', label: nm + ' (FAP: ' + rec.label + ')', fap: rec.label, name: nm, fileHandle: h, at: qemuPointTimeFromName(nm), compatible: qemuPointCompatible({ source: 'fap', name: nm }, guestKey) });
              }
              return drain();
            });
          }
          return drain();
        }
        return walk(rec.handle, 0).then(function (hit) {
          if (hit.file) { return [{ source: 'fap', label: hit.file.name + ' (FAP: ' + rec.label + ')', fap: rec.label, name: hit.file.name, fileHandle: hit.file, at: qemuPointTimeFromName(hit.file.name), compatible: qemuPointCompatible({ source: 'fap', name: hit.file.name }, guestKey) }]; }
          return fromDir(hit.dir).then(function (found) {
            if (found.length) { return found; }
            return hit.dir.getDirectoryHandle(QEMU_FAP_DIR).then(fromDir, function () { return []; });
          });
        });
      });
    });
  }

  // "/run-qemu-terminal-x86-restore-from-hibernate [fap:<name>/<path>] [from=<part of the image name>]":
  // restore the newest saved image -- from that FAP path when given, otherwise
  // from this browser's persistentStorage.
  function restoreNewestQemuState(session, guestKey, opts) {
    opts = opts || {};
    session.kind = 'qemu';
    session.qemuGuest = guestKey;
    if (qemuMachine && qemuMachine.state !== 'stopped' && qemuMachine.state !== 'hibernated') {
      qemuSay([session], 'A QEMU machine is already running on this page -- hibernate it first, or reload the page, before restoring a saved image.', '31');
      return Promise.resolve(false);
    }
    qemuSay([session], opts.fap ? 'Looking for hibernate images in ' + opts.fap + ' ...' : 'Looking for hibernate images in browser storage ...');
    var listing = opts.fap ? listQemuStatesAtFapPath(guestKey, opts.fap) : listQemuStates(guestKey, true);
    return listing.then(function (items) {
      if (opts.from) { items = items.filter(function (it) { return it.name.indexOf(opts.from) !== -1; }); }
      var usable = items.filter(function (it) { return it.compatible !== false; });
      if (items.length && !usable.length) {
        qemuSay([session], 'The saved image' + (items.length > 1 ? 's were' : ' was') + ' taken with an older machine layout and cannot be restored (open Hibernate > Manage hibernate points to remove ' + (items.length > 1 ? 'them' : 'it') + ').', '31');
        return false;
      }
      items = usable;
      if (!items.length) {
        qemuSay([session], (opts.fap ? 'No ' + guestKey + ' hibernate image found at ' + opts.fap : 'No saved ' + guestKey + ' hibernate image in browser storage') + (opts.from ? ' matching "' + opts.from + '"' : '') + '. Make one with the Hibernate menu of a running QEMU terminal' + (opts.fap ? '.' : ', or pass a File Access Point path: /run-qemu-terminal-' + guestKey + '-restore-from-hibernate fap:<name>/<path>.'), '31');
        return false;
      }
      items.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); }); // names carry an ISO timestamp
      var item = items[items.length - 1];
      qemuSay([session], 'Restoring ' + item.label + ' ...');
      return restoreQemuState(session, item);
    }).catch(function (err) {
      qemuSay([session], 'Could not read the hibernate image: ' + String((err && err.message) || err), '31');
      return false;
    });
  }

  // ------------------------------------------------------------------
  // "Manage hibernate points": every saved image (this browser's storage and
  // the File Access Point folders that are already authorized) in one table
  // -- restore, rename (browser-stored ones), export, delete, import, and a
  // clean-up for images taken with an older machine layout.
  // ------------------------------------------------------------------
  function deleteQemuPoint(item) {
    if (item.source === 'browser') {
      return Promise.resolve(window.AiChatPersistentStorage.delete(item.id)).catch(function () { /* already gone */ }).then(function () {
        writeQemuStatesIndex(readQemuStatesIndex().filter(function (e) { return e.id !== item.id; }));
      });
    }
    return window.AiChatApp.resolveFapAccessPoint(item.fap).then(function (rec) {
      if (!rec) { throw new Error('no File Access Point named "' + item.fap + '"'); }
      return window.AiChatApp.checkFapPermission(rec, 'readwrite').then(function (granted) {
        if (!granted) { throw new Error('write access to "' + rec.label + '" was not authorized'); }
        return item.dirHandle.removeEntry(item.name);
      });
    });
  }

  function renameQemuPoint(item, newLabel) {
    var list = readQemuStatesIndex();
    list.forEach(function (e) { if (e.id === item.id) { e.label = newLabel; } });
    writeQemuStatesIndex(list);
  }

  function exportQemuPoint(item) {
    return loadQemuStateBytes(item).then(function (gz) {
      var url = URL.createObjectURL(new Blob([gz], { type: 'application/gzip' }));
      var a = document.createElement('a');
      a.href = url; a.download = item.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    });
  }

  function openQemuPointsManager(session) {
    var guestKey = session.qemuGuest || (session.qemuMachine && session.qemuMachine.guestKey) || 'x86';
    var guest = QEMU_GUESTS[guestKey] || { label: guestKey };
    var $overlay = $('<div>').addClass('ai-chat-dialog-overlay ai-terminal-transfer-overlay');
    var $dialog = $('<div>').addClass('ai-chat-dialog ai-qemu-points-dialog');
    $dialog.append($('<h3>').text(tlabelFmt('hp_title', 'Hibernate points — {guest}', { guest: guest.label })));
    var $closeBtn = $('<button type="button">').addClass('ai-terminal-transfer-close').text('×');
    $closeBtn.on('click', function () { $overlay.remove(); });
    $dialog.prepend($closeBtn);
    var $summary = $('<div>').addClass('ai-qemu-points-summary');
    var $msg = $('<div>').addClass('ai-qemu-points-msg');
    var $tableHost = $('<div>').addClass('ai-qemu-points-table-host');
    var $foot = $('<div>').addClass('ai-qemu-points-foot');
    $dialog.append($summary).append($msg).append($tableHost).append($foot);
    $overlay.append($dialog);
    $overlay.on('click', function (event) { if (event.target === $overlay[0]) { $overlay.remove(); } });
    $(session.windowEl || 'body').append($overlay);

    function say(text, isError) { $msg.text(text || '').toggleClass('ai-qemu-points-error', !!isError); }
    function machineBusy() { var m = qemuMachine; return !!(m && m.state !== 'stopped' && m.state !== 'hibernated'); }

    function render() {
      $tableHost.empty().append($('<div>').addClass('ai-terminal-transfer-empty').text('…'));
      listQemuStates(guestKey).then(function (items) {
        items.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
        var total = items.reduce(function (n, it) { return n + (it.size || 0); }, 0);
        $summary.text(tlabelFmt('hp_total', '{n} hibernate point(s), {size} in total', { n: items.length, size: qemuPointSizeText(total) }));
        $tableHost.empty();
        if (!items.length) { $tableHost.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('hp_empty', '(no hibernate points yet — use Hibernate > Hibernate to browser storage)'))); }
        else {
          var $table = $('<table>').addClass('ai-qemu-points-table');
          $table.append($('<thead>').append($('<tr>')
            .append($('<th>').text(tlabel('hp_col_name', 'Name')))
            .append($('<th>').text(tlabel('hp_col_saved', 'Saved')))
            .append($('<th>').text(tlabel('hp_col_size', 'Size')))
            .append($('<th>').text(tlabel('hp_col_where', 'Where')))
            .append($('<th>').text(tlabel('hp_col_status', 'Status')))
            .append($('<th>'))));
          var $body = $('<tbody>');
          items.forEach(function (it) { $body.append(buildRow(it)); });
          $table.append($body);
          $tableHost.append($table);
        }
        var bad = items.filter(function (it) { return it.compatible === false; });
        $foot.empty();
        var $import = $('<button type="button">').text(tlabel('hp_import', 'Import file…'));
        var $file = $('<input type="file" accept=".gz,.qemu.gz,application/gzip">').hide();
        $import.on('click', function () { $file.trigger('click'); });
        $file.on('change', function () {
          var f = this.files && this.files[0];
          if (!f) { return; }
          f.arrayBuffer().then(function (buf) {
            var name = /^qemu-[a-z0-9]+-.*\.qemu\.gz$/.test(f.name) ? f.name : qemuStateFilename(guestKey);
            var file = new File([buf], name, { type: 'application/gzip' });
            return window.AiChatFileSink.save(file, 'client').then(function (saved) {
              var list = readQemuStatesIndex();
              list.push({ id: saved.id, name: name, guest: guestKey, size: buf.byteLength, at: qemuPointTimeFromName(name) || Date.now(), image: name.indexOf('-t' + (guest.tagShort || '') + '.') !== -1 ? guest.imageTag : 'imported', label: '' });
              writeQemuStatesIndex(list);
            });
          }).then(function () { say('Imported ' + f.name + '.'); render(); }, function (e) { say('Import failed: ' + String((e && e.message) || e), true); });
        });
        $foot.append($import).append($file);
        if (bad.length) {
          var $clean = $('<button type="button">').text(tlabelFmt('hp_delete_incompatible', 'Delete all incompatible ({n})', { n: bad.length }));
          $clean.on('click', function () {
            confirmInline($foot, tlabelFmt('hp_confirm_delete_incompat', 'Delete {n} image(s) taken with an older machine layout?', { n: bad.length }), tlabel('hp_delete', 'Delete')).then(function (yes) {
              if (!yes) { return; }
              bad.reduce(function (chain, it) { return chain.then(function () { return deleteQemuPoint(it).catch(function (e) { say(String((e && e.message) || e), true); }); }); }, Promise.resolve()).then(render);
            });
          });
          $foot.append($clean);
        }
      }, function (e) { $tableHost.empty(); say('Could not list hibernate points: ' + String((e && e.message) || e), true); });
    }

    function buildRow(it) {
      var $tr = $('<tr>');
      var $name = $('<td>').addClass('ai-qemu-points-name');
      function showName() {
        $name.empty().append($('<div>').addClass('ai-qemu-points-title').text(it.custom || qemuPointTimeText(it.at)).attr('title', it.name))
          .append($('<div>').addClass('ai-qemu-points-file').text(it.name));
      }
      showName();
      $tr.append($name);
      $tr.append($('<td>').text(qemuPointTimeText(it.at)));
      $tr.append($('<td>').text(qemuPointSizeText(it.size)));
      $tr.append($('<td>').text(qemuPointWhere(it)));
      $tr.append($('<td>').addClass(it.compatible === false ? 'ai-qemu-points-bad' : 'ai-qemu-points-ok')
        .text(it.compatible === false ? tlabel('hp_old', '⚠ older machine layout — cannot restore') : tlabel('hp_ok', '✓ restorable')));
      var $act = $('<td>').addClass('ai-qemu-points-actions');
      function btn(text, title, fn, disabled) {
        var $b = $('<button type="button">').text(text).attr('title', title || '').prop('disabled', !!disabled);
        $b.on('click', function (e) { e.preventDefault(); fn($b); });
        $act.append($b);
        return $b;
      }
      btn(tlabel('hp_restore', 'Restore'), machineBusy() ? 'A machine is running on this page -- hibernate it first, or reload the page' : '', function () {
        $overlay.remove();
        restoreQemuState(session, it);
      }, it.compatible === false || machineBusy());
      btn(tlabel('hp_rename', 'Rename'), it.source === 'browser' ? '' : 'Only images kept in browser storage can be renamed', function () {
        var $in = $('<input type="text">').addClass('ai-qemu-points-rename').val(it.custom || '').attr('placeholder', qemuPointTimeText(it.at));
        $name.empty().append($in);
        $in.trigger('focus');
        function commit() { renameQemuPoint(it, $.trim($in.val())); it.custom = $.trim($in.val()); showName(); }
        $in.on('keydown', function (e) { if (e.key === 'Enter') { commit(); } else if (e.key === 'Escape') { showName(); } }).on('blur', commit);
      }, it.source !== 'browser');
      btn(tlabel('hp_export', 'Export'), 'Download the image as a .qemu.gz file', function ($b) {
        $b.prop('disabled', true);
        exportQemuPoint(it).then(function () { $b.prop('disabled', false); }, function (e) { $b.prop('disabled', false); say('Export failed: ' + String((e && e.message) || e), true); });
      });
      btn(tlabel('hp_delete', 'Delete'), '', function () {
        confirmInline($foot, tlabelFmt('hp_confirm_delete', 'Delete "{name}"?', { name: it.custom || qemuPointTimeText(it.at) }), tlabel('hp_delete', 'Delete')).then(function (yes) {
          if (!yes) { return; }
          deleteQemuPoint(it).then(render, function (e) { say('Delete failed: ' + String((e && e.message) || e), true); });
        });
      });
      $tr.append($act);
      return $tr;
    }

    render();
  }

  // "💤 Hibernate" toolbar menu: save to browser storage / a FAP folder, or restore from one.
  function buildQemuHibernateMenu(session) {
    var wrap = document.createElement('span');
    wrap.className = 'ai-terminal-export-wrap';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-terminal-toolbar-btn';
    btn.textContent = '💤 ' + tlabel('hibernate_button', 'Hibernate') + ' ▾';
    var menu = document.createElement('div');
    menu.className = 'ai-terminal-export-menu';
    menu.style.display = 'none';
    menu.style.minWidth = '260px';

    function item(text, handler, disabled) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-terminal-export-item ai-qemu-point-item';
      b.textContent = text;
      b.title = text;
      if (disabled) { b.disabled = true; }
      b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); menu.style.display = 'none'; if (handler) { handler(); } });
      menu.appendChild(b);
    }
    function status(t) { var m = session.qemuMachine; qemuSay(m && m.views && m.views.length ? m : [session], t, '33'); }

    function hibernateTo(saver) {
      var machine = session.qemuMachine;
      hibernateQemuToBytes(machine, status).then(function (gz) {
        status('storing the image (' + Math.round(gz.length / 1048576) + ' MB compressed) ...');
        return saver(machine.guestKey, gz);
      }).then(function (name) {
        status('Hibernated: ' + name + '. Use Hibernate > Restore to bring it back.');
      }, function (err) { status('Hibernate failed: ' + String((err && err.message) || err)); });
    }

    function rebuild() {
      menu.innerHTML = '';
      var machine = session.qemuMachine;
      var running = machine && machine.state === 'running';
      item(tlabel('hibernate_to_browser', 'Hibernate to browser storage'), function () { hibernateTo(saveQemuStateToBrowser); }, !running);
      var faps = document.createElement('div');
      menu.appendChild(faps);
      var fapItems = [];
      (window.AiChatFapStore ? window.AiChatFapStore.getAll().catch(function () { return []; }) : Promise.resolve([])).then(function (points) {
        points.forEach(function (pt) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'ai-terminal-export-item';
          b.textContent = tlabel('hibernate_to_fap', 'Hibernate to FAP') + ': ' + pt.label;
          if (!running) { b.disabled = true; }
          b.addEventListener('click', function (e) {
            e.preventDefault(); e.stopPropagation(); menu.style.display = 'none';
            hibernateTo(function (g, gz) { return saveQemuStateToFap(g, gz, pt.label); });
          });
          menu.insertBefore(b, faps);
          fapItems.push(b);
        });
      });
      var sep = document.createElement('div');
      sep.className = 'ai-terminal-context-sep';
      menu.appendChild(sep);
      item(tlabel('hibernate_manage', '⚙ Manage hibernate points…'), function () { openQemuPointsManager(session); });
      if (window.AiChatQemuConf) { window.AiChatQemuConf.stateItems(machine, item); }
      var head = document.createElement('div');
      head.className = 'ai-terminal-context-item ai-terminal-context-header';
      head.textContent = tlabel('restore_from', 'Restore from hibernate') + ' ...';
      menu.appendChild(head);
      listQemuStates(session.qemuGuest || (machine && machine.guestKey)).then(function (items) {
        head.textContent = tlabel('restore_from', 'Restore from hibernate');
        items = items.filter(function (it) { return it.compatible !== false; });
        items.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
        if (!items.length) {
          var none = document.createElement('div');
          none.className = 'ai-terminal-context-item';
          none.style.color = '#888';
          none.textContent = tlabel('restore_none', 'no saved images found');
          menu.appendChild(none);
        }
        items.slice(0, 8).forEach(function (it) { item('💤 ' + qemuPointLine(it), function () { restoreQemuState(session, it); }, running); });
        if (items.length > 8) { item('… ' + (items.length - 8) + ' more (Manage hibernate points)', function () { openQemuPointsManager(session); }); }
      });
    }

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var open = menu.style.display !== 'none';
      document.querySelectorAll('.ai-terminal-export-menu').forEach(function (m) { m.style.display = 'none'; });
      if (!open) { rebuild(); menu.style.display = 'block'; }
    });
    document.addEventListener('click', function () { menu.style.display = 'none'; });
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  function mountTerminal(container, id, name, initialCommand, savedText, savedHistory, qemuGuest, qemuOpts) {
    return ensureXtermLoaded().then(function () {
      var settings = loadTerminalSettings();
      var termOpts = {
        convertEol: true, cursorBlink: true, fontFamily: settings.fontFamily, fontSize: settings.fontSize,
        scrollback: settings.scrollback, theme: TERMINAL_THEME_PRESETS[settings.theme] || TERMINAL_THEME_PRESETS['black-white']
      };
      if (settings.cols > 0) { termOpts.cols = settings.cols; }
      var term = new window.Terminal(termOpts);
      // Ctrl+Shift+C copies the selection (the terminal's usual copy key);
      // plain Ctrl+C stays the shell's interrupt. With nothing selected the key
      // goes on to the shell as before.
      term.attachCustomKeyEventHandler(function (e) {
        if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'C' || e.key === 'c')) {
          var sel = term.getSelection();
          if (sel) { copyTerminalSelection(sel); return false; }
        }
        return true;
      });
      var fitAddonRef = null;
      term.open(container);
      // Without this, xterm.js silently defaults to 80x24 regardless of
      // .ai-chat-terminal-container's real (520px-tall) CSS size -- fit()
      // measures the container's actual pixel size against the real
      // rendered character cell size (only available once open() has run)
      // and resizes the grid to match exactly, fixing the dead space /
      // undersized-scrollbar bug this was reported as. cols is fit()'d
      // too by design (matches the real container width), then
      // immediately overridden back if the user explicitly configured a
      // non-auto cols in Advance Settings -- fit() only owns rows in that
      // case, respecting the user's own explicit choice.
      if (window.FitAddon && window.FitAddon.FitAddon) {
        try {
          var fitAddon = new window.FitAddon.FitAddon();
          term.loadAddon(fitAddon);
          fitAddon.fit();
          fitAddonRef = fitAddon;
          if (settings.cols > 0 && term.cols !== settings.cols) { term.resize(settings.cols, term.rows); }
        } catch (e) { /* best-effort -- a failed fit just leaves the pre-existing 80x24 default, no worse than before this fix */ }
      }

      var session = {
        id: id, name: name, term: term, fsStore: null, cwd: '/work',
        history: [], historyIndex: 0, line: '', cursorPos: 0, activeProgram: null, ended: false,
        startedAt: Date.now(), hasFocus: true, inViewport: true, lastActiveAt: Date.now(), busy: false, execMarks: {}
      };
      if (qemuGuest) { session.kind = 'qemu'; }
      if (Array.isArray(savedHistory) && savedHistory.length) {
        session.history = savedHistory.slice();
        session.historyIndex = session.history.length;
      }
      container._terminalSession = session;
      session.container = container;
      session.guiHost = terminalGuiHost(session);
      session.fitAddon = fitAddonRef;
      if (termOpts.theme && termOpts.theme.background) { container.style.background = termOpts.theme.background; }
      $(container).addClass('ai-terminal-embed');
      // a terminal inside a /media-presentation slide (mountEmbedded) has no toolbar: it would be inserted next to the container, i.e. into the
      // slide's stage, one more row of buttons (transfer files / share / export) for every terminal that appears
      if (!container.hasAttribute('data-deck-embedded')) { addTerminalToolbar(container, session, name); }

      if (term.textarea) {
        term.textarea.addEventListener('focus', function () { session.hasFocus = true; session.lastActiveAt = Date.now(); });
        term.textarea.addEventListener('blur', function () { session.hasFocus = false; });
      }

      // xterm.js scrolls its own buffer on ANY wheel event over its
      // viewport, regardless of focus -- a real, reported UX problem for a
      // terminal embedded in a normal scrolling page: the user's mouse
      // passing over a terminal widget while scrolling the CONVERSATION
      // (not the terminal) gets "captured" by the terminal instead. A
      // capture-phase listener on the outer container fires before xterm's
      // own listener (attached deeper, on its viewport element) ever sees
      // the event -- stopPropagation() there simply keeps the event from
      // reaching xterm's handler at all, so the browser's normal default
      // (the page scrolls) applies untouched. Checked against the real DOM
      // focus (document.activeElement), not session.hasFocus -- that flag
      // defaults to true at creation for terminalSessionIsLive's own
      // resource-policy purposes, which would wrongly let wheel scroll get
      // captured immediately after mount, before the user ever actually
      // clicked into it.
      container.addEventListener('wheel', function (event) {
        if (document.activeElement !== term.textarea && !container.classList.contains('ai-terminal-in-window')) { event.stopPropagation(); }
      }, true);

      container.addEventListener('contextmenu', function (event) {
        if (event.shiftKey) { return; } // Shift+right-click: the browser's own menu
        openTerminalContextMenu(event, session);
      });

      if (qemuGuest) {
        // The QEMU guest owns this terminal: xterm-pty wires keyboard input
        // and output straight to the emulated serial console, so none of
        // the busybox shell below applies.
        if (qemuOpts && qemuOpts.lazy) {
          // A QEMU terminal left over from an earlier page load: do not boot
          // a ~400 MB machine on every reload (and block a restore) -- wait
          // for Enter.
          session.kind = 'qemu';
          session.qemuGuest = qemuGuest;
          // A terminal saved by the ARM commands, which were taken down: nothing can boot it.
          if (!QEMU_GUESTS[qemuGuest]) { qemuSay([session], '[QEMU terminal from an earlier page load -- the ' + qemuGuest + ' machine is no longer offered. Use /run-qemu-terminal-x86.]', '33'); return session; }
          qemuSay([session], '[QEMU terminal from an earlier page load -- no machine is running. Press Enter to boot a fresh one, or run /run-qemu-terminal-' + qemuGuest + '-restore-from-hibernate to continue from a saved image.]', '33');
          var booted = false;
          var lazyHook = term.onData(function (data) {
            if (booted || data.indexOf('\r') === -1) { return; }
            booted = true;
            lazyHook.dispose();
            startQemuGuest(session, qemuGuest);
          });
          return Promise.resolve(session);
        }
        if (qemuOpts && qemuOpts.restore) {
          return restoreNewestQemuState(session, qemuGuest, qemuOpts).then(function () { return session; });
        }
        return startQemuGuest(session, qemuGuest).then(function () { return session; });
      }

      term.write('WASM sandbox terminal (busybox ash). Type "help" for built-in commands, "exit" to end this session.\r\n');
      if (savedText) {
        term.write(savedText.replace(/\n/g, '\r\n'));
        term.write('\r\n\x1b[90m[the above is what the screen showed before this reload -- this is a fresh session, not the original program still running; re-type any command you still need]\x1b[0m');
      }
      term.onData(function (data) { if (!session.ended) { handleTerminalInput(session, data); } });

      if (initialCommand) {
        writePrompt(session);
        term.write(initialCommand + '\r\n');
        session.history.push(initialCommand);
        session.historyIndex = session.history.length;
        return runTerminalCommand(session, initialCommand).catch(function (err) {
          term.write('\x1b[31mcommand failed: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
        }).then(function () {
          if (!session.activeProgram) { writePrompt(session); }
          return persistSnapshot(session);
        }).then(function () { return session; });
      }
      writePrompt(session);
      return session;
    });
  }

  // Same PDF/PPTX/Markdown export trio every other assistant message
  // footer offers (see ai_chat.js's own EXPORT_BUTTONS) -- duplicated here
  // (small, self-contained list) rather than reaching across files for it,
  // same "small duplication over fragile cross-file coupling" convention
  // this plugin already follows elsewhere. Unlike a plain text reply,
  // there is no static "content" to export -- the export button reads the
  // terminal's REAL, CURRENT on-screen text at click time (not just
  // whatever it looked like the moment this button was built), wrapped in
  // a fenced code block so the existing generic markdown->PDF/PPTX
  // pipeline renders it as monospace text.
  var TERMINAL_EXPORT_BUTTONS = [
    { label: 'PDF', method: 'exportToPdf' },
    { label: 'PPTX', method: 'exportToPptx' },
    { label: 'Markdown', method: 'exportToMarkdownFile' }
  ];

  // One-shot export of the terminal's CURRENT screen in the chosen format.
  function runTerminalExport(container, name, method) {
    if (!window.AiChatMarkdown || typeof window.AiChatMarkdown[method] !== 'function') { return; }

    var session = container._terminalSession;
    var screenText = session ? captureScreenText(session) : '';

    if (method === 'exportToMarkdownFile') {
      var content = '# Terminal "' + name + '"\n\n```\n' + screenText + '\n```';
      window.AiChatMarkdown[method](content, 'Terminal ' + name);
      return;
    }

    // PDF/PPTX: render the terminal's CURRENT VIEWPORT (only what's
    // actually visible on screen right now, not the whole scrollback --
    // see captureViewportText's own comment, a real, confirmed user
    // correction) as a real black-background/light-text image (see
    // renderTerminalTextToCanvas's own comment on why this is drawn
    // ourselves rather than captured via a generic DOM screenshot
    // library) instead of plain unstyled Courier text -- a real user
    // request ("它應該要成為像是黑底白字的一張圖，要跟網頁上呈現的一樣").
    var canvas = renderTerminalTextToCanvas(session ? captureViewportText(session) : '');
    var dataUri = canvas.toDataURL('image/png');
    var imgContent = '# Terminal "' + name + '"\n\n![Terminal "' + name + '" output](' + dataUri + ')';
    window.AiChatMarkdown[method](imgContent, 'Terminal ' + name);
  }

  // A single "Export" button with a small format menu (PDF / PPTX /
  // Markdown) -- replaced the row of three links under every terminal.
  // Used in the terminal's toolbar and in the floating window's title bar.
  function buildTerminalExportMenu(container, name, buttonClass) {
    var wrap = document.createElement('span');
    wrap.className = 'ai-terminal-export-wrap';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = buttonClass;
    btn.textContent = '⬇ ' + tlabel('export_button', 'Export') + ' ▾';
    var menu = document.createElement('div');
    menu.className = 'ai-terminal-export-menu';
    menu.style.display = 'none';
    TERMINAL_EXPORT_BUTTONS.forEach(function (fmt) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'ai-terminal-export-item';
      item.textContent = fmt.label;
      item.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        menu.style.display = 'none';
        runTerminalExport(container, name, fmt.method);
      });
      menu.appendChild(item);
    });
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var open = menu.style.display !== 'none';
      document.querySelectorAll('.ai-terminal-export-menu').forEach(function (m) { m.style.display = 'none'; });
      menu.style.display = open ? 'none' : 'block';
    });
    document.addEventListener('click', function () { menu.style.display = 'none'; });
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  // Builds the same message-bubble markup every other assistant message
  // uses (.ai-chat-message.ai-chat-message-assistant), so a live terminal
  // widget looks identical whether it was just created by the AI or is a
  // history-mounted one from a reload.
  function buildTerminalMessageEl(name) {
    var $el = $('<div>').addClass('ai-chat-message ai-chat-message-assistant');
    $el.append($('<span>').addClass('ai-chat-role').text('assistant'));
    var $content = $('<div>').addClass('ai-chat-content');
    var $container = $('<div>').addClass('ai-chat-terminal-container');
    $content.append($container);
    $el.append($content);
    return { $el: $el, container: $container[0] };
  }

  // ============================================================
  // §10 terminal_cp_to/terminal_cp_from -- shared source/destination
  // resolution, reused as-is by both the AI-tool bridge below AND the
  // FileZilla-style transfer GUI (window.AiChatTerminalTransfer), matching
  // the reference's own explicit design intent ("重用cp_to/cp_from底層，
  // 不重寫邏輯" -- reuse the same underlying logic, don't reimplement it
  // for the GUI). No "real desktop disk path" option here (unlike the
  // reference) -- this is a web plugin, not a desktop app; the three real
  // sources/destinations are a File Access Point ref, a client-only file
  // this plugin already produced (client-file/ID), and a real Redmine
  // Attachment (server-resolved -- see terminal_tools.rb's own comment on
  // why the download url is never trusted from the model directly).
  // ============================================================
  function copyInlineFiles(session, params) {
    var files = params.resolved_inline || [];
    return ensureBashWasmLoaded().then(function (runtime) {
      return ensureTerminalFsStore(session, runtime);
    }).then(function (fsStore) {
      var base = resolvePath(session.cwd, params.dst_path), written = [], enc = new TextEncoder();
      files.forEach(function (f) {
        var rel = String(f.path || '').replace(/^\/+/, ''), name = f.single ? rel.split('/').pop() : rel;
        var dir = base.replace(/\/$/, '');
        var parts = name.split('/'); parts.pop();
        var cur = dir; parts.forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } });
        var target = dir + '/' + name;
        writeBytesToFs(fsStore, target, enc.encode(String(f.text || '')));
        written.push(target);
      });
      return persistSnapshot(session).then(function () { return { ok: true, files: written, count: written.length, source: 'skill files' }; });
    }, function (err) { return { ok: false, error: String((err && err.message) || err) }; });
  }

  function parseFapRef(ref) {
    var rest = ref.slice(4); // strip the leading "fap:"
    var slashIdx = rest.indexOf('/');
    return slashIdx === -1 ? { nameOrId: rest, path: '' } : { nameOrId: rest.slice(0, slashIdx), path: rest.slice(slashIdx + 1) };
  }

  // Walks from a FAP's root handle down to the PARENT directory of the
  // final path segment -- create=true makes any missing intermediate
  // directory along the way (needed when writing a destination path whose
  // parent folders don't exist yet); create=false just fails naturally if
  // one is missing (reading).  Returns {dirHandle, name} -- name is '' if
  // path itself was empty (the FAP root itself, e.g. destination is the
  // whole FAP with no sub-path -- caller decides what that means).
  // the `git` command's folder resolver: "fap:<label>/<dir>" -> the (created) directory handle, after the usual read/write permission check
  function isYoctoCommand(w) { return !!window.AiChatTerminalYocto && window.AiChatTerminalYocto.names.indexOf(w) !== -1; }
  function terminalGitHost() {
    var u = window.AiChatTerminalAssetUrls || {};
    var sshCfg = u.sshMuxUrl ? { muxUrl: u.sshMuxUrl, hosts: u.sshMuxHosts || [], libUrl: u.sshLibUrl, edUrl: u.sshEd25519Url, csrf: function () { var m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; } } : null;
    return { ssh: sshCfg ? { cfg: sshCfg, userId: u.currentUserId, ask: function (spec) { return window.AiChatBgJobs && window.AiChatApp ? window.AiChatBgJobs.ask(window.AiChatApp, spec) : Promise.resolve(null); } } : null,
      download: u.downloadRelayUrl ? { url: u.downloadRelayUrl, csrf: function () { var m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; }, ask: function (spec) { return window.AiChatBgJobs && window.AiChatApp ? window.AiChatBgJobs.ask(window.AiChatApp, spec) : Promise.resolve(null); } } : null,
      relay: u.gitRelayUrl ? { url: u.gitRelayUrl, userId: u.currentUserId, hosts: u.gitRelayHosts || [], csrf: function () { var m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; } } : null,
      resolveDir: function (refText, create) {
      var ref = parseFapRef(refText);
      return window.AiChatApp.resolveFapAccessPoint(ref.nameOrId).then(function (rec) {
        if (!rec) { throw new Error('git: no File Access Point named "' + ref.nameOrId + '"'); }
        return window.AiChatApp.checkFapPermission(rec, create ? 'readwrite' : 'read').then(function (granted) {
          if (!granted) { throw new Error('git: access to "' + rec.label + '" was not authorized'); }
          var chain = Promise.resolve(rec.handle);
          String(ref.path || '').split('/').filter(Boolean).forEach(function (seg) { chain = chain.then(function (d) { return d.getDirectoryHandle(seg, { create: !!create }); }); });
          return chain;
        });
      });
    } };
  }

  function fapResolveParentHandle(rootHandle, path, create) {
    var parts = String(path || '').split('/').filter(Boolean);
    if (!parts.length) { return Promise.resolve({ dirHandle: rootHandle, name: '' }); }
    var name = parts.pop();
    var dirPromise = Promise.resolve(rootHandle);
    parts.forEach(function (p) {
      dirPromise = dirPromise.then(function (d) { return d.getDirectoryHandle(p, { create: !!create }); });
    });
    return dirPromise.then(function (dir) { return { dirHandle: dir, name: name }; });
  }

  // Resolves a "src" argument into real bytes -- src is either a plain
  // "fap:.../..."/"client-file/ID" string (resolved entirely client-side),
  // or, for a real Redmine Attachment, the ALREADY-VALIDATED
  // {download_url, filename} terminal_tools.rb resolved server-side
  // (passed as resolvedAttachment; src itself is unused in that case).
  function resolveTerminalCopySource(src, resolvedAttachment) {
    if (resolvedAttachment) {
      return fetch(resolvedAttachment.download_url).then(function (resp) {
        if (!resp.ok) { throw new Error('failed to fetch attachment (HTTP ' + resp.status + ')'); }
        return resp.arrayBuffer();
      }).then(function (buf) {
        return { bytes: new Uint8Array(buf), filename: resolvedAttachment.filename, sourceLabel: 'attachment "' + resolvedAttachment.filename + '"' };
      });
    }
    var text = String(src || '');
    if (text.indexOf('fap:') === 0) {
      var ref = parseFapRef(text);
      return window.AiChatApp.resolveFapAccessPoint(ref.nameOrId).then(function (rec) {
        if (!rec) { throw new Error('no File Access Point named/id "' + ref.nameOrId + '"'); }
        return window.AiChatApp.checkFapPermission(rec, 'read').then(function (granted) {
          if (!granted) { throw new Error('access to "' + rec.label + '" was not authorized'); }
          return fapResolveParentHandle(rec.handle, ref.path, false).then(function (r) {
            if (!r.name) { throw new Error('src ref must point at a file, not the FAP root'); }
            return r.dirHandle.getFileHandle(r.name).then(function (fh) { return fh.getFile(); });
          });
        });
      }).then(function (file) {
        return file.arrayBuffer().then(function (buf) {
          return { bytes: new Uint8Array(buf), filename: file.name, sourceLabel: 'fap:' + ref.nameOrId + '/' + ref.path };
        });
      });
    }
    if (text.indexOf('client-file/') === 0) {
      return window.AiChatFileSink.resolve(text).then(function (r) {
        return r.blob.arrayBuffer().then(function (buf) {
          return { bytes: new Uint8Array(buf), filename: r.filename || 'file', sourceLabel: text };
        });
      });
    }
    return Promise.reject(new Error('unrecognized src "' + text + '" -- expected fap:<name>/<path>, client-file/ID, or an attachment id'));
  }

  // Resolves a "dst" argument (blank/undefined, or "fap:...") into an
  // actual write, returning {destination, ...} describing what happened.
  function writeTerminalCopyDestination(dst, bytes, filenameHint, mimeType) {
    var text = String(dst || '').trim();
    if (!text) {
      var file = new File([bytes], filenameHint, { type: mimeType || 'application/octet-stream' });
      return window.AiChatFileSink.save(file, 'client').then(function (saved) {
        return { destination: 'chat_download', client_file_id: saved.id, filename: filenameHint };
      });
    }
    if (text.indexOf('fap:') === 0) {
      var ref = parseFapRef(text);
      return window.AiChatApp.resolveFapAccessPoint(ref.nameOrId).then(function (rec) {
        if (!rec) { throw new Error('no File Access Point named/id "' + ref.nameOrId + '"'); }
        return window.AiChatApp.checkFapPermission(rec, 'readwrite').then(function (granted) {
          if (!granted) { throw new Error('write access to "' + rec.label + '" was not authorized'); }
          var isDirLike = !ref.path || /\/$/.test(ref.path);
          var effectivePath = isDirLike ? (ref.path.replace(/\/$/, '') ? ref.path.replace(/\/$/, '') + '/' + filenameHint : filenameHint) : ref.path;
          return fapResolveParentHandle(rec.handle, effectivePath, true).then(function (r) {
            return r.dirHandle.getFileHandle(r.name, { create: true });
          }).then(function (fh) { return fh.createWritable(); }).then(function (writable) {
            return writable.write(bytes).then(function () { return writable.close(); });
          }).then(function () {
            return { destination: 'fap', access_point: rec.label, path: effectivePath };
          });
        });
      });
    }
    return Promise.reject(new Error('unrecognized dst "' + text + '" -- expected omitted, or fap:<name>/<path-or-folder>'));
  }

  // ============================================================
  // §12 FileZilla-like transfer GUI (🔀 button in the export footer) --
  // a dual-pane file browser, per the 4 reference screenshots the user
  // supplied as the visual/interaction template: title "檔案傳輸 — 終端機
  // "NAME"", left pane with "💬 當下聊天"/"🔗 FAP" tabs, right pane a
  // checkbox folder browser of the sandbox rooted at "/", →/← arrow
  // buttons to copy between panes, a "刪除選取" button under each pane.
  // Every actual byte-move reuses §10's resolveTerminalCopySource/
  // writeTerminalCopyDestination -- this dialog is UI only, never a second
  // copy pipeline. Scope decision for this first version: only FILES are
  // selectable/transferable/deletable (a folder is navigable by clicking
  // its name, never checkable) -- recursive folder transfer/delete is real,
  // hard-to-reverse extra blast radius (especially for a real FAP disk
  // folder) not worth taking on in the same pass as the dual-pane browser
  // itself; can be added later as its own increment if actually needed.
  // ============================================================

  // A small inline "are you sure?" bar instead of window.confirm() -- this
  // plugin has an established, documented real incident where a native
  // confirm() dialog hangs Chrome DevTools Protocol automation (the Clear
  // button), so every new destructive action here avoids it on purpose.
  function formatBytes(bytes) {
    if (bytes == null || isNaN(bytes)) { return ''; }
    if (bytes < 1024) { return bytes + 'B'; }
    var units = ['KB', 'MB', 'GB'];
    var v = bytes / 1024;
    var i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + units[i];
  }

  // Formats in this user's own real Redmine timezone (window.
  // AiChatTerminalAssetUrls.userTimezone, a real IANA name like
  // "Asia/Taipei" from User#time_zone) rather than whatever timezone the
  // BROWSER happens to be running in -- a real, reported mismatch (a user
  // whose OS/browser timezone differs from their own Redmine account
  // setting was seeing the wrong local time here). Intl.DateTimeFormat
  // with a real IANA `timeZone` handles DST transitions correctly, unlike
  // a fixed-offset shortcut. Falls back to plain browser-local formatting
  // if no Redmine timezone is set or Intl can't resolve it (a name it
  // doesn't recognize, or a very old browser).
  var modifiedDateFormatter = null;
  function getModifiedDateFormatter() {
    if (modifiedDateFormatter !== null) { return modifiedDateFormatter; }
    var tz = (window.AiChatTerminalAssetUrls || {}).userTimezone;
    modifiedDateFormatter = false;
    if (tz) {
      try {
        modifiedDateFormatter = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
        });
      } catch (e) { modifiedDateFormatter = false; }
    }
    return modifiedDateFormatter;
  }

  // Real busybox `date` (and anything else in the sandbox reading the
  // wall clock) has no idea what timezone the user is actually in --
  // wasi-sh's own env defaults leave TZ unset, which the C library reads
  // as UTC. A real, reported bug: `date` showed UTC even for a user whose
  // Redmine account (and real local time) is UTC+8. Fixed by computing a
  // POSIX-style fixed-offset TZ string (from the SAME real IANA zone
  // formatModified above uses) and passing it as env.TZ to every
  // runtime.run() call below. POSIX TZ's own sign convention is inverted
  // from everyday "UTC+8" usage (the offset is how much to ADD to local
  // time to reach UTC, so a zone AHEAD of UTC needs a NEGATIVE number) --
  // this only captures a FIXED current offset, not real DST transition
  // rules (this sandbox has no tzdata to resolve a real IANA name
  // directly), an accepted simplification for a zone like Asia/Taipei
  // that never observes DST at all; a DST-observing zone would show a
  // stale offset only during the transition window.
  // HOME is the sandbox home (/work), like bash with HOME=/work: busybox expands `~` from it (an empty HOME gave `//examples`).
  function getSandboxTzEnv() {
    return Object.assign({ HOME: '/work' }, getSandboxTzEnvBase());
  }
  function getSandboxTzEnvBase() {
    var tz = (window.AiChatTerminalAssetUrls || {}).userTimezone;
    if (!tz) { return {}; }
    try {
      var parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date());
      var offsetPart = parts.filter(function (p) { return p.type === 'timeZoneName'; })[0];
      var m = offsetPart && /GMT([+-]\d+)(?::(\d+))?/.exec(offsetPart.value);
      if (!m) { return {}; }
      var hours = parseInt(m[1], 10);
      var minutes = m[2] ? parseInt(m[2], 10) : 0;
      var posixHours = -hours;
      var posixOffset = posixHours + (minutes ? ':' + minutes : '');
      return { TZ: 'UTC' + (posixOffset >= 0 ? '+' : '') + posixOffset };
    } catch (e) { return {}; }
  }

  function formatModified(ms) {
    if (!ms) { return ''; }
    var d = new Date(ms);
    var formatter = getModifiedDateFormatter();
    if (formatter) {
      // en-CA's own date part order is already YYYY-MM-DD; just needs the
      // comma+space formatToParts inserts before the time swapped for one.
      return formatter.format(d).replace(', ', ' ');
    }
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // Every user-facing string in the transfer GUI reads through here instead
  // of a hardcoded literal -- other users on the same Redmine instance may
  // not be Chinese-locale, and this dialog needs to follow the SAME
  // `l(:key)` -> data/bootstrap-global -> JS fallback convention the rest of
  // this plugin already uses everywhere else (ai_chat_terminal.js has no
  // `self.$app` of its own to read `.data()` from, so index.html.erb
  // populates window.AiChatTerminalLabels once instead). The fallback
  // string is always English, matching what every other `|| 'fallback'` in
  // this codebase already does.
  function tlabel(key, fallback) {
    var labels = window.AiChatTerminalLabels || {};
    var v = labels[key];
    return (v != null && v !== '') ? v : fallback;
  }

  function tlabelFmt(key, fallback, vars) {
    var s = tlabel(key, fallback);
    Object.keys(vars || {}).forEach(function (k) { s = s.split('{' + k + '}').join(vars[k]); });
    return s;
  }

  // Shared by every pane's file listing (FAP file view, Redmine Workspace,
  // the sandbox itself) -- folders always sort first regardless of the
  // active column, matching a real file manager; within that, the clicked
  // column decides order (name: locale-aware string compare, modified/size:
  // numeric).
  function sortEntries(entries, sortState) {
    var col = sortState.col, dir = sortState.dir;
    var sorted = entries.slice();
    sorted.sort(function (a, b) {
      if (!!a.isDir !== !!b.isDir) { return a.isDir ? -1 : 1; }
      if (col === 'name' || col === 'tag') { return dir * String(a[col] || '').localeCompare(String(b[col] || '')); }
      return dir * ((a[col] || 0) - (b[col] || 0));
    });
    return sorted;
  }

  // A column's real pixel width lives in ONE CSS custom property on the
  // dialog element (--ai-terminal-col-<key>) -- every row (header and
  // every data row, current or future) reads that same property, so a
  // drag only ever needs to touch this ONE value, never any individual
  // row's own DOM. Dragging past MIN_COL_WIDTH is clamped, not blocked,
  // so a fast drag never gets "stuck" needing exact pixel precision to
  // recover.
  var RESIZABLE_COL_MIN_WIDTH = 44;

  function wireColumnResize($handle, dialogEl, cssVarName) {
    $handle.on('mousedown', function (event) {
      event.preventDefault();
      var startX = event.pageX;
      var startWidth = parseFloat(getComputedStyle(dialogEl).getPropertyValue(cssVarName)) || 100;
      $handle.addClass('resizing');
      function onMove(moveEvent) {
        var next = Math.max(RESIZABLE_COL_MIN_WIDTH, startWidth + (moveEvent.pageX - startX));
        dialogEl.style.setProperty(cssVarName, next + 'px');
      }
      function onUp() {
        $handle.removeClass('resizing');
        $(document).off('mousemove', onMove).off('mouseup', onUp);
      }
      $(document).on('mousemove', onMove).on('mouseup', onUp);
    });
  }

  // hasTagColumn: the chat/Redmine-Workspace tabs' rows end with an extra
  // "sent"/"pending"/"Generated"/"Uploaded" tag span (.ai-terminal-transfer-
  // row-tag, a real fixed width in CSS) that the FAP/sandbox rows don't
  // have -- a real, reported misalignment bug: the header used to have no
  // matching cell for it at all, so every OTHER column silently drifted
  // out of alignment with the data rows below by that tag column's own
  // width. Given a real header cell here for consistency (with sorting,
  // matching the other 3), even though "Type" is a coarser sort key than
  // the others.
  function buildTableHeader(sortState, onSort, dialogEl, hasTagColumn) {
    var $header = $('<div>').addClass('ai-terminal-transfer-row ai-terminal-transfer-header');
    $header.append($('<span>').addClass('ai-terminal-transfer-row-checkbox-spacer'));
    var columns = [
      ['name', tlabel('transfer_col_name', 'Name'), 'ai-terminal-transfer-row-name', null],
      ['modified', tlabel('transfer_col_modified', 'Last modified'), 'ai-terminal-transfer-row-modified', '--ai-terminal-col-modified'],
      ['size', tlabel('transfer_col_size', 'Size'), 'ai-terminal-transfer-row-size', '--ai-terminal-col-size']
    ];
    if (hasTagColumn) { columns.push(['tag', tlabel('transfer_col_type', 'Type'), 'ai-terminal-transfer-row-tag', null]); }
    columns.forEach(function (col) {
      var key = col[0], label = col[1], widthClass = col[2], cssVar = col[3];
      var arrow = sortState.col === key ? (sortState.dir === 1 ? ' ▲' : ' ▼') : '';
      var $h = $('<span>').addClass(widthClass + ' ai-terminal-transfer-header-col').text(label + arrow);
      $h.on('click', function () {
        if (sortState.col === key) { sortState.dir *= -1; } else { sortState.col = key; sortState.dir = 1; }
        onSort();
      });
      // Only a column with a real CSS variable (modified/size) is
      // draggable -- name always just fills whatever space the others
      // leave behind, and tag has a plain fixed width (a 4th draggable
      // handle for a coarse two-value column wasn't worth the complexity).
      if (cssVar && dialogEl) {
        var $resizeHandle = $('<span>').addClass('ai-terminal-transfer-col-resize-handle');
        $resizeHandle.on('click', function (event) { event.stopPropagation(); }); // don't ALSO trigger the sort click above
        wireColumnResize($resizeHandle, dialogEl, cssVar);
        $h.append($resizeHandle);
      }
      $header.append($h);
    });
    return $header;
  }

  function confirmInline($host, message, confirmLabel) {
    return new Promise(function (resolve) {
      $host.find('.ai-terminal-transfer-confirm').remove();
      var $bar = $('<div>').addClass('ai-terminal-transfer-confirm');
      $bar.append($('<span>').text(message));
      var $yes = $('<button type="button">').addClass('ai-terminal-transfer-confirm-yes').text(confirmLabel || tlabel('transfer_delete', 'Delete'));
      var $no = $('<button type="button">').addClass('ai-terminal-transfer-confirm-no').text(tlabel('transfer_cancel', 'Cancel'));
      $yes.on('click', function () { $bar.remove(); resolve(true); });
      $no.on('click', function () { $bar.remove(); resolve(false); });
      $bar.append($yes).append($no);
      $host.append($bar);
    });
  }

  // Every distinct chat attachment reference visible right now: already-
  // rendered history (any client-file/ID link anywhere in the transcript,
  // plus a real Redmine attachment download link) and not-yet-sent compose-
  // box attachments (window.AiChatApp.pendingAttachments). Deduped by ref.
  function collectChatAttachmentRefs() {
    var seen = {};
    var refs = [];
    document.querySelectorAll('#ai-chat-messages a[href^="client-file/"]').forEach(function (a) {
      var href = a.getAttribute('href');
      if (seen[href]) { return; }
      seen[href] = true;
      var label = (a.textContent || href).replace(/^[^\w.]+/, '').trim() || href;
      refs.push({ src: href, label: label, sent: true });
    });
    document.querySelectorAll('#ai-chat-messages a[href*="/attachments/download/"]').forEach(function (a) {
      var href = a.getAttribute('href');
      var m = href.match(/\/attachments\/download\/(\d+)(?:\/([^?#]+))?/);
      if (!m || seen[href]) { return; }
      seen[href] = true;
      refs.push({ src: m[1], resolvedAttachment: { download_url: href, filename: decodeURIComponent(m[2] || ('attachment-' + m[1])) },
        label: decodeURIComponent(m[2] || a.textContent || ('attachment ' + m[1])), sent: true });
    });
    (window.AiChatApp && window.AiChatApp.pendingAttachments || []).forEach(function (p, idx) {
      if (p.client_file_id) {
        var ref = 'client-file/' + p.client_file_id;
        if (seen[ref]) { return; }
        seen[ref] = true;
        refs.push({ src: ref, label: p.filename, sent: false, pendingIndex: idx, size: p.size });
      } else if (p.attachment_id) {
        if (seen['pending-' + p.attachment_id]) { return; }
        seen['pending-' + p.attachment_id] = true;
        refs.push({ src: String(p.attachment_id), resolvedAttachment: { download_url: p.url, filename: p.filename },
          label: p.filename, sent: false, pendingIndex: idx, size: p.size });
      }
    });
    return refs;
  }

  function sandboxDirEntries(fsStore, absPath) {
    var names = fsStore.readdirSync(absPath) || [];
    return names.filter(function (n) { return n !== '.' && n !== '..'; }).map(function (n) {
      var full = (absPath === '/' ? '' : absPath) + '/' + n;
      var isDir = isDirFs(fsStore, full);
      var size = null, modified = 0;
      try { var st = fsStore.statSync(full); modified = st.mtimeMs || 0; if (!isDir) { size = st.size; } } catch (e) { /* race with a concurrent delete -- leave blank */ }
      return { name: n, path: full, isDir: isDir, size: size, modified: modified };
    }).sort(function (a, b) { return (b.isDir - a.isDir) || a.name.localeCompare(b.name); });
  }

  function openTerminalTransferDialog(session) {
    var state = {
      session: session, leftTab: 'chat', fapRec: null, fapPath: '', fapDirHandle: null, rightPath: session.kind === 'qemu' ? '/' : (session.cwd || '/work'), fsStore: null,
      chatSort: { col: 'name', dir: 1 }, fapSort: { col: 'name', dir: 1 },
      workspaceSort: { col: 'modified', dir: -1 }, rightSort: { col: 'name', dir: 1 }
    };

    var $overlay = $('<div>').addClass('ai-chat-dialog-overlay ai-terminal-transfer-overlay');
    var $dialog = $('<div>').addClass('ai-chat-dialog ai-terminal-transfer-dialog');
    $dialog.append($('<h3>').text(tlabelFmt('transfer_title', 'File Transfer — Terminal "{name}"', { name: session.name })));

    var $body = $('<div>').addClass('ai-terminal-transfer-body');
    var $left = $('<div>').addClass('ai-terminal-transfer-pane ai-terminal-transfer-pane-left');
    var $arrows = $('<div>').addClass('ai-terminal-transfer-arrows');
    var $right = $('<div>').addClass('ai-terminal-transfer-pane ai-terminal-transfer-pane-right');
    $body.append($left).append($arrows).append($right);
    $dialog.append($body);

    var $toRight = $('<button type="button">').addClass('ai-terminal-transfer-arrow-btn').text('→');
    var $toLeft = $('<button type="button">').addClass('ai-terminal-transfer-arrow-btn').text('←');
    $arrows.append($toRight).append($toLeft);

    var $closeBtn = $('<button type="button">').addClass('ai-terminal-transfer-close').text('×');
    $closeBtn.on('click', function () { $overlay.remove(); });
    $dialog.prepend($closeBtn);
    $overlay.append($dialog);
    $overlay.on('click', function (event) { if (event.target === $overlay[0]) { $overlay.remove(); } });
    // Inside the floating terminal window when there is one: in real full
    // screen only the full-screen element's own subtree is visible, so a
    // dialog parked on <body> would be hidden behind it entirely.
    $(session.windowEl || 'body').append($overlay);

    function ensureFsStore() {
      if (state.fsStore) { return Promise.resolve(state.fsStore); }
      return getSessionFsStore(session).then(function (fsStore) {
        state.fsStore = fsStore;
        return fsStore;
      });
    }

    function renderChatTab() {
      $left.empty();
      var $tabs = buildTabsBar();
      $left.append($tabs);
      var $list = $('<div>').addClass('ai-terminal-transfer-list');
      var refs = collectChatAttachmentRefs();
      refs.forEach(function (r) { r.name = r.label; r.tag = r.sent ? 'sent' : 'pending'; if (r.modified == null) { r.modified = 0; } });
      if (!refs.length) {
        $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('transfer_no_chat_attachments', '(no chat attachments yet)')));
      } else {
        $list.append(buildTableHeader(state.chatSort, renderChatTab, $dialog[0], true));
      }
      sortEntries(refs, state.chatSort).forEach(function (ref) {
        var $row = $('<label>').addClass('ai-terminal-transfer-row');
        var $cb = $('<input type="checkbox">').data('ref', ref);
        $row.append($cb);
        $row.append($('<span>').addClass('ai-terminal-transfer-row-name').text(ref.label));
        $row.append($('<span>').addClass('ai-terminal-transfer-row-modified').text(formatModified(ref.modified)));
        var $size = $('<span>').addClass('ai-terminal-transfer-row-size');
        $row.append($size);
        $row.append($('<span>').addClass('ai-terminal-transfer-row-tag').text(ref.sent ? tlabel('transfer_tag_sent', 'sent') : tlabel('transfer_tag_pending', 'pending')));
        $list.append($row);

        if (ref.size != null) {
          $size.text(formatBytes(ref.size));
        } else if (ref.resolvedAttachment) {
          // A real Redmine attachment link scanned out of already-sent
          // history -- no size travels with the DOM link itself, so ask the
          // server via a plain HEAD (cheap, no body transferred).
          fetch(ref.resolvedAttachment.download_url, { method: 'HEAD', credentials: 'same-origin' }).then(function (resp) {
            var len = resp.headers.get('Content-Length');
            if (len) { $size.text(formatBytes(Number(len))); }
          }, function () { /* leave blank */ });
        } else if (ref.src && ref.src.indexOf('client-file/') === 0 && window.AiChatFileSink) {
          // An already-sent client-file link -- resolve locally through
          // IndexedDB (no network involved) to read the real blob size.
          window.AiChatFileSink.resolve(ref.src).then(function (r) {
            if (r && r.blob) { $size.text(formatBytes(r.blob.size)); }
          }, function () { /* leave blank */ });
        }
      });
      $left.append($list);
      $left.append(buildDeleteBar(function () {
        var checked = $list.find('input:checked').map(function () { return $(this).data('ref'); }).get();
        var deletable = checked.filter(function (r) { return r.pendingIndex != null; });
        if (!deletable.length) { return; }
        confirmInline($left, tlabelFmt('transfer_remove_confirm', 'Remove {count} not-yet-sent attachment(s) from the compose box?', { count: deletable.length }), tlabel('transfer_remove', 'Remove')).then(function (ok) {
          if (!ok) { return; }
          deletable.sort(function (a, b) { return b.pendingIndex - a.pendingIndex; }).forEach(function (r) {
            window.AiChatApp.pendingAttachments.splice(r.pendingIndex, 1);
          });
          window.AiChatApp.renderPendingAttachments();
          renderChatTab();
        });
      }));
    }

    function fapDirHandleFor(rec, path) {
      var parts = String(path || '').split('/').filter(Boolean);
      var p = Promise.resolve(rec.handle);
      parts.forEach(function (name) { p = p.then(function (d) { return d.getDirectoryHandle(name); }); });
      return p;
    }

    function renderFapTab() {
      $left.empty();
      $left.append(buildTabsBar());
      var $list = $('<div>').addClass('ai-terminal-transfer-list');
      $left.append($list);

      if (!state.fapRec) {
        (window.AiChatFapStore ? window.AiChatFapStore.getAll() : Promise.resolve([])).then(function (points) {
          if (!(points || []).length) { $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('transfer_no_authorized_folders', '(no authorized folders)'))); return; }
          points.forEach(function (rec) {
            var $row = $('<div>').addClass('ai-terminal-transfer-row ai-terminal-transfer-row-folder');
            $row.append($('<span>').text('📁 ' + rec.label));
            var $badge = $('<span>').addClass('ai-terminal-transfer-reauth-badge').hide();
            $row.append($badge);
            $list.append($row);

            // queryPermission (unlike requestPermission) needs no user gesture,
            // so every FAP's real current status can be shown proactively in
            // the list -- matching the reference's own "🔒 needs
            // re-authorization" badge per row, not just discovered after a
            // click, and the SAME check Configure > File Access's own
            // loadFapList already uses (readwrite, since that's the more
            // inclusive grant this dialog's ← direction also needs).
            rec.handle.queryPermission({ mode: 'readwrite' }).then(function (status) {
              if (status === 'granted') {
                $row.off('click').on('click', function () { state.fapRec = rec; state.fapPath = ''; renderFapTab(); });
                return;
              }
              $badge.text('🔒 ' + tlabel('fapReauthorize', 'Needs re-authorization')).show();
              // requestPermission() needs a real, un-lost user gesture --
              // called directly inside this click handler (not nested behind
              // an earlier await), same reasoning loadFapList's own
              // $reauth.on('click', ...) already relies on.
              $row.off('click').on('click', function () {
                rec.handle.requestPermission({ mode: 'readwrite' }).then(function (granted) {
                  if (granted !== 'granted') { return; }
                  state.fapRec = rec; state.fapPath = '';
                  renderFapTab();
                });
              });
            });
          });
        });
        return;
      }

      var $crumb = $('<div>').addClass('ai-terminal-transfer-breadcrumb');
      var $back = $('<button type="button">').text('⬅ ' + (state.fapPath ? state.fapPath.split('/').slice(0, -1).join('/') || state.fapRec.label : tlabel('transfer_fap_list', 'FAP list')));
      $back.on('click', function () {
        if (!state.fapPath) { state.fapRec = null; } else { state.fapPath = state.fapPath.split('/').slice(0, -1).join('/'); }
        renderFapTab();
      });
      $crumb.append($back).append($('<span>').text(' ' + state.fapRec.label + (state.fapPath ? '/' + state.fapPath : '')));
      $left.prepend($crumb);
      $list.append(buildTableHeader(state.fapSort, renderFapTab, $dialog[0]));

      fapDirHandleFor(state.fapRec, state.fapPath).then(drainDirHandleEntries).then(function (entries) {
        var rows = entries.map(function (entry) {
          return { name: entry[0], handle: entry[1], isDir: entry[1].kind === 'directory', size: 0, modified: 0 };
        });
        sortEntries(rows, state.fapSort).forEach(function (row) {
          var name = row.name, handle = row.handle;
          var rel = state.fapPath ? state.fapPath + '/' + name : name;
          if (row.isDir) {
            var $row = $('<div>').addClass('ai-terminal-transfer-row ai-terminal-transfer-row-folder');
            $row.append($('<span>').addClass('ai-terminal-transfer-row-name').text('📁 ' + name));
            $row.on('click', function () { state.fapPath = rel; renderFapTab(); });
            $list.append($row);
          } else {
            var $frow = $('<label>').addClass('ai-terminal-transfer-row');
            var $cb = $('<input type="checkbox">').data('ref', { src: 'fap:' + state.fapRec.label + '/' + rel, label: name });
            $frow.append($cb).append($('<span>').addClass('ai-terminal-transfer-row-name').text(name));
            var $modified = $('<span>').addClass('ai-terminal-transfer-row-modified');
            var $size = $('<span>').addClass('ai-terminal-transfer-row-size');
            $frow.append($modified).append($size);
            handle.getFile().then(function (file) {
              $size.text(formatBytes(file.size));
              $modified.text(formatModified(file.lastModified));
            }, function () { /* size/modified just stay blank */ });
            $list.append($frow);
          }
        });
      }, function (err) {
        $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabelFmt('transfer_could_not_list', 'could not list: {error}', { error: String((err && err.message) || err) })));
      });

      $left.append(buildDeleteBar(function () {
        var checked = $list.find('input:checked').map(function () { return $(this).data('ref'); }).get();
        if (!checked.length) { return; }
        confirmInline($left, tlabelFmt('transfer_delete_fap_confirm', 'Permanently delete {count} file(s) from your real disk folder "{label}"? This cannot be undone.', { count: checked.length, label: state.fapRec.label }), tlabel('transfer_delete_from_disk', 'Delete from disk')).then(function (ok) {
          if (!ok) { return; }
          Promise.all(checked.map(function (r) {
            var parts = r.src.slice(('fap:' + state.fapRec.label + '/').length).split('/');
            var filename = parts.pop();
            return fapDirHandleFor(state.fapRec, parts.join('/')).then(function (dir) { return dir.removeEntry(filename); });
          })).then(function () { renderFapTab(); }, function (err) {
            $left.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabelFmt('transfer_delete_failed', 'delete failed: {error}', { error: String((err && err.message) || err) })));
          });
        });
      }));
    }

    function buildTabsBar() {
      var $tabs = $('<div>').addClass('ai-terminal-transfer-tabs');
      var $chatTab = $('<button type="button">').addClass('ai-terminal-transfer-tab').text(tlabel('transfer_tab_chat', '💬 Current Chat'));
      var $fapTab = $('<button type="button">').addClass('ai-terminal-transfer-tab').text(tlabel('transfer_tab_fap', '🔗 FAP'));
      var $workspaceTab = $('<button type="button">').addClass('ai-terminal-transfer-tab').text(tlabel('transfer_tab_workspace', '🗄 Redmine Workspace'));
      $chatTab.toggleClass('active', state.leftTab === 'chat');
      $fapTab.toggleClass('active', state.leftTab === 'fap');
      $workspaceTab.toggleClass('active', state.leftTab === 'workspace');
      $chatTab.on('click', function () { state.leftTab = 'chat'; renderChatTab(); });
      $fapTab.on('click', function () { state.leftTab = 'fap'; renderFapTab(); });
      $workspaceTab.on('click', function () { state.leftTab = 'workspace'; renderWorkspaceTab(); });
      $tabs.append($chatTab).append($fapTab).append($workspaceTab);
      return $tabs;
    }

    // "Redmine Workspace" tab -- this user's own already-stored AI Chat
    // attachments (RedmineAiChat::WorkspaceFiles server-side), flat (no
    // subfolders, matching a Redmine Attachment container's own shape).
    // Reuses the exact same resolvedAttachment shape collectChatAttachmentRefs
    // already builds for a real attachment link, so → still goes through
    // resolveTerminalCopySource with zero new branching there.
    function renderWorkspaceTab() {
      $left.empty();
      $left.append(buildTabsBar());
      var $list = $('<div>').addClass('ai-terminal-transfer-list');
      $left.append($list);
      listRedmineWorkspaceFiles().then(function (files) {
        if (!files.length) { $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('transfer_no_workspace_files', '(no files yet)'))); return; }
        $list.append(buildTableHeader(state.workspaceSort, renderWorkspaceTab, $dialog[0], true));
        var rows = files.map(function (file) { return { name: file.filename, size: file.size, modified: (file.created_on_ts || 0) * 1000, tag: file.source, file: file }; });
        sortEntries(rows, state.workspaceSort).forEach(function (row) {
          var file = row.file;
          var $row = $('<label>').addClass('ai-terminal-transfer-row');
          var ref = { src: String(file.id), resolvedAttachment: { download_url: file.url, filename: file.filename }, label: file.filename, size: file.size, workspaceFileId: file.id };
          var $cb = $('<input type="checkbox">').data('ref', ref);
          $row.append($cb);
          $row.append($('<span>').addClass('ai-terminal-transfer-row-name').text(file.filename));
          $row.append($('<span>').addClass('ai-terminal-transfer-row-modified').text(formatModified(row.modified)));
          $row.append($('<span>').addClass('ai-terminal-transfer-row-size').text(formatBytes(file.size)));
          $row.append($('<span>').addClass('ai-terminal-transfer-row-tag').text(file.source === 'generated' ? tlabel('transfer_tag_generated', 'Generated') : tlabel('transfer_tag_uploaded', 'Uploaded')));
          $list.append($row);
        });
      }, function (err) {
        $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabelFmt('transfer_could_not_list', 'could not list: {error}', { error: String((err && err.message) || err) })));
      });
      $left.append(buildDeleteBar(function () {
        var checked = $list.find('input:checked').map(function () { return $(this).data('ref'); }).get();
        if (!checked.length) { return; }
        confirmInline($left, tlabelFmt('transfer_delete_workspace_confirm', 'Permanently delete {count} file(s) from your Redmine workspace? This cannot be undone.', { count: checked.length }), tlabel('transfer_delete', 'Delete')).then(function (ok) {
          if (!ok) { return; }
          var deleteUrlBase = (window.AiChatTerminalAssetUrls || {}).workspaceFilesUrl;
          Promise.all(checked.map(function (r) {
            return $.ajax({ url: deleteUrlBase + '/' + r.workspaceFileId, method: 'DELETE', dataType: 'json' });
          })).then(function () { renderWorkspaceTab(); }, function () {
            $left.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('transfer_delete_failed_plain', 'delete failed')));
          });
        });
      }));
    }

    function buildDeleteBar(onClick) {
      var $bar = $('<div>').addClass('ai-terminal-transfer-delete-bar');
      var $btn = $('<button type="button">').addClass('ai-terminal-transfer-delete-btn').text(tlabel('transfer_delete_selected', '🗑 Delete Selected'));
      $btn.on('click', onClick);
      $bar.append($btn);
      return $bar;
    }

    function renderLeft() {
      if (state.leftTab === 'fap') { renderFapTab(); } else if (state.leftTab === 'workspace') { renderWorkspaceTab(); } else { renderChatTab(); }
    }

    function renderRight() {
      $right.empty();
      var $crumb = $('<div>').addClass('ai-terminal-transfer-breadcrumb');
      var $up = $('<button type="button">').text(tlabel('transfer_up', '⬆ up')).prop('disabled', state.rightPath === '/');
      $up.on('click', function () {
        var parts = state.rightPath.split('/').filter(Boolean);
        parts.pop();
        state.rightPath = '/' + parts.join('/');
        renderRight();
      });
      $crumb.append($up).append($('<span>').text(' ' + (session.kind === 'qemu' ? 'guest:/mnt/share' + (state.rightPath === '/' ? '' : state.rightPath) : state.rightPath)));
      $right.append($crumb);
      var $list = $('<div>').addClass('ai-terminal-transfer-list');
      $right.append($list);

      ensureFsStore().then(function (fsStore) {
        var entries = sandboxDirEntries(fsStore, state.rightPath);
        if (!entries.length) { $list.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabel('transfer_empty', '(empty)'))); return; }
        $list.append(buildTableHeader(state.rightSort, renderRight, $dialog[0]));
        sortEntries(entries, state.rightSort).forEach(function (entry) {
          if (entry.isDir) {
            var $row = $('<div>').addClass('ai-terminal-transfer-row ai-terminal-transfer-row-folder');
            $row.append($('<span>').addClass('ai-terminal-transfer-row-name').text('📁 ' + entry.name));
            $row.on('click', function () { state.rightPath = entry.path; renderRight(); });
            $list.append($row);
          } else {
            var $frow = $('<label>').addClass('ai-terminal-transfer-row');
            var $cb = $('<input type="checkbox">').data('path', entry.path);
            $frow.append($cb).append($('<span>').addClass('ai-terminal-transfer-row-name').text(entry.name));
            $frow.append($('<span>').addClass('ai-terminal-transfer-row-modified').text(formatModified(entry.modified)));
            $frow.append($('<span>').addClass('ai-terminal-transfer-row-size').text(formatBytes(entry.size)));
            $list.append($frow);
          }
        });
      });

      $right.append(buildDeleteBar(function () {
        var paths = $list.find('input:checked').map(function () { return $(this).data('path'); }).get();
        if (!paths.length) { return; }
        confirmInline($right, tlabelFmt('transfer_delete_sandbox_confirm', "Delete {count} file(s) from this terminal's sandbox? This cannot be undone.", { count: paths.length }), tlabel('transfer_delete', 'Delete')).then(function (ok) {
          if (!ok) { return; }
          ensureFsStore().then(function (fsStore) {
            paths.forEach(function (p) { try { fsStore.unlinkSync(p); } catch (e) { /* already gone */ } });
            persistSnapshot(session);
            renderRight();
          });
        });
      }));
    }

    $toRight.on('click', function () {
      var refs = $left.find('.ai-terminal-transfer-list input:checked').map(function () { return $(this).data('ref'); }).get();
      if (!refs.length) { return; }
      $toRight.prop('disabled', true);
      Promise.all(refs.map(function (ref) {
        return resolveTerminalCopySource(ref.src, ref.resolvedAttachment).then(function (src) {
          return ensureFsStore().then(function (fsStore) {
            var target = state.rightPath.replace(/\/$/, '') + '/' + src.filename;
            writeBytesToFs(fsStore, target, src.bytes);
          });
        });
      })).then(function () {
        return persistSnapshot(session);
      }).then(function () {
        $toRight.prop('disabled', false);
        renderRight();
      }, function (err) {
        $toRight.prop('disabled', false);
        $left.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabelFmt('transfer_copy_failed', 'copy failed: {error}', { error: String((err && err.message) || err) })));
      });
    });

    $toLeft.on('click', function () {
      var paths = $right.find('.ai-terminal-transfer-list input:checked').map(function () { return $(this).data('path'); }).get();
      if (!paths.length) { return; }
      $toLeft.prop('disabled', true);
      ensureFsStore().then(function (fsStore) {
        return Promise.all(paths.map(function (p) {
          var bytes = sandboxFileBytes(fsStore, p);
          var filename = p.split('/').pop() || 'file';
          if (state.leftTab === 'fap' && state.fapRec) {
            return writeTerminalCopyDestination('fap:' + state.fapRec.label + '/' + (state.fapPath ? state.fapPath + '/' : '') + filename, bytes, filename, 'application/octet-stream');
          }
          if (state.leftTab === 'workspace') {
            var uploadUrl = window.AiChatApp && window.AiChatApp.uploadsUrl;
            if (!uploadUrl) { return Promise.reject(new Error(tlabel('transfer_upload_unavailable', 'upload endpoint not available'))); }
            var wfile = new File([bytes], filename, { type: 'application/octet-stream' });
            var formData = new FormData();
            formData.append('file', wfile, filename);
            return $.ajax({ url: uploadUrl, method: 'POST', data: formData, processData: false, contentType: false, dataType: 'json' }).then(function (result) {
              if (result && result.error) { throw new Error(result.error); }
            });
          }
          var file = new File([bytes], filename, { type: 'application/octet-stream' });
          return window.AiChatFileSink.save(file, 'client').then(function (saved) {
            window.AiChatApp.addPendingClientFileAttachment(saved.id, file);
          });
        }));
      }).then(function () {
        $toLeft.prop('disabled', false);
        renderLeft();
      }, function (err) {
        $toLeft.prop('disabled', false);
        $right.append($('<div>').addClass('ai-terminal-transfer-empty').text(tlabelFmt('transfer_copy_failed', 'copy failed: {error}', { error: String((err && err.message) || err) })));
      });
    });

    renderLeft();
    renderRight();

    if (session.kind === 'qemu') {
      // The guest sees this folder at /mnt/share once it is mounted; do that for the user.
      var $note = $('<div>').addClass('ai-terminal-transfer-empty').css({ margin: '4px 0', textAlign: 'left' });
      $dialog.children('h3').after($note);
      var machine = session.qemuMachine;
      if (!machine || machine.state !== 'running') {
        $note.text('The QEMU machine is not running -- start or restore it to transfer files.');
      } else {
        $note.text('Mounting the shared folder in the guest at /mnt/share ...');
        qemuEnsureShareMounted(machine).then(function (ok) {
          $note.text(ok ? 'Guest folder: /mnt/share (mounted). Hibernate unmounts it automatically.'
            : 'Could not mount it for you. In the guest run:  ' + QEMU_SHARE_MOUNT_CMD);
        }, function (err) {
          $note.text('Not mounted yet (' + String((err && err.message) || err) + '). At a guest shell prompt run:  ' + QEMU_SHARE_MOUNT_CMD);
        });
      }
    }
  }

  if (window.AiChatQemuConf) {
    window.AiChatQemuConf.connect({ machine: function () { return qemuMachine; }, guests: QEMU_GUESTS, exec: qemuGuestExec, say: qemuSay, setSwap: setQemuSwapChoice,
      transfer: openTerminalTransferDialog, stateMenu: buildQemuHibernateMenu, points: openQemuPointsManager });
  }

  window.AiChatTerminal = {
    // streams one ask-ai-chat answer (also used by the BMC console viewer's own AI box): askAiChatStream(prompt, onPiece, onReplace) -> Promise<string>
    askAiChatStream: function (prompt, onPiece, onReplace) { return askAiChatStream(prompt, onPiece, onReplace); },
    // for the background jobs (ai_chat_bgjobs.js): the folder resolver of `git` / `yocto-why`, and printing a job's log into a terminal the user opened on request
    gitHost: function () { return terminalGitHost(); },
    showText: function (idOrName, text) { var r = resolveSession(idOrName); if (r.error) { return false; } r.session.term.write(String(text).replace(/\r?\n/g, '\r\n') + '\r\n'); return true; },
    // Scans just-rendered assistant HTML for a "[🖥️ Terminal "NAME"]
    // (terminal/ID)" link (see chat_turn.rb's system prompt for the exact
    // format the model is instructed to embed). If a live session with
    // that id already exists (it was created moments ago in THIS same
    // turn, via createForAI below, and is already visible as its own
    // message), the link is redundant -- just hide it. Otherwise (a fresh
    // page load) this is the ONLY record of that terminal, so mount a
    // brand-new session in its place, replaying any saved screen snapshot.
    mountAll: function (rootEl) {
      // A terminal from an earlier page load is a BUBBLE in the conversation (AiChatWindow.restore: its title, the last lines of its
      // screen, and an Open button). Nothing is mounted until the user opens it. A terminal that is already live (made in this turn) gets no second copy.
      var names = {};
      [].slice.call(rootEl.querySelectorAll('a[href^="terminal/"]')).forEach(function (a) {
        var id = a.getAttribute('href').slice('terminal/'.length);
        if (getMountedSessions().some(function (s) { return s.id === id; })) { a.parentNode.removeChild(a); return; }
        names[id] = a.textContent.replace(/^🖥️\s*Terminal\s*"?/, '').replace(/"?$/, '') || ('term-' + id.slice(0, 8));
      });
      if (window.AiChatWindow && window.AiChatWindow.restore) { window.AiChatWindow.restore('gui', rootEl, guiBubbleBuild); }
      if (!window.AiChatWindow || !window.AiChatWindow.restore) { return; }
      // inline: the saved screen text, at its place in the conversation (nothing starts by itself); "Open terminal" starts a live terminal in that place, only when clicked
      window.AiChatWindow.restore('terminal', rootEl, function (host, id) {
        var name = names[id] || ('term-' + id.slice(0, 8));
        var zh = /^zh/i.test(document.documentElement.lang || '');
        host.textContent = '';
        var pre = document.createElement('pre'); pre.className = 'ai-win-inline-output'; pre.textContent = zh ? '（載入中）' : '(loading)';
        pre.style.cssText = 'white-space:pre-wrap;max-height:16em;overflow:auto;background:#111;color:#ddd;padding:.4em .6em;border-radius:4px;font-size:.85em';
        host.appendChild(pre);
        loadSnapshotAny(id).then(function (snap) { pre.textContent = (snap && snap.text) || (zh ? '（這個終端機沒有保存的畫面）' : '(this terminal kept no saved screen)'); });
        var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ai-win-btn';
        btn.textContent = zh ? '開新終端機（選用）' : 'Start a new terminal (optional)';
        btn.addEventListener('click', function () {
          btn.remove();
          var container = document.createElement('div'); container.className = 'ai-chat-terminal-container'; host.appendChild(container);
          var qemuKey = qemuGuestFromName(name);
          if (qemuKey) { mountTerminal(container, id, name, null, null, null, qemuKey, { lazy: true }); return; }
          loadSnapshotAny(id).then(function (snap) { mountTerminal(container, id, name, null, snap.text, snap.history); });
        });
        host.appendChild(btn);
      });
    },

    // ---- AI-tool bridge (called from ai_chat.js's renderPendingAction) ----

    // Python skill windows (gui.py): one gui.* op per call, on the window host of the named terminal -- the same host zenity and `gui wait` use.
    // gui.wait resolves with the next event line of the window (click / input / close), or null when the timeout (seconds) passes first.
    guiPython: function (idOrName, op, a) {
      var G = window.AiChatGuiBridge;
      if (!G || !window.AiChatGuiRender) { return Promise.reject(new Error('the window modules are not loaded on this page')); }
      // no terminal named: the windows are drawn on the page itself (free-standing, like the others), the Python emulator needs no terminal
      if (!idOrName) { return terminalGuiOp(pageGuiSession(), op, a); }
      var r = resolveSession(idOrName);
      if (r.error) { return Promise.reject(new Error(r.error)); }
      return terminalGuiOp(r.session, op, a);
    },
    // Read-only file access for other modules (upload sources): a file of a mounted terminal's sandbox, and the names of the mounted terminals.
    readFile: function (idOrName, path) {
      var r = resolveSession(idOrName);
      if (r.error) { return Promise.reject(new Error(r.error)); }
      return readSandboxBytes(r.session, path).then(function (bytes) { return { bytes: bytes, name: String(path).split('/').filter(Boolean).pop() || 'file' }; });
    },
    // The Python runs (skill_run_script / python_execute with "terminal") work IN a terminal: its files under the working directory go to Python's /work, what Python made comes back into the same directory.
    snapshotTreeForPython: function (idOrName) {
      var r = resolveSession(idOrName);
      if (r.error) { return Promise.reject(new Error(r.error)); }
      var session = r.session, files = [], total = 0, skipped = 0, MAX_FILES = 400, MAX_BYTES = 40 * 1024 * 1024;
      var b64 = function (bytes) { var CH = 0x8000, parts = []; for (var i = 0; i < bytes.length; i += CH) { parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CH))); } return btoa(parts.join('')); };
      return getSessionFsStore(session).then(function (fsStore) {
        (function walk(dir, rel) {
          var names; try { names = fsStore.readdirSync(dir); } catch (e) { return; }
          names.forEach(function (n) {
            if (n === '.' || n === '..' || n === '.git' || n === 'node_modules' || n === '__pycache__') { return; }
            var abs = (dir === '/' ? '' : dir) + '/' + n, st; try { st = fsStore.statSync(abs); } catch (e) { return; }
            if ((st.mode & 0o170000) === 0o040000) { if (abs !== '/mnt' && rel.split('/').length < 8) { walk(abs, rel ? rel + '/' + n : n); } return; }
            if (files.length >= MAX_FILES || total + st.size > MAX_BYTES) { skipped++; return; }
            try { files.push({ path: rel ? rel + '/' + n : n, b64: b64(sandboxFileBytes(fsStore, abs)) }); total += st.size; } catch (e) { skipped++; }
          });
        })(session.cwd, '');
        return { cwd: session.cwd, name: session.name, files: files, skipped: skipped };
      });
    },
    importFilesFromPython: function (idOrName, files) {
      var r = resolveSession(idOrName);
      if (r.error) { return Promise.reject(new Error(r.error)); }
      var session = r.session;
      return ensureBashWasmLoaded().then(function (runtime) { return ensureTerminalFsStore(session, runtime); }).then(function (fsStore) {
        var written = [];
        (files || []).forEach(function (f) {
          var rel = String(f.path || '').replace(/^\/+/, '').replace(/^work\//, ''); if (!rel) { return; }
          var parts = rel.split('/'); parts.pop();
          var cur = session.cwd.replace(/\/$/, ''); parts.forEach(function (seg) { cur += '/' + seg; if (!isDirFs(fsStore, cur)) { try { fsStore.mkdirSync(cur); } catch (e) { /* exists */ } } });
          var bin = atob(f.b64 || ''), bytes = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
          var target = session.cwd.replace(/\/$/, '') + '/' + rel; writeBytesToFs(fsStore, target, bytes); written.push(target);
        });
        if (written.length && !session.hooks) { try { session.term.write('\r\n\x1b[32m🐍 Python wrote ' + written.length + ' file(s) here: ' + written.slice(0, 6).map(function (x) { return x.replace(session.cwd.replace(/\/$/, '') + '/', ''); }).join(', ') + (written.length > 6 ? ' ...' : '') + '\x1b[0m\r\n' + promptText(session)); } catch (e) { /* the terminal is not shown */ } }
        return persistSnapshot(session).then(function () { return { written: written, cwd: session.cwd }; });
      });
    },
    sessionNames: function () { return getMountedSessions().map(function (s) { return { id: s.id, name: s.name, cwd: s.cwd }; }); },

    createForAI: function ($messages, params) {
      var wanted = String((params && params.name) || '').trim();
      // the same name is the same terminal: a skill run keeps working in ONE terminal instead of opening another for every step
      var same = wanted ? getMountedSessions().filter(function (x) { return x.name === wanted; })[0] : null;
      if (same) {
        var go = (params && params.initial_command) ? runForAISingleLine(same, {}, String(params.initial_command).trim()) : Promise.resolve(null);
        return go.then(function () { return { ok: true, id: same.id, name: same.name, reused: true, cwd: same.cwd }; });
      }
      var name = wanted || ('term-' + (++terminalNameCounter));
      var id = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : ('term_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
      var built = buildTerminalMessageEl(name);
      $messages.append(built.$el);
      $messages.scrollTop($messages[0].scrollHeight);
      return mountTerminal(built.container, id, name, (params && params.initial_command) || null, null).then(function () {
        return { ok: true, id: id, name: name };
      });
    },

    listForAI: function () {
      var terminals = getMountedSessions().map(function (s) {
        return { id: s.id, name: s.name, cwd: s.cwd, has_focus: !!s.hasFocus, last_active_at: s.lastActiveAt };
      });
      return Promise.resolve({ ok: true, terminals: terminals });
    },

    // Ported from _terminalRunCommand -- shares the same "a standalone
    // 'cd <path>' line is specially detected and persisted, a compound
    // 'cd x && y' is not" limitation as interactive input (see that
    // method's own comment in the reference and chat_turn.rb's system
    // prompt bullet, which tells the model this explicitly).
    runForAI: function (params) {
      var resolved = resolveSession(params && params.id_or_name);
      if (!resolved.session) { return Promise.resolve({ ok: false, error: resolved.error }); }
      var session = resolved.session;
      if (session.kind === 'qemu') { return Promise.resolve({ ok: false, error: 'this is a QEMU machine terminal -- the AI cannot type into it yet' }); }
      var line = String((params && params.command) || '').trim();
      return withHooks(session, line, function () { return runForAISingleLine(session, params, line); });
    },

    getTextForAI: function (params) {
      var resolved = resolveSession(params && params.id_or_name);
      if (!resolved.session) { return Promise.resolve({ ok: false, error: resolved.error }); }
      var session = resolved.session;
      return new Promise(function (resolve) { session.term.write('', resolve); }).then(function () {
        return { ok: true, id: session.id, name: session.name, text: captureScreenText(session) };
      });
    },

    // Copies a real file (from a FAP folder, a previously client-saved
    // file, or -- via params.resolved_attachment, filled in server-side by
    // terminal_tools.rb#resolve_attachment_src -- a real Redmine Attachment)
    // INTO the sandbox filesystem at dst_path (a file path, or an existing
    // directory to copy into using the source's own filename).
    // files whose text the server already has (a skill's bundled scripts/references): written under dst_path keeping their folders (one file: into dst_path like a normal copy)
    copyToForAI: function (params) {
      var resolved = resolveSession(params && params.id_or_name);
      if (!resolved.session) { return Promise.resolve({ ok: false, error: resolved.error }); }
      var session = resolved.session;
      if (params && params.resolved_inline) { return copyInlineFiles(session, params); }
      return resolveTerminalCopySource(params && params.src, params && params.resolved_attachment).then(function (src) {
        return ensureBashWasmLoaded().then(function (runtime) {
          return ensureTerminalFsStore(session, runtime);
        }).then(function (fsStore) {
          var target = resolvePath(session.cwd, params.dst_path);
          if (isDirFs(fsStore, target)) { target = target.replace(/\/$/, '') + '/' + src.filename; }
          writeBytesToFs(fsStore, target, src.bytes);
          return persistSnapshot(session).then(function () {
            return { ok: true, path: target, bytes: src.bytes.length, source: src.sourceLabel };
          });
        });
      }, function (err) {
        return { ok: false, error: String((err && err.message) || err) };
      });
    },

    // Drag-and-drop counterpart to copyToForAI above, for a raw browser
    // File the USER just dropped onto this terminal's own panel (see
    // ai_chat.js's wireDragAndDrop) -- no FAP/attachment resolution needed
    // at all, the bytes are already directly in hand. container: the
    // '.ai-chat-terminal-container' element the drop landed on (its own
    // container._terminalSession is set by mountTerminal). Writes the file
    // into the CURRENT working directory under its own name (overwriting
    // any existing file there, same as writeBytesToFs's own unlink-then-
    // create behavior) and prints a one-line confirmation into that
    // terminal's own output so the drop is never silent/invisible.
    dropFile: function (container, file) {
      var session = container && container._terminalSession;
      if (!session) { return Promise.resolve({ ok: false, error: 'no terminal session mounted on this container' }); }

      return file.arrayBuffer().then(function (arrayBuffer) {
        return ensureBashWasmLoaded().then(function (runtime) {
          return ensureTerminalFsStore(session, runtime);
        }).then(function (fsStore) {
          var target = resolvePath(session.cwd, file.name);
          writeBytesToFs(fsStore, target, new Uint8Array(arrayBuffer));
          session.term.write('\r\n\x1b[32m📥 ' + file.name + ' → ' + target + '\x1b[0m\r\n' + promptText(session));
          return persistSnapshot(session).then(function () {
            return { ok: true, path: target, bytes: arrayBuffer.byteLength };
          });
        });
      }, function (err) {
        return { ok: false, error: String((err && err.message) || err) };
      });
    },

    // Copies a real file OUT of the sandbox filesystem at src_path, either
    // into a FAP folder (params.dst = "fap:...") or, when dst is omitted,
    // into this browser's own client-file storage (AiChatFileSink) so the
    // model can hand its id back to the user as a normal chat download.
    copyFromForAI: function (params) {
      var resolved = resolveSession(params && params.id_or_name);
      if (!resolved.session) { return Promise.resolve({ ok: false, error: resolved.error }); }
      var session = resolved.session;
      return ensureBashWasmLoaded().then(function (runtime) {
        return ensureTerminalFsStore(session, runtime);
      }).then(function (fsStore) {
        var srcPath = resolvePath(session.cwd, params.src_path);
        var bytes = sandboxFileBytes(fsStore, srcPath);
        var filename = srcPath.split('/').pop() || 'file';
        return writeTerminalCopyDestination(params && params.dst, bytes, filename, 'application/octet-stream');
      }).then(function (result) {
        return Object.assign({ ok: true }, result);
      }, function (err) {
        return { ok: false, error: String((err && err.message) || err) };
      });
    },

    // ---- "/run-terminal [name=xxx] [initial command]" slash command ----

    // A terminal inside a /media-presentation slide (visual kind "terminal" and terminal quiz cards): the same busybox shell as /run-terminal,
    // mounted into `container` (any element with a size), optionally typing `commands` first. Nothing is persisted.
    // -> Promise<handle>: text() = the visible screen, history() = lines typed, run(line), fit(), setFontSize(px), focus(), dispose().
    mountEmbedded: function (container, opts) {
      opts = opts || {};
      var id = 'deck_' + ((window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : (Date.now() + '_' + Math.random().toString(36).slice(2, 10)));
      var cmds = (opts.commands || []).slice();
      container.classList.add('ai-chat-terminal-container');
      container.setAttribute('data-deck-embedded', '1');
      var Code = window.AiChatDeckCode, restore = opts.restore && Code ? opts.restore : null;
      if (restore) { cmds = []; }
      return mountTerminal(container, id, opts.name || 'deck-terminal', cmds.shift() || null, null).then(function (session) {
        // the screen as it was left (a snapshot from handle.snapshot(), e.g. kept in a deck pack): painted back with its colours, like a refreshed terminal
        var restored = restore ? new Promise(function (resolve) { session.term.write(Code.snapshotToAnsi(restore), resolve); }) : Promise.resolve();
        var theme = TERMINAL_THEME_PRESETS[loadTerminalSettings().theme] || TERMINAL_THEME_PRESETS['black-white'], dirty = true, cache = null;
        ['onWriteParsed', 'onResize', 'onScroll'].forEach(function (n) { try { session.term[n](function () { dirty = true; }); } catch (e) { /* older xterm */ } });
        function runTyped(line) {
          if (session.ended) { return Promise.resolve(); }
          session.term.write(line + '\r\n');
          session.history.push(line); session.historyIndex = session.history.length;
          session._sigint = false; session.busy = true;
          // a program with hooks: through the shell engine, which knows its output and exit code
          return withHooks(session, line, function () { return opts.hooks && firstWordOf(line).indexOf('/') !== -1 ? terminalRunShellText(session, line, {}, 'keyboard') : runTerminalCommand(session, line); }).catch(function (err) {
            session.term.write('\x1b[31mcommand failed: ' + String((err && err.message) || err) + '\x1b[0m\r\n');
          }).then(function () { session.busy = false; if (!session.activeProgram) { writePrompt(session); } });
        }
        if (opts.hooks) { session.hooks = opts.hooks; }
        if (opts.cwd) { restored = restored.then(ensureBashWasmLoaded).then(function (runtime) { return ensureTerminalFsStore(session, runtime); }).then(function (fsStore) { mkdirpFs(fsStore, opts.cwd); session.cwd = opts.cwd; session.term.write('\r\x1b[2K'); writePrompt(session); }); }
        var chain = restored;
        cmds.forEach(function (c) { chain = chain.then(function () { return runTyped(c); }); });
        return chain.then(function () {
          return {
            session: session,
            text: function () { return captureViewportText(session); },
            fullText: function () { return captureScreenText(session); },
            // the visible screen WITH xterm's colours / attributes (rows of styled runs, see AiChatDeckCode.snapshotTerminal); cached until the screen changes
            snapshot: function (force) {
              if (!Code) { return null; }
              if (dirty || force || !cache) { cache = Code.snapshotTerminal(session.term, theme); dirty = false; }
              return cache;
            },
            resize: function (cols, rows) { try { session.term.resize(cols, rows); } catch (e) { /* ignore */ } },
            history: function () { return session.history.slice(); },
            run: runTyped,
            // the files of this terminal: { read(path), write(path, bytes), list(path), isDir(path), isFile(path), time(path), rm(path) ... }, see toolwire/build_fs.js
            files: function () { return ensureTerminalBuildLoaded().then(ensureBashWasmLoaded).then(function (runtime) { return ensureTerminalFsStore(session, runtime); }).then(function () { return terminalBuildFs(session); }); },
            prompt: function () { writePrompt(session); },
            interrupt: function () { if (session.busy || session.activeProgram) { terminalInterrupt(session); } },
            setTheme: function (name) { var t = TERMINAL_THEME_PRESETS[name]; if (t) { session.term.options.theme = t; container.style.background = t.background; } },
            fit: function () { try { if (session.fitAddon) { session.fitAddon.fit(); } } catch (e) { /* no size yet */ } },
            setFontFamily: function (name) { try { session.term.options.fontFamily = name; if (session.fitAddon) { session.fitAddon.fit(); } } catch (e) { /* ignore */ } },
            setFontSize: function (px) { try { session.term.options.fontSize = px; if (session.fitAddon) { session.fitAddon.fit(); } } catch (e) { /* ignore */ } },
            focus: function () { try { session.term.focus(); } catch (e) { /* ignore */ } },
            dispose: function () { session.ended = true; try { session.term.dispose(); } catch (e) { /* ignore */ } }
          };
        });
      });
    },

    handleQemuSlashCommand: function ($messages, guestKey, argsText, restore) {
      var text = String(argsText || '').trim();
      var from = (text.match(/(?:^|\s)from=(\S+)/) || [])[1] || null;
      var fap = (text.match(/(?:^|\s)(fap:\S+)/) || [])[1] || null;
      var swap = (text.match(/(?:^|\s)swap=(\S*)/) || [])[1];
      if (swap !== undefined) { var wrong = setQemuSwapChoice(swap); if (wrong) { return Promise.reject(new Error(wrong)); } }
      var suffix = (text.match(/(?:^|\s)name=(\S+)/) || [])[1] || String(++terminalNameCounter);
      var finalName = 'qemu-' + guestKey + '-' + suffix;
      var id = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : ('term_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
      var built = buildTerminalMessageEl(finalName);
      $messages.append(built.$el);
      $messages.scrollTop($messages[0].scrollHeight);
      return mountTerminal(built.container, id, finalName, null, null, null, guestKey, restore ? { restore: true, from: from, fap: fap } : null).then(function () {
        return { id: id, name: finalName };
      });
    },

    handleSlashCommand: function ($messages, argsText) {
      var text = String(argsText || '').trim();
      var name = null;
      var m = /^name=(\S+)\s*/.exec(text);
      if (m) { name = m[1]; text = text.slice(m[0].length); }
      var initialCommand = text;
      var id = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : ('term_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
      var finalName = name || ('term-' + (++terminalNameCounter));
      var built = buildTerminalMessageEl(finalName);
      $messages.append(built.$el);
      $messages.scrollTop($messages[0].scrollHeight);
      return mountTerminal(built.container, id, finalName, initialCommand || null, null).then(function () {
        return { id: id, name: finalName };
      });
    }
  };
})(jQuery);
