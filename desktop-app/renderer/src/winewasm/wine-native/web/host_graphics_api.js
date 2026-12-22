'use strict';
/*
 * host_graphics_api.js — 統一宿主（web/renderer）圖形接線 API 骨架。
 * 規格：同目錄 HOST-GRAPHICS-API.md。
 *
 * 目的：guest shim（DDraw / D2D / D3D）只下指令，宿主 GPU
 * （WebGL2 優先，WebGPU/KIR 後備）做光柵/合成，取代 guest 軟體光柵
 * 經 JIT 逐像素跑（D3D8 方塊 1627ms/幀、D3D9 約 3.1s/幀 → 目標約 22ms/幀）。
 *
 * 本檔是自包含骨架：指令佇列、狀態機、能力探測、退回語意、
 * present 合併、buffer 回傳 pool、WebGL2 後端介面（gl 由呼叫端注入，
 * 方便單元測試與共用既有 gui 畫布 context）。尚未接通 guest shim 與
 * 宿主畫布；整合步驟見規格文件「待批次」。
 *
 * UMD：node require / 瀏覽器掛 FaHostGraphics。無相依。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaHostGraphics = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var FACES = ['ddraw', 'd2d', 'd3d'];
  var POOL_PER_SIZE = 4;      // 與 worker gui_frame pool（§2.727）一致
  var POOL_SIZES = 8;
  var PRIM = { pointlist: 'POINTS', linelist: 'LINES', linestrip: 'LINE_STRIP',
               trianglelist: 'TRIANGLES', trianglestrip: 'TRIANGLE_STRIP',
               trianglefan: 'TRIANGLE_FAN' };

  function isBuf(b) { return b && typeof b.byteLength === 'number'; }

  function createHostGraphics(opts) {
    opts = opts || {};
    var gl = opts.gl || null;                 // 注入的 WebGL2 context（可為 null）
    var webgpu = opts.webgpu || null;         // 注入的 GPUDevice（可為 null）
    var kir = opts.kir || null;               // KIR 裝置層（kir_webgl2/kir_webgpu createDevice 結果）
    var accel = opts.accel !== false;         // winecfg 繪圖加速：預設開
    var onPresent = typeof opts.onPresent === 'function' ? opts.onPresent : null;
    var onReturnBuffer = typeof opts.onReturnBuffer === 'function' ? opts.onReturnBuffer : null;

    var seq = 0;
    var queue = [];                            // 待執行指令（保序）
    var log = [];                              // 已執行指令（驗收/除錯）
    var surfaces = new Map(), textures = new Map(), buffers = new Map();
    var state = { viewport: null, blend: false, depthTest: false, stencil: false,
                  cull: 'none', texture: null, palette: null, clipper: null,
                  transform: {}, dirty: [] };
    var pool = new Map();                      // byteLength -> ArrayBuffer[]
    var stats = { commands: 0, presents: 0, coalesced: 0, fallbacks: 0,
                  poolHit: 0, poolMiss: 0, poolReturn: 0, unsupported: 0,
                  byFace: { ddraw: 0, d2d: 0, d3d: 0 } };
    var warnings = [];

    function backend() {
      if (!accel) return 'software';
      if (gl) return 'webgl2';
      if (webgpu || kir) return 'webgpu';
      return 'software';
    }
    function capabilities() {
      return { accel: accel, webgl2: !!gl, webgpu: !!webgpu, kir: !!kir,
               backend: backend(),
               faces: { ddraw: true, d2d: true, d3d: true },
               text: false /* D2D text 佔位：尚未接宿主字型，先誠實回報不支援 */ };
    }

    // ---- buffer 所有權：transfer 進、回傳 pool（銜接 §2.727 gui_frame_return）----
    function returnBuffer(buf) {
      if (!isBuf(buf)) return false;
      var a = pool.get(buf.byteLength);
      if (!a) { if (pool.size >= POOL_SIZES) return false; a = []; pool.set(buf.byteLength, a); }
      if (a.length >= POOL_PER_SIZE) return false;
      a.push(buf); stats.poolReturn++;
      if (onReturnBuffer) onReturnBuffer(buf);
      return true;
    }
    function takeBuffer(n) {
      var a = pool.get(n);
      if (a && a.length) { stats.poolHit++; return a.pop(); }
      stats.poolMiss++;
      return new ArrayBuffer(n);
    }

    function warn(msg) { warnings.push(msg); stats.unsupported++; }

    // ---- WebGL2 後端：只經注入 gl 的最小呼叫面；缺方法就跳過（不假裝畫了）----
    function glExec(cmd) {
      if (!gl) return;
      var a = cmd.args || {};
      try {
        if (cmd.op === 'clear' && gl.clearColor && gl.clear) {
          var c = a.color || [0, 0, 0, 1];
          gl.clearColor(c[0], c[1], c[2], c[3] == null ? 1 : c[3]);
          var bits = 0;
          if (gl.COLOR_BUFFER_BIT != null) bits |= gl.COLOR_BUFFER_BIT;
          if (a.depth != null && gl.DEPTH_BUFFER_BIT != null) bits |= gl.DEPTH_BUFFER_BIT;
          if (a.stencil != null && gl.STENCIL_BUFFER_BIT != null) bits |= gl.STENCIL_BUFFER_BIT;
          gl.clear(bits);
        } else if (cmd.op === 'setViewport' && gl.viewport) {
          gl.viewport(a.x | 0, a.y | 0, a.w | 0, a.h | 0);
        } else if (cmd.op === 'setRenderState') {
          var map = { blend: gl.BLEND, depthTest: gl.DEPTH_TEST, stencil: gl.STENCIL_TEST };
          if (map[a.key] != null && gl.enable && gl.disable)
            (a.value ? gl.enable : gl.disable)(map[a.key]);
          if (a.key === 'cull' && gl.CULL_FACE != null && gl.enable && gl.disable)
            (a.value && a.value !== 'none' ? gl.enable : gl.disable)(gl.CULL_FACE);
        } else if (cmd.op === 'uploadTexture' && gl.createTexture && gl.texImage2D) {
          var t = gl.createTexture();
          if (gl.bindTexture) gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, a.w | 0, a.h | 0, 0,
                        gl.RGBA, gl.UNSIGNED_BYTE, a.data || null);
          textures.set(a.id, { id: a.id, w: a.w, h: a.h, glTex: t });
        } else if ((cmd.op === 'drawPrimitive' || cmd.op === 'drawIndexed')) {
          var mode = gl[PRIM[a.prim] || 'TRIANGLES'];
          if (cmd.op === 'drawPrimitive' && gl.drawArrays)
            gl.drawArrays(mode, a.start | 0, a.count | 0);
          if (cmd.op === 'drawIndexed' && gl.drawElements)
            gl.drawElements(mode, a.count | 0, gl.UNSIGNED_SHORT, (a.start | 0) * 2);
        }
      } catch (e) { warn('glExec ' + cmd.op + ': ' + (e && e.message)); }
    }

    function applyState(cmd) {
      var a = cmd.args || {};
      switch (cmd.op) {
        case 'createSurface': surfaces.set(a.id, { id: a.id, w: a.w, h: a.h, format: a.format || 'bgra32' }); break;
        case 'createTexture': textures.set(a.id, { id: a.id, w: a.w, h: a.h }); break;
        case 'createVertexBuffer': case 'createIndexBuffer':
          buffers.set(a.id, { id: a.id, kind: cmd.op, bytes: a.bytes | 0 }); break;
        case 'setPalette': state.palette = a.palette || null; break;
        case 'setClipper': state.clipper = a.rects || null; break;
        case 'setViewport': state.viewport = { x: a.x, y: a.y, w: a.w, h: a.h }; break;
        case 'setTexture': state.texture = a.id == null ? null : a.id; break;
        case 'setTransform': state.transform[a.which] = a.matrix || null; break;
        case 'setRenderState':
          if (a.key in state) state[a.key] = a.value; break;
        case 'fillRect': case 'drawLine': case 'drawBitmap': case 'blit':
          if (a.dstRect) state.dirty.push(a.dstRect);
          else if (a.x != null) state.dirty.push({ x: a.x, y: a.y, w: a.w, h: a.h });
          break;
        case 'drawText': warn('d2d.drawText 佔位：宿主字型未接，指令已記錄未繪製'); break;
      }
    }

    // ---- 指令入口：submit 只排隊保序；flush 才執行（present 合併在此）----
    function submit(face, op, args) {
      if (FACES.indexOf(face) < 0) return { ok: false, error: 'unknown face: ' + face };
      if (!op) return { ok: false, error: 'missing op' };
      var cmd = { seq: ++seq, face: face, op: op, args: args || {} };
      queue.push(cmd); stats.commands++; stats.byFace[face]++;
      return { ok: true, seq: cmd.seq, backend: backend() };
    }

    function flush() {
      var be = backend();
      if (be === 'software' && queue.length) stats.fallbacks++;
      var presentIdx = [];
      queue.forEach(function (c, i) { if (c.op === 'present' || c.op === 'flip') presentIdx.push(i); });
      var lastPresent = presentIdx.length ? presentIdx[presentIdx.length - 1] : -1;
      if (presentIdx.length > 1) stats.coalesced += presentIdx.length - 1;
      var presented = null;
      queue.forEach(function (cmd, i) {
        applyState(cmd);
        if (be === 'webgl2') glExec(cmd);
        log.push(cmd);
        if (i === lastPresent) {
          stats.presents++;
          presented = { face: cmd.face, surface: (cmd.args || {}).surface || null,
                        dirty: state.dirty.slice(), backend: be, seq: cmd.seq };
          state.dirty = [];
          if (onPresent) onPresent(presented);
        }
      });
      queue = [];
      return { backend: be, presented: presented, coalesced: stats.coalesced };
    }

    // ---- 三面便利 API（皆轉 submit，形狀見規格文件）----
    var ddraw = {
      createSurface: function (id, w, h, format) { return submit('ddraw', 'createSurface', { id: id, w: w, h: h, format: format }); },
      lock: function (id) { var s = surfaces.get(id); return s ? { ok: true, buffer: takeBuffer(s.w * s.h * 4), pitch: s.w * 4 } : { ok: false, error: 'no surface ' + id }; },
      unlock: function (id, buffer) { submit('ddraw', 'unlock', { id: id }); return buffer ? returnBuffer(buffer) : true; },
      blit: function (dst, src, dstRect, srcRect, flags) { return submit('ddraw', 'blit', { dst: dst, src: src, dstRect: dstRect, srcRect: srcRect, flags: flags || {} }); },
      flip: function (surface) { return submit('ddraw', 'flip', { surface: surface }); },
      setPalette: function (palette) { return submit('ddraw', 'setPalette', { palette: palette }); },
      setClipper: function (rects) { return submit('ddraw', 'setClipper', { rects: rects }); },
      present: function (surface) { return submit('ddraw', 'present', { surface: surface }); }
    };
    var d2d = {
      beginDraw: function (surface) { return submit('d2d', 'beginDraw', { surface: surface }); },
      endDraw: function () { return submit('d2d', 'endDraw', {}); },
      fillRect: function (x, y, w, h, color) { return submit('d2d', 'fillRect', { x: x, y: y, w: w, h: h, color: color }); },
      drawLine: function (x0, y0, x1, y1, color) { return submit('d2d', 'drawLine', { x0: x0, y0: y0, x1: x1, y1: y1, color: color }); },
      drawBitmap: function (src, dstRect, srcRect, alpha) { return submit('d2d', 'drawBitmap', { src: src, dstRect: dstRect, srcRect: srcRect, alpha: alpha }); },
      drawText: function (text, x, y, color) { return submit('d2d', 'drawText', { text: text, x: x, y: y, color: color }); },
      present: function (surface) { return submit('d2d', 'present', { surface: surface }); }
    };
    var d3d = {
      createDevice: function (w, h) { return submit('d3d', 'createDevice', { w: w, h: h }); },
      clear: function (color, depth, stencil) { return submit('d3d', 'clear', { color: color, depth: depth, stencil: stencil }); },
      createVertexBuffer: function (id, bytes) { return submit('d3d', 'createVertexBuffer', { id: id, bytes: bytes }); },
      createIndexBuffer: function (id, bytes) { return submit('d3d', 'createIndexBuffer', { id: id, bytes: bytes }); },
      createTexture: function (id, w, h) { return submit('d3d', 'createTexture', { id: id, w: w, h: h }); },
      uploadTexture: function (id, w, h, data) { return submit('d3d', 'uploadTexture', { id: id, w: w, h: h, data: data }); },
      setTexture: function (stage, id) { return submit('d3d', 'setTexture', { stage: stage, id: id }); },
      setRenderState: function (key, value) { return submit('d3d', 'setRenderState', { key: key, value: value }); },
      setTransform: function (which, matrix) { return submit('d3d', 'setTransform', { which: which, matrix: matrix }); },
      setViewport: function (x, y, w, h) { return submit('d3d', 'setViewport', { x: x, y: y, w: w, h: h }); },
      drawPrimitive: function (prim, start, count) { return submit('d3d', 'drawPrimitive', { prim: prim, start: start, count: count }); },
      drawIndexed: function (prim, start, count) { return submit('d3d', 'drawIndexed', { prim: prim, start: start, count: count }); },
      present: function (surface) { return submit('d3d', 'present', { surface: surface }); }
    };

    return {
      capabilities: capabilities, backend: backend,
      submit: submit, flush: flush,
      ddraw: ddraw, d2d: d2d, d3d: d3d,
      returnBuffer: returnBuffer, takeBuffer: takeBuffer,
      setAccel: function (on) { accel = !!on; return backend(); },
      stats: function () { return JSON.parse(JSON.stringify(stats)); },
      warnings: function () { return warnings.slice(); },
      log: function () { return log.slice(); },
      state: function () { return JSON.parse(JSON.stringify(state, function (k, v) { return v == null ? v : v; })); }
    };
  }

  return { createHostGraphics: createHostGraphics, FACES: FACES };
});
