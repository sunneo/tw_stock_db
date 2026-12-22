// 在 Electron 渲染頁裡跑取樣器，讓客體的 int 0xfa 能接到 WebGL2。只供量測。
// 用法：electron.exe <本目錄> <worker.js> <assets> <exe> <秒數> <輸出 json>；紀錄寫到環境變數 FA_GL_LOG。
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'fa-glrun-')));
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096');
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
const log = (s) => fs.appendFileSync(process.env.FA_GL_LOG, s + '\n');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, nodeIntegrationInWorker: true, contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  win.webContents.on('render-process-gone', (_e, d) => { log('[gl-run] 渲染行程結束 ' + d.reason + ' ' + d.exitCode); app.exit(d.exitCode === 0 ? 0 : 1); });
  ipcMain.on('fa-exit', (_e, code) => app.exit(code));
  await win.loadFile(path.join(__dirname, 'page.html'));
  const args = process.argv.slice(process.argv.findIndex((a) => path.resolve(a) === __dirname) + 1);
  win.webContents.executeJavaScript('faRun(' + JSON.stringify(args) + ')').catch((e) => { log('[gl-run] ' + e); app.exit(1); });
  setTimeout(() => { log('[gl-run] 逾時'); app.exit(3); }, (Number(args[3]) + 120) * 1000);
});
