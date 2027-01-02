// AiChatQemuDesktop: the screen of the QEMU machine as a canvas, and this page's keyboard and mouse for the guest.
// The other side is tools/qemu/qemu-wasm/ui/wasm-display.c: one block of 32-bit words in the (shared) wasm memory tells where the
// pixels are, which rows changed, and holds a ring of input events. Nothing is copied but the changed rows, no call crosses threads.
//   var d = AiChatQemuDesktop.attach(hostElement, buffer, address, { onSize(w, h) })   d.detach()   d.canvas   d.stats()
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(root); } else { root.AiChatQemuDesktop = factory(root); }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  // words of the block (see the struct in wasm-display.c)
  var MAGIC = 0x51445350, GEN = 1, PIXELS = 2, WIDTH = 3, HEIGHT = 4, STRIDE = 5, BPP = 6, Y0 = 7, Y1 = 8, HEAD = 10, TAIL = 11, WANT = 12, RING_AT = 16, RING = 256;
  var KEY = 1, MOVE = 2, BUTTON = 3, WHEEL = 4, NONE = 0x7fffffff;

  // KeyboardEvent.code -> Linux key code (input-event-codes.h)
  var CODES = (function () {
    var m = { Escape: 1, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, Semicolon: 39, Quote: 40, Backquote: 41,
      ShiftLeft: 42, Backslash: 43, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, NumLock: 69, ScrollLock: 70,
      Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83,
      IntlBackslash: 86, F11: 87, F12: 88, NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, PrintScreen: 99, AltRight: 100, Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105,
      ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111, Pause: 119, MetaLeft: 125, MetaRight: 126, ContextMenu: 127 };
    '1234567890'.split('').forEach(function (c, i) { m['Digit' + c] = 2 + i; });
    ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].forEach(function (row, r) { row.split('').forEach(function (c, i) { m['Key' + c] = [16, 30, 44][r] + i; }); });
    for (var f = 1; f <= 10; f++) { m['F' + f] = 58 + f; }
    return m;
  })();

  // x8r8g8b8 rows y0..y1 of the guest -> RGBA (both little endian words)
  function convert(src, srcAt, srcStep, dst, width, y0, y1) {
    for (var y = y0; y < y1; y++) {
      var s = srcAt + y * srcStep, d = (y - y0) * width, e = d + width;
      for (; d < e; d++, s++) { var v = src[s]; dst[d] = 0xff000000 | ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff); }
    }
  }

  function attach(host, buffer, address, opts) {
    opts = opts || {};
    var W = new Int32Array(buffer, address, RING_AT + RING * 4), px = new Uint32Array(buffer);
    var canvas = root.document.createElement('canvas'), ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    canvas.tabIndex = 0; canvas.className = 'ai-qemu-desktop-canvas';
    canvas.style.cssText = 'display:block;max-width:100%;max-height:100%;margin:auto;outline:none;cursor:none;touch-action:none;background:#000';
    host.appendChild(canvas);
    var image = null, words = null, gen = -1, raf = 0, alive = true, frames = 0, rows = 0, dropped = 0, down = {}, buttons = {}, wheel = 0;

    function push(type, a, b) {
      var h = Atomics.load(W, HEAD);
      if (((h - Atomics.load(W, TAIL)) | 0) >= RING) { dropped++; return false; }
      var at = RING_AT + (h & (RING - 1)) * 4;
      W[at] = type; W[at + 1] = a; W[at + 2] = b | 0;
      Atomics.store(W, HEAD, (h + 1) | 0);
      return true;
    }

    function frame() {
      if (!alive) { return; }
      raf = root.requestAnimationFrame(frame);
      var g = Atomics.load(W, GEN), w = W[WIDTH], h = W[HEIGHT], at = W[PIXELS] >>> 0;
      if (W[0] !== MAGIC || (g & 1) || !at || W[BPP] !== 32 || w < 1 || h < 1) { return; }
      if (Atomics.load(W, Y0) === NONE && g === gen) { return; }
      var y0 = Atomics.exchange(W, Y0, NONE), y1 = Atomics.exchange(W, Y1, 0);
      if (g !== gen || canvas.width !== w || canvas.height !== h) {
        gen = g; y0 = 0; y1 = h;
        if (canvas.width !== w || canvas.height !== h || !image) { canvas.width = w; canvas.height = h; image = ctx.createImageData(w, h); words = new Uint32Array(image.data.buffer); if (opts.onSize) { opts.onSize(w, h); } }
      }
      y0 = Math.max(0, y0); y1 = Math.min(h, y1);
      // the two words are taken one after the other: a change in between can leave one of them alone, the next picture then has it
      if (y1 <= y0) { if (y0 < h) { y1 = h; } else { return; } }
      convert(px, at >>> 2, W[STRIDE] >> 2, words, w, y0, y1);
      ctx.putImageData(image, 0, y0, 0, 0, w, y1 - y0);
      frames++; rows += y1 - y0;
    }

    function move(e) {
      var r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) { return; }
      var c = function (v) { return Math.max(0, Math.min(32767, Math.round(v * 32767))); };
      push(MOVE, c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height));
    }
    function key(e, on) {
      var k = CODES[e.code];
      if (!k || e.isComposing) { return; }
      e.preventDefault(); e.stopPropagation();
      if (!on && !down[k]) { return; }
      if (on) { down[k] = 1; } else { delete down[k]; }
      push(KEY, k, on ? 1 : 0);
    }
    function releaseAll() {
      Object.keys(down).forEach(function (k) { push(KEY, +k, 0); }); down = {};
      Object.keys(buttons).forEach(function (b) { push(BUTTON, +b, 0); }); buttons = {};
    }
    var on = {
      keydown: function (e) { key(e, true); }, keyup: function (e) { key(e, false); }, blur: releaseAll,
      pointermove: move,
      pointerdown: function (e) { canvas.focus({ preventScroll: true }); try { canvas.setPointerCapture(e.pointerId); } catch (x) { /* synthetic */ } move(e); if (e.button < 3) { buttons[e.button] = 1; push(BUTTON, e.button, 1); } e.preventDefault(); e.stopPropagation(); },
      pointerup: function (e) { move(e); if (buttons[e.button]) { delete buttons[e.button]; push(BUTTON, e.button, 0); } e.preventDefault(); },
      contextmenu: function (e) { e.preventDefault(); },
      wheel: function (e) {
        e.preventDefault(); wheel += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
        while (Math.abs(wheel) >= 50) { push(WHEEL, wheel < 0 ? -1 : 1, 0); wheel -= wheel < 0 ? -100 : 100; if (Math.abs(wheel) < 100) { wheel = 0; } }
      }
    };
    Object.keys(on).forEach(function (n) { canvas.addEventListener(n, on[n], n === 'wheel' ? { passive: false } : false); });
    Atomics.store(W, WANT, 1);
    frame();
    return {
      canvas: canvas,
      key: function (code, pressed) { var k = CODES[code]; return k ? push(KEY, k, pressed ? 1 : 0) : false; },
      stats: function () { return { frames: frames, rows: rows, dropped: dropped, width: canvas.width, height: canvas.height }; },
      detach: function () { alive = false; releaseAll(); Atomics.store(W, WANT, 0); root.cancelAnimationFrame(raf); Object.keys(on).forEach(function (n) { canvas.removeEventListener(n, on[n]); }); canvas.remove(); }
    };
  }
  return { attach: attach, convert: convert, CODES: CODES };
});
