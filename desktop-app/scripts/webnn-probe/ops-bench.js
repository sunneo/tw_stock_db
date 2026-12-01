const { app, BrowserWindow } = require("electron");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
app.whenReady().then(async () => {
  const http = require("http"); const srv = http.createServer((q,r)=>{r.setHeader("content-type","text/html");r.end("<html><body>probe2</body></html>");}); await new Promise(r=>srv.listen(18771,"127.0.0.1",r));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL("http://127.0.0.1:18771/");
  const js = `(async () => {
    const M = 512, K = 512, N = 512, R = {};
    const data = new Float32Array(M*K).map((_, i) => Math.sin(i*0.37)*0.5);
    const wdat = new Float32Array(K*N).map((_, i) => Math.cos(i*0.11)*0.5);
    for (const d of ["cpu","gpu","npu"]) {
      try {
        const ctx = await navigator.ml.createContext({ deviceType: d });
        const b = new MLGraphBuilder(ctx);
        const x = b.input("x", { dataType: "float32", shape: [M, K] });
        const wt = b.constant({ dataType: "float32", shape: [K, N] }, wdat);
        const y = b.relu(b.matmul(x, wt));
        const g = await b.build({ y });
        const tx = ctx.createTensor({ dataType: "float32", shape: [M, K], writable: true });
        const ty = ctx.createTensor({ dataType: "float32", shape: [M, N], readable: true });
        const tx2 = await tx; const ty2 = await ty;
        ctx.writeTensor(tx2, data);
        ctx.dispatch(g, { x: tx2 }, { y: ty2 });
        const t0 = performance.now(); const iters = 30;
        let out; for (let i = 0; i < iters; i++) { ctx.dispatch(g, { x: tx2 }, { y: ty2 }); out = new Float32Array(await ctx.readTensor(ty2)); }
        const ms = (performance.now() - t0) / iters;
        let cs = 0; for (let i = 0; i < out.length; i += 97) cs += out[i];
        R[d] = { ok: true, msPerDispatchPlusReadback: +ms.toFixed(3), checksum: +cs.toFixed(4), first: +out[0].toFixed(5) };
      } catch (e) { R[d] = { ok: false, err: String((e && e.name) + ": " + (e && e.message)).slice(0, 300) }; }
    }
    return R;
  })()`;
  try { const r = await w.webContents.executeJavaScript(js); console.log("PROBE2 " + JSON.stringify(r)); } catch (e) { console.log("PROBE2_ERR " + e); }
  srv.close(); app.quit();
});
