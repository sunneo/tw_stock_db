// 真 Electron（Chromium 152）驗證 renderer/src/offline/webnn_device.js 的行為（不載入整個 app，不下載模型）。
// 用法（在 desktop-app 目錄）：
//   $env:PROBE_SW="enable-features=WebMachineLearningNeuralNetwork"   （開啟 WebNN；不設就是「沒有 navigator.ml」的情境）
//   node_modules\electron\dist\electron.exe scripts\webnn-probe\device-module-probe.js --no-sandbox --user-data-dir=<暫存資料夾>
// 輸出行以 PROBE_DEV 開頭。
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const sw = (process.env.PROBE_SW || "").split(";").filter(Boolean);
for (const s of sw) { const [k, v] = s.split("="); if (v === undefined) app.commandLine.appendSwitch(k); else app.commandLine.appendSwitch(k, v); }
app.whenReady().then(async () => {
  const modSrc = fs.readFileSync(path.join(__dirname, "..", "..", "renderer", "src", "offline", "webnn_device.js"), "utf8");
  const http = require("http");
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<html><body>probe</body></html>"); });
  await new Promise((res) => srv.listen(18790, "127.0.0.1", res));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  await w.loadURL("http://127.0.0.1:18790/");
  const js = `(async () => {
    const out = {};
    const mod = {}; (new Function('self', 'module', ${JSON.stringify(modSrc)}))(window, undefined);
    const D = window.FaWebnnDevice; out.loaded = !!D;
    out.mlType = typeof navigator.ml; out.available = D.webnnAvailable(navigator);
    out.choiceDefault = D.choiceFromSettings({});
    // 真實 createContext（每個裝置）→ tryWithFallback 走 webnn 路徑（只做 createContext，不做運算）
    for (const c of ['cpu', 'gpu', 'npu']) {
      const r = await D.tryWithFallback([{ name: 'webnn', available: D.webnnAvailable(navigator), unavailableReason: 'no navigator.ml', run: async () => { const ctx = await navigator.ml.createContext({ deviceType: c }); return 'ctx-ok'; } }, { name: 'wasm', run: async () => 'fallback-value' }], { onStep: (x) => { out['reason_' + c] = x; } });
      out['try_' + c] = { value: r.value, step: r.step, reasons: r.reasons };
    }
    // 人為失敗（模擬算子不支援）→ 必須退回並記一行原因
    const f = await D.tryWithFallback([{ name: 'webnn', run: async () => { throw new Error('Unsupported operator: GroupQueryAttention\n(line 2)'); } }, { name: 'webgpu', run: async () => 'fallback-value' }]);
    out.forced = { value: f.value, step: f.step, reasons: f.reasons };
    out.ortEPs = D.ortExecutionProviders('npu', 'wasm');
    return out;
  })()`;
  try { const r = await w.webContents.executeJavaScript(js); console.log("PROBE_DEV " + JSON.stringify(r)); }
  catch (e) { console.log("PROBE_DEV_ERR " + e); }
  console.log("PROBE_DEV_VER " + JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome }));
  srv.close(); app.quit();
});
