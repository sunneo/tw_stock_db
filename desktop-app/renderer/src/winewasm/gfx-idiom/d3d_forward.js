'use strict';
/*
 * d3d_forward.js — Direct3D 8／9 固定管線畫到 WebGL2。由 gl_forward.js 掛上（指令 10 以後的都轉到這裡），畫面緩衝、直接顯示、讀回共用 gl_forward 的。
 * 客體端：wine-native/tools/d3d-common/d3d_gpu.inc。頂點原樣上傳，座標轉換、打光、貼圖階段、霧都在依狀態產生的著色器裡算。
 * 指令（32 位元字；位址都是客體位址，收到當場讀走）：
 *   10 位移 個數 字…                       更新狀態字組（位置見下面的 S）
 *   11 圖元 個數 頂點 步距 索引 索引位元組 FVF 緩衝編號 緩衝版次 緩衝起點 緩衝長度   繪圖，共 12 字
 *   12 旗標 顏色 深度 樣板 矩形數 矩形…     清除（限視埠內）
 *   13 編號 層 格式 寬 高 層數 位址 列距 列數 調色盤     貼圖一層，共 11 字
 *   14 編號                               刪除貼圖
 *   15 編號 畫面位址 寬 高                 把繪圖目標的內容複製到貼圖
 *   16                                    把客體的畫面整張送上來
 *   17 編號                               刪除頂點緩衝
 *   19 不透明                             1＝這個目標沒有透明度頻道
 *   20                                    丟掉這個目標（18 換頁由 gl_forward 處理）
 */
const D3D_MAGIC = 0x31443344, D3D_FLAG = 0x00f011b8;
const S = { RS: 0, TSS: 256, XF: 512, VP: 736, MAT: 742, LIGHT: 760, LON: 968, CLIP: 969, SC: 993, TEX: 1000, END: 1008 };
// 繪圖狀態編號（8 與 9 相同的部分）
const RS = { ZENABLE: 7, FILL: 8, SHADE: 9, ZWRITE: 14, ATEST: 15, SRC: 19, DST: 20, CULL: 22, ZFUNC: 23, AREF: 24, AFUNC: 25, BLEND: 27, FOG: 28, SPEC: 29, FOGCOLOR: 34, FOGTABLE: 35, FOGSTART: 36, FOGEND: 37, FOGDENS: 38, ZBIAS: 47, RANGEFOG: 48,
  STEN: 52, SFAIL: 53, SZFAIL: 54, SPASS: 55, SFUNC: 56, SREF: 57, SMASK: 58, SWMASK: 59, TFACTOR: 60, LIGHTING: 137, AMBIENT: 139, FOGVERTEX: 140, COLORVERTEX: 141, LOCALVIEWER: 142, NORMALIZE: 143, DIFSRC: 145, SPECSRC: 146, AMBSRC: 147, EMISRC: 148,
  CLIPEN: 152, PSIZE: 154, PSPRITE: 156, PSCALE: 157, PA: 158, PB: 159, PC: 160, CWRITE: 168, BLENDOP: 171, SCISSOR: 174, SLOPEBIAS: 175, TWOSIDED: 185, CFAIL: 186, CZFAIL: 187, CPASS: 188, CFUNC: 189, BLENDFACTOR: 193, DEPTHBIAS: 195, SEPALPHA: 206, SRCA: 207, DSTA: 208, OPA: 209 };
const HALF = 63 / 128;   // D3D 像素中心在整數座標：往右下移將近半個像素（不取整半格，邊界的歸屬才和 D3D 一致）

/* FVF → 各欄位的位元組位移 */
function fvfLayout(f) {
  const pos = f & 0xE, o = { pos: 0, tl: pos === 4, normal: -1, psize: -1, diffuse: -1, specular: -1, tex: [], size: 0 };
  let n = pos === 4 ? 16 : pos === 2 ? 12 : pos ? 12 + 4 * ((pos >> 1) - 2) : 0;
  if (pos === 0) return null;
  if (f & 0x10) { o.normal = n; n += 12; } if (f & 0x20) { o.psize = n; n += 4; }
  if (f & 0x40) { o.diffuse = n; n += 4; } if (f & 0x80) { o.specular = n; n += 4; }
  for (let i = 0, k = (f >> 8) & 15; i < k && i < 8; i++) { const c = [2, 3, 4, 1][(f >>> (16 + i * 2)) & 3]; o.tex.push([n, c]); n += c * 4; }
  o.size = n; return o;
}

/* ---- 貼圖解碼：一律轉成 RGBA 位元組（V8U8 另外處理） ---- */
const x5 = (v) => (v << 3) | (v >> 2), x6 = (v) => (v << 2) | (v >> 4);
function dxt(f, src, w, h) {
  const bs = f === 0x31545844 ? 8 : 16, kind = (f >>> 24) - 0x30, out = new Uint8Array(w * h * 4), c = new Uint8Array(16), al = new Uint8Array(16);
  const bw = (w + 3) >> 2;
  for (let by = 0; by < h; by += 4) for (let bx = 0; bx < w; bx += 4) {
    let p = ((by >> 2) * bw + (bx >> 2)) * bs;
    if (bs === 16) {
      if (kind <= 3) for (let i = 0; i < 16; i++) al[i] = ((src[p + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
      else { const a0 = src[p], a1 = src[p + 1], t = [a0, a1]; for (let i = 1; i < 7; i++) t.push(a0 > a1 ? (((7 - i) * a0 + i * a1) / 7) | 0 : i < 5 ? (((5 - i) * a0 + i * a1) / 5) | 0 : i === 5 ? 0 : 255);
        for (let i = 0; i < 16; i++) { const b = i * 3, q = p + 2 + (b >> 3); al[i] = t[((src[q] | ((b >> 3) < 5 ? src[q + 1] << 8 : 0)) >> (b & 7)) & 7]; } }
      p += 8;
    }
    const e0 = src[p] | (src[p + 1] << 8), e1 = src[p + 2] | (src[p + 3] << 8), four = bs === 16 || e0 > e1;
    for (let k = 0; k < 2; k++) { const e = k ? e1 : e0; c[k * 4] = x5(e >> 11); c[k * 4 + 1] = x6((e >> 5) & 63); c[k * 4 + 2] = x5(e & 31); c[k * 4 + 3] = 255; }
    for (let k = 0; k < 3; k++) { c[8 + k] = four ? (2 * c[k] + c[4 + k]) / 3 : (c[k] + c[4 + k]) >> 1; c[12 + k] = four ? (c[k] + 2 * c[4 + k]) / 3 : 0; }
    c[11] = 255; c[15] = four ? 255 : 0;
    for (let y = 0; y < 4 && by + y < h; y++) for (let x = 0; x < 4 && bx + x < w; x++) {
      const i = ((src[p + 4 + y] >> (x * 2)) & 3) * 4, o = ((by + y) * w + bx + x) * 4;
      out[o] = c[i]; out[o + 1] = c[i + 1]; out[o + 2] = c[i + 2]; out[o + 3] = bs === 16 ? al[y * 4 + x] : c[i + 3];
    }
  }
  return out;
}
function decode(f, b, w, h, pal) {
  if ((f & 0xffffff) === 0x545844) return dxt(f, b, w, h);
  const n = w * h, out = new Uint8Array(n * 4), h16 = new Uint16Array(b.buffer, b.byteOffset, b.length >> 1);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    let r, g, l, a = 255, v;
    switch (f) {
      case 20: l = b[i * 3]; g = b[i * 3 + 1]; r = b[i * 3 + 2]; break;
      case 23: v = h16[i]; r = x5(v >> 11); g = x6((v >> 5) & 63); l = x5(v & 31); break;
      case 24: case 25: v = h16[i]; r = x5((v >> 10) & 31); g = x5((v >> 5) & 31); l = x5(v & 31); if (f === 25 && !(v & 0x8000)) a = 0; break;
      case 26: case 30: v = h16[i]; r = ((v >> 8) & 15) * 17; g = ((v >> 4) & 15) * 17; l = (v & 15) * 17; if (f === 26) a = (v >> 12) * 17; break;
      case 27: v = b[i]; r = ((v >> 5) * 255 / 7) | 0; g = (((v >> 2) & 7) * 255 / 7) | 0; l = (v & 3) * 85; break;
      case 28: r = g = l = 0; a = b[i]; break;
      case 40: case 41: v = pal[f === 40 ? b[i * 2] : b[i]]; r = v & 255; g = (v >> 8) & 255; l = (v >> 16) & 255; a = f === 40 ? b[i * 2 + 1] : (v >>> 24) || 255; break;
      case 50: r = g = l = b[i]; break;
      case 51: r = g = l = b[i * 2]; a = b[i * 2 + 1]; break;
      case 52: v = b[i]; r = g = l = (v & 15) * 17; a = (v >> 4) * 17; break;
      case 32: case 33: r = b[o]; g = b[o + 1]; l = b[o + 2]; if (f === 32) a = b[o + 3]; break;
      default: l = b[o]; g = b[o + 1]; r = b[o + 2]; a = f === 22 ? 255 : b[o + 3];   // 21、22 與沒列的 32 位元格式
    }
    out[o] = r; out[o + 1] = g; out[o + 2] = l; out[o + 3] = a;
  }
  return out;
}

/* ---- 著色器產生 ---- */
function vertexSrc(k) {
  const L = k.lay, s = ['#version 300 es', 'precision highp float;', 'layout(location=0) in vec4 aPos; layout(location=1) in vec3 aN; layout(location=2) in float aSize; layout(location=3) in vec4 aD; layout(location=4) in vec4 aS;'];
  for (let i = 0; i < L.tex.length; i++) s.push(`layout(location=${5 + i}) in vec4 aT${i};`);
  s.push('uniform mat4 uW,uV,uP,uT[8]; uniform vec4 uVp; uniform vec2 uRt; uniform vec4 uMat[5]; uniform vec4 uAmb; uniform vec4 uL[56]; uniform vec4 uClip[6]; uniform float uBias; uniform vec4 uFogP; uniform vec4 uPs;');
  const q = k.flat ? 'flat ' : '';
  s.push(`${q}out vec4 vD; ${q}out vec4 vS; out float vFog;`);
  for (const t of k.stages) if (t.tex) s.push(`out vec3 vT${t.i};`);
  if (k.clip) s.push('out vec3 vC0,vC1;');
  s.push('void main(){ vec4 dif=' + (L.diffuse >= 0 ? 'aD.zyxw' : 'vec4(1.0)') + ', spc=' + (L.specular >= 0 ? 'aS.zyxw' : 'vec4(0.0)') + '; float eye;');
  if (L.tl) s.push(`float w=aPos.w>0.0?1.0/aPos.w:1.0; vec4 wp=vec4(aPos.xyz,1.0), ep=wp; eye=w;
    gl_Position=vec4((aPos.xy+${HALF})/uRt*2.0-1.0, clamp(aPos.z+uBias,0.0,1.0)*2.0-1.0, 1.0)*w;`);
  else s.push(`vec4 wp=uW*vec4(aPos.xyz,1.0), ep=uV*wp, cp=uP*ep; eye=${k.persp ? 'cp.w' : 'ep.z'};
    gl_Position=vec4(cp.x+cp.w*${2 * HALF}/uVp.z, -cp.y+cp.w*${2 * HALF}/uVp.w, (cp.z+uBias*cp.w)*2.0-cp.w, cp.w);`);
  const needN = !L.tl && (k.lit || k.stages.some((t) => t.gen === 1 || t.gen === 3));
  if (needN) s.push('mat4 wv=uV*uW; vec3 n=transpose(inverse(mat3(wv)))*aN;' + (k.normalize ? ' n=length(n)>0.0?normalize(n):n;' : ''));
  if (k.lit) {
    const src = (m, c) => (m === 1 && L.diffuse >= 0 ? 'dif' : m === 2 && L.specular >= 0 ? 'spc' : c);
    s.push(`vec4 mD=${src(k.src[0], 'uMat[0]')}, mA=${src(k.src[2], 'uMat[1]')}, mS=${src(k.src[1], 'uMat[2]')}, mE=${src(k.src[3], 'uMat[3]')};`);
    s.push('vec3 cd=vec3(0.0), ca=uAmb.rgb, cs=vec3(0.0), P=ep.xyz, l, hv; float at,nd,ds,rho; vec3 eyeV=' + (k.localViewer ? '-normalize(P)' : 'vec3(0.0,0.0,-1.0)') + ';');
    k.lights.forEach(([i, type]) => {   // 每盞 7 個 vec4：漫射、鏡面、環境、位置＋範圍、方向＋falloff、衰減、cos(內)/cos(外)
      const u = (j) => `uL[${i * 7 + j}]`;
      if (type === 3) s.push(`l=-${u(4)}.xyz; at=1.0;`);
      else {
        s.push(`l=${u(3)}.xyz-P; ds=length(l); l=ds>0.0?l/ds:l; at=ds>${u(3)}.w?0.0:1.0/max(${u(5)}.x+${u(5)}.y*ds+${u(5)}.z*ds*ds,1e-20);`);
        if (type === 2) s.push(`rho=dot(-l,${u(4)}.xyz); at*=rho>${u(6)}.x?1.0:rho<=${u(6)}.y?0.0:pow((rho-${u(6)}.y)/(${u(6)}.x-${u(6)}.y),${u(4)}.w);`);
      }
      s.push(`ca+=${u(2)}.rgb*at; nd=max(dot(n,l),0.0); cd+=${u(0)}.rgb*(at*nd);`);
      if (k.spec) s.push(`if(nd>0.0){ hv=normalize(l+eyeV); cs+=${u(1)}.rgb*(at*pow(max(dot(n,hv),0.0),max(uMat[4].x,1e-4))); }`);
    });
    s.push('dif=clamp(vec4(mE.rgb+ca*mA.rgb+cd*mD.rgb, mD.a),0.0,1.0); spc=vec4(clamp(cs*mS.rgb,0.0,1.0), spc.a);');
  }
  s.push('vD=dif; vS=spc;');
  s.push('vFog=' + (k.fog === 1 ? 'spc.a' : k.fog >= 2 ? (k.rangeFog && !L.tl ? 'length(ep.xyz)' : 'eye') : '0.0') + ';');
  if (k.fog === 2) s.push('vFog=' + fogExpr(k.fogMode, 'vFog') + ';');
  for (const t of k.stages) if (t.tex) {
    const c = L.tex[t.set], n = c ? c[1] : 0, a = `aT${t.set}`;
    let e = !c ? 'vec4(0.0,0.0,1.0,0.0)' : n === 1 ? `vec4(${a}.x,1.0,0.0,0.0)` : n === 2 ? `vec4(${a}.xy,1.0,0.0)` : n === 3 ? `vec4(${a}.xyz,1.0)` : a, m = n || 2;
    if (!L.tl && t.gen === 1) e = 'vec4(n,1.0)'; else if (!L.tl && t.gen === 2) e = 'vec4(ep.xyz,1.0)'; else if (!L.tl && t.gen === 3) e = 'vec4(reflect(normalize(ep.xyz),n),1.0)';
    if (t.gen) m = 3;
    s.push(`{ vec4 t=${e};` + (t.count && !L.tl ? ` t=uT[${t.i}]*t;` : '') + ` vT${t.i}=vec3(t.xy,${t.proj ? ((t.count || m) === 4 ? 't.w' : (t.count || m) === 3 ? 't.z' : '1.0') : '1.0'}); }`);
  }
  if (k.clip) s.push('vC0=vec3(1.0); vC1=vec3(1.0);' + [0, 1, 2, 3, 4, 5].filter((i) => k.clip >> i & 1).map((i) => `vC${(i / 3) | 0}[${i % 3}]=dot(uClip[${i}],wp);`).join(''));
  if (k.points) s.push(`float ps=${L.psize >= 0 ? 'aSize' : 'uPs.x'};` + (k.pscale && !L.tl ? ' { float d=length(ep.xyz); ps*=uVp.w*sqrt(1.0/max(uPs.y+uPs.z*d+uPs.w*d*d,1e-20)); }' : '') + ' gl_PointSize=max(ps,1.0);');
  s.push('}');
  return s.join('\n');
}
function fogExpr(mode, d) {
  return mode === 1 ? `exp(-uFogP.z*${d})` : mode === 2 ? `exp(-(uFogP.z*${d})*(uFogP.z*${d}))` : `(uFogP.y!=uFogP.x?(uFogP.y-${d})/(uFogP.y-uFogP.x):(${d}<uFogP.y?1.0:0.0))`;
}
const arg = (a, i) => {
  const b = a & 15; let e = b === 0 ? 'D' : b === 1 ? 'cur' : b === 2 ? 't' + i : b === 3 ? 'uTF' : b === 4 ? 'Sp' : b === 5 ? 'tmp' : 'vec4(0.0)';
  if (a & 0x20) e = `${e}.aaaa`; if (a & 0x10) e = `(1.0-${e})`; return e;
};
function opExpr(op, t, x) {   // x＝'rgb' 或 'a'；t＝三個參數
  const c = t[x === 'rgb' ? 'c' : 'a'], A = `${c[1]}.${x}`, B = `${c[2]}.${x}`, C = `${c[0]}.${x}`, T = `t${t.i}`;
  const mixBy = (f) => `mix(${B},${A},${f})`;
  switch (op) {
    case 2: return A; case 3: return B; case 4: return `${A}*${B}`; case 5: return `${A}*${B}*2.0`; case 6: return `${A}*${B}*4.0`;
    case 7: return `${A}+${B}`; case 8: return `${A}+${B}-0.5`; case 9: return `(${A}+${B}-0.5)*2.0`; case 10: return `${A}-${B}`; case 11: return `${A}+${B}-${A}*${B}`;
    case 12: return mixBy('D.a'); case 13: return mixBy(T + '.a'); case 14: return mixBy('uTF.a'); case 16: return mixBy('cur.a');
    case 15: return `${A}+${B}*(1.0-${T}.a)`;
    case 18: return `${A}+${c[1]}.a*${B}`; case 19: return `${A}*${B}+${c[1]}.a`; case 20: return `(1.0-${c[1]}.a)*${B}+${A}`; case 21: return `(1.0-${A})*${B}+${c[1]}.a`;
    case 24: { const d = `clamp(4.0*dot(${c[1]}.rgb-0.5,${c[2]}.rgb-0.5),0.0,1.0)`; return x === 'rgb' ? `vec3(${d})` : d; }
    case 25: return `${C}+${A}*${B}`; case 26: return `mix(${B},${A},${C})`;
    default: return `cur.${x}`;
  }
}
function fragmentSrc(k) {
  const q = k.flat ? 'flat ' : '';
  const s = ['#version 300 es', 'precision highp float;', `${q}in vec4 vD; ${q}in vec4 vS; in float vFog; out vec4 o; uniform vec4 uTF,uFogC,uFogP; uniform float uARef; uniform vec4 uBump[8]; uniform vec4 uBorder[8];`];
  for (const t of k.stages) if (t.tex) s.push(`uniform sampler2D uS${t.i}; in vec3 vT${t.i};`);
  if (k.clip) s.push('in vec3 vC0,vC1;');
  s.push('float s8(float v){ v=floor(v*255.0+0.5); return (v>127.0?v-256.0:v)/128.0; }');
  s.push('void main(){');
  if (k.clip) s.push('if(any(lessThan(vC0,vec3(0.0)))||any(lessThan(vC1,vec3(0.0)))) discard;');
  s.push('vec4 D=clamp(vD,0.0,1.0), Sp=clamp(vS,0.0,1.0), cur=D, tmp=vec4(0.0);');
  const duv = (t, raw) => (t.signed ? raw + '.rg' : `vec2(s8(${raw}.r),s8(${raw}.g))`);
  const bumped = (t, scale) => `{ vec2 d=${duv(t, `texture(uS${t.i},vT${t.i}.xy)`)}; off=(d.x*uBump[${t.i}].xy+d.y*uBump[${t.i}].zw)${scale}; }`;
  s.push('vec2 off=vec2(0.0);');
  /* 舊軟體畫法的習慣：凹凸貼圖設在第 1 階段時，回頭去擾動第 0 階段的座標（範例 d3d8test／d3d9test 依賴它）。D3D 正規作法是第 n 階段擾動第 n+1 階段 */
  if (k.stages[0] && k.stages[0].tex && k.stages[0].cop !== 22 && k.stages[1] && k.stages[1].tex && k.stages[1].cop === 22 && k.stages.length === 2) s.push(bumped(k.stages[1], '*0.1'));
  for (const t of k.stages) {
    if (t.tex) {
      const uv = k.points && k.sprite ? 'vec2(gl_PointCoord.x,1.0-gl_PointCoord.y)' : t.proj ? `vT${t.i}.xy/vT${t.i}.z` : `vT${t.i}.xy`;
      s.push(`vec2 u${t.i}=${uv}+off; off=vec2(0.0);`);
      if (t.once & 1) s.push(`u${t.i}.x=abs(u${t.i}.x);`); if (t.once & 2) s.push(`u${t.i}.y=abs(u${t.i}.y);`);
      s.push(`vec4 t${t.i}=texture(uS${t.i},u${t.i});`);
      if (t.border) s.push(`if(${[t.border & 1 ? `u${t.i}.x<0.0||u${t.i}.x>1.0` : '', t.border & 2 ? `u${t.i}.y<0.0||u${t.i}.y>1.0` : ''].filter(Boolean).join('||')}) t${t.i}=uBorder[${t.i}];`);
    } else s.push(`vec4 t${t.i}=vec4(0.0,0.0,0.0,1.0);`);
    if (t.cop === 22 || t.cop === 23) { if (t.i > 0 || k.stages.length > 1) s.push(bumped(t, '')); continue; }
    const rgb = opExpr(t.cop, t, 'rgb'), a = t.cop === 24 ? opExpr(24, t, 'a') : t.aop === 1 ? 'cur.a' : opExpr(t.aop, t, 'a');
    s.push(`${t.res === 5 ? 'tmp' : 'cur'}=clamp(vec4(${rgb},${a}),0.0,1.0);`);
  }
  if (k.spec) s.push('cur.rgb=min(cur.rgb+Sp.rgb,1.0);');
  if (k.afunc) { const op = ['', 'false', 'A<R', 'A==R', 'A<=R', 'A>R', 'A!=R', 'A>=R', 'true'][k.afunc] || 'true'; s.push(`{ float A=floor(cur.a*255.0+0.5), R=uARef; if(!(${op})) discard; }`); }
  if (k.fog) s.push('{ float f=' + (k.fog === 3 ? fogExpr(k.fogMode, k.persp || k.lay.tl ? 'vFog' : 'gl_FragCoord.z') : 'vFog') + '; cur.rgb=mix(uFogC.rgb,cur.rgb,clamp(f,0.0,1.0)); }');
  s.push('o=cur; }');
  return s.join('\n');
}

function createD3d(gl, stats) {
  const st = new Uint32Array(1024), sf = new Float32Array(st.buffer);
  const ver = { rs: 1, tss: 1, xf: 1, vp: 1, mat: 1, light: 1, clip: 1, tex: 1, sc: 1 };
  const textures = new Map(), vbos = new Map(), programs = new Map(), samplers = new Map();
  const vao = gl.createVertexArray(), stream = gl.createBuffer(), ibuf = gl.createBuffer();
  let cur = null, opaque = true, stagesKey = null, curKey = '', key = null, prog = null;
  let vb = new Uint8Array(1 << 18), vn = 0, idx = new Uint32Array(1 << 14), inn = 0, pend = null, bound = '', maxPoint = 0;
  const blendC = new Float32Array(4);
  const dummy = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, dummy); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4).fill(255));
  Object.assign(stats, { d3dDraws: 0, d3dBatches: 0, d3dPrograms: 0, d3dVboHits: 0, d3dVertexBytes: 0 });

  function build(k) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vertexSrc(k)], [gl.FRAGMENT_SHADER, fragmentSrc(k)]]) {
      const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error('D3D 著色器：' + gl.getShaderInfoLog(o) + '\n' + src);
      gl.attachShader(p, o); gl.deleteShader(o);
    }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('D3D 著色器連結：' + gl.getProgramInfoLog(p));
    const u = {}; for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const n = gl.getActiveUniform(p, i).name; u[n.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, n); }
    gl.useProgram(p); for (let i = 0; i < 8; i++) if (u['uS' + i]) gl.uniform1i(u['uS' + i], i);
    stats.d3dPrograms++; return { p, u, v: {} };
  }
  const rgba = (c, a) => [((c >>> 16) & 255) / 255, ((c >>> 8) & 255) / 255, (c & 255) / 255, a === undefined ? (c >>> 24) / 255 : a];

  /* 由目前狀態整理出著色器的鍵 */
  function stages() {
    const out = [];
    for (let i = 0; i < 8; i++) {
      const b = S.TSS + i * 32, t = textures.get(st[S.TEX + i]); let cop = st[b + 1], aop = st[b + 4];
      if (cop <= 1) break;
      let ca = [st[b + 26], st[b + 2], st[b + 3]], aa = [st[b + 27], st[b + 5], st[b + 6]];
      const uses = (op, a) => op !== 3 && (a[1] & 15) === 2 || op !== 2 && (a[2] & 15) === 2 || op >= 25 && (a[0] & 15) === 2 || op === 13 || op === 15;
      if (!t) { if (uses(cop, ca)) { cop = 2; ca = [1, 1, 1]; } if (aop > 1 && uses(aop, aa)) { aop = 2; aa = [1, 1, 1]; } if (cop === 22 || cop === 23) continue; }   // 沒貼圖：該階段等於原樣通過
      const ci = st[b + 11], au = st[b + 13], av = st[b + 14], tt = st[b + 24];
      out.push({ i, tex: !!t, signed: !!t && t.signed, cop, aop, c: ca.map((x) => arg(x, i)), a: aa.map((x) => arg(x, i)), k: ca.join() + '/' + aa.join(), res: st[b + 28] & 15, set: ci & 0xffff, gen: ci >>> 16, count: tt & 7, proj: !!(tt & 256),
        border: (au === 4 ? 1 : 0) | (av === 4 ? 2 : 0), once: (au === 5 ? 1 : 0) | (av === 5 ? 2 : 0) });
    }
    return out;
  }
  function makeKey(fvf, points) {
    const lay = fvfLayout(fvf); if (!lay) return null;
    const pj = S.XF + 16, persp = !(sf[pj + 3] === 0 && sf[pj + 7] === 0 && sf[pj + 11] === 0);
    const lit = !lay.tl && !!st[RS.LIGHTING], cv = !!st[RS.COLORVERTEX], lights = [];
    if (lit) for (let i = 0; i < 8; i++) if (st[S.LON] >> i & 1) { const t = st[S.LIGHT + i * 26]; lights.push([i, t === 1 || t === 2 ? t : 3]); }
    let fog = 0, fogMode = 0;
    if (st[RS.FOG]) {
      const tb = st[RS.FOGTABLE], vx = st[RS.FOGVERTEX];
      if (tb) { fog = 3; fogMode = tb; } else if (vx && !lay.tl) { fog = 2; fogMode = vx; } else if (lay.specular >= 0) fog = 1; else if (!lay.tl) { fog = 2; fogMode = 3; }
    }
    const k = { lay, persp, lit, lights, flat: st[RS.SHADE] === 1, normalize: !!st[RS.NORMALIZE], localViewer: !!st[RS.LOCALVIEWER], spec: !!st[RS.SPEC], src: cv ? [st[RS.DIFSRC], st[RS.SPECSRC], st[RS.AMBSRC], st[RS.EMISRC]] : [0, 0, 0, 0],
      fog, fogMode, rangeFog: !!st[RS.RANGEFOG], clip: st[RS.CLIPEN] & 63, afunc: st[RS.ATEST] ? st[RS.AFUNC] || 8 : 0, points, sprite: points && !!st[RS.PSPRITE], pscale: points && !!st[RS.PSCALE], stages: stages() };
    k.id = [fvf, persp, lit, lights.join(';'), k.flat, k.normalize, k.localViewer, k.spec, k.src, fog, fogMode, k.rangeFog, k.clip, k.afunc, points, k.sprite, k.pscale, k.stages.map((t) => [t.i, t.tex, t.signed, t.cop, t.aop, t.k, t.res, t.set, t.gen, t.count, t.proj, t.border, t.once].join()).join(';')].join('|');
    return k;
  }

  /* D3D 矩陣（列向量、列主序）原樣交給 GLSL（欄主序），M*v 就等於 v*M */
  const fresh = (p, g) => { if (p.v[g] === ver[g]) return false; p.v[g] = ver[g]; return true; };
  const lgt = new Float32Array(56 * 4);
  function uniforms(p, k) {
    const u = p.u;
    if (fresh(p, 'xf')) {
      for (const [n, i] of [['uW', 2], ['uV', 0], ['uP', 1]]) if (u[n]) gl.uniformMatrix4fv(u[n], false, sf.subarray(S.XF + i * 16, S.XF + i * 16 + 16));
      if (u.uT) gl.uniformMatrix4fv(u.uT, false, sf.subarray(S.XF + 96, S.XF + 224));
    }
    if (fresh(p, 'vp')) { if (u.uVp) gl.uniform4f(u.uVp, st[S.VP], st[S.VP + 1], st[S.VP + 2] || 1, st[S.VP + 3] || 1); }
    if (u.uRt && (p.rw !== cur.w || p.rh !== cur.h)) { gl.uniform2f(u.uRt, p.rw = cur.w, p.rh = cur.h); }
    if (fresh(p, 'mat') && u.uMat) { const m = new Float32Array(20); m.set(sf.subarray(S.MAT, S.MAT + 17)); gl.uniform4fv(u.uMat, m); }
    if (u.uClip && fresh(p, 'clip')) gl.uniform4fv(u.uClip, sf.subarray(S.CLIP, S.CLIP + 24));
    if (u.uL && (p.v.lx !== ver.xf || p.v.light !== ver.light)) {   // 燈光換到視角座標
      p.v.lx = ver.xf; p.v.light = ver.light; const m = sf.subarray(S.XF, S.XF + 16);
      for (let i = 0; i < 8; i++) {
        const L = S.LIGHT + i * 26, o = i * 28; for (let j = 0; j < 12; j++) lgt[o + j] = sf[L + 1 + j];
        const x = sf[L + 13], y = sf[L + 14], z = sf[L + 15], dx = sf[L + 16], dy = sf[L + 17], dz = sf[L + 18], d = [0, 0, 0];
        for (let j = 0; j < 3; j++) { lgt[o + 12 + j] = x * m[j] + y * m[4 + j] + z * m[8 + j] + m[12 + j]; d[j] = dx * m[j] + dy * m[4 + j] + dz * m[8 + j]; }
        const n = Math.hypot(...d) || 1; lgt[o + 15] = sf[L + 19] > 0 ? sf[L + 19] : 1e30; for (let j = 0; j < 3; j++) lgt[o + 16 + j] = d[j] / n; lgt[o + 19] = sf[L + 20] || 1;
        lgt[o + 20] = sf[L + 21]; lgt[o + 21] = sf[L + 22]; lgt[o + 22] = sf[L + 23]; if (!(lgt[o + 20] || lgt[o + 21] || lgt[o + 22])) lgt[o + 20] = 1;
        lgt[o + 24] = Math.cos(sf[L + 24] / 2); lgt[o + 25] = Math.cos(sf[L + 25] / 2);
      }
      gl.uniform4fv(u.uL, lgt);
    }
    if (fresh(p, 'rs')) {
      if (u.uAmb) gl.uniform4fv(u.uAmb, rgba(st[RS.AMBIENT])); if (u.uTF) gl.uniform4fv(u.uTF, rgba(st[RS.TFACTOR]));
      if (u.uFogC) gl.uniform4fv(u.uFogC, rgba(st[RS.FOGCOLOR])); if (u.uFogP) gl.uniform4f(u.uFogP, sf[RS.FOGSTART], sf[RS.FOGEND], sf[RS.FOGDENS], 0);
      if (u.uARef) gl.uniform1f(u.uARef, st[RS.AREF] & 255);
      if (u.uBias) gl.uniform1f(u.uBias, sf[RS.DEPTHBIAS] - (st[RS.ZBIAS] <= 16 ? st[RS.ZBIAS] : 0) * 2e-5);
      if (u.uPs) gl.uniform4f(u.uPs, sf[RS.PSIZE], sf[RS.PA] || (st[RS.PB] || st[RS.PC] ? 0 : 1), sf[RS.PB], sf[RS.PC]);
    }
    if (fresh(p, 'tss')) {
      if (u.uBump) { const m = new Float32Array(32); for (let i = 0; i < 8; i++) for (let j = 0; j < 4; j++) m[i * 4 + j] = sf[S.TSS + i * 32 + 7 + j]; gl.uniform4fv(u.uBump, m); }
      if (u.uBorder) { const m = new Float32Array(32); for (let i = 0; i < 8; i++) m.set(rgba(st[S.TSS + i * 32 + 15]), i * 4); gl.uniform4fv(u.uBorder, m); }
    }
  }
  const CMP = [0x207, 0x200, 0x201, 0x202, 0x203, 0x204, 0x205, 0x206, 0x207], SOP = [0x1E00, 0x1E00, 0, 0x1E01, 0x1E02, 0x1E03, 0x150A, 0x8507, 0x8508];
  const BF = [1, 0, 1, 0x300, 0x301, 0x302, 0x303, 0x304, 0x305, 0x306, 0x307, 0x308, 0x302, 0x303, 0x8001, 0x8002], BO = [0x8006, 0x8006, 0x800A, 0x800B, 0x8007, 0x8008];
  const cap = (c, on) => (on ? gl.enable(c) : gl.disable(c));
  const dv = { };
  function fixed() {   // 固定功能狀態
    if (dv.rs === ver.rs && dv.vp === ver.vp && dv.sc === ver.sc && dv.fbo === cur.fbo && dv.op === opaque) return;
    dv.rs = ver.rs; dv.vp = ver.vp; dv.sc = ver.sc; dv.fbo = cur.fbo; dv.op = opaque;
    cap(gl.DEPTH_TEST, st[RS.ZENABLE]); if (st[RS.ZENABLE]) gl.depthFunc(CMP[st[RS.ZFUNC]] || 0x203); gl.depthMask(!!st[RS.ZWRITE]);
    cap(gl.BLEND, st[RS.BLEND]);
    if (st[RS.BLEND]) {
      const f = (x) => BF[x] === undefined ? 1 : BF[x]; let s = st[RS.SRC], d = st[RS.DST]; if (s === 12) d = 6; else if (s === 13) d = 5;
      const sep = st[RS.SEPALPHA]; gl.blendFuncSeparate(f(s), f(d), sep ? f(st[RS.SRCA]) : f(s), sep ? f(st[RS.DSTA]) : f(d));
      const e = BO[st[RS.BLENDOP]] || 0x8006; gl.blendEquationSeparate(e, sep ? BO[st[RS.OPA]] || 0x8006 : e);
      blendC.set(rgba(st[RS.BLENDFACTOR])); gl.blendColor(...blendC);
    }
    const c = st[RS.CULL]; cap(gl.CULL_FACE, c === 2 || c === 3); if (c === 2 || c === 3) { gl.frontFace(gl.CCW); gl.cullFace(c === 3 ? gl.BACK : gl.FRONT); }   // 畫面上順時針＝離屏緩衝的逆時針
    const w = st[RS.CWRITE]; gl.colorMask(!!(w & 1), !!(w & 2), !!(w & 4), !!(w & 8) && !opaque);
    cap(gl.STENCIL_TEST, st[RS.STEN]);
    if (st[RS.STEN]) {
      const face = (F, fn, a, b, d) => { gl.stencilFuncSeparate(F, CMP[st[fn]] || 0x207, st[RS.SREF] & 255, st[RS.SMASK]); gl.stencilOpSeparate(F, SOP[st[a]] ?? 0x1E00, SOP[st[b]] ?? 0x1E00, SOP[st[d]] ?? 0x1E00); };
      gl.frontFace(gl.CCW); gl.stencilMask(st[RS.SWMASK] & 255);
      if (st[RS.TWOSIDED]) { face(gl.FRONT, RS.SFUNC, RS.SFAIL, RS.SZFAIL, RS.SPASS); face(gl.BACK, RS.CFUNC, RS.CFAIL, RS.CZFAIL, RS.CPASS); } else face(gl.FRONT_AND_BACK, RS.SFUNC, RS.SFAIL, RS.SZFAIL, RS.SPASS);
    }
    const sl = sf[RS.SLOPEBIAS]; cap(gl.POLYGON_OFFSET_FILL, sl); if (sl) gl.polygonOffset(sl, 0);
    cap(gl.SCISSOR_TEST, st[RS.SCISSOR]); if (st[RS.SCISSOR]) { const x = st[S.SC] | 0, y = st[S.SC + 1] | 0; gl.scissor(x, y, Math.max(0, (st[S.SC + 2] | 0) - x), Math.max(0, (st[S.SC + 3] | 0) - y)); }
  }
  function sampler(b, levels, signed) {
    const wrap = (m) => (m === 2 ? gl.MIRRORED_REPEAT : m === 3 || m === 4 || m === 5 ? gl.CLAMP_TO_EDGE : gl.REPEAT);
    const wu = wrap(st[b + 13]), wv = wrap(st[b + 14]), mag = st[b + 16] >= 2, min = st[b + 17] >= 2, mip = levels > 1 ? st[b + 18] : 0, id = [wu, wv, mag, min, mip].join();
    let s = samplers.get(id); if (s) return s;
    s = gl.createSampler(); gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, wu); gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, wv); gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag ? gl.LINEAR : gl.NEAREST);
    gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, mip >= 2 ? (min ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR) : mip === 1 ? (min ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST) : min ? gl.LINEAR : gl.NEAREST);
    samplers.set(id, s); return s;
  }
  function attribs(buf, k, stride, base) {
    const L = k.lay, id = [stride, base, k.fvf].join(); if (bound === id && attribs.buf === buf) return; bound = id; attribs.buf = buf;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const on = (loc, off, n, type, norm, d) => { if (off < 0) { gl.disableVertexAttribArray(loc); gl.vertexAttrib4f(loc, ...d); } else { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, type, norm, stride, base + off); } };
    on(0, 0, L.tl ? 4 : 3, gl.FLOAT, false); on(1, L.normal, 3, gl.FLOAT, false, [0, 0, 0, 1]); on(2, L.psize, 1, gl.FLOAT, false, [1, 0, 0, 1]);
    on(3, L.diffuse, 4, gl.UNSIGNED_BYTE, true, [1, 1, 1, 1]); on(4, L.specular, 4, gl.UNSIGNED_BYTE, true, [0, 0, 0, 0]);
    for (let i = 0; i < 8; i++) on(5 + i, L.tex[i] ? L.tex[i][0] : -1, L.tex[i] ? L.tex[i][1] : 2, gl.FLOAT, false, [0, 0, 0, 1]);
  }
  function flush() {
    const d = pend; if (!d) return; pend = null;
    if (!inn) { vn = 0; return; }
    const k = d.k; let p = programs.get(k.id); if (!p) programs.set(k.id, p = build(k));
    gl.bindVertexArray(vao); if (prog !== p) { gl.useProgram(p.p); prog = p; }
    uniforms(p, k); fixed();
    const vp = S.VP; if (k.lay.tl) { gl.viewport(0, 0, cur.w, cur.h); gl.depthRange(0, 1); } else { gl.viewport(st[vp] | 0, st[vp + 1] | 0, st[vp + 2], st[vp + 3]); const a = sf[vp + 4], b = sf[vp + 5]; if (b > a || (b === a && a > 0)) gl.depthRange(a, b); else gl.depthRange(0, 1); }
    for (const t of k.stages) if (t.tex) {
      const x = textures.get(st[S.TEX + t.i]) || { t: dummy, levels: 1 }; gl.activeTexture(gl.TEXTURE0 + t.i); gl.bindTexture(gl.TEXTURE_2D, x.t); gl.bindSampler(t.i, sampler(S.TSS + t.i * 32, x.levels));
    }
    attribs(d.buf || stream, k, d.stride, d.base);
    if (!d.buf) { gl.bindBuffer(gl.ARRAY_BUFFER, stream); gl.bufferData(gl.ARRAY_BUFFER, vb.subarray(0, vn), gl.STREAM_DRAW); stats.d3dVertexBytes += vn; }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.subarray(0, inn), gl.STREAM_DRAW);
    gl.drawElements(d.mode, inn, gl.UNSIGNED_INT, 0);
    stats.draws++; stats.d3dBatches++; vn = 0; inn = 0;
  }
  const upd = (o, n) => {   // 狀態變了：把範圍內的群組標成新版
    const hit = (a, b) => o < b && o + n > a;
    if (hit(S.RS, S.TSS)) ver.rs++; if (hit(S.TSS, S.XF)) ver.tss++; if (hit(S.XF, S.VP)) ver.xf++; if (hit(S.VP, S.MAT)) ver.vp++; if (hit(S.MAT, S.LIGHT)) ver.mat++;
    if (hit(S.LIGHT, S.CLIP)) ver.light++; if (hit(S.CLIP, S.SC)) ver.clip++; if (hit(S.SC, S.SC + 4)) ver.sc++; if (hit(S.TEX, S.END)) ver.tex++;
  };

  /* 圖元 → 三角形／線／點的索引。D3D 平面著色取第一點，WebGL 取最後一點，所以三角形轉一格（繞向不變） */
  function primitives(type, count, get, base) {
    const need = type === 1 ? count : count * 6; if (inn + need > idx.length) { const o = idx; idx = new Uint32Array((inn + need) * 2); idx.set(o.subarray(0, inn)); }
    let n = inn; const fill = st[RS.FILL];
    if (type === 1) for (let i = 0; i < count; i++) idx[n++] = get(i) - base;
    else if (type === 2) for (let i = 0; i < count; i++) { idx[n++] = get(i * 2 + 1) - base; idx[n++] = get(i * 2) - base; }
    else if (type === 3) for (let i = 0; i < count; i++) { idx[n++] = get(i + 1) - base; idx[n++] = get(i) - base; }
    else for (let i = 0; i < count; i++) {
      let a, b, c;
      if (type === 4) { a = get(i * 3); b = get(i * 3 + 1); c = get(i * 3 + 2); } else if (type === 5) { a = get(i); b = get(i + 1 + (i & 1)); c = get(i + 2 - (i & 1)); } else { a = get(i + 1); b = get(i + 2); c = get(0); }
      a -= base; b -= base; c -= base;
      if (fill === 2) { idx[n++] = b; idx[n++] = a; idx[n++] = c; idx[n++] = b; idx[n++] = a; idx[n++] = c; }
      else if (fill === 1) { idx[n++] = a; idx[n++] = b; idx[n++] = c; } else { idx[n++] = b; idx[n++] = c; idx[n++] = a; }
    }
    inn = n;
  }
  function draw(u, p, mem, base) {
    const type = u[p + 1], count = u[p + 2], vptr = u[p + 3], stride = u[p + 4], iptr = u[p + 5], isz = u[p + 6], fvf = u[p + 7], bid = u[p + 8], bver = u[p + 9], bptr = u[p + 10], blen = u[p + 11];
    if (type < 1 || type > 6 || count > 0x1000000) return false;
    const nv = type === 1 ? count : type === 2 ? count * 2 : type === 3 ? count + 1 : type === 4 ? count * 3 : count + 2;
    const fill = type >= 4 ? st[RS.FILL] : 3, points = type === 1 || fill === 1, mode = points ? gl.POINTS : type < 4 || fill === 2 ? gl.LINES : gl.TRIANGLES;
    const sk = [ver.rs, ver.tss, ver.xf, ver.vp, ver.mat, ver.light, ver.clip, ver.sc, ver.tex, fvf, points].join();
    if (sk !== stagesKey) { flush(); stagesKey = sk; key = makeKey(fvf, points); if (key) key.fvf = fvf; }
    if (!key) return true;   // 沒有位置的 FVF：什麼都不畫
    let lo = 0, hi = nv - 1, ix = null;
    if (iptr) { ix = isz === 4 ? new Uint32Array(mem, base + iptr, nv) : (iptr & 1) ? new Uint16Array(new Uint8Array(mem, base + iptr, nv * 2).slice().buffer) : new Uint16Array(mem, base + iptr, nv); lo = 0xffffffff; hi = 0; for (let i = 0; i < nv; i++) { const v = ix[i]; if (v < lo) lo = v; if (v > hi) hi = v; } }
    const n = hi - lo + 1; if (base + vptr + (hi + 1) * stride > mem.byteLength) return false;
    if (stride < key.lay.size || (stride & 3)) return stride ? true : false;
    // 內容連續兩次沒變的頂點緩衝：整個留在顯示卡
    let buf = null, off = 0;
    if (bid && blen <= 1 << 26) {
      let b = vbos.get(bid); if (!b) vbos.set(bid, b = { ver: -1, seen: -1, buf: null });
      if (b.buf && b.ver === bver) { buf = b.buf; stats.d3dVboHits++; }
      else if (b.seen === bver) { flush(); if (!b.buf) b.buf = gl.createBuffer(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, b.buf); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(mem, base + bptr, blen).slice(), gl.STATIC_DRAW); bound = ''; b.ver = bver; buf = b.buf; }
      b.seen = bver; off = vptr - bptr;
      if (buf && (off < 0 || off % 4)) buf = null;
    }
    if (pend && (pend.buf !== buf || pend.stride !== stride || pend.mode !== mode || pend.base !== (buf ? off : 0) || inn > 60000)) flush();
    if (!pend) pend = { k: key, buf, stride, mode, base: buf ? off : 0 };
    const get = ix ? (i) => ix[i] : (i) => i;
    if (buf) primitives(type, count, get, 0);
    else {
      const bytes = n * stride; if (vn + bytes > vb.length) { const o = vb; vb = new Uint8Array((vn + bytes) * 2); vb.set(o.subarray(0, vn)); }
      vb.set(new Uint8Array(mem, base + vptr + lo * stride, bytes), vn); primitives(type, count, get, lo - vn / stride); vn += bytes;
    }
    const tris = type >= 4 ? count : 0; stats.triangles += tris; stats.d3dDraws++;
    if (!key.lay.tl && key.persp) { stats.tri3d += tris; if (key.stages.some((t) => t.tex)) stats.tri3dTex += tris; }
    return true;
  }
  function clear(u, f, p) {
    flush(); const flags = u[p + 1], c = rgba(u[p + 2]), n = u[p + 5], v = S.VP;
    const x0 = Math.max(0, st[v] | 0), y0 = Math.max(0, st[v + 1] | 0), x1 = Math.min(cur.w, (st[v] | 0) + st[v + 2]), y1 = Math.min(cur.h, (st[v + 1] | 0) + st[v + 3]);
    dv.rs = 0; gl.colorMask(true, true, true, true); gl.depthMask(true); gl.stencilMask(255); gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(c[0], c[1], c[2], opaque ? 1 : c[3]); gl.clearDepth(f[p + 3]); gl.clearStencil(u[p + 4] & 255);
    const bits = (flags & 1 ? gl.COLOR_BUFFER_BIT : 0) | (flags & 2 ? gl.DEPTH_BUFFER_BIT : 0) | (flags & 4 ? gl.STENCIL_BUFFER_BIT : 0);
    for (let i = 0; i < (n || 1); i++) {
      const q = p + 6 + i * 4, a = n ? Math.max(x0, u[q] | 0) : x0, b = n ? Math.max(y0, u[q + 1] | 0) : y0, r = n ? Math.min(x1, u[q + 2] | 0) : x1, s = n ? Math.min(y1, u[q + 3] | 0) : y1;
      if (r > a && s > b) { gl.scissor(a, b, r - a, s - b); gl.clear(bits); }
    }
    stats.clears++;
  }
  function newTex(id, w, h, levels, signed) {
    let t = textures.get(id);
    if (t && t.w === w && t.h === h && t.levels === levels && t.signed === signed) { gl.bindTexture(gl.TEXTURE_2D, t.t); return t; }
    if (t) gl.deleteTexture(t.t);
    t = { t: gl.createTexture(), w, h, levels, signed }; textures.set(id, t); ver.tex++;
    gl.bindTexture(gl.TEXTURE_2D, t.t); gl.texStorage2D(gl.TEXTURE_2D, levels, signed ? gl.RG8_SNORM : gl.RGBA8, w, h); return t;
  }
  function upload(u, p, mem, base) {
    flush(); const lv = u[p + 2], f = u[p + 3], w = u[p + 4], h = u[p + 5], pitch = u[p + 8], size = pitch * u[p + 9], b = new Uint8Array(mem, base + u[p + 7], size).slice(), signed = f === 60;
    gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null);
    const max = Math.floor(Math.log2(Math.max(w << lv, h << lv))) + 1;   // 第 0 層先到，層數由它決定
    if (lv === 0) newTex(u[p + 1], w, h, Math.min(u[p + 6], max), signed); else { const t = textures.get(u[p + 1]); if (!t || lv >= t.levels) return; gl.bindTexture(gl.TEXTURE_2D, t.t); }
    if (signed) gl.texSubImage2D(gl.TEXTURE_2D, lv, 0, 0, w, h, gl.RG, gl.BYTE, new Int8Array(b.buffer));
    else gl.texSubImage2D(gl.TEXTURE_2D, lv, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, decode(f, b, w, h, f === 40 || f === 41 ? new Uint32Array(mem, base + u[p + 10], 256) : null));
    stats.uploads++; stats.uploadPixels += w * h;
  }
  const dims = (t, lv) => [Math.max(1, t.w >> lv), Math.max(1, t.h >> lv)];
  return {
    flush,
    /** 即時存檔：g＝gl_state.js。頂點緩衝不存（客體記憶體還有一份，讀檔後照新的重傳） */
    saveState(g) {
      flush(); const tex = [...textures].map(([id, t]) => ({ id, w: t.w, h: t.h, levels: t.levels, signed: t.signed, data: Array.from({ length: t.levels }, (_, lv) => g.readTexture(t.t, lv, ...dims(t, lv), t.signed)) }));
      return { st: st.slice(), opaque, tex };
    },
    loadState(d) {
      pend = null; inn = 0; vn = 0; for (const t of textures.values()) gl.deleteTexture(t.t); textures.clear(); for (const b of vbos.values()) if (b.buf) gl.deleteBuffer(b.buf); vbos.clear();
      st.set(d.st); opaque = d.opaque; stagesKey = null; key = null; prog = null; bound = ''; for (const k in ver) ver[k]++;
      gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null);
      for (const x of d.tex) { const t = newTex(x.id, x.w, x.h, x.levels, x.signed); x.data.forEach((b, lv) => { const [w, h] = dims(t, lv); if (x.signed) gl.texSubImage2D(gl.TEXTURE_2D, lv, 0, 0, w, h, gl.RG, gl.BYTE, new Int8Array(b.slice().buffer)); else gl.texSubImage2D(gl.TEXTURE_2D, lv, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b); }); }
    },
    /** gl_forward 換到這裡（或換畫面緩衝）時呼叫 */
    enter(t) { cur = t; prog = null; bound = ''; dv.rs = 0; },
    leave() { flush(); for (let i = 0; i < 8; i++) gl.bindSampler(i, null); gl.activeTexture(gl.TEXTURE0); gl.stencilMask(255); gl.disable(gl.STENCIL_TEST); gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthRange(0, 1); gl.disable(gl.CULL_FACE); },
    /** 執行一個指令，回傳它的字數；0＝不認得或出錯 */
    exec(u, f, p, mem, base, core) {
      switch (u[p]) {
        case 10: { const o = u[p + 1], n = u[p + 2]; if (o + n > 1024) return 0; flush(); st.set(u.subarray(p + 3, p + 3 + n), o); upd(o, n); return 3 + n; }
        case 11: return draw(u, p, mem, base) ? 12 : 0;
        case 12: clear(u, f, p); return 6 + u[p + 5] * 4;
        case 13: upload(u, p, mem, base); return 11;
        case 14: { const t = textures.get(u[p + 1]); if (t) { flush(); gl.deleteTexture(t.t); textures.delete(u[p + 1]); ver.tex++; } return 2; }
        case 15: {
          flush(); const s = core.find(u[p + 2]); gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); newTex(u[p + 1], u[p + 3], u[p + 4], 1, false);
          if (s) { gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, Math.min(s.w, u[p + 3]), Math.min(s.h, u[p + 4])); gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo); } return 5;
        }
        case 16: {   // 客體自己寫過畫面：經暫存貼圖搬進畫面緩衝
          flush(); const w = cur.w, h = cur.h, px = decode(opaque ? 22 : 21, new Uint8Array(mem, base + core.fb, w * h * 4), w, h), t = gl.createTexture(), fb = gl.createFramebuffer();
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); dv.rs = 0;
          gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo); gl.deleteFramebuffer(fb); gl.deleteTexture(t); stats.fbUploads = (stats.fbUploads || 0) + 1; return 1;
        }
        case 17: { const b = vbos.get(u[p + 1]); if (b) { if (b.buf) { flush(); gl.deleteBuffer(b.buf); bound = ''; } vbos.delete(u[p + 1]); } return 2; }
        case 19: if (opaque !== !!u[p + 1]) { flush(); opaque = !!u[p + 1]; } return 2;
        default: return 0;
      }
    },
  };
}

module.exports = { createD3d, fvfLayout, decode, vertexSrc, fragmentSrc, D3D_MAGIC, D3D_FLAG, S };
