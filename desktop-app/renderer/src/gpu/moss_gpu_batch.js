'use strict';
// MOSS 的批次版 GPU 路徑：權重只上傳一次，前文快取（K/V）留在顯示卡上，一步要做的所有運算排進同一個指令緩衝區，
// 只在 CPU 真的要看結果時讀回一次。取代「每個小運算各自上傳、送出、等讀回」的做法（moss_gpu.js，一步 121 次往返、一幀取樣 1445 次）。
// 介面：createDecoder(dev, model, maxLen) → { step(ids, pos, read), prefill(ids, rows, onProgress), destroy() }
//       createSampler(dev, model) → { sampleFrame(hidden, seen, uAssistant, uAudio), destroy() }
const M = require('./moss_decoder.js');
const MS = require('./moss_sampling.js');
const G = require('./moss_gpu.js');

const D = M.D, FF = M.FF, ROW = 17, SYNC_EVERY = 8;
const USAGE = { MAP_READ: 0x0001, COPY_SRC: 0x0004, COPY_DST: 0x0008, UNIFORM: 0x0040, STORAGE: 0x0080 };

// y = x·W + b，一個 invocation 算相鄰的 4 個輸出（W 列優先，相鄰輸出在記憶體裡相鄰，一次讀一個 vec4）。
// 量過 4×4 小塊的排法（讀取連續）：在 GT 720 上反而慢一倍，所以用這個。
const WGSL_LINEAR4 = `
struct P { K: u32, N4: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<storage, read> x: array<f32>;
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
  for (var k: u32 = 0u; k < p.K; k = k + 1u) { acc = acc + x[k] * w[k * p.N4 + n]; }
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

// 一組共用的資源：管線、緩衝區、固定的 bind group
function kit(dev) {
  const bufs = [], pipes = new Map();
  const buffer = (bytes, usage) => { const b = dev.createBuffer({ size: Math.max(16, Math.ceil(bytes / 16) * 16), usage }); bufs.push(b); return b; };
  const storage = (len) => buffer(len * 4, USAGE.STORAGE | USAGE.COPY_DST | USAGE.COPY_SRC);
  const upload = (data) => { const b = storage(data.length); dev.queue.writeBuffer(b, 0, data); return b; };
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
  const layerNorm = (x, w, b, y) => op(G.WGSL_LN, [x, upload(w), upload(b), y, uniform([D, 0, 0, 0, { f: M.EPS }, 0, 0, 0])], 1);
  const add = (a, x) => op(WGSL_ADD, [a, x, uniform([D, 0, 0, 0])], Math.ceil(D / 64));
  return { buffer, storage, upload, uniform, op, linear, layerNorm, add, destroy: () => bufs.forEach((b) => b.destroy && b.destroy()) };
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
    k.op(G.WGSL_ATTN, [q, kv.K, kv.V, ao, attnU], M.H),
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
    dev.queue.writeBuffer(attnU, 0, G.u32Bytes([pos + 1, M.H, M.HD, 0, { f: M.SCALE }, 0, 0, 0]));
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
  const ops = [];
  for (const L of model.layers) ops.push(...blockOps(k, x, L, { K: k.storage(maxLen * D), V: k.storage(maxLen * D) }, ropeU, attnU));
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
  // 預填：中間各列不必讀回；每 SYNC_EVERY 列等顯示卡做完一次（避免排隊過長，也回報真的做到哪裡）
  const prefill = async (ids, rows, onProgress) => {
    let hid = null;
    for (let r = 0; r < rows; r++) {
      const last = r === rows - 1;
      hid = await step(ids.subarray(r * ROW, (r + 1) * ROW), r, last);
      if (!last && (r + 1) % SYNC_EVERY === 0 && dev.queue.onSubmittedWorkDone) await dev.queue.onSubmittedWorkDone();
      if (onProgress && (last || (r + 1) % SYNC_EVERY === 0)) onProgress(r + 1, rows);
    }
    return hid;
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

module.exports = { createDecoder, createSampler, WGSL_LINEAR4, WGSL_ROPE_KV, WGSL_ADD, SYNC_EVERY };
