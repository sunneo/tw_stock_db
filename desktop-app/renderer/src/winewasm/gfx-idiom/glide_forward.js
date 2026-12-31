'use strict';
/*
 * glide_forward.js — Glide 3 的宿主端（WebGL2）。客體端見 wine-native/tools/glide3x-shim/。
 * 開關：install 在客體位址 0x00f01198 寫魔數；轉接層看到才讓 grSstWinOpen 成功。
 * 敲門：int 0xfa，eax=魔數 ebx=指令串 ecx=位元組數 edx=客體畫面位址（32 位元 BGRX、上列在前）。
 * 換頁前若有 WINPOS（視窗、客戶區螢幕座標與大小），而且宿主能直接顯示（opts.direct），畫布直接交給頁面：不讀回、回傳 0，客體不用貼。
 * 回傳 eax：0 成功；0x100 成功且畫面位址已更新（客體要貼到視窗）；其他為錯誤。
 *
 * 指令：[代號][整筆字數][參數…]，代號與 glide3x_shim.c 的 enum 一致。
 * 所有 Glide 狀態語意都在這裡；客體只序列化呼叫。
 */
const MAGIC = 0x46414732;
const FLAG_ADDR = 0x00f01198;

const C = { WINOPEN: 1, WINCLOSE: 2, DRAW: 3, CLEAR: 4, SWAP: 5, TEXDL: 6, TEXPART: 7, TABLE: 8, FOGTABLE: 9,
  GAMMATABLE: 10, GAMMA: 11, LFBLOCK: 12, LFBUNLOCK: 13, LFBWRITE: 14, LFBREAD: 15, GUFOG: 16, WINPOS: 17 };
const S = { ALPHABLEND: 32, ALPHACOMBINE: 33, ALPHATESTFN: 34, ALPHATESTREF: 35, CHROMAMODE: 36, CHROMAVALUE: 37,
  CLIPWINDOW: 38, COLORCOMBINE: 39, COLORMASK: 40, CONSTCOLOR: 41, COORDSPACE: 42, CULLMODE: 43, DEPTHBIAS: 44,
  DEPTHFUNC: 45, DEPTHMODE: 46, DEPTHMASK: 47, DEPTHRANGE: 48, DITHER: 49, FOGCOLOR: 50, FOGMODE: 51,
  LFBCONSTALPHA: 52, LFBCONSTDEPTH: 53, LFBCOLORFMT: 54, LFBSWIZZLE: 55, RENDERBUFFER: 56, ORIGIN: 57,
  VIEWPORT: 58, ENABLE: 59, DISABLE: 60, ITRGB: 61,
  TEXCOMBINE: 64, TEXCLAMP: 65, TEXFILTER: 66, TEXLODBIAS: 67, TEXMIPMAP: 68, TEXSOURCE: 69, TEXDETAIL: 70,
  TEXMULTIBASE: 71, TEXNCC: 72, TEXMULTIBASEADDR: 73 };

const TMU_BYTES = 0x1000000, PAGE = 12;
const PAL_ROWS = 1024;
const STRIDE = 15;                       // 每頂點浮點數
const bppOf = (f) => (f >= 0x12 ? 4 : f >= 8 ? 2 : 1);
const lodDim = (lod, aspect) => {
  const big = 1 << Math.min(11, Math.max(0, lod)), sm = Math.max(1, big >> Math.abs(aspect));
  return aspect >= 0 ? [big, sm] : [sm, big];
};
const inMask = (l, evenOdd) => (evenOdd & (l & 1 ? 2 : 1)) !== 0;

const VS = `#version 300 es
layout(location=0) in vec4 aPos;  // ndc x, ndc y, 深度 0..1, w
layout(location=1) in vec4 aCol;
layout(location=2) in vec4 aUV;   // tmu0 uv, tmu1 uv
layout(location=3) in vec3 aExtra;// pal0 列, pal1 列, 霧用 w
out vec4 vColW; out float vW; out vec4 vUV; flat out vec2 vPal; out float vZ;
void main(){
  float w=aPos.w;
  gl_Position=vec4(aPos.xy*w, (aPos.z*2.0-1.0)*w, w);
  gl_PointSize=1.0;
  vColW=aCol*w; vW=w; vUV=aUV; vPal=aExtra.xy; vZ=aPos.z;
}`;

const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
in vec4 vColW; in float vW; in vec4 vUV; flat in vec2 vPal; in float vZ;
out vec4 o;
uniform sampler2D tex0, tex1, palTex, fogTex;
uniform ivec4 cc;      // func, factor, local, other
uniform ivec4 ac;      // func, factor, local, other
uniform ivec2 inv;     // color invert, alpha invert
uniform ivec4 tc0, tc1;// rgb func, rgb factor, alpha func, alpha factor
uniform ivec2 tinv0, tinv1;
uniform ivec2 texMode; // 0 無, 1 RGBA, 2 索引色
uniform ivec2 texLin;  // 索引色用的雙線性
uniform ivec2 texWrap0, texWrap1;
uniform vec4 constColor;
uniform int chromaOn; uniform vec3 chromaKey;
uniform int alphaFunc; uniform float alphaRef;
uniform int fogMode; uniform vec3 fogColor;
uniform int wbuf; uniform float depthBias;

float factor1(int f, float l, float aL, float aO, float tA, float tC){
  int b=f&7; float v = b==1?l : b==2?aO : b==3?aL : b==4?tA : b==5?tC : 0.0;
  return (f&8)!=0 ? 1.0-v : v;
}
vec3 factor3(int f, vec3 l, float aL, float aO, float tA, vec3 tC){
  int b=f&7; vec3 v = b==1?l : b==2?vec3(aO) : b==3?vec3(aL) : b==4?vec3(tA) : b==5?tC : vec3(0.0);
  return (f&8)!=0 ? 1.0-v : v;
}
vec3 comb3(int fn, vec3 f, vec3 other, vec3 local, float aL){
  if(fn==1) return local;
  if(fn==2) return vec3(aL);
  if(fn==3) return f*other;
  if(fn==4) return f*other+local;
  if(fn==5) return f*other+aL;
  if(fn==6) return f*(other-local);
  if(fn==7) return f*(other-local)+local;
  if(fn==8) return f*(other-local)+aL;
  if(fn==9) return f*(-local)+local;
  if(fn==16) return f*(-local)+aL;
  return vec3(0.0);
}
float comb1(int fn, float f, float other, float local, float aL){
  if(fn==1) return local;
  if(fn==2) return aL;
  if(fn==3) return f*other;
  if(fn==4) return f*other+local;
  if(fn==5) return f*other+aL;
  if(fn==6) return f*(other-local);
  if(fn==7) return f*(other-local)+local;
  if(fn==8) return f*(other-local)+aL;
  if(fn==9) return f*(-local)+local;
  if(fn==16) return f*(-local)+aL;
  return 0.0;
}
int wrapI(int i, int n, int mode){ return mode==1 ? clamp(i,0,n-1) : ((i%n)+n)%n; }
vec4 palFetch(sampler2D t, ivec2 p, int row){
  vec2 ia=texelFetch(t,p,0).rg;
  vec4 c=texelFetch(palTex, ivec2(int(ia.r*255.0+0.5), row),0);
  return vec4(c.rgb, c.a*ia.g);
}
vec4 sampleTex(sampler2D t, int mode, int lin, vec2 uv, int row, ivec2 wrap){
  if(mode==1) return texture(t,uv);
  ivec2 sz=textureSize(t,0);
  vec2 st=uv*vec2(sz);
  if(lin==0){ ivec2 p=ivec2(floor(st)); return palFetch(t, ivec2(wrapI(p.x,sz.x,wrap.x),wrapI(p.y,sz.y,wrap.y)), row); }
  st-=0.5; ivec2 p=ivec2(floor(st)); vec2 f=st-vec2(p);
  int x0=wrapI(p.x,sz.x,wrap.x), x1=wrapI(p.x+1,sz.x,wrap.x), y0=wrapI(p.y,sz.y,wrap.y), y1=wrapI(p.y+1,sz.y,wrap.y);
  return mix(mix(palFetch(t,ivec2(x0,y0),row), palFetch(t,ivec2(x1,y0),row), f.x),
             mix(palFetch(t,ivec2(x0,y1),row), palFetch(t,ivec2(x1,y1),row), f.x), f.y);
}
vec4 texUnit(ivec4 t, ivec2 iv, vec4 local, vec4 other){
  vec3 fc=factor3(t.y, local.rgb, local.a, other.a, 0.0, local.rgb);
  float fa=factor1(t.w, local.a, local.a, other.a, 0.0, 0.0);
  vec4 r=clamp(vec4(comb3(t.x,fc,other.rgb,local.rgb,local.a), comb1(t.z,fa,other.a,local.a,local.a)),0.0,1.0);
  if(iv.x!=0) r.rgb=1.0-r.rgb;
  if(iv.y!=0) r.a=1.0-r.a;
  return r;
}
void main(){
  vec4 iter=clamp(vColW/vW,0.0,1.0);
  vec4 tex=vec4(1.0);
  if(texMode.x!=0 || texMode.y!=0){
    vec4 up=vec4(0.0);
    if(texMode.y!=0) up=texUnit(tc1, tinv1, sampleTex(tex1,texMode.y,texLin.y,vUV.zw,int(vPal.y+0.5),texWrap1), vec4(0.0));
    vec4 loc=texMode.x!=0 ? sampleTex(tex0,texMode.x,texLin.x,vUV.xy,int(vPal.x+0.5),texWrap0) : vec4(0.0);
    tex=texUnit(tc0, tinv0, loc, up);
  }
  float aLocal = ac.z==0?iter.a : ac.z==1?constColor.a : vZ;
  float aOther = ac.w==0?iter.a : ac.w==1?tex.a : constColor.a;
  vec3 local = cc.z==0?iter.rgb:constColor.rgb;
  vec3 other = cc.w==0?iter.rgb : cc.w==1?tex.rgb : constColor.rgb;
  if(chromaOn!=0 && all(lessThan(abs(other-chromaKey), vec3(0.5/255.0)))) discard;
  float af=factor1(ac.y, aLocal, aLocal, aOther, tex.a, 0.0);
  float a=clamp(comb1(ac.x,af,aOther,aLocal,aLocal),0.0,1.0);
  if(inv.y!=0) a=1.0-a;
  vec3 cf=factor3(cc.y, local, aLocal, aOther, tex.a, tex.rgb);
  vec3 c=clamp(comb3(cc.x,cf,other,local,aLocal),0.0,1.0);
  if(inv.x!=0) c=1.0-c;
  if(alphaFunc!=7){
    float v=floor(a*255.0+0.5), r=alphaRef;
    bool p = alphaFunc==1?v<r : alphaFunc==2?v==r : alphaFunc==3?v<=r : alphaFunc==4?v>r : alphaFunc==5?v!=r : alphaFunc==6?v>=r : false;
    if(!p) discard;
  }
  float lw=clamp(log2(max(vW,1.0))/16.0,0.0,1.0);
  if(fogMode!=0){
    float f = fogMode==1 ? texture(fogTex, vec2(lw,0.5)).r : iter.a;
    c=mix(c,fogColor,f);
  }
  gl_FragDepth = clamp((wbuf!=0 ? lw : vZ) + depthBias, 0.0, 1.0);
  o=vec4(c,a);
}`;

/* 把一張來源圖畫到目前的緩衝：present（伽瑪＋紅藍互換）與 LFB 回貼 */
const QVS = `#version 300 es
out vec2 uv;
void main(){ vec2 p=vec2((gl_VertexID&1)*2, (gl_VertexID&2)); uv=p; gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
const QFS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D src, gam; uniform int mode;
void main(){
  vec4 c=texture(src,mode==2?vec2(uv.x,1.0-uv.y):uv);
  if(mode==2) o=vec4(texture(gam,vec2((c.r*255.0+0.5)/256.0,0.5)).r, texture(gam,vec2((c.g*255.0+0.5)/256.0,0.5)).g, texture(gam,vec2((c.b*255.0+0.5)/256.0,0.5)).b, 1.0); // 直接顯示：畫布最上列在最後
  else if(mode==0){ // 呈現
    o=vec4(texture(gam,vec2((c.b*255.0+0.5)/256.0,0.5)).b,
           texture(gam,vec2((c.g*255.0+0.5)/256.0,0.5)).g,
           texture(gam,vec2((c.r*255.0+0.5)/256.0,0.5)).r, 1.0);
  } else { if(c.a<0.5) discard; o=vec4(c.rgb,1.0); }
}`;

function createGlideForward(glSource, opts) {
  // glSource：WebGL2 內容，或回傳它的函式（產品端：客體真的開 Glide 視窗才建）
  let gl = typeof glSource === 'function' ? null : glSource;
  const trace = opts && opts.trace; let traced = 0;
  const compile = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const link = (vs, fs) => {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  };
  const stats = { flushes: 0, frames: 0, direct: 0, draws: 0, vertices: 0, uploads: 0, uploadBytes: 0, stateChanges: 0,
    lfbLocks: 0, clears: 0, errors: 0, ms: 0, readMs: 0, unknown: 0 };
  let R = null;              // GL 物件（首次開窗才建）

  function initGL() {
    const prog = link(VS, FS), quad = link(QVS, QFS);
    const U = {};
    for (const n of ['tex0', 'tex1', 'palTex', 'fogTex', 'cc', 'ac', 'inv', 'tc0', 'tc1', 'tinv0', 'tinv1', 'texMode',
      'texLin', 'texWrap0', 'texWrap1', 'constColor', 'chromaOn', 'chromaKey', 'alphaFunc', 'alphaRef', 'fogMode',
      'fogColor', 'wbuf', 'depthBias']) U[n] = gl.getUniformLocation(prog, n);
    const QU = {};
    for (const n of ['src', 'gam', 'mode']) QU[n] = gl.getUniformLocation(quad, n);
    const vao = gl.createVertexArray(), vbo = gl.createBuffer(), emptyVao = gl.createVertexArray();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    [[0, 4, 0], [1, 4, 4], [2, 4, 8], [3, 3, 12]].forEach(([loc, n, off]) => {
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, STRIDE * 4, off * 4);
    });
    gl.useProgram(prog);
    gl.uniform1i(U.tex0, 0); gl.uniform1i(U.tex1, 1); gl.uniform1i(U.palTex, 2); gl.uniform1i(U.fogTex, 3);
    gl.useProgram(quad); gl.uniform1i(QU.src, 4); gl.uniform1i(QU.gam, 5);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.disable(gl.DITHER);
    const mk = (unit, ifmt, w, h, filter) => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    sent = {};
    R = { prog, quad, U, QU, vao, vbo, emptyVao,
      palTex: mk(2, gl.RGBA8, 256, PAL_ROWS, gl.NEAREST),
      fogTex: mk(3, gl.R8, 256, 1, gl.LINEAR),
      gamTex: mk(5, gl.RGBA8, 256, 1, gl.NEAREST),
      mk };
  }

  /* ---------------- 狀態 ---------------- */
  let G = null;
  function gammaCurve(v) {
    const t = new Uint8Array(256), e = 1 / (v > 0 ? v : 1);
    for (let i = 0; i < 256; i++) t[i] = Math.round(Math.pow(i / 255, e) * 255);
    return t;
  }
  function newContext(w, h, cfmt, origin) {
    return {
      w, h, cfmt, origin,
      st: new Map(),
      tmu: [newTmu(), newTmu()],
      palette: new Uint32Array(256), palRow: 0, palRows: new Map(), palNext: 0,
      ncc: [new Uint8Array(112), new Uint8Array(112)], nccVer: [0, 0],
      fog: new Uint8Array(64), gamma: [1.3, 1.3, 1.3].map(gammaCurve), gammaDirty: true,   // 驅動的 grSstWinOpen 開窗就設 1.3，程式自己設定時整張取代
      dirty: true, sfront: 0, buf: null,
    };
  }
  function newTmu() {
    return { mem: null, pageVer: new Uint32Array(TMU_BYTES >>> PAGE), source: null,
      combine: [1, 0, 1, 0, 0, 0], clamp: [0, 0], filter: [0, 0], mipmap: [0, 0], nccSel: 0 };
  }
  const get = (op, def) => G.st.get(op) || def;

  function makeTargets(w, h) {
    const color = [0, 1].map(() => {
      const t = R.mk(4, gl.RGBA8, w, h, gl.NEAREST);
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      return { tex: t, fbo };
    });
    const depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    for (const c of color) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.depthMask(true);
      gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    const out = { tex: R.mk(4, gl.RGBA8, w, h, gl.NEAREST), fbo: gl.createFramebuffer() };
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.tex, 0);
    return { color, depth, out, lfbTex: R.mk(4, gl.RGBA8, w, h, gl.NEAREST), pixels: new Uint8Array(w * h * 4) };
  }

  /* ---------------- 顏色與解碼 ---------------- */
  function color4(v) {
    const b3 = v >>> 24, b2 = (v >>> 16) & 255, b1 = (v >>> 8) & 255, b0 = v & 255;
    let r, g, b, a;
    switch (G.cfmt) {
      case 1: a = b3; b = b2; g = b1; r = b0; break;   // ABGR
      case 2: r = b3; g = b2; b = b1; a = b0; break;   // RGBA
      case 3: b = b3; g = b2; r = b1; a = b0; break;   // BGRA
      default: a = b3; r = b2; g = b1; b = b0;         // ARGB
    }
    return [r / 255, g / 255, b / 255, a / 255];
  }
  const ex5 = (v) => (v << 3) | (v >> 2), ex6 = (v) => (v << 2) | (v >> 4), ex4 = (v) => v * 17;
  const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  const s9 = (v) => (v & 0x100 ? v - 512 : v & 0x1ff);   // NCC 的 9 位元帶號

  function ncc(tmu, v) {
    const t = G.ncc[G.tmu[tmu].nccSel], dv = new DataView(t.buffer);
    const y = t[v >> 4], i = 16 + ((v >> 2) & 3) * 6, q = 40 + (v & 3) * 6;
    return [0, 2, 4].map((k) => clamp255(y + s9(dv.getInt16(i + k, true)) + s9(dv.getInt16(q + k, true))));
  }

  /** 解一層紋素成 RGBA（索引格式回傳 [索引, alpha] 兩通道）。 */
  function decode(tmu, fmt, src, n) {
    const pal = fmt === 5 || fmt === 6 || fmt === 14;
    const out = new Uint8Array(n * (pal ? 2 : 4));
    const d16 = bppOf(fmt) === 2;
    for (let i = 0; i < n; i++) {
      const v = d16 ? src[i * 2] | (src[i * 2 + 1] << 8) : bppOf(fmt) === 4 ? 0 : src[i];
      if (pal) { out[i * 2] = v & 255; out[i * 2 + 1] = fmt === 14 ? v >> 8 : 255; continue; }
      let r = 0, g = 0, b = 0, a = 255;
      switch (fmt) {
        case 0: case 8: r = Math.round(((v >> 5) & 7) * 255 / 7); g = Math.round(((v >> 2) & 7) * 255 / 7); b = (v & 3) * 85; if (fmt === 8) a = v >> 8; break;
        case 1: case 9: [r, g, b] = ncc(tmu, v & 255); if (fmt === 9) a = v >> 8; break;
        case 2: r = g = b = a = v; break;
        case 3: r = g = b = v; break;
        case 4: r = g = b = ex4(v & 15); a = ex4(v >> 4); break;
        case 10: r = ex5(v >> 11); g = ex6((v >> 5) & 63); b = ex5(v & 31); break;
        case 11: r = ex5((v >> 10) & 31); g = ex5((v >> 5) & 31); b = ex5(v & 31); a = v & 0x8000 ? 255 : 0; break;
        case 12: r = ex4((v >> 8) & 15); g = ex4((v >> 4) & 15); b = ex4(v & 15); a = ex4(v >> 12); break;
        case 13: r = g = b = v & 255; a = v >> 8; break;
        case 0x12: b = src[i * 4]; g = src[i * 4 + 1]; r = src[i * 4 + 2]; a = src[i * 4 + 3]; break;
        default: r = g = b = 255;
      }
      out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
    }
    return out;
  }

  /* ---------------- 貼圖快取 ---------------- */
  const cache = new Map();   // key -> {tex, ver, w, h, pal, bytes}
  const CACHE_MAX = 4096;
  function touchPages(tmu, addr, len) {
    const pv = G.tmu[tmu].pageVer;
    for (let p = addr >>> PAGE, e = (addr + len - 1) >>> PAGE; p <= e && p < pv.length; p++) pv[p]++;
  }
  function verOf(tmu, addr, len) {
    const pv = G.tmu[tmu].pageVer; let v = 0;
    for (let p = addr >>> PAGE, e = (addr + len - 1) >>> PAGE; p <= e && p < pv.length; p++) v += pv[p];
    return v;
  }
  function memOf(tmu) { const t = G.tmu[tmu]; if (!t.mem) t.mem = new Uint8Array(TMU_BYTES); return t.mem; }

  function levels(s) {
    const list = []; let off = 0;
    for (let l = s.large; l >= s.small; l--) {
      if (!inMask(l, s.evenOdd)) continue;
      const [w, h] = lodDim(l, s.aspect), len = w * h * bppOf(s.fmt);
      list.push({ lod: l, w, h, off, len }); off += len;
    }
    return { list, total: off };
  }

  function resolveTexture(tmu) {
    const s = G.tmu[tmu].source;
    if (!s) return null;
    const lv = levels(s);
    if (!lv.list.length) return null;
    const mip = G.tmu[tmu].mipmap[0] !== 0 && lv.list.length > 1 && s.evenOdd === 3;
    const used = mip ? lv.list : lv.list.slice(0, 1);
    const key = tmu + ':' + s.addr + ':' + s.large + ':' + s.small + ':' + s.aspect + ':' + s.fmt + ':' + s.evenOdd + (mip ? 'm' : '');
    let ver = verOf(tmu, s.addr, lv.total);
    if (s.fmt === 1 || s.fmt === 9) ver = ver * 1000 + G.nccVer[G.tmu[tmu].nccSel] * 2 + G.tmu[tmu].nccSel;
    let e = cache.get(key);
    if (e) { cache.delete(key); cache.set(key, e); if (e.ver === ver) return e; }
    const pal = s.fmt === 5 || s.fmt === 6 || s.fmt === 14;
    const top = used[0];
    if (!e) {
      e = { tex: gl.createTexture(), ver: -1, w: top.w, h: top.h, pal };
      gl.activeTexture(gl.TEXTURE0 + tmu); gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.texStorage2D(gl.TEXTURE_2D, used.length, pal ? gl.RG8 : gl.RGBA8, top.w, top.h);
      cache.set(key, e);
      if (cache.size > CACHE_MAX) { const [k, old] = cache.entries().next().value; gl.deleteTexture(old.tex); cache.delete(k); }
    } else { gl.activeTexture(gl.TEXTURE0 + tmu); gl.bindTexture(gl.TEXTURE_2D, e.tex); }
    const mem = memOf(tmu);
    used.forEach((L, i) => {
      const data = decode(tmu, s.fmt, mem.subarray(s.addr + L.off, s.addr + L.off + L.len), L.w * L.h);
      gl.texSubImage2D(gl.TEXTURE_2D, i, 0, 0, L.w, L.h, pal ? gl.RG : gl.RGBA, gl.UNSIGNED_BYTE, data);
      stats.uploads++; stats.uploadBytes += L.len;
    });
    e.ver = ver; e.mips = used.length;
    return e;
  }

  /* ---------------- 色盤列 ---------------- */
  function paletteRow() {
    // 同樣內容沿用同一列，換色盤不必中斷批次
    let h1 = 0x811c9dc5, h2 = 0x1000193;
    for (let i = 0; i < 256; i++) { h1 = Math.imul(h1 ^ G.palette[i], 16777619); h2 = Math.imul(h2 + G.palette[i] + i, 2246822519); }
    const key = (h1 >>> 0) + ':' + (h2 >>> 0);
    let row = G.palRows.get(key);
    if (row !== undefined) return row;
    if (G.palNext >= PAL_ROWS) { drawBatch(); G.palRows.clear(); G.palNext = 0; }
    row = G.palNext++;
    const px = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) {
      const v = G.palette[i];
      px[i * 4] = (v >>> 16) & 255; px[i * 4 + 1] = (v >>> 8) & 255; px[i * 4 + 2] = v & 255; px[i * 4 + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, R.palTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    G.palRows.set(key, row);
    return row;
  }

  /* ---------------- 套用狀態 ---------------- */
  let batch = new Float32Array(STRIDE * 16384), used = 0, batchPrim = 0;
  let cur = null;   // 本批次的貼圖資訊

  function drawBatch() {
    if (!used) return;
    gl.bindVertexArray(R.vao); gl.bindBuffer(gl.ARRAY_BUFFER, R.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, batch.subarray(0, used), gl.STREAM_DRAW);
    gl.drawArrays(batchPrim, 0, used / STRIDE);
    stats.draws++; stats.vertices += used / STRIDE; used = 0;
  }

  const blendMap = (f, isSrc) => {
    switch (f) {
      case 0: return gl.ZERO; case 1: return gl.SRC_ALPHA; case 2: return isSrc ? gl.DST_COLOR : gl.SRC_COLOR;
      case 3: return gl.DST_ALPHA; case 4: return gl.ONE; case 5: return gl.ONE_MINUS_SRC_ALPHA;
      case 6: return isSrc ? gl.ONE_MINUS_DST_COLOR : gl.ONE_MINUS_SRC_COLOR; case 7: return gl.ONE_MINUS_DST_ALPHA;
      case 15: return isSrc ? gl.SRC_ALPHA_SATURATE : gl.SRC_COLOR;
    }
    return isSrc ? gl.ONE : gl.ZERO;
  };

  function bindTarget(back) {
    const idx = back ? 1 - G.sfront : G.sfront;
    gl.bindFramebuffer(gl.FRAMEBUFFER, G.buf.color[idx].fbo);
    gl.viewport(0, 0, G.w, G.h);
  }
  const renderToBack = () => get(S.RENDERBUFFER, [1])[0] !== 0;

  function scissorRect() {
    const c = get(S.CLIPWINDOW, [0, 0, G.w, G.h]);
    const x = c[0], w = Math.max(0, c[2] - c[0]), h = Math.max(0, c[3] - c[1]);
    return [x, G.origin ? G.h - c[3] : c[1], w, h];
  }

  /* 著色器參數只在值變了才送：每換一張貼圖都要套一次狀態（Diablo II 每格約 180 次），其中大多沒變。
   * 這些參數只有 applyState 會設；換新的 GL 物件（initGL）時清掉紀錄。 */
  let sent = {};
  function u1(n, v) { if (sent[n] !== v) { sent[n] = v; gl.uniform1i(R.U[n], v); } }
  function f1(n, v) { if (sent[n] !== v) { sent[n] = v; gl.uniform1f(R.U[n], v); } }
  function un(n, set, a, b, c, d) {
    const o = sent[n];
    if (o && o[0] === a && o[1] === b && o[2] === c && o[3] === d) return;
    sent[n] = [a, b, c, d]; set.call(gl, R.U[n], a, b, c, d);
  }

  function applyState() {
    gl.useProgram(R.prog);
    bindTarget(renderToBack());
    gl.enable(gl.SCISSOR_TEST); gl.scissor(...scissorRect());
    const cm = get(S.COLORMASK, [1, 0]);
    gl.colorMask(!!cm[0], !!cm[0], !!cm[0], !!cm[1]);
    const dm = get(S.DEPTHMODE, [0])[0];
    if (dm) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.NEVER + get(S.DEPTHFUNC, [1])[0]); gl.depthMask(!!get(S.DEPTHMASK, [1])[0]); }
    else gl.disable(gl.DEPTH_TEST);
    u1('wbuf', dm === 2 || dm === 4 ? 1 : 0);
    f1('depthBias', (get(S.DEPTHBIAS, [0])[0] | 0) / 65535);
    const bl = get(S.ALPHABLEND, [4, 0, 4, 0]);
    if (bl[0] === 4 && bl[1] === 0) gl.disable(gl.BLEND);
    else { gl.enable(gl.BLEND); gl.blendFuncSeparate(blendMap(bl[0], true), blendMap(bl[1], false), bl[2] === 4 ? gl.ONE : gl.ZERO, bl[3] === 4 ? gl.ONE : gl.ZERO); }
    const cc = get(S.COLORCOMBINE, [1, 0, 0, 0, 0]), ac = get(S.ALPHACOMBINE, [1, 0, 0, 0, 0]);
    un('cc', gl.uniform4i, cc[0], cc[1], cc[2], cc[3]);
    un('ac', gl.uniform4i, ac[0], ac[1], ac[2], ac[3]);
    un('inv', gl.uniform2i, cc[4] ? 1 : 0, ac[4] ? 1 : 0);
    const k = color4(get(S.CONSTCOLOR, [0xffffffff])[0]); un('constColor', gl.uniform4f, k[0], k[1], k[2], k[3]);
    u1('chromaOn', get(S.CHROMAMODE, [0])[0]);
    const ck = color4(get(S.CHROMAVALUE, [0])[0]); un('chromaKey', gl.uniform3f, ck[0], ck[1], ck[2]);
    u1('alphaFunc', get(S.ALPHATESTFN, [7])[0]);
    f1('alphaRef', get(S.ALPHATESTREF, [0])[0]);
    const fm = get(S.FOGMODE, [0])[0] & 0xff;
    u1('fogMode', fm === 0 ? 0 : fm <= 2 ? 1 : 2);
    const fc = color4(get(S.FOGCOLOR, [0])[0]); un('fogColor', gl.uniform3f, fc[0], fc[1], fc[2]);

    // 紋理單元：只有組合式用得到貼圖時才取樣
    const needs = cc[3] === 1 || ac[3] === 1 || (cc[1] & 7) === 4 || (cc[1] & 7) === 5 || (ac[1] & 7) === 4;
    const mode = [0, 0], lin = [0, 0];
    cur = { tex: [null, null], scale: [[256, 256], [256, 256]] };
    for (let i = 0; i < 2; i++) {
      const t = G.tmu[i];
      const tc = t.combine;
      un(i ? 'tc1' : 'tc0', gl.uniform4i, tc[0], tc[1], tc[2], tc[3]);
      un(i ? 'tinv1' : 'tinv0', gl.uniform2i, tc[4] ? 1 : 0, tc[5] ? 1 : 0);
      un(i ? 'texWrap1' : 'texWrap0', gl.uniform2i, t.clamp[0], t.clamp[1]);
      // TMU1 只有在 TMU0 的組合式參考上游時才需要
      const usesUp = G.tmu[0].combine[0] >= 3 && G.tmu[0].combine[0] !== 9 || G.tmu[0].combine[2] >= 3 && G.tmu[0].combine[2] !== 9
        || (G.tmu[0].combine[1] & 7) === 2 || (G.tmu[0].combine[3] & 7) === 2;
      if (!needs || (i === 1 && !usesUp)) continue;
      const e = resolveTexture(i);
      if (!e) continue;
      mode[i] = e.pal ? 2 : 1;
      lin[i] = t.filter[1] ? 1 : 0;
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, e.tex);
      const magf = !e.pal && t.filter[1] ? gl.LINEAR : gl.NEAREST;
      const minf = e.mips > 1 ? (magf === gl.LINEAR ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST) : (!e.pal && t.filter[0] ? gl.LINEAR : gl.NEAREST);
      // 取樣參數記在貼圖物件上：同一張沒變就不重設
      const pk = magf + ':' + minf + ':' + t.clamp[0] + ':' + t.clamp[1];
      if (e.params !== pk) {
        e.params = pk;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magf);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minf);
        const wrap = (m) => (m === 1 ? gl.CLAMP_TO_EDGE : m === 2 ? gl.MIRRORED_REPEAT : gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(t.clamp[0]));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(t.clamp[1]));
      }
      const a = t.source.aspect;
      cur.scale[i] = a >= 0 ? [256, 256 >> a] : [256 >> -a, 256];
      cur.tex[i] = e;
    }
    un('texMode', gl.uniform2i, mode[0], mode[1]);
    un('texLin', gl.uniform2i, lin[0], lin[1]);
    G.dirty = false;
  }

  /* ---------------- 頂點 ---------------- */
  const V = new Float32Array(STRIDE * 3);
  let strip = [];  // 條帶／扇形接續用（存 Float32Array 複本）

  function vertex(out, o, f, u, p, L) {
    const x = f[p + L[0]], y = f[p + L[0] + 1];
    const oow = L[2] >= 0 ? f[p + L[2]] : L[3] >= 0 ? f[p + L[3]] : 1;
    const clip = get(S.COORDSPACE, [0])[0] === 1;
    let w, nx, ny, z;
    if (clip) {
      w = oow || 1; const vp = get(S.VIEWPORT, [0, 0, G.w, G.h]);
      nx = ((vp[0] + (x / w + 1) * vp[2] / 2) / G.w) * 2 - 1;
      const sy = vp[1] + (y / w + 1) * vp[3] / 2;
      ny = G.origin ? 1 - (sy / G.h) * 2 : (sy / G.h) * 2 - 1;
      z = L[1] >= 0 ? (f[p + L[1]] / w + 1) / 2 : 0;
    } else {
      w = oow > 1e-9 ? 1 / oow : 1;
      nx = (x / G.w) * 2 - 1;
      ny = G.origin ? 1 - (y / G.h) * 2 : (y / G.h) * 2 - 1;
      z = L[1] >= 0 ? f[p + L[1]] / 65535 : 0;
    }
    out[o] = nx; out[o + 1] = ny; out[o + 2] = z; out[o + 3] = w;
    let r = 255, g = 255, b = 255, a = 255;
    if (L[7] >= 0) { const c = u[p + L[7]]; a = c >>> 24; r = (c >>> 16) & 255; g = (c >>> 8) & 255; b = c & 255; }   // PARGB 固定是 ARGB，不受 grSstWinOpen 的顏色格式影響（Diablo II 開 RGBA）
    if (L[6] >= 0) { r = f[p + L[6]]; g = f[p + L[6] + 1]; b = f[p + L[6] + 2]; }
    if (L[5] >= 0) a = f[p + L[5]];
    out[o + 4] = r / 255; out[o + 5] = g / 255; out[o + 6] = b / 255; out[o + 7] = a / 255;
    for (let t = 0; t < 2; t++) {
      const st = L[8 + t] >= 0 ? L[8 + t] : L[8], qi = L[11 + t] >= 0 ? L[11 + t] : -1;
      if (st < 0) { out[o + 8 + t * 2] = 0; out[o + 9 + t * 2] = 0; continue; }
      let q = qi >= 0 ? f[p + qi] : oow;
      if (clip) q = 1;
      const s = cur.scale[t], k = q > 1e-9 || q < -1e-9 ? 1 / q : 1;
      out[o + 8 + t * 2] = f[p + st] * k / (clip ? 1 : s[0]);
      out[o + 9 + t * 2] = f[p + st + 1] * k / (clip ? 1 : s[1]);
    }
    out[o + 12] = G.palRow; out[o + 13] = G.palRow; out[o + 14] = w;
  }

  function push(prim, verts) {
    if (batchPrim !== prim || used + verts.length * STRIDE > batch.length) { drawBatch(); batchPrim = prim; }
    for (const v of verts) { batch.set(v, used); used += STRIDE; }
  }
  function tri(a, b, c, flip) {
    const cull = get(S.CULLMODE, [0])[0];
    if (cull) {
      // NDC 的面積正負號換回視窗座標（左上原點時一致，左下原點時相反）
      let area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (G.origin) area = -area;
      if (flip) area = -area;
      if (cull === 1 ? area < 0 : area > 0) return;
    }
    push(gl.TRIANGLES, [a, b, c]);
  }

  function draw(u, f, p) {
    const mode = u[p], n = u[p + 1], words = u[p + 2];
    const L = [];
    for (let i = 0; i < 14; i++) L.push(u[p + 3 + i] & 0x10000 ? u[p + 3 + i] & 0xffff : -1);
    if (L[0] < 0) return;
    if (G.dirty) { drawBatch(); applyState(); }
    const base = p + 17;
    const vs = new Array(n);
    for (let i = 0; i < n; i++) { const v = new Float32Array(STRIDE); vertex(v, 0, f, u, base + i * words, L); vs[i] = v; }
    switch (mode) {
      case 0: push(gl.POINTS, vs); break;
      case 1: for (let i = 1; i < n; i++) push(gl.LINES, [vs[i - 1], vs[i]]); break;
      case 2: for (let i = 0; i + 1 < n; i += 2) push(gl.LINES, [vs[i], vs[i + 1]]); break;
      case 3: case 5: for (let i = 2; i < n; i++) tri(vs[0], vs[i - 1], vs[i]); if (mode === 5) strip = [vs[0], vs[n - 1], 0]; break;
      case 4: for (let i = 2; i < n; i++) tri(vs[i - 2], vs[i - 1], vs[i], i & 1); strip = [vs[n - 2], vs[n - 1], n & 1]; break;
      case 6: for (let i = 0; i + 2 < n; i += 3) tri(vs[i], vs[i + 1], vs[i + 2]); break;
      case 7: {
        let [a, b, odd] = strip;
        for (let i = 0; i < n && a && b; i++) { tri(a, b, vs[i], odd); a = b; b = vs[i]; odd ^= 1; }
        strip = [a, b, odd]; break;
      }
      case 8: {
        let [a, b] = strip;
        for (let i = 0; i < n && a && b; i++) { tri(a, b, vs[i]); b = vs[i]; }
        strip = [a, b, 0]; break;
      }
    }
  }

  /* ---------------- 清除、呈現、LFB ---------------- */
  function clear(colorV, alpha, depth) {
    drawBatch();
    bindTarget(renderToBack());
    gl.enable(gl.SCISSOR_TEST); gl.scissor(...scissorRect());
    const cm = get(S.COLORMASK, [1, 0]);
    gl.colorMask(!!cm[0], !!cm[0], !!cm[0], true);
    gl.depthMask(!!get(S.DEPTHMASK, [1])[0]);
    const c = color4(colorV);
    gl.clearColor(c[0], c[1], c[2], cm[1] ? alpha / 255 : 1); gl.clearDepth(depth / 65535);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    stats.clears++; G.dirty = true;
  }

  function quadDraw(srcTex, mode, fbo, w = G.w, h = G.h) {
    gl.useProgram(R.quad); gl.bindVertexArray(R.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, R.gamTex);
    gl.uniform1i(R.QU.mode, mode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    G.dirty = true;
  }

  function uploadGamma() {
    const px = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) {
      const g = G.gamma;
      px[i * 4] = g ? g[0][i] : i; px[i * 4 + 1] = g ? g[1][i] : i; px[i * 4 + 2] = g ? g[2][i] : i; px[i * 4 + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, R.gamTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    G.gammaDirty = false;
  }

  const direct = (opts && opts.direct) || null;
  /** 把目前的前緩衝送出去；回傳 true＝已讀回客體畫面、要客體自己貼 */
  function present(mem, fbAddr) {
    const page = G.page; G.page = null;
    if (page && page.width && page.height && direct && !gl.isContextLost() && !direct.busy(page.hwnd)) {
      if (G.gammaDirty) uploadGamma();
      const c = gl.canvas;
      if (c.width !== page.width || c.height !== page.height) { c.width = page.width; c.height = page.height; }
      quadDraw(G.buf.color[G.sfront].tex, 2, null, page.width, page.height);
      direct.show(c, page); stats.direct++;
      return false;
    }
    if (!fbAddr) return false;
    if (G.gammaDirty) uploadGamma();
    quadDraw(G.buf.color[G.sfront].tex, 0, G.buf.out.fbo);
    const t = Date.now();
    gl.readPixels(0, 0, G.w, G.h, gl.RGBA, gl.UNSIGNED_BYTE, G.buf.pixels);
    mem.set(G.buf.pixels, fbAddr);
    stats.readMs += Date.now() - t;
    return true;
  }

  function readBuffer(which) {  // which：0 前、1 後；回傳 RGBA、第 0 列＝畫面最上列
    gl.bindFramebuffer(gl.FRAMEBUFFER, G.buf.color[which === 0 ? G.sfront : 1 - G.sfront].fbo);
    gl.readPixels(0, 0, G.w, G.h, gl.RGBA, gl.UNSIGNED_BYTE, G.buf.pixels);
    return G.buf.pixels;
  }
  const to565 = (r, g, b) => ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
  const SENT16 = 0x0821, SENT32 = 0x00010203;

  function lfbLock(dv, mem, type, buffer, wmode, origin, ptr, stride) {
    stats.lfbLocks++;
    drawBatch();
    const w = G.w, h = G.h, wide = wmode === 4 || wmode === 5 || (wmode >= 12 && wmode <= 14);
    if (type === 1) {   // 只寫：填哨兵值，解鎖時只回貼被改過的像素
      for (let y = 0; y < h; y++) {
        const row = ptr + y * stride;
        if (wide) for (let x = 0; x < w; x++) dv.setUint32(row + x * 4, SENT32, true);
        else for (let x = 0; x < w; x++) dv.setUint16(row + x * 2, SENT16, true);
      }
      return;
    }
    if (buffer === 2) { for (let y = 0; y < h; y++) mem.fill(0, ptr + y * stride, ptr + y * stride + w * 2); return; }
    const px = readBuffer(buffer);
    for (let y = 0; y < h; y++) {
      const sy = origin ? h - 1 - y : y;
      for (let x = 0; x < w; x++) {
        const s = (sy * w + x) * 4, r = px[s], g = px[s + 1], b = px[s + 2];
        if (wide) dv.setUint32(ptr + y * stride + x * 4, 0xff000000 | (r << 16) | (g << 8) | b, true);
        else dv.setUint16(ptr + y * stride + x * 2, wmode === 1 || wmode === 2 ? 0x8000 | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3) : to565(r, g, b), true);
      }
    }
  }

  /** 把客體記憶體裡一塊像素轉成 RGBA（透明＝不回貼）。fmt 用 GrLfbSrcFmt／WriteMode。 */
  function pixelsFrom(dv, ptr, stride, fmt, w, h, sentinel) {
    const out = new Uint8Array(w * h * 4);
    let any = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let r, g, b, a = 255;
      if (fmt === 4 || fmt === 5 || (fmt >= 12 && fmt <= 14)) {
        const v = dv.getUint32(ptr + y * stride + x * 4, true);
        if (sentinel && v === SENT32) continue;
        if (fmt >= 12) { const p = v & 0xffff; r = ex5(p >> 11); g = ex6((p >> 5) & 63); b = ex5(p & 31); }
        else { r = (v >>> 16) & 255; g = (v >>> 8) & 255; b = v & 255; }
      } else {
        const v = dv.getUint16(ptr + y * stride + x * 2, true);
        if (sentinel && v === SENT16) continue;
        if (fmt === 1 || fmt === 2) { r = ex5((v >> 10) & 31); g = ex5((v >> 5) & 31); b = ex5(v & 31); if (fmt === 2 && !(v & 0x8000)) a = 0; }
        else { r = ex5(v >> 11); g = ex6((v >> 5) & 63); b = ex5(v & 31); }
      }
      const d = (y * w + x) * 4;
      out[d] = r; out[d + 1] = g; out[d + 2] = b; out[d + 3] = a; any = any || a > 0;
    }
    return any ? out : null;
  }

  /* Diablo II 的影片：D2Glide.dll 以 8888 鎖定，卻叫 Bink 寫每像素 3 位元組（BinkCopyToBuffer 旗標 2）。
     判別：8888 鎖定、每列右側四分之一完全沒人寫、且寫過的字高位元組不像透明度（00／FF）。 */
  function packed24(dv, ptr, stride, w, h) {
    const limit = Math.ceil(w * 3 / 4);
    let odd = false;
    for (let y = 0; y < h; y++) {
      for (let x = limit; x < w; x++) if (dv.getUint32(ptr + y * stride + x * 4, true) !== SENT32) return false;
      if (!odd) for (let x = 0; x < limit; x += 7) {
        const v = dv.getUint32(ptr + y * stride + x * 4, true), hi = v >>> 24;
        if (v !== SENT32 && hi !== 0 && hi !== 255) { odd = true; break; }
      }
    }
    return odd || G.packed24;
  }
  function pixels24(dv, ptr, stride, w, h) {
    const out = new Uint8Array(w * h * 4);
    let any = false;
    for (let y = 0; y < h; y++) {
      const row = ptr + y * stride;
      let touched = false;
      for (let x = 0; x < Math.ceil(w * 3 / 4) && !touched; x += 5) touched = dv.getUint32(row + x * 4, true) !== SENT32;
      if (!touched) continue;
      for (let x = 0; x < w; x++) {
        const o = x * 3, c0 = dv.getUint8(row + o), c1 = dv.getUint8(row + o + 1), c2 = dv.getUint8(row + o + 2);
        // 還是填充值（位元組 03 02 01 00 循環）的像素＝客體沒寫（Bink 只寫有變化的區塊），保留原畫面
        if (c0 === ((3 - (o & 3)) & 3) && c1 === ((3 - ((o + 1) & 3)) & 3) && c2 === ((3 - ((o + 2) & 3)) & 3)) continue;
        const d = (y * w + x) * 4;
        out[d] = c0; out[d + 1] = c1; out[d + 2] = c2; out[d + 3] = 255;   // 24R：記憶體順序 R G B
      }
      any = true;
    }
    return any ? out : null;
  }

  /** 把 RGBA 區塊貼到前或後緩衝的 (x,y)；flip＝來源第 0 列在下方。 */
  function composite(rgba, x, y, w, h, buffer, flip) {
    drawBatch();
    const full = new Uint8Array(G.w * G.h * 4);
    for (let row = 0; row < h; row++) {
      const dy = flip ? G.h - 1 - (y + row) : y + row;
      if (dy < 0 || dy >= G.h) continue;
      const cw = Math.min(w, G.w - x);
      if (cw > 0) full.set(rgba.subarray(row * w * 4, (row * w + cw) * 4), (dy * G.w + x) * 4);
    }
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, G.buf.lfbTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, G.w, G.h, gl.RGBA, gl.UNSIGNED_BYTE, full);
    quadDraw(G.buf.lfbTex, 1, G.buf.color[buffer === 0 ? G.sfront : 1 - G.sfront].fbo);
  }

  /* ---------------- 霧表 ---------------- */
  const fogW = (i) => Math.pow(2, 3 + (i >> 2)) / (8 - (i & 3));
  function uploadFog() {
    const px = new Uint8Array(256);
    let j = 0;
    for (let k = 0; k < 256; k++) {
      const w = Math.pow(2, ((k + 0.5) / 256) * 16);
      while (j < 63 && fogW(j + 1) <= w) j++;
      const a = G.fog[j], b = G.fog[Math.min(63, j + 1)];
      const t = j < 63 ? Math.min(1, Math.max(0, (w - fogW(j)) / (fogW(j + 1) - fogW(j)))) : 0;
      px[k] = Math.round(a + (b - a) * t);
    }
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, R.fogTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.UNSIGNED_BYTE, px);
  }
  function guFog(mem, kind, ptr, a, b) {
    const t = [];
    for (let i = 0; i < 64; i++) {
      const w = fogW(i);
      t.push(kind === 0 ? 1 - Math.exp(-a * w) : kind === 1 ? 1 - Math.exp(-(a * w) * (a * w)) : Math.min(1, Math.max(0, (w - a) / (b - a))));
    }
    const k = kind === 2 ? 1 : 1 / (t[63] || 1);
    for (let i = 0; i < 64; i++) mem[ptr + i] = Math.round(Math.min(1, Math.max(0, t[i] * k)) * 255);
  }

  /* ---------------- 指令迴圈 ---------------- */
  function stateCmd(op, u, p, n) {
    const tmuOp = op >= S.TEXCOMBINE;
    if (tmuOp) {
      const i = u[p] & 1, t = G.tmu[i];
      const a = Array.from(u.subarray(p + 1, p + n), (v) => v | 0);
      switch (op) {
        case S.TEXCOMBINE: if (same(t.combine, a)) return; t.combine = a; break;
        case S.TEXCLAMP: if (same(t.clamp, a)) return; t.clamp = a; break;
        case S.TEXFILTER: if (same(t.filter, a)) return; t.filter = a; break;
        case S.TEXMIPMAP: if (same(t.mipmap, a)) return; t.mipmap = a; break;
        case S.TEXSOURCE: {
          const src = { addr: a[0] >>> 0, evenOdd: a[1], small: a[2], large: a[3], aspect: a[4], fmt: a[5] };
          const o = t.source;
          if (o && o.addr === src.addr && o.evenOdd === src.evenOdd && o.small === src.small && o.large === src.large && o.aspect === src.aspect && o.fmt === src.fmt) return;
          t.source = src; break;
        }
        case S.TEXNCC: G.tmu[0].nccSel = G.tmu[1].nccSel = a[0] & 1; break;
        default: return;
      }
    } else {
      const a = Array.from(u.subarray(p, p + n), (v) => v >>> 0);
      if (op === S.ORIGIN) { G.origin = a[0]; }
      else if (op === S.ENABLE || op === S.DISABLE) return;
      const old = G.st.get(op);
      if (old && same(old, a)) return;
      G.st.set(op, a);
      if (op === S.CLIPWINDOW || op === S.VIEWPORT) G.st.set(op, a.map((v) => v | 0));
    }
    drawBatch(); G.dirty = true; stats.stateChanges++;
  }
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);

  /** 回傳 0 成功；0x100＝畫面位址已更新。 */
  function flush(buffer, base, list, bytes, fb) {
    const t0 = Date.now();
    const u = new Uint32Array(buffer, base + list, bytes >>> 2);
    const f = new Float32Array(buffer, base + list, bytes >>> 2);
    const mem = new Uint8Array(buffer, base);
    const dv = new DataView(buffer, base);
    let p = 0, shown = false, drewFront = false, presented = false;
    stats.flushes++;
    while (p + 2 <= u.length) {
      const op = u[p], len = u[p + 1], a = p + 2, n = len - 2;
      if (len < 2 || p + len > u.length) { stats.errors++; return 2; }
      p += len;
      if (trace && traced < 3000 && op !== C.DRAW && op !== C.TEXDL) { traced++; trace(op + ':' + Array.from(u.subarray(a, a + Math.min(n, 8)), (v) => v >>> 0).join(',')); }
      if (op === C.WINOPEN) {
        if (!gl) gl = glSource();
        if (!gl) return 4;                 // 沒有 WebGL2：grSstWinOpen 回失敗
        if (!R) initGL();
        drawBatch(); cache.forEach((e) => gl.deleteTexture(e.tex)); cache.clear();
        G = newContext(u[a], u[a + 1], u[a + 2], u[a + 3]);
        G.buf = makeTargets(G.w, G.h);
        G.palette.fill(0); G.palRow = 0;
        uploadFog(); uploadGamma();
        continue;
      }
      if (!G) return 1;
      if (op >= 32) { stateCmd(op, u, a, n); continue; }
      switch (op) {
        case C.WINCLOSE: drawBatch(); G = null; break;
        case C.WINPOS: G.page = { hwnd: u[a], x: u[a + 1] | 0, y: u[a + 2] | 0, width: u[a + 3], height: u[a + 4] }; break;
        case C.DRAW: draw(u, f, a); if (!renderToBack()) drewFront = true; break;
        case C.CLEAR: clear(u[a], u[a + 1], u[a + 2]); if (!renderToBack()) drewFront = true; break;
        case C.SWAP:
          drawBatch();
          G.sfront = 1 - G.sfront; G.dirty = true; stats.frames++;
          shown = present(mem, fb); presented = true;   // 直接顯示後，同一串裡較早讀回的那格不用再貼
          break;
        case C.TEXDL: {
          const tmu = u[a] & 1, addr = u[a + 1], bytesN = u[a + 7];
          if (addr + bytesN > TMU_BYTES) break;
          drawBatch(); G.dirty = true;
          memOf(tmu).set(new Uint8Array(buffer, base + list + (a + 8) * 4, bytesN), addr);
          touchPages(tmu, addr, bytesN);
          break;
        }
        case C.TEXPART: {
          const tmu = u[a] & 1, addr = u[a + 1], evenOdd = u[a + 2], lod = u[a + 3] | 0, large = u[a + 4] | 0,
            aspect = u[a + 5] | 0, fmt = u[a + 6], t0r = u[a + 7], bytesN = u[a + 9];
          const lv = levels({ small: lod, large, aspect, evenOdd, fmt });
          const L = lv.list[lv.list.length - 1];
          if (!L) break;
          const at = addr + L.off + t0r * L.w * bppOf(fmt);
          if (at + bytesN > TMU_BYTES) break;
          drawBatch(); G.dirty = true;
          memOf(tmu).set(new Uint8Array(buffer, base + list + (a + 10) * 4, bytesN), at);
          touchPages(tmu, at, bytesN);
          break;
        }
        case C.TABLE: {
          const type = u[a], s = u[a + 1], e = u[a + 2];
          if (type < 2) {
            G.ncc[type].set(new Uint8Array(buffer, base + list + (a + 3) * 4, 112)); G.nccVer[type]++;
            drawBatch(); G.dirty = true;
          } else {
            for (let i = s; i <= e && i < 256; i++) G.palette[i] = u[a + 3 + i - s];
            G.palRow = paletteRow();
          }
          break;
        }
        case C.FOGTABLE: drawBatch(); G.fog.set(new Uint8Array(buffer, base + list + a * 4, 64)); uploadFog(); G.dirty = true; break;
        case C.GAMMATABLE: {
          const cnt = u[a], g = [new Uint8Array(256), new Uint8Array(256), new Uint8Array(256)];
          for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) g[c][i] = i < cnt ? u[a + 1 + c * cnt + i] & 255 : i;
          G.gamma = g; G.gammaDirty = true;
          break;
        }
        case C.GAMMA: {
          G.gamma = [f[a], f[a + 1], f[a + 2]].map(gammaCurve); G.gammaDirty = true;
          break;
        }
        case C.LFBLOCK: lfbLock(dv, mem, u[a], u[a + 1], u[a + 2], u[a + 3], u[a + 4], u[a + 5]); G.dirty = true; break;
        case C.LFBUNLOCK: {
          const type = u[a], buf = u[a + 1], wmode = u[a + 2], origin = u[a + 3], ptr = u[a + 4], stride = u[a + 5];
          if (type !== 1 || buf > 1) break;
          if (opts && opts.dumpLfb) opts.dumpLfb(mem.subarray(ptr, ptr + stride * G.h), { wmode, stride, w: G.w, h: G.h });
          G.packed24 = wmode === 5 && packed24(dv, ptr, stride, G.w, G.h);
          const img = G.packed24 ? pixels24(dv, ptr, stride, G.w, G.h) : pixelsFrom(dv, ptr, stride, wmode, G.w, G.h, true);
          if (img) { composite(img, 0, 0, G.w, G.h, buf, origin === 1); if (buf === 0) drewFront = true; }
          break;
        }
        case C.LFBWRITE: {
          const buf = u[a], x = u[a + 1], y = u[a + 2], fmt = u[a + 3], w = u[a + 4], h = u[a + 5], stride = u[a + 6], ptr = u[a + 7];
          if (buf > 1 || !w || !h || w > 4096 || h > 4096) break;
          const img = pixelsFrom(dv, ptr, stride, fmt, w, h, false);
          if (img) { composite(img, x, y, w, h, buf, false); if (buf === 0) drewFront = true; }
          break;
        }
        case C.LFBREAD: {
          const buf = u[a], x = u[a + 1], y = u[a + 2], w = u[a + 3], h = u[a + 4], stride = u[a + 5], dst = u[a + 6];
          drawBatch();
          const px = readBuffer(buf); G.dirty = true;
          for (let row = 0; row < h && y + row < G.h; row++) for (let i = 0; i < w && x + i < G.w; i++) {
            const s = ((y + row) * G.w + x + i) * 4;
            dv.setUint16(dst + row * stride + i * 2, to565(px[s], px[s + 1], px[s + 2]), true);
          }
          break;
        }
        case C.GUFOG: guFog(mem, u[a], u[a + 1], f[a + 2], f[a + 3]); break;
        default: stats.unknown++;
      }
    }
    drawBatch();
    if (drewFront && !presented && G) shown = present(mem, fb);
    stats.ms += Date.now() - t0;
    if (gl.isContextLost()) { stats.errors++; return 3; }
    return shown ? 0x100 : 0;
  }

  /* ---------------- 即時存檔（savestate.js） ----------------
   * 貼圖記憶體、狀態表、色盤列存位元組；兩張畫面與共用的深度從顯示卡讀回。解好的貼圖快取不存，讀檔後照貼圖記憶體重解。 */
  let gs = null;
  const glState = () => { while (gl.getError() && !gl.isContextLost()); return gs || (gs = require('./gl_state.js').createGlState(gl)); };
  function openGL() {
    if (!gl) gl = glSource();
    if (!gl) throw new Error('這份存檔需要 WebGL2，這裡開不起來');
    if (!R) initGL();
  }
  const targetOf = (i) => ({ fbo: G.buf.color[i].fbo, w: G.w, h: G.h, d24: true });
  function saveState() {
    if (!G) return null;
    if (gl.isContextLost()) throw new Error('存檔：顯示卡內容已遺失');
    drawBatch();
    const g = glState(), { w, h, cfmt, origin, sfront, palRow, palNext } = G;
    const a = g.readTarget(targetOf(0)), b = g.readTarget(targetOf(1));
    const tmu = G.tmu.map((t) => {
      const runs = [];   // 寫過的頁，連續的併成一段
      for (let p = 0; p < t.pageVer.length; p++) if (t.pageVer[p]) { let e = p; while (e < t.pageVer.length && t.pageVer[e]) e++; runs.push({ at: p << PAGE, data: t.mem.slice(p << PAGE, e << PAGE) }); p = e; }
      return { runs, source: t.source && { ...t.source }, combine: [...t.combine], clamp: [...t.clamp], filter: [...t.filter], mipmap: [...t.mipmap], nccSel: t.nccSel };
    });
    const pal = palNext ? g.readTexture(R.palTex, 0, 256, palNext) : new Uint8Array(0);
    G.dirty = true;      // 上面動過 gl 的狀態，下次畫之前重設
    return { w, h, cfmt, origin, sfront, palRow, palNext, pal, palRows: [...G.palRows], palette: G.palette.slice(), packed24: !!G.packed24, page: G.page ? { ...G.page } : null,
      st: [...G.st].map(([k, v]) => [k, [...v]]), tmu, ncc: G.ncc.map((x) => x.slice()), fog: G.fog.slice(), gamma: G.gamma.map((x) => x.slice()),
      color: [a.color, b.color], depth: a.depth, strip: strip.map((v) => (typeof v === 'number' ? v : Array.from(v))) };
  }
  function freeTargets(t) {
    for (const x of [...t.color, t.out]) { gl.deleteFramebuffer(x.fbo); gl.deleteTexture(x.tex); }
    gl.deleteRenderbuffer(t.depth); gl.deleteTexture(t.lfbTex);
  }
  function loadState(s) {
    used = 0; cur = null; strip = [];
    if (G) freeTargets(G.buf);
    G = null;
    if (!s) return;
    openGL(); const g = glState(); g.reset();
    cache.forEach((e) => gl.deleteTexture(e.tex)); cache.clear();
    G = newContext(s.w, s.h, s.cfmt, s.origin);
    G.buf = makeTargets(G.w, G.h);
    Object.assign(G, { sfront: s.sfront, palRow: s.palRow, palNext: s.palNext, palRows: new Map(s.palRows), packed24: s.packed24, page: s.page ? { ...s.page } : null, st: new Map(s.st.map(([k, v]) => [k, [...v]])) });
    G.palette.set(s.palette); G.fog.set(s.fog); G.gamma = s.gamma.map((x) => x.slice()); s.ncc.forEach((x, i) => G.ncc[i].set(x));
    s.tmu.forEach((x, i) => {
      const t = G.tmu[i]; t.source = x.source && { ...x.source }; t.nccSel = x.nccSel;
      for (const k of ['combine', 'clamp', 'filter', 'mipmap']) t[k] = [...x[k]];
      for (const r of x.runs) { memOf(i).set(r.data, r.at); touchPages(i, r.at, r.data.length); }
    });
    strip = s.strip.map((v) => (typeof v === 'number' ? v : Float32Array.from(v)));
    for (const i of [0, 1]) g.writeTarget(targetOf(i), { color: s.color[i], depth: s.depth });
    if (s.palNext) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, R.palTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, s.palNext, gl.RGBA, gl.UNSIGNED_BYTE, s.pal); }
    uploadFog(); uploadGamma(); G.dirty = true;
  }

  /** 包住翻譯器的中斷掛鉤；只攔 int 0xfa 且魔數相符者。 */
  function install(cpu) {
    if (cpu.dv && cpu.dv.byteLength > FLAG_ADDR + 4) cpu.dv.setUint32(FLAG_ADDR, MAGIC, true);
    if (cpu.faGlideWrapped || !cpu.onInt) return;
    cpu.faGlideWrapped = true;
    const oi = cpu.onInt;
    cpu.onInt = (vec, c) => {
      if (vec !== 0xfa || (cpu.S[0] >>> 0) !== MAGIC) return oi(vec, c);
      let rc = 1;
      try { rc = flush(cpu.dv.buffer, cpu.dv.byteOffset, cpu.S[3] >>> 0, cpu.S[1] >>> 0, cpu.S[2] >>> 0); }
      catch (e) { stats.errors++; stats.lastError = String((e && e.stack) || e); }
      cpu.S[0] = rc;
      return undefined;
    };
  }
  /** 產品端用：掛上中斷掛鉤，並在每個時間片重寫旗標（客體初始化記憶體可能清掉那一頁）。 */
  function attach(cpu) {
    (cpu.saveParts || (cpu.saveParts = [])).push({ name: 'glide', save: saveState, ready: (d) => { if (d) openGL(); }, load: loadState });
    install(cpu);
    const rs = cpu.runSlice && cpu.runSlice.bind(cpu);
    if (rs) cpu.runSlice = (eip, budget) => { install(cpu); return rs(eip, budget); };
  }
  return { install, attach, flush, stats, saveState, loadState };
}

module.exports = { createGlideForward, MAGIC, FLAG_ADDR };
