// 在渲染頁執行。640x384 八位元畫面，清單＝每 16 像素一段的貼圖掃描線（16.16 定點＋色表查表）。
(() => {
'use strict';
const W = 640, H = 384, SEG = 16;
const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
if (!gl) return { webgl2: false };
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const info = {
  webgl2: true,
  renderer: gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
  vendor: gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
};

let seed = 1;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8;
const tex = new Uint8Array(65536).map(() => rnd() & 255);
const cmap = new Uint8Array(256 * 64).map(() => rnd() & 255);
const N = (W / SEG) * H;
const list = new Int32Array(N * 8); // x0, y, count, light, s, t, sstep, tstep
for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x += SEG, i += 8) {
  list.set([x, y, SEG, rnd() & 63, rnd(), rnd(), (rnd() & 0x3ffff) - 0x20000, (rnd() & 0x3ffff) - 0x20000], i);
}
const ref = new Uint8Array(W * H);
function cpuDraw() {
  for (let i = 0; i < N * 8; i += 8) {
    let p = list[i + 1] * W + list[i], s = list[i + 4], t = list[i + 5];
    const ss = list[i + 6], ts = list[i + 7], row = list[i + 3] << 8;
    for (let n = list[i + 2]; n > 0; n--) {
      ref[p++] = cmap[row | tex[((t >>> 16 & 255) << 8) | (s >>> 16 & 255)]];
      s = (s + ss) | 0; t = (t + ts) | 0;
    }
  }
}

function sh(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
const prog = gl.createProgram();
gl.attachShader(prog, sh(gl.VERTEX_SHADER, `#version 300 es
precision highp int;
layout(location=0) in ivec4 a; layout(location=1) in ivec4 b;
flat out ivec4 va; flat out ivec4 vb;
void main(){
  va=a; vb=b;
  int cx=a.x+((gl_VertexID&1)!=0?a.z:0), cy=a.y+((gl_VertexID&2)!=0?1:0);
  gl_Position=vec4(float(cx)/${W}.0*2.0-1.0, float(cy)/${H}.0*2.0-1.0, 0.0, 1.0);
}`));
gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
flat in ivec4 va; flat in ivec4 vb; uniform usampler2D uTex; uniform usampler2D uMap;
out uint o;
void main(){
  int dx=int(gl_FragCoord.x)-va.x;
  int s=vb.x+dx*vb.z, t=vb.y+dx*vb.w;
  uint c=texelFetch(uTex, ivec2((s>>16)&255, (t>>16)&255), 0).r;
  o=texelFetch(uMap, ivec2(int(c), va.w), 0).r;
}`));
gl.linkProgram(prog);
if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
gl.useProgram(prog);
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
function r8(unit, w, h, data) {
  const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, w, h);
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
  if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, data);
  return t;
}
r8(0, 256, 256, tex); r8(1, 256, 64, cmap);
gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
gl.uniform1i(gl.getUniformLocation(prog, 'uMap'), 1);
const target = r8(2, W, H, null);
gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
gl.viewport(0, 0, W, H);
const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, list.byteLength, gl.STREAM_DRAW);
for (const loc of [0, 1]) { gl.enableVertexAttribArray(loc); gl.vertexAttribDivisor(loc, 1); }
function draw(first, count) {
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, list, first * 8, count * 8);
  gl.vertexAttribIPointer(0, 4, gl.INT, 32, 0); gl.vertexAttribIPointer(1, 4, gl.INT, 32, 16);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
}
const rf = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT), rt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
const direct = rf === gl.RED_INTEGER && rt === gl.UNSIGNED_BYTE;
info.readPath = direct ? 'RED_INTEGER/UNSIGNED_BYTE' : 'RGBA_INTEGER/UNSIGNED_INT（需再抽出）';
const out = new Uint8Array(W * H), wide = direct ? null : new Uint32Array(W * H * 4);
function read(y, h) {
  if (direct) gl.readPixels(0, y, W, h, rf, rt, out, y * W);
  else {
    gl.readPixels(0, y, W, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, wide);
    for (let i = 0, p = y * W; i < W * h; i++, p++) out[p] = wide[i * 4];
  }
}
const stat = (a) => { a.sort((x, y) => x - y); return { median: +a[a.length >> 1].toFixed(3), p90: +a[Math.floor(a.length * 0.9)].toFixed(3) }; };
function time(fn, n = 120, warm = 20) {
  const a = [];
  for (let i = -warm; i < n; i++) { const t = performance.now(); fn(); if (i >= 0) a.push(performance.now() - t); }
  return stat(a);
}
const frame = (flushes) => () => {
  for (let k = 0; k < flushes; k++) {
    const y0 = Math.floor(H * k / flushes), y1 = Math.floor(H * (k + 1) / flushes);
    draw(y0 * (W / SEG), (y1 - y0) * (W / SEG));
    read(y0, y1 - y0);
  }
};

cpuDraw(); frame(1)();
let diff = 0; for (let i = 0; i < ref.length; i++) if (ref[i] !== out[i]) diff++;
out.fill(0); frame(16)();
let diff16 = 0; for (let i = 0; i < ref.length; i++) if (ref[i] !== out[i]) diff16++;
const one = new Uint32Array(4);
const res = Object.assign(info, {
  width: W, height: H, segments: N, diffPixels: diff, diffPixels16: diff16, glError: gl.getError(),
  ms: {
    cpuJsSameList: time(cpuDraw),
    drawThenFinishByReading1px: time(() => { draw(0, N); gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, one); }),
    readFullFrameOnly: time(() => { draw(0, 1); read(0, H); }),
    frame1flush: time(frame(1)),
    frame4flush: time(frame(4)),
    frame16flush: time(frame(16)),
    frame64flush: time(frame(64), 60, 5),
    tinyDrawAndRead1row: time(() => { draw(0, 1); read(0, 1); }),
  },
});
res.contextLost = gl.isContextLost();
return res;
})();
