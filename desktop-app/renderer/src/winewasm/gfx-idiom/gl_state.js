'use strict';
/* 即時存檔用：把 WebGL2 的貼圖與畫面緩衝（顏色、深度、模板）讀出成位元組，再寫回。只在存檔與讀檔時呼叫。
 * 深度與模板在 WebGL2 都不能直接讀：深度搬到貼圖後以著色器取出浮點位元；模板一次測一個位元，分八次畫出來。兩者都不失真。
 * 呼叫後 gl 的狀態是亂的，呼叫端要自己重設。 */
const VS = '#version 300 es\nvoid main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }';
const FS = {
  depthOut: 'uniform highp sampler2D t; out uvec4 o; void main(){ o=uvec4(floatBitsToUint(texelFetch(t,ivec2(gl_FragCoord.xy),0).r),0u,0u,1u); }',
  depthIn: 'uniform highp sampler2D t; void main(){ gl_FragDepth=texelFetch(t,ivec2(gl_FragCoord.xy),0).r; }',
  one: 'out vec4 o; void main(){ o=vec4(1.0); }',
  bit: 'uniform highp usampler2D t; uniform uint b; out vec4 o; void main(){ if((texelFetch(t,ivec2(gl_FragCoord.xy),0).r & b)==0u) discard; o=vec4(1.0); }',
  snorm: 'uniform highp sampler2D t; uniform int lv; out uvec4 o; void main(){ vec2 v=texelFetch(t,ivec2(gl_FragCoord.xy),lv).rg; o=uvec4(ivec4(ivec2(round(v*127.0)),0,1)&255); }',
};
function createGlState(gl) {
  const progs = {}, vao = gl.createVertexArray();
  const use = (k) => {
    if (!progs[k]) {
      const p = gl.createProgram();
      for (const [ty, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; precision highp int;\n' + FS[k]]]) {
        const s = gl.createShader(ty); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('存檔著色器 ' + k + '：' + gl.getShaderInfoLog(s)); gl.attachShader(p, s);
      }
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('存檔著色器 ' + k + '：' + gl.getProgramInfoLog(p)); progs[k] = p;
    }
    gl.useProgram(progs[k]); gl.bindVertexArray(vao); return progs[k];
  };
  const plain = (w, h) => {   // 全部關掉，只留最單純的畫法
    for (const c of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.BLEND, gl.CULL_FACE, gl.SCISSOR_TEST, gl.POLYGON_OFFSET_FILL, gl.DITHER]) gl.disable(c);
    gl.colorMask(true, true, true, true); gl.depthMask(false); gl.stencilMask(0); gl.depthRange(0, 1); gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  };
  const done = () => { gl.depthMask(true); gl.stencilMask(255); gl.bindFramebuffer(gl.FRAMEBUFFER, null); const e = gl.getError(); if (e) throw new Error('存讀顯示卡狀態時 WebGL 錯誤 0x' + e.toString(16)); };
  const tmpTex = (ifmt, w, h) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h); for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); return t; };
  const withFbo = (f) => { const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); try { return f(fb); } finally { gl.deleteFramebuffer(fb); } };
  const attach = (point, t, lv = 0) => gl.framebufferTexture2D(gl.FRAMEBUFFER, point, gl.TEXTURE_2D, t, lv);
  const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  const words = (w, h) => { const a = new Uint32Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, a); const r = new Uint32Array(w * h); for (let i = 0; i < r.length; i++) r[i] = a[i * 4] | 0; return [r, a]; };
  return {
    /** 一層貼圖 → 位元組。signed＝RG8_SNORM，回每點 2 位元組；否則 RGBA8 */
    readTexture(tex, lv, w, h, signed) {
      plain(w, h);
      const out = withFbo(() => {
        if (!signed) { attach(gl.COLOR_ATTACHMENT0, tex, lv); const px = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; }
        const t = tmpTex(gl.RGBA32UI, w, h); attach(gl.COLOR_ATTACHMENT0, t); const p = use('snorm');
        gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(p, 'lv'), lv); tri();
        const a = words(w, h)[1], px = new Uint8Array(w * h * 2); for (let i = 0; i < w * h; i++) { px[i * 2] = a[i * 4]; px[i * 2 + 1] = a[i * 4 + 1]; } gl.deleteTexture(t); return px;
      });
      done(); return out;
    },
    /** 畫面緩衝 { fbo, w, h, stencil, d24 } → { color, depth, stencil }。d24＝深度是 DEPTH_COMPONENT24（搬移深度時兩邊格式必須相同） */
    readTarget({ fbo, w, h, stencil, d24 }) {
      plain(w, h); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      const color = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, color);
      const ds = tmpTex(stencil ? gl.DEPTH32F_STENCIL8 : d24 ? gl.DEPTH_COMPONENT24 : gl.DEPTH_COMPONENT32F, w, h), point = stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, bits = gl.DEPTH_BUFFER_BIT | (stencil ? gl.STENCIL_BUFFER_BIT : 0);
      const depth = withFbo((fb) => {
        attach(point, ds); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo); gl.depthMask(true); gl.stencilMask(255);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, bits, gl.NEAREST); gl.depthMask(false); gl.stencilMask(0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb); attach(point, null);
        const t = tmpTex(gl.RGBA32UI, w, h); attach(gl.COLOR_ATTACHMENT0, t); use('depthOut'); gl.bindTexture(gl.TEXTURE_2D, ds); tri();
        const r = words(w, h)[0]; gl.deleteTexture(t); return new Uint8Array(r.buffer);
      });
      let sten; if (stencil) {
        sten = new Uint8Array(w * h);
        withFbo(() => {
          const t = tmpTex(gl.RGBA8, w, h), px = new Uint8Array(w * h * 4); attach(gl.COLOR_ATTACHMENT0, t); attach(point, ds); use('one'); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          for (let half = 0; half < 2; half++) {
            gl.colorMask(true, true, true, true); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.STENCIL_TEST);
            for (let c = 0; c < 4; c++) { const b = 1 << (half * 4 + c); gl.colorMask(c === 0, c === 1, c === 2, c === 3); gl.stencilFunc(gl.EQUAL, b, b); tri(); }
            gl.disable(gl.STENCIL_TEST); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            for (let i = 0; i < w * h; i++) for (let c = 0; c < 4; c++) if (px[i * 4 + c]) sten[i] |= 1 << (half * 4 + c);
          }
          gl.colorMask(true, true, true, true); gl.deleteTexture(t);
        });
      }
      gl.deleteTexture(ds); done(); return { color, depth, stencil: sten };
    },
    writeTarget({ fbo, w, h, stencil }, d) {
      plain(w, h);
      const c = tmpTex(gl.RGBA8, w, h); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d.color);
      withFbo((fb) => { attach(gl.COLOR_ATTACHMENT0, c); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST); });
      gl.deleteTexture(c); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.colorMask(false, false, false, false);
      const z = tmpTex(gl.R32F, w, h); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, new Float32Array(d.depth.slice().buffer));
      use('depthIn'); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); gl.depthMask(true); tri(); gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.deleteTexture(z);
      if (stencil) {
        const s = tmpTex(gl.R8UI, w, h); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, d.stencil);
        gl.stencilMask(255); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT); const p = use('bit'); gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.ALWAYS, 255, 255); gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
        for (let b = 1; b < 256; b <<= 1) { gl.stencilMask(b); gl.uniform1ui(gl.getUniformLocation(p, 'b'), b); tri(); }
        gl.disable(gl.STENCIL_TEST); gl.deleteTexture(s);
      }
      gl.colorMask(true, true, true, true); done();
    },
    reset: () => { plain(1, 1); done(); },
  };
}
module.exports = { createGlState };
