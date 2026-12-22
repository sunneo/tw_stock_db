// 量「繪圖清單→WebGL2 整數著色器→讀回」單次成本。獨立的小 Electron 主行程，不載入本應用。
// 用法（electron.exe 可借用別處已安裝的，唯讀）：electron.exe <本目錄> [--fa-swiftshader] [--fa-ignore-blocklist] [--fa-angle=gl]
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const argv = process.argv;
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'fa-glbench-')));
if (argv.includes('--fa-swiftshader')) {
  app.commandLine.appendSwitch('use-gl', 'angle');
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}
if (argv.includes('--fa-ignore-blocklist')) app.commandLine.appendSwitch('ignore-gpu-blocklist');
const angle = argv.find((a) => a.startsWith('--fa-angle='));
if (angle) app.commandLine.appendSwitch('use-angle', angle.slice(11));

app.whenReady().then(async () => {
  let code = 0;
  try {
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    await win.loadURL('data:text/html,<meta charset=utf-8><body></body>');
    const r = await win.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, 'bench.js'), 'utf8'));
    r.gpuFeature = app.getGPUFeatureStatus();
    r.electron = process.versions.electron;
    process.stdout.write('GLBENCH ' + JSON.stringify(r) + '\n');
  } catch (e) {
    process.stdout.write('GLBENCH_ERR ' + String((e && e.stack) || e) + '\n');
    code = 1;
  }
  app.exit(code);
});
