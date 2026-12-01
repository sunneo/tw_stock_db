const { app, BrowserWindow } = require("electron");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
app.whenReady().then(async () => {
  const http = require("http"); const srv = http.createServer((q,r)=>{r.setHeader("content-type","text/html");r.end("<html><body>probe</body></html>");}); await new Promise(r=>srv.listen(18770,"127.0.0.1",r));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL("http://127.0.0.1:18770/");
  const js = `(async () => {
    const out = { ua: navigator.userAgent, mlType: typeof navigator.ml, secure: window.isSecureContext, gpuEnabled: null, webgpu: !!navigator.gpu, sw: null };
    if (navigator.ml) {
      for (const d of ["cpu","gpu","npu"]) {
        for (const pp of [null]) {
          try { const c = await navigator.ml.createContext({ deviceType: d }); out["ctx_" + d] = "ok"; } catch (e) { out["ctx_" + d] = "ERR " + (e && e.name) + ": " + (e && e.message); }
        }
      }
    }
    return out;
  })()`;
  try { const r = await w.webContents.executeJavaScript(js); console.log("PROBE " + JSON.stringify(r)); } catch (e) { console.log("PROBE_ERR " + e); }
  const gi = await app.getGPUInfo("basic").catch((e) => "ERR " + e);
  console.log("PROBE_GPU " + JSON.stringify(gi).slice(0, 600));
  console.log("PROBE_VER " + JSON.stringify(process.versions).slice(0, 400));
  srv.close(); app.quit();
});
