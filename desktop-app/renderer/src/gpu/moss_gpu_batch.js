'use strict';
// MOSS 的批次版 GPU 路徑：權重只上傳一次，前文快取（K/V）留在顯示卡上，一步要做的所有運算排進同一個指令緩衝區，
// 只在 CPU 真的要看結果時讀回一次。取代「每個小運算各自上傳、送出、等讀回」的做法（moss_gpu.js，一步 121 次往返、一幀取樣 1445 次）。
// 介面：createDecoder(dev, model, maxLen) → { step(ids, pos, read), prefill(ids, rows, onProgress), destroy() }
//       createSampler(dev, model) → { sampleFrame(hidden, seen, uAssistant, uAudio), destroy() }
const M = require('./moss_decoder.js');
const MS = require('./moss_sampling.js');
const G = require('./moss_gpu.js');

const D = M.D, FF = M.FF, ROW = 17;
const USAGE = { MAP_READ: 0x0001, COPY_SRC: 0x0004, COPY_DST: 0x0008, UNIFORM: 0x0040, STORAGE: 0x0080 };

// y = x·W + b，一個 invocation 算相鄰的 4 個輸出（W 列優先，相鄰輸出在記憶體裡相鄰，一次讀一個 vec4）。
// 量過 4×4 小塊的排法（讀取連續）：在 GT 720 上反而慢一倍，所以用這個。
const WGSL_LINEAR4 = `
struct P { K: u32, N4: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> w: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> y: array<vec4<f32>>;
@group(0) @binding(4) var<uniform> p: P;
// @kernel moss_linear4
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = gid.x;
  if (n >= p.N4) { return; }
  var acc: vec4<f32> = b[n];
  for (var k: u32 = 0u; k < p.K / 4u; k = k + 1u) {
    let xv = x[k];
    let o = 4u * k * p.N4 + n;
    acc += xv.x * w[o] + xv.y * w[o + p.N4] + xv.z * w[o + 2u * p.N4] + xv.w * w[o + 3u * p.N4];
  }
  y[n] = acc;
}
`;
// 把 qkv 拆開：q、k 做 RoPE，k、v 直接寫進前文快取的第 pos 列
const WGSL_ROPE_KV = `
struct P { pos: f32, theta: f32, HD: u32, npairs: u32, off: u32, D: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<storage, read> qkv: array<f32>;
@group(0) @binding(1) var<storage, read_write> q: array<f32>;
@group(0) @binding(2) var<storage, read_write> kc: array<f32>;
@group(0) @binding(3) var<storage, read_write> vc: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
// @kernel moss_rope_kv
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i0 = gid.x;
  if (i0 >= p.npairs) { return; }
  let half = p.HD / 2u;
  let h = i0 / half;
  let i = i0 % half;
  let b = h * p.HD + 2u * i;
  let f = p.pos * pow(p.theta, -f32(2u * i) / f32(p.HD));
  let c = cos(f);
  let s = sin(f);
  let qe = qkv[b]; let qo = qkv[b + 1u];
  q[b] = qe * c - qo * s;
  q[b + 1u] = qo * c + qe * s;
  let ke = qkv[p.D + b]; let ko = qkv[p.D + b + 1u];
  kc[p.off + b] = ke * c - ko * s;
  kc[p.off + b + 1u] = ko * c + ke * s;
  vc[p.off + b] = qkv[2u * p.D + b];
  vc[p.off + b + 1u] = qkv[2u * p.D + b + 1u];
}
`;
const WGSL_ADD = `
struct P { n: u32, p0: u32, p1: u32, p2: u32 }
@group(0) @binding(0) var<storage, read> a: array<f32>;
@group(0) @binding(1) var<storage, read_write> x: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
// @kernel moss_add
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= p.n) { return; }
  x[i] = x[i] + a[i];
}
`;

// ── 整段預填：一次處理 BLOCK 列。讀提示時所有列一開始就知道，不必逐列算；逐列算每一列都要把全部權重重讀一遍。
// 區塊內的排法：每 4 列一組，同一個特徵的 4 列放在同一個 vec4：index = 組 × 特徵數 + 特徵。
const BLOCK = 32, GROUPS = BLOCK / 4;
// 線性層：一個 invocation 算 4 個輸出 × 8 列，每個權重 vec4 只讀一次就給 8 列用；
// 輸入一次搬 CHUNK 個特徵到工作群組共享記憶體，64 個執行緒共用（舊顯示卡每個執行緒各自讀儲存緩衝區很慢）
const WGSL_LINEAR_BLOCK = `
struct P { K: u32, N4: u32, N: u32, p0: u32 }
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> w: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> y: array<vec4<f32>>;
@group(0) @binding(4) var<uniform> p: P;
const CHUNK: u32 = 256u;
var<workgroup> sa: array<vec4<f32>, 256>;
var<workgroup> sb: array<vec4<f32>, 256>;
// @kernel moss_linear_block
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  let n = gid.x;
  let live = n < p.N4;
  let ga = 2u * wg.y * p.K;
  let gb = ga + p.K;
  var bias = vec4<f32>(0.0);
  if (live) { bias = b[n]; }
  var a0 = vec4<f32>(bias.x); var a1 = vec4<f32>(bias.y); var a2 = vec4<f32>(bias.z); var a3 = vec4<f32>(bias.w);
  var c0 = a0; var c1 = a1; var c2 = a2; var c3 = a3;
  // 迴圈次數寫死成 K（每種 K 各建一份管線；K 都是 CHUNK 的倍數）：屏障要在一致的控制流裡
  for (var k0: u32 = 0u; k0 < KMAX; k0 = k0 + CHUNK) {
    workgroupBarrier();
    for (var i: u32 = li; i < CHUNK; i = i + 64u) { sa[i] = x[ga + k0 + i]; sb[i] = x[gb + k0 + i]; }
    workgroupBarrier();
    if (live) {
      for (var j: u32 = 0u; j < CHUNK; j = j + 1u) {
        let wv = w[(k0 + j) * p.N4 + n];
        let xa = sa[j];
        let xb = sb[j];
        a0 += wv.x * xa; a1 += wv.y * xa; a2 += wv.z * xa; a3 += wv.w * xa;
        c0 += wv.x * xb; c1 += wv.y * xb; c2 += wv.z * xb; c3 += wv.w * xb;
      }
    }
  }
  if (!live) { return; }
  let oa = 2u * wg.y * p.N + 4u * n;
  let ob = oa + p.N;
  if (4u * n < p.N) { y[oa] = a0; y[ob] = c0; }
  if (4u * n + 1u < p.N) { y[oa + 1u] = a1; y[ob + 1u] = c1; }
  if (4u * n + 2u < p.N) { y[oa + 2u] = a2; y[ob + 2u] = c2; }
  if (4u * n + 3u < p.N) { y[oa + 3u] = a3; y[ob + 3u] = c3; }
}
`;
// q、k 做 RoPE；q 改排成逐列（注意力用），k、v 寫進前文快取（和逐列解碼共用同一份）
const WGSL_ROPE_KV_BLOCK = `
struct P { pos0: u32, rows: u32, HD: u32, npairs: u32, theta: f32, D: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<storage, read> qkv: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> q: array<f32>;
@group(0) @binding(2) var<storage, read_write> kc: array<f32>;
@group(0) @binding(3) var<storage, read_write> vc: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
// @kernel moss_rope_kv_block
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i0 = gid.x;
  let r = gid.y;
  if (i0 >= p.npairs || r >= p.rows) { return; }
  let half = p.HD / 2u;
  let h = i0 / half;
  let i = i0 % half;
  let b = h * p.HD + 2u * i;
  let base = (r / 4u) * 3u * p.D;
  let lane = r % 4u;
  let pos = p.pos0 + r;
  let f = f32(pos) * pow(p.theta, -f32(2u * i) / f32(p.HD));
  let c = cos(f);
  let s = sin(f);
  let qe = qkv[base + b][lane]; let qo = qkv[base + b + 1u][lane];
  q[r * p.D + b] = qe * c - qo * s;
  q[r * p.D + b + 1u] = qo * c + qe * s;
  let ke = qkv[base + p.D + b][lane]; let ko = qkv[base + p.D + b + 1u][lane];
  let off = pos * p.D + b;
  kc[off] = ke * c - ko * s;
  kc[off + 1u] = ko * c + ke * s;
  vc[off] = qkv[base + 2u * p.D + b][lane];
  vc[off + 1u] = qkv[base + 2u * p.D + b + 1u][lane];
}
`;
// 因果注意力：一個 invocation 算一列的一個頭，64 個一組（一組只放 1 個的話，顯示卡同組其他執行緒全部閒置）；一次讀 4 個數。
// STORE 決定輸出排法：整段預填寫回區塊排法，逐列寫成一般陣列。
const attnShader = (store) => `
struct A { pos0: u32, rows: u32, H: u32, HD: u32, scale: f32, p0: u32, p1: u32, p2: u32 }
@group(0) @binding(0) var<storage, read> q: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> kc: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vc: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> o: array<f32>;
@group(0) @binding(4) var<uniform> a: A;
// @kernel moss_attn_block
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= a.H * a.rows) { return; }
  let h = i % a.H;
  let r = i / a.H;
  let D4 = a.H * a.HD / 4u;
  let L = a.pos0 + r + 1u;
  let ho = h * 16u;
  var qv: array<vec4<f32>, 16>;
  for (var d: u32 = 0u; d < 16u; d = d + 1u) { qv[d] = q[r * D4 + ho + d]; }
  var acc: array<vec4<f32>, 16>;
  var mx: f32 = -3.0e38;
  var sum: f32 = 0.0;
  // 單趟：遇到更大的值就把已累積的部分按比例縮小（key 只要讀一次）
  for (var j: u32 = 0u; j < L; j = j + 1u) {
    var t = vec4<f32>(0.0);
    for (var d: u32 = 0u; d < 16u; d = d + 1u) { t += qv[d] * kc[j * D4 + ho + d]; }
    let s = (t.x + t.y + t.z + t.w) * a.scale;
    if (s > mx) {
      let shrink = exp(mx - s);
      mx = s;
      sum = sum * shrink;
      for (var d: u32 = 0u; d < 16u; d = d + 1u) { acc[d] = acc[d] * shrink; }
    }
    let e = exp(s - mx);
    sum = sum + e;
    for (var d: u32 = 0u; d < 16u; d = d + 1u) { acc[d] += e * vc[j * D4 + ho + d]; }
  }
  for (var d: u32 = 0u; d < 16u; d = d + 1u) {
    let v = acc[d] / sum;
    for (var c: u32 = 0u; c < 4u; c = c + 1u) { ${store} }
  }
}
`;
const WGSL_ATTN_BLOCK = attnShader('o[((r / 4u) * a.H * a.HD + h * a.HD + 4u * d + c) * 4u + r % 4u] = v[c];');
const WGSL_ATTN_ONE = attnShader('o[h * a.HD + 4u * d + c] = v[c];');

// LayerNorm：一組 64 個執行緒分攤特徵、用共享記憶體加總。T 是一次處理幾列（f32＝1 列，vec4<f32>＝4 列）。
const lnShader = (T) => `
struct P { D: u32, p0: u32, p1: u32, p2: u32, eps: f32, p3: u32, p4: u32, p5: u32 }
@group(0) @binding(0) var<storage, read> x: array<${T}>;
@group(0) @binding(1) var<storage, read> w: array<f32>;
@group(0) @binding(2) var<storage, read> b: array<f32>;
@group(0) @binding(3) var<storage, read_write> y: array<${T}>;
@group(0) @binding(4) var<uniform> p: P;
var<workgroup> sh: array<${T}, 64>;
// @kernel moss_ln_block
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let base = wg.x * p.D;
  var own: array<${T}, 12>;
  var sum = ${T}(0.0);
  for (var j: u32 = 0u; j < 12u; j = j + 1u) { own[j] = x[base + li + 64u * j]; sum += own[j]; }
  sh[li] = sum;
  workgroupBarrier();
  for (var st: u32 = 32u; st > 0u; st = st >> 1u) { if (li < st) { sh[li] = sh[li] + sh[li + st]; } workgroupBarrier(); }
  let mu = sh[0] / f32(p.D);
  workgroupBarrier();
  var sq = ${T}(0.0);
  for (var j: u32 = 0u; j < 12u; j = j + 1u) { let d = own[j] - mu; sq += d * d; }
  sh[li] = sq;
  workgroupBarrier();
  for (var st: u32 = 32u; st > 0u; st = st >> 1u) { if (li < st) { sh[li] = sh[li] + sh[li + st]; } workgroupBarrier(); }
  let r = ${T}(1.0) / sqrt(sh[0] / f32(p.D) + ${T}(p.eps));
  for (var j: u32 = 0u; j < 12u; j = j + 1u) { let i = li + 64u * j; y[base + i] = (own[j] - mu) * r * w[i] + ${T}(b[i]); }
}
`;
const WGSL_LN_BLOCK = lnShader('vec4<f32>');
const WGSL_LN_ONE = lnShader('f32');

const WGSL_GELU_BLOCK = `
struct P { n: u32, p0: u32, p1: u32, p2: u32 }
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> y: array<vec4<f32>>;
@group(0) @binding(2) var<uniform> p: P;
// @kernel moss_gelu_block
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= p.n) { return; }
  let g = x[i];
  let u = clamp(0.7978846 * (g + 0.044715 * g * g * g), vec4<f32>(-15.0), vec4<f32>(15.0));
  y[i] = 0.5 * g * (vec4<f32>(1.0) + tanh(u));
}
`;
const WGSL_ADD_BLOCK = `
struct P { n: u32, p0: u32, p1: u32, p2: u32 }
@group(0) @binding(0) var<storage, read> a: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> x: array<vec4<f32>>;
@group(0) @binding(2) var<uniform> p: P;
// @kernel moss_add_block
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= p.n) { return; }
  x[i] = x[i] + a[i];
}
`;

// 一組共用的資源：管線、緩衝區、固定的 bind group
function kit(dev) {
  const bufs = [], pipes = new Map();
  const buffer = (bytes, usage) => { const b = dev.createBuffer({ size: Math.max(16, Math.ceil(bytes / 16) * 16), usage }); bufs.push(b); return b; };
  const storage = (len) => buffer(len * 4, USAGE.STORAGE | USAGE.COPY_DST | USAGE.COPY_SRC);
  const sent = new Map();   // 同一份資料只上傳一次
  const upload = (data) => { let b = sent.get(data); if (!b) { b = storage(data.length); dev.queue.writeBuffer(b, 0, data); sent.set(data, b); } return b; };
  const uniform = (vals) => { const b = buffer(G.u32Bytes(vals).byteLength, USAGE.UNIFORM | USAGE.COPY_DST); dev.queue.writeBuffer(b, 0, G.u32Bytes(vals)); return b; };
  const pipe = (code) => {
    let p = pipes.get(code);
    if (!p) { p = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code }), entryPoint: 'main' } }); pipes.set(code, p); }
    return p;
  };
  // 一個固定的派發：[管線, bind group, 工作群組數]
  const op = (code, buffers, groups) => {
    const p = pipe(code);
    return [p, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: buffers.map((b, i) => ({ binding: i, resource: { buffer: b } })) }), groups];
  };
  // 線性層：輸出長度補到 4 的倍數
  const linear = (x, W, K, N, b, y) => {
    const N4 = Math.ceil(N / 4);
    let w = W;
    if (N % 4) {
      w = new Float32Array(K * N4 * 4);
      for (let k = 0; k < K; k++) w.set(W.subarray(k * N, (k + 1) * N), k * N4 * 4);
    }
    const bias = new Float32Array(N4 * 4); if (b) bias.set(b);
    const out = y || storage(N4 * 4);
    return { out, op: op(WGSL_LINEAR4, [x, upload(w), upload(bias), out, uniform([K, N4, 0, 0])], Math.ceil(N4 / 64)) };
  };
  const layerNorm = (x, w, b, y) => op(WGSL_LN_ONE, [x, upload(w), upload(b), y, uniform([D, 0, 0, 0, { f: M.EPS }, 0, 0, 0])], 1);   // D＝768＝64×12
  const add = (a, x) => op(WGSL_ADD, [a, x, uniform([D, 0, 0, 0])], Math.ceil(D / 64));
  return { buffer, storage, upload, uniform, op, linear, layerNorm, add, destroy: () => { sent.clear(); bufs.forEach((b) => b.destroy && b.destroy()); } };
}

// 一層 Transformer（就地更新 x）的派發清單；K、V 快取是固定大小的緩衝區
function blockOps(k, x, L, kv, ropeU, attnU) {
  const h = k.storage(D), q = k.storage(D), ao = k.storage(D), h2 = k.storage(D), g = k.storage(FF);
  const qkv = k.linear(h, L.cAttnW, D, 3 * D, L.cAttnB);
  const pr = k.linear(ao, L.cProjW, D, D, L.cProjB);
  const f1 = k.linear(h2, L.fcInW, D, FF, L.fcInB);
  const f2 = k.linear(g, L.fcOutW, FF, D, L.fcOutB);
  return [
    k.layerNorm(x, L.ln1w, L.ln1b, h),
    qkv.op,
    k.op(WGSL_ROPE_KV, [qkv.out, q, kv.K, kv.V, ropeU], Math.ceil(D / 2 / 64)),
    k.op(WGSL_ATTN_ONE, [q, kv.K, kv.V, ao, attnU], 1),
    pr.op,
    k.add(pr.out, x),
    k.layerNorm(x, L.ln2w, L.ln2b, h2),
    f1.op,
    k.op(G.WGSL_GELU, [f1.out, g, k.uniform([FF, 0, 0, 0])], Math.ceil(FF / 64)),
    f2.op,
    k.add(f2.out, x),
  ];
}

// 解碼器與取樣器共用的「跑一步」：寫入這一步的輸入與位置 → 一次送出 → 需要時讀回 out
function runner(dev, k, x, ops, ropeU, attnU, outs) {
  const read = outs.map((o) => k.buffer(o.len * 4, USAGE.MAP_READ | USAGE.COPY_DST));
  return async function step(input, pos, want) {
    dev.queue.writeBuffer(x, 0, input);
    dev.queue.writeBuffer(ropeU, 0, G.u32Bytes([{ f: pos }, { f: M.THETA }, M.HD, D / 2, pos * D, D, 0, 0]));
    dev.queue.writeBuffer(attnU, 0, G.u32Bytes([pos, 1, M.H, M.HD, { f: M.SCALE }, 0, 0, 0]));
    const enc = dev.createCommandEncoder(), pass = enc.beginComputePass();
    for (const [p, bg, n] of ops) { pass.setPipeline(p); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(n); }
    pass.end();
    const w = want === undefined || want === null ? -1 : want;
    if (w >= 0) enc.copyBufferToBuffer(outs[w].buf, 0, read[w], 0, outs[w].len * 4);
    dev.queue.submit([enc.finish()]);
    if (w < 0) return null;
    await read[w].mapAsync(1);
    const res = new Float32Array(read[w].getMappedRange().slice(0));
    read[w].unmap();
    return res;
  };
}

function createDecoder(dev, model, maxLen) {
  const k = kit(dev), x = k.storage(D), ropeU = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST), attnU = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST);
  const ops = [], kvs = [];
  for (const L of model.layers) { const kv = { K: k.storage(maxLen * D), V: k.storage(maxLen * D) }; kvs.push(kv); ops.push(...blockOps(k, x, L, kv, ropeU, attnU)); }
  const hidden = k.storage(D);
  ops.push(k.layerNorm(x, model.lnFw, model.lnFb, hidden));
  const run = runner(dev, k, x, ops, ropeU, attnU, [{ buf: hidden, len: D }]);
  // 一列輸入 = 文字嵌入＋各碼本的聲音嵌入（CPU 加好再上傳）
  const embed = (ids) => {
    const v = model.wte.slice(ids[0] * D, (ids[0] + 1) * D);
    for (let c = 0; c < M.NCH; c++) {
      const id = ids[c + 1];
      if (id === M.PAD) continue;
      const tab = model.audio[c], o = id * D;
      for (let i = 0; i < D; i++) v[i] += tab[o + i];
    }
    return v;
  };
  const step = (ids, pos, want) => {
    if (pos >= maxLen) throw new Error('moss_gpu_batch：超過前文快取長度 ' + maxLen);
    return run(embed(ids), pos, want ? 0 : -1);
  };
  // 預填：一次 BLOCK 列。每個區塊送出一次並等顯示卡做完（同時回報真的做到哪裡）；只有最後一個區塊要讀回。
  const bx = k.storage(BLOCK * D), bRope = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST), bAttn = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST);
  const bRead = k.buffer(BLOCK * D * 4, USAGE.MAP_READ | USAGE.COPY_DST);
  const blockList = [];
  {
    const h = k.storage(BLOCK * D), qkv = k.storage(BLOCK * 3 * D), q = k.storage(BLOCK * D), ao = k.storage(BLOCK * D), pr = k.storage(BLOCK * D), h2 = k.storage(BLOCK * D);
    const f1 = k.storage(BLOCK * FF), g = k.storage(BLOCK * FF), f2 = k.storage(BLOCK * D);
    const ln = (from, w, bias, to) => k.op(WGSL_LN_BLOCK, [from, k.upload(w), k.upload(bias), to, k.uniform([D, 0, 0, 0, { f: M.EPS }, 0, 0, 0])], GROUPS);
    // 線性層一次做 2 組（8 列）
    const lin = (from, W, K, N, bias, to) => k.op(WGSL_LINEAR_BLOCK.replace(/KMAX/g, K + 'u'), [from, k.upload(W), k.upload(bias), to, k.uniform([K, N / 4, N, 0])], [Math.ceil(N / 4 / 64), GROUPS / 2]);
    const add = (from, to) => k.op(WGSL_ADD_BLOCK, [from, to, k.uniform([GROUPS * D, 0, 0, 0])], Math.ceil(GROUPS * D / 64));
    model.layers.forEach((L, i) => {
      blockList.push(
        ln(bx, L.ln1w, L.ln1b, h),
        lin(h, L.cAttnW, D, 3 * D, L.cAttnB, qkv),
        k.op(WGSL_ROPE_KV_BLOCK, [qkv, q, kvs[i].K, kvs[i].V, bRope], [Math.ceil(D / 2 / 64), BLOCK]),
        k.op(WGSL_ATTN_BLOCK, [q, kvs[i].K, kvs[i].V, ao, bAttn], Math.ceil(M.H * BLOCK / 64)),
        lin(ao, L.cProjW, D, D, L.cProjB, pr),
        add(pr, bx),
        ln(bx, L.ln2w, L.ln2b, h2),
        lin(h2, L.fcInW, D, FF, L.fcInB, f1),
        k.op(WGSL_GELU_BLOCK, [f1, g, k.uniform([GROUPS * FF, 0, 0, 0])], Math.ceil(GROUPS * FF / 64)),
        lin(g, L.fcOutW, FF, D, L.fcOutB, f2),
        add(f2, bx));
    });
  }
  const prefill = async (ids, rows, onProgress) => {
    if (rows > maxLen) throw new Error('moss_gpu_batch：超過前文快取長度 ' + maxLen);
    const input = new Float32Array(BLOCK * D);
    for (let pos0 = 0; pos0 < rows; pos0 += BLOCK) {
      const n = Math.min(BLOCK, rows - pos0), last = pos0 + n === rows;
      input.fill(0);
      for (let r = 0; r < n; r++) {
        const v = embed(ids.subarray((pos0 + r) * ROW, (pos0 + r + 1) * ROW));
        for (let f = 0; f < D; f++) input[((r >> 2) * D + f) * 4 + (r & 3)] = v[f];
      }
      dev.queue.writeBuffer(bx, 0, input);
      dev.queue.writeBuffer(bRope, 0, G.u32Bytes([pos0, n, M.HD, D / 2, { f: M.THETA }, D, 0, 0]));
      dev.queue.writeBuffer(bAttn, 0, G.u32Bytes([pos0, n, M.H, M.HD, { f: M.SCALE }, 0, 0, 0]));
      const enc = dev.createCommandEncoder(), pass = enc.beginComputePass();
      for (const [p, bg, size] of blockList) { pass.setPipeline(p); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(...[].concat(size)); }
      pass.end();
      if (last) enc.copyBufferToBuffer(bx, 0, bRead, 0, BLOCK * D * 4);
      dev.queue.submit([enc.finish()]);
      if (!last) { if (dev.queue.onSubmittedWorkDone) await dev.queue.onSubmittedWorkDone(); if (onProgress) onProgress(pos0 + n, rows); continue; }
      await bRead.mapAsync(1);
      const all = new Float32Array(bRead.getMappedRange()), r = n - 1, x0 = new Float32Array(D);
      for (let f = 0; f < D; f++) x0[f] = all[((r >> 2) * D + f) * 4 + (r & 3)];
      bRead.unmap();
      if (onProgress) onProgress(rows, rows);
      return M.layerNorm(x0, model.lnFw, model.lnFb);   // 只有最後一列需要最後的正規化
    }
    return null;
  };
  return { step, prefill, destroy: k.destroy };
}

// 取樣用的本地解碼器只有一層、最多 17 個位置：一個位置算一次（沿用快取），不像 moss_local.localDecode 每次整段重算
function createSampler(dev, model) {
  const k = kit(dev), x = k.storage(D), ropeU = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST), attnU = k.buffer(32, USAGE.UNIFORM | USAGE.COPY_DST);
  const T = 1 + MS.sampleChannelCount, L = model.layer;
  const layer = { ln1w: L.ln1w, ln1b: L.ln1b, ln2w: L.ln2w, ln2b: L.ln2b, cAttnW: L.cAttn.data, cAttnB: L.cAttnB, cProjW: L.cProj.data, cProjB: L.cProjB, fcInW: L.fcIn.data, fcInB: L.fcInB, fcOutW: L.fcOut.data, fcOutB: L.fcOutB };
  const base = blockOps(k, x, layer, { K: k.storage(T * D), V: k.storage(T * D) }, ropeU, attnU);
  const hf = k.storage(D);
  base.push(k.layerNorm(x, model.lnFw, model.lnFb, hf));
  // 每個位置各自的輸出頭：位置 0 → 文字，位置 c+1 → 第 c 條音訊碼本
  const heads = [model.textHead].concat(model.audioHeads).map((h) => ({ n: h.dims[1], l: k.linear(hf, h.data, D, h.dims[1], null) }));
  const runs = heads.map((h) => runner(dev, k, x, base.concat([h.l.op]), ropeU, attnU, [{ buf: h.l.out, len: Math.ceil(h.n / 4) * 4 }]));

  async function sampleFrame(globalHidden, seenMask, uAssistant, uAudio) {
    const textLogits = await runs[0](globalHidden, 0, 0);
    const p0 = MS.softmaxF64(Float64Array.from([textLogits[MS.TEXT_CONT], textLogits[MS.TEXT_STOP]]))[0];
    const u = Math.min(Math.max(uAssistant, 0), 0.9999999403953552);
    const shouldContinue = u <= p0 ? 1 : 0;
    const textTok = shouldContinue ? MS.TEXT_CONT : MS.TEXT_STOP;
    const frame = new Int32Array(MS.sampleChannelCount);
    let input = model.wteText.data.slice(textTok * D, (textTok + 1) * D);
    for (let c = 0; c < frame.length; c++) {
      const logits = await runs[c + 1](input, c + 1, 0);
      frame[c] = MS.sampleChannel(logits, seenMask.subarray(c * 1024, (c + 1) * 1024), uAudio[c]);
      if (c < frame.length - 1) input = model.audioEmb[c].data.slice(frame[c] * D, (frame[c] + 1) * D);
    }
    return { shouldContinue, frameTokenIds: frame };
  }
  return { sampleFrame, destroy: k.destroy };
}

module.exports = { BLOCK, createDecoder, createSampler, WGSL_LINEAR4, WGSL_ROPE_KV, WGSL_ADD };
