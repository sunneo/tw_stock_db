// Qwen3 解碼效率與正確性（2026-12-05，worker webnn-npu-root-cause）。真 Electron（Chromium 152）。
// 每個行程只跑一個 EP（逾時時仍保有資料）。同一提示詞、貪婪解碼 64 個 token。
// 紀錄檔（BENCH_LOG）逐行加時間戳：session 建立開始／結束、預填（首 token）、每個 token。
// 指標：session 建立時間（第一次、第二次）、首 token 延遲（預填＋第一個 token）、
// 解碼 tokens/s（第 2–64 個 token，暖機後 3 次中位數）。
// 正確性：wasm 行程用 BENCH_REF_OUT 寫出參考（預填最後位置 logits 與 64 token）；
// 其他 EP 用 BENCH_REF_IN 讀參考，算最大絕對 logits 差與 token 序列是否一致。
// 用法（在 desktop-app 目錄，由 runner 取得量測鎖）：
//   BENCH_EP=webnn-gpu BENCH_MODEL=qwen3-onnx/model_int4_sym_g128_qdq.onnx BENCH_LOG=<檔> node_modules\electron\dist\electron.exe scripts\webnn-probe\qwen-decode-bench.js --no-sandbox --user-data-dir=<暫存>
const { app, BrowserWindow } = require("electron");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const x of sw) { const [k, v] = x.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
const fs = require("fs");
const path = require("path");
const http = require("http");
const AI = path.join(__dirname, "..", "..", "..", "ai-temp");
const MODEL = process.env.BENCH_MODEL || "qwen3-onnx/model_int4_sym_g128_qdq.onnx";
const EP = process.env.BENCH_EP || "wasm";
const PROMPT = process.env.BENCH_PROMPT || "qwen3-bench/prompt-0.6b.json";
const LOG = process.env.BENCH_LOG || path.join(__dirname, "qwen-decode-bench.log");
const REF_IN = process.env.BENCH_REF_IN || "";   // 例：qwen3-bench/ref-int4-wasm.json（AI 目錄相對路徑）
const REF_OUT = process.env.BENCH_REF_OUT || ""; // 絕對路徑；僅 wasm 行程寫出
const N_NEW = Number(process.env.BENCH_NNEW || 64); // 解碼 token 數（預設 64）
const GOL = process.env.BENCH_GOL || "all"; // graphOptimizationLevel：disabled／basic／all（驗證 ORT 是否折疊 DequantizeLinear）
const EXT = process.env.BENCH_EXTERNAL || ""; // 外部權重檔（AI 目錄相對路徑），以 URL 交給 ORT 的 externalData

function logLine(s) {
  const line = new Date().toISOString() + " " + s + "\n";
  fs.appendFileSync(LOG, line); process.stdout.write(line);
}

app.whenReady().then(async () => {
  const srv = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split("?")[0]);
    if (p === "/") { r.setHeader("content-type", "text/html"); r.end("<html><body>qwen-bench</body></html>"); return; }
    const fp = path.join(AI, p.replace(/^\/+/, ""));
    if (!fp.startsWith(AI) || !fs.existsSync(fp)) { r.statusCode = 404; r.end("nf"); return; }
    const st = fs.statSync(fp); r.setHeader("content-type", "application/octet-stream"); r.setHeader("content-length", st.size);
    fs.createReadStream(fp).pipe(r);
  });
  await new Promise((res) => srv.listen(18792, "127.0.0.1", res));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  w.webContents.on("console-message", (...a) => {
    const msg = a.length === 1 ? a[0].message : a[2];
    if (typeof msg === "string" && msg.startsWith("BLOG ")) logLine(msg.slice(5));
  });
  await w.loadURL("http://127.0.0.1:18792/");
  const cfg = { model: MODEL, ep: EP, prompt: PROMPT, nNew: N_NEW, refIn: REF_IN, gol: GOL, ext: EXT, extName: path.basename(EXT) };
  const js = `(async () => {
    const cfg = ${JSON.stringify(cfg)};
    const blog = (m) => console.log('BLOG ' + m);
    const ort = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/'; ort.env.wasm.numThreads = 4; ort.env.wasm.proxy = false;
    const bytes = new Uint8Array(await (await fetch('/' + cfg.model)).arrayBuffer());
    const P = await (await fetch('/' + cfg.prompt)).json();
    const fromHalf = (h) => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff; if (e === 0) return s * m * Math.pow(2, -24); if (e === 31) return m ? NaN : s * Infinity; return s * (1 + m / 1024) * Math.pow(2, e - 15); };
    const toF32 = (t) => {
      if (t.type !== 'float16') return Float32Array.from(t.data);
      if (typeof Float16Array !== 'undefined' && t.data instanceof Float16Array) return Float32Array.from(t.data);
      return Float32Array.from(new Uint16Array(t.data.buffer, t.data.byteOffset, t.data.length), fromHalf);
    };
    const mkHalf = (n) => (typeof Float16Array !== 'undefined' ? new Float16Array(n) : new Uint16Array(n));
    const argmax = (a) => { let b = 0, bv = -Infinity; for (let i = 0; i < a.length; i++) if (a[i] > bv) { bv = a[i]; b = i; } return b; };
    const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
    const row = { ep: cfg.ep, model: cfg.model, prompt: P.prompt, nNew: cfg.nNew };
    const eps = cfg.ep === 'wasm' ? ['wasm'] : cfg.ep === 'webgpu' ? ['webgpu'] : [{ name: 'webnn', deviceType: cfg.ep.slice(6) }];
    const pfFail = (m) => { blog("PREFLIGHT FAIL " + m); throw new Error("PREFLIGHT FAIL " + m); };
    const pfDev = cfg.ep.startsWith("webnn-") ? cfg.ep.slice(6) : null;
    if (pfDev) {
      if (typeof navigator.ml === "undefined") pfFail("(1) navigator.ml 不存在（WebNN 功能旗標未啟用）");
      try { await navigator.ml.createContext({ deviceType: pfDev }); } catch (e) { pfFail("(2) createContext(" + pfDev + ") 失敗: " + ((e && e.message) || e)); }
    }
    try {
      const tb = new Uint8Array(await (await fetch("/qwen3-bench/preflight-add.onnx")).arrayBuffer());
      const ts = await ort.InferenceSession.create(tb, { executionProviders: eps, graphOptimizationLevel: "all" });
      const xv = new ort.Tensor("float32", Float32Array.from([1, 2, 3, 4]), [1, 4]);
      await ts.run({ x: xv, y: xv });
      await ts.release();
    } catch (e) { pfFail("(3) 1-op 模型以 " + cfg.ep + " 建立或執行失敗: " + ((e && e.message) || e)); }
    const pfT = { int64: new ort.Tensor("int64", BigInt64Array.from([1n]), [1]), float32: new ort.Tensor("float32", Float32Array.from([1]), [1]) };
    if (pfT.int64.type !== "int64" || pfT.float32.type !== "float32") pfFail("(4) 建構張量型別不符");
    blog("PREFLIGHT OK ep=" + cfg.ep + (pfDev ? " device=" + pfDev : ""));
    blog("START ep=" + cfg.ep + " model=" + cfg.model);
    let ref = null;
    if (cfg.refIn) { ref = await (await fetch('/' + cfg.refIn)).json(); blog('ref loaded ' + cfg.refIn); }
    try {
      const mk = async (tag) => {
        blog('session-create ' + tag + ' start');
        const t0 = performance.now();
        const extOpt = cfg.ext ? { externalData: [{ path: cfg.extName, data: '/' + cfg.ext }] } : {};
        const s = await ort.InferenceSession.create(bytes.slice(0), Object.assign({ executionProviders: eps, graphOptimizationLevel: cfg.gol }, extOpt));
        const ms = performance.now() - t0;
        blog('session-create ' + tag + ' end ms=' + Math.round(ms));
        return { s, ms };
      };
      const a = await mk('#1'); row.createMs1 = Math.round(a.ms); await a.s.release();
      const b = await mk('#2'); row.createMs2 = Math.round(b.ms); const sess = b.s;
      const inN = sess.inputNames, outN = sess.outputNames;
      const pastNames = inN.filter((n) => /^past_key_values/.test(n));
      const kvMeta = sess.inputMetadata ? sess.inputMetadata.find((m) => m.name === pastNames[0]) : null;
      const kvType = (kvMeta && kvMeta.type) || 'float32';
      const H = kvMeta && kvMeta.dims && typeof kvMeta.dims[1] === 'number' ? kvMeta.dims[1] : 8; // Qwen3-0.6B：8 個 KV 頭
      const D = kvMeta && kvMeta.dims && typeof kvMeta.dims[3] === 'number' ? kvMeta.dims[3] : 128; // head dim 128
      row.gol = cfg.gol; row.kvType = kvType; row.kvShape = [H, D]; row.layers = pastNames.length / 2;
      const pfMeta = (name, want) => { const m = sess.inputMetadata ? sess.inputMetadata.find((q) => q.name === name) : null; if (!m) pfFail("(4) 模型沒有輸入 " + name); if (m.type !== want) pfFail("(4) 輸入 " + name + " 模型型別 " + m.type + "，建構的是 " + want); };
      ["input_ids", "attention_mask", "position_ids"].forEach((n) => pfMeta(n, "int64"));
      pastNames.forEach((n) => pfMeta(n, kvType));
      blog("dtype check OK kvType=" + kvType + " ids=int64");
      const emptyKv = () => pastNames.map(() => new ort.Tensor(kvType, kvType === 'float16' ? mkHalf(0) : new Float32Array(0), [1, H, 0, D]));
      const presentOf = (n) => n.replace(/^past_key_values/, 'present');
      async function step(ids, past, pastLen) {
        const T = ids.length; const feeds = {};
        feeds.input_ids = new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, T]);
        feeds.attention_mask = new ort.Tensor('int64', BigInt64Array.from({ length: pastLen + T }, () => 1n), [1, pastLen + T]);
        feeds.position_ids = new ort.Tensor('int64', BigInt64Array.from({ length: T }, (_, i) => BigInt(pastLen + i)), [1, T]);
        pastNames.forEach((n, i) => { feeds[n] = past[i]; });
        const res = await sess.run(feeds);
        const lg = res.logits; const V = lg.dims[2]; const all = toF32(lg);
        return { last: Float32Array.from(all.subarray((T - 1) * V, T * V)), kv: pastNames.map((n) => res[presentOf(n)]) };
      }
      async function gen(tag) {
        const t0 = performance.now();
        const pre = await step(P.ids, emptyKv(), 0);
        const tFirst = performance.now() - t0;
        let tok = argmax(pre.last); const toks = [tok];
        blog(tag + ' token 1 id=' + tok + ' prefill_ms=' + Math.round(tFirst));
        let past = pre.kv; let pastLen = P.ids.length;
        const tDec0 = performance.now();
        for (let i = 1; i < cfg.nNew; i++) {
          const ts = performance.now();
          const st = await step([tok], past, pastLen);
          tok = argmax(st.last); toks.push(tok); past = st.kv; pastLen += 1;
          blog(tag + ' token ' + (i + 1) + ' id=' + tok + ' ms=' + Math.round(performance.now() - ts));
        }
        return { toks, tFirst, tDec: performance.now() - tDec0, decodeSteps: cfg.nNew - 1, prefillLast: pre.last };
      }
      blog('warmup start');
      await gen('warmup');
      const runs = []; let heap0 = performance.memory ? performance.memory.usedJSHeapSize : null;
      for (let r = 0; r < 3; r++) {
        const t0 = new Date().toISOString();
        const g = await gen('run' + (r + 1));
        runs.push({ tFirst: g.tFirst, tDec: g.tDec, decodeSteps: g.decodeSteps, toks: g.toks, prefillLast: g.prefillLast, t0, t1: new Date().toISOString() });
      }
      row.firstTokenMs = Math.round(med(runs.map((x) => x.tFirst)));
      row.decodeTokPerSec = +med(runs.map((x) => x.decodeSteps / (x.tDec / 1000))).toFixed(2);
      row.decodeWindows = runs.map((x) => [x.t0, x.t1]);
      row.tokens = runs[0].toks;
      row.tokensStableAcrossRuns = runs.every((x) => x.toks.join(',') === runs[0].toks.join(','));
      row.heapMB = performance.memory ? [Math.round(heap0 / 1048576), Math.round(performance.memory.usedJSHeapSize / 1048576)] : null;
      const logits = Array.from(runs[0].prefillLast);
      if (cfg.ep === 'wasm') { row.isReference = true; row.refPayload = { prefillLogits: logits, tokens: runs[0].toks }; }
      else if (ref) {
        let mx = 0; for (let i = 0; i < logits.length; i++) mx = Math.max(mx, Math.abs(logits[i] - ref.prefillLogits[i]));
        row.maxAbsLogitDiffVsWasm = +mx.toFixed(5);
        const firstDiff = ref.tokens.findIndex((t, i) => runs[0].toks[i] !== t);
        row.tokenVsWasm = firstDiff < 0 ? 'same' : 'differs@' + (firstDiff + 1);
      }
      row.ok = true;
      try { await sess.release(); } catch (_) {}
    } catch (e) { row.ok = false; row.error = String((e && e.message) || e).replace(/\\s+/g, ' ').slice(0, 300); blog('ERROR ' + row.error); }
    return row;
  })()`;
  try {
    const row = await w.webContents.executeJavaScript(js, true);
    if (row.refPayload && REF_OUT) {
      fs.writeFileSync(REF_OUT, JSON.stringify(row.refPayload));
      logLine("REF written " + REF_OUT);
      delete row.refPayload;
    }
    logLine("QBENCH " + JSON.stringify(row));
  } catch (e) { logLine("QBENCH_ERR " + String(e && e.message || e).slice(0, 600)); }
  logLine("END ep=" + EP);
  srv.close(); app.quit();
});
