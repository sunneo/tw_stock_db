'use strict';
/* electron exp_main.js <draws.bin> <輸出 json> [變體名,...]：顯示卡路徑的對照實驗（只重播、不跑軟體）。 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const [file, out] = process.argv.slice(2, 4).map((p) => path.resolve(p));
const only = (process.argv[4] || '').split(',').filter(Boolean);
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'rexp-')));
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, width: 700, height: 560, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  ipcMain.on('log', (e, s) => console.log(s));
  ipcMain.once('done', (e, result, error) => {
    if (error) { console.error(error); app.exit(1); return; }
    fs.writeFileSync(out, JSON.stringify(result, null, 1)); app.exit(0);
  });
  const page = path.join(path.dirname(out), 'exp_page.html');
  fs.writeFileSync(page, `<body><script>const {ipcRenderer}=require('electron');require(${JSON.stringify(path.join(__dirname, 'exp_page.js'))}).run(${JSON.stringify({ file, only })},(s)=>ipcRenderer.send('log',s)).then(r=>ipcRenderer.send('done',r)).catch(e=>ipcRenderer.send('done',null,String(e.stack||e)));</script>`);
  w.loadFile(page);
});
