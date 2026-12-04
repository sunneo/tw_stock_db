// NPU 算子二分（2026-12-05）。獨立 Electron 小程式，不進安裝包。
// 每次行程只跑一個裝置（避免一個 GPU 行程失效拖累其他裝置）：
//   $env:BISECT_DEVICE="npu"  （或 gpu／cpu）
//   $env:PROBE_SW="enable-features=WebMachineLearningNeuralNetwork"
//   node_modules\electron\dist\electron.exe scripts\webnn-probe\npu-op-bisect.js --no-sandbox --user-data-dir=<暫存>
// 輸出每個 case 一行 `BISECT {...}`。參考＝float64 JS；輸入先量化成該 dtype 再算參考（只看算子誤差，不含輸入量化）。
// 頁面程式碼是下方 page() 函式（以 toString 注入 renderer，頁面內不用 Node API）。

const { app, BrowserWindow } = require("electron");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
const DEVICE = process.env.BISECT_DEVICE || "npu";
const PORT = 18780;

function page(cfg) {
  const DEV = cfg.device;
  const OPS = ["matmul", "add", "mul", "softmax", "layerNormalization", "gelu", "reduceMean", "conv2d"];

  // ---- fp16 bit conversion (round-to-nearest-even) ----
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  function toHalf(x) {
    f32[0] = x; const v = u32[0];
    const sign = (v >>> 16) & 0x8000; const e8 = (v >>> 23) & 0xff; let mant = v & 0x7fffff;
    if (e8 === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
    let exp = e8 - 127 + 15;
    if (exp >= 0x1f) return sign | 0x7c00;
    if (exp <= 0) {
      if (exp < -10) return sign;
      mant |= 0x800000; const shift = 14 - exp; let h = mant >>> shift;
      const rem = mant & ((1 << shift) - 1), half = 1 << (shift - 1);
      if (rem > half || (rem === half && (h & 1))) h++;
      return sign | h;
    }
    let h = (exp << 10) | (mant >>> 13); const rem = mant & 0x1fff;
    if (rem > 0x1000 || (rem === 0x1000 && (h & 1))) h++;
    return sign | h;
  }
  function fromHalf(h) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) return s * m * Math.pow(2, -24);
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }
  const quant = (dt, a) => { const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) o[i] = dt === "float16" ? fromHalf(toHalf(a[i])) : Math.fround(a[i]); return o; };
  const toDev = (dt, a) => { if (dt === "float16") { const u = new Uint16Array(a.length); for (let i = 0; i < a.length; i++) u[i] = toHalf(a[i]); return u; } return Float32Array.from(a); };
  const fromDev = (dt, buf) => dt === "float16" ? Float64Array.from(new Uint16Array(buf), fromHalf) : Float64Array.from(new Float32Array(buf));

  // ---- deterministic data (mulberry32) ----
  function gen(n, seed, amp) {
    let a = seed >>> 0; const o = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      a = (a + 0x6D2B79F5) | 0; let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      o[i] = ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1) * amp;
    }
    return o;
  }
  function erf(x) { if (x > 3) return 1; if (x < -3) return -1; let sum = 0, term = x; for (let n = 0; n < 80; n++) { sum += term / (2 * n + 1); term *= -x * x / (n + 1); } return 2 / Math.sqrt(Math.PI) * sum; }

  // ---- float64 references ----
  const REF = {
    matmul(a, b, M, K, N) { const o = new Float64Array(M * N); for (let i = 0; i < M; i++) for (let j = 0; j < N; j++) { let s = 0; for (let k = 0; k < K; k++) s += a[i * K + k] * b[k * N + j]; o[i * N + j] = s; } return o; },
    add(a, b) { return a.map((v, i) => v + b[i]); },
    mul(a, b) { return a.map((v, i) => v * b[i]); },
    softmax(a, R, C) { const o = new Float64Array(R * C); for (let r = 0; r < R; r++) { let m = -Infinity; for (let c = 0; c < C; c++) m = Math.max(m, a[r * C + c]); let s = 0; for (let c = 0; c < C; c++) { const e = Math.exp(a[r * C + c] - m); o[r * C + c] = e; s += e; } for (let c = 0; c < C; c++) o[r * C + c] /= s; } return o; },
    ln(a, R, C, eps) { const o = new Float64Array(R * C); for (let r = 0; r < R; r++) { let m = 0; for (let c = 0; c < C; c++) m += a[r * C + c]; m /= C; let v = 0; for (let c = 0; c < C; c++) { const d = a[r * C + c] - m; v += d * d; } v /= C; const is = 1 / Math.sqrt(v + eps); for (let c = 0; c < C; c++) o[r * C + c] = (a[r * C + c] - m) * is; } return o; },
    gelu(a) { return a.map(x => 0.5 * x * (1 + erf(x / Math.SQRT2))); },
    reduceMean(a, R, C) { const o = new Float64Array(R); for (let r = 0; r < R; r++) { let s = 0; for (let c = 0; c < C; c++) s += a[r * C + c]; o[r] = s / C; } return o; },
    conv2d(x, w, N, Ci, H, W, Co) { const o = new Float64Array(N * Co * H * W); for (let n = 0; n < N; n++) for (let co = 0; co < Co; co++) for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) { let s = 0; for (let ci = 0; ci < Ci; ci++) for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) { const ii = i + p - 1, jj = j + q - 1; if (ii < 0 || jj < 0 || ii >= H || jj >= W) continue; s += x[((n * Ci + ci) * H + ii) * W + jj] * w[((co * Ci + ci) * 3 + p) * 3 + q]; } o[((n * Co + co) * H + i) * W + j] = s; } return o; },
  };

  function cmp(ref, got) {
    let mx = 0, mref = 0, sse = 0, ssr = 0, nan = 0;
    for (let i = 0; i < ref.length; i++) {
      const d = got[i] - ref[i];
      if (!isFinite(d)) { nan++; continue; }
      mx = Math.max(mx, Math.abs(d)); mref = Math.max(mref, Math.abs(ref[i])); sse += d * d; ssr += ref[i] * ref[i];
    }
    return { n: ref.length, nan, maxAbs: +mx.toExponential(3), maxRelToMaxRef: +(mx / (mref || 1)).toExponential(3), relRms: +Math.sqrt(sse / (ssr || 1)).toExponential(3), refHead: Array.from(ref.slice(0, 3)).map(v => +v.toPrecision(5)), gotHead: Array.from(got.slice(0, 3)).map(v => +v.toPrecision(5)) };
  }

  // ---- case table ----
  // inputs: name -> {shape, amp, seed}; build(b, I) -> operand; ref(V) -> Float64Array; outShape
  const cases = [];
  const addCase = (name, inputs, build, ref, outShape) => { for (const dt of ["float32", "float16"]) cases.push({ name, dt, inputs, build, ref, outShape }); };
  const mm = (tag, M, K, N) => addCase("matmul_" + tag, { a: { shape: [M, K], amp: 1, seed: 1 }, b: { shape: [K, N], amp: 1, seed: 2 } }, (bl, I) => bl.matmul(I.a, I.b), V => REF.matmul(V.a, V.b, M, K, N), [M, N]);
  mm("64", 64, 64, 64); mm("512", 512, 512, 512); mm("K2048_64x2048x64", 64, 2048, 64); mm("K4096_16x4096x16", 16, 4096, 16);
  addCase("add", { a: { shape: [64, 512], amp: 1, seed: 3 }, b: { shape: [64, 512], amp: 1, seed: 4 } }, (bl, I) => bl.add(I.a, I.b), V => REF.add(V.a, V.b), [64, 512]);
  addCase("mul", { a: { shape: [64, 512], amp: 1, seed: 3 }, b: { shape: [64, 512], amp: 1, seed: 4 } }, (bl, I) => bl.mul(I.a, I.b), V => REF.mul(V.a, V.b), [64, 512]);
  addCase("softmax_axis1", { a: { shape: [64, 512], amp: 2, seed: 5 } }, (bl, I) => bl.softmax(I.a, 1), V => REF.softmax(V.a, 64, 512), [64, 512]);
  addCase("layerNorm_axis1", { a: { shape: [64, 512], amp: 2, seed: 6 } }, (bl, I) => bl.layerNormalization(I.a, { axes: [1], epsilon: 1e-5 }), V => REF.ln(V.a, 64, 512, 1e-5), [64, 512]);
  addCase("gelu", { a: { shape: [64, 512], amp: 3, seed: 7 } }, (bl, I) => bl.gelu(I.a), V => REF.gelu(V.a), [64, 512]);
  addCase("reduceMean_axis1", { a: { shape: [64, 512], amp: 1, seed: 8 } }, (bl, I) => bl.reduceMean(I.a, { axes: [1] }), V => REF.reduceMean(V.a, 64, 512), [64]);
  addCase("conv2d_3x3_16to32_32x32", { x: { shape: [1, 16, 32, 32], amp: 1, seed: 9 }, w: { shape: [32, 16, 3, 3], amp: 0.3, seed: 10 } }, (bl, I) => bl.conv2d(I.x, I.w, { padding: [1, 1, 1, 1] }), V => REF.conv2d(V.x, V.w, 1, 16, 32, 32, 32), [1, 32, 32, 32]);
  {
    const inputs = { x: { shape: [64, 512], amp: 1, seed: 11 } };
    const sc = Math.sqrt(3 / 512);
    for (let l = 0; l < 24; l++) inputs["w" + l] = { shape: [512, 512], amp: sc, seed: 100 + l };
    addCase("chain24_matmul_layerNorm", inputs,
      (bl, I) => { let h = I.x; for (let l = 0; l < 24; l++) h = bl.layerNormalization(bl.matmul(h, I["w" + l]), { axes: [1], epsilon: 1e-5 }); return h; },
      V => { let h = V.x; for (let l = 0; l < 24; l++) h = REF.ln(REF.matmul(h, V["w" + l], 64, 512, 512), 64, 512, 1e-5); return h; }, [64, 512]);
  }

  async function run(ctx, c) {
    const dt = c.dt; const b = new MLGraphBuilder(ctx); const I = {};
    for (const k of Object.keys(c.inputs)) I[k] = b.input(k, { dataType: dt, shape: c.inputs[k].shape });
    const y = c.build(b, I);
    // (a) compile: first build of this graph in this context; (a2) identical rebuild, cache hit or not
    const tb0 = performance.now(); const g = await b.build({ y }); const buildMs = performance.now() - tb0;
    const b2 = new MLGraphBuilder(ctx); const I2 = {};
    for (const k of Object.keys(c.inputs)) I2[k] = b2.input(k, { dataType: dt, shape: c.inputs[k].shape });
    const tb1 = performance.now(); await b2.build({ y: c.build(b2, I2) }); const buildMs2 = performance.now() - tb1;
    const T = {}, V = {};
    for (const k of Object.keys(c.inputs)) {
      const spec = c.inputs[k]; const n = spec.shape.reduce((p, q) => p * q, 1);
      V[k] = quant(dt, gen(n, spec.seed, spec.amp));
      T[k] = await ctx.createTensor({ dataType: dt, shape: spec.shape, writable: true });
      ctx.writeTensor(T[k], toDev(dt, V[k]));
    }
    const ty = await ctx.createTensor({ dataType: dt, shape: c.outShape, readable: true });
    ctx.dispatch(g, T, { y: ty }); // warm-up dispatch (not timed)
    const got = fromDev(dt, await ctx.readTensor(ty));
    // (b) warm dispatch+readback, 10 iterations, after compile
    const runT0 = new Date().toISOString();
    const tr0 = performance.now(); for (let i = 0; i < 10; i++) { ctx.dispatch(g, T, { y: ty }); await ctx.readTensor(ty); }
    const runMsWarm = (performance.now() - tr0) / 10;
    const runT1 = new Date().toISOString();
    return { got, ref: c.ref(V), buildMs, buildMs2, runMsWarm, runT0, runT1 };
  }

  return (async () => {
    const rows = [];
    let ctx = null;
    try {
      ctx = await navigator.ml.createContext({ deviceType: DEV });
      rows.push({ kind: "context", dev: DEV, ok: true });
    } catch (e) { rows.push({ kind: "context", dev: DEV, ok: false, err: String(e && e.message || e).slice(0, 200) }); return rows; }
    try {
      const L = ctx.opSupportLimits(); const keys = Object.keys(L);
      const info = {};
      for (const op of OPS) info[op] = op in L ? JSON.stringify(L[op]).slice(0, 220) : "absent";
      rows.push({ kind: "opSupportLimits", dev: DEV, topKeys: keys.join(","), info });
    } catch (e) { rows.push({ kind: "opSupportLimits", dev: DEV, err: String(e && e.message || e).slice(0, 200) }); }
    for (const c of cases) {
      const row = { kind: "op", dev: DEV, op: c.name, dt: c.dt, t0: new Date().toISOString() };
      try {
        const { got, ref, buildMs, buildMs2, runMsWarm, runT0, runT1 } = await run(ctx, c);
        Object.assign(row, cmp(ref, got), { buildMs: +buildMs.toFixed(1), buildMs2: +buildMs2.toFixed(1), runMsWarm: +runMsWarm.toFixed(3), runT0, runT1 });
      } catch (e) { row.err = String(e && e.message || e).slice(0, 220); }
      row.t1 = new Date().toISOString();
      rows.push(row);
    }
    return rows;
  })();
}

app.whenReady().then(async () => {
  const http = require("http");
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<html><body>npu-op-bisect</body></html>"); });
  await new Promise(r => srv.listen(PORT, "127.0.0.1", r));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL(`http://127.0.0.1:${PORT}/`);
  const js = `(${page.toString()})(${JSON.stringify({ device: DEVICE })})`;
  try {
    const rows = await w.webContents.executeJavaScript(js, true);
    for (const r of rows) console.log("BISECT " + JSON.stringify(r));
  } catch (e) { console.log("BISECT_ERR " + e); }
  srv.close(); app.quit();
});
