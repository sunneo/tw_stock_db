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
 * 讀回失敗或格式錯就回傳非零，客體之後改走軟體路徑。
 */
const MAGIC = 0x46414732;   // 2：頂點多帶 w（透視校正）
const FLAG_ADDR = 0x00f01190;
const VS = `#version 300 es
layout(location=0) in vec4 a; layout(location=1) in vec4 c; layout(location=2) in vec3 st;
uniform vec2 size; out vec4 vc; out vec2 vst; out float vfog;
void main(){ gl_Position=vec4(vec3(a.x/size.x*2.0-1.0, a.y/size.y*2.0-1.0, a.z*2.0-1.0)*st.z, st.z); vc=c; vst=st.xy; vfog=a.w; }`;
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

function createGlForward(gl) {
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
  for (const n of ['size', 'env', 'alphaFunc', 'alphaRef', 'fogMode', 'fogColor', 'fogP']) U[n] = gl.getUniformLocation(prog, n);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  [[0, 4, 0], [1, 4, 16], [2, 3, 32]].forEach(([loc, n, off]) => {
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 44, off);
  });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  const textures = new Map(), targets = new Map();
  const stats = { flushes: 0, triangles: 0, draws: 0, uploads: 0, uploadPixels: 0, clears: 0, errors: 0, ms: 0 };
  let batch = new Float32Array(33 * 4096), used = 0;

  function target(key, w, h) {
    let t = targets.get(key);
    if (t && t.w === w && t.h === h) return t;
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const [fmt, att] of [[gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT]]) {
      const rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, fmt, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, att, gl.RENDERBUFFER, rb);
    }
    gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    t = { w, h, fbo, pixels: new Uint8Array(w * h * 4) };
    targets.set(key, t);
    return t;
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
    const tg = target(fb, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tg.fbo); gl.viewport(0, 0, w, h); gl.uniform2f(U.size, w, h);
    let p = 3;
    while (p < u.length) {
      const op = u[p];
      if (op === 5) {
        if (used + 33 > batch.length) draw();
        batch.set(f.subarray(p + 1, p + 34), used); used += 33; stats.triangles++; p += 34;
        continue;
      }
      draw();
      if (op === 2) { state(u, f, p); p += 32; }
      else if (op === 1) {
        const slot = u[p + 1], tw = u[p + 2], th = u[p + 3];
        let t = textures.get(slot);
        if (!t) { t = gl.createTexture(); textures.set(slot, t); }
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
    const px = tg.pixels;
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const src = new Uint32Array(px.buffer), dst = new Uint32Array(mem, base + fb, w * h);
    for (let i = 0; i < dst.length; i++) { const v = src[i]; dst[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff); }
    stats.flushes++; stats.ms += Date.now() - t0;
    if (gl.getError() || gl.isContextLost()) { stats.errors++; return 3; }
    return 0;
  }

  return { install: createGlForward.install({ flush, stats }), flush, stats };
}

/** 包住翻譯器的中斷掛鉤；只攔 int 0xfa 且魔數相符者。 */
createGlForward.install = ({ flush, stats }) => {
  return (cpu) => {
    if (cpu.dv && cpu.dv.byteLength > FLAG_ADDR + 4) cpu.dv.setUint32(FLAG_ADDR, MAGIC, true); // 每次切片重寫（客體可能清過這頁）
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
 */
function createGlHost(makeContext) {
  const all = [];
  return {
    get stats() { return all.map((f) => f.stats); },
    attach(cpu) {
      let fwd = null;
      const lazy = createGlForward.install({
        flush(...a) {
          if (!fwd) { const gl = makeContext(); if (!gl) return 4; fwd = createGlForward(gl); all.push(fwd); }
          return fwd.flush(...a);
        }, stats: { errors: 0 },
      });
      lazy(cpu);
      const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
      if (rs) cpu.runSlice = (eip, budget) => { lazy(cpu); return rs(eip, budget); };
    },
  };
}

module.exports = { createGlForward, createGlHost, MAGIC };
