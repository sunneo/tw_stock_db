'use strict';
/*
 * gl_forward.js — OpenGL 1.x 轉送到 WebGL2 的宿主端。產品端由 web/worker_entry.js 掛（WINE_GL_GPU=0 關閉）；取樣器用 FA_GL_FORWARD=1。
 * 開關：install 在客體位址 0x00f01190 寫魔數，轉接層看到才開（沒掛本檔就永遠是軟體路徑）。
 * 客體 opengl32 轉接層以 int 0xfa 敲門：eax=魔數 ebx=清單位址 ecx=位元組數 edx=客體畫面位址（BGRA、上列在前）。
 * 這裡把清單畫到 WebGL2 離屏緩衝，再讀回寫進客體畫面。清單格式（32 位元字）：
 *   0 寬 高                                   開頭
 *   1 貼圖槽 寬 高 像素…（RGBA）               上傳貼圖
 *   2 狀態 24 字、霧色 3、濃度 起 迄、保留       共 32 字
 *   3 清除：遮罩 r g b a 深度 色遮罩 剪裁開 x y w h   共 13 字
 *   5 三角形：3 ×（x y 深度 霧距 r g b a s t w）   共 34 字（x y 深度已除過 w，w 只供透視內插）
 *   6 原始頂點：模式 個數，每點 10 字（x y z w r g b a s t）；轉換、裁切、剔除、三角化都在這裡做
 *   7 座標轉換：模型矩陣 16、投影 16、視埠 x y w h、深度範圍 近 遠、剔除 開 面 正面、平面著色   共 43 字
 *   8 換頁：視窗 x y（螢幕座標）；能直接顯示就不讀回，否則讀回並回 0，客體照原路貼到視窗
 *   9 讀回
 *  18 換頁並縮放：視窗 x y 寬 高（螢幕座標，Direct3D 轉接層用）
 *  10～20 其餘是 Direct3D 8／9，見 d3d_forward.js；畫面緩衝、直接顯示、讀回共用本檔
 * 回傳 0＝已讀回客體畫面、0x200＝畫好但沒讀回，其他＝失敗，客體之後改走軟體路徑。
 */
const { createD3d, D3D_MAGIC, D3D_FLAG } = require('./d3d_forward.js');
const MAGIC = 0x46414734;   // 4：頂點帶 w、指令 6、7 由宿主做座標轉換、8 直接顯示、9 讀回
const KEPT = 0x200;   // 回傳：畫好但沒讀回（客體的畫面是舊的，要用時再送指令 9）
const FLAG_ADDR = 0x00f01190;
const VS = `#version 300 es
layout(location=0) in vec4 a; layout(location=1) in vec4 c; layout(location=2) in vec3 st;
out vec4 vc; out vec2 vst; out float vfog;
void main(){ gl_Position=a; vc=c; vst=st.xy; vfog=st.z; }   // a＝裁切座標，st.z＝霧距`;
const FS = `#version 300 es
precision highp float;
in vec4 vc; in vec2 vst; in float vfog; out vec4 o;
uniform sampler2D tex; uniform int env, alphaFunc, fogMode; uniform float alphaRef; uniform vec3 fogColor, fogP;
void main(){
  vec4 c=vc;
  if(env!=0){ vec4 t=texture(tex,vst);
    if(env==0x2100) c*=t; else if(env==0x1E01) c=t; else c.rgb=mix(c.rgb,t.rgb,t.a); }
  if(alphaFunc!=0){ float a=c.a, r=alphaRef;
    bool p = alphaFunc==0x201 ? a<r : alphaFunc==0x202 ? a==r : alphaFunc==0x203 ? a<=r : alphaFunc==0x204 ? a>r
           : alphaFunc==0x205 ? a!=r : alphaFunc==0x206 ? a>=r : alphaFunc==0x200 ? false : true;
    if(!p) discard; }
  if(fogMode!=0){ float d=max(vfog,0.0), f;
    if(fogMode==0x2601) f = fogP.z!=fogP.y ? (fogP.z-d)/(fogP.z-fogP.y) : (d<fogP.z?1.0:0.0);
    else if(fogMode==0x801) f=exp(-(fogP.x*d)*(fogP.x*d));
    else f=exp(-fogP.x*d);
    c.rgb=mix(fogColor,c.rgb,clamp(f,0.0,1.0)); }
  o=floor(clamp(c,0.0,1.0)*255.0+0.5)/255.0; // 與轉接層軟體路徑同樣四捨五入
}`;

/** direct：{ show(canvas, r)、busy(hwnd) }，省略＝不直接顯示（一律讀回） */
function createGlForward(gl, direct) {
  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = {};
  for (const n of ['env', 'alphaFunc', 'alphaRef', 'fogMode', 'fogColor', 'fogP']) U[n] = gl.getUniformLocation(prog, n);
  const vao = gl.createVertexArray(), vbuf = gl.createBuffer(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
  [[0, 4, 0], [1, 4, 16], [2, 3, 32]].forEach(([loc, n, off]) => {
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 44, off);
  });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  const textures = new Map(), targets = new Map();
  const stats = { flushes: 0, triangles: 0, draws: 0, uploads: 0, uploadPixels: 0, clears: 0, errors: 0, ms: 0,
    frames3d: 0, tri3d: 0, tri3dTex: 0,
    shown: 0, reads: 0 };   // 直接顯示幾次、讀回幾次
    // 立體畫面數、透視三角形數、其中有貼圖的（回歸用來確認真的進了 3D）
  let d3dSeen = false, env3 = false, batch = new Float32Array(33 * 4096), used = 0;

  let d3d = null, user = null;   // user＝目前是誰的狀態在 gl 上（'gl' 或 Direct3D 的畫面緩衝）
  function drop(key) { const t = targets.get(key); if (!t) return; if (user === t) user = null; for (const b of t.rbs) gl.deleteRenderbuffer(b); gl.deleteFramebuffer(t.fbo); targets.delete(key); }
  function target(key, w, h, stencil) {
    let t = targets.get(key);
    if (t && t.w === w && t.h === h && t.stencil === stencil) return t;
    drop(key); const rbs = [];
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const [fmt, att] of [[gl.RGBA8, gl.COLOR_ATTACHMENT0], stencil ? [gl.DEPTH32F_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT] : [gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT]]) {
      const rb = gl.createRenderbuffer(); rbs.push(rb); gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, fmt, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, att, gl.RENDERBUFFER, rb);
    }
    gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    t = { w, h, fbo, rbs, stencil, pixels: new Uint8Array(w * h * 4) };
    targets.set(key, t);
    return t;
  }
  // 模式切換（視埠、剔除）時要先把累積的三角形畫掉。mode5＝指令 5 用整張畫面當視埠、客體已剔除過
  let mode5 = null, W = 0, H = 0;
  const xf = { m: new Float64Array(16), z: new Float64Array(4), w: new Float64Array(4), v: [0, 0, 0, 0], cull: 0, face: 0, front: 0, flat: 0, ok: false };
  function setMode(m5) {
    if (mode5 === m5) return;
    draw(); mode5 = m5;
    if (m5) { gl.viewport(0, 0, W, H); gl.disable(gl.CULL_FACE); return; }
    gl.viewport(xf.v[0], H - xf.v[1] - xf.v[3], xf.v[2], xf.v[3]);   // 離屏緩衝第 0 列是畫面最上列，所以上下顛倒
    cap(gl.CULL_FACE, xf.cull);
    if (xf.cull) { gl.cullFace(xf.face); gl.frontFace(xf.front === 0x0901 ? gl.CW : gl.CCW); }
  }
  function setXform(u, f, p) {
    const a = p + 1, b = p + 17, n = f[p + 37], r = f[p + 38];   // a＝模型、b＝投影（直行優先）
    for (let c = 0; c < 4; c++) {
      const o = c * 4, x = f[a + o], y = f[a + o + 1], z = f[a + o + 2], w = f[a + o + 3], q = [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) q[k] = f[b + k] * x + f[b + 4 + k] * y + f[b + 8 + k] * z + f[b + 12 + k] * w;
      xf.m[o] = q[0]; xf.m[o + 1] = -q[1]; xf.m[o + 2] = (r - n) * q[2] + (n + r - 1) * q[3]; xf.m[o + 3] = q[3];   // 深度範圍併進 z（WebGL 不收近大於遠）
      xf.z[c] = z; xf.w[c] = w;
    }
    for (let i = 0; i < 4; i++) xf.v[i] = u[p + 33 + i] | 0;
    xf.cull = u[p + 39]; xf.face = u[p + 40]; xf.front = u[p + 41]; xf.flat = u[p + 42]; xf.ok = true;
    mode5 = null;
  }
  let vt = new Float32Array(11 * 1024);
  function rawPrim(mode, n, f, p) {
    if (n < 3) return;
    if (vt.length < n * 11) vt = new Float32Array(n * 22);
    const m = xf.m, ez = xf.z, ew = xf.w;
    for (let i = 0, a = p, o = 0; i < n; i++, a += 10, o += 11) {
      const x = f[a], y = f[a + 1], z = f[a + 2], w = f[a + 3];
      vt[o] = m[0] * x + m[4] * y + m[8] * z + m[12] * w; vt[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13] * w;
      vt[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14] * w; vt[o + 3] = m[3] * x + m[7] * y + m[11] * z + m[15] * w;
      vt[o + 4] = f[a + 4]; vt[o + 5] = f[a + 5]; vt[o + 6] = f[a + 6]; vt[o + 7] = f[a + 7]; vt[o + 8] = f[a + 8]; vt[o + 9] = f[a + 9];
      const e = ew[0] * x + ew[1] * y + ew[2] * z + ew[3] * w; vt[o + 10] = e ? -(ez[0] * x + ez[1] * y + ez[2] * z + ez[3] * w) / e : 0;
    }
    const persp = m[3] !== 0 || m[7] !== 0 || m[11] !== 0;
    // 平面著色取整個圖元的最後一點（與轉接層軟體路徑相同）
    const put = (i, c) => { const o = i * 11; for (let k = 0; k < 11; k++) batch[used + k] = vt[o + k]; if (xf.flat) { const q = c * 11 + 4; for (let k = 0; k < 4; k++) batch[used + 4 + k] = vt[q + k]; } used += 11; };
    const tri = (a, b, c, l) => { if (used + 33 > batch.length) draw(); put(a, l); put(b, l); put(c, l); stats.triangles++; if (persp) { stats.tri3d++; if (env3) stats.tri3dTex++; } };
    if (mode === 4) for (let i = 0; i + 2 < n; i += 3) tri(i, i + 1, i + 2, i + 2);
    else if (mode === 5) for (let i = 0; i + 2 < n; i++) { const s = i & 1; tri(i + s, i + 1 - s, i + 2, i + 2); }
    else if (mode === 6) for (let i = 1; i + 1 < n; i++) tri(0, i, i + 1, i + 1);
    else if (mode === 7) for (let i = 0; i + 3 < n; i += 4) { tri(i, i + 1, i + 2, i + 3); tri(i, i + 2, i + 3, i + 3); }
    else if (mode === 8) for (let i = 0; i + 3 < n; i += 2) { tri(i, i + 1, i + 2, i + 3); tri(i + 1, i + 3, i + 2, i + 3); }
    else if (mode === 9) for (let i = 1; i + 1 < n; i++) tri(0, i, i + 1, n - 1);
  }
  function draw() {
    if (!used) return;
    gl.bufferData(gl.ARRAY_BUFFER, batch.subarray(0, used), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, used / 11);
    stats.draws++; used = 0;
  }
  const q8 = (v) => Math.floor(Math.min(1, Math.max(0, v)) * 255 + 0.5) / 255;
  const mask = (m) => gl.colorMask(!!(m & 1), !!(m & 2), !!(m & 4), !!(m & 8));
  const cap = (c, on) => (on ? gl.enable(c) : gl.disable(c));

  function state(u, f, p) {
    const s = p + 1;
    cap(gl.DEPTH_TEST, u[s]); if (u[s]) gl.depthFunc(u[s + 1]);
    gl.depthMask(!!u[s + 2]);
    cap(gl.BLEND, u[s + 3]);
    if (u[s + 3]) { gl.blendFuncSeparate(u[s + 4], u[s + 5], u[s + 6], u[s + 7]); gl.blendEquation(u[s + 8] || gl.FUNC_ADD); }
    gl.uniform1i(U.alphaFunc, u[s + 9]); gl.uniform1f(U.alphaRef, f[s + 10]);
    const slot = u[s + 11] | 0, env = slot >= 0 ? u[s + 12] : 0;
    gl.uniform1i(U.env, env);
    const t = env ? textures.get(slot) : null;
    env3 = !!t;
    if (t) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      const filt = u[s + 13] ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
      const wrap = (m) => (m === 0x2901 ? gl.REPEAT : m === 0x8370 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(u[s + 14]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(u[s + 15]));
    }
    cap(gl.SCISSOR_TEST, u[s + 16]);
    if (u[s + 16]) gl.scissor(u[s + 17] | 0, u[s + 18] | 0, u[s + 19], u[s + 20]);
    mask(u[s + 21]);
    gl.uniform1i(U.fogMode, u[s + 22]);
    gl.uniform3f(U.fogColor, f[p + 25], f[p + 26], f[p + 27]);
    gl.uniform3f(U.fogP, f[p + 28], f[p + 29], f[p + 30]);
  }

  /** mem＝整塊客體記憶體的 ArrayBuffer；base＝其中客體位址 0 的位移。回傳 0 成功。 */
  function flush(mem, base, list, bytes, fb) {
    const t0 = Date.now();
    const u = new Uint32Array(mem, base + list, bytes >>> 2), f = new Float32Array(mem, base + list, bytes >>> 2);
    if (u[0] !== 0) return 1;
    const w = u[1], h = u[2];
    let p = 3, back = false, page = null; const n3 = stats.tri3d, is3d = u[3] === 19, first = is3d && !d3d; W = w; H = h;
    if (first) d3d = createD3d(gl, stats);
    if (d3d && user !== 'gl' && (!is3d || !user || user !== targets.get(fb) || user.w !== w || user.h !== h)) d3d.leave();   // 換畫面緩衝：先把累積的畫掉
    const tg = target(fb, w, h, is3d);
    if (is3d) { if (user !== tg) { gl.bindFramebuffer(gl.FRAMEBUFFER, tg.fbo); d3d.enter(tg); user = tg; } }
    else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, tg.fbo); mode5 = null; xf.ok = false; cap(gl.CULL_FACE, false);
      if (user !== 'gl') { user = 'gl'; gl.useProgram(prog); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbuf); }
    }
    const core = { fb, find: (k) => targets.get(k) };
    while (p < u.length) {
      const op = u[p];
      if (op === 5) {
        setMode(true);
        if (used + 33 > batch.length) draw();
        for (let a = p + 1, i = 0; i < 3; i++, a += 11, used += 11) {   // 視窗座標換回裁切座標
          const c = f[a + 10];
          batch[used] = (f[a] / W * 2 - 1) * c; batch[used + 1] = (f[a + 1] / H * 2 - 1) * c; batch[used + 2] = (f[a + 2] * 2 - 1) * c; batch[used + 3] = c;
          for (let k = 0; k < 6; k++) batch[used + 4 + k] = f[a + 4 + k];
          batch[used + 10] = f[a + 3];
        }
        stats.triangles++;
        if (f[p + 11] !== f[p + 22] || f[p + 22] !== f[p + 33]) { stats.tri3d++; if (env3) stats.tri3dTex++; }
        p += 34;
        continue;
      }
      if (op === 6) { if (!xf.ok) { stats.errors++; return 2; } setMode(false); rawPrim(u[p + 1], u[p + 2], f, p + 3); p += 3 + u[p + 2] * 10; continue; }
      if (is3d && op >= 10 && op !== 18 && op !== 20) { const n = d3d.exec(u, f, p, mem, base, core); if (!n) { stats.errors++; stats.lastError = 'Direct3D 指令 ' + op; return 2; } p += n; continue; }
      draw();
      if (op === 9) { back = true; p++; }
      else if (op === 18) { page = { hwnd: u[p + 1], x: u[p + 2] | 0, y: u[p + 3] | 0, width: u[p + 4], height: u[p + 5] }; p += 6; }
      else if (op === 20) { d3d.leave(); drop(fb); stats.ms += Date.now() - t0; return KEPT; }
      else if (op === 8) { page = { hwnd: u[p + 1], x: u[p + 2] | 0, y: u[p + 3] | 0, width: w, height: h }; p += 4; }
      else if (op === 7) { setXform(u, f, p); p += 43; }
      else if (op === 2) { state(u, f, p); p += 32; }
      else if (op === 1) {
        const slot = u[p + 1], tw = u[p + 2], th = u[p + 3];
        let t = textures.get(slot);
        if (!t) { t = gl.createTexture(); textures.set(slot, t); }
        t.w = tw; t.h = th;   // 即時存檔要知道大小
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(mem, base + list + (p + 4) * 4, tw * th * 4).slice()); // 客體記憶體是共用緩衝，需複製
        stats.uploads++; stats.uploadPixels += tw * th; p += 4 + tw * th;
      } else if (op === 3) {
        const m = u[p + 1];
        cap(gl.SCISSOR_TEST, u[p + 8]);
        if (u[p + 8]) gl.scissor(u[p + 9] | 0, u[p + 10] | 0, u[p + 11], u[p + 12]);
        mask(u[p + 7]); gl.depthMask(true);
        gl.clearColor(q8(f[p + 2]), q8(f[p + 3]), q8(f[p + 4]), q8(f[p + 5])); gl.clearDepth(f[p + 6]);
        gl.clear((m & 0x4000 ? gl.COLOR_BUFFER_BIT : 0) | (m & 0x100 ? gl.DEPTH_BUFFER_BIT : 0));
        stats.clears++; p += 13;
      } else { stats.errors++; return 2; }
    }
    draw();
    if (is3d) {
      if (stats.tri3d > n3) d3dSeen = true;
      if (page && d3dSeen) { stats.frames3d++; d3dSeen = false; }
      if (page || back) { d3d.leave(); user = null; }   // 下面會動到 gl 狀態，下次重設
    } else if (stats.tri3d > n3) stats.frames3d++;
    stats.flushes++;
    if (page && direct && !gl.isContextLost() && !direct.busy(page.hwnd)) {
      const c = gl.canvas;
      if (c.width !== page.width || c.height !== page.height) { c.width = page.width; c.height = page.height; }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, tg.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.disable(gl.SCISSOR_TEST);
      gl.blitFramebuffer(0, 0, w, h, 0, page.height, page.width, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);   // 離屏緩衝第 0 列是最上列，顯示時翻回來
      direct.show(c, page); stats.shown++; stats.ms += Date.now() - t0;
      return KEPT;
    }
    if (!back && !page) { stats.ms += Date.now() - t0; return gl.isContextLost() ? 3 : KEPT; }
    stats.reads++;
    const px = tg.pixels; gl.bindFramebuffer(gl.FRAMEBUFFER, tg.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const src = new Uint32Array(px.buffer), dst = new Uint32Array(mem, base + fb, w * h);
    for (let i = 0; i < dst.length; i++) { const v = src[i]; dst[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff); }
    stats.ms += Date.now() - t0;
    if (gl.getError() || gl.isContextLost()) { stats.errors++; return 3; }
    return 0;
  }

  /* 即時存檔（savestate.js）：貼圖、畫面緩衝、Direct3D 狀態。OpenGL 的繪圖狀態不用存，轉接層每份清單都會重送 */
  const wrapOf = [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER, gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T];
  let gs = null; const glState = () => gs || (gs = require('./gl_state.js').createGlState(gl));
  function saveState() {
    if (gl.isContextLost()) throw new Error('存檔：顯示卡內容已遺失');
    const g = glState(), d = d3d ? d3d.saveState(g) : null;
    const tex = [...textures].map(([slot, t]) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); const par = wrapOf.map((p) => gl.getTexParameter(gl.TEXTURE_2D, p)); return { slot, w: t.w, h: t.h, par, data: g.readTexture(t, 0, t.w, t.h, false) }; });
    const tg = [...targets].map(([key, t]) => ({ key, w: t.w, h: t.h, ds: t.stencil, data: g.readTarget(t) }));
    if (d3d) d3d.leave(); user = null; return { d3d: d, tex, targets: tg, d3dSeen, wins: direct && direct.wins ? direct.wins : null };
  }
  function loadState(s) {
    const g = glState(); used = 0; if (d3d) d3d.leave(); user = null; mode5 = null; xf.ok = false; g.reset();
    for (const t of textures.values()) gl.deleteTexture(t); textures.clear(); for (const k of [...targets.keys()]) drop(k);
    for (const x of s.tex) {
      const t = gl.createTexture(); t.w = x.w; t.h = x.h; textures.set(x.slot, t); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, x.w, x.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, x.data);
      wrapOf.forEach((p, i) => gl.texParameteri(gl.TEXTURE_2D, p, x.par[i]));
    }
    if (s.d3d && !d3d) d3d = createD3d(gl, stats);
    if (d3d) d3d.loadState(s.d3d || { st: new Uint32Array(1024), opaque: true, tex: [] });
    for (const x of s.targets) g.writeTarget(target(x.key, x.w, x.h, x.ds), x.data);
    d3dSeen = s.d3dSeen; if (direct && direct.wins && s.wins) { direct.wins.clear(); for (const [k, v] of s.wins) direct.wins.set(k, v); }
    if (d3d) d3d.leave();
  }

  return { install: createGlForward.install({ flush, stats }), flush, stats, saveState, loadState };
}

/**
 * 視窗能不能直接顯示：程式同時用 GDI 畫在這個視窗上時（疊字、選單列），要走 StretchDIBits 才會疊在正確的底圖上。
 * 開頭先照原路 WARM 格（只畫一兩張的程式一直走原路）；直接顯示期間看到 GDI 更新就退回 HOLD 格，反覆發生就加倍。
 */
const WARM = 10, HOLD = 30, LATE_MS = 250, HOLD_MAX = 1 << 20;
function createDirectGate(now = () => Date.now()) {
  const wins = new Map();
  const of = (hwnd) => { let g = wins.get(hwnd); if (!g) wins.set(hwnd, g = { wait: WARM, hold: HOLD, on: false, dirty: false, good: 0 }); return g; };
  return {
    wins,
    /** 每次換頁問一次；true＝這一格照原路 */
    busy(hwnd) {
      const g = of(hwnd);
      if (g.on && g.dirty) { g.on = false; g.wait = g.hold; g.hold = Math.min(HOLD_MAX, g.hold * 2); g.good = 0; }
      g.dirty = false;
      if (g.wait > 0) { g.wait--; return true; }
      if (!g.on) { g.on = true; g.fresh = now() + LATE_MS; } else if (++g.good === 1000) g.hold = HOLD;
      return false;
    },
    /** GDI 更新了這個視窗。剛切過來後的第一筆不算：照原路的最後一格由 Wine 延後幾十毫秒才送出 */
    gdi(hwnd) { const g = wins.get(hwnd); if (!g || !g.on) return; if (g.fresh > now()) { g.fresh = 0; return; } g.dirty = true; },
    gone(hwnd) { wins.delete(hwnd); },
  };
}

/** 包住翻譯器的中斷掛鉤；只攔 int 0xfa 且魔數相符者。 */
createGlForward.install = ({ flush, stats }) => {
  return (cpu) => {
    if (cpu.dv && cpu.dv.byteLength > FLAG_ADDR + 4) { cpu.dv.setUint32(FLAG_ADDR, MAGIC, true); cpu.dv.setUint32(D3D_FLAG, D3D_MAGIC, true); } // 每次切片重寫（客體可能清過這頁）
    if (cpu.faGfxWrapped || !cpu.onInt) return;
    cpu.faGfxWrapped = true;
    const oi = cpu.onInt;
    cpu.onInt = (vec, c) => {
      if (vec !== 0xfa || (cpu.S[0] >>> 0) !== MAGIC) return oi(vec, c);
      let rc = 1;
      try { rc = flush(cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0, cpu.S[1] >>> 0, cpu.S[2] >>> 0); }
      catch (e) { stats.errors++; stats.lastError = String((e && e.message) || e); }
      cpu.S[0] = rc;
      return undefined;
    };
  };
};

/**
 * 產品端用：每個客體行程（cpu）各有自己的畫布與貼圖，第一次收到清單才建 WebGL2 內容；
 * 建不起來就回傳非零，客體改走軟體路徑。每個時間片重寫旗標（客體初始化記憶體可能清掉那一頁）。
 * report：每 5 秒回報一次累計值（WINE_GL_STATS=1）。
 */
function createGlHost(makeContext, report, direct) {
  const all = []; let next = 0;
  return {
    get stats() { return all.map((f) => f.stats); },
    attach(cpu) {
      let fwd = null;
      const lazy = createGlForward.install({
        flush(...a) {
          if (!fwd) { const gl = makeContext(); if (!gl) return 4; fwd = createGlForward(gl, direct); all.push(fwd); }
          const rc = fwd.flush(...a);
          if (report && Date.now() >= next) { next = Date.now() + 5000; report(Object.assign({ rc }, fwd.stats)); }
          return rc;
        }, stats: { errors: 0 },
      });
      lazy(cpu);
      const open = () => { if (!fwd) { const gl = makeContext(); if (!gl) throw new Error('這份存檔需要 WebGL2，這裡開不起來'); fwd = createGlForward(gl, direct); all.push(fwd); } return fwd; };
      (cpu.saveParts || (cpu.saveParts = [])).push({ name: 'gl', save: () => (fwd ? fwd.saveState() : null), ready: (d) => { if (d) open(); },
        load: (d) => { if (d || fwd) open().loadState(d || { tex: [], targets: [], d3d: null, d3dSeen: false, wins: new Map() }); } });
      const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
      if (rs) cpu.runSlice = (eip, budget) => { lazy(cpu); return rs(eip, budget); };
    },
  };
}

module.exports = { createGlForward, createGlHost, createDirectGate, MAGIC };
