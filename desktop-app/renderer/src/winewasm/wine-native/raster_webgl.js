'use strict';
const { jsSame } = require('./mem_scan.js');
/* ddraw 轉接層的三角形改由顯示卡（WebGL2）畫。頂點轉換、剔除、外框仍用 raster_host.js 的 collect()（與軟體同一套座標），
 * 貼圖取樣、混合、透明度測試在著色器用整數照軟體算式做；畫面與深度緩衝在顯示卡上，客體記憶體是另一份，兩邊用影子比對同步：
 *   畫之前：客體寫過的列上傳；flush()：顯示卡畫過的範圍讀回客體記憶體。
 * 同步時機（mode）：'each'＝每次繪圖後立刻讀回（客體不必配合，一定正確）；'lazy'＝呼叫端在客體要讀寫緩衝前呼叫 flush()。
 * 任何不支援或出錯回 null，呼叫端要先 flush() 再走軟體。 */

/* 快速選項（opts.fast，逐項可關）：
 *   spec  依繪圖狀態編特化著色器（狀態變常數，沒有分支）
 *   zpos  深度由頂點位置輸出（保留提早深度測試；該次繪圖的 z 超出 0..1 才退回 gl_FragDepth）
 *   hwtex 貼圖用硬體取樣（環繞貼圖的邊緣與軟體有細微差異）
 *   flt   浮點運算代替整數仿算（需 hwtex） */
const VS = `
precision highp float;
layout(location=0) in vec4 aPos; layout(location=1) in vec4 aColor; layout(location=2) in vec4 aSpec; layout(location=3) in vec2 aUV;
uniform vec2 uSize;
out vec4 vColor; out vec3 vSpec; out vec2 vUV; out float vZw; out float vW;
invariant gl_Position;
/* aPos.w＝iw（rhw＝1/w）：gl_Position.w=1/iw 讓硬體對顏色／鏡面／貼圖座標做透視校正內插（同軟體逐像素相除）；
 * 深度 z 是螢幕空間量：位置 z 同乘 w 使硬體深度線性內插，vZ 用「z×w 與 w 各自透視內插後相除」得到螢幕線性值（WebGL2 沒有 noperspective）。iw 全相同時與舊畫法等價。 */
void main(){ vColor=aColor.bgra*255.0; vSpec=aSpec.bgr*255.0; vUV=aUV;
  float w=1.0/aPos.w;
  vZw=aPos.z*w; vW=w;
#ifdef ZPOS
  float z=(aPos.z*2.0-1.0)*w;
#else
  float z=0.0;
#endif
  gl_Position=vec4((aPos.xy/uSize*2.0-1.0)*w,z,w); }`;

const STATE_NAMES = ['uKind', 'uClampU', 'uClampV', 'uLinear', 'uUseTex', 'uAMode', 'uBlend', 'uATest', 'uAFunc', 'uOut'];

const FS = `
precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
in vec4 vColor; in vec3 vSpec; in vec2 vUV; in float vZw; in float vW;
#define vZ (vZw/vW)
#ifdef HWTEX
uniform sampler2D uTex;
/* 軟體在環繞邊緣是夾住取樣（不混到對面），所以自己取小數部分、取樣器一律夾邊 */
vec2 wrapUV(){ return vec2(uClampU!=0 ? vUV.x : fract(vUV.x), uClampV!=0 ? vUV.y : fract(vUV.y)); }
#else
uniform usampler2D uTex;
#endif
uniform ivec2 uDim; uniform int uARef;
out vec4 oColor;
int d255(int x){ return (x+1+(x>>8))>>8; }
bool alphaFails(int al){
  return uAFunc==1 || (uAFunc==2&&!(al<uARef)) || (uAFunc==3&&al!=uARef) || (uAFunc==4&&!(al<=uARef))
    || (uAFunc==5&&!(al>uARef)) || (uAFunc==6&&al==uARef) || (uAFunc==7&&!(al>=uARef));
}
#ifdef FLT
void main(){
  vec4 c=clamp(vColor/255.0,0.0,1.0);
  vec3 rgb=c.rgb; float al=c.a;
  if(uUseTex!=0){
    vec4 t=vec4(1.0);
    if(uKind!=0) t=textureLod(uTex,wrapUV(),0.0);
    if(uAMode==1) al=t.a; else if(uAMode==2) al=t.a*al;
    rgb= uUseTex==1 ? t.rgb*rgb : t.rgb;
  }
  rgb=min(vec3(1.0),rgb+clamp(vSpec/255.0,0.0,1.0));
  if(uATest!=0 && alphaFails(int(al*255.0+0.001))) discard;
  if(uBlend==3){ rgb*=al; al*=al; }
#ifndef ZPOS
  gl_FragDepth=clamp(vZ,0.0,1.0);
#endif
  if(uOut==16){
    if(uBlend!=0) oColor=vec4(rgb,al);
    else { vec3 q=floor(rgb*255.0+0.001); oColor=vec4(floor(q.r/8.0)/31.0,floor(q.g/4.0)/63.0,floor(q.b/8.0)/31.0,al); }
  }else oColor=vec4(rgb.bgr,al);
}
#else
#ifdef HWTEX
ivec4 fetch(ivec2 i){ return ivec4(texelFetch(uTex,i,0)*255.0+0.5); }
#else
ivec4 fetch(ivec2 i){ return ivec4(texelFetch(uTex,i,0)); }
#endif
void main(){
  ivec4 c=clamp(ivec4(floor(vColor+0.0005)),0,255);
  int r=c.r,g=c.g,b=c.b,al=c.a;
  if(uUseTex!=0){
    ivec4 t=ivec4(255);
    if(uKind!=0){
#ifdef HWTEX
      t=ivec4(textureLod(uTex,wrapUV(),0.0)*255.0+0.5);
#else
      ivec2 top=uDim<<16, m=uDim-1;
      int u=int(vUV.x*float(uDim.x)*65536.0), v=int(vUV.y*float(uDim.y)*65536.0);
      if(uClampU!=0) u=clamp(u,0,top.x);
      if(uClampV!=0) v=clamp(v,0,top.y);
      if(uLinear!=0){
        if(uClampU==0) u&=top.x-1;
        if(uClampV==0) v&=top.y-1;
        u-=32768; v-=32768;
        int fu=(u>>8)&255, fv=(v>>8)&255;
        ivec2 i0=ivec2(u>>16,v>>16);
        ivec2 a=clamp(i0,ivec2(0),m), z=clamp(i0+1,ivec2(0),m);
        int w11=(fu*fv)>>8, w10=fu-w11, w01=fv-w11, w00=256-fu-fv+w11;
        t=(fetch(a)*w00+fetch(ivec2(z.x,a.y))*w10+fetch(ivec2(a.x,z.y))*w01+fetch(z)*w11+128)>>8;
      }else{
        ivec2 i=ivec2(u>>16,v>>16);
        i.x= uClampU!=0 ? min(i.x,m.x) : (i.x&m.x);
        i.y= uClampV!=0 ? min(i.y,m.y) : (i.y&m.y);
        t=fetch(i);
      }
#endif
    }
    if(uAMode==1) al=t.a; else if(uAMode==2) al=d255(t.a*al);
    if(uUseTex==1){ r=d255(t.r*r); g=d255(t.g*g); b=d255(t.b*b); } else { r=t.r; g=t.g; b=t.b; }
  }
  ivec3 sp=clamp(ivec3(floor(vSpec+0.0005)),0,255);
  r=min(255,r+sp.r); g=min(255,g+sp.g); b=min(255,b+sp.b);
  if(uATest!=0 && alphaFails(al)) discard;
  if(uBlend==3){ r=d255(r*al); g=d255(g*al); b=d255(b*al); al=d255(al*al); }
#ifndef ZPOS
  gl_FragDepth=clamp(vZ,0.0,1.0);
#endif
  if(uOut==16){
    /* 565：不混合時照軟體截位；混合時保留 8 位元交給顯示卡進位（軟體是「8 位元相加再截位」，實測這樣最接近） */
    if(uBlend!=0) oColor=vec4(float(r),float(g),float(b),float(al))/255.0;
    else oColor=vec4(float(r>>3)/31.0,float(g>>2)/63.0,float(b>>3)/31.0,float(al)/255.0);
  }else oColor=vec4(float(b),float(g),float(r),float(al))/255.0;
}
#endif`;

const QUAD_VS = `#version 300 es
void main(){ gl_Position=vec4(float((gl_VertexID<<1)&2)*2.0-1.0, float(gl_VertexID&2)*2.0-1.0, 0.0, 1.0); }`;
const Z_UP_FS = `#version 300 es
precision highp float; uniform sampler2D uSrc;
void main(){ gl_FragDepth=texelFetch(uSrc,ivec2(gl_FragCoord.xy),0).r; }`;
const Z_DOWN_FS = `#version 300 es
precision highp float; precision highp int; uniform highp sampler2D uSrc; out vec4 o;
void main(){ uint b=floatBitsToUint(texelFetch(uSrc,ivec2(gl_FragCoord.xy),0).r); o=vec4(float(b&255u),float((b>>8)&255u),float((b>>16)&255u),float(b>>24))/255.0; }`;

/* 縮放／色鍵搬移：取樣公式與 ddraw 轉接層的記憶體迴圈相同（16 位元用 16.16 定點步進，32 位元用整數除法） */
const BLIT_FS = `#version 300 es
precision highp float; precision highp int; uniform highp sampler2D uSrc;
uniform ivec4 uS; uniform ivec4 uD; uniform int uKey; uniform bool u16; out vec4 o;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)-uD.xy;
  uint x = u16 ? (uint(p.x)*((uint(uS.z)<<16)/uint(uD.z)))>>16 : uint(p.x)*uint(uS.z)/uint(uD.z);
  uint y = uint(p.y)*uint(uS.w)/uint(uD.w);
  o=texelFetch(uSrc,uS.xy+ivec2(int(x),int(y)),0);
  if(uKey>=0){
    ivec3 c=ivec3(o.rgb*(u16?vec3(31.0,63.0,31.0):vec3(255.0))+0.5);
    int v = u16 ? (c.r<<11)|(c.g<<5)|c.b : (c.b<<16)|(c.g<<8)|c.r;
    if(v==uKey && (u16 || o.a==0.0)) discard;
  }
}`;

/* 反鋸齒文字：濃度圖選對照表的列，用目的地原來的顏色查出混色結果 */
const TEXT_FS = `#version 300 es
precision highp float; precision highp int; uniform highp sampler2D uDst; uniform highp usampler2D uCls; uniform highp usampler2D uLut;
uniform ivec2 uS; uniform ivec2 uD; out vec4 o;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy); int k=int(texelFetch(uCls,uS+p-uD,0).r); if(k==0)discard;
  ivec3 c=ivec3(texelFetch(uDst,p,0).rgb*vec3(31.0,63.0,31.0)+0.5); k--;
  o=vec4(float(texelFetch(uLut,ivec2(c.r,k),0).r)/31.0,float(texelFetch(uLut,ivec2(32+c.g,k),0).r)/63.0,float(texelFetch(uLut,ivec2(96+c.b,k),0).r)/31.0,1.0);
}`;

/* 32 位元表面貼到畫布：貼圖裡 B 在紅色通道，要換回來；畫布上下顛倒 */
const SWAP_FS = `#version 300 es
precision highp float; uniform highp sampler2D uSrc; out vec4 o;
void main(){ o=vec4(texelFetch(uSrc,ivec2(int(gl_FragCoord.x),textureSize(uSrc,0).y-1-int(gl_FragCoord.y)),0).bgr,1.0); }`;
/* 換頁時套伽瑪表（256x1，每格紅綠藍）；uSwap＝1 代表貼圖裡紅藍對調（32 位元畫面） */
const GAMMA_FS = `#version 300 es
precision highp float; uniform highp sampler2D uSrc; uniform highp sampler2D uLut; uniform int uSwap; out vec4 o;
void main(){ vec3 c=texelFetch(uSrc,ivec2(int(gl_FragCoord.x),textureSize(uSrc,0).y-1-int(gl_FragCoord.y)),0).rgb; if(uSwap==1)c=c.bgr;
  ivec3 i=ivec3(c*255.0+0.5); o=vec4(texelFetch(uLut,ivec2(i.r,0),0).r,texelFetch(uLut,ivec2(i.g,0),0).g,texelFetch(uLut,ivec2(i.b,0),0).b,1.0); }`;

/* 熱迴圈各自獨立成小函式：引擎退回最佳化版本時只重編自己，不會拖累整個 draw() */
function decodeTexels(texel, out, kind, u16, u32, pitch, w, h) {
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const c = texel(kind, u16, u32, ((y * pitch) >>> 1) + x, ((y * pitch) >>> 2) + x);
    out[o] = c >>> 16; out[o + 1] = c >>> 8; out[o + 2] = c; out[o + 3] = c >>> 24;
  }
}
/* 頂點＋索引一次抄完（融合 copyVerts/copyIndex，免第二次呼叫與重讀 d 欄位） */
function copyDraw(vf, vu, o, d, idata, at, first) {
  const n = d.nv, vx = d.vx, vc = d.vc, vs = d.vs;
  for (let i = 0, v = 0; i < n; i++, o += 8, v += 6) {   // vx 每頂點 x y z u v iw
    vf[o] = vx[v]; vf[o + 1] = vx[v + 1]; vf[o + 2] = vx[v + 2]; vf[o + 3] = vx[v + 5]; vu[o + 4] = vc[i]; vu[o + 5] = vs[i]; vf[o + 6] = vx[v + 3]; vf[o + 7] = vx[v + 4];
  }
  const ti = d.ti, ni = d.nt * 3;
  for (let i = 0; i < ni; i++) idata[at + i] = ti[i] + first;
}

function createRenderer(opts) {
  const host = opts.host || require('./raster_host.js');
  const gl = opts.gl || (opts.canvas || (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(16, 16) : null))
    ?.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const mode = opts.mode || 'each';
  /* 對照實驗用（tools/raster-replay/exp_page.js），產品路徑不設：noDraw、noUpload、scissor1、trivial、readMode='px'|'none' */
  const exp = opts.exp || {};
  let lastColor = null;
  const syncPx = () => { submit(); invalidateGlState(); if (lastColor) { gl.bindFramebuffer(gl.FRAMEBUFFER, lastColor.fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, onePx); stats.pxSyncs = (stats.pxSyncs || 0) + 1; } };
  const skipRead = (s) => { if (!exp.readMode) return false; s.gpu = null; if (exp.readMode === 'px') syncPx(); return true; };
  const now = () => performance.now();
  const stats = { draws: 0, tris: 0, segs: 0, rejected: 0, texUploads: 0, texBytes: 0, colorUploads: 0, zUploads: 0, zClears: 0, colorClears: 0, presents: 0, copies: 0, submits: 0, colorReads: 0, zReads: 0, uploadRows: 0, readRows: 0,
    uploadMs: 0, drawMs: 0, readMs: 0, presentMs: 0, presentMaxMs: 0, submitMs: 0, submitMaxMs: 0, stateSkips: 0, texRows: 0, errors: 0, lastError: null, renderer: '' };
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  stats.renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('著色器編譯失敗：' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('著色器連結失敗：' + gl.getProgramInfoLog(p));
    const u = {};
    for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    return { p, u };
  }
  const fast = Object.assign({ spec: false, zpos: false, hwtex: false, flt: false }, opts.fast);
  if (fast.flt) fast.hwtex = true;
  stats.fast = fast; stats.programs = 0; stats.compileMs = 0; stats.zFallbacks = 0;
  const programs = new Map();
  /* st＝STATE_NAMES 順序的狀態值；不特化時狀態仍是 uniform */
  let trivialProg = null;
  let lastProg = null;
  function drawProgram(zpos, st) {
    if (exp.trivial) return trivialProg || (trivialProg = program('#version 300 es\nlayout(location=0) in vec3 aPos; uniform vec2 uSize; void main(){ gl_Position=vec4(aPos.xy/uSize*2.0-1.0,0.0,1.0); }',
      '#version 300 es\nprecision mediump float; out vec4 o; void main(){ o=vec4(0.5); }'));
    if (lastProg && lastProg.zpos === !!zpos) { if (!fast.spec) return lastProg.p;
      const ls = lastProg.st;
      if (st[0] === ls[0] && st[1] === ls[1] && st[2] === ls[2] && st[3] === ls[3] && st[4] === ls[4]
        && st[5] === ls[5] && st[6] === ls[6] && st[7] === ls[7] && st[8] === ls[8] && st[9] === ls[9]) return lastProg.p; }
    const key = (zpos ? 1 : 0) + (fast.spec ? ':' + st.join(',') : '');
    let p = programs.get(key);
    if (p) { lastProg = { zpos: !!zpos, st: st.slice(), p }; return p; }
    const t = now();
    const head = '#version 300 es\n' + (zpos ? '#define ZPOS\n' : '') + (fast.hwtex ? '#define HWTEX\n' : '') + (fast.flt ? '#define FLT\n' : '')
      + STATE_NAMES.map((n, i) => (fast.spec ? '#define ' + n + ' ' + (st[i] | 0) + '\n' : 'uniform highp int ' + n + ';\n')).join('');
    p = program(head + VS, head + FS); programs.set(key, p); stats.programs++; stats.compileMs += now() - t;
    lastProg = { zpos: !!zpos, st: st.slice(), p }; return p;
  }
  const samplers = [false, true].map((linear) => {   // 硬體取樣：只分濾波方式（環繞在著色器處理）
    const sm = gl.createSampler(), f = linear ? gl.LINEAR : gl.NEAREST;
    gl.samplerParameteri(sm, gl.TEXTURE_MIN_FILTER, f); gl.samplerParameteri(sm, gl.TEXTURE_MAG_FILTER, f);
    gl.samplerParameteri(sm, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.samplerParameteri(sm, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return sm;
  });
  const zUp = program(QUAD_VS, Z_UP_FS), zDown = program(QUAD_VS, Z_DOWN_FS);
  const emptyVao = gl.createVertexArray(), vao = gl.createVertexArray(), vbo = gl.createBuffer(), ibo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  for (const [loc, size, type, norm, off] of [[0, 4, gl.FLOAT, false, 0], [1, 4, gl.UNSIGNED_BYTE, true, 16], [2, 4, gl.UNSIGNED_BYTE, true, 20], [3, 2, gl.FLOAT, false, 24]]) {
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, 32, off);
  }
  gl.disable(gl.DITHER);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  /* 累積佇列：相鄰、狀態相同的繪圖併成一次送出（順序不變）。任何讀寫畫面／深度／貼圖內容的動作前都要先 submit() */
  let vdata = new ArrayBuffer(32 * 4096), vf = new Float32Array(vdata), vu = new Uint32Array(vdata), idata = new Uint32Array(8192), pv = 0, pi = 0;
  /* 多段累積：狀態/貼圖不同也不必逐批 submit，頂點/索引進同一緩衝，submit 時一次上傳、逐段設狀態畫。
   * 順序不變；任何讀寫畫面/深度/貼圖的動作前 submit() 全送出（既有呼叫點不變）。 */
  const segs = [];   /* seg 物件池試過是負收益（形狀多型＋逐欄賦值不如 literal），不要再試 */
  const MAX_PEND_VERTS = 32768;
  function reserve(nv, ni) {
    if ((pv + nv) * 32 > vdata.byteLength) { const old = new Uint8Array(vdata, 0, pv * 32); vdata = new ArrayBuffer((pv + nv) * 64); new Uint8Array(vdata).set(old); vf = new Float32Array(vdata); vu = new Uint32Array(vdata); }
    if (pi + ni > idata.length) { const old = idata; idata = new Uint32Array((pi + ni) * 2); idata.set(old.subarray(0, pi)); }
  }
  const BLENDS = [gl.ONE, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR];   // D3DBLEND 1..10
  const blendOf = (m, opaque) => (opaque && (m & 15) === 7 ? gl.ONE : opaque && (m & 15) === 8 ? gl.ZERO : BLENDS[m & 15]);   // 565 畫面沒有透明度：一律當 1
  /* GL 狀態快取：連續 submit 之間沒被其他動作改過的狀態不重設（每張約 500 批、每批一次 submit，
   * 重設 framebuffer／program／uniform／混合／深度等約 15 次 GL 呼叫是純浪費）。
   * 任何 submit 以外的 GL 動作都要呼叫 invalidateGlState()，下一次 submit 全設。 */
  let cs = null;
  /* blit 批次化（v868）：blit 不再逐顆 submit 沖掉待送 segment，改成有序 op 進同一佇列，
   * submit 時頂點/索引只上傳一次、依原順序執行三角形段與 blit；連續 blit 共用狀態快取，
   * 沒變的 framebuffer/viewport/scissor/綁定/uniform 不重設。任何讀寫畫面/貼圖的路徑
   * 本來就先 submit()，順序語意不變；blitCs 只在一次 submit 內有效，結束即清。 */
  let blitProg = null, blitCs = null;
  function invalidateGlState() { cs = null; blitCs = null; }
  function executeBlit(d) {
    if (!blitProg) blitProg = program(QUAD_VS, BLIT_FS);
    const c = blitCs; let skips = 0;
    if (!c) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo); gl.viewport(0, 0, d.bw, d.bh);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(d.dx, d.dy, d.dw, d.dh);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.colorMask(true, true, true, true);
      gl.useProgram(blitProg.p); gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); gl.bindTexture(gl.TEXTURE_2D, d.tex);
      gl.uniform1i(blitProg.u.uSrc, 0);
      gl.uniform4i(blitProg.u.uS, d.sx, d.sy, d.sw, d.sh); gl.uniform4i(blitProg.u.uD, d.dx, d.dy, d.dw, d.dh);
      gl.uniform1i(blitProg.u.uKey, d.key); gl.uniform1i(blitProg.u.u16, d.bpp === 16 ? 1 : 0);
      blitCs = { fbo: d.fbo, bw: d.bw, bh: d.bh, dx: d.dx, dy: d.dy, dw: d.dw, dh: d.dh, tex: d.tex,
        sx: d.sx, sy: d.sy, sw: d.sw, sh: d.sh, key: d.key, bpp: d.bpp, udx: d.dx, udy: d.dy, udw: d.dw, udh: d.dh };
    } else {
      if (c.fbo !== d.fbo) { gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo); c.fbo = d.fbo; } else skips++;
      if (c.bw !== d.bw || c.bh !== d.bh) { gl.viewport(0, 0, d.bw, d.bh); c.bw = d.bw; c.bh = d.bh; } else skips++;
      if (c.dx !== d.dx || c.dy !== d.dy || c.dw !== d.dw || c.dh !== d.dh) { gl.scissor(d.dx, d.dy, d.dw, d.dh); c.dx = d.dx; c.dy = d.dy; c.dw = d.dw; c.dh = d.dh; } else skips++;
      if (c.tex !== d.tex) { gl.bindTexture(gl.TEXTURE_2D, d.tex); c.tex = d.tex; } else skips++;
      if (c.sx !== d.sx || c.sy !== d.sy || c.sw !== d.sw || c.sh !== d.sh) { gl.uniform4i(blitProg.u.uS, d.sx, d.sy, d.sw, d.sh); c.sx = d.sx; c.sy = d.sy; c.sw = d.sw; c.sh = d.sh; } else skips++;
      if (c.udx !== d.dx || c.udy !== d.dy || c.udw !== d.dw || c.udh !== d.dh) { gl.uniform4i(blitProg.u.uD, d.dx, d.dy, d.dw, d.dh); c.udx = d.dx; c.udy = d.dy; c.udw = d.dw; c.udh = d.dh; } else skips++;
      if (c.key !== d.key) { gl.uniform1i(blitProg.u.uKey, d.key); c.key = d.key; } else skips++;
      if (c.bpp !== d.bpp) { gl.uniform1i(blitProg.u.u16, d.bpp === 16 ? 1 : 0); c.bpp = d.bpp; } else skips++;
      stats.blitStateSkips = (stats.blitStateSkips || 0) + skips;
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function submit() {
    if (!segs.length) { pv = pi = 0; return; }
    const _st0 = now();   // v881 submit segment timing (non-empty only)
    if (pi) {
      /* cs 非空＝上次 submit 後沒人改過 GL 狀態（改狀態的路徑都 invalidateGlState），VAO／緩衝綁定還在，不重綁 */
      if (!cs) { gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); }
      gl.bufferData(gl.ARRAY_BUFFER, vu, gl.STREAM_DRAW, 0, pv * 8);   // 要傳型別化陣列（ArrayBuffer 沒有 offset／length 形式）
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idata, gl.STREAM_DRAW, 0, pi);
    }
    let prevBlit = false, segCount = 0;
    for (let si = 0; si < segs.length; si++) {
      const d = segs[si];
      if (d.bl) { executeBlit(d); prevBlit = true; cs = null; continue; }
      if (prevBlit) {   // blit 改過 VAO/scissor，三角形段前還原並全設狀態（cs 已清）
        gl.disable(gl.SCISSOR_TEST); gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        blitCs = null; prevBlit = false;
      }
      segCount++; submitSeg(d);
    }
    stats.segs += segCount;
    if (prevBlit) { gl.disable(gl.SCISSOR_TEST); blitCs = null; cs = null; }
    segs.length = 0; pv = pi = 0; stats.submits++; { const _sms = now() - _st0; stats.submitMs += _sms; if (_sms > stats.submitMaxMs) stats.submitMaxMs = _sms; }
  }
  function submitSeg(d) {
    const u = d.prog.u, c = cs;
    /* 快路徑：與上一段 GL 狀態全同（同 fbo/尺寸/program/貼圖/sampler/blend/z，
     * 且 program 的 uniform 尺寸/貼圖尺寸/aref 已是這段的值）就直接畫，免逐項比對。
     * spec 模式狀態已編進 program；非 spec 還要 st 逐項相同才算全同。
     * exp 除錯路徑（scissor/timer/noDraw）不走快路徑。 */
    if (c && !exp.scissor1 && !exp.timerExt && !exp.noDraw
      && c.fbo === d.fbo && c.w === d.w && c.h === d.h && c.prog === d.prog
      && c.tex === d.tex && c.sampler === d.sampler && c.tw === d.tw && c.th === d.th && c.aref === d.aref
      && c.blendKey === d.blendKey && c.zKey === d.zKey
      && d.prog._szw === d.w && d.prog._szh === d.h
      && (!u.uDim || (d.prog._tw === d.tw && d.prog._th === d.th))
      && (!u.uARef || d.prog._aref === d.aref)
      && (fast.spec || (d.prog._st && d.st && d.prog._st[0] === d.st[0] && d.prog._st[1] === d.st[1]
        && d.prog._st[2] === d.st[2] && d.prog._st[3] === d.st[3] && d.prog._st[4] === d.st[4]
        && d.prog._st[5] === d.st[5] && d.prog._st[6] === d.st[6] && d.prog._st[7] === d.st[7]
        && d.prog._st[8] === d.st[8] && d.prog._st[9] === d.st[9]))) {
      gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, d.start * 4);
      stats.segFast = (stats.segFast || 0) + 1; stats.stateSkips += 10;
      return;
    }
    let skips = 0;
    if (!c || c.fbo !== d.fbo) gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo); else skips++;
    if (!c || c.w !== d.w || c.h !== d.h) gl.viewport(0, 0, d.w, d.h); else skips++;
    const sameProg = c && c.prog === d.prog;
    if (!sameProg) gl.useProgram(d.prog.p); else skips++;
    /* uniform 是每個 program 各自的狀態：切回舊 program 時它還記得上次的值，照 program 物件上記的值比對，
     * 不要因為剛切換就全重設（混合狀態交替時每段省 3 次 uniform 呼叫） */
    const pr = d.prog;
    if (pr._szw !== d.w || pr._szh !== d.h) { gl.uniform2f(u.uSize, d.w, d.h); pr._szw = d.w; pr._szh = d.h; } else skips++;
    if (u.uDim) { if (pr._tw !== d.tw || pr._th !== d.th) { gl.uniform2i(u.uDim, d.tw, d.th); pr._tw = d.tw; pr._th = d.th; } else skips++; }
    if (u.uARef) { if (pr._aref !== d.aref) { gl.uniform1i(u.uARef, d.aref); pr._aref = d.aref; } else skips++; }
    if (!fast.spec) for (let i = 0; i < STATE_NAMES.length; i++) if (u[STATE_NAMES[i]]) {
      if (!pr._st || pr._st[i] !== d.st[i]) { gl.uniform1i(u[STATE_NAMES[i]], d.st[i]); (pr._st || (pr._st = []))[i] = d.st[i]; } else skips++;
    }
    /* cs 非空時作用中的貼圖單位必是 0（submit 只用 0；用到 1／2 的路徑都 invalidate），只換綁定 */
    if (!c || c.tex !== d.tex) { if (!c) gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, d.tex); } else skips++;
    if (!c || c.sampler !== d.sampler) gl.bindSampler(0, d.sampler); else skips++;
    const blendKey = d.blendKey;
    if (!c || c.blendKey !== blendKey) {
      if (!d.blend) gl.disable(gl.BLEND);
      else { gl.enable(gl.BLEND); if (d.blend > 255) gl.blendFunc(blendOf(d.blend >> 4, d.opaque), blendOf(d.blend, d.opaque)); else if (d.blend === 1) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); else gl.blendFunc(gl.ONE, gl.ONE); }
    } else skips++;
    const zKey = d.zKey;
    if (!c || c.zKey !== zKey) {
      if (d.z) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(d.zfn === 4 ? gl.LEQUAL : d.zfn === 2 ? gl.LESS : gl.ALWAYS); gl.depthMask(!!d.zwr); }
      else { gl.disable(gl.DEPTH_TEST); gl.depthMask(true); }
    } else skips++;
    if (exp.scissor1) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 1, 1); }
    let tq = null;   // exp.timerExt＝EXT_disjoint_timer_query_webgl2：只計這次繪圖本身
    if (exp.timerExt) { tq = gl.createQuery(); gl.beginQuery(exp.timerExt.TIME_ELAPSED_EXT, tq); }
    if (!exp.noDraw) gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, d.start * 4);
    if (tq) { gl.endQuery(exp.timerExt.TIME_ELAPSED_EXT); (stats.queries || (stats.queries = [])).push(tq); }
    if (exp.scissor1) { gl.disable(gl.SCISSOR_TEST); cs = null; }
    else { const o = cs || (cs = {}); o.fbo = d.fbo; o.w = d.w; o.h = d.h; o.prog = d.prog; o.tw = d.tw; o.th = d.th; o.aref = d.aref; o.tex = d.tex; o.sampler = d.sampler; o.blendKey = blendKey; o.zKey = zKey; }
    stats.stateSkips += skips;
  }

  function makeTex(internal, w, h) {
    invalidateGlState();
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }
  const colors = new Map(), depths = new Map(), textures = new Map(), fbos = new Map();
  let colorsGen = 0; const texCand = new Map(); const texByAddr = new Map();   /* 位址→貼圖快取項，免每批組字串鍵 */   /* 貼圖與畫面重疊的候選清單快取，畫面集合變了（colorsGen）就失效 */
  let lastTarget = null;
  /* draw 目標 bundle 快取：同 fb/尺寸/深度連續繪圖（常態）一次比對命中，免 colorSurface＋
   * depthSurface＋target＋兩次 upload 檢查的函式呼叫。只在 lazy 且表面不 fresh/stale 時用
   * （upload 本來就會直接 return）；表面被 drop（evict/discard/loadState）時失效。 */
  let lastDraw = null;
  const texFormat = fast.hwtex ? gl.RGBA8 : gl.RGBA8UI;
  const dummy = makeTex(texFormat, 1, 1);   // 沒貼圖時也要綁一張型別相符的貼圖（取樣器型別要相符，也避免綁到畫面本身）

  /* 影子：客體記憶體與顯示卡上次一致時的內容。回傳客體改過的列範圍 */
  function diffRows(s, mem) {
    const rowW = s.rowBytes >>> 2, cur = new Uint32Array(mem.buffer, mem.byteOffset + s.addr, rowW * s.h), old = s.shadow32;
    const n = cur.length;
    let a = 0; while (a < n && cur[a] === old[a]) a++;
    if (a === n) return null;
    let b = n - 1; while (cur[b] === old[b]) b--;
    return [(a / rowW) | 0, ((b / rowW) | 0) + 1];
  }
  function newSurface(kind, addr, w, h, rowBytes) {
    const s = { kind, addr, w, h, rowBytes, size: rowBytes * h, shadow: new Uint8Array(rowBytes * h), gpu: null, fresh: true };
    s.shadow32 = new Uint32Array(s.shadow.buffer, 0, s.size >>> 2);
    return s;
  }
  const union = (r, x0, y0, x1, y1) => r ? [Math.min(r[0], x0), Math.min(r[1], y0), Math.max(r[2], x1), Math.max(r[3], y1)] : [x0, y0, x1, y1];
  /* 已包含就不配新陣列：每批 draw/blit 都 union 一次，範圍多半早已涵蓋整張畫面 */
  const unionInto = (s, x0, y0, x1, y1) => { const r = s.gpu;
    if (!r) s.gpu = [x0, y0, x1, y1];
    else if (x0 < r[0] || y0 < r[1] || x1 > r[2] || y1 > r[3]) s.gpu = union(r, x0, y0, x1, y1); };
  /* 客體記憶體 view 快取：每批 new Uint8Array(buffer, base) 是純配置，buffer/base 沒變就重用 */
  let memBuf = null, memBase = -1, memView = null;
  const memOf = (buffer, base) => { if (buffer !== memBuf || base !== memBase) { memBuf = buffer; memBase = base; memView = new Uint8Array(buffer, base); } return memView; };

  function uploadColor(s, mem) {
    if (exp.noUpload) return;
    if (mode === 'lazy' && !s.fresh && !s.stale) return;
    s.stale = false;
    const rows = s.fresh ? [0, s.h] : diffRows(s, mem);
    if (!rows) return;
    submit();
    if (s.gpu) { readColor(s, mem.buffer, mem.byteOffset, rows); }   // 兩邊都寫過：先讀回顯示卡沒被蓋掉的部分
    const [y0, y1] = s.fresh ? rows : (diffRows(s, mem) || rows);
    s.fresh = false;
    s.shadow.set(mem.subarray(s.addr + y0 * s.rowBytes, s.addr + y1 * s.rowBytes), y0 * s.rowBytes);
    invalidateGlState(); gl.bindTexture(gl.TEXTURE_2D, s.tex);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, s.rowBytes / (s.bpp >>> 3));
    if (s.bpp === 16) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, s.w, y1 - y0, gl.RGB, gl.UNSIGNED_SHORT_5_6_5, new Uint16Array(s.shadow.buffer, y0 * s.rowBytes));
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, s.w, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, s.shadow, y0 * s.rowBytes);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    stats.colorUploads++; stats.uploadRows += y1 - y0;
  }
  function uploadDepth(s, mem) {
    if (exp.noUpload) return;
    if (mode === 'lazy' && !s.fresh && !s.stale) return;
    s.stale = false;
    const rows = s.fresh ? [0, s.h] : diffRows(s, mem);
    if (!rows) return;
    submit();
    if (s.gpu) readDepth(s, mem.buffer, mem.byteOffset, rows);
    const [y0, y1] = s.fresh ? rows : (diffRows(s, mem) || rows);
    s.fresh = false;
    s.shadow.set(mem.subarray(s.addr + y0 * s.rowBytes, s.addr + y1 * s.rowBytes), y0 * s.rowBytes);
    invalidateGlState();
    const f = new Float32Array(s.shadow.buffer, y0 * s.rowBytes, (y1 - y0) * s.w);
    let same = true; const v = f[0]; for (let i = 1; i < f.length; i++) if (f[i] !== v) { same = false; break; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, s.w, y1 - y0); gl.depthMask(true);
    if (same && v >= 0 && v <= 1) { gl.clearDepth(v); gl.clear(gl.DEPTH_BUFFER_BIT); stats.zClears++; }
    else {   // 一般內容：經 R32F 貼圖用全螢幕三角形寫進深度
      gl.bindTexture(gl.TEXTURE_2D, s.stage);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, s.w, y1 - y0, gl.RED, gl.FLOAT, f);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); gl.disable(gl.BLEND);
      gl.viewport(0, 0, s.w, s.h); gl.useProgram(zUp.p); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
      stats.zUploads++; stats.uploadRows += y1 - y0;
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /* 讀回：把顯示卡畫過的範圍寫回客體記憶體與影子；skip＝客體已改寫、不可蓋掉的列 */
  let scratch = new Uint8Array(1 << 16);
  const room = (n) => { if (scratch.length < n) scratch = new Uint8Array(n * 2); return scratch; };
  /* 量測用（opts.splitWait）：先讀 1 個像素逼顯示卡畫完，把「等待」和「搬資料」分開記 */
  const onePx = new Uint8Array(4);
  function waitGpu(fbo) {
    if (!opts.splitWait) return;
    const t = now(); invalidateGlState(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, onePx); stats.waitMs = (stats.waitMs || 0) + now() - t;
  }
  function readColor(s, buffer, base, skip) {
    submit();
    const d = s.gpu; if (!d || skipRead(s)) return; s.gpu = null;
    if (gl.isContextLost()) return;
    invalidateGlState(); waitGpu(s.fbo);
    const t0 = now();
    const x0 = d[0], y0 = d[1], w = d[2] - d[0], h = d[3] - d[1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    if (s.direct === undefined) {   // 565 能直接讀回就不必在 JS 逐像素轉換
      s.direct = s.bpp === 16 && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RGB && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.UNSIGNED_SHORT_5_6_5;
      stats.direct565 = s.direct;
    }
    if (s.direct && !skip) {
      const rows16 = s.rowBytes >>> 1, buf = new Uint16Array(room(w * h * 2).buffer, 0, w * h), m = new Uint8Array(buffer, base);
      gl.readPixels(x0, y0, w, h, gl.RGB, gl.UNSIGNED_SHORT_5_6_5, buf);
      const sh16 = new Uint16Array(s.shadow.buffer);
      for (let j = 0; j < h; j++) {
        const so = (y0 + j) * rows16 + x0;
        sh16.set(buf.subarray(j * w, (j + 1) * w), so);
        m.set(s.shadow.subarray(so * 2, (so + w) * 2), s.addr + so * 2);
      }
      stats.colorReads++; stats.readRows += h; stats.readMs += now() - t0;
      return;
    }
    const px = room(w * h * 4);
    gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const bytes = s.bpp >>> 3, out16 = new Uint16Array(s.shadow.buffer), mem = new Uint8Array(buffer, base);
    for (let j = 0; j < h; j++) {
      const y = y0 + j;
      if (skip && y >= skip[0] && y < skip[1]) {   // 這列客體也寫過：只收顯示卡畫過、客體沒動的像素
        const cur = new Uint8Array(buffer, base + s.addr + y * s.rowBytes, s.rowBytes);
        for (let i = 0; i < w; i++) {
          const o = (x0 + i) * bytes, so = y * s.rowBytes + o;
          let guestSame = true; for (let k = 0; k < bytes; k++) if (cur[o + k] !== s.shadow[so + k]) { guestSame = false; break; }
          if (guestSame) putPixel(s, out16, so, px, (j * w + i) * 4, cur, o);
        }
        continue;
      }
      let so = y * s.rowBytes + x0 * bytes;
      if (s.bpp === 16) { let o = so >>> 1; for (let i = 0, p = j * w * 4; i < w; i++, p += 4) out16[o++] = ((px[p] >> 3) << 11) | ((px[p + 1] >> 2) << 5) | (px[p + 2] >> 3); }
      else s.shadow.set(px.subarray(j * w * 4, (j + 1) * w * 4), so);
      mem.set(s.shadow.subarray(so, so + w * bytes), s.addr + so);
    }
    stats.colorReads++; stats.readRows += h; stats.readMs += now() - t0;
  }
  function putPixel(s, out16, so, px, p, cur, o) {
    if (s.bpp === 16) { out16[so >>> 1] = ((px[p] >> 3) << 11) | ((px[p + 1] >> 2) << 5) | (px[p + 2] >> 3); cur[o] = s.shadow[so]; cur[o + 1] = s.shadow[so + 1]; }
    else for (let k = 0; k < 4; k++) { s.shadow[so + k] = px[p + k]; cur[o + k] = px[p + k]; }
  }
  function readDepth(s, buffer, base, skip) {
    submit();
    const d = s.gpu; if (!d || skipRead(s)) return; s.gpu = null;
    if (gl.isContextLost()) return;
    invalidateGlState(); gl.bindSampler(0, null);   // submit 不再卸下取樣器，深度貼圖不能帶線性取樣器讀
    const t0 = now();
    const x0 = d[0], y0 = d[1], w = d[2] - d[0], h = d[3] - d[1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.packFbo);
    gl.viewport(0, 0, s.w, s.h); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(x0, y0, w, h);
    gl.useProgram(zDown.p); gl.bindVertexArray(emptyVao); gl.bindTexture(gl.TEXTURE_2D, s.tex); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    const px = room(w * h * 4);
    gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const mem = new Uint8Array(buffer, base);
    for (let j = 0; j < h; j++) {
      const y = y0 + j, so = y * s.rowBytes + x0 * 4;
      if (skip && y >= skip[0] && y < skip[1]) continue;   // 客體重寫的深度列以客體為準
      s.shadow.set(px.subarray(j * w * 4, (j + 1) * w * 4), so);
      mem.set(s.shadow.subarray(so, so + w * 4), s.addr + so);
    }
    stats.zReads++; stats.readRows += h; stats.readMs += now() - t0;
  }

  /** 客體要讀寫緩衝前呼叫。len>0＝只同步和 [addr,addr+len) 重疊的表面 */
  function flush(buffer, base, what, addr, len) {
    submit();
    const hit = (s) => !len || overlaps(s, addr, len);
    for (const map of [colors, depths]) for (const s of map.values()) if (hit(s)) s.stale = true;   // 敲門之後客體可能寫緩衝
    /* len 是客體現在這塊緩衝的大小：切解析度後舊表面可能比它大，讀回只能寫進這段範圍，
     * 範圍外可能已改給別的用途（例如 Fog 的記憶體池），寫出去就弄壞別人。 */
    for (const s of colors.values()) if (s.gpu && hit(s)) { if (len) clipGpu(s, addr, len); readColor(s, buffer, base); }
    if (what !== 'color') for (const s of depths.values()) if (s.gpu && hit(s)) { if (len) clipGpu(s, addr, len); readDepth(s, buffer, base); }
  }
  const fits = (buffer, base, addr, len) => addr >= 0 && len >= 0 && base + addr + len <= buffer.byteLength;
  /* 把待讀回的矩形裁到 [addr,addr+len) 內的整列；裁完是空的就整段丟棄（不寫任何位元組） */
  function clipGpu(s, addr, len) {
    if (!s.gpu) return;
    const bytes = s.kind === 'c' ? s.bpp >>> 3 : 4, row = s.rowBytes;
    let [x0, y0, x1, y1] = s.gpu;
    if (s.addr + y0 * row + x0 * bytes < addr) y0 = Math.max(y0, Math.ceil((addr - s.addr - x0 * bytes) / row));
    while (y1 > y0 && s.addr + (y1 - 1) * row + x1 * bytes > addr + len) y1--;
    s.gpu = y1 > y0 && x1 > x0 ? [x0, y0, x1, y1] : null;
  }
  /** 這段畫面在顯示卡上有還沒讀回的內容 */
  function ahead(addr, len) { submit(); for (const s of colors.values()) if (s.gpu && overlaps(s, addr, len)) return true; return false; }
  const overlaps = (s, addr, len) => s.addr < addr + len && addr < s.addr + s.size;
  /* 同一段記憶體換了尺寸或格式：先讀回舊的再丟掉。讀回裁到新範圍內：
   * 舊表面比新緩衝大時，超出新範圍的那段可能已釋放或改作他用，不可寫。 */
  function evict(addr, len, keep, buffer, base) {
    for (const map of [colors, depths]) for (const [k, s] of map) {
      if (s === keep || !overlaps(s, addr, len)) continue;
      submit();
      if (s.gpu) { clipGpu(s, addr, len); (s.kind === 'c' ? readColor : readDepth)(s, buffer, base); }
      drop(map, k, s);     }
  }
  function drop(map, k, s) {
    invalidateGlState(); if (map === colors) colorsGen++;
    if (lastTarget && (lastTarget.c === s || lastTarget.z === s)) lastTarget = null;
    gl.deleteTexture(s.tex); if (s.stage) gl.deleteTexture(s.stage);
    for (const f of [s.fbo, s.packFbo]) if (f) gl.deleteFramebuffer(f);
    if (s.packTex) gl.deleteRenderbuffer(s.packTex);
    map.delete(k); if (lastColor === s) lastColor = null;
    if (lastColorSurf === s) lastColorSurf = null; if (lastDepthSurf === s) lastDepthSurf = null;
    if (lastBlitPair && (lastBlitPair.a === s || lastBlitPair.b === s)) lastBlitPair = null;
    if (lastDraw && (lastDraw.c === s || lastDraw.z === s)) lastDraw = null;
    for (const [fk, f] of fbos) if (f.c === s || f.z === s) { gl.deleteFramebuffer(f.fbo); fbos.delete(fk); }
  }
  /* 客體要釋放或搬走這段記憶體：丟掉顯示卡上的副本，不讀回（寫回已釋放的記憶體會弄壞別人） */
  function discard(addr, len) {
    submit();
    for (const map of [colors, depths]) for (const [k, s] of map) if (overlaps(s, addr, len)) drop(map, k, s);
  }
  /* exact＝呼叫端給的是表面真正的高度（清除／搬移／呈現）：快取高度不同就是切解析度前的舊表面，
   * 不可冒充，否則讀回與上傳會碰到新緩衝之外的記憶體。繪圖給的可能是外框高度，才允許較大的快取。 */
  let lastColorSurf = null, lastDepthSurf = null;
  /* blit 來源/目的表面對快取：交替呼叫 colorSurface 讓 lastColorSurf 每顆都落空、組 3 次字串鍵查 Map；
   * 同一對表面連續 blit（2D UI 常態）直接命中。表面被 drop（evict/discard/loadState）時失效。 */
  let lastBlitPair = null;
  function colorSurface(buffer, base, addr, w, h, pitch, bpp, exact) {
    if (lastColorSurf && lastColorSurf.addr === addr && lastColorSurf.w === w && lastColorSurf.rowBytes === pitch && lastColorSurf.bpp === bpp
      && (exact ? lastColorSurf.h === h : lastColorSurf.h >= h)) return lastColorSurf;
    const key = addr + '/' + w + '/' + pitch + '/' + bpp;
    let s = colors.get(key);
    if (s && (exact ? s.h === h : s.h >= h)) { lastColorSurf = s; return s; }
    evict(addr, pitch * h, null, buffer, base);
    s = newSurface('c', addr, w, h, pitch); s.bpp = bpp;
    s.tex = makeTex(bpp === 16 ? gl.RGB565 : gl.RGBA8, w, h);
    s.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('畫面緩衝不完整');
    colors.set(key, s); colorsGen++; lastColorSurf = s; return s;
  }
  function depthSurface(buffer, base, addr, w, h, exact) {
    if (lastDepthSurf && lastDepthSurf.addr === addr && lastDepthSurf.w === w && (exact ? lastDepthSurf.h === h : lastDepthSurf.h >= h)) return lastDepthSurf;
    const key = addr + '/' + w;
    let s = depths.get(key);
    if (s && (exact ? s.h === h : s.h >= h)) { lastDepthSurf = s; return s; }
    evict(addr, w * 4 * h, null, buffer, base);
    s = newSurface('z', addr, w, h, w * 4);
    s.tex = makeTex(gl.DEPTH_COMPONENT32F, w, h); s.stage = makeTex(gl.R32F, w, h);
    s.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, s.tex, 0);
    gl.drawBuffers([gl.NONE]);
    s.packFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, s.packFbo);
    s.packTex = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, s.packTex); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, s.packTex);
    depths.set(key, s); lastDepthSurf = s; return s;
  }
  function target(c, z) {
    if (!z) return c.fbo;
    if (lastTarget && lastTarget.c === c && lastTarget.z === z) return lastTarget.fbo;
    const key = c.addr + '/' + c.w + '/' + c.h + '/' + c.rowBytes + ':' + z.addr + '/' + z.w + '/' + z.h;
    let f = fbos.get(key);
    if (f && f.c === c && f.z === z) { lastTarget = f; return f.fbo; }
    f = { c, z, fbo: gl.createFramebuffer() };
    invalidateGlState(); gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c.tex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, z.tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('畫面＋深度緩衝不完整');
    fbos.set(key, f); lastTarget = f; return f.fbo;
  }

  /* 貼圖快取：位址＋格式當鍵，內容（含每列填充）改變才重新解碼上傳。
   * 只改一部分列時（動態貼圖常見）只解碼＋上傳改過的列範圍：先全比對，改了再二分找首末改列
   * （wasm 比對掃的是位元組，二分多掃幾倍仍遠比整張解碼＋上傳便宜）。 */
  function texDiffRows(t, cur, ga, pitch, h, sc) {
    if (t.at && sc) {
      const sameRows = (a, b) => sc.same(ga + a * pitch, t.at + a * pitch, (b - a) * pitch);
      let lo = 0, hi = h;   // 首個改列：[0,lo) 相同、[hi,h) 含改列
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sameRows(lo, mid + 1)) lo = mid + 1; else hi = mid; }
      const y0 = lo; lo = y0; hi = h;   // 末個改列之後：[lo,hi) 含改列、[hi,h) 相同
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sameRows(mid, h)) hi = mid; else lo = mid + 1; }
      return [y0, lo];
    }
    const rowW = pitch >>> 2, old = t.shadow; let y0 = -1, y1 = 0;
    for (let y = 0; y < h; y++) {
      const o = y * rowW; let diff = false;
      for (let i = 0; i < rowW; i++) if (cur[o + i] !== old[o + i]) { diff = true; break; }
      if (diff) { if (y0 < 0) y0 = y; y1 = y + 1; }
    }
    return y0 < 0 ? null : [y0, y1];
  }
  let lastTex = null;
  /* ver＝客體轉接層的貼圖內容序號（全域遞增，表面被寫過就換新號；undefined＝舊轉接層沒給，照舊整張比對）。
   * 序號相同＝內容沒變，跳過整張 memcmp（500 批／幀時這是宿主最大的單項成本）。 */
  function texture(mem, buffer, base, addr, pitch, kind, w, h, ver) {
    const len = pitch * h;
    let t, key;
    /* byAddr 先查：尺寸相符時重疊畫面候選清單就掛在貼圖項上（candGen/candList），
     * texver 命中整條路只剩這一次 Map get（舊路徑 texCand＋texByAddr＋textures 三次）。
     * byAddr 指向的項被 LRU 擠掉時 texByAddr 同步刪除、loadState 兩表一起清，
     * 所以命中不必再回 textures 驗證還在不在。 */
    const byAddr = texByAddr.get(addr);
    if (byAddr && byAddr.pitch === pitch && byAddr.kind === kind && byAddr.w === w && byAddr.h === h) {
      if (byAddr.candGen !== colorsGen) { const list = []; for (const s of colors.values()) if (overlaps(s, addr, len)) list.push(s);
        byAddr.candGen = colorsGen; byAddr.candList = list; }
      for (const s of byAddr.candList) if (s.gpu) { clipGpu(s, addr, len); readColor(s, buffer, base); }   // 拿畫過的畫面當貼圖
      if (ver !== undefined && byAddr.ver === ver) {   // 序號命中：不組鍵、不動 LRU（64 次命中才刷新一次，熱貼圖不會被擠掉）
        if (((byAddr.hits = (byAddr.hits || 0) + 1) & 63) === 0) { textures.delete(byAddr.key); textures.set(byAddr.key, byAddr); }
        stats.texHitFast = (stats.texHitFast || 0) + 1;
        return byAddr.tex;
      }
      t = byAddr; key = byAddr.key;
    } else {
      let cand = texCand.get(addr);
      if (!cand || cand.gen !== colorsGen || cand.len !== len) { const list = []; for (const s of colors.values()) if (overlaps(s, addr, len)) list.push(s);
        if (texCand.size > 4096) texCand.clear(); cand = { gen: colorsGen, len, list }; texCand.set(addr, cand); }
      for (const s of cand.list) if (s.gpu) { clipGpu(s, addr, len); readColor(s, buffer, base); }
    }
    if (t) { /* byAddr 命中但序號不同：走下面比對/上傳 */ }
    else if (lastTex && lastTex.addr === addr && lastTex.pitch === pitch && lastTex.kind === kind && lastTex.w === w && lastTex.h === h && textures.get(lastTex.key) === lastTex.t) { t = lastTex.t; key = lastTex.key; }
    else { key = addr + '/' + pitch + '/' + kind + '/' + w + '/' + h; t = textures.get(key); }
    if (t) { textures.delete(key); textures.set(key, t);
      if (!lastTex) lastTex = {}; lastTex.addr = addr; lastTex.pitch = pitch; lastTex.kind = kind; lastTex.w = w; lastTex.h = h; lastTex.key = key; lastTex.t = t; }   // LRU 刷新
    if (t && ver !== undefined && t.ver === ver) return t.tex;
    const cur = new Uint32Array(mem.buffer, mem.byteOffset + addr, len >>> 2);
    const sc = host.scan && host.scan() || null, ga = cur.byteOffset, bytes = cur.length * 4;   // 比對與副本優先放 wasm（mem_scan.js）
    let rows = null;
    if (t) {
      if (t.at ? sc !== null && sc.same(ga, t.at, bytes) : jsSame(cur, t.shadow)) { t.ver = ver; return t.tex; }
      rows = texDiffRows(t, cur, ga, pitch, h, sc) || [0, h];
    } else {
      if (textures.size >= 2048) { const [k, v] = textures.entries().next().value; invalidateGlState(); gl.deleteTexture(v.tex); textures.delete(k); if (texByAddr.get(v.addr) === v) texByAddr.delete(v.addr); if (v.at) v.sc.free(v.at, v.bytes); }
      const at = sc && sc.memory.buffer === mem.buffer ? sc.alloc(bytes) : 0;
      t = { tex: makeTex(texFormat, w, h), sc, at, bytes, shadow: at ? null : new Uint32Array(cur.length), addr, pitch, kind, w, h, key }; textures.set(key, t); texByAddr.set(addr, t);
      rows = [0, h];
    }
    /* 待送出的繪圖若取樣這張貼圖，必須先送出才可覆寫；取樣別張的不必（順序由下一次 submit 維持），
     * 省一次 submit 的狀態設定。 */
    if (segs.some((sg) => sg.tex === t.tex)) submit();
    const [y0, y1] = rows;
    if (t.at) t.sc.copy(t.at + y0 * pitch, ga + y0 * pitch, (y1 - y0) * pitch);
    else t.shadow.set(cur.subarray(y0 * (pitch >>> 2), y1 * (pitch >>> 2)), y0 * (pitch >>> 2));
    const out = new Uint8Array(w * (y1 - y0) * 4);
    const v = t.at ? t.sc.view(t.at + y0 * pitch, (y1 - y0) * pitch) : new Uint8Array(t.shadow.buffer, y0 * pitch, (y1 - y0) * pitch);
    decodeTexels(host.texel, out, kind, new Uint16Array(v.buffer, v.byteOffset, v.length >>> 1), new Uint32Array(v.buffer, v.byteOffset, v.length >>> 2), pitch, w, y1 - y0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, w, y1 - y0, fast.hwtex ? gl.RGBA : gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, out);
    if (cs) gl.bindTexture(gl.TEXTURE_2D, cs.tex); else invalidateGlState();   // 還原綁定，狀態快取繼續有效
    stats.texUploads++; stats.texBytes += out.length; stats.texRows += y1 - y0; t.ver = ver; if (t.addr === addr) texByAddr.set(addr, t);
    return t.tex;
  }

  const stScratch = new Array(10);
  /* draw program 輸入快取：狀態欄位全同就重用上次 program，免填 stScratch＋drawProgram 比對。
   * stScratch 內容在輸入相同時本來就正確（非 spec seg.st slice 照樣可用）。 */
  let lastProgKey = null, lastProgCache = null;
  /* 參數 view 快取＋計時取樣：每批 new Int32Array 與兩次 performance.now() 是純配置/呼叫，
   * 500 批/幀時看得見。計時 64 批取 1 批放大 64 倍，stats.uploadMs/drawMs 維持近似總量。 */
  let pBuf = null, pBase = -1, pPtr = -1, pSingle = null, pView = null, drawSeq = 0;
  /** buffer/base＝客體記憶體；d＝raster_host.collect() 的結果；paramPtr 同軟體路徑。畫好回 true，不支援回 null（未改任何像素）。 */
  function draw(buffer, base, paramPtr, d, single) {
    if (gl.isContextLost()) return null;
    if (buffer !== pBuf || base !== pBase || paramPtr !== pPtr || !!single !== pSingle) {
      pBuf = buffer; pBase = base; pPtr = paramPtr; pSingle = !!single;
      pView = new Int32Array(buffer, base + paramPtr, single ? 46 : 77);
    }
    const p = pView;
    const fb = p[0] >>> 0, pitch = p[1], bpp = p[2], zp = p[3] >>> 0, zfn = p[4], zwr = p[5], kind = p[8], tw = p[9], th = p[10], sw = p[42];
    if (!d.nt) return true;
    let x0, y0, x1, y1;
    if (d.bbox) { x0 = d.bbox[0]; y0 = d.bbox[1]; x1 = d.bbox[2]; y1 = d.bbox[3]; }
    else { x0 = sw; y0 = 1 << 30; x1 = 0; y1 = 0;
      for (let t = 0; t < d.nt * 4; t += 4) { if (d.tb[t] < x0) x0 = d.tb[t]; if (d.tb[t + 1] > x1) x1 = d.tb[t + 1]; if (d.tb[t + 2] < y0) y0 = d.tb[t + 2]; if (d.tb[t + 3] > y1) y1 = d.tb[t + 3]; } }
    if (x0 >= x1 || y0 >= y1) return true;
    const h = single ? y1 : p[57];
    if ((bpp !== 16 && bpp !== 32) || pitch <= 0 || (pitch & 3) || pitch < sw * (bpp >>> 3) || sw <= 0 || sw > maxTex || h <= 0 || h > maxTex
      || !fits(buffer, base, fb, pitch * h) || (zp && !fits(buffer, base, zp, sw * 4 * h))
      || (kind && (tw <= 0 || th <= 0 || tw > maxTex || th > maxTex || (p[7] & 3) || p[7] < tw * (kind === 4 ? 4 : 2) || !fits(buffer, base, p[6] >>> 0, p[7] * th)))) { stats.rejected++; return null; }
    const mem = memOf(buffer, base);
    const timed = (drawSeq++ & 63) === 0;
    let t0 = timed ? now() : 0;
    let c, z, fbo;
    const ld = lastDraw;
    if (ld && mode === 'lazy' && ld.fb === fb && ld.pitch === pitch && ld.bpp === bpp && ld.sw === sw && ld.h === h && ld.zp === zp
      && !ld.c.fresh && !ld.c.stale && (!ld.z || (!ld.z.fresh && !ld.z.stale))) {
      c = ld.c; z = ld.z; fbo = ld.fbo; stats.drawBundleHits = (stats.drawBundleHits || 0) + 1;
    } else {
      c = colorSurface(buffer, base, fb, sw, h, pitch, bpp);
      z = zp ? depthSurface(buffer, base, zp, sw, c.h) : null;
      if (z && z.h < c.h) { stats.rejected++; return null; }
      uploadColor(c, mem); if (z) uploadDepth(z, mem);
      fbo = target(c, z);
      lastDraw = { fb, pitch, bpp, sw, h, zp, c, z, fbo };
    }
    lastColor = c;
    const tex = kind && !exp.noUpload ? texture(mem, buffer, base, p[6] >>> 0, p[7], kind, tw, th, !single && p[73] === 0x56524554 ? p[72] >>> 0 : undefined) : null;   // 72＝貼圖序號、73＝'VERV' 魔數（客體轉接層填）
    if (timed) { stats.uploadMs += (now() - t0) * 64; t0 = now(); }

    /* 有頂點 z 超出 0..1 就不能讓硬體依位置裁剪；collect 已在 prepare 順手算好（d.zIn），
     * 舊呼叫端沒給才在這裡掃。 */
    let zIn = d.zIn !== undefined ? d.zIn : true;
    if (d.zIn === undefined && z && fast.zpos) for (let i = 0; i < d.nv; i++) { const vz = d.vx[i * 6 + 2]; if (!(vz >= 0 && vz <= 1)) { zIn = false; break; } }
    const zpos = fast.zpos && (!z || zIn);
    if (fast.zpos && !zpos) stats.zFallbacks++;
    // 特化時把沒作用的狀態歸零，減少變體數
    const textured = p[14] !== 0 && kind !== 0, hw = fast.hwtex;
    const st = stScratch;
    let prog;
    const pk = lastProgKey;
    if (pk && pk.zpos === zpos && pk.kind === kind && pk.bpp === bpp
      && pk.p11 === p[11] && pk.p12 === p[12] && pk.p13 === p[13] && pk.p14 === p[14]
      && pk.p15 === p[15] && pk.p16 === p[16] && pk.p17 === p[17] && pk.p19 === p[19]) {
      prog = lastProgCache; stats.progCacheHits = (stats.progCacheHits || 0) + 1;
    } else {
      st[0] = textured ? 1 : 0; st[1] = textured ? p[11] : 0; st[2] = textured ? p[12] : 0; st[3] = textured && !hw ? p[13] : 0;
      st[4] = p[14]; st[5] = p[14] ? p[15] : 0; st[6] = p[16] > 255 ? 4 : p[16]; st[7] = p[17] ? 1 : 0; st[8] = p[17] ? p[19] : 0; st[9] = bpp;
      if (!fast.spec) { st[0] = kind; st[1] = p[11]; st[2] = p[12]; st[3] = p[13]; st[5] = p[15]; st[7] = p[17]; st[8] = p[19]; }
      prog = drawProgram(zpos, st);
      lastProgKey = { zpos, kind, bpp, p11: p[11], p12: p[12], p13: p[13], p14: p[14], p15: p[15], p16: p[16], p17: p[17], p19: p[19] };
      lastProgCache = prog;
    }
    /* seg 合併比對 inline（免 wantScratch 逐欄寫入＋same() 呼叫）；欄位語意同舊 same() */
    const segTw = tex ? (tw || 1) : 1, segTh = tex ? (th || 1) : 1, segAref = p[17] ? p[18] : 0;
    const segTex = tex || dummy, segSampler = hw && tex ? samplers[p[13] ? 1 : 0] : null;
    if (segs.length && (pv + d.nv > MAX_PEND_VERTS || segs.length >= 1024)) submit();
    let seg = segs[segs.length - 1];
    if (!seg || seg.bl || opts.noMerge
      || seg.fbo !== fbo || seg.prog !== prog || seg.tex !== segTex || seg.sampler !== segSampler
      || seg.blend !== p[16] || seg.aref !== segAref || seg.tw !== segTw || seg.th !== segTh
      || !seg.z !== !z || (seg.z && (seg.zfn !== zfn || seg.zwr !== zwr))
      || (!fast.spec && (seg.st[0] !== st[0] || seg.st[1] !== st[1] || seg.st[2] !== st[2] || seg.st[3] !== st[3]
        || seg.st[4] !== st[4] || seg.st[5] !== st[5] || seg.st[6] !== st[6] || seg.st[7] !== st[7]
        || seg.st[8] !== st[8] || seg.st[9] !== st[9]))) {
      /* spec 特化時 st 已編進著色器，合併比對/submitSeg 都不讀 seg.st，免每 seg slice 一份 */
      seg = { fbo, prog, st: fast.spec ? null : st.slice(), w: c.w, h: c.h, tw: segTw, th: segTh, aref: segAref, tex: segTex, sampler: segSampler,
        blend: p[16], opaque: bpp === 16, z, zfn, zwr, start: pi, count: 0,
        blendKey: p[16] ? p[16] * 2 + (bpp === 16 ? 1 : 0) : 0, zKey: z ? zfn * 2 + (zwr ? 1 : 0) : 0 };
      segs.push(seg);
    }
    if ((pv + d.nv) * 32 > vdata.byteLength || pi + d.nt * 3 > idata.length) reserve(d.nv, d.nt * 3);
    copyDraw(vf, vu, pv * 8, d, idata, pi, pv);
    pv += d.nv; pi += d.nt * 3; seg.count += d.nt * 3;
    const cx0 = x0 > 0 ? x0 : 0, cy0 = y0 > 0 ? y0 : 0, cx1 = x1 < c.w ? x1 : c.w, cy1 = y1 < c.h ? y1 : c.h;
    { const r = c.gpu; if (!r) c.gpu = [cx0, cy0, cx1, cy1];
      else if (cx0 < r[0] || cy0 < r[1] || cx1 > r[2] || cy1 > r[3]) c.gpu = union(r, cx0, cy0, cx1, cy1); }
    if (z && zwr) { const r = z.gpu; if (!r) z.gpu = [cx0, cy0, cx1, cy1];
      else if (cx0 < r[0] || cy0 < r[1] || cx1 > r[2] || cy1 > r[3]) z.gpu = union(r, cx0, cy0, cx1, cy1); }
    stats.draws++; stats.tris += d.nt; if (timed) stats.drawMs += (now() - t0) * 64;
    if (mode === 'each' || api.strict) { readColor(c, buffer, base); if (z) readDepth(z, buffer, base); }
    return true;
  }

  /* ---- 直接呈現（mode 'lazy'）：清除、呈現都在顯示卡上做，客體記憶體只在客體要讀寫時（flush）才同步 ----
   * rect＝[x0,y0,x1,y1]，省略＝整張。回傳 false＝做不到（未改任何像素），呼叫端要 flush() 後自己在客體記憶體上做。 */
  function clearRect(s, mem, rect, upload) {
    submit();
    const full = !rect || (rect[0] <= 0 && rect[1] <= 0 && rect[2] >= s.w && rect[3] >= s.h);
    if (!full) upload(s, mem);   // 只清一部分：其餘像素要先是最新的
    else if (s.fresh || s.stale) {   // 整張清除：客體先前寫的內容作廢，影子跟上客體記憶體，之後才不會把舊內容傳上去
      s.shadow.set(mem.subarray(s.addr, s.addr + s.size)); s.fresh = false; s.stale = false; s.gpu = null;
    }
    const r = full ? [0, 0, s.w, s.h] : [Math.max(0, rect[0]), Math.max(0, rect[1]), Math.min(s.w, rect[2]), Math.min(s.h, rect[3])];
    if (r[0] >= r[2] || r[1] >= r[3]) return null;
    invalidateGlState(); gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    if (!full) { gl.enable(gl.SCISSOR_TEST); gl.scissor(r[0], r[1], r[2] - r[0], r[3] - r[1]); }
    return r;
  }
  /** value＝畫面格式的原始像素值（565 或 ARGB8888） */
  function clearColor(buffer, base, addr, w, h, pitch, bpp, value, rect) {
    if (gl.isContextLost() || (bpp !== 16 && bpp !== 32) || pitch <= 0 || (pitch & 3) || pitch < w * (bpp >>> 3) || w <= 0 || h <= 0 || w > maxTex || h > maxTex || !fits(buffer, base, addr, pitch * h)) return false;
    const c = colorSurface(buffer, base, addr, w, h, pitch, bpp, true);
    const r = clearRect(c, memOf(buffer, base), rect, uploadColor);
    if (r) {
      if (bpp === 16) gl.clearColor((value >>> 11) / 31, ((value >>> 5) & 63) / 63, (value & 31) / 31, 1);
      else gl.clearColor((value & 255) / 255, ((value >>> 8) & 255) / 255, ((value >>> 16) & 255) / 255, (value >>> 24) / 255);   // 32 位元貼圖照記憶體順序（B 在紅色通道）
      gl.clear(gl.COLOR_BUFFER_BIT); c.gpu = union(c.gpu, ...r); gl.disable(gl.SCISSOR_TEST);
    }
    lastColor = c; stats.colorClears++; return true;
  }
  function clearDepth(buffer, base, addr, w, h, value, rect) {
    if (gl.isContextLost() || !(value >= 0 && value <= 1) || w <= 0 || h <= 0 || w > maxTex || h > maxTex || !fits(buffer, base, addr, w * 4 * h)) return false;
    const z = depthSurface(buffer, base, addr, w, h, true);
    const r = clearRect(z, memOf(buffer, base), rect, uploadDepth);
    if (r) { gl.depthMask(true); gl.clearDepth(value); gl.clear(gl.DEPTH_BUFFER_BIT); z.gpu = union(z.gpu, ...r); gl.disable(gl.SCISSOR_TEST); }
    stats.zClears++; return true;
  }
  /** 同格式表面間搬一塊矩形（不縮放、無色鍵）。來源不在顯示卡上回 false。 */
  function copy(buffer, base, src, dst, w, h, pitch, bpp, sx, sy, dx, dy, cw, ch) {
    if (gl.isContextLost() || src === dst || cw <= 0 || ch <= 0 || sx < 0 || sy < 0 || dx < 0 || dy < 0 || sx + cw > w || sy + ch > h || dx + cw > w || dy + ch > h) return false;
    if (!fits(buffer, base, src, pitch * h) || !fits(buffer, base, dst, pitch * h)) return false;
    const key = src + '/' + w + '/' + pitch + '/' + bpp, a = colors.get(key);
    if (!a || a.h !== h) return false;
    const mem = memOf(buffer, base);
    uploadColor(a, mem); submit();
    const b = colorSurface(buffer, base, dst, w, h, pitch, bpp, true);
    clearRect(b, mem, [dx, dy, dx + cw, dy + ch], uploadColor);   // 只為了讓目的地跟上客體記憶體、設好裁切
    gl.disable(gl.SCISSOR_TEST);
    invalidateGlState(); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.fbo);
    gl.blitFramebuffer(sx, sy, sx + cw, sy + ch, dx, dy, dx + cw, dy + ch, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    b.gpu = union(b.gpu, dx, dy, dx + cw, dy + ch); stats.copies++; return true;
  }
  /** 兩個表面間搬矩形，可縮放、可帶來源色鍵（key<0＝無）。目的地不在顯示卡上回 false（留在記憶體做比較省）。
   *  矩形要整個落在表面內。32 位元色鍵只處理高位元組為 0 的鍵值（客體是整個 32 位元比對）。 */
  function blit(buffer, base, s, d, bpp, sr, dr, key) {
    const sx = sr[0], sy = sr[1], sw = sr[2], sh = sr[3], dx = dr[0], dy = dr[1], dw = dr[2], dh = dr[3];
    if (gl.isContextLost() || (bpp !== 16 && bpp !== 32) || s.addr === d.addr) return false;
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 || sx < 0 || sy < 0 || dx < 0 || dy < 0 || sx + sw > s.w || sy + sh > s.h || dx + dw > d.w || dy + dh > d.h) return false;
    if (sw > 4096 || dw > 4096 || sh > 4096 || dh > 4096 || (key >= 0 && key > (bpp === 16 ? 0xffff : 0xffffff))) return false;
    if (s.pitch <= 0 || (s.pitch & 3) || s.pitch < s.w * (bpp >>> 3) || s.w > maxTex || s.h > maxTex) return false;
    if (d.pitch <= 0 || (d.pitch & 3) || d.pitch < d.w * (bpp >>> 3) || d.w > maxTex || d.h > maxTex) return false;
    if (!fits(buffer, base, s.addr, s.pitch * s.h) || !fits(buffer, base, d.addr, d.pitch * d.h)) return false;
    const mem = memOf(buffer, base);
    let a, b;
    const bp = lastBlitPair;
    if (bp && bp.bpp === bpp && bp.sa === s.addr && bp.sw === s.w && bp.sh === s.h && bp.sp === s.pitch
      && bp.da === d.addr && bp.dw === d.w && bp.dh === d.h && bp.dp === d.pitch) {
      a = bp.a; b = bp.b; stats.blitPairHits = (stats.blitPairHits || 0) + 1;
    } else {
      colorSurface(buffer, base, d.addr, d.w, d.h, d.pitch, bpp, true); // v862 dst not resident: create, never silently drop ring blit
      a = colorSurface(buffer, base, s.addr, s.w, s.h, s.pitch, bpp, true);
      b = colors.get(d.addr + '/' + d.w + '/' + d.pitch + '/' + bpp);
      if (!b) { lastBlitPair = null; return false; }   // 來源與目的記憶體重疊，目的地剛被讀回丟棄
      lastBlitPair = { bpp, sa: s.addr, sw: s.w, sh: s.h, sp: s.pitch, da: d.addr, dw: d.w, dh: d.h, dp: d.pitch, a, b };
    }
    if (!a.gpu) a.stale = true;   // 純客體內容的來源：每次比對影子，客體直接寫的像素不會漏
    /* 上傳若發現客體改過列，uploadColor 內部會先 submit() 把先前佇列依序送出才覆寫表面，
     * 之後這顆 blit 只入列、不沖 segment；下一次 submit（present/flush/讀寫路徑）依序執行。 */
    uploadColor(a, mem); uploadColor(b, mem);
    if (segs.length >= 1024) submit();
    segs.push({ bl: true, fbo: b.fbo, tex: a.tex, bw: b.w, bh: b.h, sx, sy, sw, sh, dx, dy, dw, dh, key, bpp });
    unionInto(b, dx, dy, dx + dw, dy + dh); lastColor = b;
    stats.blits = (stats.blits || 0) + 1; stats.queuedBlits = (stats.queuedBlits || 0) + 1; return true;
  }
  /** 文字（SRAT）：目的地要已經在顯示卡上。混色要讀目的地，先把那一塊複製到另一張貼圖。 */
  let textProg = null, textCopy = null; const byteTex = new Map();
  function bytes(buffer, base, tag, id, addr, w, h) {
    const key = tag + id; let t = byteTex.get(key); if (t) { byteTex.delete(key); byteTex.set(key, t); return t; }
    if (byteTex.size >= 160) { const [k, x] = byteTex.entries().next().value; gl.deleteTexture(x); byteTex.delete(k); }
    t = makeTex(gl.R8UI, w, h); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array(buffer, base + addr, w * h).slice()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    byteTex.set(key, t); return t;
  }
  function text(buffer, base, c, l, d, sx, sy, dx, dy, w, h) {
    if (gl.isContextLost() || w <= 0 || h <= 0 || sx < 0 || sy < 0 || dx < 0 || dy < 0 || sx + w > c.w || sy + h > c.h || dx + w > d.w || dy + h > d.h || c.w > 4096 || c.h > 4096 || l.n < 1 || l.n > 24) return false;
    const b = colors.get(d.addr + '/' + d.w + '/' + d.pitch + '/16'); if (!b || b.h !== d.h || !fits(buffer, base, d.addr, d.pitch * d.h)) return false;
    uploadColor(b, memOf(buffer, base)); submit(); invalidateGlState();
    if (!textProg) textProg = program(QUAD_VS, TEXT_FS);
    gl.activeTexture(gl.TEXTURE0); const cls = bytes(buffer, base, 'c', c.id, c.addr, c.w, c.h), lut = bytes(buffer, base, 'l', l.id, l.addr, 128, l.n);
    if (!textCopy || textCopy.w < b.w || textCopy.h < b.h) { if (textCopy) gl.deleteTexture(textCopy.tex); textCopy = { w: b.w, h: b.h, tex: makeTex(gl.RGB565, b.w, b.h) }; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo); gl.bindTexture(gl.TEXTURE_2D, textCopy.tex); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, dx, dy, dx, dy, w, h);
    gl.viewport(0, 0, b.w, b.h); gl.enable(gl.SCISSOR_TEST); gl.scissor(dx, dy, w, h);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DITHER); gl.colorMask(true, true, true, true);
    gl.useProgram(textProg.p); gl.bindVertexArray(emptyVao); gl.uniform1i(textProg.u.uDst, 0); gl.uniform1i(textProg.u.uCls, 1); gl.uniform1i(textProg.u.uLut, 2); gl.uniform2i(textProg.u.uS, sx, sy); gl.uniform2i(textProg.u.uD, dx, dy);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, cls); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, lut);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST);
    for (const u of [gl.TEXTURE2, gl.TEXTURE1, gl.TEXTURE0]) { gl.activeTexture(u); gl.bindTexture(gl.TEXTURE_2D, dummy); }
    b.gpu = union(b.gpu, dx, dy, dx + w, dy + h); lastColor = b; stats.texts = (stats.texts || 0) + 1; return true;
  }
  let swapProg = null, gammaProg = null, gammaTex = null, gammaKey = null;
  /* ramp＝Uint16Array(768)：紅綠藍各 256 格；內容沒變就不重傳 */
  function gammaLut(ramp) {
    if (!gammaTex) {
      gammaTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, gammaTex);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    } else gl.bindTexture(gl.TEXTURE_2D, gammaTex);
    if (gammaKey && gammaKey.every((v, i) => v === ramp[i])) return;
    gammaKey = ramp.slice(); const px = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) { px[i * 4] = ramp[i] >> 8; px[i * 4 + 1] = ramp[256 + i] >> 8; px[i * 4 + 2] = ramp[512 + i] >> 8; px[i * 4 + 3] = 255; }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }
  function blitToCanvas(c, ramp) {
    submit(); invalidateGlState();
    if (gl.canvas.width !== c.w || gl.canvas.height !== c.h) { gl.canvas.width = c.w; gl.canvas.height = c.h; }
    if (ramp) {
      if (!gammaProg) gammaProg = program(QUAD_VS, GAMMA_FS);
      gl.activeTexture(gl.TEXTURE1); gammaLut(ramp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, c.w, c.h);
      gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.colorMask(true, true, true, true);
      gl.useProgram(gammaProg.p); gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, c.tex);
      gl.uniform1i(gammaProg.u.uSrc, 0); gl.uniform1i(gammaProg.u.uLut, 1); gl.uniform1i(gammaProg.u.uSwap, c.bpp === 32 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, dummy); gl.activeTexture(gl.TEXTURE0); return;
    }
    if (c.bpp === 32) {
      if (!swapProg) swapProg = program(QUAD_VS, SWAP_FS);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, c.w, c.h);
      gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.colorMask(true, true, true, true);
      gl.useProgram(swapProg.p); gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, c.tex); gl.uniform1i(swapProg.u.uSrc, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3); return;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, c.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, c.w, c.h, 0, c.h, c.w, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }
  /** 把位址 addr 的畫面貼到畫布（不讀回）。客體寫過的列先上傳。回傳 false＝顯示卡沒有這個畫面，呼叫端照原路呈現。 */
  /* geom＝呼叫端現在的寬高 pitch bpp：同位址的舊尺寸表面（切解析度前）不可拿來呈現，
   * 上傳會讀新緩衝之外、畫布也會是舊尺寸。沒給 geom 的舊呼叫端照舊只認位址。 */
  function presentSurface(buffer, base, addr, ramp, geom) {
    if (gl.isContextLost()) return false;
    let c = null; for (const s of colors.values()) if (s.addr === addr && (!geom || (s.w === geom.w && s.h === geom.h && s.rowBytes === geom.pitch && s.bpp === geom.bpp))) c = s;
    if (!c) return false;
    const _pt0 = now();   // v881 present segment: uploadColor + submit + blitToCanvas
    uploadColor(c, memOf(buffer, base));
    blitToCanvas(c, ramp ? new Uint16Array(buffer.slice(base + ramp, base + ramp + 1536)) : null); stats.presents++;
    { const _pms = now() - _pt0; stats.presentMs += _pms; if (_pms > stats.presentMaxMs) stats.presentMaxMs = _pms; }
    return true;
  }
  /* 把最後畫的畫面直接貼到畫布（量測工具用） */
  function present() { if (lastColor) blitToCanvas(lastColor); }

  /* 即時存檔：畫面內容先讀回客體記憶體，只記有哪些表面在顯示卡上；讀檔後依記憶體重建（內容位元相同，深度也是 32 位元浮點） */
  function saveState(buffer, base) {
    flush(buffer, base); return { colors: [...colors.values()].map((s) => [s.addr, s.w, s.h, s.rowBytes, s.bpp]), depths: [...depths.values()].map((s) => [s.addr, s.w, s.h]), last: lastColor ? [...colors.values()].indexOf(lastColor) : -1 };
  }
  function loadState(buffer, base, d) {
    submit(); for (const map of [colors, depths]) for (const [k, s] of [...map]) drop(map, k, s);
    for (const t of textures.values()) { gl.deleteTexture(t.tex); if (t.at) t.sc.free(t.at, t.bytes); }
    textures.clear(); lastTex = null; texCand.clear(); texByAddr.clear();
    for (const t of byteTex.values()) gl.deleteTexture(t); byteTex.clear();
    for (const [addr, w, h, pitch, bpp] of d.colors) if (fits(buffer, base, addr, pitch * h)) colorSurface(buffer, base, addr, w, h, pitch, bpp, true);
    for (const [addr, w, h] of d.depths) if (fits(buffer, base, addr, w * 4 * h)) depthSurface(buffer, base, addr, w, h, true);
    lastColor = [...colors.values()][d.last] || null;
  }

  const api = { saveState, loadState, draw, flush, ahead, present, presentSurface, clearColor, clearDepth, copy, blit, text, discard, submit, syncPx, stats, gl, mode, strict: false, finish() { submit(); invalidateGlState(); const px = new Uint8Array(4); if (colors.size) { gl.bindFramebuffer(gl.FRAMEBUFFER, colors.values().next().value.fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } else gl.finish(); } };
  return api;
}

module.exports = { createRenderer };
